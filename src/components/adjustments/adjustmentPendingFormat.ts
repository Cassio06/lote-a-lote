import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import { DISPOSAL_REASON_LABELS } from '../../domain/inventory'
import type { RecordDisposalInput } from '../../inventory/types'
import type { SaleAdjustmentCommandType } from '../../sales/types'
import type { AdjustmentAttempt } from './adjustmentCommandController'
import type { ReconciliationFactView } from './adjustmentTypes'

export const ADJUSTMENT_COMMAND_LABELS: Readonly<Record<SaleAdjustmentCommandType, string>> = {
  record_sale_adjustment: 'Ajuste pós-venda',
  record_sale_refund: 'Reembolso efetivo',
  record_sale_charge_recovery: 'Recuperação de encargo',
}

/** Resumo da tentativa mantida em memória; ausente depois de recarregar a página. */
export function describeAttemptFacts(attempt: AdjustmentAttempt | null): readonly ReconciliationFactView[] | undefined {
  if (!attempt) return undefined
  switch (attempt.commandType) {
    case 'record_sale_adjustment': {
      const payload = attempt.payload
      const facts: ReconciliationFactView[] = [{ label: 'Data efetiva', value: formatIsoDatePtBr(payload.effectiveDate) }]
      const returned = payload.lines.filter((line) => line.physicalReturn).length
      if (returned > 0) facts.push({ label: 'Unidades devolvidas', value: String(returned) })
      if (payload.cancelReceivableCents !== null) {
        facts.push({ label: 'Saldo a cancelar', value: formatBrlCents(payload.cancelReceivableCents), note: 'Sem movimento de caixa' })
      }
      return facts
    }
    case 'record_sale_refund':
      return [
        { label: 'Valor devolvido', value: formatBrlCents(attempt.payload.amountCents), note: 'Saída de caixa' },
        { label: 'Data do dinheiro', value: formatIsoDatePtBr(attempt.payload.effectiveDate) },
      ]
    case 'record_sale_charge_recovery':
      return [
        { label: 'Valor recuperado', value: formatBrlCents(attempt.payload.amountCents), note: 'Entrada de caixa' },
        { label: 'Data do dinheiro', value: formatIsoDatePtBr(attempt.payload.effectiveDate) },
      ]
  }
}

/** Id do título da seção de ajustes; o aviso de resultado devolve o foco a ele. */
export const ADJUSTMENTS_HEADING_ID = 'ajustes-pos-venda-titulo'

/** Devolve o foco ao título da seção de ajustes, se ela estiver na tela. */
export function focusAdjustmentsHeading(): void {
  const heading = document.getElementById(ADJUSTMENTS_HEADING_ID)
  if (!heading) return
  const disclosure = heading.closest('details')
  if (disclosure) disclosure.open = true
  heading.tabIndex = -1
  heading.focus()
}

/** Âncora da seção de ajustes do detalhe da unidade (retorno e descarte). */
export const ITEM_ADJUSTMENTS_ANCHOR_ID = 'ajustes-estoque'

/** Devolve o foco ao título da seção de ajustes da unidade, se ela estiver na tela. */
export function focusItemAdjustments(): void {
  const heading = document.querySelector<HTMLElement>(`#${ITEM_ADJUSTMENTS_ANCHOR_ID} h2`)
  if (!heading) return
  heading.tabIndex = -1
  heading.focus()
}

/** Resumo da tentativa mantida em memória; ausente depois de recarregar a página. */
export function describeDisposalAttemptFacts(attempt: RecordDisposalInput | null): readonly ReconciliationFactView[] | undefined {
  if (!attempt) return undefined
  return [
    { label: 'Data do descarte', value: formatIsoDatePtBr(attempt.disposalDate) },
    { label: 'Motivo', value: DISPOSAL_REASON_LABELS[attempt.reasonCode], note: 'Sem movimento de caixa' },
  ]
}
