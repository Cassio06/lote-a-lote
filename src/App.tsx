import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  clearAllPendingCommandMarkers,
  clearPendingCommandMarker,
  loadPendingCommandMarker,
} from './acquisitions/pendingCommandStorage'
import { createSupabaseAcquisitionsService } from './acquisitions/supabaseAcquisitionsService'
import type {
  AcquisitionsService,
  IdempotentCommandType,
  ReconciledCommandResult,
  ServiceResult,
} from './acquisitions/types'
import { getAppConfig } from './app/config'
import { NAV_ITEMS, type NavSectionId } from './app/navigation'
import { createSupabaseAuthService } from './auth/supabaseAuthService'
import type { AuthService } from './auth/types'
import { useAuth } from './auth/useAuth'
import { AuthScreen } from './components/AuthScreen'
import {
  BrandChipIcon,
  HomeIcon,
  LayersIcon,
  LogOutIcon,
  PackageIcon,
  PlusIcon,
  SlidersIcon,
  WalletIcon,
} from './components/Icons'
import { ThemeSelector } from './components/ThemeSelector'
import { AcquisitionsSection } from './components/acquisitions/AcquisitionsSection'
import { FinanceSection } from './components/finance/FinanceSection'
import { resetAllPendingFinanceControllers } from './components/finance/pendingFinanceController'
import { InventorySection } from './components/inventory/InventorySection'
import { DEFAULT_INVENTORY_QUERY } from './domain/inventory'
import {
  clearAllPendingPriceChangeMarkers,
  clearPendingPriceChangeMarker,
  loadPendingPriceChangeMarker,
} from './inventory/pendingPriceChangeStorage'
import {
  clearAllPendingTechnicalEventMarkers,
  clearPendingTechnicalEventMarker,
  loadPendingTechnicalEventMarker,
} from './inventory/pendingTechnicalEventStorage'
import { createSupabaseInventoryService } from './inventory/supabaseInventoryService'
import type {
  InventoryQuery,
  InventoryResult,
  InventoryService,
  PriceChangeReconciliation,
  TechnicalEventReconciliation,
} from './inventory/types'
import { clearAllPendingFinanceCommandMarkers } from './finance/pendingFinanceCommandStorage'
import { createSupabaseFinanceService } from './finance/supabaseFinanceService'
import type { FinanceService } from './finance/types'
import { createAppSupabaseClient } from './lib/supabaseClient'
import { formatPreferenceLabel, formatResolvedThemeLabel } from './theme/theme'
import { useTheme } from './theme/useTheme'

export interface AppProps {
  readonly authServiceOverride?: AuthService | null
  readonly acquisitionsServiceOverride?: AcquisitionsService | null
  readonly inventoryServiceOverride?: InventoryService | null
  readonly financeServiceOverride?: FinanceService | null
  readonly configurationIssueOverride?: string | null
}

function renderNavIcon(id: NavSectionId) {
  const iconClass = 'h-5 w-5 shrink-0'
  if (id === 'inicio') {
    return <HomeIcon className={iconClass} />
  }
  if (id === 'estoque') {
    return <PackageIcon className={iconClass} />
  }
  if (id === 'aquisicoes') {
    return <LayersIcon className={iconClass} />
  }
  if (id === 'financeiro') {
    return <WalletIcon className={iconClass} />
  }
  return <SlidersIcon className={iconClass} />
}

const reloadReconcileCache = new WeakMap<
  AcquisitionsService,
  Map<string, Promise<ServiceResult<ReconciledCommandResult>>>
>()

function executeReloadReconcileOnce(
  service: AcquisitionsService,
  cacheKey: string,
  companyId: string,
  commandType: IdempotentCommandType,
  idempotencyKey: string,
): Promise<ServiceResult<ReconciledCommandResult>> {
  let serviceMap = reloadReconcileCache.get(service)
  if (!serviceMap) {
    serviceMap = new Map()
    reloadReconcileCache.set(service, serviceMap)
  }
  const existing = serviceMap.get(cacheKey)
  if (existing) {
    return existing
  }
  const promise = service.checkIdempotentCommandResult!(companyId, commandType, idempotencyKey)
  serviceMap.set(cacheKey, promise)
  return promise
}

const reloadPriceReconcileCache = new WeakMap<
  InventoryService,
  Map<string, Promise<InventoryResult<PriceChangeReconciliation>>>
>()

function executeReloadPriceReconcileOnce(
  service: InventoryService,
  cacheKey: string,
  companyId: string,
  idempotencyKey: string,
): Promise<InventoryResult<PriceChangeReconciliation>> {
  let serviceMap = reloadPriceReconcileCache.get(service)
  if (!serviceMap) {
    serviceMap = new Map()
    reloadPriceReconcileCache.set(service, serviceMap)
  }
  const existing = serviceMap.get(cacheKey)
  if (existing) {
    return existing
  }
  const promise = service.checkPriceChange(companyId, idempotencyKey)
  serviceMap.set(cacheKey, promise)
  return promise
}

