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
import {
  DEFAULT_EXCHANGE_LIST_QUERY,
  EXCHANGE_PAGE_SIZE,
  FULL_ORIGIN_SHARE_BASIS_POINTS,
  MAX_EXCHANGE_PAGE_SIZE,
  type ExchangeAllocationMode,
  type ExchangeBootKind,
  type ExchangeBreakdown,
  type ExchangeChainResaleStatus,
  type ExchangeItemIneligibilityReason,
  type ExchangeListQuery,
  type ExchangeOriginScope,
  type ExchangeOriginTraceabilityKind,
  type ExchangePendingDecisionId,
  type ExchangeReceivedInitialStatus,
  type ExchangeReceivedLineAllocationBreakdown,
  type ExchangeScopeGuardIssue,
  type ExchangeScopeGuardReason,
  type ExchangeStatus,
  type ExchangeUnitResaleStatus,
} from '../domain/exchanges'
import type { PaymentMethod, ReconciliationStatus } from '../domain/finance'
import type { SignedMoneyCents } from '../domain/sales'
import {
  normalizeInventoryListItem,
  type RawQueryInventoryRow,
} from '../inventory/supabaseInventoryService'
import type { InventoryOriginSummary } from '../inventory/types'
import type {
  AbandonedExchangeCommand,
  ConfirmExchangeDeliveredItemReceipt,
  ConfirmExchangeInput,
  ConfirmExchangeReceivedItemReceipt,
  ConfirmExchangeResult,
  EligibleExchangeItemsByIdsResult,
  EligibleExchangeItemsPage,
  EligibleExchangeItemsQuery,
  ExchangeBootSettlementSnapshot,
  ExchangeCommandType,
  ExchangeDeliveredLineItem,
  ExchangeDetail,
  ExchangeDownstreamResaleSummary,
  ExchangeErrorCode,
  ExchangeLineageCashEvent,
  ExchangeLineageCashEventKind,
  ExchangeLineageCashEventScope,
  ExchangeLineageChain,
  ExchangeLineageChainSummary,
  ExchangeLineageEdge,
  ExchangeLineageNode,
  ExchangeLineagePostSaleCashEvent,
  ExchangeLineagePostSaleCashEventKind,
  ExchangeListPage,
  ExchangeMonthlyProfitSlice,
  ExchangeOriginAllocationSnapshot,
  ExchangeReceivedLineItem,
  ExchangeResult,
  ExchangeReviewSnapshot,
  ExchangesService,
  ExchangeSummary,
  ExchangeTotalsSummary,
  IneligibleExchangeItem,
  ReconciledExchangeCommand,
  ReviewExchangeInput,
  ReviewedExchangeDeliveredItem,
  ReviewedExchangeReceivedItem,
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
  readonly command_status: 'completed' | 'in_progress' | 'abandoned' | 'not_found'
  readonly execution_id: string | null
  readonly response_payload: Record<string, unknown> | null
}

interface RpcAbandonRow {
  readonly outcome: 'completed' | 'abandoned'
  readonly execution_id: string | null
  readonly response_payload: Record<string, unknown> | null
}

const VALID_PENDING_DECISION_IDS: ReadonlySet<string> = new Set<ExchangePendingDecisionId>([
  'D-05',
  'D-07',
  'D-22',
])

const VALID_SCOPE_GUARD_REASONS: ReadonlySet<string> = new Set<ExchangeScopeGuardReason>([
  'multi_origin_pending_d07',
  'unknown_origin_acquisition_for_multi_exchange_pending_d07',
  'unknown_origin_cost_pending_decision',
  'boot_paid_pending_decision',
  'boot_deferred_pending_d07',
  'boot_exceeds_origin_cost_pending_d07',
  'shared_exchange_expense_pending_d05_d07',
  'post_confirmation_adjustment_pending_d07',
])

function normalizeOptionalString(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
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

function extractTagValue(
  tagName: string,
  details?: string,
  message?: string,
): string | undefined {
  const haystack = `${details ?? ''} ${message ?? ''}`
  const regex = new RegExp(`(?:^|\\s)${tagName}=([^\\s,;]+)`)
  const match = regex.exec(haystack)
  return match?.[1]?.trim() || undefined
}

function parseIntTag(tagName: string, details?: string, message?: string): number | undefined {
  const raw = extractTagValue(tagName, details, message)
  if (!raw) {
    return undefined
  }
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) ? parsed : undefined
}

function parseConflictingItemIds(
  details?: string,
  message?: string,
): readonly string[] | undefined {
  const raw = extractTagValue('item_ids', details, message)
  if (!raw) {
    return undefined
  }
  const ids = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  return ids.length > 0 ? ids : undefined
}

function parseConflictingSku(details?: string, message?: string): string | undefined {
  const haystack = `${details ?? ''} ${message ?? ''}`
  const detailMatch = /(?:^|\s)conflicting_sku=([^\s]+)/.exec(haystack)
  if (detailMatch?.[1]) {
    return detailMatch[1].trim()
  }
  const quotedMatch = /SKU\s+"([^"]+)"/i.exec(message ?? '')
  return quotedMatch?.[1]?.trim() || undefined
}

function parsePendingDecisionId(
  details?: string,
  message?: string,
): ExchangePendingDecisionId | undefined {
  const raw = extractTagValue('pending_decision_id', details, message)
  if (raw && VALID_PENDING_DECISION_IDS.has(raw)) {
    return raw as ExchangePendingDecisionId
  }
  return undefined
}

function parseScopeGuardReason(
  details?: string,
  message?: string,
): ExchangeScopeGuardReason | undefined {
  const raw = extractTagValue('scope_guard_reason', details, message)
  if (raw && VALID_SCOPE_GUARD_REASONS.has(raw)) {
    return raw as ExchangeScopeGuardReason
  }
  return undefined
}

