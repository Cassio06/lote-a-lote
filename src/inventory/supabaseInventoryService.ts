import type { SupabaseClient } from '@supabase/supabase-js'
import {
  parseMoneyCents,
  parseOptionalMoneyCents,
  type AcquisitionRecord,
  type AcquisitionType,
  type InventoryItemEventRecord,
  type InventoryItemEventType,
  type InventoryItemRecord,
  type ItemCondition,
  type ItemOperationalStatus,
} from '../domain/contracts'
import type { ItemCostEntryRecord, TechnicalRecordKind } from '../domain/technicalEvents'
import {
  INVENTORY_PAGE_SIZE,
  MAX_INVENTORY_PAGE_SIZE,
  type AgeState,
  type ChangeListedPriceInput,
  type ChangeListedPriceResult,
  type CostState,
  type CycleBaseCostOrigin,
  type CycleBaseCostState,
  type DisposalAbandonment,
  type DisposalLossState,
  type DisposalReasonCode,
  type DisposalReconciliation,
  type InventoryCycleRecord,
  type InventoryDisposalRecord,
  type InventoryErrorCode,
  type InventoryExport,
  type InventoryExportItem,
  type InventoryItemDetail,
  type InventoryListItem,
  type InventoryOriginOption,
  type InventoryPage,
  type InventoryQuery,
  type InventoryResult,
  type InventoryService,
  type InventoryTotals,
  type PriceChangeAbandonment,
  type PriceChangeReconciliation,
  type RecordDisposalInput,
  type RecordDisposalResult,
  type RecordTechnicalEventInput,
  type RecordTechnicalEventResult,
  type TechnicalEventAbandonment,
  type TechnicalEventReconciliation,
} from './types'

const EVENTS_PAGE_SIZE = 500
const COST_ENTRIES_PAGE_SIZE = 500
const ORIGIN_OPTIONS_PAGE_SIZE = 500
const PRICE_CHANGE_COMMAND_TYPE = 'change_inventory_item_listed_price'
const TECHNICAL_EVENT_COMMAND_TYPE = 'record_inventory_item_technical_event'
const DISPOSAL_COMMAND_TYPE = 'record_inventory_disposal'

interface RawAcquisitionRow
  extends Omit<AcquisitionRecord, 'contracted_amount_cents' | 'direct_freight_cents'> {
  readonly contracted_amount_cents: number | string | null
  readonly direct_freight_cents?: number | string | null
}

interface RawOriginOptionRow {
  readonly id: string
  readonly title: string
  readonly acquisition_type: AcquisitionType
  readonly competence_date: string
}

export interface RawQueryInventoryRow
  extends Omit<InventoryItemRecord, 'allocated_cost_cents' | 'listed_price_cents'> {
  readonly allocated_cost_cents: number | string | null
  readonly direct_cost_cents?: number | string | null
  readonly direct_cost_entry_count?: number | string | null
  readonly total_cost_cents?: number | string | null
  readonly listed_price_cents: number | string | null
  readonly origin_title: string | null
  readonly origin_type: AcquisitionType | null
  readonly origin_competence_date: string | null
  readonly origin_contracted_amount_cents: number | string | null
  readonly cost_state: CostState
  readonly is_physical: boolean
  readonly is_available: boolean
  readonly age_state: AgeState
  readonly age_days: number | string | null
  readonly current_cycle_number?: number | string | null
  readonly cycle_entry_date?: string | null
  readonly cycle_base_cost_cents?: number | string | null
  readonly cycle_origin_sale_id?: string | null
}

interface RawInventoryCycleRow {
  readonly id: string
  readonly cycle_number: number | string
  readonly entry_date: string
  readonly origin_sale_id: string
  readonly base_cost_state: CycleBaseCostState
  readonly base_cost_cents: number | string | null
  readonly base_allocated_cost_cents: number | string | null
  readonly base_direct_cost_cents: number | string
  readonly base_direct_cost_entry_count: number | string
  readonly base_cost_origin: CycleBaseCostOrigin
  readonly previous_item_version: number | string
  readonly actor_user_id: string
  readonly recorded_at: string
}

interface RawInventoryDisposalRow {
  readonly id: string
  readonly item_id: string
  readonly cycle_number: number | string
  readonly disposal_date: string
  readonly competence_year: number | string
  readonly competence_month: number | string
  readonly reason_code: DisposalReasonCode
  readonly reason_note: string | null
  readonly previous_status: ItemOperationalStatus
  readonly cost_state: CycleBaseCostState
  readonly base_cost_cents: number | string | null
  readonly direct_cost_cents: number | string
  readonly direct_cost_entry_count: number | string
  readonly management_loss_cents: number | string | null
  readonly loss_state: DisposalLossState
  readonly event_id: string
  readonly actor_user_id: string
  readonly recorded_at: string
}

interface RawItemCostEntryRow extends Omit<ItemCostEntryRecord, 'amount_cents'> {
  readonly amount_cents: number | string
}

interface RawTotals {
  readonly total: number | string
  readonly physical: number | string
  readonly available: number | string
  readonly cost_missing: number | string
  readonly price_missing: number | string
  readonly age_unavailable: number | string
}

