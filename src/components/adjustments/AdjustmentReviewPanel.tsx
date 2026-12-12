import { useState, type FormEvent } from 'react'
import { parseBrlInputToCents } from '../../domain/acquisitions'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { FACTS_GRID, Fact, FormError, Notice, Panel, TextField } from '../reservations/reservationUi'
import { formatMoneyOrUnavailable, isRealIsoDate, sameAdjustmentDraft } from './adjustmentFormat'
import type { AdjustmentDraftView, AdjustmentReviewView, OperationView, ReviewView } from './adjustmentTypes'
import { EffectList, IssueList, OperationNotice, StepActions } from './adjustmentUi'
import { useFocusWhen } from './useFocusWhen'

export interface AdjustmentReviewPanelProps {
  readonly saleCode: string
  /** Unidades devolvidas, só para identificar o que está sendo revisado. */
  readonly lineLabels: readonly string[]
  /** Data de negócio de hoje (AAAA-MM-DD): limite das datas informadas. */
  readonly businessDate: string
  readonly draft: AdjustmentDraftView
  readonly onDraftChange: (draft: AdjustmentDraftView) => void
  readonly review: ReviewView<AdjustmentReviewView>
  readonly operation: OperationView
  readonly onRequestReview: (draft: AdjustmentDraftView) => void
  readonly onConfirm: (review: AdjustmentReviewView) => void
  readonly onCancel: () => void
  /** Recarrega a venda depois de um conflito de versão. */
  readonly onReloadSale?: () => void
}

type FieldError = { readonly field: 'reversalDate' | 'refundDate' | 'refundAmount'; readonly message: string }

const FIELD_IDS = {
  reversalDate: 'estorno-data',
  refundDate: 'estorno-reembolso-data',
  refundAmount: 'estorno-reembolso-valor',
} as const

/** Validação só de formato e de data futura; limites e saldo vêm da revisão do servidor. */
function validateDraft(draft: AdjustmentDraftView, businessDate: string): FieldError | null {
  if (!isRealIsoDate(draft.reversalDate) || draft.reversalDate > businessDate) {
    return { field: 'reversalDate', message: 'Informe a data efetiva do estorno, sem datas futuras.' }
  }
  if (!draft.includeRefund) return null
  if (!isRealIsoDate(draft.refundDate) || draft.refundDate > businessDate) {
    return { field: 'refundDate', message: 'Informe a data em que o dinheiro saiu, sem datas futuras.' }
  }
  const parsed = parseBrlInputToCents(draft.refundAmount)
  if (!parsed.ok) return { field: 'refundAmount', message: parsed.error }
  if (parsed.value === null || parsed.value <= 0) {
    return { field: 'refundAmount', message: 'Informe o valor positivo que foi devolvido ao cliente (ex.: 500,00).' }
  }
  return null
}

