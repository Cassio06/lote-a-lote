import type {
  AggregateMoneyCents,
  ItemCondition,
  LegacyDatePrecision,
  MoneyCents,
} from '../domain/contracts'
import type { SaleChannel } from '../domain/sales'
import type {
  AnalyticsResult,
  ConcreteAnalyticsDataSource,
  DeclaredPeriodCoverage,
  LegacyMonthlySaleRecord,
  MetricUnavailableReason,
  OperationalSaleAdjustmentRecord,
  OperationalSaleUnitRecord,
} from './types'

/**
 * Contrato tipado de rankings de vendas, rentabilidade e giro da BI-02
 * (RF-11 §3.11.2, CA-38/39/40/44/45), construído sobre a linha integrada da BI-01.
 *
 * Princípios deste primeiro checkpoint:
 * - Somente tipos e funções puras; sem consultas Supabase, migrations, App ou navegação.
 * - Dinheiro em centavos exatos: `MoneyCents` por registro e `AggregateMoneyCents` (`bigint`)
 *   para somas, exatamente como na BI-01. Percentuais saem de agregados, nunca de média
 *   simples de percentuais.
 * - Cada bloco de métrica carrega `evidence` (proveniência, recorte e elegibilidade), de modo
 *   que a interface nunca reconstitui valores financeiros nem esconde exclusões.
 * - Receita (competência), caixa recebido, lucro, prejuízo, custo zero confirmado, custo
 *   indisponível e cobertura parcial são estados distintos e nunca se convertem entre si.
 * - Variantes de hardware e campos originais são preservados; só um alias oficial confirmado
 *   une descrições, e o legado sem alias fica no grupo explícito de classificação pendente.
 */

export const BI02_CONTRACT_VERSION = 'bi-02-contract.v1' as const

/** Amostra mínima padrão (unidades elegíveis) para médias e percentuais. */
export const BI02_DEFAULT_MIN_SAMPLE = 3

/** Chave do grupo explícito de classificação pendente (legado sem alias confirmado). */
export const BI02_PENDING_CLASSIFICATION_GROUP_KEY = 'pending_classification' as const

/** Unidade de contagem do volume: uma unidade física por ciclo efetivamente vendido. */
export type Bi02CountingUnit = 'physical_unit_cycle'

// =============================================================================
// Consulta, recorte e filtros
// =============================================================================

export type Bi02GroupBy = 'category' | 'brand' | 'model' | 'condition'

export const BI02_GROUP_BY_LABELS: Record<Bi02GroupBy, string> = {
  category: 'Categoria',
  brand: 'Marca',
  model: 'Modelo (alias oficial ou entrada original)',
  condition: 'Condição',
}

export type Bi02RankingMetric =
  | 'volume'
  | 'turnover'
  | 'sell_through'
  | 'total_profit'
  | 'average_profit_per_unit'
  | 'margin'
  | 'roi'

export const BI02_RANKING_METRIC_LABELS: Record<Bi02RankingMetric, string> = {
  volume: 'Mais vendidos (unidades líquidas)',
  turnover: 'Giro mais rápido (mediana de dias)',
  sell_through: 'Maior percentual de venda (sell-through)',
  total_profit: 'Maior lucro total',
  average_profit_per_unit: 'Maior lucro médio por unidade',
  margin: 'Maior margem ponderada',
  roi: 'Melhor ROI ponderado',
}

export interface Bi02Filters {
  readonly category?: string | null
  readonly brand?: string | null
  readonly condition?: ItemCondition | 'all'
  readonly salesChannel?: SaleChannel | 'all'
}

export interface Bi02RankingQuery {
  /** `'reconciled'` permanece indisponível até a MIG-03 (como na BI-01). */
  readonly source: ConcreteAnalyticsDataSource | 'reconciled'
  /** Dia inicial inclusivo (`YYYY-MM-DD`, fuso da empresa). */
  readonly startDate: string
  /** Dia final inclusivo (`YYYY-MM-DD`, fuso da empresa). */
  readonly endDate: string
  readonly groupBy: Bi02GroupBy
  readonly filters?: Bi02Filters
  /** Amostra mínima de unidades elegíveis para médias e percentuais. Padrão: 3. */
  readonly minSample?: number
}

