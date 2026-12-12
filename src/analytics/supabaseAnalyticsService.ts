import type { SupabaseClient } from '@supabase/supabase-js'
import {
  parseLegacyBusinessDate,
  parseMoneyCents,
  parseOptionalMoneyCents,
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
  validateMonthlyAnalyticsQuery,
} from './domain'
import type {
  AnalyticsErrorCode,
  AnalyticsResult,
  AnalyticsService,
  ExplicitPeriodClosingState,
  LegacyAnalyticsDataset,
  LegacyMonthlyExpenseRecord,
  LegacyMonthlySaleRecord,
  MonthlyAnalyticsQuery,
  MonthlyAnalyticsResponse,
  OperationalAnalyticsDataset,
  OperationalCashEntryRecord,
  OperationalChargeRecoveryRecord,
  OperationalDisposalRecord,
  OperationalGeneralExpenseReferenceRecord,
  OperationalSaleAdjustmentLineRecord,
  OperationalSaleAdjustmentRecord,
  OperationalSaleUnitRecord,
} from './types'

interface SupabaseErrorLike {
  readonly code?: string
  readonly message?: string
  readonly details?: string
}

interface RawOperationalSaleUnitRow {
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

interface RawOperationalAdjustmentLineRow {
  readonly sale_line_id: string
  readonly item_id: string
  readonly origin_acquisition_id: string | null
  readonly physical_return: boolean
  readonly revenue_adjustment_cents: number | string
  readonly reintegrated_cost_cents: number | string | null
  readonly profit_impact_cents: number | string | null
}

interface RawOperationalAdjustmentRow {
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
  readonly general_expenses_reference?: readonly RawGeneralExpenseReferenceRow[]
  readonly period_closings?: readonly ExplicitPeriodClosingState[]
}

interface RawLegacySaleRow {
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
  readonly period_closings?: readonly ExplicitPeriodClosingState[]
}

function mapSupabaseAnalyticsError(error: SupabaseErrorLike): {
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
      message: 'Sua sessão expirou. Entre novamente para consultar as métricas.',
    }
  }

  if (
    code === '42501' ||
    lower.includes('permission denied') ||
    lower.includes('active company membership required')
  ) {
    return {
      ok: false,
      code: 'forbidden',
      message: 'Sem permissão ativa para consultar métricas desta empresa.',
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
    lower.includes('company_id is required')
  ) {
    return {
      ok: false,
      code: 'validation',
      message: rawMessage || 'Parâmetros inválidos na consulta de métricas mensais.',
    }
  }

  if (code === 'PGRST116') {
    return {
      ok: false,
      code: 'not_found',
      message: 'Registro ou empresa não encontrado para a consulta de métricas.',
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
      message: 'Não foi possível comunicar com o servidor para consultar as métricas.',
    }
  }

  return {
    ok: false,
    code: 'unknown',
    message: rawMessage || 'Erro inesperado ao consultar as métricas mensais.',
  }
}

function normalizeOperationalSaleUnit(row: RawOperationalSaleUnitRow): OperationalSaleUnitRecord {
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

function normalizeOperationalAdjustment(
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
    generalExpensesReference: (payload.general_expenses_reference ?? []).map(
      normalizeGeneralExpenseReference,
    ),
    periodClosings: payload.period_closings ?? [],
  }
}

function normalizeLegacySaleRow(row: RawLegacySaleRow): LegacyMonthlySaleRecord {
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
    periodClosings: payload.period_closings ?? [],
  }
}

/**
 * Implementação somente leitura de `AnalyticsService` sobre as RPCs da BI-01 no Supabase
 * (`query_bi01_operational_dataset` e `query_bi01_legacy_dataset`), mantendo fontes operacional
 * e legada separadas, visão conciliada indisponível até evidência da MIG-03 e ausência de
 * fechamento/cobertura explicitada (D-19 em aberto).
 */
export function createSupabaseAnalyticsService(client: SupabaseClient): AnalyticsService {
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

        // Visão conciliada: autentica e consulta separadamente operacional (sem caixa) e legado
        // para diagnosticar sobreposições reais, mantendo available=false até evidência da MIG-03.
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
        return mapSupabaseAnalyticsError({ message })
      }
    },
  }
}
