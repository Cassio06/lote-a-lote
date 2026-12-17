import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { savePendingCommandMarker } from './acquisitions/pendingCommandStorage'
import { PENDING_MARKER_PREFIXES, hasPendingCommand } from './app/pendingCommands'
import type { AuthChangeEvent, AuthService, AuthSessionUser } from './auth/types'
import { savePendingFinanceCommandMarker } from './finance/pendingFinanceCommandStorage'
import { savePendingPriceChangeMarker } from './inventory/pendingPriceChangeStorage'

// Sem substitutos de serviço, o aplicativo baixa cada serviço só quando a seção ou uma pendência pede.
const mocks = vi.hoisted(() => {
  const ok = (data: unknown) => vi.fn(async () => ({ ok: true as const, data }))
  const network = () => ({ ok: false as const, code: 'network' as const, message: 'Sem conexão.' })
  return {
    acquisitions: {
      checkIdempotentCommandResult: vi.fn(async () => network()),
    },
    inventory: { checkPriceChange: vi.fn(async () => network()) },
    stockAlerts: { evaluateOnAppOpen: vi.fn(async () => network()) },
    fiscalRevenueRpc: vi.fn(async () => ({ data: null, error: null })),
    factories: {
      acquisitions: vi.fn(),
      inventory: vi.fn(),
      finance: vi.fn(),
      reservations: vi.fn(),
      sales: vi.fn(),
      exchanges: vi.fn(),
      migrationConfirmation: vi.fn(),
      migrationOpening: vi.fn(),
      analytics: vi.fn(),
      stockAlerts: vi.fn(),
      dashboard: vi.fn(),
    },
    resets: {
      exchange: vi.fn(),
      adjustments: vi.fn(),
      finance: vi.fn(),
      migration: vi.fn(),
      opening: vi.fn(),
      reservation: vi.fn(),
      sale: vi.fn(),
      periodClosing: vi.fn(),
    },
    ok,
  }
})

vi.mock('./app/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./app/config')>()),
  getAppConfig: () => ({
    appName: 'Lote a Lote',
    supabase: { url: 'http://127.0.0.1:1', publishableKey: 'chave-publica-de-teste' },
    configurationIssue: null,
  }),
}))
vi.mock('./lib/supabaseClient', () => ({
  createAppSupabaseClient: () => ({ cliente: 'de-teste', rpc: mocks.fiscalRevenueRpc }),
}))

vi.mock('./acquisitions/supabaseAcquisitionsService', () => ({
  createSupabaseAcquisitionsService: (...args: unknown[]) => { mocks.factories.acquisitions(...args); return mocks.acquisitions },
}))
vi.mock('./inventory/supabaseInventoryService', () => ({
  createSupabaseInventoryService: (...args: unknown[]) => { mocks.factories.inventory(...args); return mocks.inventory },
}))
vi.mock('./finance/supabaseFinanceService', () => ({
  createSupabaseFinanceService: (...args: unknown[]) => { mocks.factories.finance(...args); return {} },
}))
vi.mock('./reservations/supabaseReservationsService', () => ({
  createSupabaseReservationsService: (...args: unknown[]) => { mocks.factories.reservations(...args); return {} },
}))
vi.mock('./sales/supabaseSalesService', () => {
  mocks.factories.sales()
  throw new TypeError('Failed to fetch dynamically imported module')
})
vi.mock('./exchanges/supabaseExchangesService', () => ({
  createSupabaseExchangesService: (...args: unknown[]) => { mocks.factories.exchanges(...args); return {} },
}))
vi.mock('./migration/supabaseMigrationConfirmationService', () => ({
  createSupabaseMigrationConfirmationService: (...args: unknown[]) => { mocks.factories.migrationConfirmation(...args); return {} },
}))
vi.mock('./migration/supabaseMigrationOpeningReviewService', () => ({
  createSupabaseMigrationOpeningService: (...args: unknown[]) => { mocks.factories.migrationOpening(...args); return {} },
}))
vi.mock('./analytics/supabaseAnalyticsService', () => ({
  createSupabaseAnalyticsService: (...args: unknown[]) => { mocks.factories.analytics(...args); return {} },
}))
vi.mock('./alerts/supabaseStockAlertsService', () => ({
  createSupabaseStockAlertsService: (...args: unknown[]) => { mocks.factories.stockAlerts(...args); return mocks.stockAlerts },
}))
vi.mock('./analytics/supabaseBi04DashboardService', () => ({
  createSupabaseBi04DashboardService: (...args: unknown[]) => { mocks.factories.dashboard(...args); return {} },
}))