export function mapSupabaseExchangeError(
  error: SupabaseErrorLike | null | undefined,
  fallbackMessage: string,
): {
  readonly ok: false
  readonly code: ExchangeErrorCode
  readonly message: string
  readonly currentVersion?: number
  readonly conflictingItemIds?: readonly string[]
  readonly conflictingReservationId?: string
  readonly conflictingSku?: string
  readonly pendingDecisionId?: ExchangePendingDecisionId
  readonly scopeGuardReason?: ExchangeScopeGuardReason
} {
  const code = (error?.code ?? '').toUpperCase()
  const rawMessage = (error?.message ?? '').trim()
  const lower = rawMessage.toLowerCase()
  const details = error?.details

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

  if (code === 'P0423' || lower.includes('allocation_confirmation_required')) {
    return {
      ok: false,
      code: 'allocation_confirmation_required',
      message:
        'A confirmação explícita do rateio de custo, volta e valores atribuídos pelo proprietário é obrigatória antes de registrar a troca.',
    }
  }

  if (code === 'P0424' || lower.includes('allocation_mismatch')) {
    return {
      ok: false,
      code: 'allocation_mismatch',
      message:
        'O rateio informado não fecha exatamente com o cálculo do servidor ou com os totais da troca. Revise a conferência antes de confirmar.',
    }
  }

  if (code === 'P0425' || lower.includes('cost_unknown_pending_decision')) {
    return {
      ok: false,
      code: 'cost_unknown_pending_decision',
      message:
        'Uma ou mais unidades entregues possuem custo-base nulo/pendente e não podem sair em troca no recorte aprovado.',
      conflictingItemIds: parseConflictingItemIds(details, rawMessage),
      pendingDecisionId: parsePendingDecisionId(details, rawMessage) ?? 'D-07',
      scopeGuardReason:
        parseScopeGuardReason(details, rawMessage) ?? 'unknown_origin_cost_pending_decision',
    }
  }

  if (code === 'P0426' || lower.includes('boot_exceeds_origin_cost')) {
    return {
      ok: false,
      code: 'boot_exceeds_origin_cost',
      message:
        'A volta recebida supera o custo de origem (no total ou em uma unidade recebida) e aguarda definição dos complementos de D-07.',
      pendingDecisionId: parsePendingDecisionId(details, rawMessage) ?? 'D-07',
      scopeGuardReason:
        parseScopeGuardReason(details, rawMessage) ?? 'boot_exceeds_origin_cost_pending_d07',
    }
  }

  if (code === 'P0427' || lower.includes('pending_decision_scope')) {
    return {
      ok: false,
      code: 'pending_decision_scope',
      message:
        'Esta combinação de troca está fora do recorte aprovado e aguarda decisão pendente de Cássio.',
      pendingDecisionId: parsePendingDecisionId(details, rawMessage),
      scopeGuardReason: parseScopeGuardReason(details, rawMessage),
    }
  }

  if (code === 'P0428' || lower.includes('item_reserved:')) {
    return {
      ok: false,
      code: 'item_reserved',
      message:
        'Uma ou mais unidades selecionadas estão reservadas (NEG-01). Libere ou converta a reserva antes de confirmar a troca.',
      conflictingItemIds: parseConflictingItemIds(details, rawMessage),
      conflictingReservationId: extractTagValue('reservation_id', details, rawMessage),
    }
  }

  if (code === 'P0422' || lower.includes('item_unavailable:')) {
    return {
      ok: false,
      code: 'item_unavailable',
      message:
        'Uma ou mais unidades selecionadas não estão mais disponíveis para troca. Atualize a lista e revise a seleção.',
      conflictingItemIds: parseConflictingItemIds(details, rawMessage),
    }
  }

  if (code === 'P0411' || lower.includes('version_conflict:')) {
    return {
      ok: false,
      code: 'version_conflict',
      message:
        'Uma ou mais unidades entregues mudaram desde a última revisão (versão ou custo direto alterado). Recarregue a revisão antes de confirmar.',
      currentVersion: parseIntTag('current_version', details, rawMessage),
      conflictingItemIds: parseConflictingItemIds(details, rawMessage),
    }
  }

  if (
    code === '23505' ||
    lower.includes('sku_conflict') ||
    lower.includes('idx_inventory_items_company_sku_ci')
  ) {
    const conflictingSku = parseConflictingSku(details, rawMessage)
    return {
      ok: false,
      code: 'sku_conflict',
      message: conflictingSku
        ? `O SKU "${conflictingSku}" já está cadastrado nesta empresa ou repetido na troca.`
        : 'Um dos SKUs informados para as unidades recebidas já existe nesta empresa ou está repetido.',
      conflictingSku,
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

  if (code === '23503' || lower.includes('not found')) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Registro de troca ou unidade não encontrado nesta empresa.',
    }
  }

  if (
    code === '22023' ||
    code === '22P02' ||
    code === '22007' ||
    code === '22008' ||
    code === '23514' ||
    code === '23502'
  ) {
    return {
      ok: false,
      code: 'validation',
      message: rawMessage || 'Dados inválidos para registrar ou consultar a troca.',
    }
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('fetch failed') ||
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('econnrefused') ||
    lower.includes('abort') ||
    lower.includes('load failed')
  ) {
    return {
      ok: false,
      code: 'network',
      message:
        'Sem confirmação de rede do servidor. Não reenvie cegamente; verifique o resultado antes de iniciar outra tentativa.',
    }
  }

  return {
    ok: false,
    code: 'unknown',
    message: rawMessage || fallbackMessage,
  }
}

function parseInventoryOriginSummary(
  raw: Record<string, unknown> | null | undefined,
): InventoryOriginSummary | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  return {
    acquisitionId: String(raw.acquisition_id),
    title: String(raw.title),
    acquisitionType: raw.acquisition_type as InventoryOriginSummary['acquisitionType'],
    competenceDate: String(raw.competence_date),
    contractedAmountCents: parseOptionalMoneyCents(
      raw.contracted_amount_cents as number | string | null | undefined,
    ),
  }
}

function parseScopeGuardIssue(raw: Record<string, unknown>): ExchangeScopeGuardIssue {
  return {
    kind: (raw.kind === 'pending_decision' ? 'pending_decision' : 'validation') as
      | 'pending_decision'
      | 'validation',
    reason: String(raw.reason ?? 'validation') as ExchangeScopeGuardReason | 'validation',
    pendingDecisionId: (raw.pending_decision_id as ExchangePendingDecisionId | null) ?? null,
    message: String(raw.message ?? ''),
  }
}

function parseReceivedLineAllocationBreakdown(
  raw: Record<string, unknown>,
): ExchangeReceivedLineAllocationBreakdown {
  return {
    lineIndex: Number(raw.line_index ?? 0),
    agreedValueCents: parseMoneyCents(raw.agreed_value_cents as number | string),
    allocatedOriginCostCents: parseMoneyCents(raw.allocated_origin_cost_cents as number | string),
    allocatedBootReceivedCents: parseMoneyCents(
      raw.allocated_boot_received_cents as number | string,
    ),
    carriedCostBasisCents: parseMoneyCents(raw.carried_cost_basis_cents as number | string),
    proportionalSuggestedOriginCostCents: parseOptionalMoneyCents(
      raw.proportional_suggested_origin_cost_cents as number | string | null | undefined,
    ),
    proportionalSuggestedBootReceivedCents: parseOptionalMoneyCents(
      raw.proportional_suggested_boot_received_cents as number | string | null | undefined,
    ),
  }
}

function parseExchangeBreakdown(
  raw: Record<string, unknown> | null | undefined,
): ExchangeBreakdown | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const rawTrace = (raw.origin_traceability ?? {}) as Record<string, unknown>
  const rawAllocs = Array.isArray(raw.received_allocations) ? raw.received_allocations : []
  return {
    originScope: (raw.origin_scope as ExchangeOriginScope) ?? 'single_origin',
    allocationMode: (raw.allocation_mode as ExchangeAllocationMode) ?? 'proportional',
    allocationConfirmedByUser: Boolean(raw.allocation_confirmed_by_user),
    isOneToOne: Boolean(raw.is_one_to_one),
    exchangeDate: String(raw.exchange_date),
    createsExternalAcquisition: false,
    preservedOriginAcquisitionId: (raw.preserved_origin_acquisition_id as string | null) ?? null,
    originTraceability: {
      kind: (rawTrace.kind as ExchangeOriginTraceabilityKind) ?? 'acquisition',
      originAcquisitionId: (rawTrace.origin_acquisition_id as string | null) ?? null,
      originDeliveredItemId: (rawTrace.origin_delivered_item_id as string | null) ?? null,
    },
    originShareBasisPoints: FULL_ORIGIN_SHARE_BASIS_POINTS,
    deliveredCount: Number(raw.delivered_count ?? 0),
    receivedCount: Number(raw.received_count ?? 0),
    deliveredAllocatedCostTotalCents: parseMoneyCents(
      raw.delivered_allocated_cost_total_cents as number | string,
    ),
    deliveredDirectCostTotalCents: parseMoneyCents(
      raw.delivered_direct_cost_total_cents as number | string,
    ),
    originCostBasisTotalCents: parseMoneyCents(
      raw.origin_cost_basis_total_cents as number | string,
    ),
    bootKind: (raw.boot_kind as ExchangeBootKind) ?? 'none',
    bootReceivedCents: parseMoneyCents(raw.boot_received_cents as number | string),
    bootEffectiveDate: (raw.boot_effective_date as string | null) ?? null,
    createsCashEntry: Boolean(raw.creates_cash_entry),
    cashInflowCents: parseMoneyCents(raw.cash_inflow_cents as number | string),
    carriedCostBasisTotalCents: parseMoneyCents(
      raw.carried_cost_basis_total_cents as number | string,
    ),
    receivedAllocations: rawAllocs.map((entry) =>
      parseReceivedLineAllocationBreakdown(entry as Record<string, unknown>),
    ),
    recognizedRevenueOnExchangeCents: parseMoneyCents(
      (raw.recognized_revenue_on_exchange_cents as number | string | undefined) ?? 0,
    ),
    recognizedProfitOnExchangeCents: parseSignedMoneyCents(
      (raw.recognized_profit_on_exchange_cents as number | string | undefined) ?? 0,
    ),
    recoveryDeltaOnExchangeCents: parseMoneyCents(
      raw.recovery_delta_on_exchange_cents as number | string,
    ),
    remainingCostToRecoverCents: parseMoneyCents(
      raw.remaining_cost_to_recover_cents as number | string,
    ),
    definitiveInvestmentRecoveryMetricStatus: 'pending_d22_approval',
    postConfirmationAdjustmentPolicyStatus: 'pending_d07_approval',
    deliveredAgreedTotalCents: parseMoneyCents(
      raw.delivered_agreed_total_cents as number | string,
    ),
    receivedAgreedTotalCents: parseMoneyCents(raw.received_agreed_total_cents as number | string),
    deliveredSideAgreedTotalCents: parseMoneyCents(
      raw.delivered_side_agreed_total_cents as number | string,
    ),
    receivedSideAgreedTotalCents: parseMoneyCents(
      raw.received_side_agreed_total_cents as number | string,
    ),
    agreedBalanceDifferenceCents: parseSignedMoneyCents(
      raw.agreed_balance_difference_cents as number | string,
    ),
    agreedValuesReconcile: Boolean(raw.agreed_values_reconcile),
  }
}

