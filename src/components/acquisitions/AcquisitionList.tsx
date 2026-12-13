import type { AcquisitionSummary } from '../../acquisitions/types'
import { ACQUISITION_TYPE_LABELS, formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import { AllocationStatusBadge } from './AllocationStatusBadge'
import './acquisitionTables.css'

interface AcquisitionListProps {
  readonly items: readonly AcquisitionSummary[]
  readonly onOpen: (id: string) => void
}

export function AcquisitionList({ items, onOpen }: AcquisitionListProps) {
  return (
    <section className="acquisition-list min-w-0" aria-label="Lista de aquisições">
      <div className="acquisition-table-scroll">
        <table className="acquisition-table acquisition-table-cards" aria-label="Compras" role="table">
          <thead role="rowgroup">
            <tr role="row">
              <th scope="col" role="columnheader">Aquisição</th>
              <th scope="col" role="columnheader">Fornecedor</th>
              <th scope="col" role="columnheader">Competência</th>
              <th scope="col" role="columnheader" className="text-right">Contratado</th>
              <th scope="col" role="columnheader" className="text-right">Alocado</th>
              <th scope="col" role="columnheader" className="text-right">Unidades</th>
              <th scope="col" role="columnheader">Alocação</th>
              <th scope="col" role="columnheader"><span className="sr-only">Ação</span></th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {items.map(({ acquisition, itemCount, allocatedSumCents, allocationStatus }) => (
              <tr key={acquisition.id} role="row">
                <th scope="row" role="rowheader" className="font-semibold">
                  {acquisition.title}
                  <span className="block text-xs font-normal text-[var(--hm-text-secondary)]">
                    {ACQUISITION_TYPE_LABELS[acquisition.acquisition_type]}
                  </span>
                </th>
                <td role="cell" data-label="Fornecedor">Sem dado</td>
                <td role="cell" data-label="Competência">{formatIsoDatePtBr(acquisition.competence_date)}</td>
                <td role="cell" data-label="Contratado" className="text-right">{formatBrlCents(acquisition.contracted_amount_cents, 'Sem dado')}</td>
                <td role="cell" data-label="Alocado" className="text-right">{formatBrlCents(allocatedSumCents, 'Sem dado')}</td>
                <td role="cell" data-label="Unidades" className="text-right">{itemCount}</td>
                <td role="cell" data-label="Alocação"><AllocationStatusBadge status={allocationStatus} /></td>
                <td role="cell" className="text-right">
                  <button
                    type="button"
                    className="min-h-11 cursor-pointer rounded-lg border border-[var(--hm-control-border)] px-4 py-2 text-sm font-semibold whitespace-nowrap hover:bg-[var(--hm-surface-elevated)]"
                    aria-label={`Ver detalhe de ${acquisition.title}`}
                    onClick={() => onOpen(acquisition.id)}
                  >
                    Ver detalhe
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
