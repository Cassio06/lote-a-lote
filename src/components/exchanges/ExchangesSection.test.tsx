import { ToastProvider } from '../ui/Toast'
import { act, render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  loadPendingExchangeCommandMarker,
  savePendingExchangeCommandMarker,
} from '../../exchanges/pendingExchangeCommandStorage'
import type {
  ConfirmExchangeResult,
  ExchangeResult,
  ExchangesSectionProps,
} from '../../exchanges/types'
import {
  NETWORK,
  byIds,
  cents,
  confirmResult,
  deferred,
  exchangeDetail,
  exchangeSummary,
  exchangeTotals,
  exchangesPage,
  reviewSnapshotFor,
} from './exchangeTestFixtures'
import { createService, type FakeExchangesService } from './exchangeTestService'
import { ExchangesSection } from './ExchangesSection'
import { resetAllPendingExchangeControllers } from './pendingExchangeController'


function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

const money = (value: string) => new RegExp(value.replace('R$ ', 'R\\$\\s').replace(/\./g, '\\.'))

function renderSection(service: FakeExchangesService, props: Partial<ExchangesSectionProps> = {}) {
  const onSessionExpired = vi.fn()
  const onPendingMarkerChanged = vi.fn()
  const view = render(
    <ExchangesSection
      userId="user-1"
      companyId="comp-1"
      service={service}
      onSessionExpired={onSessionExpired}
      onPendingMarkerChanged={onPendingMarkerChanged}
      {...props}
    />,
  )
  return { ...view, onSessionExpired, onPendingMarkerChanged }
}

/** Simula o que resta após recarregar a página: só o marcador opaco. */
function seedMarker(key = 'neg03-exchange-antiga') {
  savePendingExchangeCommandMarker('user-1', 'comp-1', {
    commandType: 'confirm_exchange',
    idempotencyKey: key,
    exchangeId: null,
    deliveredItemId: null,
    startedAt: '2026-12-11T11:00:00Z',
  })
}

const storedKey = () => loadPendingExchangeCommandMarker('user-1', 'comp-1')?.idempotencyKey
const pendingPanel = () => screen.getByRole('region', { name: /Confirmação pendente/ })

type User = ReturnType<typeof userEvent.setup>

/**
 * Troca de CA-09: GPU-A + PSU-A (R$ 1.500,00 de origem) por GPU-B + PSU-B, com R$ 550,00 de volta.
 * Valores atribuídos: entregues R$ 2.300,00 contra R$ 2.350,00 do lado recebido (divergência de R$ 50,00).
 */
async function fillCa09(user: User) {
  await user.click(await screen.findByRole('checkbox', { name: /GPU-A/ }))
  await user.click(screen.getByRole('checkbox', { name: /PSU-A/ }))
  await user.type(screen.getByLabelText('Valor combinado a GPU-A (R$)'), '1500,00')
  await user.type(screen.getByLabelText('Valor combinado a PSU-A (R$)'), '800,00')

  await user.type(screen.getByLabelText('SKU da unidade recebida 1'), 'GPU-B')
  await user.type(screen.getByLabelText('Nome da unidade recebida 1'), 'GPU recebida')
  await user.type(screen.getByLabelText('Categoria da unidade recebida 1'), 'GPU')
  await user.selectOptions(screen.getByLabelText('Condição da unidade recebida 1'), 'used')
  await user.type(screen.getByLabelText('Valor combinado da unidade recebida 1 (R$)'), '1600,00')

  await user.click(screen.getByRole('button', { name: 'Adicionar unidade recebida' }))
  await user.type(screen.getByLabelText('SKU da unidade recebida 2'), 'PSU-B')
  await user.type(screen.getByLabelText('Nome da unidade recebida 2'), 'Fonte recebida')
  await user.type(screen.getByLabelText('Categoria da unidade recebida 2'), 'Fonte')
  await user.selectOptions(screen.getByLabelText('Condição da unidade recebida 2'), 'used')
  await user.type(screen.getByLabelText('Valor combinado da unidade recebida 2 (R$)'), '200,00')

  await user.type(screen.getByLabelText('Data da troca'), '2026-12-05')
  await user.click(screen.getByRole('radio', { name: 'Volta recebida na data efetiva' }))
  await user.type(screen.getByLabelText('Valor da volta recebida (R$)'), '550,00')
  await user.type(screen.getByLabelText('Data efetiva da volta no caixa'), '2026-12-07')
}

async function reviewCa09(user: User) {
  await fillCa09(user)
  await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
  await screen.findByRole('heading', { name: 'Revise antes de confirmar' })
}

/** Troca 1:1 simples (sem volta) de uma unidade de origem conhecida. */
async function fillOneToOne(user: User, sku = 'SSD-X') {
  await user.click(await screen.findByRole('checkbox', { name: new RegExp(sku) }))
  await user.type(screen.getByLabelText(`Valor combinado a ${sku} (R$)`), '400,00')
  await user.type(screen.getByLabelText('SKU da unidade recebida 1'), 'SSD-Y')
  await user.type(screen.getByLabelText('Nome da unidade recebida 1'), 'SSD recebido')
  await user.type(screen.getByLabelText('Categoria da unidade recebida 1'), 'SSD')
  await user.selectOptions(screen.getByLabelText('Condição da unidade recebida 1'), 'used')
  await user.type(screen.getByLabelText('Valor combinado da unidade recebida 1 (R$)'), '400,00')
  await user.type(screen.getByLabelText('Data da troca'), '2026-12-05')
}

