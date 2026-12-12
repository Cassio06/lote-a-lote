import type {
  AggregateMoneyCents,
  CurrencyCode,
  ItemCondition,
  LegacyBusinessDate,
  LegacyDatePrecision,
  MoneyCents,
} from '../domain/contracts'
import type {
  CashEntryDirection,
  CashEntryOrigin,
  ManagerialLossCoverage,
  ReconciliationStatus,
} from '../domain/finance'
import type {
  SaleAdjustmentCostCompleteness,
  SaleAdjustmentKind,
  SaleChannel,
  SaleChargeKind,
  SaleLineCostOrigin,
  SaleLineCostState,
  SignedMoneyCents,
} from '../domain/sales'

/**
 * Contrato tipado de consulta e métricas mensais da BI-01 (RF-11, seção 4.5,
 * CA-36, CA-37, CA-43, CA-45, CA-50 e D-19).
 *
 * Limites estritos deste primeiro checkpoint compilável (base NEG-04 `c17427e` + MIG-02):
 * - Reaproveita os contratos de centavos exatos (`MoneyCents`, `SignedMoneyCents`,
 *   `AggregateMoneyCents` em `bigint`), competência e regras de estorno/descarte da NEG-04
 *   (`src/domain/sales.ts`, `src/finance/types.ts`) sem criar segunda regra para estornos.
 * - Separa estritamente competência gerencial de fluxo de caixa efetivo.
 * - Mantém as fontes `'operational'` e `'legacy'` separadas e tipa `'reconciled'` como
 *   explicitamente indisponível até a chegada das evidências de corte e sobreposição da MIG-03.
 * - Consome o estado de fechamento mensal como dado explícito (`ExplicitPeriodClosingState`),
 *   nunca inferindo fechamento pelo calendário nem preenchendo ausência com zero.
 * - Mantém abertas as decisões de D-19 sobre resultado após despesas gerais, procedimento
 *   formal de fechamento e limiar padrão de amostra para rankings.
 * - Não inclui migrations, alterações no App, componentes visuais nem dados reais.
 */

export const BI01_CONTRACT_VERSION = 'bi-01-contract.v1' as const

export const MAX_ANALYTICS_MONTH_SPAN = 120

/** Chave canônica de competência mensal no formato `YYYY-MM`. */
export type CompetenceMonthKey = `${number}-${string}`

/**
 * Seletor de fonte de dados (RF-11 §3.11.4 · CA-43):
 * - `'operational'`: operações registradas no aplicativo (NEG-02/NEG-03/NEG-04/FIN-01).
 * - `'legacy'`: histórico mensal legado confirmado (MIG-02), sem efeito de caixa operacional.
 * - `'reconciled'`: visão consolidada conciliada — explicitamente indisponível até MIG-03.
 */
export type AnalyticsDataSource = 'operational' | 'legacy' | 'reconciled'

export type ConcreteAnalyticsDataSource = Exclude<AnalyticsDataSource, 'reconciled'>

export const ANALYTICS_DATA_SOURCE_LABELS: Record<AnalyticsDataSource, string> = {
  operational: 'Operações do aplicativo',
  legacy: 'Histórico legado',
  reconciled: 'Consolidado conciliado',
}

/**
 * Estado explícito de fechamento do mês (CA-37 · D-19).
 * Nunca é inferido a partir da data atual ou da ausência de lançamentos.
 */
export type PeriodClosingStatus = 'closed' | 'open_partial' | 'unconfirmed'

export const PERIOD_CLOSING_STATUS_LABELS: Record<PeriodClosingStatus, string> = {
  closed: 'Mês fechado (conciliado)',
  open_partial: 'Mês em andamento / parcial',
  unconfirmed: 'Fechamento não informado',
}

/**
 * Cobertura declarada externamente no registro de fechamento de período.
 */
export type DeclaredPeriodCoverage = 'complete' | 'partial' | 'missing'

/**
 * Cobertura efetiva apurada para o mês na série analítica, distinguindo cobertura completa,
 * período parcial, custo incompleto, zero confirmado e ausência de dados (CA-37 · CA-45).
 */
export type PeriodCoverageStatus =
  | 'complete'
  | 'partial_period'
  | 'partial_cost'
  | 'partial_period_and_cost'
  | 'unverified_coverage'
  | 'zero_activity_confirmed'
  | 'no_data'

export const PERIOD_COVERAGE_STATUS_LABELS: Record<PeriodCoverageStatus, string> = {
  complete: 'Cobertura completa',
  partial_period: 'Cobertura parcial (período em andamento)',
  partial_cost: 'Cobertura parcial (custo desconhecido em parte dos registros)',
  partial_period_and_cost: 'Cobertura parcial (período em andamento e custo incompleto)',
  unverified_coverage: 'Cobertura não verificada (ausência de evidência explícita de cobertura)',
  zero_activity_confirmed: 'Sem vendas confirmadas no período (zero verificado)',
  no_data: 'Sem cobertura / sem registros no período',
}

