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

/**
 * Seis destinos operacionais na barra inferior mobile (320/390 px, alvos >= 48 px em uma linha).
 * Trocas, Inteligência, Alertas e Importação permanecem acessíveis pela navegação lateral em desktop e pelos
 * atalhos diretos no Início (e módulos relacionados) sem comprimir alvos de toque em 320 px.
 */
export const MOBILE_NAV_ITEMS: readonly NavItem[] = NAV_ITEMS.filter(
  (item) =>
    item.id !== 'trocas' &&
    item.id !== 'importacao' &&
    item.id !== 'inteligencia' &&
    item.id !== 'alertas',
)

export const NAV_GROUPS: readonly { label: string; sections: readonly NavSectionId[] }[] = [
  { label: 'Operação', sections: ['inicio', 'estoque', 'aquisicoes', 'reservas', 'vendas', 'trocas'] },
  { label: 'Gestão', sections: ['financeiro', 'inteligencia', 'alertas'] },
  { label: 'Sistema', sections: ['importacao'] },
]
