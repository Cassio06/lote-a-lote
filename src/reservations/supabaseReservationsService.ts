import type { SupabaseClient } from '@supabase/supabase-js'
import {
  parseAggregateMoneyCents,
  parseMoneyCents,
  parseOptionalMoneyCents,
  type ActorSource,
  type CurrencyCode,
  type ItemCondition,
  type ItemOperationalStatus,
} from '../domain/contracts'
import type { PaymentMethod, ReconciliationStatus } from '../domain/finance'
import {
  DEFAULT_RESERVATION_LIST_QUERY,
  type ReservationCloseAction,
  type ReservationDepositHandlingStatus,
  type ReservationDisplayState,
  type ReservationInstallmentStatus,
  type ReservationListQuery,
  type ReservationPaymentKind,
  type ReservationStatus,
} from '../domain/reservations'
import { DEFAULT_INVENTORY_QUERY } from '../domain/inventory'
import {
  createSupabaseInventoryService,
  normalizeInventoryListItem,
  type RawQueryInventoryRow,
} from '../inventory/supabaseInventoryService'
import type { InventoryErrorCode, InventoryService } from '../inventory/types'
import type {
  AbandonedReservationCommand,
  CloseReservationInput,
  CloseReservationResult,
  CreateReservationInput,
  CreateReservationResult,
  EligibleReservationItemsByIdsResult,
  EligibleReservationItemsPage,
  EligibleReservationItemsQuery,
  LegacyReservedItemSummary,
  ReconciledReservationCommand,
  RecordReservationPaymentInput,
  RecordReservationPaymentResult,
  RecordReservationRefundInput,
  RecordReservationRefundResult,
  ReservationCommandType,
  ReservationDepositResolution,
  ReservationDetail,
  ReservationErrorCode,
  ReservationInstallmentItem,
  ReservationItemSnapshot,
  ReservationListPage,
  ReservationPaymentItem,
  ReservationRefundItem,
  ReservationResult,
  ReservationSummary,
  ReservationTotalsSummary,
  ReservationsService,
} from './types'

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

