/**
 * Verificação E2E real no App + Supabase efêmero + Chromium headless para a confirmação
 * da abertura (MIG-03):
 * - Fluxo real: login → Importação → CSV sintético → mapeamento → prévia → 5. Estoque e saldos iniciais →
 *   conferência → ciência explícita por teclado (Space) → envio por teclado (Enter).
 * - Resposta perdida (Fetch interceptado em Response após commit no Postgres) → marcador
 *   estritamente opaco em sessionStorage (sem payload) → F5 (Page.reload) → redirecionamento
 *   automático para Importação → "Conteúdo indisponível" → "Verificar abertura no servidor"
 *   com a mesma chave → recibo recuperado sem duplicação + re-leitura de "Abertura vigente".
 * - Isolamento entre empresas A e B, confirmação direta feliz na Empresa B, logout limpo,
 *   zero efeitos colaterais em caixa/obrigações/vendas/reservas e layout 320px / 1280px.
 * - Base mensal até o corte (BI-04, opt-in includeMonthlyHistoryProof): a Empresa A recebe uma linha
 *   legada sintética de mês completo anterior ao corte e vê a base `available` na conferência; a
 *   Empresa B segue sem histórico (`empty`, sem prova). Confere o digest exibido e o devolvido pela
 *   revisão contra a evidência gravada, exatamente uma prova por abertura após o F5, a RPC
 *   `query_opening_monthly_history_evidence` como `unchanged` e, após inclusão retroativa, `changed`,
 *   sem misturar empresas (inclusive uma linha-isca na Empresa B) e com acesso negado a terceiros.
 * - Diagnóstico no Painel real (cartão "Consolidado conciliado"): na Empresa A o modo conciliado mostra a base
 *   mensal como conferida antes da inclusão retroativa e como alterada depois, já com a competência e o motivo;
 *   a Empresa B segue "sem prova"; os modos operacional e legado não consultam a RPC; nenhum estado muda o
 *   restante do cartão nem libera valor histórico; cada consulta leva só o `p_company_id` da empresa logada.
 * - Conferência de despesas antes do corte (BI-04, `query_bi04_precutoff_expenses`): a Empresa A recebe, depois da
 *   abertura, um "Aluguel" legado de competência mensal e dois "Aluguel" operacionais do mesmo mês, todos sem caixa.
 *   O Painel conciliado mostra os dois subtotais separados, sem soma, e os dois pares como pendentes de conferência;
 *   nada é reconciliado nem deduzido, e o banco não muda. Operacional, legado e consulta filtrada não mostram o cartão
 *   nem chamam a RPC; a Empresa B aparece sem despesas e nunca vê as da A; a RPC recusa terceiros e anônimo.
 * - Exportação CSV e JSON do Painel conciliado (BI-04): a Blob entregue ao navegador é interceptada localmente (nada vai
 *   para o disco). Na Empresa A, a apuração mensal de vendas do mês elegível sai com os mesmos centavos exatos da tela e da
 *   API, no escopo só vendas antes do corte, igual em CSV e JSON, sem nenhuma consulta nova ao exportar. Depois da venda
 *   legada retroativa e do F5, o arquivo traz só o diagnóstico (prova não verificada), sem dinheiro para aquele mês.
 */
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { provisionOwner } from './provision-owner.mjs'

const { Client } = pg
const SCRIPT_DIR = fileURLToPath(new URL('.', import.meta.url))
const REPO_DIR = resolve(SCRIPT_DIR, '..')
const VITE_BIN = resolve(REPO_DIR, 'node_modules', 'vite', 'bin', 'vite.js')

const APP_PORT = Number(process.env.MIG03_CONFIRM_E2E_APP_PORT || 4179)
const CDP_PORT = Number(process.env.MIG03_CONFIRM_E2E_CDP_PORT || 9228)
const CONFIRM_RPC_PATTERN = '/rest/v1/rpc/confirm_migration_opening'
const MONTHLY_REGION = 'section[aria-label="Base mensal até o corte"]'
const LEGACY_SHA = 'a'.repeat(64)

function requireEnv(name) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Variável obrigatória ausente: ${name}`)
  return value
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error('Nenhum binário do Chrome/Chromium encontrado. Defina CHROME_BIN.')
}

function isoDaysAgo(baseIso, days) {
  const dt = new Date(`${baseIso}T12:00:00Z`)
  dt.setUTCDate(dt.getUTCDate() - days)
  return dt.toISOString().slice(0, 10)
}

async function sha256File(filePath) {
  const bytes = await readFile(filePath)
  return createHash('sha256').update(bytes).digest('hex')
}

async function createSyntheticStockFixture(dir, entryDateIso) {
  const csvPath = join(dir, 'estoque-confirm-mig03.csv')
  const rows = [
    'Produto,Categoria,Quantidade,Custo unitario,Data entrada,Situacao,Condicao,Preco anunciado',
    `RTX 4070 Confirm E2E,GPU,1,"2.800,00",${entryDateIso},Disponivel,Usado,"3.490,00"`,
    'Memoria DDR5 Sem Custo E2E,Memoria,1,,,Disponivel,Usado,',
    'SSD Reservado Revisao E2E,SSD,1,"450,00",,Reservado,Usado,"690,00"',
  ]
  await writeFile(csvPath, `${rows.join('\n')}\n`, 'utf8')
  return { csvPath, sha256: await sha256File(csvPath) }
}

const pad2 = (n) => String(n).padStart(2, '0')

/**
 * Janela mensal esperada para a data de corte: a linha legada entra no mês anterior ao mês do corte
 * (sempre completo). Se o corte cai no último dia do mês, esse mês também fecha e entra na base.
 */
function expectedMonthlyWindow(referenceIso) {
  const [year, month, day] = referenceIso.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const seeded = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 }
  const windowFromMonth = `${seeded.year}-${pad2(seeded.month)}`
  return {
    seeded,
    windowFromMonth,
    windowLabel: `${pad2(seeded.month)}/${seeded.year}`,
    monthCount: day === lastDay ? 2 : 1,
  }
}

/** Lote legado sintético com a execução de comando que o sustenta (sem desligar nenhuma restrição). */
async function createLegacyBatch(pgClient, companyId, ownerId) {
  const hash = 'b'.repeat(64)
  const key = `e2e-monthly-${randomUUID()}`
  const execution = await pgClient.query(
    `insert into internal.command_executions (company_id, command_type, idempotency_key, actor_user_id, actor_source,
       request_hash, request_payload, response_payload)
     values ($1, 'e2e_synthetic_legacy_seed', $2, $3, 'user', $4, '{}', '{}') returning id`,
    [companyId, key, ownerId, hash],
  )
  const executionId = execution.rows[0].id
  const { rows } = await pgClient.query(
    `insert into public.import_batches (company_id, command_execution_id, idempotency_key, content_hash,
       review_context_hash, review_version, confirmed_by, audit_files, summary)
     values ($1, $5, $2, $3, $3, $3 || '.' || $3, $4, '[]', '{}') returning id`,
    [companyId, key, hash, ownerId, executionId],
  )
  return { batchId: rows[0].id, executionId }
}

/** Linha legada sintética de venda, de competência mensal, com a origem canônica da MIG-02. */
async function seedLegacyMonthRow(pgClient, { companyId, ownerId, batch, year, month, rowNumber, label }) {
  const id = randomUUID()
  const originKey = `origin-e2e-monthly-${rowNumber}`
  await pgClient.query(
    `insert into public.legacy_confirmed_origins (company_id, canonical_origin_key, content_sha256, sheet_index,
       row_number, record_kind, record_id, batch_id, command_execution_id)
     values ($1, $2, $3, 0, $4, 'legacy_sale', $5, $6, $7)`,
    [companyId, originKey, LEGACY_SHA, rowNumber, id, batch.batchId, batch.executionId],
  )
  await pgClient.query(
    `insert into public.legacy_sales_records (id, company_id, batch_id, command_execution_id, canonical_origin_key,
       content_sha256, sheet_index, row_number, file_name, sheet_name, mapping_version, prepared_at, imported_by,
       product_name, normalized_product_name, date_precision, business_date, competence_year, competence_month,
       quantity, unit_cost_cents, unit_sale_price_cents, total_cost_cents, total_revenue_cents,
       unit_cost_zero_confirmed, original_snapshot)
     values ($5, $1, $6, $11, $2, $3, 0, $4, 'legado.csv', 'Vendas', 'map.v1', now(), $7,
       $8, internal.normalize_migration_text_token($8), 'month_only', null, $9, $10,
       1, 100000, 150000, 100000, 150000, true, '{}')`,
    [companyId, originKey, LEGACY_SHA, rowNumber, id, batch.batchId, ownerId, label, year, month, batch.executionId],
  )
  return id
}

const EXPENSE_SHA = 'c'.repeat(64)
const EXPENSES_SECTION = 'section[aria-labelledby="hm-dash-precutoff-expenses"]'
const EXPENSES_RPC_PATTERN = /\/rest\/v1\/rpc\/query_bi04_precutoff_expenses(?:\?|$)/
const EXPENSE_AMOUNT_CENTS = 120_000

/**
 * Despesas sintéticas da Empresa A, sem caixa: um "Aluguel" legado só com a competência do mês (importado antes da
 * abertura) e dois "Aluguel" operacionais abertos do mesmo mês e valor (gravados depois dela). Mês inteiro anterior ao corte.
 */
async function seedPrecutoffExpenses(pgClient, { companyId, ownerId, batch, month }) {
  const [year, monthNumber] = month.split('-').map(Number)
  const legacyId = randomUUID()
  const originKey = 'origin-e2e-expense-1'
  await pgClient.query(
    `insert into public.legacy_confirmed_origins (company_id, canonical_origin_key, content_sha256, sheet_index,
       row_number, record_kind, record_id, batch_id, command_execution_id)
     values ($1, $2, $3, 0, 1, 'legacy_expense', $4, $5, $6)`,
    [companyId, originKey, EXPENSE_SHA, legacyId, batch.batchId, batch.executionId],
  )
  await pgClient.query(
    `insert into public.legacy_period_expenses (id, company_id, batch_id, command_execution_id, canonical_origin_key,
       content_sha256, sheet_index, row_number, file_name, sheet_name, mapping_version, prepared_at, imported_by,
       imported_at, label, normalized_label, input_mode, resolved_amount_cents, accepted_by_user, date_precision,
       business_date, competence_year, competence_month, original_snapshot)
     values ($4, $1, $5, $6, $2, $3, 0, 1, 'despesas.csv', 'Despesas', 'map.v1', now(), $7, now() - interval '2 days',
       'Aluguel', internal.normalize_migration_text_token('Aluguel'), 'fixed_amount', $8, true, 'month_only', null,
       $9, $10, '{}')`,
    [companyId, originKey, EXPENSE_SHA, legacyId, batch.batchId, batch.executionId, ownerId, EXPENSE_AMOUNT_CENTS, year, monthNumber],
  )
  const execution = await pgClient.query(
    `insert into internal.command_executions (company_id, command_type, idempotency_key, actor_user_id, request_hash, request_payload, response_payload)
     values ($1, 'confirm_sale', $2, $3, $4, '{}', '{}') returning id`,
    [companyId, randomUUID(), ownerId, 'c'.repeat(64)],
  )
  await pgClient.query('set session_replication_role = replica')
  try {
    const obligations = []
    for (const [day, counterparty] of [['05', null], ['20', 'Depósito sintético']]) {
      const { rows } = await pgClient.query(
        `insert into public.financial_obligations (company_id, obligation_origin, description, counterparty_name,
           competence_date, original_amount_cents, paid_amount_cents, status, command_execution_id)
         values ($1, 'general_expense', 'Aluguel', $2, $3, $4, 0, 'open', $5) returning id`,
        [companyId, counterparty, `${month}-${day}`, EXPENSE_AMOUNT_CENTS, execution.rows[0].id],
      )
      obligations.push(rows[0].id)
    }
    return { legacyId, obligations }
  } finally {
    await pgClient.query('set session_replication_role = origin')
  }
}

const DOWNLOAD_HOOK = `(() => {
  if (window.__hmDownloadHook) return;
  window.__hmDownloadHook = true;
  window.__hmDownloads = [];
  const blobs = new Map();
  const create = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => { const url = create(blob); blobs.set(url, blob); return url; };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    const blob = this.download ? blobs.get(this.href) : null;
    if (!blob) return click.call(this);
    const filename = this.download;
    blob.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer);
      window.__hmDownloads.push({
        filename,
        type: blob.type,
        bom: bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf,
        text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes),
      });
    });
  };
})()`
const SALES_METRIC_PREFIX = 'reconciled_monthly_sales_'

/** CSV do Painel (delimitador ";", aspas RFC 4180): metadados `meta:*` e linhas com os nomes de coluna do cabeçalho. */
function parseExportCsv(text) {
  const records = []
  let record = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index += 1 } else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"') quoted = true
    else if (char === ';') { record.push(cell); cell = '' } else if (char === '\r' && text[index + 1] === '\n') {
      record.push(cell); records.push(record); record = []; cell = ''; index += 1
    } else cell += char
  }
  record.push(cell)
  records.push(record)
  const headerIndex = records.findIndex((fields) => fields[0] === 'section' && fields[1] === 'metric_key')
  if (headerIndex < 0) throw new Error('CSV exportado sem cabeçalho')
  const header = records[headerIndex]
  const meta = Object.fromEntries(records.slice(0, headerIndex).map(([key, value]) => [key.replace(/^meta:/, ''), value]))
  const rows = records.slice(headerIndex + 1).filter((fields) => fields.length === header.length).map((fields) => {
    const item = Object.fromEntries(header.map((name, position) => [name, fields[position]]))
    return {
      metricKey: item.metric_key,
      dimensionKey: item.dimension_key,
      source: item.source,
      valueState: item.value_state,
      valueKind: item.value_kind,
      rawValue: item.raw_value === '' ? null : item.raw_value,
      formattedValue: item.formatted_value.replace(/\u00a0/g, ' '),
      reasonCode: item.reason_code === '' ? null : item.reason_code,
    }
  })
  return { meta, rows }
}

function parseExportJson(text) {
  const doc = JSON.parse(text)
  return {
    meta: doc.metadata,
    rows: doc.rows.map((item) => ({
      metricKey: item.metricKey,
      dimensionKey: item.dimensionKey,
      source: item.source,
      valueState: item.valueState,
      valueKind: item.valueKind,
      rawValue: item.rawValue,
      formattedValue: item.formattedValue.replace(/\u00a0/g, ' '),
      reasonCode: item.reasonCode,
    })),
  }
}

function findKey(value, key) {
  if (value && typeof value === 'object') {
    if (key in value) return value[key]
    for (const child of Object.values(value)) {
      const found = findKey(child, key)
      if (found !== undefined) return found
    }
  }
  return undefined
}

async function signIn(supabaseUrl, apiKey, email, password) {
  const res = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || typeof body.access_token !== 'string') throw new Error(`Login REST falhou (${res.status})`)
  return body.access_token
}

async function callEvidenceRpc(supabaseUrl, apiKey, token, companyId) {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/query_opening_monthly_history_evidence`, {
    method: 'POST',
    headers: { apikey: apiKey, authorization: `Bearer ${token ?? apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_company_id: companyId }),
  })
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) }
}

async function callPrecutoffExpensesRpc(supabaseUrl, apiKey, token, companyId, month) {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/query_bi04_precutoff_expenses`, {
    method: 'POST',
    headers: { apikey: apiKey, authorization: `Bearer ${token ?? apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_company_id: companyId, p_from_month: `${month}-01`, p_to_month: `${month}-01` }),
  })
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) }
}

async function callMonthlySalesRpc(supabaseUrl, apiKey, token, companyId, month) {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/query_opening_monthly_sales_values`, {
    method: 'POST',
    headers: { apikey: apiKey, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_company_id: companyId, p_from_month: month, p_to_month: month }),
  })
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) }
}

