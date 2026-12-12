import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  MigrationOpeningReviewService,
  OpeningServiceResult,
  OpeningStateSnapshot,
  ReviewOpeningInput,
  ReviewOpeningResult,
  OpeningFieldValidationError,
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
  type OpeningDraft,
  type OpeningStockSource,
  type OpeningUnitDraft,
  type OverlapDecisionDraft,
  type OpeningBalanceDraft,
  type StraddlingDecisionDraft,
} from './openingModel'
import type { OpeningBalanceNature } from '../../migration'

/**
 * Recorte de leitura do serviço da abertura. A prévia só conferência e consulta o estado
 * vigente: não há `confirmOpening`, `checkOpeningCommandResult` nem `abandonOpeningCommand`.
 */
export type OpeningReadService = MigrationOpeningReviewService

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
  readonly service: OpeningReadService | null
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
  service: OpeningReadService,
  input: ReviewOpeningInput,
): Promise<OpeningServiceResult<ReviewOpeningResult>> {
  try {
    return await service.reviewOpening(input)
  } catch {
    return { ok: false, code: 'unknown', message: REVIEW_LOST_MESSAGE }
  }
}

async function callState(
  service: OpeningReadService,
  companyId: string,
): Promise<OpeningServiceResult<OpeningStateSnapshot>> {
  try {
    return await service.getOpeningState(companyId)
  } catch {
    return { ok: false, code: 'unknown', message: STATE_LOST_MESSAGE }
  }
}

/**
 * Estado da preparação da abertura: rascunho editável, abertura vigente, conferência (só leitura)
 * e validade da conferência contra o conteúdo atual. Resultados de uma conferência cancelada,
 * substituída ou de outra empresa são descartados. Não existe caminho de confirmação aqui.
 */
export function useOpeningSession({ service, companyId, sources, active = true, onSessionExpired }: OpeningSessionArgs) {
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

  const reviewTokenRef = useRef(0)
  const stateTokenRef = useRef(0)
  const mountedRef = useRef(true)
  const draftRef = useRef(rawDraft)
  const onExpiredRef = useRef(onSessionExpired)

  useEffect(() => {
    onExpiredRef.current = onSessionExpired
  }, [onSessionExpired])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    draftRef.current = rawDraft
  }, [rawDraft])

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
  const shouldLoadState = Boolean(active && service && currentState.status === 'loading')

  // Abertura vigente: carrega ao entrar na etapa 5 e a cada nova tentativa. Resposta tardia é descartada.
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
    setState({ status: 'loading' })
    setStateAttempt((value) => value + 1)
  }, [])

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
  const blockedReason: string | null = !service
    ? 'A conferência da abertura não está disponível neste ambiente.'
    : currentState.status === 'loading'
      ? 'Consultando a abertura vigente da empresa...'
      : currentState.status === 'error'
        ? 'Não foi possível consultar a abertura vigente. Tente de novo antes de conferir.'
        : alreadyOpened
          ? 'Esta empresa já tem abertura confirmada. Nesta etapa ela só pode ser consultada.'
          : (localBlockers[0] ?? null)

  const runReview = useCallback(async () => {
    if (!service || phase === 'reviewing' || blockedReason !== null) {
      return
    }
    const sent = input
    reviewTokenRef.current += 1
    const token = reviewTokenRef.current
    setPhase('reviewing')
    setNotice(null)
    setFailure(null)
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
    setNotice(
      reconciled.cleared.length > 0
        ? {
            tone: 'warning',
            message: 'Decisões foram desfeitas porque os candidatos mudaram. Decida de novo e refaça a conferência.',
          }
        : null,
    )
  }, [service, phase, blockedReason, input, retryState])

  const cancelReview = useCallback(() => {
    reviewTokenRef.current += 1
    setPhase('idle')
    setNotice({
      tone: 'info',
      message: 'Conferência cancelada. Ela só lê dados e nada foi gravado; um resultado que chegue depois é descartado.',
    })
  }, [])

  const reset = useCallback(() => {
    reviewTokenRef.current += 1
    stateTokenRef.current += 1
    setRawDraft(EMPTY_OPENING_DRAFT)
    setState({ status: 'idle' })
    setReview(null)
    setVerified(null)
    setPhase('idle')
    setNotice(null)
    setFailure(null)
    setCleared([])
  }, [])

  const setCutoff = useCallback((patch: Partial<Pick<OpeningDraft, 'referenceDate' | 'sourceKind' | 'sourceDescription'>>) => {
    setRawDraft((previous) => ({ ...previous, ...patch }))
  }, [])

  const patchUnit = useCallback((unitKey: string, update: (unit: OpeningUnitDraft) => OpeningUnitDraft) => {
    setRawDraft((previous) => updateUnit(previous, unitKey, update))
  }, [])

  const patchUnits = useCallback((unitKeys: ReadonlySet<string>, update: (unit: OpeningUnitDraft) => OpeningUnitDraft) => {
    setRawDraft((previous) => updateUnits(previous, unitKeys, update))
  }, [])

  const patchBalance = useCallback((nature: OpeningBalanceNature, patch: Partial<OpeningBalanceDraft>) => {
    setRawDraft((previous) => ({
      ...previous,
      balances: { ...previous.balances, [nature]: { ...previous.balances[nature], ...patch } },
    }))
  }, [])

  const setOverlapDecision = useCallback((pairKey: string, decision: OverlapDecisionDraft | null) => {
    setRawDraft((previous) => {
      const next = { ...previous.overlapDecisions }
      if (decision) {
        next[pairKey] = decision
      } else {
        delete next[pairKey]
      }
      return { ...previous, overlapDecisions: next }
    })
  }, [])

  const setOverlapAck = useCallback((legacyRecordId: string, pairKeys: readonly string[] | null) => {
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
  }, [])

  const setStraddlingDecision = useCallback((monthKey: string, decision: StraddlingDecisionDraft | null) => {
    setRawDraft((previous) => {
      const next = { ...previous.straddlingDecisions }
      if (decision) {
        next[monthKey] = decision
      } else {
        delete next[monthKey]
      }
      return { ...previous, straddlingDecisions: next }
    })
  }, [])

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
    retryState,
    runReview,
    cancelReview,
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