function parseExchangeSummary(raw: Record<string, unknown>): ExchangeSummary {
  const deliveredSkus = Array.isArray(raw.delivered_item_skus) ? raw.delivered_item_skus : []
  const receivedSkus = Array.isArray(raw.received_item_skus) ? raw.received_item_skus : []
  return {
    id: String(raw.id),
    companyId: String(raw.company_id),
    status: (raw.status as ExchangeStatus) ?? 'confirmed',
    originScope: (raw.origin_scope as ExchangeOriginScope) ?? 'single_origin',
    originTraceabilityKind:
      (raw.origin_traceability_kind as ExchangeOriginTraceabilityKind) ?? 'acquisition',
    allocationMode: (raw.allocation_mode as ExchangeAllocationMode) ?? 'proportional',
    allocationConfirmedByUser: Boolean(raw.allocation_confirmed_by_user),
    version: Number(raw.version ?? 1),
    exchangeDate: String(raw.exchange_date),
    counterpartyName: (raw.counterparty_name as string | null) ?? null,
    counterpartyContact: (raw.counterparty_contact as string | null) ?? null,
    currencyCode: (raw.currency_code as CurrencyCode) ?? 'BRL',
    originAcquisitionId: (raw.origin_acquisition_id as string | null) ?? null,
    originAcquisitionTitle: (raw.origin_acquisition_title as string | null) ?? null,
    deliveredItemCount: Number(raw.delivered_item_count ?? 0),
    deliveredItemSkus: deliveredSkus.map((sku) => String(sku)),
    receivedItemCount: Number(raw.received_item_count ?? 0),
    receivedItemSkus: receivedSkus.map((sku) => String(sku)),
    originCostBasisTotalCents: parseMoneyCents(
      raw.origin_cost_basis_total_cents as number | string,
    ),
    bootKind: (raw.boot_kind as ExchangeBootKind) ?? 'none',
    bootReceivedCents: parseMoneyCents(raw.boot_received_cents as number | string),
    bootEffectiveDate: (raw.boot_effective_date as string | null) ?? null,
    carriedCostBasisTotalCents: parseMoneyCents(
      raw.carried_cost_basis_total_cents as number | string,
    ),
    deliveredAgreedTotalCents: parseMoneyCents(
      raw.delivered_agreed_total_cents as number | string,
    ),
    receivedAgreedTotalCents: parseMoneyCents(raw.received_agreed_total_cents as number | string),
    agreedBalanceDifferenceCents: parseSignedMoneyCents(
      raw.agreed_balance_difference_cents as number | string,
    ),
    recognizedRevenueOnExchangeCents: parseMoneyCents(
      (raw.recognized_revenue_on_exchange_cents as number | string | undefined) ?? 0,
    ),
    recognizedProfitOnExchangeCents: parseSignedMoneyCents(
      (raw.recognized_profit_on_exchange_cents as number | string | undefined) ?? 0,
    ),
    recoveryDeltaOnExchangeCents: parseMoneyCents(
      raw.recovery_delta_on_exchange_cents as number | string,
    ),
    remainingCostToRecoverCents: parseMoneyCents(
      raw.remaining_cost_to_recover_cents as number | string,
    ),
    resoldUnitCount: Number(raw.resold_unit_count ?? 0),
    inStockUnitCount: Number(raw.in_stock_unit_count ?? 0),
    accumulatedRealizedProfitCents: parseAggregateMoneyCents(
      (raw.accumulated_realized_profit_cents as string | number | bigint | undefined) ?? 0,
      { allowNegative: true },
    ),
    resaleStatus: (raw.resale_status as ExchangeChainResaleStatus) ?? 'in_stock',
    evidenceSummary: (raw.evidence_summary as string | null) ?? null,
    notes: (raw.notes as string | null) ?? null,
    createdBy: (raw.created_by as string | null) ?? null,
    actorSource: (raw.actor_source as ActorSource) ?? 'user',
    recordedAt: String(raw.recorded_at),
    updatedAt: String(raw.updated_at),
  }
}

function parseExchangeTotals(raw: Record<string, unknown>): ExchangeTotalsSummary {
  return {
    totalCount: Number(raw.total_count ?? 0),
    withBootCount: Number(raw.with_boot_count ?? 0),
    withoutBootCount: Number(raw.without_boot_count ?? 0),
    inStockCount: Number(raw.in_stock_count ?? 0),
    partiallyResoldCount: Number(raw.partially_resold_count ?? 0),
    fullyResoldCount: Number(raw.fully_resold_count ?? 0),
    exitedNonSaleCount: Number(raw.exited_non_sale_count ?? 0),
    originCostBasisTotalCents: parseAggregateMoneyCents(
      (raw.origin_cost_basis_total_cents as string | number | bigint | undefined) ?? 0,
    ),
    bootReceivedTotalCents: parseAggregateMoneyCents(
      (raw.boot_received_total_cents as string | number | bigint | undefined) ?? 0,
    ),
    carriedCostBasisTotalCents: parseAggregateMoneyCents(
      (raw.carried_cost_basis_total_cents as string | number | bigint | undefined) ?? 0,
    ),
    deliveredAgreedTotalCents: parseAggregateMoneyCents(
      (raw.delivered_agreed_total_cents as string | number | bigint | undefined) ?? 0,
    ),
    receivedAgreedTotalCents: parseAggregateMoneyCents(
      (raw.received_agreed_total_cents as string | number | bigint | undefined) ?? 0,
    ),
    accumulatedRealizedProfitTotalCents: parseAggregateMoneyCents(
      (raw.accumulated_realized_profit_total_cents as string | number | bigint | undefined) ?? 0,
      { allowNegative: true },
    ),
  }
}

function parseDeliveredLineItem(raw: Record<string, unknown>): ExchangeDeliveredLineItem {
  return {
    id: String(raw.id),
    exchangeId: String(raw.exchange_id),
    lineOrder: Number(raw.line_order),
    itemId: String(raw.item_id),
    sku: String(raw.sku),
    title: String(raw.title),
    category: String(raw.category),
    condition: raw.condition as ItemCondition,
    operationalStatusBefore: raw.operational_status_before as ItemOperationalStatus,
    operationalStatusAfter: 'traded',
    itemVersionBefore: Number(raw.item_version_before),
    itemVersionAfter: Number(raw.item_version_after),
    tradedOutEventId: String(raw.traded_out_event_id),
    originAcquisitionId: (raw.origin_acquisition_id as string | null) ?? null,
    originAcquisitionTitle: (raw.origin_acquisition_title as string | null) ?? null,
    originAcquisitionCompetenceDate:
      (raw.origin_acquisition_competence_date as string | null) ?? null,
    priorOriginExchangeId: (raw.prior_origin_exchange_id as string | null) ?? null,
    priorChainDepth: Number(raw.prior_chain_depth ?? 0),
    itemEntryDate: (raw.item_entry_date as string | null) ?? null,
    allocatedCostCents: parseMoneyCents(raw.allocated_cost_cents as number | string),
    directCostCents: parseMoneyCents(raw.direct_cost_cents as number | string),
    directCostEntryCount: Number(raw.direct_cost_entry_count ?? 0),
    originCostBasisCents: parseMoneyCents(raw.origin_cost_basis_cents as number | string),
    listedPriceCents: parseOptionalMoneyCents(
      raw.listed_price_cents as number | string | null | undefined,
    ),
    agreedValueCents: parseMoneyCents(raw.agreed_value_cents as number | string),
  }
}