async function confirmReviewed(user: User) {
  await user.click(screen.getByLabelText(/Conferi a divisão do custo/))
  await user.click(screen.getByRole('button', { name: 'Confirmar troca' }))
}

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('NEG-03 · lista de trocas', () => {
  it('mostra totais exatos do servidor e abre o detalhe por teclado devolvendo o foco', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.listExchanges.mockResolvedValue({
      ok: true,
      data: exchangesPage({
        totals: exchangeTotals({ originCostBasisTotalCents: 9007199254740993n }),
      }),
    })
    renderSection(service)

    expect(screen.getByRole('status')).toHaveTextContent('Carregando trocas')
    const totals = await screen.findByRole('region', { name: 'Totais do recorte' })
    expect(totals).toHaveTextContent('Somam 1 troca · 1 com volta, 0 sem volta')
    // Acima de Number.MAX_SAFE_INTEGER o total segue exato.
    expect(within(totals).getByText(/90\.071\.992\.547\.409,93/)).toBeInTheDocument()
    expect(within(totals).getByText(money('R$ 550,00'))).toBeInTheDocument()

    const open = screen.getByRole('button', { name: /Abrir troca: 05\/12\/2026 · GPU-A, PSU-A por GPU-B, PSU-B/ })
    open.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('heading', { level: 1, name: 'Troca de 05/12/2026' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Voltar às trocas' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Abrir troca: 05\/12\/2026/ })).toHaveFocus(),
    )
  })

  it('aplica filtros e busca ao servidor e limpa o recorte vazio', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service)
    await screen.findByRole('region', { name: 'Totais do recorte' })

    service.listExchanges.mockResolvedValue({
      ok: true,
      data: exchangesPage({ items: [], filteredTotalCount: 0 }),
    })
    await user.type(screen.getByLabelText('Buscar troca'), '  GPU-Z ')
    await user.click(screen.getByRole('button', { name: 'Filtros' }))
    await user.selectOptions(screen.getByLabelText('Volta'), 'without_boot')
    await user.selectOptions(screen.getByLabelText('Desfecho das recebidas'), 'fully_resold')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))

    expect(await screen.findByText('Nenhuma troca neste recorte de busca e filtros.')).toBeInTheDocument()
    const last = service.listExchanges.mock.calls.at(-1)!
    expect(last[1]).toMatchObject({
      search: 'GPU-Z',
      bootFilter: 'without_boot',
      resaleStatus: 'fully_resold',
      page: 0,
    })

    service.listExchanges.mockResolvedValue({ ok: true, data: exchangesPage() })
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(await screen.findByRole('button', { name: /Abrir troca/ })).toBeInTheDocument()
    expect(service.listExchanges.mock.calls.at(-1)![1]).toMatchObject({
      search: '',
      bootFilter: 'all',
      resaleStatus: 'all',
    })
  })

  it('explica a lista vazia, o erro de leitura com nova tentativa e a sessão expirada', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.listExchanges.mockResolvedValueOnce({
      ok: false,
      code: 'unknown',
      message: 'Falha ao listar.',
    })
    const { onSessionExpired } = renderSection(service)
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha ao listar.')

    service.listExchanges.mockResolvedValueOnce({
      ok: true,
      data: exchangesPage({
        items: [],
        filteredTotalCount: 0,
        totals: exchangeTotals({ totalCount: 0 }),
      }),
    })
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByText(/Nenhuma troca registrada/)).toBeInTheDocument()

    service.listExchanges.mockResolvedValueOnce({
      ok: false,
      code: 'session_expired',
      message: 'Sessão expirada.',
    })
    await user.click(screen.getByRole('button', { name: 'Atualizar' }))
    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1))
  })

  it('identifica os fluxos pendentes de D-07 e D-22 sem oferecer ação', async () => {
    const user = userEvent.setup()
    renderSection(createService())
    await screen.findByRole('region', { name: 'Totais do recorte' })
    await user.click(screen.getByText('Fluxos aguardando decisão'))
    const list = screen.getByRole('list', { name: 'Fluxos aguardando decisão' })
    expect(within(list).getByText('Volta paga pelo negócio')).toBeInTheDocument()
    expect(within(list).getByText('Volta a receber depois')).toBeInTheDocument()
    expect(within(list).getAllByText('Ainda em definição').length).toBeGreaterThan(1)
    expect(within(list).getByText('Volta paga pelo negócio').parentElement).toHaveTextContent('Ainda em definição')
    expect(within(list).queryAllByRole('button')).toHaveLength(0)
  })
})

describe('NEG-03 · seleção de unidades', () => {
  it('abre a criação com as unidades do atalho do Estoque, por ID, e separa as inelegíveis', async () => {
    const service = createService()
    service.getEligibleItemsByIds.mockImplementation(async (_company, ids) => ({
      ok: true,
      data: byIds(ids, {
        'item-reservada': {
          itemId: 'item-reservada',
          sku: 'RES-1',
          title: 'Reservada',
          operationalStatus: 'reserved',
          reason: 'reserved',
          pendingDecisionId: null,
          message: 'Unidade reservada: libere ou converta a reserva antes.',
        },
        'item-sem-custo': {
          itemId: 'item-sem-custo',
          sku: 'SEM-CUSTO',
          title: 'Sem custo',
          operationalStatus: 'available',
          reason: 'unknown_cost_pending_decision',
          pendingDecisionId: 'D-07',
          message: 'Custo-base pendente.',
        },
      }),
    }))
    renderSection(service, {
      initialDeliveredItemIds: ['item-gpu-a', 'item-psu-a', 'item-reservada', 'item-sem-custo'],
    })

    expect(await screen.findByRole('heading', { level: 1, name: 'Nova troca' })).toHaveFocus()
    expect(service.getEligibleItemsByIds).toHaveBeenCalledWith('comp-1', [
      'item-gpu-a',
      'item-psu-a',
      'item-reservada',
      'item-sem-custo',
    ])
    const blocked = await screen.findByRole('list', { name: 'Unidades inelegíveis' })
    expect(within(blocked).getByText('RES-1')).toBeInTheDocument()
    expect(within(blocked).getByText('SEM-CUSTO')).toBeInTheDocument()
    expect(within(blocked).getByText('Ainda em definição')).toBeInTheDocument()
    expect(screen.getByLabelText('Valor combinado a GPU-A (R$)')).toBeInTheDocument()
    expect(screen.getByLabelText('Valor combinado a PSU-A (R$)')).toBeInTheDocument()
    expect(screen.queryByLabelText('Valor combinado a RES-1 (R$)')).toBeNull()
  })

  it('só aceita várias unidades da mesma aquisição conhecida; sem aquisição vinculada sai sozinha', async () => {
    const user = userEvent.setup()
    renderSection(createService(), { initialView: 'create' })

    await user.click(await screen.findByRole('checkbox', { name: /GPU-A/ }))
    // Aquisição diferente: bloqueada com a explicação ligada ao campo.
    const other = screen.getByRole('checkbox', { name: /SSD-X/ })
    expect(other).toBeDisabled()
    expect(other).toHaveAccessibleDescription(/Aquisição diferente/)
    expect(screen.getByRole('checkbox', { name: /PSU-A/ })).toBeEnabled()
    expect(screen.getByRole('checkbox', { name: /CPU-N/ })).toBeDisabled()

    await user.click(screen.getByRole('checkbox', { name: /GPU-A/ }))
    await user.click(screen.getByRole('checkbox', { name: /CPU-N/ }))
    expect(screen.getByRole('checkbox', { name: /GPU-A/ })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: /GPU-A/ })).toHaveAccessibleDescription(
      /não tem aquisição vinculada/,
    )
    // Origem ausente: rastreada pela peça entregue e limitada a uma única recebida.
    expect(screen.getByText(/a origem fica rastreada por esta unidade/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Adicionar unidade recebida' })).toBeDisabled()
  })

  it('aplica as regras de seleção também aos IDs do atalho', async () => {
    renderSection(createService(), { initialDeliveredItemIds: ['item-gpu-a', 'item-ssd-x'] })
    const rejected = await screen.findByRole('list', { name: 'Unidades fora da regra de seleção' })
    expect(within(rejected).getByText(/Aquisição diferente/)).toBeInTheDocument()
    expect(screen.getByLabelText('Valor combinado a GPU-A (R$)')).toBeInTheDocument()
    expect(screen.queryByLabelText('Valor combinado a SSD-X (R$)')).toBeNull()
  })

  it('falha na consulta pontual não derruba a seleção e oferece nova conferência', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getEligibleItemsByIds.mockResolvedValueOnce({
      ok: false,
      code: 'unknown',
      message: 'Falha de leitura.',
    })
    renderSection(service, { initialDeliveredItemIds: ['item-gpu-a'] })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('isso não indica que elas estejam indisponíveis')
    expect(screen.getByRole('button', { name: 'Revisar troca' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Conferir novamente' }))
    expect(await screen.findByLabelText('Valor combinado a GPU-A (R$)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revisar troca' })).toBeEnabled()
  })
})

describe('NEG-03 · editor e validação do preenchimento', () => {
  it('exige data da troca e data efetiva própria da volta, sem copiar uma da outra', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'create' })
    await fillOneToOne(user)
    await user.clear(screen.getByLabelText('Data da troca'))
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Informe a data da troca.')
    expect(screen.getByLabelText('Data da troca')).toHaveFocus()

    await user.type(screen.getByLabelText('Data da troca'), '2026-12-05')
    await user.click(screen.getByRole('radio', { name: 'Volta recebida na data efetiva' }))
    await user.type(screen.getByLabelText('Valor da volta recebida (R$)'), '100,00')
    // A data efetiva da volta fica em branco: nunca é copiada da data da troca.
    expect(screen.getByLabelText('Data efetiva da volta no caixa')).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Informe a data efetiva em que a volta entrou no caixa.')
    expect(screen.getByLabelText('Data efetiva da volta no caixa')).toHaveFocus()
    expect(service.reviewExchange).not.toHaveBeenCalled()
  })

  it('recusa data futura e data anterior à entrada conhecida da unidade', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'create' })
    await fillOneToOne(user)

    await user.clear(screen.getByLabelText('Data da troca'))
    await user.type(screen.getByLabelText('Data da troca'), '2026-12-12')
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
    expect(screen.getByRole('alert')).toHaveTextContent('A data da troca não pode ser futura.')

    await user.clear(screen.getByLabelText('Data da troca'))
    await user.type(screen.getByLabelText('Data da troca'), '2026-11-01')
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
    expect(screen.getByRole('alert')).toHaveTextContent('anterior à entrada de SSD-X')
    expect(service.reviewExchange).not.toHaveBeenCalled()
  })

  it('oferece volta paga e volta a receber como fluxos pendentes, sem ação', async () => {
    renderSection(createService(), { initialView: 'create' })
    await screen.findByRole('checkbox', { name: /GPU-A/ })
    expect(screen.getAllByRole('radio', { name: /volta/i })).toHaveLength(2)
    expect(screen.getByText('Volta paga pelo negócio').parentElement).toHaveTextContent('Ainda em definição')
    expect(screen.getByText('Volta a receber depois').parentElement).toHaveTextContent('Ainda em definição')
  })

  it('valida estado e condição das recebidas e valores combinados obrigatórios', async () => {
    const user = userEvent.setup()
    renderSection(createService(), { initialView: 'create' })
    await user.click(await screen.findByRole('checkbox', { name: /SSD-X/ }))
    await user.type(screen.getByLabelText('Data da troca'), '2026-12-05')
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Informe o valor combinado de SSD-X')

    await user.type(screen.getByLabelText('Valor combinado a SSD-X (R$)'), '400,00')
    await user.type(screen.getByLabelText('SKU da unidade recebida 1'), 'SSD-Y')
    await user.type(screen.getByLabelText('Nome da unidade recebida 1'), 'SSD')
    await user.type(screen.getByLabelText('Categoria da unidade recebida 1'), 'SSD')
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Informe a condição da unidade recebida 1.')
    expect(screen.getByLabelText('Condição da unidade recebida 1')).toHaveFocus()

    // Estado inicial: aguardando triagem é o padrão e pode ser trocado por teclado.
    const triage = screen.getByRole('radio', { name: /Aguardando triagem/ })
    expect(triage).toBeChecked()
    triage.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('radio', { name: /Disponível para venda/ })).toBeChecked()
  })
})

