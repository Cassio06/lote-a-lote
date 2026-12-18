import type { SupabaseClient } from '@supabase/supabase-js'
import {
  parseAggregateMoneyCents,
  parseMoneyCents,
  parseOptionalMoneyCents,
  type ActorSource,
  type CurrencyCode,
  type ItemCondition,
  type ItemOperationalStatus,
  type MoneyCents,
} from '../domain/contracts'
import type { PaymentMethod, ReconciliationStatus } from '../domain/finance'
import { DEFAULT_INVENTORY_QUERY } from '../domain/inventory'
import type {
  ReservationCloseAction,
  ReservationDepositHandlingStatus,
  ReservationDisplayState,
  ReservationInstallmentStatus,
  ReservationPaymentKind,
  ReservationStatus,
} from '../domain/reservations'
import {
  DEFAULT_SALE_LIST_QUERY,
  MAX_SALE_PAGE_SIZE,
  SALE_PAGE_SIZE,
  type ReservationSaleIneligibilityReason,
  type SaleAdjustmentCostCompleteness,
  type SaleAdjustmentKind,
  type SaleAdjustmentLineCostState,
  type SaleAdjustmentSummaryStatus,
  type SaleChannel,
  type SaleChargeKind,
  type SaleChargeSettlementSummaryStatus,
  type SaleChargeStatus,
  type SaleCostCompleteness,
  type SaleInstallmentStatus,
  type SaleLineCostOrigin,
  type SaleLineCostState,
  type SaleListQuery,
  type SaleOriginKind,
  type SaleReceivableStatus,
  type SaleRefundSourceKind,
  type SaleStatus,
  type SignedMoneyCents,
} from '../domain/sales'
import {
  createSupabaseInventoryService,
  normalizeInventoryListItem,
  type RawQueryInventoryRow,
} from '../inventory/supabaseInventoryService'
import type { InventoryErrorCode, InventoryService } from '../inventory/types'
import type {
  ReservationInstallmentItem,
  ReservationItemSnapshot,
  ReservationPaymentItem,
  ReservationRefundItem,
  ReservationSummary,
} from '../reservations/types'
import type {
  AbandonedSaleAdjustmentCommand,
  AbandonedSaleCommand,
  ConfirmSaleInput,
  ConfirmSaleResult,
  EligibleSaleItemsByIdsResult,
  EligibleSaleItemsPage,
  EligibleSaleItemsQuery,
  EligibleSaleReservationDetail,
  EligibleSaleReservationSummary,
  EligibleSaleReservationsPage,
  EligibleSaleReservationsQuery,
  ReconciledSaleAdjustmentCommand,
  ReconciledSaleCommand,
  RecordSaleAdjustmentInput,
  RecordSaleAdjustmentResult,
  RecordSaleChargeRecoveryInput,
  RecordSaleChargeRecoveryResult,
  RecordSaleChargeSettlementInput,
  RecordSaleChargeSettlementResult,
  RecordSaleReceiptInput,
  RecordSaleReceiptResult,
  RecordSaleRefundInput,
  RecordSaleRefundResult,
  ReturnedSaleItemCycleReceipt,
  SaleAdjustmentCommandType,
  SaleAdjustmentItem,
  SaleAdjustmentLineItem,
  SaleCarriedReservationPayment,
  SaleChargeRecoveryItem,
  SaleChargeSettlementItem,
  SaleChargeSummary,
  SaleCommandType,
  SaleConversionSourceSummary,
  SaleDetail,
  SaleErrorCode,
  SaleLineItem,
  LegacySalesPage,
  SaleListPage,
  SaleReceiptItem,
  SaleReceivableInstallmentItem,
  SaleRefundItem,
  SaleResult,
  SalesAdjustmentOperations,
  SalesService,
  SaleSummary,
  SaleTotalsSummary,
} from './types'

import { warrantyReceipt, type WarrantyOperations, type WarrantyPage } from './warranties'
import type { WarrantyCost, WarrantyCostLookup, WarrantyCostOperations } from './warrantyCosts'

interface SupabaseErrorLike {
  readonly code?: string
  readonly message?: string
  readonly details?: string
  readonly hint?: string
}

interface RpcCommandRow {
  readonly replayed: boolean
  readonly execution_id: string
  readonly response_payload: Record<string, unknown>
}

interface RpcReconcileRow {
  readonly found: boolean
  readonly command_status: 'in_progress' | 'not_found' | 'abandoned' | 'completed'
  readonly execution_id: string | null
  readonly response_payload: Record<string, unknown> | null
}

interface RpcAbandonRow {
  readonly outcome: 'abandoned' | 'completed'
  readonly execution_id: string
  readonly response_payload: Record<string, unknown> | null
}

function parseIntTag(tag: string, details?: string, message?: string): number | undefined {
  const combined = `${details ?? ''} ${message ?? ''}`
  const match = new RegExp(`${tag}=(\\d+)`).exec(combined)
  if (!match) {
    return undefined
  }
  const parsed = Number.parseInt(match[1]!, 10)
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

function parseCurrentNetDepositCents(details?: string, message?: string): MoneyCents | undefined {
  const raw = parseIntTag('current_net_deposit_cents', details, message)
  if (raw === undefined) {
    return undefined
  }
  return parseMoneyCents(raw)
}

function parseConflictingItemIds(details?: string, message?: string): readonly string[] | undefined {
  const combined = `${details ?? ''} ${message ?? ''}`
  const match = /item_ids=([0-9a-fA-F,-]+)/.exec(combined)
  if (!match) {
    return undefined
  }
  const ids = match[1]!
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  return ids.length > 0 ? ids : undefined
}

function parseSignedMoneyCents(raw: number | string): SignedMoneyCents {
  return parseMoneyCents(raw, { allowNegative: true })
}

function parseOptionalSignedMoneyCents(
  raw: number | string | null | undefined,
): SignedMoneyCents | null {
  if (raw === null || raw === undefined) {
    return null
  }
  return parseMoneyCents(raw, { allowNegative: true })
}

function mapSupabaseSaleError(
  error: SupabaseErrorLike | null | undefined,
  fallbackMessage: string,
): {
  readonly ok: false
  readonly code: SaleErrorCode
  readonly message: string
  readonly currentVersion?: number
  readonly conflictingItemIds?: readonly string[]
  readonly currentReservationVersion?: number
  readonly currentNetDepositCents?: MoneyCents
} {
  const code = (error?.code ?? '').toUpperCase()
  const rawMessage = (error?.message ?? '').trim()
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
      message: 'Sua sessão expirou. Entre novamente para continuar.',
    }
  }

  if (code === '42501' || lower.includes('active company membership required')) {
    return {
      ok: false,
      code: 'forbidden',
      message: 'Acesso negado: sua conta não tem permissão ativa nesta empresa.',
    }
  }

  if (code === 'P0409' || lower.includes('idempotency_conflict')) {
    return {
      ok: false,
      code: 'idempotency_conflict',
      message:
        'Esta chave de confirmação já foi usada com outro conteúdo. Inicie uma nova tentativa limpa.',
    }
  }

  if (code === 'P0410' || lower.includes('idempotency_abandoned')) {
    return {
      ok: false,
      code: 'command_abandoned',
      message: 'Esta tentativa anterior foi cancelada no servidor. Inicie uma nova confirmação.',
    }
  }

  if (code === 'P0423' || lower.includes('reservation_expired')) {
    return {
      ok: false,
      code: 'reservation_expired',
      message:
        'Esta reserva já venceu e não pode ser convertida em venda. Trate o encerramento na tela de Reservas (NEG-01).',
      currentReservationVersion: parseIntTag('current_reservation_version', error?.details, rawMessage),
    }
  }

  if (code === 'P0424' || lower.includes('reservation_ineligible')) {
    return {
      ok: false,
      code: 'reservation_ineligible',
      message:
        'A reserva não está mais elegível para conversão integral com o conjunto de unidades revisado. Atualize os dados e confira.',
      currentReservationVersion: parseIntTag('current_reservation_version', error?.details, rawMessage),
    }
  }

  if (code === 'P0425' || lower.includes('deposit_exceeds_sale_charged')) {
    return {
      ok: false,
      code: 'deposit_exceeds_sale_charged',
      message:
        'O sinal líquido já recebido na reserva supera o valor cobrado da venda. Trate o excedente na reserva antes de converter.',
      currentNetDepositCents: parseCurrentNetDepositCents(error?.details, rawMessage),
    }
  }

  if (code === 'P0428' || lower.includes('line_already_returned')) {
    return {
      ok: false,
      code: 'line_already_returned',
      message:
        'Uma ou mais unidades selecionadas já foram devolvidas fisicamente nesta venda ou não pertencem ao ciclo vendido vigente.',
      conflictingItemIds: parseConflictingItemIds(error?.details, rawMessage),
    }
  }

  if (code === 'P0429' || lower.includes('refund_exceeds_source_cap')) {
    return {
      ok: false,
      code: 'refund_exceeds_source_cap',
      message:
        'O reembolso informado supera o teto cumulativo efetivamente pago pelo cliente nesta origem de recebimento ou nesta venda.',
    }
  }

  if (code === 'P0430' || lower.includes('charge_recovery_exceeds_settled')) {
    return {
      ok: false,
      code: 'charge_recovery_exceeds_settled',
      message:
        'A recuperação informada supera o valor efetivamente retido ou pago ainda recuperável deste encargo.',
    }
  }

  if (code === 'P0427' || lower.includes('charge_overpayment')) {
    return {
      ok: false,
      code: 'charge_overpayment',
      message:
        'O valor de retenção ou liquidação supera o saldo ainda em aberto do encargo desta venda.',
    }
  }

  if (code === 'P0426' || lower.includes('overpayment:')) {
    return {
      ok: false,
      code: 'overpayment',
      message:
        'O valor informado supera o saldo ainda a receber desta venda ou da parcela selecionada.',
    }
  }

  if (code === 'P0422' || lower.includes('item_unavailable') || code === '23505') {
    return {
      ok: false,
      code: 'item_unavailable',
      message:
        'Uma ou mais unidades selecionadas não estão mais elegíveis para esta venda. Atualize a lista e revise a seleção.',
      conflictingItemIds: parseConflictingItemIds(error?.details, rawMessage),
    }
  }

  if (code === 'P0411' || lower.includes('version_conflict')) {
    return {
      ok: false,
      code: 'version_conflict',
      message:
        'A venda, a reserva ou uma das unidades mudou desde a última leitura. Atualize os dados e revise antes de confirmar.',
      currentVersion: parseIntTag('current_version', error?.details, rawMessage),
      conflictingItemIds: parseConflictingItemIds(error?.details, rawMessage),
      currentReservationVersion: parseIntTag('current_reservation_version', error?.details, rawMessage),
      currentNetDepositCents: parseCurrentNetDepositCents(error?.details, rawMessage),
    }
  }

  if (code === '23503' || lower.includes('not found')) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Registro de venda, reserva, unidade, parcela ou encargo não encontrado nesta empresa.',
    }
  }

  if (code === '22023' || code === '22P02' || code === '23514' || code === '22007') {
    let friendly = rawMessage || 'Os dados informados não atendem às regras da operação de venda.'
    if (lower.includes('cannot exceed company business_date')) {
      friendly = 'A data do fato efetivo não pode ser futura em relação à data atual da empresa.'
    } else if (lower.includes('cannot precede known unit entry_date')) {
      friendly =
        'A data de entrega não pode ser anterior à data de entrada real conhecida de uma das unidades no estoque.'
    } else if (lower.includes('unlinked_receipt_exceeds_unscheduled_balance')) {
      friendly =
        'O recebimento sem vínculo excede o saldo ainda não comprometido com previsões em aberto. Selecione uma previsão ou ajuste as previsões.'
    } else if (lower.includes('sum of planned installments exceeds remaining receivable')) {
      friendly = 'A soma das previsões excede o saldo ainda a receber desta venda.'
    } else if (lower.includes('cannot precede sale delivery_date')) {
      friendly = 'A data efetiva do ajuste, reembolso ou recuperação não pode ser anterior à data de entrega da venda.'
    } else if (lower.includes('cannot precede payment source effective_date')) {
      friendly = 'A data efetiva do reembolso não pode ser anterior à data efetiva do recebimento de origem.'
    }
    return {
      ok: false,
      code: 'validation',
      message: friendly,
    }
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('load failed') ||
    lower.includes('timeout') ||
    lower.includes('aborted')
  ) {
    return {
      ok: false,
      code: 'network',
      message:
        'Sem resposta confirmada do servidor. Verifique o resultado antes de repetir para evitar duplicação.',
    }
  }

  return {
    ok: false,
    code: 'unknown',
    message: fallbackMessage,
  }
}

