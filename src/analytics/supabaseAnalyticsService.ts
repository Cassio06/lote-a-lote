import { parseOpeningEffects } from './openingEffects'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  parseLegacyBusinessDate,
  parseMoneyCents,
  parseOptionalMoneyCents,
  type AggregateMoneyCents,
  type CurrencyCode,
  type ItemCondition,
  type LegacyDatePrecision,
} from '../domain/contracts'
import type {
  CashEntryDirection,
  CashEntryOrigin,
  ReconciliationStatus,
} from '../domain/finance'
import type {
  SaleAdjustmentCostCompleteness,
  SaleAdjustmentKind,
  SaleChannel,
  SaleChargeKind,
  SaleLineCostOrigin,
  SaleLineCostState,
} from '../domain/sales'
import {
  AnalyticsQueryValidationError,
  buildLegacyMonthlyAnalytics,
  buildOperationalMonthlyAnalytics,
  buildReconciledAnalyticsUnavailable,
  formatCompetenceMonthKey,
  parseCompetenceMonthKey,
  validateMonthlyAnalyticsQuery,
} from './domain'
import {
  BI01_CLOSING_COMMAND_TYPE,
  BI01_CLOSING_CONTRACT_VERSION,
  type AnalyticsErrorCode,
  type AnalyticsResult,
  type AnalyticsService,
  type CompetenceMonthKey,
  type ConcreteAnalyticsDataSource,
  type ConfirmPeriodClosingInput,
  type ConfirmPeriodClosingReceipt,
  type DeclaredPeriodCoverage,
  type ExplicitPeriodClosingState,
  type GeneralExpensesPolicyVersion,
  type LegacyAnalyticsDataset,
  type LegacyMonthlyExpenseRecord,
  type LegacyMonthlySaleRecord,
  type ListPeriodClosingsQuery,
  type MonthlyAnalyticsQuery,
  type MonthlyAnalyticsResponse,
  type OperationalAnalyticsDataset,
  type OperationalCashEntryRecord,
  type OperationalChargeRecoveryRecord,
  type OperationalDisposalRecord,
  type OperationalGeneralExpenseReferenceRecord,
  type OperationalSaleAdjustmentLineRecord,
  type OperationalSaleAdjustmentRecord,
  type OperationalSaleUnitRecord,
  type PeriodClosingBlockingReason,
  type PeriodClosingCommandAbandonment,
  type PeriodClosingCommandReconciliation,
  type PeriodClosingHistoryEntry,
  type PeriodClosingHistoryValidationStatus,
  type PeriodClosingInvalidationReason,
  type PeriodClosingReview,
  type ClosingChecklistItem,
  type PeriodClosingService,
  type PeriodClosingStatus,
  type PeriodClosingValidationStatus,
  type ReviewPeriodClosingInput,
} from './types'

export interface SupabaseErrorLike {
  readonly code?: string
  readonly message?: string
  readonly details?: string
  /** Erro lançado pelo próprio app ao ler a resposta: a mensagem já está em português. */
  readonly local?: boolean
}

export interface RawOperationalSaleUnitRow {
  readonly sale_id: string
  readonly sale_line_id: string
  readonly item_id: string
  readonly sku: string
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  readonly item_cycle_number: number | string
  readonly delivery_date: string
  readonly competence_year: number | string
  readonly competence_month: number | string
  readonly sales_channel: SaleChannel | null
  readonly origin_acquisition_id: string | null
  readonly origin_acquisition_title: string | null
  readonly origin_acquisition_competence_date: string | null
  readonly origin_exchange_id: string | null
  readonly gross_amount_cents: number | string
  readonly discount_amount_cents: number | string
  readonly charged_amount_cents: number | string
  readonly fee_amount_cents: number | string
  readonly seller_freight_amount_cents: number | string
  readonly net_revenue_amount_cents: number | string
  readonly cost_state: SaleLineCostState
  readonly cost_origin: SaleLineCostOrigin
  readonly allocated_cost_cents: number | string | null
  readonly direct_cost_cents: number | string
  readonly total_cost_cents: number | string | null
  readonly profit_cents: number | string | null
}

export interface RawOperationalAdjustmentLineRow {
  readonly sale_line_id: string
  readonly item_id: string
  readonly origin_acquisition_id: string | null
  readonly physical_return: boolean
  readonly revenue_adjustment_cents: number | string
  readonly reintegrated_cost_cents: number | string | null
  readonly profit_impact_cents: number | string | null
}

export interface RawOperationalAdjustmentRow {
  readonly adjustment_id: string
  readonly sale_id: string
  readonly adjustment_kind: SaleAdjustmentKind
  readonly effective_date: string
  readonly competence_year: number | string
  readonly competence_month: number | string
  readonly revenue_adjustment_cents: number | string
  readonly cancelled_receivable_cents: number | string
  readonly cost_completeness: SaleAdjustmentCostCompleteness
  readonly reintegrated_cost_cents: number | string | null
  readonly profit_impact_cents: number | string | null
  readonly reason: string
  readonly lines?: readonly RawOperationalAdjustmentLineRow[]
}

interface RawOperationalChargeRecoveryRow {
  readonly recovery_id: string
  readonly sale_id: string
  readonly charge_id: string
  readonly charge_kind: SaleChargeKind
  readonly origin_acquisition_id?: string | null
  readonly effective_date: string
  readonly competence_year: number | string
  readonly competence_month: number | string
  readonly amount_cents: number | string
  readonly reason: string
  readonly credit_reference: string | null
}

interface RawOperationalDisposalRow {
  readonly event_id: string
  readonly item_id: string
  readonly sku: string
  readonly title: string
  readonly category?: string | null
  readonly condition?: ItemCondition | null
  readonly cycle_number: number | string
  readonly origin_acquisition_id: string | null
  readonly disposal_date: string
  readonly competence_year: number | string
  readonly competence_month: number | string
  readonly cost_state: 'known' | 'unknown'
  readonly managerial_loss_cents: number | string | null
  readonly cash_impact_cents: number | string
  readonly reason: string
}

interface RawOperationalCashEntryRow {
  readonly cash_entry_id: string
  readonly effective_date: string
  readonly direction: CashEntryDirection
  readonly origin: CashEntryOrigin
  readonly amount_cents: number | string
  readonly reconciliation_status?: ReconciliationStatus
  readonly origin_acquisition_id: string | null
  readonly origin_reservation_id: string | null
  readonly origin_sale_id: string | null
  readonly origin_exchange_id: string | null
  readonly origin_item_id: string | null
  readonly obligation_id: string | null
  readonly sale_receipt_id: string | null
  readonly sale_refund_id: string | null
  readonly sale_charge_settlement_id: string | null
  readonly sale_charge_recovery_id: string | null
  readonly reservation_payment_id: string | null
  readonly reservation_refund_id: string | null
  readonly exchange_boot_settlement_id: string | null
}

interface RawGeneralExpenseReferenceRow {
  readonly obligation_id: string
  readonly competence_date: string
  readonly competence_year: number | string
  readonly competence_month: number | string
  readonly amount_cents: number | string
  readonly description: string
}

