import {
  parseLegacyBusinessDate,
  parseMoneyCents,
  type LegacyBusinessDate,
  type MoneyCents,
} from '../domain/contracts'
import { formatBrlCents } from '../domain/acquisitions'
import {
  isExpenseSectionHeaderText,
  isFinalReportControlText,
  isTotalControlText,
  normalizeTextToken,
} from './layoutDetector'
import { MIGRATION_MAPPING_VERSION } from './limits'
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
  RowIssue,
  SalesColumnMapping,
  StockColumnMapping,
} from './types'

export interface BuildSheetPreviewOptions {
  readonly targetMode: ImportTargetMode
  readonly salesMapping?: SalesColumnMapping
  readonly stockMapping?: StockColumnMapping
  readonly competenceOverride?: LegacyBusinessDate | null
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

  const raw = cell.displayText.trim()

  // Data serial numérica do Excel
  if (cell.valueType === 'number' && typeof cell.rawValue === 'number' && (cell.isDateFormat || cell.rawValue > 20_000)) {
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
): {
  readonly cents: MoneyCents | null
  readonly source: InformedAmountSource
} {
  if (!cell) {
    return { cents: null, source: 'absent' }
  }

  if (cell.hasFormula) {
    if (cell.hasUntrustedFormulaPattern) {
      issues.push({
        code: 'untrusted_formula_isolated',
        severity: 'error',
        message: `Fórmula com padrão externo/inseguro em ${fieldLabel} isolada sem execução.`,
      })
    } else {
      issues.push({
        code: 'formula_cached_reference',
        severity: 'info',
        message: `${fieldLabel} contém fórmula (nunca executada); valor em cache usado apenas como referência.`,
      })
    }

    if (cell.valueType === 'error') {
      return { cents: null, source: 'invalid' }
    }

    const parsedCache = parsePtBrMoneyCell(cell.cachedValue)
    if (parsedCache.kind === 'absent') {
      return { cents: null, source: 'formula_cache' }
    }
    if (parsedCache.kind === 'invalid') {
      return { cents: null, source: 'invalid' }
    }
    return { cents: parsedCache.cents, source: 'formula_cache' }
  }

  const parsedDirect = parsePtBrMoneyCell(cell.rawValue)
  if (parsedDirect.kind === 'absent') {
    return { cents: null, source: 'absent' }
  }
  if (parsedDirect.kind === 'invalid') {
    return { cents: null, source: 'invalid' }
  }
  return { cents: parsedDirect.cents, source: 'direct' }
}

function inspectInputCellFormula(
  cell: RawSheetCell | undefined,
  fieldLabel: string,
  issues: RowIssue[],
): void {
  if (!cell?.hasFormula) {
    return
  }
  if (cell.hasUntrustedFormulaPattern) {
    issues.push({
      code: 'untrusted_formula_isolated',
      severity: 'error',
      message: `Fórmula potencialmente insegura em ${fieldLabel} isolada como texto sem execução.`,
    })
  } else {
    issues.push({
      code: 'input_formula_requires_review',
      severity: 'warning',
      message: `${fieldLabel} contém fórmula (nunca executada); confira o valor em cache antes da efetivação.`,
    })
  }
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

  // Se apenas colunas de total possuem fórmulas com cache 0 ou vazio (linha de modelo), ignora.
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
    if (cell.hasFormula && cell.cachedValue !== null && cell.cachedValue !== 0 && cell.cachedValue !== '0') {
      return false
    }
  }

  return true
}