interface RawQueryInventoryPayload {
  readonly company_id: string
  readonly business_date: string
  readonly timezone: string
  readonly sort: string
  readonly limit: number
  readonly offset: number
  readonly filtered: RawTotals
  readonly company: RawTotals
  readonly items: readonly RawQueryInventoryRow[]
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

interface RawExportInventoryItem {
  readonly id: string
  readonly sku: string
  readonly category: string
  readonly title: string
  readonly brand: string | null
  readonly model: string | null
  readonly serial_number: string | null
  readonly condition: ItemCondition
  readonly operational_status: ItemOperationalStatus
  readonly cycle_entry_date: string | null
  readonly current_cycle_number: number | string
  readonly origin_title: string | null
  readonly origin_type: AcquisitionType | null
  readonly cycle_base_cost_cents: number | string | null
  readonly cost_state: CostState
  readonly direct_cost_cents: number | string | null
  readonly total_cost_cents: number | string | null
  readonly listed_price_cents: number | string | null
  readonly age_days: number | string | null
  readonly age_state: AgeState
}

interface RawExportInventoryPayload {
  readonly schema_version: number
  readonly status: string
  readonly company_id: string
  readonly business_date: string
  readonly timezone: string
  readonly sort: string
  readonly total: number | string
  readonly max_rows: number | string
  readonly items: readonly RawExportInventoryItem[]
}

function normalizeExportItem(row: RawExportInventoryItem): InventoryExportItem {
  return {
    id: row.id,
    sku: row.sku,
    category: row.category,
    title: row.title,
    brand: row.brand,
    model: row.model,
    serialNumber: row.serial_number,
    condition: row.condition,
    operationalStatus: row.operational_status,
    cycleEntryDate: row.cycle_entry_date,
    cycleNumber: Number(row.current_cycle_number),
    originTitle: row.origin_title,
    originType: row.origin_type,
    cycleBaseCostCents: parseOptionalMoneyCents(row.cycle_base_cost_cents),
    costState: row.cost_state,
    directCostCents: parseOptionalMoneyCents(row.direct_cost_cents),
    totalCostCents: parseOptionalMoneyCents(row.total_cost_cents),
    listedPriceCents: parseOptionalMoneyCents(row.listed_price_cents),
    ageDays: row.age_days === null || row.age_days === undefined ? null : Number(row.age_days),
    ageState: row.age_state,
  }
}

interface SupabaseErrorLike {
  readonly code?: string
  readonly message?: string
  readonly details?: string
}

function normalizeAcquisitionRow(row: RawAcquisitionRow): AcquisitionRecord {
  return {
    id: row.id,
    company_id: row.company_id,
    acquisition_type: row.acquisition_type,
    title: row.title,
    status: row.status,
    competence_date: row.competence_date,
    currency_code: row.currency_code,
    contracted_amount_cents: parseOptionalMoneyCents(row.contracted_amount_cents),
    direct_freight_cents: parseOptionalMoneyCents(row.direct_freight_cents),
    freight_mode: row.freight_mode ?? 'not_declared',
    cost_allocation_method: row.cost_allocation_method ?? null,
    cost_allocated_at: row.cost_allocated_at ?? null,
    notes: row.notes,
    source_system: row.source_system,
    recorded_by_source: row.recorded_by_source,
    created_by: row.created_by,
    recorded_at: row.recorded_at,
    updated_at: row.updated_at,
  }
}

function normalizeTotals(raw: RawTotals | undefined): InventoryTotals {
  return {
    total: Number(raw?.total ?? 0),
    physical: Number(raw?.physical ?? 0),
    available: Number(raw?.available ?? 0),
    costMissing: Number(raw?.cost_missing ?? 0),
    priceMissing: Number(raw?.price_missing ?? 0),
    ageUnavailable: Number(raw?.age_unavailable ?? 0),
  }
}

export function normalizeInventoryListItem(row: RawQueryInventoryRow): InventoryListItem {
  const item: InventoryItemRecord = {
    id: row.id,
    company_id: row.company_id,
    origin_acquisition_id: row.origin_acquisition_id,
    ...(row.origin_exchange_id !== undefined
      ? { origin_exchange_id: row.origin_exchange_id }
      : {}),
    ...(row.chain_depth !== undefined ? { chain_depth: Number(row.chain_depth) } : {}),
    sku: row.sku,
    category: row.category,
    title: row.title,
    brand: row.brand,
    model: row.model,
    serial_number: row.serial_number,
    condition: row.condition,
    operational_status: row.operational_status,
    entry_date: row.entry_date,
    currency_code: row.currency_code,
    allocated_cost_cents: parseOptionalMoneyCents(row.allocated_cost_cents),
    listed_price_cents: parseOptionalMoneyCents(row.listed_price_cents),
    notes: row.notes,
    recorded_by_source: row.recorded_by_source,
    created_by: row.created_by,
    recorded_at: row.recorded_at,
    updated_at: row.updated_at,
    version: Number(row.version),
  }

  const origin =
    row.origin_acquisition_id && row.origin_title && row.origin_type && row.origin_competence_date
      ? {
          acquisitionId: row.origin_acquisition_id,
          title: row.origin_title,
          acquisitionType: row.origin_type,
          competenceDate: row.origin_competence_date,
          contractedAmountCents: parseOptionalMoneyCents(row.origin_contracted_amount_cents),
        }
      : null

  const directCostCents = parseOptionalMoneyCents(row.direct_cost_cents)
  const directCostEntryCount = Number(row.direct_cost_entry_count ?? 0)
  const totalCostCents =
    row.total_cost_cents !== undefined
      ? parseOptionalMoneyCents(row.total_cost_cents)
      : item.allocated_cost_cents

  const cycleFields =
    row.current_cycle_number !== undefined && row.current_cycle_number !== null
      ? {
          cycleNumber: Number(row.current_cycle_number),
          cycleEntryDate: row.cycle_entry_date ?? null,
          cycleBaseCostCents: parseOptionalMoneyCents(row.cycle_base_cost_cents),
          cycleOriginSaleId: row.cycle_origin_sale_id ?? null,
        }
      : {}

  return {
    item,
    origin,
    costState: row.cost_state,
    directCostCents,
    directCostEntryCount,
    totalCostCents,
    ...cycleFields,
    isPhysical: Boolean(row.is_physical),
    isAvailable: Boolean(row.is_available),
    ageState: row.age_state,
    ageDays: row.age_days === null || row.age_days === undefined ? null : Number(row.age_days),
  }
}

function normalizeCostEntryRow(row: RawItemCostEntryRow): ItemCostEntryRecord {
  return {
    ...row,
    amount_cents: parseMoneyCents(row.amount_cents),
  }
}

function normalizeCycleRow(row: RawInventoryCycleRow): InventoryCycleRecord {
  return {
    id: row.id,
    cycleNumber: Number(row.cycle_number),
    entryDate: row.entry_date,
    originSaleId: row.origin_sale_id,
    baseCostState: row.base_cost_state,
    baseCostCents: parseOptionalMoneyCents(row.base_cost_cents),
    baseAllocatedCostCents: parseOptionalMoneyCents(row.base_allocated_cost_cents),
    baseDirectCostCents: parseMoneyCents(row.base_direct_cost_cents),
    baseDirectCostEntryCount: Number(row.base_direct_cost_entry_count),
    baseCostOrigin: row.base_cost_origin,
    previousItemVersion: Number(row.previous_item_version),
    actorUserId: row.actor_user_id,
    recordedAt: row.recorded_at,
  }
}

function normalizeDisposalRow(row: RawInventoryDisposalRow): InventoryDisposalRecord {
  return {
    id: row.id,
    itemId: row.item_id,
    cycleNumber: Number(row.cycle_number),
    disposalDate: row.disposal_date,
    competenceYear: Number(row.competence_year),
    competenceMonth: Number(row.competence_month),
    reasonCode: row.reason_code,
    reasonNote: row.reason_note,
    previousStatus: row.previous_status,
    costState: row.cost_state,
    baseCostCents: parseOptionalMoneyCents(row.base_cost_cents),
    directCostCents: parseMoneyCents(row.direct_cost_cents),
    directCostEntryCount: Number(row.direct_cost_entry_count),
    managementLossCents: parseOptionalMoneyCents(row.management_loss_cents),
    lossState: row.loss_state,
    cashMovementCents: 0,
    eventId: row.event_id,
    actorUserId: row.actor_user_id,
    recordedAt: row.recorded_at,
  }
}

function parseDisposalPayload(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): RecordDisposalResult {
  return {
    replayed,
    executionId,
    itemId: String(payload.item_id),
    sku: String(payload.sku),
    cycleNumber: Number(payload.cycle_number),
    eventId: String(payload.event_id),
    disposalId: String(payload.disposal_id),
    disposalDate: String(payload.disposal_date),
    competenceYear: Number(payload.competence_year),
    competenceMonth: Number(payload.competence_month),
    reasonCode: payload.reason_code as DisposalReasonCode,
    reasonNote: payload.reason_note ? String(payload.reason_note) : null,
    previousStatus: payload.previous_status as ItemOperationalStatus,
    newStatus: 'discarded',
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    costState: payload.cost_state as CycleBaseCostState,
    baseCostCents: parseOptionalMoneyCents(payload.base_cost_cents as number | string | null | undefined),
    directCostCents: parseMoneyCents(payload.direct_cost_cents as number | string),
    directCostEntryCount: Number(payload.direct_cost_entry_count),
    managementLossCents: parseOptionalMoneyCents(
      payload.management_loss_cents as number | string | null | undefined,
    ),
    lossState: payload.loss_state as DisposalLossState,
    cashMovementCents: 0,
    recordedAt: String(payload.recorded_at),
  }
}

function parseTechnicalEventPayload(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): RecordTechnicalEventResult {
  return {
    replayed,
    executionId,
    itemId: String(payload.item_id),
    sku: String(payload.sku),
    recordKind: payload.record_kind as TechnicalRecordKind,
    eventType: payload.event_type as InventoryItemEventType,
    eventId: String(payload.event_id),
    costEntryId: payload.cost_entry_id ? String(payload.cost_entry_id) : null,
    directCostCents: parseOptionalMoneyCents(
      payload.direct_cost_cents as number | string | null | undefined,
    ),
    allocatedCostCents: parseOptionalMoneyCents(
      payload.allocated_cost_cents as number | string | null | undefined,
    ),
    directCostTotalCents: parseOptionalMoneyCents(
      payload.direct_cost_total_cents as number | string | null | undefined,
    ),
    totalCostCents: parseOptionalMoneyCents(
      payload.total_cost_cents as number | string | null | undefined,
    ),
    ...(payload.cycle_number !== undefined && payload.cycle_number !== null
      ? {
          cycleNumber: Number(payload.cycle_number),
          cycleBaseCostCents: parseOptionalMoneyCents(
            payload.cycle_base_cost_cents as number | string | null | undefined,
          ),
        }
      : {}),
    previousStatus: payload.previous_status as ItemOperationalStatus,
    newStatus: payload.new_status as ItemOperationalStatus,
    previousCondition: payload.previous_condition as ItemCondition,
    newCondition: payload.new_condition as ItemCondition,
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    businessDate: String(payload.business_date),
    recordedAt: String(payload.recorded_at),
  }
}

function parseChangePricePayload(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): ChangeListedPriceResult {
  return {
    replayed,
    executionId,
    itemId: String(payload.item_id),
    sku: String(payload.sku),
    previousListedPriceCents: parseOptionalMoneyCents(
      payload.previous_listed_price_cents as number | string | null | undefined,
    ),
    listedPriceCents: parseMoneyCents(payload.listed_price_cents as number | string),
    previousVersion: Number(payload.previous_version),
    version: Number(payload.version),
    eventId: String(payload.event_id),
    businessDate: String(payload.business_date),
    recordedAt: String(payload.recorded_at),
  }
}

function extractCurrentVersion(details?: string): number | undefined {
  if (!details) {
    return undefined
  }
  const match = /current_version=(\d+)/.exec(details)
  if (!match) {
    return undefined
  }
  const parsed = Number(match[1])
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

function mapSupabaseInventoryError(
  error: SupabaseErrorLike,
  fallbackMessage: string,
): {
  readonly ok: false
  readonly code: InventoryErrorCode
  readonly message: string
  readonly currentVersion?: number
} {
  const code = (error.code ?? '').toUpperCase()
  const message = (error.message ?? '').toLowerCase()

  if (
    code === 'PGRST301' ||
    code === 'PGRST302' ||
    code === 'PGRST303' ||
    message.includes('jwt expired') ||
    message.includes('invalid jwt')
  ) {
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
          ? `Esta unidade foi atualizada em outra operação (versão atual ${currentVersion}). Recarregue os dados antes de confirmar outra mudança.`
          : 'Esta unidade foi atualizada em outra operação. Recarregue os dados antes de confirmar outra mudança.',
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
        'Esta confirmação já foi registrada com dados diferentes. Atualize a tela antes de tentar novamente.',
    }
  }

  if (code === '42501') {
    return {
      ok: false,
      code: 'forbidden',
      message: 'Sua conta não tem permissão ativa para consultar ou alterar dados desta empresa.',
    }
  }

  if (code === '23503') {
    return {
      ok: false,
      code: 'not_found',
      message: 'Unidade não encontrada na empresa autorizada.',
    }
  }

  if (code === '22023' || code === '22000') {
    if (message.includes('inventory status transition not permitted')) {
      return { ok: false, code: 'status_locked', message: 'Essa mudança não é permitida para a situação atual da unidade.' }
    }
    if (message.includes('inventory status reason required')) {
      return { ok: false, code: 'validation', message: 'Informe o motivo da retirada ou do estorno.' }
    }
    if (message.includes('business_date cannot precede the latest status change')) {
      return { ok: false, code: 'validation', message: 'A data deve ser igual ou posterior à entrada no ciclo e à última mudança de situação.' }
    }
    if (message.includes('listed price cannot be changed for a unit with status')) {
      return {
        ok: false,
        code: 'status_locked',
        message:
          'Não é permitido alterar o preço anunciado de uma unidade já vendida, trocada ou descartada.',
      }
    }
    if (message.includes('technical workflow is not permitted for unit in status')) {
      return {
        ok: false,
        code: 'status_locked',
        message:
          'Inspeção, avaria e manutenção pré-venda não são permitidas para unidade reservada, vendida, trocada ou descartada.',
      }
    }
    if (message.includes('disposal is not permitted for unit in status')) {
      return {
        ok: false,
        code: 'status_locked',
        message:
          'Só é possível descartar uma unidade em posse da empresa e sem reserva ativa. Unidades vendidas, trocadas ou já descartadas ficam fora do descarte.',
      }
    }
    if (message.includes('returned unit requires an explicit approved evaluation')) {
      return {
        ok: false,
        code: 'evaluation_required',
        message:
          'Uma unidade devolvida só fica disponível após uma avaliação aprovada. Registre a inspeção ou a conclusão da manutenção com resultado aprovado.',
      }
    }
    if (
      message.includes('disposal_date cannot precede') ||
      message.includes('disposal_date cannot be before')
    ) {
      return {
        ok: false,
        code: 'validation',
        message:
          'A data do descarte não pode estar no futuro, ser anterior a 01/01/1970 nem anterior à entrada do ciclo atual da unidade.',
      }
    }
    if (message.includes('reason_note is required') || message.includes('invalid reason_code')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Informe um motivo válido e, em "Outro motivo", descreva o que aconteceu.',
      }
    }
    if (message.includes('unit is already in_maintenance')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Esta unidade já está em manutenção. Conclua a manutenção ou registre uma inspeção/avaria.',
      }
    }
    if (message.includes('business_date cannot be before')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A data de negócio não pode ser futura nem anterior a 01/01/1970.',
      }
    }
    if (message.includes('accumulated unit cost exceeds safe integer range')) {
      return {
        ok: false,
        code: 'validation',
        message:
          'A soma do custo atribuído com os custos diretos pré-venda ultrapassa o limite numérico seguro suportado.',
      }
    }
    if (
      message.includes('defect_reported requires') ||
      message.includes('defect_update requires') ||
      message.includes('reclassified defect requires')
    ) {
      return {
        ok: false,
        code: 'validation',
        message:
          'Informe categoria, gravidade, descrição e ação obrigatórias válidas para o registro ou atualização da avaria.',
      }
    }
    if (message.includes('new listed price must differ')) {
      return {
        ok: false,
        code: 'unchanged_price',
        message: 'O novo preço informado é igual ao preço anunciado atual.',
      }
    }
    return {
      ok: false,
      code: 'validation',
      message: 'Os parâmetros informados não passaram na validação do servidor. Revise e tente novamente.',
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
        'A resposta do servidor foi perdida, mas a alteração de preço pode já ter sido gravada no banco. Verifique o resultado ou reenvie a mesma confirmação antes de editar.',
    }
  }

  return {
    ok: false,
    code: 'unknown',
    message: fallbackMessage,
  }
}

