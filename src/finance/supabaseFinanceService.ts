import { createCashBoxesReader } from './supabaseCashBoxes'
import { createFiscalRevenueReader } from './supabaseFiscalRevenue'
import { createMeiObligationsReader } from './supabaseMeiObligations'
import { isFinanceMovement } from './types'
import { isExpiredSessionError } from '../auth/supabaseSessionError'
import { categories, type Category, type ExpenseStatement } from './expenses'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  parseAggregateMoneyCents,
  parseMoneyCents,
  parseOptionalMoneyCents,
  type ActorSource,
  type CurrencyCode,
} from '../domain/contracts'
import type {
  CashEntryDirection,
  CashEntryOrigin,
  FinanceQuery,
  FinancialObligationOrigin,
  FinancialObligationStatus,
  FreightMode,
  ManagerialLossCoverage,
  PaymentMethod,
  ReconciliationStatus,
} from '../domain/finance'
import type {
  SaleAdjustmentCostCompleteness,
  SaleAdjustmentKind,
  SaleChargeKind,
  SaleReceivableStatus,
} from '../domain/sales'
import type { PreSaleCostOrigin } from '../domain/technicalEvents'
import type {
  AbandonedFinanceCommand,
  AcquisitionCoverageSummary,
  CashEntrySummary,
  CompanyManagerialResultReport,
  CreateObligationInput,
  CreateObligationResult,
  FinanceCommandType,
  FinanceErrorCode,
  FinanceExport,
  FinanceExportKind,
  FinanceResult,
  FinanceService,
  FinancialObligationDetail,
  FinancialObligationSummary,
  FinancialOverview,
  FinancialSettlementItem,
  ManagerialChargeRecoveryEntry,
  ManagerialDisposalLossItem,
  ManagerialMonthlyResultSlice,
  ManagerialResultQuery,
  ManagerialSaleAdjustmentEntry,
  OwnerTransferStatement,
  OpeningStatement,
  ReconciledFinanceCommand,
  RecordSettlementInput,
  RecordSettlementResult,
  ReverseSettlementInput,
  ReverseSettlementResult,
  UnlinkedDirectCostItem,
  UnlinkedDirectCostsPage,
  UnlinkedDirectCostsQuery,
} from './types'

interface SupabaseErrorLike {
  readonly code?: string
  readonly message?: string
  readonly details?: string
}

interface RawObligationRow {
  readonly expense_category?: Category | null
  readonly id: string
  readonly company_id: string
  readonly direction: 'payable'
  readonly obligation_origin: FinancialObligationOrigin
  readonly origin_acquisition_id: string | null
  readonly origin_item_id: string | null
  readonly origin_cost_entry_id: string | null
  readonly counterparty_name: string | null
  readonly description: string
  readonly competence_date: string
  readonly due_date: string | null
  readonly currency_code: CurrencyCode
  readonly original_amount_cents: number | string
  readonly paid_amount_cents: number | string
  readonly remaining_amount_cents: number | string
  readonly status: FinancialObligationStatus
  readonly notes: string | null
  readonly recorded_at: string
  readonly updated_at: string
  readonly version: number | string
  readonly acquisition_title: string | null
  readonly acquisition_competence_date: string | null
  readonly item_sku: string | null
  readonly item_title: string | null
  readonly settlement_count: number | string
  readonly is_overdue: boolean
}

interface RawSettlementRow {
  readonly id: string
  readonly obligation_id: string
  readonly cash_entry_id: string
  readonly settlement_date: string
  readonly amount_cents: number | string
  readonly payment_method: PaymentMethod | null
  readonly reconciliation_status: ReconciliationStatus
  readonly notes: string | null
  readonly reversal_of?: string | null
  readonly reason?: string | null
  readonly actor_user_id: string | null
  readonly actor_source: ActorSource
  readonly recorded_at: string
}

interface RawCashEntryRow {
  readonly expense_category?: Category | null
  readonly id: string
  readonly company_id: string
  readonly entry_direction: CashEntryDirection
  readonly entry_origin: CashEntryOrigin
  readonly settlement_id: string | null
  readonly obligation_id: string | null
  readonly origin_acquisition_id: string | null
  readonly origin_item_id: string | null
  readonly origin_cost_entry_id: string | null
  readonly origin_reservation_id?: string | null
  readonly reservation_payment_id?: string | null
  readonly reservation_refund_id?: string | null
  readonly origin_sale_id?: string | null
  readonly sale_receipt_id?: string | null
  readonly sale_charge_settlement_id?: string | null
  readonly sale_refund_id?: string | null
  readonly sale_charge_recovery_id?: string | null
  readonly origin_exchange_id?: string | null
  readonly exchange_boot_settlement_id?: string | null
  readonly effective_date: string
  readonly currency_code: CurrencyCode
  readonly amount_cents: number | string
  readonly description: string
  readonly payment_method: PaymentMethod | null
  readonly reconciliation_status: ReconciliationStatus
  readonly actor_user_id: string | null
  readonly actor_source: ActorSource
  readonly recorded_at: string
  readonly counterparty_name: string | null
  readonly obligation_competence_date: string | null
  readonly obligation_due_date: string | null
  readonly acquisition_title: string | null
  readonly item_sku: string | null
  readonly item_title: string | null
  readonly reservation_customer_name?: string | null
  readonly sale_customer_name?: string | null
  readonly exchange_counterparty_name?: string | null
}

interface RawUnlinkedDirectCostRow {
  readonly cost_entry_id: string
  readonly item_id: string
  readonly item_sku: string
  readonly item_title: string
  readonly cost_origin: PreSaleCostOrigin
  readonly amount_cents: number | string
  readonly business_date: string
  readonly description: string
  readonly recorded_at: string
}

interface RawAcquisitionCoveragePayload {
  readonly acquisition_id: string
  readonly contracted_amount_cents: number | string | null
  readonly direct_freight_cents: number | string | null
  readonly freight_mode: FreightMode
  readonly distributable_base_cents: number | string | null
  readonly active_obligation_count: number | string
  readonly covered_total_cents: number | string
  readonly covered_supplier_cents: number | string
  readonly covered_freight_cents: number | string
  readonly has_active_freight_obligation: boolean
  readonly uncovered_total_cents: number | string | null
}

interface RawOverviewPayload {
  readonly company_id: string
  readonly business_date: string
  readonly timezone: string
  readonly has_opening_balance: boolean
  readonly acquisition_coverage?: RawAcquisitionCoveragePayload | null
  readonly cash_company: {
    readonly entry_count: number | string
    readonly total_inflows_cents: number | string
    readonly total_outflows_cents: number | string
    readonly net_registered_movements_cents: number | string
  }
  readonly cash_filtered: {
    readonly entry_count: number | string
    readonly total_inflows_cents: number | string
    readonly total_outflows_cents: number | string
    readonly net_registered_movements_cents: number | string
    readonly by_origin: Record<FinancialObligationOrigin, number | string> & {
      readonly general_expense_reversal?: number | string
      readonly reservation_receipt?: number | string
      readonly reservation_refund?: number | string
      readonly sale_receipt?: number | string
      readonly sale_fee_settlement?: number | string
      readonly sale_freight_settlement?: number | string
      readonly sale_refund?: number | string
      readonly sale_charge_recovery?: number | string
      readonly opening_receipt?: number | string
      readonly opening_payment?: number | string
      readonly opening_receipt_reversal?: number | string
      readonly opening_payment_reversal?: number | string
      readonly owner_contribution?: number | string
      readonly owner_withdrawal?: number | string
      readonly owner_contribution_reversal?: number | string
      readonly owner_withdrawal_reversal?: number | string
      readonly exchange_boot_receipt?: number | string
    }
  }
  readonly obligations_summary: {
    readonly total_count: number | string
    readonly open_count: number | string
    readonly partially_paid_count: number | string
    readonly paid_count: number | string
    readonly total_expected_remaining_cents: number | string
    readonly overdue_count: number | string
    readonly overdue_remaining_cents: number | string
    readonly no_due_date_open_count: number | string
  }
  readonly obligations_filtered_total: number | string
  readonly obligations: readonly RawObligationRow[]
  readonly cash_entries: readonly RawCashEntryRow[]
  readonly unlinked_direct_costs_total?: number | string
  readonly unlinked_direct_costs: readonly RawUnlinkedDirectCostRow[]
}

