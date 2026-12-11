export type NavSectionId = 'inicio' | 'aparencia'

export interface NavItem {
  readonly id: NavSectionId
  readonly label: string
  readonly shortLabel: string
  readonly description: string
}

export const NAV_ITEMS: readonly NavItem[] = [
  {
    id: 'inicio',
    label: 'Início',
    shortLabel: 'Início',
    description: 'Estado atual da fundação local e escopo disponível',
  },
  {
    id: 'aparencia',
    label: 'Aparência',
    shortLabel: 'Aparência',
    description: 'Tema do aparelho, preferência local e direção visual',
  },
] as const
