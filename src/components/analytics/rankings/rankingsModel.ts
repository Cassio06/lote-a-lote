/**
 * Modelo de apresentação dos rankings da BI-02.
 *
 * Só traduz o contrato (`src/analytics/bi02*`) em rótulos, estados e ordem de leitura. Nenhum valor
 * financeiro, razão ou posição é calculado aqui: o serviço entrega agregados em centavos exatos
 * (`bigint`), percentuais, posições, empates e cobertura, e a tela os mostra como vieram.
 * A única aritmética deste arquivo é de calendário (janelas padrão de datas).
 */
import { formatBrlCents } from '../../../domain/acquisitions'
import {
  BI02_NON_SALE_MOVEMENT_LABELS,
  BI02_UNAVAILABLE_REASON_LABELS,
  type Bi02AverageProfit,
  type Bi02CoverageSummary,
  type Bi02GroupAnalytics,
  type Bi02GroupClassification,
  type Bi02Metric,
  type Bi02ProfitabilityExclusionReason,
  type Bi02RankingMetric,
  type Bi02RankingQuery,
  type Bi02RankingsReport,
  type Bi02SampledMetric,
  type Bi02SellThroughExclusionReason,
  type Bi02SellThroughNumeratorExclusionReason,
  type Bi02TurnoverExclusionReason,
  type Bi02UnavailableReason,
  type Bi02UnrankedReason,
  type Bi02VolumeExclusionReason,
} from '../../../analytics'
import type { MetricDisplay, StateTag } from '../analyticsModel'
import { formatPercent } from '../analyticsModel'

// ---------- Calendário (janela padrão da consulta) ----------

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/

function toUtc(day: string): Date {
  const match = ISO_DAY.exec(day)
  if (!match) throw new RangeError(`Data inválida: "${day}".`)
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
}

function toIso(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/** Soma dias corridos a uma data `YYYY-MM-DD` (calendário, sem fuso do computador). */
export function shiftIsoDay(day: string, delta: number): string {
  const date = toUtc(day)
  date.setUTCDate(date.getUTCDate() + delta)
  return toIso(date)
}

export const RANKING_SOURCES = {
  operational: 'Só operação',
  legacy: 'Só histórico',
  reconciled: 'Operação + histórico',
}

export type RankingsWindowPreset = 'last30' | 'last90' | 'currentMonth' | 'previousMonth'

export const RANKINGS_PRESET_LABELS: Record<RankingsWindowPreset, string> = {
  last30: 'Últimos 30 dias',
  last90: 'Últimos 90 dias',
  currentMonth: 'Mês atual',
  previousMonth: 'Mês anterior',
}

export function rankingsWindowPresets(
  businessDate: string,
): Readonly<Record<RankingsWindowPreset, { readonly startDate: string; readonly endDate: string }>> {
  const today = toUtc(businessDate)
  const firstOfMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))
  const firstOfPrevious = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1))
  const lastOfPrevious = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0))
  return {
    last30: { startDate: shiftIsoDay(businessDate, -29), endDate: businessDate },
    last90: { startDate: shiftIsoDay(businessDate, -89), endDate: businessDate },
    currentMonth: { startDate: toIso(firstOfMonth), endDate: businessDate },
    previousMonth: { startDate: toIso(firstOfPrevious), endDate: toIso(lastOfPrevious) },
  }
}

export function createDefaultBi02Query(businessDate: string): Bi02RankingQuery {
  const window = rankingsWindowPresets(businessDate).last30
  return {
    source: 'operational',
    startDate: window.startDate,
    endDate: window.endDate,
    groupBy: 'category',
    filters: { category: null, brand: null, condition: 'all', salesChannel: 'all' },
  }
}

const DATE_FORMAT = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' })

export function formatIsoDay(day: string): string {
  return DATE_FORMAT.format(toUtc(day))
}

export function describeRankingsWindow(startDate: string, endDate: string): string {
  return startDate === endDate ? formatIsoDay(startDate) : `${formatIsoDay(startDate)} a ${formatIsoDay(endDate)}`
}

