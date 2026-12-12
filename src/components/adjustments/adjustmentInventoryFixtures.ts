// Fixtures sintéticas, usadas somente nos testes. Nunca importar em produção.
import { vi, type Mock } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import type { InventoryItemEventRecord, ItemOperationalStatus } from '../../domain/contracts'
import type {
  InventoryCycleRecord,
  InventoryItemDetail,
  InventoryService,
  RecordDisposalInput,
  RecordDisposalResult,
} from '../../inventory/types'
import { inventoryRow } from '../sales/saleTestFixtures'

const cents = (value: number) => parseMoneyCents(value)

export function event(type: InventoryItemEventRecord['event_type'], recordedAt: string, summary = 'Resumo'): InventoryItemEventRecord {
  return {
    id: `ev-${type}-${recordedAt}`,
    company_id: 'comp-1',
    item_id: 'item-1',
    acquisition_id: null,
    event_type: type,
    previous_status: null,
    new_status: null,
    business_date: recordedAt.slice(0, 10),
    recorded_at: recordedAt,
    actor_user_id: null,
    actor_source: 'user',
    command_execution_id: null,
    summary,
    details: {},
  }
}

export function cycle(patch: Partial<InventoryCycleRecord> = {}): InventoryCycleRecord {
  return {
    id: 'cyc-2',
    cycleNumber: 2,
    entryDate: '2026-12-01',
    originSaleId: 'sale-1',
    baseCostState: 'known',
    baseCostCents: cents(40000),
    baseAllocatedCostCents: cents(40000),
    baseDirectCostCents: cents(0),
    baseDirectCostEntryCount: 0,
    baseCostOrigin: 'sale_line',
    previousItemVersion: 5,
    actorUserId: 'user-1',
    recordedAt: '2026-12-01T10:00:00Z',
    ...patch,
  } as InventoryCycleRecord
}

export interface DetailOptions {
  readonly status?: ItemOperationalStatus
  readonly total?: number | null
  readonly cycleBase?: number | null
  readonly cycleNumber?: number
  readonly events?: readonly InventoryItemEventRecord[]
  readonly cycles?: readonly InventoryCycleRecord[]
}

export function detail(options: DetailOptions = {}): InventoryItemDetail {
  const base = inventoryRow('item-1', 'SKU-0001', 6, { cost: 60000 })
  const total = options.total === undefined ? 45000 : options.total
  const row = {
    ...base,
    item: { ...base.item, operational_status: options.status ?? 'returned_for_inspection', serial_number: 'SN-1' },
    cycleNumber: options.cycleNumber ?? 2,
    cycleEntryDate: '2026-12-01',
    cycleBaseCostCents: options.cycleBase === undefined ? cents(40000) : options.cycleBase === null ? null : cents(options.cycleBase),
    directCostCents: cents(5000),
    totalCostCents: total === null ? null : cents(total),
  } as InventoryItemDetail['row']
  return {
    row,
    origin: null,
    events: options.events ?? [],
    cycles: options.cycles ?? [cycle()],
    disposal: null,
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
  }
}

export function disposalResult(input: RecordDisposalInput, patch: Partial<RecordDisposalResult> = {}, replayed = false): RecordDisposalResult {
  return {
    replayed,
    executionId: 'exec-d1',
    itemId: input.itemId,
    sku: 'SKU-0001',
    cycleNumber: 2,
    eventId: 'ev-d1',
    disposalId: 'disp-1',
    disposalDate: input.disposalDate,
    competenceYear: 2026,
    competenceMonth: 12,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote ?? null,
    previousStatus: 'returned_for_inspection',
    newStatus: 'discarded',
    previousVersion: input.expectedVersion,
    version: input.expectedVersion + 1,
    costState: 'known',
    baseCostCents: cents(40000),
    directCostCents: cents(5000),
    directCostEntryCount: 1,
    managementLossCents: cents(45000),
    lossState: 'recognized',
    cashMovementCents: 0,
    recordedAt: '2026-12-10T12:00:00Z',
    ...patch,
  }
}

type DisposalMocks = {
  recordDisposal: Mock<NonNullable<InventoryService['recordDisposal']>>
  checkDisposal: Mock<NonNullable<InventoryService['checkDisposal']>>
  abandonDisposal: Mock<NonNullable<InventoryService['abandonDisposal']>>
}

/** Serviço de Estoque falso: leitura da unidade e as três operações de descarte. */
export function createDisposalService(getDetail: () => InventoryItemDetail, overrides: Partial<DisposalMocks> = {}) {
  const mocks: DisposalMocks = {
    recordDisposal: vi.fn(async (input: RecordDisposalInput) => ({ ok: true as const, data: disposalResult(input) })),
    checkDisposal: vi.fn(async () => ({ ok: true as const, data: { status: 'not_found' as const } })),
    abandonDisposal: vi.fn(async () => ({ ok: true as const, data: { outcome: 'abandoned' as const } })),
    ...overrides,
  }
  return {
    queryInventory: vi.fn(),
    listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
    getItemDetail: vi.fn<InventoryService['getItemDetail']>(async () => ({ ok: true, data: getDetail() })),
    changeListedPrice: vi.fn(),
    checkPriceChange: vi.fn(),
    abandonPriceChange: vi.fn(),
    recordTechnicalEvent: vi.fn(),
    checkTechnicalEvent: vi.fn(),
    abandonTechnicalEvent: vi.fn(),
    ...mocks,
  }
}
