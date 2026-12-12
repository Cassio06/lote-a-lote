/**
 * Modelo de apresentação do Painel (BI-04).
 *
 * Só traduz o `Bi04DashboardReport` para rótulos, estados e a ordem do que a tela mostra, e monta
 * a consulta a partir dos controles. Nenhum valor financeiro é somado, derivado ou preenchido aqui:
 * valor ausente continua ausente, parcial continua parcial e zero confirmado não vira "sem dado".
 */
import {
  ANALYTICS_DATA_SOURCE_LABELS,
  BI02_DEFAULT_MIN_SAMPLE,
  BI02_UNAVAILABLE_REASON_LABELS,
  BI03_GAP_REASON_LABELS,
  BI04_POSITION_UNAVAILABLE_LABELS,
  BI04_SOURCE_UNAVAILABLE_LABELS,
  buildBi04ExportDocument,
  METRIC_UNAVAILABLE_REASON_LABELS,
  serializeBi04ExportToCsv,
  serializeBi04ExportToJson,
  type AnalyticsDataSource,
  type Bi04DashboardFilters,
  type Bi04DashboardQuery,
  type Bi04DashboardReport,
  type Bi04DrillDownLink,
  type Bi04FilterKey,
  type Bi04PositionMetric,
  type Bi04QuickAction,
  type CompetenceMonthKey,
  type MetricValue,
} from '../../analytics'
import type { MonetaryCoverageAggregate } from '../../alerts/types'
import { formatBrlCents, ITEM_CONDITION_LABELS } from '../../domain/acquisitions'
import type { AggregateMoneyCents, ItemCondition } from '../../domain/contracts'
import { SALE_CHANNEL_LABELS, type SaleChannel } from '../../domain/sales'
import { formatPercent, monthLabel } from '../analytics/analyticsModel'

// ---------- Datas e meses ----------

export function formatDay(day: string): string {
  const [year, month, date] = day.split('-')
  return year && month && date ? `${date}/${month}/${year}` : day
}

