import type {
  AcquisitionAllocationMode,
  DerivedAllocationStatus,
} from '../domain/acquisitions'
import type {
  AcquisitionRecord,
  AcquisitionType,
  CostAllocationMethod,
  InventoryItemEventRecord,
  InventoryItemRecord,
  ItemCondition,
  MoneyCents,
} from '../domain/contracts'

export type ServiceErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'validation'
  | 'duplicate_sku'
  | 'idempotency_conflict'
  | 'already_allocated'
  | 'not_found'
  | 'network'
  | 'unknown'

export type ServiceResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false
      readonly code: ServiceErrorCode
      readonly message: string
    }

export interface AcquisitionSummary {
  readonly acquisition: AcquisitionRecord
  readonly itemCount: number
  readonly allocatedSumCents: MoneyCents | null
  readonly allocationStatus: DerivedAllocationStatus
}

export interface AcquisitionDetail {
  readonly acquisition: AcquisitionRecord
  readonly items: readonly InventoryItemRecord[]
  readonly events: readonly InventoryItemEventRecord[]
  readonly allocatedSumCents: MoneyCents | null
  readonly allocationStatus: DerivedAllocationStatus
}

export interface CreateAcquisitionItemInput {
  readonly title: string
  readonly category: string
  readonly sku?: string | null
  readonly brand?: string | null
  readonly model?: string | null
  readonly serial_number?: string | null
  readonly condition: ItemCondition
  readonly notes?: string | null
  readonly listed_price_cents?: MoneyCents | null
  readonly allocated_cost_cents?: MoneyCents | null
  readonly allocation_weight?: number | null
}

export interface CreateAcquisitionInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly acquisitionType: AcquisitionType
  readonly title: string
  readonly competenceDate: string
  readonly contractedAmountCents: MoneyCents | null
  readonly allocationMode: AcquisitionAllocationMode
  readonly notes?: string | null
  readonly items: readonly CreateAcquisitionItemInput[]
}

export interface CreateAcquisitionResponseItem {
  readonly id: string
  readonly sku: string
  readonly category: string
  readonly title: string
  readonly allocated_cost_cents: MoneyCents | null
  readonly event_id: string
}

export interface CreateAcquisitionResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly acquisitionId: string
  readonly contractedAmountCents: MoneyCents | null
  readonly costAllocationMethod: CostAllocationMethod | null
  readonly costAllocatedAt: string | null
  readonly allocationStatus: DerivedAllocationStatus
  readonly itemCount: number
  readonly allocatedTotalCents: MoneyCents | null
  readonly items: readonly CreateAcquisitionResponseItem[]
}

export interface CompleteAllocationEntryInput {
  readonly item_id: string
  readonly allocated_cost_cents?: MoneyCents | null
  readonly allocation_weight?: number | null
}

export interface CompleteAllocationInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly acquisitionId: string
  readonly allocationMode: CostAllocationMethod
  readonly allocations: readonly CompleteAllocationEntryInput[]
}

export interface CompleteAllocationResult {
  readonly replayed: boolean
  readonly executionId: string
  readonly acquisitionId: string
  readonly contractedAmountCents: MoneyCents
  readonly costAllocationMethod: CostAllocationMethod
  readonly costAllocatedAt: string
  readonly itemCount: number
  readonly allocatedTotalCents: MoneyCents
  readonly items: readonly {
    readonly id: string
    readonly sku: string
    readonly title: string
    readonly allocated_cost_cents: MoneyCents
    readonly event_id: string
  }[]
}

export interface AcquisitionsService {
  listAcquisitions(companyId: string): Promise<ServiceResult<readonly AcquisitionSummary[]>>
  getAcquisitionDetail(
    companyId: string,
    acquisitionId: string,
  ): Promise<ServiceResult<AcquisitionDetail>>
  createAcquisition(input: CreateAcquisitionInput): Promise<ServiceResult<CreateAcquisitionResult>>
  completeInitialCostAllocation(
    input: CompleteAllocationInput,
  ): Promise<ServiceResult<CompleteAllocationResult>>
}
