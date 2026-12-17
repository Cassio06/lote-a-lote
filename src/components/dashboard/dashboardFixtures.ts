// Dados sintéticos do Painel (BI-04), usados somente em testes e no harness local. Nada aqui é dado
// real. O relatório sai do domínio puro (`buildBi04DashboardReport`) sobre as fixtures das BI-01/02/03,
// então cada estado da tela é um resultado contratual, não um objeto montado à mão.
import { evaluateStockAgingAlerts, type StockAgingAlertCandidate, type StockAlertListCounts } from '../../alerts'
import {
  buildBi02Rankings,
  buildBi04DashboardReport,
  buildMonthlyProfit,
  monthlyProfitMonths,
  buildLegacyMonthlyAnalytics,
  buildOperationalMonthlyAnalytics,
  buildReconciledAnalyticsUnavailable,
  parseOpeningMonthlyHistoryEvidence,
  parseOpeningMonthlySalesValues,
  type AnalyticsResult,
  type Bi04DashboardInputs,
  type Bi04DashboardQuery,
  type Bi04DashboardReport,
  type Bi04DashboardService,
  type Bi04MonthlyHistoryEvidenceRead,
  type Bi04MonthlyProfitRead,
  type Bi04MonthlySalesValuesInput,
  type Bi04MonthlySalesValuesRequest,
  type Bi04SourceInput,
  type MonthlyAnalyticsQuery,
  type MonthlyAnalyticsResponse,
} from '../../analytics'
import { parseMoneyCents, type MoneyCents } from '../../domain/contracts'
import type { FinancialOverview } from '../../finance/types'
import type { OpeningStateSnapshot, PersistedOpeningState } from '../../migration/openingTypes'
import type { ReservationTotalsSummary } from '../../reservations/types'
import type { SaleTotalsSummary } from '../../sales/types'
import type { RawEvidenceScope } from '../../analytics/bi04MonthlyHistoryTestFixtures'
import type { LiveMonth, LiveMonths, MonthPart } from '../../analytics/bi04ReconciledMonths'
import { createFixtureReport } from '../analytics/acquisition-performance/performanceFixtures'
import { LEGACY_DATASET, OPERATIONAL_DATASET } from '../analytics/analyticsFixtures'
import { LEGACY_BI02_DATASET, OPERATIONAL_BI02_DATASET } from '../analytics/rankings/rankingsFixtures'

export const FIXTURE_COMPANY_ID = '11111111-1111-4111-8111-111111111111'
export const FIXTURE_OTHER_COMPANY_ID = '22222222-2222-4222-8222-222222222222'
export const FIXTURE_USER_ID = '33333333-3333-4333-8333-333333333333'
export const FIXTURE_BUSINESS_DATE = '2026-07-12'
const TIMEZONE = 'America/Sao_Paulo'

const c = (value: number): MoneyCents => parseMoneyCents(value)
const loaded = <T>(data: T): Bi04SourceInput<T> => ({ status: 'loaded', data })
export const failedSource = <T>(): Bi04SourceInput<T> => ({ status: 'unavailable', reason: 'read_failed' })

export function financeOverview(over: Partial<FinancialOverview> = {}): FinancialOverview {
  return {
    companyId: FIXTURE_COMPANY_ID,
    businessDate: FIXTURE_BUSINESS_DATE,
    timezone: TIMEZONE,
    hasOpeningBalance: false,
    acquisitionCoverage: null,
    cashCompany: { entryCount: 9, totalInflowsCents: 1_270_000n, totalOutflowsCents: 700_000n, netRegisteredMovementsCents: 570_000n },
    cashFiltered: {
      entryCount: 3,
      totalInflowsCents: 320_000n,
      totalOutflowsCents: 110_000n,
      netRegisteredMovementsCents: 210_000n,
      byOrigin: { acquisition_supplier: 110_000n, acquisition_freight: 0n, direct_item_cost: 0n, general_expense: 0n, sale_receipt: 320_000n },
    },
    obligationsSummary: {
      totalCount: 4,
      openCount: 2,
      partiallyPaidCount: 1,
      paidCount: 1,
      totalExpectedRemainingCents: 135_000n,
      overdueCount: 1,
      overdueRemainingCents: 35_000n,
      noDueDateOpenCount: 0,
    },
    obligationsFilteredTotal: 4,
    obligations: [],
    cashEntries: [],
    unlinkedDirectCostsTotal: 0,
    unlinkedDirectCosts: [],
    ...over,
  }
}

