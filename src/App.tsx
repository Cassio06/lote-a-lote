import type { TodayReservationFilter } from './components/dashboard/todayReservations'
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  clearAllPendingCommandMarkers,
  clearPendingCommandMarker,
  loadPendingCommandMarker,
} from './acquisitions/pendingCommandStorage'
import type {
  AcquisitionsService,
  IdempotentCommandType,
  ReconciledCommandResult,
  ServiceResult,
} from './acquisitions/types'
import type {
  AnalyticsService,
  Bi02AnalyticsService,
  Bi03AnalyticsService,
  Bi04DashboardService,
  Bi04DrillDownLink,
  CompetenceMonthKey,
  MonthlyAnalyticsQuery,
} from './analytics'
import type { StockAlertsService } from './alerts'
import { loadPendingPeriodClosingCommandMarker } from './analytics/pendingPeriodClosingCommandStorage'
import { getAppConfig } from './app/config'
import { readDashboardDestination } from './app/dashboardNavigation'
import {
  MOBILE_NAV_ITEMS,
  MOBILE_MORE_ITEMS,
  NAV_GROUPS,
  NAV_ITEMS,
  NAV_TABS,
  navMenuIdOf,
  type NavSectionId,
} from './app/navigation'
import { SectionTabs } from './components/layout/SectionTabs'
import { SECTION_TABPANEL_ID, sectionTabId } from './components/layout/sectionTabIds'
import { createSupabaseAuthService } from './auth/supabaseAuthService'
import type { AuthService } from './auth/types'
import { useAuth } from './auth/useAuth'
import { AuthScreen } from './components/AuthScreen'
import {
  AlertTriangleIcon,
  BookmarkIcon,
  ChartIcon,
  HomeIcon,
  LayersIcon,
  LogOutIcon,
  PackageIcon,
  PlusIcon,
  ShoppingBagIcon,
  SwapIcon,
  UploadIcon,
  WalletIcon,
} from './components/Icons'
import { LogoMark } from './components/brand/LogoMark'
import {
  resetStockAlertsAppOpenEvaluations,
  useStockAlertsAppOpenEvaluation,
} from './components/alerts/useStockAlertsAppOpenEvaluation'
import type { StockAlertsViewState } from './components/alerts/StockAlertsSection'
import type { Bi03PerformanceViewState } from './components/analytics/acquisition-performance'
import type { OpenClosingChecklistTarget } from './components/analytics/MonthClosingChecklist'
import type { FinanceClosingDestination } from './components/finance/FinanceSection'
import { clearAllPendingPeriodClosingCommandMarkers } from './analytics/pendingPeriodClosingCommandStorage'
import { clearAllPendingDisposalMarkers } from './components/adjustments/pendingDisposalStorage'
import { clearSaleAdjustmentMarkers, hasPendingCommand, readPendingSections } from './app/pendingCommands'
import { resetSectionControllers, resetPeriodClosingControllers } from './app/resetSectionControllers'
import { AppErrorBoundary } from './app/AppErrorBoundary'
import { lazySection, loadSectionModule } from './app/lazySection'
import { SectionResources, SectionLoading } from './app/SectionResources'
import { useSectionService } from './app/useSectionService'
import { FiscalHomeNotice } from './components/dashboard/FiscalHomeNotice'
import { HomeIndicators, type HomeIndicatorTarget } from './components/dashboard/HomeIndicators'
import type { HomeStockFeed } from './components/dashboard/homeIndicatorsModel'
import { MeiHomeNotice } from './components/dashboard/MeiHomeNotice'
import { useIdleLogout } from './auth/useIdleLogout'
import type { DashboardViewState } from './components/dashboard/DashboardSection'
import type { HomeStock } from './components/dashboard/useHomeStock'
import type { ParseBrowserMigrationBatch } from './components/migration/migrationModel'
import { ITEM_CATEGORY_SUGGESTIONS } from './domain/acquisitions'
import { DEFAULT_INVENTORY_QUERY } from './domain/inventory'
import { withInventoryCategory } from './components/inventory/inventoryCategoryScope'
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
import type {
  InventoryQuery,
  InventoryResult,
  InventoryService,
  PriceChangeReconciliation,
  TechnicalEventReconciliation,
} from './inventory/types'
import { clearAllPendingFinanceCommandMarkers } from './finance/pendingFinanceCommandStorage'
import { createCashBoxesReader } from './finance/supabaseCashBoxes'
import { createFiscalRevenueReader } from './finance/supabaseFiscalRevenue'
import { createMeiObligationsReader } from './finance/supabaseMeiObligations'
import { createPayablesReader } from './finance/supabasePayables'
import { createWarrantyCostReportReader } from './sales/supabaseWarrantyCostReport'
import { createIncomeStatementReader } from './finance/supabaseIncomeStatement'
import type { AccountantPackageDeps } from './finance/accountantPackage'
import { createMonthlyEquityReader } from './finance/supabaseMonthlyEquity'
import type { FinanceService } from './finance/types'
import {
  clearAllPendingReservationCommandMarkers,
  loadPendingReservationCommandMarker,
} from './reservations/pendingReservationCommandStorage'
import type { ReservationsService } from './reservations/types'
import {
  clearAllPendingSaleCommandMarkers,
  loadPendingSaleCommandMarker,
} from './sales/pendingSaleCommandStorage'
import type { SalesService } from './sales/types'
import {
  clearAllPendingExchangeCommandMarkers,
  loadPendingExchangeCommandMarker,
} from './exchanges/pendingExchangeCommandStorage'
import type { ExchangesService } from './exchanges/types'
import { createAppSupabaseClient } from './lib/supabaseClient'
import { DocumentsContext } from './documents/documentsContext'
import { createDocumentsService } from './documents/documentsService'
import { clearAllPendingMigrationCommandMarkers, loadPendingMigrationCommandMarker } from './migration/pendingMigrationCommandStorage'
import { clearAllPendingOpeningCommandMarkers, loadPendingOpeningCommandMarker } from './migration/pendingOpeningCommandStorage'
import type { MigrationConfirmationService } from './migration/confirmationTypes'
import type { MigrationOpeningReviewService, MigrationOpeningService } from './migration/openingTypes'
import { ToastProvider } from './components/ui/Toast'

type AppClient = ReturnType<typeof createAppSupabaseClient>

const parseBrowserMigrationBatch: ParseBrowserMigrationBatch = async (...args) =>
  (await import('./migration/fileParser')).parseBrowserMigrationBatch(...args)

const loadAcquisitions = async (client: AppClient) =>
  (await loadSectionModule(() => import('./acquisitions/supabaseAcquisitionsService'))).createSupabaseAcquisitionsService(client)

const loadInventory = async (client: AppClient) =>
  (await loadSectionModule(() => import('./inventory/supabaseInventoryService'))).createSupabaseInventoryService(client)

const loadFinance = async (client: AppClient) =>
  (await loadSectionModule(() => import('./finance/supabaseFinanceService'))).createSupabaseFinanceService(client)

const loadReservations = async (client: AppClient, inventory: InventoryService | null) =>
  inventory ? (await loadSectionModule(() => import('./reservations/supabaseReservationsService'))).createSupabaseReservationsService(client, inventory) : null

const loadSales = async (client: AppClient, inventory: InventoryService | null) =>
  inventory ? (await loadSectionModule(() => import('./sales/supabaseSalesService'))).createSupabaseSalesService(client, inventory) : null

const loadExchanges = async (client: AppClient) =>
  (await loadSectionModule(() => import('./exchanges/supabaseExchangesService'))).createSupabaseExchangesService(client)

const loadMigrationConfirmation = async (client: AppClient) =>
  (await loadSectionModule(() => import('./migration/supabaseMigrationConfirmationService'))).createSupabaseMigrationConfirmationService(client)

const loadMigrationOpening = async (client: AppClient) =>
  (await loadSectionModule(() => import('./migration/supabaseMigrationOpeningReviewService'))).createSupabaseMigrationOpeningService(client, { includeMonthlyHistoryProof: true })

const loadAnalytics = async (client: AppClient) =>
  (await loadSectionModule(() => import('./analytics/supabaseAnalyticsService'))).createSupabaseAnalyticsService(client)

const loadBi02Analytics = async (client: AppClient) =>
  (await loadSectionModule(() => import('./analytics/supabaseBi02AnalyticsService'))).createSupabaseBi02AnalyticsService(client)

const loadBi03Analytics = async (client: AppClient) =>
  (await loadSectionModule(() => import('./analytics/supabaseBi03AnalyticsService'))).createSupabaseBi03AnalyticsService(client)

const loadStockAlerts = async (client: AppClient) =>
  (await loadSectionModule(() => import('./alerts/supabaseStockAlertsService'))).createSupabaseStockAlertsService(client)

const loadBi04Dashboard = async (client: AppClient) =>
  (await loadSectionModule(() => import('./analytics/supabaseBi04DashboardService'))).createSupabaseBi04DashboardService(client)

const HomeStockLoader = lazySection(() =>
  import('./app/HomeStockLoader').then((module) => ({ default: module.HomeStockLoader })),
)
const AcquisitionsSection = lazySection(() =>
  import('./components/acquisitions/AcquisitionsSection').then((module) => ({ default: module.AcquisitionsSection })),
)
const ExchangesSection = lazySection(() =>
  import('./components/exchanges/ExchangesSection').then((module) => ({ default: module.ExchangesSection })),
)
const FinanceSection = lazySection(() =>
  import('./components/finance/FinanceSection').then((module) => ({ default: module.FinanceSection })),
)
const InventorySection = lazySection(() =>
  import('./components/inventory/InventorySection').then((module) => ({ default: module.InventorySection })),
)
const ReservationsSection = lazySection(() =>
  import('./components/reservations/ReservationsSection').then((module) => ({ default: module.ReservationsSection })),
)
const SalesSection = lazySection(() =>
  import('./components/sales/SalesSection').then((module) => ({ default: module.SalesSection })),
)
const StockAlertsSection = lazySection(() =>
  import('./components/alerts/StockAlertsSection').then((module) => ({ default: module.StockAlertsSection })),
)
const AnalyticsScreen = lazySection(() =>
  import('./components/analytics/AnalyticsScreen').then((module) => ({ default: module.AnalyticsScreen })),
)
const DashboardSection = lazySection(() =>
  import('./components/dashboard/DashboardSection').then((module) => ({ default: module.DashboardSection })),
)
const MigrationSection = lazySection(() =>
  import('./components/migration/MigrationSection').then((module) => ({ default: module.MigrationSection })),
)

export interface AppProps {
  readonly authServiceOverride?: AuthService | null
  readonly acquisitionsServiceOverride?: AcquisitionsService | null
  readonly inventoryServiceOverride?: InventoryService | null
  readonly financeServiceOverride?: FinanceService | null
  readonly reservationsServiceOverride?: ReservationsService | null
  readonly salesServiceOverride?: SalesService | null
  readonly exchangesServiceOverride?: ExchangesService | null
  readonly migrationConfirmationServiceOverride?: MigrationConfirmationService | null
  readonly migrationOpeningReviewServiceOverride?: MigrationOpeningReviewService | MigrationOpeningService | null
  readonly analyticsServiceOverride?: AnalyticsService | null
  readonly rankingsServiceOverride?: Bi02AnalyticsService | null
  readonly performanceServiceOverride?: Bi03AnalyticsService | null
  readonly stockAlertsServiceOverride?: StockAlertsService | null
  readonly dashboardServiceOverride?: Bi04DashboardService | null
  readonly parseBrowserMigrationBatchOverride?: ParseBrowserMigrationBatch | null
  readonly configurationIssueOverride?: string | null
}

const SESSION_EXPIRED_NOTICE = 'Sua sessão expirou. Entre novamente para continuar.'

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
  if (id === 'reservas') {
    return <BookmarkIcon className={iconClass} />
  }
  if (id === 'vendas') {
    return <ShoppingBagIcon className={iconClass} />
  }
  if (id === 'trocas') {
    return <SwapIcon className={iconClass} />
  }
  if (id === 'financeiro') {
    return <WalletIcon className={iconClass} />
  }
  if (id === 'inteligencia') {
    return <ChartIcon className={iconClass} />
  }
  if (id === 'alertas') {
    return <AlertTriangleIcon className={iconClass} />
  }
  if (id === 'importacao') {
    return <UploadIcon className={iconClass} />
  }
  return null
}

function sameAlertsView(a: StockAlertsViewState, b: StockAlertsViewState): boolean {
  return (
    a.view === b.view && a.status === b.status && a.band === b.band && a.category === b.category && a.page === b.page
  )
}