// ---------- Rótulos de indisponibilidade e exclusão ----------

/** Forma curta de cada motivo, para células estreitas. O texto completo vem do contrato. */
export const SHORT_BI02_REASON_LABELS: Record<Bi02UnavailableReason, string> = {
  no_data: 'Sem dados',
  no_sales_in_period: 'Sem vendas',
  cost_unknown: 'Custo pendente',
  incomplete_cost_coverage: 'Custo incompleto',
  missing_period_coverage_evidence: 'Cobertura não verificada',
  partial_period_coverage: 'Período parcial',
  zero_confirmed_cost_denominator: 'Custo zero confirmado',
  non_positive_cost_denominator: 'Custo não positivo',
  non_positive_revenue_denominator: 'Receita não positiva',
  month_not_closed: 'Mês não fechado',
  no_comparable_closed_months: 'Sem meses comparáveis',
  reconciled_pending_mig03: 'Consulte o consolidado no Painel',
  daily_granularity_unavailable: 'Sem granularidade diária',
  no_net_units: 'Sem unidades líquidas',
  no_eligible_turnover_observations: 'Sem observações de giro',
  legacy_without_exact_dates: 'Legado sem datas exatas',
  legacy_cohort_unknown: 'Legado sem coorte',
  missing_cohort_start_evidence: 'Sem evidência do início',
  missing_cohort_entry_evidence: 'Sem evidência das entradas',
  missing_cohort_state_evidence: 'Sem evidência dos estados',
  unresolved_cohort_cycle_state: 'Ciclos indeterminados',
  empty_cohort: 'Coorte vazia',
  sales_channel_filter_not_applicable_to_cohort: 'Filtro de canal não se aplica',
  below_minimum_sample: 'Amostra pequena',
}

export function bi02ReasonLabel(reason: Bi02UnavailableReason): string {
  return BI02_UNAVAILABLE_REASON_LABELS[reason]
}

/** Posição fora do ranking: o contrato só acrescenta o resultado parcial, que não é comparável. */
export function unrankedReasonLabels(reason: Bi02UnrankedReason): { readonly short: string; readonly full: string } {
  if (reason === 'partial_result_not_comparable') {
    return {
      short: 'Resultado parcial',
      full: 'Resultado parcial não é comparável com resultados completos, por isso fica fora da ordenação. O valor conhecido e a base aparecem no detalhe.',
    }
  }
  return { short: SHORT_BI02_REASON_LABELS[reason], full: BI02_UNAVAILABLE_REASON_LABELS[reason] }
}

export const VOLUME_EXCLUSION_LABELS: Record<Bi02VolumeExclusionReason, string> = {
  ...BI02_NON_SALE_MOVEMENT_LABELS,
  duplicate_cycle_identity: 'Segundo evento de venda do mesmo ciclo (contado uma vez)',
  legacy_month_not_fully_inside_window: 'Mês legado só parcialmente dentro da janela (não se divide um mês)',
  legacy_competence_unknown: 'Legado sem mês de referência conhecida',
}

export const TURNOVER_EXCLUSION_LABELS: Record<Bi02TurnoverExclusionReason, string> = {
  missing_entry_date: 'Data de entrada ausente',
  entry_date_not_exact: 'Data de entrada aproximada (só o mês)',
  cycle_entry_not_proven: 'Entrada do ciclo não comprovada (revenda exige a entrada do próprio ciclo)',
  entry_after_sale: 'Entrada posterior à venda (data inconsistente)',
  physical_return_reversed: 'Venda desfeita por devolução física',
  legacy_without_exact_dates: 'Legado mensal sem datas exatas',
}

export const PROFITABILITY_EXCLUSION_LABELS: Record<Bi02ProfitabilityExclusionReason, string> = {
  cost_unknown: 'Custo desconhecido',
  revenue_unknown: 'Receita desconhecida (legado)',
  adjustment_cost_unknown: 'Ajuste pós-venda com custo desconhecido',
  physical_return_reversed: 'Venda desfeita por devolução física (fora das médias)',
}

