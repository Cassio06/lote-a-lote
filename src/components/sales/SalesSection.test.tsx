Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
  close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
})

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SALE_LIST_QUERY, type SaleListQuery } from '../../domain/sales'
import {
  loadPendingSaleCommandMarker,
  savePendingSaleCommandMarker,
} from '../../sales/pendingSaleCommandStorage'
import type {
  ConfirmSaleResult,
  SaleCommandType,
  SaleResult,
  SalesSectionProps,
} from '../../sales/types'
import { resetAllPendingSaleControllers } from './pendingSaleController'
import {
  NETWORK,
  byIds,
  carriedPayment,
  cents,
  confirmResult,
  convertedDetail,
  deferred,
  eligibleReservation,
  feeCharge,
  inventoryRow,
  saleDetail,
  saleLine,
  saleSummary,
  salesPage,
} from './saleTestFixtures'
import { createService, type FakeSalesService } from './saleTestService'
import { SalesSection } from './SalesSection'

const money = (value: string) => new RegExp(value.replace('R$ ', 'R\\$\\s').replace(/\./g, '\\.'))

function renderSection(service: FakeSalesService, props: Partial<SalesSectionProps> = {}) {
  const onSessionExpired = vi.fn()
  const onPendingMarkerChanged = vi.fn()
  const view = render(
    <SalesSection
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
function seedMarker(commandType: SaleCommandType = 'confirm_sale', key = 'neg02-sale-antiga') {
  savePendingSaleCommandMarker('user-1', 'comp-1', {
    commandType,
    idempotencyKey: key,
    saleId: commandType === 'confirm_sale' ? null : 'sale-1',
    reservationId: null,
    startedAt: '2026-12-11T11:00:00Z',
  })
}

const storedKey = () => loadPendingSaleCommandMarker('user-1', 'comp-1')?.idempotencyKey
const pendingPanel = () => screen.getByRole('region', { name: /Confirmação pendente/ })

type User = ReturnType<typeof userEvent.setup>

async function openCompleteSale(user: User) {
  await user.clear(screen.getByLabelText('Preço final (R$)'))
  await user.click(screen.getByRole('button', { name: 'Mais opções' }))
  await user.click(screen.getByRole('checkbox', { name: /Já recebi um valor/ }))
}

/** Venda de R$ 900 com taxa de R$ 30 sobre a unidade com custo-base de R$ 600 e reparo de R$ 50. */
async function reviewDirectSale(user: User) {
  await screen.findByRole('checkbox', { name: /SKU-0001/ })
  await openCompleteSale(user)
  await user.type(screen.getByLabelText('Valor de venda de SKU-0001 (R$)'), '900,00')
  await user.type(screen.getByLabelText('Taxa de venda (R$)'), '30,00')
  await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
}

/** Preenche somente preço e taxa, sem revisar. */
async function reviewDirectSaleFields(user: User) {
  await screen.findByRole('checkbox', { name: /SKU-0001/ })
  await openCompleteSale(user)
  await user.type(screen.getByLabelText('Valor de venda de SKU-0001 (R$)'), '900,00')
  await user.type(screen.getByLabelText('Taxa de venda (R$)'), '30,00')
}

async function openReceiptReview(user: User, amount: string, fee = '') {
  await user.click(await screen.findByRole('button', { name: 'Registrar recebimento' }))
  await user.type(screen.getByLabelText('Valor pago pelo cliente (R$)'), amount)
  if (fee) {
    await user.type(screen.getByLabelText('Taxa descontada do pagamento (R$)'), fee)
  }
  await user.click(screen.getByRole('button', { name: 'Revisar recebimento' }))
}

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('NEG-02 · lista de vendas', () => {
  it('separa competência, previsão e caixa nos totais do servidor e abre o detalhe por teclado', async () => {
    const user = userEvent.setup()
    renderSection(createService())

    expect(screen.getByRole('status')).toHaveTextContent('Carregando vendas')
    const totals = await screen.findByRole('region', { name: 'Totais do recorte' })
    expect(totals).toHaveTextContent('Somam 1 venda')
    await user.click(within(totals).getByRole('button', { name: 'Sobre os totais de vendas' }))
    const hint = within(totals).getByRole('tooltip')
    expect(hint).toHaveTextContent('O mês da entrega reúne o valor cobrado, a receita e o lucro')
    expect(hint).toHaveTextContent('falta receber dos clientes e pagar em taxas e fretes')
    expect(within(totals).getByText(money('R$ 220,00'))).toBeInTheDocument()
    // Cobrado e a receber: dois totais distintos com o mesmo valor.
    expect(within(totals).getAllByText(money('R$ 900,00'), { selector: 'dd' })).toHaveLength(2)

    const open = screen.getByRole('button', { name: 'Abrir venda: Cliente Sintético · SKU-0001' })
    act(() => open.focus())
    await user.keyboard('{Enter}')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Venda para Cliente Sintético' }),
    ).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Voltar às vendas' }))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Abrir venda: Cliente Sintético · SKU-0001' }),
      ).toHaveFocus(),
    )
  })

  it('mantém o total exato acima de Number.MAX_SAFE_INTEGER e o lucro ausente como indisponível', async () => {
    const service = createService()
    service.listSales.mockResolvedValue({
      ok: true,
      data: salesPage({
        totals: {
          ...salesPage().totals,
          chargedTotalCents: 9007199254740993n,
          incompleteCostSaleCount: 2,
        },
        items: [
          saleSummary({
            costCompleteness: 'partial',
            unknownCostItemCount: 1,
            itemCount: 2,
            totalCostCents: null,
            profitCents: null,
          }),
        ],
      }),
    })
    renderSection(service)

    expect(await screen.findByText(money('R$ 90.071.992.547.409,93'))).toBeInTheDocument()
    expect(screen.getByText(/2 vendas sem lucro disponível/)).toBeInTheDocument()
    expect(screen.getByText('Indisponível')).toBeInTheDocument()
    expect(screen.getByText('1 de 2 unidades sem custo conhecido')).toBeInTheDocument()
  })

  it('mantém os filtros recolhidos, aplica no servidor e preserva a paginação', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.listSales.mockImplementation(async (_company, query) => {
      const page = query?.page ?? 0
      return {
        ok: true,
        data: salesPage({
          filteredTotalCount: 26,
          offset: page * 25,
          hasMore: page === 0,
          items: [saleSummary({ id: `sale-${page}`, customerName: `Cliente página ${page + 1}` })],
        }),
      }
    })
    renderSection(service)

    const toggle = await screen.findByRole('button', { name: 'Filtros' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByLabelText('A receber')).not.toBeVisible()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await user.selectOptions(screen.getByLabelText('A receber'), 'open_or_partial')
    await user.selectOptions(screen.getByLabelText('Custo'), 'incomplete')
    await user.type(screen.getByLabelText('Entrega a partir de'), '2026-12-01')
    await user.type(screen.getByLabelText('Buscar venda'), 'SKU')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
    expect(screen.getByRole('button', { name: /Filtros \(4\)/ })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Próxima' }))

    expect(await screen.findByText('Cliente página 2')).toBeInTheDocument()
    expect(screen.getByText('Página 2 de 2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled()
    expect(service.listSales).toHaveBeenLastCalledWith('comp-1', {
      receivableStatus: 'open_or_partial',
      originKind: 'all',
      chargeStatus: 'all',
      costCompleteness: 'incomplete',
      dateFrom: '2026-12-01',
      dateTo: '',
      search: 'SKU',
      page: 1,
      limit: 25,
    })
  })

  it('distingue erro recuperável, vazio inicial e recorte vazio', async () => {
    const user = userEvent.setup()
    const service = createService()
    const empty = salesPage({
      totals: { ...salesPage().totals, totalCount: 0 },
      filteredTotalCount: 0,
      items: [],
    })
    service.listSales.mockResolvedValueOnce(NETWORK)
    service.listSales.mockResolvedValueOnce({ ok: true, data: empty })
    service.listSales.mockResolvedValueOnce({ ok: true, data: empty })
    service.listSales.mockResolvedValue({ ok: true, data: salesPage() })
    renderSection(service)

    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar')
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByText(/Nenhuma venda registrada/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Filtros' }))
    await user.selectOptions(screen.getByLabelText('Origem'), 'reservation_conversion')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
    expect(await screen.findByText(/Nenhuma venda corresponde à busca e aos filtros/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(await screen.findByRole('cell', { name: /^Cliente Sintético/ })).toBeInTheDocument()
  })

  it('encerra a seção e limpa os marcadores quando a sessão expira na leitura', async () => {
    seedMarker()
    const service = createService()
    service.listSales.mockResolvedValue({
      ok: false,
      code: 'session_expired',
      message: 'Sessão expirada.',
    })
    const { onSessionExpired } = renderSection(service)

    await waitFor(() => expect(onSessionExpired).toHaveBeenCalled())
    expect(storedKey()).toBeUndefined()
  })

  it('ignora a resposta atrasada de outra empresa', async () => {
    const service = createService()
    const slow = deferred<SaleResult<ReturnType<typeof salesPage>>>()
    service.listSales.mockImplementation((company) =>
      company === 'comp-1'
        ? slow.promise
        : Promise.resolve({
            ok: true,
            data: salesPage({ items: [saleSummary({ customerName: 'Cliente da empresa 2' })] }),
          }),
    )
    const { rerender } = renderSection(service)
    rerender(
      <SalesSection userId="user-1" companyId="comp-2" service={service} onSessionExpired={vi.fn()} />,
    )
    expect(await screen.findByText('Cliente da empresa 2')).toBeInTheDocument()

    await act(async () =>
      slow.resolve({
        ok: true,
        data: salesPage({ items: [saleSummary({ customerName: 'Cliente da empresa 1' })] }),
      }),
    )
    expect(screen.queryByText('Cliente da empresa 1')).toBeNull()
  })

  it('avisa quando o serviço não está disponível', () => {
    render(<SalesSection userId="user-1" companyId="comp-1" service={null} onSessionExpired={vi.fn()} />)
    expect(screen.getByRole('alert')).toHaveTextContent('não está disponível')
  })
})

describe('AUD-C · lista e resumo da venda', () => {
  it('põe Nova venda como primeira ação da lista, antes de Atualizar, Garantias e Converter reserva', async () => {
    renderSection(createService())
    const names = (await screen.findAllByRole('button'))
      .map((button) => button.textContent?.trim())
      .filter((name) => ['Nova venda', 'Atualizar', 'Converter reserva'].includes(name ?? ''))
    expect(names).toEqual(['Nova venda', 'Atualizar', 'Converter reserva'])
  })

  it('mantém saldo a receber e recebimento à vista, sem alerta permanente, com todos os blocos recolhidos', async () => {
    const service = createService()
    service.getSaleDetail.mockResolvedValue({ ok: true, data: convertedDetail() })
    renderSection(service, { initialSaleId: 'sale-1' })

    const summary = await screen.findByRole('region', { name: 'Resumo da venda' })
    expect(within(summary).getByText('A receber', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/R\$\s1\.000,00/)
    expect(within(summary).getByRole('button', { name: 'Registrar recebimento' })).toBeEnabled()
    // Não existe ação para marcar um pagamento como conferido: um alerta aqui nunca sairia da tela.
    expect(summary).not.toHaveTextContent('a conferir')
    expect(summary).not.toHaveTextContent(/[0-9a-f]{8}-[0-9a-f]{4}-/)
    for (const name of ['Recebimentos, taxas e frete', 'Histórico e detalhes da venda']) {
      expect(screen.getByText(name, { selector: 'summary' }).closest('details')).not.toHaveAttribute('open')
    }
  })
})

describe('NEG-02 · venda direta', () => {
  it('devolve o foco ao título da lista ao desistir', async () => {
    const user = userEvent.setup()
    renderSection(createService())

    await user.click(await screen.findByRole('button', { name: 'Nova venda' }))
    expect(screen.getByRole('heading', { name: 'Nova venda' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Voltar às vendas' }))
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Vendas e recebíveis' })).toHaveFocus(),
    )
  })

  it('pede o preço quando o anúncio não tem valor e mantém o cliente ao remover a peça', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getEligibleItemsByIds.mockResolvedValueOnce({
      ok: true,
      data: byIds(['item-1'], [inventoryRow('item-1', 'SKU-0001', 4, { listed: null })]),
    })
    renderSection(service, { initialItemIds: ['item-1'] })
    await screen.findByText('1 unidade selecionada')
    const price = screen.getByLabelText('Preço final (R$)')
    expect(price).toHaveValue('')
    await user.type(screen.getByLabelText('Cliente (opcional)'), 'Cliente teste')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Informe um preço final maior que zero')
    expect(price).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Remover SKU-0001 da venda' }))
    expect(screen.getByRole('checkbox', { name: /SKU-0001/ })).not.toBeChecked()
    expect(screen.getByLabelText('Cliente (opcional)')).toHaveValue('Cliente teste')
    expect(service.confirmSale).not.toHaveBeenCalled()
  })

  it.each([false, true])('envia os mesmos dados com Mais opções aberto (%s)', async (expanded) => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialItemIds: ['item-1', 'item-2'] })
    await screen.findByText('2 unidades selecionadas')
    expect(screen.getByRole('checkbox', { name: /SKU-0001/ })).toBeChecked()
    const price = screen.getByLabelText('Preço final (R$)')
    expect(screen.getByLabelText('Nota fiscal emitida?')).toHaveValue('no')
    expect(price).toHaveValue('1.900,00')
    expect(screen.queryByLabelText('Canal de venda')).toBeNull()
    await user.clear(price)
    await user.type(price, '1.000,01')
    await user.selectOptions(screen.getByLabelText('Forma de pagamento'), 'cash')
    await user.type(screen.getByLabelText('Cliente (opcional)'), 'Cliente teste')
    if (expanded) {
      await user.click(screen.getByRole('button', { name: 'Mais opções' }))
      expect(screen.getByLabelText('Nota fiscal emitida?')).toHaveValue('no')
      expect(screen.getByLabelText('Valor pago pelo cliente (R$)')).toHaveValue('1.000,01')
      expect(screen.getByLabelText('Meio de pagamento (opcional)')).toHaveValue('cash')
      expect(screen.getByLabelText('Cliente')).toHaveValue('Cliente teste')
      expect(screen.getByLabelText('Data em que entrou')).toHaveValue('2026-12-11')
    }
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    expect(service.confirmSale).not.toHaveBeenCalled()
    if (!expanded) {
      expect(screen.getByText('Recebimento à vista').parentElement).toHaveTextContent('11/12/2026')
      expect(screen.getByText('Preço final').parentElement).toHaveTextContent(money('R$ 1.000,01'))
      expect(screen.getByText('Nota fiscal emitida').parentElement).toHaveTextContent('Nota fiscal emitida · Não')
      await user.click(screen.getByRole('button', { name: /Editar/ }))
      await user.selectOptions(screen.getByLabelText('Nota fiscal emitida?'), 'yes')
      await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
      expect(screen.getByText('Nota fiscal emitida').parentElement).toHaveTextContent('Nota fiscal emitida · Sim')
      await user.click(screen.getByRole('button', { name: /Editar/ }))
      await user.selectOptions(screen.getByLabelText('Nota fiscal emitida?'), 'no')
      await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
      await user.click(screen.getByRole('button', { name: /Editar/ }))
      expect(screen.getByLabelText('Preço final (R$)')).toHaveFocus()
      await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    }
    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))
    expect(service.confirmSale).toHaveBeenCalledWith({
      companyId: 'comp-1',
      idempotencyKey: expect.any(String),
      originKind: 'direct',
      deliveryDate: '2026-12-11',
      items: [
        { itemId: 'item-1', expectedVersion: 4, grossAmountCents: 50001 },
        { itemId: 'item-2', expectedVersion: 7, grossAmountCents: 50000 },
      ],
      discountAmountCents: 0,
      feeAmountCents: 0,
      feeCounterpartyName: null,
      feeDueDate: null,
      sellerFreightAmountCents: 0,
      sellerFreightCounterpartyName: null,
      sellerFreightDueDate: null,
      customerName: 'Cliente teste',
      customerContact: null,
      salesChannel: null,
      salesChannelNote: null,
      notes: null,
      installments: [],
      initialReceipt: {
        grossAmountCents: 100001,
        effectiveDate: '2026-12-11',
        paymentMethod: 'cash',
        withheldFeeCents: 0,
        withheldFreightCents: 0,
        installmentSequence: null,
      },
      initialChargeSettlements: [],
    })
  })

  it('revisa R$ 900 com taxa de R$ 30, custo R$ 650 e envia a versão exibida', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialItemIds: ['item-1'] })
    await reviewDirectSale(user)

    expect(screen.getByRole('heading', { name: 'Revise antes de confirmar' })).toHaveFocus()
    const result = screen.getByRole('region', { name: 'Mês da venda' })
    expect(result).toHaveTextContent('Resultado no mês da entrega 12/2026')
    expect(within(result).getByText('Receita líquida').nextElementSibling).toHaveTextContent(
      money('R$ 870,00'),
    )
    // Custo-base de R$ 600 e reparo de R$ 50: lucro de R$ 220.
    expect(within(result).getByText('Lucro previsto').nextElementSibling).toHaveTextContent(
      money('R$ 220,00'),
    )
    expect(screen.getByRole('region', { name: 'Caixa nesta confirmação' })).toHaveTextContent(
      'Nada entra nem sai do caixa agora',
    )
    expect(service.confirmSale).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))

    expect(await screen.findByText(/Venda confirmada: 1 unidade/)).toHaveTextContent(
      money('Saldo a receber: R$ 900,01'),
    )
    expect(service.confirmSale.mock.calls[0]![0]).toMatchObject({
      originKind: 'direct',
      companyId: 'comp-1',
      deliveryDate: '2026-12-11',
      items: [{ itemId: 'item-1', expectedVersion: 4, grossAmountCents: 90000 }],
      feeAmountCents: 3000,
      discountAmountCents: 0,
      initialReceipt: null,
      installments: [],
    })
    expect(storedKey()).toBeUndefined()
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Venda para Cliente Sintético' }),
    ).toBeInTheDocument()
  })

  it('mostra o resumo e a ação principal em uma barra própria durante o preenchimento', async () => {
    const user = userEvent.setup()
    renderSection(createService(), { initialItemIds: ['item-1'] })
    await screen.findByRole('checkbox', { name: /SKU-0001/ })
    await openCompleteSale(user)

    const bar = screen.getByRole('group', { name: 'Resumo e ação principal' })
    expect(within(bar).getByText('Valor cobrado').nextElementSibling).toHaveTextContent('—')
    await user.type(screen.getByLabelText('Valor de venda de SKU-0001 (R$)'), '900,00')
    await user.type(screen.getByLabelText('Desconto (R$)'), '100,00')
    expect(within(bar).getByText('Valor cobrado').nextElementSibling).toHaveTextContent(
      money('R$ 800,00'),
    )
    expect(within(bar).getByText('A receber').nextElementSibling).toHaveTextContent(money('R$ 800,00'))
    expect(within(bar).getByRole('button', { name: 'Revisar venda' })).toBeEnabled()
  })

  it('fecha o kit em centavos, com origem por unidade, e sinaliza custo parcial', async () => {
    const user = userEvent.setup()
    const service = createService()
    const rows = [
      inventoryRow('item-1', 'SKU-0001', 4, { direct: 5000, listed: 50000 }),
      inventoryRow('item-2', 'SKU-0002', 7, { cost: null, listed: 100000 }),
    ]
    service.getEligibleItemsByIds.mockImplementation(async (_company, ids) => ({
      ok: true,
      data: byIds(ids, rows),
    }))
    renderSection(service, { initialItemIds: ['item-1', 'item-2'] })

    await screen.findByText('2 unidades selecionadas')
    await openCompleteSale(user)
    await user.type(screen.getByLabelText('Total do kit (R$, opcional)'), '1.500,00')
    await user.click(screen.getByRole('button', { name: 'Distribuir entre as unidades' }))
    expect(screen.getByLabelText('Valor de venda de SKU-0001 (R$)')).toHaveValue('500,00')
    expect(screen.getByLabelText('Valor de venda de SKU-0002 (R$)')).toHaveValue('1.000,00')

    await user.type(screen.getByLabelText('Desconto (R$)'), '100,01')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))

    const lines = screen.getByRole('region', { name: 'Unidades da revisão' })
    const [first, second] = within(lines).getAllByRole('listitem')
    // 100,01 de desconto, rateado por maior resto: R$ 33,34 e R$ 66,67 (soma exata).
    expect(first).toHaveTextContent(money('R$ 466,66'))
    expect(second).toHaveTextContent(money('R$ 933,33'))
    expect(second).toHaveTextContent('Custo desconhecido')
    expect(within(second!).getByText('Lucro previsto').nextElementSibling).toHaveTextContent(
      'Indisponível',
    )
    const summary = screen.getByRole('region', { name: 'Mês da venda' })
    expect(within(summary).getByText('Lucro previsto').nextElementSibling).toHaveTextContent(
      'Indisponível',
    )
    expect(summary).toHaveTextContent('1 de 2 unidades sem custo conhecido')
    expect(within(summary).getByText('Valor cobrado').nextElementSibling).toHaveTextContent(
      money('R$ 1.399,99'),
    )

    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))
    await screen.findByText(/Venda confirmada: 2 unidades/)
    expect(service.confirmSale.mock.calls[0]![0].items).toEqual([
      { itemId: 'item-1', expectedVersion: 4, grossAmountCents: 50000 },
      { itemId: 'item-2', expectedVersion: 7, grossAmountCents: 100000 },
    ])
  })

  it('revisa recebimento inicial com retenção, pagamento em separado e previsões sem caixa', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialItemIds: ['item-1'] })
    await reviewDirectSaleFields(user)

    await user.click(screen.getByRole('button', { name: 'Adicionar previsão' }))
    await user.type(screen.getByLabelText('Valor previsto (R$)'), '600,00')
    await user.type(screen.getByLabelText('Vencimento'), '2027-01-10')
    await user.click(screen.getByRole('checkbox', { name: /Já recebi um valor/ }))
    await user.type(screen.getByLabelText('Valor pago pelo cliente (R$)'), '300,00')
    await user.type(screen.getByLabelText('Taxa descontada deste pagamento (R$)'), '30,00')
    await user.selectOptions(screen.getByLabelText('Vincular a uma previsão'), '1')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))

    const cash = screen.getByRole('region', { name: 'Caixa nesta confirmação' })
    expect(cash).toHaveTextContent(money('R$ 270,00'))
    expect(cash).toHaveTextContent('descontado do pagamento')
    const plan = screen.getByRole('region', { name: 'Valores a receber' })
    expect(plan).toHaveTextContent(money('R$ 600,00'))
    expect(plan).toHaveTextContent('não movimentam o caixa')

    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))
    expect(await screen.findByText(/Entrada no caixa pelo recebimento inicial: R\$\s270,00/)).toBeInTheDocument()
    expect(service.confirmSale.mock.calls[0]![0]).toMatchObject({
      installments: [{ dueDate: '2027-01-10', expectedAmountCents: 60000 }],
      initialReceipt: {
        grossAmountCents: 30000,
        effectiveDate: '2026-12-11',
        withheldFeeCents: 3000,
        installmentSequence: 1,
      },
    })
  })

  it('valida seleção, preço, desconto, retenção e pagamento antes de revisar', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'create_direct' })

    await screen.findByRole('checkbox', { name: /SKU-0001/ })
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Escolha pelo menos uma peça')
    expect(screen.getByLabelText('Buscar unidade disponível')).toHaveFocus()

    await user.click(screen.getByRole('checkbox', { name: /SKU-0001/ }))
    await openCompleteSale(user)
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Informe o valor de venda de SKU-0001')
    expect(screen.getByLabelText('Valor de venda de SKU-0001 (R$)')).toHaveFocus()

    await user.type(screen.getByLabelText('Valor de venda de SKU-0001 (R$)'), '100,00')
    await user.type(screen.getByLabelText('Desconto (R$)'), '100,00')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    expect(screen.getByRole('alert')).toHaveTextContent('menor que o total bruto')
    expect(screen.getByLabelText('Desconto (R$)')).toHaveFocus()

    await user.clear(screen.getByLabelText('Desconto (R$)'))
    await user.type(screen.getByLabelText('Taxa de venda (R$)'), '10,00')
    await user.click(screen.getByRole('checkbox', { name: /Já recebi um valor/ }))
    await user.type(screen.getByLabelText('Valor pago pelo cliente (R$)'), '150,00')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    expect(screen.getByRole('alert')).toHaveTextContent('excede o saldo a receber (R$ 100,00)')
    expect(screen.getByLabelText('Valor pago pelo cliente (R$)')).toHaveFocus()

    await user.clear(screen.getByLabelText('Valor pago pelo cliente (R$)'))
    await user.type(screen.getByLabelText('Valor pago pelo cliente (R$)'), '50,00')
    await user.type(screen.getByLabelText('Taxa descontada deste pagamento (R$)'), '15,00')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    expect(screen.getByRole('alert')).toHaveTextContent('não pode superar a taxa da venda')

    await user.clear(screen.getByLabelText('Taxa descontada deste pagamento (R$)'))
    await user.click(screen.getByRole('checkbox', { name: /Já paguei a taxa em separado/ }))
    await user.type(screen.getByLabelText('Taxa paga (R$)'), '12,00')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    expect(screen.getByRole('alert')).toHaveTextContent('até R$ 10,00')
    expect(service.confirmSale).not.toHaveBeenCalled()
  })

  it('não chama o servidor sem armazenamento e reusa a chave ao restabelecer', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialItemIds: ['item-1'] })
    await reviewDirectSale(user)

    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('bloqueado')
    })
    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Nada foi enviado ao servidor')
    expect(service.confirmSale).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: /Confirmação pendente/ })).toBeNull()

    blocked.mockRestore()
    service.confirmSale.mockResolvedValueOnce(NETWORK)
    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))
    expect(service.confirmSale).toHaveBeenCalledTimes(1)
    expect(service.confirmSale.mock.calls[0]![0].idempotencyKey).toBe(storedKey())
  })

  it('grava só o marcador opaco, bloqueia repetição e reenvia o mesmo conteúdo', async () => {
    const user = userEvent.setup()
    const service = createService()
    const pending = deferred<SaleResult<ConfirmSaleResult>>()
    service.confirmSale.mockReturnValueOnce(pending.promise)
    const { onPendingMarkerChanged } = renderSection(service, { initialItemIds: ['item-1'] })
    await reviewDirectSale(user)
    await user.dblClick(screen.getByRole('button', { name: 'Confirmar venda' }))

    expect(service.confirmSale).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: 'Enviando venda' })).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Cancelar tentativa anterior' })).toBeNull()
    const raw = Object.values({ ...window.sessionStorage }).join('')
    expect(raw).toContain('neg02-sale-')
    expect(raw).not.toMatch(/90000|3000|item-1|pix|Cliente|SKU/)

    await act(async () => pending.resolve(NETWORK))
    expect(screen.getByRole('heading', { name: 'Confirmação pendente' })).toHaveFocus()
    expect(within(pendingPanel()).getByText('SKU-0001')).toBeInTheDocument()
    expect(screen.getByText(/A gravação pode ou não ter acontecido/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/Isso não prova que a operação falhou/)).toBeInTheDocument()
    expect(storedKey()).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Reenviar mesma venda' }))
    expect(await screen.findByText(/Venda confirmada/)).toBeInTheDocument()
    expect(service.confirmSale.mock.calls[1]![0]).toEqual(service.confirmSale.mock.calls[0]![0])
    expect(storedKey()).toBeUndefined()
    expect(onPendingMarkerChanged).toHaveBeenCalledTimes(2)
  })

  it('mantém o preenchimento e bloqueia nova venda enquanto há pendência', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.confirmSale.mockResolvedValueOnce(NETWORK)
    renderSection(service, { initialItemIds: ['item-1'] })
    await reviewDirectSale(user)
    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))

    expect(await screen.findByText(/Há uma confirmação pendente nesta empresa/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Voltar às vendas' }))
    expect(await screen.findByRole('button', { name: 'Nova venda' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Converter reserva' })).toBeDisabled()
  })

  it('recusa definitiva relê as versões, retira a indisponível e exige nova revisão', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.confirmSale.mockResolvedValueOnce({
      ok: false,
      code: 'item_unavailable',
      message: 'Uma unidade não está mais disponível.',
      conflictingItemIds: ['item-2'],
    })
    renderSection(service, { initialItemIds: ['item-1', 'item-2'] })
    await screen.findByText('2 unidades selecionadas')
    await openCompleteSale(user)
    await user.type(screen.getByLabelText('Valor de venda de SKU-0001 (R$)'), '900,00')
    await user.type(screen.getByLabelText('Valor de venda de SKU-0002 (R$)'), '100,00')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))

    service.getEligibleItemsByIds.mockImplementation(async (_company, ids) => ({
      ok: true,
      data: byIds(ids, [inventoryRow('item-1', 'SKU-0001', 5, { direct: 5000 })]),
    }))
    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))

    expect(await screen.findByText(/fora da seleção/)).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Unidades indisponíveis' })).toHaveTextContent('SKU-0002')
    expect(screen.getByText(/Nada foi gravado/)).toBeInTheDocument()
    expect(screen.getByText('1 unidade selecionada')).toBeInTheDocument()
    expect(screen.getByLabelText('Valor de venda de SKU-0001 (R$)')).toHaveValue('900,00')
    expect(storedKey()).toBeUndefined()

    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))
    const [first, second] = service.confirmSale.mock.calls
    expect(second![0].items).toEqual([{ itemId: 'item-1', expectedVersion: 5, grossAmountCents: 90000 }])
    expect(second![0].idempotencyKey).not.toBe(first![0].idempotencyKey)
  })

  it('trata falha da consulta como erro, sem declarar unidades indisponíveis', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getEligibleItemsByIds.mockResolvedValueOnce(NETWORK)
    renderSection(service, { initialItemIds: ['item-2'] })

    expect(await screen.findByText(/A consulta falhou/)).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Unidades indisponíveis' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Revisar venda' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Conferir novamente' }))
    expect(await screen.findByText('1 unidade selecionada')).toBeInTheDocument()
    expect(screen.queryByText(/A consulta falhou/)).toBeNull()
  })

  it('no retorno parcial mantém as encontradas e identifica as indisponíveis', async () => {
    renderSection(createService(), { initialItemIds: ['item-2', 'item-9'] })

    const missing = await screen.findByRole('list', { name: 'Unidades indisponíveis' })
    expect(missing).toHaveTextContent('item-9')
    expect(missing).not.toHaveTextContent('item-2')
    expect(screen.getByRole('checkbox', { name: /SKU-0002/ })).toBeChecked()
  })
})

