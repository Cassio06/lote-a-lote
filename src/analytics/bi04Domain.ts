import { formatBrlCents } from '../domain/acquisitions'
import type { AggregateMoneyCents, CurrencyCode } from '../domain/contracts'
import {
  MONETARY_COVERAGE_STATUS_LABELS,
  type MonetaryCoverageAggregate,
  type StockAgingReport,
  type StockAlertListCounts,
} from '../alerts/types'
import type { FinancialOverview } from '../finance/types'
import type { InventoryTotals } from '../inventory/types'
import type { PersistedOpeningState } from '../migration/openingTypes'
import type { ReservationTotalsSummary } from '../reservations/types'
import type { SaleTotalsSummary } from '../sales/types'
import {
  BI02_DEFAULT_MIN_SAMPLE,
  BI02_RANKING_METRIC_LABELS,
  BI02_UNAVAILABLE_REASON_LABELS,
  type Bi02GroupBy,
  type Bi02Ranking,
  type Bi02RankingMetric,
  type Bi02RankingsReport,
  type Bi02RankingsResponse,
  type Bi02UnavailableReason,
} from './bi02Types'
import { parseBi02IsoDay } from './bi02Domain'
import {
  BI03_EXCLUSION_REASON_LABELS,
  BI03_GAP_REASON_LABELS,
  type Bi03GapReason,
  type Bi03Metric,
  type Bi03PerformanceReport,
  type Bi03Ranking,
  type Bi03RankingMetric,
} from './bi03Types'
import {
  computeAggregateRatioPercent,
  compareCompetenceMonthKeys,
  enumerateCompetenceMonths,
  formatCompetenceMonthKey,
  getActiveUnsupportedCashFilters,
  getActiveUnsupportedLegacyFilters,
  parseCompetenceMonthKey,
  resolveBusinessDateInTimezone,
} from './domain'
import {
  ANALYTICS_DATA_SOURCE_LABELS,
  METRIC_UNAVAILABLE_REASON_LABELS,
  PERIOD_CLOSING_STATUS_LABELS,
  PERIOD_COVERAGE_STATUS_LABELS,
  RESULT_AFTER_GENERAL_EXPENSES_UNAVAILABLE_REASON_LABELS,
  type AnalyticsDataSource,
  type CompetenceMonthKey,
  type LegacyMonthlyCompetencePoint,
  type MetricUnavailableReason,
  type MetricValue,
  type MonthlyAnalyticsQuery,
  type MonthlyAnalyticsResponse,
  type OperationalMonthlyCompetencePoint,
} from './types'
import {
  evaluateOpeningCashPositionProof,
  type OpeningCashSingleSnapshotRead,
} from './bi04OpeningCashProof'
import {
  BI04_CONTRACT_VERSION,
  BI04_EXPORT_SCHEMA_VERSION,
  BI04_POSITION_UNAVAILABLE_LABELS,
  BI04_SOURCE_UNAVAILABLE_LABELS,
  Bi04ValidationError,
  type Bi04Bi02GroupMeta,
  type Bi04Bi02PanelSection,
  type Bi04Bi03PanelSection,
  type Bi04BusinessPositionGap,
  type Bi04BusinessPositionSection,
  type Bi04CompetenceMonthView,
  type Bi04ConditionalMig04SnapshotView,
  type Bi04ConditionalMig04Snapshots,
  type Bi04ConsolidationGap,
  type Bi04ConsolidationGapCode,
  type Bi04CsvExportOptions,
  type Bi04CsvExportResult,
  type Bi04DashboardInputs,
  type Bi04DashboardQuery,
  type Bi04DashboardReport,
  type Bi04DrillDownLink,
  type Bi04ExportDocument,
  type Bi04ExportOptions,
  type Bi04ExportRow,
  type Bi04ExportValueState,
  type Bi04FilterKey,
  type Bi04FilterScope,
  type Bi04FinanceSection,
  type Bi04HistoricalEquitySnapshot,
  type Bi04InProgressLotHighlight,
  type Bi04Mig03PersistedProofSummary,
  type Bi04NormalizedFilters,
  type Bi04OpeningBalanceSnapshot,
  type Bi04LateCashEntryProbe,
  type Bi04PostCutoffCashInput,
  type Bi04PendingDecisionNote,
  type Bi04PositionComponentsSnapshot,
  type Bi04PeriodRollupSummary,
  type Bi04PositionMetric,
  type Bi04PositionUnavailableReason,
  type Bi04QuickAction,
  type Bi04ReconciledEvidenceInput,
  type Bi04ReconciledMonthEvaluation,
  type Bi04ReconciledMonthProofInput,
  type Bi04ReconciledSection,
  type Bi04ResultSection,
  type Bi04SourceInput,
  type Bi04SourceUnavailableReason,
  type Bi04StockAndAlertsSection,
  type Bi04StraddlingCompetenceHighlight,
  type Bi04TemporalAxes,
  type Bi04TurnoverSummary,
} from './bi04Types'
import { evaluateBi04MonthlyHistoryIntegrity } from './bi04MonthlyHistoryEvidence'
import {
  BI04_MONTHLY_SALES_BLOCK_LABELS,
  BI04_MONTHLY_SALES_NO_DATA_LABEL,
  BI04_MONTHLY_SALES_SCOPE_NOTE,
  evaluateBi04MonthlySalesValues,
  type Bi04MonthlySalesValues,
} from './bi04MonthlySalesValues'

// =============================================================================
// Validação, eixos temporais e escopo de filtros
// =============================================================================

function assertNonEmptyCompanyId(companyId: string): void {
  if (!companyId || companyId.trim().length === 0) {
    throw new Bi04ValidationError('invalid_company_id', 'companyId obrigatório na consulta da BI-04.')
  }
}

