import type { OpeningEffects } from '../../analytics/openingEffects'
/**
 * Modelo de apresentação da BI-01.
 *
 * Só traduz o contrato (`src/analytics`) para o que a tela exibe: rótulos, estados e a ordem das
 * linhas. Nenhum valor financeiro é somado, derivado ou preenchido aqui. Valor ausente continua
 * ausente, parcial continua parcial e a cobertura vem sempre do contrato.
 */
import type { AggregateMoneyCents, LegacyDatePrecision, MoneyCents } from '../../domain/contracts'
import { formatBrlCents } from '../../domain/acquisitions'
import {
  METRIC_UNAVAILABLE_REASON_LABELS,
  RESULT_AFTER_GENERAL_EXPENSES_UNAVAILABLE_REASON_LABELS,
  type AnalyticsDataSource,
  type CompetenceMonthKey,
  type ConcreteAnalyticsDataSource,
  type LegacyMonthlyAnalyticsReport,
  type LegacyMonthlyCompetencePoint,
  type MetricUnavailableReason,
  type MetricValue,
  type MonthlyCashPoint,
  type OperationalMonthlyAnalyticsReport,
  type OperationalResultAfterGeneralExpenses,
  type PeriodClosingBlockingReason,
  type PeriodClosingEvidenceSummary,
  type PeriodClosingHistoryValidationStatus,
  type PeriodClosingInvalidationReason,
  type PeriodClosingStatus,
  type PeriodCoverageStatus,
  type RecordEligibilityEvaluation,
  type ResultAfterGeneralExpensesUnavailableReason,
} from '../../analytics'

const MONTH_ABBREVIATIONS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'] as const
const MONTH_NAMES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const

function splitKey(key: string): { readonly year: number; readonly month: number } {
  const [year, month] = key.split('-')
  return { year: Number(year), month: Number(month) }
}

/** `2026-03` → `mar/2026`. */
export function monthLabel(key: CompetenceMonthKey): string {
  const { year, month } = splitKey(key)
  return `${MONTH_ABBREVIATIONS[month - 1] ?? '???'}/${year}`
}

/** `2026-03` → `março de 2026`. */
export function monthLabelLong(key: CompetenceMonthKey): string {
  const { year, month } = splitKey(key)
  return `${MONTH_NAMES[month - 1] ?? '???'} de ${year}`
}

export function describeWindow(startMonth: CompetenceMonthKey, endMonth: CompetenceMonthKey): string {
  return startMonth === endMonth ? monthLabel(startMonth) : `${monthLabel(startMonth)} a ${monthLabel(endMonth)}`
}

const PERCENT_FORMAT = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 2 })

export function formatPercent(value: number): string {
  return `${PERCENT_FORMAT.format(value)}%`
}

const COMPACT_BRL = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  notation: 'compact',
  maximumFractionDigits: 1,
})

/** Rótulo curto de eixo. Apenas exibição; os valores exatos continuam em centavos. */
export function formatBrlCompact(cents: AggregateMoneyCents): string {
  return COMPACT_BRL.format(Number(cents) / 100).replaceAll('\u00A0', ' ')
}

export const SHORT_REASON_LABELS: Record<MetricUnavailableReason, string> = {
  no_data: 'Sem dados',
  no_sales_in_period: 'Sem vendas',
  cost_unknown: 'Custo pendente',
  incomplete_cost_coverage: 'Custo incompleto',
  missing_period_coverage_evidence: 'Cobertura não verificada',
  partial_period_coverage: 'Período parcial',
  zero_confirmed_cost_denominator: 'Custo zero confirmado',
  non_positive_cost_denominator: 'Custo não positivo',
  non_positive_revenue_denominator: 'Receita não positiva',
  month_not_closed: 'Mês não fechado',
  no_comparable_closed_months: 'Sem meses comparáveis',
  reconciled_pending_mig03: 'Consulte o consolidado no Painel',
  daily_granularity_unavailable: 'Sem granularidade diária',
}

export const SHORT_RESULT_AFTER_EXPENSES_REASON_LABELS: Record<
  ResultAfterGeneralExpensesUnavailableReason,
  string
