import type { SupabaseClient } from '@supabase/supabase-js'
import type { AggregateMoneyCents, ItemOperationalStatus } from '../domain/contracts'
import { monetaryCoverageFromTotals, validateCategoryAgingPolicy } from './domain'
import {
  AGING_BAND_LABELS,
  AGING_BAND_ORDER,
  ALERT_PAGE_SIZE,
  ALT01_CONTRACT_VERSION,
  MAX_ALERT_PAGE_SIZE,
  StockAlertValidationError,
  type AgingBand,
  type AgingBandReportRow,
  type AlertableAgingBand,
  type CategoryAgingPolicyRecord,
  type CategoryAgingReportRow,
  type CategoryPolicyChangeResult,
  type DeleteCategoryAgingPolicyInput,
  type EvaluateStockAlertsOnOpenInput,
  type EvaluateStockAlertsOnOpenResult,
  type MarkStockAlertReadInput,
  type MonetaryCoverageAggregate,
  type ResolvedCategoryAgingPolicy,
  type ResolveStockAlertInput,
  type SnoozeStockAlertInput,
  type StockAgingAgeState,
  type StockAgingReport,
  type StockAgingReportQuery,
  type StockAlertListCounts,
  type StockAlertListItem,
  type StockAlertListPage,
  type StockAlertListQuery,
  type StockAlertPolicySnapshot,
  type StockAlertResolutionReason,
  type StockAlertResult,
  type StockAlertServiceErrorCode,
  type StockAlertStatus,
  type StockAlertSuspensionReason,
  type StockAlertsService,
  type StockCapitalBucketSummary,
  type UpsertCategoryAgingPolicyInput,
} from './types'

type JsonRecord = Record<string, unknown>

interface SupabaseErrorLike {
  readonly code?: string | null
  readonly message?: string | null
  readonly details?: string | null
}

const DECIMAL_INT_REGEX = /^\d+$/
const ISO_DATE_PREFIX_REGEX = /^\d{4}-\d{2}-\d{2}/
const ALERTABLE_BANDS: readonly AlertableAgingBand[] = ['attention', 'stalled', 'critical']
const ALL_STATUSES: readonly ItemOperationalStatus[] = [
  'pending_inspection',
  'available',
  'reserved',
  'in_maintenance',
  'in_testing',
  'sold',
  'returned_for_inspection',
  'traded',
  'discarded',
  'own_use',
]
const ALERT_STATUSES: readonly StockAlertStatus[] = ['unread', 'read', 'snoozed', 'resolved']
const RESOLUTION_REASONS: readonly StockAlertResolutionReason[] = [
  'sold',
  'traded_out',
  'discarded',
  'own_use',
  'manual',
  'superseded_by_higher_band',
  'superseded_by_new_cycle',
  'superseded_by_policy_change',
  'reclassified_healthy',
]

class PayloadError extends Error {}

function fail(message: string): never {
  throw new PayloadError(`Resposta de alertas inválida: ${message}`)
}

function asRecord(value: unknown, label: string): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`${label} deveria ser um objeto.`)
  }
  return value as JsonRecord
}

function asString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    fail(`${label} deveria ser texto não vazio.`)
  }
  return value
}

function asNullableString(value: unknown, label: string): string | null {
  if (value === null || value === undefined) {
    return null
  }
  return asString(value, label)
}

function asDateString(value: unknown, label: string): string {
  const text = asString(value, label)
  if (!ISO_DATE_PREFIX_REGEX.test(text)) {
    fail(`${label} deveria ser uma data ISO.`)
  }
  return text.slice(0, 10)
}

function asNullableDateString(value: unknown, label: string): string | null {
  return value === null || value === undefined ? null : asDateString(value, label)
}

function asInteger(value: unknown, label: string, min = 0): number {
  const parsed = typeof value === 'string' && DECIMAL_INT_REGEX.test(value) ? Number(value) : value
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < min) {
    fail(`${label} deveria ser inteiro seguro >= ${min}.`)
  }
  return parsed
}

function asBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    fail(`${label} deveria ser booleano.`)
  }
  return value
}

function asOneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    fail(`${label} possui valor desconhecido.`)
  }
  return value as T
}

function asNullableBigint(value: unknown, label: string): AggregateMoneyCents | null {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value)
  }
  if (typeof value === 'string' && DECIMAL_INT_REGEX.test(value)) {
    return BigInt(value)
  }
  return fail(`${label} deveria ser centavos exatos não negativos.`)
}

function normalizePolicySnapshot(raw: unknown): StockAlertPolicySnapshot {
  const record = asRecord(raw, 'policy_snapshot')
  const thresholds = asRecord(record.thresholds, 'policy_snapshot.thresholds')
  return {
    policySource: asOneOf(record.policy_source, ['category', 'default'] as const, 'policy_source'),
    matchedCategory: asNullableString(record.matched_category, 'matched_category'),
    thresholds: {
      attentionMinDays: asInteger(thresholds.attention_min_days, 'attention_min_days', 1),
      stalledMinDays: asInteger(thresholds.stalled_min_days, 'stalled_min_days', 1),
      criticalMinDays: asInteger(thresholds.critical_min_days, 'critical_min_days', 1),
    },
    alertOnReserved: asBoolean(record.alert_on_reserved, 'alert_on_reserved'),
    alertOnInMaintenance: asBoolean(record.alert_on_in_maintenance, 'alert_on_in_maintenance'),
  }
}

export function normalizeStockAlertListItem(raw: unknown): StockAlertListItem {
  const row = asRecord(raw, 'alerta')
  const skipped = row.skipped_lower_bands
  if (!Array.isArray(skipped)) {
    fail('skipped_lower_bands deveria ser lista.')
  }
  const suspension = row.suspension_reason
  const resolutionReason = row.resolution_reason
  const status = asOneOf(row.status, ALERT_STATUSES, 'status')
  const suspensionReason: StockAlertSuspensionReason | null =
    suspension === null || suspension === undefined
      ? null
      : asOneOf(suspension, ['reserved', 'in_maintenance'] as const, 'suspension_reason')

  return {
    id: asString(row.id, 'id'),
    companyId: asString(row.company_id, 'company_id'),
    itemId: asString(row.item_id, 'item_id'),
    itemSku: asString(row.item_sku, 'item_sku'),
    itemTitle: asString(row.item_title, 'item_title'),
    itemCategory: asString(row.item_category, 'item_category'),
    cycleNumber: asInteger(row.cycle_number, 'cycle_number', 1),
    band: asOneOf(row.band, ALERTABLE_BANDS, 'band'),
    deduplicationKey: asString(row.deduplication_key, 'deduplication_key'),
    status,
    triggeredAt: asString(row.triggered_at, 'triggered_at'),
    triggeredBusinessDate: asDateString(row.triggered_business_date, 'triggered_business_date'),
    triggeredAgeDays: asInteger(row.triggered_age_days, 'triggered_age_days'),
    skippedLowerBands: skipped.map((band) => asOneOf(band, ALERTABLE_BANDS, 'skipped_lower_bands')),
    policySnapshot: normalizePolicySnapshot(row.policy_snapshot),
    readAt: asNullableString(row.read_at, 'read_at'),
    snoozedAt: asNullableString(row.snoozed_at, 'snoozed_at'),
    snoozedUntilBusinessDate: asNullableDateString(
      row.snoozed_until_business_date,
      'snoozed_until_business_date',
    ),
    snoozeCount: asInteger(row.snooze_count, 'snooze_count'),
    resolvedAt: asNullableString(row.resolved_at, 'resolved_at'),
    resolvedBusinessDate: asNullableDateString(row.resolved_business_date, 'resolved_business_date'),
    resolutionReason:
      resolutionReason === null || resolutionReason === undefined
        ? null
        : asOneOf(resolutionReason, RESOLUTION_REASONS, 'resolution_reason'),
    resolutionNote: asNullableString(row.resolution_note, 'resolution_note'),
    version: asInteger(row.version, 'version', 1),
    itemOperationalStatus: asOneOf(row.item_operational_status, ALL_STATUSES, 'item_operational_status'),
    suspensionReason,
    isActionable: asBoolean(row.is_actionable, 'is_actionable'),
  }
}