class CdpClient {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.listeners = new Map()
    this.errors = []
    this.allowSimulatedNetworkErrors = false
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) rej(new Error(msg.error.message))
        else res(msg.result)
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method)
        if (handlers) {
          for (const handler of handlers) {
            void handler(msg.params)
          }
        }
        if (msg.method === 'Runtime.exceptionThrown') {
          const d = msg.params?.exceptionDetails
          this.errors.push(`${d?.text ?? 'Runtime exception'}: ${d?.exception?.description ?? ''}`)
        } else if (msg.method === 'Log.entryAdded') {
          const entry = msg.params?.entry
          const isSimulated =
            this.allowSimulatedNetworkErrors &&
            /ERR_CONNECTION_RESET|ERR_FAILED|Failed to load resource/i.test(entry?.text ?? '')
          if (entry?.level === 'error' && !isSimulated && !(entry.url ?? '').endsWith('/favicon.ico')) {
            this.errors.push(`Log error: ${entry.text} (${entry.url ?? ''})`)
          }
        }
      }
    })
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set())
    this.listeners.get(method).add(handler)
    return () => {
      this.listeners.get(method)?.delete(handler)
    }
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function isTransientEvalError(error) {
  const msg = error instanceof Error ? error.message : String(error)
  return /Execution context was destroyed|Cannot find context with specified id|Inspected target navigated or closed/i.test(msg)
}

async function waitForUrl(url, timeoutMs = 25_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return res
    } catch {
      // retry
    }
    await sleep(250)
  }
  throw new Error(`Timeout aguardando ${url}`)
}

async function waitForCondition(cdp, expression, description, timeoutMs = 20_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      if (await cdp.eval(expression)) return
    } catch (error) {
      if (!isTransientEvalError(error)) throw error
    }
    await sleep(120)
  }
  const snippet = await cdp.eval(`(document.body?.innerText ?? '').slice(-4000)`).catch(() => '')
  throw new Error(`Condição não atendida em ${timeoutMs}ms: ${description}\nTela:\n${snippet}`)
}

async function waitForText(cdp, text, timeoutMs = 20_000) {
  await waitForCondition(
    cdp,
    `Boolean(document.body) && (document.body.innerText || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').includes(${JSON.stringify(text)})`,
    `texto "${text}"`,
    timeoutMs,
  )
}

async function clickButton(cdp, text, scopeSelector = 'body', exact = true, timeoutMs = 12_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    let clicked = false
    try {
      clicked = await cdp.eval(`(() => {
        const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body;
        if (!scope) return false;
        const target = ${JSON.stringify(text)};
        const buttons = Array.from(scope.querySelectorAll('button')).filter((b) => {
          if (b.disabled) return false;
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        const match = buttons.find((b) => {
          const t = (b.innerText || '').trim().replace(/\\s+/g, ' ');
          const a = (b.getAttribute('aria-label') || '').trim();
          return ${exact ? 't === target || a === target' : 't.includes(target) || a.includes(target)'};
        });
        if (!match) return false;
        match.scrollIntoView({ block: 'center', inline: 'center' });
        match.click();
        return true;
      })()`)
    } catch (error) {
      if (!isTransientEvalError(error)) throw error
    }
    if (clicked) return
    await sleep(120)
  }
  throw new Error(`Botão não encontrado/habilitado em "${scopeSelector}": "${text}"`)
}

async function setInputByLabel(cdp, labelText, value) {
  const ok = await cdp.eval(`(() => {
    const label = Array.from(document.querySelectorAll('label')).find((l) => (l.innerText || '').trim() === ${JSON.stringify(labelText)});
    if (!label) return false;
    const el = label.htmlFor ? document.getElementById(label.htmlFor) : label.querySelector('input, textarea, select');
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    el.focus();
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value === ${JSON.stringify(value)};
  })()`)
  if (!ok) throw new Error(`Campo "${labelText}" não encontrado ou rejeitou "${value}"`)
}

async function uploadFile(cdp, filePath) {
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: 'input[type="file"]',
  })
  if (!nodeId) throw new Error('Input de arquivo não encontrado')
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [filePath] })
}

async function pressKey(cdp, key, code, vk, text) {
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }
  await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

async function setViewport(cdp, width, height, mobile) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: mobile ? 2 : 1,
    mobile,
  })
}

async function assertLayout(cdp, label, mobileNav) {
  await sleep(150)
  const metrics = await cdp.eval(`(() => {
    const nav = document.querySelector('nav[aria-label="Navegação inferior"]');
    const buttons = nav ? Array.from(nav.querySelectorAll('button')).map((b) => {
      const r = b.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), right: Math.round(r.right) };
    }) : [];
    return {
      width: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      navCount: buttons.length,
      singleRow: new Set(buttons.map((b) => b.top)).size === 1,
      minW: buttons.length ? Math.min(...buttons.map((b) => b.w)) : 0,
      minH: buttons.length ? Math.min(...buttons.map((b) => b.h)) : 0,
      maxRight: buttons.length ? Math.max(...buttons.map((b) => b.right)) : 0,
    };
  })()`)
  if (metrics.scrollWidth > metrics.width) {
    throw new Error(`Overflow horizontal em "${label}": scrollWidth=${metrics.scrollWidth} > ${metrics.width}`)
  }
  if (mobileNav && (metrics.navCount !== 5 || !metrics.singleRow || metrics.minW < 44 || metrics.minH < 44 || metrics.maxRight > metrics.width)) {
    throw new Error(`Navegação inferior inválida em "${label}": ${JSON.stringify(metrics)}`)
  }
  return metrics
}

async function login(cdp, email, password, companyName) {
  await waitForText(cdp, 'Entrar no Lote a Lote')
  await setInputByLabel(cdp, 'E-mail', email)
  await setInputByLabel(cdp, 'Senha', password)
  await clickButton(cdp, 'Entrar', 'form', true)
  await waitForText(cdp, companyName)
}

async function fillOpeningFormAndReview(cdp, csvPath, referenceDateIso, description, openingCash, expectedMonthly = null, payable = null) {
  const sidebar = 'aside[aria-label="Navegação lateral do aplicativo"]'
  await clickButton(cdp, 'Importação', sidebar, true)
  await waitForText(cdp, 'Preparar planilhas para importação')

  await uploadFile(cdp, csvPath)
  await clickButton(cdp, 'Avançar para o mapeamento', 'main', false)
  await clickButton(cdp, 'Gerar prévia (não grava nada)', 'main', true)
  await waitForText(cdp, 'Revisar a prévia, que não grava nada')

  // Inclui também a linha 3 (sem custo/data) e a linha 4 (reservado) na seleção da prévia.
  await cdp.eval(`(() => {
    for (const box of document.querySelectorAll('input[type="checkbox"]')) {
      const label = box.getAttribute('aria-label') || '';
      if ((label.includes('Memoria DDR5 Sem Custo E2E') || label.includes('SSD Reservado Revisao E2E')) && !box.checked) {
        box.click();
      }
    }
  })()`)

  await clickButton(cdp, '5. Estoque e saldos iniciais', 'main', true)
  await waitForText(cdp, 'Data de referência e fonte')

  await setInputByLabel(cdp, 'Data de referência', referenceDateIso)
  await setInputByLabel(cdp, 'Descrição da fonte conferida', description)

  // Peça reservada fica em revisão (não vira unidade criada nem reserva); saldos independentes preenchidos.
  await cdp.eval(`(() => {
    const selectSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
    for (const li of document.querySelectorAll('table[aria-label="Unidades em preparação"] tbody > tr')) {
      if ((li.innerText || '').includes('SSD Reservado Revisao E2E')) {
        const dispSelect = Array.from(li.querySelectorAll('select')).find((s) =>
          (document.querySelector('label[for="' + s.id + '"]')?.innerText || '').includes('O que fazer com esta unidade'),
        );
        if (dispSelect && selectSetter) {
          selectSetter.call(dispSelect, 'keep_in_review');
          dispSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    }
    for (const select of document.querySelectorAll('select')) {
      const label = document.querySelector('label[for="' + select.id + '"]')?.innerText || '';
      if (label.trim() === 'Situação' && select.value === '' && selectSetter) {
        selectSetter.call(select, 'available');
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    for (const fieldset of document.querySelectorAll('fieldset')) {
      const legend = (fieldset.querySelector('legend')?.innerText || '').trim();
      if (!['Caixa', 'A receber', 'A pagar'].includes(legend)) continue;
      const labels = Array.from(fieldset.querySelectorAll('label'));
      if (legend === 'A pagar' && !${Boolean(payable)}) {
        labels.find((l) => l.innerText.includes('Zero confirmado'))?.click();
      } else {
        labels.find((l) => l.innerText.includes('Informar valor'))?.click();
      }
    }
  })()`)

  if (payable) await setInputByLabel(cdp, 'Valor de a pagar', payable)
  await setInputByLabel(cdp, 'Valor de caixa', openingCash)
  await setInputByLabel(cdp, 'Valor de a receber', '800,00')

  await cdp.eval(`(() => {
    for (const fieldset of document.querySelectorAll('fieldset')) {
      const legend = (fieldset.querySelector('legend')?.innerText || '').trim();
      if (!['Caixa', 'A receber', 'A pagar'].includes(legend)) continue;
      const box = Array.from(fieldset.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.closest('label')?.innerText || '').includes('Conferi este saldo') ||
        (document.querySelector('label[for="' + el.id + '"]')?.innerText || '').includes('Conferi este saldo'),
      );
      if (box && !box.checked) box.click();
    }
  })()`)

  await clickButton(cdp, 'Conferir a abertura', 'main', true)
  await waitForCondition(
    cdp,
    `Boolean(document.body) && !(document.body.innerText || '').includes('Conferindo a abertura') && (document.body.innerText || '').includes('Resultado da conferência') && (document.body.innerText || '').includes('Entendo o efeito e quero confirmar esta abertura')`,
    'conferência válida concluída e ciência liberada',
  )
  await waitForText(cdp, 'Lançamentos de caixa até o corte')
  await waitForText(cdp, 'Base mensal até o corte')
  if (expectedMonthly) {
    await waitForText(cdp, 'Primeiro mês de referência')
    await waitForText(cdp, 'candidata a ser guardada como prova da abertura')
  } else {
    await waitForText(cdp, 'Não há histórico mensal até o corte.')
  }
}

/** Lê a região "Base mensal até o corte" como a pessoa a vê (fatos exibidos, sem dinheiro). */
async function readMonthlyRegion(cdp) {
  const region = await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(MONTHLY_REGION)});
    if (!el) return null;
    const facts = Object.fromEntries(Array.from(el.querySelectorAll('dt'), (t) => [t.textContent, t.nextElementSibling?.textContent ?? '']));
    return { facts, text: (el.textContent || '').replace(/\\u00a0/g, ' ') };
  })()`)
  if (!region) throw new Error('Região "Base mensal até o corte" ausente na conferência')
  if (/R\$/.test(region.text)) throw new Error(`Base mensal exibiu valor financeiro: ${region.text}`)
  return region
}

async function waitForReviewProof(cdp, minCount) {
  const start = Date.now()
  while (Date.now() - start < 10_000) {
    if (cdp.reviewProofs.length >= minCount) return cdp.reviewProofs[cdp.reviewProofs.length - 1]
    await sleep(100)
  }
  throw new Error('Resposta da revisão não capturada pelo Network')
}

function assertOptInRequests(cdp, rpc, label) {
  const requests = cdp.rpcRequests.filter((r) => r.rpc === rpc)
  if (requests.length === 0) throw new Error(`Nenhum pedido ${rpc} capturado (${label})`)
  for (const request of requests) {
    const flag = findKey(JSON.parse(request.body), 'includeMonthlyHistoryProof')
    if (flag !== true) throw new Error(`${rpc} sem includeMonthlyHistoryProof: true (${label})`)
  }
}

/**
 * Prova no Postgres: exatamente uma prova por abertura, amarrada à revisão e coerente com o que a
 * conferência exibiu e com o que o servidor devolveu na revisão.
 */
async function verifyMonthlyEvidence(pgClient, { companyId, label, ui, reviewProof, expected, referenceDateIso }) {
  const { rows } = await pgClient.query(
    `select e.opening_id, e.bound_review_version, o.review_version, e.source_months_digest, e.sealed_months_digest,
            e.source_context ->> 'companyId' as source_company, e.source_context ->> 'referenceDate' as source_reference,
            e.source_context ->> 'windowFromMonth' as window_from,
            pg_catalog.jsonb_array_length(e.source_context -> 'months') as month_count,
            pg_catalog.jsonb_array_length(e.overlap_months) as overlap_count,
            (select count(*)::int from public.opening_monthly_history_evidence x where x.opening_id = o.id) as per_opening
       from public.company_openings o
       join public.opening_monthly_history_evidence e on e.company_id = o.company_id and e.opening_id = o.id
      where o.company_id = $1`,
    [companyId],
  )
  const [evidence] = rows
  if (rows.length !== 1 || evidence.per_opening !== 1) {
    throw new Error(`Esperava exatamente uma prova mensal (${label}): ${JSON.stringify(rows)}`)
  }
  const problems = []
  if (evidence.bound_review_version !== evidence.review_version) problems.push('prova não amarrada à revisão da abertura')
  if (reviewProof?.status !== 'available') problems.push(`revisão não devolveu available: ${JSON.stringify(reviewProof)}`)
  if (evidence.source_months_digest !== reviewProof?.sourceMonthsDigest) problems.push('digest gravado difere do devolvido pela revisão')
  if (ui.facts['Resumo da base (início)'] !== evidence.source_months_digest.slice(0, 12)) problems.push('digest exibido difere do gravado')
  if (ui.facts['Primeiro mês de referência'] !== expected.windowLabel || evidence.window_from !== expected.windowFromMonth) problems.push('competência inicial divergente')
  if (reviewProof?.windowFromMonth !== expected.windowFromMonth) problems.push('competência da revisão divergente')
  if (String(evidence.month_count) !== ui.facts['Meses na base'] || evidence.month_count !== expected.monthCount) problems.push('número de meses divergente')
  if (reviewProof?.monthCount !== expected.monthCount) problems.push('monthCount da revisão divergente')
  if (evidence.overlap_count !== expected.monthCount) problems.push('vínculos mensais não cobrem todos os meses')
  if (evidence.source_company !== companyId) problems.push('prova de outra empresa')
  if (evidence.source_reference !== referenceDateIso) problems.push('data de corte divergente')
  if (problems.length > 0) throw new Error(`Prova mensal inconsistente (${label}): ${problems.join('; ')}`)
  return evidence
}

async function queryCompanyCounts(pgClient, companyId) {
  const tables = [
    'company_openings',
    'opening_stock_units',
    'opening_balances',
    'opening_cash_coverage_evidence',
    'opening_monthly_history_evidence',
    'inventory_items',
    'inventory_item_events',
    'cash_entries',
    'financial_obligations',
    'sales',
    'reservations',
    'acquisitions',
  ]
  const out = {}
  for (const t of tables) {
    const res = await pgClient.query(`select count(*)::int as n from public.${t} where company_id = $1`, [companyId])
    out[t] = res.rows[0].n
  }
  return out
}

/** Tabelas que a conferência de despesas lê (e nunca grava) e as que provam ausência de caixa. */
async function expenseTableCounts(pgClient, companyId) {
  const out = {}
  for (const table of ['legacy_period_expenses', 'financial_obligations', 'financial_settlements', 'cash_entries']) {
    const { rows } = await pgClient.query(`select count(*)::int as n from public.${table} where company_id = $1`, [companyId])
    out[table] = rows[0].n
  }
  return out
}

async function verifyOpeningCashEvidence(cdp, pgClient, companyId, referenceDateIso, openingCents) {
  const { rows } = await pgClient.query(
    `select o.contract_version as "openingVersion", b.amount_cents::text as "openingCents",
            left(e.bound_review_version, 12) as "reviewPrefix",
            e.reference_date::text as "cutoffDate", (e.bound_review_version = o.review_version) as bound,
            e.cutoff_entry_count::text as count, e.cutoff_inflows_cents::text as inflows,
            e.cutoff_outflows_cents::text as outflows
       from public.company_openings o
       join public.opening_cash_coverage_evidence e on e.company_id = o.company_id and e.opening_id = o.id
       join public.opening_balances b on b.company_id = o.company_id and b.opening_id = o.id and b.nature = 'cash'
      where o.company_id = $1`,
    [companyId],
  )
  const [evidence] = rows
  if (rows.length !== 1 || evidence.openingVersion !== 'mig-03-contract.v4' || !evidence.bound ||
      evidence.cutoffDate !== referenceDateIso || evidence.openingCents !== openingCents ||
      evidence.count !== '0' || evidence.inflows !== '0' || evidence.outflows !== '0') {
    throw new Error(`Evidência do caixa de abertura divergente: ${JSON.stringify(rows)}`)
  }

  const expected = {
    'Data de referência (fim do dia, inclusive)': evidence.cutoffDate,
    'Lançamentos até o corte': evidence.count,
    'Entradas registradas': 'R$\u00a00,00',
    'Saídas registradas': 'R$\u00a00,00',
  }
  await waitForCondition(cdp, `Array.from(document.querySelectorAll('section[aria-label="Evidência de caixa da abertura"]')).some((region) => {
    const facts = Object.fromEntries(Array.from(region.querySelectorAll('dt'), (term) => [term.textContent, term.nextElementSibling?.textContent]));
    return Object.entries(${JSON.stringify(expected)}).every(([label, value]) => facts[label] === value)
      && region.textContent.includes(${JSON.stringify(`vinculada à revisão ${evidence.reviewPrefix}`)});
  })`, 'recibo exibe a evidência de caixa vinculada à revisão gravada')
}

const MONTH_ABBREVIATIONS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const INTEGRITY_SECTION = 'section[aria-labelledby="hm-dash-monthly-history-title"]'
const EVIDENCE_RPC_PATTERN = /\/rest\/v1\/rpc\/query_opening_monthly_history_evidence(?:\?|$)/
const POSITION_RPC_PATTERN = /\/rest\/v1\/rpc\/query_bi04_position_components(?:\?|$)/
const CASH_PROOF_RPC_PATTERN = /\/rest\/v1\/rpc\/query_opening_cash_position(?:\?|$)/
const POSITION_CONTRACT = 'bi04-position-components.v3'
const POSITION_COMPONENTS = [
  'Caixa',
  'Estoque a custo',
  'Recebíveis de vendas',
  'Contas a pagar',
  'Encargos de venda em aberto',
  'Sinais devolvíveis',
]
const PHYSICAL_STATUSES = "('pending_inspection','available','reserved','in_maintenance','returned_for_inspection')"

/** Centavos exatos (texto) → "R$ 1.234,56" como o Painel formata (espaço inseparável após o R$). */
function brl(cents) {
  const value = BigInt(cents)
  const negative = value < 0n
  const abs = negative ? -value : value
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${negative ? '-' : ''}R$\u00a0${whole},${(abs % 100n).toString().padStart(2, '0')}`
}

