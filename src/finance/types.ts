import type { OpenPayables } from './payables'
import type { FiscalInput, FiscalRevenue } from './fiscalRevenue'
import type { MeiInput, MeiObligations } from './meiObligations'
import type { BoxInput, BoxStatement } from './cashBoxes'
import type { Category, ExpenseInput, ExpenseStatement } from './expenses'
import type { ActorSource, AggregateMoneyCents, CurrencyCode, MoneyCents } from '../domain/contracts'
import type {
  CashEntryDirection,
  CashEntryOrigin,
  FinanceQuery,
  FinancialObligationOrigin,
  FinancialObligationStatus,
  FreightMode,
  ManagerialLossCoverage,
  PaymentMethod,
  ReconciliationStatus,
} from '../domain/finance'
import type {
  SaleAdjustmentCostCompleteness,
  SaleAdjustmentKind,
  SaleChargeKind,
  SaleReceivableStatus,
  SignedMoneyCents,
} from '../domain/sales'
import type { PreSaleCostOrigin } from '../domain/technicalEvents'

export type OwnerTransferKind = 'withdrawal' | 'contribution'

export interface OwnerTransfer {
  readonly id: string
  readonly kind: OwnerTransferKind
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly paymentMethod: PaymentMethod | null
  readonly note: string | null
  readonly reversalOf: string | null
  readonly reason: string | null
}

export type OwnerTransferInput = {
  readonly companyId: string
  readonly idempotencyKey: string
} & (
  | Pick<OwnerTransfer, 'kind' | 'amountCents' | 'effectiveDate' | 'paymentMethod' | 'note'>
  | { readonly reversalOf: string; readonly reason: string }
)

export interface ProductWithdrawal {
  readonly id: string
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly effectiveDate: string
  readonly costCents: string | null
  readonly reason: string
  readonly reversedDate: string | null
  readonly reversalReason: string | null
}

export interface OwnerTransferStatement {
  readonly companyId: string
  readonly startDate: string
  readonly endDate: string
  readonly events: readonly OwnerTransfer[]
  readonly productWithdrawals?: readonly ProductWithdrawal[]
  readonly months: Readonly<Record<string, { withdrawnCents: string; contributedCents: string }>>
}

export interface OpeningEvent {
  readonly writeOff: boolean
  readonly id: string
  readonly amountCents: MoneyCents
  readonly effectiveDate: string
  readonly reversalOf: string | null
  readonly reason: string | null
  readonly recordedAt: string
}

export interface OpeningAccount {
  readonly balanceId: string
  readonly itemId: string | null
  readonly nature: 'receivable' | 'payable'
  readonly label: string | null
  readonly counterparty: string | null
  readonly dueDate: string | null
  readonly originalCents: MoneyCents
  readonly settledCents: MoneyCents
  readonly remainingCents: MoneyCents
  readonly history: readonly OpeningEvent[]
}

export interface OpeningStatement {
  readonly companyId: string
  readonly referenceDate: string | null
  readonly positionDate: string
  readonly businessDate: string
  readonly balances: readonly OpeningAccount[]
}

export type OpeningSettlementInput = {
  readonly expectedVersion: number
  readonly companyId: string
  readonly idempotencyKey: string
  readonly balanceId: string
  readonly itemId: string | null
} & (
  | { readonly kind: 'write_off'; readonly amountCents: MoneyCents; readonly effectiveDate: string; readonly reason: string }
  | { readonly kind: 'settle'; readonly amountCents: MoneyCents; readonly effectiveDate: string }
  | { readonly kind: 'reverse'; readonly reversalOf: string; readonly reason: string }
)

export function isFinanceMovement(commandType: FinanceCommandType): commandType is FinanceMovement {
  return (
    commandType !== 'create_financial_obligation' &&
    commandType !== 'record_financial_settlement' &&
    commandType !== 'reverse_financial_settlement'
  )
}

export type FinanceMovement = 'record_opening_settlement' | 'record_owner_transfer' | 'manage_expense' |
  'manage_cash_boxes' | 'manage_fiscal_settings' | 'manage_mei_obligations'
export type FinanceCommandType =
  | FinanceMovement
  | 'create_financial_obligation'
  | 'record_financial_settlement'
  | 'reverse_financial_settlement'

export type FinanceErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'validation'
  | 'duplicate_link'
  | 'idempotency_conflict'
  | 'command_abandoned'
  | 'version_conflict'
  | 'not_found'
  | 'network'
  | 'unknown'