function mapInventoryErrorToSale(code: InventoryErrorCode): SaleErrorCode {
  if (code === 'session_expired') return 'session_expired'
  if (code === 'forbidden') return 'forbidden'
  if (code === 'not_found') return 'not_found'
  if (code === 'validation') return 'validation'
  if (code === 'network') return 'network'
  return 'unknown'
}

function parseSaleSummary(raw: Record<string, unknown>): SaleSummary {
  const rawSkus = Array.isArray(raw.item_skus) ? raw.item_skus : []
  return {
    id: String(raw.id),
    ...(typeof raw.invoice_issued === 'boolean' ? { invoiceIssued: raw.invoice_issued } : {}),
    ...(typeof raw.invoice_reported === 'boolean' ? { invoiceReported: raw.invoice_reported } : {}),
    companyId: String(raw.company_id),
    status: raw.status as SaleStatus,
    originKind: raw.origin_kind as SaleOriginKind,
    originReservationId: (raw.origin_reservation_id as string | null) ?? null,
    version: Number(raw.version ?? 1),
    deliveryDate: String(raw.delivery_date),
    competenceYear: Number(raw.competence_year),
    competenceMonth: Number(raw.competence_month),
    customerName: (raw.customer_name as string | null) ?? null,
    customerContact: (raw.customer_contact as string | null) ?? null,
    salesChannel: (raw.sales_channel as SaleChannel | null) ?? null,
    salesChannelNote: (raw.sales_channel_note as string | null) ?? null,
    currencyCode: (raw.currency_code as CurrencyCode) ?? 'BRL',
    grossAmountCents: parseMoneyCents(raw.gross_amount_cents as number | string),
    discountAmountCents: parseMoneyCents(raw.discount_amount_cents as number | string),
    chargedAmountCents: parseMoneyCents(raw.charged_amount_cents as number | string),
    feeAmountCents: parseMoneyCents(raw.fee_amount_cents as number | string),
    sellerFreightAmountCents: parseMoneyCents(raw.seller_freight_amount_cents as number | string),
    totalChargesCents: parseMoneyCents(raw.total_charges_cents as number | string),
    netRevenueAmountCents: parseSignedMoneyCents(raw.net_revenue_amount_cents as number | string),
    costCompleteness: raw.cost_completeness as SaleCostCompleteness,
    knownCostItemCount: Number(raw.known_cost_item_count ?? 0),
    unknownCostItemCount: Number(raw.unknown_cost_item_count ?? 0),
    totalCostCents: parseOptionalMoneyCents(
      raw.total_cost_cents as number | string | null | undefined,
    ),
    profitCents: parseOptionalSignedMoneyCents(
      raw.profit_cents as number | string | null | undefined,
    ),
    carriedReservationDepositCents: parseMoneyCents(
      raw.carried_reservation_deposit_cents as number | string,
    ),
    directReceiptsGrossCents: parseMoneyCents(raw.direct_receipts_gross_cents as number | string),
    directReceiptsNetCashCents: parseMoneyCents(
      raw.direct_receipts_net_cash_cents as number | string,
    ),
    totalReceivableSettledCents: parseMoneyCents(
      raw.total_receivable_settled_cents as number | string,
    ),
    cancelledReceivableCents: parseMoneyCents(
      (raw.cancelled_receivable_cents as number | string | undefined) ?? 0,
    ),
    receivableRemainingCents: parseMoneyCents(raw.receivable_remaining_cents as number | string),
    receivableStatus: raw.receivable_status as SaleReceivableStatus,
    adjustedRevenueTotalCents: parseMoneyCents(
      (raw.adjusted_revenue_total_cents as number | string | undefined) ?? 0,
    ),
    effectiveChargedAmountCents: parseMoneyCents(
      (raw.effective_charged_amount_cents as number | string | undefined) ??
        (raw.charged_amount_cents as number | string),
    ),
    refundedAmountTotalCents: parseMoneyCents(
      (raw.refunded_amount_total_cents as number | string | undefined) ?? 0,
    ),
    refundableRemainingTotalCents: parseMoneyCents(
      (raw.refundable_remaining_total_cents as number | string | undefined) ??
        (raw.total_receivable_settled_cents as number | string),
    ),
    chargeRecoveredTotalCents: parseMoneyCents(
      (raw.charge_recovered_total_cents as number | string | undefined) ?? 0,
    ),
    returnedItemCount: Number(raw.returned_item_count ?? 0),
    adjustmentCount: Number(raw.adjustment_count ?? 0),
    refundCount: Number(raw.refund_count ?? 0),
    adjustmentStatus: (raw.adjustment_status as SaleAdjustmentSummaryStatus | undefined) ?? 'none',
    chargesWithheldTotalCents: parseMoneyCents(
      raw.charges_withheld_total_cents as number | string,
    ),
    chargesPaidSeparatelyTotalCents: parseMoneyCents(
      raw.charges_paid_separately_total_cents as number | string,
    ),
    chargesRemainingTotalCents: parseMoneyCents(
      raw.charges_remaining_total_cents as number | string,
    ),
    chargeSettlementStatus: raw.charge_settlement_status as SaleChargeSettlementSummaryStatus,
    totalCashCollectedCents: parseMoneyCents(raw.total_cash_collected_cents as number | string),
    netCashEffectCents: parseSignedMoneyCents(raw.net_cash_effect_cents as number | string),
    itemCount: Number(raw.item_count ?? 0),
    itemSkus: rawSkus.map((sku) => String(sku)),
    installmentCount: Number(raw.installment_count ?? 0),
    overdueInstallmentCount: Number(raw.overdue_installment_count ?? 0),
    nextDueDate: (raw.next_due_date as string | null) ?? null,
    notes: (raw.notes as string | null) ?? null,
    createdBy: (raw.created_by as string | null) ?? null,
    recordedAt: String(raw.recorded_at),
    updatedAt: String(raw.updated_at),
  }
}

function parseSaleTotals(raw: Record<string, unknown>): SaleTotalsSummary {
  return {
    totalCount: Number(raw.total_count ?? 0),
    directCount: Number(raw.direct_count ?? 0),
    reservationConversionCount: Number(raw.reservation_conversion_count ?? 0),
    openReceivableCount: Number(raw.open_receivable_count ?? 0),
    partiallyReceivedCount: Number(raw.partially_received_count ?? 0),
    receivedCount: Number(raw.received_count ?? 0),
    overdueReceivableCount: Number(raw.overdue_receivable_count ?? 0),
    pendingChargeCount: Number(raw.pending_charge_count ?? 0),
    completeCostSaleCount: Number(raw.complete_cost_sale_count ?? 0),
    incompleteCostSaleCount: Number(raw.incomplete_cost_sale_count ?? 0),
    grossTotalCents: parseAggregateMoneyCents(raw.gross_total_cents as string | number | bigint),
    discountTotalCents: parseAggregateMoneyCents(
      raw.discount_total_cents as string | number | bigint,
    ),
    chargedTotalCents: parseAggregateMoneyCents(
      raw.charged_total_cents as string | number | bigint,
    ),
    feeTotalCents: parseAggregateMoneyCents(raw.fee_total_cents as string | number | bigint),
    sellerFreightTotalCents: parseAggregateMoneyCents(
      raw.seller_freight_total_cents as string | number | bigint,
    ),
    netRevenueTotalCents: parseAggregateMoneyCents(
      raw.net_revenue_total_cents as string | number | bigint,
      { allowNegative: true },
    ),
    knownProfitTotalCents: parseAggregateMoneyCents(
      raw.known_profit_total_cents as string | number | bigint,
      { allowNegative: true },
    ),
    receivableRemainingTotalCents: parseAggregateMoneyCents(
      raw.receivable_remaining_total_cents as string | number | bigint,
    ),
    chargeRemainingTotalCents: parseAggregateMoneyCents(
      raw.charge_remaining_total_cents as string | number | bigint,
    ),
    cancelledReceivableTotalCents: parseAggregateMoneyCents(
      (raw.cancelled_receivable_total_cents as string | number | bigint | undefined) ?? 0,
    ),
    adjustedRevenueTotalCents: parseAggregateMoneyCents(
      (raw.adjusted_revenue_total_cents as string | number | bigint | undefined) ?? 0,
    ),
    refundedTotalCents: parseAggregateMoneyCents(
      (raw.refunded_total_cents as string | number | bigint | undefined) ?? 0,
    ),
    chargeRecoveredTotalCents: parseAggregateMoneyCents(
      (raw.charge_recovered_total_cents as string | number | bigint | undefined) ?? 0,
    ),
  }
}

function parseSaleLineItem(raw: Record<string, unknown>): SaleLineItem {
  return {
    id: String(raw.id),
    saleId: String(raw.sale_id),
    lineOrder: Number(raw.line_order),
    itemId: String(raw.item_id),
    sku: String(raw.sku),
    title: String(raw.title),
    category: String(raw.category),
    condition: raw.condition as ItemCondition,
    operationalStatusAfterSale: raw.operational_status_after_sale as ItemOperationalStatus,
    itemVersionAfterSale: Number(raw.item_version_after_sale),
    originAcquisitionId: (raw.origin_acquisition_id as string | null) ?? null,
    originExchangeId: (raw.origin_exchange_id as string | null) ?? null,
    originAcquisitionTitle: (raw.origin_acquisition_title as string | null) ?? null,
    originAcquisitionCompetenceDate:
      (raw.origin_acquisition_competence_date as string | null) ?? null,
    itemEntryDate: (raw.item_entry_date as string | null) ?? null,
    listedPriceCents: parseOptionalMoneyCents(
      raw.listed_price_cents as number | string | null | undefined,
    ),
    grossAmountCents: parseMoneyCents(raw.gross_amount_cents as number | string),
    discountAmountCents: parseMoneyCents(raw.discount_amount_cents as number | string),
    chargedAmountCents: parseMoneyCents(raw.charged_amount_cents as number | string),
    feeAmountCents: parseMoneyCents(raw.fee_amount_cents as number | string),
    sellerFreightAmountCents: parseMoneyCents(raw.seller_freight_amount_cents as number | string),
    allocatedChargesCents: parseMoneyCents(raw.allocated_charges_cents as number | string),
    netRevenueAmountCents: parseSignedMoneyCents(raw.net_revenue_amount_cents as number | string),
    costState: raw.cost_state as SaleLineCostState,
    costOrigin: raw.cost_origin as SaleLineCostOrigin,
    allocatedCostCents: parseOptionalMoneyCents(
      raw.allocated_cost_cents as number | string | null | undefined,
    ),
    directCostCents: parseMoneyCents(raw.direct_cost_cents as number | string),
    directCostEntryCount: Number(raw.direct_cost_entry_count ?? 0),
    totalCostCents: parseOptionalMoneyCents(
      raw.total_cost_cents as number | string | null | undefined,
    ),
    profitCents: parseOptionalSignedMoneyCents(
      raw.profit_cents as number | string | null | undefined,
    ),
    deliveryDate: String(raw.delivery_date),
    competenceYear: Number(raw.competence_year),
    competenceMonth: Number(raw.competence_month),
    itemCycleNumber: Number(raw.item_cycle_number ?? 1),
    returnedInAdjustmentId: (raw.returned_in_adjustment_id as string | null) ?? null,
    returnedEffectiveDate: (raw.returned_effective_date as string | null) ?? null,
    openedCycleNumber:
      raw.opened_cycle_number !== null && raw.opened_cycle_number !== undefined
        ? Number(raw.opened_cycle_number)
        : null,
    adjustedRevenueTotalCents: parseMoneyCents(
      (raw.adjusted_revenue_total_cents as number | string | undefined) ?? 0,
    ),
    remainingAdjustableRevenueCents: parseMoneyCents(
      (raw.remaining_adjustable_revenue_cents as number | string | undefined) ??
        (raw.charged_amount_cents as number | string),
    ),
  }
}

