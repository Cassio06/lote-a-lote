import {
  parseLegacyBusinessDate,
  parseMoneyCents,
  type AggregateMoneyCents,
  type LegacyBusinessDate,
  type MoneyCents,
} from '../domain/contracts'
import { formatBrlCents } from '../domain/acquisitions'
import {
  isExpenseSectionHeaderText,
  isFinalReportControlText,
  isSubtotalControlText,
  isTotalControlRow,
  normalizeTextToken,
} from './layoutDetector'
import {
  DEFAULT_MIGRATION_LIMITS,
  MIGRATION_MAPPING_VERSION,
  type MigrationLimits,
} from './limits'
import {
  calculatePercentOfCents,
  formatPtBrPercent,
  parsePtBrMoneyCell,
  parsePtBrPercentCell,
  parseQuantityCell,
} from './ptBrMoney'
import type {
  ControlRowSummary,
  DetectedSheetProfile,
  ExcludedRowSummary,
  ExpenseConferenceRow,
  ImportTargetMode,
  InformedAmountSource,
  PreparedProvenance,
  PreparedSalesRow,
  PreparedSheetPreview,
  PreparedStockRow,
  RawParsedFile,
  RawParsedSheet,
  RawSheetCell,
  RawSheetRow,
  RowClassificationKind,
  RowIssue,
  SalesColumnMapping,
  SheetReconciliationTotals,
  SheetRowClassificationLedger,
  StockColumnMapping,
} from './types'

export interface BuildSheetPreviewOptions {
  readonly targetMode: ImportTargetMode
  readonly salesMapping?: SalesColumnMapping
  readonly stockMapping?: StockColumnMapping
  readonly competenceOverride?: LegacyBusinessDate | null
  readonly limits?: MigrationLimits
}

const EXPENSE_LABEL_KEYWORDS: readonly string[] = [
  'comissao',
  'imposto',
  'impostos',
  'frete',
  'taxa',
  'taxas',
  'embalagem',
  'tarifa',
  'anuncio',
  'maquininha',
  'outros',
  'despesa',
  'despesas',
  'envio',
  'custo variavel',
]

const EXPENSE_SUBHEADER_LABELS: ReadonlySet<string> = new Set([
  'descricao',
  'despesa',
  'tipo',
  'percentual',
  'valor',
])

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER)

export function buildSheetKey(fileId: string, sheetIndex: number): string {
  return `${fileId}::s${sheetIndex}`
}

export function buildStableOriginKey(
  contentSha256: string,
  sheetIndex: number,
  rowNumber: number,
  mappingVersion: string = MIGRATION_MAPPING_VERSION,
): string {
  return `${contentSha256}::s${sheetIndex}::r${rowNumber}::${mappingVersion}`
}

function createEmptyCountsByKind(): Record<RowClassificationKind, number> {
  return {
    pre_header_title: 0,
    header: 0,
    data_sales: 0,
    data_stock: 0,
    control_total: 0,
    control_subtotal: 0,
    control_final_report: 0,
    control_section_header: 0,
    expense_conference: 0,
    empty_template: 0,
    ignored_after_total: 0,
    ignored_other: 0,
  }
}

function buildRowPreviewText(row: RawSheetRow): string {
  const joined = Object.values(row.cells)
    .sort((a, b) => a.colIndex - b.colIndex)
    .map((cell) => cell.displayText.trim())
    .filter(Boolean)
    .join(' · ')
  return joined.length > 160 ? `${joined.slice(0, 157)}...` : joined
}

function safeBigIntToMoneyCents(value: bigint): MoneyCents | null {
  if (value > MAX_SAFE_BIGINT || value < MIN_SAFE_BIGINT) {
    return null
  }
  return parseMoneyCents(Number(value), { allowNegative: true })
}

function safeMultiplyCents(
  unitCents: MoneyCents,
  quantity: number,
): { readonly ok: true; readonly cents: MoneyCents } | { readonly ok: false } {
  const product = BigInt(unitCents) * BigInt(quantity)
  const converted = safeBigIntToMoneyCents(product)
  if (converted === null) {
    return { ok: false }
  }
  return { ok: true, cents: converted }
}

function safeSubtractCents(a: MoneyCents, b: MoneyCents): MoneyCents | null {
  return safeBigIntToMoneyCents(BigInt(a) - BigInt(b))
}

function isNumericOnlyString(value: string): boolean {
  return /^\d+(?:[.,]\d+)?$/.test(value.trim())
}

function getRowTexts(row: RawSheetRow): readonly string[] {
  return Object.values(row.cells).map((cell) => normalizeTextToken(cell.displayText))
}

function findRowPrimaryLabel(row: RawSheetRow): string {
  const ordered = Object.values(row.cells).sort((a, b) => a.colIndex - b.colIndex)
  for (const cell of ordered) {
    const trimmed = cell.displayText.trim()
    if (trimmed.length > 0 && !isNumericOnlyString(trimmed) && !trimmed.endsWith('%')) {
      return trimmed
    }
  }
  return ordered[0]?.displayText.trim() ?? ''
}

function excelSerialToIsoDate(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 100_000) {
    return null
  }
  const wholeDays = Math.floor(serial)
  // Sistema 1900 do Excel possui bug histórico do ano bissexto 1900 (dia 60 = 29/02/1900).
  const epochUtcMs = date1904
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, 31) - (wholeDays > 60 ? 86_400_000 : 0)
  const target = new Date(epochUtcMs + wholeDays * 86_400_000)
  const year = target.getUTCFullYear()
  const month = target.getUTCMonth() + 1
  const day = target.getUTCDate()
  if (year < 1970 || year > 2100) {
    return null
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function parseEntryDateCell(
  cell: RawSheetCell | undefined,
  date1904: boolean,
): { readonly date: LegacyBusinessDate; readonly raw: string | null; readonly invalid: boolean } {
  if (!cell || cell.displayText.trim().length === 0) {
    return {
      date: parseLegacyBusinessDate({ precision: 'unknown' }),
      raw: null,
      invalid: false,
    }
  }

  if (cell.hasUntrustedFormulaPattern) {
    return {
      date: parseLegacyBusinessDate({ precision: 'unknown' }),
      raw: cell.formulaText ?? cell.displayText.trim(),
      invalid: true,
    }
  }

  const raw = cell.displayText.trim()

  // Data serial numérica do Excel
  if (
    cell.valueType === 'number' &&
    typeof cell.rawValue === 'number' &&
    (cell.isDateFormat || cell.rawValue > 20_000)
  ) {
    const iso = excelSerialToIsoDate(cell.rawValue, date1904)
    if (iso) {
      try {
        return {
          date: parseLegacyBusinessDate({ precision: 'exact_date', businessDate: iso }),
          raw: iso,
          invalid: false,
        }
      } catch {
        return {
          date: parseLegacyBusinessDate({ precision: 'unknown' }),
          raw,
          invalid: true,
        }
      }
    }
  }

  // ISO YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    try {
      return {
        date: parseLegacyBusinessDate({ precision: 'exact_date', businessDate: raw }),
        raw,
        invalid: false,
      }
    } catch {
      return {
        date: parseLegacyBusinessDate({ precision: 'unknown' }),
        raw,
        invalid: true,
      }
    }
  }

  // pt-BR DD/MM/YYYY
  const brMatch = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw)
  if (brMatch) {
    const iso = `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}`
    try {
      return {
        date: parseLegacyBusinessDate({ precision: 'exact_date', businessDate: iso }),
        raw,
        invalid: false,
      }
    } catch {
      return {
        date: parseLegacyBusinessDate({ precision: 'unknown' }),
        raw,
        invalid: true,
      }
    }
  }

  return {
    date: parseLegacyBusinessDate({ precision: 'unknown' }),
    raw,
    invalid: true,
  }
}