async function callPositionRpc(supabaseUrl, apiKey, token, companyId, positionDate) {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/query_bi04_position_components`, {
    method: 'POST',
    headers: { apikey: apiKey, authorization: `Bearer ${token ?? apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_company_id: companyId, p_position_date: positionDate }),
  })
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) }
}

/**
 * O que o Painel precisa mostrar na posição do dia, calculado direto das tabelas (sem RPC e sem leitor do app),
 * para que a prova do navegador não dependa da fonte que está sendo provada.
 */
async function expectedPosition(pgClient, companyId, positionDate) {
  const { rows } = await pgClient.query(
    `select
       (select b.amount_cents::text from public.opening_balances b where b.company_id = $1 and b.nature = 'cash') as opening_cash,
       (select coalesce(sum(case when e.entry_direction = 'inflow' then e.amount_cents else -e.amount_cents end), 0)::text
          from public.cash_entries e
          join public.company_openings o on o.company_id = e.company_id
         where e.company_id = $1 and e.effective_date > o.reference_date and e.effective_date <= $2::date) as post_net,
       (select count(*)::int from public.inventory_items i where i.company_id = $1 and i.operational_status in ${PHYSICAL_STATUSES}) as stock_items,
       (select count(i.allocated_cost_cents)::int from public.inventory_items i where i.company_id = $1 and i.operational_status in ${PHYSICAL_STATUSES}) as stock_known,
       (select count(*)::int from public.inventory_items i where i.company_id = $1 and i.operational_status in ${PHYSICAL_STATUSES} and i.allocated_cost_cents = 0) as stock_zero,
       (select coalesce(sum(i.allocated_cost_cents), 0)::text from public.inventory_items i where i.company_id = $1 and i.operational_status in ${PHYSICAL_STATUSES}) as stock_subtotal,
       (select coalesce(sum(s.charged_amount_cents::numeric - s.cancelled_receivable_cents::numeric - (s.carried_reservation_deposit_cents::numeric + s.direct_receipts_gross_cents::numeric)), 0)::text
          from public.sales s where s.company_id = $1) as receivables,
       (select coalesce(sum(s.total_charges_cents::numeric - (s.charges_withheld_total_cents::numeric + s.charges_paid_separately_total_cents::numeric)), 0)::text
          from public.sales s where s.company_id = $1) as charges,
       (select coalesce(sum(o.original_amount_cents::numeric - o.paid_amount_cents::numeric) filter (where o.status in ('open', 'partially_paid')), 0)::text
          from public.financial_obligations o where o.company_id = $1) as payables,
       (select coalesce(sum(r.total_received_cents - r.total_refunded_cents) filter (where r.status = 'open'), 0)::text
          from public.reservations r where r.company_id = $1) as deposits,
       (select o.id::text from public.company_openings o where o.company_id = $1) as opening_id`,
    [companyId, positionDate],
  )
  const row = rows[0]
  const cash = (BigInt(row.opening_cash) + BigInt(row.post_net)).toString()
  const stock = {
    itemCount: row.stock_items,
    knownCount: row.stock_known,
    declaredZeroCount: row.stock_zero,
    subtotal: row.stock_subtotal,
  }
  const stockFigure =
    stock.itemCount === 0
      ? { state: 'confirmed_zero', text: brl('0') }
      : stock.knownCount === stock.itemCount
        ? {
            state: stock.subtotal === '0' && stock.declaredZeroCount === stock.itemCount ? 'confirmed_zero' : 'value',
            text: brl(stock.subtotal),
          }
        : stock.knownCount === 0
          ? { state: 'unavailable', text: 'Indisponível' }
          : { state: 'partial', text: brl(stock.subtotal) }
  const amount = (cents) => ({ state: cents === '0' ? ['value', 'confirmed_zero'] : 'value', text: brl(cents) })
  return {
    openingId: row.opening_id,
    cashCents: cash,
    stock,
    raw: { receivables: row.receivables, charges: row.charges, payables: row.payables, deposits: row.deposits },
    figures: {
      Caixa: { state: 'value', text: brl(cash) },
      'Estoque a custo': stockFigure,
      'Recebíveis de vendas': amount(row.receivables),
      'Contas a pagar': amount(row.payables),
      'Encargos de venda em aberto': amount(row.charges),
      'Sinais devolvíveis': amount(row.deposits),
    },
  }
}

/** Compromissos sintéticos só da Empresa B (a A fica zerada) e o custo do item sem custo passa a ser zero declarado. */
async function seedCompanyBPosition(pgClient, companyId, ownerId) {
  const execution = async () => {
    const created = await pgClient.query(
      `insert into internal.command_executions (company_id, command_type, idempotency_key, actor_user_id, request_hash, request_payload, response_payload)
       values ($1, 'confirm_sale', $2, $3, $4, '{}', '{}') returning id`,
      [companyId, randomUUID(), ownerId, 'c'.repeat(64)],
    )
    return created.rows[0].id
  }
  await pgClient.query("set session_replication_role = replica")
  try {
    await pgClient.query(
      `insert into public.financial_obligations (company_id, obligation_origin, description, competence_date,
         original_amount_cents, paid_amount_cents, status, command_execution_id)
       values ($1, 'general_expense', 'Obrigação sintética E2E B', (now() at time zone 'America/Sao_Paulo')::date, 100000, 0, 'open', $2)`,
      [companyId, await execution()],
    )
    await pgClient.query(
      `insert into public.sales (company_id, origin_kind, delivery_date, competence_year, competence_month,
         gross_amount_cents, charged_amount_cents, total_charges_cents, fee_amount_cents, net_revenue_amount_cents, cost_completeness,
         known_cost_item_count, unknown_cost_item_count, recorded_by_source, command_execution_id,
         cancelled_receivable_cents, direct_receipts_gross_cents, direct_receipts_net_cash_cents, charges_withheld_total_cents)
       values ($1, 'direct', current_date, extract(year from current_date), extract(month from current_date),
         50000, 50000, 3000, 3000, 47000, 'unknown', 0, 1, 'system', $2, 0, 20000, 19000, 1000)`,
      [companyId, await execution()],
    )
    await pgClient.query(
      `insert into public.reservations (company_id, agreed_amount_cents, expires_on, command_execution_id, status,
         total_received_cents, total_refunded_cents)
       values ($1, 1000000, current_date + 30, $2, 'open', 30000, 5000)`,
      [companyId, await execution()],
    )
    const zeroed = await pgClient.query(
      `update public.inventory_items set allocated_cost_cents = 0
        where company_id = $1 and title ilike 'Memoria DDR5%' and allocated_cost_cents is null`,
      [companyId],
    )
    if (zeroed.rowCount !== 1) throw new Error(`Esperava 1 item sem custo na Empresa B, encontrou ${zeroed.rowCount}`)
  } finally {
    await pgClient.query("set session_replication_role = origin")
  }
}

/** Corpo da RPC lido direto na API contra os números calculados no banco. */
function verifyPositionRpcBody(rest, companyId, expected, coverage, label) {
  const body = rest.body
  const stock = body?.physicalStock
  const fail = (what) => {
    throw new Error(`RPC de posição (${label}): ${what}: ${JSON.stringify(rest).slice(0, 700)}`)
  }
  if (!rest.ok || body?.contractVersion !== POSITION_CONTRACT || body.companyId !== companyId || body.singleSnapshot !== true) fail('contrato ou escopo')
  if (body.opening?.openingId !== expected.openingId || body.cash?.proof?.opening?.openingCashBalanceCents !== expected.cashCents) fail('abertura ou caixa')
  if (
    stock?.scope !== 'all_physical' ||
    stock.itemCount !== expected.stock.itemCount ||
    stock.knownCostItemCount !== expected.stock.knownCount ||
    stock.unknownCostItemCount !== expected.stock.itemCount - expected.stock.knownCount ||
    stock.declaredZeroCostItemCount !== expected.stock.declaredZeroCount ||
    stock.knownCostSubtotalCents !== expected.stock.subtotal ||
    stock.coverageStatus !== coverage
  ) fail('estoque físico')
  if (
    body.payables?.remainingCents !== expected.raw.payables ||
    body.operationalReceivables?.remainingCents !== expected.raw.receivables ||
    body.saleCharges?.remainingCents !== expected.raw.charges ||
    body.refundableReservationDeposits?.netReceivedCents !== expected.raw.deposits
  ) fail('componentes operacionais')
  if (
    body.openingBalances?.receivable?.amountCents !== '80000' ||
    body.openingBalances.receivable.remainingCents !== '80000' ||
    body.openingBalances.payable?.remainingCents !== (coverage === 'complete' ? '20000' : '0') ||
    body.openingBalances.notLinkedToSettlements !== false ||
    'd23' in body || 'netTotal' in body
  ) fail('saldos de abertura ou D-23')
}

/** Lê o cartão "Posição empresarial" como a pessoa vê. */
async function readPositionCard(cdp) {
  return cdp.eval(`(() => {
    const card = document.querySelector('section[aria-labelledby="hm-dash-position"]');
    if (!card) return null;
    const clean = (value) => (value || '').replace(/[ \\t\\r\\n]+/g, ' ').trim();
    const figure = (root) => {
      const node = root?.querySelector('[data-state]');
      return node ? { state: node.getAttribute('data-state'), text: node.textContent.replace(/[ \\t\\r\\n]+/g, ' ').trim() } : null;
    };
    const facts = {};
    for (const dt of card.querySelectorAll('dt')) facts[clean(dt.textContent)] = figure(dt.parentElement?.querySelector('dd'));
    const netLabel = Array.from(card.querySelectorAll('p')).find((p) => clean(p.textContent) === 'Posição líquida');
    return {
      facts,
      net: figure(netLabel?.parentElement),
      text: clean(card.textContent),
      incomplete: clean(card.textContent).includes('Total incompleto'),
    };
  })()`)
}

function positionMismatch(card, expected) {
  if (!card) return 'cartão "Posição empresarial" ausente'
  for (const label of POSITION_COMPONENTS) {
    const seen = card.facts[label]
    const want = expected.figures[label]
    const states = Array.isArray(want.state) ? want.state : [want.state]
    if (!seen || !states.includes(seen.state) || !seen.text.includes(want.text)) {
      return `${label}: esperava ${JSON.stringify(want)}, viu ${JSON.stringify(seen)}`
    }
  }
  return null
}

/** Espera o cartão refletir os valores do banco e confere a cobertura real, incluindo a abertura. */
async function verifyPositionCard(cdp, expected, label) {
  const deadline = Date.now() + 25_000
  let card = null
  let problem = 'sem leitura'
  while (Date.now() < deadline) {
    card = await readPositionCard(cdp)
    problem = positionMismatch(card, expected)
    if (!problem) break
    await sleep(400)
  }
  if (problem) throw new Error(`Posição empresarial (${label}): ${problem}. Cartão: ${JSON.stringify(card)}`)
  const complete = expected.stock.knownCount === expected.stock.itemCount
  if (card.incomplete === complete || card.text.includes('baixas dos saldos iniciais') ||
      !card.facts['Abertura ainda a receber']?.text.includes(brl('80000')) ||
      !card.facts['Abertura ainda a pagar']?.text.includes(brl(complete ? '20000' : '0'))) {
    throw new Error('Cobertura ou saldos de abertura incorretos em ' + label)
  }
  if (complete) {
    const net = BigInt(expected.cashCents) + BigInt(expected.stock.subtotal) + 30000n + 80000n
      - 100000n - 20000n - 2000n - 25000n
    if (card.net?.text !== brl(net)) throw new Error('Líquido divergente em ' + label + ': ' + card.net?.text)
  } else if (card.net !== null) throw new Error('Líquido indevido com custo ausente')
  return card
}

