import type {
  AggregateMoneyCents,
  CurrencyCode,
  ItemCondition,
  ItemOperationalStatus,
  MoneyCents,
} from '../domain/contracts'
import type { AgeState, CostState } from '../inventory/types'

/**
 * Contrato tipado compilável da ALT-01 (Alertas internos de estoque parado e capital parado).
 *
 * Referências: RF-09, CA-13, CA-14, D-08 e reuso dos contratos EST-02 e NEG-04.
 * Trilha independente dos rankings da BI-02.
 *
 * Limites deste primeiro checkpoint:
 * - Tipos, constantes, funções puras, matriz de testes sintéticos e documento curto.
 * - Preserva App, migrations SQL e frontend; push externo e rotina em segundo plano
 *   permanecem fora deste checkpoint.
 */

export const ALT01_CONTRACT_VERSION = 'alt-01-contract.v1' as const

export const ALT01_DELIVERY_CAPABILITIES = {
  contractVersion: ALT01_CONTRACT_VERSION,
  triggerMode: 'app_open_and_on_demand',
  durableDeduplicationTuple: ['companyId', 'itemId', 'cycleNumber', 'band'] as const,
  backgroundSchedulerStatus: 'out_of_checkpoint',
  externalPushNotificationsStatus: 'out_of_checkpoint_p1_d15',
  bi02RankingsCoupling: 'independent_track',
} as const

/** Limites padrão v1 (RF-09 / D-08): saudável 0–15, atenção 16–30, parado 31–45, crítico >= 46. */
export const DEFAULT_AGING_THRESHOLDS: AgingThresholds = {
  attentionMinDays: 16,
  stalledMinDays: 31,
  criticalMinDays: 46,
} as const

export const MAX_ALERT_SNOOZE_DAYS = 365
export const ALERT_RESOLUTION_NOTE_MAX_LENGTH = 240
export const ALERT_PAGE_SIZE = 25
export const MAX_ALERT_PAGE_SIZE = 100

/** Faixas de envelhecimento de estoque (RF-09 / D-08). */
export type AgingBand = 'healthy' | 'attention' | 'stalled' | 'critical'

/** Faixas que podem gerar aviso interno acionável (saudável nunca gera alerta). */
export type AlertableAgingBand = Exclude<AgingBand, 'healthy'>

export const AGING_BAND_ORDER: readonly AgingBand[] = [
  'healthy',
  'attention',
  'stalled',
  'critical',
] as const

export const ALERTABLE_AGING_BANDS: readonly AlertableAgingBand[] = [
  'attention',
  'stalled',
  'critical',
] as const

export const AGING_BAND_LABELS: Record<AgingBand, string> = {
  healthy: 'Saudável',
  attention: 'Atenção',
  stalled: 'Parado',
  critical: 'Crítico',
}

/**
 * Estado de disponibilidade da idade do ciclo, reaproveitando `AgeState` da EST-02
 * e acrescentando `'invalid_entry_date'` para entradas com formato ou calendário inválido.
 */
export type StockAgingAgeState = AgeState | 'invalid_entry_date'

export const STOCK_AGING_AGE_UNAVAILABLE_REASONS: Record<
  Exclude<StockAgingAgeState, 'known'>,
  string
> = {
  no_entry_date: 'sem data de entrada',
  invalid_entry_date: 'data de entrada inválida',
  future_entry_date: 'data de entrada no futuro',
  exit_not_recorded: 'saída sem data registrada',
  invalid_exit_date: 'saída inválida ou anterior à entrada',
  future_exit_date: 'data de saída no futuro',
}

/** Limites crescentes em dias inteiros positivos (`1 <= attention < stalled < critical`). */
export interface AgingThresholds {
  readonly attentionMinDays: number
  readonly stalledMinDays: number
  readonly criticalMinDays: number
}

/**
 * Política de envelhecimento e alertas configurável por categoria (RF-09 / D-08).
 * Por padrão, unidades reservadas e em manutenção suspendem novos avisos acionáveis,
 * mas uma política de categoria pode habilitar esses estados explicitamente.
 */
