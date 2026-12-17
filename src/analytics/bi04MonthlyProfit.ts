import type { LotProfitReport } from './lotProfit'
/**
 * Lucro de cada mês no Início, do primeiro mês com registro até o mês atual. Soma o histórico
 * importado e a operação do app pela mesma regra do consolidado (`evaluateLiveMonth`), sem contar
 * em dobro o que a abertura vinculou. Nenhum valor em dinheiro nasce aqui: tudo vem da avaliação.
 */
import { computeAggregateRatioPercent } from './domain'
import { extractMonthFromIsoDate, isMidMonthDate } from './bi04Domain'
import { evaluateLiveMonth, verifyLiveMonths, type LiveMonths } from './bi04ReconciledMonths'
import type { PersistedOpeningState } from '../migration/openingTypes'
import type { Bi04CompetenceMonthView, Bi04ReconciledMonthEvaluation, Bi04ResultSection } from './bi04Types'
import type { CompetenceMonthKey, MetricValue } from './types'

/** Janela máxima aceita pela leitura consolidada. */
export const MONTHLY_PROFIT_MAX_MONTHS = 120

export type Bi04MonthlyProfitKind = 'recorded' | 'empty' | 'blocked'

export interface Bi04MonthlyProfitEntry {
  readonly competenceKey: CompetenceMonthKey
  /** `recorded`: tem vendas ou zero confirmado. `empty`: sem registro. `blocked`: conflito, fora do total. */
  readonly kind: Bi04MonthlyProfitKind
  readonly confirmedZero: boolean
  readonly inProgress: boolean
  /** Mês do corte, em que a planilha e o app somam. */
  readonly mixedSources: boolean
  readonly missingCostCount: number
  readonly conflicts: readonly string[]
  readonly netRevenue: MetricValue<bigint>
  readonly recognizedCost: MetricValue<bigint>
  readonly realizedProfit: MetricValue<bigint>
  readonly evaluation: Bi04ReconciledMonthEvaluation
}

export interface Bi04MonthlyProfitTotals {
  /** Meses que entram nos totais. */
  readonly monthCount: number
  readonly blockedCount: number
  /** Meses em que falta custo de alguma venda. */
  readonly partialCount: number
  readonly netRevenue: bigint
  readonly recognizedCost: bigint
  readonly realizedProfit: bigint
}

export interface Bi04MonthlyProfitReport {
  readonly companyId: string
  readonly currentMonth: CompetenceMonthKey
  readonly entries: readonly Bi04MonthlyProfitEntry[]
  readonly totals: Bi04MonthlyProfitTotals | null
}

export type Bi04MonthlyProfitRead =
  | { readonly status: 'ready'; readonly report: Bi04MonthlyProfitReport }
  | { readonly status: 'no_opening' }
  | { readonly status: 'unverified' }

function monthIndex(key: string): number {
  return Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1
}

function monthFromIndex(index: number): CompetenceMonthKey {
  const year = Math.floor(index / 12)
  return `${String(year).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}` as CompetenceMonthKey
}

/** Do mês atual para trás, no máximo o que a leitura consolidada aceita. */
export function monthlyProfitWindow(businessDate: string): { readonly fromMonth: CompetenceMonthKey; readonly toMonth: CompetenceMonthKey } {
  const end = monthIndex(businessDate.slice(0, 7))
  return { fromMonth: monthFromIndex(end - (MONTHLY_PROFIT_MAX_MONTHS - 1)), toMonth: monthFromIndex(end) }
}

export function monthlyProfitMonths(businessDate: string): readonly CompetenceMonthKey[] {
  const { fromMonth, toMonth } = monthlyProfitWindow(businessDate)
  const start = monthIndex(fromMonth)
  return Array.from({ length: monthIndex(toMonth) - start + 1 }, (_, i) => monthFromIndex(start + i))
}

const known = (metric: MetricValue<bigint>): bigint | null =>
  metric.status === 'available' ? metric.value : metric.status === 'partial' ? metric.knownValue : null

