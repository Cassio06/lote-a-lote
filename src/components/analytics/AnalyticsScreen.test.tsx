import { ToastProvider } from '../ui/Toast'
import { render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BI01_CLOSING_COMMAND_TYPE, type Bi02RankingQuery } from '../../analytics'
import { savePendingPeriodClosingCommandMarker } from '../../analytics/pendingPeriodClosingCommandStorage'
import { AnalyticsScreen, clearAllPendingPeriodClosingSessionState } from './index'
import { FIXTURE_COMPANY_ID, createFixtureAnalyticsService } from './analyticsFixtures'
import { createFixturePeriodClosingService } from './periodClosingFixtures'
import { createFixtureBi03Service } from './acquisition-performance/performanceFixtures'
import { createFixtureBi02Service } from './rankings/rankingsFixtures'


function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

const USER_ID = 'user-bi04-test'

const SAMPLE_RANKINGS_QUERY: Bi02RankingQuery = {
  source: 'operational',
  startDate: '2026-01-01',
  endDate: '2026-07-12',
  groupBy: 'brand',
  minSample: 2,
  filters: {
    category: 'GPU',
    brand: null,
    condition: 'all',
    salesChannel: 'all',
  },
}

beforeEach(() => {
  window.sessionStorage.clear()
  clearAllPendingPeriodClosingSessionState()
})

afterEach(() => {
  window.sessionStorage.clear()
  clearAllPendingPeriodClosingSessionState()
  vi.restoreAllMocks()
})

