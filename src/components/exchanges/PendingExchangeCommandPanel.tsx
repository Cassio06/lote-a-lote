import { useEffect, useRef, useState } from 'react'
import { formatBrlCents, formatIsoDatePtBr, formatTimestampPtBr } from '../../domain/acquisitions'
import { ATTENTION_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, RefreshIcon } from '../Icons'
import { FACTS_GRID, Fact } from '../reservations/reservationUi'
import type {
  ExchangeAttempt,
  PendingExchangeController,
  PendingExchangeSnapshot,
} from './pendingExchangeController'

function AttemptPreview({ attempt }: { readonly attempt: ExchangeAttempt }) {
  const { payload } = attempt
  const boot = payload.boot
  return (
    <dl className={FACTS_GRID}>
      <Fact
        label="Entregues"
        value={`${payload.deliveredItems.length} ${payload.deliveredItems.length === 1 ? 'unidade' : 'unidades'}`}
        note={attempt.deliveredLabels.join(', ')}
      />
      <Fact
        label="Recebidas"
        value={`${payload.receivedItems.length} ${payload.receivedItems.length === 1 ? 'unidade' : 'unidades'}`}
        note={attempt.receivedLabels.join(', ')}
      />
      <Fact label="Data da troca" value={formatIsoDatePtBr(payload.exchangeDate)} />
      <Fact
        label="Volta recebida"
        value={boot.kind === 'received_now' ? formatBrlCents(boot.amountCents) : 'Sem volta'}
        note={
          boot.kind === 'received_now'
            ? `Entra no caixa em ${formatIsoDatePtBr(boot.effectiveDate)}`
            : undefined
        }
      />
      <Fact label="Custo de origem" value={formatBrlCents(attempt.originCostBasisTotalCents)} />
      <Fact label="Custo carregado" value={formatBrlCents(attempt.carriedCostBasisTotalCents)} />
    </dl>
  )
}

interface PendingExchangeCommandPanelProps {
  readonly snapshot: PendingExchangeSnapshot
  readonly controller: PendingExchangeController
  readonly onOpenExchange: (exchangeId: string) => void
}

export function PendingExchangeCommandPanel({
  snapshot,
  controller,
  onOpenExchange,
}: PendingExchangeCommandPanelProps) {
  const { marker, attempt, activity, detail, attention } = snapshot
  const headingRef = useRef<HTMLHeadingElement>(null)
  const abandonRef = useRef<HTMLButtonElement>(null)
  const keepRef = useRef<HTMLButtonElement>(null)
  const seenAttention = useRef(attention)
  const [confirmingAbandon, setConfirmingAbandon] = useState(false)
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

  useEffect(() => {
    if (confirmingAbandon) {
      keepRef.current?.focus()
    }
  }, [confirmingAbandon])

  if (!marker) {
    return null
  }

  const busy = activity !== 'idle'
  const exchangeId = marker.exchangeId ?? null

  function closeAbandon() {
    setConfirmingAbandon(false)
    // O foco volta ao gatilho assim que ele reaparece.
    requestAnimationFrame(() => abandonRef.current?.focus())
  }

  return (
    <section
      aria-labelledby="titulo-troca-pendente"
      aria-busy={busy}
      className="flex flex-col gap-3 rounded-2xl border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] p-4 sm:p-5"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]" />
        <div className="min-w-0">
          <h2
            id="titulo-troca-pendente"
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-bold text-[var(--hm-text)]"
          >
            {sendingFirstTime ? 'Enviando troca' : 'Confirmação pendente'}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
            Confirmação de troca · tentativa de {formatTimestampPtBr(marker.startedAt)}
          </p>
        </div>
      </div>

      {attempt ? (
        <AttemptPreview attempt={attempt} />
      ) : (
        <p className="hm-surface-subtle rounded-xl p-3 text-sm text-[var(--hm-text-secondary)]">
          <strong className="text-[var(--hm-text)]">Prévia indisponível.</strong> Os dados desta
          tentativa não estão mais na memória (por exemplo, após recarregar a página). O navegador
          guarda só a identificação dela, por isso não há reenvio: verifique no servidor ou cancele a
          tentativa.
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
        Novas confirmações de troca desta empresa ficam bloqueadas até uma resposta definitiva.
        {activity === 'idle'
          ? ' Verificar apenas consulta; cancelar a tentativa impede que ela grave depois.'
          : ''}
      </p>

      {confirmingAbandon && activity === 'idle' ? (
        <div
          role="group"
          aria-label="Confirmar cancelamento da tentativa"
          className="hm-badge-attention flex flex-col gap-2 rounded-xl p-3.5 text-sm"
        >
          <p className="font-semibold">Cancelar a tentativa anterior?</p>
          <p>
            O servidor registra o cancelamento: se a troca ainda não tiver sido gravada, ela não
            poderá mais gravar com esta chave. Se já tiver sido gravada, o recibo é recuperado e
            nada é desfeito. Depois disso, você pode revisar e confirmar de novo.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              ref={keepRef}
              onClick={closeAbandon}
              className={SECONDARY_BUTTON}
            >
              Manter pendente
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmingAbandon(false)
                void controller.abandon()
              }}
              className={ATTENTION_BUTTON}
            >
              Cancelar tentativa agora
            </button>
          </div>
        </div>
      ) : null}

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
                Reenviar mesma troca
              </button>
            ) : null}
            {!confirmingAbandon ? (
              <button
                type="button"
                ref={abandonRef}
                disabled={busy}
                onClick={() => setConfirmingAbandon(true)}
                className={ATTENTION_BUTTON}
              >
                Cancelar tentativa anterior
              </button>
            ) : null}
          </>
        ) : null}
        {exchangeId ? (
          <button type="button" onClick={() => onOpenExchange(exchangeId)} className={SECONDARY_BUTTON}>
            Abrir troca da tentativa
          </button>
        ) : null}
      </div>
    </section>
  )
}