/**
 * Estado de disponibilidade de custo de uma unidade ou linha legada (CA-45 · CA-26):
 * distingue custo positivo conhecido, custo zero explicitamente confirmado e custo desconhecido.
 */
export type UnitCostBasisState = 'known_positive' | 'confirmed_zero' | 'unknown'

export const UNIT_COST_BASIS_STATE_LABELS: Record<UnitCostBasisState, string> = {
  known_positive: 'Custo conhecido',
  confirmed_zero: 'Custo zero confirmado',
  unknown: 'Custo desconhecido / pendente',
}

/**
 * Motivos determinísticos pelos quais uma métrica permanece indisponível ou parcial.
 */
export type MetricUnavailableReason =
  | 'no_data'
  | 'no_sales_in_period'
  | 'cost_unknown'
  | 'incomplete_cost_coverage'
  | 'missing_period_coverage_evidence'
  | 'partial_period_coverage'
  | 'zero_confirmed_cost_denominator'
  | 'non_positive_cost_denominator'
  | 'non_positive_revenue_denominator'
  | 'month_not_closed'
  | 'no_comparable_closed_months'
  | 'reconciled_pending_mig03'
  | 'daily_granularity_unavailable'
  | 'pending_d19_policy'

export const METRIC_UNAVAILABLE_REASON_LABELS: Record<MetricUnavailableReason, string> = {
  no_data: 'Sem dados no período (lacuna não convertida em zero)',
  no_sales_in_period: 'Sem vendas no período',
  cost_unknown: 'Custo não apurado / pendente',
  incomplete_cost_coverage: 'Cobertura de custo incompleta no período',
  missing_period_coverage_evidence:
    'Sem evidência explícita de cobertura do período (totais parciais / fora de recorde)',
  partial_period_coverage: 'Período parcial / em andamento (totais parciais / fora de recorde)',
  zero_confirmed_cost_denominator: 'Custo zero confirmado (ROI indisponível por denominador zero)',
  non_positive_cost_denominator: 'Custo líquido reconhecido não positivo (ROI indisponível)',
  non_positive_revenue_denominator: 'Receita líquida não positiva (margem indisponível)',
  month_not_closed: 'Mês ainda não possui fechamento explícito confirmado',
  no_comparable_closed_months: 'Não há meses fechados com cobertura completa para recorde',
  reconciled_pending_mig03: 'Visão conciliada indisponível até corte e vínculos verificados da MIG-03',
  daily_granularity_unavailable:
    'Comparação parcial exige datas exatas; registros apenas mensais ficam fora da comparação diária',
  pending_d19_policy: 'Política pendente de aprovação em D-19',
}

/**
 * Representação discriminada de qualquer métrica financeira ou percentual (CA-45 · RF-11 §3.11.4).
 * Impede transformar ausência em `0` ou apresentar soma parcial como resultado completo.
 */
export type MetricValue<T> =
  | {
      readonly status: 'available'
      readonly value: T
    }
  | {
      readonly status: 'partial'
      readonly knownValue: T
      readonly knownRecordCount: number
      readonly unavailableRecordCount: number
      readonly reason: MetricUnavailableReason
    }
  | {
      readonly status: 'unavailable'
      readonly value: null
      readonly reason: MetricUnavailableReason
    }

/**
 * Registro explícito de fechamento mensal consumido pela BI-01.
 * Sem um registro com `closingStatus: 'closed'`, a BI-01 nunca promove um mês a fechado.
 */
export interface ExplicitPeriodClosingState {
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly source: ConcreteAnalyticsDataSource
  readonly closingStatus: PeriodClosingStatus
  readonly declaredCoverage: DeclaredPeriodCoverage
  /** Timestamp ISO da conciliação expressa quando `closingStatus === 'closed'`. */
  readonly closedAt: string | null
  /**
   * True somente quando a conciliação confirmou explicitamente que não houve vendas
   * no mês — distingue zero confirmado de lacuna/ausência de cobertura.
   */
  readonly zeroActivityVerified: boolean
  readonly note?: string | null
}

/**
 * Decisões em aberto preservadas explicitamente no contrato (D-19 / MIG-03 / BI-03),
 * sem congelar regras ainda não aprovadas por Cássio.
 */
export interface Bi01PendingPoliciesSummary {
  readonly reconciledViewPolicy: 'unavailable_pending_mig03'
  readonly resultAfterGeneralExpensesPolicy: 'pending_d19_approval'
  readonly periodClosingAfterGeneralExpensesPolicy: 'pending_d19_approval'
  readonly rankingDefaultMinSamplePolicy: 'pending_d19_approval'
  /** Permanece `null` até aprovação explícita do limiar padrão em D-19. */
  readonly rankingDefaultMinSampleThreshold: null
  readonly capitalRecoveryDefinitivePolicy: 'deferred_to_bi03_d22'
}

