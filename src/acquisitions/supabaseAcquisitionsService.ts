import type { SupabaseClient } from '@supabase/supabase-js'
import type { SupplierCommandResult, SupplierDetail, SuppliersService, SupplierSummary } from './suppliers'
import {
  MAX_SAFE_CENTS,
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
  AbandonCommandResult,
  AcquisitionDetail,
  AcquisitionSummary,
  AcquisitionsPage,
  AcquisitionsService,
  CompleteAllocationInput,
  CompleteAllocationResult,
  CreateAcquisitionInput,
  CreateAcquisitionResult,
  IdempotentCommandType,
  ReconciledCommandResult,
  ServiceErrorCode,
  ServiceResult,
} from './types'

const SUMMARY_PAGE_SIZE = 500
const DETAIL_PAGE_SIZE = 500

interface RawAcquisitionRow
  extends Omit<AcquisitionRecord, 'contracted_amount_cents' | 'direct_freight_cents'> {
  readonly contracted_amount_cents: number | string | null
  readonly direct_freight_cents?: number | string | null
}

interface RawAcquisitionSummaryRow extends RawAcquisitionRow {
  readonly item_count: number | string
  readonly allocated_item_count: number | string
  readonly allocated_sum_cents: number | string | null
  readonly total_acquisitions: number | string
  readonly distributable_base_cents?: number | string | null
}

interface RawInventoryItemRow
  extends Omit<InventoryItemRecord, 'allocated_cost_cents' | 'listed_price_cents'> {
  readonly allocated_cost_cents: number | string | null
  readonly listed_price_cents: number | string | null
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
    direct_freight_cents: parseOptionalMoneyCents(row.direct_freight_cents),
    freight_mode: row.freight_mode ?? 'not_declared',
    cost_allocation_method: row.cost_allocation_method ?? null,
    cost_allocated_at: row.cost_allocated_at ?? null,
    supplier_id: row.supplier_id,
    supplier_name: row.supplier_name,
    provenance_note: row.provenance_note,
    notes: row.notes,
    source_system: row.source_system,
    recorded_by_source: row.recorded_by_source,
    created_by: row.created_by,
    recorded_at: row.recorded_at,
    updated_at: row.updated_at,
  }
}

function normalizeInventoryItemRow(row: RawInventoryItemRow): InventoryItemRecord {
  return {
    ...row,
    allocated_cost_cents: parseOptionalMoneyCents(row.allocated_cost_cents),
    listed_price_cents: parseOptionalMoneyCents(row.listed_price_cents),
  }
}

function deriveSummaryStatus(row: RawAcquisitionSummaryRow, acquisition: AcquisitionRecord): DerivedAllocationStatus {
  if (acquisition.contracted_amount_cents === null) {
    return 'unknown_cost'
  }
  if (acquisition.cost_allocated_at !== null && acquisition.cost_allocated_at !== undefined) {
    return 'allocated'
  }
  const itemCount = Number(row.item_count)
  const allocatedCount = Number(row.allocated_item_count)
  if (itemCount > 0 && allocatedCount === itemCount) {
    return 'allocated'
  }
  return 'pending'
}