export function isUncertainFinanceOutcome(code: FinanceErrorCode): boolean {
  return code === 'network' || code === 'unknown'
}

export type FinanceResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false
      readonly code: FinanceErrorCode
      readonly message: string
      readonly currentVersion?: number
    }

export interface FinancialObligationSummary {
  readonly expenseCategory?: Category | null
  readonly id: string
  readonly companyId: string
  readonly direction: 'payable'
  readonly obligationOrigin: FinancialObligationOrigin
  readonly originAcquisitionId: string | null
  readonly originItemId: string | null
  readonly originCostEntryId: string | null
  readonly counterpartyName: string | null
  readonly description: string
  readonly competenceDate: string
  readonly dueDate: string | null
  readonly currencyCode: CurrencyCode
  readonly originalAmountCents: MoneyCents
  readonly paidAmountCents: MoneyCents
  readonly remainingAmountCents: MoneyCents
  readonly status: FinancialObligationStatus
  readonly notes: string | null
  readonly recordedAt: string
  readonly updatedAt: string
  readonly version: number
  readonly acquisitionTitle: string | null
  readonly acquisitionCompetenceDate: string | null
  readonly itemSku: string | null
  readonly itemTitle: string | null
  readonly settlementCount: number
  readonly isOverdue: boolean
}

export interface FinancialSettlementItem {
  readonly id: string
  readonly obligationId: string
  readonly cashEntryId: string
  readonly settlementDate: string
  readonly amountCents: MoneyCents
  readonly paymentMethod: PaymentMethod | null
  readonly reconciliationStatus: ReconciliationStatus
  readonly notes: string | null
  readonly reversalOf?: string | null
  readonly reason?: string | null
  readonly actorUserId: string | null
  readonly actorSource: ActorSource
  readonly recordedAt: string
}

export interface FinancialObligationDetail {
  readonly businessDate: string
  readonly timezone: string
  readonly obligation: FinancialObligationSummary
  readonly settlements: readonly FinancialSettlementItem[]
}

export interface CashEntrySummary {
  readonly expenseCategory?: Category | null
  readonly id: string
  readonly companyId: string
  readonly entryDirection: CashEntryDirection
  readonly entryOrigin: CashEntryOrigin
  readonly settlementId: string | null
  readonly obligationId: string | null
  readonly originAcquisitionId: string | null
  readonly originItemId: string | null
  readonly originCostEntryId: string | null
  readonly originReservationId?: string | null
  readonly reservationPaymentId?: string | null
  readonly reservationRefundId?: string | null
  readonly originSaleId?: string | null
  readonly saleReceiptId?: string | null
  readonly saleChargeSettlementId?: string | null
  readonly saleRefundId?: string | null
  readonly saleChargeRecoveryId?: string | null
  readonly originExchangeId?: string | null
  readonly exchangeBootSettlementId?: string | null
  readonly effectiveDate: string
  readonly currencyCode: CurrencyCode
  readonly amountCents: MoneyCents
  readonly description: string
  readonly paymentMethod: PaymentMethod | null
  readonly reconciliationStatus: ReconciliationStatus
  readonly actorUserId: string | null
  readonly actorSource: ActorSource
  readonly recordedAt: string
  readonly counterpartyName: string | null
  readonly obligationCompetenceDate: string | null
  readonly obligationDueDate: string | null
  readonly acquisitionTitle: string | null
  readonly itemSku: string | null
  readonly itemTitle: string | null
  readonly reservationCustomerName?: string | null
  readonly saleCustomerName?: string | null
  readonly exchangeCounterpartyName?: string | null
}

export interface UnlinkedDirectCostItem {
  readonly costEntryId: string
  readonly itemId: string
  readonly itemSku: string
  readonly itemTitle: string
  readonly costOrigin: PreSaleCostOrigin
  readonly amountCents: MoneyCents
  readonly businessDate: string
  readonly description: string
  readonly recordedAt: string
}

export interface UnlinkedDirectCostsQuery {
  readonly search?: string
  readonly limit?: number
  readonly offset?: number
}

export interface UnlinkedDirectCostsPage {
  readonly companyId: string
  readonly totalUnlinkedCount: number
  readonly filteredTotalCount: number
  readonly limit: number
  readonly offset: number
  readonly hasMore: boolean
  readonly items: readonly UnlinkedDirectCostItem[]
}

export interface CashSummaryTotals {
  readonly entryCount: number
  readonly totalInflowsCents: AggregateMoneyCents
  readonly totalOutflowsCents: AggregateMoneyCents
  readonly netRegisteredMovementsCents: AggregateMoneyCents
}

