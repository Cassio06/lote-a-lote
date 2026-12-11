import { useState, type FormEvent } from 'react'
import {
  formatBrlCents,
  formatCentsForInput,
  formatIsoDatePtBr,
  generateIdempotencyKey,
  parseBrlInputToCents,
} from '../../domain/acquisitions'
import type { PaymentMethod } from '../../domain/finance'
import {
  RESERVATION_PAYMENT_KIND_LABELS,
  type ReservationPaymentKind,
} from '../../domain/reservations'
import type { ReservationDetail } from '../../reservations/types'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ActionShell, ReviewStep } from './ActionShell'
import type {
  PendingReservationController,
  PendingReservationSnapshot,
  ReservationAttempt,
} from './pendingReservationController'
import { describeMethod, isIsoDate } from './reservationFormat'
import { FACTS_GRID, Fact, FormError, PaymentMethodField, TextField } from './reservationUi'
import { useReview } from './useReview'

type PaymentAttempt = Extract<ReservationAttempt, { commandType: 'record_reservation_payment' }>

export interface ReservationActionProps {
  readonly companyId: string
  readonly detail: ReservationDetail
  readonly controller: PendingReservationController
  readonly snapshot: PendingReservationSnapshot
  /** Dados em releitura ou com falha: não confirmar sobre eles. */
  readonly outdated: boolean
  readonly onClose: () => void
}