export function normalizeEvaluationPayload(raw: unknown): EvaluateStockAlertsOnOpenResult {
  const row = asRecord(raw, 'avaliação')
  return {
    companyId: asString(row.company_id, 'company_id'),
    timezone: asString(row.timezone, 'timezone'),
    businessDate: asDateString(row.business_date, 'business_date'),
    evaluatedAt: asString(row.evaluated_at, 'evaluated_at'),
    trigger: asOneOf(row.trigger, ['app_open', 'manual_refresh', 'policy_change'] as const, 'trigger'),
    evaluationCount: asInteger(row.evaluation_count, 'evaluation_count', 1),
    createdCount: asInteger(row.created_count, 'created_count'),
    resolvedCount: asInteger(row.resolved_count, 'resolved_count'),
    reopenedCount: asInteger(row.reopened_count, 'reopened_count'),
    actionableCount: asInteger(row.actionable_count, 'actionable_count'),
    unreadCount: asInteger(row.unread_count, 'unread_count'),
    suspendedCount: asInteger(row.suspended_count, 'suspended_count'),
  }
}

function normalizeCounts(raw: unknown): StockAlertListCounts {
  const row = asRecord(raw, 'counts')
  const byBand = asRecord(row.actionable_by_band, 'actionable_by_band')
  return {
    actionableCount: asInteger(row.actionable_count, 'actionable_count'),
    unreadCount: asInteger(row.unread_count, 'unread_count'),
    snoozedCount: asInteger(row.snoozed_count, 'snoozed_count'),
    suspendedCount: asInteger(row.suspended_count, 'suspended_count'),
    resolvedCount: asInteger(row.resolved_count, 'resolved_count'),
    totalCount: asInteger(row.total_count, 'total_count'),
    actionableByBand: {
      attention: asInteger(byBand.attention, 'actionable_by_band.attention'),
      stalled: asInteger(byBand.stalled, 'actionable_by_band.stalled'),
      critical: asInteger(byBand.critical, 'actionable_by_band.critical'),
    },
  }
}

export function normalizeStockAlertListPage(raw: unknown): StockAlertListPage {
  const row = asRecord(raw, 'lista')
  const items = row.items
  if (!Array.isArray(items)) {
    fail('items deveria ser lista.')
  }
  const total = asInteger(row.total, 'total')
  const limit = asInteger(row.limit, 'limit', 1)
  const offset = asInteger(row.offset, 'offset')
  return {
    items: items.map(normalizeStockAlertListItem),
    total,
    counts: normalizeCounts(row.counts),
    businessDate: asDateString(row.business_date, 'business_date'),
    timezone: asString(row.timezone, 'timezone'),
    page: Math.floor(offset / limit) + 1,
    limit,
    pageCount: Math.max(1, Math.ceil(total / limit)),
  }
}

