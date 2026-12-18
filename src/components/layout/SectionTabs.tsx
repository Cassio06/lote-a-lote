import { useRef, type KeyboardEvent } from 'react'
import type { NavSectionId, NavTab } from '../../app/navigation'
import { SECTION_TABPANEL_ID, sectionTabId } from './sectionTabIds'

export interface SectionTabsProps {
  readonly label: string
  readonly tabs: readonly NavTab[]
  readonly selected: NavSectionId
  readonly onSelect: (id: NavSectionId) => void
  /** Contagem exibida ao lado do rótulo de uma aba (ex.: avisos na fila). */
  readonly badges?: Readonly<Partial<Record<NavSectionId, { readonly count: number; readonly label: string }>>>
}

/**
 * Abas do topo de um item do menu (MENU-01). Setas, Home e End movem o foco e a seleção; só a aba
 * atual entra na ordem de Tab. Em telas estreitas a faixa rola na horizontal sem alargar a página.
 */
export function SectionTabs({ label, tabs, selected, onSelect, badges }: SectionTabsProps) {
  const refs = useRef(new Map<NavSectionId, HTMLButtonElement>())

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = Math.max(0, tabs.findIndex((tab) => tab.id === selected))
    let next: number
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % tabs.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = tabs.length - 1
    else return
    event.preventDefault()
    const target = tabs[next]!
    onSelect(target.id)
    refs.current.get(target.id)?.focus()
  }

  return (
    <div className="mb-4 w-full min-w-0 max-w-full overflow-x-auto overscroll-x-contain" data-testid="abas-secao">
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={handleKeyDown}
        className="flex w-max min-w-full gap-1 border-b border-[var(--hm-border)]"
      >
        {tabs.map((tab) => {
          const active = tab.id === selected
          const badge = badges?.[tab.id]
          return (
            <button
              key={tab.id}
              ref={(node) => {
                if (node) refs.current.set(tab.id, node)
                else refs.current.delete(tab.id)
              }}
              type="button"
              role="tab"
              id={sectionTabId(tab.id)}
              aria-selected={active}
              aria-controls={SECTION_TABPANEL_ID}
              aria-label={badge ? `${tab.label}, ${badge.label}` : undefined}
              tabIndex={active ? 0 : -1}
              onClick={() => onSelect(tab.id)}
              className={[
                'relative -mb-px inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 border-b-[3px] px-4 py-2 text-sm font-semibold whitespace-nowrap transition-colors',
                active
                  ? 'border-[var(--hm-action)] text-[var(--hm-action-soft-text)]'
                  : 'border-transparent text-[var(--hm-text-secondary)] hover:text-[var(--hm-text)]',
              ].join(' ')}
            >
              <span>{tab.label}</span>
              {badge ? (
                <span
                  aria-hidden="true"
                  className="inline-flex min-w-6 items-center justify-center rounded-full bg-[var(--hm-action)] px-2 py-0.5 text-xs font-bold text-[var(--hm-action-text)]"
                >
                  {badge.count}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>
    </div>
  )
}
