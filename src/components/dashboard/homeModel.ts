import type { Bi04CompetenceMonthView, Bi04InProgressLotHighlight } from '../../analytics'
import { shiftMonth } from './dashboardModel'
import { formatPercent, type MetricDisplay } from '../analytics/analyticsModel'
import {
  describeAmount,
  describeKnownAmount,
  describeRatio,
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
  if (comparison.delta === 0n) return `${title}${qualifier} tem o mesmo lucro realizado de ${comparison.previous}.`
  const direction = comparison.delta > 0n ? 'acima' : 'abaixo'
  return `${title}${qualifier} está ${comparison.percent} ${direction} de ${comparison.previous} em lucro realizado.`
}

export interface ActiveLotView {
  readonly paid: MetricDisplay
  readonly remaining: MetricDisplay
  readonly netRecovery: MetricDisplay
  /** Sem pagamento, não existe base para o percentual: já vem resolvido com o texto de ausência. */
  readonly percent: MetricDisplay
  readonly status: { readonly text: string; readonly tone: 'covered' | 'not-covered' | 'neutral' }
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

/**
 * Leitura de um lote ativo para o Início. Só traduz o que o BI-03 já entrega: o valor pago é
 * qualificado pela lacuna do principal e a recuperação líquida pela lacuna do caixa. O rótulo de
 * cobertura fala do principal pago, nunca de quitação, e fica parcial quando algum dos dois é incompleto.
 */
export function activeLotView(lot: Bi04InProgressLotHighlight): ActiveLotView {
  const noPayment = lot.principalPaidCents <= 0n
  // Com lacuna no principal, zero pago não prova que não houve pagamento: só "registrado" quando a leitura é completa.
  const absence = lot.principalIncompleteReason === null ? 'Sem pagamento registrado' : 'Sem pagamento comprovado'
  const incomplete = lot.cashIncompleteReason !== null || lot.principalIncompleteReason !== null
  const covered = lot.paidPrincipalRecovery.currentlyCovered
  const qualify = (text: string) => (incomplete ? `${text} (parcial)` : text)
  const status: ActiveLotView['status'] = noPayment
    ? { text: absence, tone: 'neutral' }
    : covered === null
      ? { text: 'Sem prova de cobertura', tone: 'neutral' }
      : covered
        ? { text: qualify('Pago já voltou'), tone: 'covered' }
        : { text: qualify('Pago ainda não voltou'), tone: 'not-covered' }
  return {
    paid: describeKnownAmount(lot.principalPaidCents, lot.principalIncompleteReason),
    remaining: describeRemaining(lot.principalRemainingCents),
    netRecovery: describeKnownAmount(lot.netRecoveryCents, lot.cashIncompleteReason),
    percent: noPayment
      ? { tone: 'unavailable', text: absence, note: '', spoken: absence }
      : describeRatio(lot.recoveryOverPrincipalPaidPercent),
    status,
  }
}
