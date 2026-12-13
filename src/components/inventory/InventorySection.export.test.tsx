import { StrictMode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { DEFAULT_INVENTORY_QUERY } from '../../domain/inventory'
import type {
  InventoryExport,
  InventoryListItem,
  InventoryPage,
  InventoryQuery,
  InventoryResult,
  InventoryService,
} from '../../inventory/types'
import { withInventoryCategory } from './inventoryCategoryScope'
import { InventorySection } from './InventorySection'

const downloadFile = vi.hoisted(() => vi.fn())
vi.mock('../../app/downloadFile', () => ({ downloadFile }))

const ROW: InventoryListItem = {
  item: {
    id: 'item-1',
    company_id: 'comp-1',
    origin_acquisition_id: null,
    sku: 'GPU-0001',
    category: 'GPU',
    title: 'RTX 4070',
    brand: null,
    model: null,
    serial_number: null,
    condition: 'used',
    operational_status: 'available',
    entry_date: '2026-12-01',
    currency_code: 'BRL',
    allocated_cost_cents: parseMoneyCents(1000),
    listed_price_cents: parseMoneyCents(2000),
    notes: null,
    recorded_by_source: 'user',
    created_by: 'user-1',
    recorded_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    version: 1,
  },
  origin: null,
  costState: 'declared',
  isPhysical: true,
  isAvailable: true,
  ageState: 'known',
  ageDays: 3,
}

function listPage(): InventoryPage {
  const counts = { total: 1, physical: 1, available: 1, costMissing: 0, priceMissing: 0, ageUnavailable: 0 }
  return {
    items: [ROW],
    filtered: counts,
    company: counts,
    businessDate: '2026-12-12',
    timezone: 'America/Sao_Paulo',
    limit: 25,
    offset: 0,
    page: 0,
    pageCount: 1,
  }
}

function exportData(overrides: Partial<InventoryExport> = {}): InventoryExport {
  return {
    status: 'ok',
    companyId: 'comp-1',
    businessDate: '2026-12-12',
    timezone: 'America/Sao_Paulo',
    sort: 'price_desc',
    total: 1,
    maxRows: 5000,
    items: [
      {
        id: 'item-1',
        sku: 'GPU-0001',
        category: 'GPU',
        title: 'RTX 4070',
        brand: null,
        model: null,
        serialNumber: null,
        condition: 'used',
        operationalStatus: 'available',
        cycleEntryDate: '2026-12-01',
        cycleNumber: 1,
        originTitle: null,
        originType: null,
        cycleBaseCostCents: parseMoneyCents(1000),
        costState: 'declared',
        directCostCents: null,
        totalCostCents: parseMoneyCents(1000),
        listedPriceCents: parseMoneyCents(2000),
        ageDays: 3,
        ageState: 'known',
      },
    ],
    ...overrides,
  }
}

function setup(exportImpl: (companyId: string, query: InventoryQuery) => Promise<InventoryResult<InventoryExport>>) {
  const exportInventory = vi.fn(exportImpl)
  const service: InventoryService = {
    queryInventory: vi.fn(async () => ({ ok: true as const, data: listPage() })),
    listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
    getItemDetail: vi.fn(),
    changeListedPrice: vi.fn(),
    checkPriceChange: vi.fn(),
    abandonPriceChange: vi.fn(),
    exportInventory,
  }
  const applied: InventoryQuery = {
    ...withInventoryCategory({ ...DEFAULT_INVENTORY_QUERY }, 'GPU'),
    search: 'rtx',
    condition: 'used',
    status: 'available',
    priceMode: 'range',
    priceMinCents: parseMoneyCents(1000),
    priceMaxCents: null,
    sort: 'price_desc',
    page: 3,
  }
  const onSessionExpired = vi.fn()
  const view = (companyId = 'comp-1', query = applied) => (
    <StrictMode>
      <InventorySection
        userId="user-1"
        companyId={companyId}
        service={service}
        query={query}
        onQueryChange={vi.fn()}
        selectedItemId={null}
        selectedItemBanner={null}
        onSelectItem={vi.fn()}
        onOpenAcquisition={vi.fn()}
        onSessionExpired={onSessionExpired}
      />
    </StrictMode>
  )
  const rendered = render(view())
  return { exportInventory, applied, onSessionExpired, view, ...rendered }
}

describe('InventorySection · Exportar CSV (MVP-02)', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    downloadFile.mockReset()
  })

  describe.each(['desmontar', 'trocar empresa', 'A → B → A'])('resposta tardia após %s', (transition) => {
    it.each(['sucesso', 'unknown', 'session_expired'] as const)('ignora %s', async (outcome) => {
      let release!: (result: InventoryResult<InventoryExport>) => void
      const ui = setup(() => new Promise((resolve) => { release = resolve }))
      const button = () => screen.getByRole('button', { name: 'Exportar CSV' })
      await waitFor(() => expect(button()).toBeEnabled())
      await userEvent.click(button())
      const old = release
      if (transition === 'desmontar') {
        ui.unmount()
      } else if (transition === 'trocar empresa') {
        ui.rerender(ui.view('comp-2'))
      } else {
        ui.rerender(ui.view('comp-1', { ...ui.applied, search: 'outro' }))
        ui.rerender(ui.view())
        await waitFor(() => expect(button()).toBeEnabled())
        await userEvent.click(button())
      }
      await act(async () => {
        old(outcome === 'sucesso'
          ? { ok: true, data: exportData() }
          : { ok: false, code: outcome, message: 'Resposta antiga' })
      })
      expect(downloadFile).not.toHaveBeenCalled()
      expect(ui.onSessionExpired).not.toHaveBeenCalled()
      expect(screen.queryByTestId('inventory-export-message')).toBeNull()
      if (transition === 'A → B → A') {
        expect(screen.getByRole('button', { name: 'Exportando...' })).toBeDisabled()
        await act(async () => release({ ok: true, data: exportData() }))
        expect(downloadFile).toHaveBeenCalledTimes(1)
        expect(button()).toBeEnabled()
      }
    })
  })

  it('exporta a consulta aplicada (não a página visível) e baixa o arquivo', async () => {
    const { exportInventory, applied } = setup(async () => ({ ok: true, data: exportData() }))
    const button = await screen.findByRole('button', { name: 'Exportar CSV' })
    await userEvent.click(button)
    await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(1))
    expect(exportInventory).toHaveBeenCalledTimes(1)
    expect(exportInventory).toHaveBeenCalledWith('comp-1', applied)
    const file = downloadFile.mock.calls[0]![0] as { filename: string; content: string }
    expect(file.filename).toBe('estoque-2026-12-12.csv')
    expect(file.content.charCodeAt(0)).toBe(0xfeff)
    expect(file.content.slice(1).startsWith('SKU;')).toBe(true)
    expect(await screen.findByTestId('inventory-export-message')).toHaveTextContent('1 item exportado')
  })

  it('mostra carregamento com botão desabilitado e aria-busy', async () => {
    let release: (v: InventoryResult<InventoryExport>) => void = () => undefined
    setup(() => new Promise((resolve) => (release = resolve)))
    await userEvent.click(await screen.findByRole('button', { name: 'Exportar CSV' }))
    const busy = await screen.findByRole('button', { name: 'Exportando...' })
    expect(busy).toBeDisabled()
    expect(busy).toHaveAttribute('aria-busy', 'true')
    release({ ok: true, data: exportData() })
    await waitFor(() => expect(downloadFile).toHaveBeenCalled())
  })

  it('não baixa nada e orienta a refinar quando o recorte passa do teto', async () => {
    setup(async () => ({ ok: true, data: exportData({ status: 'too_large', total: 5001, items: [] }) }))
    await userEvent.click(await screen.findByRole('button', { name: 'Exportar CSV' }))
    expect(await screen.findByRole('alert', { name: '' })).toHaveTextContent(
      'O recorte tem 5001 itens; refine os filtros para exportar até 5000.',
    )
    expect(downloadFile).not.toHaveBeenCalled()
  })

  it('não baixa quando a contagem diverge e não mostra a mensagem bruta do servidor', async () => {
    setup(async () => ({ ok: true, data: exportData({ total: 2 }) }))
    await userEvent.click(await screen.findByRole('button', { name: 'Exportar CSV' }))
    expect(await screen.findByTestId('inventory-export-message')).toHaveTextContent('incompleta')
    expect(downloadFile).not.toHaveBeenCalled()
  })

  it('em erro do servidor mostra texto discreto sem a mensagem bruta', async () => {
    setup(async () => ({ ok: false, code: 'unknown', message: 'SQLSTATE 42P01 relation secreta' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Exportar CSV' }))
    const msg = await screen.findByTestId('inventory-export-message')
    expect(msg).toHaveTextContent('Não foi possível exportar o estoque agora.')
    expect(msg).not.toHaveTextContent('SQLSTATE')
    expect(downloadFile).not.toHaveBeenCalled()
  })
})