function parseCreateResponsePayload(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): CreateAcquisitionResult {
  const rawItems = Array.isArray(payload.items) ? payload.items : []
  const rawObligations = Array.isArray(payload.obligations) ? payload.obligations : []
  return {
    replayed,
    executionId,
    acquisitionId: String(payload.acquisition_id),
    contractedAmountCents: parseOptionalMoneyCents(
      payload.contracted_amount_cents as number | string | null | undefined,
    ),
    directFreightCents: parseOptionalMoneyCents(
      payload.direct_freight_cents as number | string | null | undefined,
    ),
    freightMode:
      (payload.freight_mode as 'not_declared' | 'additional' | 'included' | undefined) ??
      'not_declared',
    distributableBaseCents: parseOptionalMoneyCents(
      payload.distributable_base_cents as number | string | null | undefined,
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
    obligations: rawObligations.map((entry) => {
      const record = entry as Record<string, unknown>
      return {
        obligation_id: String(record.obligation_id),
        obligation_origin: record.obligation_origin as 'acquisition_supplier' | 'acquisition_freight',
        original_amount_cents: parseMoneyCents(record.original_amount_cents as number | string),
        paid_amount_cents: parseMoneyCents(record.paid_amount_cents as number | string),
        remaining_amount_cents: parseMoneyCents(record.remaining_amount_cents as number | string),
        status: record.status as 'open' | 'partially_paid' | 'paid',
        cash_entry_id: (record.cash_entry_id as string | null) ?? null,
      }
    }),
  }
}

function parseCompleteAllocationPayload(
  replayed: boolean,
  executionId: string,
  payload: Record<string, unknown>,
): CompleteAllocationResult {
  const rawItems = Array.isArray(payload.items) ? payload.items : []
  return {
    replayed,
    executionId,
    acquisitionId: String(payload.acquisition_id),
    contractedAmountCents: parseMoneyCents(payload.contracted_amount_cents as number | string),
    directFreightCents: parseOptionalMoneyCents(
      payload.direct_freight_cents as number | string | null | undefined,
    ),
    freightMode:
      (payload.freight_mode as 'not_declared' | 'additional' | 'included' | undefined) ??
      'not_declared',
    distributableBaseCents:
      payload.distributable_base_cents !== undefined && payload.distributable_base_cents !== null
        ? parseMoneyCents(payload.distributable_base_cents as number | string)
        : undefined,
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
        allocated_cost_cents: parseMoneyCents(record.allocated_cost_cents as number | string),
        event_id: String(record.event_id),
      }
    }),
  }
}

function mapSupabaseError(error: SupabaseErrorLike, fallbackMessage: string): {
  readonly ok: false
  readonly code: ServiceErrorCode
  readonly message: string
} {
  const code = (error.code ?? '').toUpperCase()
  const message = (error.message ?? '').toLowerCase()

  if (message === 'supplier_unavailable') {
    return { ok: false, code: 'validation', message: 'Fornecedor indisponível. Selecione um fornecedor ativo.' }
  }
  if (message === 'supplier_version_conflict') {
    return { ok: false, code: 'validation', message: 'A ficha mudou em outra sessão. Recarregue antes de salvar.' }
  }
  if (message === 'supplier_history_unavailable') {
    return { ok: false, code: 'validation', message: 'Já não há compras sem fornecedor com esse nome. Atualize a lista.' }
  }
  if (message === 'invalid_supplier_fields' || message === 'invalid_provenance') {
    return { ok: false, code: 'validation', message: 'Confira o documento e os limites dos campos.' }
  }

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
    if (message.includes('accumulated unit cost exceeds safe integer range')) {
      return {
        ok: false,
        code: 'validation',
        message:
          'A soma do custo atribuído com os custos diretos pré-venda já registrados em uma das unidades ultrapassa o limite numérico seguro suportado.',
      }
    }
    if (message.includes('manual allocation sum')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A soma dos custos digitados não fecha, centavo por centavo, com o valor a dividir.',
      }
    }
    if (message.includes('distributable_base_cents exceeds')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A soma do valor contratado com o frete adicional ultrapassa o limite numérico seguro.',
      }
    }
    if (message.includes('included direct_freight_cents cannot exceed')) {
      return {
        ok: false,
        code: 'validation',
        message: 'O frete já incluído não pode ser maior que o valor contratado dos produtos.',
      }
    }
    if (message.includes('total obligations') && message.includes('exceed acquisition distributable base')) {
      return {
        ok: false,
        code: 'validation',
        message:
          'A soma dos valores a pagar informados passa do valor a dividir da compra.',
      }
    }
    if (message.includes('initial_payment_date cannot be before')) {
      return {
        ok: false,
        code: 'validation',
        message: 'A data efetiva do pagamento inicial não pode ser futura nem anterior a 01/01/1970.',
      }
    }
    if (message.includes('allocation weight') || message.includes('allocation_weight')) {
      return {
        ok: false,
        code: 'validation',
        message: 'Todos os pesos da divisão proporcional devem ser maiores que zero.',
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
    message.includes('fetch failed') ||
    message.includes('err_failed') ||
    message.includes('load failed') ||
    message.includes('aborted')
  ) {
    return {
      ok: false,
      code: 'network',
      message:
        'A resposta do servidor foi perdida, mas a confirmação pode já ter sido gravada no banco. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
    }
  }

  return {
    ok: false,
    code: 'unknown',
    message: fallbackMessage,
  }
}