describe('NEG-03 · revisão autoritativa, rateio e divergência', () => {
  it('mostra o rateio proporcional do servidor ao centavo, custos e a divergência explícita', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'create' })
    await reviewCa09(user)

    const input = service.reviewExchange.mock.calls[0]![0]
    expect(input).toMatchObject({
      companyId: 'comp-1',
      exchangeDate: '2026-12-05',
      allocationMode: 'proportional',
      boot: { kind: 'received_now', amountCents: 55000, effectiveDate: '2026-12-07' },
    })
    expect(input.deliveredItems.map((item) => [item.itemId, item.expectedVersion])).toEqual([
      ['item-gpu-a', 4],
      ['item-psu-a', 2],
    ])
    expect(screen.getByRole('heading', { name: 'Revise antes de confirmar' })).toHaveFocus()

    const split = screen.getByRole('region', { name: 'Divisão do custo e da volta' })
    const gpu = within(split).getByText('GPU-B · GPU recebida').closest('li')!
    expect(gpu).toHaveTextContent(money('R$ 1.333,33'))
    expect(gpu).toHaveTextContent(money('R$ 488,89'))
    expect(gpu).toHaveTextContent(money('R$ 844,44'))
    const psu = within(split).getByText('PSU-B · Fonte recebida').closest('li')!
    expect(psu).toHaveTextContent(money('R$ 166,67'))
    expect(psu).toHaveTextContent(money('R$ 61,11'))
    expect(psu).toHaveTextContent(money('R$ 105,56'))
    expect(within(split).getByText('Custo carregado total').nextElementSibling).toHaveTextContent('R$ 950,00')

    const delivered = screen.getByRole('region', { name: 'Unidades entregues' })
    expect(within(delivered).getByText('Custo de origem total').nextElementSibling).toHaveTextContent('R$ 1.500,00')

    const agreed = screen.getByRole('region', { name: 'Valores combinados e divergência' })
    expect(agreed).toHaveTextContent('Divergência de R$ 50,00')
    expect(agreed).toHaveTextContent('superam o valor combinado para as peças entregues')

    const cash = screen.getByRole('region', { name: 'Caixa e resultado nesta troca' })
    expect(cash).toHaveTextContent('Uma única entrada em 07/12/2026')
    expect(within(cash).getByText('Lucro na troca').nextElementSibling).toHaveTextContent('R$ 0,00')
    expect(cash).toHaveTextContent('Ainda em definição')
    expect(cash).toHaveTextContent('Ainda em definição')
    // Confirmar fica travado até a conferência explícita.
    expect(screen.getByRole('button', { name: 'Confirmar troca' })).toBeDisabled()
    expect(screen.getByLabelText(/inclusive a diferença de R\$\s50,00/)).toBeInTheDocument()
  })

  it('aceita ajuste manual exato ao centavo: mostra a diferença e só libera a conferência quando fecha', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'create' })
    await reviewCa09(user)

    await user.click(screen.getByRole('button', { name: 'Ajustar divisão manualmente' }))
    const cost1 = screen.getByLabelText('Custo de origem de GPU-B (R$)')
    const boot1 = screen.getByLabelText('Parcela da volta de GPU-B (R$)')
    expect(cost1).toHaveValue('1.333,33')
    const status = screen.getByRole('status', { name: '' })
    expect(status).toHaveTextContent('fecha exatamente em R$ 1.500,00')

    await user.clear(cost1)
    await user.type(cost1, '1300,00')
    expect(status).toHaveTextContent('faltam R$ 33,33 para fechar R$ 1.500,00')
    expect(screen.getByRole('button', { name: 'Conferir ajuste' })).toBeDisabled()
    await user.clear(boot1)
    await user.type(boot1, '500,00')
    expect(status).toHaveTextContent('Volta: passou R$ 11,11')

    await user.clear(cost1)
    await user.type(cost1, '1400,00')
    expect(status).toHaveTextContent('Custo de origem: passou R$ 66,67')

    await user.clear(cost1)
    await user.type(cost1, '1300,01')
    await user.clear(screen.getByLabelText('Custo de origem de PSU-B (R$)'))
    await user.type(screen.getByLabelText('Custo de origem de PSU-B (R$)'), '199,99')
    await user.clear(boot1)
    await user.type(boot1, '500,01')
    await user.clear(screen.getByLabelText('Parcela da volta de PSU-B (R$)'))
    await user.type(screen.getByLabelText('Parcela da volta de PSU-B (R$)'), '49,99')
    expect(status).toHaveTextContent('Custo de origem: fecha exatamente')
    expect(status).toHaveTextContent('Volta: fecha exatamente')
    // O ajuste ainda não foi conferido: confirmar continua bloqueado.
    expect(screen.getByLabelText(/Conferi a divisão do custo/)).toBeEnabled()
    await user.click(screen.getByLabelText(/Conferi a divisão do custo/))
    expect(screen.getByRole('button', { name: 'Confirmar troca' })).toBeDisabled()
    expect(screen.getByText(/ainda não foi conferido pelo servidor/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Conferir ajuste' }))
    await waitFor(() => expect(service.reviewExchange).toHaveBeenCalledTimes(2))
    const second = service.reviewExchange.mock.calls[1]![0]
    expect(second.allocationMode).toBe('manual')
    expect(second.receivedItems.map((item) => [item.manualAllocatedOriginCostCents, item.manualAllocatedBootReceivedCents])).toEqual([
      [130001, 50001],
      [19999, 4999],
    ])
    const split = await screen.findByRole('region', { name: 'Divisão do custo e da volta' })
    await waitFor(() => expect(split).toHaveTextContent('Ajuste manual na conferência'))
    expect(split).toHaveTextContent('Ajustado manualmente')
    expect(split).toHaveTextContent('Sugestão proporcional: custo R$ 1.333,33')
    // Nova conferência exige novo aceite.
    expect(screen.getByLabelText(/Conferi a divisão do custo/)).not.toBeChecked()
    await confirmReviewed(user)
    const payload = service.confirmExchange.mock.calls[0]![0]
    expect(payload.allocationMode).toBe('manual')
    expect(payload.receivedItems.map((item) => item.allocatedOriginCostCents)).toEqual([130001, 19999])
    expect(payload.receivedItems.map((item) => item.allocatedBootReceivedCents)).toEqual([50001, 4999])
  })

  it('bloqueia a confirmação quando o servidor devolve bloqueios de decisão pendente', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.reviewExchange.mockImplementationOnce(async (input) => ({
      ok: true,
      data: {
        ...reviewSnapshotFor(input),
        canConfirm: false,
        blockingIssues: [
          {
            kind: 'pending_decision',
            reason: 'boot_exceeds_origin_cost_pending_d07',
            pendingDecisionId: 'D-07',
            message: 'Volta recebida superior ao custo de origem aguarda D-07.',
          },
        ],
      },
    }))
    renderSection(service, { initialView: 'create' })
    await fillOneToOne(user)
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))

    const issues = await screen.findByRole('list', { name: 'Bloqueios da revisão' })
    expect(issues).toHaveTextContent('Fluxo ainda não liberado')
    expect(issues).toHaveTextContent('Ainda em definição')
    expect(screen.getByLabelText(/Conferi a divisão do custo/)).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Confirmar troca' })).toBeDisabled()
  })

  it('1:1 sem aquisição vinculada: a origem é rastreada pela peça entregue e nenhuma compra é criada', async () => {
    const user = userEvent.setup()
    renderSection(createService(), { initialView: 'create' })
    await fillOneToOne(user, 'CPU-N')
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
    await screen.findByRole('heading', { name: 'Revise antes de confirmar' })
    expect(
      screen.getByText(/Sem aquisição vinculada: a origem fica rastreada pela unidade entregue CPU-N\. Nenhuma compra é criada/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ajustar divisão manualmente' })).toBeNull()
  })

  it('Editar dados devolve o foco ao formulário e preserva o que foi digitado', async () => {
    const user = userEvent.setup()
    renderSection(createService(), { initialView: 'create' })
    await reviewCa09(user)
    await user.click(screen.getByRole('button', { name: 'Editar dados' }))
    await waitFor(() => expect(screen.getByLabelText('Data da troca')).toHaveFocus())
    expect(screen.getByLabelText('Data da troca')).toHaveValue('2026-12-05')
    expect(screen.getByLabelText('Valor combinado a GPU-A (R$)')).toHaveValue('1500,00')
    expect(screen.getByLabelText('SKU da unidade recebida 2')).toHaveValue('PSU-B')
  })
})

