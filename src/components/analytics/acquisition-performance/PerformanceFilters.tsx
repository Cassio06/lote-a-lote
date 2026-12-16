import { FilterBar } from '../../ui/FilterBar'
/** Recorte de aquisições comparadas (`Bi03Query`). Filtra quais lotes aparecem; nunca corta fatos de um lote. */
import { useId, useRef, useState, type FormEvent } from 'react'
import type { Bi03Query } from '../../../analytics'
import { ACQUISITION_TYPE_LABELS, formatIsoDatePtBr } from '../../../domain/acquisitions'
import type { AcquisitionType } from '../../../domain/contracts'
import { FIELD, FIELD_LABEL } from '../../finance/financeStyles'

const TYPES = Object.keys(ACQUISITION_TYPE_LABELS) as AcquisitionType[]

export interface PerformanceFiltersProps {
  readonly query: Bi03Query
  readonly busy: boolean
  readonly onApply: (query: Bi03Query) => void
}

export function PerformanceFilters({ query, busy, onApply }: PerformanceFiltersProps) {
  const id = useId()
  const [from, setFrom] = useState(query.acquiredFrom ?? '')
  const [to, setTo] = useState(query.acquiredTo ?? '')
  const [type, setType] = useState<AcquisitionType | ''>(query.acquisitionTypes?.[0] ?? '')
  const [error, setError] = useState<string | null>(null)
  const fromRef = useRef<HTMLInputElement>(null)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (from && to && from > to) {
      setError('A data inicial não pode ser posterior à final.')
      fromRef.current?.focus()
      return
    }
    setError(null)
    onApply({
      ...(from ? { acquiredFrom: from } : {}),
      ...(to ? { acquiredTo: to } : {}),
      ...(type ? { acquisitionTypes: [type] } : {}),
    })
  }

  function clear() {
    setFrom('')
    setTo('')
    setType('')
    setError(null)
    onApply({})
  }

  const invalid = error ? { 'aria-invalid': true, 'aria-describedby': `${id}-erro` } : {}

  return (
    <div aria-label="Recorte de aquisições" aria-busy={busy} className="[&_input[type=search]]:hidden">
      <FilterBar
        search=""
        searchLabel="Busca"
        onSearchChange={() => {}}
        chips={[
          ...(query.acquiredFrom ? [{ id: 'from', label: `A partir de ${formatIsoDatePtBr(query.acquiredFrom)}` }] : []),
          ...(query.acquiredTo ? [{ id: 'to', label: `Até ${formatIsoDatePtBr(query.acquiredTo)}` }] : []),
          ...(query.acquisitionTypes ?? []).map((kind) => ({ id: kind, label: ACQUISITION_TYPE_LABELS[kind] })),
        ]}
        onRemove={(id) => {
          const next = {
            acquiredFrom: id === 'from' ? undefined : query.acquiredFrom,
            acquiredTo: id === 'to' ? undefined : query.acquiredTo,
            acquisitionTypes: query.acquisitionTypes?.filter((kind) => kind !== id),
          }
          setFrom(next.acquiredFrom ?? '')
          setTo(next.acquiredTo ?? '')
          setType(next.acquisitionTypes?.[0] ?? '')
          onApply(next)
        }}
        onClear={clear}
        onApply={submit}
        error={error && <p id={`${id}-erro`} role="alert" className="hm-badge-attention rounded-lg p-2 text-sm">{error}</p>}
      >
        <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-3">
          <label className="flex min-w-0 flex-col gap-1">
            <span className={FIELD_LABEL}>Adquiridas a partir de</span>
            <input ref={fromRef} type="date" value={from} onChange={(event) => setFrom(event.target.value)} className={FIELD} {...invalid} />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className={FIELD_LABEL}>Adquiridas até</span>
            <input type="date" value={to} onChange={(event) => setTo(event.target.value)} className={FIELD} {...invalid} />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className={FIELD_LABEL}>Tipo de aquisição</span>
            <select value={type} onChange={(event) => setType(event.target.value as AcquisitionType | '')} className={FIELD}>
              <option value="">Todos os tipos</option>
              {TYPES.map((option) => (
                <option key={option} value={option}>
                  {ACQUISITION_TYPE_LABELS[option]}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
      </FilterBar>
    </div>
  )
}
