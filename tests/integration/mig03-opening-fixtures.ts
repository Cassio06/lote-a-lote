import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Client } from 'pg'
import { parseLegacyBusinessDate, parseMoneyCents } from '../../src/domain/contracts'
import { buildOpeningUnitKey } from '../../src/migration/openingDomain'
import type {
  MigrationOpeningReviewService,
  OpeningStockUnitInput,
  ReviewOpeningInput,
} from '../../src/migration/openingTypes'
import { createSupabaseMigrationOpeningReviewService } from '../../src/migration/supabaseMigrationOpeningReviewService'

/** Dados sintéticos e funções de apoio compartilhadas pelas provas de efetivação da MIG-03. */

export const SHA = 'a'.repeat(64)
export const REFERENCE = '2026-11-18'
export const cents = parseMoneyCents

export interface Scope {
  readonly user: string
  readonly company: string
}

export async function createOwner(client: Client, name: string): Promise<Scope> {
  const user = randomUUID()
  await client.query('insert into auth.users (id) values ($1)', [user])
  const created = await client.query<{ id: string }>('insert into public.companies (name) values ($1) returning id', [name])
  const company = created.rows[0]!.id
  await client.query(
    "insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')",
    [company, user],
  )
  return { user, company }
}

export interface RpcResult<T = unknown> {
  readonly data: T | null
  readonly error: { readonly code?: string; readonly message: string; readonly hint?: string; readonly detail?: string } | null
}

const TABLE_RPCS = new Set([
  'confirm_migration_opening', 'get_idempotent_command_result', 'abandon_idempotent_command',
  'create_acquisition_with_items', 'create_acquisition_with_provenance',
])

/** Chama a RPC com `role authenticated` e a identidade informada, dentro de um savepoint. */
export async function callRpc<T = unknown>(
  client: Client,
  userId: string | null,
  name: string,
  args: Record<string, unknown>,
  tableResult = TABLE_RPCS.has(name),
): Promise<RpcResult<T>> {
  await client.query('savepoint rpc_call')
  try {
    await client.query('set local role authenticated')
    await client.query(
      "select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)",
      [userId ?? '', userId ? JSON.stringify({ sub: userId, role: 'authenticated' }) : ''],
    )
    const names = Object.keys(args)
    const values = Object.values(args).map((value) =>
      value !== null && typeof value === 'object' ? JSON.stringify(value) : value,
    )
    const call = `public.${name}(${names.map((key, index) => `${key} => $${index + 1}`).join(', ')})`
    // Funções `returns table` voltam como lista de linhas, como o PostgREST devolve.
    const result = await client.query<{ data: T }>(
      tableResult
        ? `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) as data from ${call} as t`
        : `select ${call} as data`,
      values,
    )
    await client.query('reset role')
    await client.query('release savepoint rpc_call')
    return { data: result.rows[0]!.data, error: null }
  } catch (error) {
    await client.query('rollback to savepoint rpc_call')
    await client.query('reset role')
    const { code, message, hint, detail } = error as { code?: string; message: string; hint?: string; detail?: string }
    return { data: null, error: { code, message, hint, detail } }
  }
}

export function serviceAs(client: Client, userId: string | null): MigrationOpeningReviewService {
  const rpc = (name: string, args: Record<string, unknown>) => callRpc(client, userId, name, args)
  return createSupabaseMigrationOpeningReviewService({ rpc } as unknown as SupabaseClient)
}

