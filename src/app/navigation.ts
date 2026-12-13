export type NavSectionId =
  | 'inicio'
  | 'estoque'
  | 'aquisicoes'
  | 'reservas'
  | 'vendas'
  | 'trocas'
  | 'financeiro'
  | 'inteligencia'
  | 'alertas'
  | 'importacao'

export interface NavItem {
  readonly id: NavSectionId
  readonly label: string
  readonly description: string
}

export const NAV_ITEMS: readonly NavItem[] = [
  {
    id: 'inicio',
    label: 'Início',
    description: 'O que pede atenção hoje',
  },
  {
    id: 'estoque',
    label: 'Estoque',
    description: 'Busca, filtros, totais, detalhe e histórico de preço',
  },
  {
    id: 'aquisicoes',
    label: 'Aquisições',
    description: 'Compras, fretes e custo de cada unidade',
  },
  {
    id: 'reservas',
    label: 'Reservas',
    description: 'Reservas de unidades, sinais, parcelas previstas e devoluções',
  },
  {
    id: 'vendas',
    label: 'Vendas',
    description: 'Vendas de unidades ou kits, pagamentos e taxas',
  },
  {
    id: 'trocas',
    label: 'Trocas',
    description: 'Unidades entregues e recebidas, valores e histórico de trocas',
  },
  {
    id: 'financeiro',
    label: 'Financeiro',
    description: 'Contas a pagar e a receber, despesas e caixa',
  },
  {
    id: 'inteligencia',
    label: 'Inteligência',
    description: 'Resultado de cada mês, entradas e saídas de caixa e recordes',
  },
  {
    id: 'alertas',
    label: 'Alertas',
    description: 'Tempo e dinheiro em unidades paradas, com prazos por categoria',
  },
  {
    id: 'importacao',
    label: 'Importação',
    description: 'Revise os dados das planilhas antes de gravar',
  },
] as const

const MOBILE_NAV_ORDER: readonly NavSectionId[] = ['inicio', 'estoque', 'vendas', 'reservas']

export const MOBILE_NAV_ITEMS: readonly NavItem[] = MOBILE_NAV_ORDER.map(
  (id) => NAV_ITEMS.find((item) => item.id === id)!,
)
export const MOBILE_MORE_ITEMS: readonly NavItem[] = NAV_ITEMS.filter(
  (item) => !MOBILE_NAV_ORDER.includes(item.id),
)

export const NAV_GROUPS: readonly { label: string; sections: readonly NavSectionId[] }[] = [
  { label: 'Operação', sections: ['inicio', 'estoque', 'aquisicoes', 'reservas', 'vendas', 'trocas'] },
  { label: 'Gestão', sections: ['financeiro', 'inteligencia', 'alertas'] },
  { label: 'Sistema', sections: ['importacao'] },
]