function assertSameCompany(expectedCompanyId: string, actualCompanyId: string, sourceLabel: string): void {
  if (actualCompanyId !== expectedCompanyId) {
    throw new Bi04ValidationError(
      'cross_company_record',
      `Isolamento violado: ${sourceLabel} pertence à empresa "${actualCompanyId}", esperada "${expectedCompanyId}".`,
    )
  }
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function resolveBi04CompetenceWindow(startMonth: CompetenceMonthKey, endMonth: CompetenceMonthKey): {
  readonly startDate: string
  readonly endDate: string
} {
  const start = parseCompetenceMonthKey(startMonth)
  const end = parseCompetenceMonthKey(endMonth)
  const lastDay = String(lastDayOfMonth(end.competenceYear, end.competenceMonth)).padStart(2, '0')
  return {
    startDate: `${start.competenceKey}-01`,
    endDate: `${end.competenceKey}-${lastDay}`,
  }
}

function extractMonthFromIsoDate(isoDate: string): CompetenceMonthKey {
  parseBi02IsoDay(isoDate, 'data ISO')
  return isoDate.slice(0, 7) as CompetenceMonthKey
}

function isMidMonthDate(isoDate: string): boolean {
  parseBi02IsoDay(isoDate, 'data de corte')
  const year = Number(isoDate.slice(0, 4))
  const month = Number(isoDate.slice(5, 7))
  const day = Number(isoDate.slice(8, 10))
  return day < lastDayOfMonth(year, month)
}

export function resolveBi04TemporalAxes(params: {
  readonly timezone?: string | null
  readonly businessDate: string
  readonly query: Bi04DashboardQuery
}): Bi04TemporalAxes {
  const { resolvedTimezone } = resolveBusinessDateInTimezone(params.timezone)
  try {
    parseBi02IsoDay(params.businessDate, 'businessDate')
  } catch (err) {
    throw new Bi04ValidationError(
      'invalid_position_date',
      err instanceof Error ? err.message : 'businessDate inválido.',
    )
  }

  const positionDate = params.query.positionDate?.trim() || params.businessDate
  try {
    parseBi02IsoDay(positionDate, 'positionDate')
  } catch (err) {
    throw new Bi04ValidationError(
      'invalid_position_date',
      err instanceof Error ? err.message : 'positionDate inválido.',
    )
  }

  const months = enumerateCompetenceMonths(params.query.startMonth, params.query.endMonth)
  const startMonth = months[0]!.competenceKey
  const endMonth = months[months.length - 1]!.competenceKey

  let cashStartDay: number
  let cashEndDay: number
  try {
    cashStartDay = parseBi02IsoDay(params.query.cashWindow.startDate, 'cashWindow.startDate')
    cashEndDay = parseBi02IsoDay(params.query.cashWindow.endDate, 'cashWindow.endDate')
  } catch (err) {
    throw new Bi04ValidationError(
      'invalid_date_window',
      err instanceof Error ? err.message : 'Janela de caixa inválida.',
    )
  }
  if (cashStartDay > cashEndDay) {
    throw new Bi04ValidationError(
      'invalid_date_window',
      `Janela de caixa inválida: início (${params.query.cashWindow.startDate}) posterior ao fim (${params.query.cashWindow.endDate}).`,
    )
  }

  let focusMonth: CompetenceMonthKey
  if (params.query.focusMonth) {
    let parsedFocus: CompetenceMonthKey
    try {
      parsedFocus = parseCompetenceMonthKey(params.query.focusMonth).competenceKey
    } catch (err) {
      throw new Bi04ValidationError(
        'invalid_focus_month',
        err instanceof Error ? err.message : 'focusMonth inválido.',
      )
    }
    if (
      compareCompetenceMonthKeys(parsedFocus, startMonth) < 0 ||
      compareCompetenceMonthKeys(parsedFocus, endMonth) > 0
    ) {
      throw new Bi04ValidationError(
        'invalid_focus_month',
        `focusMonth (${parsedFocus}) precisa estar dentro de ${startMonth}..${endMonth}.`,
      )
    }
    focusMonth = parsedFocus
  } else {
    const businessMonth = extractMonthFromIsoDate(positionDate)
    focusMonth =
      compareCompetenceMonthKeys(businessMonth, startMonth) >= 0 &&
      compareCompetenceMonthKeys(businessMonth, endMonth) <= 0
        ? businessMonth
        : endMonth
  }

  return {
    positionDate,
    timezone: resolvedTimezone,
    competencePeriod: {
      startMonth,
      endMonth,
      focusMonth,
    },
    cashWindow: {
      startDate: params.query.cashWindow.startDate,
      endDate: params.query.cashWindow.endDate,
      basis: 'effective_cash_date',
    },
  }
}

export function normalizeBi04Filters(raw: Bi04DashboardQuery['filters']): Bi04NormalizedFilters {
  const minSample = raw?.minSample ?? BI02_DEFAULT_MIN_SAMPLE
  if (!Number.isInteger(minSample) || minSample < 1) {
    throw new Bi04ValidationError(
      'invalid_min_sample',
      `minSample deve ser inteiro positivo >= 1; recebido: ${String(minSample)}.`,
    )
  }
  return {
    category: raw?.category?.trim() || null,
    brand: raw?.brand?.trim() || null,
    condition: raw?.condition ?? 'all',
    salesChannel: raw?.salesChannel ?? 'all',
    acquisitionId: raw?.acquisitionId?.trim() || null,
    minSample,
  }
}

function getActiveFilterKeys(filters: Bi04NormalizedFilters): readonly Bi04FilterKey[] {
  const active: Bi04FilterKey[] = []
  if (filters.category !== null) active.push('category')
  if (filters.brand !== null) active.push('brand')
  if (filters.condition !== 'all') active.push('condition')
  if (filters.salesChannel !== 'all') active.push('salesChannel')
  if (filters.acquisitionId !== null) active.push('acquisitionId')
  if (filters.minSample !== BI02_DEFAULT_MIN_SAMPLE) active.push('minSample')
  return active
}

function buildFilterScope(
  activeKeys: readonly Bi04FilterKey[],
  supportedKeys: readonly Bi04FilterKey[],
  noteWhenIgnored: string,
): Bi04FilterScope {
  const supported = new Set<Bi04FilterKey>(supportedKeys)
  const appliedFilters = activeKeys.filter((k) => supported.has(k))
  const ignoredFilters = activeKeys.filter((k) => !supported.has(k))
  return {
    appliedFilters,
    ignoredFilters,
    note: ignoredFilters.length > 0 ? noteWhenIgnored : null,
  }
}

export function getBi04UnsupportedLegacyFilters(
  source: AnalyticsDataSource,
  filters: Bi04NormalizedFilters,
  temporal: Bi04TemporalAxes,
): readonly Bi04FilterKey[] {
  if (source !== 'legacy') return []
  const bi01Query: MonthlyAnalyticsQuery = {
    source: 'legacy',
    startMonth: temporal.competencePeriod.startMonth,
    endMonth: temporal.competencePeriod.endMonth,
    acquisitionId: filters.acquisitionId,
    category: filters.category,
    condition: filters.condition,
    salesChannel: filters.salesChannel,
  }
  const unsupported: Bi04FilterKey[] = [...getActiveUnsupportedLegacyFilters(bi01Query)]
  if (filters.brand !== null) unsupported.push('brand')
  return unsupported
}

function buildQuickActions(
  filters: Bi04NormalizedFilters,
  monthlyLink: Bi04DrillDownLink,
): readonly Bi04QuickAction[] {
  const activeKeys = getActiveFilterKeys(filters)
  const stockOmitted = activeKeys.filter((k) => k !== 'category' && k !== 'condition')
  const alertsOmitted = activeKeys.filter((k) => k !== 'category')
  return [
    {
      id: 'new_acquisition',
      label: 'Registrar aquisição',
      link: {
        targetSection: 'aquisicoes',
        targetView: 'new_acquisition',
        label: 'Nova aquisição',
        supportedParams: {},
        omittedFilters: activeKeys,
      },
    },
    {
      id: 'new_sale',
      label: 'Registrar venda',
      link: {
        targetSection: 'vendas',
        targetView: 'new_sale',
        label: 'Nova venda',
        supportedParams: {},
        omittedFilters: activeKeys,
      },
    },
    {
      id: 'new_reservation',
      label: 'Nova reserva',
      link: {
        targetSection: 'reservas',
        targetView: 'new_reservation',
        label: 'Nova reserva',
        supportedParams: {},
        omittedFilters: activeKeys,
      },
    },
    {
      id: 'open_stock',
      label: 'Consultar estoque',
      link: {
        targetSection: 'estoque',
        targetView: 'physical_stock',
        label: 'Estoque físico',
        supportedParams: {
          status: 'physical',
          category: filters.category,
          condition: filters.condition,
        },
        omittedFilters: stockOmitted,
      },
    },
    {
      id: 'open_alerts',
      label: 'Alertas de estoque',
      link: {
        targetSection: 'alertas',
        targetView: 'actionable_alerts',
        label: 'Fila de alertas',
        supportedParams: {
          status: 'actionable',
          category: filters.category,
        },
        omittedFilters: alertsOmitted,
      },
    },
    {
      id: 'open_intelligence',
      label: 'Abrir inteligência',
      link: { ...monthlyLink, label: 'Inteligência comercial' },
    },
  ]
}

// =============================================================================
// Seção 1: Resultado por competência (reuso estrito da BI-01)
// =============================================================================

function projectOperationalPoint(point: OperationalMonthlyCompetencePoint): Bi04CompetenceMonthView {
  const originRefCount =
    point.originRefs.saleLineIds.length +
    point.originRefs.adjustmentIds.length +
    point.originRefs.chargeRecoveryIds.length +
    point.originRefs.disposalEventIds.length

  return {
    competenceKey: point.competenceKey,
    competenceYear: point.competenceYear,
    competenceMonth: point.competenceMonth,
    source: 'operational',
    closingStatus: point.closingStatus,
    coverageStatus: point.coverageStatus,
    closingEvidence: point.closingEvidence,
    recordEligible: point.recordEligibility.eligible,
    soldUnitCount: point.soldUnitCount,
    netRevenue: point.netRevenue,
    recognizedCost: point.recognizedCost,
    realizedProfit: point.realizedProfit,
    marginPercent: point.marginPercent,
    roiPercent: point.roiPercent,
    hasNegativeRealizedResult: point.hasNegativeRealizedResult,
    recordedGeneralExpensesReferenceCents: point.recordedGeneralExpensesReferenceCents,
    resultAfterGeneralExpenses: point.resultAfterGeneralExpenses,
    originRefCount,
  }
}

function projectLegacyPoint(point: LegacyMonthlyCompetencePoint): Bi04CompetenceMonthView {
  return {
    competenceKey: point.competenceKey,
    competenceYear: point.competenceYear,
    competenceMonth: point.competenceMonth,
    source: 'legacy',
    closingStatus: point.closingStatus,
    coverageStatus: point.coverageStatus,
    closingEvidence: point.closingEvidence,
    recordEligible: point.recordEligibility.eligible,
    soldUnitCount: point.totalQuantitySold,
    netRevenue: point.revenue,
    recognizedCost: point.recognizedCost,
    realizedProfit: point.realizedProfit,
    marginPercent: point.marginPercent,
    roiPercent: point.roiPercent,
    hasNegativeRealizedResult: point.hasNegativeRealizedResult,
    recordedGeneralExpensesReferenceCents: point.legacyRecordedExpensesCents,
    resultAfterGeneralExpenses: point.resultAfterGeneralExpenses,
    originRefCount: point.originRefs.legacySaleRecordIds.length,
  }
}

function pickMostSpecificPartialReason(
  reasons: readonly MetricUnavailableReason[],
): MetricUnavailableReason {
  if (reasons.includes('incomplete_cost_coverage')) return 'incomplete_cost_coverage'
  if (reasons.includes('cost_unknown')) return 'cost_unknown'
  if (reasons.includes('partial_period_coverage')) return 'partial_period_coverage'
  if (reasons.includes('missing_period_coverage_evidence')) return 'missing_period_coverage_evidence'
  if (reasons.includes('reconciled_pending_mig03')) return 'reconciled_pending_mig03'
  return reasons[0] ?? 'missing_period_coverage_evidence'
}

function aggregateMetricValues(
  values: readonly MetricValue<AggregateMoneyCents>[],
): MetricValue<AggregateMoneyCents> {
  if (values.length === 0) {
    return { status: 'unavailable', value: null, reason: 'no_data' }
  }
  let sum = 0n
  let knownCount = 0
  let unavailableCount = 0
  let allAvailable = true
  const reasons: MetricUnavailableReason[] = []

  for (const metric of values) {
    if (metric.status === 'available') {
      sum += metric.value
      knownCount += 1
    } else if (metric.status === 'partial') {
      allAvailable = false
      sum += metric.knownValue
      knownCount += metric.knownRecordCount
      unavailableCount += metric.unavailableRecordCount
      reasons.push(metric.reason)
    } else {
      allAvailable = false
      unavailableCount += 1
      reasons.push(metric.reason)
    }
  }

  if (allAvailable) {
    return { status: 'available', value: sum }
  }
  if (knownCount === 0) {
    const onlyNoData = reasons.every((r) => r === 'no_data')
    return {
      status: 'unavailable',
      value: null,
      reason: onlyNoData ? 'no_data' : pickMostSpecificPartialReason(reasons),
    }
  }
  return {
    status: 'partial',
    knownValue: sum,
    knownRecordCount: knownCount,
    unavailableRecordCount: unavailableCount,
    reason: pickMostSpecificPartialReason(reasons),
  }
}

function buildPeriodRollup(series: readonly Bi04CompetenceMonthView[]): Bi04PeriodRollupSummary {
  let closedCompleteMonthCount = 0
  let partialOrUnverifiedMonthCount = 0
  let noDataMonthCount = 0
  let soldUnitCount = 0
  let recordedGeneralExpensesReferenceCents = 0n

  for (const point of series) {
    soldUnitCount += point.soldUnitCount
    recordedGeneralExpensesReferenceCents += point.recordedGeneralExpensesReferenceCents
    if (point.coverageStatus === 'complete' || point.coverageStatus === 'zero_activity_confirmed') {
      closedCompleteMonthCount += 1
    } else if (point.coverageStatus === 'no_data') {
      noDataMonthCount += 1
    } else {
      partialOrUnverifiedMonthCount += 1
    }
  }

  const netRevenue = aggregateMetricValues(series.map((p) => p.netRevenue))
  const recognizedCost = aggregateMetricValues(series.map((p) => p.recognizedCost))
  const realizedProfit = aggregateMetricValues(series.map((p) => p.realizedProfit))

  let marginPercent: MetricValue<number>
  if (realizedProfit.status === 'available' && netRevenue.status === 'available') {
    if (netRevenue.value > 0n) {
      const ratio = computeAggregateRatioPercent(realizedProfit.value, netRevenue.value)
      marginPercent =
        ratio !== null
          ? { status: 'available', value: ratio }
          : { status: 'unavailable', value: null, reason: 'non_positive_revenue_denominator' }
    } else if (soldUnitCount === 0 && netRevenue.value === 0n) {
      marginPercent = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
    } else {
      marginPercent = { status: 'unavailable', value: null, reason: 'non_positive_revenue_denominator' }
    }
  } else {
    const reason =
      realizedProfit.status !== 'available'
        ? realizedProfit.reason
        : netRevenue.status !== 'available'
          ? netRevenue.reason
          : 'missing_period_coverage_evidence'
    marginPercent = { status: 'unavailable', value: null, reason }
  }

  let roiPercent: MetricValue<number>
  if (realizedProfit.status === 'available' && recognizedCost.status === 'available') {
    if (recognizedCost.value > 0n) {
      const ratio = computeAggregateRatioPercent(realizedProfit.value, recognizedCost.value)
      roiPercent =
        ratio !== null
          ? { status: 'available', value: ratio }
          : { status: 'unavailable', value: null, reason: 'non_positive_cost_denominator' }
    } else if (soldUnitCount === 0 && recognizedCost.value === 0n) {
      roiPercent = { status: 'unavailable', value: null, reason: 'no_sales_in_period' }
    } else if (recognizedCost.value === 0n && soldUnitCount > 0) {
      roiPercent = { status: 'unavailable', value: null, reason: 'zero_confirmed_cost_denominator' }
    } else {
      roiPercent = { status: 'unavailable', value: null, reason: 'non_positive_cost_denominator' }
    }
  } else {
    const reason =
      realizedProfit.status !== 'available'
        ? realizedProfit.reason
        : recognizedCost.status !== 'available'
          ? recognizedCost.reason
          : 'missing_period_coverage_evidence'
    roiPercent = { status: 'unavailable', value: null, reason }
  }

  const hasNegativeRealizedResult =
    (realizedProfit.status === 'available' && realizedProfit.value < 0n) ||
    (realizedProfit.status === 'partial' && realizedProfit.knownValue < 0n)

  return {
    monthCount: series.length,
    closedCompleteMonthCount,
    partialOrUnverifiedMonthCount,
    noDataMonthCount,
    soldUnitCount,
    netRevenue,
    recognizedCost,
    realizedProfit,
    marginPercent,
    roiPercent,
    hasNegativeRealizedResult,
    recordedGeneralExpensesReferenceCents,
  }
}

function buildResultSection(params: {
  readonly companyId: string
  readonly source: AnalyticsDataSource
  readonly temporal: Bi04TemporalAxes
  readonly filters: Bi04NormalizedFilters
  readonly activeFilterKeys: readonly Bi04FilterKey[]
  readonly bi01?: Bi04SourceInput<MonthlyAnalyticsResponse>
}): Bi04ResultSection {
  const { source, temporal, filters, activeFilterKeys } = params
  const supportedForBi01: readonly Bi04FilterKey[] =
    source === 'operational'
      ? ['category', 'condition', 'salesChannel', 'acquisitionId']
      : []
  const filterScope = buildFilterScope(
    activeFilterKeys,
    supportedForBi01,
    source === 'operational'
      ? 'Marca e amostra mínima não filtram a série mensal da BI-01.'
      : 'Filtros operacionais não se aplicam à fonte selecionada na BI-01.',
  )
  const drillDown: Bi04DrillDownLink = {
    targetSection: 'inteligencia',
    targetView: 'monthly',
    label: 'Abrir série mensal na Inteligência',
    supportedParams: {
      source,
      startMonth: temporal.competencePeriod.startMonth,
      endMonth: temporal.competencePeriod.endMonth,
      focusMonth: temporal.competencePeriod.focusMonth,
      ...(source === 'operational'
        ? {
            category: filters.category,
            condition: filters.condition,
            salesChannel: filters.salesChannel,
            acquisitionId: filters.acquisitionId,
          }
        : {}),
    },
    omittedFilters: filterScope.ignoredFilters,
  }

  const unsupportedLegacy = getBi04UnsupportedLegacyFilters(source, filters, temporal)
  if (unsupportedLegacy.length > 0) {
    return {
      status: 'unavailable',
      unavailableReason: 'unsupported_filter_for_source',
      source,
      temporalAxis: 'competence_period',
      filterScope,
      focusMonth: null,
      periodSummary: null,
      recordSummary: null,
      sliceAttributionGaps: null,
      series: [],
      drillDown,
    }
  }

  if (source === 'reconciled') {
    return {
      status: 'unavailable',
      unavailableReason: 'reconciled_pending_mig03',
      source,
      temporalAxis: 'competence_period',
      filterScope,
      focusMonth: null,
      periodSummary: null,
      recordSummary: null,
      sliceAttributionGaps: null,
      series: [],
      drillDown,
    }
  }

  if (!params.bi01 || params.bi01.status === 'unavailable') {
    return {
      status: 'unavailable',
      unavailableReason: params.bi01?.reason ?? 'source_unavailable',
      source,
      temporalAxis: 'competence_period',
      filterScope,
      focusMonth: null,
      periodSummary: null,
      recordSummary: null,
      sliceAttributionGaps: null,
      series: [],
      drillDown,
    }
  }

  const report = params.bi01.data
  assertSameCompany(params.companyId, report.companyId, 'BI-01')

  if (!report.available) {
    return {
      status: 'unavailable',
      unavailableReason: 'reconciled_pending_mig03',
      source,
      temporalAxis: 'competence_period',
      filterScope,
      focusMonth: null,
      periodSummary: null,
      recordSummary: null,
      sliceAttributionGaps: null,
      series: [],
      drillDown,
    }
  }

  const operationalFiltersMatch =
    report.source !== 'operational' ||
    ((report.query.category?.trim() || null) === filters.category &&
      (report.query.condition ?? 'all') === filters.condition &&
      (report.query.salesChannel ?? 'all') === filters.salesChannel &&
      (report.query.acquisitionId?.trim() || null) === filters.acquisitionId)

  if (
    report.source !== source ||
    report.query.startMonth !== temporal.competencePeriod.startMonth ||
    report.query.endMonth !== temporal.competencePeriod.endMonth ||
    !operationalFiltersMatch
  ) {
    return {
      status: 'unavailable',
      unavailableReason: 'scope_mismatch',
      source,
      temporalAxis: 'competence_period',
      filterScope,
      focusMonth: null,
      periodSummary: null,
      recordSummary: null,
      sliceAttributionGaps: null,
      series: [],
      drillDown,
    }
  }

  const series: readonly Bi04CompetenceMonthView[] =
    report.source === 'operational'
      ? report.competenceSeries.map(projectOperationalPoint)
      : report.competenceSeries.map(projectLegacyPoint)

  const focusMonth =
    series.find((p) => p.competenceKey === temporal.competencePeriod.focusMonth) ??
    series[series.length - 1] ??
    null
  const periodSummary = buildPeriodRollup(series)
  const status: Bi04ResultSection['status'] =
    periodSummary.realizedProfit.status === 'available'
      ? 'available'
      : periodSummary.realizedProfit.status === 'partial'
        ? 'partial'
        : 'unavailable'

  return {
    status,
    unavailableReason:
      periodSummary.realizedProfit.status === 'unavailable'
        ? periodSummary.realizedProfit.reason
        : null,
    source,
    temporalAxis: 'competence_period',
    filterScope,
    focusMonth,
    periodSummary,
    recordSummary: report.recordSummary,
    sliceAttributionGaps: report.source === 'operational' ? report.sliceAttributionGaps : null,
    series,
    drillDown,
  }
}

// =============================================================================
// Seção 2: Giro e rankings (BI-02 e BI-03, preservando cobertura e exclusões)
// =============================================================================

function extractTurnoverHighlight(report: Bi02RankingsReport): Bi04TurnoverSummary | null {
  const turnoverRanking = report.rankings.turnover
  const topRanked = turnoverRanking.ranked[0]
  if (topRanked) {
    const group = report.groups.find((g) => g.groupKey === topRanked.groupKey)
    if (group) {
      return {
        definition: 'entry_to_effective_sale_days',
        groupKey: group.groupKey,
        groupLabel: group.groupLabel,
        medianDays: group.turnover.medianDays,
        meanDays: group.turnover.meanDays,
      }
    }
  }
  const firstGroup = report.groups[0]
  if (firstGroup) {
    return {
      definition: 'entry_to_effective_sale_days',
      groupKey: firstGroup.groupKey,
      groupLabel: firstGroup.groupLabel,
      medianDays: firstGroup.turnover.medianDays,
      meanDays: firstGroup.turnover.meanDays,
    }
  }
  const reason: Bi02UnavailableReason =
    report.scope.source === 'legacy'
      ? 'legacy_without_exact_dates'
      : !report.coverage.verified
        ? (report.coverage.reason ?? 'missing_period_coverage_evidence')
        : 'no_sales_in_period'
  const emptySample = {
    eligible: 0,
    excluded: 0,
    minimum: report.scope.minSample,
    meetsMinimum: false,
  }
  return {
    definition: 'entry_to_effective_sale_days',
    groupKey: null,
    groupLabel: null,
    medianDays: { status: 'unavailable', value: null, reason, sample: emptySample },
    meanDays: { status: 'unavailable', value: null, reason, sample: emptySample },
  }
}

function buildBi02Section(params: {
  readonly source: AnalyticsDataSource
  readonly temporal: Bi04TemporalAxes
  readonly filters: Bi04NormalizedFilters
  readonly activeFilterKeys: readonly Bi04FilterKey[]
  readonly groupBy: Bi02GroupBy
  readonly metric: Bi02RankingMetric
  readonly bi02?: Bi04SourceInput<Bi02RankingsResponse>
}): Bi04Bi02PanelSection {
  const { source, temporal, filters, activeFilterKeys, groupBy, metric } = params
  const expectedWindow = resolveBi04CompetenceWindow(
    temporal.competencePeriod.startMonth,
    temporal.competencePeriod.endMonth,
  )
  const supportedForBi02: readonly Bi04FilterKey[] =
    source === 'operational'
      ? ['category', 'brand', 'condition', 'salesChannel', 'minSample']
      : source === 'legacy'
        ? ['minSample']
        : []
  const filterScope = buildFilterScope(
    activeFilterKeys,
    supportedForBi02,
    source === 'operational'
      ? 'Filtro por aquisição não se aplica aos rankings agregados da BI-02.'
      : 'Filtros operacionais não se aplicam aos rankings nesta fonte.',
  )
  const drillDown: Bi04DrillDownLink = {
    targetSection: 'inteligencia',
    targetView: 'rankings',
    label: `Abrir ranking (${BI02_RANKING_METRIC_LABELS[metric]})`,
    supportedParams: {
      source,
      startDate: expectedWindow.startDate,
      endDate: expectedWindow.endDate,
      groupBy,
      metric,
      minSample: filters.minSample,
      ...(source === 'operational'
        ? {
            category: filters.category,
            brand: filters.brand,
            condition: filters.condition,
            salesChannel: filters.salesChannel,
          }
        : {}),
    },
    omittedFilters: filterScope.ignoredFilters,
  }

  const unsupportedLegacy = getBi04UnsupportedLegacyFilters(source, filters, temporal)
  if (unsupportedLegacy.length > 0) {
    return {
      status: 'unavailable',
      unavailableReason: 'unsupported_filter_for_source',
      temporalAxis: 'competence_period',
      window: expectedWindow,
      filterScope,
      coverage: null,
      truncated: false,
      isComparable: false,
      groupBy,
      selectedMetric: metric,
      sampleFilterEffect: null,
      profitCoverage: null,
      ranking: null,
      groupMetaByKey: {},
      turnoverHighlight: null,
      drillDown,
    }
  }

  if (source === 'reconciled') {
    return {
      status: 'unavailable',
      unavailableReason: 'reconciled_pending_mig03',
      temporalAxis: 'competence_period',
      window: expectedWindow,
      filterScope,
      coverage: null,
      truncated: false,
      isComparable: false,
      groupBy,
      selectedMetric: metric,
      sampleFilterEffect: null,
      profitCoverage: null,
      ranking: null,
      groupMetaByKey: {},
      turnoverHighlight: null,
      drillDown,
    }
  }

  if (!params.bi02 || params.bi02.status === 'unavailable') {
    return {
      status: 'unavailable',
      unavailableReason: params.bi02?.reason ?? 'source_unavailable',
      temporalAxis: 'competence_period',
      window: expectedWindow,
      filterScope,
      coverage: null,
      truncated: false,
      isComparable: false,
      groupBy,
      selectedMetric: metric,
      sampleFilterEffect: null,
      profitCoverage: null,
      ranking: null,
      groupMetaByKey: {},
      turnoverHighlight: null,
      drillDown,
    }
  }

  const response = params.bi02.data
  if (!response.available) {
    return {
      status: 'unavailable',
      unavailableReason: response.reason,
      temporalAxis: 'competence_period',
      window: expectedWindow,
      filterScope,
      coverage: null,
      truncated: false,
      isComparable: false,
      groupBy,
      selectedMetric: metric,
      sampleFilterEffect: null,
      profitCoverage: null,
      ranking: null,
      groupMetaByKey: {},
      turnoverHighlight: null,
      drillDown,
    }
  }

  const bi02FiltersMatch =
    response.scope.source !== 'operational' ||
    (response.scope.filters.category === filters.category &&
      response.scope.filters.brand === filters.brand &&
      response.scope.filters.condition === filters.condition &&
      response.scope.filters.salesChannel === filters.salesChannel)

  if (
    response.scope.source !== source ||
    response.scope.groupBy !== groupBy ||
    response.scope.minSample !== filters.minSample ||
    response.scope.startDate !== expectedWindow.startDate ||
    response.scope.endDate !== expectedWindow.endDate ||
    !bi02FiltersMatch
  ) {
    return {
      status: 'unavailable',
      unavailableReason: 'scope_mismatch',
      temporalAxis: 'competence_period',
      window: expectedWindow,
      filterScope,
      coverage: null,
      truncated: false,
      isComparable: false,
      groupBy,
      selectedMetric: metric,
      sampleFilterEffect: null,
      profitCoverage: null,
      ranking: null,
      groupMetaByKey: {},
      turnoverHighlight: null,
      drillDown,
    }
  }

  const truncated = Boolean(response.retrieval?.truncated)
  const isComparable = response.coverage.verified && !truncated
  const selectedRanking: Bi02Ranking = response.rankings[metric]
  const groupMetaByKey: Record<string, Bi04Bi02GroupMeta> = {}
  for (const group of response.groups) {
    const sample =
      metric === 'turnover'
        ? group.turnover.medianDays.sample
        : metric === 'average_profit_per_unit'
          ? group.profitability.averageProfitPerUnit.sample
          : metric === 'margin'
            ? group.profitability.marginPercent.sample
            : metric === 'roi'
              ? group.profitability.roiPercent.sample
              : metric === 'sell_through'
                ? group.sellThrough.ratePercent.sample
                : null
    groupMetaByKey[group.groupKey] = {
      label: group.groupLabel,
      netUnits: group.volume.netUnits,
      sampleEligible: sample ? sample.eligible : group.volume.netUnits,
      sampleExcluded: sample ? sample.excluded : group.volume.evidence.eligibility.excluded,
    }
  }

  return {
    status: isComparable ? 'available' : 'partial',
    unavailableReason: isComparable
      ? null
      : (response.coverage.reason ?? 'missing_period_coverage_evidence'),
    temporalAxis: 'competence_period',
    window: { startDate: response.scope.startDate, endDate: response.scope.endDate },
    filterScope,
    coverage: response.coverage,
    truncated,
    isComparable,
    groupBy: response.scope.groupBy,
    selectedMetric: metric,
    sampleFilterEffect: response.sampleFilterEffect,
    profitCoverage: response.profitCoverage,
    ranking: selectedRanking,
    groupMetaByKey,
    turnoverHighlight: extractTurnoverHighlight(response),
    drillDown,
  }
}

function buildBi03Section(params: {
  readonly companyId: string
  readonly source: AnalyticsDataSource
  readonly filters: Bi04NormalizedFilters
  readonly activeFilterKeys: readonly Bi04FilterKey[]
  readonly metric: Bi03RankingMetric
  readonly bi03?: Bi04SourceInput<Bi03PerformanceReport>
}): Bi04Bi03PanelSection {
  const { source, filters, activeFilterKeys, metric } = params
  const filterScope = buildFilterScope(
    activeFilterKeys,
    source === 'operational' ? ['acquisitionId'] : [],
    'Desempenho de aquisições (BI-03) avalia o histórico completo por lote operacional; filtros de unidade e amostra mínima não recortam fatos do lote.',
  )
  const drillDown: Bi04DrillDownLink = {
    targetSection: 'inteligencia',
    targetView: 'acquisitions',
    label: 'Abrir desempenho das aquisições',
    supportedParams: {
      metric,
      acquisitionId: filters.acquisitionId,
    },
    omittedFilters: filterScope.ignoredFilters,
  }

  if (source !== 'operational') {
    return {
      status: 'unavailable',
      unavailableReason: 'not_applicable_for_source',
      temporalAxis: 'lot_full_history',
      businessDate: null,
      filterScope,
      datasetCompleteness: null,
      isComparable: false,
      closedCount: 0,
      inProgressCount: 0,
      selectedMetric: metric,
      ranking: null,
      lotTitlesById: {},
      inProgressHighlights: [],
      drillDown,
    }
  }

  if (!params.bi03 || params.bi03.status === 'unavailable') {
    return {
      status: 'unavailable',
      unavailableReason: params.bi03?.reason ?? 'source_unavailable',
      temporalAxis: 'lot_full_history',
      businessDate: null,
      filterScope,
      datasetCompleteness: null,
      isComparable: false,
      closedCount: 0,
      inProgressCount: 0,
      selectedMetric: metric,
      ranking: null,
      lotTitlesById: {},
      inProgressHighlights: [],
      drillDown,
    }
  }

  const report = params.bi03.data
  assertSameCompany(params.companyId, report.companyId, 'BI-03')

  const isComparable = report.datasetCompleteness === 'complete'
  const ranking: Bi03Ranking = report.rankings[metric]
  const lotTitlesById: Record<string, string> = {}
  const lotsById = new Map(report.lots.map((lot) => [lot.acquisitionId, lot]))
  for (const lot of report.lots) {
    lotTitlesById[lot.acquisitionId] = lot.title
  }

  const inProgressHighlights: Bi04InProgressLotHighlight[] = []
  for (const acquisitionId of report.inProgressAcquisitionIds) {
    const lot = lotsById.get(acquisitionId)
    if (!lot) continue
    inProgressHighlights.push({
      acquisitionId: lot.acquisitionId,
      title: lot.title,
      competenceDate: lot.competenceDate,
      paidPrincipalRecovery: {
        firstCoveredDate: lot.recovery.paidPrincipal.firstCoveredDate,
        recoveryDays: lot.recovery.paidPrincipal.recoveryDays,
        currentlyCovered: lot.recovery.paidPrincipal.currentlyCovered,
        coverageLostAfterFirst: lot.recovery.paidPrincipal.coverageLostAfterFirst,
      },
      principalPaidCents: lot.recovery.principalPaidCents,
      principalRemainingCents: lot.recovery.principalRemainingCents,
      recoveryOverPrincipalPaidPercent: lot.recovery.recoveryOverPrincipalPaidPercent,
      contractedComparableCents: lot.recovery.contractedComparableCents,
      progressOverContractedPercent: lot.recovery.progressOverContractedPercent,
      contractedCurrentlyCovered: lot.recovery.currentlyCovered,
      cashIncompleteReason: lot.recovery.cashIncompleteReason,
      drillDown: {
        targetSection: 'inteligencia',
        targetView: 'acquisitions',
        label: `Ver lote ${lot.title}`,
        supportedParams: { acquisitionId: lot.acquisitionId },
        omittedFilters: filterScope.ignoredFilters,
      },
    })
  }

  return {
    status: isComparable ? 'available' : 'partial',
    unavailableReason: isComparable ? null : 'dataset_completeness_unproven',
    temporalAxis: 'lot_full_history',
    businessDate: report.businessDate,
    filterScope,
    datasetCompleteness: report.datasetCompleteness,
    isComparable,
    closedCount: report.closedAcquisitionIds.length,
    inProgressCount: report.inProgressAcquisitionIds.length,
    selectedMetric: metric,
    ranking,
    lotTitlesById,
    inProgressHighlights,
    drillDown,
  }
}

// =============================================================================
// Seção 3: Caixa e compromissos (FIN-01, BI-01 caixa, vendas, reservas, MIG-03)
// =============================================================================

function extractOpeningBalanceSnapshot(
  persisted: PersistedOpeningState | null,
  nature: 'cash' | 'receivable' | 'payable',
): Bi04OpeningBalanceSnapshot | null {
  if (!persisted) return null
  const balance = persisted.balances.find((b) => b.nature === nature)
  if (!balance) return null
  return {
    nature,
    referenceDate: persisted.referenceDate,
    amountState: balance.amountState,
    amountCents: BigInt(balance.amountCents),
    breakdownItemCount: balance.breakdownItemCount,
  }
}

export function nextBi04IsoDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10)
}

/**
 * O que ler para compor o caixa na posição atual a partir da abertura confirmada. O corte é
 * `end_of_day_inclusive`: no próprio dia vale só o saldo gravado; depois dele, os movimentos contam
 * a partir do dia seguinte. `null` quando nada se compõe (data passada ou anterior ao corte, fuso
 * diferente do gravado ou abertura sem saldo de caixa).
 */
export function resolveBi04PostCutoffCashScope(params: {
  readonly persistedOpening: PersistedOpeningState | null
  readonly temporal: Bi04TemporalAxes
  readonly currentPosition: boolean
}):
  | { readonly kind: 'cutoff_day' }
  | { readonly kind: 'after_cutoff'; readonly window: { readonly startDate: string; readonly endDate: string } }
  | null {
  const { persistedOpening: opening, temporal, currentPosition } = params
  if (!opening || !currentPosition) return null
  if (opening.cutoffSemantics !== 'end_of_day_inclusive') return null
  if (opening.serverTimezone !== temporal.timezone) return null
  if (!opening.balances.some((balance) => balance.nature === 'cash')) return null
  if (opening.referenceDate > temporal.positionDate) return null
  if (opening.referenceDate === temporal.positionDate) return { kind: 'cutoff_day' }
  return {
    kind: 'after_cutoff',
    window: { startDate: nextBi04IsoDay(opening.referenceDate), endDate: temporal.positionDate },
  }
}

