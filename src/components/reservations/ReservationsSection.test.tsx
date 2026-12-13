Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
  close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
})

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MoneyCents } from '../../domain/contracts'
import {
  loadPendingReservationCommandMarker,
  savePendingReservationCommandMarker,
} from '../../reservations/pendingReservationCommandStorage'
import type {
  CreateReservationResult,
  ReservationCommandType,
  ReservationResult,
  ReservationsSectionProps,
} from '../../reservations/types'
import {
  NETWORK,
  byIds,
  cents,
  createService,
  deferred,
  detail,
  eligible,
  listPage,
  payment,
  paymentResult,
  summary,
  type FakeReservationsService,
} from './reservationTestFixtures'
import { ReservationsSection } from './ReservationsSection'

const money = (value: string) => new RegExp(value.replace('R$ ', 'R\\$\\s').replace(/\./g, '\\.'))

function renderSection(
  service: FakeReservationsService,
  props: Partial<ReservationsSectionProps> = {},
) {
  const onSessionExpired = vi.fn()
  const onPendingMarkerChanged = vi.fn()
  const view = render(
    <ReservationsSection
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
function seedMarker(
  commandType: ReservationCommandType = 'record_reservation_payment',
  key = 'neg01-pay-antiga',
) {
  savePendingReservationCommandMarker('user-1', 'comp-1', {
    commandType,
    idempotencyKey: key,
    reservationId: commandType === 'create_reservation' ? null : 'res-1',
    startedAt: '2026-12-11T11:00:00Z',
  })
}

const storedKey = () => loadPendingReservationCommandMarker('user-1', 'comp-1')?.idempotencyKey
const pendingPanel = () => screen.getByRole('region', { name: /Confirmação pendente/ })

type User = ReturnType<typeof userEvent.setup>

async function reviewNewReservation(user: User) {
  await user.click(await screen.findByRole('checkbox', { name: /SKU-0001/ }))
  await user.type(screen.getByLabelText('Valor combinado (R$)'), '1.500,00')
  await user.type(screen.getByLabelText('Válida até (inclusive)'), '2026-12-20')
  await user.click(screen.getByRole('checkbox', { name: /Já recebi um sinal/ }))
  await user.type(screen.getByLabelText('Valor do sinal (R$)'), '500,00')
  await user.click(screen.getByRole('button', { name: 'Revisar reserva' }))
}

async function reviewPayment(user: User, amount = '300,00') {
  await user.click(await screen.findByRole('button', { name: 'Registrar recebimento' }))
  await user.type(screen.getByLabelText('Valor recebido (R$)'), amount)
  await user.click(screen.getByRole('button', { name: 'Revisar recebimento' }))
}

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('NEG-01 · lista de reservas', () => {
  it('mostra totais do servidor, abre o detalhe por teclado e devolve o foco', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service)

    expect(screen.getByRole('status')).toHaveTextContent('Carregando reservas')
    const totals = await screen.findByRole('region', { name: 'Em aberto na empresa' })
    expect(within(totals).getByText(money('R$ 1.500,00'))).toBeInTheDocument()
    expect(within(totals).getByText(money('R$ 500,00'))).toBeInTheDocument()

    const open = screen.getByRole('button', { name: 'Abrir reserva: Cliente Sintético · SKU-0001' })
    open.focus()
    await user.keyboard('{Enter}')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Reserva de Cliente Sintético' }),
    ).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Voltar às reservas' }))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Abrir reserva: Cliente Sintético · SKU-0001' }),
      ).toHaveFocus(),
    )
  })

  it('pagina no servidor e preserva o filtro aplicado', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.listReservations.mockImplementation(async (_company, query) => {
      const page = query?.page ?? 0
      return {
        ok: true,
        data: listPage({
          filteredTotalCount: 26,
          offset: page * 25,
          hasMore: page === 0,
          items: [summary({ id: `res-${page}`, customerName: `Cliente página ${page + 1}` })],
        }),
      }
    })
    renderSection(service)

    await user.click(screen.getByRole('button', { name: 'Filtros' }))
    await user.selectOptions(await screen.findByLabelText('Situação'), 'expired_pending')
    await user.type(screen.getByLabelText('Buscar reserva'), 'SKU')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
    await user.click(await screen.findByRole('button', { name: 'Próxima' }))

    expect(await screen.findByText('Cliente página 2')).toBeInTheDocument()
    expect(screen.getByText('Página 2 de 2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled()
    expect(service.listReservations).toHaveBeenLastCalledWith('comp-1', {
      status: 'expired_pending',
      search: 'SKU',
      page: 1,
      limit: 25,
    })
  })

  it('distingue erro recuperável, vazio inicial e recorte vazio', async () => {
    const user = userEvent.setup()
    const service = createService()
    const empty = listPage({
      totals: { ...listPage().totals, totalCount: 0, openCount: 0 },
      filteredTotalCount: 0,
      items: [],
    })
    service.listReservations.mockResolvedValueOnce(NETWORK)
    service.listReservations.mockResolvedValueOnce({ ok: true, data: empty })
    service.listReservations.mockResolvedValue({
      ok: true,
      data: listPage({ filteredTotalCount: 0, items: [] }),
    })
    renderSection(service)

    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar')
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByText(/Nenhuma reserva registrada/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Filtros' }))
    await user.selectOptions(screen.getByLabelText('Situação'), 'cancelled')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
    expect(await screen.findByText(/Nenhuma reserva neste recorte/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Limpar filtros' })).toBeInTheDocument()
  })

  it('sinaliza unidades legadas sem origem e preserva a data ausente', async () => {
    const user = userEvent.setup()
    const onOpenInventoryItem = vi.fn()
    const service = createService()
    service.listReservations.mockResolvedValue({
      ok: true,
      data: listPage({
        totals: {
          ...listPage().totals,
          unlinkedLegacyReservedItemCount: 3,
          // Acima de Number.MAX_SAFE_INTEGER: o total exato não pode ser arredondado.
          openAgreedTotalCents: 9007199254740993n,
        },
        legacyReservedItems: [
          {
            itemId: 'legacy-1',
            sku: 'SKU-0099',
            title: 'Fonte antiga',
            category: 'Fonte',
            originAcquisitionId: null,
            entryDate: null,
            itemVersion: 1,
          },
        ],
      }),
    })
    renderSection(service, { onOpenInventoryItem })

    const legacy = within(await screen.findByRole('table', { name: 'Reservadas sem reserva de origem' }))
    expect(legacy.getByRole('columnheader', { name: 'Data de entrada' })).toBeInTheDocument()
    expect(legacy.getByRole('cell', { name: 'Não informada' })).toBeInTheDocument()
    expect(screen.getByText(/Mostrando 1 de 3 unidades sem origem/)).toBeInTheDocument()
    expect(screen.getByText(money('R$ 90.071.992.547.409,93'))).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver no estoque: SKU-0099' }))
    expect(onOpenInventoryItem).toHaveBeenCalledWith('legacy-1')
  })

  it('encerra a seção e limpa os marcadores quando a sessão expira na leitura', async () => {
    seedMarker()
    const service = createService()
    service.listReservations.mockResolvedValue({
      ok: false,
      code: 'session_expired',
      message: 'Sessão expirada.',
    })
    const { onSessionExpired } = renderSection(service)

    await waitFor(() => expect(onSessionExpired).toHaveBeenCalled())
    expect(storedKey()).toBeUndefined()
  })

  it('avisa quando o serviço não está disponível', () => {
    render(
      <ReservationsSection
        userId="user-1"
        companyId="comp-1"
        service={null}
        onSessionExpired={vi.fn()}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('não está disponível')
  })
})

describe('NEG-01 · criação de reserva', () => {
  it('devolve o foco ao título da lista ao desistir da criação', async () => {
    const user = userEvent.setup()
    renderSection(createService())

    await user.click(await screen.findByRole('button', { name: 'Nova reserva' }))
    expect(screen.getByRole('heading', { name: 'Nova reserva' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Voltar às reservas' }))

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Reservas e sinais' })).toHaveFocus(),
    )
  })

  it('seleciona várias unidades, revisa sinal e previsões e envia as versões exibidas', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'create' })

    await user.click(await screen.findByRole('checkbox', { name: /SKU-0001/ }))
    await user.click(screen.getByRole('checkbox', { name: /SKU-0002/ }))
    expect(screen.getByText('2 unidades selecionadas')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Valor combinado (R$)'), '1.500,00')
    await user.type(screen.getByLabelText('Válida até (inclusive)'), '2026-12-20')
    await user.click(screen.getByRole('button', { name: 'Adicionar previsão' }))
    await user.type(screen.getByLabelText('Valor previsto (R$)'), '600,00')
    await user.type(screen.getByLabelText('Vencimento'), '2026-12-15')
    await user.click(screen.getByRole('checkbox', { name: /Já recebi um sinal/ }))
    expect(screen.getByLabelText('Data em que o sinal entrou')).toHaveValue('2026-12-11')
    await user.type(screen.getByLabelText('Valor do sinal (R$)'), '500,00')
    await user.selectOptions(screen.getByLabelText('Vincular o sinal a uma previsão'), '1')
    await user.click(screen.getByRole('button', { name: 'Revisar reserva' }))

    expect(
      screen.getByRole('heading', { name: 'Revise a reserva antes de confirmar' }),
    ).toHaveFocus()
    expect(screen.getByText(money('R$ 1.000,00'))).toBeInTheDocument()
    expect(screen.getByText(/não movimentam o caixa/)).toBeInTheDocument()
    expect(service.createReservation).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Confirmar reserva' }))

    expect(await screen.findByText(/Reserva confirmada: 2 unidades/)).toBeInTheDocument()
    expect(service.createReservation.mock.calls[0]![0]).toMatchObject({
      companyId: 'comp-1',
      items: [
        { itemId: 'item-1', expectedVersion: 4 },
        { itemId: 'item-2', expectedVersion: 7 },
      ],
      agreedAmountCents: 150000,
      expiresOn: '2026-12-20',
      installments: [{ dueDate: '2026-12-15', expectedAmountCents: 60000 }],
      initialPayment: {
        amountCents: 50000,
        effectiveDate: '2026-12-11',
        paymentMethod: 'pix',
        installmentSequence: 1,
      },
    })
    expect(storedKey()).toBeUndefined()
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Reserva de Cliente Sintético' }),
    ).toBeInTheDocument()
  })

  it('valida seleção, vencimento e sinal antes de revisar', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'create' })

    await screen.findByRole('checkbox', { name: /SKU-0001/ })
    await user.click(screen.getByRole('button', { name: 'Revisar reserva' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Selecione ao menos uma unidade')

    await user.click(screen.getByRole('checkbox', { name: /SKU-0001/ }))
    await user.type(screen.getByLabelText('Valor combinado (R$)'), '100,00')
    await user.type(screen.getByLabelText('Válida até (inclusive)'), '2026-12-10')
    await user.click(screen.getByRole('button', { name: 'Revisar reserva' }))
    expect(screen.getByRole('alert')).toHaveTextContent('não pode ser anterior a 11/12/2026')
    expect(screen.getByLabelText('Válida até (inclusive)')).toHaveFocus()

    await user.clear(screen.getByLabelText('Válida até (inclusive)'))
    await user.type(screen.getByLabelText('Válida até (inclusive)'), '2026-12-11')
    await user.click(screen.getByRole('checkbox', { name: /Já recebi um sinal/ }))
    await user.type(screen.getByLabelText('Valor do sinal (R$)'), '200,00')
    await user.click(screen.getByRole('button', { name: 'Revisar reserva' }))
    expect(screen.getByRole('alert')).toHaveTextContent('não pode superar o valor combinado')
    expect(screen.getByLabelText('Valor do sinal (R$)')).toHaveFocus()
  })

  it('não chama o servidor sem armazenamento e reusa a chave ao restabelecer', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialView: 'create' })
    await reviewNewReservation(user)

    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('bloqueado')
    })
    await user.click(screen.getByRole('button', { name: 'Confirmar reserva' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Nada foi enviado ao servidor')
    expect(service.createReservation).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: /Confirmação pendente/ })).toBeNull()

    blocked.mockRestore()
    service.createReservation.mockResolvedValueOnce(NETWORK)
    await user.click(screen.getByRole('button', { name: 'Confirmar reserva' }))
    expect(service.createReservation).toHaveBeenCalledTimes(1)
    expect(service.createReservation.mock.calls[0]![0].idempotencyKey).toBe(storedKey())
  })

  it('grava só o marcador opaco, bloqueia repetição e reenvia o mesmo conteúdo', async () => {
    const user = userEvent.setup()
    const service = createService()
    const pending = deferred<ReservationResult<CreateReservationResult>>()
    service.createReservation.mockReturnValueOnce(pending.promise)
    const { onPendingMarkerChanged } = renderSection(service, { initialView: 'create' })
    await reviewNewReservation(user)
    await user.dblClick(screen.getByRole('button', { name: 'Confirmar reserva' }))

    expect(service.createReservation).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: 'Enviando reserva' })).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Cancelar tentativa anterior' })).toBeNull()
    const raw = Object.values({ ...window.sessionStorage }).join('')
    expect(raw).toContain('neg01-create-')
    expect(raw).not.toMatch(/150000|50000|item-1|pix/)

    await act(async () => pending.resolve(NETWORK))
    expect(screen.getByRole('heading', { name: 'Confirmação pendente' })).toHaveFocus()
    expect(within(pendingPanel()).getByText('SKU-0001')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/Isso não prova que a operação falhou/)).toBeInTheDocument()
    expect(storedKey()).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Reenviar mesma reserva' }))
    expect(await screen.findByText(/Reserva confirmada/)).toBeInTheDocument()
    expect(service.createReservation.mock.calls[1]![0]).toEqual(
      service.createReservation.mock.calls[0]![0],
    )
    expect(storedKey()).toBeUndefined()
    expect(onPendingMarkerChanged).toHaveBeenCalledTimes(2)
  })

  it('após conflito, relê as versões, retira a unidade indisponível e exige nova revisão', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.createReservation.mockResolvedValueOnce({
      ok: false,
      code: 'item_unavailable',
      message: 'Uma unidade não está mais disponível.',
      conflictingItemIds: ['item-2'],
    })
    renderSection(service, { initialView: 'create' })
    await user.click(await screen.findByRole('checkbox', { name: /SKU-0002/ }))
    await reviewNewReservation(user)

    service.getEligibleItemsByIds.mockImplementation(async (_company, ids) => ({
      ok: true,
      data: byIds(ids, [eligible('item-1', 'SKU-0001', 5)]),
    }))
    await user.click(screen.getByRole('button', { name: 'Confirmar reserva' }))

    expect(await screen.findByText(/fora da seleção/)).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Unidades indisponíveis' })).toHaveTextContent(
      'SKU-0002',
    )
    expect(service.getEligibleItemsByIds).toHaveBeenLastCalledWith('comp-1', ['item-2', 'item-1'])
    expect(screen.getByText('1 unidade selecionada')).toBeInTheDocument()
    expect(screen.getByLabelText('Valor combinado (R$)')).toHaveValue('1.500,00')
    expect(storedKey()).toBeUndefined()

    await user.click(screen.getByRole('button', { name: 'Revisar reserva' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar reserva' }))
    const [first, second] = service.createReservation.mock.calls
    expect(second![0].items).toEqual([{ itemId: 'item-1', expectedVersion: 5 }])
    expect(second![0].idempotencyKey).not.toBe(first![0].idempotencyKey)
  })

  it('seleciona direto do Estoque uma unidade fora das primeiras páginas, na ordem pedida', async () => {
    const user = userEvent.setup()
    const service = createService()
    const distant = eligible('item-900', 'SKU-0900', 9)
    service.getEligibleItemsByIds.mockImplementation(async (_company, ids) => ({
      ok: true,
      data: byIds(ids, [eligible(), distant]),
    }))
    renderSection(service, { initialItemIds: ['item-900', 'item-1'] })

    expect(await screen.findByText('2 unidades selecionadas')).toBeInTheDocument()
    expect(screen.getByText('Data da empresa: 11/12/2026 (America/Sao_Paulo)')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /SKU-0900/ })).toBeNull()
    expect(service.getEligibleItemsByIds).toHaveBeenCalledWith('comp-1', ['item-900', 'item-1'])
    expect(service.queryEligibleItems).toHaveBeenCalledTimes(1)
    expect(service.queryEligibleItems).toHaveBeenCalledWith('comp-1', {
      search: undefined,
      page: 0,
      limit: 25,
    })

    await user.type(screen.getByLabelText('Valor combinado (R$)'), '1.500,00')
    await user.type(screen.getByLabelText('Válida até (inclusive)'), '2026-12-20')
    await user.click(screen.getByRole('button', { name: 'Revisar reserva' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar reserva' }))
    expect(service.createReservation.mock.calls[0]![0].items).toEqual([
      { itemId: 'item-900', expectedVersion: 9 },
      { itemId: 'item-1', expectedVersion: 4 },
    ])
  })

  it('no retorno parcial, mantém as encontradas e identifica as indisponíveis', async () => {
    const service = createService()
    renderSection(service, { initialItemIds: ['item-2', 'item-9'] })

    const missing = await screen.findByRole('list', { name: 'Unidades indisponíveis' })
    expect(missing).toHaveTextContent('item-9')
    expect(missing).not.toHaveTextContent('item-2')
    expect(screen.getByRole('checkbox', { name: /SKU-0002/ })).toBeChecked()
    expect(screen.getByText('1 unidade selecionada')).toBeInTheDocument()
  })

  it('trata falha da consulta como erro, sem declarar unidades indisponíveis', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getEligibleItemsByIds.mockResolvedValueOnce(NETWORK)
    renderSection(service, { initialItemIds: ['item-2'] })

    expect(await screen.findByRole('alert')).toHaveTextContent('A consulta falhou')
    expect(screen.queryByRole('list', { name: 'Unidades indisponíveis' })).toBeNull()
    expect(screen.getByText('Nenhuma unidade selecionada')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Conferir novamente' }))
    expect(await screen.findByText('1 unidade selecionada')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('não deixa revisar enquanto confere as unidades e consulta em lotes de até 100', async () => {
    const service = createService()
    const ids = Array.from({ length: 101 }, (_, index) => `item-${index}`)
    const rows = ids.map((id) => eligible(id, `SKU-${id}`, 1))
    const first = deferred<void>()
    service.getEligibleItemsByIds.mockImplementation(async (_company, batch) => {
      await first.promise
      return { ok: true, data: byIds(batch, rows) }
    })
    renderSection(service, { initialItemIds: ids })

    expect(await screen.findByText('Conferindo as unidades escolhidas...')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revisar reserva' })).toBeDisabled()

    await act(async () => first.resolve())
    expect(await screen.findByText('101 unidades selecionadas')).toBeInTheDocument()
    expect(service.getEligibleItemsByIds.mock.calls.map((call) => call[1].length)).toEqual([100, 1])
    expect(screen.getByRole('button', { name: 'Revisar reserva' })).toBeEnabled()
  })

  it('pagina as unidades em base zero, pelo limite devolvido pelo servidor', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.queryEligibleItems.mockImplementation(async (_company, query) => ({
      ok: true,
      data: {
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        items: [eligible(`item-p${query?.page}`, `SKU-P${query?.page}`)],
        totalCount: 25,
        limit: 10,
        offset: (query?.page ?? 0) * 10,
        hasMore: (query?.page ?? 0) < 2,
      },
    }))
    renderSection(service, { initialView: 'create' })

    expect(await screen.findByText(/Página 1 de 3/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Próxima' }))
    expect(await screen.findByText(/Página 2 de 3/)).toBeInTheDocument()
    expect(service.queryEligibleItems).toHaveBeenLastCalledWith('comp-1', {
      search: undefined,
      page: 1,
      limit: 25,
    })
  })

  it('vindo do Estoque, sugere o preço anunciado como valor combinado e não sobrescreve o que foi digitado', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialItemIds: ['item-1'] })

    const price = await screen.findByLabelText('Valor combinado (R$)')
    await waitFor(() => expect(price).toHaveValue('1.600,00'))

    await user.clear(price)
    await user.type(price, '1.450,00')
    expect(price).toHaveValue('1.450,00')
    // Contato aceita telefone ou e-mail: o teclado de e-mail tem números e @.
    expect(screen.getByLabelText('Contato (opcional)')).toHaveAttribute('inputmode', 'email')
  })

  it('não sobrescreve o valor digitado antes de a consulta do Estoque responder', async () => {
    const user = userEvent.setup()
    const service = createService()
    const gate = deferred<void>()
    service.getEligibleItemsByIds.mockImplementation(async (_company, ids) => {
      await gate.promise
      return { ok: true, data: byIds(ids) }
    })
    renderSection(service, { initialItemIds: ['item-1'] })

    const price = await screen.findByLabelText('Valor combinado (R$)')
    await user.type(price, '900,00')
    await act(async () => gate.resolve())
    expect(await screen.findByText('1 unidade selecionada')).toBeInTheDocument()
    expect(price).toHaveValue('900,00')
  })

  it('vindo do Estoque, deixa o valor combinado vazio quando a unidade não tem preço anunciado', async () => {
    const service = createService()
    const semPreco = eligible()
    service.getEligibleItemsByIds.mockImplementation(async (_company, ids) => ({
      ok: true,
      data: byIds(ids, [{ ...semPreco, item: { ...semPreco.item, listed_price_cents: null } }]),
    }))
    renderSection(service, { initialItemIds: ['item-1'] })

    expect(await screen.findByText('1 unidade selecionada')).toBeInTheDocument()
    expect(screen.getByLabelText('Valor combinado (R$)')).toHaveValue('')
  })
})

describe('NEG-01 · detalhe, recebimento, devolução e encerramento', () => {
  const open = { initialReservationId: 'res-1' }

  it('separa caixa, saldo, unidades e previsões e navega para as origens', async () => {
    const user = userEvent.setup()
    const handlers = {
      onOpenInventoryItem: vi.fn(),
      onOpenAcquisition: vi.fn(),
      onOpenFinance: vi.fn(),
      onDetailBackOverride: vi.fn(),
    }
    renderSection(createService(), {
      ...open,
      ...handlers,
      detailBackLabel: 'Voltar ao estoque',
    })

    expect(await screen.findByText('Entrou no caixa')).toBeInTheDocument()
    expect(screen.getByText('Saldo da reserva')).toBeInTheDocument()
    expect(screen.getByText('Reservado')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Previsões (1)' })).toHaveTextContent(
      'Não movimentam o caixa',
    )

    await user.click(screen.getByRole('button', { name: 'Ver no estoque: SKU-0001' }))
    await user.click(screen.getByRole('button', { name: 'Ver compra: Lote teste' }))
    await user.click(screen.getByRole('button', { name: 'Ver caixa no Financeiro' }))
    await user.click(screen.getByRole('button', { name: 'Voltar ao estoque' }))
    expect(handlers.onOpenInventoryItem).toHaveBeenCalledWith('item-1')
    expect(handlers.onOpenAcquisition).toHaveBeenCalledWith('acq-1')
    expect(handlers.onOpenFinance).toHaveBeenCalled()
    expect(handlers.onDetailBackOverride).toHaveBeenCalled()
  })

  it('registra complemento com a versão revisada e mostra o saldo do servidor', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, open)

    await reviewPayment(user, '1.200,00')
    expect(screen.getByRole('alert')).toHaveTextContent('excede o saldo da reserva')
    expect(screen.getByLabelText('Valor recebido (R$)')).toHaveFocus()
    await user.clear(screen.getByLabelText('Valor recebido (R$)'))
    await user.type(screen.getByLabelText('Valor recebido (R$)'), '300,00{Enter}')
    expect(screen.getByRole('heading', { name: 'Revise antes de confirmar' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Editar dados' }))
    expect(screen.getByLabelText('Valor recebido (R$)')).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Revisar recebimento' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar recebimento' }))

    const done = await screen.findByText(/confirmado com entrada no caixa/)
    expect(done).toHaveTextContent(money('Saldo da reserva: R$ 699,99'))
    expect(service.recordPayment.mock.calls[0]![0]).toMatchObject({
      reservationId: 'res-1',
      expectedVersion: 2,
      amountCents: 30000,
      effectiveDate: '2026-12-11',
      paymentKind: 'complement',
      installmentId: null,
    })
    expect(screen.queryByRole('button', { name: 'Revisar recebimento' })).toBeNull()
    await waitFor(() => expect(service.getReservationDetail).toHaveBeenCalledTimes(2))
  })

  it('devolve a partir de um recebimento específico e respeita o devolvível', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.getReservationDetail.mockResolvedValue({
      ok: true,
      data: detail({
        payments: [
          payment(),
          payment({
            id: 'pay-2',
            paymentKind: 'complement',
            amountCents: cents(30000),
            refundedAmountCents: cents(10000),
            refundableRemainingCents: cents(20000),
            effectiveDate: '2026-12-11',
          }),
        ],
      }),
    })
    renderSection(service, open)

    await user.click(
      await screen.findByRole('button', { name: /Registrar devolução: Complemento/ }),
    )
    await user.type(screen.getByLabelText('Valor devolvido (R$)'), '250,00{Enter}')
    expect(screen.getByRole('alert')).toHaveTextContent('ainda pode ser devolvido')
    await user.click(screen.getByRole('button', { name: 'Valor total' }))
    expect(screen.getByLabelText('Valor devolvido (R$)')).toHaveValue('200,00')
    await user.click(screen.getByRole('button', { name: 'Revisar devolução' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar devolução' }))

    expect(await screen.findByText(/confirmada com saída no caixa/)).toBeInTheDocument()
    expect(service.recordRefund.mock.calls[0]![0]).toMatchObject({
      paymentId: 'pay-2',
      amountCents: 20000,
      expectedVersion: 2,
    })
  })

  it('bloqueia o encerramento com sinal pendente até confirmar a retenção com motivo', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, open)

    await user.click(await screen.findByRole('button', { name: 'Cancelar reserva' }))
    await user.type(screen.getByLabelText('Motivo do encerramento'), 'Desistência{Enter}')
    expect(screen.getByRole('alert')).toHaveTextContent('liberação fica bloqueada')

    await user.click(screen.getByRole('checkbox', { name: /Confirmo a retenção/ }))
    await user.click(screen.getByRole('button', { name: 'Revisar encerramento' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Informe o motivo da retenção')
    expect(screen.getByLabelText('Motivo para ficar com parte do sinal')).toHaveFocus()

    await user.type(screen.getByLabelText('Motivo para ficar com parte do sinal'), 'Combinado com o cliente')
    await user.click(screen.getByRole('button', { name: 'Revisar encerramento' }))
    expect(service.closeReservation).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Confirmar cancelamento' }))

    expect(await screen.findByText(/Reserva cancelada/)).toHaveTextContent(
      'sem novo movimento de caixa',
    )
    expect(service.closeReservation.mock.calls[0]![0]).toMatchObject({
      action: 'cancel',
      reason: 'Desistência',
      retainedAmountCents: 50000,
      retentionReason: 'Combinado com o cliente',
    })
  })

  it('trata a vencida pendente como encerramento explícito, sem retenção quando não há sinal', async () => {
    const user = userEvent.setup()
    const service = createService()
    const zero = 0 as MoneyCents
    service.getReservationDetail.mockResolvedValue({
      ok: true,
      data: detail(
        { payments: [] },
        {
          displayState: 'expired_pending',
          isExpiredPending: true,
          expiresOn: '2026-12-10',
          totalReceivedCents: 0n,
          netReceivedCents: zero,
          unsettledDepositCents: zero,
          depositHandlingStatus: 'none',
        },
      ),
    })
    renderSection(service, open)

    expect(await screen.findByText(/prazo passou/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Registrar recebimento' })).toBeNull()
    expect(screen.getByText(/não movimentou o caixa/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Encerrar reserva vencida' }))
    expect(screen.queryByRole('checkbox', { name: /retenção/ })).toBeNull()
    await user.type(screen.getByLabelText('Motivo do encerramento'), 'Prazo vencido{Enter}')
    await user.click(screen.getByRole('button', { name: 'Confirmar encerramento' }))

    expect(await screen.findByText(/Reserva vencida encerrada/)).toBeInTheDocument()
    expect(service.closeReservation.mock.calls[0]![0]).toMatchObject({
      action: 'expire',
      retainedAmountCents: null,
      retentionReason: null,
    })
  })

  it('após conflito no encerramento, atualiza, mantém o preenchido e pede nova revisão', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.closeReservation.mockResolvedValueOnce({
      ok: false,
      code: 'version_conflict',
      message: 'A reserva mudou desde a última leitura.',
      currentVersion: 3,
    })
    renderSection(service, open)

    await user.click(await screen.findByRole('button', { name: 'Cancelar reserva' }))
    await user.type(screen.getByLabelText('Motivo do encerramento'), 'Desistência')
    await user.click(screen.getByRole('checkbox', { name: /Confirmo a retenção/ }))
    await user.type(screen.getByLabelText('Motivo para ficar com parte do sinal'), 'Combinado')
    await user.click(screen.getByRole('button', { name: 'Revisar encerramento' }))

    // Outra operação devolveu parte do sinal e o prazo passou.
    service.getReservationDetail.mockResolvedValue({
      ok: true,
      data: detail(
        {},
        {
          version: 3,
          displayState: 'expired_pending',
          isExpiredPending: true,
          totalRefundedCents: 20000n,
          netReceivedCents: cents(30000),
          unsettledDepositCents: cents(30000),
        },
      ),
    })
    await user.click(screen.getByRole('button', { name: 'Confirmar cancelamento' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Nada foi gravado')
    expect(await screen.findByText(/O sinal sem tratamento mudou/)).toBeInTheDocument()
    expect(screen.getByLabelText('Motivo do encerramento')).toHaveValue('Desistência')
    const retain = screen.getByRole('checkbox', { name: /Confirmo a retenção de R\$\s300,00/ })
    expect(retain).not.toBeChecked()
    expect(screen.queryByRole('button', { name: /^Confirmar/ })).toBeNull()

    await user.click(retain)
    expect(screen.getByLabelText('Motivo para ficar com parte do sinal')).toHaveValue('Combinado')
    await user.click(screen.getByRole('button', { name: 'Revisar encerramento' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar encerramento' }))

    const [first, second] = service.closeReservation.mock.calls
    expect(second![0]).toMatchObject({
      action: 'expire',
      expectedVersion: 3,
      retainedAmountCents: 30000,
    })
    expect(second![0].idempotencyKey).not.toBe(first![0].idempotencyKey)
  })

  it('exibe totais brutos acima da faixa de number sem arredondar', async () => {
    const service = createService()
    service.getReservationDetail.mockResolvedValue({
      ok: true,
      data: detail(
        {},
        { totalReceivedCents: 9007199254740993n, totalRefundedCents: 9007199254690993n },
      ),
    })
    renderSection(service, open)

    expect(await screen.findByText(money('R$ 90.071.992.547.409,93'))).toBeInTheDocument()
    expect(screen.getByText(money('R$ 90.071.992.546.909,93'))).toBeInTheDocument()
  })

  it('preserva o rascunho e exige nova revisão após conflito de versão', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.recordPayment.mockResolvedValueOnce({
      ok: false,
      code: 'version_conflict',
      message: 'Esta reserva foi atualizada por outra operação.',
    })
    renderSection(service, open)

    await reviewPayment(user)
    await user.click(screen.getByRole('button', { name: 'Confirmar recebimento' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Nada foi gravado')
    expect(storedKey()).toBeUndefined()
    await waitFor(() => expect(service.getReservationDetail).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'Confirmar recebimento' })).toBeNull()
    expect(screen.getByLabelText('Valor recebido (R$)')).toHaveValue('300,00')
  })

  it('mantém a resposta que chega depois de sair da seção', async () => {
    const user = userEvent.setup()
    const service = createService()
    const pending = deferred<typeof NETWORK>()
    service.recordPayment.mockReturnValueOnce(pending.promise)
    const first = renderSection(service, open)
    await reviewPayment(user)
    await user.click(screen.getByRole('button', { name: 'Confirmar recebimento' }))
    first.unmount()

    await act(async () => pending.resolve(NETWORK))
    renderSection(service)

    expect(
      await screen.findByRole('button', { name: 'Reenviar mesmo recebimento' }),
    ).toBeInTheDocument()
    expect(within(pendingPanel()).getByText(money('R$ 300,00'))).toBeInTheDocument()
  })
})

describe('NEG-01 · retomada após recarga', () => {
  it('bloqueia novas operações, sem prévia nem reenvio, até verificar', async () => {
    const user = userEvent.setup()
    seedMarker()
    const service = createService()
    renderSection(service)

    expect(pendingPanel()).toHaveTextContent('Prévia indisponível')
    expect(screen.queryByRole('button', { name: /Reenviar/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Nova reserva' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Abrir reserva da tentativa' }))
    expect(await screen.findByRole('button', { name: 'Registrar recebimento' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar reserva' })).toBeDisabled()

    service.checkCommandResult.mockResolvedValueOnce({
      ok: true,
      data: { status: 'in_progress' },
    })
    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/ainda está em processamento/)).toBeInTheDocument()
    expect(storedKey()).toBe('neg01-pay-antiga')

    service.checkCommandResult.mockResolvedValueOnce({
      ok: true,
      data: {
        status: 'completed',
        commandType: 'record_reservation_payment',
        result: paymentResult({
          companyId: 'comp-1',
          idempotencyKey: 'neg01-pay-antiga',
          reservationId: 'res-1',
          expectedVersion: 2,
          amountCents: cents(30000),
          effectiveDate: '2026-12-11',
        }),
      },
    })
    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/foi recuperado sem duplicação/)).toBeInTheDocument()
    expect(storedKey()).toBeUndefined()
    expect(screen.getByRole('button', { name: 'Registrar recebimento' })).toBeEnabled()
  })

  it('cancela a tentativa e libera novas operações', async () => {
    const user = userEvent.setup()
    seedMarker('create_reservation', 'neg01-create-antiga')
    const service = createService()
    service.abandonCommand.mockResolvedValueOnce(NETWORK)
    renderSection(service)

    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa anterior' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar cancelamento' }))
    expect(await screen.findByText(/Não foi possível confirmar o cancelamento/)).toBeInTheDocument()
    expect(storedKey()).toBe('neg01-create-antiga')

    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa anterior' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar cancelamento' }))
    expect(await screen.findByText(/não poderá mais gravar/)).toBeInTheDocument()
    expect(service.abandonCommand).toHaveBeenLastCalledWith(
      'comp-1',
      'create_reservation',
      'neg01-create-antiga',
    )
    expect(screen.getByRole('button', { name: 'Nova reserva' })).toBeEnabled()
  })
})
