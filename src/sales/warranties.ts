import type { SaleResult } from './types'

export type Coverage = 'unspecified' | 'none' | 'covered'
export type WarrantyFilter = 'all' | 'alerts' | 'expiring' | 'active' | 'expired' | 'open'
export type WarrantyUnit = 'days' | 'months'

export interface WarrantySummary {
  saleId: string
  saleVersion: number
  revision: number
  customer: string | null
  deliveryDate: string
  item: string
  itemCount: number
  coverage: Coverage
  state: Exclude<Coverage, 'covered'> | 'active' | 'expired' | 'returned'
  expiring: boolean
  expiresOn: string | null
  openCount: number
}

export interface WarrantyVersion {
  version: number
  coverage: Coverage
  duration: number | null
  unit: WarrantyUnit | null
  expiresOn: string | null
  terms: string | null
  reason: string | null
  recordedAt: string
}

export interface WarrantyCase {
  id: string
  lineId: string
  version: number
  openedOn: string
  problem: string
  outsideCoverage: boolean
  closedOn: string | null
  outcome: string | null
}

export interface WarrantyPage {
  today: string
  timezone: string
  total: number
  items: WarrantySummary[]
  history?: WarrantyVersion[]
  returnedIds?: string[]
  cases?: WarrantyCase[]
}

export type WarrantyEvent =
  | { action: 'set'; coverage: 'covered'; duration: number; unit: WarrantyUnit; terms?: string; reason?: string }
  | { action: 'set'; coverage: 'unspecified' | 'none'; reason?: string }
  | { action: 'open'; date: string; lineId: string; problem: string }
  | { action: 'close'; date: string; caseId: string; outcome: string }

export interface WarrantyInput {
  companyId: string
  saleId: string
  saleVersion: number
  expectedRevision: number
  idempotencyKey: string
  event: WarrantyEvent
}

export interface WarrantyReceipt {
  saleId: string
  revision: number
  caseId: string | null
  action: WarrantyEvent['action']
  replayed: boolean
  executionId: string
}

export interface WarrantyOperations {
  queryWarranties(companyId: string, query: { saleId?: string; filter?: WarrantyFilter; offset?: number }): Promise<SaleResult<WarrantyPage>>
  recordWarranty(input: WarrantyInput): Promise<SaleResult<WarrantyReceipt>>
}

export function warrantyReceipt(replayed: boolean, executionId: string, data: Record<string, unknown>): WarrantyReceipt {
  const { sale_id, revision, action, case_id } = data
  if (!executionId || typeof sale_id !== 'string' || !Number.isInteger(revision) ||
      (action !== 'set' && action !== 'open' && action !== 'close') ||
      (case_id !== null && typeof case_id !== 'string')) {
    throw new Error('Recibo de garantia incompleto.')
  }
  return { saleId: sale_id, revision: Number(revision), action, caseId: case_id, replayed, executionId }
}
