import { formatBrlCents } from '../domain/acquisitions'
import { parseAggregateMoneyCents, type MoneyCents } from '../domain/contracts'
import type { FinancialObligationStatus, PaymentMethod } from '../domain/finance'
import type { SaleResult } from './types'

export const warrantyCostTypes = {
  parts: 'Peça',
  shipping: 'Frete',
  service: 'Serviço/mão de obra',
  replacement: 'Troca por outra unidade',
  other: 'Outro',
}
export type WarrantyCostType = keyof typeof warrantyCostTypes
export type WarrantyCost = {
  id: string
  caseId: string
  version: number
  type: WarrantyCostType
  description: string
  date: string
  dueOn: string | null
  amountCents: string
  status: FinancialObligationStatus
  cancelReason: string | null
}
export type WarrantyCostTarget = { companyId: string; saleId: string; caseId: string }
export type WarrantyCostEvent =
  | ({ action: 'add'; type: WarrantyCostType; date: string; description: string; amountCents: MoneyCents } &
    ({ method: PaymentMethod; dueOn?: never } | { dueOn: string; method?: never }))
  | { action: 'cancel'; id: string; version: number; reason: string }
export type WarrantyCostLookup = 'committed' | 'not_found' | 'in_progress' | 'abandoned'
export interface WarrantyCostOperations {
  queryWarrantyCosts(companyId: string, saleId: string): Promise<SaleResult<WarrantyCost[]>>
  manageWarrantyCost(target: WarrantyCostTarget, key: string, event: WarrantyCostEvent): Promise<SaleResult<null>>
  checkWarrantyCost(companyId: string, key: string, abandon?: boolean): Promise<SaleResult<WarrantyCostLookup>>
}

export type WarrantyReportGroup = { label: string; amountCents: string; category?: string }
export type WarrantyCostReport = {
  coveredSales: number
  openedCases: number
  closedCases: number
  totalCents: string
  revenueCents: string
  costPercent: number | null
  returnCount: number
  returnCents: string
  byType: WarrantyReportGroup[]
  byCategory: WarrantyReportGroup[]
  byProduct: WarrantyReportGroup[]
}
export type WarrantyCostReportReader = (
  companyId: string, from: string, through: string,
) => Promise<SaleResult<WarrantyCostReport>>

export function formatWarrantyMoney(value: string): string {
  return formatBrlCents(parseAggregateMoneyCents(value, { allowNegative: true }))
}