/** Texto do contador de alertas para leitores de tela e rótulos: só quando há fila para tratar. */
function alertsQueueLabel(count: number | null): string | null {
  if (count === null || count <= 0) return null
  return count === 1 ? '1 aviso na fila' : `${count} avisos na fila`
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

export function App(props: AppProps = {}) {
  return (
    <AppErrorBoundary>
      <ToastProvider>
        <AppContent {...props} />
      </ToastProvider>
    </AppErrorBoundary>
  )
}

function AppContent({
  authServiceOverride,
  acquisitionsServiceOverride,
  inventoryServiceOverride,
  financeServiceOverride,
  reservationsServiceOverride,
  salesServiceOverride,
  exchangesServiceOverride,
  migrationConfirmationServiceOverride,
  migrationOpeningReviewServiceOverride,
  analyticsServiceOverride,
  rankingsServiceOverride,
  performanceServiceOverride,
  stockAlertsServiceOverride,
  dashboardServiceOverride,
  parseBrowserMigrationBatchOverride,
  configurationIssueOverride,
}: AppProps) {
  const config = useMemo(() => getAppConfig(), [])

  const sharedSupabaseClient = useMemo(() => {
    if (!config.supabase) {
      return null
    }
    if (
      authServiceOverride !== undefined &&
      acquisitionsServiceOverride !== undefined &&
      inventoryServiceOverride !== undefined &&
      financeServiceOverride !== undefined &&
      reservationsServiceOverride !== undefined &&
      salesServiceOverride !== undefined &&
      exchangesServiceOverride !== undefined &&
      migrationConfirmationServiceOverride !== undefined &&
      migrationOpeningReviewServiceOverride !== undefined &&
      analyticsServiceOverride !== undefined &&
      rankingsServiceOverride !== undefined &&
      performanceServiceOverride !== undefined &&
      stockAlertsServiceOverride !== undefined &&
      dashboardServiceOverride !== undefined
    ) {
      return null
    }
    return createAppSupabaseClient(config.supabase)
  }, [
    acquisitionsServiceOverride,
    analyticsServiceOverride,
    authServiceOverride,
    config.supabase,
    dashboardServiceOverride,
    exchangesServiceOverride,
    financeServiceOverride,
    inventoryServiceOverride,
    migrationConfirmationServiceOverride,
    migrationOpeningReviewServiceOverride,
    performanceServiceOverride,
    rankingsServiceOverride,
    reservationsServiceOverride,
    salesServiceOverride,
    stockAlertsServiceOverride,
  ])

  const documentsService = useMemo(() => sharedSupabaseClient && config.supabase
    ? createDocumentsService(sharedSupabaseClient, config.supabase)
    : null, [sharedSupabaseClient, config.supabase])

  const authService = useMemo(() => {
    if (authServiceOverride !== undefined) {
      return authServiceOverride
    }
    if (!sharedSupabaseClient) {
      return null
    }
    return createSupabaseAuthService(sharedSupabaseClient)
  }, [authServiceOverride, sharedSupabaseClient])

  const configurationIssue =
    configurationIssueOverride !== undefined
      ? configurationIssueOverride
      : config.configurationIssue

  const auth = useAuth(authService, configurationIssue)
  const authSignOut = auth.signOut
  const [signingOut, setSigningOut] = useState(false)
  const signingOutRef = useRef(false)
  const [activeSection, setActiveSection] = useState<NavSectionId>('inicio')
  const [focusFiscalLimit, setFocusFiscalLimit] = useState(false)
  const [stockFeed, setStockFeed] = useState<HomeStockFeed>()
  const [confirmedOpeningCash, setConfirmedOpeningCash] = useState<{
    scope: string
    service: Bi04DashboardService
  } | null>(null)
  const [focusMeiObligations, setFocusMeiObligations] = useState(false)
  const [financeClosingDestination, setFinanceClosingDestination] = useState<FinanceClosingDestination>()
  const mainRef = useRef<HTMLElement>(null)
  const focusAfterDashboardLink = useRef(false)
  const [dashboardView, setDashboardView] = useState<DashboardViewState | null>(null)
  const [dashboardDestination, setDashboardDestination] = useState<{
    readonly scope: string
    readonly link: Bi04DrillDownLink
  } | null>(null)
  const [migrationSessionNonce, setMigrationSessionNonce] = useState(0)
  const [acquisitionsViewKey, setAcquisitionsViewKey] = useState(0)
  const [acquisitionsInitialView, setAcquisitionsInitialView] = useState<'list' | 'create'>('list')
  const [recoveredDetail, setRecoveredDetail] = useState<{
    readonly acquisitionId: string
    readonly banner: string | null
  } | null>(null)
  const [returnAcqOrigin, setReturnAcqOrigin] = useState<
    | null
    | { readonly kind: 'financeiro' }
    | { readonly kind: 'reservas' }
    | { readonly kind: 'vendas'; readonly saleId: string | null }
    | { readonly kind: 'trocas'; readonly exchangeId: string | null }
    | { readonly kind: 'estoque'; readonly itemId: string | null }
    | { readonly kind: 'inteligencia'; readonly fromPerformance?: boolean }
  >(null)
  const [returnItemOrigin, setReturnItemOrigin] = useState<
    | null
    | { readonly kind: 'financeiro' }
    | { readonly kind: 'reservas' }
    | { readonly kind: 'vendas'; readonly saleId: string | null }
    | { readonly kind: 'trocas'; readonly exchangeId: string | null }
    | { readonly kind: 'inteligencia' }
    | { readonly kind: 'alertas' }
  >(null)
  const [selectedObligationId, setSelectedObligationId] = useState<string | null>(null)
  const [reservationsInitialFilter, setReservationsInitialFilter] = useState<TodayReservationFilter>()
  const [reservationsInitialId, setReservationsInitialId] = useState<string | null>(null)
  const [reservationsInitialItemIds, setReservationsInitialItemIds] = useState<
    readonly string[] | undefined
  >(undefined)
  const [reservationsInitialView, setReservationsInitialView] = useState<
    'list' | 'create' | undefined
  >(undefined)
  const [reservationsReturnOrigin, setReservationsReturnOrigin] = useState<
    | null
    | { readonly kind: 'financeiro' }
    | { readonly kind: 'vendas' }
    | { readonly kind: 'estoque'; readonly itemId: string }
  >(null)
  const [salesInitialId, setSalesInitialId] = useState<string | null>(null)
  const [salesInitialItemIds, setSalesInitialItemIds] = useState<readonly string[] | undefined>(
    undefined,
  )
  const [salesInitialReservationId, setSalesInitialReservationId] = useState<string | null>(null)
  const [salesInitialView, setSalesInitialView] = useState<
    'list' | 'create_direct' | 'convert_reservation' | undefined
  >(undefined)
  const [salesReturnOrigin, setSalesReturnOrigin] = useState<
    | null
    | { readonly kind: 'financeiro' }
    | { readonly kind: 'reservas'; readonly reservationId: string }
    | { readonly kind: 'trocas'; readonly exchangeId: string | null }
    | { readonly kind: 'estoque'; readonly itemId: string }
    | { readonly kind: 'inteligencia' }
  >(null)
  const [exchangesInitialId, setExchangesInitialId] = useState<string | null>(null)
  const [exchangesInitialDeliveredItemIds, setExchangesInitialDeliveredItemIds] = useState<
    readonly string[] | undefined
  >(undefined)
  const [exchangesInitialView, setExchangesInitialView] = useState<'list' | 'create' | undefined>(
    undefined,
  )
  const [exchangesReturnOrigin, setExchangesReturnOrigin] = useState<
    | null
    | { readonly kind: 'financeiro' }
    | { readonly kind: 'vendas'; readonly saleId: string | null }
    | { readonly kind: 'estoque'; readonly itemId: string }
  >(null)
  const [analyticsView, setAnalyticsView] = useState<{
    readonly scope: string
    readonly query: MonthlyAnalyticsQuery
    readonly selectedMonth: CompetenceMonthKey | null
  } | null>(null)
  const [performanceView, setPerformanceView] = useState<Bi03PerformanceViewState | null>(null)
  const [openPerformanceOnMount, setOpenPerformanceOnMount] = useState(false)
  const [alertsView, setAlertsView] = useState<{
    readonly scope: string
    readonly view: StockAlertsViewState
  } | null>(null)
  const [autoReconciling, setAutoReconciling] = useState(false)
  const [reloadReconcileFeedback, setReloadReconcileFeedback] = useState<{
    readonly kind: 'status' | 'error'
    readonly message: string
  } | null>(null)
  const handledReloadKeyRef = useRef<string | null>(null)
  const handledReservationReloadKeyRef = useRef<string | null>(null)
  const handledSaleReloadKeyRef = useRef<string | null>(null)
  const handledExchangeReloadKeyRef = useRef<string | null>(null)
  const handledMigrationReloadKeyRef = useRef<string | null>(null)
  const handledOpeningReloadKeyRef = useRef<string | null>(null)
  const handledPeriodClosingReloadKeyRef = useRef<string | null>(null)
  const lastAuthenticatedScopeRef = useRef<string | null>(null)
  const activeSaleIdRef = useRef<string | null>(null)
  const activeExchangeIdRef = useRef<string | null>(null)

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

  const authenticatedUserId = !signingOut && auth.state.status === 'authenticated' ? auth.state.user.id : null
  const authenticatedCompanyId =
    !signingOut && auth.state.status === 'authenticated' ? auth.state.company.companyId : null
  const authenticatedScope =
    authenticatedUserId && authenticatedCompanyId
      ? `${authenticatedUserId}:${authenticatedCompanyId}`
      : null

  const pending = authenticatedUserId && authenticatedCompanyId
    ? readPendingSections(authenticatedUserId, authenticatedCompanyId)
    : null

  const acquisitionsResource = useSectionService(sharedSupabaseClient, acquisitionsServiceOverride,
    Boolean(authenticatedScope && (activeSection === 'aquisicoes' || pending?.acquisitions)), loadAcquisitions)
  const acquisitionsService = acquisitionsResource.value
  const inventoryResource = useSectionService(sharedSupabaseClient, inventoryServiceOverride,
    Boolean(authenticatedScope && (activeSection === 'estoque' || pending?.price || pending?.technical || pending?.reservations || pending?.sales || activeSection === 'inicio' || activeSection === 'reservas' || activeSection === 'vendas')), loadInventory)
  const inventoryService = inventoryResource.value
  const financeResource = useSectionService(sharedSupabaseClient, financeServiceOverride,
    Boolean(authenticatedScope && (activeSection === 'financeiro' || activeSection === 'aquisicoes')), loadFinance)
  const financeService = financeResource.value
  const queryFiscalRevenue = useMemo(() => {
    if (financeServiceOverride !== undefined) return financeServiceOverride?.queryFiscalRevenue
    return sharedSupabaseClient ? createFiscalRevenueReader(sharedSupabaseClient) : undefined
  }, [sharedSupabaseClient, financeServiceOverride])
  const queryCashBoxes = useMemo(() => {
    if (financeServiceOverride !== undefined) return financeServiceOverride?.queryCashBoxes
    return sharedSupabaseClient ? createCashBoxesReader(sharedSupabaseClient) : undefined
  }, [sharedSupabaseClient, financeServiceOverride])
  const queryMeiObligations = useMemo(() => {
    if (financeServiceOverride !== undefined) return financeServiceOverride?.queryMeiObligations
    return sharedSupabaseClient ? createMeiObligationsReader(sharedSupabaseClient) : undefined
  }, [sharedSupabaseClient, financeServiceOverride])
  const queryPayables = useMemo(() => {
    if (financeServiceOverride !== undefined) return financeServiceOverride?.queryPayables
    return sharedSupabaseClient ? createPayablesReader(sharedSupabaseClient) : undefined
  }, [sharedSupabaseClient, financeServiceOverride])
  const reservationsResource = useSectionService(sharedSupabaseClient, reservationsServiceOverride,
    Boolean(authenticatedScope && inventoryService && (activeSection === 'reservas' || pending?.reservations || activeSection === 'inicio')), loadReservations, inventoryService)
  const reservationsService = reservationsResource.value
  const salesResource = useSectionService(sharedSupabaseClient, salesServiceOverride,
    Boolean(authenticatedScope && inventoryService && (activeSection === 'vendas' || pending?.sales)), loadSales, inventoryService)
  const salesService = salesResource.value
  const exchangesResource = useSectionService(sharedSupabaseClient, exchangesServiceOverride,
    Boolean(authenticatedScope && (activeSection === 'trocas' || pending?.exchanges)), loadExchanges)
  const exchangesService = exchangesResource.value
  const migrationConfirmationResource = useSectionService(sharedSupabaseClient, migrationConfirmationServiceOverride,
    Boolean(authenticatedScope && (activeSection === 'importacao' || pending?.migration)), loadMigrationConfirmation)
  const migrationConfirmationService = migrationConfirmationResource.value
  const migrationOpeningResource = useSectionService(sharedSupabaseClient, migrationOpeningReviewServiceOverride,
    Boolean(authenticatedScope && (activeSection === 'importacao' || pending?.opening)), loadMigrationOpening)
  const migrationOpeningService = migrationOpeningResource.value
  const analyticsResource = useSectionService(sharedSupabaseClient, analyticsServiceOverride,
    Boolean(authenticatedScope && (activeSection === 'inteligencia' || pending?.periodClosing)), loadAnalytics)
  const analyticsService = analyticsResource.value
  const queryIncomeStatement = useMemo(
    () => sharedSupabaseClient ? createIncomeStatementReader(sharedSupabaseClient) : undefined,
    [sharedSupabaseClient],
  )
  const accountantPackageDeps = useMemo<AccountantPackageDeps | undefined>(() => {
    if (!financeService) return undefined
    return {
      financeService,
      queryIncomeStatement,
      documentsService,
      loadSalesService: async () => {
        if (salesServiceOverride !== undefined) return salesServiceOverride
        if (salesService) return salesService
        if (!sharedSupabaseClient) return null
        const inv =
          inventoryServiceOverride !== undefined
            ? inventoryServiceOverride
            : (inventoryService ?? (await loadInventory(sharedSupabaseClient)))
        return loadSales(sharedSupabaseClient, inv)
      },
      loadAcquisitionsService: async () => {
        if (acquisitionsServiceOverride !== undefined) return acquisitionsServiceOverride
        if (acquisitionsService) return acquisitionsService
        return sharedSupabaseClient ? loadAcquisitions(sharedSupabaseClient) : null
      },
      loadInventoryService: async () => {
        if (inventoryServiceOverride !== undefined) return inventoryServiceOverride
        if (inventoryService) return inventoryService
        return sharedSupabaseClient ? loadInventory(sharedSupabaseClient) : null
      },
    }
  }, [
    acquisitionsService,
    acquisitionsServiceOverride,
    documentsService,
    financeService,
    inventoryService,
    inventoryServiceOverride,
    queryIncomeStatement,
    salesService,
    salesServiceOverride,
    sharedSupabaseClient,
  ])
  const queryMonthlyEquity = useMemo(
    () => sharedSupabaseClient ? createMonthlyEquityReader(sharedSupabaseClient) : undefined,
    [sharedSupabaseClient],
  )
  const queryWarrantyCostReport = useMemo(
    () => sharedSupabaseClient ? createWarrantyCostReportReader(sharedSupabaseClient) : undefined,
    [sharedSupabaseClient],
  )
  const rankingsResource = useSectionService(sharedSupabaseClient, rankingsServiceOverride,
    Boolean(authenticatedScope && (activeSection === 'inteligencia')), loadBi02Analytics)
  const rankingsService = rankingsResource.value
  const performanceResource = useSectionService(sharedSupabaseClient, performanceServiceOverride,
    Boolean(authenticatedScope && (activeSection === 'inteligencia' || activeSection === 'aquisicoes')), loadBi03Analytics)
  const performanceService = performanceResource.value
  const stockAlertsResource = useSectionService(sharedSupabaseClient, stockAlertsServiceOverride,
    Boolean(authenticatedScope), loadStockAlerts)
  const stockAlertsService = stockAlertsResource.value
  const dashboardResource = useSectionService(sharedSupabaseClient, dashboardServiceOverride,
    Boolean(authenticatedScope && (activeSection === 'inicio')), loadBi04Dashboard)
  const dashboardService = dashboardResource.value

  const currentResources = {
    inicio: [dashboardResource, inventoryResource, reservationsResource],
    aquisicoes: [acquisitionsResource, financeResource],
    estoque: [inventoryResource],
    financeiro: [financeResource],
    reservas: [inventoryResource, reservationsResource],
    vendas: [inventoryResource, salesResource],
    trocas: [exchangesResource],
    importacao: [migrationConfirmationResource, migrationOpeningResource],
    inteligencia: [analyticsResource, rankingsResource, performanceResource],
    alertas: [stockAlertsResource],
  }[activeSection]
  const activeMenuId = navMenuIdOf(activeSection)
  const activeTabs = NAV_TABS[activeMenuId]

  const hadAuthenticatedSession = useRef(false)
  useEffect(() => {
    if (authenticatedScope) hadAuthenticatedSession.current = true
  }, [authenticatedScope])

  // Limpa marcadores opacos sempre que não houver sessão autorizada ativa (logout/expiração/visitante).
  useEffect(() => {
    if (
      auth.state.status === 'unauthenticated' ||
      auth.state.status === 'unauthorized_no_company'
    ) {
      handledReloadKeyRef.current = null
      handledPriceReloadKeyRef.current = null
      handledTechnicalReloadKeyRef.current = null
      handledReservationReloadKeyRef.current = null
      handledSaleReloadKeyRef.current = null
      handledExchangeReloadKeyRef.current = null
      handledMigrationReloadKeyRef.current = null
      handledOpeningReloadKeyRef.current = null
      handledPeriodClosingReloadKeyRef.current = null
      lastAuthenticatedScopeRef.current = null
      activeSaleIdRef.current = null
      activeExchangeIdRef.current = null
      clearAllPendingCommandMarkers()
      clearAllPendingPriceChangeMarkers()
      clearAllPendingTechnicalEventMarkers()
      clearAllPendingFinanceCommandMarkers()
      clearAllPendingDisposalMarkers()
      clearSaleAdjustmentMarkers()
      if (hadAuthenticatedSession.current) {
        hadAuthenticatedSession.current = false
        void resetSectionControllers()
      }
      clearAllPendingReservationCommandMarkers()
      clearAllPendingSaleCommandMarkers()
      clearAllPendingExchangeCommandMarkers()
      clearAllPendingMigrationCommandMarkers()
      clearAllPendingOpeningCommandMarkers()
      clearAllPendingPeriodClosingCommandMarkers()
      // Sem sessão autorizada, a verificação de alertas recomeça do zero no próximo acesso.
      if (stockAlertsService) resetStockAlertsAppOpenEvaluations(stockAlertsService)
    }
  }, [auth.state.status, stockAlertsService])

  // Na troca direta de usuário ou empresa autenticados, descarta o estado de fechamento pendente anterior.
  useEffect(() => {
    if (!authenticatedScope) {
      return
    }
    if (
      lastAuthenticatedScopeRef.current !== null &&
      lastAuthenticatedScopeRef.current !== authenticatedScope
    ) {
      handledPeriodClosingReloadKeyRef.current = null
      clearAllPendingPeriodClosingCommandMarkers()
      void resetPeriodClosingControllers()
      // A verificação dos alertas pertence ao par usuário/empresa anterior; a do novo par começa limpa.
      if (stockAlertsService) resetStockAlertsAppOpenEvaluations(stockAlertsService)
    }
    lastAuthenticatedScopeRef.current = authenticatedScope
  }, [authenticatedScope, stockAlertsService])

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
          clearAllPendingPeriodClosingCommandMarkers()
          await authSignOut({ notice: SESSION_EXPIRED_NOTICE })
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
          clearAllPendingPeriodClosingCommandMarkers()
          await authSignOut({ notice: SESSION_EXPIRED_NOTICE })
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
          clearAllPendingPeriodClosingCommandMarkers()
          await authSignOut({ notice: SESSION_EXPIRED_NOTICE })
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

  // Se houver marcador pendente de reserva (NEG-01) após recarga, direciona uma vez para Reservas.
  useEffect(() => {
    if (!authenticatedUserId || !authenticatedCompanyId || !reservationsService) {
      return
    }
    if (
      loadPendingCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingPriceChangeMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingTechnicalEventMarker(authenticatedUserId, authenticatedCompanyId)
    ) {
      return
    }
    const marker = loadPendingReservationCommandMarker(authenticatedUserId, authenticatedCompanyId)
    if (!marker) {
      return
    }
    const attemptKey = `${authenticatedUserId}:${authenticatedCompanyId}:${marker.commandType}:${marker.idempotencyKey}`
    if (handledReservationReloadKeyRef.current === attemptKey) {
      return
    }
    handledReservationReloadKeyRef.current = attemptKey
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      setActiveSection('reservas')
    })
    return () => {
      active = false
    }
  }, [authenticatedCompanyId, authenticatedUserId, reservationsService])

  // Se houver marcador pendente de venda (NEG-02) após recarga, direciona uma vez para Vendas.
  useEffect(() => {
    if (!authenticatedUserId || !authenticatedCompanyId || !salesService) {
      return
    }
    if (
      loadPendingCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingPriceChangeMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingTechnicalEventMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingReservationCommandMarker(authenticatedUserId, authenticatedCompanyId)
    ) {
      return
    }
    const marker = loadPendingSaleCommandMarker(authenticatedUserId, authenticatedCompanyId)
    if (!marker) {
      return
    }
    const attemptKey = `${authenticatedUserId}:${authenticatedCompanyId}:${marker.commandType}:${marker.idempotencyKey}`
    if (handledSaleReloadKeyRef.current === attemptKey) {
      return
    }
    handledSaleReloadKeyRef.current = attemptKey
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      setActiveSection('vendas')
    })
    return () => {
      active = false
    }
  }, [authenticatedCompanyId, authenticatedUserId, salesService])

  // Se houver marcador pendente de troca (NEG-03) após recarga, direciona uma vez para Trocas.
  useEffect(() => {
    if (!authenticatedUserId || !authenticatedCompanyId || !exchangesService) {
      return
    }
    if (
      loadPendingCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingPriceChangeMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingTechnicalEventMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingReservationCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingSaleCommandMarker(authenticatedUserId, authenticatedCompanyId)
    ) {
      return
    }
    const marker = loadPendingExchangeCommandMarker(authenticatedUserId, authenticatedCompanyId)
    if (!marker) {
      return
    }
    const attemptKey = `${authenticatedUserId}:${authenticatedCompanyId}:${marker.commandType}:${marker.idempotencyKey}`
    if (handledExchangeReloadKeyRef.current === attemptKey) {
      return
    }
    handledExchangeReloadKeyRef.current = attemptKey
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      setActiveSection('trocas')
    })
    return () => {
      active = false
    }
  }, [authenticatedCompanyId, authenticatedUserId, exchangesService])

  // Se houver marcador pendente de migração (MIG-02) após recarga, direciona uma vez para Importar dados.
  useEffect(() => {
    if (!authenticatedUserId || !authenticatedCompanyId || !migrationConfirmationService) {
      return
    }
    if (
      loadPendingCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingPriceChangeMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingTechnicalEventMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingReservationCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingSaleCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingExchangeCommandMarker(authenticatedUserId, authenticatedCompanyId)
    ) {
      return
    }
    const marker = loadPendingMigrationCommandMarker(authenticatedUserId, authenticatedCompanyId)
    if (!marker) {
      return
    }
    const attemptKey = `${authenticatedUserId}:${authenticatedCompanyId}:${marker.commandType}:${marker.idempotencyKey}`
    if (handledMigrationReloadKeyRef.current === attemptKey) {
      return
    }
    handledMigrationReloadKeyRef.current = attemptKey
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      setActiveSection('importacao')
    })
    return () => {
      active = false
    }
  }, [authenticatedCompanyId, authenticatedUserId, migrationConfirmationService])

  // Se houver marcador pendente de abertura (MIG-03) após recarga, direciona uma vez para Importar dados.
  useEffect(() => {
    if (!authenticatedUserId || !authenticatedCompanyId || !migrationOpeningService) {
      return
    }
    if (
      loadPendingCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingPriceChangeMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingTechnicalEventMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingReservationCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingSaleCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingExchangeCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingMigrationCommandMarker(authenticatedUserId, authenticatedCompanyId)
    ) {
      return
    }
    const marker = loadPendingOpeningCommandMarker(authenticatedUserId, authenticatedCompanyId)
    if (!marker) {
      return
    }
    const attemptKey = `${authenticatedUserId}:${authenticatedCompanyId}:${marker.commandType}:${marker.idempotencyKey}`
    if (handledOpeningReloadKeyRef.current === attemptKey) {
      return
    }
    handledOpeningReloadKeyRef.current = attemptKey
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      setActiveSection('importacao')
    })
    return () => {
      active = false
    }
  }, [authenticatedCompanyId, authenticatedUserId, migrationOpeningService])

  // Se houver marcador pendente de fechamento mensal (BI-01) após recarga, direciona uma vez para Inteligência (sem reenviar).
  useEffect(() => {
    if (
      !authenticatedUserId ||
      !authenticatedCompanyId ||
      !analyticsService ||
      typeof analyticsService.reviewPeriodClosing !== 'function' ||
      typeof analyticsService.confirmPeriodClosing !== 'function'
    ) {
      return
    }
    if (
      loadPendingCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingPriceChangeMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingTechnicalEventMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingReservationCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingSaleCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingExchangeCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingMigrationCommandMarker(authenticatedUserId, authenticatedCompanyId) ||
      loadPendingOpeningCommandMarker(authenticatedUserId, authenticatedCompanyId)
    ) {
      return
    }
    const marker = loadPendingPeriodClosingCommandMarker(
      authenticatedUserId,
      authenticatedCompanyId,
    )
    if (!marker) {
      return
    }
    const attemptKey = `${authenticatedUserId}:${authenticatedCompanyId}:${marker.commandType}:${marker.idempotencyKey}`
    if (handledPeriodClosingReloadKeyRef.current === attemptKey) {
      return
    }
    handledPeriodClosingReloadKeyRef.current = attemptKey
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      setOpenPerformanceOnMount(false)
      setActiveSection('inteligencia')
    })
    return () => {
      active = false
    }
  }, [analyticsService, authenticatedCompanyId, authenticatedUserId])

  const handleOpenNewAcquisition = useCallback(() => {
    setRecoveredDetail(null)
    setReturnAcqOrigin(null)
    setReloadReconcileFeedback(null)
    setAcquisitionsInitialView('create')
    setAcquisitionsViewKey((prev) => prev + 1)
    setActiveSection('aquisicoes')
  }, [])

  useEffect(() => {
    if (auth.state.status !== 'authenticated' || signingOut) return
    function openFromKeyboard(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey || event.key.toLowerCase() !== 'a') return
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], dialog, [role="dialog"]'))) return
      if (!event.altKey && !(target instanceof HTMLElement && target.closest('#hm-sidebar'))) return
      event.preventDefault()
      handleOpenNewAcquisition()
    }
    window.addEventListener('keydown', openFromKeyboard)
    return () => window.removeEventListener('keydown', openFromKeyboard)
  }, [auth.state.status, handleOpenNewAcquisition, signingOut])

  const [stockRevision, setStockRevision] = useState(0)
  const refreshStock = useCallback(() => setStockRevision((revision) => revision + 1), [])

  const handleSelectNavSection = useCallback((sectionId: NavSectionId) => {
    setFinanceClosingDestination(undefined)
    setFocusFiscalLimit(false)
    setFocusMeiObligations(false)
    setDashboardDestination(null)
    setOpenPerformanceOnMount(false)
    if (sectionId === 'inicio') refreshStock()
    if (sectionId === 'aquisicoes') {
      setRecoveredDetail(null)
      setReturnAcqOrigin(null)
      setReloadReconcileFeedback(null)
      setAcquisitionsInitialView('list')
      setAcquisitionsViewKey((prev) => prev + 1)
    }
    if (sectionId === 'estoque') {
      setSelectedInventoryItemId(null)
      setSelectedInventoryItemBanner(null)
      setReturnItemOrigin(null)
      setInventoryReconcileFeedback(null)
    }
    if (sectionId === 'reservas') {
      setReservationsInitialFilter(undefined)
      setReservationsInitialId(null)
      setReservationsInitialItemIds(undefined)
      setReservationsInitialView(undefined)
      setReservationsReturnOrigin(null)
    }
    if (sectionId === 'vendas') {
      activeSaleIdRef.current = null
      setSalesInitialId(null)
      setSalesInitialItemIds(undefined)
      setSalesInitialReservationId(null)
      setSalesInitialView(undefined)
      setSalesReturnOrigin(null)
    }
    if (sectionId === 'trocas') {
      activeExchangeIdRef.current = null
      setExchangesInitialId(null)
      setExchangesInitialDeliveredItemIds(undefined)
      setExchangesInitialView(undefined)
      setExchangesReturnOrigin(null)
    }
    if (sectionId === 'financeiro') {
      setSelectedObligationId(null)
    }
    setActiveSection(sectionId)
  }, [refreshStock])

  const handleOpenOriginAcquisitionFromInventory = useCallback(
    (acquisitionId: string) => {
      setReturnAcqOrigin({ kind: 'estoque', itemId: selectedInventoryItemId })
      setRecoveredDetail({ acquisitionId, banner: null })
      setReloadReconcileFeedback(null)
      setAcquisitionsInitialView('list')
      setAcquisitionsViewKey((prev) => prev + 1)
      setActiveSection('aquisicoes')
    },
    [selectedInventoryItemId],
  )

  const handleOpenOriginAcquisitionFromFinance = useCallback((acquisitionId: string) => {
    setReturnAcqOrigin({ kind: 'financeiro' })
    setRecoveredDetail({ acquisitionId, banner: null })
    setReloadReconcileFeedback(null)
    setAcquisitionsInitialView('list')
    setAcquisitionsViewKey((prev) => prev + 1)
    setActiveSection('aquisicoes')
  }, [])

  const handleOpenOriginAcquisitionFromReservation = useCallback((acquisitionId: string) => {
    setReturnAcqOrigin({ kind: 'reservas' })
    setRecoveredDetail({ acquisitionId, banner: null })
    setReloadReconcileFeedback(null)
    setAcquisitionsInitialView('list')
    setAcquisitionsViewKey((prev) => prev + 1)
    setActiveSection('aquisicoes')
  }, [])

  const clearOneShotSaleComposerProps = useCallback(() => {
    setSalesInitialItemIds(undefined)
    setSalesInitialReservationId(null)
    setSalesInitialView(undefined)
  }, [])

  const handleViewedSaleChange = useCallback((saleId: string | null) => {
    activeSaleIdRef.current = saleId
  }, [])

  const handleViewedExchangeChange = useCallback((exchangeId: string | null) => {
    activeExchangeIdRef.current = exchangeId
  }, [])

  const handleOpenOriginAcquisitionFromSale = useCallback((acquisitionId: string) => {
    const sourceSaleId = activeSaleIdRef.current ?? salesInitialId
    clearOneShotSaleComposerProps()
    setReturnAcqOrigin({ kind: 'vendas', saleId: sourceSaleId })
    setRecoveredDetail({ acquisitionId, banner: null })
    setReloadReconcileFeedback(null)
    setAcquisitionsInitialView('list')
    setAcquisitionsViewKey((prev) => prev + 1)
    setActiveSection('aquisicoes')
  }, [clearOneShotSaleComposerProps, salesInitialId])

  const clearOneShotExchangeComposerProps = useCallback(() => {
    setExchangesInitialDeliveredItemIds(undefined)
    setExchangesInitialView(undefined)
  }, [])

  const handleOpenOriginAcquisitionFromExchange = useCallback(
    (acquisitionId: string) => {
      const sourceExchangeId = activeExchangeIdRef.current ?? exchangesInitialId
      clearOneShotExchangeComposerProps()
      setReturnAcqOrigin({ kind: 'trocas', exchangeId: sourceExchangeId })
      setRecoveredDetail({ acquisitionId, banner: null })
      setReloadReconcileFeedback(null)
      setAcquisitionsInitialView('list')
      setAcquisitionsViewKey((prev) => prev + 1)
      setActiveSection('aquisicoes')
    },
    [clearOneShotExchangeComposerProps, exchangesInitialId],
  )

  const handleReturnFromOriginAcquisition = useCallback(() => {
    if (returnAcqOrigin?.kind === 'inteligencia') {
      setOpenPerformanceOnMount(returnAcqOrigin.fromPerformance === true)
      setReturnAcqOrigin(null)
      setRecoveredDetail(null)
      setActiveSection('inteligencia')
      return
    }
    if (returnAcqOrigin?.kind === 'financeiro') {
      setReturnAcqOrigin(null)
      setRecoveredDetail(null)
      setActiveSection('financeiro')
      return
    }
    if (returnAcqOrigin?.kind === 'reservas') {
      setReturnAcqOrigin(null)
      setRecoveredDetail(null)
      setActiveSection('reservas')
      return
    }
    if (returnAcqOrigin?.kind === 'vendas') {
      const targetSaleId = returnAcqOrigin.saleId
      setReturnAcqOrigin(null)
      setRecoveredDetail(null)
      activeSaleIdRef.current = targetSaleId
      setSalesInitialId(targetSaleId)
      setSalesInitialItemIds(undefined)
      setSalesInitialReservationId(null)
      setSalesInitialView(undefined)
      setSalesReturnOrigin(null)
      setActiveSection('vendas')
      return
    }
    if (returnAcqOrigin?.kind === 'trocas') {
      const targetExchangeId = returnAcqOrigin.exchangeId
      setReturnAcqOrigin(null)
      setRecoveredDetail(null)
      activeExchangeIdRef.current = targetExchangeId
      setExchangesInitialId(targetExchangeId)
      setExchangesInitialDeliveredItemIds(undefined)
      setExchangesInitialView(undefined)
      setExchangesReturnOrigin(null)
      setActiveSection('trocas')
      return
    }
    const targetItemId = returnAcqOrigin?.kind === 'estoque' ? returnAcqOrigin.itemId : null
    setReturnAcqOrigin(null)
    setRecoveredDetail(null)
    setSelectedInventoryItemId(targetItemId)
    setSelectedInventoryItemBanner(null)
    setActiveSection('estoque')
  }, [returnAcqOrigin])

  const handleOpenOriginInventoryItemFromFinance = useCallback((itemId: string) => {
    setReturnItemOrigin({ kind: 'financeiro' })
    setSelectedInventoryItemId(itemId)
    setSelectedInventoryItemBanner(null)
    setInventoryReconcileFeedback(null)
    setActiveSection('estoque')
  }, [])

  const handleOpenOriginInventoryItemFromReservation = useCallback((itemId: string) => {
    setReturnItemOrigin({ kind: 'reservas' })
    setSelectedInventoryItemId(itemId)
    setSelectedInventoryItemBanner(null)
    setInventoryReconcileFeedback(null)
    setActiveSection('estoque')
  }, [])

  const handleOpenOriginInventoryItemFromSale = useCallback((itemId: string) => {
    clearOneShotSaleComposerProps()
    setReturnItemOrigin({ kind: 'vendas', saleId: null })
    setSelectedInventoryItemId(itemId)
    setSelectedInventoryItemBanner(null)
    setInventoryReconcileFeedback(null)
    setActiveSection('estoque')
  }, [clearOneShotSaleComposerProps])

  const handleOpenOriginInventoryItemFromExchange = useCallback(
    (itemId: string) => {
      const sourceExchangeId = activeExchangeIdRef.current ?? exchangesInitialId
      clearOneShotExchangeComposerProps()
      setReturnItemOrigin({ kind: 'trocas', exchangeId: sourceExchangeId })
      setSelectedInventoryItemId(itemId)
      setSelectedInventoryItemBanner(null)
      setInventoryReconcileFeedback(null)
      setActiveSection('estoque')
    },
    [clearOneShotExchangeComposerProps, exchangesInitialId],
  )

  const handleReturnFromOriginInventoryItem = useCallback(() => {
    if (returnItemOrigin?.kind === 'inteligencia') {
      setOpenPerformanceOnMount(false)
      setReturnItemOrigin(null)
      setSelectedInventoryItemId(null)
      setSelectedInventoryItemBanner(null)
      setActiveSection('inteligencia')
      return
    }
    if (returnItemOrigin?.kind === 'alertas') {
      setReturnItemOrigin(null)
      setSelectedInventoryItemId(null)
      setSelectedInventoryItemBanner(null)
      setInventoryQuery(DEFAULT_INVENTORY_QUERY)
      setActiveSection('alertas')
      return
    }
    if (returnItemOrigin?.kind === 'vendas') {
      const targetSaleId = returnItemOrigin.saleId
      setReturnItemOrigin(null)
      setSelectedInventoryItemId(null)
      setSelectedInventoryItemBanner(null)
      activeSaleIdRef.current = targetSaleId
      setSalesInitialId(targetSaleId)
      setSalesInitialItemIds(undefined)
      setSalesInitialReservationId(null)
      setSalesInitialView(undefined)
      setSalesReturnOrigin(null)
      setActiveSection('vendas')
      return
    }
    if (returnItemOrigin?.kind === 'trocas') {
      const targetExchangeId = returnItemOrigin.exchangeId
      setReturnItemOrigin(null)
      setSelectedInventoryItemId(null)
      setSelectedInventoryItemBanner(null)
      activeExchangeIdRef.current = targetExchangeId
      setExchangesInitialId(targetExchangeId)
      setExchangesInitialDeliveredItemIds(undefined)
      setExchangesInitialView(undefined)
      setExchangesReturnOrigin(null)
      setActiveSection('trocas')
      return
    }
    const targetSection = returnItemOrigin?.kind === 'reservas' ? 'reservas' : 'financeiro'
    setReturnItemOrigin(null)
    setSelectedInventoryItemId(null)
    setSelectedInventoryItemBanner(null)
    setActiveSection(targetSection)
  }, [returnItemOrigin])

  const handleReserveItemFromInventory = useCallback((itemId: string) => {
    setReservationsInitialFilter(undefined)
    setReservationsInitialId(null)
    setReservationsInitialItemIds([itemId])
    setReservationsInitialView('create')
    setReservationsReturnOrigin({ kind: 'estoque', itemId })
    setActiveSection('reservas')
  }, [])

  const handleOpenReservationsFromDashboard = useCallback((filter: TodayReservationFilter) => {
    handleSelectNavSection('reservas')
    setReservationsInitialFilter(filter)
  }, [handleSelectNavSection])

  const handleOpenReservationsFromInventory = useCallback(() => {
    setReservationsInitialFilter(undefined)
    setReservationsInitialId(null)
    setReservationsInitialItemIds(undefined)
    setReservationsInitialView('list')
    setReservationsReturnOrigin(null)
    setActiveSection('reservas')
  }, [])

  const handleOpenReservationFromFinance = useCallback((reservationId: string) => {
    setReservationsInitialFilter(undefined)
    setReservationsInitialId(reservationId)
    setReservationsInitialItemIds(undefined)
    setReservationsInitialView(undefined)
    setReservationsReturnOrigin({ kind: 'financeiro' })
    setActiveSection('reservas')
  }, [])

  const handleOpenOriginReservationFromSale = useCallback((reservationId: string) => {
    clearOneShotSaleComposerProps()
    setReservationsInitialFilter(undefined)
    setReservationsInitialId(reservationId)
    setReservationsInitialItemIds(undefined)
    setReservationsInitialView(undefined)
    setReservationsReturnOrigin({ kind: 'vendas' })
    setActiveSection('reservas')
  }, [clearOneShotSaleComposerProps])

  const handleReturnFromReservation = useCallback(() => {
    if (reservationsReturnOrigin?.kind === 'estoque') {
      const targetItemId = reservationsReturnOrigin.itemId
      setReservationsReturnOrigin(null)
      setReservationsInitialFilter(undefined)
      setReservationsInitialId(null)
      setReservationsInitialItemIds(undefined)
      setReservationsInitialView(undefined)
      setReturnItemOrigin(null)
      setSelectedInventoryItemId(targetItemId)
      setSelectedInventoryItemBanner(null)
      setActiveSection('estoque')
      return
    }
    if (reservationsReturnOrigin?.kind === 'vendas') {
      setReservationsReturnOrigin(null)
      setReservationsInitialFilter(undefined)
      setReservationsInitialId(null)
      setReservationsInitialItemIds(undefined)
      setReservationsInitialView(undefined)
      setActiveSection('vendas')
      return
    }
    setReservationsReturnOrigin(null)
    setReservationsInitialFilter(undefined)
    setReservationsInitialId(null)
    setReservationsInitialItemIds(undefined)
    setReservationsInitialView(undefined)
    setActiveSection('financeiro')
  }, [reservationsReturnOrigin])

  const handleSellItemFromInventory = useCallback((itemId: string) => {
    setSalesInitialId(null)
    setSalesInitialItemIds([itemId])
    setSalesInitialReservationId(null)
    setSalesInitialView('create_direct')
    setSalesReturnOrigin({ kind: 'estoque', itemId })
    setActiveSection('vendas')
  }, [])

  const handleOpenSalesFromInventory = useCallback(() => {
    setSalesInitialId(null)
    setSalesInitialItemIds(undefined)
    setSalesInitialReservationId(null)
    setSalesInitialView('list')
    setSalesReturnOrigin(null)
    setActiveSection('vendas')
  }, [])

  const handleOpenSaleFromInventory = useCallback(
    (saleId: string) => {
      activeSaleIdRef.current = saleId
      setSalesInitialId(saleId)
      setSalesInitialItemIds(undefined)
      setSalesInitialReservationId(null)
      setSalesInitialView(undefined)
      setSalesReturnOrigin(
        selectedInventoryItemId ? { kind: 'estoque', itemId: selectedInventoryItemId } : null,
      )
      setActiveSection('vendas')
    },
    [selectedInventoryItemId],
  )

  const handleConvertReservationToSale = useCallback((reservationId: string) => {
    setSalesInitialId(null)
    setSalesInitialItemIds(undefined)
    setSalesInitialReservationId(reservationId)
    setSalesInitialView('convert_reservation')
    setSalesReturnOrigin({ kind: 'reservas', reservationId })
    setActiveSection('vendas')
  }, [])

  const handleOpenSaleFromReservation = useCallback((saleId: string) => {
    setSalesInitialId(saleId)
    setSalesInitialItemIds(undefined)
    setSalesInitialReservationId(null)
    setSalesInitialView(undefined)
    setSalesReturnOrigin(
      reservationsInitialId ? { kind: 'reservas', reservationId: reservationsInitialId } : null,
    )
    setActiveSection('vendas')
  }, [reservationsInitialId])

  const handleOpenSaleFromFinance = useCallback((saleId: string) => {
    setSalesInitialId(saleId)
    setSalesInitialItemIds(undefined)
    setSalesInitialReservationId(null)
    setSalesInitialView(undefined)
    setSalesReturnOrigin({ kind: 'financeiro' })
    setActiveSection('vendas')
  }, [])

  const handleOpenSaleFromExchange = useCallback(
    (saleId: string) => {
      const sourceExchangeId = activeExchangeIdRef.current ?? exchangesInitialId
      clearOneShotExchangeComposerProps()
      activeSaleIdRef.current = saleId
      setSalesInitialId(saleId)
      setSalesInitialItemIds(undefined)
      setSalesInitialReservationId(null)
      setSalesInitialView(undefined)
      setSalesReturnOrigin({ kind: 'trocas', exchangeId: sourceExchangeId })
      setActiveSection('vendas')
    },
    [clearOneShotExchangeComposerProps, exchangesInitialId],
  )

  const handleReturnFromSale = useCallback(() => {
    if (salesReturnOrigin?.kind === 'inteligencia') {
      setOpenPerformanceOnMount(false)
      setSalesReturnOrigin(null)
      activeSaleIdRef.current = null
      setSalesInitialId(null)
      setSalesInitialItemIds(undefined)
      setSalesInitialReservationId(null)
      setSalesInitialView(undefined)
      setActiveSection('inteligencia')
      return
    }
    if (salesReturnOrigin?.kind === 'estoque') {
      const targetItemId = salesReturnOrigin.itemId
      setSalesReturnOrigin(null)
      activeSaleIdRef.current = null
      setSalesInitialId(null)
      setSalesInitialItemIds(undefined)
      setSalesInitialReservationId(null)
      setSalesInitialView(undefined)
      setReturnItemOrigin(null)
      setSelectedInventoryItemId(targetItemId)
      setSelectedInventoryItemBanner(null)
      setActiveSection('estoque')
      return
    }
    if (salesReturnOrigin?.kind === 'reservas') {
      const targetResId = salesReturnOrigin.reservationId
      setSalesReturnOrigin(null)
      activeSaleIdRef.current = null
      setSalesInitialId(null)
      setSalesInitialItemIds(undefined)
      setSalesInitialReservationId(null)
      setSalesInitialView(undefined)
      setReservationsInitialFilter(undefined)
      setReservationsInitialId(targetResId)
      setReservationsInitialItemIds(undefined)
      setReservationsInitialView(undefined)
      setActiveSection('reservas')
      return
    }
    if (salesReturnOrigin?.kind === 'trocas') {
      const targetExchangeId = salesReturnOrigin.exchangeId
      setSalesReturnOrigin(null)
      activeSaleIdRef.current = null
      setSalesInitialId(null)
      setSalesInitialItemIds(undefined)
      setSalesInitialReservationId(null)
      setSalesInitialView(undefined)
      activeExchangeIdRef.current = targetExchangeId
      setExchangesInitialId(targetExchangeId)
      setExchangesInitialDeliveredItemIds(undefined)
      setExchangesInitialView(undefined)
      setExchangesReturnOrigin(null)
      setActiveSection('trocas')
      return
    }
    setSalesReturnOrigin(null)
    activeSaleIdRef.current = null
    setSalesInitialId(null)
    setSalesInitialItemIds(undefined)
    setSalesInitialReservationId(null)
    setSalesInitialView(undefined)
    setActiveSection('financeiro')
  }, [salesReturnOrigin])

  const handleExchangeItemFromInventory = useCallback((itemId: string) => {
    activeExchangeIdRef.current = null
    setExchangesInitialId(null)
    setExchangesInitialDeliveredItemIds([itemId])
    setExchangesInitialView('create')
    setExchangesReturnOrigin({ kind: 'estoque', itemId })
    setActiveSection('trocas')
  }, [])

  const handleOpenExchangeFromInventory = useCallback(
    (exchangeId: string) => {
      activeExchangeIdRef.current = exchangeId
      setExchangesInitialId(exchangeId)
      setExchangesInitialDeliveredItemIds(undefined)
      setExchangesInitialView(undefined)
      setExchangesReturnOrigin(
        selectedInventoryItemId ? { kind: 'estoque', itemId: selectedInventoryItemId } : null,
      )
      setActiveSection('trocas')
    },
    [selectedInventoryItemId],
  )

  const handleOpenExchangesFromInventory = useCallback(() => {
    activeExchangeIdRef.current = null
    setExchangesInitialId(null)
    setExchangesInitialDeliveredItemIds(undefined)
    setExchangesInitialView('list')
    setExchangesReturnOrigin(null)
    setActiveSection('trocas')
  }, [])

  const handleOpenExchangeFromSale = useCallback(
    (exchangeId: string) => {
      const sourceSaleId = activeSaleIdRef.current ?? salesInitialId
      clearOneShotSaleComposerProps()
      activeExchangeIdRef.current = exchangeId
      setExchangesInitialId(exchangeId)
      setExchangesInitialDeliveredItemIds(undefined)
      setExchangesInitialView(undefined)
      setExchangesReturnOrigin({ kind: 'vendas', saleId: sourceSaleId })
      setActiveSection('trocas')
    },
    [clearOneShotSaleComposerProps, salesInitialId],
  )

  const handleOpenExchangeFromFinance = useCallback((exchangeId: string) => {
    activeExchangeIdRef.current = exchangeId
    setExchangesInitialId(exchangeId)
    setExchangesInitialDeliveredItemIds(undefined)
    setExchangesInitialView(undefined)
    setExchangesReturnOrigin({ kind: 'financeiro' })
    setActiveSection('trocas')
  }, [])

  const handleReturnFromExchange = useCallback(() => {
    if (exchangesReturnOrigin?.kind === 'estoque') {
      const targetItemId = exchangesReturnOrigin.itemId
      setExchangesReturnOrigin(null)
      activeExchangeIdRef.current = null
      setExchangesInitialId(null)
      setExchangesInitialDeliveredItemIds(undefined)
      setExchangesInitialView(undefined)
      setReturnItemOrigin(null)
      setSelectedInventoryItemId(targetItemId)
      setSelectedInventoryItemBanner(null)
      setActiveSection('estoque')
      return
    }
    if (exchangesReturnOrigin?.kind === 'vendas') {
      const targetSaleId = exchangesReturnOrigin.saleId
      setExchangesReturnOrigin(null)
      activeExchangeIdRef.current = null
      setExchangesInitialId(null)
      setExchangesInitialDeliveredItemIds(undefined)
      setExchangesInitialView(undefined)
      activeSaleIdRef.current = targetSaleId
      setSalesInitialId(targetSaleId)
      setSalesInitialItemIds(undefined)
      setSalesInitialReservationId(null)
      setSalesInitialView(undefined)
      setSalesReturnOrigin(null)
      setActiveSection('vendas')
      return
    }
    setExchangesReturnOrigin(null)
    activeExchangeIdRef.current = null
    setExchangesInitialId(null)
    setExchangesInitialDeliveredItemIds(undefined)
    setExchangesInitialView(undefined)
    setActiveSection('financeiro')
  }, [exchangesReturnOrigin])

  const handleOpenFinanceFromExchange = useCallback(() => {
    clearOneShotExchangeComposerProps()
    setSelectedObligationId(null)
    setActiveSection('financeiro')
  }, [clearOneShotExchangeComposerProps])

  const handleOpenFinanceFromReservation = useCallback(() => {
    setSelectedObligationId(null)
    setActiveSection('financeiro')
  }, [])

  const handleOpenFinanceFromSale = useCallback(() => {
    clearOneShotSaleComposerProps()
    setSelectedObligationId(null)
    setActiveSection('financeiro')
  }, [clearOneShotSaleComposerProps])

  const handleOpenObligationFromAcquisition = useCallback((obligationId: string) => {
    setSelectedObligationId(obligationId)
    setActiveSection('financeiro')
  }, [])

  const analyticsScope =
    authenticatedUserId && authenticatedCompanyId
      ? `${authenticatedUserId}:${authenticatedCompanyId}`
      : null
  const handleOpeningCashReport = useCallback((confirmed: boolean) => {
    setConfirmedOpeningCash(confirmed && analyticsScope && dashboardService
      ? { scope: analyticsScope, service: dashboardService }
      : null)
  }, [analyticsScope, dashboardService])

  // A visão guardada pertence a um par usuário/empresa: qualquer outra sessão a descarta.
  if (confirmedOpeningCash !== null && confirmedOpeningCash.scope !== analyticsScope) {
    setConfirmedOpeningCash(null)
  }
  if (dashboardView !== null && dashboardView.scopeKey !== analyticsScope) {
    setDashboardView(null)
  }
  if (dashboardDestination !== null && dashboardDestination.scope !== analyticsScope) {
    setDashboardDestination(null)
  }
  const destinationLink =
    dashboardDestination &&
    dashboardDestination.scope === analyticsScope &&
    dashboardDestination.link.targetSection === activeSection
      ? dashboardDestination.link
      : null
  const destination = destinationLink ? readDashboardDestination(destinationLink) : null
  const handleDashboardLink = useCallback((link: Bi04DrillDownLink) => {
    if (!analyticsScope) return
    focusAfterDashboardLink.current = true
    if (link.targetView === 'new_acquisition') {
      setDashboardDestination({ scope: analyticsScope, link })
      handleOpenNewAcquisition()
      return
    }
    handleSelectNavSection(link.targetSection)
    const next = readDashboardDestination(link)
    setDashboardDestination({ scope: analyticsScope, link })
    if (link.targetView === 'new_sale') setSalesInitialView('create_direct')
    if (link.targetView === 'new_reservation') setReservationsInitialView('create')
    if (next.inventory) setInventoryQuery(next.inventory)
    if (link.targetView === 'physical_stock' && typeof link.supportedParams.itemId === 'string') {
      setSelectedInventoryItemId(link.supportedParams.itemId)
    }
    if (next.alerts) setAlertsView({ scope: analyticsScope, view: next.alerts })
    if (next.monthly) {
      setAnalyticsView({ scope: analyticsScope, query: next.monthly.query, selectedMonth: next.monthly.focusMonth })
    }
    if (next.performance) {
      setPerformanceView({ scopeKey: analyticsScope, ...next.performance })
      setOpenPerformanceOnMount(true)
    }
  }, [analyticsScope, handleOpenNewAcquisition, handleSelectNavSection])

  const handleOpenClosingChecklistTarget: OpenClosingChecklistTarget = (target, month) => {
    switch (target) {
      case 'purchases':
        handleSelectNavSection('aquisicoes')
        break
      case 'sales':
        handleSelectNavSection('vendas')
        break
      case 'receivables':
        handleDashboardLink({ targetSection: 'vendas', targetView: 'receivables',
          label: 'Contas a receber', supportedParams: {}, omittedFilters: [] })
        break
      case 'inventory':
        handleSelectNavSection('estoque')
        setInventoryQuery({ ...DEFAULT_INVENTORY_QUERY, status: 'in_testing' })
        break
      case 'income_statement':
        break
      default:
        if (target === 'payables') {
          handleDashboardLink({ targetSection: 'financeiro', targetView: 'payables',
            label: 'Contas a pagar', supportedParams: {}, omittedFilters: [] })
        } else {
          handleSelectNavSection('financeiro')
        }
        setFinanceClosingDestination({ target, month })
    }
  }

  useEffect(() => {
    if (focusAfterDashboardLink.current) {
      focusAfterDashboardLink.current = false
      mainRef.current?.focus()
    }
  }, [activeSection, dashboardDestination])

  if (analyticsView !== null && analyticsView.scope !== analyticsScope) {
    setAnalyticsView(null)
  }
  if (performanceView !== null && performanceView.scopeKey !== analyticsScope) {
    setPerformanceView(null)
    setOpenPerformanceOnMount(false)
  }

  const handlePerformanceViewChange = useCallback(
    (view: Bi03PerformanceViewState) => {
      if (view.scopeKey !== analyticsScope) return
      setPerformanceView((previous) =>
        previous?.scopeKey === view.scopeKey &&
        previous.query === view.query &&
        previous.section === view.section &&
        previous.metric === view.metric &&
        previous.selectedAcquisitionId === view.selectedAcquisitionId
          ? previous
          : view,
      )
    },
    [analyticsScope],
  )

  const handleAnalyticsViewChange = useCallback(
    (view: { readonly query: MonthlyAnalyticsQuery; readonly selectedMonth: CompetenceMonthKey | null }) => {
      if (!analyticsScope) {
        return
      }
      setAnalyticsView((previous) =>
        previous &&
        previous.scope === analyticsScope &&
        previous.query === view.query &&
        previous.selectedMonth === view.selectedMonth
          ? previous
          : { scope: analyticsScope, query: view.query, selectedMonth: view.selectedMonth },
      )
    },
    [analyticsScope],
  )

  const handleOpenSaleFromAnalytics = useCallback(
    (saleId: string) => {
      clearOneShotSaleComposerProps()
      activeSaleIdRef.current = saleId
      setSalesInitialId(saleId)
      setSalesInitialItemIds(undefined)
      setSalesInitialReservationId(null)
      setSalesInitialView(undefined)
      setSalesReturnOrigin({ kind: 'inteligencia' })
      setActiveSection('vendas')
    },
    [clearOneShotSaleComposerProps],
  )

  const handleOpenInventoryItemFromAnalytics = useCallback((itemId: string) => {
    setReturnItemOrigin({ kind: 'inteligencia' })
    setSelectedInventoryItemId(itemId)
    setSelectedInventoryItemBanner(null)
    setInventoryReconcileFeedback(null)
    setActiveSection('estoque')
  }, [])

  const handleOpenAcquisitionFromAnalytics = useCallback((acquisitionId: string, fromPerformance = false) => {
    setReturnAcqOrigin({ kind: 'inteligencia', fromPerformance })
    setRecoveredDetail({ acquisitionId, banner: null })
    setReloadReconcileFeedback(null)
    setAcquisitionsInitialView('list')
    setAcquisitionsViewKey((prev) => prev + 1)
    setActiveSection('aquisicoes')
  }, [])
  const handleOpenAcquisitionFromPerformance = useCallback(
    (acquisitionId: string) => handleOpenAcquisitionFromAnalytics(acquisitionId, true),
    [handleOpenAcquisitionFromAnalytics],
  )

  const handleMigrationPendingMarkerChanged = useCallback(() => {
    if (!authenticatedUserId || !authenticatedCompanyId) {
      handledMigrationReloadKeyRef.current = null
      handledOpeningReloadKeyRef.current = null
      return
    }
    const marker = loadPendingMigrationCommandMarker(authenticatedUserId, authenticatedCompanyId)
    if (!marker) {
      handledMigrationReloadKeyRef.current = null
    }
    const openingMarker = loadPendingOpeningCommandMarker(authenticatedUserId, authenticatedCompanyId)
    if (!openingMarker) {
      handledOpeningReloadKeyRef.current = null
    }
  }, [authenticatedCompanyId, authenticatedUserId])

  const handlePeriodClosingPendingMarkerChanged = useCallback(() => {
    if (!authenticatedUserId || !authenticatedCompanyId) {
      handledPeriodClosingReloadKeyRef.current = null
      return
    }
    const marker = loadPendingPeriodClosingCommandMarker(
      authenticatedUserId,
      authenticatedCompanyId,
    )
    if (!marker) {
      handledPeriodClosingReloadKeyRef.current = null
    }
  }, [authenticatedCompanyId, authenticatedUserId])

  const resetAndSignOut = useCallback(async (notice: string | null) => {
    if (signingOutRef.current) return
    signingOutRef.current = true
    setSigningOut(true)
    handledReloadKeyRef.current = null
    handledPriceReloadKeyRef.current = null
    handledTechnicalReloadKeyRef.current = null
    handledReservationReloadKeyRef.current = null
    handledSaleReloadKeyRef.current = null
    handledExchangeReloadKeyRef.current = null
    handledMigrationReloadKeyRef.current = null
    handledOpeningReloadKeyRef.current = null
    handledPeriodClosingReloadKeyRef.current = null
    lastAuthenticatedScopeRef.current = null
    activeSaleIdRef.current = null
    activeExchangeIdRef.current = null
    clearAllPendingCommandMarkers()
    clearAllPendingPriceChangeMarkers()
    clearAllPendingTechnicalEventMarkers()
    clearAllPendingFinanceCommandMarkers()
    clearAllPendingDisposalMarkers()
    clearSaleAdjustmentMarkers()
    hadAuthenticatedSession.current = false
    const controllerCleanup = resetSectionControllers()
    clearAllPendingReservationCommandMarkers()
    clearAllPendingSaleCommandMarkers()
    clearAllPendingExchangeCommandMarkers()
    clearAllPendingMigrationCommandMarkers()
    clearAllPendingOpeningCommandMarkers()
    clearAllPendingPeriodClosingCommandMarkers()
    if (stockAlertsService) resetStockAlertsAppOpenEvaluations(stockAlertsService)
    setRecoveredDetail(null)
    setReturnAcqOrigin(null)
    setReturnItemOrigin(null)
    setSelectedObligationId(null)
    setFinanceClosingDestination(undefined)
    setReservationsInitialFilter(undefined)
    setReservationsInitialId(null)
    setReservationsInitialItemIds(undefined)
    setReservationsInitialView(undefined)
    setReservationsReturnOrigin(null)
    setSalesInitialId(null)
    setSalesInitialItemIds(undefined)
    setSalesInitialReservationId(null)
    setSalesInitialView(undefined)
    setSalesReturnOrigin(null)
    setExchangesInitialId(null)
    setExchangesInitialDeliveredItemIds(undefined)
    setExchangesInitialView(undefined)
    setExchangesReturnOrigin(null)
    setReloadReconcileFeedback(null)
    setAutoReconciling(false)
    setInventoryQuery(DEFAULT_INVENTORY_QUERY)
    setSelectedInventoryItemId(null)
    setSelectedInventoryItemBanner(null)
    setInventoryReconcileFeedback(null)
    setInventoryAutoReconciling(false)
    setMigrationSessionNonce((prev) => prev + 1)
    setAnalyticsView(null)
    setDashboardView(null)
    setDashboardDestination(null)
    setPerformanceView(null)
    setOpenPerformanceOnMount(false)
    setAlertsView(null)
    try {
      await authSignOut(notice === null ? undefined : { notice })
      await controllerCleanup
      setActiveSection('inicio')
    } finally {
      signingOutRef.current = false
      setSigningOut(false)
    }
  }, [authSignOut, stockAlertsService])

  const handleSignOut = useCallback(() => resetAndSignOut(null), [resetAndSignOut])

  // Sessão expirada no meio do uso: mesma limpeza da saída, mas a tela de entrada explica o motivo.
  const handleSessionExpired = useCallback(() => {
    void resetAndSignOut(SESSION_EXPIRED_NOTICE)
  }, [resetAndSignOut])

  useIdleLogout(authenticatedUserId, hasPendingCommand, resetAndSignOut)

  const [homeStockSnapshot, setHomeStockSnapshot] = useState<{
    scope: string | null
    service: InventoryService | null
    revision: number
    value: HomeStock
  } | null>(null)
  const updateHomeStock = useCallback((value: HomeStock) => {
    setHomeStockSnapshot((previous) => {
      if (previous?.scope === analyticsScope && previous.service === inventoryService &&
          previous.revision === stockRevision && previous.value.status === value.status) {
        if (previous.value.status === 'unsupported' || value.status === 'unsupported') return previous
        if (previous.value.readAttention === value.readAttention &&
            (previous.value.status !== 'ready' || value.status !== 'ready' ||
             previous.value.counts === value.counts)) return previous
      }
      return { scope: analyticsScope, service: inventoryService, revision: stockRevision, value }
    })
  }, [analyticsScope, inventoryService, stockRevision])
  const homeStock: HomeStock = homeStockSnapshot?.scope === analyticsScope &&
    homeStockSnapshot.service === inventoryService && homeStockSnapshot.revision === stockRevision
    ? homeStockSnapshot.value
    : { status: 'unsupported' }
  const stalledCount = homeStock.status === 'ready' ? (homeStock.counts[2] ?? 0) + (homeStock.counts[3] ?? 0) : null
  const openHomeStockItem = useCallback((itemId: string) => {
    handleDashboardLink({
      label: 'Abrir item',
      targetSection: 'estoque',
      targetView: 'physical_stock',
      supportedParams: { itemId },
      omittedFilters: [],
    })
  }, [handleDashboardLink])

  // Verificação `app_open` dos alertas: uma vez por serviço, usuário e empresa, em segundo plano. Não bloqueia
  // a rota inicial; só alimenta o contador e a tela de Alertas.
  const alerts = useStockAlertsAppOpenEvaluation({
    service: stockAlertsService,
    companyId: authenticatedCompanyId,
    userId: authenticatedUserId,
    enabled: !signingOut && auth.state.status === 'authenticated',
    onSessionExpired: handleSessionExpired,
  })
  const alertsQueueCount = alerts.status === 'done' && alerts.result ? alerts.result.actionableCount : null

  // A visão guardada pertence a um par usuário/empresa: qualquer outra sessão a descarta.
  if (alertsView !== null && alertsView.scope !== analyticsScope) {
    setAlertsView(null)
  }
  const handleAlertsViewChange = useCallback(
    (view: StockAlertsViewState) => {
      if (!analyticsScope) return
      setAlertsView((previous) => (previous && previous.scope === analyticsScope && sameAlertsView(previous.view, view) ? previous : { scope: analyticsScope, view }))
    },
    [analyticsScope],
  )
  const handleOpenInventoryItemFromAlerts = useCallback((itemId: string) => {
    setReturnItemOrigin({ kind: 'alertas' })
    setSelectedInventoryItemId(itemId)
    setSelectedInventoryItemBanner(null)
    setInventoryReconcileFeedback(null)
    setActiveSection('estoque')
  }, [])
  const handleOpenInventoryCategoryFromAlerts = useCallback((category: string) => {
    setReturnItemOrigin({ kind: 'alertas' })
    setSelectedInventoryItemId(null)
    setSelectedInventoryItemBanner(null)
    setInventoryReconcileFeedback(null)
    // A categoria é um filtro exato próprio; a busca textual começa vazia.
    setInventoryQuery(withInventoryCategory({ ...DEFAULT_INVENTORY_QUERY, search: '' }, category))
    setActiveSection('estoque')
  }, [])

  if (signingOut) {
    return (
      <main className="grid min-h-dvh place-items-center bg-[var(--hm-bg)] px-4 text-[var(--hm-text)]">
        <p role="status" className="text-sm">Encerrando sessão…</p>
      </main>
    )
  }

  if (auth.state.status !== 'authenticated') {
    return (
      <AuthScreen
        appName={config.appName}
        authState={auth.state}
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
  const alertCountLabel = alertsQueueLabel(alertsQueueCount)

  return (
    <div className="min-h-dvh bg-[var(--hm-bg)] text-[var(--hm-text)]">
      <a href="#conteudo-principal" className="hm-skip-link">
        Pular para o conteúdo
      </a>
      {dashboardService && inventoryService ? (
        <AppErrorBoundary key={authenticatedScope} fallback={null}>
          <Suspense fallback={null}>
            <HomeStockLoader
              scope={analyticsScope}
              companyId={authenticatedCompanyId}
              service={inventoryService}
              revision={stockRevision}
              onSessionExpired={handleSessionExpired}
              onChange={updateHomeStock}
            />
          </Suspense>
        </AppErrorBoundary>
      ) : null}

      <div className="flex min-h-dvh w-full flex-col lg:flex-row">
        {/* Navegação lateral: PC e notebook */}
        <aside
          id="hm-sidebar"
          aria-label="Navegação lateral do aplicativo"
          className="hidden lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-65 lg:shrink-0 lg:overflow-y-auto lg:flex-col lg:border-r lg:border-[var(--hm-border)] lg:bg-[var(--hm-sidebar)]"
        >
          <div className="flex items-center gap-3 px-4 pt-6 pb-2">
            <LogoMark size={46} className="shrink-0" />
            <div className="min-w-0">
              <p className="truncate font-title text-[19px] font-semibold tracking-tight text-[var(--hm-text)]">
                {config.appName}
              </p>
              <p className="truncate font-mono text-xs tracking-wide text-[var(--hm-text-muted)] uppercase">Revenda · {company.companyName}</p>
            </div>
          </div>

          <div className="px-4 pt-4">
            <button
              type="button"
              onClick={handleOpenNewAcquisition}
              aria-keyshortcuts="A Alt+A"
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--hm-action)] px-3.5 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] transition-colors hover:bg-[var(--hm-action-hover)] cursor-pointer"
            >
              <PlusIcon className="h-4 w-4 shrink-0" />
              <span>Nova compra</span>
              <kbd aria-hidden="true" className="ml-auto rounded border border-current px-1.5 font-mono text-xs after:content-['A']" />
            </button>
          </div>

          <nav aria-label="Navegação principal" className="flex flex-1 flex-col gap-4 p-4">
            {NAV_GROUPS.map((group) => (
              <div key={group.label}>
                <p className="px-3 pb-1 font-mono text-xs tracking-widest text-[var(--hm-text-muted)] uppercase">{group.label}</p>
                {group.sections.map((id) => {
                  const item = NAV_ITEMS.find((entry) => entry.id === id)!
                  const isCurrent = activeMenuId === item.id
                  const queueLabel = item.id === 'estoque' ? alertsQueueLabel(alertsQueueCount) : null
                  const stalledLabel = item.id === 'estoque' && stalledCount ? `${stalledCount} parados` : null
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={isCurrent ? 'page' : undefined}
                      aria-label={queueLabel ? `${item.label}, ${queueLabel}` : undefined}
                      onClick={() => handleSelectNavSection(item.id)}
                      className={[
                        'flex min-h-11 w-full items-center gap-2.5 rounded-lg border-l-[3px] border-transparent px-3 py-2 text-left text-sm font-medium transition-colors cursor-pointer',
                        isCurrent
                          ? 'border-l-[var(--hm-action)] bg-[var(--hm-surface-elevated)] text-[var(--hm-action-soft-text)]'
                          : 'text-[var(--hm-text-secondary)] hover:bg-[var(--hm-surface-subtle)] hover:text-[var(--hm-text)]',
                      ].join(' ')}
                    >
                      {renderNavIcon(item.id)}
                      <span className="truncate">{item.label}</span>
                      {stalledLabel || queueLabel ? (
                        <span className="ml-auto flex shrink-0 items-center gap-2">
                          {stalledLabel ? <span className="text-xs text-[var(--hm-attention)]">{stalledLabel}</span> : null}
                          {queueLabel ? (
                            <span
                              data-testid="alertas-contador-nav"
                              aria-hidden="true"
                              className="inline-flex min-w-6 items-center justify-center rounded-full bg-[var(--hm-action)] px-2 py-0.5 text-xs font-bold text-[var(--hm-action-text)]"
                            >
                              {alertsQueueCount}
                            </span>
                          ) : null}
                        </span>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            ))}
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
          <header className="sticky top-0 z-30 border-b border-[var(--hm-border)] bg-[var(--hm-sidebar)]/95 backdrop-blur-xs lg:hidden">
            <div className="flex items-center justify-between gap-2 px-3 py-2 sm:px-6">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <LogoMark size={36} className="shrink-0 lg:hidden" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-[var(--hm-text)] lg:hidden">
                    {company.companyName}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={handleOpenNewAcquisition}
                  className="inline-flex min-h-11 items-center justify-center gap-1 rounded-lg border border-[var(--hm-control-border)] px-3 py-2 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-action)] lg:hidden cursor-pointer"
                >
                  <PlusIcon className="h-4 w-4 shrink-0" />
                  <span>Nova compra</span>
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
            ref={mainRef}
            id="conteudo-principal"
            tabIndex={-1}
            className="flex-1 px-3 pt-5 pb-24 focus:outline-none sm:px-6 lg:px-10 lg:py-8"
          >
            {destinationLink ? (
              <div className="mx-auto mb-4 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className="min-h-11 rounded-lg border border-[var(--hm-border)] px-3 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)]"
                  onClick={() => {
                    focusAfterDashboardLink.current = true
                    handleSelectNavSection('inicio')
                  }}
                >
                  Voltar ao início
                </button>
                {destination?.notice ? (
                  <p role="status" className="text-sm text-[var(--hm-text-secondary)]">{destination.notice}</p>
                ) : null}
              </div>
            ) : null}
            {activeTabs ? (
              <SectionTabs
                label={activeMenuId === 'vendas' ? 'Telas de vendas' : 'Telas de estoque'}
                tabs={activeTabs}
                selected={activeSection}
                onSelect={handleSelectNavSection}
                badges={
                  alertsQueueLabel(alertsQueueCount)
                    ? { alertas: { count: alertsQueueCount ?? 0, label: alertsQueueLabel(alertsQueueCount)! } }
                    : undefined
                }
              />
            ) : null}
            <div
              {...(activeTabs
                ? { role: 'tabpanel', id: SECTION_TABPANEL_ID, 'aria-labelledby': sectionTabId(activeSection) }
                : {})}
            >
            <AppErrorBoundary
              key={`${authenticatedScope}:${activeSection}`}
              onRetry={() => currentResources.forEach((resource) => resource.retry?.())}
            >
              <Suspense fallback={<SectionLoading />}>
                <DocumentsContext.Provider value={documentsService}>
                <SectionResources resources={currentResources}>
            {activeSection === 'inicio' && (
              <HomeIndicators companyId={company.companyId} timezone={company.timezone}
                queryCashBoxes={queryCashBoxes} queryFiscalRevenue={queryFiscalRevenue} stockFeed={dashboardService ? stockFeed : undefined}
                openingCashConfirmed={confirmedOpeningCash?.scope === analyticsScope &&
                  confirmedOpeningCash.service === dashboardService}
                onSessionExpired={handleSessionExpired} onOpen={(target: HomeIndicatorTarget) => {
                  handleSelectNavSection(target === 'stock' ? 'estoque' : 'financeiro')
                  if (target === 'meiLimit') setFocusFiscalLimit(true)
                }} />
            )}
            {activeSection === 'inicio' && queryFiscalRevenue && (
              <FiscalHomeNotice companyId={company.companyId} query={queryFiscalRevenue}
                onSessionExpired={handleSessionExpired} onOpen={() => {
                  handleSelectNavSection('financeiro')
                  setFocusFiscalLimit(true)
                }} />
            )}
            {activeSection === 'inicio' && queryMeiObligations && (
              <MeiHomeNotice companyId={company.companyId} query={queryMeiObligations}
                onSessionExpired={handleSessionExpired} onOpen={() => {
                  handleSelectNavSection('financeiro')
                  setFocusMeiObligations(true)
                }} />
            )}
            {activeSection === 'inicio' && dashboardService ? (
              <DashboardSection
                userId={user.id}
                companyId={company.companyId}
                companyName={company.companyName}
                timezone={company.timezone}
                service={dashboardService}
                stock={homeStock}
                reservationsService={reservationsService}
                onOpenReservations={handleOpenReservationsFromDashboard}
                queryPayables={queryPayables}
                onOpenPayables={() => handleSelectNavSection('financeiro')}
                onOpenStockItem={openHomeStockItem}
                onRefreshStock={refreshStock}
                onStockReport={setStockFeed}
                onOpeningCashReport={handleOpeningCashReport}
                categoryOptions={ITEM_CATEGORY_SUGGESTIONS}
                onSessionExpired={handleSessionExpired}
                onNavigate={handleDashboardLink}
                initialView={dashboardView?.scopeKey === analyticsScope ? dashboardView : undefined}
                onViewChange={setDashboardView}
                additionalNavigation={alertCountLabel ? (
                  <button
                    type="button"
                    aria-label={`Abrir alertas, ${alertCountLabel}`}
                    onClick={() => handleSelectNavSection('alertas')}
                    className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--hm-border)] px-3 text-sm font-semibold text-[var(--hm-text-secondary)] hover:border-[var(--hm-border-strong)]"
                  >
                    Abrir alertas
                    <span data-testid="alertas-contador-inicio" aria-hidden="true" className="hm-badge-action rounded-full px-2 text-xs">
                      {alertsQueueCount}
                    </span>
                  </button>
                ) : undefined}
              />
            ) :
            activeSection === 'inicio' ? (
              <div className="mx-auto flex flex-col gap-5">
                <section
                  aria-labelledby="titulo-inicio"
                  className="hm-surface rounded-2xl p-5 sm:p-6 lg:p-7"
                >
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
                    <div className="flex flex-col gap-3 lg:col-span-12">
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
                        {alertCountLabel ? <button
                          type="button"
                          onClick={() => handleSelectNavSection('alertas')}
                          aria-label={`Abrir alertas, ${alertCountLabel}`}
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                        >
                          <AlertTriangleIcon className="h-4 w-4 shrink-0" />
                          <span>Abrir alertas</span>
                            <span
                              data-testid="alertas-contador-inicio"
                              aria-hidden="true"
                              className="inline-flex min-w-6 items-center justify-center rounded-full bg-[var(--hm-action)] px-2 py-0.5 text-xs font-bold text-[var(--hm-action-text)]"
                            >
                              {alertsQueueCount}
                            </span>
                        </button> : null}
                      </div>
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
                    O que você pode fazer
                  </h2>
                  <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-[var(--hm-text-secondary)]">
                    Registre compras, acompanhe as unidades em estoque, faça reservas e registre vendas
                    ou trocas. No Financeiro, consulte o que entrou e saiu do caixa. Em Inteligência,
                    veja o resultado de cada mês. Em Importação, revise seus dados antes de gravar.
                  </p>
                </section>
              </div>
            ) : activeSection === 'estoque' ? (
              <>
              {returnItemOrigin?.kind === 'alertas' && selectedInventoryItemId === null ? (
                <div className="mx-auto mb-4">
                  <button
                    type="button"
                    onClick={handleReturnFromOriginInventoryItem}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
                  >
                    Voltar aos alertas
                  </button>
                </div>
              ) : null}
              <InventorySection
                userId={user.id}
                companyId={company.companyId}
                service={inventoryService}
                query={inventoryQuery}
                onQueryChange={setInventoryQuery}
                selectedItemId={selectedInventoryItemId}
                selectedItemBanner={selectedInventoryItemBanner}
                onSelectItem={(itemId, banner) => {
                  setReturnItemOrigin(null)
                  setSelectedInventoryItemId(itemId)
                  setSelectedInventoryItemBanner(banner ?? null)
                }}
                onOpenAcquisition={handleOpenOriginAcquisitionFromInventory}
                onReserveItem={handleReserveItemFromInventory}
                onOpenReservations={handleOpenReservationsFromInventory}
                onSellItem={handleSellItemFromInventory}
                onOpenSales={handleOpenSalesFromInventory}
                onOpenSale={handleOpenSaleFromInventory}
                onExchangeItem={handleExchangeItemFromInventory}
                onOpenExchange={handleOpenExchangeFromInventory}
                onOpenExchanges={handleOpenExchangesFromInventory}
                detailBackLabel={
                  returnItemOrigin?.kind === 'inteligencia'
                    ? 'Voltar à inteligência'
                    : returnItemOrigin?.kind === 'alertas'
                    ? 'Voltar aos alertas'
                    : returnItemOrigin?.kind === 'financeiro'
                    ? 'Voltar ao financeiro'
                    : returnItemOrigin?.kind === 'reservas'
                      ? 'Voltar às reservas'
                      : returnItemOrigin?.kind === 'vendas'
                        ? returnItemOrigin.saleId
                          ? 'Voltar à venda'
                          : 'Voltar às vendas'
                        : returnItemOrigin?.kind === 'trocas'
                          ? returnItemOrigin.exchangeId
                            ? 'Voltar à troca'
                            : 'Voltar às trocas'
                          : undefined
                }
                onDetailBackOverride={
                  returnItemOrigin !== null ? handleReturnFromOriginInventoryItem : undefined
                }
                autoReconciling={inventoryAutoReconciling}
                initialReconcileFeedback={inventoryReconcileFeedback}
                onSessionExpired={handleSessionExpired}
              />
              </>
            ) : activeSection === 'alertas' ? (
              stockAlertsService ? (
                <StockAlertsSection
                  key={`${user.id}:${company.companyId}`}
                  companyId={company.companyId}
                  userId={user.id}
                  service={stockAlertsService}
                  appOpenEvaluation={alerts}
                  onEvaluated={alerts.applyResult}
                  onCountsChange={alerts.applyCounts}
                  categoryOptions={ITEM_CATEGORY_SUGGESTIONS}
                  initialView={alertsView?.scope === analyticsScope ? alertsView.view : undefined}
                  onViewChange={handleAlertsViewChange}
                  onSessionExpired={handleSessionExpired}
                  onOpenInventoryItem={handleOpenInventoryItemFromAlerts}
                  onOpenInventoryCategory={handleOpenInventoryCategoryFromAlerts}
                />
              ) : (
                <p role="alert" className="mx-auto max-w-3xl text-sm text-[var(--hm-text-secondary)]">
                  Os alertas de estoque não estão disponíveis neste ambiente.
                </p>
              )
            ) : activeSection === 'aquisicoes' ? (
              <AcquisitionsSection
                key={acquisitionsViewKey}
                userId={user.id}
                companyId={company.companyId}
                service={acquisitionsService}
                financeService={financeService}
                recoveryService={performanceService}
                recoveryServiceLoading={performanceResource.loading}
                initialView={acquisitionsInitialView}
                initialDetail={recoveredDetail}
                detailBackLabel={
                  returnAcqOrigin?.kind === 'inteligencia'
                    ? 'Voltar à inteligência'
                    : returnAcqOrigin?.kind === 'financeiro'
                    ? 'Voltar ao financeiro'
                    : returnAcqOrigin?.kind === 'reservas'
                      ? 'Voltar às reservas'
                      : returnAcqOrigin?.kind === 'vendas'
                        ? returnAcqOrigin.saleId
                          ? 'Voltar à venda'
                          : 'Voltar às vendas'
                        : returnAcqOrigin?.kind === 'trocas'
                          ? returnAcqOrigin.exchangeId
                            ? 'Voltar à troca'
                            : 'Voltar às trocas'
                          : returnAcqOrigin?.kind === 'estoque' && returnAcqOrigin.itemId !== null
                          ? 'Voltar ao item no estoque'
                          : undefined
                }
                onDetailBackOverride={
                  returnAcqOrigin !== null &&
                  (returnAcqOrigin.kind !== 'estoque' || returnAcqOrigin.itemId !== null)
                    ? handleReturnFromOriginAcquisition
                    : undefined
                }
                onOpenObligation={handleOpenObligationFromAcquisition}
                autoReconciling={autoReconciling}
                initialReconcileFeedback={reloadReconcileFeedback}
                onSessionExpired={handleSessionExpired}
              />
            ) : activeSection === 'reservas' ? (
              <ReservationsSection
                userId={user.id}
                companyId={company.companyId}
                service={reservationsService}
                initialReservationId={reservationsInitialId}
                initialItemIds={reservationsInitialItemIds}
                initialView={reservationsInitialView}
                initialFilter={reservationsInitialFilter}
                detailBackLabel={
                  reservationsReturnOrigin?.kind === 'financeiro'
                    ? 'Voltar ao financeiro'
                    : reservationsReturnOrigin?.kind === 'vendas'
                      ? 'Voltar às vendas'
                      : reservationsReturnOrigin?.kind === 'estoque'
                        ? 'Voltar ao item no estoque'
                        : undefined
                }
                onDetailBackOverride={
                  reservationsReturnOrigin !== null ? handleReturnFromReservation : undefined
                }
                onOpenInventoryItem={handleOpenOriginInventoryItemFromReservation}
                onOpenAcquisition={handleOpenOriginAcquisitionFromReservation}
                onOpenFinance={handleOpenFinanceFromReservation}
                onConvertToSale={handleConvertReservationToSale}
                onOpenSale={handleOpenSaleFromReservation}
                onSessionExpired={handleSessionExpired}
              />
            ) : activeSection === 'vendas' ? (
              <SalesSection
                userId={user.id}
                companyId={company.companyId}
                service={salesService}
                inventoryService={inventoryService}
                initialSaleId={salesInitialId}
                initialItemIds={salesInitialItemIds}
                initialReservationId={salesInitialReservationId}
                initialView={salesInitialView}
                initialQuery={destination?.sale}
                detailBackLabel={
                  salesReturnOrigin?.kind === 'inteligencia'
                    ? 'Voltar à inteligência'
                    : salesReturnOrigin?.kind === 'financeiro'
                    ? 'Voltar ao financeiro'
                    : salesReturnOrigin?.kind === 'reservas'
                      ? 'Voltar à reserva'
                      : salesReturnOrigin?.kind === 'trocas'
                        ? salesReturnOrigin.exchangeId
                          ? 'Voltar à troca'
                          : 'Voltar às trocas'
                        : salesReturnOrigin?.kind === 'estoque'
                          ? 'Voltar ao item no estoque'
                          : undefined
                }
                onDetailBackOverride={
                  salesReturnOrigin !== null ? handleReturnFromSale : undefined
                }
                onViewedSaleChange={handleViewedSaleChange}
                onOpenInventoryItem={handleOpenOriginInventoryItemFromSale}
                onOpenAcquisition={handleOpenOriginAcquisitionFromSale}
                onOpenReservation={handleOpenOriginReservationFromSale}
                onOpenExchange={handleOpenExchangeFromSale}
                onOpenFinance={handleOpenFinanceFromSale}
                onSessionExpired={handleSessionExpired}
              />
            ) : activeSection === 'trocas' ? (
              <ExchangesSection
                userId={user.id}
                companyId={company.companyId}
                service={exchangesService}
                initialExchangeId={exchangesInitialId}
                initialDeliveredItemIds={exchangesInitialDeliveredItemIds}
                initialView={exchangesInitialView}
                detailBackLabel={
                  exchangesReturnOrigin?.kind === 'financeiro'
                    ? 'Voltar ao financeiro'
                    : exchangesReturnOrigin?.kind === 'vendas'
                      ? exchangesReturnOrigin.saleId
                        ? 'Voltar à venda'
                        : 'Voltar às vendas'
                      : exchangesReturnOrigin?.kind === 'estoque'
                        ? 'Voltar ao item no estoque'
                        : undefined
                }
                onDetailBackOverride={
                  exchangesReturnOrigin !== null ? handleReturnFromExchange : undefined
                }
                onViewedExchangeChange={handleViewedExchangeChange}
                onOpenInventoryItem={handleOpenOriginInventoryItemFromExchange}
                onOpenAcquisition={handleOpenOriginAcquisitionFromExchange}
                onOpenSale={handleOpenSaleFromExchange}
                onOpenFinance={handleOpenFinanceFromExchange}
                onSessionExpired={handleSessionExpired}
              />
            ) : activeSection === 'financeiro' ? (
              <FinanceSection
                userId={user.id}
                companyId={company.companyId}
                companyName={company.companyName}
                service={financeService}
                accountantPackageDeps={accountantPackageDeps}
                initialObligationId={selectedObligationId}
                focusFiscalLimit={focusFiscalLimit}
                focusMeiObligations={focusMeiObligations}
                closingDestination={financeClosingDestination}
                onClosingDestinationConsumed={() => setFinanceClosingDestination(undefined)}
                initialQuery={destination?.finance}
                onOpenAcquisition={handleOpenOriginAcquisitionFromFinance}
                onOpenInventoryItem={handleOpenOriginInventoryItemFromFinance}
                onOpenReservation={handleOpenReservationFromFinance}
                onOpenSale={handleOpenSaleFromFinance}
                onOpenExchange={handleOpenExchangeFromFinance}
                onSessionExpired={handleSessionExpired}
              />
            ) : activeSection === 'inteligencia' ? (
              <AnalyticsScreen
                key={`${user.id}:${company.companyId}:${migrationSessionNonce}`}
                userId={user.id}
                companyId={company.companyId}
                timezone={company.timezone}
                service={analyticsService}
                queryWarrantyCostReport={queryWarrantyCostReport}
                queryIncomeStatement={queryIncomeStatement}
                queryMonthlyEquity={queryMonthlyEquity}
                rankingsService={rankingsService}
                initialRankingsQuery={destination?.rankings?.query}
                initialRankingMetric={destination?.rankings?.metric}
                performanceService={performanceService}
                initialPerformanceView={performanceView?.scopeKey === analyticsScope ? performanceView : undefined}
                openPerformanceOnMount={openPerformanceOnMount}
                onPerformanceViewChange={handlePerformanceViewChange}
                onOpenAcquisitionFromPerformance={handleOpenAcquisitionFromPerformance}
                initialQuery={analyticsView?.scope === analyticsScope ? analyticsView.query : undefined}
                initialSelectedMonth={
                  analyticsView?.scope === analyticsScope ? analyticsView.selectedMonth : null
                }
                onViewChange={handleAnalyticsViewChange}
                onSessionExpired={handleSessionExpired}
                onPendingMarkerChanged={handlePeriodClosingPendingMarkerChanged}
                onOpenSale={handleOpenSaleFromAnalytics}
                onOpenInventoryItem={handleOpenInventoryItemFromAnalytics}
                onOpenAcquisition={handleOpenAcquisitionFromAnalytics}
                onOpenChecklistTarget={handleOpenClosingChecklistTarget}
                onGenerateAccountantPackage={(month) => {
                  handleSelectNavSection('financeiro')
                  setFinanceClosingDestination({ target: 'accountant_package', month })
                }}
              />
            ) : activeSection === 'importacao' ? (
              <MigrationSection
                key={`${user.id}:${company.companyId}:${migrationSessionNonce}`}
                userId={user.id}
                companyId={company.companyId}
                confirmationService={migrationConfirmationService ?? undefined}
                openingService={migrationOpeningService ?? undefined}
                initialStep={destination?.opening}
                onSessionExpired={handleSessionExpired}
                onPendingMarkerChanged={handleMigrationPendingMarkerChanged}
                parseBrowserMigrationBatch={
                  parseBrowserMigrationBatchOverride === undefined
                    ? parseBrowserMigrationBatch
                    : (parseBrowserMigrationBatchOverride ?? undefined)
                }
              />
            ) : null}
                </SectionResources>
                </DocumentsContext.Provider>
              </Suspense>
            </AppErrorBoundary>
            </div>
          </main>
        </div>
      </div>

      <MobileNavigation activeSection={activeSection} alertsQueueCount={alertsQueueCount} onSelect={handleSelectNavSection} />
    </div>
  )
}

