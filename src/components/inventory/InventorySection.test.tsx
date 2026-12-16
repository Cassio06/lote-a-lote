Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
  close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
})

import { useState } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents, type AcquisitionRecord, type InventoryItemEventRecord } from '../../domain/contracts'
import { DEFAULT_INVENTORY_QUERY } from '../../domain/inventory'
import {
  clearAllPendingPriceChangeMarkers,
  loadPendingPriceChangeMarker,
} from '../../inventory/pendingPriceChangeStorage'
import {
  clearAllPendingTechnicalEventMarkers,
  loadPendingTechnicalEventMarker,
} from '../../inventory/pendingTechnicalEventStorage'
import type { ItemCostEntryRecord } from '../../domain/technicalEvents'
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

// Callbacks estáveis: um novo vi.fn() a cada render refaria a consulta da lista.
const noopCallback = () => {}

function StatefulInventoryHarness({
  service,
  onOpenAcquisition = noopCallback,
  onSessionExpired = noopCallback,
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
    clearAllPendingTechnicalEventMarkers()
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

    // A lista abre só com o que está em estoque; o chip permite ver todas.
    expect(await screen.findByText(/Escopo dos totais: conjunto filtrado \(1 filtro ativo\)/i)).toBeInTheDocument()
    expect(querySpy).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ status: 'physical' }))
    await user.click(screen.getByRole('button', { name: 'Mostrar todas, inclusive vendidas' }))
    expect(await screen.findByText(/Escopo dos totais: estoque completo da empresa/i)).toBeInTheDocument()
    expect(querySpy).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ status: 'all' }))
    expect(screen.getAllByText('GPU-0001').length).toBeGreaterThan(0)
    expect(screen.getAllByText('GPU-0002').length).toBeGreaterThan(0)

    // Filtra pelo SKU da segunda unidade idêntica
    await user.type(screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i), 'GPU-0002')
    await user.keyboard('{Enter}')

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
    expect(screen.getAllByText('Indisponível').length).toBeGreaterThanOrEqual(1)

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
    await user.click(screen.getByRole('button', { name: 'Confirmar cancelamento' }))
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
    await user.click(screen.getByRole('button', { name: /^Filtros/ }))
    await user.selectOptions(screen.getByLabelText(/Idade em estoque/i), 'range')
    await user.type(screen.getByLabelText(/Mínimo \(dias\)/i), '30')
    await user.type(screen.getByLabelText(/Máximo \(dias\)/i), '10')
    await user.keyboard('{Enter}')

    expect(screen.getByRole('alert')).toHaveTextContent(/idade mínima não pode ser maior/i)
    expect(querySpy).toHaveBeenCalledTimes(2)
  })

  it('regressão P1 (revisão + versão): exige nova revisão explícita se a unidade mudar após recarregar e preserva reenvio com mesma chave sob erro incerto', async () => {
    const user = userEvent.setup()

    let serverPrice = parseMoneyCents(10000)
    let serverVersion = 1

    const getDetailSpy = vi.fn(async () => ({
      ok: true as const,
      data: {
        row: makeListItem({
          listed_price_cents: serverPrice,
          version: serverVersion,
        }),
        origin: ORIGIN_ACQ,
        events: [],
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
      },
    }))

    const changePriceSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        code: 'network' as const,
        message: 'A resposta do servidor foi perdida.',
      })
      .mockResolvedValueOnce({
        ok: true as const,
        data: {
          replayed: true,
          executionId: 'cmd-replay-1',
          itemId: 'item-1',
          sku: 'GPU-0001',
          previousListedPriceCents: parseMoneyCents(13000),
          listedPriceCents: parseMoneyCents(15000),
          previousVersion: 2,
          version: 3,
          eventId: 'evt-price-replay',
          businessDate: '2026-12-11',
          recordedAt: '2026-12-11T12:15:00Z',
        },
      })

    const service: InventoryService = {
      queryInventory: vi.fn(async () => ({
        ok: true as const,
        data: makePage([makeListItem({ listed_price_cents: serverPrice, version: serverVersion })]),
      })),
      listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getItemDetail: getDetailSpy,
      changeListedPrice: changePriceSpy,
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    render(<StatefulInventoryHarness service={service} />)
    const openBtns = await screen.findAllByRole('button', { name: /Ver detalhe de RTX 4070 Dual OC/i })
    await user.click(openBtns[0]!)

    // Abre revisão de R$ 100 -> R$ 150 na versão 1
    await user.click(await screen.findByRole('button', { name: /Alterar preço anunciado/i }))
    const priceInput = screen.getByLabelText(/Novo preço anunciado/i)
    await user.clear(priceInput)
    await user.type(priceInput, '150,00')
    await user.click(screen.getByRole('button', { name: /Revisar alteração/i }))
    expect(screen.getByText(/versão revisada v1/i)).toBeInTheDocument()

    // Outra sessão grava R$ 130 (versão 2) e o usuário recarrega o detalhe
    serverPrice = parseMoneyCents(13000)
    serverVersion = 2
    await user.click(screen.getByRole('button', { name: /^Recarregar$/i }))

    // Revisão antiga fica bloqueada e exige nova revisão explícita (nunca sobrescreve com v2!)
    expect(await screen.findByText(/Revisão desatualizada — nova conferência obrigatória/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Confirmar alteração de preço/i })).toBeDisabled()
    expect(changePriceSpy).not.toHaveBeenCalled()

    // Usuário revisa novamente sobre v2 (R$ 130 -> R$ 150) e confirma
    await user.click(screen.getByRole('button', { name: /Revisar novamente com os dados atuais/i }))
    await user.click(screen.getByRole('button', { name: /Revisar alteração/i }))
    expect(screen.getByText(/versão revisada v2/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Confirmar alteração de preço/i })).toBeEnabled()

    // 1ª confirmação sofre falha de rede incerta -> trava o payload/chave original (v2)
    await user.click(screen.getByRole('button', { name: /Confirmar alteração de preço/i }))
    expect(await screen.findByText(/Resultado incerto após perda da resposta/i)).toBeInTheDocument()
    const firstCallPayload = changePriceSpy.mock.calls[0]?.[0]
    expect(firstCallPayload).toMatchObject({
      expectedVersion: 2,
      newListedPriceCents: parseMoneyCents(15000),
    })

    // Mesmo se a tela recarregar mostrando v3, o reenvio preserva exatamente a chave e payload originais (v2)
    serverPrice = parseMoneyCents(15000)
    serverVersion = 3
    await user.click(screen.getByRole('button', { name: /^Recarregar$/i }))
    const retryBtn = await screen.findByRole('button', { name: /Reenviar mesma confirmação/i })
    expect(retryBtn).toBeEnabled()
    await user.click(retryBtn)

    expect(changePriceSpy).toHaveBeenCalledTimes(2)
    expect(changePriceSpy.mock.calls[1]?.[0]).toEqual(firstCallPayload)
    expect(await screen.findByRole('status')).toHaveTextContent(/reaproveitada sem duplicar eventos/i)
  })

  it('regressão P1 (limpar filtros): não entra em carregamento órfão na consulta padrão, limpa filtro ativo e recupera estado de erro', async () => {
    const user = userEvent.setup()
    let failNext = false
    const item = makeListItem()

    const querySpy = vi.fn(async (_companyId: string, query: InventoryQuery) => {
      if (failNext) {
        failNext = false
        return {
          ok: false as const,
          code: 'network' as const,
          message: 'Erro temporário na consulta.',
        }
      }
      if (query.search === 'NAO-EXISTE') {
        return {
          ok: true as const,
          data: makePage([], {
            company: {
              total: 1,
              physical: 1,
              available: 1,
              costMissing: 0,
              priceMissing: 0,
              ageUnavailable: 0,
            },
          }),
        }
      }
      return { ok: true as const, data: makePage([item]) }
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

    // 1. Primeira abertura sem filtros mantém o resultado visível
    expect(await screen.findAllByText('GPU-0001')).not.toHaveLength(0)
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(querySpy).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ status: 'physical' }))

    // Só o chip de "em estoque" está ativo; ao abrir não há outro filtro.
    expect(screen.getAllByRole('button', { name: /Mostrar todas, inclusive vendidas/ })).toHaveLength(1)
    expect(screen.queryByText(/Carregando estoque/i)).not.toBeInTheDocument()
    expect(screen.getAllByText('GPU-0001').length).toBeGreaterThan(0)
    expect(querySpy).toHaveBeenCalledTimes(1)

    // 2. Limpeza após filtro aplicado volta à lista padrão concluindo o carregamento
    await user.type(screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i), 'NAO-EXISTE')
    await user.keyboard('{Enter}')
    expect(await screen.findByText(/Nenhuma unidade encontrada com os filtros atuais/i)).toBeInTheDocument()

    const clearButtons = screen.getAllByRole('button', { name: /Limpar filtros/i })
    await user.click(clearButtons[0]!)
    expect(await screen.findAllByText('GPU-0001')).not.toHaveLength(0)

    // 3. Recuperação a partir de erro na consulta padrão via ação de recuperação
    failNext = true
    await user.click(screen.getByRole('button', { name: /Atualizar/i }))
    expect(await screen.findByText(/Erro ao consultar o estoque/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Tentar novamente/i }))
    expect(await screen.findAllByText('GPU-0001')).not.toHaveLength(0)
    expect(screen.queryByText(/Erro ao consultar o estoque/i)).not.toBeInTheDocument()
  })

  it('EST-03 (CA-04): registra limpeza com custo direto de R$ 50 sobre base de R$ 600, preserva custo atribuído e exibe total R$ 650', async () => {
    const user = userEvent.setup()
    let currentVersion = 1
    let currentStatus: 'pending_inspection' | 'available' = 'pending_inspection'
    let directCost: ReturnType<typeof parseMoneyCents> | null = null
    let totalCost = parseMoneyCents(60000)
    const events: InventoryItemEventRecord[] = []
    const costEntries: ItemCostEntryRecord[] = []

    const recordTechnicalSpy = vi.fn(async (input) => {
      currentVersion += 1
      currentStatus = (input.targetStatus ?? currentStatus) as 'pending_inspection' | 'available'
      if (input.directCostCents !== null && input.directCostCents !== undefined) {
        directCost = parseMoneyCents((directCost ?? 0) + input.directCostCents)
        totalCost = parseMoneyCents(60000 + directCost)
        costEntries.unshift({
          id: 'ce-1',
          company_id: 'comp-1',
          item_id: 'item-1',
          source_event_id: 'evt-tech-1',
          cost_origin: 'pre_sale_maintenance',
          currency_code: 'BRL',
          amount_cents: input.directCostCents,
          business_date: input.businessDate,
          description: input.costDescription ?? input.summary,
          actor_user_id: 'user-1',
          actor_source: 'user',
          command_execution_id: 'cmd-tech-1',
          recorded_at: '2026-12-11T12:00:00Z',
        })
      }
      events.unshift({
        id: 'evt-tech-1',
        company_id: 'comp-1',
        item_id: 'item-1',
        acquisition_id: 'acq-1',
        event_type: 'maintenance_completed',
        previous_status: 'pending_inspection',
        new_status: currentStatus,
        business_date: input.businessDate,
        recorded_at: '2026-12-11T12:00:00Z',
        actor_user_id: 'user-1',
        actor_source: 'user',
        command_execution_id: 'cmd-tech-1',
        summary: input.summary,
        details: {
          ...(input.details ?? {}),
          kind: input.recordKind,
          direct_cost_cents: input.directCostCents ?? null,
          cost_entry_id: 'ce-1',
        },
      })
      return {
        ok: true as const,
        data: {
          replayed: false,
          executionId: 'cmd-tech-1',
          itemId: 'item-1',
          sku: 'GPU-0001',
          recordKind: input.recordKind,
          eventType: 'maintenance_completed' as const,
          eventId: 'evt-tech-1',
          costEntryId: 'ce-1',
          directCostCents: input.directCostCents ?? null,
          allocatedCostCents: parseMoneyCents(60000),
          directCostTotalCents: directCost,
          totalCostCents: totalCost,
          previousStatus: 'pending_inspection' as const,
          newStatus: currentStatus,
          previousCondition: 'used' as const,
          newCondition: 'used' as const,
          previousVersion: 1,
          version: currentVersion,
          businessDate: input.businessDate,
          recordedAt: '2026-12-11T12:00:00Z',
        },
      }
    })

    const service: InventoryService = {
      queryInventory: vi.fn(async () => ({
        ok: true as const,
        data: makePage([
          makeListItem(
            {
              allocated_cost_cents: parseMoneyCents(60000),
              operational_status: currentStatus,
              condition: 'used',
              version: currentVersion,
            },
            {
              directCostCents: directCost,
              directCostEntryCount: costEntries.length,
              totalCostCents: totalCost,
              isAvailable: currentStatus === 'available',
            },
          ),
        ]),
      })),
      listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getItemDetail: vi.fn(async () => ({
        ok: true as const,
        data: {
          row: makeListItem(
            {
              allocated_cost_cents: parseMoneyCents(60000),
              operational_status: currentStatus,
              condition: 'used',
              version: currentVersion,
            },
            {
              directCostCents: directCost,
              directCostEntryCount: costEntries.length,
              totalCostCents: totalCost,
              isAvailable: currentStatus === 'available',
            },
          ),
          origin: ORIGIN_ACQ,
          events: [...events],
          costEntries: [...costEntries],
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
        },
      })),
      changeListedPrice: vi.fn(),
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
      recordTechnicalEvent: recordTechnicalSpy,
      checkTechnicalEvent: vi.fn(),
      abandonTechnicalEvent: vi.fn(),
    }

    render(<StatefulInventoryHarness service={service} />)
    const openBtns = await screen.findAllByRole('button', { name: /Ver detalhe de RTX 4070 Dual OC/i })
    await user.click(openBtns[0]!)

    await user.click(await screen.findByRole('button', { name: /Inspeção \/ manutenção/i }))
    await user.selectOptions(screen.getByLabelText(/Tipo de registro/i), 'maintenance_complete')
    await user.type(
      screen.getByLabelText(/Resumo da ocorrência ou serviço/i),
      'Abertura física, limpeza e pasta térmica',
    )
    await user.selectOptions(screen.getByLabelText(/Abertura física/i), 'yes')
    await user.type(screen.getByLabelText(/Motivo da abertura/i), 'Troca de pasta térmica')
    await user.type(screen.getByLabelText(/Valor do teste ou reparo pré-venda/i), '50,00')

    await user.click(screen.getByRole('button', { name: /Revisar registro/i }))
    expect(screen.getByText(/Total após confirmar: R\$\s*650,00/i)).toBeInTheDocument()
    expect(recordTechnicalSpy).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /Confirmar registro/i }))
    expect(recordTechnicalSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersion: 1,
        recordKind: 'maintenance_complete',
        targetStatus: 'available',
        directCostCents: parseMoneyCents(5000),
      }),
    )

    expect(await screen.findByRole('status')).toHaveTextContent(/50,00/)
    expect(screen.getByText(/Compra R\$\s*600,00 \+ diretos R\$\s*50,00/i)).toBeInTheDocument()
    expect(screen.getByRole('list', { name: /Custos diretos pré-venda/i })).toHaveTextContent(
      /Abertura física, limpeza e pasta térmica/i,
    )
  })

  it('EST-03: protege revisão contra recarga concorrente e grava apenas marcador opaco sob resultado incerto', async () => {
    const user = userEvent.setup()
    let serverVersion = 1

    const recordSpy = vi.fn().mockResolvedValueOnce({
      ok: false as const,
      code: 'network' as const,
      message: 'Conexão perdida ao gravar evento técnico.',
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
          row: makeListItem({ version: serverVersion }),
          origin: ORIGIN_ACQ,
          events: [],
          costEntries: [],
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
        },
      })),
      changeListedPrice: vi.fn(),
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
      recordTechnicalEvent: recordSpy,
      checkTechnicalEvent: vi.fn(async () => ({
        ok: true as const,
        data: { status: 'not_found' as const },
      })),
      abandonTechnicalEvent: abandonSpy,
    }

    render(<StatefulInventoryHarness service={service} />)
    const openBtns = await screen.findAllByRole('button', { name: /Ver detalhe de RTX 4070 Dual OC/i })
    await user.click(openBtns[0]!)

    await user.click(await screen.findByRole('button', { name: /Inspeção \/ manutenção/i }))
    await user.type(screen.getByLabelText(/Resumo da ocorrência ou serviço/i), 'Inspeção inicial GPU')
    await user.click(screen.getByRole('button', { name: /Revisar registro/i }))

    // Outra sessão altera versão e usuário recarrega: confirmação fica bloqueada até nova revisão
    serverVersion = 2
    await user.click(screen.getByRole('button', { name: /^Recarregar$/i }))
    expect(await screen.findByText(/Revisão desatualizada — nova conferência obrigatória/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Confirmar registro/i })).toBeDisabled()

    // Revisa novamente sobre v2 e sofre erro incerto -> trava e grava marcador opaco sem dados de negócio
    await user.click(screen.getByRole('button', { name: /Revisar novamente com os dados atuais/i }))
    await user.click(screen.getByRole('button', { name: /Revisar registro/i }))
    await user.click(screen.getByRole('button', { name: /Confirmar registro/i }))

    expect(await screen.findByText(/Resultado incerto após perda da resposta/i)).toBeInTheDocument()
    const marker = loadPendingTechnicalEventMarker('user-1', 'comp-1')
    expect(marker?.itemId).toBe('item-1')
    const rawStorage =
      window.sessionStorage.getItem('hm:est03:pending-technical-event:user-1:comp-1') ?? ''
    expect(rawStorage).not.toContain('Inspeção inicial GPU')

    await user.click(screen.getByRole('button', { name: /Cancelar tentativa anterior no servidor/i }))
    await user.click(screen.getByRole('button', { name: 'Confirmar cancelamento' }))
    expect(abandonSpy).toHaveBeenCalledTimes(1)
    expect(loadPendingTechnicalEventMarker('user-1', 'comp-1')).toBeNull()
  })
})