> = {
  ...SHORT_REASON_LABELS,
  general_expenses_coverage_unattested: 'Despesas não atestadas',
  closing_invalidated_by_retroactive_change: 'Fechamento invalidado',
  narrow_filter_excludes_company_general_expenses: 'Indisponível com filtro',
  legacy_expense_deduction_disabled_pending_mig03_d11_d18: 'Sem dedução no legado',
}

export function reasonLabel(reason: MetricUnavailableReason): string {
  return METRIC_UNAVAILABLE_REASON_LABELS[reason]
}

export function resultAfterExpensesReasonLabel(
  reason: ResultAfterGeneralExpensesUnavailableReason,
): string {
  return RESULT_AFTER_GENERAL_EXPENSES_UNAVAILABLE_REASON_LABELS[reason].replace('da competência', 'do mês de referência')
}

export function describeResultAfterGeneralExpenses(
  metric: OperationalResultAfterGeneralExpenses | LegacyMonthlyCompetencePoint['resultAfterGeneralExpenses'],
): MetricDisplay {
  if (metric.status === 'available') {
    const text = formatBrlCents(metric.value)
    const tone: MetricTone =
      metric.value < 0n ? 'negative' : metric.value === 0n ? 'zero' : 'value'
    const deducted = formatBrlCents(metric.deductedGeneralExpensesCents)
    const note =
      metric.deductedObligationCount > 0
        ? `Deduz ${deducted} (${metric.deductedObligationCount} despesa(s) geral(is) confirmada(s)). Não altera o lucro por mês de referência nem o recorde.`
        : 'Nenhuma despesa geral confirmada a deduzir (cobertura atestada). Não altera o lucro por mês de referência nem o recorde.'
    return {
      tone,
      text,
      note,
      spoken:
        metric.value < 0n
          ? `${text} (resultado negativo após despesas gerais). ${note}`
          : `${text}. ${note}`,
    }
  }
  const fullReason = resultAfterExpensesReasonLabel(metric.reason)
  return {
    tone: 'unavailable',
    text: SHORT_RESULT_AFTER_EXPENSES_REASON_LABELS[metric.reason],
    note: fullReason,
    spoken: `Indisponível. ${fullReason}`,
  }
}

export const CLOSING_BLOCKING_REASON_LABELS: Record<PeriodClosingBlockingReason, string> = {
  current_or_future_month_not_closable:
    'Mês em curso ou futuro não pode ser fechado. Somente competências estritamente passadas no fuso da empresa podem ser fechadas.',
  already_closed_with_current_evidence:
    'Esto mês de referência já possui um fechamento válido com a mesma evidência atual (nenhuma alteração nova a reconferir).',
}

export const CLOSING_HISTORY_STATUS_LABELS: Record<
  PeriodClosingHistoryValidationStatus,
  { readonly label: string; readonly tone: TagTone; readonly icon: TagIcon }
> = {
  valid: {
    label: 'Válido',
    tone: 'gain',
    icon: 'check',
  },
  invalidated_by_retroactive_change: {
    label: 'Invalidado por alteração retroativa',
    tone: 'attention',
    icon: 'alert',
  },
  superseded: {
    label: 'Substituído por conferência posterior',
    tone: 'neutral',
    icon: 'clock',
  },
}

export function describeInvalidationReason(
  reason: PeriodClosingInvalidationReason,
  source: ConcreteAnalyticsDataSource,
): string {
  if (reason === 'activity_changed') {
    return source === 'legacy'
      ? 'Alteração retroativa nos registros históricos de venda do mês de referência'
      : 'Alteração retroativa em vendas, ajustes pós-venda, recuperações de encargo ou descartes'
  }
  return source === 'legacy'
    ? 'Alteração retroativa nas despesas históricas do mês de referência'
    : 'Alteração retroativa nas despesas gerais confirmadas do mês de referência'
}

export function shortFingerprint(fingerprint: string): string {
  const trimmed = fingerprint.trim()
  return trimmed.length > 12 ? `${trimmed.slice(0, 12)}…` : trimmed
}

export type MetricTone = 'value' | 'negative' | 'zero' | 'partial' | 'unavailable'

