import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents, type AcquisitionRecord } from '../../domain/contracts'
import { DEFAULT_INVENTORY_QUERY } from '../../domain/inventory'
import type { InventoryListItem, InventoryPage, InventoryQuery, InventoryService } from '../../inventory/types'
import { InventorySection } from './InventorySection'

const cents = parseMoneyCents

const ORIGIN: AcquisitionRecord = {
  id: 'acq-1',
  company_id: 'comp-1',
  acquisition_type: 'lot',
  title: 'Lote GPUs',
  status: 'open',
  competence_date: '2026-12-01',
  currency_code: 'BRL',
  contracted_amount_cents: cents(400000),
  cost_allocation_method: 'manual',
  cost_allocated_at: '2026-12-01T10:00:00Z',
  notes: null,
  source_system: 'app',
  recorded_by_source: 'user',
  created_by: 'user-1',
  recorded_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
}

function row(id: string, title: string, extra: Partial<InventoryListItem>): InventoryListItem {
  return {
    item: {
      id,
      company_id: 'comp-1',
      origin_acquisition_id: 'acq-1',
      sku: `SKU-${id}`,
      category: 'GPU',
      title,
      brand: null,
      model: null,
      serial_number: null,
      condition: 'used',
      operational_status: 'available',
      entry_date: '2026-12-01',
      currency_code: 'BRL',
      // Custo original da compra: R$ 600,00.
      allocated_cost_cents: cents(60000),
      listed_price_cents: cents(90000),
      notes: null,
      recorded_by_source: 'user',
      created_by: 'user-1',
      recorded_at: '2026-12-01T10:00:00Z',
      updated_at: '2026-12-01T10:00:00Z',
      version: 1,
    },
    origin: {
      acquisitionId: 'acq-1',
      title: 'Lote GPUs',
      acquisitionType: 'lot',
      competenceDate: '2026-12-01',
      contractedAmountCents: cents(400000),
    },
    costState: 'declared',
    isPhysical: true,
    isAvailable: true,
    ageState: 'known',
    ageDays: 5,
    ...extra,
  }
}

// Primeiro ciclo: compra 600 + diretos 50 = 650.
const FIRST_CYCLE = row('1', 'Placa primeiro ciclo', {
  directCostCents: cents(5000),
  directCostEntryCount: 1,
  totalCostCents: cents(65000),
  cycleNumber: 1,
})
// Segundo ciclo: a base (700) já inclui os custos herdados da venda anterior; a compra original (600) não entra.
const SECOND_CYCLE = row('2', 'Placa segundo ciclo', {
  directCostCents: cents(4000),
  directCostEntryCount: 1,
  totalCostCents: cents(74000),
  cycleNumber: 2,
  cycleBaseCostCents: cents(70000),
})
// Segundo ciclo sem gastos novos: o total é a própria base.
const SECOND_CYCLE_NO_SPEND = row('3', 'Placa segundo ciclo sem gasto', {
  directCostCents: null,
  totalCostCents: cents(70000),
  cycleNumber: 2,
  cycleBaseCostCents: cents(70000),
})

function page(items: readonly InventoryListItem[]): InventoryPage {
  const counts = { total: items.length, physical: items.length, available: items.length, costMissing: 0, priceMissing: 0, ageUnavailable: 0 }
  return {
    items,
    filtered: counts,
    company: counts,
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    limit: 25,
    offset: 0,
    page: 0,
    pageCount: 1,
  }
}

function service(items: readonly InventoryListItem[]): InventoryService {
  return {
    queryInventory: vi.fn(async () => ({ ok: true as const, data: page(items) })),
    listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
    getItemDetail: vi.fn(async (_companyId: string, itemId: string) => ({
      ok: true as const,
      data: {
        row: items.find((r) => r.item.id === itemId)!,
        origin: ORIGIN,
        events: [],
        costEntries: [],
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
      },
    })),
    changeListedPrice: vi.fn(),
    checkPriceChange: vi.fn(),
    abandonPriceChange: vi.fn(),
  } as unknown as InventoryService
}

