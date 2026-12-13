import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  AGING_BAND_LABELS,
  ALERT_RESOLUTION_NOTE_MAX_LENGTH,
  STOCK_ALERT_RESOLUTION_REASON_LABELS,
  type StockAlertListItem,
} from '../../alerts'
import { OPERATIONAL_STATUS_LABELS, formatIsoDatePtBr } from '../../domain/acquisitions'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { BandBadge, TagChip } from './alertsUi'
import {
  SNOOZE_PRESET_DAYS,
  addDaysToBusinessDate,
  alertStateTags,
  describePolicySnapshot,
  plural,
  snoozeBounds,
  validateResolutionNote,
  validateSnoozeDate,
} from './alertsModel'

export type AlertActionOutcome = { readonly ok: true } | { readonly ok: false; readonly message: string }

export interface AlertRowProps {
  readonly item: StockAlertListItem
  readonly businessDate: string
  /** Outra ação desta linha está em andamento: os botões ficam desativados para evitar envio duplo. */
  readonly busy: boolean
  readonly onMarkRead: (item: StockAlertListItem) => Promise<AlertActionOutcome>
  readonly onSnooze: (item: StockAlertListItem, until: string) => Promise<AlertActionOutcome>
  readonly onResolve: (item: StockAlertListItem, note: string) => Promise<AlertActionOutcome>
  readonly onOpenInventoryItem?: (itemId: string) => void
}

type Mode = 'idle' | 'snooze' | 'resolve'