export interface Bi02ScopeSnapshot {
  readonly source: ConcreteAnalyticsDataSource
  readonly startDate: string
  readonly endDate: string
  readonly timezone: string
  readonly groupBy: Bi02GroupBy
  readonly filters: {
    readonly category: string | null
    readonly brand: string | null
    readonly condition: ItemCondition | 'all'
    readonly salesChannel: SaleChannel | 'all'
  }
  readonly minSample: number
  readonly countingUnit: Bi02CountingUnit
  /** `groupKey` ao descrever um grupo; `null` no escopo da consulta inteira. */
  readonly groupKey: string | null
}

// =============================================================================
// Proveniência, elegibilidade e exclusões
// =============================================================================

export interface Bi02Provenance {
  readonly contractVersion: typeof BI02_CONTRACT_VERSION
  readonly sources: readonly ConcreteAnalyticsDataSource[]
  /** Identificadores de registros de origem, ordenados e sem repetição. */
  readonly recordRefs: readonly string[]
}

export interface Bi02Exclusion<R extends string = string> {
  readonly reason: R
  readonly count: number
  readonly refs: readonly string[]
}

export interface Bi02Eligibility<R extends string = string> {
  readonly considered: number
  readonly eligible: number
  readonly excluded: number
  readonly exclusions: readonly Bi02Exclusion<R>[]
}

export interface Bi02Evidence<R extends string = string> {
  readonly provenance: Bi02Provenance
  readonly scope: Bi02ScopeSnapshot
  readonly eligibility: Bi02Eligibility<R>
}

// =============================================================================
// Métricas com disponibilidade explícita e amostra mínima
// =============================================================================

export type Bi02UnavailableReason =
  | MetricUnavailableReason
  | 'no_net_units'
  | 'no_eligible_turnover_observations'
  | 'legacy_without_exact_dates'
  | 'legacy_cohort_unknown'
  | 'missing_cohort_start_evidence'
  | 'missing_cohort_entry_evidence'
  | 'missing_cohort_state_evidence'
  | 'unresolved_cohort_cycle_state'
  | 'empty_cohort'
  | 'sales_channel_filter_not_applicable_to_cohort'
  | 'below_minimum_sample'

export const BI02_UNAVAILABLE_REASON_LABELS: Record<Bi02UnavailableReason, string> = {
  no_data: 'Sem dados no recorte (lacuna não convertida em zero)',
  no_sales_in_period: 'Sem vendas no recorte',
  cost_unknown: 'Custo não apurado / pendente',
  incomplete_cost_coverage: 'Cobertura de custo incompleta (resultado parcial)',
  missing_period_coverage_evidence: 'Sem evidência explícita de cobertura do período',
  partial_period_coverage: 'Período parcial',
  zero_confirmed_cost_denominator: 'Custo zero confirmado (ROI indisponível por denominador zero)',
  non_positive_cost_denominator: 'Custo não positivo (ROI indisponível)',
  non_positive_revenue_denominator: 'Receita líquida não positiva (margem indisponível)',
  month_not_closed: 'Mês ainda sem fechamento explícito',
  no_comparable_closed_months: 'Sem meses fechados comparáveis',
  reconciled_pending_mig03: 'Visão conciliada indisponível até a MIG-03',
  daily_granularity_unavailable: 'Exige datas exatas; registro apenas mensal',
  pending_d19_policy: 'Política pendente de aprovação em D-19',
  no_net_units: 'Nenhuma unidade líquida vendida no recorte (todas devolvidas ou nenhuma venda)',
  no_eligible_turnover_observations:
    'Nenhuma observação elegível de giro (todas excluídas por data ausente, mensal ou inconsistente)',
  legacy_without_exact_dates:
    'Legado mensal não tem datas exatas de entrada e venda; fora do giro',
  legacy_cohort_unknown: 'Legado mensal não prova a coorte de estoque; fora do sell-through',
  missing_cohort_start_evidence: 'Sem evidência do estoque apto no início do recorte',
  missing_cohort_entry_evidence: 'Sem evidência das entradas aptas durante o recorte',
  missing_cohort_state_evidence: 'Sem evidência dos estados das unidades da coorte',
  unresolved_cohort_cycle_state: 'Ciclos da coorte com estado indeterminado',
  empty_cohort: 'Coorte vazia (denominador zero)',
  sales_channel_filter_not_applicable_to_cohort:
    'O filtro por canal de venda não se aplica à coorte de estoque',
  below_minimum_sample: 'Amostra abaixo do mínimo configurado',
}

