/**
 * SIM-01: cálculo do simulador de crescimento. Função pura, sem tela e sem servidor.
 *
 * Tudo em centavos inteiros (`bigint`) e percentuais em pontos-base (10000 = 100%). O
 * arredondamento é de meia unidade para cima, a cada divisão. É estimativa gerencial: não
 * reproduz o cálculo fiscal oficial do MEI nem do Simples Nacional.
 */

export type SimulatorRegime = 'mei' | 'simples'

export interface ScenarioInputs {
  /** Faturamento do mês 1, em centavos. */
  readonly monthlyRevenueCents: bigint
  /** Crescimento mensal composto, em pontos-base (pode ser negativo). */
  readonly monthlyGrowthBp: number
  /** Margem bruta sobre o faturamento, em pontos-base. */
  readonly grossMarginBp: number
  readonly fixedExpensesCents: bigint
  readonly regime: SimulatorRegime
  /** DAS mensal do MEI, em centavos. Ignorado no Simples. */
  readonly dasMonthlyCents: bigint
  /** Alíquota efetiva estimada do Simples sobre o faturamento, em pontos-base. Ignorada no MEI. */
  readonly simplesRateBp: number
  /** Honorários mensais do contador, em centavos. Ignorados no MEI. */
  readonly accountantFeeCents: bigint
  /** Reserva de imposto sobre o faturamento, em pontos-base. Só informativa. */
  readonly taxReserveBp: number
  readonly withdrawalCents: bigint
}

export interface MonthFigures {
  readonly revenueCents: bigint
  readonly grossProfitCents: bigint
  readonly taxCents: bigint
  readonly accountantFeeCents: bigint
  readonly fixedExpensesCents: bigint
  /** Lucro bruto menos impostos, honorários e despesas. A reserva não entra aqui. */
  readonly resultBeforeWithdrawalCents: bigint
  readonly withdrawalCents: bigint
  /** Resultado antes da retirada menos a retirada pessoal. */
  readonly availableToReinvestCents: bigint
  /** Quanto separar para imposto. Separa dinheiro do caixa; não é despesa. */
  readonly taxReserveCents: bigint
}

export interface MeiLimitCheck {
  readonly limitCents: bigint
  readonly revenue12Cents: bigint
  readonly exceeded: boolean
  /** Quanto falta até o limite (0 quando já passou). */
  readonly remainingCents: bigint
  /** Parte do limite usada, em pontos-base, sem teto. */
  readonly usedBp: number
}

export interface ScenarioResult {
  readonly month1: MonthFigures
  readonly months: readonly MonthFigures[]
  readonly year: MonthFigures
  /** Só no MEI e só quando há limite informado. */
  readonly meiLimit: MeiLimitCheck | null
}

export const SIMULATION_MONTHS = 12
const BASIS = 10_000n

/** `numerator / denominator` com meia unidade para cima (denominador positivo). */
export function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError('O denominador deve ser positivo.')
  const doubled = numerator * 2n + denominator
  const twice = denominator * 2n
  let quotient = doubled / twice
  // `/` em bigint trunca para zero; ajusta para o piso quando o numerador é negativo.
  if (doubled % twice !== 0n && doubled < 0n) quotient -= 1n
  return quotient
}

/** Aplica pontos-base a um valor em centavos, arredondando meia unidade para cima. */
export function applyBasisPoints(cents: bigint, basisPoints: number): bigint {
  if (!Number.isInteger(basisPoints)) throw new RangeError('Pontos-base devem ser inteiros.')
  return divideRoundHalfUp(cents * BigInt(basisPoints), BASIS)
}

function assertNonNegative(value: bigint, label: string): void {
  if (value < 0n) throw new RangeError(`${label} não pode ser negativo.`)
}