/** Na empresa com cobertura completa, cada movimento troca saldo por caixa ou vice-versa. */
async function verifyOpeningSettlements(cdp, sidebar, net, db, companyId, today) {
  const netCents = BigInt(net.replace(/[^0-9-]/g, ''))
  const panel = 'section[aria-labelledby="opening-accounts"]'
  const openFinance = async () => {
    await clickButton(cdp, 'Financeiro', sidebar)
    await waitForText(cdp, 'Vencimento desconhecido')
  }
  const checkPosition = async (cash, incoming, outgoing, expectedNet = net) => {
    await setViewport(cdp, 1280, 900, false)
    const calls = cdp.positionCalls.length
    await openDashboard(cdp, sidebar)
    await waitForPositionCalls(cdp, calls + 1, 'Após baixa da abertura')
    await waitForText(cdp, 'Abertura ainda a receber')
    const card = await readPositionCard(cdp)
    if (card.net?.text !== expectedNet || card.incomplete || card.facts.Caixa.text !== brl(cash) ||
        card.facts['Abertura ainda a receber'].text !== brl(incoming) ||
        card.facts['Abertura ainda a pagar'].text !== brl(outgoing)) {
      throw new Error('Posição incorreta após movimento de abertura: ' + JSON.stringify(card.facts))
    }
  }
  await openFinance()
  await clickButton(cdp, 'Registrar recebimento', panel)
  await setInputByLabel(cdp, 'Valor da baixa (R$)', '350,01')
  for (const width of [1280, 1024, 390, 320]) {
    await setViewport(cdp, width, 800, width < 600)
    await assertLayout(cdp, 'Baixa de abertura em ' + width, width < 600)
  }
  await clickButton(cdp, 'Confirmar recebimento', panel)
  await waitForText(cdp, 'Movimento de abertura confirmado.')
  await waitForText(cdp, 'Restante R$ 449,99')
  await checkPosition(160001, 44999, 20000)
  await openFinance()
  await clickButton(cdp, 'Registrar pagamento', panel)
  await setInputByLabel(cdp, 'Valor da baixa (R$)', '200,00')
  await clickButton(cdp, 'Confirmar pagamento', panel)
  await waitForText(cdp, 'Saldo quitado')
  await checkPosition(140001, 44999, 0)
  await openFinance()
  await clickButton(cdp, 'Estornar pagamento', panel)
  await setInputByLabel(cdp, 'Motivo do estorno', 'Pagamento lançado por engano')
  await clickButton(cdp, 'Confirmar estorno', panel)
  await waitForText(cdp, 'Motivo do estorno · Pagamento lançado por engano')
  await waitForText(cdp, 'Estorno de pagamento de abertura')
  await checkPosition(160001, 44999, 20000)
  // D-25. A posição cai pelo valor da perda, sem nova saída de caixa.
  const month = today.slice(0, 7)
  const confirmResult = async (loss) => {
    await selectDashboardSource(cdp, 'Consolidado conciliado')
    const selector = JSON.stringify(`li[data-competence="${month}"]`)
    await waitForCondition(cdp, `Boolean(document.querySelector(${selector})?.querySelector('dt'))`, 'competência da baixa')
    const facts = await cdp.eval(`Object.fromEntries(Array.from(document.querySelector(${selector}).querySelectorAll('dt'),
      dt => [dt.textContent, dt.nextElementSibling.textContent]))`)
    if (loss) {
      if (!facts['Perda de saldo de abertura']?.includes(brl(-12001)) ||
          !facts['Resultado provisório']?.includes(brl(-112001))) {
        throw new Error('Perda ou resultado após despesas divergente no Painel: ' + JSON.stringify(facts))
      }
      const csv = await downloadExport(cdp, 'Perda na abertura', 'csv')
      const raw = key => csv.rows.find(row => row.dimensionKey === month && row.metricKey === key)?.rawValue
      if (raw('reconciled_opening_loss') !== '-12001' || raw('reconciled_month_result') !== '-112001') {
        throw new Error('Perda ou resultado divergente na exportação do Painel')
      }
    } else if (facts['Perda de saldo de abertura'] || facts['Resultado provisório']?.includes(brl(-112001))) {
      throw new Error('Estorno não retirou a perda no Painel')
    }
    await selectDashboardSource(cdp, 'Operações do aplicativo')
    await waitForText(cdp, 'Resultado por mês de venda')
  }
  await openFinance()
  await clickButton(cdp, 'Não vou receber', panel)
  await setInputByLabel(cdp, 'Valor da baixa (R$)', '120,01')
  await clickButton(cdp, 'Confirmar perda', panel)
  await waitForText(cdp, 'Informe o motivo da baixa.')
  await setInputByLabel(cdp, 'Motivo da baixa', 'Cliente não localizado')
  await setViewport(cdp, 320, 800, true)
  await assertLayout(cdp, 'Perda da abertura em 320', true)
  await clickButton(cdp, 'Confirmar perda', panel)
  await waitForText(cdp, 'Restante R$ 329,98')
  await setViewport(cdp, 1280, 900, false)
  await checkPosition(160001, 32998, 20000, brl(netCents - 12001n))
  await confirmResult(true)
  await openFinance()
  await clickButton(cdp, 'Estornar perda', panel)
  await setInputByLabel(cdp, 'Motivo do estorno', 'Cliente localizado')
  await clickButton(cdp, 'Confirmar estorno', panel)
  await waitForText(cdp, 'Motivo do estorno · Cliente localizado')
  await checkPosition(160001, 44999, 20000)
  await confirmResult(false)
  const movements = await db.query(
    `select c.entry_origin from public.cash_entries c join public.opening_settlements e
       on e.company_id = c.company_id and e.id = c.opening_settlement_id
      where c.company_id = $1 order by e.recorded_at`, [companyId])
  if (movements.rows.map(row => row.entry_origin).join() !== 'opening_receipt,opening_payment,opening_payment_reversal') {
    throw new Error('Caixa da abertura não conciliado')
  }
}

/** Chamadas da RPC de posição observadas pelo navegador, já com a resposta (status e corpo) lida. */
function positionCallsSince(cdp, from) {
  return cdp.positionCalls.slice(from)
}

async function waitForPositionCalls(cdp, total, label, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (cdp.positionCalls.length >= total && cdp.positionCalls.every((call) => call.response !== undefined || call.aborted)) return
    await sleep(250)
  }
  throw new Error(`${label}: esperava ao menos ${total} chamada(s) de query_bi04_position_components, houve ${cdp.positionCalls.length}`)
}

/** Cada pedido leva só empresa e data do dia da empresa logada, e a resposta devolve o mesmo escopo e o caixa aninhado. */
function assertPositionScope(allCalls, { companyId, positionDate, supabaseUrl, label }) {
  const calls = allCalls.filter((call) => !call.aborted)
  if (calls.length === 0) throw new Error(`${label}: nenhuma chamada concluída de query_bi04_position_components`)
  for (const call of calls) {
    const keys = Object.keys(call.request).sort()
    if (
      call.method !== 'POST' ||
      call.url !== `${supabaseUrl}/rest/v1/rpc/query_bi04_position_components` ||
      keys.length !== 2 ||
      keys[0] !== 'p_company_id' ||
      keys[1] !== 'p_position_date' ||
      call.request.p_company_id !== companyId ||
      call.request.p_position_date !== positionDate
    ) {
      throw new Error(`${label}: pedido de posição fora do escopo: ${JSON.stringify({ method: call.method, url: call.url, request: call.request })}`)
    }
    const body = call.response
    if (
      call.status !== 200 ||
      body?.contractVersion !== POSITION_CONTRACT ||
      body.singleSnapshot !== true ||
      body.companyId !== companyId ||
      body.positionDate !== positionDate ||
      body.cash?.proof?.companyId !== companyId ||
      'd23' in body || 'netTotal' in body
    ) {
      throw new Error(`${label}: resposta de posição fora do escopo ou do contrato: status=${call.status} ${JSON.stringify(body)?.slice(0, 600)}`)
    }
  }
}

function assertNoNewPositionCalls(cdp, from, label) {
  const extra = positionCallsSince(cdp, from)
  if (extra.length !== 0) {
    throw new Error(`${label}: não podia chamar query_bi04_position_components, mas houve ${extra.length}: ${JSON.stringify(extra.map((c) => c.request))}`)
  }
}

/**
 * Em v4, o caixa da posição vem aninhado na fotografia: o app não repete a prova de caixa. Só a consulta filtrada
 * por registro volta ao leitor antigo (e à prova de caixa avulsa); o total dessas chamadas fica em cdp.cashProofAllowed.
 */
function assertNoCashProofRequests(cdp, label) {
  const allowed = cdp.cashProofAllowed ?? 0
  if (cdp.cashProofCalls.length !== allowed) {
    throw new Error(`${label}: o caixa já vem na fotografia, mas houve ${cdp.cashProofCalls.length - allowed} chamada(s) a mais de query_opening_cash_position`)
  }
}

/** `2026-11` → `nov/2026`, como o Painel rotula a competência. */
function competenceLabel(key) {
  const [year, month] = key.split('-').map(Number)
  return `${MONTH_ABBREVIATIONS[month - 1]}/${year}`
}

async function openDashboard(cdp, sidebar) {
  await clickButton(cdp, 'Início', sidebar, true)
  await waitForText(cdp, 'Para hoje')
  await openDashboardAnalyses(cdp)
}

async function openDashboardAnalyses(cdp) {
  await waitForCondition(cdp, "Boolean(document.querySelector('#hm-dash-analyses > summary'))", 'análises do Início disponíveis')
  await cdp.eval("document.querySelector('#hm-dash-analyses:not([open]) > summary')?.click()")
}

/** Escolhe a fonte no recorte do Painel e aplica; não faz nada quando a fonte já é a escolhida. */
async function selectDashboardSource(cdp, sourceText) {
  await openDashboardAnalyses(cdp)
  const formSelector = 'form[aria-label="Recorte e filtros do Painel"]'
  const toggleExpanded = `Array.from(document.querySelectorAll('button[aria-expanded]')).some((b) => (b.innerText || '').trim().startsWith('Recorte e filtros') && b.getAttribute('aria-expanded') === 'true')`
  if (!(await cdp.eval(toggleExpanded))) await clickButton(cdp, 'Recorte e filtros', 'main', false)
  await waitForCondition(cdp, `${toggleExpanded} && Boolean(document.querySelector(${JSON.stringify(formSelector)}))`, 'recorte e filtros do Painel aberto')
  const changed = await cdp.eval(`(() => {
    const form = document.querySelector(${JSON.stringify(formSelector)});
    const label = Array.from(form.querySelectorAll('label')).find((l) => (l.querySelector('span')?.textContent || '').trim() === 'Fonte');
    const select = label?.querySelector('select');
    if (!select) return null;
    const option = Array.from(select.options).find((o) => o.textContent.trim() === ${JSON.stringify(sourceText)});
    if (!option) return null;
    if (select.value === option.value) return false;
    Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(select, option.value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`)
  if (changed === null) throw new Error(`Fonte "${sourceText}" não encontrada no recorte do Painel`)
  if (changed) {
    await waitForCondition(
      cdp,
      `Array.from(document.querySelectorAll(${JSON.stringify(`${formSelector} button`)})).some((b) => (b.innerText || '').trim() === 'Aplicar recorte' && !b.disabled)`,
      `recorte alterado para "${sourceText}" e pronto para aplicar`,
    )
    await clickButton(cdp, 'Aplicar recorte', formSelector, true)
  }
}

async function waitForIntegritySection(cdp) {
  await waitForCondition(
    cdp,
    `Boolean(document.querySelector(${JSON.stringify(INTEGRITY_SECTION)}))`,
    'seção "Base mensal da abertura" no cartão Consolidado conciliado',
  )
}

/** Lê o diagnóstico exatamente como a pessoa vê, e as competências da leitura viva. */
async function readIntegrity(cdp) {
  const result = await cdp.eval(`(() => {
    const clean = (value) => (value || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
    const section = document.querySelector(${JSON.stringify(INTEGRITY_SECTION)});
    if (!section) return null;
    const card = document.getElementById('hm-dash-reconciled')?.closest('section');
    const unchangedContent = card?.cloneNode(true);
    unchangedContent?.querySelector(${JSON.stringify(INTEGRITY_SECTION)})?.remove();
    unchangedContent?.querySelector('#hm-dash-monthly-sales-values')?.remove();
    unchangedContent?.querySelector(${JSON.stringify(EXPENSES_SECTION)})?.remove();
    const sectionText = clean(section.textContent);
    return {
      status: section.getAttribute('data-integrity'),
      text: sectionText,
      months: Array.from(section.querySelectorAll('li'), (li) => clean(li.textContent)),
      cardRest: clean(unchangedContent?.textContent),
      historicalStatuses: Array.from(card?.querySelectorAll('ul[aria-label="Situação de cada mês no consolidado"] li') ?? [], (li) => clean(li.textContent)),
    };
  })()`)
  if (!result) throw new Error('Seção "Base mensal da abertura" ausente')
  if (result.cardRest.length < 100) throw new Error(`Cartão conciliado sem conteúdo para comparar: ${result.cardRest}`)
  if (/R\$/.test(result.text)) throw new Error(`O diagnóstico exibiu valor financeiro: ${result.text}`)
  if (result.historicalStatuses.some((status) => status.includes('Conciliado com prova'))) {
    throw new Error(`Algum mês foi liberado como conciliado: ${JSON.stringify(result.historicalStatuses)}`)
  }
  return result
}

async function verifyMonthlySalesPanel(cdp, status, month = null) {
  await waitForCondition(cdp, `document.querySelector('#hm-dash-monthly-sales-values')?.dataset.salesValues === ${JSON.stringify(status)}`,
    `Apuração mensal de vendas com estado ${status}`)
  const report = await cdp.eval(`(() => {
    const root = document.querySelector('#hm-dash-monthly-sales-values');
    const clean = (value) => (value ?? '').replace(/\\s+/g, ' ').trim();
    const row = [...root.querySelectorAll('li[data-month-status="candidate"]')]
      .find((item) => clean(item.firstElementChild?.textContent) === ${JSON.stringify(month ? competenceLabel(month) : '')});
    return {
      scope: clean(root.textContent).includes('Só vendas · antes do corte'),
      figures: Object.fromEntries([...row?.querySelectorAll('dt') ?? []]
        .map((label) => [clean(label.textContent), clean(label.nextElementSibling?.textContent)])),
      amountCount: root.querySelectorAll('dd').length,
    };
  })()`)
  if (!report.scope || (status === 'ready'
    ? report.figures['Receita líquida'] !== 'R$ 1.500,00' || report.figures['Custo reconhecido'] !== 'R$ 1.000,00' || report.figures['Lucro de vendas'] !== 'R$ 500,00'
    : report.amountCount !== 0)) {
    throw new Error(`Apuração mensal inesperada (${status}): ${JSON.stringify(report)}`)
  }
}

/** Lê o cartão de despesas exatamente como a pessoa vê: competência, cada fonte e cada par sugerido. */
async function readExpensesCard(cdp) {
  return cdp.eval(`(() => {
    const clean = (value) => (value || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
    const section = document.querySelector(${JSON.stringify(EXPENSES_SECTION)});
    if (!section) return null;
    const select = section.querySelector('select');
    const tiles = Array.from(section.querySelectorAll('h4'), (heading) => {
      const tile = heading.parentElement;
      return {
        title: clean(heading.textContent),
        summary: clean(tile.querySelector(':scope > p')?.innerText),
        items: Array.from(tile.querySelectorAll('li'), (li) => clean(li.innerText)),
      };
    });
    return {
      text: clean(section.innerText),
      month: select ? clean(select.selectedOptions[0]?.textContent) : null,
      options: select ? Array.from(select.options, (option) => clean(option.textContent)) : [],
      tiles,
      emptyCandidates: clean(section.innerText).includes('Nenhuma correspondência sugerida neste mês.'),
    };
  })()`)
}

async function waitForExpensesCard(cdp, label) {
  await waitForCondition(
    cdp,
    `Array.from(document.querySelectorAll(${JSON.stringify(`${EXPENSES_SECTION} h4`)})).some((h) => (h.textContent || '').trim() === 'Despesas das planilhas')`,
    `cartão "Conferência de despesas antes do corte" (${label})`,
  )
  const card = await readExpensesCard(cdp)
  if (!card) throw new Error(`Cartão de despesas ausente (${label})`)
  return card
}

/** Sem a RPC e sem o cartão: operacional, legado e consulta filtrada. */
async function assertNoExpensesCard(cdp, expenseCallsBefore, label) {
  if (await readExpensesCard(cdp)) throw new Error(`${label}: o cartão de despesas não podia aparecer`)
  if (cdp.expenseCalls.length !== expenseCallsBefore) {
    throw new Error(`${label}: não podia chamar query_bi04_precutoff_expenses, mas houve ${cdp.expenseCalls.length - expenseCallsBefore}`)
  }
}

/** Cada pedido leva só empresa e os dois primeiros dias de mês (do recorte do Painel), da empresa logada. */
function assertExpenseRequests(calls, allowedCompanies, label) {
  const valid = calls.every((call) => Object.keys(call).sort().join() === 'p_company_id,p_from_month,p_to_month' &&
    allowedCompanies.includes(call.p_company_id) && /^\d{4}-\d{2}-01$/.test(call.p_from_month) &&
    /^\d{4}-\d{2}-01$/.test(call.p_to_month) && call.p_from_month <= call.p_to_month)
  if (calls.length === 0 || !valid) throw new Error(`${label}: pedidos de despesas fora do escopo: ${JSON.stringify(calls)}`)
}