export interface CashFilteredTotals extends CashSummaryTotals {
  readonly byOrigin: Record<FinancialObligationOrigin, AggregateMoneyCents> & {
    readonly general_expense_reversal?: AggregateMoneyCents
    readonly reservation_receipt?: AggregateMoneyCents
    readonly reservation_refund?: AggregateMoneyCents
    readonly sale_receipt?: AggregateMoneyCents
    readonly sale_fee_settlement?: AggregateMoneyCents
    readonly sale_freight_settlement?: AggregateMoneyCents
    readonly sale_refund?: AggregateMoneyCents
    readonly sale_charge_recovery?: AggregateMoneyCents
    readonly opening_receipt?: AggregateMoneyCents
    readonly opening_payment?: AggregateMoneyCents
    readonly opening_receipt_reversal?: AggregateMoneyCents
    readonly opening_payment_reversal?: AggregateMoneyCents
    readonly owner_contribution?: AggregateMoneyCents
    readonly owner_withdrawal?: AggregateMoneyCents
    readonly owner_contribution_reversal?: AggregateMoneyCents
    readonly owner_withdrawal_reversal?: AggregateMoneyCents
    readonly exchange_boot_receipt?: AggregateMoneyCents
  }
}

export interface ObligationsSummaryTotals {
  readonly totalCount: number
  readonly openCount: number
  readonly partiallyPaidCount: number
  readonly paidCount: number
  readonly totalExpectedRemainingCents: AggregateMoneyCents
  readonly overdueCount: number
  readonly overdueRemainingCents: AggregateMoneyCents
  readonly noDueDateOpenCount: number
}

/**
 * Cobertura total de obrigações vinculadas a uma aquisição específica,
 * calculada diretamente no servidor independentemente de paginação ou filtros.
 */
export interface AcquisitionCoverageSummary {
  readonly acquisitionId: string
  readonly contractedAmountCents: MoneyCents | null
  readonly directFreightCents: MoneyCents | null
  readonly freightMode: FreightMode
  readonly distributableBaseCents: MoneyCents | null
  readonly activeObligationCount: number
  readonly coveredTotalCents: AggregateMoneyCents
  readonly coveredSupplierCents: AggregateMoneyCents
  readonly coveredFreightCents: AggregateMoneyCents
  readonly hasActiveFreightObligation: boolean
  readonly uncoveredTotalCents: MoneyCents | null
}

export interface FinancialOverview {
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly hasOpeningBalance: boolean
  readonly acquisitionCoverage: AcquisitionCoverageSummary | null
  readonly cashCompany: CashSummaryTotals
  readonly cashFiltered: CashFilteredTotals
  readonly obligationsSummary: ObligationsSummaryTotals
  readonly obligationsFilteredTotal: number
  readonly obligations: readonly FinancialObligationSummary[]
  readonly cashEntries: readonly CashEntrySummary[]
  readonly unlinkedDirectCostsTotal?: number
  readonly unlinkedDirectCosts: readonly UnlinkedDirectCostItem[]
}

export interface CreateObligationInput {
  readonly expenseCategory?: Category | null
  readonly companyId: string
  readonly idempotencyKey: string
  readonly obligationOrigin: FinancialObligationOrigin
  readonly description: string
  readonly competenceDate: string
  readonly originalAmountCents: MoneyCents
  readonly dueDate?: string | null
  readonly originAcquisitionId?: string | null
  readonly originCostEntryId?: string | null
  readonly counterpartyName?: string | null
  readonly notes?: string | null
  readonly initialPaymentCents?: MoneyCents | null
  readonly initialPaymentDate?: string | null
  readonly paymentMethod?: PaymentMethod | null
}

export interface CreateObligationResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly obligationId: string
  readonly obligationOrigin: FinancialObligationOrigin
  readonly originAcquisitionId: string | null
  readonly originItemId: string | null
  readonly originCostEntryId: string | null
  readonly description: string
  readonly originalAmountCents: MoneyCents
  readonly paidAmountCents: MoneyCents
  readonly remainingAmountCents: MoneyCents
  readonly status: FinancialObligationStatus
  readonly settlementId: string | null
  readonly cashEntryId: string | null
  readonly initialPaymentCents: MoneyCents | null
  readonly initialPaymentDate: string | null
  readonly version: number
  readonly recordedAt: string
}

