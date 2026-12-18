import type { Category } from './expenses'

/** Conta ainda em aberto, só com o que o Início precisa para avisar. */
export interface Payable {
  readonly dueDate: string | null
  readonly category: Category | null
}

export interface OpenPayables {
  readonly companyId: string
  readonly businessDate: string
  readonly items: readonly Payable[]
}