describe('NEG-03 · confirmação, snapshot e resultado incerto', () => {
  it('envia exatamente o revisado, grava só o marcador opaco antes e libera o detalhe ao concluir', async () => {
    const user = userEvent.setup()
    const service = createService()
    let markerAtSend: string | undefined
    service.confirmExchange.mockImplementationOnce(async (input) => {
      markerAtSend = storedKey()
      return { ok: true, data: confirmResult(input) }
    })
    const { onPendingMarkerChanged } = renderSection(service, { initialView: 'create' })
    await reviewCa09(user)
    await confirmReviewed(user)

    expect(await screen.findByText('Troca registrada.')).toBeInTheDocument()
    expect(await screen.findByText(/Troca confirmada: 2 unidades entregues e 2 recebidas em 05\/12\/2026/)).toBeInTheDocument()
    expect(screen.getByText(/Entrou no caixa uma única vez: R\$\s550,00 em 07\/12\/2026/)).toBeInTheDocument()
    const payload = service.confirmExchange.mock.calls[0]![0]
    expect(payload).toMatchObject({
      companyId: 'comp-1',
      exchangeDate: '2026-12-05',
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      boot: { kind: 'received_now', amountCents: 55000, effectiveDate: '2026-12-07' },
    })
    expect(payload.deliveredItems).toEqual([
      { itemId: 'item-gpu-a', expectedVersion: 4, expectedOriginCostBasisCents: 100000, agreedValueCents: 150000 },
      { itemId: 'item-psu-a', expectedVersion: 2, expectedOriginCostBasisCents: 50000, agreedValueCents: 80000 },
    ])
    expect(payload.receivedItems.map((item) => [item.sku, item.allocatedOriginCostCents, item.allocatedBootReceivedCents])).toEqual([
      ['GPU-B', 133333, 48889],
      ['PSU-B', 16667, 6111],
    ])
    // Marcador gravado antes do envio, igual à chave da requisição, e limpo ao resolver.
    expect(markerAtSend).toBe(payload.idempotencyKey)
    expect(storedKey()).toBeUndefined()
    expect(onPendingMarkerChanged).toHaveBeenCalledTimes(2)
    // A tela de preenchimento dá lugar ao detalhe da troca gravada.
    expect(await screen.findByRole('heading', { level: 1, name: /Troca de/ })).toBeInTheDocument()
    expect(service.getExchangeDetail).toHaveBeenCalledWith('comp-1', 'exch-new')
  })

  it('mantém o snapshot conferido: a confirmação não reconsulta nem recalcula valores, versões ou rateio', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'create' })
    await reviewCa09(user)
    const reviewedCalls = service.reviewExchange.mock.calls.length
    const eligibleCalls = service.getEligibleItemsByIds.mock.calls.length

    // Mesmo que o servidor passe a devolver outra versão e outro custo, a tela e o comando seguem o conferido.
    service.queryEligibleItems.mockClear()
    service.reviewExchange.mockImplementation(async (input) => ({
      ok: true,
      data: reviewSnapshotFor(input, { 'item-gpu-a': 9 }),
    }))
    expect(screen.getByRole('region', { name: 'Divisão do custo e da volta' })).toHaveTextContent('R$ 1.333,33')
    await confirmReviewed(user)
    const payload = service.confirmExchange.mock.calls[0]![0]
    expect(service.reviewExchange).toHaveBeenCalledTimes(reviewedCalls)
    expect(service.getEligibleItemsByIds.mock.calls.length).toBe(eligibleCalls)
    expect(payload.deliveredItems[0]).toMatchObject({ itemId: 'item-gpu-a', expectedVersion: 4 })
    expect(payload.receivedItems[0]).toMatchObject({ allocatedOriginCostCents: 133333 })
  })

  it('revisão com unidade que mudou de versão lista a pendência e não deixa confirmar', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.reviewExchange.mockImplementation(async (input) => ({
      ok: true,
      data: reviewSnapshotFor(input, { 'item-gpu-a': 9 }),
    }))
    renderSection(service, { initialView: 'create' })
    await fillCa09(user)
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
    const problems = await screen.findByRole('list', { name: 'Pendências desta revisão' })
    expect(problems).toHaveTextContent('GPU-A: a unidade mudou depois da seleção (versão atual 9)')
    expect(screen.getByLabelText(/Conferi a divisão do custo/)).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Confirmar troca' })).toBeDisabled()
  })

  it('valores combinados que fecham não mostram divergência', async () => {
    const user = userEvent.setup()
    renderSection(createService(), { initialView: 'create' })
    await fillCa09(user)
    await user.clear(screen.getByLabelText('Valor combinado a PSU-A (R$)'))
    await user.type(screen.getByLabelText('Valor combinado a PSU-A (R$)'), '850,00')
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
    const agreed = await screen.findByRole('region', { name: 'Valores combinados e divergência' })
    expect(agreed).toHaveTextContent('Os valores combinados fecham')
    expect(agreed).not.toHaveTextContent('Divergência')
  })

  it('não envia nada sem armazenamento de sessão e reusa a mesma chave ao restabelecer', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'create' })
    await reviewCa09(user)
    await user.click(screen.getByLabelText(/Conferi a divisão do custo/))

    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('bloqueado')
    })
    await user.click(screen.getByRole('button', { name: 'Confirmar troca' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Nada foi enviado ao servidor')
    expect(service.confirmExchange).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: /Confirmação pendente/ })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Revise antes de confirmar' })).toBeInTheDocument()

    blocked.mockRestore()
    service.confirmExchange.mockResolvedValueOnce(NETWORK)
    await user.click(screen.getByRole('button', { name: 'Confirmar troca' }))
    expect(service.confirmExchange).toHaveBeenCalledTimes(1)
    expect(service.confirmExchange.mock.calls[0]![0].idempotencyKey).toBe(storedKey())
  })

  it('resultado incerto: bloqueia repetição, mantém o marcador opaco e reenvia a mesma chave e o mesmo conteúdo', async () => {
    const user = userEvent.setup()
    const service = createService()
    const pending = deferred<ExchangeResult<ConfirmExchangeResult>>()
    service.confirmExchange.mockReturnValueOnce(pending.promise)
    renderSection(service, { initialView: 'create' })
    await reviewCa09(user)
    await user.click(screen.getByLabelText(/Conferi a divisão do custo/))
    await user.dblClick(screen.getByRole('button', { name: 'Confirmar troca' }))

    expect(service.confirmExchange).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: 'Enviando troca' })).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Cancelar tentativa anterior' })).toBeNull()
    const raw = Object.values({ ...window.sessionStorage }).join('')
    expect(raw).toContain('neg03-exchange-')
    expect(raw).not.toMatch(/55000|133333|GPU|PSU|item-psu|Contraparte/)

    await act(async () => pending.resolve(NETWORK))
    expect(screen.getByRole('heading', { name: 'Confirmação pendente' })).toHaveFocus()
    expect(within(pendingPanel()).getByText('GPU-B, PSU-B')).toBeInTheDocument()
    expect(screen.getByText(/A gravação pode ou não ter acontecido/)).toBeInTheDocument()
    const key = storedKey()

    // Reconsulta: sem recibo ainda, a pendência continua e a chave é a original.
    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/Isso não prova que a operação falhou/)).toBeInTheDocument()
    expect(service.checkCommandResult).toHaveBeenLastCalledWith('comp-1', 'confirm_exchange', key)
    expect(storedKey()).toBe(key)

    // Reenvio: mesma chave, mesmo conteúdo.
    await user.click(screen.getByRole('button', { name: 'Reenviar mesma troca' }))
    expect(await screen.findByText(/Troca confirmada/)).toBeInTheDocument()
    expect(service.confirmExchange.mock.calls[1]![0]).toEqual(service.confirmExchange.mock.calls[0]![0])
    expect(service.confirmExchange.mock.calls[1]![0].idempotencyKey).toBe(key)
    expect(storedKey()).toBeUndefined()
  })

  it('mantém o preenchimento e bloqueia nova troca enquanto há pendência', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.confirmExchange.mockResolvedValueOnce(NETWORK)
    renderSection(service, { initialView: 'create' })
    await reviewCa09(user)
    await confirmReviewed(user)
    await screen.findByRole('heading', { name: 'Confirmação pendente' })
    expect(screen.getByText(/Há uma confirmação pendente nesta empresa/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Revisar troca' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Voltar às trocas' }))
    expect(screen.getByRole('button', { name: 'Nova troca' })).toBeDisabled()
  })

  it('reconcilia após F5: só o marcador, sem reenvio; recibo concluído recupera sem duplicar', async () => {
    const user = userEvent.setup()
    const service = createService()
    const key = 'neg03-exchange-f5'
    seedMarker(key)
    service.checkCommandResult.mockResolvedValueOnce({
      ok: true,
      data: {
        status: 'completed',
        commandType: 'confirm_exchange',
        result: { ...confirmResult({ ...baseInput(), idempotencyKey: key }), replayed: true },
      },
    })
    const { onPendingMarkerChanged } = renderSection(service)
    const panel = await screen.findByRole('region', { name: /Confirmação pendente/ })
    expect(panel).toHaveTextContent('Prévia indisponível')
    expect(within(panel).queryByRole('button', { name: 'Reenviar mesma troca' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Nova troca' })).toBeDisabled()

    await user.click(within(panel).getByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/A troca já estava gravada e foi recuperada sem duplicação/)).toBeInTheDocument()
    expect(service.checkCommandResult).toHaveBeenCalledWith('comp-1', 'confirm_exchange', key)
    expect(service.confirmExchange).not.toHaveBeenCalled()
    expect(storedKey()).toBeUndefined()
    expect(onPendingMarkerChanged).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Nova troca' })).toBeEnabled()
  })

  it('abandono seguro: pede confirmação com foco em "Manter pendente" e só então cancela', async () => {
    const user = userEvent.setup()
    const service = createService()
    seedMarker('neg03-exchange-abandono')
    renderSection(service)
    const panel = await screen.findByRole('region', { name: /Confirmação pendente/ })

    await user.click(within(panel).getByRole('button', { name: 'Cancelar tentativa anterior' }))
    expect(screen.getByRole('button', { name: 'Manter pendente' })).toHaveFocus()
    expect(service.abandonCommand).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Manter pendente' }))
    expect(screen.queryByRole('group', { name: 'Confirmar cancelamento da tentativa' })).toBeNull()
    expect(storedKey()).toBe('neg03-exchange-abandono')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Cancelar tentativa anterior' })).toHaveFocus(),
    )

    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa anterior' }))
    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa agora' }))
    expect(await screen.findByText(/não gravou e não poderá mais gravar/)).toBeInTheDocument()
    expect(service.abandonCommand).toHaveBeenCalledWith('comp-1', 'confirm_exchange', 'neg03-exchange-abandono')
    expect(storedKey()).toBeUndefined()
    expect(screen.getByRole('button', { name: 'Nova troca' })).toBeEnabled()
  })

  it('abandono que encontra a troca já gravada recupera o recibo em vez de cancelar', async () => {
    const user = userEvent.setup()
    const service = createService()
    seedMarker('neg03-exchange-gravada')
    service.abandonCommand.mockResolvedValueOnce({
      ok: true,
      data: {
        outcome: 'completed',
        commandType: 'confirm_exchange',
        result: confirmResult({ ...baseInput(), idempotencyKey: 'neg03-exchange-gravada' }),
      },
    })
    renderSection(service)
    await user.click(await screen.findByRole('button', { name: 'Cancelar tentativa anterior' }))
    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa agora' }))
    expect(await screen.findByText(/já estava gravada/)).toBeInTheDocument()
    expect(storedKey()).toBeUndefined()
  })

  it('falha de consulta e de cancelamento mantêm a pendência', async () => {
    const user = userEvent.setup()
    const service = createService()
    seedMarker('neg03-exchange-falha')
    service.checkCommandResult.mockResolvedValueOnce(NETWORK)
    service.abandonCommand.mockResolvedValueOnce(NETWORK)
    renderSection(service)
    await user.click(await screen.findByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/Não foi possível consultar o servidor/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa anterior' }))
    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa agora' }))
    expect(await screen.findByText(/Não foi possível confirmar o cancelamento/)).toBeInTheDocument()
    expect(storedKey()).toBe('neg03-exchange-falha')
  })

  it('resetAllPendingExchangeControllers limpa o estado em memória no fim da sessão', async () => {
    const service = createService()
    service.confirmExchange.mockResolvedValueOnce(NETWORK)
    const user = userEvent.setup()
    renderSection(service, { initialView: 'create' })
    await reviewCa09(user)
    await confirmReviewed(user)
    await screen.findByRole('heading', { name: 'Confirmação pendente' })
    window.sessionStorage.clear()
    act(() => resetAllPendingExchangeControllers())
    await waitFor(() => expect(screen.queryByRole('region', { name: /Confirmação pendente/ })).toBeNull())
  })
})

