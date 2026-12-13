import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  isReviewVersionValidForContent,
  type MigrationConfirmationService,
  type MigrationFieldValidationError,
  type MigrationServiceResult,
  type ReviewMigrationBatchInput,
  type ReviewMigrationBatchResult,
} from '../../migration'
import type { MigrationResolution, PendingMigrationController } from './pendingMigrationController'
import {
  EMPTY_REVIEW_DRAFT,
  buildReviewInput,
  countLocalTextErrors,
  countSelectedRows,
  mapRowLabels,
  reconcileConflictDecisions,
  syncReviewDraft,
  updateExpenseRow,
  updateSalesRow,
  type ClearedDecision,
  type ExpenseDraftRow,
  type ReviewDraft,
  type ReviewSheetSource,
  type SalesDraftRow,
} from './reviewModel'

export interface ReviewSnapshot {
  readonly result: ReviewMigrationBatchResult
  /** Conteúdo exato enviado ao pré-voo. */
  readonly input: ReviewMigrationBatchInput
}

export type ReviewValidity = 'none' | 'checking' | 'current' | 'stale'

export interface ReviewNotice {
  readonly tone: 'info' | 'warning' | 'error'
  readonly message: string
}

export interface ReviewFailure {
  readonly message: string
  readonly fieldErrors: readonly MigrationFieldValidationError[]
  readonly batchErrors: readonly MigrationFieldValidationError[]
}

interface ReviewSessionArgs {
  readonly service: MigrationConfirmationService | null
  readonly controller: PendingMigrationController | null
  readonly companyId: string
  /** `null` enquanto a etapa de revisão não está aberta. */
  readonly sources: readonly ReviewSheetSource[] | null
  readonly resolution: MigrationResolution | null
  readonly hasPendingMarker: boolean
  readonly onSessionExpired?: () => void
}

const PREFLIGHT_LOST_MESSAGE =
  'Não foi possível conferir o lote agora. A conferência só lê dados: nada foi gravado. Tente de novo.'

async function callReview(
  service: MigrationConfirmationService,
  input: ReviewMigrationBatchInput,
): Promise<MigrationServiceResult<ReviewMigrationBatchResult>> {
  try {
    return await service.reviewBatch(input)
  } catch {
    return { ok: false, code: 'unknown', message: PREFLIGHT_LOST_MESSAGE }
  }
}

/**
 * Estado da revisão do lote: rascunho editável, pré-voo, validade da revisão contra o
 * conteúdo atual e envio da confirmação. A validade é conferida pelo `contentHash` embutido
 * na `reviewVersion`: qualquer edição que mude o conteúdo invalida a revisão na hora.
 */
