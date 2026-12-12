import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { strToU8, zipSync } from 'fflate'
import pg from 'pg'
import { provisionOwner } from './provision-owner.mjs'

const REPO_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)))
const VITE_BIN = resolve(REPO_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
const APP_PORT = 4184
const CDP_PORT = 9234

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
      // ignore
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

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function buildWorksheetXml(rows) {
  const rowXmls = rows.map((row) => {
    const cellXmls = row.cells.map((cell) => {
      const styleAttr = cell.styleIndex !== undefined ? ` s="${cell.styleIndex}"` : ''
      if (cell.formula !== undefined) {
        const valXml = cell.cached !== undefined ? `<v>${escapeXml(String(cell.cached))}</v>` : ''
        const tAttr = typeof cell.cached === 'string' ? ' t="str"' : ''
        return `<c r="${cell.ref}"${styleAttr}${tAttr}><f>${escapeXml(cell.formula)}</f>${valXml}</c>`
      }
      if (typeof cell.value === 'number') {
        return `<c r="${cell.ref}"${styleAttr}><v>${String(cell.value)}</v></c>`
      }
      return `<c r="${cell.ref}"${styleAttr} t="inlineStr"><is><t>${escapeXml(String(cell.value ?? ''))}</t></is></c>`
    })
    return `<row r="${row.rowNumber}">${cellXmls.join('')}</row>`
  })
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXmls.join('')}</sheetData></worksheet>`
}

function createSyntheticXlsx({ sheets }) {
  const sheetDefsXml = sheets
    .map(
      (sheet, idx) =>
        `<sheet name="${escapeXml(sheet.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`,
    )
    .join('')
  const workbookRelsXml = sheets
    .map(
      (_sheet, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
    )
    .join('')

  const files = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="0"/><sheets>${sheetDefsXml}</sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${workbookRelsXml}</Relationships>`,
    ),
    'xl/styles.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="9"/><xf numFmtId="5"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    ),
  }

  sheets.forEach((sheet, idx) => {
    files[`xl/worksheets/sheet${idx + 1}.xml`] = strToU8(buildWorksheetXml(sheet.rows))
  })

  return zipSync(files)
}

async function sha256File(filePath) {
  const bytes = await readFile(filePath)
  return createHash('sha256').update(bytes).digest('hex')
}

async function createSyntheticFixtures(dir) {
  const firstBatchXlsxBytes = createSyntheticXlsx({
    sheets: [
      {
        name: 'Agosto 2026',
        rows: [
          { rowNumber: 1, cells: [{ ref: 'A1', value: 'RELATÓRIO MENSAL SINTÉTICO MIG-02 - AGOSTO 2026' }] },
          {
            rowNumber: 2,
            cells: [
              { ref: 'A2', value: 'Produto Vendido' },
              { ref: 'B2', value: 'Custo Unitário' },
              { ref: 'C2', value: 'Quantidade' },
              { ref: 'D2', value: 'Custo Total' },
              { ref: 'E2', value: 'Preço de Venda Unitário' },
              { ref: 'F2', value: 'Total Venda' },
            ],
          },
          {
            rowNumber: 3,
            cells: [
              { ref: 'A3', value: 'Placa de Vídeo RTX 4060 — Edição çãõ' },
              { ref: 'B3', value: 1500 },
              { ref: 'C3', value: 2 },
              { ref: 'D3', value: 3000 },
              { ref: 'E3', value: 1900 },
              { ref: 'F3', value: 3800 },
            ],
          },
          {
            rowNumber: 4,
            cells: [
              { ref: 'A4', value: 'SSD Custo Zero çãõ' },
              { ref: 'B4', value: 0 },
              { ref: 'C4', value: 1 },
              { ref: 'D4', value: 0 },
              { ref: 'E4', value: 320 },
              { ref: 'F4', value: 320 },
            ],
          },
          {
            rowNumber: 10,
            cells: [
              { ref: 'A10', value: 'TOTAL' },
              { ref: 'C10', formula: 'SUM(C3:C4)', cached: 3 },
              { ref: 'D10', formula: 'SUM(D3:D4)', cached: 3000 },
              { ref: 'F10', formula: 'SUM(F3:F4)', cached: 4120 },
            ],
          },
          { rowNumber: 12, cells: [{ ref: 'A12', value: 'DESPESAS' }] },
          {
            rowNumber: 13,
            cells: [
              { ref: 'A13', value: 'Taxa anúncio 10%' },
              { ref: 'B13', value: 0.1, styleIndex: 1 },
              { ref: 'F13', value: 412 },
            ],
          },
        ],
      },
      {
        name: 'Estoque Inicial',
        rows: [
          {
            rowNumber: 1,
            cells: [
              { ref: 'A1', value: 'Produto' },
              { ref: 'B1', value: 'Quantidade' },
              { ref: 'C1', value: 'Custo Unitário' },
              { ref: 'D1', value: 'Preço Anunciado' },
              { ref: 'E1', value: 'Categoria' },
              { ref: 'F1', value: 'Condição' },
            ],
          },
          {
            rowNumber: 2,
            cells: [
              { ref: 'A2', value: 'Memória DDR5 32GB MIG-03' },
              { ref: 'B2', value: 2 },
              { ref: 'C2', value: 420 },
              { ref: 'D2', value: 590 },
              { ref: 'E2', value: 'RAM' },
              { ref: 'F2', value: 'Novo' },
            ],
          },
        ],
      },
    ],
  })

  const reloadCsvText =
    '\uFEFFProduto Vendido;Custo Unitário;Quantidade;Preço de Venda Unitário\r\n"Fonte Recarga MIG02 çãõ";R$ 220,50;2;R$ 340,00\r\n'

  const paths = {
    firstXlsx: join(dir, 'vendas-mig02-2026-08.xlsx'),
    reloadCsv: join(dir, 'lote-recarga-2026-09.csv'),
  }

  await writeFile(paths.firstXlsx, firstBatchXlsxBytes)
  await writeFile(paths.reloadCsv, reloadCsvText, 'utf8')

  const hashesBefore = {
    firstXlsx: await sha256File(paths.firstXlsx),
    reloadCsv: await sha256File(paths.reloadCsv),
  }

  return { paths, hashesBefore }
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
            /ERR_CONNECTION_RESET|Failed to load resource/i.test(entry?.text ?? '')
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

async function waitForUrl(url, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return res
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timeout aguardando ${url}`)
}

