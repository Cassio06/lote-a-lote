import {
  BI02_GROUP_BY_LABELS,
  BI02_RANKING_METRIC_LABELS,
  type Bi02RankingMetric,
  type Bi02RankingQuery,
} from '../analytics/bi02Types'
import type { Bi04DrillDownLink } from '../analytics/bi04Types'
import type { AnalyticsDataSource, CompetenceMonthKey, MonthlyAnalyticsQuery } from '../analytics/types'
import type { StockAlertsViewState } from '../components/alerts'
import type { Bi03PerformanceViewState } from '../components/analytics/acquisition-performance'
import { ITEM_CONDITION_OPTIONS } from '../domain/acquisitions'
import { DEFAULT_FINANCE_QUERY, type FinanceQuery } from '../domain/finance'
import { DEFAULT_INVENTORY_QUERY } from '../domain/inventory'
import { DEFAULT_SALE_LIST_QUERY, SALE_CHANNEL_OPTIONS, type SaleListQuery } from '../domain/sales'
import type { InventoryQuery } from '../inventory/types'

interface DashboardDestination {
  readonly inventory?: InventoryQuery
  readonly alerts?: StockAlertsViewState
  readonly monthly?: { readonly query: MonthlyAnalyticsQuery; readonly focusMonth: CompetenceMonthKey | null }
  readonly rankings?: { readonly query: Bi02RankingQuery; readonly metric?: Bi02RankingMetric }
  readonly performance?: Omit<Bi03PerformanceViewState, 'scopeKey'>
  readonly finance?: FinanceQuery
  readonly sale?: SaleListQuery
  readonly opening?: 'opening'
  readonly notice?: string
}

function month(value: string | null): CompetenceMonthKey | null {
  return value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? (value as CompetenceMonthKey) : null
}

function labelKey<T extends string>(labels: Record<T, string>, key: string | null): T | undefined {
  return key !== null && Object.hasOwn(labels, key) ? (key as T) : undefined
}

export function readDashboardDestination({ targetView, supportedParams }: Bi04DrillDownLink): DashboardDestination {
  const value = (key: string) => {
    const candidate = supportedParams[key]
    return typeof candidate === 'string' && candidate !== '' ? candidate : null
  }
  const category = value('category')
  const condition = ITEM_CONDITION_OPTIONS.find(({ value: item }) => item === value('condition'))?.value ?? 'all'
  const salesChannel = SALE_CHANNEL_OPTIONS.find(({ value: channel }) => channel === value('salesChannel'))?.value ?? 'all'
  const acquisitionId = value('acquisitionId')
  const sourceValue = value('source')
  const source: AnalyticsDataSource = sourceValue === 'legacy' || sourceValue === 'reconciled'
    ? sourceValue
    : 'operational'

  switch (targetView) {
    case 'physical_stock':
      return {
        inventory: {
          ...DEFAULT_INVENTORY_QUERY,
          status: value('status') === 'pending_inspection' ? 'pending_inspection' : 'physical',
          priceMode: value('priceMode') === 'missing' ? 'missing' : 'any',
          condition,
        },
        notice: category ? 'O estoque físico aplica a condição. A lista ainda não tem filtro exato por categoria.' : undefined,
      }
    case 'actionable_alerts':
    case 'critical_alerts':
      return {
        alerts: {
          view: 'alerts',
          status: 'actionable',
          band: targetView === 'critical_alerts' ? 'critical' : 'all',
          category: category ?? '',
          page: 1,
        },
      }
    case 'monthly': {
      const startMonth = month(value('startMonth'))
      const endMonth = month(value('endMonth'))
      if (!startMonth || !endMonth) return {}
      return {
        monthly: {
          query: {
            source,
            startMonth,
            endMonth,
            ...(source === 'operational' ? { category, condition, salesChannel, acquisitionId } : {}),
          },
          focusMonth: month(value('focusMonth')),
        },
      }
    }
    case 'rankings': {
      const startDate = value('startDate')
      const endDate = value('endDate')
      if (!startDate || !endDate) return {}
      const minSample = supportedParams.minSample
      return {
        rankings: {
          query: {
            source,
            startDate,
            endDate,
            groupBy: labelKey(BI02_GROUP_BY_LABELS, value('groupBy')) ?? 'category',
            minSample: typeof minSample === 'number' ? minSample : undefined,
            ...(source === 'operational'
              ? { filters: { category, brand: value('brand'), condition, salesChannel } }
              : {}),
          },
          metric: labelKey(BI02_RANKING_METRIC_LABELS, value('metric')),
        },
      }
    }
    case 'acquisitions': {
      const metric = value('metric')
      return {
        performance: {
          query: acquisitionId ? { acquisitionIds: [acquisitionId] } : {},
          section: acquisitionId ? 'in_progress' : 'rankings',
          selectedAcquisitionId: acquisitionId,
          metric: metric === 'knownRoi' || metric === 'recoveryDays' || metric === 'closureDays'
            ? metric
            : 'realizedProfit',
        },
      }
    }
    case 'cash':
    case 'payables':
      return {
        finance: {
          ...DEFAULT_FINANCE_QUERY,
          dateFrom: value('cashDateFrom') ?? '',
          dateTo: value('cashDateTo') ?? '',
          obligationStatus: targetView === 'payables' ? 'open_or_partial' : 'all',
        },
        notice: acquisitionId ? 'O Financeiro abriu sem filtro de aquisição.' : undefined,
      }
    case 'receivables':
      return {
        sale: {
          ...DEFAULT_SALE_LIST_QUERY,
          receivableStatus: value('receivableStatus') === 'overdue' ? 'overdue' : 'open_or_partial',
        },
      }
    case 'sale_charges':
      return { sale: { ...DEFAULT_SALE_LIST_QUERY, chargeStatus: 'pending' } }
    case 'opening_state':
      return { opening: 'opening' }
    default:
      return {}
  }
}