const reloadTechnicalReconcileCache = new WeakMap<
  InventoryService,
  Map<string, Promise<InventoryResult<TechnicalEventReconciliation>>>
>()

function executeReloadTechnicalReconcileOnce(
  service: InventoryService,
  cacheKey: string,
  companyId: string,
  idempotencyKey: string,
): Promise<InventoryResult<TechnicalEventReconciliation>> {
  let serviceMap = reloadTechnicalReconcileCache.get(service)
  if (!serviceMap) {
    serviceMap = new Map()
    reloadTechnicalReconcileCache.set(service, serviceMap)
  }
  const existing = serviceMap.get(cacheKey)
  if (existing) {
    return existing
  }
  const promise = service.checkTechnicalEvent!(companyId, idempotencyKey)
  serviceMap.set(cacheKey, promise)
  return promise
}

export function App({
  authServiceOverride,
  acquisitionsServiceOverride,
  inventoryServiceOverride,
  financeServiceOverride,
  configurationIssueOverride,
}: AppProps = {}) {
  const config = useMemo(() => getAppConfig(), [])

  const sharedSupabaseClient = useMemo(() => {
    if (!config.supabase) {
      return null
    }
    if (
      authServiceOverride !== undefined &&
      acquisitionsServiceOverride !== undefined &&
      inventoryServiceOverride !== undefined &&
      financeServiceOverride !== undefined
    ) {
      return null
    }
    return createAppSupabaseClient(config.supabase)
  }, [
    acquisitionsServiceOverride,
    authServiceOverride,
    config.supabase,
    financeServiceOverride,
    inventoryServiceOverride,
  ])

  const authService = useMemo(() => {
    if (authServiceOverride !== undefined) {
      return authServiceOverride
    }
    if (!sharedSupabaseClient) {
      return null
    }
    return createSupabaseAuthService(sharedSupabaseClient)
  }, [authServiceOverride, sharedSupabaseClient])

  const acquisitionsService = useMemo(() => {
    if (acquisitionsServiceOverride !== undefined) {
      return acquisitionsServiceOverride
    }
    if (!sharedSupabaseClient) {
      return null
    }
    return createSupabaseAcquisitionsService(sharedSupabaseClient)
  }, [acquisitionsServiceOverride, sharedSupabaseClient])

  const inventoryService = useMemo(() => {
    if (inventoryServiceOverride !== undefined) {
      return inventoryServiceOverride
    }
    if (!sharedSupabaseClient) {
      return null
    }
    return createSupabaseInventoryService(sharedSupabaseClient)
  }, [inventoryServiceOverride, sharedSupabaseClient])

  const financeService = useMemo(() => {
    if (financeServiceOverride !== undefined) {
      return financeServiceOverride
    }
    if (!sharedSupabaseClient) {
      return null
    }
    return createSupabaseFinanceService(sharedSupabaseClient)
  }, [financeServiceOverride, sharedSupabaseClient])

  const configurationIssue =
    configurationIssueOverride !== undefined
      ? configurationIssueOverride
      : config.configurationIssue

  const theme = useTheme()
  const auth = useAuth(authService, configurationIssue)
  const authSignOut = auth.signOut
  const [activeSection, setActiveSection] = useState<NavSectionId>('inicio')
  const [acquisitionsViewKey, setAcquisitionsViewKey] = useState(0)
  const [acquisitionsInitialView, setAcquisitionsInitialView] = useState<'list' | 'create'>('list')
  const [recoveredDetail, setRecoveredDetail] = useState<{
    readonly acquisitionId: string
    readonly banner: string | null
  } | null>(null)
  const [returnToInventoryItemId, setReturnToInventoryItemId] = useState<string | null>(null)
  const [returnAcqToFinance, setReturnAcqToFinance] = useState(false)
  const [returnItemToFinance, setReturnItemToFinance] = useState(false)
  const [selectedObligationId, setSelectedObligationId] = useState<string | null>(null)
  const [autoReconciling, setAutoReconciling] = useState(false)
  const [reloadReconcileFeedback, setReloadReconcileFeedback] = useState<{
    readonly kind: 'status' | 'error'
    readonly message: string
  } | null>(null)
  const handledReloadKeyRef = useRef<string | null>(null)

  const [inventoryQuery, setInventoryQuery] = useState<InventoryQuery>(DEFAULT_INVENTORY_QUERY)
  const [selectedInventoryItemId, setSelectedInventoryItemId] = useState<string | null>(null)
  const [selectedInventoryItemBanner, setSelectedInventoryItemBanner] = useState<string | null>(null)
  const [inventoryAutoReconciling, setInventoryAutoReconciling] = useState(false)
  const [inventoryReconcileFeedback, setInventoryReconcileFeedback] = useState<{
    readonly kind: 'status' | 'error'
    readonly message: string
  } | null>(null)
  const handledPriceReloadKeyRef = useRef<string | null>(null)
  const handledTechnicalReloadKeyRef = useRef<string | null>(null)

  const authenticatedUserId = auth.state.status === 'authenticated' ? auth.state.user.id : null
  const authenticatedCompanyId =
    auth.state.status === 'authenticated' ? auth.state.company.companyId : null

  // Limpa marcadores opacos sempre que não houver sessão autorizada ativa (logout/expiração/visitante).
  useEffect(() => {
    if (
      auth.state.status === 'unauthenticated' ||
      auth.state.status === 'unauthorized_no_company'
    ) {
      handledReloadKeyRef.current = null
      handledPriceReloadKeyRef.current = null
      handledTechnicalReloadKeyRef.current = null
      clearAllPendingCommandMarkers()
      clearAllPendingPriceChangeMarkers()
      clearAllPendingTechnicalEventMarkers()
      clearAllPendingFinanceCommandMarkers()
      resetAllPendingFinanceControllers()
    }
  }, [auth.state.status])

  // Reconcilia no máximo UMA VEZ por (usuário, empresa, chave) após recarga da página.
  // Não depende do objeto `auth` (recriado a cada render) e nunca entra em loop sob falha de rede.
  useEffect(() => {
    if (!authenticatedUserId || !authenticatedCompanyId || !acquisitionsService?.checkIdempotentCommandResult) {
      return
    }

    const marker = loadPendingCommandMarker(authenticatedUserId, authenticatedCompanyId)
    if (!marker) {
      return
    }

    const attemptKey = `${authenticatedUserId}:${authenticatedCompanyId}:${marker.commandType}:${marker.idempotencyKey}`
    if (handledReloadKeyRef.current === attemptKey) {
      return
    }

    let active = true
    async function reconcileOnceOnLoad() {
      const promise = executeReloadReconcileOnce(
        acquisitionsService!,
        attemptKey,
        authenticatedCompanyId!,
        marker!.commandType,
        marker!.idempotencyKey,
      )

      // Sinaliza verificação em curso somente após agendar a chamada (sem setState síncrono no corpo do effect).
      await Promise.resolve()
      if (!active) {
        return
      }
      setAutoReconciling(true)
      setActiveSection('aquisicoes')

      const checkRes = await promise
      if (!active) {
        return
      }

      handledReloadKeyRef.current = attemptKey
      setAutoReconciling(false)

      if (!checkRes.ok) {
        if (checkRes.code === 'session_expired') {
          clearAllPendingCommandMarkers()
          await authSignOut()
          return
        }
        // Falha de rede persistente: mantém marcador e trava, sem disparar novas consultas automáticas.
        setRecoveredDetail(null)
        setReloadReconcileFeedback({
          kind: 'error',
          message: checkRes.message,
        })
        setAcquisitionsInitialView('list')
        setAcquisitionsViewKey((prev) => prev + 1)
        setActiveSection('aquisicoes')
        return
      }

      if (checkRes.data.status === 'completed') {
        clearPendingCommandMarker(authenticatedUserId!, authenticatedCompanyId!)
        const banner =
          checkRes.data.commandType === 'create_acquisition_with_items'
            ? 'Confirmação anterior recuperada após recarga: a aquisição já havia sido gravada no banco (sem duplicação).'
            : 'Alocação inicial anterior recuperada após recarga: já havia sido confirmada no banco.'
        setReloadReconcileFeedback(null)
        setRecoveredDetail({
          acquisitionId: checkRes.data.result.acquisitionId,
          banner,
        })
        setAcquisitionsInitialView('list')
        setAcquisitionsViewKey((prev) => prev + 1)
        setActiveSection('aquisicoes')
        return
      }

      if (checkRes.data.status === 'abandoned') {
        clearPendingCommandMarker(authenticatedUserId!, authenticatedCompanyId!)
        setRecoveredDetail(null)
        setReloadReconcileFeedback({
          kind: 'status',
          message:
            'A tentativa anterior já estava cancelada definitivamente no servidor. Você pode iniciar novas operações normalmente.',
        })
        setAcquisitionsInitialView('list')
        setAcquisitionsViewKey((prev) => prev + 1)
        setActiveSection('aquisicoes')
        return
      }

      // 'in_progress' ou 'not_found': NÃO limpa marcador nem libera edição/nova compra.
      setRecoveredDetail(null)
      setReloadReconcileFeedback({
        kind: 'error',
        message:
          checkRes.data.status === 'in_progress'
            ? 'A confirmação anterior ainda está em processamento no servidor. Aguarde instantes e clique em "Verificar confirmação pendente".'
            : 'Nenhum recibo confirmado até o momento — a tentativa anterior pode estar atrasada. Verifique novamente ou cancele definitivamente a tentativa anterior no servidor.',
      })
      setAcquisitionsInitialView('list')
      setAcquisitionsViewKey((prev) => prev + 1)
      setActiveSection('aquisicoes')
    }

    void reconcileOnceOnLoad()
    return () => {
      active = false
    }
  }, [acquisitionsService, authSignOut, authenticatedCompanyId, authenticatedUserId])

  // Reconcilia no máximo UMA VEZ por (usuário, empresa, chave) alteração de preço pendente após recarga.
  useEffect(() => {
    if (!authenticatedUserId || !authenticatedCompanyId || !inventoryService) {
      return
    }
    // Se houver pendência da EST-01 ativa ao mesmo tempo, não disputa o foco inicial.
    if (loadPendingCommandMarker(authenticatedUserId, authenticatedCompanyId)) {
      return
    }

    const marker = loadPendingPriceChangeMarker(authenticatedUserId, authenticatedCompanyId)
    if (!marker) {
      return
    }

    const attemptKey = `${authenticatedUserId}:${authenticatedCompanyId}:${marker.idempotencyKey}`
    if (handledPriceReloadKeyRef.current === attemptKey) {
      return
    }

    let active = true
    async function reconcilePriceOnceOnLoad() {
      const promise = executeReloadPriceReconcileOnce(
        inventoryService!,
        attemptKey,
        authenticatedCompanyId!,
        marker!.idempotencyKey,
      )

      await Promise.resolve()
      if (!active) {
        return
      }
      setInventoryAutoReconciling(true)
      setActiveSection('estoque')

      const checkRes = await promise
      if (!active) {
        return
      }

      handledPriceReloadKeyRef.current = attemptKey
      setInventoryAutoReconciling(false)

      if (!checkRes.ok) {
        if (checkRes.code === 'session_expired') {
          clearAllPendingCommandMarkers()
          clearAllPendingPriceChangeMarkers()
          await authSignOut()
          return
        }
        setSelectedInventoryItemId(null)
        setSelectedInventoryItemBanner(null)
        setInventoryReconcileFeedback({
          kind: 'error',
          message: checkRes.message,
        })
        setActiveSection('estoque')
        return
      }

      if (checkRes.data.status === 'completed') {
        clearPendingPriceChangeMarker(authenticatedUserId!, authenticatedCompanyId!)
        setInventoryReconcileFeedback(null)
        setSelectedInventoryItemId(checkRes.data.result.itemId)
        setSelectedInventoryItemBanner(
          'Alteração de preço anterior recuperada após recarga: já havia sido confirmada no banco (sem duplicação).',
        )
        setActiveSection('estoque')
        return
      }

      if (checkRes.data.status === 'abandoned') {
        clearPendingPriceChangeMarker(authenticatedUserId!, authenticatedCompanyId!)
        setSelectedInventoryItemId(null)
        setSelectedInventoryItemBanner(null)
        setInventoryReconcileFeedback({
          kind: 'status',
          message:
            'A tentativa anterior de alteração de preço já estava cancelada definitivamente no servidor.',
        })
        setActiveSection('estoque')
        return
      }

      setSelectedInventoryItemId(null)
      setSelectedInventoryItemBanner(null)
      setInventoryReconcileFeedback({
        kind: 'error',
        message:
          checkRes.data.status === 'in_progress'
            ? 'A alteração de preço anterior ainda está em processamento no servidor. Aguarde instantes e clique em "Verificar alteração pendente".'
            : 'Nenhum recibo confirmado até o momento — a tentativa anterior pode estar atrasada. Verifique novamente ou cancele definitivamente no servidor.',
      })
      setActiveSection('estoque')
    }

    void reconcilePriceOnceOnLoad()
    return () => {
      active = false
    }
  }, [authSignOut, authenticatedCompanyId, authenticatedUserId, inventoryService])

  // Reconcilia no máximo UMA VEZ por (usuário, empresa, chave) registro técnico pendente após recarga (EST-03).
  useEffect(() => {
    if (
      !authenticatedUserId ||
      !authenticatedCompanyId ||
      !inventoryService?.checkTechnicalEvent
    ) {
      return
    }
    if (
      loadPendingCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingPriceChangeMarker(authenticatedUserId, authenticatedCompanyId)
    ) {
      return
    }

    const marker = loadPendingTechnicalEventMarker(authenticatedUserId, authenticatedCompanyId)
    if (!marker) {
      return
    }

    const attemptKey = `${authenticatedUserId}:${authenticatedCompanyId}:${marker.idempotencyKey}`
    if (handledTechnicalReloadKeyRef.current === attemptKey) {
      return
    }

    let active = true
    async function reconcileTechnicalOnceOnLoad() {
      const promise = executeReloadTechnicalReconcileOnce(
        inventoryService!,
        attemptKey,
        authenticatedCompanyId!,
        marker!.idempotencyKey,
      )

      await Promise.resolve()
      if (!active) {
        return
      }
      setInventoryAutoReconciling(true)
      setActiveSection('estoque')

      const checkRes = await promise
      if (!active) {
        return
      }

      handledTechnicalReloadKeyRef.current = attemptKey
      setInventoryAutoReconciling(false)

      if (!checkRes.ok) {
        if (checkRes.code === 'session_expired') {
          clearAllPendingCommandMarkers()
          clearAllPendingPriceChangeMarkers()
          clearAllPendingTechnicalEventMarkers()
          await authSignOut()
          return
        }
        setSelectedInventoryItemId(null)
        setSelectedInventoryItemBanner(null)
        setInventoryReconcileFeedback({
          kind: 'error',
          message: checkRes.message,
        })
        setActiveSection('estoque')
        return
      }

      if (checkRes.data.status === 'completed') {
        clearPendingTechnicalEventMarker(authenticatedUserId!, authenticatedCompanyId!)
        setInventoryReconcileFeedback(null)
        setSelectedInventoryItemId(checkRes.data.result.itemId)
        setSelectedInventoryItemBanner(
          'Registro de inspeção/manutenção anterior recuperado após recarga: já havia sido confirmado no banco (sem duplicação).',
        )
        setActiveSection('estoque')
        return
      }

      if (checkRes.data.status === 'abandoned') {
        clearPendingTechnicalEventMarker(authenticatedUserId!, authenticatedCompanyId!)
        setSelectedInventoryItemId(null)
        setSelectedInventoryItemBanner(null)
        setInventoryReconcileFeedback({
          kind: 'status',
          message:
            'A tentativa anterior de registro técnico já estava cancelada definitivamente no servidor.',
        })
        setActiveSection('estoque')
        return
      }

      setSelectedInventoryItemId(null)
      setSelectedInventoryItemBanner(null)
      setInventoryReconcileFeedback({
        kind: 'error',
        message:
          checkRes.data.status === 'in_progress'
            ? 'O registro técnico anterior ainda está em processamento no servidor. Aguarde instantes e clique em "Verificar registro pendente".'
            : 'Nenhum recibo confirmado até o momento — a tentativa anterior pode estar atrasada. Verifique novamente ou cancele definitivamente no servidor.',
      })
      setActiveSection('estoque')
    }

    void reconcileTechnicalOnceOnLoad()
    return () => {
      active = false
    }
  }, [authSignOut, authenticatedCompanyId, authenticatedUserId, inventoryService])

  const handleOpenNewAcquisition = useCallback(() => {
    setRecoveredDetail(null)
    setReturnToInventoryItemId(null)
    setReturnAcqToFinance(false)
    setReloadReconcileFeedback(null)
    setAcquisitionsInitialView('create')
    setAcquisitionsViewKey((prev) => prev + 1)
    setActiveSection('aquisicoes')
  }, [])

  const handleSelectNavSection = useCallback((sectionId: NavSectionId) => {
    if (sectionId === 'aquisicoes') {
      setRecoveredDetail(null)
      setReturnToInventoryItemId(null)
      setReturnAcqToFinance(false)
      setReloadReconcileFeedback(null)
      setAcquisitionsInitialView('list')
      setAcquisitionsViewKey((prev) => prev + 1)
    }
    if (sectionId === 'estoque') {
      setSelectedInventoryItemId(null)
      setSelectedInventoryItemBanner(null)
      setReturnItemToFinance(false)
      setInventoryReconcileFeedback(null)
    }
    if (sectionId === 'financeiro') {
      setSelectedObligationId(null)
    }
    setActiveSection(sectionId)
  }, [])

  const handleOpenOriginAcquisitionFromInventory = useCallback(
    (acquisitionId: string) => {
      setReturnToInventoryItemId(selectedInventoryItemId)
      setReturnAcqToFinance(false)
      setRecoveredDetail({ acquisitionId, banner: null })
      setReloadReconcileFeedback(null)
      setAcquisitionsInitialView('list')
      setAcquisitionsViewKey((prev) => prev + 1)
      setActiveSection('aquisicoes')
    },
    [selectedInventoryItemId],
  )

  const handleOpenOriginAcquisitionFromFinance = useCallback((acquisitionId: string) => {
    setReturnToInventoryItemId(null)
    setReturnAcqToFinance(true)
    setRecoveredDetail({ acquisitionId, banner: null })
    setReloadReconcileFeedback(null)
    setAcquisitionsInitialView('list')
    setAcquisitionsViewKey((prev) => prev + 1)
    setActiveSection('aquisicoes')
  }, [])

  const handleReturnFromOriginAcquisition = useCallback(() => {
    if (returnAcqToFinance) {
      setReturnAcqToFinance(false)
      setRecoveredDetail(null)
      setActiveSection('financeiro')
      return
    }
    const targetItemId = returnToInventoryItemId
    setReturnToInventoryItemId(null)
    setRecoveredDetail(null)
    setSelectedInventoryItemId(targetItemId)
    setSelectedInventoryItemBanner(null)
    setActiveSection('estoque')
  }, [returnAcqToFinance, returnToInventoryItemId])

  const handleOpenOriginInventoryItemFromFinance = useCallback((itemId: string) => {
    setReturnItemToFinance(true)
    setSelectedInventoryItemId(itemId)
    setSelectedInventoryItemBanner(null)
    setInventoryReconcileFeedback(null)
    setActiveSection('estoque')
  }, [])

  const handleReturnFromOriginInventoryItem = useCallback(() => {
    setReturnItemToFinance(false)
    setSelectedInventoryItemId(null)
    setSelectedInventoryItemBanner(null)
    setActiveSection('financeiro')
  }, [])

  const handleOpenObligationFromAcquisition = useCallback((obligationId: string) => {
    setSelectedObligationId(obligationId)
    setActiveSection('financeiro')
  }, [])

  const handleSignOut = useCallback(async () => {
    handledReloadKeyRef.current = null
    handledPriceReloadKeyRef.current = null
    handledTechnicalReloadKeyRef.current = null
    clearAllPendingCommandMarkers()
    clearAllPendingPriceChangeMarkers()
    clearAllPendingTechnicalEventMarkers()
    clearAllPendingFinanceCommandMarkers()
    resetAllPendingFinanceControllers()
    setRecoveredDetail(null)
    setReturnToInventoryItemId(null)
    setReturnAcqToFinance(false)
    setReturnItemToFinance(false)
    setSelectedObligationId(null)
    setReloadReconcileFeedback(null)
    setAutoReconciling(false)
    setInventoryQuery(DEFAULT_INVENTORY_QUERY)
    setSelectedInventoryItemId(null)
    setSelectedInventoryItemBanner(null)
    setInventoryReconcileFeedback(null)
    setInventoryAutoReconciling(false)
    await authSignOut()
  }, [authSignOut])

  const handleSessionExpired = useCallback(() => {
    void handleSignOut()
  }, [handleSignOut])

  if (auth.state.status !== 'authenticated') {
    return (
      <AuthScreen
        appName={config.appName}
        authState={auth.state}
        theme={theme}
        onSignIn={auth.signIn}
        onRequestPasswordReset={auth.requestPasswordReset}
        onUpdatePassword={auth.updatePassword}
        onSignOut={handleSignOut}
        onRetryAccessCheck={auth.retryAccessCheck}
        onReturnToLogin={auth.returnToLogin}
      />
    )
  }

  const { company, user } = auth.state
  const activeNavItem = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0]!

  return (
    <div className="min-h-dvh bg-[var(--hm-bg)] text-[var(--hm-text)]">
      <a href="#conteudo-principal" className="hm-skip-link">
        Pular para o conteúdo principal
      </a>

      <div className="mx-auto flex min-h-dvh w-full max-w-[1440px] flex-col lg:flex-row">
        {/* Navegação lateral: PC e notebook */}
        <aside
          aria-label="Navegação lateral do aplicativo"
          className="hidden lg:flex lg:w-68 lg:shrink-0 lg:flex-col lg:border-r lg:border-[var(--hm-border)] lg:bg-[var(--hm-surface)]"
        >
          <div className="flex items-center gap-3 border-b border-[var(--hm-border)] px-6 py-5">
            <span
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--hm-action)] text-[var(--hm-action-text)]"
              aria-hidden="true"
            >
              <BrandChipIcon className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-base font-bold tracking-tight text-[var(--hm-text)]">
                {config.appName}
              </p>
              <p className="truncate text-xs text-[var(--hm-text-muted)]">{company.companyName}</p>
            </div>
          </div>

          <div className="px-4 pt-4">
            <button
              type="button"
              onClick={handleOpenNewAcquisition}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--hm-action)] px-3.5 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] transition-colors hover:bg-[var(--hm-action-hover)] cursor-pointer"
            >
              <PlusIcon className="h-4 w-4 shrink-0" />
              <span>Nova aquisição</span>
            </button>
          </div>

          <nav aria-label="Navegação principal" className="flex flex-1 flex-col gap-1.5 p-4">
            {NAV_ITEMS.map((item) => {
              const isCurrent = activeSection === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={() => handleSelectNavSection(item.id)}
                  className={[
                    'flex min-h-11 w-full items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-semibold transition-colors cursor-pointer',
                    isCurrent
                      ? 'bg-[var(--hm-action-soft)] text-[var(--hm-action-soft-text)] ring-1 ring-inset ring-[var(--hm-action-soft-border)]'
                      : 'text-[var(--hm-text-secondary)] hover:bg-[var(--hm-surface-subtle)] hover:text-[var(--hm-text)]',
                  ].join(' ')}
                >
                  {renderNavIcon(item.id)}
                  <span className="truncate">{item.label}</span>
                </button>
              )
            })}
          </nav>

          <div className="border-t border-[var(--hm-border)] p-4">
            <p className="truncate px-1 text-xs text-[var(--hm-text-muted)]" title={user.email}>
              {user.email}
            </p>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
            >
              <LogOutIcon className="h-4 w-4 shrink-0" />
              <span>Sair</span>
            </button>
          </div>
        </aside>

        {/* Coluna principal */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 border-b border-[var(--hm-border)] bg-[var(--hm-surface)]/95 backdrop-blur-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 sm:px-6 lg:px-8">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--hm-action)] text-[var(--hm-action-text)] lg:hidden"
                  aria-hidden="true"
                >
                  <BrandChipIcon className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-[var(--hm-text)] lg:hidden">
                    {company.companyName}
                  </p>
                  <p className="hidden text-sm font-semibold text-[var(--hm-text)] lg:block">
                    {activeNavItem.label}
                  </p>
                  <p className="truncate text-xs text-[var(--hm-text-secondary)]">
                    {activeNavItem.description}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="hm-surface-subtle hidden items-center rounded-full px-3 py-1 text-xs font-medium text-[var(--hm-text-secondary)] sm:inline-flex">
                  Tema: {formatResolvedThemeLabel(theme.resolvedTheme)}
                </span>
                <button
                  type="button"
                  onClick={handleOpenNewAcquisition}
                  className="inline-flex min-h-11 items-center justify-center gap-1 rounded-lg bg-[var(--hm-action)] px-3 py-2 text-xs font-semibold text-[var(--hm-action-text)] hover:bg-[var(--hm-action-hover)] lg:hidden cursor-pointer"
                >
                  <PlusIcon className="h-4 w-4 shrink-0" />
                  <span>Nova</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] lg:hidden cursor-pointer"
                >
                  <LogOutIcon className="h-4 w-4 shrink-0" />
                  <span>Sair</span>
                </button>
              </div>
            </div>
          </header>

          <main
            id="conteudo-principal"
            tabIndex={-1}
            className="flex-1 px-3 pt-5 pb-24 focus:outline-none sm:px-6 lg:px-8 lg:py-8"
          >
            {activeSection === 'inicio' ? (
              <div className="mx-auto flex max-w-5xl flex-col gap-5">
                <section
                  aria-labelledby="titulo-inicio"
                  className="hm-surface rounded-2xl p-5 sm:p-6 lg:p-7"
                >
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
                    <div className="flex flex-col gap-3 lg:col-span-7">
                      <h1
                        id="titulo-inicio"
                        className="text-2xl font-bold tracking-tight text-[var(--hm-text)] sm:text-3xl"
                      >
                        {company.companyName}
                      </h1>

                      <p className="max-w-xl text-sm leading-relaxed text-[var(--hm-text-secondary)] sm:text-base">
                        Sessão autenticada para <strong>{user.email}</strong>. Cadastre aquisições
                        de PC, kit, lote ou peça avulsa, consulte unidades no estoque real com
                        filtros e acompanhe o histórico auditável de preços anunciados.
                      </p>

                      <div className="flex flex-wrap gap-2.5 pt-1">
                        <button
                          type="button"
                          onClick={handleOpenNewAcquisition}
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] transition-colors hover:bg-[var(--hm-action-hover)] cursor-pointer"
                        >
                          <PlusIcon className="h-4 w-4 shrink-0" />
                          <span>Registrar aquisição</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSelectNavSection('estoque')}
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          <PackageIcon className="h-4 w-4 shrink-0" />
                          <span>Consultar estoque</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSelectNavSection('aquisicoes')}
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          <LayersIcon className="h-4 w-4 shrink-0" />
                          <span>Ver aquisições</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSelectNavSection('financeiro')}
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          <WalletIcon className="h-4 w-4 shrink-0" />
                          <span>Abrir financeiro</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveSection('aparencia')}
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          <SlidersIcon className="h-4 w-4 shrink-0" />
                          <span>Ajustar aparência</span>
                        </button>
                      </div>
                    </div>

                    <div className="hm-surface-subtle rounded-xl p-4 sm:p-5 lg:col-span-5">
                      <ThemeSelector
                        preference={theme.preference}
                        resolvedTheme={theme.resolvedTheme}
                        storageAvailable={theme.storageAvailable}
                        onChange={theme.setPreference}
                      />
                    </div>
                  </div>
                </section>

                <section
                  aria-labelledby="titulo-operacao-disponivel"
                  className="hm-surface rounded-2xl p-5 sm:p-6"
                >
                  <h2
                    id="titulo-operacao-disponivel"
                    className="text-base font-semibold text-[var(--hm-text)]"
                  >
                    Operações disponíveis nesta etapa (EST-01 a EST-03)
                  </h2>
                  <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-[var(--hm-text-secondary)]">
                    Os módulos de <strong>Aquisições</strong> e <strong>Estoque</strong> já operam
                    sobre o banco autorizado com cadastro de lotes, alocação inicial de custo em
                    centavos, busca e filtros combinados, totais físico/disponível separados, origem
                    navegável, histórico auditável de preço anunciado e registro de inspeções,
                    avarias, testes, manutenção e custos diretos pré-venda (D-05). Fotos privadas
                    (EST-04), pagamentos (FIN-01), alertas (ALT-01) e vendas/trocas (NEG) chegam nas
                    próximas etapas.
                  </p>
                </section>
              </div>
            ) : activeSection === 'estoque' ? (
              <InventorySection
                userId={user.id}
                companyId={company.companyId}
                service={inventoryService}
                query={inventoryQuery}
                onQueryChange={setInventoryQuery}
                selectedItemId={selectedInventoryItemId}
                selectedItemBanner={selectedInventoryItemBanner}
                onSelectItem={(itemId, banner) => {
                  setReturnItemToFinance(false)
                  setSelectedInventoryItemId(itemId)
                  setSelectedInventoryItemBanner(banner ?? null)
                }}
                onOpenAcquisition={handleOpenOriginAcquisitionFromInventory}
                detailBackLabel={returnItemToFinance ? 'Voltar ao financeiro' : undefined}
                onDetailBackOverride={
                  returnItemToFinance ? handleReturnFromOriginInventoryItem : undefined
                }
                autoReconciling={inventoryAutoReconciling}
                initialReconcileFeedback={inventoryReconcileFeedback}
                onSessionExpired={handleSessionExpired}
              />
            ) : activeSection === 'aquisicoes' ? (
              <AcquisitionsSection
                key={acquisitionsViewKey}
                userId={user.id}
                companyId={company.companyId}
                service={acquisitionsService}
                financeService={financeService}
                initialView={acquisitionsInitialView}
                initialDetail={recoveredDetail}
                detailBackLabel={
                  returnAcqToFinance
                    ? 'Voltar ao financeiro'
                    : returnToInventoryItemId !== null
                      ? 'Voltar ao item no estoque'
                      : undefined
                }
                onDetailBackOverride={
                  returnAcqToFinance || returnToInventoryItemId !== null
                    ? handleReturnFromOriginAcquisition
                    : undefined
                }
                onOpenObligation={handleOpenObligationFromAcquisition}
                autoReconciling={autoReconciling}
                initialReconcileFeedback={reloadReconcileFeedback}
                onSessionExpired={handleSessionExpired}
              />
            ) : activeSection === 'financeiro' ? (
              <FinanceSection
                userId={user.id}
                companyId={company.companyId}
                service={financeService}
                initialObligationId={selectedObligationId}
                onOpenAcquisition={handleOpenOriginAcquisitionFromFinance}
                onOpenInventoryItem={handleOpenOriginInventoryItemFromFinance}
                onSessionExpired={handleSessionExpired}
              />
            ) : (
              <div className="mx-auto flex max-w-3xl flex-col gap-5">
                <section
                  aria-labelledby="titulo-aparencia"
                  className="hm-surface flex flex-col gap-5 rounded-2xl p-5 sm:p-6"
                >
                  <div className="flex flex-col gap-1.5">
                    <h1
                      id="titulo-aparencia"
                      className="text-2xl font-bold tracking-tight text-[var(--hm-text)]"
                    >
                      Aparência
                    </h1>
                    <p className="text-sm leading-relaxed text-[var(--hm-text-secondary)]">
                      Acompanhe automaticamente o tema do aparelho ou escolha entre os modos claro e
                      escuro. Somente esta preferência visual é guardada neste navegador.
                    </p>
                  </div>

                  <div className="hm-surface-subtle rounded-xl p-4 sm:p-5">
                    <ThemeSelector
                      preference={theme.preference}
                      resolvedTheme={theme.resolvedTheme}
                      storageAvailable={theme.storageAvailable}
                      onChange={theme.setPreference}
                    />
                  </div>

                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="hm-surface-subtle rounded-xl p-4">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Preferência selecionada
                      </dt>
                      <dd className="mt-1 text-base font-bold text-[var(--hm-text)]">
                        {formatPreferenceLabel(theme.preference)}
                      </dd>
                    </div>
                    <div className="hm-surface-subtle rounded-xl p-4">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Exibição atual
                      </dt>
                      <dd className="mt-1 text-base font-bold text-[var(--hm-text)]">
                        {formatResolvedThemeLabel(theme.resolvedTheme)}
                      </dd>
                    </div>
                  </dl>
                </section>
              </div>
            )}
          </main>
        </div>
      </div>

      {/* Navegação inferior: celular e telas menores que lg (5 destinos em uma fileira a 320 px) */}
      <nav
        aria-label="Navegação inferior"
        className="hm-safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-[var(--hm-border)] bg-[var(--hm-surface)]/95 backdrop-blur-xs lg:hidden"
      >
        <div className="mx-auto grid max-w-lg grid-cols-5 gap-0.5 px-1 pt-1.5 sm:gap-1 sm:px-2">
          {NAV_ITEMS.map((item) => {
            const isCurrent = activeSection === item.id
            return (
              <button
                key={item.id}
                type="button"
                aria-current={isCurrent ? 'page' : undefined}
                onClick={() => handleSelectNavSection(item.id)}
                className={[
                  'flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 py-1.5 text-[10px] leading-tight font-semibold transition-colors sm:gap-1 sm:px-2 sm:text-xs cursor-pointer',
                  isCurrent
                    ? 'bg-[var(--hm-action-soft)] text-[var(--hm-action-soft-text)]'
                    : 'text-[var(--hm-text-secondary)] hover:bg-[var(--hm-surface-subtle)] hover:text-[var(--hm-text)]',
                ].join(' ')}
              >
                {renderNavIcon(item.id)}
                <span className="max-w-full truncate">{item.label}</span>
              </button>
            )
          })}
        </div>
      </nav>
    </div>
  )
}

export default App