export interface Bi02SampleInfo {
  /** Observações elegíveis efetivamente usadas no cálculo. */
  readonly eligible: number
  /** Observações descartadas do cálculo (com motivo no bloco de evidência). */
  readonly excluded: number
  readonly minimum: number
  readonly meetsMinimum: boolean
}

/**
 * Métrica sujeita ao filtro de amostra mínima (médias e percentuais).
 * `below_minimum_sample` oculta o valor, mas mantém a amostra visível; o volume e o lucro
 * total nunca usam este tipo.
 */
export type Bi02SampledMetric<T> =
  | { readonly status: 'available'; readonly value: T; readonly sample: Bi02SampleInfo }
  | {
      readonly status: 'partial'
      readonly knownValue: T
      readonly knownRecordCount: number
      readonly unavailableRecordCount: number
      readonly reason: Bi02UnavailableReason
      readonly sample: Bi02SampleInfo
    }
  | {
      readonly status: 'below_minimum_sample'
      readonly value: null
      readonly reason: 'below_minimum_sample'
      readonly sample: Bi02SampleInfo
    }
  | {
      readonly status: 'unavailable'
      readonly value: null
      readonly reason: Bi02UnavailableReason
      readonly sample: Bi02SampleInfo
    }

/** Métrica sem filtro de amostra (volume, lucro total, receita, caixa). */
export type Bi02Metric<T> =
  | { readonly status: 'available'; readonly value: T }
  | {
      readonly status: 'partial'
      readonly knownValue: T
      readonly knownRecordCount: number
      readonly unavailableRecordCount: number
      readonly reason: Bi02UnavailableReason
    }
  | {
      readonly status: 'unavailable'
      readonly value: null
      readonly reason: Bi02UnavailableReason
    }

// =============================================================================
// Evidência de cobertura do recorte (RF-11 §3.11.4 · CA-42)
// =============================================================================

/**
 * Evidência explícita de que o conjunto de fatos entregue cobre o recorte inteiro (por exemplo,
 * derivada dos fechamentos mensais da BI-01). Sem ela, nenhum total sai como completo.
 */
export interface Bi02CoverageEvidence {
  readonly declared: DeclaredPeriodCoverage
  readonly note?: string | null
  /** Fonte a que a evidência se refere (aditivo; ausente nos fatos sintéticos antigos). */
  readonly source?: ConcreteAnalyticsDataSource
  /** Cobertura por intervalo, uma linha por competência tocada pelo recorte (aditivo). */
  readonly intervals?: readonly Bi02CoverageInterval[]
}

/**
 * Por que um intervalo tem a cobertura que tem. Fechamento é a autoridade (BI-01); os demais
 * valores só rebaixam, nunca promovem.
 */
export type Bi02CoverageIntervalBasis =
  | 'closing_valid'
  | 'closing_invalidated_by_retroactive_change'
  | 'no_closing'
  | 'legacy_month_only_without_daily_granularity'
  | 'result_truncated'
  | 'changed_during_read'

export interface Bi02CoverageInterval {
  readonly source: ConcreteAnalyticsDataSource
  /** Competência tocada (`YYYY-MM`). */
  readonly competenceKey: string
  /** Parte da competência dentro do recorte (dias inclusivos, fuso da empresa). */
  readonly startDate: string
  readonly endDate: string
  readonly declared: DeclaredPeriodCoverage
  readonly basis: Bi02CoverageIntervalBasis
  readonly closingId: string | null
  readonly closingSequence: number | null
}