export interface MetricDisplay {
  readonly tone: MetricTone
  /** Texto principal (o valor, o valor parcial ou o motivo curto da ausência). */
  readonly text: string
  /** Complemento que explica parcial/indisponível. Vazio quando o valor é completo. */
  readonly note: string
  /** Rótulo falado completo, para leitores de tela e `title`. */
  readonly spoken: string
}

function describeMetric(
  metric: MetricValue<number> | MetricValue<AggregateMoneyCents>,
  format: (value: number | AggregateMoneyCents) => string,
  isNegative: (value: number | AggregateMoneyCents) => boolean,
  isZero: (value: number | AggregateMoneyCents) => boolean,
): MetricDisplay {
  if (metric.status === 'available') {
    const text = format(metric.value)
    const tone: MetricTone = isNegative(metric.value) ? 'negative' : isZero(metric.value) ? 'zero' : 'value'
    return { tone, text, note: '', spoken: isNegative(metric.value) ? `${text} (resultado negativo)` : text }
  }
  if (metric.status === 'partial') {
    const total = metric.knownRecordCount + metric.unavailableRecordCount
    const text = format(metric.knownValue)
    const note =
      metric.unavailableRecordCount > 0
        ? `Parcial: ${metric.knownRecordCount} de ${total} registros com valor conhecido. ${reasonLabel(metric.reason)}.`
        : `Parcial: ${reasonLabel(metric.reason)}.`
    return { tone: 'partial', text, note, spoken: `${text}, valor parcial. ${note}` }
  }
  return {
    tone: 'unavailable',
    text: SHORT_REASON_LABELS[metric.reason],
    note: reasonLabel(metric.reason),
    spoken: `Indisponível. ${reasonLabel(metric.reason)}`,
  }
}

/** Aceita totais em `bigint` e valores por unidade em centavos inteiros (o contrato usa os dois). */
export function describeMoney(metric: MetricValue<AggregateMoneyCents> | MetricValue<MoneyCents>): MetricDisplay {
  return describeMetric(
    metric as MetricValue<AggregateMoneyCents>,
    (value) => formatBrlCents(value as AggregateMoneyCents),
    (value) => (value as AggregateMoneyCents) < 0,
    (value) => Number(value) === 0,
  )
}

export function describePercent(metric: MetricValue<number>): MetricDisplay {
  return describeMetric(
    metric,
    (value) => formatPercent(value as number),
    (value) => (value as number) < 0,
    () => false,
  )
}

// ---------- Estados de fechamento e cobertura ----------

export type TagTone = 'gain' | 'attention' | 'loss' | 'neutral' | 'nodata' | 'action'
export type TagIcon = 'check' | 'alert' | 'clock' | 'zero' | 'down' | 'calendar' | 'none'

export interface StateTag {
  readonly id: string
  readonly label: string
  /** Forma curta para colunas estreitas, como as do gráfico. */
  readonly shortLabel: string
  readonly tone: TagTone
  readonly icon: TagIcon
  /** Frase completa que explica o estado. */
  readonly description: string
}

const CLOSING_TAGS: Record<PeriodClosingStatus, StateTag> = {
  closed: {
    id: 'closed',
    label: 'Fechado',
    shortLabel: 'Fechado',
    tone: 'gain',
    icon: 'check',
    description: 'Mês fechado e conciliado, com registro explícito de fechamento.',
  },
  open_partial: {
    id: 'open_partial',
    label: 'Em andamento',
    shortLabel: 'Em curso',
    tone: 'attention',
    icon: 'clock',
    description: 'Mês em andamento ou parcial. Os totais ainda podem mudar.',
  },
  unconfirmed: {
    id: 'unconfirmed',
    label: 'Fechamento pendente',
    shortLabel: 'Pendente',
    tone: 'attention',
    icon: 'clock',
    description: 'Nenhum fechamento foi informado para este mês. A tela não presume fechamento pelo calendário.',
  },
}

