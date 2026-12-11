import type { SupabaseClient } from '@supabase/supabase-js'
import {
  parseMoneyCents,
  parseOptionalMoneyCents,
  type AcquisitionRecord,
  type AcquisitionType,
  type InventoryItemEventRecord,
  type InventoryItemRecord,
} from '../domain/contracts'
import {
  INVENTORY_PAGE_SIZE,
  MAX_INVENTORY_PAGE_SIZE,
  type AgeState,
  type ChangeListedPriceInput,
  type ChangeListedPriceResult,
  type CostState,
  type InventoryErrorCode,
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
} from './types'

const EVENTS_PAGE_SIZE = 500
const ORIGIN_OPTIONS_PAGE_SIZE = 500
const PRICE_CHANGE_COMMAND_TYPE = 'change_inventory_item_listed_price'

interface RawAcquisitionRow extends Omit<AcquisitionRecord, 'contracted_amount_cents'> {
  readonly contracted_amount_cents: number | string | null
}

interface RawOriginOptionRow {
  readonly id: string
  readonly title: string
  readonly acquisition_type: AcquisitionType
  readonly competence_date: string
}

interface RawQueryInventoryRow
  extends Omit<InventoryItemRecord, 'allocated_cost_cents' | 'listed_price_cents'> {
  readonly allocated_cost_cents: number | string | null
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

function normalizeListItem(row: RawQueryInventoryRow): InventoryListItem {
  const item: InventoryItemRecord = {
    id: row.id,
    company_id: row.company_id,
    origin_acquisition_id: row.origin_acquisition_id,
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

  return {
    item,
    origin,
    costState: row.cost_state,
    isPhysical: Boolean(row.is_physical),
    isAvailable: Boolean(row.is_available),
    ageState: row.age_state,
    ageDays: row.age_days === null || row.age_days === undefined ? null : Number(row.age_days),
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
          ? `Esta unidade foi atualizada em outra operação (versão atual ${currentVersion}). Recarregue os dados antes de confirmar um novo preço.`
          : 'Esta unidade foi atualizada em outra operação. Recarregue os dados antes de confirmar um novo preço.',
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
    if (message.includes('listed price cannot be changed for a unit with status')) {
      return {
        ok: false,
        code: 'status_locked',
        message:
          'Não é permitido alterar o preço anunciado de uma unidade já vendida, trocada ou descartada.',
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
          'id, company_id, item_id, acquisition_id, event_type, previous_status, new_status, business_date, recorded_at, actor_user_id, actor_source, command_execution_id, summary, details',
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

  return {
    async queryInventory(
      companyId: string,
      query: InventoryQuery,
    ): Promise<InventoryResult<InventoryPage>> {
      try {
        const page = Math.max(0, Math.trunc(query.page))
        const offset = page * effectivePageSize
        const originAcquisitionId =
          query.origin !== 'all' && query.origin !== 'none' ? query.origin : null
        const originMissing = query.origin === 'none'

        const { data, error } = await client.rpc('query_company_inventory', {
          p_company_id: companyId,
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
          p_limit: effectivePageSize,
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
        const items = Array.isArray(payload.items) ? payload.items.map(normalizeListItem) : []
        const pageCount = filtered.total > 0 ? Math.ceil(filtered.total / effectivePageSize) : 0

        return {
          ok: true,
          data: {
            items,
            filtered,
            company,
            businessDate: String(payload.business_date),
            timezone: String(payload.timezone),
            limit: effectivePageSize,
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
        const [queryRes, eventsRes] = await Promise.all([
          client.rpc('query_company_inventory', {
            p_company_id: companyId,
            p_item_id: itemId,
            p_limit: 1,
            p_offset: 0,
          }),
          fetchAllItemEvents(companyId, itemId),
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

        const row = normalizeListItem(rawRow)
        let origin: AcquisitionRecord | null = null

        if (row.item.origin_acquisition_id) {
          const { data: acqRows, error: acqError } = await client
            .from('acquisitions')
            .select(
              'id, company_id, acquisition_type, title, status, competence_date, currency_code, contracted_amount_cents, cost_allocation_method, cost_allocated_at, notes, source_system, recorded_by_source, created_by, recorded_at, updated_at',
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
  }
}
