import { DocumentsBlock } from '../documents/Documents'
import { useToast } from '../ui/Toast'
import { CancelAttemptButton } from '../ui/ConfirmDialog'
import { InfoHint } from '../ui/InfoHint'
import { PageHeader } from '../layout/PageHeader'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ACQUISITION_TYPE_LABELS,
  EVENT_TYPE_LABELS,
  ITEM_CONDITION_LABELS,
  OPERATIONAL_STATUS_LABELS,
  formatBrlCents,
  formatCentsForInput,
  formatIsoDatePtBr,
  formatTimestampPtBr,
  generateIdempotencyKey,
} from '../../domain/acquisitions'
import {
  describeActor,
  describeAge,
  describeCost,
  describeListedPrice,
  extractPriceHistory,
  formatPriceDelta,
  isExitedStatus,
  isListedPriceChangeEvent,
  splitEventsIntoCycles,
  validateListedPriceInput,
} from '../../domain/inventory'
import {
  DEFECT_CATEGORY_LABELS,
  DEFECT_RESOLUTION_LABELS,
  DEFECT_SEVERITY_LABELS,
  INSPECTION_RESULT_LABELS,
  PHYSICAL_OPENING_LABELS,
  PRE_SALE_COST_ORIGIN_LABELS,
  TECHNICAL_RECORD_KIND_LABELS,
  TESTED_STATUS_LABELS,
  describeDirectCosts,
  extractTrackedDefects,
  getTechnicalEventKind,
  isEligibleForTechnicalWorkflow,
  readEventConditionChange,
  readEventDirectCostCents,
  type InspectionResult,
  type PhysicalOpeningState,
  type TechnicalRecordKind,
  type TestedStatus,
} from '../../domain/technicalEvents'
import type { MoneyCents } from '../../domain/contracts'
import { describeInventoryRowTotalCost } from '../../inventory/rowCostDescription'
import {
  clearAllPendingPriceChangeMarkers,
  clearPendingPriceChangeMarker,
  loadPendingPriceChangeMarker,
  savePendingPriceChangeMarker,
  type PendingPriceChangeMarker,
} from '../../inventory/pendingPriceChangeStorage'
import {
  clearAllPendingTechnicalEventMarkers,
  clearPendingTechnicalEventMarker,
  loadPendingTechnicalEventMarker,
  type PendingTechnicalEventMarker,
} from '../../inventory/pendingTechnicalEventStorage'
import {
  isUncertainInventoryOutcome,
  type ChangeListedPriceInput,
  type InventoryItemDetail,
  type InventoryService,
} from '../../inventory/types'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  BookmarkIcon,
  CheckCircleIcon,
  LayersIcon,
  RefreshIcon,
  ShoppingBagIcon,
  SwapIcon,
  TagIcon,
  WrenchIcon,
} from '../Icons'
import {
  InventoryAdjustmentsWorkspace,
  type DisposalCommandController,
  type DisposalSnapshot,
} from '../adjustments'
import { InventoryStatusBadge } from './InventoryStatusBadge'
import { TechnicalRecordPanel } from './TechnicalRecordPanel'
import { InventoryStatusAction } from './InventoryStatusAction'

interface InventoryItemDetailViewProps {
  readonly userId: string
  readonly companyId: string
  readonly itemId: string
  readonly service: InventoryService
  readonly initialBanner?: string | null
  readonly backLabel?: string
  readonly onBack: () => void
  readonly onOpenAcquisition: (acquisitionId: string) => void
  readonly onReserveItem?: (itemId: string) => void
  readonly onOpenReservations?: () => void
  readonly onSellItem?: (itemId: string) => void
  readonly onOpenSales?: () => void
  readonly onOpenSale?: (saleId: string) => void
  readonly onExchangeItem?: (itemId: string) => void
  readonly onOpenExchange?: (exchangeId: string) => void
  readonly onOpenExchanges?: () => void
  /** Descarte; ausentes quando o serviço do ambiente não oferece as operações. */
  readonly disposalController?: DisposalCommandController | null
  readonly disposalSnapshot?: DisposalSnapshot | null
  readonly onItemUpdated?: () => void
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}

type DetailState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string; readonly scope?: string }
  | { readonly status: 'loaded'; readonly detail: InventoryItemDetail; readonly scope: string }

interface PendingReviewDraft {
  readonly expectedVersion: number
  readonly newCents: MoneyCents
  readonly previousCents: MoneyCents | null
  readonly deltaCents: number | null
}

interface LockedUncertainPriceChange {
  readonly payload: ChangeListedPriceInput
  readonly errorMessage: string
}

const RECOVERY_COALESCE_WINDOW_MS = 250