export interface RecordSettlementInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly obligationId: string
  readonly amountCents: MoneyCents
  readonly settlementDate: string
  readonly expectedVersion?: number | null
  readonly paymentMethod?: PaymentMethod | null
  readonly notes?: string | null
}

export interface RecordSettlementResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly settlementId: string
  readonly cashEntryId: string
  readonly obligationId: string
  readonly obligationOrigin: FinancialObligationOrigin
  readonly amountCents: MoneyCents
  readonly settlementDate: string
  readonly paymentMethod: PaymentMethod | null
  readonly originalAmountCents: MoneyCents
  readonly previousPaidAmountCents: MoneyCents
  readonly paidAmountCents: MoneyCents
  readonly remainingAmountCents: MoneyCents
  readonly status: FinancialObligationStatus
  readonly previousVersion: number
  readonly version: number
  readonly recordedAt: string
}

export interface ReverseSettlementInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly settlementId: string
  readonly obligationId: string
  readonly reason: string
  readonly reversalDate?: string | null
  readonly expectedVersion?: number | null
}

export interface ReverseSettlementResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly reversalSettlementId: string
  readonly reversedSettlementId: string
  readonly cashEntryId: string
  readonly obligationId: string
  readonly obligationOrigin: FinancialObligationOrigin
  readonly amountCents: MoneyCents
  readonly reversalDate: string
  readonly reason: string
  readonly paymentMethod: PaymentMethod | null
  readonly originalAmountCents: MoneyCents
  readonly previousPaidAmountCents: MoneyCents
  readonly paidAmountCents: MoneyCents
  readonly remainingAmountCents: MoneyCents
  readonly status: FinancialObligationStatus
  readonly previousVersion: number
  readonly version: number
  readonly recordedAt: string
}

export type ReconciledFinanceCommand =
  | { readonly status: 'completed'; readonly commandType: 'record_opening_settlement' }
  | { readonly status: 'completed'; readonly commandType: 'record_owner_transfer' }
  | { readonly status: 'completed'; readonly commandType: 'manage_expense' }
  | { readonly status: 'completed'; readonly commandType: 'manage_cash_boxes' }
  | { readonly status: 'completed'; readonly commandType: 'manage_fiscal_settings' }
  | { readonly status: 'completed'; readonly commandType: 'manage_mei_obligations' }
  | { readonly status: 'in_progress' }
  | { readonly status: 'not_found' }
  | { readonly status: 'abandoned' }
  | {
      readonly status: 'completed'
      readonly commandType: 'create_financial_obligation'
      readonly result: CreateObligationResult
    }
  | {
      readonly status: 'completed'
      readonly commandType: 'record_financial_settlement'
      readonly result: RecordSettlementResult
    }
  | {
      readonly status: 'completed'
      readonly commandType: 'reverse_financial_settlement'
      readonly result: ReverseSettlementResult
    }

export type AbandonedFinanceCommand =
  | { readonly outcome: 'completed'; readonly commandType: 'record_opening_settlement' }
  | { readonly outcome: 'completed'; readonly commandType: 'record_owner_transfer' }
  | { readonly outcome: 'completed'; readonly commandType: 'manage_expense' }
  | { readonly outcome: 'completed'; readonly commandType: 'manage_cash_boxes' }
  | { readonly outcome: 'completed'; readonly commandType: 'manage_fiscal_settings' }
  | { readonly outcome: 'completed'; readonly commandType: 'manage_mei_obligations' }
  | { readonly outcome: 'abandoned' }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'create_financial_obligation'
      readonly result: CreateObligationResult
    }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'record_financial_settlement'
      readonly result: RecordSettlementResult
    }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'reverse_financial_settlement'
      readonly result: ReverseSettlementResult
    }

export interface ManagerialResultQuery {
  readonly dateFrom?: string
  readonly dateTo?: string
}

/**
 * Perda gerencial de descarte (D-14), estritamente separada do caixa (`cashImpactCents = 0`).
 * Quando o custo remanescente é desconhecido (`null`), `managerialLossCents` permanece `null`.
 */
export interface ManagerialDisposalLossItem {
  readonly eventId: string
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly cycleNumber: number
  readonly disposalDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly reason: string
  readonly costState: 'known' | 'unknown'
  readonly remainingCostCents: MoneyCents | null
  readonly managerialLossCents: MoneyCents | null
  readonly cashImpactCents: MoneyCents
  readonly recordedAt: string
}

