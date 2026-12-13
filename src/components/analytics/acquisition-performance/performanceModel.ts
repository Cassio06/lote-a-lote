/**
 * Modelo de apresentação da BI-03 (`bi-03-contract.v1`).
 *
 * Só traduz o contrato para o que a tela exibe. Nenhum valor em dinheiro é somado, subtraído ou
 * derivado aqui, e a completude vem sempre do contrato: valor parcial continua parcial, ausente
 * continua ausente e os motivos usam os rótulos de `bi03Types`.
 */
import {
  BI03_EXCLUSION_REASON_LABELS,
  BI03_GAP_REASON_LABELS,
  type Bi03CashRole,
  type Bi03ClassifiedCashEntry,
  type Bi03ConsiderationKind,
  type Bi03EstimateBasis,
  type Bi03ExclusionReason,
  type Bi03GapReason,
  type Bi03Lifecycle,
  type Bi03LotPerformance,
  type Bi03Metric,
  type Bi03PendingKind,
  type Bi03PerformanceReport,
  type Bi03RankingMetric,
  type Bi03RankingValue,
} from '../../../analytics'
import { formatBrlCents, formatIsoDatePtBr } from '../../../domain/acquisitions'
import type { AggregateMoneyCents, MoneyCents } from '../../../domain/contracts'
import { formatPercent, type MetricDisplay, type StateTag } from '../analyticsModel'

/** Um código que a tela ainda não conhece aparece como tal, nunca some nem vira outro motivo. */
function labelFrom(labels: Readonly<Record<string, string>>, code: string, what: string): string {
  return labels[code] ?? `${what} não reconhecido pela tela (${code})`
}

export function gapLabel(reason: Bi03GapReason): string {
  return labelFrom(BI03_GAP_REASON_LABELS, reason, 'Motivo')
}

export function exclusionLabel(reason: Bi03ExclusionReason): string {
  return labelFrom(BI03_EXCLUSION_REASON_LABELS, reason, 'Motivo')
}

export function formatMoney(cents: MoneyCents | AggregateMoneyCents): string {
  return formatBrlCents(cents)
}

export function formatDate(isoDate: string): string {
  return formatIsoDatePtBr(isoDate)
}

