import type { NavSectionId } from '../app/navigation'
import type {
  MonetaryCoverageAggregate,
  StockAgingReport,
  StockAlertListCounts,
  StockCapitalBucketSummary,
} from '../alerts/types'
import type {
  AggregateMoneyCents,
  CurrencyCode,
  ItemCondition,
  MoneyCents,
} from '../domain/contracts'
import type { SaleChannel } from '../domain/sales'
import type { FinancialOverview } from '../finance/types'
import type { InventoryTotals } from '../inventory/types'
import type {
  OpeningBalanceNature,
  OpeningLookupCoverageDeclaration,
  OpeningStateSnapshot,
  OpeningStraddlingMonthStatus,
  PersistedOpeningState,
} from '../migration/openingTypes'
import type { ReservationTotalsSummary } from '../reservations/types'
import type { SaleTotalsSummary } from '../sales/types'
import type { Bi04MonthlyHistoryEvidenceRead, Bi04MonthlyHistoryIntegrity } from './bi04MonthlyHistoryEvidence'
import type { Bi04MonthlySalesValues, Bi04MonthlySalesValuesInput } from './bi04MonthlySalesValues'
import type { OpeningCashSingleSnapshotRead } from './bi04OpeningCashProof'
import type { Bi04PrecutoffExpensesRead } from './bi04PrecutoffExpenses'
import type {
  Bi02CoverageSummary,
  Bi02GroupBy,
  Bi02ProfitCoverage,
  Bi02Ranking,
  Bi02RankingMetric,
  Bi02RankingsResponse,
  Bi02SampleFilterEffect,
  Bi02SampledMetric,
  Bi02UnavailableReason,
} from './bi02Types'
import type {
  Bi03GapReason,
  Bi03Metric,
  Bi03PaidPrincipalRecovery,
  Bi03PerformanceReport,
  Bi03Ranking,
  Bi03RankingMetric,
} from './bi03Types'
import type {
  AnalyticsDataSource,
  AnalyticsResult,
  CashAttributionGapSummary,
  CompetenceMonthKey,
  LegacyMonthlyAnalyticsReport,
  MetricUnavailableReason,
  MetricValue,
  MonthlyAnalyticsResponse,
  MonthlyCashPoint,
  MonthlyProfitRecordSummary,
  OperationalMonthlyAnalyticsReport,
  OperationalResultAfterGeneralExpenses,
  OperationalSliceAttributionGaps,
  PeriodClosingEvidenceSummary,
  PeriodClosingStatus,
  PeriodCoverageStatus,
  ResultAfterGeneralExpensesUnavailableReason,
} from './types'

/**
 * Contrato compilável e domínio puro da BI-04 (Painel/Início, filtros, consolidação
 * comprovada sobre evidências persistidas da MIG-03, posição empresarial D-23 e exportação).
 *
 * Referências: DOCUMENTO_MESTRE.md (RF-11 §3.11, RF-10, CA-42/43/46), BI-04-PREPARACAO.md,
 * D-11/D-18/D-19/D-21/D-22/D-23 e contratos BI-01/02/03, ALT-01, EST-02, FIN-01 e MIG-03.
 *
 * Limites deste checkpoint:
 * - Somente tipos e funções puras reutilizando os módulos de domínio existentes.
 * - Sem dashboard/UI, migrations, alterações em `App.tsx` ou dados reais. O leitor que compõe
 *   as fontes fica em `supabaseBi04DashboardService.ts`.
 */

export const BI04_CONTRACT_VERSION = 'bi-04-contract.v1' as const
export const BI04_EXPORT_SCHEMA_VERSION = 'bi-04-export.v1' as const

// =============================================================================
// Consulta, eixos temporais explícitos, filtros e atalhos com recorte
// =============================================================================

export interface Bi04DateWindow {
  /** Dia inicial inclusivo (`YYYY-MM-DD`, fuso da empresa). */
  readonly startDate: string
  /** Dia final inclusivo (`YYYY-MM-DD`, fuso da empresa). */
  readonly endDate: string
}

export type Bi04FilterKey =
  | 'category'
  | 'brand'
  | 'condition'
  | 'salesChannel'
  | 'acquisitionId'
  | 'minSample'

export interface Bi04DashboardFilters {
  readonly category?: string | null
  readonly brand?: string | null
  readonly condition?: ItemCondition | 'all'
  readonly salesChannel?: SaleChannel | 'all'
  readonly acquisitionId?: string | null
  /** Amostra mínima para médias e percentuais da BI-02 (padrão `BI02_DEFAULT_MIN_SAMPLE = 3`). */
  readonly minSample?: number
}

export interface Bi04DashboardQuery {
  readonly source: AnalyticsDataSource
  /** Período de competência gerencial (`YYYY-MM`, inclusivo). */
  readonly startMonth: CompetenceMonthKey
  readonly endMonth: CompetenceMonthKey
  /** Competência em foco no topo do painel; padrão: mês atual se dentro do intervalo, senão `endMonth`. */
  readonly focusMonth?: CompetenceMonthKey | null
  /** Janela de caixa explícita por data efetiva (`YYYY-MM-DD`), independente da competência. */
  readonly cashWindow: Bi04DateWindow
  /** Data explícita da posição (estoque, caixa, obrigações, alertas e patrimônio); padrão: `businessDate`. */
  readonly positionDate?: string | null
  readonly rankingGroupBy?: Bi02GroupBy
  readonly rankingMetric?: Bi02RankingMetric
  readonly acquisitionRankingMetric?: Bi03RankingMetric
  readonly filters?: Bi04DashboardFilters
}

export type Bi04TemporalAxisKind =
  | 'competence_period'
  | 'cash_window'
  | 'position_date'
  | 'lot_full_history'
  | 'snapshot_date'

