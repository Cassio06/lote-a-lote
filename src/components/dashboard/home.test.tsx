import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Bi04CompetenceMonthView } from '../../analytics'
import { readDashboardDestination } from '../../app/dashboardNavigation'
import { listPage, summary } from '../reservations/reservationTestFixtures'
import type { ReservationsService } from '../../reservations/types'
import { DashboardSection, type DashboardSectionProps } from './DashboardSection'
import { createDefaultDashboardQuery } from './dashboardModel'
import { createFixtureDashboardReport, createFixtureDashboardService, fixtureLotReport, FIXTURE_BUSINESS_DATE, FIXTURE_COMPANY_ID, FIXTURE_USER_ID } from './dashboardFixtures'
import { displayValue, homeSummary, stockAgeRange } from './homeModel'

const query = createDefaultDashboardQuery(FIXTURE_BUSINESS_DATE)
const report = createFixtureDashboardReport(query)

function point(key: Bi04CompetenceMonthView['competenceKey'], value: bigint): Bi04CompetenceMonthView {
  return {
    ...report.result.focusMonth!,
    competenceKey: key,
    closingStatus: 'closed',
    coverageStatus: 'complete',
    realizedProfit: { status: 'available', value },
  }
}

describe('Início · dados de apresentação', () => {
  it('compara com a competência anterior e identifica mês parcial', () => {
    const november = point('2026-11', 10000n)
    const december = { ...point('2026-12', 11800n), closingStatus: 'open_partial' as const }
    const summary = homeSummary(december, [november, december])
    expect(summary).toMatch(/Dezembro \(parcial\) está 18(?:,0{1,2})?% acima de novembro/)
    const onlyDaysElapsed: Bi04CompetenceMonthView = {
      ...december,
      coverageStatus: 'partial_period',
      realizedProfit: {
        status: 'partial', knownValue: 11800n, knownRecordCount: 1,
        unavailableRecordCount: 0, reason: 'partial_period_coverage',
      },
    }
    expect(homeSummary(onlyDaysElapsed, [november])).toBe(summary)
    expect(homeSummary({ ...onlyDaysElapsed, coverageStatus: 'partial_period_and_cost' }, [november])).toContain('Acompanhe')
    expect(homeSummary(point('2026-12', 9000n), [november])).toMatch(/10(?:,0{1,2})?% abaixo de novembro/)
    expect(homeSummary(point('2026-12', 10000n), [november])).toContain('mesmo lucro')
    expect(homeSummary(december, [point('2026-10', 10000n)])).toContain('Acompanhe')
    expect(homeSummary(december, [point('2026-11', 0n)])).toContain('Acompanhe')
    expect(homeSummary(null, [])).toContain('Acompanhe')
  })

  it('mantém os limites D-08 e a faixa ausente', () => {
    expect([0, 15, 16, 30, 31, 45, 46, 170].map((age) => stockAgeRange(age)?.min))
      .toEqual([0, 0, 16, 16, 31, 31, 46, 46])
    expect(stockAgeRange(null)).toBeNull()
    expect(stockAgeRange(-1)).toBeNull()
    expect(stockAgeRange(3.5)).toBeNull()
  })

  it('formata zero e preserva a lacuna', () => {
    const format = vi.fn(String)
    expect(displayValue(null, format)).toBe('Sem dado')
    expect(format).not.toHaveBeenCalled()
    expect(displayValue(0n, format)).toBe('0')
  })
})

function renderHome(service = createFixtureDashboardService(), props: Partial<DashboardSectionProps> = {}) {
  render(<DashboardSection
    userId={FIXTURE_USER_ID}
    companyId={FIXTURE_COMPANY_ID}
    service={service}
    initialView={{ scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query }}
    onNavigate={vi.fn()}
    onSessionExpired={vi.fn()}
    {...props}
  />)
}