const COVERAGE_TAGS: Partial<Record<PeriodCoverageStatus, StateTag>> = {
  partial_period: {
    id: 'partial_period',
    label: 'Cobertura parcial',
    shortLabel: 'Parcial',
    tone: 'attention',
    icon: 'alert',
    description: 'O período está parcial: os totais cobrem só parte do mês.',
  },
  partial_cost: {
    id: 'partial_cost',
    label: 'Custo incompleto',
    shortLabel: 'Custo parcial',
    tone: 'attention',
    icon: 'alert',
    description: 'Parte das unidades ou registros está sem custo apurado. O lucro soma só o que é conhecido.',
  },
  partial_period_and_cost: {
    id: 'partial_period_and_cost',
    label: 'Parcial e custo incompleto',
    shortLabel: 'Parcial',
    tone: 'attention',
    icon: 'alert',
    description: 'O período está em andamento e parte dos registros está sem custo apurado.',
  },
  unverified_coverage: {
    id: 'unverified_coverage',
    label: 'Cobertura não verificada',
    shortLabel: 'Não verificada',
    tone: 'attention',
    icon: 'alert',
    description: 'Não há evidência explícita de que o mês está completo. Os totais aparecem como parciais.',
  },
  zero_activity_confirmed: {
    id: 'zero_activity_confirmed',
    label: 'Zero confirmado',
    shortLabel: 'Zero confirm.',
    tone: 'action',
    icon: 'zero',
    description: 'Fechamento confirmou que não houve vendas. R$ 0,00 é um resultado verificado, não uma lacuna.',
  },
  no_data: {
    id: 'no_data',
    label: 'Sem dados',
    shortLabel: 'Sem dados',
    tone: 'nodata',
    icon: 'none',
    description: 'Não há registros nem cobertura para este mês. A ausência não vira R$ 0,00.',
  },
}

const LOSS_TAG: StateTag = {
  id: 'loss',
  label: 'Prejuízo',
  shortLabel: 'Prejuízo',
  tone: 'loss',
  icon: 'down',
  description: 'Resultado negativo apurado. O valor negativo continua visível.',
}

const MONTH_ONLY_TAG: StateTag = {
  id: 'month_only',
  label: 'Só o mês',
  shortLabel: 'Só o mês',
  tone: 'neutral',
  icon: 'calendar',
  description: 'O histórico informa apenas o mês, sem dia. Comparações entre frações do mês não se aplicam.',
}

const INVALIDATED_CLOSING_TAG: StateTag = {
  id: 'closing_invalidated',
  label: 'Fechamento invalidado',
  shortLabel: 'Invalidado',
  tone: 'attention',
  icon: 'alert',
  description: 'Alteração retroativa invalidou o fechamento anterior. O mês exige nova conferência.',
}

export interface MonthTagInput {
  readonly closingStatus: PeriodClosingStatus
  readonly coverageStatus: PeriodCoverageStatus
  readonly hasNegativeResult: boolean
  /** Verdadeiro só no histórico legado cujo mês tem registros sem dia (`month_only`). */
  readonly monthOnly: boolean
  /** Verdadeiro quando o fechamento persistido foi invalidado por alteração retroativa. */
  readonly closingInvalidated?: boolean
}

/** Etiquetas de estado do mês, em ordem fixa: fechamento, invalidação, cobertura, prejuízo e precisão da data. */
export function monthTags(input: MonthTagInput): readonly StateTag[] {
  const tags: StateTag[] = []
  // Mês sem registro nenhum não ganha etiqueta de fechamento: "pendente" seria ruído sobre "sem dados".
  if (input.coverageStatus !== 'no_data') tags.push(CLOSING_TAGS[input.closingStatus])
  if (input.closingInvalidated) tags.push(INVALIDATED_CLOSING_TAG)
  const coverage = COVERAGE_TAGS[input.coverageStatus]
  if (coverage) tags.push(coverage)
  if (input.hasNegativeResult) tags.push(LOSS_TAG)
  if (input.monthOnly && input.coverageStatus !== 'no_data') tags.push(MONTH_ONLY_TAG)
  return tags
}

export function closingTag(status: PeriodClosingStatus): StateTag {
  return CLOSING_TAGS[status]
}

