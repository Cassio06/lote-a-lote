import { formatBrlCents } from '../../domain/acquisitions'
import type { CompetenceMonthKey, HomeProfitMonth, Bi04ResultSection, Bi04CompetenceMonthView, Bi04InProgressLotHighlight } from '../../analytics'
import { shiftMonth } from './dashboardModel'
import { formatPercent, type MetricDisplay } from '../analytics/analyticsModel'
import {
  describeAmount,
  describeKnownAmount,
} from '../analytics/acquisition-performance/performanceModel'

export const AGE_RANGES = [
  { label: '0–15 dias', min: 0, max: 15, color: 'var(--hm-action)' },
  { label: '16–30 dias', min: 16, max: 30, color: 'var(--hm-chart-bar)' },
  { label: '31–45 dias', min: 31, max: 45, color: 'var(--hm-attention)' },
  { label: '46+ dias', min: 46, max: null, color: 'var(--hm-risk)' },
] as const

export function stockAgeRange(age: number | null) {
  if (age === null || !Number.isInteger(age)) return null
  return AGE_RANGES.find(({ min, max }) => age >= min && (max === null || age <= max)) ?? null
}

export function displayValue<T>(value: T | null, format: (value: T) => string): string {
  return value === null ? 'Sem dado' : format(value)
}

const MONTH_NAME = new Intl.DateTimeFormat('pt-BR', { month: 'long', timeZone: 'UTC' })

function monthName(point: Bi04CompetenceMonthView) {
  return MONTH_NAME.format(new Date(`${point.competenceKey}-01T12:00:00Z`))
}

export function isPartialMonth(point: Bi04CompetenceMonthView): boolean {
  return point.closingStatus !== 'closed' ||
    (point.coverageStatus !== 'complete' && point.coverageStatus !== 'zero_activity_confirmed')
}

/** Reusa as proteções de fechamento da comparação, sem recorrer ao lucro por peça. */
export function homeProfitPoints(
  result: Bi04ResultSection,
  months: readonly HomeProfitMonth[] | null,
  focusKey: CompetenceMonthKey,
) {
  const byMonth = new Map(months?.map(m => [m.competenceKey, m]))
  function adapt(point: Bi04CompetenceMonthView): Bi04CompetenceMonthView {
    const month = byMonth.get(point.competenceKey)
    const profit = month?.profit
    const elapsedOnly = point.closingStatus === 'open_partial' && point.coverageStatus === 'partial_period'
    return { ...point, realizedProfit: !profit ? { status: 'unavailable', value: null, reason: 'no_data' }
      : elapsedOnly && profit.status === 'available'
        ? { status: 'partial', knownValue: profit.value, knownRecordCount: 1, unavailableRecordCount: 0, reason: 'partial_period_coverage' }
        : profit }
  }
  // Sem venda no mês solicitado, o BI-01 pode apontar para a última venda da série.
  // Nesse caso, o lucro vem da mesma barra, sem trazer a receita ou o fechamento de outro mês.
  const point = result.focusMonth?.competenceKey === focusKey
    ? result.focusMonth : result.series.find(item => item.competenceKey === focusKey)
  const month = byMonth.get(focusKey)
  return {
    ...result,
    focusMonth: point ? adapt(point) : null,
    standaloneProfit: !point && month?.kind === 'recorded' ? month : null,
    series: result.series.map(adapt),
  }
}

export function profitComparison(
  point: Bi04CompetenceMonthView | null,
  series: readonly Bi04CompetenceMonthView[],
) {
  if (!point) return null
  const profit = point.realizedProfit
  const elapsedOnly = point.closingStatus === 'open_partial' && point.coverageStatus === 'partial_period' &&
    profit.status === 'partial' && profit.reason === 'partial_period_coverage' && profit.unavailableRecordCount === 0
  const complete = point.coverageStatus === 'complete' || point.coverageStatus === 'zero_activity_confirmed'
  const value = profit.status === 'available' && complete ? profit.value : elapsedOnly ? profit.knownValue : null
  if (value === null) return null
  const previous = series.find((candidate) => candidate.competenceKey === shiftMonth(point.competenceKey, -1))
  if (!previous || isPartialMonth(previous) || previous.realizedProfit.status !== 'available') return null
  const base = previous.realizedProfit.value
  if (base <= 0n) return null
  const delta = value - base
  const magnitude = delta < 0n ? -delta : delta
  const basisPoints = (magnitude * 10000n + base / 2n) / base
  if (basisPoints === 0n && delta !== 0n) return null
  const percent = formatPercent(Number(basisPoints) / 100)
  return { delta, percent, previous: monthName(previous) }
}

