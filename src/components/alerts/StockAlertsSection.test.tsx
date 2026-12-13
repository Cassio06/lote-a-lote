import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { formatBrlCents } from '../../domain/acquisitions'
import { StockAlertsSection, type StockAlertsSectionProps } from './StockAlertsSection'
import {
  FIXTURE_COMPANY_ID,
  FIXTURE_USER_ID,
  buildAlert,
  buildFixtureAlerts,
  buildManyAlerts,
  buildPolicy,
  createFixtureStockAlertsService,
  type FixtureStockAlertsService,
} from './alertsFixtures'

/** O DOM normaliza o espaço sem quebra de `formatBrlCents`; o texto esperado precisa ser igual. */
const money = (cents: number | bigint) => formatBrlCents(BigInt(cents)).replace(/\u00A0/g, ' ')

function renderSection(
  props: Partial<StockAlertsSectionProps> = {},
  service: FixtureStockAlertsService = createFixtureStockAlertsService(),
) {
  const callbacks = {
    onSessionExpired: vi.fn(),
    onEvaluated: vi.fn(),
    onViewChange: vi.fn(),
    onOpenInventoryItem: vi.fn(),
    onOpenInventoryCategory: vi.fn(),
  }
  const view = render(
    <StockAlertsSection companyId={FIXTURE_COMPANY_ID} userId={FIXTURE_USER_ID} service={service} {...callbacks} {...props} />,
  )
  return { ...view, service, ...callbacks, user: userEvent.setup() }
}

async function queueLoaded() {
  await screen.findByRole('table', { name: /^Avisos:/ })
}

function row(sku: string) {
  return screen.getByRole('row', { name: new RegExp(sku) })
}

async function openView(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('tab', { name }))
}

