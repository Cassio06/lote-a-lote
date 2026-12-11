import type { LegacyBusinessDate, MoneyCents } from '../domain/contracts'
import type { AllowedMigrationExtension } from './limits'

export type MigrationErrorCode =
  | 'unsupported_extension'
  | 'file_too_large'
  | 'total_size_exceeded'
  | 'too_many_files'
  | 'corrupted_file'
  | 'active_content_rejected'
  | 'unsafe_archive_path'
  | 'xlsx_expansion_exceeded'
  | 'limit_exceeded'

export interface MigrationIssueError {
  readonly code: MigrationErrorCode
  readonly message: string
  readonly detail?: string
}

export type RawCellValueType = 'empty' | 'string' | 'number' | 'boolean' | 'error'

export interface RawSheetCell {
  readonly colIndex: number
  readonly colLetter: string
  readonly rowNumber: number
  readonly rawValue: string | number | boolean | null
  readonly displayText: string
  readonly valueType: RawCellValueType
  readonly hasFormula: boolean
  readonly formulaText: string | null
  readonly hasUntrustedFormulaPattern: boolean
  readonly cachedValue: string | number | boolean | null
  readonly isNumericStored: boolean
  readonly isPercentFormat: boolean
  readonly isCurrencyFormat: boolean
  readonly isDateFormat: boolean
}

export interface RawSheetRow {
  readonly rowNumber: number
  readonly cells: Readonly<Record<number, RawSheetCell>>
  readonly maxColIndex: number
}

export interface RawParsedSheet {
  readonly name: string
  readonly sheetIndex: number
  readonly rows: readonly RawSheetRow[]
  readonly rowCount: number
  readonly maxColumnCount: number
  readonly cellCount: number
  readonly hasAnyContent: boolean
}

export type CsvDelimiter = ';' | ',' | '\t'

export interface RawParsedFile {
  readonly fileId: string
  readonly fileName: string
  readonly extension: AllowedMigrationExtension
  readonly sizeBytes: number
  readonly contentSha256: string
  readonly preparedAt: string
  readonly detectedDelimiter: CsvDelimiter | null
  readonly date1904: boolean
  readonly sheets: readonly RawParsedSheet[]
}

export type ParsedFileOutcome =
  | {
      readonly ok: true
      readonly file: RawParsedFile
    }
  | {
      readonly ok: false
      readonly fileId: string
      readonly fileName: string
      readonly sizeBytes: number
      readonly contentSha256: string | null
      readonly error: MigrationIssueError
    }

export type DetectedLayoutKind =
  | 'monthly_sales'
  | 'initial_stock'
  | 'patrimony_optional'
  | 'custom_tabular'
  | 'empty_sheet'

export type ImportTargetMode = 'historical_sales' | 'initial_stock'

export interface SalesColumnMapping {
  readonly headerRowNumber: number | null
  readonly productCol: number | null
  readonly unitCostCol: number | null
  readonly quantityCol: number | null
  readonly totalCostCol: number | null
  readonly unitSalePriceCol: number | null
  readonly totalSalePriceCol: number | null
}

export interface StockColumnMapping {
  readonly headerRowNumber: number | null
  readonly productCol: number | null
  readonly quantityCol: number | null
  readonly unitCostCol: number | null
  readonly listedPriceCol: number | null
  readonly categoryCol: number | null
  readonly conditionCol: number | null
  readonly statusCol: number | null
  readonly entryDateCol: number | null
  readonly notesCol: number | null
}

export interface DetectedSheetProfile {
  readonly sheetName: string
  readonly sheetIndex: number
  readonly layoutKind: DetectedLayoutKind
  readonly layoutLabel: string
  readonly layoutReason: string
  readonly suggestedTargetMode: ImportTargetMode | null
  readonly requiresExplicitMapping: boolean
  readonly isEmptyTemplate: boolean
  readonly headerRowNumber: number | null
  readonly headerLabels: readonly { readonly colIndex: number; readonly colLetter: string; readonly label: string }[]
  readonly totalRowNumbers: readonly number[]
  readonly finalReportRowNumbers: readonly number[]
  readonly suggestedCompetence: LegacyBusinessDate
  readonly suggestedCompetenceSource: 'file_name' | 'sheet_content' | 'none'
  readonly salesMapping: SalesColumnMapping
  readonly stockMapping: StockColumnMapping
}

export type RowIssueCode =
  | 'numeric_product_name'
  | 'missing_product_name'
  | 'missing_quantity'
  | 'explicit_zero_quantity'
  | 'invalid_quantity'
  | 'missing_unit_cost'
  | 'explicit_zero_cost'
  | 'invalid_unit_cost'
  | 'missing_unit_sale_price'
  | 'explicit_zero_sale_price'
  | 'invalid_unit_sale_price'
  | 'total_cost_divergence'
  | 'total_revenue_divergence'
  | 'cost_rounding_applied'
  | 'sale_price_rounding_applied'
  | 'formula_cached_reference'
  | 'input_formula_requires_review'
  | 'untrusted_formula_isolated'
  | 'missing_competence_period'
  | 'exact_date_absent'
  | 'missing_entry_date'
  | 'invalid_entry_date'
  | 'invalid_listed_price'
  | 'explicit_zero_listed_price'
  | 'expense_divergence'
  | 'expense_base_unavailable'
  | 'expense_rounding_applied'

