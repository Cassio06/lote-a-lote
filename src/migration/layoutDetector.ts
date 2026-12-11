import { parseLegacyBusinessDate, type LegacyBusinessDate } from '../domain/contracts'
import type {
  DetectedLayoutKind,
  DetectedSheetProfile,
  ImportTargetMode,
  RawParsedFile,
  RawParsedSheet,
  RawSheetRow,
  SalesColumnMapping,
  StockColumnMapping,
} from './types'
import { indexToColLetter } from './xlsxReader'

export function normalizeTextToken(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

const MONTH_NAME_MAP: Readonly<Record<string, number>> = {
  janeiro: 1,
  jan: 1,
  fevereiro: 2,
  fev: 2,
  marco: 3,
  mar: 3,
  abril: 4,
  abr: 4,
  maio: 5,
  mai: 5,
  junho: 6,
  jun: 6,
  julho: 7,
  jul: 7,
  agosto: 8,
  ago: 8,
  setembro: 9,
  set: 9,
  outubro: 10,
  out: 10,
  novembro: 11,
  nov: 11,
  dezembro: 12,
  dez: 12,
}

const MONTH_LABELS_PT_BR: readonly string[] = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
]

export function formatCompetencePeriod(date: LegacyBusinessDate): string {
  if (date.precision === 'unknown') {
    return 'Competência ausente'
  }
  if (date.precision === 'exact_date') {
    const [year, month, day] = date.businessDate.split('-')
    return `${day}/${month}/${year}`
  }
  const monthName = MONTH_LABELS_PT_BR[date.competenceMonth - 1] ?? String(date.competenceMonth)
  const mm = String(date.competenceMonth).padStart(2, '0')
  return `${monthName}/${date.competenceYear} (${mm}/${date.competenceYear} · somente mês)`
}

function tryExtractMonthYearFromText(text: string): { readonly year: number; readonly month: number } | null {
  const normalized = normalizeTextToken(text)
  if (normalized.length === 0) {
    return null
  }

  // 1. Nome do mês + ano (ex.: "marco 2026", "lucro_dezembro_2026", "out/2026", "mar-2026")
  const monthNamesPattern = Object.keys(MONTH_NAME_MAP).join('|')
  const nameYearRegex = new RegExp(
    `(?:^|[^a-z])(${monthNamesPattern})(?:[^a-z0-9]+(?:de[^a-z0-9]+)?)(20\\d{2}|19\\d{2})(?:$|[^0-9])`,
  )
  const nameYearMatch = nameYearRegex.exec(normalized)
  if (nameYearMatch) {
    const month = MONTH_NAME_MAP[nameYearMatch[1]!]
    const year = Number.parseInt(nameYearMatch[2]!, 10)
    if (month && year >= 1970 && year <= 2100) {
      return { year, month }
    }
  }

  // 2. Ano + nome do mês (ex.: "2026_marco")
  const yearNameRegex = new RegExp(
    `(?:^|[^0-9])(20\\d{2}|19\\d{2})[^a-z0-9]+(${monthNamesPattern})(?:$|[^a-z])`,
  )
  const yearNameMatch = yearNameRegex.exec(normalized)
  if (yearNameMatch) {
    const year = Number.parseInt(yearNameMatch[1]!, 10)
    const month = MONTH_NAME_MAP[yearNameMatch[2]!]
    if (month && year >= 1970 && year <= 2100) {
      return { year, month }
    }
  }

  // 3. YYYY-MM ou YYYY_MM ou YYYY/MM (sem confundir com timestamp longo)
  const isoYmMatch = /(?:^|[^0-9])(20\d{2}|19\d{2})[-_/](\d{2})(?:$|[^0-9])/.exec(normalized)
  if (isoYmMatch) {
    const year = Number.parseInt(isoYmMatch[1]!, 10)
    const month = Number.parseInt(isoYmMatch[2]!, 10)
    if (year >= 1970 && year <= 2100 && month >= 1 && month <= 12) {
      return { year, month }
    }
  }

  // 4. MM-YYYY ou MM/YYYY ou MM_YYYY
  const brMyMatch = /(?:^|[^0-9])(\d{2})[-_/](20\d{2}|19\d{2})(?:$|[^0-9])/.exec(normalized)
  if (brMyMatch) {
    const month = Number.parseInt(brMyMatch[1]!, 10)
    const year = Number.parseInt(brMyMatch[2]!, 10)
    if (year >= 1970 && year <= 2100 && month >= 1 && month <= 12) {
      return { year, month }
    }
  }

  return null
}

