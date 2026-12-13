/**
 * Verificação E2E real (App + Supabase efêmero + duas sessões Chromium isoladas via CDP)
 * para MVP-01 / CA-17: atualização de preço na sessão desktop e reconsulta do Estoque na sessão
 * móvel ao voltar ao foco/visibilidade ou reconectar, sem repetir gravações, sem polling e com
 * isolamento de usuário/empresa.
 *
 * Cobre:
 * 1. Duas instâncias Chromium completamente isoladas (perfis `--user-data-dir` e portas CDP
 *    distintos): sessão desktop (1280x900) e sessão móvel (390x844, `mobile: true`) autenticadas
 *    na mesma empresa sintética A.
 * 2. Lista de Estoque (móvel): filtro ativo aplicado; ausência de polling em repouso; edição de
 *    preço na sessão desktop; detecção explícita de dado antigo antes da recuperação; retorno ao
 *    foco/visibilidade dispara `query_company_inventory` com o mesmo filtro, atualiza o preço na
 *    tela móvel e envia 0 gravações (`change_inventory_item_listed_price`).
 * 3. Consulta já pendente (móvel): intercepta `query_company_inventory` via CDP Fetch e dispara
 *    eventos `focus`, `visibilitychange` e `online` enquanto a leitura está em andamento; prova
 *    que nenhuma segunda consulta concorrente é disparada.
 * 4. Ficha do item (móvel): abre detalhe e inicia revisão de preço (sem confirmar); coloca a
 *    sessão móvel offline via `Network.emulateNetworkConditions`; desktop altera preço novamente;
 *    sessão móvel segue com dado antigo enquanto offline; ao reconectar (`offline: false`),
 *    Chromium dispara `online` nativamente, a ficha reconsulta `query_company_inventory`, exibe
 *    o preço novo, preserva o rascunho marcando-o como desatualizado e mantém 0 gravações.
 * 5. Conflito real de concorrência: a sessão móvel prepara uma revisão de preço, o desktop grava outro
 *    preço antes da confirmação e a confirmação móvel desatualizada é recusada pelo servidor
 *    (`version_conflict`) sem sobrescrever o preço do desktop; a tela mostra o conflito e recarrega.
 * 6. Isolamento usuário/empresa: logout na sessão móvel e login na Empresa B sintética; confirma
 *    que nenhum dado da Empresa A aparece e toda reconsulta em foco/online usa `p_company_id = B`.
 * 7. Sessão expirada no meio do uso: a resposta de `query_company_inventory` é substituída (CDP Fetch) por
 *    401 PGRST301 "JWT expired"; o app fecha o acesso, mostra o aviso de sessão expirada, remove os dados da
 *    empresa da tela, não envia gravação e, ao entrar de novo, volta à lista da empresa.
 * 8. Recuperação de preço com resposta perdida (desktop, item de controle): o POST de
 *    `change_inventory_item_listed_price` chega ao servidor, mas a resposta é derrubada via CDP
 *    (`Fetch.failRequest` ConnectionReset, só a 1ª). A tela mostra "Resultado incerto após perda da resposta"
 *    (sem sucesso nem falha definitiva); o banco tem 1 `internal.command_executions` e 1 evento de preço novo;
 *    `Page.reload` recupera o resultado só por `get_idempotent_command_result` (1 consulta, 0 novo POST de
 *    gravação), exibe o preço novo com a mensagem de recuperação e remove o marcador de pendência (guardado em
 *    `sessionStorage`); uma 2ª recarga não consulta nem grava de novo e o banco segue com 1 execução e 1 evento.
 *
 * Limites declarados:
 * - Usa viewport móvel emulado no Chromium headless (390x844); não substitui aceite físico em
 *   aparelho real (ex.: Galaxy S25 Ultra).
 * - Cobre a recuperação reativa de leitura do Estoque (lista e ficha) sem push em tempo real.
 * - A perda da resposta de preço é simulada no navegador (CDP); o servidor realmente grava antes da queda.
 * - A expiração é simulada na resposta HTTP (o token real continua válido no servidor); não prova o
 *   ciclo de renovação do refresh token, que fica para o aceite em aparelho.
 *
 * Este script NUNCA inicia nem para contêineres Docker/Supabase: consome apenas `SUPABASE_URL`,
 * `SUPABASE_PUBLISHABLE_KEY` (ou `SUPABASE_ANON_KEY`), `SUPABASE_SERVICE_ROLE_KEY` e `DATABASE_URL`
 * do ambiente e remove só os próprios usuários sintéticos e diretórios temporários no `finally`.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import pg from 'pg'
import { provisionOwner } from './provision-owner.mjs'

const REPO_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)))
const VITE_BIN = resolve(REPO_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
const APP_PORT = Number(process.env.MVP01_CA17_APP_PORT || 4199)
const CDP_PORT_DESKTOP = Number(process.env.MVP01_CA17_CDP_PORT_DESKTOP || 9251)
const CDP_PORT_MOBILE = Number(process.env.MVP01_CA17_CDP_PORT_MOBILE || 9252)

const SIDEBAR = 'aside[aria-label="Navegação lateral do aplicativo"]'
const MOBILE_NAV = 'nav[aria-label="Navegação inferior"]'

function requireEnv(name, fallbackName) {
  const value = process.env[name]?.trim() || (fallbackName ? process.env[fallbackName]?.trim() : '')
  if (!value) throw new Error(`Variável obrigatória ausente: ${name}`)
  return value
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function findPlaywrightChromium() {
  const roots = [
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : '',
    process.env.HOME ? join(process.env.HOME, '.cache', 'ms-playwright') : '',
  ].filter(Boolean)
  for (const root of roots) {
    if (!existsSync(root)) continue
    try {
      for (const dir of readdirSync(root).filter((d) => d.startsWith('chromium-'))) {
        for (const rel of [
          ['chrome-win64', 'chrome.exe'],
          ['chrome-win', 'chrome.exe'],
          ['chrome-linux', 'chrome'],
        ]) {
          const candidate = join(root, dir, ...rel)
          if (existsSync(candidate)) return candidate
        }
      }
    } catch {
      // ignora diretórios inacessíveis
    }
  }
  return null
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    findPlaywrightChromium(),
  ].filter(Boolean)
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  for (const cmd of [
    'google-chrome',
    'google-chrome-stable',
    'chromium-browser',
    'chromium',
    'chrome',
    'msedge',
  ]) {
    const res = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], {
      encoding: 'utf8',
    })
    if (res.status === 0 && res.stdout.trim()) return res.stdout.trim().split(/\r?\n/)[0].trim()
  }
  throw new Error('Nenhum binário do Chrome/Chromium encontrado. Defina CHROME_BIN.')
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForUrl(url, timeoutMs = 25_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return res
    } catch {
      // tenta novamente
    }
    await sleep(250)
  }
  throw new Error(`Timeout aguardando ${url}`)
}

class CdpClient {
  constructor(ws, label) {
    this.ws = ws
    this.label = label
    this.id = 0
    this.pending = new Map()
    this.listeners = new Map()
    this.errors = []
    this.rpcCalls = []
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) rej(new Error(`[${this.label}] ${msg.error.message}`))
        else res(msg.result)
        return
      }
      if (!msg.method) return
      for (const handler of this.listeners.get(msg.method) ?? []) void handler(msg.params)
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails
        this.errors.push(`${d?.text ?? 'Runtime exception'}: ${d?.exception?.description ?? ''}`)
      } else if (msg.method === 'Log.entryAdded') {
        const entry = msg.params?.entry
        if (entry?.level === 'error' && !(entry.url ?? '').endsWith('/favicon.ico')) {
          this.errors.push(`Log error: ${entry.text} (${entry.url ?? ''})`)
        }
      } else if (msg.method === 'Network.requestWillBeSent') {
        const req = msg.params?.request
        const match = /\/rest\/v1\/rpc\/([a-z0-9_]+)/.exec(req?.url ?? '')
        if (match && req.method === 'POST' && req.postData) {
          let body
          try {
            body = JSON.parse(req.postData)
          } catch {
            body = { raw: req.postData.slice(0, 120) }
          }
          this.rpcCalls.push({ rpc: match[1], body, ts: Date.now() })
        }
      }
    })
  }

  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.id
      this.pending.set(id, { resolve: res, reject: rej })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      throw new Error(
        `[${this.label}] Eval error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception?.description ?? '')}`,
      )
    }
    return res.result?.value
  }

  countRpc(rpcName) {
    return this.rpcCalls.filter((call) => call.rpc === rpcName).length
  }
}

function isTransientNavigationEvalError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return /Execution context was destroyed|Cannot find context with specified id|Inspected target navigated or closed/i.test(
    message,
  )
}

async function bodyText(cdp) {
  try {
    return await cdp.eval(`(document.body?.innerText ?? '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ')`)
  } catch (error) {
    if (isTransientNavigationEvalError(error)) return ''
    throw error
  }
}

async function waitForCondition(cdp, expression, description, timeoutMs = 15_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      if (await cdp.eval(expression)) return
    } catch (error) {
      if (!isTransientNavigationEvalError(error)) throw error
    }
    await sleep(120)
  }
  const snippet = (await bodyText(cdp)).slice(0, 1800)
  throw new Error(
    `[${cdp.label}] Condição não atendida em ${timeoutMs}ms: ${description}\nTela:\n${snippet}`,
  )
}

async function waitForText(cdp, text, timeoutMs = 15_000) {
  await waitForCondition(
    cdp,
    `Boolean(document.body) && (document.body.innerText || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').includes(${JSON.stringify(text)})`,
    `texto "${text}"`,
    timeoutMs,
  )
}

async function clickButton(cdp, textOrAria, scopeSelector = 'body', { exact = true, timeoutMs = 12_000 } = {}) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    let clicked = false
    try {
      clicked = await cdp.eval(`(() => {
        const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body;
        if (!scope) return false;
        const target = ${JSON.stringify(textOrAria)};
        const buttons = Array.from(scope.querySelectorAll('button')).filter((b) => {
          if (b.disabled) return false;
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        const match = buttons.find((b) => {
          const label = (b.getAttribute('aria-label') || '').trim();
          const text = (b.innerText || '').trim().replace(/\\s+/g, ' ');
          return ${exact ? 'text === target || label === target' : 'text.includes(target) || label.includes(target)'};
        });
        if (!match) return false;
        match.scrollIntoView({ block: 'center', inline: 'center' });
        match.click();
        return true;
      })()`)
    } catch (error) {
      if (!isTransientNavigationEvalError(error)) throw error
    }
    if (clicked) return
    await sleep(120)
  }
  const available = await cdp.eval(
    `(() => { const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body; return scope ? Array.from(scope.querySelectorAll('button')).map(b => ({ text: (b.innerText || '').trim().slice(0, 50), aria: b.getAttribute('aria-label'), disabled: b.disabled })).slice(0, 40) : []; })()`,
  )
  throw new Error(
    `[${cdp.label}] Botão não encontrado/habilitado em "${scopeSelector}": "${textOrAria}". Disponíveis: ${JSON.stringify(available).slice(0, 1500)}`,
  )
}

async function setFieldByLabel(cdp, labelText, value, { exact = true } = {}) {
  const ok = await cdp.eval(`(() => {
    const target = ${JSON.stringify(labelText)};
    const label = Array.from(document.querySelectorAll('label')).find((l) => {
      const txt = (l.innerText || '').trim().replace(/\\s+/g, ' ');
      return ${exact ? 'txt === target' : 'txt.includes(target)'};
    });
    if (!label) return false;
    const el = label.htmlFor ? document.getElementById(label.htmlFor) : label.querySelector('input, select, textarea');
    if (!el) return false;
    const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    el.focus();
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value === ${JSON.stringify(value)};
  })()`)
  if (!ok) throw new Error(`[${cdp.label}] Campo "${labelText}" ausente ou sem valor "${value}".`)
}

async function launchIsolatedChrome({ chromeBin, cdpPort, profileDir, width, height, mobile, label }) {
  const proc = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      `--window-size=${width},${height}`,
      `http://127.0.0.1:${APP_PORT}/`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const targets = await (await waitForUrl(`http://127.0.0.1:${cdpPort}/json/list`, 60_000)).json()
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
  if (!pageTarget) throw new Error(`[${label}] Alvo CDP page não encontrado: ${JSON.stringify(targets)}`)
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true })
    ws.addEventListener('error', rej, { once: true })
  })
  const cdp = new CdpClient(ws, label)
  for (const domain of ['Page', 'Runtime', 'DOM', 'Log', 'Network']) await cdp.send(`${domain}.enable`)
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: mobile ? 2 : 1,
    mobile,
  })
  return { proc, ws, cdp }
}

async function login(cdp, email, password, companyName) {
  await waitForText(cdp, 'Entrar no Lote a Lote')
  await setFieldByLabel(cdp, 'E-mail', email)
  await setFieldByLabel(cdp, 'Senha', password)
  await clickButton(cdp, 'Entrar', 'form')
  await waitForText(cdp, companyName)
}

function rpcData(res, label) {
  if (res.error) throw new Error(`${label}: ${res.error.message}`)
  const row = Array.isArray(res.data) ? res.data[0] : res.data
  return row?.response_payload ?? row
}

async function signedClient(supabaseUrl, publishableKey, email, password) {
  const client = createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  const { error } = await client.auth.signInWithPassword({ email, password })
  if (error) throw new Error(`Falha ao autenticar ${email}: ${error.message}`)
  return client
}

async function businessDate(pgClient, timezone, offsetDays = 0) {
  const res = await pgClient.query(
    `select (((now() at time zone $1)::date) + $2::integer)::text as d`,
    [timezone, offsetDays],
  )
  return res.rows[0].d
}

async function seedUnit(ctx, { key, category, title, costCents, priceCents }) {
  const { client, pgClient, company, runId } = ctx
  const entry = await businessDate(pgClient, company.timezone, -5)
  const res = await client.rpc('create_acquisition_with_items', {
    p_company_id: company.id,
    p_idempotency_key: `mvp01-ca17-acq-${key}-${runId}`,
    p_acquisition_type: 'single_item',
    p_title: `Compra ${title}`,
    p_competence_date: entry,
    p_contracted_amount_cents: costCents,
    p_allocation_mode: 'manual',
    p_notes: null,
    p_items: [
      {
        category,
        title,
        condition: 'used',
        allocated_cost_cents: costCents,
        listed_price_cents: priceCents,
      },
    ],
  })
  const payload = rpcData(res, `Falha ao criar aquisição ${key}`)
  const itemId = payload.items[0].id
  const techDate = await businessDate(pgClient, company.timezone, -4)
  const tech = await client.rpc('record_inventory_item_technical_event', {
    p_company_id: company.id,
    p_idempotency_key: `mvp01-ca17-tech-${key}-${runId}`,
    p_item_id: itemId,
    p_expected_version: 1,
    p_record_kind: 'inspection',
    p_business_date: techDate,
    p_summary: `Triagem sintética ${key}`,
    p_target_status: 'available',
    p_direct_cost_cents: null,
    p_cost_description: null,
  })
  if (tech.error) throw new Error(`Falha ao disponibilizar ${key}: ${tech.error.message}`)
  const row = (
    await pgClient.query(
      `select sku, listed_price_cents::int as price, version from public.inventory_items where id = $1`,
      [itemId],
    )
  ).rows[0]
  return { id: itemId, sku: row.sku, title, price: row.price, version: row.version }
}

async function updateItemPriceInDesktopUi(cdp, newPriceInputText, expectedFormattedPrice) {
  await clickButton(cdp, 'Alterar preço anunciado', 'main')
  await setFieldByLabel(cdp, 'Novo preço anunciado', newPriceInputText, { exact: false })
  await clickButton(cdp, 'Revisar alteração', 'main')
  await clickButton(cdp, 'Confirmar alteração de preço', 'main')
  await waitForCondition(
    cdp,
    `(() => {
      const hasConfirmBtn = Array.from(document.querySelectorAll('main button')).some((b) => (b.innerText || '').includes('Confirmar alteração de preço'));
      if (hasConfirmBtn) return false;
      const dt = Array.from(document.querySelectorAll('main dt')).find((el) => (el.textContent || '').trim() === 'Preço anunciado atual');
      const dd = dt?.nextElementSibling;
      return Boolean(dd && (dd.textContent || '').replace(/\\u00a0/g, ' ').trim() === ${JSON.stringify(expectedFormattedPrice)});
    })()`,
    `preço anunciado atual confirmado no desktop como ${expectedFormattedPrice}`,
  )
}

async function reloadPage(cdp) {
  const loaded = new Promise((resolveLoad, rejectLoad) => {
    const timer = setTimeout(() => {
      cdp.listeners.delete('Page.loadEventFired')
      rejectLoad(new Error(`[${cdp.label}] Timeout aguardando Page.loadEventFired após Page.reload.`))
    }, 20_000)
    cdp.listeners.set('Page.loadEventFired', [
      () => {
        clearTimeout(timer)
        cdp.listeners.delete('Page.loadEventFired')
        resolveLoad()
      },
    ])
  })
  await cdp.send('Page.reload', { ignoreCache: false })
  await loaded
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const password = `Sintetica!CA17#${runId}`
  const A = {
    email: `e2e-ca17-a-${runId}@exemplo.invalid`,
    name: `Loja E2E CA-17 Alfa ${runId}`,
    timezone: 'America/Sao_Paulo',
  }
  const B = {
    email: `e2e-ca17-b-${runId}@exemplo.invalid`,
    name: `Loja E2E CA-17 Beta ${runId}`,
    timezone: 'America/Sao_Paulo',
  }

  A.owner = await provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email: A.email,
    password,
    companyName: A.name,
    timezone: A.timezone,
  })
  B.owner = await provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email: B.email,
    password,
    companyName: B.name,
    timezone: B.timezone,
  })
  A.id = A.owner.company.id
  B.id = B.owner.company.id

  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let desktop = null
  let mobile = null
  const desktopProfileDir = await mkdtemp(join(tmpdir(), 'hm-ca17-desktop-'))
  const mobileProfileDir = await mkdtemp(join(tmpdir(), 'hm-ca17-mobile-'))

  try {
    // === 1. Semeadura sintética nas Empresas A e B ===
    const authA = await signedClient(supabaseUrl, publishableKey, A.email, password)
    const authB = await signedClient(supabaseUrl, publishableKey, B.email, password)
    const itemA1 = await seedUnit(
      { client: authA, pgClient, company: A, runId },
      {
        key: 'a1',
        category: 'GPU',
        title: 'RTX 4070 CA17 Alvo',
        costCents: 150_000,
        priceCents: 210_000,
      },
    )
    const itemA2 = await seedUnit(
      { client: authA, pgClient, company: A, runId },
      {
        key: 'a2',
        category: 'SSD',
        title: 'SSD NVMe CA17 Controle',
        costCents: 25_000,
        priceCents: 45_000,
      },
    )
    const itemB1 = await seedUnit(
      { client: authB, pgClient, company: B, runId },
      {
        key: 'b1',
        category: 'CPU',
        title: 'Ryzen 7 Empresa B CA17',
        costCents: 110_000,
        priceCents: 180_000,
      },
    )

    // === 2. App (Vite) + duas instâncias Chromium isoladas ===
    viteProc = spawn(
      process.execPath,
      [VITE_BIN, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'],
      {
        cwd: REPO_DIR,
        env: {
          ...process.env,
          VITE_SUPABASE_URL: supabaseUrl,
          VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    await waitForUrl(`http://127.0.0.1:${APP_PORT}/`)

    desktop = await launchIsolatedChrome({
      chromeBin,
      cdpPort: CDP_PORT_DESKTOP,
      profileDir: desktopProfileDir,
      width: 1280,
      height: 900,
      mobile: false,
      label: 'desktop',
    })
    mobile = await launchIsolatedChrome({
      chromeBin,
      cdpPort: CDP_PORT_MOBILE,
      profileDir: mobileProfileDir,
      width: 390,
      height: 844,
      mobile: true,
      label: 'mobile',
    })

    // Ambas as sessões autenticam na mesma empresa sintética A em perfis isolados.
    await login(desktop.cdp, A.email, password, A.name)
    await login(mobile.cdp, A.email, password, A.name)

    // === 3. Cenário 1: Lista de Estoque — dado antigo detectado -> foco reconsulta com filtro ===
    await clickButton(mobile.cdp, 'Estoque', MOBILE_NAV)
    await waitForText(mobile.cdp, itemA1.title)
    await waitForText(mobile.cdp, itemA2.title)

    // Aplica filtro de busca na sessão móvel para garantir preservação na recuperação.
    await setFieldByLabel(mobile.cdp, 'Buscar por modelo, marca, categoria ou SKU', 'Alvo', {
      exact: false,
    })
    await clickButton(mobile.cdp, 'Filtros', 'main', { exact: false })
    await clickButton(mobile.cdp, 'Aplicar busca e filtros', 'main')
    const resultsOnlyExpr = `(() => {
      const main = document.querySelector('main');
      if (!main) return '';
      const clone = main.cloneNode(true);
      clone.querySelectorAll('form, select, option, datalist').forEach((n) => n.remove());
      return (clone.textContent || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ');
    })()`
    await waitForCondition(
      mobile.cdp,
      `(() => { const t = ${resultsOnlyExpr}; return t.includes(${JSON.stringify(itemA1.title)}) && !t.includes(${JSON.stringify(itemA2.title)}) && t.includes('R$ 2.100,00'); })()`,
      'lista móvel filtrada com preço inicial R$ 2.100,00',
    )

    // Verifica ausência de polling em repouso.
    const mobileListReadsBeforeIdle = mobile.cdp.countRpc('query_company_inventory')
    await sleep(1_500)
    assert(
      mobile.cdp.countRpc('query_company_inventory') === mobileListReadsBeforeIdle,
      `Polling indevido detectado na sessão móvel em repouso (${mobile.cdp.countRpc('query_company_inventory')} vs ${mobileListReadsBeforeIdle}).`,
    )

    // Sessão desktop abre o mesmo item e altera o preço anunciado de R$ 2.100,00 para R$ 2.350,00.
    await clickButton(desktop.cdp, 'Estoque', SIDEBAR)
    await waitForText(desktop.cdp, itemA1.title)
    await clickButton(desktop.cdp, `Ver detalhe de ${itemA1.title} (${itemA1.sku})`, 'main')
    await waitForText(desktop.cdp, 'R$ 2.100,00')
    await updateItemPriceInDesktopUi(desktop.cdp, '2350,00', 'R$ 2.350,00')

    const dbAfterFirstEdit = (
      await pgClient.query(
        `select listed_price_cents::int as price, version from public.inventory_items where id = $1`,
        [itemA1.id],
      )
    ).rows[0]
    assert(
      dbAfterFirstEdit.price === 235_000,
      `Preço esperado no banco = 235000, obtido = ${dbAfterFirstEdit.price}`,
    )

    // PROVA DE DETECÇÃO DE DADO ANTIGO: antes de voltar ao foco, a sessão móvel ainda exibe o preço antigo.
    const staleMobileListText = await bodyText(mobile.cdp)
    assert(
      staleMobileListText.includes('R$ 2.100,00') && !staleMobileListText.includes('R$ 2.350,00'),
      `A sessão móvel deveria ainda exibir o dado antigo (R$ 2.100,00) antes do retorno ao foco. Texto: ${staleMobileListText.slice(0, 600)}`,
    )

    // Sessão móvel volta ao foco com rajada de eventos do mesmo retorno (visibilidade + foco + online):
    // deve coalescer em EXATAMENTE 1 reconsulta preservando o filtro "Alvo".
    const mobileReadsBeforeFocus = mobile.cdp.countRpc('query_company_inventory')
    await mobile.cdp.send('Page.bringToFront')
    await mobile.cdp.eval(`(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
    })()`)

    await waitForCondition(
      mobile.cdp,
      `(() => { const t = ${resultsOnlyExpr}; return t.includes('R$ 2.350,00') && !t.includes('R$ 2.100,00') && !t.includes(${JSON.stringify(itemA2.title)}); })()`,
      'lista móvel atualizada para R$ 2.350,00 preservando filtro Alvo',
    )
    await sleep(300)
    const focusRecoveryCalls = mobile.cdp.rpcCalls
      .filter((c) => c.rpc === 'query_company_inventory')
      .slice(mobileReadsBeforeFocus)
    assert(
      focusRecoveryCalls.length === 1,
      `Esperada exatamente 1 reconsulta coalescida ao voltar ao foco, obtidas ${focusRecoveryCalls.length}.`,
    )
    assert(
      focusRecoveryCalls[0].body?.p_company_id === A.id &&
        focusRecoveryCalls[0].body?.p_search === 'Alvo',
      `Reconsulta de lista deveria preservar empresa A e filtro Alvo: ${JSON.stringify(focusRecoveryCalls[0].body)}`,
    )
    assert(
      mobile.cdp.countRpc('change_inventory_item_listed_price') === 0,
      'Sessão móvel não pode disparar gravação ao recuperar foco na lista.',
    )

    // === 4. Cenário 2: Resposta antiga segurada em voo -> recuperação com ela pendente -> 1 única releitura subsequente ===
    const pausedResponses = []
    await mobile.cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*query_company_inventory*', requestStage: 'Response' }],
    })
    mobile.cdp.listeners.set('Fetch.requestPaused', [
      (params) => {
        if (params.request?.method !== 'POST') {
          void mobile.cdp.send('Fetch.continueResponse', { requestId: params.requestId }).catch(() => {})
          return
        }
        pausedResponses.push(params.requestId)
      },
    ])

    // Dispara leitura padrão da lista que captura a versão antiga (R$ 2.350,00) no Postgres e tem a RESPOSTA segurada.
    const readsBeforeHeldResponse = mobile.cdp.countRpc('query_company_inventory')
    await clickButton(mobile.cdp, 'Atualizar', 'main')
    const startPauseWait = Date.now()
    while (pausedResponses.length === 0) {
      if (Date.now() - startPauseWait > 8_000) {
        throw new Error('[mobile] Resposta antiga em voo não foi interceptada via CDP Fetch (Response).')
      }
      await sleep(80)
    }

    // Enquanto a RESPOSTA antiga (R$ 2.350,00) está segurada, desktop grava o novo preço R$ 2.420,00.
    await updateItemPriceInDesktopUi(desktop.cdp, '2420,00', 'R$ 2.420,00')
    const dbAfterHeldEdit = (
      await pgClient.query(
        `select listed_price_cents::int as price, version from public.inventory_items where id = $1`,
        [itemA1.id],
      )
    ).rows[0]
    assert(
      dbAfterHeldEdit.price === 242_000,
      `Preço esperado no banco durante resposta segurada = 242000, obtido = ${dbAfterHeldEdit.price}`,
    )

    // Com a resposta antiga ainda pendente, sessão móvel recebe eventos de retorno:
    // NENHUMA segunda consulta paralela pode ser iniciada enquanto a primeira não terminar.
    await mobile.cdp.eval(`(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    })()`)
    await sleep(500)
    assert(
      mobile.cdp.countRpc('query_company_inventory') === readsBeforeHeldResponse + 1 &&
        pausedResponses.length === 1,
      `Nenhuma segunda leitura paralela pode disparar com a resposta antiga pendente (rpcs=${mobile.cdp.countRpc('query_company_inventory') - readsBeforeHeldResponse}, paused=${pausedResponses.length}).`,
    )

    // Desabilita a interceptação para a releitura subsequente e libera a RESPOSTA antiga (R$ 2.350,00):
    // a tela móvel deve disparar EXATAMENTE 1 releitura sequencial e exibir R$ 2.420,00 (nunca ficar presa em R$ 2.350,00).
    await mobile.cdp.send('Fetch.continueResponse', { requestId: pausedResponses[0] })
    await mobile.cdp.send('Fetch.disable')
    mobile.cdp.listeners.delete('Fetch.requestPaused')

    await waitForCondition(
      mobile.cdp,
      `(() => { const t = ${resultsOnlyExpr}; return t.includes('R$ 2.420,00') && !t.includes('R$ 2.350,00') && !t.includes(${JSON.stringify(itemA2.title)}); })()`,
      'lista móvel atualizada para R$ 2.420,00 via releitura subsequente única após entrega da resposta antiga',
    )
    await sleep(300)
    const heldFlowCalls = mobile.cdp.rpcCalls
      .filter((c) => c.rpc === 'query_company_inventory')
      .slice(readsBeforeHeldResponse)
    assert(
      heldFlowCalls.length === 2,
      `Esperadas exatamente 2 consultas sequenciais (1 resposta antiga + 1 releitura final), obtidas ${heldFlowCalls.length}.`,
    )
    assert(
      heldFlowCalls[1].body?.p_company_id === A.id && heldFlowCalls[1].body?.p_search === 'Alvo',
      `Releitura subsequente deveria preservar empresa A e filtro Alvo: ${JSON.stringify(heldFlowCalls[1].body)}`,
    )

    // === 5. Cenário 3: Ficha do item — offline/reconexão (online nativo) + preservação de rascunho ===
    await clickButton(mobile.cdp, `Ver detalhe de ${itemA1.title} (${itemA1.sku})`, 'main')
    await waitForText(mobile.cdp, 'R$ 2.420,00')

    // Abre revisão de preço na sessão móvel sem confirmar (rascunho em preparação).
    await clickButton(mobile.cdp, 'Alterar preço anunciado', 'main')
    await setFieldByLabel(mobile.cdp, 'Novo preço anunciado', '2450,00', { exact: false })
    await clickButton(mobile.cdp, 'Revisar alteração', 'main')
    await waitForText(mobile.cdp, 'Confirmar alteração de preço')

    // Coloca sessão móvel offline de verdade via CDP Network.emulateNetworkConditions.
    await mobile.cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    })
    await waitForCondition(mobile.cdp, `navigator.onLine === false`, 'sessão móvel offline')

    // Sessão desktop atualiza novamente o preço de R$ 2.420,00 para R$ 2.490,00.
    await updateItemPriceInDesktopUi(desktop.cdp, '2490,00', 'R$ 2.490,00')
    const dbAfterSecondEdit = (
      await pgClient.query(
        `select listed_price_cents::int as price, version from public.inventory_items where id = $1`,
        [itemA1.id],
      )
    ).rows[0]
    assert(
      dbAfterSecondEdit.price === 249_000 && dbAfterSecondEdit.version > dbAfterHeldEdit.version,
      `Banco deveria ter R$ 2.490,00 e versão incrementada: ${JSON.stringify(dbAfterSecondEdit)}`,
    )

    // Enquanto offline, a ficha móvel permanece com dado antigo e não tenta consultar.
    const mobileReadsWhileOffline = mobile.cdp.countRpc('query_company_inventory')
    const staleDetailText = await bodyText(mobile.cdp)
    assert(
      staleDetailText.includes('R$ 2.420,00') && !staleDetailText.includes('R$ 2.490,00'),
      `Enquanto offline a ficha móvel deveria ainda mostrar R$ 2.420,00. Texto: ${staleDetailText.slice(0, 600)}`,
    )

    // Reconecta a sessão móvel: Chromium dispara o evento nativo `online`.
    await mobile.cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    })
    await waitForCondition(mobile.cdp, `navigator.onLine === true`, 'sessão móvel reconectada')

    await waitForCondition(
      mobile.cdp,
      `(() => {
        const t = (document.querySelector('main')?.innerText || '').replace(/\\u00a0/g, ' ');
        const confirmBtn = Array.from(document.querySelectorAll('main button')).find((b) => (b.innerText || '').includes('Confirmar alteração de preço'));
        return t.includes('R$ 2.490,00') && t.includes('Revisão desatualizada — nova conferência obrigatória') && Boolean(confirmBtn?.disabled);
      })()`,
      'ficha móvel reconsultada ao reconectar com preço R$ 2.490,00 e rascunho preservado como desatualizado',
    )

    const reconnectCalls = mobile.cdp.rpcCalls
      .filter((c) => c.rpc === 'query_company_inventory')
      .slice(mobileReadsWhileOffline)
    assert(
      reconnectCalls.length >= 1 &&
        reconnectCalls.some(
          (call) => call.body?.p_company_id === A.id && call.body?.p_item_id === itemA1.id,
        ),
      `Reconexão deveria reconsultar a ficha do item A1: ${JSON.stringify(reconnectCalls.map((c) => c.body))}`,
    )
    assert(
      mobile.cdp.countRpc('change_inventory_item_listed_price') === 0,
      'Sessão móvel não pode repetir nem enviar gravação ao reconectar na ficha.',
    )

    // === 5b. Cenário conflito: confirmação móvel desatualizada recusada pelo servidor, sem sobrescrever ===
    await clickButton(mobile.cdp, 'Revisar novamente com os dados atuais', 'main')
    await setFieldByLabel(mobile.cdp, 'Novo preço anunciado', '2510,00', { exact: false })
    await clickButton(mobile.cdp, 'Revisar alteração', 'main')
    await waitForText(mobile.cdp, 'Confirmar alteração de preço')
    const conflictWritesBefore = mobile.cdp.countRpc('change_inventory_item_listed_price')

    // Desktop grava R$ 2.520,00 enquanto a revisão móvel (preço anterior R$ 2.490,00) segue aberta e sem releitura.
    const dbBeforeConflictEdit = (
      await pgClient.query(
        `select listed_price_cents::int as price, version from public.inventory_items where id = $1`,
        [itemA1.id],
      )
    ).rows[0]
    await updateItemPriceInDesktopUi(desktop.cdp, '2520,00', 'R$ 2.520,00')
    const dbAfterConflictEdit = (
      await pgClient.query(
        `select listed_price_cents::int as price, version from public.inventory_items where id = $1`,
        [itemA1.id],
      )
    ).rows[0]
    assert(
      dbAfterConflictEdit.price === 252_000 && dbAfterConflictEdit.version > dbBeforeConflictEdit.version,
      `Banco deveria ter R$ 2.520,00 com versão incrementada: ${JSON.stringify({ dbBeforeConflictEdit, dbAfterConflictEdit })}`,
    )

    await clickButton(mobile.cdp, 'Confirmar alteração de preço', 'main')
    await waitForText(mobile.cdp, 'Conflito de concorrência detectado')
    await waitForText(mobile.cdp, 'Nenhuma sobrescrita foi aplicada.')
    const conflictText = await bodyText(mobile.cdp)
    assert(
      conflictText.includes('Esta unidade foi atualizada em outra operação') &&
        conflictText.includes(`Versão esperada: v${dbBeforeConflictEdit.version}`) &&
        conflictText.includes(`Versão atual no banco: v${dbAfterConflictEdit.version}`),
      `A tela móvel deveria explicar o conflito com as duas versões. Texto: ${conflictText.slice(0, 900)}`,
    )
    const conflictCalls = mobile.cdp.rpcCalls
      .filter((call) => call.rpc === 'change_inventory_item_listed_price')
      .slice(conflictWritesBefore)
    assert(
      conflictCalls.length === 1 &&
        conflictCalls[0].body?.p_new_listed_price_cents === 251_000 &&
        conflictCalls[0].body?.p_expected_version === dbBeforeConflictEdit.version,
      `Esperada exatamente 1 tentativa de gravação com a versão revisada: ${JSON.stringify(conflictCalls.map((c) => c.body))}`,
    )
    const dbAfterConflictAttempt = (
      await pgClient.query(
        `select listed_price_cents::int as price, version from public.inventory_items where id = $1`,
        [itemA1.id],
      )
    ).rows[0]
    assert(
      JSON.stringify(dbAfterConflictAttempt) === JSON.stringify(dbAfterConflictEdit),
      `A gravação móvel desatualizada não pode alterar preço nem versão: ${JSON.stringify({ dbAfterConflictEdit, dbAfterConflictAttempt })}`,
    )

    // Recarregar a unidade mostra o preço do desktop e não repete a gravação.
    await clickButton(mobile.cdp, 'Recarregar unidade', 'main')
    await waitForCondition(
      mobile.cdp,
      `(() => { const t = (document.querySelector('main')?.innerText || '').replace(/\\u00a0/g, ' '); return t.includes('R$ 2.520,00') && !t.includes('Conflito de concorrência detectado'); })()`,
      'ficha móvel recarregada com o preço R$ 2.520,00 do desktop após o conflito',
    )
    assert(
      mobile.cdp.countRpc('change_inventory_item_listed_price') === conflictWritesBefore + 1,
      'Recarregar após o conflito não pode enviar nova gravação.',
    )

    // === 6. Cenário 4: Isolamento usuário/empresa após trocar para Empresa B ===
    await clickButton(mobile.cdp, 'Sair', 'body')
    await waitForText(mobile.cdp, 'Entrar no Lote a Lote')

    const mobileRpcStartB = mobile.cdp.rpcCalls.length
    await login(mobile.cdp, B.email, password, B.name)
    await clickButton(mobile.cdp, 'Estoque', MOBILE_NAV)
    await waitForText(mobile.cdp, itemB1.title)
    await waitForText(mobile.cdp, 'R$ 1.800,00')

    // Dispara recuperação em foco/online na Empresa B.
    const mobileReadsBeforeFocusB = mobile.cdp.countRpc('query_company_inventory')
    await mobile.cdp.eval(`(() => { window.dispatchEvent(new Event('focus')); })()`)
    await waitForCondition(
      mobile.cdp,
      `(() => (document.querySelector('main')?.innerText || '').includes(${JSON.stringify(itemB1.title)}))()`,
      'estoque da empresa B visível após foco',
    )
    const startWaitB = Date.now()
    while (mobile.cdp.countRpc('query_company_inventory') <= mobileReadsBeforeFocusB) {
      if (Date.now() - startWaitB > 8_000) {
        throw new Error('[mobile] Foco na Empresa B não disparou reconsulta de estoque.')
      }
      await sleep(80)
    }
    await sleep(300)

    const mobileTextB = await bodyText(mobile.cdp)
    assert(
      !mobileTextB.includes(itemA1.title) &&
        !mobileTextB.includes(itemA2.title) &&
        !mobileTextB.includes('R$ 2.490,00'),
      `Vazamento de dados da Empresa A na sessão da Empresa B: ${mobileTextB.slice(0, 800)}`,
    )
    const companyBRpcs = mobile.cdp.rpcCalls
      .slice(mobileRpcStartB)
      .filter((call) => call.rpc === 'query_company_inventory')
    assert(
      companyBRpcs.length >= 2 && companyBRpcs.every((call) => call.body?.p_company_id === B.id),
      `Todas as consultas de estoque após login em B devem usar p_company_id=B: ${JSON.stringify(companyBRpcs.map((c) => c.body))}`,
    )

    // === 7. Cenário 5: sessão expirada no meio do uso (resposta 401 PGRST301 simulada via CDP Fetch) ===
    const writesBeforeExpiry = mobile.cdp.countRpc('change_inventory_item_listed_price')
    const expiredAnswers = []
    await mobile.cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*query_company_inventory*', requestStage: 'Request' }],
    })
    mobile.cdp.listeners.set('Fetch.requestPaused', [
      (params) => {
        if (params.request?.method !== 'POST') {
          // Pré-voo CORS e demais métodos seguem normalmente.
          void mobile.cdp.send('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {})
          return
        }
        expiredAnswers.push(params.requestId)
        void mobile.cdp
          .send('Fetch.fulfillRequest', {
            requestId: params.requestId,
            responseCode: 401,
            responseHeaders: [
              { name: 'Content-Type', value: 'application/json' },
              { name: 'Access-Control-Allow-Origin', value: '*' },
            ],
            body: Buffer.from(
              JSON.stringify({ code: 'PGRST301', message: 'JWT expired', details: null, hint: null }),
            ).toString('base64'),
          })
          .catch(() => {})
      },
    ])
    await mobile.cdp.eval(`(() => { window.dispatchEvent(new Event('focus')); })()`)
    await waitForText(mobile.cdp, 'Entrar no Lote a Lote')
    await waitForText(mobile.cdp, 'Sua sessão expirou. Entre novamente para continuar.')
    await mobile.cdp.send('Fetch.disable')
    mobile.cdp.listeners.delete('Fetch.requestPaused')

    const expiredText = await bodyText(mobile.cdp)
    assert(expiredAnswers.length >= 1, 'A consulta de estoque deveria ter recebido a resposta de sessão expirada.')
    assert(
      !expiredText.includes(itemB1.title) && !expiredText.includes('R$ 1.800,00') && !expiredText.includes(B.name),
      `Após a expiração nenhum dado da empresa pode continuar na tela: ${expiredText.slice(0, 600)}`,
    )
    assert(
      mobile.cdp.countRpc('change_inventory_item_listed_price') === writesBeforeExpiry,
      'A expiração não pode disparar nem repetir gravações.',
    )

    // Entrar de novo restaura a lista da empresa B, sem dado de A.
    await login(mobile.cdp, B.email, password, B.name)
    await clickButton(mobile.cdp, 'Estoque', MOBILE_NAV)
    await waitForText(mobile.cdp, itemB1.title)
    const reloginText = await bodyText(mobile.cdp)
    assert(
      !reloginText.includes('Sua sessão expirou') && !reloginText.includes(itemA1.title),
      `Depois de entrar de novo a tela deve voltar limpa à empresa B: ${reloginText.slice(0, 600)}`,
    )

    // === 8. Cenário 6: recuperação de preço com resposta perdida (servidor grava, navegador perde a resposta) ===
    // Sessão desktop (Empresa A) no item de controle A2: o POST de change_inventory_item_listed_price chega ao
    // servidor, mas a resposta é derrubada via CDP (ConnectionReset). O app deve mostrar resultado incerto, e a
    // recarga deve recuperar o resultado só por consulta (get_idempotent_command_result), sem novo POST de gravação.
    const LOST_PRICE_CENTS = 261_000
    const LOST_PRICE_TEXT = 'R$ 2.610,00'
    const PRICE_COMMAND = 'change_inventory_item_listed_price'
    const RECOVERY_BANNER =
      'Alteração de preço anterior recuperada após recarga: já havia sido confirmada no banco (sem duplicação).'
    // O app guarda o marcador em sessionStorage (sobrevive à recarga); localStorage é conferido por garantia.
    const pendingMarkerExpr = `(() => {
      const keys = [];
      for (const storage of [window.sessionStorage, window.localStorage]) {
        for (let i = 0; i < storage.length; i += 1) {
          const key = storage.key(i);
          if (key && key.startsWith('hm:est02:pending-price-change:')) keys.push(key);
        }
      }
      return keys;
    })()`

    await clickButton(desktop.cdp, 'Voltar ao estoque', 'main')
    await waitForText(desktop.cdp, itemA2.title)
    await clickButton(desktop.cdp, `Ver detalhe de ${itemA2.title} (${itemA2.sku})`, 'main')
    await waitForText(desktop.cdp, 'Alterar preço anunciado')
    const dbBeforeLost = (
      await pgClient.query(
        `select listed_price_cents::int as price, version from public.inventory_items where id = $1`,
        [itemA2.id],
      )
    ).rows[0]
    assert(
      dbBeforeLost.price === itemA2.price && dbBeforeLost.price !== LOST_PRICE_CENTS,
      `Preço inicial do item de controle A2 inesperado no banco: ${dbBeforeLost.price}`,
    )

    const lostRpcStart = desktop.cdp.rpcCalls.length
    const lostResponses = []
    desktop.cdp.listeners.set('Fetch.requestPaused', [
      (params) => {
        if (params.request?.method === 'POST' && lostResponses.length === 0) {
          lostResponses.push(params.requestId)
          void desktop.cdp
            .send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'ConnectionReset' })
            .catch(() => {})
          return
        }
        void desktop.cdp.send('Fetch.continueResponse', { requestId: params.requestId }).catch(() => {})
      },
    ])
    await desktop.cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: `*/rest/v1/rpc/${PRICE_COMMAND}*`, requestStage: 'Response' }],
    })

    await clickButton(desktop.cdp, 'Alterar preço anunciado', 'main')
    await setFieldByLabel(desktop.cdp, 'Novo preço anunciado', '2610,00', { exact: false })
    await clickButton(desktop.cdp, 'Revisar alteração', 'main')
    await clickButton(desktop.cdp, 'Confirmar alteração de preço', 'main')
    await waitForText(desktop.cdp, 'Resultado incerto após perda da resposta')
    await waitForText(desktop.cdp, 'Verificar se já foi confirmada')
    await desktop.cdp.send('Fetch.disable')
    desktop.cdp.listeners.delete('Fetch.requestPaused')

    assert(
      lostResponses.length === 1,
      `Esperava derrubar exatamente 1 resposta de ${PRICE_COMMAND}, derrubou ${lostResponses.length}.`,
    )
    const uncertainText = await bodyText(desktop.cdp)
    assert(
      !uncertainText.includes('Preço anunciado atualizado de') &&
        !uncertainText.includes('Não foi possível concluir a alteração') &&
        !uncertainText.includes('Conflito de concorrência detectado'),
      `Com a resposta perdida a tela não pode declarar sucesso nem falha definitiva: ${uncertainText.slice(0, 600)}`,
    )
    assert(
      uncertainText.includes('Reenviar mesma confirmação') &&
        uncertainText.includes('Cancelar tentativa anterior no servidor'),
      'A tela deve oferecer reenvio da mesma confirmação, verificação e cancelamento da tentativa incerta.',
    )

    const lostWrites = desktop.cdp.rpcCalls.slice(lostRpcStart).filter((call) => call.rpc === PRICE_COMMAND)
    assert(lostWrites.length === 1, `Esperava 1 POST de ${PRICE_COMMAND} até aqui, obtido ${lostWrites.length}.`)
    const lostKey = lostWrites[0].body?.p_idempotency_key
    assert(typeof lostKey === 'string' && lostKey.length > 0, 'POST derrubado sem p_idempotency_key.')
    assert(
      lostWrites[0].body?.p_new_listed_price_cents === LOST_PRICE_CENTS,
      `POST derrubado com preço inesperado: ${JSON.stringify(lostWrites[0].body)}`,
    )
    const markersAfterLoss = await desktop.cdp.eval(pendingMarkerExpr)
    assert(
      markersAfterLoss.length === 1,
      `O marcador de pendência de preço deveria existir após a perda da resposta: ${JSON.stringify(markersAfterLoss)}`,
    )

    // O servidor gravou: um único registro de comando e um único evento com o preço novo.
    const lostDb = async () => {
      const executions = await pgClient.query(
        `select id, status from internal.command_executions
          where company_id = $1 and command_type = $2 and idempotency_key = $3`,
        [A.id, PRICE_COMMAND, lostKey],
      )
      const events = await pgClient.query(
        `select id from public.inventory_item_events
          where company_id = $1 and item_id = $2
            and details ->> 'action' = 'listed_price_change'
            and (details ->> 'new_listed_price_cents')::int = $3`,
        [A.id, itemA2.id, LOST_PRICE_CENTS],
      )
      const item = (
        await pgClient.query(
          `select listed_price_cents::int as price, version from public.inventory_items where id = $1`,
          [itemA2.id],
        )
      ).rows[0]
      return { executions: executions.rows, events: events.rows, item }
    }
    const dbLost = await lostDb()
    assert(
      dbLost.executions.length === 1 && dbLost.executions[0].status === 'completed',
      `Esperava 1 command_execution concluída para a chave perdida: ${JSON.stringify(dbLost.executions)}`,
    )
    assert(
      dbLost.events.length === 1 &&
        dbLost.item.price === LOST_PRICE_CENTS &&
        dbLost.item.version === dbBeforeLost.version + 1,
      `Servidor deveria ter gravado o preço novo uma única vez: ${JSON.stringify({ events: dbLost.events.length, item: dbLost.item, before: dbBeforeLost })}`,
    )

    // Recarga: o app recupera o resultado só por consulta, sem repetir a gravação.
    const recoveryStart = desktop.cdp.rpcCalls.length
    await reloadPage(desktop.cdp)
    await waitForText(desktop.cdp, RECOVERY_BANNER)
    await waitForText(desktop.cdp, LOST_PRICE_TEXT)
    await sleep(600)
    const recoveryCalls = desktop.cdp.rpcCalls.slice(recoveryStart)
    const recoveryChecks = recoveryCalls.filter(
      (call) => call.rpc === 'get_idempotent_command_result' && call.body?.p_command_type === PRICE_COMMAND,
    )
    assert(
      recoveryChecks.length === 1 &&
        recoveryChecks[0].body?.p_idempotency_key === lostKey &&
        recoveryChecks[0].body?.p_company_id === A.id,
      `Esperava 1 consulta de recuperação com a chave perdida: ${JSON.stringify(recoveryChecks.map((c) => c.body))}`,
    )
    assert(
      recoveryCalls.filter((call) => call.rpc === PRICE_COMMAND).length === 0,
      `A recuperação não pode enviar novo POST de ${PRICE_COMMAND}.`,
    )
    const recoveredText = await bodyText(desktop.cdp)
    assert(
      !recoveredText.includes('Resultado incerto após perda da resposta') &&
        !recoveredText.includes('Alteração de preço anterior com resultado incerto'),
      'Depois da recuperação a tela não deve manter o estado incerto.',
    )
    const markersAfterRecovery = await desktop.cdp.eval(pendingMarkerExpr)
    assert(
      markersAfterRecovery.length === 0,
      `O marcador de pendência deveria ser removido após a recuperação: ${JSON.stringify(markersAfterRecovery)}`,
    )
    const dbRecovered = await lostDb()
    assert(
      dbRecovered.executions.length === 1 &&
        dbRecovered.events.length === 1 &&
        dbRecovered.item.price === LOST_PRICE_CENTS &&
        dbRecovered.item.version === dbLost.item.version,
      `A recuperação não pode gravar de novo: ${JSON.stringify({ executions: dbRecovered.executions.length, events: dbRecovered.events.length, item: dbRecovered.item })}`,
    )

    // Segunda recarga: sem marcador, nada de nova consulta de recuperação nem de nova gravação.
    const secondReloadStart = desktop.cdp.rpcCalls.length
    await reloadPage(desktop.cdp)
    await waitForText(desktop.cdp, 'Sair')
    await sleep(1_500)
    const secondReloadCalls = desktop.cdp.rpcCalls
      .slice(secondReloadStart)
      .filter((call) => call.rpc === PRICE_COMMAND || call.rpc === 'get_idempotent_command_result')
    assert(
      secondReloadCalls.length === 0,
      `Nova recarga não pode consultar recuperação nem gravar: ${JSON.stringify(secondReloadCalls.map((c) => c.rpc))}`,
    )
    assert(
      !(await bodyText(desktop.cdp)).includes(RECOVERY_BANNER),
      'A mensagem de recuperação não deve reaparecer na segunda recarga.',
    )
    const dbSecond = await lostDb()
    assert(
      dbSecond.executions.length === 1 &&
        dbSecond.events.length === 1 &&
        dbSecond.item.price === LOST_PRICE_CENTS &&
        dbSecond.item.version === dbLost.item.version,
      `Segunda recarga não pode alterar o banco: ${JSON.stringify(dbSecond)}`,
    )

    // Valida zero erros inesperados de console/runtime em ambas as sessões.
    // Na sessão desktop só é descontada a queda provocada da resposta de preço (ConnectionReset do Cenário 6).
    const lostResponseLogs = desktop.cdp.errors.filter(
      (entry) => entry.includes('ERR_CONNECTION_RESET') && entry.includes(`/rpc/${PRICE_COMMAND}`),
    )
    const unexpectedDesktopErrors = desktop.cdp.errors.filter((entry) => !lostResponseLogs.includes(entry))
    assert(
      lostResponseLogs.length === lostResponses.length && unexpectedDesktopErrors.length === 0,
      `Erros inesperados na sessão desktop (queda provocada=${lostResponseLogs.length}/${lostResponses.length}): ${unexpectedDesktopErrors.join(' | ')}`,
    )
    // O Chromium registra no console as respostas de erro PROVOCADAS de propósito: 1 conflito de versão (HTTP 500
    // do RPC de preço) e as respostas 401 simuladas da consulta de estoque. Só elas são descontadas; qualquer outro
    // erro continua reprovando, e a quantidade de cada uma precisa bater com o que o cenário provocou.
    const conflictLogs = mobile.cdp.errors.filter(
      (entry) => entry.includes('status of 500') && entry.includes('/rpc/change_inventory_item_listed_price'),
    )
    const expiryLogs = mobile.cdp.errors.filter(
      (entry) => entry.includes('status of 401') && entry.includes('/rpc/query_company_inventory'),
    )
    assert(
      conflictLogs.length === conflictCalls.length && expiryLogs.length === expiredAnswers.length,
      `Logs de erro provocados fora do esperado (conflito=${conflictLogs.length}/${conflictCalls.length}, expiração=${expiryLogs.length}/${expiredAnswers.length}).`,
    )
    const unexpectedMobileErrors = mobile.cdp.errors.filter(
      (entry) => !conflictLogs.includes(entry) && !expiryLogs.includes(entry),
    )
    assert(
      unexpectedMobileErrors.length === 0,
      `Erros inesperados na sessão móvel: ${unexpectedMobileErrors.join(' | ')}`,
    )

    console.log(
      JSON.stringify(
        {
          ok: true,
          scenario: 'MVP-01 CA-17 — 2 sessões Chromium isoladas (desktop + mobile) em Supabase efêmero',
          companyAId: A.id,
          companyBId: B.id,
          itemA1Sku: itemA1.sku,
          pricesVerified: {
            initial: 'R$ 2.100,00',
            afterDesktopEdit1MobileFocusBurstCoalesced: 'R$ 2.350,00',
            afterHeldStaleResponseTrailingReread: 'R$ 2.420,00',
            afterDesktopEdit3MobileReconnect: 'R$ 2.490,00',
          },
          mobileListFilterPreserved: 'Alvo',
          mobileSameReturnBurstCoalescedToSingleRead: true,
          mobileHeldStaleResponseTrailingRereadSequential: true,
          mobileReviewDraftPreservedAndMarkedOutdated: true,
          mobileStaleConfirmationRejectedByServer: { attempts: conflictCalls.length, priceKeptCents: dbAfterConflictAttempt.price },
          mobileSessionExpiredHandled: { expiredAnswers: expiredAnswers.length, writesAfterExpiry: 0, reloginRestoredList: true },
          mobileWriteRpcCount: mobile.cdp.countRpc('change_inventory_item_listed_price'),
          desktopWriteRpcCount: desktop.cdp.countRpc('change_inventory_item_listed_price'),
          companyBScopedQueries: companyBRpcs.length,
          consoleErrors: { desktop: unexpectedDesktopErrors.length, mobile: unexpectedMobileErrors.length },
          provokedErrorLogsDiscounted: {
            versionConflict: conflictLogs.length,
            expiredSession: expiryLogs.length,
            lostPriceResponse: lostResponseLogs.length,
          },
          desktopLostPriceResponseRecovered: {
            newPriceCents: LOST_PRICE_CENTS,
            commandExecutions: dbSecond.executions.length,
            priceEvents: dbSecond.events.length,
            recoveryChecksAfterFirstReload: recoveryChecks.length,
            extraWritesAfterReload: 0,
            recoveryChecksAfterSecondReload: secondReloadCalls.length,
          },
          limits: [
            'Viewport móvel emulado no Chromium headless (390x844); não substitui aceite físico em dispositivo real.',
            'Recuperação reativa de leitura em foco/visibilidade/reconexão no Estoque, sem push Realtime nem polling.',
            'Expiração simulada na resposta HTTP 401 PGRST301; o token real segue válido no servidor e a renovação por refresh token não é provada aqui.',
          ],
        },
        null,
        2,
      ),
    )
  } finally {
    for (const session of [desktop, mobile]) {
      try {
        session?.ws?.close()
      } catch {
        // ignora
      }
      if (session?.proc && !session.proc.killed) session.proc.kill('SIGTERM')
    }
    if (viteProc && !viteProc.killed) viteProc.kill('SIGTERM')
    await pgClient.end().catch(() => {})
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    for (const owner of [A.owner, B.owner]) {
      if (owner?.userId) await adminClient.auth.admin.deleteUser(owner.userId).catch(() => {})
    }
    await rm(desktopProfileDir, { recursive: true, force: true }).catch(() => {})
    await rm(mobileProfileDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('FALHA E2E MVP-01 CA-17 App + Supabase:', err)
  process.exit(1)
})
