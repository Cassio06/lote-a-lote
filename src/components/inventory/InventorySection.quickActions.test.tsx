Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
  close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
})

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { DEFAULT_INVENTORY_QUERY } from '../../domain/inventory'
import { clearAllPendingPriceChangeMarkers, loadPendingPriceChangeMarker } from '../../inventory/pendingPriceChangeStorage'
import { clearAllPendingTechnicalEventMarkers, loadPendingTechnicalEventMarker } from '../../inventory/pendingTechnicalEventStorage'
import type { InventoryListItem, InventoryPage, InventoryService } from '../../inventory/types'
import { ToastProvider } from '../ui/Toast'
import { InventorySection } from './InventorySection'

function makeItem(id: string, sku: string, status: InventoryListItem['item']['operational_status'], price: number | null): InventoryListItem {
  return {
    item: {
      id,
      company_id: 'comp-1',
      origin_acquisition_id: 'acq-1',
      sku,
      category: 'GPU',
      title: `Placa ${sku}`,
      brand: null,
      model: null,
      serial_number: null,
      condition: 'like_new',
      operational_status: status,
      entry_date: '2026-12-01',
      currency_code: 'BRL',
      allocated_cost_cents: parseMoneyCents(100000),
      listed_price_cents: price === null ? null : parseMoneyCents(price),
      notes: null,
      recorded_by_source: 'user',
      created_by: 'user-1',
      recorded_at: '2026-12-01T10:00:00Z',
      updated_at: '2026-12-01T10:00:00Z',
      version: 3,
    },
    origin: null,
    costState: 'declared',
    isPhysical: true,
    isAvailable: status === 'available',
    ageState: 'known',
    ageDays: 5,
  }
}

const TRIAGE_A = makeItem('i-a', 'TRI-A', 'pending_inspection', null)
const TRIAGE_B = makeItem('i-b', 'TRI-B', 'pending_inspection', null)
const FREE = makeItem('i-c', 'DISP-C', 'available', 150000)
const SOLD = makeItem('i-d', 'VEND-D', 'sold', 90000)

function makePage(items: readonly InventoryListItem[]): InventoryPage {
  const counts = { total: items.length, physical: items.length, available: 1, costMissing: 0, priceMissing: 0, ageUnavailable: 0 }
  return { items, filtered: counts, company: counts, businessDate: '2026-12-11', timezone: 'America/Sao_Paulo', limit: 25, offset: 0, page: 0, pageCount: 1 }
}

function makeService(extra: Partial<InventoryService> = {}) {
  const service: InventoryService = {
    queryInventory: vi.fn(async () => ({ ok: true as const, data: makePage([TRIAGE_A, TRIAGE_B, FREE, SOLD]) })),
    listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
    getItemDetail: vi.fn(),
    changeListedPrice: vi.fn(),
    checkPriceChange: vi.fn(),
    abandonPriceChange: vi.fn(),
    ...extra,
  }
  return service
}

function techResult(itemId: string) {
  return { replayed: false, executionId: 'e', itemId, sku: 's', recordKind: 'inspection' as const } as never
}

function renderSection(service: InventoryService, extra: Record<string, unknown> = {}) {
  const onSellItem = vi.fn()
  const onReserveItem = vi.fn()
  const onSelectItem = vi.fn()
  render(
    <ToastProvider>
    <InventorySection
      userId="user-1"
      companyId="comp-1"
      service={service}
      query={DEFAULT_INVENTORY_QUERY}
      onQueryChange={vi.fn()}
      selectedItemId={null}
      onSelectItem={onSelectItem}
      onOpenAcquisition={vi.fn()}
      onSellItem={onSellItem}
      onReserveItem={onReserveItem}
      onSessionExpired={vi.fn()}
      {...extra}
    />
    </ToastProvider>,
  )
  return { onSellItem, onReserveItem, onSelectItem }
}

