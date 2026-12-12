/**
 * Verificação E2E real (App + Supabase efêmero + Chromium headless via CDP) da prévia MIG-03
 * (etapa "5. Abertura (prévia)", somente leitura).
 *
 * Pré-requisito de backend: o serviço Supabase real de `MigrationOpeningReviewService`
 * (`reviewOpening` e `getOpeningState`) precisa estar integrado em `src/App.tsx` e as
 * migrations correspondentes aplicadas no banco efêmero do chamador.
 *
 * Este script NUNCA inicia nem para contêineres Docker/Supabase de outros agentes:
 * consome apenas `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (ou `SUPABASE_ANON_KEY`),
 * `SUPABASE_SERVICE_ROLE_KEY` e `DATABASE_URL` do ambiente, e remove apenas os próprios
 * usuários sintéticos e diretórios temporários no `finally`.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import pg from 'pg'
import { provisionOwner } from './provision-owner.mjs'

const REPO_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)))
const VITE_BIN = resolve(REPO_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
const APP_PORT = 4185
const CDP_PORT = 9235
const REVIEW_RPC_PATTERN = (process.env.MIG03_REVIEW_RPC_PATTERN || 'review_migration_opening').trim()

function requireEnv(name, fallbackName) {
  const value = process.env[name]?.trim() || (fallbackName ? process.env[fallbackName]?.trim() : '')
  if (!value) {
    throw new Error(`Variável obrigatória ausente: ${name}`)
  }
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
      const dirs = readdirSync(root).filter((d) => d.startsWith('chromium-'))
      for (const dir of dirs) {
        const winPath = join(root, dir, 'chrome-win64', 'chrome.exe')
        if (existsSync(winPath)) return winPath
        const linuxPath = join(root, dir, 'chrome-linux', 'chrome')
        if (existsSync(linuxPath)) return linuxPath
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

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }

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
    if (res.status === 0 && res.stdout.trim()) {
      return res.stdout.trim().split(/\r?\n/)[0].trim()
    }
  }

  throw new Error(
    'Nenhum binário do Chrome/Chromium encontrado. Defina CHROME_BIN ou instale google-chrome/chromium.',
  )
}

async function sha256File(filePath) {
  const bytes = await readFile(filePath)
  return createHash('sha256').update(bytes).digest('hex')
}

function shiftYearMonth(year, month, deltaMonths) {
  const total = year * 12 + (month - 1) + deltaMonths
  const nextYear = Math.floor(total / 12)
  const nextMonth = (total % 12) + 1
  return { year: nextYear, month: nextMonth }
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function formatBrDate(year, month, day) {
  return `${pad2(day)}/${pad2(month)}/${year}`
}

function formatIsoDate(year, month, day) {
  return `${year}-${pad2(month)}-${pad2(day)}`
}

async function createSyntheticStockFixture(dir, entryDateBr) {
  const csvPath = join(dir, 'estoque-abertura-mig03.csv')
  const header =
    'Produto;Quantidade;Custo Unitário;Preço Anunciado;Categoria;Condição;Status;Data de Entrada'
  const lines = [
    header,
    `RTX 4070 Abertura MIG-03;1;2.800,00;3.400,00;GPU;Usado;Disponível;${entryDateBr}`,
    'Memória DDR5 32GB MIG-03;2;;650,00;RAM;Novo;Disponível;',
    `SSD Lote Truncado MIG-03;1;300,00;450,00;SSD;Usado;Disponível;${entryDateBr}`,
  ]
  await writeFile(csvPath, `\uFEFF${lines.join('\r\n')}\r\n`, 'utf8')
  return {
    csvPath,
    sha256: await sha256File(csvPath),
  }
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
          if (
            entry?.level === 'error' &&
            !isSimulated &&
            !(entry.url ?? '').endsWith('/favicon.ico')
          ) {
            this.errors.push(`Log error: ${entry.text} (${entry.url ?? ''})`)
          }
        }
      }
    })
  }

  on(method, handler) {
    if (!this.listeners.has(method)) {
      this.listeners.set(method, new Set())
    }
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
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      throw new Error(
        `Eval error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception?.description ?? '')}`,
      )
    }
    return res.result?.value
  }
}

async function waitForUrl(url, timeoutMs = 20_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return res
    } catch {
      // tenta novamente
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timeout aguardando ${url}`)
}

async function waitForText(cdp, text, timeoutMs = 15_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const found = await cdp.eval(
      `Boolean(document.body && (document.body.innerText || '').replace(/\\s+/g, ' ').includes(${JSON.stringify(text)}))`,
    )
    if (found) return
    await new Promise((r) => setTimeout(r, 140))
  }
  const snippet = await cdp.eval(`(document.body?.innerText ?? '').slice(0, 2200)`)
  throw new Error(`Texto não encontrado dentro de ${timeoutMs}ms: "${text}"\nTela:\n${snippet}`)
}

async function waitForCondition(cdp, expression, description, timeoutMs = 12_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await cdp.eval(expression)) return
    await new Promise((r) => setTimeout(r, 120))
  }
  const snippet = await cdp.eval(`(document.body?.innerText ?? '').slice(0, 1800)`)
  throw new Error(`Condição não atendida em ${timeoutMs}ms: ${description}\nTela:\n${snippet}`)
}

async function clickButtonByText(
  cdp,
  textOrAria,
  scopeSelector = 'body',
  exact = false,
  timeoutMs = 10_000,
) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const clicked = await cdp.eval(`(() => {
      const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body;
      const target = ${JSON.stringify(textOrAria)};
      const exactMode = ${JSON.stringify(exact)};
      const buttons = Array.from(scope.querySelectorAll('button')).filter((b) => {
        if (b.disabled) return false;
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const match = buttons.find((b) => {
        const label = (b.getAttribute('aria-label') || '').trim();
        const text = (b.innerText || '').trim().replace(/\\s+/g, ' ');
        if (exactMode) return text === target || label === target;
        return text === target || label === target || text.includes(target) || label.includes(target);
      });
      if (!match) return false;
      match.scrollIntoView({ block: 'center', inline: 'center' });
      match.click();
      return true;
    })()`)
    if (clicked) return
    await new Promise((r) => setTimeout(r, 120))
  }
  const available = await cdp.eval(
    `Array.from((document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body).querySelectorAll('button')).map(b => ({ text: (b.innerText || '').trim(), aria: b.getAttribute('aria-label'), disabled: b.disabled }))`,
  )
  throw new Error(
    `Botão não encontrado ou desabilitado em "${scopeSelector}" dentro de ${timeoutMs}ms: "${textOrAria}". Disponíveis: ${JSON.stringify(available).slice(0, 1400)}`,
  )
}

async function setInputByLabel(cdp, labelText, value) {
  const ok = await cdp.eval(`(() => {
    const labels = Array.from(document.querySelectorAll('label'));
    const label = labels.find((l) => (l.innerText || '').trim().includes(${JSON.stringify(labelText)}));
    if (!label) return false;
    const forId = label.getAttribute('for');
    const el = forId ? document.getElementById(forId) : label.querySelector('input, textarea, select');
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? window.HTMLSelectElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (!setter) return false;
    el.focus();
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`)
  if (!ok) {
    throw new Error(`Campo com rótulo "${labelText}" não encontrado para preenchimento.`)
  }
}

async function attachFilesToInput(cdp, selector, filePaths) {
  const doc = await cdp.send('DOM.getDocument', { depth: 1 })
  const queryRes = await cdp.send('DOM.querySelector', {
    nodeId: doc.root.nodeId,
    selector,
  })
  if (!queryRes.nodeId) {
    throw new Error(`Input de arquivo não encontrado: ${selector}`)
  }
  await cdp.send('DOM.setFileInputFiles', {
    nodeId: queryRes.nodeId,
    files: filePaths,
  })
}

async function assertViewportLayout(cdp, contextLabel, checkMobileNav) {
  await new Promise((r) => setTimeout(r, 120))
  const metrics = await cdp.eval(`(() => {
    const overflow = document.documentElement.scrollWidth > window.innerWidth;
    const nav = document.querySelector('nav[aria-label="Navegação inferior"]');
    const navBtns = nav ? Array.from(nav.querySelectorAll('button')).map(b => {
      const r = b.getBoundingClientRect();
      return { text: b.innerText.trim(), w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), right: Math.round(r.right) };
    }) : [];
    const uniqueTops = [...new Set(navBtns.map(b => b.top))];
    return {
      width: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      overflow,
      navCount: navBtns.length,
      singleRow: uniqueTops.length === 1,
      minW: navBtns.length ? Math.min(...navBtns.map(b => b.w)) : 0,
      minH: navBtns.length ? Math.min(...navBtns.map(b => b.h)) : 0,
      maxRight: navBtns.length ? Math.max(...navBtns.map(b => b.right)) : 0,
    };
  })()`)

  if (metrics.overflow) {
    throw new Error(
      `Overflow horizontal em "${contextLabel}": scrollWidth=${metrics.scrollWidth} > width=${metrics.width}`,
    )
  }
  if (checkMobileNav) {
    if (
      metrics.navCount !== 6 ||
      !metrics.singleRow ||
      metrics.minW < 44 ||
      metrics.minH < 44 ||
      metrics.maxRight > metrics.width
    ) {
      throw new Error(`Navegação mobile inválida em "${contextLabel}": ${JSON.stringify(metrics)}`)
    }
  }
  return metrics
}

async function assertNoClippedContent(cdp, scopeSelector, contextLabel) {
  const clipped = await cdp.eval(`(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSelector)});
    if (!scope) return { missingScope: true };
    const limit = document.documentElement.clientWidth;
    const bad = [];
    for (const el of scope.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > limit + 1 || r.left < -1) {
        bad.push({ tag: el.tagName, text: (el.innerText || '').slice(0, 40), left: Math.round(r.left), right: Math.round(r.right) });
      }
    }
    return { limit, bad: bad.slice(0, 5), count: bad.length };
  })()`)
  if (clipped.missingScope) {
    throw new Error(`Área "${scopeSelector}" não encontrada em "${contextLabel}".`)
  }
  if (clipped.count > 0) {
    throw new Error(
      `Conteúdo fora da janela em "${contextLabel}" (${clipped.limit}px): ${JSON.stringify(clipped)}`,
    )
  }
}

async function queryFullReadOnlySnapshot(pgClient, companyId) {
  const countsRes = await pgClient.query(
    `
      select
        (select count(*)::int from public.acquisitions where company_id = $1) as acquisitions,
        (select count(*)::int from public.inventory_items where company_id = $1) as inventory_items,
        (select count(*)::int from public.inventory_item_events where company_id = $1) as inventory_item_events,
        (select count(*)::int from public.item_cost_entries where company_id = $1) as item_cost_entries,
        (select count(*)::int from public.financial_obligations where company_id = $1) as financial_obligations,
        (select count(*)::int from public.financial_settlements where company_id = $1) as financial_settlements,
        (select count(*)::int from public.cash_entries where company_id = $1) as cash_entries,
        (select count(*)::int from public.reservations where company_id = $1) as reservations,
        (select count(*)::int from public.sales where company_id = $1) as sales,
        (select count(*)::int from public.exchanges where company_id = $1) as exchanges,
        (select count(*)::int from public.import_batches where company_id = $1) as import_batches,
        (select count(*)::int from public.legacy_sales_records where company_id = $1) as legacy_sales_records,
        (select count(*)::int from public.legacy_period_expenses where company_id = $1) as legacy_period_expenses
    `,
    [companyId],
  )
  const itemsRes = await pgClient.query(
    `
      select id, version, operational_status, allocated_cost_cents::text, entry_date::text
      from public.inventory_items
      where company_id = $1
      order by id asc
    `,
    [companyId],
  )
  const legacyRes = await pgClient.query(
    `
      select id, date_precision, business_date::text, competence_year, competence_month, total_revenue_cents::text
      from public.legacy_sales_records
      where company_id = $1
      order by id asc
    `,
    [companyId],
  )
  return {
    counts: countsRes.rows[0],
    items: itemsRes.rows,
    legacy: legacyRes.rows,
  }
}

async function seedLegacySaleViaMig02({
  authClient,
  companyId,
  runId,
  tag,
  year,
  month,
  productName,
  costCents,
  revenueCents,
  rowNumber,
}) {
  const contentSha256 = createHash('sha256')
    .update(`mig03-e2e-${companyId}-${runId}-${tag}`)
    .digest('hex')
  const competence = {
    precision: 'month_only',
    businessDate: null,
    competenceYear: year,
    competenceMonth: month,
  }
  const provenance = {
    fileName: `legado-${tag}.xlsx`,
    contentSha256,
    sheetName: `Competencia ${pad2(month)}-${year}`,
    sheetIndex: 0,
    rowNumber,
    mappingVersion: 'mig-01-mapping.v1',
    preparedAt: '2026-12-11T18:00:00.000Z',
  }
  const auditFiles = [
    {
      fileName: provenance.fileName,
      contentSha256,
      sheetName: provenance.sheetName,
      sheetIndex: 0,
      mappingVersion: provenance.mappingVersion,
      preparedAt: provenance.preparedAt,
    },
  ]
  const salesRow = {
    rowId: `legacy-${tag}-r${rowNumber}`,
    selected: true,
    provenance,
    original: {
      rawProductName: productName,
      normalizedProductName: productName,
      isNumericProductName: false,
      rawQuantity: '1',
      quantity: 1,
      rawUnitCost: String(costCents / 100),
      unitCostCents: costCents,
      isExplicitZeroCost: false,
      rawUnitSalePrice: String(revenueCents / 100),
      unitSalePriceCents: revenueCents,
      isExplicitZeroSalePrice: false,
      informedTotalCostCents: costCents,
      informedTotalCostSource: 'formula_cache',
      informedTotalRevenueCents: revenueCents,
      informedTotalRevenueSource: 'formula_cache',
      suggestedCompetence: competence,
      originalIssues: [],
    },
    revised: {
      productName,
      numericProductNameConfirmed: false,
      quantity: 1,
      unitCostCents: costCents,
      unitSalePriceCents: revenueCents,
      zeroConfirmations: {
        unitCostZeroConfirmed: false,
        unitSalePriceZeroConfirmed: false,
      },
      subtotalDivergenceConfirmed: false,
      competence,
      notes: null,
    },
    disposition: 'confirm_legacy_sale',
    conflictResolution: null,
    ongoingAcquisitionRef: null,
  }

  const rev = await authClient.rpc('review_migration_batch', {
    p_company_id: companyId,
    p_audit_files: auditFiles,
    p_sales_rows: [salesRow],
    p_expense_rows: [],
    p_unselected_candidate_rows_count: 0,
  })
  if (rev.error || !rev.data?.canConfirm) {
    throw new Error(
      `Falha ao revisar legado sintético (${tag}): ${rev.error?.message ?? JSON.stringify(rev.data)}`,
    )
  }

  const conf = await authClient.rpc('confirm_migration_batch', {
    p_company_id: companyId,
    p_idempotency_key: `mig03-e2e-seed-${tag}-${runId}`,
    p_expected_review_version: rev.data.reviewVersion,
    p_user_confirmed_effect: true,
    p_audit_files: auditFiles,
    p_sales_rows: [salesRow],
    p_expense_rows: [],
    p_unselected_candidate_rows_count: 0,
  })
  if (conf.error) {
    throw new Error(`Falha ao confirmar legado sintético (${tag}): ${conf.error.message}`)
  }
}

async function loginInBrowser(cdp, email, password, expectedCompanyName) {
  await waitForText(cdp, 'Entrar no Hardware Manager')
  await setInputByLabel(cdp, 'E-mail', email)
  await setInputByLabel(cdp, 'Senha', password)
  await clickButtonByText(cdp, 'Entrar', 'form', true)
  await waitForText(cdp, expectedCompanyName)
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const emailA = `e2e-mig03-a-${runId}@exemplo.invalid`
  const emailB = `e2e-mig03-b-${runId}@exemplo.invalid`
  const password = `Sintetica!MIG03#${runId}`
  const companyNameA = `Loja E2E MIG-03 Alfa ${runId}`
  const companyNameB = `Loja E2E MIG-03 Beta ${runId}`

  const provisionedA = await provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email: emailA,
    password,
    companyName: companyNameA,
    timezone: 'America/Sao_Paulo',
  })
  const provisionedB = await provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email: emailB,
    password,
    companyName: companyNameB,
    timezone: 'America/Sao_Paulo',
  })

  const companyAId = provisionedA.company.id
  const companyBId = provisionedB.company.id
  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let chromeProc = null
  let ws = null
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-mig03-real-e2e-'))
  const fixturesDir = await mkdtemp(join(tmpdir(), 'hm-mig03-fixtures-'))

  try {
    const todayRes = await pgClient.query(
      `select (now() at time zone 'America/Sao_Paulo')::date::text as today`,
    )
    const companyToday = todayRes.rows[0]?.today
    if (!companyToday) throw new Error('Falha ao obter data da empresa no PostgreSQL.')
    const [todayYear, todayMonth] = companyToday.split('-').map((n) => Number.parseInt(n, 10))
    const straddlingYm = shiftYearMonth(todayYear, todayMonth, -1)
    const priorYm = shiftYearMonth(todayYear, todayMonth, -2)
    const referenceDateIso = formatIsoDate(straddlingYm.year, straddlingYm.month, 15)
    const entryDateBr = formatBrDate(priorYm.year, priorYm.month, 10)
    const priorSaleDateIso = formatIsoDate(priorYm.year, priorYm.month, 20)
    const straddlingMonthLabel = `Mês ${pad2(straddlingYm.month)}/${straddlingYm.year}`

    const fixture = await createSyntheticStockFixture(fixturesDir, entryDateBr)

    // === 1. Semeadura sintética nas Empresas A e B ===
    const authA = createClient(supabaseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { error: signInAErr } = await authA.auth.signInWithPassword({ email: emailA, password })
    if (signInAErr) throw new Error(`Falha ao autenticar Empresa A: ${signInAErr.message}`)

    // 1a. Unidade existente em A para sugestão sem vínculo automático (custo/data desconhecidos).
    const rtxInsert = await pgClient.query(
      `
        insert into public.inventory_items
          (company_id, sku, category, title, condition, operational_status, allocated_cost_cents, entry_date, recorded_by_source)
        values
          ($1, $2, 'GPU', 'RTX 4070 Abertura MIG-03', 'used', 'available', null, null, 'system')
        returning id
      `,
      [companyAId, `A-RTX-${runId}`],
    )
    const existingRtxAId = rtxInsert.rows[0]?.id
    if (!existingRtxAId) throw new Error('Falha ao inserir RTX existente na Empresa A.')

    // 1b. 22 unidades existentes em A para provar truncamento cap+1 (pelo menos 21, mostrando 20).
    await pgClient.query(
      `
        insert into public.inventory_items
          (company_id, sku, category, title, condition, operational_status, recorded_by_source)
        select $1, $2 || '-' || n, 'SSD', 'SSD Lote Truncado MIG-03', 'used', 'available', 'system'
        from generate_series(1, 22) n
      `,
      [companyAId, `A-SSD-${runId}`],
    )

    // 1c. Aquisição + venda operacional (gera estoque vendido, venda, caixa e obrigação de taxa).
    const overlapAcq = await authA.rpc('create_acquisition_with_items', {
      p_company_id: companyAId,
      p_idempotency_key: `mig03-acq-overlap-${runId}`,
      p_acquisition_type: 'single_item',
      p_title: 'Compra Base Sobreposição MIG-03',
      p_competence_date: formatIsoDate(priorYm.year, priorYm.month, 10),
      p_contracted_amount_cents: 120_000,
      p_allocation_mode: 'manual',
      p_notes: null,
      p_items: [
        {
          category: 'GPU',
          title: 'Placa Sobreposição MIG-03',
          condition: 'used',
          allocated_cost_cents: 120_000,
          listed_price_cents: 180_000,
        },
      ],
    })
    if (overlapAcq.error) throw new Error(`Falha ao semear aquisição base: ${overlapAcq.error.message}`)
    const overlapItemRes = await pgClient.query(
      `select id, version from public.inventory_items where company_id = $1 and title = 'Placa Sobreposição MIG-03' limit 1`,
      [companyAId],
    )
    const overlapItem = overlapItemRes.rows[0]
    const makeAvail = await authA.rpc('record_inventory_item_technical_event', {
      p_company_id: companyAId,
      p_idempotency_key: `mig03-tech-overlap-${runId}`,
      p_item_id: overlapItem.id,
      p_expected_version: overlapItem.version,
      p_record_kind: 'inspection',
      p_business_date: formatIsoDate(priorYm.year, priorYm.month, 12),
      p_summary: 'Triagem sintética MIG-03',
      p_target_status: 'available',
      p_direct_cost_cents: null,
      p_cost_description: null,
    })
    if (makeAvail.error) throw new Error(`Falha ao disponibilizar item de sobreposição: ${makeAvail.error.message}`)
    const overlapItemAfter = await pgClient.query(
      `select id, version from public.inventory_items where id = $1`,
      [overlapItem.id],
    )
    const saleSeed = await authA.rpc('confirm_sale', {
      p_company_id: companyAId,
      p_idempotency_key: `mig03-sale-overlap-${runId}`,
      p_origin_kind: 'direct',
      p_delivery_date: priorSaleDateIso,
      p_items: [
        {
          item_id: overlapItem.id,
          expected_version: overlapItemAfter.rows[0].version,
          gross_amount_cents: 180_000,
          discount_amount_cents: null,
          fee_amount_cents: null,
          seller_freight_amount_cents: null,
        },
      ],
      p_discount_amount_cents: 0,
      p_fee_amount_cents: 5_000,
      p_fee_counterparty_name: 'Gateway MIG-03',
      p_fee_due_date: null,
      p_seller_freight_amount_cents: 0,
      p_seller_freight_counterparty_name: null,
      p_seller_freight_due_date: null,
      p_customer_name: 'Cliente Sintético MIG-03',
      p_customer_contact: null,
      p_sales_channel: null,
      p_sales_channel_note: null,
      p_notes: null,
      p_reservation_id: null,
      p_expected_reservation_version: null,
      p_expected_net_deposit_cents: null,
      p_installments: null,
      p_initial_receipt: {
        gross_amount_cents: 180_000,
        effective_date: priorSaleDateIso,
        withheld_fee_cents: 5_000,
        withheld_freight_cents: 0,
        payment_method: 'pix',
        installment_sequence: null,
        notes: null,
      },
      p_initial_charge_settlements: null,
    })
    if (saleSeed.error) throw new Error(`Falha ao semear venda operacional: ${saleSeed.error.message}`)

    // 1d. Vendas legadas em A: 1 no mês atravessado (month_only) e 1 no mês anterior (sobreposição).
    await seedLegacySaleViaMig02({
      authClient: authA,
      companyId: companyAId,
      runId,
      tag: 'a-straddling',
      year: straddlingYm.year,
      month: straddlingYm.month,
      productName: 'Venda Legada Mês Atravessado A',
      costCents: 60_000,
      revenueCents: 95_000,
      rowNumber: 3,
    })
    await seedLegacySaleViaMig02({
      authClient: authA,
      companyId: companyAId,
      runId,
      tag: 'a-overlap',
      year: priorYm.year,
      month: priorYm.month,
      productName: 'Placa Sobreposição MIG-03',
      costCents: 120_000,
      revenueCents: 180_000,
      rowNumber: 4,
    })
    await authA.auth.signOut()

    // 1e. Empresa B: unidade e legado concorrentes para provar isolamento estrito.
    const rtxBInsert = await pgClient.query(
      `
        insert into public.inventory_items
          (company_id, sku, category, title, serial_number, condition, operational_status, recorded_by_source)
        values
          ($1, $2, 'GPU', 'RTX 4070 Abertura MIG-03', 'SER-COMP-B-999', 'used', 'available', 'system')
        returning id
      `,
      [companyBId, `B-RTX-${runId}`],
    )
    const existingRtxBId = rtxBInsert.rows[0]?.id
    const authB = createClient(supabaseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { error: signInBErr } = await authB.auth.signInWithPassword({ email: emailB, password })
    if (signInBErr) throw new Error(`Falha ao autenticar Empresa B: ${signInBErr.message}`)
    await seedLegacySaleViaMig02({
      authClient: authB,
      companyId: companyBId,
      runId,
      tag: 'b-straddling',
      year: straddlingYm.year,
      month: straddlingYm.month,
      productName: 'Venda Legada Empresa B Isolada',
      costCents: 50_000,
      revenueCents: 75_000,
      rowNumber: 3,
    })
    await authB.auth.signOut()

    const snapshotABefore = await queryFullReadOnlySnapshot(pgClient, companyAId)
    const snapshotBBefore = await queryFullReadOnlySnapshot(pgClient, companyBId)

    // === 2. Inicia Vite App real + Chromium headless ===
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

    const targetsRes = await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/list`)
    const targets = await targetsRes.json()
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    if (!pageTarget) {
      throw new Error(`Alvo CDP page não encontrado: ${JSON.stringify(targets)}`)
    }

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
    await new Promise((resolveWs, rejectWs) => {
      ws.addEventListener('open', resolveWs, { once: true })
      ws.addEventListener('error', rejectWs, { once: true })
    })
    const cdp = new CdpClient(ws)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('DOM.enable')
    await cdp.send('Log.enable')

    // === 3. Login Empresa A, Tema Escuro e fluxo mobile 320px ===
    await loginInBrowser(cdp, emailA, password, companyNameA)
    await clickButtonByText(cdp, 'Ajustar aparência', 'main', true)
    await waitForText(cdp, 'Preferência selecionada')
    await clickButtonByText(cdp, 'Escuro', '[aria-label*="Selecionar tema"]', true)
    const themeDark = await cdp.eval(`document.documentElement.dataset.theme`)
    if (themeDark !== 'dark') {
      throw new Error(`Tema escuro não aplicado antes da abertura: ${themeDark}`)
    }
    await clickButtonByText(cdp, 'Início', 'aside[aria-label="Navegação lateral do aplicativo"]', true)

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 680,
      deviceScaleFactor: 2,
      mobile: true,
    })
    const mobile320Home = await assertViewportLayout(cdp, 'Início (320px)', true)

    await clickButtonByText(cdp, 'Importar planilhas', 'main', true)
    await waitForText(cdp, 'Preparar planilhas para importação')
    await attachFilesToInput(cdp, '#migration-file-input', [fixture.csvPath])
    await waitForText(cdp, 'estoque-abertura-mig03.csv')
    await clickButtonByText(cdp, 'Avançar para o mapeamento', 'main', false)
    await waitForText(cdp, 'Conferir o mapeamento e a competência')
    await clickButtonByText(cdp, 'Gerar prévia em memória', 'main', true)
    await waitForText(cdp, 'Revisar a prévia em memória')

    // Inclui também a linha pendente de DDR5 para testar expansão quantidade=2 + custo/data desconhecidos.
    await cdp.eval(`(() => {
      const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.getAttribute('aria-label') || '').includes('Memória DDR5 32GB MIG-03'),
      );
      if (box && !box.checked) box.click();
    })()`)

    const hasStep5 = await cdp.eval(
      `Array.from(document.querySelectorAll('button')).some((b) => (b.innerText || '').includes('5. Abertura'))`,
    )
    if (!hasStep5) {
      throw new Error(
        'Etapa "5. Abertura" não está habilitada no App real. Integre o serviço Supabase real de abertura em src/App.tsx antes de executar este E2E.',
      )
    }

    await clickButtonByText(cdp, '5. Abertura', 'main', false)
    await waitForText(cdp, 'Data de referência e fonte')
    const mobile320OpeningForm = await assertViewportLayout(cdp, 'Abertura formulário (320px)', true)
    await assertNoClippedContent(cdp, 'main', 'Abertura formulário (320px)')

    const confirmBtnCount = await cdp.eval(
      `Array.from(document.querySelectorAll('button')).filter((b) => /Confirmar/i.test((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || ''))).length`,
    )
    if (confirmBtnCount > 0) {
      throw new Error(`Etapa 5 não pode oferecer botão de confirmação nesta prévia (${confirmBtnCount}).`)
    }

    // === 4. Desktop 1280px: preenchimento, carregamento/cancelamento, erro e conferência real ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    })
    const desktop1280OpeningForm = await assertViewportLayout(cdp, 'Abertura formulário (1280px)', false)

    await setInputByLabel(cdp, 'Data de referência', referenceDateIso)
    await setInputByLabel(cdp, 'Descrição da fonte conferida', 'Conferência E2E sintética MIG-03')

    // Preenche saldos obrigatórios (Caixa declarado, A receber declarado, A pagar zero confirmado).
    await cdp.eval(`(() => {
      for (const select of document.querySelectorAll('select')) {
        const label = document.querySelector('label[for="' + select.id + '"]')?.innerText || '';
        if (label.trim() === 'Situação' && select.value === '') {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
          setter.call(select, 'available');
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      for (const fieldset of document.querySelectorAll('fieldset')) {
        const legend = (fieldset.querySelector('legend')?.innerText || '').trim();
        if (!['Caixa', 'A receber', 'A pagar'].includes(legend)) continue;
        const labels = Array.from(fieldset.querySelectorAll('label'));
        if (legend === 'A pagar') {
          const zeroLabel = labels.find((l) => l.innerText.includes('Zero confirmado'));
          zeroLabel?.click();
        } else {
          const valLabel = labels.find((l) => l.innerText.includes('Informar valor'));
          valLabel?.click();
        }
      }
    })()`)
    await setInputByLabel(cdp, 'Valor de caixa', '2.500,00')
    await setInputByLabel(cdp, 'Valor de a receber', '800,00')
    await cdp.eval(`(() => {
      for (const fieldset of document.querySelectorAll('fieldset')) {
        const legend = (fieldset.querySelector('legend')?.innerText || '').trim();
        if (!['Caixa', 'A receber', 'A pagar'].includes(legend)) continue;
        const box = Array.from(fieldset.querySelectorAll('input[type="checkbox"]')).find((el) =>
          el.closest('label')?.innerText.includes('Conferi este saldo') ||
          document.querySelector('label[for="' + el.id + '"]')?.innerText.includes('Conferi este saldo'),
        );
        if (box && !box.checked) box.click();
      }
    })()`)

    // 4a. Carregamento + Conferência cancelada (intercepta RPC, valida status e descarta resposta tardia).
    let pausedReviewRequestId = null
    let interceptMode = 'hold_then_cancel'
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: `*${REVIEW_RPC_PATTERN}*`, requestStage: 'Request' }],
    })
    const offFetch = cdp.on('Fetch.requestPaused', async (params) => {
      if (interceptMode === 'hold_then_cancel') {
        pausedReviewRequestId = params.requestId
        return
      }
      if (interceptMode === 'fail_once') {
        interceptMode = 'passthrough'
        await cdp.send('Fetch.failRequest', {
          requestId: params.requestId,
          errorReason: 'ConnectionReset',
        })
        return
      }
      await cdp.send('Fetch.continueRequest', { requestId: params.requestId })
    })

    await clickButtonByText(cdp, 'Conferir a abertura', 'main', true)
    await waitForText(cdp, 'Conferindo a abertura no servidor. Nada é gravado nesta etapa.')
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('button') && Array.from(document.querySelectorAll('button')).some((b) => (b.innerText || '').trim() === 'Cancelar conferência'))`,
      'botão Cancelar conferência visível durante carregamento',
    )
    await clickButtonByText(cdp, 'Cancelar conferência', 'main', true)
    await waitForText(cdp, 'um resultado que chegue depois é descartado')
    if (pausedReviewRequestId) {
      await cdp.send('Fetch.continueRequest', { requestId: pausedReviewRequestId })
      pausedReviewRequestId = null
    }
    await new Promise((r) => setTimeout(r, 400))
    const hasLateResult = await cdp.eval(
      `(document.body.innerText || '').includes('Resultado da conferência')`,
    )
    if (hasLateResult) {
      throw new Error('Resultado tardio de conferência cancelada não foi descartado!')
    }

    // 4b. Erro recuperável em reviewOpening.
    interceptMode = 'fail_once'
    cdp.allowSimulatedNetworkErrors = true
    await clickButtonByText(cdp, 'Conferir a abertura', 'main', true)
    await waitForCondition(
      cdp,
      `Boolean(document.querySelector('[role="alert"]'))`,
      'alerta de erro recuperável na conferência',
    )
    cdp.allowSimulatedNetworkErrors = false
    offFetch()
    await cdp.send('Fetch.disable')

    // 4c. Conferência real (sem interceptação): sugestões sem vínculo automático, limite inferior e mês atravessado.
    await clickButtonByText(cdp, 'Conferir a abertura', 'main', true)
    await waitForText(cdp, 'Resultado da conferência')

    const reviewText = await cdp.eval(`(document.body.innerText || '').replace(/\\s+/g, ' ')`)
    const mustHaveInitial = [
      'Confira as unidades parecidas',
      'pelo menos 21 (mostrando 20)',
      'Busca parcial: só vincular ou manter',
      'Confira os pares da linha para decidir.',
      straddlingMonthLabel,
      'Só o mês é conhecido. O sistema não deduz o lado do corte',
      'Fora do consolidado',
      'Base dos valores operacionais: leitura na entrega',
      'Nenhum ajuste pós-venda no recorte.',
      'Não presume dívida liquidada',
    ]
    const missingInitial = mustHaveInitial.filter((needle) => !reviewText.includes(needle))
    if (missingInitial.length > 0) {
      throw new Error(
        `Conferência MIG-03 sem evidências esperadas: ${JSON.stringify(missingInitial)}\n${reviewText.slice(0, 2400)}`,
      )
    }
    if (reviewText.includes(existingRtxBId.slice(0, 8)) || reviewText.includes('SER-COMP-B-999')) {
      throw new Error('Vazamento entre empresas detectado: unidade da Empresa B apareceu na Empresa A!')
    }

    // 4d. Vincula explicitamente RTX à unidade existente de A, mantém SSD truncado em revisão e atesta mês atravessado.
    await cdp.eval(`(() => {
      const rtxItem = Array.from(document.querySelectorAll('ul[aria-label="Unidades em preparação"] > li')).find((li) =>
        li.innerText.includes('RTX 4070 Abertura MIG-03'),
      );
      if (!rtxItem) throw new Error('Cartão da RTX 4070 não encontrado.');
      const dispSelect = Array.from(rtxItem.querySelectorAll('select')).find((s) =>
        document.querySelector('label[for="' + s.id + '"]')?.innerText.includes('O que fazer com esta unidade'),
      );
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
      setter.call(dispSelect, 'link_existing_unit');
      dispSelect.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await waitForCondition(
      cdp,
      `Boolean(Array.from(document.querySelectorAll('label')).find((l) => l.innerText.includes('Vincular a qual unidade já registrada')))`,
      'seletor de unidade existente para vínculo',
    )
    await cdp.eval(`(() => {
      const targetSelect = Array.from(document.querySelectorAll('select')).find((s) =>
        document.querySelector('label[for="' + s.id + '"]')?.innerText.includes('Vincular a qual unidade já registrada'),
      );
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
      setter.call(targetSelect, ${JSON.stringify(existingRtxAId)});
      targetSelect.dispatchEvent(new Event('change', { bubbles: true }));

      const ssdItem = Array.from(document.querySelectorAll('ul[aria-label="Unidades em preparação"] > li')).find((li) =>
        li.innerText.includes('SSD Lote Truncado MIG-03'),
      );
      const ssdSelect = Array.from(ssdItem.querySelectorAll('select')).find((s) =>
        document.querySelector('label[for="' + s.id + '"]')?.innerText.includes('O que fazer com esta unidade'),
      );
      setter.call(ssdSelect, 'keep_in_review');
      ssdSelect.dispatchEvent(new Event('change', { bubbles: true }));

      // Registra conciliação explícita do mês atravessado (sem inferir dia; segue fora do consolidado).
      const straddlingFieldset = Array.from(document.querySelectorAll('fieldset')).find((fs) =>
        (fs.querySelector('legend')?.innerText || '').includes(${JSON.stringify(straddlingMonthLabel)}),
      );
      if (straddlingFieldset) {
        const expLabel = Array.from(straddlingFieldset.querySelectorAll('label')).find((l) =>
          l.innerText.includes('Registrar conciliação explícita'),
        );
        expLabel?.click();
      }
    })()`)
    await waitForCondition(
      cdp,
      `Boolean(Array.from(document.querySelectorAll('label')).find((l) => l.innerText.includes('Justificativa da conciliação')))`,
      'campo de justificativa da conciliação do mês atravessado',
    )
    await setInputByLabel(
      cdp,
      'Justificativa da conciliação',
      'Conferido com extrato sintético sem inferir dia',
    )
    await cdp.eval(`(() => {
      const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
        el.closest('label')?.innerText.includes('Atesto que conferi este mês') ||
        document.querySelector('label[for="' + el.id + '"]')?.innerText.includes('Atesto que conferi este mês'),
      );
      if (box && !box.checked) box.click();
    })()`)

    await clickButtonByText(cdp, 'Conferir de novo', 'main', true)
    await waitForCondition(
      cdp,
      `!(document.body.innerText || '').includes('Conferindo a abertura') && (document.body.innerText || '').includes('Unidades vinculadas (já no estoque)') && (document.body.innerText || '').includes('Conciliação registrada')`,
      'revisão atualizada com vínculo separado do estoque novo e mês atravessado atestado',
    )

    const desktop1280Result = await assertViewportLayout(cdp, 'Abertura resultado (1280px)', false)
    await assertNoClippedContent(cdp, 'main', 'Abertura resultado (1280px)')

    // Verifica resultado completo em 320px (sem overflow nem recorte).
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 680,
      deviceScaleFactor: 2,
      mobile: true,
    })
    const mobile320Result = await assertViewportLayout(cdp, 'Abertura resultado (320px)', true)
    await assertNoClippedContent(cdp, 'main', 'Abertura resultado (320px)')

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    })

    // === 5. Saída, retorno e troca de tema Claro ===
    await clickButtonByText(cdp, 'Voltar à prévia', 'main', true)
    await waitForText(cdp, 'Revisar a prévia em memória')
    await clickButtonByText(cdp, '5. Abertura', 'main', false)
    await waitForText(cdp, 'Data de referência e fonte')

    await clickButtonByText(cdp, 'Aparência', 'aside[aria-label="Navegação lateral do aplicativo"]', true)
    await waitForText(cdp, 'Preferência selecionada')
    await clickButtonByText(cdp, 'Claro', '[aria-label*="Selecionar tema"]', true)
    const themeLight = await cdp.eval(`document.documentElement.dataset.theme`)
    if (themeLight !== 'light') {
      throw new Error(`Tema claro não aplicado após saída da abertura: ${themeLight}`)
    }
    await clickButtonByText(cdp, 'Importação', 'aside[aria-label="Navegação lateral do aplicativo"]', true)
    await waitForText(cdp, 'Nenhum arquivo na sessão ainda')

    // === 6. Logout e isolamento na Empresa B ===
    await clickButtonByText(cdp, 'Sair', 'aside[aria-label="Navegação lateral do aplicativo"]', true)
    await loginInBrowser(cdp, emailB, password, companyNameB)
    await clickButtonByText(cdp, 'Importação', 'aside[aria-label="Navegação lateral do aplicativo"]', true)
    await waitForText(cdp, 'Nenhum arquivo na sessão ainda')
    const leakedA = await cdp.eval(`(document.body.innerText || '').includes('estoque-abertura-mig03.csv')`)
    if (leakedA) {
      throw new Error('Estado da Empresa A vazou para a sessão da Empresa B!')
    }
    await clickButtonByText(cdp, 'Sair', 'aside[aria-label="Navegação lateral do aplicativo"]', true)
    await waitForText(cdp, 'Entrar no Hardware Manager')

    // === 7. Prova direta no PostgreSQL: zero mutações operacionais e legadas ===
    const snapshotAAfter = await queryFullReadOnlySnapshot(pgClient, companyAId)
    const snapshotBAfter = await queryFullReadOnlySnapshot(pgClient, companyBId)
    if (JSON.stringify(snapshotABefore) !== JSON.stringify(snapshotAAfter)) {
      throw new Error(
        `Mutação inesperada na Empresa A após prévia MIG-03! Antes=${JSON.stringify(snapshotABefore)} Depois=${JSON.stringify(snapshotAAfter)}`,
      )
    }
    if (JSON.stringify(snapshotBBefore) !== JSON.stringify(snapshotBAfter)) {
      throw new Error(
        `Mutação inesperada na Empresa B após prévia MIG-03! Antes=${JSON.stringify(snapshotBBefore)} Depois=${JSON.stringify(snapshotBAfter)}`,
      )
    }

    const shaAfter = await sha256File(fixture.csvPath)
    if (shaAfter !== fixture.sha256) {
      throw new Error('Arquivo CSV sintético de origem foi alterado durante a verificação!')
    }
    if (cdp.errors.length > 0) {
      throw new Error(`Erros de console/runtime durante E2E MIG-03: ${cdp.errors.join(' | ')}`)
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          companyAId,
          companyBId,
          referenceDateIso,
          mobile320Home,
          mobile320OpeningForm,
          mobile320Result,
          desktop1280OpeningForm,
          desktop1280Result,
          snapshotAUnchanged: true,
          snapshotBUnchanged: true,
          sourceFileIntact: true,
          consoleErrors: cdp.errors.length,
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
    if (chromeProc && !chromeProc.killed) {
      chromeProc.kill('SIGTERM')
    }
    if (viteProc && !viteProc.killed) {
      viteProc.kill('SIGTERM')
    }
    await pgClient.end().catch(() => {})
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    if (provisionedA.userId) {
      await adminClient.auth.admin.deleteUser(provisionedA.userId).catch(() => {})
    }
    if (provisionedB.userId) {
      await adminClient.auth.admin.deleteUser(provisionedB.userId).catch(() => {})
    }
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => {})
    await rm(fixturesDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('FALHA E2E MIG-03 App + Supabase:', err)
  process.exit(1)
})
