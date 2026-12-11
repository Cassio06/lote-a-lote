import type { ActorSource, AggregateMoneyCents, CurrencyCode, MoneyCents } from '../domain/contracts'
import type {
  CashEntryDirection,
  CashEntryOrigin,
  FinanceQuery,
  FinancialObligationOrigin,
  FinancialObligationStatus,
  FreightMode,
  PaymentMethod,
  ReconciliationStatus,
} from '../domain/finance'
import type { PreSaleCostOrigin } from '../domain/technicalEvents'

export type FinanceCommandType = 'create_financial_obligation' | 'record_financial_settlement'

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
    readonly reservation_receipt?: AggregateMoneyCents
    readonly reservation_refund?: AggregateMoneyCents
    readonly sale_receipt?: AggregateMoneyCents
    readonly sale_fee_settlement?: AggregateMoneyCents
    readonly sale_freight_settlement?: AggregateMoneyCents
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

export type ReconciledFinanceCommand =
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

export type AbandonedFinanceCommand =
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

export interface FinanceService {
  queryOverview(
    companyId: string,
    query?: Partial<FinanceQuery> & { readonly acquisitionId?: string | null },
  ): Promise<FinanceResult<FinancialOverview>>
  queryUnlinkedDirectCosts?(
    companyId: string,
    query?: UnlinkedDirectCostsQuery,
  ): Promise<FinanceResult<UnlinkedDirectCostsPage>>
  getObligationDetail(
    companyId: string,
    obligationId: string,
  ): Promise<FinanceResult<FinancialObligationDetail>>
  createObligation(input: CreateObligationInput): Promise<FinanceResult<CreateObligationResult>>
  recordSettlement(input: RecordSettlementInput): Promise<FinanceResult<RecordSettlementResult>>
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