describe('NEG-02 · retomada após recarga e reconciliação', () => {
  it('mostra só o marcador opaco, sem reenvio, e recupera o recibo sem duplicar', async () => {
    const user = userEvent.setup()
    seedMarker()
    const service = createService()
    service.checkCommandResult.mockResolvedValue({
      ok: true,
      data: {
        status: 'completed',
        commandType: 'confirm_sale',
        result: confirmResult({
          originKind: 'direct',
          companyId: 'comp-1',
          idempotencyKey: 'neg02-sale-antiga',
          deliveryDate: '2026-12-10',
          items: [{ itemId: 'item-1', expectedVersion: 4, grossAmountCents: cents(90000) }],
        }),
      },
    })
    renderSection(service)

    const panel = pendingPanel()
    expect(within(panel).getByText(/Prévia indisponível/)).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: /Reenviar/ })).toBeNull()
    expect(await screen.findByRole('button', { name: 'Nova venda' })).toBeDisabled()

    await user.click(within(panel).getByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/já estava gravada e foi recuperada sem duplicação/)).toBeInTheDocument()
    expect(service.checkCommandResult).toHaveBeenCalledWith('comp-1', 'confirm_sale', 'neg02-sale-antiga')
    expect(service.confirmSale).not.toHaveBeenCalled()
    expect(storedKey()).toBeUndefined()
  })

  it('cancela a tentativa anterior e libera novas operações', async () => {
    const user = userEvent.setup()
    seedMarker('record_sale_receipt', 'neg02-receipt-antiga')
    const service = createService()
    renderSection(service)

    await user.click(await screen.findByRole('button', { name: 'Cancelar tentativa anterior' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar cancelamento' }))
    expect(await screen.findByText(/não gravou e não poderá mais gravar/)).toBeInTheDocument()
    expect(service.abandonCommand).toHaveBeenCalledWith(
      'comp-1',
      'record_sale_receipt',
      'neg02-receipt-antiga',
    )
    expect(storedKey()).toBeUndefined()
    expect(screen.getByRole('button', { name: 'Nova venda' })).toBeEnabled()
  })

  it('mantém a pendência quando a consulta falha ou o servidor ainda processa', async () => {
    const user = userEvent.setup()
    seedMarker()
    const service = createService()
    service.checkCommandResult.mockResolvedValueOnce(NETWORK)
    service.checkCommandResult.mockResolvedValueOnce({ ok: true, data: { status: 'in_progress' } })
    renderSection(service)

    await user.click(await screen.findByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/Não foi possível consultar o servidor/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/ainda está em processamento/)).toBeInTheDocument()
    expect(storedKey()).toBe('neg02-sale-antiga')
  })

  it('reconhece uma tentativa já abandonada como definitiva', async () => {
    const user = userEvent.setup()
    seedMarker()
    const service = createService()
    service.checkCommandResult.mockResolvedValueOnce({ ok: true, data: { status: 'abandoned' } })
    renderSection(service)

    await user.click(await screen.findByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/já estava cancelada no servidor/)).toBeInTheDocument()
    expect(storedKey()).toBeUndefined()
  })

  it('o fim de sessão descarta o estado em memória sem tocar no servidor', async () => {
    seedMarker()
    const service = createService()
    renderSection(service)
    expect(pendingPanel()).toBeInTheDocument()

    act(() => resetAllPendingSaleControllers())
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: /Confirmação pendente/ })).toBeNull(),
    )
    expect(service.abandonCommand).not.toHaveBeenCalled()
  })
})