function buildFinanceSection(params: {
  readonly companyId: string
  readonly source: AnalyticsDataSource
  readonly temporal: Bi04TemporalAxes
  readonly filters: Bi04NormalizedFilters
  readonly activeFilterKeys: readonly Bi04FilterKey[]
  readonly bi01?: Bi04SourceInput<MonthlyAnalyticsResponse>
  readonly finance?: Bi04SourceInput<FinancialOverview>
  readonly salesTotals?: Bi04SourceInput<SaleTotalsSummary>
  readonly reservationTotals?: Bi04SourceInput<ReservationTotalsSummary>
  readonly persistedOpening: PersistedOpeningState | null
  /** Motivo quando o estado da abertura não pôde ser lido (diferente de não haver abertura). */
  readonly openingUnavailableReason: Bi04SourceUnavailableReason | null
  /** `false` quando a data pedida não é a de hoje: os leitores só informam a posição atual. */
  readonly currentPosition: boolean
  readonly postCutoffCash?: Bi04PostCutoffCashInput
  readonly lateCashEntry?: Bi04SourceInput<Bi04LateCashEntryProbe>
  readonly openingCashPositionProof?: Bi04SourceInput<OpeningCashSingleSnapshotRead>
}): Bi04FinanceSection {
  const { source, temporal, filters, activeFilterKeys, persistedOpening } = params
  const unsupportedCashDims = getActiveUnsupportedCashFilters({
    source: 'operational',
    startMonth: temporal.competencePeriod.startMonth,
    endMonth: temporal.competencePeriod.endMonth,
    category: filters.category,
    condition: filters.condition,
    salesChannel: filters.salesChannel,
    acquisitionId: filters.acquisitionId,
  })
  const cashFilterScope = buildFilterScope(
    activeFilterKeys,
    source === 'operational' ? ['acquisitionId'] : [],
    unsupportedCashDims.length > 0 || activeFilterKeys.some((k) => k === 'brand' || k === 'minSample')
      ? 'Caixa e compromissos operacionais não são filtrados por categoria, marca, condição, canal ou amostra mínima.'
      : 'Filtros operacionais de caixa não se aplicam à fonte selecionada.',
  )

  const drillDowns = {
    cash: {
      targetSection: 'financeiro' as const,
      targetView: 'cash' as const,
      label: 'Abrir caixa no Financeiro',
      supportedParams: {
        cashDateFrom: temporal.cashWindow.startDate,
        cashDateTo: temporal.cashWindow.endDate,
        acquisitionId: filters.acquisitionId,
      },
      omittedFilters: cashFilterScope.ignoredFilters,
    },
    payables: {
      targetSection: 'financeiro' as const,
      targetView: 'payables' as const,
      label: 'Abrir obrigações a pagar',
      supportedParams: { acquisitionId: filters.acquisitionId },
      omittedFilters: cashFilterScope.ignoredFilters,
    },
    receivables: {
      targetSection: 'vendas' as const,
      targetView: 'receivables' as const,
      label: 'Abrir recebíveis de vendas',
      supportedParams: {},
      omittedFilters: activeFilterKeys,
    },
    reservations: {
      targetSection: 'reservas' as const,
      targetView: 'reservations' as const,
      label: 'Abrir reservas e sinais',
      supportedParams: {},
      omittedFilters: activeFilterKeys,
    },
  }

  const openingCashBalance = extractOpeningBalanceSnapshot(persistedOpening, 'cash')
  const openingReceivablesSnapshot = extractOpeningBalanceSnapshot(persistedOpening, 'receivable')
  const openingPayablesSnapshot = extractOpeningBalanceSnapshot(persistedOpening, 'payable')

  if (source === 'legacy') {
    return {
      status: 'unavailable',
      unavailableReason: 'legacy_history_does_not_create_cash_entries',
      cashWindowFlow: {
        temporalAxis: 'cash_window',
        window: { startDate: temporal.cashWindow.startDate, endDate: temporal.cashWindow.endDate },
        filterScope: cashFilterScope,
        status: 'unavailable',
        reason: 'legacy_history_does_not_create_cash_entries',
        entryCount: null,
        inflowsCents: null,
        outflowsCents: null,
        netCashFlowCents: null,
        monthlyCashSeries: [],
        unattributedCash: null,
      },
      cashPosition: {
        temporalAxis: 'position_date',
        positionDate: temporal.positionDate,
        openingCashBalance,
        registeredMovementsNetCents: null,
        reconciledCashBalance: {
          status: 'unavailable',
          value: null,
          reason: 'not_applicable_for_source',
        },
      },
      commitments: {
        temporalAxis: 'position_date',
        positionDate: temporal.positionDate,
        payablesRemaining: { status: 'unavailable', value: null, reason: 'not_applicable_for_source' },
        payablesOverdueCents: null,
        payablesOpenCount: null,
        payablesOverdueCount: null,
        unlinkedDirectCostsTotal: null,
        saleChargesOpen: { status: 'unavailable', value: null, reason: 'not_applicable_for_source' },
        saleChargesPendingCount: null,
        receivablesRemaining: { status: 'unavailable', value: null, reason: 'not_applicable_for_source' },
        receivablesOpenCount: null,
        receivablesOverdueCount: null,
        refundableReservationDeposits: { status: 'unavailable', value: null, reason: 'not_applicable_for_source' },
        openReservationCount: null,
        expiredPendingReservationCount: null,
        reservationAgreedRemainingForecastCents: null,
        openingReceivablesSnapshot,
        openingPayablesSnapshot,
      },
      drillDowns,
    }
  }

  const financeLoaded = params.finance?.status === 'loaded' ? params.finance.data : null
  if (financeLoaded) {
    assertSameCompany(params.companyId, financeLoaded.companyId, 'FIN-01')
  }
  const salesLoaded = params.salesTotals?.status === 'loaded' ? params.salesTotals.data : null
  const reservationsLoaded =
    params.reservationTotals?.status === 'loaded' ? params.reservationTotals.data : null
  const bi01Op =
    params.bi01?.status === 'loaded' && params.bi01.data.available && params.bi01.data.source === 'operational'
      ? params.bi01.data
      : null

  const monthlyCashSeries =
    bi01Op && bi01Op.cashSeries.status === 'available' ? bi01Op.cashSeries.byMonth : []
  const unattributedCash =
    bi01Op && bi01Op.cashSeries.status === 'available' ? bi01Op.cashSeries.unattributedCash : null

  const cashWindowFlow: Bi04FinanceSection['cashWindowFlow'] = financeLoaded
    ? {
        temporalAxis: 'cash_window',
        window: { startDate: temporal.cashWindow.startDate, endDate: temporal.cashWindow.endDate },
        filterScope: cashFilterScope,
        status: 'available',
        reason: null,
        entryCount: financeLoaded.cashFiltered.entryCount,
        inflowsCents: financeLoaded.cashFiltered.totalInflowsCents,
        outflowsCents: financeLoaded.cashFiltered.totalOutflowsCents,
        netCashFlowCents: financeLoaded.cashFiltered.netRegisteredMovementsCents,
        monthlyCashSeries,
        unattributedCash,
      }
    : {
        temporalAxis: 'cash_window',
        window: { startDate: temporal.cashWindow.startDate, endDate: temporal.cashWindow.endDate },
        filterScope: cashFilterScope,
        status: 'unavailable',
        reason: params.finance?.status === 'unavailable' ? params.finance.reason : 'source_unavailable',
        entryCount: null,
        inflowsCents: null,
        outflowsCents: null,
        netCashFlowCents: null,
        monthlyCashSeries,
        unattributedCash,
      }

  // O fluxo da janela vale para qualquer data; saldos e compromissos só descrevem o dia de hoje.
  const historical = !params.currentPosition
  const financeNow =
    !historical && financeLoaded && financeLoaded.businessDate === temporal.positionDate ? financeLoaded : null
  const salesNow = historical ? null : salesLoaded
  const reservationsNow = historical ? null : reservationsLoaded
  const positionReason = (input: Bi04SourceInput<unknown> | undefined): Bi04SourceUnavailableReason => {
    if (historical) return 'position_history_not_supported'
    if (input?.status === 'unavailable') return input.reason
    return input?.status === 'loaded' ? 'scope_mismatch' : 'source_unavailable'
  }

  const registeredMovementsNetCents = financeNow ? financeNow.cashCompany.netRegisteredMovementsCents : null

  // Subtotal conhecido: saldo gravado no corte mais os movimentos estritamente posteriores.
  const cutoffScope = resolveBi04PostCutoffCashScope({
    persistedOpening,
    temporal,
    currentPosition: params.currentPosition,
  })
  const postCutoff =
    params.postCutoffCash?.overview.status === 'loaded' ? params.postCutoffCash.overview.data : null
  if (postCutoff) {
    assertSameCompany(params.companyId, postCutoff.companyId, 'FIN-01 pós-corte')
  }
  const lateEntry = params.lateCashEntry?.status === 'loaded' ? params.lateCashEntry.data : null
  if (lateEntry) {
    assertSameCompany(params.companyId, lateEntry.companyId, 'FIN-01 após a abertura')
  }
  let isolatedMovementsNetCents: AggregateMoneyCents | null = null
  if (cutoffScope?.kind === 'cutoff_day') {
    isolatedMovementsNetCents = 0n
  } else if (
    cutoffScope?.kind === 'after_cutoff' &&
    postCutoff &&
    params.postCutoffCash?.window.startDate === cutoffScope.window.startDate &&
    params.postCutoffCash.window.endDate === cutoffScope.window.endDate &&
    postCutoff.businessDate === temporal.positionDate &&
    postCutoff.timezone === temporal.timezone
  ) {
    isolatedMovementsNetCents = postCutoff.cashFiltered.netRegisteredMovementsCents
  }

  let reconciledCashBalance: Bi04PositionMetric<AggregateMoneyCents>
  if (historical) {
    reconciledCashBalance = { status: 'unavailable', value: null, reason: 'position_history_not_supported' }
  } else if (openingCashBalance && openingCashBalance.referenceDate > temporal.positionDate) {
    reconciledCashBalance = { status: 'unavailable', value: null, reason: 'cash_position_before_opening' }
  } else if (openingCashBalance && params.openingCashPositionProof !== undefined) {
    if (params.openingCashPositionProof.status === 'unavailable') {
      reconciledCashBalance = {
        status: 'partial',
        knownValue: openingCashBalance.amountCents,
        reason: 'cash_cutoff_reconciliation_unproven',
      }
    } else {
      const proof = params.openingCashPositionProof.data
      assertSameCompany(params.companyId, proof.companyId, 'Prova de caixa da abertura')
      if (
        proof.requestedPositionDate !== temporal.positionDate ||
        proof.currentTimezone !== temporal.timezone
      ) {
        reconciledCashBalance = {
          status: 'partial',
          knownValue: openingCashBalance.amountCents,
          reason: 'cash_cutoff_reconciliation_unproven',
        }
      } else {
        const evaluated = evaluateOpeningCashPositionProof(proof)
        if (evaluated.status === 'available') {
          reconciledCashBalance = {
            status: 'available',
            value: evaluated.value,
            isConfirmedZero: evaluated.isConfirmedZero,
          }
        } else if (evaluated.status === 'partial') {
          reconciledCashBalance = {
            status: 'partial',
            knownValue: evaluated.knownValue,
            reason: evaluated.reason,
          }
        } else {
          reconciledCashBalance = {
            status: 'unavailable',
            value: null,
            reason: evaluated.reason,
          }
        }
      }
    }
  } else if (openingCashBalance) {
    // Envelope legado sem prova em snapshot único: nunca `available`.
    reconciledCashBalance = {
      status: 'partial',
      knownValue: openingCashBalance.amountCents + (isolatedMovementsNetCents ?? 0n),
      reason: lateEntry?.found
        ? 'cash_entry_recorded_after_opening'
        : isolatedMovementsNetCents === null
          ? 'cash_cutoff_reconciliation_unproven'
          : 'cash_cutoff_coverage_unproven',
    }
  } else if (registeredMovementsNetCents !== null) {
    reconciledCashBalance = {
      status: 'partial',
      knownValue: registeredMovementsNetCents,
      reason: params.openingUnavailableReason ?? 'opening_cash_balance_unconfirmed',
    }
  } else {
    reconciledCashBalance = { status: 'unavailable', value: null, reason: positionReason(params.finance) }
  }

  const payablesRemaining: Bi04PositionMetric<AggregateMoneyCents> = financeNow
    ? {
        status: 'available',
        value: financeNow.obligationsSummary.totalExpectedRemainingCents,
        isConfirmedZero: financeNow.obligationsSummary.totalExpectedRemainingCents === 0n,
      }
    : { status: 'unavailable', value: null, reason: positionReason(params.finance) }

  const saleChargesOpen: Bi04PositionMetric<AggregateMoneyCents> = salesNow
    ? {
        status: 'available',
        value: salesNow.chargeRemainingTotalCents,
        isConfirmedZero: salesNow.chargeRemainingTotalCents === 0n,
      }
    : { status: 'unavailable', value: null, reason: positionReason(params.salesTotals) }

  const receivablesRemaining: Bi04PositionMetric<AggregateMoneyCents> = salesNow
    ? {
        status: 'available',
        value: salesNow.receivableRemainingTotalCents,
        isConfirmedZero: salesNow.receivableRemainingTotalCents === 0n,
      }
    : { status: 'unavailable', value: null, reason: positionReason(params.salesTotals) }

  const refundableReservationDeposits: Bi04PositionMetric<AggregateMoneyCents> = reservationsNow
    ? {
        status: 'available',
        value: reservationsNow.openNetReceivedTotalCents,
        isConfirmedZero: reservationsNow.openNetReceivedTotalCents === 0n,
      }
    : { status: 'unavailable', value: null, reason: positionReason(params.reservationTotals) }

  const loadedCount = [financeLoaded, salesNow, reservationsNow].filter(Boolean).length
  const sectionStatus: Bi04FinanceSection['status'] =
    loadedCount === 0
      ? 'unavailable'
      : financeNow !== null &&
          salesNow !== null &&
          reservationsNow !== null &&
          reconciledCashBalance.status === 'available'
        ? 'available'
        : 'partial'

  return {
    status: sectionStatus,
    unavailableReason:
      sectionStatus === 'unavailable'
        ? (params.finance?.status === 'unavailable' ? params.finance.reason : 'source_unavailable')
        : null,
    cashWindowFlow,
    cashPosition: {
      temporalAxis: 'position_date',
      positionDate: temporal.positionDate,
      openingCashBalance,
      registeredMovementsNetCents,
      reconciledCashBalance,
    },
    commitments: {
      temporalAxis: 'position_date',
      positionDate: temporal.positionDate,
      payablesRemaining,
      payablesOverdueCents: financeNow ? financeNow.obligationsSummary.overdueRemainingCents : null,
      payablesOpenCount: financeNow
        ? financeNow.obligationsSummary.openCount + financeNow.obligationsSummary.partiallyPaidCount
        : null,
      payablesOverdueCount: financeNow ? financeNow.obligationsSummary.overdueCount : null,
      unlinkedDirectCostsTotal: financeNow ? (financeNow.unlinkedDirectCostsTotal ?? null) : null,
      saleChargesOpen,
      saleChargesPendingCount: salesNow ? salesNow.pendingChargeCount : null,
      receivablesRemaining,
      receivablesOpenCount: salesNow ? salesNow.openReceivableCount + salesNow.partiallyReceivedCount : null,
      receivablesOverdueCount: salesNow ? salesNow.overdueReceivableCount : null,
      refundableReservationDeposits,
      openReservationCount: reservationsNow ? reservationsNow.openCount : null,
      expiredPendingReservationCount: reservationsNow ? reservationsNow.expiredPendingCount : null,
      reservationAgreedRemainingForecastCents: reservationsNow
        ? reservationsNow.openRemainingTotalCents
        : null,
      openingReceivablesSnapshot,
      openingPayablesSnapshot,
    },
    drillDowns,
  }
}

// =============================================================================
// Seção 4: Estoque, capital parado e alertas (EST-02 e ALT-01)
// =============================================================================

function buildStockAndAlertsSection(params: {
  readonly companyId: string
  readonly temporal: Bi04TemporalAxes
  readonly filters: Bi04NormalizedFilters
  readonly activeFilterKeys: readonly Bi04FilterKey[]
  readonly inventoryTotals?: Bi04SourceInput<InventoryTotals>
  readonly alertsReport?: Bi04SourceInput<StockAgingReport>
  readonly alertsCounts?: Bi04SourceInput<StockAlertListCounts>
  readonly currentPosition: boolean
}): Bi04StockAndAlertsSection {
  const { temporal, filters, activeFilterKeys } = params
  const filterScope = buildFilterScope(
    activeFilterKeys,
    ['category'],
    'Capital parado e alertas da ALT-01 suportam filtro por categoria; condição acompanha apenas o atalho para o Estoque.',
  )
  const drillDowns = {
    stock: {
      targetSection: 'estoque' as const,
      targetView: 'physical_stock' as const,
      label: 'Abrir estoque físico',
      supportedParams: {
        status: 'physical',
        category: filters.category,
        condition: filters.condition,
      },
      omittedFilters: activeFilterKeys.filter((k) => k !== 'category' && k !== 'condition'),
    },
    alerts: {
      targetSection: 'alertas' as const,
      targetView: 'actionable_alerts' as const,
      label: 'Abrir fila de alertas',
      supportedParams: {
        status: 'actionable',
        category: filters.category,
      },
      omittedFilters: filterScope.ignoredFilters,
    },
    criticalAlerts: {
      targetSection: 'alertas' as const,
      targetView: 'critical_alerts' as const,
      label: 'Ver itens críticos',
      supportedParams: {
        status: 'actionable',
        band: 'critical',
        category: filters.category,
      },
      omittedFilters: filterScope.ignoredFilters,
    },
  }

  const loadedReport = params.alertsReport?.status === 'loaded' ? params.alertsReport.data : null
  if (loadedReport) {
    assertSameCompany(params.companyId, loadedReport.companyId, 'ALT-01')
  }
  // Estoque e alertas só descrevem o dia de hoje; relatório de outra data não vale pela pedida.
  const historical = !params.currentPosition
  const report = !historical && loadedReport?.businessDate === temporal.positionDate ? loadedReport : null
  const counts = !historical && params.alertsCounts?.status === 'loaded' ? params.alertsCounts.data : null
  const invTotals =
    !historical && params.inventoryTotals?.status === 'loaded' ? params.inventoryTotals.data : null

  const loadedPieces = [report, counts, invTotals].filter(Boolean).length
  const status: Bi04StockAndAlertsSection['status'] =
    loadedPieces === 0
      ? 'unavailable'
      : report && counts && report.allPhysical.costCapital.coverageStatus === 'complete'
        ? 'available'
        : 'partial'

  return {
    status,
    unavailableReason:
      status !== 'unavailable'
        ? null
        : historical
          ? 'position_history_not_supported'
          : loadedReport && !report
            ? 'scope_mismatch'
            : params.alertsReport?.status === 'unavailable'
              ? params.alertsReport.reason
              : params.inventoryTotals?.status === 'unavailable'
                ? params.inventoryTotals.reason
                : 'source_unavailable',
    temporalAxis: 'position_date',
    positionDate: temporal.positionDate,
    filterScope,
    physicalUnitCount: invTotals?.physical ?? report?.allPhysical.itemCount ?? null,
    availableUnitCount: invTotals?.available ?? report?.allPhysical.countsByStatus.available ?? null,
    costMissingCount: invTotals?.costMissing ?? report?.allPhysical.costCapital.unknownItemCount ?? null,
    priceMissingCount:
      invTotals?.priceMissing ?? report?.allPhysical.estimatedSaleValue.unknownItemCount ?? null,
    ageUnavailableCount: invTotals?.ageUnavailable ?? report?.unavailableAge.itemCount ?? null,
    costCapital: report?.allPhysical.costCapital ?? null,
    listedSaleValue: report?.allPhysical.estimatedSaleValue ?? null,
    confirmedLiquidationEstimate: {
      status: 'unavailable',
      value: null,
      reason: 'liquidation_estimate_not_modeled',
    },
    stalledCapital: report
      ? {
          attentionOrOlder: report.attentionOrOlder,
          stalledOrCritical: report.stalledOrCritical,
          criticalOnly: report.criticalOnly,
          suspendedByStatus: report.suspendedByStatus,
        }
      : null,
    alerts: counts,
    drillDowns,
  }
}

// =============================================================================
// Seção 5: Consolidado conciliado — provas persistidas MIG-03 e lacunas reais
// =============================================================================

