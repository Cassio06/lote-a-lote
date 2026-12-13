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
    id: 'vendas',
    label: 'Vendas',
    description: 'Vendas diretas, kits, conversão de reservas, recebíveis e encargos',
  },
  {
    id: 'trocas',
    label: 'Trocas',
    description: 'Trocas rastreáveis, volta recebida, custo carregado e linhagem',
  },
  {
    id: 'financeiro',
    label: 'Financeiro',
    description: 'Obrigações a pagar, pagamentos, despesas gerais e caixa',
  },
  {
    id: 'inteligencia',
    label: 'Inteligência',
    description: 'Resultado mensal por competência, caixa separado, recordes e origem',
  },
  {
    id: 'alertas',
    label: 'Alertas',
    description: 'Unidades paradas por faixa de idade, capital parado e limites por categoria',
  },
  {
    id: 'importacao',
    label: 'Importação',
    description: 'Prévia local de planilhas XLSX e CSV em memória',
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
