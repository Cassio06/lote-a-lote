/**
 * Faixa de reconciliação do descarte, no nível da seção de Estoque: aparece em qualquer tela enquanto
 * houver uma tentativa sem resposta confirmada e oferece verificar, reenviar a MESMA tentativa (mesma
 * chave) e cancelar. Também mostra o resultado da última gravação.
 */
import { useEffect, useRef } from 'react'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, CheckCircleIcon } from '../Icons'
import { describeDisposalAttemptFacts } from './adjustmentPendingFormat'
import type { DisposalCommandController, DisposalSnapshot } from './disposalCommandController'
import { ReconciliationPanel } from './ReconciliationPanel'

export interface PendingDisposalPanelProps {
  readonly snapshot: DisposalSnapshot
  readonly controller: DisposalCommandController
  /** Unidade aberta agora, para não oferecer "Abrir unidade" sobre a mesma tela. */
  readonly viewedItemId: string | null
  readonly onOpenItem: (itemId: string) => void
  /** Chamado depois de dispensar o aviso, para o anfitrião devolver o foco. */
  readonly onResolutionDismissed?: () => void
}

export function PendingDisposalPanel({ snapshot, controller, viewedItemId, onOpenItem, onResolutionDismissed }: PendingDisposalPanelProps) {
  const { marker, resolution } = snapshot
  const resolutionRef = useRef<HTMLDivElement>(null)
  const seenResolutionId = useRef(resolution?.id ?? null)

  useEffect(() => {
    const id = resolution?.id ?? null
    if (seenResolutionId.current !== id) {
      seenResolutionId.current = id
      if (id !== null) resolutionRef.current?.focus()
    }
  }, [resolution])

  const showPending = marker !== null && snapshot.activity !== 'submitting'
  return (
    <>
      {showPending ? (
        <div className="flex min-w-0 flex-col gap-2">
          <ReconciliationPanel
            operationLabel="Descarte"
            startedAt={marker.startedAt}
            activity={snapshot.activity}
            detail={snapshot.detail ?? undefined}
            facts={describeDisposalAttemptFacts(snapshot.attempt)}
            onCheck={() => void controller.check()}
            onResend={snapshot.attempt ? () => void controller.resend() : undefined}
            onAbandon={() => void controller.abandon()}
          />
          {marker.itemId !== viewedItemId ? (
            <button type="button" onClick={() => onOpenItem(marker.itemId)} className={`${SECONDARY_BUTTON} self-start`}>
              Abrir a unidade desta tentativa
            </button>
          ) : null}
        </div>
      ) : null}

      {resolution ? (
        <div
          ref={resolutionRef}
          tabIndex={-1}
          role={resolution.tone === 'error' ? 'alert' : 'status'}
          className={`flex flex-wrap items-start gap-2.5 rounded-xl p-3.5 text-sm leading-relaxed ${
            resolution.tone === 'success' ? 'hm-badge-gain' : resolution.tone === 'info' ? 'hm-badge-action' : 'hm-badge-attention'
          }`}
        >
          {resolution.tone === 'success' ? (
            <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <span className="min-w-0 flex-1 basis-48 break-words">
            <strong className="font-bold">Descarte: </strong>
            {resolution.message}
          </span>
          {resolution.itemId !== viewedItemId ? (
            <button type="button" onClick={() => onOpenItem(resolution.itemId)} className={SECONDARY_BUTTON}>
              Abrir unidade
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              controller.dismissResolution()
              onResolutionDismissed?.()
            }}
            className={SECONDARY_BUTTON}
          >
            Fechar aviso
          </button>
        </div>
      ) : null}
    </>
  )
}