function extractExpenseRowFromCells(
  row: RawSheetRow,
  provenance: PreparedProvenance,
  revenueBaseCents: MoneyCents | null,
  baseKind: 'calculated_revenue' | 'sheet_total_revenue' | 'unavailable',
): ExpenseConferenceRow | null {
  const orderedCells = Object.values(row.cells).sort((a, b) => a.colIndex - b.colIndex)
  if (orderedCells.length === 0) {
    return null
  }

  const label = findRowPrimaryLabel(row)
  const normalizedLabel = normalizeTextToken(label)
  if (normalizedLabel.length === 0) {
    return null
  }

  // Ignora subtítulos genéricos de coluna dentro da seção de despesas (ex.: "Descrição | % | Valor")
  if (
    normalizedLabel === 'descricao' ||
    normalizedLabel === 'despesa' ||
    normalizedLabel === 'tipo' ||
    normalizedLabel === 'percentual' ||
    normalizedLabel === 'valor'
  ) {
    return null
  }

  let percentCell: RawSheetCell | null = null
  let amountCell: RawSheetCell | null = null

  for (const cell of orderedCells) {
    const trimmed = cell.displayText.trim()
    if (trimmed.length === 0 && !cell.hasFormula) {
      continue
    }
    if (trimmed === label) {
      continue
    }

    const looksPercent =
      cell.isPercentFormat ||
      trimmed.endsWith('%') ||
      (cell.valueType === 'number' &&
        typeof cell.rawValue === 'number' &&
        cell.rawValue > 0 &&
        cell.rawValue < 1 &&
        !cell.isCurrencyFormat &&
        percentCell === null)

    if (looksPercent && percentCell === null) {
      percentCell = cell
      continue
    }

    const parsedMoney = parsePtBrMoneyCell(cell.hasFormula ? cell.cachedValue : cell.rawValue)
    if (parsedMoney.kind === 'valid' || cell.hasFormula) {
      amountCell = cell
    }
  }

  if (!percentCell && !amountCell) {
    return null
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
        message: 'Fórmula insegura em percentual de despesa isolada sem execução.',
      })
    }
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
    }
  }

  let informedAmountCents: MoneyCents | null = null
  let informedAmountSource: InformedAmountSource = 'absent'
  if (amountCell) {
    const parsedAmt = parseInformedTotalCell(amountCell, issues, `valor da despesa "${label}"`)
    informedAmountCents = parsedAmt.cents
    informedAmountSource = parsedAmt.source
  }

  let calculatedAmountCents: MoneyCents | null = null
  let roundingAdjusted = percentRoundingAdjusted
  if (percentBasisPoints !== null) {
    if (revenueBaseCents !== null) {
      const calc = calculatePercentOfCents(revenueBaseCents, percentBasisPoints)
      calculatedAmountCents = calc.amountCents
      roundingAdjusted = roundingAdjusted || calc.roundingAdjusted
      if (calc.roundingAdjusted) {
        issues.push({
          code: 'expense_rounding_applied',
          severity: 'info',
          message: `Valor calculado (${formatPtBrPercent(percentBasisPoints)} sobre ${formatBrlCents(revenueBaseCents)}) arredondado em centavos.`,
        })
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
  if (calculatedAmountCents !== null && informedAmountCents !== null && calculatedAmountCents !== informedAmountCents) {
    divergenceCents = parseMoneyCents(informedAmountCents - calculatedAmountCents, { allowNegative: true })
    issues.push({
      code: 'expense_divergence',
      severity: 'warning',
      message: `Divergência na despesa "${label}": calculado ${formatBrlCents(calculatedAmountCents)} vs informado/cache ${formatBrlCents(informedAmountCents)} (diferença ${formatBrlCents(divergenceCents)}).`,
    })
  }

  const hasFormula = Boolean(percentCell?.hasFormula || amountCell?.hasFormula)
  const noteParts: string[] = [
    'Linha única de conferência (CA-30): não gera lançamento duplicado de % e R$ nem cria desembolso de caixa.',
  ]
  if (percentBasisPoints !== null && informedAmountCents !== null) {
    noteParts.push('Percentual e valor em R$ consolidados na mesma linha para conferência.')
  }

  return {
    id: `${provenance.fileName}::${provenance.sheetName}::expense::${row.rowNumber}`,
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
  }
}

function buildSalesSheetPreview(
  file: RawParsedFile,
  sheet: RawParsedSheet,
  profile: DetectedSheetProfile,
  mapping: SalesColumnMapping,
  suggestedCompetence: LegacyBusinessDate,
): PreparedSheetPreview {
  const sheetKey = `${file.fileId}::${sheet.sheetIndex}`
  const salesRows: PreparedSalesRow[] = []
  const controlRows: ControlRowSummary[] = []
  const candidateExpenseRows: RawSheetRow[] = []
  const sheetWarnings: string[] = []

  if (mapping.productCol === null) {
    sheetWarnings.push(
      'Coluna de produto não mapeada. Selecione o mapeamento explícito das colunas para preparar a prévia.',
    )
  }

  const headerRowNum = mapping.headerRowNumber ?? 0
  let inPostTableSection = false
  let inExpensesSection = false
  let inFinalReportSection = false

  let sheetControlTotalCostCents: MoneyCents | null = null
  let sheetControlTotalRevenueCents: MoneyCents | null = null

  for (const row of sheet.rows) {
    if (row.rowNumber <= headerRowNum) {
      continue
    }

    const normalizedTexts = getRowTexts(row)
    const hasFinalReport = normalizedTexts.some(isFinalReportControlText)
    const hasExpenseHeader = normalizedTexts.some(isExpenseSectionHeaderText)
    const hasTotalControl = normalizedTexts.some(isTotalControlText)

    if (hasFinalReport) {
      inPostTableSection = true
      inExpensesSection = false
      inFinalReportSection = true
      controlRows.push({
        id: `${sheetKey}::ctrl::${row.rowNumber}`,
        kind: 'final_report',
        label: findRowPrimaryLabel(row) || 'RELATÓRIO FINAL',
        rowNumber: row.rowNumber,
        informedTotalCostCents: null,
        informedTotalRevenueCents: null,
        informedTotalQuantity: null,
        hasFormula: Object.values(row.cells).some((c) => c.hasFormula),
        rawSummaryText: Object.values(row.cells)
          .map((c) => c.displayText.trim())
          .filter(Boolean)
          .join(' · '),
      })
      continue
    }

    if (inFinalReportSection) {
      // Linhas do relatório final são registradas somente como controles, nunca como vendas ou despesas (CA-30).
      controlRows.push({
        id: `${sheetKey}::ctrl::${row.rowNumber}`,
        kind: 'final_report',
        label: findRowPrimaryLabel(row) || `Relatório final (linha ${row.rowNumber})`,
        rowNumber: row.rowNumber,
        informedTotalCostCents: null,
        informedTotalRevenueCents: null,
        informedTotalQuantity: null,
        hasFormula: Object.values(row.cells).some((c) => c.hasFormula),
        rawSummaryText: Object.values(row.cells)
          .map((c) => c.displayText.trim())
          .filter(Boolean)
          .join(' · '),
      })
      continue
    }

    if (hasExpenseHeader) {
      inPostTableSection = true
      inExpensesSection = true
      controlRows.push({
        id: `${sheetKey}::ctrl::${row.rowNumber}`,
        kind: 'section_header',
        label: findRowPrimaryLabel(row) || 'Custos variáveis',
        rowNumber: row.rowNumber,
        informedTotalCostCents: null,
        informedTotalRevenueCents: null,
        informedTotalQuantity: null,
        hasFormula: Object.values(row.cells).some((c) => c.hasFormula),
        rawSummaryText: Object.values(row.cells)
          .map((c) => c.displayText.trim())
          .filter(Boolean)
          .join(' · '),
      })
      continue
    }

    if (hasTotalControl) {
      inPostTableSection = true
      const dummyIssues: RowIssue[] = []
      const costCell = mapping.totalCostCol !== null ? row.cells[mapping.totalCostCol] : undefined
      const revCell = mapping.totalSalePriceCol !== null ? row.cells[mapping.totalSalePriceCol] : undefined
      const qtyCell = mapping.quantityCol !== null ? row.cells[mapping.quantityCol] : undefined

      const parsedTotalCost = parseInformedTotalCell(costCell, dummyIssues, 'TOTAL custo')
      const parsedTotalRev = parseInformedTotalCell(revCell, dummyIssues, 'TOTAL receita')
      const parsedTotalQty = parseQuantityCell(qtyCell?.hasFormula ? qtyCell.cachedValue : qtyCell?.rawValue)

      const label = findRowPrimaryLabel(row) || 'TOTAL'
      const isSubtotal = normalizeTextToken(label).includes('subtotal')

      if (!isSubtotal && sheetControlTotalCostCents === null && parsedTotalCost.cents !== null) {
        sheetControlTotalCostCents = parsedTotalCost.cents
      }
      if (!isSubtotal && sheetControlTotalRevenueCents === null && parsedTotalRev.cents !== null) {
        sheetControlTotalRevenueCents = parsedTotalRev.cents
      }

      controlRows.push({
        id: `${sheetKey}::ctrl::${row.rowNumber}`,
        kind: isSubtotal ? 'subtotal' : 'total',
        label,
        rowNumber: row.rowNumber,
        informedTotalCostCents: parsedTotalCost.cents,
        informedTotalRevenueCents: parsedTotalRev.cents,
        informedTotalQuantity: parsedTotalQty.quantity,
        hasFormula: Object.values(row.cells).some((c) => c.hasFormula),
        rawSummaryText: Object.values(row.cells)
          .map((c) => c.displayText.trim())
          .filter(Boolean)
          .join(' · '),
      })
      continue
    }

    if (inPostTableSection) {
      const primaryToken = normalizeTextToken(findRowPrimaryLabel(row))
      const matchesExpenseKeyword = EXPENSE_LABEL_KEYWORDS.some((kw) => primaryToken.includes(kw))
      if (inExpensesSection || matchesExpenseKeyword) {
        candidateExpenseRows.push(row)
      }
      continue
    }

    // Linha dentro da tabela de produtos (antes de TOTAL / Despesas / Relatório final)
    if (mapping.productCol === null || isBlankTemplateSalesRow(row, mapping)) {
      continue
    }

    const provenance: PreparedProvenance = {
      fileName: file.fileName,
      contentSha256: file.contentSha256,
      sheetName: sheet.name,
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

    // Produto (preserva original inclusive quando numérico)
    inspectInputCellFormula(productCell, 'Produto', issues)
    const rawProductName =
      productCell && productCell.displayText.trim().length > 0
        ? productCell.displayText.trim()
        : null
    const isNumericProductName =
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
    inspectInputCellFormula(unitCostCell, 'Custo unitário', issues)
    const parsedUnitCost = parsePtBrMoneyCell(
      unitCostCell?.hasFormula ? unitCostCell.cachedValue : unitCostCell?.rawValue,
    )
    if (parsedUnitCost.kind === 'absent') {
      issues.push({
        code: 'missing_unit_cost',
        severity: 'warning',
        message: 'Custo unitário ausente/desconhecido (não presumido como R$ 0,00).',
      })
    } else if (parsedUnitCost.kind === 'invalid') {
      issues.push({
        code: 'invalid_unit_cost',
        severity: 'error',
        message: `Custo unitário inválido ("${parsedUnitCost.rawText}").`,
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
      if (parsedUnitCost.roundingAdjusted) {
        issues.push({
          code: 'cost_rounding_applied',
          severity: 'warning',
          message: `Custo unitário arredondado para centavos (${formatBrlCents(parsedUnitCost.cents)}) a partir de "${parsedUnitCost.rawText}".`,
        })
      }
    }

    // Quantidade
    inspectInputCellFormula(quantityCell, 'Quantidade', issues)
    const parsedQty = parseQuantityCell(
      quantityCell?.hasFormula ? quantityCell.cachedValue : quantityCell?.rawValue,
    )
    if (parsedQty.kind === 'absent') {
      issues.push({
        code: 'missing_quantity',
        severity: 'warning',
        message: 'Quantidade ausente/desconhecida: não presumida como 0 ou 1.',
      })
    } else if (parsedQty.kind === 'invalid') {
      issues.push({
        code: 'invalid_quantity',
        severity: 'error',
        message: `Quantidade inválida ("${parsedQty.rawText}").`,
      })
    } else if (parsedQty.isExplicitZero) {
      issues.push({
        code: 'explicit_zero_quantity',
        severity: 'warning',
        message: 'Quantidade zero explícita (0): exige confirmação.',
      })
    }

    // Preço de venda unitário
    inspectInputCellFormula(unitSalePriceCell, 'Preço de venda unitário', issues)
    const parsedUnitSalePrice = parsePtBrMoneyCell(
      unitSalePriceCell?.hasFormula ? unitSalePriceCell.cachedValue : unitSalePriceCell?.rawValue,
    )
    if (parsedUnitSalePrice.kind === 'absent') {
      issues.push({
        code: 'missing_unit_sale_price',
        severity: 'warning',
        message: 'Preço de venda unitário ausente/desconhecido.',
      })
    } else if (parsedUnitSalePrice.kind === 'invalid') {
      issues.push({
        code: 'invalid_unit_sale_price',
        severity: 'error',
        message: `Preço de venda unitário inválido ("${parsedUnitSalePrice.rawText}").`,
      })
    } else {
      if (parsedUnitSalePrice.isExplicitZero) {
        issues.push({
          code: 'explicit_zero_sale_price',
          severity: 'warning',
          message: 'Preço de venda unitário R$ 0,00 explícito: exige confirmação.',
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

    // Conferência independente de totais (custo × qtd e preço × qtd vs informado/cache)
    const calculatedTotalCostCents =
      parsedUnitCost.cents !== null && parsedQty.quantity !== null
        ? parseMoneyCents(parsedUnitCost.cents * parsedQty.quantity, { allowNegative: true })
        : null
    const calculatedTotalRevenueCents =
      parsedUnitSalePrice.cents !== null && parsedQty.quantity !== null
        ? parseMoneyCents(parsedUnitSalePrice.cents * parsedQty.quantity, { allowNegative: true })
        : null

    const informedCost = parseInformedTotalCell(totalCostCell, issues, 'Custo total por item')
    const informedRevenue = parseInformedTotalCell(totalSalePriceCell, issues, 'Preço de venda total por item')

    let totalCostDifferenceCents: MoneyCents | null = null
    if (
      calculatedTotalCostCents !== null &&
      informedCost.cents !== null &&
      calculatedTotalCostCents !== informedCost.cents
    ) {
      totalCostDifferenceCents = parseMoneyCents(informedCost.cents - calculatedTotalCostCents, {
        allowNegative: true,
      })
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
      totalRevenueDifferenceCents = parseMoneyCents(
        informedRevenue.cents - calculatedTotalRevenueCents,
        { allowNegative: true },
      )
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
        message: 'Somente competência mensal sugerida; data exata de venda e pagamento ausentes (sem lançamento de caixa).',
      })
    }

    const isCompleteBasicFields =
      rawProductName !== null &&
      parsedUnitCost.cents !== null &&
      parsedQty.quantity !== null &&
      parsedUnitSalePrice.cents !== null

    const hasPendingReview = issues.some((issue) => issue.severity === 'warning' || issue.severity === 'error')

    salesRows.push({
      id: `${sheetKey}::sales::${row.rowNumber}`,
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
    })
  }

  // Soma independente das linhas candidatas
  let sumCost = 0
  let sumRevenue = 0
  let sumQuantity = 0
  for (const row of salesRows) {
    if (row.calculatedTotalCostCents !== null) {
      sumCost += row.calculatedTotalCostCents
    }
    if (row.calculatedTotalRevenueCents !== null) {
      sumRevenue += row.calculatedTotalRevenueCents
    }
    if (row.quantity !== null) {
      sumQuantity += row.quantity
    }
  }

  const calculatedTotalCostCents = parseMoneyCents(sumCost, { allowNegative: true })
  const calculatedTotalRevenueCents = parseMoneyCents(sumRevenue, { allowNegative: true })

  const totalCostReconciliationDiffCents =
    sheetControlTotalCostCents !== null
      ? parseMoneyCents(sheetControlTotalCostCents - calculatedTotalCostCents, { allowNegative: true })
      : null
  const totalRevenueReconciliationDiffCents =
    sheetControlTotalRevenueCents !== null
      ? parseMoneyCents(sheetControlTotalRevenueCents - calculatedTotalRevenueCents, { allowNegative: true })
      : null

  // Consolida cada despesa variável como uma única linha de conferência (CA-30)
  const expenseBaseKind: 'calculated_revenue' | 'sheet_total_revenue' | 'unavailable' =
    calculatedTotalRevenueCents > 0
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
      rowNumber: rawExpRow.rowNumber,
      mappingVersion: MIGRATION_MAPPING_VERSION,
      preparedAt: file.preparedAt,
    }
    const built = extractExpenseRowFromCells(rawExpRow, provenance, expenseBaseCents, expenseBaseKind)
    if (built) {
      expenseRows.push(built)
    }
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
    totals: {
      calculatedTotalCostCents,
      calculatedTotalRevenueCents,
      calculatedTotalQuantity: sumQuantity,
      sheetControlTotalCostCents,
      sheetControlTotalRevenueCents,
      totalCostReconciliationDiffCents,
      totalRevenueReconciliationDiffCents,
    },
    pendingRowsCount,
    completeRowsCount,
    sheetWarnings,
  }
}

function buildStockSheetPreview(
  file: RawParsedFile,
  sheet: RawParsedSheet,
  profile: DetectedSheetProfile,
  mapping: StockColumnMapping,
  suggestedCompetence: LegacyBusinessDate,
): PreparedSheetPreview {
  const sheetKey = `${file.fileId}::${sheet.sheetIndex}`
  const stockRows: PreparedStockRow[] = []
  const controlRows: ControlRowSummary[] = []
  const sheetWarnings: string[] = []

  if (mapping.productCol === null) {
    sheetWarnings.push(
      'Coluna de produto/título não mapeada para estoque inicial. Defina o mapeamento explícito antes de prosseguir.',
    )
  }

  const headerRowNum = mapping.headerRowNumber ?? 0

  for (const row of sheet.rows) {
    if (row.rowNumber <= headerRowNum) {
      continue
    }

    const normalizedTexts = getRowTexts(row)
    if (normalizedTexts.some(isTotalControlText) || normalizedTexts.some(isFinalReportControlText)) {
      controlRows.push({
        id: `${sheetKey}::ctrl::${row.rowNumber}`,
        kind: normalizedTexts.some(isFinalReportControlText) ? 'final_report' : 'total',
        label: findRowPrimaryLabel(row) || 'TOTAL',
        rowNumber: row.rowNumber,
        informedTotalCostCents: null,
        informedTotalRevenueCents: null,
        informedTotalQuantity: null,
        hasFormula: Object.values(row.cells).some((c) => c.hasFormula),
        rawSummaryText: Object.values(row.cells)
          .map((c) => c.displayText.trim())
          .filter(Boolean)
          .join(' · '),
      })
      continue
    }

    if (mapping.productCol === null) {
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
    ].some((c) => c !== undefined && c.displayText.trim().length > 0)

    if (!hasAnyMappedContent) {
      continue
    }

    const provenance: PreparedProvenance = {
      fileName: file.fileName,
      contentSha256: file.contentSha256,
      sheetName: sheet.name,
      rowNumber: row.rowNumber,
      mappingVersion: MIGRATION_MAPPING_VERSION,
      preparedAt: file.preparedAt,
    }

    const issues: RowIssue[] = []

    inspectInputCellFormula(productCell, 'Produto', issues)
    const rawProductName =
      productCell && productCell.displayText.trim().length > 0
        ? productCell.displayText.trim()
        : null
    const isNumericProductName =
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

    inspectInputCellFormula(quantityCell, 'Quantidade', issues)
    const parsedQty = parseQuantityCell(
      quantityCell?.hasFormula ? quantityCell.cachedValue : quantityCell?.rawValue,
    )
    if (parsedQty.kind === 'absent') {
      issues.push({
        code: 'missing_quantity',
        severity: 'warning',
        message: 'Quantidade real ausente (não presumida como 1).',
      })
    } else if (parsedQty.kind === 'invalid') {
      issues.push({
        code: 'invalid_quantity',
        severity: 'error',
        message: `Quantidade inválida ("${parsedQty.rawText}").`,
      })
    } else if (parsedQty.isExplicitZero) {
      issues.push({
        code: 'explicit_zero_quantity',
        severity: 'warning',
        message: 'Quantidade zero explícita em estoque inicial.',
      })
    }

    inspectInputCellFormula(costCell, 'Custo unitário', issues)
    const parsedCost = parsePtBrMoneyCell(
      costCell?.hasFormula ? costCell.cachedValue : costCell?.rawValue,
    )
    if (parsedCost.kind === 'absent') {
      issues.push({
        code: 'missing_unit_cost',
        severity: 'warning',
        message: 'Custo unitário desconhecido (ausente; lucro individual ficará indisponível até complemento).',
      })
    } else if (parsedCost.kind === 'invalid') {
      issues.push({
        code: 'invalid_unit_cost',
        severity: 'error',
        message: `Custo unitário inválido ("${parsedCost.rawText}").`,
      })
    } else {
      if (parsedCost.isExplicitZero) {
        issues.push({
          code: 'explicit_zero_cost',
          severity: 'warning',
          message: 'Custo unitário R$ 0,00 explícito: exige confirmação.',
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

    inspectInputCellFormula(listedCell, 'Preço anunciado', issues)
    const parsedListed = parsePtBrMoneyCell(
      listedCell?.hasFormula ? listedCell.cachedValue : listedCell?.rawValue,
    )
    if (parsedListed.kind === 'invalid') {
      issues.push({
        code: 'invalid_listed_price',
        severity: 'error',
        message: `Preço anunciado inválido ("${parsedListed.rawText}").`,
      })
    } else if (parsedListed.kind === 'valid') {
      if (parsedListed.isExplicitZero) {
        issues.push({
          code: 'explicit_zero_listed_price',
          severity: 'warning',
          message: 'Preço anunciado R$ 0,00 explícito.',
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

    const parsedEntryDate = parseEntryDateCell(entryDateCell, file.date1904)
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
        message: 'Data de entrada ausente (preservada como desconhecida; não entra em cálculo de giro).',
      })
    }

    const hasPendingReview = issues.some((i) => i.severity === 'warning' || i.severity === 'error')

    stockRows.push({
      id: `${sheetKey}::stock::${row.rowNumber}`,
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
    })
  }

  let sumCost = 0
  let sumListed = 0
  let sumQty = 0
  for (const row of stockRows) {
    if (row.quantity !== null) {
      sumQty += row.quantity
    }
    if (row.unitCostCents !== null && row.quantity !== null) {
      sumCost += row.unitCostCents * row.quantity
    }
    if (row.listedPriceCents !== null && row.quantity !== null) {
      sumListed += row.listedPriceCents * row.quantity
    }
  }

  const pendingRowsCount = stockRows.filter((r) => r.hasPendingReview).length
  const completeRowsCount = stockRows.length - pendingRowsCount

  return {
    sheetKey,
    fileId: file.fileId,
    fileName: file.fileName,
    contentSha256: file.contentSha256,
    sheetName: sheet.name,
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
    totals: {
      calculatedTotalCostCents: parseMoneyCents(sumCost, { allowNegative: true }),
      calculatedTotalRevenueCents: parseMoneyCents(sumListed, { allowNegative: true }),
      calculatedTotalQuantity: sumQty,
      sheetControlTotalCostCents: null,
      sheetControlTotalRevenueCents: null,
      totalCostReconciliationDiffCents: null,
      totalRevenueReconciliationDiffCents: null,
    },
    pendingRowsCount,
    completeRowsCount,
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
  const suggestedCompetence = options.competenceOverride ?? profile.suggestedCompetence

  if (profile.layoutKind === 'patrimony_optional') {
    return {
      sheetKey: `${file.fileId}::${sheet.sheetIndex}`,
      fileId: file.fileId,
      fileName: file.fileName,
      contentSha256: file.contentSha256,
      sheetName: sheet.name,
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
      totals: {
        calculatedTotalCostCents: parseMoneyCents(0),
        calculatedTotalRevenueCents: parseMoneyCents(0),
        calculatedTotalQuantity: 0,
        sheetControlTotalCostCents: null,
        sheetControlTotalRevenueCents: null,
        totalCostReconciliationDiffCents: null,
        totalRevenueReconciliationDiffCents: null,
      },
      pendingRowsCount: 0,
      completeRowsCount: 0,
      sheetWarnings: [
        'Aba identificada como histórico patrimonial opcional. A importação patrimonial segue em MIG-04 (D-17/D-23) e não entra em vendas históricas ou estoque.',
      ],
    }
  }

  if (options.targetMode === 'initial_stock') {
    return buildStockSheetPreview(
      file,
      sheet,
      profile,
      options.stockMapping ?? profile.stockMapping,
      suggestedCompetence,
    )
  }

  return buildSalesSheetPreview(
    file,
    sheet,
    profile,
    options.salesMapping ?? profile.salesMapping,
    suggestedCompetence,
  )
}