export interface CategoryAgingPolicy {
  readonly category: string
  readonly thresholds: AgingThresholds
  readonly alertOnReserved: boolean
  readonly alertOnInMaintenance: boolean
}

export interface CategoryAgingPolicyRecord extends CategoryAgingPolicy {
  readonly id: string
  readonly companyId: string
  /** Versão otimista da política; obrigatória para atualizar ou remover. */
  readonly version: number
  readonly updatedAt: string
  readonly updatedByUserId: string | null
}

export interface ResolvedCategoryAgingPolicy {
  readonly categoryNormalized: string
  readonly matchedCategory: string | null
  readonly policySource: 'category' | 'default'
  readonly thresholds: AgingThresholds
  readonly alertOnReserved: boolean
  readonly alertOnInMaintenance: boolean
}

export const DEFAULT_STATUS_ALERT_POLICY = {
  alertOnReserved: false,
  alertOnInMaintenance: false,
} as const

/** Chave durável de deduplicação no futuro backend: `(company_id, item_id, cycle_number, band)`. */
export interface StockAlertDeduplicationKey {
  readonly companyId: string
  readonly itemId: string
  readonly cycleNumber: number
  readonly band: AlertableAgingBand
}

export type StockAlertStatus = 'unread' | 'read' | 'snoozed' | 'resolved'

export const STOCK_ALERT_STATUS_LABELS: Record<StockAlertStatus, string> = {
  unread: 'Não lido',
  read: 'Lido',
  snoozed: 'Adiado',
  resolved: 'Resolvido',
}

export type StockAlertResolutionReason =
  | 'sold'
  | 'traded_out'
  | 'discarded'
  | 'own_use'
  | 'manual'
  | 'superseded_by_higher_band'
  | 'superseded_by_new_cycle'
  | 'superseded_by_policy_change'
  | 'reclassified_healthy'

export const STOCK_ALERT_RESOLUTION_REASON_LABELS: Record<StockAlertResolutionReason, string> = {
  sold: 'Resolvido por venda',
  traded_out: 'Resolvido por saída em troca',
  discarded: 'Resolvido por descarte',
  own_use: 'Resolvido por retirada para uso próprio',
  manual: 'Resolvido manualmente',
  superseded_by_higher_band: 'Substituído por faixa mais grave no mesmo ciclo',
  superseded_by_new_cycle: 'Encerrado pela abertura de novo ciclo',
  superseded_by_policy_change: 'Substituído por faixa atual após mudança de política',
  reclassified_healthy: 'Reclassificado como saudável após ajuste de política',
}

export type StockAlertPolicySnapshot = {
  readonly policySource: 'category' | 'default'
  readonly matchedCategory: string | null
  readonly thresholds: AgingThresholds
  readonly alertOnReserved: boolean
  readonly alertOnInMaintenance: boolean
}

/** Registro persistido de alerta interno de estoque parado com histórico preservado. */
export interface StockAlertRecord {
  readonly id: string
  readonly companyId: string
  readonly itemId: string
  readonly itemSku: string
  readonly itemTitle: string
  readonly itemCategory: string
  readonly cycleNumber: number
  readonly band: AlertableAgingBand
  readonly deduplicationKey: string
  readonly status: StockAlertStatus
  readonly triggeredAt: string
  readonly triggeredBusinessDate: string
  readonly triggeredAgeDays: number
  readonly skippedLowerBands: readonly AlertableAgingBand[]
  readonly policySnapshot: StockAlertPolicySnapshot
  readonly readAt: string | null
  readonly snoozedAt: string | null
  readonly snoozedUntilBusinessDate: string | null
  readonly snoozeCount: number
  readonly resolvedAt: string | null
  readonly resolvedBusinessDate: string | null
  readonly resolutionReason: StockAlertResolutionReason | null
  readonly resolutionNote: string | null
}