export function normalizeCategoryPolicyRecord(raw: unknown): CategoryAgingPolicyRecord {
  const row = asRecord(raw, 'política')
  return {
    id: asString(row.id, 'id'),
    companyId: asString(row.company_id, 'company_id'),
    category: asString(row.category, 'category'),
    thresholds: {
      attentionMinDays: asInteger(row.attention_min_days, 'attention_min_days', 1),
      stalledMinDays: asInteger(row.stalled_min_days, 'stalled_min_days', 1),
      criticalMinDays: asInteger(row.critical_min_days, 'critical_min_days', 1),
    },
    alertOnReserved: asBoolean(row.alert_on_reserved, 'alert_on_reserved'),
    alertOnInMaintenance: asBoolean(row.alert_on_in_maintenance, 'alert_on_in_maintenance'),
    version: asInteger(row.version, 'version', 1),
    updatedAt: asString(row.updated_at, 'updated_at'),
    updatedByUserId: asNullableString(row.updated_by, 'updated_by'),
  }
}

function normalizeResolvedPolicy(raw: unknown, categoryKey: string): ResolvedCategoryAgingPolicy {
  const snapshot = normalizePolicySnapshot(raw)
  return {
    categoryNormalized: categoryKey,
    matchedCategory: snapshot.matchedCategory,
    policySource: snapshot.policySource,
    thresholds: snapshot.thresholds,
    alertOnReserved: snapshot.alertOnReserved,
    alertOnInMaintenance: snapshot.alertOnInMaintenance,
  }
}

function emptyCoverage(): MonetaryCoverageAggregate {
  return monetaryCoverageFromTotals({
    itemCount: 0,
    knownItemCount: 0,
    declaredZeroItemCount: 0,
    knownSubtotalCents: null,
  })
}

function normalizeCoverage(raw: unknown, itemCount: number, label: string): MonetaryCoverageAggregate {
  const row = asRecord(raw, label)
  return monetaryCoverageFromTotals({
    itemCount,
    knownItemCount: asInteger(row.known_item_count, `${label}.known_item_count`),
    declaredZeroItemCount: asInteger(row.declared_zero_item_count, `${label}.declared_zero_item_count`),
    knownSubtotalCents: asNullableBigint(row.known_subtotal_cents, `${label}.known_subtotal_cents`),
  })
}

function emptyStatusCounts(): Record<ItemOperationalStatus, number> {
  return {
    pending_inspection: 0,
    available: 0,
    reserved: 0,
    in_maintenance: 0,
    in_testing: 0,
    sold: 0,
    returned_for_inspection: 0,
    traded: 0,
    discarded: 0,
    own_use: 0,
  }
}

function emptyBucket(): StockCapitalBucketSummary {
  return {
    itemCount: 0,
    costCapital: emptyCoverage(),
    estimatedSaleValue: emptyCoverage(),
    countsByStatus: emptyStatusCounts(),
  }
}

function normalizeBucket(raw: unknown, label: string): StockCapitalBucketSummary {
  if (raw === undefined || raw === null) {
    return emptyBucket()
  }
  const row = asRecord(raw, label)
  const itemCount = asInteger(row.item_count, `${label}.item_count`)
  const statusRow = asRecord(row.counts_by_status, `${label}.counts_by_status`)
  const countsByStatus = emptyStatusCounts()
  for (const status of ALL_STATUSES) {
    if (statusRow[status] !== undefined) {
      countsByStatus[status] = asInteger(statusRow[status], `${label}.counts_by_status.${status}`)
    }
  }
  return {
    itemCount,
    costCapital: normalizeCoverage(row.cost, itemCount, `${label}.cost`),
    estimatedSaleValue: normalizeCoverage(row.sale_value, itemCount, `${label}.sale_value`),
    countsByStatus,
  }
}

const UNAVAILABLE_REASON_KEYS: readonly Exclude<StockAgingAgeState, 'known'>[] = [
  'no_entry_date',
  'invalid_entry_date',
  'future_entry_date',
  'exit_not_recorded',
  'invalid_exit_date',
  'future_exit_date',
]