describe('NEG-03 · falhas definitivas e conflito', () => {
  async function confirmWith(service: FakeExchangesService, user: User, props: Partial<ExchangesSectionProps> = {}) {
    const view = renderSection(service, { initialView: 'create', ...props })
    await reviewCa09(user)
    await confirmReviewed(user)
    return view
  }

  it('conflito de versão: nada gravado, marcador limpo, unidades relidas e nova conferência exigida', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.confirmExchange.mockResolvedValueOnce({
      ok: false,
      code: 'version_conflict',
      message: 'A unidade mudou.',
      currentVersion: 5,
      conflictingItemIds: ['item-gpu-a'],
    })
    await confirmWith(service, user)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('A unidade mudou.')
    expect(alert).toHaveTextContent('Versão atual da unidade: 5.')
    expect(alert).toHaveTextContent('Nada foi gravado: confira os dados atualizados e revise a troca novamente.')
    expect(storedKey()).toBeUndefined()
    // A revisão antiga foi descartada: volta ao preenchimento, que continua preenchido.
    expect(screen.queryByRole('heading', { name: 'Revise antes de confirmar' })).toBeNull()
    expect(screen.getByLabelText('Data da troca')).toHaveValue('2026-12-05')
    // As versões foram relidas e uma nova revisão usa a nova versão.
    await waitFor(() => expect(service.getEligibleItemsByIds.mock.calls.length).toBeGreaterThan(0))
    const refreshed = service.getEligibleItemsByIds.mock.calls.at(-1)![1]
    expect([...refreshed].sort()).toEqual(['item-gpu-a', 'item-psu-a'])
    expect(service.confirmExchange).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
    await screen.findByRole('heading', { name: 'Revise antes de confirmar' })
    expect(screen.getByLabelText(/Conferi a divisão do custo/)).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Confirmar troca' })).toBeDisabled()
  })

  it.each([
    ['sku_conflict', { conflictingSku: 'GPU-B' }, 'SKU em conflito: GPU-B.'],
    ['item_reserved', { conflictingReservationId: 'res-1' }, 'A unidade tem uma reserva ativa'],
    ['item_unavailable', {}, 'Nada foi gravado'],
    ['allocation_mismatch', {}, 'revise a troca novamente'],
    ['idempotency_conflict', {}, ''],
  ] as const)('falha definitiva %s libera a pendência e explica', async (code, extra, expected) => {
    const user = userEvent.setup()
    const service = createService()
    service.confirmExchange.mockResolvedValueOnce({ ok: false, code, message: 'Recusada.', ...extra })
    await confirmWith(service, user)
    if (code === 'idempotency_conflict') {
      // Nada prova que a tentativa não gravou: a pendência permanece até reconsulta ou abandono.
      expect(await screen.findByRole('heading', { name: 'Confirmação pendente' })).toBeInTheDocument()
      expect(storedKey()).toBeDefined()
      return
    }
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(expected)
    expect(storedKey()).toBeUndefined()
    expect(screen.queryByRole('region', { name: /Confirmação pendente/ })).toBeNull()
  })

  it('guarda de escopo pendente identifica a decisão (D-07) sem oferecer ação', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.confirmExchange.mockResolvedValueOnce({
      ok: false,
      code: 'pending_decision_scope',
      message: 'Fluxo fora do recorte.',
      pendingDecisionId: 'D-07',
      scopeGuardReason: 'multi_origin_pending_d07',
    })
    await confirmWith(service, user)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Esta opção ainda está em definição.')
    expect(alert).toHaveTextContent('lotes de aquisição distintos')
    expect(storedKey()).toBeUndefined()
  })

  it('sessão expirada ao confirmar notifica o shell e limpa os marcadores', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.confirmExchange.mockResolvedValueOnce({ ok: false, code: 'session_expired', message: 'Sessão expirada.' })
    const { onSessionExpired } = await confirmWith(service, user)
    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1))
    expect(storedKey()).toBeUndefined()
  })

  it('falha de revisão no servidor não grava nada e mantém o formulário', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.reviewExchange.mockResolvedValueOnce({ ok: false, code: 'network', message: 'Sem rede.' })
    renderSection(service, { initialView: 'create' })
    await fillCa09(user)
    await user.click(screen.getByRole('button', { name: 'Revisar troca' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Sem rede. Nada foi gravado.')
    expect(screen.getByLabelText('Data da troca')).toHaveValue('2026-12-05')
    expect(service.confirmExchange).not.toHaveBeenCalled()
  })
})