/**
 * Candidato unitário avaliado pela ALT-01, compatível com `InventoryListItem` (EST-02 / NEG-04).
 * Separa explicitamente custo total do ciclo (`totalCostCents` + `costState`) de preço anunciado
 * (`listedPriceCents`), sem misturar nem converter ausência em zero.
 */
export interface StockAgingAlertCandidate {
  readonly companyId: string
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  readonly operationalStatus: ItemOperationalStatus
  /** Ciclo vigente da unidade (NEG-04; padrão 1 quando não houve devolução). */
  readonly cycleNumber: number
  /** Data de entrada do ciclo vigente (`YYYY-MM-DD`). Nula ou inválida sinaliza idade indisponível. */
  readonly cycleEntryDate: string | null
  /** Data de saída do ciclo (venda, troca ou descarte), quando a unidade já saiu do estoque físico. */
  readonly cycleExitDate?: string | null
  readonly currencyCode: CurrencyCode
  /** Estado de custo reaproveitado de EST-02 (`declared` | `pending` | `unknown`). */
  readonly costState: CostState
  /**
   * Custo total conhecido do ciclo em centavos exatos (base do ciclo + custos diretos do ciclo).
   * Deve ser `null` sempre que `costState !== 'declared'`; zero explícito (`0`) com
   * `costState === 'declared'` representa custo zero declarado e nunca é confundido com ausência.
   */
  readonly totalCostCents: MoneyCents | null
  /**
   * Preço anunciado de referência em centavos exatos (separado do custo).
   * `null` indica preço ausente; `0` indica zero declarado.
   */
  readonly listedPriceCents: MoneyCents | null
}

/** Resultado da apuração pura da idade do ciclo no fuso da empresa. */
export interface CycleAgeEvaluation {
  readonly cycleNumber: number
  readonly entryDate: string | null
  readonly exitDate: string | null
  readonly referenceDate: string
  readonly ageState: StockAgingAgeState
  readonly ageDays: number | null
  readonly isAvailable: boolean
  readonly unavailableReason: string | null
}

/** Estado explícito de base de custo por unidade (CA-14). */
export type StockUnitCostBasisState = 'known_positive' | 'declared_zero' | 'unknown'

/** Estado explícito de preço anunciado por unidade (CA-14). */
export type StockUnitListedPriceState = 'declared_positive' | 'declared_zero' | 'missing'

export type AlertEligibilityState =
  | 'eligible'
  | 'suspended_reserved'
  | 'suspended_in_maintenance'
  | 'exited'

export type StockUnitAlertDisposition =
  | 'healthy'
  | 'age_unavailable'
  | 'suspended_by_status'
  | 'exited_resolved'
  | 'alert_created'
  | 'alert_active_deduplicated'
  | 'alert_snoozed_deduplicated'
  | 'alert_reopened_from_snooze'
  | 'alert_already_resolved_in_cycle'

export interface StockUnitEvaluation {
  readonly companyId: string
  readonly itemId: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly operationalStatus: ItemOperationalStatus
  readonly isPhysical: boolean
  readonly isExited: boolean
  readonly cycleNumber: number
  readonly age: CycleAgeEvaluation
  readonly policy: ResolvedCategoryAgingPolicy
  readonly band: AgingBand | null
  readonly eligibility: AlertEligibilityState
  readonly costBasisState: StockUnitCostBasisState
  readonly knownCostCents: MoneyCents | null
  readonly listedPriceState: StockUnitListedPriceState
  readonly knownListedPriceCents: MoneyCents | null
  readonly disposition: StockUnitAlertDisposition
  readonly activeAlertId: string | null
  readonly suspendedExistingAlertIds: readonly string[]
  readonly createdAlertId: string | null
  readonly resolvedAlertIds: readonly string[]
  readonly reopenedAlertIds: readonly string[]
}

export type MonetaryCoverageStatus = 'empty' | 'complete' | 'partial' | 'unavailable'

