import type { SupabaseClient } from '@supabase/supabase-js'
import {
  parseMoneyCents,
  type AcquisitionType,
  type ItemOperationalStatus,
  type MoneyCents,
} from '../domain/contracts'
import type { FinancialObligationOrigin, FinancialObligationStatus } from '../domain/finance'
import { buildBi03AcquisitionPerformance } from './bi03Domain'
import type {
  Bi03AnalyticsService,
  Bi03CommitmentKind,
  Bi03Dataset,
  Bi03PerformanceReport,
  Bi03Query,
  Bi03ReadGap,
  Bi03ReservationStatus,
} from './bi03Types'
import { mapSupabaseAnalyticsError, normalizeOperationalDatasetPayload } from './supabaseAnalyticsService'
import type { AnalyticsResult, UnitCostBasisState } from './types'

/** Entidades por coleção pedidas ao servidor (o servidor aceita de 1 a 20000). */
export const BI03_DEFAULT_MAX_ROWS = 5000

export interface SupabaseBi03ServiceOptions {
  readonly maxRows?: number
}

interface RawBi03Acquisition {
  readonly acquisition_id: string
  readonly title: string
  readonly acquisition_type: AcquisitionType
  readonly competence_date: string
  readonly contracted_amount_cents: string | null
  readonly counterparty_name: string | null
}

interface RawBi03Obligation {
  readonly obligation_id: string
  readonly origin_acquisition_id: string | null
  readonly origin: FinancialObligationOrigin
  readonly original_amount_cents: string
  readonly status: FinancialObligationStatus
  readonly due_date: string | null
  readonly settlements: readonly {
    readonly settlement_id: string
    readonly cash_entry_id: string | null
    readonly settlement_date: string
    readonly amount_cents: string
  }[]
}

interface RawBi03Item {
  readonly item_id: string
  readonly title: string
  readonly origin_acquisition_id: string | null
  readonly origin_exchange_id: string | null
  readonly operational_status: ItemOperationalStatus
  readonly carried_cost_cents: string | null
  readonly exit_date: string | null
  readonly listed_price_cents: string | null
}

interface RawBi03Receivable {
  readonly receivable_id: string
  readonly sale_id: string
  readonly open_amount_cents: string
  readonly due_date: string | null
}

interface RawBi03Exchange {
  readonly exchange_id: string
  readonly exchange_date: string
  readonly origin_acquisition_id: string | null
  readonly delivered_item_ids: readonly string[]
  readonly received_item_ids: readonly string[]
}

interface RawBi03Reservation {
  readonly reservation_id: string
  readonly status: Bi03ReservationStatus
  readonly retention_confirmed: boolean
  readonly release_date: string | null
  readonly item_ids: readonly string[]
}

interface RawBi03Commitment {
  readonly commitment_id: string
  readonly kind: Bi03CommitmentKind
  readonly amount_cents: string
  readonly acquisition_id: string | null
  readonly sale_id: string | null
}

const COLLECTIONS = [
  'acquisitions',
  'obligations',
  'items',
  'sale_units',
  'receivables',
  'adjustments',
  'charge_recoveries',
  'disposals',
  'cash_entries',
  'exchanges',
  'reservations',
  'commitments',
  'truncated_collections',
  'read_gaps',
] as const

const EXITED: ReadonlySet<ItemOperationalStatus> = new Set<ItemOperationalStatus>(['sold', 'traded', 'discarded', 'own_use'])

class Bi03PayloadError extends Error {}

function money(value: string): MoneyCents {
  return parseMoneyCents(value)
}

function optionalMoney(value: string | null): MoneyCents | null {
  return value === null ? null : parseMoneyCents(value)
}

function costBasis(carried: MoneyCents | null): UnitCostBasisState {
  if (carried === null) return 'unknown'
  return carried === 0 ? 'confirmed_zero' : 'known_positive'
}

/**
 * Converte a resposta de `query_bi03_acquisition_dataset`. Resposta de outra empresa ou sem alguma
 * coleção é descartada: coleção ausente nunca vale como coleção vazia.
 */