function computeAllocatedSum(
  items: readonly { readonly allocated_cost_cents: MoneyCents | null }[],
): MoneyCents | null {
  if (items.length === 0 || items.some((item) => item.allocated_cost_cents === null)) {
    return null
  }
  let sum = 0n
  for (const item of items) {
    sum += BigInt(item.allocated_cost_cents ?? 0)
  }
  if (sum > BigInt(MAX_SAFE_CENTS)) {
    throw new RangeError('A soma dos custos alocados excedeu o limite inteiro seguro.')
  }
  return parseMoneyCents(Number(sum))
}

function createSuppliersService(client: SupabaseClient): SuppliersService {
  async function rpc<T>(name: string, companyId: string, params = {}): Promise<ServiceResult<T> & { existingSupplierId?: string }> {
    const fallback = 'Não foi possível concluir a operação de fornecedores.'
    try {
      const { data, error } = await client.rpc(name, { p_company_id: companyId, ...params })
      if (error?.message === 'supplier_document_duplicate') {
        return { ok: false, code: 'validation', message: 'Já existe um fornecedor com esse documento.', existingSupplierId: error.details }
      }
      if (error) return mapSupabaseError(error, fallback)
      if (data === null) return { ok: false, code: 'unknown', message: fallback }
      return { ok: true, data: data as T }
    } catch {
      return { ok: false, code: 'network', message: fallback }
    }
  }

  return {
    async list(companyId) {
      const suppliers: SupplierSummary[] = []
      const fallback = 'Não foi possível carregar os fornecedores.'
      try {
        for (let offset = 0; ; offset += SUMMARY_PAGE_SIZE) {
          const { data, error } = await client.from('suppliers')
            .select('id,name,kind,masked_document,archived').eq('company_id', companyId)
            .order('name').order('id').range(offset, offset + SUMMARY_PAGE_SIZE - 1).returns<SupplierSummary[]>()
          if (error) return mapSupabaseError(error, fallback)
          suppliers.push(...(data ?? []))
          if (!data || data.length < SUMMARY_PAGE_SIZE) return { ok: true, data: suppliers }
        }
      } catch {
        return { ok: false, code: 'network', message: fallback }
      }
    },
    history: companyId => rpc<readonly string[]>('query_supplier_history', companyId),
    detail: (companyId, supplierId) => rpc<SupplierDetail>('query_supplier_detail', companyId, { p_supplier_id: supplierId }),
    manage(companyId, key, change) {
      const fields = 'fields' in change ? change.fields : undefined
      return rpc<SupplierCommandResult>('manage_suppliers', companyId, {
        p_idempotency_key: key, p_action: change.action,
        p_supplier_id: 'supplierId' in change ? change.supplierId : null,
        p_expected_version: 'version' in change ? change.version : null,
        p_legacy_name: 'legacyName' in change ? change.legacyName : null,
        p_name: fields?.name, p_kind: fields?.kind, p_tax_document: fields?.taxDocument,
        p_phone: fields?.phone, p_city: fields?.city, p_note: fields?.note,
      })
    },
    updateProvenance: (companyId, key, acquisitionId, fields) => rpc<SupplierCommandResult>('update_acquisition_provenance', companyId, {
      p_idempotency_key: key, p_acquisition_id: acquisitionId, p_supplier_id: fields.supplierId,
      p_provenance_note: fields.provenanceNote,
    }),
    async reconcile(companyId, command, key, abandon) {
      const response = await rpc<readonly (RpcAbandonRow | RpcReconcileRow)[]>(
        abandon ? 'abandon_idempotent_command' : 'get_idempotent_command_result', companyId,
        { p_command_type: command, p_idempotency_key: key },
      )
      if (!response.ok) return response
      const row = response.data[0]
      if (!row) return { ok: false, code: 'unknown', message: 'A verificação retornou uma resposta incompleta.' }
      return { ok: true, data: {
        status: 'outcome' in row ? row.outcome : row.command_status,
        result: row.response_payload as unknown as SupplierCommandResult | null,
      } }
    },
  }
}

