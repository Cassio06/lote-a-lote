import { InfoHint } from '../ui/InfoHint'
import { useId, type FormEvent, type ReactNode } from 'react'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { FormError, Notice, Panel } from '../reservations/reservationUi'
import type { CommandReviewView, OperationView, ReviewView } from './adjustmentTypes'
import { EffectList, IssueList, OperationNotice, ReviewFacts, StepActions } from './adjustmentUi'
import { useFocusWhen } from './useFocusWhen'

export interface FieldError {
  readonly fieldId: string
  readonly message: string
}

export interface CommandReviewShellProps<TDraft, TReview extends CommandReviewView<TDraft>> {
  readonly idPrefix: string
  readonly title: string
  readonly note: string
  /** Contexto acima do formulário (unidades, origem). */
  readonly intro?: ReactNode
  readonly legend: string
  /** Campos do formulário; o shell trava o conjunto quando há gravação em curso. */
  readonly fields: ReactNode
  readonly error: FieldError | null
  /** Valida e, se estiver tudo certo, pede a revisão. Retorna sem efeito se inválido. */
  readonly onSubmit: () => void
  readonly onRetryReview: () => void
  readonly onCancel: () => void
  readonly review: ReviewView<TReview>
  /** `true` quando o rascunho mudou depois da revisão exibida. */
  readonly stale: boolean
  readonly operation: OperationView
  readonly onConfirm: (review: TReview) => void
  readonly onReloadBase?: () => void
  /** Conteúdo extra na revisão, como uma ciência obrigatória, antes da confirmação. */
  readonly extraReview?: ReactNode
  /** Bloqueia a confirmação por uma condição própria da jornada. */
  readonly confirmBlocked?: boolean
  readonly labels: {
    readonly request: string
    readonly confirm: string
    readonly loading: string
    readonly reviewTitle: string
    /** Sujeito do conflito de versão, por exemplo "A venda". */
    readonly baseNoun: string
    readonly baseOf: string
  }
}

/**
 * Esqueleto das jornadas de comando pós-venda: formulário, revisão com efeitos por fato,
 * confirmação e resultado da gravação. A revisão é sempre o resultado injetado; o shell
 * não calcula valores nem datas de efeito.
 */
export function CommandReviewShell<TDraft, TReview extends CommandReviewView<TDraft>>({
  idPrefix,
  title,
  note,
  intro,
  legend,
  fields,
  error,
  onSubmit,
  onRetryReview,
  onCancel,
  review,
  stale,
  operation,
  onConfirm,
  onReloadBase,
  extraReview,
  confirmBlocked = false,
  labels,
}: CommandReviewShellProps<TDraft, TReview>) {
  const baseId = useId()
  const errorId = `${idPrefix}-erro`
  const result = review.status === 'ready' ? review.result : null
  const headingRef = useFocusWhen<HTMLHeadingElement>(result)
  const locked = operation.status === 'saving' || operation.status === 'uncertain' || operation.status === 'done'
  const reviewing = review.status === 'loading'
  const canConfirm =
    result !== null && !stale && result.blockers.length === 0 && !confirmBlocked && operation.status !== 'version_conflict' && !locked

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (locked || reviewing) return
    onSubmit()
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <section aria-labelledby={`${baseId}-titulo`} className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-5">
        <div className="flex min-w-0 items-center gap-2">
          <h2 id={`${baseId}-titulo`} className="text-lg font-bold break-words text-[var(--hm-text)]">{title}</h2>
          <InfoHint label={'Sobre ' + title}>{note}</InfoHint>
        </div>
        {intro}
        <form onSubmit={handleSubmit} noValidate aria-busy={reviewing || operation.status === 'saving'} className="adjustment-form flex flex-col gap-4">
          <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4 border-0 p-0">
            <legend className="mb-4 font-title text-base font-semibold text-[var(--hm-text)]">{legend}</legend>
            {fields}
          </fieldset>

          <FormError id={errorId} message={error?.message ?? null} />

          <StepActions>
            <button type="button" onClick={onCancel} disabled={operation.status === 'saving'} className={SECONDARY_BUTTON}>
              Voltar
            </button>
            <button type="submit" disabled={locked || reviewing} className={result ? SECONDARY_BUTTON : PRIMARY_BUTTON}>
              {reviewing ? 'Calculando efeitos…' : result ? 'Revisar de novo' : labels.request}
            </button>
          </StepActions>
        </form>
      </section>

      {review.status === 'loading' ? (
        <p role="status" className="hm-surface rounded-2xl p-4 text-sm font-semibold text-[var(--hm-text-secondary)]">
          {labels.loading}
        </p>
      ) : null}

      {review.status === 'error' ? (
        <div role="alert" className="hm-badge-attention flex flex-col items-start gap-2 rounded-2xl p-4 text-sm">
          <strong>Não foi possível revisar.</strong>
          <span className="break-words">{review.message}</span>
          <button type="button" onClick={onRetryReview} className={SECONDARY_BUTTON}>
            Tentar revisar de novo
          </button>
        </div>
      ) : null}

      {result ? (
        <Panel id={`${baseId}-revisao`} title={labels.reviewTitle} note={`Calculada sobre a versão ${result.baseVersion} ${labels.baseOf}.`}>
          <h3 ref={headingRef} tabIndex={-1} className="sr-only">
            Resultado da revisão
          </h3>

          {stale ? (
            <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
              <strong>Revisão desatualizada.</strong> Você mudou dados depois de revisar. Use “Revisar de novo” para conferir os efeitos
              antes de confirmar.
            </p>
          ) : null}

          <ReviewFacts facts={result.facts} />

          <section aria-labelledby={`${baseId}-efeitos`} className="flex flex-col gap-2">
            <h3 id={`${baseId}-efeitos`} className="text-sm font-bold text-[var(--hm-text)]">
              Efeitos por fato
            </h3>
            <EffectList effects={result.effects} label={`Efeitos: ${labels.reviewTitle}`} />
          </section>

          <IssueList items={result.blockers} tone="blocker" label="Bloqueios da revisão" />
          <IssueList items={result.warnings} tone="warning" label="Avisos da revisão" />

          {extraReview}

          <OperationNotice operation={operation} noun={labels.baseNoun} onReload={onReloadBase} />

          {operation.status === 'done' ? (
            <StepActions>
              <button type="button" onClick={onCancel} className={PRIMARY_BUTTON}>
                Concluir
              </button>
            </StepActions>
          ) : (
            <StepActions>
              <button type="button" disabled={!canConfirm} onClick={() => onConfirm(result)} className={PRIMARY_BUTTON}>
                {operation.status === 'saving' ? 'Gravando…' : labels.confirm}
              </button>
            </StepActions>
          )}
        </Panel>
      ) : review.status === 'idle' ? (
        <Notice>Os efeitos aparecem depois de “{labels.request}”. Nada é gravado antes da sua confirmação.</Notice>
      ) : null}

      {!result ? <OperationNotice operation={operation} noun={labels.baseNoun} onReload={onReloadBase} /> : null}
    </div>
  )
}
