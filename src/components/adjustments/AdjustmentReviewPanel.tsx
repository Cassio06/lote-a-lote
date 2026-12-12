import { useState } from 'react'
import { formatBrlCents, parseBrlInputToCents } from '../../domain/acquisitions'
import { TextField } from '../reservations/reservationUi'
import { CommandReviewShell, type FieldError } from './CommandReviewShell'
import { isRealIsoDate, sameAdjustmentDraft } from './adjustmentFormat'
import type {
  AdjustmentDraftView,
  AdjustmentKindView,
  AdjustmentLineView,
  AdjustmentReviewView,
  OperationView,
  ReviewView,
} from './adjustmentTypes'
import { TextAreaField } from './adjustmentUi'

export interface AdjustmentReviewPanelProps {
  readonly saleLabel: string
  readonly kind: AdjustmentKindView
  /** Linhas originais envolvidas; as unidades devolvidas quando `kind` é devolução física. */
  readonly lines: readonly AdjustmentLineView[]
  /** Data de negócio de hoje (AAAA-MM-DD): limite da data efetiva. */
  readonly businessDate: string
  readonly draft: AdjustmentDraftView
  readonly onDraftChange: (draft: AdjustmentDraftView) => void
  readonly review: ReviewView<AdjustmentReviewView>
  readonly operation: OperationView
  readonly onRequestReview: (draft: AdjustmentDraftView) => void
  readonly onConfirm: (review: AdjustmentReviewView) => void
  readonly onCancel: () => void
  readonly onReloadSale?: () => void
}

const KIND_COPY: Readonly<Record<AdjustmentKindView, { readonly title: string; readonly note: string; readonly confirm: string }>> = {
  physical_return: {
    title: 'Devolução física com ajuste gerencial',
    note: 'A venda original não muda. O ajuste entra no mês da data efetiva e cada unidade volta ao estoque em avaliação.',
    confirm: 'Confirmar devolução e ajuste',
  },
  post_sale_discount: {
    title: 'Desconto ou abatimento posterior',
    note: 'A venda original não muda. O abatimento entra como contra-receita no mês da data efetiva, sem retorno físico.',
    confirm: 'Confirmar abatimento',
  },
  receivable_cancellation: {
    title: 'Cancelamento de saldo a receber',
    note: 'A venda original não muda. O saldo em aberto é cancelado sem movimento de caixa.',
    confirm: 'Confirmar cancelamento de saldo',
  },
}

const DATE_ID = 'ajuste-data'
const REASON_ID = 'ajuste-motivo'
const CANCEL_ID = 'ajuste-saldo'
const lineFieldId = (index: number) => `ajuste-linha-${index}`
const MAX_REASON = 240

/** Só formato e data futura: tetos, saldos e consistência vêm da revisão. */
function validateDraft(
  draft: AdjustmentDraftView,
  lines: readonly AdjustmentLineView[],
  businessDate: string,
): FieldError | null {
  if (!isRealIsoDate(draft.effectiveDate) || draft.effectiveDate > businessDate) {
    return { fieldId: DATE_ID, message: 'Informe a data efetiva do ajuste, sem datas futuras.' }
  }
  for (const [index, line] of lines.entries()) {
    const parsed = parseBrlInputToCents(draft.lineRevenue[line.lineId] ?? '')
    if (!parsed.ok) return { fieldId: lineFieldId(index), message: `${line.label}: ${parsed.error}` }
    if (parsed.value === null) {
      return { fieldId: lineFieldId(index), message: `${line.label}: informe a contra-receita (use 0,00 se não houver).` }
    }
  }
  if (draft.cancelReceivable.trim() !== '') {
    const parsed = parseBrlInputToCents(draft.cancelReceivable)
    if (!parsed.ok) return { fieldId: CANCEL_ID, message: `Saldo a cancelar: ${parsed.error}` }
  }
  if (draft.reason.trim() === '') {
    return { fieldId: REASON_ID, message: 'Informe o motivo do ajuste.' }
  }
  return null
}

