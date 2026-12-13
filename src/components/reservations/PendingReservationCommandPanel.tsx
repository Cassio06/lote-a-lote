import { CancelAttemptButton } from '../ui/ConfirmDialog'
import { useEffect, useRef } from 'react'
import { formatBrlCents, formatIsoDatePtBr, formatTimestampPtBr } from '../../domain/acquisitions'
import { RESERVATION_CLOSE_ACTION_LABELS } from '../../domain/reservations'
import type { ReservationCommandType } from '../../reservations/types'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, RefreshIcon } from '../Icons'
import type {
  PendingReservationController,
  PendingReservationSnapshot,
  ReservationAttempt,
} from './pendingReservationController'
import { describeMethod, plural } from './reservationFormat'
import { FACTS_GRID, Fact } from './reservationUi'

const COMMAND_COPY: Record<
  ReservationCommandType,
  { readonly title: string; readonly sending: string; readonly resend: string }
> = {
  create_reservation: {
    title: 'Criação de reserva',
    sending: 'Enviando reserva',
    resend: 'Reenviar mesma reserva',
  },
  record_reservation_payment: {
    title: 'Recebimento de reserva',
    sending: 'Enviando recebimento',
    resend: 'Reenviar mesmo recebimento',
  },
  record_reservation_refund: {
    title: 'Devolução de sinal',
    sending: 'Enviando devolução',
    resend: 'Reenviar mesma devolução',
  },
  close_reservation: {
    title: 'Encerramento de reserva',
    sending: 'Enviando encerramento',
    resend: 'Reenviar mesmo encerramento',
  },
}

function AttemptPreview({ attempt }: { readonly attempt: ReservationAttempt }) {
  switch (attempt.commandType) {
    case 'create_reservation': {
      const { payload, unitLabels } = attempt
      const signal = payload.initialPayment
      return (
        <dl className={FACTS_GRID}>
          <Fact
            label="Unidades"
            value={plural(payload.items.length, 'unidade', 'unidades')}
            note={unitLabels.join(', ')}
          />
          <Fact label="Valor combinado" value={formatBrlCents(payload.agreedAmountCents)} />
          <Fact label="Válida até" value={formatIsoDatePtBr(payload.expiresOn)} />
          <Fact
            label="Entrada imediata no caixa"
            value={signal ? formatBrlCents(signal.amountCents) : 'Nenhuma'}
            note={signal ? formatIsoDatePtBr(signal.effectiveDate) : undefined}
          />
        </dl>
      )
    }
    case 'record_reservation_payment':
    case 'record_reservation_refund': {
      const { payload } = attempt
      return (
        <dl className={FACTS_GRID}>
          <Fact
            label={
              attempt.commandType === 'record_reservation_payment'
                ? 'Entrada pretendida no caixa'
                : 'Saída pretendida do caixa'
            }
            value={formatBrlCents(payload.amountCents)}
          />
          <Fact
            label="Data efetiva / meio"
            value={formatIsoDatePtBr(payload.effectiveDate)}
            note={describeMethod(payload.paymentMethod)}
          />
        </dl>
      )
    }
    case 'close_reservation': {
      const { payload } = attempt
      return (
        <dl className={FACTS_GRID}>
          <Fact label="Ação" value={RESERVATION_CLOSE_ACTION_LABELS[payload.action]} />
          <Fact label="Motivo" value={payload.reason} />
          <Fact
            label="Valor do sinal que ficou com a loja"
            value={payload.retainedAmountCents ? formatBrlCents(payload.retainedAmountCents) : 'Nenhuma'}
            note={payload.retentionReason ?? undefined}
          />
        </dl>
      )
    }
  }
}

interface PendingReservationCommandPanelProps {
  readonly snapshot: PendingReservationSnapshot
  readonly controller: PendingReservationController
  readonly viewedReservationId: string | null
  readonly onOpenReservation: (reservationId: string) => void
}

