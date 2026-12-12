import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  MigrationOpeningReviewService,
  MigrationOpeningService,
  OpeningBalanceNature,
  OpeningFieldValidationError,
  OpeningServiceResult,
  OpeningStateSnapshot,
  ReviewOpeningInput,
  ReviewOpeningResult,
} from '../../migration'
import {
  EMPTY_OPENING_DRAFT,
  buildOpeningReviewInput,
  isOpeningReviewValidForContent,
  listLocalBlockers,
  reconcileOpeningDraft,
  syncOpeningDraft,
  updateUnit,
  updateUnits,
  type ClearedOpeningDecision,
  type OpeningBalanceDraft,
  type OpeningDraft,
  type OpeningStockSource,
  type OpeningUnitDraft,
  type OverlapDecisionDraft,
  type StraddlingDecisionDraft,
} from './openingModel'
import type { OpeningResolution, PendingOpeningController } from './pendingOpeningController'

/**
 * Recorte de leitura do serviço da abertura. Mantido para o modo prévia somente leitura.
 */
export type OpeningReadService = MigrationOpeningReviewService

/** Aceita serviço somente leitura (prévia) ou serviço completo com confirmação (MIG-03). */
export type OpeningSectionService = MigrationOpeningReviewService | MigrationOpeningService

export function isOpeningWriteService(
  service: OpeningSectionService | null | undefined,
): service is MigrationOpeningService {
  if (!service) {
    return false
  }
  const candidate = service as Partial<MigrationOpeningService>
  return (
    typeof candidate.confirmOpening === 'function' &&
    typeof candidate.checkOpeningCommandResult === 'function' &&
    typeof candidate.abandonOpeningCommand === 'function'
  )
}

export interface OpeningReviewSnapshot {
  readonly result: ReviewOpeningResult
  /** Conteúdo exato enviado à conferência. */
  readonly input: ReviewOpeningInput
}

export type OpeningReviewValidity = 'none' | 'checking' | 'current' | 'stale'

export type OpeningStateLoad =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly snapshot: OpeningStateSnapshot }
  | { readonly status: 'error'; readonly message: string }

export interface OpeningNotice {
  readonly tone: 'info' | 'warning' | 'error'
  readonly message: string
}

export interface OpeningFailure {
  readonly message: string
  readonly code: string
  readonly fieldErrors: readonly OpeningFieldValidationError[]
  readonly batchErrors: readonly OpeningFieldValidationError[]
}

interface OpeningSessionArgs {
  readonly service: OpeningSectionService | null
  readonly controller?: PendingOpeningController | null
  readonly resolution?: OpeningResolution | null
  readonly hasPendingMarker?: boolean
  readonly companyId: string
  readonly sources: readonly OpeningStockSource[]
  /** Só consulta a abertura vigente quando a etapa 5 está ativa (MIG-01/MIG-02 ficam sem rede extra). */
  readonly active?: boolean
  readonly onSessionExpired?: () => void
}

const REVIEW_LOST_MESSAGE =
  'Não foi possível conferir a abertura agora. A conferência só lê dados: nada foi gravado. Tente de novo.'
const STATE_LOST_MESSAGE = 'Não foi possível consultar a abertura vigente agora. Nada foi alterado.'

async function callReview(
  service: OpeningSectionService,
  input: ReviewOpeningInput,
): Promise<OpeningServiceResult<ReviewOpeningResult>> {
  try {
    return await service.reviewOpening(input)
  } catch {
    return { ok: false, code: 'unknown', message: REVIEW_LOST_MESSAGE }
  }
}

async function callState(
  service: OpeningSectionService,
  companyId: string,
): Promise<OpeningServiceResult<OpeningStateSnapshot>> {
  try {
    return await service.getOpeningState(companyId)
  } catch {
    return { ok: false, code: 'unknown', message: STATE_LOST_MESSAGE }
  }
}

/**
 * Estado da preparação e confirmação da abertura: rascunho editável, abertura vigente,
 * conferência, validade por hash, ciência explícita e envio idempotente com marcador opaco.
 * Quando o serviço é somente leitura, mantém apenas o fluxo de prévia.
 */