export const BI01_PENDING_POLICIES_SNAPSHOT: Bi01PendingPoliciesSummary = {
  reconciledViewPolicy: 'unavailable_pending_mig03',
  resultAfterGeneralExpensesPolicy: 'pending_d19_approval',
  periodClosingAfterGeneralExpensesPolicy: 'pending_d19_approval',
  rankingDefaultMinSamplePolicy: 'pending_d19_approval',
  rankingDefaultMinSampleThreshold: null,
  capitalRecoveryDefinitivePolicy: 'deferred_to_bi03_d22',
} as const

/**
 * Consulta tipada da BI-01.
 * `companyId` é parâmetro obrigatório do serviço (escopo isolado por empresa).
 */
export interface MonthlyAnalyticsQuery {
  readonly source: AnalyticsDataSource
  readonly startMonth: CompetenceMonthKey
  readonly endMonth: CompetenceMonthKey
  readonly acquisitionId?: string | null
  readonly category?: string | null
  readonly condition?: ItemCondition | 'all'
  readonly salesChannel?: SaleChannel | 'all'
  readonly includeCashSeries?: boolean
  readonly includeAcquisitionRollups?: boolean
  readonly includeUnitOrigins?: boolean
}

export type UnsupportedLegacyFilterField =
  | 'acquisitionId'
  | 'category'
  | 'condition'
  | 'salesChannel'

export type UnsupportedCashFilterDimension = 'category' | 'condition' | 'salesChannel'

export type AnalyticsQueryValidationErrorCode =
  | 'invalid_source'
  | 'invalid_month_range'
  | 'unsupported_filter_for_source'

export type AnalyticsErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'validation'
  | 'unsupported_filter_for_source'
  | 'not_found'
  | 'network'
  | 'unknown'

export type AnalyticsResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false
      readonly code: AnalyticsErrorCode
      readonly message: string
    }

// =============================================================================
// Entradas normalizadas das funções puras (alinhadas a NEG-04, FIN-01 e MIG-02)
// =============================================================================

/**
 * Projeção de unidade vendida operacional compatível com `SaleLineItem` (NEG-02/NEG-04).
 * Cada registro representa um ciclo único vendido `(itemId, itemCycleNumber)` com custo
 * atribuído uma única vez e origem de aquisição/troca preservada (CA-50).
 */
export interface OperationalSaleUnitRecord {
  readonly saleId: string
  readonly saleLineId: string
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  readonly itemCycleNumber: number
  readonly deliveryDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly salesChannel?: SaleChannel | null
  readonly originAcquisitionId: string | null
  readonly originAcquisitionTitle: string | null
  readonly originAcquisitionCompetenceDate: string | null
  readonly originExchangeId?: string | null
  readonly grossAmountCents: MoneyCents
  readonly discountAmountCents: MoneyCents
  readonly chargedAmountCents: MoneyCents
  readonly feeAmountCents: MoneyCents
  readonly sellerFreightAmountCents: MoneyCents
  readonly netRevenueAmountCents: SignedMoneyCents
  readonly costState: SaleLineCostState
  readonly costOrigin: SaleLineCostOrigin
  readonly allocatedCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents
  readonly totalCostCents: MoneyCents | null
  readonly profitCents: SignedMoneyCents | null
}

/**
 * Projeção de linha de ajuste pós-venda da NEG-04 (`SaleAdjustmentLineItem`),
 * reaproveitando integralmente a semântica aprovada de D-14.
 */
export interface OperationalSaleAdjustmentLineRecord {
  readonly saleLineId: string
  readonly itemId: string
  readonly originAcquisitionId?: string | null
  readonly physicalReturn: boolean
  readonly revenueAdjustmentCents: MoneyCents
  readonly reintegratedCostCents: MoneyCents | null
  readonly profitImpactCents: SignedMoneyCents | null
}

/**
 * Projeção de ajuste pós-venda da NEG-04 (`SaleAdjustmentItem` / `ManagerialSaleAdjustmentEntry`).
 * A competência gerencial pertence sempre ao mês de `effectiveDate`, sem reescrever a venda original.
 */
export interface OperationalSaleAdjustmentRecord {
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
  readonly lines?: readonly OperationalSaleAdjustmentLineRecord[]
}

/**
 * Projeção de recuperação documentada de taxa/frete da NEG-04 (`SaleChargeRecoveryItem` /
 * `ManagerialChargeRecoveryEntry`), reconhecida na competência de `effectiveDate`.
 */
export interface OperationalChargeRecoveryRecord {
  readonly recoveryId: string
  readonly saleId: string
  readonly chargeId: string
  readonly chargeKind: SaleChargeKind
  readonly originAcquisitionId?: string | null
  readonly effectiveDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly amountCents: MoneyCents
  readonly reason: string
  readonly creditReference?: string | null
}

/**
 * Projeção de descarte gerencial da NEG-04 (`ManagerialDisposalLossItem` / `InventoryDisposalRecord`).
 * Sempre com efeito zero no caixa; custo desconhecido torna a perda indisponível (nunca zero).
 */