export function InventoryItemDetailView({
  userId,
  companyId,
  itemId,
  service,
  initialBanner = null,
  backLabel = 'Voltar ao estoque',
  onBack,
  onOpenAcquisition,
  onReserveItem,
  onOpenReservations,
  onSellItem,
  onOpenSales,
  onOpenSale,
  onExchangeItem,
  onOpenExchange,
  onOpenExchanges,
  disposalController = null,
  disposalSnapshot = null,
  onItemUpdated,
  onSessionExpired,
  onPendingMarkerChanged,
}: InventoryItemDetailViewProps) {
  const activeScope = `${userId}:${companyId}:${itemId}`
  const [state, setState] = useState<DetailState>({ status: 'loading' })
  const [reloading, setReloading] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const detailInFlightRef = useRef(false)
  const detailInFlightSourceRef = useRef<'standard' | 'recovery' | null>(null)
  const pendingRecoveryRef = useRef(false)
  const recoveryBurstUntilRef = useRef(0)
  const nextLoadSourceRef = useRef<'standard' | 'recovery'>('standard')
  const mutationBusyRef = useRef(false)
  const detailSeqRef = useRef(0)
  const { show } = useToast()
  const [banner, setBanner] = useState<string | null>(initialBanner)

  const [pendingMarker, setPendingMarker] = useState<PendingPriceChangeMarker | null>(() =>
    loadPendingPriceChangeMarker(userId, companyId),
  )
  const [pendingTechnicalMarker, setPendingTechnicalMarker] =
    useState<PendingTechnicalEventMarker | null>(() =>
      loadPendingTechnicalEventMarker(userId, companyId),
    )
  const [techPanelState, setTechPanelState] = useState<{
    readonly open: boolean
    readonly kind: TechnicalRecordKind
    readonly relatedDefectId: string | null
  }>({ open: false, kind: 'inspection', relatedDefectId: null })
  const [techReconciling, setTechReconciling] = useState(false)
  const [techAbandoning, setTechAbandoning] = useState(false)
  const [techReconcileError, setTechReconcileError] = useState<string | null>(null)

  const [editorOpen, setEditorOpen] = useState(false)
  const [priceInput, setPriceInput] = useState('')
  const [reviewDraft, setReviewDraft] = useState<PendingReviewDraft | null>(null)
  const [priceError, setPriceError] = useState<string | null>(null)
  const [priceNotice, setPriceNotice] = useState<string | null>(null)
  const [versionConflict, setVersionConflict] = useState<{
    readonly expectedVersion: number
    readonly currentVersion?: number
  } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [checking, setChecking] = useState(false)
  const [abandoning, setAbandoning] = useState(false)
  const [lockedSubmission, setLockedSubmission] = useState<LockedUncertainPriceChange | null>(null)
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    generateIdempotencyKey('est02-price'),
  )

  const syncPendingMarker = useCallback(() => {
    setPendingMarker(loadPendingPriceChangeMarker(userId, companyId))
    setPendingTechnicalMarker(loadPendingTechnicalEventMarker(userId, companyId))
    onPendingMarkerChanged?.()
  }, [companyId, onPendingMarkerChanged, userId])

  useEffect(() => {
    mutationBusyRef.current =
      submitting || checking || abandoning || techReconciling || techAbandoning
  }, [abandoning, checking, submitting, techAbandoning, techReconciling])

  useEffect(() => {
    pendingRecoveryRef.current = false
    recoveryBurstUntilRef.current = 0
    nextLoadSourceRef.current = 'standard'
    return () => {
      pendingRecoveryRef.current = false
      recoveryBurstUntilRef.current = 0
      nextLoadSourceRef.current = 'standard'
      detailInFlightSourceRef.current = null
    }
  }, [activeScope, service])

  const triggerReload = useCallback(() => {
    pendingRecoveryRef.current = false
    recoveryBurstUntilRef.current = 0
    nextLoadSourceRef.current = 'standard'
    detailInFlightRef.current = true
    detailInFlightSourceRef.current = 'standard'
    setReloading(true)
    setVersionConflict(null)
    setReloadToken((prev) => prev + 1)
  }, [])

  const requestRecoveryReload = useCallback(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return
    }
    if (
      submitting ||
      checking ||
      abandoning ||
      techReconciling ||
      techAbandoning ||
      mutationBusyRef.current
    ) {
      return
    }

    const now = Date.now()
    if (detailInFlightRef.current) {
      // Eventos do mesmo retorno coalescem na leitura de recuperação já ativa.
      if (
        detailInFlightSourceRef.current === 'recovery' &&
        now <= recoveryBurstUntilRef.current
      ) {
        return
      }
      // Uma leitura em voo pode ter capturado versão anterior: agenda uma única releitura final.
      pendingRecoveryRef.current = true
      recoveryBurstUntilRef.current = now + RECOVERY_COALESCE_WINDOW_MS
      return
    }

    if (now <= recoveryBurstUntilRef.current) {
      return
    }

    pendingRecoveryRef.current = false
    recoveryBurstUntilRef.current = now + RECOVERY_COALESCE_WINDOW_MS
    nextLoadSourceRef.current = 'recovery'
    detailInFlightRef.current = true
    detailInFlightSourceRef.current = 'recovery'
    setReloading(true)
    setReloadToken((prev) => prev + 1)
  }, [abandoning, checking, submitting, techAbandoning, techReconciling])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return
    }

    const resetReturnWindow = () => {
      recoveryBurstUntilRef.current = 0
    }
    const handleFocus = () => requestRecoveryReload()
    const handleOnline = () => requestRecoveryReload()
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        requestRecoveryReload()
      } else {
        resetReturnWindow()
      }
    }

    window.addEventListener('focus', handleFocus)
    window.addEventListener('blur', resetReturnWindow)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', resetReturnWindow)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.removeEventListener('focus', handleFocus)
      window.removeEventListener('blur', resetReturnWindow)
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', resetReturnWindow)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [requestRecoveryReload])

  useEffect(() => {
    let active = true
    const seq = ++detailSeqRef.current
    const loadSource = nextLoadSourceRef.current
    nextLoadSourceRef.current = 'standard'
    detailInFlightRef.current = true
    detailInFlightSourceRef.current = loadSource
    let allowTrailingRecovery = true

    async function fetchDetail() {
      try {
        const result = await service.getItemDetail(companyId, itemId)
        if (!active || detailSeqRef.current !== seq) {
          return
        }
        setReloading(false)
        if (!result.ok) {
          if (result.code === 'session_expired') {
            allowTrailingRecovery = false
            pendingRecoveryRef.current = false
            recoveryBurstUntilRef.current = 0
            clearAllPendingPriceChangeMarkers()
            clearAllPendingTechnicalEventMarkers()
            onSessionExpired()
            return
          }
          setState({ status: 'error', message: result.message, scope: activeScope })
          return
        }
        if (result.data.row.item.company_id !== companyId || result.data.row.item.id !== itemId) {
          allowTrailingRecovery = false
          pendingRecoveryRef.current = false
          recoveryBurstUntilRef.current = 0
          setState({
            status: 'error',
            message: 'O detalhe recebido não pertence ao item ou à empresa ativa e foi descartado.',
            scope: activeScope,
          })
          return
        }
        setState({ status: 'loaded', detail: result.data, scope: activeScope })
      } finally {
        if (active && detailSeqRef.current === seq) {
          detailInFlightRef.current = false
          detailInFlightSourceRef.current = null
          if (
            allowTrailingRecovery &&
            pendingRecoveryRef.current &&
            !mutationBusyRef.current &&
            (typeof document === 'undefined' || document.visibilityState !== 'hidden') &&
            (typeof navigator === 'undefined' || navigator.onLine !== false)
          ) {
            pendingRecoveryRef.current = false
            recoveryBurstUntilRef.current = Date.now() + RECOVERY_COALESCE_WINDOW_MS
            nextLoadSourceRef.current = 'recovery'
            detailInFlightRef.current = true
            detailInFlightSourceRef.current = 'recovery'
            setReloading(true)
            setReloadToken((prev) => prev + 1)
          } else {
            pendingRecoveryRef.current = false
          }
        }
      }
    }

    void fetchDetail()
    return () => {
      active = false
      detailInFlightRef.current = false
      detailInFlightSourceRef.current = null
    }
  }, [activeScope, companyId, itemId, onSessionExpired, reloadToken, service, userId])

  const scopedState: DetailState =
    state.status === 'loaded' && state.scope !== activeScope
      ? { status: 'loading' }
      : state.status === 'error' && state.scope !== undefined && state.scope !== activeScope
        ? { status: 'loading' }
        : state
  const detail = scopedState.status === 'loaded' ? scopedState.detail : null
  const priceHistory = useMemo(
    () => (detail ? extractPriceHistory(detail.events) : []),
    [detail],
  )
  const cycles = useMemo(
    () => (detail ? splitEventsIntoCycles(detail.events) : []),
    [detail],
  )
  const defects = useMemo(
    () => (detail ? extractTrackedDefects(detail.events) : []),
    [detail],
  )
  const costEntries = detail?.costEntries ?? []

  const hasExternalPendingLock = pendingMarker !== null && lockedSubmission === null
  const isEditingLocked =
    lockedSubmission !== null || hasExternalPendingLock || submitting || checking || abandoning
  const isReviewOutdated =
    lockedSubmission === null &&
    reviewDraft !== null &&
    detail !== null &&
    (detail.row.item.version !== reviewDraft.expectedVersion ||
      detail.row.item.listed_price_cents !== reviewDraft.previousCents)

  function openPriceEditor() {
    if (!detail || hasExternalPendingLock) {
      return
    }
    setPriceInput(formatCentsForInput(detail.row.item.listed_price_cents))
    setReviewDraft(null)
    setPriceError(null)
    setPriceNotice(null)
    setVersionConflict(null)
    setIdempotencyKey(generateIdempotencyKey('est02-price'))
    setEditorOpen(true)
  }

  function closePriceEditor() {
    if (lockedSubmission !== null || submitting || checking || abandoning) {
      return
    }
    setEditorOpen(false)
    setReviewDraft(null)
    setPriceError(null)
    setPriceNotice(null)
    setVersionConflict(null)
  }

  function handleReviewPriceChange(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!detail || isEditingLocked) {
      return
    }
    setPriceError(null)
    setPriceNotice(null)
    setVersionConflict(null)

    const validation = validateListedPriceInput(priceInput, detail.row.item.listed_price_cents)
    if (!validation.ok) {
      setPriceError(validation.error)
      return
    }

    setIdempotencyKey(generateIdempotencyKey('est02-price'))
    setReviewDraft({
      expectedVersion: detail.row.item.version,
      newCents: validation.newCents,
      previousCents: validation.previousCents,
      deltaCents: validation.deltaCents,
    })
  }

  async function submitPriceChangePayload(payload: ChangeListedPriceInput) {
    setSubmitting(true)
    setPriceError(null)
    setPriceNotice(null)
    setVersionConflict(null)

    savePendingPriceChangeMarker(userId, companyId, {
      commandType: 'change_inventory_item_listed_price',
      idempotencyKey: payload.idempotencyKey,
      itemId: payload.itemId,
      startedAt: new Date().toISOString(),
    })
    syncPendingMarker()

    const result = await service.changeListedPrice(payload)
    setSubmitting(false)

    if (!result.ok) {
      if (result.code === 'session_expired') {
        clearAllPendingPriceChangeMarkers()
        syncPendingMarker()
        onSessionExpired()
        return
      }

      if (isUncertainInventoryOutcome(result.code)) {
        setLockedSubmission({ payload, errorMessage: result.message })
        setPriceError(result.message)
        return
      }

      clearPendingPriceChangeMarker(userId, companyId)
      syncPendingMarker()
      setLockedSubmission(null)

      if (result.code === 'version_conflict') {
        setVersionConflict({
          expectedVersion: payload.expectedVersion,
          currentVersion: result.currentVersion,
        })
      }
      setPriceError(result.message)
      return
    }

    clearPendingPriceChangeMarker(userId, companyId)
    syncPendingMarker()
    setLockedSubmission(null)
    setReviewDraft(null)
    setEditorOpen(false)
    show('Preço anunciado salvo.', 'success')
    setBanner(
      result.data.replayed
        ? `Alteração anterior reaproveitada sem duplicar eventos: preço anunciado em ${formatBrlCents(result.data.listedPriceCents)}.`
        : `Preço anunciado atualizado de ${formatBrlCents(result.data.previousListedPriceCents, 'Sem preço')} para ${formatBrlCents(result.data.listedPriceCents)} com registro auditável.`,
    )
    onItemUpdated?.()
    triggerReload()
  }

  async function handleConfirmPriceChange() {
    if (lockedSubmission) {
      await submitPriceChangePayload(lockedSubmission.payload)
      return
    }
    if (!detail || !reviewDraft) {
      return
    }
    if (
      detail.row.item.version !== reviewDraft.expectedVersion ||
      detail.row.item.listed_price_cents !== reviewDraft.previousCents
    ) {
      setPriceError(
        `A unidade foi atualizada após a revisão (versão revisada v${reviewDraft.expectedVersion}, versão atual v${detail.row.item.version}). Revise novamente com os valores atuais antes de confirmar.`,
      )
      return
    }
    await submitPriceChangePayload({
      companyId,
      idempotencyKey,
      itemId: detail.row.item.id,
      expectedVersion: reviewDraft.expectedVersion,
      newListedPriceCents: reviewDraft.newCents,
    })
  }

  async function handleVerifyPending(targetKey?: string) {
    const keyToCheck = targetKey ?? lockedSubmission?.payload.idempotencyKey ?? pendingMarker?.idempotencyKey
    if (!keyToCheck) {
      return
    }

    setChecking(true)
    setPriceError(null)
    setPriceNotice(null)

    const checkRes = await service.checkPriceChange(companyId, keyToCheck)
    setChecking(false)

    if (!checkRes.ok) {
      if (checkRes.code === 'session_expired') {
        clearAllPendingPriceChangeMarkers()
        syncPendingMarker()
        onSessionExpired()
        return
      }
      setPriceError(checkRes.message)
      return
    }

    if (checkRes.data.status === 'completed') {
      clearPendingPriceChangeMarker(userId, companyId)
      syncPendingMarker()
      setLockedSubmission(null)
      setReviewDraft(null)
      setEditorOpen(false)
      show('Preço anunciado salvo.', 'success')
      setBanner(
        `Alteração de preço recuperada com segurança: já havia sido confirmada no banco (${formatBrlCents(checkRes.data.result.listedPriceCents)}).`,
      )
      onItemUpdated?.()
      triggerReload()
      return
    }

    if (checkRes.data.status === 'abandoned') {
      clearPendingPriceChangeMarker(userId, companyId)
      syncPendingMarker()
      setLockedSubmission(null)
      setIdempotencyKey(generateIdempotencyKey('est02-price'))
      setPriceNotice(
        'A tentativa anterior já estava cancelada definitivamente no servidor. Você pode revisar e confirmar com uma nova chave.',
      )
      return
    }

    if (checkRes.data.status === 'in_progress') {
      setPriceError(
        'A alteração anterior ainda está em processamento no servidor. Aguarde instantes e verifique novamente.',
      )
      return
    }

    setPriceError(
      'Nenhum recibo confirmado até o momento — a tentativa original pode estar atrasada. Verifique novamente, reenvie a mesma confirmação ou cancele definitivamente no servidor para liberar edição.',
    )
  }

  async function handleAbandonPending(targetKey?: string) {
    const keyToAbandon =
      targetKey ?? lockedSubmission?.payload.idempotencyKey ?? pendingMarker?.idempotencyKey
    if (!keyToAbandon) {
      return
    }

    setAbandoning(true)
    setPriceError(null)
    setPriceNotice(null)

    const abandonRes = await service.abandonPriceChange(companyId, keyToAbandon)
    setAbandoning(false)

    if (!abandonRes.ok) {
      if (abandonRes.code === 'session_expired') {
        clearAllPendingPriceChangeMarkers()
        syncPendingMarker()
        onSessionExpired()
        return
      }
      setPriceError(abandonRes.message)
      return
    }

    clearPendingPriceChangeMarker(userId, companyId)
    syncPendingMarker()
    setLockedSubmission(null)

    if (abandonRes.data.outcome === 'completed') {
      setReviewDraft(null)
      setEditorOpen(false)
      show('Preço anunciado salvo.', 'success')
      setBanner(
        `A alteração anterior concluiu no servidor antes do cancelamento — recuperada sem duplicação (${formatBrlCents(abandonRes.data.result.listedPriceCents)}).`,
      )
      onItemUpdated?.()
      triggerReload()
      return
    }

    setIdempotencyKey(generateIdempotencyKey('est02-price'))
    setPriceNotice(
      'Tentativa anterior cancelada definitivamente no servidor (chegadas atrasadas serão bloqueadas). Você já pode editar e confirmar novamente.',
    )
  }

  async function handleVerifyExternalTechnicalMarker() {
    if (!pendingTechnicalMarker || !service.checkTechnicalEvent) return
    setTechReconciling(true)
    setTechReconcileError(null)
    const res = await service.checkTechnicalEvent(companyId, pendingTechnicalMarker.idempotencyKey)
    setTechReconciling(false)
    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingPriceChangeMarkers()
        clearAllPendingTechnicalEventMarkers()
        syncPendingMarker()
        onSessionExpired()
        return
      }
      setTechReconcileError(res.message)
      return
    }
    if (res.data.status === 'completed') {
      clearPendingTechnicalEventMarker(userId, companyId)
      syncPendingMarker()
      show('Registro técnico salvo.', 'success')
      setBanner(
        `${TECHNICAL_RECORD_KIND_LABELS[res.data.result.recordKind]} anterior recuperado com segurança (sem duplicação).`,
      )
      onItemUpdated?.()
      triggerReload()
      return
    }
    if (res.data.status === 'abandoned') {
      clearPendingTechnicalEventMarker(userId, companyId)
      syncPendingMarker()
      setBanner(
        'A tentativa anterior de registro técnico já estava cancelada definitivamente no servidor.',
      )
      return
    }
    setTechReconcileError(
      res.data.status === 'in_progress'
        ? 'O registro técnico anterior ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
        : 'Nenhum recibo confirmado até o momento. Verifique novamente ou cancele definitivamente no servidor.',
    )
  }

  async function handleAbandonExternalTechnicalMarker() {
    if (!pendingTechnicalMarker || !service.abandonTechnicalEvent) return
    setTechAbandoning(true)
    setTechReconcileError(null)
    const res = await service.abandonTechnicalEvent(
      companyId,
      pendingTechnicalMarker.idempotencyKey,
    )
    setTechAbandoning(false)
    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingPriceChangeMarkers()
        clearAllPendingTechnicalEventMarkers()
        syncPendingMarker()
        onSessionExpired()
        return
      }
      setTechReconcileError(res.message)
      return
    }
    clearPendingTechnicalEventMarker(userId, companyId)
    syncPendingMarker()
    if (res.data.outcome === 'completed') {
      show('Registro técnico salvo.', 'success')
      setBanner(
        'O registro técnico anterior concluiu no servidor antes do cancelamento — recuperado sem duplicação.',
      )
      onItemUpdated?.()
      triggerReload()
      return
    }
    setBanner('Tentativa anterior de registro técnico cancelada definitivamente no servidor.')
  }

  return (
    <div className="mx-auto flex w-full min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3.5 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
        >
          <ArrowLeftIcon className="h-4 w-4 shrink-0" />
          <span>{backLabel}</span>
        </button>

        <button
          type="button"
          onClick={triggerReload}
          disabled={scopedState.status === 'loading' || reloading}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
        >
          <RefreshIcon className="h-4 w-4 shrink-0" />
          <span>{reloading ? 'Recarregando...' : 'Recarregar'}</span>
        </button>
      </div>

      {banner ? (
        <div
          role="status"
          className="hm-badge-gain flex items-start gap-2.5 rounded-xl p-3.5 text-sm leading-relaxed"
        >
          <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{banner}</span>
        </div>
      ) : null}

      {hasExternalPendingLock && pendingMarker ? (
        <section
          role="alert"
          aria-labelledby="titulo-reconciliacao-preco-detalhe"
          className="hm-badge-attention flex flex-col gap-3 rounded-2xl p-4 sm:p-5"
        >
          <div className="flex items-start gap-2.5 text-sm leading-relaxed">
            <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <h2 id="titulo-reconciliacao-preco-detalhe" className="font-bold">
                Alteração de preço anterior com resultado incerto
              </h2>
              <p className="mt-1 text-xs sm:text-sm">
                Uma confirmação anterior perdeu a resposta do servidor nesta sessão. Verifique no
                servidor ou cancele definitivamente a chave anterior antes de registrar uma nova
                alteração de preço.
              </p>
              {priceError ? <p className="mt-1.5 text-xs font-semibold">{priceError}</p> : null}
            </div>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              disabled={checking || abandoning}
              onClick={() => void handleVerifyPending(pendingMarker.idempotencyKey)}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
            >
              <RefreshIcon className="h-4 w-4 shrink-0" />
              <span>{checking ? 'Verificando no servidor...' : 'Verificar alteração pendente'}</span>
            </button>
            <CancelAttemptButton
              disabled={checking || abandoning}
              onConfirm={() => void handleAbandonPending(pendingMarker.idempotencyKey)}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:opacity-90 disabled:opacity-60 cursor-pointer"
            >
              <span>
                {abandoning ? 'Cancelando no servidor...' : 'Cancelar tentativa anterior no servidor'}
              </span>
            </CancelAttemptButton>
          </div>
        </section>
      ) : null}

      {pendingTechnicalMarker && !techPanelState.open ? (
        <section
          role="alert"
          aria-labelledby="titulo-reconciliacao-tecnico-detalhe"
          className="hm-badge-attention flex flex-col gap-3 rounded-2xl p-4 sm:p-5"
        >
          <div className="flex items-start gap-2.5 text-sm leading-relaxed">
            <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <h2 id="titulo-reconciliacao-tecnico-detalhe" className="font-bold">
                Registro de inspeção/manutenção anterior com resultado incerto
              </h2>
              <p className="mt-1 text-xs sm:text-sm">
                Uma confirmação anterior perdeu a resposta do servidor nesta sessão. Verifique no
                servidor ou cancele definitivamente a chave anterior antes de enviar um novo
                registro técnico.
              </p>
              {techReconcileError ? (
                <p className="mt-1.5 text-xs font-semibold">{techReconcileError}</p>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              disabled={techReconciling || techAbandoning}
              onClick={() => void handleVerifyExternalTechnicalMarker()}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
            >
              <RefreshIcon className="h-4 w-4 shrink-0" />
              <span>
                {techReconciling ? 'Verificando no servidor...' : 'Verificar registro pendente'}
              </span>
            </button>
            <CancelAttemptButton
              disabled={techReconciling || techAbandoning}
              onConfirm={() => void handleAbandonExternalTechnicalMarker()}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:opacity-90 disabled:opacity-60 cursor-pointer"
            >
              <span>
                {techAbandoning
                  ? 'Cancelando no servidor...'
                  : 'Cancelar tentativa anterior no servidor'}
              </span>
            </CancelAttemptButton>
          </div>
        </section>
      ) : null}

      {scopedState.status === 'loading' ? (
        <section
          role="status"
          aria-live="polite"
          className="hm-surface flex flex-col gap-2 rounded-2xl p-6"
        >
          <p className="text-base font-semibold text-[var(--hm-text)]">
            Carregando ficha da unidade...
          </p>
          <p className="text-sm text-[var(--hm-text-secondary)]">
            Buscando dados físicos, origem da aquisição, preço anunciado e trilha de eventos.
          </p>
        </section>
      ) : null}

      {scopedState.status === 'error' ? (
        <section role="alert" className="hm-surface flex flex-col gap-4 rounded-2xl p-6">
          <div className="flex items-start gap-2.5">
            <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]" />
            <div>
              <h1 className="text-lg font-bold text-[var(--hm-text)]">
                Não foi possível abrir esta unidade
              </h1>
              <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">{scopedState.message}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={triggerReload}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
            >
              Tentar novamente
            </button>
            <button
              type="button"
              onClick={onBack}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
            >
              {backLabel}
            </button>
          </div>
        </section>
      ) : null}

      {detail ? (
        <>
          {(() => {
            const { row, origin, businessDate, timezone } = detail
            const { item } = row
            const costDesc = describeCost(row.costState, item.allocated_cost_cents)
            const directCostDesc = describeDirectCosts(
              row.directCostCents ?? null,
              row.directCostEntryCount ?? costEntries.length,
            )
            const totalCostDesc = describeInventoryRowTotalCost(row, { always: true })!
            const priceDesc = describeListedPrice(item.listed_price_cents)
            const ageDesc = describeAge(row.ageDays, row.ageState)
            const exited = isExitedStatus(item.operational_status)
            const canSell = item.operational_status === 'available' && onSellItem !== undefined
            const canRecordTechnical =
              isEligibleForTechnicalWorkflow(item.operational_status) &&
              Boolean(service.recordTechnicalEvent)

            const needsTriage = canRecordTechnical && item.operational_status === 'pending_inspection'

            return (
              <>
                <PageHeader
                  title={item.title}
                  hint={needsTriage ? (
                    <InfoHint label="Como concluir a triagem">
                      Abra Inspeção / manutenção e registre uma inspeção com situação operacional Disponível.
                    </InfoHint>
                  ) : undefined}
                  context={(
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="hm-badge-action inline-flex items-center rounded-full px-2.5 py-0.5 font-mono text-xs font-semibold">
                          {item.sku}
                        </span>
                        <InventoryStatusBadge status={item.operational_status} />
                        <span className="hm-surface-subtle inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium text-[var(--hm-text-secondary)]">
                          {item.category}
                        </span>
                        <span className="text-xs font-medium text-[var(--hm-text-muted)] tabular-nums">
                          Versão v{item.version}
                        </span>
                      </div>
                      <p className="mt-2">
                        {row.isAvailable
                          ? 'Conta no estoque físico e no estoque disponível.'
                          : row.isPhysical
                            ? 'Conta no estoque físico e fica fora do estoque disponível.'
                            : 'Fora do estoque físico e fora do estoque disponível.'}
                      </p>
                    </>
                  )}
                  actions={(
                    <>
                      {canSell ? (
                        <button
                          type="button"
                          disabled={hasExternalPendingLock}
                          onClick={() => onSellItem(item.id)}
                          className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                        >
                          <ShoppingBagIcon className="h-4 w-4 shrink-0" />
                          <span>Vender unidade</span>
                        </button>
                      ) : null}

                      {item.operational_status === 'available' && onReserveItem ? (
                        <button
                          type="button"
                          disabled={hasExternalPendingLock}
                          onClick={() => onReserveItem(item.id)}
                          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                        >
                          <BookmarkIcon className="h-4 w-4 shrink-0" />
                          <span>Reservar unidade</span>
                        </button>
                      ) : null}

                      {item.operational_status === 'available' &&
                      item.allocated_cost_cents !== null &&
                      onExchangeItem ? (
                        <button
                          type="button"
                          disabled={hasExternalPendingLock}
                          onClick={() => onExchangeItem(item.id)}
                          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                        >
                          <SwapIcon className="h-4 w-4 shrink-0" />
                          <span>Trocar unidade</span>
                        </button>
                      ) : null}

                      {item.origin_exchange_id && onOpenExchange ? (
                        <button
                          type="button"
                          onClick={() => onOpenExchange(item.origin_exchange_id!)}
                          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          <SwapIcon className="h-4 w-4 shrink-0" />
                          <span>Ver troca de origem</span>
                        </button>
                      ) : null}

                      {item.operational_status === 'traded' && onOpenExchanges ? (
                        <button
                          type="button"
                          onClick={onOpenExchanges}
                          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          <SwapIcon className="h-4 w-4 shrink-0" />
                          <span>Ver trocas</span>
                        </button>
                      ) : null}

                      {item.operational_status === 'reserved' && onOpenReservations ? (
                        <button
                          type="button"
                          onClick={onOpenReservations}
                          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          <BookmarkIcon className="h-4 w-4 shrink-0" />
                          <span>Ver reservas</span>
                        </button>
                      ) : null}

                      {item.operational_status === 'sold' && onOpenSales ? (
                        <button
                          type="button"
                          onClick={onOpenSales}
                          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          <ShoppingBagIcon className="h-4 w-4 shrink-0" />
                          <span>Ver vendas</span>
                        </button>
                      ) : null}

                      {canRecordTechnical && !techPanelState.open ? (
                        <button
                          type="button"
                          disabled={pendingTechnicalMarker !== null}
                          onClick={() =>
                            setTechPanelState({
                              open: true,
                              kind: 'inspection',
                              relatedDefectId: null,
                            })
                          }
                          className={[
                            'inline-flex min-h-11 items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer',
                            needsTriage
                              ? 'bg-[var(--hm-action)] text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)]'
                              : 'border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] text-[var(--hm-text)] hover:border-[var(--hm-border-strong)]',
                          ].join(' ')}
                        >
                          <WrenchIcon className="h-4 w-4 shrink-0" />
                          <span>Inspeção / manutenção</span>
                        </button>
                      ) : null}

                      {service.changeInventoryStatus && <InventoryStatusAction item={item}
                        companyId={companyId} businessDate={businessDate} change={service.changeInventoryStatus}
                        locked={hasExternalPendingLock || pendingTechnicalMarker !== null || reloading}
                        onChanged={() => { onItemUpdated?.(); triggerReload() }} onSessionExpired={onSessionExpired} />}
                      {!exited && !editorOpen ? (
                        <button
                          type="button"
                          disabled={hasExternalPendingLock}
                          onClick={openPriceEditor}
                          className={[
                            'inline-flex min-h-11 items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer',
                            canSell || needsTriage
                              ? 'border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] text-[var(--hm-text)] hover:border-[var(--hm-action)]'
                              : 'bg-[var(--hm-action)] text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)]',
                          ].join(' ')}
                        >
                          <TagIcon className="h-4 w-4 shrink-0" />
                          <span>
                            {item.listed_price_cents === null
                              ? 'Definir preço anunciado'
                              : 'Alterar preço anunciado'}
                          </span>
                        </button>
                      ) : null}
                    </>
                  )}
                />
                {/* Painel de inspeção, avarias, testes e manutenção (EST-03) */}
                {techPanelState.open ? (
                  <TechnicalRecordPanel
                    key={`${techPanelState.kind}:${techPanelState.relatedDefectId ?? 'none'}`}
                    userId={userId}
                    companyId={companyId}
                    detail={detail}
                    service={service}
                    defects={defects}
                    initialKind={techPanelState.kind}
                    initialRelatedDefectId={techPanelState.relatedDefectId}
                    externalLocked={pendingTechnicalMarker !== null}
                    onClose={() =>
                      setTechPanelState({ open: false, kind: 'inspection', relatedDefectId: null })
                    }
                    onRecorded={(successBanner) => {
                      setTechPanelState({ open: false, kind: 'inspection', relatedDefectId: null })
                      setBanner(successBanner)
                      onItemUpdated?.()
                      triggerReload()
                    }}
                    onRequestReload={triggerReload}
                    onSessionExpired={onSessionExpired}
                    onPendingMarkerChanged={syncPendingMarker}
                  />
                ) : null}

                <section aria-label="Dados da unidade" className="hm-surface flex min-w-0 flex-col gap-6 rounded-2xl p-4 sm:p-6">
                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <div className="hm-surface-subtle rounded-xl p-3.5">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Preço anunciado atual
                      </dt>
                      <dd
                        className={[
                          'mt-1 text-lg font-bold tabular-nums',
                          priceDesc.tone === 'attention'
                            ? 'text-[var(--hm-attention)]'
                            : 'text-[var(--hm-text)]',
                        ].join(' ')}
                      >
                        {priceDesc.value}
                      </dd>
                      <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                        {priceDesc.note}
                      </p>
                    </div>

                    <div className="hm-surface-subtle rounded-xl p-3.5">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Custo atribuído (compra)
                      </dt>
                      <dd
                        className={[
                          'mt-1 text-lg font-bold tabular-nums',
                          costDesc.tone === 'attention'
                            ? 'text-[var(--hm-attention)]'
                            : 'text-[var(--hm-text)]',
                        ].join(' ')}
                      >
                        {costDesc.value}
                      </dd>
                      <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                        {costDesc.note}
                      </p>
                    </div>

                    <div className="hm-surface-subtle rounded-xl p-3.5">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Custos diretos pré-venda
                      </dt>
                      <dd className="mt-1 text-lg font-bold text-[var(--hm-text)] tabular-nums">
                        {directCostDesc.value}
                      </dd>
                      <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                        {directCostDesc.note}
                      </p>
                    </div>

                    <div className="hm-surface-subtle rounded-xl p-3.5">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Custo total da unidade
                      </dt>
                      <dd
                        className={[
                          'mt-1 text-lg font-bold tabular-nums',
                          totalCostDesc.tone === 'attention'
                            ? 'text-[var(--hm-attention)]'
                            : 'text-[var(--hm-text)]',
                        ].join(' ')}
                      >
                        {totalCostDesc.value}
                      </dd>
                      <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                        {totalCostDesc.note}
                      </p>
                    </div>

                    <div className="hm-surface-subtle rounded-xl p-3.5">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Entrada e idade em estoque
                      </dt>
                      <dd
                        className={[
                          'mt-1 text-lg font-bold tabular-nums',
                          ageDesc.available
                            ? 'text-[var(--hm-text)]'
                            : 'text-[var(--hm-attention)]',
                        ].join(' ')}
                      >
                        {ageDesc.value}
                      </dd>
                      <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                        Entrada: {formatIsoDatePtBr(item.entry_date)} ·{' '}
                        {ageDesc.available
                          ? `Ref. ${formatIsoDatePtBr(businessDate)} (${timezone})`
                          : ageDesc.note}
                      </p>
                    </div>

                    <div className="hm-surface-subtle rounded-xl p-3.5">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Condição física
                      </dt>
                      <dd className="mt-1 text-lg font-bold text-[var(--hm-text)]">
                        {ITEM_CONDITION_LABELS[item.condition]}
                      </dd>
                      <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                        Situação: {OPERATIONAL_STATUS_LABELS[item.operational_status]}
                      </p>
                    </div>
                  </dl>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="hm-surface-subtle rounded-xl p-3">
                      <p className="text-xs font-semibold text-[var(--hm-text-muted)]">Marca</p>
                      <p className="mt-0.5 break-words text-sm font-semibold text-[var(--hm-text)]">
                        {item.brand ?? 'Não informada'}
                      </p>
                    </div>
                    <div className="hm-surface-subtle rounded-xl p-3">
                      <p className="text-xs font-semibold text-[var(--hm-text-muted)]">Modelo</p>
                      <p className="mt-0.5 break-words text-sm font-semibold text-[var(--hm-text)]">
                        {item.model ?? 'Não informado'}
                      </p>
                    </div>
                    <div className="hm-surface-subtle rounded-xl p-3">
                      <p className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Número de série
                      </p>
                      <p className="mt-0.5 break-all font-mono text-sm font-semibold text-[var(--hm-text)]">
                        {item.serial_number ?? 'Não informado'}
                      </p>
                    </div>
                    <div className="hm-surface-subtle rounded-xl p-3">
                      <p className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Registrado em
                      </p>
                      <p className="mt-0.5 text-sm font-semibold text-[var(--hm-text)] tabular-nums">
                        {formatTimestampPtBr(item.recorded_at)}
                      </p>
                    </div>
                  </div>

                  {/* Origem navegável até a aquisição */}
                  <div className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Origem da unidade
                      </p>
                      {origin ? (
                        <>
                          <p className="mt-0.5 break-words text-sm font-bold text-[var(--hm-text)]">
                            {origin.title}
                          </p>
                          <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                            {ACQUISITION_TYPE_LABELS[origin.acquisition_type]} · Mês da compra{' '}
                            {formatIsoDatePtBr(origin.competence_date)} · Contratado:{' '}
                            <span className="font-semibold text-[var(--hm-text)] tabular-nums">
                              {formatBrlCents(origin.contracted_amount_cents, 'Desconhecido')}
                            </span>
                          </p>
                        </>
                      ) : (
                        <p className="mt-0.5 text-sm text-[var(--hm-text-secondary)]">
                          Sem aquisição de origem vinculada.
                        </p>
                      )}
                    </div>

                    {origin ? (
                      <button
                        type="button"
                        onClick={() => onOpenAcquisition(origin.id)}
                        className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                      >
                        <LayersIcon className="h-4 w-4 shrink-0" />
                        <span>Abrir aquisição de origem</span>
                      </button>
                    ) : null}
                  </div>

                  {item.notes ? (
                    <div className="hm-surface-subtle rounded-xl p-3.5 text-sm">
                      <p className="text-xs font-semibold text-[var(--hm-text-muted)]">Observações</p>
                      <p className="mt-1 whitespace-pre-wrap break-words text-[var(--hm-text)]">
                        {item.notes}
                      </p>
                    </div>
                  ) : null}

                  {exited ? (
                    <div className="hm-surface-subtle flex items-start gap-2.5 rounded-xl p-3.5 text-xs leading-relaxed text-[var(--hm-text-secondary)]">
                      <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        Unidade fora do estoque (
                        <strong>{OPERATIONAL_STATUS_LABELS[item.operational_status]}</strong>): a
                        edição de preço anunciado fica bloqueada para preservar o histórico da saída.
                      </span>
                    </div>
                  ) : null}

                </section>

                {/* Peça devolvida e descarte (NEG-04): liberar a peça continua sendo só pela avaliação (EST-03) */}
                {!techPanelState.open ? (
                  <InventoryAdjustmentsWorkspace
                    companyId={companyId}
                    detail={detail}
                    controller={disposalController}
                    snapshot={disposalSnapshot}
                    outdated={reloading}
                    externalLockReason={
                      hasExternalPendingLock
                        ? 'Há uma alteração de preço pendente. Resolva-a antes de descartar.'
                        : pendingTechnicalMarker !== null
                          ? 'Há um registro técnico pendente. Resolva-o antes de descartar.'
                          : undefined
                    }
                    onOpenInspection={
                      canRecordTechnical && pendingTechnicalMarker === null
                        ? () => setTechPanelState({ open: true, kind: 'inspection', relatedDefectId: null })
                        : undefined
                    }
                    onOpenOriginalSale={onOpenSale}
                    onReload={() => {
                      onItemUpdated?.()
                      triggerReload()
                    }}
                  />
                ) : null}

                {/* Painel de alteração auditável de preço anunciado */}
                {editorOpen && (!exited || lockedSubmission !== null) ? (
                  <section
                    aria-labelledby="titulo-alterar-preco"
                    className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
                  >
                    <div>
                      <h2
                        id="titulo-alterar-preco"
                        className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
                      >
                        {reviewDraft
                          ? 'Revisar alteração de preço anunciado'
                          : 'Alterar preço anunciado'}
                      </h2>
                      <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">
                        Altera apenas o preço anunciado em centavos e grava evento auditável na
                        mesma transação. Custos, resultado realizado, caixa e situação física
                        permanecem preservados.
                      </p>
                    </div>

                    {priceNotice ? (
                      <div
                        role="status"
                        className="hm-badge-action flex items-start gap-2.5 rounded-xl p-3.5 text-sm"
                      >
                        <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{priceNotice}</span>
                      </div>
                    ) : null}

                    {priceError ? (
                      <div
                        role="alert"
                        className="hm-badge-attention flex flex-col gap-2.5 rounded-xl p-3.5 text-sm"
                      >
                        <div className="flex items-start gap-2.5">
                          <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                          <div>
                            <p className="font-semibold">
                              {lockedSubmission
                                ? 'Resultado incerto após perda da resposta'
                                : versionConflict
                                  ? 'Conflito de concorrência detectado'
                                  : 'Não foi possível concluir a alteração'}
                            </p>
                            <p className="mt-0.5">{priceError}</p>
                            {versionConflict ? (
                              <p className="mt-1 text-xs">
                                Versão esperada: v{versionConflict.expectedVersion}
                                {versionConflict.currentVersion !== undefined
                                  ? ` · Versão atual no banco: v${versionConflict.currentVersion}`
                                  : ''}
                                . Nenhuma sobrescrita foi aplicada.
                              </p>
                            ) : null}
                          </div>
                        </div>

                        {versionConflict ? (
                          <div>
                            <button
                              type="button"
                              onClick={() => {
                                setEditorOpen(false)
                                setReviewDraft(null)
                                setPriceError(null)
                                triggerReload()
                              }}
                              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
                            >
                              <RefreshIcon className="h-4 w-4 shrink-0" />
                              <span>Recarregar unidade</span>
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {!reviewDraft ? (
                      <form onSubmit={handleReviewPriceChange} className="flex flex-col gap-4" noValidate>
                        <div className="max-w-sm">
                          <label
                            htmlFor="input-novo-preco-anunciado"
                            className="block text-sm font-semibold text-[var(--hm-text)]"
                          >
                            Novo preço anunciado (R$)
                          </label>
                          <input
                            id="input-novo-preco-anunciado"
                            type="text"
                            inputMode="decimal"
                            value={priceInput}
                            disabled={isEditingLocked}
                            onChange={(e) => {
                              setPriceInput(e.target.value)
                              setPriceError(null)
                            }}
                            placeholder="Ex.: 1.499,90 ou 0,00"
                            className="mt-1.5 min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2 text-base font-semibold text-[var(--hm-text)] tabular-nums focus:border-[var(--hm-action)]"
                          />
                          <p className="mt-1.5 text-xs text-[var(--hm-text-secondary)]">
                            Preço atual:{' '}
                            <strong className="text-[var(--hm-text)] tabular-nums">
                              {priceDesc.value}
                            </strong>
                            . Use <span className="font-mono">0,00</span> para zero declarado.
                          </p>
                        </div>

                        <div className="flex flex-wrap gap-2.5">
                          <button
                            type="submit"
                            disabled={isEditingLocked}
                            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
                          >
                            Revisar alteração
                          </button>
                          <button
                            type="button"
                            disabled={isEditingLocked}
                            onClick={closePriceEditor}
                            className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="flex flex-col gap-4">
                        {isReviewOutdated ? (
                          <div
                            role="alert"
                            className="hm-badge-attention flex flex-col gap-2.5 rounded-xl p-3.5 text-sm"
                          >
                            <div className="flex items-start gap-2.5">
                              <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                              <div>
                                <p className="font-semibold">
                                  Revisão desatualizada — nova conferência obrigatória
                                </p>
                                <p className="mt-0.5">
                                  Esta unidade mudou após você abrir a revisão (versão revisada v
                                  {reviewDraft.expectedVersion}, preço anterior{' '}
                                  {formatBrlCents(reviewDraft.previousCents, 'Sem preço')}; versão
                                  atual v{item.version}, preço atual {priceDesc.value}). Nenhuma
                                  sobrescrita foi aplicada.
                                </p>
                              </div>
                            </div>
                            <div>
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewDraft(null)
                                  setPriceError(null)
                                  setPriceNotice(null)
                                  setIdempotencyKey(generateIdempotencyKey('est02-price'))
                                }}
                                className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
                              >
                                <RefreshIcon className="h-4 w-4 shrink-0" />
                                <span>Revisar novamente com os dados atuais</span>
                              </button>
                            </div>
                          </div>
                        ) : null}

                        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div className="hm-surface-subtle rounded-xl p-3.5">
                            <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                              Preço anterior
                            </dt>
                            <dd className="mt-1 text-base font-bold text-[var(--hm-text)] tabular-nums">
                              {formatBrlCents(reviewDraft.previousCents, 'Sem preço')}
                            </dd>
                          </div>
                          <div className="hm-surface-subtle rounded-xl p-3.5">
                            <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                              Novo preço anunciado
                            </dt>
                            <dd className="mt-1 text-base font-bold text-[var(--hm-text)] tabular-nums">
                              {formatBrlCents(reviewDraft.newCents)}
                            </dd>
                            {reviewDraft.newCents === 0 ? (
                              <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                                Zero declarado
                              </p>
                            ) : null}
                          </div>
                          <div className="hm-surface-subtle rounded-xl p-3.5">
                            <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                              Diferença
                            </dt>
                            <dd className="mt-1 text-base font-bold text-[var(--hm-text)] tabular-nums">
                              {formatPriceDelta(reviewDraft.deltaCents)}
                            </dd>
                          </div>
                        </dl>

                        <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
                          Conferência: unidade <span className="font-mono">{item.sku}</span> (versão
                          revisada v{reviewDraft.expectedVersion}). Custo atribuído (
                          <strong>{costDesc.value}</strong>), resultado realizado, caixa e situação{' '}
                          <strong>{OPERATIONAL_STATUS_LABELS[item.operational_status]}</strong> não
                          serão alterados.
                        </p>

                        <div className="flex flex-wrap gap-2.5">
                          <button
                            type="button"
                            disabled={submitting || checking || abandoning || isReviewOutdated}
                            onClick={() => void handleConfirmPriceChange()}
                            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                          >
                            {submitting
                              ? 'Confirmando no servidor...'
                              : lockedSubmission
                                ? 'Reenviar mesma confirmação'
                                : 'Confirmar alteração de preço'}
                          </button>

                          {lockedSubmission ? (
                            <>
                              <button
                                type="button"
                                disabled={submitting || checking || abandoning}
                                onClick={() => void handleVerifyPending()}
                                className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
                              >
                                <RefreshIcon className="h-4 w-4 shrink-0" />
                                <span>
                                  {checking
                                    ? 'Verificando no servidor...'
                                    : 'Verificar se já foi confirmada'}
                                </span>
                              </button>
                              <CancelAttemptButton
                                disabled={submitting || checking || abandoning}
                                onConfirm={() => void handleAbandonPending()}
                                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:opacity-90 disabled:opacity-60 cursor-pointer"
                              >
                                {abandoning
                                  ? 'Cancelando no servidor...'
                                  : 'Cancelar tentativa anterior no servidor'}
                              </CancelAttemptButton>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => {
                                  setReviewDraft(null)
                                  setPriceError(null)
                                }}
                                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
                              >
                                Voltar e editar
                              </button>
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={closePriceEditor}
                                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text-secondary)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
                              >
                                Cancelar
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </section>
                ) : null}

                {/* Avarias registradas e atualizações vinculadas (EST-03) */}
                <section
                  aria-labelledby="titulo-avarias-unidade"
                  className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2
                        id="titulo-avarias-unidade"
                        className="text-base font-bold text-[var(--hm-text)] sm:text-lg"
                      >
                        Avarias registradas
                      </h2>
                      <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                        Resoluções e reclassificações geram novos eventos ligados ao registro
                        original, preservando a linha do tempo.
                      </p>
                    </div>
                    {canRecordTechnical ? (
                      <button
                        type="button"
                        disabled={pendingTechnicalMarker !== null}
                        onClick={() =>
                          setTechPanelState({
                            open: true,
                            kind: 'defect_reported',
                            relatedDefectId: null,
                          })
                        }
                        className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-50 cursor-pointer"
                      >
                        Registrar avaria
                      </button>
                    ) : null}
                  </div>

                  {defects.length === 0 ? (
                    <p className="hm-surface-subtle rounded-xl p-4 text-sm text-[var(--hm-text-secondary)]">
                      Nenhuma avaria registrada para esta unidade.
                    </p>
                  ) : (
                    <ol className="flex flex-col gap-3" aria-label="Avarias registradas">
                      {defects.map((def) => (
                        <li
                          key={def.eventId}
                          className="hm-surface-subtle flex flex-col gap-2.5 rounded-xl p-3.5"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={[
                                  'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold',
                                  def.status === 'resolved'
                                    ? 'hm-badge-gain'
                                    : def.status === 'reclassified'
                                      ? 'hm-badge-action'
                                      : 'hm-badge-attention',
                                ].join(' ')}
                              >
                                {def.status === 'open'
                                  ? 'Aberta'
                                  : DEFECT_RESOLUTION_LABELS[def.status]}
                              </span>
                              <span className="text-xs font-semibold text-[var(--hm-text)]">
                                {DEFECT_CATEGORY_LABELS[def.currentCategory]} · Gravidade{' '}
                                {DEFECT_SEVERITY_LABELS[def.currentSeverity]}
                              </span>
                            </div>

                            {canRecordTechnical ? (
                              <button
                                type="button"
                                disabled={pendingTechnicalMarker !== null}
                                onClick={() =>
                                  setTechPanelState({
                                    open: true,
                                    kind: 'defect_update',
                                    relatedDefectId: def.eventId,
                                  })
                                }
                                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-50 cursor-pointer"
                              >
                                Resolver / reclassificar
                              </button>
                            ) : null}
                          </div>

                          <p className="break-words text-sm font-semibold text-[var(--hm-text)]">
                            {def.description}
                          </p>
                          {def.pricingImpact ? (
                            <p className="text-xs text-[var(--hm-text-secondary)]">
                              Efeito na precificação: {def.pricingImpact}
                            </p>
                          ) : null}
                          <p className="text-xs text-[var(--hm-text-secondary)]">
                            Registrada por{' '}
                            <strong className="text-[var(--hm-text)]">
                              {describeActor(def.actorUserId, def.actorSource, userId)}
                            </strong>{' '}
                            em {formatIsoDatePtBr(def.businessDate)} (
                            {formatTimestampPtBr(def.recordedAt)})
                          </p>

                          {def.updates.length > 0 ? (
                            <ul
                              className="mt-1 flex flex-col gap-1.5 border-l-2 border-[var(--hm-border-strong)] pl-3"
                              aria-label="Atualizações da avaria"
                            >
                              {def.updates.map((upd) => (
                                <li key={upd.eventId} className="text-xs text-[var(--hm-text-secondary)]">
                                  <strong className="text-[var(--hm-text)]">
                                    {DEFECT_RESOLUTION_LABELS[upd.action]}
                                  </strong>
                                  {upd.action === 'reclassified' && upd.category && upd.severity
                                    ? ` (${DEFECT_CATEGORY_LABELS[upd.category]} · ${DEFECT_SEVERITY_LABELS[upd.severity]})`
                                    : ''}
                                  : {upd.note} —{' '}
                                  {describeActor(upd.actorUserId, upd.actorSource, userId)} em{' '}
                                  {formatIsoDatePtBr(upd.businessDate)}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  )}
                </section>

                {/* Custos diretos antes da venda */}
                <section
                  aria-labelledby="titulo-custos-diretos"
                  className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
                >
                  <div>
                    <h2
                      id="titulo-custos-diretos"
                      className="text-base font-bold text-[var(--hm-text)] sm:text-lg"
                    >
                      Custos diretos antes da venda
                    </h2>
                    <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                      Lançamentos imutáveis vinculados uma única vez ao evento de teste ou reparo
                      pré-venda. Sem lançamento de caixa, frete ou rateio compartilhado.
                    </p>
                  </div>

                  {costEntries.length === 0 ? (
                    <p className="hm-surface-subtle rounded-xl p-4 text-sm text-[var(--hm-text-secondary)]">
                      Nenhum custo direto pré-venda registrado para esta unidade.
                    </p>
                  ) : (
                    <ol className="flex flex-col gap-2.5" aria-label="Custos diretos pré-venda">
                      {costEntries.map((entry) => (
                        <li
                          key={entry.id}
                          className="hm-surface-subtle flex flex-col gap-1.5 rounded-xl p-3.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="hm-badge-action inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold">
                                {PRE_SALE_COST_ORIGIN_LABELS[entry.cost_origin]}
                              </span>
                              <span className="text-sm font-bold text-[var(--hm-text)] tabular-nums">
                                {formatBrlCents(entry.amount_cents)}
                                {entry.amount_cents === 0 ? ' (zero declarado)' : ''}
                              </span>
                            </div>
                            <p className="mt-1 break-words text-sm text-[var(--hm-text)]">
                              {entry.description}
                            </p>
                            <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                              Autor:{' '}
                              <strong className="text-[var(--hm-text)]">
                                {describeActor(entry.actor_user_id, entry.actor_source, userId)}
                              </strong>{' '}
                              · Data de negócio: {formatIsoDatePtBr(entry.business_date)}
                            </p>
                          </div>
                          <p className="shrink-0 text-xs text-[var(--hm-text-muted)] tabular-nums">
                            {formatTimestampPtBr(entry.recorded_at)}
                          </p>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>

                {/* Histórico de preço anunciado */}
                <section
                  aria-labelledby="titulo-historico-preco"
                  className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
                >
                  <div>
                    <h2
                      id="titulo-historico-preco"
                      className="text-base font-bold text-[var(--hm-text)] sm:text-lg"
                    >
                      Histórico de preço anunciado
                    </h2>
                    <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                      Registros imutáveis gravados na mesma transação da atualização de preço.
                    </p>
                  </div>

                  {priceHistory.length === 0 ? (
                    <p className="hm-surface-subtle rounded-xl p-4 text-sm text-[var(--hm-text-secondary)]">
                      Nenhuma alteração de preço anunciado registrada até o momento.
                    </p>
                  ) : (
                    <ol className="flex flex-col gap-2.5" aria-label="Histórico de preço anunciado">
                      {priceHistory.map((entry) => (
                        <li
                          key={entry.eventId}
                          className="hm-surface-subtle flex flex-col gap-1.5 rounded-xl p-3.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[var(--hm-text)] tabular-nums">
                              <span>
                                {formatBrlCents(entry.previousCents, 'Sem preço')}
                              </span>{' '}
                              →{' '}
                              <span>{formatBrlCents(entry.newCents)}</span>
                              {entry.newCents === 0 ? (
                                <span className="ml-2 text-xs font-normal text-[var(--hm-text-secondary)]">
                                  (zero declarado)
                                </span>
                              ) : null}
                            </p>
                            <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                              Autor:{' '}
                              <strong className="text-[var(--hm-text)]">
                                {describeActor(entry.actorUserId, entry.actorSource, userId)}
                              </strong>{' '}
                              · Data de negócio: {formatIsoDatePtBr(entry.businessDate)}
                            </p>
                          </div>
                          <p className="shrink-0 text-xs text-[var(--hm-text-muted)] tabular-nums">
                            {formatTimestampPtBr(entry.recordedAt)}
                          </p>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>

                {/* Ciclos e eventos registrados */}
                <section
                  aria-labelledby="titulo-eventos-unidade"
                  className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
                >
                  <div>
                    <h2
                      id="titulo-eventos-unidade"
                      className="text-base font-bold text-[var(--hm-text)] sm:text-lg"
                    >
                      Ciclo atual e eventos registrados
                    </h2>
                    <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                      Fatos registrados na trilha imutável da unidade ({detail.events.length}{' '}
                      {detail.events.length === 1 ? 'evento' : 'eventos'}).
                    </p>
                  </div>

                  {detail.events.length === 0 ? (
                    <p className="hm-surface-subtle rounded-xl p-4 text-sm text-[var(--hm-text-secondary)]">
                      Nenhum evento registrado para esta unidade.
                    </p>
                  ) : (
                    <div className="flex flex-col gap-4">
                      {[...cycles].reverse().map((cycle) => (
                        <div key={cycle.number} className="flex flex-col gap-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-bold text-[var(--hm-text)]">
                              Ciclo {cycle.number}{' '}
                              {cycle.isCurrent ? '(atual)' : '(anterior)'}
                            </h3>
                            {cycle.startedAt ? (
                              <span className="text-xs text-[var(--hm-text-muted)] tabular-nums">
                                Início em {formatTimestampPtBr(cycle.startedAt)}
                              </span>
                            ) : null}
                          </div>

                          <ol className="flex flex-col gap-2" aria-label={`Eventos do ciclo ${cycle.number}`}>
                            {cycle.events.map((evt) => {
                              const isPriceEvt = isListedPriceChangeEvent(evt)
                              const techKind = getTechnicalEventKind(evt)
                              const condChange = readEventConditionChange(evt)
                              const evtDirectCost = readEventDirectCostCents(evt)
                              const opening =
                                typeof evt.details?.physical_opening === 'string' &&
                                evt.details.physical_opening in PHYSICAL_OPENING_LABELS
                                  ? (evt.details.physical_opening as PhysicalOpeningState)
                                  : null
                              const tested =
                                typeof evt.details?.tested_status === 'string' &&
                                evt.details.tested_status in TESTED_STATUS_LABELS
                                  ? (evt.details.tested_status as TestedStatus)
                                  : null
                              const inspResult =
                                typeof evt.details?.inspection_result === 'string' &&
                                evt.details.inspection_result in INSPECTION_RESULT_LABELS
                                  ? (evt.details.inspection_result as InspectionResult)
                                  : null
                              const testBlock =
                                evt.details?.test && typeof evt.details.test === 'object'
                                  ? (evt.details.test as Record<string, unknown>)
                                  : null

                              return (
                                <li
                                  key={evt.id}
                                  className="hm-surface-subtle flex flex-col gap-1.5 rounded-xl p-3.5"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="hm-badge-action inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold">
                                        {isPriceEvt
                                          ? 'Alteração de preço anunciado'
                                          : techKind
                                            ? TECHNICAL_RECORD_KIND_LABELS[techKind]
                                            : EVENT_TYPE_LABELS[evt.event_type]}
                                      </span>
                                      {evt.new_status ? (
                                        <span className="text-xs text-[var(--hm-text-secondary)]">
                                          {evt.previous_status && evt.previous_status !== evt.new_status
                                            ? `${OPERATIONAL_STATUS_LABELS[evt.previous_status]} → ${OPERATIONAL_STATUS_LABELS[evt.new_status]}`
                                            : OPERATIONAL_STATUS_LABELS[evt.new_status]}
                                        </span>
                                      ) : null}
                                      {evtDirectCost !== null ? (
                                        <span className="hm-badge-gain inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums">
                                          Custo direto: {formatBrlCents(evtDirectCost)}
                                          {evtDirectCost === 0 ? ' (zero declarado)' : ''}
                                        </span>
                                      ) : null}
                                    </div>
                                    <span className="text-xs text-[var(--hm-text-muted)] tabular-nums">
                                      {formatIsoDatePtBr(evt.business_date)} ·{' '}
                                      {formatTimestampPtBr(evt.recorded_at)}
                                    </span>
                                  </div>

                                  <p className="break-words text-sm font-semibold text-[var(--hm-text)]">
                                    {evt.summary}
                                  </p>
                                  {evt.event_type === 'status_changed' && typeof evt.details?.reason === 'string' && (
                                    <p className="break-words text-sm text-[var(--hm-text-secondary)]">Motivo: {evt.details.reason}</p>
                                  )}
                                  {condChange ? (
                                    <p className="text-xs text-[var(--hm-text-secondary)]">
                                      Condição física: {ITEM_CONDITION_LABELS[condChange.previous]} →{' '}
                                      {ITEM_CONDITION_LABELS[condChange.next]}
                                    </p>
                                  ) : null}
                                  {tested || inspResult || opening ? (
                                    <p className="text-xs text-[var(--hm-text-secondary)]">
                                      {[
                                        tested ? `Teste: ${TESTED_STATUS_LABELS[tested]}` : null,
                                        inspResult
                                          ? `Resultado: ${INSPECTION_RESULT_LABELS[inspResult]}`
                                          : null,
                                        opening
                                          ? `Abertura física: ${PHYSICAL_OPENING_LABELS[opening]}`
                                          : null,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </p>
                                  ) : null}
                                  {testBlock ? (
                                    <p className="text-xs text-[var(--hm-text-secondary)] tabular-nums">
                                      {[
                                        typeof testBlock.name === 'string' && testBlock.name
                                          ? `Teste ${testBlock.name}`
                                          : 'Teste registrado',
                                        typeof testBlock.result === 'string' &&
                                        testBlock.result in INSPECTION_RESULT_LABELS
                                          ? INSPECTION_RESULT_LABELS[
                                              testBlock.result as InspectionResult
                                            ]
                                          : null,
                                        typeof testBlock.duration_minutes === 'number'
                                          ? `${testBlock.duration_minutes} min`
                                          : null,
                                        typeof testBlock.temperature_celsius === 'number'
                                          ? `${testBlock.temperature_celsius} °C`
                                          : null,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </p>
                                  ) : null}
                                  <p className="text-xs text-[var(--hm-text-secondary)]">
                                    Autor: {describeActor(evt.actor_user_id, evt.actor_source, userId)}
                                  </p>
                                </li>
                              )
                            })}
                          </ol>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )
          })()}
          <DocumentsBlock companyId={companyId} link={{ type: 'inventory_item', id: itemId }} />
        </>
      ) : null}
    </div>
  )
}