describe('InventorySection · ações rápidas na lista', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    clearAllPendingPriceChangeMarkers()
    clearAllPendingTechnicalEventMarkers()
  })

  it('exige motivo para uso próprio e conserva versão, data e chave ao reenviar', async () => {
    const change = vi.fn<NonNullable<InventoryService['changeInventoryStatus']>>()
      .mockResolvedValueOnce({ ok: false, code: 'network', message: 'Resposta pendente.' })
      .mockResolvedValueOnce({ ok: true, data: null })
    renderSection(makeService({ changeInventoryStatus: change }))
    await userEvent.click(await screen.findByRole('button', { name: 'Mudar situação de DISP-C' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Mudar situação' }))
    expect(screen.queryByRole('button', { name: 'Mudar situação de VEND-D' })).not.toBeInTheDocument()
    await userEvent.selectOptions(dialog.getByLabelText('Nova situação'), 'own_use')
    expect(dialog.getByText('Confirmar mudança')).toBeDisabled()
    await userEvent.type(dialog.getByLabelText('Motivo'), 'Bancada própria')
    await userEvent.click(dialog.getByText('Confirmar mudança'))
    expect(await dialog.findByRole('alert')).toHaveTextContent('Resposta pendente.')
    await userEvent.click(dialog.getByText('Reenviar mesma mudança'))
    expect(change).toHaveBeenCalledTimes(2)
    expect(change.mock.calls[1]).toEqual(change.mock.calls[0])
    expect(change.mock.calls[0]?.[0]).toMatchObject({
      companyId: 'comp-1', itemId: 'i-c', expectedVersion: 3, targetStatus: 'own_use',
      businessDate: '2026-12-11', reason: 'Bancada própria',
    })
  })

  it('libera uma unidade em triagem com o mesmo payload de inspeção do registro técnico', async () => {
    const recordTechnicalEvent = vi.fn(async (input: { itemId: string }) => ({ ok: true as const, data: techResult(input.itemId) }))
    const service = makeService({ recordTechnicalEvent })
    renderSection(service)
    await userEvent.click(await screen.findByRole('button', { name: 'Liberar TRI-A' }))
    await waitFor(() => expect(recordTechnicalEvent).toHaveBeenCalledTimes(1))
    expect(recordTechnicalEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 'comp-1',
        itemId: 'i-a',
        expectedVersion: 3,
        recordKind: 'inspection',
        targetStatus: 'available',
        businessDate: '2026-12-11',
        idempotencyKey: expect.stringMatching(/^est03-tech-/),
      }),
    )
    expect(loadPendingTechnicalEventMarker('user-1', 'comp-1')).toBeNull()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Estoque' })).toHaveFocus())
  })

  it('não mostra Liberar quando o serviço não registra eventos técnicos', async () => {
    renderSection(makeService())
    await screen.findByRole('checkbox', { name: 'Selecionar TRI-A' })
    expect(screen.queryByRole('button', { name: /Liberar/ })).not.toBeInTheDocument()
  })

  it('libera em lote, segue após falha e relata o problema; a caixa não abre o detalhe', async () => {
    const recordTechnicalEvent = vi.fn(async (input: { itemId: string }) =>
      input.itemId === 'i-a'
        ? { ok: false as const, code: 'version_conflict' as const, message: 'Unidade mudou.' }
        : { ok: true as const, data: techResult(input.itemId) },
    )
    const { onSelectItem } = renderSection(makeService({ recordTechnicalEvent }))
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Selecionar TRI-A' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Selecionar TRI-B' }))
    expect(onSelectItem).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: /Liberar 2 selecionadas/ }))
    expect(recordTechnicalEvent).not.toHaveBeenCalled()
    const dialog = screen.getByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Liberar' }))
    await waitFor(() => expect(recordTechnicalEvent).toHaveBeenCalledTimes(2))
    expect(await screen.findByText(/1 de 2 liberadas; 1 com problema/)).toBeInTheDocument()
    expect(screen.getByText(/Unidade mudou\./)).toBeInTheDocument()
  })

  it('edita o preço na tabela: Enter salva com changeListedPrice e Esc cancela', async () => {
    const changeListedPrice = vi.fn(async (input: { itemId: string; newListedPriceCents: number }) => ({
      ok: true as const,
      data: { replayed: false, listedPriceCents: input.newListedPriceCents } as never,
    }))
    renderSection(makeService({ changeListedPrice }))
    await userEvent.click(await screen.findByRole('button', { name: 'Alterar preço de DISP-C' }))
    const input = screen.getByLabelText('Novo preço de DISP-C')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByLabelText(/Novo preço/)).not.toBeInTheDocument()
    expect(changeListedPrice).not.toHaveBeenCalled()
    void input

    await userEvent.click(screen.getByRole('button', { name: 'Alterar preço de DISP-C' }))
    const field = screen.getByLabelText('Novo preço de DISP-C')
    await userEvent.clear(field)
    await userEvent.type(field, '1.800,00{Enter}')
    await waitFor(() => expect(changeListedPrice).toHaveBeenCalledTimes(1))
    expect(changeListedPrice).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: 'i-c', expectedVersion: 3, newListedPriceCents: 180000, idempotencyKey: expect.stringMatching(/^est02-price-/) }),
    )
    expect(loadPendingPriceChangeMarker('user-1', 'comp-1')).toBeNull()
  })

  it('não oferece preço nem seleção para unidade que já saiu do estoque', async () => {
    renderSection(makeService())
    await screen.findByText('VEND-D')
    expect(screen.queryByRole('button', { name: 'Alterar preço de VEND-D' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Selecionar VEND-D' })).not.toBeInTheDocument()
  })

  it('aplica um preço único em lote e relata o resultado', async () => {
    const changeListedPrice = vi.fn(async (input: { newListedPriceCents: number }) => ({
      ok: true as const,
      data: { replayed: false, listedPriceCents: input.newListedPriceCents } as never,
    }))
    renderSection(makeService({ changeListedPrice }))
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Selecionar TRI-A' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Selecionar DISP-C' }))
    await userEvent.click(screen.getByRole('button', { name: 'Definir preço (2)' }))
    await userEvent.type(screen.getByLabelText('Preço (R$)'), '2.000,00')
    await userEvent.click(screen.getByRole('button', { name: 'Revisar preço' }))
    expect(changeListedPrice).not.toHaveBeenCalled()
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Aplicar preço' }))
    await waitFor(() => expect(changeListedPrice).toHaveBeenCalledTimes(2))
    expect(changeListedPrice).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'i-a', newListedPriceCents: 200000 }))
    // Lote sem problema: um único toast com o resumo e nenhum relatório na tela.
    expect(await screen.findByText('2 de 2 com preço alterado.')).toBeInTheDocument()
    expect(screen.getAllByText(/2 de 2 com preço alterado/)).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Fechar relatório' })).not.toBeInTheDocument()
  })

  it('liberação com sucesso mostra só o toast, sem faixa repetida na lista', async () => {
    const recordTechnicalEvent = vi.fn(async (input: { itemId: string }) => ({ ok: true as const, data: techResult(input.itemId) }))
    renderSection(makeService({ recordTechnicalEvent }))
    await userEvent.click(await screen.findByRole('button', { name: 'Liberar TRI-A' }))
    expect(await screen.findAllByText(/Liberada e disponível para venda/)).toHaveLength(1)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('liberação recusada aparece só na faixa da lista, não no toast', async () => {
    const recordTechnicalEvent = vi.fn(async () => ({ ok: false as const, code: 'version_conflict' as const, message: 'Unidade mudou.' }))
    renderSection(makeService({ recordTechnicalEvent }))
    await userEvent.click(await screen.findByRole('button', { name: 'Liberar TRI-A' }))
    const alerts = await screen.findAllByRole('alert')
    expect(alerts).toHaveLength(1)
    expect(screen.getAllByText(/Unidade mudou\./)).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Fechar aviso' })).not.toBeInTheDocument()
  })

  it('preço na tabela: mostra R$, Salvar e Cancelar visíveis, salva uma vez e avisa só por toast', async () => {
    const changeListedPrice = vi.fn(async (input: { newListedPriceCents: number }) => ({
      ok: true as const,
      data: { replayed: false, listedPriceCents: input.newListedPriceCents } as never,
    }))
    renderSection(makeService({ changeListedPrice }))
    await userEvent.click(await screen.findByRole('button', { name: 'Alterar preço de DISP-C' }))
    expect(screen.getByText('R$')).toBeInTheDocument()
    const field = screen.getByLabelText('Novo preço de DISP-C')
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByLabelText('Novo preço de DISP-C')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Alterar preço de DISP-C' }))
    const next = screen.getByLabelText('Novo preço de DISP-C')
    expect(next).not.toBe(field)
    await userEvent.clear(next)
    await userEvent.type(next, '1.700,00')
    const save = screen.getByRole('button', { name: 'Salvar' })
    await userEvent.dblClick(save)
    await waitFor(() => expect(changeListedPrice).toHaveBeenCalledTimes(1))
    expect(await screen.findAllByText(/Preço anunciado em R\$ 1\.700,00/)).toHaveLength(1)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('preço recusado fica só no formulário, com a edição aberta', async () => {
    const changeListedPrice = vi.fn(async () => ({ ok: false as const, code: 'version_conflict' as const, message: 'Preço mudou em outra tela.' }))
    renderSection(makeService({ changeListedPrice }))
    await userEvent.click(await screen.findByRole('button', { name: 'Alterar preço de DISP-C' }))
    const f = screen.getByLabelText('Novo preço de DISP-C')
    await userEvent.clear(f)
    await userEvent.type(f, '1.700,00{Enter}')
    expect(await screen.findAllByText(/Preço mudou em outra tela\./)).toHaveLength(1)
    expect(screen.getByLabelText('Novo preço de DISP-C')).toBeInTheDocument()
  })

  it('há uma só parada de teclado para o preço de cada linha', async () => {
    renderSection(makeService())
    await screen.findByRole('button', { name: 'Alterar preço de DISP-C' })
    expect(screen.queryByRole('button', { name: 'Preço de DISP-C' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /preço de DISP-C/i })).toHaveLength(1)
  })

  it('mostra Vender e Reservar só para unidade disponível e chama as props existentes', async () => {
    const { onSellItem, onReserveItem } = renderSection(makeService())
    await userEvent.click(await screen.findByRole('button', { name: 'Vender DISP-C' }))
    await userEvent.click(screen.getByRole('button', { name: 'Reservar DISP-C' }))
    expect(onSellItem).toHaveBeenCalledWith('i-c')
    expect(onReserveItem).toHaveBeenCalledWith('i-c')
    expect(screen.queryByRole('button', { name: 'Vender TRI-A' })).not.toBeInTheDocument()
  })
})