export interface OperationalDisposalRecord {
  readonly eventId: string
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category?: string | null
  readonly condition?: ItemCondition | null
  readonly cycleNumber: number
  readonly originAcquisitionId?: string | null
  readonly disposalDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly costState: 'known' | 'unknown'
  readonly managerialLossCents: MoneyCents | null
  readonly cashImpactCents: 0
  readonly reason: string
}

/**
 * Projeção de movimento efetivo de caixa (`CashEntrySummary` de FIN-01/NEG-01..04).
 * Alimenta exclusivamente a série de caixa pela `effectiveDate`, nunca o lucro por competência.
 */
export interface OperationalCashEntryRecord {
  readonly cashEntryId: string
  readonly effectiveDate: string
  readonly direction: CashEntryDirection
  readonly origin: CashEntryOrigin
  readonly amountCents: MoneyCents
  readonly reconciliationStatus?: ReconciliationStatus
  readonly originAcquisitionId?: string | null
  readonly originReservationId?: string | null
  readonly originSaleId?: string | null
  readonly originExchangeId?: string | null
  readonly originItemId?: string | null
  readonly obligationId?: string | null
  readonly saleReceiptId?: string | null
  readonly saleRefundId?: string | null
  readonly saleChargeSettlementId?: string | null
  readonly saleChargeRecoveryId?: string | null
  readonly reservationPaymentId?: string | null
  readonly reservationRefundId?: string | null
  readonly exchangeBootSettlementId?: string | null
}

/**
 * Despesa geral operacional registrada (FIN-01 `general_expense`), exposta apenas como
 * referência separada enquanto a política de resultado após despesas gerais permanece aberta (D-19).
 */
export interface OperationalGeneralExpenseReferenceRecord {
  readonly obligationId: string
  readonly competenceDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly amountCents: MoneyCents
  readonly description: string
}

/**
 * Registro legado confirmado na MIG-02 (`public.legacy_sales_records`), preservando
 * precisão temporal (`exact_date` vs `month_only`), confirmação explícita de zero e proveniência.
 */
export interface LegacyMonthlySaleRecord {
  readonly legacyRecordId: string
  readonly batchId: string
  readonly canonicalOriginKey: string
  readonly fileName: string
  readonly sheetName: string
  readonly sheetIndex: number
  readonly rowNumber: number
  readonly contentSha256: string
  readonly productName: string
  readonly normalizedProductName: string
  readonly competence: LegacyBusinessDate
  readonly quantity: number
  readonly unitCostCents: MoneyCents | null
  readonly unitSalePriceCents: MoneyCents | null
  readonly totalCostCents: MoneyCents | null
  readonly totalRevenueCents: MoneyCents | null
  readonly unitCostZeroConfirmed: boolean
  readonly unitSalePriceZeroConfirmed: boolean
}

/**
 * Despesa gerencial legada confirmada na MIG-02 (`public.legacy_period_expenses`).
 * Nunca movimenta caixa (`not_paid_not_cash`) e permanece separada do lucro de vendas
 * enquanto D-11/D-18/D-19 permanecem abertas.
 */
export interface LegacyMonthlyExpenseRecord {
  readonly legacyExpenseId: string
  readonly batchId: string
  readonly canonicalOriginKey: string
  readonly label: string
  readonly competence: LegacyBusinessDate
  readonly resolvedAmountCents: MoneyCents
  readonly zeroConfirmed: boolean
  readonly cashImpactStatus: 'not_paid_not_cash'
}

export interface OperationalAnalyticsDataset {
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly currencyCode?: CurrencyCode
  readonly saleUnits: readonly OperationalSaleUnitRecord[]
  readonly adjustments?: readonly OperationalSaleAdjustmentRecord[]
  readonly chargeRecoveries?: readonly OperationalChargeRecoveryRecord[]
  readonly disposals?: readonly OperationalDisposalRecord[]
  readonly cashEntries?: readonly OperationalCashEntryRecord[]
  readonly generalExpensesReference?: readonly OperationalGeneralExpenseReferenceRecord[]
  readonly periodClosings?: readonly ExplicitPeriodClosingState[]
}

export interface LegacyAnalyticsDataset {
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly currencyCode?: CurrencyCode
  readonly sales: readonly LegacyMonthlySaleRecord[]
  readonly expenses?: readonly LegacyMonthlyExpenseRecord[]
  readonly periodClosings?: readonly ExplicitPeriodClosingState[]
}

// =============================================================================
// Saídas da BI-01: origem por unidade, séries mensais, recordes, caixa e aquisição
// =============================================================================

export interface UnitOriginDetail {
  readonly saleId: string
  readonly saleLineId: string
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  readonly itemCycleNumber: number
  readonly deliveryDate: string
  readonly competenceKey: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly originAcquisitionId: string | null
  readonly originAcquisitionTitle: string | null
  readonly originAcquisitionCompetenceDate: string | null
  readonly originExchangeId: string | null
  readonly costOrigin: SaleLineCostOrigin
  readonly costBasisState: UnitCostBasisState
  readonly netRevenueAmountCents: SignedMoneyCents
  readonly allocatedCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents
  readonly totalCostCents: MoneyCents | null
  readonly profit: MetricValue<SignedMoneyCents>
  readonly marginPercent: MetricValue<number>
  readonly roiPercent: MetricValue<number>
  readonly hasNegativeProfit: boolean
}

