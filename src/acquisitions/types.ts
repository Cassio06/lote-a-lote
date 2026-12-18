import type {
  AcquisitionAllocationMode,
  DerivedAllocationStatus,
} from '../domain/acquisitions'
import type { FreightMode, PaymentMethod } from '../domain/finance'
import type { SuppliersService } from './suppliers'
import type {
  AcquisitionRecord,
  AcquisitionType,
  CostAllocationMethod,
  InventoryItemEventRecord,
  InventoryItemRecord,
  ItemCondition,
  MoneyCents,
} from '../domain/contracts'

export type IdempotentCommandType =
  | 'create_acquisition_with_items'
  | 'complete_acquisition_cost_allocation'

export type ServiceErrorCode =
  | 'session_expired'
  | 'forbidden'
  | 'validation'
  | 'duplicate_sku'
  | 'idempotency_conflict'
  | 'command_abandoned'
  | 'already_allocated'
  | 'not_found'
  | 'network'
  | 'unknown'

export function isUncertainOutcomeCode(code: ServiceErrorCode): boolean {
  return code === 'network' || code === 'unknown'
}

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

export type InitialObligationSetupMode = 'none' | 'open' | 'paid_now' | 'partial_now'

export interface AcquisitionPaymentLegSetup {
  readonly mode: InitialObligationSetupMode
  readonly amount_cents?: MoneyCents | null
  readonly due_date?: string | null
  readonly payment_date?: string | null
  readonly paid_amount_cents?: MoneyCents | null
  readonly payment_method?: PaymentMethod | null
  readonly counterparty_name?: string | null
  readonly notes?: string | null
}

export interface AcquisitionPaymentSetup {
  readonly supplier?: AcquisitionPaymentLegSetup | null
  readonly freight?: AcquisitionPaymentLegSetup | null
}

export interface CreateAcquisitionInput {
  readonly companyId: string
  readonly idempotencyKey: string
  readonly acquisitionType: AcquisitionType
  readonly title: string
  readonly competenceDate: string
  readonly contractedAmountCents: MoneyCents | null
  readonly directFreightCents?: MoneyCents | null
  readonly freightMode?: FreightMode
  readonly paymentSetup?: AcquisitionPaymentSetup | null
  readonly allocationMode: AcquisitionAllocationMode
  readonly supplierId?: string | null
  readonly provenanceNote?: string | null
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
  readonly directFreightCents?: MoneyCents | null
  readonly freightMode?: FreightMode
  readonly distributableBaseCents?: MoneyCents | null
  readonly costAllocationMethod: CostAllocationMethod | null
  readonly costAllocatedAt: string | null
  readonly allocationStatus: DerivedAllocationStatus
  readonly itemCount: number
  readonly allocatedTotalCents: MoneyCents | null
  readonly items: readonly CreateAcquisitionResponseItem[]
  readonly obligations?: readonly {
    readonly obligation_id: string
    readonly obligation_origin: 'acquisition_supplier' | 'acquisition_freight'
    readonly original_amount_cents: MoneyCents
    readonly paid_amount_cents: MoneyCents
    readonly remaining_amount_cents: MoneyCents
    readonly status: 'open' | 'partially_paid' | 'paid'
    readonly cash_entry_id: string | null
  }[]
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
  readonly directFreightCents?: MoneyCents | null
  readonly freightMode?: FreightMode
  readonly distributableBaseCents?: MoneyCents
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

export interface AcquisitionsPage {
  readonly items: readonly AcquisitionSummary[]
  readonly totalCount: number
  readonly limit: number
  readonly offset: number
  readonly hasMore: boolean
}

export type ReconciledCommandResult =
  | { readonly status: 'in_progress' }
  | { readonly status: 'not_found' }
  | { readonly status: 'abandoned' }
  | {
      readonly status: 'completed'
      readonly commandType: 'create_acquisition_with_items'
      readonly result: CreateAcquisitionResult
    }
  | {
      readonly status: 'completed'
      readonly commandType: 'complete_acquisition_cost_allocation'
      readonly result: CompleteAllocationResult
    }

export type AbandonCommandResult =
  | { readonly outcome: 'abandoned' }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'create_acquisition_with_items'
      readonly result: CreateAcquisitionResult
    }
  | {
      readonly outcome: 'completed'
      readonly commandType: 'complete_acquisition_cost_allocation'
      readonly result: CompleteAllocationResult
    }

export interface AcquisitionsService {
  readonly suppliers?: SuppliersService
  listAcquisitions(companyId: string): Promise<ServiceResult<readonly AcquisitionSummary[]>>
  listAcquisitionsPage?(
    companyId: string,
    options: { readonly limit: number; readonly offset: number },
  ): Promise<ServiceResult<AcquisitionsPage>>
  getAcquisitionDetail(
    companyId: string,
    acquisitionId: string,
  ): Promise<ServiceResult<AcquisitionDetail>>
  createAcquisition(input: CreateAcquisitionInput): Promise<ServiceResult<CreateAcquisitionResult>>
  completeInitialCostAllocation(
    input: CompleteAllocationInput,
  ): Promise<ServiceResult<CompleteAllocationResult>>
  checkIdempotentCommandResult?(
    companyId: string,
    commandType: IdempotentCommandType,
    idempotencyKey: string,
  ): Promise<ServiceResult<ReconciledCommandResult>>
  abandonIdempotentCommand?(
    companyId: string,
    commandType: IdempotentCommandType,
    idempotencyKey: string,
  ): Promise<ServiceResult<AbandonCommandResult>>
}