export function AlertRow({ item, businessDate, busy, onMarkRead, onSnooze, onResolve, onOpenInventoryItem }: AlertRowProps) {
  const [mode, setMode] = useState<Mode>('idle')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<'read' | 'snooze' | 'resolve' | null>(null)
  const snoozeTrigger = useRef<HTMLButtonElement>(null)
  const resolveTrigger = useRef<HTMLButtonElement>(null)
  const idBase = useId()
  const resolved = item.status === 'resolved'
  const tags = alertStateTags(item)
  const working = busy || pending !== null

  const focusAfterClose = useRef<'snooze' | 'resolve' | null>(null)
  useEffect(() => {
    // Os botões só existem fora do formulário: o foco volta para o que abriu o formulário depois que ele some.
    if (mode !== 'idle' || focusAfterClose.current === null) return
    const target = focusAfterClose.current === 'snooze' ? snoozeTrigger.current : resolveTrigger.current
    focusAfterClose.current = null
    target?.focus()
  }, [mode])

  function closeForm(returnFocusTo?: 'snooze' | 'resolve') {
    focusAfterClose.current = returnFocusTo ?? null
    setMode('idle')
    setError(null)
  }

  async function runRead() {
    setError(null)
    setPending('read')
    const outcome = await onMarkRead(item)
    setPending(null)
    if (!outcome.ok) setError(outcome.message)
  }

  const title = `${item.itemSku} · ${item.itemTitle}`
  const isDimmed = item.suspensionReason !== null || resolved

  return (
    <li>
      <article
        aria-label={`${AGING_BAND_LABELS[item.band]}: ${title}`}
        data-alert-id={item.id}
        data-band={item.band}
        data-dim={isDimmed ? 'true' : 'false'}
        className="hm-surface hm-alt-row flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6"
      >
        <header className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <BandBadge band={item.band} />
            {tags.map((tag) => (
              <TagChip key={tag.id} tag={tag} />
            ))}
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold break-words text-[var(--hm-text)]">{item.itemTitle}</h3>
            <p className="text-xs break-words text-[var(--hm-text-secondary)]">
              {item.itemSku} · {item.itemCategory}
              {item.cycleNumber > 1 ? ` · ciclo ${item.cycleNumber}` : ''} · unidade {OPERATIONAL_STATUS_LABELS[item.itemOperationalStatus].toLowerCase()}
            </p>
          </div>
        </header>

        <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
          <div className="flex min-w-0 gap-1">
            <dt className="font-semibold text-[var(--hm-text-secondary)]">Avisado em:</dt>
            <dd className="text-[var(--hm-text)]">
              {formatIsoDatePtBr(item.triggeredBusinessDate)} · {plural(item.triggeredAgeDays, 'dia', 'dias')} em estoque
            </dd>
          </div>
          <div className="flex min-w-0 gap-1 sm:col-span-2">
            <dt className="font-semibold text-[var(--hm-text-secondary)]">Limites aplicados:</dt>
            <dd className="min-w-0 break-words text-[var(--hm-text)]">{describePolicySnapshot(item)}</dd>
          </div>
          {item.skippedLowerBands.length > 0 ? (
            <div className="flex min-w-0 gap-1 sm:col-span-2" data-fact="skipped">
              <dt className="font-semibold text-[var(--hm-text-secondary)]">Faixas puladas:</dt>
              <dd className="min-w-0 break-words text-[var(--hm-text)]">
                {item.skippedLowerBands.map((band) => AGING_BAND_LABELS[band]).join(', ')} (sem aviso retroativo)
              </dd>
            </div>
          ) : null}
          {item.snoozeCount > 0 ? (
            <div className="flex min-w-0 gap-1">
              <dt className="font-semibold text-[var(--hm-text-secondary)]">Adiamentos:</dt>
              <dd className="text-[var(--hm-text)]">{item.snoozeCount}</dd>
            </div>
          ) : null}
          {item.suspensionReason ? (
            <div className="flex min-w-0 gap-1 sm:col-span-2" data-fact="suspension">
              <dt className="font-semibold text-[var(--hm-text-secondary)]">Suspensão:</dt>
              <dd className="min-w-0 break-words text-[var(--hm-text)]">
                {item.suspensionReason === 'reserved' ? 'Unidade reservada' : 'Unidade em manutenção'}. Informação derivada do estado atual; não é uma
                resolução e o aviso volta quando a unidade ficar disponível.
              </dd>
            </div>
          ) : null}
          {resolved ? (
            <div className="flex min-w-0 gap-1 sm:col-span-2" data-fact="resolution">
              <dt className="font-semibold text-[var(--hm-text-secondary)]">Resolução:</dt>
              <dd className="min-w-0 break-words text-[var(--hm-text)]">
                {item.resolutionReason ? STOCK_ALERT_RESOLUTION_REASON_LABELS[item.resolutionReason] : 'Resolvido'}
                {item.resolvedBusinessDate ? ` em ${formatIsoDatePtBr(item.resolvedBusinessDate)}` : ''}
                {item.resolutionNote ? `. Observação: ${item.resolutionNote}` : ''}
              </dd>
            </div>
          ) : null}
        </dl>

        {error ? (
          <p role="alert" className="hm-alt-band-critical rounded-lg p-2.5 text-xs font-semibold">
            {error}
          </p>
        ) : null}

        {!resolved && mode === 'idle' ? (
          <div className="flex flex-wrap gap-2">
            {item.status === 'unread' ? (
              <button
                type="button"
                className={SECONDARY_BUTTON}
                disabled={working}
                aria-label={`${pending === 'read' ? 'Marcando como lido' : 'Marcar como lido'}: ${title}`}
                onClick={() => void runRead()}
              >
                {pending === 'read' ? 'Marcando…' : 'Marcar como lido'}
              </button>
            ) : null}
            <button
              ref={snoozeTrigger}
              type="button"
              className={SECONDARY_BUTTON}
              disabled={working}
              aria-label={`Adiar: ${title}`}
              onClick={() => {
                setError(null)
                setMode('snooze')
              }}
            >
              Adiar
            </button>
            <button
              ref={resolveTrigger}
              type="button"
              className={PRIMARY_BUTTON}
              disabled={working}
              aria-label={`Resolver: ${title}`}
              onClick={() => {
                setError(null)
                setMode('resolve')
              }}
            >
              Resolver
            </button>
            {onOpenInventoryItem ? (
              <button type="button" className={SECONDARY_BUTTON} aria-label={`Abrir unidade: ${title}`} onClick={() => onOpenInventoryItem(item.itemId)}>
                Abrir unidade
              </button>
            ) : null}
          </div>
        ) : null}

        {resolved && onOpenInventoryItem ? (
          <div>
            <button type="button" className={SECONDARY_BUTTON} aria-label={`Abrir unidade: ${title}`} onClick={() => onOpenInventoryItem(item.itemId)}>
              Abrir unidade
            </button>
          </div>
        ) : null}

        {mode === 'snooze' ? (
          <SnoozeForm
            idBase={idBase}
            title={title}
            businessDate={businessDate}
            pending={pending === 'snooze'}
            onCancel={() => closeForm('snooze')}
            onSubmit={async (until) => {
              setError(null)
              setPending('snooze')
              const outcome = await onSnooze(item, until)
              setPending(null)
              if (!outcome.ok) setError(outcome.message)
              return outcome
            }}
          />
        ) : null}

        {mode === 'resolve' ? (
          <ResolveForm
            idBase={idBase}
            title={title}
            pending={pending === 'resolve'}
            onCancel={() => closeForm('resolve')}
            onSubmit={async (note) => {
              setError(null)
              setPending('resolve')
              const outcome = await onResolve(item, note)
              setPending(null)
              if (!outcome.ok) setError(outcome.message)
              return outcome
            }}
          />
        ) : null}
      </article>
    </li>
  )
}

function useFocusOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [])
  return ref
}