function parseCurrentVersion(details?: string, message?: string): number | undefined {
  const combined = `${details ?? ''} ${message ?? ''}`
  const match = /current_version=(\d+)/.exec(combined)
  if (!match) {
    return undefined
  }
  const parsed = Number.parseInt(match[1]!, 10)
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined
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

function mapSupabaseReservationError(
  error: SupabaseErrorLike | null | undefined,
  fallbackMessage: string,
): {
  readonly ok: false
  readonly code: ReservationErrorCode
  readonly message: string
  readonly currentVersion?: number
  readonly conflictingItemIds?: readonly string[]
} {
  const code = error?.code ?? ''
  const rawMessage = (error?.message ?? '').trim()
  const lower = rawMessage.toLowerCase()

  if (
    code === 'PGRST301' ||
    code === 'PGRST302' ||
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

  if (code === 'P0422' || lower.includes('item_unavailable') || code === '23505') {
    return {
      ok: false,
      code: 'item_unavailable',
      message:
        'Uma ou mais unidades selecionadas não estão mais disponíveis para reserva. Atualize a lista e revise a seleção.',
      conflictingItemIds: parseConflictingItemIds(error?.details, rawMessage),
    }
  }

  if (code === 'P0411' || lower.includes('version_conflict')) {
    return {
      ok: false,
      code: 'version_conflict',
      message:
        'A reserva ou uma das unidades mudou desde a última leitura. Atualize os dados e revise antes de confirmar.',
      currentVersion: parseCurrentVersion(error?.details, rawMessage),
      conflictingItemIds: parseConflictingItemIds(error?.details, rawMessage),
    }
  }

  if (code === '23503' || lower.includes('not found')) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Registro de reserva, unidade, parcela ou recebimento não encontrado nesta empresa.',
    }
  }

  if (code === '22023' || code === '22P02' || code === '23514' || code === '22007') {
    if (lower.includes('unsettled deposit balance')) {
      return {
        ok: false,
        code: 'validation',
        message:
          'Ainda há saldo de sinal sem tratamento. Registre devoluções ou confirme explicitamente a retenção exata com motivo antes de encerrar.',
      }
    }
    if (lower.includes('still within validity')) {
      return {
        ok: false,
        code: 'validation',
        message:
          'A reserva ainda está dentro do prazo de validade (o dia informado é inclusivo no fuso da empresa). Use cancelar se quiser encerrar antes do vencimento.',
      }
    }
    if (lower.includes('use expire action')) {
      return {
        ok: false,
        code: 'validation',
        message:
          'Esta reserva já passou da data de validade no fuso da empresa. Atualize os dados e use o encerramento de reserva vencida.',
      }
    }
    if (lower.includes('expired reservation')) {
      return {
        ok: false,
        code: 'validation',
        message:
          'Esta reserva já passou da data de validade e aguarda tratamento (devolução ou encerramento). Não é possível registrar novo recebimento.',
      }
    }
    if (lower.includes('exceeds refundable remaining balance')) {
      return {
        ok: false,
        code: 'validation',
        message: 'O valor da devolução excede o saldo ainda devolvível deste recebimento.',
      }
    }
    if (lower.includes('net received amount cannot exceed')) {
      return {
        ok: false,
        code: 'validation',
        message: 'O valor líquido recebido não pode ultrapassar o valor combinado da reserva.',
      }
    }
    if (lower.includes('remaining expected balance of selected installment')) {
      return {
        ok: false,
        code: 'validation',
        message: 'O valor informado ultrapassa o saldo ainda previsto na parcela selecionada.',
      }
    }
    if (lower.includes('cannot exceed company business_date')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A data efetiva do movimento de caixa não pode ser futura no fuso da empresa.',
      }
    }
    if (lower.includes('cannot precede origin payment effective_date')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A data da devolução não pode ser anterior à data do recebimento de origem.',
      }
    }
    if (lower.includes('expires_on') && lower.includes('precede')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A data de validade não pode ser anterior à data atual da empresa.',
      }
    }
    if (lower.includes('retention_reason is required')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Informe o motivo da retenção ao confirmar saldo retido no encerramento.',
      }
    }
    return {
      ok: false,
      code: 'validation',
      message: rawMessage || 'Dados inválidos para esta operação de reserva.',
    }
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('load failed') ||
    lower.includes('timeout') ||
    lower.includes('fetch')
  ) {
    return {
      ok: false,
      code: 'network',
      message: fallbackMessage,
    }
  }

  return {
    ok: false,
    code: 'unknown',
    message: rawMessage || fallbackMessage,
  }
}

function mapInventoryErrorCode(code: InventoryErrorCode): ReservationErrorCode {
  if (code === 'session_expired') return 'session_expired'
  if (code === 'forbidden') return 'forbidden'
  if (code === 'not_found') return 'not_found'
  if (code === 'validation') return 'validation'
  if (code === 'version_conflict') return 'version_conflict'
  if (code === 'idempotency_conflict') return 'idempotency_conflict'
  if (code === 'command_abandoned') return 'command_abandoned'
  if (code === 'network') return 'network'
  return 'unknown'
}

