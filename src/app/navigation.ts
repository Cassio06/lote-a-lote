/** Itens do menu principal (MENU-01). */
export type NavMenuId =
  | 'inicio'
  | 'estoque'
  | 'aquisicoes'
  | 'vendas'
  | 'financeiro'
  | 'inteligencia'
  | 'importacao'

/** Telas que viraram abas de um item do menu. Os ids antigos continuam aceitos na navegação interna. */
export type NavTabId = 'reservas' | 'trocas' | 'alertas'

/** Todo id aceito pela navegação interna: itens do menu e telas que hoje são abas. */
export type NavSectionId = NavMenuId | NavTabId

export interface NavItem {
  readonly id: NavMenuId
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
    description: 'Busca, filtros, totais, detalhe, histórico de preço e alertas de unidades paradas',
  },
  {
    id: 'aquisicoes',
    label: 'Aquisições',
    description: 'Compras, fretes e custo de cada unidade',
  },
  {
    id: 'vendas',
    label: 'Vendas',
    description: 'Vendas de unidades ou kits, reservas e trocas, com pagamentos e taxas',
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
    id: 'importacao',
    label: 'Importação',
    description: 'Revise os dados das planilhas antes de gravar',
  },
] as const

const MOBILE_NAV_ORDER: readonly NavMenuId[] = ['inicio', 'estoque', 'vendas', 'financeiro']

export const MOBILE_NAV_ITEMS: readonly NavItem[] = MOBILE_NAV_ORDER.map(
  (id) => NAV_ITEMS.find((item) => item.id === id)!,
)
export const MOBILE_MORE_ITEMS: readonly NavItem[] = NAV_ITEMS.filter(
  (item) => !MOBILE_NAV_ORDER.includes(item.id),
)

export const NAV_GROUPS: readonly { label: string; sections: readonly NavMenuId[] }[] = [
  { label: 'Operação', sections: ['inicio', 'estoque', 'aquisicoes', 'vendas'] },
  { label: 'Gestão', sections: ['financeiro', 'inteligencia'] },
  { label: 'Sistema', sections: ['importacao'] },
]

export interface NavTab {
  readonly id: NavSectionId
  readonly label: string
}

/** Abas de cada item do menu que tem abas. A primeira aba é a tela principal do item. */
export const NAV_TABS: Readonly<Partial<Record<NavMenuId, readonly NavTab[]>>> = {
  estoque: [
    { id: 'estoque', label: 'Estoque' },
    { id: 'alertas', label: 'Alertas' },
  ],
  vendas: [
    { id: 'vendas', label: 'Vendas' },
    { id: 'reservas', label: 'Reservas' },
    { id: 'trocas', label: 'Trocas' },
  ],
}

const TAB_PARENT: Readonly<Record<NavTabId, NavMenuId>> = {
  reservas: 'vendas',
  trocas: 'vendas',
  alertas: 'estoque',
}

/** Item do menu que contém a tela: o próprio id, ou o item pai quando a tela virou aba. */
export function navMenuIdOf(id: NavSectionId): NavMenuId {
  return id in TAB_PARENT ? TAB_PARENT[id as NavTabId] : (id as NavMenuId)
}