function parseReceivedLineItem(raw: Record<string, unknown>): ExchangeReceivedLineItem {
  return {
    id: String(raw.id),
    exchangeId: String(raw.exchange_id),
    lineOrder: Number(raw.line_order),
    itemId: String(raw.item_id),
    sku: String(raw.sku),
    title: String(raw.title),
    category: String(raw.category),
    brand: (raw.brand as string | null) ?? null,
    model: (raw.model as string | null) ?? null,
    serialNumber: (raw.serial_number as string | null) ?? null,
    condition: raw.condition as ItemCondition,
    initialOperationalStatus: raw.initial_operational_status as ExchangeReceivedInitialStatus,
    currentOperationalStatus: raw.current_operational_status as ItemOperationalStatus,
    currentItemVersion: Number(raw.current_item_version ?? 1),
    currentCycleNumber: Number(raw.current_cycle_number ?? 1),
    tradedInEventId: String(raw.traded_in_event_id),
    originAcquisitionId: (raw.origin_acquisition_id as string | null) ?? null,
    originAcquisitionTitle: (raw.origin_acquisition_title as string | null) ?? null,
    originAcquisitionCompetenceDate:
      (raw.origin_acquisition_competence_date as string | null) ?? null,
    chainDepth: Number(raw.chain_depth ?? 1),
    entryDate: String(raw.entry_date),
    allocatedOriginCostCents: parseMoneyCents(raw.allocated_origin_cost_cents as number | string),
    allocatedBootReceivedCents: parseMoneyCents(
      raw.allocated_boot_received_cents as number | string,
    ),
    carriedCostBasisCents: parseMoneyCents(raw.carried_cost_basis_cents as number | string),
    agreedValueCents: parseMoneyCents(raw.agreed_value_cents as number | string),
    listedPriceCents: parseOptionalMoneyCents(
      raw.listed_price_cents as number | string | null | undefined,
    ),
    postTradeDirectCostCents: parseMoneyCents(
      (raw.post_trade_direct_cost_cents as number | string | undefined) ?? 0,
    ),
    resaleStatus: (raw.resale_status as ExchangeUnitResaleStatus) ?? 'in_stock',
    resaleSaleId: (raw.resale_sale_id as string | null) ?? null,
    resaleDeliveryDate: (raw.resale_delivery_date as string | null) ?? null,
    resaleCompetenceYear:
      raw.resale_competence_year !== null && raw.resale_competence_year !== undefined
        ? Number(raw.resale_competence_year)
        : null,
    resaleCompetenceMonth:
      raw.resale_competence_month !== null && raw.resale_competence_month !== undefined
        ? Number(raw.resale_competence_month)
        : null,
    resaleNetRevenueCents: parseOptionalSignedMoneyCents(
      raw.resale_net_revenue_cents as number | string | null | undefined,
    ),
    resaleProfitCents: parseOptionalSignedMoneyCents(
      raw.resale_profit_cents as number | string | null | undefined,
    ),
    notes: (raw.notes as string | null) ?? null,
  }
}

function parseBootSettlement(raw: Record<string, unknown>): ExchangeBootSettlementSnapshot {
  return {
    kind: (raw.kind as ExchangeBootKind) ?? 'none',
    amountCents: parseMoneyCents((raw.amount_cents as number | string | undefined) ?? 0),
    effectiveDate: (raw.effective_date as string | null) ?? null,
    cashEntryId: (raw.cash_entry_id as string | null) ?? null,
    paymentMethod: (raw.payment_method as PaymentMethod | null) ?? null,
    reconciliationStatus: (raw.reconciliation_status as ReconciliationStatus | null) ?? null,
    notes: (raw.notes as string | null) ?? null,
    recordedAt: (raw.recorded_at as string | null) ?? null,
  }
}

function parseOriginAllocation(raw: Record<string, unknown>): ExchangeOriginAllocationSnapshot {
  return {
    traceabilityKind: (raw.traceability_kind as ExchangeOriginTraceabilityKind) ?? 'acquisition',
    originAcquisitionId: (raw.origin_acquisition_id as string | null) ?? null,
    originAcquisitionTitle: (raw.origin_acquisition_title as string | null) ?? null,
    originAcquisitionCompetenceDate:
      (raw.origin_acquisition_competence_date as string | null) ?? null,
    originDeliveredItemId: (raw.origin_delivered_item_id as string | null) ?? null,
    originDeliveredItemSku: (raw.origin_delivered_item_sku as string | null) ?? null,
    shareBasisPoints: Number(raw.share_basis_points ?? FULL_ORIGIN_SHARE_BASIS_POINTS),
    originCostBasisCents: parseMoneyCents(raw.origin_cost_basis_cents as number | string),
    carriedCostBasisCents: parseMoneyCents(raw.carried_cost_basis_cents as number | string),
  }
}

function parseDownstreamResale(raw: Record<string, unknown>): ExchangeDownstreamResaleSummary {
  return {
    saleId: String(raw.sale_id),
    saleLineId: String(raw.sale_line_id),
    receivedItemId: String(raw.received_item_id),
    receivedItemSku: String(raw.received_item_sku),
    itemCycleNumber: Number(raw.item_cycle_number ?? 1),
    returnedInAdjustmentId: (raw.returned_in_adjustment_id as string | null) ?? null,
    adjustedRevenueCents: parseMoneyCents(
      (raw.adjusted_revenue_cents as number | string | undefined) ?? 0,
    ),
    adjustmentProfitImpactCents: parseOptionalSignedMoneyCents(
      raw.adjustment_profit_impact_cents as number | string | null | undefined,
    ),
    deliveryDate: String(raw.delivery_date),
    competenceYear: Number(raw.competence_year),
    competenceMonth: Number(raw.competence_month),
    chargedAmountCents: parseMoneyCents(raw.charged_amount_cents as number | string),
    netRevenueAmountCents: parseSignedMoneyCents(raw.net_revenue_amount_cents as number | string),
    allocatedOriginCostCents: parseMoneyCents(raw.allocated_origin_cost_cents as number | string),
    allocatedBootReceivedCents: parseMoneyCents(
      raw.allocated_boot_received_cents as number | string,
    ),
    carriedCostBasisCents: parseMoneyCents(raw.carried_cost_basis_cents as number | string),
    postTradeDirectCostCents: parseMoneyCents(raw.post_trade_direct_cost_cents as number | string),
    totalCostCents: parseMoneyCents(raw.total_cost_cents as number | string),
    profitCents: parseSignedMoneyCents(raw.profit_cents as number | string),
    saleLineCount: Number(raw.sale_line_count ?? 1),
    saleIncludesExternalItems: Boolean(raw.sale_includes_external_items),
    saleCashReceiptCount: Number(raw.sale_cash_receipt_count ?? 0),
    saleCashCollectedCents: parseMoneyCents(raw.sale_cash_collected_cents as number | string),
    saleReceivableRemainingCents: parseMoneyCents(
      raw.sale_receivable_remaining_cents as number | string,
    ),
  }
}

function parseLineageNode(raw: Record<string, unknown>): ExchangeLineageNode {
  return {
    itemId: String(raw.item_id),
    sku: String(raw.sku),
    title: String(raw.title),
    category: String(raw.category),
    condition: raw.condition as ItemCondition,
    operationalStatus: raw.operational_status as ItemOperationalStatus,
    currentCycleNumber: Number(raw.current_cycle_number ?? 1),
    chainDepth: Number(raw.chain_depth ?? 0),
    entryDate: (raw.entry_date as string | null) ?? null,
    originAcquisitionId: (raw.origin_acquisition_id as string | null) ?? null,
    originExchangeId: (raw.origin_exchange_id as string | null) ?? null,
    allocatedCostCents: parseOptionalMoneyCents(
      raw.allocated_cost_cents as number | string | null | undefined,
    ),
    directCostCents: parseMoneyCents((raw.direct_cost_cents as number | string | undefined) ?? 0),
    totalCostCents: parseOptionalMoneyCents(
      raw.total_cost_cents as number | string | null | undefined,
    ),
    resaleSaleId: (raw.resale_sale_id as string | null) ?? null,
    resaleDeliveryDate: (raw.resale_delivery_date as string | null) ?? null,
    resaleProfitCents: parseOptionalSignedMoneyCents(
      raw.resale_profit_cents as number | string | null | undefined,
    ),
  }
}