export interface Bi02CoverageSummary {
  /** `not_provided` quando o backend não enviou a evidência (tratado como ausente). */
  readonly declared: DeclaredPeriodCoverage | 'not_provided'
  /** Somente `true` com cobertura `complete` declarada. */
  readonly verified: boolean
  /** Motivo aplicado às métricas quando a cobertura não está verificada. */
  readonly reason: 'missing_period_coverage_evidence' | 'partial_period_coverage' | null
  readonly source?: ConcreteAnalyticsDataSource
  readonly intervals?: readonly Bi02CoverageInterval[]
  readonly note?: string | null
}

// =============================================================================
// Taxonomia e variantes de hardware
// =============================================================================

/**
 * Alias oficial confirmado (nunca inferido por semelhança textual). Só ele une descrições
 * diferentes sob a mesma chave de modelo; categoria e marca do alias servem ao legado.
 */
export interface Bi02ConfirmedAlias {
  readonly aliasId: string
  readonly canonicalModelKey: string
  readonly category: string | null
  readonly brand: string | null
}

export interface Bi02TaxonomyFacts {
  readonly category: string
  readonly brand: string | null
  readonly model: string | null
  readonly condition: ItemCondition
  /** Variantes explícitas: nunca agrupadas por semelhança textual. */
  readonly capacity: string | null
  readonly vram: string | null
  readonly revision: string | null
  /** Descrição original, preservada sem normalização. */
  readonly originalTitle: string
  readonly alias: Bi02ConfirmedAlias | null
  /** Demais campos originais do cadastro, preservados para auditoria e detalhe. */
  readonly originalFields?: Readonly<Record<string, string | null>>
}

export type Bi02GroupClassification =
  | 'explicit'
  | 'unspecified_dimension'
  | 'pending_classification'

export interface Bi02OriginalDescription {
  readonly text: string
  readonly source: ConcreteAnalyticsDataSource
  readonly count: number
}

// =============================================================================
// Fatos de entrada fornecidos pelo backend (fonte, recorte e evidências)
// =============================================================================

export type Bi02EntryBasis = 'cycle_entry' | 'item_first_entry' | 'unknown'

/** Entrada conhecida do ciclo; o giro só usa data exata e específica do ciclo. */
export interface Bi02CycleEntryEvidence {
  readonly date: string | null
  readonly precision: LegacyDatePrecision
  readonly basis: Bi02EntryBasis
}

/** Venda efetiva de uma unidade/ciclo, reaproveitando o registro da BI-01 sem recálculo. */
export interface Bi02OperationalSaleFact {
  readonly companyId: string
  readonly unit: OperationalSaleUnitRecord
  readonly taxonomy: Bi02TaxonomyFacts
  readonly entry: Bi02CycleEntryEvidence
  /** Caixa recebido atribuído à linha (nulo quando a atribuição não é comprovada). */
  readonly cashReceivedCents?: MoneyCents | null
}

export type Bi02NonSaleMovementKind =
  | 'reservation'
  | 'proposal'
  | 'exchange_out'
  | 'cancellation'
  | 'discard'

export const BI02_NON_SALE_MOVEMENT_LABELS: Record<Bi02NonSaleMovementKind, string> = {
  reservation: 'Reserva (não é venda)',
  proposal: 'Proposta (não é venda)',
  exchange_out: 'Saída em troca (não é venda comercial)',
  cancellation: 'Cancelamento (não é venda)',
  discard: 'Descarte (não é venda)',
}

/** Movimento que nunca vira unidade vendida, mas precisa aparecer como exclusão. */
export interface Bi02NonSaleMovementFact {
  readonly companyId: string
  readonly eventId: string
  readonly kind: Bi02NonSaleMovementKind
  readonly itemId: string
  readonly itemCycleNumber: number
  readonly date: string
  readonly taxonomy: Bi02TaxonomyFacts
}

export type Bi02CohortEventKind = 'apt_at_start' | 'became_apt'

export type Bi02CohortAptState = 'available' | 'reserved'

/**
 * Evento de elegibilidade de coorte. `apt_at_start`: unidade disponível ou reservada no
 * começo do recorte. `became_apt`: entrada, avaliação ou manutenção concluída durante o
 * recorte. A chave de deduplicação é empresa, unidade e ciclo.
 */