export function createSupabaseInventoryService(
  client: SupabaseClient,
  pageSize = INVENTORY_PAGE_SIZE,
): InventoryService {
  const effectivePageSize = Math.min(Math.max(1, Math.trunc(pageSize)), MAX_INVENTORY_PAGE_SIZE)

  async function fetchAllItemEvents(
    companyId: string,
    itemId: string,
  ): Promise<InventoryResult<readonly InventoryItemEventRecord[]>> {
    const collected: InventoryItemEventRecord[] = []
    let offset = 0

    for (;;) {
      const { data, error } = await client
        .from('inventory_item_events')
        .select(
          'id, company_id, item_id, acquisition_id, event_type, previous_status, new_status, business_date, recorded_at, actor_user_id, actor_source, command_execution_id, summary, details, cycle_number',
        )
        .eq('company_id', companyId)
        .eq('item_id', itemId)
        .order('recorded_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + EVENTS_PAGE_SIZE - 1)
        .returns<InventoryItemEventRecord[]>()

      if (error) {
        return mapSupabaseInventoryError(
          error,
          'Não foi possível carregar o histórico de eventos desta unidade.',
        )
      }

      const batch = data ?? []
      collected.push(...batch)
      if (batch.length < EVENTS_PAGE_SIZE) {
        break
      }
      offset += EVENTS_PAGE_SIZE
    }

    return { ok: true, data: collected }
  }

  async function fetchAllItemCostEntries(
    companyId: string,
    itemId: string,
  ): Promise<InventoryResult<readonly ItemCostEntryRecord[]>> {
    const collected: ItemCostEntryRecord[] = []
    let offset = 0

    for (;;) {
      const { data, error } = await client
        .from('item_cost_entries')
        .select(
          'id, company_id, item_id, source_event_id, cost_origin, currency_code, amount_cents, business_date, description, actor_user_id, actor_source, command_execution_id, recorded_at, cycle_number',
        )
        .eq('company_id', companyId)
        .eq('item_id', itemId)
        .order('business_date', { ascending: false })
        .order('recorded_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + COST_ENTRIES_PAGE_SIZE - 1)
        .returns<RawItemCostEntryRow[]>()

      if (error) {
        return mapSupabaseInventoryError(
          error,
          'Não foi possível carregar os custos diretos pré-venda desta unidade.',
        )
      }

      const batch = (data ?? []).map(normalizeCostEntryRow)
      collected.push(...batch)
      if (batch.length < COST_ENTRIES_PAGE_SIZE) {
        break
      }
      offset += COST_ENTRIES_PAGE_SIZE
    }

    return { ok: true, data: collected }
  }

  async function fetchItemCycles(
    companyId: string,
    itemId: string,
  ): Promise<InventoryResult<readonly InventoryCycleRecord[]>> {
    const { data, error } = await client
      .from('inventory_item_cycles')
      .select(
        'id, cycle_number, entry_date, origin_sale_id, base_cost_state, base_cost_cents, base_allocated_cost_cents, base_direct_cost_cents, base_direct_cost_entry_count, base_cost_origin, previous_item_version, actor_user_id, recorded_at',
      )
      .eq('company_id', companyId)
      .eq('item_id', itemId)
      .order('cycle_number', { ascending: false })
      .returns<RawInventoryCycleRow[]>()

    if (error) {
      return mapSupabaseInventoryError(
        error,
        'Não foi possível carregar os ciclos desta unidade.',
      )
    }
    return { ok: true, data: (data ?? []).map(normalizeCycleRow) }
  }

  async function fetchItemDisposal(
    companyId: string,
    itemId: string,
  ): Promise<InventoryResult<InventoryDisposalRecord | null>> {
    const { data, error } = await client
      .from('inventory_item_disposals')
      .select(
        'id, item_id, cycle_number, disposal_date, competence_year, competence_month, reason_code, reason_note, previous_status, cost_state, base_cost_cents, direct_cost_cents, direct_cost_entry_count, management_loss_cents, loss_state, event_id, actor_user_id, recorded_at',
      )
      .eq('company_id', companyId)
      .eq('item_id', itemId)
      .order('cycle_number', { ascending: false })
      .limit(1)
      .returns<RawInventoryDisposalRow[]>()

    if (error) {
      return mapSupabaseInventoryError(
        error,
        'Não foi possível carregar o descarte desta unidade.',
      )
    }
    const row = data?.[0]
    return { ok: true, data: row ? normalizeDisposalRow(row) : null }
  }

  return {
    async queryInventory(
      companyId: string,
      query: InventoryQuery,
      limitOverride?: number,
    ): Promise<InventoryResult<InventoryPage>> {
      try {
        const requestLimit =
          limitOverride !== undefined
            ? Math.min(Math.max(1, Math.trunc(limitOverride)), MAX_INVENTORY_PAGE_SIZE)
            : effectivePageSize
        const page = Math.max(0, Math.trunc(query.page))
        const offset = page * requestLimit
        const originAcquisitionId =
          query.origin !== 'all' && query.origin !== 'none' ? query.origin : null
        const originMissing = query.origin === 'none'
        const category = query.category?.trim()

        const { data, error } = await client.rpc(category ? 'query_company_inventory_by_category' : 'query_company_inventory', {
          p_company_id: companyId,
          ...(category ? { p_category: category } : {}),
          p_search: query.search.trim() || null,
          p_origin_acquisition_id: originAcquisitionId,
          p_origin_missing: originMissing,
          p_condition: query.condition === 'all' ? null : query.condition,
          p_status: query.status === 'all' ? null : query.status,
          p_age_mode: query.ageMode,
          p_age_min_days: query.ageMode === 'range' ? query.ageMinDays : null,
          p_age_max_days: query.ageMode === 'range' ? query.ageMaxDays : null,
          p_price_mode: query.priceMode,
          p_price_min_cents: query.priceMode === 'range' ? query.priceMinCents : null,
          p_price_max_cents: query.priceMode === 'range' ? query.priceMaxCents : null,
          p_sort: query.sort,
          p_item_id: null,
          p_limit: requestLimit,
          p_offset: offset,
        })

        if (error) {
          return mapSupabaseInventoryError(
            error,
            'Não foi possível consultar o estoque desta empresa.',
          )
        }

        const payload = data as RawQueryInventoryPayload | null
        if (!payload || typeof payload !== 'object') {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta incompleta ao consultar o estoque.',
          }
        }

        const filtered = normalizeTotals(payload.filtered)
        const company = normalizeTotals(payload.company)
        const items = Array.isArray(payload.items)
          ? payload.items.map(normalizeInventoryListItem)
          : []
        const pageCount = filtered.total > 0 ? Math.ceil(filtered.total / requestLimit) : 0

        return {
          ok: true,
          data: {
            items,
            filtered,
            company,
            businessDate: String(payload.business_date),
            timezone: String(payload.timezone),
            limit: requestLimit,
            offset,
            page,
            pageCount,
          },
        }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível consultar o estoque desta empresa.',
        )
      }
    },

    async exportInventory(
      companyId: string,
      query: InventoryQuery,
    ): Promise<InventoryResult<InventoryExport>> {
      const failure = 'Não foi possível exportar o estoque desta empresa.'
      try {
        const originAcquisitionId =
          query.origin !== 'all' && query.origin !== 'none' ? query.origin : null
        const { data, error } = await client.rpc('export_company_inventory', {
          p_company_id: companyId,
          p_category: query.category?.trim() || null,
          p_search: query.search.trim() || null,
          p_origin_acquisition_id: originAcquisitionId,
          p_origin_missing: query.origin === 'none',
          p_condition: query.condition === 'all' ? null : query.condition,
          p_status: query.status === 'all' ? null : query.status,
          p_age_mode: query.ageMode,
          p_age_min_days: query.ageMode === 'range' ? query.ageMinDays : null,
          p_age_max_days: query.ageMode === 'range' ? query.ageMaxDays : null,
          p_price_mode: query.priceMode,
          p_price_min_cents: query.priceMode === 'range' ? query.priceMinCents : null,
          p_price_max_cents: query.priceMode === 'range' ? query.priceMaxCents : null,
          p_sort: query.sort,
        })
        if (error) {
          return mapSupabaseInventoryError(error, failure)
        }
        const payload = data as RawExportInventoryPayload | null
        if (
          !payload ||
          typeof payload !== 'object' ||
          (payload.status !== 'ok' && payload.status !== 'too_large') ||
          payload.schema_version !== 2 ||
          payload.company_id !== companyId ||
          !Array.isArray(payload.items) ||
          payload.items.some((item) => item.cycle_base_cost_cents === undefined)
        ) {
          return { ok: false, code: 'unknown', message: failure }
        }
        return {
          ok: true,
          data: {
            status: payload.status,
            companyId: String(payload.company_id),
            businessDate: String(payload.business_date),
            timezone: String(payload.timezone),
            sort: String(payload.sort),
            total: Number(payload.total),
            maxRows: Number(payload.max_rows),
            items: payload.items.map(normalizeExportItem),
          },
        }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          failure,
        )
      }
    },

    async listOriginOptions(
      companyId: string,
    ): Promise<InventoryResult<readonly InventoryOriginOption[]>> {
      try {
        const collected: InventoryOriginOption[] = []
        let offset = 0

        for (;;) {
          const { data, error } = await client
            .from('acquisitions')
            .select('id, title, acquisition_type, competence_date')
            .eq('company_id', companyId)
            .order('competence_date', { ascending: false })
            .order('id', { ascending: false })
            .range(offset, offset + ORIGIN_OPTIONS_PAGE_SIZE - 1)
            .returns<RawOriginOptionRow[]>()

          if (error) {
            return mapSupabaseInventoryError(
              error,
              'Não foi possível carregar as origens de aquisição para o filtro.',
            )
          }

          const batch = (data ?? []).map((row) => ({
            id: row.id,
            title: row.title,
            acquisitionType: row.acquisition_type,
            competenceDate: row.competence_date,
          }))
          collected.push(...batch)
          if (batch.length < ORIGIN_OPTIONS_PAGE_SIZE) {
            break
          }
          offset += ORIGIN_OPTIONS_PAGE_SIZE
        }

        return { ok: true, data: collected }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar as origens de aquisição para o filtro.',
        )
      }
    },

    async getItemDetail(
      companyId: string,
      itemId: string,
    ): Promise<InventoryResult<InventoryItemDetail>> {
      try {
        const [queryRes, eventsRes, costEntriesRes, cyclesRes, disposalRes] = await Promise.all([
          client.rpc('query_company_inventory', {
            p_company_id: companyId,
            p_item_id: itemId,
            p_limit: 1,
            p_offset: 0,
          }),
          fetchAllItemEvents(companyId, itemId),
          fetchAllItemCostEntries(companyId, itemId),
          fetchItemCycles(companyId, itemId),
          fetchItemDisposal(companyId, itemId),
        ])

        if (queryRes.error) {
          return mapSupabaseInventoryError(
            queryRes.error,
            'Não foi possível carregar o detalhe desta unidade.',
          )
        }

        const payload = queryRes.data as RawQueryInventoryPayload | null
        const rawRow = Array.isArray(payload?.items) ? payload.items[0] : undefined
        if (!payload || !rawRow) {
          return {
            ok: false,
            code: 'not_found',
            message: 'Unidade não encontrada nesta empresa.',
          }
        }

        if (!eventsRes.ok) {
          return eventsRes
        }

        if (!costEntriesRes.ok) {
          return costEntriesRes
        }

        if (!cyclesRes.ok) {
          return cyclesRes
        }

        if (!disposalRes.ok) {
          return disposalRes
        }

        const row = normalizeInventoryListItem(rawRow)
        let origin: AcquisitionRecord | null = null

        if (row.item.origin_acquisition_id) {
          const { data: acqRows, error: acqError } = await client
            .from('acquisitions')
            .select(
              'id, company_id, acquisition_type, title, status, competence_date, currency_code, contracted_amount_cents, direct_freight_cents, freight_mode, cost_allocation_method, cost_allocated_at, notes, source_system, recorded_by_source, created_by, recorded_at, updated_at',
            )
            .eq('company_id', companyId)
            .eq('id', row.item.origin_acquisition_id)
            .limit(1)
            .returns<RawAcquisitionRow[]>()

          if (acqError) {
            return mapSupabaseInventoryError(
              acqError,
              'Não foi possível carregar os dados da aquisição de origem.',
            )
          }

          if (acqRows?.[0]) {
            origin = normalizeAcquisitionRow(acqRows[0])
          }
        }

        return {
          ok: true,
          data: {
            row,
            origin,
            events: eventsRes.data,
            costEntries: costEntriesRes.data,
            cycles: cyclesRes.data,
            disposal: disposalRes.data,
            businessDate: String(payload.business_date),
            timezone: String(payload.timezone),
          },
        }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar o detalhe desta unidade.',
        )
      }
    },

    async changeListedPrice(
      input: ChangeListedPriceInput,
    ): Promise<InventoryResult<ChangeListedPriceResult>> {
      try {
        const { data, error } = await client
          .rpc('change_inventory_item_listed_price', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_item_id: input.itemId,
            p_expected_version: input.expectedVersion,
            p_new_listed_price_cents: input.newListedPriceCents,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseInventoryError(
            error,
            'A resposta do servidor não pôde ser confirmada ao alterar o preço anunciado. Verifique o resultado ou reenvie a mesma confirmação antes de editar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao alterar o preço anunciado. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
          }
        }

        return {
          ok: true,
          data: parseChangePricePayload(Boolean(row.replayed), row.execution_id, row.response_payload),
        }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao alterar o preço anunciado. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
        )
      }
    },

    async checkPriceChange(
      companyId: string,
      idempotencyKey: string,
    ): Promise<InventoryResult<PriceChangeReconciliation>> {
      try {
        const { data, error } = await client
          .rpc('get_idempotent_command_result', {
            p_company_id: companyId,
            p_command_type: PRICE_CHANGE_COMMAND_TYPE,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcReconcileRow[]>()

        if (error) {
          return mapSupabaseInventoryError(
            error,
            'Não foi possível verificar se a alteração de preço anterior foi gravada no banco.',
          )
        }

        const row = Array.isArray(data)
          ? data[0]
          : (data as unknown as RpcReconcileRow | undefined)

        if (!row || row.command_status === 'not_found') {
          return { ok: true, data: { status: 'not_found' } }
        }
        if (row.command_status === 'in_progress') {
          return { ok: true, data: { status: 'in_progress' } }
        }
        if (row.command_status === 'abandoned') {
          return { ok: true, data: { status: 'abandoned' } }
        }
        if (!row.found || !row.execution_id || !row.response_payload) {
          return { ok: true, data: { status: 'not_found' } }
        }

        return {
          ok: true,
          data: {
            status: 'completed',
            result: parseChangePricePayload(true, row.execution_id, row.response_payload),
          },
        }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível verificar se a alteração de preço anterior foi gravada no banco.',
        )
      }
    },

    async abandonPriceChange(
      companyId: string,
      idempotencyKey: string,
    ): Promise<InventoryResult<PriceChangeAbandonment>> {
      try {
        const { data, error } = await client
          .rpc('abandon_idempotent_command', {
            p_company_id: companyId,
            p_command_type: PRICE_CHANGE_COMMAND_TYPE,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcAbandonRow[]>()

        if (error) {
          return mapSupabaseInventoryError(
            error,
            'Não foi possível cancelar a tentativa anterior no servidor. A trava foi mantida para evitar duplicação.',
          )
        }

        const row = Array.isArray(data)
          ? data[0]
          : (data as unknown as RpcAbandonRow | undefined)

        if (!row) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao cancelar a tentativa anterior. A trava foi mantida para evitar duplicação.',
          }
        }

        if (row.outcome === 'completed' && row.execution_id && row.response_payload) {
          return {
            ok: true,
            data: {
              outcome: 'completed',
              result: parseChangePricePayload(true, row.execution_id, row.response_payload),
            },
          }
        }

        return { ok: true, data: { outcome: 'abandoned' } }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível cancelar a tentativa anterior no servidor. A trava foi mantida para evitar duplicação.',
        )
      }
    },

    async recordTechnicalEvent(
      input: RecordTechnicalEventInput,
    ): Promise<InventoryResult<RecordTechnicalEventResult>> {
      try {
        const { data, error } = await client
          .rpc('record_inventory_item_technical_event', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_item_id: input.itemId,
            p_expected_version: input.expectedVersion,
            p_record_kind: input.recordKind,
            p_business_date: input.businessDate,
            p_summary: input.summary,
            p_target_status: input.targetStatus ?? null,
            p_new_condition: input.newCondition ?? null,
            p_related_event_id: input.relatedEventId ?? null,
            p_direct_cost_cents: input.directCostCents ?? null,
            p_cost_description: input.costDescription ?? null,
            p_details: input.details ?? {},
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseInventoryError(
            error,
            'A resposta do servidor não pôde ser confirmada ao registrar o evento técnico. Verifique o resultado ou reenvie a mesma confirmação antes de editar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao registrar evento técnico. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
          }
        }

        return {
          ok: true,
          data: parseTechnicalEventPayload(Boolean(row.replayed), row.execution_id, row.response_payload),
        }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao registrar o evento técnico. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
        )
      }
    },

    async checkTechnicalEvent(
      companyId: string,
      idempotencyKey: string,
    ): Promise<InventoryResult<TechnicalEventReconciliation>> {
      try {
        const { data, error } = await client
          .rpc('get_idempotent_command_result', {
            p_company_id: companyId,
            p_command_type: TECHNICAL_EVENT_COMMAND_TYPE,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcReconcileRow[]>()

        if (error) {
          return mapSupabaseInventoryError(
            error,
            'Não foi possível verificar se o registro técnico anterior foi gravado no banco.',
          )
        }

        const row = Array.isArray(data)
          ? data[0]
          : (data as unknown as RpcReconcileRow | undefined)

        if (!row || row.command_status === 'not_found') {
          return { ok: true, data: { status: 'not_found' } }
        }
        if (row.command_status === 'in_progress') {
          return { ok: true, data: { status: 'in_progress' } }
        }
        if (row.command_status === 'abandoned') {
          return { ok: true, data: { status: 'abandoned' } }
        }
        if (!row.found || !row.execution_id || !row.response_payload) {
          return { ok: true, data: { status: 'not_found' } }
        }

        return {
          ok: true,
          data: {
            status: 'completed',
            result: parseTechnicalEventPayload(true, row.execution_id, row.response_payload),
          },
        }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível verificar se o registro técnico anterior foi gravado no banco.',
        )
      }
    },

    async abandonTechnicalEvent(
      companyId: string,
      idempotencyKey: string,
    ): Promise<InventoryResult<TechnicalEventAbandonment>> {
      try {
        const { data, error } = await client
          .rpc('abandon_idempotent_command', {
            p_company_id: companyId,
            p_command_type: TECHNICAL_EVENT_COMMAND_TYPE,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcAbandonRow[]>()

        if (error) {
          return mapSupabaseInventoryError(
            error,
            'Não foi possível cancelar o registro técnico anterior no servidor. A trava foi mantida para evitar duplicação.',
          )
        }

        const row = Array.isArray(data)
          ? data[0]
          : (data as unknown as RpcAbandonRow | undefined)

        if (!row) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao cancelar a tentativa anterior. A trava foi mantida para evitar duplicação.',
          }
        }

        if (row.outcome === 'completed' && row.execution_id && row.response_payload) {
          return {
            ok: true,
            data: {
              outcome: 'completed',
              result: parseTechnicalEventPayload(true, row.execution_id, row.response_payload),
            },
          }
        }

        return { ok: true, data: { outcome: 'abandoned' } }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível cancelar o registro técnico anterior no servidor. A trava foi mantida para evitar duplicação.',
        )
      }
    },

    async changeInventoryStatus(input) {
      const fallback = 'Não foi possível confirmar a mudança. Reenvie a mesma tentativa para recuperar o resultado.'
      try {
        const { data, error } = await client.rpc('change_inventory_status', {
          p_company_id: input.companyId,
          p_idempotency_key: input.idempotencyKey,
          p_item_id: input.itemId,
          p_expected_version: input.expectedVersion,
          p_target_status: input.targetStatus,
          p_business_date: input.businessDate,
          p_reason: input.reason,
        })
        if (error) return mapSupabaseInventoryError(error, fallback)
        if (data?.itemId === input.itemId && data.status === input.targetStatus &&
          data.version === input.expectedVersion + 1) return { ok: true, data: null }
        return { ok: false, code: 'unknown', message: fallback }
      } catch {
        return { ok: false, code: 'network', message: fallback }
      }
    },

    async recordDisposal(
      input: RecordDisposalInput,
    ): Promise<InventoryResult<RecordDisposalResult>> {
      try {
        const { data, error } = await client
          .rpc('record_inventory_disposal', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_item_id: input.itemId,
            p_expected_version: input.expectedVersion,
            p_disposal_date: input.disposalDate,
            p_reason_code: input.reasonCode,
            p_reason_note: input.reasonNote ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseInventoryError(
            error,
            'A resposta do servidor não pôde ser confirmada ao registrar o descarte. Verifique o resultado ou reenvie a mesma confirmação antes de editar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao registrar o descarte. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
          }
        }

        return {
          ok: true,
          data: parseDisposalPayload(Boolean(row.replayed), row.execution_id, row.response_payload),
        }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao registrar o descarte. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
        )
      }
    },

    async checkDisposal(
      companyId: string,
      idempotencyKey: string,
    ): Promise<InventoryResult<DisposalReconciliation>> {
      try {
        const { data, error } = await client
          .rpc('get_idempotent_command_result', {
            p_company_id: companyId,
            p_command_type: DISPOSAL_COMMAND_TYPE,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcReconcileRow[]>()

        if (error) {
          return mapSupabaseInventoryError(
            error,
            'Não foi possível verificar se o descarte anterior foi gravado no banco.',
          )
        }

        const row = Array.isArray(data)
          ? data[0]
          : (data as unknown as RpcReconcileRow | undefined)

        if (!row || row.command_status === 'not_found') {
          return { ok: true, data: { status: 'not_found' } }
        }
        if (row.command_status === 'in_progress') {
          return { ok: true, data: { status: 'in_progress' } }
        }
        if (row.command_status === 'abandoned') {
          return { ok: true, data: { status: 'abandoned' } }
        }
        if (!row.found || !row.execution_id || !row.response_payload) {
          return { ok: true, data: { status: 'not_found' } }
        }

        return {
          ok: true,
          data: {
            status: 'completed',
            result: parseDisposalPayload(true, row.execution_id, row.response_payload),
          },
        }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível verificar se o descarte anterior foi gravado no banco.',
        )
      }
    },

    async abandonDisposal(
      companyId: string,
      idempotencyKey: string,
    ): Promise<InventoryResult<DisposalAbandonment>> {
      try {
        const { data, error } = await client
          .rpc('abandon_idempotent_command', {
            p_company_id: companyId,
            p_command_type: DISPOSAL_COMMAND_TYPE,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcAbandonRow[]>()

        if (error) {
          return mapSupabaseInventoryError(
            error,
            'Não foi possível cancelar o descarte anterior no servidor. A trava foi mantida para evitar duplicação.',
          )
        }

        const row = Array.isArray(data)
          ? data[0]
          : (data as unknown as RpcAbandonRow | undefined)

        if (!row) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao cancelar a tentativa anterior. A trava foi mantida para evitar duplicação.',
          }
        }

        if (row.outcome === 'completed' && row.execution_id && row.response_payload) {
          return {
            ok: true,
            data: {
              outcome: 'completed',
              result: parseDisposalPayload(true, row.execution_id, row.response_payload),
            },
          }
        }

        return { ok: true, data: { outcome: 'abandoned' } }
      } catch (err) {
        return mapSupabaseInventoryError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível cancelar o descarte anterior no servidor. A trava foi mantida para evitar duplicação.',
        )
      }
    },
  }
}
