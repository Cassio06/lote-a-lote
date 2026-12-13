/**
 * Faixa de reconciliação dos comandos pós-venda, no nível da seção de Vendas: aparece em qualquer
 * tela enquanto houver uma tentativa sem resposta confirmada e oferece verificar, reenviar a MESMA
 * tentativa (mesma chave) e cancelar. Também mostra o resultado da última gravação.
 */
import { useEffect, useRef } from 'react'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, CheckCircleIcon } from '../Icons'
import type { AdjustmentCommandController, AdjustmentSnapshot } from './adjustmentCommandController'
import { ADJUSTMENT_COMMAND_LABELS, describeAttemptFacts } from './adjustmentPendingFormat'
import { ReconciliationPanel } from './ReconciliationPanel'

export interface PendingAdjustmentPanelProps {
  readonly snapshot: AdjustmentSnapshot
  readonly controller: AdjustmentCommandController
  /** Venda aberta agora, para não oferecer "Abrir venda" sobre a mesma tela. */
  readonly viewedSaleId: string | null
  readonly onOpenSale: (saleId: string) => void
  /** Chamado depois de dispensar o aviso, para o anfitrião devolver o foco. */
  readonly onResolutionDismissed?: () => void
}

export function PendingAdjustmentPanel({ snapshot, controller, viewedSaleId, onOpenSale, onResolutionDismissed }: PendingAdjustmentPanelProps) {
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
            operationLabel={ADJUSTMENT_COMMAND_LABELS[marker.commandType]}
            startedAt={marker.startedAt}
            activity={snapshot.activity}
            detail={snapshot.detail ?? undefined}
            facts={describeAttemptFacts(snapshot.attempt)}
            onCheck={() => void controller.check()}
            onResend={snapshot.attempt ? () => void controller.resend() : undefined}
            onAbandon={() => void controller.abandon()}
          />
          {marker.saleId !== viewedSaleId ? (
            <button type="button" onClick={() => onOpenSale(marker.saleId)} className={`${SECONDARY_BUTTON} self-start`}>
              Abrir a venda desta tentativa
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
            <strong className="font-bold">{ADJUSTMENT_COMMAND_LABELS[resolution.commandType]}: </strong>
            {resolution.message}
          </span>
          {resolution.saleId !== viewedSaleId ? (
            <button type="button" onClick={() => onOpenSale(resolution.saleId)} className={SECONDARY_BUTTON}>
              Abrir venda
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