export function shiftMonth(key: CompetenceMonthKey, delta: number): CompetenceMonthKey {
  const [year, month] = key.split('-').map(Number) as [number, number]
  const total = year * 12 + (month - 1) + delta
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}` as CompetenceMonthKey
}

// ---------- Consulta e rascunho dos controles ----------

/** Seis meses de competência até o mês do dia de negócio e o caixa do mês corrente. */
export function createDefaultDashboardQuery(businessDate: string): Bi04DashboardQuery {
  const month = businessDate.slice(0, 7) as CompetenceMonthKey
  return {
    source: 'operational',
    startMonth: shiftMonth(month, -5),
    endMonth: month,
    focusMonth: null,
    cashWindow: { startDate: `${month}-01`, endDate: businessDate },
    rankingGroupBy: 'category',
    rankingMetric: 'total_profit',
    acquisitionRankingMetric: 'realizedProfit',
    filters: {},
  }
}

export interface FilterDraft {
  readonly source: AnalyticsDataSource
  readonly startMonth: string
  readonly endMonth: string
  readonly cashStart: string
  readonly cashEnd: string
  readonly category: string
  readonly brand: string
  readonly condition: ItemCondition | 'all'
  readonly salesChannel: SaleChannel | 'all'
  readonly minSample: string
}

export function draftFromQuery(query: Bi04DashboardQuery): FilterDraft {
  return {
    source: query.source,
    startMonth: query.startMonth,
    endMonth: query.endMonth,
    cashStart: query.cashWindow.startDate,
    cashEnd: query.cashWindow.endDate,
    category: query.filters?.category ?? '',
    brand: query.filters?.brand ?? '',
    condition: query.filters?.condition ?? 'all',
    salesChannel: query.filters?.salesChannel ?? 'all',
    minSample: String(query.filters?.minSample ?? BI02_DEFAULT_MIN_SAMPLE),
  }
}

export function isDraftDirty(draft: FilterDraft, query: Bi04DashboardQuery): boolean {
  const applied = draftFromQuery(query)
  return (Object.keys(applied) as (keyof FilterDraft)[]).some((key) => draft[key].trim() !== applied[key].trim())
}

export interface DraftErrors {
  readonly months?: string
  readonly cash?: string
  readonly minSample?: string
}

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
/** Limite de leitura da tela; janelas maiores são análise, não início do dia. */
export const MAX_DASHBOARD_MONTHS = 24

export function validateDraft(draft: FilterDraft): DraftErrors {
  const errors: { months?: string; cash?: string; minSample?: string } = {}
  if (!MONTH_PATTERN.test(draft.startMonth) || !MONTH_PATTERN.test(draft.endMonth)) {
    errors.months = 'Informe o mês inicial e o final.'
  } else if (draft.startMonth > draft.endMonth) {
    errors.months = 'O mês inicial vem depois do final.'
  } else if (shiftMonth(draft.startMonth as CompetenceMonthKey, MAX_DASHBOARD_MONTHS - 1) < draft.endMonth) {
    errors.months = `Use no máximo ${MAX_DASHBOARD_MONTHS} meses de competência.`
  }
  if (!DAY_PATTERN.test(draft.cashStart) || !DAY_PATTERN.test(draft.cashEnd)) {
    errors.cash = 'Informe as duas datas da janela de caixa.'
  } else if (draft.cashStart > draft.cashEnd) {
    errors.cash = 'A janela de caixa começa depois do fim.'
  }
  if (!/^\d+$/.test(draft.minSample.trim()) || Number(draft.minSample) < 1) {
    errors.minSample = 'A amostra mínima é um número inteiro a partir de 1.'
  }
  return errors
}

/** Só chame com um rascunho sem erros. Aquisição, agrupamento e métricas vêm da consulta atual. */
export function queryFromDraft(draft: FilterDraft, current: Bi04DashboardQuery): Bi04DashboardQuery {
  const startMonth = draft.startMonth as CompetenceMonthKey
  const endMonth = draft.endMonth as CompetenceMonthKey
  const focus = current.focusMonth
  const filters: Bi04DashboardFilters = {
    ...(current.filters?.acquisitionId ? { acquisitionId: current.filters.acquisitionId } : {}),
    ...(draft.category.trim() ? { category: draft.category.trim() } : {}),
    ...(draft.brand.trim() ? { brand: draft.brand.trim() } : {}),
    ...(draft.condition !== 'all' ? { condition: draft.condition } : {}),
    ...(draft.salesChannel !== 'all' ? { salesChannel: draft.salesChannel } : {}),
    ...(Number(draft.minSample) !== BI02_DEFAULT_MIN_SAMPLE ? { minSample: Number(draft.minSample) } : {}),
  }
  return {
    ...current,
    source: draft.source,
    startMonth,
    endMonth,
    focusMonth: focus && focus >= startMonth && focus <= endMonth ? focus : null,
    cashWindow: { startDate: draft.cashStart, endDate: draft.cashEnd },
    filters,
  }
}

// ---------- Rótulos ----------

export const FILTER_LABELS: Record<Bi04FilterKey, string> = {
  category: 'categoria',
  brand: 'marca',
  condition: 'condição',
  salesChannel: 'canal',
  acquisitionId: 'aquisição',
  minSample: 'amostra mínima',
}

export function filterList(keys: readonly Bi04FilterKey[]): string {
  return keys.map((key) => FILTER_LABELS[key]).join(', ')
}

/** Cada filtro em vigor no relatório exibido, com o valor que o contrato normalizou. */
export function activeFilterChips(report: Bi04DashboardReport): readonly { readonly key: Bi04FilterKey; readonly text: string }[] {
  const f = report.filters
  const chips: { key: Bi04FilterKey; text: string }[] = []
  if (f.category !== null) chips.push({ key: 'category', text: `Categoria: ${f.category}` })
  if (f.brand !== null) chips.push({ key: 'brand', text: `Marca: ${f.brand}` })
  if (f.condition !== 'all') chips.push({ key: 'condition', text: `Condição: ${ITEM_CONDITION_LABELS[f.condition]}` })
  if (f.salesChannel !== 'all') chips.push({ key: 'salesChannel', text: `Canal: ${SALE_CHANNEL_LABELS[f.salesChannel]}` })
  if (f.acquisitionId !== null) {
    const title = report.rankings.bi03.lotTitlesById[f.acquisitionId] ?? f.acquisitionId
    chips.push({ key: 'acquisitionId', text: `Somente a aquisição ${title}` })
  }
  if (f.minSample !== BI02_DEFAULT_MIN_SAMPLE) chips.push({ key: 'minSample', text: `Amostra mínima: ${f.minSample}` })
  return chips
}

export function sourceLabel(source: AnalyticsDataSource): string {
  return ANALYTICS_DATA_SOURCE_LABELS[source]
}

const REASON_LABELS: Readonly<Record<string, string>> = {
  ...BI03_GAP_REASON_LABELS,
  ...BI02_UNAVAILABLE_REASON_LABELS,
  ...METRIC_UNAVAILABLE_REASON_LABELS,
  ...BI04_SOURCE_UNAVAILABLE_LABELS,
  ...BI04_POSITION_UNAVAILABLE_LABELS,
  legacy_history_does_not_create_cash_entries: 'Histórico legado não gera movimentações de caixa',
}

export function reasonText(reason: string | null | undefined): string {
  return (reason && REASON_LABELS[reason]) || 'Motivo não informado pela fonte'
}

// ---------- Valores exibidos ----------

export type FigureState = 'value' | 'confirmed_zero' | 'partial' | 'unavailable'

export interface Figure {
  readonly state: FigureState
  readonly text: string
  /** Motivo ou ressalva; sempre presente quando parcial ou indisponível. */
  readonly note: string | null
  readonly negative: boolean
}

export function unavailableFigure(reason: string | null | undefined): Figure {
  return { state: 'unavailable', text: 'Indisponível', note: reasonText(reason), negative: false }
}

export function moneyFigure(cents: AggregateMoneyCents, options: { readonly confirmedZero?: boolean; readonly note?: string } = {}): Figure {
  const confirmed = options.confirmedZero === true && cents === 0n
  return {
    state: confirmed ? 'confirmed_zero' : 'value',
    text: formatBrlCents(cents),
    note: confirmed ? (options.note ?? 'Zero confirmado') : (options.note ?? null),
    negative: cents < 0n,
  }
}

export function optionalMoneyFigure(cents: AggregateMoneyCents | null, reason: string | null): Figure {
  return cents === null ? unavailableFigure(reason) : moneyFigure(cents)
}

export function metricFigure(metric: MetricValue<AggregateMoneyCents>, confirmedZero = false): Figure {
  if (metric.status === 'available') return moneyFigure(metric.value, { confirmedZero })
  if (metric.status === 'partial') {
    return {
      state: 'partial',
      text: formatBrlCents(metric.knownValue),
      note: reasonText(metric.reason),
      negative: metric.knownValue < 0n,
    }
  }
  return unavailableFigure(metric.reason)
}

export function positionFigure(metric: Bi04PositionMetric<AggregateMoneyCents>): Figure {
  if (metric.status === 'available') return moneyFigure(metric.value, { confirmedZero: metric.isConfirmedZero })
  if (metric.status === 'partial') {
    return {
      state: 'partial',
      text: formatBrlCents(metric.knownValue),
      note: reasonText(metric.reason),
      negative: metric.knownValue < 0n,
    }
  }
  return unavailableFigure(metric.reason)
}

export function percentFigure(metric: MetricValue<number>): Figure {
  if (metric.status === 'available') {
    return { state: 'value', text: formatPercent(metric.value), note: null, negative: metric.value < 0 }
  }
  if (metric.status === 'partial') {
    return { state: 'partial', text: formatPercent(metric.knownValue), note: reasonText(metric.reason), negative: metric.knownValue < 0 }
  }
  return unavailableFigure(metric.reason)
}

/** Custo e preço anunciado em estoque, com a cobertura que o contrato declarou. */
export function aggregateFigure(aggregate: MonetaryCoverageAggregate | null, fallbackReason: string | null): Figure {
  if (!aggregate) return unavailableFigure(fallbackReason)
  if (aggregate.coverageStatus === 'empty') {
    return { state: 'confirmed_zero', text: formatBrlCents(0n), note: 'Sem itens em estoque', negative: false }
  }
  if (aggregate.coverageStatus === 'complete' && aggregate.completeTotalCents !== null) {
    const confirmed = aggregate.completeTotalCents === 0n && aggregate.declaredZeroItemCount === aggregate.itemCount
    return moneyFigure(aggregate.completeTotalCents, { confirmedZero: confirmed })
  }
  if (aggregate.coverageStatus === 'partial' && aggregate.knownSubtotalCents !== null) {
    return {
      state: 'partial',
      text: formatBrlCents(aggregate.knownSubtotalCents),
      note: `${aggregate.knownItemCount} de ${aggregate.itemCount} unidades com valor conhecido`,
      negative: false,
    }
  }
  return { state: 'unavailable', text: 'Indisponível', note: 'Nenhuma unidade com valor conhecido', negative: false }
}

export function countText(value: number | null): string {
  return value === null ? 'Indisponível' : String(value)
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

// ---------- Ações do dia ----------

export interface AttentionItem {
  readonly id: string
  readonly tone: 'attention' | 'action'
  readonly text: string
  readonly link: Bi04DrillDownLink
}

export interface AttentionSummary {
  readonly items: readonly AttentionItem[]
  /** Fontes que não responderam: sem elas não se pode afirmar que não há pendências. */
  readonly unchecked: readonly string[]
}

/** Só conta o que o relatório já traz; a ordem é a de urgência para o dia. */
export function attentionSummary(report: Bi04DashboardReport): AttentionSummary {
  const items: AttentionItem[] = []
  const { commitments, drillDowns: finance } = report.finance
  const stock = report.stockAndAlerts
  const push = (id: string, count: number | null, tone: AttentionItem['tone'], text: (n: number) => string, link: Bi04DrillDownLink) => {
    if (count !== null && count > 0) items.push({ id, tone, text: text(count), link })
  }

  const critical = stock.alerts?.actionableByBand.critical ?? null
  push('critical-alerts', critical, 'attention', (n) => plural(n, 'alerta crítico de estoque parado', 'alertas críticos de estoque parado'), stock.drillDowns.criticalAlerts)
  push(
    'alerts',
    stock.alerts ? stock.alerts.actionableCount - (critical ?? 0) : null,
    'action',
    (n) => plural(n, 'outro alerta de estoque na fila', 'outros alertas de estoque na fila'),
    stock.drillDowns.alerts,
  )
  push('payables-overdue', commitments.payablesOverdueCount, 'attention', (n) => {
    const total = commitments.payablesOverdueCents
    return `${plural(n, 'conta vencida a pagar', 'contas vencidas a pagar')}${total !== null ? ` · ${formatBrlCents(total)}` : ''}`
  }, finance.payables)
  push('receivables-overdue', commitments.receivablesOverdueCount, 'attention', (n) => plural(n, 'recebível vencido', 'recebíveis vencidos'), {
    ...finance.receivables,
    supportedParams: { receivableStatus: 'overdue' },
  })
  push('reservations-expired', commitments.expiredPendingReservationCount, 'attention', (n) => plural(n, 'reserva vencida aguardando decisão', 'reservas vencidas aguardando decisão'), finance.reservations)
  push('sale-charges', commitments.saleChargesPendingCount, 'action', (n) => plural(n, 'venda com encargo em aberto', 'vendas com encargos em aberto'), {
    ...finance.receivables,
    targetView: 'sale_charges',
    label: 'Abrir vendas com encargos pendentes',
  })
  push('cost-missing', stock.costMissingCount, 'action', (n) => plural(n, 'peça sem custo apurado', 'peças sem custo apurado'), stock.drillDowns.stock)
  push('price-missing', stock.priceMissingCount, 'action', (n) => plural(n, 'peça sem preço anunciado', 'peças sem preço anunciado'), stock.drillDowns.stock)

  const currentMonth = report.temporalAxes.positionDate.slice(0, 7)
  const openPastMonths = report.result.series.filter(
    (point) => point.competenceKey < currentMonth && point.closingStatus !== 'closed' && point.coverageStatus !== 'no_data',
  )
  if (openPastMonths.length > 0) {
    items.push({
      id: 'closing',
      tone: 'action',
      text: `${plural(openPastMonths.length, 'mês anterior sem fechamento conferido', 'meses anteriores sem fechamento conferido')}: ${openPastMonths.map((p) => monthLabel(p.competenceKey)).join(', ')}`,
      link: report.result.drillDown,
    })
  }

  const unchecked: string[] = []
  if (report.result.series.length === 0) unchecked.push('fechamento mensal')
  if (!stock.alerts) unchecked.push('alertas de estoque')
  if (stock.costMissingCount === null) unchecked.push('estoque')
  if (commitments.payablesOverdueCount === null) unchecked.push('contas a pagar')
  if (commitments.receivablesOverdueCount === null) unchecked.push('vendas e recebíveis')
  if (commitments.expiredPendingReservationCount === null) unchecked.push('reservas')
  return { items, unchecked }
}

/** Cadastros continuam disponíveis mesmo sem relatório: não dependem de nenhum número. */
export const REGISTER_ACTIONS: readonly Bi04QuickAction[] = (
  [
    ['new_acquisition', 'Registrar aquisição', 'aquisicoes', 'Nova aquisição'],
    ['new_sale', 'Registrar venda', 'vendas', 'Nova venda'],
    ['new_reservation', 'Nova reserva', 'reservas', 'Nova reserva'],
  ] as const
).map(([id, label, targetSection, linkLabel]) => ({
  id,
  label,
  link: { targetSection, targetView: id, label: linkLabel, supportedParams: {}, omittedFilters: [] },
}))

// ---------- Exportação ----------

export interface DashboardFile {
  readonly filename: string
  readonly mimeType: string
  readonly content: string
}

/** Arquivo do relatório exibido: o documento e os serializadores são os do contrato. */
export function buildDashboardFile(
  report: Bi04DashboardReport,
  format: 'csv' | 'json',
  options: { readonly companyName?: string | null; readonly exportedAt: string },
): DashboardFile {
  const document = buildBi04ExportDocument(report, {
    companyName: options.companyName ?? null,
    exportedAt: options.exportedAt,
  })
  const stem = `painel-${report.source}-posicao-${report.temporalAxes.positionDate}`
  if (format === 'json') {
    return { filename: `${stem}.json`, mimeType: 'application/json;charset=utf-8', content: serializeBi04ExportToJson(document) }
  }
  const csv = serializeBi04ExportToCsv(document, { includeBom: true })
  return { filename: `${stem}.csv`, mimeType: csv.mimeType, content: csv.content }
}

export function downloadFile(file: DashboardFile): void {
  const url = URL.createObjectURL(new Blob([file.content], { type: file.mimeType }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = file.filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}
