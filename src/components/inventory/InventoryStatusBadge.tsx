import { OPERATIONAL_STATUS_LABELS } from '../../domain/acquisitions'
import type { ItemOperationalStatus } from '../../domain/contracts'

interface InventoryStatusBadgeProps {
  readonly status: ItemOperationalStatus
}

export function InventoryStatusBadge({ status }: InventoryStatusBadgeProps) {
  const toneClass =
    status === 'available'
      ? 'hm-badge-gain'
      : status === 'sold' || status === 'traded' || status === 'discarded' || status === 'own_use'
        ? 'hm-surface-subtle text-[var(--hm-text-secondary)]'
        : 'hm-badge-attention'

  return (
    <span
      className={[
        'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap',
        toneClass,
      ].join(' ')}
    >
      {OPERATIONAL_STATUS_LABELS[status]}
    </span>
  )
}
