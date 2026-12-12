import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ITEM_CONDITION_LABELS,
  ITEM_CONDITION_OPTIONS,
  formatBrlCents,
  formatCentsForInput,
  formatIsoDatePtBr,
  parseBrlInputToCents,
} from '../../domain/acquisitions'
import {
  DEFAULT_INVENTORY_QUERY,
  INVENTORY_SORT_OPTIONS,
  INVENTORY_STATUS_FILTER_OPTIONS,
  describeAge,
  describeCost,
  describeListedPrice,
  parseAgeBoundInput,
} from '../../domain/inventory'
import { downloadFile } from '../../app/downloadFile'
import { buildInventoryCsv } from '../../inventory/inventoryCsv'
import { countInventoryFilters, inventoryQueriesEqual, queryCategory, withInventoryCategory } from './inventoryCategoryScope'
import type { ItemCondition } from '../../domain/contracts'
import {
  clearAllPendingPriceChangeMarkers,
  clearPendingPriceChangeMarker,
  loadPendingPriceChangeMarker,
  type PendingPriceChangeMarker,
} from '../../inventory/pendingPriceChangeStorage'
import {
  clearAllPendingTechnicalEventMarkers,
  clearPendingTechnicalEventMarker,
  loadPendingTechnicalEventMarker,
  type PendingTechnicalEventMarker,
} from '../../inventory/pendingTechnicalEventStorage'
import {
  TECHNICAL_RECORD_KIND_LABELS,
  describeTotalUnitCost,
} from '../../domain/technicalEvents'
import type {
  InventoryAgeMode,
  InventoryOriginOption,
  InventoryPage,
  InventoryPriceMode,
  InventoryQuery,
  InventoryService,
  InventorySort,
  InventoryStatusFilter,
} from '../../inventory/types'
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  RefreshIcon,
  SearchIcon,
} from '../Icons'
import {
  PendingDisposalPanel,
  clearAdjustmentMarkersOutsideScope,
  focusItemAdjustments,
  getDisposalCommandController,
  hasDisposalOperations,
  useDisposalSnapshot,
} from '../adjustments'
import { InventoryItemDetailView } from './InventoryItemDetailView'
import { InventoryStatusBadge } from './InventoryStatusBadge'

interface InventorySectionProps {
  readonly userId: string
  readonly companyId: string
  readonly service: InventoryService | null
  readonly query: InventoryQuery
  readonly onQueryChange: (next: InventoryQuery) => void
  readonly selectedItemId: string | null
  readonly selectedItemBanner?: string | null
  readonly onSelectItem: (itemId: string | null, banner?: string | null) => void
  readonly onOpenAcquisition: (acquisitionId: string) => void
  readonly onReserveItem?: (itemId: string) => void
  readonly onOpenReservations?: () => void
  readonly onSellItem?: (itemId: string) => void
  readonly onOpenSales?: () => void
  /** Abre uma venda pelo id (venda de origem do ciclo); ausente, o botão não aparece. */
  readonly onOpenSale?: (saleId: string) => void
  readonly onExchangeItem?: (itemId: string) => void
  readonly onOpenExchange?: (exchangeId: string) => void
  readonly onOpenExchanges?: () => void
  readonly detailBackLabel?: string
  readonly onDetailBackOverride?: () => void
  readonly autoReconciling?: boolean
  readonly initialReconcileFeedback?: {
    readonly kind: 'status' | 'error'
    readonly message: string
  } | null
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}

type ListState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string; readonly scope?: string }
  | { readonly status: 'loaded'; readonly page: InventoryPage; readonly scope: string }

interface FilterDraft {
  readonly search: string
  readonly origin: string
  readonly condition: ItemCondition | 'all'
  readonly status: InventoryStatusFilter
  readonly ageMode: InventoryAgeMode
  readonly ageMinInput: string
  readonly ageMaxInput: string
  readonly priceMode: InventoryPriceMode
  readonly priceMinInput: string
  readonly priceMaxInput: string
  readonly sort: InventorySort
}

function queryToDraft(query: InventoryQuery): FilterDraft {
  return {
    search: query.search,
    origin: query.origin,
    condition: query.condition,
    status: query.status,
    ageMode: query.ageMode,
    ageMinInput: query.ageMinDays !== null ? String(query.ageMinDays) : '',
    ageMaxInput: query.ageMaxDays !== null ? String(query.ageMaxDays) : '',
    priceMode: query.priceMode,
    priceMinInput: formatCentsForInput(query.priceMinCents),
    priceMaxInput: formatCentsForInput(query.priceMaxCents),
    sort: query.sort,
  }
}

const RECOVERY_COALESCE_WINDOW_MS = 250

type ExportRaw =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly scope: string; readonly query: InventoryQuery }
  | {
      readonly status: 'done' | 'blocked' | 'error'
      readonly message: string
      readonly scope: string
      readonly query: InventoryQuery
    }