export function normalizeStockAgingReportPayload(raw: unknown): StockAgingReport {
  const row = asRecord(raw, 'relatório')
  const buckets = asRecord(row.buckets, 'buckets')

  const byBand: AgingBandReportRow[] = AGING_BAND_ORDER.map((band: AgingBand) => ({
    band,
    label: AGING_BAND_LABELS[band],
    ...normalizeBucket(buckets[`band:${band}`], `band:${band}`),
  }))

  const unavailableRaw = buckets.unavailable_age
  const countsByReason = Object.fromEntries(UNAVAILABLE_REASON_KEYS.map((key) => [key, 0])) as Record<
    Exclude<StockAgingAgeState, 'known'>,
    number
  >
  if (unavailableRaw !== undefined && unavailableRaw !== null) {
    const reasons = asRecord(asRecord(unavailableRaw, 'unavailable_age').unavailable_reasons, 'reasons')
    for (const key of UNAVAILABLE_REASON_KEYS) {
      if (reasons[key] !== undefined) {
        countsByReason[key] = asInteger(reasons[key], `unavailable_reasons.${key}`)
      }
    }
  }

  const byCategory: CategoryAgingReportRow[] = Object.entries(buckets)
    .filter(([key]) => key.startsWith('category:'))
    .map(([key, value]) => {
      const bucket = asRecord(value, key)
      const categoryKey = key.slice('category:'.length)
      const bandCounts = asRecord(bucket.counts_by_band, `${key}.counts_by_band`)
      return {
        category: asString(bucket.category, `${key}.category`),
        policy: normalizeResolvedPolicy(bucket.policy, categoryKey),
        ...normalizeBucket(value, key),
        countsByBand: {
          healthy: asInteger(bandCounts.healthy, 'healthy'),
          attention: asInteger(bandCounts.attention, 'attention'),
          stalled: asInteger(bandCounts.stalled, 'stalled'),
          critical: asInteger(bandCounts.critical, 'critical'),
        },
        ageUnavailableCount: asInteger(bucket.age_unavailable_count, `${key}.age_unavailable_count`),
        suspendedActionableCount: asInteger(bucket.suspended_count, `${key}.suspended_count`),
      }
    })
    .sort((a, b) => a.category.localeCompare(b.category, 'pt-BR'))

  return {
    contractVersion: ALT01_CONTRACT_VERSION,
    companyId: asString(row.company_id, 'company_id'),
    timezone: asString(row.timezone, 'timezone'),
    businessDate: asDateString(row.business_date, 'business_date'),
    evaluatedAt: asString(row.evaluated_at, 'evaluated_at'),
    allPhysical: normalizeBucket(buckets.all_physical, 'all_physical'),
    attentionOrOlder: normalizeBucket(buckets.attention_or_older, 'attention_or_older'),
    stalledOrCritical: normalizeBucket(buckets.stalled_or_critical, 'stalled_or_critical'),
    criticalOnly: normalizeBucket(buckets.critical_only, 'critical_only'),
    suspendedByStatus: normalizeBucket(buckets.suspended_by_status, 'suspended_by_status'),
    unavailableAge: { ...normalizeBucket(unavailableRaw, 'unavailable_age'), countsByReason },
    byBand,
    byCategory,
  }
}