export interface Bi04TemporalAxes {
  readonly positionDate: string
  readonly timezone: string
  readonly competencePeriod: {
    readonly startMonth: CompetenceMonthKey
    readonly endMonth: CompetenceMonthKey
    readonly focusMonth: CompetenceMonthKey
  }
  readonly cashWindow: {
    readonly startDate: string
    readonly endDate: string
    readonly basis: 'effective_cash_date'
  }
}

export interface Bi04NormalizedFilters {
  readonly category: string | null
  readonly brand: string | null
  readonly condition: ItemCondition | 'all'
  readonly salesChannel: SaleChannel | 'all'
  readonly acquisitionId: string | null
  readonly minSample: number
}

export interface Bi04FilterScope {
  readonly appliedFilters: readonly Bi04FilterKey[]
  readonly ignoredFilters: readonly Bi04FilterKey[]
  readonly note: string | null
}

export type Bi04DrillDownView =
  | 'monthly'
  | 'rankings'
  | 'acquisitions'
  | 'payables'
  | 'cash'
  | 'physical_stock'
  | 'actionable_alerts'
  | 'critical_alerts'
  | 'opening_state'
  | 'receivables'
  | 'sale_charges'
  | 'reservations'
  | 'new_acquisition'
  | 'new_sale'
  | 'new_reservation'

export interface Bi04DrillDownLink {
  readonly targetSection: NavSectionId
  readonly targetView: Bi04DrillDownView
  readonly label: string
  /** Parâmetros suportados pelo destino, preservando o recorte ativo. */
  readonly supportedParams: Readonly<Record<string, string | number | boolean | null>>
  /** Filtros ativos do painel que o destino não suporta (explicitados para o usuário). */
  readonly omittedFilters: readonly Bi04FilterKey[]
}

export interface Bi04QuickAction {
  readonly id: string
  readonly label: string
  readonly link: Bi04DrillDownLink
}

// =============================================================================
// Envelope de fontes (degradação limpa quando uma fonte fica indisponível)
// =============================================================================

export type Bi04SourceUnavailableReason =
  | 'source_unavailable'
  | 'read_failed'
  | 'not_configured'
  | 'not_applicable_for_source'
  | 'unsupported_filter_for_source'
  | 'scope_mismatch'
  | 'permission_denied'
  | 'position_history_not_supported'

export const BI04_SOURCE_UNAVAILABLE_LABELS: Record<Bi04SourceUnavailableReason, string> = {
  source_unavailable: 'Fonte indisponível nesta consulta',
  read_failed: 'Falha ao consultar a fonte',
  not_configured: 'Serviço da fonte não configurado',
  not_applicable_for_source: 'Não se aplica à fonte selecionada',
  unsupported_filter_for_source: 'Filtro ativo não suportado pela fonte selecionada',
  scope_mismatch: 'Resposta da fonte não corresponde ao recorte solicitado',
  permission_denied: 'Sem permissão para consultar esta fonte',
  position_history_not_supported:
    'A fonte só informa a posição atual; não há posição histórica para a data pedida',
}

export type Bi04SourceInput<T> =
  | { readonly status: 'loaded'; readonly data: T }
  | {
      readonly status: 'unavailable'
      readonly reason: Bi04SourceUnavailableReason
      readonly message?: string
    }

// =============================================================================
// Entradas da consolidação comprovada (MIG-03) e fotografias condicionais (MIG-04)
// =============================================================================

/**
 * Evidência mensal de sobreposição derivada das tabelas persistidas da MIG-03
 * (`company_openings`, `opening_overlap_decisions`, `opening_straddling_months`)
 * cruzadas com os registros de `legacy_sales_records` e `sales` da competência.
 *
 * Só é aceita quando `snapshotFreshness === 'verified_unchanged'` e cobertura completa.
 */
export interface Bi04ReconciledMonthProofInput {
  readonly competenceKey: CompetenceMonthKey
  /** Registros legados pré-corte sem candidatos (verificados sob cobertura completa). */
  readonly legacyVerifiedNoCandidateCount: number
  readonly legacyVerifiedNoCandidateRevenueCents: AggregateMoneyCents
  readonly legacyVerifiedNoCandidateKnownCostCents: AggregateMoneyCents
  /** Lucro conhecido apenas das linhas com custo conhecido (nunca infla lucro com linha sem custo). */
  readonly legacyVerifiedNoCandidateKnownProfitCents: AggregateMoneyCents
  readonly legacyVerifiedNoCandidateUnknownCostCount: number
  /** Registros legados com todos os pares decididos como `distinct_occurrences`. */
  readonly distinctLegacyCount: number
  readonly distinctLegacyRevenueCents: AggregateMoneyCents
  readonly distinctLegacyKnownCostCents: AggregateMoneyCents
  readonly distinctLegacyKnownProfitCents: AggregateMoneyCents
  readonly distinctLegacyUnknownCostCount: number
  /** Pares `linked` (sem divergência): venda operacional já está na BI-01, legado deduplicado. */
  readonly linkedDedupedLegacyCount: number
  /** Pendências que impedem inclusão das linhas legadas afetadas no consolidado. */
  readonly pendingValueDecisionCount: number
  readonly unreconciledLegacyCount: number
  readonly notReviewedLegacyCount: number
  /** Anomalia: registros legados com competência posterior à data de corte. */
  readonly afterCutoffLegacyCount: number
}

/**
 * Presença de registros legados numa competência, lida ao vivo. Só prova ausência quando a leitura
 * da competência é completa.
 */
export interface Bi04LegacyPresenceProof {
  readonly competenceKey: CompetenceMonthKey
  readonly readCompleteness: 'complete' | 'partial'
  readonly legacyRecordCount: number
}