describe('ALT-01 · fila de avisos', () => {
  it('verifica ao abrir antes de listar e mostra faixas e abas com as contagens da empresa inteira', async () => {
    const { service } = renderSection()
    await queueLoaded()

    expect(service.calls.map((call) => call.method).slice(0, 2)).toEqual(['evaluateOnAppOpen', 'listAlerts'])
    expect(service.callsOf('evaluateOnAppOpen')[0]!.args[0]).toEqual({ companyId: FIXTURE_COMPANY_ID, trigger: 'app_open' })

    // Fila: críticos, parados, atenção, ordenados do mais grave ao menos grave.
    const fila = screen.getByRole('table', { name: 'Avisos: Fila' })
    const titles = within(fila).getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)
    expect(titles[0]).toBe('RTX 3070 Gigabyte (sintética)')
    expect(within(fila).getAllByRole('row').slice(1)).toHaveLength(5)

    expect(screen.getByRole('tab', { name: /^Fila: 5/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^Não lidos: 6/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^Adiados: 1/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^Suspensos: 2/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^Histórico: 2/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^Todos: 10/ })).toBeInTheDocument()

    const tiles = screen.getByRole('region', { name: 'Fila por faixa' })
    expect(within(tiles).getByText('Crítico').closest('.hm-stat')).toHaveTextContent('2')
    expect(within(tiles).getAllByRole('term')).toHaveLength(3)
  })

  it('envia a categoria ao serviço, preserva as contagens da empresa e identifica o total do recorte', async () => {
    const { service, user } = renderSection()
    await queueLoaded()

    await user.type(screen.getByRole('searchbox', { name: 'Categoria' }), 'gpu')
    await user.click(screen.getByRole('button', { name: /^Filtros/ }))
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))

    await waitFor(() => expect(screen.getByTestId('slice-total')).toHaveTextContent('2 avisos neste recorte'))
    const lastList = service.callsOf('listAlerts').at(-1)!
    expect(lastList.args[1]).toMatchObject({ category: 'gpu', page: 1, status: 'actionable', band: 'all' })
    // A categoria não foi filtrada no cliente: o serviço devolveu só os avisos de GPU.
    expect(screen.queryByRole('row', { name: /SSD-0002/ })).not.toBeInTheDocument()
    // As abas continuam com os números da empresa inteira.
    expect(screen.getByRole('tab', { name: /^Fila: 5/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remover Categoria gpu' })).toHaveTextContent('Categoria gpu')
    // O escopo do capital acompanha o recorte e diz isso.
    expect(screen.getByTestId('strip-scope')).toHaveTextContent('escopo: categoria gpu')
    await waitFor(() => expect(service.callsOf('getAgingReport').at(-1)!.args[1]).toEqual({ category: 'gpu' }))

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    await waitFor(() => expect(screen.getByTestId('slice-total')).toHaveTextContent('5 avisos nesta aba'))
    expect(screen.getByTestId('strip-scope')).toHaveTextContent('escopo: empresa inteira')
  })

  it('filtra pela faixa selecionada e volta para a primeira página', async () => {
    const { service, user } = renderSection()
    await queueLoaded()
    await user.click(screen.getByRole('button', { name: 'Filtros' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Faixa' }), 'critical')
    await waitFor(() => expect(screen.getByTestId('slice-total')).toHaveTextContent('2 avisos neste recorte'))
    expect(service.callsOf('listAlerts').at(-1)!.args[1]).toMatchObject({ band: 'critical', page: 1 })
    expect(screen.getByRole('button', { name: 'Remover Crítico' })).toBeInTheDocument()
  })

  it('pagina a lista e informa a página', async () => {
    const service = createFixtureStockAlertsService({ alerts: buildManyAlerts(60) })
    const { user } = renderSection({}, service)
    await queueLoaded()
    const nav = screen.getByRole('navigation', { name: 'Paginação dos avisos' })
    expect(within(nav).getByText('Página 1 de 3')).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: /Anterior/ })).toBeDisabled()

    await user.click(within(nav).getByRole('button', { name: /Próxima/ }))
    await waitFor(() => expect(screen.getByText('Página 2 de 3')).toBeInTheDocument())
    expect(service.callsOf('listAlerts').at(-1)!.args[1]).toMatchObject({ page: 2, limit: 25 })
    expect(screen.getAllByRole('row').slice(1)).toHaveLength(25)
  })

  it('marca como lido e atualiza o estado do aviso', async () => {
    const { service, user } = renderSection()
    await queueLoaded()
    const article = row('GPU-0001')
    expect(within(article).getByText('Não lido')).toBeInTheDocument()
    await user.click(within(article).getByRole('button', { name: /^Marcar como lido/ }))

    await waitFor(() => expect(within(row('GPU-0001')).getByText('Lido')).toBeInTheDocument())
    expect(service.callsOf('markAlertRead')[0]!.args[0]).toEqual({ companyId: FIXTURE_COMPANY_ID, alertId: 'a-001' })
    expect(screen.getByTestId('feedback')).toHaveTextContent('Aviso de GPU-0001 marcado como lido.')
    expect(within(row('GPU-0001')).queryByRole('button', { name: /^Marcar como lido/ })).not.toBeInTheDocument()
  })

  it('adia com atalho, valida a janela de datas e confirma com feedback', async () => {
    const { service, user } = renderSection()
    await queueLoaded()
    await user.click(within(row('GPU-0001')).getByRole('button', { name: /^Adiar/ }))
    const form = screen.getByRole('form', { name: /^Adiar GPU-0001/ })
    const input = within(form).getByLabelText('Adiar até')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('min', '2026-12-13')
    expect(input).toHaveAttribute('max', '2027-12-12')

    // Hoje não vale: o adiamento precisa terminar em uma data futura.
    fireEvent.change(input, { target: { value: '2026-12-12' } })
    await user.click(within(form).getByRole('button', { name: 'Confirmar adiamento' }))
    expect(within(form).getByRole('alert')).toHaveTextContent('Escolha uma data depois de hoje')
    expect(service.callsOf('snoozeAlert')).toHaveLength(0)

    fireEvent.change(input, { target: { value: '2028-01-01' } })
    await user.click(within(form).getByRole('button', { name: 'Confirmar adiamento' }))
    expect(within(form).getByRole('alert')).toHaveTextContent('O adiamento vai até 12/12/2027')

    await user.click(within(form).getByRole('button', { name: /^7 dias/ }))
    await user.click(within(form).getByRole('button', { name: 'Confirmar adiamento' }))
    await waitFor(() => expect(service.callsOf('snoozeAlert')).toHaveLength(1))
    expect(service.callsOf('snoozeAlert')[0]!.args[0]).toEqual({
      companyId: FIXTURE_COMPANY_ID,
      alertId: 'a-001',
      snoozedUntilBusinessDate: '2026-12-19',
    })
    await waitFor(() => expect(screen.queryByRole('article', { name: /GPU-0001/ })).not.toBeInTheDocument())
    expect(screen.getByTestId('feedback')).toHaveTextContent('adiado até 19/12/2026')
    expect(screen.getByRole('tab', { name: /^Adiados: 2/ })).toBeInTheDocument()
  })

  it('cancela o formulário com Escape e devolve o foco ao botão', async () => {
    const { user } = renderSection()
    await queueLoaded()
    await user.click(within(row('GPU-0001')).getByRole('button', { name: /^Resolver/ }))
    const form = screen.getByRole('form', { name: /^Resolver GPU-0001/ })
    expect(within(form).getByLabelText('Observação (opcional)')).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('form', { name: /^Resolver GPU-0001/ })).not.toBeInTheDocument()
    expect(within(row('GPU-0001')).getByRole('button', { name: /^Resolver/ })).toHaveFocus()
  })

  it('resolve com confirmação, limite de 240 caracteres e passa o aviso ao histórico', async () => {
    const { service, user } = renderSection()
    await queueLoaded()
    await user.click(within(row('GPU-0001')).getByRole('button', { name: /^Resolver/ }))
    const form = screen.getByRole('form', { name: /^Resolver GPU-0001/ })
    const note = within(form).getByLabelText('Observação (opcional)')

    fireEvent.change(note, { target: { value: 'x'.repeat(241) } })
    expect(within(form).getByText('241/240 caracteres')).toBeInTheDocument()
    await user.click(within(form).getByRole('button', { name: 'Confirmar resolução' }))
    expect(within(form).getByRole('alert')).toHaveTextContent('até 240 caracteres')
    expect(service.callsOf('resolveAlert')).toHaveLength(0)

    fireEvent.change(note, { target: { value: 'Cliente vai retirar.' } })
    await user.click(within(form).getByRole('button', { name: 'Confirmar resolução' }))
    await waitFor(() => expect(service.callsOf('resolveAlert')).toHaveLength(1))
    expect(service.callsOf('resolveAlert')[0]!.args[0]).toEqual({ companyId: FIXTURE_COMPANY_ID, alertId: 'a-001', note: 'Cliente vai retirar.' })
    await waitFor(() => expect(screen.queryByRole('article', { name: /GPU-0001/ })).not.toBeInTheDocument())
    expect(screen.getByTestId('feedback')).toHaveTextContent('resolvido. Ele continua no histórico.')
    expect(screen.getByRole('tab', { name: /^Histórico: 3/ })).toBeInTheDocument()

    await openView(user, 'Histórico: 3 avisos')
    await screen.findByRole('row', { name: /GPU-0001/ })
    expect(within(row('GPU-0001')).getByText(/Resolvido manualmente/)).toBeInTheDocument()
    expect(within(row('GPU-0001')).getByText(/Observação: Cliente vai retirar\./)).toBeInTheDocument()
  })

  it('mostra aviso já resolvido por outra operação e recarrega a lista', async () => {
    const { service, user } = renderSection()
    await queueLoaded()
    service.failNext('markAlertRead', 'already_resolved', 'Este aviso já foi resolvido e seu histórico não pode ser alterado.')
    await user.click(within(row('GPU-0001')).getByRole('button', { name: /^Marcar como lido/ }))
    await waitFor(() => expect(screen.getByTestId('feedback')).toHaveTextContent('já foi resolvido'))
    expect(screen.getByTestId('feedback')).toHaveAttribute('role', 'alert')
    await waitFor(() => expect(service.callsOf('listAlerts').length).toBeGreaterThan(1))
  })

  it('mostra suspensão como informação derivada e o histórico com o motivo da resolução', async () => {
    const { user } = renderSection()
    await queueLoaded()
    // Suspensos não entram na fila acionável.
    expect(screen.queryByRole('article', { name: /GPU-0007/ })).not.toBeInTheDocument()

    await openView(user, 'Suspensos: 2 avisos')
    await screen.findByRole('row', { name: /GPU-0007/ })
    const reserved = row('GPU-0007')
    expect(within(reserved).getByText('Suspenso: reservada')).toBeInTheDocument()
    expect(within(reserved).getByText(/O aviso volta quando a unidade ficar disponível/)).toBeInTheDocument()
    expect(within(row('SSD-0008')).getByText('Suspenso: em manutenção')).toBeInTheDocument()

    await openView(user, 'Histórico: 2 avisos')
    await screen.findByRole('row', { name: /GPU-0009/ })
    expect(within(row('GPU-0009')).getByText(/Resolvido por venda em 08\/12\/2026/)).toBeInTheDocument()
    expect(within(row('RAM-0010')).getByText(/Resolvido manualmente/)).toBeInTheDocument()
    expect(within(row('RAM-0010')).getByText(/Peça enviada para conserto\./)).toBeInTheDocument()
    // Resolvido não oferece ações de edição.
    expect(within(row('GPU-0009')).queryByRole('button', { name: /^Resolver/ })).not.toBeInTheDocument()
  })

  it('mostra faixas puladas, adiamentos e limites aplicados em cada aviso', async () => {
    const { user } = renderSection()
    await queueLoaded()
    expect(within(row('GPU-0001')).getByText(/Atenção, Parado \(sem aviso na época\)/)).toBeInTheDocument()
    expect(within(row('GPU-0003')).getByText(/Atenção 10\+ · Parado 20\+ · Crítico 40\+ dias \(política da categoria GPU\)/)).toBeInTheDocument()
    expect(within(row('GPU-0001')).getByText(/limites padrão/)).toBeInTheDocument()
    await openView(user, 'Adiados: 1 aviso')
    await screen.findByRole('row', { name: /GPU-0006/ })
    expect(within(row('GPU-0006')).getByText('Adiado até 20/12/2026')).toBeInTheDocument()
  })

  it('informa as contagens da empresa a cada fila carregada, para o contador da navegação', async () => {
    const onCountsChange = vi.fn()
    const { user } = renderSection({ onCountsChange })
    await queueLoaded()
    expect(onCountsChange).toHaveBeenLastCalledWith({ actionableCount: 5, unreadCount: 6, suspendedCount: 2 })
    await user.click(within(row('GPU-0001')).getByRole('button', { name: /^Resolver/ }))
    await user.click(screen.getByRole('button', { name: 'Confirmar resolução' }))
    await waitFor(() => expect(onCountsChange).toHaveBeenLastCalledWith({ actionableCount: 4, unreadCount: 5, suspendedCount: 2 }))
  })

  it('oferece os links do integrador somente quando eles existem', async () => {
    const withLinks = renderSection()
    await queueLoaded()
    await withLinks.user.click(within(row('GPU-0001')).getByRole('button', { name: /^Abrir unidade/ }))
    expect(withLinks.onOpenInventoryItem).toHaveBeenCalledWith('item-a-001')
    withLinks.unmount()

    renderSection({ onOpenInventoryItem: undefined, onOpenInventoryCategory: undefined })
    await queueLoaded()
    expect(screen.queryByRole('button', { name: /^Abrir unidade/ })).not.toBeInTheDocument()
  })

  it('abre pelo teclado e mantém Adiar e Resolver como ações independentes', async () => {
    const { user, onOpenInventoryItem } = renderSection()
    await queueLoaded()
    const alert = within(row('GPU-0001'))
    await user.click(alert.getByRole('button', { name: /^Adiar/ }))
    expect(onOpenInventoryItem).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    await user.click(alert.getByRole('button', { name: /^Resolver/ }))
    expect(onOpenInventoryItem).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')

    alert.getByRole('button', { name: /^Abrir unidade/ }).focus()
    await user.keyboard('{Enter}')
    expect(onOpenInventoryItem).toHaveBeenCalledExactlyOnceWith('item-a-001')
  })
})