export function evaluateBi04ReconciledIntersection(params: {
  readonly companyId: string
  readonly temporal: Bi04TemporalAxes
  readonly filters: Bi04NormalizedFilters
  readonly persistedOpening: PersistedOpeningState | null
  /** O estado da abertura não pôde ser lido: nada se conclui sobre haver ou não abertura. */
  readonly openingStateUnavailable?: boolean
  readonly reconciledEvidence?: Bi04ReconciledEvidenceInput
}): Bi04ReconciledSection {
  const { companyId, temporal, filters, persistedOpening, reconciledEvidence } = params
  const months = enumerateCompetenceMonths(
    temporal.competencePeriod.startMonth,
    temporal.competencePeriod.endMonth,
  )
  const activeFilterKeys = getActiveFilterKeys(filters)
  const operationalNarrowFilters = activeFilterKeys.filter(
    (k) => k === 'category' || k === 'brand' || k === 'condition' || k === 'salesChannel' || k === 'acquisitionId',
  )

  const drillDown: Bi04DrillDownLink = {
    targetSection: 'importacao',
    targetView: 'opening_state',
    label: 'Conferir abertura e conciliação (MIG-03)',
    supportedParams: {},
    omittedFilters: activeFilterKeys,
  }

  const nonApplicableCapabilities = {
    cashSeries: 'operational_only_legacy_has_no_cash' as const,
    turnover: 'operational_only_legacy_lacks_exact_dates' as const,
    sellThrough: 'operational_only_legacy_lacks_cohort' as const,
    resultAfterGeneralExpenses: 'unavailable_pending_d11_d18_d19' as const,
  }

  const blockingGaps: Bi04ConsolidationGap[] = []
  const pushGap = (gap: Bi04ConsolidationGap): void => {
    if (!blockingGaps.some((g) => g.code === gap.code)) {
      blockingGaps.push(gap)
    }
  }

  if (!persistedOpening) {
    const openingGap: Bi04ConsolidationGap = params.openingStateUnavailable
      ? {
          code: 'mig03_opening_state_unavailable',
          category: 'coverage_incomplete',
          blocksCalculation: true,
          decisionIds: [],
          message:
            'Não foi possível ler o estado da abertura (MIG-03); nada se conclui sobre haver abertura confirmada.',
        }
      : {
          code: 'no_confirmed_mig03_opening',
          category: 'mig03_persistence',
          blocksCalculation: true,
          decisionIds: ['D-11', 'D-18', 'MIG03-CUTOFF-REAL'],
          message:
            'Não há abertura confirmada em public.company_openings (MIG-03). Operacional e legado seguem apenas separados.',
        }
    pushGap(openingGap)
    return {
      hasConfirmedOpening: false,
      persistedProof: null,
      straddlingCompetence: null,
      snapshotFreshness: 'not_applicable',
      intersectionStatus: 'blocked',
      months: months.map((m) => ({
        competenceKey: m.competenceKey,
        zone: 'before_cutoff',
        status: 'blocked_no_confirmed_opening',
        includedInTotals: false,
        isStraddlingCompetence: false,
        deduplicatedLinkedCount: 0,
        distinctLegacyCount: 0,
        legacyVerifiedNoCandidateCount: 0,
        excludedUnreconciledCount: 0,
        excludedPendingValueCount: 0,
        excludedNotReviewedCount: 0,
        excludedAfterCutoffLegacyCount: 0,
        netRevenue: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
        recognizedCost: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
        realizedProfit: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
        blockingReasons: [openingGap.code],
      })),
      calculableMonthCount: 0,
      excludedMonthCount: months.length,
      periodTotals: null,
      nonApplicableCapabilities,
      blockingGaps,
      drillDown,
    }
  }

  assertSameCompany(companyId, persistedOpening.receipt.companyId, 'MIG-03')

  const cutoffMonth = extractMonthFromIsoDate(persistedOpening.referenceDate)
  const persistedProof: Bi04Mig03PersistedProofSummary = {
    openingId: persistedOpening.openingId,
    referenceDate: persistedOpening.referenceDate,
    cutoffMonth,
    cutoffSemantics: persistedOpening.cutoffSemantics,
    defaultsVersion: persistedOpening.defaultsVersion,
    confirmedAt: persistedOpening.confirmedAt,
    reviewVersion: persistedOpening.reviewVersion,
    lookupCoverage: persistedOpening.lookupCoverage,
    historyDigestScope: 'company_total_at_confirmation_snapshot',
    overlapCounters: {
      linked: persistedOpening.counters.overlapLinked,
      pendingValue: persistedOpening.counters.overlapPendingValue,
      distinct: persistedOpening.counters.overlapDistinct,
      unreconciled: persistedOpening.counters.overlapUnreconciled,
      legacyNotReviewedCount: persistedOpening.historyDigest.legacyNotReviewedCount,
      operationalSalesWithAdjustmentsCount:
        persistedOpening.historyDigest.operationalSalesWithAdjustmentsCount ?? null,
    },
    balancesPersisted: persistedOpening.balances.map((b) => b.nature),
  }

  const persistedStraddling = persistedOpening.straddlingMonths[0] ?? null
  const cutoffIsMidMonth = isMidMonthDate(persistedOpening.referenceDate)
  const straddlingCompetence: Bi04StraddlingCompetenceHighlight | null = persistedStraddling
    ? {
        competenceKey: formatCompetenceMonthKey(
          persistedStraddling.competenceYear,
          persistedStraddling.competenceMonth,
        ),
        competenceYear: persistedStraddling.competenceYear,
        competenceMonth: persistedStraddling.competenceMonth,
        referenceDate: persistedOpening.referenceDate,
        status: persistedStraddling.status,
        userConfirmed: persistedStraddling.userConfirmed,
        legacyRecordCount: persistedStraddling.legacyRecordCount,
        reconciliationNote: persistedStraddling.reconciliationNote,
        sideOfCutoffDeduced: false,
        includedInConsolidatedView: false,
      }
    : cutoffIsMidMonth
      ? {
          competenceKey: cutoffMonth,
          competenceYear: parseCompetenceMonthKey(cutoffMonth).competenceYear,
          competenceMonth: parseCompetenceMonthKey(cutoffMonth).competenceMonth,
          referenceDate: persistedOpening.referenceDate,
          status: 'detected_by_mid_month_cutoff',
          userConfirmed: false,
          legacyRecordCount: persistedOpening.historyDigest.straddling.recordCount,
          reconciliationNote: null,
          sideOfCutoffDeduced: false,
          includedInConsolidatedView: false,
        }
      : null

  // Lacunas estruturais e de decisão sempre verdadeiras na base atual da MIG-03
  pushGap({
    code: 'decision_mig03_cutoff_real_open',
    category: 'decision_pending',
    blocksCalculation: false,
    decisionIds: ['D-11', 'D-18', 'MIG03-CUTOFF-REAL'],
    message:
      'Data de corte real e saldos reais permanecem abertos em MIG03-CUTOFF-REAL (dados sintéticos apenas).',
  })
  pushGap({
    code: 'decision_mig03_policies_open',
    category: 'decision_pending',
    blocksCalculation: false,
    decisionIds: [
      'MIG03-CUTOFF-INCLUSIVITY',
      'MIG03-STRADDLING-METHOD',
      'MIG03-OVERLAP-VALUE-PRECEDENCE',
      'MIG03-OVERLAP-CARDINALITY',
      'MIG03-REOPENING',
    ],
    message:
      'Padrões iniciais da MIG-03 (mig-03-initial-defaults.v1) aguardam confirmação de Cássio; não resolvem D-11/D-18.',
  })
  pushGap({
    code: 'mig03_legacy_expenses_unreconciled',
    category: 'mig03_persistence',
    blocksCalculation: false,
    decisionIds: ['D-11', 'D-18', 'D-19'],
    message:
      'MIG-03 não reconcilia legacy_period_expenses com despesas gerais operacionais; resultado após despesas segue indisponível no consolidado.',
  })

  if (
    persistedOpening.historyDigest.operationalSalesWithAdjustmentsCount &&
    persistedOpening.historyDigest.operationalSalesWithAdjustmentsCount > 0
  ) {
    pushGap({
      code: 'mig03_revenue_basis_excludes_neg04_adjustments',
      category: 'mig03_persistence',
      blocksCalculation: false,
      decisionIds: ['D-14', 'D-11', 'D-18'],
      message:
        'A sobreposição persistida na MIG-03 compara receita cobrada na entrega sem descontar ajustes pós-venda NEG-04; falta definir sua precedência no consolidado.',
    })
  }

  const lookupComplete =
    persistedOpening.lookupCoverage.legacy === 'complete' &&
    persistedOpening.lookupCoverage.operational === 'complete' &&
    persistedOpening.historyDigest.legacyNotReviewedCount === 0

  if (!lookupComplete) {
    pushGap({
      code: 'mig03_lookup_coverage_incomplete',
      category: 'coverage_incomplete',
      blocksCalculation: true,
      decisionIds: ['D-11', 'D-18'],
      message:
        'Cobertura de busca de sobreposição da abertura não é completa (partial_bounded, not_reviewed ou registros legados fora da revisão); ausência de par não comprova ausência de duplicidade.',
    })
  }

  const snapshotFreshness = reconciledEvidence?.snapshotFreshness ?? 'stale_or_unverified'
  if (snapshotFreshness !== 'verified_unchanged') {
    pushGap({
      code: 'mig03_snapshot_not_live_revalidated',
      category: 'mig03_persistence',
      blocksCalculation: true,
      decisionIds: ['MIG03-REOPENING'],
      message:
        'Para incluir o pré-corte nos totais, a consulta precisa validar a prova mensal junto com os valores das fontes e dos vínculos.',
    })
  }

  const opReport = reconciledEvidence?.operationalReport ?? null
  if (opReport) {
    assertSameCompany(companyId, opReport.companyId, 'BI-01 operacional (consolidado)')
  }
  const opByMonth = new Map<CompetenceMonthKey, OperationalMonthlyCompetencePoint>(
    (opReport?.competenceSeries ?? []).map((p) => [p.competenceKey, p]),
  )
  const proofByMonth = new Map<CompetenceMonthKey, Bi04ReconciledMonthProofInput>(
    (reconciledEvidence?.byMonth ?? []).map((p) => [p.competenceKey, p]),
  )
  const presenceByMonth = new Map(
    (reconciledEvidence?.legacyPresenceByMonth ?? []).map((p) => [p.competenceKey, p]),
  )

  if (operationalNarrowFilters.length > 0) {
    pushGap({
      code: 'unsupported_operational_filters_for_legacy',
      category: 'coverage_incomplete',
      blocksCalculation: true,
      decisionIds: ['D-11', 'D-18'],
      message:
        'Filtros operacionais ativos (categoria, marca, condição, canal ou aquisição) não são suportados por registros legados; meses pré-corte com legado ficam bloqueados.',
    })
  }

  const evaluatedMonths: Bi04ReconciledMonthEvaluation[] = []

  for (const m of months) {
    const key = m.competenceKey
    const cmp = compareCompetenceMonthKeys(key, cutoffMonth)
    const opPoint = opByMonth.get(key) ?? null
    const monthProof = proofByMonth.get(key) ?? null

    // Zona 2: competência atravessada pelo corte (sempre destacada e excluída)
    if (straddlingCompetence && key === straddlingCompetence.competenceKey) {
      pushGap({
        code: 'mig03_straddling_month_excluded',
        category: 'mig03_persistence',
        blocksCalculation: true,
        decisionIds: ['MIG03-STRADDLING-METHOD', 'MIG03-CUTOFF-INCLUSIVITY'],
        message: `Competência ${key} atravessada pela data de corte ${persistedOpening.referenceDate}: lado do corte nunca deduzido e mês mantido fora do consolidado.`,
      })
      evaluatedMonths.push({
        competenceKey: key,
        zone: 'straddling_cutoff',
        status: 'excluded_straddling_month',
        includedInTotals: false,
        isStraddlingCompetence: true,
        deduplicatedLinkedCount: 0,
        distinctLegacyCount: 0,
        legacyVerifiedNoCandidateCount: 0,
        excludedUnreconciledCount: 0,
        excludedPendingValueCount: 0,
        excludedNotReviewedCount: 0,
        excludedAfterCutoffLegacyCount: 0,
        netRevenue: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
        recognizedCost: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
        realizedProfit: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
        blockingReasons: ['mig03_straddling_month_excluded'],
      })
      continue
    }

    // Zona 3: estritamente posterior ao mês de corte (universo operacional BI-01)
    if (cmp > 0) {
      const presence = presenceByMonth.get(key) ?? null
      const afterCutoffLegacyCount = Math.max(
        presence?.legacyRecordCount ?? 0,
        monthProof?.afterCutoffLegacyCount ?? 0,
      )
      // Desconhecido não é zero: o mês só entra com a ausência de legado comprovada nele.
      const absenceProven = presence ? presence.readCompleteness === 'complete' : monthProof !== null
      let blockedBy: Bi04ConsolidationGapCode | null = null
      if (afterCutoffLegacyCount > 0) {
        blockedBy = 'mig03_legacy_records_after_cutoff'
        pushGap({
          code: blockedBy,
          category: 'coverage_incomplete',
          blocksCalculation: true,
          decisionIds: ['D-11', 'D-18'],
          message: `Há ${afterCutoffLegacyCount} registro(s) legado(s) em ${key}, após o corte ${persistedOpening.referenceDate}; mês bloqueado para evitar duplicação.`,
        })
      } else if (!absenceProven) {
        blockedBy = 'mig03_after_cutoff_absence_unproven'
        pushGap({
          code: blockedBy,
          category: 'reader_missing',
          blocksCalculation: true,
          decisionIds: ['D-11', 'D-18'],
          message: `Sem leitura completa que comprove a ausência de registros legados nas competências posteriores ao corte ${persistedOpening.referenceDate}.`,
        })
      } else if (operationalNarrowFilters.length > 0) {
        blockedBy = 'unsupported_operational_filters_for_legacy'
      }
      if (blockedBy !== null) {
        evaluatedMonths.push({
          competenceKey: key,
          zone: 'after_cutoff',
          status: 'blocked_by_overlap_or_coverage',
          includedInTotals: false,
          isStraddlingCompetence: false,
          deduplicatedLinkedCount: 0,
          distinctLegacyCount: 0,
          legacyVerifiedNoCandidateCount: 0,
          excludedUnreconciledCount: 0,
          excludedPendingValueCount: 0,
          excludedNotReviewedCount: 0,
          excludedAfterCutoffLegacyCount: afterCutoffLegacyCount,
          netRevenue: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
          recognizedCost: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
          realizedProfit: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
          blockingReasons: [blockedBy],
        })
        continue
      }

      if (!opPoint) {
        evaluatedMonths.push({
          competenceKey: key,
          zone: 'after_cutoff',
          status: 'blocked_by_overlap_or_coverage',
          includedInTotals: false,
          isStraddlingCompetence: false,
          deduplicatedLinkedCount: 0,
          distinctLegacyCount: 0,
          legacyVerifiedNoCandidateCount: 0,
          excludedUnreconciledCount: 0,
          excludedPendingValueCount: 0,
          excludedNotReviewedCount: 0,
          excludedAfterCutoffLegacyCount: 0,
          netRevenue: { status: 'unavailable', value: null, reason: 'no_data' },
          recognizedCost: { status: 'unavailable', value: null, reason: 'no_data' },
          realizedProfit: { status: 'unavailable', value: null, reason: 'no_data' },
          blockingReasons: [],
        })
        continue
      }

      evaluatedMonths.push({
        competenceKey: key,
        zone: 'after_cutoff',
        status: 'operational_post_cutoff',
        includedInTotals: true,
        isStraddlingCompetence: false,
        deduplicatedLinkedCount: 0,
        distinctLegacyCount: 0,
        legacyVerifiedNoCandidateCount: 0,
        excludedUnreconciledCount: 0,
        excludedPendingValueCount: 0,
        excludedNotReviewedCount: 0,
        excludedAfterCutoffLegacyCount: 0,
        netRevenue: opPoint.netRevenue,
        recognizedCost: opPoint.recognizedCost,
        realizedProfit: opPoint.realizedProfit,
        blockingReasons: [],
      })
      continue
    }

    // Zona 1: estritamente anterior ao mês de corte (ou mês de corte fechado exatamente no último dia)
    const monthReasons: Bi04ConsolidationGapCode[] = []
    if (operationalNarrowFilters.length > 0) {
      monthReasons.push('unsupported_operational_filters_for_legacy')
    }
    if (!lookupComplete) {
      monthReasons.push('mig03_lookup_coverage_incomplete')
    }
    if (snapshotFreshness !== 'verified_unchanged') {
      monthReasons.push('mig03_snapshot_not_live_revalidated')
    }
    if (!monthProof) {
      pushGap({
        code: 'mig03_history_digest_not_monthly',
        category: 'reader_missing',
        blocksCalculation: true,
        decisionIds: ['D-11', 'D-18'],
        message:
          'A apuração mensal ainda precisa ligar os valores da BI-01 aos vínculos confirmados na abertura.',
      })
      monthReasons.push('mig03_history_digest_not_monthly')
    } else {
      if (monthProof.pendingValueDecisionCount > 0 || monthProof.unreconciledLegacyCount > 0) {
        pushGap({
          code: 'mig03_unresolved_or_divergent_overlap',
          category: 'coverage_incomplete',
          blocksCalculation: true,
          decisionIds: ['MIG03-OVERLAP-VALUE-PRECEDENCE'],
          message: `Competência ${key} possui sobreposição pendente (${monthProof.unreconciledLegacyCount}) ou divergente (${monthProof.pendingValueDecisionCount}); mantida fora do consolidado.`,
        })
        monthReasons.push('mig03_unresolved_or_divergent_overlap')
      }
      if (monthProof.notReviewedLegacyCount > 0) {
        pushGap({
          code: 'mig03_lookup_coverage_incomplete',
          category: 'coverage_incomplete',
          blocksCalculation: true,
          decisionIds: ['D-11', 'D-18'],
          message: `Competência ${key} tem ${monthProof.notReviewedLegacyCount} registro(s) legado(s) sem revisão de sobreposição.`,
        })
        monthReasons.push('mig03_lookup_coverage_incomplete')
      }
    }

    if (monthReasons.length > 0 || !monthProof) {
      evaluatedMonths.push({
        competenceKey: key,
        zone: 'before_cutoff',
        status: 'blocked_by_overlap_or_coverage',
        includedInTotals: false,
        isStraddlingCompetence: false,
        deduplicatedLinkedCount: monthProof?.linkedDedupedLegacyCount ?? 0,
        distinctLegacyCount: monthProof?.distinctLegacyCount ?? 0,
        legacyVerifiedNoCandidateCount: monthProof?.legacyVerifiedNoCandidateCount ?? 0,
        excludedUnreconciledCount: monthProof?.unreconciledLegacyCount ?? 0,
        excludedPendingValueCount: monthProof?.pendingValueDecisionCount ?? 0,
        excludedNotReviewedCount: monthProof?.notReviewedLegacyCount ?? 0,
        excludedAfterCutoffLegacyCount: monthProof?.afterCutoffLegacyCount ?? 0,
        netRevenue: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
        recognizedCost: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
        realizedProfit: { status: 'unavailable', value: null, reason: 'reconciled_pending_mig03' },
        blockingReasons: monthReasons,
      })
      continue
    }

    // Interseção comprovada: soma operacional BI-01 (linked contado 1x) + legado sem candidato verificado + legado distinct
    if (
      monthProof.legacyVerifiedNoCandidateUnknownCostCount === 0 &&
      monthProof.legacyVerifiedNoCandidateKnownProfitCents !==
        monthProof.legacyVerifiedNoCandidateRevenueCents -
          monthProof.legacyVerifiedNoCandidateKnownCostCents
    ) {
      throw new Bi04ValidationError(
        'inconsistent_reconciled_proof',
        `Prova reconciliada inconsistente em ${key}: lucro legado sem candidato diverge de receita - custo.`,
      )
    }
    if (
      monthProof.distinctLegacyUnknownCostCount === 0 &&
      monthProof.distinctLegacyKnownProfitCents !==
        monthProof.distinctLegacyRevenueCents - monthProof.distinctLegacyKnownCostCents
    ) {
      throw new Bi04ValidationError(
        'inconsistent_reconciled_proof',
        `Prova reconciliada inconsistente em ${key}: lucro legado distinto diverge de receita - custo.`,
      )
    }

    const legacyAddedCount = monthProof.legacyVerifiedNoCandidateCount + monthProof.distinctLegacyCount
    const legacyUnknownCostCount =
      monthProof.legacyVerifiedNoCandidateUnknownCostCount + monthProof.distinctLegacyUnknownCostCount
    const legacyKnownCostCount = legacyAddedCount - legacyUnknownCostCount
    const legacyRevenue =
      monthProof.legacyVerifiedNoCandidateRevenueCents + monthProof.distinctLegacyRevenueCents
    const legacyKnownCost =
      monthProof.legacyVerifiedNoCandidateKnownCostCents + monthProof.distinctLegacyKnownCostCents
    const legacyKnownProfit =
      monthProof.legacyVerifiedNoCandidateKnownProfitCents +
      monthProof.distinctLegacyKnownProfitCents

    const opRev = opPoint
      ? opPoint.netRevenue.status === 'available'
        ? opPoint.netRevenue.value
        : opPoint.netRevenue.status === 'partial'
          ? opPoint.netRevenue.knownValue
          : 0n
      : 0n
    const opCost = opPoint
      ? opPoint.recognizedCost.status === 'available'
        ? opPoint.recognizedCost.value
        : opPoint.recognizedCost.status === 'partial'
          ? opPoint.recognizedCost.knownValue
          : 0n
      : 0n
    const opProfit = opPoint
      ? opPoint.realizedProfit.status === 'available'
        ? opPoint.realizedProfit.value
        : opPoint.realizedProfit.status === 'partial'
          ? opPoint.realizedProfit.knownValue
          : 0n
      : 0n

    const opHasActivity = Boolean(opPoint && opPoint.coverageStatus !== 'no_data')
    const hasAnyActivity = opHasActivity || legacyAddedCount > 0
    const opCostComplete =
      !opPoint ||
      opPoint.coverageStatus === 'no_data' ||
      opPoint.recognizedCost.status === 'available'
    const opProfitComplete =
      !opPoint ||
      opPoint.coverageStatus === 'no_data' ||
      opPoint.realizedProfit.status === 'available'

    const totalRevenue = opRev + legacyRevenue
    const totalKnownCost = opCost + legacyKnownCost
    const totalKnownProfit = opProfit + legacyKnownProfit
    const totalUnknownCostCount =
      (opPoint ? opPoint.unknownCostUnitCount + opPoint.incompleteCostAdjustmentCount : 0) +
      legacyUnknownCostCount
    const totalKnownRecords = (opPoint ? opPoint.knownCostUnitCount : 0) + legacyKnownCostCount

    let netRevenue: MetricValue<AggregateMoneyCents>
    let recognizedCost: MetricValue<AggregateMoneyCents>
    let realizedProfit: MetricValue<AggregateMoneyCents>

    if (!hasAnyActivity) {
      netRevenue = { status: 'unavailable', value: null, reason: 'no_data' }
      recognizedCost = { status: 'unavailable', value: null, reason: 'no_data' }
      realizedProfit = { status: 'unavailable', value: null, reason: 'no_data' }
    } else if (opCostComplete && opProfitComplete && legacyUnknownCostCount === 0) {
      netRevenue = { status: 'available', value: totalRevenue }
      recognizedCost = { status: 'available', value: totalKnownCost }
      realizedProfit = { status: 'available', value: totalKnownProfit }
    } else {
      const partialReason: MetricUnavailableReason =
        totalUnknownCostCount > 0
          ? 'incomplete_cost_coverage'
          : opPoint?.realizedProfit.status === 'partial'
            ? opPoint.realizedProfit.reason
            : 'partial_period_coverage'
      netRevenue =
        !opPoint || opPoint.coverageStatus === 'no_data' || opPoint.netRevenue.status === 'available'
          ? { status: 'available', value: totalRevenue }
          : {
              status: 'partial',
              knownValue: totalRevenue,
              knownRecordCount: totalKnownRecords,
              unavailableRecordCount: Math.max(1, totalUnknownCostCount),
              reason: partialReason,
            }
      recognizedCost = {
        status: 'partial',
        knownValue: totalKnownCost,
        knownRecordCount: totalKnownRecords,
        unavailableRecordCount: Math.max(1, totalUnknownCostCount),
        reason: partialReason,
      }
      realizedProfit = {
        status: 'partial',
        knownValue: totalKnownProfit,
        knownRecordCount: totalKnownRecords,
        unavailableRecordCount: Math.max(1, totalUnknownCostCount),
        reason: partialReason,
      }
    }

    evaluatedMonths.push({
      competenceKey: key,
      zone: 'before_cutoff',
      status: 'proven_intersection_calculable',
      includedInTotals: true,
      isStraddlingCompetence: false,
      deduplicatedLinkedCount: monthProof.linkedDedupedLegacyCount,
      distinctLegacyCount: monthProof.distinctLegacyCount,
      legacyVerifiedNoCandidateCount: monthProof.legacyVerifiedNoCandidateCount,
      excludedUnreconciledCount: 0,
      excludedPendingValueCount: 0,
      excludedNotReviewedCount: 0,
      excludedAfterCutoffLegacyCount: 0,
      netRevenue,
      recognizedCost,
      realizedProfit,
      blockingReasons: [],
    })
  }

  const calculableMonths = evaluatedMonths.filter((m) => m.includedInTotals)
  const excludedMonths = evaluatedMonths.filter((m) => !m.includedInTotals)
  const hasPreCutoffCalculable = calculableMonths.some(
    (m) => m.status === 'proven_intersection_calculable',
  )

  let intersectionStatus: Bi04ReconciledSection['intersectionStatus']
  if (calculableMonths.length === 0) {
    intersectionStatus = 'blocked'
  } else if (!hasPreCutoffCalculable && calculableMonths.every((m) => m.status === 'operational_post_cutoff')) {
    intersectionStatus = 'post_cutoff_operational_only'
  } else if (excludedMonths.length === 0) {
    intersectionStatus = 'proven_complete'
  } else {
    intersectionStatus = 'proven_partial'
  }

  const periodTotals =
    calculableMonths.length === 0
      ? null
      : {
          netRevenue: aggregateMetricValues(evaluatedMonths.map((m) => m.netRevenue)),
          recognizedCost: aggregateMetricValues(evaluatedMonths.map((m) => m.recognizedCost)),
          realizedProfit: aggregateMetricValues(evaluatedMonths.map((m) => m.realizedProfit)),
        }

  return {
    hasConfirmedOpening: true,
    persistedProof,
    straddlingCompetence,
    snapshotFreshness,
    intersectionStatus,
    months: evaluatedMonths,
    calculableMonthCount: calculableMonths.length,
    excludedMonthCount: excludedMonths.length,
    periodTotals,
    nonApplicableCapabilities,
    blockingGaps,
    drillDown,
  }
}

