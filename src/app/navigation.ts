export type NavSectionId = 'inicio' | 'aquisicoes' | 'aparencia'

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