export function useOpeningSession({
  service,
  controller = null,
  resolution = null,
  hasPendingMarker = false,
  companyId,
  sources,
  active = true,
  onSessionExpired,
}: OpeningSessionArgs) {
  const writeEnabled = isOpeningWriteService(service) && controller !== null
  const [rawDraft, setRawDraft] = useState<OpeningDraft>(() => syncOpeningDraft(EMPTY_OPENING_DRAFT, sources))
  const [prevSources, setPrevSources] = useState(sources)
  const [state, setState] = useState<OpeningStateLoad>(active && service ? { status: 'loading' } : { status: 'idle' })
  const [review, setReview] = useState<OpeningReviewSnapshot | null>(null)
  const [verified, setVerified] = useState<{ readonly input: ReviewOpeningInput; readonly ok: boolean } | null>(null)
  const [phase, setPhase] = useState<'idle' | 'reviewing'>('idle')
  const [notice, setNotice] = useState<OpeningNotice | null>(null)
  const [failure, setFailure] = useState<OpeningFailure | null>(null)
  const [cleared, setCleared] = useState<readonly ClearedOpeningDecision[]>([])
  const [stateAttempt, setStateAttempt] = useState(0)
  const [ackVersion, setAckVersion] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [seenResolutionId, setSeenResolutionId] = useState<number>(resolution?.id ?? 0)

  const reviewTokenRef = useRef(0)
  const stateTokenRef = useRef(0)
  const confirmGenerationRef = useRef(0)
  const confirmTokenRef = useRef(0)
  const mountedRef = useRef(true)
  const confirmingRef = useRef(false)
  const draftRef = useRef(rawDraft)
  const onExpiredRef = useRef(onSessionExpired)

  useEffect(() => {
    onExpiredRef.current = onSessionExpired
  }, [onSessionExpired])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      reviewTokenRef.current += 1
      stateTokenRef.current += 1
      confirmGenerationRef.current += 1
      confirmTokenRef.current += 1
      confirmingRef.current = false
    }
  }, [])

  useEffect(() => {
    draftRef.current = rawDraft
  }, [rawDraft])

  useEffect(() => {
    return () => {
      reviewTokenRef.current += 1
      stateTokenRef.current += 1
      confirmGenerationRef.current += 1
      confirmTokenRef.current += 1
      confirmingRef.current = false
    }
  }, [companyId, service, controller])

  let draft = rawDraft
  if (sources !== prevSources) {
    setPrevSources(sources)
    draft = syncOpeningDraft(rawDraft, sources)
    if (draft !== rawDraft) {
      setRawDraft(draft)
    }
  }

  let currentState = state
  if (active && service && state.status === 'idle') {
    currentState = { status: 'loading' }
    setState(currentState)
  }

  const input = useMemo(() => buildOpeningReviewInput(companyId, draft), [companyId, draft])

  // Aplica o desfecho da confirmação (sucesso, conflito, abandono ou erro de validação).
  if (resolution && resolution.id !== seenResolutionId) {
    setSeenResolutionId(resolution.id)
    setAckVersion(null)
    if (resolution.invalidatesReview) {
      setVerified({ input, ok: false })
      if (
        review?.result.cashCutoffContext &&
        (resolution.code === 'concurrent_conflict_detected' || resolution.code === 'review_version_mismatch')
      ) {
        setNotice({
          tone: 'warning',
          message:
            'A conferência mudou, inclusive o caixa até o corte pode ter mudado. A ciência foi removida: refaça a conferência e confirme de novo.',
        })
      }
    }
    if (resolution.fieldErrors.length > 0 || resolution.batchErrors.length > 0) {
      setFailure({
        message: resolution.message,
        code: resolution.code ?? 'validation',
        fieldErrors: resolution.fieldErrors,
        batchErrors: resolution.batchErrors,
      })
    }
    if (resolution.reloadOpeningState && service) {
      currentState = { status: 'loading' }
      setState(currentState)
      setStateAttempt((value) => value + 1)
    }
  }

  const shouldLoadState = Boolean(service && currentState.status === 'loading')

  // Abertura vigente: carrega ao entrar na etapa 5 e após confirmação. Resposta tardia é descartada.
  useEffect(() => {
    if (!shouldLoadState || !service) {
      return
    }
    stateTokenRef.current += 1
    const token = stateTokenRef.current
    let cancelled = false
    void callState(service, companyId).then((res) => {
      if (cancelled || !mountedRef.current || token !== stateTokenRef.current) {
        return
      }
      if (res.ok) {
        setState({ status: 'ready', snapshot: res.data })
      } else if (res.code === 'session_expired') {
        onExpiredRef.current?.()
      } else {
        setState({ status: 'error', message: res.message })
      }
    })
    return () => {
      cancelled = true
    }
  }, [shouldLoadState, service, companyId, stateAttempt])

  const retryState = useCallback(() => {
    if (!service) {
      return
    }
    setState({ status: 'loading' })
    setStateAttempt((value) => value + 1)
  }, [service])

  // Revalida a conferência contra o conteúdo atual pelo hash da versão.
  useEffect(() => {
    if (!review || verified?.input === input) {
      return
    }
    let cancelled = false
    void isOpeningReviewValidForContent(review.result.reviewVersion, input).then((ok) => {
      if (!cancelled) {
        setVerified({ input, ok })
      }
    })
    return () => {
      cancelled = true
    }
  }, [review, input, verified])

  const validity: OpeningReviewValidity = !review
    ? 'none'
    : verified?.input === input
      ? verified.ok
        ? 'current'
        : 'stale'
      : 'checking'

  const localBlockers = useMemo(() => listLocalBlockers(draft), [draft])
  const alreadyOpened = currentState.status === 'ready' && currentState.snapshot.opening !== null

  const liveStateRef = useRef({
    companyId,
    service,
    controller,
    review,
    input,
    ackVersion,
    alreadyOpened,
    hasPendingMarker,
    phase,
    localBlockersCount: localBlockers.length,
  })
  useEffect(() => {
    liveStateRef.current = {
      companyId,
      service,
      controller,
      review,
      input,
      ackVersion,
      alreadyOpened,
      hasPendingMarker,
      phase,
      localBlockersCount: localBlockers.length,
    }
  }, [
    companyId,
    service,
    controller,
    review,
    input,
    ackVersion,
    alreadyOpened,
    hasPendingMarker,
    phase,
    localBlockers.length,
  ])

  const invalidatePendingConfirmPrep = useCallback(() => {
    confirmGenerationRef.current += 1
    confirmTokenRef.current += 1
    confirmingRef.current = false
    setConfirming(false)
  }, [])
  const blockedReason: string | null = !service
    ? 'A conferência da abertura não está disponível neste ambiente.'
    : hasPendingMarker
      ? 'Há uma confirmação da abertura pendente: resolva-a antes de conferir ou confirmar novamente.'
      : currentState.status === 'loading'
        ? 'Consultando a abertura vigente da empresa...'
        : currentState.status === 'error'
          ? 'Não foi possível consultar a abertura vigente. Tente de novo antes de conferir.'
          : alreadyOpened
            ? 'Esta empresa já tem abertura confirmada. Nesta etapa ela só pode ser consultada.'
            : (localBlockers[0] ?? null)

  const runReview = useCallback(async () => {
    if (!service || phase === 'reviewing' || confirmingRef.current || blockedReason !== null) {
      return
    }
    const sent = input
    reviewTokenRef.current += 1
    invalidatePendingConfirmPrep()
    const token = reviewTokenRef.current
    setPhase('reviewing')
    setNotice(null)
    setFailure(null)
    setAckVersion(null)
    const res = await callReview(service, sent)
    // Cancelada, substituída ou tela desmontada: o resultado tardio é ignorado.
    if (!mountedRef.current || token !== reviewTokenRef.current) {
      return
    }
    setPhase('idle')
    if (!res.ok) {
      if (res.code === 'session_expired') {
        onExpiredRef.current?.()
        return
      }
      setFailure({
        message: res.message,
        code: res.code,
        fieldErrors: res.fieldErrors ?? [],
        batchErrors: res.batchErrors ?? [],
      })
      setNotice({ tone: 'error', message: res.message })
      if (res.code === 'opening_already_confirmed') {
        retryState()
      }
      return
    }
    const reconciled = reconcileOpeningDraft(draftRef.current, res.data)
    if (reconciled.draft !== draftRef.current) {
      setRawDraft(reconciled.draft)
    }
    setCleared(reconciled.cleared)
    setReview({ result: res.data, input: sent })
    setVerified({ input: sent, ok: true })
    setAckVersion(null)
    setNotice(
      reconciled.cleared.length > 0
        ? {
            tone: 'warning',
            message: 'Decisões foram desfeitas porque os candidatos mudaram. Decida de novo e refaça a conferência.',
          }
        : null,
    )
  }, [service, phase, blockedReason, input, invalidatePendingConfirmPrep, retryState])

  const cancelReview = useCallback(() => {
    reviewTokenRef.current += 1
    invalidatePendingConfirmPrep()
    setPhase('idle')
    setNotice({
      tone: 'info',
      message: 'Conferência cancelada. Ela só lê dados e nada foi gravado; um resultado que chegue depois é descartado.',
    })
  }, [invalidatePendingConfirmPrep])

  const reset = useCallback(() => {
    reviewTokenRef.current += 1
    stateTokenRef.current += 1
    invalidatePendingConfirmPrep()
    setRawDraft(EMPTY_OPENING_DRAFT)
    setState({ status: 'idle' })
    setReview(null)
    setVerified(null)
    setPhase('idle')
    setNotice(null)
    setFailure(null)
    setCleared([])
    setAckVersion(null)
  }, [invalidatePendingConfirmPrep])

  const setAcknowledged = useCallback(
    (checked: boolean) => {
      invalidatePendingConfirmPrep()
      setAckVersion(checked && review ? review.result.reviewVersion : null)
    },
    [invalidatePendingConfirmPrep, review],
  )

  const acknowledged = review !== null && ackVersion === review.result.reviewVersion && validity === 'current'

  const canConfirmNow = Boolean(
    writeEnabled &&
      controller &&
      review !== null &&
      review.result.canConfirm &&
      validity === 'current' &&
      !alreadyOpened &&
      !hasPendingMarker &&
      localBlockers.length === 0 &&
      phase === 'idle',
  )

  const confirm = useCallback(async () => {
    if (
      !writeEnabled ||
      !controller ||
      !review ||
      confirmingRef.current ||
      !acknowledged ||
      !review.result.canConfirm ||
      alreadyOpened ||
      hasPendingMarker ||
      localBlockers.length > 0 ||
      phase !== 'idle'
    ) {
      return
    }
    const expectedVersion = review.result.reviewVersion
    const sentInput = input
    const startReviewToken = reviewTokenRef.current
    const startConfirmGen = confirmGenerationRef.current
    const startCompanyId = companyId
    const startService = service
    const startController = controller
    confirmTokenRef.current += 1
    const myConfirmToken = confirmTokenRef.current
    confirmingRef.current = true
    setConfirming(true)
    try {
      const stillValid = await isOpeningReviewValidForContent(expectedVersion, sentInput)
      const live = liveStateRef.current
      if (
        !mountedRef.current ||
        reviewTokenRef.current !== startReviewToken ||
        confirmGenerationRef.current !== startConfirmGen ||
        confirmTokenRef.current !== myConfirmToken ||
        live.companyId !== startCompanyId ||
        live.service !== startService ||
        live.controller !== startController ||
        live.review?.result.reviewVersion !== expectedVersion ||
        live.ackVersion !== expectedVersion ||
        live.input !== sentInput ||
        live.alreadyOpened ||
        live.hasPendingMarker ||
        live.phase !== 'idle' ||
        live.localBlockersCount > 0
      ) {
        return
      }
      if (!stillValid) {
        setVerified({ input: sentInput, ok: false })
        setAckVersion(null)
        setNotice({
          tone: 'warning',
          message: 'A abertura mudou depois da conferência. Nada foi enviado: refaça a conferência antes de confirmar.',
        })
        return
      }
      const summary = review.result.effectSummary
      await controller.submit({
        input: {
          ...sentInput,
          idempotencyKey: crypto.randomUUID(),
          expectedReviewVersion: expectedVersion,
          userConfirmedEffect: true,
        },
        referenceDate: sentInput.cutoff.referenceDate,
        unitsToCreateCount: summary.stock.unitsToCreate,
        linkedUnitsCount: summary.linkedStock.linkedUnits,
        keptInReviewCount: summary.stock.unitsKeptInReview,
      })
    } finally {
      if (confirmTokenRef.current === myConfirmToken) {
        confirmingRef.current = false
        if (mountedRef.current) {
          setConfirming(false)
        }
      }
    }
  }, [
    writeEnabled,
    controller,
    review,
    acknowledged,
    alreadyOpened,
    hasPendingMarker,
    localBlockers.length,
    phase,
    input,
    companyId,
    service,
  ])

  const setCutoff = useCallback(
    (patch: Partial<Pick<OpeningDraft, 'referenceDate' | 'sourceKind' | 'sourceDescription'>>) => {
      invalidatePendingConfirmPrep()
      setRawDraft((previous) => ({ ...previous, ...patch }))
    },
    [invalidatePendingConfirmPrep],
  )

  const patchUnit = useCallback(
    (unitKey: string, update: (unit: OpeningUnitDraft) => OpeningUnitDraft) => {
      invalidatePendingConfirmPrep()
      setRawDraft((previous) => updateUnit(previous, unitKey, update))
    },
    [invalidatePendingConfirmPrep],
  )

  const patchUnits = useCallback(
    (unitKeys: ReadonlySet<string>, update: (unit: OpeningUnitDraft) => OpeningUnitDraft) => {
      invalidatePendingConfirmPrep()
      setRawDraft((previous) => updateUnits(previous, unitKeys, update))
    },
    [invalidatePendingConfirmPrep],
  )

  const patchBalance = useCallback(
    (nature: OpeningBalanceNature, patch: Partial<OpeningBalanceDraft>) => {
      invalidatePendingConfirmPrep()
      setRawDraft((previous) => ({
        ...previous,
        balances: { ...previous.balances, [nature]: { ...previous.balances[nature], ...patch } },
      }))
    },
    [invalidatePendingConfirmPrep],
  )

  const setOverlapDecision = useCallback(
    (pairKey: string, decision: OverlapDecisionDraft | null) => {
      invalidatePendingConfirmPrep()
      setRawDraft((previous) => {
        const next = { ...previous.overlapDecisions }
        if (decision) {
          next[pairKey] = decision
        } else {
          delete next[pairKey]
        }
        return { ...previous, overlapDecisions: next }
      })
    },
    [invalidatePendingConfirmPrep],
  )

  const setOverlapAck = useCallback(
    (legacyRecordId: string, pairKeys: readonly string[] | null) => {
      invalidatePendingConfirmPrep()
      setRawDraft((previous) => {
        const acks = { ...previous.overlapAcks }
        let decisions = previous.overlapDecisions
        if (pairKeys) {
          acks[legacyRecordId] = pairKeys
        } else {
          delete acks[legacyRecordId]
          // Sem a ciência dos pares exibidos, as decisões dessa linha não valem.
          decisions = Object.fromEntries(
            Object.entries(previous.overlapDecisions).filter(([key]) => !key.includes(`overlap:${legacyRecordId}::`)),
          )
        }
        return { ...previous, overlapAcks: acks, overlapDecisions: decisions }
      })
    },
    [invalidatePendingConfirmPrep],
  )

  const setStraddlingDecision = useCallback(
    (monthKey: string, decision: StraddlingDecisionDraft | null) => {
      invalidatePendingConfirmPrep()
      setRawDraft((previous) => {
        const next = { ...previous.straddlingDecisions }
        if (decision) {
          next[monthKey] = decision
        } else {
          delete next[monthKey]
        }
        return { ...previous, straddlingDecisions: next }
      })
    },
    [invalidatePendingConfirmPrep],
  )

  return {
    draft,
    input,
    state: currentState,
    review,
    validity,
    phase,
    notice,
    failure,
    cleared,
    localBlockers,
    blockedReason,
    alreadyOpened,
    writeEnabled,
    canConfirmNow,
    acknowledged,
    confirming,
    retryState,
    runReview,
    cancelReview,
    setAcknowledged,
    confirm,
    reset,
    setCutoff,
    patchUnit,
    patchUnits,
    patchBalance,
    setOverlapDecision,
    setOverlapAck,
    setStraddlingDecision,
    dismissNotice: () => setNotice(null),
  }
}

export type OpeningSession = ReturnType<typeof useOpeningSession>
