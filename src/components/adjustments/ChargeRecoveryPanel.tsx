import { useState } from 'react'
import { formatBrlCents, parseBrlInputToCents } from '../../domain/acquisitions'
import type { PaymentMethod } from '../../domain/finance'
import { FIELD, FIELD_LABEL } from '../finance/financeStyles'
import { PaymentMethodField, TextField } from '../reservations/reservationUi'
import { CommandReviewShell, type FieldError } from './CommandReviewShell'
import { isRealIsoDate, sameChargeRecoveryDraft } from './adjustmentFormat'
import type {
  ChargeRecoveryDraftView,
  ChargeRecoveryReviewView,
  OperationView,
  RecoverableChargeView,
  ReviewView,
} from './adjustmentTypes'
import { TextAreaField } from './adjustmentUi'

export interface ChargeRecoveryPanelProps {
  readonly saleLabel: string
  readonly charges: readonly RecoverableChargeView[]
  readonly businessDate: string
  readonly draft: ChargeRecoveryDraftView
  readonly onDraftChange: (draft: ChargeRecoveryDraftView) => void
  readonly review: ReviewView<ChargeRecoveryReviewView>
  readonly operation: OperationView
  readonly onRequestReview: (draft: ChargeRecoveryDraftView) => void
  readonly onConfirm: (review: ChargeRecoveryReviewView) => void
  readonly onCancel: () => void
  readonly onReloadSale?: () => void
}

const CHARGE_ID = 'recuperacao-encargo'
const AMOUNT_ID = 'recuperacao-valor'
const DATE_ID = 'recuperacao-data'
const REASON_ID = 'recuperacao-motivo'
const MAX_REASON = 240

function validateDraft(draft: ChargeRecoveryDraftView, charges: readonly RecoverableChargeView[], businessDate: string): FieldError | null {
  if (!charges.some((charge) => charge.chargeId === draft.chargeId)) {
    return { fieldId: CHARGE_ID, message: 'Escolha o encargo que foi recuperado.' }
  }
  const parsed = parseBrlInputToCents(draft.amount)
  if (!parsed.ok) return { fieldId: AMOUNT_ID, message: parsed.error }
  if (parsed.value === null || parsed.value <= 0) {
    return { fieldId: AMOUNT_ID, message: 'Informe o valor positivo que voltou ao caixa (ex.: 50,00).' }
  }
  if (!isRealIsoDate(draft.effectiveDate) || draft.effectiveDate > businessDate) {
    return { fieldId: DATE_ID, message: 'Informe a data do crédito recebido, sem datas futuras.' }
  }
  if (draft.reason.trim() === '') {
    return { fieldId: REASON_ID, message: 'Informe o motivo da recuperação.' }
  }
  return null
}

export function ChargeRecoveryPanel({
  saleLabel,
  charges,
  businessDate,
  draft,
  onDraftChange,
  review,
  operation,
  onRequestReview,
  onConfirm,
  onCancel,
  onReloadSale,
}: ChargeRecoveryPanelProps) {
  const [error, setError] = useState<FieldError | null>(null)
  const stale = review.status === 'ready' && !sameChargeRecoveryDraft(review.result.forDraft, draft)
  const errorId = 'recuperacao-erro'
  const selected = charges.find((charge) => charge.chargeId === draft.chargeId)

  function edit(patch: Partial<ChargeRecoveryDraftView>) {
    setError(null)
    onDraftChange({ ...draft, ...patch })
  }

  function submit() {
    const invalid = validateDraft(draft, charges, businessDate)
    setError(invalid)
    if (invalid) {
      document.getElementById(invalid.fieldId)?.focus()
      return
    }
    onRequestReview(draft)
  }

  return (
    <CommandReviewShell
      idPrefix="recuperacao"
      title={`Recuperação de taxa ou frete · ${saleLabel}`}
      note="Use só quando a taxa ou o frete foi creditado de volta e há como documentar. O sistema nunca presume essa devolução."
      legend="Encargo, crédito e documentação"
      fields={
        <>
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={CHARGE_ID} className={FIELD_LABEL}>
              Encargo recuperado
            </label>
            <select
              id={CHARGE_ID}
              value={draft.chargeId}
              onChange={(event) => edit({ chargeId: event.target.value })}
              aria-invalid={error?.fieldId === CHARGE_ID}
              aria-describedby={error?.fieldId === CHARGE_ID ? errorId : undefined}
              className={FIELD}
            >
              <option value="">Escolha o encargo…</option>
              {charges.map((charge) => (
                <option key={charge.chargeId} value={charge.chargeId}>
                  {charge.label}
                </option>
              ))}
            </select>
            {selected ? (
              <p className="text-xs text-[var(--hm-text-secondary)]">
                Ainda recuperável neste encargo: {formatBrlCents(selected.recoverableRemainingCents, 'não informado')}
              </p>
            ) : null}
          </div>
          <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2">
            <TextField
              id={DATE_ID}
              label="Data do crédito recebido"
              type="date"
              value={draft.effectiveDate}
              max={businessDate}
              onChange={(value) => edit({ effectiveDate: value })}
              invalid={error?.fieldId === DATE_ID}
              describedBy={errorId}
            />
            <TextField
              id={AMOUNT_ID}
              label="Valor recuperado (R$)"
              inputMode="decimal"
              placeholder="0,00"
              value={draft.amount}
              onChange={(value) => edit({ amount: value })}
              invalid={error?.fieldId === AMOUNT_ID}
              describedBy={errorId}
            />
          </div>
          <TextField
            id="recuperacao-referencia"
            label="Referência do crédito (opcional)"
            value={draft.creditReference}
            maxLength={120}
            onChange={(value) => edit({ creditReference: value })}
          />
          <PaymentMethodField
            id="recuperacao-meio"
            value={draft.paymentMethod as PaymentMethod | ''}
            onChange={(value) => edit({ paymentMethod: value })}
          />
          <TextAreaField
            id={REASON_ID}
            label="Motivo da recuperação"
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
        request: 'Revisar recuperação',
        confirm: 'Confirmar recuperação de encargo',
        loading: 'Calculando os efeitos da recuperação…',
        reviewTitle: 'Revisão da recuperação',
        baseNoun: 'A venda',
        baseOf: 'da venda',
      }}
    />
  )
}