describe('NEG-03 · detalhe, cadeia e caixa em datas reais', () => {
  it('mostra origem, unidades, volta no caixa, parcelas em datas reais, kit misto separado e competência', async () => {
    const user = userEvent.setup()
    const onOpenAcquisition = vi.fn()
    const onOpenSale = vi.fn()
    const onOpenInventoryItem = vi.fn()
    renderSection(createService(), {
      initialExchangeId: 'exch-1',
      onOpenAcquisition,
      onOpenSale,
      onOpenInventoryItem,
    })
    expect(await screen.findByRole('heading', { level: 1, name: 'Troca de 05/12/2026' })).toHaveFocus()

    const origin = screen.getByRole('region', { name: 'Origem preservada' })
    expect(origin).toHaveTextContent('Aquisição: Compra acq-1')
    expect(origin).toHaveTextContent('participação 100,00%')
    await user.click(within(origin).getByRole('button', { name: 'Abrir aquisição de origem' }))
    expect(onOpenAcquisition).toHaveBeenCalledWith('acq-1')

    const boot = screen.getByRole('region', { name: 'Volta e caixa da troca' })
    expect(boot).toHaveTextContent('07/12/2026')
    expect(boot).toHaveTextContent('Lançamento cash-boot-1')

    const chain = screen.getByRole('region', { name: 'Cadeia e caixa em datas reais' })
    const events = within(chain).getByRole('table', { name: 'Movimentos de caixa da cadeia' })
    const rows = within(events).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(3)
    // Cada parcela aparece uma vez, na sua própria data efetiva, sem imputar a data da entrega.
    expect(rows[0]).toHaveTextContent('07/12/2026 · Volta recebida em troca')
    expect(rows[1]).toHaveTextContent('09/01/2027 · Recebimento de venda')
    expect(rows[2]).toHaveTextContent('09/02/2027 · Recebimento de venda')
    expect(within(chain).getByText('Caixa da cadeia').parentElement).toHaveTextContent('R$ 2.250,00')
    // Kit de origem mista separado do caixa exclusivo da cadeia.
    const kit = within(chain).getByRole('table', { name: 'Movimentos de kit de origem mista' })
    expect(kit).toHaveTextContent('15/02/2027')
    expect(within(events).queryByText(/15\/02\/2027/)).toBeNull()
    expect(chain).toHaveTextContent('Kit de origem mista')
    expect(chain).toHaveTextContent('não é rateado por peça')
    // Competência do lucro pelo mês da revenda.
    const months = within(chain).getByRole('table', { name: 'Lucro por mês de referência' })
    expect(months).toHaveTextContent('01/2027')
    expect(months).toHaveTextContent('R$ 855,56')

    // Venda em kit com duas linhas: o valor recebido da venda aparece uma única vez.
    const resales = screen.getByRole('region', { name: 'Revendas das unidades recebidas' })
    expect(within(resales).getAllByText('Recebido na venda inteira')).toHaveLength(1)
    expect(resales).toHaveTextContent('Um valor só: não some entre as linhas')
    expect(resales).toHaveTextContent('inclui peças de outras origens')
    await user.click(within(resales).getByRole('button', { name: /Abrir venda de 09\/01\/2027: GPU-B, PSU-B/ }))
    expect(onOpenSale).toHaveBeenCalledWith('sale-1')

    const received = screen.getByRole('region', { name: 'Unidades recebidas' })
    expect(received).toHaveTextContent('Mês de referência do lucro')
    expect(received).toHaveTextContent('Revendida')
    await user.click(within(received).getByRole('button', { name: 'Abrir unidade GPU-B' }))
    expect(onOpenInventoryItem).toHaveBeenCalledWith('item-gpu-b')

    const pending = screen.getByRole('region', { name: 'Pendências de decisão' })
    expect(pending).toHaveTextContent('Correção depois de confirmar')
    expect(pending).toHaveTextContent('Ainda em definição')
    expect(pending).toHaveTextContent('Ainda em definição')
    expect(within(pending).queryAllByRole('button')).toHaveLength(0)
  })

  it('1:1 sem aquisição mostra a unidade entregue como origem e troca sem volta não finge caixa', async () => {
    const user = userEvent.setup()
    const onOpenInventoryItem = vi.fn()
    const service = createService()
    const base = exchangeDetail()
    service.getExchangeDetail.mockResolvedValue({
      ok: true,
      data: exchangeDetail({
        exchange: exchangeSummary({
          originTraceabilityKind: 'delivered_item_only',
          originAcquisitionId: null,
          originAcquisitionTitle: null,
          bootKind: 'none',
          bootReceivedCents: cents(0),
          bootEffectiveDate: null,
        }),
        bootSettlement: { ...base.bootSettlement, kind: 'none', amountCents: cents(0), effectiveDate: null, cashEntryId: null, paymentMethod: null },
        originAllocations: [
          {
            ...base.originAllocations[0]!,
            traceabilityKind: 'delivered_item_only',
            originAcquisitionId: null,
            originAcquisitionTitle: null,
            originAcquisitionCompetenceDate: null,
            originDeliveredItemId: 'item-cpu-n',
            originDeliveredItemSku: 'CPU-N',
          },
        ],
        downstreamResales: [],
        lineage: { ...base.lineage, cashEvents: [], summary: { ...base.lineage.summary, hasSharedKitSaleCashEvents: false, realizedProfitByMonth: [] } },
      }),
    })
    renderSection(service, { initialExchangeId: 'exch-1', onOpenInventoryItem })
    const origin = await screen.findByRole('region', { name: 'Origem preservada' })
    expect(origin).toHaveTextContent('Unidade entregue CPU-N, sem aquisição vinculada')
    await user.click(within(origin).getByRole('button', { name: 'Abrir unidade de origem' }))
    expect(onOpenInventoryItem).toHaveBeenCalledWith('item-cpu-n')
    expect(screen.getByText('Troca sem volta: nada entrou nem saiu do caixa.')).toBeInTheDocument()
    expect(screen.getByText('Nenhum movimento de caixa registrado nesta cadeia.')).toBeInTheDocument()
    expect(screen.getByText('Nenhuma unidade recebida foi revendida ainda.')).toBeInTheDocument()
    expect(screen.queryByText('Kit de origem mista')).toBeNull()
  })

  it('revenda a prazo sem peças em estoque explicita encerramento físico e exibe saldo a receber sem presumir caixa nem congelar D-22', async () => {
    const base = exchangeDetail()
    const service = createService()
    service.getExchangeDetail.mockResolvedValue({
      ok: true,
      data: {
        ...base,
        exchange: {
          ...base.exchange,
          resaleStatus: 'fully_resold',
          resoldUnitCount: 1,
          inStockUnitCount: 0,
        },
        downstreamResales: [
          {
            ...base.downstreamResales[0]!,
            saleCashReceiptCount: 0,
            saleCashCollectedCents: cents(0),
            saleReceivableRemainingCents: cents(95000),
          },
        ],
        lineage: {
          ...base.lineage,
          cashEvents: [base.lineage.cashEvents[0]!],
          summary: {
            ...base.lineage.summary,
            isChainClosed: true,
            totalSaleCashCollectedCents: 0n,
            totalCashCollectedCents: base.lineage.summary.totalBootCashReceivedCents,
            currentInStockCarriedCostTotalCents: 0n,
            hasSharedKitSaleCashEvents: false,
          },
        },
      },
    })
    renderSection(service, { initialExchangeId: 'exch-1' })
    const chain = await screen.findByRole('region', { name: 'Cadeia e caixa em datas reais' })
    expect(chain).toHaveTextContent('Sem peças em estoque · R$ 950,00 a receber nas revendas')
    expect(chain).toHaveTextContent('A receber nas revendas')
    expect(chain).toHaveTextContent('Revenda a prazo: só entra no caixa na data efetiva do recebimento')
    expect(screen.getByText(/ainda não foi aprovado/i)).toBeInTheDocument()
  })

  it('mostra reembolso como saída e recuperação como entrada em datas reais, com totais líquidos e kit misto separado', async () => {
    const base = exchangeDetail()
    const service = createService()
    service.getExchangeDetail.mockResolvedValue({
      ok: true,
      data: {
        ...base,
        lineage: {
          ...base.lineage,
          postSaleCashEvents: [
            {
              cashEntryId: 'cash-refund-1',
              kind: 'sale_refund',
              entryDirection: 'outflow',
              sourceId: 'sale-1',
              relatedItemIds: ['item-gpu-b'],
              attributionScope: 'exchange_lineage_only',
              effectiveDate: '2027-02-20',
              amountCents: cents(40000),
              paymentMethod: 'pix',
              reconciliationStatus: 'unreconciled',
            },
            {
              cashEntryId: 'cash-recovery-1',
              kind: 'sale_charge_recovery',
              entryDirection: 'inflow',
              sourceId: 'sale-1',
              relatedItemIds: ['item-gpu-b'],
              attributionScope: 'exchange_lineage_only',
              effectiveDate: '2027-02-25',
              amountCents: cents(2500),
              paymentMethod: 'pix',
              reconciliationStatus: 'unreconciled',
            },
            {
              cashEntryId: 'cash-kit-refund-1',
              kind: 'sale_refund',
              entryDirection: 'outflow',
              sourceId: 'sale-kit',
              relatedItemIds: ['item-psu-b'],
              attributionScope: 'shared_kit_sale',
              effectiveDate: '2027-02-26',
              amountCents: cents(5000),
              paymentMethod: 'pix',
              reconciliationStatus: 'unreconciled',
            },
          ],
          summary: {
            ...base.lineage.summary,
            totalSaleCashCollectedCents: 132500n,
            totalSaleCashRefundedCents: 40000n,
            totalSaleChargeRecoveredCents: 2500n,
            sharedKitSaleCashCollectedCents: 17500n,
            totalCashCollectedCents: 187500n,
          },
        },
      },
    })
    renderSection(service, { initialExchangeId: 'exch-1' })
    const chain = await screen.findByRole('region', { name: 'Cadeia e caixa em datas reais' })
    expect(chain).toHaveTextContent('Os totais abaixo são líquidos desses movimentos')
    expect(chain).toHaveTextContent('Caixa líquido da cadeia')
    expect(chain).toHaveTextContent('R$ 1.875,00')
    expect(chain).toHaveTextContent('reembolsos de R$ 400,00')
    expect(chain).toHaveTextContent('recuperações de R$ 25,00')

    const postSale = within(chain).getByRole('table', { name: 'Reembolsos e recuperações da cadeia' })
    const [refund, recovery] = within(postSale).getAllByRole('row').slice(1)
    expect(refund).toHaveTextContent('20/02/2027 · Reembolso de venda · Saída')
    expect(refund).toHaveTextContent('−R$ 400,00')
    expect(refund).toHaveTextContent('GPU-B')
    expect(recovery).toHaveTextContent('25/02/2027 · Recuperação de taxa ou frete · Entrada')
    expect(recovery).toHaveTextContent('+R$ 25,00')

    // O recorte misto continua separado: o reembolso do kit não entra na lista da cadeia exclusiva.
    expect(within(postSale).queryByText('cash-kit-refund-1')).toBeNull()
    const sharedPostSale = within(chain).getByRole('table', { name: 'Reembolsos e recuperações de kit de origem mista' })
    expect(sharedPostSale).toHaveTextContent('26/02/2027 · Reembolso de venda · Saída')
    expect(sharedPostSale).toHaveTextContent('−R$ 50,00')
    expect(chain).toHaveTextContent('líquido de reembolsos e recuperações')
    expect(chain).toHaveTextContent('R$ 175,00')
    // Os recebimentos originais continuam listados como entradas da cadeia.
    expect(within(chain).getByRole('table', { name: 'Movimentos de caixa da cadeia' })).toHaveTextContent('Recebimento de venda')
  })

  it('erro de leitura do detalhe oferece nova tentativa e o botão de voltar continua disponível', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getExchangeDetail.mockResolvedValueOnce({ ok: false, code: 'not_found', message: 'Troca não encontrada.' })
    const onDetailBackOverride = vi.fn()
    renderSection(service, { initialExchangeId: 'exch-x', detailBackLabel: 'Voltar ao Estoque', onDetailBackOverride })
    expect(await screen.findByRole('alert')).toHaveTextContent('Troca não encontrada.')
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByRole('heading', { level: 1, name: /Troca de/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Voltar ao Estoque' }))
    expect(onDetailBackOverride).toHaveBeenCalledTimes(1)
  })
})

describe('NEG-03 · montagem da seção', () => {
  it('sem serviço informa que o recurso não está disponível', () => {
    render(
      <ExchangesSection userId="user-1" companyId="comp-1" service={null} onSessionExpired={() => undefined} />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('O serviço de trocas não está disponível')
  })
})

/** Entrada mínima para compor recibos de recuperação. */
function baseInput() {
  return {
    companyId: 'comp-1',
    idempotencyKey: 'k',
    exchangeDate: '2026-12-05',
    allocationMode: 'proportional' as const,
    allocationConfirmedByUser: true as const,
    deliveredItems: [
      { itemId: 'item-gpu-a', expectedVersion: 4, agreedValueCents: cents(150000) },
    ],
    receivedItems: [],
    boot: { kind: 'received_now' as const, amountCents: cents(55000), effectiveDate: '2026-12-07' },
  }
}