export interface OperationalMonthOriginRefs {
  readonly saleIds: readonly string[]
  readonly saleLineIds: readonly string[]
  readonly itemIds: readonly string[]
  readonly acquisitionIds: readonly string[]
  readonly adjustmentIds: readonly string[]
  readonly chargeRecoveryIds: readonly string[]
  readonly disposalEventIds: readonly string[]
  readonly generalExpenseObligationIds: readonly string[]
}

export type RecordExclusionReason =
  | 'not_closed'
  | 'partial_period'
  | 'missing_coverage_evidence'
  | 'incomplete_cost_coverage'
  | 'no_data'

export interface RecordEligibilityEvaluation {
  readonly eligible: boolean
  readonly exclusionReasons: readonly RecordExclusionReason[]
}

export interface OperationalMonthlyCompetencePoint {
  readonly competenceKey: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly source: 'operational'
  readonly currencyCode: CurrencyCode
  readonly closingStatus: PeriodClosingStatus
  readonly closedAt: string | null
  readonly coverageStatus: PeriodCoverageStatus
  readonly dailyGranularityAvailable: boolean
  readonly recordEligibility: RecordEligibilityEvaluation
  /** Contagens de fatos na competência. */
  readonly saleCount: number
  readonly soldUnitCount: number
  readonly knownCostUnitCount: number
  readonly confirmedZeroCostUnitCount: number
  readonly unknownCostUnitCount: number
  readonly negativeProfitUnitCount: number
  readonly adjustmentCount: number
  readonly incompleteCostAdjustmentCount: number
  readonly chargeRecoveryCount: number
  readonly disposalCount: number
  readonly knownCostDisposalCount: number
  readonly unknownCostDisposalCount: number
  readonly disposalLossCoverage: ManagerialLossCoverage
  /** Componentes de competência alinhados à NEG-04 (em centavos exatos `bigint`). */
  readonly salesNetRevenueCents: AggregateMoneyCents
  readonly adjustmentsRevenueImpactCents: AggregateMoneyCents
  readonly netRevenue: MetricValue<AggregateMoneyCents>
  readonly salesKnownCostCents: AggregateMoneyCents
  readonly adjustmentsReintegratedCostCents: AggregateMoneyCents
  readonly disposalKnownLossCents: AggregateMoneyCents
  readonly recognizedCost: MetricValue<AggregateMoneyCents>
  readonly salesKnownProfitCents: AggregateMoneyCents
  readonly adjustmentsKnownProfitImpactCents: AggregateMoneyCents
  readonly chargeRecoveriesTotalCents: AggregateMoneyCents
  /** Resultado gerencial realizado por competência (antes de despesas gerais · D-19). */
  readonly realizedProfit: MetricValue<AggregateMoneyCents>
  readonly marginPercent: MetricValue<number>
  readonly roiPercent: MetricValue<number>
  readonly hasNegativeRealizedResult: boolean
  /** Referência informativa separada de despesas gerais; política de dedução aberta em D-19. */
  readonly recordedGeneralExpensesReferenceCents: AggregateMoneyCents
  readonly resultAfterGeneralExpenses: {
    readonly status: 'unavailable'
    readonly value: null
    readonly reason: 'pending_d19_policy'
  }
  readonly originRefs: OperationalMonthOriginRefs
}

export interface LegacyMonthOriginRefs {
  readonly legacySaleRecordIds: readonly string[]
  readonly legacyExpenseRecordIds: readonly string[]
  readonly batchIds: readonly string[]
  readonly canonicalOriginKeys: readonly string[]
}

export interface LegacyMonthlyCompetencePoint {
  readonly competenceKey: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly source: 'legacy'
  readonly currencyCode: CurrencyCode
  readonly closingStatus: PeriodClosingStatus
  readonly closedAt: string | null
  readonly coverageStatus: PeriodCoverageStatus
  readonly datePrecisionsPresent: readonly LegacyDatePrecision[]
  /** `false` se qualquer registro do mês tiver precisão `month_only` ou `unknown` (CA-43). */
  readonly dailyGranularityAvailable: boolean
  readonly recordEligibility: RecordEligibilityEvaluation
  readonly legacySaleRecordCount: number
  readonly totalQuantitySold: number
  readonly knownCostRecordCount: number
  readonly confirmedZeroCostRecordCount: number
  readonly unknownCostRecordCount: number
  readonly negativeProfitRecordCount: number
  readonly revenue: MetricValue<AggregateMoneyCents>
  readonly recognizedCost: MetricValue<AggregateMoneyCents>
  readonly realizedProfit: MetricValue<AggregateMoneyCents>
  readonly marginPercent: MetricValue<number>
  readonly roiPercent: MetricValue<number>
  readonly hasNegativeRealizedResult: boolean
  /** Despesas legadas confirmadas (MIG-02), mantidas separadas (D-11/D-18/D-19). */
  readonly legacyRecordedExpensesCount: number
  readonly legacyRecordedExpensesCents: AggregateMoneyCents
  readonly resultAfterGeneralExpenses: {
    readonly status: 'unavailable'
    readonly value: null
    readonly reason: 'pending_d19_policy'
  }
  readonly originRefs: LegacyMonthOriginRefs
}

