import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import type { AcquisitionsService } from './acquisitions/types'
import {
  BI01_CLOSING_COMMAND_TYPE,
  type AnalyticsService,
  type Bi02AnalyticsService,
  type Bi03AnalyticsService,
} from './analytics'
import {
  PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX,
  loadPendingPeriodClosingCommandMarker,
  savePendingPeriodClosingCommandMarker,
} from './analytics/pendingPeriodClosingCommandStorage'
import { clearAllPendingPeriodClosingSessionState } from './components/analytics'
import { createFixturePeriodClosingService } from './components/analytics/periodClosingFixtures'
import { createFixtureBi03Service, LOTS } from './components/analytics/acquisition-performance/performanceFixtures'
import { createFixtureBi02Service } from './components/analytics/rankings/rankingsFixtures'
import { createFakeOpeningService } from './components/migration/openingTestService'
import {
  clearAllPendingOpeningCommandMarkers,
  savePendingOpeningCommandMarker,
} from './migration'
import {
  clearAllPendingSaleCommandMarkers,
  savePendingSaleCommandMarker,
} from './sales/pendingSaleCommandStorage'
import type {
  AuthChangeEvent,
  AuthService,
  AuthSessionUser,
  AuthorizedCompany,
} from './auth/types'
import {
  FIXTURE_COMPANY_ID,
  createFixtureAnalyticsService,
} from './components/analytics/analyticsFixtures'
import { createService as createMockSalesService } from './components/sales/saleTestService'
import { saleDetail, saleSummary } from './components/sales/saleTestFixtures'
import { parseMoneyCents } from './domain/contracts'
import type { InventoryService } from './inventory/types'
import { DARK_MEDIA_QUERY } from './theme/theme'

const OWNER: AuthSessionUser = { id: 'user-1', email: 'owner@exemplo.invalid' }

function stubMatchMedia() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: false,
      media: query === DARK_MEDIA_QUERY ? DARK_MEDIA_QUERY : query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    })),
  )
}

function createAuth(company: Partial<AuthorizedCompany> = {}, user: AuthSessionUser = OWNER) {
  let currentUser: AuthSessionUser | null = user
  let currentCompany: AuthorizedCompany = {
    companyId: FIXTURE_COMPANY_ID,
    companyName: 'Loja Inteligência BI-01',
    role: 'owner',
    timezone: 'America/Sao_Paulo',
    ...company,
  }
  const listeners = new Set<(event: AuthChangeEvent, user: AuthSessionUser | null) => void>()
  const service: AuthService = {
    getSessionUser: vi.fn(async () => currentUser),
    getAuthorizedCompany: vi.fn(async () => ({ status: 'authorized' as const, company: currentCompany })),
    signInWithPassword: vi.fn(async (email: string) => {
      currentUser = { ...OWNER, email }
      return { ok: true as const }
    }),
    requestPasswordReset: vi.fn(async () => ({ ok: true as const })),
    completeRecovery: vi.fn(async () => ({ ok: true as const })),
    updatePassword: vi.fn(async () => ({ ok: true as const })),
    signOutLocal: vi.fn(async () => {
      currentUser = null
      for (const listener of listeners) listener('SIGNED_OUT', null)
    }),
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    rejectPublicSignUp() {
      throw new Error('Cadastro público desabilitado.')
    },
  }
  return {
    service,
    switchCompany(next: Partial<AuthorizedCompany>) {
      currentCompany = { ...currentCompany, ...next }
    },
    emitAuthChange(event: AuthChangeEvent, nextUser: AuthSessionUser | null) {
      currentUser = nextUser
      for (const listener of listeners) listener(event, nextUser)
    },
  }
}

const SALE_ID = 's-mar-1'
const ITEM_ID = 'gpu-3060'
const ACQUISITION_ID = 'acq-lote-gpu-02'