function parseConversionSource(
  raw: Record<string, unknown> | null | undefined,
): SaleConversionSourceSummary | null {
  if (!raw) return null
  return {
    reservationId: String(raw.reservation_id),
    reservationVersionBeforeConversion: Number(raw.reservation_version_before_conversion),
    reservationVersionAfterConversion: Number(raw.reservation_version_after_conversion),
    reservationExpiresOn: String(raw.reservation_expires_on),
    reservationAgreedAmountCents: parseMoneyCents(
      raw.reservation_agreed_amount_cents as number | string,
    ),
    reservationTotalReceivedCents: parseAggregateMoneyCents(
      raw.reservation_total_received_cents as string | number | bigint,
    ),
    reservationTotalRefundedCents: parseAggregateMoneyCents(
      raw.reservation_total_refunded_cents as string | number | bigint,
    ),
    reservationNetDepositCents: parseMoneyCents(
      raw.reservation_net_deposit_cents as number | string,
    ),
    convertedAt: String(raw.converted_at),
  }
}

function parseCarriedPayment(raw: Record<string, unknown>): SaleCarriedReservationPayment {
  const netApplied = parseMoneyCents(raw.net_applied_cents as number | string)
  const saleRefunded = parseMoneyCents(
    (raw.sale_refunded_amount_cents as number | string | undefined) ?? 0,
  )
  return {
    id: raw.id !== undefined && raw.id !== null ? String(raw.id) : undefined,
    reservationPaymentId: String(raw.reservation_payment_id),
    reservationId: String(raw.reservation_id),
    cashEntryId: String(raw.cash_entry_id),
    paymentKind: raw.payment_kind as ReservationPaymentKind,
    effectiveDate: String(raw.effective_date),
    originalAmountCents: parseMoneyCents(raw.original_amount_cents as number | string),
    refundedAmountCents: parseMoneyCents(raw.refunded_amount_cents as number | string),
    netAppliedCents: netApplied,
    saleRefundedAmountCents: saleRefunded,
    saleRefundableRemainingCents: parseMoneyCents(
      (raw.sale_refundable_remaining_cents as number | string | undefined) ??
        Math.max(0, netApplied - saleRefunded),
    ),
    paymentMethod: (raw.payment_method as PaymentMethod | null) ?? null,
    reconciliationStatus: (raw.reconciliation_status as ReconciliationStatus) ?? 'unreconciled',
    notes: (raw.notes as string | null) ?? null,
    recordedAt: String(raw.recorded_at),
  }
}

function parseSaleInstallment(raw: Record<string, unknown>): SaleReceivableInstallmentItem {
  return {
    id: String(raw.id),
    saleId: String(raw.sale_id),
    sequenceNumber: Number(raw.sequence_number),
    label: (raw.label as string | null) ?? null,
    dueDate: String(raw.due_date),
    expectedAmountCents: parseMoneyCents(raw.expected_amount_cents as number | string),
    receivedAmountCents: parseMoneyCents(raw.received_amount_cents as number | string),
    remainingAmountCents: parseMoneyCents(raw.remaining_amount_cents as number | string),
    status: raw.status as SaleInstallmentStatus,
    isOverdue: Boolean(raw.is_overdue),
    notes: (raw.notes as string | null) ?? null,
  }
}

function parseSaleReceipt(raw: Record<string, unknown>): SaleReceiptItem {
  const gross = parseMoneyCents(raw.gross_amount_cents as number | string)
  const refunded = parseMoneyCents(
    (raw.refunded_amount_cents as number | string | undefined) ?? 0,
  )
  return {
    id: String(raw.id),
    saleId: String(raw.sale_id),
    cashEntryId: (raw.cash_entry_id as string | null) ?? null,
    installmentId: (raw.installment_id as string | null) ?? null,
    grossAmountCents: gross,
    withheldFeeCents: parseMoneyCents(raw.withheld_fee_cents as number | string),
    withheldFeeChargeId: (raw.withheld_fee_charge_id as string | null) ?? null,
    withheldFreightCents: parseMoneyCents(raw.withheld_freight_cents as number | string),
    withheldFreightChargeId: (raw.withheld_freight_charge_id as string | null) ?? null,
    netCashInflowCents: parseMoneyCents(raw.net_cash_inflow_cents as number | string),
    refundedAmountCents: refunded,
    refundableRemainingCents: parseMoneyCents(
      (raw.refundable_remaining_cents as number | string | undefined) ??
        Math.max(0, gross - refunded),
    ),
    effectiveDate: String(raw.effective_date),
    paymentMethod: (raw.payment_method as PaymentMethod | null) ?? null,
    reconciliationStatus: (raw.reconciliation_status as ReconciliationStatus) ?? 'unreconciled',
    notes: (raw.notes as string | null) ?? null,
    actorUserId: (raw.actor_user_id as string | null) ?? null,
    actorSource: (raw.actor_source as ActorSource) ?? 'user',
    recordedAt: String(raw.recorded_at),
  }
}

function parseSaleCharge(raw: Record<string, unknown>): SaleChargeSummary {
  const settled = parseMoneyCents(raw.settled_amount_cents as number | string)
  const recovered = parseMoneyCents(
    (raw.recovered_amount_cents as number | string | undefined) ?? 0,
  )
  return {
    id: String(raw.id),
    saleId: String(raw.sale_id),
    chargeKind: raw.charge_kind as SaleChargeKind,
    description: String(raw.description),
    counterpartyName: (raw.counterparty_name as string | null) ?? null,
    dueDate: (raw.due_date as string | null) ?? null,
    originalAmountCents: parseMoneyCents(raw.original_amount_cents as number | string),
    withheldAmountCents: parseMoneyCents(raw.withheld_amount_cents as number | string),
    paidSeparatelyCents: parseMoneyCents(raw.paid_separately_cents as number | string),
    settledAmountCents: settled,
    remainingAmountCents: parseMoneyCents(raw.remaining_amount_cents as number | string),
    status: raw.status as SaleChargeStatus,
    isOverdue: Boolean(raw.is_overdue),
    settlementCount: Number(raw.settlement_count ?? 0),
    recoveredAmountCents: recovered,
    recoverableRemainingCents: parseMoneyCents(
      (raw.recoverable_remaining_cents as number | string | undefined) ??
        Math.max(0, settled - recovered),
    ),
  }
}

function parseSaleChargeSettlement(raw: Record<string, unknown>): SaleChargeSettlementItem {
  return {
    id: String(raw.id),
    saleId: String(raw.sale_id),
    chargeId: String(raw.charge_id),
    chargeKind: raw.charge_kind as SaleChargeKind,
    cashEntryId: String(raw.cash_entry_id),
    amountCents: parseMoneyCents(raw.amount_cents as number | string),
    effectiveDate: String(raw.effective_date),
    paymentMethod: (raw.payment_method as PaymentMethod | null) ?? null,
    reconciliationStatus: (raw.reconciliation_status as ReconciliationStatus) ?? 'unreconciled',
    notes: (raw.notes as string | null) ?? null,
    actorUserId: (raw.actor_user_id as string | null) ?? null,
    actorSource: (raw.actor_source as ActorSource) ?? 'user',
    recordedAt: String(raw.recorded_at),
  }
}

function parseSaleAdjustmentLine(raw: Record<string, unknown>): SaleAdjustmentLineItem {
  return {
    id: String(raw.id),
    adjustmentId: String(raw.adjustment_id),
    saleId: String(raw.sale_id),
    saleLineId: String(raw.sale_line_id),
    itemId: String(raw.item_id),
    sku: String(raw.sku),
    title: String(raw.title),
    originalItemCycleNumber: Number(raw.original_item_cycle_number ?? 1),
    physicalReturn: Boolean(raw.physical_return),
    openedCycleNumber:
      raw.opened_cycle_number !== null && raw.opened_cycle_number !== undefined
        ? Number(raw.opened_cycle_number)
        : null,
    itemVersionBeforeReturn:
      raw.item_version_before_return !== null && raw.item_version_before_return !== undefined
        ? Number(raw.item_version_before_return)
        : null,
    itemVersionAfterReturn:
      raw.item_version_after_return !== null && raw.item_version_after_return !== undefined
        ? Number(raw.item_version_after_return)
        : null,
    revenueAdjustmentCents: parseMoneyCents(raw.revenue_adjustment_cents as number | string),
    costState: raw.cost_state as SaleAdjustmentLineCostState,
    reintegratedCostCents: parseOptionalMoneyCents(
      raw.reintegrated_cost_cents as number | string | null | undefined,
    ),
    profitImpactCents: parseOptionalSignedMoneyCents(
      raw.profit_impact_cents as number | string | null | undefined,
    ),
    effectiveDate: String(raw.effective_date),
    competenceYear: Number(raw.competence_year),
    competenceMonth: Number(raw.competence_month),
    recordedAt: String(raw.recorded_at),
  }
}

function parseSaleAdjustment(raw: Record<string, unknown>): SaleAdjustmentItem {
  const rawLines = Array.isArray(raw.lines) ? raw.lines : []
  return {
    id: String(raw.id),
    saleId: String(raw.sale_id),
    adjustmentKind: raw.adjustment_kind as SaleAdjustmentKind,
    effectiveDate: String(raw.effective_date),
    competenceYear: Number(raw.competence_year),
    competenceMonth: Number(raw.competence_month),
    reason: String(raw.reason),
    notes: (raw.notes as string | null) ?? null,
    affectedLineCount: Number(raw.affected_line_count ?? rawLines.length),
    returnedItemCount: Number(raw.returned_item_count ?? 0),
    revenueAdjustmentCents: parseMoneyCents(raw.revenue_adjustment_cents as number | string),
    cancelledReceivableCents: parseMoneyCents(raw.cancelled_receivable_cents as number | string),
    costCompleteness: raw.cost_completeness as SaleAdjustmentCostCompleteness,
    reintegratedCostCents: parseOptionalMoneyCents(
      raw.reintegrated_cost_cents as number | string | null | undefined,
    ),
    profitImpactCents: parseOptionalSignedMoneyCents(
      raw.profit_impact_cents as number | string | null | undefined,
    ),
    actorUserId: (raw.actor_user_id as string | null) ?? null,
    actorSource: (raw.actor_source as ActorSource) ?? 'user',
    recordedAt: String(raw.recorded_at),
    lines: rawLines.map((entry) => parseSaleAdjustmentLine(entry as Record<string, unknown>)),
  }
}