export const SELL_THROUGH_EXCLUSION_LABELS: Record<Bi02SellThroughExclusionReason, string> = {
  duplicate_cohort_event: 'Evento repetido para a mesma unidade e ciclo (contado uma vez)',
  cohort_event_outside_window: 'Evento fora da janela',
}

export const SELL_THROUGH_NUMERATOR_LABELS: Record<Bi02SellThroughNumeratorExclusionReason, string> = {
  sale_not_in_proven_cohort: 'Venda de unidade fora da coorte comprovada',
  physical_return_reversed: 'Venda desfeita por devolução física',
}

export const TIEBREAKER_LABELS: Record<string, string> = {
  gross_units_descending: 'mais unidades brutas',
  mean_days_ascending: 'menor média de dias',
  sample_size_descending: 'maior amostra',
  cohort_size_descending: 'maior coorte',
  net_units_descending: 'mais unidades líquidas',
  total_profit_descending: 'maior lucro por mês de referência',
  group_key_ascending: 'chave do grupo em ordem crescente',
}

export function tiebreakerLabel(code: string): string {
  return TIEBREAKER_LABELS[code] ?? code
}

// ---------- Definições de cada ranking (unidade, base e regra de amostra) ----------

export type MetricBase = 'sales_cohort' | 'competence' | 'stock_cohort'

export interface RankingDefinition {
  readonly metric: Bi02RankingMetric
  readonly tabLabel: string
  readonly description: string
  readonly unit: string
  readonly base: MetricBase
  readonly baseLabel: string
  readonly baseNote: string
  /** Médias e percentuais respeitam a amostra mínima; volume e lucro total não. */
  readonly sampleRule: 'applies' | 'not_applicable'
}

const SALES_COHORT_NOTE =
  'Vendas efetivas dentro da janela, líquidas dos ajustes efetivos na janela. Não inclui ajustes de vendas anteriores.'

export const RANKING_DEFINITIONS: Record<Bi02RankingMetric, RankingDefinition> = {
  volume: {
    metric: 'volume',
    tabLabel: 'Mais vendidos',
    description: 'Unidades físicas por ciclo efetivamente vendidas, líquidas de devolução física.',
    unit: 'unidades físicas por ciclo (kit conta cada unidade; revenda é ciclo próprio)',
    base: 'sales_cohort',
    baseLabel: 'Coorte de vendas',
    baseNote: 'Reservas, propostas, trocas sem revenda, cancelamentos e descartes não contam e aparecem como exclusão.',
    sampleRule: 'not_applicable',
  },
  turnover: {
    metric: 'turnover',
    tabLabel: 'Giro mais rápido',
    description: 'Mediana de dias corridos entre a entrada conhecida do ciclo e a venda efetiva; menor primeiro.',
    unit: 'dias corridos',
    base: 'sales_cohort',
    baseLabel: 'Coorte de vendas com datas exatas',
    baseNote: 'Média e mediana usam a mesma amostra. Datas ausentes, mensais ou inconsistentes ficam excluídas, com motivo.',
    sampleRule: 'applies',
  },
  sell_through: {
    metric: 'sell_through',
    tabLabel: 'Sell-through',
    description: 'Vendas efetivas da própria coorte divididas pelas unidades aptas no início mais as entradas aptas no recorte.',
    unit: '% da coorte de estoque',
    base: 'stock_cohort',
    baseLabel: 'Coorte de estoque comprovada',
    baseNote: 'Sem evidência do início, das entradas ou dos estados, a taxa fica indisponível.',
    sampleRule: 'applies',
  },
  total_profit: {
    metric: 'total_profit',
    tabLabel: 'Maior lucro total',
    description: 'Lucro realizado por mês de referência: coorte de vendas mais ajustes efetivos na janela sobre vendas anteriores.',
    unit: 'R$ (centavos exatos)',
    base: 'competence',
    baseLabel: 'Mês de referência',
    baseNote:
      'Ajustes de vendas anteriores entram no grupo da venda original, na janela da data efetiva. Só resultados completos são ordenados.',
    sampleRule: 'not_applicable',
  },
  average_profit_per_unit: {
    metric: 'average_profit_per_unit',
    tabLabel: 'Maior lucro médio',
    description: 'Lucro da coorte de vendas dividido pelas unidades líquidas elegíveis, arredondado ao centavo.',
    unit: 'R$ por unidade líquida',
    base: 'sales_cohort',
    baseLabel: 'Coorte de vendas',
    baseNote: SALES_COHORT_NOTE,
    sampleRule: 'applies',
  },
  margin: {
    metric: 'margin',
    tabLabel: 'Maior margem',
    description: 'Soma do lucro dividida pela soma da receita líquida, ponderada pelo valor (receita positiva).',
    unit: '% da receita líquida',
    base: 'sales_cohort',
    baseLabel: 'Coorte de vendas',
    baseNote: SALES_COHORT_NOTE,
    sampleRule: 'applies',
  },
  roi: {
    metric: 'roi',
    tabLabel: 'Melhor ROI',
    description: 'Soma do lucro dividida pela soma do custo pertinente, positivo e completo.',
    unit: '% do custo',
    base: 'sales_cohort',
    baseLabel: 'Coorte de vendas',
    baseNote: SALES_COHORT_NOTE,
    sampleRule: 'applies',
  },
}