export interface Bi02CohortEvent {
  readonly companyId: string
  readonly eventId: string
  readonly kind: Bi02CohortEventKind
  readonly itemId: string
  readonly itemCycleNumber: number
  readonly date: string
  readonly stateAtEvent: Bi02CohortAptState
  readonly taxonomy: Bi02TaxonomyFacts
}

/** Ciclo cujo estado no início ou durante o recorte não pôde ser determinado. */
export interface Bi02UnresolvedCohortCycle {
  readonly companyId: string
  readonly itemId: string
  readonly itemCycleNumber: number
  readonly taxonomy: Bi02TaxonomyFacts
  readonly note: string
}

export type Bi02EvidenceLevel = 'proven' | 'missing'

export interface Bi02CohortEvidence {
  readonly start: Bi02EvidenceLevel
  readonly entries: Bi02EvidenceLevel
  readonly states: Bi02EvidenceLevel
  readonly events: readonly Bi02CohortEvent[]
  readonly unresolvedCycles?: readonly Bi02UnresolvedCohortCycle[]
}

export interface Bi02OperationalDataset {
  readonly companyId: string
  readonly timezone: string
  /** Todas as vendas candidatas; as de fora do recorte servem apenas à contagem de devoluções. */
  readonly saleFacts: readonly Bi02OperationalSaleFact[]
  /** Ajustes NEG-04 reaproveitados da BI-01 (devolução física, desconto, cancelamento). */
  readonly adjustments?: readonly OperationalSaleAdjustmentRecord[]
  readonly movements?: readonly Bi02NonSaleMovementFact[]
  readonly cohort?: Bi02CohortEvidence
  /** Evidência de cobertura do recorte; ausente equivale a cobertura não verificada. */
  readonly coverage?: Bi02CoverageEvidence
}

export interface Bi02LegacySaleFact {
  readonly record: LegacyMonthlySaleRecord
  /** Alias oficial confirmado; `null` mantém a linha no grupo de classificação pendente. */
  readonly alias: Bi02ConfirmedAlias | null
}

export interface Bi02LegacyDataset {
  readonly companyId: string
  readonly timezone: string
  readonly sales: readonly Bi02LegacySaleFact[]
  /** Evidência de cobertura do recorte; ausente equivale a cobertura não verificada. */
  readonly coverage?: Bi02CoverageEvidence
}

// =============================================================================
// Resultados por grupo
// =============================================================================

export type Bi02VolumeExclusionReason =
  | Bi02NonSaleMovementKind
  | 'duplicate_cycle_identity'
  | 'legacy_month_not_fully_inside_window'
  | 'legacy_competence_unknown'

export interface Bi02VolumeMetrics {
  readonly countingUnit: Bi02CountingUnit
  /** Unidades por ciclo efetivamente vendidas no recorte, antes de devoluções. */
  readonly grossUnits: number
  /** Unidades cuja venda foi desfeita por devolução física efetiva até o fim do recorte. */
  readonly returnedUnits: number
  /** `grossUnits - returnedUnits`. */
  readonly netUnits: number
  /** Parte do volume líquido vinda de revenda de ciclo posterior (identidade própria). */
  readonly resaleNetUnits: number
  /** Negociações distintas: nunca confundir quantidade com número de negociações. */
  readonly distinctSales: number
  readonly bySource: {
    readonly operationalUnits: number
    readonly legacyUnits: number
  }
  /**
   * Vendas anteriores ao recorte com devolução física efetiva dentro dele. Não alteram o volume
   * da coorte de vendas do recorte, mas o impacto financeiro entra no lucro total por competência
   * (`profitability.priorSaleAdjustments`).
   */
  readonly returnsOfPriorWindowSales: number
  readonly evidence: Bi02Evidence<Bi02VolumeExclusionReason>
}

export type Bi02TurnoverExclusionReason =
  | 'missing_entry_date'
  | 'entry_date_not_exact'
  | 'cycle_entry_not_proven'
  | 'entry_after_sale'
  | 'physical_return_reversed'
  | 'legacy_without_exact_dates'

