import { useState, type FormEvent } from 'react'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { FACTS_GRID, Fact, FormError, Notice, Panel, TextField } from '../reservations/reservationUi'
import { describeUnit, formatMoneyOrUnavailable, isRealIsoDate, sameDisposalDraft } from './adjustmentFormat'
import type { DisposalDraftView, DisposalPieceView, DisposalReviewView, LoadView, OperationView, ReviewView } from './adjustmentTypes'
import { Badge, CostValue, EffectList, IssueList, LoadGate, OperationNotice, StepActions, TextAreaField } from './adjustmentUi'
import { useFocusWhen } from './useFocusWhen'

export interface DisposalPanelProps {
  readonly piece: LoadView<DisposalPieceView>
  readonly businessDate: string
  readonly draft: DisposalDraftView
  readonly onDraftChange: (draft: DisposalDraftView) => void
  readonly review: ReviewView<DisposalReviewView>
  readonly operation: OperationView
  readonly onRetry: () => void
  readonly onRequestReview: (draft: DisposalDraftView) => void
  readonly onConfirm: (review: DisposalReviewView) => void
  readonly onCancel: () => void
  readonly onReloadPiece?: () => void
}

type FieldError = { readonly field: 'date' | 'reason'; readonly message: string }

const FIELD_IDS = { date: 'descarte-data', reason: 'descarte-motivo' } as const
const MAX_REASON = 500

function validateDraft(draft: DisposalDraftView, businessDate: string): FieldError | null {
  if (!isRealIsoDate(draft.date) || draft.date > businessDate) {
    return { field: 'date', message: 'Informe a data do descarte, sem datas futuras.' }
  }
  if (draft.reason.trim() === '') {
    return { field: 'reason', message: 'Informe o motivo do descarte.' }
  }
  return null
}

