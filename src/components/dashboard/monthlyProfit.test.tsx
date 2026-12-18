import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { AnalyticsResult, Bi04MonthlyProfitRead } from '../../analytics'
import { formatBrlCents as formatCents } from '../../domain/acquisitions'
import { DashboardSection, type DashboardSectionProps } from './DashboardSection'
import { createDefaultDashboardQuery } from './dashboardModel'
import {
  createFixtureDashboardReport, createFixtureDashboardService, fixtureLotReport, failedSource, FIXTURE_BUSINESS_DATE, FIXTURE_COMPANY_ID, FIXTURE_OTHER_COMPANY_ID, FIXTURE_USER_ID,
  fixtureMonthlyProfit, monthPart, openingState,
} from './dashboardFixtures'

const query = createDefaultDashboardQuery(FIXTURE_BUSINESS_DATE)
const formatBrlCents = (value: bigint) => formatCents(value).replace(/\s/g, ' ')
const ok = (data: Bi04MonthlyProfitRead): AnalyticsResult<Bi04MonthlyProfitRead> => ({ ok: true, data })

/** Dez meses de planilha (jun/2025 a mar/2026, com um prejuízo), transição em abril e o app depois. */
function tenMonths() {
  const months: Parameters<typeof fixtureMonthlyProfit>[0] = {}
  const keys = ['2025-06', '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03']
  keys.forEach((key, i) => {
    months[key] = { history: monthPart(100_000n + BigInt(i) * 10_000n, 60_000n), closed: true }
  })
  months['2026-01'] = { history: monthPart(20_000n, 35_000n), closed: true }
  months['2026-04'] = { history: monthPart(50_000n, 30_000n), operation: monthPart(100_000n, 70_000n) }
  months['2026-06'] = { operation: monthPart(80_000n, 50_000n), closed: true }
  months['2026-07'] = { operation: monthPart(20_000n, 5_000n) }
  return months
}

function renderHome(service = createFixtureDashboardService({ bi03: fixtureLotReport() }, undefined, async () => ok(fixtureMonthlyProfit(tenMonths()))),
  props: Partial<DashboardSectionProps> = {}) {
  const utils = render(<DashboardSection
    userId={FIXTURE_USER_ID} companyId={FIXTURE_COMPANY_ID} service={service}
    initialView={{ scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query }}
    onNavigate={vi.fn()} onSessionExpired={vi.fn()} {...props}
  />)
  return { service, ...utils }
}

const findCard = () => screen.findByRole('region', { name: 'Lucro por mês' })
const bodyRows = (card: HTMLElement) => within(card).getAllByRole('row').slice(1)
const rowOf = (card: HTMLElement, month: string) => {
  const row = bodyRows(card).find((candidate) => candidate.textContent?.startsWith(month))
  if (!row) throw new Error(`sem linha de ${month}`)
  return row
}

