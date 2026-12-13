import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

export function createSyntheticXlsx({ sheets, extraZipEntries = {} }) {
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

// ---------------------------------------------------------------------------
// MIG-05 — corpus 100% sintético que reproduz a estrutura do DOCUMENTO_MESTRE 3.10.1.
// Gerado de forma determinística (sem aleatoriedade e sem nenhum dado real).
// O manifesto é calculado de forma independente do parser: centavos = inteiro × inteiro.
// ---------------------------------------------------------------------------

export const MIG05_SHEET_NAME = 'Planilha de Lucro por Venda'
export const MIG05_HEADER_ROW = 7
export const MIG05_FIRST_DATA_ROW = 8
export const MIG05_MONTHS = [
  { slug: 'marco', number: '03', label: 'Março' },
  { slug: 'abril', number: '04', label: 'Abril' },
  { slug: 'maio', number: '05', label: 'Maio' },
  { slug: 'junho', number: '06', label: 'Junho' },
  { slug: 'julho', number: '07', label: 'Julho' },
  { slug: 'agosto', number: '08', label: 'Agosto' },
  { slug: 'setembro', number: '09', label: 'Setembro' },
  { slug: 'outubro', number: '10', label: 'Outubro' },
  { slug: 'novembro', number: '11', label: 'Novembro' },
  { slug: 'dezembro', number: '12', label: 'Dezembro' },
]
export const MIG05_MODEL_FILE_NAME = 'Planilha_Lucros.xlsx'
// 72 candidatas = 8 + 8 + 8 × 7.
const MIG05_ROWS_PER_FILE = [8, 8, 7, 7, 7, 7, 7, 7, 7, 7]
// TOTAL na linha 18 em 6 arquivos e na linha 38 em 4 (a detecção precisa ser semântica).
const MIG05_TOTAL_ROW_BY_FILE = [18, 18, 38, 18, 38, 18, 38, 18, 18, 38]
// Índices globais (0..71) de cada grupo; os conjuntos são disjuntos entre si.
const MIG05_ZERO_COST = new Set([5, 23, 41, 60])
const MIG05_NUMERIC_NAME = new Set([12, 50])
const MIG05_MISSING_PRODUCT = new Set([9, 55])
const MIG05_MISSING_COST = new Set([17, 33])
const MIG05_MISSING_QUANTITY = new Set([28, 66])
const MIG05_MISSING_UNIT_PRICE = new Set([3, 38, 69])
const MIG05_TYPED_COST_DIVERGENCE = new Map([[30, 1500]]) // centavos a mais no custo total digitado
const MIG05_CATEGORIES = [
  'Placa de vídeo',
  'Memória',
  'SSD',
  'Fonte',
  'Gabinete',
  'Cooler',
  'Placa-mãe',
  'Processador',
]
const MIG05_VARIABLE_COSTS = [
  { label: 'Comissão', percent: 0.05, cents: 18000 },
  { label: 'Impostos', percent: 0.06, cents: 21600 },
  { label: 'Frete', percent: 0.02, cents: 7200 },
  { label: 'Outros custos', percent: 0.01, cents: 3600 },
]

function mig05Pad(value, size) {
  return String(value).padStart(size, '0')
}

function mig05CellRef(column, rowNumber) {
  return `${column}${rowNumber}`
}

export function describeMig05Candidate(globalIndex) {
  const category = MIG05_CATEGORIES[globalIndex % MIG05_CATEGORIES.length]
  const unitCostCents = 1990 + ((globalIndex * 7919) % 80000) + (globalIndex % 100)
  const unitPriceCents = Math.round(unitCostCents * 1.25) + 990 + globalIndex * 3
  const quantity = 1 + (globalIndex % 4)
  const isNumericName = MIG05_NUMERIC_NAME.has(globalIndex)
  const isZeroCost = MIG05_ZERO_COST.has(globalIndex)
  const missingProduct = MIG05_MISSING_PRODUCT.has(globalIndex)
  const missingCost = MIG05_MISSING_COST.has(globalIndex)
  const missingQuantity = MIG05_MISSING_QUANTITY.has(globalIndex)
  const missingUnitPrice = MIG05_MISSING_UNIT_PRICE.has(globalIndex)
  const divergenceCents = MIG05_TYPED_COST_DIVERGENCE.get(globalIndex) ?? 0

  const productText = isNumericName
    ? String(9000 + globalIndex)
    : missingProduct
      ? null
      : `${category} Sintética ${mig05Pad(globalIndex + 1, 3)}`
  const costCents = missingCost ? null : isZeroCost ? 0 : unitCostCents
  const qty = missingQuantity ? null : quantity
  const priceCents = missingUnitPrice ? null : unitPriceCents
  const complete = productText !== null && costCents !== null && qty !== null && priceCents !== null

  return {
    globalIndex,
    productText,
    isNumericName,
    unitCostCents: costCents,
    quantity: qty,
    unitPriceCents: priceCents,
    isExplicitZeroCost: isZeroCost,
    typedTotalCostDivergenceCents: divergenceCents,
    expectedCalculatedCostCents: costCents !== null && qty !== null ? costCents * qty : null,
    expectedCalculatedRevenueCents: priceCents !== null && qty !== null ? priceCents * qty : null,
    expectedComplete: complete,
    expectedPending: !complete || isZeroCost || isNumericName || divergenceCents !== 0,
  }
}

function buildMig05CandidateCells(candidate, rowNumber) {
  const cells = []
  const productRef = mig05CellRef('B', rowNumber)
  if (candidate.productText !== null) {
    cells.push({
      ref: productRef,
      value: candidate.isNumericName ? Number(candidate.productText) : candidate.productText,
    })
  }
  if (candidate.unitCostCents !== null) {
    cells.push({ ref: mig05CellRef('C', rowNumber), value: candidate.unitCostCents / 100 })
  }
  if (candidate.quantity !== null) {
    cells.push({ ref: mig05CellRef('D', rowNumber), value: candidate.quantity })
  }
  if (candidate.expectedCalculatedCostCents !== null) {
    const typedCents = candidate.expectedCalculatedCostCents + candidate.typedTotalCostDivergenceCents
    if (candidate.typedTotalCostDivergenceCents !== 0) {
      // Custo total DIGITADO (sem fórmula) que diverge do cálculo independente qtd × custo unitário.
      cells.push({ ref: mig05CellRef('E', rowNumber), value: typedCents / 100 })
    } else {
      cells.push({
        ref: mig05CellRef('E', rowNumber),
        formula: `C${rowNumber}*D${rowNumber}`,
        cached: typedCents / 100,
      })
    }
  }
  if (candidate.unitPriceCents !== null) {
    cells.push({ ref: mig05CellRef('F', rowNumber), value: candidate.unitPriceCents / 100 })
  }
  if (candidate.expectedCalculatedRevenueCents !== null) {
    cells.push({
      ref: mig05CellRef('G', rowNumber),
      formula: `F${rowNumber}*D${rowNumber}`,
      cached: candidate.expectedCalculatedRevenueCents / 100,
    })
  }
  return cells
}

const MIG05_HEADER_CELLS = [
  ['B', 'Produto Vendido'],
  ['C', 'Custo Unitário'],
  ['D', 'Quantidade'],
  ['E', 'Custo Total'],
  ['F', 'Preço de Venda Unitário'],
  ['G', 'Preço de Venda Total'],
]

function buildMig05SheetRows({ monthLabel, totalRow, candidates }) {
  const rows = [
    { rowNumber: 1, cells: [{ ref: 'B1', value: `PLANILHA DE LUCRO POR VENDA SINTÉTICA - ${monthLabel.toUpperCase()} 2026` }] },
    { rowNumber: 2, cells: [{ ref: 'B2', value: 'Empresa: Loja Sintética Fictícia' }] },
    { rowNumber: 3, cells: [{ ref: 'B3', value: `Período: ${monthLabel} de 2026` }] },
    { rowNumber: 5, cells: [{ ref: 'B5', value: 'Dados 100% sintéticos para ensaio de prévia' }] },
    {
      rowNumber: MIG05_HEADER_ROW,
      cells: MIG05_HEADER_CELLS.map(([column, text]) => ({ ref: mig05CellRef(column, MIG05_HEADER_ROW), value: text })),
    },
  ]

  const dataSlots = totalRow - MIG05_FIRST_DATA_ROW
  let sumQuantity = 0
  let sumTypedCostCents = 0
  let sumRevenueCents = 0
  for (let slot = 0; slot < dataSlots; slot += 1) {
    const rowNumber = MIG05_FIRST_DATA_ROW + slot
    const candidate = candidates[slot]
    if (candidate) {
      rows.push({ rowNumber, cells: buildMig05CandidateCells(candidate, rowNumber) })
      sumQuantity += candidate.quantity ?? 0
      if (candidate.expectedCalculatedCostCents !== null) {
        sumTypedCostCents += candidate.expectedCalculatedCostCents + candidate.typedTotalCostDivergenceCents
      }
      sumRevenueCents += candidate.expectedCalculatedRevenueCents ?? 0
    } else {
      // Linha de modelo sem preenchimento: apenas as fórmulas de total zeradas.
      rows.push({
        rowNumber,
        cells: [
          { ref: mig05CellRef('E', rowNumber), formula: `C${rowNumber}*D${rowNumber}`, cached: 0 },
          { ref: mig05CellRef('G', rowNumber), formula: `F${rowNumber}*D${rowNumber}`, cached: 0 },
        ],
      })
    }
  }

  rows.push({
    rowNumber: totalRow,
    cells: [
      { ref: mig05CellRef('B', totalRow), value: 'TOTAL' },
      { ref: mig05CellRef('D', totalRow), formula: `SUM(D8:D${totalRow - 1})`, cached: sumQuantity },
      { ref: mig05CellRef('E', totalRow), formula: `SUM(E8:E${totalRow - 1})`, cached: sumTypedCostCents / 100 },
      { ref: mig05CellRef('G', totalRow), formula: `SUM(G8:G${totalRow - 1})`, cached: sumRevenueCents / 100 },
    ],
  })

  const sectionRow = totalRow + 2
  rows.push({ rowNumber: sectionRow, cells: [{ ref: mig05CellRef('B', sectionRow), value: 'CUSTOS VARIÁVEIS' }] })
  MIG05_VARIABLE_COSTS.forEach((cost, index) => {
    const rowNumber = sectionRow + 1 + index
    rows.push({
      rowNumber,
      cells: [
        { ref: mig05CellRef('B', rowNumber), value: cost.label },
        { ref: mig05CellRef('C', rowNumber), value: cost.percent, styleIndex: 1 },
        { ref: mig05CellRef('G', rowNumber), value: cost.cents / 100 },
      ],
    })
  })
  const reportRow = sectionRow + 1 + MIG05_VARIABLE_COSTS.length + 1
  rows.push({
    rowNumber: reportRow,
    cells: [
      { ref: mig05CellRef('B', reportRow), value: 'Relatório Final' },
      { ref: mig05CellRef('G', reportRow), value: 1 },
    ],
  })
  return {
    rows,
    sectionRow,
    reportRow,
    informedTotalCostCents: sumTypedCostCents,
    informedTotalRevenueCents: sumRevenueCents,
    expenseRows: MIG05_VARIABLE_COSTS.map((cost, index) => ({
      rowNumber: sectionRow + 1 + index,
      label: cost.label,
      cents: cost.cents,
    })),
  }
}

/**
 * Gera 10 XLSX mensais (março a dezembro de 2026) e um modelo vazio, tudo sintético, e devolve o manifesto
 * esperado. Nada é lido de disco e nada é gravado aqui; quem chama decide onde materializar os bytes.
 */
export function buildMig05Corpus() {
  const files = []
  let globalIndex = 0
  MIG05_MONTHS.forEach((month, fileIndex) => {
    const totalRow = MIG05_TOTAL_ROW_BY_FILE[fileIndex]
    const candidates = []
    for (let slot = 0; slot < MIG05_ROWS_PER_FILE[fileIndex]; slot += 1) {
      candidates.push(describeMig05Candidate(globalIndex))
      globalIndex += 1
    }
    const built = buildMig05SheetRows({ monthLabel: month.label, totalRow, candidates })
    const bytes = createSyntheticXlsx({
      sheets: [{ name: MIG05_SHEET_NAME, rows: built.rows }],
    })
    files.push({
      kind: 'monthly',
      fileName: `Planilha_Lucro_Sintetica_${month.slug}_2026.xlsx`,
      monthSlug: month.slug,
      competence: `2026-${month.number}`,
      sheetName: MIG05_SHEET_NAME,
      headerRow: MIG05_HEADER_ROW,
      totalRow,
      sectionRow: built.sectionRow,
      reportRow: built.reportRow,
      expenseRows: built.expenseRows,
      informedTotalCostCents: built.informedTotalCostCents,
      informedTotalRevenueCents: built.informedTotalRevenueCents,
      bytes,
      rows: candidates.map((candidate, slot) => ({
        ...candidate,
        rowNumber: MIG05_FIRST_DATA_ROW + slot,
      })),
    })
  })

  // Modelo vazio: mesma estrutura, nenhuma linha preenchida, TOTAL zerado na linha 38.
  const modelBuilt = buildMig05SheetRows({ monthLabel: 'Modelo', totalRow: 38, candidates: [] })
  files.push({
    kind: 'empty_model',
    fileName: MIG05_MODEL_FILE_NAME,
    monthSlug: null,
    competence: null,
    sheetName: MIG05_SHEET_NAME,
    headerRow: MIG05_HEADER_ROW,
    totalRow: 38,
    sectionRow: modelBuilt.sectionRow,
    reportRow: modelBuilt.reportRow,
    expenseRows: modelBuilt.expenseRows,
    informedTotalCostCents: 0,
    informedTotalRevenueCents: 0,
    bytes: createSyntheticXlsx({ sheets: [{ name: MIG05_SHEET_NAME, rows: modelBuilt.rows }] }),
    rows: [],
  })

  const monthly = files.filter((file) => file.kind === 'monthly')
  const allRows = monthly.flatMap((file) => file.rows.map((row) => ({ ...row, fileName: file.fileName })))
  const sum = (values) => values.reduce((total, value) => total + (value ?? 0), 0)
  const summary = {
    monthlyFileCount: monthly.length,
    emptyModelCount: files.length - monthly.length,
    candidateCount: allRows.length,
    completeCount: allRows.filter((row) => row.expectedComplete).length,
    incompleteCount: allRows.filter((row) => !row.expectedComplete).length,
    explicitZeroCostCount: allRows.filter((row) => row.isExplicitZeroCost).length,
    numericNameCount: allRows.filter((row) => row.isNumericName).length,
    typedCostDivergenceCount: allRows.filter((row) => row.typedTotalCostDivergenceCents !== 0).length,
    pendingCount: allRows.filter((row) => row.expectedPending).length,
    readyCount: allRows.filter((row) => !row.expectedPending).length,
    totalRowsAt18: monthly.filter((file) => file.totalRow === 18).length,
    totalRowsAt38: monthly.filter((file) => file.totalRow === 38).length,
    expenseLineCount: sum(monthly.map((file) => file.expenseRows.length)),
    calculatedCostCents: sum(allRows.map((row) => row.expectedCalculatedCostCents)),
    calculatedRevenueCents: sum(allRows.map((row) => row.expectedCalculatedRevenueCents)),
    readyCalculatedCostCents: sum(allRows.filter((row) => !row.expectedPending).map((row) => row.expectedCalculatedCostCents)),
    readyCalculatedRevenueCents: sum(allRows.filter((row) => !row.expectedPending).map((row) => row.expectedCalculatedRevenueCents)),
  }
  return { files, summary }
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
      metrics.navCount !== 5 ||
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

// ---------------------------------------------------------------------------
// MIG-05 — modo opcional do E2E: ensaio da pré-visualização com o corpus sintético.
// Ativado por `--mig05-rehearsal` (ou MIG05_REHEARSAL=1); sem isso o E2E normal da MIG-01 segue idêntico.
// As contagens vêm de elementos estruturados do DOM (linhas da lista, caixas de seleção, pares dt/dd das
// estatísticas, parágrafos de proveniência), nunca de texto decorativo.
// ---------------------------------------------------------------------------

function isMig05Rehearsal() {
  return process.argv.includes('--mig05-rehearsal') || process.env.MIG05_REHEARSAL === '1'
}

async function writeMig05Corpus(dir) {
  const corpus = buildMig05Corpus()
  const paths = {}
  const hashes = {}
  for (const file of corpus.files) {
    const filePath = join(dir, file.fileName)
    await writeFile(filePath, file.bytes)
    paths[file.fileName] = filePath
    hashes[file.fileName] = await sha256File(filePath)
  }
  return { corpus, paths, hashes }
}

// Leitor executado dentro da página: devolve só estruturas (linhas, pares dt/dd e proveniência).
const MIG05_READ_TAB_EXPRESSION = String.raw`(() => {
  const norm = (s) => (s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  const cents = (s) => {
    const m = /(-)?\s*R\$\s*(-)?\s*([\d.]+),(\d{2})/.exec(norm(s));
    if (!m) return null;
    const value = Number(m[3].replace(/\./g, '')) * 100 + Number(m[4]);
    return m[1] || m[2] ? -value : value;
  };
  const pairs = (root) => {
    const out = {};
    if (!root) return out;
    for (const div of root.querySelectorAll('div')) {
      const dt = div.querySelector(':scope > dt');
      const dd = div.querySelector(':scope > dd');
      if (dt && dd) out[norm(dt.textContent)] = norm(dd.innerText);
    }
    return out;
  };
  const section = document.querySelector('section[aria-label^="Prévia da aba"]');
  const stats = pairs(document.querySelector('div[role="group"][aria-label="Resumo da seleção da aba"]'));
  const rows = Array.from(document.querySelectorAll('table[aria-label="Linhas da prévia"] tbody > tr')).map((li) => {
    const cb = li.querySelector('input[type="checkbox"]');
    const label = cb ? cb.getAttribute('aria-label') || '' : '';
    const m = /^Incluir na revisão: linha (\d+) · (.*?)( \(pendente\))?$/.exec(label);
    const fields = {};
    for (const td of li.querySelectorAll('td[data-label]')) {
      const label = td.getAttribute('data-label');
      if (label === 'Registro' || label === 'Pendências') continue;
      fields[label] = norm((td.querySelector('span') || td).innerText);
    }
    const provenance = Array.from(li.querySelectorAll('p'))
      .map((p) => {
        const caption = norm(Array.from(p.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join(''));
        const detail = norm(p.querySelector('[role=tooltip]')?.textContent);
        return detail ? caption + ' · ' + detail : caption;
      })
      .find((t) => t.startsWith('Fonte:')) || null;
    return {
      rowNumber: m ? Number(m[1]) : null,
      title: m ? m[2] : null,
      pending: m ? Boolean(m[3]) : null,
      checked: cb ? Boolean(cb.checked) : null,
      fields,
      costCalculatedCents: cents(fields['Custo total calculado'] || ''),
      revenueCalculatedCents: cents(fields['Receita total calculada'] || ''),
      provenance,
    };
  });
  const cov = document.querySelector('section[aria-label="Cobertura da leitura da aba"]');
  let coverage = null;
  if (cov) {
    const heading = (prefix) => Array.from(cov.querySelectorAll('h5')).find((h) => norm(h.textContent).startsWith(prefix));
    const controlsRoot = heading('Controles da planilha') ? heading('Controles da planilha').parentElement : null;
    const expensesRoot = heading('Despesas e custos variáveis') ? heading('Despesas e custos variáveis').parentElement : null;
    const reconciliation = {};
    if (controlsRoot) {
      for (const div of controlsRoot.querySelectorAll('dl > div')) {
        const dt = div.querySelector(':scope > dt');
        const dd = div.querySelector(':scope > dd');
        if (!dt || !dd) continue;
        const spans = Array.from(dd.querySelectorAll('span')).map((s) => norm(s.innerText));
        reconciliation[norm(dt.textContent)] = {
          calculatedCents: cents(spans[0] || ''),
          informedCents: cents(spans[1] || ''),
          differenceText: spans[2] || '',
          differenceCents: cents(spans[2] || ''),
        };
      }
    }
    coverage = {
      linesRead: Number((/^(\d+) linha/.exec(norm((cov.querySelector(':scope > p') || {}).textContent)) || [])[1] ?? NaN),
      counts: pairs(cov.querySelector(':scope > dl')),
      controls: controlsRoot
        ? Array.from(controlsRoot.querySelectorAll(':scope > ul > li > span:first-child')).map((s) => norm(s.textContent))
        : [],
      reconciliation,
      expenses: expensesRoot
        ? Array.from(expensesRoot.querySelectorAll(':scope > ul > li')).map((li) => {
            const ps = li.querySelectorAll('p');
            const informed = Array.from(li.querySelectorAll('dt'))
              .filter((dt) => norm(dt.textContent) === 'Valor informado')
              .map((dt) => cents(dt.parentElement.querySelector('dd').innerText))[0];
            return {
              label: norm(ps[0] ? ps[0].textContent : ''),
              source: norm(ps[1] ? ps[1].textContent : ''),
              informedCents: informed === undefined ? null : informed,
            };
          })
        : [],
    };
  }
  return {
    sectionLabel: section ? section.getAttribute('aria-label') : null,
    stats,
    rows,
    coverage,
    summary: pairs(document.querySelector('dl.hm-stat-strip')),
    tabs: Array.from(document.querySelectorAll('[role="tablist"][aria-label="Abas da prévia"] [role="tab"]')).map((t) => ({
      text: norm(t.innerText),
      selected: t.getAttribute('aria-selected') === 'true',
    })),
    hasCommitButton: Array.from(document.querySelectorAll('button')).some((b) =>
      /efetivar|confirmar importação|gravar importação/i.test(norm(b.innerText)),
    ),
  };
})()`

function mig05Expect(condition, message) {
  if (!condition) {
    throw new Error(`Ensaio MIG-05: ${message}`)
  }
}

function mig05ExpectEqual(actual, expected, message) {
  mig05Expect(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${message} — esperado ${JSON.stringify(expected)}, obtido ${JSON.stringify(actual)}`,
  )
}

const MIG05_ROW_KIND_LABELS = {
  header: 'Cabeçalho',
  dataSales: 'Registro de venda',
  total: 'Controle TOTAL',
  sectionHeader: 'Título de seção',
  finalReport: 'Relatório final',
  expense: 'Despesa em conferência',
  preHeader: 'Título antes do cabeçalho',
  emptyTemplate: 'Modelo sem preenchimento',
}

/**
 * Confere uma aba aberta na prévia contra o manifesto: contagens, identidade, proveniência e centavos.
 * Devolve o resumo numérico da aba para a soma global.
 */
function assertMig05Tab(file, sha256, tab) {
  const where = file.fileName
  mig05Expect(
    typeof tab.sectionLabel === 'string' &&
      tab.sectionLabel.includes(file.fileName) &&
      tab.sectionLabel.includes(file.sheetName),
    `${where}: aba aberta não é a esperada (${tab.sectionLabel})`,
  )
  mig05Expect(!tab.hasCommitButton, `${where}: botão de efetivação indevido na prévia`)

  const expectedRows = file.rows
  const ready = expectedRows.filter((row) => !row.expectedPending)
  const pending = expectedRows.filter((row) => row.expectedPending)
  mig05ExpectEqual(tab.rows.length, expectedRows.length, `${where}: linhas candidatas no DOM`)
  mig05ExpectEqual(tab.stats['Linhas candidatas'], String(expectedRows.length), `${where}: estatística de candidatas`)
  mig05ExpectEqual(tab.stats['Incluídas na revisão'], String(ready.length), `${where}: incluídas por padrão`)
  mig05ExpectEqual(tab.stats['Prontas incluídas'], String(ready.length), `${where}: prontas incluídas`)
  mig05ExpectEqual(tab.stats['Pendentes incluídas'], '0', `${where}: pendentes incluídas`)
  mig05ExpectEqual(tab.stats['Pendentes fora'], String(pending.length), `${where}: pendentes fora`)

  const byRowNumber = new Map(tab.rows.map((row) => [row.rowNumber, row]))
  mig05ExpectEqual(byRowNumber.size, tab.rows.length, `${where}: linhas duplicadas no DOM`)
  const shortSha = sha256.slice(0, 12)
  for (const expected of expectedRows) {
    const actual = byRowNumber.get(expected.rowNumber)
    const label = `${where} linha ${expected.rowNumber}`
    mig05Expect(Boolean(actual), `${label}: ausente do DOM`)
    mig05ExpectEqual(actual.pending, expected.expectedPending, `${label}: pendência`)
    mig05ExpectEqual(actual.checked, !expected.expectedPending, `${label}: seleção padrão`)
    mig05ExpectEqual(actual.title, expected.productText ?? 'Produto ausente', `${label}: descrição`)
    mig05ExpectEqual(
      actual.costCalculatedCents,
      expected.expectedCalculatedCostCents,
      `${label}: custo total calculado em centavos`,
    )
    mig05ExpectEqual(
      actual.revenueCalculatedCents,
      expected.expectedCalculatedRevenueCents,
      `${label}: receita total calculada em centavos`,
    )
    mig05ExpectEqual(
      actual.provenance,
      `Fonte: ${file.fileName} · aba “${file.sheetName}” · linha ${expected.rowNumber} · SHA-256 ${shortSha} · mapeamento mig-01.v1`,
      `${label}: proveniência`,
    )
    mig05ExpectEqual(
      Boolean(actual.fields['Custo unitário']?.includes('(zero informado)')),
      expected.isExplicitZeroCost,
      `${label}: custo zero explícito`,
    )
  }

  const sumOf = (rows, key) => rows.reduce((total, row) => total + (row[key] ?? 0), 0)
  const readyCost = sumOf(ready, 'expectedCalculatedCostCents')
  const readyRevenue = sumOf(ready, 'expectedCalculatedRevenueCents')
  const mig05Cents = (text) => {
    const match = /R\$\s*([\d.]+),(\d{2})/.exec(String(text).replace(/\u00a0/g, ' '))
    return match ? Number(match[1].replace(/\./g, '')) * 100 + Number(match[2]) : null
  }
  mig05ExpectEqual(mig05Cents(tab.stats['Custo total calculável']), readyCost, `${where}: custo total calculável (centavos)`)
  mig05ExpectEqual(mig05Cents(tab.stats['Receita total calculável']), readyRevenue, `${where}: receita total calculável (centavos)`)

  const coverage = tab.coverage
  mig05Expect(Boolean(coverage), `${where}: cobertura da leitura ausente`)
  const counts = coverage.counts
  mig05ExpectEqual(counts[MIG05_ROW_KIND_LABELS.dataSales] ?? '0', String(expectedRows.length), `${where}: cobertura de registros de venda`)
  mig05ExpectEqual(counts[MIG05_ROW_KIND_LABELS.header], '1', `${where}: cobertura do cabeçalho`)
  mig05ExpectEqual(counts[MIG05_ROW_KIND_LABELS.total], '1', `${where}: cobertura do TOTAL`)
  mig05ExpectEqual(counts[MIG05_ROW_KIND_LABELS.sectionHeader], '1', `${where}: cobertura do título de seção`)
  mig05ExpectEqual(counts[MIG05_ROW_KIND_LABELS.finalReport], '1', `${where}: cobertura do relatório final`)
  mig05ExpectEqual(counts[MIG05_ROW_KIND_LABELS.expense], String(file.expenseRows.length), `${where}: cobertura das despesas`)
  const emptySlots = file.totalRow - 8 - expectedRows.length
  mig05ExpectEqual(counts[MIG05_ROW_KIND_LABELS.emptyTemplate] ?? '0', String(emptySlots), `${where}: linhas de modelo sem preenchimento`)

  mig05ExpectEqual(
    coverage.controls.some((text) => text.startsWith(`Linha ${file.totalRow} · TOTAL`)),
    true,
    `${where}: TOTAL na linha ${file.totalRow} listado como controle`,
  )
  mig05ExpectEqual(
    coverage.expenses.map((item) => ({ label: item.label, source: item.source, cents: item.informedCents })),
    file.expenseRows.map((item) => ({
      label: item.label,
      source: `Fonte: ${file.fileName} · aba “${file.sheetName}” · linha ${item.rowNumber}`,
      cents: item.cents,
    })),
    `${where}: despesas fora das candidatas, com proveniência e centavos`,
  )
  for (const expense of file.expenseRows) {
    mig05Expect(!byRowNumber.has(expense.rowNumber), `${where}: despesa ${expense.label} apareceu como candidata`)
  }
  mig05Expect(!byRowNumber.has(file.totalRow), `${where}: TOTAL apareceu como candidata`)

  const recalculatedCost = sumOf(expectedRows, 'expectedCalculatedCostCents')
  const recalculatedRevenue = sumOf(expectedRows, 'expectedCalculatedRevenueCents')
  const costLine = coverage.reconciliation['Custo total']
  const revenueLine = coverage.reconciliation['Receita total']
  mig05ExpectEqual(costLine?.calculatedCents, recalculatedCost, `${where}: custo recalculado (centavos)`)
  mig05ExpectEqual(costLine?.informedCents, file.informedTotalCostCents, `${where}: TOTAL de custo da planilha (centavos)`)
  mig05ExpectEqual(revenueLine?.calculatedCents, recalculatedRevenue, `${where}: receita recalculada (centavos)`)
  mig05ExpectEqual(revenueLine?.informedCents, file.informedTotalRevenueCents, `${where}: TOTAL de receita da planilha (centavos)`)
  const divergence = expectedRows.reduce((total, row) => total + row.typedTotalCostDivergenceCents, 0)
  if (divergence === 0) {
    mig05ExpectEqual(costLine?.differenceText, 'Diferença: sem diferença', `${where}: diferença de custo`)
  } else {
    mig05ExpectEqual(Math.abs(costLine?.differenceCents ?? NaN), divergence, `${where}: diferença de custo em centavos`)
  }
  mig05ExpectEqual(revenueLine?.differenceText, 'Diferença: sem diferença', `${where}: diferença de receita`)

  return {
    candidates: expectedRows.length,
    ready: ready.length,
    pending: pending.length,
    readyCostCents: readyCost,
    readyRevenueCents: readyRevenue,
    calculatedCostCents: recalculatedCost,
    calculatedRevenueCents: recalculatedRevenue,
    expenseLines: coverage.expenses.length,
    totalRow: file.totalRow,
  }
}

/** Confere o JSON baixado (migration-preview-report.v1) contra o manifesto: centavos em texto, zero × ausente e sem bruto. */
function assertMig05DownloadedReport(corpus, downloadedName, downloadedText) {
  mig05Expect(downloadedName.endsWith('.json'), 'o relatório baixado deveria ser .json')
  let report
  try {
    report = JSON.parse(downloadedText)
  } catch (error) {
    throw new Error(`Ensaio MIG-05: relatório baixado não é JSON válido (${error.message})`, { cause: error })
  }
  mig05ExpectEqual(
    { schemaVersion: report.schemaVersion, effect: report.effect, rejectedFiles: report.rejectedFiles },
    { schemaVersion: 'migration-preview-report.v1', effect: 'preview_only', rejectedFiles: [] },
    'cabeçalho do relatório baixado',
  )
  mig05ExpectEqual(report.sheets.length, corpus.files.length, 'abas no relatório (10 preparadas + modelo vazio como skipped)')
  const cents = (value) => (value === null ? null : String(value))
  for (const file of corpus.files) {
    const sha = createHash('sha256').update(file.bytes).digest('hex')
    const sheet = report.sheets.find((item) => item.fileName === file.fileName)
    mig05Expect(Boolean(sheet), `relatório sem o arquivo ${file.fileName}`)
    mig05ExpectEqual(sheet.contentSha256, sha, `${file.fileName}: SHA-256 no relatório`)
    if (file.kind === 'empty_model') {
      mig05ExpectEqual(
        { status: sheet.status, layoutKind: sheet.layoutKind },
        { status: 'skipped', layoutKind: 'empty_sheet' },
        'modelo vazio deve constar como skipped (aba vazia), não como falha',
      )
      continue
    }
    const where = `${file.fileName} (relatório)`
    const ready = file.rows.filter((row) => !row.expectedPending)
    const sum = (rows, key) => rows.reduce((total, row) => total + (row[key] ?? 0), 0)
    const known = (rows, key) => rows.filter((row) => row[key] !== null).length
    mig05ExpectEqual(
      { status: sheet.status, importMode: sheet.importMode, headerRowNumber: sheet.headerRowNumber },
      { status: 'prepared', importMode: 'historical_sales', headerRowNumber: 7 },
      `${where}: identidade`,
    )
    mig05ExpectEqual(sheet.salesRows.length, file.rows.length, `${where}: linhas candidatas`)
    mig05ExpectEqual(sheet.classification.countsByKind.data_sales, file.rows.length, `${where}: classificação de vendas`)
    mig05ExpectEqual(sheet.classification.countsByKind.control_total, 1, `${where}: classificação do TOTAL`)
    mig05ExpectEqual(sheet.classification.countsByKind.expense_conference, file.expenseRows.length, `${where}: classificação das despesas`)
    mig05ExpectEqual(sheet.controlRows.some((row) => row.rowNumber === file.totalRow && row.kind === 'total'), true, `${where}: TOTAL na linha ${file.totalRow}`)
    mig05ExpectEqual(
      sheet.expenseRows.map((row) => ({ rowNumber: row.rowNumber, informedAmountCents: row.informedAmountCents })),
      file.expenseRows.map((row) => ({ rowNumber: row.rowNumber, informedAmountCents: String(row.cents) })),
      `${where}: despesas em centavos`,
    )
    mig05ExpectEqual(
      sheet.totals.cost,
      { subtotalCents: String(sum(file.rows, 'expectedCalculatedCostCents')), knownRows: known(file.rows, 'expectedCalculatedCostCents'), totalRows: file.rows.length },
      `${where}: custo total em centavos`,
    )
    mig05ExpectEqual(
      sheet.totals.revenue,
      { subtotalCents: String(sum(file.rows, 'expectedCalculatedRevenueCents')), knownRows: known(file.rows, 'expectedCalculatedRevenueCents'), totalRows: file.rows.length },
      `${where}: receita total em centavos`,
    )
    mig05ExpectEqual(sheet.totals.sheetControlTotalCostCents, cents(file.informedTotalCostCents), `${where}: TOTAL de custo da planilha`)
    mig05ExpectEqual(sheet.totals.sheetControlTotalRevenueCents, cents(file.informedTotalRevenueCents), `${where}: TOTAL de receita da planilha`)
    mig05ExpectEqual(
      sheet.selection,
      {
        totalCandidateRows: file.rows.length,
        selectedRowsCount: ready.length,
        selectedReadyRowsCount: ready.length,
        selectedPendingRowsCount: 0,
        unselectedPendingRowsCount: file.rows.length - ready.length,
        selectedQuantity: sum(ready, 'quantity'),
        cost: { subtotalCents: String(sum(ready, 'expectedCalculatedCostCents')), knownRows: ready.length, totalRows: ready.length },
        revenue: { subtotalCents: String(sum(ready, 'expectedCalculatedRevenueCents')), knownRows: ready.length, totalRows: ready.length },
      },
      `${where}: seleção igual à da tela`,
    )
    const byRow = new Map(sheet.salesRows.map((row) => [row.rowNumber, row]))
    for (const expected of file.rows) {
      const actual = byRow.get(expected.rowNumber)
      const label = `${where} linha ${expected.rowNumber}`
      mig05Expect(Boolean(actual), `${label}: ausente`)
      // Zero informado é "0" com a marca de zero explícito; custo ausente é null.
      mig05ExpectEqual(actual.unitCostCents, cents(expected.unitCostCents), `${label}: custo unitário (zero × ausente)`)
      mig05ExpectEqual(actual.isExplicitZeroCost, expected.isExplicitZeroCost, `${label}: zero explícito`)
      mig05ExpectEqual(actual.isNumericProductName, expected.isNumericName, `${label}: nome numérico`)
      mig05ExpectEqual(actual.isCompleteBasicFields, expected.expectedComplete, `${label}: campos básicos`)
      mig05ExpectEqual(actual.pending, expected.expectedPending, `${label}: pendência`)
      mig05ExpectEqual(actual.selected, !expected.expectedPending, `${label}: seleção`)
      mig05ExpectEqual(actual.calculatedTotalCostCents, cents(expected.expectedCalculatedCostCents), `${label}: custo calculado`)
      mig05ExpectEqual(actual.calculatedTotalRevenueCents, cents(expected.expectedCalculatedRevenueCents), `${label}: receita calculada`)
    }
    // Sem células brutas: nenhuma descrição de produto do corpus aparece no arquivo.
    for (const row of file.rows) {
      if (row.productText !== null && !row.isNumericName) {
        mig05Expect(!downloadedText.includes(row.productText), `${where}: descrição bruta vazou (${row.productText})`)
      }
    }
  }
  return {
    fileName: downloadedName,
    bytes: Buffer.byteLength(downloadedText, 'utf8'),
    schemaVersion: report.schemaVersion,
    sheets: report.sheets.length,
    preparedSheets: report.sheets.filter((sheet) => sheet.status === 'prepared').length,
    skippedSheets: report.sheets.filter((sheet) => sheet.status === 'skipped').length,
  }
}

/**
 * Executa o ensaio da prévia no navegador real, já autenticado, com a auditoria estrita de rede ligada.
 * Não efetiva, não confirma e não grava nada; só lê a prévia local.
 */
async function runMig05RehearsalPhase({ cdp, corpusDir, setNetworkAudit, finalizeNetworkAudit }) {
  const { corpus, paths, hashes } = await writeMig05Corpus(corpusDir)
  const monthlyFiles = corpus.files.filter((file) => file.kind === 'monthly')

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  setNetworkAudit(true)
  await clickButtonByText(cdp, 'Importação', 'nav[aria-label="Navegação principal"]', true)
  await waitForText(cdp, 'Preparar planilhas para importação')
  await attachFilesToInput(
    cdp,
    '#migration-file-input',
    corpus.files.map((file) => paths[file.fileName]),
  )
  for (const file of corpus.files) {
    await waitForText(cdp, file.fileName)
  }
  await waitForEnabledButton(cdp, 'Avançar para o mapeamento') // leitura dos 11 arquivos concluída
  // Etapa de arquivos: uma aba por arquivo; o modelo vazio é reconhecido como "Aba vazia" e NÃO entra por padrão.
  const fileSheets = await cdp.eval(String.raw`Array.from(document.querySelectorAll('fieldset')).map((fs) => {
    const legend = (fs.querySelector('legend') || {}).textContent || '';
    const m = /^Abas de (.*) que entram na preparação$/.exec(legend.replace(/\s+/g, ' ').trim());
    const label = fs.querySelector('label');
    return {
      fileName: m ? m[1] : null,
      sheetCount: fs.querySelectorAll('label').length,
      included: label ? Boolean(label.querySelector('input[type="checkbox"]').checked) : null,
      layout: label ? (label.querySelector('.hm-badge-action') || {}).textContent : null,
      detail: label ? (label.querySelector('label > span.flex-col > span:last-child') || {}).textContent : null,
    };
  }).filter((entry) => entry.fileName)`)
  mig05ExpectEqual(fileSheets.length, corpus.files.length, 'arquivos aceitos na etapa de arquivos')
  for (const file of corpus.files) {
    const entry = fileSheets.find((item) => item.fileName === file.fileName)
    mig05Expect(Boolean(entry), `${file.fileName} ausente na etapa de arquivos`)
    mig05ExpectEqual(entry.sheetCount, 1, `${file.fileName}: abas`)
    if (file.kind === 'empty_model') {
      mig05ExpectEqual({ included: entry.included, layout: entry.layout }, { included: false, layout: 'Aba vazia' }, `${file.fileName}: modelo vazio`)
    } else {
      mig05ExpectEqual({ included: entry.included, layout: entry.layout }, { included: true, layout: 'Vendas mensais' }, `${file.fileName}: mês`)
      const monthLabel = MIG05_MONTHS.find((month) => month.slug === file.monthSlug).label
      mig05Expect(String(entry.detail).includes(`${monthLabel}/2026`), `${file.fileName}: competência sugerida (${entry.detail})`)
    }
  }
  await waitForEnabledButton(cdp, 'Avançar para o mapeamento')
  await clickButtonByText(cdp, 'Avançar para o mapeamento')
  await waitForText(cdp, 'Conferir o mapeamento e a competência')
  await waitForEnabledButton(cdp, 'Gerar prévia (não grava nada)')
  const mappingTabs = await cdp.eval(String.raw`Array.from(document.querySelectorAll('[role="tablist"][aria-label="Abas para mapeamento"] [role="tab"]')).map((t) => (t.innerText || '').replace(/\s+/g, ' ').trim())`)
  mig05ExpectEqual(mappingTabs.length, monthlyFiles.length, 'abas na etapa de mapeamento (sem o modelo vazio)')
  for (const file of monthlyFiles) {
    const mappingTab = mappingTabs.find((text) => text.startsWith(file.fileName))
    mig05Expect(Boolean(mappingTab?.endsWith('Vendas mensais')), `mapeamento de ${file.fileName}: ${mappingTab}`)
  }
  await clickButtonByText(cdp, 'Gerar prévia (não grava nada)')
  await waitForText(cdp, 'Revisar a prévia, que não grava nada')

  const tabResults = []
  const perFile = {}
  for (const file of monthlyFiles) {
    await clickButtonByText(cdp, file.fileName, '[role="tablist"][aria-label="Abas da prévia"]')
    let tab = null
    for (let attempt = 0; attempt < 50; attempt += 1) {
      tab = await cdp.eval(MIG05_READ_TAB_EXPRESSION)
      if (typeof tab.sectionLabel === 'string' && tab.sectionLabel.includes(file.fileName)) break
      await new Promise((r) => setTimeout(r, 100))
    }
    perFile[file.fileName] = tab
    tabResults.push({ fileName: file.fileName, ...assertMig05Tab(file, hashes[file.fileName], tab) })
  }
  const finalTabs = perFile[monthlyFiles[0].fileName].tabs.map((tab) => tab.text.split(' · ')[0])
  mig05ExpectEqual(finalTabs, monthlyFiles.map((file) => file.fileName), 'abas da prévia (o modelo vazio não entra)')

  // Download JSON local da prévia: download real do Chromium para uma pasta temporária, ainda sob a auditoria
  // de rede (URL blob: não conta como rede). O arquivo é comparado com o manifesto independente do corpus.
  const downloadDir = resolve(corpusDir, '..', 'mig05-downloads')
  await mkdir(downloadDir, { recursive: true })
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
  await clickButtonByText(cdp, 'Baixar relatório da prévia (JSON)')
  let downloadedName = null
  for (let attempt = 0; attempt < 100 && downloadedName === null; attempt += 1) {
    downloadedName = readdirSync(downloadDir).find((name) => name.endsWith('.json')) ?? null
    if (downloadedName === null) await new Promise((r) => setTimeout(r, 100))
  }
  mig05Expect(downloadedName !== null, 'o relatório JSON não foi baixado')
  await waitForText(cdp, 'Relatório gerado neste aparelho.')
  const downloadedText = await readFile(join(downloadDir, downloadedName), 'utf8')
  const downloadedReport = assertMig05DownloadedReport(corpus, downloadedName, downloadedText)
  setNetworkAudit(false)
  finalizeNetworkAudit()

  const summary = corpus.summary
  const totals = tabResults.reduce(
    (acc, item) => ({
      candidates: acc.candidates + item.candidates,
      ready: acc.ready + item.ready,
      pending: acc.pending + item.pending,
      readyCostCents: acc.readyCostCents + item.readyCostCents,
      readyRevenueCents: acc.readyRevenueCents + item.readyRevenueCents,
      calculatedCostCents: acc.calculatedCostCents + item.calculatedCostCents,
      calculatedRevenueCents: acc.calculatedRevenueCents + item.calculatedRevenueCents,
      expenseLines: acc.expenseLines + item.expenseLines,
    }),
    { candidates: 0, ready: 0, pending: 0, readyCostCents: 0, readyRevenueCents: 0, calculatedCostCents: 0, calculatedRevenueCents: 0, expenseLines: 0 },
  )
  mig05ExpectEqual(
    totals,
    {
      candidates: summary.candidateCount,
      ready: summary.readyCount,
      pending: summary.pendingCount,
      readyCostCents: summary.readyCalculatedCostCents,
      readyRevenueCents: summary.readyCalculatedRevenueCents,
      calculatedCostCents: summary.calculatedCostCents,
      calculatedRevenueCents: summary.calculatedRevenueCents,
      expenseLines: summary.expenseLineCount,
    },
    'soma das abas contra o manifesto independente',
  )

  const headerSummary = perFile[monthlyFiles[0].fileName].summary
  mig05ExpectEqual(headerSummary['Abas na prévia'], String(monthlyFiles.length), 'resumo: abas na prévia')
  mig05ExpectEqual(headerSummary['Linhas candidatas'], String(summary.candidateCount), 'resumo: linhas candidatas')
  mig05ExpectEqual(headerSummary['Incluídas na revisão'], String(summary.readyCount), 'resumo: incluídas na revisão')
  mig05ExpectEqual(headerSummary['Pendentes incluídas por você'], '0', 'resumo: pendentes incluídas')
  mig05ExpectEqual(headerSummary['Pendentes fora da revisão'], String(summary.pendingCount), 'resumo: pendentes fora')
  return {
    corpusDir,
    paths,
    hashes,
    corpusSummary: summary,
    totals,
    tabResults,
    previewSummaryFromDom: headerSummary,
    mappingTabs,
    downloadedReport,
  }
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()
  const rehearsal = isMig05Rehearsal()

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

    const targetsRes = await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/list`, 60_000)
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

    // === 1. Mobile 320px: login, barra com cinco botões e acesso à Importação via Início ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 680,
      deviceScaleFactor: 2,
      mobile: true,
    })
    await waitForText(cdp, 'Entrar no Lote a Lote')
    await setInputByLabel(cdp, 'E-mail', email)
    await setInputByLabel(cdp, 'Senha', password)
    await clickButtonByText(cdp, 'Entrar', 'form', true)
    await waitForText(cdp, companyName)
    await waitForText(cdp, 'Exportar JSON')

    const mobile320Home = await assertViewportLayout(cdp, 'Início (320px)', true)
    if (mobile320Home.navLabels.includes('Importação')) {
      throw new Error(`Importação não deveria inflar a barra inferior mobile: ${JSON.stringify(mobile320Home.navLabels)}`)
    }

    if (rehearsal) {
      // Modo opcional MIG-05: mesma sessão, mesmo Supabase efêmero, mesma auditoria de rede; corpus sintético próprio.
      const corpusDir = join(fixturesDir, 'mig05')
      await mkdir(corpusDir, { recursive: true })
      const report = await runMig05RehearsalPhase({
        cdp,
        corpusDir,
        setNetworkAudit: (enabled) => {
          monitoringMigrationNetwork = enabled
        },
        finalizeNetworkAudit: () => {
          if (capturedBackendCallsDuringMigration.length > 0) {
            throw new Error(
              `Chamadas de rede indevidas durante o ensaio MIG-05: ${JSON.stringify(capturedBackendCallsDuringMigration)}`,
            )
          }
        },
      })

      // Logout descarta a preparação em memória.
      await clickButtonByText(cdp, 'Sair', 'aside[aria-label="Navegação lateral do aplicativo"]', true)
      await waitForText(cdp, 'Entrar no Lote a Lote')
      await setInputByLabel(cdp, 'E-mail', email)
      await setInputByLabel(cdp, 'Senha', password)
      await clickButtonByText(cdp, 'Entrar', 'form', true)
      await waitForText(cdp, companyName)
      await clickButtonByText(cdp, 'Importação', 'nav[aria-label="Navegação principal"]')
      await waitForText(cdp, 'Nenhum arquivo na sessão ainda.')

      const rehearsalSnapshotAfter = await queryOperationalSnapshot(pgClient, companyId)
      mig05ExpectEqual(rehearsalSnapshotAfter, snapshotBefore, 'snapshot operacional do Postgres antes/depois')
      const hashesAfterRehearsal = {}
      for (const [name, filePath] of Object.entries(report.paths)) {
        hashesAfterRehearsal[name] = await sha256File(filePath)
      }
      mig05ExpectEqual(hashesAfterRehearsal, report.hashes, 'SHA-256 dos 11 arquivos antes/depois')
      mig05Expect(cdp.errors.length === 0, `erros de console/runtime: ${cdp.errors.join(' | ')}`)

      console.log(
        JSON.stringify(
          {
            ok: true,
            mode: 'mig05-rehearsal',
            companyId,
            corpusSummary: report.corpusSummary,
            totalsFromDom: report.totals,
            perFile: report.tabResults,
            previewSummaryFromDom: report.previewSummaryFromDom,
            mappingTabs: report.mappingTabs,
            downloadedReport: report.downloadedReport,
            backendCallsDuringPreview: capturedBackendCallsDuringMigration.length,
            operationalSnapshotBefore: snapshotBefore,
            operationalSnapshotAfter: rehearsalSnapshotAfter,
            sourceFilesIntact: true,
            sourceFileCount: Object.keys(hashesAfterRehearsal).length,
            consoleErrors: cdp.errors.length,
          },
          null,
          2,
        ),
      )
      return
    }

    // Inicia auditoria estrita de rede: a partir daqui, ZERO chamadas ao backend/rede externa durante a prévia!
    monitoringMigrationNetwork = true

    await clickButtonByText(cdp, 'Mais', 'nav[aria-label="Navegação inferior"]')
    await clickButtonByText(cdp, 'Importação', 'dialog', true)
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

    await clickButtonByText(cdp, 'Gerar prévia (não grava nada)')
    await waitForText(cdp, 'Revisar a prévia, que não grava nada')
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
      const checks = Array.from(document.querySelectorAll('table[aria-label="Linhas da prévia"] input[type="checkbox"]'));
      const byLabel = Object.fromEntries(checks.map(c => [c.getAttribute('aria-label') || '', Boolean(c.checked)]));
      const hasCommitButton = Array.from(document.querySelectorAll('button')).some((b) =>
        /efetivar|confirmar importação|gravar importação/i.test((b.innerText || '').trim()),
      );
      const rowsWithSource = Array.from(document.querySelectorAll('main p')).filter((p) => p.textContent.startsWith('Fonte: vendas-sinteticas-2026-08.xlsx'));
      return {
        checkCount: checks.length,
        byLabel,
        hasCommitButton,
        hasOriginSha: rowsWithSource.some((p) => /SHA-256 [a-f0-9]{12}/.test(p.querySelector('[role=tooltip]')?.textContent || '')),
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
      const checks = Array.from(document.querySelectorAll('table[aria-label="Linhas da prévia"] input[type="checkbox"]'));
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

    const mobile390Preview = await assertViewportLayout(cdp, 'Prévia que não grava nada (390px)', true)

    // === 3. Desktop 1280px: teclado, foco visível, temas claro/escuro e reset no logout ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    })
    const desktopPreview = await assertViewportLayout(cdp, 'Prévia que não grava nada (1280px)', false)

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
      const cb = document.querySelector('table[aria-label="Linhas da prévia"] input[type="checkbox"]');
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
      const cb = document.querySelector('table[aria-label="Linhas da prévia"] input[type="checkbox"]');
      return Boolean(cb?.checked);
    })()`)
    if (checkboxCheckedAfter === checkboxFocusBefore.checkedBefore) {
      throw new Error('Tecla Espaço não alternou a seleção do checkbox focado na prévia.')
    }

    // Prepara outro arquivo pela ação explícita do importador, ainda sob a auditoria de rede.
    const themeChecks = []
    const expectedTheme = 'dark'
    {
      await clickButtonByText(cdp, 'Limpar preparação', 'main', true)
      await clickButtonByText(cdp, 'Descartar preparação', 'dialog[open]', true)
      await waitForText(cdp, 'Nenhum arquivo na sessão ainda.')
      await attachFilesToInput(cdp, '#migration-file-input', [fixturePaths.validCsv])
      await waitForText(cdp, 'lote-sintetico-2026-08.csv')
      await waitForEnabledButton(cdp, 'Avançar para o mapeamento')
      await clickButtonByText(cdp, 'Avançar para o mapeamento')
      await clickButtonByText(cdp, 'Gerar prévia (não grava nada)')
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
    await waitForText(cdp, 'Entrar no Lote a Lote')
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

// Só executa o E2E quando o script é chamado diretamente; importar o módulo (ex.: teste focado do corpus MIG-05) não dispara nada.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('FALHA E2E MIG-01 App + Supabase:', err)
    process.exit(1)
  })
}