export const RECORD_EXCLUSION_LABELS = {
  not_closed: 'mês sem fechamento confirmado',
  partial_period: 'período parcial',
  missing_coverage_evidence: 'sem evidência de cobertura',
  incomplete_cost_coverage: 'custo incompleto',
  no_data: 'sem dados',
} as const

export const DATE_PRECISION_LABELS: Record<LegacyDatePrecision, string> = {
  exact_date: 'Data exata',
  month_only: 'Só o mês',
  unknown: 'Data desconhecida',
}

// ---------- Linhas do mês ----------

export interface EvidenceCount {
  readonly id: string
  readonly label: string
  readonly count: number
  /** Chama atenção quando a contagem representa pendência (custo desconhecido, por exemplo). */
  readonly attention?: boolean
}

export interface OperationalOriginRefs {
  readonly kind: 'operational'
  readonly saleIds: readonly string[]
  readonly saleLineIds: readonly string[]
  readonly itemIds: readonly string[]
  readonly acquisitionIds: readonly string[]
  readonly adjustmentIds: readonly string[]
  readonly chargeRecoveryIds: readonly string[]
  readonly disposalEventIds: readonly string[]
  readonly generalExpenseObligationIds: readonly string[]
}

export interface LegacyOriginRefs {
  readonly kind: 'legacy'
  readonly legacySaleRecordIds: readonly string[]
  readonly legacyExpenseRecordIds: readonly string[]
  readonly batchIds: readonly string[]
  readonly canonicalOriginKeys: readonly string[]
}

export interface MonthRow {
  readonly key: CompetenceMonthKey
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly label: string
  readonly longLabel: string
  readonly source: Exclude<AnalyticsDataSource, 'reconciled'>
  readonly closingStatus: PeriodClosingStatus
  readonly closedAt: string | null
  readonly closingEvidence: PeriodClosingEvidenceSummary | null
  readonly coverageStatus: PeriodCoverageStatus
  readonly dailyGranularityAvailable: boolean
  readonly datePrecisions: readonly LegacyDatePrecision[]
  readonly eligibility: RecordEligibilityEvaluation
  readonly revenue: MetricValue<AggregateMoneyCents>
  readonly cost: MetricValue<AggregateMoneyCents>
  readonly profit: MetricValue<AggregateMoneyCents>
  readonly margin: MetricValue<number>
  readonly roi: MetricValue<number>
  readonly hasNegativeResult: boolean
  readonly tags: readonly StateTag[]
  /** Despesas gerais registradas, mantidas separadas do lucro por competência. */
  readonly openingEffects?: OpeningEffects
  readonly generalExpensesReferenceCents: AggregateMoneyCents
  readonly generalExpensesReferenceCount: number | null
  /** Resultado após despesas gerais v1 (disponível somente no operacional fechado e atestado, sem filtro estreito). */
  readonly resultAfterGeneralExpenses:
    | OperationalResultAfterGeneralExpenses
    | LegacyMonthlyCompetencePoint['resultAfterGeneralExpenses']
  readonly evidence: readonly EvidenceCount[]
  readonly origin: OperationalOriginRefs | LegacyOriginRefs
  readonly cash: MonthlyCashPoint | null
}

