import type {
  AcquisitionRecord,
  AcquisitionType,
  InventoryItemEventRecord,
  InventoryItemEventType,
  InventoryItemRecord,
  ItemCondition,
  ItemOperationalStatus,
  MoneyCents,
} from '../domain/contracts'
import type {
  ItemCostEntryRecord,
  TechnicalRecordKind,
  TechnicalTargetStatus,
} from '../domain/technicalEvents'

/**
 * Contratos da consulta de estoque e do comando de alteração do preço anunciado (EST-02).
 * Os tipos de serviço são independentes dos de aquisições (EST-01) para preservar seus contratos.
 */

export const INVENTORY_PAGE_SIZE = 25
export const MAX_INVENTORY_PAGE_SIZE = 100

export type InventoryStatusFilter = 'all' | 'physical' | ItemOperationalStatus

export type InventoryAgeMode = 'any' | 'range' | 'unavailable'

export type InventoryPriceMode = 'any' | 'range' | 'missing' | 'zero'

export type InventorySort =
  | 'entry_desc'
  | 'entry_asc'
  | 'sku_asc'
  | 'sku_desc'
  | 'price_asc'
  | 'price_desc'
  | 'title_asc'

/**
 * Consulta aplicada à listagem. `origin` aceita `'all'`, `'none'` (sem aquisição vinculada)
 * ou o UUID da aquisição de origem. `page` é zero-based.
 */
export interface InventoryQuery {
  readonly search: string
  readonly origin: string
  readonly condition: ItemCondition | 'all'
  readonly status: InventoryStatusFilter
  readonly ageMode: InventoryAgeMode
  readonly ageMinDays: number | null
  readonly ageMaxDays: number | null
  readonly priceMode: InventoryPriceMode
  readonly priceMinCents: MoneyCents | null
  readonly priceMaxCents: MoneyCents | null
  readonly sort: InventorySort
  readonly page: number
}

export type CostState = 'declared' | 'pending' | 'unknown'

export type AgeState =
  | 'known'
  | 'no_entry_date'
  | 'future_entry_date'
  | 'exit_not_recorded'
  | 'invalid_exit_date'
  | 'future_exit_date'

export interface InventoryOriginSummary {
  readonly acquisitionId: string
  readonly title: string
  readonly acquisitionType: AcquisitionType
  readonly competenceDate: string
  readonly contractedAmountCents: MoneyCents | null
}

export interface InventoryListItem {
  readonly item: InventoryItemRecord
  readonly origin: InventoryOriginSummary | null
  readonly costState: CostState
  readonly directCostCents?: MoneyCents | null
  readonly directCostEntryCount?: number
  readonly totalCostCents?: MoneyCents | null
  readonly isPhysical: boolean
  readonly isAvailable: boolean
  readonly ageState: AgeState
  readonly ageDays: number | null
}

export interface InventoryTotals {
  readonly total: number
  readonly physical: number
  readonly available: number
  readonly costMissing: number
  readonly priceMissing: number
  readonly ageUnavailable: number
}

export interface InventoryPage {
  readonly items: readonly InventoryListItem[]
  readonly filtered: InventoryTotals
  readonly company: InventoryTotals
  readonly businessDate: string
  readonly timezone: string
  readonly limit: number
  readonly offset: number
  readonly page: number
  readonly pageCount: number
}

export interface InventoryOriginOption {
  readonly id: string
  readonly title: string
  readonly acquisitionType: AcquisitionType
  readonly competenceDate: string
}

export interface InventoryItemDetail {
  readonly row: InventoryListItem
  readonly origin: AcquisitionRecord | null
  readonly events: readonly InventoryItemEventRecord[]
  readonly costEntries?: readonly ItemCostEntryRecord[]
  readonly businessDate: string
  readonly timezone: string
}

export type InventoryErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'validation'
  | 'idempotency_conflict'
  | 'command_abandoned'
  | 'not_found'
  | 'version_conflict'
  | 'status_locked'
  | 'unchanged_price'
  | 'network'
  | 'unknown'

