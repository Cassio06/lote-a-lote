import type {
  ItemCondition,
  ItemOperationalStatus,
} from '../../domain/contracts'
import type {
  OpeningBalanceNature,
  OpeningCountKind,
  OpeningLegacyCutoffPosition,
  OpeningLookupCoverage,
  OpeningLegacyOverlapStatus,
  OpeningOverlapPairState,
  OpeningPendingDecisionId,
  OpeningPendingKind,
  OpeningStockDisposition,
  OpeningStockStatus,
  OpeningStockUnitReviewState,
  OpeningSuggestionBasis,
} from '../../migration'
import type { ReviewTone } from './reviewLabels'

export const BALANCE_NATURE_LABELS: Readonly<Record<OpeningBalanceNature, string>> = {
  cash: 'Caixa',
  receivable: 'A receber',
  payable: 'A pagar',
}

export const BALANCE_NATURE_HINTS: Readonly<Record<OpeningBalanceNature, string>> = {
  cash: 'Saldo de caixa da empresa na data de referência.',
  receivable: 'O que ainda estava em aberto a receber na data de referência. Não presume nada recebido.',
  payable: 'O que ainda estava em aberto a pagar na data de referência. Não presume nada pago.',
}

export const DISPOSITION_LABELS: Readonly<Record<OpeningStockDisposition, string>> = {
  create_physical_unit: 'Criar como estoque novo',
  link_existing_unit: 'Vincular a unidade já registrada',
  keep_in_review: 'Manter em revisão',
  ignore: 'Ignorar',
}

export const CONDITION_OPTIONS: readonly { readonly value: ItemCondition; readonly label: string }[] = [
  { value: 'new_sealed', label: 'Novo lacrado' },
  { value: 'new_open_box', label: 'Novo, caixa aberta' },
  { value: 'like_new', label: 'Seminovo' },
  { value: 'used', label: 'Usado' },
  { value: 'defective', label: 'Com defeito' },
  { value: 'unknown', label: 'Condição desconhecida' },
]

export const CONDITION_LABELS: Readonly<Record<ItemCondition, string>> = Object.fromEntries(
  CONDITION_OPTIONS.map((option) => [option.value, option.label]),
) as Record<ItemCondition, string>

export const STATUS_OPTIONS: readonly { readonly value: OpeningStockStatus; readonly label: string }[] = [
  { value: 'available', label: 'Disponível' },
  { value: 'pending_inspection', label: 'Em avaliação' },
  { value: 'reserved', label: 'Reservada' },
]

export const STATUS_LABELS: Readonly<Record<string, string>> = {
  available: 'Disponível',
  pending_inspection: 'Em avaliação',
  reserved: 'Reservada',
  in_maintenance: 'Em manutenção',
  in_testing: 'Em teste',
  returned_for_inspection: 'Devolvida para avaliação',
  sold: 'Vendida',
  traded: 'Trocada',
  discarded: 'Descartada',
  own_use: 'Uso próprio',
}

export function statusLabel(status: ItemOperationalStatus | string): string {
  return STATUS_LABELS[status] ?? status
}

export const UNIT_STATE_LABELS: Readonly<
  Record<OpeningStockUnitReviewState, { readonly label: string; readonly tone: ReviewTone }>
> = {
  ready_to_create: { label: 'Pronta para criar', tone: 'gain' },
  ready_to_link: { label: 'Pronta para vincular', tone: 'gain' },
  validation_error: { label: 'Com erro', tone: 'attention' },
  pending_decision_blocked: { label: 'Bloqueada por decisão aberta', tone: 'attention' },
  suggestion_unacknowledged: { label: 'Confira as unidades parecidas', tone: 'attention' },
  candidate_coverage_incomplete: { label: 'Busca parcial: só vincular ou manter', tone: 'attention' },
  already_existing_same_origin: { label: 'Esta origem já foi registrada', tone: 'neutral' },
  kept_in_review: { label: 'Em revisão', tone: 'neutral' },
  ignored: { label: 'Ignorada', tone: 'neutral' },
  excluded_from_selection: { label: 'Fora da seleção', tone: 'neutral' },
}

export const SUGGESTION_BASIS_LABELS: Readonly<Record<OpeningSuggestionBasis, string>> = {
  serial_number: 'mesma série',
  sku: 'mesmo SKU',
  title_and_condition: 'mesmo título e condição',
}

export const COVERAGE_LABELS: Readonly<Record<OpeningLookupCoverage, string>> = {
  complete: 'Busca completa',
  partial_bounded: 'Busca parcial',
  not_reviewed: 'Busca não feita',
}

export const COVERAGE_TONES: Readonly<Record<OpeningLookupCoverage, ReviewTone>> = {
  complete: 'gain',
  partial_bounded: 'attention',
  not_reviewed: 'attention',
}

export const LEGACY_OVERLAP_STATUS_LABELS: Readonly<Record<OpeningLegacyOverlapStatus, string>> = {
  has_candidates: 'Há candidatos para decidir',
  candidates_truncated: 'Candidatos cortados pelo limite',
}