interface RawUnlinkedDirectCostsPagePayload {
  readonly company_id: string
  readonly total_unlinked_count: number | string
  readonly filtered_total_count: number | string
  readonly limit: number | string
  readonly offset: number | string
  readonly has_more: boolean
  readonly items: readonly RawUnlinkedDirectCostRow[]
}

interface RawObligationDetailPayload {
  readonly business_date: string
  readonly timezone: string
  readonly obligation: RawObligationRow
  readonly settlements: readonly RawSettlementRow[]
}

interface RpcCommandRow {
  readonly replayed: boolean
  readonly execution_id: string
  readonly response_payload: Record<string, unknown>
}

interface RpcReconcileRow {
  readonly found: boolean
  readonly command_status: 'completed' | 'in_progress' | 'abandoned' | 'not_found'
  readonly execution_id: string | null
  readonly response_payload: Record<string, unknown> | null
}

interface RpcAbandonRow {
  readonly outcome: 'completed' | 'abandoned'
  readonly execution_id: string | null
  readonly response_payload: Record<string, unknown> | null
}

interface RawExportCashRow {
  readonly expense_category?: Category | null
  readonly id: string
  readonly effective_date: string
  readonly entry_direction: CashEntryDirection
  readonly entry_origin: CashEntryOrigin
  readonly amount_cents: number | string
  readonly description: string
  readonly payment_method: PaymentMethod | null
}

interface RawExportObligationRow {
  readonly expense_category?: Category | null
  readonly id: string
  readonly obligation_origin: FinancialObligationOrigin | 'opening_payable'
  readonly forgiveness?: readonly { date: string; amount: number | string; reversed: boolean; reason: string }[] | null
  readonly status: FinancialObligationStatus
  readonly is_overdue: boolean | null
  readonly description: string
  readonly original_amount_cents: number | string
  readonly remaining_amount_cents: number | string
  readonly competence_date?: string
  readonly due_date: string | null
  readonly counterparty_name: string | null
}

interface RawExportReceivableRow {
  readonly delivery_date: string
  readonly customer_name: string | null
  readonly description: string | null
  readonly charged_amount_cents: number | string
  readonly received_cents: number | string
  readonly remaining_cents: number | string
  readonly due_date: string | null
  readonly status: SaleReceivableStatus
}

interface RawExportPayload {
  readonly status: string
  readonly kind: string
  readonly company_id: string
  readonly business_date: string
  readonly timezone: string
  readonly total: number | string
  readonly max_rows: number | string
  readonly items: readonly (RawExportCashRow | RawExportObligationRow | RawExportReceivableRow)[]
}

function normalizeExportPayload(
  payload: RawExportPayload,
  kind: FinanceExportKind,
): FinanceExport {
  const base = {
    status: payload.status as 'ok' | 'too_large',
    companyId: String(payload.company_id),
    businessDate: String(payload.business_date),
    timezone: String(payload.timezone),
    total: Number(payload.total),
    maxRows: Number(payload.max_rows),
  }
  if (kind === 'receivables') {
    return {
      ...base,
      kind,
      items: (payload.items as readonly RawExportReceivableRow[]).map((row) => ({
        deliveryDate: row.delivery_date,
        customerName: row.customer_name,
        description: row.description,
        chargedAmountCents: parseMoneyCents(row.charged_amount_cents),
        receivedCents: parseMoneyCents(row.received_cents),
        remainingCents: parseMoneyCents(row.remaining_cents),
        dueDate: row.due_date,
        status: row.status,
      })),
    }
  }
  if (kind === 'cash') {
    return {
      ...base,
      kind,
      items: (payload.items as readonly RawExportCashRow[]).map((row) => ({
        id: row.id,
        effectiveDate: row.effective_date,
        entryDirection: row.entry_direction,
        entryOrigin: row.entry_origin,
        expenseCategory: row.expense_category,
        amountCents: parseMoneyCents(row.amount_cents),
        description: row.description,
        paymentMethod: row.payment_method,
      })),
    }
  }
  return {
    ...base,
    kind,
    items: (payload.items as readonly RawExportObligationRow[]).map((row) => ({
      id: row.id,
      obligationOrigin: row.obligation_origin,
      expenseCategory: row.expense_category,
      status: row.status,
      isOverdue: row.is_overdue,
      forgiveness: row.forgiveness?.map(event => ({ ...event, amount: parseMoneyCents(event.amount) })),
      description: row.description,
      originalAmountCents: parseMoneyCents(row.original_amount_cents),
      remainingAmountCents: parseMoneyCents(row.remaining_amount_cents),
      competenceDate: row.competence_date,
      dueDate: row.due_date,
      counterpartyName: row.counterparty_name,
    })),
  }
}

function normalizeObligationRow(row: RawObligationRow): FinancialObligationSummary {
  return {
    id: row.id,
    companyId: row.company_id,
    direction: row.direction,
    obligationOrigin: row.obligation_origin,
    expenseCategory: row.expense_category,
    originAcquisitionId: row.origin_acquisition_id,
    originItemId: row.origin_item_id,
    originCostEntryId: row.origin_cost_entry_id,
    counterpartyName: row.counterparty_name,
    description: row.description,
    competenceDate: row.competence_date,
    dueDate: row.due_date,
    currencyCode: row.currency_code,
    originalAmountCents: parseMoneyCents(row.original_amount_cents),
    paidAmountCents: parseMoneyCents(row.paid_amount_cents),
    remainingAmountCents: parseMoneyCents(row.remaining_amount_cents),
    status: row.status,
    notes: row.notes,
    recordedAt: row.recorded_at,
    updatedAt: row.updated_at,
    version: Number(row.version),
    acquisitionTitle: row.acquisition_title,
    acquisitionCompetenceDate: row.acquisition_competence_date,
    itemSku: row.item_sku,
    itemTitle: row.item_title,
    settlementCount: Number(row.settlement_count ?? 0),
    isOverdue: Boolean(row.is_overdue),
  }
}

function normalizeSettlementRow(row: RawSettlementRow): FinancialSettlementItem {
  return {
    id: row.id,
    obligationId: row.obligation_id,
    cashEntryId: row.cash_entry_id,
    settlementDate: row.settlement_date,
    amountCents: parseMoneyCents(row.amount_cents),
    paymentMethod: row.payment_method,
    reconciliationStatus: row.reconciliation_status,
    notes: row.notes,
    reversalOf: row.reversal_of ?? null,
    reason: row.reason ?? null,
    actorUserId: row.actor_user_id,
    actorSource: row.actor_source,
    recordedAt: row.recorded_at,
  }
}

function normalizeCashEntryRow(row: RawCashEntryRow): CashEntrySummary {
  return {
    id: row.id,
    companyId: row.company_id,
    entryDirection: row.entry_direction,
    entryOrigin: row.entry_origin,
    expenseCategory: row.expense_category,
    settlementId: row.settlement_id,
    obligationId: row.obligation_id,
    originAcquisitionId: row.origin_acquisition_id,
    originItemId: row.origin_item_id,
    originCostEntryId: row.origin_cost_entry_id,
    originReservationId: row.origin_reservation_id ?? null,
    reservationPaymentId: row.reservation_payment_id ?? null,
    reservationRefundId: row.reservation_refund_id ?? null,
    originSaleId: row.origin_sale_id ?? null,
    saleReceiptId: row.sale_receipt_id ?? null,
    saleChargeSettlementId: row.sale_charge_settlement_id ?? null,
    saleRefundId: row.sale_refund_id ?? null,
    saleChargeRecoveryId: row.sale_charge_recovery_id ?? null,
    originExchangeId: row.origin_exchange_id ?? null,
    exchangeBootSettlementId: row.exchange_boot_settlement_id ?? null,
    effectiveDate: row.effective_date,
    currencyCode: row.currency_code,
    amountCents: parseMoneyCents(row.amount_cents),
    description: row.description,
    paymentMethod: row.payment_method,
    reconciliationStatus: row.reconciliation_status,
    actorUserId: row.actor_user_id,
    actorSource: row.actor_source,
    recordedAt: row.recorded_at,
    counterpartyName: row.counterparty_name,
    obligationCompetenceDate: row.obligation_competence_date,
    obligationDueDate: row.obligation_due_date,
    acquisitionTitle: row.acquisition_title,
    itemSku: row.item_sku,
    itemTitle: row.item_title,
    reservationCustomerName: row.reservation_customer_name ?? null,
    saleCustomerName: row.sale_customer_name ?? null,
    exchangeCounterpartyName: row.exchange_counterparty_name ?? null,
  }
}