interface RawPeriodClosingStateRow {
  readonly closing_id?: string | null
  readonly closing_sequence?: number | string | null
  readonly closing_history_count?: number | string | null
  readonly competence_year: number | string
  readonly competence_month: number | string
  readonly source: ConcreteAnalyticsDataSource
  readonly validation_status?: PeriodClosingValidationStatus
  readonly invalidation_reasons?: readonly PeriodClosingInvalidationReason[]
  readonly closing_status: PeriodClosingStatus
  readonly declared_coverage: DeclaredPeriodCoverage
  readonly closed_at: string | null
  readonly last_closed_at?: string | null
  readonly closed_by?: string | null
  readonly zero_activity_verified: boolean
  readonly recorded_zero_activity_verified?: boolean
  readonly empty_activity_set_verified?: boolean
  readonly general_expenses_coverage_attested?: boolean
  readonly recorded_general_expenses_coverage_attested?: boolean
  readonly general_expenses_policy_version?: GeneralExpensesPolicyVersion
  readonly activity_fingerprint?: string | null
  readonly current_activity_fingerprint?: string | null
  readonly general_expenses_fingerprint?: string | null
  readonly current_general_expenses_fingerprint?: string | null
  readonly evidence_fingerprint?: string | null
  readonly current_evidence_fingerprint?: string | null
  readonly company_timezone?: string | null
  readonly business_date_at_closing?: string | null
  readonly recorded_realized_profit_cents?: string | number | null
  readonly recorded_general_expenses_total_cents?: string | number | null
  readonly recorded_result_after_general_expenses_cents?: string | number | null
  readonly note?: string | null
}

interface RawOperationalDatasetPayload {
  readonly company_id: string
  readonly business_date: string
  readonly timezone: string
  readonly currency_code?: CurrencyCode
  readonly sale_units?: readonly RawOperationalSaleUnitRow[]
  readonly adjustments?: readonly RawOperationalAdjustmentRow[]
  readonly charge_recoveries?: readonly RawOperationalChargeRecoveryRow[]
  readonly disposals?: readonly RawOperationalDisposalRow[]
  readonly cash_entries?: readonly RawOperationalCashEntryRow[] | null
  readonly opening_effects?: Record<string, unknown> | null
  readonly general_expenses_reference?: readonly RawGeneralExpenseReferenceRow[]
  readonly period_closings?: readonly (RawPeriodClosingStateRow | ExplicitPeriodClosingState)[]
}

export interface RawLegacySaleRow {
  readonly legacy_record_id: string
  readonly batch_id: string
  readonly canonical_origin_key: string
  readonly file_name: string
  readonly sheet_name: string
  readonly sheet_index: number | string
  readonly row_number: number | string
  readonly content_sha256: string
  readonly product_name: string
  readonly normalized_product_name: string
  readonly date_precision: LegacyDatePrecision
  readonly business_date: string | null
  readonly competence_year: number | string | null
  readonly competence_month: number | string | null
  readonly quantity: number | string
  readonly unit_cost_cents: number | string | null
  readonly unit_sale_price_cents: number | string | null
  readonly total_cost_cents: number | string | null
  readonly total_revenue_cents: number | string | null
  readonly unit_cost_zero_confirmed: boolean
  readonly unit_sale_price_zero_confirmed: boolean
}

interface RawLegacyExpenseRow {
  readonly legacy_expense_id: string
  readonly batch_id: string
  readonly canonical_origin_key: string
  readonly label: string
  readonly date_precision: LegacyDatePrecision
  readonly business_date: string | null
  readonly competence_year: number | string | null
  readonly competence_month: number | string | null
  readonly resolved_amount_cents: number | string
  readonly zero_confirmed: boolean
  readonly cash_impact_status: 'not_paid_not_cash'
}

interface RawLegacyDatasetPayload {
  readonly company_id: string
  readonly business_date: string
  readonly timezone: string
  readonly currency_code?: CurrencyCode
  readonly sales?: readonly RawLegacySaleRow[]
  readonly expenses?: readonly RawLegacyExpenseRow[]
  readonly period_closings?: readonly (RawPeriodClosingStateRow | ExplicitPeriodClosingState)[]
}

interface RawPeriodClosingEvidenceSnapshot {
  readonly source: ConcreteAnalyticsDataSource
  readonly competence_year: number | string
  readonly competence_month: number | string
  readonly activity_fingerprint: string
  readonly general_expenses_fingerprint: string
  readonly evidence_fingerprint: string
  readonly activity_fact_count: number | string
  readonly empty_activity_set_verified: boolean
  readonly incomplete_cost_fact_count: number | string
  readonly known_managerial_result_cents: string | number
  readonly realized_profit_cents: string | number | null
  readonly general_expenses_count: number | string
  readonly general_expenses_total_cents: string | number
  readonly projected_result_after_general_expenses_cents: string | number | null
  readonly snapshot_summary: Readonly<Record<string, unknown>>
}

interface RawPeriodClosingReviewPayload {
  checklist?: readonly ClosingChecklistItem[]
  checklist_fingerprint?: string
  checklist_blocked?: boolean
  readonly contract_version: typeof BI01_CLOSING_CONTRACT_VERSION
  readonly company_id: string
  readonly source: ConcreteAnalyticsDataSource
  readonly competence_year: number | string
  readonly competence_month: number | string
  readonly competence_key: CompetenceMonthKey
  readonly timezone: string
  readonly business_date: string
  readonly current_competence_key: CompetenceMonthKey
  readonly is_past_month: boolean
  readonly can_close: boolean
  readonly blocking_reasons: readonly PeriodClosingBlockingReason[]
  readonly requires_zero_activity_attestation: boolean
  readonly empty_activity_set_verified: boolean
  readonly has_incomplete_cost: boolean
  readonly can_attest_general_expenses_coverage: boolean
  readonly would_be_record_eligible_after_close: boolean
  readonly would_compute_result_after_general_expenses_if_attested: boolean
  readonly evidence: RawPeriodClosingEvidenceSnapshot
  readonly latest_closing: RawPeriodClosingStateRow | null
  readonly closing_history_count: number | string
}

interface RawConfirmPeriodClosingReceiptPayload {
  readonly replayed: boolean
  readonly execution_id: string
  readonly closing_id: string
  readonly company_id: string
  readonly source: ConcreteAnalyticsDataSource
  readonly competence_year: number | string
  readonly competence_month: number | string
  readonly competence_key: CompetenceMonthKey
  readonly closing_sequence: number | string
  readonly closed_at: string
  readonly closed_by: string
  readonly zero_activity_verified: boolean
  readonly empty_activity_set_verified: boolean
  readonly general_expenses_coverage_attested: boolean
  readonly general_expenses_policy_version: GeneralExpensesPolicyVersion
  readonly company_timezone: string
  readonly business_date_at_closing: string
  readonly activity_fingerprint: string
  readonly general_expenses_fingerprint: string
  readonly evidence_fingerprint: string
  readonly activity_fact_count: number | string
  readonly incomplete_cost_fact_count: number | string
  readonly realized_profit_cents: string | number | null
  readonly general_expenses_count: number | string
  readonly general_expenses_total_cents: string | number
  readonly result_after_general_expenses_cents: string | number | null
  readonly snapshot_summary: Readonly<Record<string, unknown>>
  readonly note: string | null
}