export interface RowIssue {
  readonly code: RowIssueCode
  readonly severity: 'error' | 'warning' | 'info'
  readonly message: string
}

export interface PreparedProvenance {
  readonly fileName: string
  readonly contentSha256: string
  readonly sheetName: string
  readonly rowNumber: number
  readonly mappingVersion: string
  readonly preparedAt: string
}

export type InformedAmountSource = 'direct' | 'formula_cache' | 'absent' | 'invalid'

export interface PreparedSalesRow {
  readonly id: string
  readonly provenance: PreparedProvenance
  readonly rawProductName: string | null
  readonly normalizedProductName: string | null
  readonly isNumericProductName: boolean
  readonly unitCostCents: MoneyCents | null
  readonly rawUnitCost: string | null
  readonly isExplicitZeroCost: boolean
  readonly quantity: number | null
  readonly rawQuantity: string | null
  readonly informedTotalCostCents: MoneyCents | null
  readonly informedTotalCostSource: InformedAmountSource
  readonly calculatedTotalCostCents: MoneyCents | null
  readonly totalCostDifferenceCents: MoneyCents | null
  readonly unitSalePriceCents: MoneyCents | null
  readonly rawUnitSalePrice: string | null
  readonly isExplicitZeroSalePrice: boolean
  readonly informedTotalRevenueCents: MoneyCents | null
  readonly informedTotalRevenueSource: InformedAmountSource
  readonly calculatedTotalRevenueCents: MoneyCents | null
  readonly totalRevenueDifferenceCents: MoneyCents | null
  readonly suggestedCompetence: LegacyBusinessDate
  readonly issues: readonly RowIssue[]
  readonly hasPendingReview: boolean
  readonly isCompleteBasicFields: boolean
}

export interface PreparedStockRow {
  readonly id: string
  readonly provenance: PreparedProvenance
  readonly rawProductName: string | null
  readonly normalizedProductName: string | null
  readonly isNumericProductName: boolean
  readonly quantity: number | null
  readonly rawQuantity: string | null
  readonly unitCostCents: MoneyCents | null
  readonly rawUnitCost: string | null
  readonly isExplicitZeroCost: boolean
  readonly listedPriceCents: MoneyCents | null
  readonly rawListedPrice: string | null
  readonly isExplicitZeroListedPrice: boolean
  readonly category: string | null
  readonly condition: string | null
  readonly operationalStatus: string | null
  readonly entryDate: LegacyBusinessDate
  readonly rawEntryDate: string | null
  readonly notes: string | null
  readonly issues: readonly RowIssue[]
  readonly hasPendingReview: boolean
}

export interface ControlRowSummary {
  readonly id: string
  readonly kind: 'total' | 'subtotal' | 'final_report' | 'section_header'
  readonly label: string
  readonly rowNumber: number
  readonly informedTotalCostCents: MoneyCents | null
  readonly informedTotalRevenueCents: MoneyCents | null
  readonly informedTotalQuantity: number | null
  readonly hasFormula: boolean
  readonly rawSummaryText: string
}

export interface ExpenseConferenceRow {
  readonly id: string
  readonly provenance: PreparedProvenance
  readonly label: string
  readonly percentBasisPoints: number | null
  readonly rawPercentText: string | null
  readonly baseKind: 'calculated_revenue' | 'sheet_total_revenue' | 'unavailable'
  readonly baseCents: MoneyCents | null
  readonly calculatedAmountCents: MoneyCents | null
  readonly informedAmountCents: MoneyCents | null
  readonly informedAmountSource: InformedAmountSource
  readonly divergenceCents: MoneyCents | null
  readonly hasFormula: boolean
  readonly roundingAdjusted: boolean
  readonly note: string
  readonly issues: readonly RowIssue[]
}

export interface SheetReconciliationTotals {
  readonly calculatedTotalCostCents: MoneyCents
  readonly calculatedTotalRevenueCents: MoneyCents
  readonly calculatedTotalQuantity: number
  readonly sheetControlTotalCostCents: MoneyCents | null
  readonly sheetControlTotalRevenueCents: MoneyCents | null
  readonly totalCostReconciliationDiffCents: MoneyCents | null
  readonly totalRevenueReconciliationDiffCents: MoneyCents | null
}

export interface PreparedSheetPreview {
  readonly sheetKey: string
  readonly fileId: string
  readonly fileName: string
  readonly contentSha256: string
  readonly sheetName: string
  readonly mappingVersion: string
  readonly preparedAt: string
  readonly targetMode: ImportTargetMode
  readonly detectedLayoutKind: DetectedLayoutKind
  readonly isEmptySheet: boolean
  readonly isPatrimonyNotice: boolean
  readonly suggestedCompetence: LegacyBusinessDate
  readonly headerRowNumber: number | null
  readonly salesRows: readonly PreparedSalesRow[]
  readonly stockRows: readonly PreparedStockRow[]
  readonly controlRows: readonly ControlRowSummary[]
  readonly expenseRows: readonly ExpenseConferenceRow[]
  readonly totals: SheetReconciliationTotals
  readonly pendingRowsCount: number
  readonly completeRowsCount: number
  readonly sheetWarnings: readonly string[]
}