export interface Bi04ReconciledEvidenceInput {
  readonly operationalReport?: OperationalMonthlyAnalyticsReport | null
  readonly legacyReport?: LegacyMonthlyAnalyticsReport | null
  /**
   * Prova de que não houve inserção/alteração em `legacy_sales_records` nem em vendas pré-corte
   * após `company_openings.confirmed_at`. A MIG-03 hoje não persiste fingerprint vivo para isso.
   */
  readonly snapshotFreshness: 'verified_unchanged' | 'stale_or_unverified'
  /** Evidência mensal explícita por competência (necessária porque `historyDigest` é global). */
  readonly byMonth?: readonly Bi04ReconciledMonthProofInput[]
  /**
   * Prova por competência usada nos meses posteriores ao corte. Sem ela (ou sem a evidência mensal
   * completa em `byMonth`), o mês pós-corte fica bloqueado: desconhecido não é zero.
   */
  readonly legacyPresenceByMonth?: readonly Bi04LegacyPresenceProof[]
}

export type Bi04EquitySnapshotScope =
  | 'business_only'
  | 'mixed_business_and_personal'
  | 'personal_only'

export type Bi04EquitySnapshotCategoryKind = 'business' | 'personal' | 'unclassified_aggregate'

export interface Bi04HistoricalEquitySnapshotItem {
  readonly categoryLabel: string
  readonly kind: Bi04EquitySnapshotCategoryKind
  readonly amountCents: MoneyCents
}

/** Fotografia patrimonial histórica opcional (MIG-04). Nunca entra em receita, caixa ou posição operacional. */
export interface Bi04HistoricalEquitySnapshot {
  readonly snapshotId: string
  readonly snapshotDate: string
  readonly basis: string
  readonly scope: Bi04EquitySnapshotScope
  readonly isProjection: boolean
  readonly items: readonly Bi04HistoricalEquitySnapshotItem[]
  readonly note?: string | null
}

/**
 * Movimentos de caixa depois do corte da abertura: leitura FIN-01 própria, só com o período, sem
 * aquisição nem origem, para o total cobrir todos os lançamentos da empresa. O domínio confere
 * empresa, data, fuso e período antes de somar ao saldo gravado.
 */
export interface Bi04PostCutoffCashInput {
  /** Período pedido ao FIN-01: do dia seguinte ao corte até a data de posição. */
  readonly window: { readonly startDate: string; readonly endDate: string }
  readonly overview: Bi04SourceInput<FinancialOverview>
}

/**
 * Existe lançamento de caixa com data efetiva até o corte gravado no banco (`recorded_at`) depois de
 * `confirmed_at` da abertura? `found: false` não prova cobertura: `recorded_at` é o início da
 * transação do gravador, e os gravadores de caixa não são serializados com a confirmação.
 */
export interface Bi04LateCashEntryProbe {
  readonly companyId: string
  readonly found: boolean
}

/** Componentes empresariais sem filtros, lidos juntos na data de negócio da empresa. */
export interface Bi04PositionComponentsSnapshot {
  readonly companyId: string
  readonly positionDate: string
  readonly cashProof: OpeningCashSingleSnapshotRead
  readonly stockCost: MonetaryCoverageAggregate
  readonly receivablesCents: AggregateMoneyCents
  readonly payablesCents: AggregateMoneyCents
  readonly saleChargesCents: AggregateMoneyCents
  readonly refundableDepositsCents: AggregateMoneyCents
  readonly openingBalancesNotLinkedToSettlements: boolean
}

export interface Bi04DashboardInputs {
  readonly companyId: string
  readonly timezone?: string | null
  readonly businessDate: string
  readonly currencyCode?: CurrencyCode
  readonly query: Bi04DashboardQuery
  readonly bi01?: Bi04SourceInput<MonthlyAnalyticsResponse>
  readonly bi02?: Bi04SourceInput<Bi02RankingsResponse>
  readonly bi03?: Bi04SourceInput<Bi03PerformanceReport>
  readonly finance?: Bi04SourceInput<FinancialOverview>
  readonly salesTotals?: Bi04SourceInput<SaleTotalsSummary>
  readonly reservationTotals?: Bi04SourceInput<ReservationTotalsSummary>
  readonly inventoryTotals?: Bi04SourceInput<InventoryTotals>
  readonly alertsReport?: Bi04SourceInput<StockAgingReport>
  readonly alertsCounts?: Bi04SourceInput<StockAlertListCounts>
  readonly openingState?: Bi04SourceInput<OpeningStateSnapshot>
  readonly postCutoffCash?: Bi04PostCutoffCashInput
  readonly lateCashEntry?: Bi04SourceInput<Bi04LateCashEntryProbe>
  /**
   * Leitura em snapshot MVCC único (`public.query_opening_cash_position`) para aberturas v4
   * com evidência selada de cobertura de caixa até o corte (Opção D). Quando ausente, preserva
   * integralmente o envelope legado (`postCutoffCash` + `lateCashEntry`) como `partial`.
   */
  readonly openingCashPositionProof?: Bi04SourceInput<OpeningCashSingleSnapshotRead>
  readonly positionSnapshot?: Bi04PositionComponentsSnapshot
  readonly reconciledEvidence?: Bi04ReconciledEvidenceInput
  /**
   * Leitura em snapshot único da prova mensal gravada na abertura
   * (`public.query_opening_monthly_history_evidence`). Só alimenta o diagnóstico de integridade do
   * cartão conciliado: não libera mês, não promove `snapshotFreshness` e não entra em `byMonth`.
   */
  readonly monthlyHistoryEvidence?: Bi04SourceInput<Bi04MonthlyHistoryEvidenceRead>
  /**
   * Apuração mensal de vendas dos meses pré-corte sem ambiguidade (`public.query_opening_monthly_sales_values`),
   * com o recorte pedido. Só alimenta o cartão de apuração: não soma, não libera mês e não entra em `byMonth`.
   */
  readonly monthlySalesValues?: Bi04MonthlySalesValuesInput
  readonly precutoffExpenses?: Bi04SourceInput<Bi04PrecutoffExpensesRead>
  readonly historicalEquitySnapshots?: Bi04SourceInput<readonly Bi04HistoricalEquitySnapshot[]>
}