function parseReservationSummary(raw: Record<string, unknown>): ReservationSummary {
  const rawSkus = Array.isArray(raw.item_skus) ? raw.item_skus : []
  return {
    id: String(raw.id),
    companyId: String(raw.company_id),
    status: raw.status as ReservationStatus,
    displayState: raw.display_state as ReservationDisplayState,
    isExpiredPending: Boolean(raw.is_expired_pending),
    version: Number(raw.version),
    customerName: (raw.customer_name as string | null) ?? null,
    customerContact: (raw.customer_contact as string | null) ?? null,
    currencyCode: (raw.currency_code as CurrencyCode) ?? 'BRL',
    agreedAmountCents: parseMoneyCents(raw.agreed_amount_cents as number | string),
    totalReceivedCents: parseAggregateMoneyCents(raw.total_received_cents as string | number | bigint),
    totalRefundedCents: parseAggregateMoneyCents(raw.total_refunded_cents as string | number | bigint),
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

function parseReservationTotals(raw: Record<string, unknown>): ReservationTotalsSummary {
  return {
    totalCount: Number(raw.total_count ?? 0),
    openCount: Number(raw.open_count ?? 0),
    expiredPendingCount: Number(raw.expired_pending_count ?? 0),
    convertedCount: Number(raw.converted_count ?? 0),
    cancelledCount: Number(raw.cancelled_count ?? 0),
    expiredCount: Number(raw.expired_count ?? 0),
    openAgreedTotalCents: parseAggregateMoneyCents(
      raw.open_agreed_total_cents as string | number | bigint,
    ),
    openNetReceivedTotalCents: parseAggregateMoneyCents(
      raw.open_net_received_total_cents as string | number | bigint,
    ),
    openRemainingTotalCents: parseAggregateMoneyCents(
      raw.open_remaining_total_cents as string | number | bigint,
    ),
    unlinkedLegacyReservedItemCount: Number(raw.unlinked_legacy_reserved_item_count ?? 0),
  }
}

function parseLegacyReservedItem(raw: Record<string, unknown>): LegacyReservedItemSummary {
  return {
    itemId: String(raw.item_id),
    sku: String(raw.sku),
    title: String(raw.title),
    category: String(raw.category),
    originAcquisitionId: (raw.origin_acquisition_id as string | null) ?? null,
    entryDate: (raw.entry_date as string | null) ?? null,
    itemVersion: Number(raw.item_version ?? 1),
  }
}

function parseDepositResolution(raw: Record<string, unknown>): ReservationDepositResolution {
  return {
    handlingStatus: raw.handling_status as ReservationDepositHandlingStatus,
    totalReceivedCents: parseAggregateMoneyCents(raw.total_received_cents as string | number | bigint),
    totalRefundedCents: parseAggregateMoneyCents(raw.total_refunded_cents as string | number | bigint),
    netReceivedCents: parseMoneyCents(raw.net_received_cents as number | string),
    retainedAmountCents: parseMoneyCents(raw.retained_amount_cents as number | string),
    unsettledBalanceCents: parseMoneyCents(raw.unsettled_balance_cents as number | string),
    retentionConfirmedAt: (raw.retention_confirmed_at as string | null) ?? null,
    retentionConfirmedBy: (raw.retention_confirmed_by as string | null) ?? null,
    retentionReason: (raw.retention_reason as string | null) ?? null,
  }
}

function parseItemSnapshot(raw: Record<string, unknown>): ReservationItemSnapshot {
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

function parseInstallmentItem(raw: Record<string, unknown>): ReservationInstallmentItem {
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

function parsePaymentItem(raw: Record<string, unknown>): ReservationPaymentItem {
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

function parseRefundItem(raw: Record<string, unknown>): ReservationRefundItem {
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

function parseCreateReservationResult(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): CreateReservationResult {
  const rawItemIds = Array.isArray(payload.item_ids) ? payload.item_ids : []
  return {
    replayed,
    executionId,
    reservationId: String(payload.reservation_id),
    status: payload.status as ReservationStatus,
    version: Number(payload.version ?? 1),
    agreedAmountCents: parseMoneyCents(payload.agreed_amount_cents as number | string),
    expiresOn: String(payload.expires_on),
    itemCount: Number(payload.item_count ?? rawItemIds.length),
    itemIds: rawItemIds.map((id) => String(id)),
    initialPaymentId: (payload.initial_payment_id as string | null) ?? null,
    initialCashEntryId: (payload.initial_cash_entry_id as string | null) ?? null,
    initialPaymentCents: parseOptionalMoneyCents(
      payload.initial_payment_cents as number | string | null | undefined,
    ),
    initialPaymentDate: (payload.initial_payment_date as string | null) ?? null,
    recordedAt: String(payload.recorded_at),
  }
}

function parseRecordPaymentResult(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): RecordReservationPaymentResult {
  return {
    replayed,
    executionId,
    paymentId: String(payload.payment_id),
    cashEntryId: String(payload.cash_entry_id),
    reservationId: String(payload.reservation_id),
    installmentId: (payload.installment_id as string | null) ?? null,
    paymentKind: payload.payment_kind as ReservationPaymentKind,
    amountCents: parseMoneyCents(payload.amount_cents as number | string),
    effectiveDate: String(payload.effective_date),
    paymentMethod: (payload.payment_method as PaymentMethod | null) ?? null,
    totalReceivedCents: parseAggregateMoneyCents(
      payload.total_received_cents as string | number | bigint,
    ),
    totalRefundedCents: parseAggregateMoneyCents(
      payload.total_refunded_cents as string | number | bigint,
    ),
    netReceivedCents: parseMoneyCents(payload.net_received_cents as number | string),
    remainingAgreedCents: parseMoneyCents(payload.remaining_agreed_cents as number | string),
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    recordedAt: String(payload.recorded_at),
  }
}

function parseRecordRefundResult(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): RecordReservationRefundResult {
  return {
    replayed,
    executionId,
    refundId: String(payload.refund_id),
    cashEntryId: String(payload.cash_entry_id),
    reservationId: String(payload.reservation_id),
    paymentId: String(payload.payment_id),
    amountCents: parseMoneyCents(payload.amount_cents as number | string),
    effectiveDate: String(payload.effective_date),
    paymentMethod: (payload.payment_method as PaymentMethod | null) ?? null,
    paymentRefundedTotalCents: parseMoneyCents(
      payload.payment_refunded_total_cents as number | string,
    ),
    paymentRefundableRemainingCents: parseMoneyCents(
      payload.payment_refundable_remaining_cents as number | string,
    ),
    reservationTotalRefundedCents: parseAggregateMoneyCents(
      payload.reservation_total_refunded_cents as string | number | bigint,
    ),
    reservationNetReceivedCents: parseMoneyCents(
      payload.reservation_net_received_cents as number | string,
    ),
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    recordedAt: String(payload.recorded_at),
  }
}

function parseCloseReservationResult(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): CloseReservationResult {
  const rawReleasedIds = Array.isArray(payload.released_item_ids) ? payload.released_item_ids : []
  return {
    replayed,
    executionId,
    reservationId: String(payload.reservation_id),
    action: payload.action as ReservationCloseAction,
    status: payload.status as Exclude<ReservationStatus, 'open' | 'converted'>,
    releasedItemIds: rawReleasedIds.map((id) => String(id)),
    releasedItemCount: Number(payload.released_item_count ?? rawReleasedIds.length),
    totalReceivedCents: parseAggregateMoneyCents(
      payload.total_received_cents as string | number | bigint,
    ),
    totalRefundedCents: parseAggregateMoneyCents(
      payload.total_refunded_cents as string | number | bigint,
    ),
    retainedAmountCents: parseMoneyCents(payload.retained_amount_cents as number | string),
    depositHandlingStatus: payload.deposit_handling_status as ReservationDepositHandlingStatus,
    retentionReason: (payload.retention_reason as string | null) ?? null,
    reason: String(payload.reason),
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    closedAt: String(payload.closed_at),
  }
}

function parseReconciledPayload(
  commandType: ReservationCommandType,
  executionId: string,
  payload: Record<string, unknown>,
): Extract<ReconciledReservationCommand, { readonly status: 'completed' }> {
  if (commandType === 'create_reservation') {
    return {
      status: 'completed',
      commandType,
      result: parseCreateReservationResult(true, executionId, payload),
    }
  }
  if (commandType === 'record_reservation_payment') {
    return {
      status: 'completed',
      commandType,
      result: parseRecordPaymentResult(true, executionId, payload),
    }
  }
  if (commandType === 'record_reservation_refund') {
    return {
      status: 'completed',
      commandType,
      result: parseRecordRefundResult(true, executionId, payload),
    }
  }
  return {
    status: 'completed',
    commandType,
    result: parseCloseReservationResult(true, executionId, payload),
  }
}

function parseAbandonedPayload(
  commandType: ReservationCommandType,
  executionId: string,
  payload: Record<string, unknown>,
): Extract<AbandonedReservationCommand, { readonly outcome: 'completed' }> {
  if (commandType === 'create_reservation') {
    return {
      outcome: 'completed',
      commandType,
      result: parseCreateReservationResult(true, executionId, payload),
    }
  }
  if (commandType === 'record_reservation_payment') {
    return {
      outcome: 'completed',
      commandType,
      result: parseRecordPaymentResult(true, executionId, payload),
    }
  }
  if (commandType === 'record_reservation_refund') {
    return {
      outcome: 'completed',
      commandType,
      result: parseRecordRefundResult(true, executionId, payload),
    }
  }
  return {
    outcome: 'completed',
    commandType,
    result: parseCloseReservationResult(true, executionId, payload),
  }
}

export function createSupabaseReservationsService(
  client: SupabaseClient,
  inventoryServiceOverride?: InventoryService | null,
): ReservationsService {
  const inventoryService = inventoryServiceOverride ?? createSupabaseInventoryService(client)

  return {
    async listReservations(
      companyId: string,
      query?: Partial<ReservationListQuery>,
    ): Promise<ReservationResult<ReservationListPage>> {
      const merged: ReservationListQuery = {
        ...DEFAULT_RESERVATION_LIST_QUERY,
        ...query,
      }
      const limit = merged.limit
      const offset = Math.max(0, merged.page) * limit

      try {
        const { data, error } = await client.rpc('query_company_reservations', {
          p_company_id: companyId,
          p_status: merged.status === 'all' ? null : merged.status,
          p_search: merged.search.trim() || null,
          p_limit: limit,
          p_offset: offset,
        })

        if (error) {
          return mapSupabaseReservationError(error, 'Não foi possível consultar as reservas.')
        }

        const raw = data as Record<string, unknown> | null
        if (!raw || typeof raw !== 'object') {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta inesperada ao consultar reservas.',
          }
        }

        const rawItems = Array.isArray(raw.items) ? raw.items : []
        const rawLegacy = Array.isArray(raw.legacy_reserved_items) ? raw.legacy_reserved_items : []

        return {
          ok: true,
          data: {
            companyId: String(raw.company_id),
            businessDate: String(raw.business_date),
            timezone: String(raw.timezone),
            totals: parseReservationTotals((raw.totals as Record<string, unknown>) ?? {}),
            filteredTotalCount: Number(raw.filtered_total_count ?? rawItems.length),
            limit: Number(raw.limit ?? limit),
            offset: Number(raw.offset ?? offset),
            hasMore: Boolean(raw.has_more),
            items: rawItems.map((entry) => parseReservationSummary(entry as Record<string, unknown>)),
            legacyReservedItems: rawLegacy.map((entry) =>
              parseLegacyReservedItem(entry as Record<string, unknown>),
            ),
          },
        }
      } catch (err) {
        return mapSupabaseReservationError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível consultar as reservas.',
        )
      }
    },

    async getReservationDetail(
      companyId: string,
      reservationId: string,
    ): Promise<ReservationResult<ReservationDetail>> {
      try {
        const { data, error } = await client.rpc('get_reservation_detail', {
          p_company_id: companyId,
          p_reservation_id: reservationId,
        })

        if (error) {
          return mapSupabaseReservationError(
            error,
            'Não foi possível carregar os detalhes da reserva.',
          )
        }

        const raw = data as Record<string, unknown> | null
        if (!raw || typeof raw !== 'object' || !raw.reservation) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta incompleta ao carregar detalhes da reserva.',
          }
        }

        const rawItems = Array.isArray(raw.items) ? raw.items : []
        const rawInstallments = Array.isArray(raw.installments) ? raw.installments : []
        const rawPayments = Array.isArray(raw.payments) ? raw.payments : []
        const rawRefunds = Array.isArray(raw.refunds) ? raw.refunds : []

        return {
          ok: true,
          data: {
            businessDate: String(raw.business_date),
            timezone: String(raw.timezone),
            reservation: parseReservationSummary(raw.reservation as Record<string, unknown>),
            depositResolution: parseDepositResolution(
              (raw.deposit_resolution as Record<string, unknown>) ?? {},
            ),
            items: rawItems.map((entry) => parseItemSnapshot(entry as Record<string, unknown>)),
            installments: rawInstallments.map((entry) =>
              parseInstallmentItem(entry as Record<string, unknown>),
            ),
            payments: rawPayments.map((entry) =>
              parsePaymentItem(entry as Record<string, unknown>),
            ),
            refunds: rawRefunds.map((entry) => parseRefundItem(entry as Record<string, unknown>)),
          },
        }
      } catch (err) {
        return mapSupabaseReservationError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar os detalhes da reserva.',
        )
      }
    },

    async queryEligibleItems(
      companyId: string,
      query?: EligibleReservationItemsQuery,
    ): Promise<ReservationResult<EligibleReservationItemsPage>> {
      const page = Math.max(0, query?.page ?? 0)
      const res = await inventoryService.queryInventory(
        companyId,
        {
          ...DEFAULT_INVENTORY_QUERY,
          status: 'available',
          search: query?.search?.trim() ?? '',
          sort: 'sku_asc',
          page,
        },
        query?.limit,
      )

      if (!res.ok) {
        return {
          ok: false,
          code: mapInventoryErrorCode(res.code),
          message: res.message,
        }
      }

      const data = res.data
      return {
        ok: true,
        data: {
          businessDate: data.businessDate,
          timezone: data.timezone,
          items: data.items,
          totalCount: data.filtered.total,
          limit: data.limit,
          offset: data.offset,
          hasMore: data.offset + data.items.length < data.filtered.total,
        },
      }
    },

    async getEligibleItemsByIds(
      companyId: string,
      itemIds: readonly string[],
    ): Promise<ReservationResult<EligibleReservationItemsByIdsResult>> {
      const uuidPattern =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      const uniqueIds: string[] = []
      const seen = new Set<string>()
      for (const rawId of itemIds) {
        const trimmed = rawId.trim()
        if (trimmed && !seen.has(trimmed)) {
          seen.add(trimmed)
          uniqueIds.push(trimmed)
        }
      }

      const validUuidIds = uniqueIds.filter((id) => uuidPattern.test(id))
      const invalidIds = uniqueIds.filter((id) => !uuidPattern.test(id))

      try {
        const { data, error } = await client.rpc('query_eligible_reservation_items_by_ids', {
          p_company_id: companyId,
          p_item_ids: validUuidIds,
        })

        if (error) {
          return mapSupabaseReservationError(
            error,
            'Não foi possível consultar as unidades selecionadas para reserva.',
          )
        }

        const raw = data as Record<string, unknown> | null
        if (!raw || typeof raw !== 'object') {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta inesperada ao consultar unidades selecionadas.',
          }
        }

        const rawItems = Array.isArray(raw.items) ? raw.items : []
        const rawUnavailable = Array.isArray(raw.unavailable_item_ids)
          ? raw.unavailable_item_ids.map((id) => String(id))
          : []

        return {
          ok: true,
          data: {
            businessDate: String(raw.business_date),
            timezone: String(raw.timezone),
            items: rawItems.map((entry) =>
              normalizeInventoryListItem(entry as RawQueryInventoryRow),
            ),
            unavailableItemIds: [...rawUnavailable, ...invalidIds],
          },
        }
      } catch (err) {
        return mapSupabaseReservationError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível consultar as unidades selecionadas para reserva.',
        )
      }
    },

    async createReservation(
      input: CreateReservationInput,
    ): Promise<ReservationResult<CreateReservationResult>> {
      try {
        const rpcItems = input.items.map((item) => ({
          item_id: item.itemId,
          expected_version: item.expectedVersion,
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

        const rpcInitialPayment = input.initialPayment
          ? {
              amount_cents: input.initialPayment.amountCents,
              effective_date: input.initialPayment.effectiveDate,
              payment_method: input.initialPayment.paymentMethod ?? null,
              installment_sequence: input.initialPayment.installmentSequence ?? null,
              notes: input.initialPayment.notes ?? null,
            }
          : null

        const { data, error } = await client
          .rpc('create_reservation', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_items: rpcItems,
            p_agreed_amount_cents: input.agreedAmountCents,
            p_expires_on: input.expiresOn,
            p_customer_name: input.customerName ?? null,
            p_customer_contact: input.customerContact ?? null,
            p_notes: input.notes ?? null,
            p_installments: rpcInstallments,
            p_initial_payment: rpcInitialPayment,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseReservationError(
            error,
            'A resposta do servidor foi perdida ao confirmar a reserva. Verifique o resultado antes de tentar novamente.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao confirmar reserva. Verifique no servidor antes de reenviar.',
          }
        }

        return {
          ok: true,
          data: parseCreateReservationResult(
            Boolean(row.replayed),
            row.execution_id,
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseReservationError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao confirmar a reserva. Verifique no servidor antes de tentar novamente.',
        )
      }
    },

    async recordPayment(
      input: RecordReservationPaymentInput,
    ): Promise<ReservationResult<RecordReservationPaymentResult>> {
      try {
        const { data, error } = await client
          .rpc('record_reservation_payment', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_reservation_id: input.reservationId,
            p_expected_version: input.expectedVersion,
            p_amount_cents: input.amountCents,
            p_effective_date: input.effectiveDate,
            p_payment_kind: input.paymentKind ?? null,
            p_payment_method: input.paymentMethod ?? null,
            p_installment_id: input.installmentId ?? null,
            p_notes: input.notes ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseReservationError(
            error,
            'A resposta do servidor foi perdida ao registrar o recebimento. Verifique o resultado antes de reenviar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao registrar recebimento. Verifique no servidor antes de tentar novamente.',
          }
        }

        return {
          ok: true,
          data: parseRecordPaymentResult(
            Boolean(row.replayed),
            row.execution_id,
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseReservationError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao registrar o recebimento. Verifique no servidor antes de tentar novamente.',
        )
      }
    },

    async recordRefund(
      input: RecordReservationRefundInput,
    ): Promise<ReservationResult<RecordReservationRefundResult>> {
      try {
        const { data, error } = await client
          .rpc('record_reservation_refund', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_reservation_id: input.reservationId,
            p_expected_version: input.expectedVersion,
            p_payment_id: input.paymentId,
            p_amount_cents: input.amountCents,
            p_effective_date: input.effectiveDate,
            p_payment_method: input.paymentMethod ?? null,
            p_reason: input.reason ?? null,
            p_notes: input.notes ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseReservationError(
            error,
            'A resposta do servidor foi perdida ao registrar a devolução. Verifique o resultado antes de reenviar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao registrar devolução. Verifique no servidor antes de tentar novamente.',
          }
        }

        return {
          ok: true,
          data: parseRecordRefundResult(
            Boolean(row.replayed),
            row.execution_id,
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseReservationError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao registrar a devolução. Verifique no servidor antes de tentar novamente.',
        )
      }
    },

    async closeReservation(
      input: CloseReservationInput,
    ): Promise<ReservationResult<CloseReservationResult>> {
      try {
        const { data, error } = await client
          .rpc('close_reservation', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_reservation_id: input.reservationId,
            p_expected_version: input.expectedVersion,
            p_action: input.action,
            p_reason: input.reason,
            p_retained_amount_cents: input.retainedAmountCents ?? null,
            p_retention_reason: input.retentionReason ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseReservationError(
            error,
            'A resposta do servidor foi perdida ao encerrar a reserva. Verifique o resultado antes de reenviar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao encerrar reserva. Verifique no servidor antes de tentar novamente.',
          }
        }

        return {
          ok: true,
          data: parseCloseReservationResult(
            Boolean(row.replayed),
            row.execution_id,
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseReservationError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao encerrar a reserva. Verifique no servidor antes de tentar novamente.',
        )
      }
    },

    async checkCommandResult(
      companyId: string,
      commandType: ReservationCommandType,
      idempotencyKey: string,
    ): Promise<ReservationResult<ReconciledReservationCommand>> {
      try {
        const { data, error } = await client
          .rpc('get_idempotent_command_result', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcReconcileRow[]>()

        if (error) {
          return mapSupabaseReservationError(
            error,
            'Não foi possível verificar o estado da tentativa no servidor.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcReconcileRow | undefined)
        if (!row) {
          return { ok: true, data: { status: 'not_found' } }
        }

        if (row.command_status === 'in_progress') {
          return { ok: true, data: { status: 'in_progress' } }
        }
        if (row.command_status === 'abandoned') {
          return { ok: true, data: { status: 'abandoned' } }
        }
        if (row.command_status === 'completed' && row.execution_id && row.response_payload) {
          return {
            ok: true,
            data: parseReconciledPayload(commandType, row.execution_id, row.response_payload),
          }
        }

        return { ok: true, data: { status: 'not_found' } }
      } catch (err) {
        return mapSupabaseReservationError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível verificar o estado da tentativa no servidor.',
        )
      }
    },

    async abandonCommand(
      companyId: string,
      commandType: ReservationCommandType,
      idempotencyKey: string,
    ): Promise<ReservationResult<AbandonedReservationCommand>> {
      try {
        const { data, error } = await client
          .rpc('abandon_idempotent_command', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcAbandonRow[]>()

        if (error) {
          return mapSupabaseReservationError(
            error,
            'Não foi possível cancelar a tentativa anterior no servidor.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcAbandonRow | undefined)
        if (!row) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta incompleta ao cancelar a tentativa anterior no servidor.',
          }
        }

        if (row.outcome === 'completed' && row.execution_id && row.response_payload) {
          return {
            ok: true,
            data: parseAbandonedPayload(commandType, row.execution_id, row.response_payload),
          }
        }

        return { ok: true, data: { outcome: 'abandoned' } }
      } catch (err) {
        return mapSupabaseReservationError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível cancelar a tentativa anterior no servidor.',
        )
      }
    },
  }
}