export interface Bi02TurnoverMetrics {
  /** Definição: dias corridos entre a entrada conhecida do ciclo e a venda efetiva. */
  readonly definition: 'entry_to_effective_sale_days'
  /** Dias observados (ordenados), a mesma amostra para média e mediana. */
  readonly observedDays: readonly number[]
  readonly meanDays: Bi02SampledMetric<number>
  readonly medianDays: Bi02SampledMetric<number>
  readonly evidence: Bi02Evidence<Bi02TurnoverExclusionReason>
}

export interface Bi02CostBasisCounts {
  readonly knownPositive: number
  readonly confirmedZero: number
  readonly unknown: number
}

export interface Bi02NegativeProfitSummary {
  readonly unitCount: number
  /** Soma dos lucros negativos válidos (valor não positivo, preservado). */
  readonly sumCents: AggregateMoneyCents
}

export type Bi02ProfitabilityExclusionReason =
  | 'cost_unknown'
  | 'revenue_unknown'
  | 'adjustment_cost_unknown'
  | 'physical_return_reversed'

export interface Bi02AverageProfit {
  /** Média arredondada ao centavo (meio afasta de zero); a base exata acompanha o valor. */
  readonly roundedCents: AggregateMoneyCents
  readonly basis: { readonly totalProfitCents: AggregateMoneyCents; readonly units: number }
}

/**
 * Ajustes NEG-04 efetivos dentro do recorte sobre vendas anteriores ao recorte, atribuídos ao
 * grupo da venda original quando a linha da venda é comprovada. Entram no lucro total por
 * competência e nunca no volume, no giro, nas médias, na margem ou no ROI da coorte de vendas.
 */
export interface Bi02PriorSaleAdjustments {
  readonly definition: 'adjustments_effective_in_window_on_sales_before_window'
  readonly lineCount: number
  readonly revenueAdjustmentCents: AggregateMoneyCents
  readonly profitImpactCents: Bi02Metric<AggregateMoneyCents>
  /** Referências `ajuste:linha`, ordenadas. */
  readonly refs: readonly string[]
}

export const BI02_PROFIT_BASES = {
  salesCohort: 'sales_effective_in_window_net_of_adjustments_effective_in_window',
  competence: 'salesCohort_plus_adjustments_effective_in_window_on_prior_sales',
} as const

export interface Bi02ProfitabilityMetrics {
  /** Bases distintas: coorte de vendas (médias, margem, ROI) e competência (lucro total). */
  readonly bases: typeof BI02_PROFIT_BASES
  /** Unidades líquidas (não devolvidas) que compõem a base de médias e razões. */
  readonly netUnits: number
  readonly costBasisCounts: Bi02CostBasisCounts
  /** Receita líquida reconhecida por competência (nunca confundida com caixa). */
  readonly recognizedRevenueCents: Bi02Metric<AggregateMoneyCents>
  /** Caixa recebido atribuído, separado da receita e do lucro. */
  readonly cashReceivedCents: Bi02Metric<AggregateMoneyCents>
  /** Custo pertinente das unidades líquidas com custo conhecido. */
  readonly knownCostCents: AggregateMoneyCents
  /**
   * Lucro por competência: coorte de vendas do recorte (líquida dos ajustes efetivos no recorte,
   * com o resíduo das devolvidas) mais os ajustes efetivos no recorte sobre vendas anteriores.
   */
  readonly totalProfitCents: Bi02Metric<AggregateMoneyCents>
  /** Parcela do lucro total vinda da coorte de vendas do recorte (inclui o resíduo das devolvidas). */
  readonly salesCohortProfitCents: Bi02Metric<AggregateMoneyCents>
  /** Parcela do lucro total vinda de ajustes sobre vendas anteriores ao recorte. */
  readonly priorSaleAdjustments: Bi02PriorSaleAdjustments
  /** Resíduo de lucro de unidades devolvidas (ex.: taxa retida), já contido no total. */
  readonly returnedResidualProfitCents: Bi02Metric<AggregateMoneyCents>
  readonly averageProfitPerUnit: Bi02SampledMetric<Bi02AverageProfit>
  readonly marginPercent: Bi02SampledMetric<number>
  readonly roiPercent: Bi02SampledMetric<number>
  readonly negativeProfit: Bi02NegativeProfitSummary
  readonly evidence: Bi02Evidence<Bi02ProfitabilityExclusionReason>
}