export function buildMonthlyProfit(input: {
  readonly companyId: string
  readonly businessDate: string
  readonly persisted: PersistedOpeningState | null
  readonly liveMonths: LiveMonths | null
}): Bi04MonthlyProfitRead {
  const { companyId, businessDate, persisted, liveMonths } = input
  if (!persisted) return { status: 'no_opening' }
  const keys = monthlyProfitMonths(businessDate)
  const cutoff = extractMonthFromIsoDate(persisted.referenceDate)
  const midMonth = isMidMonthDate(persisted.referenceDate)
  if (!liveMonths || liveMonths.companyId !== companyId || persisted.receipt.companyId !== companyId ||
    !verifyLiveMonths(liveMonths, persisted, keys, cutoff, midMonth)) return { status: 'unverified' }

  const currentMonth = keys[keys.length - 1]!
  const evaluated = keys.map((key, i) => ({ key, data: liveMonths.months[i], evaluation: evaluateLiveMonth(key, cutoff, liveMonths.months[i], false) }))
  const first = evaluated.findIndex(({ data }) =>
    ((data?.history?.count ?? 0) + (data?.operation?.count ?? 0)) > 0 || (data?.conflicts.length ?? 0) > 0)
  const entries: Bi04MonthlyProfitEntry[] = first < 0 ? [] : evaluated.slice(first).map(({ key, evaluation }) => {
    const facts = (evaluation.history?.count ?? 0) + (evaluation.operation?.count ?? 0)
    const kind: Bi04MonthlyProfitKind = evaluation.status === 'blocked_by_overlap_or_coverage'
      ? 'blocked' : evaluation.includedInTotals ? 'recorded' : 'empty'
    return {
      competenceKey: key, kind, confirmedZero: kind === 'recorded' && facts === 0,
      inProgress: key === currentMonth, mixedSources: key === cutoff && midMonth,
      missingCostCount: evaluation.missing, conflicts: evaluation.conflicts,
      netRevenue: evaluation.netRevenue, recognizedCost: evaluation.recognizedCost,
      realizedProfit: evaluation.realizedProfit, evaluation,
    }
  })

  const included = entries.filter(({ kind }) => kind === 'recorded')
  const sum = (pick: (entry: Bi04MonthlyProfitEntry) => MetricValue<bigint>) =>
    included.reduce((total, entry) => total + (known(pick(entry)) ?? 0n), 0n)
  const totals = entries.length === 0 ? null : {
    monthCount: included.length,
    blockedCount: entries.filter(({ kind }) => kind === 'blocked').length,
    partialCount: included.filter(({ realizedProfit }) => realizedProfit.status !== 'available').length,
    netRevenue: sum((entry) => entry.netRevenue),
    recognizedCost: sum((entry) => entry.recognizedCost),
    realizedProfit: sum((entry) => entry.realizedProfit),
  }
  return { status: 'ready', report: { companyId, currentMonth, entries, totals } }
}

function ratio(numerator: MetricValue<bigint>, denominator: MetricValue<bigint>, reason: 'non_positive_revenue_denominator' | 'non_positive_cost_denominator'): MetricValue<number> {
  const top = known(numerator)
  const bottom = denominator.status === 'available' ? denominator.value : null
  if (top === null || bottom === null) {
    return { status: 'unavailable', value: null, reason: numerator.status === 'unavailable' ? numerator.reason : 'missing_period_coverage_evidence' }
  }
  const value = computeAggregateRatioPercent(top, bottom)
  return value === null ? { status: 'unavailable', value: null, reason } : { status: 'available', value }
}

/** O mesmo mês, no formato que o topo do Início já sabe mostrar. Unidades vendidas não são apuradas aqui. */
function toCompetenceView(entry: Bi04MonthlyProfitEntry): Bi04CompetenceMonthView {
  const [year, month] = [Number(entry.competenceKey.slice(0, 4)), Number(entry.competenceKey.slice(5, 7))]
  const { evaluation } = entry
  const closed = evaluation.eligible
  const profit = entry.realizedProfit
  const costMissing = profit.status !== 'available'
  const coverageStatus: Bi04CompetenceMonthView['coverageStatus'] =
    entry.kind === 'blocked' ? 'unverified_coverage'
      : entry.kind === 'empty' ? 'no_data'
        : entry.confirmedZero ? 'zero_activity_confirmed'
          : costMissing ? 'partial_cost'
            : closed ? 'complete' : entry.inProgress ? 'partial_period' : 'unverified_coverage'
  // O mês em andamento aparece como parcial pelos dias que faltam, como na leitura da operação.
  const realizedProfit: MetricValue<bigint> = coverageStatus === 'partial_period' && profit.status === 'available'
    ? { status: 'partial', knownValue: profit.value, knownRecordCount: 1, unavailableRecordCount: 0, reason: 'partial_period_coverage' }
    : profit
  const base = coverageStatus === 'complete' || coverageStatus === 'zero_activity_confirmed' || coverageStatus === 'partial_period'
  const value = known(profit)
  return {
    competenceKey: entry.competenceKey, competenceYear: year, competenceMonth: month, source: 'operational',
    closingStatus: closed ? 'closed' : entry.inProgress ? 'open_partial' : 'unconfirmed',
    coverageStatus, closingEvidence: null, recordEligible: evaluation.eligible, soldUnitCount: 0,
    netRevenue: entry.netRevenue, recognizedCost: entry.recognizedCost, realizedProfit,
    marginPercent: base ? ratio(profit, entry.netRevenue, 'non_positive_revenue_denominator')
      : { status: 'unavailable', value: null, reason: 'missing_period_coverage_evidence' },
    roiPercent: base ? ratio(profit, entry.recognizedCost, 'non_positive_cost_denominator')
      : { status: 'unavailable', value: null, reason: 'missing_period_coverage_evidence' },
    hasNegativeRealizedResult: value !== null && value < 0n,
    recordedGeneralExpensesReferenceCents: (evaluation.history?.expenses ?? 0n) + (evaluation.operation?.expenses ?? 0n),
    openingEffects: evaluation.openingEffects,
    resultAfterGeneralExpenses: { status: 'unavailable', value: null, reason: 'general_expenses_coverage_unattested' },
    originRefCount: 0,
  }
}

