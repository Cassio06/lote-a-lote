import type { ReactNode } from 'react'
import './adjustments.css'
import { formatIsoDatePtBr } from '../../domain/acquisitions'
import type { MoneyCents } from '../../domain/contracts'
import { ReadError } from '../exchanges/exchangeUi'
import { FIELD, FIELD_LABEL, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, CheckCircleIcon, RefreshIcon } from '../Icons'
import { CASH_MOVEMENT_LABELS, EFFECT_KIND_LABELS, formatCompetenceMonth, formatMoneyOrUnavailable } from './adjustmentFormat'
import type { EffectLineView, LoadView, OperationView, ReviewFactView } from './adjustmentTypes'

const BADGE = 'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold'

export function Badge({
  tone = 'neutral',
  children,
}: {
  readonly tone?: 'neutral' | 'action' | 'gain' | 'attention'
  readonly children: ReactNode
}) {
  const toneClass =
    tone === 'gain'
      ? 'hm-badge-gain'
      : tone === 'action'
        ? 'hm-badge-action'
        : tone === 'attention'
          ? 'hm-badge-attention'
          : 'hm-surface-subtle text-[var(--hm-text-secondary)]'
  return <span className={`${BADGE} ${toneClass}`}>{children}</span>
}

/**
 * Carregamento, vazio e erro de leitura de um painel. `children` só roda com dados prontos,
 * então o conteúdo nunca aparece com valores parciais.
 */
export function LoadGate<T>({
  state,
  title,
  loadingLabel,
  emptyMessage,
  onRetry,
  children,
}: {
  readonly state: LoadView<T>
  readonly title: string
  readonly loadingLabel: string
  readonly emptyMessage: string
  readonly onRetry: () => void
  readonly children: (data: T) => ReactNode
}) {
  if (state.status === 'loading') {
    return (
      <section aria-busy="true" className="hm-surface flex flex-col gap-3 rounded-2xl p-4 sm:p-6">
        <p role="status" className="text-sm font-semibold text-[var(--hm-text-secondary)]">
          {loadingLabel}
        </p>
        <div aria-hidden="true" className="flex flex-col gap-2">
          <div className="hm-surface-subtle h-4 w-2/3 animate-pulse rounded" />
          <div className="hm-surface-subtle h-4 w-1/2 animate-pulse rounded" />
          <div className="hm-surface-subtle h-16 w-full animate-pulse rounded-xl" />
        </div>
      </section>
    )
  }
  if (state.status === 'error') {
    return <ReadError title={title} message={state.message} onRetry={onRetry} />
  }
  if (state.status === 'empty') {
    return (
      <section className="hm-surface rounded-2xl p-5">
        <p role="status" className="text-sm text-[var(--hm-text-secondary)]">
          {state.message ?? emptyMessage}
        </p>
      </section>
    )
  }
  return <>{children(state.data)}</>
}

/** Custo: ausente é "não apurado" e zero precisa estar confirmado pelo servidor. */
export function CostValue({ cents, label = 'Custo não apurado' }: { readonly cents: MoneyCents | null; readonly label?: string }) {
  if (cents === null) {
    return <span className="text-[var(--hm-attention)]">{label}</span>
  }
  return (
    <>
      {formatMoneyOrUnavailable(cents)}
      {cents === 0 ? <span className="font-normal text-[var(--hm-text-secondary)]"> · zero confirmado</span> : null}
    </>
  )
}

