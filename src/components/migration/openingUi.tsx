import { describeImportNote } from './migrationModel'
import type { ReactNode } from 'react'
import type { OpeningFieldValidationError } from '../../migration'
import { AlertTriangleIcon } from '../Icons'
import { DECISION_LABELS } from './openingLabels'

/** Mensagens do servidor para um sujeito. Conferência antiga aparece esmaecida e rotulada. */
export function OpeningMessages({
  id,
  errors,
  stale,
  localMessage,
}: {
  readonly id?: string
  readonly errors: readonly OpeningFieldValidationError[]
  readonly stale: boolean
  readonly localMessage?: string | null
}) {
  if (errors.length === 0 && !localMessage) {
    return null
  }
  return (
    <ul id={id} className="flex min-w-0 flex-col gap-1">
      {localMessage ? (
        <li className="flex items-start gap-1 text-[11px] leading-snug font-semibold text-[var(--hm-attention)]">
          <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">Corrija: {localMessage}</span>
        </li>
      ) : null}
      {errors.map((error, index) => (
        <li
          key={`${error.code}-${error.field}-${index}`}
          className={`flex items-start gap-1 text-[11px] leading-snug ${
            stale ? 'text-[var(--hm-text-muted)]' : 'font-semibold text-[var(--hm-attention)]'
          }`}
        >
          <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">
            {stale ? 'Conferência anterior: ' : error.severity === 'warning' ? 'Aviso: ' : 'Erro: '}
            {describeImportNote(error.message)}
            {error.pendingDecisionId ? ` (decisão aberta: ${DECISION_LABELS[error.pendingDecisionId]})` : ''}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Opção de rádio com alvo de toque de 44px. Use dentro de `<fieldset>`. */
export function RadioOption({
  name,
  id,
  value,
  checked,
  onChange,
  children,
  disabled,
}: {
  readonly name: string
  readonly id: string
  readonly value: string
  readonly checked: boolean
  readonly onChange: (value: string) => void
  readonly children: ReactNode
  readonly disabled?: boolean
}) {
  return (
    <div className="relative flex min-h-11 min-w-0 items-center gap-2.5">
      <input
        id={id}
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={() => onChange(value)}
        className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--hm-action)]"
      />
      <label htmlFor={id} className="cursor-pointer text-xs leading-snug font-semibold text-[var(--hm-text)] after:absolute after:inset-0">
        {children}
      </label>
    </div>
  )
}

export function Fieldset({
  legend,
  children,
  className = '',
}: {
  readonly legend: string
  readonly children: ReactNode
  readonly className?: string
}) {
  return (
    <fieldset className={`flex min-w-0 flex-col gap-1 rounded-xl border border-[var(--hm-border)] p-3 ${className}`}>
      <legend className="px-1 text-xs font-semibold text-[var(--hm-text)]">{legend}</legend>
      {children}
    </fieldset>
  )
}