interface RawPeriodClosingHistoryRow {
  readonly closing_id: string
  readonly company_id: string
  readonly source: ConcreteAnalyticsDataSource
  readonly competence_year: number | string
  readonly competence_month: number | string
  readonly competence_key: CompetenceMonthKey
  readonly closing_sequence: number | string
  readonly is_latest_for_period: boolean
  readonly validation_status: PeriodClosingHistoryValidationStatus
  readonly invalidation_reasons: readonly PeriodClosingInvalidationReason[]
  readonly zero_activity_verified: boolean
  readonly empty_activity_set_verified: boolean
  readonly general_expenses_coverage_attested: boolean
  readonly general_expenses_policy_version: GeneralExpensesPolicyVersion
  readonly company_timezone: string
  readonly business_date_at_closing: string
  readonly activity_fingerprint: string
  readonly general_expenses_fingerprint: string
  readonly evidence_fingerprint: string
  readonly current_evidence_fingerprint: string | null
  readonly activity_fact_count: number | string
  readonly incomplete_cost_fact_count: number | string
  readonly realized_profit_cents: string | number | null
  readonly general_expenses_count: number | string
  readonly general_expenses_total_cents: string | number
  readonly result_after_general_expenses_cents: string | number | null
  readonly snapshot_summary: Readonly<Record<string, unknown>>
  readonly note: string | null
  readonly closed_by: string
  readonly closed_at: string
}

interface RawPeriodClosingHistoryPayload {
  readonly company_id: string
  readonly closings?: readonly RawPeriodClosingHistoryRow[]
}

interface RawCommandReconciliationRow {
  readonly found: boolean
  readonly command_status: 'completed' | 'in_progress' | 'abandoned' | 'not_found'
  readonly execution_id: string | null
  readonly response_payload: unknown
}

interface RawCommandAbandonmentRow {
  readonly outcome: 'completed' | 'abandoned'
  readonly execution_id: string
  readonly response_payload: unknown
}

const DECIMAL_INT_REGEX = /^-?\d+$/
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i

function parseAggregateCents(
  raw: string | number | bigint,
  options?: { readonly allowNegative?: boolean },
): AggregateMoneyCents {
  if (typeof raw === 'bigint') {
    if (!options?.allowNegative && raw < 0n) {
      throw new RangeError(`Valor em centavos não pode ser negativo: ${raw.toString()}.`)
    }
    return raw
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) {
      throw new RangeError(`Valor em centavos deve ser inteiro exato: ${String(raw)}.`)
    }
    const big = BigInt(raw)
    if (!options?.allowNegative && big < 0n) {
      throw new RangeError(`Valor em centavos não pode ser negativo: ${raw}.`)
    }
    return big
  }
  const trimmed = raw.trim()
  if (!DECIMAL_INT_REGEX.test(trimmed)) {
    throw new RangeError(`Valor em centavos inválido (esperado inteiro decimal): "${raw}".`)
  }
  const big = BigInt(trimmed)
  if (!options?.allowNegative && big < 0n) {
    throw new RangeError(`Valor em centavos não pode ser negativo: "${raw}".`)
  }
  return big
}

function parseOptionalAggregateCents(
  raw: string | number | bigint | null | undefined,
  options?: { readonly allowNegative?: boolean },
): AggregateMoneyCents | null {
  if (raw === null || raw === undefined) {
    return null
  }
  return parseAggregateCents(raw, options)
}

export function mapSupabaseAnalyticsError(error: SupabaseErrorLike): {
  readonly ok: false
  readonly code: AnalyticsErrorCode
  readonly message: string
} {
  const code = (error.code ?? '').toUpperCase()
  const rawMessage = error.message ?? ''
  const lower = rawMessage.toLowerCase()

  if (
    code === 'PGRST301' ||
    code === 'PGRST302' ||
    code === 'PGRST303' ||
    lower.includes('jwt expired') ||
    lower.includes('invalid jwt') ||
    lower.includes('authenticated session required')
  ) {
    return {
      ok: false,
      code: 'session_expired',
      message: 'Sua sessão expirou. Entre novamente para consultar ou fechar competências.',
    }
  }

  if (
    code === '42501' ||
    lower.includes('permission denied') ||
    lower.includes('active company membership required') ||
    lower.includes('active owner membership required')
  ) {
    return {
      ok: false,
      code: 'forbidden',
      message: 'Sem permissão ativa de proprietário ou vínculo autorizado nesta empresa.',
    }
  }

  if (code === 'P0410' || lower.includes('idempotency_abandoned')) {
    return {
      ok: false,
      code: 'abandoned',
      message:
        rawMessage ||
        'A chave de idempotência foi abandonada no servidor e não pode mais ser executada.',
    }
  }

  if (lower.includes('month_closing_checklist_blocked')) {
    return { ok: false, code: 'conflict', message: 'Distribua o custo das compras pendentes antes de fechar.' }
  }
  if (lower.includes('month_closing_justification_required') || lower.includes('month_closing_justification_too_long')) {
    return { ok: false, code: 'validation', message: 'Marque que conferiu as pendências e escreva uma justificativa de até 300 caracteres.' }
  }

  if (
    code === 'P0409' ||
    lower.includes('idempotency_conflict') ||
    lower.includes('closing_evidence_stale') ||
    lower.includes('period_already_closed_with_current_evidence')
  ) {
    return {
      ok: false,
      code: 'conflict',
      message:
        rawMessage ||
        'Conflito de concorrência ou evidência desatualizada no fechamento da competência.',
    }
  }

  if (
    code === '22023' ||
    code === '22P02' ||
    lower.includes('invalid input syntax') ||
    lower.includes('start_month') ||
    lower.includes('end_month') ||
    lower.includes('month span') ||
    lower.includes('invalid condition') ||
    lower.includes('invalid sales_channel') ||
    lower.includes('company_id is required') ||
    lower.includes('current_or_future_month_cannot_be_closed') ||
    lower.includes('zero_activity_attestation_required') ||
    lower.includes('activity_exists_cannot_attest_zero') ||
    lower.includes('legacy_expense_deduction_not_allowed') ||
    lower.includes('expected_evidence_fingerprint') ||
    lower.includes('competence_year') ||
    lower.includes('competence_month') ||
    lower.includes('source must be') ||
    lower.includes('closing note')
  ) {
    return {
      ok: false,
      code: 'validation',
      message: rawMessage || 'Parâmetros inválidos na operação de métricas ou fechamento mensal.',
    }
  }

  if (code === 'PGRST116' || code === '23503') {
    return {
      ok: false,
      code: 'not_found',
      message: 'Registro ou empresa não encontrado para a operação solicitada.',
    }
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('fetch failed') ||
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('econnrefused')
  ) {
    return {
      ok: false,
      code: 'network',
      message: 'Não foi possível comunicar com o servidor para concluir a operação.',
    }
  }

  return {
    ok: false,
    code: 'unknown',
    // Texto de validação escrito no app segue; o do servidor é técnico e não vai para a tela.
    message: error.local && rawMessage
      ? rawMessage
      : 'O servidor não conseguiu responder agora. Tente de novo em instantes.',
  }
}