export function suggestCompetenceForSheet(
  fileName: string,
  sheet: RawParsedSheet,
): {
  readonly competence: LegacyBusinessDate
  readonly source: 'file_name' | 'sheet_content' | 'none'
} {
  const fromFileName = tryExtractMonthYearFromText(fileName)
  if (fromFileName) {
    return {
      competence: parseLegacyBusinessDate({
        precision: 'month_only',
        competenceYear: fromFileName.year,
        competenceMonth: fromFileName.month,
      }),
      source: 'file_name',
    }
  }

  const fromSheetName = tryExtractMonthYearFromText(sheet.name)
  if (fromSheetName) {
    return {
      competence: parseLegacyBusinessDate({
        precision: 'month_only',
        competenceYear: fromSheetName.year,
        competenceMonth: fromSheetName.month,
      }),
      source: 'sheet_content',
    }
  }

  // Verifica apenas as 6 primeiras linhas (títulos/subtítulos da planilha)
  for (const row of sheet.rows.slice(0, 6)) {
    const joined = Object.values(row.cells)
      .map((cell) => cell.displayText)
      .join(' ')
    const fromRow = tryExtractMonthYearFromText(joined)
    if (fromRow) {
      return {
        competence: parseLegacyBusinessDate({
          precision: 'month_only',
          competenceYear: fromRow.year,
          competenceMonth: fromRow.month,
        }),
        source: 'sheet_content',
      }
    }
  }

  return {
    competence: parseLegacyBusinessDate({ precision: 'unknown' }),
    source: 'none',
  }
}