export const RANKING_ORDER: readonly Bi02RankingMetric[] = [
  'volume',
  'turnover',
  'sell_through',
  'total_profit',
  'average_profit_per_unit',
  'margin',
  'roi',
]

export const BASE_TAGS: Record<MetricBase, StateTag> = {
  sales_cohort: {
    id: 'base_sales_cohort',
    label: 'Base: coorte de vendas',
    shortLabel: 'Coorte de vendas',
    tone: 'action',
    icon: 'calendar',
    description: 'Vendas efetivas dentro da janela, líquidas dos ajustes efetivos na janela.',
  },
  competence: {
    id: 'base_competence',
    label: 'Base: mês de referência',
    shortLabel: 'Mês de referência',
    tone: 'gain',
    icon: 'check',
    description: 'Coorte de vendas mais ajustes efetivos na janela sobre vendas anteriores.',
  },
  stock_cohort: {
    id: 'base_stock_cohort',
    label: 'Base: coorte de estoque',
    shortLabel: 'Coorte de estoque',
    tone: 'neutral',
    icon: 'clock',
    description: 'Unidades aptas no início mais entradas aptas no recorte, por empresa, unidade e ciclo.',
  },
}

// ---------- Etiquetas de grupo e de cobertura ----------

const CLASSIFICATION_TAGS: Partial<Record<Bi02GroupClassification, StateTag>> = {
  pending_classification: {
    id: 'pending_classification',
    label: 'Classificação pendente',
    shortLabel: 'Pendente',
    tone: 'attention',
    icon: 'alert',
    description:
      'Registro legado sem alias oficial confirmado. Fica neste grupo explícito, sem ser unido a outro por semelhança de texto.',
  },
  unspecified_dimension: {
    id: 'unspecified_dimension',
    label: 'Dimensão não informada',
    shortLabel: 'Não informada',
    tone: 'nodata',
    icon: 'none',
    description: 'O cadastro não informa esta dimensão. O grupo é próprio e não recebe um valor inventado.',
  },
}

export function classificationTag(classification: Bi02GroupClassification): StateTag | null {
  return CLASSIFICATION_TAGS[classification] ?? null
}

export function coverageTag(coverage: Bi02CoverageSummary): StateTag {
  if (coverage.verified) {
    return {
      id: 'coverage_verified',
      label: 'Cobertura verificada',
      shortLabel: 'Verificada',
      tone: 'gain',
      icon: 'check',
      description: 'O recorte tem evidência declarada de cobertura completa.',
    }
  }
  const reason = coverage.reason ?? 'missing_period_coverage_evidence'
  return {
    id: `coverage_${reason}`,
    label: coverage.declared === 'partial' ? 'Cobertura parcial' : 'Cobertura não verificada',
    shortLabel: coverage.declared === 'partial' ? 'Parcial' : 'Não verificada',
    tone: 'attention',
    icon: 'alert',
    description: bi02ReasonLabel(reason),
  }
}

