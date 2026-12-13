import { useState } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { DEFAULT_INVENTORY_QUERY } from '../../domain/inventory'
import { clearAllPendingPriceChangeMarkers } from '../../inventory/pendingPriceChangeStorage'
import { clearAllPendingTechnicalEventMarkers } from '../../inventory/pendingTechnicalEventStorage'
import type { InventoryItemDetail, InventoryListItem, InventoryPage, InventoryQuery, InventoryService } from '../../inventory/types'
import { InventorySection } from './InventorySection'
import { countInventoryFilters, inventoryQueriesEqual, normalizeInventoryCategory, withInventoryCategory } from './inventoryCategoryScope'

const GPU_ITEM: InventoryListItem = {
  item: {
    id: 'item-gpu',
    company_id: 'comp-1',
    origin_acquisition_id: 'acq-1',
    sku: 'GPU-0001',
    category: 'GPU',
    title: 'RTX 4070 Dual OC',
    brand: 'ASUS',
    model: 'RTX 4070',
    serial_number: null,
    condition: 'like_new',
    operational_status: 'available',
    entry_date: '2026-12-01',
    currency_code: 'BRL',
    allocated_cost_cents: parseMoneyCents(200000),
    listed_price_cents: parseMoneyCents(260000),
    notes: null,
    recorded_by_source: 'user',
    created_by: 'user-1',
    recorded_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    version: 1,
  },
  origin: { acquisitionId: 'acq-1', title: 'Lote sintético', acquisitionType: 'lot', competenceDate: '2026-12-01', contractedAmountCents: parseMoneyCents(400000) },
  costState: 'declared',
  isPhysical: true,
  isAvailable: true,
  ageState: 'known',
  ageDays: 10,
}

function page(overrides: Partial<InventoryPage> = {}): InventoryPage {
  const counts = { total: 1, physical: 1, available: 1, costMissing: 0, priceMissing: 0, ageUnavailable: 0 }
  return {
    items: [GPU_ITEM],
    filtered: counts,
    company: { ...counts, total: 4, physical: 4, available: 4 },
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    limit: 25,
    offset: 0,
    page: 0,
    pageCount: 1,
    ...overrides,
  }
}

function makeService(pageCount = 1) {
  const queryInventory = vi.fn(async (_companyId: string, query: InventoryQuery) => ({
    ok: true as const,
    data: page({ page: query.page, offset: query.page * 25, pageCount }),
  }))
  const service: InventoryService = {
    queryInventory,
    listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
    getItemDetail: vi.fn(
      async (): Promise<{ ok: true; data: InventoryItemDetail }> => ({
        ok: true,
        data: { row: GPU_ITEM, origin: null as never, events: [], businessDate: '2026-12-11', timezone: 'America/Sao_Paulo' },
      }),
    ),
    changeListedPrice: vi.fn(),
    checkPriceChange: vi.fn(),
    abandonPriceChange: vi.fn(),
  }
  return { service, queryInventory }
}

function Harness({ service, initialQuery }: { readonly service: InventoryService; readonly initialQuery: InventoryQuery }) {
  const [query, setQuery] = useState<InventoryQuery>(initialQuery)
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)
  return (
    <InventorySection
      userId="user-1"
      companyId="comp-1"
      service={service}
      query={query}
      onQueryChange={setQuery}
      selectedItemId={selectedItemId}
      selectedItemBanner={null}
      onSelectItem={(id) => setSelectedItemId(id)}
      onOpenAcquisition={vi.fn()}
      onSessionExpired={vi.fn()}
    />
  )
}

const CATEGORY_QUERY: InventoryQuery = withInventoryCategory({ ...DEFAULT_INVENTORY_QUERY, search: '' }, 'GPU')
const SEARCH_LABEL = /Buscar por modelo, marca, categoria ou SKU/i

