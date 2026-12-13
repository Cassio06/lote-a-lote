import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import type { AgingBand } from '../../alerts'
import { AlertTriangleIcon, CheckCircleIcon, ClockIcon } from '../Icons'
import { BAND_META, type AlertTag, type TagTone } from './alertsModel'
import './alerts.css'

const TAG_CLASS: Record<TagTone, string> = {
  gain: 'hm-badge-gain',
  attention: 'hm-badge-attention',
  action: 'hm-badge-action',
  neutral: 'hm-alt-neutral',
  gap: 'hm-alt-gap',
}

export function SeverityBars({ severity }: { readonly severity: 0 | 1 | 2 | 3 }) {
  return (
    <span aria-hidden="true" className="inline-flex items-end gap-px">
      {[1, 2, 3].map((level) => (
        <span
          key={level}
          className="inline-block w-[3px] rounded-sm bg-current"
          style={{ height: `${4 + level * 3}px`, opacity: level <= severity ? 1 : 0.25 }}
        />
      ))}
    </span>
  )
}

/** Selo da faixa: nome + barras de severidade. */
export function BandBadge({ band, className = '' }: { readonly band: AgingBand; readonly className?: string }) {
  const meta = BAND_META[band]
  return (
    <span
      data-band={band}
      className={`${meta.className} inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap ${className}`}
    >
      <SeverityBars severity={meta.severity} />
      {meta.label}
    </span>
  )
}

export function TagChip({ tag }: { readonly tag: AlertTag }) {
  return (
    <span
      title={tag.description}
      data-tag={tag.id}
      className={`${TAG_CLASS[tag.tone]} inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold`}
    >
      {tag.tone === 'attention' ? <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" /> : null}
      {tag.id === 'snoozed' ? <ClockIcon className="h-3.5 w-3.5 shrink-0" /> : null}
      {tag.id === 'resolved' ? <CheckCircleIcon className="h-3.5 w-3.5 shrink-0" /> : null}
      <span className="min-w-0 break-words">{tag.label}</span>
    </span>
  )
}

export function Card({
  id,
  title,
  description,
  actions,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly description?: ReactNode
  readonly actions?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <section aria-labelledby={id} className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={id} className="font-title text-xl leading-tight font-semibold text-[var(--hm-text)]">
            {title}
          </h2>
          {description ? <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}

export function EmptyNote({ children }: { readonly children: ReactNode }) {
  return <p className="hm-surface-subtle rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]">{children}</p>
}

export function Notice({
  tone,
  role = 'status',
  children,
}: {
  readonly tone: 'attention' | 'action' | 'loss' | 'gain'
  readonly role?: 'status' | 'alert' | 'note'
  readonly children: ReactNode
}) {
  const cls =
    tone === 'attention'
      ? 'hm-badge-attention'
      : tone === 'loss'
        ? 'hm-alt-band-critical'
        : tone === 'gain'
          ? 'hm-badge-gain'
          : 'hm-badge-action'
  const Icon = tone === 'gain' ? CheckCircleIcon : AlertTriangleIcon
  return (
    <p role={role} className={`${cls} flex items-start gap-2 rounded-xl p-3 text-sm`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}

export function LoadingBlock({ label }: { readonly label: string }) {
  return (
    <div role="status" aria-live="polite" className="hm-surface-subtle flex flex-col gap-2 rounded-xl p-4">
      <span className="text-sm font-semibold text-[var(--hm-text-secondary)]">{label}</span>
      <span aria-hidden="true" className="h-3 w-3/4 animate-pulse rounded bg-[var(--hm-border)]" />
      <span aria-hidden="true" className="h-3 w-1/2 animate-pulse rounded bg-[var(--hm-border)]" />
    </div>
  )
}

export interface TabDefinition<Id extends string> {
  readonly id: Id
  readonly label: string
  readonly count?: number | null
  readonly hint?: string
}

/**
 * Abas com teclado: setas, Home e End movem o foco e a seleção (foco itinerante); só a aba atual
 * entra na ordem de Tab. O painel correspondente fica a cargo do chamador (`${idPrefix}-panel`).
 */
export function TabList<Id extends string>({
  idPrefix,
  label,
  tabs,
  selected,
  onSelect,
}: {
  readonly idPrefix: string
  readonly label: string
  readonly tabs: readonly TabDefinition<Id>[]
  readonly selected: Id
  readonly onSelect: (id: Id) => void
}) {
  const refs = useRef(new Map<Id, HTMLButtonElement>())

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.findIndex((tab) => tab.id === selected)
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
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={handleKeyDown}
      className="flex max-w-full gap-1 overflow-x-auto rounded-xl border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] p-1"
    >
      {tabs.map((tab) => {
        const active = tab.id === selected
        return (
          <button
            key={tab.id}
            ref={(node) => {
              if (node) refs.current.set(tab.id, node)
              else refs.current.delete(tab.id)
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${tab.id}`}
            aria-selected={active}
            aria-controls={`${idPrefix}-panel`}
            tabIndex={active ? 0 : -1}
            title={tab.hint}
            aria-label={
              tab.count !== undefined && tab.count !== null
                ? `${tab.label}: ${tab.count} ${tab.count === 1 ? 'aviso' : 'avisos'}`
                : undefined
            }
            onClick={() => onSelect(tab.id)}
            className={`inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold whitespace-nowrap ${
              active
                ? 'border border-[var(--hm-action-soft-border)] bg-[var(--hm-action-soft)] text-[var(--hm-action-soft-text)]'
                : 'border border-transparent text-[var(--hm-text-secondary)] hover:text-[var(--hm-text)]'
            }`}
          >
            {tab.label}
            {tab.count !== undefined && tab.count !== null ? (
              <span className="rounded-full bg-[var(--hm-surface)] px-1.5 py-px text-xs tabular-nums text-[var(--hm-text)]">
                {tab.count}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
