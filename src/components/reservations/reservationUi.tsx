import { useContext, type ReactNode, type Ref } from 'react'
import { FieldIssueContext } from './fieldIssueContext'
import { PAYMENT_METHOD_OPTIONS, type PaymentMethod } from '../../domain/finance'
import { RESERVATION_DISPLAY_STATE_LABELS, type ReservationDisplayState } from '../../domain/reservations'
import { FIELD, FIELD_LABEL } from '../finance/financeStyles'

export function ReservationStateBadge({ state }: { readonly state: ReservationDisplayState }) {
  const tone =
    state === 'open'
      ? 'hm-badge-action'
      : state === 'expired_pending'
        ? 'hm-badge-attention'
        : 'hm-surface-subtle text-[var(--hm-text-secondary)]'
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${tone}`}>
      {RESERVATION_DISPLAY_STATE_LABELS[state]}
    </span>
  )
}

export function Panel({
  id,
  title,
  note,
  embedded = false,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly note?: string
  readonly embedded?: boolean
  readonly children: ReactNode
}) {
  return (
    <section
      aria-labelledby={id}
      className={embedded
        ? "flex min-w-0 flex-col gap-4 border-t border-[var(--hm-border-strong)] pt-6"
        : "hm-surface flex min-w-0 flex-col gap-6 rounded-2xl p-4 sm:p-6"}
    >
      <div>
        <h2 id={id} className="text-lg font-bold tracking-tight text-[var(--hm-text)]">
          {title}
        </h2>
        {note ? <p className="mt-1 text-xs text-[var(--hm-text-secondary)] sm:text-sm">{note}</p> : null}
      </div>
      {children}
    </section>
  )
}

export function Notice({ children }: { readonly children: ReactNode }) {
  return (
    <p className="hm-surface-subtle rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]">
      {children}
    </p>
  )
}

/** Par rótulo/valor para listas `<dl>`; valores monetários usam números tabulares. */
export function Fact({
  label,
  value,
  note,
}: {
  readonly label: string
  readonly value: ReactNode
  readonly note?: ReactNode
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-[var(--hm-text-muted)]">{label}</dt>
      <dd className="text-sm font-bold break-words tabular-nums text-[var(--hm-text)]">{value}</dd>
      {note ? <dd className="text-xs break-words text-[var(--hm-text-secondary)]">{note}</dd> : null}
    </div>
  )
}

export function Indicator({ label, value, note }: {
  readonly label: string
  readonly value: ReactNode
  readonly note?: ReactNode
}) {
  const missing = value === null || value === 'Sem dado'
  return (
    <div className={`hm-surface flex min-w-0 flex-col gap-2 rounded-2xl p-4 sm:p-6 ${missing ? 'hm-home-gap border-dashed' : ''}`}>
      <dt className="text-sm text-[var(--hm-text-secondary)]">{label}</dt>
      <dd className="text-xl leading-tight font-semibold [overflow-wrap:anywhere] tabular-nums sm:text-[clamp(1.125rem,2vw,1.875rem)]">
        {value ?? 'Sem dado'}
      </dd>
      {note ? <dd className="text-xs break-words text-[var(--hm-text-muted)]">{note}</dd> : null}
    </div>
  )
}

export const FACTS_GRID = 'grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-4'

interface TextFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly type?: 'text' | 'date' | 'search'
  readonly inputMode?: 'decimal'
  readonly placeholder?: string
  readonly maxLength?: number
  readonly min?: string
  readonly max?: string
  readonly invalid?: boolean
  readonly describedBy?: string
  readonly inputRef?: Ref<HTMLInputElement>
}

export function TextField({
  id,
  label,
  value,
  onChange,
  type = 'text',
  invalid = false,
  describedBy,
  inputRef,
  ...input
}: TextFieldProps) {
  const issue = useContext(FieldIssueContext)
  const hasIssue = issue?.fieldId === id
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className={FIELD_LABEL}>
        {label}
      </label>
      <input
        {...input}
        id={id}
        ref={inputRef}
        type={type}
        autoComplete="off"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={invalid || hasIssue}
        aria-describedby={hasIssue ? `${id}-error` : invalid ? describedBy : undefined}
        className={FIELD}
      />
      {hasIssue ? <FormError id={`${id}-error`} message={issue.message} /> : null}
    </div>
  )
}

export function PaymentMethodField({
  id,
  value,
  onChange,
}: {
  readonly id: string
  readonly value: PaymentMethod | ''
  readonly onChange: (value: PaymentMethod | '') => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className={FIELD_LABEL}>
        Meio de pagamento (opcional)
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value as PaymentMethod | '')}
        className={FIELD}
      >
        <option value="">Não informado</option>
        {PAYMENT_METHOD_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  )
}

export function FormError({ id, message }: { readonly id: string; readonly message: string | null }) {
  return message ? (
    <p id={id} role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
      {message}
    </p>
  ) : null
}

export function FieldIssueMessage({ fieldId }: { readonly fieldId: string }) {
  const issue = useContext(FieldIssueContext)
  return issue?.fieldId === fieldId ? <FormError id={`${fieldId}-error`} message={issue.message} /> : null
}