export interface ManagerialSaleAdjustmentEntry {
  readonly adjustmentId: string
  readonly saleId: string
  readonly adjustmentKind: SaleAdjustmentKind
  readonly effectiveDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly revenueAdjustmentCents: MoneyCents
  readonly cancelledReceivableCents: MoneyCents
  readonly costCompleteness: SaleAdjustmentCostCompleteness
  readonly reintegratedCostCents: MoneyCents | null
  readonly profitImpactCents: SignedMoneyCents | null
  readonly reason: string
  readonly recordedAt: string
}

export interface ManagerialChargeRecoveryEntry {
  readonly recoveryId: string
  readonly saleId: string
  readonly chargeId: string
  readonly chargeKind: SaleChargeKind
  readonly effectiveDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly amountCents: MoneyCents
  readonly reason: string
  readonly creditReference: string | null
  readonly recordedAt: string
}

export interface ManagerialMonthlyResultSlice {
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly salesNetRevenueCents: AggregateMoneyCents
  readonly salesKnownProfitCents: AggregateMoneyCents
  readonly salesIncompleteCostCount: number
  readonly adjustmentsRevenueImpactCents: AggregateMoneyCents
  readonly adjustmentsReintegratedCostCents: AggregateMoneyCents
  readonly adjustmentsKnownProfitImpactCents: AggregateMoneyCents
  readonly adjustmentsIncompleteCostCount: number
  readonly chargeRecoveriesTotalCents: AggregateMoneyCents
  readonly disposalCount: number
  readonly disposalKnownCostCount: number
  readonly disposalUnknownCostCount: number
  readonly disposalKnownLossCents: AggregateMoneyCents
  readonly netKnownManagerialResultCents: AggregateMoneyCents
  readonly hasIncompleteCostCoverage: boolean
}

export interface ManagerialResultSummary {
  readonly salesNetRevenueCents: AggregateMoneyCents
  readonly salesKnownCostCents: AggregateMoneyCents
  readonly salesKnownProfitCents: AggregateMoneyCents
  readonly salesCompleteCostCount: number
  readonly salesIncompleteCostCount: number
  readonly adjustmentsRevenueImpactCents: AggregateMoneyCents
  readonly adjustmentsReintegratedCostCents: AggregateMoneyCents
  readonly adjustmentsKnownProfitImpactCents: AggregateMoneyCents
  readonly adjustmentsCompleteCount: number
  readonly adjustmentsIncompleteCostCount: number
  readonly chargeRecoveriesTotalCents: AggregateMoneyCents
  readonly disposalCount: number
  readonly disposalKnownCostCount: number
  readonly disposalUnknownCostCount: number
  readonly disposalKnownLossCents: AggregateMoneyCents
  readonly disposalProfitImpactCents: AggregateMoneyCents
  readonly disposalLossCoverage: ManagerialLossCoverage
  readonly netKnownManagerialResultCents: AggregateMoneyCents
  readonly hasIncompleteCostCoverage: boolean
}

/**
 * Relatório gerencial por competência (NEG-04 / D-14), separando explicitamente
 * vendas originais, ajustes compensatórios, recuperações documentadas de encargo
 * e perdas gerenciais de descarte (zero efeito de caixa).
 */
export interface CompanyManagerialResultReport {
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly dateFrom: string | null
  readonly dateTo: string | null
  readonly summary: ManagerialResultSummary
  readonly byMonth: readonly ManagerialMonthlyResultSlice[]
  readonly disposals: readonly ManagerialDisposalLossItem[]
  readonly adjustments: readonly ManagerialSaleAdjustmentEntry[]
  readonly chargeRecoveries: readonly ManagerialChargeRecoveryEntry[]
}

/** Uma base por arquivo, separando caixa, contas a pagar e recebíveis de vendas. */
export type FinanceExportKind = 'cash' | 'obligations' | 'receivables'

/** Linha do caixa efetivo: só o que o card "Movimentos de caixa" da tela exibe. */
export interface CashExportRow {
  readonly expenseCategory?: Category | null
  readonly id: string
  readonly effectiveDate: string
  readonly entryDirection: CashEntryDirection
  readonly entryOrigin: CashEntryOrigin
  readonly amountCents: MoneyCents
  readonly description: string
  readonly paymentMethod: PaymentMethod | null
}

