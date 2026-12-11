import type { SupabaseClient } from '@supabase/supabase-js'
import {
  deriveAcquisitionAllocationStatus,
  type DerivedAllocationStatus,
} from '../domain/acquisitions'
import {
  parseMoneyCents,
  parseOptionalMoneyCents,
  type AcquisitionRecord,
  type CostAllocationMethod,
  type InventoryItemEventRecord,
  type InventoryItemRecord,
  type MoneyCents,
} from '../domain/contracts'
import type {
  AcquisitionDetail,
  AcquisitionSummary,
  AcquisitionsService,
  CompleteAllocationInput,
  CompleteAllocationResult,
  CreateAcquisitionInput,
  CreateAcquisitionResult,
  ServiceErrorCode,
  ServiceResult,
} from './types'

interface RawAcquisitionRow extends Omit<AcquisitionRecord, 'contracted_amount_cents'> {
  readonly contracted_amount_cents: number | string | null
}

interface RawInventoryItemRow
  extends Omit<InventoryItemRecord, 'allocated_cost_cents' | 'listed_price_cents'> {
  readonly allocated_cost_cents: number | string | null
  readonly listed_price_cents: number | string | null
}

interface RawSummaryItemRow {
  readonly id: string
  readonly origin_acquisition_id: string | null
  readonly allocated_cost_cents: number | string | null
}

interface RpcCommandRow {
  readonly replayed: boolean
  readonly execution_id: string
  readonly response_payload: Record<string, unknown>
}

interface SupabaseErrorLike {
  readonly code?: string
  readonly message?: string
  readonly details?: string
}

function normalizeAcquisitionRow(row: RawAcquisitionRow): AcquisitionRecord {
  return {
    ...row,
    contracted_amount_cents: parseOptionalMoneyCents(row.contracted_amount_cents),
    cost_allocation_method: row.cost_allocation_method ?? null,
    cost_allocated_at: row.cost_allocated_at ?? null,
  }
}

function normalizeInventoryItemRow(row: RawInventoryItemRow): InventoryItemRecord {
  return {
    ...row,
    allocated_cost_cents: parseOptionalMoneyCents(row.allocated_cost_cents),
    listed_price_cents: parseOptionalMoneyCents(row.listed_price_cents),
  }
}

function mapSupabaseError(error: SupabaseErrorLike, fallbackMessage: string): {
  readonly ok: false
  readonly code: ServiceErrorCode
  readonly message: string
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

  if (code === 'P0409' || message.includes('idempotency_conflict')) {
    return {
      ok: false,
      code: 'idempotency_conflict',
      message:
        'Esta confirmação já foi registrada com dados diferentes. Atualize a tela ou gere uma nova operação.',
    }
  }

  if (code === '23505' || message.includes('idx_inventory_items_company_sku_ci')) {
    return {
      ok: false,
      code: 'duplicate_sku',
      message:
        'Já existe uma unidade com este SKU na empresa (ou SKU repetido no lote). Ajuste o SKU ou deixe em branco para geração automática.',
    }
  }

  if (
    message.includes('initial cost allocation was already confirmed') ||
    message.includes('already have confirmed allocated_cost_cents') ||
    message.includes('confirmed cost allocation')
  ) {
    return {
      ok: false,
      code: 'already_allocated',
      message:
        'A alocação inicial de custo desta aquisição já foi confirmada e está protegida contra sobrescrita.',
    }
  }

  if (code === '42501') {
    return {
      ok: false,
      code: 'forbidden',
      message: 'Sua conta não tem permissão ativa para executar esta operação nesta empresa.',
    }
  }

  if (code === '23503' && message.includes('acquisition')) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Aquisição não encontrada para a empresa autorizada.',
    }
  }

  if (code === '22023' || code === '22000') {
    if (message.includes('manual allocation sum')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A soma da alocação manual não fecha exatamente com o valor contratado em centavos.',
      }
    }
    if (message.includes('allocation weight') || message.includes('allocation_weight')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Todos os pesos ou estimativas da alocação proporcional devem ser positivos.',
      }
    }
    if (message.includes('out of allowed integer range')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Um ou mais valores monetários ou pesos estão fora da faixa permitida.',
      }
    }
    return {
      ok: false,
      code: 'validation',
      message: 'Os dados informados não passaram na validação do servidor. Revise os campos e tente novamente.',
    }
  }

  if (
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('fetch failed')
  ) {
    return {
      ok: false,
      code: 'network',
      message:
        'Não foi possível confirmar a resposta do servidor. Seus dados foram mantidos — tente novamente com segurança (a operação é idempotente).',
    }
  }

  return {
    ok: false,
    code: 'unknown',
    message: fallbackMessage,
  }
}