export function useReviewSession({
  service,
  controller,
  companyId,
  sources,
  resolution,
  hasPendingMarker,
  onSessionExpired,
}: ReviewSessionArgs) {
  const [rawDraft, setRawDraft] = useState<ReviewDraft>(() =>
    sources ? syncReviewDraft(EMPTY_REVIEW_DRAFT, sources) : EMPTY_REVIEW_DRAFT,
  )
  const [prevSources, setPrevSources] = useState(sources)
  const [review, setReview] = useState<ReviewSnapshot | null>(null)
  const [verified, setVerified] = useState<{ readonly input: ReviewMigrationBatchInput; readonly ok: boolean } | null>(
    null,
  )
  const [phase, setPhase] = useState<'idle' | 'reviewing'>('idle')
  const [notice, setNotice] = useState<ReviewNotice | null>(null)
  const [failure, setFailure] = useState<ReviewFailure | null>(null)
  const [cleared, setCleared] = useState<readonly ClearedDecision[]>([])
  const [attentionRowIds, setAttentionRowIds] = useState<readonly string[]>([])
  const [ackVersion, setAckVersion] = useState<string | null>(null)
  const [seenResolutionId, setSeenResolutionId] = useState(resolution?.id ?? 0)
  const [confirming, setConfirming] = useState(false)

  const tokenRef = useRef(0)
  const mountedRef = useRef(true)
  const draftRef = useRef(rawDraft)
  const confirmingRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    draftRef.current = rawDraft
  }, [rawDraft])

  // Sincroniza o rascunho com a prévia ao abrir a etapa ou quando seleção e mapeamento mudam.
  let draft = rawDraft
  if (sources !== prevSources) {
    setPrevSources(sources)
    if (sources) {
      draft = syncReviewDraft(rawDraft, sources)
      setRawDraft(draft)
    }
  }

  const active = sources !== null
  const input = useMemo(() => buildReviewInput(companyId, draft, sources ?? []), [companyId, draft, sources])

  // Reage ao desfecho de uma tentativa de confirmação (sucesso ou recusa) sem efeito colateral.
  if (resolution && resolution.id !== seenResolutionId) {
    setSeenResolutionId(resolution.id)
    if (resolution.tone === 'success') {
      setReview(null)
      setVerified(null)
      setAckVersion(null)
      setNotice(null)
    } else if (resolution.invalidatesReview) {
      setVerified({ input, ok: false })
      setAckVersion(null)
      setAttentionRowIds(resolution.conflictingRowIds)
    }
  }

  // Revalida a revisão contra o conteúdo atual pelo hash da `reviewVersion`.
  useEffect(() => {
    if (!review || !active || verified?.input === input) {
      return
    }
    let cancelled = false
    void isReviewVersionValidForContent(review.result.reviewVersion, input).then((ok) => {
      if (!cancelled) {
        setVerified({ input, ok })
      }
    })
    return () => {
      cancelled = true
    }
  }, [review, active, input, verified])

  const validity: ReviewValidity = !review
    ? 'none'
    : verified?.input === input
      ? verified.ok
        ? 'current'
        : 'stale'
      : 'checking'

  const updateSales = useCallback((rowId: string, update: (row: SalesDraftRow) => SalesDraftRow) => {
    setRawDraft((previous) => updateSalesRow(previous, rowId, update))
  }, [])

  const updateExpense = useCallback((rowId: string, update: (row: ExpenseDraftRow) => ExpenseDraftRow) => {
    setRawDraft((previous) => updateExpenseRow(previous, rowId, update))
  }, [])

  const counts = useMemo(() => countSelectedRows(draft), [draft])
  const textErrorCount = useMemo(() => countLocalTextErrors(draft), [draft])

  const runReview = useCallback(async () => {
    if (!service || phase === 'reviewing') {
      return
    }
    const sent = input
    tokenRef.current += 1
    const token = tokenRef.current
    setPhase('reviewing')
    setNotice(null)
    setFailure(null)
    const res = await callReview(service, sent)
    // Cancelada, descartada por nova conferência ou tela desmontada: o resultado tardio é ignorado.
    if (!mountedRef.current || token !== tokenRef.current) {
      return
    }
    setPhase('idle')
    if (!res.ok) {
      if (res.code === 'session_expired') {
        onSessionExpired?.()
        return
      }
      setFailure({
        message: res.message,
        fieldErrors: res.fieldErrors ?? [],
        batchErrors: res.batchErrors ?? [],
      })
      setNotice({ tone: 'error', message: res.message })
      return
    }
    const reconciled = reconcileConflictDecisions(draftRef.current, res.data)
    if (reconciled.draft !== draftRef.current) {
      setRawDraft(reconciled.draft)
    }
    setCleared(reconciled.cleared)
    setReview({ result: res.data, input: sent })
    setVerified({ input: sent, ok: true })
    setAttentionRowIds([])
    setAckVersion(null)
    setNotice(
      reconciled.cleared.length > 0
        ? {
            tone: 'warning',
            message:
              'Decisões de conflito foram desfeitas porque os candidatos mudaram. Decida de novo e refaça a conferência.',
          }
        : null,
    )
  }, [service, phase, input, onSessionExpired])

  const cancelReview = useCallback(() => {
    tokenRef.current += 1
    setPhase('idle')
    setNotice({
      tone: 'info',
      message: 'Conferência cancelada. Ela só lê dados e nada foi gravado; um resultado que chegue depois é descartado.',
    })
  }, [])

  /** Descarta o rascunho, a revisão e qualquer conferência em andamento (preparação limpa). */
  const reset = useCallback(() => {
    tokenRef.current += 1
    setRawDraft(EMPTY_REVIEW_DRAFT)
    setReview(null)
    setVerified(null)
    setPhase('idle')
    setNotice(null)
    setFailure(null)
    setCleared([])
    setAttentionRowIds([])
    setAckVersion(null)
  }, [])

  const setAcknowledged = useCallback(
    (checked: boolean) => {
      setAckVersion(checked && review ? review.result.reviewVersion : null)
    },
    [review],
  )

  const acknowledged = review !== null && ackVersion === review.result.reviewVersion && validity === 'current'

  const confirm = useCallback(async () => {
    if (!controller || !review || confirmingRef.current || !acknowledged || !review.result.canConfirm) {
      return
    }
    confirmingRef.current = true
    setConfirming(true)
    try {
      const sentInput = input
      const stillValid = await isReviewVersionValidForContent(review.result.reviewVersion, sentInput)
      if (!mountedRef.current) {
        return
      }
      if (!stillValid) {
        setVerified({ input: sentInput, ok: false })
        setAckVersion(null)
        setNotice({
          tone: 'warning',
          message: 'O lote mudou depois da conferência. Nada foi enviado: refaça a conferência antes de confirmar.',
        })
        return
      }
      const summary = review.result.effectSummary
      await controller.submit({
        input: {
          ...sentInput,
          idempotencyKey: crypto.randomUUID(),
          expectedReviewVersion: review.result.reviewVersion,
          userConfirmedEffect: true,
        },
        labels: mapRowLabels(draft),
        salesSelectedCount: summary.salesReadyToConfirmCount,
        expenseSelectedCount: summary.expensesReadyToConfirmCount,
      })
    } finally {
      confirmingRef.current = false
      if (mountedRef.current) {
        setConfirming(false)
      }
    }
  }, [controller, review, acknowledged, input, draft])

  const blockedReason: string | null = hasPendingMarker
    ? 'Há uma confirmação pendente: resolva-a antes de conferir ou confirmar outro lote.'
    : counts.sales + counts.expenses === 0
      ? 'Inclua ao menos uma linha no lote para conferir.'
      : textErrorCount > 0
        ? `Corrija ${textErrorCount} campo(s) com valor ilegível antes de conferir.`
        : null

  return {
    draft,
    input,
    review,
    validity,
    phase,
    notice,
    failure,
    cleared,
    attentionRowIds,
    acknowledged,
    confirming,
    counts,
    textErrorCount,
    blockedReason,
    updateSales,
    updateExpense,
    runReview,
    cancelReview,
    reset,
    setAcknowledged,
    confirm,
    dismissNotice: () => setNotice(null),
  }
}

export type ReviewSession = ReturnType<typeof useReviewSession>