/** Motivos de exclusão no nível do evento de coorte (denominador). */
export type Bi02SellThroughExclusionReason =
  | 'duplicate_cohort_event'
  | 'cohort_event_outside_window'

/** Motivos pelos quais uma venda não entra no numerador (nível da venda). */
export type Bi02SellThroughNumeratorExclusionReason =
  | 'sale_not_in_proven_cohort'
  | 'physical_return_reversed'

export interface Bi02SellThroughMetrics {
  readonly aptAtStart: number
  readonly enteredDuringWindow: number
  /** Denominador: `aptAtStart + enteredDuringWindow`, sem duplicar o par unidade/ciclo. */
  readonly cohortSize: number
  /** Numerador: vendas efetivas da própria coorte, líquidas de devolução. */
  readonly soldFromCohort: number
  readonly returnedFromCohort: number
  /** Saídas da coorte por troca ou descarte (nunca contadas como venda). */
  readonly nonSaleExits: number
  readonly ratePercent: Bi02SampledMetric<number>
  /** Vendas do recorte que ficaram fora do numerador, com motivo e referências. */
  readonly numeratorExclusions: readonly Bi02Exclusion<Bi02SellThroughNumeratorExclusionReason>[]
  /** Elegibilidade no nível dos eventos de coorte (denominador). */
  readonly evidence: Bi02Evidence<Bi02SellThroughExclusionReason>
}

export interface Bi02GroupAnalytics {
  readonly coverage: Bi02CoverageSummary
  readonly groupKey: string
  readonly groupLabel: string
  readonly groupBy: Bi02GroupBy
  readonly classification: Bi02GroupClassification
  readonly sources: readonly ConcreteAnalyticsDataSource[]
  /** Descrições originais preservadas, ordenadas, com a fonte de cada uma. */
  readonly originalDescriptions: readonly Bi02OriginalDescription[]
  readonly volume: Bi02VolumeMetrics
  readonly turnover: Bi02TurnoverMetrics
  readonly profitability: Bi02ProfitabilityMetrics
  readonly sellThrough: Bi02SellThroughMetrics
}

// =============================================================================
// Rankings
// =============================================================================

export type Bi02UnrankedReason =
  | Bi02UnavailableReason
  | 'partial_result_not_comparable'

export interface Bi02RankedEntry {
  /** Posição de competição: empates dividem a posição e a seguinte salta (1, 1, 3). */
  readonly rank: number
  readonly groupKey: string
  readonly isTied: boolean
  readonly tiedGroupKeys: readonly string[]
  /** Valor exibido da métrica de ordenação (texto decimal para dinheiro; número para o resto). */
  readonly sortValue: string
}

export interface Bi02UnrankedEntry {
  readonly groupKey: string
  readonly reason: Bi02UnrankedReason
}

export interface Bi02Ranking {
  readonly metric: Bi02RankingMetric
  readonly coverage: Bi02CoverageSummary
  readonly direction: 'descending' | 'ascending'
  /** Cadeia determinística de desempate, da primeira à última. */
  readonly tiebreakers: readonly string[]
  readonly ranked: readonly Bi02RankedEntry[]
  readonly unranked: readonly Bi02UnrankedEntry[]
}

export interface Bi02SampleFilterEffect {
  readonly minimum: number
  readonly groupsEvaluated: number
  readonly groupsMeetingMinimum: number
  readonly groupsBelowMinimum: number
  readonly belowMinimumGroupKeys: readonly string[]
  /** O filtro nunca retira unidades do volume nem do lucro total. */
  readonly appliesTo: readonly ['averages', 'percentages']
}

export interface Bi02ScopeAccounting {
  readonly saleFactsConsidered: number
  readonly outsideWindow: number
  readonly filteredOut: number
  readonly inScope: number
  readonly legacyRecordsConsidered: number
}