function extractCurrentVersion(details?: string | null): number | undefined {
  const match = /current_version=(\d+)/.exec(details ?? '')
  if (!match) {
    return undefined
  }
  const parsed = Number(match[1])
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

export function mapSupabaseStockAlertError(
  error: SupabaseErrorLike,
  fallbackMessage = 'Não foi possível concluir a operação de alertas.',
): Extract<StockAlertResult<never>, { ok: false }> {
  const code = (error.code ?? '').toUpperCase()
  const message = (error.message ?? '').toLowerCase()

  if (
    code === 'PGRST301' ||
    code === 'PGRST302' ||
    code === 'PGRST303' ||
    message.includes('jwt expired') ||
    message.includes('invalid jwt')
  ) {
    return { ok: false, code: 'session_expired', message: 'Sua sessão expirou. Entre novamente para continuar.' }
  }
  if (code === '42501') {
    return {
      ok: false,
      code: 'forbidden',
      message: 'Sua conta não tem permissão ativa para consultar ou alterar alertas desta empresa.',
    }
  }
  if (code === 'P0420') {
    return { ok: false, code: 'not_found', message: 'Aviso ou política não encontrada nesta empresa.' }
  }
  if (code === 'P0421') {
    return {
      ok: false,
      code: 'already_resolved',
      message: 'Este aviso já foi resolvido e seu histórico não pode ser alterado.',
    }
  }
  if (code === 'P0411' || message.includes('version_conflict')) {
    const currentVersion = extractCurrentVersion(error.details)
    return {
      ok: false,
      code: 'version_conflict',
      ...(currentVersion !== undefined ? { currentVersion } : {}),
      message: 'A política foi alterada em outra operação. Recarregue antes de salvar.',
    }
  }
  if (code === '22023' || code === '22000') {
    return { ok: false, code: 'validation', message: 'Dados inválidos para a operação de alertas.' }
  }
  if (code === '23505' || code === '40001' || code === '40P01') {
    return { ok: false, code: 'conflict', message: 'Outra operação alterou os alertas ao mesmo tempo. Tente novamente.' }
  }
  return { ok: false, code: 'unknown', message: fallbackMessage }
}

function networkFailure(): StockAlertResult<never> {
  return { ok: false, code: 'network', message: 'Não foi possível falar com o servidor. Verifique a conexão.' }
}

function malformedFailure(error: unknown): StockAlertResult<never> {
  if (error instanceof PayloadError || error instanceof StockAlertValidationError) {
    return { ok: false, code: 'unknown', message: error.message }
  }
  return networkFailure()
}

function requireCompanyId(companyId: string): string | null {
  const trimmed = companyId?.trim()
  return trimmed ? trimmed : null
}

const MISSING_COMPANY: StockAlertResult<never> = {
  ok: false,
  code: 'validation',
  message: 'Empresa não informada.',
}

function resolveListWindow(query: StockAlertListQuery): { limit: number; offset: number } | null {
  const limit = query.limit ?? ALERT_PAGE_SIZE
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_ALERT_PAGE_SIZE) {
    return null
  }
  if (!Number.isSafeInteger(query.page) || query.page < 1) {
    return null
  }
  return { limit, offset: (query.page - 1) * limit }
}