function parseLineageEdge(raw: Record<string, unknown>): ExchangeLineageEdge {
  const deliveredIds = Array.isArray(raw.delivered_item_ids) ? raw.delivered_item_ids : []
  const receivedIds = Array.isArray(raw.received_item_ids) ? raw.received_item_ids : []
  return {
    exchangeId: String(raw.exchange_id),
    exchangeDate: String(raw.exchange_date),
    allocationMode: (raw.allocation_mode as ExchangeAllocationMode) ?? 'proportional',
    deliveredItemIds: deliveredIds.map((id) => String(id)),
    receivedItemIds: receivedIds.map((id) => String(id)),
    bootKind: (raw.boot_kind as ExchangeBootKind) ?? 'none',
    bootReceivedCents: parseMoneyCents((raw.boot_received_cents as number | string | undefined) ?? 0),
    bootEffectiveDate: (raw.boot_effective_date as string | null) ?? null,
    cashEntryId: (raw.cash_entry_id as string | null) ?? null,
    originCostBasisTotalCents: parseMoneyCents(
      raw.origin_cost_basis_total_cents as number | string,
    ),
    carriedCostBasisTotalCents: parseMoneyCents(
      raw.carried_cost_basis_total_cents as number | string,
    ),
  }
}

function parseLineageCashEvent(raw: Record<string, unknown>): ExchangeLineageCashEvent {
  const relatedIds = Array.isArray(raw.related_item_ids) ? raw.related_item_ids : []
  return {
    cashEntryId: String(raw.cash_entry_id),
    kind: raw.kind as ExchangeLineageCashEventKind,
    entryDirection: raw.entry_direction === 'outflow' ? 'outflow' : 'inflow',
    sourceId: String(raw.source_id),
    relatedItemIds: relatedIds.map((id) => String(id)),
    attributionScope: raw.attribution_scope as ExchangeLineageCashEventScope,
    effectiveDate: String(raw.effective_date),
    amountCents: parseMoneyCents(raw.amount_cents as number | string),
    paymentMethod: (raw.payment_method as PaymentMethod | null) ?? null,
    reconciliationStatus: (raw.reconciliation_status as ReconciliationStatus) ?? 'unreconciled',
  }
}

function parseLineagePostSaleCashEvent(
  raw: Record<string, unknown>,
): ExchangeLineagePostSaleCashEvent {
  const relatedIds = Array.isArray(raw.related_item_ids) ? raw.related_item_ids : []
  const kind = raw.kind as ExchangeLineagePostSaleCashEventKind
  return {
    cashEntryId: String(raw.cash_entry_id),
    kind,
    entryDirection: kind === 'sale_refund' ? 'outflow' : 'inflow',
    sourceId: String(raw.source_id),
    relatedItemIds: relatedIds.map((id) => String(id)),
    attributionScope: raw.attribution_scope as ExchangeLineageCashEventScope,
    effectiveDate: String(raw.effective_date),
    amountCents: parseMoneyCents(raw.amount_cents as number | string),
    paymentMethod: (raw.payment_method as PaymentMethod | null) ?? null,
    reconciliationStatus: (raw.reconciliation_status as ReconciliationStatus) ?? 'unreconciled',
  }
}

function parseMonthlyProfitSlice(raw: Record<string, unknown>): ExchangeMonthlyProfitSlice {
  return {
    competenceYear: Number(raw.competence_year),
    competenceMonth: Number(raw.competence_month),
    resoldItemCount: Number(raw.resold_item_count ?? 0),
    realizedProfitCents: parseAggregateMoneyCents(
      (raw.realized_profit_cents as string | number | bigint | undefined) ?? 0,
      { allowNegative: true },
    ),
  }
}

function parseLineageSummary(raw: Record<string, unknown>): ExchangeLineageChainSummary {
  const rawMonthly = Array.isArray(raw.realized_profit_by_month)
    ? raw.realized_profit_by_month
    : []
  return {
    hopCount: Number(raw.hop_count ?? 0),
    rootOriginCostCents: parseOptionalMoneyCents(
      raw.root_origin_cost_cents as number | string | null | undefined,
    ),
    cumulativeDirectCostsCents: parseAggregateMoneyCents(
      (raw.cumulative_direct_costs_cents as string | number | bigint | undefined) ?? 0,
    ),
    totalCapitalBasisCents:
      raw.total_capital_basis_cents !== null && raw.total_capital_basis_cents !== undefined
        ? parseAggregateMoneyCents(raw.total_capital_basis_cents as string | number | bigint)
        : null,
    totalBootCashReceivedCents: parseAggregateMoneyCents(
      (raw.total_boot_cash_received_cents as string | number | bigint | undefined) ?? 0,
    ),
    totalSaleCashCollectedCents: parseAggregateMoneyCents(
      (raw.total_sale_cash_collected_cents as string | number | bigint | undefined) ?? 0,
      { allowNegative: true },
    ),
    sharedKitSaleCashCollectedCents: parseAggregateMoneyCents(
      (raw.shared_kit_sale_cash_collected_cents as string | number | bigint | undefined) ?? 0,
      { allowNegative: true },
    ),
    hasSharedKitSaleCashEvents: Boolean(raw.has_shared_kit_sale_cash_events),
    totalCashCollectedCents: parseAggregateMoneyCents(
      (raw.total_cash_collected_cents as string | number | bigint | undefined) ?? 0,
      { allowNegative: true },
    ),
    totalSaleCashRefundedCents: parseAggregateMoneyCents(
      (raw.total_sale_cash_refunded_cents as string | number | bigint | undefined) ?? 0,
    ),
    totalSaleChargeRecoveredCents: parseAggregateMoneyCents(
      (raw.total_sale_charge_recovered_cents as string | number | bigint | undefined) ?? 0,
    ),
    currentInStockCarriedCostTotalCents: parseAggregateMoneyCents(
      (raw.current_in_stock_carried_cost_total_cents as string | number | bigint | undefined) ?? 0,
    ),
    accumulatedRealizedProfitCents: parseAggregateMoneyCents(
      (raw.accumulated_realized_profit_cents as string | number | bigint | undefined) ?? 0,
      { allowNegative: true },
    ),
    realizedProfitByMonth: rawMonthly.map((entry) =>
      parseMonthlyProfitSlice(entry as Record<string, unknown>),
    ),
    isChainClosed: Boolean(raw.is_chain_closed),
    definitiveInvestmentRecoveryMetricStatus: 'pending_d22_approval',
  }
}

function parseLineageChain(raw: Record<string, unknown>): ExchangeLineageChain {
  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : []
  const rawEdges = Array.isArray(raw.edges) ? raw.edges : []
  const rawCashEvents = Array.isArray(raw.cash_events) ? raw.cash_events : []
  const rawPostSaleCashEvents = Array.isArray(raw.post_sale_cash_events)
    ? raw.post_sale_cash_events
    : []
  return {
    companyId: String(raw.company_id),
    businessDate: String(raw.business_date),
    timezone: String(raw.timezone ?? 'America/Sao_Paulo'),
    rootAcquisition: parseInventoryOriginSummary(
      raw.root_acquisition as Record<string, unknown> | null | undefined,
    ),
    nodes: rawNodes.map((node) => parseLineageNode(node as Record<string, unknown>)),
    edges: rawEdges.map((edge) => parseLineageEdge(edge as Record<string, unknown>)),
    cashEvents: rawCashEvents.map((event) =>
      parseLineageCashEvent(event as Record<string, unknown>),
    ),
    postSaleCashEvents: rawPostSaleCashEvents.map((event) =>
      parseLineagePostSaleCashEvent(event as Record<string, unknown>),
    ),
    summary: parseLineageSummary((raw.summary ?? {}) as Record<string, unknown>),
  }
}

