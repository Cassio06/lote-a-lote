import { ToastProvider } from '../ui/Toast'
import { act, render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { parseBrowserMigrationBatch } from '../../migration'
import { BatchHistoryPanel } from './BatchHistoryPanel'
import { createFakeHistoryService, makeReceipt } from './historyTestFixtures'
import { MigrationSection } from './MigrationSection'


function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

const receipts = (count: number, companyId = 'comp-1') =>
  Array.from({ length: count }, (_, index) => makeReceipt(index + 1, { companyId }))

function setup() {
  return userEvent.setup()
}

function detailButtons() {
  return screen.getAllByRole('button', { name: /Ver detalhes do lote confirmado em/ })
}

describe('BatchHistoryPanel · lista', () => {
  it('mostra a primeira página com status, contagens e proveniência, sem ações bloqueadas', async () => {
    const service = createFakeHistoryService(receipts(23))
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)

    expect(await screen.findByRole('list', { name: 'Lotes confirmados' })).toBeInTheDocument()
    expect(service.calls.list).toEqual([{ companyId: 'comp-1', query: { limit: 10, offset: 0 } }])
    expect(screen.getByRole('status')).toHaveTextContent('Mostrando 1 a 10 de 23 lotes · página 1 de 3')
    expect(screen.getAllByRole('listitem').filter((item) => item.matches('li[aria-labelledby]'))).toHaveLength(10)

    const first = within(screen.getAllByRole('listitem')[0]!)
    expect(first.getByText('Confirmado')).toBeInTheDocument()
    expect(first.getByText('Desfazer indisponível')).toBeInTheDocument()
    expect(first.getByText('Vendas gravadas').nextElementSibling).toHaveTextContent('2')
    expect(first.getByText('Despesas gravadas').nextElementSibling).toHaveTextContent('1')
    expect(first.getByText('Mantidas em revisão').nextElementSibling).toHaveTextContent('1')
    expect(first.getByText(/1 arquivo de origem/)).toBeInTheDocument()

    // Desfazer, vincular e exportar seguem sem comando algum.
    expect(screen.queryByRole('button', { name: /desfazer|reverter|vincular|mesclar|exportar/i })).toBeNull()
  })

  it('pagina com Anterior e Próxima, leva o foco ao título e respeita os extremos', async () => {
    const user = setup()
    const service = createFakeHistoryService(receipts(23))
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    await screen.findByRole('list', { name: 'Lotes confirmados' })

    const nav = screen.getByRole('navigation', { name: 'Paginação do histórico de lotes' })
    expect(within(nav).getByRole('button', { name: 'Anterior' })).toBeDisabled()

    await user.click(within(nav).getByRole('button', { name: 'Próxima' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Mostrando 11 a 20 de 23 lotes · página 2 de 3'))
    expect(service.calls.list.at(-1)?.query).toEqual({ limit: 10, offset: 10 })
    expect(screen.getByRole('heading', { name: 'Histórico de lotes importados' })).toHaveFocus()

    await user.click(within(nav).getByRole('button', { name: 'Próxima' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Mostrando 21 a 23 de 23 lotes · página 3 de 3'))
    expect(within(nav).getByRole('button', { name: 'Próxima' })).toBeDisabled()
    expect(detailButtons()).toHaveLength(3)
    // O botão recém-desativado não prende o foco.
    expect(screen.getByRole('heading', { name: 'Histórico de lotes importados' })).toHaveFocus()

    await user.click(within(nav).getByRole('button', { name: 'Anterior' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('página 2 de 3'))
  })

  it('indica carregamento e desativa a paginação enquanto a página não chega', async () => {
    const user = setup()
    const service = createFakeHistoryService(receipts(23))
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    await screen.findByRole('list', { name: 'Lotes confirmados' })

    const gate = service.holdNextList()
    await user.click(screen.getByRole('button', { name: 'Próxima' }))
    expect(screen.getByRole('status')).toHaveTextContent('Carregando o histórico de lotes…')
    expect(screen.getByRole('list', { name: 'Lotes confirmados' })).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled()
    expect(detailButtons()[0]).toBeDisabled()
    await act(async () => gate.release())
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('página 2 de 3'))
  })

  it('mostra o estado vazio com saída para preparar o primeiro lote', async () => {
    const user = setup()
    const onStart = vi.fn()
    const service = createFakeHistoryService([])
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} onStartPreparation={onStart} />)
    expect(await screen.findByText('Nenhum lote confirmado ainda nesta empresa.')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Lotes confirmados' })).toBeNull()
    expect(screen.queryByRole('navigation', { name: /Paginação/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Preparar o primeiro lote' }))
    expect(onStart).toHaveBeenCalledTimes(1)
  })

  it('mostra erro com nova tentativa e não deixa a lista antiga passar por atual', async () => {
    const user = setup()
    const service = createFakeHistoryService(receipts(3))
    service.failNextList('network')
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)

    expect(await screen.findByRole('alert')).toHaveTextContent('Recusa roteirizada (network).')
    expect(screen.queryByRole('list', { name: 'Lotes confirmados' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('list', { name: 'Lotes confirmados' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('trata exceção do serviço como falha recuperável', async () => {
    const service = createFakeHistoryService(receipts(1))
    service.failNextList('throw')
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível consultar o histórico agora')
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeEnabled()
  })

  it('encerra a sessão sem exibir dados nem oferecer nova tentativa', async () => {
    const onExpired = vi.fn()
    const service = createFakeHistoryService(receipts(3))
    service.failNextList('session_expired')
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} onSessionExpired={onExpired} />)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(onExpired).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull()
    expect(screen.queryByRole('list', { name: 'Lotes confirmados' })).toBeNull()
  })

  it('descarta o resultado tardio de outra empresa', async () => {
    const service = createFakeHistoryService([...receipts(3, 'comp-1'), makeReceipt(40, { companyId: 'comp-2' })])
    const gate = service.holdNextList()
    const view = render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    expect(screen.getByRole('status')).toHaveTextContent('Carregando')

    view.rerender(<BatchHistoryPanel service={service} companyId="comp-2" refreshKey={0} />)
    expect(await screen.findByRole('list', { name: 'Lotes confirmados' })).toBeInTheDocument()
    expect(detailButtons()).toHaveLength(1)

    await act(async () => gate.release())
    expect(service.calls.list.map((call) => call.companyId)).toEqual(['comp-1', 'comp-2'])
    expect(detailButtons()).toHaveLength(1)
    expect(screen.getByRole('status')).toHaveTextContent('Mostrando 1 a 1 de 1 lote · página 1 de 1')
  })

  it('descarta a resposta antiga quando uma atualização mais nova já chegou', async () => {
    const service = createFakeHistoryService(receipts(1))
    const slow = service.holdNextList()
    const view = render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    service.setBatches(receipts(2))
    view.rerender(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={1} />)
    await waitFor(() => expect(detailButtons()).toHaveLength(2))

    // A resposta antiga (1 lote) chega por último e não pode sobrescrever a mais nova (2 lotes).
    await act(async () => slow.release())
    expect(detailButtons()).toHaveLength(2)
    expect(screen.getByRole('status')).toHaveTextContent('Mostrando 1 a 2 de 2 lotes')
  })

  it('volta à última página quando a lista encolheu e a página pedida sumiu', async () => {
    const user = setup()
    const service = createFakeHistoryService(receipts(23))
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    await screen.findByRole('list', { name: 'Lotes confirmados' })
    await user.click(screen.getByRole('button', { name: 'Próxima' }))
    await user.click(screen.getByRole('button', { name: 'Próxima' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('página 3 de 3'))

    service.setBatches(receipts(12))
    await user.click(screen.getByRole('button', { name: 'Anterior' }))
    await user.click(screen.getByRole('button', { name: 'Próxima' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Mostrando 11 a 12 de 12 lotes · página 2 de 2'))
  })

  it('recarrega quando uma nova confirmação muda a chave de atualização', async () => {
    const service = createFakeHistoryService(receipts(1))
    const view = render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    await screen.findByRole('list', { name: 'Lotes confirmados' })
    service.setBatches(receipts(2))
    view.rerender(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={1} />)
    await waitFor(() => expect(detailButtons()).toHaveLength(2))
  })
})

describe('BatchHistoryPanel · detalhe', () => {
  const rich = makeReceipt(7, {
    fileName: 'vendas_sintetica_fixa.csv',
    competences: [
      { year: 2026, month: 3 },
      { year: 2026, month: 5 },
    ],
  })

  it('abre o detalhe com proveniência, período, valores e contagens e devolve o foco ao voltar', async () => {
    const user = setup()
    const service = createFakeHistoryService([rich, makeReceipt(8)])
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    await screen.findByRole('list', { name: 'Lotes confirmados' })

    const opener = detailButtons()[0]!
    await user.click(opener)
    expect(service.calls.detail).toEqual([{ companyId: 'comp-1', batchId: rich.batchId }])

    const heading = await screen.findByRole('heading', { name: /Detalhe do lote/ })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(screen.queryByRole('list', { name: 'Lotes confirmados' })).toBeNull()

    expect(await screen.findByText('Período de referência')).toBeInTheDocument()
    expect(screen.getByText('Período de referência').nextElementSibling).toHaveTextContent('03/2026 a 05/2026')
    expect(screen.getByText('Status').nextElementSibling).toHaveTextContent('Confirmado')

    // Proveniência por arquivo, aba e linha, com hash abreviado.
    const files = screen.getByRole('region', { name: 'Arquivos de origem' })
    expect(within(files).getByText('vendas_sintetica_fixa.csv')).toBeInTheDocument()
    expect(within(files).getByText(/aba “Março”/)).toBeInTheDocument()
    expect(screen.getAllByText(/vendas_sintetica_fixa\.csv · aba “Março” · linha 2/).length).toBeGreaterThan(0)

    // Valores e contagens do recibo, já como gravados.
    expect(screen.getByText('Vendas gravadas no histórico').nextElementSibling).toHaveTextContent('2')
    expect(screen.getByText('Receita total das vendas').nextElementSibling).toHaveTextContent('3.600,00')
    expect(screen.getByRole('list', { name: 'Resumo por mês de referência' })).toBeInTheDocument()
    expect(screen.queryByText(/recibo recuperado|primeira gravação/)).toBeNull()

    // Guardas de desfazer, vincular e exportar permanecem registradas e sem comando.
    expect(screen.getByText(/Nenhuma reversão é oferecida/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /desfazer|reverter|vincular|mesclar|exportar/i })).toBeNull()

    await user.click(screen.getAllByRole('button', { name: 'Voltar ao histórico' })[0]!)
    expect(await screen.findByRole('list', { name: 'Lotes confirmados' })).toBeInTheDocument()
    await waitFor(() => expect(detailButtons()[0]).toHaveFocus())
    expect(service.calls.list).toHaveLength(1)
  })

  it('fecha com Escape e mostra carregamento enquanto o recibo não chega', async () => {
    const user = setup()
    const service = createFakeHistoryService([rich])
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    await screen.findByRole('list', { name: 'Lotes confirmados' })

    const gate = service.holdNextDetail()
    await user.click(detailButtons()[0]!)
    expect(await screen.findByText('Carregando o detalhe do lote…')).toBeInTheDocument()
    await act(async () => gate.release())
    await screen.findByText('Período de referência')

    await user.keyboard('{Escape}')
    expect(await screen.findByRole('list', { name: 'Lotes confirmados' })).toBeInTheDocument()
    await waitFor(() => expect(detailButtons()[0]).toHaveFocus())
  })

  it('descarta o detalhe tardio de um lote já fechado', async () => {
    const user = setup()
    const service = createFakeHistoryService([rich])
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    await screen.findByRole('list', { name: 'Lotes confirmados' })

    const gate = service.holdNextDetail()
    await user.click(detailButtons()[0]!)
    await screen.findByText('Carregando o detalhe do lote…')
    await user.click(screen.getByRole('button', { name: 'Voltar ao histórico' }))
    await act(async () => gate.release())

    expect(screen.getByRole('list', { name: 'Lotes confirmados' })).toBeInTheDocument()
    expect(screen.queryByText('Período de referência')).toBeNull()
    expect(screen.queryByRole('heading', { name: /Detalhe do lote/ })).toBeNull()
  })

  it('mostra erro do detalhe com nova tentativa e saída para a lista', async () => {
    const user = setup()
    const service = createFakeHistoryService([rich])
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    await screen.findByRole('list', { name: 'Lotes confirmados' })

    service.failNextDetail('not_found')
    await user.click(detailButtons()[0]!)
    expect(await screen.findByRole('alert')).toHaveTextContent('Recusa roteirizada (not_found).')
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Período de referência')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('recusa um recibo que não é do lote pedido nem da empresa atual', async () => {
    const user = setup()
    const service = createFakeHistoryService([rich])
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} />)
    await screen.findByRole('list', { name: 'Lotes confirmados' })

    service.getImportBatchDetail = async () => ({ ok: true, data: { batch: makeReceipt(99) } })
    await user.click(detailButtons()[0]!)
    expect(await screen.findByRole('alert')).toHaveTextContent('outro lote que não o pedido')
    expect(screen.queryByText('Período de referência')).toBeNull()
  })

  it('encerra a sessão quando o detalhe volta session_expired', async () => {
    const user = setup()
    const onExpired = vi.fn()
    const service = createFakeHistoryService([rich])
    render(<BatchHistoryPanel service={service} companyId="comp-1" refreshKey={0} onSessionExpired={onExpired} />)
    await screen.findByRole('list', { name: 'Lotes confirmados' })
    service.failNextDetail('session_expired')
    await user.click(detailButtons()[0]!)
    await screen.findByRole('alert')
    expect(onExpired).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Período de referência')).toBeNull()
  })
})

describe('MigrationSection · área de histórico', () => {
  function renderSection(
    service?: ReturnType<typeof createFakeHistoryService>,
    props: { companyId?: string; parse?: typeof parseBrowserMigrationBatch | null } = {},
  ) {
    const parse = props.parse === undefined ? parseBrowserMigrationBatch : (props.parse ?? undefined)
    return render(
      <MigrationSection
        userId="user-1"
        companyId={props.companyId ?? 'comp-1'}
        parseBrowserMigrationBatch={parse}
        confirmationService={service}
      />,
    )
  }

  it('não oferece histórico sem o serviço de confirmação', () => {
    renderSection(undefined)
    expect(screen.queryByRole('button', { name: 'Histórico de lotes' })).toBeNull()
    expect(screen.queryByRole('navigation', { name: 'Áreas da importação' })).toBeNull()
  })

  it('abre o histórico pela navegação, após recarregar, e volta à preparação', async () => {
    const user = setup()
    const service = createFakeHistoryService(receipts(2))
    renderSection(service)

    const areas = screen.getByRole('navigation', { name: 'Áreas da importação' })
    expect(within(areas).getByRole('button', { name: 'Preparar planilhas' })).toHaveAttribute('aria-current', 'page')
    expect(service.calls.list).toHaveLength(0)

    await user.click(within(areas).getByRole('button', { name: 'Histórico de lotes' }))
    expect(within(areas).getByRole('button', { name: 'Histórico de lotes' })).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByRole('list', { name: 'Lotes confirmados' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Etapas da preparação' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Selecionar arquivos e abas' })).toBeNull()

    await user.click(within(areas).getByRole('button', { name: 'Preparar planilhas' }))
    expect(screen.getByRole('heading', { name: 'Selecionar arquivos e abas' })).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Lotes confirmados' })).toBeNull()
  })

  it('leva do estado vazio à preparação', async () => {
    const user = setup()
    renderSection(createFakeHistoryService([]))
    await user.click(screen.getByRole('button', { name: 'Histórico de lotes' }))
    await user.click(await screen.findByRole('button', { name: 'Preparar o primeiro lote' }))
    expect(screen.getByRole('heading', { name: 'Selecionar arquivos e abas' })).toBeInTheDocument()
  })

  it('segue a empresa: trocar de empresa descarta o histórico anterior', async () => {
    const user = setup()
    const service = createFakeHistoryService([...receipts(2, 'comp-1'), makeReceipt(50, { companyId: 'comp-2' })])
    const view = renderSection(service)
    await user.click(screen.getByRole('button', { name: 'Histórico de lotes' }))
    await waitFor(() => expect(detailButtons()).toHaveLength(2))

    view.rerender(
      <MigrationSection
        userId="user-1"
        companyId="comp-2"
        parseBrowserMigrationBatch={parseBrowserMigrationBatch}
        confirmationService={service}
      />,
    )
    // A área volta à preparação com a empresa nova; abrir o histórico mostra só a empresa atual.
    expect(screen.getByRole('button', { name: 'Preparar planilhas' })).toHaveAttribute('aria-current', 'page')
    await user.click(screen.getByRole('button', { name: 'Histórico de lotes' }))
    await waitFor(() => expect(detailButtons()).toHaveLength(1))
    expect(service.calls.list.map((call) => call.companyId)).toEqual(['comp-1', 'comp-2'])
  })

  it('mantém o histórico acessível mesmo sem leitura local de planilhas', async () => {
    const service = createFakeHistoryService(receipts(2))
    renderSection(service, { parse: null })
    expect(screen.getByRole('alert')).toHaveTextContent('A leitura local de planilhas não está disponível')
    expect(await screen.findByRole('list', { name: 'Lotes confirmados' })).toBeInTheDocument()
  })
})