// =============================================================================
// Seção 6: Posição empresarial (D-23) e fotografias condicionais (MIG-04)
// =============================================================================

function stockCostToPositionMetric(
  costCapital: MonetaryCoverageAggregate | null,
  fallbackReason: Bi04PositionUnavailableReason,
): Bi04PositionMetric<AggregateMoneyCents> {
  if (!costCapital) {
    return { status: 'unavailable', value: null, reason: fallbackReason }
  }
  if (costCapital.coverageStatus === 'empty') {
    return { status: 'available', value: 0n, isConfirmedZero: true }
  }
  if (costCapital.coverageStatus === 'complete' && costCapital.completeTotalCents !== null) {
    return {
      status: 'available',
      value: costCapital.completeTotalCents,
      isConfirmedZero:
        costCapital.completeTotalCents === 0n &&
        costCapital.declaredZeroItemCount === costCapital.itemCount,
    }
  }
  if (costCapital.coverageStatus === 'partial' && costCapital.knownSubtotalCents !== null) {
    return {
      status: 'partial',
      knownValue: costCapital.knownSubtotalCents,
      reason: 'stock_cost_coverage_incomplete',
    }
  }
  return { status: 'unavailable', value: null, reason: 'stock_cost_unavailable' }
}

function buildConditionalMig04Snapshots(
  input?: Bi04SourceInput<readonly Bi04HistoricalEquitySnapshot[]>,
): { readonly view: Bi04ConditionalMig04Snapshots; readonly excludedPersonalItemsCount: number } {
  if (!input) {
    return {
      view: {
        status: 'not_adopted_mig04_pending',
        unavailableReason: null,
        separateFromOperationalPosition: true,
        excludedProjectionCount: 0,
        excludedPersonalOnlySnapshotCount: 0,
        snapshots: [],
      },
      excludedPersonalItemsCount: 0,
    }
  }
  if (input.status === 'unavailable') {
    return {
      view: {
        status: 'unavailable',
        unavailableReason: input.reason,
        separateFromOperationalPosition: true,
        excludedProjectionCount: 0,
        excludedPersonalOnlySnapshotCount: 0,
        snapshots: [],
      },
      excludedPersonalItemsCount: 0,
    }
  }

  let excludedProjectionCount = 0
  let excludedPersonalOnlySnapshotCount = 0
  let excludedPersonalItemsCount = 0
  const snapshots: Bi04ConditionalMig04SnapshotView[] = []

  for (const snap of input.data) {
    if (snap.isProjection) {
      excludedProjectionCount += 1
      continue
    }
    const personalItems = snap.items.filter((i) => i.kind === 'personal')
    excludedPersonalItemsCount += personalItems.length
    if (snap.scope === 'personal_only') {
      excludedPersonalOnlySnapshotCount += 1
      continue
    }
    const businessItems = snap.items.filter((i) => i.kind === 'business')
    const unclassifiedItems = snap.items.filter((i) => i.kind === 'unclassified_aggregate')
    let businessSubtotalCents = 0n
    for (const item of businessItems) {
      businessSubtotalCents += BigInt(item.amountCents)
    }
    snapshots.push({
      snapshotId: snap.snapshotId,
      snapshotDate: snap.snapshotDate,
      basis: snap.basis,
      scope: snap.scope,
      businessSubtotalCents,
      excludedPersonalItemCount: personalItems.length,
      excludedUnclassifiedItemCount: unclassifiedItems.length,
      note: snap.note ?? null,
    })
  }

  return {
    view: {
      status: 'available',
      unavailableReason: null,
      separateFromOperationalPosition: true,
      excludedProjectionCount,
      excludedPersonalOnlySnapshotCount,
      snapshots,
    },
    excludedPersonalItemsCount,
  }
}

function confirmedPositionAmount(value: AggregateMoneyCents): Bi04PositionMetric<AggregateMoneyCents> {
  return { status: 'available', value, isConfirmedZero: value === 0n }
}

function cashFromPositionSnapshot(proof: OpeningCashSingleSnapshotRead): Bi04PositionMetric<AggregateMoneyCents> {
  const cash = evaluateOpeningCashPositionProof(proof)
  if (cash.status === 'available') return { status: cash.status, value: cash.value, isConfirmedZero: cash.isConfirmedZero }
  if (cash.status === 'partial') return { status: cash.status, knownValue: cash.knownValue, reason: cash.reason }
  return { status: cash.status, value: null, reason: cash.reason }
}

export function buildBi04BusinessPosition(params: {
  readonly positionDate: string
  readonly finance: Bi04FinanceSection
  readonly stockAndAlerts: Bi04StockAndAlertsSection
  readonly snapshot?: Bi04PositionComponentsSnapshot
  readonly historicalEquitySnapshots?: Bi04SourceInput<readonly Bi04HistoricalEquitySnapshot[]>
}): Bi04BusinessPositionSection {
  const { positionDate, finance, stockAndAlerts, snapshot } = params
  const cash = snapshot ? cashFromPositionSnapshot(snapshot.cashProof) : finance.cashPosition.reconciledCashBalance
  const stockAtCost = stockCostToPositionMetric(
    snapshot?.stockCost ?? stockAndAlerts.costCapital,
    stockAndAlerts.unavailableReason ?? 'source_unavailable',
  )
  const operationalReceivables = snapshot
    ? confirmedPositionAmount(snapshot.receivablesCents) : finance.commitments.receivablesRemaining
  const operationalPayables = snapshot ? confirmedPositionAmount(snapshot.payablesCents) : finance.commitments.payablesRemaining
  const openSaleCharges = snapshot ? confirmedPositionAmount(snapshot.saleChargesCents) : finance.commitments.saleChargesOpen
  const refundableReservationDeposits = snapshot
    ? confirmedPositionAmount(snapshot.refundableDepositsCents) : finance.commitments.refundableReservationDeposits

  const coverageGaps: Bi04BusinessPositionGap[] = []
  const recordGap = (
    component: Bi04BusinessPositionGap['component'],
    metric: Bi04PositionMetric<AggregateMoneyCents>,
  ): void => {
    if (metric.status !== 'available') {
      coverageGaps.push({
        component,
        reason: metric.reason,
        message: BI04_POSITION_UNAVAILABLE_LABELS[metric.reason],
      })
    }
  }

  recordGap('cash', cash)
  recordGap('stock_at_cost', stockAtCost)
  recordGap('operational_receivables', operationalReceivables)
  recordGap('operational_payables', operationalPayables)
  recordGap('open_sale_charges', openSaleCharges)
  recordGap('refundable_reservation_deposits', refundableReservationDeposits)

  const hasNonZeroUnlinkedOpeningBalances =
    (finance.commitments.openingReceivablesSnapshot !== null &&
      finance.commitments.openingReceivablesSnapshot.amountCents > 0n) ||
    (finance.commitments.openingPayablesSnapshot !== null &&
      finance.commitments.openingPayablesSnapshot.amountCents > 0n)

  const openingBalancesNotLinked = snapshot?.openingBalancesNotLinkedToSettlements ?? hasNonZeroUnlinkedOpeningBalances
  if (openingBalancesNotLinked) {
    coverageGaps.push({
      component: 'opening_receivables_payables_link',
      reason: 'opening_balances_not_linked_to_settlements',
      message: BI04_POSITION_UNAVAILABLE_LABELS.opening_balances_not_linked_to_settlements,
    })
  }

  if (stockAndAlerts.confirmedLiquidationEstimate.status !== 'available') {
    coverageGaps.push({
      component: 'liquidation_estimate',
      reason: stockAndAlerts.confirmedLiquidationEstimate.reason,
      message: BI04_POSITION_UNAVAILABLE_LABELS[stockAndAlerts.confirmedLiquidationEstimate.reason],
    })
  }

  const assetMetrics = [cash, stockAtCost, operationalReceivables]
  const liabilityMetrics = [operationalPayables, openSaleCharges, refundableReservationDeposits]

  const sumKnown = (list: readonly Bi04PositionMetric<AggregateMoneyCents>[]): AggregateMoneyCents | null => {
    let sum = 0n
    let anyKnown = false
    for (const m of list) {
      if (m.status === 'available') {
        sum += m.value
        anyKnown = true
      } else if (m.status === 'partial') {
        sum += m.knownValue
        anyKnown = true
      }
    }
    return anyKnown ? sum : null
  }

  const knownGrossAssetsSubtotalCents = sumKnown(assetMetrics)
  const knownLiabilitiesSubtotalCents = sumKnown(liabilityMetrics)

  const allCoreAvailable =
    assetMetrics.every((m) => m.status === 'available') &&
    liabilityMetrics.every((m) => m.status === 'available') &&
    !openingBalancesNotLinked

  let netBusinessPosition: Bi04PositionMetric<AggregateMoneyCents>
  if (snapshot && allCoreAvailable && knownGrossAssetsSubtotalCents !== null && knownLiabilitiesSubtotalCents !== null) {
    const net = knownGrossAssetsSubtotalCents - knownLiabilitiesSubtotalCents
    netBusinessPosition = {
      status: 'available',
      value: net,
      isConfirmedZero: net === 0n,
    }
  } else if (knownGrossAssetsSubtotalCents !== null || knownLiabilitiesSubtotalCents !== null) {
    const knownNet = (knownGrossAssetsSubtotalCents ?? 0n) - (knownLiabilitiesSubtotalCents ?? 0n)
    netBusinessPosition = {
      status: 'partial',
      knownValue: knownNet,
      reason: openingBalancesNotLinked
        ? 'opening_balances_not_linked_to_settlements'
        : allCoreAvailable ? 'position_snapshot_unverified' : 'incomplete_position_components',
    }
  } else {
    netBusinessPosition = {
      status: 'unavailable',
      value: null,
      reason: 'incomplete_position_components',
    }
  }

  const { view: historicalSnapshots, excludedPersonalItemsCount } = buildConditionalMig04Snapshots(
    params.historicalEquitySnapshots,
  )

  const pendingDecisions: readonly Bi04PendingDecisionNote[] = [
    {
      decisionId: 'D-23',
      scope: 'Posição empresarial líquida',
      summary:
        'Aprovar dedução de contas a pagar, encargos de venda em aberto e sinais devolvíveis na posição líquida, com total completo apenas quando todos os componentes tiverem cobertura verificada.',
    },
    {
      decisionId: 'D-17',
      scope: 'Fotografias patrimoniais e bens pessoais (MIG-04)',
      summary:
        'Adoção opcional da MIG-04, escolha de fotografias/categorias históricas e preferência de exibição de bens pessoais fora do patrimônio empresarial.',
    },
  ]

  return {
    temporalAxis: 'position_date',
    positionDate,
    stockBasis: 'cost',
    personalAssetsExcluded: true,
    excludedPersonalItemsCount,
    components: {
      cash,
      stockAtCost,
      operationalReceivables,
      operationalPayables,
      openSaleCharges,
      refundableReservationDeposits,
    },
    separateOpeningSnapshots: {
      receivables: finance.commitments.openingReceivablesSnapshot,
      payables: finance.commitments.openingPayablesSnapshot,
      note: 'Saldos de abertura a receber e a pagar (MIG-03) são fotografias na data de corte sem vínculo de liquidação posterior; nunca são somados aos saldos operacionais vivos.',
    },
    stockValuationReferences: {
      listedSaleValue: stockAndAlerts.listedSaleValue,
      confirmedLiquidationEstimate: stockAndAlerts.confirmedLiquidationEstimate,
      neverMixedWithPrimaryStockBasis: true,
    },
    knownGrossAssetsSubtotalCents,
    knownLiabilitiesSubtotalCents,
    netBusinessPosition,
    d23ApprovalPending: true,
    coverageGaps,
    pendingDecisions,
    historicalSnapshots,
  }
}

// =============================================================================
// Montagem do relatório principal do Painel (BI-04)
// =============================================================================

export function buildBi04DashboardReport(inputs: Bi04DashboardInputs): Bi04DashboardReport {
  assertNonEmptyCompanyId(inputs.companyId)
  const currencyCode: CurrencyCode = inputs.currencyCode ?? 'BRL'
  const temporalAxes = resolveBi04TemporalAxes({
    timezone: inputs.timezone,
    businessDate: inputs.businessDate,
    query: inputs.query,
  })
  const filters = normalizeBi04Filters(inputs.query.filters)
  const activeFilterKeys = getActiveFilterKeys(filters)

  const openingSnapshot = inputs.openingState?.status === 'loaded' ? inputs.openingState.data : null
  const persistedOpening = openingSnapshot?.persisted ?? null
  if (persistedOpening) {
    assertSameCompany(inputs.companyId, persistedOpening.receipt.companyId, 'MIG-03')
  }

  const currentPosition = temporalAxes.positionDate === inputs.businessDate
  const openingUnavailableReason = inputs.openingState?.status === 'unavailable' ? inputs.openingState.reason : null

  const result = buildResultSection({
    companyId: inputs.companyId,
    source: inputs.query.source,
    temporal: temporalAxes,
    filters,
    activeFilterKeys,
    bi01: inputs.bi01,
  })

  const bi02 = buildBi02Section({
    source: inputs.query.source,
    temporal: temporalAxes,
    filters,
    activeFilterKeys,
    groupBy: inputs.query.rankingGroupBy ?? 'category',
    metric: inputs.query.rankingMetric ?? 'total_profit',
    bi02: inputs.bi02,
  })

  const bi03 = buildBi03Section({
    companyId: inputs.companyId,
    source: inputs.query.source,
    filters,
    activeFilterKeys,
    metric: inputs.query.acquisitionRankingMetric ?? 'realizedProfit',
    bi03: inputs.bi03,
  })

  const finance = buildFinanceSection({
    companyId: inputs.companyId,
    source: inputs.query.source,
    temporal: temporalAxes,
    filters,
    activeFilterKeys,
    bi01: inputs.bi01,
    finance: inputs.finance,
    salesTotals: inputs.salesTotals,
    reservationTotals: inputs.reservationTotals,
    persistedOpening,
    openingUnavailableReason,
    currentPosition,
    postCutoffCash: inputs.postCutoffCash,
    lateCashEntry: inputs.lateCashEntry,
    openingCashPositionProof: inputs.openingCashPositionProof,
  })

  const stockAndAlerts = buildStockAndAlertsSection({
    companyId: inputs.companyId,
    temporal: temporalAxes,
    filters,
    activeFilterKeys,
    inventoryTotals: inputs.inventoryTotals,
    alertsReport: inputs.alertsReport,
    alertsCounts: inputs.alertsCounts,
    currentPosition,
  })

  const reconciledBase = evaluateBi04ReconciledIntersection({
    companyId: inputs.companyId,
    temporal: temporalAxes,
    filters,
    persistedOpening,
    openingStateUnavailable: openingUnavailableReason !== null,
    reconciledEvidence: inputs.reconciledEvidence,
  })
  // Diagnóstico de integridade da base mensal: só anexa informação; totais, meses e lacunas ficam como estão.
  const reconciled = {
    ...reconciledBase,
    ...(persistedOpening && inputs.monthlyHistoryEvidence
      ? {
          monthlyHistoryIntegrity: evaluateBi04MonthlyHistoryIntegrity({
            companyId: inputs.companyId,
            persistedOpening,
            evidence: inputs.monthlyHistoryEvidence,
          }),
        }
      : {}),
    // Apuração mensal de vendas: só anexa informação ao cartão; totais, meses e lacunas ficam como estão.
    ...(persistedOpening && inputs.monthlySalesValues
      ? {
          monthlySalesValues: evaluateBi04MonthlySalesValues({
            companyId: inputs.companyId,
            persistedOpening,
            input: inputs.monthlySalesValues,
          }),
        }
      : {}),
    ...(inputs.query.source === 'reconciled' && inputs.precutoffExpenses
      ? { precutoffExpenses: inputs.precutoffExpenses }
      : {}),
  }

  const positionSnapshot = currentPosition && inputs.query.source !== 'legacy' && !activeFilterKeys.some((key) => key !== 'minSample') &&
    inputs.positionSnapshot?.positionDate === temporalAxes.positionDate ? inputs.positionSnapshot : undefined
  if (positionSnapshot) assertSameCompany(inputs.companyId, positionSnapshot.companyId, 'Posição empresarial')
  const businessPosition = buildBi04BusinessPosition({
    positionDate: temporalAxes.positionDate,
    finance,
    stockAndAlerts,
    snapshot: positionSnapshot,
    historicalEquitySnapshots: inputs.historicalEquitySnapshots,
  })

  const pendingDecisions: readonly Bi04PendingDecisionNote[] = [
    ...businessPosition.pendingDecisions,
    {
      decisionId: 'D-11 / D-18 / MIG-03',
      scope: 'Consolidação operacional + legado',
      summary:
        'Data de corte real, valores reais, precedência em divergência, método do mês atravessado, reabertura/compensação e reconciliação de despesas legadas.',
    },
    {
      decisionId: 'D-19',
      scope: 'Fechamento mensal, despesas gerais e amostra mínima',
      summary:
        'Validação final da política v1 de fechamento mensal, dedução separada de despesas gerais e amostra mínima padrão (3 unidades) para médias e percentuais.',
    },
    {
      decisionId: 'D-22',
      scope: 'Recuperação de capital e contraprestação em itens',
      summary:
        'Validação das duas bases (principal pago vs contratado) e modelagem futura de contraprestação em itens.',
    },
  ]

  return {
    contractVersion: BI04_CONTRACT_VERSION,
    companyId: inputs.companyId,
    currencyCode,
    source: inputs.query.source,
    temporalAxes,
    filters,
    quickActions: buildQuickActions(filters, result.drillDown),
    result,
    rankings: { bi02, bi03 },
    finance,
    stockAndAlerts,
    reconciled,
    businessPosition,
    pendingDecisions,
  }
}

// =============================================================================
// Contrato de exportação (a partir do mesmo resultado filtrado, texto seguro)
// =============================================================================

function formatPercentPtBr(value: number): string {
  return `${value.toFixed(2).replace('.', ',')}%`
}

function formatDaysPtBr(value: number): string {
  return `${value.toFixed(2).replace('.', ',')} dias`
}

function metricValueToExportFields(
  metric: MetricValue<AggregateMoneyCents>,
  coverageStatus: string,
  confirmedZeroHint: boolean,
): Pick<
  Bi04ExportRow,
  'valueState' | 'rawValue' | 'formattedValue' | 'coverageStatus' | 'reasonCode' | 'reasonLabel'
> {
  if (metric.status === 'available') {
    const isZero = metric.value === 0n && confirmedZeroHint
    return {
      valueState: isZero ? 'confirmed_zero' : 'available',
      rawValue: metric.value.toString(),
      formattedValue: isZero ? `${formatBrlCents(0n)} (zero confirmado)` : formatBrlCents(metric.value),
      coverageStatus,
      reasonCode: null,
      reasonLabel: null,
    }
  }
  if (metric.status === 'partial') {
    return {
      valueState: 'partial',
      rawValue: metric.knownValue.toString(),
      formattedValue: `Parcial: ${formatBrlCents(metric.knownValue)}`,
      coverageStatus,
      reasonCode: metric.reason,
      reasonLabel: METRIC_UNAVAILABLE_REASON_LABELS[metric.reason],
    }
  }
  return {
    valueState: 'unavailable',
    rawValue: null,
    formattedValue: 'Indisponível',
    coverageStatus,
    reasonCode: metric.reason,
    reasonLabel: METRIC_UNAVAILABLE_REASON_LABELS[metric.reason],
  }
}

function percentMetricToExportFields(
  metric: MetricValue<number>,
  coverageStatus: string,
): Pick<
  Bi04ExportRow,
  'valueState' | 'rawValue' | 'formattedValue' | 'coverageStatus' | 'reasonCode' | 'reasonLabel'
