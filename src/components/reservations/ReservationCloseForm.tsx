import { useState, type FormEvent } from 'react'
import { formatBrlCents, generateIdempotencyKey } from '../../domain/acquisitions'
import type { MoneyCents } from '../../domain/contracts'
import {
  RESERVATION_CLOSE_ACTION_LABELS,
  type ReservationCloseAction,
} from '../../domain/reservations'
import { PRIMARY_BUTTON } from '../finance/financeStyles'
import { ActionShell, ReviewStep } from './ActionShell'
import type { ReservationAttempt } from './pendingReservationController'
import { plural } from './reservationFormat'
import type { ReservationActionProps } from './ReservationPaymentForm'
import { FACTS_GRID, Fact, FormError, TextField } from './reservationUi'
import { useReview } from './useReview'

type CloseAttempt = Extract<ReservationAttempt, { commandType: 'close_reservation' }>

export function ReservationCloseForm({
  companyId,
  detail,
  controller,
  snapshot,
  outdated,
  onClose,
}: ReservationActionProps) {
  const { reservation, depositResolution, items } = detail
  const [reason, setReason] = useState('')
  const [retainedFor, setRetainedFor] = useState<MoneyCents | null>(null)
  const [retentionReason, setRetentionReason] = useState('')
  const [error, setError] = useState<{ fieldId: string; message: string } | null>(null)
  const { review, setReview, headingRef, edit } = useReview<CloseAttempt>(
    snapshot.revision,
    'close-reason',
  )

  const locked = snapshot.marker !== null
  const action: ReservationCloseAction = reservation.isExpiredPending ? 'expire' : 'cancel'
  const unsettled = depositResolution.unsettledBalanceCents
  const hasUnsettled = unsettled > 0
  // A confirmação vale para o valor mostrado: se o sinal mudar, precisa ser marcada de novo.
  const retain = hasUnsettled && retainedFor === unsettled
  const retentionOutdated = hasUnsettled && retainedFor !== null && retainedFor !== unsettled
  const unitCount = items.filter((item) => item.releasedAt === null).length

  function reject(fieldId: string, message: string) {
    setError({ fieldId, message })
    document.getElementById(fieldId)?.focus()
  }

  function handleReview(event: FormEvent) {
    event.preventDefault()
    if (locked || outdated) return
    controller.dismissResolution()
    setError(null)

    if (!reason.trim()) {
      reject('close-reason', 'Informe o motivo do encerramento.')
      return
    }
    if (hasUnsettled && !retain) {
      reject(
        'close-retain',
        `A liberação fica bloqueada enquanto o sinal não é tratado. Registre as devoluções ou confirme a retenção de ${formatBrlCents(unsettled)}.`,
      )
      return
    }
    if (hasUnsettled && !retentionReason.trim()) {
      reject('close-retention-reason', 'Informe o motivo da retenção.')
      return
    }

    setReview({
      commandType: 'close_reservation',
      payload: {
        companyId,
        idempotencyKey: generateIdempotencyKey('neg01-close'),
        reservationId: reservation.id,
        expectedVersion: reservation.version,
        action,
        reason: reason.trim(),
        retainedAmountCents: hasUnsettled ? unsettled : null,
        retentionReason: hasUnsettled ? retentionReason.trim() : null,
      },
    })
  }

  const label = RESERVATION_CLOSE_ACTION_LABELS[action]

  return (
    <ActionShell
      id="titulo-encerrar-reserva"
      title={label}
      note="Libera as unidades e conserva o histórico. Não gera movimento de caixa nem lucro."
      locked={locked}
      onClose={onClose}
    >
      {review ? (
        <ReviewStep
          headingRef={headingRef}
          stale={reservation.version !== review.payload.expectedVersion}
          disabled={outdated}
          confirmLabel={action === 'cancel' ? 'Confirmar cancelamento' : 'Confirmar encerramento'}
          onEdit={edit}
          onConfirm={() => controller.submit(review)}
        >
          <dl className={FACTS_GRID}>
            <Fact
              label="Unidades liberadas"
              value={plural(unitCount, 'unidade', 'unidades')}
              note="Deixam de estar reservadas por esta reserva"
            />
            <Fact
              label="Já devolvido ao cliente"
              value={formatBrlCents(reservation.totalRefundedCents)}
            />
            <Fact
              label="Valor do sinal que ficou com a loja"
              value={
                review.payload.retainedAmountCents
                  ? formatBrlCents(review.payload.retainedAmountCents)
                  : 'Nenhuma'
              }
              note={
                review.payload.retentionReason
                  ? `${review.payload.retentionReason} · permanece a entrada já registrada`
                  : undefined
              }
            />
            <Fact label="Motivo do encerramento" value={review.payload.reason} />
          </dl>
        </ReviewStep>
      ) : (
        <form noValidate onSubmit={handleReview} className="flex flex-col gap-4">
          <TextField
            id="close-reason"
            label="Motivo do encerramento"
            maxLength={240}
            value={reason}
            onChange={(value) => {
              setReason(value)
              setError(null)
            }}
            invalid={error?.fieldId === 'close-reason'}
            describedBy="close-error"
          />
          {hasUnsettled ? (
            <fieldset className="hm-badge-attention flex min-w-0 flex-col gap-3 rounded-xl p-3.5">
              <legend className="sr-only">Sinal pendente de tratamento</legend>
              <p className="text-sm font-semibold">
                Há {formatBrlCents(unsettled)} de sinal sem tratamento. Para devolver, feche esta área
                e use "Registrar devolução" no recebimento. Para ficar com o valor, confirme abaixo.
              </p>
              {retentionOutdated ? (
                <p role="status" className="text-sm font-semibold">
                  O sinal sem tratamento mudou. Confira o valor e confirme novamente.
                </p>
              ) : null}
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold">
                <input
                  id="close-retain"
                  type="checkbox"
                  checked={retain}
                  onChange={(event) => {
                    setRetainedFor(event.target.checked ? unsettled : null)
                    setError(null)
                  }}
                  className="h-5 w-5 shrink-0 accent-[var(--hm-action)]"
                />
                Confirmo a retenção de {formatBrlCents(unsettled)}
              </label>
              {retain ? (
                <TextField
                  id="close-retention-reason"
                  label="Motivo para ficar com parte do sinal"
                  maxLength={240}
                  value={retentionReason}
                  onChange={(value) => {
                    setRetentionReason(value)
                    setError(null)
                  }}
                  invalid={error?.fieldId === 'close-retention-reason'}
                  describedBy="close-error"
                />
              ) : null}
            </fieldset>
          ) : null}
          <FormError id="close-error" message={error?.message ?? null} />
          <div className="flex justify-end">
            <button type="submit" disabled={outdated} className={PRIMARY_BUTTON}>
              Revisar encerramento
            </button>
          </div>
        </form>
      )}
    </ActionShell>
  )
}