async function waitForText(cdp, text, timeoutMs = 15000) {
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

async function clickButtonByText(cdp, textOrAria, scopeSelector = 'body', exact = false, timeoutMs = 10000) {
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

async function setCheckboxByLabel(cdp, labelText, checked) {
  const ok = await cdp.eval(`(() => {
    const labels = Array.from(document.querySelectorAll('label'));
    const label = labels.find((l) => (l.innerText || '').trim().includes(${JSON.stringify(labelText)}));
    if (!label) return false;
    const forId = label.getAttribute('for');
    const input = forId ? document.getElementById(forId) : label.querySelector('input[type="checkbox"]');
    if (!input) return false;
    if (Boolean(input.checked) !== ${JSON.stringify(checked)}) {
      input.scrollIntoView({ block: 'center', inline: 'center' });
      input.click();
    }
    return true;
  })()`)
  if (!ok) {
    throw new Error(`Checkbox com rótulo "${labelText}" não encontrado.`)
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

async function queryOperationalSnapshot(pgClient, companyId) {
  const res = await pgClient.query(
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
        (select count(*)::int from public.exchanges where company_id = $1) as exchanges
    `,
    [companyId],
  )
  return res.rows[0]
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const email = `e2e-mig02-${runId}@exemplo.invalid`
  const password = `Sintetica!MIG02#${runId}`
  const companyName = `Loja E2E MIG-02 ${runId}`

  const provisioned = await provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email,
    password,
    companyName,
    timezone: 'America/Sao_Paulo',
  })

  const companyId = provisioned.company.id
  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let chromeProc = null
  let ws = null
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-mig02-real-e2e-'))
  const fixturesDir = await mkdtemp(join(tmpdir(), 'hm-mig02-fixtures-'))

  try {
    const { paths: fixturePaths, hashesBefore } = await createSyntheticFixtures(fixturesDir)

    const todayRes = await pgClient.query(
      `select (now() at time zone 'America/Sao_Paulo')::date::text as today`,
    )
    const companyToday = todayRes.rows[0]?.today
    if (!companyToday) throw new Error('Falha ao obter data da empresa no PostgreSQL.')

    // Semeia 1 aquisição operacional base para provar zero efeito operacional colateral
    const authClient = createClient(supabaseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { error: signInErr } = await authClient.auth.signInWithPassword({ email, password })
    if (signInErr) throw new Error(`Falha ao autenticar usuário sintético: ${signInErr.message}`)

    const seedRes = await authClient.rpc('create_acquisition_with_items', {
      p_company_id: companyId,
      p_idempotency_key: `mig02-seed-${runId}`,
      p_acquisition_type: 'single_item',
      p_title: 'Lote Operacional Intacto MIG-02',
      p_competence_date: companyToday,
      p_contracted_amount_cents: 120000,
      p_allocation_mode: 'manual',
      p_notes: 'Item base para prova de zero efeito colateral na MIG-02',
      p_items: [
        {
          category: 'GPU',
          title: 'GPU Base Intacta MIG-02',
          condition: 'used',
          allocated_cost_cents: 120000,
          listed_price_cents: 150000,
        },
      ],
    })
    if (seedRes.error) {
      throw new Error(`Falha ao semear aquisição base: ${seedRes.error.message}`)
    }
    await authClient.auth.signOut()

    const snapshotBefore = await queryOperationalSnapshot(pgClient, companyId)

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
    await cdp.send('DOM.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })

    // === 1. Mobile 320px: login, upload de XLSX com acentos + custo zero + despesa + aba estoque ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 680,
      deviceScaleFactor: 2,
      mobile: true,
    })
    await waitForText(cdp, 'Entrar no Hardware Manager')
    await setInputByLabel(cdp, 'E-mail', email)
    await setInputByLabel(cdp, 'Senha', password)
    await clickButtonByText(cdp, 'Entrar', 'form', true)
    await waitForText(cdp, companyName)
    const mobile320Home = await assertViewportLayout(cdp, 'Início MIG-02 (320px)', true)

    await clickButtonByText(cdp, 'Importar planilhas')
    await waitForText(cdp, 'Preparar planilhas para importação')

    await attachFilesToInput(cdp, '#migration-file-input', [fixturePaths.firstXlsx])
    await waitForText(cdp, 'vendas-mig02-2026-08.xlsx')
    await clickButtonByText(cdp, 'Avançar para o mapeamento')
    await waitForText(cdp, 'Conferir o mapeamento e a competência')
    const mobile320Mapping = await assertViewportLayout(cdp, 'Mapeamento MIG-02 (320px)', true)

    await clickButtonByText(cdp, 'Gerar prévia em memória')
    await waitForText(cdp, 'Revisar a prévia em memória')
    await waitForText(cdp, 'Placa de Vídeo RTX 4060 — Edição çãõ')
    await waitForText(cdp, 'SSD Custo Zero çãõ')

    // Inclui a linha de custo zero para validar confirmação explícita de zero na Etapa 4 (CA-26)
    await cdp.eval(`(() => {
      const checks = Array.from(document.querySelectorAll('ul[aria-label="Linhas da prévia"] input[type="checkbox"]'));
      const zero = checks.find(c => (c.getAttribute('aria-label') || '').includes('SSD Custo Zero'));
      if (!zero) throw new Error('Checkbox SSD Custo Zero não encontrado na prévia');
      if (!zero.checked) zero.click();
    })()`)
    await waitForText(cdp, 'Incluída por você')
    const mobile320Preview = await assertViewportLayout(cdp, 'Prévia MIG-02 (320px)', true)

    await clickButtonByText(cdp, 'Continuar para a revisão')
    await waitForText(cdp, 'Revisar, corrigir e confirmar o histórico')

    // === 2. Mobile 390px: pré-voo servidor (bloqueio inicial -> correção -> paridade TS/SQL -> confirmação) ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    })
    await waitForText(cdp, 'aba(s) de estoque inicial ficam fora desta confirmação')

    // Troca a disposição de "SSD Custo Zero çãõ" para confirmar no histórico legado ANTES do pré-voo,
    // provando que o servidor bloqueia quando o zero ainda não foi confirmado e a despesa não foi aceita.
    await cdp.eval(`(() => {
      const items = Array.from(document.querySelectorAll('ul[aria-label="Linhas e despesas em revisão"] > li'));
      const row = items.find((li) => (li.innerText || '').includes('SSD Custo Zero'));
      if (!row) throw new Error('Linha SSD Custo Zero não encontrada na revisão.');
      const labels = Array.from(row.querySelectorAll('label'));
      const label = labels.find((l) => (l.innerText || '').includes('O que fazer com esta linha'));
      if (!label) throw new Error('Select de disposição não encontrado na linha SSD Custo Zero.');
      const el = document.getElementById(label.getAttribute('for'));
      if (!el) throw new Error('Elemento select de disposição não encontrado.');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
      setter.call(el, 'confirm_legacy_sale');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)

    // Pré-voo inicial antes de confirmar custo zero e aceitar despesa deve bloquear no servidor
    await clickButtonByText(cdp, 'Conferir o lote (pré-voo)')
    await waitForText(cdp, 'O que esta confirmação faz')
    await waitForText(cdp, 'O lote ainda tem pendências')
    await waitForText(cdp, 'Falta confirmar o zero')

    // Confirma zero explícito por linha/campo + seleciona base explícita da despesa + aceita a despesa
    await setCheckboxByLabel(cdp, 'Confirmo que o custo unitário é R$ 0,00 nesta linha', true)
    await setInputByLabel(cdp, 'Base de cálculo (escolha explícita)', 'sheet_calculated_revenue')
    await setCheckboxByLabel(cdp, 'Conferi esta despesa e aceito os valores mostrados', true)

    // Refaz pré-voo no servidor (prova paridade exata reviewVersion TS <-> PostgreSQL com acentos)
    await clickButtonByText(cdp, 'Conferir o lote de novo')
    await waitForText(cdp, 'Entendo o efeito e quero confirmar este lote')

    // Botão de confirmação fica desabilitado antes da ciência explícita
    const disabledBeforeAck = await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').includes('Confirmar lote no histórico legado'));
      return Boolean(btn && btn.disabled);
    })()`)
    if (!disabledBeforeAck) {
      throw new Error('Botão de confirmação deveria estar desabilitado antes da ciência explícita.')
    }

    await setCheckboxByLabel(cdp, 'Entendo o efeito e quero confirmar este lote', true)
    await clickButtonByText(cdp, 'Confirmar lote no histórico legado')
    await waitForText(cdp, 'Relatório do lote confirmado')
    await waitForText(cdp, 'Lote confirmado:')
    const mobile390Report = await assertViewportLayout(cdp, 'Relatório confirmado MIG-02 (390px)', true)

    // Inicia nova preparação limpa
    await clickButtonByText(cdp, 'Preparar outro lote')
    await waitForText(cdp, 'Nenhum arquivo na sessão ainda.')

    // === 3. Desktop 1280px: falha de resposta após commit + F5 + reconciliação sem duplicação ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await attachFilesToInput(cdp, '#migration-file-input', [fixturePaths.reloadCsv])
    await waitForText(cdp, 'lote-recarga-2026-09.csv')
    await clickButtonByText(cdp, 'Avançar para o mapeamento')
    await waitForText(cdp, 'Conferir o mapeamento e a competência')
    await clickButtonByText(cdp, 'Gerar prévia em memória')
    await waitForText(cdp, 'Fonte Recarga MIG02 çãõ')
    await clickButtonByText(cdp, 'Continuar para a revisão')
    await waitForText(cdp, 'Revisar, corrigir e confirmar o histórico')

    await clickButtonByText(cdp, 'Conferir o lote (pré-voo)')
    await waitForText(cdp, 'O que esta confirmação faz')
    await waitForText(cdp, 'Entendo o efeito e quero confirmar este lote')
    await setCheckboxByLabel(cdp, 'Entendo o efeito e quero confirmar este lote', true)

    // Intercepta a RESPOSTA do POST /rest/v1/rpc/confirm_migration_batch após commit no servidor
    cdp.allowSimulatedNetworkErrors = true
    let interceptedPost = false
    const unsubscribeFetch = cdp.on('Fetch.requestPaused', async (params) => {
      try {
        if (params.request?.method === 'POST' && !interceptedPost) {
          interceptedPost = true
          await cdp.send('Fetch.failRequest', {
            requestId: params.requestId,
            errorReason: 'ConnectionReset',
          })
          return
        }
        await cdp.send('Fetch.continueResponse', { requestId: params.requestId })
      } catch {
        // ignore if request already finished
      }
    })
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*/rest/v1/rpc/confirm_migration_batch*', requestStage: 'Response' }],
    })

    await clickButtonByText(cdp, 'Confirmar lote no histórico legado')
    await waitForText(cdp, 'Confirmação do lote pendente')
    await waitForText(cdp, 'Verificar no servidor')

    await cdp.send('Fetch.disable')
    unsubscribeFetch()
    cdp.allowSimulatedNetworkErrors = false

    if (!interceptedPost) {
      throw new Error('Interceptação CDP não capturou o POST de confirm_migration_batch.')
    }

    // Prova que o marcador em sessionStorage é estritamente opaco (sem dados de planilha)
    const storageCheckBeforeReload = await cdp.eval(`(() => {
      const entries = [];
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const key = window.sessionStorage.key(i);
        if (key && key.startsWith('hm.mig02.pending-command.v1:')) {
          entries.push({ key, value: window.sessionStorage.getItem(key) });
        }
      }
      return entries;
    })()`)
    if (storageCheckBeforeReload.length !== 1) {
      throw new Error(
        `Esperado exatamente 1 marcador opaco MIG-02 em sessionStorage, obtido: ${JSON.stringify(storageCheckBeforeReload)}`,
      )
    }
    const rawMarkerValue = storageCheckBeforeReload[0].value ?? ''
    if (/Fonte Recarga|220,50|340,00|lote-recarga/i.test(rawMarkerValue)) {
      throw new Error(`Marcador de sessão vazou dados de planilha: ${rawMarkerValue}`)
    }

    // Recarga real (F5) -> App deve abrir direto na Importação com "Conteúdo indisponível."
    const reloaded = new Promise((resolveReload, rejectReload) => {
      const timer = setTimeout(() => {
        offLoad()
        rejectReload(new Error('Timeout aguardando Page.loadEventFired após Page.reload.'))
      }, 15_000)
      const offLoad = cdp.on('Page.loadEventFired', () => {
        clearTimeout(timer)
        offLoad()
        resolveReload()
      })
    })
    await cdp.send('Page.reload', { ignoreCache: false })
    await reloaded

    await waitForText(cdp, 'Confirmação do lote pendente')
    await waitForText(cdp, 'Conteúdo indisponível.')
    await waitForText(cdp, 'Verificar no servidor')

    const hasResendAfterReload = await cdp.eval(`(() => {
      return Array.from(document.querySelectorAll('button')).some(b =>
        (b.innerText || '').includes('Reenviar o mesmo lote')
      );
    })()`)
    if (hasResendAfterReload) {
      throw new Error('Botão "Reenviar o mesmo lote" não deveria existir após F5 (conteúdo fora de memória).')
    }

    // Verifica no servidor e recupera o recibo original sem duplicar nada
    await clickButtonByText(cdp, 'Verificar no servidor')
    await waitForText(cdp, 'Relatório do lote confirmado')
    await waitForText(cdp, 'O lote já estava gravado e foi recuperado sem duplicação')
    const desktopRecovered = await assertViewportLayout(cdp, 'Recibo recuperado após F5 (1280px)', false)

    // Após resolução definitiva, nenhum marcador pendente pode sobrar no sessionStorage
    const markersAfterResolution = await cdp.eval(`(() => {
      const keys = [];
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const key = window.sessionStorage.key(i);
        if (key && key.startsWith('hm.mig02.pending-command.v1:')) keys.push(key);
      }
      return keys;
    })()`)
    if (markersAfterResolution.length !== 0) {
      throw new Error(`Marcador pendente não foi limpo após reconciliação: ${JSON.stringify(markersAfterResolution)}`)
    }

    // Logout limpa sessão e não deixa resíduo
    await clickButtonByText(cdp, 'Sair', 'aside[aria-label="Navegação lateral do aplicativo"]', true)
    await waitForText(cdp, 'Entrar no Hardware Manager')

    // === 4. Prova direta no PostgreSQL: lotes, vendas, despesas, ausência de dia inventado e zero efeito operacional ===
    const dbBatches = await pgClient.query(
      `
        select id, confirmed_by, summary, reversal_policy_status
        from public.import_batches
        where company_id = $1
        order by confirmed_at asc, id asc
      `,
      [companyId],
    )
    if (dbBatches.rows.length !== 2) {
      throw new Error(`Esperados 2 lotes confirmados no Postgres, obtidos: ${dbBatches.rows.length}`)
    }
    for (const batch of dbBatches.rows) {
      if (
        batch.confirmed_by !== provisioned.userId ||
        batch.reversal_policy_status !== 'pending_d11_d18_approval'
      ) {
        throw new Error(`Metadados de lote inválidos no Postgres: ${JSON.stringify(batch)}`)
      }
    }

    const dbSales = await pgClient.query(
      `
        select
          product_name,
          quantity,
          unit_cost_cents::text,
          total_cost_cents::text,
          unit_sale_price_cents::text,
          total_revenue_cents::text,
          unit_cost_zero_confirmed,
          date_precision,
          business_date,
          competence_year,
          competence_month
        from public.legacy_sales_records
        where company_id = $1
        order by competence_year asc, competence_month asc, product_name collate "C" asc
      `,
      [companyId],
    )
    if (dbSales.rows.length !== 3) {
      throw new Error(
        `Esperadas exatamente 3 vendas legadas no Postgres (sem duplicação pós-F5), obtidas ${dbSales.rows.length}: ${JSON.stringify(dbSales.rows)}`,
      )
    }
    const rtxRow = dbSales.rows.find((r) => r.product_name === 'Placa de Vídeo RTX 4060 — Edição çãõ')
    const zeroRow = dbSales.rows.find((r) => r.product_name === 'SSD Custo Zero çãõ')
    const reloadRow = dbSales.rows.find((r) => r.product_name === 'Fonte Recarga MIG02 çãõ')
    if (
      !rtxRow ||
      rtxRow.quantity !== 2 ||
      rtxRow.total_cost_cents !== '300000' ||
      rtxRow.total_revenue_cents !== '380000' ||
      rtxRow.date_precision !== 'month_only' ||
      rtxRow.business_date !== null ||
      rtxRow.competence_year !== 2026 ||
      rtxRow.competence_month !== 8
    ) {
      throw new Error(`Registro RTX inválido no Postgres: ${JSON.stringify(rtxRow)}`)
    }
    if (
      !zeroRow ||
      zeroRow.quantity !== 1 ||
      zeroRow.unit_cost_cents !== '0' ||
      zeroRow.total_cost_cents !== '0' ||
      zeroRow.unit_cost_zero_confirmed !== true ||
      zeroRow.total_revenue_cents !== '32000' ||
      zeroRow.business_date !== null
    ) {
      throw new Error(`Registro SSD Custo Zero inválido no Postgres: ${JSON.stringify(zeroRow)}`)
    }
    if (
      !reloadRow ||
      reloadRow.quantity !== 2 ||
      reloadRow.unit_cost_cents !== '22050' ||
      reloadRow.total_cost_cents !== '44100' ||
      reloadRow.unit_sale_price_cents !== '34000' ||
      reloadRow.total_revenue_cents !== '68000' ||
      reloadRow.date_precision !== 'month_only' ||
      reloadRow.business_date !== null ||
      reloadRow.competence_year !== 2026 ||
      reloadRow.competence_month !== 9
    ) {
      throw new Error(`Registro pós-F5 inválido no Postgres: ${JSON.stringify(reloadRow)}`)
    }

    const dbExpenses = await pgClient.query(
      `
        select
          label,
          input_mode,
          scope_kind,
          cash_impact_status,
          resolved_amount_cents::text,
          percent_basis_points,
          base_kind,
          base_cents::text,
          date_precision,
          business_date,
          competence_year,
          competence_month
        from public.legacy_period_expenses
        where company_id = $1
      `,
      [companyId],
    )
    if (dbExpenses.rows.length !== 1) {
      throw new Error(
        `Esperada exatamente 1 despesa legada no Postgres (uma despesa por origem), obtidas ${dbExpenses.rows.length}: ${JSON.stringify(dbExpenses.rows)}`,
      )
    }
    const expRow = dbExpenses.rows[0]
    if (
      expRow.label !== 'Taxa anúncio 10%' ||
      expRow.scope_kind !== 'legacy_period_history' ||
      expRow.cash_impact_status !== 'not_paid_not_cash' ||
      expRow.resolved_amount_cents !== '41200' ||
      expRow.percent_basis_points !== 1000 ||
      expRow.base_kind !== 'sheet_calculated_revenue' ||
      expRow.base_cents !== '412000' ||
      expRow.date_precision !== 'month_only' ||
      expRow.business_date !== null ||
      expRow.competence_year !== 2026 ||
      expRow.competence_month !== 8
    ) {
      throw new Error(`Despesa legada divergente no Postgres: ${JSON.stringify(expRow)}`)
    }

    const snapshotAfter = await queryOperationalSnapshot(pgClient, companyId)
    if (JSON.stringify(snapshotBefore) !== JSON.stringify(snapshotAfter)) {
      throw new Error(
        `Efeito colateral operacional detectado no Postgres após MIG-02! Antes=${JSON.stringify(snapshotBefore)} Depois=${JSON.stringify(snapshotAfter)}`,
      )
    }

    const hashesAfter = {
      firstXlsx: await sha256File(fixturePaths.firstXlsx),
      reloadCsv: await sha256File(fixturePaths.reloadCsv),
    }
    if (JSON.stringify(hashesBefore) !== JSON.stringify(hashesAfter)) {
      throw new Error(
        `Arquivos originais foram alterados! Antes=${JSON.stringify(hashesBefore)} Depois=${JSON.stringify(hashesAfter)}`,
      )
    }

    if (cdp.errors.length > 0) {
      throw new Error(`Erros de console/runtime durante E2E MIG-02: ${cdp.errors.join(' | ')}`)
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          companyId,
          mobile320Home,
          mobile320Mapping,
          mobile320Preview,
          mobile390Report,
          desktopRecovered,
          batchesConfirmed: dbBatches.rows.length,
          legacySalesPersisted: dbSales.rows.length,
          legacyExpensesPersisted: dbExpenses.rows.length,
          operationalSnapshotBefore: snapshotBefore,
          operationalSnapshotAfter: snapshotAfter,
          sourceFilesIntact: true,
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
      // ignore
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
    if (provisioned.userId) {
      await adminClient.auth.admin.deleteUser(provisioned.userId).catch(() => {})
    }
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => {})
    await rm(fixturesDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('FALHA E2E MIG-02 App + Supabase:', err)
  process.exit(1)
})
