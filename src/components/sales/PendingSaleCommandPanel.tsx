import { CancelAttemptButton } from '../ui/ConfirmDialog'
import { useEffect, useRef } from 'react'
import { formatBrlCents, formatIsoDatePtBr, formatTimestampPtBr } from '../../domain/acquisitions'
import { parseMoneyCents } from '../../domain/contracts'
import type { SaleCommandType } from '../../sales/types'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, RefreshIcon } from '../Icons'
import { describeMethod, plural } from '../reservations/reservationFormat'
import { FACTS_GRID, Fact } from '../reservations/reservationUi'
import type { PendingSaleController, PendingSaleSnapshot, SaleAttempt } from './pendingSaleController'

const COMMAND_COPY: Record<
  SaleCommandType,
  { readonly title: string; readonly sending: string; readonly resend: string }
> = {
  correct_sale_invoice: {
    title: 'Correção da nota fiscal',
    sending: 'Enviando correção da nota fiscal',
    resend: 'Reenviar a mesma correção',
  },
  record_sale_warranty: {
    title: 'Garantia da venda',
    sending: 'Enviando registro de garantia',
    resend: 'Reenviar mesmo registro',
  },
  confirm_sale: {
    title: 'Confirmação de venda',
    sending: 'Enviando venda',
    resend: 'Reenviar mesma venda',
  },
  record_sale_receipt: {
    title: 'Recebimento de venda',
    sending: 'Enviando recebimento',
    resend: 'Reenviar mesmo recebimento',
  },
  record_sale_charge_settlement: {
    title: 'Pagamento de taxa ou frete',
    sending: 'Enviando pagamento',
    resend: 'Reenviar o mesmo pagamento',
  },
}

function AttemptPreview({ attempt }: { readonly attempt: SaleAttempt }) {
  switch (attempt.commandType) {
    case 'correct_sale_invoice':
      return <p>Nota fiscal emitida: {attempt.payload.invoiceIssued ? 'Sim' : 'Não'}.</p>
    case 'record_sale_warranty': {
      const event = attempt.payload.event
      return <p className="break-words">{event.action === 'open' ? event.problem :
        event.action === 'close' ? event.outcome : 'Alteração de cobertura'}</p>
    }
    case 'confirm_sale': {
      const { payload, unitLabels, chargedAmountCents } = attempt
      const receipt = payload.initialReceipt
      return (
        <dl className={FACTS_GRID}>
          <Fact
            label="Unidades"
            value={plural(payload.items.length, 'unidade', 'unidades')}
            note={unitLabels.join(', ')}
          />
          <Fact label="Valor cobrado" value={formatBrlCents(chargedAmountCents)} />
          <Fact label="Entrega" value={formatIsoDatePtBr(payload.deliveryDate)} />
          <Fact label="Nota fiscal emitida" value={payload.invoiceIssued ? 'Sim' : 'Não'} />
          <Fact
            label="Recebimento inicial"
            value={receipt ? formatBrlCents(receipt.grossAmountCents) : 'Nenhum'}
            note={receipt ? formatIsoDatePtBr(receipt.effectiveDate) : undefined}
          />
        </dl>
      )
    }
    case 'record_sale_receipt': {
      const { payload } = attempt
      return (
        <dl className={FACTS_GRID}>
          <Fact label="Valor pago pelo cliente" value={formatBrlCents(payload.grossAmountCents)} />
          <Fact
            label="Taxa e frete descontados do pagamento"
            value={formatBrlCents(
              parseMoneyCents((payload.withheldFeeCents ?? 0) + (payload.withheldFreightCents ?? 0)),
            )}
          />
          <Fact
            label="Data efetiva / meio"
            value={formatIsoDatePtBr(payload.effectiveDate)}
            note={describeMethod(payload.paymentMethod)}
          />
        </dl>
      )
    }
    case 'record_sale_charge_settlement': {
      const { payload } = attempt
      return (
        <dl className={FACTS_GRID}>
          <Fact label="Saída pretendida do caixa" value={formatBrlCents(payload.amountCents)} />
          <Fact
            label="Data efetiva / meio"
            value={formatIsoDatePtBr(payload.effectiveDate)}
            note={describeMethod(payload.paymentMethod)}
          />
        </dl>
      )
    }
  }
}

interface PendingSaleCommandPanelProps {
  readonly snapshot: PendingSaleSnapshot
  readonly controller: PendingSaleController
  readonly viewedSaleId: string | null
  readonly onOpenSale: (saleId: string) => void
  readonly onOpenReservation?: (reservationId: string) => void
}

export function PendingSaleCommandPanel({
  snapshot,
  controller,
  viewedSaleId,
  onOpenSale,
  onOpenReservation,
}: PendingSaleCommandPanelProps) {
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
  const saleId = marker.saleId ?? null
  const reservationId = marker.reservationId ?? null

  return (
    <section
      aria-labelledby="titulo-venda-pendente"
      aria-busy={busy}
      className="flex flex-col gap-3 rounded-2xl border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] p-4 sm:p-5"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]" />
        <div className="min-w-0">
          <h2
            id="titulo-venda-pendente"
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-bold text-[var(--hm-text)]"
          >
            {sendingFirstTime ? copy.sending : 'Confirmação pendente'}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
            {copy.title} · tentativa de {formatTimestampPtBr(marker.startedAt)}
            {viewedSaleId !== null && saleId !== null && saleId !== viewedSaleId
              ? ' · não é a venda aberta abaixo'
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
        Novas operações de venda desta empresa ficam bloqueadas até uma resposta definitiva.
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
        {saleId && saleId !== viewedSaleId ? (
          <button type="button" onClick={() => onOpenSale(saleId)} className={SECONDARY_BUTTON}>
            Abrir venda da tentativa
          </button>
        ) : null}
        {reservationId && onOpenReservation ? (
          <button type="button" onClick={() => onOpenReservation(reservationId)} className={SECONDARY_BUTTON}>
            Abrir reserva da tentativa
          </button>
        ) : null}
      </div>
    </section>
  )
}