function parseInformedTotalCell(
  cell: RawSheetCell | undefined,
  issues: RowIssue[],
  fieldLabel: string,
  limits: MigrationLimits,
): {
  readonly cents: MoneyCents | null
  readonly source: InformedAmountSource
} {
  if (!cell) {
    return { cents: null, source: 'absent' }
  }

  // Para totais de linha/aba, o limite monetário é maior que o unitário (até MAX_SAFE_INTEGER),
  // evitando falso positivo em somas legítimas grandes e protegendo contra overflow.
  const totalMaxAbsCents = Math.min(
    limits.maxUnitAmountCents * Math.max(1, limits.maxQuantityPerRow),
    Number.MAX_SAFE_INTEGER,
  )

  if (cell.hasFormula) {
    if (cell.hasUntrustedFormulaPattern) {
      issues.push({
        code: 'untrusted_formula_isolated',
        severity: 'error',
        message: `Fórmula com padrão externo/inseguro em ${fieldLabel} isolada sem execução e sem uso do cache.`,
      })
      return { cents: null, source: 'invalid' }
    }

    issues.push({
      code: 'formula_cached_reference',
      severity: 'info',
      message: `${fieldLabel} contém fórmula (nunca executada); valor em cache usado apenas como referência.`,
    })

    if (cell.valueType === 'error') {
      return { cents: null, source: 'invalid' }
    }

    const parsedCache = parsePtBrMoneyCell(cell.cachedValue, { maxAbsCents: totalMaxAbsCents })
    if (parsedCache.kind === 'absent') {
      return { cents: null, source: 'formula_cache' }
    }
    if (parsedCache.kind === 'invalid') {
      if (parsedCache.outOfRange) {
        issues.push({
          code: 'value_out_of_range',
          severity: 'error',
          message: `${fieldLabel} em cache excede a faixa monetária segura ("${parsedCache.rawText}").`,
        })
      }
      return { cents: null, source: 'invalid' }
    }
    if (parsedCache.ambiguousSeparator) {
      issues.push({
        code: 'ambiguous_separator',
        severity: 'warning',
        message: `${fieldLabel} ("${parsedCache.rawText}") possui ponto sem vírgula; interpretado como milhar pt-BR (${formatBrlCents(parsedCache.cents)}).`,
      })
    }
    return { cents: parsedCache.cents, source: 'formula_cache' }
  }

  const parsedDirect = parsePtBrMoneyCell(cell.rawValue, { maxAbsCents: totalMaxAbsCents })
  if (parsedDirect.kind === 'absent') {
    return { cents: null, source: 'absent' }
  }
  if (parsedDirect.kind === 'invalid') {
    if (parsedDirect.outOfRange) {
      issues.push({
        code: 'value_out_of_range',
        severity: 'error',
        message: `${fieldLabel} excede a faixa monetária segura ("${parsedDirect.rawText}").`,
      })
    }
    return { cents: null, source: 'invalid' }
  }
  if (parsedDirect.ambiguousSeparator) {
    issues.push({
      code: 'ambiguous_separator',
      severity: 'warning',
      message: `${fieldLabel} ("${parsedDirect.rawText}") possui ponto sem vírgula; interpretado como milhar pt-BR (${formatBrlCents(parsedDirect.cents)}).`,
    })
  }
  return { cents: parsedDirect.cents, source: 'direct' }
}

function inspectInputCellFormula(
  cell: RawSheetCell | undefined,
  fieldLabel: string,
  issues: RowIssue[],
): boolean {
  if (!cell?.hasFormula) {
    return false
  }
  if (cell.hasUntrustedFormulaPattern) {
    issues.push({
      code: 'untrusted_formula_isolated',
      severity: 'error',
      message: `Fórmula potencialmente insegura em ${fieldLabel} isolada como texto sem execução e sem uso do cache.`,
    })
    return true
  }
  issues.push({
    code: 'input_formula_requires_review',
    severity: 'warning',
    message: `${fieldLabel} contém fórmula (nunca executada); confira o valor em cache antes da efetivação.`,
  })
  return false
}

function isBlankTemplateSalesRow(row: RawSheetRow, mapping: SalesColumnMapping): boolean {
  const productCell = mapping.productCol !== null ? row.cells[mapping.productCol] : undefined
  const costCell = mapping.unitCostCol !== null ? row.cells[mapping.unitCostCol] : undefined
  const qtyCell = mapping.quantityCol !== null ? row.cells[mapping.quantityCol] : undefined
  const priceCell = mapping.unitSalePriceCol !== null ? row.cells[mapping.unitSalePriceCol] : undefined

  const hasAnyInput = [productCell, costCell, qtyCell, priceCell].some(
    (cell) => cell !== undefined && (cell.displayText.trim().length > 0 || cell.hasFormula),
  )
  if (hasAnyInput) {
    return false
  }

  for (const col of [mapping.totalCostCol, mapping.totalSalePriceCol]) {
    if (col === null) {
      continue
    }
    const cell = row.cells[col]
    if (!cell) {
      continue
    }
    if (!cell.hasFormula && cell.displayText.trim().length > 0) {
      return false
    }
    if (
      cell.hasFormula &&
      (cell.hasUntrustedFormulaPattern ||
        (cell.cachedValue !== null && cell.cachedValue !== 0 && cell.cachedValue !== '0'))
    ) {
      return false
    }
  }

  return true
}

function extractExpenseRowFromCells(
  row: RawSheetRow,
  sheetKey: string,
  provenance: PreparedProvenance,
  revenueBaseCents: MoneyCents | null,
  baseKind: 'calculated_revenue' | 'sheet_total_revenue' | 'unavailable',
  limits: MigrationLimits,
): { readonly row: ExpenseConferenceRow | null; readonly isSubheader: boolean } {
  const orderedCells = Object.values(row.cells).sort((a, b) => a.colIndex - b.colIndex)
  if (orderedCells.length === 0) {
    return { row: null, isSubheader: false }
  }

  const label = findRowPrimaryLabel(row)
  const normalizedLabel = normalizeTextToken(label)
  if (normalizedLabel.length === 0) {
    return { row: null, isSubheader: false }
  }

  if (EXPENSE_SUBHEADER_LABELS.has(normalizedLabel)) {
    return { row: null, isSubheader: true }
  }

  let percentCell: RawSheetCell | null = null
  let percentMatchedByHeuristic = false
  let amountCell: RawSheetCell | null = null

  for (const cell of orderedCells) {
    const trimmed = cell.displayText.trim()
    if (trimmed.length === 0 && !cell.hasFormula) {
      continue
    }
    if (trimmed === label) {
      continue
    }

    const explicitPercent = cell.isPercentFormat || trimmed.endsWith('%')
    const heuristicDecimalPercent =
      !explicitPercent &&
      !cell.hasUntrustedFormulaPattern &&
      cell.valueType === 'number' &&
      typeof cell.rawValue === 'number' &&
      cell.rawValue > 0 &&
      cell.rawValue < 1 &&
      !cell.isCurrencyFormat &&
      percentCell === null

    if ((explicitPercent || heuristicDecimalPercent) && percentCell === null) {
      percentCell = cell
      percentMatchedByHeuristic = heuristicDecimalPercent
      continue
    }

    if (cell.hasUntrustedFormulaPattern) {
      amountCell = cell
      continue
    }

    const parsedMoney = parsePtBrMoneyCell(cell.hasFormula ? cell.cachedValue : cell.rawValue, {
      maxAbsCents: limits.maxUnitAmountCents,
    })
    if (parsedMoney.kind === 'valid' || parsedMoney.outOfRange || cell.hasFormula) {
      amountCell = cell
    }
  }

  if (!percentCell && !amountCell) {
    return { row: null, isSubheader: false }
  }

  const issues: RowIssue[] = []
  let percentBasisPoints: number | null = null
  let rawPercentText: string | null = null
  let percentRoundingAdjusted = false

  if (percentCell) {
    if (percentCell.hasUntrustedFormulaPattern) {
      issues.push({
        code: 'untrusted_formula_isolated',
        severity: 'error',
        message: 'Fórmula insegura em percentual de despesa isolada sem execução e sem uso do cache.',
      })
      rawPercentText = percentCell.formulaText ?? percentCell.displayText.trim()
    } else {
      const rawPctVal = percentCell.hasFormula ? percentCell.cachedValue : percentCell.rawValue
      const isExcelDecimalPct =
        percentCell.isPercentFormat ||
        (typeof rawPctVal === 'number' && rawPctVal > 0 && rawPctVal < 1)
      const parsedPct = parsePtBrPercentCell(rawPctVal, {
        isExcelPercentFormat: isExcelDecimalPct,
      })
      if (parsedPct.kind === 'valid') {
        percentBasisPoints = parsedPct.basisPoints
        rawPercentText = parsedPct.rawText
        percentRoundingAdjusted = parsedPct.roundingAdjusted
        if (percentMatchedByHeuristic) {
          issues.push({
            code: 'percent_heuristic_requires_confirmation',
            severity: 'warning',
            message: `Valor decimal (${String(rawPctVal)}) sem formato "%" explícito interpretado como ${formatPtBrPercent(parsedPct.basisPoints)}; confirme antes de efetivar.`,
          })
        }
      } else if (parsedPct.outOfRange) {
        issues.push({
          code: 'value_out_of_range',
          severity: 'error',
          message: `Percentual da despesa "${label}" fora da faixa suportada ("${parsedPct.rawText}").`,
        })
      }
    }
  }

  let informedAmountCents: MoneyCents | null = null
  let informedAmountSource: InformedAmountSource = 'absent'
  if (amountCell) {
    const parsedAmt = parseInformedTotalCell(amountCell, issues, `valor da despesa "${label}"`, limits)
    informedAmountCents = parsedAmt.cents
    informedAmountSource = parsedAmt.source
  }

  let calculatedAmountCents: MoneyCents | null = null
  let roundingAdjusted = percentRoundingAdjusted
  if (percentBasisPoints !== null) {
    if (revenueBaseCents !== null) {
      const calc = calculatePercentOfCents(revenueBaseCents, percentBasisPoints)
      if (calc.overflow) {
        issues.push({
          code: 'value_out_of_range',
          severity: 'error',
          message: `Cálculo percentual da despesa "${label}" excedeu a faixa monetária segura.`,
        })
      } else {
        calculatedAmountCents = calc.amountCents
        roundingAdjusted = roundingAdjusted || calc.roundingAdjusted
        if (calc.roundingAdjusted) {
          issues.push({
            code: 'expense_rounding_applied',
            severity: 'info',
            message: `Valor calculado (${formatPtBrPercent(percentBasisPoints)} sobre ${formatBrlCents(revenueBaseCents)}) arredondado em centavos.`,
          })
        }
      }
    } else {
      issues.push({
        code: 'expense_base_unavailable',
        severity: 'warning',
        message: 'Percentual informado sem base de faturamento válida para conferência automática.',
      })
    }
  }

  let divergenceCents: MoneyCents | null = null
  if (
    calculatedAmountCents !== null &&
    informedAmountCents !== null &&
    calculatedAmountCents !== informedAmountCents
  ) {
    divergenceCents = safeSubtractCents(informedAmountCents, calculatedAmountCents)
    issues.push({
      code: 'expense_divergence',
      severity: 'warning',
      message: `Divergência na despesa "${label}": calculado ${formatBrlCents(calculatedAmountCents)} vs informado/cache ${formatBrlCents(informedAmountCents)} (diferença ${formatBrlCents(divergenceCents)}).`,
    })
  }

  const hasFormula = Boolean(percentCell?.hasFormula || amountCell?.hasFormula)
  const hasPendingReview = issues.some((issue) => issue.severity === 'warning' || issue.severity === 'error')
  const noteParts: string[] = [
    'Linha única de conferência (CA-30): não gera lançamento duplicado de % e R$ nem cria desembolso de caixa.',
  ]
  if (percentBasisPoints !== null && informedAmountCents !== null) {
    noteParts.push('Percentual e valor em R$ consolidados na mesma linha para conferência.')
  }

  return {
    isSubheader: false,
    row: {
      id: `${sheetKey}::expense::r${row.rowNumber}`,
      stableOriginKey: buildStableOriginKey(
        provenance.contentSha256,
        provenance.sheetIndex,
        row.rowNumber,
        provenance.mappingVersion,
      ),
      provenance,
      label,
      percentBasisPoints,
      rawPercentText,
      baseKind,
      baseCents: revenueBaseCents,
      calculatedAmountCents,
      informedAmountCents,
      informedAmountSource,
      divergenceCents,
      hasFormula,
      roundingAdjusted,
      note: noteParts.join(' '),
      issues,
      hasPendingReview,
      defaultSelected:
        !hasPendingReview && (calculatedAmountCents !== null || informedAmountCents !== null),
      requiresConfirmation: hasPendingReview,
    },
  }
}