export const MONETARY_COVERAGE_STATUS_LABELS: Record<MonetaryCoverageStatus, string> = {
  empty: 'Sem itens no grupo',
  complete: 'Cobertura monetária completa',
  partial: 'Cobertura monetária parcial (há itens sem valor conhecido)',
  unavailable: 'Valor monetário indisponível (nenhum item do grupo possui valor conhecido)',
}

/**
 * Agregado monetário exato em `AggregateMoneyCents` (`bigint`) com cobertura explícita.
 * Quando há qualquer item sem valor conhecido, `completeTotalCents` permanece `null` e
 * `knownSubtotalCents` expõe apenas o subtotal exato dos itens conhecidos.
 */
export interface MonetaryCoverageAggregate {
  readonly itemCount: number
  readonly knownItemCount: number
  readonly unknownItemCount: number
  readonly declaredZeroItemCount: number
  readonly coverageStatus: MonetaryCoverageStatus
  /** Percentual de cobertura em basis points (0..10000), ou `null` quando `itemCount === 0`. */
  readonly coverageBasisPoints: number | null
  /** Total completo somente quando `coverageStatus === 'complete' | 'empty'`; `null` se parcial/indisponível. */
  readonly completeTotalCents: AggregateMoneyCents | null
  /** Subtotal exato dos itens com valor conhecido (`0n` se vazio, `null` se nenhum conhecido). */
  readonly knownSubtotalCents: AggregateMoneyCents | null
}

/** Resumo físico e monetário de um conjunto de unidades, separando custo e preço anunciado. */
export interface StockCapitalBucketSummary {
  readonly itemCount: number
  readonly costCapital: MonetaryCoverageAggregate
  readonly estimatedSaleValue: MonetaryCoverageAggregate
  readonly countsByStatus: Readonly<Record<ItemOperationalStatus, number>>
}

export interface AgingBandReportRow extends StockCapitalBucketSummary {
  readonly band: AgingBand
  readonly label: string
}

export interface CategoryAgingReportRow extends StockCapitalBucketSummary {
  readonly category: string
  readonly policy: ResolvedCategoryAgingPolicy
  readonly countsByBand: Readonly<Record<AgingBand, number>>
  readonly ageUnavailableCount: number
  readonly suspendedActionableCount: number
}

export interface StockAgingReport {
  readonly contractVersion: typeof ALT01_CONTRACT_VERSION
  readonly companyId: string
  readonly timezone: string
  readonly businessDate: string
  readonly evaluatedAt: string
  readonly allPhysical: StockCapitalBucketSummary
  readonly attentionOrOlder: StockCapitalBucketSummary
  readonly stalledOrCritical: StockCapitalBucketSummary
  readonly criticalOnly: StockCapitalBucketSummary
  readonly suspendedByStatus: StockCapitalBucketSummary
  readonly unavailableAge: StockCapitalBucketSummary & {
    readonly countsByReason: Readonly<Record<Exclude<StockAgingAgeState, 'known'>, number>>
  }
  readonly byBand: readonly AgingBandReportRow[]
  readonly byCategory: readonly CategoryAgingReportRow[]
}

export interface EvaluateStockAgingAlertsInput {
  readonly companyId: string
  readonly timezone?: string | null
  /** Instante de avaliação; `businessDate` é sempre resolvido no fuso da empresa. */
  readonly now: Date
  /** Sobrescrita opcional de `businessDate` já resolvida no fuso da empresa (deve ser `YYYY-MM-DD`). */
  readonly businessDateOverride?: string | null
  readonly candidates: readonly StockAgingAlertCandidate[]
  readonly existingAlerts: readonly StockAlertRecord[]
  readonly categoryPolicies?: readonly CategoryAgingPolicy[]
  readonly alertIdFactory?: (key: StockAlertDeduplicationKey) => string
}