// =============================================================================
// Seção 1: Resultado por competência (BI-01)
// =============================================================================

export interface Bi04CompetenceMonthView {
  readonly competenceKey: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly source: 'operational' | 'legacy'
  readonly closingStatus: PeriodClosingStatus
  readonly coverageStatus: PeriodCoverageStatus
  readonly closingEvidence: PeriodClosingEvidenceSummary | null
  readonly recordEligible: boolean
  readonly soldUnitCount: number
  readonly netRevenue: MetricValue<AggregateMoneyCents>
  readonly recognizedCost: MetricValue<AggregateMoneyCents>
  readonly realizedProfit: MetricValue<AggregateMoneyCents>
  readonly marginPercent: MetricValue<number>
  readonly roiPercent: MetricValue<number>
  readonly hasNegativeRealizedResult: boolean
  readonly recordedGeneralExpensesReferenceCents: AggregateMoneyCents
  readonly resultAfterGeneralExpenses:
    | OperationalResultAfterGeneralExpenses
    | {
        readonly status: 'unavailable'
        readonly value: null
        readonly reason: ResultAfterGeneralExpensesUnavailableReason
      }
  readonly originRefCount: number
}

export interface Bi04PeriodRollupSummary {
  readonly monthCount: number
  readonly closedCompleteMonthCount: number
  readonly partialOrUnverifiedMonthCount: number
  readonly noDataMonthCount: number
  readonly soldUnitCount: number
  readonly netRevenue: MetricValue<AggregateMoneyCents>
  readonly recognizedCost: MetricValue<AggregateMoneyCents>
  readonly realizedProfit: MetricValue<AggregateMoneyCents>
  readonly marginPercent: MetricValue<number>
  readonly roiPercent: MetricValue<number>
  readonly hasNegativeRealizedResult: boolean
  readonly recordedGeneralExpensesReferenceCents: AggregateMoneyCents
}

export interface Bi04ResultSection {
  readonly status: 'available' | 'partial' | 'unavailable'
  readonly unavailableReason: Bi04SourceUnavailableReason | MetricUnavailableReason | null
  readonly source: AnalyticsDataSource
  readonly temporalAxis: 'competence_period'
  readonly filterScope: Bi04FilterScope
  readonly focusMonth: Bi04CompetenceMonthView | null
  readonly periodSummary: Bi04PeriodRollupSummary | null
  readonly recordSummary: MonthlyProfitRecordSummary | null
  readonly sliceAttributionGaps: OperationalSliceAttributionGaps | null
  readonly series: readonly Bi04CompetenceMonthView[]
  readonly drillDown: Bi04DrillDownLink
}

// =============================================================================
// Seção 2: Giro e rankings (BI-02 e BI-03, sem cobertura falsa)
// =============================================================================

export interface Bi04TurnoverSummary {
  readonly definition: 'entry_to_effective_sale_days'
  readonly groupKey: string | null
  readonly groupLabel: string | null
  readonly medianDays: Bi02SampledMetric<number>
  readonly meanDays: Bi02SampledMetric<number>
}

export interface Bi04Bi02GroupMeta {
  readonly label: string
  readonly netUnits: number
  readonly sampleEligible: number | null
  readonly sampleExcluded: number | null
}

export interface Bi04Bi02PanelSection {
  readonly status: 'available' | 'partial' | 'unavailable'
  readonly unavailableReason: Bi04SourceUnavailableReason | Bi02UnavailableReason | null
  readonly temporalAxis: 'competence_period'
  readonly window: Bi04DateWindow | null
  readonly filterScope: Bi04FilterScope
  readonly coverage: Bi02CoverageSummary | null
  readonly truncated: boolean
  /** `true` somente quando `coverage.verified === true` e a leitura não foi truncada. */
  readonly isComparable: boolean
  readonly groupBy: Bi02GroupBy
  readonly selectedMetric: Bi02RankingMetric
  readonly sampleFilterEffect: Bi02SampleFilterEffect | null
  readonly profitCoverage: Bi02ProfitCoverage | null
  readonly ranking: Bi02Ranking | null
  readonly groupMetaByKey: Readonly<Record<string, Bi04Bi02GroupMeta>>
  readonly turnoverHighlight: Bi04TurnoverSummary | null
  readonly drillDown: Bi04DrillDownLink
}

export interface Bi04InProgressLotHighlight {
  readonly acquisitionId: string
  readonly title: string
  readonly competenceDate: string
  /** Recuperação sobre o desembolso efetivo (principal pago · D-22). */
  readonly paidPrincipalRecovery: Pick<
    Bi03PaidPrincipalRecovery,
    'firstCoveredDate' | 'recoveryDays' | 'currentlyCovered' | 'coverageLostAfterFirst'
  >
  readonly principalPaidCents: AggregateMoneyCents
  readonly principalRemainingCents: Bi03Metric<AggregateMoneyCents>
  readonly recoveryOverPrincipalPaidPercent: Bi03Metric<number>
  /** Cobertura sobre o capital contratado comparável (referência separada · D-22). */
  readonly contractedComparableCents: Bi03Metric<AggregateMoneyCents>
  readonly progressOverContractedPercent: Bi03Metric<number>
  readonly contractedCurrentlyCovered: boolean | null
  readonly cashIncompleteReason: Bi03PerformanceReport['lots'][number]['recovery']['cashIncompleteReason']
  readonly drillDown: Bi04DrillDownLink
}

