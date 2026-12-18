import type { MoneyCents } from '../domain/contracts'
import type { FinancialObligationStatus } from '../domain/finance'

export const categories = {
  das_mei: 'Imposto (DAS do MEI)',
  other_taxes: 'Outros impostos e taxas',
  shipping_packaging: 'Frete e embalagem',
  sales_fees: 'Taxas de venda e maquininha',
  software_internet: 'Internet, sistemas e assinaturas',
  tools_equipment: 'Ferramentas e equipamentos',
  marketing: 'Divulgação',
  accounting_bank: 'Contador e banco',
  other: 'Outras despesas',
  warranty: 'Garantias e devoluções',
}
export type Category = keyof typeof categories
export function categoryName(code?: Category | null) {
  return code ? categories[code] : 'Sem categoria'
}

type Target = { id: string; version: number }
type Schedule = {
  description: string
  category: Category
  amountCents: MoneyCents
  dueDay: number
  offset: number
  note: string | null
}
export type Template = Target & Schedule & { startMonth: string; endMonth: string | null; nextMonth: string }
export type Expense = Target & {
  description: string
  amountCents: MoneyCents
  category: Category | null
  recurring: boolean
  warrantyCost?: boolean
  status: FinancialObligationStatus
}
export type ExpenseStatement = { companyId: string; month: string; templates: Template[]; expenses: Expense[] }
export type ExpenseChange =
  | ({ action: 'create'; startMonth: string; endMonth: string | null } & Schedule)
  | ({ action: 'edit' } & Target & Schedule)
  | ({ action: 'end'; endMonth: string } & Target)
  | ({ action: 'skip'; reason: string } & Target)
  | ({ action: 'classify'; category: Category } & Target)

export interface ExpenseInput {
  companyId: string
  idempotencyKey: string
  change: ExpenseChange
}

export function shiftMonth(month: string, offset: number, day = 1) {
  return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + offset, day)).toISOString().slice(0, 10)
}
