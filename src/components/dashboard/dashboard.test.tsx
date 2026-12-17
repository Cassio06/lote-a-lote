import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import {
  buildBi04ExportDocument,
  serializeBi04ExportToCsv,
  serializeBi04ExportToJson,
  type AnalyticsResult,
  type Bi04DashboardReport,
  type Bi04DashboardService,
} from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { readDashboardDestination } from '../../app/dashboardNavigation'
import {
  createFixtureInputs,
  createFixtureDashboardReport,
  createFixtureDashboardService,
  failedSource,
  financeOverview,
  FIXTURE_BUSINESS_DATE,
  FIXTURE_COMPANY_ID,
  FIXTURE_OTHER_COMPANY_ID,
  FIXTURE_USER_ID,
  openingState,
  reservationTotals,
  salesTotals,
} from './dashboardFixtures'
import { DashboardSection, type DashboardSectionProps } from './DashboardSection'
import {
  attentionSummary,
  createDefaultDashboardQuery,
  draftFromQuery,
  MAX_DASHBOARD_MONTHS,
  queryFromDraft,
  validateDraft,
} from './dashboardModel'

const DEFAULT_QUERY = createDefaultDashboardQuery(FIXTURE_BUSINESS_DATE)

function renderPanel(props: Partial<DashboardSectionProps> = {}) {
  const service = createFixtureDashboardService()
  const handlers = { onNavigate: vi.fn(), onSessionExpired: vi.fn(), onDownload: vi.fn() }
  const all: DashboardSectionProps = {
    userId: FIXTURE_USER_ID,
    companyId: FIXTURE_COMPANY_ID,
    companyName: 'Loja Sintética',
    timezone: 'America/Sao_Paulo',
    service,
    initialView: { scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query: DEFAULT_QUERY },
    ...handlers,
    ...props,
  }
  const view = render(<DashboardSection {...all} />)
  return { ...view, ...handlers, service: all.service, props: all, user: userEvent.setup() }
}

const ready = () => screen.findByRole('heading', { name: 'Para hoje' })
const card = (name: string) => screen.getByRole('heading', { name }).closest('section') as HTMLElement
const plain = (node: HTMLElement) => node.textContent!.replace(/\u00A0/g, ' ')
const brl = (cents: bigint) => formatBrlCents(cents).replace(/\u00A0/g, ' ')

