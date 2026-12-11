import type { DerivedAllocationStatus } from '../../domain/acquisitions'
import { AlertTriangleIcon, CheckCircleIcon, ClockIcon } from '../Icons'

interface AllocationStatusBadgeProps {
  readonly status: DerivedAllocationStatus
}

export function AllocationStatusBadge({ status }: AllocationStatusBadgeProps) {
  if (status === 'allocated') {
    return (
      <span className="hm-badge-gain inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold">
        <CheckCircleIcon className="h-3.5 w-3.5 shrink-0" />
        <span>Alocado</span>
      </span>
    )
  }

  if (status === 'pending') {
    return (
      <span className="hm-badge-attention inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold">
        <ClockIcon className="h-3.5 w-3.5 shrink-0" />
        <span>Alocação pendente</span>
      </span>
    )
  }

  return (
    <span className="hm-surface-subtle inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold text-[var(--hm-text-secondary)]">
      <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
      <span>Custo desconhecido</span>
    </span>
  )
}
