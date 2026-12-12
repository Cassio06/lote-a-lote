import { formatBrlCents } from '../../domain/acquisitions'
import type { MoneyCents } from '../../domain/contracts'
import type {
  AdjustmentDraftView,
  DisposalDraftView,
  EffectKind,
  InspectionStatus,
  SaleLineState,
} from './adjustmentTypes'

const MONTH_NAMES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const

export const EFFECT_KIND_LABELS: Readonly<Record<EffectKind, string>> = {
  sale_adjustment: 'Ajuste gerencial da venda',
  balance_cancellation: 'Cancelamento de saldo a receber',
  cash_refund: 'Reembolso efetivo',
  fee_charge: 'Taxas e fretes mantidos como encargo',
  physical_return: 'Devolução física',
  disposal_loss: 'Perda gerencial por descarte',
}

export const SALE_LINE_STATE_LABELS: Readonly<Record<SaleLineState, string>> = {
  sold: 'Vendida',
  returned: 'Devolvida',
  resold: 'Revendida',
}

export const INSPECTION_STATUS_LABELS: Readonly<Record<InspectionStatus, string>> = {
  not_started: 'Avaliação não iniciada',
  in_progress: 'Avaliação em andamento',
  completed: 'Avaliação concluída',
}

/** Confere calendário real: rejeita formato fora de AAAA-MM-DD e dias inexistentes. */
export function isRealIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1970 || month < 1 || month > 12 || day < 1) return false
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return day <= lastDay
}

/** `2026-04` → `abril de 2026`. Valores fora do formato voltam como vieram. */
export function formatCompetenceMonth(value: string | null): string {
  if (value === null) return 'Sem competência'
  const match = /^(\d{4})-(\d{2})$/.exec(value)
  const name = match ? MONTH_NAMES[Number(match[2]) - 1] : undefined
  return match && name ? `${name} de ${match[1]}` : value
}

/** Dinheiro ausente é "não apurado", nunca R$ 0,00. */
export function formatMoneyOrUnavailable(cents: MoneyCents | null, unavailable = 'Não apurado'): string {
  return formatBrlCents(cents, unavailable)
}

export function describeUnit(sku: string | null, serial: string | null): string {
  const parts = [sku ? `SKU ${sku}` : null, serial ? `série ${serial}` : null].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : 'Sem SKU ou série'
}

/** O rascunho de estorno só conta o reembolso quando ele está ligado. */
export function sameAdjustmentDraft(a: AdjustmentDraftView, b: AdjustmentDraftView): boolean {
  if (a.reversalDate !== b.reversalDate || a.includeRefund !== b.includeRefund) return false
  if (!a.includeRefund) return true
  return a.refundDate === b.refundDate && a.refundAmount.trim() === b.refundAmount.trim()
}

export function sameDisposalDraft(a: DisposalDraftView, b: DisposalDraftView): boolean {
  return a.date === b.date && a.reason.trim() === b.reason.trim()
}
