import type { MoneyCents } from '../domain/contracts'

export const UNCONFIRMED_OPENING_CASH_NOTE = 'Sem saldo inicial conferido, esse total não é o saldo do banco.'

export const boxLabels = {
  free: 'Caixa livre',
  tax_reserve: 'Reserva de imposto',
  warranty_reserve: 'Reserva de garantia',
  emergency_reserve: 'Reserva de emergência',
  available_profit: 'Lucro disponível',
}
export type Box = keyof typeof boxLabels
export const boxes = Object.keys(boxLabels) as Box[]
export type BoxMovement = {
  kind: 'transfer' | 'use'
  source: Box
  target: Box
  amountCents: MoneyCents
  effectiveDate: string
  reason: string | null
}
export type BoxChange = BoxMovement | { kind: 'reverse'; reversalOf: string; reason: string }
  | { kind: 'rate'; startMonth: string; basisPoints: number }
export type BoxInput = { companyId: string; idempotencyKey: string; change: BoxChange }
type TaxTotals = { recommended: string | null; saved: string; used: string; received: string }
export type BoxStatement = {
  companyId: string
  month: string
  balances: Record<Box, string>
  hasConfirmedOpeningCash?: boolean
  basisPoints: number | null
  januaryRate: number | null
  period: TaxTotals
  year: TaxTotals
  missing: string
  events: (BoxMovement & { id: string; reversalOf: string | null })[]
}
