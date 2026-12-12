import { useState } from 'react'
import { formatBrlCents } from '../../domain/acquisitions'
import { DISPOSAL_NOTE_MAX_LENGTH, DISPOSAL_REASON_OPTIONS, validateDisposalInput } from '../../domain/inventory'
import { FIELD, FIELD_LABEL } from '../finance/financeStyles'
import { FACTS_GRID, Fact, Notice, TextField } from '../reservations/reservationUi'
import { CommandReviewShell, type FieldError } from './CommandReviewShell'
import { describeUnit, sameDisposalDraft } from './adjustmentFormat'
import type { DisposalDraftView, DisposalPieceView, DisposalReviewView, LoadView, OperationView, ReviewView } from './adjustmentTypes'
import { Badge, CostValue, LoadGate, TextAreaField } from './adjustmentUi'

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

const DATE_ID = 'descarte-data'
const CODE_ID = 'descarte-motivo'
const NOTE_ID = 'descarte-observacao'

/** A conferência de formato é a do domínio de Estoque; só mapeamos o erro ao campo. */
function validate(draft: DisposalDraftView, piece: DisposalPieceView, businessDate: string): FieldError | null {
  const result = validateDisposalInput({
    reasonCode: draft.reasonCode,
    reasonNote: draft.reasonNote,
    disposalDate: draft.date,
    today: businessDate,
    cycleEntryDate: piece.cycleEntryDate,
  })
  if (result.ok) return null
  const codeKnown = DISPOSAL_REASON_OPTIONS.some((option) => option.value === draft.reasonCode)
  if (!codeKnown) return { fieldId: CODE_ID, message: result.error }
  const note = draft.reasonNote.trim()
  if (note.length > DISPOSAL_NOTE_MAX_LENGTH || (draft.reasonCode === 'other' && note === '')) {
    return { fieldId: NOTE_ID, message: result.error }
  }
  return { fieldId: DATE_ID, message: result.error }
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
  const stale = result !== null && !sameDisposalDraft(result.forDraft, draft)
  const costUnavailable = result !== null && (result.remainingCostCents === null || result.coverage === 'partial')
  const locked = operation.status === 'saving' || operation.status === 'uncertain' || operation.status === 'done'
  const errorId = 'descarte-erro'

  function edit(patch: Partial<DisposalDraftView>) {
    setError(null)
    onDraftChange({ ...draft, ...patch })
  }

  function submit() {
    const invalid = validate(draft, piece, businessDate)
    setError(invalid)
    if (invalid) {
      document.getElementById(invalid.fieldId)?.focus()
      return
    }
    onRequestReview(draft)
  }

  return (
    <CommandReviewShell
      idPrefix="descarte"
      title={`Descartar ${piece.label}`}
      note="O descarte dá baixa física e reconhece o custo restante como perda gerencial. Ele não cria saída nem entrada de caixa."
      legend="Dados do descarte"
      intro={
        <>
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
        </>
      }
      fields={
        <>
          <TextField
            id={DATE_ID}
            label="Data do descarte"
            type="date"
            value={draft.date}
            min={piece.cycleEntryDate ?? undefined}
            max={businessDate}
            onChange={(value) => edit({ date: value })}
            invalid={error?.fieldId === DATE_ID}
            describedBy={errorId}
          />
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={CODE_ID} className={FIELD_LABEL}>
              Motivo do descarte
            </label>
            <select
              id={CODE_ID}
              value={draft.reasonCode}
              onChange={(event) => edit({ reasonCode: event.target.value })}
              aria-invalid={error?.fieldId === CODE_ID}
              aria-describedby={error?.fieldId === CODE_ID ? errorId : undefined}
              className={FIELD}
            >
              <option value="">Escolha o motivo…</option>
              {DISPOSAL_REASON_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <TextAreaField
            id={NOTE_ID}
            label={draft.reasonCode === 'other' ? 'Descreva o motivo' : 'Observação (opcional)'}
            value={draft.reasonNote}
            maxLength={DISPOSAL_NOTE_MAX_LENGTH}
            onChange={(value) => edit({ reasonNote: value })}
            invalid={error?.fieldId === NOTE_ID}
            describedBy={errorId}
            hint={`${draft.reasonNote.length} de ${DISPOSAL_NOTE_MAX_LENGTH} caracteres. Fica no histórico da peça.`}
          />
        </>
      }
      error={error}
      onSubmit={submit}
      onRetryReview={() => onRequestReview(draft)}
      onCancel={onCancel}
      review={review}
      stale={stale}
      operation={operation}
      onConfirm={onConfirm}
      onReloadBase={onReloadPiece}
      confirmBlocked={costUnavailable && acknowledged !== result}
      extraReview={
        costUnavailable && result ? (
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
              {result.remainingCostCents !== null ? ` (${formatBrlCents(result.remainingCostCents)} conhecidos)` : ''} e a cobertura do
              resultado será parcial.
            </span>
          </label>
        ) : null
      }
      labels={{
        request: 'Revisar efeito do descarte',
        confirm: 'Confirmar descarte',
        loading: 'Calculando o efeito do descarte…',
        reviewTitle: 'Revisão do descarte',
        baseNoun: 'A peça',
        baseOf: 'da peça',
      }}
    />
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