export function InventorySection({
  userId,
  companyId,
  service,
  query,
  onQueryChange,
  selectedItemId,
  selectedItemBanner = null,
  onSelectItem,
  onOpenAcquisition,
  onReserveItem,
  onOpenReservations,
  onSellItem,
  onOpenSales,
  onOpenSale,
  onExchangeItem,
  onOpenExchange,
  onOpenExchanges,
  detailBackLabel,
  onDetailBackOverride,
  autoReconciling = false,
  initialReconcileFeedback = null,
  onSessionExpired,
  onPendingMarkerChanged,
}: InventorySectionProps) {
  const activeScope = `${userId}:${companyId}`
  const [draft, setDraft] = useState<FilterDraft>(() => queryToDraft(query))
  const [filterError, setFilterError] = useState<string | null>(null)
  const [originState, setOriginState] = useState<{
    readonly scope: string
    readonly options: readonly InventoryOriginOption[]
  }>({ scope: activeScope, options: [] })
  const [listState, setListState] = useState<ListState>(() =>
    service
      ? { status: 'loading' }
      : { status: 'error', message: 'Serviço de estoque não está disponível neste ambiente.' },
  )
  const [reloadToken, setReloadToken] = useState(0)
  const [exportRaw, setExportRaw] = useState<ExportRaw>({ status: 'idle' })
  const latestExportScopeRef = useRef<{ readonly scope: string; readonly query: InventoryQuery }>({
    scope: activeScope,
    query,
  })
  const queryInFlightRef = useRef(false)
  const queryInFlightSourceRef = useRef<'standard' | 'recovery' | null>(null)
  const pendingRecoveryRef = useRef(false)
  const recoveryBurstUntilRef = useRef(0)
  const nextLoadSourceRef = useRef<'standard' | 'recovery'>('standard')
  const mutationBusyRef = useRef(false)
  const querySeqRef = useRef(0)
  const originsSeqRef = useRef(0)
  const [pendingMarker, setPendingMarker] = useState<PendingPriceChangeMarker | null>(() =>
    loadPendingPriceChangeMarker(userId, companyId),
  )
  const [pendingTechnicalMarker, setPendingTechnicalMarker] =
    useState<PendingTechnicalEventMarker | null>(() =>
      loadPendingTechnicalEventMarker(userId, companyId),
    )
  const [reconciling, setReconciling] = useState(false)
  const [abandoning, setAbandoning] = useState(false)
  const [reconcileMessage, setReconcileMessage] = useState<string | null>(() =>
    initialReconcileFeedback?.kind === 'status' ? initialReconcileFeedback.message : null,
  )
  const [reconcileError, setReconcileError] = useState<string | null>(() =>
    initialReconcileFeedback?.kind === 'error' ? initialReconcileFeedback.message : null,
  )

  // Descarte: só existe quando o serviço do ambiente oferece registro, verificação e cancelamento.
  const disposalController = useMemo(
    () => (hasDisposalOperations(service) ? getDisposalCommandController(service, userId, companyId) : null),
    [companyId, service, userId],
  )
  const disposalSnapshot = useDisposalSnapshot(disposalController)

  useEffect(() => {
    disposalController?.setHandlers({ onSessionExpired, onPendingMarkerChanged })
  }, [disposalController, onPendingMarkerChanged, onSessionExpired])

  // Marcadores de outro usuário ou empresa não sobrevivem à troca de contexto na mesma aba.
  useEffect(() => {
    clearAdjustmentMarkersOutsideScope(userId, companyId)
  }, [companyId, userId])

  const syncPendingMarker = useCallback(() => {
    setPendingMarker(loadPendingPriceChangeMarker(userId, companyId))
    setPendingTechnicalMarker(loadPendingTechnicalEventMarker(userId, companyId))
    onPendingMarkerChanged?.()
  }, [companyId, onPendingMarkerChanged, userId])

  useEffect(() => {
    mutationBusyRef.current = reconciling || abandoning || autoReconciling
  }, [abandoning, autoReconciling, reconciling])

  useEffect(() => {
    pendingRecoveryRef.current = false
    recoveryBurstUntilRef.current = 0
    nextLoadSourceRef.current = 'standard'
    return () => {
      pendingRecoveryRef.current = false
      recoveryBurstUntilRef.current = 0
      nextLoadSourceRef.current = 'standard'
      queryInFlightSourceRef.current = null
    }
  }, [activeScope, query, selectedItemId, service])

  const triggerReload = useCallback(() => {
    if (!service) {
      setListState({
        status: 'error',
        message: 'Serviço de estoque não está disponível neste ambiente.',
      })
      return
    }
    pendingRecoveryRef.current = false
    recoveryBurstUntilRef.current = 0
    nextLoadSourceRef.current = 'standard'
    queryInFlightRef.current = true
    queryInFlightSourceRef.current = 'standard'
    setListState({ status: 'loading' })
    setReloadToken((prev) => prev + 1)
  }, [service])

  // Troca de empresa, usuário ou consulta aplicada descarta uma exportação em andamento ou concluída.
  useEffect(() => {
    latestExportScopeRef.current = { scope: activeScope, query }
  }, [activeScope, query])
  const exportState: ExportRaw =
    exportRaw.status !== 'idle' && exportRaw.scope === activeScope && exportRaw.query === query
      ? exportRaw
      : { status: 'idle' }

  const exportInventory = service?.exportInventory
  const handleExportCsv = useCallback(async () => {
    if (!service || !exportInventory) return
    const origin = { scope: activeScope, query }
    const isCurrent = () =>
      latestExportScopeRef.current.scope === origin.scope &&
      latestExportScopeRef.current.query === origin.query
    setExportRaw({ status: 'loading', ...origin })
    const res = await exportInventory.call(service, companyId, query)
    if (!isCurrent()) return
    if (!res.ok) {
      if (res.code === 'session_expired') {
        onSessionExpired()
        return
      }
      setExportRaw({
        status: 'error',
        message: 'Não foi possível exportar o estoque agora. Tente novamente em instantes.',
        ...origin,
      })
      return
    }
    const csv = buildInventoryCsv(res.data)
    if (!csv.ok) {
      setExportRaw(
        csv.reason === 'too_large'
          ? {
              status: 'blocked',
              message: `O recorte tem ${csv.total} itens; refine os filtros para exportar até ${csv.maxRows}.`,
              ...origin,
            }
          : {
              status: 'error',
              message: 'A exportação veio incompleta e nada foi baixado. Tente novamente.',
              ...origin,
            },
      )
      return
    }
    try {
      downloadFile(csv.file)
    } catch {
      setExportRaw({ status: 'error', message: 'Não foi possível gerar o arquivo para download.', ...origin })
      return
    }
    setExportRaw({
      status: 'done',
      message: `${csv.file.rowCount} ${csv.file.rowCount === 1 ? 'item exportado' : 'itens exportados'} em ${csv.file.filename}.`,
      ...origin,
    })
  }, [activeScope, companyId, exportInventory, onSessionExpired, query, service])

  const requestRecoveryReload = useCallback(() => {
    if (!service || selectedItemId !== null) {
      return
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return
    }
    if (reconciling || abandoning || autoReconciling || mutationBusyRef.current) {
      return
    }

    const now = Date.now()
    if (queryInFlightRef.current) {
      // Eventos do mesmo retorno coalescem na leitura de recuperação já ativa.
      if (
        queryInFlightSourceRef.current === 'recovery' &&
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
    queryInFlightRef.current = true
    queryInFlightSourceRef.current = 'recovery'
    setReloadToken((prev) => prev + 1)
  }, [abandoning, autoReconciling, reconciling, selectedItemId, service])

  useEffect(() => {
    if (!service || selectedItemId !== null) {
      return
    }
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
  }, [requestRecoveryReload, selectedItemId, service])

  useEffect(() => {
    if (!service || selectedItemId !== null) {
      return
    }
    let active = true
    const seq = ++originsSeqRef.current
    async function loadOrigins() {
      const res = await service!.listOriginOptions(companyId)
      if (!active || originsSeqRef.current !== seq) return
      if (!res.ok) {
        if (res.code === 'session_expired') {
          clearAllPendingPriceChangeMarkers()
          onSessionExpired()
        }
        return
      }
      setOriginState({ scope: activeScope, options: res.data })
    }
    void loadOrigins()
    return () => {
      active = false
    }
  }, [activeScope, companyId, onSessionExpired, reloadToken, selectedItemId, service, userId])

  useEffect(() => {
    if (!service || selectedItemId !== null) {
      queryInFlightRef.current = false
      queryInFlightSourceRef.current = null
      pendingRecoveryRef.current = false
      return
    }
    let active = true
    const seq = ++querySeqRef.current
    const loadSource = nextLoadSourceRef.current
    nextLoadSourceRef.current = 'standard'
    queryInFlightRef.current = true
    queryInFlightSourceRef.current = loadSource
    let allowTrailingRecovery = true
    async function runQuery() {
      try {
        const res = await service!.queryInventory(companyId, query)
        if (!active || querySeqRef.current !== seq) return
        if (!res.ok) {
          if (res.code === 'session_expired') {
            allowTrailingRecovery = false
            pendingRecoveryRef.current = false
            recoveryBurstUntilRef.current = 0
            clearAllPendingPriceChangeMarkers()
            onSessionExpired()
            return
          }
          setListState({ status: 'error', message: res.message, scope: activeScope })
          return
        }
        if (res.data.items.some((entry) => entry.item.company_id !== companyId)) {
          allowTrailingRecovery = false
          pendingRecoveryRef.current = false
          recoveryBurstUntilRef.current = 0
          setListState({
            status: 'error',
            message: 'A resposta de estoque pertence a outra empresa e foi descartada.',
            scope: activeScope,
          })
          return
        }
        setListState({ status: 'loaded', page: res.data, scope: activeScope })
      } finally {
        if (active && querySeqRef.current === seq) {
          queryInFlightRef.current = false
          queryInFlightSourceRef.current = null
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
            queryInFlightRef.current = true
            queryInFlightSourceRef.current = 'recovery'
            setReloadToken((prev) => prev + 1)
          } else {
            pendingRecoveryRef.current = false
          }
        }
      }
    }
    void runQuery()
    return () => {
      active = false
      queryInFlightRef.current = false
      queryInFlightSourceRef.current = null
    }
  }, [activeScope, companyId, onSessionExpired, query, reloadToken, selectedItemId, service, userId])

  async function handleVerifyPendingMarker() {
    if (!pendingMarker || !service) {
      return
    }
    setReconciling(true)
    setReconcileError(null)
    setReconcileMessage(null)

    const res = await service.checkPriceChange(companyId, pendingMarker.idempotencyKey)
    setReconciling(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingPriceChangeMarkers()
        syncPendingMarker()
        onSessionExpired()
        return
      }
      setReconcileError(res.message)
      return
    }

    if (res.data.status === 'completed') {
      clearPendingPriceChangeMarker(userId, companyId)
      syncPendingMarker()
      onSelectItem(
        res.data.result.itemId,
        `Alteração de preço anterior recuperada com segurança: já estava confirmada no banco (${formatBrlCents(res.data.result.listedPriceCents)}).`,
      )
      return
    }

    if (res.data.status === 'abandoned') {
      clearPendingPriceChangeMarker(userId, companyId)
      syncPendingMarker()
      setReconcileMessage(
        'A tentativa anterior já estava cancelada definitivamente no servidor. Você pode editar preços normalmente.',
      )
      triggerReload()
      return
    }

    if (res.data.status === 'in_progress') {
      setReconcileError(
        'A alteração anterior ainda está em processamento no servidor. Aguarde instantes e clique novamente em "Verificar alteração pendente".',
      )
      return
    }

    setReconcileError(
      'Nenhum recibo confirmado até o momento — a tentativa anterior pode estar atrasada. Verifique novamente ou cancele definitivamente no servidor para liberar novas edições.',
    )
  }

  async function handleAbandonPendingMarker() {
    if (!pendingMarker || !service) {
      return
    }
    setAbandoning(true)
    setReconcileError(null)
    setReconcileMessage(null)

    const res = await service.abandonPriceChange(companyId, pendingMarker.idempotencyKey)
    setAbandoning(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingPriceChangeMarkers()
        syncPendingMarker()
        onSessionExpired()
        return
      }
      setReconcileError(res.message)
      return
    }

    clearPendingPriceChangeMarker(userId, companyId)
    syncPendingMarker()

    if (res.data.outcome === 'completed') {
      onSelectItem(
        res.data.result.itemId,
        `A alteração anterior concluiu no servidor antes do cancelamento — recuperada sem duplicação (${formatBrlCents(res.data.result.listedPriceCents)}).`,
      )
      return
    }

    setReconcileMessage(
      'Tentativa anterior cancelada definitivamente no servidor (chegadas atrasadas serão bloqueadas).',
    )
    triggerReload()
  }

  async function handleVerifyPendingTechnicalMarker() {
    if (!pendingTechnicalMarker || !service?.checkTechnicalEvent) {
      return
    }
    setReconciling(true)
    setReconcileError(null)
    setReconcileMessage(null)

    const res = await service.checkTechnicalEvent(companyId, pendingTechnicalMarker.idempotencyKey)
    setReconciling(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingPriceChangeMarkers()
        clearAllPendingTechnicalEventMarkers()
        syncPendingMarker()
        onSessionExpired()
        return
      }
      setReconcileError(res.message)
      return
    }

    if (res.data.status === 'completed') {
      clearPendingTechnicalEventMarker(userId, companyId)
      syncPendingMarker()
      onSelectItem(
        res.data.result.itemId,
        `${TECHNICAL_RECORD_KIND_LABELS[res.data.result.recordKind]} anterior recuperado com segurança (sem duplicação).`,
      )
      return
    }

    if (res.data.status === 'abandoned') {
      clearPendingTechnicalEventMarker(userId, companyId)
      syncPendingMarker()
      setReconcileMessage(
        'A tentativa anterior de registro técnico já estava cancelada definitivamente no servidor.',
      )
      triggerReload()
      return
    }

    setReconcileError(
      res.data.status === 'in_progress'
        ? 'O registro técnico anterior ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
        : 'Nenhum recibo confirmado até o momento — a tentativa anterior pode estar atrasada. Verifique novamente ou cancele definitivamente no servidor.',
    )
  }

  async function handleAbandonPendingTechnicalMarker() {
    if (!pendingTechnicalMarker || !service?.abandonTechnicalEvent) {
      return
    }
    setAbandoning(true)
    setReconcileError(null)
    setReconcileMessage(null)

    const res = await service.abandonTechnicalEvent(
      companyId,
      pendingTechnicalMarker.idempotencyKey,
    )
    setAbandoning(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingPriceChangeMarkers()
        clearAllPendingTechnicalEventMarkers()
        syncPendingMarker()
        onSessionExpired()
        return
      }
      setReconcileError(res.message)
      return
    }

    clearPendingTechnicalEventMarker(userId, companyId)
    syncPendingMarker()

    if (res.data.outcome === 'completed') {
      onSelectItem(
        res.data.result.itemId,
        'O registro técnico anterior concluiu no servidor antes do cancelamento — recuperado sem duplicação.',
      )
      return
    }

    setReconcileMessage(
      'Tentativa anterior de registro técnico cancelada definitivamente no servidor (chegadas atrasadas serão bloqueadas).',
    )
    triggerReload()
  }

  function applyQueryUpdate(nextQuery: InventoryQuery) {
    if (!service) {
      setListState({
        status: 'error',
        message: 'Serviço de estoque não está disponível neste ambiente.',
      })
      return
    }
    if (inventoryQueriesEqual(query, nextQuery)) {
      if (listState.status === 'error') {
        triggerReload()
      }
      return
    }
    setListState({ status: 'loading' })
    onQueryChange(nextQuery)
  }

  function handleApplyFilters(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFilterError(null)

    let ageMinDays: number | null = null
    let ageMaxDays: number | null = null
    if (draft.ageMode === 'range') {
      const minRes = parseAgeBoundInput(draft.ageMinInput)
      if (!minRes.ok) {
        setFilterError(`Idade mínima: ${minRes.error}`)
        return
      }
      const maxRes = parseAgeBoundInput(draft.ageMaxInput)
      if (!maxRes.ok) {
        setFilterError(`Idade máxima: ${maxRes.error}`)
        return
      }
      if (minRes.value === null && maxRes.value === null) {
        setFilterError('Informe ao menos a idade mínima ou máxima em dias para filtrar por faixa.')
        return
      }
      if (minRes.value !== null && maxRes.value !== null && minRes.value > maxRes.value) {
        setFilterError('A idade mínima não pode ser maior que a idade máxima.')
        return
      }
      ageMinDays = minRes.value
      ageMaxDays = maxRes.value
    }

    let priceMinCents = null
    let priceMaxCents = null
    if (draft.priceMode === 'range') {
      const minRes = parseBrlInputToCents(draft.priceMinInput)
      if (!minRes.ok) {
        setFilterError(`Preço mínimo: ${minRes.error}`)
        return
      }
      const maxRes = parseBrlInputToCents(draft.priceMaxInput)
      if (!maxRes.ok) {
        setFilterError(`Preço máximo: ${maxRes.error}`)
        return
      }
      if (minRes.value === null && maxRes.value === null) {
        setFilterError('Informe ao menos o preço mínimo ou máximo em reais para filtrar por faixa.')
        return
      }
      if (minRes.value !== null && maxRes.value !== null && minRes.value > maxRes.value) {
        setFilterError('O preço mínimo não pode ser maior que o preço máximo.')
        return
      }
      priceMinCents = minRes.value
      priceMaxCents = maxRes.value
    }

    // A categoria aplicada é um escopo próprio, separado do texto da busca: buscar não a remove.
    applyQueryUpdate(withInventoryCategory({
      search: draft.search.trim(),
      origin: draft.origin,
      condition: draft.condition,
      status: draft.status,
      ageMode: draft.ageMode,
      ageMinDays,
      ageMaxDays,
      priceMode: draft.priceMode,
      priceMinCents,
      priceMaxCents,
      sort: draft.sort,
      page: 0,
    }, queryCategory(query)))
  }

  function handleRemoveCategory() {
    setFilterError(null)
    applyQueryUpdate({ ...withInventoryCategory(query, null), page: 0 })
  }

  function handleClearFilters() {
    setFilterError(null)
    setDraft(queryToDraft(DEFAULT_INVENTORY_QUERY))
    applyQueryUpdate({ ...DEFAULT_INVENTORY_QUERY })
  }

  function handleSortChange(nextSort: InventorySort) {
    setDraft((prev) => ({ ...prev, sort: nextSort }))
    applyQueryUpdate({
      ...query,
      sort: nextSort,
      page: 0,
    })
  }

  function handlePageChange(nextPage: number) {
    applyQueryUpdate({
      ...query,
      page: Math.max(0, nextPage),
    })
  }

  if (selectedItemId !== null) {
    if (!service) {
      return (
        <section role="alert" className="hm-surface mx-auto max-w-3xl rounded-2xl p-6">
          <h1 className="text-lg font-bold text-[var(--hm-text)]">Serviço indisponível</h1>
          <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">
            Não é possível consultar o detalhe da unidade sem conexão ao banco autorizado.
          </p>
        </section>
      )
    }

    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
        {disposalController && disposalSnapshot ? (
          <PendingDisposalPanel
            snapshot={disposalSnapshot}
            controller={disposalController}
            viewedItemId={selectedItemId}
            onOpenItem={(itemId) => onSelectItem(itemId, null)}
            onResolutionDismissed={focusItemAdjustments}
          />
        ) : null}
      <InventoryItemDetailView
        userId={userId}
        companyId={companyId}
        itemId={selectedItemId}
        service={service}
        initialBanner={selectedItemBanner}
        backLabel={onDetailBackOverride ? (detailBackLabel ?? 'Voltar ao financeiro') : undefined}
        onBack={
          onDetailBackOverride ??
          (() => {
            syncPendingMarker()
            onSelectItem(null, null)
            setReloadToken((prev) => prev + 1)
          })
        }
        onOpenAcquisition={onOpenAcquisition}
        onReserveItem={onReserveItem}
        onOpenReservations={onOpenReservations}
        onSellItem={onSellItem}
        onOpenSales={onOpenSales}
        onOpenSale={onOpenSale}
        onExchangeItem={onExchangeItem}
        onOpenExchange={onOpenExchange}
        onOpenExchanges={onOpenExchanges}
        disposalController={disposalController}
        disposalSnapshot={disposalSnapshot}
        onItemUpdated={() => setReloadToken((prev) => prev + 1)}
        onSessionExpired={onSessionExpired}
        onPendingMarkerChanged={syncPendingMarker}
      />
      </div>
    )
  }

  const activeFiltersCount = countInventoryFilters(query)
  const appliedCategory = queryCategory(query)
  const isFiltered = activeFiltersCount > 0
  const originOptions = originState.scope === activeScope ? originState.options : []
  const scopedListState: ListState = !service
    ? { status: 'error', message: 'Serviço de estoque não está disponível neste ambiente.' }
    : listState.status === 'loaded' && listState.scope !== activeScope
      ? { status: 'loading' }
      : listState.status === 'error' && listState.scope !== undefined && listState.scope !== activeScope
        ? { status: 'loading' }
        : listState
  const pageData = scopedListState.status === 'loaded' ? scopedListState.page : null

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
      {disposalController && disposalSnapshot ? (
        <PendingDisposalPanel
          snapshot={disposalSnapshot}
          controller={disposalController}
          viewedItemId={null}
          onOpenItem={(itemId) => onSelectItem(itemId, null)}
        />
      ) : null}
      <section className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--hm-text)]">Estoque</h1>
            <p className="mt-1 text-sm leading-relaxed text-[var(--hm-text-secondary)]">
              Consulte unidades físicas reais por modelo, marca, categoria ou SKU, acompanhe estoque
              físico e disponível separadamente e audite alterações de preço anunciado.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {exportInventory ? (
              <button
                type="button"
                onClick={() => void handleExportCsv()}
                disabled={exportState.status === 'loading' || scopedListState.status === 'loading'}
                aria-busy={exportState.status === 'loading'}
                className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
              >
                <span>{exportState.status === 'loading' ? 'Exportando...' : 'Exportar CSV'}</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={triggerReload}
              disabled={scopedListState.status === 'loading'}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
            >
              <RefreshIcon className="h-4 w-4 shrink-0" />
              <span>Atualizar</span>
            </button>
          </div>
        </div>
        {exportState.status === 'blocked' || exportState.status === 'error' ? (
          <p
            role="alert"
            data-testid="inventory-export-message"
            className="hm-badge-attention rounded-lg px-3 py-2 text-xs sm:text-sm"
          >
            {exportState.message}
          </p>
        ) : null}
        {exportState.status === 'done' ? (
          <p
            role="status"
            data-testid="inventory-export-message"
            className="text-xs text-[var(--hm-text-secondary)] sm:text-sm"
          >
            {exportState.message}
          </p>
        ) : null}

        {/* Totais com escopo explícito (filtrado vs empresa) e sinalização de campos ausentes */}
        {pageData ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="hm-badge-action inline-flex items-center rounded-full px-2.5 py-1 font-semibold">
                {isFiltered
                  ? `Escopo dos totais: conjunto filtrado (${activeFiltersCount} ${activeFiltersCount === 1 ? 'filtro ativo' : 'filtros ativos'})`
                  : 'Escopo dos totais: estoque completo da empresa'}
              </span>
              <span className="text-[var(--hm-text-muted)] tabular-nums">
                Idade calculada em {formatIsoDatePtBr(pageData.businessDate)} ({pageData.timezone})
              </span>
            </div>

            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="hm-surface-subtle rounded-xl p-3.5">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                  Estoque físico ({isFiltered ? 'filtrado' : 'empresa'})
                </dt>
                <dd className="mt-1 text-2xl font-bold text-[var(--hm-text)] tabular-nums">
                  {pageData.filtered.physical}
                </dd>
                <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)] tabular-nums">
                  {isFiltered
                    ? `Total da empresa: ${pageData.company.physical} físicos`
                    : 'Em posse (inclui reservado, manutenção e avaliação)'}
                </p>
              </div>

              <div className="hm-surface-subtle rounded-xl p-3.5">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                  Disponível ({isFiltered ? 'filtrado' : 'empresa'})
                </dt>
                <dd className="mt-1 text-2xl font-bold text-[var(--hm-gain)] tabular-nums">
                  {pageData.filtered.available}
                </dd>
                <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)] tabular-nums">
                  {isFiltered
                    ? `Total da empresa: ${pageData.company.available} disponíveis`
                    : 'Pronto para venda (exclui reservado e manutenção)'}
                </p>
              </div>

              <div className="hm-surface-subtle rounded-xl p-3.5">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                  Registros no escopo
                </dt>
                <dd className="mt-1 text-2xl font-bold text-[var(--hm-text)] tabular-nums">
                  {pageData.filtered.total}
                </dd>
                <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)] tabular-nums">
                  {isFiltered
                    ? `De ${pageData.company.total} ${pageData.company.total === 1 ? 'unidade' : 'unidades'} na empresa`
                    : 'Vendidos, trocados e descartados ficam fora dos totais físico/disponível'}
                </p>
              </div>

              <div className="hm-surface-subtle rounded-xl p-3.5">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                  Campos ausentes ({isFiltered ? 'filtrado' : 'empresa'})
                </dt>
                <dd className="mt-1 flex flex-col gap-0.5 text-xs font-semibold text-[var(--hm-text)] tabular-nums">
                  <span
                    className={
                      pageData.filtered.costMissing > 0
                        ? 'text-[var(--hm-attention)]'
                        : 'text-[var(--hm-text-secondary)]'
                    }
                  >
                    Sem custo atribuído: {pageData.filtered.costMissing}
                  </span>
                  <span
                    className={
                      pageData.filtered.priceMissing > 0
                        ? 'text-[var(--hm-attention)]'
                        : 'text-[var(--hm-text-secondary)]'
                    }
                  >
                    Sem preço anunciado: {pageData.filtered.priceMissing}
                  </span>
                  <span
                    className={
                      pageData.filtered.ageUnavailable > 0
                        ? 'text-[var(--hm-attention)]'
                        : 'text-[var(--hm-text-secondary)]'
                    }
                  >
                    Idade indisponível: {pageData.filtered.ageUnavailable}
                  </span>
                </dd>
              </div>
            </dl>
          </div>
        ) : null}
      </section>

      {pendingMarker ? (
        <section
          role="alert"
          aria-labelledby="titulo-reconciliacao-preco-lista"
          className="hm-badge-attention flex flex-col gap-3 rounded-2xl p-4 sm:p-5"
        >
          <div className="flex items-start gap-2.5 text-sm leading-relaxed">
            <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <h2 id="titulo-reconciliacao-preco-lista" className="font-bold">
                Alteração de preço anterior com resultado incerto
              </h2>
              <p className="mt-1 text-xs sm:text-sm">
                Uma confirmação anterior de alteração de preço perdeu a resposta do servidor nesta
                sessão. Verifique o recibo ou cancele definitivamente a chave no servidor antes de
                novas alterações.
              </p>
              {autoReconciling ? (
                <p role="status" className="mt-1.5 text-xs font-semibold">
                  Verificando automaticamente a alteração pendente no servidor...
                </p>
              ) : null}
              {reconcileError ? (
                <p className="mt-1.5 text-xs font-semibold">{reconcileError}</p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={reconciling || abandoning || autoReconciling}
              onClick={() => void handleVerifyPendingMarker()}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
            >
              <RefreshIcon className="h-4 w-4 shrink-0" />
              <span>
                {reconciling || autoReconciling
                  ? 'Verificando no servidor...'
                  : 'Verificar alteração pendente'}
              </span>
            </button>
            <button
              type="button"
              disabled={reconciling || abandoning || autoReconciling}
              onClick={() => void handleAbandonPendingMarker()}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-attention)] hover:opacity-90 disabled:opacity-60 cursor-pointer"
            >
              <span>
                {abandoning
                  ? 'Cancelando no servidor...'
                  : 'Cancelar tentativa anterior no servidor'}
              </span>
            </button>
          </div>
        </section>
      ) : null}

      {pendingTechnicalMarker ? (
        <section
          role="alert"
          aria-labelledby="titulo-reconciliacao-tecnico-lista"
          className="hm-badge-attention flex flex-col gap-3 rounded-2xl p-4 sm:p-5"
        >
          <div className="flex items-start gap-2.5 text-sm leading-relaxed">
            <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <h2 id="titulo-reconciliacao-tecnico-lista" className="font-bold">
                Registro de inspeção/manutenção anterior com resultado incerto
              </h2>
              <p className="mt-1 text-xs sm:text-sm">
                Uma confirmação anterior de inspeção, avaria ou manutenção perdeu a resposta do
                servidor nesta sessão. Verifique o recibo ou cancele definitivamente a chave no
                servidor antes de novos registros.
              </p>
              {autoReconciling ? (
                <p role="status" className="mt-1.5 text-xs font-semibold">
                  Verificando automaticamente o registro pendente no servidor...
                </p>
              ) : null}
              {reconcileError ? (
                <p className="mt-1.5 text-xs font-semibold">{reconcileError}</p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={reconciling || abandoning || autoReconciling}
              onClick={() => void handleVerifyPendingTechnicalMarker()}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
            >
              <RefreshIcon className="h-4 w-4 shrink-0" />
              <span>
                {reconciling || autoReconciling
                  ? 'Verificando no servidor...'
                  : 'Verificar registro pendente'}
              </span>
            </button>
            <button
              type="button"
              disabled={reconciling || abandoning || autoReconciling}
              onClick={() => void handleAbandonPendingTechnicalMarker()}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-attention-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-attention)] hover:opacity-90 disabled:opacity-60 cursor-pointer"
            >
              <span>
                {abandoning
                  ? 'Cancelando no servidor...'
                  : 'Cancelar tentativa anterior no servidor'}
              </span>
            </button>
          </div>
        </section>
      ) : null}

      {reconcileMessage ? (
        <div
          role="status"
          className="hm-badge-action flex items-start gap-2.5 rounded-xl p-3.5 text-sm"
        >
          <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{reconcileMessage}</span>
        </div>
      ) : null}

      {/* Busca e filtros */}
      <section
        aria-labelledby="titulo-filtros-estoque"
        className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="titulo-filtros-estoque" className="text-base font-bold text-[var(--hm-text)]">
            Busca e filtros
          </h2>
          {isFiltered ? (
            <button
              type="button"
              onClick={handleClearFilters}
              className="inline-flex min-h-11 items-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
            >
              Limpar filtros ({activeFiltersCount})
            </button>
          ) : null}
        </div>

        {appliedCategory !== null ? (
          <div className="hm-surface-subtle flex flex-col gap-2 rounded-xl p-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 text-xs leading-relaxed text-[var(--hm-text-secondary)]">
              <span className="font-semibold">Categoria aplicada:</span>{' '}
              <span className="hm-badge-action inline-flex max-w-full items-center break-all rounded-full px-2.5 py-1 font-semibold">
                {appliedCategory}
              </span>{' '}
              A busca abaixo continua separada e vale dentro desta categoria.
            </p>
            <button
              type="button"
              onClick={handleRemoveCategory}
              className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
            >
              Remover categoria
            </button>
          </div>
        ) : null}

        <form onSubmit={handleApplyFilters} className="flex flex-col gap-4" noValidate>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            <div className="md:col-span-8">
              <label
                htmlFor="estoque-busca"
                className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
              >
                Buscar por modelo, marca, categoria ou SKU
              </label>
              <div className="relative mt-1">
                <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--hm-text-muted)]" />
                <input
                  id="estoque-busca"
                  type="search"
                  value={draft.search}
                  onChange={(e) => setDraft((prev) => ({ ...prev, search: e.target.value }))}
                  placeholder="Ex.: RTX 4070, ASUS, GPU ou SKU-0001"
                  className="min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] py-2 pr-3.5 pl-9 text-sm text-[var(--hm-text)] focus:border-[var(--hm-action)]"
                />
              </div>
            </div>

            <div className="md:col-span-4">
              <label
                htmlFor="estoque-ordenacao"
                className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
              >
                Ordenação
              </label>
              <select
                id="estoque-ordenacao"
                value={draft.sort}
                onChange={(e) => handleSortChange(e.target.value as InventorySort)}
                className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm text-[var(--hm-text)] focus:border-[var(--hm-action)]"
              >
                {INVENTORY_SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label
                htmlFor="estoque-filtro-origem"
                className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
              >
                Origem (aquisição)
              </label>
              <select
                id="estoque-filtro-origem"
                value={draft.origin}
                onChange={(e) => setDraft((prev) => ({ ...prev, origin: e.target.value }))}
                className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm text-[var(--hm-text)] focus:border-[var(--hm-action)]"
              >
                <option value="all">Todas as origens</option>
                <option value="none">Sem aquisição vinculada</option>
                {originOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.title} ({formatIsoDatePtBr(opt.competenceDate)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="estoque-filtro-condicao"
                className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
              >
                Condição
              </label>
              <select
                id="estoque-filtro-condicao"
                value={draft.condition}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    condition: e.target.value as ItemCondition | 'all',
                  }))
                }
                className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm text-[var(--hm-text)] focus:border-[var(--hm-action)]"
              >
                <option value="all">Todas as condições</option>
                {ITEM_CONDITION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="estoque-filtro-situacao"
                className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
              >
                Situação
              </label>
              <select
                id="estoque-filtro-situacao"
                value={draft.status}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    status: e.target.value as InventoryStatusFilter,
                  }))
                }
                className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-sm text-[var(--hm-text)] focus:border-[var(--hm-action)]"
              >
                {INVENTORY_STATUS_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {/* Filtro de idade */}
            <div className="hm-surface-subtle flex flex-col gap-2.5 rounded-xl p-3">
              <div>
                <label
                  htmlFor="estoque-filtro-idade-modo"
                  className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                >
                  Idade em estoque
                </label>
                <select
                  id="estoque-filtro-idade-modo"
                  value={draft.ageMode}
                  onChange={(e) => {
                    const nextMode = e.target.value as InventoryAgeMode
                    setDraft((prev) => ({
                      ...prev,
                      ageMode: nextMode,
                      ageMinInput: nextMode === 'range' ? prev.ageMinInput : '',
                      ageMaxInput: nextMode === 'range' ? prev.ageMaxInput : '',
                    }))
                  }}
                  className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] focus:border-[var(--hm-action)]"
                >
                  <option value="any">Qualquer idade</option>
                  <option value="range">Faixa em dias</option>
                  <option value="unavailable">Somente idade indisponível</option>
                </select>
              </div>

              {draft.ageMode === 'range' ? (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="estoque-idade-min"
                      className="block text-xs font-medium text-[var(--hm-text-secondary)]"
                    >
                      Mínimo (dias)
                    </label>
                    <input
                      id="estoque-idade-min"
                      type="text"
                      inputMode="numeric"
                      value={draft.ageMinInput}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, ageMinInput: e.target.value }))
                      }
                      placeholder="Ex.: 0"
                      className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] tabular-nums"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="estoque-idade-max"
                      className="block text-xs font-medium text-[var(--hm-text-secondary)]"
                    >
                      Máximo (dias)
                    </label>
                    <input
                      id="estoque-idade-max"
                      type="text"
                      inputMode="numeric"
                      value={draft.ageMaxInput}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, ageMaxInput: e.target.value }))
                      }
                      placeholder="Ex.: 30"
                      className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] tabular-nums"
                    />
                  </div>
                </div>
              ) : null}
            </div>

            {/* Filtro de faixa de preço anunciado */}
            <div className="hm-surface-subtle flex flex-col gap-2.5 rounded-xl p-3">
              <div>
                <label
                  htmlFor="estoque-filtro-preco-modo"
                  className="block text-xs font-semibold text-[var(--hm-text-secondary)]"
                >
                  Preço anunciado
                </label>
                <select
                  id="estoque-filtro-preco-modo"
                  value={draft.priceMode}
                  onChange={(e) => {
                    const nextMode = e.target.value as InventoryPriceMode
                    setDraft((prev) => ({
                      ...prev,
                      priceMode: nextMode,
                      priceMinInput: nextMode === 'range' ? prev.priceMinInput : '',
                      priceMaxInput: nextMode === 'range' ? prev.priceMaxInput : '',
                    }))
                  }}
                  className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] focus:border-[var(--hm-action)]"
                >
                  <option value="any">Qualquer preço</option>
                  <option value="range">Faixa de preço (R$)</option>
                  <option value="missing">Somente sem preço anunciado</option>
                  <option value="zero">Somente zero declarado (R$ 0,00)</option>
                </select>
              </div>

              {draft.priceMode === 'range' ? (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="estoque-preco-min"
                      className="block text-xs font-medium text-[var(--hm-text-secondary)]"
                    >
                      Mínimo (R$)
                    </label>
                    <input
                      id="estoque-preco-min"
                      type="text"
                      inputMode="decimal"
                      value={draft.priceMinInput}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, priceMinInput: e.target.value }))
                      }
                      placeholder="Ex.: 0,00"
                      className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] tabular-nums"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="estoque-preco-max"
                      className="block text-xs font-medium text-[var(--hm-text-secondary)]"
                    >
                      Máximo (R$)
                    </label>
                    <input
                      id="estoque-preco-max"
                      type="text"
                      inputMode="decimal"
                      value={draft.priceMaxInput}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, priceMaxInput: e.target.value }))
                      }
                      placeholder="Ex.: 2.500,00"
                      className="mt-1 min-h-11 w-full rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] tabular-nums"
                    />
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          {filterError ? (
            <div
              role="alert"
              className="hm-badge-attention flex items-start gap-2 rounded-xl p-3 text-xs sm:text-sm"
            >
              <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{filterError}</span>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="submit"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
            >
              <SearchIcon className="h-4 w-4 shrink-0" />
              <span>Aplicar busca e filtros</span>
            </button>
            <button
              type="button"
              onClick={handleClearFilters}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
            >
              Limpar filtros
            </button>
          </div>
        </form>
      </section>

      {/* Estados da listagem */}
      {scopedListState.status === 'loading' ? (
        <section
          role="status"
          aria-live="polite"
          className="hm-surface flex flex-col gap-2 rounded-2xl p-6"
        >
          <p className="text-base font-semibold text-[var(--hm-text)]">Carregando estoque...</p>
          <p className="text-sm text-[var(--hm-text-secondary)]">
            Consultando unidades autorizadas e totais da empresa.
          </p>
        </section>
      ) : null}

      {scopedListState.status === 'error' ? (
        <section role="alert" className="hm-surface flex flex-col gap-4 rounded-2xl p-6">
          <div className="flex items-start gap-2.5">
            <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]" />
            <div>
              <h2 className="text-base font-bold text-[var(--hm-text)]">
                Erro ao consultar o estoque
              </h2>
              <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">{scopedListState.message}</p>
            </div>
          </div>
          <div>
            <button
              type="button"
              onClick={triggerReload}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
        </section>
      ) : null}

      {pageData && pageData.items.length === 0 ? (
        <section
          aria-labelledby="titulo-estoque-vazio"
          className="hm-surface flex flex-col items-start gap-3 rounded-2xl p-6"
        >
          <h2 id="titulo-estoque-vazio" className="text-lg font-bold text-[var(--hm-text)]">
            {pageData.company.total === 0
              ? 'Nenhuma unidade cadastrada no estoque'
              : 'Nenhuma unidade encontrada com os filtros atuais'}
          </h2>
          <p className="max-w-xl text-sm leading-relaxed text-[var(--hm-text-secondary)]">
            {pageData.company.total === 0
              ? 'Cadastre uma aquisição para gerar unidades físicas individuais com SKU único, origem e acompanhamento de preço.'
              : `A empresa possui ${pageData.company.total} ${pageData.company.total === 1 ? 'unidade' : 'unidades'} no total, mas nenhuma corresponde à combinação de busca e filtros selecionada.`}
          </p>
          {isFiltered ? (
            <button
              type="button"
              onClick={handleClearFilters}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
            >
              Limpar filtros
            </button>
          ) : null}
        </section>
      ) : null}

      {pageData && pageData.items.length > 0 ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs font-medium text-[var(--hm-text-secondary)] tabular-nums">
            <span>
              Exibindo{' '}
              <strong className="text-[var(--hm-text)]">
                {pageData.offset + 1}–{pageData.offset + pageData.items.length}
              </strong>{' '}
              de <strong className="text-[var(--hm-text)]">{pageData.filtered.total}</strong>{' '}
              {pageData.filtered.total === 1 ? 'unidade' : 'unidades'}
              {isFiltered ? ` (de ${pageData.company.total} na empresa)` : ''}
            </span>
            <span>
              Página <strong className="text-[var(--hm-text)]">{pageData.page + 1}</strong> de{' '}
              <strong className="text-[var(--hm-text)]">{Math.max(1, pageData.pageCount)}</strong>
            </span>
          </div>

          {/* Tabela desktop/notebook (>= md) */}
          <div className="hm-surface hidden overflow-x-auto rounded-2xl md:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] text-xs font-semibold text-[var(--hm-text-secondary)]">
                  <th scope="col" className="px-4 py-3">
                    SKU / Unidade
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Situação e condição
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Origem
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Entrada / Idade
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Custo atribuído
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Preço anunciado
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Ação
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--hm-border)]">
                {pageData.items.map((row) => {
                  const { item } = row
                  const costDesc = describeCost(row.costState, item.allocated_cost_cents)
                  const totalCostDesc =
                    row.directCostCents !== undefined && row.directCostCents !== null
                      ? describeTotalUnitCost(
                          row.costState,
                          item.allocated_cost_cents,
                          row.directCostCents,
                          row.totalCostCents ?? null,
                        )
                      : null
                  const priceDesc = describeListedPrice(item.listed_price_cents)
                  const ageDesc = describeAge(row.ageDays, row.ageState)

                  return (
                    <tr key={item.id} className="hover:bg-[var(--hm-surface-subtle)]/50">
                      <td className="px-4 py-3.5 align-top">
                        <span className="hm-badge-action inline-flex items-center rounded-full px-2 py-0.5 font-mono text-xs font-semibold">
                          {item.sku}
                        </span>
                        <p className="mt-1 font-bold text-[var(--hm-text)]">{item.title}</p>
                        <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                          {item.category}
                          {item.brand ? ` · ${item.brand}` : ''}
                          {item.model ? ` · ${item.model}` : ''}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <InventoryStatusBadge status={item.operational_status} />
                        <p className="mt-1 text-xs text-[var(--hm-text-secondary)]">
                          {ITEM_CONDITION_LABELS[item.condition]}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        {row.origin ? (
                          <>
                            <p className="font-medium text-[var(--hm-text)]">{row.origin.title}</p>
                            <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)] tabular-nums">
                              {formatIsoDatePtBr(row.origin.competenceDate)}
                            </p>
                          </>
                        ) : (
                          <span className="text-xs text-[var(--hm-text-muted)]">
                            Sem aquisição vinculada
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 align-top tabular-nums">
                        <p
                          className={[
                            'font-semibold',
                            ageDesc.available
                              ? 'text-[var(--hm-text)]'
                              : 'text-[var(--hm-attention)]',
                          ].join(' ')}
                        >
                          {ageDesc.value}
                        </p>
                        <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                          {ageDesc.available ? formatIsoDatePtBr(item.entry_date) : ageDesc.note}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 text-right align-top tabular-nums">
                        <p
                          className={[
                            'font-semibold',
                            (totalCostDesc ? totalCostDesc.tone : costDesc.tone) === 'attention'
                              ? 'text-[var(--hm-attention)]'
                              : 'text-[var(--hm-text)]',
                          ].join(' ')}
                        >
                          {totalCostDesc ? totalCostDesc.value : costDesc.value}
                        </p>
                        <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                          {totalCostDesc ? totalCostDesc.note : costDesc.note}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 text-right align-top tabular-nums">
                        <p
                          className={[
                            'font-semibold',
                            priceDesc.tone === 'attention'
                              ? 'text-[var(--hm-attention)]'
                              : 'text-[var(--hm-text)]',
                          ].join(' ')}
                        >
                          {priceDesc.value}
                        </p>
                        <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                          {priceDesc.note}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 text-right align-top">
                        <button
                          type="button"
                          onClick={() => onSelectItem(item.id, null)}
                          aria-label={`Ver detalhe de ${item.title} (${item.sku})`}
                          className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          Ver detalhe
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Cartões mobile (< md) sem rolagem horizontal */}
          <ul className="flex flex-col gap-3 md:hidden" aria-label="Lista de unidades em estoque">
            {pageData.items.map((row) => {
              const { item } = row
              const costDesc = describeCost(row.costState, item.allocated_cost_cents)
              const totalCostDesc =
                row.directCostCents !== undefined && row.directCostCents !== null
                  ? describeTotalUnitCost(
                      row.costState,
                      item.allocated_cost_cents,
                      row.directCostCents,
                      row.totalCostCents ?? null,
                    )
                  : null
              const priceDesc = describeListedPrice(item.listed_price_cents)
              const ageDesc = describeAge(row.ageDays, row.ageState)

              return (
                <li
                  key={item.id}
                  className="hm-surface flex flex-col gap-3 rounded-2xl p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="hm-badge-action inline-flex items-center rounded-full px-2.5 py-0.5 font-mono text-xs font-semibold">
                      {item.sku}
                    </span>
                    <InventoryStatusBadge status={item.operational_status} />
                  </div>

                  <div className="min-w-0">
                    <h3 className="break-words text-base font-bold text-[var(--hm-text)]">
                      {item.title}
                    </h3>
                    <p className="mt-0.5 break-words text-xs text-[var(--hm-text-secondary)]">
                      {item.category}
                      {item.brand ? ` · ${item.brand}` : ''}
                      {item.model ? ` · ${item.model}` : ''} ·{' '}
                      {ITEM_CONDITION_LABELS[item.condition]}
                    </p>
                  </div>

                  <dl className="grid grid-cols-2 gap-2.5 text-xs tabular-nums">
                    <div className="hm-surface-subtle rounded-lg p-2.5">
                      <dt className="text-[var(--hm-text-muted)]">Preço anunciado</dt>
                      <dd
                        className={[
                          'mt-0.5 font-bold',
                          priceDesc.tone === 'attention'
                            ? 'text-[var(--hm-attention)]'
                            : 'text-[var(--hm-text)]',
                        ].join(' ')}
                      >
                        {priceDesc.value}
                      </dd>
                      <p className="text-[11px] text-[var(--hm-text-secondary)]">{priceDesc.note}</p>
                    </div>
                    <div className="hm-surface-subtle rounded-lg p-2.5">
                      <dt className="text-[var(--hm-text-muted)]">
                        {totalCostDesc ? 'Custo total' : 'Custo atribuído'}
                      </dt>
                      <dd
                        className={[
                          'mt-0.5 font-bold',
                          (totalCostDesc ? totalCostDesc.tone : costDesc.tone) === 'attention'
                            ? 'text-[var(--hm-attention)]'
                            : 'text-[var(--hm-text)]',
                        ].join(' ')}
                      >
                        {totalCostDesc ? totalCostDesc.value : costDesc.value}
                      </dd>
                      <p className="text-[11px] text-[var(--hm-text-secondary)]">
                        {totalCostDesc ? totalCostDesc.note : costDesc.note}
                      </p>
                    </div>
                    <div className="hm-surface-subtle rounded-lg p-2.5">
                      <dt className="text-[var(--hm-text-muted)]">Idade em estoque</dt>
                      <dd
                        className={[
                          'mt-0.5 font-bold',
                          ageDesc.available
                            ? 'text-[var(--hm-text)]'
                            : 'text-[var(--hm-attention)]',
                        ].join(' ')}
                      >
                        {ageDesc.value}
                      </dd>
                      <p className="text-[11px] text-[var(--hm-text-secondary)]">
                        {ageDesc.available ? formatIsoDatePtBr(item.entry_date) : ageDesc.note}
                      </p>
                    </div>
                    <div className="hm-surface-subtle rounded-lg p-2.5">
                      <dt className="text-[var(--hm-text-muted)]">Origem</dt>
                      <dd className="mt-0.5 break-words font-semibold text-[var(--hm-text)]">
                        {row.origin ? row.origin.title : 'Sem aquisição'}
                      </dd>
                    </div>
                  </dl>

                  <button
                    type="button"
                    onClick={() => onSelectItem(item.id, null)}
                    aria-label={`Ver detalhe de ${item.title} (${item.sku})`}
                    className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-4 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                  >
                    Ver detalhe
                  </button>
                </li>
              )
            })}
          </ul>

          {/* Paginação */}
          {pageData.pageCount > 1 ? (
            <nav
              aria-label="Paginação do estoque"
              className="flex flex-wrap items-center justify-between gap-2 pt-1"
            >
              <button
                type="button"
                disabled={pageData.page <= 0}
                onClick={() => handlePageChange(pageData.page - 1)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-4 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                <ChevronLeftIcon className="h-4 w-4 shrink-0" />
                <span>Anterior</span>
              </button>

              <span className="text-xs font-semibold text-[var(--hm-text-secondary)] tabular-nums">
                Página {pageData.page + 1} de {pageData.pageCount}
              </span>

              <button
                type="button"
                disabled={pageData.page + 1 >= pageData.pageCount}
                onClick={() => handlePageChange(pageData.page + 1)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface)] px-4 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                <span>Próxima</span>
                <ChevronRightIcon className="h-4 w-4 shrink-0" />
              </button>
            </nav>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
