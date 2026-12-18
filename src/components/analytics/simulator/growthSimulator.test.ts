import { describe, expect, it } from 'vitest'
import { applyBasisPoints, divideRoundHalfUp, simulateScenario, type ScenarioInputs } from './growthSimulator'
import { summarizeRecentMonths, type RecentMonthSource } from './recentMonths'

const MEI: ScenarioInputs = {
  monthlyRevenueCents: 1_000_000n,
  monthlyGrowthBp: 0,
  grossMarginBp: 2000,
  fixedExpensesCents: 0n,
  regime: 'mei',
  dasMonthlyCents: 9000n,
  simplesRateBp: 400,
  accountantFeeCents: 30_000n,
  taxReserveBp: 400,
  withdrawalCents: 80_000n,
}
const SIMPLES: ScenarioInputs = { ...MEI, regime: 'simples' }

describe('arredondamento', () => {
  it('arredonda meia unidade para cima', () => {
    expect(divideRoundHalfUp(5n, 10n)).toBe(1n)
    expect(divideRoundHalfUp(4n, 10n)).toBe(0n)
    expect(divideRoundHalfUp(15n, 10n)).toBe(2n)
    expect(divideRoundHalfUp(-5n, 10n)).toBe(0n)
    expect(divideRoundHalfUp(-6n, 10n)).toBe(-1n)
    expect(applyBasisPoints(1001n, 5000)).toBe(501n)
    expect(applyBasisPoints(1n, 5000)).toBe(1n)
  })
  it('recusa denominador não positivo e pontos-base fracionários', () => {
    expect(() => divideRoundHalfUp(1n, 0n)).toThrow(RangeError)
    expect(() => applyBasisPoints(100n, 1.5)).toThrow(RangeError)
  })
})

describe('simulateScenario', () => {
  it('MEI: DAS fixo, sem honorários, 12 meses somados', () => {
    const { month1, year, months } = simulateScenario(MEI)
    expect(months).toHaveLength(12)
    expect(month1.revenueCents).toBe(1_000_000n)
    expect(month1.grossProfitCents).toBe(200_000n)
    expect(month1.taxCents).toBe(9000n)
    expect(month1.accountantFeeCents).toBe(0n)
    expect(month1.resultBeforeWithdrawalCents).toBe(191_000n)
    expect(month1.withdrawalCents).toBe(80_000n)
    expect(month1.availableToReinvestCents).toBe(111_000n)
    expect(year.revenueCents).toBe(12_000_000n)
    expect(year.taxCents).toBe(108_000n)
    expect(year.availableToReinvestCents).toBe(1_332_000n)
  })

  it('Simples: alíquota sobre o faturamento mais honorários', () => {
    const { month1, year } = simulateScenario(SIMPLES)
    expect(month1.taxCents).toBe(40_000n)
    expect(month1.accountantFeeCents).toBe(30_000n)
    expect(month1.resultBeforeWithdrawalCents).toBe(130_000n)
    expect(month1.availableToReinvestCents).toBe(50_000n)
    expect(year.taxCents).toBe(480_000n)
    expect(year.accountantFeeCents).toBe(360_000n)
    expect(year.availableToReinvestCents).toBe(600_000n)
  })

  it('crescimento composto, arredondado por mês', () => {
    const { months, year } = simulateScenario({ ...MEI, monthlyRevenueCents: 100_000n, monthlyGrowthBp: 1000 })
    expect(months.slice(0, 4).map((m) => m.revenueCents)).toEqual([100_000n, 110_000n, 121_000n, 133_100n])
    expect(months[11]!.revenueCents).toBe(285_312n) // 1000,00 × 1,1^11 = 2853,12
    expect(year.revenueCents).toBe(months.reduce((total, m) => total + m.revenueCents, 0n))
  })

  it('crescimento negativo reduz mês a mês', () => {
    const { months } = simulateScenario({ ...MEI, monthlyRevenueCents: 1000n, monthlyGrowthBp: -5000 })
    expect(months.slice(0, 5).map((m) => m.revenueCents)).toEqual([1000n, 500n, 250n, 125n, 63n])
  })

  it('arredonda o imposto do Simples em centavos, meia unidade para cima', () => {
    const { month1 } = simulateScenario({ ...SIMPLES, monthlyRevenueCents: 12_345n, simplesRateBp: 450 })
    expect(month1.taxCents).toBe(556n) // 555,525 → 556
  })

  it('a reserva fica fora do resultado e não muda o disponível', () => {
    const withReserve = simulateScenario({ ...MEI, taxReserveBp: 1000 })
    const without = simulateScenario({ ...MEI, taxReserveBp: 0 })
    expect(withReserve.month1.taxReserveCents).toBe(100_000n)
    expect(withReserve.year.taxReserveCents).toBe(1_200_000n)
    expect(without.month1.taxReserveCents).toBe(0n)
    expect(withReserve.month1.resultBeforeWithdrawalCents).toBe(without.month1.resultBeforeWithdrawalCents)
    expect(withReserve.year.availableToReinvestCents).toBe(without.year.availableToReinvestCents)
  })

  it('resultado negativo é preservado, sem truncar em zero', () => {
    const { month1 } = simulateScenario({ ...MEI, grossMarginBp: 0 })
    expect(month1.resultBeforeWithdrawalCents).toBe(-9000n)
    expect(month1.availableToReinvestCents).toBe(-89_000n)
  })

  it('avisa quando o faturamento de 12 meses passa do limite do MEI', () => {
    const over = simulateScenario(MEI, 11_000_000n)
    expect(over.meiLimit).toMatchObject({ exceeded: true, remainingCents: 0n, usedBp: 10_909 })
    const under = simulateScenario({ ...MEI, monthlyRevenueCents: 900_000n }, 11_000_000n)
    expect(under.meiLimit).toMatchObject({ exceeded: false, remainingCents: 200_000n })
    const exact = simulateScenario({ ...MEI, monthlyRevenueCents: 1_000_000n }, 12_000_000n)
    expect(exact.meiLimit?.exceeded).toBe(false)
  })

  it('só compara com o limite no MEI e quando há limite', () => {
    expect(simulateScenario(SIMPLES, 1n).meiLimit).toBeNull()
    expect(simulateScenario(MEI).meiLimit).toBeNull()
    expect(simulateScenario(MEI, null).meiLimit).toBeNull()
  })

  it('valores grandes não perdem precisão', () => {
    const huge = 9_007_199_254_740_993n // acima de Number.MAX_SAFE_INTEGER
    const { month1, year } = simulateScenario({ ...MEI, monthlyRevenueCents: huge, grossMarginBp: 10_000 })
    expect(month1.revenueCents).toBe(huge)
    expect(month1.grossProfitCents).toBe(huge)
    expect(year.revenueCents).toBe(huge * 12n)
    expect(year.resultBeforeWithdrawalCents).toBe(huge * 12n - 108_000n)
  })

  it('recusa entradas negativas', () => {
    expect(() => simulateScenario({ ...MEI, monthlyRevenueCents: -1n })).toThrow(RangeError)
    expect(() => simulateScenario({ ...MEI, monthlyGrowthBp: -10_001 })).toThrow(RangeError)
  })
})

