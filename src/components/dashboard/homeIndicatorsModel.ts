import { formatBrlCents } from '../../domain/acquisitions'
import type { MonetaryCoverageAggregate } from '../../alerts/types'
import { UNCONFIRMED_OPENING_CASH_NOTE, type BoxStatement } from '../../finance/cashBoxes'
import { fiscalPercentage, type FiscalRevenue } from '../../finance/fiscalRevenue'

/** O que o Painel já leu do estoque, repassado ao cartão do Início para não repetir a consulta. */
export type HomeStockFeed = { readonly companyId: string } & (
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly retry: () => void }
  | { readonly status: 'ready'; readonly stock: StockIndicatorData; readonly retry: () => void }
)

export type StockIndicatorData = {
  readonly physicalUnitCount: number | null
  readonly costCapital: MonetaryCoverageAggregate | null
}

export type IndicatorTone = 'neutral' | 'attention' | 'risk'

export interface IndicatorView {
  readonly label: string
  /** Texto grande do cartão. */
  readonly value: string
  /** Linha de apoio; pode ficar vazia. */
  readonly note: string
  readonly tone: IndicatorTone
  /** Rótulo único para leitor de tela: o cartão inteiro é um link. */
  readonly spoken: string
}

const money = (cents: string | bigint) => formatBrlCents(typeof cents === 'bigint' ? cents : BigInt(cents))

/** `hint` só vai para o leitor de tela: o cartão compacto não tem espaço para repeti-lo. */
function view(label: string, value: string, note: string, tone: IndicatorTone, destination: string, hint = ''): IndicatorView {
  const spoken = [label + ': ' + value, note, hint].filter(Boolean).join('. ')
  return { label, value, note, tone, spoken: spoken + '. Abrir ' + destination }
}

export function cashIndicator(data: BoxStatement, openingCashConfirmed: boolean): IndicatorView {
  if (!openingCashConfirmed) {
    return view('Caixa', 'Saldo a conferir', UNCONFIRMED_OPENING_CASH_NOTE, 'attention', 'Financeiro')
  }
  const total = (Object.values(data.balances) as string[]).reduce((sum, cents) => sum + BigInt(cents), 0n)
  const free = BigInt(data.balances.free)
  // "Livre" só aparece quando parte do caixa está guardada em caixinhas.
  const note = total === free ? '' : 'Livre: ' + money(free)
  return view('Caixa', money(total), note, 'neutral', 'Financeiro')
}

export function taxReserveIndicator(data: BoxStatement): IndicatorView {
  if (data.basisPoints === null) {
    if (data.januaryRate === null) return view('Reserva de imposto', 'Configure a reserva', '', 'neutral', 'Financeiro', 'Defina o percentual')
    return view('Reserva de imposto', money(data.balances.tax_reserve), 'Começa em janeiro de 2027', 'neutral', 'Financeiro')
  }
  const missing = BigInt(data.missing)
  const note = data.year.recommended === null ? '' : missing > 0n ? 'Falta guardar: ' + money(missing) : 'Em dia no ano'
  return view('Reserva de imposto', money(data.balances.tax_reserve), note, missing > 0n ? 'attention' : 'neutral', 'Financeiro')
}

const warningText = { normal: '', attention: 'Atenção', near: 'Perto do limite', reached: 'Limite atingido' } as const

export function meiIndicator(data: FiscalRevenue | null): IndicatorView {
  if (!data?.regime || data.limitCents === null) {
    return view('Limite do MEI', 'Configure o limite', '', 'neutral', 'Financeiro', 'Informe o regime e o limite')
  }
  const label = data.regime === 'mei' ? 'Limite do MEI' : 'Limite do regime'
  const used = data.usedBasisPoints === null ? '—' : fiscalPercentage(data.usedBasisPoints) + ' usado'
  const rest = data.remainingCents === null ? '' : 'Resta ' + money(data.remainingCents)
  const status = warningText[data.warning]
  const note = [status, rest].filter(Boolean).join(' · ')
  const tone: IndicatorTone = data.warning === 'reached' ? 'risk' : data.warning === 'normal' ? 'neutral' : 'attention'
  return view(label, used, note, tone, 'Financeiro')
}

export function stockIndicator(stock: StockIndicatorData): IndicatorView {
  const units = stock.physicalUnitCount
  const count = units === null ? '' : units === 1 ? '1 peça' : units + ' peças'
  const cost = stock.costCapital
  if (!cost) return view('Estoque', 'Custo indisponível agora', count, 'risk', 'Estoque')
  if (units === 0) return view('Estoque', money(0n), 'Nenhuma peça', 'neutral', 'Estoque')
  if (cost.coverageStatus === 'complete' || cost.coverageStatus === 'empty') {
    return view('Estoque', money(cost.completeTotalCents ?? 0n), count, 'neutral', 'Estoque')
  }
  if (cost.knownSubtotalCents !== null) {
    const missing = cost.unknownItemCount
    const note = [count, missing > 0 ? missing + ' sem custo' : ''].filter(Boolean).join(' · ')
    return view('Estoque', money(cost.knownSubtotalCents), note, 'attention', 'Estoque', 'Valor parcial, ao menos esse total')
  }
  return view('Estoque', 'Custo pendente', count, 'neutral', 'Estoque')
}