export interface MonthlyCashPoint {
  readonly competenceKey: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly currencyCode: CurrencyCode
  readonly entryCount: number
  readonly inflowsCents: AggregateMoneyCents
  readonly outflowsCents: AggregateMoneyCents
  readonly netCashFlowCents: AggregateMoneyCents
  readonly byOrigin: Readonly<Partial<Record<CashEntryOrigin, AggregateMoneyCents>>>
  readonly cashEntryIds: readonly string[]
}

export type CashWindowDeclaration =
  | {
      readonly kind: 'query_period'
      readonly startMonth: CompetenceMonthKey
      readonly endMonth: CompetenceMonthKey
    }
  | {
      readonly kind: 'unbounded_dataset'
      readonly startMonth: null
      readonly endMonth: null
    }

export interface CashSeriesFilterScope {
  readonly scopeKind:
    | 'company_wide'
    | 'acquisition_verifiable_only'
    | 'company_wide_ignoring_unsupported_unit_filters'
    | 'acquisition_verifiable_ignoring_unsupported_unit_filters'
  readonly appliedAcquisitionId: string | null
  readonly unsupportedActiveFilters: readonly UnsupportedCashFilterDimension[]
  readonly note: string
}

export interface CompanyCashWindowTotals {
  readonly entryCount: number
  readonly inflowsCents: AggregateMoneyCents
  readonly outflowsCents: AggregateMoneyCents
  readonly netCashFlowCents: AggregateMoneyCents
}

export interface CashAttributionGapSummary {
  readonly hasUnattributedEntries: boolean
  readonly entryCount: number
  readonly inflowsCents: AggregateMoneyCents
  readonly outflowsCents: AggregateMoneyCents
  readonly cashEntryIds: readonly string[]
  readonly reason:
    | 'none'
    | 'mixed_sale_or_unverifiable_attribution_kept_at_company_level'
}

export interface MonthlyCashSeries {
  readonly status: 'available'
  readonly currencyCode: CurrencyCode
  readonly cashWindow: CashWindowDeclaration
  readonly filterScope: CashSeriesFilterScope
  readonly totalEntryCount: number
  readonly totalInflowsCents: AggregateMoneyCents
  readonly totalOutflowsCents: AggregateMoneyCents
  readonly totalNetCashFlowCents: AggregateMoneyCents
  readonly companyCashWindowTotals: CompanyCashWindowTotals
  readonly unattributedCash: CashAttributionGapSummary
  readonly byMonth: readonly MonthlyCashPoint[]
}

export interface OmittedMonthlyCashSeries {
  readonly status: 'omitted_by_query'
  readonly reason: 'excluded_by_query_option'
  readonly currencyCode: CurrencyCode
  readonly cashWindow: null
  readonly byMonth: null
}

export type OperationalCashSeriesResult = MonthlyCashSeries | OmittedMonthlyCashSeries

export interface LegacyCashSeriesUnavailable {
  readonly status: 'not_applicable_legacy_no_cash'
  readonly reason: 'legacy_history_does_not_create_cash_entries'
  readonly byMonth: readonly []
}

export interface MonthlyRecordWinner {
  readonly competenceKey: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly realizedProfitCents: AggregateMoneyCents
  readonly closingStatus: 'closed'
  readonly coverageStatus: 'complete' | 'zero_activity_confirmed'
}

export interface MonthlyRecordExclusion {
  readonly competenceKey: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly closingStatus: PeriodClosingStatus
  readonly coverageStatus: PeriodCoverageStatus
  readonly exclusionReasons: readonly RecordExclusionReason[]
}

export interface PartialMonthHighlight {
  readonly competenceKey: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly closingStatus: PeriodClosingStatus
  readonly coverageStatus: PeriodCoverageStatus
  readonly realizedProfit: MetricValue<AggregateMoneyCents>
  readonly exceedsClosedRecord: boolean
  readonly deltaAgainstClosedRecordCents: AggregateMoneyCents | null
}

/**
 * Resumo de recorde histórico mensal por lucro realizado comparável (CA-37 · RF-11 §3.11.4).
 * - Considera exclusivamente meses com `closingStatus === 'closed'` e cobertura completa/zero verificado.
 * - Empates são destacados integralmente em `tiedMonths` (ordem cronológica determinística).
 * - Meses parciais com lucro maior aparecem separadamente em `partialHighlights`, nunca no recorde fechado.
 * - Meses sem cobertura ficam em `excludedMonths`, nunca geram zero nem recorde.
 */