function collectSharedFileSheetIssues(file: RawParsedFile, sheet: RawParsedSheet): RowIssue[] {
  const issues: RowIssue[] = []
  if (sheet.isHidden) {
    issues.push({
      code: 'hidden_sheet_detected',
      severity: 'info',
      message: `A aba "${sheet.name}" está oculta no arquivo XLSX; confira se os registros devem ser considerados.`,
    })
  }
  for (const warning of file.fileWarnings) {
    if (warning.code === 'encoding_fallback_used' || warning.code === 'encoding_replacement') {
      issues.push(warning)
    }
  }
  return issues
}

function buildSalesSheetPreview(
  file: RawParsedFile,
  sheet: RawParsedSheet,
  profile: DetectedSheetProfile,
  mapping: SalesColumnMapping,
  suggestedCompetence: LegacyBusinessDate,
  limits: MigrationLimits,
): PreparedSheetPreview {
  const sheetKey = buildSheetKey(file.fileId, sheet.sheetIndex)
  const salesRows: PreparedSalesRow[] = []
  const controlRows: ControlRowSummary[] = []
  const candidateExpenseRows: RawSheetRow[] = []
  const countsByKind = createEmptyCountsByKind()
  const excludedRows: ExcludedRowSummary[] = []
  let substantiveIgnoredAfterTotalCount = 0

  const sheetIssues: RowIssue[] = collectSharedFileSheetIssues(file, sheet)
  const sheetWarnings: string[] = sheetIssues.map((i) => i.message)

  if (mapping.productCol === null) {
    sheetWarnings.push(
      'Coluna de produto não mapeada. Selecione o mapeamento explícito das colunas para preparar a prévia.',
    )
  }

  const recordExcluded = (
    row: RawSheetRow,
    kind: ExcludedRowSummary['kind'],
    reason: string,
    hasSubstantiveData: boolean,
  ): void => {
    countsByKind[kind] += 1
    excludedRows.push({
      rowNumber: row.rowNumber,
      kind,
      reason,
      previewText: buildRowPreviewText(row),
      hasSubstantiveData,
    })
  }

  const headerRowNum = mapping.headerRowNumber ?? 0
  let inPostTableSection = false
  let inExpensesSection = false
  let inFinalReportSection = false

  let sheetControlTotalCostCents: MoneyCents | null = null
  let sheetControlTotalCostSource: InformedAmountSource = 'absent'
  let sheetControlTotalRevenueCents: MoneyCents | null = null
  let sheetControlTotalRevenueSource: InformedAmountSource = 'absent'

  for (const row of sheet.rows) {
    if (mapping.headerRowNumber !== null && row.rowNumber < mapping.headerRowNumber) {
      recordExcluded(row, 'pre_header_title', 'Título ou metadado acima da linha de cabeçalho.', false)
      continue
    }

    if (mapping.headerRowNumber !== null && row.rowNumber === mapping.headerRowNumber) {
      recordExcluded(row, 'header', 'Linha de cabeçalho mapeada.', false)
      continue
    }

    if (row.rowNumber <= headerRowNum) {
      recordExcluded(row, 'pre_header_title', 'Linha anterior à tabela de dados.', false)
      continue
    }

    const normalizedTexts = getRowTexts(row)
    const hasFinalReport = normalizedTexts.some(isFinalReportControlText)
    const hasExpenseHeader = normalizedTexts.some(isExpenseSectionHeaderText)
    const hasTotalControl = isTotalControlRow(row, {
      labelCol: mapping.productCol,
      unitCostCol: mapping.unitCostCol,
      unitSalePriceCol: mapping.unitSalePriceCol,
      quantityCol: mapping.quantityCol,
    })

    if (hasFinalReport) {
      inPostTableSection = true
      inExpensesSection = false
      inFinalReportSection = true
      const label = findRowPrimaryLabel(row) || 'RELATÓRIO FINAL'
      controlRows.push({
        id: `${sheetKey}::ctrl::r${row.rowNumber}`,
        kind: 'final_report',
        label,
        rowNumber: row.rowNumber,
        informedTotalCostCents: null,
        informedTotalRevenueCents: null,
        informedTotalQuantity: null,
        hasFormula: Object.values(row.cells).some((c) => c.hasFormula),
        rawSummaryText: buildRowPreviewText(row),
      })
      recordExcluded(
        row,
        'control_final_report',
        'Cabeçalho ou linha de relatório final (controle de conferência, nunca importado como venda ou despesa).',
        false,
      )
      continue
    }

    if (inFinalReportSection) {
      const label = findRowPrimaryLabel(row) || `Relatório final (linha ${row.rowNumber})`
      controlRows.push({
        id: `${sheetKey}::ctrl::r${row.rowNumber}`,
        kind: 'final_report',
        label,
        rowNumber: row.rowNumber,
        informedTotalCostCents: null,
        informedTotalRevenueCents: null,
        informedTotalQuantity: null,
        hasFormula: Object.values(row.cells).some((c) => c.hasFormula),
        rawSummaryText: buildRowPreviewText(row),
      })
      recordExcluded(
        row,
        'control_final_report',
        'Linha pertencente à seção de relatório final (controle, nunca importado como venda ou despesa).',
        false,
      )
      continue
    }

    if (hasExpenseHeader) {
      inPostTableSection = true
      inExpensesSection = true
      const label = findRowPrimaryLabel(row) || 'Custos variáveis'
      controlRows.push({
        id: `${sheetKey}::ctrl::r${row.rowNumber}`,
        kind: 'section_header',
        label,
        rowNumber: row.rowNumber,
        informedTotalCostCents: null,
        informedTotalRevenueCents: null,
        informedTotalQuantity: null,
        hasFormula: Object.values(row.cells).some((c) => c.hasFormula),
        rawSummaryText: buildRowPreviewText(row),
      })
      recordExcluded(
        row,
        'control_section_header',
        'Cabeçalho da seção de despesas/custos variáveis.',
        false,
      )
      continue
    }

    if (hasTotalControl) {
      const dummyIssues: RowIssue[] = []
      const costCell = mapping.totalCostCol !== null ? row.cells[mapping.totalCostCol] : undefined
      const revCell = mapping.totalSalePriceCol !== null ? row.cells[mapping.totalSalePriceCol] : undefined
      const qtyCell = mapping.quantityCol !== null ? row.cells[mapping.quantityCol] : undefined

      const parsedTotalCost = parseInformedTotalCell(costCell, dummyIssues, 'TOTAL custo', limits)
      const parsedTotalRev = parseInformedTotalCell(revCell, dummyIssues, 'TOTAL receita', limits)
      const parsedTotalQty = qtyCell?.hasUntrustedFormulaPattern
        ? { quantity: null }
        : parseQuantityCell(qtyCell?.hasFormula ? qtyCell.cachedValue : qtyCell?.rawValue, {
            maxQuantity: limits.maxQuantityPerRow,
          })

      const label = findRowPrimaryLabel(row) || 'TOTAL'
      const isSubtotal = isSubtotalControlText(normalizeTextToken(label))

      if (!isSubtotal) {
        inPostTableSection = true
        if (sheetControlTotalCostCents === null && parsedTotalCost.cents !== null) {
          sheetControlTotalCostCents = parsedTotalCost.cents
          sheetControlTotalCostSource = parsedTotalCost.source
        }
        if (sheetControlTotalRevenueCents === null && parsedTotalRev.cents !== null) {
          sheetControlTotalRevenueCents = parsedTotalRev.cents
          sheetControlTotalRevenueSource = parsedTotalRev.source
        }
      }

      controlRows.push({
        id: `${sheetKey}::ctrl::r${row.rowNumber}`,
        kind: isSubtotal ? 'subtotal' : 'total',
        label,
        rowNumber: row.rowNumber,
        informedTotalCostCents: parsedTotalCost.cents,
        informedTotalRevenueCents: parsedTotalRev.cents,
        informedTotalQuantity: parsedTotalQty.quantity,
        hasFormula: Object.values(row.cells).some((c) => c.hasFormula),
        rawSummaryText: buildRowPreviewText(row),
      })
      recordExcluded(
        row,
        isSubtotal ? 'control_subtotal' : 'control_total',
        isSubtotal
          ? 'Linha de subtotal intermediário (controle; leitura de linhas de produto continua abaixo).'
          : 'Linha de controle TOTAL usada para reconciliação (não é venda individual).',
        false,
      )
      continue
    }

    if (inPostTableSection) {
      const primaryToken = normalizeTextToken(findRowPrimaryLabel(row))
      const matchesExpenseKeyword = EXPENSE_LABEL_KEYWORDS.some((kw) => primaryToken.includes(kw))
      if (inExpensesSection || matchesExpenseKeyword) {
        candidateExpenseRows.push(row)
        continue
      }

      if (mapping.productCol !== null && isBlankTemplateSalesRow(row, mapping)) {
        recordExcluded(
          row,
          'empty_template',
          'Linha vazia ou apenas com fórmula zerada após TOTAL.',
          false,
        )
        continue
      }

      substantiveIgnoredAfterTotalCount += 1
      recordExcluded(
        row,
        'ignored_after_total',
        'Linha com dados relevantes após a linha TOTAL (não reconhecida como despesa nem relatório final). Revise se pertence ao período.',
        true,
      )
      continue
    }

    // Linha dentro da tabela de produtos (antes de TOTAL / Despesas / Relatório final)
    if (mapping.productCol === null) {
      recordExcluded(
        row,
        'ignored_other',
        'Linha ignorada porque a coluna de produto ainda não foi mapeada.',
        true,
      )
      continue
    }

    if (isBlankTemplateSalesRow(row, mapping)) {
      recordExcluded(
        row,
        'empty_template',
        'Linha de modelo sem entradas preenchidas (vazia ou apenas fórmulas de total zeradas).',
        false,
      )
      continue
    }

    const provenance: PreparedProvenance = {
      fileName: file.fileName,
      contentSha256: file.contentSha256,
      sheetName: sheet.name,
      sheetIndex: sheet.sheetIndex,
      rowNumber: row.rowNumber,
      mappingVersion: MIGRATION_MAPPING_VERSION,
      preparedAt: file.preparedAt,
    }

    const issues: RowIssue[] = []

    const productCell = row.cells[mapping.productCol]
    const unitCostCell = mapping.unitCostCol !== null ? row.cells[mapping.unitCostCol] : undefined
    const quantityCell = mapping.quantityCol !== null ? row.cells[mapping.quantityCol] : undefined
    const totalCostCell = mapping.totalCostCol !== null ? row.cells[mapping.totalCostCol] : undefined
    const unitSalePriceCell =
      mapping.unitSalePriceCol !== null ? row.cells[mapping.unitSalePriceCol] : undefined
    const totalSalePriceCell =
      mapping.totalSalePriceCol !== null ? row.cells[mapping.totalSalePriceCol] : undefined

    // Produto (preserva original inclusive quando numérico; isola fórmula insegura)
    const productUntrusted = inspectInputCellFormula(productCell, 'Produto', issues)
    const rawProductName = productUntrusted
      ? (productCell?.formulaText ?? productCell?.displayText.trim() ?? null)
      : productCell && productCell.displayText.trim().length > 0
        ? productCell.displayText.trim()
        : null
    const isNumericProductName =
      !productUntrusted &&
      rawProductName !== null &&
      (Boolean(productCell?.isNumericStored) || isNumericOnlyString(rawProductName))

    if (rawProductName === null) {
      issues.push({
        code: 'missing_product_name',
        severity: 'warning',
        message: 'Descrição do produto ausente nesta linha.',
      })
    } else if (isNumericProductName) {
      issues.push({
        code: 'numeric_product_name',
        severity: 'warning',
        message: `Produto armazenado como número (valor original "${rawProductName}" preservado). Identifique ou confirme antes da efetivação.`,
      })
    }

    // Custo unitário
    const unitCostUntrusted = inspectInputCellFormula(unitCostCell, 'Custo unitário', issues)
    const parsedUnitCost = unitCostUntrusted
      ? {
          kind: 'invalid' as const,
          cents: null,
          isExplicitZero: false,
          roundingAdjusted: false,
          ambiguousSeparator: false,
          outOfRange: false,
          rawText: unitCostCell?.formulaText ?? unitCostCell?.displayText.trim() ?? '',
        }
      : parsePtBrMoneyCell(
          unitCostCell?.hasFormula ? unitCostCell.cachedValue : unitCostCell?.rawValue,
          { maxAbsCents: limits.maxUnitAmountCents },
        )

    if (!unitCostUntrusted) {
      if (parsedUnitCost.kind === 'absent') {
        issues.push({
          code: 'missing_unit_cost',
          severity: 'warning',
          message: 'Custo unitário ausente/desconhecido (não presumido como R$ 0,00).',
        })
      } else if (parsedUnitCost.kind === 'invalid') {
        issues.push({
          code: parsedUnitCost.outOfRange ? 'value_out_of_range' : 'invalid_unit_cost',
          severity: 'error',
          message: parsedUnitCost.outOfRange
            ? `Custo unitário fora do teto permitido ("${parsedUnitCost.rawText}").`
            : `Custo unitário inválido ("${parsedUnitCost.rawText}").`,
        })
      } else {
        if (parsedUnitCost.isExplicitZero) {
          issues.push({
            code: 'explicit_zero_cost',
            severity: 'warning',
            message:
              'Custo unitário R$ 0,00 explícito (diferente de ausente): exige confirmação ou vínculo a lote anterior.',
          })
        }
        if (parsedUnitCost.ambiguousSeparator) {
          issues.push({
            code: 'ambiguous_separator',
            severity: 'warning',
            message: `Custo unitário "${parsedUnitCost.rawText}" contém ponto sem vírgula; interpretado como milhar pt-BR (${formatBrlCents(parsedUnitCost.cents)}).`,
          })
        }
        if (parsedUnitCost.roundingAdjusted) {
          issues.push({
            code: 'cost_rounding_applied',
            severity: 'warning',
            message: `Custo unitário arredondado para centavos (${formatBrlCents(parsedUnitCost.cents)}) a partir de "${parsedUnitCost.rawText}".`,
          })
        }
      }
    }

    // Quantidade
    const qtyUntrusted = inspectInputCellFormula(quantityCell, 'Quantidade', issues)
    const parsedQty = qtyUntrusted
      ? {
          kind: 'invalid' as const,
          quantity: null,
          isExplicitZero: false,
          outOfRange: false,
          rawText: quantityCell?.formulaText ?? quantityCell?.displayText.trim() ?? '',
        }
      : parseQuantityCell(
          quantityCell?.hasFormula ? quantityCell.cachedValue : quantityCell?.rawValue,
          { maxQuantity: limits.maxQuantityPerRow },
        )

    if (!qtyUntrusted) {
      if (parsedQty.kind === 'absent') {
        issues.push({
          code: 'missing_quantity',
          severity: 'warning',
          message: 'Quantidade ausente/desconhecida: não presumida como 0 ou 1.',
        })
      } else if (parsedQty.kind === 'invalid') {
        issues.push({
          code: parsedQty.outOfRange ? 'quantity_out_of_range' : 'invalid_quantity',
          severity: 'error',
          message: parsedQty.outOfRange
            ? `Quantidade excede o teto permitido de ${limits.maxQuantityPerRow} ("${parsedQty.rawText}").`
            : `Quantidade inválida ("${parsedQty.rawText}").`,
        })
      } else if (parsedQty.isExplicitZero) {
        issues.push({
          code: 'explicit_zero_quantity',
          severity: 'warning',
          message: 'Quantidade zero explícita (0): exige confirmação.',
        })
      }
    }

    // Preço de venda unitário
    const salePriceUntrusted = inspectInputCellFormula(
      unitSalePriceCell,
      'Preço de venda unitário',
      issues,
    )
    const parsedUnitSalePrice = salePriceUntrusted
      ? {
          kind: 'invalid' as const,
          cents: null,
          isExplicitZero: false,
          roundingAdjusted: false,
          ambiguousSeparator: false,
          outOfRange: false,
          rawText: unitSalePriceCell?.formulaText ?? unitSalePriceCell?.displayText.trim() ?? '',
        }
      : parsePtBrMoneyCell(
          unitSalePriceCell?.hasFormula ? unitSalePriceCell.cachedValue : unitSalePriceCell?.rawValue,
          { maxAbsCents: limits.maxUnitAmountCents },
        )

    if (!salePriceUntrusted) {
      if (parsedUnitSalePrice.kind === 'absent') {
        issues.push({
          code: 'missing_unit_sale_price',
          severity: 'warning',
          message: 'Preço de venda unitário ausente/desconhecido.',
        })
      } else if (parsedUnitSalePrice.kind === 'invalid') {
        issues.push({
          code: parsedUnitSalePrice.outOfRange ? 'value_out_of_range' : 'invalid_unit_sale_price',
          severity: 'error',
          message: parsedUnitSalePrice.outOfRange
            ? `Preço de venda unitário fora do teto permitido ("${parsedUnitSalePrice.rawText}").`
            : `Preço de venda unitário inválido ("${parsedUnitSalePrice.rawText}").`,
        })
      } else {
        if (parsedUnitSalePrice.isExplicitZero) {
          issues.push({
            code: 'explicit_zero_sale_price',
            severity: 'warning',
            message: 'Preço de venda unitário R$ 0,00 explícito: exige confirmação.',
          })
        }
        if (parsedUnitSalePrice.ambiguousSeparator) {
          issues.push({
            code: 'ambiguous_separator',
            severity: 'warning',
            message: `Preço unitário "${parsedUnitSalePrice.rawText}" contém ponto sem vírgula; interpretado como milhar pt-BR (${formatBrlCents(parsedUnitSalePrice.cents)}).`,
          })
        }
        if (parsedUnitSalePrice.roundingAdjusted) {
          issues.push({
            code: 'sale_price_rounding_applied',
            severity: 'warning',
            message: `Preço unitário arredondado para centavos (${formatBrlCents(parsedUnitSalePrice.cents)}) a partir de "${parsedUnitSalePrice.rawText}".`,
          })
        }
      }
    }

    // Conferência independente de totais (custo × qtd e preço × qtd em BigInt seguro)
    let calculatedTotalCostCents: MoneyCents | null = null
    if (parsedUnitCost.cents !== null && parsedQty.quantity !== null) {
      const mul = safeMultiplyCents(parsedUnitCost.cents, parsedQty.quantity)
      if (mul.ok) {
        calculatedTotalCostCents = mul.cents
      } else {
        issues.push({
          code: 'value_out_of_range',
          severity: 'error',
          message: 'Custo total recalculado (custo unitário × quantidade) excede a faixa monetária segura.',
        })
      }
    }

    let calculatedTotalRevenueCents: MoneyCents | null = null
    if (parsedUnitSalePrice.cents !== null && parsedQty.quantity !== null) {
      const mul = safeMultiplyCents(parsedUnitSalePrice.cents, parsedQty.quantity)
      if (mul.ok) {
        calculatedTotalRevenueCents = mul.cents
      } else {
        issues.push({
          code: 'value_out_of_range',
          severity: 'error',
          message: 'Receita total recalculada (preço unitário × quantidade) excede a faixa monetária segura.',
        })
      }
    }

    const informedCost = parseInformedTotalCell(totalCostCell, issues, 'Custo total por item', limits)
    const informedRevenue = parseInformedTotalCell(
      totalSalePriceCell,
      issues,
      'Preço de venda total por item',
      limits,
    )

    let totalCostDifferenceCents: MoneyCents | null = null
    if (
      calculatedTotalCostCents !== null &&
      informedCost.cents !== null &&
      calculatedTotalCostCents !== informedCost.cents
    ) {
      totalCostDifferenceCents = safeSubtractCents(informedCost.cents, calculatedTotalCostCents)
      issues.push({
        code: 'total_cost_divergence',
        severity: 'error',
        message: `Divergência no custo total: recalculado ${formatBrlCents(calculatedTotalCostCents)} vs ${informedCost.source === 'formula_cache' ? 'cache da fórmula' : 'valor digitado'} ${formatBrlCents(informedCost.cents)} (diferença ${formatBrlCents(totalCostDifferenceCents)}).`,
      })
    }

    let totalRevenueDifferenceCents: MoneyCents | null = null
    if (
      calculatedTotalRevenueCents !== null &&
      informedRevenue.cents !== null &&
      calculatedTotalRevenueCents !== informedRevenue.cents
    ) {
      totalRevenueDifferenceCents = safeSubtractCents(informedRevenue.cents, calculatedTotalRevenueCents)
      issues.push({
        code: 'total_revenue_divergence',
        severity: 'error',
        message: `Divergência na receita total: recalculado ${formatBrlCents(calculatedTotalRevenueCents)} vs ${informedRevenue.source === 'formula_cache' ? 'cache da fórmula' : 'valor digitado'} ${formatBrlCents(informedRevenue.cents)} (diferença ${formatBrlCents(totalRevenueDifferenceCents)}).`,
      })
    }

    // Competência sugerida (somente mês/ano — sem data exata inventada)
    if (suggestedCompetence.precision === 'unknown') {
      issues.push({
        code: 'missing_competence_period',
        severity: 'warning',
        message: 'Competência mensal (mês/ano) ausente: nenhuma data foi inferida.',
      })
    } else {
      issues.push({
        code: 'exact_date_absent',
        severity: 'info',
        message:
          'Somente competência mensal sugerida; data exata de venda e pagamento ausentes (sem lançamento de caixa).',
      })
    }

    const isCompleteBasicFields =
      rawProductName !== null &&
      !productUntrusted &&
      parsedUnitCost.cents !== null &&
      parsedQty.quantity !== null &&
      parsedUnitSalePrice.cents !== null

    const hasPendingReview = issues.some(
      (issue) => issue.severity === 'warning' || issue.severity === 'error',
    )

    countsByKind.data_sales += 1
    salesRows.push({
      id: `${sheetKey}::sales::r${row.rowNumber}`,
      stableOriginKey: buildStableOriginKey(
        file.contentSha256,
        sheet.sheetIndex,
        row.rowNumber,
        MIGRATION_MAPPING_VERSION,
      ),
      provenance,
      rawProductName,
      normalizedProductName: rawProductName,
      isNumericProductName,
      unitCostCents: parsedUnitCost.cents,
      rawUnitCost: parsedUnitCost.rawText || null,
      isExplicitZeroCost: parsedUnitCost.isExplicitZero,
      quantity: parsedQty.quantity,
      rawQuantity: parsedQty.rawText || null,
      informedTotalCostCents: informedCost.cents,
      informedTotalCostSource: informedCost.source,
      calculatedTotalCostCents,
      totalCostDifferenceCents,
      unitSalePriceCents: parsedUnitSalePrice.cents,
      rawUnitSalePrice: parsedUnitSalePrice.rawText || null,
      isExplicitZeroSalePrice: parsedUnitSalePrice.isExplicitZero,
      informedTotalRevenueCents: informedRevenue.cents,
      informedTotalRevenueSource: informedRevenue.source,
      calculatedTotalRevenueCents,
      totalRevenueDifferenceCents,
      suggestedCompetence,
      issues,
      hasPendingReview,
      isCompleteBasicFields,
      defaultSelected: !hasPendingReview && isCompleteBasicFields,
      requiresConfirmation: hasPendingReview,
    })
  }

  // Soma independente em BigInt + cobertura de linhas excluídas do recálculo
  let sumCostBig: AggregateMoneyCents = 0n
  let sumRevenueBig: AggregateMoneyCents = 0n
  let sumQuantity = 0
  let excludedFromRecalculationCount = 0
  let excludedInformedCostBig = 0n
  let hasExcludedInformedCost = false
  let excludedInformedRevenueBig = 0n
  let hasExcludedInformedRevenue = false

  for (const row of salesRows) {
    const missingCalcCost = row.calculatedTotalCostCents === null
    const missingCalcRev = row.calculatedTotalRevenueCents === null

    if (row.calculatedTotalCostCents !== null) {
      sumCostBig += BigInt(row.calculatedTotalCostCents)
    }
    if (row.calculatedTotalRevenueCents !== null) {
      sumRevenueBig += BigInt(row.calculatedTotalRevenueCents)
    }
    if (row.quantity !== null) {
      sumQuantity += row.quantity
    }

    if (missingCalcCost || missingCalcRev) {
      excludedFromRecalculationCount += 1
      if (missingCalcCost && row.informedTotalCostCents !== null) {
        excludedInformedCostBig += BigInt(row.informedTotalCostCents)
        hasExcludedInformedCost = true
      }
      if (missingCalcRev && row.informedTotalRevenueCents !== null) {
        excludedInformedRevenueBig += BigInt(row.informedTotalRevenueCents)
        hasExcludedInformedRevenue = true
      }
    }
  }

  const calculatedTotalCostCents = safeBigIntToMoneyCents(sumCostBig)
  const calculatedTotalRevenueCents = safeBigIntToMoneyCents(sumRevenueBig)
  const excludedFromRecalculationInformedCostCents = hasExcludedInformedCost
    ? safeBigIntToMoneyCents(excludedInformedCostBig)
    : null
  const excludedFromRecalculationInformedRevenueCents = hasExcludedInformedRevenue
    ? safeBigIntToMoneyCents(excludedInformedRevenueBig)
    : null

  const totalCostReconciliationDiffCents =
    sheetControlTotalCostCents !== null
      ? safeBigIntToMoneyCents(BigInt(sheetControlTotalCostCents) - sumCostBig)
      : null
  const totalRevenueReconciliationDiffCents =
    sheetControlTotalRevenueCents !== null
      ? safeBigIntToMoneyCents(BigInt(sheetControlTotalRevenueCents) - sumRevenueBig)
      : null

  const reconciliationOverflow =
    calculatedTotalCostCents === null ||
    calculatedTotalRevenueCents === null ||
    (sheetControlTotalCostCents !== null && totalCostReconciliationDiffCents === null) ||
    (sheetControlTotalRevenueCents !== null && totalRevenueReconciliationDiffCents === null)

  // Consolida cada despesa variável como uma única linha de conferência (CA-30)
  const expenseBaseKind: 'calculated_revenue' | 'sheet_total_revenue' | 'unavailable' =
    calculatedTotalRevenueCents !== null && calculatedTotalRevenueCents > 0
      ? 'calculated_revenue'
      : sheetControlTotalRevenueCents !== null && sheetControlTotalRevenueCents > 0
        ? 'sheet_total_revenue'
        : 'unavailable'

  const expenseBaseCents =
    expenseBaseKind === 'calculated_revenue'
      ? calculatedTotalRevenueCents
      : expenseBaseKind === 'sheet_total_revenue'
        ? sheetControlTotalRevenueCents
        : null

  const expenseRows: ExpenseConferenceRow[] = []
  for (const rawExpRow of candidateExpenseRows) {
    const provenance: PreparedProvenance = {
      fileName: file.fileName,
      contentSha256: file.contentSha256,
      sheetName: sheet.name,
      sheetIndex: sheet.sheetIndex,
      rowNumber: rawExpRow.rowNumber,
      mappingVersion: MIGRATION_MAPPING_VERSION,
      preparedAt: file.preparedAt,
    }
    const extracted = extractExpenseRowFromCells(
      rawExpRow,
      sheetKey,
      provenance,
      expenseBaseCents,
      expenseBaseKind,
      limits,
    )
    if (extracted.row) {
      expenseRows.push(extracted.row)
      recordExcluded(
        rawExpRow,
        'expense_conference',
        'Linha classificada como despesa variável de conferência (CA-30; exibida na seção própria).',
        false,
      )
    } else if (extracted.isSubheader) {
      recordExcluded(
        rawExpRow,
        'control_section_header',
        'Subcabeçalho de colunas dentro da seção de despesas.',
        false,
      )
    } else {
      substantiveIgnoredAfterTotalCount += 1
      recordExcluded(
        rawExpRow,
        'ignored_after_total',
        'Linha após TOTAL sem percentual nem valor reconhecido de despesa.',
        true,
      )
    }
  }

  if (substantiveIgnoredAfterTotalCount > 0) {
    const issue: RowIssue = {
      code: 'rows_ignored_after_total',
      severity: 'warning',
      message: `${substantiveIgnoredAfterTotalCount} linha(s) com conteúdo após a linha TOTAL foram excluídas da tabela de vendas. Confira o detalhamento de exclusões.`,
    }
    sheetIssues.push(issue)
    sheetWarnings.push(issue.message)
  }

  excludedRows.sort((a, b) => a.rowNumber - b.rowNumber)

  const ledger: SheetRowClassificationLedger = {
    totalRowsRead: sheet.rows.length,
    countsByKind,
    excludedRows,
    substantiveIgnoredAfterTotalCount,
  }

  const totals: SheetReconciliationTotals = {
    calculatedTotalCostCents,
    calculatedTotalRevenueCents,
    calculatedTotalCostAggregateCents: sumCostBig,
    calculatedTotalRevenueAggregateCents: sumRevenueBig,
    calculatedTotalQuantity: sumQuantity,
    sheetControlTotalCostCents,
    sheetControlTotalCostSource,
    sheetControlTotalRevenueCents,
    sheetControlTotalRevenueSource,
    totalCostReconciliationDiffCents,
    totalRevenueReconciliationDiffCents,
    excludedFromRecalculationCount,
    excludedFromRecalculationInformedCostCents,
    excludedFromRecalculationInformedRevenueCents,
    reconciliationOverflow,
  }

  const pendingRowsCount = salesRows.filter((r) => r.hasPendingReview).length
  const completeRowsCount = salesRows.filter((r) => !r.hasPendingReview && r.isCompleteBasicFields).length
  const isEmptySheet = salesRows.length === 0 && expenseRows.length === 0

  return {
    sheetKey,
    fileId: file.fileId,
    fileName: file.fileName,
    contentSha256: file.contentSha256,
    sheetName: sheet.name,
    sheetIndex: sheet.sheetIndex,
    isHiddenSheet: sheet.isHidden,
    mappingVersion: MIGRATION_MAPPING_VERSION,
    preparedAt: file.preparedAt,
    targetMode: 'historical_sales',
    detectedLayoutKind: isEmptySheet ? 'empty_sheet' : profile.layoutKind,
    isEmptySheet,
    isPatrimonyNotice: false,
    suggestedCompetence,
    headerRowNumber: mapping.headerRowNumber,
    salesRows,
    stockRows: [],
    controlRows,
    expenseRows,
    ledger,
    totals,
    pendingRowsCount,
    completeRowsCount,
    sheetIssues,
    sheetWarnings,
  }
}