export function salesTotals(over: Partial<SaleTotalsSummary> = {}): SaleTotalsSummary {
  return {
    totalCount: 8,
    directCount: 8,
    reservationConversionCount: 0,
    openReceivableCount: 2,
    partiallyReceivedCount: 0,
    receivedCount: 6,
    overdueReceivableCount: 1,
    pendingChargeCount: 1,
    completeCostSaleCount: 8,
    incompleteCostSaleCount: 0,
    grossTotalCents: 980_000n,
    discountTotalCents: 0n,
    chargedTotalCents: 980_000n,
    feeTotalCents: 10_000n,
    sellerFreightTotalCents: 0n,
    netRevenueTotalCents: 970_000n,
    knownProfitTotalCents: 320_000n,
    receivableRemainingTotalCents: 45_000n,
    chargeRemainingTotalCents: 5_000n,
    ...over,
  }
}

export function reservationTotals(over: Partial<ReservationTotalsSummary> = {}): ReservationTotalsSummary {
  return {
    totalCount: 2,
    openCount: 2,
    expiredPendingCount: 1,
    cancelledCount: 0,
    expiredCount: 0,
    openAgreedTotalCents: 90_000n,
    openNetReceivedTotalCents: 20_000n,
    openRemainingTotalCents: 70_000n,
    unlinkedLegacyReservedItemCount: 0,
    ...over,
  }
}

function alertsData() {
  const item = (
    id: string,
    title: string,
    category: string,
    entry: string,
    cost: number | null,
    price: number,
    status: 'available' | 'reserved' = 'available',
  ): StockAgingAlertCandidate => ({
    companyId: FIXTURE_COMPANY_ID,
    itemId: id,
    sku: id.toUpperCase(),
    title,
    category,
    condition: 'used',
    operationalStatus: status,
    cycleNumber: 1,
    cycleEntryDate: entry,
    currencyCode: 'BRL',
    costState: cost === null ? 'pending' : 'declared',
    totalCostCents: cost === null ? null : c(cost),
    listedPriceCents: c(price),
  })
  const { report } = evaluateStockAgingAlerts({
    companyId: FIXTURE_COMPANY_ID,
    timezone: TIMEZONE,
    now: new Date('2026-07-12T15:00:00Z'),
    businessDateOverride: FIXTURE_BUSINESS_DATE,
    candidates: [
      item('gpu-parada', 'RTX 3070', 'GPU', '2026-01-10', 120_000, 170_000),
      item('cpu-reservada', 'Ryzen 7 5700X', 'CPU', '2026-03-15', 80_000, 110_000, 'reserved'),
      item('ssd-novo', 'SSD 1TB', 'SSD', '2026-07-01', 20_000, 35_000),
    ],
    existingAlerts: [],
  })
  const counts: StockAlertListCounts = {
    actionableCount: 3,
    unreadCount: 2,
    snoozedCount: 0,
    suspendedCount: 1,
    resolvedCount: 0,
    totalCount: 4,
    actionableByBand: { attention: 1, stalled: 0, critical: 2 },
  }
  return { report, counts }
}