export interface MonthlyProfitRecordSummary {
  readonly source: ConcreteAnalyticsDataSource
  readonly currencyCode: CurrencyCode
  readonly profitConcept: 'realized_competence_profit_before_general_expenses'
  readonly status: 'single_winner' | 'tied' | 'unavailable'
  readonly isTie: boolean
  readonly recordProfitCents: AggregateMoneyCents | null
  readonly tiedMonths: readonly MonthlyRecordWinner[]
  readonly eligibleClosedMonthCount: number
  readonly excludedMonths: readonly MonthlyRecordExclusion[]
  readonly partialHighlights: readonly PartialMonthHighlight[]
  readonly unavailableReason: MetricUnavailableReason | null
}

export interface AcquisitionMonthlyContribution {
  readonly competenceKey: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly soldUnitCount: number
  readonly knownCostUnitCount: number
  readonly unknownCostUnitCount: number
  readonly netRevenueCents: AggregateMoneyCents
  readonly recognizedCost: MetricValue<AggregateMoneyCents>
  readonly adjustmentsProfitImpactCents: AggregateMoneyCents
  readonly chargeRecoveriesTotalCents: AggregateMoneyCents
  readonly disposalKnownLossCents: AggregateMoneyCents
  readonly realizedProfit: MetricValue<AggregateMoneyCents>
  readonly saleIds: readonly string[]
  readonly saleLineIds: readonly string[]
  readonly itemIds: readonly string[]
}

export type AcquisitionAttributedCashSummary =
  | {
      readonly status: 'available'
      readonly cashWindow: CashWindowDeclaration
      readonly inflowsCents: AggregateMoneyCents
      readonly outflowsCents: AggregateMoneyCents
      readonly netCashCents: AggregateMoneyCents
      readonly cashEntryIds: readonly string[]
      readonly unattributedMixedSaleCashInflowsCents: AggregateMoneyCents
      readonly unattributedMixedSaleCashOutflowsCents: AggregateMoneyCents
      readonly unattributedMixedSaleCashEntryIds: readonly string[]
      readonly capitalRecoveryPolicy: 'deferred_to_bi03_d22'
    }
  | {
      readonly status: 'omitted_by_query'
      readonly reason: 'excluded_by_query_option'
      readonly cashWindow: null
      readonly capitalRecoveryPolicy: 'deferred_to_bi03_d22'
    }

/**
 * Acumulado de resultado gerencial por aquisição de origem (CA-50 · D-06 · RF-11 §3.11.3).
 * Agrega cada unidade vendida uma única vez na competência de entrega, mantendo o caixa
 * atribuído à aquisição estritamente separado, com janela declarada e sem rateio inventado
 * para kits mistos (preservando a fronteira da BI-03/D-22).
 */
export interface AcquisitionOriginRollup {
  readonly originAcquisitionId: string | null
  readonly originAcquisitionTitle: string | null
  readonly originAcquisitionCompetenceDate: string | null
  readonly currencyCode: CurrencyCode
  readonly soldUnitCount: number
  readonly knownCostUnitCount: number
  readonly confirmedZeroCostUnitCount: number
  readonly unknownCostUnitCount: number
  readonly costCoverage: 'complete' | 'partial' | 'unknown'
  readonly totalNetRevenueCents: AggregateMoneyCents
  readonly totalRecognizedCost: MetricValue<AggregateMoneyCents>
  readonly totalAdjustmentsProfitImpactCents: AggregateMoneyCents
  readonly totalChargeRecoveriesCents: AggregateMoneyCents
  readonly totalDisposalKnownLossCents: AggregateMoneyCents
  readonly accumulatedRealizedProfit: MetricValue<AggregateMoneyCents>
  readonly marginPercent: MetricValue<number>
  readonly roiPercent: MetricValue<number>
  readonly byCompetenceMonth: readonly AcquisitionMonthlyContribution[]
  readonly unitOrigins: readonly UnitOriginDetail[]
  /** Recuperações de encargo em vendas mistas (múltiplas aquisições) mantidas no nível da empresa. */
  readonly unattributedMixedSaleChargeRecoveriesCents: AggregateMoneyCents
  readonly unattributedMixedSaleChargeRecoveryIds: readonly string[]
  /** Caixa verificavelmente atribuído à aquisição, com janela explícita ou estado omitido. */
  readonly attributedCash: AcquisitionAttributedCashSummary
  readonly capitalRecoveryPolicy: 'deferred_to_bi03_d22'
}

export interface OperationalSliceAttributionGaps {
  readonly hasGaps: boolean
  readonly unattributedChargeRecoveryCount: number
  readonly unattributedChargeRecoveriesCents: AggregateMoneyCents
  readonly unattributedChargeRecoveryIds: readonly string[]
  readonly companyTotalChargeRecoveriesCents: AggregateMoneyCents
  readonly unattributedAdjustmentCount: number
  readonly unattributedAdjustmentIds: readonly string[]
  readonly unattributedCashEntryCount: number
  readonly unattributedCashInflowsCents: AggregateMoneyCents
  readonly unattributedCashOutflowsCents: AggregateMoneyCents
  readonly unattributedCashEntryIds: readonly string[]
  readonly note: string | null
}