/** A conferência mostra cada fonte por si, os dois pares sem decisão e nenhuma soma ou dedução. */
function verifyExpensesCardWithRent(card, seededMonth, label) {
  const dayLabel = (day) => `${day}/${seededMonth.slice(5)}/${seededMonth.slice(0, 4)}`
  const [legacy, operational, candidates] = card.tiles
  const pairs = candidates?.items ?? []
  const pairText = (day) => `Aplicativo: Aluguel · ${dayLabel(day)}`
  const problems = []
  if (card.month !== competenceLabel(seededMonth) || !card.options.includes(competenceLabel(seededMonth))) problems.push('competência')
  if (card.tiles.length !== 3) problems.push('quantidade de blocos')
  if (legacy?.title !== 'Despesas das planilhas' || legacy.summary !== '1 despesa · R$ 1.200,00' ||
    legacy.items.length !== 1 || legacy.items[0] !== 'Aluguel R$ 1.200,00 Somente o mês informado') problems.push('fonte legada')
  if (operational?.title !== 'Despesas do aplicativo' || operational.summary !== '2 despesas · R$ 2.400,00' ||
    operational.items.length !== 2 ||
    operational.items[0] !== `Aluguel R$ 1.200,00 ${dayLabel('05')} · Registrada depois da abertura` ||
    operational.items[1] !== `Aluguel R$ 1.200,00 ${dayLabel('20')} · Depósito sintético · Registrada depois da abertura`) problems.push('fonte operacional')
  if (candidates?.title !== 'Possíveis correspondências' || candidates.items.length !== 2) problems.push('pares sugeridos')
  // A ordem dos pares segue o identificador da obrigação: cada dia aparece uma vez.
  for (const day of ['05', '20']) {
    const matching = pairs.filter((pair) => pair.includes(pairText(day)))
    const [pair] = matching
    if (matching.length !== 1 || !pair.includes('Planilha: Aluguel · Somente o mês informado') || !pair.includes(pairText(day)) ||
      !pair.includes('Mesmo valor · Mesmo rótulo · Pendente de conferência')) problems.push(`par ${day}`)
  }
  if (card.emptyCandidates) problems.push('sem pares')
  if (card.text.includes('3.600,00') || /dedu[zç]|duplic|reconcili/i.test(card.text)) problems.push('soma, dedução ou decisão')
  if (problems.length > 0) throw new Error(`Cartão de despesas inesperado (${label}; ${problems.join(', ')}): ${JSON.stringify(card)}`)
}

/** Lê o que a pessoa vê na apuração mensal do mês, para comparar com o arquivo. */
async function readMonthlySalesFigures(cdp, month) {
  return cdp.eval(`(() => {
    const clean = (value) => (value ?? '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
    const root = document.querySelector('#hm-dash-monthly-sales-values');
    const row = [...root.querySelectorAll('li[data-month-status="candidate"]')]
      .find((item) => clean(item.firstElementChild?.textContent) === ${JSON.stringify(competenceLabel(month))});
    return Object.fromEntries([...row?.querySelectorAll('dt') ?? []]
      .map((label) => [clean(label.textContent), clean(label.nextElementSibling?.textContent)]));
  })()`)
}

/** Clica em Exportar CSV/JSON, espera a Blob interceptada e confere que a exportação não consultou o servidor. */
async function downloadExport(cdp, label, kind) {
  const before = (await cdp.eval('window.__hmDownloads.length')) ?? 0
  const requestsBefore = cdp.apiRequests.length
  await clickButton(cdp, kind === 'csv' ? 'Exportar CSV' : 'Exportar JSON', 'main', true)
  await waitForCondition(cdp, `window.__hmDownloads.length === ${before + 1}`, `arquivo ${kind.toUpperCase()} (${label})`)
  await settle(800)
  if (cdp.apiRequests.length !== requestsBefore) {
    throw new Error(`${label}: exportar ${kind.toUpperCase()} não podia consultar o servidor: ${JSON.stringify(cdp.apiRequests.slice(requestsBefore))}`)
  }
  const file = await cdp.eval(`window.__hmDownloads[${before}]`)
  const expectedType = kind === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8'
  if (file.type !== expectedType || !/^painel-reconciled-posicao-\d{4}-\d{2}-\d{2}\.(csv|json)$/.test(file.filename) ||
    !file.filename.endsWith(`.${kind}`) || file.bom !== (kind === 'csv')) {
    throw new Error(`${label}: arquivo ${kind.toUpperCase()} fora do formato: ${JSON.stringify({ ...file, text: undefined })}`)
  }
  return kind === 'csv' ? { ...parseExportCsv(file.text.replace(/^\uFEFF/, '')), file } : { ...parseExportJson(file.text), file }
}

/** Exporta CSV e JSON e exige a mesma apuração mensal nos dois, da empresa e da fonte conciliada logada. */
async function exportMonthlySales(cdp, label, companyId) {
  const csv = await downloadExport(cdp, label, 'csv')
  const json = await downloadExport(cdp, label, 'json')
  if (csv.meta.company_id !== companyId || !csv.meta.source.startsWith('reconciled') ||
    json.meta.companyId !== companyId || json.meta.source !== 'reconciled') {
    throw new Error(`${label}: metadados do arquivo fora da empresa ou da fonte: ${JSON.stringify({ csv: csv.meta, json: json.meta })}`)
  }
  const salesRows = (parsed) => parsed.rows.filter((row) => row.metricKey.startsWith(SALES_METRIC_PREFIX))
  if (JSON.stringify(salesRows(csv)) !== JSON.stringify(salesRows(json))) {
    throw new Error(`${label}: CSV e JSON divergem na apuração mensal: csv=${JSON.stringify(salesRows(csv))} json=${JSON.stringify(salesRows(json))}`)
  }
  return { rows: salesRows(json), files: [csv.file.filename, json.file.filename] }
}

async function settle(ms = 600) {
  await sleep(ms)
}

/** Quantas consultas da prova mensal o navegador já enviou, e para quais empresas (na ordem). */
function assertEvidenceRequests(cdp, expectedCount, label, expectedCompanies = null) {
  const seen = cdp.evidenceRequests
  if (seen.length !== expectedCount) {
    throw new Error(`${label}: esperava ${expectedCount} consulta(s) da prova mensal, houve ${seen.length}`)
  }
  if (expectedCompanies && !expectedCompanies.every((id, index) => seen[index]?.p_company_id === id)) {
    throw new Error(`${label}: consulta da prova mensal com empresa inesperada: ${JSON.stringify(seen)}`)
  }
}

/** Base alterada: competência e razão à vista, e apenas o mês alterado reflete a venda retroativa. */
function verifyChangedDiagnostic(changed, unchanged, monthly, label) {
  const seededLabel = competenceLabel(monthly.windowFromMonth)
  const changedMonth = changed.months.find((line) => line.startsWith(seededLabel))
  if (
    changed.status !== 'proof_changed' ||
    !changed.text.includes('O conteúdo da base mensal mudou depois da confirmação.') ||
    !changed.text.includes(`Meses afetados: ${seededLabel}`) ||
    !changed.text.includes('Nenhum mês é liberado por esta verificação.') ||
    !changedMonth ||
    !changedMonth.includes('histórico legado mudou')
  ) {
    throw new Error(`Diagnóstico de base alterada inesperado (${label}): ${JSON.stringify(changed)}`)
  }
  const unaffected = (report) => report.historicalStatuses.filter((line) => !line.startsWith(seededLabel))
  const updated = changed.historicalStatuses.find((line) => line.startsWith(seededLabel))
  if (!updated?.includes('R$ 3.000,00') || unchanged.historicalStatuses.includes(updated)) {
    throw new Error('Venda retroativa ausente na leitura viva de ' + seededLabel + ' (' + label + ')')
  }
  if (JSON.stringify(unaffected(changed)) !== JSON.stringify(unaffected(unchanged))) {
    throw new Error('A venda retroativa alterou outra competência (' + label + ')')
  }
}