vi.mock('./components/dashboard/DashboardSection', () => ({ DashboardSection: () => <h1>Início de teste</h1> }))
vi.mock('./app/HomeStockLoader', () => ({ HomeStockLoader: () => null }))
vi.mock('./components/acquisitions/AcquisitionsSection', () => ({ AcquisitionsSection: () => <h1>Aquisições de teste</h1> }))
vi.mock('./components/inventory/InventorySection', () => ({ InventorySection: () => <h1>Estoque de teste</h1> }))
vi.mock('./components/sales/SalesSection', () => ({ SalesSection: () => <h1>Vendas de teste</h1> }))

vi.mock('./components/exchanges/pendingExchangeController', () => ({ resetAllPendingExchangeControllers: mocks.resets.exchange }))
vi.mock('./components/adjustments/adjustmentSessionState', () => ({ clearAllAdjustmentSessionState: mocks.resets.adjustments }))
vi.mock('./components/finance/pendingFinanceController', () => ({ resetAllPendingFinanceControllers: mocks.resets.finance }))
vi.mock('./components/migration/pendingMigrationController', () => ({ resetAllPendingMigrationControllers: mocks.resets.migration }))
vi.mock('./components/migration/pendingOpeningController', () => ({ resetAllPendingOpeningControllers: mocks.resets.opening }))
vi.mock('./components/reservations/pendingReservationController', () => ({ resetAllPendingReservationControllers: mocks.resets.reservation }))
vi.mock('./components/sales/pendingSaleController', () => ({ resetAllPendingSaleControllers: mocks.resets.sale }))
vi.mock('./components/analytics/pendingPeriodClosingController', () => ({
  resetAllPendingPeriodClosingControllers: mocks.resets.periodClosing,
  hasPeriodClosingWriteSupport: () => false,
}))

const users: Record<string, AuthSessionUser> = {
  um: { id: 'user-1', email: 'um@exemplo.invalid' },
  dois: { id: 'user-2', email: 'dois@exemplo.invalid' },
}

function createAuth(initial: AuthSessionUser | null) {
  let current = initial
  const listeners = new Set<(event: AuthChangeEvent, user: AuthSessionUser | null) => void>()
  const service: AuthService = {
    getSessionUser: async () => current,
    getAuthorizedCompany: async () => ({
      status: 'authorized',
      company: {
        companyId: current?.id === 'user-2' ? 'comp-2' : 'comp-1',
        companyName: current?.id === 'user-2' ? 'Loja Dois' : 'Loja Um',
        role: 'owner',
        timezone: 'America/Sao_Paulo',
      },
    }),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    signInWithPassword: vi.fn(),
    requestPasswordReset: vi.fn(),
    completeRecovery: vi.fn(),
    updatePassword: vi.fn(),
    signOutLocal: vi.fn(async () => {
      current = null
      for (const listener of listeners) listener('SIGNED_OUT', null)
    }),
    rejectPublicSignUp: () => { throw new Error('Cadastro desabilitado.') },
  }
  return {
    service,
    signIn(user: AuthSessionUser) {
      current = user
      for (const listener of listeners) listener('SIGNED_IN', user)
    },
  }
}

const startedAt = '2026-12-13T10:00:00Z'

function storageKeys() {
  return Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)!)
}