describe('ALT-01 · verificação, atualização e estados da tela', () => {
  it('atualiza manualmente com manual_refresh, informa o resultado e avisa o integrador', async () => {
    const { service, user, onEvaluated } = renderSection()
    await queueLoaded()
    await user.click(screen.getByRole('button', { name: 'Atualizar verificação' }))
    await waitFor(() => expect(service.callsOf('evaluateOnAppOpen')).toHaveLength(2))
    expect(service.callsOf('evaluateOnAppOpen')[1]!.args[0]).toEqual({ companyId: FIXTURE_COMPANY_ID, trigger: 'manual_refresh' })
    await waitFor(() => expect(screen.getByTestId('feedback')).toHaveTextContent('Verificação concluída'))
    expect(onEvaluated).toHaveBeenCalledTimes(2)
    expect(onEvaluated.mock.calls[1]![0]).toMatchObject({ trigger: 'manual_refresh' })
    await waitFor(() => expect(service.callsOf('listAlerts').length).toBeGreaterThanOrEqual(2))
  })

  it('não repete a verificação de abertura quando o integrador já informou o resultado', async () => {
    const seed = createFixtureStockAlertsService()
    const result = (await seed.evaluateOnAppOpen({ companyId: FIXTURE_COMPANY_ID, trigger: 'app_open' }))
    if (!result.ok) throw new Error('fixture')
    const service = createFixtureStockAlertsService()
    renderSection({ appOpenEvaluation: { status: 'done', result: result.data, errorMessage: null } }, service)
    await queueLoaded()
    expect(service.callsOf('evaluateOnAppOpen')).toHaveLength(0)
    expect(screen.getByTestId('evaluation-info')).toHaveTextContent('Última verificação')
  })

  it('espera a verificação do integrador terminar antes de listar', async () => {
    const service = createFixtureStockAlertsService()
    const view = renderSection({ appOpenEvaluation: { status: 'running', result: null, errorMessage: null } }, service)
    expect(screen.getByText('Carregando avisos…')).toBeInTheDocument()
    await Promise.resolve()
    expect(service.callsOf('listAlerts')).toHaveLength(0)
    view.rerender(
      <StockAlertsSection
        companyId={FIXTURE_COMPANY_ID}
        userId={FIXTURE_USER_ID}
        service={service}
        onSessionExpired={view.onSessionExpired}
        appOpenEvaluation={{ status: 'done', result: null, errorMessage: null }}
      />,
    )
    await queueLoaded()
    expect(service.callsOf('listAlerts')).toHaveLength(1)
  })

  it('segue para a lista gravada quando a verificação falha, e diz isso', async () => {
    const service = createFixtureStockAlertsService()
    service.failNext('evaluateOnAppOpen', 'network', 'Não foi possível falar com o servidor. Verifique a conexão.')
    renderSection({}, service)
    await queueLoaded()
    expect(screen.getByText(/Não foi possível verificar o estoque agora/)).toBeInTheDocument()
  })

  it('mostra carregamento, erro recuperável e tenta de novo', async () => {
    const service = createFixtureStockAlertsService()
    service.failNext('listAlerts', 'network', 'Não foi possível falar com o servidor. Verifique a conexão.')
    const { user } = renderSection({}, service)
    expect(screen.getByText('Carregando avisos…')).toBeInTheDocument()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Não foi possível carregar os avisos')
    expect(alert).toHaveTextContent('Verifique a conexão')
    await user.click(within(alert).getByRole('button', { name: 'Tentar novamente' }))
    await queueLoaded()
    expect(screen.getAllByRole('row').slice(1).length).toBeGreaterThan(0)
  })

  it('mostra o estado vazio com texto próprio para cada situação', async () => {
    const service = createFixtureStockAlertsService({ alerts: [] })
    const { user } = renderSection({}, service)
    expect(await screen.findByText(/Nenhum aviso aberto\./)).toBeInTheDocument()
    await openView(user, 'Histórico: 0 avisos')
    expect(await screen.findByText('O histórico ainda não tem avisos resolvidos.')).toBeInTheDocument()
    await user.type(screen.getByRole('searchbox', { name: 'Categoria' }), 'Monitor')
    await user.click(screen.getByRole('button', { name: /^Filtros/ }))
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
    expect(await screen.findByText(/Nenhum aviso neste recorte/)).toBeInTheDocument()
  })

  it('sem peças paradas, troca as faixas zeradas por uma frase e mantém abas e limites acessíveis', async () => {
    const service = createFixtureStockAlertsService({ alerts: [] })
    renderSection({}, service)
    expect(await screen.findByText('Nenhuma peça parada')).toBeInTheDocument()
    const strip = screen.getByRole('region', { name: 'Fila por faixa' })
    expect(within(strip).queryAllByRole('term')).toHaveLength(0)
    expect(screen.getByRole('tab', { name: /^Suspensos: 0/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^Histórico: 0/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Limites por categoria' })).toBeInTheDocument()
  })

  it('com a leitura indisponível não afirma que não há peça parada', async () => {
    const service = createFixtureStockAlertsService({ alerts: [] })
    service.failNext('listAlerts', 'network', 'Sem conexão.')
    renderSection({}, service)
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar os avisos')
    expect(screen.queryByText('Nenhuma peça parada')).not.toBeInTheDocument()
    expect(screen.getAllByText('Sem dado').length).toBeGreaterThan(0)
  })

  it('encerra a sessão uma vez quando o serviço responde session_expired', async () => {
    const service = createFixtureStockAlertsService()
    service.failNext('listAlerts', 'session_expired', 'Sua sessão expirou. Entre novamente para continuar.')
    const { onSessionExpired } = renderSection({}, service)
    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1))
  })

  it('descarta a resposta atrasada de outra empresa depois da troca de escopo', async () => {
    const slowService = createFixtureStockAlertsService({ alerts: [buildAlert({ id: 'x-001', itemSku: 'ANT-001', itemTitle: 'Peça da empresa antiga' })] })
    const slow = slowService.holdNext('listAlerts')
    const nextService = createFixtureStockAlertsService({ alerts: [buildAlert({ id: 'y-001', itemSku: 'NOV-001', itemTitle: 'Peça da empresa nova' })] })
    const onEvaluated = vi.fn()
    const view = render(
      <StockAlertsSection companyId="empresa-a" userId="u1" service={slowService} onSessionExpired={vi.fn()} onEvaluated={onEvaluated} />,
    )
    await waitFor(() => expect(slowService.callsOf('listAlerts')).toHaveLength(1))
    view.rerender(
      <StockAlertsSection companyId="empresa-b" userId="u1" service={nextService} onSessionExpired={vi.fn()} onEvaluated={onEvaluated} />,
    )
    await queueLoaded()
    expect(screen.getByText('Peça da empresa nova')).toBeInTheDocument()
    slow.release()
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByText('Peça da empresa antiga')).not.toBeInTheDocument()
    expect(screen.getByText('Peça da empresa nova')).toBeInTheDocument()
  })

  it('percorre as abas com as setas, Home e End', async () => {
    const { user } = renderSection()
    await queueLoaded()
    const fila = screen.getByRole('tab', { name: /^Fila/ })
    fila.focus()
    expect(fila).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('tab', { name: /^Adiados/ })).toHaveAttribute('tabindex', '-1')
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: /^Não lidos/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: /^Não lidos/ })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: /^Todos/ })).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: /^Fila/ })).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: /^Fila/ })).toHaveFocus()
    expect(screen.getByRole('tabpanel', { name: /^Fila/ })).toBeInTheDocument()
  })

  it('informa o integrador sobre a visão e restaura a visão inicial', async () => {
    const { onViewChange, user } = renderSection({ initialView: { view: 'alerts', status: 'resolved', category: 'GPU', band: 'critical', page: 1 } })
    await queueLoaded()
    expect(onViewChange).toHaveBeenLastCalledWith({ view: 'alerts', status: 'resolved', band: 'critical', category: 'GPU', page: 1 })
    expect(screen.getByRole('searchbox', { name: 'Categoria' })).toHaveValue('GPU')
    await openView(user, 'Capital parado')
    expect(onViewChange).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'capital' }))
  })

  it('mostra o serviço indisponível sem quebrar', () => {
    render(<StockAlertsSection companyId={FIXTURE_COMPANY_ID} service={null} onSessionExpired={vi.fn()} />)
    expect(screen.getByRole('alert')).toHaveTextContent('não está disponível')
  })
})