export function buildOperationalRows(report: OperationalMonthlyAnalyticsReport): readonly MonthRow[] {
  const cashByMonth = new Map<CompetenceMonthKey, MonthlyCashPoint>()
  if (report.cashSeries.status === 'available') {
    for (const point of report.cashSeries.byMonth) cashByMonth.set(point.competenceKey, point)
  }
  return report.competenceSeries.map((point) => ({
    key: point.competenceKey,
    competenceYear: point.competenceYear,
    competenceMonth: point.competenceMonth,
    label: monthLabel(point.competenceKey),
    longLabel: monthLabelLong(point.competenceKey),
    source: 'operational',
    closingStatus: point.closingStatus,
    closedAt: point.closedAt,
    closingEvidence: point.closingEvidence,
    coverageStatus: point.coverageStatus,
    dailyGranularityAvailable: point.dailyGranularityAvailable,
    datePrecisions: [],
    eligibility: point.recordEligibility,
    revenue: point.netRevenue,
    cost: point.recognizedCost,
    profit: point.realizedProfit,
    margin: point.marginPercent,
    roi: point.roiPercent,
    hasNegativeResult: point.hasNegativeRealizedResult,
    tags: monthTags({
      ...point,
      hasNegativeResult: point.hasNegativeRealizedResult,
      monthOnly: false,
      closingInvalidated:
        point.closingEvidence?.validationStatus === 'invalidated_by_retroactive_change',
    }),
    openingEffects: point.openingEffects,
    generalExpensesReferenceCents: point.recordedGeneralExpensesReferenceCents,
    generalExpensesReferenceCount: point.originRefs.generalExpenseObligationIds.length,
    resultAfterGeneralExpenses: point.resultAfterGeneralExpenses,
    evidence: [
      { id: 'sales', label: 'Vendas', count: point.saleCount },
      { id: 'units', label: 'Unidades vendidas', count: point.soldUnitCount },
      { id: 'unknown-cost', label: 'Unidades sem custo apurado', count: point.unknownCostUnitCount, attention: point.unknownCostUnitCount > 0 },
      { id: 'zero-cost', label: 'Unidades com custo zero confirmado', count: point.confirmedZeroCostUnitCount },
      { id: 'loss-units', label: 'Unidades com prejuízo', count: point.negativeProfitUnitCount },
      { id: 'adjustments', label: 'Ajustes pós-venda', count: point.adjustmentCount },
      { id: 'recoveries', label: 'Recuperações de encargo', count: point.chargeRecoveryCount },
      { id: 'disposals', label: 'Descartes', count: point.disposalCount },
    ],
    origin: { kind: 'operational', ...point.originRefs },
    cash: cashByMonth.get(point.competenceKey) ?? null,
  }))
}

export function buildLegacyRows(report: LegacyMonthlyAnalyticsReport): readonly MonthRow[] {
  return report.competenceSeries.map((point) => ({
    key: point.competenceKey,
    competenceYear: point.competenceYear,
    competenceMonth: point.competenceMonth,
    label: monthLabel(point.competenceKey),
    longLabel: monthLabelLong(point.competenceKey),
    source: 'legacy',
    closingStatus: point.closingStatus,
    closedAt: point.closedAt,
    closingEvidence: point.closingEvidence,
    coverageStatus: point.coverageStatus,
    dailyGranularityAvailable: point.dailyGranularityAvailable,
    datePrecisions: point.datePrecisionsPresent,
    eligibility: point.recordEligibility,
    revenue: point.revenue,
    cost: point.recognizedCost,
    profit: point.realizedProfit,
    margin: point.marginPercent,
    roi: point.roiPercent,
    hasNegativeResult: point.hasNegativeRealizedResult,
    tags: monthTags({
      ...point,
      hasNegativeResult: point.hasNegativeRealizedResult,
      monthOnly: !point.dailyGranularityAvailable,
      closingInvalidated:
        point.closingEvidence?.validationStatus === 'invalidated_by_retroactive_change',
    }),
    generalExpensesReferenceCents: point.legacyRecordedExpensesCents,
    generalExpensesReferenceCount: point.legacyRecordedExpensesCount,
    resultAfterGeneralExpenses: point.resultAfterGeneralExpenses,
    evidence: [
      { id: 'records', label: 'Registros do histórico', count: point.legacySaleRecordCount },
      { id: 'quantity', label: 'Quantidade vendida', count: point.totalQuantitySold },
      { id: 'unknown-cost', label: 'Registros sem custo apurado', count: point.unknownCostRecordCount, attention: point.unknownCostRecordCount > 0 },
      { id: 'zero-cost', label: 'Registros com custo zero confirmado', count: point.confirmedZeroCostRecordCount },
      { id: 'loss-units', label: 'Registros com prejuízo', count: point.negativeProfitRecordCount },
    ],
    origin: { kind: 'legacy', ...point.originRefs },
    cash: null,
  }))
}

/** Valor numérico seguro para escalar barras. Só geometria; nunca alimenta um total. */
export function metricGeometryValue(metric: MetricValue<AggregateMoneyCents>): AggregateMoneyCents | null {
  if (metric.status === 'available') return metric.value
  if (metric.status === 'partial') return metric.knownValue
  return null
}