export function unit(company: string, rowNumber: number, overrides: Partial<OpeningStockUnitInput> = {}): OpeningStockUnitInput {
  const rowId = `linha-${rowNumber}`
  const source = { contentSha256: SHA, sheetIndex: 0, rowNumber }
  return {
    unitKey: buildOpeningUnitKey(rowId, 1),
    rowId,
    origin: { kind: 'spreadsheet_row', companyId: company, ...source, unitOrdinal: 1 },
    declaredRowQuantity: 1,
    provenance: {
      ...source,
      fileName: 'estoque.csv',
      sheetName: 'Estoque',
      mappingVersion: 'map.v1',
      preparedAt: '2026-12-11T10:00:00.000Z',
      importedByUserId: null,
      importedAt: '2026-12-11T10:00:00.000Z',
    },
    selected: true,
    disposition: 'create_physical_unit',
    original: { rawProductName: 'Placa', rawQuantity: '1', rawUnitCost: null, rawEntryDate: null },
    title: `Peça sintética ${rowNumber}`,
    category: 'GPU',
    condition: 'used',
    status: 'available',
    unitCost: { kind: 'declared', cents: cents(10_000) },
    entryDate: parseLegacyBusinessDate({ precision: 'exact_date', businessDate: '2026-10-02' }),
    listedPriceCents: null,
    serialNumber: null,
    acknowledgedSuggestionItemIds: [],
    linkTargetItemId: null,
    notes: null,
    ...overrides,
  }
}

export function review(company: string, overrides: Partial<ReviewOpeningInput> = {}): ReviewOpeningInput {
  const balance = { conferredByUser: true, conferenceNote: null, breakdown: null }
  return {
    companyId: company,
    cutoff: { referenceDate: REFERENCE, sourceKind: 'spreadsheet_conference', sourceDescription: 'Conferência sintética' },
    auditFiles: [
      {
        fileName: 'estoque.csv',
        contentSha256: SHA,
        sheetName: 'Estoque',
        sheetIndex: 0,
        mappingVersion: 'map.v1',
        preparedAt: '2026-12-11T10:00:00.000Z',
      },
    ],
    stockUnits: [],
    unselectedCandidateUnitsCount: 0,
    balances: [
      { nature: 'cash', amount: { kind: 'declared', cents: cents(250_000) }, ...balance },
      { nature: 'receivable', amount: { kind: 'declared', cents: cents(80_000) }, ...balance },
      { nature: 'payable', amount: { kind: 'confirmed_zero', confirmedByUser: true }, ...balance },
    ],
    overlapDecisions: [],
    straddlingMonthDecisions: [],
    ...overrides,
  }
}

export async function seedItems(
  client: Client,
  company: string,
  seeds: readonly { title: string; status?: string; serial?: string | null }[],
): Promise<string[]> {
  const rows = seeds.map((seed) => ({
    id: randomUUID(),
    title: seed.title,
    status: seed.status ?? 'available',
    serial: seed.serial ?? null,
  }))
  await client.query(
    `insert into public.inventory_items (id, company_id, sku, category, title, serial_number, condition,
       operational_status, recorded_by_source)
     select id, $2, 'SKU-' || id, 'GPU', title, serial, 'used', status, 'system'
     from jsonb_to_recordset($1::jsonb) as r(id uuid, title text, status text, serial text)`,
    [JSON.stringify(rows), company],
  )
  return rows.map((row) => row.id)
}

export async function createBatch(client: Client, companyId: string, userId: string): Promise<string> {
  const hash = 'b'.repeat(64)
  const result = await client.query<{ id: string }>(
    `insert into public.import_batches (company_id, command_execution_id, idempotency_key, content_hash,
       review_context_hash, review_version, confirmed_by, audit_files, summary)
     values ($1, gen_random_uuid(), $2, $3, $3, $3 || '.' || $3, $4, '[]', '{}') returning id`,
    [companyId, randomUUID(), hash, userId],
  )
  return result.rows[0]!.id
}

let rowSequence = 0

