export type NavSectionId =
  | 'inicio'
  | 'estoque'
  | 'aquisicoes'
  | 'reservas'
  | 'financeiro'
  | 'aparencia'

export interface NavItem {
  readonly id: NavSectionId
  readonly label: string
  readonly description: string
}

export const NAV_ITEMS: readonly NavItem[] = [
  {
    id: 'inicio',
    label: 'Início',
    description: 'Visão inicial do aplicativo',
  },
  {
    id: 'estoque',
    label: 'Estoque',
    description: 'Busca, filtros, totais, detalhe e histórico de preço',
  },
  {
    id: 'aquisicoes',
    label: 'Aquisições',
    description: 'Compras, frete direto, unidades físicas e alocação de custo',
  },
  {
    id: 'reservas',
    label: 'Reservas',
    description: 'Reservas de unidades, sinais, parcelas previstas e devoluções',
  },
  {
    id: 'financeiro',
    label: 'Financeiro',
    description: 'Obrigações a pagar, pagamentos, despesas gerais e caixa',
  },
  {
    id: 'aparencia',
    label: 'Aparência',
    description: 'Preferência de tema deste aparelho',
  },
] as const