function parseSaleRefund(raw: Record<string, unknown>): SaleRefundItem {
  return {
    id: String(raw.id),
    saleId: String(raw.sale_id),
    saleAdjustmentId: (raw.sale_adjustment_id as string | null) ?? null,
    sourceKind: raw.source_kind as SaleRefundSourceKind,
    saleReceiptId: (raw.sale_receipt_id as string | null) ?? null,
    carriedReservationPaymentId: (raw.carried_reservation_payment_id as string | null) ?? null,
    originReservationPaymentId: (raw.origin_reservation_payment_id as string | null) ?? null,
    cashEntryId: String(raw.cash_entry_id),
    amountCents: parseMoneyCents(raw.amount_cents as number | string),
    effectiveDate: String(raw.effective_date),
    paymentMethod: (raw.payment_method as PaymentMethod | null) ?? null,
    reconciliationStatus: (raw.reconciliation_status as ReconciliationStatus) ?? 'unreconciled',
    reason: String(raw.reason),
    notes: (raw.notes as string | null) ?? null,
    actorUserId: (raw.actor_user_id as string | null) ?? null,
    actorSource: (raw.actor_source as ActorSource) ?? 'user',
    recordedAt: String(raw.recorded_at),
  }
}

function parseSaleChargeRecovery(raw: Record<string, unknown>): SaleChargeRecoveryItem {
  return {
    id: String(raw.id),
    saleId: String(raw.sale_id),
    saleAdjustmentId: (raw.sale_adjustment_id as string | null) ?? null,
    chargeId: String(raw.charge_id),
    chargeKind: raw.charge_kind as SaleChargeKind,
    cashEntryId: String(raw.cash_entry_id),
    amountCents: parseMoneyCents(raw.amount_cents as number | string),
    effectiveDate: String(raw.effective_date),
    competenceYear: Number(raw.competence_year),
    competenceMonth: Number(raw.competence_month),
    paymentMethod: (raw.payment_method as PaymentMethod | null) ?? null,
    reconciliationStatus: (raw.reconciliation_status as ReconciliationStatus) ?? 'unreconciled',
    reason: String(raw.reason),
    creditReference: (raw.credit_reference as string | null) ?? null,
    notes: (raw.notes as string | null) ?? null,
    actorUserId: (raw.actor_user_id as string | null) ?? null,
    actorSource: (raw.actor_source as ActorSource) ?? 'user',
    recordedAt: String(raw.recorded_at),
  }
}

function parseEligibleReservationSummary(
  raw: Record<string, unknown>,
): EligibleSaleReservationSummary {
  const rawSkus = Array.isArray(raw.item_skus) ? raw.item_skus : []
  return {
    reservationId: String(raw.reservation_id),
    version: Number(raw.version ?? 1),
    expiresOn: String(raw.expires_on),
    customerName: (raw.customer_name as string | null) ?? null,
    customerContact: (raw.customer_contact as string | null) ?? null,
    agreedAmountCents: parseMoneyCents(raw.agreed_amount_cents as number | string),
    totalReceivedCents: parseAggregateMoneyCents(
      raw.total_received_cents as string | number | bigint,
    ),
    totalRefundedCents: parseAggregateMoneyCents(
      raw.total_refunded_cents as string | number | bigint,
    ),
    netDepositCents: parseMoneyCents(raw.net_deposit_cents as number | string),
    itemCount: Number(raw.item_count ?? 0),
    itemSkus: rawSkus.map((sku) => String(sku)),
    paymentCount: Number(raw.payment_count ?? 0),
    notes: (raw.notes as string | null) ?? null,
    recordedAt: String(raw.recorded_at),
  }
}

function parseReservationSummaryForConversion(raw: Record<string, unknown>): ReservationSummary {
  const rawSkus = Array.isArray(raw.item_skus) ? raw.item_skus : []
  return {
    id: String(raw.id),
    companyId: String(raw.company_id),
    status: raw.status as ReservationStatus,
    displayState: raw.display_state as ReservationDisplayState,
    isExpiredPending: Boolean(raw.is_expired_pending),
    version: Number(raw.version ?? 1),
    customerName: (raw.customer_name as string | null) ?? null,
    customerContact: (raw.customer_contact as string | null) ?? null,
    currencyCode: (raw.currency_code as CurrencyCode) ?? 'BRL',
    agreedAmountCents: parseMoneyCents(raw.agreed_amount_cents as number | string),
    totalReceivedCents: parseAggregateMoneyCents(
      raw.total_received_cents as string | number | bigint,
    ),
    totalRefundedCents: parseAggregateMoneyCents(
      raw.total_refunded_cents as string | number | bigint,
    ),
    netReceivedCents: parseMoneyCents(raw.net_received_cents as number | string),
    retainedAmountCents: parseMoneyCents(raw.retained_amount_cents as number | string),
    remainingAgreedCents: parseMoneyCents(raw.remaining_agreed_cents as number | string),
    unsettledDepositCents: parseMoneyCents(raw.unsettled_deposit_cents as number | string),
    depositHandlingStatus: raw.deposit_handling_status as ReservationDepositHandlingStatus,
    expiresOn: String(raw.expires_on),
    itemCount: Number(raw.item_count ?? 0),
    itemSkus: rawSkus.map((sku) => String(sku)),
    installmentCount: Number(raw.installment_count ?? 0),
    overdueInstallmentCount: Number(raw.overdue_installment_count ?? 0),
    nextDueDate: (raw.next_due_date as string | null) ?? null,
    notes: (raw.notes as string | null) ?? null,
    closedAt: (raw.closed_at as string | null) ?? null,
    closedAction: (raw.closed_action as ReservationCloseAction | null) ?? null,
    closedReason: (raw.closed_reason as string | null) ?? null,
    closedBy: (raw.closed_by as string | null) ?? null,
    convertedSaleId: (raw.converted_sale_id as string | null) ?? null,
    convertedAt: (raw.converted_at as string | null) ?? null,
    convertedBy: (raw.converted_by as string | null) ?? null,
    createdBy: (raw.created_by as string | null) ?? null,
    recordedAt: String(raw.recorded_at),
    updatedAt: String(raw.updated_at),
  }
}

function parseReservationItemSnapshot(raw: Record<string, unknown>): ReservationItemSnapshot {
  return {
    reservationItemId: String(raw.reservation_item_id),
    itemId: String(raw.item_id),
    sku: String(raw.sku),
    title: String(raw.title),
    category: String(raw.category),
    condition: raw.condition as ItemCondition,
    operationalStatus: raw.operational_status as ItemOperationalStatus,
    itemVersion: Number(raw.item_version ?? 1),
    originAcquisitionId: (raw.origin_acquisition_id as string | null) ?? null,
    originAcquisitionTitle: (raw.origin_acquisition_title as string | null) ?? null,
    allocatedCostCents: parseOptionalMoneyCents(
      raw.allocated_cost_cents as number | string | null | undefined,
    ),
    directCostCents: parseMoneyCents(raw.direct_cost_cents as number | string),
    totalCostCents: parseOptionalMoneyCents(
      raw.total_cost_cents as number | string | null | undefined,
    ),
    listedPriceCents: parseOptionalMoneyCents(
      raw.listed_price_cents as number | string | null | undefined,
    ),
    reservedAt: String(raw.reserved_at),
    releasedAt: (raw.released_at as string | null) ?? null,
  }
}

function parseReservationPaymentItem(raw: Record<string, unknown>): ReservationPaymentItem {
  return {
    id: String(raw.id),
    reservationId: String(raw.reservation_id),
    cashEntryId: String(raw.cash_entry_id),
    installmentId: (raw.installment_id as string | null) ?? null,
    paymentKind: raw.payment_kind as ReservationPaymentKind,
    amountCents: parseMoneyCents(raw.amount_cents as number | string),
    refundedAmountCents: parseMoneyCents(raw.refunded_amount_cents as number | string),
    refundableRemainingCents: parseMoneyCents(raw.refundable_remaining_cents as number | string),
    effectiveDate: String(raw.effective_date),
    paymentMethod: (raw.payment_method as PaymentMethod | null) ?? null,
    reconciliationStatus: (raw.reconciliation_status as ReconciliationStatus) ?? 'unreconciled',
    notes: (raw.notes as string | null) ?? null,
    actorUserId: (raw.actor_user_id as string | null) ?? null,
    actorSource: (raw.actor_source as ActorSource) ?? 'user',
    recordedAt: String(raw.recorded_at),
  }
}

function parseReservationRefundItem(raw: Record<string, unknown>): ReservationRefundItem {
  return {
    id: String(raw.id),
    reservationId: String(raw.reservation_id),
    paymentId: String(raw.payment_id),
    cashEntryId: String(raw.cash_entry_id),
    amountCents: parseMoneyCents(raw.amount_cents as number | string),
    effectiveDate: String(raw.effective_date),
    paymentMethod: (raw.payment_method as PaymentMethod | null) ?? null,
    reconciliationStatus: (raw.reconciliation_status as ReconciliationStatus) ?? 'unreconciled',
    reason: (raw.reason as string | null) ?? null,
    notes: (raw.notes as string | null) ?? null,
    actorUserId: (raw.actor_user_id as string | null) ?? null,
    actorSource: (raw.actor_source as ActorSource) ?? 'user',
    recordedAt: String(raw.recorded_at),
  }
}

function parseReservationInstallmentItem(raw: Record<string, unknown>): ReservationInstallmentItem {
  return {
    id: String(raw.id),
    reservationId: String(raw.reservation_id),
    sequenceNumber: Number(raw.sequence_number),
    label: (raw.label as string | null) ?? null,
    dueDate: String(raw.due_date),
    expectedAmountCents: parseMoneyCents(raw.expected_amount_cents as number | string),
    receivedAmountCents: parseMoneyCents(raw.received_amount_cents as number | string),
    remainingAmountCents: parseMoneyCents(raw.remaining_amount_cents as number | string),
    status: raw.status as ReservationInstallmentStatus,
    isOverdue: Boolean(raw.is_overdue),
    notes: (raw.notes as string | null) ?? null,
  }
}