function SnoozeForm({
  idBase,
  title,
  businessDate,
  pending,
  onCancel,
  onSubmit,
}: {
  readonly idBase: string
  readonly title: string
  readonly businessDate: string
  readonly pending: boolean
  readonly onCancel: () => void
  readonly onSubmit: (until: string) => Promise<AlertActionOutcome>
}) {
  const [value, setValue] = useState('')
  const [touchedError, setTouchedError] = useState<string | null>(null)
  const dateRef = useFocusOnMount<HTMLInputElement>()
  const bounds = snoozeBounds(businessDate)
  const errorId = `${idBase}-snooze-error`
  const inputId = `${idBase}-snooze-date`

  async function submit(event: FormEvent) {
    event.preventDefault()
    const validation = validateSnoozeDate(value, businessDate)
    setTouchedError(validation)
    if (validation) {
      dateRef.current?.focus()
      return
    }
    await onSubmit(value)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onCancel()
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      onKeyDown={handleKeyDown}
      noValidate
      aria-label={`Adiar ${title}`}
      className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-3.5"
    >
      <p className="text-xs text-[var(--hm-text-secondary)]">
        O aviso sai da fila até a data escolhida e volta se a unidade ainda estiver na mesma faixa. Máximo de 365 dias.
      </p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Atalhos de adiamento">
        {SNOOZE_PRESET_DAYS.map((days) => {
          const date = addDaysToBusinessDate(businessDate, days)
          return (
            <button
              key={days}
              type="button"
              className={SECONDARY_BUTTON}
              aria-pressed={value === date}
              aria-label={`${days} dias, até ${formatIsoDatePtBr(date)}`}
              onClick={() => {
                setValue(date)
                setTouchedError(null)
              }}
            >
              {days} dias
            </button>
          )
        })}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={inputId} className={FIELD_LABEL}>
          Adiar até
        </label>
        <input
          ref={dateRef}
          id={inputId}
          type="date"
          value={value}
          min={bounds.min}
          max={bounds.max}
          onChange={(event) => {
            setValue(event.target.value)
            setTouchedError(null)
          }}
          aria-invalid={touchedError ? 'true' : undefined}
          aria-describedby={touchedError ? errorId : undefined}
          className={`${FIELD} sm:max-w-56`}
        />
        {touchedError ? (
          <p id={errorId} role="alert" className="text-xs font-semibold text-[var(--hm-attention)]">
            {touchedError}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={PRIMARY_BUTTON} disabled={pending}>
          {pending ? 'Adiando…' : 'Confirmar adiamento'}
        </button>
        <button type="button" className={SECONDARY_BUTTON} onClick={onCancel} disabled={pending}>
          Cancelar
        </button>
      </div>
    </form>
  )
}

function ResolveForm({
  idBase,
  title,
  pending,
  onCancel,
  onSubmit,
}: {
  readonly idBase: string
  readonly title: string
  readonly pending: boolean
  readonly onCancel: () => void
  readonly onSubmit: (note: string) => Promise<AlertActionOutcome>
}) {
  const [note, setNote] = useState('')
  const [touchedError, setTouchedError] = useState<string | null>(null)
  const noteRef = useFocusOnMount<HTMLTextAreaElement>()
  const noteId = `${idBase}-resolve-note`
  const errorId = `${idBase}-resolve-error`
  const overLimit = note.trim().length > ALERT_RESOLUTION_NOTE_MAX_LENGTH

  async function submit(event: FormEvent) {
    event.preventDefault()
    const validation = validateResolutionNote(note)
    setTouchedError(validation)
    if (validation) {
      noteRef.current?.focus()
      return
    }
    await onSubmit(note.trim())
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onCancel()
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      onKeyDown={handleKeyDown}
      noValidate
      aria-label={`Resolver ${title}`}
      className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-3.5"
    >
      <p className="text-xs text-[var(--hm-text-secondary)]">
        O aviso sai da fila e fica no histórico como resolvido manualmente. Se a unidade continuar na mesma faixa e ciclo, o aviso não é criado
        de novo. Uma venda, troca ou descarte resolve o aviso sozinho.
      </p>
      <div className="flex flex-col gap-1">
        <label htmlFor={noteId} className={FIELD_LABEL}>
          Observação (opcional)
        </label>
        <textarea
          ref={noteRef}
          id={noteId}
          value={note}
          rows={3}
          onChange={(event) => {
            setNote(event.target.value)
            setTouchedError(null)
          }}
          aria-invalid={touchedError || overLimit ? 'true' : undefined}
          aria-describedby={`${noteId}-count${touchedError ? ` ${errorId}` : ''}`}
          className={FIELD}
        />
        <p id={`${noteId}-count`} className={`text-xs tabular-nums ${overLimit ? 'font-semibold text-[var(--hm-attention)]' : 'text-[var(--hm-text-secondary)]'}`}>
          {note.trim().length}/{ALERT_RESOLUTION_NOTE_MAX_LENGTH} caracteres
        </p>
        {touchedError ? (
          <p id={errorId} role="alert" className="text-xs font-semibold text-[var(--hm-attention)]">
            {touchedError}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={PRIMARY_BUTTON} disabled={pending}>
          {pending ? 'Resolvendo…' : 'Confirmar resolução'}
        </button>
        <button type="button" className={SECONDARY_BUTTON} onClick={onCancel} disabled={pending}>
          Cancelar
        </button>
      </div>
    </form>
  )
}