export interface Bi04Bi03PanelSection {
  readonly status: 'available' | 'partial' | 'unavailable'
  readonly unavailableReason: Bi04SourceUnavailableReason | Bi03GapReason | null
  readonly temporalAxis: 'lot_full_history'
  readonly businessDate: string | null
  readonly filterScope: Bi04FilterScope
  readonly datasetCompleteness: 'complete' | 'partial' | 'not_provided' | null
  readonly isComparable: boolean
  readonly closedCount: number
  readonly inProgressCount: number
  readonly selectedMetric: Bi03RankingMetric
  /** Ranking definitivo exclusivo de lotes financeiramente encerrados, com exclusões preservadas. */
  readonly ranking: Bi03Ranking | null
  readonly lotTitlesById: Readonly<Record<string, string>>
  /** Lotes em andamento separados do ranking definitivo, mantendo pago vs contratado distintos. */
  readonly inProgressHighlights: readonly Bi04InProgressLotHighlight[]
  readonly drillDown: Bi04DrillDownLink
}

export interface Bi04RankingsSection {
  readonly bi02: Bi04Bi02PanelSection
  readonly bi03: Bi04Bi03PanelSection
}

// =============================================================================
// Seção 3: Caixa e compromissos (FIN-01, vendas, reservas e saldos de abertura)
// =============================================================================

export interface Bi04OpeningBalanceSnapshot {
  readonly nature: OpeningBalanceNature
  readonly referenceDate: string
  readonly amountState: 'declared' | 'confirmed_zero'
  readonly amountCents: AggregateMoneyCents
  readonly breakdownItemCount: number
}

export type Bi04PositionUnavailableReason =
  | Bi04SourceUnavailableReason
  | 'opening_cash_balance_unconfirmed'
  | 'cash_position_before_opening'
  | 'cash_cutoff_reconciliation_unproven'
  | 'cash_cutoff_coverage_unproven'
  | 'cash_entry_recorded_after_opening'
  | 'stock_cost_coverage_incomplete'
  | 'stock_cost_unavailable'
  | 'liquidation_estimate_not_modeled'
  | 'opening_balances_not_linked_to_settlements'
  | 'incomplete_position_components'
  | 'position_snapshot_unverified'

export const BI04_POSITION_UNAVAILABLE_LABELS: Record<Bi04PositionUnavailableReason, string> = {
  ...BI04_SOURCE_UNAVAILABLE_LABELS,
  opening_cash_balance_unconfirmed:
    'Sem saldo de caixa de abertura confirmado (MIG-03); exibidos apenas movimentos registrados no app',
  cash_position_before_opening: 'A data da posição precede o saldo de abertura conferido',
  cash_cutoff_reconciliation_unproven:
    'Movimentos de caixa posteriores à data de corte não isolados; saldo inicial não somado ao histórico bruto para evitar duplicidade',
  cash_cutoff_coverage_unproven:
    'Subtotal conhecido: não há prova de que todo lançamento até o corte entrou no saldo conferido',
  cash_entry_recorded_after_opening:
    'Subtotal conhecido: há lançamento até o corte registrado depois da confirmação da abertura, sem prova de que está no saldo conferido',
  stock_cost_coverage_incomplete: 'Há unidades físicas em estoque sem custo conhecido',
  stock_cost_unavailable: 'Nenhuma unidade física em estoque possui custo conhecido',
  liquidation_estimate_not_modeled:
    'Estimativa confirmada de liquidação ainda não modelada separadamente do preço anunciado',
  opening_balances_not_linked_to_settlements:
    'Saldos iniciais a receber/a pagar (MIG-03) não têm vínculo de liquidação posterior; mantidos separados',
  incomplete_position_components: 'Um ou mais componentes da posição empresarial estão parciais ou indisponíveis',
  position_snapshot_unverified: 'Os componentes da posição foram consultados em momentos diferentes',
}

export type Bi04PositionMetric<T> =
  | { readonly status: 'available'; readonly value: T; readonly isConfirmedZero?: boolean }
  | {
      readonly status: 'partial'
      readonly knownValue: T
      readonly reason: Bi04PositionUnavailableReason
    }
  | {
      readonly status: 'unavailable'
      readonly value: null
      readonly reason: Bi04PositionUnavailableReason
    }

export interface Bi04FinanceSection {
  readonly status: 'available' | 'partial' | 'unavailable'
  readonly unavailableReason:
    | Bi04SourceUnavailableReason
    | 'legacy_history_does_not_create_cash_entries'
    | null
  readonly cashWindowFlow: {
    readonly temporalAxis: 'cash_window'
    readonly window: Bi04DateWindow
    readonly filterScope: Bi04FilterScope
    readonly status: 'available' | 'unavailable'
    readonly reason: Bi04SourceUnavailableReason | 'legacy_history_does_not_create_cash_entries' | null
    readonly entryCount: number | null
    readonly inflowsCents: AggregateMoneyCents | null
    readonly outflowsCents: AggregateMoneyCents | null
    readonly netCashFlowCents: AggregateMoneyCents | null
    readonly monthlyCashSeries: readonly MonthlyCashPoint[]
    readonly unattributedCash: CashAttributionGapSummary | null
  }
  readonly cashPosition: {
    readonly temporalAxis: 'position_date'
    readonly positionDate: string
    readonly openingCashBalance: Bi04OpeningBalanceSnapshot | null
    readonly registeredMovementsNetCents: AggregateMoneyCents | null
    readonly reconciledCashBalance: Bi04PositionMetric<AggregateMoneyCents>
  }
  readonly commitments: {
    readonly temporalAxis: 'position_date'
    readonly positionDate: string
    readonly payablesRemaining: Bi04PositionMetric<AggregateMoneyCents>
    readonly payablesOverdueCents: AggregateMoneyCents | null
    readonly payablesOpenCount: number | null
    readonly payablesOverdueCount: number | null
    readonly unlinkedDirectCostsTotal: number | null
    readonly saleChargesOpen: Bi04PositionMetric<AggregateMoneyCents>
    readonly saleChargesPendingCount: number | null
    readonly receivablesRemaining: Bi04PositionMetric<AggregateMoneyCents>
    readonly receivablesOpenCount: number | null
    readonly receivablesOverdueCount: number | null
    readonly refundableReservationDeposits: Bi04PositionMetric<AggregateMoneyCents>
    readonly openReservationCount: number | null
    readonly expiredPendingReservationCount: number | null
    /** Previsão de saldo acordado em reservas abertas; nunca é recebível confirmado nem caixa. */
    readonly reservationAgreedRemainingForecastCents: AggregateMoneyCents | null
    readonly openingReceivablesSnapshot: Bi04OpeningBalanceSnapshot | null
    readonly openingPayablesSnapshot: Bi04OpeningBalanceSnapshot | null
  }
  readonly drillDowns: {
    readonly cash: Bi04DrillDownLink
    readonly payables: Bi04DrillDownLink
    readonly receivables: Bi04DrillDownLink
    readonly reservations: Bi04DrillDownLink
  }
}