export function formatDays(days: number): string {
  return days === 1 ? '1 dia' : `${days} dias`
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

// ---------- Métricas ----------

function valueDisplay(text: string, negative = false): MetricDisplay {
  return { tone: negative ? 'negative' : 'value', text, note: '', spoken: text }
}

function unavailableDisplay(reason: Bi03GapReason): MetricDisplay {
  const note = gapLabel(reason)
  return { tone: 'unavailable', text: 'Indisponível', note, spoken: `Indisponível. ${note}` }
}

function partialDisplay(text: string, reason: Bi03GapReason): MetricDisplay {
  const note = `Valor conhecido, incompleto: ${gapLabel(reason)}`
  return { tone: 'partial', text, note, spoken: `${text}. ${note}` }
}

function describeMetric<T>(metric: Bi03Metric<T>, format: (value: T) => string, isNegative?: (value: T) => boolean): MetricDisplay {
  if (metric.status === 'available') return valueDisplay(format(metric.value), isNegative?.(metric.value))
  if (metric.status === 'partial') return partialDisplay(format(metric.knownValue), metric.reason)
  return unavailableDisplay(metric.reason)
}

export function describeAmount(metric: Bi03Metric<AggregateMoneyCents>): MetricDisplay {
  return describeMetric(metric, formatMoney, (value) => value < 0n)
}

export function describeRatio(metric: Bi03Metric<number>): MetricDisplay {
  return describeMetric(metric, formatPercent, (value) => value < 0)
}

export function describeDay(metric: Bi03Metric<string>): MetricDisplay {
  return describeMetric(metric, formatDate)
}

export function describeDayCount(metric: Bi03Metric<number>): MetricDisplay {
  return describeMetric(metric, formatDays)
}

/**
 * Campos sem estado próprio (pago, líquido, entradas, saídas): o contrato manda qualificá-los por
 * `cashIncompleteReason` e `principalIncompleteReason`.
 */
export function describeKnownAmount(cents: AggregateMoneyCents, incompleteReason: Bi03GapReason | null): MetricDisplay {
  return incompleteReason === null
    ? valueDisplay(formatMoney(cents), cents < 0n)
    : partialDisplay(formatMoney(cents), incompleteReason)
}

export function describeCoveredNow(covered: boolean | null, incomplete: boolean): string {
  if (covered === null) return 'Sem prova para afirmar'
  const base = covered ? 'Coberto' : 'Não coberto'
  return incomplete ? `${base} nos fatos conhecidos` : base
}

// ---------- Campos que versões mais novas do contrato acrescentam ----------

export interface ReadGapRow {
  readonly code: string
  readonly count: number
  readonly sampleIds: readonly string[]
}

/** `dataQuality.readGaps`: provas que não fecham na leitura. Vazio quando o domínio não as declara. */
export function readGaps(report: Bi03PerformanceReport): readonly ReadGapRow[] {
  return (report.dataQuality as { readonly readGaps?: readonly ReadGapRow[] }).readGaps ?? []
}

const READ_GAP_LABELS: Readonly<Record<string, string>> = {
  settlement_without_cash: 'Baixa sem lançamento de caixa',
  obligation_balance_mismatch: 'Saldo de obrigação que não confere',
  reservation_payment_without_cash: 'Sinal recebido sem lançamento de caixa',
  reservation_refund_without_cash: 'Sinal restituído sem lançamento de caixa',
  sale_receipt_without_cash: 'Recebimento de venda sem lançamento de caixa',
  charge_settlement_without_cash: 'Quitação de encargo sem lançamento de caixa',
  sale_refund_without_cash: 'Devolução de valor sem lançamento de caixa',
  charge_recovery_without_cash: 'Recuperação de encargo sem lançamento de caixa',
  exchange_boot_without_cash: 'Volta de troca sem lançamento de caixa',
  sold_item_without_sale: 'Unidade vendida sem a venda',
  traded_item_without_exchange: 'Unidade trocada sem a troca',
  discarded_item_without_disposal: 'Unidade descartada sem o descarte',
  collection_truncated: 'Coleção cortada pelo limite de leitura',
}

export function readGapLabel(code: string): string {
  return labelFrom(READ_GAP_LABELS, code, 'Lacuna')
}

/** `realized.incompleteReason`: ausente quando o domínio não o declara. */
export function realizedIncompleteReason(lot: Bi03LotPerformance): Bi03GapReason | null {
  return (lot.realized as { readonly incompleteReason?: Bi03GapReason | null }).incompleteReason ?? null
}

/** `coverageHistoryStatus`: quando declarado como parcial, o histórico não é definitivo. */
export function declaresPartialHistory(view: object): boolean {
  return (view as { readonly coverageHistoryStatus?: string }).coverageHistoryStatus === 'partial'
}

// ---------- Rótulos do ciclo de vida, pendências, caixa e linhagem ----------

const LIFECYCLE: Record<Bi03Lifecycle, StateTag> = {
  in_progress: {
    id: 'in_progress',
    label: 'Em andamento: há unidades em estoque',
    shortLabel: 'Em andamento',
    tone: 'action',
    icon: 'clock',
    description: 'O lote segue fisicamente aberto.',
  },
  physically_closed_financially_open: {
    id: 'physically_closed_financially_open',
    label: 'Sem estoque, com saldo financeiro em aberto',
    shortLabel: 'Saldo em aberto',
    tone: 'attention',
    icon: 'alert',
    description: 'Encerrado fisicamente; há pendência financeira.',
  },
  financially_closed: {
    id: 'financially_closed',
    label: 'Encerrado física e financeiramente',
    shortLabel: 'Encerrado',
    tone: 'gain',
    icon: 'check',
    description: 'Sem unidades em estoque e sem pendência.',
  },
  physical_state_unproven: {
    id: 'physical_state_unproven',
    label: 'Estado físico sem prova',
    shortLabel: 'Sem prova física',
    tone: 'nodata',
    icon: 'none',
    description: 'Não há unidades que provem o estado do lote.',
  },
}

export function lifecycleTag(lifecycle: Bi03Lifecycle): StateTag {
  return LIFECYCLE[lifecycle] ?? { ...LIFECYCLE.physical_state_unproven, id: lifecycle, label: lifecycle, shortLabel: lifecycle }
}

// Chaves abertas de propósito: versões mais novas do contrato acrescentam tipos de pendência.
const PENDING_LABELS: Readonly<Record<string, string>> = {
  principal_obligation_open: 'Principal a pagar ao fornecedor',
  other_obligation_open: 'Outra obrigação em aberto (frete ou custo direto)',
  receivable_open: 'Valor de venda a receber',
  receivable_attribution_pending: 'Recebível compartilhado sem atribuição ao lote',
  principal_payment_unproven: 'Principal sem pagamento comprovado',
  dataset_completeness_unproven: 'Leitura incompleta: encerramento sem prova',
  returnable_signal_open: 'Sinal ainda devolvível (reserva aberta)',
  reservation_signal_unresolved: 'Sinal de reserva encerrada sem decisão',
  reservation_release_unproven: 'Sinal sem data de liberação comprovada',
  direct_cost_payment_unproven: 'Custo direto sem prova de pagamento',
  freight_payment_unproven: 'Frete sem prova de pagamento',
  sale_charge_open: 'Encargo de venda em aberto',
}

export function pendingLabel(kind: Bi03PendingKind): string {
  return labelFrom(PENDING_LABELS, kind, 'Pendência')
}

const CASH_ROLE_LABELS: Record<Bi03CashRole, string> = {
  principal_payment: 'Pagamento de principal',
  entry_cost: 'Frete de entrada',
  recovery_inflow: 'Entrada que recupera',
  recovery_outflow: 'Devolução que reduz a recuperação',
  attributable_expense: 'Despesa atribuível',
  returnable_signal_in: 'Sinal devolvível recebido',
  returnable_signal_out: 'Sinal devolvível restituído',
  not_lot_related: 'Não pertence a um lote',
}

export function cashRoleLabel(role: Bi03CashRole): string {
  return labelFrom(CASH_ROLE_LABELS, role, 'Papel')
}

export function cashStatusLabel(entry: Bi03ClassifiedCashEntry): string {
  if (entry.status === 'attributed') {
    return entry.attribution === 'proven_split' ? 'Atribuído por divisão comprovada' : 'Atribuído só a este lote'
  }
  const base = entry.status === 'unattributed' ? 'Sem atribuição' : 'Excluído da leitura'
  return entry.reason ? `${base}: ${gapLabel(entry.reason)}` : base
}

const ESTIMATE_BASIS_LABELS: Record<Bi03EstimateBasis, string> = {
  listed_price: 'Preço anunciado',
  liquidation_estimate: 'Estimativa de liquidação',
  owner_estimate: 'Estimativa do proprietário',
}

export function estimateBasisLabel(basis: Bi03EstimateBasis | null): string {
  return basis === null ? 'Sem estimativa' : labelFrom(ESTIMATE_BASIS_LABELS, basis, 'Base')
}

export const CONSIDERATION_LABELS: Record<Bi03ConsiderationKind, string> = {
  cash: 'Só dinheiro',
  items: 'Só itens dados',
  mixed: 'Dinheiro e itens dados',
}

export const COST_COVERAGE_LABELS: Record<Bi03LotPerformance['realized']['costCoverage'], string> = {
  complete: 'Custo completo',
  partial: 'Custo incompleto',
  unknown: 'Custo desconhecido',
}

export const DATASET_COMPLETENESS_LABELS: Record<Bi03PerformanceReport['datasetCompleteness'], string> = {
  complete: 'Leitura completa',
  partial: 'Leitura parcial',
  not_provided: 'Completude não declarada',
}

// ---------- Rankings ----------

export interface RankingDefinition {
  readonly tab: string
  readonly title: string
  readonly valueLabel: string
  readonly order: string
}

export const RANKING_ORDER: readonly Bi03RankingMetric[] = ['realizedProfit', 'knownRoi', 'recoveryDays', 'closureDays']

export const RANKING_DEFINITIONS: Record<Bi03RankingMetric, RankingDefinition> = {
  realizedProfit: {
    tab: 'Lucro',
    title: 'Lucro realizado',
    valueLabel: 'Lucro realizado',
    order: 'Maior lucro primeiro.',
  },
  knownRoi: { tab: 'ROI', title: 'ROI conhecido', valueLabel: 'ROI conhecido', order: 'Maior ROI primeiro.' },
  recoveryDays: {
    tab: 'Cobertura do contratado',
    title: 'Prazo de cobertura do contratado',
    valueLabel: 'Dias até cobrir o contratado',
    order: 'Menor prazo primeiro. Não é o prazo de recuperação do principal pago.',
  },
  closureDays: {
    tab: 'Encerramento',
    title: 'Prazo de encerramento',
    valueLabel: 'Dias até o encerramento',
    order: 'Menor prazo primeiro.',
  },
}

/** A unidade do valor ordenado vem da métrica: centavos, percentual ou dias. */
export function formatRankingValue(metric: Bi03RankingMetric, value: Bi03RankingValue): string {
  if (metric === 'realizedProfit') return formatMoney(value as AggregateMoneyCents)
  if (metric === 'knownRoi') return formatPercent(value as number)
  return formatDays(value as number)
}

/** Aquisições do relatório por identificador, para os rankings e listas que só trazem o id. */
export function lotsById(report: Bi03PerformanceReport): ReadonlyMap<string, Bi03LotPerformance> {
  return new Map(report.lots.map((lot) => [lot.acquisitionId, lot]))
}