export function describeCoverage(coverage: Bi02CoverageSummary): string {
  if (coverage.verified) return 'Cobertura do recorte declarada como completa.'
  if (coverage.declared === 'not_provided') {
    return 'Nenhuma evidência de cobertura foi enviada com os dados. Nenhum total é apresentado como completo.'
  }
  if (coverage.declared === 'partial') {
    return 'A cobertura foi declarada parcial. Os totais mostram só o que é conhecido, e as razões ficam indisponíveis.'
  }
  return 'A cobertura foi declarada ausente. Nenhum total é apresentado como completo.'
}

// ---------- Métricas ----------

const NUMBER_FORMAT = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })

export function formatCount(value: number): string {
  return NUMBER_FORMAT.format(value)
}

export function formatDays(value: number): string {
  return `${NUMBER_FORMAT.format(value)} ${value === 1 ? 'dia' : 'dias'}`
}

function moneyTone(value: bigint): MetricDisplay['tone'] {
  return value < 0n ? 'negative' : value === 0n ? 'zero' : 'value'
}

function valueTone(value: number): MetricDisplay['tone'] {
  return value < 0 ? 'negative' : value === 0 ? 'zero' : 'value'
}

function unavailableDisplay(reason: Bi02UnavailableReason, extra = ''): MetricDisplay {
  const full = bi02ReasonLabel(reason)
  const note = extra ? `${full} ${extra}` : full
  return {
    tone: 'unavailable',
    text: SHORT_BI02_REASON_LABELS[reason],
    note,
    spoken: `Indisponível. ${note}`,
  }
}

function partialNote(known: number, unavailable: number, reason: Bi02UnavailableReason): string {
  return unavailable > 0
    ? `Parcial: ${known} de ${known + unavailable} registros com valor conhecido. ${bi02ReasonLabel(reason)}.`
    : `Parcial: ${bi02ReasonLabel(reason)}.`
}

/** Total em centavos exatos (`bigint`), com parcial e indisponível distintos do zero. */
export function describeBi02Money(metric: Bi02Metric<bigint>): MetricDisplay {
  if (metric.status === 'available') {
    const text = formatBrlCents(metric.value)
    return {
      tone: moneyTone(metric.value),
      text,
      note: '',
      spoken: metric.value < 0n ? `${text} (resultado negativo)` : text,
    }
  }
  if (metric.status === 'partial') {
    const text = formatBrlCents(metric.knownValue)
    const note = partialNote(metric.knownRecordCount, metric.unavailableRecordCount, metric.reason)
    return { tone: 'partial', text, note, spoken: `${text}, valor parcial. ${note}` }
  }
  return unavailableDisplay(metric.reason)
}

function describeSampled<T>(
  metric: Bi02SampledMetric<T>,
  format: (value: T) => string,
  tone: (value: T) => MetricDisplay['tone'],
  negativeLabel = 'resultado negativo',
): MetricDisplay {
  if (metric.status === 'available') {
    const text = format(metric.value)
    const t = tone(metric.value)
    return { tone: t, text, note: '', spoken: t === 'negative' ? `${text} (${negativeLabel})` : text }
  }
  if (metric.status === 'partial') {
    const text = format(metric.knownValue)
    const note = partialNote(metric.knownRecordCount, metric.unavailableRecordCount, metric.reason)
    return { tone: 'partial', text, note, spoken: `${text}, valor parcial. ${note}` }
  }
  if (metric.status === 'below_minimum_sample') {
    return unavailableDisplay(
      'below_minimum_sample',
      `Amostra de ${metric.sample.eligible} (mínimo configurado: ${metric.sample.minimum}).`,
    )
  }
  return unavailableDisplay(metric.reason)
}