// =============================================================================
// Seção 4: Estoque, capital parado e alertas (EST-02 e ALT-01)
// =============================================================================

export interface Bi04StockAndAlertsSection {
  readonly status: 'available' | 'partial' | 'unavailable'
  readonly unavailableReason: Bi04SourceUnavailableReason | null
  readonly temporalAxis: 'position_date'
  readonly positionDate: string
  readonly filterScope: Bi04FilterScope
  readonly physicalUnitCount: number | null
  readonly availableUnitCount: number | null
  readonly costMissingCount: number | null
  readonly priceMissingCount: number | null
  readonly ageUnavailableCount: number | null
  /** Base 1: custo de estoque físico (ALT-01 / EST-02). */
  readonly costCapital: MonetaryCoverageAggregate | null
  /** Base 2: preço anunciado do estoque físico (estritamente separado do custo). */
  readonly listedSaleValue: MonetaryCoverageAggregate | null
  /** Base 3: estimativa confirmada de liquidação (estritamente separada do preço anunciado). */
  readonly confirmedLiquidationEstimate: Bi04PositionMetric<AggregateMoneyCents>
  readonly stalledCapital: {
    readonly attentionOrOlder: StockCapitalBucketSummary
    readonly stalledOrCritical: StockCapitalBucketSummary
    readonly criticalOnly: StockCapitalBucketSummary
    readonly suspendedByStatus: StockCapitalBucketSummary
  } | null
  /** Fila acionável separada de avisos suspensos por reserva/manutenção. */
  readonly alerts: StockAlertListCounts | null
  readonly drillDowns: {
    readonly stock: Bi04DrillDownLink
    readonly alerts: Bi04DrillDownLink
    readonly criticalAlerts: Bi04DrillDownLink
  }
}

// =============================================================================
// Seção 5: Consolidado conciliado — provas persistidas pela MIG-03 e lacunas
// =============================================================================

export interface Bi04Mig03PersistedProofSummary {
  readonly openingId: string
  readonly referenceDate: string
  readonly cutoffMonth: CompetenceMonthKey
  readonly cutoffSemantics: PersistedOpeningState['cutoffSemantics']
  readonly defaultsVersion: string
  readonly confirmedAt: string
  readonly reviewVersion: string
  readonly lookupCoverage: OpeningLookupCoverageDeclaration
  readonly historyDigestScope: 'company_total_at_confirmation_snapshot'
  readonly overlapCounters: {
    readonly linked: number
    readonly pendingValue: number
    readonly distinct: number
    readonly unreconciled: number
    readonly legacyNotReviewedCount: number
    readonly operationalSalesWithAdjustmentsCount: number | null
  }
  readonly balancesPersisted: readonly OpeningBalanceNature[]
}

export interface Bi04StraddlingCompetenceHighlight {
  readonly competenceKey: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly referenceDate: string
  readonly status: OpeningStraddlingMonthStatus | 'detected_by_mid_month_cutoff'
  readonly userConfirmed: boolean
  readonly legacyRecordCount: number
  readonly reconciliationNote: string | null
  /** Invariante MIG-03: o lado do corte nunca é deduzido. */
  readonly sideOfCutoffDeduced: false
  /** Invariante MIG-03: o mês atravessado nunca entra no consolidado enquanto `MIG03-STRADDLING-METHOD` estiver aberta. */
  readonly includedInConsolidatedView: false
}

export type Bi04ReconciledMonthZone = 'before_cutoff' | 'straddling_cutoff' | 'after_cutoff'

export type Bi04ReconciledMonthStatus =
  | 'operational_post_cutoff'
  | 'proven_intersection_calculable'
  | 'excluded_straddling_month'
  | 'blocked_by_overlap_or_coverage'
  | 'blocked_no_confirmed_opening'

export type Bi04ConsolidationGapCode =
  | 'no_confirmed_mig03_opening'
  | 'mig03_snapshot_not_live_revalidated'
  | 'mig03_history_digest_not_monthly'
  | 'mig03_revenue_basis_excludes_neg04_adjustments'
  | 'mig03_lookup_coverage_incomplete'
  | 'mig03_straddling_month_excluded'
  | 'mig03_unresolved_or_divergent_overlap'
  | 'mig03_legacy_records_after_cutoff'
  | 'mig03_after_cutoff_absence_unproven'
  | 'mig03_opening_state_unavailable'
  | 'mig03_legacy_expenses_unreconciled'
  | 'unsupported_operational_filters_for_legacy'
  | 'decision_mig03_cutoff_real_open'
  | 'decision_mig03_policies_open'

export interface Bi04ConsolidationGap {
  readonly code: Bi04ConsolidationGapCode
  readonly category: 'mig03_persistence' | 'reader_missing' | 'coverage_incomplete' | 'decision_pending'
  readonly blocksCalculation: boolean
  readonly decisionIds: readonly string[]
  readonly message: string
}