export function buildBi03DatasetFromPayload(companyId: string, raw: unknown): Bi03Dataset {
  const payload = raw as Readonly<Record<string, unknown>> | null
  if (
    !payload ||
    typeof payload !== 'object' ||
    payload.company_id !== companyId ||
    typeof payload.business_date !== 'string' ||
    typeof payload.timezone !== 'string' ||
    COLLECTIONS.some((name) => !Array.isArray(payload[name]))
  ) {
    throw new Bi03PayloadError('Resposta da BI-03 inválida, incompleta ou de outra empresa; a leitura foi descartada.')
  }
  const rows = <Row>(name: (typeof COLLECTIONS)[number]): readonly Row[] => payload[name] as readonly Row[]

  const readGaps: Bi03ReadGap[] = rows<{ code: string; count: number | string; sample_ids: readonly string[] }>(
    'read_gaps',
  ).map((gap) => ({ code: gap.code, count: Number(gap.count), sampleIds: gap.sample_ids }))
  const truncated = rows<string>('truncated_collections')
  if (truncated.length > 0) {
    readGaps.push({ code: 'collection_truncated', count: truncated.length, sampleIds: truncated })
  }

  return {
    readCompleteness: readGaps.length === 0 ? 'complete' : 'partial',
    readGaps,
    companyId,
    businessDate: payload.business_date,
    timezone: payload.timezone,
    operational: normalizeOperationalDatasetPayload(payload),
    acquisitions: rows<RawBi03Acquisition>('acquisitions').map((row) => ({
      acquisitionId: row.acquisition_id,
      title: row.title,
      acquisitionType: row.acquisition_type,
      competenceDate: row.competence_date,
      contractedAmountCents: optionalMoney(row.contracted_amount_cents),
      counterpartyName: row.counterparty_name,
    })),
    obligations: rows<RawBi03Obligation>('obligations').map((row) => ({
      obligationId: row.obligation_id,
      originAcquisitionId: row.origin_acquisition_id,
      origin: row.origin,
      originalAmountCents: money(row.original_amount_cents),
      status: row.status,
      dueDate: row.due_date,
      settlements: row.settlements.map((settlement) => ({
        settlementId: settlement.settlement_id,
        // Baixa sem lançamento já vem declarada em `read_gaps`; o marcador não casa com nenhum caixa.
        cashEntryId: settlement.cash_entry_id ?? `missing:${settlement.settlement_id}`,
        settlementDate: settlement.settlement_date,
        amountCents: money(settlement.amount_cents),
      })),
    })),
    items: rows<RawBi03Item>('items').map((row) => {
      const carried = optionalMoney(row.carried_cost_cents)
      // Preço anunciado é a única base persistida de saída e vale só para o que está em estoque.
      const listed = EXITED.has(row.operational_status) ? null : optionalMoney(row.listed_price_cents)
      return {
        itemId: row.item_id,
        title: row.title,
        originAcquisitionId: row.origin_acquisition_id,
        originExchangeId: row.origin_exchange_id,
        operationalStatus: row.operational_status,
        costBasis: costBasis(carried),
        carriedCostCents: carried,
        exitDate: row.exit_date,
        estimatedExitValueCents: listed,
        estimateBasis: listed === null ? null : 'listed_price',
      }
    }),
    receivables: rows<RawBi03Receivable>('receivables').map((row) => ({
      receivableId: row.receivable_id,
      saleId: row.sale_id,
      openAmountCents: money(row.open_amount_cents),
      dueDate: row.due_date,
    })),
    exchanges: rows<RawBi03Exchange>('exchanges').map((row) => ({
      exchangeId: row.exchange_id,
      exchangeDate: row.exchange_date,
      originAcquisitionId: row.origin_acquisition_id,
      deliveredItemIds: row.delivered_item_ids,
      receivedItemIds: row.received_item_ids,
    })),
    reservations: rows<RawBi03Reservation>('reservations').map((row) => ({
      reservationId: row.reservation_id,
      status: row.status,
      retentionConfirmed: row.retention_confirmed,
      releaseDate: row.release_date,
      itemIds: row.item_ids,
    })),
    commitments: rows<RawBi03Commitment>('commitments').map((row) => ({
      commitmentId: row.commitment_id,
      kind: row.kind,
      amountCents: money(row.amount_cents),
      acquisitionId: row.acquisition_id,
      saleId: row.sale_id,
    })),
  }
}

function isIsoDay(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value)
}

function queryError(query: Bi03Query | undefined): string | null {
  const bounds = [query?.acquiredFrom, query?.acquiredTo]
  for (const bound of bounds) {
    if (bound === undefined) continue
    if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(bound) || !isIsoDay(bound)) {
      return 'Informe o recorte de aquisições como data AAAA-MM-DD válida.'
    }
  }
  if (query?.acquiredFrom && query.acquiredTo && query.acquiredFrom > query.acquiredTo) {
    return 'O início do recorte não pode ser posterior ao fim.'
  }
  return null
}

/**
 * Adaptador Supabase de `Bi03AnalyticsService`: uma chamada devolve o snapshot dos fatos da empresa e
 * todo cálculo, atribuição e ranking continuam em `buildBi03AcquisitionPerformance`. Coleção truncada
 * ou prova que não fecha rebaixa a leitura para `partial`.
 */
export function createSupabaseBi03AnalyticsService(
  client: SupabaseClient,
  options: SupabaseBi03ServiceOptions = {},
): Bi03AnalyticsService {
  const requested = options.maxRows
  const maxRows =
    requested !== undefined && Number.isSafeInteger(requested)
      ? Math.min(20000, Math.max(1, requested))
      : BI03_DEFAULT_MAX_ROWS

  return {
    async queryPerformance(companyId: string, query?: Bi03Query): Promise<AnalyticsResult<Bi03PerformanceReport>> {
      const normalizedCompanyId = companyId.trim()
      if (!normalizedCompanyId) {
        return { ok: false, code: 'validation', message: 'Selecione uma empresa válida para consultar as aquisições.' }
      }
      const invalid = queryError(query)
      if (invalid !== null) return { ok: false, code: 'validation', message: invalid }

      try {
        const { data, error } = await client.rpc('query_bi03_acquisition_dataset', {
          p_company_id: normalizedCompanyId,
          p_max_rows: maxRows,
        })
        if (error) return mapSupabaseAnalyticsError(error)
        const dataset = buildBi03DatasetFromPayload(normalizedCompanyId, data)
        return { ok: true, data: buildBi03AcquisitionPerformance(dataset, query) }
      } catch (error) {
        return mapSupabaseAnalyticsError({ message: error instanceof Error ? error.message : String(error), local: true })
      }
    },
  }
}
