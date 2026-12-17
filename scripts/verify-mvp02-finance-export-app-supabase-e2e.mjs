/**
 * Verificação E2E real (App + Supabase efêmero + Chromium headless via CDP) da exportação das transações do
 * Financeiro em CSV (MVP-02, RF-08 §3.8), com dados 100% sintéticos de duas empresas criados pelas RPCs reais
 * (`create_financial_obligation` e `confirm_sale`), com peças de teste semeadas por SQL.
 *
 * Cobre: recorte de período com mais de 200 movimentos de caixa (a tela mostra 200), download real dos três
 * arquivos (`Browser.setDownloadBehavior`): caixa efetivo, contas a pagar e a receber. Confere BOM
 * UTF-8, cabeçalhos da tela, contagens iguais ao recorte aplicado (e não à página visível nem ao rascunho de filtro
 * ainda não aplicado), linhas e ordem contra consultas independentes ao banco, `0,00` contra célula vazia, fórmula
 * neutralizada, ausência da empresa B, separação entre o pago (caixa) e o saldo em aberto (obrigação), nenhuma
 * escrita (só `export_company_financial_entries` nas janelas) e digest das tabelas financeiras igual antes e depois,
 * além de zero erros de console.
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
const APP_PORT = Number(process.env.MVP02_FIN_EXPORT_E2E_APP_PORT || 4199)
const CDP_PORT = Number(process.env.MVP02_FIN_EXPORT_E2E_CDP_PORT || 9249)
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


const CASH_HEADERS = ['Data efetiva', 'Direção', 'Origem', 'Meio de pagamento', 'Valor (R$)', 'Descrição', 'Categoria']
const OB_HEADERS = [
  'Origem', 'Situação', 'Vencida', 'Descrição', 'Valor original (R$)', 'Em aberto (R$)', 'Vencimento', 'Contraparte', 'Categoria',
]
const ORIGIN_LABELS = { sale_receipt: 'Recebimento líquido de venda', general_expense: 'Despesa geral da empresa', acquisition_supplier: 'Fornecedor de compra' }
const METHOD_LABELS = { pix: 'Pix', cash: 'Dinheiro', boleto: 'Boleto', bank_transfer: 'Transferência bancária' }
const STATUS_LABELS = { open: 'Em aberto', partially_paid: 'Parcialmente paga', paid: 'Quitada' }
const FINANCE_TABLES = ['cash_entries', 'financial_obligations', 'financial_settlements', 'acquisitions', 'inventory_items', 'sales', 'sale_lines', 'sale_installments']

function shiftIso(iso, days) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

async function financeDigest(pgClient, companyId) {
  const parts = []
  for (const table of FINANCE_TABLES) {
    const res = await pgClient.query(
      `select count(*)::int as n, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as d from public.${table} t where company_id = $1`,
      [companyId],
    )
    parts.push(`${table}:${res.rows[0].n}:${res.rows[0].d}`)
  }
  const ex = await pgClient.query(
    `select count(*)::int as n from internal.command_executions where company_id = $1`,
    [companyId],
  )
  parts.push(`command_executions:${ex.rows[0].n}`)
  return parts.join(',')
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const password = `Sintetica!FIN02#${runId}`
  const A = { email: `e2e-fin02-a-${runId}@exemplo.invalid`, name: `Loja E2E Fin Alfa ${runId}` }
  const B = { email: `e2e-fin02-b-${runId}@exemplo.invalid`, name: `Loja E2E Fin Beta ${runId}` }
  A.owner = await provisionOwner({ supabaseUrl, serviceRoleKey, email: A.email, password, companyName: A.name })
  B.owner = await provisionOwner({ supabaseUrl, serviceRoleKey, email: B.email, password, companyName: B.name })
  A.id = A.owner.company.id
  B.id = B.owner.company.id

  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let chromeProc = null
  let ws = null
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-fin02-e2e-'))
  const downloadCash = await mkdtemp(join(tmpdir(), 'hm-fin02-dl-cash-'))
  const downloadReceivables = await mkdtemp(join(tmpdir(), 'hm-fin02-dl-receivables-'))
  const downloadOb = await mkdtemp(join(tmpdir(), 'hm-fin02-dl-ob-'))

  try {
    // === 1. Semeadura sintética pelas RPCs reais do Financeiro (duas empresas) ===
    const today = (await pgClient.query(`select (now() at time zone (select timezone from public.companies where id = $1))::date::text as d`, [A.id])).rows[0].d
    const authClient = async (email) => {
      const c = createClient(supabaseUrl, publishableKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
      const s = await c.auth.signInWithPassword({ email, password })
      assert(!s.error, `Login sintético falhou: ${s.error?.message}`)
      return c
    }
    const authA = await authClient(A.email)
    const authB = await authClient(B.email)
    const createObligation = async (client, companyId, key, input) => {
      const { data, error } = await client.rpc('create_financial_obligation', {
        p_company_id: companyId,
        p_idempotency_key: `e2e-fin02-${runId}-${key}`,
        p_obligation_origin: input.origin ?? 'general_expense',
        p_description: input.description,
        p_competence_date: input.competence ?? today,
        p_original_amount_cents: input.amount,
        p_due_date: input.dueDate ?? null,
        p_origin_acquisition_id: input.acquisitionId ?? null,
        p_origin_cost_entry_id: null,
        p_counterparty_name: input.counterparty ?? null,
        p_notes: null,
        p_initial_payment_cents: input.pay ?? null,
        p_initial_payment_date: input.payDate ?? null,
        p_payment_method: input.method ?? null,
      })
      assert(!error, `create_financial_obligation ${key} falhou: ${error?.message}`)
      const row = Array.isArray(data) ? data[0] : data
      return row.response_payload
    }

    // Período do recorte: [today-25, today-1]. 230 despesas quitadas dentro dele (>200 do limite da tela).
    const periodFrom = shiftIso(today, -25)
    const periodTo = shiftIso(today, -1)
    const methods = ['pix', 'cash', 'boleto', 'bank_transfer']
    for (let start = 0; start < 230; start += 10) {
      await Promise.all(
        Array.from({ length: 10 }, (_, k) => {
          const i = start + k + 1
          const amount = 100 + i * 7
          return createObligation(authA, A.id, `bulk-${i}`, {
            description: i === 3 ? '=HYPERLINK("http://e2e.invalid")' : i === 4 ? 'Conta; com "aspas"' : `Despesa sintética ${String(i).padStart(3, '0')}`,
            amount,
            pay: amount,
            payDate: shiftIso(today, -1 - (i % 25)),
            method: methods[i % 4],
            counterparty: i % 5 === 0 ? `Credor ${i}` : null,
            competence: shiftIso(today, -1 - (i % 25)),
          })
        }),
      )
    }
    // Quitada ANTES do período: entra no arquivo de obrigações, não no do caixa do recorte.
    await createObligation(authA, A.id, 'antiga', {
      description: 'Quitada antes do período',
      amount: 4321,
      pay: 4321,
      payDate: shiftIso(today, -40),
      method: 'pix',
      competence: shiftIso(today, -40),
    })
    // Pagamento sem meio informado: célula vazia no arquivo (tela mostra "Meio não informado").
    await createObligation(authA, A.id, 'sem-meio', {
      description: 'Pago sem meio informado',
      amount: 555,
      pay: 555,
      payDate: shiftIso(today, -2),
      method: null,
      competence: shiftIso(today, -2),
    })
    // Obrigação parcialmente liquidada: R$ 500,00, R$ 200,00 pagos no caixa e R$ 300,00 em aberto.
    const partial = await createObligation(authA, A.id, 'parcial', {
      description: 'Obrigação parcial E2E',
      amount: 50000,
      pay: 20000,
      payDate: shiftIso(today, -3),
      method: 'boleto',
      dueDate: shiftIso(today, 15),
      counterparty: 'Fornecedor Parcial',
      competence: shiftIso(today, -3),
    })
    // Em aberto e vencida (zero pago): saldo em aberto = valor original.
    await createObligation(authA, A.id, 'vencida', {
      description: 'Energia vencida E2E',
      amount: 12000,
      dueDate: shiftIso(today, -5),
      competence: shiftIso(today, -20),
    })
    // Sem vencimento nem contraparte: células vazias.
    await createObligation(authA, A.id, 'sem-vencimento', {
      description: 'Sem vencimento E2E',
      amount: 999,
      competence: shiftIso(today, -4),
    })
    // Empresa B: dados que A nunca pode ver.
    await createObligation(authB, B.id, 'segredo-pago', {
      description: 'SEGREDO-B pago',
      amount: 88800,
      pay: 88800,
      payDate: shiftIso(today, -2),
      method: 'pix',
      competence: shiftIso(today, -2),
    })
    await createObligation(authB, B.id, 'segredo-aberto', { description: 'SEGREDO-B aberto', amount: 77700, dueDate: shiftIso(today, 3) })
    assert(partial.remaining_amount_cents === 30000 || Number(partial.remaining_amount_cents) === 30000, `Saldo da obrigação parcial inesperado: ${JSON.stringify(partial)}`)

    // Venda parcial de 100, com 40 em caixa e 60 previstos. A empresa B e a venda
    // fora do período têm clientes distintos para detectar vazamentos no arquivo.
    for (const [company, client, buyer, date] of [
      [A, authA, '=Comprador', periodFrom],
      [A, authA, 'Fora do período', today],
      [B, authB, 'SEGREDO-B', periodFrom],
    ]) {
      const { rows: [item] } = await pgClient.query(
        `insert into public.inventory_items (company_id, sku, category, title, condition, operational_status,
           entry_date, allocated_cost_cents, recorded_by_source, created_by)
         values ($1, $2, 'GPU', 'GPU; usada', 'used', 'available', $3, 5000, 'user', $4) returning id, version`,
        [company.id, `EXP-${date}`, date, company.owner.userId],
      )
      const { error } = await client.rpc('confirm_sale', {
        p_company_id: company.id, p_origin_kind: 'direct', p_delivery_date: date, p_customer_name: buyer,
        p_idempotency_key: `e2e-fin02-sale-${runId}-${date}`,
        p_items: [{ item_id: item.id, expected_version: item.version, gross_amount_cents: 10000 }],
        p_initial_receipt: { gross_amount_cents: 4000, effective_date: date, payment_method: 'pix' },
      })
      assert(!error, `Venda parcial falhou: ${error?.message}`)
    }

    // Esperado, calculado direto no banco (independente do RPC de exportação).
    const expectedCash = (
      await pgClient.query(
        `select ce.effective_date::text as d, ce.entry_direction, ce.entry_origin, ce.payment_method, ce.amount_cents::text as amount, ce.description
         from public.cash_entries ce
         where ce.company_id = $1 and ce.effective_date >= $2::date and ce.effective_date <= $3::date
         order by ce.effective_date desc, ce.recorded_at desc, ce.id desc`,
        [A.id, periodFrom, periodTo],
      )
    ).rows
    const expectedOb = (
      await pgClient.query(
        `select o.obligation_origin, o.status, o.description, o.original_amount_cents::text as original,
                (o.original_amount_cents - o.paid_amount_cents)::text as remaining, o.due_date::text as due, o.counterparty_name,
                (o.status in ('open','partially_paid') and o.due_date is not null and o.due_date < $2::date) as overdue
         from public.financial_obligations o
         where o.company_id = $1
         order by case when o.status in ('open','partially_paid') then 0 else 1 end asc,
                  o.due_date asc nulls last, o.competence_date desc, o.recorded_at desc, o.id desc`,
        [A.id, today],
      )
    ).rows
    const totalCashA = Number((await pgClient.query(`select count(*)::int as n from public.cash_entries where company_id = $1`, [A.id])).rows[0].n)
    assert(expectedCash.length > 200, `A semente deveria passar de 200 movimentos no período: ${expectedCash.length}`)
    assert(expectedOb.length > 200, `A semente deveria passar de 200 obrigações: ${expectedOb.length}`)
    assert(totalCashA > expectedCash.length, 'Deveria haver movimento de caixa fora do período (quitada antes do período).')
    console.log(`Semente pronta. Empresa A ${A.id}: ${expectedCash.length} movimentos no período, ${expectedOb.length} obrigações; empresa B ${B.id}.`)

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
    const setDownloadDir = async (dir) => {
      try {
        await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir })
      } catch {
        await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dir })
      }
    }

    // === 3. Login, Financeiro e recorte de período (mais de 200 movimentos) ===
    await login(cdp, A.email, password, A.name)
    await clickButton(cdp, 'Financeiro', SIDEBAR, { exact: false })
    await waitForText(cdp, 'Movimentos de caixa')
    await waitForText(cdp, 'Exportar caixa efetivo (CSV)')
    await clickButton(cdp, 'Filtros')
    await setFieldByLabel(cdp, 'Caixa de', periodFrom)
    await setFieldByLabel(cdp, 'Caixa até', periodTo)
    await clickButton(cdp, 'Aplicar busca e filtros')
    await waitForText(cdp, `Mostrando 200 de ${expectedCash.length} movimentos`)
    await waitForText(cdp, `Mostrando 200 de ${expectedOb.length} obrigações`)
    // Rascunho ainda não aplicado: não pode afetar a exportação.
    await setFieldByLabel(cdp, 'Caixa de', shiftIso(today, -3))

    // === 4. Exportar caixa efetivo: janela observada ===
    await setDownloadDir(downloadCash)
    const digestBefore = await financeDigest(pgClient, A.id)
    const digestBeforeB = await financeDigest(pgClient, B.id)
    const requestsBefore = cdp.requests.length
    await clickButton(cdp, 'Exportar caixa efetivo (CSV)')
    const cashFiles = await waitForDownload(downloadCash)
    await waitForText(cdp, `${expectedCash.length} movimentos exportados em caixa-efetivo-`)
    await sleep(500)
    const cashRequests = cdp.requests.slice(requestsBefore)

    assert(cashFiles.length === 1 && cashFiles[0] === `caixa-efetivo-${today}.csv`, `Arquivo de caixa inesperado: ${JSON.stringify(cashFiles)}`)
    assert(
      cashRequests.every((r) => /\/rest\/v1\/rpc\/export_company_financial_entries$/.test(r.url) && (r.method === 'POST' || r.method === 'OPTIONS')),
      `Requisições inesperadas na janela do caixa: ${JSON.stringify(cashRequests.map((r) => `${r.method} ${r.url}`))}`,
    )
    const cashCalls = cashRequests.filter((r) => r.method === 'POST')
    assert(cashCalls.length === 1, `Esperava exatamente 1 chamada de exportação do caixa: ${cashCalls.length}`)
    const cashBody = JSON.parse(cashCalls[0].body)
    assert(
      cashBody.p_company_id === A.id && cashBody.p_kind === 'cash' && cashBody.p_date_from === periodFrom && cashBody.p_date_to === periodTo &&
        cashBody.p_origin === null && cashBody.p_obligation_status === null && cashBody.p_acquisition_id === null &&
        !('p_limit' in cashBody) && !('p_offset' in cashBody) && !('p_cash_limit' in cashBody),
      `Parâmetros da exportação do caixa inesperados: ${cashCalls[0].body}`,
    )

    // === 5. Conteúdo do CSV de caixa ===
    const cashRaw = await readFile(join(downloadCash, cashFiles[0]))
    assert(cashRaw[0] === 0xef && cashRaw[1] === 0xbb && cashRaw[2] === 0xbf, 'O arquivo de caixa deve começar com BOM UTF-8.')
    const cashText = cashRaw.toString('utf8').slice(1)
    assert(cashText.includes('\r\n'), 'Linhas devem terminar em CRLF.')
    const cashRows = parseCsv(cashText)
    assert(JSON.stringify(cashRows[0]) === JSON.stringify(CASH_HEADERS), `Cabeçalhos do caixa inesperados: ${JSON.stringify(cashRows[0])}`)
    const cashBodyRows = cashRows.slice(1)
    assert(cashBodyRows.length === expectedCash.length, `Esperava ${expectedCash.length} linhas de caixa (recorte aplicado, não as 200 da tela): ${cashBodyRows.length}`)
    assert(cashBodyRows.every((r) => r.length === 7), 'Todas as linhas de caixa devem ter 7 colunas.')
    let cashSum = 0n
    expectedCash.forEach((e, i) => {
      const r = cashBodyRows[i]
      assert(r[0] === e.d, `caixa[${i}] data ${r[0]} vs ${e.d}`)
      assert(r[1] === (e.entry_direction === 'outflow' ? 'Saída' : 'Entrada'), `caixa[${i}] direção ${r[1]}`)
      assert(r[2] === ORIGIN_LABELS[e.entry_origin], `caixa[${i}] origem ${r[2]}`)
      assert(r[3] === (e.payment_method ? METHOD_LABELS[e.payment_method] : ''), `caixa[${i}] meio "${r[3]}" vs ${e.payment_method}`)
      assert(r[4] === reais(e.amount), `caixa[${i}] valor ${r[4]} vs ${e.amount}`)
      const expectedDesc = /^[=+\-@\t\r]/.test(e.description) ? `'${e.description}` : e.description
      assert(r[5] === expectedDesc, `caixa[${i}] descrição "${r[5]}" vs "${expectedDesc}"`)
      cashSum += BigInt(e.amount)
    })
    assert(!cashText.includes('SEGREDO-B'), 'O caixa não pode conter a empresa B.')
    assert(!cashText.includes('Quitada antes do período'), 'O caixa do recorte não pode conter movimento fora do período.')
    assert(cashBodyRows.some((r) => r[3] === ''), 'Deveria haver uma linha de caixa sem meio informado (célula vazia).')
    assert(cashBodyRows.some((r) => r[5] === `'=HYPERLINK("http://e2e.invalid")`), 'Fórmula deveria estar neutralizada no caixa.')
    assert(cashBodyRows.some((r) => r[5] === 'Conta; com "aspas"'), 'Escape de ; e aspas falhou no caixa.')
    assert(!cashBodyRows.some((r) => /^[=+\-@\t\r]/.test(r[5])), 'Nenhuma descrição pode começar com gatilho de fórmula.')
    // Separação: o saldo em aberto (R$ 300,00 da parcial) nunca vira linha de caixa; só os R$ 200,00 efetivamente pagos.
    const partialRows = cashBodyRows.filter((r) => r[5].includes('Obrigação parcial E2E') || (r[4] === '200,00' && r[3] === 'Boleto'))
    assert(partialRows.length === 1 && partialRows[0][4] === '200,00', `A parcial deve ter 1 linha de caixa de 200,00: ${JSON.stringify(partialRows)}`)
    assert(!cashBodyRows.some((r) => r[4] === '300,00' || r[4] === '500,00'), 'Saldo em aberto ou valor original da obrigação não podem aparecer no caixa.')
    const dbSum = BigInt((await pgClient.query(`select coalesce(sum(amount_cents),0)::text as s from public.cash_entries where company_id = $1 and effective_date between $2::date and $3::date`, [A.id, periodFrom, periodTo])).rows[0].s)
    assert(cashSum === dbSum, `Soma do caixa ${cashSum} difere do banco ${dbSum}.`)

    const afterCashMsg = await cdp.eval(`document.querySelector('[data-testid="finance-export-message-cash"]')?.innerText ?? ''`)
    assert(new RegExp(`^${expectedCash.length} movimentos exportados em caixa-efetivo-`).test(afterCashMsg), `Mensagem do caixa inesperada: ${afterCashMsg}`)

    // === 6. Exportar contas a pagar: segundo arquivo, mesma tela e mesmo recorte aplicado ===
    await setDownloadDir(downloadOb)
    const requestsBeforeOb = cdp.requests.length
    await clickButton(cdp, 'Exportar contas a pagar (CSV)')
    const obFiles = await waitForDownload(downloadOb)
    await waitForText(cdp, `${expectedOb.length} contas a pagar exportadas em contas-a-pagar-`)
    await sleep(500)
    const obRequests = cdp.requests.slice(requestsBeforeOb)

    assert(obFiles.length === 1 && obFiles[0] === `contas-a-pagar-${today}.csv`, `Arquivo de contas a pagar inesperado: ${JSON.stringify(obFiles)}`)
    assert(
      obRequests.every((r) => /\/rest\/v1\/rpc\/export_company_financial_entries$/.test(r.url) && (r.method === 'POST' || r.method === 'OPTIONS')),
      `Requisições inesperadas na janela das obrigações: ${JSON.stringify(obRequests.map((r) => `${r.method} ${r.url}`))}`,
    )
    const obCalls = obRequests.filter((r) => r.method === 'POST')
    assert(obCalls.length === 1, `Esperava exatamente 1 chamada de exportação de obrigações: ${obCalls.length}`)
    const obBody = JSON.parse(obCalls[0].body)
    assert(obBody.p_kind === 'obligations' && obBody.p_company_id === A.id && obBody.p_date_from === periodFrom && obBody.p_date_to === periodTo, `Parâmetros das obrigações inesperados: ${obCalls[0].body}`)
    const obRaw = await readFile(join(downloadOb, obFiles[0]))
    assert(obRaw[0] === 0xef && obRaw[1] === 0xbb && obRaw[2] === 0xbf, 'O arquivo de obrigações deve começar com BOM UTF-8.')
    const obText = obRaw.toString('utf8').slice(1)
    const obRows = parseCsv(obText)
    assert(JSON.stringify(obRows[0]) === JSON.stringify(OB_HEADERS), `Cabeçalhos das obrigações inesperados: ${JSON.stringify(obRows[0])}`)
    const obBodyRows = obRows.slice(1)
    assert(obBodyRows.length === expectedOb.length, `Esperava ${expectedOb.length} obrigações (todas, o período não vale para elas): ${obBodyRows.length}`)
    assert(obBodyRows.every((r) => r.length === 9), 'Todas as linhas de obrigação devem ter 9 colunas.')
    let remainingSum = 0n
    expectedOb.forEach((e, i) => {
      const r = obBodyRows[i]
      assert(r[0] === ORIGIN_LABELS[e.obligation_origin], `obrigação[${i}] origem ${r[0]}`)
      assert(r[1] === STATUS_LABELS[e.status], `obrigação[${i}] situação ${r[1]}`)
      assert(r[2] === (e.overdue ? 'Sim' : 'Não'), `obrigação[${i}] vencida ${r[2]}`)
      const expectedDesc = /^[=+\-@\t\r]/.test(e.description) ? `'${e.description}` : e.description
      assert(r[3] === expectedDesc, `obrigação[${i}] descrição "${r[3]}" vs "${expectedDesc}"`)
      assert(r[4] === reais(e.original), `obrigação[${i}] original ${r[4]} vs ${e.original}`)
      assert(r[5] === reais(e.remaining), `obrigação[${i}] em aberto ${r[5]} vs ${e.remaining}`)
      assert(r[6] === (e.due ?? ''), `obrigação[${i}] vencimento "${r[6]}" vs ${e.due}`)
      assert(r[7] === (e.counterparty_name ?? ''), `obrigação[${i}] contraparte "${r[7]}"`)
      remainingSum += BigInt(e.remaining)
    })
    assert(!obText.includes('SEGREDO-B'), 'As obrigações não podem conter a empresa B.')
    assert(obText.includes('Quitada antes do período'), 'As obrigações ignoram o período: a quitada antes dele deve constar.')
    const partialOb = obBodyRows.filter((r) => r[3] === 'Obrigação parcial E2E')
    assert(partialOb.length === 1 && partialOb[0][1] === 'Parcialmente paga' && partialOb[0][4] === '500,00' && partialOb[0][5] === '300,00' && partialOb[0][7] === 'Fornecedor Parcial', `Obrigação parcial inesperada: ${JSON.stringify(partialOb)}`)
    const paidRow = obBodyRows.find((r) => r[1] === 'Quitada')
    assert(paidRow && paidRow[5] === '0,00' && paidRow[6] === '' && paidRow[7] !== undefined, `Quitada deve ter em aberto 0,00 e vencimento vazio: ${JSON.stringify(paidRow)}`)
    const noDue = obBodyRows.find((r) => r[3] === 'Sem vencimento E2E')
    assert(noDue && noDue[6] === '' && noDue[7] === '' && noDue[5] === '9,99', `Sem vencimento/contraparte devem sair vazios: ${JSON.stringify(noDue)}`)
    const overdue = obBodyRows.find((r) => r[3] === 'Energia vencida E2E')
    assert(overdue && overdue[2] === 'Sim' && overdue[1] === 'Em aberto' && overdue[5] === '120,00', `Vencida inesperada: ${JSON.stringify(overdue)}`)
    // Cada arquivo só traz as colunas da sua base.
    assert(!obText.includes('Data efetiva') && !obText.includes('Direção') && !obText.includes('Meio de pagamento'), 'O arquivo de obrigações não pode ter colunas de caixa.')
    assert(!cashText.includes('Em aberto (R$)') && !cashText.includes('Situação') && !cashText.includes('Vencimento'), 'O arquivo de caixa não pode ter colunas de obrigações.')
    assert(remainingSum > 0n && remainingSum !== cashSum, 'Os totais das duas bases não podem coincidir nem ser somados.')

    // === 7. Interface: mensagens discretas, botões liberados e sem erros de console ===
    const obMsg = await cdp.eval(`document.querySelector('[data-testid="finance-export-message-obligations"]')?.innerText ?? ''`)
    assert(new RegExp(`^${expectedOb.length} contas a pagar exportadas em contas-a-pagar-`).test(obMsg), `Mensagem das obrigações inesperada: ${obMsg}`)
    const btns = await cdp.eval(`(() => {
      const find = (t) => { const b = Array.from(document.querySelectorAll('button')).find((x) => x.innerText.trim() === t); return b ? { disabled: b.disabled, busy: b.getAttribute('aria-busy') } : null };
      return { cash: find('Exportar caixa efetivo (CSV)'), ob: find('Exportar contas a pagar (CSV)') };
    })()`)
    assert(btns.cash && btns.ob && !btns.cash.disabled && !btns.ob.disabled && btns.cash.busy === 'false' && btns.ob.busy === 'false', `Botões deveriam voltar ao estado ocioso: ${JSON.stringify(btns)}`)
    await setDownloadDir(downloadReceivables)
    const beforeSales = cdp.requests.length
    await clickButton(cdp, 'Exportar contas a receber (CSV)')
    const salesFiles = await waitForDownload(downloadReceivables)
    await waitForText(cdp, '1 conta a receber exportada em contas-a-receber-')
    const calls = cdp.requests.slice(beforeSales).filter((r) => r.method === 'POST')
    assert(calls.length === 1 && JSON.parse(calls[0].body).p_kind === 'receivables', 'RPC de recebíveis inesperada.')
    assert(salesFiles.length === 1 && salesFiles[0] === `contas-a-receber-${today}.csv`, 'Nome inesperado de recebíveis.')
    const salesText = await readFile(join(downloadReceivables, salesFiles[0]), 'utf8')
    assert(salesText === '\ufeffData da venda;Comprador;Descrição;Valor cobrado (R$);Recebido (R$);Saldo a receber (R$);Vencimento;Situação\r\n'
      + `${periodFrom};'=Comprador;"GPU; usada";100,00;40,00;60,00;;Parcialmente recebida`, 'CSV de recebíveis divergente.')
    const saleCash = cashBodyRows.filter((row) => row[2] === ORIGIN_LABELS.sale_receipt)
    assert(saleCash.length === 1 && saleCash[0][4] === '40,00', 'A venda parcial deve registrar apenas 40,00 no caixa.')
    const digestAfter = await financeDigest(pgClient, A.id)
    const digestAfterB = await financeDigest(pgClient, B.id)
    assert(digestBefore === digestAfter && digestBeforeB === digestAfterB, 'O digest das tabelas financeiras mudou durante as exportações (houve escrita).')
    const allWriteCalls = cdp.requests.slice(requestsBefore).filter((r) => !(r.method === 'OPTIONS' || /export_company_financial_entries$/.test(r.url)))
    assert(allWriteCalls.length === 0, `Nenhuma outra requisição era esperada nas janelas: ${JSON.stringify(allWriteCalls.map((r) => `${r.method} ${r.url}`))}`)

    await verifyExportNavigation(cdp, 'export_company_financial_entries', downloadReceivables,
      () => clickButton(cdp, 'Exportar contas a receber (CSV)'),
      async () => {
        await clickButton(cdp, 'Estoque', SIDEBAR, { exact: false })
        await waitForText(cdp, 'Filtros')
      },
    )
    assert(cdp.errors.length === 0, `Erros de console: ${JSON.stringify(cdp.errors)}`)

    console.log(
      JSON.stringify(
        {
          ok: true,
          recebiveis: { arquivo: salesFiles[0], linhas: 1, colunas: 8 },
          caixa: { arquivo: cashFiles[0], linhas: cashBodyRows.length, colunas: cashRows[0].length },
          obrigacoes: { arquivo: obFiles[0], linhas: obBodyRows.length, colunas: obRows[0].length },
          semDownloadTardio: true, digestIgual: true,
        },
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
    await rm(downloadCash, { recursive: true, force: true }).catch(() => {})
    await rm(downloadReceivables, { recursive: true, force: true }).catch(() => {})
    await rm(downloadOb, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('FALHA E2E MVP-02 Exportação das transações do Financeiro App + Supabase:', err)
  process.exit(1)
})
