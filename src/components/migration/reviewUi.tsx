import { describeImportNote } from './migrationModel'
import type { ChangeEvent, ReactNode } from 'react'
import type { MigrationFieldValidationError } from '../../migration'
import { AlertTriangleIcon } from '../Icons'
import { FIELD, FIELD_LABEL } from '../finance/financeStyles'
import type { ReviewTone } from './reviewLabels'

const TONE_CLASS: Readonly<Record<ReviewTone, string>> = {
  gain: 'hm-badge-gain',
  attention: 'hm-badge-attention',
  action: 'hm-badge-action',
  neutral: 'hm-surface-subtle text-[var(--hm-text-secondary)]',
}

export function Badge({ tone, children }: { readonly tone: ReviewTone; readonly children: ReactNode }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${TONE_CLASS[tone]}`}>{children}</span>
  )
}

/** Mensagens de validação de um campo. Servidor e leitura de texto aparecem do mesmo jeito. */
export function FieldMessages({
  id,
  localMessage,
  serverErrors,
  stale,
}: {
  readonly id: string
  readonly localMessage?: string
  readonly serverErrors: readonly MigrationFieldValidationError[]
  /** Os erros do servidor vêm de um pré-voo anterior à edição. */
  readonly stale: boolean
}) {
  if (!localMessage && serverErrors.length === 0) {
    return null
  }
  return (
    <ul id={id} className="flex flex-col gap-1">
      {localMessage ? (
        <li className="flex items-start gap-1 text-[11px] leading-snug font-semibold text-[var(--hm-attention)]">
          <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">Corrija este campo: {localMessage}</span>
        </li>
      ) : null}
      {serverErrors.map((error, index) => (
        <li
          key={`${error.code}-${index}`}
          className={`flex items-start gap-1 text-[11px] leading-snug ${
            stale ? 'text-[var(--hm-text-muted)]' : 'font-semibold text-[var(--hm-attention)]'
          }`}
        >
          <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">
            {stale ? 'Conferência anterior: ' : error.severity === 'warning' ? 'Aviso: ' : 'Erro: '}
            {describeImportNote(error.message)}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function OriginalNote({ id, children }: { readonly id: string; readonly children: ReactNode }) {
  return (
    <p id={id} className="break-words text-[11px] text-[var(--hm-text-muted)]">
      <span className="font-semibold">Original da planilha:</span> {children}
    </p>
  )
}

interface TextFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly original: ReactNode
  readonly inputMode?: 'text' | 'numeric' | 'decimal'
  readonly type?: 'text' | 'month'
  readonly localMessage?: string
  readonly serverErrors?: readonly MigrationFieldValidationError[]
  readonly stale: boolean
  readonly placeholder?: string
  readonly children?: ReactNode
}

/** Campo editável com o valor original sempre visível e o erro ligado por `aria-describedby`. */
export function TextField({
  id,
  label,
  value,
  onChange,
  original,
  inputMode = 'text',
  type = 'text',
  localMessage,
  serverErrors = [],
  stale,
  placeholder,
  children,
}: TextFieldProps) {
  const originalId = `${id}-original`
  const errorId = `${id}-errors`
  const invalid = Boolean(localMessage) || (!stale && serverErrors.some((error) => error.severity === 'error'))
  const hasMessages = Boolean(localMessage) || serverErrors.length > 0
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className={FIELD_LABEL}>
        {label}
      </label>
      <input
        id={id}
        type={type}
        inputMode={type === 'month' ? undefined : inputMode}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        aria-invalid={invalid ? true : undefined}
        aria-describedby={hasMessages ? `${originalId} ${errorId}` : originalId}
        onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
        className={FIELD}
      />
      <OriginalNote id={originalId}>{original}</OriginalNote>
      <FieldMessages id={errorId} localMessage={localMessage} serverErrors={serverErrors} stale={stale} />
      {children}
    </div>
  )
}

export function CheckField({
  id,
  checked,
  onChange,
  children,
  hint,
}: {
  readonly id: string
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
  readonly children: ReactNode
  readonly hint?: ReactNode
}) {
  const hintId = `${id}-hint`
  return (
    <div className="relative flex min-h-11 min-w-0 items-start gap-2.5 py-1.5">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        aria-describedby={hint ? hintId : undefined}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-[var(--hm-action)]"
      />
      <div className="min-w-0">
        <label htmlFor={id} className="cursor-pointer text-xs leading-snug font-semibold text-[var(--hm-text)] after:absolute after:inset-0">
          {children}
        </label>
        {hint ? (
          <p id={hintId} className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
            {hint}
          </p>
        ) : null}
      </div>
    </div>
  )
}

export function SelectField({
  id,
  label,
  value,
  onChange,
  options,
  placeholder,
  original,
  serverErrors = [],
  stale,
  hint,
}: {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly options: readonly { readonly value: string; readonly label: string }[]
  readonly placeholder?: string
  readonly original?: ReactNode
  readonly serverErrors?: readonly MigrationFieldValidationError[]
  readonly stale: boolean
  readonly hint?: ReactNode
}) {
  const errorId = `${id}-errors`
  const invalid = !stale && serverErrors.some((error) => error.severity === 'error')
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className={FIELD_LABEL}>
        {label}
      </label>
      <select
        id={id}
        value={value}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={serverErrors.length > 0 ? errorId : undefined}
        onChange={(event) => onChange(event.target.value)}
        className={FIELD}
      >
        {placeholder ? <option value="">{placeholder}</option> : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {original ? <OriginalNote id={`${id}-original`}>{original}</OriginalNote> : null}
      {hint ? <p className="text-[11px] text-[var(--hm-text-muted)]">{hint}</p> : null}
      <FieldMessages id={errorId} serverErrors={serverErrors} stale={stale} />
    </div>
  )
}
