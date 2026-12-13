import { MAX_SAFE_CENTS } from './acquisitions'
import { parseMoneyCents, type AggregateMoneyCents, type MoneyCents } from './contracts'

/**
 * Domínio compartilhado da NEG-01 (Reservas, sinais, previsões, devoluções e retenção).
 *
 * Regras estruturais (D-06 e NEG-01):
 * - Tags persistidas de estado: `'open' | 'cancelled' | 'expired'`.
 * - `'expired_pending'` é a condição exibida quando uma reserva `'open'` já passou da
 *   data de validade (dia inclusivo no fuso da empresa, calculado pelo servidor).
 * - Previsões/parcelas nunca movimentam o caixa; apenas recebimentos efetivos (sinal ou
 *   complemento) e devoluções efetivas geram movimento único na trilha central de caixa.
 * - Retenção confirmada no encerramento classifica o saldo já recebido, sem novo caixa
 *   e sem reconhecimento de venda ou lucro.
 */

export const RESERVATION_PAGE_SIZE = 25
export const MAX_RESERVATION_PAGE_SIZE = 100

export type ReservationStatus = 'open' | 'converted' | 'cancelled' | 'expired'

export type ReservationDisplayState =
  | 'open'
  | 'expired_pending'
  | 'converted'
  | 'cancelled'
  | 'expired'

export type ReservationStatusFilter = 'all' | ReservationDisplayState

export type ReservationCloseAction = 'cancel' | 'expire'

export type ReservationPaymentKind = 'deposit' | 'complement'

export type ReservationInstallmentStatus =
  | 'pending'
  | 'partially_received'
  | 'received'
  | 'overdue'
  | 'cancelled'

export type ReservationDepositHandlingStatus =
  | 'none'
  | 'pending_settlement'
  | 'applied_to_sale'
  | 'fully_refunded'
  | 'retained'
  | 'refunded_and_retained'

export type ReservationCashOrigin = 'reservation_receipt' | 'reservation_refund'

export const RESERVATION_STATUS_LABELS: Record<ReservationStatus, string> = {
  open: 'Aberta',
  converted: 'Convertida em venda',
  cancelled: 'Cancelada',
  expired: 'Vencida e encerrada',
}

export const RESERVATION_DISPLAY_STATE_LABELS: Record<ReservationDisplayState, string> = {
  open: 'Aberta',
  expired_pending: 'Vencida — pendente de tratamento',
  converted: 'Convertida em venda',
  cancelled: 'Cancelada',
  expired: 'Vencida e encerrada',
}

export const RESERVATION_STATUS_FILTER_LABELS: Record<ReservationStatusFilter, string> = {
  all: 'Todas',
  open: 'Abertas no prazo',
  expired_pending: 'Vencidas pendentes',
  converted: 'Convertidas em venda',
  cancelled: 'Canceladas',
  expired: 'Vencidas e encerradas',
}

export const RESERVATION_CLOSE_ACTION_LABELS: Record<ReservationCloseAction, string> = {
  cancel: 'Cancelar reserva',
  expire: 'Encerrar reserva vencida',
}

export const RESERVATION_PAYMENT_KIND_LABELS: Record<ReservationPaymentKind, string> = {
  deposit: 'Sinal',
  complement: 'Complemento',
}

export const RESERVATION_INSTALLMENT_STATUS_LABELS: Record<ReservationInstallmentStatus, string> = {
  pending: 'Prevista',
  partially_received: 'Parcialmente recebida',
  received: 'Recebida',
  overdue: 'Vencida',
  cancelled: 'Cancelada',
}

export const RESERVATION_DEPOSIT_HANDLING_LABELS: Record<
  ReservationDepositHandlingStatus,
  string
> = {
  none: 'Sem sinal registrado',
  pending_settlement: 'Sinal pendente de tratamento',
  applied_to_sale: 'Sinal aproveitado na venda convertida',
  fully_refunded: 'Sinal devolvido integralmente',
  retained: 'Sinal retido com confirmação',
  refunded_and_retained: 'Parcialmente devolvido e saldo retido',
}

export const RESERVATION_CASH_ORIGIN_LABELS: Record<ReservationCashOrigin, string> = {
  reservation_receipt: 'Sinal / complemento de reserva',
  reservation_refund: 'Devolução de sinal de reserva',
}

export interface ReservationListQuery {
  readonly status: ReservationStatusFilter
  readonly search: string
  readonly page: number
  readonly limit: number
}

export const DEFAULT_RESERVATION_LIST_QUERY: ReservationListQuery = {
  status: 'all',
  search: '',
  page: 0,
  limit: RESERVATION_PAGE_SIZE,
}

export function deriveReservationDisplayState(
  status: ReservationStatus,
  isExpiredPending: boolean,
): ReservationDisplayState {
  if (status === 'open' && isExpiredPending) {
    return 'expired_pending'
  }
  return status
}

export interface ReservationBalanceBreakdown {
  readonly netReceivedCents: MoneyCents
  readonly remainingAgreedCents: MoneyCents
}

/**
 * Calcula o líquido efetivamente recebido (`recebido - devolvido`) e o saldo restante
 * sobre o valor combinado, preservando centavos inteiros exatos mesmo quando os totais
 * brutos acumulados de recebimentos e devoluções excedem `Number.MAX_SAFE_INTEGER`.
 */
export function computeReservationBalanceCents(
  agreedAmountCents: MoneyCents,
  totalReceivedCents: AggregateMoneyCents,
  totalRefundedCents: AggregateMoneyCents,
): ReservationBalanceBreakdown {
  const agreed = BigInt(parseMoneyCents(agreedAmountCents))
  const received = totalReceivedCents
  const refunded = totalRefundedCents

  if (received < 0n || refunded < 0n) {
    throw new RangeError('Totais acumulados de recebimentos e devoluções não podem ser negativos.')
  }

  if (refunded > received) {
    throw new RangeError('O total devolvido não pode superar o total efetivamente recebido.')
  }

  const net = received - refunded
  if (net > agreed) {
    throw new RangeError('O líquido recebido não pode superar o valor combinado da reserva.')
  }

  const remaining = agreed - net
  if (net > BigInt(MAX_SAFE_CENTS) || remaining > BigInt(MAX_SAFE_CENTS)) {
    throw new RangeError('Saldo da reserva fora da faixa segura em centavos.')
  }

  return {
    netReceivedCents: parseMoneyCents(Number(net)),
    remainingAgreedCents: parseMoneyCents(Number(remaining)),
  }
}

/**
 * Calcula o valor máximo ainda devolvível para um recebimento específico.
 */
export function computeRefundableCents(
  receiptAmountCents: MoneyCents,
  refundedAmountCents: MoneyCents,
): MoneyCents {
  const receipt = parseMoneyCents(receiptAmountCents)
  const refunded = parseMoneyCents(refundedAmountCents)
  if (refunded > receipt) {
    throw new RangeError('As devoluções vinculadas não podem superar o valor do recebimento.')
  }
  return parseMoneyCents(receipt - refunded)
}

/**
 * Calcula o saldo ainda previsto em uma parcela planejada de reserva.
 */
export function computeInstallmentRemainingCents(
  expectedAmountCents: MoneyCents,
  receivedAmountCents: MoneyCents,
): MoneyCents {
  const expected = parseMoneyCents(expectedAmountCents)
  const received = parseMoneyCents(receivedAmountCents)
  if (received > expected) {
    throw new RangeError('O valor recebido na parcela não pode superar o valor previsto.')
  }
  return parseMoneyCents(expected - received)
}