async function verifyDashboardCash(cdp, sidebar, openingCash) {
  await openDashboard(cdp, sidebar)
  await waitForCondition(cdp, `(() => {
    const situation = document.querySelector('section[aria-labelledby="hm-dash-situation"]');
    const tile = Array.from(situation?.querySelectorAll('dt') ?? []).find((dt) => dt.textContent === 'Saldo de caixa');
    const value = tile?.parentElement?.querySelector('[data-state="value"]');
    return Boolean(value && value.textContent.includes(${JSON.stringify(openingCash)}));
  })()`, 'saldo integral da abertura disponível no Painel')
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const databaseUrl = requireEnv('DATABASE_URL')
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const chromeBin = findChromeBinary()

  const workDir = await mkdtemp(join(tmpdir(), 'hm-mig03-confirm-e2e-'))
  const chromeProfileDir = join(workDir, 'chrome-profile')
  const pgClient = new Client({ connectionString: databaseUrl })
  let viteProc = null
  let chromeProc = null
  let ws = null

  try {
    await pgClient.connect()
    const todayIso = (
      await pgClient.query(`select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as d`)
    ).rows[0].d
    // E2E_REFERENCE_DATE (opcional, AAAA-MM-DD, anterior a hoje) permite provar também o corte no último dia do mês.
    const referenceOverride = process.env.E2E_REFERENCE_DATE?.trim()
    if (referenceOverride && (!/^\d{4}-\d{2}-\d{2}$/.test(referenceOverride) || referenceOverride >= todayIso)) {
      throw new Error('E2E_REFERENCE_DATE deve ser AAAA-MM-DD e anterior a hoje')
    }
    const referenceDateIso = referenceOverride || isoDaysAgo(todayIso, 10)
    const entryDateIso = isoDaysAgo(referenceDateIso, 15)
    const fixture = await createSyntheticStockFixture(workDir, entryDateIso)

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`
    const password = `SenhaMig03ConfirmE2E!${suffix}`
    const emailA = `mig03-conf-a-${suffix}@exemplo.invalid`
    const emailB = `mig03-conf-b-${suffix}@exemplo.invalid`
    const nameA = `MIG-03 Confirm A ${suffix}`
    const nameB = `MIG-03 Confirm B ${suffix}`

    const provA = await provisionOwner({ supabaseUrl, serviceRoleKey, email: emailA, password, companyName: nameA, timezone: 'America/Sao_Paulo' })
    const provB = await provisionOwner({ supabaseUrl, serviceRoleKey, email: emailB, password, companyName: nameB, timezone: 'America/Sao_Paulo' })
    const companyAId = provA.company.id
    const companyBId = provB.company.id

    // Base mensal (BI-04): só a Empresa A recebe histórico legado de um mês completo anterior ao corte.
    // A Empresa B segue sem histórico (cenário vazio preservado).
    const monthly = expectedMonthlyWindow(referenceDateIso)
    const batchA = await createLegacyBatch(pgClient, companyAId, provA.userId)
    await seedLegacyMonthRow(pgClient, {
      companyId: companyAId,
      ownerId: provA.userId,
      batch: batchA,
      year: monthly.seeded.year,
      month: monthly.seeded.month,
      rowNumber: 1,
      label: 'Venda legada sintetica E2E mensal A',
    })
    const tokenA = await signIn(supabaseUrl, publishableKey, emailA, password)
    const tokenB = await signIn(supabaseUrl, publishableKey, emailB, password)

    viteProc = spawn(process.execPath, [VITE_BIN, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'], {
      cwd: REPO_DIR,
      env: { ...process.env, VITE_SUPABASE_URL: supabaseUrl, VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await waitForUrl(`http://127.0.0.1:${APP_PORT}/`)

    chromeProc = spawn(
      chromeBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${chromeProfileDir}`,
        '--window-size=1280,900',
        `http://127.0.0.1:${APP_PORT}/`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const targets = await (await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/list`, 60_000)).json()
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    if (!pageTarget) throw new Error('Alvo CDP page não encontrado')

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true })
      ws.addEventListener('error', rej, { once: true })
    })
    const cdp = new CdpClient(ws)
    for (const domain of ['Page', 'Runtime', 'DOM', 'Log', 'Network']) await cdp.send(`${domain}.enable`)

    // Registra os pedidos de revisão/confirmação (flag de opt-in) e a base mensal devolvida na revisão.
    cdp.rpcRequests = []
    cdp.evidenceRequests = []
    cdp.reviewProofs = []
    // Fotografia da posição (query_bi04_position_components) e prova de caixa avulsa (query_opening_cash_position):
    // pedido, status e resposta de cada chamada que o navegador faz.
    cdp.positionCalls = []
    cdp.cashProofCalls = []
    cdp.expenseCalls = []
    cdp.apiRequests = []
    const positionCallsById = new Map()
    cdp.on('Network.requestWillBeSent', async (params) => {
      try {
        const url = params.request?.url ?? ''
        const isPosition = POSITION_RPC_PATTERN.test(url)
        const isCashProof = CASH_PROOF_RPC_PATTERN.test(url)
        if ((!isPosition && !isCashProof) || params.request.method !== 'POST') return
        let body = params.request.postData
        if (!body && params.request.hasPostData) body = (await cdp.send('Network.getRequestPostData', { requestId: params.requestId })).postData
        const request = JSON.parse(body ?? '{}')
        if (isCashProof) {
          cdp.cashProofCalls.push(request)
          return
        }
        const call = { requestId: params.requestId, method: params.request.method, url, request, status: null, response: undefined, aborted: false }
        cdp.positionCalls.push(call)
        positionCallsById.set(params.requestId, call)
      } catch (error) {
        cdp.errors.push(`Falha ao registrar a consulta da posição: ${error instanceof Error ? error.message : error}`)
      }
    })
    cdp.on('Network.responseReceived', (params) => {
      const call = positionCallsById.get(params.requestId)
      if (call) call.status = params.response?.status ?? null
    })
    cdp.on('Network.loadingFailed', (params) => {
      const call = positionCallsById.get(params.requestId)
      if (call && call.response === undefined) call.aborted = true
    })
    cdp.on('Network.loadingFinished', async (params) => {
      const call = positionCallsById.get(params.requestId)
      if (!call) return
      try {
        const { body, base64Encoded } = await cdp.send('Network.getResponseBody', { requestId: params.requestId })
        call.response = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
      } catch (error) {
        call.response = null
        cdp.errors.push(`Falha ao ler a resposta da posição: ${error instanceof Error ? error.message : error}`)
      }
    })
    cdp.on('Network.requestWillBeSent', async (params) => {
      try {
        if (!EVIDENCE_RPC_PATTERN.test(params.request?.url ?? '') || params.request.method !== 'POST') return
        let body = params.request.postData
        if (!body && params.request.hasPostData) body = (await cdp.send('Network.getRequestPostData', { requestId: params.requestId })).postData
        cdp.evidenceRequests.push(JSON.parse(body ?? '{}'))
      } catch (error) {
        cdp.errors.push(`Falha ao registrar a consulta da prova mensal: ${error instanceof Error ? error.message : error}`)
      }
    })
    cdp.on('Network.requestWillBeSent', async (params) => {
      try {
        if (!EXPENSES_RPC_PATTERN.test(params.request?.url ?? '') || params.request.method !== 'POST') return
        let body = params.request.postData
        if (!body && params.request.hasPostData) body = (await cdp.send('Network.getRequestPostData', { requestId: params.requestId })).postData
        cdp.expenseCalls.push(JSON.parse(body ?? '{}'))
      } catch (error) {
        cdp.errors.push(`Falha ao registrar a consulta das despesas: ${error instanceof Error ? error.message : error}`)
      }
    })
    cdp.on('Network.requestWillBeSent', (params) => {
      const url = params.request?.url ?? ''
      if (url.startsWith(supabaseUrl)) cdp.apiRequests.push(`${params.request.method} ${url.slice(supabaseUrl.length).split('?')[0]}`)
    })
    // Intercepta localmente a Blob dos downloads (e vale também depois de F5): nada é gravado em disco.
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: DOWNLOAD_HOOK })
    await cdp.eval(DOWNLOAD_HOOK)
    const reviewRequestIds = new Set()
    cdp.on('Network.requestWillBeSent', async (params) => {
      try {
        const match = /\/rest\/v1\/rpc\/(review_migration_opening|confirm_migration_opening)(?:\?|$)/.exec(params.request?.url ?? '')
        if (!match || params.request.method !== 'POST') return
        let body = params.request.postData
        if (!body && params.request.hasPostData) body = (await cdp.send('Network.getRequestPostData', { requestId: params.requestId })).postData
        cdp.rpcRequests.push({ rpc: match[1], body: body ?? '{}' })
        if (match[1] === 'review_migration_opening') reviewRequestIds.add(params.requestId)
      } catch (error) {
        cdp.errors.push(`Falha ao registrar pedido RPC: ${error instanceof Error ? error.message : error}`)
      }
    })
    cdp.on('Network.loadingFinished', async (params) => {
      if (!reviewRequestIds.has(params.requestId)) return
      try {
        const { body, base64Encoded } = await cdp.send('Network.getResponseBody', { requestId: params.requestId })
        const text = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body
        cdp.reviewProofs.push(findKey(JSON.parse(text), 'monthlyHistoryProof') ?? null)
      } catch (error) {
        cdp.errors.push(`Falha ao ler a resposta da revisão: ${error instanceof Error ? error.message : error}`)
      }
    })
    await setViewport(cdp, 1280, 900, false)

    // === 1. Empresa A: ciência + envio por teclado + resposta perdida após commit + F5 + recuperação ===
    await login(cdp, emailA, password, nameA)
    await fillOpeningFormAndReview(cdp, fixture.csvPath, referenceDateIso, 'Conferência E2E Confirm A', '2.500,00', monthly)
    const reviewProofA = await waitForReviewProof(cdp, 1)
    const uiMonthlyA = await readMonthlyRegion(cdp)
    if (
      uiMonthlyA.facts['Primeiro mês de referência'] !== monthly.windowLabel ||
      uiMonthlyA.facts['Meses na base'] !== String(monthly.monthCount) ||
      !uiMonthlyA.text.includes('Nenhum valor financeiro é mostrado aqui')
    ) {
      throw new Error(`Base mensal exibida na Empresa A inesperada: ${JSON.stringify(uiMonthlyA)}`)
    }
    if (!/^[0-9a-f]{64}$/.test(reviewProofA?.sourceMonthsDigest ?? '')) {
      throw new Error(`Revisão da Empresa A sem digest hexadecimal: ${JSON.stringify(reviewProofA)}`)
    }

    // Marca a ciência explícita por teclado (foco + Espaço).
    const ackFocused = await cdp.eval(`(() => {
      const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.closest('label')?.innerText || '').includes('Entendo o efeito e quero confirmar esta abertura') ||
        (document.querySelector('label[for="' + el.id + '"]')?.innerText || '').includes('Entendo o efeito e quero confirmar esta abertura'),
      );
      if (!box) return false;
      box.scrollIntoView({ block: 'center' });
      box.focus();
      return document.activeElement === box;
    })()`)
    if (!ackFocused) throw new Error('Checkbox de ciência explícita não encontrado para foco por teclado')
    await pressKey(cdp, ' ', 'Space', 32, ' ')

    await waitForCondition(
      cdp,
      `Boolean(Array.from(document.querySelectorAll('button')).find((b) => (b.innerText || '').trim() === 'Confirmar abertura' && !b.disabled))`,
      'botão Confirmar abertura habilitado após Espaço na ciência',
    )

    // Intercepta a RESPOSTA de confirm_migration_opening (após gravação no Postgres) para simular queda de rede.
    let droppedOnce = false
    cdp.allowSimulatedNetworkErrors = true
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: `*${CONFIRM_RPC_PATTERN}*`, requestStage: 'Response' }],
    })
    const offFetch = cdp.on('Fetch.requestPaused', async (params) => {
      if (!droppedOnce && params.request?.method === 'POST' && params.responseStatusCode === 200) {
        droppedOnce = true
        await cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'ConnectionReset' })
        return
      }
      await cdp.send('Fetch.continueResponse', { requestId: params.requestId })
    })

    // Dispara confirmação por teclado (foco no botão + Enter).
    const btnFocused = await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.innerText || '').trim() === 'Confirmar abertura');
      if (!btn || btn.disabled) return false;
      btn.scrollIntoView({ block: 'center' });
      btn.focus();
      return document.activeElement === btn;
    })()`)
    if (!btnFocused) throw new Error('Botão Confirmar abertura não focado')
    await pressKey(cdp, 'Enter', 'Enter', 13, '\r')

    await waitForText(cdp, 'Confirmação da abertura pendente')
    await waitForText(cdp, 'A resposta do servidor não chegou')
    offFetch()
    await cdp.send('Fetch.disable')
    cdp.allowSimulatedNetworkErrors = false

    // Confere marcador estritamente opaco em sessionStorage (sem payload).
    const markerStorage = await cdp.eval(`(() => {
      const entries = [];
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith('hm.mig03.pending-opening.v1:')) entries.push([k, sessionStorage.getItem(k)]);
      }
      return entries;
    })()`)
    if (markerStorage.length !== 1) {
      throw new Error(`Esperava 1 marcador opaco em sessionStorage, encontrou ${JSON.stringify(markerStorage)}`)
    }
    const rawMarker = markerStorage[0][1]
    if (/RTX 4070|250000|Conferência E2E|estoque-confirm-mig03/i.test(rawMarker)) {
      throw new Error(`Marcador vazou payload em sessionStorage: ${rawMarker}`)
    }

    // F5 (Page.reload): volta automaticamente para Importação com Conteúdo indisponível (sem reenvio).
    const loadedPromise = new Promise((res) => {
      const off = cdp.on('Page.loadEventFired', () => {
        off()
        res()
      })
    })
    await cdp.send('Page.reload', { ignoreCache: false })
    await loadedPromise

    await waitForText(cdp, 'Confirmação da abertura pendente')
    await waitForText(cdp, 'Conteúdo indisponível')
    const hasResendAfterF5 = await cdp.eval(
      `Array.from(document.querySelectorAll('button')).some((b) => (b.innerText || '').includes('Reenviar a mesma abertura'))`,
    )
    if (hasResendAfterF5) throw new Error('Após F5 não pode haver botão de reenvio da abertura')

    // Verificar no servidor com a mesma chave recupera o recibo sem duplicação e limpa o marcador.
    await clickButton(cdp, 'Verificar abertura no servidor', 'main', true)
    await waitForText(cdp, 'Recibo da abertura confirmada')
    await waitForText(cdp, 'recibo foi recuperado sem duplicação')

    const markersAfterRecover = await cdp.eval(`(() => {
      let count = 0;
      for (let i = 0; i < sessionStorage.length; i += 1) {
        if ((sessionStorage.key(i) || '').startsWith('hm.mig03.pending-opening.v1:')) count += 1;
      }
      return count;
    })()`)
    if (markersAfterRecover !== 0) throw new Error(`Marcador não foi limpo após recuperação: ${markersAfterRecover}`)

    // Layout 1280px e 320px sobre o recibo recuperado.
    const desktop1280Receipt = await assertLayout(cdp, 'Recibo abertura (1280px)', false)
    await setViewport(cdp, 320, 680, true)
    const mobile320Receipt = await assertLayout(cdp, 'Recibo abertura (320px)', true)
    await setViewport(cdp, 1280, 900, false)

    // Prova no Postgres: 1 abertura, 2 itens criados, reservado em revisão (total 3 opening_stock_units), 3 saldos, zero efeitos colaterais.
    const countsA = await queryCompanyCounts(pgClient, companyAId)
    if (
      countsA.company_openings !== 1 ||
      countsA.opening_stock_units !== 3 ||
      countsA.opening_balances !== 3 ||
      countsA.opening_cash_coverage_evidence !== 1 ||
      countsA.opening_monthly_history_evidence !== 1 ||
      countsA.inventory_items !== 2 ||
      countsA.inventory_item_events !== 2 ||
      countsA.cash_entries !== 0 ||
      countsA.financial_obligations !== 0 ||
      countsA.sales !== 0 ||
      countsA.reservations !== 0 ||
      countsA.acquisitions !== 0
    ) {
      throw new Error(`Contagens inesperadas no Postgres para Empresa A: ${JSON.stringify(countsA)}`)
    }
    await verifyOpeningCashEvidence(cdp, pgClient, companyAId, referenceDateIso, '250000')

    // Base mensal da Empresa A após a recuperação por F5: exatamente uma prova, coerente com o exibido.
    assertOptInRequests(cdp, 'review_migration_opening', 'Empresa A')
    assertOptInRequests(cdp, 'confirm_migration_opening', 'Empresa A')
    const evidenceA = await verifyMonthlyEvidence(pgClient, {
      companyId: companyAId,
      label: 'Empresa A após F5',
      ui: uiMonthlyA,
      reviewProof: reviewProofA,
      expected: monthly,
      referenceDateIso,
    })
    const unchangedA = await callEvidenceRpc(supabaseUrl, publishableKey, tokenA, companyAId)
    const monthValuesA = await callMonthlySalesRpc(supabaseUrl, publishableKey, tokenA, companyAId, monthly.windowFromMonth)
    const [values] = monthValuesA.body?.months ?? []
    if (!monthValuesA.ok || monthValuesA.body?.status !== 'ready' || monthValuesA.body.companyId !== companyAId ||
      monthValuesA.body.months?.length !== 1 || values?.competenceKey !== monthly.windowFromMonth ||
      values.status !== 'candidate' || values.netRevenueCents !== '150000' ||
      values.recognizedCostCents !== '100000' || values.salesProfitCents !== '50000') {
      throw new Error(`Apuração inesperada para a Empresa A: ${JSON.stringify(monthValuesA)}`)
    }
    const forbiddenMonthly = await callMonthlySalesRpc(supabaseUrl, publishableKey, tokenB, companyAId, monthly.windowFromMonth)
    if (forbiddenMonthly.ok || forbiddenMonthly.body?.code !== '42501') {
      throw new Error(`Empresa B conseguiu consultar a apuração da Empresa A: ${JSON.stringify(forbiddenMonthly)}`)
    }
    if (
      !unchangedA.ok ||
      unchangedA.body?.status !== 'unchanged' ||
      unchangedA.body?.companyId !== companyAId ||
      unchangedA.body?.openingId !== evidenceA.opening_id ||
      unchangedA.body?.singleSnapshotGuaranteed !== true ||
      unchangedA.body?.attestedSource?.sourceMonthsDigest !== evidenceA.source_months_digest ||
      unchangedA.body?.liveSource?.sourceMonthsDigest !== evidenceA.source_months_digest
    ) {
      throw new Error(`RPC de evidência da Empresa A deveria estar unchanged: ${JSON.stringify(unchangedA)}`)
    }
    // Terceiros não leem a prova: outra empresa e anônimo são recusados.
    const crossRead = await callEvidenceRpc(supabaseUrl, publishableKey, tokenB, companyAId)
    const anonRead = await callEvidenceRpc(supabaseUrl, publishableKey, null, companyAId)
    if (crossRead.ok || anonRead.ok) {
      throw new Error(`Leitura indevida da prova: dono de B=${crossRead.status}, anônimo=${anonRead.status}`)
    }

    // === 1b. Despesas antes do corte, Empresa A: gravadas depois da abertura, sem caixa e fora das provas acima ===
    const seededExpenses = await seedPrecutoffExpenses(pgClient, {
      companyId: companyAId,
      ownerId: provA.userId,
      batch: batchA,
      month: monthly.windowFromMonth,
    })
    const expenseTablesA = await expenseTableCounts(pgClient, companyAId)
    if (expenseTablesA.legacy_period_expenses !== 1 || expenseTablesA.financial_obligations !== 2 ||
      expenseTablesA.financial_settlements !== 0 || expenseTablesA.cash_entries !== 0) {
      throw new Error(`Semente de despesas inesperada na Empresa A: ${JSON.stringify(expenseTablesA)}`)
    }
    const afterExpensesA = await callEvidenceRpc(supabaseUrl, publishableKey, tokenA, companyAId)
    if (afterExpensesA.body?.status !== 'unchanged' ||
      afterExpensesA.body?.liveSource?.sourceMonthsDigest !== evidenceA.source_months_digest) {
      throw new Error(`Despesas não podem mexer na prova mensal da Empresa A: ${JSON.stringify(afterExpensesA)}`)
    }
    const expensesRest = await callPrecutoffExpensesRpc(supabaseUrl, publishableKey, tokenA, companyAId, monthly.windowFromMonth)
    const restMonth = expensesRest.body?.months?.[0]
    const restCandidates = restMonth?.candidates?.items ?? []
    if (
      !expensesRest.ok || expensesRest.body.status !== 'ready' || expensesRest.body.companyId !== companyAId ||
      expensesRest.body.truncated !== false || expensesRest.body.deduction?.allowed !== false ||
      expensesRest.body.evidence?.kind !== 'live_read_not_sealed' || expensesRest.body.evidence.promotesCoverage !== false ||
      expensesRest.body.months.length !== 1 || restMonth.competenceKey !== monthly.windowFromMonth ||
      Object.keys(restMonth).sort().join() !== 'candidates,competenceKey,legacy,operational' ||
      restMonth.legacy.count !== 1 || restMonth.legacy.subtotalCents !== String(EXPENSE_AMOUNT_CENTS) ||
      restMonth.legacy.records[0]?.id !== seededExpenses.legacyId ||
      restMonth.operational.count !== 2 || restMonth.operational.subtotalCents !== String(2 * EXPENSE_AMOUNT_CENTS) ||
      JSON.stringify(restMonth.operational.records.map((record) => record.id).sort()) !== JSON.stringify([...seededExpenses.obligations].sort()) ||
      restMonth.candidates.totalCount !== 2 || restCandidates.length !== 2 ||
      !restCandidates.every((item) => item.decision === 'undecided' && item.legacyExpenseId === seededExpenses.legacyId &&
        seededExpenses.obligations.includes(item.obligationId) &&
        JSON.stringify(item.reasons) === JSON.stringify(['same_amount', 'same_normalized_label']))
    ) {
      throw new Error(`RPC de despesas da Empresa A inesperada: ${JSON.stringify(expensesRest)}`)
    }
    const crossExpenses = await callPrecutoffExpensesRpc(supabaseUrl, publishableKey, tokenB, companyAId, monthly.windowFromMonth)
    const anonExpenses = await callPrecutoffExpensesRpc(supabaseUrl, publishableKey, null, companyAId, monthly.windowFromMonth)
    if (crossExpenses.ok || crossExpenses.body?.code !== '42501' || Object.hasOwn(crossExpenses.body ?? {}, 'months') || anonExpenses.ok ||
      Object.hasOwn(anonExpenses.body ?? {}, 'months')) {
      throw new Error(`Despesas lidas por terceiros: dono de B=${crossExpenses.status}, anônimo=${anonExpenses.status}`)
    }

    // === 2. Logout e confirmação direta feliz na Empresa B ===
    const sidebar = 'aside[aria-label="Navegação lateral do aplicativo"]'
    await verifyDashboardCash(cdp, sidebar, '2.500,00')

    // Painel real, Empresa A: operacional e legado não consultam a prova; o conciliado confere a base gravada.
    await settle()
    assertEvidenceRequests(cdp, 0, 'Painel operacional (padrão) da Empresa A')
    // Posição do dia (BI-04), Empresa A: uma fotografia única, escopo do pedido e valores do cartão.
    const expectedA = await expectedPosition(pgClient, companyAId, todayIso)
    if (expectedA.stock.itemCount !== 2 || expectedA.stock.knownCount !== 1 || expectedA.stock.declaredZeroCount !== 0) {
      throw new Error(`Estoque físico sintético da Empresa A inesperado: ${JSON.stringify(expectedA.stock)}`)
    }
    await waitForPositionCalls(cdp, 1, 'Painel operacional da Empresa A')
    const positionCardA = await verifyPositionCard(cdp, expectedA, 'Empresa A, operacional')
    if (positionCardA.facts['Estoque a custo'].state !== 'partial' || !positionCardA.facts['Estoque a custo'].text.includes('parcial')) {
      throw new Error(`Custo ausente na Empresa A deve aparecer parcial, não zero: ${JSON.stringify(positionCardA.facts['Estoque a custo'])}`)
    }
    assertPositionScope(cdp.positionCalls, { companyId: companyAId, positionDate: todayIso, supabaseUrl, label: 'Painel operacional da Empresa A' })
    assertNoCashProofRequests(cdp, 'Painel operacional da Empresa A (v4)')
    await assertNoExpensesCard(cdp, 0, 'Painel operacional da Empresa A')
    const positionCallsAfterOperationalA = cdp.positionCalls.length
    await selectDashboardSource(cdp, 'Histórico legado')
    await waitForText(cdp, 'Histórico legado não gera movimentações de caixa')
    await settle()
    assertEvidenceRequests(cdp, 0, 'Painel legado da Empresa A')
    assertNoNewPositionCalls(cdp, positionCallsAfterOperationalA, 'Painel legado da Empresa A')
    assertNoCashProofRequests(cdp, 'Painel legado da Empresa A')
    await assertNoExpensesCard(cdp, 0, 'Painel legado da Empresa A')
    await selectDashboardSource(cdp, 'Consolidado conciliado')
    await waitForIntegritySection(cdp)
    assertEvidenceRequests(cdp, 1, 'Painel conciliado da Empresa A', [companyAId])
    // O conciliado também lê a posição do dia: nova fotografia, mesmo escopo e os mesmos valores.
    await waitForPositionCalls(cdp, positionCallsAfterOperationalA + 1, 'Painel conciliado da Empresa A')
    assertPositionScope(positionCallsSince(cdp, positionCallsAfterOperationalA), {
      companyId: companyAId,
      positionDate: todayIso,
      supabaseUrl,
      label: 'Painel conciliado da Empresa A',
    })
    await verifyPositionCard(cdp, expectedA, 'Empresa A, conciliado')
    assertNoCashProofRequests(cdp, 'Painel conciliado da Empresa A (v4)')
    const dashUnchangedA = await readIntegrity(cdp)
    await verifyMonthlySalesPanel(cdp, 'ready', monthly.windowFromMonth)
    const monthsWord = monthly.monthCount === 1 ? 'mês' : 'meses'
    if (
      dashUnchangedA.status !== 'proof_unchanged' ||
      !dashUnchangedA.text.includes('A base gravada na confirmação confere com a leitura atual.') ||
      !dashUnchangedA.text.includes(`${monthly.monthCount} ${monthsWord} a partir de ${competenceLabel(monthly.windowFromMonth)}`) ||
      !dashUnchangedA.text.includes('não concilia nenhum mês')
    ) {
      throw new Error(`Diagnóstico inesperado antes da inclusão retroativa: ${JSON.stringify(dashUnchangedA)}`)
    }
    // Conferência de despesas (Empresa A): subtotais separados, dois pares pendentes, nenhuma soma ou dedução.
    const expensesCardA = await waitForExpensesCard(cdp, 'Empresa A, conciliado')
    verifyExpensesCardWithRent(expensesCardA, monthly.windowFromMonth, 'Empresa A, conciliado')
    const expenseCallsA = cdp.expenseCalls.length
    assertExpenseRequests(cdp.expenseCalls, [companyAId], 'Painel conciliado da Empresa A')
    // Exportação (Empresa A, apuração disponível): os mesmos centavos exatos da tela e da API, escopo só vendas antes do corte.
    const shownSales = await readMonthlySalesFigures(cdp, monthly.windowFromMonth)
    const exportedReady = await exportMonthlySales(cdp, 'Empresa A, apuração disponível', companyAId)
    const monthRows = exportedReady.rows.filter((row) => row.dimensionKey === monthly.windowFromMonth)
    const byMetric = Object.fromEntries(monthRows.map((row) => [row.metricKey.slice(SALES_METRIC_PREFIX.length), row]))
    const moneyRows = exportedReady.rows.filter((row) => row.valueKind === 'money_cents')
    const windowRow = exportedReady.rows.find((row) => row.metricKey === `${SALES_METRIC_PREFIX}window_status`)
    const scopeRow = exportedReady.rows.find((row) => row.metricKey === `${SALES_METRIC_PREFIX}scope`)
    const exactFromApi = { net_revenue: values.netRevenueCents, recognized_cost: values.recognizedCostCents, profit: values.salesProfitCents }
    const shownByMetric = { net_revenue: 'Receita líquida', recognized_cost: 'Custo reconhecido', profit: 'Lucro de vendas' }
    if (
      windowRow?.rawValue !== 'ready' || windowRow.valueState !== 'available' ||
      scopeRow?.rawValue !== 'pre_cutoff_sales_only' || scopeRow.valueState !== 'available' ||
      !scopeRow.formattedValue.startsWith('Cada mês é apurado sozinho, só com vendas em meses inteiros anteriores ao corte.') ||
      !scopeRow.formattedValue.includes('Não inclui despesas, patrimônio nem caixa') ||
      byMetric.month_status?.rawValue !== 'candidate' ||
      moneyRows.length !== 3 || moneyRows.some((row) => row.dimensionKey !== monthly.windowFromMonth || row.valueState !== 'available' || row.source !== 'reconciled') ||
      Object.entries(exactFromApi).some(([metric, cents]) => byMetric[metric]?.rawValue !== cents || byMetric[metric].formattedValue !== shownSales[shownByMetric[metric]])
    ) {
      throw new Error(`Apuração exportada difere da tela e da API: arquivo=${JSON.stringify(exportedReady.rows)} tela=${JSON.stringify(shownSales)} api=${JSON.stringify(exactFromApi)}`)
    }
    const positionCallsAfterReconciledA = cdp.positionCalls.length
    await selectDashboardSource(cdp, 'Operações do aplicativo')
    await waitForPositionCalls(cdp, positionCallsAfterReconciledA + 1, 'Painel operacional da Empresa A (de volta)')
    await settle()
    // Consulta filtrada por registro (categoria) não usa a fotografia da posição.
    const recorteForm = 'form[aria-label="Recorte e filtros do Painel"]'
    const positionCallsBeforeFilter = cdp.positionCalls.length
    await setInputByLabel(cdp, 'Categoria', 'GPU')
    await clickButton(cdp, 'Aplicar recorte', recorteForm, true)
    await settle(2500)
    assertNoNewPositionCalls(cdp, positionCallsBeforeFilter, 'Painel operacional filtrado por categoria (Empresa A)')
    // A consulta filtrada segue pelos leitores de antes; as chamadas dela à prova de caixa são as únicas permitidas.
    cdp.cashProofAllowed = cdp.cashProofCalls.length
    await setInputByLabel(cdp, 'Categoria', '')
    await clickButton(cdp, 'Aplicar recorte', recorteForm, true)
    await waitForPositionCalls(cdp, positionCallsBeforeFilter + 1, 'Painel sem filtro de categoria (Empresa A)')
    await verifyPositionCard(cdp, expectedA, 'Empresa A, filtro removido')
    assertNoCashProofRequests(cdp, 'Painel sem filtro de categoria (Empresa A, v4)')
    await clickButton(cdp, 'Sair', sidebar, true)
    await waitForText(cdp, 'Entrar no Lote a Lote')

    const positionCallsBeforeB = cdp.positionCalls.length
    await login(cdp, emailB, password, nameB)
    const reviewsBeforeB = cdp.reviewProofs.length
    await fillOpeningFormAndReview(cdp, fixture.csvPath, referenceDateIso, 'Conferência E2E Confirm B', '1.250,00', null, '200,00')
    const reviewProofB = await waitForReviewProof(cdp, reviewsBeforeB + 1)
    if (reviewProofB?.status !== 'empty' || Object.keys(reviewProofB).length !== 1) {
      throw new Error(`Revisão da Empresa B deveria devolver apenas {status:'empty'}: ${JSON.stringify(reviewProofB)}`)
    }
    const uiMonthlyB = await readMonthlyRegion(cdp)
    if (uiMonthlyB.facts['Primeiro mês de referência'] !== undefined || uiMonthlyB.facts['Meses na base'] !== undefined) {
      throw new Error(`Empresa B não pode exibir competência nem meses: ${JSON.stringify(uiMonthlyB)}`)
    }
    await cdp.eval(`(() => {
      const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.closest('label')?.innerText || '').includes('Entendo o efeito e quero confirmar esta abertura') ||
        (document.querySelector('label[for="' + el.id + '"]')?.innerText || '').includes('Entendo o efeito e quero confirmar esta abertura'),
      );
      if (box && !box.checked) box.click();
    })()`)
    await clickButton(cdp, 'Confirmar abertura', 'main', true)
    await waitForText(cdp, 'Recibo da abertura confirmada')
    await waitForText(cdp, 'Esta empresa já tem abertura confirmada')

    const countsB = await queryCompanyCounts(pgClient, companyBId)
    if (countsB.company_openings !== 1 || countsB.opening_cash_coverage_evidence !== 1 ||
        countsB.opening_monthly_history_evidence !== 0 ||
        countsB.inventory_items !== 2 || countsB.cash_entries !== 0) {
      throw new Error(`Contagens inesperadas no Postgres para Empresa B: ${JSON.stringify(countsB)}`)
    }
    await verifyOpeningCashEvidence(cdp, pgClient, companyBId, referenceDateIso, '125000')
    // Posição (BI-04): só a Empresa B recebe compromissos (a pagar, venda a receber com encargo e sinal) e o item sem
    // custo passa a ter custo zero declarado. A Empresa A segue zerada e com custo ausente (parcial).
    await seedCompanyBPosition(pgClient, companyBId, provB.userId)
    const expectedB = await expectedPosition(pgClient, companyBId, todayIso)
    if (
      expectedB.raw.payables !== '100000' || expectedB.raw.receivables !== '30000' || expectedB.raw.charges !== '2000' ||
      expectedB.raw.deposits !== '25000' || expectedB.stock.knownCount !== 2 || expectedB.stock.declaredZeroCount !== 1
    ) {
      throw new Error(`Posição sintética da Empresa B inesperada: ${JSON.stringify(expectedB)}`)
    }
    await verifyDashboardCash(cdp, sidebar, '1.250,00')
    assertOptInRequests(cdp, 'review_migration_opening', 'Empresas A e B')
    assertOptInRequests(cdp, 'confirm_migration_opening', 'Empresas A e B')
    // Painel real, Empresa B (sem prova): operacional não consulta; o conciliado diz que não há prova mensal.
    await settle()
    assertEvidenceRequests(cdp, 1, 'Painel operacional da Empresa B (só a consulta da Empresa A existe)', [companyAId])
    await assertNoExpensesCard(cdp, expenseCallsA, 'Painel operacional da Empresa B')
    await waitForPositionCalls(cdp, positionCallsBeforeB + 1, 'Painel operacional da Empresa B')
    const positionCardB = await verifyPositionCard(cdp, expectedB, 'Empresa B, operacional')
    // Custo zero declarado (B) é diferente de custo ausente (A): completo e com valor, sem selo de parcial.
    if (positionCardB.facts['Estoque a custo'].state !== 'value' || positionCardB.facts['Estoque a custo'].text.includes('parcial')) {
      throw new Error(`Custo zero declarado na Empresa B deve fechar completo: ${JSON.stringify(positionCardB.facts['Estoque a custo'])}`)
    }
    assertPositionScope(positionCallsSince(cdp, positionCallsBeforeB), {
      companyId: companyBId,
      positionDate: todayIso,
      supabaseUrl,
      label: 'Painel operacional da Empresa B',
    })
    assertNoCashProofRequests(cdp, 'Painel operacional da Empresa B (v4)')
    const positionCallsAfterOperationalB = cdp.positionCalls.length
    await selectDashboardSource(cdp, 'Consolidado conciliado')
    await waitForIntegritySection(cdp)
    assertEvidenceRequests(cdp, 2, 'Painel conciliado da Empresa B', [companyAId, companyBId])
    await waitForPositionCalls(cdp, positionCallsAfterOperationalB + 1, 'Painel conciliado da Empresa B')
    assertPositionScope(positionCallsSince(cdp, positionCallsBeforeB), {
      companyId: companyBId,
      positionDate: todayIso,
      supabaseUrl,
      label: 'Painel conciliado da Empresa B',
    })
    await verifyPositionCard(cdp, expectedB, 'Empresa B, conciliado')
    assertNoCashProofRequests(cdp, 'Painel conciliado da Empresa B (v4)')
    // Empresa B não tem despesa antes do corte e nunca vê as da A.
    const expensesCardB = await waitForExpensesCard(cdp, 'Empresa B, conciliado')
    if (expensesCardB.tiles.length !== 2 || !expensesCardB.tiles.every((tile) => tile.summary === 'Sem despesas nesta fonte' && tile.items.length === 0) ||
      !expensesCardB.emptyCandidates || /Aluguel|R\$/.test(expensesCardB.text)) {
      throw new Error(`Cartão de despesas da Empresa B inesperado: ${JSON.stringify(expensesCardB)}`)
    }
    if (!cdp.expenseCalls.slice(expenseCallsA).every((call) => call.p_company_id === companyBId) ||
      cdp.expenseCalls.length <= expenseCallsA) {
      throw new Error(`Consultas de despesas da Empresa B inesperadas: ${JSON.stringify(cdp.expenseCalls.slice(expenseCallsA))}`)
    }
    const dashNoProofB = await readIntegrity(cdp)
    await verifyMonthlySalesPanel(cdp, 'proof_unverified')
    if (
      dashNoProofB.status !== 'no_proof' ||
      !dashNoProofB.text.includes('Esta abertura não tem prova mensal gravada.') ||
      dashNoProofB.months.length > 0
    ) {
      throw new Error(`A Empresa B deveria aparecer sem prova mensal: ${JSON.stringify(dashNoProofB)}`)
    }
    await selectDashboardSource(cdp, 'Operações do aplicativo')
    const emptyB = await callEvidenceRpc(supabaseUrl, publishableKey, tokenB, companyBId)
    if (!emptyB.ok || emptyB.body?.status !== 'opening_without_monthly_proof' || emptyB.body?.companyId !== companyBId) {
      throw new Error(`Empresa B deveria estar sem prova mensal: ${JSON.stringify(emptyB)}`)
    }
    // RPC da posição direto na API: números do banco, isolamento A/B, anônimo e datas que não são o dia da empresa.
    const restA = await callPositionRpc(supabaseUrl, publishableKey, tokenA, companyAId, todayIso)
    const restB = await callPositionRpc(supabaseUrl, publishableKey, tokenB, companyBId, todayIso)
    verifyPositionRpcBody(restA, companyAId, expectedA, 'partial', 'Empresa A')
    verifyPositionRpcBody(restB, companyBId, expectedB, 'complete', 'Empresa B')
    for (const [label, rest] of [
      ['dono de B lendo A', await callPositionRpc(supabaseUrl, publishableKey, tokenB, companyAId, todayIso)],
      ['dono de A lendo B', await callPositionRpc(supabaseUrl, publishableKey, tokenA, companyBId, todayIso)],
      ['anônimo lendo A', await callPositionRpc(supabaseUrl, publishableKey, null, companyAId, todayIso)],
    ]) {
      if (rest.ok || Object.hasOwn(rest.body ?? {}, 'companyId')) {
        throw new Error(`Posição não pode ser lida por terceiros (${label}): ${JSON.stringify(rest)}`)
      }
    }
    for (const [label, date] of [['ontem', isoDaysAgo(todayIso, 1)], ['amanhã', isoDaysAgo(todayIso, -1)]]) {
      const rest = await callPositionRpc(supabaseUrl, publishableKey, tokenA, companyAId, date)
      if (rest.ok || rest.body?.code !== '22023' || Object.hasOwn(rest.body ?? {}, 'companyId')) {
        throw new Error(`Posição de ${label} deveria ser recusada sem valores: ${JSON.stringify(rest)}`)
      }
    }

    await verifyOpeningSettlements(cdp, sidebar, positionCardB.net.text, pgClient, companyBId, todayIso)
    await clickButton(cdp, 'Sair', sidebar, true)
    await waitForText(cdp, 'Entrar no Lote a Lote')

    // === 3. Inclusão retroativa: isca em B não move A; linha retroativa em A muda a RPC para changed ===
    const batchB = await createLegacyBatch(pgClient, companyBId, provB.userId)
    await seedLegacyMonthRow(pgClient, {
      companyId: companyBId,
      ownerId: provB.userId,
      batch: batchB,
      year: monthly.seeded.year,
      month: monthly.seeded.month,
      rowNumber: 1,
      label: 'Venda legada isca E2E mensal B',
    })
    const afterDecoy = await callEvidenceRpc(supabaseUrl, publishableKey, tokenA, companyAId)
    if (
      !afterDecoy.ok ||
      afterDecoy.body?.status !== 'unchanged' ||
      afterDecoy.body?.liveSource?.sourceMonthsDigest !== evidenceA.source_months_digest
    ) {
      throw new Error(`Linha da Empresa B não pode mexer na prova da Empresa A: ${JSON.stringify(afterDecoy)}`)
    }
    const stillEmptyB = await callEvidenceRpc(supabaseUrl, publishableKey, tokenB, companyBId)
    if (stillEmptyB.body?.status !== 'opening_without_monthly_proof') {
      throw new Error(`Empresa B ganhou prova sem confirmar de novo: ${JSON.stringify(stillEmptyB)}`)
    }

    await seedLegacyMonthRow(pgClient, {
      companyId: companyAId,
      ownerId: provA.userId,
      batch: batchA,
      year: monthly.seeded.year,
      month: monthly.seeded.month,
      rowNumber: 2,
      label: 'Venda legada retroativa E2E mensal A',
    })
    const changedA = await callEvidenceRpc(supabaseUrl, publishableKey, tokenA, companyAId)
    const changedValuesA = await callMonthlySalesRpc(supabaseUrl, publishableKey, tokenA, companyAId, monthly.windowFromMonth)
    if (!changedValuesA.ok || changedValuesA.body?.status !== 'proof_unverified' ||
      changedValuesA.body.companyId !== companyAId || Object.hasOwn(changedValuesA.body, 'months')) {
      throw new Error(`Apuração não foi bloqueada após inclusão retroativa: ${JSON.stringify(changedValuesA)}`)
    }
    if (
      !changedA.ok ||
      changedA.body?.status !== 'changed' ||
      changedA.body?.companyId !== companyAId ||
      changedA.body?.attestedSource?.sourceMonthsDigest !== evidenceA.source_months_digest ||
      !/^[0-9a-f]{64}$/.test(changedA.body?.liveSource?.sourceMonthsDigest ?? '') ||
      changedA.body.liveSource.sourceMonthsDigest === evidenceA.source_months_digest
    ) {
      throw new Error(`RPC da Empresa A deveria virar changed após inclusão retroativa: ${JSON.stringify(changedA)}`)
    }
    // A prova selada não foi tocada, continua única e a Empresa B segue sem prova.
    const evidenceAfter = await verifyMonthlyEvidence(pgClient, {
      companyId: companyAId,
      label: 'Empresa A após inclusão retroativa',
      ui: uiMonthlyA,
      reviewProof: reviewProofA,
      expected: monthly,
      referenceDateIso,
    })
    if (evidenceAfter.sealed_months_digest !== evidenceA.sealed_months_digest) {
      throw new Error('Selo da prova mensal da Empresa A mudou após a inclusão retroativa')
    }
    const totalEvidence = (
      await pgClient.query(
        `select count(*)::int as n from public.opening_monthly_history_evidence where company_id = any($1::uuid[])`,
        [[companyAId, companyBId]],
      )
    ).rows[0].n
    if (totalEvidence !== 1) throw new Error(`Esperava 1 prova mensal no total (A=1, B=0), encontrou ${totalEvidence}`)

    // === 4. Painel real após a inclusão retroativa: a Empresa A passa a mostrar a base alterada ===
    const evidenceBefore = cdp.evidenceRequests.length
    const positionCallsBeforePhase4 = cdp.positionCalls.length
    const expenseCallsBeforePhase4 = cdp.expenseCalls.length
    await login(cdp, emailA, password, nameA)
    await openDashboard(cdp, sidebar)
    // Compromissos da Empresa B e histórico legado retroativo da A não mexem na posição de A.
    const expectedAAfter = await expectedPosition(pgClient, companyAId, todayIso)
    if (JSON.stringify(expectedAAfter.figures) !== JSON.stringify(expectedA.figures)) {
      throw new Error(`A posição esperada da Empresa A mudou: antes=${JSON.stringify(expectedA.figures)} depois=${JSON.stringify(expectedAAfter.figures)}`)
    }
    await waitForPositionCalls(cdp, positionCallsBeforePhase4 + 1, 'Painel da Empresa A depois da inclusão retroativa')
    await verifyPositionCard(cdp, expectedAAfter, 'Empresa A, depois da inclusão retroativa')
    assertPositionScope(positionCallsSince(cdp, positionCallsBeforePhase4), {
      companyId: companyAId,
      positionDate: todayIso,
      supabaseUrl,
      label: 'Painel da Empresa A depois da inclusão retroativa',
    })
    await selectDashboardSource(cdp, 'Histórico legado')
    await waitForText(cdp, 'Histórico legado não gera movimentações de caixa')
    await settle()
    assertEvidenceRequests(cdp, evidenceBefore, 'Painel legado da Empresa A após a inclusão retroativa')
    await assertNoExpensesCard(cdp, expenseCallsBeforePhase4, 'Painel legado da Empresa A após a inclusão retroativa')
    await selectDashboardSource(cdp, 'Consolidado conciliado')
    await waitForIntegritySection(cdp)
    const dashChangedA = await readIntegrity(cdp)
    verifyChangedDiagnostic(dashChangedA, dashUnchangedA, monthly, 'depois de entrar')
    await verifyMonthlySalesPanel(cdp, 'proof_unverified')
    // A base de vendas alterada não mexe nas despesas: o cartão segue igual, lido de novo no servidor.
    if (JSON.stringify(await waitForExpensesCard(cdp, 'Empresa A, após a inclusão retroativa')) !== JSON.stringify(expensesCardA)) {
      throw new Error('O cartão de despesas mudou depois da inclusão retroativa de vendas')
    }
    if (cdp.evidenceRequests.length <= evidenceBefore) throw new Error('O Painel conciliado não consultou a prova mensal depois da inclusão retroativa')

    // Recarregar (F5) e consultar de novo: o diagnóstico vem do servidor, não de memória do navegador.
    const reloaded = new Promise((res) => {
      const off = cdp.on('Page.loadEventFired', () => {
        off()
        res()
      })
    })
    await cdp.send('Page.reload', { ignoreCache: false })
    await reloaded
    await waitForText(cdp, nameA)
    const evidenceAfterReload = cdp.evidenceRequests.length
    await openDashboard(cdp, sidebar)
    await selectDashboardSource(cdp, 'Consolidado conciliado')
    await waitForIntegritySection(cdp)
    verifyChangedDiagnostic(await readIntegrity(cdp), dashUnchangedA, monthly, 'depois do F5')
    await verifyMonthlySalesPanel(cdp, 'proof_unverified')
    if (JSON.stringify(await waitForExpensesCard(cdp, 'Empresa A, depois do F5')) !== JSON.stringify(expensesCardA)) {
      throw new Error('O cartão de despesas mudou depois do F5')
    }
    // Exportação depois da venda retroativa e do F5: diagnóstico sem dinheiro para aquele mês.
    const exportedBlocked = await exportMonthlySales(cdp, 'Empresa A, depois da venda retroativa e do F5', companyAId)
    const blockedWindow = exportedBlocked.rows.find((row) => row.metricKey === `${SALES_METRIC_PREFIX}window_status`)
    const blockedScope = exportedBlocked.rows.find((row) => row.metricKey === `${SALES_METRIC_PREFIX}scope`)
    if (
      exportedBlocked.rows.length !== 2 ||
      blockedWindow?.valueState !== 'unavailable' || blockedWindow.rawValue !== null || !blockedWindow.reasonCode ||
      blockedWindow.formattedValue !== 'A prova da base mensal não está verificada' ||
      blockedScope?.rawValue !== 'pre_cutoff_sales_only' ||
      exportedBlocked.rows.some((row) => row.valueKind === 'money_cents' || row.dimensionKey === monthly.windowFromMonth) ||
      exportedBlocked.rows.some((row) => ['150000', '100000', '50000'].includes(row.rawValue ?? ''))
    ) {
      throw new Error(`Arquivo após a venda retroativa deveria trazer só o diagnóstico, sem dinheiro do mês: ${JSON.stringify(exportedBlocked.rows)}`)
    }
    // Filtro de registro no conciliado: sem cartão e sem consulta; ao limpar, o cartão e a mesma leitura voltam.
    const expenseCallsBeforeFilter = cdp.expenseCalls.length
    const positionCallsBeforeExpenseFilter = cdp.positionCalls.length
    await setInputByLabel(cdp, 'Categoria', 'GPU')
    await clickButton(cdp, 'Aplicar recorte', 'form[aria-label="Recorte e filtros do Painel"]', true)
    await settle(2500)
    await assertNoExpensesCard(cdp, expenseCallsBeforeFilter, 'Painel conciliado filtrado por categoria (Empresa A)')
    assertNoNewPositionCalls(cdp, positionCallsBeforeExpenseFilter, 'Painel conciliado filtrado por categoria (Empresa A)')
    cdp.cashProofAllowed = cdp.cashProofCalls.length
    await setInputByLabel(cdp, 'Categoria', '')
    await clickButton(cdp, 'Aplicar recorte', 'form[aria-label="Recorte e filtros do Painel"]', true)
    await waitForPositionCalls(cdp, positionCallsBeforeExpenseFilter + 1, 'Painel conciliado sem filtro de categoria (Empresa A)')
    if (JSON.stringify(await waitForExpensesCard(cdp, 'Empresa A, filtro removido')) !== JSON.stringify(expensesCardA) ||
      cdp.expenseCalls.length <= expenseCallsBeforeFilter) {
      throw new Error('Limpar o filtro devia consultar as despesas de novo e devolver o mesmo cartão')
    }
    if (cdp.evidenceRequests.length <= evidenceAfterReload) throw new Error('O Painel não consultou a prova mensal de novo depois do F5')
    await selectDashboardSource(cdp, 'Operações do aplicativo')
    await settle()
    const evidenceFinal = cdp.evidenceRequests.length
    await clickButton(cdp, 'Atualizar', 'main', false)
    await settle(1000)
    assertEvidenceRequests(cdp, evidenceFinal, 'Atualizar no Painel operacional')
    if (!cdp.evidenceRequests.every((body) => Object.keys(body).length === 1 && [companyAId, companyBId].includes(body.p_company_id))) {
      throw new Error(`Consultas da prova mensal com parâmetros inesperados: ${JSON.stringify(cdp.evidenceRequests)}`)
    }
    await clickButton(cdp, 'Sair', sidebar, true)
    await waitForText(cdp, 'Entrar no Lote a Lote')

    const shaAfter = await sha256File(fixture.csvPath)
    if (shaAfter !== fixture.sha256) throw new Error('Arquivo CSV sintético foi alterado!')
    // Toda chamada da fotografia levou só a empresa logada e a data do dia; nunca a prova de caixa avulsa em v4.
    await waitForPositionCalls(cdp, cdp.positionCalls.length, 'fechamento')
    const completedPositionCalls = cdp.positionCalls.filter((call) => !call.aborted)
    if (
      !completedPositionCalls.every((call) => [companyAId, companyBId].includes(call.request.p_company_id) && call.request.p_position_date === todayIso) ||
      !completedPositionCalls.some((call) => call.request.p_company_id === companyAId) ||
      !completedPositionCalls.some((call) => call.request.p_company_id === companyBId)
    ) {
      throw new Error(`Chamadas da posição com escopo inesperado: ${JSON.stringify(cdp.positionCalls.map((call) => call.request))}`)
    }
    assertNoCashProofRequests(cdp, 'Sessão inteira (v4)')
    // A conferência só leu: as tabelas de despesa ficaram como semeadas e não houve caixa nem baixa.
    const expenseTablesAfter = await expenseTableCounts(pgClient, companyAId)
    if (JSON.stringify(expenseTablesAfter) !== JSON.stringify(expenseTablesA)) {
      throw new Error(`A conferência de despesas alterou o banco: antes=${JSON.stringify(expenseTablesA)} depois=${JSON.stringify(expenseTablesAfter)}`)
    }
    assertExpenseRequests(cdp.expenseCalls, [companyAId, companyBId], 'Sessão inteira')
    if (cdp.errors.length > 0) throw new Error(`Erros de console/runtime: ${cdp.errors.join(' | ')}`)

    console.log(
      JSON.stringify(
        {
          ok: true,
          companyAId,
          companyBId,
          referenceDateIso,
          lostResponseF5Recovered: true,
          opaqueMarkerVerified: true,
          keyboardAckAndSubmit: true,
          openingCashEvidenceAndDashboardVerified: true,
          monthlyHistory: {
            window: monthly.windowFromMonth,
            monthCount: monthly.monthCount,
            uiMatchesStoredAndReviewedDigest: true,
            optInSentInReviewAndConfirm: true,
            emptyScenarioCompanyB: true,
            singleEvidenceAfterF5: true,
            rpcUnchangedThenChanged: true,
            companyIsolation: true,
          },
          dashboardDiagnostic: {
            companyAUnchangedThenChanged: true,
            changedReasonAndCompetenceShown: true,
            afterReloadStillChanged: true,
            companyBNoProof: true,
            operationalAndLegacyDoNotQueryRpc: true,
            restOfCardUnchanged: true,
            noHistoricalMonthReleased: true,
            evidenceRequests: cdp.evidenceRequests.length,
          },
          monthlySales: { exactCentsInApiAndDashboard: true, blockedAfterRetroactiveEntry: true, crossCompanyRejected: true },
          exportedMonthlySales: {
            interceptedBlobCsvAndJson: true,
            sameExactCentsAsScreenAndApi: true,
            preCutoffSalesOnlyScope: true,
            csvEqualsJson: true,
            noRequestWhileExporting: true,
            afterRetroactiveSaleAndF5DiagnosticOnlyWithoutMoney: true,
            files: [...exportedReady.files, ...exportedBlocked.files],
            netRevenueCents: exactFromApi.net_revenue,
          },
          precutoffExpenses: {
            month: monthly.windowFromMonth,
            separateSourceSubtotals: true,
            twoUndecidedCandidates: true,
            noCombinedTotalOrDeduction: true,
            absentInOperationalLegacyAndFiltered: true,
            companyBWithoutExpenses: true,
            apiDeniesOtherCompanyAndAnonymous: true,
            databaseUnchangedAndNoCash: true,
            survivesRetroactiveSaleAndF5: true,
            expenseRequests: cdp.expenseCalls.length,
          },
          positionSnapshot: {
            requestScopeIsCompanyAndBusinessDateOnly: true,
            operationalAndReconciledUseSnapshot: true,
            legacyAndFilteredDoNotCallRpc: true,
            noStandaloneCashProofRequestInV4: true,
            sixComponentsMatchDatabase: true,
            missingCostPartialVersusDeclaredZeroComplete: true,
            openingSettlementsAndReversal: true,
            openingLossResultAndReversal: true,
            unchangedNetPosition: true,
            companyIsolationAandB: true,
            historicalAndFutureDatesRejected: true,
            positionRequests: cdp.positionCalls.length,
          },
          countsA,
          countsB,
          desktop1280Receipt,
          mobile320Receipt,
          consoleErrors: 0,
        },
        null,
        2,
      ),
    )
  } finally {
    try { ws?.close() } catch { /* ignore */ }
    try { chromeProc?.kill('SIGKILL') } catch { /* ignore */ }
    try { viteProc?.kill('SIGKILL') } catch { /* ignore */ }
    await pgClient.end().catch(() => {})
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