/** Abertura confirmada no meio de abril/2026: abril é a competência atravessada. */
export function openingState(): OpeningStateSnapshot {
  const reviewVersion = `${'a'.repeat(64)}.${'b'.repeat(64)}`
  const counters = {
    selectedUnits: 0,
    createdUnits: 0,
    linkedUnits: 0,
    keptInReviewUnits: 0,
    ignoredUnits: 0,
    reservedKeptOrIgnoredUnits: 0,
    balances: 2,
    balanceItems: 0,
    overlapDecisions: 0,
    overlapLinked: 0,
    overlapPendingValue: 0,
    overlapDistinct: 0,
    overlapUnreconciled: 0,
    straddlingMonths: 1,
    unselectedCandidateUnits: 0,
  }
  const nonEffects = {
    cashEntries: 0,
    financialObligations: 0,
    financialSettlements: 0,
    sales: 0,
    legacyRecords: 0,
    reservations: 0,
    deposits: 0,
    acquisitions: 0,
    existingItemsChanged: 0,
  } as const
  const totals = { count: 0, revenueKnownCount: 0, revenueAggregateCents: 0n, costKnownCount: 0, costAggregateCents: 0n }
  const balance = (nature: 'cash' | 'receivable', amount: number) => ({
    balanceId: `bal-${nature}`,
    nature,
    amountState: amount === 0 ? ('confirmed_zero' as const) : ('declared' as const),
    amountCents: c(amount),
    breakdownItemCount: 0,
    conferenceNote: null,
    breakdown: [],
  })
  const persisted: PersistedOpeningState = {
    openingId: 'abertura-1',
    executionId: 'execucao-1',
    defaultsVersion: 'mig-03-initial-defaults.v1',
    referenceDate: '2026-04-15',
    cutoffSemantics: 'end_of_day_inclusive',
    serverTimezone: TIMEZONE,
    serverBusinessDate: FIXTURE_BUSINESS_DATE,
    sourceKind: 'spreadsheet_conference',
    sourceDescription: 'Conferência sintética',
    confirmedBy: FIXTURE_USER_ID,
    confirmedAt: '2026-04-16T10:00:00Z',
    reviewVersion,
    unselectedCandidateUnitsCount: 0,
    counters,
    nonEffects,
    historyDigest: {
      operational: totals,
      operationalSalesWithAdjustmentsCount: 0,
      legacyVerifiedNoCandidate: totals,
      legacyNotReviewedCount: 0,
      straddling: { competenceYear: 2026, competenceMonth: 4, recordCount: 0, recordIds: [], recordIdsTruncated: false, salesWithoutCandidatesCount: 0 },
      afterCutoff: { recordCount: 0, recordIds: [], recordIdsTruncated: false, salesWithoutCandidatesCount: 0 },
    },
    lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
    balances: [balance('cash', 500_000), balance('receivable', 0)],
    overlapDecisions: [],
    straddlingMonths: [
      {
        monthId: 'atravessado-1',
        competenceYear: 2026,
        competenceMonth: 4,
        status: 'pending_reconciliation',
        userConfirmed: false,
        reconciliationNote: null,
        legacyRecordCount: 1,
      },
    ],
    receipt: {
      contractVersion: 'mig-03-contract.v3',
      defaultsVersion: 'mig-03-initial-defaults.v1',
      openingId: 'abertura-1',
      executionId: 'execucao-1',
      companyId: FIXTURE_COMPANY_ID,
      replayed: false,
      reviewVersion,
      referenceDate: '2026-04-15',
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone: TIMEZONE,
      serverBusinessDate: FIXTURE_BUSINESS_DATE,
      confirmedAt: '2026-04-16T10:00:00Z',
      counters,
      nonEffects,
      units: [],
      balances: [],
      overlapDecisions: [],
      straddlingMonths: [],
    },
  }
  return {
    contractVersion: 'mig-03-contract.v3',
    opening: {
      openingId: persisted.openingId,
      cutoff: {
        companyId: FIXTURE_COMPANY_ID,
        referenceDate: persisted.referenceDate,
        sourceKind: persisted.sourceKind,
        sourceDescription: persisted.sourceDescription,
        confirmedByUserId: persisted.confirmedBy,
        confirmedAt: persisted.confirmedAt,
        serverTimezone: TIMEZONE,
      },
    },
    effectSummary: null,
    pendingItems: [],
    consolidated: null,
    persisted,
  }
}

function monthlyQuery(query: Bi04DashboardQuery): MonthlyAnalyticsQuery {
  return {
    source: query.source,
    startMonth: query.startMonth,
    endMonth: query.endMonth,
    acquisitionId: query.filters?.acquisitionId ?? null,
    category: query.filters?.category ?? null,
    condition: query.filters?.condition ?? 'all',
    salesChannel: query.filters?.salesChannel ?? 'all',
    includeCashSeries: query.source === 'operational',
  }
}

function monthlySource(query: Bi04DashboardQuery): Bi04SourceInput<MonthlyAnalyticsResponse> {
  const monthly = monthlyQuery(query)
  try {
    if (query.source === 'operational') return loaded(buildOperationalMonthlyAnalytics(OPERATIONAL_DATASET, monthly))
    if (query.source === 'legacy') return loaded(buildLegacyMonthlyAnalytics(LEGACY_DATASET, monthly))
    return loaded(
      buildReconciledAnalyticsUnavailable({
        companyId: FIXTURE_COMPANY_ID,
        businessDate: FIXTURE_BUSINESS_DATE,
        timezone: TIMEZONE,
        query: monthly,
        operationalSaleUnits: OPERATIONAL_DATASET.saleUnits,
        legacySales: LEGACY_DATASET.sales,
      }),
    )
  } catch {
    return { status: 'unavailable', reason: 'unsupported_filter_for_source' }
  }
}

