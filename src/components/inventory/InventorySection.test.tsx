import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents, type AcquisitionRecord, type InventoryItemEventRecord } from '../../domain/contracts'
import { DEFAULT_INVENTORY_QUERY } from '../../domain/inventory'
import {
  clearAllPendingPriceChangeMarkers,
  loadPendingPriceChangeMarker,
} from '../../inventory/pendingPriceChangeStorage'
import type {
  InventoryItemDetail,
  InventoryListItem,
  InventoryPage,
  InventoryQuery,
  InventoryService,
} from '../../inventory/types'
import { InventorySection } from './InventorySection'

const ORIGIN_ACQ: AcquisitionRecord = {
  id: 'acq-1',
  company_id: 'comp-1',
  acquisition_type: 'lot',
  title: 'Lote GPUs Dezembro',
  status: 'open',
  competence_date: '2026-12-01',
  currency_code: 'BRL',
  contracted_amount_cents: parseMoneyCents(400000),
  cost_allocation_method: 'manual',
  cost_allocated_at: '2026-12-01T10:00:00Z',
  notes: null,
  source_system: 'app',
  recorded_by_source: 'user',
  created_by: 'user-1',
  recorded_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
}

function makeListItem(overrides: Partial<InventoryListItem['item']> = {}, extra: Partial<InventoryListItem> = {}): InventoryListItem {
  return {
    item: {
      id: 'item-1',
      company_id: 'comp-1',
      origin_acquisition_id: 'acq-1',
      sku: 'GPU-0001',
      category: 'GPU',
      title: 'RTX 4070 Dual OC',
      brand: 'ASUS',
      model: 'RTX 4070',
      serial_number: 'SN-4070-01',
      condition: 'like_new',
      operational_status: 'available',
      entry_date: '2026-12-01',
      currency_code: 'BRL',
      allocated_cost_cents: parseMoneyCents(200000),
      listed_price_cents: parseMoneyCents(260000),
      notes: 'Testada em bancada',
      recorded_by_source: 'user',
      created_by: 'user-1',
      recorded_at: '2026-12-01T10:00:00Z',
      updated_at: '2026-12-01T10:00:00Z',
      version: 1,
      ...overrides,
    },
    origin: {
      acquisitionId: 'acq-1',
      title: 'Lote GPUs Dezembro',
      acquisitionType: 'lot',
      competenceDate: '2026-12-01',
      contractedAmountCents: parseMoneyCents(400000),
    },
    costState: 'declared',
    isPhysical: true,
    isAvailable: true,
    ageState: 'known',
    ageDays: 10,
    ...extra,
  }
}

function makePage(items: readonly InventoryListItem[], overrides: Partial<InventoryPage> = {}): InventoryPage {
  const physical = items.filter((r) => r.isPhysical).length
  const available = items.filter((r) => r.isAvailable).length
  const costMissing = items.filter((r) => r.item.allocated_cost_cents === null).length
  const priceMissing = items.filter((r) => r.item.listed_price_cents === null).length
  const ageUnavailable = items.filter((r) => r.ageDays === null).length

  return {
    items,
    filtered: {
      total: items.length,
      physical,
      available,
      costMissing,
      priceMissing,
      ageUnavailable,
    },
    company: {
      total: items.length,
      physical,
      available,
      costMissing,
      priceMissing,
      ageUnavailable,
    },
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    limit: 25,
    offset: 0,
    page: 0,
    pageCount: items.length > 0 ? 1 : 0,
    ...overrides,
  }
}

function StatefulInventoryHarness({
  service,
  onOpenAcquisition = vi.fn(),
  onSessionExpired = vi.fn(),
  initialQuery = DEFAULT_INVENTORY_QUERY,
}: {
  readonly service: InventoryService
  readonly onOpenAcquisition?: (id: string) => void
  readonly onSessionExpired?: () => void
  readonly initialQuery?: InventoryQuery
}) {
  const [query, setQuery] = useState<InventoryQuery>(initialQuery)
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)
  const [selectedBanner, setSelectedBanner] = useState<string | null>(null)

  return (
    <InventorySection
      userId="user-1"
      companyId="comp-1"
      service={service}
      query={query}
      onQueryChange={setQuery}
      selectedItemId={selectedItemId}
      selectedItemBanner={selectedBanner}
      onSelectItem={(id, banner) => {
        setSelectedItemId(id)
        setSelectedBanner(banner ?? null)
      }}
      onOpenAcquisition={onOpenAcquisition}
      onSessionExpired={onSessionExpired}
    />
  )
}