function DisposalBody({
  piece,
  businessDate,
  draft,
  onDraftChange,
  review,
  operation,
  onRequestReview,
  onConfirm,
  onCancel,
  onReloadPiece,
}: Omit<DisposalPanelProps, 'piece' | 'onRetry'> & { readonly piece: DisposalPieceView }) {
  const [error, setError] = useState<FieldError | null>(null)
  const [acknowledged, setAcknowledged] = useState<DisposalReviewView | null>(null)
  const result = review.status === 'ready' ? review.result : null
  const headingRef = useFocusWhen<HTMLHeadingElement>(result)
  const locked = operation.status === 'saving' || operation.status === 'uncertain' || operation.status === 'done'
  const reviewing = review.status === 'loading'
  const stale = result !== null && !sameDisposalDraft(result.forDraft, draft)
  const costUnavailable = result !== null && (result.remainingCostCents === null || result.coverage === 'partial')
  const needsAck = costUnavailable && acknowledged !== result
  const canConfirm =
    result !== null && !stale && result.blockers.length === 0 && !needsAck && operation.status !== 'version_conflict' && !locked
  const errorId = 'descarte-erro'

  function edit(patch: Partial<DisposalDraftView>) {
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

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Panel
        id="descarte-titulo"
        title={`Descartar ${piece.label}`}
        note="O descarte dá baixa física e reconhece o custo restante como perda gerencial. Ele não cria saída nem entrada de caixa."
      >
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="attention">{piece.statusLabel}</Badge>
          <Badge>Ciclo {piece.cycleNumber}</Badge>
        </div>
        <dl className={FACTS_GRID}>
          <Fact label="Identificação" value={describeUnit(piece.sku, piece.serial)} />
          <Fact label="Versão da peça" value={String(piece.version)} />
          <Fact
            label="Custo remanescente"
            value={<CostValue cents={piece.remainingCostCents} label="Custo desconhecido" />}
            note={piece.costNote}
          />
        </dl>
        {piece.remainingCostCents === null ? (
          <Notice>
            O custo desta peça é desconhecido. A baixa física pode ser registrada, mas a perda fica sem valor apurado e a cobertura
            do resultado é parcial. Isso não é R$ 0,00.
          </Notice>
        ) : null}

        <form onSubmit={handleSubmit} noValidate aria-busy={reviewing || operation.status === 'saving'} className="flex flex-col gap-4">
          <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4 border-0 p-0">
            <legend className="mb-2 text-sm font-bold text-[var(--hm-text)]">Dados do descarte</legend>
            <TextField
              id={FIELD_IDS.date}
              label="Data do descarte"
              type="date"
              value={draft.date}
              max={businessDate}
              onChange={(value) => edit({ date: value })}
              invalid={error?.field === 'date'}
              describedBy={errorId}
            />
            <TextAreaField
              id={FIELD_IDS.reason}
              label="Motivo do descarte"
              value={draft.reason}
              maxLength={MAX_REASON}
              onChange={(value) => edit({ reason: value })}
              invalid={error?.field === 'reason'}
              describedBy={errorId}
              hint={`${draft.reason.length} de ${MAX_REASON} caracteres. Fica no histórico da peça.`}
            />
          </fieldset>

          <FormError id={errorId} message={error?.message ?? null} />

          <StepActions>
            <button type="button" onClick={onCancel} disabled={operation.status === 'saving'} className={SECONDARY_BUTTON}>
              Voltar
            </button>
            <button type="submit" disabled={locked || reviewing} className={result && !stale ? SECONDARY_BUTTON : PRIMARY_BUTTON}>
              {reviewing ? 'Calculando efeitos…' : result ? 'Revisar de novo' : 'Revisar efeito do descarte'}
            </button>
          </StepActions>
        </form>
      </Panel>

      {review.status === 'loading' ? (
        <p role="status" className="hm-surface rounded-2xl p-4 text-sm font-semibold text-[var(--hm-text-secondary)]">
          Calculando o efeito do descarte…
        </p>
      ) : null}

      {review.status === 'error' ? (
        <div role="alert" className="hm-badge-attention flex flex-col items-start gap-2 rounded-2xl p-4 text-sm">
          <strong>Não foi possível revisar o descarte.</strong>
          <span className="break-words">{review.message}</span>
          <button type="button" onClick={() => onRequestReview(draft)} className={SECONDARY_BUTTON}>
            Tentar revisar de novo
          </button>
        </div>
      ) : null}

      {result ? (
        <Panel id="descarte-revisao" title="Revisão do descarte" note={`Calculada sobre a versão ${result.itemVersion} da peça.`}>
          <h3 ref={headingRef} tabIndex={-1} className="sr-only">
            Resultado da revisão
          </h3>

          {stale ? (
            <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
              <strong>Revisão desatualizada.</strong> Você mudou a data ou o motivo depois de revisar. Use “Revisar de novo” antes de
              confirmar.
            </p>
          ) : null}

          <dl className={FACTS_GRID}>
            <Fact
              label="Perda gerencial"
              value={<CostValue cents={result.remainingCostCents} label="Perda sem valor apurado" />}
              note="Sem movimento de caixa"
            />
            <Fact
              label="Cobertura do resultado"
              value={result.coverage === 'complete' ? 'Completa' : 'Parcial'}
              note={result.coverage === 'partial' ? 'Há valor desconhecido nesta baixa' : undefined}
            />
          </dl>

          <section aria-labelledby="descarte-efeitos" className="flex flex-col gap-2">
            <h3 id="descarte-efeitos" className="text-sm font-bold text-[var(--hm-text)]">
              Efeitos por fato
            </h3>
            <EffectList effects={result.effects} label="Efeitos do descarte" />
          </section>

          <IssueList items={result.blockers} tone="blocker" label="Bloqueios da revisão" />
          <IssueList items={result.warnings} tone="warning" label="Avisos da revisão" />

          {costUnavailable ? (
            <label className="hm-badge-attention flex min-h-11 cursor-pointer items-start gap-3 rounded-xl p-3 text-sm font-semibold">
              <input
                type="checkbox"
                checked={acknowledged === result}
                disabled={locked}
                onChange={(event) => setAcknowledged(event.target.checked ? result : null)}
                className="mt-0.5 h-5 w-5 shrink-0"
              />
              <span>
                Entendo que a baixa será registrada, mas a perda ficará sem valor apurado
                {result.remainingCostCents !== null ? ` (${formatMoneyOrUnavailable(result.remainingCostCents)} conhecidos)` : ''} e a
                cobertura do resultado será parcial.
              </span>
            </label>
          ) : null}

          <OperationNotice operation={operation} noun="A peça" onReload={onReloadPiece} />

          {operation.status === 'done' ? (
            <StepActions>
              <button type="button" onClick={onCancel} className={PRIMARY_BUTTON}>
                Concluir
              </button>
            </StepActions>
          ) : (
            <StepActions>
              <button type="button" disabled={!canConfirm} onClick={() => onConfirm(result)} className={PRIMARY_BUTTON}>
                {operation.status === 'saving' ? 'Gravando…' : 'Confirmar descarte'}
              </button>
            </StepActions>
          )}
        </Panel>
      ) : review.status === 'idle' ? (
        <Notice>O efeito aparece depois de “Revisar efeito do descarte”. Nada é gravado antes da sua confirmação.</Notice>
      ) : null}

      {!result ? <OperationNotice operation={operation} noun="A peça" onReload={onReloadPiece} /> : null}
    </div>
  )
}

export function DisposalPanel({ piece, onRetry, ...rest }: DisposalPanelProps) {
  return (
    <LoadGate
      state={piece}
      title="Não foi possível carregar a peça"
      loadingLabel="Carregando a peça…"
      emptyMessage="Nenhuma peça selecionada para descarte."
      onRetry={onRetry}
    >
      {(data) => <DisposalBody key={`${data.itemId}-${data.version}`} piece={data} {...rest} />}
    </LoadGate>
  )
}
