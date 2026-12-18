import type { LotRecoveryState } from './useLotRecovery'
import { LOT_RECOVERY_LOADING, LOT_RECOVERY_MISSING, LOT_RECOVERY_UNAVAILABLE, lotRecoveryView } from './lotProfitModel'

const NOTE = 'text-xs text-[var(--hm-text-secondary)]'

/** Linha de recuperação para a lista de Aquisições. */
export function LotRecoveryLine({ title, recovery, acquisitionId, isLot }: {
  readonly title: string
  readonly recovery: LotRecoveryState
  readonly acquisitionId: string
  readonly isLot: boolean
}) {
  if (recovery.status === 'loading') return <p className={`${NOTE} mt-1`} data-recovery="loading">{LOT_RECOVERY_LOADING}</p>
  if (recovery.status === 'error') return <p className={`${NOTE} mt-1`} data-recovery="error">{LOT_RECOVERY_UNAVAILABLE}</p>
  const entry = recovery.entries.get(acquisitionId)
  if (!entry) return <p className={`${NOTE} mt-1`} data-recovery="missing">{LOT_RECOVERY_MISSING}</p>
  const view = lotRecoveryView(entry, isLot)
  return (
    <div className="mt-1.5 flex max-w-xs min-w-0 flex-col gap-1 text-xs break-words tabular-nums" data-recovery={view.statusKind}>
      <p className="text-[var(--hm-text)]">{view.summary}</p>
      {view.percent !== null && (
        <progress aria-label={`Recuperado do lote ${title}`} max={100} value={view.progress}
          className="block h-2 w-full appearance-none overflow-hidden rounded-full bg-[var(--hm-track)] [&::-moz-progress-bar]:bg-[var(--hm-gain)] [&::-webkit-progress-bar]:bg-[var(--hm-track)] [&::-webkit-progress-value]:bg-[var(--hm-gain)]" />
      )}
      <p className={view.statusKind === 'closed_loss' ? 'font-semibold text-[var(--hm-attention)]' : 'font-semibold text-[var(--hm-text)]'}>
        {view.status}{view.partial && ' (parcial)'}
      </p>
      {view.reason && <p className={NOTE}>{view.reason}</p>}
    </div>
  )
}