/**
 * Ajustes efetivos dentro do recorte cuja linha de venda não pôde ser provada. Pertencem à
 * empresa, não a um grupo, e nunca são somados aos grupos nem contados duas vezes.
 */
export interface Bi02UnattributedAdjustments {
  readonly definition: 'adjustments_effective_in_window_without_provable_sale_line'
  readonly count: number
  readonly knownProfitImpactCents: AggregateMoneyCents
  readonly unknownImpactCount: number
  readonly refs: readonly string[]
}

export interface Bi02AdjustmentAccounting {
  /** Ajustes distintos recebidos (por identificador). */
  readonly adjustmentsReceived: number
  readonly effectiveInWindow: number
  readonly effectiveOutsideWindow: number
  /** Linhas efetivas no recorte aplicadas à coorte de vendas do recorte. */
  readonly linesOnWindowSales: number
  /** Linhas efetivas no recorte aplicadas ao grupo de vendas anteriores ao recorte. */
  readonly linesOnPriorSales: number
  /** Itens sem venda comprovada (ajuste sem linha ou linha desconhecida). */
  readonly unattributedItems: number
  readonly linesIgnoredFilteredOut: number
  readonly linesIgnoredOnExcludedSales: number
  readonly duplicateLinesIgnored: number
}

export interface Bi02ProfitCoverage {
  readonly status: 'fully_attributed' | 'partial_unattributed_adjustments'
  /** Parcela sem grupo, em centavos (conhecida) com contagem do que é desconhecido. */
  readonly unattributedProfitImpactCents: Bi02Metric<AggregateMoneyCents>
  /** Com filtros estreitos, ajustes sem linha não podem ser atribuídos a um recorte filtrado. */
  readonly narrowFilterActive: boolean
  readonly adjustments: Bi02AdjustmentAccounting
}

/** Uma coleção lida do banco por páginas; `truncated` impede que o resultado pareça completo. */
export interface Bi02RetrievalSection {
  readonly section: 'sale_facts' | 'adjustments' | 'movements' | 'cohort' | 'legacy_sales'
  readonly pages: number
  readonly rows: number
  readonly pageSize: number
  /** `true` quando o limite de páginas foi atingido com `has_more`: a coleção está incompleta. */
  readonly truncated: boolean
}

export interface Bi02RetrievalSummary {
  readonly pageSize: number
  readonly maxPagesPerSection: number
  readonly maxRowsPerSection: number
  readonly sections: readonly Bi02RetrievalSection[]
  readonly truncated: boolean
}

export interface Bi02RankingsReport {
  readonly available: true
  readonly coverage: Bi02CoverageSummary
  /** Como os fatos foram lidos (adaptador Supabase); ausente em fatos fornecidos diretamente. */
  readonly retrieval?: Bi02RetrievalSummary
  readonly contractVersion: typeof BI02_CONTRACT_VERSION
  readonly scope: Bi02ScopeSnapshot
  readonly groups: readonly Bi02GroupAnalytics[]
  readonly rankings: Readonly<Record<Bi02RankingMetric, Bi02Ranking>>
  readonly sampleFilterEffect: Bi02SampleFilterEffect
  readonly scopeAccounting: Bi02ScopeAccounting
  /** Ajustes que não puderam ser atribuídos a uma unidade (ficam fora dos grupos). */
  readonly unattributedAdjustments: Bi02UnattributedAdjustments
  readonly profitCoverage: Bi02ProfitCoverage
}

export interface Bi02ReconciledRankingsUnavailable {
  readonly available: false
  readonly contractVersion: typeof BI02_CONTRACT_VERSION
  readonly source: 'reconciled'
  readonly status: 'unavailable_pending_mig03'
  readonly reason: 'reconciled_pending_mig03'
  readonly groups: null
  readonly rankings: null
}

export type Bi02RankingsResponse = Bi02RankingsReport | Bi02ReconciledRankingsUnavailable

/** Serviço de leitura previsto para o adaptador Supabase e para a interface. */
export interface Bi02AnalyticsService {
  queryRankings(
    companyId: string,
    query: Bi02RankingQuery,
    signal?: AbortSignal,
  ): Promise<AnalyticsResult<Bi02RankingsResponse>>
}
