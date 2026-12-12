/**
 * Leitor do BI-04 (Painel): compõe os leitores já aceitos das áreas, sem SQL próprio, sem
 * gravação e sem avaliar alertas. Cada fonte é consultada uma vez, só quando o recorte pedido
 * pode ser atendido por ela, e falha isoladamente. Contrato: `docs/tarefas/BI-04-CONTRATO.md`.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { createSupabaseStockAlertsService } from '../alerts/supabaseStockAlertsService'
import { DEFAULT_INVENTORY_QUERY } from '../domain/inventory'
import { createSupabaseFinanceService } from '../finance/supabaseFinanceService'
import { createSupabaseInventoryService } from '../inventory/supabaseInventoryService'
import { createSupabaseMigrationOpeningReviewService } from '../migration/supabaseMigrationOpeningReviewService'
import { createSupabaseReservationsService } from '../reservations/supabaseReservationsService'
import { createSupabaseSalesService } from '../sales/supabaseSalesService'
import {
  buildBi04DashboardReport,
  getBi04UnsupportedLegacyFilters,
  normalizeBi04Filters,
  resolveBi04CompetenceWindow,
  resolveBi04PostCutoffCashScope,
  resolveBi04TemporalAxes,
} from './bi04Domain'
import type {
  Bi04DashboardQuery,
  Bi04DashboardReport,
  Bi04DashboardService,
  Bi04LateCashEntryProbe,
  Bi04LegacyPresenceProof,
  Bi04NormalizedFilters,
  Bi04ReconciledEvidenceInput,
  Bi04SourceInput,
  Bi04SourceUnavailableReason,
  Bi04TemporalAxes,
} from './bi04Types'
import { enumerateCompetenceMonths, resolveBusinessDateInTimezone } from './domain'
import { createSupabaseAnalyticsService, mapSupabaseAnalyticsError } from './supabaseAnalyticsService'
import { createSupabaseBi02AnalyticsService } from './supabaseBi02AnalyticsService'
import { createSupabaseBi03AnalyticsService } from './supabaseBi03AnalyticsService'
import type {
  AnalyticsDataSource,
  AnalyticsResult,
  LegacyMonthlyAnalyticsReport,
  MonthlyAnalyticsResponse,
} from './types'

export interface SupabaseBi04ServiceOptions {
  /** Relógio usado só para decidir se a data pedida é o dia corrente da empresa. */
  readonly now?: () => Date
}

type SourceResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly code: string; readonly message: string }

interface CompanyContext {
  readonly id: string
  readonly timezone: string | null
}

const DATA_SOURCES: readonly AnalyticsDataSource[] = ['operational', 'legacy', 'reconciled']

const SESSION_EXPIRED_MESSAGE = 'Sua sessão expirou. Entre novamente para continuar.'
const CANCELLED: AnalyticsResult<never> = {
  ok: false,
  code: 'network',
  message: 'Consulta do Painel cancelada.',
}

function skipped<T>(reason: Bi04SourceUnavailableReason): Bi04SourceInput<T> {
  return { status: 'unavailable', reason }
}

function unavailableReasonForCode(code: string): Bi04SourceUnavailableReason {
  if (code === 'forbidden' || code === 'permission_denied') return 'permission_denied'
  if (code === 'unsupported_filter_for_source') return 'unsupported_filter_for_source'
  return 'read_failed'
}

/** Resposta de outro dia não entra na posição pedida (virada de data entre leituras). */
function onDay<T>(
  input: Bi04SourceInput<T>,
  day: string,
  dayOf: (data: T) => string,
): Bi04SourceInput<T> {
  return input.status === 'loaded' && dayOf(input.data) !== day ? skipped('scope_mismatch') : input
}

function mapLoaded<T, U>(input: Bi04SourceInput<T>, map: (data: T) => U): Bi04SourceInput<U> {
  return input.status === 'loaded' ? { status: 'loaded', data: map(input.data) } : input
}

/**
 * O leitor legado da BI-01 devolve, sem paginação, todos os registros do intervalo de
 * competência; por isso um mês sem registro é ausência lida, e não apenas presumida.
 */
function legacyPresence(
  report: LegacyMonthlyAnalyticsReport,
  temporal: Bi04TemporalAxes,
): readonly Bi04LegacyPresenceProof[] {
  const { startMonth, endMonth } = temporal.competencePeriod
  return enumerateCompetenceMonths(startMonth, endMonth).map(({ competenceKey }) => ({
    competenceKey,
    readCompleteness: 'complete',
    legacyRecordCount:
      report.competenceSeries.find((point) => point.competenceKey === competenceKey)?.originRefs
        .legacySaleRecordIds.length ?? 0,
  }))
}