export function describeBi02Percent(metric: Bi02SampledMetric<number>): MetricDisplay {
  return describeSampled(metric, formatPercent, valueTone)
}

export function describeBi02Days(metric: Bi02SampledMetric<number>): MetricDisplay {
  return describeSampled(metric, formatDays, valueTone)
}

export function describeBi02AverageProfit(metric: Bi02SampledMetric<Bi02AverageProfit>): MetricDisplay {
  return describeSampled(
    metric,
    (value) => formatBrlCents(value.roundedCents),
    (value) => moneyTone(value.roundedCents),
  )
}

export function describeSampleInfo(sample: {
  readonly eligible: number
  readonly excluded: number
  readonly minimum: number
  readonly meetsMinimum: boolean
}): string {
  const base = `${formatCount(sample.eligible)} elegível(is), ${formatCount(sample.excluded)} excluída(s), mínimo ${formatCount(sample.minimum)}`
  return sample.meetsMinimum ? base : `${base}: abaixo do mínimo`
}

/** Valor de ordenação do ranking, lido do grupo; a posição e o empate vêm do contrato. */
export function rankingValueDisplay(group: Bi02GroupAnalytics, metric: Bi02RankingMetric): MetricDisplay {
  switch (metric) {
    case 'volume': {
      const text = `${formatCount(group.volume.netUnits)} un.`
      return { tone: group.volume.netUnits === 0 ? 'zero' : 'value', text, note: '', spoken: `${group.volume.netUnits} unidades líquidas` }
    }
    case 'turnover':
      return describeBi02Days(group.turnover.medianDays)
    case 'sell_through':
      return describeBi02Percent(group.sellThrough.ratePercent)
    case 'total_profit':
      return describeBi02Money(group.profitability.totalProfitCents)
    case 'average_profit_per_unit':
      return describeBi02AverageProfit(group.profitability.averageProfitPerUnit)
    case 'margin':
      return describeBi02Percent(group.profitability.marginPercent)
    case 'roi':
      return describeBi02Percent(group.profitability.roiPercent)
  }
}

/** Amostra que sustenta o valor de ordenação, para a coluna de amostra. */
export function rankingSampleText(group: Bi02GroupAnalytics, metric: Bi02RankingMetric): string {
  switch (metric) {
    case 'volume':
      return `${formatCount(group.volume.grossUnits)} bruta(s)`
    case 'turnover':
      return describeSampleInfo(group.turnover.medianDays.sample)
    case 'sell_through':
      return describeSampleInfo(group.sellThrough.ratePercent.sample)
    case 'total_profit':
      return `${formatCount(group.profitability.netUnits)} líquida(s) na coorte`
    case 'average_profit_per_unit':
      return describeSampleInfo(group.profitability.averageProfitPerUnit.sample)
    case 'margin':
      return describeSampleInfo(group.profitability.marginPercent.sample)
    case 'roi':
      return describeSampleInfo(group.profitability.roiPercent.sample)
  }
}

/** Texto do aviso de lacuna: considera filtros estreitos e a fonte legada. */
export function unattributedGapMessage(report: Bi02RankingsReport): string {
  const { profitCoverage } = report
  const count = report.unattributedAdjustments.count
  const noun = count === 1 ? 'ajuste' : 'ajustes'
  if (report.scope.source === 'legacy') {
    return 'O histórico legado não tem ajustes posteriores à venda; não há lacuna de atribuição nesta fonte.'
  }
  if (profitCoverage.narrowFilterActive) {
    return `${formatCount(count)} ${noun} da empresa sem venda comprovada. Eles não têm categoria, marca nem condição, então não é possível dizer se pertencem ao recorte filtrado: o lucro por mês de referência dos grupos pode estar incompleto, e o valor abaixo é da empresa inteira, não deste filtro.`
  }
  return `${formatCount(count)} ${noun} da empresa sem venda comprovada ficam fora dos grupos: o lucro total por mês de referência dos grupos pode estar incompleto. O valor abaixo não foi somado a nenhum grupo.`
}