function inventoryRow() {
  return {
    item: {
      id: ITEM_ID,
      company_id: FIXTURE_COMPANY_ID,
      origin_acquisition_id: ACQUISITION_ID,
      sku: 'HW-GPU-3060',
      category: 'GPU',
      title: 'RTX 3060 12 GB',
      brand: 'NVIDIA',
      model: 'RTX 3060',
      serial_number: null,
      condition: 'used' as const,
      operational_status: 'sold' as const,
      entry_date: '2026-02-05',
      currency_code: 'BRL' as const,
      allocated_cost_cents: parseMoneyCents(119000),
      listed_price_cents: parseMoneyCents(179000),
      notes: null,
      recorded_by_source: 'user' as const,
      created_by: 'user-1',
      recorded_at: '2026-02-05T10:00:00Z',
      updated_at: '2026-03-06T10:00:00Z',
      version: 3,
    },
    origin: null,
    costState: 'declared' as const,
    directCostCents: parseMoneyCents(0),
    directCostEntryCount: 0,
    totalCostCents: parseMoneyCents(119000),
    isPhysical: false,
    isAvailable: false,
    ageState: 'known' as const,
    ageDays: 30,
  }
}

function createInventory(): InventoryService {
  const row = inventoryRow()
  return {
    queryInventory: vi.fn(async () => ({
      ok: true as const,
      data: {
        items: [row],
        filtered: { total: 1, physical: 0, available: 0, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
        company: { total: 1, physical: 0, available: 0, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
        businessDate: '2026-07-12',
        timezone: 'America/Sao_Paulo',
        limit: 25,
        offset: 0,
        page: 0,
        pageCount: 1,
      },
    })),
    listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
    getItemDetail: vi.fn(async () => ({
      ok: true as const,
      data: { row, origin: null, events: [], costEntries: [], businessDate: '2026-07-12', timezone: 'America/Sao_Paulo' },
    })),
    changeListedPrice: vi.fn(),
    checkPriceChange: vi.fn(),
    abandonPriceChange: vi.fn(),
  }
}

function createAcquisitions(): AcquisitionsService {
  return {
    listAcquisitions: vi.fn(async () => ({ ok: true as const, data: [] })),
    getAcquisitionDetail: vi.fn(async () => ({
      ok: true as const,
      data: {
        acquisition: {
          id: ACQUISITION_ID,
          company_id: FIXTURE_COMPANY_ID,
          acquisition_type: 'lot' as const,
          title: 'Lote de 4 GPUs usadas',
          status: 'open' as const,
          competence_date: '2026-02-05',
          currency_code: 'BRL' as const,
          contracted_amount_cents: parseMoneyCents(420000),
          direct_freight_cents: null,
          freight_mode: 'not_declared' as const,
          cost_allocation_method: 'manual' as const,
          cost_allocated_at: '2026-02-05T10:00:00Z',
          notes: null,
          source_system: 'app' as const,
          recorded_by_source: 'user' as const,
          created_by: 'user-1',
          recorded_at: '2026-02-05T10:00:00Z',
          updated_at: '2026-02-05T10:00:00Z',
        },
        items: [],
        events: [],
        allocatedSumCents: parseMoneyCents(420000),
        allocationStatus: 'allocated' as const,
      },
    })),
    createAcquisition: vi.fn(),
    completeInitialCostAllocation: vi.fn(),
  }
}

function renderApp(options: {
  readonly auth?: ReturnType<typeof createAuth>
  readonly analytics?: AnalyticsService | null
  readonly rankings?: Bi02AnalyticsService | null
  readonly performance?: Bi03AnalyticsService | null
  readonly migrationOpening?: ReturnType<typeof createFakeOpeningService> | null
} = {}) {
  const auth = options.auth ?? createAuth()
  const analytics = options.analytics === undefined ? createFixtureAnalyticsService() : options.analytics
  const sales = createMockSalesService()
  sales.getSaleDetail.mockResolvedValue({
    ok: true,
    data: saleDetail({ sale: saleSummary({ id: SALE_ID, customerName: 'Comprador Inteligência' }) }),
  })
  const inventory = createInventory()
  const acquisitions = createAcquisitions()
  const view = render(
    <App
      authServiceOverride={auth.service}
      acquisitionsServiceOverride={acquisitions}
      inventoryServiceOverride={inventory}
      financeServiceOverride={null}
      reservationsServiceOverride={null}
      salesServiceOverride={sales}
      exchangesServiceOverride={null}
      migrationConfirmationServiceOverride={null}
      migrationOpeningReviewServiceOverride={options.migrationOpening ?? null}
      analyticsServiceOverride={analytics}
      rankingsServiceOverride={options.rankings ?? null}
      performanceServiceOverride={options.performance ?? null}
      configurationIssueOverride={null}
    />,
  )
  return { ...view, auth, analytics, sales, inventory, acquisitions, user: userEvent.setup() }
}

async function openIntelligence(user: ReturnType<typeof userEvent.setup>) {
  const sidebar = await screen.findByRole('navigation', { name: 'Navegação principal' })
  await user.click(within(sidebar).getByRole('button', { name: 'Inteligência' }))
  await screen.findByRole('heading', { level: 1, name: 'Inteligência' })
  await screen.findByRole('heading', { name: 'Série mensal' })
}

function marchRow() {
  return within(screen.getByRole('table', { name: /Meses da janela/ })).getByRole('row', { name: /^mar\/2026/ })
}

async function openMarchEvidence(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(marchRow()).getByRole('button', { name: /Ver evidências de março de 2026/ }))
  return screen.findByRole('heading', { name: 'Evidências de março de 2026' })
}

describe('App · BI-01 Inteligência', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    clearAllPendingPeriodClosingSessionState()
    clearAllPendingOpeningCommandMarkers()
    clearAllPendingSaleCommandMarkers()
    window.history.replaceState(null, '', '/')
    stubMatchMedia()
    // Só a data é simulada: o relógio de timers segue real para o userEvent e o testing-library.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-12T15:00:00.000Z'))
  })

  afterEach(() => {
    clearAllPendingPeriodClosingSessionState()
    clearAllPendingOpeningCommandMarkers()
    clearAllPendingSaleCommandMarkers()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('acesso e janela inicial', () => {
    it('abre pela navegação lateral, atalho do Início e mantém exatamente seis destinos na barra inferior', async () => {
      const { user } = renderApp()

      const bottomNav = await screen.findByRole('navigation', { name: 'Navegação inferior' })
      expect(within(bottomNav).getAllByRole('button')).toHaveLength(6)
      expect(within(bottomNav).queryByRole('button', { name: 'Inteligência' })).not.toBeInTheDocument()

      // Celular: o Início oferece o atalho; a barra inferior segue com seis destinos.
      await user.click(await screen.findByRole('button', { name: 'Abrir inteligência' }))
      expect(await screen.findByRole('heading', { level: 1, name: 'Inteligência' })).toBeInTheDocument()
      expect(within(bottomNav).getAllByRole('button')).toHaveLength(6)

      // Desktop: a navegação lateral marca o destino atual.
      const sidebar = screen.getByRole('navigation', { name: 'Navegação principal' })
      expect(within(sidebar).getAllByRole('button')).toHaveLength(11)
      expect(within(sidebar).getByRole('button', { name: 'Inteligência' })).toHaveAttribute('aria-current', 'page')
      expect(screen.queryByRole('navigation', { name: 'Seções da Inteligência' })).not.toBeInTheDocument()
    })

    it('abre rankings somente após selecionar a área e preserva a seleção ao voltar da visão mensal', async () => {
      const rankings = createFixtureBi02Service()
      const { user } = renderApp({ rankings })
      await openIntelligence(user)

      const navigation = within(screen.getByRole('navigation', { name: 'Seções da Inteligência' }))
      const monthlyButton = navigation.getByRole('button', { name: 'Visão mensal' })
      const rankingsButton = navigation.getByRole('button', { name: 'Rankings' })
      expect(monthlyButton).toHaveAttribute('aria-pressed', 'true')
      expect(rankings.calls).toEqual([])

      await user.click(rankingsButton)
      expect(rankingsButton).toHaveAttribute('aria-pressed', 'true')
      expect(await screen.findByRole('heading', { level: 1, name: 'Inteligência · rankings' })).toBeVisible()
      const profitTab = await screen.findByRole('tab', { name: 'Maior lucro total' })
      await user.click(profitTab)
      expect(profitTab).toHaveAttribute('aria-selected', 'true')
      expect(rankings.calls).toHaveLength(1)

      await user.click(monthlyButton)
      expect(screen.getByRole('heading', { name: 'Série mensal' })).toBeVisible()
      expect(profitTab).not.toBeVisible()

      await user.click(rankingsButton)
      expect(profitTab).toBeVisible()
      expect(profitTab).toHaveAttribute('aria-selected', 'true')
      expect(rankings.calls).toHaveLength(1)
    })

    it('consulta desempenho sob demanda e restaura a ficha do lote ao voltar da aquisição', async () => {
      const performance = createFixtureBi03Service()
      const { user, acquisitions } = renderApp({ performance })
      await openIntelligence(user)

      const navigation = within(screen.getByRole('navigation', { name: 'Seções da Inteligência' }))
      expect(navigation.queryByRole('button', { name: 'Rankings' })).not.toBeInTheDocument()
      expect(performance.calls).toEqual([])
      await user.click(navigation.getByRole('button', { name: 'Desempenho das aquisições' }))
      const openLot = await screen.findByRole('button', { name: 'Ver ficha de PC de giro rápido' })
      await user.click(openLot)
      const detail = await screen.findByRole('heading', { name: 'Ficha · PC de giro rápido' })
      expect(detail).toBeVisible()
      expect(performance.calls).toEqual([{ companyId: FIXTURE_COMPANY_ID, query: {} }])

      await user.click(screen.getByRole('button', { name: 'Abrir aquisição' }))
      await waitFor(() => expect(acquisitions.getAcquisitionDetail).toHaveBeenCalledWith(FIXTURE_COMPANY_ID, LOTS.quick))
      await user.click(await screen.findByRole('button', { name: 'Voltar à inteligência' }))
      const restored = await screen.findByRole('heading', { name: 'Ficha · PC de giro rápido' })
      await waitFor(() => expect(restored).toHaveFocus())
      await user.click(screen.getByRole('button', { name: 'Voltar à lista' }))
      const restoredOpener = screen.getByRole('button', { name: 'Ver ficha de PC de giro rápido' })
      await waitFor(() => expect(restoredOpener).toHaveFocus())
    })

    it('calcula a janela inicial pelo dia de negócio no fuso da empresa, não pelo fuso do computador', async () => {
      // 2026-08-01 01:30 UTC ainda é 31/07 em São Paulo, mas já é agosto em Tóquio.
      vi.setSystemTime(new Date('2026-08-01T01:30:00.000Z'))
      const sp = createFixtureAnalyticsService()
      const first = renderApp({ analytics: sp })
      await openIntelligence(first.user)
      await waitFor(() => expect(sp.calls.length).toBeGreaterThan(0))
      expect(sp.calls[0]).toMatchObject({ source: 'operational', startMonth: '2026-02', endMonth: '2026-07' })
      first.unmount()

      const tokyo = createFixtureAnalyticsService()
      const second = renderApp({
        auth: createAuth({ timezone: 'Asia/Tokyo' }),
        analytics: tokyo,
      })
      await openIntelligence(second.user)
      await waitFor(() => expect(tokyo.calls.length).toBeGreaterThan(0))
      expect(tokyo.calls[0]).toMatchObject({ startMonth: '2026-03', endMonth: '2026-08' })
    })

    it('usa America/Sao_Paulo quando o fuso cadastrado é inválido, como o backend', async () => {
      vi.setSystemTime(new Date('2026-08-01T01:30:00.000Z'))
      const service = createFixtureAnalyticsService()
      const { user } = renderApp({ auth: createAuth({ timezone: 'Marte/Olympus' }), analytics: service })
      await openIntelligence(user)
      await waitFor(() => expect(service.calls.length).toBeGreaterThan(0))
      expect(service.calls[0]).toMatchObject({ endMonth: '2026-07' })
    })

    it('informa a indisponibilidade quando o serviço de inteligência está desligado, sem consultar nada', async () => {
      const { user } = renderApp({ analytics: null })
      const sidebar = await screen.findByRole('navigation', { name: 'Navegação principal' })
      await user.click(within(sidebar).getByRole('button', { name: 'Inteligência' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('O serviço de inteligência não está disponível')
    })
  })

  describe('atalhos com retorno à consulta de origem', () => {
    it('Venda, Estoque e Aquisição voltam à Inteligência com o mês e a janela filtrados', async () => {
      const service = createFixtureAnalyticsService()
      const { user, sales, inventory, acquisitions } = renderApp({ analytics: service })
      await openIntelligence(user)

      // Filtra por categoria e escolhe março: é essa consulta que precisa voltar intacta.
      await user.click(screen.getByRole('button', { name: 'Últimos 12 meses' }))
      await user.selectOptions(screen.getByLabelText('Categoria'), 'GPU')
      await user.click(screen.getByRole('button', { name: 'Aplicar consulta' }))
      await waitFor(() => expect(service.calls.at(-1)).toMatchObject({ category: 'GPU', startMonth: '2025-08' }))
      const queryBefore = service.calls.at(-1)

      await openMarchEvidence(user)
      const units = screen.getByRole('list', { name: 'Unidades vendidas no mês' })

      // Venda
      await user.click(within(units).getByRole('button', { name: 'Ver venda de HW-GPU-3060' }))
      await waitFor(() => expect(sales.getSaleDetail).toHaveBeenCalledWith(FIXTURE_COMPANY_ID, SALE_ID))
      await user.click(await screen.findByRole('button', { name: 'Voltar à inteligência' }))
      expect(await screen.findByRole('heading', { name: 'Evidências de março de 2026' })).toBeInTheDocument()
      expect(screen.getByLabelText('Categoria')).toHaveValue('GPU')
      expect(service.calls.at(-1)).toEqual(queryBefore)

      // Estoque
      await user.click(
        within(screen.getByRole('list', { name: 'Unidades vendidas no mês' })).getByRole('button', {
          name: 'Ver unidade HW-GPU-3060',
        }),
      )
      await waitFor(() => expect(inventory.getItemDetail).toHaveBeenCalledWith(FIXTURE_COMPANY_ID, ITEM_ID))
      await user.click(await screen.findByRole('button', { name: 'Voltar à inteligência' }))
      expect(await screen.findByRole('heading', { name: 'Evidências de março de 2026' })).toBeInTheDocument()
      expect(screen.getByLabelText('Categoria')).toHaveValue('GPU')

      // Aquisição
      await user.click(
        within(screen.getByRole('list', { name: 'Unidades vendidas no mês' })).getByRole('button', {
          name: 'Ver aquisição de origem de HW-GPU-3060',
        }),
      )
      await waitFor(() => expect(acquisitions.getAcquisitionDetail).toHaveBeenCalled())
      await user.click(await screen.findByRole('button', { name: 'Voltar à inteligência' }))
      expect(await screen.findByRole('heading', { name: 'Evidências de março de 2026' })).toBeInTheDocument()
      expect(screen.getByLabelText('Categoria')).toHaveValue('GPU')
      expect(service.calls.at(-1)).toEqual(queryBefore)
    })

    it('a consulta guardada também volta quando o usuário retorna pelo menu', async () => {
      const service = createFixtureAnalyticsService()
      const { user } = renderApp({ analytics: service })
      await openIntelligence(user)
      await user.click(screen.getByRole('button', { name: 'Últimos 12 meses' }))
      await user.click(screen.getByRole('button', { name: 'Aplicar consulta' }))
      await waitFor(() => expect(service.calls.at(-1)).toMatchObject({ startMonth: '2025-08' }))

      const sidebar = screen.getByRole('navigation', { name: 'Navegação principal' })
      await user.click(within(sidebar).getByRole('button', { name: 'Estoque' }))
      await screen.findByRole('heading', { level: 1, name: /Estoque/ })
      await user.click(within(sidebar).getByRole('button', { name: 'Inteligência' }))
      await screen.findByRole('heading', { name: 'Série mensal' })
      expect(service.calls.at(-1)).toMatchObject({ startMonth: '2025-08', endMonth: '2026-07' })
    })
  })

  describe('isolamento de sessão e empresa', () => {
    it('descarta a consulta guardada ao sair e não a entrega a outra sessão', async () => {
      const service = createFixtureAnalyticsService()
      const { user, auth } = renderApp({ analytics: service })
      await openIntelligence(user)
      await user.click(screen.getByRole('button', { name: 'Últimos 12 meses' }))
      await user.click(screen.getByRole('button', { name: 'Aplicar consulta' }))
      await waitFor(() => expect(service.calls.at(-1)).toMatchObject({ startMonth: '2025-08' }))

      await user.click(screen.getAllByRole('button', { name: 'Sair' })[0]!)
      await screen.findByRole('heading', { name: /Entrar/i })
      expect(auth.service.signOutLocal).toHaveBeenCalled()

      await user.type(screen.getByLabelText(/E-mail/i), 'outra@exemplo.invalid')
      await user.type(screen.getByLabelText('Senha'), 'SenhaSegura123!')
      await user.click(screen.getByRole('button', { name: /^Entrar$/ }))
      const sidebarAgain = await screen.findByRole('navigation', { name: 'Navegação principal' })
      await user.click(within(sidebarAgain).getByRole('button', { name: 'Inteligência' }))
      await screen.findByRole('heading', { name: 'Série mensal' })
      expect(service.calls.at(-1)).toMatchObject({ startMonth: '2026-02', endMonth: '2026-07' })
    })

    it('consulta somente a empresa autenticada e recusa dados de outra empresa', async () => {
      const service = createFixtureAnalyticsService()
      const spy = vi.spyOn(service, 'queryMonthlyMetrics')
      const { user } = renderApp({
        auth: createAuth({ companyId: '22222222-2222-4222-8222-222222222222' }),
        analytics: service,
      })
      await openIntelligence(user).catch(() => undefined)
      await waitFor(() => expect(spy).toHaveBeenCalled())
      for (const call of spy.mock.calls) {
        expect(call[0]).toBe('22222222-2222-4222-8222-222222222222')
      }
      expect(await screen.findByText(/Empresa fora do escopo/)).toBeInTheDocument()
      expect(screen.queryByRole('table', { name: /Meses da janela/ })).not.toBeInTheDocument()
    })
  })

  describe('fechamento mensal BI-01 integrado ao App', () => {
    function listClosingStorageKeys(): string[] {
      const keys: string[] = []
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const key = window.sessionStorage.key(i)
        if (key?.startsWith(`${PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX}:`)) {
          keys.push(key)
        }
      }
      return keys
    }

    async function openJuneEvidence(user: ReturnType<typeof userEvent.setup>) {
      const table = screen.getByRole('table', { name: /Meses da janela/ })
      const juneRow = within(table).getByRole('row', { name: /^jun\/2026/ })
      await user.click(within(juneRow).getByRole('button', { name: /Ver evidências de junho de 2026/ }))
      return screen.findByRole('heading', { name: 'Evidências de junho de 2026' })
    }

    it('passa userId={user.id} ao AnalyticsScreen, escopa o marcador opaco por (usuário, empresa) e limpa tudo ao sair', async () => {
      const closingService = createFixturePeriodClosingService()
      closingService.setNextConfirmHandler(async () => ({
        ok: false,
        code: 'network',
        message: 'Conexão perdida após envio.',
      }))

      const { user } = renderApp({ analytics: closingService })
      await openIntelligence(user)
      await openJuneEvidence(user)

      await user.click(screen.getByRole('button', { name: /Conferir e fechar mês/i }))
      await screen.findByRole('heading', { name: /Conferência de fechamento · junho de 2026/i })
      await user.type(screen.getByLabelText(/Observação do fechamento/i), 'Nota sensível de teste 987654')
      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))

      await screen.findByRole('heading', { name: /Confirmação de fechamento pendente · junho de 2026/i })

      const expectedStorageKey = `${PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX}:${OWNER.id}:${FIXTURE_COMPANY_ID}`
      expect(listClosingStorageKeys()).toEqual([expectedStorageKey])
      const raw = window.sessionStorage.getItem(expectedStorageKey) ?? ''
      expect(raw).not.toContain('__session__')
      expect(raw).not.toContain('Nota sensível')
      expect(raw).not.toContain('987654')

      // Logout limpa marcador em sessionStorage e reinicia controlador em memória.
      await user.click(screen.getAllByRole('button', { name: 'Sair' })[0]!)
      await screen.findByRole('heading', { name: /Entrar/i })
      expect(listClosingStorageKeys()).toHaveLength(0)
      expect(loadPendingPeriodClosingCommandMarker(OWNER.id, FIXTURE_COMPANY_ID)).toBeNull()
    })

    it('abre Inteligência automaticamente após F5 apenas para marcador do mesmo usuário e empresa, sem reenviar, e recupera no servidor', async () => {
      const closingService = createFixturePeriodClosingService()
      const reviewRes = await closingService.reviewPeriodClosing(FIXTURE_COMPANY_ID, {
        source: 'operational',
        competenceYear: 2026,
        competenceMonth: 6,
      })
      expect(reviewRes.ok).toBe(true)
      if (!reviewRes.ok) throw new Error('Falha na revisão da fixture')

      const idempotencyKey = 'bi01-close-app-f5-recover-01'
      const confirmRes = await closingService.confirmPeriodClosing({
        companyId: FIXTURE_COMPANY_ID,
        idempotencyKey,
        source: 'operational',
        competenceYear: 2026,
        competenceMonth: 6,
        expectedEvidenceFingerprint: reviewRes.data.evidence.evidenceFingerprint,
        zeroActivityVerified: false,
        generalExpensesCoverageAttested: true,
        note: 'Fechamento gravado antes do F5',
      })
      expect(confirmRes.ok).toBe(true)
      const confirmsBeforeReload = closingService.confirmCalls.length

      savePendingPeriodClosingCommandMarker(OWNER.id, FIXTURE_COMPANY_ID, {
        commandType: BI01_CLOSING_COMMAND_TYPE,
        idempotencyKey,
        source: 'operational',
        competenceKey: '2026-06',
        evidenceFingerprint: reviewRes.data.evidence.evidenceFingerprint,
        startedAt: '2026-07-12T15:00:00.000Z',
      })

      const performance = createFixtureBi03Service()
      const { user } = renderApp({ analytics: closingService, performance })

      expect(await screen.findByRole('heading', { level: 1, name: 'Inteligência' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Visão mensal' })).toHaveAttribute('aria-pressed', 'true')
      expect(performance.calls).toEqual([])
      expect(
        await screen.findByRole('heading', { name: /Confirmação de fechamento pendente · junho de 2026/i }),
      ).toBeInTheDocument()
      expect(screen.getByText(/Retomada após recarga\./i)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Reenviar com a mesma chave/i })).not.toBeInTheDocument()
      expect(closingService.confirmCalls).toHaveLength(confirmsBeforeReload)

      await user.click(screen.getByRole('button', { name: /Verificar no servidor/i }))
      expect(
        await screen.findByText(/Fechamento já registrado e recuperado sem duplicação/i),
      ).toBeInTheDocument()
      expect(closingService.checkCalls).toEqual([idempotencyKey])
      expect(closingService.confirmCalls).toHaveLength(confirmsBeforeReload)
      expect(listClosingStorageKeys()).toHaveLength(0)
    })

    it('não abre Inteligência automaticamente quando o marcador pertence a outro usuário ou outra empresa', async () => {
      const closingService = createFixturePeriodClosingService()
      const fp = 'a'.repeat(64)
      savePendingPeriodClosingCommandMarker('outro-usuario', FIXTURE_COMPANY_ID, {
        commandType: BI01_CLOSING_COMMAND_TYPE,
        idempotencyKey: 'bi01-close-other-user',
        source: 'operational',
        competenceKey: '2026-06',
        evidenceFingerprint: fp,
        startedAt: '2026-07-12T15:00:00.000Z',
      })
      savePendingPeriodClosingCommandMarker(OWNER.id, 'outra-empresa-id', {
        commandType: BI01_CLOSING_COMMAND_TYPE,
        idempotencyKey: 'bi01-close-other-company',
        source: 'operational',
        competenceKey: '2026-06',
        evidenceFingerprint: fp,
        startedAt: '2026-07-12T15:00:00.000Z',
      })

      renderApp({ analytics: closingService })

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Loja Inteligência BI-01' }),
      ).toBeInTheDocument()
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(screen.queryByRole('heading', { level: 1, name: 'Inteligência' })).not.toBeInTheDocument()
      expect(closingService.confirmCalls).toHaveLength(0)
      expect(closingService.checkCalls).toHaveLength(0)
    })

    it('respeita a prioridade dos fluxos pendentes existentes (MIG-03 abertura e NEG-02 venda precedem BI-01 fechamento)', async () => {
      const closingService = createFixturePeriodClosingService()
      const openingService = createFakeOpeningService()
      const fp = 'b'.repeat(64)

      savePendingPeriodClosingCommandMarker(OWNER.id, FIXTURE_COMPANY_ID, {
        commandType: BI01_CLOSING_COMMAND_TYPE,
        idempotencyKey: 'bi01-close-lower-priority-mig03',
        source: 'operational',
        competenceKey: '2026-06',
        evidenceFingerprint: fp,
        startedAt: '2026-07-12T15:00:00.000Z',
      })
      savePendingOpeningCommandMarker(OWNER.id, FIXTURE_COMPANY_ID, {
        commandType: 'confirm_opening',
        idempotencyKey: 'mig03-open-higher-priority',
        reviewVersion: 'rev-synthetic-01',
        startedAt: '2026-07-12T15:00:00.000Z',
      })

      const first = renderApp({ analytics: closingService, migrationOpening: openingService })
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Preparar planilhas para importação' }),
      ).toBeInTheDocument()
      expect(screen.queryByRole('heading', { level: 1, name: 'Inteligência' })).not.toBeInTheDocument()
      first.unmount()

      // Agora testa prioridade da NEG-02 venda sobre BI-01 fechamento.
      clearAllPendingOpeningCommandMarkers()
      savePendingSaleCommandMarker(OWNER.id, FIXTURE_COMPANY_ID, {
        commandType: 'confirm_sale',
        idempotencyKey: 'neg02-sale-higher-priority',
        startedAt: '2026-07-12T15:00:00.000Z',
      })

      const second = renderApp({ analytics: closingService })
      const sidebar = await screen.findByRole('navigation', { name: 'Navegação principal' })
      await waitFor(() =>
        expect(within(sidebar).getByRole('button', { name: 'Vendas' })).toHaveAttribute(
          'aria-current',
          'page',
        ),
      )
      expect(screen.queryByRole('heading', { level: 1, name: 'Inteligência' })).not.toBeInTheDocument()
      second.unmount()
    })

    it('limpa o estado de fechamento na troca direta de empresa/usuário e em session_expired', async () => {
      const closingService = createFixturePeriodClosingService()
      closingService.setNextConfirmHandler(async () => ({
        ok: false,
        code: 'network',
        message: 'Rede instável',
      }))

      const auth = createAuth()
      const { user } = renderApp({ auth, analytics: closingService })
      await openIntelligence(user)
      await openJuneEvidence(user)

      await user.click(screen.getByRole('button', { name: /Conferir e fechar mês/i }))
      await screen.findByRole('heading', { name: /Conferência de fechamento · junho de 2026/i })
      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))
      await screen.findByRole('heading', { name: /Confirmação de fechamento pendente · junho de 2026/i })
      expect(listClosingStorageKeys()).toHaveLength(1)

      // Troca direta de empresa na sessão ativa (sem passar por logout): deve limpar tudo.
      auth.switchCompany({
        companyId: '22222222-2222-4222-8222-222222222222',
        companyName: 'Loja Inteligência Beta',
      })
      act(() => {
        auth.emitAuthChange('TOKEN_REFRESHED', OWNER)
      })

      await waitFor(() => expect(listClosingStorageKeys()).toHaveLength(0))
      expect(
        screen.queryByRole('heading', { name: /Confirmação de fechamento pendente/i }),
      ).not.toBeInTheDocument()

      // Volta para a empresa da fixture e provoca session_expired na confirmação.
      auth.switchCompany({
        companyId: FIXTURE_COMPANY_ID,
        companyName: 'Loja Inteligência BI-01',
      })
      act(() => {
        auth.emitAuthChange('TOKEN_REFRESHED', OWNER)
      })
      await screen.findByRole('heading', { name: 'Série mensal' })
      await openJuneEvidence(user)
      await user.click(screen.getByRole('button', { name: /Conferir e fechar mês/i }))
      await screen.findByRole('heading', { name: /Conferência de fechamento · junho de 2026/i })

      closingService.setNextConfirmHandler(async () => ({
        ok: false,
        code: 'session_expired',
        message: 'Sessão expirada.',
      }))
      await user.click(screen.getByRole('button', { name: 'Confirmar fechamento' }))

      await screen.findByRole('heading', { name: /Entrar/i })
      expect(auth.service.signOutLocal).toHaveBeenCalled()
      expect(listClosingStorageKeys()).toHaveLength(0)
    })
  })
})
