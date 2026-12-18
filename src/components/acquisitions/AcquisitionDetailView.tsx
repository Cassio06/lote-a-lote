import { useToast } from '../ui/Toast'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { DataTable } from '../ui/DataTable'
import { PageHeader } from '../layout/PageHeader'
import { AcquisitionProvenanceEditor } from './AcquisitionProvenance'
import type { SupplierUI } from './useSupplierOperations'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  clearAllPendingCommandMarkers,
  clearPendingCommandMarker,
  savePendingCommandMarker,
} from '../../acquisitions/pendingCommandStorage'
import {
  isUncertainOutcomeCode,
  type AcquisitionDetail,
  type AcquisitionsService,
  type CompleteAllocationEntryInput,
  type CompleteAllocationInput,
} from '../../acquisitions/types'
import {
  ACQUISITION_TYPE_LABELS,
  ALLOCATION_METHOD_LABELS,
  EVENT_TYPE_LABELS,
  ITEM_CONDITION_LABELS,
  OPERATIONAL_STATUS_LABELS,
  allocateCostProportional,
  canCompleteInitialAllocation,
  formatBrlCents,
  formatCentsForInput,
  formatIsoDatePtBr,
  formatTimestampPtBr,
  generateIdempotencyKey,
  getTodayIsoDate,
  parseBrlInputToCents,
  parsePositiveWeightInput,
  summarizeManualAllocation,
} from '../../domain/acquisitions'
import {
  OBLIGATION_ORIGIN_LABELS,
  OBLIGATION_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHOD_OPTIONS,
  computeDistributableBaseCents,
  describeAcquisitionFreight,
  type PaymentMethod,
} from '../../domain/finance'
import {
  clearAllPendingFinanceCommandMarkers,
  clearPendingFinanceCommandMarker,
  loadPendingFinanceCommandMarker,
  savePendingFinanceCommandMarker,
} from '../../finance/pendingFinanceCommandStorage'
import {
  isUncertainFinanceOutcome,
  type AcquisitionCoverageSummary,
  type CreateObligationInput,
  type FinanceService,
  type FinancialObligationSummary,
} from '../../finance/types'
import {
  parseMoneyCents,
  type CostAllocationMethod,
  type MoneyCents,
} from '../../domain/contracts'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircleIcon,
  ClockIcon,
  RefreshIcon,
} from '../Icons'
import { AllocationStatusBadge } from './AllocationStatusBadge'
import { LotProfitBlock } from '../lot-profit/LotProfitBlock'
import { DocumentsBlock } from '../documents/Documents'
import { LOT_RECOVERY_LOADING, LOT_RECOVERY_MISSING, LOT_RECOVERY_UNAVAILABLE } from '../lot-profit/lotProfitModel'
import type { LotRecoveryState } from '../lot-profit/useLotRecovery'

interface AcquisitionDetailViewProps {
  readonly supplierUI?: SupplierUI
  readonly userId: string
  readonly companyId: string
  readonly acquisitionId: string
  readonly service: AcquisitionsService
  readonly financeService?: FinanceService | null
  readonly initialBanner?: string | null
  readonly backLabel?: string
  readonly onBack: () => void
  readonly onOpenObligation?: (obligationId: string) => void
  readonly onSessionExpired: () => void
  readonly onAllocationCompleted?: () => void
  readonly onPendingMarkerChanged?: () => void
  /** Recuperação do lote (D-28), lida uma vez pela seção; `null` ou ausente desliga o bloco. */
  readonly recovery?: LotRecoveryState | null
}

type DetailState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'loaded'; readonly detail: AcquisitionDetail }

interface LockedUncertainAllocation {
  readonly payload: CompleteAllocationInput
  readonly errorMessage: string
}

interface ObligationReviewSnapshot {
  readonly payload: CreateObligationInput
}

interface LockedUncertainObligation {
  readonly idempotencyKey: string
  /** Presente somente enquanto a tentativa original ainda está em memória (nunca persistido). */
  readonly payload: CreateObligationInput | null
  readonly errorMessage: string
}

