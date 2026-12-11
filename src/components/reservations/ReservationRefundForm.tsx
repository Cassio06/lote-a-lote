import { useState, type FormEvent } from 'react'
import {
  formatBrlCents,
  formatCentsForInput,
  formatIsoDatePtBr,
  generateIdempotencyKey,
  parseBrlInputToCents,
} from '../../domain/acquisitions'
import type { PaymentMethod } from '../../domain/finance'
import type { ReservationPaymentItem } from '../../reservations/types'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ActionShell, ReviewStep } from './ActionShell'
import type { ReservationAttempt } from './pendingReservationController'
import { describeMethod, isIsoDate } from './reservationFormat'
import type { ReservationActionProps } from './ReservationPaymentForm'
import { FACTS_GRID, Fact, FormError, PaymentMethodField, TextField } from './reservationUi'
import { useReview } from './useReview'

type RefundAttempt = Extract<ReservationAttempt, { commandType: 'record_reservation_refund' }>

export function ReservationRefundForm({
  companyId,
  detail,
  payment,
  controller,
  snapshot,
  outdated,
  onClose,
}: ReservationActionProps & { readonly payment: ReservationPaymentItem }) {
  const { reservation, businessDate } = detail
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState<string | null>(null)
  const [method, setMethod] = useState<PaymentMethod | ''>(payment.paymentMethod ?? '')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<{ field: 'amount' | 'date'; message: string } | null>(null)
  const { review, setReview, headingRef, edit } = useReview<RefundAttempt>(
    snapshot.revision,
    'refund-amount',
  )

  const locked = snapshot.marker !== null
  const origin = `Recebimento de ${formatBrlCents(payment.amountCents)} em ${formatIsoDatePtBr(payment.effectiveDate)}`

  function reject(field: 'amount' | 'date', message: string) {
    setError({ field, message })
    document.getElementById(`refund-${field}`)?.focus()
  }

  function handleReview(event: FormEvent) {
    event.preventDefault()
    if (locked || outdated) return
    controller.dismissResolution()
    setError(null)

    const parsed = parseBrlInputToCents(amount)
    if (!parsed.ok || parsed.value === null || parsed.value <= 0) {
      reject('amount', 'Informe um valor positivo em reais (ex.: 200,00).')
      return
    }
    if (parsed.value > payment.refundableRemainingCents) {
      reject(
        'amount',
        `O valor excede o que ainda pode ser devolvido deste recebimento (${formatBrlCents(payment.refundableRemainingCents)}).`,
      )
      return
    }
    const effectiveDate = date ?? businessDate
    if (!isIsoDate(effectiveDate) || effectiveDate > businessDate) {
      reject('date', `Informe a data em que o valor saiu, até ${formatIsoDatePtBr(businessDate)}.`)
      return
    }

    setReview({
      commandType: 'record_reservation_refund',
      payload: {
        companyId,
        idempotencyKey: generateIdempotencyKey('neg01-refund'),
        reservationId: reservation.id,
        expectedVersion: reservation.version,
        paymentId: payment.id,
        amountCents: parsed.value,
        effectiveDate,
        paymentMethod: method || null,
        reason: reason.trim() || null,
      },
    })
  }

  return (
    <ActionShell
      id="titulo-registrar-devolucao"
      title="Registrar devolução"
      note={`${origin} · ainda devolvível: ${formatBrlCents(payment.refundableRemainingCents)}. Registre somente o que já saiu do caixa.`}
      locked={locked}
      onClose={onClose}
    >
      {review ? (
        <ReviewStep
          headingRef={headingRef}
          stale={reservation.version !== review.payload.expectedVersion}
          disabled={outdated}
          confirmLabel="Confirmar devolução"
          onEdit={edit}
          onConfirm={() => controller.submit(review)}
        >
          <dl className={FACTS_GRID}>
            <Fact label="Saída do caixa" value={formatBrlCents(review.payload.amountCents)} />
            <Fact
              label="Data efetiva / meio"
              value={formatIsoDatePtBr(review.payload.effectiveDate)}
              note={describeMethod(review.payload.paymentMethod)}
            />
            <Fact label="Vinculada a" value={origin} />
            <Fact label="Motivo" value={review.payload.reason ?? 'Não informado'} />
          </dl>
        </ReviewStep>
      ) : (
        <form noValidate onSubmit={handleReview} className="flex flex-col gap-4">
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex min-w-0 items-end gap-2">
              <div className="min-w-0 flex-1">
                <TextField
                  id="refund-amount"
                  label="Valor devolvido (R$)"
                  inputMode="decimal"
                  value={amount}
                  onChange={(value) => {
                    setAmount(value)
                    setError(null)
                  }}
                  invalid={error?.field === 'amount'}
                  describedBy="refund-error"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setAmount(formatCentsForInput(payment.refundableRemainingCents))
                  setError(null)
                }}
                className={`${SECONDARY_BUTTON} shrink-0`}
              >
                Valor total
              </button>
            </div>
            <TextField
              id="refund-date"
              label="Data em que saiu"
              type="date"
              max={businessDate}
              value={date ?? businessDate}
              onChange={(value) => {
                setDate(value)
                setError(null)
              }}
              invalid={error?.field === 'date'}
              describedBy="refund-error"
            />
            <PaymentMethodField id="refund-method" value={method} onChange={setMethod} />
            <TextField
              id="refund-reason"
              label="Motivo (opcional)"
              maxLength={240}
              value={reason}
              onChange={setReason}
            />
          </div>
          <FormError id="refund-error" message={error?.message ?? null} />
          <div className="flex justify-end">
            <button type="submit" disabled={outdated} className={PRIMARY_BUTTON}>
              Revisar devolução
            </button>
          </div>
        </form>
      )}
    </ActionShell>
  )
}