function buildStockSheetPreview(
  file: RawParsedFile,
  sheet: RawParsedSheet,
  profile: DetectedSheetProfile,
  mapping: StockColumnMapping,
  suggestedCompetence: LegacyBusinessDate,
  limits: MigrationLimits,
): PreparedSheetPreview {
  const sheetKey = buildSheetKey(file.fileId, sheet.sheetIndex)
  const stockRows: PreparedStockRow[] = []
  const controlRows: ControlRowSummary[] = []
  const countsByKind = createEmptyCountsByKind()
  const excludedRows: ExcludedRowSummary[] = []

  const sheetIssues: RowIssue[] = collectSharedFileSheetIssues(file, sheet)
  const sheetWarnings: string[] = sheetIssues.map((i) => i.message)

  if (mapping.productCol === null) {
    sheetWarnings.push(
      'Coluna de produto/título não mapeada para estoque inicial. Defina o mapeamento explícito antes de prosseguir.',
    )
  }

  const recordExcluded = (
    row: RawSheetRow,
    kind: ExcludedRowSummary['kind'],
    reason: string,
    hasSubstantiveData: boolean,
  ): void => {
    countsByKind[kind] += 1
    excludedRows.push({
      rowNumber: row.rowNumber,
      kind,
      reason,
      previewText: buildRowPreviewText(row),
      hasSubstantiveData,
    })
  }

  const headerRowNum = mapping.headerRowNumber ?? 0

  for (const row of sheet.rows) {
    if (mapping.headerRowNumber !== null && row.rowNumber < mapping.headerRowNumber) {
      recordExcluded(row, 'pre_header_title', 'Título ou metadado acima da linha de cabeçalho.', false)
      continue
    }

    if (mapping.headerRowNumber !== null && row.rowNumber === mapping.headerRowNumber) {
      recordExcluded(row, 'header', 'Linha de cabeçalho mapeada.', false)
      continue
    }

    if (row.rowNumber <= headerRowNum) {
      recordExcluded(row, 'pre_header_title', 'Linha anterior à tabela de estoque.', false)
      continue
    }

    const normalizedTexts = getRowTexts(row)
    const isFinalReport = normalizedTexts.some(isFinalReportControlText)
    const isTotal = isTotalControlRow(row, {
      labelCol: mapping.productCol,
      unitCostCol: mapping.unitCostCol,
      unitSalePriceCol: mapping.listedPriceCol,
      quantityCol: mapping.quantityCol,
    })

    if (isFinalReport || isTotal) {
      const label = findRowPrimaryLabel(row) || 'TOTAL'
      const isSubtotal = !isFinalReport && isSubtotalControlText(normalizeTextToken(label))
      controlRows.push({
        id: `${sheetKey}::ctrl::r${row.rowNumber}`,
        kind: isFinalReport ? 'final_report' : isSubtotal ? 'subtotal' : 'total',
        label,
        rowNumber: row.rowNumber,
        informedTotalCostCents: null,
        informedTotalRevenueCents: null,
        informedTotalQuantity: null,
        hasFormula: Object.values(row.cells).some((c) => c.hasFormula),
        rawSummaryText: buildRowPreviewText(row),
      })
      recordExcluded(
        row,
        isFinalReport ? 'control_final_report' : isSubtotal ? 'control_subtotal' : 'control_total',
        'Linha de controle/totalização excluída da lista de itens de estoque inicial.',
        false,
      )
      continue
    }

    if (mapping.productCol === null) {
      recordExcluded(
        row,
        'ignored_other',
        'Linha ignorada porque a coluna de produto de estoque não foi mapeada.',
        true,
      )
      continue
    }

    const productCell = row.cells[mapping.productCol]
    const quantityCell = mapping.quantityCol !== null ? row.cells[mapping.quantityCol] : undefined
    const costCell = mapping.unitCostCol !== null ? row.cells[mapping.unitCostCol] : undefined
    const listedCell = mapping.listedPriceCol !== null ? row.cells[mapping.listedPriceCol] : undefined
    const categoryCell = mapping.categoryCol !== null ? row.cells[mapping.categoryCol] : undefined
    const conditionCell = mapping.conditionCol !== null ? row.cells[mapping.conditionCol] : undefined
    const statusCell = mapping.statusCol !== null ? row.cells[mapping.statusCol] : undefined
    const entryDateCell = mapping.entryDateCol !== null ? row.cells[mapping.entryDateCol] : undefined
    const notesCell = mapping.notesCol !== null ? row.cells[mapping.notesCol] : undefined

    const hasAnyMappedContent = [
      productCell,
      quantityCell,
      costCell,
      listedCell,
      categoryCell,
      conditionCell,
      statusCell,
      entryDateCell,
      notesCell,
    ].some((c) => c !== undefined && (c.displayText.trim().length > 0 || c.hasFormula))

    if (!hasAnyMappedContent) {
      recordExcluded(row, 'empty_template', 'Linha sem conteúdo nas colunas mapeadas de estoque.', false)
      continue
    }

    const provenance: PreparedProvenance = {
      fileName: file.fileName,
      contentSha256: file.contentSha256,
      sheetName: sheet.name,
      sheetIndex: sheet.sheetIndex,
      rowNumber: row.rowNumber,
      mappingVersion: MIGRATION_MAPPING_VERSION,
      preparedAt: file.preparedAt,
    }

    const issues: RowIssue[] = []

    const productUntrusted = inspectInputCellFormula(productCell, 'Produto', issues)
    const rawProductName = productUntrusted
      ? (productCell?.formulaText ?? productCell?.displayText.trim() ?? null)
      : productCell && productCell.displayText.trim().length > 0
        ? productCell.displayText.trim()
        : null
    const isNumericProductName =
      !productUntrusted &&
      rawProductName !== null &&
      (Boolean(productCell?.isNumericStored) || isNumericOnlyString(rawProductName))

    if (rawProductName === null) {
      issues.push({
        code: 'missing_product_name',
        severity: 'warning',
        message: 'Identificação do item de estoque ausente.',
      })
    } else if (isNumericProductName) {
      issues.push({
        code: 'numeric_product_name',
        severity: 'warning',
        message: `Nome do item armazenado como número (original "${rawProductName}" preservado).`,
      })
    }

    const qtyUntrusted = inspectInputCellFormula(quantityCell, 'Quantidade', issues)
    const parsedQty = qtyUntrusted
      ? {
          kind: 'invalid' as const,
          quantity: null,
          isExplicitZero: false,
          outOfRange: false,
          rawText: quantityCell?.formulaText ?? quantityCell?.displayText.trim() ?? '',
        }
      : parseQuantityCell(
          quantityCell?.hasFormula ? quantityCell.cachedValue : quantityCell?.rawValue,
          { maxQuantity: limits.maxQuantityPerRow },
        )
    if (!qtyUntrusted) {
      if (parsedQty.kind === 'absent') {
        issues.push({
          code: 'missing_quantity',
          severity: 'warning',
          message: 'Quantidade real ausente (não presumida como 1).',
        })
      } else if (parsedQty.kind === 'invalid') {
        issues.push({
          code: parsedQty.outOfRange ? 'quantity_out_of_range' : 'invalid_quantity',
          severity: 'error',
          message: parsedQty.outOfRange
            ? `Quantidade excede o teto permitido de ${limits.maxQuantityPerRow} ("${parsedQty.rawText}").`
            : `Quantidade inválida ("${parsedQty.rawText}").`,
        })
      } else if (parsedQty.isExplicitZero) {
        issues.push({
          code: 'explicit_zero_quantity',
          severity: 'warning',
          message: 'Quantidade zero explícita em estoque inicial.',
        })
      }
    }

    const costUntrusted = inspectInputCellFormula(costCell, 'Custo unitário', issues)
    const parsedCost = costUntrusted
      ? {
          kind: 'invalid' as const,
          cents: null,
          isExplicitZero: false,
          roundingAdjusted: false,
          ambiguousSeparator: false,
          outOfRange: false,
          rawText: costCell?.formulaText ?? costCell?.displayText.trim() ?? '',
        }
      : parsePtBrMoneyCell(costCell?.hasFormula ? costCell.cachedValue : costCell?.rawValue, {
          maxAbsCents: limits.maxUnitAmountCents,
        })
    if (!costUntrusted) {
      if (parsedCost.kind === 'absent') {
        issues.push({
          code: 'missing_unit_cost',
          severity: 'warning',
          message:
            'Custo unitário desconhecido (ausente; lucro individual ficará indisponível até complemento).',
        })
      } else if (parsedCost.kind === 'invalid') {
        issues.push({
          code: parsedCost.outOfRange ? 'value_out_of_range' : 'invalid_unit_cost',
          severity: 'error',
          message: parsedCost.outOfRange
            ? `Custo unitário fora do teto permitido ("${parsedCost.rawText}").`
            : `Custo unitário inválido ("${parsedCost.rawText}").`,
        })
      } else {
        if (parsedCost.isExplicitZero) {
          issues.push({
            code: 'explicit_zero_cost',
            severity: 'warning',
            message: 'Custo unitário R$ 0,00 explícito: exige confirmação.',
          })
        }
        if (parsedCost.ambiguousSeparator) {
          issues.push({
            code: 'ambiguous_separator',
            severity: 'warning',
            message: `Custo unitário "${parsedCost.rawText}" contém ponto sem vírgula; interpretado como milhar pt-BR (${formatBrlCents(parsedCost.cents)}).`,
          })
        }
        if (parsedCost.roundingAdjusted) {
          issues.push({
            code: 'cost_rounding_applied',
            severity: 'warning',
            message: `Custo unitário arredondado para centavos (${formatBrlCents(parsedCost.cents)}).`,
          })
        }
      }
    }

    const listedUntrusted = inspectInputCellFormula(listedCell, 'Preço anunciado', issues)
    const parsedListed = listedUntrusted
      ? {
          kind: 'invalid' as const,
          cents: null,
          isExplicitZero: false,
          roundingAdjusted: false,
          ambiguousSeparator: false,
          outOfRange: false,
          rawText: listedCell?.formulaText ?? listedCell?.displayText.trim() ?? '',
        }
      : parsePtBrMoneyCell(
          listedCell?.hasFormula ? listedCell.cachedValue : listedCell?.rawValue,
          { maxAbsCents: limits.maxUnitAmountCents },
        )
    if (!listedUntrusted) {
      if (parsedListed.kind === 'invalid') {
        issues.push({
          code: parsedListed.outOfRange ? 'value_out_of_range' : 'invalid_listed_price',
          severity: 'error',
          message: parsedListed.outOfRange
            ? `Preço anunciado fora do teto permitido ("${parsedListed.rawText}").`
            : `Preço anunciado inválido ("${parsedListed.rawText}").`,
        })
      } else if (parsedListed.kind === 'valid') {
        if (parsedListed.isExplicitZero) {
          issues.push({
            code: 'explicit_zero_listed_price',
            severity: 'warning',
            message: 'Preço anunciado R$ 0,00 explícito.',
          })
        }
        if (parsedListed.ambiguousSeparator) {
          issues.push({
            code: 'ambiguous_separator',
            severity: 'warning',
            message: `Preço anunciado "${parsedListed.rawText}" contém ponto sem vírgula; interpretado como milhar pt-BR (${formatBrlCents(parsedListed.cents)}).`,
          })
        }
        if (parsedListed.roundingAdjusted) {
          issues.push({
            code: 'sale_price_rounding_applied',
            severity: 'warning',
            message: `Preço anunciado arredondado para centavos (${formatBrlCents(parsedListed.cents)}).`,
          })
        }
      }
    }

    const dateUntrusted = inspectInputCellFormula(entryDateCell, 'Data de entrada', issues)
    const parsedEntryDate = parseEntryDateCell(entryDateCell, file.date1904)
    if (!dateUntrusted) {
      if (parsedEntryDate.invalid) {
        issues.push({
          code: 'invalid_entry_date',
          severity: 'error',
          message: `Data de entrada inválida ("${parsedEntryDate.raw ?? ''}").`,
        })
      } else if (parsedEntryDate.date.precision === 'unknown') {
        issues.push({
          code: 'missing_entry_date',
          severity: 'warning',
          message:
            'Data de entrada ausente (preservada como desconhecida; não entra em cálculo de giro).',
        })
      }
    }

    const hasPendingReview = issues.some((i) => i.severity === 'warning' || i.severity === 'error')

    countsByKind.data_stock += 1
    stockRows.push({
      id: `${sheetKey}::stock::r${row.rowNumber}`,
      stableOriginKey: buildStableOriginKey(
        file.contentSha256,
        sheet.sheetIndex,
        row.rowNumber,
        MIGRATION_MAPPING_VERSION,
      ),
      provenance,
      rawProductName,
      normalizedProductName: rawProductName,
      isNumericProductName,
      quantity: parsedQty.quantity,
      rawQuantity: parsedQty.rawText || null,
      unitCostCents: parsedCost.cents,
      rawUnitCost: parsedCost.rawText || null,
      isExplicitZeroCost: parsedCost.isExplicitZero,
      listedPriceCents: parsedListed.cents,
      rawListedPrice: parsedListed.rawText || null,
      isExplicitZeroListedPrice: parsedListed.isExplicitZero,
      category: categoryCell?.displayText.trim() || null,
      condition: conditionCell?.displayText.trim() || null,
      operationalStatus: statusCell?.displayText.trim() || null,
      entryDate: parsedEntryDate.date,
      rawEntryDate: parsedEntryDate.raw,
      notes: notesCell?.displayText.trim() || null,
      issues,
      hasPendingReview,
      defaultSelected: !hasPendingReview && rawProductName !== null && parsedQty.quantity !== null,
      requiresConfirmation: hasPendingReview,
    })
  }

  let sumCostBig: AggregateMoneyCents = 0n
  let sumListedBig: AggregateMoneyCents = 0n
  let sumQty = 0
  let excludedFromRecalculationCount = 0

  for (const row of stockRows) {
    if (row.quantity !== null) {
      sumQty += row.quantity
    }
    if (row.unitCostCents !== null && row.quantity !== null) {
      sumCostBig += BigInt(row.unitCostCents) * BigInt(row.quantity)
    } else {
      excludedFromRecalculationCount += 1
    }
    if (row.listedPriceCents !== null && row.quantity !== null) {
      sumListedBig += BigInt(row.listedPriceCents) * BigInt(row.quantity)
    }
  }

  const calculatedTotalCostCents = safeBigIntToMoneyCents(sumCostBig)
  const calculatedTotalRevenueCents = safeBigIntToMoneyCents(sumListedBig)

  const ledger: SheetRowClassificationLedger = {
    totalRowsRead: sheet.rows.length,
    countsByKind,
    excludedRows,
    substantiveIgnoredAfterTotalCount: 0,
  }

  const pendingRowsCount = stockRows.filter((r) => r.hasPendingReview).length
  const completeRowsCount = stockRows.length - pendingRowsCount

  return {
    sheetKey,
    fileId: file.fileId,
    fileName: file.fileName,
    contentSha256: file.contentSha256,
    sheetName: sheet.name,
    sheetIndex: sheet.sheetIndex,
    isHiddenSheet: sheet.isHidden,
    mappingVersion: MIGRATION_MAPPING_VERSION,
    preparedAt: file.preparedAt,
    targetMode: 'initial_stock',
    detectedLayoutKind: stockRows.length === 0 ? 'empty_sheet' : profile.layoutKind,
    isEmptySheet: stockRows.length === 0,
    isPatrimonyNotice: false,
    suggestedCompetence,
    headerRowNumber: mapping.headerRowNumber,
    salesRows: [],
    stockRows,
    controlRows,
    expenseRows: [],
    ledger,
    totals: {
      calculatedTotalCostCents,
      calculatedTotalRevenueCents,
      calculatedTotalCostAggregateCents: sumCostBig,
      calculatedTotalRevenueAggregateCents: sumListedBig,
      calculatedTotalQuantity: sumQty,
      sheetControlTotalCostCents: null,
      sheetControlTotalCostSource: 'absent',
      sheetControlTotalRevenueCents: null,
      sheetControlTotalRevenueSource: 'absent',
      totalCostReconciliationDiffCents: null,
      totalRevenueReconciliationDiffCents: null,
      excludedFromRecalculationCount,
      excludedFromRecalculationInformedCostCents: null,
      excludedFromRecalculationInformedRevenueCents: null,
      reconciliationOverflow:
        calculatedTotalCostCents === null || calculatedTotalRevenueCents === null,
    },
    pendingRowsCount,
    completeRowsCount,
    sheetIssues,
    sheetWarnings,
  }
}