describe('Início · estados da leitura', () => {
  it('abre as listas de triagem e peças sem preço com filtros que correspondem às contagens', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    renderHome(undefined, {
      stock: { status: 'unavailable', readAttention: async () => ({ pendingInspection: 5, missingPrice: 2 }) },
      onNavigate,
    })
    await user.click(await screen.findByRole('button', { name: /5 unidades aguardando triagem/ }))
    expect(readDashboardDestination(onNavigate.mock.lastCall![0]).inventory).toMatchObject({
      status: 'pending_inspection', page: 0,
    })
    await user.click(screen.getByRole('button', { name: /2 peças sem preço/ }))
    expect(readDashboardDestination(onNavigate.mock.lastCall![0]).inventory).toMatchObject({
      status: 'physical', priceMode: 'missing', page: 0,
    })
  })

  it('conta os vencimentos em todas as páginas e passa filtros distintos para as reservas', async () => {
    const user = userEvent.setup()
    const onOpenReservations = vi.fn()
    const first = listPage({ companyId: FIXTURE_COMPANY_ID, businessDate: '2026-12-30', hasMore: true, items: [
      summary({ expiresOn: '2026-12-30' }),
      summary({ expiresOn: '2027-01-03' }),
    ] })
    const second = listPage({
      ...first, hasMore: false, totals: { ...first.totals, expiredPendingCount: 4 }, items: [
        summary({ expiresOn: '2027-01-02' }),
        summary({ expiresOn: '2026-12-29', displayState: 'expired_pending' }),
      ],
    })
    const listReservations = vi.fn<ReservationsService['listReservations']>()
      .mockResolvedValueOnce({ ok: true, data: first })
      .mockResolvedValueOnce({ ok: true, data: second })
    renderHome(undefined, { reservationsService: { listReservations }, onOpenReservations })
    await user.click(await screen.findByRole('button', { name: /2 reservas vencem em até 3 dias/ }))
    expect(listReservations.mock.calls.map(([, filter]) => filter)).toEqual([
      { status: 'open', limit: 100, page: 0 },
      { status: 'open', limit: 100, page: 1 },
    ])
    expect(onOpenReservations).toHaveBeenLastCalledWith({ status: 'open', expiresThrough: '2027-01-02' })
    const expired = screen.getByRole('button', { name: /4 reservas vencidas/ })
    expect(expired.querySelector('span[aria-hidden="true"]')).toHaveClass('bg-[var(--hm-attention)]')
    await user.click(expired)
    expect(onOpenReservations).toHaveBeenLastCalledWith({ status: 'expired_pending' })
  })

  it('reúne os zeros confirmados em uma linha e omite uma contagem indisponível', async () => {
    renderHome(undefined, { stock: { status: 'unavailable', readAttention: async () => ({ pendingInspection: 0, missingPrice: null }) } })
    expect(await screen.findByText('Tudo em dia · triagem')).toBeVisible()
    expect(screen.queryByRole('button', { name: /aguardando triagem|peças sem preço/ })).toBeNull()
  })

  it('informa carregamento antes da chegada de indicadores', () => {
    renderHome(createFixtureDashboardService({}, () => new Promise(() => {})))
    expect(screen.getByText('Carregando o Painel…')).toHaveAttribute('role', 'status')
    expect(screen.queryByRole('region', { name: 'Indicadores do resultado' })).toBeNull()
  })

  it('sem mês com resultado, o lucro aparece como indisponível com o motivo, sem texto solto e sem zero', async () => {
    const empty = createFixtureDashboardReport(query, { bi03: fixtureLotReport(true) })
    renderHome(createFixtureDashboardService({}, async () => ({
      ok: true, data: { ...empty, result: { ...empty.result, focusMonth: null, series: [] } },
    })))
    const region = await screen.findByRole('region', { name: 'Indicadores do resultado' })
    expect(screen.queryByText('Nenhum resultado para o recorte.')).toBeNull()
    const profit = within(region).getByText('Lucro do mês').parentElement!
    expect(profit).toHaveTextContent('Indisponível')
    expect(profit).toHaveTextContent('Nenhum mês com vendas conferidas neste recorte')
    expect(profit).not.toHaveTextContent(/R\$\s*0,00/)
    const analyses = screen.getByText('Ver análises do negócio').closest('details')
    expect(analyses).not.toHaveAttribute('open')
    expect(screen.getByText('Sem dados de resultado no período.')).not.toBeVisible()
  })

  it('distingue margem indisponível de lucro zero confirmado', async () => {
    const focusMonth = {
      ...point('2026-07', 0n),
      coverageStatus: 'zero_activity_confirmed' as const,
      marginPercent: { status: 'unavailable' as const, value: null, reason: 'no_sales_in_period' as const },
    }
    renderHome(createFixtureDashboardService({}, async () => ({
      ok: true, data: { ...report, result: { ...report.result, focusMonth, series: [focusMonth] } },
    })))
    const region = await screen.findByRole('region', { name: 'Indicadores do resultado' })
    expect(within(region).getByText('Lucro do mês').parentElement).toHaveTextContent(/R\$\s*0,00/)
    expect(within(region).queryByText(/Indicadores indisponíveis no período.*Margem/)).toBeNull()
    expect(within(region).queryByRole('term', { name: 'Margem' })).toBeNull()
  })

  it('mostra erro recuperável sem exibir dados de outra consulta', async () => {
    renderHome(createFixtureDashboardService({}, async () => ({ ok: false, code: 'unknown', message: 'Falha sintética.' })))
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha sintética.')
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Indicadores do resultado' })).toBeNull()
  })
})