function parseConfirmSaleResult(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): ConfirmSaleResult {
  const rawItemIds = Array.isArray(payload.item_ids) ? payload.item_ids : []
  const rawCsIds = Array.isArray(payload.initial_charge_settlement_ids)
    ? payload.initial_charge_settlement_ids
    : []
  return {
    replayed,
    executionId,
    saleId: String(payload.sale_id),
    originKind: payload.origin_kind as SaleOriginKind,
    originReservationId: (payload.origin_reservation_id as string | null) ?? null,
    status: payload.status as SaleStatus,
    version: Number(payload.version ?? 1),
    deliveryDate: String(payload.delivery_date),
    competenceYear: Number(payload.competence_year),
    competenceMonth: Number(payload.competence_month),
    itemCount: Number(payload.item_count ?? rawItemIds.length),
    itemIds: rawItemIds.map((id) => String(id)),
    grossAmountCents: parseMoneyCents(payload.gross_amount_cents as number | string),
    discountAmountCents: parseMoneyCents(payload.discount_amount_cents as number | string),
    chargedAmountCents: parseMoneyCents(payload.charged_amount_cents as number | string),
    feeAmountCents: parseMoneyCents(payload.fee_amount_cents as number | string),
    sellerFreightAmountCents: parseMoneyCents(
      payload.seller_freight_amount_cents as number | string,
    ),
    netRevenueAmountCents: parseSignedMoneyCents(
      payload.net_revenue_amount_cents as number | string,
    ),
    costCompleteness: payload.cost_completeness as SaleCostCompleteness,
    totalCostCents: parseOptionalMoneyCents(
      payload.total_cost_cents as number | string | null | undefined,
    ),
    profitCents: parseOptionalSignedMoneyCents(
      payload.profit_cents as number | string | null | undefined,
    ),
    carriedReservationDepositCents: parseMoneyCents(
      payload.carried_reservation_deposit_cents as number | string,
    ),
    carriedReservationPaymentCount: Number(payload.carried_reservation_payment_count ?? 0),
    initialReceiptId: (payload.initial_receipt_id as string | null) ?? null,
    initialReceiptCashEntryId: (payload.initial_receipt_cash_entry_id as string | null) ?? null,
    initialReceiptGrossCents: parseOptionalMoneyCents(
      payload.initial_receipt_gross_cents as number | string | null | undefined,
    ),
    initialReceiptNetCashCents: parseOptionalMoneyCents(
      payload.initial_receipt_net_cash_cents as number | string | null | undefined,
    ),
    initialChargeSettlementIds: rawCsIds.map((id) => String(id)),
    receivableRemainingCents: parseMoneyCents(payload.receivable_remaining_cents as number | string),
    receivableStatus: payload.receivable_status as SaleReceivableStatus,
    chargesRemainingTotalCents: parseMoneyCents(
      payload.charges_remaining_total_cents as number | string,
    ),
    chargeSettlementStatus: payload.charge_settlement_status as SaleChargeSettlementSummaryStatus,
    recordedAt: String(payload.recorded_at),
  }
}

function parseRecordReceiptResult(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): RecordSaleReceiptResult {
  return {
    replayed,
    executionId,
    receiptId: String(payload.receipt_id),
    cashEntryId: (payload.cash_entry_id as string | null) ?? null,
    saleId: String(payload.sale_id),
    installmentId: (payload.installment_id as string | null) ?? null,
    grossAmountCents: parseMoneyCents(payload.gross_amount_cents as number | string),
    withheldFeeCents: parseMoneyCents(payload.withheld_fee_cents as number | string),
    withheldFreightCents: parseMoneyCents(payload.withheld_freight_cents as number | string),
    netCashInflowCents: parseMoneyCents(payload.net_cash_inflow_cents as number | string),
    effectiveDate: String(payload.effective_date),
    paymentMethod: (payload.payment_method as PaymentMethod | null) ?? null,
    totalReceivableSettledCents: parseMoneyCents(
      payload.total_receivable_settled_cents as number | string,
    ),
    receivableRemainingCents: parseMoneyCents(payload.receivable_remaining_cents as number | string),
    receivableStatus: payload.receivable_status as SaleReceivableStatus,
    chargesRemainingTotalCents: parseMoneyCents(
      payload.charges_remaining_total_cents as number | string,
    ),
    chargeSettlementStatus: payload.charge_settlement_status as SaleChargeSettlementSummaryStatus,
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    recordedAt: String(payload.recorded_at),
  }
}

function parseRecordChargeSettlementResult(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): RecordSaleChargeSettlementResult {
  return {
    replayed,
    executionId,
    settlementId: String(payload.settlement_id),
    cashEntryId: String(payload.cash_entry_id),
    saleId: String(payload.sale_id),
    chargeId: String(payload.charge_id),
    chargeKind: payload.charge_kind as SaleChargeKind,
    amountCents: parseMoneyCents(payload.amount_cents as number | string),
    effectiveDate: String(payload.effective_date),
    paymentMethod: (payload.payment_method as PaymentMethod | null) ?? null,
    chargeSettledTotalCents: parseMoneyCents(payload.charge_settled_total_cents as number | string),
    chargeRemainingCents: parseMoneyCents(payload.charge_remaining_cents as number | string),
    chargeStatus: payload.charge_status as SaleChargeStatus,
    saleChargesRemainingTotalCents: parseMoneyCents(
      payload.sale_charges_remaining_total_cents as number | string,
    ),
    saleChargeSettlementStatus:
      payload.sale_charge_settlement_status as SaleChargeSettlementSummaryStatus,
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    recordedAt: String(payload.recorded_at),
  }
}

function parseRecordSaleAdjustmentResult(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): RecordSaleAdjustmentResult {
  const rawReturned = Array.isArray(payload.returned_items) ? payload.returned_items : []
  const returnedItems: ReturnedSaleItemCycleReceipt[] = rawReturned.map((entry) => {
    const row = entry as Record<string, unknown>
    return {
      saleLineId: String(row.sale_line_id),
      itemId: String(row.item_id),
      previousCycleNumber: Number(row.previous_cycle_number),
      openedCycleNumber: Number(row.opened_cycle_number),
      itemVersionAfterReturn: Number(row.item_version_after_return),
    }
  })

  return {
    replayed,
    executionId,
    adjustmentId: String(payload.adjustment_id),
    saleId: String(payload.sale_id),
    adjustmentKind: payload.adjustment_kind as SaleAdjustmentKind,
    effectiveDate: String(payload.effective_date),
    competenceYear: Number(payload.competence_year),
    competenceMonth: Number(payload.competence_month),
    affectedLineCount: Number(payload.affected_line_count ?? 0),
    returnedItemCount: Number(payload.returned_item_count ?? returnedItems.length),
    revenueAdjustmentCents: parseMoneyCents(payload.revenue_adjustment_cents as number | string),
    cancelledReceivableCents: parseMoneyCents(
      payload.cancelled_receivable_cents as number | string,
    ),
    costCompleteness: payload.cost_completeness as SaleAdjustmentCostCompleteness,
    reintegratedCostCents: parseOptionalMoneyCents(
      payload.reintegrated_cost_cents as number | string | null | undefined,
    ),
    profitImpactCents: parseOptionalSignedMoneyCents(
      payload.profit_impact_cents as number | string | null | undefined,
    ),
    returnedItems,
    receivableRemainingCents: parseMoneyCents(
      payload.receivable_remaining_cents as number | string,
    ),
    receivableStatus: payload.receivable_status as SaleReceivableStatus,
    cancelledReceivableTotalCents: parseMoneyCents(
      payload.cancelled_receivable_total_cents as number | string,
    ),
    adjustedRevenueTotalCents: parseMoneyCents(
      payload.adjusted_revenue_total_cents as number | string,
    ),
    refundableRemainingTotalCents: parseMoneyCents(
      payload.refundable_remaining_total_cents as number | string,
    ),
    adjustmentStatus: payload.adjustment_status as SaleAdjustmentSummaryStatus,
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    recordedAt: String(payload.recorded_at),
  }
}

function parseRecordSaleRefundResult(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): RecordSaleRefundResult {
  return {
    replayed,
    executionId,
    refundId: String(payload.refund_id),
    cashEntryId: String(payload.cash_entry_id),
    saleId: String(payload.sale_id),
    saleAdjustmentId: (payload.sale_adjustment_id as string | null) ?? null,
    sourceKind: payload.source_kind as SaleRefundSourceKind,
    saleReceiptId: (payload.sale_receipt_id as string | null) ?? null,
    carriedReservationPaymentId: (payload.carried_reservation_payment_id as string | null) ?? null,
    originReservationPaymentId: (payload.origin_reservation_payment_id as string | null) ?? null,
    amountCents: parseMoneyCents(payload.amount_cents as number | string),
    effectiveDate: String(payload.effective_date),
    paymentMethod: (payload.payment_method as PaymentMethod | null) ?? null,
    reason: String(payload.reason),
    sourceRefundedTotalCents: parseMoneyCents(
      payload.source_refunded_total_cents as number | string,
    ),
    sourceRefundableRemainingCents: parseMoneyCents(
      payload.source_refundable_remaining_cents as number | string,
    ),
    saleRefundedTotalCents: parseMoneyCents(payload.sale_refunded_total_cents as number | string),
    saleRefundableRemainingCents: parseMoneyCents(
      payload.sale_refundable_remaining_cents as number | string,
    ),
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    recordedAt: String(payload.recorded_at),
  }
}

function parseRecordSaleChargeRecoveryResult(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): RecordSaleChargeRecoveryResult {
  return {
    replayed,
    executionId,
    recoveryId: String(payload.recovery_id),
    cashEntryId: String(payload.cash_entry_id),
    saleId: String(payload.sale_id),
    saleAdjustmentId: (payload.sale_adjustment_id as string | null) ?? null,
    chargeId: String(payload.charge_id),
    chargeKind: payload.charge_kind as SaleChargeKind,
    amountCents: parseMoneyCents(payload.amount_cents as number | string),
    effectiveDate: String(payload.effective_date),
    competenceYear: Number(payload.competence_year),
    competenceMonth: Number(payload.competence_month),
    paymentMethod: (payload.payment_method as PaymentMethod | null) ?? null,
    reason: String(payload.reason),
    creditReference: (payload.credit_reference as string | null) ?? null,
    chargeRecoveredTotalCents: parseMoneyCents(
      payload.charge_recovered_total_cents as number | string,
    ),
    chargeRecoverableRemainingCents: parseMoneyCents(
      payload.charge_recoverable_remaining_cents as number | string,
    ),
    saleChargeRecoveredTotalCents: parseMoneyCents(
      payload.sale_charge_recovered_total_cents as number | string,
    ),
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    recordedAt: String(payload.recorded_at),
  }
}

