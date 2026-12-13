import { useState } from 'react'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useEffect, useRef } from 'react'
import { formatTimestampPtBr } from '../../domain/acquisitions'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, RefreshIcon } from '../Icons'
import { FACTS_GRID, Fact } from '../reservations/reservationUi'
import type { ReconciliationActivity, ReconciliationFactView } from './adjustmentTypes'

export interface ReconciliationPanelProps {
  /** Nome da operação, por exemplo "Estorno gerencial" ou "Descarte". */
  readonly operationLabel: string
  readonly startedAt: string | null
  readonly activity: ReconciliationActivity
  /** Resultado da última consulta; sem ele, o texto padrão explica o que fazer. */
  readonly detail?: string
  /** Resumo da tentativa mantida em memória; ausente após recarregar a página. */
  readonly facts?: readonly ReconciliationFactView[]
  readonly onCheck: () => void
  /** Reenvio da mesma tentativa; só oferecido quando a prévia ainda existe. */
  readonly onResend?: () => void
  readonly onAbandon: () => void
}

const ACTIVITY_TEXT: Record<Exclude<ReconciliationActivity, 'idle'>, string> = {
  checking: 'Consultando o servidor…',
  resending: 'Reenviando a mesma tentativa…',
  abandoning: 'Cancelando a tentativa…',
}

export function ReconciliationPanel({
  operationLabel,
  startedAt,
  activity,
  detail,
  facts,
  onCheck,
  onResend,
  onAbandon,
}: ReconciliationPanelProps) {
  const [confirmation, setConfirmation] = useState<boolean>(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const busy = activity !== 'idle'

  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  return (
    <section
      aria-labelledby="ajuste-pendente-titulo"
      aria-busy={busy}
      className="flex flex-col gap-3 rounded-2xl border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] p-4 sm:p-5"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]" />
        <div className="min-w-0">
          <h2 id="ajuste-pendente-titulo" ref={headingRef} tabIndex={-1} className="text-base font-bold text-[var(--hm-text)]">
            Confirmação pendente
          </h2>
          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
            {operationLabel}
            {startedAt ? ` · tentativa de ${formatTimestampPtBr(startedAt)}` : ''}
          </p>
        </div>
      </div>

      {facts && facts.length > 0 ? (
        <dl className={FACTS_GRID}>
          {facts.map((fact) => (
            <Fact key={fact.label} label={fact.label} value={fact.value} note={fact.note} />
          ))}
        </dl>
      ) : (
        <p className="hm-surface-subtle rounded-xl p-3 text-sm text-[var(--hm-text-secondary)]">
          <strong className="text-[var(--hm-text)]">Prévia indisponível.</strong> Os dados desta tentativa não estão mais na memória
          (por exemplo, após recarregar a página). Por isso não há reenvio: consulte o servidor ou cancele a tentativa.
        </p>
      )}

      <p role="status" className="text-sm font-semibold text-[var(--hm-attention)]">
        {activity === 'idle' ? (detail ?? 'Ainda não há resultado definitivo desta tentativa.') : ACTIVITY_TEXT[activity]}
      </p>

      <p className="text-xs text-[var(--hm-text-secondary)] sm:text-sm">
        Novas operações de ajuste ficam bloqueadas até uma resposta definitiva. Verificar só consulta; cancelar a tentativa impede
        que ela grave depois.
      </p>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap [&>button]:w-full sm:[&>button]:w-auto">
        <button type="button" disabled={busy} onClick={onCheck} className={PRIMARY_BUTTON}>
          <RefreshIcon className="h-4 w-4 shrink-0" />
          <span>Verificar no servidor</span>
        </button>
        {onResend ? (
          <button type="button" disabled={busy} onClick={onResend} className={SECONDARY_BUTTON}>
            Reenviar mesma tentativa
          </button>
        ) : null}
        <>
          <button type="button" disabled={busy} onClick={() => setConfirmation(true)} className={SECONDARY_BUTTON}>
            Cancelar tentativa anterior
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
              onAbandon()
            }}
            onCancel={() => setConfirmation(false)}
          />
        </>
      </div>
    </section>
  )
}