/** Linha de obrigação prevista, incluindo competência para o pacote do contador. */
export interface ObligationExportRow {
  readonly expenseCategory?: Category | null
  readonly id: string
  readonly obligationOrigin: FinancialObligationOrigin | 'opening_payable'
  readonly forgiveness?: readonly { date: string; amount: MoneyCents; reversed: boolean; reason: string }[]
  readonly status: FinancialObligationStatus
  readonly isOverdue: boolean | null
  readonly description: string
  readonly originalAmountCents: MoneyCents
  readonly remainingAmountCents: MoneyCents
  readonly competenceDate?: string
  readonly dueDate: string | null
  readonly counterpartyName: string | null
}

export interface ReceivableExportRow {
  readonly deliveryDate: string
  readonly customerName: string | null
  readonly description: string | null
  readonly chargedAmountCents: MoneyCents
  readonly receivedCents: MoneyCents
  readonly remainingCents: MoneyCents
  readonly dueDate: string | null
  readonly status: SaleReceivableStatus
}

interface FinanceExportBase {
  readonly status: 'ok' | 'too_large'
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly total: number
  readonly maxRows: number
}

/** Fotografia única de uma base; `too_large` nunca traz itens. */
export type FinanceExport =
  | (FinanceExportBase & { readonly kind: 'receivables'; readonly items: readonly ReceivableExportRow[] })
  | (FinanceExportBase & { readonly kind: 'cash'; readonly items: readonly CashExportRow[] })
  | (FinanceExportBase & {
      readonly kind: 'obligations'
      readonly items: readonly ObligationExportRow[]
    })

export interface FinanceService {
  queryPayables?(companyId: string): Promise<FinanceResult<OpenPayables>>
  queryExpenses?(companyId: string, month: string): Promise<FinanceResult<ExpenseStatement>>
  manageExpense?(input: ExpenseInput): Promise<FinanceResult<string>>
  materializeExpenses?(companyId: string): Promise<FinanceResult<string[]>>
  queryFiscalRevenue?(companyId: string, year: number | null, alertOnly?: boolean): Promise<FinanceResult<FiscalRevenue | null>>
  manageFiscalSettings?(input: FiscalInput): Promise<FinanceResult<string>>
  queryMeiObligations?(companyId: string, period?: { month?: string; year?: number; home?: boolean }): Promise<FinanceResult<MeiObligations>>
  manageMeiObligations?(input: MeiInput): Promise<FinanceResult<string>>
  queryCashBoxes?(companyId: string, month: string): Promise<FinanceResult<BoxStatement>>
  manageCashBoxes?(input: BoxInput): Promise<FinanceResult<string>>
  queryOwnerTransfers?(companyId: string, startDate: string, endDate: string): Promise<FinanceResult<OwnerTransferStatement>>
  recordOwnerTransfer?(input: OwnerTransferInput): Promise<FinanceResult<string>>
  queryOpeningSettlements?(companyId: string, positionDate?: string): Promise<FinanceResult<OpeningStatement>>
  recordOpeningSettlement?(input: OpeningSettlementInput): Promise<FinanceResult<string>>
  queryOverview(
    companyId: string,
    query?: Partial<FinanceQuery> & { readonly acquisitionId?: string | null },
  ): Promise<FinanceResult<FinancialOverview>>
  /** Exporta, sem paginar e sem escrever, uma base do recorte aplicado (ignora o limite de 200 da tela). */
  exportEntries?(
    companyId: string,
    kind: FinanceExportKind,
    query?: Partial<FinanceQuery> & { readonly acquisitionId?: string | null },
  ): Promise<FinanceResult<FinanceExport>>
  queryUnlinkedDirectCosts?(
    companyId: string,
    query?: UnlinkedDirectCostsQuery,
  ): Promise<FinanceResult<UnlinkedDirectCostsPage>>
  queryManagerialResult?(
    companyId: string,
    query?: ManagerialResultQuery,
  ): Promise<FinanceResult<CompanyManagerialResultReport>>
  getObligationDetail(
    companyId: string,
    obligationId: string,
  ): Promise<FinanceResult<FinancialObligationDetail>>
  createObligation(input: CreateObligationInput): Promise<FinanceResult<CreateObligationResult>>
  recordSettlement(input: RecordSettlementInput): Promise<FinanceResult<RecordSettlementResult>>
  reverseSettlement?(input: ReverseSettlementInput): Promise<FinanceResult<ReverseSettlementResult>>
  checkCommandResult(
    companyId: string,
    commandType: FinanceCommandType,
    idempotencyKey: string,
  ): Promise<FinanceResult<ReconciledFinanceCommand>>
  abandonCommand(
    companyId: string,
    commandType: FinanceCommandType,
    idempotencyKey: string,
  ): Promise<FinanceResult<AbandonedFinanceCommand>>
}