describe('App · serviços e controladores carregados por seção', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    window.history.replaceState(null, '', '/')
    for (const group of Object.values(mocks.factories)) group.mockClear()
    for (const reset of Object.values(mocks.resets)) reset.mockClear()
    mocks.acquisitions.checkIdempotentCommandResult.mockClear()
    mocks.inventory.checkPriceChange.mockClear()
    mocks.stockAlerts.evaluateOnAppOpen.mockClear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('no Início, baixa só o que o Início usa e deixa as outras seções para quando forem abertas', async () => {
    const auth = createAuth(users.um!)
    render(<App authServiceOverride={auth.service} />)

    expect(await screen.findByRole('heading', { name: 'Início de teste' })).toBeVisible()
    expect(mocks.factories.dashboard).toHaveBeenCalledTimes(1)
    expect(mocks.factories.inventory).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(mocks.factories.stockAlerts).toHaveBeenCalledTimes(1))
    expect(mocks.fiscalRevenueRpc).toHaveBeenCalledWith('query_fiscal_revenue', {
      p_company_id: 'comp-1', p_year: null, p_alert_only: true,
    })
    for (const closed of ['acquisitions', 'finance', 'sales', 'exchanges', 'migrationConfirmation',
      'migrationOpening', 'analytics'] as const) {
      expect(mocks.factories[closed], closed).not.toHaveBeenCalled()
    }
  })

  it('abre a seção e só então baixa o serviço dela', async () => {
    const user = userEvent.setup()
    const auth = createAuth(users.um!)
    render(<App authServiceOverride={auth.service} />)
    const nav = await screen.findByRole('navigation', { name: 'Navegação principal' })

    await user.click(within(nav).getByRole('button', { name: 'Aquisições' }))

    expect(await screen.findByRole('heading', { name: 'Aquisições de teste' })).toBeVisible()
    expect(mocks.factories.acquisitions).toHaveBeenCalledTimes(1)
    expect(mocks.factories.finance).toHaveBeenCalledTimes(1)
    expect(mocks.factories.exchanges).not.toHaveBeenCalled()
  })

  it('tenta preparar novamente o serviço quando o módulo foi baixado e sua inicialização falhou', async () => {
    mocks.factories.acquisitions.mockImplementationOnce(() => { throw new Error('Falha de inicialização') })
    const user = userEvent.setup()
    const auth = createAuth(users.um!)
    render(<App authServiceOverride={auth.service} />)
    const nav = await screen.findByRole('navigation', { name: 'Navegação principal' })

    await user.click(within(nav).getByRole('button', { name: 'Aquisições' }))
    await user.click(await screen.findByRole('button', { name: 'Tentar de novo' }))

    expect(await screen.findByRole('heading', { name: 'Aquisições de teste' })).toBeVisible()
    expect(mocks.factories.acquisitions).toHaveBeenCalledTimes(2)
  })

  it('detecta a pendência de aquisição ao abrir, mesmo sem a seção ter sido aberta', async () => {
    savePendingCommandMarker('user-1', 'comp-1', {
      commandType: 'create_acquisition_with_items',
      idempotencyKey: 'chave-da-aquisicao',
      startedAt,
    })
    const auth = createAuth(users.um!)
    render(<App authServiceOverride={auth.service} />)

    await waitFor(() => expect(mocks.acquisitions.checkIdempotentCommandResult).toHaveBeenCalledTimes(1))
    expect(mocks.acquisitions.checkIdempotentCommandResult)
      .toHaveBeenCalledWith('comp-1', 'create_acquisition_with_items', 'chave-da-aquisicao')
    expect(await screen.findByRole('heading', { name: 'Aquisições de teste' })).toBeVisible()
    expect(mocks.factories.acquisitions).toHaveBeenCalledTimes(1)
    // Nada de repetir sozinho enquanto o resultado segue incerto.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
    expect(mocks.acquisitions.checkIdempotentCommandResult).toHaveBeenCalledTimes(1)
  })

  it('detecta a pendência de preço ao abrir, baixando só o serviço de estoque', async () => {
    savePendingPriceChangeMarker('user-1', 'comp-1', {
      commandType: 'change_inventory_item_listed_price',
      idempotencyKey: 'chave-do-preco',
      itemId: 'item-1',
      startedAt,
    })
    const auth = createAuth(users.um!)
    render(<App authServiceOverride={auth.service} />)

    await waitFor(() => expect(mocks.inventory.checkPriceChange).toHaveBeenCalledWith('comp-1', 'chave-do-preco'))
    expect(mocks.factories.acquisitions).not.toHaveBeenCalled()
  })

  it('ao sair, limpa marcadores e controladores de seções que nunca foram abertas', async () => {
    const user = userEvent.setup()
    const auth = createAuth(users.um!)
    render(<App authServiceOverride={auth.service} />)
    await screen.findByRole('heading', { name: 'Início de teste' })

    savePendingFinanceCommandMarker('user-1', 'comp-1', {
      commandType: 'record_financial_settlement',
      idempotencyKey: 'liquidacao',
      obligationId: 'ob-1',
      startedAt,
    })
    sessionStorage.setItem('hm.neg04.pending-inventory-disposal.v1:user-1:comp-1', '{"idempotencyKey":"descarte"}')
    sessionStorage.setItem('hm.neg04.pending-sale-adjustment-command.v1:user-1:comp-1', '{"idempotencyKey":"ajuste"}')
    expect(hasPendingCommand()).toBe(true)

    await user.click(screen.getAllByRole('button', { name: 'Sair' })[0]!)

    expect(await screen.findByRole('button', { name: /Entrar/ })).toBeVisible()
    await waitFor(() => expect(mocks.resets.sale).toHaveBeenCalledTimes(1))
    for (const [name, reset] of Object.entries(mocks.resets)) expect(reset, name).toHaveBeenCalledTimes(1)
    expect(storageKeys()).toEqual([])
    expect(hasPendingCommand()).toBe(false)
    expect(mocks.factories.finance).not.toHaveBeenCalled()
  })

  it('na troca de conta, nada da conta anterior chega à seguinte', async () => {
    const user = userEvent.setup()
    savePendingFinanceCommandMarker('user-1', 'comp-1', {
      commandType: 'record_financial_settlement',
      idempotencyKey: 'liquidacao-da-conta-um',
      obligationId: 'ob-1',
      startedAt,
    })
    const auth = createAuth(users.um!)
    render(<App authServiceOverride={auth.service} />)
    await screen.findByRole('heading', { name: 'Início de teste' })

    await user.click(screen.getAllByRole('button', { name: 'Sair' })[0]!)
    await screen.findByRole('button', { name: /Entrar/ })
    expect(storageKeys()).toEqual([])
    expect(localStorage.getItem('hm.auth.activity:user-1')).toBeNull()

    act(() => auth.signIn(users.dois!))

    expect(await screen.findByRole('heading', { name: 'Início de teste' })).toBeVisible()
    expect(screen.getAllByText('Loja Dois').length).toBeGreaterThan(0)
    expect(screen.queryByText('Loja Um')).toBeNull()
    expect(storageKeys()).toEqual([])
    expect(mocks.acquisitions.checkIdempotentCommandResult).not.toHaveBeenCalled()
    expect(mocks.resets.finance).toHaveBeenCalledTimes(1)
  })

  it('falha ao baixar o serviço de uma seção: oferece recarregar, não repete sozinho e não recarrega sozinho', async () => {
    const reload = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location)
    const user = userEvent.setup()
    const auth = createAuth(users.um!)
    render(<App authServiceOverride={auth.service} />)
    const nav = await screen.findByRole('navigation', { name: 'Navegação principal' })

    await user.click(within(nav).getByRole('button', { name: 'Vendas' }))

    expect(await screen.findByRole('button', { name: 'Recarregar' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)) })
    expect(mocks.factories.sales).toHaveBeenCalledTimes(1)
    expect(reload).not.toHaveBeenCalled()

    // O menu segue funcionando, e voltar à seção não dispara novo laço de tentativas.
    await user.click(within(nav).getByRole('button', { name: 'Início' }))
    expect(await screen.findByRole('heading', { name: 'Início de teste' })).toBeVisible()
    await user.click(within(nav).getByRole('button', { name: 'Vendas' }))
    expect(await screen.findByRole('button', { name: 'Recarregar' })).toBeVisible()
    expect(mocks.factories.sales).toHaveBeenCalledTimes(1)
    expect(reload).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Recarregar' }))
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('marcadores de pendência', () => {
  beforeEach(() => sessionStorage.clear())

  it('toda chave que impede a saída por inatividade é apagada pela limpeza de saída', async () => {
    const { clearAllPendingCommandMarkers } = await import('./acquisitions/pendingCommandStorage')
    const { clearAllPendingPriceChangeMarkers } = await import('./inventory/pendingPriceChangeStorage')
    const { clearAllPendingTechnicalEventMarkers } = await import('./inventory/pendingTechnicalEventStorage')
    const { clearAllPendingFinanceCommandMarkers } = await import('./finance/pendingFinanceCommandStorage')
    const { clearAllPendingDisposalMarkers } = await import('./components/adjustments/pendingDisposalStorage')
    const { clearAllPendingReservationCommandMarkers } = await import('./reservations/pendingReservationCommandStorage')
    const { clearAllPendingSaleCommandMarkers } = await import('./sales/pendingSaleCommandStorage')
    const { clearAllPendingExchangeCommandMarkers } = await import('./exchanges/pendingExchangeCommandStorage')
    const { clearAllPendingMigrationCommandMarkers } = await import('./migration/pendingMigrationCommandStorage')
    const { clearAllPendingOpeningCommandMarkers } = await import('./migration/pendingOpeningCommandStorage')
    const { clearAllPendingPeriodClosingCommandMarkers } = await import('./analytics/pendingPeriodClosingCommandStorage')
    const { clearSaleAdjustmentMarkers } = await import('./app/pendingCommands')

    for (const prefix of PENDING_MARKER_PREFIXES) sessionStorage.setItem(`${prefix}u:c`, '{}')
    sessionStorage.setItem('hm.ui.filtro-qualquer', 'não é pendência')
    expect(hasPendingCommand()).toBe(true)

    for (const clear of [
      clearAllPendingCommandMarkers, clearAllPendingPriceChangeMarkers, clearAllPendingTechnicalEventMarkers,
      clearAllPendingFinanceCommandMarkers, clearAllPendingDisposalMarkers, clearAllPendingReservationCommandMarkers,
      clearAllPendingSaleCommandMarkers, clearAllPendingExchangeCommandMarkers, clearAllPendingMigrationCommandMarkers,
      clearAllPendingOpeningCommandMarkers, clearAllPendingPeriodClosingCommandMarkers, clearSaleAdjustmentMarkers,
    ]) clear()

    expect(storageKeys()).toEqual(['hm.ui.filtro-qualquer'])
    expect(hasPendingCommand()).toBe(false)
  })

  it('sem acesso ao armazenamento, trata como pendente para não encerrar a sessão por engano', () => {
    vi.spyOn(Storage.prototype, 'key').mockImplementation(() => { throw new Error('bloqueado') })
    sessionStorage.setItem('qualquer', '1')
    expect(hasPendingCommand()).toBe(true)
    vi.restoreAllMocks()
  })
})
