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
  /** Categoria exata, independente da busca textual. Ausente ou nula inclui todas. */
  readonly category?: string | null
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
  /**
   * Ciclo vigente da unidade (NEG-04). Ausente em respostas anteriores à migration 001900, o que equivale
   * ao ciclo 1. `allocatedCostCents` continua sendo o custo original da unidade; para ciclos posteriores
   * o custo do ciclo é `cycleBaseCostCents` (custo total da venda de origem) mais `directCostCents`.
   */
  readonly cycleNumber?: number
  readonly cycleEntryDate?: string | null
  readonly cycleBaseCostCents?: MoneyCents | null
  readonly cycleOriginSaleId?: string | null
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

/** Linha da exportação do estoque: só campos que a lista e a ficha do Estoque já expõem. */
export interface InventoryExportItem {
  readonly id: string
  readonly sku: string
  readonly category: string
  readonly title: string
  readonly brand: string | null
  readonly model: string | null
  readonly serialNumber: string | null
  readonly condition: ItemCondition
  readonly operationalStatus: ItemOperationalStatus
  readonly cycleEntryDate: string | null
  readonly cycleNumber: number
  readonly originTitle: string | null
  readonly originType: AcquisitionType | null
  readonly cycleBaseCostCents: MoneyCents | null
  readonly costState: CostState
  /** Soma dos custos diretos do ciclo; nula quando não há lançamentos (zero declarado é 0). */
  readonly directCostCents: MoneyCents | null
  /** Base do ciclo mais custos diretos; nula quando a base é pendente ou desconhecida. */
  readonly totalCostCents: MoneyCents | null
  readonly listedPriceCents: MoneyCents | null
  readonly ageDays: number | null
  readonly ageState: AgeState
}

/** Fotografia única do recorte filtrado; `too_large` nunca traz itens. */
export interface InventoryExport {
  readonly status: 'ok' | 'too_large'
  readonly companyId: string
  readonly businessDate: string
  readonly timezone: string
  readonly sort: string
  readonly total: number
  readonly maxRows: number
  readonly items: readonly InventoryExportItem[]
}

export interface InventoryOriginOption {
  readonly id: string
  readonly title: string
  readonly acquisitionType: AcquisitionType
  readonly competenceDate: string
}

export type CycleBaseCostState = 'known' | 'unknown'

export type CycleBaseCostOrigin =
  | 'acquisition_allocation'
  | 'acquisition_plus_direct_costs'
  | 'direct_costs_without_base'
  | 'unknown'

/**
 * Base histórica de um ciclo a partir do 2 (NEG-04). O ciclo 1 é implícito e usa os dados da própria
 * unidade. O custo base congela o custo total da linha da venda de origem e nunca muda.
 */
export interface InventoryCycleRecord {
  readonly id: string
  readonly cycleNumber: number
  readonly entryDate: string
  readonly originSaleId: string
  readonly baseCostState: CycleBaseCostState
  readonly baseCostCents: MoneyCents | null
  readonly baseAllocatedCostCents: MoneyCents | null
  readonly baseDirectCostCents: MoneyCents
  readonly baseDirectCostEntryCount: number
  readonly baseCostOrigin: CycleBaseCostOrigin
  readonly previousItemVersion: number
  readonly actorUserId: string
  readonly recordedAt: string
}

export type DisposalReasonCode =
  | 'irreparable_defect'
  | 'physical_damage'
  | 'obsolete'
  | 'lost_or_theft'
  | 'other'

export type DisposalLossState = 'recognized' | 'unavailable'

/** Fato de descarte (D-14): perda gerencial do ciclo, sempre sem movimento de caixa. */
export interface InventoryDisposalRecord {
  readonly id: string
  readonly itemId: string
  readonly cycleNumber: number
  readonly disposalDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly reasonCode: DisposalReasonCode
  readonly reasonNote: string | null
  readonly previousStatus: ItemOperationalStatus
  readonly costState: CycleBaseCostState
  readonly baseCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents
  readonly directCostEntryCount: number
  readonly managementLossCents: MoneyCents | null
  readonly lossState: DisposalLossState
  readonly cashMovementCents: 0
  readonly eventId: string
  readonly actorUserId: string
  readonly recordedAt: string
}

