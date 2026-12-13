import { useId, type KeyboardEvent, type ReactNode } from 'react'
import { SECONDARY_BUTTON } from '../../finance/financeStyles'
import type { MetricDisplay } from '../analyticsModel'

/** Valor com o estado escrito: parcial e indisponível mostram o motivo, sem depender de cor ou de `title`. */
export function Figure({ display }: { readonly display: MetricDisplay }) {
  const tone =
    display.tone === 'negative'
      ? 'hm-bi-loss-text'
      : display.tone === 'unavailable'
        ? 'text-[var(--hm-text-secondary)] italic'
        : 'text-[var(--hm-text)]'
  return (
    <span data-tone={display.tone} className="block min-w-0 break-words tabular-nums">
      <span className={tone}>{display.text}</span>
      {display.tone === 'partial' ? (
        <span className="hm-badge-attention ml-1.5 inline-block rounded-full px-1.5 py-px align-middle text-[0.6875rem] font-semibold">
          parcial
        </span>
      ) : null}
      {display.note ? (
        <span className="mt-0.5 block text-xs font-normal not-italic text-[var(--hm-text-secondary)]">{display.note}</span>
      ) : null}
    </span>
  )
}

/** Seção interna da ficha, com título próprio para navegação por cabeçalhos. */
export function Block({
  title,
  description,
  children,
  variant = 'solid',
}: {
  readonly title: string
  readonly description?: ReactNode
  readonly children: ReactNode
  /** `projected`: contorno tracejado, para o que não é realizado. */
  readonly variant?: 'solid' | 'projected'
}) {
  const id = useId()
  const frame =
    variant === 'projected'
      ? 'border-2 border-dashed border-[var(--hm-border-strong)]'
      : 'border border-[var(--hm-border)]'
  return (
    <section aria-labelledby={id} data-variant={variant} className={`${frame} flex min-w-0 flex-col gap-3 rounded-xl p-3.5`}>
      <div className="min-w-0">
        <h3 id={id} className="text-sm font-bold break-words text-[var(--hm-text)]">
          {title}
        </h3>
        {description ? <p className="mt-0.5 text-xs break-words text-[var(--hm-text-secondary)]">{description}</p> : null}
      </div>
      {children}
    </section>
  )
}

export interface TabOption<T extends string> {
  readonly value: T
  readonly label: string
}

/** Abas com setas, Home e End; o foco acompanha a aba escolhida. */
export function TabList<T extends string>({
  idBase,
  label,
  options,
  value,
  onChange,
}: {
  readonly idBase: string
  readonly label: string
  readonly options: readonly TabOption<T>[]
  readonly value: T
  readonly onChange: (next: T) => void
}) {
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = options.length - 1
    let next: number
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = index === last ? 0 : index + 1
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = index === 0 ? last : index - 1
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = last
    else return
    event.preventDefault()
    const target = options[next]
    if (!target) return
    onChange(target.value)
    document.getElementById(`${idBase}-tab-${target.value}`)?.focus()
  }

  return (
    <div role="tablist" aria-label={label} className="flex min-w-0 flex-wrap gap-1.5">
      {options.map((option, index) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            id={`${idBase}-tab-${option.value}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`${idBase}-panel`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={`${SECONDARY_BUTTON} ${selected ? 'ring-2 ring-[var(--hm-focus-ring)]' : ''}`}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
