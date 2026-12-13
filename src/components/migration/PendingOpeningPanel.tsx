import { useState } from 'react'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useEffect, useRef } from 'react'
import { formatTimestampPtBr } from '../../domain/acquisitions'
import { ATTENTION_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, RefreshIcon } from '../Icons'
import type { PendingOpeningController, PendingOpeningSnapshot } from './pendingOpeningController'

interface PendingOpeningPanelProps {
  readonly snapshot: PendingOpeningSnapshot
  readonly controller: PendingOpeningController
}

/**
 * Confirmação da abertura (MIG-03) com resultado incerto. Mostra a chave abreviada e as ações
 * manuais de reconciliação: verificar no servidor, reenviar com a mesma chave (só com o
 * conteúdo ainda em memória) e cancelar tentativa com tombstone. Nada acontece sozinho.
 */
export function PendingOpeningPanel({ snapshot, controller }: PendingOpeningPanelProps) {
  const [confirmation, setConfirmation] = useState<boolean>(false)
  const { marker, attempt, activity, detail, attention } = snapshot
  const headingRef = useRef<HTMLHeadingElement>(null)
  const seenAttention = useRef(attention)
  const hasMarker = marker !== null
  const sendingFirstTime = activity === 'submitting'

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

  return (
    <section
      aria-labelledby="titulo-confirmacao-abertura-pendente"
      aria-busy={busy}
      className="flex min-w-0 flex-col gap-3 rounded-2xl border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] p-4 sm:p-5"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]" aria-hidden="true" />
        <div className="min-w-0">
          <h2
            id="titulo-confirmacao-abertura-pendente"
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-bold text-[var(--hm-text)] outline-offset-4"
          >
            {sendingFirstTime ? 'Confirmando a abertura da empresa' : 'Confirmação da abertura pendente'}
          </h2>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
            Tentativa de {formatTimestampPtBr(marker.startedAt)} · chave{' '}
            <span className="font-mono">{marker.idempotencyKey.slice(0, 8)}</span>
          </p>
        </div>
      </div>

      {attempt ? (
        <dl className="grid min-w-0 grid-cols-2 gap-3 tabular-nums sm:grid-cols-4">
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Data de referência</dt>
            <dd className="text-sm font-bold text-[var(--hm-text)]">{attempt.referenceDate}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Unidades a criar</dt>
            <dd className="text-sm font-bold text-[var(--hm-text)]">{attempt.unitsToCreateCount}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Unidades vinculadas</dt>
            <dd className="text-sm font-bold text-[var(--hm-text)]">{attempt.linkedUnitsCount}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-[var(--hm-text-muted)]">Em revisão</dt>
            <dd className="text-sm font-bold text-[var(--hm-text)]">{attempt.keptInReviewCount}</dd>
          </div>
        </dl>
      ) : (
        <p className="hm-surface-subtle rounded-xl p-3 text-sm text-[var(--hm-text-secondary)]">
          <strong className="text-[var(--hm-text)]">Conteúdo indisponível.</strong> Os dados desta tentativa de abertura não
          estão mais na memória (por exemplo, após recarregar a página). O navegador guarda só a identificação opaca dela,
          sem itens ou saldos, por isso não há reenvio: só é possível verificar ou cancelar.
        </p>
      )}

      <p role="status" className="text-sm font-semibold text-[var(--hm-attention)]">
        {activity === 'submitting' ? 'Aguardando a resposta do servidor...' : null}
        {activity === 'resending' ? 'Reenviando a mesma abertura com a mesma chave...' : null}
        {activity === 'checking' ? 'Consultando a abertura no servidor...' : null}
        {activity === 'abandoning' ? 'Cancelando a tentativa de abertura...' : null}
        {activity === 'idle' ? (detail ?? 'Ainda não há resultado definitivo desta tentativa de abertura.') : null}
      </p>

      <p className="text-xs text-[var(--hm-text-secondary)] sm:text-sm">
        Novas confirmações da abertura ficam bloqueadas até uma resposta definitiva. Nada é reenviado sozinho.
        {activity === 'idle' ? ' Verificar apenas consulta; cancelar grava tombstone e impede uso posterior desta chave.' : ''}
      </p>

      {!sendingFirstTime ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <button type="button" disabled={busy} onClick={() => void controller.check()} className={PRIMARY_BUTTON}>
            <RefreshIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Verificar abertura no servidor</span>
          </button>
          {attempt ? (
            <button type="button" disabled={busy} onClick={() => void controller.resend()} className={SECONDARY_BUTTON}>
              Reenviar a mesma abertura
            </button>
          ) : null}
          <>
            <button type="button" disabled={busy} onClick={() => setConfirmation(true)} className={ATTENTION_BUTTON}>
              Cancelar tentativa da abertura
            </button>
            <ConfirmDialog
              open={confirmation}
              title="Cancelar esta tentativa?"
              description="Se ainda estiver pendente, a tentativa será cancelada de forma definitiva. Uma gravação já concluída será preservada."
              confirmLabel="Confirmar cancelamento"
              cancelLabel="Voltar"
              tone="danger"
              onConfirm={() => {
                setConfirmation(false)
                void controller.abandon()
              }}
              onCancel={() => setConfirmation(false)}
            />
          </>
        </div>
      ) : null}
    </section>
  )
}
