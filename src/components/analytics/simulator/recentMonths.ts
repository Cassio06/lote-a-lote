/**
 * SIM-01: média dos últimos meses completos já carregados na tela de Análises. Não consulta o
 * servidor: usa só as linhas mensais que a tela já tem.
 */
import type { MetricValue } from '../../../analytics'
import { divideRoundHalfUp } from './growthSimulator'

export const RECENT_MONTHS_TARGET = 3

/** O mínimo que o resumo precisa de uma linha mensal da tela (`MonthRow` o satisfaz). */
export interface RecentMonthSource {
  /** Mês de competência, no formato `AAAA-MM`. */
  readonly key: string
  readonly coverageStatus: string
  readonly revenue: MetricValue<bigint>
  readonly profit: MetricValue<bigint>
}

export interface RecentMonthsSummary {
  /** Quantos meses entraram na média (de 1 a 3). */
  readonly monthCount: number
  readonly averageRevenueCents: bigint
  /** Lucro bruto sobre o faturamento dos meses usados, em pontos-base. */
  readonly marginBp: number
}

/**
 * Usa até os 3 últimos meses completos anteriores ao mês atual, que ainda está em andamento. Mês
 * sem cobertura completa, sem faturamento ou sem lucro apurado fica de fora. Sem nenhum, não há resumo.
 */
export function summarizeRecentMonths(
  rows: readonly RecentMonthSource[],
  currentMonthKey: string,
): RecentMonthsSummary | null {
  const usable: { revenue: bigint; profit: bigint }[] = []
  const candidates = rows.filter((row) => row.key < currentMonthKey).sort((a, b) => (a.key < b.key ? 1 : -1))
  for (const row of candidates) {
    if (usable.length === RECENT_MONTHS_TARGET) break
    if (row.coverageStatus !== 'complete') continue
    if (row.revenue.status !== 'available' || row.profit.status !== 'available') continue
    if (row.revenue.value <= 0n) continue
    usable.push({ revenue: row.revenue.value, profit: row.profit.value })
  }
  if (usable.length === 0) return null
  const revenue = usable.reduce((total, month) => total + month.revenue, 0n)
  const profit = usable.reduce((total, month) => total + month.profit, 0n)
  const count = BigInt(usable.length)
  return {
    monthCount: usable.length,
    averageRevenueCents: divideRoundHalfUp(revenue, count),
    marginBp: Number(divideRoundHalfUp(profit * 10_000n, revenue)),
  }
}