const STRICT_SUBTOTAL_CONTROL_REGEX =
  /^(?:sub[\s-]*total|total\s+parcial)(?:\s*[:(-].*|\s+(?:geral|vendas|de\s+vendas|do\s+mes|mensal|custos?|receitas?|itens|produtos|bruto|liquido))?$/

const STRICT_TOTAL_CONTROL_REGEX =
  /^(?:total|totais|sub[\s-]*total)(?:\s*[:(-].*|\s+(?:geral|gerais|parcial|parciais|vendas|de\s+vendas|do\s+mes|mensal|custos?|receitas?|itens|produtos|bruto|liquido|despesas?|variaveis))?$/

export function isSubtotalControlText(normalized: string): boolean {
  return STRICT_SUBTOTAL_CONTROL_REGEX.test(normalized)
}

export function isTotalControlText(normalized: string): boolean {
  return STRICT_TOTAL_CONTROL_REGEX.test(normalized)
}

export interface TotalControlRowContext {
  readonly labelCol?: number | null
  readonly unitCostCol?: number | null
  readonly unitSalePriceCol?: number | null
  readonly quantityCol?: number | null
}

/**
 * Determina se uma linha representa um controle de TOTAL/SUBTOTAL, evitando
 * classificar erroneamente produtos iniciados por "Total" (ex.: "Total Armor 650W").
 */
export function isTotalControlRow(
  row: RawSheetRow,
  context: TotalControlRowContext = {},
): boolean {
  const orderedCells = Object.values(row.cells).sort((a, b) => a.colIndex - b.colIndex)
  if (orderedCells.length === 0) {
    return false
  }

  const labelCell =
    context.labelCol !== undefined && context.labelCol !== null
      ? row.cells[context.labelCol]
      : orderedCells.find((cell) => {
          const t = cell.displayText.trim()
          return t.length > 0 && !/^\d+(?:[.,]\d+)?$/.test(t) && !t.endsWith('%')
        })

  const labelToken = labelCell ? normalizeTextToken(labelCell.displayText) : ''

  // Se houver texto de produto na coluna de produto junto com custo unitário/preço unitário,
  // só aceita como controle se o rótulo for estritamente palavra-chave de controle.
  const hasUnitCost =
    context.unitCostCol !== undefined &&
    context.unitCostCol !== null &&
    Boolean(row.cells[context.unitCostCol]?.displayText.trim())
  const hasUnitPrice =
    context.unitSalePriceCol !== undefined &&
    context.unitSalePriceCol !== null &&
    Boolean(row.cells[context.unitSalePriceCol]?.displayText.trim())
  const hasQty =
    context.quantityCol !== undefined &&
    context.quantityCol !== null &&
    Boolean(row.cells[context.quantityCol]?.displayText.trim())

  const isExactStandaloneTotal =
    labelToken === 'total' ||
    labelToken === 'total:' ||
    labelToken === 'totais' ||
    labelToken === 'total geral' ||
    labelToken === 'subtotal' ||
    labelToken === 'sub-total' ||
    labelToken === 'sub total' ||
    labelToken === 'total parcial'

  if (hasUnitCost && (hasUnitPrice || hasQty) && !isExactStandaloneTotal) {
    return false
  }

  if (labelToken.length > 0 && isTotalControlText(labelToken)) {
    return true
  }

  // Fallback para planilhas em que "TOTAL" fica na coluna A à esquerda da coluna B de produto
  if (context.labelCol !== undefined && context.labelCol !== null) {
    for (const cell of orderedCells) {
      if (cell.colIndex <= context.labelCol) {
        const token = normalizeTextToken(cell.displayText)
        if (isTotalControlText(token)) {
          return true
        }
      }
    }
  }

  return false
}

export function isFinalReportControlText(normalized: string): boolean {
  return (
    normalized.includes('relatorio final') ||
    normalized.includes('resumo final') ||
    normalized.includes('resultado final') ||
    normalized.includes('lucro liquido') ||
    normalized.includes('lucro final')
  )
}

export function isExpenseSectionHeaderText(normalized: string): boolean {
  return (
    normalized.includes('custos variaveis') ||
    normalized.includes('custo variavel') ||
    normalized.includes('despesas variaveis') ||
    normalized.includes('despesas da venda') ||
    normalized.includes('despesas operacionais')
  )
}

function getRowNormalizedTexts(row: RawSheetRow): readonly string[] {
  return Object.values(row.cells).map((cell) => normalizeTextToken(cell.displayText))
}

function detectPatrimonyLayout(fileName: string, sheet: RawParsedSheet): boolean {
  const sheetToken = normalizeTextToken(sheet.name)
  const fileToken = normalizeTextToken(fileName)
  if (
    sheetToken.includes('historico mensal') ||
    sheetToken.includes('matriz por categorias') ||
    sheetToken.includes('guia & metas') ||
    sheetToken.includes('guia e metas') ||
    sheetToken.includes('patrimonio')
  ) {
    return true
  }

  let patrimonySignals = 0
  if (fileToken.includes('patrimonio')) {
    patrimonySignals += 1
  }

  for (const row of sheet.rows.slice(0, 15)) {
    const joined = getRowNormalizedTexts(row).join(' | ')
    if (joined.includes('dinheiro + estoque') || joined.includes('dinheiro+estoque')) {
      patrimonySignals += 2
    }
    if (joined.includes('outros bens')) {
      patrimonySignals += 1
    }
    if (joined.includes('computador') && joined.includes('notebook') && joined.includes('celular')) {
      patrimonySignals += 2
    }
    if (joined.includes('patrimonio total') || joined.includes('evolucao patrimonial')) {
      patrimonySignals += 2
    }
  }

  return patrimonySignals >= 2
}

interface SalesHeaderCandidate {
  readonly score: number
  readonly mapping: SalesColumnMapping
}

function matchSalesHeaderRow(row: RawSheetRow): SalesHeaderCandidate | null {
  let productCol: number | null = null
  let unitCostCol: number | null = null
  let quantityCol: number | null = null
  let totalCostCol: number | null = null
  let unitSalePriceCol: number | null = null
  let totalSalePriceCol: number | null = null
  let score = 0

  for (const cell of Object.values(row.cells)) {
    const token = normalizeTextToken(cell.displayText)
    if (token.length === 0) {
      continue
    }

    if (
      productCol === null &&
      (token.includes('produto') ||
        token.includes('descricao') ||
        token.includes('item vendido') ||
        token === 'item' ||
        token === 'peca') &&
      !token.includes('custo') &&
      !token.includes('preco') &&
      !token.includes('valor')
    ) {
      productCol = cell.colIndex
      score += 3
      continue
    }

    if (
      quantityCol === null &&
      (token.includes('quantidade') || token === 'qtd' || token === 'qtde' || token.startsWith('qtd '))
    ) {
      quantityCol = cell.colIndex
      score += 3
      continue
    }

    if (
      totalCostCol === null &&
      (token.includes('custo') || token.includes('cmv')) &&
      (token.includes('total') || token.includes('por item'))
    ) {
      totalCostCol = cell.colIndex
      score += 2
      continue
    }

    if (
      unitCostCol === null &&
      (token.includes('custo') || token.includes('cmv')) &&
      !token.includes('total') &&
      !token.includes('variavel') &&
      !token.includes('variaveis')
    ) {
      unitCostCol = cell.colIndex
      score += 3
      continue
    }

    if (
      totalSalePriceCol === null &&
      (token.includes('preco') || token.includes('valor') || token.includes('receita') || token.includes('venda')) &&
      (token.includes('por item') || token.includes('total') || token.includes('receita')) &&
      !token.includes('custo') &&
      !token.includes('unit')
    ) {
      totalSalePriceCol = cell.colIndex
      score += 2
      continue
    }

    if (
      unitSalePriceCol === null &&
      (token.includes('preco') || token.includes('valor')) &&
      (token.includes('venda') || token.includes('unit')) &&
      !token.includes('anunciado') &&
      !token.includes('listado') &&
      !token.includes('total') &&
      !token.includes('por item')
    ) {
      unitSalePriceCol = cell.colIndex
      score += 3
    }
  }

  const matchedCoreFields = [
    unitCostCol,
    quantityCol,
    unitSalePriceCol,
    totalCostCol,
    totalSalePriceCol,
  ].filter((col) => col !== null).length

  if (productCol === null || matchedCoreFields < 2) {
    return null
  }

  return {
    score,
    mapping: {
      headerRowNumber: row.rowNumber,
      productCol,
      unitCostCol,
      quantityCol,
      totalCostCol,
      unitSalePriceCol,
      totalSalePriceCol,
    },
  }
}

interface StockHeaderCandidate {
  readonly score: number
  readonly stockSpecificSignals: number
  readonly mapping: StockColumnMapping
}

function matchStockHeaderRow(row: RawSheetRow): StockHeaderCandidate | null {
  let productCol: number | null = null
  let quantityCol: number | null = null
  let unitCostCol: number | null = null
  let listedPriceCol: number | null = null
  let categoryCol: number | null = null
  let conditionCol: number | null = null
  let statusCol: number | null = null
  let entryDateCol: number | null = null
  let notesCol: number | null = null
  let score = 0
  let stockSpecificSignals = 0

  for (const cell of Object.values(row.cells)) {
    const token = normalizeTextToken(cell.displayText)
    if (token.length === 0) {
      continue
    }

    if (
      productCol === null &&
      (token.includes('produto') ||
        token.includes('titulo') ||
        token.includes('descricao') ||
        token === 'item' ||
        token === 'peca' ||
        token === 'modelo') &&
      !token.includes('custo') &&
      !token.includes('preco')
    ) {
      productCol = cell.colIndex
      score += 3
      continue
    }

    if (categoryCol === null && (token.includes('categoria') || token === 'tipo')) {
      categoryCol = cell.colIndex
      score += 2
      stockSpecificSignals += 1
      continue
    }

    if (
      conditionCol === null &&
      (token.includes('condicao') || token.includes('estado fisico') || token.includes('conservacao'))
    ) {
      conditionCol = cell.colIndex
      score += 2
      stockSpecificSignals += 1
      continue
    }

    if (
      statusCol === null &&
      (token === 'status' || token.includes('situacao') || token.includes('disponibilidade'))
    ) {
      statusCol = cell.colIndex
      score += 2
      stockSpecificSignals += 1
      continue
    }

    if (
      listedPriceCol === null &&
      (token.includes('preco anunciado') ||
        token.includes('valor anunciado') ||
        token.includes('preco listado') ||
        token.includes('anuncio'))
    ) {
      listedPriceCol = cell.colIndex
      score += 3
      stockSpecificSignals += 1
      continue
    }

    if (
      entryDateCol === null &&
      (token.includes('data de entrada') ||
        token.includes('data entrada') ||
        token === 'entrada' ||
        token.includes('data compra') ||
        token.includes('data aquisicao'))
    ) {
      entryDateCol = cell.colIndex
      score += 2
      stockSpecificSignals += 1
      continue
    }

    if (
      quantityCol === null &&
      (token.includes('quantidade') || token === 'qtd' || token === 'qtde')
    ) {
      quantityCol = cell.colIndex
      score += 2
      continue
    }

    if (
      unitCostCol === null &&
      (token.includes('custo') || token.includes('valor pago')) &&
      !token.includes('total')
    ) {
      unitCostCol = cell.colIndex
      score += 2
      continue
    }

    if (
      notesCol === null &&
      (token.includes('observacao') || token.includes('observacoes') || token === 'notas' || token === 'obs')
    ) {
      notesCol = cell.colIndex
      score += 1
    }
  }

  if (productCol === null || stockSpecificSignals === 0) {
    return null
  }

  return {
    score,
    stockSpecificSignals,
    mapping: {
      headerRowNumber: row.rowNumber,
      productCol,
      quantityCol,
      unitCostCol,
      listedPriceCol,
      categoryCol,
      conditionCol,
      statusCol,
      entryDateCol,
      notesCol,
    },
  }
}

export function extractHeaderLabelsForRow(
  sheet: RawParsedSheet,
  headerRowNumber: number | null,
): readonly { readonly colIndex: number; readonly colLetter: string; readonly label: string }[] {
  const headerRow =
    headerRowNumber !== null
      ? sheet.rows.find((r) => r.rowNumber === headerRowNumber)
      : sheet.rows[0]

  const maxCol = Math.max(sheet.maxColumnCount, headerRow ? headerRow.maxColIndex + 1 : 0)
  const labels: { readonly colIndex: number; readonly colLetter: string; readonly label: string }[] = []

  for (let c = 0; c < maxCol; c += 1) {
    const cell = headerRow?.cells[c]
    const colLetter = indexToColLetter(c)
    const rawLabel = cell?.displayText.trim() ?? ''
    labels.push({
      colIndex: c,
      colLetter,
      label: rawLabel.length > 0 ? `${colLetter} — ${rawLabel}` : `Coluna ${colLetter}`,
    })
  }

  return labels
}

function createEmptySalesMapping(headerRowNumber: number | null): SalesColumnMapping {
  return {
    headerRowNumber,
    productCol: null,
    unitCostCol: null,
    quantityCol: null,
    totalCostCol: null,
    unitSalePriceCol: null,
    totalSalePriceCol: null,
  }
}

function createEmptyStockMapping(headerRowNumber: number | null): StockColumnMapping {
  return {
    headerRowNumber,
    productCol: null,
    quantityCol: null,
    unitCostCol: null,
    listedPriceCol: null,
    categoryCol: null,
    conditionCol: null,
    statusCol: null,
    entryDateCol: null,
    notesCol: null,
  }
}

function checkIsBlankSalesTemplate(sheet: RawParsedSheet, mapping: SalesColumnMapping): boolean {
  if (mapping.headerRowNumber === null) {
    return false
  }
  const inputCols = [
    mapping.productCol,
    mapping.unitCostCol,
    mapping.quantityCol,
    mapping.unitSalePriceCol,
  ].filter((c): c is number => c !== null)

  for (const row of sheet.rows) {
    if (row.rowNumber <= mapping.headerRowNumber) {
      continue
    }
    const tokens = getRowNormalizedTexts(row)
    if (tokens.some((t) => isFinalReportControlText(t) || isExpenseSectionHeaderText(t))) {
      break
    }
    if (
      isTotalControlRow(row, {
        labelCol: mapping.productCol,
        unitCostCol: mapping.unitCostCol,
        unitSalePriceCol: mapping.unitSalePriceCol,
        quantityCol: mapping.quantityCol,
      })
    ) {
      const labelCell =
        mapping.productCol !== null ? row.cells[mapping.productCol] : Object.values(row.cells)[0]
      const labelToken = labelCell ? normalizeTextToken(labelCell.displayText) : ''
      if (isSubtotalControlText(labelToken)) {
        continue
      }
      break
    }

    const hasInputData = inputCols.some((col) => {
      const cell = row.cells[col]
      return cell !== undefined && cell.displayText.trim().length > 0
    })
    if (hasInputData) {
      return false
    }

    // Verifica se há número direto (não fórmula zerada) nas colunas de total
    for (const totalCol of [mapping.totalCostCol, mapping.totalSalePriceCol]) {
      if (totalCol === null) {
        continue
      }
      const cell = row.cells[totalCol]
      if (!cell) {
        continue
      }
      if (!cell.hasFormula && cell.displayText.trim().length > 0) {
        return false
      }
      if (cell.hasFormula && cell.cachedValue !== null && cell.cachedValue !== 0 && cell.cachedValue !== '0') {
        return false
      }
    }
  }

  return true
}

/**
 * Inspeciona semanticamente uma aba de planilha (.xlsx ou .csv) para identificar
 * layout (vendas mensais, estoque inicial, patrimônio opcional, tabular personalizado ou vazia),
 * cabeçalhos, linhas de controle (TOTAL/RELATÓRIO FINAL) e competência sugerida.
 */
export function detectSheetProfile(file: RawParsedFile, sheet: RawParsedSheet): DetectedSheetProfile {
  const { competence, source: competenceSource } = suggestCompetenceForSheet(file.fileName, sheet)

  if (!sheet.hasAnyContent || sheet.rows.length === 0) {
    return {
      sheetName: sheet.name,
      sheetIndex: sheet.sheetIndex,
      isHidden: sheet.isHidden,
      layoutKind: 'empty_sheet',
      layoutLabel: 'Planilha vazia',
      layoutReason: 'A aba está íntegra, mas não contém células preenchidas.',
      suggestedTargetMode: null,
      requiresExplicitMapping: false,
      isEmptyTemplate: true,
      headerRowNumber: null,
      headerLabels: [],
      totalRowNumbers: [],
      finalReportRowNumbers: [],
      suggestedCompetence: competence,
      suggestedCompetenceSource: competenceSource,
      salesMapping: createEmptySalesMapping(null),
      stockMapping: createEmptyStockMapping(null),
    }
  }

  // 1. Patrimônio opcional (segue MIG-04)
  if (detectPatrimonyLayout(file.fileName, sheet)) {
    const firstRow = sheet.rows[0]?.rowNumber ?? null
    return {
      sheetName: sheet.name,
      sheetIndex: sheet.sheetIndex,
      isHidden: sheet.isHidden,
      layoutKind: 'patrimony_optional',
      layoutLabel: 'Patrimônio histórico (opcional · MIG-04)',
      layoutReason:
        'Estrutura patrimonial detectada (ex.: Histórico Mensal / Matriz por Categorias). A importação patrimonial opcional segue em MIG-04 (D-17/D-23) e permanece separada de vendas e estoque.',
      suggestedTargetMode: null,
      requiresExplicitMapping: false,
      isEmptyTemplate: false,
      headerRowNumber: firstRow,
      headerLabels: extractHeaderLabelsForRow(sheet, firstRow),
      totalRowNumbers: [],
      finalReportRowNumbers: [],
      suggestedCompetence: competence,
      suggestedCompetenceSource: competenceSource,
      salesMapping: createEmptySalesMapping(firstRow),
      stockMapping: createEmptyStockMapping(firstRow),
    }
  }

  // 2. Busca semântica de cabeçalhos nas primeiras 25 linhas
  let bestSales: SalesHeaderCandidate | null = null
  let bestStock: StockHeaderCandidate | null = null
  const scanRows = sheet.rows.slice(0, 25)

  for (const row of scanRows) {
    const salesCandidate = matchSalesHeaderRow(row)
    if (salesCandidate && (!bestSales || salesCandidate.score > bestSales.score)) {
      bestSales = salesCandidate
    }
    const stockCandidate = matchStockHeaderRow(row)
    if (stockCandidate && (!bestStock || stockCandidate.score > bestStock.score)) {
      bestStock = stockCandidate
    }
  }

  // Varre linhas de controle (TOTAL / RELATÓRIO FINAL) em toda a aba
  const totalRowNumbers: number[] = []
  const finalReportRowNumbers: number[] = []
  const controlRowCtx: TotalControlRowContext = {
    labelCol: bestSales?.mapping.productCol ?? bestStock?.mapping.productCol ?? null,
    unitCostCol: bestSales?.mapping.unitCostCol ?? bestStock?.mapping.unitCostCol ?? null,
    unitSalePriceCol: bestSales?.mapping.unitSalePriceCol ?? bestStock?.mapping.listedPriceCol ?? null,
    quantityCol: bestSales?.mapping.quantityCol ?? bestStock?.mapping.quantityCol ?? null,
  }
  for (const row of sheet.rows) {
    const tokens = getRowNormalizedTexts(row)
    if (tokens.some(isFinalReportControlText)) {
      finalReportRowNumbers.push(row.rowNumber)
    } else if (isTotalControlRow(row, controlRowCtx)) {
      totalRowNumbers.push(row.rowNumber)
    }
  }

  const fileOrSheetHintsStock =
    normalizeTextToken(file.fileName).includes('estoque') ||
    normalizeTextToken(sheet.name).includes('estoque')

  const preferStock =
    bestStock !== null &&
    (bestSales === null ||
      bestStock.stockSpecificSignals >= 2 ||
      (fileOrSheetHintsStock && bestStock.stockSpecificSignals >= 1))

  if (preferStock && bestStock) {
    const headerRowNum = bestStock.mapping.headerRowNumber
    const hasDataBelowHeader = sheet.rows.some((r) => headerRowNum !== null && r.rowNumber > headerRowNum)
    return {
      sheetName: sheet.name,
      sheetIndex: sheet.sheetIndex,
      isHidden: sheet.isHidden,
      layoutKind: hasDataBelowHeader ? 'initial_stock' : 'empty_sheet',
      layoutLabel: hasDataBelowHeader ? 'Estoque inicial' : 'Planilha vazia (somente cabeçalho)',
      layoutReason: hasDataBelowHeader
        ? `Cabeçalho de estoque inicial detectado na linha ${headerRowNum}. Confirme o mapeamento de colunas antes de gerar a prévia.`
        : `Cabeçalho de estoque detectado na linha ${headerRowNum}, porém sem linhas preenchidas abaixo.`,
      suggestedTargetMode: 'initial_stock',
      requiresExplicitMapping: true,
      isEmptyTemplate: !hasDataBelowHeader,
      headerRowNumber: headerRowNum,
      headerLabels: extractHeaderLabelsForRow(sheet, headerRowNum),
      totalRowNumbers,
      finalReportRowNumbers,
      suggestedCompetence: competence,
      suggestedCompetenceSource: competenceSource,
      salesMapping: bestSales?.mapping ?? createEmptySalesMapping(headerRowNum),
      stockMapping: bestStock.mapping,
    }
  }

  if (bestSales) {
    const headerRowNum = bestSales.mapping.headerRowNumber
    const isEmptyTemplate = checkIsBlankSalesTemplate(sheet, bestSales.mapping)
    const isCsv = file.extension === '.csv'
    const layoutKind: DetectedLayoutKind = isEmptyTemplate ? 'empty_sheet' : 'monthly_sales'

    return {
      sheetName: sheet.name,
      sheetIndex: sheet.sheetIndex,
      isHidden: sheet.isHidden,
      layoutKind,
      layoutLabel: isEmptyTemplate
        ? 'Planilha vazia / modelo sem registros'
        : 'Layout mensal de vendas históricas',
      layoutReason: isEmptyTemplate
        ? `Cabeçalho de vendas identificado na linha ${headerRowNum}, mas sem registros preenchidos (apenas modelo ou fórmulas zeradas).`
        : `Cabeçalho semântico de vendas identificado na linha ${headerRowNum}${totalRowNumbers.length > 0 ? ` e controle TOTAL na(s) linha(s) ${totalRowNumbers.join(', ')}` : ''}.`,
      suggestedTargetMode: 'historical_sales',
      requiresExplicitMapping: isCsv,
      isEmptyTemplate,
      headerRowNumber: headerRowNum,
      headerLabels: extractHeaderLabelsForRow(sheet, headerRowNum),
      totalRowNumbers,
      finalReportRowNumbers,
      suggestedCompetence: competence,
      suggestedCompetenceSource: competenceSource,
      salesMapping: bestSales.mapping,
      stockMapping: bestStock?.mapping ?? createEmptyStockMapping(headerRowNum),
    }
  }

  // Fallback: formato tabular personalizado (exige mapeamento explícito)
  const fallbackHeaderRow = sheet.rows[0]?.rowNumber ?? null
  const defaultTarget: ImportTargetMode = fileOrSheetHintsStock ? 'initial_stock' : 'historical_sales'
  return {
    sheetName: sheet.name,
    sheetIndex: sheet.sheetIndex,
    isHidden: sheet.isHidden,
    layoutKind: 'custom_tabular',
    layoutLabel: 'Formato compatível com mapeamento explícito',
    layoutReason:
      'Cabeçalho fora do padrão mensal conhecido. Defina explicitamente o mapeamento de colunas antes de gerar a prévia.',
    suggestedTargetMode: defaultTarget,
    requiresExplicitMapping: true,
    isEmptyTemplate: sheet.rows.length <= 1,
    headerRowNumber: fallbackHeaderRow,
    headerLabels: extractHeaderLabelsForRow(sheet, fallbackHeaderRow),
    totalRowNumbers,
    finalReportRowNumbers,
    suggestedCompetence: competence,
    suggestedCompetenceSource: competenceSource,
    salesMapping: createEmptySalesMapping(fallbackHeaderRow),
    stockMapping: createEmptyStockMapping(fallbackHeaderRow),
  }
}