export function normalizePeriodClosingStatePayload(
  raw: RawPeriodClosingStateRow | ExplicitPeriodClosingState,
): ExplicitPeriodClosingState {
  if ('competenceYear' in raw) {
    return raw
  }
  return {
    competenceYear: Number(raw.competence_year),
    competenceMonth: Number(raw.competence_month),
    source: raw.source,
    closingStatus: raw.closing_status,
    declaredCoverage: raw.declared_coverage,
    closedAt: raw.closed_at,
    zeroActivityVerified: Boolean(raw.zero_activity_verified),
    note: raw.note ?? null,
    closingId: raw.closing_id ?? null,
    closingSequence:
      raw.closing_sequence === undefined || raw.closing_sequence === null
        ? null
        : Number(raw.closing_sequence),
    closingHistoryCount:
      raw.closing_history_count === undefined || raw.closing_history_count === null
        ? null
        : Number(raw.closing_history_count),
    closedBy: raw.closed_by ?? null,
    validationStatus: raw.validation_status,
    invalidationReasons: raw.invalidation_reasons ?? [],
    lastClosedAt: raw.last_closed_at ?? raw.closed_at ?? null,
    recordedZeroActivityVerified:
      raw.recorded_zero_activity_verified !== undefined
        ? Boolean(raw.recorded_zero_activity_verified)
        : Boolean(raw.zero_activity_verified),
    emptyActivitySetVerified:
      raw.empty_activity_set_verified !== undefined
        ? Boolean(raw.empty_activity_set_verified)
        : Boolean(raw.zero_activity_verified),
    generalExpensesCoverageAttested: Boolean(raw.general_expenses_coverage_attested),
    recordedGeneralExpensesCoverageAttested: Boolean(
      raw.recorded_general_expenses_coverage_attested ?? raw.general_expenses_coverage_attested,
    ),
    generalExpensesPolicyVersion: raw.general_expenses_policy_version,
    activityFingerprint: raw.activity_fingerprint ?? null,
    currentActivityFingerprint: raw.current_activity_fingerprint ?? null,
    generalExpensesFingerprint: raw.general_expenses_fingerprint ?? null,
    currentGeneralExpensesFingerprint: raw.current_general_expenses_fingerprint ?? null,
    evidenceFingerprint: raw.evidence_fingerprint ?? null,
    currentEvidenceFingerprint: raw.current_evidence_fingerprint ?? null,
    companyTimezone: raw.company_timezone ?? null,
    businessDateAtClosing: raw.business_date_at_closing ?? null,
    recordedRealizedProfitCents: parseOptionalAggregateCents(raw.recorded_realized_profit_cents, {
      allowNegative: true,
    }),
    recordedGeneralExpensesTotalCents: parseOptionalAggregateCents(
      raw.recorded_general_expenses_total_cents,
    ),
    recordedResultAfterGeneralExpensesCents: parseOptionalAggregateCents(
      raw.recorded_result_after_general_expenses_cents,
      { allowNegative: true },
    ),
  }
}

export function normalizePeriodClosingReviewPayload(raw: unknown): PeriodClosingReview {
  if (!raw || typeof raw !== 'object') {
    throw new RangeError('Payload de conferência de fechamento BI-01 ausente ou inválido.')
  }
  const payload = raw as RawPeriodClosingReviewPayload
  const ev = payload.evidence
  return {
    contractVersion: payload.contract_version ?? BI01_CLOSING_CONTRACT_VERSION,
    companyId: payload.company_id,
    source: payload.source,
    competenceYear: Number(payload.competence_year),
    competenceMonth: Number(payload.competence_month),
    competenceKey: payload.competence_key,
    timezone: payload.timezone,
    businessDate: payload.business_date,
    currentCompetenceKey: payload.current_competence_key,
    isPastMonth: Boolean(payload.is_past_month),
    canClose: Boolean(payload.can_close),
    blockingReasons: payload.blocking_reasons ?? [],
    requiresZeroActivityAttestation: Boolean(payload.requires_zero_activity_attestation),
    emptyActivitySetVerified: Boolean(payload.empty_activity_set_verified),
    hasIncompleteCost: Boolean(payload.has_incomplete_cost),
    canAttestGeneralExpensesCoverage: Boolean(payload.can_attest_general_expenses_coverage),
    wouldBeRecordEligibleAfterClose: Boolean(payload.would_be_record_eligible_after_close),
    wouldComputeResultAfterGeneralExpensesIfAttested: Boolean(
      payload.would_compute_result_after_general_expenses_if_attested,
    ),
    evidence: {
      source: ev.source,
      competenceYear: Number(ev.competence_year),
      competenceMonth: Number(ev.competence_month),
      activityFingerprint: ev.activity_fingerprint,
      generalExpensesFingerprint: ev.general_expenses_fingerprint,
      evidenceFingerprint: ev.evidence_fingerprint,
      activityFactCount: Number(ev.activity_fact_count),
      emptyActivitySetVerified: Boolean(ev.empty_activity_set_verified),
      incompleteCostFactCount: Number(ev.incomplete_cost_fact_count),
      knownManagerialResultCents: parseAggregateCents(ev.known_managerial_result_cents, {
        allowNegative: true,
      }),
      realizedProfitCents: parseOptionalAggregateCents(ev.realized_profit_cents, {
        allowNegative: true,
      }),
      generalExpensesCount: Number(ev.general_expenses_count),
      generalExpensesTotalCents: parseAggregateCents(ev.general_expenses_total_cents),
      projectedResultAfterGeneralExpensesCents: parseOptionalAggregateCents(
        ev.projected_result_after_general_expenses_cents,
        { allowNegative: true },
      ),
      snapshotSummary: ev.snapshot_summary ?? {},
    },
    latestClosing: payload.latest_closing
      ? normalizePeriodClosingStatePayload(payload.latest_closing)
      : null,
    closingHistoryCount: Number(payload.closing_history_count ?? 0),
    ...(payload.checklist && payload.checklist_fingerprint
      ? { checklist: {
          items: payload.checklist,
          fingerprint: payload.checklist_fingerprint,
          blocked: Boolean(payload.checklist_blocked),
        } }
      : {}),
  }
}