export interface StockAlertEvaluationResult {
  readonly contractVersion: typeof ALT01_CONTRACT_VERSION
  readonly companyId: string
  readonly timezone: string
  readonly businessDate: string
  readonly evaluatedAt: string
  /** Estado final completo dos alertas (histórico preservado + novos + atualizações). */
  readonly alerts: readonly StockAlertRecord[]
  readonly createdAlerts: readonly StockAlertRecord[]
  readonly resolvedAlerts: readonly StockAlertRecord[]
  readonly reopenedAlerts: readonly StockAlertRecord[]
  /** Alertas atualmente acionáveis (exclui resolvidos, adiados vigentes e suspensos por status). */
  readonly actionableAlerts: readonly StockAlertRecord[]
  readonly unitEvaluations: readonly StockUnitEvaluation[]
  readonly report: StockAgingReport
}

/** Gatilhos aceitos pelo backend. Mudança de política reavalia internamente (`policy_change`). */
export type StockAlertActionTrigger = 'app_open' | 'manual_refresh'

export type StockAlertTransitionErrorCode =
  | 'alert_already_resolved'
  | 'invalid_snooze_date'
  | 'snooze_date_not_future'
  | 'snooze_window_exceeded'
  | 'invalid_resolution_note'
  | 'invalid_business_date'

export type StockAlertTransitionResult =
  | { readonly ok: true; readonly alert: StockAlertRecord; readonly changed: boolean }
  | { readonly ok: false; readonly code: StockAlertTransitionErrorCode; readonly message: string }

export type StockAlertServiceErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'validation'
  | 'not_found'
  | 'already_resolved'
  | 'version_conflict'
  | 'conflict'
  | 'network'
  | 'unknown'

export type StockAlertResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false
      readonly code: StockAlertServiceErrorCode
      readonly message: string
      readonly currentVersion?: number
    }

export interface EvaluateStockAlertsOnOpenInput {
  readonly companyId: string
  readonly trigger: StockAlertActionTrigger
}

export interface EvaluateStockAlertsOnOpenResult {
  readonly companyId: string
  readonly timezone: string
  readonly businessDate: string
  readonly evaluatedAt: string
  readonly trigger: StockAlertActionTrigger | 'policy_change'
  /** Quantas verificações a empresa já registrou (inclui esta). */
  readonly evaluationCount: number
  readonly createdCount: number
  readonly resolvedCount: number
  readonly reopenedCount: number
  /** Avisos abertos (não lidos ou lidos) que não estão suspensos por reserva ou manutenção. */
  readonly actionableCount: number
  readonly unreadCount: number
  /** Avisos abertos ocultos da fila por reserva ou manutenção (suspensão derivada). */
  readonly suspendedCount: number
}

/**
 * Motivo de suspensão derivado do estado atual da unidade e da política da categoria.
 * Nunca é persistido: ao voltar a disponível, o mesmo aviso reaparece na fila.
 */
export type StockAlertSuspensionReason = 'reserved' | 'in_maintenance'

export const STOCK_ALERT_SUSPENSION_REASON_LABELS: Record<StockAlertSuspensionReason, string> = {
  reserved: 'Suspenso: unidade reservada',
  in_maintenance: 'Suspenso: unidade em manutenção',
}

/** Aviso persistido acrescido do estado canônico atual da unidade. */
export interface StockAlertListItem extends StockAlertRecord {
  readonly version: number
  readonly itemOperationalStatus: ItemOperationalStatus
  /** Motivo de suspensão derivado; nulo quando o aviso está resolvido ou a unidade está elegível. */
  readonly suspensionReason: StockAlertSuspensionReason | null
  /** Aviso aberto (não lido ou lido) e não suspenso: é o que compõe a fila acionável. */
  readonly isActionable: boolean
}

export interface StockAlertListQuery {
  readonly status: 'actionable' | 'all' | 'suspended' | StockAlertStatus
  readonly band: 'all' | AlertableAgingBand
  readonly category?: string | null
  readonly page: number
  readonly limit?: number
}

/** Totais da empresa inteira, independentes dos filtros e da página. */
export interface StockAlertListCounts {
  readonly actionableCount: number
  readonly unreadCount: number
  readonly snoozedCount: number
  readonly suspendedCount: number
  readonly resolvedCount: number
  readonly totalCount: number
  readonly actionableByBand: Readonly<Record<AlertableAgingBand, number>>
}

