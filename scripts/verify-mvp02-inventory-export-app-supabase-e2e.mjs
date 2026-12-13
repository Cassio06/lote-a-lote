/**
 * Verificação E2E real (App + Supabase efêmero + Chromium headless via CDP) da exportação do estoque em CSV
 * (MVP-02, RF-08 §3.8), com dados 100% sintéticos de duas empresas.
 *
 * Cobre: filtro que resulta em mais de uma página (6 páginas de 25), ordenação por SKU, download real do arquivo
 * (`Browser.setDownloadBehavior`), BOM UTF-8, cabeçalhos, contagem igual ao recorte aplicado (e não à página
 * visível nem ao rascunho de filtros ainda não aplicado), `0,00` contra célula vazia, fórmula neutralizada,
 * ausência de itens da empresa B, nenhuma escrita (só `export_company_inventory` na janela da exportação) e
 * digest das tabelas de estoque igual antes e depois, além de zero erros de console.
 *
 * Este script NUNCA inicia nem para contêineres Docker/Supabase: consome apenas `SUPABASE_URL`,
 * `SUPABASE_PUBLISHABLE_KEY` (ou `SUPABASE_ANON_KEY`), `SUPABASE_SERVICE_ROLE_KEY` e `DATABASE_URL`
 * do ambiente e remove só os próprios usuários sintéticos e diretórios temporários no `finally`.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import pg from 'pg'
import { verifyExportNavigation } from './verify-mvp02-export-navigation.mjs'
import { provisionOwner } from './provision-owner.mjs'

const REPO_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)))
const VITE_BIN = resolve(REPO_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
const APP_PORT = Number(process.env.MVP02_EXPORT_E2E_APP_PORT || 4198)
const CDP_PORT = Number(process.env.MVP02_EXPORT_E2E_CDP_PORT || 9248)
const SIDEBAR = 'aside[aria-label="Navegação lateral do aplicativo"]'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function requireEnv(name, fallbackName) {
  const value = process.env[name]?.trim() || (fallbackName ? process.env[fallbackName]?.trim() : '')
  if (!value) throw new Error(`Variável obrigatória ausente: ${name}`)
  return value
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
        for (const rel of [['chrome-win64', 'chrome.exe'], ['chrome-win', 'chrome.exe'], ['chrome-linux', 'chrome']]) {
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
  for (const cmd of ['google-chrome', 'google-chrome-stable', 'chromium-browser', 'chromium', 'chrome', 'msedge']) {
    const res = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' })
    if (res.status === 0 && res.stdout.trim()) return res.stdout.trim().split(/\r?\n/)[0].trim()
  }
  throw new Error('Nenhum binário do Chrome/Chromium encontrado. Defina CHROME_BIN.')
}

// ---------------------------------------------------------------------------------------------
// CDP
// ---------------------------------------------------------------------------------------------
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

function isTransientNavigationEvalError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return /Execution context was destroyed|Cannot find context with specified id|Inspected target navigated or closed/i.test(
    message,
  )
}

async function bodyText(cdp) {
  try {
    return await cdp.eval(`(document.body?.innerText ?? '').replace(/\\u00a0/g, ' ')`)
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
  throw new Error(`Condição não atendida em ${timeoutMs}ms: ${description}\nTela:\n${snippet}`)
}

async function waitForText(cdp, text, timeoutMs = 15_000) {
  await waitForCondition(
    cdp,
    `Boolean(document.body) && (document.body.innerText || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').includes(${JSON.stringify(text)})`,
    `texto "${text}"`,
    timeoutMs,
  )
}

async function clickButton(cdp, textOrAria, scopeSelector = 'body', { exact = true, timeoutMs = 10_000 } = {}) {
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
    `(() => { const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body; return scope ? Array.from(scope.querySelectorAll('button')).map(b => ({ text: (b.innerText || '').trim().slice(0, 40), aria: b.getAttribute('aria-label'), disabled: b.disabled })).slice(0, 40) : []; })()`,
  )
  throw new Error(`Botão não encontrado/habilitado em "${scopeSelector}": "${textOrAria}". Disponíveis: ${JSON.stringify(available).slice(0, 1500)}`)
}

async function setFieldByLabel(cdp, labelText, value) {
  const ok = await cdp.eval(`(() => {
    const label = Array.from(document.querySelectorAll('label')).find((l) => (l.innerText || '').trim() === ${JSON.stringify(labelText)});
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
  if (!ok) throw new Error(`Campo "${labelText}" ausente ou sem a opção "${value}".`)
}

const setViewport = (cdp, width, height, mobile) =>
  cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile })

async function login(cdp, email, password, companyName) {
  await waitForText(cdp, 'Entrar no Lote a Lote')
  await setFieldByLabel(cdp, 'E-mail', email)
  await setFieldByLabel(cdp, 'Senha', password)
  await clickButton(cdp, 'Entrar', 'form')
  await waitForText(cdp, companyName)
}

class CdpClient {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.errors = []
    this.requests = []
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) rej(new Error(msg.error.message))
        else res(msg.result)
        return
      }
      if (!msg.method) return
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails
        this.errors.push(`${d?.text ?? 'Runtime exception'}: ${d?.exception?.description ?? ''}`)
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.errors.push(`console.error: ${JSON.stringify(msg.params.args?.map((a) => a.value ?? a.description))}`)
      } else if (msg.method === 'Log.entryAdded') {
        const entry = msg.params?.entry
        if (entry?.level === 'error' && !(entry.url ?? '').endsWith('/favicon.ico')) {
          this.errors.push(`Log error: ${entry.text} (${entry.url ?? ''})`)
        }
      } else if (msg.method === 'Network.requestWillBeSent') {
        const req = msg.params?.request
        if ((req?.url ?? '').includes('/rest/v1/')) {
          this.requests.push({ method: req.method, url: req.url, body: req.postData ?? null })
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
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception?.description ?? '')}`)
    }
    return res.result?.value
  }
}

/** Leitor RFC 4180 com `;`, aspas duplas e CRLF. */
function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"'
        i += 1
      } else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ';') {
      row.push(field)
      field = ''
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      i += 1
    } else field += ch
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function reais(cents) {
  const big = BigInt(cents)
  return `${big / 100n},${String(big % 100n).padStart(2, '0')}`
}