describe('InventorySection — CA-17: reconsulta ao voltar ao foco ou reconectar, pendência e isolamento', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    clearAllPendingPriceChangeMarkers()
    clearAllPendingTechnicalEventMarkers()
  })

  it('reconsulta a lista ao voltar ao foco, visibilidade e online preservando filtro aplicado e rascunho sem repetir gravações', async () => {
    const user = userEvent.setup()
    let currentPrice = 260000

    const querySpy = vi.fn(async (_companyId: string, query: InventoryQuery) => ({
      ok: true as const,
      data: makePage([
        makeListItem({
          listed_price_cents: parseMoneyCents(currentPrice),
          version: currentPrice === 260000 ? 1 : 2,
        }),
      ]),
      query,
    }))
    const changePriceSpy = vi.fn()
    const service: InventoryService = {
      queryInventory: vi.fn(async (companyId, query) => {
        const res = await querySpy(companyId, query)
        return { ok: true as const, data: res.data }
      }),
      listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getItemDetail: vi.fn(),
      changeListedPrice: changePriceSpy,
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    render(<StatefulInventoryHarness service={service} />)
    expect((await screen.findAllByText(/R\$\s*2\.600,00/)).length).toBeGreaterThan(0)

    // Aplica filtro ativo e digita rascunho não aplicado na busca.
    const searchInput = screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i)
    await user.type(searchInput, 'GPU-0001')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(querySpy).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ search: 'GPU-0001' })))
    await user.type(searchInput, ' rascunho')
    expect(searchInput).toHaveValue('GPU-0001 rascunho')

    // Outra sessão altera o preço; retorno ao foco reconsulta com o filtro aplicado e preserva o rascunho.
    currentPrice = 285000
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect((await screen.findAllByText(/R\$\s*2\.850,00/)).length).toBeGreaterThan(0)
    expect(querySpy).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ search: 'GPU-0001' }))
    expect(searchInput).toHaveValue('GPU-0001 rascunho')

    // Aba oculta não consulta; ao voltar visível, reconsulta.
    const callsBeforeHidden = querySpy.mock.calls.length
    currentPrice = 299000
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
    })
    expect(querySpy).toHaveBeenCalledTimes(callsBeforeHidden)

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    act(() => {
      // Rajada do mesmo retorno (visibilidade + foco + online) deve coalescer em uma única leitura.
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('online'))
    })
    expect((await screen.findAllByText(/R\$\s*2\.990,00/)).length).toBeGreaterThan(0)
    expect(querySpy).toHaveBeenCalledTimes(callsBeforeHidden + 1)

    // Desconexão seguida de reconexão (offline -> online) inicia novo retorno e reconsulta.
    currentPrice = 310000
    act(() => {
      window.dispatchEvent(new Event('offline'))
      window.dispatchEvent(new Event('online'))
    })
    expect((await screen.findAllByText(/R\$\s*3\.100,00/)).length).toBeGreaterThan(0)
    expect(querySpy).toHaveBeenCalledTimes(callsBeforeHidden + 2)
    expect(changePriceSpy).not.toHaveBeenCalled()
  })

  it('reconsulta a ficha do item ao reconectar/voltar ao foco, preserva rascunho de revisão e não repete gravação', async () => {
    const user = userEvent.setup()
    let serverPrice = 260000
    let serverVersion = 1

    const detailSpy = vi.fn(async () => ({
      ok: true as const,
      data: {
        row: makeListItem({
          listed_price_cents: parseMoneyCents(serverPrice),
          version: serverVersion,
        }),
        origin: ORIGIN_ACQ,
        events: [],
        costEntries: [],
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
      },
    }))
    const changePriceSpy = vi.fn()
    const service: InventoryService = {
      queryInventory: vi.fn(async () => ({ ok: true as const, data: makePage([makeListItem()]) })),
      listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getItemDetail: detailSpy,
      changeListedPrice: changePriceSpy,
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    render(<StatefulInventoryHarness service={service} />)
    const openBtns = await screen.findAllByRole('button', { name: /Ver detalhe de RTX 4070 Dual OC/i })
    await user.click(openBtns[0]!)
    expect(await screen.findByText(/R\$\s*2\.600,00/)).toBeInTheDocument()

    // Abre revisão de preço sobre v1 sem confirmar.
    await user.click(screen.getByRole('button', { name: /Alterar preço anunciado/i }))
    const priceField = screen.getByLabelText(/Novo preço anunciado/i)
    await user.clear(priceField)
    await user.type(priceField, '2750,00')
    await user.click(screen.getByRole('button', { name: /Revisar alteração/i }))
    expect(screen.getByRole('button', { name: /Confirmar alteração de preço/i })).toBeEnabled()

    // Sessão desktop atualiza preço para R$ 2.890,00 (v2); sessão móvel volta online.
    serverPrice = 289000
    serverVersion = 2
    act(() => {
      window.dispatchEvent(new Event('online'))
    })

    expect((await screen.findAllByText(/R\$\s*2\.890,00/)).length).toBeGreaterThan(0)
    // Rascunho não é destruído, mas a confirmação antiga fica sinalizada e bloqueada até nova revisão.
    expect(screen.getByText(/Revisão desatualizada — nova conferência obrigatória/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Confirmar alteração de preço/i })).toBeDisabled()
    expect(changePriceSpy).not.toHaveBeenCalled()
  })

  it('na ficha do item, segura a resposta antiga em voo, executa uma única releitura subsequente sem paralelismo e rejeita payload de outra empresa', async () => {
    const buildDetail = (
      overrides?: Parameters<typeof makeListItem>[0],
    ): InventoryItemDetail => ({
      row: makeListItem(overrides),
      origin: ORIGIN_ACQ,
      events: [],
      costEntries: [],
      businessDate: '2026-12-11',
      timezone: 'America/Sao_Paulo',
    })

    let resolveFirst!: (value: { ok: true; data: InventoryItemDetail }) => void
    let resolveSecond!: (value: { ok: true; data: InventoryItemDetail }) => void
    let callCount = 0
    let activeCalls = 0
    let maxConcurrentCalls = 0

    const detailSpy = vi.fn(() => {
      callCount += 1
      activeCalls += 1
      maxConcurrentCalls = Math.max(maxConcurrentCalls, activeCalls)
      const currentCall = callCount
      const finish = <T,>(promise: Promise<T>) =>
        promise.finally(() => {
          activeCalls -= 1
        })

      if (currentCall === 1) {
        return finish(
          new Promise<{ ok: true; data: InventoryItemDetail }>((resolve) => {
            resolveFirst = resolve
          }),
        )
      }
      if (currentCall === 2) {
        return finish(
          new Promise<{ ok: true; data: InventoryItemDetail }>((resolve) => {
            resolveSecond = resolve
          }),
        )
      }
      return finish(
        Promise.resolve({
          ok: true as const,
          data: buildDetail({
            id: 'item-1',
            company_id: 'comp-estranha',
            listed_price_cents: parseMoneyCents(999900),
            version: 9,
          }),
        }),
      )
    })

    const service: InventoryService = {
      queryInventory: vi.fn(async () => ({ ok: true as const, data: makePage([makeListItem()]) })),
      listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getItemDetail: detailSpy,
      changeListedPrice: vi.fn(),
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    render(
      <InventorySection
        userId="user-a"
        companyId="comp-1"
        service={service}
        query={DEFAULT_INVENTORY_QUERY}
        onQueryChange={vi.fn()}
        selectedItemId="item-1"
        onSelectItem={vi.fn()}
        onOpenAcquisition={vi.fn()}
        onSessionExpired={vi.fn()}
      />,
    )

    await waitFor(() => expect(detailSpy).toHaveBeenCalledTimes(1))

    // Consulta inicial #1 já capturou v1 (R$ 2.600,00) e tem a resposta segurada;
    // rajada de foco/visibilidade/online com ela pendente NÃO dispara consulta paralela.
    act(() => {
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
    })
    expect(detailSpy).toHaveBeenCalledTimes(1)
    expect(maxConcurrentCalls).toBe(1)

    // Resposta antiga #1 finalmente chega com R$ 2.600,00 (v1): dispara exatamente 1 releitura subsequente (#2).
    await act(async () => {
      resolveFirst({
        ok: true,
        data: buildDetail({ listed_price_cents: parseMoneyCents(260000), version: 1 }),
      })
    })
    await waitFor(() => expect(detailSpy).toHaveBeenCalledTimes(2))
    expect(maxConcurrentCalls).toBe(1)

    // Eventos do mesmo retorno enquanto #2 está em voo coalescem sem agendar #3.
    act(() => {
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('online'))
    })
    expect(detailSpy).toHaveBeenCalledTimes(2)

    // Resposta #2 entrega o preço atualizado R$ 2.950,00 (v2) e não dispara #3.
    await act(async () => {
      resolveSecond({
        ok: true,
        data: buildDetail({ listed_price_cents: parseMoneyCents(295000), version: 2 }),
      })
    })
    expect(await screen.findByText(/R\$\s*2\.950,00/)).toBeInTheDocument()
    expect(detailSpy).toHaveBeenCalledTimes(2)
    expect(maxConcurrentCalls).toBe(1)

    // Novo retorno real (offline -> online) com payload de empresa divergente é rejeitado explicitamente e nunca renderizado.
    act(() => {
      window.dispatchEvent(new Event('offline'))
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => expect(detailSpy).toHaveBeenCalledTimes(3))
    expect(
      await screen.findByText(/O detalhe recebido não pertence ao item ou à empresa ativa e foi descartado/i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/R\$\s*9\.999,00/)).not.toBeInTheDocument()
  })

  it('na lista de estoque, segura a resposta antiga em voo, executa uma única releitura subsequente após foco/reconexão e nunca dispara duas consultas em paralelo', async () => {
    let resolveFirst!: (value: { ok: true; data: InventoryPage }) => void
    let resolveSecond!: (value: { ok: true; data: InventoryPage }) => void
    let callCount = 0
    let activeCalls = 0
    let maxConcurrentCalls = 0

    const querySpy = vi.fn(() => {
      callCount += 1
      activeCalls += 1
      maxConcurrentCalls = Math.max(maxConcurrentCalls, activeCalls)
      const currentCall = callCount
      const finish = <T,>(promise: Promise<T>) =>
        promise.finally(() => {
          activeCalls -= 1
        })

      if (currentCall === 1) {
        return finish(
          new Promise<{ ok: true; data: InventoryPage }>((resolve) => {
            resolveFirst = resolve
          }),
        )
      }
      return finish(
        new Promise<{ ok: true; data: InventoryPage }>((resolve) => {
          resolveSecond = resolve
        }),
      )
    })

    const changePriceSpy = vi.fn()
    const service: InventoryService = {
      queryInventory: querySpy,
      listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getItemDetail: vi.fn(),
      changeListedPrice: changePriceSpy,
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    render(<StatefulInventoryHarness service={service} />)
    await waitFor(() => expect(querySpy).toHaveBeenCalledTimes(1))

    // Leitura #1 está em voo com resposta antiga (R$ 2.100,00) segurada enquanto desktop edita;
    // múltiplos eventos de retorno não disparam leitura paralela.
    act(() => {
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
    })
    expect(querySpy).toHaveBeenCalledTimes(1)
    expect(maxConcurrentCalls).toBe(1)

    // Ao entregar a resposta antiga (R$ 2.100,00), agenda exatamente uma releitura final (#2).
    await act(async () => {
      resolveFirst({
        ok: true,
        data: makePage([makeListItem({ listed_price_cents: parseMoneyCents(210000), version: 1 })]),
      })
    })
    await waitFor(() => expect(querySpy).toHaveBeenCalledTimes(2))
    expect(maxConcurrentCalls).toBe(1)

    // Resposta #2 entrega o preço novo (R$ 2.890,00) e não dispara #3.
    await act(async () => {
      resolveSecond({
        ok: true,
        data: makePage([makeListItem({ listed_price_cents: parseMoneyCents(289000), version: 2 })]),
      })
    })
    expect((await screen.findAllByText(/R\$\s*2\.890,00/)).length).toBeGreaterThan(0)
    expect(screen.queryByText(/R\$\s*2\.100,00/)).not.toBeInTheDocument()
    expect(querySpy).toHaveBeenCalledTimes(2)
    expect(maxConcurrentCalls).toBe(1)

    // Rajada do mesmo retorno logo após concluir #2 coalesçe sem nova consulta nem mutação.
    act(() => {
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
    })
    expect(querySpy).toHaveBeenCalledTimes(2)
    expect(changePriceSpy).not.toHaveBeenCalled()
  })

  it('não dispara consulta duplicada quando já há leitura pendente e descarta resposta tardia de consulta anterior', async () => {
    const user = userEvent.setup()
    let resolveFirst!: (value: { ok: true; data: InventoryPage }) => void
    let resolveSecond!: (value: { ok: true; data: InventoryPage }) => void
    let callCount = 0

    const querySpy = vi.fn(() => {
      callCount += 1
      if (callCount === 1) {
        return new Promise<{ ok: true; data: InventoryPage }>((resolve) => {
          resolveFirst = resolve
        })
      }
      return new Promise<{ ok: true; data: InventoryPage }>((resolve) => {
        resolveSecond = resolve
      })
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
    await waitFor(() => expect(querySpy).toHaveBeenCalledTimes(1))

    // Consulta #1 ainda pendente: eventos de foco, visibilidade e online não duplicam leitura.
    act(() => {
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
    })
    expect(querySpy).toHaveBeenCalledTimes(1)

    // Novo filtro inicia consulta #2; resposta #2 chega antes da #1 (tardia).
    await user.type(screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i), 'GPU-0002')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(querySpy).toHaveBeenCalledTimes(2))

    await act(async () => {
      resolveSecond({
        ok: true,
        data: makePage([makeListItem({ id: 'item-2', sku: 'GPU-0002', listed_price_cents: parseMoneyCents(340000) })]),
      })
    })
    expect((await screen.findAllByText(/R\$\s*3\.400,00/)).length).toBeGreaterThan(0)

    // Resposta tardia da consulta #1 com preço antigo deve ser descartada.
    await act(async () => {
      resolveFirst({
        ok: true,
        data: makePage([makeListItem({ id: 'item-1', sku: 'GPU-0001', listed_price_cents: parseMoneyCents(111100) })]),
      })
    })
    expect(screen.getAllByText(/R\$\s*3\.400,00/).length).toBeGreaterThan(0)
    expect(screen.queryByText(/R\$\s*1\.111,00/)).not.toBeInTheDocument()
  })

  it('isola escopo usuário/empresa ao trocar contexto e descarta resposta tardia ou de outra empresa', async () => {
    let resolveComp1Late!: (value: { ok: true; data: InventoryPage }) => void
    const querySpy = vi.fn((companyId: string) => {
      if (companyId === 'comp-1' && querySpy.mock.calls.length === 2) {
        return new Promise<{ ok: true; data: InventoryPage }>((resolve) => {
          resolveComp1Late = resolve
        })
      }
      if (companyId === 'comp-2') {
        return Promise.resolve({
          ok: true as const,
          data: makePage([
            makeListItem({
              id: 'item-comp2',
              company_id: 'comp-2',
              sku: 'CPU-0002',
              title: 'Ryzen 7 Empresa B',
              listed_price_cents: parseMoneyCents(180000),
            }),
          ]),
        })
      }
      return Promise.resolve({
        ok: true as const,
        data: makePage([
          makeListItem({
            id: 'item-comp1',
            company_id: 'comp-1',
            sku: 'GPU-0001',
            title: 'RTX Empresa A',
            listed_price_cents: parseMoneyCents(260000),
          }),
        ]),
      })
    })

    const service: InventoryService = {
      queryInventory: querySpy,
      listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getItemDetail: vi.fn(),
      changeListedPrice: vi.fn(),
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    const { rerender } = render(
      <InventorySection
        userId="user-a"
        companyId="comp-1"
        service={service}
        query={DEFAULT_INVENTORY_QUERY}
        onQueryChange={vi.fn()}
        selectedItemId={null}
        onSelectItem={vi.fn()}
        onOpenAcquisition={vi.fn()}
        onSessionExpired={vi.fn()}
      />,
    )

    expect((await screen.findAllByText('RTX Empresa A')).length).toBeGreaterThan(0)

    // Dispara reconsulta pendente em comp-1 + recuperação adicional enfileirada (após blur)
    // e troca imediatamente para user-b / comp-2: o marcador pendente de comp-1 deve ser invalidado no fim do escopo.
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(querySpy).toHaveBeenCalledTimes(2))
    act(() => {
      window.dispatchEvent(new Event('blur'))
      window.dispatchEvent(new Event('focus'))
    })

    rerender(
      <InventorySection
        userId="user-b"
        companyId="comp-2"
        service={service}
        query={DEFAULT_INVENTORY_QUERY}
        onQueryChange={vi.fn()}
        selectedItemId={null}
        onSelectItem={vi.fn()}
        onOpenAcquisition={vi.fn()}
        onSessionExpired={vi.fn()}
      />,
    )

    expect((await screen.findAllByText('Ryzen 7 Empresa B')).length).toBeGreaterThan(0)
    expect(screen.queryByText('RTX Empresa A')).not.toBeInTheDocument()
    // Apenas 1 consulta inicial para comp-2 (nenhuma releitura pendente herdada de comp-1).
    expect(querySpy).toHaveBeenCalledTimes(3)

    // Resposta tardia de comp-1 não contamina comp-2 nem aciona releitura.
    await act(async () => {
      resolveComp1Late({
        ok: true,
        data: makePage([makeListItem({ company_id: 'comp-1', title: 'RTX Tardia Empresa A' })]),
      })
    })
    expect(screen.getAllByText('Ryzen 7 Empresa B').length).toBeGreaterThan(0)
    expect(screen.queryByText('RTX Tardia Empresa A')).not.toBeInTheDocument()
    expect(querySpy).toHaveBeenCalledTimes(3)

    // Foco após troca de escopo consulta exclusivamente comp-2 (a janela de comp-1 foi invalidada).
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(querySpy).toHaveBeenCalledTimes(4))
    // A abertura sem filtro mostra só o que está em estoque (o pai deste teste não confirma a mudança).
    expect(querySpy).toHaveBeenLastCalledWith('comp-2', { ...DEFAULT_INVENTORY_QUERY, status: 'physical' })
  })
})