function normalizeAcquisitionCoverage(
  raw: RawAcquisitionCoveragePayload | null | undefined,
): AcquisitionCoverageSummary | null {
  if (!raw) {
    return null
  }
  return {
    acquisitionId: String(raw.acquisition_id),
    contractedAmountCents: parseOptionalMoneyCents(raw.contracted_amount_cents),
    directFreightCents: parseOptionalMoneyCents(raw.direct_freight_cents),
    freightMode: raw.freight_mode ?? 'not_declared',
    distributableBaseCents: parseOptionalMoneyCents(raw.distributable_base_cents),
    activeObligationCount: Number(raw.active_obligation_count ?? 0),
    coveredTotalCents: parseAggregateMoneyCents(raw.covered_total_cents),
    coveredSupplierCents: parseAggregateMoneyCents(raw.covered_supplier_cents),
    coveredFreightCents: parseAggregateMoneyCents(raw.covered_freight_cents),
    hasActiveFreightObligation: Boolean(raw.has_active_freight_obligation),
    uncoveredTotalCents: parseOptionalMoneyCents(raw.uncovered_total_cents),
  }
}

function normalizeUnlinkedDirectCostRow(row: RawUnlinkedDirectCostRow): UnlinkedDirectCostItem {
  return {
    costEntryId: row.cost_entry_id,
    itemId: row.item_id,
    itemSku: row.item_sku,
    itemTitle: row.item_title,
    costOrigin: row.cost_origin,
    amountCents: parseMoneyCents(row.amount_cents),
    businessDate: row.business_date,
    description: row.description,
    recordedAt: row.recorded_at,
  }
}

function parseCreateObligationPayload(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): CreateObligationResult {
  return {
    replayed,
    executionId,
    obligationId: String(payload.obligation_id),
    obligationOrigin: payload.obligation_origin as FinancialObligationOrigin,
    originAcquisitionId: (payload.origin_acquisition_id as string | null) ?? null,
    originItemId: (payload.origin_item_id as string | null) ?? null,
    originCostEntryId: (payload.origin_cost_entry_id as string | null) ?? null,
    description: String(payload.description),
    originalAmountCents: parseMoneyCents(payload.original_amount_cents as number | string),
    paidAmountCents: parseMoneyCents(payload.paid_amount_cents as number | string),
    remainingAmountCents: parseMoneyCents(payload.remaining_amount_cents as number | string),
    status: payload.status as FinancialObligationStatus,
    settlementId: (payload.settlement_id as string | null) ?? null,
    cashEntryId: (payload.cash_entry_id as string | null) ?? null,
    initialPaymentCents: parseOptionalMoneyCents(
      payload.initial_payment_cents as number | string | null | undefined,
    ),
    initialPaymentDate: (payload.initial_payment_date as string | null) ?? null,
    version: Number(payload.version ?? 1),
    recordedAt: String(payload.recorded_at),
  }
}

function parseRecordSettlementPayload(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): RecordSettlementResult {
  return {
    replayed,
    executionId,
    settlementId: String(payload.settlement_id),
    cashEntryId: String(payload.cash_entry_id),
    obligationId: String(payload.obligation_id),
    obligationOrigin: payload.obligation_origin as FinancialObligationOrigin,
    amountCents: parseMoneyCents(payload.amount_cents as number | string),
    settlementDate: String(payload.settlement_date),
    paymentMethod: (payload.payment_method as PaymentMethod | null) ?? null,
    originalAmountCents: parseMoneyCents(payload.original_amount_cents as number | string),
    previousPaidAmountCents: parseMoneyCents(
      payload.previous_paid_amount_cents as number | string,
    ),
    paidAmountCents: parseMoneyCents(payload.paid_amount_cents as number | string),
    remainingAmountCents: parseMoneyCents(payload.remaining_amount_cents as number | string),
    status: payload.status as FinancialObligationStatus,
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    recordedAt: String(payload.recorded_at),
  }
}

function parseReverseSettlementPayload(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): ReverseSettlementResult {
  return {
    replayed,
    executionId,
    reversalSettlementId: String(payload.reversal_settlement_id),
    reversedSettlementId: String(payload.reversed_settlement_id),
    cashEntryId: String(payload.cash_entry_id),
    obligationId: String(payload.obligation_id),
    obligationOrigin: payload.obligation_origin as FinancialObligationOrigin,
    amountCents: parseMoneyCents(payload.amount_cents as number | string),
    reversalDate: String(payload.reversal_date),
    reason: String(payload.reason),
    paymentMethod: (payload.payment_method as PaymentMethod | null) ?? null,
    originalAmountCents: parseMoneyCents(payload.original_amount_cents as number | string),
    previousPaidAmountCents: parseMoneyCents(
      payload.previous_paid_amount_cents as number | string,
    ),
    paidAmountCents: parseMoneyCents(payload.paid_amount_cents as number | string),
    remainingAmountCents: parseMoneyCents(payload.remaining_amount_cents as number | string),
    status: payload.status as FinancialObligationStatus,
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    recordedAt: String(payload.recorded_at),
  }
}