function rankingSource(query: Bi04DashboardQuery): Bi04DashboardInputs['bi02'] {
  const [endYear, endMonth] = query.endMonth.split('-').map(Number) as [number, number]
  try {
    return loaded(
      buildBi02Rankings({
        companyId: FIXTURE_COMPANY_ID,
        query: {
          source: query.source,
          startDate: `${query.startMonth}-01`,
          endDate: `${query.endMonth}-${String(new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate()).padStart(2, '0')}`,
          groupBy: query.rankingGroupBy ?? 'category',
          minSample: query.filters?.minSample,
          filters: {
            category: query.filters?.category ?? null,
            brand: query.filters?.brand ?? null,
            condition: query.filters?.condition ?? 'all',
            salesChannel: query.filters?.salesChannel ?? 'all',
          },
        },
        operational: { ...OPERATIONAL_BI02_DATASET, coverage: { declared: 'complete' } },
        legacy: { ...LEGACY_BI02_DATASET, coverage: { declared: 'complete' } },
      }),
    )
  } catch {
    return { status: 'unavailable', reason: 'unsupported_filter_for_source' }
  }
}

/** Entradas completas do Painel; `over` substitui fontes para simular falha, vazio ou zero. */
export function createFixtureInputs(query: Bi04DashboardQuery, over: Partial<Bi04DashboardInputs> = {}): Bi04DashboardInputs {
  const bi01 = monthlySource(query)
  const alerts = alertsData()
  return {
    companyId: FIXTURE_COMPANY_ID,
    timezone: TIMEZONE,
    businessDate: FIXTURE_BUSINESS_DATE,
    query,
    bi01,
    bi02: rankingSource(query),
    bi03: loaded(createFixtureReport({ businessDate: FIXTURE_BUSINESS_DATE })),
    finance: loaded(financeOverview()),
    salesTotals: loaded(salesTotals()),
    reservationTotals: loaded(reservationTotals()),
    inventoryTotals: loaded({ total: 8, physical: 3, available: 2, costMissing: 0, priceMissing: 0, ageUnavailable: 0 }),
    alertsReport: loaded(alerts.report),
    alertsCounts: loaded(alerts.counts),
    ...over,
  }
}

export function createFixtureDashboardReport(
  query: Bi04DashboardQuery,
  over: Partial<Bi04DashboardInputs> = {},
): Bi04DashboardReport {
  return buildBi04DashboardReport(createFixtureInputs(query, over))
}

export interface FixtureDashboardService extends Bi04DashboardService {
  readonly calls: { readonly companyId: string; readonly query: Bi04DashboardQuery }[]
  readonly monthlyCalls: { readonly companyId: string; readonly signal?: AbortSignal }[]
}

/** Parte mensal sintética: `cost` nulo é venda sem custo conhecido. */
export function monthPart(revenue: bigint, cost: bigint | null, over: Partial<MonthPart> = {}): MonthPart {
  return {
    count: 1, missing: cost === null ? 1 : 0, expenseCount: 0, expenses: null,
    revenue, cost, profit: cost === null ? null : revenue - cost, ...over,
  }
}

/**
 * Leitura do lucro por mês sobre a abertura sintética (corte em 15/04/2026, hoje 12/07/2026).
 * `months` troca só os meses citados; os demais ficam sem registro.
 */
export function fixtureMonthlyProfit(months: Record<string, Partial<LiveMonth>> = {}): Bi04MonthlyProfitRead {
  const persisted = openingState().persisted!
  const live: LiveMonths = {
    companyId: FIXTURE_COMPANY_ID,
    opening: {
      openingId: persisted.openingId, referenceDate: persisted.referenceDate, reviewVersion: persisted.reviewVersion,
      serverTimezone: persisted.serverTimezone, cutoffSemantics: persisted.cutoffSemantics,
    },
    months: monthlyProfitMonths(FIXTURE_BUSINESS_DATE).map((month) => ({
      month, history: null, operation: null, closed: false, zero: false, attested: false, linked: 0, conflicts: [], events: [],
      ...months[month],
    })),
  }
  return buildMonthlyProfit({ companyId: FIXTURE_COMPANY_ID, businessDate: FIXTURE_BUSINESS_DATE, persisted, liveMonths: live })
}

export type FixtureMonthlyRespond = (
  call: number,
  companyId: string,
  signal?: AbortSignal,
) => Promise<AnalyticsResult<Bi04MonthlyProfitRead>>

/**
 * `respond` substitui uma resposta específica (erro, atraso); `undefined` segue com o domínio.
 * Sem `monthly`, o serviço não lê o lucro por mês (como os que ainda não têm essa leitura).
 */
