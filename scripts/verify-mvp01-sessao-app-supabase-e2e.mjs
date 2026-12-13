/**
 * Verificação E2E real (App + Supabase efêmero + Chromium móvel 390 px via CDP) para MVP-01 / CA-17 / CA-18:
 * renovação real de sessão pelo refresh token do Supabase Auth e perda de acesso por refresh token revogado.
 *
 * Gatilho: o Auth, os tokens e o servidor são reais. Só o instante de expiração é antecipado no cliente:
 * o script reescreve `expires_at` (e `expires_in`) da sessão persistida em `localStorage` (`sb-*-auth-token`)
 * para um instante passado. No auth-js (GoTrueClient) o ticker de renovação (`_autoRefreshTokenTick`, a cada 30 s,
 * limiar de 3 ticks) lê a sessão do storage e, vencida, chama `POST /auth/v1/token?grant_type=refresh_token`.
 * Nenhum token, resposta ou evento é forjado.
 *
 * Cenários:
 * 1. Renovação bem-sucedida: exatamente um POST refresh_token com 200; novo access_token e novo refresh_token;
 *    o anterior fica `revoked` em `auth.refresh_tokens`; a tela segue no app sem login nem aviso; a gravação de
 *    preço feita pela interface usa o novo token no `Authorization`, com uma execução do comando e o preço novo.
 * 2. Refresh token revogado: sessões do usuário revogadas no servidor (admin signOut global); a renovação falha
 *    no servidor (4xx); o app volta à tela de entrada com o aviso de sessão expirada, sem dados do Estoque na
 *    tela e sem nenhuma gravação; ao entrar de novo a lista volta.
 * 3. Console: só os erros de rede 4xx do refresh falho provocado no cenário 2 são descontados.
 *
 * O app é servido pelo build de produção (vite preview): no dev server, o React.StrictMode duplica o cliente
 * Supabase e dispara 2 refresh concorrentes com o mesmo token.
 *
 * Limitações: a expiração é antecipada no cliente; o JWT de 1 h não chega a vencer no servidor.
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
const APP_PORT = Number(process.env.MVP01_SESSAO_APP_PORT || 4197)
const CDP_PORT = Number(process.env.MVP01_SESSAO_CDP_PORT || 9254)

const MOBILE_NAV = 'nav[aria-label="Navegação inferior"]'
const EXPIRED_NOTICE = 'Sua sessão expirou. Entre novamente para continuar.'
const PRICE_COMMAND = 'change_inventory_item_listed_price'
// O ticker do auth-js roda a cada 30 s; 50 s cobre o próximo ciclo com folga.
const REFRESH_WAIT_MS = 50_000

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
    this.refreshCalls = []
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
          const authorization = req.headers?.Authorization ?? req.headers?.authorization ?? null
          this.rpcCalls.push({ rpc: match[1], body, authorization, ts: Date.now() })
        }
        if (req?.method === 'POST' && /\/auth\/v1\/token\?grant_type=refresh_token/.test(req.url ?? '')) {
          this.refreshCalls.push({ requestId: msg.params.requestId, status: null, ts: Date.now() })
        }
      } else if (msg.method === 'Network.responseReceived') {
        const call = this.refreshCalls.find((c) => c.requestId === msg.params?.requestId)
        if (call) call.status = msg.params.response?.status ?? null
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
  await waitForText(cdp, 'Entrar no Hardware Manager')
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
    p_idempotency_key: `mvp01-sessao-acq-${key}-${runId}`,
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
    p_idempotency_key: `mvp01-sessao-tech-${key}-${runId}`,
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

async function updateItemPriceInUi(cdp, newPriceInputText, expectedFormattedPrice) {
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
    `preço anunciado atual confirmado na interface como ${expectedFormattedPrice}`,
  )
}


// Sessão persistida pelo supabase-js (`sb-<host>-auth-token`), lida direto do localStorage do navegador.
async function readStoredSession(cdp) {
  return cdp.eval(`(() => {
    const key = Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k));
    if (!key) return null;
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  })()`)
}

// Antecipa a expiração no cliente: reescreve expires_at (e expires_in, se houver) para o passado.
// O servidor, os tokens e a renovação seguem reais.
async function expireStoredSession(cdp) {
  const ok = await cdp.eval(`(() => {
    const key = Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k));
    if (!key) return false;
    const session = JSON.parse(localStorage.getItem(key));
    session.expires_at = Math.floor(Date.now() / 1000) - 120;
    if ('expires_in' in session) session.expires_in = 0;
    localStorage.setItem(key, JSON.stringify(session));
    return true;
  })()`)
  assert(ok, 'Sessão persistida (sb-*-auth-token) não encontrada no localStorage.')
}

async function waitForRefreshResponse(cdp, minCalls, timeoutMs = REFRESH_WAIT_MS) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (cdp.refreshCalls.length >= minCalls && cdp.refreshCalls.every((c) => c.status !== null)) return
    await sleep(200)
  }
  throw new Error(
    `[${cdp.label}] Nenhum POST grant_type=refresh_token respondido em ${timeoutMs}ms (chamadas=${JSON.stringify(cdp.refreshCalls)}).`,
  )
}

async function refreshTokenRow(pgClient, token) {
  const res = await pgClient.query(
    `select revoked, session_id::text as session_id, parent from auth.refresh_tokens where token = $1`,
    [token],
  )
  return res.rows[0] ?? null
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const password = `Sintetica!Sessao#${runId}`
  const company = {
    email: `e2e-sessao-${runId}@exemplo.invalid`,
    name: `Loja E2E Sessão ${runId}`,
    timezone: 'America/Sao_Paulo',
  }
  const owner = await provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email: company.email,
    password,
    companyName: company.name,
    timezone: company.timezone,
  })
  company.id = owner.company.id

  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let browser = null
  const profileDir = await mkdtemp(join(tmpdir(), 'hm-sessao-'))
  const distDir = await mkdtemp(join(tmpdir(), 'hm-sessao-dist-'))

  try {
    // === 1. Semeadura sintética ===
    const seedClient = await signedClient(supabaseUrl, publishableKey, company.email, password)
    const item = await seedUnit(
      { client: seedClient, pgClient, company, runId },
      { key: 'a1', category: 'GPU', title: 'RTX 4070 Sessão Alvo', costCents: 150_000, priceCents: 210_000 },
    )
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })

    // === 2. App (build de produção servido por vite preview) + Chromium móvel 390 px ===
    // O dev server usa React.StrictMode, que cria o cliente Supabase duas vezes (useMemo duplicado); os dois
    // clientes compartilham o mesmo storage e disparam dois refresh concorrentes. Como o contrato exige
    // "exatamente um POST", o app é servido pelo build de produção, onde existe um único cliente.
    const appEnv = {
      ...process.env,
      VITE_SUPABASE_URL: supabaseUrl,
      VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
    }
    const build = spawnSync(
      process.execPath,
      [VITE_BIN, 'build', '--outDir', distDir, '--emptyOutDir', '--logLevel', 'error'],
      { cwd: REPO_DIR, env: appEnv, encoding: 'utf8' },
    )
    if (build.status !== 0) throw new Error(`Falha no vite build: ${(build.stderr || build.stdout || '').slice(-800)}`)
    viteProc = spawn(
      process.execPath,
      [VITE_BIN, 'preview', '--outDir', distDir, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'],
      { cwd: REPO_DIR, env: appEnv, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    await waitForUrl(`http://127.0.0.1:${APP_PORT}/`)
    browser = await launchIsolatedChrome({
      chromeBin,
      cdpPort: CDP_PORT,
      profileDir,
      width: 390,
      height: 844,
      mobile: true,
      label: 'mobile',
    })
    const { cdp } = browser

    await login(cdp, company.email, password, company.name)
    await clickButton(cdp, 'Estoque', MOBILE_NAV)
    await waitForText(cdp, item.title)
    await waitForText(cdp, 'R$ 2.100,00')

    // === 3. Cenário 1: renovação real pelo refresh token ===
    const before = await readStoredSession(cdp)
    assert(before?.access_token && before?.refresh_token, 'Sessão inicial sem access_token/refresh_token.')
    const beforeRow = await refreshTokenRow(pgClient, before.refresh_token)
    assert(beforeRow && beforeRow.revoked === false, `Refresh token inicial deveria estar ativo: ${JSON.stringify(beforeRow)}`)
    assert(cdp.refreshCalls.length === 0, `Nenhum refresh era esperado antes do gatilho (${cdp.refreshCalls.length}).`)

    await expireStoredSession(cdp)
    await waitForRefreshResponse(cdp, 1)
    await sleep(2_000) // folga para detectar um segundo POST indevido
    assert(
      cdp.refreshCalls.length === 1 && cdp.refreshCalls[0].status === 200,
      `Esperado exatamente 1 POST refresh_token com 200: ${JSON.stringify(cdp.refreshCalls)}`,
    )

    await waitForCondition(
      cdp,
      `(() => {
        const key = Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k));
        const s = key ? JSON.parse(localStorage.getItem(key)) : null;
        return Boolean(s && s.access_token !== ${JSON.stringify(before.access_token)});
      })()`,
      'sessão persistida com novo access_token',
    )
    const after = await readStoredSession(cdp)
    assert(after.access_token !== before.access_token, 'O access_token deveria mudar após a renovação.')
    assert(after.refresh_token !== before.refresh_token, 'O refresh token deveria rotacionar.')
    assert(
      after.expires_at * 1000 > Date.now() + 30 * 60_000,
      `expires_at renovado deveria estar a cerca de 1 h: ${after.expires_at}`,
    )
    const oldRow = await refreshTokenRow(pgClient, before.refresh_token)
    const newRow = await refreshTokenRow(pgClient, after.refresh_token)
    assert(oldRow?.revoked === true, `Refresh token anterior deveria estar revogado: ${JSON.stringify(oldRow)}`)
    assert(
      newRow?.revoked === false && newRow.session_id === oldRow.session_id && newRow.parent === before.refresh_token,
      `Novo refresh token deveria estar ativo, na mesma sessão e filho do anterior: ${JSON.stringify(newRow)}`,
    )

    const afterRefreshText = await bodyText(cdp)
    assert(
      afterRefreshText.includes(item.title) &&
        !afterRefreshText.includes('Entrar no Hardware Manager') &&
        !afterRefreshText.includes('Sua sessão expirou'),
      `Após a renovação a tela deve seguir no app sem login nem aviso: ${afterRefreshText.slice(0, 500)}`,
    )

    // Gravação pela interface com o novo token.
    const writesBeforePrice = cdp.countRpc(PRICE_COMMAND)
    const executionsBefore = Number(
      (
        await pgClient.query(
          `select count(*)::int as n from internal.command_executions where company_id = $1 and command_type = $2`,
          [company.id, PRICE_COMMAND],
        )
      ).rows[0].n,
    )
    await clickButton(cdp, `Ver detalhe de ${item.title} (${item.sku})`, 'main')
    await waitForText(cdp, 'R$ 2.100,00')
    await updateItemPriceInUi(cdp, '2350,00', 'R$ 2.350,00')
    const priceWrites = cdp.rpcCalls.filter((c) => c.rpc === PRICE_COMMAND)
    assert(
      priceWrites.length === writesBeforePrice + 1,
      `Esperada 1 gravação de preço pela interface (antes=${writesBeforePrice}, total=${priceWrites.length}).`,
    )
    const priceWrite = priceWrites[priceWrites.length - 1]
    assert(
      priceWrite.authorization === `Bearer ${after.access_token}`,
      'A gravação deveria usar o novo access_token no Authorization.',
    )
    assert(
      priceWrite.authorization !== `Bearer ${before.access_token}`,
      'A gravação não pode usar o access_token anterior.',
    )
    const executionsAfter = Number(
      (
        await pgClient.query(
          `select count(*)::int as n from internal.command_executions where company_id = $1 and command_type = $2`,
          [company.id, PRICE_COMMAND],
        )
      ).rows[0].n,
    )
    assert(
      executionsAfter === executionsBefore + 1,
      `O banco deveria ter exatamente 1 execução nova do comando (antes=${executionsBefore}, depois=${executionsAfter}).`,
    )
    const priceRow = (
      await pgClient.query(`select listed_price_cents::int as price from public.inventory_items where id = $1`, [item.id])
    ).rows[0]
    assert(priceRow.price === 235_000, `Preço esperado no banco = 235000, obtido = ${priceRow.price}`)
    assert(cdp.refreshCalls.length === 1, 'Nenhum refresh adicional era esperado até aqui.')

    // === 4. Cenário 2: refresh token revogado no servidor ===
    await clickButton(cdp, 'Estoque', MOBILE_NAV)
    await waitForText(cdp, item.title)
    const sessionBeforeRevoke = await readStoredSession(cdp)
    const { error: revokeError } = await adminClient.auth.admin.signOut(sessionBeforeRevoke.access_token, 'global')
    if (revokeError) throw new Error(`Falha ao revogar sessões no servidor: ${revokeError.message}`)
    const remaining = (
      await pgClient.query(`select count(*)::int as n from auth.sessions where user_id = $1`, [owner.userId])
    ).rows[0].n
    assert(remaining === 0, `Todas as sessões do usuário deveriam estar revogadas (restam ${remaining}).`)
    assert(
      (await refreshTokenRow(pgClient, sessionBeforeRevoke.refresh_token)) === null ||
        (await refreshTokenRow(pgClient, sessionBeforeRevoke.refresh_token)).revoked === true,
      'O refresh token vigente não deveria mais estar ativo no servidor.',
    )

    const writesBeforeRevokedRefresh = cdp.countRpc(PRICE_COMMAND)
    const refreshesBeforeRevoked = cdp.refreshCalls.length
    await expireStoredSession(cdp)
    await waitForRefreshResponse(cdp, refreshesBeforeRevoked + 1)
    const failedRefreshes = cdp.refreshCalls.slice(refreshesBeforeRevoked)
    assert(
      failedRefreshes.length >= 1 && failedRefreshes.every((c) => c.status >= 400 && c.status < 500),
      `A renovação com refresh token revogado deveria falhar no servidor (4xx): ${JSON.stringify(failedRefreshes)}`,
    )

    await waitForText(cdp, 'Entrar no Hardware Manager')
    await waitForText(cdp, EXPIRED_NOTICE)
    const revokedText = await bodyText(cdp)
    assert(
      !revokedText.includes(item.title) && !revokedText.includes('R$ 2.350,00') && !revokedText.includes(company.name),
      `Após a revogação nenhum dado da empresa pode continuar na tela: ${revokedText.slice(0, 500)}`,
    )
    assert(
      (await readStoredSession(cdp)) === null,
      'A sessão persistida deveria ter sido removida do localStorage após a falha da renovação.',
    )
    assert(
      cdp.countRpc(PRICE_COMMAND) === writesBeforeRevokedRefresh,
      'A perda da sessão não pode enviar gravação.',
    )

    // Entrar de novo traz a lista de volta.
    await login(cdp, company.email, password, company.name)
    await clickButton(cdp, 'Estoque', MOBILE_NAV)
    await waitForText(cdp, item.title)
    await waitForText(cdp, 'R$ 2.350,00')
    const reloginText = await bodyText(cdp)
    assert(!reloginText.includes('Sua sessão expirou'), 'O aviso de sessão expirada deveria sumir após entrar de novo.')

    // === 5. Console: só os 4xx do refresh falho provocado no cenário 2 ===
    const refreshLogs = cdp.errors.filter(
      (entry) => /status of 4\d\d/.test(entry) && entry.includes('/auth/v1/token?grant_type=refresh_token'),
    )
    assert(
      refreshLogs.length === failedRefreshes.length,
      `Logs do refresh falho provocado fora do esperado (${refreshLogs.length}/${failedRefreshes.length}).`,
    )
    const unexpectedErrors = cdp.errors.filter((entry) => !refreshLogs.includes(entry))
    assert(unexpectedErrors.length === 0, `Erros inesperados de console/runtime: ${unexpectedErrors.join(' | ')}`)

    console.log(
      JSON.stringify(
        {
          ok: true,
          scenario: 'MVP-01 sessão — renovação real por refresh token e refresh token revogado (móvel 390 px)',
          companyId: company.id,
          itemSku: item.sku,
          successfulRefreshStatus: 200,
          revokedRefreshStatuses: failedRefreshes.map((c) => c.status),
          refreshTokenRotated: true,
          previousRefreshTokenRevoked: true,
          priceWriteUsedNewToken: true,
          expiredNoticeShown: true,
          writesAfterRevocation: 0,
        },
        null,
        2,
      ),
    )
  } finally {
    if (browser) {
      try {
        browser.ws.close()
      } catch {
        // ignora
      }
      browser.proc.kill()
    }
    if (viteProc) viteProc.kill()
    await pgClient.end().catch(() => {})
    if (owner?.userId) {
      const cleanupClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      })
      await cleanupClient.auth.admin.deleteUser(owner.userId).catch(() => {})
    }
    await sleep(500)
    await rm(profileDir, { recursive: true, force: true }).catch(() => {})
    await rm(distDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