describe('NEG-02 · conversão de reserva', () => {
  it('escolhe uma reserva elegível, credita o sinal sem novo caixa e envia versão e sinal revisados', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'convert_reservation' })

    await user.click(
      await screen.findByRole('button', { name: 'Converter reserva: Cliente Sintético · SKU-0001' }),
    )
    expect(
      await screen.findByRole('heading', { name: 'Reserva de Cliente Sintético' }),
    ).toBeInTheDocument()
    const received = screen.getByRole('list', { name: 'Recebimentos da reserva' })
    expect(received).toHaveTextContent('28/11/2026')
    expect(screen.getByLabelText('Cliente')).toHaveValue('Cliente Sintético')

    await user.click(screen.getByRole('button', { name: /Usar valor combinado/ }))
    expect(screen.getByLabelText('Valor de venda de SKU-0001 (R$)')).toHaveValue('1.500,00')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))

    const plan = screen.getByRole('region', { name: 'Valores a receber' })
    expect(within(plan).getByText('Sinal já creditado').nextElementSibling).toHaveTextContent(
      money('R$ 500,00'),
    )
    expect(within(plan).getByText(/Saldo a receber/).nextElementSibling).toHaveTextContent(
      money('R$ 1.000,00'),
    )
    expect(screen.getByRole('region', { name: 'Caixa nesta confirmação' })).toHaveTextContent(
      'Nada entra nem sai do caixa agora',
    )
    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))

    const done = await screen.findByText(/Venda confirmada: 1 unidade/)
    expect(done).toHaveTextContent(/Sinal creditado: R\$\s500,00, sem novo movimento de caixa/)
    expect(service.confirmSale.mock.calls[0]![0]).toMatchObject({
      originKind: 'reservation_conversion',
      reservationId: 'res-1',
      expectedReservationVersion: 2,
      expectedNetDepositCents: 50000,
      customerName: 'Cliente Sintético',
      items: [{ itemId: 'item-1', expectedVersion: 4, grossAmountCents: 150000 }],
    })
    expect(service.getEligibleReservationForSale).toHaveBeenCalledWith('comp-1', 'res-1')
  })

  it('abre direto na reserva indicada e preserva a devolução prévia do sinal', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getEligibleReservationForSale.mockResolvedValue({
      ok: true,
      data: eligibleReservation(
        {
          carriedPayments: [
            carriedPayment({
              refundedAmountCents: cents(20000),
              netAppliedCents: cents(30000),
            }),
          ],
        },
        { totalRefundedCents: 20000n, netReceivedCents: cents(30000) },
      ),
    })
    renderSection(service, { initialReservationId: 'res-1' })

    expect(await screen.findByText('Sinal líquido a creditar')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Recebimentos da reserva' })).toHaveTextContent(
      /devolvido R\$\s200,00, creditado R\$\s300,00/,
    )
    expect(service.queryEligibleReservations).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /Usar valor combinado/ }))
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))
    await screen.findByText(/Venda confirmada/)
    expect(service.confirmSale.mock.calls[0]![0]).toMatchObject({ expectedNetDepositCents: 30000 })
  })

  it('bloqueia a conversão abaixo do sinal líquido e orienta o tratamento do excedente', async () => {
    const user = userEvent.setup()
    const onOpenReservation = vi.fn()
    const service = createService()
    renderSection(service, { initialReservationId: 'res-1', onOpenReservation })

    await screen.findByText('Sinal líquido a creditar')
    await user.type(screen.getByLabelText('Valor de venda de SKU-0001 (R$)'), '400,00')
    expect(screen.getByRole('alert')).toHaveTextContent(/supera o valor cobrado em R\$\s100,00/)
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Trate o excedente na reserva')
    expect(screen.getByLabelText('Desconto (R$)')).toHaveFocus()
    expect(service.confirmSale).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Abrir reserva' }))
    expect(onOpenReservation).toHaveBeenCalledWith('res-1')
  })

  it('explica a reserva vencida e deixa tratá-la nas Reservas', async () => {
    const user = userEvent.setup()
    const onOpenReservation = vi.fn()
    const service = createService()
    service.getEligibleReservationForSale.mockResolvedValue({
      ok: true,
      data: eligibleReservation(
        { isEligibleForConversion: false, ineligibilityReason: 'expired_pending' },
        { isExpiredPending: true, displayState: 'expired_pending' },
      ),
    })
    renderSection(service, { initialReservationId: 'res-1', onOpenReservation })

    expect(await screen.findByRole('alert')).toHaveTextContent(/Reserva vencida/)
    expect(screen.queryByRole('button', { name: 'Revisar venda' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Abrir reserva' }))
    expect(onOpenReservation).toHaveBeenCalledWith('res-1')
  })

  it('após conflito de versão, relê a reserva, mantém o preenchido e pede nova revisão', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.confirmSale.mockResolvedValueOnce({
      ok: false,
      code: 'version_conflict',
      message: 'A reserva mudou em outra operação.',
      currentReservationVersion: 3,
    })
    renderSection(service, { initialReservationId: 'res-1' })

    await screen.findByText('Sinal líquido a creditar')
    await user.click(screen.getByRole('button', { name: /Usar valor combinado/ }))
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    service.getEligibleReservationForSale.mockResolvedValue({
      ok: true,
      data: eligibleReservation({}, { version: 3 }),
    })
    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))

    expect(await screen.findByText(/Nada foi gravado: confira os dados atualizados/)).toBeInTheDocument()
    expect(screen.getByLabelText('Valor de venda de SKU-0001 (R$)')).toHaveValue('1.500,00')
    expect(storedKey()).toBeUndefined()
    await waitFor(() => expect(service.getEligibleReservationForSale).toHaveBeenCalledTimes(2))

    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))
    expect(service.confirmSale.mock.calls[1]![0]).toMatchObject({ expectedReservationVersion: 3 })
    expect(service.confirmSale.mock.calls[1]![0].idempotencyKey).not.toBe(
      service.confirmSale.mock.calls[0]![0].idempotencyKey,
    )
  })

  it('lista vazia de reservas elegíveis e erro recuperável da consulta', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.queryEligibleReservations.mockResolvedValueOnce(NETWORK)
    service.queryEligibleReservations.mockResolvedValue({
      ok: true,
      data: {
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        items: [],
        totalCount: 0,
        limit: 25,
        offset: 0,
        hasMore: false,
      },
    })
    renderSection(service, { initialView: 'convert_reservation' })

    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar')
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByText(/Não há reservas abertas e vigentes/)).toBeInTheDocument()
  })
})