describe('AUD-D · caixa e lucro do mês no topo do Início', () => {
  it('mostra lucro (por lote) e caixa (pela data do pagamento) em indicadores separados', async () => {
    renderHome()
    const region = await screen.findByRole('region', { name: 'Indicadores do resultado' })
    const profit = within(region).getByText('Lucro do mês').parentElement!
    const cash = within(region).getByText('Caixa do mês').parentElement!
    expect(profit).toHaveTextContent('Só conta lotes já pagos')
    expect(cash).toHaveTextContent('Pela data do pagamento ou recebimento')
    expect(cash).toHaveTextContent(/Entrou .* saiu .* de 01\/07\/2026 a 12\/07\/2026/)
    expect(profit).not.toBe(cash)
    // O bloco vem antes de "Para hoje".
    const today = screen.getByRole('heading', { name: 'Para hoje' })
    expect(region.compareDocumentPosition(today) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('caixa indisponível não vira R$ 0,00 e informa o que falta', async () => {
    const finance = {
      ...report.finance,
      cashWindowFlow: {
        ...report.finance.cashWindowFlow,
        status: 'unavailable' as const,
        reason: 'legacy_history_does_not_create_cash_entries' as const,
        entryCount: null,
        inflowsCents: null,
        outflowsCents: null,
        netCashFlowCents: null,
      },
    }
    renderHome(createFixtureDashboardService({}, async () => ({ ok: true, data: { ...report, finance } })))
    const region = await screen.findByRole('region', { name: 'Indicadores do resultado' })
    const cash = within(region).getByText('Caixa do mês').parentElement!
    expect(cash).toHaveTextContent('Indisponível')
    expect(cash).toHaveTextContent('Histórico legado não gera movimentações de caixa')
    expect(cash).not.toHaveTextContent(/R\$\s*0,00/)
  })

  it('caixa com janela personalizada deixa de se chamar "do mês"', async () => {
    const flow = report.finance.cashWindowFlow
    const finance = { ...report.finance, cashWindowFlow: { ...flow, window: { startDate: '2026-06-10', endDate: '2026-07-12' } } }
    renderHome(createFixtureDashboardService({}, async () => ({ ok: true, data: { ...report, finance } })))
    const region = await screen.findByRole('region', { name: 'Indicadores do resultado' })
    expect(within(region).getByText('Caixa no período')).toBeVisible()
    expect(within(region).queryByText('Caixa do mês')).toBeNull()
  })
})

describe('Início · contas a pagar no "Para hoje"', () => {
  const payables = (items: { dueDate: string; category: 'das_mei' | null }[]) => vi.fn(async () => ({
    ok: true as const, data: { companyId: FIXTURE_COMPANY_ID, businessDate: '2026-12-18', items },
  }))

  it('avisa o DAS e as contas vencidas ou a vencer em 7 dias, sem "Tudo em dia" para elas', async () => {
    const user = userEvent.setup()
    const onOpenPayables = vi.fn()
    renderHome(undefined, {
      onOpenPayables,
      queryPayables: payables([
        { dueDate: '2026-12-20', category: 'das_mei' },
        { dueDate: '2026-12-10', category: null },
        { dueDate: '2026-12-25', category: null },
        { dueDate: '2026-12-26', category: null },
      ]),
    })
    await user.click(await screen.findByRole('button', { name: /DAS do MEI vence em até 7 dias/ }))
    expect(onOpenPayables).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: /1 conta vencida a pagar/ })).toBeVisible()
    expect(screen.getByRole('button', { name: /1 conta a pagar vence em até 7 dias/ })).toBeVisible()
    expect(screen.queryByText(/Tudo em dia.*contas a pagar/)).toBeNull()
  })

  it('só diz que as contas estão em dia quando a leitura confirma', async () => {
    renderHome(undefined, { queryPayables: payables([{ dueDate: '2027-01-30', category: 'das_mei' }]) })
    expect(await screen.findByText(/Tudo em dia · .*contas a pagar/)).toBeVisible()
  })

  it('informa quando não conseguiu conferir', async () => {
    renderHome(undefined, {
      queryPayables: vi.fn(async () => ({ ok: false as const, code: 'network' as const, message: 'x' })),
    })
    expect(await screen.findByText('Não foi possível conferir as contas a pagar que vencem em até 7 dias.')).toBeVisible()
    expect(screen.queryByText(/Tudo em dia.*contas a pagar/)).toBeNull()
  })
})