const EXPECTED_HEADERS = [
  'SKU', 'Categoria', 'Título', 'Marca', 'Modelo', 'Número de série', 'Condição', 'Situação',
  'Data de entrada no ciclo', 'Ciclo', 'Origem', 'Tipo de origem', 'Custo base do ciclo (R$)', 'Estado do custo', 'Custos diretos (R$)', 'Custo total da unidade (R$)',
  'Preço anunciado (R$)', 'Idade (dias)', 'Estado da idade',
]

const STATUS_LABELS = {
  available: 'Disponível', reserved: 'Reservado', pending_inspection: 'Aguardando triagem',
  in_maintenance: 'Em manutenção', returned_for_inspection: 'Devolvido p/ inspeção',
}

async function inventoryDigest(pgClient, companyId) {
  const tables = ['inventory_items', 'inventory_item_events', 'inventory_item_cycles', 'item_cost_entries', 'acquisitions', 'stock_alerts', 'cash_entries']
  const parts = []
  for (const table of tables) {
    const res = await pgClient.query(`select count(*)::int as n, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as d from public.${table} t where company_id = $1`, [companyId])
    parts.push(`${table}:${res.rows[0].n}:${res.rows[0].d}`)
  }
  return parts.join(',')
}

async function waitForDownload(dir, timeoutMs = 20_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const files = readdirSync(dir)
    const done = files.filter((f) => !f.endsWith('.crdownload') && !f.endsWith('.tmp'))
    if (done.length > 0 && !files.some((f) => f.endsWith('.crdownload'))) return done
    await sleep(150)
  }
  throw new Error('Nenhum arquivo baixado no tempo esperado.')
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const password = `Sintetica!EXP02#${runId}`
  const A = { email: `e2e-exp02-a-${runId}@exemplo.invalid`, name: `Loja E2E Export Alfa ${runId}` }
  const B = { email: `e2e-exp02-b-${runId}@exemplo.invalid`, name: `Loja E2E Export Beta ${runId}` }
  A.owner = await provisionOwner({ supabaseUrl, serviceRoleKey, email: A.email, password, companyName: A.name })
  B.owner = await provisionOwner({ supabaseUrl, serviceRoleKey, email: B.email, password, companyName: B.name })
  A.id = A.owner.company.id
  B.id = B.owner.company.id

  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let chromeProc = null
  let ws = null
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-exp02-e2e-'))
  const downloadDir = await mkdtemp(join(tmpdir(), 'hm-exp02-dl-'))

  try {
    // === 1. Semeadura sintética por SQL (nenhum dado real) ===
    await pgClient.query(
      `insert into public.inventory_items (
         company_id, sku, category, title, brand, model, serial_number, condition, operational_status,
         entry_date, allocated_cost_cents, listed_price_cents, recorded_by_source, created_by
       )
       select $1, 'EXP-' || lpad(gs::text, 4, '0'),
         (array['GPU','SSD','CPU'])[1 + gs % 3],
         case when gs = 7 then '=HYPERLINK("http://e2e.invalid")'
              when gs = 8 then 'Placa; com "aspas"'
              else 'Unidade Export ' || gs end,
         case when gs % 4 = 0 then null else 'Marca' || (gs % 3) end,
         'Modelo ' || gs,
         case when gs % 5 = 0 then 'SN' || gs else null end,
         case when gs <= 149 then 'used' else 'like_new' end,
         (array['available','reserved','pending_inspection','in_maintenance','returned_for_inspection'])[1 + gs % 5],
         '2026-11-01'::date + (gs % 30),
         case when gs = 1 then 0 when gs % 9 = 0 then null else 10000 + gs * 11 end,
         case when gs = 2 then 0 when gs % 8 = 0 then null else 20000 + gs * 13 end,
         'user', $2
       from generate_series(1, 210) as gs`,
      [A.id, A.owner.userId],
    )
    await pgClient.query(
      `insert into public.inventory_items (
         company_id, sku, category, title, condition, operational_status, entry_date,
         allocated_cost_cents, listed_price_cents, recorded_by_source, created_by
       )
       select $1, 'SEGREDO-B-' || gs, 'GPU', 'Item SEGREDO-B ' || gs, 'used', 'available', '2026-12-01', 5, 6, 'user', $2
       from generate_series(1, 5) as gs`,
      [B.id, B.owner.userId],
    )
    // Custo direto pelo caminho real do App (RPC de evento técnico): R$ 600,00 + R$ 50,00 = R$ 650,00.
    const authA = createClient(supabaseUrl, publishableKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
    const signedIn = await authA.auth.signInWithPassword({ email: A.email, password })
    assert(!signedIn.error, `Login sintético falhou: ${signedIn.error?.message}`)
    const today0 = (await pgClient.query(`select (now() at time zone (select timezone from public.companies where id = $1))::date::text as d`, [A.id])).rows[0].d
    const dirItem = (
      await pgClient.query(
        `insert into public.inventory_items (
           company_id, sku, category, title, condition, operational_status, entry_date,
           allocated_cost_cents, listed_price_cents, recorded_by_source, created_by
         ) values ($1, 'EXP-DIR-650', 'GPU', 'GPU com custo direto', 'used', 'in_maintenance', '2026-11-20', 60000, 90000, 'user', $2)
         returning id, version`,
        [A.id, A.owner.userId],
      )
    ).rows[0]
    const rpc = await authA.rpc('record_inventory_item_technical_event', {
      p_company_id: A.id,
      p_idempotency_key: `exp02-direct-${runId}`,
      p_item_id: dirItem.id,
      p_expected_version: Number(dirItem.version),
      p_record_kind: 'maintenance_complete',
      p_business_date: today0,
      p_summary: 'Limpeza e troca de pasta térmica',
      p_target_status: 'available',
      p_new_condition: null,
      p_related_event_id: null,
      p_direct_cost_cents: 5000,
      p_cost_description: 'Pasta térmica',
      p_details: { physical_opening: 'yes' },
    })
    assert(!rpc.error, `Custo direto pelo RPC real falhou: ${rpc.error?.message}`)
    const expected = (
      await pgClient.query(
        `select sku, category, title, brand, model, serial_number, operational_status, entry_date::text as entry_date,
                allocated_cost_cents::text as cost, listed_price_cents::text as price,
                (select sum(ce.amount_cents)::text from public.item_cost_entries ce where ce.company_id = i.company_id and ce.item_id = i.id) as direct
         from public.inventory_items i where company_id = $1 and condition = 'used' order by sku asc`,
        [A.id],
      )
    ).rows
    assert(expected.length === 150, `Semente inesperada: ${expected.length}`)
    console.log(`Semente pronta. Empresa A ${A.id} (150 usados / 211 no total); empresa B ${B.id}.`)

    // === 2. Vite + Chromium ===
    viteProc = spawn(process.execPath, [VITE_BIN, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'], {
      cwd: REPO_DIR,
      env: { ...process.env, VITE_SUPABASE_URL: supabaseUrl, VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await waitForUrl(`http://127.0.0.1:${APP_PORT}/`)
    chromeProc = spawn(
      chromeBin,
      ['--headless=new', '--disable-gpu', '--no-sandbox', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${chromeProfileDir}`, '--window-size=1280,900', `http://127.0.0.1:${APP_PORT}/`],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const targets = await (await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/list`, 60_000)).json()
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    if (!pageTarget) throw new Error(`Alvo CDP page não encontrado: ${JSON.stringify(targets)}`)
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true })
      ws.addEventListener('error', rej, { once: true })
    })
    const cdp = new CdpClient(ws)
    for (const domain of ['Page', 'Runtime', 'DOM', 'Log', 'Network']) await cdp.send(`${domain}.enable`)
    await setViewport(cdp, 1280, 900, false)
    try {
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
    } catch {
      await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
    }

    // === 3. Login, Estoque, filtro (Condição = Usado) e ordenação por SKU ===
    await login(cdp, A.email, password, A.name)
    await clickButton(cdp, 'Estoque', SIDEBAR, { exact: false })
    await waitForText(cdp, 'Filtros')
    await waitForText(cdp, 'Página 1 de 9')
    await clickButton(cdp, 'Filtros', 'body', { exact: false })
    await setFieldByLabel(cdp, 'Condição', 'used')
    await clickButton(cdp, 'Aplicar busca e filtros')
    await waitForText(cdp, 'Página 1 de 6')
    await setFieldByLabel(cdp, 'Ordenação', 'sku_asc')
    await waitForText(cdp, 'EXP-0001')
    await sleep(500)
    await waitForText(cdp, 'Página 1 de 6')

    // Rascunho ainda não aplicado e outra página: não podem afetar a exportação.
    await clickButton(cdp, 'Próxima')
    await waitForText(cdp, 'Página 2 de 6')
    await setFieldByLabel(cdp, 'Buscar por modelo, marca, categoria ou SKU', 'RASCUNHO-NAO-APLICADO')

    // === 4. Exportar CSV: janela observada (digest e requisições) ===
    const digestBefore = await inventoryDigest(pgClient, A.id)
    const digestBeforeB = await inventoryDigest(pgClient, B.id)
    const requestsBefore = cdp.requests.length
    await clickButton(cdp, 'Exportar CSV')
    const files = await waitForDownload(downloadDir)
    await waitForText(cdp, '150 itens exportados em estoque-')
    await sleep(500)
    const windowRequests = cdp.requests.slice(requestsBefore)
    const digestAfter = await inventoryDigest(pgClient, A.id)
    const digestAfterB = await inventoryDigest(pgClient, B.id)

    assert(files.length === 1, `Esperava 1 arquivo baixado: ${JSON.stringify(files)}`)
    assert(/^estoque-\d{4}-\d{2}-\d{2}\.csv$/.test(files[0]), `Nome de arquivo inesperado: ${files[0]}`)
    const today = (await pgClient.query(`select (now() at time zone (select timezone from public.companies where id = $1))::date::text as d`, [A.id])).rows[0].d
    assert(files[0] === `estoque-${today}.csv`, `Nome deveria usar a business_date ${today}: ${files[0]}`)

    assert(
      windowRequests.every((r) => /\/rest\/v1\/rpc\/export_company_inventory$/.test(r.url) && (r.method === 'POST' || r.method === 'OPTIONS')),
      `Requisições inesperadas na janela da exportação: ${JSON.stringify(windowRequests.map((r) => `${r.method} ${r.url}`))}`,
    )
    const exportCalls = windowRequests.filter((r) => r.method === 'POST' && /export_company_inventory/.test(r.url))
    assert(exportCalls.length === 1, `Esperava exatamente 1 chamada de exportação: ${exportCalls.length}`)
    const body = JSON.parse(exportCalls[0].body)
    assert(body.p_company_id === A.id && body.p_condition === 'used' && body.p_sort === 'sku_asc' && body.p_search === null && !('p_limit' in body) && !('p_offset' in body), `Parâmetros da exportação inesperados: ${exportCalls[0].body}`)
    assert(digestBefore === digestAfter && digestBeforeB === digestAfterB, 'O digest das tabelas de estoque mudou durante a exportação.')

    // === 5. Conteúdo do CSV ===
    const raw = await readFile(join(downloadDir, files[0]))
    assert(raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf, 'O arquivo deve começar com BOM UTF-8.')
    const text = raw.toString('utf8').slice(1)
    assert(text.includes('\r\n') && !/[^\r]\n(?=[A-Z]{3}-)/.test(text), 'Linhas devem terminar em CRLF.')
    const rows = parseCsv(text)
    assert(JSON.stringify(rows[0]) === JSON.stringify(EXPECTED_HEADERS), `Cabeçalhos inesperados: ${JSON.stringify(rows[0])}`)
    const body_ = rows.slice(1)
    assert(body_.length === 150, `Esperava 150 linhas (recorte aplicado, não a página visível): ${body_.length}`)
    assert(body_.every((r) => r.length === 19), 'Todas as linhas devem ter 19 colunas.')
    assert(JSON.stringify(body_.map((r) => r[0])) === JSON.stringify(expected.map((r) => r.sku)), 'SKUs fora da ordem aplicada (SKU A a Z) ou diferentes do recorte.')
    assert(!text.includes('SEGREDO-B') && !text.includes('RASCUNHO'), 'O CSV não pode conter itens da empresa B nem o rascunho de filtro.')
    assert(body_.every((r) => r[6] === 'Usado'), 'Todas as linhas devem ser de condição Usado.')

    expected.forEach((e, i) => {
      const r = body_[i]
      const label = e.sku
      assert(r[7] === STATUS_LABELS[e.operational_status], `${label}: situação ${r[7]}`)
      assert(r[8] === e.entry_date, `${label}: data ${r[8]}`)
      assert(r[9] === '1', `${label}: ciclo ${r[9]}`)
      assert(r[12] === (e.cost === null ? '' : reais(e.cost)), `${label}: custo "${r[12]}" vs ${e.cost}`)
      assert(r[13] === (e.cost === null ? 'ausente' : 'conhecido'), `${label}: estado do custo ${r[13]}`)
      assert(r[14] === (e.direct === null ? '' : reais(e.direct)), `${label}: custos diretos "${r[14]}" vs ${e.direct}`)
      const total = e.cost === null ? '' : reais(BigInt(e.cost) + BigInt(e.direct ?? 0))
      assert(r[15] === total, `${label}: custo total "${r[15]}" vs ${total}`)
      assert(r[16] === (e.price === null ? '' : reais(e.price)), `${label}: preço "${r[16]}" vs ${e.price}`)
    })

    const byCostZero = body_.find((r) => r[0] === 'EXP-0001')
    assert(byCostZero[12] === '0,00' && byCostZero[13] === 'conhecido', `Custo zero declarado deve sair 0,00/conhecido: ${JSON.stringify(byCostZero)}`)
    const byPriceZero = body_.find((r) => r[0] === 'EXP-0002')
    assert(byPriceZero[16] === '0,00', `Preço zero declarado deve sair 0,00: ${JSON.stringify(byPriceZero)}`)
    const withDirect = body_.find((r) => r[0] === 'EXP-DIR-650')
    assert(withDirect[12] === '600,00' && withDirect[14] === '50,00' && withDirect[15] === '650,00', `Custo direto/total devem sair 600,00 / 50,00 / 650,00: ${JSON.stringify(withDirect)}`)
    assert(byCostZero[14] === '' && byCostZero[15] === '0,00', `Sem custo direto: vazio, total igual ao atribuído: ${JSON.stringify(byCostZero)}`)
    const absent = body_.find((r) => r[0] === 'EXP-0009')
    assert(absent[12] === '' && absent[13] === 'ausente', `Custo ausente deve sair vazio/ausente: ${JSON.stringify(absent)}`)
    const absentPrice = body_.find((r) => r[0] === 'EXP-0008')
    assert(absentPrice[16] === '', `Preço ausente deve sair vazio: ${JSON.stringify(absentPrice)}`)
    assert(absentPrice[2] === 'Placa; com "aspas"', `Escape de ; e aspas falhou: ${absentPrice[2]}`)
    const formula = body_.find((r) => r[0] === 'EXP-0007')
    assert(formula[2] === `'=HYPERLINK("http://e2e.invalid")`, `Fórmula deveria estar neutralizada: ${formula[2]}`)
    assert(!body_.some((r) => /^[=+\-@\t\r]/.test(r[2])), 'Nenhum título pode começar com gatilho de fórmula.')

    // === 6. Interface: mensagem discreta e botão liberado; sem erros de console ===
    const message = await cdp.eval(`document.querySelector('[data-testid="inventory-export-message"]')?.innerText ?? ''`)
    assert(/150 itens exportados em estoque-/.test(message), `Mensagem de conclusão inesperada: ${message}`)
    const btn = await cdp.eval(`(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => x.innerText.trim() === 'Exportar CSV'); return b ? { disabled: b.disabled, busy: b.getAttribute('aria-busy') } : null })()`)
    assert(btn && btn.disabled === false && btn.busy === 'false', `Botão deveria voltar ao estado ocioso: ${JSON.stringify(btn)}`)
    await verifyExportNavigation(cdp, 'export_company_inventory', downloadDir,
      () => clickButton(cdp, 'Exportar CSV'),
      async () => {
        await clickButton(cdp, 'Financeiro', SIDEBAR, { exact: false })
        await waitForText(cdp, 'Movimentos de caixa')
      },
    )
    assert(cdp.errors.length === 0, `Erros de console: ${JSON.stringify(cdp.errors)}`)

    console.log(
      JSON.stringify(
        { ok: true, arquivo: files[0], linhas: body_.length, colunas: rows[0].length, requisicoesNaJanela: windowRequests.length, semDownloadTardio: true, digestIgual: true },
        null,
        2,
      ),
    )
  } finally {
    try {
      ws?.close()
    } catch {
      // ignora
    }
    if (chromeProc && !chromeProc.killed) chromeProc.kill('SIGTERM')
    if (viteProc && !viteProc.killed) viteProc.kill('SIGTERM')
    await pgClient.end().catch(() => {})
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    for (const owner of [A.owner, B.owner]) {
      if (owner?.userId) await adminClient.auth.admin.deleteUser(owner.userId).catch(() => {})
    }
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => {})
    await rm(downloadDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('FALHA E2E MVP-02 Exportação do estoque App + Supabase:', err)
  process.exit(1)
})
