import { WizardEditor, WizardSteps } from '../reservations/WizardLayout'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  formatBrlCents,
  generateIdempotencyKey,
  parseBrlInputToCents,
} from '../../domain/acquisitions'
import type { ExchangeResult, ExchangeReviewSnapshot, ExchangesService } from '../../exchanges/types'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { Notice } from '../reservations/reservationUi'
import {
  EMPTY_EXCHANGE_DRAFT,
  allocationEntriesOf,
  buildConfirmInput,
  buildReviewInput,
  canConfirmReview,
  checkManualAllocation,
  emptyReceived,
  isReviewStale,
  manualDraftFromSnapshot,
  manualKeyOf,
  validateExchangeDraft,
  type ExchangeDraft,
  type ExchangeReview,
  type ExchangeUnit,
  type ManualAllocationDraft,
  type ManualAllocationEntry,
  type ValidatedExchange,
} from './exchangeDraft'
import { ExchangeReviewPanel } from './ExchangeReviewPanel'
import { EXCHANGE_FORM_ID, ExchangeTermsForm } from './ExchangeTermsForm'
import { SummaryItem } from './exchangeUi'
import type { PendingExchangeController, PendingExchangeSnapshot } from './pendingExchangeController'

interface ExchangeComposerProps {
  readonly companyId: string
  readonly service: ExchangesService
  readonly controller: PendingExchangeController
  readonly snapshot: PendingExchangeSnapshot
  readonly units: readonly ExchangeUnit[]
  readonly businessDate: string | null
  /** Dados em releitura ou com falha: não revisar nem confirmar sobre eles. */
  readonly outdated: boolean
  /** Seleção das unidades e avisos, exibidos acima das condições. */
  readonly children: ReactNode
  readonly onRemoveUnit?: (itemId: string) => void
  /** Relê versões e disponibilidade das unidades escolhidas. */
  readonly onRefreshUnits: () => void
}

const REVIEW_FAILED = 'Não foi possível conferir a troca no servidor. Nada foi gravado.'

/** Totais de prévia local dos valores atribuídos; custo e rateio vêm só da revisão. */
function previewAgreed(draft: ExchangeDraft, units: readonly ExchangeUnit[]) {
  const sum = (values: readonly string[]): bigint | null => {
    let total = 0n
    for (const raw of values) {
      const parsed = parseBrlInputToCents(raw)
      if (!parsed.ok || parsed.value === null) return null
      total += BigInt(parsed.value)
    }
    return total
  }
  const out = units.length > 0 ? sum(units.map((unit) => draft.agreedOut[unit.itemId] ?? '')) : null
  const received = sum(draft.received.map((line) => line.agreed))
  let boot = 0n
  if (draft.bootChoice === 'received_now') {
    const parsed = parseBrlInputToCents(draft.bootAmount)
    boot = parsed.ok && parsed.value !== null ? BigInt(parsed.value) : 0n
  }
  return { out, received, boot }
}

