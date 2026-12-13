import { InfoHint } from '../ui/InfoHint'
import { useState, type ReactNode, type SVGProps } from 'react'
import { AlertTriangleIcon, CheckCircleIcon, ClockIcon } from '../Icons'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import type { MetricDisplay, StateTag, TagIcon, TagTone } from './analyticsModel'
import './analytics.css'

type IconProps = SVGProps<SVGSVGElement>

function BaseIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    />
  )
}

function ZeroIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9 12h6" />
    </BaseIcon>
  )
}

function TrendDownIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3 7l6 6 4-4 8 8" />
      <path d="M21 11v6h-6" />
    </BaseIcon>
  )
}

function CalendarIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="3.5" y="5" width="17" height="15" rx="2" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </BaseIcon>
  )
}

function DashIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="12" cy="12" r="9" strokeDasharray="3 3" />
    </BaseIcon>
  )
}

const TAG_CLASS: Record<TagTone, string> = {
  gain: 'hm-badge-gain',
  attention: 'hm-badge-attention',
  loss: 'hm-badge-loss',
  neutral: 'hm-badge-neutral',
  nodata: 'hm-badge-nodata',
  action: 'hm-badge-action',
}

function TagGlyph({ icon, className }: { readonly icon: TagIcon; readonly className: string }) {
  switch (icon) {
    case 'check':
      return <CheckCircleIcon className={className} />
    case 'alert':
      return <AlertTriangleIcon className={className} />
    case 'clock':
      return <ClockIcon className={className} />
    case 'zero':
      return <ZeroIcon className={className} />
    case 'down':
      return <TrendDownIcon className={className} />
    case 'calendar':
      return <CalendarIcon className={className} />
    case 'none':
      return <DashIcon className={className} />
  }
}

/** Etiqueta de estado: ícone + texto, para que nenhum estado dependa só de cor. */
export function StateBadge({ tag, compact = false }: { readonly tag: StateTag; readonly compact?: boolean }) {
  return (
    <span
      title={tag.description}
      data-tag={tag.id}
      className={`${TAG_CLASS[tag.tone]} inline-flex max-w-full items-center gap-1 px-2 py-0.5 text-xs font-semibold ${compact ? 'rounded-lg leading-tight' : 'rounded-full'}`}
    >
      <TagGlyph icon={tag.icon} className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 break-words">{compact ? tag.shortLabel : tag.label}</span>
    </span>
  )
}

export function TagList({ tags, label }: { readonly tags: readonly StateTag[]; readonly label: string }) {
  if (tags.length === 0) return null
  return (
    <ul aria-label={label} className="flex min-w-0 flex-wrap gap-1.5">
      {tags.map((tag) => (
        <li key={tag.id} className="min-w-0">
          <StateBadge tag={tag} />
        </li>
      ))}
    </ul>
  )
}

/** Valor de métrica com o estado visível no texto: parcial, indisponível e negativo não se confundem. */
export function MetricText({
  display,
  showNote = false,
  className = '',
}: {
  readonly display: MetricDisplay
  readonly showNote?: boolean
  readonly className?: string
}) {
  const base = 'min-w-0 break-words tabular-nums'
  if (display.tone === 'unavailable') {
    return (
      <span className={`${base} text-[var(--hm-text-secondary)] italic ${className}`} title={display.note}>
        <span className="sr-only">Indisponível: </span>
        {display.text}
        {showNote ? <span className="mt-0.5 block text-xs not-italic">{display.note}</span> : null}
      </span>
    )
  }
  const toneClass = display.tone === 'negative' ? 'hm-bi-loss-text' : 'text-[var(--hm-text)]'
  return (
    <span className={`${base} ${toneClass} ${className}`} title={display.note || undefined}>
      {display.tone === 'negative' ? <span className="sr-only">Resultado negativo: </span> : null}
      {display.text}
      {display.tone === 'partial' ? (
        <span className="hm-badge-attention ml-1.5 inline-block rounded-full px-1.5 py-px align-middle text-[0.6875rem] font-semibold not-italic">
          parcial
        </span>
      ) : null}
      {showNote && display.note ? <span className="mt-0.5 block text-xs font-normal text-[var(--hm-text-secondary)]">{display.note}</span> : null}
    </span>
  )
}

export function Stat({
  label,
  children,
  note,
}: {
  readonly label: string
  readonly children: ReactNode
  readonly note?: ReactNode
}) {
  return (
    <div className="hm-surface-subtle min-w-0 rounded-xl p-3.5">
      <dt className="text-xs font-semibold text-[var(--hm-text-secondary)]">{label}</dt>
      <dd className="mt-1 text-base font-bold break-words text-[var(--hm-text)] tabular-nums">{children}</dd>
      {note ? <dd className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">{note}</dd> : null}
    </div>
  )
}

export function Card({
  id,
  title,
  description,
  descriptionAsHint = false,
  actions,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly description?: ReactNode
  readonly descriptionAsHint?: boolean
  readonly actions?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <section aria-labelledby={id} className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className={descriptionAsHint ? "flex min-w-0 items-center gap-2" : "min-w-0"}>
          <h2 id={id} className="text-xl leading-tight font-semibold text-[var(--hm-text)]">
            {title}
          </h2>
          {description ? (descriptionAsHint
            ? <InfoHint label={'Sobre ' + title}>{description}</InfoHint>
            : <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">{description}</p>) : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}

/** Estado vazio explícito: uma lista sem exceções diz isso, em vez de simplesmente sumir. */
export function EmptyNote({ children }: { readonly children: ReactNode }) {
  return <p className="hm-surface-subtle rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]">{children}</p>
}

export function Notice({
  tone,
  children,
  role = 'status',
}: {
  readonly tone: 'attention' | 'action' | 'loss'
  readonly children: ReactNode
  readonly role?: 'status' | 'alert' | 'note'
}) {
  const cls = tone === 'attention' ? 'hm-badge-attention' : tone === 'loss' ? 'hm-badge-loss' : 'hm-badge-action'
  return (
    <p role={role} className={`${cls} flex items-start gap-2 rounded-xl p-3 text-sm`}>
      <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}

const PAGE = 6

/** Lista que mostra os primeiros itens e deixa os demais a um clique, sem esconder que existem. */
export function ShortList<T>({
  items,
  label,
  render,
  page = PAGE,
}: {
  readonly items: readonly T[]
  readonly label: string
  readonly render: (item: T) => ReactNode
  readonly page?: number
}) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, page)
  return (
    <>
      <ul aria-label={label} className="flex flex-col gap-2">
        {shown.map(render)}
      </ul>
      {items.length > page ? (
        <button type="button" onClick={() => setAll((previous) => !previous)} aria-expanded={all} className={`${SECONDARY_BUTTON} self-start`}>
          {all ? 'Mostrar menos' : `Mostrar todos (${items.length})`}
        </button>
      ) : null}
    </>
  )
}