function monthFigures(inputs: ScenarioInputs, revenueCents: bigint): MonthFigures {
  const grossProfitCents = applyBasisPoints(revenueCents, inputs.grossMarginBp)
  const meiRegime = inputs.regime === 'mei'
  const taxCents = meiRegime ? inputs.dasMonthlyCents : applyBasisPoints(revenueCents, inputs.simplesRateBp)
  const accountantFeeCents = meiRegime ? 0n : inputs.accountantFeeCents
  const resultBeforeWithdrawalCents =
    grossProfitCents - taxCents - accountantFeeCents - inputs.fixedExpensesCents
  return {
    revenueCents,
    grossProfitCents,
    taxCents,
    accountantFeeCents,
    fixedExpensesCents: inputs.fixedExpensesCents,
    resultBeforeWithdrawalCents,
    withdrawalCents: inputs.withdrawalCents,
    availableToReinvestCents: resultBeforeWithdrawalCents - inputs.withdrawalCents,
    taxReserveCents: applyBasisPoints(revenueCents, inputs.taxReserveBp),
  }
}

function sumMonths(months: readonly MonthFigures[]): MonthFigures {
  const total = {
    revenueCents: 0n,
    grossProfitCents: 0n,
    taxCents: 0n,
    accountantFeeCents: 0n,
    fixedExpensesCents: 0n,
    resultBeforeWithdrawalCents: 0n,
    withdrawalCents: 0n,
    availableToReinvestCents: 0n,
    taxReserveCents: 0n,
  }
  for (const month of months) {
    total.revenueCents += month.revenueCents
    total.grossProfitCents += month.grossProfitCents
    total.taxCents += month.taxCents
    total.accountantFeeCents += month.accountantFeeCents
    total.fixedExpensesCents += month.fixedExpensesCents
    total.resultBeforeWithdrawalCents += month.resultBeforeWithdrawalCents
    total.withdrawalCents += month.withdrawalCents
    total.availableToReinvestCents += month.availableToReinvestCents
    total.taxReserveCents += month.taxReserveCents
  }
  return total
}

export function checkMeiLimit(revenue12Cents: bigint, limitCents: bigint): MeiLimitCheck {
  const exceeded = revenue12Cents > limitCents
  return {
    limitCents,
    revenue12Cents,
    exceeded,
    remainingCents: exceeded ? 0n : limitCents - revenue12Cents,
    usedBp: limitCents > 0n ? Number(divideRoundHalfUp(revenue12Cents * BASIS, limitCents)) : 0,
  }
}

/**
 * Simula 12 meses. O faturamento do mês 1 é o informado; cada mês seguinte cresce sobre o
 * anterior (composto), arredondado em centavos uma única vez por mês. `meiLimitCents` é o limite anual da simulação:
 * sem ele, ou fora do MEI, não há comparação.
 */
export function simulateScenario(inputs: ScenarioInputs, meiLimitCents: bigint | null = null): ScenarioResult {
  assertNonNegative(inputs.monthlyRevenueCents, 'O faturamento')
  assertNonNegative(inputs.fixedExpensesCents, 'A despesa fixa')
  assertNonNegative(inputs.dasMonthlyCents, 'O DAS')
  assertNonNegative(inputs.accountantFeeCents, 'Os honorários')
  assertNonNegative(inputs.withdrawalCents, 'A retirada')
  if (inputs.monthlyGrowthBp < -10_000) throw new RangeError('O crescimento não pode ser menor que -100%.')

  const months: MonthFigures[] = []
  // Cada mês é calculado direto do mês 1 (base × fator^mês), com um único arredondamento, para o
  // arredondamento não acumular erro ao longo dos 12 meses.
  const factor = BigInt(10_000 + inputs.monthlyGrowthBp)
  for (let index = 0; index < SIMULATION_MONTHS; index += 1) {
    const revenue = divideRoundHalfUp(inputs.monthlyRevenueCents * factor ** BigInt(index), BASIS ** BigInt(index))
    months.push(monthFigures(inputs, revenue))
  }
  const year = sumMonths(months)
  return {
    month1: months[0]!,
    months,
    year,
    meiLimit:
      inputs.regime === 'mei' && meiLimitCents !== null ? checkMeiLimit(year.revenueCents, meiLimitCents) : null,
  }
}