function deferred() {
  let resolve!: (value: AnalyticsResult<Bi04DashboardReport>) => void
  const promise = new Promise<AnalyticsResult<Bi04DashboardReport>>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('Painel · situação, ações e atalhos', () => {
  it('mostra o recorte, as pendências do dia e passa links tipados ao shell', async () => {
    const { user, onNavigate, service } = renderPanel()
    await ready()

    expect((service as ReturnType<typeof createFixtureDashboardService>).calls).toEqual([
      { companyId: FIXTURE_COMPANY_ID, query: DEFAULT_QUERY },
    ])
    expect(plain(screen.getByRole('region', { name: 'Recorte exibido' }))).toContain(
      'as vendas de fev/2026 a jul/2026 e o caixa de 01/07/2026 a 12/07/2026.',
    )
    expect(screen.queryByText(/Sem filtros além de fonte e períodos/)).toBeNull()
    expect(screen.queryByText(/A exportação inclui/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Exportar CSV' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Exportar JSON' })).toBeVisible()

    const today = within(card('Para hoje'))
    await user.click(today.getByRole('button', { name: /2 alertas críticos/ }))
    expect(onNavigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ targetSection: 'alertas', targetView: 'critical_alerts' }),
    )
    await user.click(today.getByRole('button', { name: /1 conta vencida a pagar/ }))
    expect(onNavigate).toHaveBeenLastCalledWith(expect.objectContaining({ targetSection: 'financeiro', targetView: 'payables' }))
    expect(today.getByRole('button', { name: /1 recebível vencido/ })).toBeVisible()
    expect(today.getByText(/1 reserva vencida/)).toBeVisible()
    expect(today.queryByRole('button', { name: /1 reserva vencida/ })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Registrar venda' }))
    expect(onNavigate).toHaveBeenLastCalledWith(expect.objectContaining({ targetSection: 'vendas', targetView: 'new_sale' }))
  })

  it('separa lucro, caixa, custo e preço anunciado e explica o total incompleto', async () => {
    renderPanel()
    await ready()
    const report = createFixtureDashboardReport(DEFAULT_QUERY)

    expect(card('Resultado por mês de venda').textContent).toContain('O resultado segue o mês da venda, não a data do dinheiro.')
    const cash = card('Caixa e compromissos')
    expect(plain(cash)).toContain('Fluxo por data efetiva de 01/07/2026 a 12/07/2026')
    expect(plain(cash)).toContain(brl(210_000n))
    expect(plain(cash)).toContain('não é recebível nem caixa')

    const stock = card('Estoque e capital parado')
    expect(plain(stock)).toContain('Custo e preço anunciado são bases separadas')
    expect(plain(stock)).toContain(brl(report.stockAndAlerts.listedSaleValue!.completeTotalCents!))
    expect(plain(stock)).toContain('Estimativa confirmada de liquidação ainda não modelada')

    fireEvent.click(screen.getByText('Ver análises do negócio'))
    const position = card('Posição empresarial')
    expect(within(position).getByText('Total incompleto')).toBeVisible()
    expect(within(position).queryByText('Posição líquida')).toBeNull()
    expect(within(position).getByRole('list', { name: 'Motivos do total incompleto' })).toHaveTextContent('saldo inicial')
    expect(within(position).getByText(/O histórico da posição da empresa ainda não está disponível/)).toBeVisible()
    expect(within(position).queryByRole('button')).toBeNull()
    // Sem saldo de abertura o caixa é parcial, então a posição líquida não sai como completa.
    expect(within(position).getAllByText('parcial').length).toBeGreaterThan(0)
  })

  it('abre encargos pendentes sem exigir saldo a receber na venda', async () => {
    const { user, onNavigate } = renderPanel()
    await ready()

    const today = within(card('Para hoje'))
    await user.click(today.getByRole('button', { name: /1 venda com encargo em aberto/ }))
    const charges = onNavigate.mock.lastCall![0]
    expect(charges).toMatchObject({ targetSection: 'vendas', targetView: 'sale_charges' })
    expect(readDashboardDestination(charges).sale).toMatchObject({
      receivableStatus: 'all',
      chargeStatus: 'pending',
    })

    await user.click(today.getByRole('button', { name: /1 recebível vencido/ }))
    expect(readDashboardDestination(onNavigate.mock.lastCall![0]).sale).toMatchObject({
      receivableStatus: 'overdue',
      chargeStatus: 'all',
    })
  })

  it('escreve o que cada destino e cada bloco não recebem quando há filtro', async () => {
    const { user } = renderPanel({
      initialView: {
        scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`,
        query: { ...DEFAULT_QUERY, filters: { category: 'GPU', brand: 'NVIDIA' } },
      },
    })
    await ready()

    const chips = screen.getByRole('list', { name: 'Filtros em vigor' })
    expect(within(chips).getByRole('button', { name: 'Remover filtro de marca' })).toBeVisible()
    expect(plain(card('Caixa e compromissos'))).toContain('Este bloco não aplica: categoria, marca.')
    expect(plain(card('Resultado por mês de venda'))).toContain('Este bloco não aplica: marca.')
    expect(plain(card('Estoque e capital parado'))).toContain('O destino não recebe: marca.')

    await user.click(within(chips).getByRole('button', { name: 'Remover filtro de marca' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remover filtro de marca' })).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Remover filtro de categoria' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Recorte e filtros' })).toHaveFocus()
  })
})

describe('Painel · estados dos valores', () => {
  it('não transforma fonte que falhou em zero nem em "tudo em dia"', async () => {
    renderPanel({
      service: createFixtureDashboardService({ finance: failedSource(), alertsCounts: failedSource() }),
    })
    await ready()

    const situation = card('Situação na data')
    expect(within(situation).getByText('A pagar').closest('div')!.textContent).toContain('Indisponível')
    expect(within(situation).getByText('A pagar').closest('div')!.textContent).toContain('Falha ao consultar a fonte')
    // As demais fontes continuam na tela.
    expect(plain(within(situation).getByText('A receber de vendas').closest('div')!)).toContain(brl(45_000n))
    expect(card('Para hoje').textContent).toContain('Não verificado nesta consulta: alertas de estoque, contas a pagar.')
    expect(plain(card('Caixa e compromissos'))).toContain('Fluxo de caixa indisponível: Falha ao consultar a fonte.')
    expect(card('Posição empresarial').textContent).toContain('Contas a pagar — Falha ao consultar a fonte')
  })

  it('distingue zero confirmado de indisponível', async () => {
    renderPanel({
      service: createFixtureDashboardService({
        finance: {
          status: 'loaded',
          data: financeOverview({
            obligationsSummary: {
              totalCount: 0,
              openCount: 0,
              partiallyPaidCount: 0,
              paidCount: 0,
              totalExpectedRemainingCents: 0n,
              overdueCount: 0,
              overdueRemainingCents: 0n,
              noDueDateOpenCount: 0,
            },
          }),
        },
        salesTotals: {
          status: 'loaded',
          data: salesTotals({ receivableRemainingTotalCents: 0n, openReceivableCount: 0, overdueReceivableCount: 0, pendingChargeCount: 0 }),
        },
        reservationTotals: failedSource(),
      }),
    })
    await ready()

    const payable = within(card('Situação na data')).getByText('A pagar').closest('div')!
    expect(payable.querySelector('[data-state]')).toHaveAttribute('data-state', 'confirmed_zero')
    expect(plain(payable)).toContain('Zero confirmado')
    const deposits = within(card('Caixa e compromissos')).getByText('Sinais devolvíveis').closest('div')!
    expect(deposits.querySelector('[data-state]')).toHaveAttribute('data-state', 'unavailable')
  })

  it('no legado não mostra caixa nem desempenho por lote e não inventa consolidado', async () => {
    renderPanel({
      initialView: { scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query: { ...DEFAULT_QUERY, source: 'legacy' } },
    })
    await ready()

    expect(plain(card('Caixa e compromissos'))).toContain('Histórico legado não gera movimentações de caixa')
    expect(plain(card('Desempenho das aquisições'))).toContain('Desempenho das aquisições indisponível: Não se aplica à fonte selecionada.')
    expect(screen.queryByRole('heading', { name: 'Consolidado conciliado' })).not.toBeInTheDocument()
  })

  it('no conciliado sem abertura confirmada mostra o bloqueio sem número consolidado', async () => {
    renderPanel({
      initialView: { scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query: { ...DEFAULT_QUERY, source: 'reconciled' } },
    })
    await ready()

    fireEvent.click(screen.getByText('Ver análises do negócio'))
    const consolidated = card('Consolidado conciliado')
    expect(plain(consolidated)).toContain('Consolidado bloqueado: faltam provas')
    expect(plain(consolidated)).toContain('Nenhum valor consolidado pode ser calculado com as provas atuais.')
    expect(screen.queryByRole('heading', { name: 'Resultado por mês de venda' })).toBeNull()
  })

  it('mostra a transição, a receita sem custo e o motivo do resultado provisório', async () => {
    const query = { ...DEFAULT_QUERY, source: 'reconciled' as const, startMonth: '2026-04', endMonth: '2026-04', focusMonth: '2026-04' } as const
    const opening = openingState()
    renderPanel({
      service: createFixtureDashboardService({
        openingState: { status: 'loaded', data: opening },
        liveMonths: {
          companyId: FIXTURE_COMPANY_ID, opening: opening.persisted!,
          months: [{
            month: '2026-04', closed: false, zero: false, attested: false, linked: 0, conflicts: [], events: [],
            history: { count: 1, missing: 1, revenue: 50_000n, cost: null, profit: null, expenses: 4_000n, expenseCount: 1 },
            operation: { count: 1, missing: 0, revenue: 100_000n, cost: 70_000n, profit: 30_000n, expenses: 3_000n, expenseCount: 1 },
          }],
        },
      }),
      initialView: { scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query },
    })
    await ready()
    const panel = card('Consolidado conciliado')
    expect(plain(panel)).toContain('Mês de transição')
    expect(plain(panel)).toContain('Fatos sem custo conhecido — 1')
    expect(plain(panel)).toContain(brl(150_000n))
    expect(plain(panel)).toContain('Resultado provisório')
    expect(plain(panel)).toContain(brl(23_000n))
    expect(plain(panel)).toContain('cobertura atestada')
  })
})

describe('Painel · controles, exportação e leituras', () => {
  it('não exporta sob filtros alterados e exporta o mesmo relatório depois de aplicar', async () => {
    const { user, onDownload, service } = renderPanel()
    await ready()
    const calls = (service as ReturnType<typeof createFixtureDashboardService>).calls

    await user.click(screen.getByRole('button', { name: /Recorte e filtros/ }))
    await user.type(screen.getByRole('combobox', { name: 'Categoria' }), 'GPU')
    const csv = screen.getByRole('button', { name: 'Exportar CSV' })
    expect(csv).toHaveAttribute('aria-disabled', 'true')
    expect(csv).toHaveAccessibleDescription(/ainda não aplicadas/)
    await user.click(csv)
    expect(onDownload).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Aplicar recorte' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Exportar CSV' })).toHaveAttribute('aria-disabled', 'false'))
    expect(calls[1]!.query.filters).toEqual({ category: 'GPU' })

    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }))
    await user.click(screen.getByRole('button', { name: 'Exportar JSON' }))
    const [csvFile] = onDownload.mock.calls[0]!
    const [jsonFile] = onDownload.mock.calls[1]!
    const exportedAt = /exported_at;([^\r]+)/.exec(csvFile.content)![1]!
    const report = createFixtureDashboardReport(calls[1]!.query)
    const document = buildBi04ExportDocument(report, { companyName: 'Loja Sintética', exportedAt })
    expect(csvFile.content).toBe(serializeBi04ExportToCsv(document, { includeBom: true }).content)
    expect(csvFile.filename).toBe('painel-operational-posicao-2026-07-12.csv')
    expect(JSON.parse(jsonFile.content).rows).toEqual(JSON.parse(serializeBi04ExportToJson(document)).rows)
    expect(screen.getByText('Arquivo painel-operational-posicao-2026-07-12.json gerado.')).toBeVisible()
  })

  it('valida o período antes de consultar e permite desfazer', async () => {
    const { user, service } = renderPanel()
    await ready()
    const calls = (service as ReturnType<typeof createFixtureDashboardService>).calls

    await user.click(screen.getByRole('button', { name: /Recorte e filtros/ }))
    const from = screen.getByLabelText('Caixa de')
    await user.clear(from)
    await user.type(from, '2026-07-20')
    await user.click(screen.getByRole('button', { name: 'Aplicar recorte' }))
    expect(screen.getByRole('alert')).toHaveTextContent('A janela de caixa começa depois do fim.')
    expect(from).toHaveAttribute('aria-invalid', 'true')
    expect(calls).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Desfazer alterações' }))
    expect(from).toHaveValue('2026-07-01')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('troca o mês em foco pelo teclado mantendo o foco na linha', async () => {
    const onViewChange = vi.fn()
    const { user, service } = renderPanel({ onViewChange })
    await ready()
    await user.click(screen.getByText('Ver análises do negócio'))
    const list = screen.getByRole('list', { name: 'Resultado das peças vendidas por mês' })
    const may = within(list).getByRole('button', { name: /mai\/2026/ })
    may.focus()
    await user.keyboard('{Enter}')

    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Mês em foco' })).toHaveValue('2026-05'))
    expect((service as ReturnType<typeof createFixtureDashboardService>).calls[1]!.query.focusMonth).toBe('2026-05')
    expect(within(list).getByRole('button', { name: /mai\/2026/ })).toHaveFocus()
    expect(within(list).getByRole('button', { name: /mai\/2026/ })).toHaveAttribute('aria-pressed', 'true')
    // O shell guarda este recorte e o devolve em `initialView` na volta de um atalho.
    expect(onViewChange).toHaveBeenLastCalledWith({
      scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`,
      query: { ...DEFAULT_QUERY, focusMonth: '2026-05' },
    })
  })

  it('descarta a resposta atrasada de um recorte que já foi trocado', async () => {
    const slow = deferred()
    const service = createFixtureDashboardService({}, (call) => (call === 2 ? slow.promise : undefined))
    const { user } = renderPanel({ service })
    await ready()

    await user.click(screen.getByText('Ver análises do negócio'))
    const list = screen.getByRole('list', { name: 'Resultado das peças vendidas por mês' })
    await user.click(within(list).getByRole('button', { name: /mai\/2026/ }))
    expect(screen.getByRole('button', { name: 'Exportar CSV' })).toHaveAttribute('aria-disabled', 'true')
    await user.click(within(list).getByRole('button', { name: /jun\/2026/ }))
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Mês em foco' })).toHaveValue('2026-06'))

    slow.resolve({ ok: true, data: createFixtureDashboardReport({ ...DEFAULT_QUERY, focusMonth: '2026-05' }) })
    await new Promise((done) => setTimeout(done, 0))
    expect(screen.getByRole('combobox', { name: 'Mês em foco' })).toHaveValue('2026-06')
  })

  it('mantém a última leitura ao falhar, bloqueia a exportação e tenta de novo', async () => {
    const service = createFixtureDashboardService({}, (call) =>
      call === 2 ? Promise.resolve({ ok: false, code: 'network', message: 'Sem conexão.' }) : undefined,
    )
    const { user } = renderPanel({ service })
    await ready()

    await user.click(screen.getByRole('button', { name: 'Atualizar' }))
    expect(screen.getByRole('button', { name: 'Atualizar' })).toHaveFocus()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Os números abaixo são da última consulta.')
    expect(screen.getByRole('button', { name: 'Exportar CSV' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('heading', { name: 'Para hoje' })).toBeVisible()

    await user.click(within(alert).getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { level: 1, name: 'Início' })).toHaveFocus()
  })

  it('isola empresas: troca de escopo recomeça e ignora recorte e resposta da anterior', async () => {
    const slow = deferred()
    const first = createFixtureDashboardService({}, () => slow.promise)
    const view = renderPanel({ service: first })

    const second = createFixtureDashboardService()
    view.rerender(<DashboardSection {...view.props} companyId={FIXTURE_OTHER_COMPANY_ID} service={second} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Empresa fora do escopo.')
    // O recorte guardado pela empresa anterior não vale para a nova.
    expect(second.calls[0]!.companyId).toBe(FIXTURE_OTHER_COMPANY_ID)
    expect(second.calls[0]!.query).not.toBe(DEFAULT_QUERY)

    slow.resolve({ ok: true, data: createFixtureDashboardReport(DEFAULT_QUERY) })
    await new Promise((done) => setTimeout(done, 0))
    expect(screen.queryByRole('heading', { name: 'Para hoje' })).not.toBeInTheDocument()
  })

  it('recusa relatório de outra empresa e avisa a sessão expirada uma única vez', async () => {
    const foreign: Bi04DashboardService = {
      queryDashboard: async () => ({
        ok: true,
        data: { ...createFixtureDashboardReport(DEFAULT_QUERY), companyId: FIXTURE_OTHER_COMPANY_ID },
      }),
    }
    const first = renderPanel({ service: foreign })
    expect(await screen.findByRole('alert')).toHaveTextContent('pertence a outra empresa')
    expect(screen.queryByRole('heading', { name: 'Para hoje' })).not.toBeInTheDocument()
    first.unmount()

    const service = createFixtureDashboardService({}, (call) =>
      call > 1 ? Promise.resolve({ ok: false, code: 'session_expired', message: 'Entre novamente.' }) : undefined,
    )
    const { user, onSessionExpired } = renderPanel({ service })
    await ready()
    await user.click(screen.getByRole('button', { name: 'Atualizar' }))
    await screen.findByText('Sua sessão expirou')
    expect(screen.queryByRole('heading', { name: 'Para hoje' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(service.calls).toHaveLength(3))
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
  })

  it('sem serviço mantém os cadastros disponíveis', async () => {
    const { user, onNavigate } = renderPanel({ service: null })
    expect(screen.getByRole('alert')).toHaveTextContent('não está disponível')
    await user.click(screen.getByRole('button', { name: 'Registrar aquisição' }))
    expect(onNavigate).toHaveBeenCalledWith(expect.objectContaining({ targetSection: 'aquisicoes', targetView: 'new_acquisition' }))
  })
})

describe('Painel · modelo', () => {
  it('limita a janela e derruba o foco fora do período', () => {
    const draft = draftFromQuery({ ...DEFAULT_QUERY, focusMonth: '2026-02' })
    expect(validateDraft({ ...draft, startMonth: '2024-01' }).months).toContain(String(MAX_DASHBOARD_MONTHS))
    expect(validateDraft({ ...draft, minSample: '0' }).minSample).toBeDefined()
    expect(queryFromDraft({ ...draft, startMonth: '2026-05' }, { ...DEFAULT_QUERY, focusMonth: '2026-02' }).focusMonth).toBeNull()
  })

  it('só declara o dia sem pendências quando todas as fontes responderam', () => {
    const report = createFixtureDashboardReport(DEFAULT_QUERY, {
      reservationTotals: { status: 'loaded', data: reservationTotals({ expiredPendingCount: 0 }) },
    })
    expect(attentionSummary(report).unchecked).toEqual([])
    const failed = createFixtureInputs(DEFAULT_QUERY, { reservationTotals: failedSource() })
    expect(failed.reservationTotals?.status).toBe('unavailable')
    expect(attentionSummary(createFixtureDashboardReport(DEFAULT_QUERY, failed)).unchecked).toEqual(['reservas'])
  })
})