export function normalizeConfirmPeriodClosingReceiptPayload(
  raw: unknown,
): ConfirmPeriodClosingReceipt {
  if (!raw || typeof raw !== 'object') {
    throw new RangeError('Recibo de fechamento mensal BI-01 ausente ou inválido.')
  }
  const payload = raw as RawConfirmPeriodClosingReceiptPayload
  return {
    replayed: Boolean(payload.replayed),
    executionId: payload.execution_id,
    closingId: payload.closing_id,
    companyId: payload.company_id,
    source: payload.source,
    competenceYear: Number(payload.competence_year),
    competenceMonth: Number(payload.competence_month),
    competenceKey: payload.competence_key,
    closingSequence: Number(payload.closing_sequence),
    closedAt: payload.closed_at,
    closedBy: payload.closed_by,
    zeroActivityVerified: Boolean(payload.zero_activity_verified),
    emptyActivitySetVerified: Boolean(payload.empty_activity_set_verified),
    generalExpensesCoverageAttested: Boolean(payload.general_expenses_coverage_attested),
    generalExpensesPolicyVersion: payload.general_expenses_policy_version,
    companyTimezone: payload.company_timezone,
    businessDateAtClosing: payload.business_date_at_closing,
    activityFingerprint: payload.activity_fingerprint,
    generalExpensesFingerprint: payload.general_expenses_fingerprint,
    evidenceFingerprint: payload.evidence_fingerprint,
    activityFactCount: Number(payload.activity_fact_count),
    incompleteCostFactCount: Number(payload.incomplete_cost_fact_count),
    realizedProfitCents: parseOptionalAggregateCents(payload.realized_profit_cents, {
      allowNegative: true,
    }),
    generalExpensesCount: Number(payload.general_expenses_count),
    generalExpensesTotalCents: parseAggregateCents(payload.general_expenses_total_cents),
    resultAfterGeneralExpensesCents: parseOptionalAggregateCents(
      payload.result_after_general_expenses_cents,
      { allowNegative: true },
    ),
    snapshotSummary: payload.snapshot_summary ?? {},
    note: payload.note ?? null,
  }
}

export function normalizePeriodClosingHistoryPayload(
  raw: unknown,
): readonly PeriodClosingHistoryEntry[] {
  if (!raw || typeof raw !== 'object') {
    throw new RangeError('Payload de histórico de fechamentos BI-01 ausente ou inválido.')
  }
  const payload = raw as RawPeriodClosingHistoryPayload
  return (payload.closings ?? []).map((row) => ({
    closingId: row.closing_id,
    companyId: row.company_id,
    source: row.source,
    competenceYear: Number(row.competence_year),
    competenceMonth: Number(row.competence_month),
    competenceKey: row.competence_key,
    closingSequence: Number(row.closing_sequence),
    isLatestForPeriod: Boolean(row.is_latest_for_period),
    validationStatus: row.validation_status,
    invalidationReasons: row.invalidation_reasons ?? [],
    zeroActivityVerified: Boolean(row.zero_activity_verified),
    emptyActivitySetVerified: Boolean(row.empty_activity_set_verified),
    generalExpensesCoverageAttested: Boolean(row.general_expenses_coverage_attested),
    generalExpensesPolicyVersion: row.general_expenses_policy_version,
    companyTimezone: row.company_timezone,
    businessDateAtClosing: row.business_date_at_closing,
    activityFingerprint: row.activity_fingerprint,
    generalExpensesFingerprint: row.general_expenses_fingerprint,
    evidenceFingerprint: row.evidence_fingerprint,
    currentEvidenceFingerprint: row.current_evidence_fingerprint ?? null,
    activityFactCount: Number(row.activity_fact_count),
    incompleteCostFactCount: Number(row.incomplete_cost_fact_count),
    realizedProfitCents: parseOptionalAggregateCents(row.realized_profit_cents, {
      allowNegative: true,
    }),
    generalExpensesCount: Number(row.general_expenses_count),
    generalExpensesTotalCents: parseAggregateCents(row.general_expenses_total_cents),
    resultAfterGeneralExpensesCents: parseOptionalAggregateCents(
      row.result_after_general_expenses_cents,
      { allowNegative: true },
    ),
    snapshotSummary: row.snapshot_summary ?? {},
    note: row.note ?? null,
    closedBy: row.closed_by,
    closedAt: row.closed_at,
  }))
}

export function normalizeOperationalSaleUnit(row: RawOperationalSaleUnitRow): OperationalSaleUnitRecord {
  return {
    saleId: row.sale_id,
    saleLineId: row.sale_line_id,
    itemId: row.item_id,
    sku: row.sku,
    title: row.title,
    category: row.category,
    condition: row.condition,
    itemCycleNumber: Number(row.item_cycle_number),
    deliveryDate: row.delivery_date,
    competenceYear: Number(row.competence_year),
    competenceMonth: Number(row.competence_month),
    salesChannel: row.sales_channel,
    originAcquisitionId: row.origin_acquisition_id,
    originAcquisitionTitle: row.origin_acquisition_title,
    originAcquisitionCompetenceDate: row.origin_acquisition_competence_date,
    originExchangeId: row.origin_exchange_id,
    grossAmountCents: parseMoneyCents(row.gross_amount_cents),
    discountAmountCents: parseMoneyCents(row.discount_amount_cents),
    chargedAmountCents: parseMoneyCents(row.charged_amount_cents),
    feeAmountCents: parseMoneyCents(row.fee_amount_cents),
    sellerFreightAmountCents: parseMoneyCents(row.seller_freight_amount_cents),
    netRevenueAmountCents: parseMoneyCents(row.net_revenue_amount_cents, { allowNegative: true }),
    costState: row.cost_state,
    costOrigin: row.cost_origin,
    allocatedCostCents: parseOptionalMoneyCents(row.allocated_cost_cents),
    directCostCents: parseMoneyCents(row.direct_cost_cents),
    totalCostCents: parseOptionalMoneyCents(row.total_cost_cents),
    profitCents: parseOptionalMoneyCents(row.profit_cents, { allowNegative: true }),
  }
}

export function normalizeOperationalAdjustment(
  row: RawOperationalAdjustmentRow,
): OperationalSaleAdjustmentRecord {
  const lines: OperationalSaleAdjustmentLineRecord[] = (row.lines ?? []).map((line) => ({
    saleLineId: line.sale_line_id,
    itemId: line.item_id,
    originAcquisitionId: line.origin_acquisition_id,
    physicalReturn: Boolean(line.physical_return),
    revenueAdjustmentCents: parseMoneyCents(line.revenue_adjustment_cents),
    reintegratedCostCents: parseOptionalMoneyCents(line.reintegrated_cost_cents),
    profitImpactCents: parseOptionalMoneyCents(line.profit_impact_cents, { allowNegative: true }),
  }))

  return {
    adjustmentId: row.adjustment_id,
    saleId: row.sale_id,
    adjustmentKind: row.adjustment_kind,
    effectiveDate: row.effective_date,
    competenceYear: Number(row.competence_year),
    competenceMonth: Number(row.competence_month),
    revenueAdjustmentCents: parseMoneyCents(row.revenue_adjustment_cents),
    cancelledReceivableCents: parseMoneyCents(row.cancelled_receivable_cents),
    costCompleteness: row.cost_completeness,
    reintegratedCostCents: parseOptionalMoneyCents(row.reintegrated_cost_cents),
    profitImpactCents: parseOptionalMoneyCents(row.profit_impact_cents, { allowNegative: true }),
    reason: row.reason,
    lines,
  }
}