describe('NEG-02 · detalhe da venda', () => {
  const open = { initialSaleId: 'sale-1' }

  it('separa competência, recebível e caixa e navega para as origens', async () => {
    const user = userEvent.setup()
    const handlers = {
      onOpenInventoryItem: vi.fn(),
      onOpenAcquisition: vi.fn(),
      onOpenFinance: vi.fn(),
      onDetailBackOverride: vi.fn(),
    }
    renderSection(createService(), { ...open, ...handlers, detailBackLabel: 'Voltar ao estoque' })

    expect(await screen.findByText(/Entrega em 10\/12\/2026 · mês da venda 12\/2026/)).toBeInTheDocument()
    await user.click(screen.getByText('Histórico e detalhes da venda', { selector: 'summary' }))
    await user.click(screen.getByText('Recebimentos, taxas e frete', { selector: 'summary' }))
    expect(screen.getByRole('heading', { name: 'Resultado no mês da entrega' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'A receber do cliente' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Caixa efetivo' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Previsões (1)' })).toHaveTextContent(
      'Não movimentam o caixa',
    )
    expect(screen.getByRole('region', { name: 'Taxa e frete (1)' })).toHaveTextContent('Marketplace Sintético')

    const line = screen.getByRole('region', { name: 'Unidades (1)' })
    expect(line).toHaveTextContent('Mês da compra')
    expect(line).toHaveTextContent('05/11/2026')
    expect(line).toHaveTextContent('Anunciado (referência)')

    await user.click(screen.getByRole('button', { name: 'Ver no estoque: SKU-0001' }))
    await user.click(screen.getByRole('button', { name: 'Ver compra de origem de SKU-0001' }))
    await user.click(screen.getByRole('button', { name: 'Ver caixa no Financeiro' }))
    await user.click(screen.getByRole('button', { name: 'Voltar ao estoque' }))
    expect(handlers.onOpenInventoryItem).toHaveBeenCalledWith('item-1')
    expect(handlers.onOpenAcquisition).toHaveBeenCalledWith('acq-1')
    expect(handlers.onOpenFinance).toHaveBeenCalled()
    expect(handlers.onDetailBackOverride).toHaveBeenCalled()
  })

  it('preserva o sinal creditado nas datas originais e leva à reserva de origem', async () => {
    const user = userEvent.setup()
    const onOpenReservation = vi.fn()
    const service = createService()
    service.getSaleDetail.mockResolvedValue({ ok: true, data: convertedDetail() })
    renderSection(service, { ...open, onOpenReservation })

    await user.click(await screen.findByText('Recebimentos, taxas e frete', { selector: 'summary' }))
    const source = await screen.findByRole('region', { name: 'Reserva convertida' })
    expect(source).toHaveTextContent('a conversão não criou nova entrada')
    const receipts = within(source).getByRole('table', { name: 'Recibos da reserva' })
    expect(within(receipts).getByRole('cell', { name: '28/11/2026' })).toBeInTheDocument()
    const receivable = screen.getByText('Sinal já creditado')
    expect(receivable.nextElementSibling).toHaveTextContent(money('R$ 500,00'))
    expect(screen.getByText('Saldo a receber').nextElementSibling).toHaveTextContent(money('R$ 1.000,00'))
    expect(screen.getByText('Conversão de reserva')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver reserva' }))
    expect(onOpenReservation).toHaveBeenCalledWith('res-1')
  })

  it('mostra o lucro como indisponível e o custo desconhecido por unidade em kit parcial', async () => {
    const service = createService()
    service.getSaleDetail.mockResolvedValue({
      ok: true,
      data: saleDetail(
        {
          lines: [
            saleLine(),
            saleLine({
              id: 'line-2',
              itemId: 'item-2',
              sku: 'SKU-0002',
              costState: 'unknown',
              costOrigin: 'unknown',
              allocatedCostCents: null,
              directCostCents: cents(0),
              totalCostCents: null,
              profitCents: null,
            }),
          ],
        },
        {
          costCompleteness: 'partial',
          knownCostItemCount: 1,
          unknownCostItemCount: 1,
          itemCount: 2,
          totalCostCents: null,
          profitCents: null,
        },
      ),
    })
    renderSection(service, open)

    const summary = await screen.findByRole('region', { name: 'Resumo da venda' })
    expect(within(summary).getByText('1 de 2 unidades sem custo conhecido')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Resumo da venda' })).getByText('Lucro').nextElementSibling).toHaveTextContent('Indisponível')
    await userEvent.click(screen.getByText('Histórico e detalhes da venda', { selector: 'summary' }))
    const result = screen.getByRole('heading', { name: 'Resultado no mês da entrega' }).parentElement!
    expect(within(result).getByText('Lucro').nextElementSibling).toHaveTextContent('Sem dado')
    expect(screen.getAllByText('Custo desconhecido').length).toBeGreaterThan(0)
  })

  it('exibe o resumo sem cliente, mantém o saldo visível e permite começar outra venda', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getSaleDetail.mockResolvedValue({
      ok: true,
      data: saleDetail({ charges: [feeCharge({ dueDate: '2026-12-10', isOverdue: true })] }, { customerName: null }),
    })
    const onOpenInventoryItem = vi.fn()
    renderSection(service, { ...open, onOpenInventoryItem })

    await screen.findByRole('heading', { name: 'Venda sem cliente informado' })
    const summary = screen.getByRole('region', { name: 'Resumo da venda' })
    expect(summary).toHaveTextContent('SKU-0001')
    expect(within(summary).getByText('1 pagamento vencido')).toBeVisible()
    expect(within(summary).getByText('A receber', { selector: 'dt' }).nextElementSibling).toHaveTextContent(money('R$ 900,00'))
    for (const name of ['Recebimentos, taxas e frete', 'Histórico e detalhes da venda']) {
      expect(screen.getByText(name, { selector: 'summary' }).closest('details')).not.toHaveAttribute('open')
    }
    await user.click(within(summary).getByRole('button', { name: 'Voltar ao estoque' }))
    expect(onOpenInventoryItem).toHaveBeenCalledWith('item-1')
    await user.click(within(summary).getByRole('button', { name: 'Nova venda' }))
    await screen.findByRole('heading', { name: 'Nova venda' })
  })

  it('distingue erro recuperável de carregamento e relê pelo botão', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getSaleDetail.mockResolvedValueOnce(NETWORK)
    renderSection(service, open)

    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar a venda')
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Venda para')
  })

  it('registra recebimento com taxa retida: o líquido é a única entrada e o saldo vem do servidor', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getSaleDetail.mockResolvedValue({
      ok: true,
      data: saleDetail({ installments: [] }, { installmentCount: 0, nextDueDate: null }),
    })
    renderSection(service, open)

    await openReceiptReview(user, '300,00', '30,00')
    expect(screen.getByRole('heading', { name: 'Revise antes de confirmar' })).toHaveFocus()
    expect(screen.getByText('Entra no caixa (prévia)').nextElementSibling).toHaveTextContent(
      money('R$ 270,00'),
    )
    await user.click(screen.getByRole('button', { name: 'Confirmar recebimento' }))

    const done = await screen.findByText(/Recebimento de R\$\s300,00 em 11\/12\/2026 confirmado/)
    expect(done).toHaveTextContent(/Entrada no caixa: R\$\s270,00, após descontar taxa ou frete/)
    expect(done).toHaveTextContent(money('Saldo a receber: R$ 600,01'))
    expect(service.recordReceipt.mock.calls[0]![0]).toMatchObject({
      saleId: 'sale-1',
      expectedVersion: 3,
      grossAmountCents: 30000,
      withheldFeeCents: 3000,
      withheldFreightCents: 0,
      effectiveDate: '2026-12-11',
      installmentId: null,
    })
    await waitFor(() => expect(service.getSaleDetail).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'Revisar recebimento' })).toBeNull()
  })

  it('aceita retenção integral, sem entrada no caixa', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getSaleDetail.mockResolvedValue({
      ok: true,
      data: saleDetail({ installments: [] }, { installmentCount: 0, nextDueDate: null }),
    })
    renderSection(service, open)

    await openReceiptReview(user, '30,00', '30,00')
    expect(screen.getByText(/Todo o valor foi descontado do pagamento: nenhuma entrada/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Confirmar recebimento' }))
    expect(await screen.findByText(/nenhuma entrada no caixa/)).toBeInTheDocument()
  })

  it('valida sobrepagamento, retenção acima do encargo e vínculo com a previsão', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, open)

    await openReceiptReview(user, '1.000,00')
    expect(screen.getByRole('alert')).toHaveTextContent(/excede o saldo a receber \(R\$\s900,00\)/)
    expect(screen.getByLabelText('Valor pago pelo cliente (R$)')).toHaveFocus()

    await user.clear(screen.getByLabelText('Valor pago pelo cliente (R$)'))
    await user.type(screen.getByLabelText('Valor pago pelo cliente (R$)'), '300,00')
    await user.type(screen.getByLabelText('Taxa descontada do pagamento (R$)'), '40,00')
    await user.click(screen.getByRole('button', { name: 'Revisar recebimento' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/taxa descontada do pagamento pode ser de até R\$\s30,00/)
    expect(screen.getByLabelText('Taxa descontada do pagamento (R$)')).toHaveFocus()

    await user.clear(screen.getByLabelText('Taxa descontada do pagamento (R$)'))
    await user.selectOptions(screen.getByLabelText('Vincular a uma previsão'), 'inst-1')
    await user.clear(screen.getByLabelText('Valor pago pelo cliente (R$)'))
    await user.type(screen.getByLabelText('Valor pago pelo cliente (R$)'), '900,00')
    await user.click(screen.getByRole('button', { name: 'Saldo total' }))
    expect(screen.getByLabelText('Valor pago pelo cliente (R$)')).toHaveValue('900,00')
    await user.click(screen.getByRole('button', { name: 'Revisar recebimento' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar recebimento' }))
    await screen.findByText(/Recebimento de R\$\s900,00/)
    expect(service.recordReceipt.mock.calls[0]![0]).toMatchObject({ installmentId: 'inst-1' })
    expect(service.recordReceipt).toHaveBeenCalledTimes(1)
  })

  it('não confirma sobre uma venda que mudou depois da revisão', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getSaleDetail.mockResolvedValueOnce({
      ok: true,
      data: saleDetail({ installments: [] }, { installmentCount: 0, nextDueDate: null }),
    })
    renderSection(service, open)

    await openReceiptReview(user, '300,00')
    expect(screen.getByRole('button', { name: 'Confirmar recebimento' })).toBeEnabled()

    service.getSaleDetail.mockResolvedValue({
      ok: true,
      data: saleDetail(
        { installments: [] },
        { version: 4, receivableRemainingCents: cents(60000), installmentCount: 0, nextDueDate: null },
      ),
    })
    await user.click(screen.getByRole('button', { name: 'Atualizar' }))

    expect(await screen.findByText(/Esta venda mudou em outra operação/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirmar recebimento' })).toBeDisabled()
    expect(service.recordReceipt).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Editar dados' }))
    await user.click(screen.getByRole('button', { name: 'Revisar recebimento' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar recebimento' }))
    await screen.findByText(/confirmado/)
    expect(service.recordReceipt.mock.calls[0]![0]).toMatchObject({ expectedVersion: 4 })
  })

  it('recusa por sobrepagamento no servidor encerra a revisão, nada gravado, e relê', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getSaleDetail.mockResolvedValue({
      ok: true,
      data: saleDetail({ installments: [] }, { installmentCount: 0, nextDueDate: null }),
    })
    service.recordReceipt.mockResolvedValueOnce({
      ok: false,
      code: 'overpayment',
      message: 'O recebimento supera o saldo.',
    })
    renderSection(service, open)

    await openReceiptReview(user, '300,00')
    await user.click(screen.getByRole('button', { name: 'Confirmar recebimento' }))

    expect(await screen.findByText(/Nada foi gravado: confira os dados atualizados/)).toBeInTheDocument()
    expect(storedKey()).toBeUndefined()
    await waitFor(() => expect(service.getSaleDetail).toHaveBeenCalledTimes(2))
    expect(screen.getByLabelText('Valor pago pelo cliente (R$)')).toHaveValue('300,00')
  })

  it('P1.1 e P1.2 (criação): bloqueia entrega antes da entrada conhecida e recebimento inicial sem vínculo acima do saldo livre com foco por teclado', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'create_direct', initialItemIds: ['item-1'] })

    await reviewDirectSaleFields(user)

    // P1.1: SKU-0001 entrou em 06/11/2026 -> entrega em 05/11/2026 deve bloquear e levar foco ao campo de data
    const deliveryInput = screen.getByLabelText('Data da entrega ou saída')
    await user.clear(deliveryInput)
    await user.type(deliveryInput, '2026-11-05')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    expect(screen.getByRole('alert')).toHaveTextContent(
      /entrega não pode ser anterior à entrada no estoque de SKU-0001 \(06\/11\/2026\)/,
    )
    expect(deliveryInput).toHaveFocus()
    expect(service.confirmSale).not.toHaveBeenCalled()

    // Corrige data para 11/12/2026 e testa P1.2: previsão compromete os R$ 900,00 -> recebimento inicial sem vínculo exige vínculo e foca o select
    await user.clear(deliveryInput)
    await user.type(deliveryInput, '2026-12-11')
    await user.click(screen.getByRole('button', { name: 'Adicionar previsão' }))
    await user.type(screen.getByLabelText('Valor previsto (R$)'), '900,00')
    await user.type(screen.getByLabelText('Vencimento'), '2027-01-10')
    await user.click(screen.getByLabelText('Já recebi um valor do cliente'))
    await user.type(screen.getByLabelText('Valor pago pelo cliente (R$)'), '300,00')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))

    const selectInst = screen.getByLabelText('Vincular a uma previsão')
    expect(screen.getByRole('alert')).toHaveTextContent(/comprometido nas previsões/)
    expect(selectInst).toHaveFocus()
    expect(selectInst).toHaveAttribute('aria-invalid', 'true')
    expect(service.confirmSale).not.toHaveBeenCalled()

    // Vincula à previsão 1 -> permite revisar e confirmar com installmentSequence: 1
    await user.selectOptions(selectInst, '1')
    await user.click(screen.getByRole('button', { name: 'Revisar venda' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar venda' }))
    await screen.findByText(/Venda confirmada/)
    expect(service.confirmSale).toHaveBeenCalledTimes(1)
    expect(service.confirmSale.mock.calls[0]![0].initialReceipt).toMatchObject({
      grossAmountCents: 30000,
      installmentSequence: 1,
    })
  })

  it('P1.2 (recebimento posterior): permite sem vínculo até o saldo livre e exige seleção explícita acima dele com foco no campo', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getSaleDetail.mockResolvedValue({
      ok: true,
      data: saleDetail({
        installments: [
          {
            id: 'inst-1',
            saleId: 'sale-1',
            sequenceNumber: 1,
            label: 'Parcela 1',
            dueDate: '2026-12-20',
            expectedAmountCents: cents(60000),
            receivedAmountCents: cents(0),
            remainingAmountCents: cents(60000),
            status: 'pending',
            isOverdue: false,
            notes: null,
          },
        ],
      }),
    })
    renderSection(service, open)

    // Saldo livre = R$ 900 - R$ 600 = R$ 300. Tentar R$ 400 sem vínculo bloqueia e foca #receipt-installment.
    await openReceiptReview(user, '400,00')
    const selectInst = screen.getByLabelText('Vincular a uma previsão')
    expect(screen.getByRole('alert')).toHaveTextContent(/vai até R\$\s300,00/)
    expect(selectInst).toHaveFocus()
    expect(selectInst).toHaveAttribute('aria-invalid', 'true')
    expect(service.recordReceipt).not.toHaveBeenCalled()

    // Seleciona a previsão -> permite confirmar R$ 400 vinculado
    await user.selectOptions(selectInst, 'inst-1')
    await user.click(screen.getByRole('button', { name: 'Revisar recebimento' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar recebimento' }))
    await screen.findByText(/Recebimento de R\$\s400,00/)
    expect(service.recordReceipt.mock.calls[0]![0]).toMatchObject({
      grossAmountCents: 40000,
      installmentId: 'inst-1',
    })

    // Recebimento de R$ 300 sem vínculo (dentro do saldo livre) -> permitido
    await openReceiptReview(user, '300,00')
    await user.click(screen.getByRole('button', { name: 'Confirmar recebimento' }))
    await screen.findByText(/Recebimento de R\$\s300,00/)
    expect(service.recordReceipt.mock.calls[1]![0]).toMatchObject({
      grossAmountCents: 30000,
      installmentId: null,
    })
  })

  it('liquida o encargo em separado e respeita o saldo restante', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getSaleDetail.mockResolvedValue({
      ok: true,
      data: saleDetail({
        charges: [
          feeCharge({
            withheldAmountCents: cents(1000),
            settledAmountCents: cents(1000),
            remainingAmountCents: cents(2000),
            status: 'partially_settled',
          }),
        ],
      }),
    })
    renderSection(service, open)

    await user.click(
      await screen.findByRole('button', { name: 'Pagar despesa: Taxa de venda / intermediação' }),
    )
    await user.type(screen.getByLabelText('Valor pago (R$)'), '30,00{Enter}')
    expect(screen.getByRole('alert')).toHaveTextContent(/excede o valor que falta pagar \(R\$\s20,00\)/)
    await user.click(screen.getByRole('button', { name: 'Saldo total' }))
    expect(screen.getByLabelText('Valor pago (R$)')).toHaveValue('20,00')
    await user.click(screen.getByRole('button', { name: 'Revisar pagamento' }))
    expect(screen.getByText('Sai do caixa').nextElementSibling).toHaveTextContent(money('R$ 20,00'))
    await user.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))

    const done = await screen.findByText(/Pagamento de .* registrado no caixa em 11\/12\/2026/)
    expect(done).toHaveTextContent(money('Falta pagar: R$ 12,34'))
    expect(service.recordChargeSettlement.mock.calls[0]![0]).toMatchObject({
      saleId: 'sale-1',
      expectedVersion: 3,
      chargeId: 'charge-fee',
      amountCents: 2000,
    })
  })

  it('oculta as ações quando não há saldo nem encargo e informa a quitação', async () => {
    const service = createService()
    service.getSaleDetail.mockResolvedValue({
      ok: true,
      data: saleDetail(
        { charges: [] },
        {
          receivableStatus: 'received',
          receivableRemainingCents: cents(0),
          chargesRemainingTotalCents: cents(0),
          chargeSettlementStatus: 'none',
        },
      ),
    })
    renderSection(service, { initialSaleId: 'sale-1' })

    expect(await screen.findByText('Recebida integralmente')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Registrar recebimento' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pagar taxa ou frete' })).toBeNull()
    expect(screen.getByText(/não tem taxa nem frete suportado/)).toBeInTheDocument()
  })

  it('bloqueia as ações com pendência e devolve o foco ao gatilho ao fechar', async () => {
    const user = userEvent.setup()
    renderSection(createService(), open)

    const trigger = await screen.findByRole('button', { name: 'Registrar recebimento' })
    await user.click(trigger)
    expect(screen.getByRole('heading', { name: 'Registrar recebimento' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Fechar' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Registrar recebimento' })).toHaveFocus())
  })

  it('com marcador pendente, as ações de gravação ficam desabilitadas', async () => {
    seedMarker('record_sale_receipt', 'neg02-receipt-antiga')
    renderSection(createService(), { initialSaleId: 'sale-1' })

    expect(await screen.findByRole('button', { name: 'Registrar recebimento' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Pagar taxa ou frete' })).toBeDisabled()
  })
})

describe('BI-04 · entrada por initialQuery no SalesSection', () => {
  it('aplica initialQuery para recebíveis em aberto, reflete no filtro e permite limpar sem regressão', async () => {
    const user = userEvent.setup()
    const service = createService()
    const initialQuery: SaleListQuery = {
      ...DEFAULT_SALE_LIST_QUERY,
      receivableStatus: 'open_or_partial',
    }

    renderSection(service, { initialQuery })

    await waitFor(() => expect(service.listSales).toHaveBeenCalledWith('comp-1', initialQuery))
    const toggle = await screen.findByRole('button', { name: /Filtros \(1\)/ })
    await user.click(toggle)
    expect(screen.getByLabelText('A receber')).toHaveValue('open_or_partial')

    await user.selectOptions(screen.getByLabelText('A receber'), 'all')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
    await waitFor(() =>
      expect(service.listSales).toHaveBeenLastCalledWith('comp-1', DEFAULT_SALE_LIST_QUERY),
    )
  })

  it('preserva initialSaleId como prioridade visual e mantém initialQuery ao voltar para a lista', async () => {
    const user = userEvent.setup()
    const service = createService()
    const initialQuery: SaleListQuery = {
      ...DEFAULT_SALE_LIST_QUERY,
      receivableStatus: 'overdue',
    }

    renderSection(service, { initialSaleId: 'sale-1', initialQuery })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Venda para Cliente Sintético' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Voltar às vendas' }))
    await waitFor(() => expect(service.listSales).toHaveBeenCalledWith('comp-1', initialQuery))
    expect(screen.getByRole('button', { name: /Filtros \(1\)/ })).toBeInTheDocument()
  })
})

describe('NEG-02 · tema', () => {
  it('usa somente tokens do design system, sem cores fixas', () => {
    const sources = import.meta.glob('./*.{ts,tsx}', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>
    const production = Object.entries(sources).filter(
      ([path]) => !/\.test\.|saleTest/.test(path),
    )
    expect(production.length).toBeGreaterThan(8)
    for (const [path, source] of production) {
      expect(source, path).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(source, path).not.toMatch(
        /\b(?:bg|text|border|ring)-(?:red|green|blue|amber|yellow|orange|gray|slate|zinc|neutral|white|black)\b/,
      )
    }
  })
})
