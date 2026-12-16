import type { AcquisitionSummary } from '../../acquisitions/types'
import { ACQUISITION_TYPE_LABELS, formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import { AllocationStatusBadge } from './AllocationStatusBadge'
import { DataTable } from '../ui/DataTable'

interface AcquisitionListProps {
  readonly items: readonly AcquisitionSummary[]
  readonly onOpen: (id: string) => void
}

export function AcquisitionList({ items, onOpen }: AcquisitionListProps) {
  return (
    <DataTable
      label="Compras"
      rows={items}
      rowKey={({ acquisition }) => acquisition.id}
      openRow={({ acquisition }) => ({
        label: `Ver detalhe de ${acquisition.title}`,
        onClick: () => onOpen(acquisition.id),
      })}
      columns={[
        { label: 'Aquisição', cell: ({ acquisition }) => (
          <>
            <strong>{acquisition.title}</strong>
            <span className="block text-xs text-[var(--hm-text-secondary)]">
              {ACQUISITION_TYPE_LABELS[acquisition.acquisition_type]}
            </span>
          </>
        ) },
        { label: 'Mês de referência', cell: ({ acquisition }) => formatIsoDatePtBr(acquisition.competence_date) },
        { label: 'Contratado', numeric: true, cell: ({ acquisition }) => formatBrlCents(acquisition.contracted_amount_cents, 'Sem dado') },
        { label: 'Alocado', numeric: true, cell: ({ allocatedSumCents }) => formatBrlCents(allocatedSumCents, 'Sem dado') },
        { label: 'Unidades', numeric: true, cell: ({ itemCount }) => itemCount },
        { label: 'Alocação', cell: ({ allocationStatus }) => <AllocationStatusBadge status={allocationStatus} /> },
      ]}
    />
  )
}