> {
  if (metric.status === 'available') {
    return {
      valueState: 'available',
      rawValue: metric.value.toFixed(2),
      formattedValue: formatPercentPtBr(metric.value),
      coverageStatus,
      reasonCode: null,
      reasonLabel: null,
    }
  }
  if (metric.status === 'partial') {
    return {
      valueState: 'partial',
      rawValue: metric.knownValue.toFixed(2),
      formattedValue: `Parcial: ${formatPercentPtBr(metric.knownValue)}`,
      coverageStatus,
      reasonCode: metric.reason,
      reasonLabel: METRIC_UNAVAILABLE_REASON_LABELS[metric.reason],
    }
  }
  return {
    valueState: 'unavailable',
    rawValue: null,
    formattedValue: 'Indisponível',
    coverageStatus,
    reasonCode: metric.reason,
    reasonLabel: METRIC_UNAVAILABLE_REASON_LABELS[metric.reason],
  }
}

function positionMetricToExportFields(
  metric: Bi04PositionMetric<AggregateMoneyCents>,
): Pick<
  Bi04ExportRow,
  'valueState' | 'rawValue' | 'formattedValue' | 'coverageStatus' | 'reasonCode' | 'reasonLabel'
> {
  if (metric.status === 'available') {
    const isZero = Boolean(metric.isConfirmedZero && metric.value === 0n)
    return {
      valueState: isZero ? 'confirmed_zero' : 'available',
      rawValue: metric.value.toString(),
      formattedValue: isZero ? `${formatBrlCents(0n)} (zero confirmado)` : formatBrlCents(metric.value),
      coverageStatus: 'complete',
      reasonCode: null,
      reasonLabel: null,
    }
  }
  if (metric.status === 'partial') {
    return {
      valueState: 'partial',
      rawValue: metric.knownValue.toString(),
      formattedValue: `Parcial: ${formatBrlCents(metric.knownValue)}`,
      coverageStatus: 'partial',
      reasonCode: metric.reason,
      reasonLabel: BI04_POSITION_UNAVAILABLE_LABELS[metric.reason],
    }
  }
  return {
    valueState: 'unavailable',
    rawValue: null,
    formattedValue: 'Indisponível',
    coverageStatus: 'unavailable',
    reasonCode: metric.reason,
    reasonLabel: BI04_POSITION_UNAVAILABLE_LABELS[metric.reason],
  }
}

function monetaryAggregateToExportFields(
  aggregate: MonetaryCoverageAggregate | null,
  fallbackReason: Bi04SourceUnavailableReason,
): Pick<
  Bi04ExportRow,
  'valueState' | 'rawValue' | 'formattedValue' | 'coverageStatus' | 'reasonCode' | 'reasonLabel'
> {
  if (!aggregate) {
    return {
      valueState: 'unavailable',
      rawValue: null,
      formattedValue: 'Indisponível',
      coverageStatus: 'unavailable',
      reasonCode: fallbackReason,
      reasonLabel: BI04_SOURCE_UNAVAILABLE_LABELS[fallbackReason],
    }
  }
  if (aggregate.coverageStatus === 'empty') {
    return {
      valueState: 'confirmed_zero',
      rawValue: '0',
      formattedValue: `${formatBrlCents(0n)} (sem itens)`,
      coverageStatus: aggregate.coverageStatus,
      reasonCode: null,
      reasonLabel: MONETARY_COVERAGE_STATUS_LABELS.empty,
    }
  }
  if (aggregate.coverageStatus === 'complete' && aggregate.completeTotalCents !== null) {
    const isZero =
      aggregate.completeTotalCents === 0n && aggregate.declaredZeroItemCount === aggregate.itemCount
    return {
      valueState: isZero ? 'confirmed_zero' : 'available',
      rawValue: aggregate.completeTotalCents.toString(),
      formattedValue: isZero
        ? `${formatBrlCents(0n)} (zero confirmado)`
        : formatBrlCents(aggregate.completeTotalCents),
      coverageStatus: aggregate.coverageStatus,
      reasonCode: null,
      reasonLabel: null,
    }
  }
  if (aggregate.coverageStatus === 'partial' && aggregate.knownSubtotalCents !== null) {
    return {
      valueState: 'partial',
      rawValue: aggregate.knownSubtotalCents.toString(),
      formattedValue: `Parcial: ${formatBrlCents(aggregate.knownSubtotalCents)}`,
      coverageStatus: aggregate.coverageStatus,
      reasonCode: 'stock_cost_coverage_incomplete',
      reasonLabel: MONETARY_COVERAGE_STATUS_LABELS.partial,
    }
  }
  return {
    valueState: 'unavailable',
    rawValue: null,
    formattedValue: 'Indisponível',
    coverageStatus: aggregate.coverageStatus,
    reasonCode: 'stock_cost_unavailable',
    reasonLabel: MONETARY_COVERAGE_STATUS_LABELS.unavailable,
  }
}

export function buildBi04ExportDocument(
  report: Bi04DashboardReport,
  options: Bi04ExportOptions = {},
): Bi04ExportDocument {
  const rows: Bi04ExportRow[] = []
  const competenceScope = `${report.temporalAxes.competencePeriod.startMonth}..${report.temporalAxes.competencePeriod.endMonth}`
  const cashScope = `${report.temporalAxes.cashWindow.startDate}..${report.temporalAxes.cashWindow.endDate}`
  const positionScope = report.temporalAxes.positionDate

  // 1. Resumo do período e série mensal (BI-01)
  if (report.result.periodSummary) {
    const summary = report.result.periodSummary
    const summaryCoverage =
      summary.realizedProfit.status === 'available'
        ? 'complete'
        : summary.realizedProfit.status === 'partial'
          ? 'partial'
          : 'no_data'
    const zeroHint = summary.soldUnitCount === 0 && summary.closedCompleteMonthCount === summary.monthCount
    rows.push({
      section: 'summary',
      metricKey: 'period_realized_profit',
      label: 'Lucro realizado do período',
      dimensionKey: competenceScope,
      source: report.source,
      temporalScope: competenceScope,
      valueKind: 'money_cents',
      ...metricValueToExportFields(summary.realizedProfit, summaryCoverage, zeroHint),
      sampleEligible: summary.soldUnitCount,
      sampleExcluded: null,
      rank: null,
      isTied: null,
      originRef: `bi01:${report.source}:${competenceScope}`,
    })
    rows.push({
      section: 'summary',
      metricKey: 'period_net_revenue',
      label: 'Receita líquida do período',
      dimensionKey: competenceScope,
      source: report.source,
      temporalScope: competenceScope,
      valueKind: 'money_cents',
      ...metricValueToExportFields(summary.netRevenue, summaryCoverage, zeroHint),
      sampleEligible: summary.soldUnitCount,
      sampleExcluded: null,
      rank: null,
      isTied: null,
      originRef: `bi01:${report.source}:${competenceScope}`,
    })
    rows.push({
      section: 'summary',
      metricKey: 'period_margin_percent',
      label: 'Margem ponderada do período',
      dimensionKey: competenceScope,
      source: report.source,
      temporalScope: competenceScope,
      valueKind: 'percent',
      ...percentMetricToExportFields(summary.marginPercent, summaryCoverage),
      sampleEligible: summary.soldUnitCount,
      sampleExcluded: null,
      rank: null,
      isTied: null,
      originRef: `bi01:${report.source}:${competenceScope}`,
    })
    rows.push({
      section: 'summary',
      metricKey: 'period_roi_percent',
      label: 'ROI ponderado do período',
      dimensionKey: competenceScope,
      source: report.source,
      temporalScope: competenceScope,
      valueKind: 'percent',
      ...percentMetricToExportFields(summary.roiPercent, summaryCoverage),
      sampleEligible: summary.soldUnitCount,
      sampleExcluded: null,
      rank: null,
      isTied: null,
      originRef: `bi01:${report.source}:${competenceScope}`,
    })
  } else {
    const reason = report.result.unavailableReason
    rows.push({
      section: 'summary',
      metricKey: 'period_realized_profit',
      label: 'Lucro realizado do período',
      dimensionKey: competenceScope,
      source: report.source,
      temporalScope: competenceScope,
      valueState: 'unavailable',
      valueKind: 'money_cents',
      rawValue: null,
      formattedValue: 'Indisponível',
      coverageStatus: 'unavailable',
      reasonCode: reason,
      reasonLabel:
        reason && reason in BI04_SOURCE_UNAVAILABLE_LABELS
          ? BI04_SOURCE_UNAVAILABLE_LABELS[reason as Bi04SourceUnavailableReason]
          : reason && reason in METRIC_UNAVAILABLE_REASON_LABELS
            ? METRIC_UNAVAILABLE_REASON_LABELS[reason as MetricUnavailableReason]
            : null,
      sampleEligible: null,
      sampleExcluded: null,
      rank: null,
      isTied: null,
      originRef: `bi01:${report.source}:${competenceScope}`,
    })
  }

  for (const point of report.result.series) {
    const isConfirmedZero = point.coverageStatus === 'zero_activity_confirmed'
    rows.push({
      section: 'competence_series',
      metricKey: 'month_realized_profit',
      label: `Lucro por competência (${point.competenceKey})`,
      dimensionKey: point.competenceKey,
      source: point.source,
      temporalScope: point.competenceKey,
      valueKind: 'money_cents',
      ...metricValueToExportFields(point.realizedProfit, point.coverageStatus, isConfirmedZero),
      sampleEligible: point.soldUnitCount,
      sampleExcluded: null,
      rank: null,
      isTied: null,
      originRef: `bi01:${point.source}:${point.competenceKey}`,
    })

    const afterExp = point.resultAfterGeneralExpenses
    rows.push({
      section: 'competence_series',
      metricKey: 'month_result_after_general_expenses',
      label: `Resultado após despesas gerais (${point.competenceKey})`,
      dimensionKey: point.competenceKey,
      source: point.source,
      temporalScope: point.competenceKey,
      valueState:
        afterExp.status === 'available'
          ? afterExp.value === 0n && isConfirmedZero
            ? 'confirmed_zero'
            : 'available'
          : 'unavailable',
      valueKind: 'money_cents',
      rawValue: afterExp.status === 'available' ? afterExp.value.toString() : null,
      formattedValue:
        afterExp.status === 'available' ? formatBrlCents(afterExp.value) : 'Indisponível',
      coverageStatus:
        afterExp.status === 'available'
          ? PERIOD_COVERAGE_STATUS_LABELS[point.coverageStatus]
          : 'unavailable',
      reasonCode: afterExp.status === 'unavailable' ? afterExp.reason : null,
      reasonLabel:
        afterExp.status === 'unavailable'
          ? RESULT_AFTER_GENERAL_EXPENSES_UNAVAILABLE_REASON_LABELS[afterExp.reason]
          : null,
      sampleEligible: afterExp.status === 'available' ? afterExp.deductedObligationCount : null,
      sampleExcluded: null,
      rank: null,
      isTied: null,
      originRef: `bi01:${point.source}:${point.competenceKey}:after_general_expenses`,
    })
  }

  // 2. Fluxo de caixa na janela explícita e compromissos
  if (report.finance.cashWindowFlow.status === 'available' && report.finance.cashWindowFlow.netCashFlowCents !== null) {
    const net = report.finance.cashWindowFlow.netCashFlowCents
    rows.push({
      section: 'cash_series',
      metricKey: 'cash_window_net_flow',
      label: 'Fluxo de caixa líquido na janela',
      dimensionKey: cashScope,
      source: report.source,
      temporalScope: cashScope,
      valueState: net === 0n && report.finance.cashWindowFlow.entryCount === 0 ? 'confirmed_zero' : 'available',
      valueKind: 'money_cents',
      rawValue: net.toString(),
      formattedValue: formatBrlCents(net),
      coverageStatus: 'complete',
      reasonCode: null,
      reasonLabel: null,
      sampleEligible: report.finance.cashWindowFlow.entryCount,
      sampleExcluded: null,
      rank: null,
      isTied: null,
      originRef: `fin01:cash:${cashScope}`,
    })
  } else {
    const reason = report.finance.cashWindowFlow.reason
    rows.push({
      section: 'cash_series',
      metricKey: 'cash_window_net_flow',
      label: 'Fluxo de caixa líquido na janela',
      dimensionKey: cashScope,
      source: report.source,
      temporalScope: cashScope,
      valueState: 'unavailable',
      valueKind: 'money_cents',
      rawValue: null,
      formattedValue: 'Indisponível',
      coverageStatus: 'unavailable',
      reasonCode: reason,
      reasonLabel:
        reason === 'legacy_history_does_not_create_cash_entries'
          ? 'Histórico legado não gera movimentações de caixa'
          : reason
            ? BI04_SOURCE_UNAVAILABLE_LABELS[reason]
            : null,
      sampleEligible: null,
      sampleExcluded: null,
      rank: null,
      isTied: null,
      originRef: `fin01:cash:${cashScope}`,
    })
  }

  rows.push({
    section: 'finance_commitments',
    metricKey: 'payables_remaining',
    label: 'Contas a pagar em aberto',
    dimensionKey: positionScope,
    source: report.source,
    temporalScope: positionScope,
    valueKind: 'money_cents',
    ...positionMetricToExportFields(report.finance.commitments.payablesRemaining),
    sampleEligible: report.finance.commitments.payablesOpenCount,
    sampleExcluded: null,
    rank: null,
    isTied: null,
    originRef: `fin01:payables:${positionScope}`,
  })
  rows.push({
    section: 'finance_commitments',
    metricKey: 'receivables_remaining',
    label: 'Recebíveis de vendas em aberto',
    dimensionKey: positionScope,
    source: report.source,
    temporalScope: positionScope,
    valueKind: 'money_cents',
    ...positionMetricToExportFields(report.finance.commitments.receivablesRemaining),
    sampleEligible: report.finance.commitments.receivablesOpenCount,
    sampleExcluded: null,
    rank: null,
    isTied: null,
    originRef: `neg02:receivables:${positionScope}`,
  })
  rows.push({
    section: 'finance_commitments',
    metricKey: 'refundable_reservation_deposits',
    label: 'Sinais devolvíveis de reservas abertas',
    dimensionKey: positionScope,
    source: report.source,
    temporalScope: positionScope,
    valueKind: 'money_cents',
    ...positionMetricToExportFields(report.finance.commitments.refundableReservationDeposits),
    sampleEligible: report.finance.commitments.openReservationCount,
    sampleExcluded: null,
    rank: null,
    isTied: null,
    originRef: `neg01:deposits:${positionScope}`,
  })

  // 3. Rankings BI-02 (preservando cobertura, empates e unranked sem cobertura falsa)
  const bi02 = report.rankings.bi02
  const bi02Scope = bi02.window ? `${bi02.window.startDate}..${bi02.window.endDate}` : competenceScope
  if (bi02.ranking) {
    const rankingCoverage = bi02.isComparable ? 'complete' : bi02.coverage?.declared ?? 'partial'
    const valueKind: Bi04ExportRow['valueKind'] =
      bi02.selectedMetric === 'total_profit' || bi02.selectedMetric === 'average_profit_per_unit'
        ? 'money_cents'
        : bi02.selectedMetric === 'margin' ||
            bi02.selectedMetric === 'roi' ||
            bi02.selectedMetric === 'sell_through'
          ? 'percent'
          : bi02.selectedMetric === 'turnover'
            ? 'days'
            : 'count'

    for (const entry of bi02.ranking.ranked) {
      const meta = bi02.groupMetaByKey[entry.groupKey]
      const groupLabel = meta?.label ?? entry.groupKey
      const formatted =
        valueKind === 'money_cents'
          ? formatBrlCents(BigInt(entry.sortValue))
          : valueKind === 'percent'
            ? formatPercentPtBr(Number(entry.sortValue))
            : valueKind === 'days'
              ? formatDaysPtBr(Number(entry.sortValue))
              : entry.sortValue
      rows.push({
        section: 'ranking_bi02',
        metricKey: `bi02_ranking_${bi02.selectedMetric}`,
        label: groupLabel,
        dimensionKey: entry.groupKey,
        source: report.source,
        temporalScope: bi02Scope,
        valueState: bi02.isComparable ? 'available' : 'partial',
        valueKind,
        rawValue: entry.sortValue,
        formattedValue: bi02.isComparable ? formatted : `Cobertura não verificada: ${formatted}`,
        coverageStatus: rankingCoverage,
        reasonCode: bi02.isComparable ? null : (bi02.coverage?.reason ?? 'missing_period_coverage_evidence'),
        reasonLabel: bi02.isComparable
          ? null
          : BI02_UNAVAILABLE_REASON_LABELS[
              bi02.coverage?.reason ?? 'missing_period_coverage_evidence'
            ],
        sampleEligible: meta?.sampleEligible ?? null,
        sampleExcluded: meta?.sampleExcluded ?? null,
        rank: entry.rank,
        isTied: entry.isTied,
        originRef: `bi02:${bi02.groupBy}:${entry.groupKey}`,
      })
    }

    for (const unranked of bi02.ranking.unranked) {
      const meta = bi02.groupMetaByKey[unranked.groupKey]
      const groupLabel = meta?.label ?? unranked.groupKey
      const isSample = unranked.reason === 'below_minimum_sample'
      rows.push({
        section: 'ranking_bi02',
        metricKey: `bi02_ranking_${bi02.selectedMetric}`,
        label: groupLabel,
        dimensionKey: unranked.groupKey,
        source: report.source,
        temporalScope: bi02Scope,
        valueState: isSample ? 'below_minimum_sample' : 'unranked',
        valueKind,
        rawValue: null,
        formattedValue: isSample ? 'Abaixo da amostra mínima' : 'Fora do ranking',
        coverageStatus: rankingCoverage,
        reasonCode: unranked.reason,
        reasonLabel:
          unranked.reason === 'partial_result_not_comparable'
            ? 'Resultado parcial não comparável no ranking'
            : BI02_UNAVAILABLE_REASON_LABELS[unranked.reason],
        sampleEligible: meta?.sampleEligible ?? null,
        sampleExcluded: meta?.sampleExcluded ?? null,
        rank: null,
        isTied: null,
        originRef: `bi02:${bi02.groupBy}:${unranked.groupKey}`,
      })
    }
  } else {
    const reason = bi02.unavailableReason
    rows.push({
      section: 'ranking_bi02',
      metricKey: `bi02_ranking_${bi02.selectedMetric}`,
      label: BI02_RANKING_METRIC_LABELS[bi02.selectedMetric],
      dimensionKey: bi02Scope,
      source: report.source,
      temporalScope: bi02Scope,
      valueState: 'unavailable',
      valueKind: 'text',
      rawValue: null,
      formattedValue: 'Indisponível',
      coverageStatus: 'unavailable',
      reasonCode: reason,
      reasonLabel:
        reason && reason in BI04_SOURCE_UNAVAILABLE_LABELS
          ? BI04_SOURCE_UNAVAILABLE_LABELS[reason as Bi04SourceUnavailableReason]
          : reason && reason in BI02_UNAVAILABLE_REASON_LABELS
            ? BI02_UNAVAILABLE_REASON_LABELS[reason as Bi02UnavailableReason]
            : null,
      sampleEligible: null,
      sampleExcluded: null,
      rank: null,
      isTied: null,
      originRef: `bi02:${bi02.groupBy}`,
    })
  }

  // 4. Rankings BI-03 (definitivos de lotes encerrados + exclusões preservadas)
  const bi03 = report.rankings.bi03
  const bi03Scope = bi03.businessDate ?? positionScope
  if (bi03.ranking) {
    const valueKind: Bi04ExportRow['valueKind'] =
      bi03.selectedMetric === 'realizedProfit'
        ? 'money_cents'
        : bi03.selectedMetric === 'knownRoi'
          ? 'percent'
          : 'days'
    for (const entry of bi03.ranking.ranked) {
      const lotTitle = bi03.lotTitlesById[entry.acquisitionId] ?? entry.acquisitionId
      const rawValue = typeof entry.value === 'bigint' ? entry.value.toString() : String(entry.value)
      const formatted =
        typeof entry.value === 'bigint'
          ? formatBrlCents(entry.value)
          : valueKind === 'percent'
            ? formatPercentPtBr(entry.value)
            : formatDaysPtBr(entry.value)
      rows.push({
        section: 'ranking_bi03',
        metricKey: `bi03_ranking_${bi03.selectedMetric}`,
        label: lotTitle,
        dimensionKey: entry.acquisitionId,
        source: report.source,
        temporalScope: bi03Scope,
        valueState: bi03.isComparable ? 'available' : 'partial',
        valueKind,
        rawValue,
        formattedValue: formatted,
        coverageStatus: bi03.datasetCompleteness ?? 'not_provided',
        reasonCode: null,
        reasonLabel: null,
        sampleEligible: null,
        sampleExcluded: null,
        rank: entry.rank,
        isTied: entry.isTied,
        originRef: `bi03:${entry.detailRef}`,
      })
    }
    for (const excluded of bi03.ranking.excluded) {
      const lotTitle = bi03.lotTitlesById[excluded.acquisitionId] ?? excluded.acquisitionId
      rows.push({
        section: 'ranking_bi03',
        metricKey: `bi03_ranking_${bi03.selectedMetric}`,
        label: lotTitle,
        dimensionKey: excluded.acquisitionId,
        source: report.source,
        temporalScope: bi03Scope,
        valueState: 'unranked',
        valueKind,
        rawValue: null,
        formattedValue: 'Fora do ranking definitivo',
        coverageStatus: bi03.datasetCompleteness ?? 'not_provided',
        reasonCode: excluded.reason,
        reasonLabel: BI03_EXCLUSION_REASON_LABELS[excluded.reason],
        sampleEligible: null,
        sampleExcluded: null,
        rank: null,
        isTied: null,
        originRef: `bi03:${excluded.acquisitionId}`,
      })
    }
  } else if (report.source === 'operational') {
    const reason = bi03.unavailableReason
    rows.push({
      section: 'ranking_bi03',
      metricKey: `bi03_ranking_${bi03.selectedMetric}`,
      label: 'Desempenho das aquisições (BI-03)',
      dimensionKey: bi03Scope,
      source: report.source,
      temporalScope: bi03Scope,
      valueState: 'unavailable',
      valueKind: 'text',
      rawValue: null,
      formattedValue: 'Indisponível',
      coverageStatus: 'unavailable',
      reasonCode: reason,
      reasonLabel:
        reason && reason in BI04_SOURCE_UNAVAILABLE_LABELS
          ? BI04_SOURCE_UNAVAILABLE_LABELS[reason as Bi04SourceUnavailableReason]
          : reason && reason in BI03_GAP_REASON_LABELS
            ? BI03_GAP_REASON_LABELS[reason as Bi03GapReason]
            : null,
      sampleEligible: null,
      sampleExcluded: null,
      rank: null,
      isTied: null,
      originRef: `bi03:${bi03Scope}`,
    })
  }

  // 5. Estoque e alertas (EST-02 / ALT-01) — custo, anunciado e liquidação estritamente separados
  const stockFallback = report.stockAndAlerts.unavailableReason ?? 'source_unavailable'
  rows.push({
    section: 'stock_and_alerts',
    metricKey: 'stock_cost_capital',
    label: 'Capital em estoque (custo)',
    dimensionKey: report.stockAndAlerts.positionDate,
    source: report.source,
    temporalScope: report.stockAndAlerts.positionDate,
    valueKind: 'money_cents',
    ...monetaryAggregateToExportFields(report.stockAndAlerts.costCapital, stockFallback),
    sampleEligible: report.stockAndAlerts.costCapital?.knownItemCount ?? null,
    sampleExcluded: report.stockAndAlerts.costCapital?.unknownItemCount ?? null,
    rank: null,
    isTied: null,
    originRef: `alt01:cost:${report.stockAndAlerts.positionDate}`,
  })
  rows.push({
    section: 'stock_and_alerts',
    metricKey: 'stock_listed_sale_value',
    label: 'Valor anunciado em estoque (separado do custo)',
    dimensionKey: report.stockAndAlerts.positionDate,
    source: report.source,
    temporalScope: report.stockAndAlerts.positionDate,
    valueKind: 'money_cents',
    ...monetaryAggregateToExportFields(report.stockAndAlerts.listedSaleValue, stockFallback),
    sampleEligible: report.stockAndAlerts.listedSaleValue?.knownItemCount ?? null,
    sampleExcluded: report.stockAndAlerts.listedSaleValue?.unknownItemCount ?? null,
    rank: null,
    isTied: null,
    originRef: `alt01:listed:${report.stockAndAlerts.positionDate}`,
  })
  rows.push({
    section: 'stock_and_alerts',
    metricKey: 'stock_confirmed_liquidation_estimate',
    label: 'Estimativa confirmada de liquidação',
    dimensionKey: report.stockAndAlerts.positionDate,
    source: report.source,
    temporalScope: report.stockAndAlerts.positionDate,
    valueKind: 'money_cents',
    ...positionMetricToExportFields(report.stockAndAlerts.confirmedLiquidationEstimate),
    sampleEligible: null,
    sampleExcluded: null,
    rank: null,
    isTied: null,
    originRef: `est02:liquidation:${report.stockAndAlerts.positionDate}`,
  })

  // 6. Posição empresarial (D-23, base única de estoque, bens pessoais excluídos)
  rows.push({
    section: 'business_position',
    metricKey: 'business_position_net',
    label: 'Posição empresarial líquida (base custo, sem bens pessoais · D-23)',
    dimensionKey: report.businessPosition.positionDate,
    source: report.source,
    temporalScope: report.businessPosition.positionDate,
    valueKind: 'money_cents',
    ...positionMetricToExportFields(report.businessPosition.netBusinessPosition),
    sampleEligible: null,
    sampleExcluded: report.businessPosition.excludedPersonalItemsCount,
    rank: null,
    isTied: null,
    originRef: `bi04:business_position:${report.businessPosition.positionDate}`,
  })

  // 7. Estado do consolidado na fonte conciliada.
  if (report.source === 'reconciled') {
    if (report.reconciled.periodTotals) {
      rows.push({
        section: 'reconciled_status',
        metricKey: 'reconciled_period_realized_profit',
        label: 'Lucro consolidado do período (interseção comprovada)',
        dimensionKey: competenceScope,
        source: 'reconciled',
        temporalScope: competenceScope,
        valueKind: 'money_cents',
        ...metricValueToExportFields(
          report.reconciled.periodTotals.realizedProfit,
          report.reconciled.intersectionStatus,
          false,
        ),
        sampleEligible: report.reconciled.calculableMonthCount,
        sampleExcluded: report.reconciled.excludedMonthCount,
        rank: null,
        isTied: null,
        originRef: `mig03:reconciled:${competenceScope}`,
      })
    }
    for (const month of report.reconciled.months) {
      rows.push({
        section: 'reconciled_status',
        metricKey: 'reconciled_month_realized_profit',
        label: month.isStraddlingCompetence
          ? `Competência atravessada pelo corte (${month.competenceKey})`
          : `Consolidado por competência (${month.competenceKey})`,
        dimensionKey: month.competenceKey,
        source: 'reconciled',
        temporalScope: month.competenceKey,
        valueKind: 'money_cents',
        ...metricValueToExportFields(month.realizedProfit, month.status, false),
        sampleEligible: month.includedInTotals ? month.legacyVerifiedNoCandidateCount + month.distinctLegacyCount : null,
        sampleExcluded:
          month.excludedUnreconciledCount +
          month.excludedPendingValueCount +
          month.excludedNotReviewedCount +
          month.excludedAfterCutoffLegacyCount,
        rank: null,
        isTied: null,
        originRef: `mig03:reconciled:${month.competenceKey}`,
      })
    }
  }

  // 8. Demais valores apresentados no Painel, lidos do mesmo relatório.
  rows.push(...buildBi04PanelValueRows(report))

  const countsByValueState: Record<Bi04ExportValueState, number> = {
    available: 0,
    confirmed_zero: 0,
    partial: 0,
    unavailable: 0,
    below_minimum_sample: 0,
    unranked: 0,
  }
  for (const row of rows) {
    countsByValueState[row.valueState] += 1
  }

  return {
    metadata: {
      schemaVersion: BI04_EXPORT_SCHEMA_VERSION,
      contractVersion: BI04_CONTRACT_VERSION,
      exportedAt: options.exportedAt ?? `${report.temporalAxes.positionDate}T00:00:00.000Z`,
      companyId: report.companyId,
      companyName: options.companyName ?? null,
      source: report.source,
      sourceLabel: ANALYTICS_DATA_SOURCE_LABELS[report.source],
      currencyCode: report.currencyCode,
      temporalAxes: report.temporalAxes,
      filters: report.filters,
      rowCount: rows.length,
      countsByValueState,
    },
    rows,
  }
}