export interface CrossSourceOverlapDiagnostic {
  readonly competenceKey: CompetenceMonthKey
  readonly operationalSaleId: string
  readonly operationalSaleLineId: string
  readonly operationalItemTitle: string
  readonly operationalChargedAmountCents: MoneyCents
  readonly legacyRecordId: string
  readonly legacyProductName: string
  readonly legacyTotalRevenueCents: AggregateMoneyCents | null
  readonly legacyDatePrecision: LegacyDatePrecision
  readonly matchReasons: readonly ('same_competence_month' | 'similar_title' | 'equal_revenue')[]
  readonly resolutionState: 'unresolved_pending_mig03'
}

/**
 * Contrato explícito da visão consolidada conciliada antes da MIG-03 (CA-43).
 * Nunca mescla nem soma operacional + legado sem corte e vínculos verificados pela MIG-03.
 */
export interface ReconciledMonthlyAnalyticsUnavailable {
  readonly contractVersion: typeof BI01_CONTRACT_VERSION
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly currencyCode: CurrencyCode
  readonly source: 'reconciled'
  readonly query: MonthlyAnalyticsQuery
  readonly available: false
  readonly status: 'unavailable_pending_mig03'
  readonly reasonCode: 'mig03_cutover_and_overlap_evidence_required'
  readonly requiredMigrationMilestone: 'MIG-03'
  readonly pendingDecisionIds: readonly ['D-11', 'D-18']
  readonly message: string
  readonly series: null
  readonly recordSummary: null
  readonly cashSeries: null
  readonly operationalMonthKeysPresent: readonly CompetenceMonthKey[]
  readonly legacyMonthKeysPresent: readonly CompetenceMonthKey[]
  readonly overlappingCompetenceKeys: readonly CompetenceMonthKey[]
  readonly potentialOverlapDiagnostics: readonly CrossSourceOverlapDiagnostic[]
  readonly pendingPolicies: Bi01PendingPoliciesSummary
}

export interface OperationalMonthlyAnalyticsReport {
  readonly contractVersion: typeof BI01_CONTRACT_VERSION
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly currencyCode: CurrencyCode
  readonly source: 'operational'
  readonly query: MonthlyAnalyticsQuery
  readonly available: true
  readonly competenceSeries: readonly OperationalMonthlyCompetencePoint[]
  readonly recordSummary: MonthlyProfitRecordSummary
  readonly cashSeries: OperationalCashSeriesResult
  readonly acquisitionRollups: readonly AcquisitionOriginRollup[]
  readonly unitOrigins: readonly UnitOriginDetail[]
  readonly sliceAttributionGaps: OperationalSliceAttributionGaps
  readonly pendingPolicies: Bi01PendingPoliciesSummary
}

export interface LegacyMonthlyAnalyticsReport {
  readonly contractVersion: typeof BI01_CONTRACT_VERSION
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly currencyCode: CurrencyCode
  readonly source: 'legacy'
  readonly query: MonthlyAnalyticsQuery
  readonly available: true
  readonly competenceSeries: readonly LegacyMonthlyCompetencePoint[]
  readonly recordSummary: MonthlyProfitRecordSummary
  readonly cashSeries: LegacyCashSeriesUnavailable
  readonly pendingPolicies: Bi01PendingPoliciesSummary
}

export type MonthlyAnalyticsResponse =
  | OperationalMonthlyAnalyticsReport
  | LegacyMonthlyAnalyticsReport
  | ReconciledMonthlyAnalyticsUnavailable

/**
 * Comparação entre frações equivalentes de dois meses (ex.: dias 1..N) — CA-37 / CA-43.
 * Só disponível quando ambos os meses possuem granularidade diária exata (`exact_date`).
 */
export type PartialMonthFractionComparisonResult =
  | {
      readonly status: 'available'
      readonly cutoffDay: number
      readonly baselineMonth: CompetenceMonthKey
      readonly targetMonth: CompetenceMonthKey
      readonly baselineProfit: MetricValue<AggregateMoneyCents>
      readonly targetProfit: MetricValue<AggregateMoneyCents>
      readonly deltaCents: AggregateMoneyCents | null
      readonly baselineRecordCount: number
      readonly targetRecordCount: number
    }
  | {
      readonly status: 'unavailable'
      readonly cutoffDay: number
      readonly baselineMonth: CompetenceMonthKey
      readonly targetMonth: CompetenceMonthKey
      readonly reason: 'daily_granularity_unavailable' | 'invalid_cutoff_day' | 'no_data'
      readonly message: string
      readonly ineligibleMonthKeys: readonly CompetenceMonthKey[]
    }

/**
 * Contrato do serviço de leitura da BI-01 a ser implementado pelo backend Supabase
 * (após integração com MIG-03) e consumido pelo frontend React (Claude Code).
 */
export interface AnalyticsService {
  queryMonthlyMetrics(
    companyId: string,
    query: MonthlyAnalyticsQuery,
  ): Promise<AnalyticsResult<MonthlyAnalyticsResponse>>
}
