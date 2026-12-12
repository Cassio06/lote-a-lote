import { summarizeSheetSelection } from './selection'
import type {
  DetectedLayoutKind,
  PreparedSalesRow,
  PreparedSheetPreview,
  PreparedStockRow,
  RowIssue,
  SheetLocalSelectionState,
} from './types'

export type MigrationPreviewReportSheet =
  | {
    readonly status: 'prepared'
    readonly preview: PreparedSheetPreview
    readonly selection: SheetLocalSelectionState
  }
  | {
    readonly status: 'skipped' | 'failed'
    readonly fileName: string
    readonly contentSha256: string
    readonly sheetName: string
    readonly sheetIndex: number
    readonly layoutKind: DetectedLayoutKind
    readonly reason: string
  }

interface RejectedPreviewReportFile {
  readonly fileName: string
  readonly contentSha256: string | null
  readonly reasonCode: string
}

function cents(value: number | bigint | null): string | null {
  return value === null ? null : value.toString()
}

function issueCodes(issues: readonly RowIssue[]) {
  return issues.map(({ code, severity }) => ({ code, severity }))
}

function moneySubtotal(total: bigint, knownRows: number, totalRows: number) {
  return { subtotalCents: knownRows > 0 ? cents(total) : null, knownRows, totalRows }
}

function projectCandidateRows(preview: PreparedSheetPreview, selection: SheetLocalSelectionState) {
  const selectedIds = new Set(selection.selectedRowIds)
  const locallyConfirmedIds = new Set(selection.confirmedPendingRowIds)
  const projectRow = (row: PreparedSalesRow | PreparedStockRow) => ({
    rowNumber: row.provenance.rowNumber,
    selected: selectedIds.has(row.id),
    pending: row.hasPendingReview,
    requiresConfirmation: row.requiresConfirmation,
    pendingSelectionAcknowledged: selectedIds.has(row.id) && locallyConfirmedIds.has(row.id),
    issues: issueCodes(row.issues),
    quantity: row.quantity,
    unitCostCents: cents(row.unitCostCents),
    isExplicitZeroCost: row.isExplicitZeroCost,
  })

  const summary = summarizeSheetSelection(preview, selection)
  const selectionCounts = {
    totalCandidateRows: summary.totalCandidateRows,
    selectedRowsCount: summary.selectedRowsCount,
    selectedReadyRowsCount: summary.selectedReadyRowsCount,
    selectedPendingRowsCount: summary.selectedPendingRowsCount,
    unselectedPendingRowsCount: summary.unselectedPendingRowsCount,
    selectedQuantity: summary.selectedQuantity,
  }
  const { selectedCostAggregateCents, selectedRevenueAggregateCents } = summary
  const { totals } = preview

  if (preview.targetMode === 'initial_stock') {
    const withCost = (row: PreparedStockRow) => row.quantity !== null && row.unitCostCents !== null
    const withListedPrice = (row: PreparedStockRow) => row.quantity !== null && row.listedPriceCents !== null
    const selectedStock = preview.stockRows.filter((row) => selectedIds.has(row.id))
    return {
      stockRows: preview.stockRows.map((row) => ({
        ...projectRow(row),
        listedPriceCents: cents(row.listedPriceCents),
        isExplicitZeroListedPrice: row.isExplicitZeroListedPrice,
        entryDate: row.entryDate,
      })),
      totals: {
        quantity: totals.calculatedTotalQuantity,
        cost: moneySubtotal(totals.calculatedTotalCostAggregateCents, preview.stockRows.filter(withCost).length, preview.stockRows.length),
        listedPrice: moneySubtotal(totals.calculatedTotalRevenueAggregateCents, preview.stockRows.filter(withListedPrice).length, preview.stockRows.length),
      },
      selection: {
        ...selectionCounts,
        cost: moneySubtotal(selectedCostAggregateCents, selectedStock.filter(withCost).length, selectedStock.length),
        listedPrice: moneySubtotal(selectedRevenueAggregateCents, selectedStock.filter(withListedPrice).length, selectedStock.length),
      },
    }
  }

  const withCost = (row: PreparedSalesRow) => row.calculatedTotalCostCents !== null
  const withRevenue = (row: PreparedSalesRow) => row.calculatedTotalRevenueCents !== null
  const selectedSales = preview.salesRows.filter((row) => selectedIds.has(row.id))
  return {
    salesRows: preview.salesRows.map((row) => ({
      ...projectRow(row),
      isCompleteBasicFields: row.isCompleteBasicFields,
      isNumericProductName: row.isNumericProductName,
      unitSalePriceCents: cents(row.unitSalePriceCents),
      isExplicitZeroSalePrice: row.isExplicitZeroSalePrice,
      calculatedTotalCostCents: cents(row.calculatedTotalCostCents),
      informedTotalCostCents: cents(row.informedTotalCostCents),
      informedTotalCostSource: row.informedTotalCostSource,
      totalCostDifferenceCents: cents(row.totalCostDifferenceCents),
      calculatedTotalRevenueCents: cents(row.calculatedTotalRevenueCents),
      informedTotalRevenueCents: cents(row.informedTotalRevenueCents),
      informedTotalRevenueSource: row.informedTotalRevenueSource,
      totalRevenueDifferenceCents: cents(row.totalRevenueDifferenceCents),
    })),
    totals: {
      quantity: totals.calculatedTotalQuantity,
      cost: moneySubtotal(totals.calculatedTotalCostAggregateCents, preview.salesRows.filter(withCost).length, preview.salesRows.length),
      revenue: moneySubtotal(totals.calculatedTotalRevenueAggregateCents, preview.salesRows.filter(withRevenue).length, preview.salesRows.length),
      sheetControlTotalCostCents: cents(totals.sheetControlTotalCostCents),
      sheetControlTotalCostSource: totals.sheetControlTotalCostSource,
      sheetControlTotalRevenueCents: cents(totals.sheetControlTotalRevenueCents),
      sheetControlTotalRevenueSource: totals.sheetControlTotalRevenueSource,
      totalCostReconciliationDiffCents: cents(totals.totalCostReconciliationDiffCents),
      totalRevenueReconciliationDiffCents: cents(totals.totalRevenueReconciliationDiffCents),
      excludedFromRecalculationCount: totals.excludedFromRecalculationCount,
      excludedFromRecalculationInformedCostCents: cents(totals.excludedFromRecalculationInformedCostCents),
      excludedFromRecalculationInformedRevenueCents: cents(totals.excludedFromRecalculationInformedRevenueCents),
      reconciliationOverflow: totals.reconciliationOverflow,
    },
    selection: {
      ...selectionCounts,
      cost: moneySubtotal(selectedCostAggregateCents, selectedSales.filter(withCost).length, selectedSales.length),
      revenue: moneySubtotal(selectedRevenueAggregateCents, selectedSales.filter(withRevenue).length, selectedSales.length),
    },
  }
}