function parseReviewedDeliveredItem(raw: Record<string, unknown>): ReviewedExchangeDeliveredItem {
  return {
    itemId: String(raw.item_id),
    sku: String(raw.sku),
    title: String(raw.title),
    category: String(raw.category),
    condition: raw.condition as ItemCondition,
    operationalStatus: raw.operational_status as ItemOperationalStatus,
    currentVersion: Number(raw.current_version ?? 1),
    versionMatchesExpected: Boolean(raw.version_matches_expected),
    originAcquisition: parseInventoryOriginSummary(
      raw.origin_acquisition as Record<string, unknown> | null | undefined,
    ),
    priorOriginExchangeId: (raw.prior_origin_exchange_id as string | null) ?? null,
    priorChainDepth: Number(raw.prior_chain_depth ?? 0),
    itemEntryDate: (raw.item_entry_date as string | null) ?? null,
    allocatedCostCents: parseOptionalMoneyCents(
      raw.allocated_cost_cents as number | string | null | undefined,
    ),
    directCostCents: parseMoneyCents((raw.direct_cost_cents as number | string | undefined) ?? 0),
    directCostEntryCount: Number(raw.direct_cost_entry_count ?? 0),
    originCostBasisCents: parseOptionalMoneyCents(
      raw.origin_cost_basis_cents as number | string | null | undefined,
    ),
    listedPriceCents: parseOptionalMoneyCents(
      raw.listed_price_cents as number | string | null | undefined,
    ),
    agreedValueCents: parseMoneyCents((raw.agreed_value_cents as number | string | undefined) ?? 0),
    eligible: Boolean(raw.eligible),
    ineligibilityReason:
      (raw.ineligibility_reason as ExchangeItemIneligibilityReason | null) ?? null,
  }
}

function parseReviewedReceivedItem(raw: Record<string, unknown>): ReviewedExchangeReceivedItem {
  return {
    lineIndex: Number(raw.line_index ?? 0),
    sku: String(raw.sku ?? ''),
    skuAvailable: Boolean(raw.sku_available),
    conflictingItemId: (raw.conflicting_item_id as string | null) ?? null,
    duplicateSkuInDraft: Boolean(raw.duplicate_sku_in_draft),
    category: String(raw.category ?? ''),
    title: String(raw.title ?? ''),
    condition: raw.condition as ItemCondition,
    initialOperationalStatus: raw.initial_operational_status as ExchangeReceivedInitialStatus,
    agreedValueCents: parseMoneyCents((raw.agreed_value_cents as number | string | undefined) ?? 0),
    listedPriceCents: parseOptionalMoneyCents(
      raw.listed_price_cents as number | string | null | undefined,
    ),
    allocatedOriginCostCents: parseOptionalMoneyCents(
      raw.allocated_origin_cost_cents as number | string | null | undefined,
    ),
    allocatedBootReceivedCents: parseOptionalMoneyCents(
      raw.allocated_boot_received_cents as number | string | null | undefined,
    ),
    carriedCostBasisCents: parseOptionalMoneyCents(
      raw.carried_cost_basis_cents as number | string | null | undefined,
    ),
  }
}

function parseConfirmDeliveredReceipt(
  raw: Record<string, unknown>,
): ConfirmExchangeDeliveredItemReceipt {
  return {
    itemId: String(raw.item_id),
    sku: String(raw.sku),
    versionBefore: Number(raw.version_before),
    versionAfter: Number(raw.version_after),
    previousStatus: raw.previous_status as ItemOperationalStatus,
    newStatus: 'traded',
    tradedOutEventId: String(raw.traded_out_event_id),
    originAcquisitionId: (raw.origin_acquisition_id as string | null) ?? null,
    originCostBasisCents: parseMoneyCents(raw.origin_cost_basis_cents as number | string),
    agreedValueCents: parseMoneyCents(raw.agreed_value_cents as number | string),
  }
}

function parseConfirmReceivedReceipt(
  raw: Record<string, unknown>,
): ConfirmExchangeReceivedItemReceipt {
  return {
    itemId: String(raw.item_id),
    sku: String(raw.sku),
    version: Number(raw.version ?? 1),
    operationalStatus: raw.operational_status as ExchangeReceivedInitialStatus,
    tradedInEventId: String(raw.traded_in_event_id),
    originAcquisitionId: (raw.origin_acquisition_id as string | null) ?? null,
    originExchangeId: String(raw.origin_exchange_id),
    chainDepth: Number(raw.chain_depth ?? 1),
    allocatedOriginCostCents: parseMoneyCents(raw.allocated_origin_cost_cents as number | string),
    allocatedBootReceivedCents: parseMoneyCents(
      raw.allocated_boot_received_cents as number | string,
    ),
    carriedCostBasisCents: parseMoneyCents(raw.carried_cost_basis_cents as number | string),
    agreedValueCents: parseMoneyCents(raw.agreed_value_cents as number | string),
    listedPriceCents: parseOptionalMoneyCents(
      raw.listed_price_cents as number | string | null | undefined,
    ),
  }
}

function parseConfirmExchangeResult(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): ConfirmExchangeResult {
  const rawDelivered = Array.isArray(payload.delivered_items) ? payload.delivered_items : []
  const rawReceived = Array.isArray(payload.received_items) ? payload.received_items : []
  const rawBoot = (payload.boot ?? {}) as Record<string, unknown>

  return {
    replayed,
    executionId,
    exchangeId: String(payload.exchange_id),
    status: (payload.status as ExchangeStatus) ?? 'confirmed',
    originScope: (payload.origin_scope as ExchangeOriginScope) ?? 'single_origin',
    originTraceabilityKind:
      (payload.origin_traceability_kind as ExchangeOriginTraceabilityKind) ?? 'acquisition',
    allocationMode: (payload.allocation_mode as ExchangeAllocationMode) ?? 'proportional',
    allocationConfirmedByUser: Boolean(payload.allocation_confirmed_by_user),
    version: Number(payload.version ?? 1),
    exchangeDate: String(payload.exchange_date),
    deliveredItems: rawDelivered.map((entry) =>
      parseConfirmDeliveredReceipt(entry as Record<string, unknown>),
    ),
    receivedItems: rawReceived.map((entry) =>
      parseConfirmReceivedReceipt(entry as Record<string, unknown>),
    ),
    boot: {
      kind: (rawBoot.kind as ExchangeBootKind) ?? 'none',
      amountCents: parseMoneyCents((rawBoot.amount_cents as number | string | undefined) ?? 0),
      effectiveDate: (rawBoot.effective_date as string | null) ?? null,
      cashEntryId: (rawBoot.cash_entry_id as string | null) ?? null,
      paymentMethod: (rawBoot.payment_method as PaymentMethod | null) ?? null,
    },
    originCostBasisTotalCents: parseMoneyCents(
      payload.origin_cost_basis_total_cents as number | string,
    ),
    carriedCostBasisTotalCents: parseMoneyCents(
      payload.carried_cost_basis_total_cents as number | string,
    ),
    cashInflowCents: parseMoneyCents(
      (payload.cash_inflow_cents as number | string | undefined) ?? 0,
    ),
    recoveryDeltaOnExchangeCents: parseMoneyCents(
      (payload.recovery_delta_on_exchange_cents as number | string | undefined) ?? 0,
    ),
    remainingCostToRecoverCents: parseMoneyCents(
      payload.remaining_cost_to_recover_cents as number | string,
    ),
    recognizedRevenueOnExchangeCents: parseMoneyCents(
      (payload.recognized_revenue_on_exchange_cents as number | string | undefined) ?? 0,
    ),
    recognizedProfitOnExchangeCents: parseSignedMoneyCents(
      (payload.recognized_profit_on_exchange_cents as number | string | undefined) ?? 0,
    ),
    deliveredAgreedTotalCents: parseMoneyCents(
      payload.delivered_agreed_total_cents as number | string,
    ),
    receivedAgreedTotalCents: parseMoneyCents(
      payload.received_agreed_total_cents as number | string,
    ),
    agreedBalanceDifferenceCents: parseSignedMoneyCents(
      payload.agreed_balance_difference_cents as number | string,
    ),
    recordedAt: String(payload.recorded_at),
  }
}