function Harness({ items }: { readonly items: readonly InventoryListItem[] }) {
  const [query, setQuery] = useState<InventoryQuery>(DEFAULT_INVENTORY_QUERY)
  const [selected, setSelected] = useState<string | null>(null)
  return (
    <InventorySection
      userId="user-1"
      companyId="comp-1"
      service={service(items)}
      query={query}
      onQueryChange={setQuery}
      selectedItemId={selected}
      selectedItemBanner={null}
      onSelectItem={(id) => setSelected(id)}
      onOpenAcquisition={vi.fn()}
      onSessionExpired={vi.fn()}
    />
  )
}

describe('Estoque · explicação do custo por ciclo (MIG-02 parte B)', () => {
  it('na lista, o primeiro ciclo soma compra + diretos e o segundo ciclo soma a base do ciclo + gastos, sem usar o custo original', async () => {
    render(<Harness items={[FIRST_CYCLE, SECOND_CYCLE, SECOND_CYCLE_NO_SPEND]} />)
    await screen.findAllByText('Placa primeiro ciclo')

    // Primeiro ciclo: 600 + 50 = 650.
    expect(screen.getAllByText(/Compra R\$\s*600,00 \+ diretos R\$\s*50,00/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/R\$\s*650,00/).length).toBeGreaterThan(0)

    // Segundo ciclo: 700 (base, com custos herdados) + 40 = 740; a compra original de 600 não aparece na conta.
    const notes = screen.getAllByText(/Base do ciclo R\$\s*700,00 \(inclui os custos herdados\) \+ gastos deste ciclo R\$\s*40,00/)
    expect(notes.length).toBeGreaterThan(0)
    expect(screen.getAllByText(/R\$\s*740,00/).length).toBeGreaterThan(0)

    // Segundo ciclo sem gastos novos: o total é a base, e a lista mostra o total (não o custo original de 600).
    expect(screen.getAllByText(/Base do ciclo \(inclui os custos herdados da venda anterior\), sem gastos neste ciclo/).length).toBeGreaterThan(0)
    const lists = screen.getAllByRole('list', { name: 'Lista de unidades em estoque' })
    const card = within(lists[0]!).getByText('Placa segundo ciclo sem gasto').closest('li')!
    expect(within(card).getByText('Custo total')).toBeInTheDocument()
    expect(card).toHaveTextContent(/R\$\s*700,00/)
    expect(card).not.toHaveTextContent(/Compra R\$\s*600,00/)
  })

  it('na ficha, o segundo ciclo mostra base do ciclo + gastos = total e o primeiro ciclo mostra compra + diretos = total', async () => {
    const user = userEvent.setup()
    render(<Harness items={[FIRST_CYCLE, SECOND_CYCLE]} />)
    const openSecond = await screen.findAllByRole('button', { name: /Ver detalhe de Placa segundo ciclo/ })
    await user.click(openSecond[0]!)

    const total = (await screen.findByText('Custo total da unidade')).closest('div')!
    expect(total).toHaveTextContent(/R\$\s*740,00/)
    expect(total).toHaveTextContent(/Base do ciclo R\$\s*700,00 \(inclui os custos herdados\) \+ gastos deste ciclo R\$\s*40,00/)
    // 700 + 40 = 740, e o custo original da compra (600) continua identificado como compra.
    const purchase = screen.getByText('Custo atribuído (compra)').closest('div')!
    expect(purchase).toHaveTextContent(/R\$\s*600,00/)
  })

  it('na ficha do primeiro ciclo, compra + diretos = total', async () => {
    const user = userEvent.setup()
    render(<Harness items={[FIRST_CYCLE, SECOND_CYCLE]} />)
    const openFirst = await screen.findAllByRole('button', { name: /Ver detalhe de Placa primeiro ciclo/ })
    await user.click(openFirst[0]!)

    const total = (await screen.findByText('Custo total da unidade')).closest('div')!
    expect(total).toHaveTextContent(/R\$\s*650,00/)
    expect(total).toHaveTextContent(/Compra R\$\s*600,00 \+ diretos R\$\s*50,00/)
  })
})