export function PendingReservationCommandPanel({
  snapshot,
  controller,
  viewedReservationId,
  onOpenReservation,
}: PendingReservationCommandPanelProps) {
  const { marker, attempt, activity, detail, attention } = snapshot
  const headingRef = useRef<HTMLHeadingElement>(null)
  const seenAttention = useRef(attention)
  const hasMarker = marker !== null
  const sendingFirstTime = activity === 'submitting'

  // Leva o foco ao painel quando a pessoa acabou de confirmar ou recebeu um resultado sem desfecho.
  useEffect(() => {
    if (hasMarker && sendingFirstTime) {
      headingRef.current?.focus()
    }
  }, [hasMarker, sendingFirstTime])

  useEffect(() => {
    if (seenAttention.current !== attention) {
      seenAttention.current = attention
      headingRef.current?.focus()
    }
  }, [attention])

  if (!marker) {
    return null
  }

  const busy = activity !== 'idle'
  const copy = COMMAND_COPY[marker.commandType]
  const targetId = marker.reservationId ?? null

  return (
    <section
      aria-labelledby="titulo-reserva-pendente"
      aria-busy={busy}
      className="flex flex-col gap-3 rounded-2xl border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] p-4 sm:p-5"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]" />
        <div className="min-w-0">
          <h2
            id="titulo-reserva-pendente"
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-bold text-[var(--hm-text)]"
          >
            {sendingFirstTime ? copy.sending : 'Confirmação pendente'}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
            {copy.title} · tentativa de {formatTimestampPtBr(marker.startedAt)}
            {viewedReservationId !== null && targetId !== viewedReservationId
              ? ' · não é a reserva aberta abaixo'
              : ''}
          </p>
        </div>
      </div>

      {attempt ? (
        <AttemptPreview attempt={attempt} />
      ) : (
        <p className="hm-surface-subtle rounded-xl p-3 text-sm text-[var(--hm-text-secondary)]">
          <strong className="text-[var(--hm-text)]">Prévia indisponível.</strong> Os dados desta
          tentativa não estão mais na memória (por exemplo, após recarregar a página). O navegador
          guarda só a identificação dela, por isso não há reenvio.
        </p>
      )}

      <p role="status" className="text-sm font-semibold text-[var(--hm-attention)]">
        {activity === 'submitting' ? 'Aguardando a resposta do servidor...' : null}
        {activity === 'resending' ? 'Reenviando a mesma tentativa...' : null}
        {activity === 'checking' ? 'Consultando o servidor...' : null}
        {activity === 'abandoning' ? 'Cancelando a tentativa...' : null}
        {activity === 'idle' ? (detail ?? 'Ainda não há resultado definitivo desta tentativa.') : null}
      </p>

      <p className="text-xs text-[var(--hm-text-secondary)] sm:text-sm">
        Novas operações de reserva desta empresa ficam bloqueadas até uma resposta definitiva.
        {activity === 'idle'
          ? ' Verificar apenas consulta; cancelar a tentativa impede que ela grave depois.'
          : ''}
      </p>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {!sendingFirstTime ? (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void controller.check()}
              className={PRIMARY_BUTTON}
            >
              <RefreshIcon className="h-4 w-4 shrink-0" />
              <span>Verificar no servidor</span>
            </button>
            {attempt ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void controller.resend()}
                className={SECONDARY_BUTTON}
              >
                {copy.resend}
              </button>
            ) : null}
            <CancelAttemptButton
              disabled={busy}
              onConfirm={() => void controller.abandon()}
              className={SECONDARY_BUTTON}
            >
              Cancelar tentativa anterior
            </CancelAttemptButton>
          </>
        ) : null}
        {targetId && targetId !== viewedReservationId ? (
          <button type="button" onClick={() => onOpenReservation(targetId)} className={SECONDARY_BUTTON}>
            Abrir reserva da tentativa
          </button>
        ) : null}
      </div>
    </section>
  )
}
