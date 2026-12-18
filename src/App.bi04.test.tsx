import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import type { AuthService } from './auth/types'
import { createFixtureAnalyticsService, FIXTURE_COMPANY_ID } from './components/analytics/analyticsFixtures'
import {
  createFixtureDashboardService,
  FIXTURE_BUSINESS_DATE,
  openingState,
} from './components/dashboard/dashboardFixtures'
import { createService, listPage, summary } from './components/reservations/reservationTestFixtures'
import type { ReservationsService } from './reservations/types'
import type { FinanceService } from './finance/types'

const salesModule = vi.hoisted(() => {
  let finish = () => {}
  const pending = new Promise<void>((resolve) => { finish = resolve })
  return { finish, pending }
})

vi.mock('./components/sales/SalesSection', async () => {
  await salesModule.pending
  return { SalesSection: () => <h1>Vendas carregadas</h1> }
})

function renderDashboard(
  service = createFixtureDashboardService(),
  reservations?: ReservationsService,
  finance?: FinanceService,
) {
  const analyticsService = createFixtureAnalyticsService()
  const authService: AuthService = {
    getSessionUser: async () => ({ id: 'user-1', email: 'owner@exemplo.invalid' }),
    getAuthorizedCompany: async () => ({
      status: 'authorized',
      company: {
        companyId: FIXTURE_COMPANY_ID,
        companyName: 'Loja do Painel',
        role: 'owner',
        timezone: 'America/Sao_Paulo',
      },
    }),
    signInWithPassword: vi.fn(),
    requestPasswordReset: vi.fn(),
    completeRecovery: vi.fn(),
    updatePassword: vi.fn(),
    signOutLocal: vi.fn(async () => undefined),
    subscribe: () => () => undefined,
    rejectPublicSignUp: () => {
      throw new Error('Cadastro desabilitado.')
    },
  }
  render(
    <App
      authServiceOverride={authService}
      configurationIssueOverride={null}
      dashboardServiceOverride={service}
      reservationsServiceOverride={reservations}
      analyticsServiceOverride={analyticsService}
      financeServiceOverride={finance}
    />,
  )
  return { analyticsService, authService, service, user: userEvent.setup() }
}