function normalizeOperationalChargeRecovery(
  row: RawOperationalChargeRecoveryRow,
): OperationalChargeRecoveryRecord {
  return {
    recoveryId: row.recovery_id,
    saleId: row.sale_id,
    chargeId: row.charge_id,
    chargeKind: row.charge_kind,
    originAcquisitionId: row.origin_acquisition_id ?? null,
    effectiveDate: row.effective_date,
    competenceYear: Number(row.competence_year),
    competenceMonth: Number(row.competence_month),
    amountCents: parseMoneyCents(row.amount_cents),
    reason: row.reason,
    creditReference: row.credit_reference,
  }
}

function normalizeOperationalDisposal(row: RawOperationalDisposalRow): OperationalDisposalRecord {
  const cashImpact = parseMoneyCents(row.cash_impact_cents)
  if (cashImpact !== 0) {
    throw new RangeError(
      `Descarte ${row.event_id} retornado pelo servidor com cash_impact_cents diferente de zero.`,
    )
  }
  return {
    eventId: row.event_id,
    itemId: row.item_id,
    sku: row.sku,
    title: row.title,
    category: row.category ?? null,
    condition: row.condition ?? null,
    cycleNumber: Number(row.cycle_number),
    originAcquisitionId: row.origin_acquisition_id,
    disposalDate: row.disposal_date,
    competenceYear: Number(row.competence_year),
    competenceMonth: Number(row.competence_month),
    costState: row.cost_state,
    managerialLossCents: parseOptionalMoneyCents(row.managerial_loss_cents),
    cashImpactCents: 0,
    reason: row.reason,
  }
}

function normalizeOperationalCashEntry(
  row: RawOperationalCashEntryRow,
): OperationalCashEntryRecord {
  return {
    cashEntryId: row.cash_entry_id,
    effectiveDate: row.effective_date,
    direction: row.direction,
    origin: row.origin,
    amountCents: parseMoneyCents(row.amount_cents),
    reconciliationStatus: row.reconciliation_status,
    originAcquisitionId: row.origin_acquisition_id,
    originReservationId: row.origin_reservation_id,
    originSaleId: row.origin_sale_id,
    originExchangeId: row.origin_exchange_id,
    originItemId: row.origin_item_id,
    obligationId: row.obligation_id,
    saleReceiptId: row.sale_receipt_id,
    saleRefundId: row.sale_refund_id,
    saleChargeSettlementId: row.sale_charge_settlement_id,
    saleChargeRecoveryId: row.sale_charge_recovery_id,
    reservationPaymentId: row.reservation_payment_id,
    reservationRefundId: row.reservation_refund_id,
    exchangeBootSettlementId: row.exchange_boot_settlement_id,
  }
}

function normalizeGeneralExpenseReference(
  row: RawGeneralExpenseReferenceRow,
): OperationalGeneralExpenseReferenceRecord {
  return {
    obligationId: row.obligation_id,
    competenceDate: row.competence_date,
    competenceYear: Number(row.competence_year),
    competenceMonth: Number(row.competence_month),
    amountCents: parseMoneyCents(row.amount_cents),
    description: row.description,
  }
}

export function normalizeOperationalDatasetPayload(
  raw: unknown,
): OperationalAnalyticsDataset {
  if (!raw || typeof raw !== 'object') {
    throw new RangeError('Payload operacional da BI-01 ausente ou inválido.')
  }
  const payload = raw as RawOperationalDatasetPayload
  return {
    companyId: payload.company_id,
    businessDate: payload.business_date,
    timezone: payload.timezone,
    currencyCode: payload.currency_code ?? 'BRL',
    saleUnits: (payload.sale_units ?? []).map(normalizeOperationalSaleUnit),
    adjustments: (payload.adjustments ?? []).map(normalizeOperationalAdjustment),
    chargeRecoveries: (payload.charge_recoveries ?? []).map(normalizeOperationalChargeRecovery),
    disposals: (payload.disposals ?? []).map(normalizeOperationalDisposal),
    cashEntries:
      payload.cash_entries === null || payload.cash_entries === undefined
        ? []
        : payload.cash_entries.map(normalizeOperationalCashEntry),
    openingEffects: Object.fromEntries(Object.entries(payload.opening_effects ?? {})
      .map(([key, value]) => [key, parseOpeningEffects(value)])),
    generalExpensesReference: (payload.general_expenses_reference ?? []).map(
      normalizeGeneralExpenseReference,
    ),
    periodClosings: (payload.period_closings ?? []).map(normalizePeriodClosingStatePayload),
  }
}

export function normalizeLegacySaleRow(row: RawLegacySaleRow): LegacyMonthlySaleRecord {
  const competence = parseLegacyBusinessDate({
    precision: row.date_precision,
    businessDate: row.business_date,
    competenceYear: row.competence_year === null ? null : Number(row.competence_year),
    competenceMonth: row.competence_month === null ? null : Number(row.competence_month),
  })
  return {
    legacyRecordId: row.legacy_record_id,
    batchId: row.batch_id,
    canonicalOriginKey: row.canonical_origin_key,
    fileName: row.file_name,
    sheetName: row.sheet_name,
    sheetIndex: Number(row.sheet_index),
    rowNumber: Number(row.row_number),
    contentSha256: row.content_sha256,
    productName: row.product_name,
    normalizedProductName: row.normalized_product_name,
    competence,
    quantity: Number(row.quantity),
    unitCostCents: parseOptionalMoneyCents(row.unit_cost_cents),
    unitSalePriceCents: parseOptionalMoneyCents(row.unit_sale_price_cents),
    totalCostCents: parseOptionalMoneyCents(row.total_cost_cents),
    totalRevenueCents: parseOptionalMoneyCents(row.total_revenue_cents),
    unitCostZeroConfirmed: Boolean(row.unit_cost_zero_confirmed),
    unitSalePriceZeroConfirmed: Boolean(row.unit_sale_price_zero_confirmed),
  }
}

function normalizeLegacyExpenseRow(row: RawLegacyExpenseRow): LegacyMonthlyExpenseRecord {
  const competence = parseLegacyBusinessDate({
    precision: row.date_precision,
    businessDate: row.business_date,
    competenceYear: row.competence_year === null ? null : Number(row.competence_year),
    competenceMonth: row.competence_month === null ? null : Number(row.competence_month),
  })
  return {
    legacyExpenseId: row.legacy_expense_id,
    batchId: row.batch_id,
    canonicalOriginKey: row.canonical_origin_key,
    label: row.label,
    competence,
    resolvedAmountCents: parseMoneyCents(row.resolved_amount_cents),
    zeroConfirmed: Boolean(row.zero_confirmed),
    cashImpactStatus: row.cash_impact_status,
  }
}