describe('Início · lucro por mês', () => {
  it('aparece logo depois de "Para hoje", fora de "Ver análises", e troca o gráfico antigo', async () => {
    renderHome()
    const card = await findCard()
    expect(card.closest('details')).toBeNull()
    const today = screen.getByRole('heading', { name: 'Para hoje' })
    expect(today.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Lucro realizado por mês' })).toBeNull()
  })

  it('mostra todos os meses com valores legíveis, 12 na lista e "Ver todos"', async () => {
    const user = userEvent.setup()
    renderHome()
    const card = await findCard()
    expect(within(card).getByText(/junho de 2025 até julho de 2026/)).toBeVisible()
    // O gráfico anda dentro do cartão e traz os valores sem passar o mouse.
    const chart = within(card).getByRole('group', { name: /Gráfico do lucro por mês/ })
    expect(chart).toHaveClass('overflow-x-auto')
    expect(chart.querySelectorAll('[data-month]')).toHaveLength(14)
    expect(chart).toHaveTextContent(/R\$/)
    const rows = bodyRows(card)
    expect(rows).toHaveLength(12)
    expect(rows[0]).toHaveTextContent('julho de 2026')
    expect(rows[0]).toHaveTextContent(formatBrlCents(0n))
    expect(within(card).queryByRole('row', { name: /junho de 2025/ })).toBeNull()
    await user.click(within(card).getByRole('button', { name: 'Ver todos os 14 meses' }))
    expect(bodyRows(card)).toHaveLength(14)
    expect(bodyRows(card).at(-1)).toHaveTextContent('junho de 2025')
    await user.click(within(card).getByRole('button', { name: 'Ver só os 12 mais recentes' }))
    expect(bodyRows(card)).toHaveLength(12)
  })

  it('soma o total do período e mostra o prejuízo com sinal', async () => {
    const user = userEvent.setup()
    renderHome()
    const card = await findCard()
    await user.click(within(card).getByRole('button', { name: /Ver todos/ }))
    expect(rowOf(card, 'janeiro de 2026')).toHaveTextContent(formatBrlCents(-15_000n))
    const total = within(card).getByRole('region', { name: 'Total do período' })
    // Planilha: 40, 50, 60, 70, 80, 90, 100, -15, 120 e 130 mil; abril 20; junho 30; julho 0 (em milhares de centavos).
    const profit = 775_000n
    expect(total).toHaveTextContent(`Lucro${formatBrlCents(profit)}`.replace(/\s+/g, ' '))
    expect(total).toHaveTextContent('Total em 13 meses')
    expect(total).toHaveTextContent('1 mês sem registro')
    expect(total).not.toHaveTextContent('O valor pode estar repetido.')
  })

  it('marca andamento, transição, mês sem registro, parcial e conflito', async () => {
    const months = tenMonths()
    months['2025-06'] = { history: { ...monthPart(10_000n, 4_000n), count: 3, missing: 2, revenue: 30_000n, profit: 6_000n }, closed: true }
    months['2025-07'] = { history: monthPart(70_000n, 10_000n), conflicts: ['Venda x com divergência.'] }
    const user = userEvent.setup()
    renderHome(createFixtureDashboardService({ bi03: fixtureLotReport() }, undefined, async () => ok(fixtureMonthlyProfit(months))))
    const card = await findCard()
    await user.click(within(card).getByRole('button', { name: /Ver todos/ }))
    expect(rowOf(card, 'julho de 2026')).toHaveTextContent('Em andamento')
    expect(rowOf(card, 'abril de 2026')).toHaveTextContent('Soma a planilha e o app')
    const may = rowOf(card, 'maio de 2026')
    expect(may).toHaveTextContent('Sem registro')
    expect(may).not.toHaveTextContent(/R\$\s*0,00/)
    expect(rowOf(card, 'junho de 2025')).toHaveTextContent('2 vendas sem custo na planilha')
    const conflict = rowOf(card, 'julho de 2025')
    expect(conflict).toHaveTextContent('Conflito entre a planilha e o app')
    expect(conflict).not.toHaveTextContent(formatBrlCents(60_000n))
    expect(within(card).getByRole('region', { name: 'Total do período' })).toHaveTextContent('1 mês com conflito fora do total')
  })

  it('o indicador do topo concorda com a barra do mês atual', async () => {
    renderHome()
    const card = await findCard()
    const region = await screen.findByRole('region', { name: 'Indicadores do resultado' })
    const profit = within(region).getByText('Lucro do mês').parentElement!
    expect(profit).toHaveTextContent(formatBrlCents(0n))
    expect(rowOf(card, 'julho de 2026')).toHaveTextContent(formatBrlCents(0n))
    expect(within(region).getByText('Receita líquida').parentElement).toHaveTextContent(formatBrlCents(20_000n))
    expect(within(region).queryByText('Margem')).toBeNull()
    expect(within(region).queryByText('Retorno sobre o custo')).toBeNull()
    expect(within(region).getByText('Receita líquida').parentElement).not.toHaveTextContent('unidade')
    // Junho fechado deu R$ 300,00; julho, R$ 0,00.
    expect(profit).toHaveTextContent(/[−-]100(?:,0{1,2})?% sobre junho/)
  })

  it('com filtro aplicado, o lucro ignora o filtro e o cartão segue igual', async () => {
    const user = userEvent.setup()
    const { service } = renderHome()
    const card = await findCard()
    await user.click(screen.getByRole('button', { name: /Recorte e filtros/ }))
    await user.type(screen.getByRole('combobox', { name: 'Categoria' }), 'GPU')
    await user.click(screen.getByRole('button', { name: 'Aplicar recorte' }))
    await waitFor(() => expect(service.calls).toHaveLength(2))
    const region = await screen.findByRole('region', { name: 'Indicadores do resultado' })
    await waitFor(() => expect(within(region).getByText('Lucro do mês').parentElement).toHaveTextContent('Não usa os filtros de categoria'))
    expect(within(region).getByText('Lucro do mês').parentElement).toHaveTextContent(formatBrlCents(0n))
    expect(within(await findCard()).getAllByRole('row').length).toBeGreaterThan(1)
    expect(card).toBeInTheDocument()
    // Mudar o recorte não repete a leitura do lucro por mês.
    expect(service.monthlyCalls).toHaveLength(1)
  })

  it('lê uma vez por carga e de novo só com Atualizar', async () => {
    const user = userEvent.setup()
    const { service } = renderHome()
    await findCard()
    expect(service.monthlyCalls).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Atualizar' }))
    await waitFor(() => expect(service.monthlyCalls).toHaveLength(2))
    expect(await findCard()).toBeVisible()
  })

  it('sem abertura confirmada, usa apenas lotes com aviso, sem "Tentar novamente"', async () => {
    const user = userEvent.setup()
    const answers: Bi04MonthlyProfitRead[] = [{ status: 'no_opening' }, fixtureMonthlyProfit(tenMonths())]
    const { service } = renderHome(createFixtureDashboardService({}, undefined, async (call) => ok(answers[call - 1]!)))
    const card = await findCard()
    expect(card).toHaveTextContent('Só os lotes')
    expect(bodyRows(card).length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { name: 'Resultado das peças vendidas por mês' })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Tentar novamente' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Lucro realizado por mês' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Atualizar' }))
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Lucro por mês' })).queryByText(/Só os lotes/)).toBeNull())
    expect(service.monthlyCalls).toHaveLength(2)
  })

  it('falha de leitura não derruba o resto do Início e a nova tentativa recupera', async () => {
    const user = userEvent.setup()
    const { service } = renderHome(createFixtureDashboardService({}, undefined, async (call) =>
      call === 1 ? { ok: false, code: 'network', message: 'Falha sintética.' } : ok(fixtureMonthlyProfit(tenMonths()))))
    const card = await findCard()
    expect(card).toHaveTextContent('Não foi possível ler o lucro de todos os meses')
    expect(screen.getByRole('heading', { name: 'Para hoje' })).toBeVisible()
    expect(screen.getByRole('region', { name: 'Indicadores do resultado' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Resultado das peças vendidas por mês' })).toBeInTheDocument()
    await user.click(within(card).getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Lucro por mês' })).getAllByRole('row').length).toBeGreaterThan(5))
    expect(service.monthlyCalls).toHaveLength(2)
  })

  it('resposta de leitura que lança erro vira aviso, sem derrubar a tela', async () => {
    renderHome(createFixtureDashboardService({}, undefined, () => Promise.reject(new Error('boom'))))
    expect(await findCard()).toHaveTextContent('Não foi possível ler o lucro de todos os meses')
    expect(screen.getByRole('heading', { name: 'Para hoje' })).toBeVisible()
  })

  it('sessão expirada na leitura avisa o aplicativo uma vez', async () => {
    const onSessionExpired = vi.fn()
    renderHome(createFixtureDashboardService({}, undefined, async () => ({ ok: false, code: 'session_expired', message: 'x' })), { onSessionExpired })
    await findCard()
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
  })

  it('sem nenhuma venda, diz isso em vez de mostrar zero', async () => {
    renderHome(createFixtureDashboardService({ bi03: fixtureLotReport(true) }, undefined, async () => ok(fixtureMonthlyProfit({}))))
    const card = await findCard()
    expect(card).toHaveTextContent('Nenhuma venda registrada ainda')
    expect(card).not.toHaveTextContent(/R\$\s*0,00/)
  })

  it('ao trocar de empresa cancela a leitura e ignora resposta atrasada', async () => {
    let release: (value: AnalyticsResult<Bi04MonthlyProfitRead>) => void = () => {}
    const service = createFixtureDashboardService({}, undefined, (call) => call === 1
      ? new Promise((resolve) => { release = resolve })
      : Promise.resolve(ok(fixtureMonthlyProfit({ '2026-06': { operation: monthPart(1_234_500n, 1_000n) } }))))
    const { rerender } = renderHome(service)
    await waitFor(() => expect(service.monthlyCalls).toHaveLength(1))
    rerender(<DashboardSection
      userId={FIXTURE_USER_ID} companyId={FIXTURE_OTHER_COMPANY_ID} service={service}
      onNavigate={vi.fn()} onSessionExpired={vi.fn()}
    />)
    await waitFor(() => expect(service.monthlyCalls).toHaveLength(2))
    expect(service.monthlyCalls[0]!.signal?.aborted).toBe(true)
    expect(service.monthlyCalls[1]!.companyId).toBe(FIXTURE_OTHER_COMPANY_ID)
    await act(async () => { release(ok(fixtureMonthlyProfit(tenMonths()))) })
    expect(screen.queryByRole('region', { name: 'Lucro por mês' })).toBeNull()
  })

  it('serviço sem a leitura não mostra o cartão e mantém o gráfico atual', async () => {
    renderHome(createFixtureDashboardService())
    await screen.findByRole('region', { name: 'Indicadores do resultado' })
    expect(screen.queryByRole('region', { name: 'Lucro por mês' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Resultado das peças vendidas por mês' })).toBeInTheDocument()
  })
})

describe('Início · lista compacta e avisos do lucro por mês', () => {
  it('a lista é uma tabela só, com cabeçalhos, tipo de cada mês e rótulos para o celular', async () => {
    renderHome()
    const card = await findCard()
    // Uma só lista para todos: o desenho do celular é CSS, sem segunda cópia para o leitor de tela.
    expect(within(card).getAllByRole('table')).toHaveLength(1)
    const table = within(card).getByRole('table', { name: 'Lucro por mês, do mais recente ao mais antigo' })
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Mês', 'Lucro'])
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows[0]).toHaveAttribute('data-kind', 'recorded')
    expect(within(rows[0]!).getAllByRole('cell').map((cell) => cell.getAttribute('data-label'))).toEqual(['Mês', 'Lucro'])
    const may = rowOf(card, 'maio de 2026')
    expect(may).toHaveAttribute('data-kind', 'empty')
    expect(may).toHaveTextContent('Sem registro')
    // Cada valor aparece uma vez no texto da lista (nada duplicado para o leitor de tela).
    expect(within(table).getAllByText(formatBrlCents(0n))).toHaveLength(1)
    expect(within(card).getByRole('region', { name: 'Total do período' })).not.toHaveTextContent(/Vendido|Custo/)
  })

  it('mês em conflito é marcado como bloqueado na lista', async () => {
    const months = tenMonths()
    months['2025-07'] = { history: monthPart(70_000n, 10_000n), conflicts: ['Venda x com divergência.'] }
    renderHome(createFixtureDashboardService({ bi03: fixtureLotReport() }, undefined, async () => ok(fixtureMonthlyProfit(months))))
    const card = await findCard()
    await userEvent.setup().click(within(card).getByRole('button', { name: /Ver todos/ }))
    expect(rowOf(card, 'julho de 2025')).toHaveAttribute('data-kind', 'blocked')
  })

  const NOTICE = /é o mês de transição/
  const withOpening = () => ({ openingState: { status: 'loaded' as const, data: openingState() } })
  const monthly = async () => ok(fixtureMonthlyProfit(tenMonths()))

  it('esconde o aviso da transição quando o topo já usa o valor somado e o mantém nos demais casos', async () => {
    // Com o topo somado: sem aviso.
    const { unmount } = renderHome(createFixtureDashboardService(withOpening(), undefined, monthly))
    await findCard()
    expect(screen.queryByText(NOTICE)).toBeNull()
    unmount()
    // Serviço sem a leitura nova: o topo lê só o app e o aviso fica.
    const old = renderHome(createFixtureDashboardService(withOpening()))
    expect(await screen.findByText(NOTICE)).toBeVisible()
    old.unmount()
    // Falha na leitura: o topo lê só o app e o aviso fica.
    const failed = renderHome(createFixtureDashboardService(withOpening(), undefined, async () => ({ ok: false, code: 'network', message: 'x' })))
    await findCard()
    expect(screen.getByText(NOTICE)).toBeVisible()
    failed.unmount()
    // Sem abertura na leitura nova: o aviso fica.
    renderHome(createFixtureDashboardService(withOpening(), undefined, async () => ok({ status: 'no_opening' })))
    await findCard()
    expect(screen.getByText(NOTICE)).toBeVisible()
  })

  it('com filtro aplicado o topo volta a ler o recorte e o aviso da transição volta', async () => {
    const user = userEvent.setup()
    renderHome(createFixtureDashboardService(withOpening(), undefined, monthly))
    await findCard()
    expect(screen.queryByText(NOTICE)).toBeNull()
    await user.click(screen.getByRole('button', { name: /Recorte e filtros/ }))
    await user.type(screen.getByRole('combobox', { name: 'Categoria' }), 'GPU')
    await user.click(screen.getByRole('button', { name: 'Aplicar recorte' }))
    expect(await screen.findByText(NOTICE)).toBeVisible()
  })

  const APP_ONLY = 'Só vendas lançadas no app, sem as planilhas.'

  it('em "Ver análises", o resultado e a série dizem que são só do app quando o cartão novo está pronto', async () => {
    renderHome()
    await findCard()
    const analyses = screen.getByText('Ver análises do negócio').closest('details')!
    const notes = within(analyses).getAllByText(APP_ONLY)
    expect(notes).toHaveLength(2)
    const hero = within(analyses).getByRole('heading', { name: 'Resultado por mês de venda' }).closest('section')!
    expect(notes[0]!.nextElementSibling).toBe(hero)
    // O texto só aparece em "Ver análises", nunca no cartão novo nem no topo.
    expect(within(await findCard()).queryByText(APP_ONLY)).toBeNull()
  })

  it('o texto "só app" não aparece sem o cartão novo pronto nem em outra fonte', async () => {
    const failed = renderHome(createFixtureDashboardService({}, undefined, async () => ({ ok: false, code: 'network', message: 'x' })))
    await findCard()
    expect(screen.queryByText(APP_ONLY)).toBeNull()
    failed.unmount()
    const old = renderHome(createFixtureDashboardService())
    await screen.findByRole('region', { name: 'Indicadores do resultado' })
    expect(screen.queryByText(APP_ONLY)).toBeNull()
    old.unmount()
    renderHome(undefined, {
      initialView: { scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query: { ...query, source: 'legacy' } },
    })
    await findCard()
    expect(screen.queryByText(APP_ONLY)).toBeNull()
  })
})

it('sem BI-03 não recorre ao resultado da peça', async () => {
  renderHome(createFixtureDashboardService({ bi03: failedSource() }, undefined, async () => ok(fixtureMonthlyProfit(tenMonths()))))
  expect(await findCard()).toHaveTextContent('Indisponível')
  const profit = screen.getByText('Lucro do mês').parentElement!
  expect(profit).toHaveTextContent('Indisponível')
  expect(profit).not.toHaveTextContent(formatBrlCents(15000n))
})

it('avisa exclusões e distingue prejuízo descontado de não confirmado', async () => {
  renderHome()
  const card = await findCard()
  expect(card).toHaveTextContent('1 lote ou peça fora da conta por falta de valor')
  expect(within(card).getByRole('button', { name: 'Ver aquisições' })).toBeVisible()
  expect(card).toHaveTextContent(/Lote X encerrou com prejuízo de R\$\s*10,00, descontado do lucro de junho de 2026/)
  expect(card).toHaveTextContent(/Lote Y pode ter encerrado com prejuízo.*Faltam dados para confirmar, e o valor não foi descontado/)
})

it('avisa no total sobre vínculos mesmo com o lucro dos lotes só em mês posterior', async () => {
  const months = fixtureMonthlyProfit({
    '2026-03': { history: monthPart(15000n, 10000n), linked: 1 },
    '2026-04': { history: monthPart(15000n, 10000n), linked: 1 },
  })
  renderHome(createFixtureDashboardService({ bi03: fixtureLotReport() }, undefined, async () => ok(months)))
  const card = await findCard()
  expect(rowOf(card, 'abril de 2026')).not.toHaveTextContent('parcial')
  expect(within(card).getByRole('region', { name: 'Total do período' }))
    .toHaveTextContent('2 vendas estão na planilha e no app. O valor pode estar repetido.')
})

it.each(['ausente', 'anterior'] as const)('recebimento sem venda no mês aparece na barra e no topo com foco de vendas %s', async (focus) => {
  const report = createFixtureDashboardReport(query, { bi03: fixtureLotReport() })
  const bi03 = report.rankings.bi03
  const lotProfit = { ...bi03.lotProfit!, months: bi03.lotProfit!.months.map(month =>
    month.competenceKey === '2026-07' ? { ...month, profitCents: 12345n } : month) }
  const series = report.result.series.filter(point => point.competenceKey < '2026-07')
  const focusMonth = focus === 'ausente' ? null : series.at(-1)!
  const data = { ...report, result: { ...report.result, focusMonth, series },
    rankings: { ...report.rankings, bi03: { ...bi03, lotProfit } } }
  const monthly = fixtureMonthlyProfit({ '2026-06': { operation: monthPart(80000n, 50000n) } })
  renderHome(createFixtureDashboardService({}, async () => ({ ok: true, data }), async () => ok(monthly)))
  const card = await findCard()
  expect(within(card).getByRole('img', { name: /julho de 2026/ })).toHaveAccessibleName(/123,45/)
  expect(screen.getByText('Lucro do mês').parentElement).toHaveTextContent(formatBrlCents(12345n))
  const indicators = screen.getByRole('region', { name: 'Indicadores do resultado' })
  expect(indicators).toHaveTextContent('Lucro de julho de 2026')
  expect(indicators).not.toHaveTextContent(formatBrlCents(80000n))
})