export function AdjustmentReviewPanel({
  saleLabel,
  kind,
  lines,
  businessDate,
  draft,
  onDraftChange,
  review,
  operation,
  onRequestReview,
  onConfirm,
  onCancel,
  onReloadSale,
}: AdjustmentReviewPanelProps) {
  const [error, setError] = useState<FieldError | null>(null)
  const copy = KIND_COPY[kind]
  const stale = review.status === 'ready' && !sameAdjustmentDraft(review.result.forDraft, draft)
  const errorId = 'ajuste-erro'

  function edit(patch: Partial<AdjustmentDraftView>) {
    setError(null)
    onDraftChange({ ...draft, ...patch })
  }

  function submit() {
    const invalid = validateDraft(draft, lines, businessDate)
    setError(invalid)
    if (invalid) {
      document.getElementById(invalid.fieldId)?.focus()
      return
    }
    onRequestReview(draft)
  }

  return (
    <CommandReviewShell
      idPrefix="ajuste"
      title={`${copy.title} · ${saleLabel}`}
      note={copy.note}
      legend="Datas e valores do ajuste"
      intro={
        lines.length > 0 ? (
          <div className="flex flex-col gap-1">
            <p className="text-xs text-[var(--hm-text-muted)]">
              {kind === 'physical_return' ? 'Unidades devolvidas' : 'Linhas ajustadas'}
            </p>
            <ul aria-label={kind === 'physical_return' ? 'Unidades devolvidas' : 'Linhas ajustadas'} className="flex flex-wrap gap-1.5">
              {lines.map((line) => (
                <li key={line.lineId} className="hm-surface-subtle rounded-full px-2.5 py-0.5 text-xs font-semibold break-words text-[var(--hm-text)]">
                  {line.label}
                </li>
              ))}
            </ul>
          </div>
        ) : null
      }
      fields={
        <>
          <TextField
            id={DATE_ID}
            label="Data efetiva do ajuste"
            type="date"
            value={draft.effectiveDate}
            max={businessDate}
            onChange={(value) => edit({ effectiveDate: value })}
            invalid={error?.fieldId === DATE_ID}
            describedBy={errorId}
          />
          <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2">
            {lines.map((line, index) => (
              <div key={line.lineId} className="flex min-w-0 flex-col gap-1">
                <TextField
                  id={lineFieldId(index)}
                  label={`Contra-receita · ${line.label} (R$)`}
                  inputMode="decimal"
                  placeholder="0,00"
                  value={draft.lineRevenue[line.lineId] ?? ''}
                  onChange={(value) => edit({ lineRevenue: { ...draft.lineRevenue, [line.lineId]: value } })}
                  invalid={error?.fieldId === lineFieldId(index)}
                  describedBy={errorId}
                />
                {line.remainingAdjustableCents !== null ? (
                  <p className="text-xs text-[var(--hm-text-secondary)]">
                    Ainda ajustável nesta linha: {formatBrlCents(line.remainingAdjustableCents)}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
          <TextField
            id={CANCEL_ID}
            label="Saldo a receber a cancelar (R$, opcional)"
            inputMode="decimal"
            placeholder="Em branco: o servidor aplica o padrão"
            value={draft.cancelReceivable}
            onChange={(value) => edit({ cancelReceivable: value })}
            invalid={error?.fieldId === CANCEL_ID}
            describedBy={errorId}
          />
          <TextAreaField
            id={REASON_ID}
            label="Motivo do ajuste"
            value={draft.reason}
            maxLength={MAX_REASON}
            onChange={(value) => edit({ reason: value })}
            invalid={error?.fieldId === REASON_ID}
            describedBy={errorId}
            hint={`${draft.reason.length} de ${MAX_REASON} caracteres. Fica no histórico da venda.`}
          />
        </>
      }
      error={error}
      onSubmit={submit}
      onRetryReview={() => onRequestReview(draft)}
      onCancel={onCancel}
      review={review}
      stale={stale}
      operation={operation}
      onConfirm={onConfirm}
      onReloadBase={onReloadSale}
      labels={{
        request: 'Revisar efeitos',
        confirm: copy.confirm,
        loading: 'Calculando os efeitos do ajuste…',
        reviewTitle: 'Revisão do ajuste',
        baseNoun: 'A venda',
        baseOf: 'da venda',
      }}
    />
  )
}
