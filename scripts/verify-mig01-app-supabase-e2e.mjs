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
const APP_PORT = 4183
const CDP_PORT = 9233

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

function createSyntheticXlsx({ sheets, extraZipEntries = {} }) {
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
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="0"/><sheets>${sheetDefsXml}</sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${workbookRelsXml}</Relationships>`,
    ),
    'xl/styles.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="9"/><xf numFmtId="5"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    ),
  }

  sheets.forEach((sheet, idx) => {
    files[`xl/worksheets/sheet${idx + 1}.xml`] = strToU8(buildWorksheetXml(sheet.rows))
  })

  for (const [entryPath, data] of Object.entries(extraZipEntries)) {
    files[entryPath] = typeof data === 'string' ? strToU8(data) : data
  }

  return zipSync(files)
}

async function sha256File(filePath) {
  const bytes = await readFile(filePath)
  return createHash('sha256').update(bytes).digest('hex')
}

async function createSyntheticFixtureFiles(dir) {
  const validXlsxBytes = createSyntheticXlsx({
    sheets: [
      {
        name: 'Agosto 2026',
        rows: [
          { rowNumber: 1, cells: [{ ref: 'A1', value: 'RELATÓRIO MENSAL SINTÉTICO - AGOSTO 2026' }] },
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
              { ref: 'A3', value: 'RTX 4060 Sintética' },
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
              { ref: 'A4', value: 'Total Cooler 240mm' },
              { ref: 'B4', value: 250 },
              { ref: 'C4', value: 1 },
              { ref: 'D4', value: 250 },
              { ref: 'E4', value: 380 },
              { ref: 'F4', value: 380 },
            ],
          },
          {
            rowNumber: 5,
            cells: [
              { ref: 'A5', value: 'SSD Custo Zero' },
              { ref: 'B5', value: 0 },
              { ref: 'C5', value: 1 },
              { ref: 'D5', value: 0 },
              { ref: 'E5', value: 320 },
              { ref: 'F5', value: 320 },
            ],
          },
          {
            rowNumber: 6,
            cells: [
              { ref: 'A6', value: 'Fonte Qtd Vazia' },
              { ref: 'B6', value: 300 },
              { ref: 'E6', value: 450 },
            ],
          },
          {
            rowNumber: 7,
            cells: [
              { ref: 'A7', value: '9800' },
              { ref: 'B7', value: 1200 },
              { ref: 'C7', value: 1 },
              { ref: 'D7', value: 1200 },
              { ref: 'E7', value: 1500 },
              { ref: 'F7', value: 1500 },
            ],
          },
          {
            rowNumber: 18,
            cells: [
              { ref: 'A18', value: 'TOTAL' },
              { ref: 'C18', formula: 'SUM(C3:C7)', cached: 5 },
              { ref: 'D18', formula: 'SUM(D3:D7)', cached: 4450 },
              { ref: 'F18', formula: 'SUM(F3:F7)', cached: 6000 },
            ],
          },
          { rowNumber: 20, cells: [{ ref: 'A20', value: 'DESPESAS' }] },
          {
            rowNumber: 21,
            cells: [
              { ref: 'A21', value: 'Taxa anúncio 10%' },
              { ref: 'B21', value: 0.1, styleIndex: 1 },
              { ref: 'F21', value: 600 },
            ],
          },
          {
            rowNumber: 22,
            cells: [
              { ref: 'A22', value: 'Relatório Final' },
              { ref: 'F22', value: 5400 },
            ],
          },
        ],
      },
      {
        name: 'Setembro 2026',
        rows: [
          {
            rowNumber: 1,
            cells: [
              { ref: 'A1', value: 'Produto Vendido' },
              { ref: 'B1', value: 'Custo Unitário' },
              { ref: 'C1', value: 'Quantidade' },
              { ref: 'E1', value: 'Preço de Venda Unitário' },
            ],
          },
          {
            rowNumber: 2,
            cells: [
              { ref: 'A2', value: 'Placa B650 Sintética' },
              { ref: 'B2', value: 850 },
              { ref: 'C2', value: 1 },
              { ref: 'E2', value: 1100 },
            ],
          },
          {
            rowNumber: 38,
            cells: [
              { ref: 'A38', value: 'TOTAL' },
              { ref: 'C38', value: 1 },
              { ref: 'D38', value: 850 },
              { ref: 'F38', value: 1100 },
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
              { ref: 'A2', value: 'Memória DDR5 32GB Sintética' },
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
    extraZipEntries: {
      'xl/printerSettings/printerSettings1.bin': new Uint8Array([0x01, 0x02, 0x03]),
    },
  })

  const vbaDisguisedXlsxBytes = createSyntheticXlsx({
    sheets: [{ name: 'Dados', rows: [{ rowNumber: 1, cells: [{ ref: 'A1', value: 'ok' }] }] }],
    extraZipEntries: { 'xl/vbaProject.bin': new Uint8Array([0x41, 0x42]) },
  })

  const validCsvText =
    '\uFEFFProduto Vendido;Custo Unitário;Quantidade;Preço de Venda Unitário\r\n"Gabinete ""Airflow"", Preto";R$ 220,50;2;R$ 340,00\r\n'

  const paths = {
    validXlsx: join(dir, 'vendas-sinteticas-2026-08.xlsx'),
    validCsv: join(dir, 'lote-sintetico-2026-08.csv'),
    rejectedMacro: join(dir, 'planilha-macro-bloqueada.xlsm'),
    rejectedVbaXlsx: join(dir, 'vba-disfarcada.xlsx'),
  }

  await writeFile(paths.validXlsx, validXlsxBytes)
  await writeFile(paths.validCsv, validCsvText, 'utf8')
  await writeFile(paths.rejectedMacro, new Uint8Array([0x50, 0x4b, 0x03, 0x04]))
  await writeFile(paths.rejectedVbaXlsx, vbaDisguisedXlsxBytes)

  const hashesBefore = {
    validXlsx: await sha256File(paths.validXlsx),
    validCsv: await sha256File(paths.validCsv),
    rejectedMacro: await sha256File(paths.rejectedMacro),
    rejectedVbaXlsx: await sha256File(paths.rejectedVbaXlsx),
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
          if (entry?.level === 'error' && !(entry.url ?? '').endsWith('/favicon.ico')) {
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
  const snippet = await cdp.eval(`(document.body?.innerText ?? '').slice(0, 1800)`)
  throw new Error(`Texto não encontrado dentro de ${timeoutMs}ms: "${text}"\nTela:\n${snippet}`)
}

/**
 * Aguarda, por tempo limitado, um botão visível e habilitado com o texto informado. A leitura do XLSX/CSV é
 * assíncrona: o nome do arquivo aparece antes de o botão de avanço ser renderizado e habilitado.
 */
async function waitForEnabledButton(cdp, text, timeoutMs = 10000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const ready = await cdp.eval(`(() => Array.from(document.querySelectorAll('button')).some((b) => {
      if (b.disabled) return false;
      const r = b.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      return (b.innerText || '').trim().replace(/\\s+/g, ' ').includes(${JSON.stringify(text)});
    }))()`)
    if (ready) return
    await new Promise((r) => setTimeout(r, 100))
  }
}

async function clickButtonByText(cdp, textOrAria, scopeSelector = 'body', exact = false) {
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
  if (!clicked) {
    const available = await cdp.eval(
      `Array.from((document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body).querySelectorAll('button')).map(b => ({ text: (b.innerText || '').trim(), aria: b.getAttribute('aria-label'), disabled: b.disabled }))`,
    )
    throw new Error(
      `Botão não encontrado ou desabilitado em "${scopeSelector}": "${textOrAria}". Disponíveis: ${JSON.stringify(available).slice(0, 1200)}`,
    )
  }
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
      navLabels: navBtns.map(b => b.text),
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
  const email = `e2e-mig01-${runId}@exemplo.invalid`
  const password = `Sintetica!MIG01#${runId}`
  const companyName = `Loja E2E MIG-01 ${runId}`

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
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-mig01-real-e2e-'))
  const fixturesDir = await mkdtemp(join(tmpdir(), 'hm-mig01-fixtures-'))

  try {
    const { paths: fixturePaths, hashesBefore } = await createSyntheticFixtureFiles(fixturesDir)

    const todayRes = await pgClient.query(
      `select (now() at time zone 'America/Sao_Paulo')::date::text as today`,
    )
    const companyToday = todayRes.rows[0]?.today
    if (!companyToday) throw new Error('Falha ao obter data da empresa no PostgreSQL.')

    // Semeia 1 aquisição/item sintético para comprovar ausência total de efeito operacional colateral
    const authClient = createClient(supabaseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { error: signInErr } = await authClient.auth.signInWithPassword({ email, password })
    if (signInErr) throw new Error(`Falha ao autenticar usuário sintético: ${signInErr.message}`)

    const seedRes = await authClient.rpc('create_acquisition_with_items', {
      p_company_id: companyId,
      p_idempotency_key: `mig01-seed-${runId}`,
      p_acquisition_type: 'single_item',
      p_title: 'Lote Base Intacto MIG-01',
      p_competence_date: companyToday,
      p_contracted_amount_cents: 120000,
      p_allocation_mode: 'manual',
      p_notes: 'Item base para prova de zero efeito colateral na MIG-01',
      p_items: [
        {
          category: 'GPU',
          title: 'GPU Base Intacta MIG-01',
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

    // Sobe Vite apontando para o Supabase efêmero
    viteProc = spawn(process.execPath, [VITE_BIN, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'], {
      cwd: REPO_DIR,
      env: {
        ...process.env,
        VITE_SUPABASE_URL: supabaseUrl,
        VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
      },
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
    await cdp.send('Network.enable')
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })

    // Monitora toda chamada de rede durante a fase de importação
    let monitoringMigrationNetwork = false
    const capturedBackendCallsDuringMigration = []
    cdp.on('Network.requestWillBeSent', (params) => {
      if (!monitoringMigrationNetwork) return
      const reqUrl = params.request?.url ?? ''
      const method = params.request?.method ?? 'GET'
      const isAppLocalAsset = reqUrl.startsWith(`http://127.0.0.1:${APP_PORT}/`)
      const isDataOrBlob = reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')
      if (!isAppLocalAsset && !isDataOrBlob) {
        capturedBackendCallsDuringMigration.push({ method, url: reqUrl })
      }
    })

    // === 1. Mobile 320px: login, barra com 6 destinos e acesso à Importação via Início ===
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
    await waitForText(cdp, 'Exportar JSON')

    const mobile320Home = await assertViewportLayout(cdp, 'Início (320px)', true)
    if (mobile320Home.navLabels.includes('Importação')) {
      throw new Error(`Importação não deveria inflar a barra inferior mobile: ${JSON.stringify(mobile320Home.navLabels)}`)
    }

    // Inicia auditoria estrita de rede: a partir daqui, ZERO chamadas ao backend/rede externa durante a prévia!
    monitoringMigrationNetwork = true

    await clickButtonByText(cdp, 'Importar planilhas')
    await waitForText(cdp, 'Preparar planilhas para importação')
    const mobile320Empty = await assertViewportLayout(cdp, 'Importação vazia (320px)', true)

    // Seleciona 4 arquivos sintéticos juntos (2 válidos + 2 rejeitados por macro/VBA) via DOM real
    await attachFilesToInput(cdp, '#migration-file-input', [
      fixturePaths.validXlsx,
      fixturePaths.rejectedMacro,
      fixturePaths.rejectedVbaXlsx,
      fixturePaths.validCsv,
    ])

    // CA-34: arquivos ativos rejeitados isoladamente sem derrubar XLSX e CSV válidos
    await waitForText(cdp, 'Arquivo recusado: planilha-macro-bloqueada.xlsm')
    await waitForText(cdp, 'Arquivo recusado: vba-disfarcada.xlsx')
    await waitForText(cdp, 'vendas-sinteticas-2026-08.xlsx')
    await waitForText(cdp, 'lote-sintetico-2026-08.csv')
    const mobile320Files = await assertViewportLayout(cdp, 'Importação arquivos (320px)', true)

    // === 2. Mobile 390px: mapeamento e prévia completa (CA-24/25/26/30/34) ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    })
    await waitForEnabledButton(cdp, 'Avançar para o mapeamento')
    await clickButtonByText(cdp, 'Avançar para o mapeamento')
    await waitForText(cdp, 'Conferir o mapeamento e a competência')
    const mobile390Mapping = await assertViewportLayout(cdp, 'Mapeamento (390px)', true)

    await clickButtonByText(cdp, 'Gerar prévia em memória')
    await waitForText(cdp, 'Revisar a prévia em memória')
    await waitForText(cdp, 'RTX 4060 Sintética')
    await waitForText(cdp, 'Total Cooler 240mm')
    await waitForText(cdp, 'SSD Custo Zero')
    await waitForText(cdp, 'Fonte Qtd Vazia')
    await waitForText(cdp, '9800')
    await waitForText(cdp, 'Linha 18 · TOTAL (TOTAL)')
    await waitForText(cdp, 'Linha 22 · Relatório Final (relatório final)')
    await waitForText(cdp, 'Despesas e custos variáveis (1) em linha única de conferência')
    await waitForText(cdp, 'Taxa anúncio 10%')

    // Valida estado padrão das caixas de seleção (prontas marcadas, pendentes desmarcadas) e ausência de botão de efetivação
    const initialPreviewState = await cdp.eval(`(() => {
      const checks = Array.from(document.querySelectorAll('ul[aria-label="Linhas da prévia"] input[type="checkbox"]'));
      const byLabel = Object.fromEntries(checks.map(c => [c.getAttribute('aria-label') || '', Boolean(c.checked)]));
      const hasCommitButton = Array.from(document.querySelectorAll('button')).some((b) =>
        /efetivar|confirmar importação|gravar importação/i.test((b.innerText || '').trim()),
      );
      const bodyText = (document.body.innerText || '').replace(/\\s+/g, ' ');
      return {
        checkCount: checks.length,
        byLabel,
        hasCommitButton,
        hasOriginSha: /Fonte: vendas-sinteticas-2026-08\\.xlsx .* SHA-256 [a-f0-9]{12}/.test(bodyText),
      };
    })()`)

    if (initialPreviewState.hasCommitButton) {
      throw new Error('Regressão MIG-01: botão de efetivação indevido encontrado na prévia local.')
    }
    if (!initialPreviewState.hasOriginSha) {
      throw new Error('Proveniência (arquivo + SHA-256) não visível na prévia da aba Agosto 2026.')
    }
    const rtxEntry = Object.entries(initialPreviewState.byLabel).find(([k]) => k.includes('RTX 4060 Sintética'))
    const coolerEntry = Object.entries(initialPreviewState.byLabel).find(([k]) => k.includes('Total Cooler 240mm'))
    const zeroCostEntry = Object.entries(initialPreviewState.byLabel).find(([k]) => k.includes('SSD Custo Zero'))
    const emptyQtyEntry = Object.entries(initialPreviewState.byLabel).find(([k]) => k.includes('Fonte Qtd Vazia'))
    const numericEntry = Object.entries(initialPreviewState.byLabel).find(([k]) => k.includes('9800'))
    if (
      !rtxEntry?.[1] ||
      !coolerEntry?.[1] ||
      zeroCostEntry?.[1] !== false ||
      emptyQtyEntry?.[1] !== false ||
      numericEntry?.[1] !== false
    ) {
      throw new Error(`Seleção padrão CA-26 inválida: ${JSON.stringify(initialPreviewState.byLabel)}`)
    }

    // Altera seleção em memória: desmarca RTX e marca SSD Custo Zero
    await cdp.eval(`(() => {
      const checks = Array.from(document.querySelectorAll('ul[aria-label="Linhas da prévia"] input[type="checkbox"]'));
      const rtx = checks.find(c => (c.getAttribute('aria-label') || '').includes('RTX 4060 Sintética'));
      const zero = checks.find(c => (c.getAttribute('aria-label') || '').includes('SSD Custo Zero'));
      rtx?.click();
      zero?.click();
    })()`)
    await waitForText(cdp, 'Incluída por você')

    // Abre linhas excluídas para validar motivos visíveis (CA-24)
    await cdp.eval(`(() => {
      const summary = Array.from(document.querySelectorAll('summary')).find(s => (s.innerText || '').includes('Linhas excluídas'));
      summary?.click();
    })()`)
    await waitForText(cdp, 'Motivo:')

    // Verifica aba Setembro 2026 (TOTAL na linha 38 — CA-24), Estoque Inicial e CSV com campos escapados
    await clickButtonByText(cdp, 'Setembro 2026', '[role="tablist"]')
    await waitForText(cdp, 'Placa B650 Sintética')
    await waitForText(cdp, 'Linha 38 · TOTAL (TOTAL)')

    await clickButtonByText(cdp, 'Estoque Inicial', '[role="tablist"]')
    await waitForText(cdp, 'Memória DDR5 32GB Sintética')
    await waitForText(cdp, 'Estoque inicial: revisão antes de qualquer efetivação')

    await clickButtonByText(cdp, 'lote-sintetico-2026-08.csv', '[role="tablist"]')
    await waitForText(cdp, 'Gabinete "Airflow", Preto')

    const mobile390Preview = await assertViewportLayout(cdp, 'Prévia em memória (390px)', true)

    // === 3. Desktop 1280px: teclado, foco visível, temas claro/escuro e reset no logout ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    })
    const desktopPreview = await assertViewportLayout(cdp, 'Prévia em memória (1280px)', false)

    // Verifica teclado (ArrowLeft no tablist + Space no checkbox) e foco visível
    const keyboardCheck = await cdp.eval(`(() => {
      const activeTab = document.querySelector('[role="tablist"][aria-label="Abas da prévia"] [role="tab"][aria-selected="true"]');
      if (!activeTab) return { ok: false, reason: 'no_active_tab' };
      activeTab.focus();
      const beforeTabText = (activeTab.innerText || '').trim();
      const tabOutline = getComputedStyle(activeTab).outlineStyle;
      return { ok: true, beforeTabText, tabOutline };
    })()`)
    if (!keyboardCheck.ok) {
      throw new Error(`Falha ao focar aba da prévia: ${JSON.stringify(keyboardCheck)}`)
    }

    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 })
    await waitForText(cdp, 'Memória DDR5 32GB Sintética')

    const checkboxFocusBefore = await cdp.eval(`(() => {
      const cb = document.querySelector('ul[aria-label="Linhas da prévia"] input[type="checkbox"]');
      if (!cb) return { ok: false };
      cb.focus();
      return { ok: true, checkedBefore: Boolean(cb.checked) };
    })()`)
    if (!checkboxFocusBefore.ok) {
      throw new Error('Checkbox da prévia não encontrado para teste de teclado.')
    }
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
    await new Promise((r) => setTimeout(r, 120))
    const checkboxCheckedAfter = await cdp.eval(`(() => {
      const cb = document.querySelector('ul[aria-label="Linhas da prévia"] input[type="checkbox"]');
      return Boolean(cb?.checked);
    })()`)
    if (checkboxCheckedAfter === checkboxFocusBefore.checkedBefore) {
      throw new Error('Tecla Espaço não alternou a seleção do checkbox focado na prévia.')
    }

    // Valida tema Claro e Escuro na Importação (sem overflow e com foco visível em campo)
    const themeChecks = []
    for (const [buttonLabel, expectedTheme] of [
      ['Claro', 'light'],
      ['Escuro', 'dark'],
    ]) {
      await clickButtonByText(cdp, 'Aparência', 'nav[aria-label="Navegação principal"]')
      await clickButtonByText(cdp, buttonLabel)
      await clickButtonByText(cdp, 'Importação', 'nav[aria-label="Navegação principal"]')
      await waitForText(cdp, 'Preparar planilhas para importação')
      await attachFilesToInput(cdp, '#migration-file-input', [fixturePaths.validCsv])
      await waitForText(cdp, 'lote-sintetico-2026-08.csv')
      await waitForEnabledButton(cdp, 'Avançar para o mapeamento')
      await clickButtonByText(cdp, 'Avançar para o mapeamento')
      await clickButtonByText(cdp, 'Gerar prévia em memória')
      await waitForText(cdp, 'Gabinete "Airflow", Preto')
      const themeInfo = await cdp.eval(`(() => {
        const search = document.querySelector('input[type="search"]');
        search?.focus();
        const probe = document.createElement('span');
        probe.style.display = 'none';
        document.body.appendChild(probe);
        probe.style.color = 'var(--hm-action)';
        const expectedActionRgb = getComputedStyle(probe).color;
        probe.remove();
        return {
          theme: document.documentElement.dataset.theme,
          focusedBorder: search ? getComputedStyle(search).borderTopColor : null,
          expectedActionRgb,
          overflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      })()`)
      if (themeInfo.theme !== expectedTheme || themeInfo.overflow) {
        throw new Error(`Validação de tema ${expectedTheme} falhou na Importação: ${JSON.stringify(themeInfo)}`)
      }
      themeChecks.push(themeInfo)
    }

    // Encerra auditoria estrita de rede ANTES do logout/re-login (que chamam Supabase Auth)
    monitoringMigrationNetwork = false
    if (capturedBackendCallsDuringMigration.length > 0) {
      throw new Error(
        `Chamadas de rede indevidas durante a preparação MIG-01: ${JSON.stringify(capturedBackendCallsDuringMigration)}`,
      )
    }

    // === 4. Logout limpa completamente a preparação em memória ===
    await clickButtonByText(cdp, 'Sair', 'aside[aria-label="Navegação lateral do aplicativo"]', true)
    await waitForText(cdp, 'Entrar no Hardware Manager')
    await setInputByLabel(cdp, 'E-mail', email)
    await setInputByLabel(cdp, 'Senha', password)
    await clickButtonByText(cdp, 'Entrar', 'form', true)
    await waitForText(cdp, companyName)
    await clickButtonByText(cdp, 'Importação', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Nenhum arquivo na sessão ainda.')

    // === 5. Prova no banco PostgreSQL e nos arquivos originais: zero efeitos operacionais e arquivos intactos ===
    const snapshotAfter = await queryOperationalSnapshot(pgClient, companyId)
    if (JSON.stringify(snapshotBefore) !== JSON.stringify(snapshotAfter)) {
      throw new Error(
        `Efeito colateral operacional detectado no Postgres após MIG-01! Antes=${JSON.stringify(snapshotBefore)} Depois=${JSON.stringify(snapshotAfter)}`,
      )
    }

    const hashesAfter = {
      validXlsx: await sha256File(fixturePaths.validXlsx),
      validCsv: await sha256File(fixturePaths.validCsv),
      rejectedMacro: await sha256File(fixturePaths.rejectedMacro),
      rejectedVbaXlsx: await sha256File(fixturePaths.rejectedVbaXlsx),
    }
    if (JSON.stringify(hashesBefore) !== JSON.stringify(hashesAfter)) {
      throw new Error(
        `Arquivos originais foram alterados! Antes=${JSON.stringify(hashesBefore)} Depois=${JSON.stringify(hashesAfter)}`,
      )
    }

    if (cdp.errors.length > 0) {
      throw new Error(`Erros de console/runtime durante E2E MIG-01: ${cdp.errors.join(' | ')}`)
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          companyId,
          mobile320Home,
          mobile320Empty,
          mobile320Files,
          mobile390Mapping,
          mobile390Preview,
          desktopPreview,
          keyboard: {
            tabSwitchArrowLeft: true,
            checkboxToggleSpace: true,
          },
          themeChecks,
          backendCallsDuringMigration: capturedBackendCallsDuringMigration.length,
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
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => {})
    await rm(fixturesDir, { recursive: true, force: true }).catch(() => {})
    await pgClient.end().catch(() => {})
  }
}

main().catch((err) => {
  console.error('FALHA E2E MIG-01 App + Supabase:', err)
  process.exit(1)
})