/** Registros legados de venda sintéticos, com a origem canônica da MIG-02. */
export async function seedLegacySales(
  client: Client,
  scope: { company: string; owner: string; batch: string },
  seeds: readonly { label: string; date?: string; year?: number; month?: number; revenue?: number; cost?: number }[],
): Promise<string[]> {
  const rows = seeds.map((seed) => {
    rowSequence += 1
    return {
      id: randomUUID(),
      n: rowSequence,
      label: seed.label,
      precision: seed.date ? 'exact_date' : 'month_only',
      date: seed.date ?? null,
      year: seed.date ? Number(seed.date.slice(0, 4)) : (seed.year ?? 2026),
      month: seed.date ? Number(seed.date.slice(5, 7)) : (seed.month ?? 10),
      revenue: seed.revenue ?? 150_000,
      cost: seed.cost ?? 100_000,
    }
  })
  const source = `jsonb_to_recordset($1::jsonb) as r(id uuid, n int, label text, precision text,
    date date, year int, month int, revenue bigint, cost bigint)`
  const params = [JSON.stringify(rows), scope.company, scope.batch]
  await client.query(
    `insert into public.legacy_confirmed_origins (company_id, canonical_origin_key, content_sha256, sheet_index,
       row_number, record_kind, record_id, batch_id, command_execution_id)
     select $2, 'origin-' || n, '${SHA}', 0, n, 'legacy_sale', id, $3, gen_random_uuid() from ${source}`,
    params,
  )
  await client.query(
    `insert into public.legacy_sales_records (id, company_id, batch_id, command_execution_id, canonical_origin_key,
       content_sha256, sheet_index, row_number, file_name, sheet_name, mapping_version, prepared_at, imported_by,
       product_name, normalized_product_name, date_precision, business_date, competence_year, competence_month,
       quantity, unit_cost_cents, unit_sale_price_cents, total_cost_cents, total_revenue_cents,
       unit_cost_zero_confirmed, original_snapshot)
     select id, $2, $3, gen_random_uuid(), 'origin-' || n, '${SHA}', 0, n, 'legado.csv', 'Vendas', 'map.v1', now(), $4,
       label, internal.normalize_migration_text_token(label), precision, date, year, month,
       1, cost, revenue, cost, revenue, true, '{}' from ${source}`,
    [...params, scope.owner],
  )
  return rows.map((row) => row.id)
}

/** Vendas operacionais sintéticas já entregues, uma unidade vendida por título. */
export async function seedSales(
  client: Client,
  company: string,
  seeds: readonly { titles: readonly string[]; date: string; revenue?: number; cost?: number }[],
): Promise<string[]> {
  const sales = seeds.map((seed) => ({
    id: randomUUID(),
    date: seed.date,
    titles: seed.titles,
    revenue: seed.revenue ?? 150_000,
    cost: seed.cost ?? 100_000,
  }))
  const lines = sales.flatMap((sale) =>
    sale.titles.map((title, index) => ({
      item: randomUUID(),
      sale: sale.id,
      title,
      line: index + 1,
      date: sale.date,
      revenue: index === 0 ? sale.revenue : 0,
      cost: index === 0 ? sale.cost : 0,
    })),
  )
  await client.query(
    `insert into public.sales (id, company_id, origin_kind, delivery_date, competence_year, competence_month,
       gross_amount_cents, charged_amount_cents, total_charges_cents, net_revenue_amount_cents, cost_completeness,
       known_cost_item_count, unknown_cost_item_count, total_cost_cents, profit_cents, recorded_by_source,
       command_execution_id)
     select id, $2, 'direct', date, extract(year from date), extract(month from date), revenue, revenue, 0, revenue,
       'complete', 1, 0, cost, revenue - cost, 'system', gen_random_uuid()
     from jsonb_to_recordset($1::jsonb) as r(id uuid, date date, revenue bigint, cost bigint)`,
    [JSON.stringify(sales), company],
  )
  const lineSource = `jsonb_to_recordset($1::jsonb) as r(item uuid, sale uuid, title text, line int, date date,
    revenue bigint, cost bigint)`
  await client.query(
    `insert into public.inventory_items (id, company_id, sku, category, title, operational_status, recorded_by_source, version)
     select item, $2, 'VENDIDO-' || item, 'GPU', title, 'sold', 'system', 2 from ${lineSource}`,
    [JSON.stringify(lines), company],
  )
  await client.query(
    `insert into public.sale_lines (company_id, sale_id, line_order, item_id, sku, title, category, condition,
       item_version_after_sale, gross_amount_cents, charged_amount_cents, allocated_charges_cents,
       net_revenue_amount_cents, cost_state, cost_origin, allocated_cost_cents, total_cost_cents, profit_cents,
       delivery_date, competence_year, competence_month)
     select $2, sale, line, item, 'VENDIDO-' || item, title, 'GPU', 'used', 2, revenue, revenue, 0, revenue,
       'known', 'acquisition_allocation', cost, cost, revenue - cost, date, extract(year from date), extract(month from date)
     from ${lineSource}`,
    [JSON.stringify(lines), company],
  )
  return sales.map((sale) => sale.id)
}