// -----------------------------------------------------------------------------
// Demais valores apresentados no Painel (CA-42)
// -----------------------------------------------------------------------------
// Cada linha copia um valor que já está no relatório exibido, com o eixo temporal e o estado dele.
// Nada é consultado, somado ou recalculado; o que o Painel não apresenta não entra.

type Bi04ExportFields = Pick<
  Bi04ExportRow,
  'valueState' | 'rawValue' | 'formattedValue' | 'coverageStatus' | 'reasonCode' | 'reasonLabel'
>

interface Bi04PanelRowInput {
  readonly section: Bi04ExportRow['section']
  readonly metricKey: string
  readonly label: string
  readonly dimensionKey: string
  readonly temporalScope: string
  readonly valueKind: Bi04ExportRow['valueKind']
  readonly fields: Bi04ExportFields
  readonly originRef: string
  readonly source?: AnalyticsDataSource
  readonly sampleEligible?: number | null
  readonly sampleExcluded?: number | null
  readonly rank?: number
  readonly isTied?: boolean
}

type AddBi04Row = (input: Bi04PanelRowInput) => void

const BI04_EXPORT_INTERSECTION_LABELS: Record<Bi04ReconciledSection['intersectionStatus'], string> = {
  proven_complete: 'Interseção comprovada em todo o período',
  proven_partial: 'Interseção comprovada em parte do período',
  post_cutoff_operational_only: 'Só há meses operacionais depois do corte',
  blocked: 'Consolidado bloqueado: faltam provas',
}

function exportReasonLabel(code: string | null): string | null {
  if (!code) return null
  if (code === 'legacy_history_does_not_create_cash_entries') return 'Histórico legado não gera movimentações de caixa'
  const labels: Readonly<Record<string, string>> = {
    ...RESULT_AFTER_GENERAL_EXPENSES_UNAVAILABLE_REASON_LABELS,
    ...BI03_GAP_REASON_LABELS,
    ...BI02_UNAVAILABLE_REASON_LABELS,
    ...METRIC_UNAVAILABLE_REASON_LABELS,
    ...BI04_SOURCE_UNAVAILABLE_LABELS,
    ...BI04_POSITION_UNAVAILABLE_LABELS,
  }
  return labels[code] ?? null
}

function knownExportFields(raw: string, formatted: string, confirmedZero: boolean, coverageStatus = 'complete'): Bi04ExportFields {
  return {
    valueState: confirmedZero ? 'confirmed_zero' : 'available',
    rawValue: raw,
    formattedValue: confirmedZero ? `${formatted} (zero confirmado)` : formatted,
    coverageStatus,
    reasonCode: null,
    reasonLabel: null,
  }
}

function partialExportFields(raw: string, formatted: string, reason: string, coverageStatus = 'partial'): Bi04ExportFields {
  return {
    valueState: 'partial',
    rawValue: raw,
    formattedValue: `Parcial: ${formatted}`,
    coverageStatus,
    reasonCode: reason,
    reasonLabel: exportReasonLabel(reason),
  }
}

function unavailableExportFields(reason: string | null, coverageStatus = 'unavailable'): Bi04ExportFields {
  return {
    valueState: 'unavailable',
    rawValue: null,
    formattedValue: 'Indisponível',
    coverageStatus,
    reasonCode: reason,
    reasonLabel: exportReasonLabel(reason),
  }
}

/** Contagem de uma fonte que respondeu; `null` é fonte sem resposta, nunca zero. */
function countExportFields(count: number | null, reason: string | null): Bi04ExportFields {
  return count === null
    ? unavailableExportFields(reason ?? 'source_unavailable')
    : knownExportFields(String(count), String(count), count === 0)
}

function centsExportFields(cents: AggregateMoneyCents | null, reason: string | null, confirmedZero = false): Bi04ExportFields {
  return cents === null
    ? unavailableExportFields(reason ?? 'source_unavailable')
    : knownExportFields(cents.toString(), formatBrlCents(cents), confirmedZero && cents === 0n)
}

function textExportFields(code: string, label: string, coverageStatus = 'complete'): Bi04ExportFields {
  return { valueState: 'available', rawValue: code, formattedValue: label, coverageStatus, reasonCode: null, reasonLabel: null }
}

function positionUnavailableReason(metric: Bi04PositionMetric<AggregateMoneyCents>): string | null {
  return metric.status === 'unavailable' ? metric.reason : null
}

/** Unidades vendidas seguem a cobertura do período: sem registro não é zero. */
function soldUnitsExportFields(count: number, coverages: readonly Bi04CompetenceMonthView['coverageStatus'][]): Bi04ExportFields {
  if (coverages.every((coverage) => coverage === 'no_data')) return unavailableExportFields('no_data', 'no_data')
  const gap = coverages.find(
    (coverage) => coverage !== 'complete' && coverage !== 'partial_cost' && coverage !== 'zero_activity_confirmed',
  )
  if (!gap) return knownExportFields(String(count), String(count), count === 0)
  const reason = gap === 'unverified_coverage' ? 'missing_period_coverage_evidence' : 'partial_period_coverage'
  return partialExportFields(String(count), String(count), reason, gap)
}

/** Métrica de lote: com o conjunto de dados não comprovado, o que é conhecido sai como parcial. */
function lotExportFields(
  metric: Bi03Metric<AggregateMoneyCents> | Bi03Metric<number>,
  section: Bi04Bi03PanelSection,
): Bi04ExportFields {
  const coverage = section.datasetCompleteness ?? 'not_provided'
  if (metric.status === 'unavailable') return unavailableExportFields(metric.reason, coverage)
  const value = metric.status === 'available' ? metric.value : metric.knownValue
  const raw = typeof value === 'bigint' ? value.toString() : value.toFixed(2)
  const formatted = typeof value === 'bigint' ? formatBrlCents(value) : formatPercentPtBr(value)
  if (metric.status === 'partial') return partialExportFields(raw, formatted, metric.reason, coverage)
  if (!section.isComparable) return partialExportFields(raw, formatted, 'dataset_completeness_unproven', coverage)
  return knownExportFields(raw, formatted, false, coverage)
}

function buildBi04PanelValueRows(report: Bi04DashboardReport): readonly Bi04ExportRow[] {
  const rows: Bi04ExportRow[] = []
  const add: AddBi04Row = (input) => {
    rows.push({
      section: input.section,
      metricKey: input.metricKey,
      label: input.label,
      dimensionKey: input.dimensionKey,
      source: input.source ?? report.source,
      temporalScope: input.temporalScope,
      valueKind: input.valueKind,
      ...input.fields,
      sampleEligible: input.sampleEligible ?? null,
      sampleExcluded: input.sampleExcluded ?? null,
      rank: input.rank ?? null,
      isTied: input.isTied ?? null,
      originRef: input.originRef,
    })
  }
  addResultRows(report, add)
  addCashAndCommitmentRows(report, add)
  addStockRows(report, add)
  addRankingRows(report, add)
  addBusinessPositionRows(report, add)
  addReconciledRows(report, add)
  return rows
}

/** Competência: receita, custo, margem, ROI, unidades e fechamento de cada mês, período e recorde. */
function addResultRows(report: Bi04DashboardReport, add: AddBi04Row): void {
  const { startMonth, endMonth } = report.temporalAxes.competencePeriod
  const period = `${startMonth}..${endMonth}`
  const { periodSummary, recordSummary, series } = report.result

  if (periodSummary) {
    const coverages = series.map((point) => point.coverageStatus)
    const summary = (metricKey: string, label: string, valueKind: Bi04ExportRow['valueKind'], fields: Bi04ExportFields) =>
      add({
        section: 'summary',
        metricKey,
        label,
        dimensionKey: period,
        temporalScope: period,
        valueKind,
        fields,
        originRef: `bi01:${report.source}:${period}`,
      })
    const cost = periodSummary.recognizedCost
    summary(
      'period_recognized_cost',
      'Custo reconhecido do período',
      'money_cents',
      metricValueToExportFields(
        cost,
        cost.status === 'available' ? 'complete' : cost.status === 'partial' ? 'partial' : 'no_data',
        coverages.every((coverage) => coverage === 'zero_activity_confirmed'),
      ),
    )
    summary('period_sold_units', 'Unidades vendidas no período', 'count', soldUnitsExportFields(periodSummary.soldUnitCount, coverages))
    summary('period_complete_months', 'Meses completos no período', 'count', countExportFields(periodSummary.closedCompleteMonthCount, null))
    summary('period_partial_months', 'Meses parciais ou não verificados', 'count', countExportFields(periodSummary.partialOrUnverifiedMonthCount, null))
    summary('period_no_data_months', 'Meses sem registro', 'count', countExportFields(periodSummary.noDataMonthCount, null))

    if (recordSummary && recordSummary.status !== 'unavailable' && recordSummary.recordProfitCents !== null) {
      for (const winner of recordSummary.tiedMonths) {
        add({
          section: 'summary',
          metricKey: 'period_record_profit',
          label: `Melhor mês fechado (${winner.competenceKey})`,
          dimensionKey: winner.competenceKey,
          temporalScope: winner.competenceKey,
          valueKind: 'money_cents',
          fields: centsExportFields(recordSummary.recordProfitCents, null),
          originRef: `bi01:${report.source}:record:${winner.competenceKey}`,
          rank: 1,
          isTied: recordSummary.isTie,
        })
      }
    } else {
      add({
        section: 'summary',
        metricKey: 'period_record_profit',
        label: 'Melhor mês fechado',
        dimensionKey: period,
        temporalScope: period,
        valueKind: 'money_cents',
        fields: unavailableExportFields(recordSummary?.unavailableReason ?? 'no_comparable_closed_months'),
        originRef: `bi01:${report.source}:record:${period}`,
      })
    }
  }

  for (const point of series) {
    const key = point.competenceKey
    const zero = point.coverageStatus === 'zero_activity_confirmed'
    const month = (metricKey: string, label: string, valueKind: Bi04ExportRow['valueKind'], fields: Bi04ExportFields) =>
      add({
        section: 'competence_series',
        metricKey,
        label: `${label} (${key})`,
        dimensionKey: key,
        temporalScope: key,
        valueKind,
        fields,
        source: point.source,
        originRef: `bi01:${point.source}:${key}`,
      })
    month('month_net_revenue', 'Receita líquida', 'money_cents', metricValueToExportFields(point.netRevenue, point.coverageStatus, zero))
    month('month_recognized_cost', 'Custo reconhecido', 'money_cents', metricValueToExportFields(point.recognizedCost, point.coverageStatus, zero))
    month('month_margin_percent', 'Margem', 'percent', percentMetricToExportFields(point.marginPercent, point.coverageStatus))
    month('month_roi_percent', 'ROI sobre o custo', 'percent', percentMetricToExportFields(point.roiPercent, point.coverageStatus))
    month('month_sold_units', 'Unidades vendidas', 'count', soldUnitsExportFields(point.soldUnitCount, [point.coverageStatus]))
    const after = point.resultAfterGeneralExpenses
    month(
      'month_deducted_general_expenses',
      'Despesas gerais deduzidas',
      'money_cents',
      after.status === 'available'
        ? centsExportFields(after.deductedGeneralExpensesCents, null, after.deductedObligationCount === 0)
        : unavailableExportFields(after.reason),
    )
    month(
      'month_closing_status',
      'Situação do fechamento',
      'text',
      textExportFields(point.closingStatus, PERIOD_CLOSING_STATUS_LABELS[point.closingStatus], point.coverageStatus),
    )
  }
}

/** Caixa na janela efetiva; encargos, contas e reservas na data de posição. */
function addCashAndCommitmentRows(report: Bi04DashboardReport, add: AddBi04Row): void {
  const { cashWindowFlow: flow, commitments } = report.finance
  const window = `${flow.window.startDate}..${flow.window.endDate}`
  const position = commitments.positionDate
  const emptyWindow = flow.entryCount === 0

  const cash = (metricKey: string, label: string, valueKind: Bi04ExportRow['valueKind'], fields: Bi04ExportFields) =>
    add({
      section: 'cash_series',
      metricKey,
      label,
      dimensionKey: window,
      temporalScope: window,
      valueKind,
      fields,
      originRef: `fin01:cash:${window}`,
    })
  cash('cash_window_inflows', 'Entradas de caixa na janela', 'money_cents', centsExportFields(flow.inflowsCents, flow.reason, emptyWindow))
  cash('cash_window_outflows', 'Saídas de caixa na janela', 'money_cents', centsExportFields(flow.outflowsCents, flow.reason, emptyWindow))
  cash('cash_window_entry_count', 'Lançamentos de caixa na janela', 'count', countExportFields(flow.entryCount, flow.reason))

  const commitment = (
    metricKey: string,
    label: string,
    valueKind: Bi04ExportRow['valueKind'],
    fields: Bi04ExportFields,
    origin: string,
  ) =>
    add({
      section: 'finance_commitments',
      metricKey,
      label,
      dimensionKey: position,
      temporalScope: position,
      valueKind,
      fields,
      originRef: `${origin}:${position}`,
    })

  const payables = positionUnavailableReason(commitments.payablesRemaining)
  commitment('payables_open_count', 'Contas a pagar em aberto (quantidade)', 'count', countExportFields(commitments.payablesOpenCount, payables), 'fin01:payables')
  commitment('payables_overdue', 'Contas a pagar vencidas', 'money_cents', centsExportFields(commitments.payablesOverdueCents, payables, commitments.payablesOverdueCount === 0), 'fin01:payables')
  commitment('payables_overdue_count', 'Contas a pagar vencidas (quantidade)', 'count', countExportFields(commitments.payablesOverdueCount, payables), 'fin01:payables')

  const receivables = positionUnavailableReason(commitments.receivablesRemaining)
  commitment('receivables_open_count', 'Recebíveis em aberto (quantidade)', 'count', countExportFields(commitments.receivablesOpenCount, receivables), 'neg02:receivables')
  commitment('receivables_overdue_count', 'Recebíveis vencidos (quantidade)', 'count', countExportFields(commitments.receivablesOverdueCount, receivables), 'neg02:receivables')

  const charges = positionUnavailableReason(commitments.saleChargesOpen)
  commitment('sale_charges_open', 'Encargos de venda em aberto', 'money_cents', positionMetricToExportFields(commitments.saleChargesOpen), 'neg02:charges')
  commitment('sale_charges_pending_count', 'Vendas com encargo em aberto (quantidade)', 'count', countExportFields(commitments.saleChargesPendingCount, charges), 'neg02:charges')

  const reservations = positionUnavailableReason(commitments.refundableReservationDeposits)
  commitment('open_reservation_count', 'Reservas abertas (quantidade)', 'count', countExportFields(commitments.openReservationCount, reservations), 'neg01:reservations')
  commitment('expired_pending_reservation_count', 'Reservas vencidas aguardando decisão (quantidade)', 'count', countExportFields(commitments.expiredPendingReservationCount, reservations), 'neg01:reservations')
  commitment('reservation_agreed_remaining_forecast', 'Saldo a receber em reservas (previsão; não é recebível nem caixa)', 'money_cents', centsExportFields(commitments.reservationAgreedRemainingForecastCents, reservations, commitments.openReservationCount === 0), 'neg01:reservations')
}