function projectSheet(sheet: MigrationPreviewReportSheet) {
  if (sheet.status !== 'prepared') {
    const { status, fileName, contentSha256, sheetName, sheetIndex, layoutKind, reason } = sheet
    return { status, fileName, contentSha256, sheetName, sheetIndex, layoutKind, reason }
  }

  const { preview } = sheet
  return {
    status: sheet.status,
    fileName: preview.fileName,
    contentSha256: preview.contentSha256,
    sheetName: preview.sheetName,
    sheetIndex: preview.sheetIndex,
    layoutKind: preview.detectedLayoutKind,
    importMode: preview.targetMode,
    headerRowNumber: preview.headerRowNumber,
    hiddenSheet: preview.isHiddenSheet,
    emptySheet: preview.isEmptySheet,
    patrimonyNotice: preview.isPatrimonyNotice,
    preparedAt: preview.preparedAt,
    mappingVersion: preview.mappingVersion,
    competence: preview.suggestedCompetence,
    completeRowsCount: preview.completeRowsCount,
    pendingRowsCount: preview.pendingRowsCount,
    issues: issueCodes(preview.sheetIssues),
    classification: {
      totalRowsRead: preview.ledger.totalRowsRead,
      countsByKind: preview.ledger.countsByKind,
      substantiveIgnoredAfterTotalCount: preview.ledger.substantiveIgnoredAfterTotalCount,
      excludedRows: preview.ledger.excludedRows.map(({ rowNumber, kind, hasSubstantiveData }) => ({
        rowNumber, kind, hasSubstantiveData,
      })),
    },
    controlRows: preview.controlRows.map((row) => ({
      rowNumber: row.rowNumber,
      kind: row.kind,
      hasFormula: row.hasFormula,
      informedTotalCostCents: cents(row.informedTotalCostCents),
      informedTotalRevenueCents: cents(row.informedTotalRevenueCents),
      informedTotalQuantity: row.informedTotalQuantity,
    })),
    expenseRows: preview.expenseRows.map((row) => ({
      rowNumber: row.provenance.rowNumber,
      percentBasisPoints: row.percentBasisPoints,
      baseKind: row.baseKind,
      baseCents: cents(row.baseCents),
      calculatedAmountCents: cents(row.calculatedAmountCents),
      informedAmountCents: cents(row.informedAmountCents),
      informedAmountSource: row.informedAmountSource,
      divergenceCents: cents(row.divergenceCents),
      pending: row.hasPendingReview,
      issues: issueCodes(row.issues),
    })),
    ...projectCandidateRows(preview, sheet.selection),
  }
}

/** Serializa o resultado local sem incluir as células brutas nem os identificadores de sessão. */
export function buildMigrationPreviewReportFile(input: {
  readonly sheets: readonly MigrationPreviewReportSheet[]
  readonly rejectedFiles: readonly RejectedPreviewReportFile[]
}) {
  const report = {
    schemaVersion: 'migration-preview-report.v1',
    effect: 'preview_only',
    sheets: input.sheets.map(projectSheet),
    rejectedFiles: input.rejectedFiles.map(({ fileName, contentSha256, reasonCode }) => ({
      fileName, contentSha256, reasonCode,
    })),
  }
  return {
    filename: 'relatorio-previa-migracao.json',
    mimeType: 'application/json;charset=utf-8',
    content: JSON.stringify(report, null, 2),
  }
}
