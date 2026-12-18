import { MAX_SAFE_CENTS, formatBrlCents } from './acquisitions'
import { parseMoneyCents, type MoneyCents } from './contracts'
import { EXCHANGE_CASH_ORIGIN_LABELS, type ExchangeCashOrigin } from './exchanges'
import { RESERVATION_CASH_ORIGIN_LABELS, type ReservationCashOrigin } from './reservations'
import { SALE_CASH_ORIGIN_LABELS, type SaleCashOrigin } from './sales'

export type FreightMode = 'not_declared' | 'additional' | 'included'

export type FinancialObligationOrigin =
  | 'acquisition_supplier'
  | 'acquisition_freight'
  | 'direct_item_cost'
  | 'general_expense'

export type CashEntryOrigin =
  | FinancialObligationOrigin
  | 'general_expense_reversal'
  | ReservationCashOrigin
  | SaleCashOrigin
  | ExchangeCashOrigin
  | 'opening_receipt'
  | 'opening_payment'
  | 'opening_receipt_reversal'
  | 'opening_payment_reversal'
  | 'owner_contribution'
  | 'owner_withdrawal'
  | 'owner_contribution_reversal'
  | 'owner_withdrawal_reversal'

export type FinancialObligationStatus = 'open' | 'partially_paid' | 'paid' | 'cancelled'

export type CashEntryDirection = 'outflow' | 'inflow'

export type PaymentMethod =
  | 'pix'
  | 'cash'
  | 'debit_card'
  | 'credit_card'
  | 'bank_transfer'
  | 'boleto'
  | 'other'

export type ReconciliationStatus = 'unreconciled' | 'reconciled'

export type ManagerialLossCoverage = 'none' | 'complete' | 'partial' | 'unknown'

export const MANAGERIAL_LOSS_COVERAGE_LABELS: Record<ManagerialLossCoverage, string> = {
  none: 'Sem descartes no período',
  complete: 'Perda gerencial completa',
  partial: 'Cobertura parcial (há descartes com custo desconhecido)',
  unknown: 'Perda indisponível (custo desconhecido)',
}

export const FREIGHT_MODE_LABELS: Record<FreightMode, string> = {
  not_declared: 'Não informado',
  additional: 'Adicional ao valor contratado',
  included: 'Já incluído no valor contratado',
}

export const OBLIGATION_ORIGIN_LABELS: Record<FinancialObligationOrigin, string> = {
  acquisition_supplier: 'Fornecedor de compra',
  acquisition_freight: 'Frete de compra (terceiro)',
  direct_item_cost: 'Custo direto antes da venda',
  general_expense: 'Despesa geral da empresa',
}

export const CASH_ENTRY_ORIGIN_LABELS: Record<CashEntryOrigin, string> = {
  ...OBLIGATION_ORIGIN_LABELS,
  general_expense_reversal: 'Estorno de despesa geral',
  ...RESERVATION_CASH_ORIGIN_LABELS,
  ...SALE_CASH_ORIGIN_LABELS,
  ...EXCHANGE_CASH_ORIGIN_LABELS,
  opening_receipt: 'Recebimento de saldo de abertura',
  opening_payment: 'Pagamento de saldo de abertura',
  opening_receipt_reversal: 'Estorno de recebimento de abertura',
  opening_payment_reversal: 'Estorno de pagamento de abertura',
  owner_contribution: 'Aporte do titular',
  owner_withdrawal: 'Retirada do titular',
  owner_contribution_reversal: 'Estorno de aporte',
  owner_withdrawal_reversal: 'Estorno de retirada',
}

export const OBLIGATION_STATUS_LABELS: Record<FinancialObligationStatus, string> = {
  open: 'Em aberto',
  partially_paid: 'Parcialmente paga',
  paid: 'Quitada',
  cancelled: 'Cancelada',
}