export function createSupabaseAcquisitionsService(client: SupabaseClient): AcquisitionsService {
  async function fetchSummaryPage(
    companyId: string,
    limit: number,
    offset: number,
  ): Promise<ServiceResult<AcquisitionsPage>> {
    try {
      const { data, error } = await client
        .rpc('list_company_acquisitions_summary', {
          p_company_id: companyId,
          p_limit: limit,
          p_offset: offset,
        })
        .returns<RawAcquisitionSummaryRow[]>()

      if (error) {
        return mapSupabaseError(
          error,
          'Não foi possível carregar as aquisições desta empresa.',
        )
      }

      const rows = Array.isArray(data) ? data : []
      const totalCount = rows.length > 0 ? Number(rows[0]!.total_acquisitions) : 0
      const items: AcquisitionSummary[] = rows.map((row) => {
        const acquisition = normalizeAcquisitionRow(row)
        return {
          acquisition,
          itemCount: Number(row.item_count),
          allocatedSumCents: parseOptionalMoneyCents(row.allocated_sum_cents),
          allocationStatus: deriveSummaryStatus(row, acquisition),
        }
      })

      return {
        ok: true,
        data: {
          items,
          totalCount,
          limit,
          offset,
          hasMore: offset + items.length < totalCount,
        },
      }
    } catch (err) {
      return mapSupabaseError(
        { message: err instanceof Error ? err.message : String(err) },
        'Não foi possível carregar as aquisições desta empresa.',
      )
    }
  }

  async function fetchAllDetailItems(
    companyId: string,
    acquisitionId: string,
  ): Promise<ServiceResult<readonly InventoryItemRecord[]>> {
    const collected: InventoryItemRecord[] = []
    let offset = 0

    for (;;) {
      const { data, error } = await client
        .from('inventory_items')
        .select(
          'id, company_id, origin_acquisition_id, sku, category, title, brand, model, serial_number, condition, operational_status, entry_date, currency_code, allocated_cost_cents, listed_price_cents, notes, recorded_by_source, created_by, recorded_at, updated_at, version',
        )
        .eq('company_id', companyId)
        .eq('origin_acquisition_id', acquisitionId)
        .is('origin_exchange_id', null)
        .order('recorded_at', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + DETAIL_PAGE_SIZE - 1)
        .returns<RawInventoryItemRow[]>()

      if (error) {
        return mapSupabaseError(
          error,
          'Não foi possível carregar as unidades vinculadas a esta aquisição.',
        )
      }

      const batch = (data ?? []).map(normalizeInventoryItemRow)
      collected.push(...batch)
      if (batch.length < DETAIL_PAGE_SIZE) {
        break
      }
      offset += DETAIL_PAGE_SIZE
    }

    return { ok: true, data: collected }
  }

  async function fetchAllDetailEvents(
    companyId: string,
    acquisitionId: string,
  ): Promise<ServiceResult<readonly InventoryItemEventRecord[]>> {
    const collected: InventoryItemEventRecord[] = []
    let offset = 0

    for (;;) {
      const { data, error } = await client
        .from('inventory_item_events')
        .select(
          'id, company_id, item_id, acquisition_id, event_type, previous_status, new_status, business_date, recorded_at, actor_user_id, actor_source, command_execution_id, summary, details',
        )
        .eq('company_id', companyId)
        .eq('acquisition_id', acquisitionId)
        .order('recorded_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + DETAIL_PAGE_SIZE - 1)
        .returns<InventoryItemEventRecord[]>()

      if (error) {
        return mapSupabaseError(
          error,
          'Não foi possível carregar o histórico de eventos desta aquisição.',
        )
      }

      const batch = data ?? []
      collected.push(...batch)
      if (batch.length < DETAIL_PAGE_SIZE) {
        break
      }
      offset += DETAIL_PAGE_SIZE
    }

    return { ok: true, data: collected }
  }

  return {
    suppliers: createSuppliersService(client),
    listAcquisitionsPage(
      companyId: string,
      options: { readonly limit: number; readonly offset: number },
    ): Promise<ServiceResult<AcquisitionsPage>> {
      return fetchSummaryPage(companyId, options.limit, options.offset)
    },

    async listAcquisitions(companyId: string): Promise<ServiceResult<readonly AcquisitionSummary[]>> {
      const collected: AcquisitionSummary[] = []
      let offset = 0

      for (;;) {
        const pageRes = await fetchSummaryPage(companyId, SUMMARY_PAGE_SIZE, offset)
        if (!pageRes.ok) {
          return pageRes
        }
        collected.push(...pageRes.data.items)
        if (!pageRes.data.hasMore || pageRes.data.items.length === 0) {
          break
        }
        offset += pageRes.data.items.length
      }

      return { ok: true, data: collected }
    },

    async getAcquisitionDetail(
      companyId: string,
      acquisitionId: string,
    ): Promise<ServiceResult<AcquisitionDetail>> {
      try {
        const { data: acqRows, error: acqError } = await client
          .from('acquisitions')
          .select(
            'id, company_id, acquisition_type, title, status, competence_date, currency_code, contracted_amount_cents, direct_freight_cents, freight_mode, cost_allocation_method, cost_allocated_at, notes, source_system, recorded_by_source, created_by, recorded_at, updated_at, supplier_id, provenance_note',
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

        const acquisition = { ...normalizeAcquisitionRow(rawAcq), supplier_id: rawAcq.supplier_id, provenance_note: rawAcq.provenance_note }

        const [itemsResponse, eventsResponse] = await Promise.all([
          fetchAllDetailItems(companyId, acquisitionId),
          fetchAllDetailEvents(companyId, acquisitionId),
        ])

        if (!itemsResponse.ok) {
          return itemsResponse
        }

        if (!eventsResponse.ok) {
          return eventsResponse
        }

        const rawItems = itemsResponse.data
        const events = eventsResponse.data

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

        const rpcParams: Record<string, unknown> = {
          p_company_id: input.companyId,
          p_idempotency_key: input.idempotencyKey,
          p_acquisition_type: input.acquisitionType,
          p_title: input.title,
          p_competence_date: input.competenceDate,
          p_contracted_amount_cents: input.contractedAmountCents,
          p_allocation_mode: input.allocationMode,
          p_items: rpcItems,
          p_notes: input.notes ?? null,
        }
        if (input.directFreightCents !== undefined || input.freightMode !== undefined) {
          rpcParams.p_direct_freight_cents = input.directFreightCents ?? null
          rpcParams.p_freight_mode = input.freightMode ?? 'not_declared'
        }
        if (input.paymentSetup !== undefined) {
          rpcParams.p_payment_setup = input.paymentSetup ?? null
        }
        const hasProvenance = Boolean(input.supplierId || input.provenanceNote)
        if (hasProvenance) {
          rpcParams.p_supplier_id = input.supplierId ?? null
          rpcParams.p_provenance_note = input.provenanceNote ?? null
        }

        const { data, error } = await client
          .rpc(hasProvenance ? 'create_acquisition_with_provenance' : 'create_acquisition_with_items', rpcParams)
          .returns<RpcCommandRow[]>()

        if (error) {
          return mapSupabaseError(
            error,
            'A resposta do servidor não pôde ser confirmada. Verifique o resultado ou reenvie a mesma confirmação antes de editar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao registrar aquisição. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
          }
        }

        return {
          ok: true,
          data: parseCreateResponsePayload(
            Boolean(row.replayed),
            row.execution_id,
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida. Verifique o resultado ou reenvie exatamente a mesma confirmação antes de editar.',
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
            'A resposta do servidor não pôde ser confirmada ao concluir a alocação. Verifique o resultado ou reenvie a mesma alocação antes de editar.',
          )
        }

        const row = Array.isArray(data) ? data[0] : (data as unknown as RpcCommandRow | undefined)
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta ao concluir alocação de custo. Verifique o resultado ou reenvie exatamente a mesma confirmação.',
          }
        }

        return {
          ok: true,
          data: parseCompleteAllocationPayload(
            Boolean(row.replayed),
            row.execution_id,
            row.response_payload,
          ),
        }
      } catch (err) {
        return mapSupabaseError(
          { message: err instanceof Error ? err.message : String(err) },
          'A resposta do servidor foi perdida ao concluir a alocação. Verifique o resultado ou reenvie a mesma alocação.',
        )
      }
    },

    async checkIdempotentCommandResult(
      companyId: string,
      commandType: IdempotentCommandType,
      idempotencyKey: string,
    ): Promise<ServiceResult<ReconciledCommandResult>> {
      try {
        const { data, error } = await client
          .rpc('get_idempotent_command_result', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcReconcileRow[]>()

        if (error) {
          return mapSupabaseError(
            error,
            'Não foi possível verificar se a confirmação anterior foi gravada no banco.',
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

        if (commandType === 'create_acquisition_with_items') {
          return {
            ok: true,
            data: {
              status: 'completed',
              commandType,
              result: parseCreateResponsePayload(true, row.execution_id, row.response_payload),
            },
          }
        }

        return {
          ok: true,
          data: {
            status: 'completed',
            commandType,
            result: parseCompleteAllocationPayload(true, row.execution_id, row.response_payload),
          },
        }
      } catch (err) {
        return mapSupabaseError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível verificar se a confirmação anterior foi gravada no banco.',
        )
      }
    },

    async abandonIdempotentCommand(
      companyId: string,
      commandType: IdempotentCommandType,
      idempotencyKey: string,
    ): Promise<ServiceResult<AbandonCommandResult>> {
      try {
        const { data, error } = await client
          .rpc('abandon_idempotent_command', {
            p_company_id: companyId,
            p_command_type: commandType,
            p_idempotency_key: idempotencyKey,
          })
          .returns<RpcAbandonRow[]>()

        if (error) {
          return mapSupabaseError(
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
              'Resposta incompleta ao cancelar tentativa anterior. A trava foi mantida para evitar duplicação.',
          }
        }

        if (row.outcome === 'completed' && row.execution_id && row.response_payload) {
          if (commandType === 'create_acquisition_with_items') {
            return {
              ok: true,
              data: {
                outcome: 'completed',
                commandType,
                result: parseCreateResponsePayload(true, row.execution_id, row.response_payload),
              },
            }
          }

          return {
            ok: true,
            data: {
              outcome: 'completed',
              commandType,
              result: parseCompleteAllocationPayload(true, row.execution_id, row.response_payload),
            },
          }
        }

        return { ok: true, data: { outcome: 'abandoned' } }
      } catch (err) {
        return mapSupabaseError(
          { message: err instanceof Error ? err.message : String(err) },
          'Não foi possível cancelar a tentativa anterior no servidor. A trava foi mantida para evitar duplicação.',
        )
      }
    },
  }
}