export interface Bi04ReconciledMonthEvaluation {
  readonly competenceKey: CompetenceMonthKey
  readonly zone: Bi04ReconciledMonthZone
  readonly status: Bi04ReconciledMonthStatus
  readonly includedInTotals: boolean
  readonly isStraddlingCompetence: boolean
  readonly deduplicatedLinkedCount: number
  readonly distinctLegacyCount: number
  readonly legacyVerifiedNoCandidateCount: number
  readonly excludedUnreconciledCount: number
  readonly excludedPendingValueCount: number
  readonly excludedNotReviewedCount: number
  readonly excludedAfterCutoffLegacyCount: number
  readonly netRevenue: MetricValue<AggregateMoneyCents>
  readonly recognizedCost: MetricValue<AggregateMoneyCents>
  readonly realizedProfit: MetricValue<AggregateMoneyCents>
  readonly blockingReasons: readonly Bi04ConsolidationGapCode[]
}

export interface Bi04ReconciledSection {
  readonly hasConfirmedOpening: boolean
  readonly persistedProof: Bi04Mig03PersistedProofSummary | null
  /** Competência atravessada pelo corte, destacada sempre que existir. */
  readonly straddlingCompetence: Bi04StraddlingCompetenceHighlight | null
  readonly snapshotFreshness: 'verified_unchanged' | 'stale_or_unverified' | 'not_applicable'
  readonly intersectionStatus:
    | 'proven_complete'
    | 'proven_partial'
    | 'post_cutoff_operational_only'
    | 'blocked'
  readonly months: readonly Bi04ReconciledMonthEvaluation[]
  readonly calculableMonthCount: number
  readonly excludedMonthCount: number
  readonly periodTotals: {
    readonly netRevenue: MetricValue<AggregateMoneyCents>
    readonly recognizedCost: MetricValue<AggregateMoneyCents>
    readonly realizedProfit: MetricValue<AggregateMoneyCents>
  } | null
  readonly nonApplicableCapabilities: {
    readonly cashSeries: 'operational_only_legacy_has_no_cash'
    readonly turnover: 'operational_only_legacy_lacks_exact_dates'
    readonly sellThrough: 'operational_only_legacy_lacks_cohort'
    readonly resultAfterGeneralExpenses: 'unavailable_pending_d11_d18_d19'
  }
  readonly blockingGaps: readonly Bi04ConsolidationGap[]
  /**
   * Integridade da base mensal gravada na abertura. Ausente quando a leitura não foi pedida (fontes
   * operacional e legada, ou filtros que a visão conciliada não suporta). Só diagnóstico.
   */
  readonly monthlyHistoryIntegrity?: Bi04MonthlyHistoryIntegrity
  /**
   * Apuração de vendas mês a mês, só pré-corte e só sem ambiguidade. Ausente quando a leitura não foi
   * pedida. Nunca soma meses, não libera mês e fica fora de todo total do consolidado.
   */
  readonly monthlySalesValues?: Bi04MonthlySalesValues
  /** Conferência viva por fonte, sem dedução e fora dos totais do consolidado. */
  readonly precutoffExpenses?: Bi04SourceInput<Bi04PrecutoffExpensesRead>
  readonly drillDown: Bi04DrillDownLink
}

// =============================================================================
// Seção 6: Posição empresarial (D-23) e fotografias condicionais (MIG-04)
// =============================================================================

export interface Bi04PendingDecisionNote {
  readonly decisionId: string
  readonly scope: string
  readonly summary: string
}

export interface Bi04BusinessPositionGap {
  readonly component:
    | 'cash'
    | 'stock_at_cost'
    | 'operational_receivables'
    | 'operational_payables'
    | 'open_sale_charges'
    | 'refundable_reservation_deposits'
    | 'opening_receivables_payables_link'
    | 'liquidation_estimate'
  readonly reason: Bi04PositionUnavailableReason
  readonly message: string
}

export interface Bi04ConditionalMig04SnapshotView {
  readonly snapshotId: string
  readonly snapshotDate: string
  readonly basis: string
  readonly scope: Bi04EquitySnapshotScope
  readonly businessSubtotalCents: AggregateMoneyCents
  readonly excludedPersonalItemCount: number
  readonly excludedUnclassifiedItemCount: number
  readonly note: string | null
}

export interface Bi04ConditionalMig04Snapshots {
  readonly status: 'not_adopted_mig04_pending' | 'available' | 'unavailable'
  readonly unavailableReason: Bi04SourceUnavailableReason | null
  /** Sempre `true`: fotografias históricas nunca entram na posição operacional nem em receita. */
  readonly separateFromOperationalPosition: true
  readonly excludedProjectionCount: number
  readonly excludedPersonalOnlySnapshotCount: number
  readonly snapshots: readonly Bi04ConditionalMig04SnapshotView[]
}