export const CUTOFF_POSITION_LABELS: Readonly<Record<OpeningLegacyCutoffPosition, string>> = {
  before_cutoff: 'Antes do corte',
  straddling_month: 'Mês atravessado',
  after_cutoff: 'Depois do corte',
}

/**
 * Contagem `exact` vem de consulta própria. `lower_bound` só diz que há pelo menos esse número
 * (a leitura parou no teto ou a busca foi parcial): nunca é apresentada como total.
 */
export function formatCount(total: number, kind: OpeningCountKind): string {
  return kind === 'exact' ? String(total) : `pelo menos ${total}`
}

export const OVERLAP_PAIR_STATE_LABELS: Readonly<Record<OpeningOverlapPairState, string>> = {
  linked: 'Mesmo fato vinculado',
  pending_value_decision: 'Vinculado com valores diferentes',
  distinct: 'Ocorrências distintas',
  unreconciled: 'Sem conciliação',
}

export const PENDING_KIND_LABELS: Readonly<Record<OpeningPendingKind, string>> = {
  cutoff_real_values_unapproved: 'Corte e valores reais ainda não aprovados',
  unit_cost_unknown: 'Custo desconhecido',
  unit_entry_date_unknown: 'Data de entrada desconhecida',
  unit_entry_date_month_only: 'Só o mês de entrada é conhecido',
  unit_kept_in_review: 'Unidade mantida em revisão',
  reserved_unit_decision: 'Unidade reservada depende de decisão',
  straddling_month: 'Mês atravessado pelo corte',
  legacy_record_after_cutoff: 'Registro legado depois do corte',
  overlap_unreconciled: 'Sobreposição sem conciliação',
  overlap_value_divergence: 'Vínculo com valores diferentes',
  overlap_coverage_incomplete: 'Busca de sobreposição incompleta',
  balance_nature_missing: 'Saldo não informado',
}

export const DECISION_LABELS: Readonly<Record<OpeningPendingDecisionId, string>> = {
  'MIG03-CUTOFF-REAL': 'Data de corte e valores reais',
  'MIG03-CUTOFF-INCLUSIVITY': 'Corte no fim ou no início do dia',
  'MIG03-STRADDLING-METHOD': 'Como tratar o mês em que ocorreu a abertura',
  'MIG03-RESERVED-UNITS': 'Unidades reservadas na abertura',
  'MIG03-PARTIAL-OPENING': 'Abertura só com parte dos saldos',
  'MIG03-CASH-BOXES': 'Caixa único ou por caixa',
  'MIG03-OBLIGATION-DETAIL': 'Detalhe de a receber e a pagar',
  'MIG03-OVERLAP-VALUE-PRECEDENCE': 'Qual fonte vale quando os valores divergem',
  'MIG03-OVERLAP-CARDINALITY': 'Vínculo de um registro com vários',
  'MIG03-REOPENING': 'Corrigir ou refazer a abertura',
  'MIG03-NEGATIVE-CASH': 'Caixa negativo',
}

export const NON_EFFECT_LABELS: readonly { readonly key: string; readonly label: string }[] = [
  { key: 'recreatesPriorSales', label: 'Não recria vendas anteriores' },
  { key: 'createsCashMovementsFromHistory', label: 'Não gera caixa a partir do histórico mensal' },
  { key: 'assumesReceivableCollected', label: 'Não presume recebível recebido' },
  { key: 'assumesPayableSettled', label: 'Não presume dívida liquidada' },
  { key: 'createsReservationsOrDeposits', label: 'Não cria reserva nem sinal' },
  { key: 'deducesExactDates', label: 'Não deduz data exata' },
  { key: 'countsStockValueTwice', label: 'Não conta o estoque duas vezes' },
  { key: 'altersLegacyHistory', label: 'Não altera o histórico legado' },
  { key: 'altersOperationalProfit', label: 'Não altera o lucro operacional' },
]

/** Mapas conservadores: só rótulos inequívocos. O resto fica para o usuário escolher. */
export function conditionFromSheetText(raw: string | null): ItemCondition {
  const token = (raw ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
  switch (token) {
    case 'novo lacrado':
      return 'new_sealed'
    case 'novo, caixa aberta':
      return 'new_open_box'
    case 'seminovo':
      return 'like_new'
    case 'usado':
      return 'used'
    case 'com defeito':
    case 'defeito':
      return 'defective'
    default:
      return 'unknown'
  }
}

export function statusFromSheetText(raw: string | null): OpeningStockStatus | null {
  const token = (raw ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
  switch (token) {
    case 'disponivel':
      return 'available'
    case 'em avaliacao':
      return 'pending_inspection'
    case 'reservado':
    case 'reservada':
      return 'reserved'
    default:
      return null
  }
}

export function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id
}

export function domId(prefix: string, key: string): string {
  return `${prefix}-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}