export interface StockAlertListPage {
  readonly items: readonly StockAlertListItem[]
  /** Total do recorte filtrado (status, faixa e categoria), antes da paginação. */
  readonly total: number
  readonly counts: StockAlertListCounts
  readonly businessDate: string
  readonly timezone: string
  /** Página 1-based. */
  readonly page: number
  readonly limit: number
  readonly pageCount: number
}

export interface StockAgingReportQuery {
  readonly category?: string | null
}

export interface UpsertCategoryAgingPolicyInput {
  readonly companyId: string
  readonly category: string
  readonly thresholds: AgingThresholds
  readonly alertOnReserved: boolean
  readonly alertOnInMaintenance: boolean
  /** Ausente para criar; obrigatória para atualizar (conflito `version_conflict` quando divergente). */
  readonly expectedVersion?: number | null
}

export interface DeleteCategoryAgingPolicyInput {
  readonly companyId: string
  readonly category: string
  readonly expectedVersion: number
}

/** Política gravada e a reavaliação atômica da fila que a acompanha. */
export interface CategoryPolicyChangeResult {
  readonly policy: CategoryAgingPolicyRecord
  readonly evaluation: EvaluateStockAlertsOnOpenResult
}

export interface MarkStockAlertReadInput {
  readonly companyId: string
  readonly alertId: string
}

export interface SnoozeStockAlertInput {
  readonly companyId: string
  readonly alertId: string
  readonly snoozedUntilBusinessDate: string
}

export interface ResolveStockAlertInput {
  readonly companyId: string
  readonly alertId: string
  readonly note?: string | null
}

/**
 * Contrato de serviço planejado para o próximo incremento de backend e interface.
 * A verificação ocorre ao abrir o app (`evaluateOnAppOpen`) e sob demanda;
 * push externo e rotina de segundo plano permanecem fora do checkpoint.
 */
export interface StockAlertsService {
  evaluateOnAppOpen(
    input: EvaluateStockAlertsOnOpenInput,
  ): Promise<StockAlertResult<EvaluateStockAlertsOnOpenResult>>
  listAlerts(
    companyId: string,
    query: StockAlertListQuery,
  ): Promise<StockAlertResult<StockAlertListPage>>
  getAgingReport(
    companyId: string,
    query?: StockAgingReportQuery,
  ): Promise<StockAlertResult<StockAgingReport>>
  listCategoryPolicies(
    companyId: string,
  ): Promise<StockAlertResult<readonly CategoryAgingPolicyRecord[]>>
  upsertCategoryPolicy(
    input: UpsertCategoryAgingPolicyInput,
  ): Promise<StockAlertResult<CategoryPolicyChangeResult>>
  deleteCategoryPolicy(
    input: DeleteCategoryAgingPolicyInput,
  ): Promise<StockAlertResult<{ readonly deletedCategory: string; readonly evaluation: EvaluateStockAlertsOnOpenResult }>>
  markAlertRead(input: MarkStockAlertReadInput): Promise<StockAlertResult<StockAlertListItem>>
  snoozeAlert(input: SnoozeStockAlertInput): Promise<StockAlertResult<StockAlertListItem>>
  resolveAlert(input: ResolveStockAlertInput): Promise<StockAlertResult<StockAlertListItem>>
}

export type StockAlertValidationErrorCode =
  | 'invalid_company_id'
  | 'cross_company_record'
  | 'invalid_business_date'
  | 'invalid_cycle_number'
  | 'duplicate_candidate_item'
  | 'invalid_thresholds'
  | 'invalid_category_policy'
  | 'duplicate_category_policy'
  | 'invalid_money_value'
  | 'inconsistent_cost_state'
  | 'invalid_alert_record'

export class StockAlertValidationError extends RangeError {
  readonly code: StockAlertValidationErrorCode

  constructor(code: StockAlertValidationErrorCode, message: string) {
    super(message)
    this.name = 'StockAlertValidationError'
    this.code = code
  }
}