/** Contagem de linhas das tabelas que a abertura NÃO pode alterar. */
export const UNTOUCHED_TABLES = [
  'public.legacy_sales_records',
  'public.legacy_period_expenses',
  'public.legacy_confirmed_origins',
  'public.sales',
  'public.sale_lines',
  'public.sale_adjustments',
  'public.cash_entries',
  'public.acquisitions',
  'public.reservations',
  'public.exchanges',
] as const

export async function snapshotUntouched(client: Client, company: string): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {}
  for (const table of UNTOUCHED_TABLES) {
    const result = await client.query<{ digest: string }>(
      `select coalesce(md5(string_agg(t::text, '|' order by t::text)), 'vazio') as digest
       from ${table} t where t.company_id = $1`,
      [company],
    )
    snapshot[table] = result.rows[0]!.digest
  }
  const obligations = await client.query<{ digest: string }>(
    `select coalesce(md5(string_agg(t::text, '|' order by t::text)), 'vazio') as digest
     from public.financial_obligations t where t.company_id = $1`,
    [company],
  )
  snapshot['public.financial_obligations'] = obligations.rows[0]!.digest
  return snapshot
}

export interface Harness {
  readonly client: Client
  readonly owner: () => string
  readonly company: () => string
}

export interface ReceiptPayload {
  readonly openingId: string
  readonly executionId: string
  readonly reviewVersion: string
  readonly counters: Record<string, number>
  readonly nonEffects: Record<string, number>
  readonly units: readonly { unitKey: string; unitOriginKey: string; outcome: string; itemId: string | null; sku: string | null }[]
  readonly balances: readonly { balanceId: string; nature: string; amountCents: number }[]
  readonly overlapDecisions: readonly { decisionId: string; pairKey: string; state: string }[]
  readonly straddlingMonths: readonly { monthId: string; competenceYear: number; competenceMonth: number; status: string }[]
}

export interface Confirmed {
  readonly replayed: boolean
  readonly execution_id: string
  readonly response_payload: ReceiptPayload
}

export function rowOf(result: RpcResult<unknown>): Confirmed {
  if (result.error) {
    throw new Error(`${result.error.code}: ${result.error.message} ${result.error.hint ?? ''}`)
  }
  const data = result.data as unknown
  return (Array.isArray(data) ? data[0] : data) as Confirmed
}

export async function reviewVersionFor(harness: Harness, input: ReviewOpeningInput, as = harness.owner()): Promise<string> {
  const result = await serviceAs(harness.client, as).reviewOpening(input)
  if (!result.ok) {
    throw new Error(`${result.code}: ${result.message}`)
  }
  return result.data.reviewVersion
}

export async function confirmFor(
  harness: Harness,
  input: ReviewOpeningInput,
  options: { key?: string; version?: string; as?: string | null; effect?: boolean; company?: string } = {},
): Promise<RpcResult<Confirmed[]>> {
  const version = options.version ?? (await reviewVersionFor(harness, input, options.as ?? harness.owner()))
  return callRpc<Confirmed[]>(
    harness.client,
    options.as === undefined ? harness.owner() : options.as,
    'confirm_migration_opening',
    {
      p_company_id: options.company ?? harness.company(),
      p_idempotency_key: options.key ?? `abertura-${randomUUID()}`,
      p_expected_review_version: version,
      p_user_confirmed_effect: options.effect ?? true,
      p_review: input,
    },
  )
}

export async function countRows(client: Client, sql: string, params: unknown[]): Promise<number> {
  const result = await client.query<{ n: string }>(`select count(*) as n from ${sql}`, params)
  return Number(result.rows[0]!.n)
}