export interface InventoryItemDetail {
  readonly row: InventoryListItem
  readonly origin: AcquisitionRecord | null
  readonly events: readonly InventoryItemEventRecord[]
  readonly costEntries?: readonly ItemCostEntryRecord[]
  /** Ciclos 2 em diante, do mais recente ao mais antigo. Vazio para unidade que nunca foi devolvida. */
  readonly cycles?: readonly InventoryCycleRecord[]
  /** Descarte registrado da unidade, quando existir. */
  readonly disposal?: InventoryDisposalRecord | null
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
  | 'evaluation_required'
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
  /** Ciclo ao qual o evento e o custo direto pertencem. Ausente em respostas anteriores à NEG-04 (ciclo 1). */
  readonly cycleNumber?: number
  readonly cycleBaseCostCents?: MoneyCents | null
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

export interface RecordDisposalInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly itemId: string
  readonly expectedVersion: number
  readonly disposalDate: string
  readonly reasonCode: DisposalReasonCode
  /** Obrigatória quando o motivo é `other`. Até 240 caracteres. */
  readonly reasonNote?: string | null
}

export interface RecordDisposalResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly itemId: string
  readonly sku: string
  readonly cycleNumber: number
  readonly eventId: string
  readonly disposalId: string
  readonly disposalDate: string
  readonly competenceYear: number
  readonly competenceMonth: number
  readonly reasonCode: DisposalReasonCode
  readonly reasonNote: string | null
  readonly previousStatus: ItemOperationalStatus
  readonly newStatus: 'discarded'
  readonly previousVersion: number
  readonly version: number
  readonly costState: CycleBaseCostState
  readonly baseCostCents: MoneyCents | null
  readonly directCostCents: MoneyCents
  readonly directCostEntryCount: number
  /** Nulo quando o custo base é desconhecido: a perda fica indisponível, nunca zero. */
  readonly managementLossCents: MoneyCents | null
  readonly lossState: DisposalLossState
  readonly cashMovementCents: 0
  readonly recordedAt: string
}

export type DisposalReconciliation =
  | { readonly status: 'in_progress' }
  | { readonly status: 'not_found' }
  | { readonly status: 'abandoned' }
  | { readonly status: 'completed'; readonly result: RecordDisposalResult }

export type DisposalAbandonment =
  | { readonly outcome: 'abandoned' }
  | { readonly outcome: 'completed'; readonly result: RecordDisposalResult }

export interface ChangeInventoryStatusInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly itemId: string
  readonly expectedVersion: number
  readonly targetStatus: ItemOperationalStatus
  readonly businessDate: string
  readonly reason: string | null
}

export interface InventoryService {
  changeInventoryStatus?(input: ChangeInventoryStatusInput): Promise<InventoryResult<null>>
  queryInventory(
    companyId: string,
    query: InventoryQuery,
    limit?: number,
  ): Promise<InventoryResult<InventoryPage>>
  listOriginOptions(companyId: string): Promise<InventoryResult<readonly InventoryOriginOption[]>>
  /** Exporta, sem paginar e sem escrever, o recorte aplicado (filtros e ordenação; ignora a página). */
  exportInventory?(companyId: string, query: InventoryQuery): Promise<InventoryResult<InventoryExport>>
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
  recordDisposal?(input: RecordDisposalInput): Promise<InventoryResult<RecordDisposalResult>>
  /** Depende de `record_inventory_disposal` constar nas funções de reconciliação (migration 002000). */
  checkDisposal?(
    companyId: string,
    idempotencyKey: string,
  ): Promise<InventoryResult<DisposalReconciliation>>
  abandonDisposal?(
    companyId: string,
    idempotencyKey: string,
  ): Promise<InventoryResult<DisposalAbandonment>>
}
