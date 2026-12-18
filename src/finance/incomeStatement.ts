/**
 * DRE-01 · Resultado do mês. O backend (`query_income_statement`) calcula as linhas de cada mês;
 * aqui só se somam meses, comparam períodos e escrevem avisos. Centavos sempre em `bigint`.
 */
import { formatBrlCents } from '../domain/acquisitions'
import { parseAggregateMoneyCents } from '../domain/contracts'
import type { SaleResult } from '../sales/types'
import { categoryName, shiftMonth, type Category } from './expenses'

export const MONEY_KEYS = [
  'grossCents', 'deductionsCents', 'netRevenueCents', 'cogsCents', 'grossProfitCents', 'feesCents',
  'freightCents', 'taxesCents', 'accountantCents', 'maintenanceCents', 'otherCents', 'inventoryLossCents',
  'writeOffCents', 'resultCents',
] as const
export type MoneyKey = (typeof MONEY_KEYS)[number]

export type IncomeStatementGaps = {
  unknownCostUnits: number
  unknownCostAdjustments: number
  unknownCostDisposals: number
  legacyRecords: number
  retainedDepositsCents: string
}
export type IncomeStatementMonth = Record<MoneyKey, string> & {
  month: string
  generalCharges?: Record<'feesCents' | 'freightCents', string>
  otherByCategory: Record<string, string>
  gaps: IncomeStatementGaps
}
export type IncomeStatement = { companyId: string; months: IncomeStatementMonth[] }
export type IncomeStatementReader = (
  companyId: string, fromMonth: string, toMonth: string,
) => Promise<SaleResult<IncomeStatement>>

export function emptyMonth(month: string): IncomeStatementMonth {
  return {
    ...(Object.fromEntries(MONEY_KEYS.map(key => [key, '0'])) as Record<MoneyKey, string>),
    month,
    otherByCategory: {},
    gaps: {
      unknownCostUnits: 0, unknownCostAdjustments: 0, unknownCostDisposals: 0, legacyRecords: 0,
      retainedDepositsCents: '0',
    },
  }
}

export type PeriodMode = 'month' | 'year'
export type Period = {
  from: string
  to: string
  current: [string, string]
  previous: [string, string]
}

/**
 * Meses a pedir numa só consulta: o período, o anterior e os 12 meses do gráfico. O ano em andamento
 * é comparado com os mesmos meses do ano anterior.
 */
export function periodFor(mode: PeriodMode, value: string, today: string): Period {
  if (mode === 'month') {
    const month = value + '-01'
    const previous = shiftMonth(value, -1)
    return { from: shiftMonth(value, -11), to: month, current: [month, month], previous: [previous, previous] }
  }
  const lastMonth = value === today.slice(0, 4) ? today.slice(5, 7) : '12'
  const earlier = String(Number(value) - 1)
  return {
    from: earlier + '-01-01',
    to: `${value}-${lastMonth}-01`,
    current: [value + '-01-01', `${value}-${lastMonth}-01`],
    previous: [earlier + '-01-01', `${earlier}-${lastMonth}-01`],
  }
}

export function cents(value: string): bigint {
  return parseAggregateMoneyCents(value, { allowNegative: true })
}

export function money(value: string | bigint): string {
  return formatBrlCents(parseAggregateMoneyCents(value, { allowNegative: true }))
}

export function sumMonths(months: readonly IncomeStatementMonth[]): IncomeStatementMonth {
  const total = emptyMonth(months[0]?.month ?? '')
  const add = (left: string, right: string) => String(cents(left) + cents(right))
  for (const item of months) {
    for (const key of MONEY_KEYS) total[key] = add(total[key], item[key])
    for (const [category, value] of Object.entries(item.otherByCategory)) {
      total.otherByCategory[category] = add(total.otherByCategory[category] ?? '0', value)
    }
    total.gaps.unknownCostUnits += item.gaps.unknownCostUnits
    total.gaps.unknownCostAdjustments += item.gaps.unknownCostAdjustments
    total.gaps.unknownCostDisposals += item.gaps.unknownCostDisposals
    total.gaps.legacyRecords += item.gaps.legacyRecords
    total.gaps.retainedDepositsCents = add(total.gaps.retainedDepositsCents, item.gaps.retainedDepositsCents)
  }
  return total
}

const percent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 })
const signedPercent = new Intl.NumberFormat('pt-BR', {
  style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero',
})

/** Diferença e variação sobre o período anterior. Sem base (anterior zero) não há percentual. */
export function compareCents(current: string, previous: string) {
  const base = cents(previous)
  const difference = cents(current) - base
  return {
    difference,
    percent: base === 0n ? null : signedPercent.format(Number(difference) / Math.abs(Number(base))),
  }
}

export function marginLabel(value: string, netRevenue: string): string {
  const base = cents(netRevenue)
  return base > 0n ? percent.format(Number(cents(value)) / Number(base)) : '—'
}

export function topExpenses(total: IncomeStatementMonth): { label: string; cents: bigint }[] {
  return [
    { label: 'Taxas de pagamento', cents: cents(total.feesCents) },
    { label: 'Fretes', cents: cents(total.freightCents) },
    { label: 'Impostos', cents: cents(total.taxesCents) },
    { label: 'Contador e banco', cents: cents(total.accountantCents) },
    { label: 'Garantias e manutenção', cents: cents(total.maintenanceCents) },
    ...Object.entries(total.otherByCategory).map(([category, value]) => ({
      label: categoryName(category === 'uncategorized' ? null : category as Category),
      cents: cents(value),
    })),
  ]
    .filter(item => item.cents > 0n)
    .sort((a, b) => (a.cents === b.cents ? 0 : a.cents > b.cents ? -1 : 1))
    .slice(0, 3)
}

export function gapMessages({ gaps }: Pick<IncomeStatementMonth, 'gaps'>): string[] {
  const messages: string[] = []
  if (gaps.unknownCostUnits) {
    messages.push(`Venda sem custo alocado (${gaps.unknownCostUnits}): o lucro pode estar maior que o real.`)
  }
  if (gaps.unknownCostAdjustments) {
    messages.push(`Devolução ou desconto sem custo conhecido (${gaps.unknownCostAdjustments}): o resultado pode mudar.`)
  }
  if (gaps.unknownCostDisposals) {
    messages.push(`Peça descartada sem custo conhecido (${gaps.unknownCostDisposals}): a perda não está somada.`)
  }
  if (gaps.legacyRecords) {
    messages.push(`Há registros da planilha antiga neste período que não entram aqui (${gaps.legacyRecords}). Veja a Visão mensal.`)
  }
  if (cents(gaps.retainedDepositsCents) > 0n) {
    messages.push(`Há ${money(gaps.retainedDepositsCents)} de sinal retido de reserva que não entra neste resultado.`)
  }
  return messages
}