function extractCurrentVersion(details?: string): number | undefined {
  if (!details) return undefined
  const match = /current_version=(\d+)/.exec(details)
  if (!match) return undefined
  const parsed = Number(match[1])
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

function mapSupabaseFinanceError(
  error: SupabaseErrorLike,
  fallbackMessage: string,
): {
  readonly ok: false
  readonly code: FinanceErrorCode
  readonly message: string
  readonly currentVersion?: number
} {
  const code = (error.code ?? '').toUpperCase()
  const message = (error.message ?? '').toLowerCase()

  if (isExpiredSessionError(code, message)) {
    return {
      ok: false,
      code: 'session_expired',
      message: 'Sua sessão expirou. Entre novamente para continuar.',
    }
  }

  if (code === 'P0411' || message.includes('version_conflict')) {
    const currentVersion = extractCurrentVersion(error.details)
    return {
      ok: false,
      code: 'version_conflict',
      currentVersion,
      message:
        currentVersion !== undefined
          ? `Esta obrigação foi atualizada por outra operação (versão atual ${currentVersion}). Recarregue o saldo antes de confirmar um novo pagamento.`
          : 'Esta obrigação foi atualizada por outra operação. Recarregue o saldo antes de confirmar um novo pagamento.',
    }
  }

  if (code === 'P0410' || message.includes('idempotency_abandoned')) {
    return {
      ok: false,
      code: 'command_abandoned',
      message:
        'A tentativa anterior com esta chave foi cancelada definitivamente no servidor para evitar duplicação.',
    }
  }

  if (code === 'P0409' || message.includes('idempotency_conflict')) {
    return {
      ok: false,
      code: 'idempotency_conflict',
      message:
        'Esta confirmação já foi registrada com dados diferentes. Atualize a tela antes de iniciar outra operação.',
    }
  }

  if (
    code === '23505' ||
    message.includes('already has an active financial obligation') ||
    message.includes('already has an active freight financial obligation')
  ) {
    if (message.includes('financial_settlements_reversal_of_key')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Este pagamento já foi desfeito anteriormente.',
      }
    }
    const isFreightDuplicate =
      message.includes('freight') || message.includes('unique_acquisition_freight')
    const isDirectCostDuplicate =
      message.includes('direct cost') || message.includes('unique_cost_entry')
    return {
      ok: false,
      code: 'duplicate_link',
      message: isFreightDuplicate
        ? 'O frete direto desta aquisição já possui uma obrigação financeira ativa vinculada (evitando lançamento duplicado).'
        : isDirectCostDuplicate
          ? 'Este gasto direto pré-venda já possui uma obrigação financeira ativa vinculada (evitando dupla liquidação).'
          : 'Esta origem já possui uma obrigação financeira ativa vinculada (evitando lançamento duplicado).',
    }
  }

  if (code === '42501') {
    return {
      ok: false,
      code: 'forbidden',
      message: 'Sua conta não tem permissão ativa para consultar ou alterar dados financeiros desta empresa.',
    }
  }

  if (code === '23503') {
    return {
      ok: false,
      code: 'not_found',
      message: 'Registro financeiro ou origem vinculada não encontrados na empresa autorizada.',
    }
  }

  if (code === '22023' || code === '22000') {
    if (message.includes('exceeds remaining obligation balance')) {
      return {
        ok: false,
        code: 'validation',
        message: 'O valor do pagamento excede o saldo em aberto desta obrigação.',
      }
    }
    if (message.includes('already fully paid')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Esta obrigação já está totalmente quitada.',
      }
    }
    if (message.includes('settlement_date cannot be before') || message.includes('initial_payment_date cannot be before')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A data efetiva do pagamento não pode ser futura nem anterior a 01/01/1970.',
      }
    }
    if (message.includes('acquisition obligations exceed distributable base')) {
      return {
        ok: false,
        code: 'validation',
        message:
          'A soma das obrigações abertas para esta aquisição ultrapassa a base distribuível (valor contratado + frete adicional).',
      }
    }
    if (message.includes('freight obligations exceed acquisition direct_freight_cents')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A obrigação de frete a terceiro excede o frete adicional declarado nesta aquisição.',
      }
    }
    if (message.includes('unknown contracted_amount_cents')) {
      return {
        ok: false,
        code: 'validation',
        message:
          'Não é possível abrir obrigação sobre uma aquisição com valor contratado desconhecido.',
      }
    }
    if (message.includes('date_from cannot exceed date_to')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A data inicial do filtro não pode ser maior que a data final.',
      }
    }
    if (message.includes('já foi desfeito')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Este pagamento já foi desfeito anteriormente.',
      }
    }
    if (message.includes('já é um estorno')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Não é possível estornar um lançamento que já é um estorno.',
      }
    }
    if (message.includes('somente pagamentos de despesas gerais')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Somente pagamentos de despesas gerais podem ser desfeitos por esta ação.',
      }
    }
    if (message.includes('pelo menos 5 caracteres')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Informe um motivo com pelo menos 5 caracteres.',
      }
    }
    if (message.includes('não pode ser anterior à data do pagamento')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A data do estorno não pode ser anterior à data do pagamento.',
      }
    }
    if (message.includes('não pode ser anterior a 1970-01-01 nem futura')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A data do estorno não pode ser futura nem anterior a 01/01/1970.',
      }
    }
    return {
      ok: false,
      code: 'validation',
      message: 'Os dados informados não passaram na validação financeira do servidor. Revise e tente novamente.',
    }
  }

  if (
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('fetch failed') ||
    message.includes('err_failed') ||
    message.includes('load failed') ||
    message.includes('aborted')
  ) {
    return {
      ok: false,
      code: 'network',
      message:
        'A resposta do servidor foi perdida, mas a operação financeira pode já ter sido gravada no banco. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
    }
  }

  return {
    ok: false,
    code: 'unknown',
    message: fallbackMessage,
  }
}

const READ_FAILURE = 'Não foi possível carregar agora.'

/** Numa leitura nada foi gravado: a falha de rede não pode falar em operação já registrada. */
function mapSupabaseReadError(error: Parameters<typeof mapSupabaseFinanceError>[0], fallbackMessage: string) {
  const result = mapSupabaseFinanceError(error, fallbackMessage)
  return !result.ok && result.code === 'network' ? { ...result, message: READ_FAILURE } : result
}