/** Contagens, faixas de capital parado e fila de alertas, na data de posição. */
function addStockRows(report: Bi04DashboardReport, add: AddBi04Row): void {
  const stock = report.stockAndAlerts
  const position = stock.positionDate
  const reason = stock.unavailableReason ?? 'source_unavailable'
  const row = (
    metricKey: string,
    label: string,
    fields: Bi04ExportFields,
    options: {
      readonly dimension?: string
      readonly valueKind?: Bi04ExportRow['valueKind']
      readonly eligible?: number
      readonly excluded?: number
    } = {},
  ) =>
    add({
      section: 'stock_and_alerts',
      metricKey,
      label,
      dimensionKey: options.dimension ?? position,
      temporalScope: position,
      valueKind: options.valueKind ?? 'count',
      fields,
      sampleEligible: options.eligible,
      sampleExcluded: options.excluded,
      originRef: `alt01:${metricKey}:${options.dimension ?? position}`,
    })

  row('stock_physical_units', 'Peças físicas em estoque', countExportFields(stock.physicalUnitCount, reason))
  row('stock_available_units', 'Peças disponíveis', countExportFields(stock.availableUnitCount, reason))
  row('stock_cost_missing_units', 'Peças sem custo apurado', countExportFields(stock.costMissingCount, reason))
  row('stock_price_missing_units', 'Peças sem preço anunciado', countExportFields(stock.priceMissingCount, reason))
  row('stock_age_unavailable_units', 'Peças sem idade apurada', countExportFields(stock.ageUnavailableCount, reason))

  const buckets = [
    ['attention_or_older', 'Atenção ou mais', stock.stalledCapital?.attentionOrOlder],
    ['stalled_or_critical', 'Parado ou crítico', stock.stalledCapital?.stalledOrCritical],
    ['critical_only', 'Só crítico', stock.stalledCapital?.criticalOnly],
    ['suspended', 'Suspensos (reserva ou manutenção)', stock.stalledCapital?.suspendedByStatus],
  ] as const
  for (const [dimension, label, bucket] of buckets) {
    row('stock_bucket_units', `Capital parado, ${label}: peças`, countExportFields(bucket?.itemCount ?? null, reason), { dimension })
    row('stock_bucket_cost_capital', `Capital parado, ${label}: custo`, monetaryAggregateToExportFields(bucket?.costCapital ?? null, reason), {
      dimension,
      valueKind: 'money_cents',
      eligible: bucket?.costCapital.knownItemCount,
      excluded: bucket?.costCapital.unknownItemCount,
    })
  }

  const alerts = stock.alerts
  row('alerts_actionable', 'Alertas na fila', countExportFields(alerts?.actionableCount ?? null, reason))
  row('alerts_actionable_critical', 'Alertas críticos na fila', countExportFields(alerts?.actionableByBand.critical ?? null, reason))
  row('alerts_suspended', 'Alertas suspensos', countExportFields(alerts?.suspendedCount ?? null, reason))
  row('alerts_snoozed', 'Alertas adiados', countExportFields(alerts?.snoozedCount ?? null, reason))
}

/**
 * Destaque de giro (BI-02) e, na BI-03, contagens e lotes em andamento com as duas bases da D-22.
 * Ficam no resumo: as seções `ranking_*` continuam reservadas a posições de ranking.
 */
function addRankingRows(report: Bi04DashboardReport, add: AddBi04Row): void {
  const { bi02, bi03 } = report.rankings

  const turnover = bi02.turnoverHighlight
  if (bi02.ranking && turnover && turnover.groupKey !== null && turnover.groupLabel !== null) {
    const median = turnover.medianDays
    let fields: Bi04ExportFields
    if (median.status === 'unavailable') {
      fields = unavailableExportFields(median.reason)
    } else if (median.status === 'below_minimum_sample') {
      fields = { ...unavailableExportFields(median.reason), valueState: 'below_minimum_sample' }
    } else {
      const value = median.status === 'available' ? median.value : median.knownValue
      const raw = String(value)
      const formatted = formatDaysPtBr(value)
      if (median.status === 'partial') fields = partialExportFields(raw, formatted, median.reason)
      else if (bi02.isComparable) fields = knownExportFields(raw, formatted, false)
      else fields = partialExportFields(raw, formatted, bi02.coverage?.reason ?? 'missing_period_coverage_evidence')
    }
    add({
      section: 'summary',
      metricKey: 'bi02_turnover_highlight_median_days',
      label: `Giro (mediana da entrada à venda): ${turnover.groupLabel}`,
      dimensionKey: turnover.groupKey,
      temporalScope: bi02.window ? `${bi02.window.startDate}..${bi02.window.endDate}` : report.temporalAxes.positionDate,
      valueKind: 'days',
      fields,
      sampleEligible: median.sample.eligible,
      sampleExcluded: median.sample.excluded,
      originRef: `bi02:${bi02.groupBy}:${turnover.groupKey}`,
    })
  }

  const scope = bi03.businessDate ?? report.temporalAxes.positionDate
  const counted = (value: number): Bi04ExportFields => {
    if (bi03.status === 'unavailable') return unavailableExportFields(bi03.unavailableReason)
    if (bi03.isComparable) return countExportFields(value, null)
    return partialExportFields(String(value), String(value), 'dataset_completeness_unproven', bi03.datasetCompleteness ?? 'not_provided')
  }
  const counts = [
    ['bi03_closed_lots', 'Lotes encerrados', bi03.closedCount],
    ['bi03_in_progress_lots', 'Lotes em andamento', bi03.inProgressCount],
  ] as const
  for (const [metricKey, label, value] of counts) {
    add({
      section: 'summary',
      metricKey,
      label,
      dimensionKey: scope,
      temporalScope: scope,
      valueKind: 'count',
      fields: counted(value),
      originRef: `bi03:${scope}`,
    })
  }

  for (const lot of bi03.inProgressHighlights) {
    const highlight = (metricKey: string, label: string, valueKind: Bi04ExportRow['valueKind'], fields: Bi04ExportFields) =>
      add({
        section: 'summary',
        metricKey,
        label: `${lot.title}: ${label}`,
        dimensionKey: lot.acquisitionId,
        temporalScope: scope,
        valueKind,
        fields,
        originRef: `bi03:${lot.acquisitionId}`,
      })
    highlight('bi03_lot_principal_paid', 'principal pago', 'money_cents', lotExportFields({ status: 'available', value: lot.principalPaidCents }, bi03))
    highlight('bi03_lot_recovery_over_paid_percent', 'recuperação do principal pago', 'percent', lotExportFields(lot.recoveryOverPrincipalPaidPercent, bi03))
    // O Painel só mostra o contratado quando ele está completo; um subtotal não entra.
    const contracted = lot.contractedComparableCents
    highlight(
      'bi03_lot_contracted_amount',
      'valor contratado comparável',
      'money_cents',
      contracted.status === 'partial'
        ? unavailableExportFields(contracted.reason, bi03.datasetCompleteness ?? 'not_provided')
        : lotExportFields(contracted, bi03),
    )
    highlight('bi03_lot_progress_over_contracted_percent', 'cobertura do contratado', 'percent', lotExportFields(lot.progressOverContractedPercent, bi03))
  }
}

/** Componentes da posição (proposta D-23), saldos de abertura e fotografias, sem bens pessoais. */
function addBusinessPositionRows(report: Bi04DashboardReport, add: AddBi04Row): void {
  const position = report.businessPosition
  const date = position.positionDate
  const row = (metricKey: string, label: string, fields: Bi04ExportFields, temporalScope = date, dimensionKey = date) =>
    add({
      section: 'business_position',
      metricKey,
      label,
      dimensionKey,
      temporalScope,
      valueKind: 'money_cents',
      fields,
      originRef: `bi04:${metricKey}:${dimensionKey}`,
    })

  const { cash, stockAtCost, operationalReceivables, operationalPayables, openSaleCharges, refundableReservationDeposits } =
    position.components
  const components = [
    ['position_cash', 'Caixa', cash],
    ['position_stock_at_cost', 'Estoque a custo', stockAtCost],
    ['position_operational_receivables', 'Recebíveis de vendas', operationalReceivables],
    ['position_operational_payables', 'Contas a pagar', operationalPayables],
    ['position_open_sale_charges', 'Encargos de venda em aberto', openSaleCharges],
    ['position_refundable_deposits', 'Sinais devolvíveis', refundableReservationDeposits],
  ] as const
  for (const [metricKey, label, metric] of components) {
    row(metricKey, `${label} (componente da posição, proposta D-23)`, positionMetricToExportFields(metric))
  }

  // Os subtotais só somam o que é conhecido: com componente incompleto, saem como parciais.
  const subtotal = (cents: AggregateMoneyCents | null, parts: readonly Bi04PositionMetric<AggregateMoneyCents>[]): Bi04ExportFields => {
    if (cents === null) return unavailableExportFields('incomplete_position_components')
    return parts.every((part) => part.status === 'available')
      ? knownExportFields(cents.toString(), formatBrlCents(cents), false)
      : partialExportFields(cents.toString(), formatBrlCents(cents), 'incomplete_position_components')
  }
  row('position_known_assets_subtotal', 'Ativos conhecidos (proposta D-23)', subtotal(position.knownGrossAssetsSubtotalCents, [cash, stockAtCost, operationalReceivables]))
  row('position_known_liabilities_subtotal', 'Obrigações conhecidas (proposta D-23)', subtotal(position.knownLiabilitiesSubtotalCents, [operationalPayables, openSaleCharges, refundableReservationDeposits]))

  const openings = [
    ['opening_receivable_snapshot', 'Saldo de abertura a receber (fora da soma)', position.separateOpeningSnapshots.receivables],
    ['opening_payable_snapshot', 'Saldo de abertura a pagar (fora da soma)', position.separateOpeningSnapshots.payables],
  ] as const
  for (const [metricKey, label, opening] of openings) {
    if (!opening) continue
    const fields = centsExportFields(opening.amountCents, null, opening.amountState === 'confirmed_zero')
    row(metricKey, label, fields, opening.referenceDate, opening.referenceDate)
  }

  const history = position.historicalSnapshots
  if (history.status === 'available') {
    for (const snapshot of history.snapshots) {
      row(
        'historical_snapshot_business_subtotal',
        `Fotografia patrimonial, ${snapshot.basis} (separada da posição atual)`,
        centsExportFields(snapshot.businessSubtotalCents, null),
        snapshot.snapshotDate,
        snapshot.snapshotId,
      )
    }
  } else if (history.status === 'unavailable') {
    row('historical_snapshot_business_subtotal', 'Fotografias patrimoniais históricas', unavailableExportFields(history.unavailableReason))
  }
}

/** O restante do consolidado, apenas quando ele é a fonte exibida. */
function addReconciledRows(report: Bi04DashboardReport, add: AddBi04Row): void {
  if (report.source !== 'reconciled') return
  const { startMonth, endMonth } = report.temporalAxes.competencePeriod
  const period = `${startMonth}..${endMonth}`
  const reconciled = report.reconciled
  const status = reconciled.intersectionStatus
  const row = (
    metricKey: string,
    label: string,
    valueKind: Bi04ExportRow['valueKind'],
    fields: Bi04ExportFields,
    dimensionKey = period,
  ) =>
    add({
      section: 'reconciled_status',
      metricKey,
      label,
      dimensionKey,
      temporalScope: period,
      valueKind,
      fields,
      source: 'reconciled',
      originRef: `mig03:reconciled:${dimensionKey}`,
    })

  const totals = reconciled.periodTotals
  if (totals) {
    row('reconciled_period_net_revenue', 'Receita conciliada do período', 'money_cents', metricValueToExportFields(totals.netRevenue, status, false))
    row('reconciled_period_recognized_cost', 'Custo conciliado do período', 'money_cents', metricValueToExportFields(totals.recognizedCost, status, false))
  } else {
    const unavailable = [
      ['reconciled_period_realized_profit', 'Lucro consolidado do período'],
      ['reconciled_period_net_revenue', 'Receita conciliada do período'],
      ['reconciled_period_recognized_cost', 'Custo conciliado do período'],
    ] as const
    for (const [metricKey, label] of unavailable) {
      row(metricKey, label, 'money_cents', unavailableExportFields('reconciled_pending_mig03', status))
    }
  }
  row('reconciled_calculable_months', 'Meses no total consolidado', 'count', countExportFields(reconciled.calculableMonthCount, null))
  row('reconciled_excluded_months', 'Meses fora do total consolidado', 'count', countExportFields(reconciled.excludedMonthCount, null))
  row('reconciled_intersection_status', 'Situação da interseção comprovada', 'text', textExportFields(status, BI04_EXPORT_INTERSECTION_LABELS[status], status))
  for (const gap of reconciled.blockingGaps) {
    row('reconciled_blocking_gap', 'Lacuna do consolidado', 'text', textExportFields(gap.code, gap.message, status), gap.code)
  }
  if (reconciled.monthlySalesValues) addMonthlySalesValuesRows(reconciled.monthlySalesValues, add)
}

/** Exporta a apuração tal como exibida, mantendo cada mês fora dos totais do período. */
function addMonthlySalesValuesRows(values: Bi04MonthlySalesValues, add: AddBi04Row): void {
  const period = `${values.fromMonth}..${values.toMonth}`
  const row = (
    metric: string,
    label: string,
    dimension: string,
    valueKind: Bi04ExportRow['valueKind'],
    fields: Bi04ExportFields,
  ) => add({
    section: 'reconciled_status',
    metricKey: `reconciled_monthly_sales_${metric}`,
    label,
    dimensionKey: dimension,
    temporalScope: dimension,
    valueKind,
    fields,
    source: 'reconciled',
    originRef: `mig03:monthly_sales_values:${dimension}`,
  })

  const windowLabels = {
    ready: values.months.length > 0 ? 'Apuração mensal consultada' : 'Nenhum mês inteiro anterior ao corte neste período',
    proof_unverified: 'A prova da base mensal não está verificada',
    read_unavailable: 'Não foi possível apurar as vendas mensais agora',
  }
  const windowLabel = windowLabels[values.status]
  const windowFields = values.status === 'ready'
    ? textExportFields(values.status, windowLabel, values.status)
    : {
        ...unavailableExportFields(values.unreadableReason ?? values.status, values.status),
        formattedValue: windowLabel,
        reasonLabel: values.unreadableReason === 'inconsistent_response'
          ? 'Resposta incoerente do servidor'
          : exportReasonLabel(values.unreadableReason) ?? windowLabel,
      }
  row('window_status', 'Apuração mensal de vendas antes do corte', period, 'text', windowFields)
  row('scope', 'Escopo da apuração mensal de vendas', period, 'text', textExportFields(values.scope, BI04_MONTHLY_SALES_SCOPE_NOTE))
  if (values.status !== 'ready') return

  for (const month of values.months) {
    const dimension = month.competenceKey
    if (month.status !== 'candidate') {
      const message = month.status === 'no_data' ? BI04_MONTHLY_SALES_NO_DATA_LABEL : BI04_MONTHLY_SALES_BLOCK_LABELS[month.reason]
      const reason = month.status === 'no_data' ? month.status : month.reason
      row('month_status', 'Situação da apuração do mês', dimension, 'text', {
        ...unavailableExportFields(reason, month.status),
        formattedValue: message,
        reasonLabel: message,
      })
      continue
    }

    row('month_status', 'Situação da apuração do mês', dimension, 'text', textExportFields('candidate', 'Mês apurado'))
    row('net_revenue', 'Receita líquida de vendas antes do corte', dimension, 'money_cents', centsExportFields(month.netRevenueCents, null))
    row('recognized_cost', 'Custo reconhecido de vendas antes do corte', dimension, 'money_cents', centsExportFields(month.recognizedCostCents, null))
    row('profit', 'Lucro de vendas antes do corte', dimension, 'money_cents', centsExportFields(month.salesProfitCents, null))
  }
}

// =============================================================================
// Segurança para texto livre em CSV (anti-formula injection + RFC 4180) e JSON
// =============================================================================

const FORMULA_TRIGGER_START = /^[=+\-@\t\r]/
const FORMULA_TRIGGER_AFTER_WHITESPACE = /^[\s\p{Cc}]+[=+\-@]/u
const PURE_SIGNED_NUMBER = /^-?\d+(?:\.\d+)?$/

/**
 * Neutraliza injeção de fórmulas em planilhas (CSV/Excel/Calc DDE e fórmulas iniciadas por
 * `=`, `+`, `-`, `@`, `\t`, `\r`, inclusive após espaços ou quebras de linha) e remove bytes NUL.
 *
 * Para `kind: 'numeric_or_code'`, números puros assinados (ex.: `"-40000"`) passam sem aspa
 * simples para preservar interoperabilidade exata em centavos.
 */
export function sanitizeCsvCell(
  raw: string,
  kind: 'free_text' | 'numeric_or_code' = 'free_text',
): { readonly value: string; readonly neutralized: boolean } {
  const withoutNulls = raw.replace(/\0/g, '')
  if (kind === 'numeric_or_code' && PURE_SIGNED_NUMBER.test(withoutNulls)) {
    return { value: withoutNulls, neutralized: false }
  }
  if (
    FORMULA_TRIGGER_START.test(withoutNulls) ||
    FORMULA_TRIGGER_AFTER_WHITESPACE.test(withoutNulls)
  ) {
    return { value: `'${withoutNulls}`, neutralized: true }
  }
  return { value: withoutNulls, neutralized: false }
}

function escapeCsvField(value: string, delimiter: ';' | ','): string {
  const needsQuotes =
    value.includes(delimiter) ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r') ||
    value.startsWith(' ') ||
    value.endsWith(' ')
  if (!needsQuotes) {
    return value
  }
  return `"${value.replace(/"/g, '""')}"`
}

const CSV_COLUMNS = [
  'section',
  'metric_key',
  'label',
  'dimension_key',
  'source',
  'temporal_scope',
  'value_state',
  'value_kind',
  'raw_value',
  'formatted_value',
  'coverage_status',
  'reason_code',
  'reason_label',
  'sample_eligible',
  'sample_excluded',
  'rank',
  'is_tied',
  'origin_ref',
] as const

export function serializeBi04ExportToCsv(
  doc: Bi04ExportDocument,
  options: Bi04CsvExportOptions = {},
): Bi04CsvExportResult {
  const delimiter: ';' | ',' = options.delimiter ?? ';'
  const includeBom = options.includeBom ?? false
  const includeMetadataHeader = options.includeMetadataHeader ?? true
  let sanitizedFormulaCellsCount = 0

  const encodeCell = (
    raw: string | number | boolean | null | undefined,
    kind: 'free_text' | 'numeric_or_code',
  ): string => {
    if (raw === null || raw === undefined) return ''
    const { value, neutralized } = sanitizeCsvCell(String(raw), kind)
    if (neutralized) sanitizedFormulaCellsCount += 1
    return escapeCsvField(value, delimiter)
  }

  const lines: string[] = []

  if (includeMetadataHeader) {
    const metaPairs: readonly (readonly [string, string])[] = [
      ['schema_version', doc.metadata.schemaVersion],
      ['contract_version', doc.metadata.contractVersion],
      ['exported_at', doc.metadata.exportedAt],
      ['company_id', doc.metadata.companyId],
      ['company_name', doc.metadata.companyName ?? ''],
      ['source', `${doc.metadata.source} (${doc.metadata.sourceLabel})`],
      ['position_date', `${doc.metadata.temporalAxes.positionDate} (${doc.metadata.temporalAxes.timezone})`],
      [
        'competence_period',
        `${doc.metadata.temporalAxes.competencePeriod.startMonth}..${doc.metadata.temporalAxes.competencePeriod.endMonth} (foco: ${doc.metadata.temporalAxes.competencePeriod.focusMonth})`,
      ],
      [
        'cash_window',
        `${doc.metadata.temporalAxes.cashWindow.startDate}..${doc.metadata.temporalAxes.cashWindow.endDate}`,
      ],
      [
        'filters',
        `category=${doc.metadata.filters.category ?? 'all'}|brand=${doc.metadata.filters.brand ?? 'all'}|condition=${doc.metadata.filters.condition}|salesChannel=${doc.metadata.filters.salesChannel}|acquisitionId=${doc.metadata.filters.acquisitionId ?? 'all'}|minSample=${doc.metadata.filters.minSample}`,
      ],
    ]
    for (const [key, val] of metaPairs) {
      lines.push(`${encodeCell(`meta:${key}`, 'numeric_or_code')}${delimiter}${encodeCell(val, 'free_text')}`)
    }
  }

  lines.push(CSV_COLUMNS.join(delimiter))

  for (const row of doc.rows) {
    lines.push(
      [
        encodeCell(row.section, 'numeric_or_code'),
        encodeCell(row.metricKey, 'numeric_or_code'),
        encodeCell(row.label, 'free_text'),
        encodeCell(row.dimensionKey, 'free_text'),
        encodeCell(row.source, 'numeric_or_code'),
        encodeCell(row.temporalScope, 'free_text'),
        encodeCell(row.valueState, 'numeric_or_code'),
        encodeCell(row.valueKind, 'numeric_or_code'),
        encodeCell(row.rawValue, 'numeric_or_code'),
        encodeCell(row.formattedValue, 'free_text'),
        encodeCell(row.coverageStatus, 'free_text'),
        encodeCell(row.reasonCode, 'numeric_or_code'),
        encodeCell(row.reasonLabel, 'free_text'),
        encodeCell(row.sampleEligible, 'numeric_or_code'),
        encodeCell(row.sampleExcluded, 'numeric_or_code'),
        encodeCell(row.rank, 'numeric_or_code'),
        encodeCell(row.isTied, 'numeric_or_code'),
        encodeCell(row.originRef, 'free_text'),
      ].join(delimiter),
    )
  }

  const body = lines.join('\r\n')
  return {
    mimeType: 'text/csv;charset=utf-8',
    delimiter,
    lineCount: lines.length,
    rowCount: doc.rows.length,
    sanitizedFormulaCellsCount,
    content: includeBom ? `\uFEFF${body}` : body,
  }
}

/** Serialização JSON segura com precisão exata (sem `bigint` cru e sem perda de centavos). */
export function serializeBi04ExportToJson(doc: Bi04ExportDocument): string {
  return JSON.stringify(doc, null, 2)
}
