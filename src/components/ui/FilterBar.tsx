import { useId, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import './ui.css'

export interface FilterChip {
  readonly id: string
  readonly label: string
  readonly removeLabel?: string
}

interface FilterBarProps {
  readonly search: string
  readonly searchLabel: string
  readonly onSearchChange: (value: string) => void
  readonly chips: readonly FilterChip[]
  readonly onRemove: (id: string) => void
  readonly onClear: () => void
  readonly onApply: (event: FormEvent<HTMLFormElement>) => void
  readonly children: ReactNode
  readonly error?: ReactNode
}

// Controle o rascunho via search e children, e passe apenas filtros aplicados em chips.
export function FilterBar({ search, searchLabel, onSearchChange, chips, onRemove, onClear, onApply, children, error }: FilterBarProps) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const searchId = useId()
  const toggle = useRef<HTMLButtonElement>(null)

  function closePanel() {
    setOpen(false)
    toggle.current?.focus()
  }

  return (
    <form aria-label="Busca e filtros" className="hm-filters" noValidate onSubmit={onApply} onKeyDown={(event) => {
      if (event.key === 'Escape' && open) {
        event.preventDefault()
        closePanel()
      }
    }}>
      <div className="hm-filter-line">
        <label className="sr-only" htmlFor={searchId}>{searchLabel}</label>
        <input id={searchId} type="search" placeholder={searchLabel} value={search}
          onChange={(event) => onSearchChange(event.target.value)} />
        <button ref={toggle} type="button" className="hm-ui-button" aria-expanded={open} aria-controls={panelId}
          onClick={() => setOpen(!open)}>
          Filtros{chips.length ? ` (${chips.length})` : ''}
        </button>
      </div>
      <div id={panelId} hidden={!open} className="hm-filter-panel">
        {children}
        <button type="submit" className="hm-ui-button">Aplicar busca e filtros</button>
      </div>
      {error}
      {chips.length > 0 && (
        <div className="hm-filter-chips">
          {chips.map((chip) => (
            <button key={chip.id} type="button" className="hm-ui-button hm-filter-chip"
              aria-label={chip.removeLabel ?? `Remover ${chip.label}`} onClick={() => {
                toggle.current?.focus()
                onRemove(chip.id)
              }}>
              {chip.label} <span aria-hidden="true">×</span>
            </button>
          ))}
          <button type="button" className="hm-ui-button" onClick={() => {
            toggle.current?.focus()
            onClear()
          }}>Limpar filtros</button>
        </div>
      )}
    </form>
  )
}
