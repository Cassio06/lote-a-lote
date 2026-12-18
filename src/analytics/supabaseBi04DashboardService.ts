import { parseLiveMonths, type LiveMonths } from './bi04ReconciledMonths'
import { buildMonthlyProfit, monthlyProfitWindow } from './bi04MonthlyProfit'
/**
 * Leitor do BI-04 (Painel): compõe os leitores já aceitos das áreas, sem SQL próprio, sem
 * gravação e sem avaliar alertas. Cada fonte é consultada uma vez, só quando o recorte pedido
 * pode ser atendido por ela, e falha isoladamente. Contrato: `docs/tarefas/BI-04-CONTRATO.md`.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { createSupabaseStockAlertsService } from '../alerts/supabaseStockAlertsService'
import { parseAggregateMoneyCents } from '../domain/contracts'
import { DEFAULT_INVENTORY_QUERY } from '../domain/inventory'
import { createSupabaseFinanceService } from '../finance/supabaseFinanceService'
import { createSupabaseInventoryService } from '../inventory/supabaseInventoryService'
import type { PersistedOpeningState } from '../migration/openingTypes'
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
import {
  BI04_MONTHLY_HISTORY_EVIDENCE_RPC,
  parseOpeningMonthlyHistoryEvidence,
  type Bi04MonthlyHistoryEvidenceRead,
} from './bi04MonthlyHistoryEvidence'
import {
  BI04_MONTHLY_SALES_VALUES_RPC,
  parseOpeningMonthlySalesValues,
  resolveBi04MonthlySalesValuesRequest,
  type Bi04MonthlySalesValuesInput,
  type Bi04MonthlySalesValuesRead,
  type Bi04MonthlySalesValuesRequest,
} from './bi04MonthlySalesValues'
import {
  BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
  type OpeningCashCutoffEvidence,
  type OpeningCashCutoffLedgerAggregate,
  type OpeningCashPostCutoffLedgerAggregate,
  type OpeningCashSingleSnapshotRead,
  type OpeningCashSnapshotOpeningHeader,
} from './bi04OpeningCashProof'
import {
  BI04_PRE_CUTOFF_EXPENSES_RPC,
  parseBi04PrecutoffExpenses,
  type Bi04ExpenseMonthRange,
  type Bi04PrecutoffExpensesRead,
} from './bi04PrecutoffExpenses'
import type {
  Bi04DashboardQuery,
  Bi04DashboardReport,
  Bi04DashboardService,
  Bi04LateCashEntryProbe,
  Bi04NormalizedFilters,
  Bi04PositionComponentsSnapshot,
  Bi04SourceInput,
  Bi04SourceUnavailableReason,
  Bi04TemporalAxes,
} from './bi04Types'
import { resolveBusinessDateInTimezone } from './domain'
import { createSupabaseAnalyticsService, mapSupabaseAnalyticsError } from './supabaseAnalyticsService'
import { createSupabaseBi02AnalyticsService } from './supabaseBi02AnalyticsService'
import { createSupabaseBi03AnalyticsService } from './supabaseBi03AnalyticsService'
import type {
  AnalyticsDataSource,
  AnalyticsErrorCode,
  AnalyticsResult,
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

function hasRecordFilters(filters: Bi04NormalizedFilters): boolean {
  return (
    filters.category !== null ||
    filters.brand !== null ||
    filters.condition !== 'all' ||
    filters.salesChannel !== 'all' ||
    filters.acquisitionId !== null
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function asNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function parseCentsOrNull(value: unknown, allowNegative = false) {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
    return null
  }
  try {
    return parseAggregateMoneyCents(value, { allowNegative })
  } catch {
    return null
  }
}

function parseOpeningCashPositionPayload(raw: unknown): OpeningCashSingleSnapshotRead | null {
  if (!isRecord(raw)) return null
  if (raw.contractVersion !== BI04_OPENING_CASH_PROOF_CONTRACT_VERSION) return null
  if (typeof raw.singleSnapshot !== 'boolean') return null

  const companyId = asNonEmptyString(raw.companyId)
  const currentTimezone = asNonEmptyString(raw.currentTimezone)
  const serverBusinessDate = asNonEmptyString(raw.serverBusinessDate)
  const requestedPositionDate = asNonEmptyString(raw.requestedPositionDate)
  const registeredCompanyNetCents =
    raw.registeredCompanyNetCents === null
      ? null
      : parseCentsOrNull(raw.registeredCompanyNetCents, true)
  if (
    !companyId ||
    !currentTimezone ||
    !serverBusinessDate ||
    !requestedPositionDate ||
    (raw.registeredCompanyNetCents !== null && registeredCompanyNetCents === null)
  ) {
    return null
  }

  let opening: OpeningCashSnapshotOpeningHeader | null = null
  if (raw.opening !== null && raw.opening !== undefined) {
    if (!isRecord(raw.opening)) return null
    const openingId = asNonEmptyString(raw.opening.openingId)
    const openingCompanyId = asNonEmptyString(raw.opening.companyId)
    const referenceDate = asNonEmptyString(raw.opening.referenceDate)
    const serverTimezone = asNonEmptyString(raw.opening.serverTimezone)
    const reviewVersion = asNonEmptyString(raw.opening.reviewVersion)
    const openingCashBalanceCents = parseCentsOrNull(raw.opening.openingCashBalanceCents, false)
    const openingCashAmountState = raw.opening.openingCashAmountState
    if (
      !openingId ||
      !openingCompanyId ||
      !referenceDate ||
      raw.opening.cutoffSemantics !== 'end_of_day_inclusive' ||
      !serverTimezone ||
      !reviewVersion ||
      openingCashBalanceCents === null ||
      (openingCashAmountState !== 'declared' && openingCashAmountState !== 'confirmed_zero')
    ) {
      return null
    }
    opening = {
      openingId,
      companyId: openingCompanyId,
      referenceDate,
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone,
      reviewVersion,
      openingCashBalanceCents,
      openingCashAmountState,
    }
  }

  let attestedEvidence: OpeningCashCutoffEvidence | null = null
  if (raw.attestedEvidence !== null && raw.attestedEvidence !== undefined) {
    if (!isRecord(raw.attestedEvidence)) return null
    const evCompanyId = asNonEmptyString(raw.attestedEvidence.companyId)
    const evOpeningId = asNonEmptyString(raw.attestedEvidence.openingId)
    const evReferenceDate = asNonEmptyString(raw.attestedEvidence.referenceDate)
    const evTimezone = asNonEmptyString(raw.attestedEvidence.serverTimezone)
    const boundReviewVersion = asNonEmptyString(raw.attestedEvidence.boundReviewVersion)
    const cutoffEntryCount = asNonNegativeInt(raw.attestedEvidence.cutoffEntryCount)
    const cutoffInflowsCents = parseCentsOrNull(raw.attestedEvidence.cutoffInflowsCents, false)
    const cutoffOutflowsCents = parseCentsOrNull(raw.attestedEvidence.cutoffOutflowsCents, false)
    if (
      raw.attestedEvidence.contractVersion !== BI04_OPENING_CASH_PROOF_CONTRACT_VERSION ||
      !evCompanyId ||
      !evOpeningId ||
      !evReferenceDate ||
      raw.attestedEvidence.cutoffSemantics !== 'end_of_day_inclusive' ||
      !evTimezone ||
      !boundReviewVersion ||
      cutoffEntryCount === null ||
      cutoffInflowsCents === null ||
      cutoffOutflowsCents === null
    ) {
      return null
    }
    attestedEvidence = {
      contractVersion: BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
      companyId: evCompanyId,
      openingId: evOpeningId,
      referenceDate: evReferenceDate,
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone: evTimezone,
      boundReviewVersion,
      cutoffEntryCount,
      cutoffInflowsCents,
      cutoffOutflowsCents,
    }
  }

  let liveCutoffLedger: OpeningCashCutoffLedgerAggregate | null = null
  if (raw.liveCutoffLedger !== null && raw.liveCutoffLedger !== undefined) {
    if (!isRecord(raw.liveCutoffLedger)) return null
    const entryCount = asNonNegativeInt(raw.liveCutoffLedger.entryCount)
    const inflowsCents = parseCentsOrNull(raw.liveCutoffLedger.inflowsCents, false)
    const outflowsCents = parseCentsOrNull(raw.liveCutoffLedger.outflowsCents, false)
    if (entryCount === null || inflowsCents === null || outflowsCents === null) return null
    liveCutoffLedger = { entryCount, inflowsCents, outflowsCents }
  }

  let postCutoffLedger: OpeningCashPostCutoffLedgerAggregate | null = null
  if (raw.postCutoffLedger !== null && raw.postCutoffLedger !== undefined) {
    if (!isRecord(raw.postCutoffLedger)) return null
    const windowStartDate = asNonEmptyString(raw.postCutoffLedger.windowStartDate)
    const windowEndDate = asNonEmptyString(raw.postCutoffLedger.windowEndDate)
    const entryCount = asNonNegativeInt(raw.postCutoffLedger.entryCount)
    const inflowsCents = parseCentsOrNull(raw.postCutoffLedger.inflowsCents, false)
    const outflowsCents = parseCentsOrNull(raw.postCutoffLedger.outflowsCents, false)
    const netCents = parseCentsOrNull(raw.postCutoffLedger.netCents, true)
    if (
      !windowStartDate ||
      !windowEndDate ||
      entryCount === null ||
      inflowsCents === null ||
      outflowsCents === null ||
      netCents === null
    ) {
      return null
    }
    postCutoffLedger = { windowStartDate, windowEndDate, entryCount, inflowsCents, outflowsCents, netCents }
  }

  return {
    companyId,
    currentTimezone,
    serverBusinessDate,
    requestedPositionDate,
    singleSnapshotGuaranteed: raw.singleSnapshot,
    opening,
    attestedEvidence,
    liveCutoffLedger,
    postCutoffLedger,
    registeredCompanyNetCents,
  }
}

const BI04_POSITION_COMPONENTS_RPC = 'query_bi04_position_components'

type PositionOpeningHeader = Pick<
  PersistedOpeningState,
  'openingId' | 'referenceDate' | 'reviewVersion' | 'serverTimezone'
>
type PositionComponentsRead = Bi04PositionComponentsSnapshot & {
  readonly opening: PositionOpeningHeader | null
  readonly openingOriginal: { receivable: bigint; payable: bigint } | null
}

function parsePositionStock(raw: unknown): Bi04PositionComponentsSnapshot['stockCost'] | null {
  if (!isRecord(raw) || raw.scope !== 'all_physical') return null
  const itemCount = asNonNegativeInt(raw.itemCount)
  const knownItemCount = asNonNegativeInt(raw.knownCostItemCount)
  const unknownItemCount = asNonNegativeInt(raw.unknownCostItemCount)
  const declaredZeroItemCount = asNonNegativeInt(raw.declaredZeroCostItemCount)
  const knownSubtotalCents = parsePositionCents(raw.knownCostSubtotalCents)
  if (
    itemCount === null || knownItemCount === null || unknownItemCount === null ||
    itemCount - knownItemCount !== unknownItemCount ||
    declaredZeroItemCount === null || declaredZeroItemCount > knownItemCount
  ) return null

  const coverageStatus = itemCount === 0 ? 'empty'
    : knownItemCount === 0 ? 'unavailable'
    : unknownItemCount === 0 ? 'complete' : 'partial'
  if (raw.coverageStatus !== coverageStatus) return null
  if (coverageStatus === 'unavailable' ? raw.knownCostSubtotalCents !== null : knownSubtotalCents === null) return null
  if (knownSubtotalCents !== null && (knownSubtotalCents === 0n) !== (knownItemCount === declaredZeroItemCount)) return null
  return {
    itemCount, knownItemCount, unknownItemCount, declaredZeroItemCount, coverageStatus,
    coverageBasisPoints: itemCount === 0 ? null : Math.round((knownItemCount / itemCount) * 10_000),
    completeTotalCents: coverageStatus === 'complete' || coverageStatus === 'empty' ? knownSubtotalCents : null,
    knownSubtotalCents,
  }
}

function parsePositionCents(raw: unknown) {
  return typeof raw === 'string' && /^\d+$/.test(raw) ? parseCentsOrNull(raw) : null
}

function parsePositionComponentsPayload(raw: unknown): PositionComponentsRead | null {
  if (!isRecord(raw) || raw.contractVersion !== 'bi04-position-components.v3' || raw.singleSnapshot !== true) return null
  if (raw.scope !== 'company_unfiltered_current_position') return null
  const companyId = asNonEmptyString(raw.companyId)
  const positionDate = asNonEmptyString(raw.positionDate)
  const cashProof = isRecord(raw.cash) ? parseOpeningCashPositionPayload(raw.cash.proof) : null
  if (!companyId || !positionDate || raw.businessDate !== positionDate || !cashProof ||
    !cashProof.singleSnapshotGuaranteed || cashProof.serverBusinessDate !== positionDate ||
    cashProof.requestedPositionDate !== positionDate || cashProof.currentTimezone !== raw.currentTimezone) return null

  let opening: PositionOpeningHeader | null = null
  if (raw.opening !== null) {
    if (!isRecord(raw.opening) || raw.opening.cutoffSemantics !== 'end_of_day_inclusive') return null
    const openingId = asNonEmptyString(raw.opening.openingId)
    const referenceDate = asNonEmptyString(raw.opening.referenceDate)
    const reviewVersion = asNonEmptyString(raw.opening.reviewVersion)
    const serverTimezone = asNonEmptyString(raw.opening.serverTimezone)
    if (!openingId || !referenceDate || !reviewVersion || !serverTimezone) return null
    opening = { openingId, referenceDate, reviewVersion, serverTimezone }
  }
  const openingBalances = raw.openingBalances
  if (!isRecord(openingBalances) || openingBalances.notLinkedToSettlements !== false) return null
  const parseBalance = (balance: unknown) => {
    if (!isRecord(balance)) return null
    const original = parsePositionCents(balance.amountCents)
    const remaining = parsePositionCents(balance.remainingCents)
    if (original === null || remaining === null || remaining > original) return null
    return { original, remaining }
  }
  const incoming = parseBalance(openingBalances.receivable)
  const outgoing = parseBalance(openingBalances.payable)
  if (opening ? !incoming || !outgoing : openingBalances.receivable !== null || openingBalances.payable !== null) return null
  const stockCost = parsePositionStock(raw.physicalStock)
  if (!isRecord(raw.operationalReceivables) || !isRecord(raw.payables) ||
    !isRecord(raw.saleCharges) || !isRecord(raw.refundableReservationDeposits)) return null
  const receivablesCents = parsePositionCents(raw.operationalReceivables.remainingCents)
  const payablesCents = parsePositionCents(raw.payables.remainingCents)
  const saleChargesCents = parsePositionCents(raw.saleCharges.remainingCents)
  const refundableDepositsCents = parsePositionCents(raw.refundableReservationDeposits.netReceivedCents)
  if (!stockCost || receivablesCents === null || payablesCents === null ||
    saleChargesCents === null || refundableDepositsCents === null) return null
  return {
    companyId, positionDate, opening, cashProof, stockCost,
    receivablesCents, payablesCents, saleChargesCents, refundableDepositsCents,
    openingOriginal: incoming && outgoing ? { receivable: incoming.original, payable: outgoing.original } : null,
    openingRemaining: incoming && outgoing ? { receivable: incoming.remaining, payable: outgoing.remaining } : null,
  }
}

function matchesPositionOpening(snapshot: PositionComponentsRead, persisted: PersistedOpeningState | null): boolean {
  const { opening, cashProof } = snapshot
  if (!persisted) return opening === null && cashProof.opening === null && snapshot.openingRemaining === null
  if (!opening || opening.openingId !== persisted.openingId || opening.referenceDate !== persisted.referenceDate ||
    opening.reviewVersion !== persisted.reviewVersion || opening.serverTimezone !== persisted.serverTimezone) return false

  const cashBalance = persisted.balances.find((balance) => balance.nature === 'cash')
  const cashHeader = cashProof.opening
  if (cashBalance
    ? !cashHeader || cashHeader.openingId !== opening.openingId || cashHeader.referenceDate !== opening.referenceDate ||
      cashHeader.reviewVersion !== opening.reviewVersion || cashHeader.serverTimezone !== opening.serverTimezone ||
      cashHeader.openingCashAmountState !== cashBalance.amountState || cashHeader.openingCashBalanceCents !== BigInt(cashBalance.amountCents)
    : cashHeader !== null) return false

  const original = snapshot.openingOriginal
  return original !== null && (['receivable', 'payable'] as const).every((nature) => {
    const balance = persisted.balances.find((row) => row.nature === nature)
    return balance !== undefined && original[nature] === BigInt(balance.amountCents)
  })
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
      return mapSupabaseAnalyticsError({ message: error instanceof Error ? error.message : String(error), local: true })
    }
  }

  /**
   * Leitura em snapshot MVCC único (`public.query_opening_cash_position`) que revalida a
   * cobertura do razão até o corte junto com a soma estritamente posterior ao corte.
   */
  async function readOpeningCashPosition(
    companyId: string,
    positionDate: string,
  ): Promise<SourceResult<OpeningCashSingleSnapshotRead>> {
    const { data, error } = await client.rpc('query_opening_cash_position', {
      p_company_id: companyId,
      p_position_date: positionDate,
    })
    if (error) return mapSupabaseAnalyticsError(error)
    const parsed = parseOpeningCashPositionPayload(data)
    if (!parsed) {
      return { ok: false, code: 'unknown', message: 'Resposta de prova de caixa da abertura inválida.' }
    }
    return { ok: true, data: parsed }
  }

  async function readPositionComponents(companyId: string, positionDate: string): Promise<SourceResult<PositionComponentsRead>> {
    const { data, error } = await client.rpc(BI04_POSITION_COMPONENTS_RPC, {
      p_company_id: companyId,
      p_position_date: positionDate,
    })
    if (error) return mapSupabaseAnalyticsError(error)
    const parsed = parsePositionComponentsPayload(data)
    return parsed
      ? { ok: true, data: parsed }
      : { ok: false, code: 'unknown', message: 'Resposta dos componentes da posição empresarial inválida.' }
  }

  /**
   * Prova mensal gravada na abertura e estado vivo, em snapshot único
   * (`public.query_opening_monthly_history_evidence`). Resposta malformada é falha de leitura:
   * o diagnóstico degrada, nunca vira "íntegra".
   */
  async function readMonthlyHistoryEvidence(
    companyId: string,
  ): Promise<SourceResult<Bi04MonthlyHistoryEvidenceRead>> {
    const { data, error } = await client.rpc(BI04_MONTHLY_HISTORY_EVIDENCE_RPC, { p_company_id: companyId })
    if (error) return mapSupabaseAnalyticsError(error)
    const parsed = parseOpeningMonthlyHistoryEvidence(data)
    if (!parsed) {
      return { ok: false, code: 'unknown', message: 'Resposta da prova mensal da abertura inválida.' }
    }
    return { ok: true, data: parsed }
  }

  /**
   * Apuração mensal de vendas pré-corte (`public.query_opening_monthly_sales_values`). Resposta
   * malformada é falha de leitura: o cartão degrada, nunca vira valor.
   */
  async function readMonthlySalesValues(
    companyId: string,
    request: Bi04MonthlySalesValuesRequest,
  ): Promise<SourceResult<Bi04MonthlySalesValuesRead>> {
    const { data, error } = await client.rpc(BI04_MONTHLY_SALES_VALUES_RPC, {
      p_company_id: companyId,
      p_from_month: request.fromMonth,
      p_to_month: request.toMonth,
    })
    if (error) return mapSupabaseAnalyticsError(error)
    const parsed = parseOpeningMonthlySalesValues(data)
    if (!parsed) {
      return { ok: false, code: 'unknown', message: 'Resposta da apuração mensal de vendas inválida.' }
    }
    return { ok: true, data: parsed }
  }

  async function readConsolidated(companyId: string, start: string, end: string): Promise<SourceResult<LiveMonths>> {
    const { data, error } = await client.rpc('query_bi04_reconciled_months', {
      p_company_id: companyId, p_from_month: start + '-01', p_to_month: end + '-01',
    })
    if (error) return mapSupabaseAnalyticsError(error)
    const parsed = parseLiveMonths(data)
    return parsed
      ? { ok: true, data: parsed }
      : { ok: false, code: 'unknown', message: 'Resposta mensal do consolidado inválida.' }
  }

  async function readPrecutoffExpenses(
    companyId: string,
    range: Bi04ExpenseMonthRange,
  ): Promise<SourceResult<Bi04PrecutoffExpensesRead>> {
    const { data, error } = await client.rpc(BI04_PRE_CUTOFF_EXPENSES_RPC, {
      p_company_id: companyId,
      p_from_month: `${range.fromMonth}-01`,
      p_to_month: `${range.toMonth}-01`,
    })
    if (error) return mapSupabaseAnalyticsError(error)
    const parsed = parseBi04PrecutoffExpenses(data)
    return parsed
      ? { ok: true, data: parsed }
      : { ok: false, code: 'unknown', message: 'Resposta da conferência de despesas pré-corte inválida.' }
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
    async queryMonthlyProfit(requestedCompanyId: string, signal?: AbortSignal) {
      if (signal?.aborted) return CANCELLED
      const companyId = requestedCompanyId.trim()
      if (!companyId) {
        return { ok: false, code: 'validation', message: 'Selecione uma empresa válida para ler o lucro por mês.' }
      }
      const company = await readCompany(companyId)
      if (signal?.aborted) return CANCELLED
      if (!company.ok) return company
      const { businessDate } = resolveBusinessDateInTimezone(company.data.timezone, now())
      const window = monthlyProfitWindow(businessDate)
      try {
        // A abertura prova o corte. Sem ela não há o que somar, e o consolidado nem é consultado.
        const openingState = await opening.getOpeningState(companyId)
        if (signal?.aborted) return CANCELLED
        if (!openingState.ok) {
          return String(openingState.code) === 'session_expired'
            ? { ok: false, code: 'session_expired', message: SESSION_EXPIRED_MESSAGE }
            : { ok: false, code: 'unknown', message: 'Não foi possível consultar a abertura.' }
        }
        const persisted = openingState.data.persisted
        if (!persisted) return { ok: true, data: buildMonthlyProfit({ companyId, businessDate, persisted: null, liveMonths: null }) }
        if (persisted.receipt.companyId !== companyId) {
          return { ok: false, code: 'unknown', message: 'A abertura é de outra empresa. A leitura foi descartada.' }
        }
        // Uma só leitura do consolidado por carga.
        const live = await readConsolidated(companyId, window.fromMonth, window.toMonth)
        if (signal?.aborted) return CANCELLED
        if (!live.ok) return { ok: false, code: live.code as AnalyticsErrorCode, message: live.message }
        if (live.data.companyId !== companyId) {
          return { ok: false, code: 'unknown', message: 'A leitura é de outra empresa e foi descartada.' }
        }
        const read = buildMonthlyProfit({ companyId, businessDate, persisted, liveMonths: live.data })
        return read.status === 'unverified'
          ? { ok: false, code: 'unknown', message: 'Não foi possível conferir o histórico e o app na mesma leitura.' }
          : { ok: true, data: read }
      } catch (error) {
        return mapSupabaseAnalyticsError({ message: error instanceof Error ? error.message : String(error), local: true })
      }
    },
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
      const persistedOpening = openingState.status === 'loaded' ? openingState.data.persisted : null
      const hasOpening = persistedOpening !== null

      const reconciledScope = source === 'reconciled' && !hasRecordFilters(filters)
      const bi01Request =
        source === 'operational' || reconciledScope
          ? readMonthly('operational')
          : source === 'legacy' && !unsupportedLegacy
            ? readMonthly('legacy')
            : Promise.resolve(skipped<MonthlyAnalyticsResponse>('unsupported_filter_for_source'))

      const liveRequest = reconciledScope && hasOpening
        ? read(() => readConsolidated(companyId, startMonth, endMonth), (data) => data.companyId)
        : Promise.resolve(undefined)

      // Só na visão conciliada, sem filtros de registro e com abertura confirmada: nos demais modos
      // não há consulta nova. A associação à empresa, abertura e corte é conferida no domínio.
      const monthlyHistoryRequest =
        reconciledScope && hasOpening
          ? read(() => readMonthlyHistoryEvidence(companyId))
          : Promise.resolve(undefined)

      // Mesmo escopo da prova mensal. O recorte pedido só tem meses inteiros anteriores ao corte; a
      // associação à empresa, abertura, data e versão é conferida no domínio.
      const salesValuesRequest =
        reconciledScope && openingState.status === 'loaded' && openingState.data.persisted
          ? resolveBi04MonthlySalesValuesRequest(
              temporal.competencePeriod,
              openingState.data.persisted.referenceDate,
            )
          : null
      const monthlySalesValuesRequest: Promise<Bi04MonthlySalesValuesInput | undefined> = salesValuesRequest
        ? read(() => readMonthlySalesValues(companyId, salesValuesRequest)).then((evidence) => ({
            ...salesValuesRequest,
            evidence,
          }))
        : Promise.resolve(undefined)

      const precutoffExpensesRequest = reconciledScope && persistedOpening
        ? read(
            () => readPrecutoffExpenses(companyId, { fromMonth: startMonth, toMonth: endMonth }),
            (review) => review.companyId,
          ).then((review) => {
            if (review.status !== 'loaded') return review
            const { requested, opening: reviewedOpening } = review.data
            return requested.fromMonth === startMonth && requested.toMonth === endMonth &&
              reviewedOpening?.openingId === persistedOpening.openingId &&
              reviewedOpening.referenceDate === persistedOpening.referenceDate &&
              reviewedOpening.reviewVersion === persistedOpening.reviewVersion &&
              reviewedOpening.serverTimezone === persistedOpening.serverTimezone
              ? review
              : skipped<Bi04PrecutoffExpensesRead>('scope_mismatch')
          })
        : Promise.resolve(undefined)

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

      const positionSnapshotRequest =
        source !== 'legacy' && current && !hasRecordFilters(filters) && openingState.status === 'loaded'
          ? read(() => readPositionComponents(companyId, temporal.positionDate), (snapshot) =>
              [
                snapshot.companyId,
                snapshot.cashProof.companyId,
                snapshot.cashProof.opening?.companyId,
                snapshot.cashProof.attestedEvidence?.companyId,
              ].find((id) => id !== undefined && id !== companyId),
            ).then((input) => {
              if (input.status !== 'loaded') return undefined
              const { data } = input
              return data.positionDate === temporal.positionDate && data.cashProof.currentTimezone === temporal.timezone &&
                matchesPositionOpening(data, persistedOpening) ? data : undefined
            })
          : Promise.resolve(undefined)

      // Na v4, reaproveita o caixa da posição completa. Se indisponível, preserva a prova específica.
      // A abertura v3 mantém a sondagem de retroativos e o caixa parcial no cartão financeiro.
      const cutoffScope =
        source === 'legacy'
          ? null
          : resolveBi04PostCutoffCashScope({ persistedOpening, temporal, currentPosition: current })
      const useSingleSnapshotProof =
        Boolean(cutoffScope && persistedOpening && persistedOpening.cashCutoffEvidence)
      const openingCashProofRequest =
        useSingleSnapshotProof && persistedOpening
          ? positionSnapshotRequest.then((snapshot) => snapshot
              ? { status: 'loaded' as const, data: snapshot.cashProof }
              : read(
                  () => readOpeningCashPosition(companyId, temporal.positionDate),
                  (cashProof) => cashProof.companyId,
                ),
            )
          : Promise.resolve(undefined)
      const lateEntryRequest =
        cutoffScope && persistedOpening && !useSingleSnapshotProof
          ? read(
              () => findLateCashEntry(companyId, persistedOpening.referenceDate, persistedOpening.confirmedAt),
              (probe) => probe.companyId,
            )
          : Promise.resolve(undefined)
      const postCutoffWindow =
        cutoffScope?.kind === 'after_cutoff' && !useSingleSnapshotProof ? cutoffScope.window : null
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
        live,
        bi02,
        bi03,
        financeInput,
        salesPage,
        reservationsPage,
        alertsReport,
        alertsPage,
        postCutoffInput,
        lateEntryInput,
        openingCashProofInput,
        monthlyHistoryInput,
        monthlySalesValuesInput,
        precutoffExpenses,
        positionSnapshot,
      ] = await Promise.all([
        bi01Request,
        liveRequest,
        bi02Request,
        bi03Request,
        financeRequest,
        salesRequest,
        reservationsRequest,
        alertsReportRequest,
        alertsPageRequest,
        postCutoffRequest,
        lateEntryRequest,
        openingCashProofRequest,
        monthlyHistoryRequest,
        monthlySalesValuesRequest,
        precutoffExpensesRequest,
        positionSnapshotRequest,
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
            ...(openingCashProofInput ? { openingCashPositionProof: openingCashProofInput } : {}),
            ...(positionSnapshot ? { positionSnapshot } : {}),
            ...(monthlyHistoryInput ? { monthlyHistoryEvidence: monthlyHistoryInput } : {}),
            ...(monthlySalesValuesInput ? { monthlySalesValues: monthlySalesValuesInput } : {}),
            ...(precutoffExpenses ? { precutoffExpenses } : {}),
            liveMonths: live?.status === 'loaded' ? live.data : undefined,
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