/**
 * Troca o mês em foco e a série do resultado pelos valores consolidados, para o topo do Início
 * concordar com a barra do mês. Sem o mês no consolidado, devolve o resultado como veio.
 */
export function withMonthlyProfit(result: Bi04ResultSection, report: Bi04MonthlyProfitReport): Bi04ResultSection {
  const focus = result.focusMonth?.competenceKey
  if (!focus || !report.entries.some(({ competenceKey }) => competenceKey === focus)) return result
  const series = report.entries.map(toCompetenceView)
  return { ...result, focusMonth: series.find(({ competenceKey }) => competenceKey === focus) ?? null, series }
}

export interface HomeProfitMonth {
  readonly competenceKey: CompetenceMonthKey
  /** `history`: só planilha. `mixed`: mês do corte. `lots`: só a regra nova. */
  readonly source: 'history' | 'mixed' | 'lots'
  readonly kind: Bi04MonthlyProfitKind
  readonly inProgress: boolean
  readonly profit: MetricValue<bigint>
  readonly notes: readonly string[]
}
/** A leitura informa os vínculos sem discriminar a parte do caixa já coberta pela planilha. */
export function linkedSalesWarning(count: number): string {
  const subject = count === 1 ? '1 venda está' : `${count} vendas estão`
  return `${subject} na planilha e no app. O valor pode estar repetido.`
}

export function buildHomeProfit(
  monthly: Bi04MonthlyProfitReport | null,
  lots: LotProfitReport | null,
): readonly HomeProfitMonth[] | null {
  if (!lots || (monthly && monthly.companyId !== lots.companyId)) return null
  const consolidated = new Map(monthly?.entries.map(entry => [entry.competenceKey, entry]))
  const byMonth = new Map(lots.months.map(entry => [entry.competenceKey, entry]))
  const keys = new Set([...consolidated.keys(), ...byMonth.keys()])
  return [...keys].sort().map((competenceKey): HomeProfitMonth => {
    const entry = consolidated.get(competenceKey)
    const zone = entry?.evaluation.zone
    const source = zone === 'before_cutoff' ? 'history' : zone === 'straddling_cutoff' ? 'mixed' : 'lots'
    const base = { competenceKey, source, inProgress: competenceKey === lots.businessDate.slice(0, 7) } as const
    if (entry?.kind === 'blocked') {
      return { ...base, kind: 'blocked', profit: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
        notes: entry.conflicts }
    }
    const lot = source === 'history' ? undefined : byMonth.get(competenceKey)
    if (!lot && entry?.kind !== 'recorded') {
      return { ...base, kind: 'empty', profit: { status: 'unavailable', value: null, reason: 'no_data' }, notes: [] }
    }
    const history = source === 'lots' ? null : entry?.evaluation.history
    const missing = history?.missing ?? 0
    const knownCount = (history?.count ?? 0) - missing + (lot ? 1 : 0)
    const value = (history?.profit ?? 0n) + (lot?.profitCents ?? 0n)
    const linked = source === 'mixed' && (lot?.profitCents ?? 0n) !== 0n
      ? entry?.evaluation.deduplicatedLinkedCount ?? 0 : 0
    const notes: string[] = []
    if (linked) notes.push(linkedSalesWarning(linked))
    if (missing) notes.push(`${missing} ${missing === 1 ? 'venda' : 'vendas'} sem custo na planilha.`)
    if (lot?.partial) notes.push('Dados incompletos dos lotes. Só entram os valores conhecidos.')
    const profit: MetricValue<bigint> = missing && !knownCount
      ? { status: 'unavailable', value: null, reason: 'cost_unknown' }
      : missing || lot?.partial || linked
        ? { status: 'partial', knownValue: value, knownRecordCount: knownCount, unavailableRecordCount: missing + (lot?.partial ? 1 : 0) + linked,
          reason: missing ? 'incomplete_cost_coverage' : 'missing_period_coverage_evidence' }
        : { status: 'available', value }
    return { ...base, kind: 'recorded', profit, notes }
  })
}