export function IssueList({
  items,
  tone,
  label,
}: {
  readonly items: readonly string[]
  readonly tone: 'blocker' | 'warning'
  readonly label: string
}) {
  if (items.length === 0) return null
  return (
    <ul aria-label={label} className="flex flex-col gap-4">
      {items.map((item, index) => (
        <li key={`${index}-${item}`} className="hm-badge-attention flex items-start gap-2 rounded-xl p-3 text-sm">
          <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">
            <strong>{tone === 'blocker' ? 'Bloqueia a confirmação: ' : 'Atenção: '}</strong>
            {item}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Fatos de uma revisão, cada um com data efetiva, competência e valor próprios. */
export function EffectList({ effects, label }: { readonly effects: readonly EffectLineView[]; readonly label: string }) {
  if (effects.length === 0) {
    return (
      <p className="hm-surface-subtle rounded-xl p-3 text-sm text-[var(--hm-text-secondary)]">
        A revisão não devolveu nenhum efeito para exibir.
      </p>
    )
  }
  return (
    <ul aria-label={label} className="flex flex-col gap-2">
      {effects.map((effect) => (
        <li key={effect.key} className="hm-surface-subtle flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold text-[var(--hm-text)]">{effect.label || EFFECT_KIND_LABELS[effect.kind]}</span>
            <Badge tone={effect.cashMovement === 'none' ? 'neutral' : 'attention'}>{CASH_MOVEMENT_LABELS[effect.cashMovement]}</Badge>
          </div>
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="min-w-0">
              <dt className="text-xs text-[var(--hm-text-muted)]">Data efetiva</dt>
              <dd className="text-sm font-semibold break-words tabular-nums text-[var(--hm-text)]">
                {effect.effectiveDate ? formatIsoDatePtBr(effect.effectiveDate) : 'Não informada'}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-[var(--hm-text-muted)]">Competência</dt>
              <dd className="text-sm font-semibold break-words text-[var(--hm-text)]">
                {formatCompetenceMonth(effect.competenceMonth)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-[var(--hm-text-muted)]">Valor</dt>
              <dd
                className={`text-sm font-bold break-words tabular-nums ${effect.amountCents === null ? 'text-[var(--hm-attention)]' : 'text-[var(--hm-text)]'}`}
              >
                {formatMoneyOrUnavailable(effect.amountCents)}
              </dd>
            </div>
          </dl>
          {effect.note ? <p className="text-xs break-words text-[var(--hm-text-secondary)]">{effect.note}</p> : null}
        </li>
      ))}
    </ul>
  )
}

/** Números da revisão calculados pelo domínio; ausência aparece como "não apurado". */
export function ReviewFacts({ facts }: { readonly facts: readonly ReviewFactView[] }) {
  return (
    <dl className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 lg:gap-6">
      {facts.map((fact) => (
        <div key={fact.key} className="hm-surface-subtle min-w-0 rounded-2xl p-4 sm:p-6">
          <dt className="text-sm text-[var(--hm-text-secondary)]">{fact.label}</dt>
          <dd className="mt-2 break-words text-xl leading-tight font-semibold tabular-nums">
            {fact.text ?? formatMoneyOrUnavailable(fact.cents, fact.emptyLabel)}
          </dd>
          {fact.note ? <dd className="mt-2 text-xs text-[var(--hm-text-secondary)]">{fact.note}</dd> : null}
        </div>
      ))}
    </dl>
  )
}

/**
 * Resultado do envio. Conflito de versão, falha definitiva e resultado incerto têm texto e
 * ação próprios: só o primeiro oferece recarregar, e o incerto manda consultar, não repetir.
 */
export function OperationNotice({
  operation,
  noun,
  onReload,
}: {
  readonly operation: OperationView
  readonly noun: string
  readonly onReload?: () => void
}) {
  switch (operation.status) {
    case 'idle':
      return null
    case 'saving':
      return (
        <p role="status" className="hm-badge-action flex items-center gap-2 rounded-xl p-3 text-sm font-semibold">
          <RefreshIcon className="h-4 w-4 shrink-0 motion-safe:animate-spin" />
          Gravando… aguarde a resposta do servidor.
        </p>
      )
    case 'failed':
      return (
        <div role="alert" className="hm-badge-attention flex flex-col gap-1 rounded-xl p-3 text-sm">
          <strong>Não foi possível gravar.</strong>
          <span className="break-words">{operation.message}</span>
        </div>
      )
    case 'version_conflict':
      return (
        <div role="alert" className="hm-badge-attention flex flex-col items-start gap-2 rounded-xl p-3 text-sm">
          <strong>{noun} mudou depois desta revisão.</strong>
          <span className="break-words">
            {operation.message ?? 'Outra pessoa ou outra aba alterou o registro. Nada foi gravado por esta revisão. Carregue a versão atual e revise de novo.'}
          </span>
          {onReload ? (
            <button type="button" onClick={onReload} className={SECONDARY_BUTTON}>
              <RefreshIcon className="h-4 w-4 shrink-0" />
              Carregar versão atual
            </button>
          ) : null}
        </div>
      )
    case 'uncertain':
      return (
        <div role="alert" className="hm-badge-attention flex flex-col gap-1 rounded-xl p-3 text-sm">
          <strong>Resultado incerto.</strong>
          <span className="break-words">
            {operation.detail ?? 'A resposta do servidor não chegou. Não repita a gravação: consulte o resultado antes de qualquer nova tentativa.'}
          </span>
        </div>
      )
    case 'done':
      return (
        <p role="status" className="hm-badge-gain flex items-start gap-2 rounded-xl p-3 text-sm font-semibold">
          <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">{operation.message}</span>
        </p>
      )
  }
}

export function TextAreaField({
  id,
  label,
  value,
  onChange,
  invalid,
  describedBy,
  hint,
  maxLength,
}: {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly invalid: boolean
  readonly describedBy?: string
  readonly hint?: string
  readonly maxLength?: number
}) {
  const hintId = `${id}-hint`
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className={FIELD_LABEL}>
        {label}
      </label>
      <textarea
        id={id}
        rows={3}
        value={value}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={invalid}
        aria-describedby={[invalid ? describedBy : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined}
        className={`${FIELD} resize-y`}
      />
      {hint ? (
        <p id={hintId} className="text-xs text-[var(--hm-text-secondary)]">
          {hint}
        </p>
      ) : null}
    </div>
  )
}

/** Barra de ações do passo: cancelar/voltar à esquerda, ação principal por último. */
export function StepActions({ children }: { readonly children: ReactNode }) {
  return <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end [&>button]:w-full sm:[&>button]:w-auto">{children}</div>
}