export function createSupabaseStockAlertsService(client: SupabaseClient): StockAlertsService {
  async function call<T>(
    fn: string,
    args: Record<string, unknown>,
    normalize: (raw: unknown) => T,
  ): Promise<StockAlertResult<T>> {
    try {
      const { data, error } = await client.rpc(fn, args)
      if (error) {
        return mapSupabaseStockAlertError(error)
      }
      return { ok: true, data: normalize(data) }
    } catch (error) {
      return malformedFailure(error)
    }
  }

  function transitionItem(raw: unknown): StockAlertListItem {
    return normalizeStockAlertListItem(asRecord(raw, 'transição').alert)
  }

  return {
    async evaluateOnAppOpen(input: EvaluateStockAlertsOnOpenInput) {
      const companyId = requireCompanyId(input.companyId)
      if (!companyId) return MISSING_COMPANY
      return call(
        'evaluate_stock_aging_alerts',
        { p_company_id: companyId, p_trigger: input.trigger },
        normalizeEvaluationPayload,
      )
    },

    async listAlerts(companyId: string, query: StockAlertListQuery) {
      const id = requireCompanyId(companyId)
      if (!id) return MISSING_COMPANY
      const window = resolveListWindow(query)
      if (!window) {
        return { ok: false, code: 'validation', message: 'Página ou limite inválido.' } as const
      }
      return call(
        'list_stock_aging_alerts',
        {
          p_company_id: id,
          p_status: query.status,
          p_band: query.band,
          p_category: query.category?.trim() || null,
          p_limit: window.limit,
          p_offset: window.offset,
        },
        normalizeStockAlertListPage,
      )
    },

    async getAgingReport(companyId: string, query?: StockAgingReportQuery) {
      const id = requireCompanyId(companyId)
      if (!id) return MISSING_COMPANY
      return call(
        'query_stock_aging_report',
        { p_company_id: id, p_category: query?.category?.trim() || null },
        normalizeStockAgingReportPayload,
      )
    },

    async listCategoryPolicies(companyId: string) {
      const id = requireCompanyId(companyId)
      if (!id) return MISSING_COMPANY
      return call('list_stock_aging_category_policies', { p_company_id: id }, (raw) => {
        if (!Array.isArray(raw)) {
          fail('políticas deveria ser lista.')
        }
        return raw.map(normalizeCategoryPolicyRecord)
      })
    },

    async upsertCategoryPolicy(
      input: UpsertCategoryAgingPolicyInput,
    ): Promise<StockAlertResult<CategoryPolicyChangeResult>> {
      const id = requireCompanyId(input.companyId)
      if (!id) return MISSING_COMPANY
      let validated
      try {
        validated = validateCategoryAgingPolicy({
          category: input.category,
          thresholds: input.thresholds,
          alertOnReserved: input.alertOnReserved,
          alertOnInMaintenance: input.alertOnInMaintenance,
        })
      } catch (error) {
        if (error instanceof StockAlertValidationError) {
          return { ok: false, code: 'validation', message: error.message }
        }
        throw error
      }
      return call(
        'upsert_stock_aging_category_policy',
        {
          p_company_id: id,
          p_category: validated.category,
          p_attention_min_days: validated.thresholds.attentionMinDays,
          p_stalled_min_days: validated.thresholds.stalledMinDays,
          p_critical_min_days: validated.thresholds.criticalMinDays,
          p_alert_on_reserved: validated.alertOnReserved,
          p_alert_on_in_maintenance: validated.alertOnInMaintenance,
          p_expected_version: input.expectedVersion ?? null,
        },
        (raw) => {
          const row = asRecord(raw, 'política')
          return {
            policy: normalizeCategoryPolicyRecord(row.policy),
            evaluation: normalizeEvaluationPayload(row.evaluation),
          }
        },
      )
    },

    async deleteCategoryPolicy(input: DeleteCategoryAgingPolicyInput) {
      const id = requireCompanyId(input.companyId)
      if (!id) return MISSING_COMPANY
      return call(
        'delete_stock_aging_category_policy',
        { p_company_id: id, p_category: input.category, p_expected_version: input.expectedVersion },
        (raw) => {
          const row = asRecord(raw, 'remoção')
          return {
            deletedCategory: asString(row.deleted_category, 'deleted_category'),
            evaluation: normalizeEvaluationPayload(row.evaluation),
          }
        },
      )
    },

    async markAlertRead(input: MarkStockAlertReadInput) {
      const id = requireCompanyId(input.companyId)
      if (!id) return MISSING_COMPANY
      return call('mark_stock_alert_read', { p_company_id: id, p_alert_id: input.alertId }, transitionItem)
    },

    async snoozeAlert(input: SnoozeStockAlertInput) {
      const id = requireCompanyId(input.companyId)
      if (!id) return MISSING_COMPANY
      return call(
        'snooze_stock_alert',
        { p_company_id: id, p_alert_id: input.alertId, p_snoozed_until: input.snoozedUntilBusinessDate },
        transitionItem,
      )
    },

    async resolveAlert(input: ResolveStockAlertInput) {
      const id = requireCompanyId(input.companyId)
      if (!id) return MISSING_COMPANY
      return call(
        'resolve_stock_alert',
        { p_company_id: id, p_alert_id: input.alertId, p_note: input.note?.trim() || null },
        transitionItem,
      )
    },
  }
}

export type { StockAlertServiceErrorCode }
