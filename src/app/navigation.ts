export type NavSectionId = 'inicio' | 'estoque' | 'aquisicoes' | 'aparencia'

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
    description: 'Compras, unidades físicas e alocação de custo',
  },
  {
    id: 'aparencia',
    label: 'Aparência',
    description: 'Preferência de tema deste aparelho',
  },
] as const