export function ExchangeComposer({
  companyId,
  service,
  controller,
  snapshot,
  units,
  businessDate,
  outdated,
  children,
  onRemoveUnit,
  onRefreshUnits,
}: ExchangeComposerProps) {
  const [draft, setDraft] = useState<ExchangeDraft>(EMPTY_EXCHANGE_DRAFT)
  const [error, setError] = useState<{ fieldId: string; message: string } | null>(null)
  const [review, setReview] = useState<ExchangeReview | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [manual, setManual] = useState<ManualAllocationDraft | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [seenRevision, setSeenRevision] = useState(snapshot.revision)
  const receivedKey = useRef(1)
  const reviewSequence = useRef(0)
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const restoreFormFocus = useRef(false)

  // Um resultado definitivo encerra a revisão; o rascunho permanece e a conferência recomeça.
  if (seenRevision !== snapshot.revision) {
    setSeenRevision(snapshot.revision)
    setReview(null)
    setManual(null)
    setAcknowledged(false)
    setReviewing(false)
  }

  // Respostas de revisões anteriores a um resultado definitivo nunca valem para a próxima tela.
  useEffect(() => {
    reviewSequence.current += 1
  }, [snapshot.revision])

  const reviewId = review?.idempotencyKey ?? null
  useEffect(() => {
    if (reviewId) {
      reviewHeadingRef.current?.focus()
    } else if (restoreFormFocus.current) {
      restoreFormFocus.current = false
      document.getElementById('exchange-date')?.focus()
    }
  }, [reviewId])

  const locked = snapshot.marker !== null

  function update(patch: Partial<ExchangeDraft>) {
    setDraft((previous) => ({ ...previous, ...patch }))
    setError(null)
    setReviewError(null)
  }

  function addReceived() {
    receivedKey.current += 1
    update({ received: [...draft.received, emptyReceived(receivedKey.current)] })
  }

  function reject(fieldId: string, message: string) {
    setError({ fieldId, message })
    document.getElementById(fieldId)?.focus()
  }

  async function runReview(
    exchange: ValidatedExchange,
    entries: readonly ManualAllocationEntry[] | null,
  ) {
    reviewSequence.current += 1
    const sequence = reviewSequence.current
    setReviewing(true)
    setReviewError(null)
    let res: ExchangeResult<ExchangeReviewSnapshot>
    try {
      res = await service.reviewExchange(buildReviewInput(companyId, exchange, entries))
    } catch {
      res = { ok: false, code: 'unknown', message: REVIEW_FAILED }
    }
    // Pedido substituído (Editar dados, outra conferência ou resultado definitivo): descarta.
    if (sequence !== reviewSequence.current) return
    setReviewing(false)
    if (!res.ok) {
      if (res.code === 'session_expired') {
        controller.expireSession()
        return
      }
      setReviewError(res.message)
      return
    }
    setReview({
      exchange,
      snapshot: res.data,
      mode: entries ? 'manual' : 'proportional',
      manualKey: manualKeyOf(entries),
      idempotencyKey: generateIdempotencyKey('neg03-exchange'),
    })
    setAcknowledged(false)
  }

  function handleReview(event: FormEvent) {
    event.preventDefault()
    if (locked || outdated || reviewing || !businessDate) return
    controller.dismissResolution()
    const validation = validateExchangeDraft(draft, units, { businessDate })
    if (!validation.ok) {
      reject(validation.fieldId, validation.message)
      return
    }
    setError(null)
    setManual(null)
    void runReview(validation.exchange, null)
  }

  function handleEdit() {
    reviewSequence.current += 1
    restoreFormFocus.current = true
    // Uma revisão com pendências ou desatualizada deve reler as unidades antes do próximo passo.
    if (review && (!canConfirmReview(review) || isReviewStale(review, units))) {
      onRefreshUnits()
    }
    setReview(null)
    setManual(null)
    setAcknowledged(false)
    setReviewing(false)
    setReviewError(null)
  }

  const breakdown = review?.snapshot.breakdown ?? null
  const manualCheck =
    review && manual && breakdown
      ? checkManualAllocation(manual, breakdown.originCostBasisTotalCents, breakdown.bootReceivedCents)
      : null
  const shownKey = review ? (review.manualKey ?? manualKeyOf(allocationEntriesOf(review.snapshot))) : null
  const manualDirty =
    manualCheck !== null &&
    (manualCheck.entries === null || manualKeyOf(manualCheck.entries) !== shownKey)

  function handleStartManual() {
    if (!review) return
    setAcknowledged(false)
    setManual(manualDraftFromSnapshot(review.snapshot))
  }

  function handleApplyManual() {
    if (!review || !manualCheck?.exact || !manualCheck.entries) return
    void runReview(review.exchange, manualCheck.entries)
  }

  function handleBackToProportional() {
    if (!review) return
    setManual(null)
    setAcknowledged(false)
    if (review.mode === 'manual') {
      void runReview(review.exchange, null)
    }
  }

  function handleConfirm() {
    if (!review || reviewing) return
    if (!acknowledged || manualDirty || !canConfirmReview(review) || isReviewStale(review, units)) {
      return
    }
    const payload = buildConfirmInput(companyId, review)
    const reviewed = review.snapshot
    const totals = reviewed.breakdown!
    // A revisão permanece: se o armazenamento recusar, confirmar de novo usa a mesma chave.
    controller.submit({
      commandType: 'confirm_exchange',
      payload,
      deliveredLabels: reviewed.deliveredItems.map((item) => item.sku),
      receivedLabels: reviewed.receivedItems.map((item) => item.sku),
      originCostBasisTotalCents: totals.originCostBasisTotalCents,
      bootReceivedCents: totals.bootReceivedCents,
      carriedCostBasisTotalCents: totals.carriedCostBasisTotalCents,
    })
  }

  if (locked) {
    return (
      <Notice>
        Há uma confirmação pendente nesta empresa. Resolva-a no painel acima para registrar outra
        troca. O preenchimento fica guardado nesta tela.
      </Notice>
    )
  }

  if (review) {
    return (
      <>
        <WizardSteps review />
          <section
          aria-labelledby="titulo-revisao-troca"
          className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
        >
          <h2 id="titulo-revisao-troca" className="text-lg font-bold text-[var(--hm-text)]">
            Revisão da troca
          </h2>
          <ExchangeReviewPanel
            review={review}
            headingRef={reviewHeadingRef}
            stale={isReviewStale(review, units)}
            busy={reviewing}
            error={reviewError}
            manual={manual}
            manualCheck={manualCheck}
            manualDirty={manualDirty}
            manualErrorFieldId={manualCheck?.fieldError?.fieldId ?? null}
            acknowledged={acknowledged}
            onAcknowledge={setAcknowledged}
            onStartManual={handleStartManual}
            onManualChange={(next) => {
              setManual(next)
              setAcknowledged(false)
            }}
            onApplyManual={handleApplyManual}
            onBackToProportional={handleBackToProportional}
            onEdit={handleEdit}
            onConfirm={handleConfirm}
          />
        </section>
      </>
    )
  }

  const preview = previewAgreed(draft, units)
  const receivedSide = preview.received === null ? null : preview.received + preview.boot
  const difference = receivedSide !== null && preview.out !== null ? receivedSide - preview.out : null

  return (
    <>
      <WizardSteps review={false} />
      <WizardEditor
        issue={error}
        alert={
          !error && reviewError ? (
            <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm break-words">
              {reviewError} Nada foi gravado.
            </p>
          ) : null
        }
        summary={
          <>
            <SummaryItem
              label="Entregues (atribuído)"
              value={preview.out === null ? '—' : formatBrlCents(preview.out)}
            />
            <SummaryItem
              label="Recebidas + volta"
              value={receivedSide === null ? '—' : formatBrlCents(receivedSide)}
            />
            <SummaryItem
              label="Diferença"
              value={
                difference === null
                  ? '—'
                  : `${difference > 0n ? '+' : ''}${formatBrlCents(difference)}`
              }
            />
          </>
        }
        actions={<>
          {error ? (
            <button
              type="button"
              onClick={() => document.getElementById(error.fieldId)?.focus()}
              className={SECONDARY_BUTTON}
            >
              Ir ao campo
            </button>
          ) : null}
          <button
            type="submit"
            form={EXCHANGE_FORM_ID}
            disabled={!businessDate || outdated || reviewing}
            className={PRIMARY_BUTTON}
          >
            {reviewing ? 'Conferindo...' : 'Revisar troca'}
          </button>
        </>}
      >
        {children}

        <ExchangeTermsForm
          draft={draft}
          onChange={update}
          units={units}
          businessDate={businessDate}
          errorFieldId={error?.fieldId ?? null}
          onSubmit={handleReview}
          onAddReceived={addReceived}
          onRemoveUnit={onRemoveUnit}
        />
      </WizardEditor>
    </>
  )
}
