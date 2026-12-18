/**
 * Textos e números compartilhados de "Lucro do lote" (D-28): Análises → ficha do lote e Aquisições.
 * Só apresenta o que `buildLotProfit` já calculou; nenhuma conta nova.
 */
import type { LotProfitEntry, LotProfitGap } from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'

export const LOT_PROFIT_GAP_TEXT: Record<LotProfitGap, string> = {
  contracted_amount_missing: 'Falta o valor contratado da compra.',
  opening_cost_unknown: 'Falta o custo da peça da abertura.',
  opening_exchange_unresolved: 'A troca da peça da abertura ainda precisa de conferência.',
  cash_attribution_incomplete: 'Não foi possível dividir todo o caixa entre os lotes.',
  expense_payment_unproven: 'Há despesa sem pagamento comprovado.',
  reservation_release_unproven: 'Falta a data de liberação do sinal.',
  dataset_completeness_unproven: 'A leitura dos dados está incompleta.',
}

export const LOT_RECOVERY_LOADING = 'Calculando…'
export const LOT_RECOVERY_MISSING = 'Recuperação ainda não apurada.'
export const LOT_RECOVERY_UNAVAILABLE = 'Recuperação indisponível agora'

export function describeLotProfitGaps(gaps: readonly LotProfitGap[]): string {
  return gaps.map(gap => LOT_PROFIT_GAP_TEXT[gap]).join(' ')
}

export type LotRecoveryStatusKind = 'paid' | 'missing' | 'closed_loss' | 'no_goal'

export interface LotRecoveryView {
  /** `Recuperado R$ X de R$ Y (Z%)`; sem meta, só o recuperado. */
  readonly summary: string
  /** Percentual inteiro (arredondado); `null` sem meta ou com meta zerada. */
  readonly percent: bigint | null
  /** 0 a 100, para a barra. */
  readonly progress: number
  readonly statusKind: LotRecoveryStatusKind
  readonly status: string
  /** Motivo escrito em texto simples quando a meta não tem prova. */
  readonly reason: string | null
  readonly partial: boolean
}

export function lotRecoveryView(entry: LotProfitEntry, isLot: boolean): LotRecoveryView {
  const { goalCents: goal, recoveredCents: recovered, remainingCents: remaining } = entry
  const percent = goal !== null && goal > 0n
    ? (recovered * 100n + (recovered < 0n ? -goal : goal) / 2n) / goal : null
  const progress = percent === null || percent < 0n ? 0 : percent > 100n ? 100 : Number(percent)
  const money = formatBrlCents(recovered)
  if (goal === null || remaining === null) {
    const reason = describeLotProfitGaps(entry.gaps)
    return { summary: `Recuperado ${money}`, percent: null, progress: 0, statusKind: 'no_goal',
      status: 'Meta sem prova', reason: reason || LOT_PROFIT_GAP_TEXT.contracted_amount_missing, partial: false }
  }
  const summary = `Recuperado ${money} de ${formatBrlCents(goal)}${percent === null ? '' : ` (${percent}%)`}`
  const partial = entry.gaps.length > 0
  if (entry.closedLossCents !== null) {
    return { summary, percent, progress, statusKind: 'closed_loss', reason: null, partial,
      status: `Encerrou com prejuízo de ${formatBrlCents(entry.closedLossCents)}` }
  }
  if (remaining <= 0n) {
    return { summary, percent, progress, statusKind: 'paid', status: isLot ? 'Lote pago' : 'Compra paga', reason: null, partial }
  }
  return { summary, percent, progress, statusKind: 'missing', reason: null, partial,
    status: `Faltam ${formatBrlCents(remaining)} para começar a dar lucro` }
}
