export type NavSectionId = 'inicio' | 'aparencia'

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
    id: 'aparencia',
    label: 'Aparência',
    description: 'Preferência de tema deste aparelho',
  },
] as const