describe('escopo de categoria: helpers', () => {
  it('normaliza vazio, espaços e nulo para "todas" e compara a categoria junto com o resto da consulta', () => {
    expect(normalizeInventoryCategory(undefined)).toBeNull()
    expect(normalizeInventoryCategory(null)).toBeNull()
    expect(normalizeInventoryCategory('   ')).toBeNull()
    expect(normalizeInventoryCategory('  GPU ')).toBe('GPU')
    expect(withInventoryCategory(CATEGORY_QUERY, null)).toEqual(DEFAULT_INVENTORY_QUERY)
    expect(Object.hasOwn(withInventoryCategory(CATEGORY_QUERY, ' '), 'category')).toBe(false)
    expect(inventoryQueriesEqual(DEFAULT_INVENTORY_QUERY, { ...DEFAULT_INVENTORY_QUERY, category: null })).toBe(true)
    expect(inventoryQueriesEqual(DEFAULT_INVENTORY_QUERY, CATEGORY_QUERY)).toBe(false)
    expect(inventoryQueriesEqual(CATEGORY_QUERY, withInventoryCategory(CATEGORY_QUERY, ' GPU '))).toBe(true)
    expect(inventoryQueriesEqual(CATEGORY_QUERY, withInventoryCategory(CATEGORY_QUERY, 'Placa'))).toBe(false)
    expect(countInventoryFilters(DEFAULT_INVENTORY_QUERY)).toBe(0)
    expect(countInventoryFilters(CATEGORY_QUERY)).toBe(1)
    expect(countInventoryFilters({ ...CATEGORY_QUERY, search: 'RTX' })).toBe(2)
  })
})