export function createSupabaseSalesService(
  client: SupabaseClient,
  inventoryServiceOverride?: InventoryService,
): SalesService & SalesAdjustmentOperations & WarrantyOperations & WarrantyCostOperations {
  const inventoryService = inventoryServiceOverride ?? createSupabaseInventoryService(client)

  return {
    async queryWarrantyCosts(companyId, saleId) {
      const fallback = 'Não foi possível consultar os custos do atendimento.'
      try {
        const { data, error } = await client.rpc('query_warranty_costs', {
          p_company_id: companyId, p_sale_id: saleId,
        }).returns<WarrantyCost[]>()
        if (error) return mapSupabaseSaleError(error, fallback)
        if (!Array.isArray(data)) return { ok: false, code: 'unknown', message: fallback }
        return { ok: true, data }
      } catch {
        return { ok: false, code: 'network', message: fallback }
      }
    },

    async manageWarrantyCost(target, key, event) {
      const fallback = 'Não foi possível confirmar o registro do custo.'
      try {
        const { data, error } = await client.rpc('manage_warranty_cost', {
          p_company_id: target.companyId, p_sale_id: target.saleId, p_case_id: target.caseId,
          p_idempotency_key: key, p_event: event,
        })
        if (error?.message === 'warranty_cost_not_open') return {
          ok: false, code: 'version_conflict',
          message: 'O custo mudou. Atualize a ficha para conferir o saldo e a situação.',
        }
        if (error?.message === 'invalid_warranty_cost') return {
          ok: false, code: 'validation',
          message: 'Confira a data, o valor, a descrição e os dados de pagamento.',
        }
        if (error) return mapSupabaseSaleError(error, fallback)
        if (data?.companyId !== target.companyId || typeof data.id !== 'string') {
          return { ok: false, code: 'unknown', message: fallback }
        }
        return { ok: true, data: null }
      } catch {
        return { ok: false, code: 'network', message: fallback }
      }
    },

    async checkWarrantyCost(companyId, key, abandon = false) {
      const fallback = 'Não foi possível verificar o registro do custo.'
      try {
        const { data, error } = await client.rpc(abandon ? 'abandon_idempotent_command' : 'get_idempotent_command_result', {
          p_company_id: companyId, p_command_type: 'manage_warranty_cost', p_idempotency_key: key,
        }).returns<(RpcReconcileRow & Partial<RpcAbandonRow>)[]>()
        if (error) return mapSupabaseSaleError(error, fallback)
        const row = Array.isArray(data) ? data[0] : undefined
        const status = abandon ? row?.outcome : row?.command_status
        if (!status) return { ok: false, code: 'unknown', message: fallback }
        return { ok: true, data: (status === 'completed' ? 'committed' : status) satisfies WarrantyCostLookup }
      } catch {
        return { ok: false, code: 'network', message: fallback }
      }
    },

    async queryWarranties(companyId, { saleId, filter, offset }) {
      const fallback = 'Não foi possível consultar as garantias.'
      try {
        const { data: response, error } = await client.rpc('query_sale_warranties', {
          p_company_id: companyId,
          p_sale_id: saleId ?? null,
          p_filter: filter ?? 'all',
          p_offset: offset ?? 0,
        })
        const data = response as unknown as WarrantyPage | null
        if (error) return mapSupabaseSaleError(error, fallback)
        if (!data || !Array.isArray(data.items) || (saleId && (
          data.items[0]?.saleId !== saleId || !Array.isArray(data.history) ||
          !Array.isArray(data.cases) || !Array.isArray(data.returnedIds)
        ))) return { ok: false, code: 'unknown', message: fallback }
        return { ok: true, data }
      } catch {
        return { ok: false, code: 'network', message: fallback }
      }
    },

    async recordWarranty(input) {
      const fallback = 'Verifique se o registro de garantia foi gravado antes de reenviar.'
      try {
        const { data, error } = await client.rpc('record_sale_warranty', {
          p_company_id: input.companyId,
          p_sale_id: input.saleId,
          p_sale_version: input.saleVersion,
          p_expected_revision: input.expectedRevision,
          p_idempotency_key: input.idempotencyKey,
          p_event: input.event,
        }).returns<RpcCommandRow[]>()
        if (error) {
          if (error.code === 'P0411') {
            return { ok: false, code: 'version_conflict', message: 'A garantia ou a venda mudou. Revise os dados atualizados antes de tentar de novo.' }
          }
          return mapSupabaseSaleError(error, fallback)
        }
        const row = Array.isArray(data) ? data[0] : undefined
        if (!row?.response_payload) return { ok: false, code: 'unknown', message: fallback }
        return { ok: true, data: warrantyReceipt(row.replayed, row.execution_id, row.response_payload) }
      } catch {
        return { ok: false, code: 'unknown', message: fallback }
      }
    },

    async listLegacySales(companyId, { month, search, after }) {
      const fallback = 'Não foi possível consultar o histórico das planilhas.'
      try {
        const { data, error } = await client.rpc('query_legacy_sales', {
          p_company_id: companyId,
          p_month: month || null,
          p_search: search.trim() || null,
          p_after: after,
        })
        if (error) return mapSupabaseSaleError(error, fallback)
        if (data?.companyId !== companyId || !Array.isArray(data.items) || !data.totals) {
          return { ok: false, code: 'unknown', message: fallback }
        }
        const cents = (value: string | null) => value === null ? null : parseAggregateMoneyCents(value)
        const { totals } = data
        type RawItem = Omit<LegacySalesPage['items'][number], 'costCents' | 'revenueCents'> & {
          costCents: string | null
          revenueCents: string
        }
        return {
          ok: true,
          data: {
            companyId,
            nextAfter: data.nextAfter,
            totals: {
              sales: totals.sales,
              missingCost: totals.missingCost,
              revenueCents: cents(totals.revenueCents),
              costCents: cents(totals.costCents),
              profitCents: totals.profitCents === null ? null
                : parseAggregateMoneyCents(totals.profitCents, { allowNegative: true }),
            },
            items: data.items.map((row: RawItem) => ({
              ...row,
              costCents: cents(row.costCents),
              revenueCents: parseAggregateMoneyCents(row.revenueCents),
            })),
          },
        }
      } catch {
        return { ok: false, code: 'network', message: fallback }
      }
    },

    async listSales(
      companyId: string,
      query?: Partial<SaleListQuery>,
    ): Promise<SaleResult<SaleListPage>> {
      const merged: SaleListQuery = {
        ...DEFAULT_SALE_LIST_QUERY,
        ...query,
      }
      const limit = Math.min(Math.max(1, merged.limit || SALE_PAGE_SIZE), MAX_SALE_PAGE_SIZE)
      const page = Math.max(0, Math.trunc(merged.page || 0))
      const offset = page * limit

      try {
        const { data, error } = await client.rpc('query_company_sales', {
          p_company_id: companyId,
          p_receivable_status:
            merged.receivableStatus === 'all' ? null : merged.receivableStatus,
          p_origin_kind: merged.originKind === 'all' ? null : merged.originKind,
          p_charge_status: merged.chargeStatus === 'all' ? null : merged.chargeStatus,
          p_cost_completeness:
            merged.costCompleteness === 'all' ? null : merged.costCompleteness,
          p_date_from: merged.dateFrom.trim() || null,
          p_date_to: merged.dateTo.trim() || null,
          p_search: merged.search.trim() || null,
          p_limit: limit,
          p_offset: offset,
        })

        if (error) {
          return mapSupabaseSaleError(
            error,
            'Não foi possível consultar a lista de vendas desta empresa.',
          )
        }

        const raw = data as Record<string, unknown> | null
        if (!raw) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta vazia ao consultar as vendas.',
          }
        }

        const rawItems = Array.isArray(raw.items) ? raw.items : []
        return {
          ok: true,
          data: {
            companyId: String(raw.company_id),
            businessDate: String(raw.business_date),
            timezone: String(raw.timezone),
            totals: parseSaleTotals((raw.totals as Record<string, unknown>) ?? {}),
            filteredTotalCount: Number(raw.filtered_total_count ?? 0),
            limit: Number(raw.limit ?? limit),
            offset: Number(raw.offset ?? offset),
            hasMore: Boolean(raw.has_more),
            items: rawItems.map((entry) => parseSaleSummary(entry as Record<string, unknown>)),
          },
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível consultar as vendas.',
        )
      }
    },

    async getSaleDetail(companyId: string, saleId: string): Promise<SaleResult<SaleDetail>> {
      try {
        const { data, error } = await client.rpc('get_sale_detail', {
          p_company_id: companyId,
          p_sale_id: saleId,
        })

        if (error) {
          return mapSupabaseSaleError(error, 'Não foi possível carregar o detalhe desta venda.')
        }

        const raw = data as Record<string, unknown> | null
        if (!raw || !raw.sale) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta incompleta ao consultar o detalhe da venda.',
          }
        }

        const rawLines = Array.isArray(raw.lines) ? raw.lines : []
        const rawCarried = Array.isArray(raw.carried_reservation_payments)
          ? raw.carried_reservation_payments
          : []
        const rawInstallments = Array.isArray(raw.installments) ? raw.installments : []
        const rawReceipts = Array.isArray(raw.receipts) ? raw.receipts : []
        const rawCharges = Array.isArray(raw.charges) ? raw.charges : []
        const rawSettlements = Array.isArray(raw.charge_settlements) ? raw.charge_settlements : []
        const rawAdjustments = Array.isArray(raw.adjustments) ? raw.adjustments : []
        const rawRefunds = Array.isArray(raw.refunds) ? raw.refunds : []
        const rawRecoveries = Array.isArray(raw.charge_recoveries) ? raw.charge_recoveries : []

        return {
          ok: true,
          data: {
            businessDate: String(raw.business_date),
            timezone: String(raw.timezone),
            sale: parseSaleSummary(raw.sale as Record<string, unknown>),
            lines: rawLines.map((entry) => parseSaleLineItem(entry as Record<string, unknown>)),
            conversionSource: parseConversionSource(
              raw.conversion_source as Record<string, unknown> | null | undefined,
            ),
            carriedReservationPayments: rawCarried.map((entry) =>
              parseCarriedPayment(entry as Record<string, unknown>),
            ),
            installments: rawInstallments.map((entry) =>
              parseSaleInstallment(entry as Record<string, unknown>),
            ),
            receipts: rawReceipts.map((entry) =>
              parseSaleReceipt(entry as Record<string, unknown>),
            ),
            charges: rawCharges.map((entry) => parseSaleCharge(entry as Record<string, unknown>)),
            chargeSettlements: rawSettlements.map((entry) =>
              parseSaleChargeSettlement(entry as Record<string, unknown>),
            ),
            adjustments: rawAdjustments.map((entry) =>
              parseSaleAdjustment(entry as Record<string, unknown>),
            ),
            refunds: rawRefunds.map((entry) =>
              parseSaleRefund(entry as Record<string, unknown>),
            ),
            chargeRecoveries: rawRecoveries.map((entry) =>
              parseSaleChargeRecovery(entry as Record<string, unknown>),
            ),
          },
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar o detalhe desta venda.',
        )
      }
    },

    async queryEligibleItems(
      companyId: string,
      query?: EligibleSaleItemsQuery,
    ): Promise<SaleResult<EligibleSaleItemsPage>> {
      const limit = Math.min(Math.max(1, query?.limit ?? SALE_PAGE_SIZE), MAX_SALE_PAGE_SIZE)
      const page = Math.max(0, Math.trunc(query?.page ?? 0))
      const result = await inventoryService.queryInventory(
        companyId,
        {
          ...DEFAULT_INVENTORY_QUERY,
          status: 'available',
          search: query?.search?.trim() ?? '',
          page,
        },
        limit,
      )

      if (!result.ok) {
        return {
          ok: false,
          code: mapInventoryErrorToSale(result.code),
          message: result.message,
        }
      }

      const data = result.data
      const hasMore = data.offset + data.items.length < data.filtered.total
      return {
        ok: true,
        data: {
          businessDate: data.businessDate,
          timezone: data.timezone,
          items: data.items,
          totalCount: data.filtered.total,
          limit: data.limit,
          offset: data.offset,
          hasMore,
        },
      }
    },

    async getEligibleItemsByIds(
      companyId: string,
      itemIds: readonly string[],
    ): Promise<SaleResult<EligibleSaleItemsByIdsResult>> {
      try {
        const { data, error } = await client.rpc('query_eligible_reservation_items_by_ids', {
          p_company_id: companyId,
          p_item_ids: [...itemIds],
        })

        if (error) {
          return mapSupabaseSaleError(
            error,
            'Não foi possível consultar a elegibilidade das unidades selecionadas.',
          )
        }

        const raw = data as Record<string, unknown> | null
        if (!raw) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta vazia ao consultar unidades elegíveis por ID.',
          }
        }

        const rawItems = Array.isArray(raw.items) ? raw.items : []
        const rawUnavailable = Array.isArray(raw.unavailable_item_ids)
          ? raw.unavailable_item_ids
          : []

        return {
          ok: true,
          data: {
            businessDate: String(raw.business_date),
            timezone: String(raw.timezone),
            items: rawItems.map((entry) =>
              normalizeInventoryListItem(entry as RawQueryInventoryRow),
            ),
            unavailableItemIds: rawUnavailable.map((id) => String(id)),
          },
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível consultar as unidades elegíveis por ID.',
        )
      }
    },

    async queryEligibleReservations(
      companyId: string,
      query?: EligibleSaleReservationsQuery,
    ): Promise<SaleResult<EligibleSaleReservationsPage>> {
      const limit = Math.min(Math.max(1, query?.limit ?? SALE_PAGE_SIZE), MAX_SALE_PAGE_SIZE)
      const page = Math.max(0, Math.trunc(query?.page ?? 0))
      const offset = page * limit

      try {
        const { data, error } = await client.rpc('query_eligible_sale_reservations', {
          p_company_id: companyId,
          p_search: query?.search?.trim() || null,
          p_limit: limit,
          p_offset: offset,
        })

        if (error) {
          return mapSupabaseSaleError(
            error,
            'Não foi possível consultar as reservas elegíveis para conversão em venda.',
          )
        }

        const raw = data as Record<string, unknown> | null
        if (!raw) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta vazia ao consultar reservas elegíveis para venda.',
          }
        }

        const rawItems = Array.isArray(raw.items) ? raw.items : []
        return {
          ok: true,
          data: {
            businessDate: String(raw.business_date),
            timezone: String(raw.timezone),
            items: rawItems.map((entry) =>
              parseEligibleReservationSummary(entry as Record<string, unknown>),
            ),
            totalCount: Number(raw.total_count ?? 0),
            limit: Number(raw.limit ?? limit),
            offset: Number(raw.offset ?? offset),
            hasMore: Boolean(raw.has_more),
          },
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível consultar reservas elegíveis para venda.',
        )
      }
    },

    async getEligibleReservationForSale(
      companyId: string,
      reservationId: string,
    ): Promise<SaleResult<EligibleSaleReservationDetail>> {
      try {
        const { data, error } = await client.rpc('get_eligible_sale_reservation_detail', {
          p_company_id: companyId,
          p_reservation_id: reservationId,
        })

        if (error) {
          return mapSupabaseSaleError(
            error,
            'Não foi possível carregar os dados da reserva para conversão em venda.',
          )
        }

        const raw = data as Record<string, unknown> | null
        if (!raw || !raw.reservation) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta incompleta ao consultar reserva para conversão.',
          }
        }

        const rawItems = Array.isArray(raw.items) ? raw.items : []
        const rawPayments = Array.isArray(raw.payments) ? raw.payments : []
        const rawRefunds = Array.isArray(raw.refunds) ? raw.refunds : []
        const rawInstallments = Array.isArray(raw.installments) ? raw.installments : []
        const rawCarried = Array.isArray(raw.carried_payments) ? raw.carried_payments : []

        return {
          ok: true,
          data: {
            businessDate: String(raw.business_date),
            timezone: String(raw.timezone),
            isEligibleForConversion: Boolean(raw.is_eligible_for_conversion),
            ineligibilityReason:
              (raw.ineligibility_reason as ReservationSaleIneligibilityReason | null) ?? null,
            reservation: parseReservationSummaryForConversion(
              raw.reservation as Record<string, unknown>,
            ),
            items: rawItems.map((entry) =>
              parseReservationItemSnapshot(entry as Record<string, unknown>),
            ),
            payments: rawPayments.map((entry) =>
              parseReservationPaymentItem(entry as Record<string, unknown>),
            ),
            refunds: rawRefunds.map((entry) =>
              parseReservationRefundItem(entry as Record<string, unknown>),
            ),
            installments: rawInstallments.map((entry) =>
              parseReservationInstallmentItem(entry as Record<string, unknown>),
            ),
            carriedPayments: rawCarried.map((entry) =>
              parseCarriedPayment(entry as Record<string, unknown>),
            ),
          },
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar a reserva para conversão em venda.',
        )
      }
    },

    async correctSaleInvoice(input) {
      const message = 'Não foi possível confirmar a correção da nota fiscal.'
      try {
        const { data, error } = await client.rpc('correct_sale_invoice', {
          p_company_id: input.companyId, p_idempotency_key: input.idempotencyKey,
          p_sale_id: input.saleId, p_invoice_issued: input.invoiceIssued,
        })
        if (error) return mapSupabaseSaleError(error, message)
        if (data?.companyId !== input.companyId || data.saleId !== input.saleId || data.invoiceIssued !== input.invoiceIssued) {
          return { ok: false, code: 'unknown', message }
        }
        return { ok: true, data: { saleId: input.saleId, invoiceIssued: input.invoiceIssued, replayed: false } }
      } catch {
        return { ok: false, code: 'network', message }
      }
    },

    async confirmSale(input: ConfirmSaleInput): Promise<SaleResult<ConfirmSaleResult>> {
      try {
        const rpcItems = input.items.map((item) => ({
          item_id: item.itemId,
          expected_version: item.expectedVersion,
          gross_amount_cents: item.grossAmountCents,
          discount_amount_cents: item.discountAmountCents ?? null,
          fee_amount_cents: item.feeAmountCents ?? null,
          seller_freight_amount_cents: item.sellerFreightAmountCents ?? null,
        }))

        const rpcInstallments =
          input.installments && input.installments.length > 0
            ? input.installments.map((inst) => ({
                due_date: inst.dueDate,
                expected_amount_cents: inst.expectedAmountCents,
                label: inst.label ?? null,
                notes: inst.notes ?? null,
              }))
            : null

        const rpcInitialReceipt = input.initialReceipt
          ? {
              gross_amount_cents: input.initialReceipt.grossAmountCents,
              effective_date: input.initialReceipt.effectiveDate,
              withheld_fee_cents: input.initialReceipt.withheldFeeCents ?? 0,
              withheld_freight_cents: input.initialReceipt.withheldFreightCents ?? 0,
              payment_method: input.initialReceipt.paymentMethod ?? null,
              installment_sequence: input.initialReceipt.installmentSequence ?? null,
              notes: input.initialReceipt.notes ?? null,
            }
          : null

        const rpcInitialChargeSettlements =
          input.initialChargeSettlements && input.initialChargeSettlements.length > 0
            ? input.initialChargeSettlements.map((cs) => ({
                charge_kind: cs.chargeKind,
                amount_cents: cs.amountCents,
                effective_date: cs.effectiveDate,
                payment_method: cs.paymentMethod ?? null,
                notes: cs.notes ?? null,
              }))
            : null

        const { data, error } = await client
          .rpc(input.invoiceIssued ? 'confirm_sale_with_invoice' : 'confirm_sale', {
            ...(input.invoiceIssued ? { p_invoice_issued: true } : {}),
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_origin_kind: input.originKind,
            p_delivery_date: input.deliveryDate,
            p_items: rpcItems,
            p_discount_amount_cents: input.discountAmountCents ?? 0,
            p_fee_amount_cents: input.feeAmountCents ?? 0,
            p_fee_counterparty_name: input.feeCounterpartyName ?? null,
            p_fee_due_date: input.feeDueDate ?? null,
            p_seller_freight_amount_cents: input.sellerFreightAmountCents ?? 0,
            p_seller_freight_counterparty_name: input.sellerFreightCounterpartyName ?? null,
            p_seller_freight_due_date: input.sellerFreightDueDate ?? null,
            p_customer_name: input.customerName ?? null,
            p_customer_contact: input.customerContact ?? null,
            p_sales_channel: input.salesChannel ?? null,
            p_sales_channel_note: input.salesChannelNote ?? null,
            p_notes: input.notes ?? null,
            p_reservation_id:
              input.originKind === 'reservation_conversion' ? input.reservationId : null,
            p_expected_reservation_version:
              input.originKind === 'reservation_conversion'
                ? input.expectedReservationVersion
                : null,
            p_expected_net_deposit_cents:
              input.originKind === 'reservation_conversion' ? input.expectedNetDepositCents : null,
            p_installments: rpcInstallments,
            p_initial_receipt: rpcInitialReceipt,
            p_initial_charge_settlements: rpcInitialChargeSettlements,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseSaleError(
            error,
            'A resposta do servidor foi perdida ao confirmar a venda. Verifique o resultado antes de tentar novamente.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao confirmar a venda. Verifique no servidor antes de reenviar.',
          }
        }

        return {
          ok: true,
          data: parseConfirmSaleResult(Boolean(row.replayed), row.execution_id, row.response_payload),
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao confirmar a venda. Verifique no servidor antes de tentar novamente.',
        )
      }
    },

    async recordReceipt(
      input: RecordSaleReceiptInput,
    ): Promise<SaleResult<RecordSaleReceiptResult>> {
      try {
        const { data, error } = await client
          .rpc('record_sale_receipt', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_sale_id: input.saleId,
            p_expected_version: input.expectedVersion,
            p_gross_amount_cents: input.grossAmountCents,
            p_effective_date: input.effectiveDate,
            p_withheld_fee_cents: input.withheldFeeCents ?? 0,
            p_withheld_freight_cents: input.withheldFreightCents ?? 0,
            p_payment_method: input.paymentMethod ?? null,
            p_installment_id: input.installmentId ?? null,
            p_notes: input.notes ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseSaleError(
            error,
            'A resposta do servidor foi perdida ao registrar o recebimento da venda. Verifique o resultado antes de reenviar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao registrar recebimento da venda. Verifique no servidor antes de reenviar.',
          }
        }

        return {
          ok: true,
          data: parseRecordReceiptResult(
            Boolean(row.replayed),
            row.execution_id,
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao registrar o recebimento da venda. Verifique no servidor antes de reenviar.',
        )
      }
    },

    async recordChargeSettlement(
      input: RecordSaleChargeSettlementInput,
    ): Promise<SaleResult<RecordSaleChargeSettlementResult>> {
      try {
        const { data, error } = await client
          .rpc('record_sale_charge_settlement', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_sale_id: input.saleId,
            p_expected_version: input.expectedVersion,
            p_charge_id: input.chargeId,
            p_amount_cents: input.amountCents,
            p_effective_date: input.effectiveDate,
            p_payment_method: input.paymentMethod ?? null,
            p_notes: input.notes ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseSaleError(
            error,
            'A resposta do servidor foi perdida ao liquidar o encargo da venda. Verifique o resultado antes de reenviar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao liquidar encargo da venda. Verifique no servidor antes de reenviar.',
          }
        }

        return {
          ok: true,
          data: parseRecordChargeSettlementResult(
            Boolean(row.replayed),
            row.execution_id,
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao liquidar o encargo da venda. Verifique no servidor antes de reenviar.',
        )
      }
    },

    async recordAdjustment(
      input: RecordSaleAdjustmentInput,
    ): Promise<SaleResult<RecordSaleAdjustmentResult>> {
      try {
        const rpcLines = input.lines.map((line) => ({
          sale_line_id: line.saleLineId,
          physical_return: line.physicalReturn,
          expected_item_version: line.expectedItemVersion ?? null,
          revenue_adjustment_cents: line.revenueAdjustmentCents,
        }))

        const { data, error } = await client
          .rpc('record_sale_adjustment', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_sale_id: input.saleId,
            p_expected_version: input.expectedVersion,
            p_adjustment_kind: input.adjustmentKind,
            p_effective_date: input.effectiveDate,
            p_reason: input.reason,
            p_lines: rpcLines,
            p_cancel_receivable_cents: input.cancelReceivableCents ?? null,
            p_notes: input.notes ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseSaleError(
            error,
            'A resposta do servidor foi perdida ao registrar o ajuste pós-venda. Verifique o resultado antes de reenviar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao registrar ajuste pós-venda. Verifique no servidor antes de reenviar.',
          }
        }

        return {
          ok: true,
          data: parseRecordSaleAdjustmentResult(
            Boolean(row.replayed),
            row.execution_id,
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao registrar o ajuste pós-venda. Verifique no servidor antes de reenviar.',
        )
      }
    },

    async recordRefund(input: RecordSaleRefundInput): Promise<SaleResult<RecordSaleRefundResult>> {
      try {
        const { data, error } = await client
          .rpc('record_sale_refund', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_sale_id: input.saleId,
            p_expected_version: input.expectedVersion,
            p_source_kind: input.sourceKind,
            p_sale_receipt_id: input.saleReceiptId ?? null,
            p_carried_reservation_payment_id: input.carriedReservationPaymentId ?? null,
            p_sale_adjustment_id: input.saleAdjustmentId ?? null,
            p_amount_cents: input.amountCents,
            p_effective_date: input.effectiveDate,
            p_reason: input.reason,
            p_payment_method: input.paymentMethod ?? null,
            p_notes: input.notes ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseSaleError(
            error,
            'A resposta do servidor foi perdida ao registrar o reembolso da venda. Verifique o resultado antes de reenviar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao registrar reembolso da venda. Verifique no servidor antes de reenviar.',
          }
        }

        return {
          ok: true,
          data: parseRecordSaleRefundResult(
            Boolean(row.replayed),
            row.execution_id,
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao registrar o reembolso da venda. Verifique no servidor antes de reenviar.',
        )
      }
    },

    async recordChargeRecovery(
      input: RecordSaleChargeRecoveryInput,
    ): Promise<SaleResult<RecordSaleChargeRecoveryResult>> {
      try {
        const { data, error } = await client
          .rpc('record_sale_charge_recovery', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_sale_id: input.saleId,
            p_expected_version: input.expectedVersion,
            p_charge_id: input.chargeId,
            p_sale_adjustment_id: input.saleAdjustmentId ?? null,
            p_amount_cents: input.amountCents,
            p_effective_date: input.effectiveDate,
            p_reason: input.reason,
            p_credit_reference: input.creditReference ?? null,
            p_payment_method: input.paymentMethod ?? null,
            p_notes: input.notes ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseSaleError(
            error,
            'A resposta do servidor foi perdida ao registrar a recuperação de encargo. Verifique o resultado antes de reenviar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao registrar recuperação de encargo. Verifique no servidor antes de reenviar.',
          }
        }

        return {
          ok: true,
          data: parseRecordSaleChargeRecoveryResult(
            Boolean(row.replayed),
            row.execution_id,
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao registrar a recuperação de encargo. Verifique no servidor antes de reenviar.',
        )
      }
    },

    async checkCommandResult(
      companyId: string,
      commandType: SaleCommandType,
      idempotencyKey: string,
    ): Promise<SaleResult<ReconciledSaleCommand>> {
      try {
        const { data, error } = await client
          .rpc('get_idempotent_command_result', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcReconcileRow[]>()

        if (error) {
          return mapSupabaseSaleError(
            error,
            'Não foi possível verificar o estado da tentativa anterior de venda.',
          )
        }

        const row = Array.isArray(data)
          ? data[0]
          : (data as unknown as RpcReconcileRow | undefined)
        if (!row) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta vazia ao reconciliar a tentativa de venda.',
          }
        }

        if (row.command_status === 'in_progress') {
          return { ok: true, data: { status: 'in_progress' } }
        }
        if (row.command_status === 'not_found') {
          return { ok: true, data: { status: 'not_found' } }
        }
        if (row.command_status === 'abandoned') {
          return { ok: true, data: { status: 'abandoned' } }
        }
        if (!row.execution_id || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Recibo incompleto retornado na reconciliação do comando de venda.',
          }
        }

        if (commandType === 'correct_sale_invoice') {
          const { saleId, invoiceIssued } = row.response_payload
          if (typeof saleId !== 'string' || typeof invoiceIssued !== 'boolean' || row.response_payload.companyId !== companyId) {
            return { ok: false, code: 'unknown', message: 'Recibo incompleto da correção de nota fiscal.' }
          }
          return { ok: true, data: { status: 'completed', commandType, result: { saleId, invoiceIssued, replayed: true } } }
        }
        if (commandType === 'record_sale_warranty') {
          return {
            ok: true,
            data: {
              status: 'completed',
              commandType,
              result: warrantyReceipt(true, row.execution_id, row.response_payload),
            },
          }
        }
        if (commandType === 'confirm_sale') {
          return {
            ok: true,
            data: {
              status: 'completed',
              commandType,
              result: parseConfirmSaleResult(true, row.execution_id, row.response_payload),
            },
          }
        }
        if (commandType === 'record_sale_receipt') {
          return {
            ok: true,
            data: {
              status: 'completed',
              commandType,
              result: parseRecordReceiptResult(true, row.execution_id, row.response_payload),
            },
          }
        }
        return {
          ok: true,
          data: {
            status: 'completed',
            commandType: 'record_sale_charge_settlement',
            result: parseRecordChargeSettlementResult(
              true,
              row.execution_id,
              row.response_payload,
            ),
          },
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível verificar o estado da tentativa anterior de venda.',
        )
      }
    },

    async checkAdjustmentCommandResult(
      companyId: string,
      commandType: SaleAdjustmentCommandType,
      idempotencyKey: string,
    ): Promise<SaleResult<ReconciledSaleAdjustmentCommand>> {
      try {
        const { data, error } = await client
          .rpc('get_idempotent_command_result', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcReconcileRow[]>()

        if (error) {
          return mapSupabaseSaleError(
            error,
            'Não foi possível verificar o estado da tentativa anterior de ajuste ou reembolso.',
          )
        }

        const row = Array.isArray(data)
          ? data[0]
          : (data as unknown as RpcReconcileRow | undefined)
        if (!row) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta vazia ao reconciliar a tentativa de ajuste pós-venda.',
          }
        }

        if (row.command_status === 'in_progress') {
          return { ok: true, data: { status: 'in_progress' } }
        }
        if (row.command_status === 'not_found') {
          return { ok: true, data: { status: 'not_found' } }
        }
        if (row.command_status === 'abandoned') {
          return { ok: true, data: { status: 'abandoned' } }
        }
        if (!row.execution_id || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Recibo incompleto retornado na reconciliação do comando pós-venda.',
          }
        }

        if (commandType === 'record_sale_adjustment') {
          return {
            ok: true,
            data: {
              status: 'completed',
              commandType,
              result: parseRecordSaleAdjustmentResult(
                true,
                row.execution_id,
                row.response_payload,
              ),
            },
          }
        }
        if (commandType === 'record_sale_refund') {
          return {
            ok: true,
            data: {
              status: 'completed',
              commandType,
              result: parseRecordSaleRefundResult(true, row.execution_id, row.response_payload),
            },
          }
        }
        return {
          ok: true,
          data: {
            status: 'completed',
            commandType: 'record_sale_charge_recovery',
            result: parseRecordSaleChargeRecoveryResult(
              true,
              row.execution_id,
              row.response_payload,
            ),
          },
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível verificar o estado da tentativa anterior de ajuste ou reembolso.',
        )
      }
    },

    async abandonCommand(
      companyId: string,
      commandType: SaleCommandType,
      idempotencyKey: string,
    ): Promise<SaleResult<AbandonedSaleCommand>> {
      try {
        const { data, error } = await client
          .rpc('abandon_idempotent_command', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcAbandonRow[]>()

        if (error) {
          return mapSupabaseSaleError(
            error,
            'Não foi possível cancelar definitivamente a tentativa anterior de venda.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcAbandonRow | undefined)
        if (!row) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta vazia ao abandonar a tentativa de venda.',
          }
        }

        if (row.outcome === 'abandoned') {
          return { ok: true, data: { outcome: 'abandoned' } }
        }
        if (!row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Recibo incompleto retornado ao encerrar a tentativa de venda.',
          }
        }

        if (commandType === 'correct_sale_invoice') {
          const { saleId, invoiceIssued } = row.response_payload
          if (typeof saleId !== 'string' || typeof invoiceIssued !== 'boolean' || row.response_payload.companyId !== companyId) {
            return { ok: false, code: 'unknown', message: 'Recibo incompleto da correção de nota fiscal.' }
          }
          return { ok: true, data: { outcome: 'completed', commandType, result: { saleId, invoiceIssued, replayed: true } } }
        }
        if (commandType === 'record_sale_warranty') {
          return {
            ok: true,
            data: {
              outcome: 'completed',
              commandType,
              result: warrantyReceipt(true, row.execution_id, row.response_payload),
            },
          }
        }
        if (commandType === 'confirm_sale') {
          return {
            ok: true,
            data: {
              outcome: 'completed',
              commandType,
              result: parseConfirmSaleResult(true, row.execution_id, row.response_payload),
            },
          }
        }
        if (commandType === 'record_sale_receipt') {
          return {
            ok: true,
            data: {
              outcome: 'completed',
              commandType,
              result: parseRecordReceiptResult(true, row.execution_id, row.response_payload),
            },
          }
        }
        return {
          ok: true,
          data: {
            outcome: 'completed',
            commandType: 'record_sale_charge_settlement',
            result: parseRecordChargeSettlementResult(
              true,
              row.execution_id,
              row.response_payload,
            ),
          },
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível cancelar definitivamente a tentativa anterior de venda.',
        )
      }
    },

    async abandonAdjustmentCommand(
      companyId: string,
      commandType: SaleAdjustmentCommandType,
      idempotencyKey: string,
    ): Promise<SaleResult<AbandonedSaleAdjustmentCommand>> {
      try {
        const { data, error } = await client
          .rpc('abandon_idempotent_command', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcAbandonRow[]>()

        if (error) {
          return mapSupabaseSaleError(
            error,
            'Não foi possível cancelar definitivamente a tentativa anterior de ajuste ou reembolso.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcAbandonRow | undefined)
        if (!row) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta vazia ao abandonar a tentativa pós-venda.',
          }
        }

        if (row.outcome === 'abandoned') {
          return { ok: true, data: { outcome: 'abandoned' } }
        }
        if (!row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Recibo incompleto retornado ao encerrar a tentativa pós-venda.',
          }
        }

        if (commandType === 'record_sale_adjustment') {
          return {
            ok: true,
            data: {
              outcome: 'completed',
              commandType,
              result: parseRecordSaleAdjustmentResult(
                true,
                row.execution_id,
                row.response_payload,
              ),
            },
          }
        }
        if (commandType === 'record_sale_refund') {
          return {
            ok: true,
            data: {
              outcome: 'completed',
              commandType,
              result: parseRecordSaleRefundResult(true, row.execution_id, row.response_payload),
            },
          }
        }
        return {
          ok: true,
          data: {
            outcome: 'completed',
            commandType: 'record_sale_charge_recovery',
            result: parseRecordSaleChargeRecoveryResult(
              true,
              row.execution_id,
              row.response_payload,
            ),
          },
        }
      } catch (err) {
        return mapSupabaseSaleError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível cancelar definitivamente a tentativa anterior de ajuste ou reembolso.',
        )
      }
    },
  }
}