function computeAllocatedSum(items: readonly { readonly allocated_cost_cents: MoneyCents | null }[]): MoneyCents | null {
  if (items.length === 0 || items.some((item) => item.allocated_cost_cents === null)) {
    return null
  }
  let sum = 0
  for (const item of items) {
    sum += item.allocated_cost_cents ?? 0
  }
  return parseMoneyCents(sum)
}

export function createSupabaseAcquisitionsService(client: SupabaseClient): AcquisitionsService {
  return {
    async listAcquisitions(companyId: string): Promise<ServiceResult<readonly AcquisitionSummary[]>> {
      try {
        const { data: acqRows, error: acqError } = await client
          .from('acquisitions')
          .select(
            'id, company_id, acquisition_type, title, status, competence_date, currency_code, contracted_amount_cents, cost_allocation_method, cost_allocated_at, notes, source_system, recorded_by_source, created_by, recorded_at, updated_at',
          )
          .eq('company_id', companyId)
          .order('competence_date', { ascending: false })
          .order('recorded_at', { ascending: false })
          .order('id', { ascending: false })
          .returns<RawAcquisitionRow[]>()

        if (acqError) {
          return mapSupabaseError(
            acqError,
            'Não foi possível carregar as aquisições desta empresa.',
          )
        }

        const acquisitions = (acqRows ?? []).map(normalizeAcquisitionRow)
        if (acquisitions.length === 0) {
          return { ok: true, data: [] }
        }

        const acquisitionIds = acquisitions.map((acq) => acq.id)
        const { data: itemRows, error: itemError } = await client
          .from('inventory_items')
          .select('id, origin_acquisition_id, allocated_cost_cents')
          .eq('company_id', companyId)
          .in('origin_acquisition_id', acquisitionIds)
          .returns<RawSummaryItemRow[]>()

        if (itemError) {
          return mapSupabaseError(
            itemError,
            'Não foi possível carregar as unidades vinculadas às aquisições.',
          )
        }

        const itemsByAcq = new Map<string, { readonly allocated_cost_cents: MoneyCents | null }[]>()
        for (const row of itemRows ?? []) {
          if (!row.origin_acquisition_id) {
            continue
          }
          const bucket = itemsByAcq.get(row.origin_acquisition_id) ?? []
          bucket.push({
            allocated_cost_cents: parseOptionalMoneyCents(row.allocated_cost_cents),
          })
          itemsByAcq.set(row.origin_acquisition_id, bucket)
        }

        const summaries: AcquisitionSummary[] = acquisitions.map((acquisition) => {
          const linkedItems = itemsByAcq.get(acquisition.id) ?? []
          const allocationStatus = deriveAcquisitionAllocationStatus(acquisition, linkedItems)
          return {
            acquisition,
            itemCount: linkedItems.length,
            allocatedSumCents: computeAllocatedSum(linkedItems),
            allocationStatus,
          }
        })

        return { ok: true, data: summaries }
      } catch (err) {
        return mapSupabaseError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar as aquisições desta empresa.',
        )
      }
    },

    async getAcquisitionDetail(
      companyId: string,
      acquisitionId: string,
    ): Promise<ServiceResult<AcquisitionDetail>> {
      try {
        const { data: acqRows, error: acqError } = await client
          .from('acquisitions')
          .select(
            'id, company_id, acquisition_type, title, status, competence_date, currency_code, contracted_amount_cents, cost_allocation_method, cost_allocated_at, notes, source_system, recorded_by_source, created_by, recorded_at, updated_at',
          )
          .eq('company_id', companyId)
          .eq('id', acquisitionId)
          .limit(1)
          .returns<RawAcquisitionRow[]>()

        if (acqError) {
          return mapSupabaseError(acqError, 'Não foi possível carregar os detalhes da aquisição.')
        }

        const rawAcq = acqRows?.[0]
        if (!rawAcq) {
          return {
            ok: false,
            code: 'not_found',
            message: 'Aquisição não encontrada nesta empresa.',
          }
        }

        const acquisition = normalizeAcquisitionRow(rawAcq)

        const [itemsResponse, eventsResponse] = await Promise.all([
          client
            .from('inventory_items')
            .select(
              'id, company_id, origin_acquisition_id, sku, category, title, brand, model, serial_number, condition, operational_status, entry_date, currency_code, allocated_cost_cents, listed_price_cents, notes, recorded_by_source, created_by, recorded_at, updated_at, version',
            )
            .eq('company_id', companyId)
            .eq('origin_acquisition_id', acquisitionId)
            .order('recorded_at', { ascending: true })
            .order('id', { ascending: true })
            .returns<RawInventoryItemRow[]>(),
          client
            .from('inventory_item_events')
            .select(
              'id, company_id, item_id, acquisition_id, event_type, previous_status, new_status, business_date, recorded_at, actor_user_id, actor_source, command_execution_id, summary, details',
            )
            .eq('company_id', companyId)
            .eq('acquisition_id', acquisitionId)
            .order('recorded_at', { ascending: false })
            .order('id', { ascending: false })
            .returns<InventoryItemEventRecord[]>(),
        ])

        if (itemsResponse.error) {
          return mapSupabaseError(
            itemsResponse.error,
            'Não foi possível carregar as unidades vinculadas a esta aquisição.',
          )
        }

        if (eventsResponse.error) {
          return mapSupabaseError(
            eventsResponse.error,
            'Não foi possível carregar o histórico de eventos desta aquisição.',
          )
        }

        const rawItems = (itemsResponse.data ?? []).map(normalizeInventoryItemRow)
        const events = eventsResponse.data ?? []

        // Preserva a ordem original das unidades registradas (unit_position no evento 'acquired'),
        // mantendo fallback determinístico (recorded_at, id) para registros anteriores da FND-03.
        const unitPositionByItemId = new Map<string, number>()
        for (const evt of events) {
          if (evt.event_type === 'acquired' && typeof evt.details?.unit_position === 'number') {
            unitPositionByItemId.set(evt.item_id, evt.details.unit_position)
          }
        }
        const items = [...rawItems].sort((a, b) => {
          const posA = unitPositionByItemId.get(a.id)
          const posB = unitPositionByItemId.get(b.id)
          if (posA !== undefined && posB !== undefined && posA !== posB) {
            return posA - posB
          }
          if (posA !== undefined && posB === undefined) {
            return -1
          }
          if (posA === undefined && posB !== undefined) {
            return 1
          }
          const timeCmp = a.recorded_at.localeCompare(b.recorded_at)
          return timeCmp !== 0 ? timeCmp : a.id.localeCompare(b.id)
        })

        return {
          ok: true,
          data: {
            acquisition,
            items,
            events,
            allocatedSumCents: computeAllocatedSum(items),
            allocationStatus: deriveAcquisitionAllocationStatus(acquisition, items),
          },
        }
      } catch (err) {
        return mapSupabaseError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível carregar os detalhes da aquisição.',
        )
      }
    },

    async createAcquisition(
      input: CreateAcquisitionInput,
    ): Promise<ServiceResult<CreateAcquisitionResult>> {
      try {
        const rpcItems = input.items.map((item) => ({
          title: item.title,
          category: item.category,
          sku: item.sku ?? null,
          brand: item.brand ?? null,
          model: item.model ?? null,
          serial_number: item.serial_number ?? null,
          condition: item.condition,
          notes: item.notes ?? null,
          listed_price_cents: item.listed_price_cents ?? null,
          allocated_cost_cents: item.allocated_cost_cents ?? null,
          allocation_weight: item.allocation_weight ?? null,
        }))

        const { data, error } = await client
          .rpc('create_acquisition_with_items', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_acquisition_type: input.acquisitionType,
            p_title: input.title,
            p_competence_date: input.competenceDate,
            p_contracted_amount_cents: input.contractedAmountCents,
            p_allocation_mode: input.allocationMode,
            p_items: rpcItems,
            p_notes: input.notes ?? null,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseError(
            error,
            'Não foi possível registrar a aquisição. Seus dados foram preservados para tentar novamente.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta incompleta ao registrar aquisição. Tente novamente com a mesma confirmação.',
          }
        }

        const payload = row.response_payload
        const rawItems = Array.isArray(payload.items) ? payload.items : []

        return {
          ok: true,
          data: {
            replayed: Boolean(row.replayed),
            executionId: row.execution_id,
            acquisitionId: String(payload.acquisition_id),
            contractedAmountCents: parseOptionalMoneyCents(
              payload.contracted_amount_cents as number | string | null | undefined,
            ),
            costAllocationMethod: (payload.cost_allocation_method as CostAllocationMethod | null) ?? null,
            costAllocatedAt: (payload.cost_allocated_at as string | null) ?? null,
            allocationStatus: payload.allocation_status as DerivedAllocationStatus,
            itemCount: Number(payload.item_count ?? rawItems.length),
            allocatedTotalCents: parseOptionalMoneyCents(
              payload.allocated_total_cents as number | string | null | undefined,
            ),
            items: rawItems.map((entry) => {
              const record = entry as Record<string, unknown>
              return {
                id: String(record.id),
                sku: String(record.sku),
                category: String(record.category),
                title: String(record.title),
                allocated_cost_cents: parseOptionalMoneyCents(
                  record.allocated_cost_cents as number | string | null | undefined,
                ),
                event_id: String(record.event_id),
              }
            }),
          },
        }
      } catch (err) {
        return mapSupabaseError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível registrar a aquisição. Seus dados foram preservados para tentar novamente.',
        )
      }
    },

    async completeInitialCostAllocation(
      input: CompleteAllocationInput,
    ): Promise<ServiceResult<CompleteAllocationResult>> {
      try {
        const rpcAllocations = input.allocations.map((entry) => ({
          item_id: entry.item_id,
          allocated_cost_cents: entry.allocated_cost_cents ?? null,
          allocation_weight: entry.allocation_weight ?? null,
        }))

        const { data, error } = await client
          .rpc('complete_acquisition_cost_allocation', {
            p_company_id: input.companyId,
            p_idempotency_key: input.idempotencyKey,
            p_acquisition_id: input.acquisitionId,
            p_allocation_mode: input.allocationMode,
            p_allocations: rpcAllocations,
          })
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseError(
            error,
            'Não foi possível concluir a alocação de custo. Seus valores foram preservados.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta incompleta ao concluir alocação de custo. Tente novamente.',
          }
        }

        const payload = row.response_payload
        const rawItems = Array.isArray(payload.items) ? payload.items : []

        return {
          ok: true,
          data: {
            replayed: Boolean(row.replayed),
            executionId: row.execution_id,
            acquisitionId: String(payload.acquisition_id),
            contractedAmountCents: parseMoneyCents(
              payload.contracted_amount_cents as number | string,
            ),
            costAllocationMethod: payload.cost_allocation_method as CostAllocationMethod,
            costAllocatedAt: String(payload.cost_allocated_at),
            itemCount: Number(payload.item_count ?? rawItems.length),
            allocatedTotalCents: parseMoneyCents(payload.allocated_total_cents as number | string),
            items: rawItems.map((entry) => {
              const record = entry as Record<string, unknown>
              return {
                id: String(record.id),
                sku: String(record.sku),
                title: String(record.title),
                allocated_cost_cents: parseMoneyCents(
                  record.allocated_cost_cents as number | string,
                ),
                event_id: String(record.event_id),
              }
            }),
          },
        }
      } catch (err) {
        return mapSupabaseError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível concluir a alocação de custo. Seus valores foram preservados.',
        )
      }
    },
  }
}