/**
 * Gera a prévia temporária de preparação de uma aba (sem qualquer operação de escrita
 * ou alteração de dados efetivos do domínio).
 */
export function buildSheetPreview(
  file: RawParsedFile,
  sheet: RawParsedSheet,
  profile: DetectedSheetProfile,
  options: BuildSheetPreviewOptions,
): PreparedSheetPreview {
  const limits = options.limits ?? DEFAULT_MIGRATION_LIMITS
  const suggestedCompetence = options.competenceOverride ?? profile.suggestedCompetence

  if (profile.layoutKind === 'patrimony_optional') {
    const countsByKind = createEmptyCountsByKind()
    const excludedRows: ExcludedRowSummary[] = sheet.rows.map((row) => {
      countsByKind.ignored_other += 1
      return {
        rowNumber: row.rowNumber,
        kind: 'ignored_other',
        reason: 'Aba patrimonial opcional (reservada para MIG-04; não entra em vendas ou estoque).',
        previewText: buildRowPreviewText(row),
        hasSubstantiveData: false,
      }
    })
    const sheetIssues = collectSharedFileSheetIssues(file, sheet)
    const sheetWarnings = [
      ...sheetIssues.map((i) => i.message),
      'Aba identificada como histórico patrimonial opcional. A importação patrimonial segue em MIG-04 (D-17/D-23) e não entra em vendas históricas ou estoque.',
    ]

    return {
      sheetKey: buildSheetKey(file.fileId, sheet.sheetIndex),
      fileId: file.fileId,
      fileName: file.fileName,
      contentSha256: file.contentSha256,
      sheetName: sheet.name,
      sheetIndex: sheet.sheetIndex,
      isHiddenSheet: sheet.isHidden,
      mappingVersion: MIGRATION_MAPPING_VERSION,
      preparedAt: file.preparedAt,
      targetMode: options.targetMode,
      detectedLayoutKind: 'patrimony_optional',
      isEmptySheet: false,
      isPatrimonyNotice: true,
      suggestedCompetence,
      headerRowNumber: profile.headerRowNumber,
      salesRows: [],
      stockRows: [],
      controlRows: [],
      expenseRows: [],
      ledger: {
        totalRowsRead: sheet.rows.length,
        countsByKind,
        excludedRows,
        substantiveIgnoredAfterTotalCount: 0,
      },
      totals: {
        calculatedTotalCostCents: parseMoneyCents(0),
        calculatedTotalRevenueCents: parseMoneyCents(0),
        calculatedTotalCostAggregateCents: 0n,
        calculatedTotalRevenueAggregateCents: 0n,
        calculatedTotalQuantity: 0,
        sheetControlTotalCostCents: null,
        sheetControlTotalCostSource: 'absent',
        sheetControlTotalRevenueCents: null,
        sheetControlTotalRevenueSource: 'absent',
        totalCostReconciliationDiffCents: null,
        totalRevenueReconciliationDiffCents: null,
        excludedFromRecalculationCount: 0,
        excludedFromRecalculationInformedCostCents: null,
        excludedFromRecalculationInformedRevenueCents: null,
        reconciliationOverflow: false,
      },
      pendingRowsCount: 0,
      completeRowsCount: 0,
      sheetIssues,
      sheetWarnings,
    }
  }

  if (options.targetMode === 'initial_stock') {
    return buildStockSheetPreview(
      file,
      sheet,
      profile,
      options.stockMapping ?? profile.stockMapping,
      suggestedCompetence,
      limits,
    )
  }

  return buildSalesSheetPreview(
    file,
    sheet,
    profile,
    options.salesMapping ?? profile.salesMapping,
    suggestedCompetence,
    limits,
  )
}