export function homeSummary(
  point: Bi04CompetenceMonthView | null,
  series: readonly Bi04CompetenceMonthView[],
): string {
  const comparison = profitComparison(point, series)
  if (!point || !comparison) return 'Acompanhe o resultado e as pendências da operação.'
  const month = monthName(point)
  const title = month[0]!.toLocaleUpperCase('pt-BR') + month.slice(1)
  const qualifier = isPartialMonth(point) ? ' (parcial)' : ''
  if (comparison.delta === 0n) return `${title}${qualifier} tem o mesmo lucro de ${comparison.previous}.`
  const direction = comparison.delta > 0n ? 'acima' : 'abaixo'
  return `${title}${qualifier} está ${comparison.percent} ${direction} de ${comparison.previous} em lucro.`
}

export interface ActiveLotView {
  readonly paid: MetricDisplay
  readonly remaining: MetricDisplay
  readonly recovered: string
  readonly percent: bigint | null
  readonly progress: number
  readonly profit: string
  readonly status: string
  readonly partial: boolean
}

/** Saldo de principal a pagar: sem obrigação registrada nunca vira R$ 0,00 como dívida zerada. */
function describeRemaining(metric: Bi04InProgressLotHighlight['principalRemainingCents']): MetricDisplay {
  if (metric.status === 'unavailable' && metric.reason === 'no_principal_obligation_recorded') {
    return { tone: 'unavailable', text: 'Sem obrigação registrada', note: '', spoken: 'Sem obrigação registrada' }
  }
  if (metric.status === 'available' && metric.value === 0n) {
    return { tone: 'value', text: 'Nada a pagar', note: 'Sem saldo de principal em aberto', spoken: 'Nada a pagar. Sem saldo de principal em aberto' }
  }
  if (metric.status === 'partial' && metric.knownValue === 0n) {
    const shown = describeAmount({ status: 'unavailable', value: null, reason: metric.reason })
    return { ...shown, tone: 'partial', text: 'Sem saldo conhecido', note: shown.note }
  }
  return describeAmount(metric)
}

export function activeLotView(lot: Bi04InProgressLotHighlight): ActiveLotView {
  const entry = lot.lotProfit
  const goal = entry?.goalCents
  const recovered = entry?.recoveredCents
  const remaining = entry?.remainingCents
  const paid = describeKnownAmount(lot.principalPaidCents, lot.principalIncompleteReason)
  const absence = lot.principalIncompleteReason ? 'Sem pagamento comprovado' : 'Sem pagamento registrado'
  const percent = goal && goal > 0n && recovered !== undefined
    ? (recovered * 100n + (recovered < 0n ? -goal : goal) / 2n) / goal : null
  return {
    paid: lot.principalPaidCents === 0n ? { ...paid, text: absence, spoken: absence } : paid,
    remaining: describeRemaining(lot.principalRemainingCents),
    recovered: recovered === undefined ? 'Indisponível' : formatBrlCents(recovered),
    percent,
    progress: percent === null || percent < 0n ? 0 : percent > 100n ? 100 : Number(percent),
    profit: entry?.profitCents == null ? 'Indisponível' : formatBrlCents(entry.profitCents),
    status: remaining == null ? 'Meta indisponível' : remaining === 0n ? 'Lote pago'
      : `Faltam ${formatBrlCents(remaining)} para começar a dar lucro`,
    partial: !!entry?.gaps.length,
  }
}