export function AcquisitionDetailView({
  userId,
  companyId,
  acquisitionId,
  service,
  supplierUI,
  financeService = null,
  initialBanner = null,
  backLabel = 'Voltar às aquisições',
  onBack,
  onOpenObligation,
  onSessionExpired,
  onAllocationCompleted,
  onPendingMarkerChanged,
  recovery = null,
}: AcquisitionDetailViewProps) {
  const { show } = useToast()
  const [confirmation, setConfirmation] = useState<'allocation' | 'obligation' | null>(null)
  const [state, setState] = useState<DetailState>({ status: 'loading' })
  const [reloadToken, setReloadToken] = useState(0)
  const [banner, setBanner] = useState<string | null>(initialBanner)
  // Chegada após salvar: o foco vem para o aviso do que aconteceu.
  const bannerRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (initialBanner) bannerRef.current?.focus() }, [initialBanner])

  // Estado do painel de conclusão da primeira alocação pendente
  const [editorOpen, setEditorOpen] = useState(false)
  const [allocMode, setAllocMode] = useState<CostAllocationMethod>('proportional')
  const [manualInputs, setManualInputs] = useState<Record<string, string>>({})
  const [weightInputs, setWeightInputs] = useState<Record<string, string>>({})
  const [allocError, setAllocError] = useState<string | null>(null)
  const [allocNotice, setAllocNotice] = useState<string | null>(null)
  const [allocSubmitting, setAllocSubmitting] = useState(false)
  const [allocChecking, setAllocChecking] = useState(false)
  const [allocAbandoning, setAllocAbandoning] = useState(false)
  const [lockedAllocation, setLockedAllocation] = useState<LockedUncertainAllocation | null>(null)
  const [allocIdempotencyKey, setAllocIdempotencyKey] = useState<string>(() =>
    generateIdempotencyKey('est01-alloc'),
  )

  // Obrigações financeiras vinculadas a esta aquisição (FIN-01)
  const [acqObligations, setAcqObligations] = useState<readonly FinancialObligationSummary[]>([])
  const [acqObligationsFilteredTotal, setAcqObligationsFilteredTotal] = useState(0)
  const [acqCoverage, setAcqCoverage] = useState<AcquisitionCoverageSummary | null>(null)
  const [financeBusinessDate, setFinanceBusinessDate] = useState<string>(() => getTodayIsoDate())
  const [acqObligationsLoading, setAcqObligationsLoading] = useState(false)
  const [acqObligationsError, setAcqObligationsError] = useState<string | null>(null)
  const [openObForm, setOpenObForm] = useState(() => {
    if (!financeService) return false
    return (
      loadPendingFinanceCommandMarker(userId, companyId, {
        commandType: 'create_financial_obligation',
        acquisitionId,
      }) !== null
    )
  })
  const [openObOrigin, setOpenObOrigin] = useState<'acquisition_supplier' | 'acquisition_freight'>(
    'acquisition_supplier',
  )
  const [openObAmountInput, setOpenObAmountInput] = useState('')
  const [openObDueDate, setOpenObDueDate] = useState('')
  const [openObCounterparty, setOpenObCounterparty] = useState('')
  const [openObPayNow, setOpenObPayNow] = useState(false)
  const [openObPayDate, setOpenObPayDate] = useState(() => getTodayIsoDate())
  const [openObPayMethod, setOpenObPayMethod] = useState<PaymentMethod | ''>('pix')
  const [openObReview, setOpenObReview] = useState<ObligationReviewSnapshot | null>(null)
  const [lockedOpenOb, setLockedOpenOb] = useState<LockedUncertainObligation | null>(() => {
    if (!financeService) return null
    const pendingMarker = loadPendingFinanceCommandMarker(userId, companyId, {
      commandType: 'create_financial_obligation',
      acquisitionId,
    })
    if (!pendingMarker) return null
    return {
      idempotencyKey: pendingMarker.idempotencyKey,
      payload: null,
      errorMessage:
        'Existe uma tentativa anterior de abertura de obrigação para esta compra com resultado ainda não confirmado. Verifique no servidor ou cancele definitivamente a tentativa anterior antes de iniciar outra.',
    }
  })
  const [openObSubmitting, setOpenObSubmitting] = useState(false)
  const [openObChecking, setOpenObChecking] = useState(false)
  const [openObAbandoning, setOpenObAbandoning] = useState(false)
  const [openObError, setOpenObError] = useState<string | null>(null)
  const [openObNotice, setOpenObNotice] = useState<string | null>(null)
  const openObReviewHeadingRef = useRef<HTMLParagraphElement | null>(null)
  const openObAmountInputRef = useRef<HTMLInputElement | null>(null)

  const isOpenObBusy = openObSubmitting || openObChecking || openObAbandoning
  const supplierRevision = supplierUI?.operations.revision

  const isAllocEditingLocked =
    lockedAllocation !== null || allocSubmitting || allocChecking || allocAbandoning

  const triggerReload = useCallback(() => {
    setState({ status: 'loading' })
    setReloadToken((prev) => prev + 1)
  }, [])

  useEffect(() => {
    let active = true

    async function fetchDetail() {
      const result = await service.getAcquisitionDetail(companyId, acquisitionId)
      if (!active) {
        return
      }
      if (!result.ok) {
        if (result.code === 'session_expired') {
          clearAllPendingCommandMarkers()
          onSessionExpired()
          return
        }
        setState({ status: 'error', message: result.message })
        return
      }

      setState({ status: 'loaded', detail: result.data })
      setWeightInputs((prev) => {
        const next = { ...prev }
        for (const item of result.data.items) {
          if (next[item.id] === undefined) {
            next[item.id] = '1'
          }
        }
        return next
      })
      setManualInputs((prev) => {
        const next = { ...prev }
        for (const item of result.data.items) {
          if (next[item.id] === undefined) {
            next[item.id] = ''
          }
        }
        return next
      })
    }

    void fetchDetail()
    return () => {
      active = false
    }
  }, [acquisitionId, companyId, onSessionExpired, reloadToken, service, supplierRevision])

  const detail = state.status === 'loaded' ? state.detail : null
  const contractedCents = detail?.acquisition.contracted_amount_cents ?? null
  const distributableBaseCents = useMemo(() => {
    if (!detail) return null
    try {
      return computeDistributableBaseCents(
        detail.acquisition.contracted_amount_cents,
        detail.acquisition.direct_freight_cents,
        detail.acquisition.freight_mode,
      )
    } catch {
      return detail.acquisition.contracted_amount_cents
    }
  }, [detail])
  const freightInfo = detail
    ? describeAcquisitionFreight(detail.acquisition.direct_freight_cents, detail.acquisition.freight_mode)
    : null
  const canAllocate = detail
    ? canCompleteInitialAllocation(detail.acquisition, detail.items)
    : false

  useEffect(() => {
    if (!financeService || !detail) {
      return
    }
    let active = true
    async function loadAcqObligations() {
      setAcqObligationsLoading(true)
      setAcqObligationsError(null)
      const res = await financeService!.queryOverview(companyId, {
        acquisitionId: detail!.acquisition.id,
      })
      if (!active) return
      setAcqObligationsLoading(false)
      if (!res.ok) {
        if (res.code === 'session_expired') {
          clearAllPendingFinanceCommandMarkers()
          onSessionExpired()
          return
        }
        setAcqObligationsError(res.message)
        return
      }
      setAcqObligations(res.data.obligations)
      setAcqObligationsFilteredTotal(res.data.obligationsFilteredTotal)
      setAcqCoverage(res.data.acquisitionCoverage ?? null)
      if (res.data.businessDate) {
        setFinanceBusinessDate(res.data.businessDate)
      }
    }
    void loadAcqObligations()
    return () => {
      active = false
    }
  }, [companyId, detail, financeService, onSessionExpired, reloadToken])

  // Usa cobertura total calculada pelo servidor (independente de paginação);
  // recorre ao fallback local apenas se o stub/serviço de teste não devolver `acquisitionCoverage`.
  const remainingUncoveredAcqCents = useMemo<MoneyCents | null>(() => {
    if (acqCoverage) {
      return acqCoverage.uncoveredTotalCents
    }
    if (distributableBaseCents === null) return null
    const localSum = acqObligations
      .filter((ob) => ob.status !== 'cancelled')
      .reduce((acc, ob) => acc + BigInt(ob.originalAmountCents), 0n)
    const remaining = BigInt(distributableBaseCents) - localSum
    return parseMoneyCents(Number(remaining > 0n ? remaining : 0n))
  }, [acqCoverage, acqObligations, distributableBaseCents])

  const hasActiveFreightObligation = useMemo(() => {
    if (acqCoverage) {
      return acqCoverage.hasActiveFreightObligation
    }
    return acqObligations.some(
      (ob) => ob.obligationOrigin === 'acquisition_freight' && ob.status !== 'cancelled',
    )
  }, [acqCoverage, acqObligations])

  function handlePrepareOpenAcqObligationReview() {
    if (!financeService || !detail || lockedOpenOb) return
    setOpenObError(null)
    setOpenObNotice(null)

    const parsedAmount = parseBrlInputToCents(openObAmountInput)
    if (!parsedAmount.ok || parsedAmount.value === null || parsedAmount.value <= 0) {
      setOpenObError('Informe um valor positivo em reais para a obrigação.')
      return
    }
    if (remainingUncoveredAcqCents !== null && parsedAmount.value > remainingUncoveredAcqCents) {
      setOpenObError(
        `O valor informado (${formatBrlCents(parsedAmount.value)}) excede o saldo descoberto da compra (${formatBrlCents(remainingUncoveredAcqCents)}).`,
      )
      return
    }
    if (openObOrigin === 'acquisition_freight') {
      if (hasActiveFreightObligation) {
        setOpenObError('O frete direto desta aquisição já possui uma obrigação ativa vinculada.')
        return
      }
      const maxFreight = detail.acquisition.direct_freight_cents ?? 0
      if (detail.acquisition.freight_mode !== 'additional' || maxFreight <= 0) {
        setOpenObError('Esta aquisição não possui frete adicional positivo declarado.')
        return
      }
      if (parsedAmount.value > maxFreight) {
        setOpenObError(
          `A obrigação de frete (${formatBrlCents(parsedAmount.value)}) não pode exceder o frete adicional declarado (${formatBrlCents(parseMoneyCents(maxFreight))}).`,
        )
        return
      }
    }
    if (openObPayNow) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(openObPayDate)) {
        setOpenObError('Informe a data efetiva do pagamento.')
        return
      }
      if (openObPayDate > financeBusinessDate) {
        setOpenObError(
          `A data efetiva do pagamento não pode ser futura em relação à data de negócio (${formatIsoDatePtBr(financeBusinessDate)}).`,
        )
        return
      }
    }

    const payload: CreateObligationInput = {
      companyId,
      idempotencyKey: generateIdempotencyKey('fin01-acq-ob'),
      obligationOrigin: openObOrigin,
      description:
        openObOrigin === 'acquisition_freight'
          ? `Frete de compra · ${detail.acquisition.title}`
          : `Compra · ${detail.acquisition.title}`,
      competenceDate: detail.acquisition.competence_date,
      originalAmountCents: parsedAmount.value,
      dueDate: openObPayNow ? null : openObDueDate.trim() || null,
      originAcquisitionId: detail.acquisition.id,
      counterpartyName: openObCounterparty.trim() || null,
      initialPaymentCents: openObPayNow ? parsedAmount.value : null,
      initialPaymentDate: openObPayNow ? openObPayDate : null,
      paymentMethod: openObPayNow && openObPayMethod ? openObPayMethod : null,
    }

    setOpenObReview({ payload })
    window.setTimeout(() => {
      openObReviewHeadingRef.current?.focus()
    }, 0)
  }

  async function submitOpenAcqObligation(payload: CreateObligationInput) {
    if (!financeService) return
    setOpenObError(null)
    setOpenObNotice(null)

    // Nunca sobrescreve um marcador pendente já existente em outra operação da mesma empresa.
    const existingOtherMarker = loadPendingFinanceCommandMarker(userId, companyId)
    if (
      existingOtherMarker &&
      !(
        existingOtherMarker.commandType === 'create_financial_obligation' &&
        existingOtherMarker.idempotencyKey === payload.idempotencyKey
      )
    ) {
      setOpenObError(
        'Já existe outra confirmação financeira que ainda precisa ser verificada nesta empresa. Resolva a tentativa pendente no Financeiro antes de confirmar uma nova obrigação.',
      )
      return
    }

    const saved = savePendingFinanceCommandMarker(userId, companyId, {
      commandType: 'create_financial_obligation',
      idempotencyKey: payload.idempotencyKey,
      acquisitionId: payload.originAcquisitionId ?? acquisitionId,
      startedAt: new Date().toISOString(),
    })
    if (!saved) {
      setOpenObError(
        'Não foi possível salvar o marcador de segurança na sessão do navegador para recuperação após recarga. Nada foi enviado ao servidor. Libere o armazenamento de sessão e tente novamente.',
      )
      return
    }
    onPendingMarkerChanged?.()
    setOpenObSubmitting(true)

    const res = await financeService.createObligation(payload)
    setOpenObSubmitting(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingFinanceCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      if (isUncertainFinanceOutcome(res.code)) {
        setLockedOpenOb({
          idempotencyKey: payload.idempotencyKey,
          payload,
          errorMessage: res.message,
        })
        setOpenObError(res.message)
        return
      }
      clearPendingFinanceCommandMarker(userId, companyId, {
        commandType: 'create_financial_obligation',
        idempotencyKey: payload.idempotencyKey,
      })
      onPendingMarkerChanged?.()
      setLockedOpenOb(null)
      setOpenObError(res.message)
      return
    }

    clearPendingFinanceCommandMarker(userId, companyId, {
      commandType: 'create_financial_obligation',
      idempotencyKey: payload.idempotencyKey,
    })
    onPendingMarkerChanged?.()
    setLockedOpenOb(null)
    setOpenObReview(null)
    setOpenObForm(false)
    show('Obrigação financeira salva.', 'success')
    setBanner(
      res.data.replayed
        ? `Obrigação de ${formatBrlCents(res.data.originalAmountCents)} já estava confirmada para esta chave (sem duplicação).`
        : res.data.cashEntryId
          ? `Obrigação e saída de caixa de ${formatBrlCents(res.data.originalAmountCents)} registrados na aquisição (sem alterar custos alocados).`
          : `Obrigação em aberto de ${formatBrlCents(res.data.originalAmountCents)} registrada para esta aquisição.`,
    )
    setReloadToken((prev) => prev + 1)
  }

  async function handleConfirmOpenAcqObligation() {
    if (lockedOpenOb) {
      if (lockedOpenOb.payload) {
        await submitOpenAcqObligation(lockedOpenOb.payload)
      }
      return
    }
    if (!openObReview) {
      return
    }
    await submitOpenAcqObligation(openObReview.payload)
  }

  async function handleCheckOpenAcqObligationOnServer() {
    if (!financeService || !lockedOpenOb) return
    setOpenObChecking(true)
    setOpenObError(null)
    setOpenObNotice(null)

    const res = await financeService.checkCommandResult(
      companyId,
      'create_financial_obligation',
      lockedOpenOb.idempotencyKey,
    )
    setOpenObChecking(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingFinanceCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      setOpenObError(res.message)
      return
    }

    if (res.data.status === 'completed' && res.data.commandType === 'create_financial_obligation') {
      clearPendingFinanceCommandMarker(userId, companyId, {
        commandType: 'create_financial_obligation',
        idempotencyKey: lockedOpenOb.idempotencyKey,
      })
      onPendingMarkerChanged?.()
      setLockedOpenOb(null)
      setOpenObReview(null)
      setOpenObForm(false)
      show('Obrigação financeira salva.', 'success')
      setBanner(
        `Obrigação anterior de ${formatBrlCents(res.data.result.originalAmountCents)} recuperada com segurança (sem duplicação).`,
      )
      setReloadToken((prev) => prev + 1)
      return
    }

    if (res.data.status === 'abandoned') {
      clearPendingFinanceCommandMarker(userId, companyId, {
        commandType: 'create_financial_obligation',
        idempotencyKey: lockedOpenOb.idempotencyKey,
      })
      onPendingMarkerChanged?.()
      setLockedOpenOb(null)
      setOpenObReview(null)
      setOpenObNotice(
        'A tentativa anterior já estava cancelada definitivamente no servidor. Edição liberada.',
      )
      return
    }

    // 'in_progress' ou 'not_found' isolado: mantém bloqueio e marcador opaco.
    setOpenObError(
      res.data.status === 'in_progress'
        ? 'A abertura de obrigação anterior ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
        : 'Nenhum recibo confirmado até o momento — a tentativa original pode estar em trânsito. Verifique novamente, reenvie exatamente a mesma confirmação (se disponível) ou cancele definitivamente a tentativa anterior no servidor.',
    )
  }

  async function handleAbandonOpenAcqObligationOnServer() {
    if (!financeService || !lockedOpenOb) return
    setOpenObAbandoning(true)
    setOpenObError(null)
    setOpenObNotice(null)

    const res = await financeService.abandonCommand(
      companyId,
      'create_financial_obligation',
      lockedOpenOb.idempotencyKey,
    )
    setOpenObAbandoning(false)

    if (!res.ok) {
      if (res.code === 'session_expired') {
        clearAllPendingFinanceCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      setOpenObError(res.message)
      return
    }

    clearPendingFinanceCommandMarker(userId, companyId, {
      commandType: 'create_financial_obligation',
      idempotencyKey: lockedOpenOb.idempotencyKey,
    })
    onPendingMarkerChanged?.()
    setLockedOpenOb(null)
    setOpenObReview(null)

    if (res.data.outcome === 'completed' && res.data.commandType === 'create_financial_obligation') {
      setOpenObForm(false)
      show('Obrigação financeira salva.', 'success')
      setBanner(
        `Obrigação original de ${formatBrlCents(res.data.result.originalAmountCents)} concluiu antes do cancelamento e foi recuperada sem duplicação.`,
      )
      setReloadToken((prev) => prev + 1)
      return
    }

    setOpenObNotice(
      'Tentativa anterior cancelada definitivamente no servidor (chegadas atrasadas serão bloqueadas). Edição liberada.',
    )
  }

  const proportionalPreview = useMemo(() => {
    if (
      !detail ||
      detail.items.length === 0 ||
      distributableBaseCents === null ||
      allocMode !== 'proportional'
    ) {
      return {
        valid: false as const,
        costs: [] as readonly (MoneyCents | null)[],
        weights: [] as number[],
        errors: [] as (string | null)[],
      }
    }
    const weights: number[] = []
    const errors: (string | null)[] = []
    let allValid = true

    for (const item of detail.items) {
      const parsed = parsePositiveWeightInput(weightInputs[item.id] ?? '')
      if (!parsed.ok) {
        allValid = false
        errors.push(parsed.error)
      } else {
        weights.push(parsed.value)
        errors.push(null)
      }
    }

    if (!allValid || weights.length !== detail.items.length) {
      return {
        valid: false as const,
        costs: detail.items.map(() => null),
        weights: [],
        errors,
      }
    }

    return {
      valid: true as const,
      costs: allocateCostProportional(distributableBaseCents, weights),
      weights,
      errors,
    }
  }, [allocMode, detail, distributableBaseCents, weightInputs])

  const manualPreview = useMemo(() => {
    if (!detail || distributableBaseCents === null || allocMode !== 'manual') {
      return null
    }
    const costs: (MoneyCents | null)[] = []
    const errors: (string | null)[] = []
    let hasParseError = false

    for (const item of detail.items) {
      const parsed = parseBrlInputToCents(manualInputs[item.id] ?? '')
      if (!parsed.ok) {
        hasParseError = true
        errors.push(parsed.error)
        costs.push(null)
      } else if (parsed.value === null) {
        errors.push('Informe o custo desta unidade (use 0,00 se for zero).')
        costs.push(null)
      } else {
        errors.push(null)
        costs.push(parsed.value)
      }
    }

    return {
      costs,
      errors,
      hasParseError,
      summary: summarizeManualAllocation(distributableBaseCents, costs),
    }
  }, [allocMode, detail, distributableBaseCents, manualInputs])

  function rotateAllocKey() {
    if (lockedAllocation !== null) {
      return
    }
    setAllocIdempotencyKey(generateIdempotencyKey('est01-alloc'))
    setAllocError(null)
    setAllocNotice(null)
  }

  async function submitAllocationPayload(payload: CompleteAllocationInput) {
    setAllocSubmitting(true)
    setAllocError(null)
    setAllocNotice(null)

    savePendingCommandMarker(userId, companyId, {
      commandType: 'complete_acquisition_cost_allocation',
      idempotencyKey: payload.idempotencyKey,
      acquisitionId: payload.acquisitionId,
      startedAt: new Date().toISOString(),
    })
    onPendingMarkerChanged?.()

    const result = await service.completeInitialCostAllocation(payload)
    setAllocSubmitting(false)

    if (!result.ok) {
      if (result.code === 'session_expired') {
        clearAllPendingCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }

      if (isUncertainOutcomeCode(result.code)) {
        setLockedAllocation({ payload, errorMessage: result.message })
        setAllocError(result.message)
        return
      }

      clearPendingCommandMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedAllocation(null)
      setAllocError(result.message)
      return
    }

    clearPendingCommandMarker(userId, companyId)
    onPendingMarkerChanged?.()
    setLockedAllocation(null)
    setEditorOpen(false)
    setBanner(
      result.data.replayed
        ? 'Alocação inicial já estava confirmada para esta chave (resposta reaproveitada sem duplicação).'
        : `Primeira alocação confirmada (${ALLOCATION_METHOD_LABELS[result.data.costAllocationMethod]}): ${formatBrlCents(result.data.allocatedTotalCents)} distribuídos em ${result.data.itemCount} ${result.data.itemCount === 1 ? 'unidade' : 'unidades'}.`,
    )
    show('Distribuição de custo salva.', 'success')
    onAllocationCompleted?.()
    triggerReload()
  }

  async function handleConfirmAllocation() {
    if (lockedAllocation) {
      await submitAllocationPayload(lockedAllocation.payload)
      return
    }

    if (!detail || contractedCents === null) {
      return
    }

    const allocations: CompleteAllocationEntryInput[] = []

    if (allocMode === 'manual') {
      if (!manualPreview || manualPreview.hasParseError || manualPreview.summary.hasMissingItems) {
        setAllocError('Preencha valores válidos em reais (0,00 ou maior) para todas as unidades.')
        return
      }
      if (!manualPreview.summary.matchesContracted) {
        const diff = manualPreview.summary.differenceCents
        setAllocError(
          diff > 0
            ? `A soma manual ainda está ${formatBrlCents(parseMoneyCents(diff))} abaixo do valor contratado.`
            : `A soma manual excedeu o valor contratado em ${formatBrlCents(parseMoneyCents(Math.abs(diff)))}.`,
        )
        return
      }
      for (let i = 0; i < detail.items.length; i += 1) {
        allocations.push({
          item_id: detail.items[i]!.id,
          allocated_cost_cents: manualPreview.costs[i]!,
        })
      }
    } else {
      if (!proportionalPreview.valid) {
        setAllocError('Informe pesos ou estimativas estritamente positivos (> 0) para todas as unidades.')
        return
      }
      for (let i = 0; i < detail.items.length; i += 1) {
        allocations.push({
          item_id: detail.items[i]!.id,
          allocation_weight: proportionalPreview.weights[i]!,
        })
      }
    }

    await submitAllocationPayload({
      companyId,
      idempotencyKey: allocIdempotencyKey,
      acquisitionId: detail.acquisition.id,
      allocationMode: allocMode,
      allocations,
    })
  }

  async function handleVerifyAllocationOnServer() {
    if (!lockedAllocation || !service.checkIdempotentCommandResult) {
      return
    }

    setAllocChecking(true)
    setAllocError(null)
    setAllocNotice(null)

    const checkRes = await service.checkIdempotentCommandResult(
      companyId,
      'complete_acquisition_cost_allocation',
      lockedAllocation.payload.idempotencyKey,
    )

    setAllocChecking(false)

    if (!checkRes.ok) {
      if (checkRes.code === 'session_expired') {
        clearAllPendingCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      setAllocError(checkRes.message)
      return
    }

    if (
      checkRes.data.status === 'completed' &&
      checkRes.data.commandType === 'complete_acquisition_cost_allocation'
    ) {
      clearPendingCommandMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedAllocation(null)
      setEditorOpen(false)
      setBanner(
        `Alocação inicial recuperada com segurança: já havia sido confirmada no banco (${formatBrlCents(checkRes.data.result.allocatedTotalCents)}).`,
      )
      show('Distribuição de custo salva.', 'success')
      onAllocationCompleted?.()
      triggerReload()
      return
    }

    if (checkRes.data.status === 'abandoned') {
      clearPendingCommandMarker(userId, companyId)
      onPendingMarkerChanged?.()
      setLockedAllocation(null)
      setAllocIdempotencyKey(generateIdempotencyKey('est01-alloc'))
      setAllocError(null)
      setAllocNotice(
        'A tentativa anterior de alocação já estava cancelada no servidor. Você pode ajustar os valores e confirmar com uma nova chave.',
      )
      return
    }

    if (checkRes.data.status === 'in_progress') {
      setAllocError(
        'A alocação original ainda está em processamento no servidor. Aguarde instantes e clique novamente em "Verificar se já foi confirmada".',
      )
      return
    }

    // Recibo ausente ('not_found') mantém trava e marcador até confirmar, reenviar ou cancelar no servidor.
    setAllocError(
      'Nenhum recibo confirmado até o momento — a tentativa original pode ainda estar em trânsito. Verifique novamente, reenvie a mesma alocação ou cancele definitivamente a tentativa anterior no servidor para liberar edição.',
    )
  }

  async function handleAbandonAllocationOnServer() {
    if (!lockedAllocation || !service.abandonIdempotentCommand) {
      return
    }

    setAllocAbandoning(true)
    setAllocError(null)
    setAllocNotice(null)

    const abandonRes = await service.abandonIdempotentCommand(
      companyId,
      'complete_acquisition_cost_allocation',
      lockedAllocation.payload.idempotencyKey,
    )

    setAllocAbandoning(false)

    if (!abandonRes.ok) {
      if (abandonRes.code === 'session_expired') {
        clearAllPendingCommandMarkers()
        onPendingMarkerChanged?.()
        onSessionExpired()
        return
      }
      setAllocError(abandonRes.message)
      return
    }

    clearPendingCommandMarker(userId, companyId)
    onPendingMarkerChanged?.()
    setLockedAllocation(null)

    if (
      abandonRes.data.outcome === 'completed' &&
      abandonRes.data.commandType === 'complete_acquisition_cost_allocation'
    ) {
      setEditorOpen(false)
      setBanner(
        `A alocação original concluiu no servidor antes do cancelamento — recuperada com segurança (${formatBrlCents(abandonRes.data.result.allocatedTotalCents)}).`,
      )
      show('Distribuição de custo salva.', 'success')
      onAllocationCompleted?.()
      triggerReload()
      return
    }

    setAllocIdempotencyKey(generateIdempotencyKey('est01-alloc'))
    setAllocError(null)
    setAllocNotice(
      'Tentativa anterior de alocação cancelada definitivamente no servidor (chegadas atrasadas serão bloqueadas). Você já pode editar e confirmar novamente.',
    )
  }

  const itemTitleById = useMemo(() => {
    const map = new Map<string, { readonly sku: string; readonly title: string }>()
    if (detail) {
      for (const item of detail.items) {
        map.set(item.id, { sku: item.sku, title: item.title })
      }
    }
    return map
  }, [detail])

  return (
    <div className="mx-auto flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title={detail?.acquisition.title ?? 'Detalhe da aquisição'}
        context={detail && (
          <span className="flex flex-wrap items-center gap-2">
            {ACQUISITION_TYPE_LABELS[detail.acquisition.acquisition_type]}
            <AllocationStatusBadge status={detail.allocationStatus} />
          </span>
        )}
        actions={
          <>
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
              disabled={state.status === 'loading'}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
            >
              <RefreshIcon className="h-4 w-4 shrink-0" />
              <span>Recarregar</span>
            </button>
          </>
        }
      />

      {banner ? (
        <div
          ref={bannerRef}
          tabIndex={-1}
          role="status"
          className="hm-badge-gain flex items-start gap-2.5 rounded-xl p-3.5 text-sm leading-relaxed"
        >
          <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{banner}</span>
        </div>
      ) : null}

      {state.status === 'loading' ? (
        <section
          role="status"
          aria-live="polite"
          className="hm-surface flex flex-col gap-3 rounded-2xl p-6"
        >
          <p className="text-base font-semibold text-[var(--hm-text)]">
            Carregando detalhe da aquisição...
          </p>
          <p className="text-sm text-[var(--hm-text-secondary)]">
            Buscando lote, unidades físicas vinculadas e trilha de eventos no banco autorizado.
          </p>
        </section>
      ) : null}

      {state.status === 'error' ? (
        <section
          role="alert"
          className="hm-surface flex flex-col gap-4 rounded-2xl p-6"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--hm-attention)]" />
            <div>
              <h2 className="text-lg font-bold text-[var(--hm-text)]">
                Não foi possível abrir esta aquisição
              </h2>
              <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">{state.message}</p>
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
              Voltar à lista
            </button>
          </div>
        </section>
      ) : null}

      {detail && supplierUI && <AcquisitionProvenanceEditor
        key={JSON.stringify([detail.acquisition.supplier_id, detail.acquisition.provenance_note, supplierUI.operations.recovered])}
        ui={supplierUI} acquisitionId={acquisitionId} saved={{
          supplierId: detail.acquisition.supplier_id ?? null, provenanceNote: detail.acquisition.provenance_note ?? null,
        }} />}

      {detail ? (
        <>
          <section
            aria-label="Resumo da aquisição"
            className="hm-surface flex min-w-0 flex-col gap-6 rounded-2xl p-4 sm:p-6"
          >
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 xl:gap-6">
              <div className="hm-surface rounded-2xl p-4 sm:p-6">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                  Data de referência da compra
                </dt>
                <dd className="mt-2 text-xl font-semibold break-words tabular-nums text-[var(--hm-text)]">
                  {formatIsoDatePtBr(detail.acquisition.competence_date)}
                </dd>
              </div>

              <div className="hm-surface rounded-2xl p-4 sm:p-6">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                  Valor contratado (produtos)
                </dt>
                <dd className="mt-2 text-xl font-semibold break-words tabular-nums text-[var(--hm-text)]">
                  {formatBrlCents(detail.acquisition.contracted_amount_cents, 'Sem dado')}
                </dd>
                {freightInfo ? (
                  <dd className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                    Frete direto: <strong>{freightInfo.value}</strong> · {freightInfo.note}
                  </dd>
                ) : null}
              </div>

              <div className="hm-surface rounded-2xl p-4 sm:p-6">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                  Valor a dividir · unidades
                </dt>
                <dd className="mt-2 text-xl font-semibold break-words tabular-nums text-[var(--hm-text)]">
                  {formatBrlCents(distributableBaseCents, 'Sem dado')}
                </dd>
                <dd className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                  {detail.items.length} {detail.items.length === 1 ? 'unidade vinculada' : 'unidades vinculadas'}
                </dd>
              </div>

              <div className="hm-surface rounded-2xl p-4 sm:p-6">
                <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                  Total alocado
                </dt>
                <dd className="mt-2 text-xl font-semibold break-words tabular-nums text-[var(--hm-text)]">
                  {formatBrlCents(detail.allocatedSumCents, 'Sem dado')}
                </dd>
              </div>
            </dl>

            {detail.acquisition.notes ? (
              <div className="hm-surface-subtle rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]">
                <p className="text-xs font-semibold text-[var(--hm-text-muted)]">Observações</p>
                <p className="mt-1 whitespace-pre-wrap break-words text-[var(--hm-text)]">
                  {detail.acquisition.notes}
                </p>
              </div>
            ) : null}

            {detail.allocationStatus === 'pending' ? (
              <div className="hm-badge-attention flex flex-col gap-3 rounded-xl p-4">
                <div className="flex items-start gap-2.5 text-sm leading-relaxed">
                  <ClockIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-semibold">Alocação inicial de custo pendente</p>
                    <p className="mt-0.5 text-xs sm:text-sm">
                      As peças estão com o custo ainda não informado. O lucro de cada peça fica
                      indisponível até você dividir o custo.
                    </p>
                  </div>
                </div>
                {canAllocate && !editorOpen ? (
                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        rotateAllocKey()
                        setEditorOpen(true)
                      }}
                      className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
                    >
                      Concluir primeira alocação de custo
                    </button>
                  </div>
                ) : null}
              </div>
            ) : detail.allocationStatus === 'allocated' ? (
              <div className="hm-badge-gain flex items-start gap-2.5 rounded-xl p-3.5 text-xs leading-relaxed sm:text-sm">
                <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  <strong>Custo inicial confirmado</strong>
                  {detail.acquisition.cost_allocation_method
                    ? ` (${ALLOCATION_METHOD_LABELS[detail.acquisition.cost_allocation_method]})`
                    : ''}
                  {detail.acquisition.cost_allocated_at
                    ? ` em ${formatTimestampPtBr(detail.acquisition.cost_allocated_at)}`
                    : ''}
                  . O histórico de custos confirmados está protegido contra sobrescrita silenciosa.
                </span>
              </div>
            ) : (
              <div className="hm-surface-subtle flex items-start gap-2.5 rounded-xl p-3.5 text-xs leading-relaxed text-[var(--hm-text-secondary)] sm:text-sm">
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  <strong>Custo de aquisição desconhecido:</strong> o valor contratado e os custos
                  de cada peça ficam como "ainda não informado", o que é diferente de R$ 0,00.
                </span>
              </div>
            )}
          </section>

          {recovery ? (
            <div className="hm-surface min-w-0 rounded-2xl p-4 sm:p-5">
              <LotProfitBlock
                profit={recovery.status === 'ready' ? recovery.entries.get(acquisitionId) : null}
                emptyText={recovery.status === 'loading' ? LOT_RECOVERY_LOADING
                  : recovery.status === 'error' ? LOT_RECOVERY_UNAVAILABLE : LOT_RECOVERY_MISSING}
              />
            </div>
          ) : null}

          {canAllocate && editorOpen && distributableBaseCents !== null ? (
            <section
              aria-labelledby="titulo-concluir-alocacao"
              className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2
                    id="titulo-concluir-alocacao"
                    className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
                  >
                    Concluir primeira alocação pendente
                  </h2>
                  <p className="mt-1 text-sm text-[var(--hm-text-secondary)]">
                    Distribua exatamente{' '}
                    <strong className="text-[var(--hm-text)]">
                      {formatBrlCents(distributableBaseCents)}
                    </strong>
                    {detail.acquisition.freight_mode === 'additional' &&
                    detail.acquisition.direct_freight_cents !== null &&
                    detail.acquisition.direct_freight_cents !== undefined
                      ? ` (produtos ${formatBrlCents(contractedCents)} + frete adicional ${formatBrlCents(detail.acquisition.direct_freight_cents)})`
                      : ''}{' '}
                    entre as {detail.items.length} unidades. Esta operação grava todos os custos e os
                    eventos de auditoria de forma atômica.
                  </p>
                </div>
              </div>

              {allocNotice ? (
                <div
                  role="status"
                  className="hm-badge-action flex items-start gap-2.5 rounded-xl p-3.5 text-sm"
                >
                  <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{allocNotice}</span>
                </div>
              ) : null}

              {allocError ? (
                <div
                  role="alert"
                  className="hm-badge-attention flex items-start gap-2.5 rounded-xl p-3.5 text-sm"
                >
                  <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-semibold">
                      {lockedAllocation
                        ? 'Resultado incerto após perda da resposta'
                        : 'Não foi possível concluir a alocação'}
                    </p>
                    <p className="mt-0.5">{allocError}</p>
                  </div>
                </div>
              ) : null}

              <fieldset className="flex flex-col gap-2" disabled={isAllocEditingLocked}>
                <legend className="text-sm font-semibold text-[var(--hm-text)]">
                  Método de alocação
                </legend>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {(
                    [
                      {
                        value: 'proportional',
                        label: 'Proporcional por pesos positivos',
                        hint: 'Os centavos que sobram vão, um a um, para as peças com maior sobra, e a soma fecha no centavo.',
                      },
                      {
                        value: 'manual',
                        label: 'Manual em reais',
                        hint: 'A soma deve fechar exatamente o valor contratado.',
                      },
                    ] as const
                  ).map((opt) => (
                    <label
                      key={opt.value}
                      className={[
                        'flex min-h-12 cursor-pointer items-start gap-2.5 rounded-xl border p-3',
                        allocMode === opt.value
                          ? 'border-[var(--hm-action)] bg-[var(--hm-action-soft)]'
                          : 'border-[var(--hm-border)] bg-[var(--hm-surface-subtle)]',
                      ].join(' ')}
                    >
                      <input
                        type="radio"
                        name="complete-alloc-mode"
                        value={opt.value}
                        checked={allocMode === opt.value}
                        disabled={isAllocEditingLocked}
                        onChange={() => {
                          rotateAllocKey()
                          setAllocMode(opt.value)
                        }}
                        className="mt-1 h-4 w-4 shrink-0 accent-[var(--hm-action)]"
                      />
                      <span>
                        <span className="block text-sm font-semibold text-[var(--hm-text)]">
                          {opt.label}
                        </span>
                        <span className="mt-0.5 block text-xs text-[var(--hm-text-secondary)]">
                          {opt.hint}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              {allocMode === 'manual' && manualPreview ? (
                <div
                  className={[
                    'flex flex-wrap items-center justify-between gap-2 rounded-xl p-3.5 text-xs sm:text-sm',
                    manualPreview.summary.matchesContracted
                      ? 'hm-badge-gain'
                      : 'hm-badge-attention',
                  ].join(' ')}
                >
                  <span>
                    Soma manual: <strong>{formatBrlCents(manualPreview.summary.allocatedSumCents)}</strong>{' '}
                    de <strong>{formatBrlCents(distributableBaseCents)}</strong>
                  </span>
                  <span className="font-semibold">
                    {manualPreview.summary.hasMissingItems
                      ? 'Preencha todas as unidades'
                      : manualPreview.summary.matchesContracted
                        ? 'Fechamento exato'
                        : manualPreview.summary.differenceCents > 0
                          ? `Faltam ${formatBrlCents(parseMoneyCents(manualPreview.summary.differenceCents))}`
                          : `Excedeu ${formatBrlCents(parseMoneyCents(Math.abs(manualPreview.summary.differenceCents)))}`}
                  </span>
                </div>
              ) : null}

              <ul className="flex flex-col gap-3">
                {detail.items.map((item, index) => {
                  const previewCost =
                    allocMode === 'proportional'
                      ? proportionalPreview.costs[index] ?? null
                      : manualPreview?.costs[index] ?? null
                  const fieldError =
                    allocMode === 'proportional'
                      ? proportionalPreview.errors[index]
                      : manualPreview?.errors[index]

                  return (
                    <li
                      key={item.id}
                      className="hm-surface-subtle flex flex-col gap-2.5 rounded-xl p-3.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[var(--hm-text)]">
                          #{index + 1} · {item.title}
                        </p>
                        <p className="text-xs text-[var(--hm-text-secondary)]">
                          SKU <span className="font-mono">{item.sku}</span> · {item.category}
                        </p>
                      </div>

                      <div className="flex flex-col gap-1 sm:w-56">
                        {allocMode === 'proportional' ? (
                          <>
                            <label
                              htmlFor={`alloc-weight-${item.id}`}
                              className="text-xs font-semibold text-[var(--hm-text)]"
                            >
                              Peso / estimativa — #{index + 1}
                            </label>
                            <input
                              id={`alloc-weight-${item.id}`}
                              type="text"
                              inputMode="decimal"
                              disabled={isAllocEditingLocked}
                              value={weightInputs[item.id] ?? ''}
                              onChange={(event) => {
                                rotateAllocKey()
                                setWeightInputs((prev) => ({
                                  ...prev,
                                  [item.id]: event.target.value,
                                }))
                              }}
                              className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] disabled:opacity-60"
                            />
                            {previewCost !== null ? (
                              <span className="text-xs font-semibold text-[var(--hm-gain)]">
                                Previsto: {formatBrlCents(previewCost)}
                              </span>
                            ) : null}
                          </>
                        ) : (
                          <>
                            <label
                              htmlFor={`alloc-manual-${item.id}`}
                              className="text-xs font-semibold text-[var(--hm-text)]"
                            >
                              Custo alocado (R$) — #{index + 1}
                            </label>
                            <input
                              id={`alloc-manual-${item.id}`}
                              type="text"
                              inputMode="decimal"
                              disabled={isAllocEditingLocked}
                              value={manualInputs[item.id] ?? ''}
                              onChange={(event) => {
                                rotateAllocKey()
                                setManualInputs((prev) => ({
                                  ...prev,
                                  [item.id]: event.target.value,
                                }))
                              }}
                              placeholder="Ex.: 500,00 ou 0,00"
                              className="min-h-11 w-full rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)] disabled:opacity-60"
                            />
                          </>
                        )}
                        {fieldError ? (
                          <span className="text-xs font-medium text-[var(--hm-attention)]">
                            {fieldError}
                          </span>
                        ) : null}
                      </div>
                    </li>
                  )
                })}
              </ul>

              <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--hm-border)] pt-3">
                <button
                  type="button"
                  disabled={isAllocEditingLocked}
                  onClick={() => {
                    if (isAllocEditingLocked) return
                    setEditorOpen(false)
                    setAllocError(null)
                  }}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                >
                  Cancelar
                </button>

                {lockedAllocation && service.checkIdempotentCommandResult ? (
                  <button
                    type="button"
                    disabled={allocSubmitting || allocChecking || allocAbandoning}
                    onClick={() => void handleVerifyAllocationOnServer()}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshIcon className="h-4 w-4 shrink-0" />
                    <span>
                      {allocChecking ? 'Verificando...' : 'Verificar se já foi confirmada'}
                    </span>
                  </button>
                ) : null}

                {lockedAllocation && service.abandonIdempotentCommand ? (
                  <>
                    <button
                      type="button"
                      disabled={allocSubmitting || allocChecking || allocAbandoning}
                      onClick={() => setConfirmation('allocation')}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:bg-[var(--hm-surface-elevated)] disabled:opacity-60 cursor-pointer"
                    >
                      <span>
                        {allocAbandoning
                          ? 'Cancelando no servidor...'
                          : 'Cancelar tentativa anterior e liberar edição'}
                      </span>
                    </button>
                    <ConfirmDialog
                      open={confirmation === 'allocation'}
                      title="Cancelar esta tentativa?"
                      description="Se ainda estiver pendente, a tentativa será cancelada de forma definitiva. Uma gravação já concluída será preservada."
                      confirmLabel="Confirmar cancelamento"
                      cancelLabel="Voltar"
                      tone="danger"
                      onConfirm={() => {
                        setConfirmation(null)
                        void handleAbandonAllocationOnServer()
                      }}
                      onCancel={() => setConfirmation(null)}
                    />
                  </>
                ) : null}

                <button
                  type="button"
                  disabled={allocSubmitting || allocChecking || allocAbandoning}
                  onClick={() => void handleConfirmAllocation()}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--hm-action)] px-5 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
                >
                  <CheckCircleIcon className="h-4 w-4 shrink-0" />
                  <span>
                    {allocSubmitting
                      ? 'Confirmando alocação...'
                      : lockedAllocation
                        ? 'Reenviar mesma alocação'
                        : allocError
                          ? 'Tentar confirmar alocação novamente'
                          : 'Confirmar primeira alocação'}
                  </span>
                </button>
              </div>
            </section>
          ) : null}

          {financeService ? (
            <section
              aria-labelledby="titulo-obrigacoes-aquisicao"
              className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2
                    id="titulo-obrigacoes-aquisicao"
                    className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
                  >
                    Obrigações financeiras desta compra ({acqCoverage?.activeObligationCount ?? acqObligationsFilteredTotal ?? acqObligations.length})
                  </h2>
                  <p className="mt-1 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
                    Pagamentos reduzem o saldo em aberto e geram caixa na data efetiva, sem alterar
                    o valor contratado, o frete nem a alocação das peças.
                  </p>
                  {acqCoverage ? (
                    <p className="mt-1 text-xs text-[var(--hm-text-muted)]">
                      Coberto por obrigações ativas: <strong>{formatBrlCents(acqCoverage.coveredTotalCents)}</strong>
                      {acqCoverage.uncoveredTotalCents !== null
                        ? ` · Saldo descoberto: ${formatBrlCents(acqCoverage.uncoveredTotalCents)}`
                        : ''}
                    </p>
                  ) : null}
                </div>

                {detail.acquisition.status !== 'cancelled' &&
                remainingUncoveredAcqCents !== null &&
                remainingUncoveredAcqCents > 0 &&
                !openObForm &&
                !lockedOpenOb ? (
                  <button
                    type="button"
                    onClick={() => {
                      setOpenObOrigin('acquisition_supplier')
                      setOpenObAmountInput(formatCentsForInput(remainingUncoveredAcqCents))
                      setOpenObDueDate('')
                      setOpenObCounterparty('')
                      setOpenObPayNow(false)
                      setOpenObPayDate(financeBusinessDate)
                      setOpenObReview(null)
                      setOpenObError(null)
                      setOpenObNotice(null)
                      setOpenObForm(true)
                    }}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] sm:text-sm cursor-pointer"
                  >
                    Abrir obrigação financeira
                  </button>
                ) : null}
              </div>

              {acqObligationsError ? (
                <div role="alert" className="hm-badge-attention rounded-xl p-3 text-xs sm:text-sm">
                  {acqObligationsError}
                </div>
              ) : null}

              {openObNotice ? (
                <div role="status" className="hm-badge-action rounded-xl p-3 text-xs sm:text-sm">
                  {openObNotice}
                </div>
              ) : null}

              {openObForm || lockedOpenOb ? (
                <div className="hm-surface-subtle flex flex-col gap-3 rounded-xl p-4">
                  {!openObReview && !lockedOpenOb ? (
                    <>
                      <p className="text-sm font-semibold text-[var(--hm-text)]">
                        Abrir obrigação sobre esta compra (saldo descoberto:{' '}
                        {formatBrlCents(remainingUncoveredAcqCents)})
                      </p>
                      <p className="text-xs text-[var(--hm-text-secondary)]">
                        A abertura preserva dados ausentes (como frete ou vencimento não informados) e
                        não altera custos confirmados. Você revisará valor e data antes de confirmar.
                      </p>
                      {openObError ? (
                        <div role="alert" className="hm-badge-attention rounded-lg p-2.5 text-xs">
                          {openObError}
                        </div>
                      ) : null}
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor="acq-open-ob-origin"
                            className="text-xs font-semibold text-[var(--hm-text)]"
                          >
                            Tipo de obrigação
                          </label>
                          <select
                            id="acq-open-ob-origin"
                            value={openObOrigin}
                            onChange={(e) => {
                              const nextOrigin = e.target.value as
                                | 'acquisition_supplier'
                                | 'acquisition_freight'
                              setOpenObOrigin(nextOrigin)
                              setOpenObError(null)
                              if (
                                nextOrigin === 'acquisition_freight' &&
                                detail.acquisition.direct_freight_cents !== null &&
                                detail.acquisition.direct_freight_cents !== undefined
                              ) {
                                setOpenObAmountInput(
                                  formatCentsForInput(detail.acquisition.direct_freight_cents),
                                )
                              }
                            }}
                            className="min-h-11 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                          >
                            <option value="acquisition_supplier">Fornecedor de compra</option>
                            {detail.acquisition.freight_mode === 'additional' &&
                            (detail.acquisition.direct_freight_cents ?? 0) > 0 &&
                            !hasActiveFreightObligation ? (
                              <option value="acquisition_freight">Frete de compra (terceiro)</option>
                            ) : null}
                          </select>
                        </div>
                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor="acq-open-ob-amount"
                            className="text-xs font-semibold text-[var(--hm-text)]"
                          >
                            Valor devido (R$)
                          </label>
                          <input
                            ref={openObAmountInputRef}
                            id="acq-open-ob-amount"
                            type="text"
                            inputMode="decimal"
                            value={openObAmountInput}
                            onChange={(e) => {
                              setOpenObAmountInput(e.target.value)
                              setOpenObError(null)
                            }}
                            className="min-h-11 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                          />
                        </div>
                        {!openObPayNow ? (
                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="acq-open-ob-due"
                              className="text-xs font-semibold text-[var(--hm-text)]"
                            >
                              Vencimento (opcional)
                            </label>
                            <input
                              id="acq-open-ob-due"
                              type="date"
                              value={openObDueDate}
                              onChange={(e) => setOpenObDueDate(e.target.value)}
                              className="min-h-11 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                            />
                          </div>
                        ) : null}
                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor="acq-open-ob-party"
                            className="text-xs font-semibold text-[var(--hm-text)]"
                          >
                            Fornecedor / transportadora (opcional)
                          </label>
                          <input
                            id="acq-open-ob-party"
                            type="text"
                            maxLength={160}
                            value={openObCounterparty}
                            onChange={(e) => setOpenObCounterparty(e.target.value)}
                            className="min-h-11 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                          />
                        </div>
                      </div>
                      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-[var(--hm-text)]">
                        <input
                          type="checkbox"
                          checked={openObPayNow}
                          onChange={(e) => {
                            setOpenObPayNow(e.target.checked)
                            setOpenObError(null)
                          }}
                          className="h-4 w-4 accent-[var(--hm-action)]"
                        />
                        <span>Confirmar quitação integral imediata no caixa</span>
                      </label>
                      {openObPayNow ? (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="acq-open-ob-paydate"
                              className="text-xs font-semibold text-[var(--hm-text)]"
                            >
                              Data efetiva do pagamento
                            </label>
                            <input
                              id="acq-open-ob-paydate"
                              type="date"
                              max={financeBusinessDate}
                              value={openObPayDate}
                              onChange={(e) => {
                                setOpenObPayDate(e.target.value)
                                setOpenObError(null)
                              }}
                              className="min-h-11 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="acq-open-ob-method"
                              className="text-xs font-semibold text-[var(--hm-text)]"
                            >
                              Meio de pagamento
                            </label>
                            <select
                              id="acq-open-ob-method"
                              value={openObPayMethod}
                              onChange={(e) => setOpenObPayMethod(e.target.value as PaymentMethod | '')}
                              className="min-h-11 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-sm text-[var(--hm-text)]"
                            >
                              <option value="">Não informado</option>
                              {PAYMENT_METHOD_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      ) : null}
                      <div className="flex flex-wrap justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setOpenObForm(false)
                            setOpenObError(null)
                          }}
                          className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--hm-text)] cursor-pointer"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          onClick={handlePrepareOpenAcqObligationReview}
                          className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2 text-xs font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] cursor-pointer"
                        >
                          Revisar obrigação
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p
                        ref={openObReviewHeadingRef}
                        tabIndex={-1}
                        className="text-sm font-bold text-[var(--hm-text)] focus:outline-none"
                      >
                        {lockedOpenOb
                          ? 'Ainda falta verificar se foi gravado'
                          : 'Revisão antes de confirmar a obrigação'}
                      </p>

                      {openObError || lockedOpenOb?.errorMessage ? (
                        <div
                          role="alert"
                          className="hm-badge-attention flex items-start gap-2 rounded-lg p-2.5 text-xs"
                        >
                          <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                          <span>{openObError ?? lockedOpenOb?.errorMessage}</span>
                        </div>
                      ) : null}

                      {(() => {
                        const reviewPayload = lockedOpenOb?.payload ?? openObReview?.payload ?? null
                        if (!reviewPayload) {
                          return (
                            <p className="text-xs text-[var(--hm-text-secondary)]">
                              Prévia dos dados indisponível após recarga da página (somente o
                              marcador opaco da tentativa foi preservado). Verifique no servidor ou
                              cancele definitivamente a tentativa anterior antes de abrir outra
                              obrigação.
                            </p>
                          )
                        }
                        const immediateOutflow = reviewPayload.initialPaymentCents ?? null
                        return (
                          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 xl:gap-6">
                            <div>
                              <dt className="text-xs text-[var(--hm-text-muted)]">Origem</dt>
                              <dd className="text-xs font-bold text-[var(--hm-text)] sm:text-sm">
                                {OBLIGATION_ORIGIN_LABELS[reviewPayload.obligationOrigin]}
                              </dd>
                              {reviewPayload.counterpartyName ? (
                                <dd className="text-xs text-[var(--hm-text-secondary)]">
                                  {reviewPayload.counterpartyName}
                                </dd>
                              ) : null}
                            </div>
                            <div>
                              <dt className="text-xs text-[var(--hm-text-muted)]">Valor da obrigação</dt>
                              <dd className="text-sm font-bold text-[var(--hm-text)]">
                                {formatBrlCents(reviewPayload.originalAmountCents)}
                              </dd>
                              <dd className="text-xs text-[var(--hm-text-secondary)]">
                                Data de referência {formatIsoDatePtBr(reviewPayload.competenceDate)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-xs text-[var(--hm-text-muted)]">Saída imediata no caixa</dt>
                              <dd className="text-sm font-bold text-[var(--hm-text)]">
                                {immediateOutflow !== null
                                  ? formatBrlCents(immediateOutflow)
                                  : 'Nenhuma (fica em aberto)'}
                              </dd>
                              <dd className="text-xs text-[var(--hm-text-secondary)]">
                                {immediateOutflow !== null
                                  ? `Data efetiva: ${formatIsoDatePtBr(reviewPayload.initialPaymentDate)}`
                                  : `Vencimento: ${reviewPayload.dueDate ? formatIsoDatePtBr(reviewPayload.dueDate) : 'Não informado'}`}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-xs text-[var(--hm-text-muted)]">
                                {immediateOutflow !== null ? 'Meio de pagamento' : 'Saldo previsto'}
                              </dt>
                              <dd className="text-sm font-bold text-[var(--hm-text)]">
                                {immediateOutflow !== null
                                  ? reviewPayload.paymentMethod
                                    ? PAYMENT_METHOD_LABELS[reviewPayload.paymentMethod]
                                    : 'Não informado'
                                  : formatBrlCents(reviewPayload.originalAmountCents)}
                              </dd>
                            </div>
                          </dl>
                        )
                      })()}

                      <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--hm-border)] pt-2">
                        {!lockedOpenOb ? (
                          <button
                            type="button"
                            disabled={isOpenObBusy}
                            onClick={() => {
                              setOpenObReview(null)
                              setOpenObError(null)
                              window.setTimeout(() => {
                                openObAmountInputRef.current?.focus()
                              }, 0)
                            }}
                            className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--hm-text)] cursor-pointer"
                          >
                            Editar dados
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={isOpenObBusy}
                              onClick={() => void handleCheckOpenAcqObligationOnServer()}
                              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--hm-text)] cursor-pointer"
                            >
                              <RefreshIcon className="h-4 w-4 shrink-0" />
                              <span>
                                {openObChecking ? 'Verificando...' : 'Verificar no servidor'}
                              </span>
                            </button>
                            <>
                              <button
                                type="button"
                                disabled={isOpenObBusy}
                                onClick={() => setConfirmation('obligation')}
                                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-attention-border)] bg-[var(--hm-attention-soft)] px-3.5 py-2 text-xs font-semibold text-[var(--hm-attention)] cursor-pointer"
                              >
                                {openObAbandoning
                                  ? 'Cancelando...'
                                  : 'Cancelar tentativa anterior e liberar edição'}
                              </button>
                              <ConfirmDialog
                                open={confirmation === 'obligation'}
                                title="Cancelar esta tentativa?"
                                description="Se ainda estiver pendente, a tentativa será cancelada de forma definitiva. Uma gravação já concluída será preservada."
                                confirmLabel="Confirmar cancelamento"
                                cancelLabel="Voltar"
                                tone="danger"
                                onConfirm={() => {
                                  setConfirmation(null)
                                  void handleAbandonOpenAcqObligationOnServer()
                                }}
                                onCancel={() => setConfirmation(null)}
                              />
                            </>
                          </>
                        )}

                        {!lockedOpenOb || lockedOpenOb.payload ? (
                          <button
                            type="button"
                            disabled={isOpenObBusy}
                            onClick={() => void handleConfirmOpenAcqObligation()}
                            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--hm-action)] px-4 py-2 text-xs font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] disabled:opacity-60 cursor-pointer"
                          >
                            {openObSubmitting
                              ? 'Confirmando...'
                              : lockedOpenOb
                                ? 'Reenviar mesma confirmação'
                                : 'Confirmar abertura de obrigação'}
                          </button>
                        ) : null}
                      </div>
                    </>
                  )}
                </div>
              ) : null}

              {acqObligationsLoading ? (
                <p className="text-xs text-[var(--hm-text-secondary)]">
                  Carregando obrigações vinculadas...
                </p>
              ) : acqObligations.length === 0 ? (
                <p className="hm-surface-subtle rounded-xl p-3.5 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
                  Nenhuma obrigação financeira aberta para esta compra até o momento.
                </p>
              ) : (
                <ul className="flex flex-col gap-2.5">
                  {acqObligations.map((ob) => (
                    <li
                      key={ob.id}
                      className="hm-surface-subtle flex flex-col gap-2 rounded-xl p-3.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="hm-badge-action rounded-full px-2.5 py-0.5 text-[11px] font-semibold">
                            {OBLIGATION_ORIGIN_LABELS[ob.obligationOrigin]}
                          </span>
                          <span
                            className={[
                              'rounded-full px-2.5 py-0.5 text-[11px] font-semibold',
                              ob.status === 'paid' ? 'hm-badge-gain' : 'hm-badge-attention',
                            ].join(' ')}
                          >
                            {OBLIGATION_STATUS_LABELS[ob.status]}
                          </span>
                        </div>
                        <p className="mt-1 text-sm font-semibold text-[var(--hm-text)]">
                          {ob.description}
                          {ob.counterpartyName ? ` · ${ob.counterpartyName}` : ''}
                        </p>
                        <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
                          Devido: <strong>{formatBrlCents(ob.originalAmountCents)}</strong> · Pago:{' '}
                          <strong>{formatBrlCents(ob.paidAmountCents)}</strong> · Saldo:{' '}
                          <strong>{formatBrlCents(ob.remainingAmountCents)}</strong> · Vencimento:{' '}
                          {formatIsoDatePtBr(ob.dueDate)}
                        </p>
                      </div>
                      {onOpenObligation ? (
                        <button
                          type="button"
                          onClick={() => onOpenObligation(ob.id)}
                          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-[var(--hm-control-border)] bg-[var(--hm-surface)] px-3 py-2 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          {ob.remainingAmountCents > 0 ? 'Pagar / detalhes' : 'Ver pagamentos'}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}

          <section
            aria-labelledby="titulo-unidades-vinculadas"
            className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
          >
            <div>
              <h2
                id="titulo-unidades-vinculadas"
                className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
              >
                Unidades físicas vinculadas ({detail.items.length})
              </h2>
              <p className="mt-1 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
                Cada unidade possui identificador único, SKU exclusivo na empresa e vínculo direto com
                esta aquisição.
              </p>
            </div>

            <DataTable
              label="Unidades vinculadas"
              rows={detail.items.map((item, index) => ({ item, index }))}
              rowKey={({ item }) => item.id}
              empty="Nenhuma unidade física vinculada a esta aquisição."
              columns={[
                { label: 'Unidade', cell: ({ item, index }) => (
                  <>
                    <p className="font-semibold">#{index + 1} · {item.title}</p>
                    <p className="mt-1 text-xs text-[var(--hm-text-secondary)]">
                      {item.category} · {ITEM_CONDITION_LABELS[item.condition]}
                      {item.brand ? ` · ${item.brand}` : ''}
                      {item.model ? ` ${item.model}` : ''}
                    </p>
                    <p className="mt-1 font-mono text-xs text-[var(--hm-text-muted)]">
                      {item.sku}
                    </p>
                  </>
                ) },
                { label: 'Status', cell: ({ item }) => (
                  <span className="hm-surface-subtle inline-block rounded-full px-2.5 py-1 text-xs font-semibold">
                    {OPERATIONAL_STATUS_LABELS[item.operational_status]}
                  </span>
                ) },
                { label: 'Custo alocado', numeric: true, cell: ({ item }) => formatBrlCents(item.allocated_cost_cents, 'Sem dado') },
              ]}
            />
          </section>

          <section
            aria-labelledby="titulo-historico-eventos"
            className="hm-surface flex flex-col gap-4 rounded-2xl p-4 sm:p-6"
          >
            <div>
              <h2
                id="titulo-historico-eventos"
                className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
              >
                Histórico de eventos ({detail.events.length})
              </h2>
              <p className="mt-1 text-xs text-[var(--hm-text-secondary)] sm:text-sm">
                Tudo o que aconteceu com as unidades desta compra, desde a entrada. Nada é apagado.
              </p>
            </div>

            {detail.events.length === 0 ? (
              <p className="hm-surface-subtle rounded-xl p-4 text-sm text-[var(--hm-text-secondary)]">
                Nenhum evento registrado para esta aquisição até o momento.
              </p>
            ) : (
              <ol className="flex flex-col gap-2">
                {detail.events.map((evt) => {
                  const unitInfo = itemTitleById.get(evt.item_id)
                  return (
                    <li
                      key={evt.id}
                      className="hm-surface-subtle flex flex-col gap-1 rounded-xl px-3.5 py-3 text-xs sm:text-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--hm-text)]">
                          {EVENT_TYPE_LABELS[evt.event_type]}
                          {unitInfo ? ` · ${unitInfo.sku}` : ''}
                        </span>
                        <span className="text-xs text-[var(--hm-text-muted)]">
                          Data de referência {formatIsoDatePtBr(evt.business_date)} · Registrado em{' '}
                          {formatTimestampPtBr(evt.recorded_at)}
                        </span>
                      </div>
                      <p className="break-words text-xs text-[var(--hm-text-secondary)]">
                        {evt.summary}
                        {unitInfo ? ` (${unitInfo.title})` : ''}
                      </p>
                    </li>
                  )
                })}
              </ol>
            )}
          </section>
          <DocumentsBlock companyId={companyId} link={{ type: 'acquisition', id: acquisitionId }}
            initialMonth={detail.acquisition.competence_date} />
        </>
      ) : null}
    </div>
  )
}
