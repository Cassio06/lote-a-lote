export type NavSectionId =
  | 'inicio'
  | 'estoque'
  | 'aquisicoes'
  | 'reservas'
  | 'vendas'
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
    id: 'vendas',
    label: 'Vendas',
    description: 'Vendas diretas, kits, conversão de reservas, recebíveis e encargos',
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

/**
 * Seis destinos operacionais na barra inferior mobile (320/390 px, alvos >= 48 px em uma linha).
 * Aparência permanece acessível pelo atalho da tela Início e na navegação lateral em desktop.
 */
export const MOBILE_NAV_ITEMS: readonly NavItem[] = NAV_ITEMS.filter(
  (item) => item.id !== 'aparencia',
)