export function createFixtureDashboardService(
  over: Partial<Bi04DashboardInputs> = {},
  respond?: (call: number, query: Bi04DashboardQuery) => Promise<AnalyticsResult<Bi04DashboardReport>> | undefined,
  monthly?: FixtureMonthlyRespond,
): FixtureDashboardService {
  const calls: { companyId: string; query: Bi04DashboardQuery }[] = []
  const monthlyCalls: { companyId: string; signal?: AbortSignal }[] = []
  return {
    calls,
    monthlyCalls,
    ...(monthly ? {
      queryMonthlyProfit(companyId: string, signal?: AbortSignal) {
        monthlyCalls.push({ companyId, signal })
        return monthly(monthlyCalls.length, companyId, signal)
      },
    } : {}),
    queryDashboard(companyId, query) {
      calls.push({ companyId, query })
      const custom = respond?.(calls.length, query)
      if (custom) return custom
      if (companyId !== FIXTURE_COMPANY_ID) {
        return Promise.resolve({ ok: false, code: 'forbidden', message: 'Empresa fora do escopo.' })
      }
      return Promise.resolve({ ok: true, data: createFixtureDashboardReport(query, over) })
    },
  }
}

/** Escopo da abertura sintética de `openingState()`, para as respostas da prova mensal. */
export const MONTHLY_HISTORY_SCOPE: RawEvidenceScope = {
  companyId: FIXTURE_COMPANY_ID,
  openingId: 'abertura-1',
  referenceDate: '2026-04-15',
  boundReviewVersion: `${'a'.repeat(64)}.${'b'.repeat(64)}`,
}

/** Passa a resposta crua pelo mesmo leitor estrito do serviço; resposta inválida falha o teste. */
export function monthlyHistoryEvidence(raw: unknown): Bi04SourceInput<Bi04MonthlyHistoryEvidenceRead> {
  const parsed = parseOpeningMonthlyHistoryEvidence(raw)
  if (!parsed) throw new Error('Resposta sintética da prova mensal inválida.')
  return loaded(parsed)
}

/** Recorte pedido pela apuração mensal de vendas na abertura sintética (corte em 2026-04-15). */
export const MONTHLY_SALES_VALUES_REQUEST: Bi04MonthlySalesValuesRequest = { fromMonth: '2026-01', toMonth: '2026-03' }

/** Passa a resposta crua pelo mesmo leitor estrito do serviço; resposta inválida falha o teste. */
export function monthlySalesValues(
  raw: unknown,
  request: Bi04MonthlySalesValuesRequest = MONTHLY_SALES_VALUES_REQUEST,
): Bi04MonthlySalesValuesInput {
  const parsed = parseOpeningMonthlySalesValues(raw)
  if (!parsed) throw new Error('Resposta sintética da apuração mensal de vendas inválida.')
  return { ...request, evidence: loaded(parsed) }
}

/** Série sintética do Início, independente do resultado das peças da planilha. */
export function fixtureLotReport(empty = false) {
  const report = createFixtureReport({ businessDate: FIXTURE_BUSINESS_DATE })
  const loss = {
    kind: 'acquisition' as const, id: 'x', title: 'Lote X', goalCents: 2000n, recoveredCents: 1000n,
    remainingCents: 1000n, profitCents: -1000n, paidSince: null, closedOn: '2026-06-01',
    closedLossCents: 1000n, closedLossDeducted: true, gaps: [],
  }
  const lotProfit: typeof report.lotProfit = {
    companyId: FIXTURE_COMPANY_ID, businessDate: FIXTURE_BUSINESS_DATE, excludedCount: empty ? 0 : 1,
    entries: empty ? [] : [
      { ...loss, id: 'pc', title: 'Lote PC', goalCents: 97000n, recoveredCents: 34000n, remainingCents: 63000n,
        profitCents: 0n, closedOn: null, closedLossCents: null, closedLossDeducted: false },
      loss, { ...loss, id: 'y', title: 'Lote Y', gaps: ['expense_payment_unproven'], profitCents: 0n, closedLossDeducted: false },
      { ...loss, id: 'z', title: 'Lote Z', goalCents: null, remainingCents: null, profitCents: null,
        closedOn: null, closedLossCents: null, closedLossDeducted: false, gaps: ['contracted_amount_missing'] },
    ],
    months: empty ? [] : [
      { competenceKey: '2026-06', profitCents: 30000n, partial: false },
      { competenceKey: '2026-07', profitCents: 0n, partial: false },
    ],
  }
  return loaded({ ...report, lotProfit })
}
