/**
 * PAT-01 · Patrimônio mês a mês. O backend (`query_monthly_equity`) refaz cada fim de mês e faz a
 * conferência; aqui só se escolhem meses e se escrevem avisos. Centavos sempre em `bigint`.
 */
import type { SaleResult } from '../sales/types'
import { shiftMonth } from './expenses'
import { cents } from './incomeStatement'

/** Sempre presentes num mês com valor. */
export const EQUITY_MONEY_KEYS = [
  'availableCashCents', 'reservesCents', 'receivablesCents', 'payablesCents', 'depositsCents',
  'resultCents', 'contributionsCents', 'cashWithdrawalsCents', 'productWithdrawalsCents',
] as const
/** Nulos quando não dá para afirmar o valor. */
export const EQUITY_OPTIONAL_KEYS = ['stockCents', 'equityCents', 'changeCents', 'unexplainedCents'] as const
export const EQUITY_EXPLAINED_KEYS = ['retainedDepositsCents', 'pendingRefundsCents', 'prepaidCents'] as const

export type EquityGaps = {
  cashUnverified: boolean
  unknownCostUnits: number
  undatedUnits: number
  unknownCostWithdrawals: number
  resultUnknownCost: number
}
export type ValuedEquityMonth =
  Record<(typeof EQUITY_MONEY_KEYS)[number], string>
  & Record<(typeof EQUITY_OPTIONAL_KEYS)[number], string | null>
  & {
    month: string
    status: 'available'
    asOfDate: string
    explained: Record<(typeof EQUITY_EXPLAINED_KEYS)[number], string>
    gaps: EquityGaps
  }
export type EquityMonth = ValuedEquityMonth | { month: string; status: 'before_cutoff' | 'future' | 'no_opening' }
export type MonthlyEquity = {
  companyId: string
  businessDate: string
  cutoffDate: string | null
  months: EquityMonth[]
}
export type MonthlyEquityReader = (
  companyId: string, fromMonth: string, toMonth: string,
) => Promise<SaleResult<MonthlyEquity>>

/** Mês com tudo zerado, base para testes e exemplos. */
export function valuedMonth(month: string, changes: Partial<ValuedEquityMonth> = {}): ValuedEquityMonth {
  return {
    ...(Object.fromEntries(EQUITY_MONEY_KEYS.map(key => [key, '0'])) as Record<(typeof EQUITY_MONEY_KEYS)[number], string>),
    month, status: 'available', asOfDate: month,
    stockCents: '0', equityCents: '0', changeCents: '0', unexplainedCents: '0',
    explained: { retainedDepositsCents: '0', pendingRefundsCents: '0', prepaidCents: '0' },
    gaps: {
      cashUnverified: false, unknownCostUnits: 0, undatedUnits: 0, unknownCostWithdrawals: 0,
      resultUnknownCost: 0,
    },
    ...changes,
  }
}

/** Dez anos de evolução numa só consulta; o que vem antes do corte volta vazio. */
export function equityRange(today: string) {
  const month = today.slice(0, 7)
  return { from: `${Number(month.slice(0, 4)) - 9}-01-01`, to: shiftMonth(month, 0) }
}

/** Dezembro de cada ano; no ano em andamento, o mês mais recente. */
export function yearPoints(months: readonly EquityMonth[]): ValuedEquityMonth[] {
  const points = new Map<string, ValuedEquityMonth>()
  for (const item of months) {
    if (item.status === 'available') points.set(item.month.slice(0, 4), item)
  }
  return [...points.values()]
}

export function gapMessages({ gaps }: ValuedEquityMonth): string[] {
  const messages: string[] = []
  if (gaps.cashUnverified) {
    messages.push('O caixa não pôde ser conferido com o saldo inicial: há lançamento antigo alterado ou o saldo inicial não tem essa conferência.')
  }
  if (gaps.unknownCostUnits) {
    messages.push(`Há peça em estoque sem custo informado (${gaps.unknownCostUnits}).`)
  }
  if (gaps.undatedUnits) {
    messages.push(`Há peça com entrada ou saída sem data (${gaps.undatedUnits}): não dá para saber se estava no estoque.`)
  }
  if (gaps.unknownCostWithdrawals) {
    messages.push(`Há retirada em produto sem custo conhecido (${gaps.unknownCostWithdrawals}): a conta do mês não pode ser conferida.`)
  }
  if (gaps.resultUnknownCost) {
    messages.push(`Há venda, devolução ou descarte sem custo (${gaps.resultUnknownCost}): o resultado do mês pode mudar.`)
  }
  return messages
}

/** Mudanças do patrimônio que têm explicação conhecida fora do resultado, aportes e retiradas. */
export function explainedLines({ explained }: ValuedEquityMonth) {
  return ([
    ['Sinais de reserva que ficaram com você', explained.retainedDepositsCents],
    ['Devoluções ainda não reembolsadas', explained.pendingRefundsCents],
    ['Contas pagas antes do mês delas', explained.prepaidCents],
  ] as const).map(([label, value]) => ({ label, cents: cents(value) })).filter(line => line.cents !== 0n)
}