export function normalizeLegacyDatasetPayload(raw: unknown): LegacyAnalyticsDataset {
  if (!raw || typeof raw !== 'object') {
    throw new RangeError('Payload legado da BI-01 ausente ou inválido.')
  }
  const payload = raw as RawLegacyDatasetPayload
  return {
    companyId: payload.company_id,
    businessDate: payload.business_date,
    timezone: payload.timezone,
    currencyCode: payload.currency_code ?? 'BRL',
    sales: (payload.sales ?? []).map(normalizeLegacySaleRow),
    expenses: (payload.expenses ?? []).map(normalizeLegacyExpenseRow),
    periodClosings: (payload.period_closings ?? []).map(normalizePeriodClosingStatePayload),
  }
}

/**
 * Implementação de `AnalyticsService & PeriodClosingService` sobre as RPCs da BI-01 no Supabase:
 * - Leitores somente leitura `SECURITY INVOKER` (`query_bi01_operational_dataset` e
 *   `query_bi01_legacy_dataset`) já integrados à evidência revalidada de `monthly_period_closings`;
 * - Conferência (`review_bi01_period_closing`), fechamento explícito idempotente
 *   (`confirm_bi01_period_closing`), histórico (`list_bi01_period_closings`) e reconciliação
 *   compartilhada (`get_idempotent_command_result` / `abandon_idempotent_command`).
 */