export const PAYMENT_METHOD_OPTIONS: readonly {
  readonly value: PaymentMethod
  readonly label: string
}[] = [
  { value: 'pix', label: 'Pix' },
  { value: 'cash', label: 'Dinheiro' },
  { value: 'debit_card', label: 'Cartão de débito' },
  { value: 'credit_card', label: 'Cartão de crédito' },
  { value: 'bank_transfer', label: 'Transferência bancária' },
  { value: 'boleto', label: 'Boleto' },
  { value: 'other', label: 'Outro' },
] as const

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  pix: 'Pix',
  cash: 'Dinheiro',
  debit_card: 'Cartão de débito',
  credit_card: 'Cartão de crédito',
  bank_transfer: 'Transferência bancária',
  boleto: 'Boleto',
  other: 'Outro',
}

export const RECONCILIATION_STATUS_LABELS: Record<ReconciliationStatus, string> = {
  unreconciled: 'Conferência pendente',
  reconciled: 'Conferido',
}

/**
 * Calcula a base distribuível de custo para a primeira alocação da aquisição:
 * - Se `contractedAmountCents === null`, permanece `null` (custo desconhecido).
 * - Se `freightMode === 'additional'` e `directFreightCents !== null`, soma o frete
 *   uma única vez (`contracted + freight`), validando o teto seguro `MAX_SAFE_CENTS`.
 * - Se `freightMode === 'included'` ou `'not_declared'`, retorna exatamente `contractedAmountCents`.
 */
export function computeDistributableBaseCents(
  contractedAmountCents: MoneyCents | null | undefined,
  directFreightCents: MoneyCents | null | undefined,
  freightMode: FreightMode | null | undefined,
): MoneyCents | null {
  if (contractedAmountCents === null || contractedAmountCents === undefined) {
    return null
  }
  const base = BigInt(parseMoneyCents(contractedAmountCents))
  if (freightMode === 'additional' && directFreightCents !== null && directFreightCents !== undefined) {
    const freight = BigInt(parseMoneyCents(directFreightCents))
    const sum = base + freight
    if (sum > BigInt(MAX_SAFE_CENTS)) {
      throw new RangeError('A soma do valor contratado com o frete adicional excede a faixa segura.')
    }
    return parseMoneyCents(Number(sum))
  }
  return parseMoneyCents(Number(base))
}

export interface FreightDescription {
  readonly value: string
  readonly note: string
  readonly tone: 'normal' | 'muted'
}

export function describeAcquisitionFreight(
  directFreightCents: MoneyCents | null | undefined,
  freightMode: FreightMode | null | undefined,
): FreightDescription {
  if (
    directFreightCents === null ||
    directFreightCents === undefined ||
    freightMode === 'not_declared' ||
    freightMode === undefined ||
    freightMode === null
  ) {
    return {
      value: 'Não informado',
      note: 'Sem frete direto declarado nesta compra',
      tone: 'muted',
    }
  }
  if (directFreightCents === 0) {
    return {
      value: formatBrlCents(directFreightCents),
      note:
        freightMode === 'included'
          ? 'Zero declarado (incluído no valor contratado)'
          : 'Zero declarado (adicional)',
      tone: 'normal',
    }
  }
  if (freightMode === 'additional') {
    return {
      value: formatBrlCents(directFreightCents),
      note: 'Adicional · somado uma vez à base distribuível',
      tone: 'normal',
    }
  }
  return {
    value: formatBrlCents(directFreightCents),
    note: 'Já incluído no valor contratado · não somado de novo',
    tone: 'normal',
  }
}

export type FinanceOriginFilter = 'all' | CashEntryOrigin
export type FinanceObligationStatusFilter =
  | 'all'
  | 'open_or_partial'
  | FinancialObligationStatus

export interface FinanceQuery {
  readonly dateFrom: string
  readonly dateTo: string
  readonly origin: FinanceOriginFilter
  readonly obligationStatus: FinanceObligationStatusFilter
}

export const DEFAULT_FINANCE_QUERY: FinanceQuery = {
  dateFrom: '',
  dateTo: '',
  origin: 'all',
  obligationStatus: 'all',
}

export function areFinanceQueriesEqual(a: FinanceQuery, b: FinanceQuery): boolean {
  return (
    a.dateFrom === b.dateFrom &&
    a.dateTo === b.dateTo &&
    a.origin === b.origin &&
    a.obligationStatus === b.obligationStatus
  )
}