export function isUncertainInventoryOutcome(code: InventoryErrorCode): boolean {
  return code === 'network' || code === 'unknown'
}

export type InventoryResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false
      readonly code: InventoryErrorCode
      readonly message: string
      readonly currentVersion?: number
    }

export interface ChangeListedPriceInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly itemId: string
  readonly expectedVersion: number
  readonly newListedPriceCents: MoneyCents
}

export interface ChangeListedPriceResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly itemId: string
  readonly sku: string
  readonly previousListedPriceCents: MoneyCents | null
  readonly listedPriceCents: MoneyCents
  readonly previousVersion: number
  readonly version: number
  readonly eventId: string
  readonly businessDate: string
  readonly recordedAt: string
}

export type PriceChangeReconciliation =
  | { readonly status: 'in_progress' }
  | { readonly status: 'not_found' }
  | { readonly status: 'abandoned' }
  | { readonly status: 'completed'; readonly result: ChangeListedPriceResult }

export type PriceChangeAbandonment =
  | { readonly outcome: 'abandoned' }
  | { readonly outcome: 'completed'; readonly result: ChangeListedPriceResult }

export interface RecordTechnicalEventInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly itemId: string
  readonly expectedVersion: number
  readonly recordKind: TechnicalRecordKind
  readonly businessDate: string
  readonly summary: string
  readonly targetStatus?: TechnicalTargetStatus | null
  readonly newCondition?: ItemCondition | null
  readonly relatedEventId?: string | null
  readonly directCostCents?: MoneyCents | null
  readonly costDescription?: string | null
  readonly details?: Record<string, unknown>
}

export interface RecordTechnicalEventResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly itemId: string
  readonly sku: string
  readonly recordKind: TechnicalRecordKind
  readonly eventType: InventoryItemEventType
  readonly eventId: string
  readonly costEntryId: string | null
  readonly directCostCents: MoneyCents | null
  readonly allocatedCostCents: MoneyCents | null
  readonly directCostTotalCents: MoneyCents | null
  readonly totalCostCents: MoneyCents | null
  readonly previousStatus: ItemOperationalStatus
  readonly newStatus: ItemOperationalStatus
  readonly previousCondition: ItemCondition
  readonly newCondition: ItemCondition
  readonly previousVersion: number
  readonly version: number
  readonly businessDate: string
  readonly recordedAt: string
}

export type TechnicalEventReconciliation =
  | { readonly status: 'in_progress' }
  | { readonly status: 'not_found' }
  | { readonly status: 'abandoned' }
  | { readonly status: 'completed'; readonly result: RecordTechnicalEventResult }

export type TechnicalEventAbandonment =
  | { readonly outcome: 'abandoned' }
  | { readonly outcome: 'completed'; readonly result: RecordTechnicalEventResult }

export interface InventoryService {
  queryInventory(
    companyId: string,
    query: InventoryQuery,
    limit?: number,
  ): Promise<InventoryResult<InventoryPage>>
  listOriginOptions(companyId: string): Promise<InventoryResult<readonly InventoryOriginOption[]>>
  getItemDetail(companyId: string, itemId: string): Promise<InventoryResult<InventoryItemDetail>>
  changeListedPrice(input: ChangeListedPriceInput): Promise<InventoryResult<ChangeListedPriceResult>>
  checkPriceChange(
    companyId: string,
    idempotencyKey: string,
  ): Promise<InventoryResult<PriceChangeReconciliation>>
  abandonPriceChange(
    companyId: string,
    idempotencyKey: string,
  ): Promise<InventoryResult<PriceChangeAbandonment>>
  recordTechnicalEvent?(
    input: RecordTechnicalEventInput,
  ): Promise<InventoryResult<RecordTechnicalEventResult>>
  checkTechnicalEvent?(
    companyId: string,
    idempotencyKey: string,
  ): Promise<InventoryResult<TechnicalEventReconciliation>>
  abandonTechnicalEvent?(
    companyId: string,
    idempotencyKey: string,
  ): Promise<InventoryResult<TechnicalEventAbandonment>>
}