export function createSupabaseAnalyticsService(
  client: SupabaseClient,
): AnalyticsService & PeriodClosingService {
  return {
    async queryMonthlyMetrics(
      companyId: string,
      query: MonthlyAnalyticsQuery,
    ): Promise<AnalyticsResult<MonthlyAnalyticsResponse>> {
      const normalizedCompanyId = companyId.trim()
      if (!normalizedCompanyId) {
        return {
          ok: false,
          code: 'validation',
          message: 'Selecione uma empresa válida para consultar as métricas mensais.',
        }
      }

      const validation = validateMonthlyAnalyticsQuery(query)
      if (!validation.ok) {
        return {
          ok: false,
          code:
            validation.code === 'unsupported_filter_for_source'
              ? 'unsupported_filter_for_source'
              : 'validation',
          message: validation.error,
        }
      }

      try {
        if (query.source === 'operational') {
          const { data, error } = await client.rpc('query_bi01_operational_dataset', {
            p_company_id: normalizedCompanyId,
            p_start_month: query.startMonth,
            p_end_month: query.endMonth,
            p_include_cash_series: query.includeCashSeries !== false,
            p_acquisition_id: query.acquisitionId?.trim() || null,
            p_category: query.category?.trim() || null,
            p_condition: query.condition && query.condition !== 'all' ? query.condition : null,
            p_sales_channel:
              query.salesChannel && query.salesChannel !== 'all' ? query.salesChannel : null,
          })

          if (error) {
            return mapSupabaseAnalyticsError(error)
          }

          const dataset = normalizeOperationalDatasetPayload(data)
          return {
            ok: true,
            data: buildOperationalMonthlyAnalytics(dataset, query),
          }
        }

        if (query.source === 'legacy') {
          const { data, error } = await client.rpc('query_bi01_legacy_dataset', {
            p_company_id: normalizedCompanyId,
            p_start_month: query.startMonth,
            p_end_month: query.endMonth,
          })

          if (error) {
            return mapSupabaseAnalyticsError(error)
          }

          const dataset = normalizeLegacyDatasetPayload(data)
          return {
            ok: true,
            data: buildLegacyMonthlyAnalytics(dataset, query),
          }
        }

        const [opRes, legRes] = await Promise.all([
          client.rpc('query_bi01_operational_dataset', {
            p_company_id: normalizedCompanyId,
            p_start_month: query.startMonth,
            p_end_month: query.endMonth,
            p_include_cash_series: false,
            p_acquisition_id: null,
            p_category: null,
            p_condition: null,
            p_sales_channel: null,
          }),
          client.rpc('query_bi01_legacy_dataset', {
            p_company_id: normalizedCompanyId,
            p_start_month: query.startMonth,
            p_end_month: query.endMonth,
          }),
        ])

        if (opRes.error) {
          return mapSupabaseAnalyticsError(opRes.error)
        }
        if (legRes.error) {
          return mapSupabaseAnalyticsError(legRes.error)
        }

        const opDataset = normalizeOperationalDatasetPayload(opRes.data)
        const legDataset = normalizeLegacyDatasetPayload(legRes.data)

        return {
          ok: true,
          data: buildReconciledAnalyticsUnavailable({
            companyId: opDataset.companyId,
            businessDate: opDataset.businessDate,
            timezone: opDataset.timezone,
            currencyCode: opDataset.currencyCode,
            query,
            operationalSaleUnits: opDataset.saleUnits,
            legacySales: legDataset.sales,
          }),
        }
      } catch (err) {
        if (err instanceof AnalyticsQueryValidationError) {
          return {
            ok: false,
            code:
              err.code === 'unsupported_filter_for_source'
                ? 'unsupported_filter_for_source'
                : 'validation',
            message: err.message,
          }
        }
        const message = err instanceof Error ? err.message : String(err)
        return mapSupabaseAnalyticsError({ message, local: true })
      }
    },

    async reviewPeriodClosing(
      companyId: string,
      input: ReviewPeriodClosingInput,
    ): Promise<AnalyticsResult<PeriodClosingReview>> {
      const normalizedCompanyId = companyId.trim()
      if (!normalizedCompanyId) {
        return {
          ok: false,
          code: 'validation',
          message: 'Selecione uma empresa válida para conferir o fechamento mensal.',
        }
      }
      if (input.source !== 'operational' && input.source !== 'legacy') {
        return {
          ok: false,
          code: 'validation',
          message: 'A conferência de fechamento aceita apenas as fontes "operational" ou "legacy".',
        }
      }
      try {
        formatCompetenceMonthKey(input.competenceYear, input.competenceMonth)
      } catch (err) {
        return {
          ok: false,
          code: 'validation',
          message: err instanceof Error ? err.message : 'Competência mensal inválida.',
        }
      }

      try {
        const { data, error } = await client.rpc('review_bi01_period_closing', {
          p_company_id: normalizedCompanyId,
          p_source: input.source,
          p_competence_year: input.competenceYear,
          p_competence_month: input.competenceMonth,
        })
        if (error) {
          return mapSupabaseAnalyticsError(error)
        }
        return {
          ok: true,
          data: normalizePeriodClosingReviewPayload(data),
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return mapSupabaseAnalyticsError({ message, local: true })
      }
    },

    async confirmPeriodClosing(
      input: ConfirmPeriodClosingInput,
    ): Promise<AnalyticsResult<ConfirmPeriodClosingReceipt>> {
      const normalizedCompanyId = input.companyId.trim()
      if (!normalizedCompanyId) {
        return {
          ok: false,
          code: 'validation',
          message: 'Selecione uma empresa válida para confirmar o fechamento mensal.',
        }
      }
      const normalizedKey = input.idempotencyKey.trim()
      if (!normalizedKey || normalizedKey.length > 128) {
        return {
          ok: false,
          code: 'validation',
          message: 'Chave de idempotência obrigatória (entre 1 e 128 caracteres).',
        }
      }
      if (input.source !== 'operational' && input.source !== 'legacy') {
        return {
          ok: false,
          code: 'validation',
          message: 'O fechamento mensal aceita apenas as fontes "operational" ou "legacy".',
        }
      }
      if (input.source === 'legacy' && input.generalExpensesCoverageAttested === true) {
        return {
          ok: false,
          code: 'validation',
          message:
            'A fonte legada não admite dedução automática de despesas até resolver MIG-03 e D-11/D-18.',
        }
      }
      try {
        formatCompetenceMonthKey(input.competenceYear, input.competenceMonth)
      } catch (err) {
        return {
          ok: false,
          code: 'validation',
          message: err instanceof Error ? err.message : 'Competência mensal inválida.',
        }
      }
      const expectedFp = input.expectedEvidenceFingerprint.trim().toLowerCase()
      if (!SHA256_HEX_REGEX.test(expectedFp)) {
        return {
          ok: false,
          code: 'validation',
          message: 'Informe o fingerprint SHA-256 conferido antes de fechar a competência.',
        }
      }
      const trimmedNote = input.note?.trim() || null
      if (trimmedNote && trimmedNote.length > 1000) {
        return {
          ok: false,
          code: 'validation',
          message: 'A observação do fechamento não pode exceder 1000 caracteres.',
        }
      }

      try {
        const { data, error } = await client.rpc('confirm_bi01_period_closing_with_checklist', {
          p_company_id: normalizedCompanyId,
          p_idempotency_key: normalizedKey,
          p_source: input.source,
          p_competence_year: input.competenceYear,
          p_competence_month: input.competenceMonth,
          p_expected_evidence_fingerprint: expectedFp,
          p_zero_activity_verified: Boolean(input.zeroActivityVerified),
          p_general_expenses_coverage_attested: Boolean(input.generalExpensesCoverageAttested),
          p_note: trimmedNote,
          p_checklist_fingerprint: input.checklistFingerprint ?? null,
          p_checklist_acknowledged: Boolean(input.checklistAcknowledged),
        })
        if (error) {
          return mapSupabaseAnalyticsError(error)
        }
        return {
          ok: true,
          data: normalizeConfirmPeriodClosingReceiptPayload(data),
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return mapSupabaseAnalyticsError({ message, local: true })
      }
    },

    async listPeriodClosings(
      companyId: string,
      query?: ListPeriodClosingsQuery,
    ): Promise<AnalyticsResult<readonly PeriodClosingHistoryEntry[]>> {
      const normalizedCompanyId = companyId.trim()
      if (!normalizedCompanyId) {
        return {
          ok: false,
          code: 'validation',
          message: 'Selecione uma empresa válida para consultar o histórico de fechamentos.',
        }
      }
      if (query?.source && query.source !== 'operational' && query.source !== 'legacy') {
        return {
          ok: false,
          code: 'validation',
          message: 'Filtro de fonte inválido para histórico de fechamentos.',
        }
      }
      try {
        if (query?.startMonth) parseCompetenceMonthKey(query.startMonth)
        if (query?.endMonth) parseCompetenceMonthKey(query.endMonth)
      } catch (err) {
        return {
          ok: false,
          code: 'validation',
          message: err instanceof Error ? err.message : 'Intervalo de competência inválido.',
        }
      }

      try {
        const { data, error } = await client.rpc('list_bi01_period_closings', {
          p_company_id: normalizedCompanyId,
          p_source: query?.source ?? null,
          p_start_month: query?.startMonth ?? null,
          p_end_month: query?.endMonth ?? null,
        })
        if (error) {
          return mapSupabaseAnalyticsError(error)
        }
        return {
          ok: true,
          data: normalizePeriodClosingHistoryPayload(data),
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return mapSupabaseAnalyticsError({ message, local: true })
      }
    },

    async checkPeriodClosingCommand(
      companyId: string,
      idempotencyKey: string,
    ): Promise<AnalyticsResult<PeriodClosingCommandReconciliation>> {
      const normalizedCompanyId = companyId.trim()
      const normalizedKey = idempotencyKey.trim()
      if (!normalizedCompanyId || !normalizedKey) {
        return {
          ok: false,
          code: 'validation',
          message: 'Empresa e chave de idempotência são obrigatórias para reconciliar o fechamento.',
        }
      }

      try {
        const { data, error } = await client.rpc('get_idempotent_command_result', {
          p_company_id: normalizedCompanyId,
          p_command_type: BI01_CLOSING_COMMAND_TYPE,
          p_idempotency_key: normalizedKey,
        })
        if (error) {
          return mapSupabaseAnalyticsError(error)
        }
        const row = (Array.isArray(data) ? data[0] : data) as RawCommandReconciliationRow | undefined
        if (!row || row.command_status === 'not_found') {
          return { ok: true, data: { status: 'not_found' } }
        }
        if (row.command_status === 'in_progress') {
          return { ok: true, data: { status: 'in_progress' } }
        }
        if (row.command_status === 'abandoned') {
          return {
            ok: true,
            data: { status: 'abandoned', executionId: row.execution_id ?? '' },
          }
        }
        return {
          ok: true,
          data: {
            status: 'completed',
            executionId: row.execution_id ?? '',
            receipt: normalizeConfirmPeriodClosingReceiptPayload(row.response_payload),
          },
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return mapSupabaseAnalyticsError({ message, local: true })
      }
    },

    async abandonPeriodClosingCommand(
      companyId: string,
      idempotencyKey: string,
    ): Promise<AnalyticsResult<PeriodClosingCommandAbandonment>> {
      const normalizedCompanyId = companyId.trim()
      const normalizedKey = idempotencyKey.trim()
      if (!normalizedCompanyId || !normalizedKey) {
        return {
          ok: false,
          code: 'validation',
          message: 'Empresa e chave de idempotência são obrigatórias para abandonar a tentativa.',
        }
      }

      try {
        const { data, error } = await client.rpc('abandon_idempotent_command', {
          p_company_id: normalizedCompanyId,
          p_command_type: BI01_CLOSING_COMMAND_TYPE,
          p_idempotency_key: normalizedKey,
        })
        if (error) {
          return mapSupabaseAnalyticsError(error)
        }
        const row = (Array.isArray(data) ? data[0] : data) as RawCommandAbandonmentRow | undefined
        if (!row) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta vazia ao abandonar a tentativa de fechamento.',
          }
        }
        if (row.outcome === 'completed') {
          return {
            ok: true,
            data: {
              outcome: 'completed',
              executionId: row.execution_id,
              receipt: normalizeConfirmPeriodClosingReceiptPayload(row.response_payload),
            },
          }
        }
        return {
          ok: true,
          data: {
            outcome: 'abandoned',
            executionId: row.execution_id,
          },
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return mapSupabaseAnalyticsError({ message, local: true })
      }
    },
  }
}