export function AdjustmentReviewPanel({
  saleCode,
  lineLabels,
  businessDate,
  draft,
  onDraftChange,
  review,
  operation,
  onRequestReview,
  onConfirm,
  onCancel,
  onReloadSale,
}: AdjustmentReviewPanelProps) {
  const [error, setError] = useState<FieldError | null>(null)
  const result = review.status === 'ready' ? review.result : null
  const headingRef = useFocusWhen<HTMLHeadingElement>(result)
  const locked = operation.status === 'saving' || operation.status === 'uncertain' || operation.status === 'done'
  const reviewing = review.status === 'loading'
  const stale = result !== null && !sameAdjustmentDraft(result.forDraft, draft)
  const canConfirm =
    result !== null && !stale && result.blockers.length === 0 && operation.status !== 'version_conflict' && !locked

  function edit(patch: Partial<AdjustmentDraftView>) {
    setError(null)
    onDraftChange({ ...draft, ...patch })
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (locked || reviewing) return
    const invalid = validateDraft(draft, businessDate)
    setError(invalid)
    if (invalid) {
      document.getElementById(FIELD_IDS[invalid.field])?.focus()
      return
    }
    onRequestReview(draft)
  }

  const errorId = 'estorno-erro'

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Panel
        id="estorno-titulo"
        title={`Estorno gerencial da venda ${saleCode}`}
        note="Informe as datas e os valores como aconteceram. O sistema mostra o efeito de cada fato antes de gravar."
      >
        {lineLabels.length > 0 ? (
          <div className="flex flex-col gap-1">
            <p className="text-xs text-[var(--hm-text-muted)]">Unidades devolvidas</p>
            <ul aria-label="Unidades devolvidas" className="flex flex-wrap gap-1.5">
              {lineLabels.map((label) => (
                <li key={label} className="hm-surface-subtle rounded-full px-2.5 py-0.5 text-xs font-semibold break-words text-[var(--hm-text)]">
                  {label}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <form onSubmit={handleSubmit} noValidate aria-busy={reviewing || operation.status === 'saving'} className="flex flex-col gap-4">
          <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4 border-0 p-0">
            <legend className="mb-2 text-sm font-bold text-[var(--hm-text)]">Estorno</legend>
            <TextField
              id={FIELD_IDS.reversalDate}
              label="Data efetiva do estorno"
              type="date"
              value={draft.reversalDate}
              max={businessDate}
              onChange={(value) => edit({ reversalDate: value })}
              invalid={error?.field === 'reversalDate'}
              describedBy={errorId}
            />

            <div className="flex flex-col gap-3">
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold text-[var(--hm-text)]">
                <input
                  type="checkbox"
                  checked={draft.includeRefund}
                  onChange={(event) => edit({ includeRefund: event.target.checked })}
                  className="h-5 w-5 shrink-0"
                />
                Houve reembolso efetivo ao cliente
              </label>
              {draft.includeRefund ? (
                <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2">
                  <TextField
                    id={FIELD_IDS.refundDate}
                    label="Data em que o dinheiro saiu"
                    type="date"
                    value={draft.refundDate}
                    max={businessDate}
                    onChange={(value) => edit({ refundDate: value })}
                    invalid={error?.field === 'refundDate'}
                    describedBy={errorId}
                  />
                  <TextField
                    id={FIELD_IDS.refundAmount}
                    label="Valor devolvido ao cliente (R$)"
                    inputMode="decimal"
                    placeholder="0,00"
                    value={draft.refundAmount}
                    onChange={(value) => edit({ refundAmount: value })}
                    invalid={error?.field === 'refundAmount'}
                    describedBy={errorId}
                  />
                </div>
              ) : (
                <p className="text-xs text-[var(--hm-text-secondary)]">
                  Sem reembolso, o estorno só cancela o saldo a receber e não mexe no caixa.
                </p>
              )}
            </div>
          </fieldset>

          <FormError id={errorId} message={error?.message ?? null} />

          <StepActions>
            <button type="button" onClick={onCancel} disabled={operation.status === 'saving'} className={SECONDARY_BUTTON}>
              Voltar
            </button>
            <button type="submit" disabled={locked || reviewing} className={result && !stale ? SECONDARY_BUTTON : PRIMARY_BUTTON}>
              {reviewing ? 'Calculando efeitos…' : result ? 'Revisar de novo' : 'Revisar efeitos'}
            </button>
          </StepActions>
        </form>
      </Panel>

      {review.status === 'loading' ? (
        <p role="status" className="hm-surface rounded-2xl p-4 text-sm font-semibold text-[var(--hm-text-secondary)]">
          Calculando os efeitos do estorno…
        </p>
      ) : null}

      {review.status === 'error' ? (
        <div role="alert" className="hm-badge-attention flex flex-col items-start gap-2 rounded-2xl p-4 text-sm">
          <strong>Não foi possível revisar o estorno.</strong>
          <span className="break-words">{review.message}</span>
          <button type="button" onClick={() => onRequestReview(draft)} className={SECONDARY_BUTTON}>
            Tentar revisar de novo
          </button>
        </div>
      ) : null}

      {result ? (
        <Panel id="estorno-revisao" title="Revisão do estorno" note={`Calculada sobre a versão ${result.saleVersion} da venda.`}>
          <h3 ref={headingRef} tabIndex={-1} className="sr-only">
            Resultado da revisão
          </h3>

          {stale ? (
            <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
              <strong>Revisão desatualizada.</strong> Você mudou datas ou valores depois de revisar. Use “Revisar de novo” para
              conferir os efeitos antes de confirmar.
            </p>
          ) : null}

          <dl className={FACTS_GRID}>
            <Fact
              label="Saldo a cancelar"
              value={formatMoneyOrUnavailable(result.balanceToCancelCents)}
              note="Sem movimento de caixa"
            />
            <Fact
              label="Reembolso efetivo"
              value={result.forDraft.includeRefund ? formatMoneyOrUnavailable(result.effectiveRefundCents) : 'Sem reembolso'}
              note={result.forDraft.includeRefund ? 'Saída real de caixa' : undefined}
            />
            <Fact label="Teto de reembolso" value={formatMoneyOrUnavailable(result.refundCeilingCents)} note="Pago pelo cliente, menos reembolsos anteriores" />
            <Fact
              label="Taxas e fretes efetivos"
              value={formatMoneyOrUnavailable(result.retainedChargesCents)}
              note="Ficam como encargo, sem recuperação automática"
            />
          </dl>

          <section aria-labelledby="estorno-efeitos" className="flex flex-col gap-2">
            <h3 id="estorno-efeitos" className="text-sm font-bold text-[var(--hm-text)]">
              Efeitos por fato
            </h3>
            <EffectList effects={result.effects} label="Efeitos do estorno" />
          </section>

          <IssueList items={result.blockers} tone="blocker" label="Bloqueios da revisão" />
          <IssueList items={result.warnings} tone="warning" label="Avisos da revisão" />

          <OperationNotice operation={operation} noun="A venda" onReload={onReloadSale} />

          {operation.status === 'done' ? (
            <StepActions>
              <button type="button" onClick={onCancel} className={PRIMARY_BUTTON}>
                Concluir
              </button>
            </StepActions>
          ) : (
            <StepActions>
              <button
                type="button"
                disabled={!canConfirm}
                onClick={() => onConfirm(result)}
                className={PRIMARY_BUTTON}
              >
                {operation.status === 'saving' ? 'Gravando…' : 'Confirmar estorno gerencial'}
              </button>
            </StepActions>
          )}
        </Panel>
      ) : review.status === 'idle' ? (
        <Notice>Os efeitos aparecem depois de “Revisar efeitos”. Nada é gravado antes da sua confirmação.</Notice>
      ) : null}

      {!result ? <OperationNotice operation={operation} noun="A venda" onReload={onReloadSale} /> : null}
    </div>
  )
}