function parseIneligibleExchangeItem(raw: Record<string, unknown>): IneligibleExchangeItem {
  return {
    itemId: String(raw.item_id),
    sku: (raw.sku as string | null) ?? null,
    title: (raw.title as string | null) ?? null,
    operationalStatus: (raw.operational_status as ItemOperationalStatus | null) ?? null,
    reason: raw.reason as ExchangeItemIneligibilityReason,
    pendingDecisionId: (raw.pending_decision_id as ExchangePendingDecisionId | null) ?? null,
    message: String(raw.message ?? ''),
  }
}

export function createSupabaseExchangesService(client: SupabaseClient): ExchangesService {
  return {
    async listExchanges(
      companyId: string,
      query?: Partial<ExchangeListQuery>,
    ): Promise<ExchangeResult<ExchangeListPage>> {
      const merged: ExchangeListQuery = {
        ...DEFAULT_EXCHANGE_LIST_QUERY,
        ...query,
      }
      const limit = Math.min(
        Math.max(1, Math.trunc(merged.limit || EXCHANGE_PAGE_SIZE)),
        MAX_EXCHANGE_PAGE_SIZE,
      )
      const page = Math.max(0, Math.trunc(merged.page || 0))
      const offset = page * limit

      try {
        const { data, error } = await client.rpc('list_exchanges', {
          p_company_id: companyId,
          p_boot_filter: merged.bootFilter,
          p_resale_status: merged.resaleStatus,
          p_date_from: normalizeOptionalString(merged.dateFrom),
          p_date_to: normalizeOptionalString(merged.dateTo),
          p_search: normalizeOptionalString(merged.search),
          p_limit: limit,
          p_offset: offset,
        })

        if (error) {
          return mapSupabaseExchangeError(error, 'Não foi possível carregar a lista de trocas.')
        }

        const payload = (data ?? {}) as Record<string, unknown>
        const rawItems = Array.isArray(payload.items) ? payload.items : []
        return {
          ok: true,
          data: {
            companyId: String(payload.company_id ?? companyId),
            businessDate: String(payload.business_date ?? ''),
            timezone: String(payload.timezone ?? 'America/Sao_Paulo'),
            totals: parseExchangeTotals((payload.totals ?? {}) as Record<string, unknown>),
            filteredTotalCount: Number(payload.filtered_total_count ?? 0),
            limit: Number(payload.limit ?? limit),
            offset: Number(payload.offset ?? offset),
            hasMore: Boolean(payload.has_more),
            items: rawItems.map((entry) => parseExchangeSummary(entry as Record<string, unknown>)),
          },
        }
      } catch (err) {
        return mapSupabaseExchangeError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar a lista de trocas.',
        )
      }
    },

    async getExchangeDetail(
      companyId: string,
      exchangeId: string,
    ): Promise<ExchangeResult<ExchangeDetail>> {
      try {
        const { data, error } = await client.rpc('get_exchange_detail', {
          p_company_id: companyId,
          p_exchange_id: exchangeId,
        })

        if (error) {
          return mapSupabaseExchangeError(error, 'Não foi possível carregar os detalhes da troca.')
        }

        const payload = (data ?? {}) as Record<string, unknown>
        const rawDelivered = Array.isArray(payload.delivered_lines) ? payload.delivered_lines : []
        const rawReceived = Array.isArray(payload.received_lines) ? payload.received_lines : []
        const rawOriginAllocs = Array.isArray(payload.origin_allocations)
          ? payload.origin_allocations
          : []
        const rawDownstream = Array.isArray(payload.downstream_resales)
          ? payload.downstream_resales
          : []

        return {
          ok: true,
          data: {
            businessDate: String(payload.business_date ?? ''),
            timezone: String(payload.timezone ?? 'America/Sao_Paulo'),
            exchange: parseExchangeSummary((payload.exchange ?? {}) as Record<string, unknown>),
            deliveredLines: rawDelivered.map((entry) =>
              parseDeliveredLineItem(entry as Record<string, unknown>),
            ),
            receivedLines: rawReceived.map((entry) =>
              parseReceivedLineItem(entry as Record<string, unknown>),
            ),
            bootSettlement: parseBootSettlement(
              (payload.boot_settlement ?? {}) as Record<string, unknown>,
            ),
            originAllocations: rawOriginAllocs.map((entry) =>
              parseOriginAllocation(entry as Record<string, unknown>),
            ),
            lineage: parseLineageChain((payload.lineage ?? {}) as Record<string, unknown>),
            downstreamResales: rawDownstream.map((entry) =>
              parseDownstreamResale(entry as Record<string, unknown>),
            ),
            postConfirmationAdjustmentStatus: 'pending_d07_approval',
          },
        }
      } catch (err) {
        return mapSupabaseExchangeError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar os detalhes da troca.',
        )
      }
    },

    async getItemLineage(
      companyId: string,
      itemId: string,
    ): Promise<ExchangeResult<ExchangeLineageChain>> {
      try {
        const { data, error } = await client.rpc('get_item_lineage', {
          p_company_id: companyId,
          p_item_id: itemId,
        })

        if (error) {
          return mapSupabaseExchangeError(
            error,
            'Não foi possível carregar a linhagem de trocas desta unidade.',
          )
        }

        return {
          ok: true,
          data: parseLineageChain((data ?? {}) as Record<string, unknown>),
        }
      } catch (err) {
        return mapSupabaseExchangeError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar a linhagem de trocas desta unidade.',
        )
      }
    },

    async queryEligibleItems(
      companyId: string,
      query?: EligibleExchangeItemsQuery,
    ): Promise<ExchangeResult<EligibleExchangeItemsPage>> {
      const limit = Math.min(
        Math.max(1, Math.trunc(query?.limit ?? EXCHANGE_PAGE_SIZE)),
        MAX_EXCHANGE_PAGE_SIZE,
      )
      const page = Math.max(0, Math.trunc(query?.page ?? 0))
      const offset = page * limit

      try {
        const { data, error } = await client.rpc('query_eligible_exchange_items', {
          p_company_id: companyId,
          p_search: normalizeOptionalString(query?.search),
          p_origin_acquisition_id: normalizeOptionalString(query?.originAcquisitionId),
          p_limit: limit,
          p_offset: offset,
        })

        if (error) {
          return mapSupabaseExchangeError(
            error,
            'Não foi possível consultar as unidades elegíveis para troca.',
          )
        }

        const payload = (data ?? {}) as Record<string, unknown>
        const rawItems = Array.isArray(payload.items) ? payload.items : []
        return {
          ok: true,
          data: {
            businessDate: String(payload.business_date ?? ''),
            timezone: String(payload.timezone ?? 'America/Sao_Paulo'),
            items: rawItems.map((entry) =>
              normalizeInventoryListItem(entry as RawQueryInventoryRow),
            ),
            totalCount: Number(payload.total_count ?? 0),
            limit: Number(payload.limit ?? limit),
            offset: Number(payload.offset ?? offset),
            hasMore: Boolean(payload.has_more),
          },
        }
      } catch (err) {
        return mapSupabaseExchangeError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível consultar as unidades elegíveis para troca.',
        )
      }
    },

    async getEligibleItemsByIds(
      companyId: string,
      itemIds: readonly string[],
    ): Promise<ExchangeResult<EligibleExchangeItemsByIdsResult>> {
      try {
        const { data, error } = await client.rpc('get_eligible_exchange_items_by_ids', {
          p_company_id: companyId,
          p_item_ids: [...itemIds],
        })

        if (error) {
          return mapSupabaseExchangeError(
            error,
            'Não foi possível conferir a elegibilidade das unidades selecionadas.',
          )
        }

        const payload = (data ?? {}) as Record<string, unknown>
        const rawItems = Array.isArray(payload.items) ? payload.items : []
        const rawIneligible = Array.isArray(payload.ineligible_items)
          ? payload.ineligible_items
          : []

        return {
          ok: true,
          data: {
            businessDate: String(payload.business_date ?? ''),
            timezone: String(payload.timezone ?? 'America/Sao_Paulo'),
            items: rawItems.map((entry) =>
              normalizeInventoryListItem(entry as RawQueryInventoryRow),
            ),
            ineligibleItems: rawIneligible.map((entry) =>
              parseIneligibleExchangeItem(entry as Record<string, unknown>),
            ),
          },
        }
      } catch (err) {
        return mapSupabaseExchangeError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível conferir a elegibilidade das unidades selecionadas.',
        )
      }
    },

    async reviewExchange(
      input: ReviewExchangeInput,
    ): Promise<ExchangeResult<ExchangeReviewSnapshot>> {
      const deliveredPayload = input.deliveredItems.map((item) => ({
        item_id: item.itemId,
        expected_version: item.expectedVersion ?? null,
        agreed_value_cents: item.agreedValueCents,
      }))

      const receivedPayload = input.receivedItems.map((item) => ({
        sku: item.sku,
        category: item.category,
        title: item.title,
        condition: item.condition,
        initial_operational_status: item.initialOperationalStatus,
        agreed_value_cents: item.agreedValueCents,
        listed_price_cents: item.listedPriceCents ?? null,
        manual_allocated_origin_cost_cents: item.manualAllocatedOriginCostCents ?? null,
        manual_allocated_boot_received_cents: item.manualAllocatedBootReceivedCents ?? null,
      }))

      const bootPayload =
        input.boot.kind === 'none'
          ? { kind: 'none' }
          : input.boot.kind === 'received_now'
            ? {
                kind: 'received_now',
                amount_cents: input.boot.amountCents,
                effective_date: input.boot.effectiveDate,
              }
            : {
                kind: input.boot.kind,
                amount_cents: input.boot.amountCents,
                effective_date: input.boot.effectiveDate ?? null,
              }

      try {
        const { data, error } = await client.rpc('review_exchange', {
          p_company_id: input.companyId,
          p_exchange_date: input.exchangeDate,
          p_allocation_mode: input.allocationMode ?? 'proportional',
          p_delivered_items: deliveredPayload,
          p_received_items: receivedPayload,
          p_boot: bootPayload,
          p_has_shared_exchange_expenses: Boolean(input.hasSharedExchangeExpenses),
        })

        if (error) {
          return mapSupabaseExchangeError(
            error,
            'Não foi possível revisar a troca no servidor.',
          )
        }

        const payload = (data ?? {}) as Record<string, unknown>
        const rawDelivered = Array.isArray(payload.delivered_items) ? payload.delivered_items : []
        const rawReceived = Array.isArray(payload.received_items) ? payload.received_items : []
        const rawIssues = Array.isArray(payload.blocking_issues) ? payload.blocking_issues : []

        return {
          ok: true,
          data: {
            companyId: String(payload.company_id ?? input.companyId),
            businessDate: String(payload.business_date ?? ''),
            timezone: String(payload.timezone ?? 'America/Sao_Paulo'),
            reviewedAt: String(payload.reviewed_at ?? ''),
            canConfirm: Boolean(payload.can_confirm),
            deliveredItems: rawDelivered.map((entry) =>
              parseReviewedDeliveredItem(entry as Record<string, unknown>),
            ),
            receivedItems: rawReceived.map((entry) =>
              parseReviewedReceivedItem(entry as Record<string, unknown>),
            ),
            breakdown: parseExchangeBreakdown(
              payload.breakdown as Record<string, unknown> | null | undefined,
            ),
            blockingIssues: rawIssues.map((issue) =>
              parseScopeGuardIssue(issue as Record<string, unknown>),
            ),
          },
        }
      } catch (err) {
        return mapSupabaseExchangeError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível revisar a troca no servidor.',
        )
      }
    },

    async confirmExchange(
      input: ConfirmExchangeInput,
    ): Promise<ExchangeResult<ConfirmExchangeResult>> {
      const deliveredPayload = input.deliveredItems.map((item) => ({
        item_id: item.itemId,
        expected_version: item.expectedVersion,
        expected_origin_cost_basis_cents: item.expectedOriginCostBasisCents ?? null,
        agreed_value_cents: item.agreedValueCents,
      }))

      const receivedPayload = input.receivedItems.map((item) => ({
        sku: item.sku,
        category: item.category,
        title: item.title,
        brand: normalizeOptionalString(item.brand),
        model: normalizeOptionalString(item.model),
        serial_number: normalizeOptionalString(item.serialNumber),
        condition: item.condition,
        initial_operational_status: item.initialOperationalStatus,
        agreed_value_cents: item.agreedValueCents,
        listed_price_cents: item.listedPriceCents ?? null,
        allocated_origin_cost_cents: item.allocatedOriginCostCents ?? null,
        allocated_boot_received_cents: item.allocatedBootReceivedCents ?? null,
        notes: normalizeOptionalString(item.notes),
      }))

      const bootPayload =
        input.boot.kind === 'none'
          ? { kind: 'none' }
          : {
              kind: 'received_now',
              amount_cents: input.boot.amountCents,
              effective_date: input.boot.effectiveDate,
              payment_method: input.boot.paymentMethod ?? null,
              notes: normalizeOptionalString(input.boot.notes),
            }

      try {
        const { data, error } = await client
          .rpc('confirm_exchange', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_exchange_date: input.exchangeDate,
            p_allocation_mode: input.allocationMode,
            p_allocation_confirmed_by_user: input.allocationConfirmedByUser,
            p_delivered_items: deliveredPayload,
            p_received_items: receivedPayload,
            p_boot: bootPayload,
            p_counterparty_name: normalizeOptionalString(input.counterpartyName),
            p_counterparty_contact: normalizeOptionalString(input.counterpartyContact),
            p_evidence_summary: normalizeOptionalString(input.evidenceSummary),
            p_notes: normalizeOptionalString(input.notes),
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseExchangeError(error, 'Não foi possível confirmar a troca.')
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta incompleta do servidor ao confirmar a troca.',
          }
        }

        return {
          ok: true,
          data: parseConfirmExchangeResult(
            Boolean(row.replayed),
            String(row.execution_id),
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseExchangeError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível confirmar a troca.',
        )
      }
    },

    async checkCommandResult(
      companyId: string,
      commandType: ExchangeCommandType,
      idempotencyKey: string,
    ): Promise<ExchangeResult<ReconciledExchangeCommand>> {
      try {
        const { data, error } = await client
          .rpc('get_idempotent_command_result', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcReconcileRow[]>()

        if (error) {
          return mapSupabaseExchangeError(
            error,
            'Não foi possível verificar o resultado da tentativa anterior de troca.',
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
            data: {
              status: 'completed',
              commandType,
              result: parseConfirmExchangeResult(true, row.execution_id, row.response_payload),
            },
          }
        }

        return { ok: true, data: { status: 'not_found' } }
      } catch (err) {
        return mapSupabaseExchangeError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível verificar o resultado da tentativa anterior de troca.',
        )
      }
    },

    async abandonCommand(
      companyId: string,
      commandType: ExchangeCommandType,
      idempotencyKey: string,
    ): Promise<ExchangeResult<AbandonedExchangeCommand>> {
      try {
        const { data, error } = await client
          .rpc('abandon_idempotent_command', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcAbandonRow[]>()

        if (error) {
          return mapSupabaseExchangeError(
            error,
            'Não foi possível cancelar a tentativa anterior de troca.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcAbandonRow | undefined)
        if (!row) {
          return { ok: true, data: { outcome: 'abandoned' } }
        }

        if (row.outcome === 'completed' && row.execution_id && row.response_payload) {
          return {
            ok: true,
            data: {
              outcome: 'completed',
              commandType,
              result: parseConfirmExchangeResult(true, row.execution_id, row.response_payload),
            },
          }
        }

        return { ok: true, data: { outcome: 'abandoned' } }
      } catch (err) {
        return mapSupabaseExchangeError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível cancelar a tentativa anterior de troca.',
        )
      }
    },
  }
}