describe('ALT-01 · capital parado', () => {
  it('separa capital a custo e valor de venda, com cobertura parcial, subtotal e lacunas', async () => {
    const { user } = renderSection()
    await queueLoaded()
    await openView(user, 'Capital parado')
    const card = (await screen.findByRole('article', { name: /Parado ou crítico/ })) as HTMLElement

    const cost = card.querySelector('[data-money="cost"]') as HTMLElement
    const sale = card.querySelector('[data-money="sale"]') as HTMLElement
    expect(cost).toHaveAttribute('data-coverage', 'partial')
    expect(within(cost).getByText(money(480000))).toBeInTheDocument()
    expect(within(cost).getByText('Cobertura parcial')).toBeInTheDocument()
    expect(within(cost).getByText('Subtotal conhecido')).toBeInTheDocument()
    expect(within(cost).getByText(/5 de 8 unidades com custo conhecido \(62,5%\)\. Não é o total do recorte\./)).toBeInTheDocument()
    expect(within(cost).getByText('3 unidades sem custo conhecido')).toBeInTheDocument()
    // Custo zero declarado é valor conhecido, em nota separada da lacuna.
    expect(within(cost).getByText('1 unidade com custo zero declarado')).toBeInTheDocument()
    expect(within(sale).getByText(money(910000))).toBeInTheDocument()
    expect(within(sale).getByText('2 unidades sem preço anunciado')).toBeInTheDocument()
    expect(card).toHaveTextContent('Capital a custo')
    expect(card).toHaveTextContent('Valor estimado de venda')

    // Cobertura completa mostra o total, sem subtotal.
    const critical = document.getElementById('alt-cap-critical')!.closest('article') as HTMLElement
    const criticalCost = critical.querySelector('[data-money="cost"]') as HTMLElement
    expect(criticalCost).toHaveAttribute('data-coverage', 'complete')
    expect(within(criticalCost).getByText(money(150000))).toBeInTheDocument()
    expect(within(criticalCost).getByText('Cobertura completa')).toBeInTheDocument()
    expect(within(criticalCost).queryByText('Subtotal conhecido')).not.toBeInTheDocument()
  })

  it('mantém idade indisponível, suspensas e zero declarado separados de valores conhecidos', async () => {
    const { user } = renderSection()
    await queueLoaded()
    await openView(user, 'Capital parado')
    const unavailable = await screen.findByRole('article', { name: 'Idade indisponível' })
    expect(within(unavailable).getByText('1 unidade: sem data de entrada')).toBeInTheDocument()
    expect(within(unavailable).getByText('1 unidade: data de entrada inválida')).toBeInTheDocument()
    const cost = unavailable.querySelector('[data-money="cost"]') as HTMLElement
    expect(cost).toHaveAttribute('data-coverage', 'unavailable')
    expect(within(cost).getByText('Indisponível')).toBeInTheDocument()
    expect(within(cost).queryByText(money(0))).not.toBeInTheDocument()
    expect(within(cost).getByText(/Nenhuma das 2 unidades tem custo conhecido/)).toBeInTheDocument()

    const suspended = screen.getByRole('article', { name: /Suspensas por reserva ou manutenção/ })
    const suspendedCost = suspended.querySelector('[data-money="cost"]') as HTMLElement
    // Duas unidades com custo zero declarado: total completo de R$ 0,00, não uma lacuna.
    expect(suspendedCost).toHaveAttribute('data-coverage', 'complete')
    expect(within(suspendedCost).getByText(money(0))).toBeInTheDocument()
    expect(within(suspendedCost).getByText('2 unidades com custo zero declarado')).toBeInTheDocument()
    expect(within(suspendedCost).queryByText(/sem custo conhecido/)).not.toBeInTheDocument()
  })

  it('declara o escopo, leva a categoria à busca de avisos e abre o estoque quando o integrador liga o link', async () => {
    const { user, onOpenInventoryCategory, service } = renderSection()
    await queueLoaded()
    await openView(user, 'Capital parado')
    expect(await screen.findByTestId('capital-scope')).toHaveTextContent('Escopo: empresa inteira')
    await user.click(screen.getByRole('button', { name: 'Abrir SSD no estoque' }))
    expect(onOpenInventoryCategory).toHaveBeenCalledWith('SSD')

    await user.click(screen.getByRole('button', { name: 'Ver avisos de SSD' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Avisos/, selected: true })).toBeInTheDocument())
    await waitFor(() => expect(service.callsOf('listAlerts').at(-1)!.args[1]).toMatchObject({ category: 'SSD', page: 1 }))
    expect(screen.getByRole('searchbox', { name: 'Categoria' })).toHaveValue('SSD')
  })

  it('mostra o erro do relatório sem esconder a fila', async () => {
    const service = createFixtureStockAlertsService()
    service.failNext('getAgingReport', 'network', 'Não foi possível falar com o servidor. Verifique a conexão.')
    renderSection({}, service)
    await queueLoaded()
    expect(await screen.findByText(/Não foi possível carregar o capital parado/)).toBeInTheDocument()
    expect(screen.getAllByRole('row').slice(1).length).toBeGreaterThan(0)
  })

  it('não oferece entrada de preço nem de capital', async () => {
    const { user } = renderSection()
    await queueLoaded()
    await openView(user, 'Capital parado')
    await screen.findByRole('article', { name: /Parado ou crítico/ })
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
    expect(screen.getByText(/Valores somente de leitura/)).toBeInTheDocument()
  })
})

