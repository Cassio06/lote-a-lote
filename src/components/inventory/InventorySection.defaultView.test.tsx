import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { DEFAULT_INVENTORY_QUERY } from '../../domain/inventory'
import type { InventoryListItem, InventoryPage, InventoryQuery, InventoryService } from '../../inventory/types'
import { InventorySection } from './InventorySection'

function makeItem(id: string, sku: string, status: InventoryListItem['item']['operational_status']): InventoryListItem {
  return {
    item: {
      id, company_id: 'comp-1', origin_acquisition_id: null, sku, category: 'GPU', title: `Placa ${sku}`,
      brand: null, model: null, serial_number: null, condition: 'like_new', operational_status: status,
      entry_date: '2026-12-01', currency_code: 'BRL', allocated_cost_cents: parseMoneyCents(100000),
      listed_price_cents: parseMoneyCents(150000), notes: null, recorded_by_source: 'user', created_by: 'user-1',
      recorded_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', version: 1,
    },
    origin: null, costState: 'declared', isPhysical: status !== 'sold', isAvailable: status === 'available',
    ageState: 'known', ageDays: 5,
  }
}

const ALL = [makeItem('i-1', 'VEND-1', 'sold'), makeItem('i-2', 'DISP-2', 'available')]

function makeService() {
  const queryInventory = vi.fn(async (_company: string, query: InventoryQuery) => {
    const items = query.status === 'physical' ? ALL.filter((row) => row.isPhysical) : ALL
    const counts = { total: items.length, physical: 1, available: 1, costMissing: 0, priceMissing: 0, ageUnavailable: 0 }
    const page: InventoryPage = {
      items, filtered: counts, company: { ...counts, total: ALL.length }, businessDate: '2026-12-11',
      timezone: 'America/Sao_Paulo', limit: 25, offset: 0, page: 0, pageCount: 1,
    }
    return { ok: true as const, data: page }
  })
  const service: InventoryService = {
    queryInventory,
    listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
    getItemDetail: vi.fn(() => new Promise<never>(() => {})),
    changeListedPrice: vi.fn(),
    checkPriceChange: vi.fn(),
    abandonPriceChange: vi.fn(),
  }
  return { service, queryInventory }
}

const noop = () => {}

function Harness({ service, initialQuery }: { service: InventoryService; initialQuery: InventoryQuery }) {
  const [query, setQuery] = useState(initialQuery)
  const [selected, setSelected] = useState<string | null>(null)
  return (
    <InventorySection
      userId="user-1" companyId="comp-1" service={service} query={query} onQueryChange={setQuery}
      selectedItemId={selected} onSelectItem={(id) => setSelected(id)} onOpenAcquisition={noop}
      onSessionExpired={noop}
    />
  )
}

describe('Estoque · vista inicial só com o que está em estoque', () => {
  it('abre sem vendidas, com um chip que mostra todas e se mantém ao abrir e voltar do detalhe', async () => {
    const user = userEvent.setup()
    const { service, queryInventory } = makeService()
    render(<Harness service={service} initialQuery={DEFAULT_INVENTORY_QUERY} />)
    expect(await screen.findAllByText('DISP-2')).not.toHaveLength(0)
    expect(screen.queryByText('VEND-1')).not.toBeInTheDocument()
    expect(queryInventory).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Só o que está em estoque')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Mostrar todas, inclusive vendidas' }))
    expect(await screen.findAllByText('VEND-1')).not.toHaveLength(0)
    expect(screen.queryByText('Só o que está em estoque')).not.toBeInTheDocument()

    // Abrir o detalhe e voltar não recoloca o filtro que a pessoa tirou.
    await user.click(screen.getAllByRole('button', { name: /Ver detalhe de Placa DISP-2/ })[0]!)
    await waitFor(() => expect(screen.queryByText('VEND-1')).not.toBeInTheDocument())
  })

  it('quem chega com filtro próprio mantém o filtro', async () => {
    const { service, queryInventory } = makeService()
    render(<Harness service={service} initialQuery={{ ...DEFAULT_INVENTORY_QUERY, status: 'sold' }} />)
    await screen.findAllByText('VEND-1')
    expect(queryInventory).toHaveBeenCalledTimes(1)
    expect(queryInventory).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ status: 'sold' }))
    expect(screen.queryByText('Só o que está em estoque')).not.toBeInTheDocument()
  })

  it('limpar filtros mostra todas as unidades', async () => {
    const user = userEvent.setup()
    const { service, queryInventory } = makeService()
    render(<Harness service={service} initialQuery={DEFAULT_INVENTORY_QUERY} />)
    await screen.findAllByText('DISP-2')
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    await waitFor(() => expect(queryInventory).toHaveBeenLastCalledWith('comp-1', expect.objectContaining({ status: 'all' })))
    expect(await screen.findAllByText('VEND-1')).not.toHaveLength(0)
  })
})