function MobileNavigation({ activeSection, alertsQueueCount, onSelect }: {
  activeSection: NavSectionId
  alertsQueueCount: number | null
  onSelect: (section: NavSectionId) => void
}) {
  const [open, setOpen] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const lastRef = useRef<HTMLButtonElement>(null)
  const queueLabel = alertsQueueLabel(alertsQueueCount)
  const activeMenuId = navMenuIdOf(activeSection)
  const moreIsCurrent = MOBILE_MORE_ITEMS.some((item) => item.id === activeMenuId)

  useLayoutEffect(() => {
    if (!open) return
    const dialog = dialogRef.current!
    const trigger = triggerRef.current
    dialog.showModal()
    closeRef.current?.focus()
    const desktop = window.matchMedia?.('(min-width: 64rem)')
    const closeOnDesktop = () => {
      if (desktop?.matches) setOpen(false)
    }
    desktop?.addEventListener('change', closeOnDesktop)
    return () => {
      desktop?.removeEventListener('change', closeOnDesktop)
      dialog.close()
      trigger?.focus()
    }
  }, [open])

  const itemClass = (current: boolean) => current
    ? 'bg-[var(--hm-action-soft)] text-[var(--hm-action-soft-text)]'
    : 'text-[var(--hm-text-secondary)] hover:bg-[var(--hm-surface-subtle)] hover:text-[var(--hm-text)]'
  const barButton = 'flex min-h-12 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 py-1.5 text-[10px] font-semibold leading-tight transition-colors sm:gap-1 sm:px-2 sm:text-xs'
  const badge = queueLabel && <span aria-hidden="true" className="hm-mobile-nav-badge">{alertsQueueCount}</span>

  return (
    <>
      <nav
        aria-label="Navegação inferior"
        className="hm-safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-[var(--hm-border)] bg-[var(--hm-sidebar)]/95 backdrop-blur-xs lg:hidden"
      >
        <div className="mx-auto grid max-w-lg grid-cols-5 gap-0.5 px-1 pt-1.5 sm:gap-1 sm:px-2">
          {MOBILE_NAV_ITEMS.map((item) => {
            const isCurrent = activeMenuId === item.id
            const itemQueueLabel = item.id === 'estoque' ? queueLabel : null
            return (
              <button
                key={item.id}
                type="button"
                aria-current={isCurrent ? 'page' : undefined}
                aria-label={itemQueueLabel ? `${item.label}, ${itemQueueLabel}` : undefined}
                onClick={() => onSelect(item.id)}
                className={barButton + ' ' + itemClass(isCurrent)}
              >
                <span className="relative">
                  {renderNavIcon(item.id)}
                  {itemQueueLabel ? badge : null}
                </span>
                <span className="max-w-full truncate">{item.label}</span>
              </button>
            )
          })}
          <button
            ref={triggerRef}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls="mobile-more"
            aria-current={moreIsCurrent ? 'page' : undefined}
            onClick={() => setOpen(true)}
            className={barButton + ' ' + itemClass(moreIsCurrent)}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5">
              <circle cx="5" cy="12" r="1.75" />
              <circle cx="12" cy="12" r="1.75" />
              <circle cx="19" cy="12" r="1.75" />
            </svg>
            <span>Mais</span>
          </button>
        </div>
      </nav>
      <dialog
        ref={dialogRef}
        id="mobile-more"
        aria-labelledby="mobile-more-title"
        className="hm-mobile-sheet"
        onCancel={(event) => {
          event.preventDefault()
          setOpen(false)
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) setOpen(false)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return
          if (event.shiftKey && event.target === closeRef.current) {
            event.preventDefault()
            lastRef.current?.focus()
          } else if (!event.shiftKey && event.target === lastRef.current) {
            event.preventDefault()
            closeRef.current?.focus()
          }
        }}
      >
        <div className="hm-mobile-sheet-panel hm-safe-bottom">
          <div className="flex items-center justify-between gap-3 px-2">
            <h2 id="mobile-more-title" className="text-base font-semibold">Mais seções</h2>
            <button ref={closeRef} type="button" className="min-h-11 rounded-lg px-3 text-sm" onClick={() => setOpen(false)}>
              Fechar
            </button>
          </div>
          {MOBILE_MORE_ITEMS.map((item, index) => (
            <button
              key={item.id}
              ref={index === MOBILE_MORE_ITEMS.length - 1 ? lastRef : undefined}
              type="button"
              aria-current={activeMenuId === item.id ? 'page' : undefined}
              onClick={() => {
                setOpen(false)
                onSelect(item.id)
              }}
              className={'flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold ' + itemClass(activeMenuId === item.id)}
            >
              {renderNavIcon(item.id)}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </dialog>
    </>
  )
}

export default App