function hasRecordFilters(filters: Bi04NormalizedFilters): boolean {
  return (
    filters.category !== null ||
    filters.brand !== null ||
    filters.condition !== 'all' ||
    filters.salesChannel !== 'all' ||
    filters.acquisitionId !== null
  )
}

export function createSupabaseBi04DashboardService(
  client: SupabaseClient,
  options: SupabaseBi04ServiceOptions = {},
): Bi04DashboardService {
  const now = options.now ?? (() => new Date())
  const analytics = createSupabaseAnalyticsService(client)
  const rankings = createSupabaseBi02AnalyticsService(client)
  const acquisitions = createSupabaseBi03AnalyticsService(client)
  const finance = createSupabaseFinanceService(client)
  const sales = createSupabaseSalesService(client)
  const reservations = createSupabaseReservationsService(client)
  const inventory = createSupabaseInventoryService(client)
  const alerts = createSupabaseStockAlertsService(client)
  const opening = createSupabaseMigrationOpeningReviewService(client)

  async function readCompany(companyId: string): Promise<AnalyticsResult<CompanyContext>> {
    try {
      const { data, error } = await client
        .from('companies')
        .select('id, timezone')
        .eq('id', companyId)
        .limit(1)
      if (error) return mapSupabaseAnalyticsError(error)
      const row = (data as readonly { id: string; timezone: string | null }[] | null)?.[0]
      if (!row || row.id !== companyId) {
        return { ok: false, code: 'forbidden', message: 'Você não tem acesso a esta empresa.' }
      }
      return { ok: true, data: { id: row.id, timezone: row.timezone } }
    } catch (error) {
      return mapSupabaseAnalyticsError({ message: error instanceof Error ? error.message : String(error) })
    }
  }

  /**
   * No máximo um lançamento com data efetiva até o corte gravado depois da confirmação, sem filtro
   * de origem ou aquisição. A RLS de `cash_entries` limita a leitura a membros ativos da empresa.
   */
  async function findLateCashEntry(
    companyId: string,
    referenceDate: string,
    confirmedAt: string,
  ): Promise<SourceResult<Bi04LateCashEntryProbe>> {
    const { data, error } = await client
      .from('cash_entries')
      .select('company_id')
      .eq('company_id', companyId)
      .lte('effective_date', referenceDate)
      .gt('recorded_at', confirmedAt)
      .order('effective_date', { ascending: false })
      .limit(1)
    if (error) return mapSupabaseAnalyticsError(error)
    if (!Array.isArray(data)) return { ok: false, code: 'unknown', message: 'Resposta de caixa inválida.' }
    const row = (data as readonly { company_id: string }[])[0]
    return { ok: true, data: { companyId: row?.company_id ?? companyId, found: row !== undefined } }
  }

  return {
    async queryDashboard(
      requestedCompanyId: string,
      query: Bi04DashboardQuery,
      signal?: AbortSignal,
    ): Promise<AnalyticsResult<Bi04DashboardReport>> {
      if (signal?.aborted) return CANCELLED
      const companyId = requestedCompanyId.trim()
      if (!companyId) {
        return { ok: false, code: 'validation', message: 'Selecione uma empresa válida para abrir o Painel.' }
      }
      if (!DATA_SOURCES.includes(query.source)) {
        return { ok: false, code: 'validation', message: 'Fonte de dados do Painel inválida.' }
      }

      const company = await readCompany(companyId)
      if (signal?.aborted) return CANCELLED
      if (!company.ok) return company
      const { timezone } = company.data
      const { businessDate: today } = resolveBusinessDateInTimezone(timezone, now())

      let temporal: Bi04TemporalAxes
      let filters: Bi04NormalizedFilters
      try {
        temporal = resolveBi04TemporalAxes({ timezone, businessDate: today, query })
        filters = normalizeBi04Filters(query.filters)
      } catch (error) {
        return {
          ok: false,
          code: 'validation',
          message: error instanceof Error ? error.message : 'Consulta do Painel inválida.',
        }
      }

      let sessionExpired = false
      let foreignCompany = false

      async function read<T>(
        run: () => Promise<SourceResult<T>>,
        ownerOf?: (data: T) => string | undefined,
      ): Promise<Bi04SourceInput<T>> {
        try {
          const result = await run()
          if (!result.ok) {
            if (result.code === 'session_expired') sessionExpired = true
            return {
              status: 'unavailable',
              reason: unavailableReasonForCode(result.code),
              message: result.message,
            }
          }
          const owner = ownerOf?.(result.data)
          if (owner !== undefined && owner !== companyId) {
            foreignCompany = true
            return skipped('scope_mismatch')
          }
          return { status: 'loaded', data: result.data }
        } catch (error) {
          return {
            status: 'unavailable',
            reason: 'read_failed',
            message: error instanceof Error ? error.message : String(error),
          }
        }
      }

      const { source } = query
      const current = !query.positionDate?.trim() || temporal.positionDate === today
      const { startMonth, endMonth } = temporal.competencePeriod
      const competenceWindow = resolveBi04CompetenceWindow(startMonth, endMonth)
      const unsupportedLegacy = getBi04UnsupportedLegacyFilters(source, filters, temporal).length > 0
      const operationalFilters = {
        category: filters.category,
        condition: filters.condition,
        salesChannel: filters.salesChannel,
        acquisitionId: filters.acquisitionId,
      }

      const readMonthly = (monthlySource: 'operational' | 'legacy') =>
        read<MonthlyAnalyticsResponse>(
          () =>
            analytics.queryMonthlyMetrics(companyId, {
              source: monthlySource,
              startMonth,
              endMonth,
              includeCashSeries: monthlySource === 'operational',
              ...(monthlySource === 'operational' ? operationalFilters : {}),
            }),
          (report) => (report.available ? report.companyId : undefined),
        )

      const readRankings = () =>
        read(() =>
          rankings.queryRankings(companyId, {
            source: source === 'legacy' ? 'legacy' : 'operational',
            ...competenceWindow,
            groupBy: query.rankingGroupBy ?? 'category',
            minSample: filters.minSample,
            ...(source === 'operational'
              ? {
                  filters: {
                    category: filters.category,
                    brand: filters.brand,
                    condition: filters.condition,
                    salesChannel: filters.salesChannel,
                  },
                }
              : {}),
          }, signal),
        )

      // A abertura é lida antes: sem abertura confirmada, a visão conciliada não usa o legado.
      const openingState = await read(
        () => opening.getOpeningState(companyId),
        (snapshot) => snapshot.persisted?.receipt.companyId,
      )
      if (signal?.aborted) return CANCELLED
      const hasOpening = openingState.status === 'loaded' && openingState.data.persisted !== null

      const reconciledScope = source === 'reconciled' && !hasRecordFilters(filters)
      const bi01Request =
        source === 'operational' || reconciledScope
          ? readMonthly('operational')
          : source === 'legacy' && !unsupportedLegacy
            ? readMonthly('legacy')
            : Promise.resolve(skipped<MonthlyAnalyticsResponse>('unsupported_filter_for_source'))

      const legacyProofRequest =
        reconciledScope && hasOpening ? readMonthly('legacy') : Promise.resolve(undefined)

      const bi02Request =
        source === 'operational' || (source === 'legacy' && !unsupportedLegacy)
          ? readRankings()
          : Promise.resolve(
              skipped<never>(source === 'legacy' ? 'unsupported_filter_for_source' : 'not_applicable_for_source'),
            )

      const bi03Request =
        source === 'operational'
          ? read(
              () =>
                acquisitions.queryPerformance(
                  companyId,
                  filters.acquisitionId ? { acquisitionIds: [filters.acquisitionId] } : undefined,
                ),
              (report) => report.companyId,
            )
          : Promise.resolve(skipped<never>('not_applicable_for_source'))

      // O caixa da janela independe da data de posição; a parte posicional é validada pelo domínio.
      const financeRequest =
        source === 'legacy'
          ? Promise.resolve(skipped<never>('not_applicable_for_source'))
          : read(
              () =>
                finance.queryOverview(companyId, {
                  dateFrom: temporal.cashWindow.startDate,
                  dateTo: temporal.cashWindow.endDate,
                  acquisitionId: filters.acquisitionId,
                }),
              (overview) => overview.companyId,
            )

      // Caixa da posição: movimentos do dia seguinte ao corte até hoje, sem aquisição nem origem, e
      // a procura por lançamento até o corte gravado depois da abertura.
      const persistedOpening = openingState.status === 'loaded' ? openingState.data.persisted : null
      const cutoffScope =
        source === 'legacy'
          ? null
          : resolveBi04PostCutoffCashScope({ persistedOpening, temporal, currentPosition: current })
      const lateEntryRequest =
        cutoffScope && persistedOpening
          ? read(
              () => findLateCashEntry(companyId, persistedOpening.referenceDate, persistedOpening.confirmedAt),
              (probe) => probe.companyId,
            )
          : Promise.resolve(undefined)
      const postCutoffWindow = cutoffScope?.kind === 'after_cutoff' ? cutoffScope.window : null
      const postCutoffRequest = postCutoffWindow
        ? read(
            () =>
              finance.queryOverview(companyId, {
                dateFrom: postCutoffWindow.startDate,
                dateTo: postCutoffWindow.endDate,
              }),
            (overview) => overview.companyId,
          )
        : Promise.resolve(undefined)

      const commitmentsSkip: Bi04SourceUnavailableReason | null =
        source === 'legacy'
          ? 'not_applicable_for_source'
          : current
            ? null
            : 'position_history_not_supported'

      const salesRequest = commitmentsSkip
        ? Promise.resolve(skipped<never>(commitmentsSkip))
        : read(
            () => sales.listSales(companyId, { limit: 1 }),
            (page) => page.companyId,
          )
      const reservationsRequest = commitmentsSkip
        ? Promise.resolve(skipped<never>(commitmentsSkip))
        : read(
            () => reservations.listReservations(companyId, { limit: 1 }),
            (page) => page.companyId,
          )

      const alertsReportRequest = current
        ? read(
            () => alerts.getAgingReport(companyId, { category: filters.category }),
            (report) => report.companyId,
          )
        : Promise.resolve(skipped<never>('position_history_not_supported'))

      // Os contadores da ALT-01 são da empresa inteira: não valem sob filtro por categoria.
      const alertsCountsSkip: Bi04SourceUnavailableReason | null = !current
        ? 'position_history_not_supported'
        : filters.category !== null
          ? 'unsupported_filter_for_source'
          : null
      const alertsPageRequest = alertsCountsSkip
        ? Promise.resolve(skipped<never>(alertsCountsSkip))
        : read(() =>
            alerts.listAlerts(companyId, { status: 'actionable', band: 'all', page: 1, limit: 1 }),
          )

      const [
        bi01,
        legacyProof,
        bi02,
        bi03,
        financeInput,
        salesPage,
        reservationsPage,
        alertsReport,
        alertsPage,
        postCutoffInput,
        lateEntryInput,
      ] = await Promise.all([
        bi01Request,
        legacyProofRequest,
        bi02Request,
        bi03Request,
        financeRequest,
        salesRequest,
        reservationsRequest,
        alertsReportRequest,
        alertsPageRequest,
        postCutoffRequest,
        lateEntryRequest,
      ])

      if (signal?.aborted) return CANCELLED

      // EST-02 só entra quando o relatório da ALT-01 falhou, para não contar o estoque duas vezes.
      const inventoryPage =
        current && filters.category === null && alertsReport.status === 'unavailable'
          ? await read(() => inventory.queryInventory(companyId, DEFAULT_INVENTORY_QUERY, 1))
          : undefined

      if (signal?.aborted) return CANCELLED
      if (sessionExpired) {
        return { ok: false, code: 'session_expired', message: SESSION_EXPIRED_MESSAGE }
      }
      if (foreignCompany) {
        return {
          ok: false,
          code: 'unknown',
          message: 'Uma fonte respondeu com dados de outra empresa. A consulta foi descartada.',
        }
      }

      const businessDate =
        [financeInput, alertsReport, salesPage, reservationsPage]
          .flatMap((input) => (input.status === 'loaded' ? [input.data.businessDate] : []))
          .at(0) ?? today
      const positionDate = query.positionDate?.trim() || businessDate

      let reconciledEvidence: Bi04ReconciledEvidenceInput | undefined
      if (reconciledScope) {
        const operationalReport =
          bi01.status === 'loaded' && bi01.data.available && bi01.data.source === 'operational'
            ? bi01.data
            : null
        const legacyReport =
          legacyProof?.status === 'loaded' && legacyProof.data.available && legacyProof.data.source === 'legacy'
            ? legacyProof.data
            : null
        reconciledEvidence = {
          operationalReport,
          // Não há revalidação viva do legado pré-corte: a fotografia nunca é dada como verificada.
          snapshotFreshness: 'stale_or_unverified',
          ...(legacyReport ? { legacyPresenceByMonth: legacyPresence(legacyReport, temporal) } : {}),
        }
      }

      try {
        return {
          ok: true,
          data: buildBi04DashboardReport({
            companyId,
            timezone,
            businessDate,
            query,
            bi01,
            bi02,
            bi03,
            finance: financeInput,
            salesTotals: mapLoaded(
              onDay(salesPage, positionDate, (page) => page.businessDate),
              (page) => page.totals,
            ),
            reservationTotals: mapLoaded(
              onDay(reservationsPage, positionDate, (page) => page.businessDate),
              (page) => page.totals,
            ),
            inventoryTotals: inventoryPage
              ? mapLoaded(
                  onDay(inventoryPage, positionDate, (page) => page.businessDate),
                  (page) => page.company,
                )
              : undefined,
            alertsReport,
            alertsCounts: mapLoaded(
              onDay(alertsPage, positionDate, (page) => page.businessDate),
              (page) => page.counts,
            ),
            openingState,
            ...(postCutoffWindow && postCutoffInput
              ? { postCutoffCash: { window: postCutoffWindow, overview: postCutoffInput } }
              : {}),
            lateCashEntry: lateEntryInput,
            reconciledEvidence,
          }),
        }
      } catch (error) {
        return {
          ok: false,
          code: 'unknown',
          message: error instanceof Error ? error.message : 'Não foi possível montar o Painel.',
        }
      }
    },
  }
}