export function ReservationPaymentForm({
  companyId,
  detail,
  controller,
  snapshot,
  outdated,
  onClose,
}: ReservationActionProps) {
  const { reservation, businessDate, installments, payments } = detail
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState<string | null>(null)
  const [method, setMethod] = useState<PaymentMethod | ''>('pix')
  const [kind, setKind] = useState<ReservationPaymentKind>(
    payments.length === 0 ? 'deposit' : 'complement',
  )
  const [installmentId, setInstallmentId] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<{ field: 'amount' | 'date'; message: string } | null>(null)
  const { review, setReview, headingRef, edit } = useReview<PaymentAttempt>(
    snapshot.revision,
    'payment-amount',
  )

  const locked = snapshot.marker !== null
  const openInstallments = installments.filter(
    (item) => item.status !== 'cancelled' && item.remainingAmountCents > 0,
  )

  function reject(field: 'amount' | 'date', message: string) {
    setError({ field, message })
    document.getElementById(`payment-${field}`)?.focus()
  }

  function handleReview(event: FormEvent) {
    event.preventDefault()
    if (locked || outdated) return
    controller.dismissResolution()
    setError(null)

    const parsed = parseBrlInputToCents(amount)
    if (!parsed.ok || parsed.value === null || parsed.value <= 0) {
      reject('amount', 'Informe um valor positivo em reais (ex.: 500,00).')
      return
    }
    if (parsed.value > reservation.remainingAgreedCents) {
      reject(
        'amount',
        `O valor excede o saldo da reserva (${formatBrlCents(reservation.remainingAgreedCents)}).`,
      )
      return
    }
    const linked = openInstallments.find((item) => item.id === installmentId)
    if (linked && parsed.value > linked.remainingAmountCents) {
      reject(
        'amount',
        `O valor excede o saldo da previsão ${linked.sequenceNumber} (${formatBrlCents(linked.remainingAmountCents)}). Ajuste o valor ou o vínculo.`,
      )
      return
    }
    const effectiveDate = date ?? businessDate
    if (!isIsoDate(effectiveDate) || effectiveDate > businessDate) {
      reject('date', `Informe a data em que o valor entrou, até ${formatIsoDatePtBr(businessDate)}.`)
      return
    }

    setReview({
      commandType: 'record_reservation_payment',
      payload: {
        companyId,
        idempotencyKey: generateIdempotencyKey('neg01-pay'),
        reservationId: reservation.id,
        expectedVersion: reservation.version,
        amountCents: parsed.value,
        effectiveDate,
        paymentKind: kind,
        paymentMethod: method || null,
        installmentId: linked?.id ?? null,
        notes: notes.trim() || null,
      },
    })
  }

  const reviewedInstallment = installments.find(
    (item) => item.id === review?.payload.installmentId,
  )

  return (
    <ActionShell
      id="titulo-registrar-recebimento"
      title="Registrar recebimento"
      note="Gera uma única entrada no caixa, na data em que o valor entrou."
      locked={locked}
      onClose={onClose}
    >
      {review ? (
        <ReviewStep
          headingRef={headingRef}
          stale={reservation.version !== review.payload.expectedVersion}
          disabled={outdated}
          confirmLabel="Confirmar recebimento"
          onEdit={edit}
          onConfirm={() => controller.submit(review)}
        >
          <dl className={FACTS_GRID}>
            <Fact label="Entrada no caixa" value={formatBrlCents(review.payload.amountCents)} />
            <Fact
              label="Data efetiva / meio"
              value={formatIsoDatePtBr(review.payload.effectiveDate)}
              note={describeMethod(review.payload.paymentMethod)}
            />
            <Fact
              label="Tipo / previsão"
              value={RESERVATION_PAYMENT_KIND_LABELS[review.payload.paymentKind ?? 'complement']}
              note={
                reviewedInstallment
                  ? `Vinculado à previsão ${reviewedInstallment.sequenceNumber}`
                  : 'Sem vínculo com previsão'
              }
            />
            <Fact
              label="Saldo da reserva hoje"
              value={formatBrlCents(reservation.remainingAgreedCents)}
              note="O novo saldo é calculado ao confirmar"
            />
            <Fact label="Observações" value={review.payload.notes ?? 'Nenhuma'} />
          </dl>
        </ReviewStep>
      ) : (
        <form noValidate onSubmit={handleReview} className="flex flex-col gap-4">
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="flex min-w-0 items-end gap-2">
              <div className="min-w-0 flex-1">
                <TextField
                  id="payment-amount"
                  label="Valor recebido (R$)"
                  inputMode="decimal"
                  value={amount}
                  onChange={(value) => {
                    setAmount(value)
                    setError(null)
                  }}
                  invalid={error?.field === 'amount'}
                  describedBy="payment-error"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setAmount(formatCentsForInput(reservation.remainingAgreedCents))
                  setError(null)
                }}
                className={`${SECONDARY_BUTTON} shrink-0`}
              >
                Saldo total
              </button>
            </div>
            <TextField
              id="payment-date"
              label="Data em que entrou"
              type="date"
              max={businessDate}
              value={date ?? businessDate}
              onChange={(value) => {
                setDate(value)
                setError(null)
              }}
              invalid={error?.field === 'date'}
              describedBy="payment-error"
            />
            <PaymentMethodField id="payment-method" value={method} onChange={setMethod} />
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor="payment-kind" className={FIELD_LABEL}>
                Tipo
              </label>
              <select
                id="payment-kind"
                value={kind}
                onChange={(event) => setKind(event.target.value as ReservationPaymentKind)}
                className={FIELD}
              >
                <option value="deposit">{RESERVATION_PAYMENT_KIND_LABELS.deposit}</option>
                <option value="complement">{RESERVATION_PAYMENT_KIND_LABELS.complement}</option>
              </select>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor="payment-installment" className={FIELD_LABEL}>
                Vincular a uma previsão
              </label>
              <select
                id="payment-installment"
                value={installmentId}
                onChange={(event) => setInstallmentId(event.target.value)}
                className={FIELD}
              >
                <option value="">Não vincular</option>
                {openInstallments.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.sequenceNumber}. {formatIsoDatePtBr(item.dueDate)} · falta{' '}
                    {formatBrlCents(item.remainingAmountCents)}
                  </option>
                ))}
              </select>
            </div>
            <TextField
              id="payment-notes"
              label="Observações (opcional)"
              maxLength={240}
              value={notes}
              onChange={setNotes}
            />
          </div>
          <FormError id="payment-error" message={error?.message ?? null} />
          <div className="flex justify-end">
            <button type="submit" disabled={outdated} className={PRIMARY_BUTTON}>
              Revisar recebimento
            </button>
          </div>
        </form>
      )}
    </ActionShell>
  )
}