describe('InventorySection · categoria aplicada vinda de fora (ALT-01)', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    clearAllPendingPriceChangeMarkers()
    clearAllPendingTechnicalEventMarkers()
  })

  it('consulta pela categoria, mostra o escopo aplicado, mantém a busca vazia e conta como um filtro', async () => {
    const { service, queryInventory } = makeService()
    render(<Harness service={service} initialQuery={CATEGORY_QUERY} />)

    expect(await screen.findByText(/Escopo dos totais: conjunto filtrado \(1 filtro ativo\)/)).toBeInTheDocument()
    expect(queryInventory).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ category: 'GPU', search: '', page: 0 }))
    expect(screen.getByLabelText(SEARCH_LABEL)).toHaveValue('')
    const filters = screen.getByRole('form', { name: 'Busca e filtros' })
    expect(within(filters).getByText(/^Categoria:/)).toBeInTheDocument()
    expect(within(filters).getByText(/^Categoria: GPU/)).toBeInTheDocument()
    expect(within(filters).getByRole('button', { name: 'Filtros (1)' })).toBeInTheDocument()
  })

  it('sem categoria (ausente, nula ou em branco) não mostra escopo e consulta todas', async () => {
    for (const initial of [DEFAULT_INVENTORY_QUERY, { ...DEFAULT_INVENTORY_QUERY, category: null }, { ...DEFAULT_INVENTORY_QUERY, category: '  ' }]) {
      const { service } = makeService()
      const { unmount } = render(<Harness service={service} initialQuery={initial} />)
      // Sem categoria: só o filtro padrão de "em estoque" vale; nenhum chip de categoria aparece.
      expect(await screen.findByText(/Escopo dos totais: conjunto filtrado \(1 filtro ativo\)/)).toBeInTheDocument()
      expect(screen.queryByText(/^Categoria:/)).toBeNull()
      unmount()
    }
  })

  it('preserva a categoria ao buscar, ordenar, paginar e reconsultar, e ao abrir e voltar do detalhe', async () => {
    const user = userEvent.setup()
    const { service, queryInventory } = makeService(3)
    render(<Harness service={service} initialQuery={CATEGORY_QUERY} />)
    await screen.findByText(/conjunto filtrado/)

    // Busca textual: campo separado, a categoria continua.
    await user.type(screen.getByLabelText(SEARCH_LABEL), 'RTX')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(queryInventory).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ category: 'GPU', search: 'RTX', page: 0 })))
    expect(screen.getByText(/conjunto filtrado \(2 filtros ativos\)/)).toBeInTheDocument()

    // Paginação.
    await user.click(await screen.findByRole('button', { name: /Próxima/ }))
    await waitFor(() => expect(queryInventory).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ category: 'GPU', search: 'RTX', page: 1 })))

    // Ordenação volta à página 0 sem perder a categoria.
    await user.click(screen.getByRole('button', { name: /^Filtros/ }))
    await user.selectOptions(screen.getByLabelText('Ordenação'), 'sku_asc')
    await waitFor(() => expect(queryInventory).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ category: 'GPU', sort: 'sku_asc', page: 0 })))

    // Reconsulta ao voltar ao foco.
    const before = queryInventory.mock.calls.length
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(queryInventory.mock.calls.length).toBe(before + 1))
    expect(queryInventory).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ category: 'GPU', search: 'RTX', sort: 'sku_asc' }))

    // Abre o detalhe e volta: o escopo continua aplicado.
    await user.click(screen.getAllByRole('button', { name: /Ver detalhe de RTX 4070 Dual OC \(GPU-0001\)/i })[0]!)
    await user.click(await screen.findByRole('button', { name: /Voltar ao estoque/i }))
    expect(await screen.findByText(/^Categoria:/)).toBeInTheDocument()
    expect(queryInventory).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ category: 'GPU', search: 'RTX' }))
  })

  it('Remover categoria tira só o escopo, volta à página 0 e mantém a busca aplicada', async () => {
    const user = userEvent.setup()
    const { service, queryInventory } = makeService()
    render(<Harness service={service} initialQuery={{ ...CATEGORY_QUERY, search: 'RTX', page: 2 }} />)
    await screen.findByText(/^Categoria:/)

    await user.click(screen.getByRole('button', { name: 'Remover categoria' }))
    await waitFor(() => expect(screen.queryByText(/^Categoria:/)).toBeNull())
    const last = queryInventory.mock.calls.at(-1)![1]
    expect(last.search).toBe('RTX')
    expect(last.page).toBe(0)
    expect(last.category ?? null).toBeNull()
    expect(screen.getByText(/conjunto filtrado \(1 filtro ativo\)/)).toBeInTheDocument()
  })

  it('Limpar filtros devolve a consulta padrão, sem categoria', async () => {
    const user = userEvent.setup()
    const { service, queryInventory } = makeService()
    render(<Harness service={service} initialQuery={{ ...CATEGORY_QUERY, search: 'RTX' }} />)
    await screen.findByText(/^Categoria:/)

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    await waitFor(() => expect(screen.queryByText(/^Categoria:/)).toBeNull())
    expect(queryInventory).toHaveBeenLastCalledWith('comp-1', DEFAULT_INVENTORY_QUERY)
    expect(screen.getByLabelText(SEARCH_LABEL)).toHaveValue('')
    expect(await screen.findByText(/estoque completo da empresa/)).toBeInTheDocument()
  })

  it('sem resultado na categoria, o estado vazio oferece limpar os filtros', async () => {
    const user = userEvent.setup()
    const { service, queryInventory } = makeService()
    queryInventory.mockImplementation(async (_companyId, query) => ({
      ok: true as const,
      data: query.category
        ? page({ items: [], filtered: { total: 0, physical: 0, available: 0, costMissing: 0, priceMissing: 0, ageUnavailable: 0 }, pageCount: 0 })
        : page(),
    }))
    render(<Harness service={service} initialQuery={CATEGORY_QUERY} />)

    expect(await screen.findByRole('heading', { name: 'Nenhuma unidade encontrada com os filtros atuais' })).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'Limpar filtros' })[0]!)
    expect(await screen.findByText(/estoque completo da empresa/)).toBeInTheDocument()
  })
})