describe('InventorySection — consulta, filtros, detalhe e preço anunciado (EST-02)', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    clearAllPendingPriceChangeMarkers()
  })

  it('exibe totais físico e disponível separados, aplica busca/filtros e preserva filtros ao abrir e voltar do detalhe', async () => {
    const user = userEvent.setup()

    const item1 = makeListItem({ id: 'item-1', sku: 'GPU-0001', title: 'RTX 4070 Dual OC' })
    const item2 = makeListItem(
      {
        id: 'item-2',
        sku: 'GPU-0002',
        title: 'RTX 4070 Dual OC',
        operational_status: 'reserved',
        allocated_cost_cents: null,
        listed_price_cents: null,
        entry_date: null,
      },
      {
        costState: 'pending',
        isPhysical: true,
        isAvailable: false,
        ageState: 'no_entry_date',
        ageDays: null,
      },
    )

    const querySpy = vi.fn(async (_companyId: string, query: InventoryQuery) => {
      if (query.search === 'GPU-0002') {
        return {
          ok: true as const,
          data: makePage([item2], {
            company: {
              total: 2,
              physical: 2,
              available: 1,
              costMissing: 1,
              priceMissing: 1,
              ageUnavailable: 1,
            },
          }),
        }
      }
      return { ok: true as const, data: makePage([item1, item2]) }
    })

    const detailSpy = vi.fn(async (): Promise<{ ok: true; data: InventoryItemDetail }> => ({
      ok: true,
      data: {
        row: item2,
        origin: ORIGIN_ACQ,
        events: [],
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
      },
    }))

    const onOpenAcquisition = vi.fn()

    const service: InventoryService = {
      queryInventory: querySpy,
      listOriginOptions: vi.fn(async () => ({
        ok: true as const,
        data: [
          {
            id: 'acq-1',
            title: 'Lote GPUs Dezembro',
            acquisitionType: 'lot' as const,
            competenceDate: '2026-12-01',
          },
        ],
      })),
      getItemDetail: detailSpy,
      changeListedPrice: vi.fn(),
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    render(<StatefulInventoryHarness service={service} onOpenAcquisition={onOpenAcquisition} />)

    expect(await screen.findByText(/Escopo dos totais: estoque completo da empresa/i)).toBeInTheDocument()
    expect(screen.getAllByText('GPU-0001').length).toBeGreaterThan(0)
    expect(screen.getAllByText('GPU-0002').length).toBeGreaterThan(0)

    // Filtra pelo SKU da segunda unidade idêntica
    await user.type(screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i), 'GPU-0002')
    await user.click(screen.getByRole('button', { name: /Aplicar busca e filtros/i }))

    expect(await screen.findByText(/Escopo dos totais: conjunto filtrado/i)).toBeInTheDocument()
    expect(querySpy).toHaveBeenLastCalledWith(
      'comp-1',
      expect.objectContaining({ search: 'GPU-0002', page: 0 }),
    )

    // Abre detalhe do item filtrado e navega para a aquisição de origem
    const detailButtons = screen.getAllByRole('button', {
      name: /Ver detalhe de RTX 4070 Dual OC \(GPU-0002\)/i,
    })
    await user.click(detailButtons[0]!)

    expect(await screen.findByRole('heading', { level: 1, name: 'RTX 4070 Dual OC' })).toBeInTheDocument()
    expect(screen.getByText(/Conta no estoque físico e fica fora do estoque disponível/i)).toBeInTheDocument()
    expect(screen.getByText('Pendente')).toBeInTheDocument()
    expect(screen.getByText('Sem preço')).toBeInTheDocument()
    expect(screen.getByText('Indisponível')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Abrir aquisição de origem/i }))
    expect(onOpenAcquisition).toHaveBeenCalledWith('acq-1')

    // Volta ao estoque e confirma preservação dos filtros ativos
    await user.click(screen.getByRole('button', { name: /Voltar ao estoque/i }))
    expect(await screen.findByText(/Escopo dos totais: conjunto filtrado/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i)).toHaveValue('GPU-0002')
  })

  it('exige revisão antes de confirmar preço anunciado, rejeita entrada inválida e atualiza histórico', async () => {
    const user = userEvent.setup()
    let currentPrice = parseMoneyCents(260000)
    let currentVersion = 1
    const events: InventoryItemEventRecord[] = [
      {
        id: 'evt-acq',
        company_id: 'comp-1',
        item_id: 'item-1',
        acquisition_id: 'acq-1',
        event_type: 'acquired',
        previous_status: null,
        new_status: 'available',
        business_date: '2026-12-01',
        recorded_at: '2026-12-01T10:00:00Z',
        actor_user_id: 'user-1',
        actor_source: 'user',
        command_execution_id: 'cmd-0',
        summary: 'Entrada de aquisição',
        details: {},
      },
    ]

    const changePriceSpy = vi.fn(async (input) => {
      const prev = currentPrice
      currentPrice = input.newListedPriceCents
      currentVersion += 1
      events.unshift({
        id: 'evt-price-1',
        company_id: 'comp-1',
        item_id: 'item-1',
        acquisition_id: 'acq-1',
        event_type: 'adjustment_note',
        previous_status: 'available',
        new_status: 'available',
        business_date: '2026-12-11',
        recorded_at: '2026-12-11T12:00:00Z',
        actor_user_id: 'user-1',
        actor_source: 'user',
        command_execution_id: 'cmd-price-1',
        summary: 'Preço anunciado alterado',
        details: {
          action: 'listed_price_change',
          previous_listed_price_cents: prev,
          new_listed_price_cents: currentPrice,
          previous_version: 1,
          new_version: currentVersion,
        },
      })
      return {
        ok: true as const,
        data: {
          replayed: false,
          executionId: 'cmd-price-1',
          itemId: 'item-1',
          sku: 'GPU-0001',
          previousListedPriceCents: prev,
          listedPriceCents: currentPrice,
          previousVersion: 1,
          version: currentVersion,
          eventId: 'evt-price-1',
          businessDate: '2026-12-11',
          recordedAt: '2026-12-11T12:00:00Z',
        },
      }
    })

    const service: InventoryService = {
      queryInventory: vi.fn(async () => ({
        ok: true as const,
        data: makePage([makeListItem({ listed_price_cents: currentPrice, version: currentVersion })]),
      })),
      listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getItemDetail: vi.fn(async () => ({
        ok: true as const,
        data: {
          row: makeListItem({ listed_price_cents: currentPrice, version: currentVersion }),
          origin: ORIGIN_ACQ,
          events: [...events],
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
        },
      })),
      changeListedPrice: changePriceSpy,
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    render(<StatefulInventoryHarness service={service} />)
    const openBtns = await screen.findAllByRole('button', { name: /Ver detalhe de RTX 4070 Dual OC/i })
    await user.click(openBtns[0]!)

    await user.click(await screen.findByRole('button', { name: /Alterar preço anunciado/i }))
    const input = screen.getByLabelText(/Novo preço anunciado/i)

    // Rejeita preço igual ao atual
    await user.click(screen.getByRole('button', { name: /Revisar alteração/i }))
    expect(screen.getByRole('alert')).toHaveTextContent(/igual ao preço anunciado atual/i)
    expect(changePriceSpy).not.toHaveBeenCalled()

    // Informa zero declarado e passa pela revisão antes de confirmar
    await user.clear(input)
    await user.type(input, '0,00')
    await user.click(screen.getByRole('button', { name: /Revisar alteração/i }))

    expect(
      screen.getByRole('heading', { level: 2, name: /Revisar alteração de preço anunciado/i }),
    ).toBeInTheDocument()
    expect(changePriceSpy).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /Confirmar alteração de preço/i }))

    expect(changePriceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 'comp-1',
        itemId: 'item-1',
        expectedVersion: 1,
        newListedPriceCents: parseMoneyCents(0),
      }),
    )

    expect(await screen.findByRole('status')).toHaveTextContent(/Preço anunciado atualizado/i)
    const historyList = screen.getByRole('list', { name: /Histórico de preço anunciado/i })
    expect(within(historyList).getByText(/2\.600,00/)).toBeInTheDocument()
    expect(within(historyList).getByText(/zero declarado/i)).toBeInTheDocument()
  })

  it('trata conflito de concorrência (version_conflict) e resultado incerto com trava idempotente e reconciliação', async () => {
    const user = userEvent.setup()

    const changePriceSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        code: 'version_conflict' as const,
        currentVersion: 3,
        message: 'Esta unidade foi atualizada em outra operação (versão atual 3).',
      })
      .mockResolvedValueOnce({
        ok: false as const,
        code: 'network' as const,
        message: 'A resposta do servidor foi perdida.',
      })

    const abandonSpy = vi.fn(async () => ({
      ok: true as const,
      data: { outcome: 'abandoned' as const },
    }))

    const service: InventoryService = {
      queryInventory: vi.fn(async () => ({ ok: true as const, data: makePage([makeListItem()]) })),
      listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getItemDetail: vi.fn(async () => ({
        ok: true as const,
        data: {
          row: makeListItem(),
          origin: ORIGIN_ACQ,
          events: [],
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
        },
      })),
      changeListedPrice: changePriceSpy,
      checkPriceChange: vi.fn(async () => ({
        ok: true as const,
        data: { status: 'not_found' as const },
      })),
      abandonPriceChange: abandonSpy,
    }

    render(<StatefulInventoryHarness service={service} />)
    const openBtns = await screen.findAllByRole('button', { name: /Ver detalhe de RTX 4070 Dual OC/i })
    await user.click(openBtns[0]!)

    // 1. Conflito de versão
    await user.click(await screen.findByRole('button', { name: /Alterar preço anunciado/i }))
    await user.clear(screen.getByLabelText(/Novo preço anunciado/i))
    await user.type(screen.getByLabelText(/Novo preço anunciado/i), '2.400,00')
    await user.click(screen.getByRole('button', { name: /Revisar alteração/i }))
    await user.click(screen.getByRole('button', { name: /Confirmar alteração de preço/i }))

    expect(await screen.findByText(/Conflito de concorrência detectado/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Recarregar unidade/i })).toBeInTheDocument()
    expect(loadPendingPriceChangeMarker('user-1', 'comp-1')).toBeNull()

    // 2. Resultado incerto de rede trava edição e grava apenas marcador opaco
    await user.click(screen.getByRole('button', { name: /Confirmar alteração de preço/i }))
    expect(await screen.findByText(/Resultado incerto após perda da resposta/i)).toBeInTheDocument()

    const marker = loadPendingPriceChangeMarker('user-1', 'comp-1')
    expect(marker).not.toBeNull()
    expect(marker?.itemId).toBe('item-1')
    const rawSession = window.sessionStorage.getItem('hm:est02:pending-price-change:user-1:comp-1') ?? ''
    expect(rawSession).not.toContain('240000')
    expect(rawSession).not.toContain('RTX 4070')

    // 3. Cancelamento definitivo no servidor libera a trava
    await user.click(screen.getByRole('button', { name: /Cancelar tentativa anterior no servidor/i }))
    expect(abandonSpy).toHaveBeenCalledTimes(1)
    expect(loadPendingPriceChangeMarker('user-1', 'comp-1')).toBeNull()
    expect(await screen.findByRole('status')).toHaveTextContent(/cancelada definitivamente no servidor/i)
  })

  it('trata estado de erro recuperável e validação de faixas inválidas sem disparar consulta inválida', async () => {
    const user = userEvent.setup()
    const querySpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        code: 'network' as const,
        message: 'Falha temporária de rede.',
      })
      .mockResolvedValueOnce({
        ok: true as const,
        data: makePage([]),
      })

    const service: InventoryService = {
      queryInventory: querySpy,
      listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getItemDetail: vi.fn(),
      changeListedPrice: vi.fn(),
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    render(<StatefulInventoryHarness service={service} />)

    expect(await screen.findByRole('heading', { level: 2, name: /Erro ao consultar o estoque/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Tentar novamente/i }))
    expect(
      await screen.findByRole('heading', { level: 2, name: /Nenhuma unidade cadastrada no estoque/i }),
    ).toBeInTheDocument()

    // Valida faixa invertida (mínimo > máximo)
    await user.selectOptions(screen.getByLabelText(/Idade em estoque/i), 'range')
    await user.type(screen.getByLabelText(/Mínimo \(dias\)/i), '30')
    await user.type(screen.getByLabelText(/Máximo \(dias\)/i), '10')
    await user.click(screen.getByRole('button', { name: /Aplicar busca e filtros/i }))

    expect(screen.getByRole('alert')).toHaveTextContent(/idade mínima não pode ser maior/i)
    expect(querySpy).toHaveBeenCalledTimes(2)
  })
})