export interface Bi04BusinessPositionSection {
  readonly temporalAxis: 'position_date'
  readonly positionDate: string
  /** Uma única base de estoque entra na posição empresarial (nunca soma custo + anunciado). */
  readonly stockBasis: 'cost'
  /** Bens pessoais permanecem estritamente fora da posição empresarial (D-17 / D-23). */
  readonly personalAssetsExcluded: true
  readonly excludedPersonalItemsCount: number
  readonly components: {
    readonly cash: Bi04PositionMetric<AggregateMoneyCents>
    readonly stockAtCost: Bi04PositionMetric<AggregateMoneyCents>
    readonly operationalReceivables: Bi04PositionMetric<AggregateMoneyCents>
    readonly operationalPayables: Bi04PositionMetric<AggregateMoneyCents>
    readonly openSaleCharges: Bi04PositionMetric<AggregateMoneyCents>
    readonly refundableReservationDeposits: Bi04PositionMetric<AggregateMoneyCents>
  }
  readonly separateOpeningSnapshots: {
    readonly receivables: Bi04OpeningBalanceSnapshot | null
    readonly payables: Bi04OpeningBalanceSnapshot | null
    readonly note: string
  }
  readonly stockValuationReferences: {
    readonly listedSaleValue: MonetaryCoverageAggregate | null
    readonly confirmedLiquidationEstimate: Bi04PositionMetric<AggregateMoneyCents>
    readonly neverMixedWithPrimaryStockBasis: true
  }
  readonly knownGrossAssetsSubtotalCents: AggregateMoneyCents | null
  readonly knownLiabilitiesSubtotalCents: AggregateMoneyCents | null
  readonly netBusinessPosition: Bi04PositionMetric<AggregateMoneyCents>
  readonly d23ApprovalPending: true
  readonly coverageGaps: readonly Bi04BusinessPositionGap[]
  readonly pendingDecisions: readonly Bi04PendingDecisionNote[]
  readonly historicalSnapshots: Bi04ConditionalMig04Snapshots
}

// =============================================================================
// Relatório principal do Painel (BI-04) e serviço previsto
// =============================================================================

export interface Bi04DashboardReport {
  readonly contractVersion: typeof BI04_CONTRACT_VERSION
  readonly companyId: string
  readonly currencyCode: CurrencyCode
  readonly source: AnalyticsDataSource
  readonly temporalAxes: Bi04TemporalAxes
  readonly filters: Bi04NormalizedFilters
  readonly quickActions: readonly Bi04QuickAction[]
  readonly result: Bi04ResultSection
  readonly rankings: Bi04RankingsSection
  readonly finance: Bi04FinanceSection
  readonly stockAndAlerts: Bi04StockAndAlertsSection
  readonly reconciled: Bi04ReconciledSection
  readonly businessPosition: Bi04BusinessPositionSection
  readonly pendingDecisions: readonly Bi04PendingDecisionNote[]
}

export interface Bi04DashboardService {
  queryDashboard(
    companyId: string,
    query: Bi04DashboardQuery,
    signal?: AbortSignal,
  ): Promise<AnalyticsResult<Bi04DashboardReport>>
}

// =============================================================================
// Contrato de exportação (a partir do mesmo resultado filtrado, texto seguro)
// =============================================================================

export type Bi04ExportSectionId =
  | 'summary'
  | 'competence_series'
  | 'cash_series'
  | 'ranking_bi02'
  | 'ranking_bi03'
  | 'finance_commitments'
  | 'stock_and_alerts'
  | 'reconciled_status'
  | 'business_position'

/**
 * Distinção explícita de estados na exportação (BI-04 / RF-11 §3.11.4 / CA-42):
 * zero confirmado nunca se confunde com indisponível nem com subtotal parcial.
 */
export type Bi04ExportValueState =
  | 'available'
  | 'confirmed_zero'
  | 'partial'
  | 'unavailable'
  | 'below_minimum_sample'
  | 'unranked'

export type Bi04ExportValueKind = 'money_cents' | 'percent' | 'days' | 'count' | 'text' | 'date'

export interface Bi04ExportRow {
  readonly section: Bi04ExportSectionId
  readonly metricKey: string
  readonly label: string
  readonly dimensionKey: string
  readonly source: AnalyticsDataSource
  readonly temporalScope: string
  readonly valueState: Bi04ExportValueState
  readonly valueKind: Bi04ExportValueKind
  /** Valor canônico exato (centavos inteiros em texto para dinheiro; `null` se indisponível/unranked). */
  readonly rawValue: string | null
  /** Representação legível coerente com `valueState`. */
  readonly formattedValue: string
  readonly coverageStatus: string
  readonly reasonCode: string | null
  readonly reasonLabel: string | null
  readonly sampleEligible: number | null
  readonly sampleExcluded: number | null
  readonly rank: number | null
  readonly isTied: boolean | null
  readonly originRef: string | null
}

export interface Bi04ExportMetadata {
  readonly schemaVersion: typeof BI04_EXPORT_SCHEMA_VERSION
  readonly contractVersion: typeof BI04_CONTRACT_VERSION
  readonly exportedAt: string
  readonly companyId: string
  readonly companyName: string | null
  readonly source: AnalyticsDataSource
  readonly sourceLabel: string
  readonly currencyCode: CurrencyCode
  readonly temporalAxes: Bi04TemporalAxes
  readonly filters: Bi04NormalizedFilters
  readonly rowCount: number
  readonly countsByValueState: Readonly<Record<Bi04ExportValueState, number>>
}

export interface Bi04ExportDocument {
  readonly metadata: Bi04ExportMetadata
  readonly rows: readonly Bi04ExportRow[]
}

export interface Bi04ExportOptions {
  readonly exportedAt?: string
  readonly companyName?: string | null
}

export interface Bi04CsvExportOptions {
  readonly delimiter?: ';' | ','
  readonly includeBom?: boolean
  readonly includeMetadataHeader?: boolean
}

export interface Bi04CsvExportResult {
  readonly mimeType: 'text/csv;charset=utf-8'
  readonly delimiter: ';' | ','
  readonly lineCount: number
  readonly rowCount: number
  readonly sanitizedFormulaCellsCount: number
  readonly content: string
}

// =============================================================================
// Erro de validação do domínio puro
// =============================================================================

export type Bi04ValidationErrorCode =
  | 'invalid_company_id'
  | 'cross_company_record'
  | 'invalid_date_window'
  | 'invalid_position_date'
  | 'invalid_focus_month'
  | 'invalid_min_sample'
  | 'inconsistent_reconciled_proof'

export class Bi04ValidationError extends RangeError {
  readonly code: Bi04ValidationErrorCode

  constructor(code: Bi04ValidationErrorCode, message: string) {
    super(message)
    this.name = 'Bi04ValidationError'
    this.code = code
  }
}
