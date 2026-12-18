import type { ServiceResult } from './types'

export type SupplierKind = 'person' | 'company'

export const supplierKindLabels = { person: 'Pessoa física', company: 'Empresa' } as const
export const provenanceHelp = 'Como você comprou: de quem, recibo, nota, conversa, número de série. Comprovante de Pix não substitui nota fiscal.'

export interface SupplierSummary {
  readonly id: string
  readonly name: string
  readonly kind: SupplierKind
  readonly masked_document: string | null
  readonly archived: boolean
}

export interface SupplierFields {
  readonly name: string
  readonly kind: SupplierKind
  readonly taxDocument: string | null
  readonly phone: string | null
  readonly city: string | null
  readonly note: string | null
}

export interface SupplierDetail extends SupplierFields {
  readonly id: string
  readonly version: number
  readonly archived: boolean
  readonly totalCents: string
  readonly unknownCount: number
  readonly purchaseCount: number
  readonly lastPurchase: string | null
  readonly purchases: readonly { id: string; title: string; date: string; amountCents: string | null }[]
}

export type SupplierChange =
  | { action: 'create'; fields: SupplierFields; legacyName?: string }
  | { action: 'edit'; fields: SupplierFields; supplierId: string; version: number }
  | { action: 'archive' | 'reactivate'; supplierId: string; version: number }
  | { action: 'link_history'; supplierId: string; legacyName: string }

export interface ProvenanceFields {
  readonly supplierId: string | null
  readonly provenanceNote: string | null
}

export type SupplierCommand = 'manage_suppliers' | 'update_acquisition_provenance'
export interface SupplierCommandResult {
  readonly supplierId: string | null
  readonly linkedCount?: number
}

export type SupplierWriteResult = ServiceResult<SupplierCommandResult> & { existingSupplierId?: string }

export interface SuppliersService {
  list(companyId: string): Promise<ServiceResult<readonly SupplierSummary[]>>
  history(companyId: string): Promise<ServiceResult<readonly string[]>>
  detail(companyId: string, supplierId: string): Promise<ServiceResult<SupplierDetail>>
  manage(companyId: string, key: string, change: SupplierChange): Promise<SupplierWriteResult>
  updateProvenance(companyId: string, key: string, acquisitionId: string, fields: ProvenanceFields): Promise<SupplierWriteResult>
  reconcile(companyId: string, command: SupplierCommand, key: string, abandon: boolean): Promise<ServiceResult<{
    status: 'completed' | 'in_progress' | 'not_found' | 'abandoned'
    result: SupplierCommandResult | null
  }>>
}

export function normalizeSupplierName(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ')
}

export function similarSuppliers(name: string, suppliers: readonly SupplierSummary[]): SupplierSummary[] {
  const query = normalizeSupplierName(name)
  if (!query) return []
  return suppliers.filter(supplier => {
    const candidate = normalizeSupplierName(supplier.name)
    return candidate === query || (query.length >= 3 && candidate.length >= 3 &&
      (candidate.includes(query) || query.includes(candidate)))
  })
}

export function validSupplierDocument(kind: SupplierKind, digits: string): boolean {
  if (!(kind === 'person' ? /^[0-9]{11}$/ : /^[0-9]{14}$/).test(digits) || /^([0-9])\1+$/.test(digits)) return false
  const weights = kind === 'person' ? [11, 10, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
  return [0, 1].every(pass => {
    const sum = weights.slice(1 - pass).reduce((total, weight, index) => total + Number(digits[index]) * weight, 0)
    const remainder = sum % 11
    return Number(digits[weights.length - 1 + pass]) === (remainder < 2 ? 0 : 11 - remainder)
  })
}

export function formatSupplierDocument(kind: SupplierKind, digits: string, masked = true): string {
  if (kind === 'person') {
    return `${masked ? '***' : digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${masked ? '**' : digits.slice(9)}`
  }
  return `${masked ? '**' : digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${masked ? '****-**' : `${digits.slice(8, 12)}-${digits.slice(12)}`}`
}