describe('ALT-01 · limites por categoria', () => {
  async function openPolicies(props: Partial<StockAlertsSectionProps> = {}, service?: FixtureStockAlertsService) {
    const rendered = renderSection(props, service)
    await queueLoaded()
    await openView(rendered.user, 'Limites por categoria')
    await screen.findByRole('table', { name: 'Políticas por categoria' })
    return rendered
  }

  it('lista a política padrão e as políticas com versão', async () => {
    await openPolicies()
    expect(screen.getByRole('region', { name: 'Política padrão' })).toHaveTextContent('Atenção 16+ · Parado 31+ · Crítico 46+ dias')
    expect(screen.getByRole('region', { name: 'Política padrão' })).toHaveTextContent('Reservadas: suspendem o aviso')
    const item = screen.getByRole('table', { name: 'Políticas por categoria' })
    expect(within(item).getByText(/Atenção 10\+ · Parado 20\+ · Crítico 40\+ dias/)).toBeInTheDocument()
    expect(within(item).getByText(/Versão 1/)).toBeInTheDocument()
  })

  it('valida limites crescentes e inteiros antes de enviar', async () => {
    const { user, service } = await openPolicies()
    await user.click(screen.getByRole('button', { name: 'Nova política' }))
    const form = screen.getByRole('form', { name: 'Nova política de categoria' })
    await user.click(within(form).getByRole('button', { name: 'Criar política' }))
    expect(within(form).getByText('Informe a categoria.')).toBeInTheDocument()

    await user.type(within(form).getByLabelText('Categoria'), 'SSD')
    fireEvent.change(within(form).getByLabelText('Atenção (dias)'), { target: { value: '30' } })
    fireEvent.change(within(form).getByLabelText('Parado (dias)'), { target: { value: '30' } })
    await user.click(within(form).getByRole('button', { name: 'Criar política' }))
    expect(within(form).getByText('Parado precisa começar depois de Atenção.')).toBeInTheDocument()
    expect(within(form).getByLabelText('Parado (dias)')).toHaveAttribute('aria-invalid', 'true')

    fireEvent.change(within(form).getByLabelText('Parado (dias)'), { target: { value: '4,5' } })
    await user.click(within(form).getByRole('button', { name: 'Criar política' }))
    expect(within(form).getByText('Parado: use um número inteiro de dias.')).toBeInTheDocument()

    fireEvent.change(within(form).getByLabelText('Parado (dias)'), { target: { value: '50' } })
    fireEvent.change(within(form).getByLabelText('Crítico (dias)'), { target: { value: '50' } })
    await user.click(within(form).getByRole('button', { name: 'Criar política' }))
    expect(within(form).getByText('Crítico precisa começar depois de Parado.')).toBeInTheDocument()
    expect(service.callsOf('upsertCategoryPolicy')).toHaveLength(0)

    // Categoria já existente deve ser editada, não duplicada.
    fireEvent.change(within(form).getByLabelText('Categoria'), { target: { value: ' gpu ' } })
    fireEvent.change(within(form).getByLabelText('Crítico (dias)'), { target: { value: '80' } })
    await user.click(within(form).getByRole('button', { name: 'Criar política' }))
    expect(within(form).getByText('Esta categoria já tem política. Edite a existente.')).toBeInTheDocument()
  })

  it('cria a política, informa a reavaliação da fila e atualiza o contador do integrador', async () => {
    const { user, service, onEvaluated } = await openPolicies()
    await user.click(screen.getByRole('button', { name: 'Nova política' }))
    const form = screen.getByRole('form', { name: 'Nova política de categoria' })
    await user.type(within(form).getByLabelText('Categoria'), 'SSD')
    fireEvent.change(within(form).getByLabelText('Atenção (dias)'), { target: { value: '7' } })
    fireEvent.change(within(form).getByLabelText('Parado (dias)'), { target: { value: '14' } })
    fireEvent.change(within(form).getByLabelText('Crítico (dias)'), { target: { value: '21' } })
    await user.click(within(form).getByLabelText('Avisar também quando a unidade estiver reservada'))
    await user.click(within(form).getByRole('button', { name: 'Criar política' }))

    await waitFor(() => expect(service.callsOf('upsertCategoryPolicy')).toHaveLength(1))
    expect(service.callsOf('upsertCategoryPolicy')[0]!.args[0]).toEqual({
      companyId: FIXTURE_COMPANY_ID,
      category: 'SSD',
      thresholds: { attentionMinDays: 7, stalledMinDays: 14, criticalMinDays: 21 },
      alertOnReserved: true,
      alertOnInMaintenance: false,
      expectedVersion: null,
    })
    expect(await screen.findByText(/Política de SSD salva \(versão 1\)\. Fila reavaliada: 1 aviso novo/)).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Políticas por categoria' })).toHaveTextContent('SSD')
    expect(onEvaluated).toHaveBeenLastCalledWith(expect.objectContaining({ trigger: 'policy_change' }))
    // A fila e o capital são recarregados depois da mudança.
    await waitFor(() => expect(service.callsOf('listAlerts').length).toBeGreaterThanOrEqual(2))
  })

  it('revisa a versão atual depois de um conflito e só grava de novo com confirmação', async () => {
    const { user, service } = await openPolicies()
    await user.click(screen.getByRole('button', { name: /^Editar política de GPU/ }))
    const form = screen.getByRole('form', { name: 'Editar política de GPU' })
    expect(within(form).getByText(/versão 1/)).toBeInTheDocument()
    fireEvent.change(within(form).getByLabelText('Crítico (dias)'), { target: { value: '60' } })

    // Outra pessoa salva antes: limites e regra de reservada mudam, a versão sobe para 2.
    service.bumpPolicyElsewhere('GPU', { thresholds: { attentionMinDays: 12, stalledMinDays: 24, criticalMinDays: 45 }, alertOnReserved: true })
    await user.click(within(form).getByRole('button', { name: 'Salvar política' }))

    const review = await screen.findByRole('group', { name: /A política de GPU mudou em outra operação/ })
    expect(review).toHaveTextContent('A versão atual é a 2')
    expect(review).toHaveTextContent('Nada foi gravado pelo seu envio')
    const table = within(review).getByRole('table')
    expect(within(table).getByRole('row', { name: /Crítico \(dias\) 60 45/ })).toBeInTheDocument()
    expect(within(table).getByRole('row', { name: /Unidade reservada Suspende o aviso Gera aviso/ })).toBeInTheDocument()
    // O foco vai para o título da revisão.
    expect(within(review).getByRole('heading', { name: /mudou em outra operação/ })).toHaveFocus()
    expect(service.callsOf('upsertCategoryPolicy')).toHaveLength(1)

    await user.click(within(review).getByRole('button', { name: 'Gravar meu rascunho sobre a versão 2' }))
    await waitFor(() => expect(service.callsOf('upsertCategoryPolicy')).toHaveLength(2))
    expect(service.callsOf('upsertCategoryPolicy')[1]!.args[0]).toMatchObject({ category: 'GPU', expectedVersion: 2 })
    expect(await screen.findByText(/Política de GPU salva \(versão 3\)/)).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: /mudou em outra operação/ })).not.toBeInTheDocument()
  })

  it('permite abandonar o rascunho do conflito e editar a partir da versão atual', async () => {
    const { user, service } = await openPolicies()
    await user.click(screen.getByRole('button', { name: /^Editar política de GPU/ }))
    const form = screen.getByRole('form', { name: 'Editar política de GPU' })
    fireEvent.change(within(form).getByLabelText('Atenção (dias)'), { target: { value: '5' } })
    service.bumpPolicyElsewhere('GPU', { thresholds: { attentionMinDays: 11, stalledMinDays: 22, criticalMinDays: 44 } })
    await user.click(within(form).getByRole('button', { name: 'Salvar política' }))
    const review = await screen.findByRole('group', { name: /mudou em outra operação/ })
    await user.click(within(review).getByRole('button', { name: 'Editar a partir da versão atual' }))
    const fresh = await screen.findByRole('form', { name: 'Editar política de GPU' })
    expect(within(fresh).getByLabelText('Atenção (dias)')).toHaveValue('11')
    expect(within(fresh).getByText(/versão 2/)).toBeInTheDocument()
  })

  it('remove com confirmação usando a versão exibida e mostra conflito de versão ao remover', async () => {
    const { user, service } = await openPolicies()
    service.bumpPolicyElsewhere('GPU', { alertOnInMaintenance: true })
    await user.click(screen.getByRole('button', { name: /^Remover política de GPU/ }))
    const confirm = screen.getByRole('group', { name: 'Remover política de GPU' })
    expect(confirm).toHaveTextContent('versão 1')
    await user.click(within(confirm).getByRole('button', { name: 'Confirmar remoção' }))
    const review = await screen.findByRole('group', { name: /A política de GPU mudou em outra operação/ })
    expect(review).toHaveTextContent('A versão atual é a 2')
    expect(service.state.policies).toHaveLength(1)

    await user.click(within(review).getByRole('button', { name: 'Remover a versão 2' }))
    const again = await screen.findByRole('group', { name: 'Remover política de GPU' })
    await user.click(within(again).getByRole('button', { name: 'Confirmar remoção' }))
    await waitFor(() => expect(service.state.policies).toHaveLength(0))
    expect(service.callsOf('deleteCategoryPolicy').at(-1)!.args[0]).toEqual({ companyId: FIXTURE_COMPANY_ID, category: 'GPU', expectedVersion: 2 })
    expect(await screen.findByText(/Política de GPU removida/)).toBeInTheDocument()
  })

  it('mostra o estado vazio e o erro de carregamento das políticas', async () => {
    const service = createFixtureStockAlertsService({ policies: [] })
    service.failNext('listCategoryPolicies', 'network', 'Não foi possível falar com o servidor. Verifique a conexão.')
    const { user } = renderSection({}, service)
    await queueLoaded()
    await openView(user, 'Limites por categoria')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Não foi possível carregar as políticas')
    await user.click(within(alert).getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByText(/Nenhuma política própria/)).toBeInTheDocument()
  })

  it('usa o estado inicial da política com as categorias oferecidas pelo integrador', async () => {
    const service = createFixtureStockAlertsService({ policies: [buildPolicy({ category: 'GPU' })] })
    const { user } = renderSection({ categoryOptions: ['Placa-mãe', 'gpu'] }, service)
    await queueLoaded()
    await openView(user, 'Limites por categoria')
    await screen.findByRole('table', { name: 'Políticas por categoria' })
    await user.click(screen.getByRole('button', { name: 'Nova política' }))
    const options = Array.from(document.querySelectorAll('datalist option')).map((option) => option.getAttribute('value'))
    expect(options).toContain('Placa-mãe')
    // GPU já tem política: não é sugerida de novo, mesmo em caixa diferente.
    expect(options.filter((value) => value?.toLowerCase() === 'gpu')).toHaveLength(0)
  })
})

describe('ALT-01 · dados sintéticos de contrato', () => {
  it('os avisos de fixture cobrem faixas, estados e suspensões', () => {
    const alerts = buildFixtureAlerts()
    expect(new Set(alerts.map((item) => item.band))).toEqual(new Set(['attention', 'stalled', 'critical']))
    expect(alerts.some((item) => item.suspensionReason === 'reserved')).toBe(true)
    expect(alerts.some((item) => item.suspensionReason === 'in_maintenance')).toBe(true)
    expect(alerts.some((item) => item.status === 'resolved')).toBe(true)
  })
})