describe('BI-04 · entradas de destinos em AnalyticsScreen', () => {
  it('abre Rankings como primeira aba quando initialRankingsQuery é definida e repassa consulta e métrica ao painel', async () => {
    const analytics = createFixtureAnalyticsService()
    const rankings = createFixtureBi02Service()
    const performance = createFixtureBi03Service()

    render(
      <AnalyticsScreen
        userId={USER_ID}
        companyId={FIXTURE_COMPANY_ID}
        timezone="America/Sao_Paulo"
        service={analytics}
        rankingsService={rankings}
        performanceService={performance}
        initialRankingsQuery={SAMPLE_RANKINGS_QUERY}
        initialRankingMetric="roi"
        onSessionExpired={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: 'Rankings' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Visão mensal' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Desempenho das aquisições' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )

    await waitFor(() => expect(rankings.calls).toContainEqual(SAMPLE_RANKINGS_QUERY))
    expect(performance.calls).toEqual([])

    const tablist = await screen.findByRole('tablist', { name: 'Rankings' })
    expect(within(tablist).getByRole('tab', { name: 'Melhor ROI' })).toHaveAttribute('aria-selected', 'true')
  })

  it('sem initialRankingsQuery, mantém Visão mensal na abertura e aplica initialRankingMetric ao visitar Rankings', async () => {
    const user = userEvent.setup()
    const analytics = createFixtureAnalyticsService()
    const rankings = createFixtureBi02Service()

    render(
      <AnalyticsScreen
        userId={USER_ID}
        companyId={FIXTURE_COMPANY_ID}
        timezone="America/Sao_Paulo"
        service={analytics}
        rankingsService={rankings}
        initialRankingMetric="margin"
        onSessionExpired={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: 'Visão mensal' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Rankings' })).toHaveAttribute('aria-pressed', 'false')
    expect(rankings.calls).toEqual([])

    await user.click(screen.getByRole('button', { name: 'Rankings' }))
    const tablist = await screen.findByRole('tablist', { name: 'Rankings' })
    expect(within(tablist).getByRole('tab', { name: 'Maior margem' })).toHaveAttribute('aria-selected', 'true')
  })

  it('preserva openPerformanceOnMount acima de initialRankingsQuery e ainda repassa os filtros ao abrir Rankings depois', async () => {
    const user = userEvent.setup()
    const analytics = createFixtureAnalyticsService()
    const rankings = createFixtureBi02Service()
    const performance = createFixtureBi03Service()

    render(
      <AnalyticsScreen
        userId={USER_ID}
        companyId={FIXTURE_COMPANY_ID}
        timezone="America/Sao_Paulo"
        service={analytics}
        rankingsService={rankings}
        performanceService={performance}
        initialRankingsQuery={SAMPLE_RANKINGS_QUERY}
        initialRankingMetric="turnover"
        openPerformanceOnMount
        onSessionExpired={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: 'Desempenho das aquisições' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: 'Rankings' })).toHaveAttribute('aria-pressed', 'false')
    expect(rankings.calls).toEqual([])
    await waitFor(() => expect(performance.calls.length).toBeGreaterThan(0))

    await user.click(screen.getByRole('button', { name: 'Rankings' }))
    await waitFor(() => expect(rankings.calls).toContainEqual(SAMPLE_RANKINGS_QUERY))
    const tablist = await screen.findByRole('tablist', { name: 'Rankings' })
    expect(within(tablist).getByRole('tab', { name: 'Giro mais rápido' })).toHaveAttribute('aria-selected', 'true')
  })

  it('preserva prioridade máxima do fluxo pendente mensal sobre openPerformanceOnMount e initialRankingsQuery', async () => {
    const closingService = createFixturePeriodClosingService()
    const rankings = createFixtureBi02Service()
    const performance = createFixtureBi03Service()

    savePendingPeriodClosingCommandMarker(USER_ID, FIXTURE_COMPANY_ID, {
      commandType: BI01_CLOSING_COMMAND_TYPE,
      idempotencyKey: 'bi01-close-priority-screen-01',
      source: 'operational',
      competenceKey: '2026-06',
      evidenceFingerprint: 'a'.repeat(64),
      startedAt: '2026-07-12T15:00:00.000Z',
    })

    render(
      <AnalyticsScreen
        userId={USER_ID}
        companyId={FIXTURE_COMPANY_ID}
        timezone="America/Sao_Paulo"
        service={closingService}
        rankingsService={rankings}
        performanceService={performance}
        initialRankingsQuery={SAMPLE_RANKINGS_QUERY}
        initialRankingMetric="total_profit"
        openPerformanceOnMount
        onSessionExpired={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: 'Visão mensal' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Rankings' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Desempenho das aquisições' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(
      await screen.findByRole('heading', { name: /Confirmação de fechamento pendente · junho de 2026/i }),
    ).toBeInTheDocument()
    expect(rankings.calls).toEqual([])
    expect(performance.calls).toEqual([])
  })

  it('faz fallback limpo para Visão mensal quando initialRankingsQuery é passada sem rankingsService', async () => {
    const analytics = createFixtureAnalyticsService()

    render(
      <AnalyticsScreen
        userId={USER_ID}
        companyId={FIXTURE_COMPANY_ID}
        timezone="America/Sao_Paulo"
        service={analytics}
        rankingsService={null}
        initialRankingsQuery={SAMPLE_RANKINGS_QUERY}
        initialRankingMetric="roi"
        onSessionExpired={vi.fn()}
      />,
    )

    expect(await screen.findByRole('heading', { level: 1, name: 'Inteligência' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Rankings' })).toBeNull()
  })
})

describe('SIM-01 · simulador em AnalyticsScreen', () => {
  it('oferece o Simulador sem serviços extras, abre sob demanda e mantém a visão mensal montada', async () => {
    const user = userEvent.setup()
    window.localStorage.removeItem('lote-a-lote:simulador-crescimento:v1')
    render(
      <AnalyticsScreen
        userId={USER_ID}
        companyId={FIXTURE_COMPANY_ID}
        timezone="America/Sao_Paulo"
        service={createFixtureAnalyticsService()}
        onSessionExpired={vi.fn()}
      />,
    )

    const nav = within(screen.getByRole('navigation', { name: 'Seções da Inteligência' }))
    expect(nav.getByRole('button', { name: 'Visão mensal' })).toHaveAttribute('aria-pressed', 'true')
    expect(nav.queryByRole('button', { name: 'Rankings' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Simulador de crescimento' })).not.toBeInTheDocument()

    await user.click(nav.getByRole('button', { name: 'Simulador' }))
    expect(nav.getByRole('button', { name: 'Simulador' })).toHaveAttribute('aria-pressed', 'true')
    expect(nav.getByRole('button', { name: 'Visão mensal' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('heading', { name: 'Simulador de crescimento' })).toBeVisible()

    await user.click(nav.getByRole('button', { name: 'Visão mensal' }))
    expect(screen.getByRole('heading', { name: 'Simulador de crescimento', hidden: true })).not.toBeVisible()
    window.localStorage.removeItem('lote-a-lote:simulador-crescimento:v1')
  })

  it('oferece a média dos últimos meses só quando a visão mensal tem meses completos', async () => {
    const user = userEvent.setup()
    window.localStorage.removeItem('lote-a-lote:simulador-crescimento:v1')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-12T15:00:00.000Z'))
    try {
      render(
        <AnalyticsScreen
          userId={USER_ID}
          companyId={FIXTURE_COMPANY_ID}
          timezone="America/Sao_Paulo"
          service={createFixtureAnalyticsService()}
          onSessionExpired={vi.fn()}
        />,
      )
      await screen.findByRole('heading', { name: 'Série mensal' })
      await user.click(screen.getByRole('button', { name: 'Simulador' }))
      const useRecent = await screen.findByRole('button', { name: 'Usar meus últimos 3 meses' })
      await user.click(useRecent)
      const [revenue] = screen.getAllByLabelText('Faturamento mensal (R$)')
      expect([(revenue as HTMLInputElement).value, (screen.getAllByLabelText('Margem bruta (%)')[0] as HTMLInputElement).value]).toEqual(['4.380,00', '32,95'])
    } finally {
      vi.useRealTimers()
      window.localStorage.removeItem('lote-a-lote:simulador-crescimento:v1')
    }
  })
})

describe('DRE-01 · aba Resultado do mês', () => {
  it('só consulta o resultado quando a aba é aberta, sem criar item de menu', async () => {
    const user = userEvent.setup()
    const queryIncomeStatement = vi.fn().mockResolvedValue({ ok: false, code: 'unknown', message: 'Falha sintética' })
    render(
      <AnalyticsScreen
        userId={USER_ID}
        companyId={FIXTURE_COMPANY_ID}
        timezone="America/Sao_Paulo"
        service={createFixtureAnalyticsService()}
        queryIncomeStatement={queryIncomeStatement}
        onSessionExpired={vi.fn()}
      />,
    )
    expect(queryIncomeStatement).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Resultado do mês' }))
    expect(await screen.findByText('Falha sintética')).toBeVisible()
    expect(queryIncomeStatement).toHaveBeenCalledWith(FIXTURE_COMPANY_ID, expect.any(String), expect.any(String))
  })
})

describe('PAT-01 · aba Patrimônio', () => {
  it('fica ao lado do Resultado do mês e só consulta quando é aberta', async () => {
    const user = userEvent.setup()
    const queryMonthlyEquity = vi.fn().mockResolvedValue({ ok: false, code: 'unknown', message: 'Falha do patrimônio' })
    render(
      <AnalyticsScreen
        userId={USER_ID}
        companyId={FIXTURE_COMPANY_ID}
        timezone="America/Sao_Paulo"
        service={createFixtureAnalyticsService()}
        queryIncomeStatement={vi.fn()}
        queryMonthlyEquity={queryMonthlyEquity}
        onSessionExpired={vi.fn()}
      />,
    )
    expect(queryMonthlyEquity).not.toHaveBeenCalled()
    const tabs = within(screen.getByRole('navigation', { name: 'Seções da Inteligência' }))
      .getAllByRole('button').map((button) => button.textContent)
    expect(tabs.indexOf('Patrimônio')).toBe(tabs.indexOf('Resultado do mês') + 1)
    await user.click(screen.getByRole('button', { name: 'Patrimônio' }))
    expect(await screen.findByText('Falha do patrimônio')).toBeVisible()
    expect(queryMonthlyEquity).toHaveBeenCalledWith(FIXTURE_COMPANY_ID, expect.any(String), expect.any(String))
  })
})