beforeEach(() => {
  vi.setSystemTime(new Date(`${FIXTURE_BUSINESS_DATE}T15:00:00Z`))
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('App · Painel', () => {
  it.each([true, false])('mostra o Caixa conforme a abertura que o Painel já leu (%s)', async confirmed => {
    const service = createFixtureDashboardService(confirmed ? {
      openingState: { status: 'loaded', data: openingState() },
    } : {})
    const queryCashBoxes = vi.fn<NonNullable<FinanceService['queryCashBoxes']>>(async (companyId, month) => ({
      ok: true,
      data: {
        companyId, month, basisPoints: null, januaryRate: null, missing: '0', events: [],
        balances: { free: '15000', tax_reserve: '0', warranty_reserve: '0', emergency_reserve: '0', available_profit: '0' },
        period: { recommended: null, received: '0', saved: '0', used: '0' },
        year: { recommended: null, received: '0', saved: '0', used: '0' },
      },
    }))
    renderDashboard(service, undefined, {
      queryCashBoxes,
      queryOverview: vi.fn(),
      getObligationDetail: vi.fn(),
      createObligation: vi.fn(),
      recordSettlement: vi.fn(),
      checkCommandResult: vi.fn(),
      abandonCommand: vi.fn(),
    })

    const name = confirmed ? /^Caixa: R\$\s150,00/ : /^Caixa: Saldo a conferir.*Sem saldo inicial conferido/
    expect(await screen.findByRole('link', { name }, { timeout: 4000 })).toBeVisible()
    expect(queryCashBoxes).toHaveBeenCalledOnce()
    expect(service.calls).toHaveLength(1)
  })

  it('abre Reservas pelo Início com o vencimento inclusivo e separa as vencidas', async () => {
    const reservations = createService()
    const near = summary({ id: 'near', customerName: 'Cliente do prazo', expiresOn: '2027-01-02' })
    const later = summary({ id: 'later', customerName: 'Cliente do mês seguinte', expiresOn: '2027-01-03' })
    const expired = summary({ id: 'expired', customerName: 'Cliente com reserva vencida', displayState: 'expired_pending', expiresOn: '2026-12-29' })
    const base = listPage({ companyId: FIXTURE_COMPANY_ID, businessDate: '2026-12-30' })
    reservations.listReservations.mockImplementation(async (_companyId, query) => ({
      ok: true,
      data: {
        ...base,
        totals: { ...base.totals, expiredPendingCount: 1 },
        items: query?.status === 'expired_pending' ? [expired] : query?.page === 0 ? [later] : [near],
        hasMore: query?.status === 'open' && query.page === 0,
      },
    }))
    const { user } = renderDashboard(undefined, reservations)
    // Inclui a partida do App inteiro (cerca de 500 ms com a máquina livre): o limite padrão de 1 s
    // não dá margem quando a suíte completa disputa a CPU.
    await user.click(await screen.findByRole('button', { name: /1 reserva vence em até 3 dias/ }, { timeout: 4000 }))
    expect(await screen.findByText('Cliente do prazo')).toBeVisible()
    expect(screen.queryByText('Cliente do mês seguinte')).not.toBeInTheDocument()
    expect(screen.getByText('Vence até 02/01/2027')).toBeVisible()
    const nav = screen.getByRole('navigation', { name: 'Navegação inferior' })
    // MENU-01: o id antigo 'reservas' abre o item Vendas com a aba Reservas selecionada.
    expect(within(nav).getByRole('button', { name: 'Vendas' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('tab', { name: 'Reservas' })).toHaveAttribute('aria-selected', 'true')
    await user.click(within(nav).getByRole('button', { name: 'Início' }))
    await user.click(await screen.findByRole('button', { name: /1 reserva vencida aguardando decisão/ }))
    expect(await screen.findByText('Cliente com reserva vencida')).toBeVisible()
    expect(reservations.listReservations).toHaveBeenLastCalledWith(
      FIXTURE_COMPANY_ID, expect.objectContaining({ status: 'expired_pending', page: 0 }),
    )
    expect(screen.queryByText('Cliente do prazo')).not.toBeInTheDocument()
  })

  it('mantém a navegação visível enquanto carrega uma seção', async () => {
    const { user } = renderDashboard()
    const nav = await screen.findByRole('navigation', { name: 'Navegação inferior' })
    try {
      await user.click(within(nav).getByRole('button', { name: 'Vendas' }))
      const loading = await screen.findByText('Carregando…')
      expect(loading).toHaveAttribute('role', 'status')
      expect(nav).toBeVisible()
      expect(within(nav).getByRole('button', { name: 'Vendas' })).toHaveAttribute('aria-current', 'page')
    } finally {
      salesModule.finish()
    }
    expect(await screen.findByRole('heading', { name: 'Vendas carregadas' })).toBeVisible()
    expect(screen.queryByText('Carregando…')).not.toBeInTheDocument()
  })

  it('abre o estoque com o recorte compatível e volta ao Painel com o filtro aplicado', async () => {
    const { user, service } = renderDashboard()

    await user.click(await screen.findByRole('button', { name: 'Recorte e filtros' }, { timeout: 5000 }))
    await user.type(screen.getByLabelText('Categoria'), 'GPU')
    await user.click(screen.getByRole('button', { name: 'Aplicar recorte' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir estoque físico' }))
    expect(screen.getByText(/ainda não tem filtro exato por categoria/)).toHaveAttribute('role', 'status')
    expect(screen.getByRole('main')).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Voltar ao início' }))
    await screen.findByRole('button', { name: 'Remover filtro de categoria' })
    expect(screen.getByRole('main')).toHaveFocus()
    expect(service.calls.at(-1)).toMatchObject({
      companyId: FIXTURE_COMPANY_ID,
      query: { filters: { category: 'GPU' } },
    })
    expect(screen.getByRole('button', { name: 'Importação' })).toBeVisible()
  })

  it('abre Inteligência pelo menu com o Painel disponível', async () => {
    const { user } = renderDashboard()
    await user.click(await screen.findByRole('button', { name: 'Inteligência' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Inteligência' }, { timeout: 5000 })).toBeVisible()
    expect(within(screen.getByRole('navigation', { name: 'Navegação inferior' })).getAllByRole('button')).toHaveLength(5)
  })

  it('encerra a sessão quando a consulta do Painel expira', async () => {
    const service = createFixtureDashboardService({}, () =>
      Promise.resolve({ ok: false, code: 'session_expired', message: 'Sessão expirada.' }),
    )
    const { authService } = renderDashboard(service)

    await waitFor(() => expect(authService.signOutLocal).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('heading', { name: /Entrar no Lote a Lote/i })).toBeVisible()
  })

  it('desmonta a Inteligência e evita novas leituras enquanto a saída da sessão está pendente', async () => {
    const { analyticsService, authService, service, user } = renderDashboard()
    let finishLogout!: () => void
    vi.mocked(authService.signOutLocal).mockImplementationOnce(
      () => new Promise<void>((resolve) => { finishLogout = resolve }),
    )

    const sidebar = await screen.findByRole('complementary', { name: 'Navegação lateral do aplicativo' })
    await user.click(within(sidebar).getByRole('button', { name: 'Inteligência' }))
    await screen.findByRole('heading', { name: 'Série mensal' }, { timeout: 5000 })
    const analyticsReads = analyticsService.calls.length
    await user.click(within(sidebar).getByRole('button', { name: 'Sair' }))
    expect(screen.getByRole('status')).toHaveTextContent('Encerrando sessão')
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(analyticsService.calls).toHaveLength(analyticsReads)
    expect(service.calls).toHaveLength(1)

    await act(async () => { finishLogout() })
    expect(await screen.findByRole('heading', { name: /Entrar no Lote a Lote/i })).toBeVisible()
  })
})