describe('summarizeRecentMonths', () => {
  const month = (key: string, revenue: bigint, profit: bigint, coverageStatus = 'complete'): RecentMonthSource => ({
    key,
    coverageStatus,
    revenue: { status: 'available', value: revenue },
    profit: { status: 'available', value: profit },
  })

  it('usa os 3 últimos meses completos antes do mês atual', () => {
    const summary = summarizeRecentMonths(
      [
        month('2026-07', 9_999_999n, 1n),
        month('2026-08', 100_000n, 20_000n),
        month('2026-09', 200_000n, 50_000n),
        month('2026-10', 300_000n, 50_000n),
        month('2026-11', 1_100_000n, 330_000n),
        month('2026-12', 5n, 5n),
      ],
      '2026-12',
    )
    // 2026-09, 2026-10 e 2026-11: receita 1.600.000 e lucro 430.000
    expect(summary).toEqual({ monthCount: 3, averageRevenueCents: 533_333n, marginBp: 2688 })
  })

  it('ignora mês parcial, sem lucro apurado ou sem faturamento', () => {
    const partialProfit: RecentMonthSource = {
      ...month('2026-10', 100n, 10n),
      profit: { status: 'unavailable', value: null, reason: 'cost_unknown' },
    }
    const summary = summarizeRecentMonths(
      [month('2026-08', 100_000n, 10_000n), month('2026-09', 100_000n, 10_000n, 'partial_cost'), partialProfit, month('2026-11', 0n, 0n)],
      '2026-12',
    )
    expect(summary).toEqual({ monthCount: 1, averageRevenueCents: 100_000n, marginBp: 1000 })
  })

  it('sem dado utilizável devolve nulo', () => {
    expect(summarizeRecentMonths([], '2026-12')).toBeNull()
    expect(summarizeRecentMonths([month('2026-12', 100n, 10n)], '2026-12')).toBeNull()
  })
})
