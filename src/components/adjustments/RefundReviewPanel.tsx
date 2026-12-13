import { useState } from 'react'
import { formatBrlCents, formatIsoDatePtBr, parseBrlInputToCents } from '../../domain/acquisitions'
import { FIELD, FIELD_LABEL } from '../finance/financeStyles'
import { PaymentMethodField, TextField } from '../reservations/reservationUi'
import type { PaymentMethod } from '../../domain/finance'
import { CommandReviewShell, type FieldError } from './CommandReviewShell'
import { isRealIsoDate, sameRefundDraft } from './adjustmentFormat'
import type { OperationView, RefundDraftView, RefundReviewView, RefundSourceView, ReviewView } from './adjustmentTypes'
import { TextAreaField } from './adjustmentUi'

export interface RefundReviewPanelProps {
  readonly saleLabel: string
  readonly sources: readonly RefundSourceView[]
  readonly businessDate: string
  readonly draft: RefundDraftView
  readonly onDraftChange: (draft: RefundDraftView) => void
  readonly review: ReviewView<RefundReviewView>
  readonly operation: OperationView
  readonly onRequestReview: (draft: RefundDraftView) => void
  readonly onConfirm: (review: RefundReviewView) => void
  readonly onCancel: () => void
  readonly onReloadSale?: () => void
}

const SOURCE_ID = 'reembolso-origem'
const AMOUNT_ID = 'reembolso-valor'
const DATE_ID = 'reembolso-data'
const REASON_ID = 'reembolso-motivo'
const MAX_REASON = 240

function validateDraft(draft: RefundDraftView, sources: readonly RefundSourceView[], businessDate: string): FieldError | null {
  if (!sources.some((source) => source.key === draft.sourceKey)) {
    return { fieldId: SOURCE_ID, message: 'Escolha a origem do dinheiro que foi devolvido.' }
  }
  const parsed = parseBrlInputToCents(draft.amount)
  if (!parsed.ok) return { fieldId: AMOUNT_ID, message: parsed.error }
  if (parsed.value === null || parsed.value <= 0) {
    return { fieldId: AMOUNT_ID, message: 'Informe o valor positivo que saiu do caixa (ex.: 500,00).' }
  }
  if (!isRealIsoDate(draft.effectiveDate) || draft.effectiveDate > businessDate) {
    return { fieldId: DATE_ID, message: 'Informe a data em que o dinheiro saiu, sem datas futuras.' }
  }
  if (draft.reason.trim() === '') {
    return { fieldId: REASON_ID, message: 'Informe o motivo do reembolso.' }
  }
  return null
}

export function RefundReviewPanel({
  saleLabel,
  sources,
  businessDate,
  draft,
  onDraftChange,
  review,
  operation,
  onRequestReview,
  onConfirm,
  onCancel,
  onReloadSale,
}: RefundReviewPanelProps) {
  const [error, setError] = useState<FieldError | null>(null)
  const stale = review.status === 'ready' && !sameRefundDraft(review.result.forDraft, draft)
  const errorId = 'reembolso-erro'

  function edit(patch: Partial<RefundDraftView>) {
    setError(null)
    onDraftChange({ ...draft, ...patch })
  }

  function submit() {
    const invalid = validateDraft(draft, sources, businessDate)
    setError(invalid)
    if (invalid) {
      document.getElementById(invalid.fieldId)?.focus()
      return
    }
    onRequestReview(draft)
  }

  const sourceNoteId = 'reembolso-origem-nota'
  const selected = sources.find((source) => source.key === draft.sourceKey)

  return (
    <CommandReviewShell
      idPrefix="reembolso"
      title={`Reembolso efetivo · ${saleLabel}`}
      note="Registre só dinheiro que saiu de fato, na data real e ligado à origem do pagamento. Reembolso não altera a venda nem recupera taxas."
      legend="Origem, data e valor"
      fields={
        <>
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={SOURCE_ID} className={FIELD_LABEL}>
              Origem do dinheiro devolvido
            </label>
            <select
              id={SOURCE_ID}
              value={draft.sourceKey}
              onChange={(event) => edit({ sourceKey: event.target.value })}
              aria-invalid={error?.fieldId === SOURCE_ID}
              aria-describedby={[error?.fieldId === SOURCE_ID ? errorId : null, selected ? sourceNoteId : null].filter(Boolean).join(' ') || undefined}
              className={FIELD}
            >
              <option value="">Escolha a origem…</option>
              {sources.map((source) => (
                <option key={source.key} value={source.key}>
                  {source.label}
                  {source.receivedOn ? ` · ${formatIsoDatePtBr(source.receivedOn)}` : ''}
                </option>
              ))}
            </select>
            {selected ? (
              <p id={sourceNoteId} className="text-xs text-[var(--hm-text-secondary)]">
                Ainda reembolsável nesta origem: {formatBrlCents(selected.refundableRemainingCents, 'não informado')}
              </p>
            ) : null}
          </div>
          <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2">
            <TextField
              id={DATE_ID}
              label="Data em que o dinheiro saiu"
              type="date"
              value={draft.effectiveDate}
              max={businessDate}
              onChange={(value) => edit({ effectiveDate: value })}
              invalid={error?.fieldId === DATE_ID}
              describedBy={errorId}
            />
            <TextField
              id={AMOUNT_ID}
              label="Valor devolvido (R$)"
              inputMode="decimal"
              placeholder="0,00"
              value={draft.amount}
              onChange={(value) => edit({ amount: value })}
              invalid={error?.fieldId === AMOUNT_ID}
              describedBy={errorId}
            />
          </div>
          <PaymentMethodField
            id="reembolso-meio"
            value={draft.paymentMethod as PaymentMethod | ''}
            onChange={(value) => edit({ paymentMethod: value })}
          />
          <TextAreaField
            id={REASON_ID}
            label="Motivo do reembolso"
            value={draft.reason}
            maxLength={MAX_REASON}
            onChange={(value) => edit({ reason: value })}
            invalid={error?.fieldId === REASON_ID}
            describedBy={errorId}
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
        request: 'Revisar reembolso',
        confirm: 'Confirmar reembolso efetivo',
        loading: 'Calculando os efeitos do reembolso…',
        reviewTitle: 'Revisão do reembolso',
        baseNoun: 'A venda',
        baseOf: 'da venda',
      }}
    />
  )
}
