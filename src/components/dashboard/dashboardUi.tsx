import type { ReactNode } from 'react'
import type { Bi04DrillDownLink, Bi04FilterScope } from '../../analytics'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { filterList, type Figure } from './dashboardModel'

export type Navigate = (link: Bi04DrillDownLink) => void

export const MUTED = 'text-xs break-words text-[var(--hm-text-secondary)]'
export const TILE = 'hm-surface-subtle flex min-w-0 flex-col gap-1 rounded-xl p-3.5'
export const BADGE = 'inline-flex max-w-full items-center rounded-full px-2 py-0.5 text-xs font-semibold break-words'

const VALUE_SIZE = {
  hero: 'text-[2rem] leading-tight sm:text-[2.75rem] font-bold tracking-tight',
  large: 'text-xl font-bold',
  base: 'text-base font-bold',
} as const

/** Valor com o estado escrito: parcial, indisponível, zero confirmado e negativo não se confundem. */
export function FigureValue({
  figure,
  size = 'base',
  note = true,
}: {
  readonly figure: Figure
  readonly size?: keyof typeof VALUE_SIZE
  readonly note?: boolean
}) {
  const tone =
    figure.state === 'unavailable'
      ? 'text-[var(--hm-text-secondary)] italic text-base font-semibold'
      : `${figure.negative ? 'hm-bi-loss-text' : 'text-[var(--hm-text)]'} ${VALUE_SIZE[size]}`
  return (
    <span className="block min-w-0" data-state={figure.state}>
      <span className={`break-words tabular-nums ${tone}`}>
        {figure.negative ? <span className="sr-only">Negativo: </span> : null}
        {figure.text}
      </span>
      {figure.state === 'partial' ? <span className={`${BADGE} hm-badge-attention ml-2 align-middle`}>parcial</span> : null}
      {note && figure.note ? <span className={`mt-0.5 block font-normal not-italic ${MUTED}`}>{figure.note}</span> : null}
    </span>
  )
}

export function Fact({
  label,
  figure,
  hint,
}: {
  readonly label: string
  readonly figure: Figure
  readonly hint?: ReactNode
}) {
  return (
    <div className={TILE}>
      <dt className="text-xs font-semibold text-[var(--hm-text-secondary)]">{label}</dt>
      <dd>
        <FigureValue figure={figure} />
      </dd>
      {hint ? <dd className={MUTED}>{hint}</dd> : null}
    </div>
  )
}

/** Atalho tipado: o shell recebe o link do contrato, e o que o destino ignora fica escrito. */
export function DrillLink({
  link,
  onNavigate,
  label,
  describeOmitted = true,
}: {
  readonly link: Bi04DrillDownLink
  readonly onNavigate: Navigate
  readonly label?: string
  readonly describeOmitted?: boolean
}) {
  return (
    <span className="inline-flex min-w-0 flex-col items-start gap-1">
      <button type="button" className={`${SECONDARY_BUTTON} text-left`} onClick={() => onNavigate(link)}>
        {label ?? link.label}
      </button>
      {describeOmitted && link.omittedFilters.length > 0 ? (
        <span className={MUTED}>O destino não recebe: {filterList(link.omittedFilters)}.</span>
      ) : null}
    </span>
  )
}

export function ScopeNote({ scope }: { readonly scope: Bi04FilterScope }) {
  if (scope.ignoredFilters.length === 0) return null
  return (
    <p className={`hm-badge-attention rounded-xl p-2.5 text-xs break-words`}>
      Este bloco não aplica: {filterList(scope.ignoredFilters)}.{scope.note ? ` ${scope.note}` : ''}
    </p>
  )
}