export function createSupabaseFinanceService(client: SupabaseClient): FinanceService {
  return {
    async materializeExpenses(companyId) {
      const message = 'Não foi possível gerar as despesas fixas. Atualize para tentar de novo.'
      try {
        const { data, error } = await client.rpc('materialize_recurring_expenses', { p_company_id: companyId })
        if (error) return mapSupabaseFinanceError(error, message)
        if (data?.companyId !== companyId || !Array.isArray(data.skipped)) return { ok: false, code: 'unknown', message }
        return { ok: true, data: data.skipped }
      } catch {
        return { ok: false, code: 'network', message }
      }
    },

    async queryExpenses(companyId, month) {
      const message = 'Não foi possível consultar as despesas.'
      try {
        const { data, error } = await client.rpc('query_expenses', { p_company_id: companyId, p_month: month + '-01' })
        if (error) return mapSupabaseReadError(error, message)
        const result = data as ExpenseStatement
        if (result.companyId !== companyId || result.month !== month + '-01' ||
          !Array.isArray(result.expenses) || !Array.isArray(result.templates) ||
          ![...result.expenses, ...result.templates].every(row => row.id && row.version > 0 &&
            (row.category === null || Object.hasOwn(categories, row.category)) && parseMoneyCents(row.amountCents) > 0)
        ) return { ok: false, code: 'unknown', message }
        return { ok: true, data: result }
      } catch {
        return { ok: false, code: 'network', message: READ_FAILURE }
      }
    },

    async manageExpense({ companyId, idempotencyKey, change }) {
      const { data, error } = await client.rpc('manage_expense', {
        p_company_id: companyId, p_idempotency_key: idempotencyKey, p_action: change.action,
        ...('id' in change && { p_id: change.id, p_version: change.version }),
        ...('category' in change && { p_category: change.category }),
        ...('reason' in change && { p_reason: change.reason }),
        ...('description' in change && { p_description: change.description, p_amount_cents: change.amountCents,
          p_due_day: change.dueDay, p_due_month_offset: change.offset, p_note: change.note }),
        ...('startMonth' in change && { p_start_month: change.startMonth + '-01' }),
        ...('endMonth' in change && change.endMonth && { p_end_month: change.endMonth + '-01' }),
      })
      if (error && ['22023', '23514', '23502'].includes(error.code)) {
        return { ok: false, code: 'validation', message: 'Confira os dados e atualize a lista se a despesa já mudou.' }
      }
      const message = 'Não foi possível confirmar a alteração da despesa.'
      if (error) return mapSupabaseFinanceError(error, message)
      if (!data?.id || data.companyId !== companyId) return { ok: false, code: 'unknown', message }
      return { ok: true, data: data.id }
    },

    queryFiscalRevenue: createFiscalRevenueReader(client),
    queryMeiObligations: createMeiObligationsReader(client),

    async manageMeiObligations({ companyId, idempotencyKey, change }) {
      const { data, error } = await client.rpc('manage_mei_obligations', {
        p_company_id: companyId, p_idempotency_key: idempotencyKey, p_change: change,
      })
      const message = 'Não foi possível salvar a alteração nas obrigações do MEI.'
      if (error?.code === '22023') return { ok: false, code: 'validation', message: 'Confira os dados informados e o regime vigente.' }
      if (error) return mapSupabaseFinanceError(error, message)
      if (!data?.eventId || data.companyId !== companyId) return { ok: false, code: 'unknown', message }
      return { ok: true, data: data.eventId }
    },

    async manageFiscalSettings({ companyId, idempotencyKey, change }) {
      const fields = change.kind === 'regime' ? { p_starts_on: change.startsOn } : {
        p_year: change.year, p_annual_limit_cents: change.annualLimitCents,
        p_tolerance_basis_points: change.toleranceBasisPoints,
      }
      const { data, error } = await client.rpc('manage_fiscal_settings', {
        p_company_id: companyId, p_idempotency_key: idempotencyKey, p_regime: change.regime, ...fields,
      })
      if (error?.code === '22023') return { ok: false, code: 'validation', message: 'Confira os dados da configuração fiscal.' }
      const message = 'Não foi possível confirmar a configuração fiscal.'
      if (error) return mapSupabaseFinanceError(error, message)
      if (!data?.eventId || data.companyId !== companyId) return { ok: false, code: 'unknown', message }
      return { ok: true, data: data.eventId }
    },

    queryCashBoxes: createCashBoxesReader(client),

    async manageCashBoxes({ companyId, idempotencyKey, change }) {
      const fields = change.kind === 'rate'
        ? { p_start_month: change.startMonth + '-01', p_basis_points: change.basisPoints }
        : change.kind === 'reverse'
          ? { p_reversal_of: change.reversalOf, p_reason: change.reason }
          : { p_source: change.source, p_target: change.target, p_amount_cents: change.amountCents,
              p_reason: change.reason, p_effective_date: change.effectiveDate }
      const { data, error } = await client.rpc('manage_cash_boxes', {
        p_company_id: companyId, p_idempotency_key: idempotencyKey, p_action: change.kind, ...fields,
      })
      if (error?.code === '22023') return { ok: false, code: 'validation',
        message: error.message === 'insufficient_box_balance' ? 'Saldo insuficiente na caixinha.'
          : 'Confira os dados das caixinhas e os estornos já registrados.' }
      const failure = 'Não foi possível confirmar a alteração nas caixinhas.'
      if (error) return mapSupabaseFinanceError(error, failure)
      if (!data?.eventId || data.companyId !== companyId) return { ok: false, code: 'unknown', message: failure }
      return { ok: true, data: data.eventId }
    },

    async queryOwnerTransfers(companyId, startDate, endDate) {
      const failure = 'Não foi possível consultar retiradas e aportes.'
      try {
        const { data, error } = await client.rpc('query_owner_transfers', {
          p_company_id: companyId, p_start_date: startDate, p_end_date: endDate,
        })
        if (error) return mapSupabaseReadError(error, failure)
        const statement = data as OwnerTransferStatement
        if (statement.companyId !== companyId || statement.startDate !== startDate || statement.endDate !== endDate ||
          !Array.isArray(statement.events) || !statement.events.every(row =>
            row.id && (row.kind === 'withdrawal' || row.kind === 'contribution') &&
            row.effectiveDate >= startDate && row.effectiveDate <= endDate && parseMoneyCents(row.amountCents) > 0
          )) return { ok: false, code: 'unknown', message: failure }
        if (statement.productWithdrawals !== undefined && (!Array.isArray(statement.productWithdrawals) ||
          !statement.productWithdrawals.every(row =>
            row.id && row.itemId && row.sku && row.title && row.reason &&
            row.effectiveDate >= startDate && row.effectiveDate <= endDate &&
            (row.costCents === null ||
              (typeof row.costCents === 'string' && parseMoneyCents(row.costCents) >= 0)) &&
            (row.reversedDate === null || (row.reversedDate >= row.effectiveDate && row.reversalReason))
          ))) return { ok: false, code: 'unknown', message: failure }
        for (const total of Object.values(statement.months)) {
          parseAggregateMoneyCents(total.withdrawnCents)
          parseAggregateMoneyCents(total.contributedCents)
        }
        return { ok: true, data: statement }
      } catch {
        return { ok: false, code: 'network', message: READ_FAILURE }
      }
    },

    async recordOwnerTransfer(input) {
      const { data, error } = await client.rpc('record_owner_transfer', {
        p_company_id: input.companyId, p_idempotency_key: input.idempotencyKey,
        ...('reversalOf' in input
          ? { p_reversal_of: input.reversalOf, p_reason: input.reason }
          : { p_kind: input.kind, p_amount_cents: input.amountCents, p_effective_date: input.effectiveDate,
              p_payment_method: input.paymentMethod, p_note: input.note }),
      })
      if (error?.code === '22023') {
        return { ok: false, code: 'validation', message: error.message === 'invalid_transfer_date'
          ? 'Use uma data até hoje e posterior ao corte de abertura.'
          : 'Movimento recusado. Confira os dados e os estornos já registrados.' }
      }
      const failure = 'Não foi possível confirmar o movimento do titular.'
      if (error) return mapSupabaseFinanceError(error, failure)
      if (!data?.eventId || data.companyId !== input.companyId) return { ok: false, code: 'unknown', message: failure }
      return { ok: true, data: data.eventId }
    },

    async queryOpeningSettlements(companyId, positionDate) {
      const failure = 'Não foi possível consultar os saldos de abertura.'
      try {
        const { data, error } = await client.rpc('query_opening_settlements', {
          p_company_id: companyId, p_position_date: positionDate ?? null,
        })
        if (error) return mapSupabaseReadError(error, failure)
        const statement = data as OpeningStatement
        if (statement.companyId !== companyId || statement.positionDate !== (positionDate ?? statement.businessDate) ||
          !Array.isArray(statement.balances) || !statement.balances.every(row =>
            (row.nature === 'receivable' || row.nature === 'payable') && Array.isArray(row.history) &&
            parseMoneyCents(row.originalCents) === parseMoneyCents(row.settledCents) + parseMoneyCents(row.remainingCents)
          )) return { ok: false, code: 'unknown', message: failure }
        return { ok: true, data: statement }
      } catch {
        return { ok: false, code: 'network', message: READ_FAILURE }
      }
    },

    async recordOpeningSettlement(input) {
      const { data, error } = await client.rpc('record_opening_settlement', {
        p_company_id: input.companyId, p_idempotency_key: input.idempotencyKey,
        p_balance_id: input.balanceId, p_item_id: input.itemId,
        p_expected_version: input.expectedVersion,
        ...(input.kind === 'write_off' ? { p_write_off: true, p_reason: input.reason } : {}),
        ...(input.kind !== 'reverse'
          ? { p_amount_cents: input.amountCents, p_effective_date: input.effectiveDate }
          : { p_reversal_of: input.reversalOf, p_reason: input.reason }),
      })
      if (error?.code === 'P0411') {
        return { ok: false, code: 'version_conflict', message: 'O saldo mudou. Confira os valores atualizados e tente novamente.' }
      }
      if (error?.code === '22023') {
        return { ok: false, code: 'validation', message: error.message === 'opening_balance_exceeded'
          ? 'O valor excede o saldo restante. Confira o saldo atualizado.'
          : 'Operação recusada. Confira a data, o saldo e os estornos já registrados.' }
      }
      const failure = 'Não foi possível confirmar o movimento de abertura.'
      if (error) return mapSupabaseFinanceError(error, failure)
      if (!data?.eventId || data.companyId !== input.companyId) return { ok: false, code: 'unknown', message: failure }
      return { ok: true, data: data.eventId }
    },

    async exportEntries(
      companyId: string,
      kind: FinanceExportKind,
      query?: Partial<FinanceQuery> & { readonly acquisitionId?: string | null },
    ): Promise<FinanceResult<FinanceExport>> {
      const failure = 'Não foi possível exportar o financeiro desta empresa.'
      try {
        const { data, error } = await client.rpc('export_company_financial_entries', {
          p_company_id: companyId,
          p_kind: kind,
          p_date_from: query?.dateFrom?.trim() ? query.dateFrom.trim() : null,
          p_date_to: query?.dateTo?.trim() ? query.dateTo.trim() : null,
          p_origin: query?.origin && query.origin !== 'all' ? query.origin : null,
          p_obligation_status:
            query?.obligationStatus && query.obligationStatus !== 'all'
              ? query.obligationStatus
              : null,
          p_acquisition_id: query?.acquisitionId ?? null,
        })
        if (error) {
          return mapSupabaseReadError(error, failure)
        }
        const payload = data as RawExportPayload | null
        if (
          !payload ||
          typeof payload !== 'object' ||
          (payload.status !== 'ok' && payload.status !== 'too_large') ||
          payload.company_id !== companyId ||
          payload.kind !== kind ||
          !Array.isArray(payload.items)
        ) {
          return { ok: false, code: 'unknown', message: failure }
        }
        return { ok: true, data: normalizeExportPayload(payload, kind) }
      } catch (err) {
        return mapSupabaseReadError(
          { message: err instanceof Error ? err.message : String(err) },
          failure,
        )
      }
    },

    async queryOverview(
      companyId: string,
      query?: Partial<FinanceQuery> & { readonly acquisitionId?: string | null },
    ): Promise<FinanceResult<FinancialOverview>> {
      try {
        const { data, error } = await client.rpc('query_company_financial_overview', {
          p_company_id: companyId,
          p_date_from: query?.dateFrom?.trim() ? query.dateFrom.trim() : null,
          p_date_to: query?.dateTo?.trim() ? query.dateTo.trim() : null,
          p_origin: query?.origin && query.origin !== 'all' ? query.origin : null,
          p_obligation_status:
            query?.obligationStatus && query.obligationStatus !== 'all'
              ? query.obligationStatus
              : null,
          p_acquisition_id: query?.acquisitionId ?? null,
          p_obligations_limit: 200,
          p_obligations_offset: 0,
          p_cash_limit: 200,
          p_cash_offset: 0,
        })

        if (error) {
          return mapSupabaseReadError(
            error,
            'Não foi possível carregar o painel financeiro e o caixa desta empresa.',
          )
        }

        const payload = data as RawOverviewPayload | null
        if (!payload) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta vazia ao consultar os dados financeiros.',
          }
        }

        return {
          ok: true,
          data: {
            companyId: String(payload.company_id),
            businessDate: String(payload.business_date),
            timezone: String(payload.timezone),
            hasOpeningBalance: Boolean(payload.has_opening_balance),
            acquisitionCoverage: normalizeAcquisitionCoverage(payload.acquisition_coverage),
            cashCompany: {
              entryCount: Number(payload.cash_company.entry_count ?? 0),
              totalInflowsCents: parseAggregateMoneyCents(payload.cash_company.total_inflows_cents),
              totalOutflowsCents: parseAggregateMoneyCents(payload.cash_company.total_outflows_cents),
              netRegisteredMovementsCents: parseAggregateMoneyCents(
                payload.cash_company.net_registered_movements_cents,
                { allowNegative: true },
              ),
            },
            cashFiltered: {
              entryCount: Number(payload.cash_filtered.entry_count ?? 0),
              totalInflowsCents: parseAggregateMoneyCents(payload.cash_filtered.total_inflows_cents),
              totalOutflowsCents: parseAggregateMoneyCents(payload.cash_filtered.total_outflows_cents),
              netRegisteredMovementsCents: parseAggregateMoneyCents(
                payload.cash_filtered.net_registered_movements_cents,
                { allowNegative: true },
              ),
              byOrigin: {
                acquisition_supplier: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.acquisition_supplier,
                ),
                acquisition_freight: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.acquisition_freight,
                ),
                direct_item_cost: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.direct_item_cost,
                ),
                general_expense: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.general_expense,
                ),
                general_expense_reversal: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.general_expense_reversal ?? 0,
                ),
                reservation_receipt: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.reservation_receipt ?? 0,
                ),
                reservation_refund: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.reservation_refund ?? 0,
                ),
                sale_receipt: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.sale_receipt ?? 0,
                ),
                sale_fee_settlement: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.sale_fee_settlement ?? 0,
                ),
                sale_freight_settlement: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.sale_freight_settlement ?? 0,
                ),
                sale_refund: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.sale_refund ?? 0,
                ),
                sale_charge_recovery: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.sale_charge_recovery ?? 0,
                ),
                opening_receipt: parseAggregateMoneyCents(payload.cash_filtered.by_origin.opening_receipt ?? 0),
                opening_payment: parseAggregateMoneyCents(payload.cash_filtered.by_origin.opening_payment ?? 0),
                opening_receipt_reversal: parseAggregateMoneyCents(payload.cash_filtered.by_origin.opening_receipt_reversal ?? 0),
                opening_payment_reversal: parseAggregateMoneyCents(payload.cash_filtered.by_origin.opening_payment_reversal ?? 0),
                owner_contribution: parseAggregateMoneyCents(payload.cash_filtered.by_origin.owner_contribution ?? 0),
                owner_withdrawal: parseAggregateMoneyCents(payload.cash_filtered.by_origin.owner_withdrawal ?? 0),
                owner_contribution_reversal: parseAggregateMoneyCents(payload.cash_filtered.by_origin.owner_contribution_reversal ?? 0),
                owner_withdrawal_reversal: parseAggregateMoneyCents(payload.cash_filtered.by_origin.owner_withdrawal_reversal ?? 0),
                exchange_boot_receipt: parseAggregateMoneyCents(
                  payload.cash_filtered.by_origin.exchange_boot_receipt ?? 0,
                ),
              },
            },
            obligationsSummary: {
              totalCount: Number(payload.obligations_summary.total_count ?? 0),
              openCount: Number(payload.obligations_summary.open_count ?? 0),
              partiallyPaidCount: Number(payload.obligations_summary.partially_paid_count ?? 0),
              paidCount: Number(payload.obligations_summary.paid_count ?? 0),
              totalExpectedRemainingCents: parseAggregateMoneyCents(
                payload.obligations_summary.total_expected_remaining_cents,
              ),
              overdueCount: Number(payload.obligations_summary.overdue_count ?? 0),
              overdueRemainingCents: parseAggregateMoneyCents(
                payload.obligations_summary.overdue_remaining_cents,
              ),
              noDueDateOpenCount: Number(payload.obligations_summary.no_due_date_open_count ?? 0),
            },
            obligationsFilteredTotal: Number(payload.obligations_filtered_total ?? 0),
            obligations: (payload.obligations ?? []).map(normalizeObligationRow),
            cashEntries: (payload.cash_entries ?? []).map(normalizeCashEntryRow),
            unlinkedDirectCostsTotal: Number(
              payload.unlinked_direct_costs_total ?? (payload.unlinked_direct_costs ?? []).length,
            ),
            unlinkedDirectCosts: (payload.unlinked_direct_costs ?? []).map(
              normalizeUnlinkedDirectCostRow,
            ),
          },
        }
      } catch (err) {
        return mapSupabaseReadError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar o painel financeiro e o caixa desta empresa.',
        )
      }
    },

    async queryUnlinkedDirectCosts(
      companyId: string,
      query?: UnlinkedDirectCostsQuery,
    ): Promise<FinanceResult<UnlinkedDirectCostsPage>> {
      try {
        const { data, error } = await client.rpc('query_unlinked_direct_costs', {
          p_company_id: companyId,
          p_search: query?.search?.trim() ? query.search.trim() : null,
          p_limit: query?.limit ?? 25,
          p_offset: query?.offset ?? 0,
        })

        if (error) {
          return mapSupabaseReadError(
            error,
            'Não foi possível consultar os custos diretos elegíveis desta empresa.',
          )
        }

        const payload = data as RawUnlinkedDirectCostsPagePayload | null
        if (!payload) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta vazia ao consultar os custos diretos elegíveis.',
          }
        }

        return {
          ok: true,
          data: {
            companyId: String(payload.company_id),
            totalUnlinkedCount: Number(payload.total_unlinked_count ?? 0),
            filteredTotalCount: Number(payload.filtered_total_count ?? 0),
            limit: Number(payload.limit ?? (query?.limit ?? 25)),
            offset: Number(payload.offset ?? (query?.offset ?? 0)),
            hasMore: Boolean(payload.has_more),
            items: (payload.items ?? []).map(normalizeUnlinkedDirectCostRow),
          },
        }
      } catch (err) {
        return mapSupabaseReadError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível consultar os custos diretos elegíveis desta empresa.',
        )
      }
    },

    async queryManagerialResult(
      companyId: string,
      query?: ManagerialResultQuery,
    ): Promise<FinanceResult<CompanyManagerialResultReport>> {
      try {
        const { data, error } = await client.rpc('query_company_managerial_result', {
          p_company_id: companyId,
          p_date_from: query?.dateFrom?.trim() ? query.dateFrom.trim() : null,
          p_date_to: query?.dateTo?.trim() ? query.dateTo.trim() : null,
        })

        if (error) {
          return mapSupabaseReadError(
            error,
            'Não foi possível carregar o relatório gerencial desta empresa.',
          )
        }

        const raw = data as Record<string, unknown> | null
        if (!raw || !raw.summary) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta incompleta ao consultar o relatório gerencial.',
          }
        }

        const s = raw.summary as Record<string, unknown>
        const rawMonths = Array.isArray(raw.by_month) ? raw.by_month : []
        const rawDisposals = Array.isArray(raw.disposals) ? raw.disposals : []
        const rawAdjustments = Array.isArray(raw.adjustments) ? raw.adjustments : []
        const rawRecoveries = Array.isArray(raw.charge_recoveries) ? raw.charge_recoveries : []

        const byMonth: ManagerialMonthlyResultSlice[] = rawMonths.map((entry) => {
          const m = entry as Record<string, unknown>
          return {
            competenceYear: Number(m.competence_year),
            competenceMonth: Number(m.competence_month),
            salesNetRevenueCents: parseAggregateMoneyCents(
              (m.sales_net_revenue_cents as string | number | bigint) ?? 0,
              { allowNegative: true },
            ),
            salesKnownProfitCents: parseAggregateMoneyCents(
              (m.sales_known_profit_cents as string | number | bigint) ?? 0,
              { allowNegative: true },
            ),
            salesIncompleteCostCount: Number(m.sales_incomplete_cost_count ?? 0),
            adjustmentsRevenueImpactCents: parseAggregateMoneyCents(
              (m.adjustments_revenue_impact_cents as string | number | bigint) ?? 0,
              { allowNegative: true },
            ),
            adjustmentsReintegratedCostCents: parseAggregateMoneyCents(
              (m.adjustments_reintegrated_cost_cents as string | number | bigint) ?? 0,
            ),
            adjustmentsKnownProfitImpactCents: parseAggregateMoneyCents(
              (m.adjustments_known_profit_impact_cents as string | number | bigint) ?? 0,
              { allowNegative: true },
            ),
            adjustmentsIncompleteCostCount: Number(m.adjustments_incomplete_cost_count ?? 0),
            chargeRecoveriesTotalCents: parseAggregateMoneyCents(
              (m.charge_recoveries_total_cents as string | number | bigint) ?? 0,
            ),
            disposalCount: Number(m.disposal_count ?? 0),
            disposalKnownCostCount: Number(m.disposal_known_cost_count ?? 0),
            disposalUnknownCostCount: Number(m.disposal_unknown_cost_count ?? 0),
            disposalKnownLossCents: parseAggregateMoneyCents(
              (m.disposal_known_loss_cents as string | number | bigint) ?? 0,
            ),
            netKnownManagerialResultCents: parseAggregateMoneyCents(
              (m.net_known_managerial_result_cents as string | number | bigint) ?? 0,
              { allowNegative: true },
            ),
            hasIncompleteCostCoverage: Boolean(m.has_incomplete_cost_coverage),
          }
        })

        const disposals: ManagerialDisposalLossItem[] = rawDisposals.map((entry) => {
          const d = entry as Record<string, unknown>
          return {
            eventId: String(d.event_id),
            itemId: String(d.item_id),
            sku: String(d.sku),
            title: String(d.title),
            cycleNumber: Number(d.cycle_number ?? 1),
            disposalDate: String(d.disposal_date),
            competenceYear: Number(d.competence_year),
            competenceMonth: Number(d.competence_month),
            reason: String(d.reason ?? ''),
            costState: d.cost_state === 'known' ? 'known' : 'unknown',
            remainingCostCents: parseOptionalMoneyCents(
              d.remaining_cost_cents as number | string | null | undefined,
            ),
            managerialLossCents: parseOptionalMoneyCents(
              d.managerial_loss_cents as number | string | null | undefined,
            ),
            cashImpactCents: parseMoneyCents(0),
            recordedAt: String(d.recorded_at),
          }
        })

        const adjustments: ManagerialSaleAdjustmentEntry[] = rawAdjustments.map((entry) => {
          const a = entry as Record<string, unknown>
          return {
            adjustmentId: String(a.adjustment_id),
            saleId: String(a.sale_id),
            adjustmentKind: a.adjustment_kind as SaleAdjustmentKind,
            effectiveDate: String(a.effective_date),
            competenceYear: Number(a.competence_year),
            competenceMonth: Number(a.competence_month),
            revenueAdjustmentCents: parseMoneyCents(a.revenue_adjustment_cents as number | string),
            cancelledReceivableCents: parseMoneyCents(
              a.cancelled_receivable_cents as number | string,
            ),
            costCompleteness: a.cost_completeness as SaleAdjustmentCostCompleteness,
            reintegratedCostCents: parseOptionalMoneyCents(
              a.reintegrated_cost_cents as number | string | null | undefined,
            ),
            profitImpactCents: parseOptionalMoneyCents(
              a.profit_impact_cents as number | string | null | undefined,
              { allowNegative: true },
            ),
            reason: String(a.reason),
            recordedAt: String(a.recorded_at),
          }
        })

        const chargeRecoveries: ManagerialChargeRecoveryEntry[] = rawRecoveries.map((entry) => {
          const r = entry as Record<string, unknown>
          return {
            recoveryId: String(r.recovery_id),
            saleId: String(r.sale_id),
            chargeId: String(r.charge_id),
            chargeKind: r.charge_kind as SaleChargeKind,
            effectiveDate: String(r.effective_date),
            competenceYear: Number(r.competence_year),
            competenceMonth: Number(r.competence_month),
            amountCents: parseMoneyCents(r.amount_cents as number | string),
            reason: String(r.reason),
            creditReference: (r.credit_reference as string | null) ?? null,
            recordedAt: String(r.recorded_at),
          }
        })

        return {
          ok: true,
          data: {
            companyId: String(raw.company_id),
            businessDate: String(raw.business_date),
            timezone: String(raw.timezone),
            dateFrom: (raw.date_from as string | null) ?? null,
            dateTo: (raw.date_to as string | null) ?? null,
            summary: {
              salesNetRevenueCents: parseAggregateMoneyCents(
                (s.sales_net_revenue_cents as string | number | bigint) ?? 0,
                { allowNegative: true },
              ),
              salesKnownCostCents: parseAggregateMoneyCents(
                (s.sales_known_cost_cents as string | number | bigint) ?? 0,
              ),
              salesKnownProfitCents: parseAggregateMoneyCents(
                (s.sales_known_profit_cents as string | number | bigint) ?? 0,
                { allowNegative: true },
              ),
              salesCompleteCostCount: Number(s.sales_complete_cost_count ?? 0),
              salesIncompleteCostCount: Number(s.sales_incomplete_cost_count ?? 0),
              adjustmentsRevenueImpactCents: parseAggregateMoneyCents(
                (s.adjustments_revenue_impact_cents as string | number | bigint) ?? 0,
                { allowNegative: true },
              ),
              adjustmentsReintegratedCostCents: parseAggregateMoneyCents(
                (s.adjustments_reintegrated_cost_cents as string | number | bigint) ?? 0,
              ),
              adjustmentsKnownProfitImpactCents: parseAggregateMoneyCents(
                (s.adjustments_known_profit_impact_cents as string | number | bigint) ?? 0,
                { allowNegative: true },
              ),
              adjustmentsCompleteCount: Number(s.adjustments_complete_count ?? 0),
              adjustmentsIncompleteCostCount: Number(s.adjustments_incomplete_cost_count ?? 0),
              chargeRecoveriesTotalCents: parseAggregateMoneyCents(
                (s.charge_recoveries_total_cents as string | number | bigint) ?? 0,
              ),
              disposalCount: Number(s.disposal_count ?? 0),
              disposalKnownCostCount: Number(s.disposal_known_cost_count ?? 0),
              disposalUnknownCostCount: Number(s.disposal_unknown_cost_count ?? 0),
              disposalKnownLossCents: parseAggregateMoneyCents(
                (s.disposal_known_loss_cents as string | number | bigint) ?? 0,
              ),
              disposalProfitImpactCents: parseAggregateMoneyCents(
                (s.disposal_profit_impact_cents as string | number | bigint) ?? 0,
                { allowNegative: true },
              ),
              disposalLossCoverage:
                (s.disposal_loss_coverage as ManagerialLossCoverage | undefined) ?? 'none',
              netKnownManagerialResultCents: parseAggregateMoneyCents(
                (s.net_known_managerial_result_cents as string | number | bigint) ?? 0,
                { allowNegative: true },
              ),
              hasIncompleteCostCoverage: Boolean(s.has_incomplete_cost_coverage),
            },
            byMonth,
            disposals,
            adjustments,
            chargeRecoveries,
          },
        }
      } catch (err) {
        return mapSupabaseReadError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar o relatório gerencial desta empresa.',
        )
      }
    },

    async getObligationDetail(
      companyId: string,
      obligationId: string,
    ): Promise<FinanceResult<FinancialObligationDetail>> {
      try {
        const { data, error } = await client.rpc('get_financial_obligation_detail', {
          p_company_id: companyId,
          p_obligation_id: obligationId,
        })

        if (error) {
          return mapSupabaseReadError(
            error,
            'Não foi possível carregar o detalhe desta obrigação financeira.',
          )
        }

        const payload = data as RawObligationDetailPayload | null
        if (!payload || !payload.obligation) {
          return {
            ok: false,
            code: 'not_found',
            message: 'Obrigação financeira não encontrada nesta empresa.',
          }
        }

        return {
          ok: true,
          data: {
            businessDate: String(payload.business_date),
            timezone: String(payload.timezone),
            obligation: normalizeObligationRow(payload.obligation),
            settlements: (payload.settlements ?? []).map(normalizeSettlementRow),
          },
        }
      } catch (err) {
        return mapSupabaseReadError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar o detalhe desta obrigação financeira.',
        )
      }
    },

    async createObligation(
      input: CreateObligationInput,
    ): Promise<FinanceResult<CreateObligationResult>> {
      const categorized = input.obligationOrigin === 'general_expense' && !!input.expenseCategory
      try {
        const { data, error } = await client
          .rpc(categorized ? 'create_categorized_expense' : 'create_financial_obligation', {
            ...(categorized ? { p_expense_category: input.expenseCategory } : {}),
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_obligation_origin: input.obligationOrigin,
            p_description: input.description,
            p_competence_date: input.competenceDate,
            p_original_amount_cents: input.originalAmountCents,
            p_due_date: input.dueDate ?? null,
            p_origin_acquisition_id: input.originAcquisitionId ?? null,
            p_origin_cost_entry_id: input.originCostEntryId ?? null,
            p_counterparty_name: input.counterpartyName ?? null,
            p_notes: input.notes ?? null,
            p_initial_payment_cents: input.initialPaymentCents ?? null,
            p_initial_payment_date: input.initialPaymentDate ?? null,
            p_payment_method: input.paymentMethod ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseFinanceError(
            error,
            'A resposta do servidor não pôde ser confirmada ao registrar a obrigação. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao registrar a obrigação financeira. Verifique o resultado antes de tentar novamente.',
          }
        }

        return {
          ok: true,
          data: parseCreateObligationPayload(Boolean(row.replayed), String(row.execution_id), row.response_payload),
        }
      } catch (err) {
        return mapSupabaseFinanceError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor não pôde ser confirmada ao registrar a obrigação. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
        )
      }
    },

    async recordSettlement(
      input: RecordSettlementInput,
    ): Promise<FinanceResult<RecordSettlementResult>> {
      try {
        const { data, error } = await client
          .rpc('record_financial_settlement', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_obligation_id: input.obligationId,
            p_amount_cents: input.amountCents,
            p_settlement_date: input.settlementDate,
            p_expected_version: input.expectedVersion ?? null,
            p_payment_method: input.paymentMethod ?? null,
            p_notes: input.notes ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseFinanceError(
            error,
            'A resposta do servidor não pôde ser confirmada ao registrar o pagamento. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao registrar o pagamento. Verifique o resultado antes de tentar novamente.',
          }
        }

        return {
          ok: true,
          data: parseRecordSettlementPayload(Boolean(row.replayed), String(row.execution_id), row.response_payload),
        }
      } catch (err) {
        return mapSupabaseFinanceError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor não pôde ser confirmada ao registrar o pagamento. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
        )
      }
    },

    async reverseSettlement(
      input: ReverseSettlementInput,
    ): Promise<FinanceResult<ReverseSettlementResult>> {
      try {
        const { data, error } = await client
          .rpc('reverse_financial_settlement', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_settlement_id: input.settlementId,
            p_reason: input.reason,
            p_reversal_date: input.reversalDate ?? null,
            p_expected_version: input.expectedVersion ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseFinanceError(
            error,
            'A resposta do servidor não pôde ser confirmada ao desfazer o pagamento. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao desfazer o pagamento. Verifique o resultado antes de tentar novamente.',
          }
        }

        return {
          ok: true,
          data: parseReverseSettlementPayload(
            Boolean(row.replayed),
            String(row.execution_id),
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseFinanceError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor não pôde ser confirmada ao desfazer o pagamento. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
        )
      }
    },

    async checkCommandResult(
      companyId: string,
      commandType: FinanceCommandType,
      idempotencyKey: string,
    ): Promise<FinanceResult<ReconciledFinanceCommand>> {
      try {
        const { data, error } = await client
          .rpc('get_idempotent_command_result', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcReconcileRow[]>()

        if (error) {
          return mapSupabaseFinanceError(
            error,
            'Não foi possível verificar o resultado da tentativa financeira anterior no servidor.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcReconcileRow | undefined)
        if (!row || row.command_status === 'not_found') {
          return { ok: true, data: { status: 'not_found' } }
        }
        if (row.command_status === 'in_progress') {
          return { ok: true, data: { status: 'in_progress' } }
        }
        if (row.command_status === 'abandoned') {
          return { ok: true, data: { status: 'abandoned' } }
        }
        if (!row.execution_id || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Recibo incompleto retornado pela reconciliação financeira.',
          }
        }

        if (isFinanceMovement(commandType)) {
          return { ok: true, data: { status: 'completed', commandType } }
        }
        if (commandType === 'create_financial_obligation') {
          return {
            ok: true,
            data: {
              status: 'completed',
              commandType,
              result: parseCreateObligationPayload(true, String(row.execution_id), row.response_payload),
            },
          }
        }
        if (commandType === 'reverse_financial_settlement') {
          return {
            ok: true,
            data: {
              status: 'completed',
              commandType,
              result: parseReverseSettlementPayload(true, String(row.execution_id), row.response_payload),
            },
          }
        }
        return {
          ok: true,
          data: {
            status: 'completed',
            commandType,
            result: parseRecordSettlementPayload(true, String(row.execution_id), row.response_payload),
          },
        }
      } catch (err) {
        return mapSupabaseFinanceError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível verificar o resultado da tentativa financeira anterior no servidor.',
        )
      }
    },

    async abandonCommand(
      companyId: string,
      commandType: FinanceCommandType,
      idempotencyKey: string,
    ): Promise<FinanceResult<AbandonedFinanceCommand>> {
      try {
        const { data, error } = await client
          .rpc('abandon_idempotent_command', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcAbandonRow[]>()

        if (error) {
          return mapSupabaseFinanceError(
            error,
            'Não foi possível cancelar a tentativa financeira anterior no servidor.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcAbandonRow | undefined)
        if (!row) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta incompleta ao cancelar a tentativa financeira anterior.',
          }
        }

        if (row.outcome === 'completed' && row.execution_id && row.response_payload) {
          if (isFinanceMovement(commandType)) {
            return { ok: true, data: { outcome: 'completed', commandType } }
          }
          if (commandType === 'create_financial_obligation') {
            return {
              ok: true,
              data: {
                outcome: 'completed',
                commandType,
                result: parseCreateObligationPayload(true, String(row.execution_id), row.response_payload),
              },
            }
          }
          if (commandType === 'reverse_financial_settlement') {
            return {
              ok: true,
              data: {
                outcome: 'completed',
                commandType,
                result: parseReverseSettlementPayload(true, String(row.execution_id), row.response_payload),
              },
            }
          }
          return {
            ok: true,
            data: {
              outcome: 'completed',
              commandType,
              result: parseRecordSettlementPayload(true, String(row.execution_id), row.response_payload),
            },
          }
        }

        return { ok: true, data: { outcome: 'abandoned' } }
      } catch (err) {
        return mapSupabaseFinanceError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível cancelar a tentativa financeira anterior no servidor.',
        )
      }
    },
  }
}
