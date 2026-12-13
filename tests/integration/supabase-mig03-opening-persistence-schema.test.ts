import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

/**
 * Prova do ESQUEMA de persistência da abertura (MIG-03), sem comando de gravação.
 * Cada teste roda numa transação desfeita no fim. Dados sintéticos. Os constraint triggers
 * diferidos são forçados com `set constraints all immediate`.
 */

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)
let client: Client
let sequence = 0

interface Scope {
  readonly user: string
  readonly company: string
}

async function createOwner(name: string): Promise<Scope> {
  const user = randomUUID()
  await client.query('insert into auth.users (id) values ($1)', [user])
  const created = await client.query<{ id: string }>(
    'insert into public.companies (name) values ($1) returning id',
    [name],
  )
  const company = created.rows[0]!.id
  await client.query(
    "insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')",
    [company, user],
  )
  return { user, company }
}

async function createExecution(scope: Scope): Promise<{ id: string; key: string }> {
  sequence += 1
  const key = `abertura-${sequence}-${randomUUID()}`
  const result = await client.query<{ id: string }>(
    `insert into internal.command_executions (company_id, command_type, idempotency_key, actor_user_id,
       request_hash, request_payload, response_payload)
     values ($1, 'confirm_opening', $2, $3, $4, '{}', '{}') returning id`,
    [scope.company, key, scope.user, HASH_A],
  )
  return { id: result.rows[0]!.id, key }
}

interface OpeningOverrides {
  readonly confirmedAt?: string
  readonly referenceDate?: string
  readonly businessDate?: string
}

async function createOpening(scope: Scope, overrides: OpeningOverrides = {}): Promise<string> {
  const execution = await createExecution(scope)
  const result = await client.query<{ id: string }>(
    `insert into public.company_openings (company_id, command_execution_id, idempotency_key, contract_version,
       content_hash, review_context_hash, review_version, reference_date, server_timezone, server_business_date,
       source_kind, source_description, audit_files, confirmed_by, confirmed_at, summary)
     values ($1, $2, $3, 'mig-03-contract.v3', $4, $5, $4 || '.' || $5, $6, 'America/Sao_Paulo', $7,
       'manual_conference', 'Conferência sintética', '[]', $8, coalesce($9::timestamptz, now()), '{}')
     returning id`,
    [
      scope.company,
      execution.id,
      execution.key,
      HASH_A,
      HASH_B,
      overrides.referenceDate ?? '2026-11-18',
      overrides.businessDate ?? '2026-12-01',
      scope.user,
      overrides.confirmedAt ?? null,
    ],
  )
  return result.rows[0]!.id
}

async function createItem(companyId: string, overrides: { readonly status?: string } = {}): Promise<string> {
  const id = randomUUID()
  await client.query(
    `insert into public.inventory_items (id, company_id, sku, category, title, operational_status, recorded_by_source)
     values ($1, $2, $4, 'GPU', 'Peça sintética', $3, 'system')`,
    [id, companyId, overrides.status ?? 'available', `SKU-${id}`],
  )
  return id
}

interface UnitOverrides {
  readonly key?: string
  readonly originKey?: string
  readonly outcome?: string
  readonly itemId?: string | null
  readonly status?: string | null
  readonly costKind?: string | null
  readonly costCents?: number | null
  readonly entryPrecision?: string | null
  readonly entryDate?: string | null
  readonly entryYear?: number | null
  readonly entryMonth?: number | null
  readonly originKind?: 'spreadsheet_row' | 'manual_entry'
}

async function insertUnit(scope: Scope, openingId: string, overrides: UnitOverrides = {}): Promise<string> {
  sequence += 1
  const outcome = overrides.outcome ?? 'kept_in_review'
  const effect = outcome === 'created' || outcome === 'linked'
  const manual = overrides.originKind === 'manual_entry'
  const key = overrides.key ?? `linha-${sequence}#1`
  const result = await client.query<{ id: string }>(
    `insert into public.opening_stock_units (company_id, opening_id, unit_key, unit_origin_key, origin_kind,
       content_sha256, sheet_index, row_number, entry_id, unit_ordinal, provenance, original, outcome, item_id,
       declared_title, declared_category, declared_condition, declared_status, cost_kind, declared_cost_cents,
       entry_date_precision, entry_business_date, entry_competence_year, entry_competence_month)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, $10, '{}', $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
     returning id`,
    [
      scope.company,
      openingId,
      key,
      overrides.originKey ?? `${scope.company}::${HASH_A}::s0::r${sequence}::u1`,
      manual ? 'manual_entry' : 'spreadsheet_row',
      manual ? null : HASH_A,
      manual ? null : 0,
      manual ? null : sequence,
      manual ? `entrada-${sequence}` : null,
      manual ? null : '{"fileName":"estoque.csv"}',
      outcome,
      overrides.itemId === undefined ? null : overrides.itemId,
      effect ? 'Placa' : null,
      effect ? 'GPU' : null,
      effect ? 'used' : null,
      overrides.status === undefined ? (effect ? 'available' : null) : overrides.status,
      overrides.costKind === undefined ? (effect ? 'unknown' : null) : overrides.costKind,
      overrides.costCents ?? null,
      overrides.entryPrecision === undefined ? (effect ? 'unknown' : null) : overrides.entryPrecision,
      overrides.entryDate ?? null,
      overrides.entryYear ?? null,
      overrides.entryMonth ?? null,
    ],
  )
  return result.rows[0]!.id
}

async function insertBalance(
  scope: Scope,
  openingId: string,
  nature: string,
  state: string,
  amount: number,
  extra: { readonly conferred?: boolean; readonly items?: number } = {},
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `insert into public.opening_balances (company_id, opening_id, nature, amount_state, amount_cents,
       conferred_by_user, breakdown_item_count)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [scope.company, openingId, nature, state, amount, extra.conferred ?? true, extra.items ?? 0],
  )
  return result.rows[0]!.id
}

async function insertBreakdownItem(
  scope: Scope,
  openingId: string,
  balanceId: string,
  nature: string,
  key: string,
  amount: number,
): Promise<void> {
  await client.query(
    `insert into public.opening_balance_items (company_id, opening_id, balance_id, nature, item_key, label,
       amount_cents, due_date_precision)
     values ($1, $2, $3, $4, $5, 'Documento sintético', $6, 'unknown')`,
    [scope.company, openingId, balanceId, nature, key, amount],
  )
}

async function createLegacySale(scope: Scope): Promise<string> {
  sequence += 1
  const batch = await client.query<{ id: string }>(
    `insert into public.import_batches (company_id, command_execution_id, idempotency_key, content_hash,
       review_context_hash, review_version, confirmed_by, audit_files, summary)
     values ($1, gen_random_uuid(), $2, $3, $3, $3 || '.' || $3, $4, '[]', '{}') returning id`,
    [scope.company, randomUUID(), HASH_A, scope.user],
  )
  const id = randomUUID()
  await client.query(
    `insert into public.legacy_confirmed_origins (company_id, canonical_origin_key, content_sha256, sheet_index,
       row_number, record_kind, record_id, batch_id, command_execution_id)
     values ($1, $2, $3, 0, $4, 'legacy_sale', $5, $6, gen_random_uuid())`,
    [scope.company, `origin-${sequence}`, HASH_A, sequence, id, batch.rows[0]!.id],
  )
  await client.query(
    `insert into public.legacy_sales_records (id, company_id, batch_id, command_execution_id, canonical_origin_key,
       content_sha256, sheet_index, row_number, file_name, sheet_name, mapping_version, prepared_at, imported_by,
       product_name, normalized_product_name, date_precision, business_date, competence_year, competence_month,
       quantity, unit_cost_cents, unit_sale_price_cents, total_cost_cents, total_revenue_cents,
       unit_cost_zero_confirmed, original_snapshot)
     values ($1, $2, $3, gen_random_uuid(), $4, $5, 0, $6, 'legado.csv', 'Vendas', 'map.v1', now(), $7,
       'Placa', 'placa', 'month_only', null, 2026, 10, 1, 100000, 150000, 100000, 150000, true, '{}')`,
    [id, scope.company, batch.rows[0]!.id, `origin-${sequence}`, HASH_A, sequence, scope.user],
  )
  return id
}

async function createSale(scope: Scope): Promise<string> {
  const id = randomUUID()
  await client.query(
    `insert into public.sales (id, company_id, origin_kind, delivery_date, competence_year, competence_month,
       gross_amount_cents, charged_amount_cents, total_charges_cents, net_revenue_amount_cents, cost_completeness,
       known_cost_item_count, unknown_cost_item_count, total_cost_cents, profit_cents, recorded_by_source,
       command_execution_id)
     values ($1, $2, 'direct', '2026-10-10', 2026, 10, 150000, 150000, 0, 150000, 'complete', 1, 0, 100000, 50000,
       'system', gen_random_uuid())`,
    [id, scope.company],
  )
  return id
}

async function insertDecision(
  scope: Scope,
  openingId: string,
  legacyId: string,
  saleId: string,
  decision: string,
  state: string,
  diverge = false,
): Promise<void> {
  await client.query(
    `insert into public.opening_overlap_decisions (company_id, opening_id, pair_key, legacy_record_id,
       operational_sale_id, decision, state, basis, values_diverge, field_comparisons, acknowledged_pair_keys)
     values ($1, $2, $8, $3, $4, $5, $6, '[]', $7, '[]', '[]')`,
    [scope.company, openingId, legacyId, saleId, decision, state, diverge, `overlap:${legacyId}::${saleId}`],
  )
}

/** Executa, espera falha e desfaz só a instrução para a transação do teste seguir viva. */
async function rejects(sql: () => Promise<unknown>): Promise<{ code?: string; message: string; constraint?: string }> {
  await client.query('savepoint expected_failure')
  try {
    await sql()
  } catch (error) {
    await client.query('rollback to savepoint expected_failure')
    return error as { code?: string; message: string; constraint?: string }
  }
  await client.query('release savepoint expected_failure')
  throw new Error('A instrução deveria ter sido recusada pelo banco.')
}

async function asAuthenticated<T>(userId: string, run: () => Promise<T>): Promise<T> {
  await client.query('set local role authenticated')
  await client.query(
    "select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)",
    [userId, JSON.stringify({ sub: userId, role: 'authenticated' })],
  )
  try {
    return await run()
  } finally {
    // Uma falha dentro de `rejects` já desfez a instrução; fora dela a transação segue viva.
    await client.query('reset role').catch(() => client.query('rollback to savepoint expected_failure').then(() => client.query('reset role')))
  }
}

let scope: Scope
let other: Scope

beforeAll(async () => {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) {
    throw new Error('DATABASE_URL é obrigatória para validar o esquema da abertura da MIG-03.')
  }
  client = new Client({ connectionString })
  await client.connect()
})

afterAll(() => client.end())

beforeEach(async () => {
  await client.query('begin')
  scope = await createOwner('Abertura sintética A')
  other = await createOwner('Abertura sintética B')
})

afterEach(() => client.query('rollback'))

describe('MIG-03 · esquema da abertura · abertura única e imutável', () => {
  it('permite uma abertura por empresa e recusa a segunda, sem apagamento nem correção direta', async () => {
    const opening = await createOpening(scope)
    expect((await rejects(() => createOpening(scope))).constraint).toBe('company_openings_one_per_company')
    // Outra empresa tem a própria abertura.
    await createOpening(other)

    expect((await rejects(() => client.query('update public.company_openings set reference_date = $2 where id = $1', [opening, '2026-11-01']))).code).toBe('42501')
    expect((await rejects(() => client.query('delete from public.company_openings where id = $1', [opening]))).code).toBe('42501')
  })

  it('recusa data de referência futura, corte exclusivo e versão incoerente', async () => {
    expect((await rejects(() => createOpening(scope, { referenceDate: '2026-12-02', businessDate: '2026-12-01' }))).constraint)
      .toBe('company_openings_reference_not_future_check')
    const execution = await createExecution(scope)
    const base = [scope.company, execution.id, execution.key, scope.user]
    expect((await rejects(() => client.query(
      `insert into public.company_openings (company_id, command_execution_id, idempotency_key, contract_version,
         content_hash, review_context_hash, review_version, reference_date, cutoff_semantics, server_timezone,
         server_business_date, source_kind, source_description, audit_files, confirmed_by, summary)
       values ($1, $2, $3, 'mig-03-contract.v3', $5, $5, $5 || '.' || $5, '2026-11-18', 'start_of_day_exclusive',
         'America/Sao_Paulo', '2026-12-01', 'manual_conference', 'x', '[]', $4, '{}')`,
      [...base, HASH_A],
    ))).constraint).toBe('company_openings_cutoff_semantics_check')
    expect((await rejects(() => client.query(
      `insert into public.company_openings (company_id, command_execution_id, idempotency_key, contract_version,
         content_hash, review_context_hash, review_version, reference_date, server_timezone,
         server_business_date, source_kind, source_description, audit_files, confirmed_by, summary)
       values ($1, $2, $3, 'mig-03-contract.v3', $5, $5, 'divergente', '2026-11-18',
         'America/Sao_Paulo', '2026-12-01', 'manual_conference', 'x', '[]', $4, '{}')`,
      [...base, HASH_A],
    ))).constraint).toBe('company_openings_review_version_check')
  })

  it('exige ator membro da mesma empresa e execução de comando existente no commit', async () => {
    const execution = await createExecution(scope)
    expect((await rejects(() => client.query(
      `insert into public.company_openings (company_id, command_execution_id, idempotency_key, contract_version,
         content_hash, review_context_hash, review_version, reference_date, server_timezone,
         server_business_date, source_kind, source_description, audit_files, confirmed_by, summary)
       values ($1, $2, $3, 'mig-03-contract.v3', $5, $5, $5 || '.' || $5, '2026-11-18',
         'America/Sao_Paulo', '2026-12-01', 'manual_conference', 'x', '[]', $4, '{}')`,
      [scope.company, execution.id, execution.key, other.user, HASH_A],
    ))).constraint).toBe('company_openings_confirmed_by_fk')

    await client.query('savepoint orphan_execution')
    await client.query(
      `insert into public.company_openings (company_id, command_execution_id, idempotency_key, contract_version,
         content_hash, review_context_hash, review_version, reference_date, server_timezone,
         server_business_date, source_kind, source_description, audit_files, confirmed_by, summary)
       values ($1, gen_random_uuid(), 'sem-execucao', 'mig-03-contract.v3', $3, $3, $3 || '.' || $3, '2026-11-18',
         'America/Sao_Paulo', '2026-12-01', 'manual_conference', 'x', '[]', $2, '{}')`,
      [scope.company, scope.user, HASH_A],
    )
    expect((await rejects(() => client.query('set constraints all immediate'))).code).toBe('23503')
    await client.query('rollback to savepoint orphan_execution')
  })

  it('sela a abertura: nenhum filho entra fora da transação que a criou', async () => {
    const sealed = await createOpening(scope, { confirmedAt: '2026-12-01T00:00:00Z' })
    expect((await rejects(() => insertUnit(scope, sealed))).code).toBe('42501')
    expect((await rejects(() => insertBalance(scope, sealed, 'cash', 'declared', 1000))).code).toBe('42501')
    expect((await rejects(() => insertDecision(scope, sealed, randomUUID(), randomUUID(), 'keep_unreconciled', 'unreconciled'))).code)
      .toBe('42501')
    expect((await rejects(() => client.query(
      `insert into public.opening_straddling_months (company_id, opening_id, competence_year, competence_month,
         status, user_confirmed, legacy_record_count)
       values ($1, $2, 2026, 11, 'pending_reconciliation', false, 1)`,
      [scope.company, sealed],
    ))).code).toBe('42501')
  })
})

describe('MIG-03 · esquema da abertura · unidades', () => {
  it('registra origem única por empresa e item ligado a uma única origem', async () => {
    const opening = await createOpening(scope)
    const item = await createItem(scope.company)
    await insertUnit(scope, opening, { outcome: 'linked', itemId: item, originKey: 'origem-1' })
    expect((await rejects(() => insertUnit(scope, opening, { originKey: 'origem-1' }))).constraint)
      .toBe('opening_stock_units_origin_key_unique')
    expect((await rejects(() => insertUnit(scope, opening, { outcome: 'linked', itemId: item }))).constraint)
      .toBe('opening_stock_units_company_item_unique')
    const key = 'repetida#1'
    await insertUnit(scope, opening, { key })
    expect((await rejects(() => insertUnit(scope, opening, { key }))).constraint)
      .toBe('opening_stock_units_opening_unit_key_unique')
  })

  it('liga item físico somente quando a unidade foi criada ou vinculada', async () => {
    const opening = await createOpening(scope)
    const item = await createItem(scope.company)
    expect((await rejects(() => insertUnit(scope, opening, { outcome: 'created', itemId: null }))).constraint)
      .toBe('opening_stock_units_outcome_item_check')
    expect((await rejects(() => insertUnit(scope, opening, { outcome: 'kept_in_review', itemId: item }))).constraint)
      .toBe('opening_stock_units_outcome_item_check')
    await insertUnit(scope, opening, { outcome: 'created', itemId: item })
  })

  it('nunca transforma peça reservada em unidade, mas a mantém em revisão', async () => {
    const opening = await createOpening(scope)
    const item = await createItem(scope.company)
    expect((await rejects(() => insertUnit(scope, opening, { outcome: 'created', itemId: item, status: 'reserved' }))).constraint)
      .toBe('opening_stock_units_reserved_stays_in_review_check')
    expect((await rejects(() => insertUnit(scope, opening, { outcome: 'linked', itemId: item, status: 'reserved' }))).constraint)
      .toBe('opening_stock_units_reserved_stays_in_review_check')
    await insertUnit(scope, opening, { outcome: 'kept_in_review', status: 'reserved' })
  })

  it('preserva custo e data desconhecidos como nulos e recusa formas incoerentes', async () => {
    const opening = await createOpening(scope)
    const item = await createItem(scope.company)
    await insertUnit(scope, opening, { outcome: 'created', itemId: item, costKind: 'unknown', entryPrecision: 'unknown' })
    const stored = await client.query(
      'select declared_cost_cents, entry_business_date, entry_competence_year from public.opening_stock_units where item_id = $1',
      [item],
    )
    expect(stored.rows[0]).toEqual({ declared_cost_cents: null, entry_business_date: null, entry_competence_year: null })

    const second = await createItem(scope.company)
    expect((await rejects(() => insertUnit(scope, opening, { outcome: 'created', itemId: second, costKind: 'declared', costCents: null }))).constraint)
      .toBe('opening_stock_units_cost_shape_check')
    expect((await rejects(() => insertUnit(scope, opening, { outcome: 'created', itemId: second, costKind: 'declared', costCents: 0 }))).constraint)
      .toBe('opening_stock_units_declared_cost_cents_check')
    expect((await rejects(() => insertUnit(scope, opening, { outcome: 'created', itemId: second, costKind: 'unknown', costCents: 100 }))).constraint)
      .toBe('opening_stock_units_cost_shape_check')
    expect((await rejects(() => insertUnit(scope, opening, { outcome: 'created', itemId: second, entryPrecision: 'exact_date' }))).constraint)
      .toBe('opening_stock_units_entry_shape_check')
    expect((await rejects(() => insertUnit(scope, opening, { outcome: 'created', itemId: second, entryPrecision: 'month_only', entryDate: '2026-10-01', entryYear: 2026, entryMonth: 10 }))).constraint)
      .toBe('opening_stock_units_entry_shape_check')
    await insertUnit(scope, opening, { outcome: 'created', itemId: second, costKind: 'declared', costCents: 12_345, entryPrecision: 'month_only', entryYear: 2026, entryMonth: 10 })
  })

  it('exige a forma da origem: planilha com hash e linha, manual sem eles', async () => {
    const opening = await createOpening(scope)
    await insertUnit(scope, opening, { originKind: 'manual_entry' })
    expect((await rejects(() => client.query(
      `insert into public.opening_stock_units (company_id, opening_id, unit_key, unit_origin_key, origin_kind,
         content_sha256, unit_ordinal, original, outcome)
       values ($1, $2, 'sem-linha#1', 'sem-linha', 'spreadsheet_row', $3, 1, '{}', 'kept_in_review')`,
      [scope.company, opening, HASH_A],
    ))).constraint).toBe('opening_stock_units_origin_shape_check')
  })

  it('recusa item físico de outra empresa (FK composta)', async () => {
    const opening = await createOpening(scope)
    const foreign = await createItem(other.company)
    expect((await rejects(() => insertUnit(scope, opening, { outcome: 'linked', itemId: foreign }))).constraint)
      .toBe('opening_stock_units_item_fk')
  })
})

describe('MIG-03 · esquema da abertura · saldos', () => {
  it('guarda uma linha por natureza, zero só atestado e nunca negativo', async () => {
    const opening = await createOpening(scope)
    await insertBalance(scope, opening, 'cash', 'declared', 125_000)
    expect((await rejects(() => insertBalance(scope, opening, 'cash', 'declared', 1))).constraint)
      .toBe('opening_balances_company_nature_unique')
    expect((await rejects(() => insertBalance(scope, opening, 'receivable', 'declared', -1))).constraint)
      .toBe('opening_balances_amount_cents_check')
    expect((await rejects(() => insertBalance(scope, opening, 'receivable', 'declared', 0))).constraint)
      .toBe('opening_balances_zero_requires_attestation_check')
    expect((await rejects(() => insertBalance(scope, opening, 'receivable', 'confirmed_zero', 5))).constraint)
      .toBe('opening_balances_zero_requires_attestation_check')
    expect((await rejects(() => insertBalance(scope, opening, 'receivable', 'declared', 5, { conferred: false }))).constraint)
      .toBe('opening_balances_conferred_by_user_check')
    expect((await rejects(() => insertBalance(scope, opening, 'other', 'declared', 5))).constraint)
      .toBe('opening_balances_nature_check')
    await insertBalance(scope, opening, 'receivable', 'confirmed_zero', 0)
    await insertBalance(scope, opening, 'payable', 'declared', 9_999)
    // Outra empresa não disputa a mesma natureza.
    const otherOpening = await createOpening(other)
    await insertBalance(other, otherOpening, 'cash', 'declared', 10)
  })

  it('exige detalhe exato ao total, no commit, e recusa detalhe em caixa', async () => {
    const opening = await createOpening(scope)
    const exact = await insertBalance(scope, opening, 'receivable', 'declared', 30_000, { items: 2 })
    await insertBreakdownItem(scope, opening, exact, 'receivable', 'a', 10_000)
    await insertBreakdownItem(scope, opening, exact, 'receivable', 'b', 20_000)
    await client.query('set constraints all immediate')
    await client.query('set constraints all deferred')

    const off = await insertBalance(scope, opening, 'payable', 'declared', 30_000, { items: 2 })
    await insertBreakdownItem(scope, opening, off, 'payable', 'a', 10_000)
    await insertBreakdownItem(scope, opening, off, 'payable', 'b', 19_999)
    await client.query('savepoint exact_check')
    const mismatch = await rejects(() => client.query('set constraints all immediate'))
    expect(mismatch.code).toBe('23514')
    expect(mismatch.message).toContain('differs from amount')
    await client.query('rollback to savepoint exact_check')

    expect((await rejects(() => insertBalance(scope, opening, 'cash', 'declared', 10, { items: 1 }))).constraint)
      .toBe('opening_balances_breakdown_nature_check')
  })

  it('recusa quantidade de itens divergente do declarado e item de natureza de caixa', async () => {
    const opening = await createOpening(scope)
    await insertBalance(scope, opening, 'payable', 'declared', 500, { items: 2 })
    expect((await rejects(() => client.query('set constraints all immediate'))).message).toContain('declares 2 breakdown items but has 0')

    const otherOpening = await createOpening(other)
    const cash = await insertBalance(other, otherOpening, 'cash', 'declared', 100)
    expect((await rejects(() => insertBreakdownItem(other, otherOpening, cash, 'cash', 'x', 100))).constraint)
      .toBe('opening_balance_items_nature_check')
  })

  it('recusa item de detalhe repetido e vencimento incoerente, sem deduzir dia', async () => {
    const opening = await createOpening(scope)
    const balance = await insertBalance(scope, opening, 'receivable', 'declared', 200, { items: 1 })
    await insertBreakdownItem(scope, opening, balance, 'receivable', 'x', 200)
    expect((await rejects(() => insertBreakdownItem(scope, opening, balance, 'receivable', 'x', 1))).constraint)
      .toBe('opening_balance_items_balance_item_key_unique')
    expect((await rejects(() => client.query(
      `insert into public.opening_balance_items (company_id, opening_id, balance_id, nature, item_key, label,
         amount_cents, due_date_precision, due_competence_year, due_competence_month)
       values ($1, $2, $3, 'receivable', 'y', 'Doc', 1, 'month_only', null, null)`,
      [scope.company, opening, balance],
    ))).constraint).toBe('opening_balance_items_due_shape_check')
  })
})

describe('MIG-03 · esquema da abertura · sobreposição 1:1 e mês atravessado', () => {
  it('aceita vínculo 1:1 e recusa segundo vínculo da mesma linha legada ou da mesma venda', async () => {
    const opening = await createOpening(scope)
    const [legacyA, legacyB] = [await createLegacySale(scope), await createLegacySale(scope)]
    const [saleA, saleB] = [await createSale(scope), await createSale(scope)]
    await insertDecision(scope, opening, legacyA, saleA, 'link_same_fact', 'linked')
    expect((await rejects(() => insertDecision(scope, opening, legacyA, saleB, 'link_same_fact', 'linked'))).constraint)
      .toBe('opening_overlap_decisions_legacy_link_unique')
    expect((await rejects(() => insertDecision(scope, opening, legacyB, saleA, 'link_same_fact', 'linked'))).constraint)
      .toBe('opening_overlap_decisions_sale_link_unique')
    // Decisões que não vinculam não disputam a cardinalidade.
    await insertDecision(scope, opening, legacyA, saleB, 'distinct_occurrences', 'distinct')
    await insertDecision(scope, opening, legacyB, saleA, 'keep_unreconciled', 'unreconciled')
    await insertDecision(scope, opening, legacyB, saleB, 'link_same_fact', 'pending_value_decision', true)
  })

  it('mantém divergência pendente e coerente com a decisão', async () => {
    const opening = await createOpening(scope)
    const legacy = await createLegacySale(scope)
    const sale = await createSale(scope)
    expect((await rejects(() => insertDecision(scope, opening, legacy, sale, 'link_same_fact', 'linked', true))).constraint)
      .toBe('opening_overlap_decisions_decision_state_check')
    expect((await rejects(() => insertDecision(scope, opening, legacy, sale, 'link_same_fact', 'pending_value_decision', false))).constraint)
      .toBe('opening_overlap_decisions_decision_state_check')
    expect((await rejects(() => insertDecision(scope, opening, legacy, sale, 'distinct_occurrences', 'linked'))).constraint)
      .toBe('opening_overlap_decisions_decision_state_check')
  })

  it('mantém as duas fontes consultáveis e protegidas, sem referência cruzada entre empresas', async () => {
    const opening = await createOpening(scope)
    const legacy = await createLegacySale(scope)
    const sale = await createSale(scope)
    await insertDecision(scope, opening, legacy, sale, 'link_same_fact', 'linked')
    expect((await rejects(() => client.query('delete from public.legacy_sales_records where id = $1', [legacy]))).code)
      .toMatch(/23503|42501/)
    expect((await rejects(() => client.query('delete from public.sales where id = $1', [sale]))).code)
      .toMatch(/23503|42501/)

    const foreignLegacy = await createLegacySale(other)
    const foreignSale = await createSale(other)
    expect((await rejects(() => insertDecision(scope, opening, foreignLegacy, sale, 'keep_unreconciled', 'unreconciled'))).constraint)
      .toBe('opening_overlap_decisions_legacy_fk')
    expect((await rejects(() => insertDecision(scope, opening, legacy, foreignSale, 'keep_unreconciled', 'unreconciled'))).constraint)
      .toBe('opening_overlap_decisions_sale_fk')
  })

  it('registra o mês atravessado sem deduzir lado nem entrar no consolidado', async () => {
    const opening = await createOpening(scope)
    const insert = (status: string, confirmed: boolean, note: string | null, extra = '') =>
      client.query(
        `insert into public.opening_straddling_months (company_id, opening_id, competence_year, competence_month,
           status, user_confirmed, reconciliation_note, legacy_record_count ${extra ? ', ' + extra.split('=')[0] : ''})
         values ($1, $2, 2026, 11, $3, $4, $5, 2 ${extra ? ', ' + extra.split('=')[1] : ''})`,
        [scope.company, opening, status, confirmed, note],
      )
    expect((await rejects(() => insert('explicitly_reconciled', true, null))).constraint)
      .toBe('opening_straddling_months_attestation_check')
    expect((await rejects(() => insert('explicitly_reconciled', false, 'Conferido'))).constraint)
      .toBe('opening_straddling_months_attestation_check')
    expect((await rejects(() => insert('pending_reconciliation', false, null, 'side_of_cutoff_deduced=true'))).constraint)
      .toBe('opening_straddling_months_side_of_cutoff_deduced_check')
    expect((await rejects(() => insert('pending_reconciliation', false, null, 'included_in_consolidated_view=true'))).constraint)
      .toBe('opening_straddling_months_included_in_consolidated_view_check')
    await insert('explicitly_reconciled', true, 'Conferido com o responsável')
    expect((await rejects(() => insert('pending_reconciliation', false, null))).constraint)
      .toBe('opening_straddling_months_company_month_unique')
  })
})

describe('MIG-03 · esquema da abertura · isolamento, permissões e eventos', () => {
  it('isola a leitura por empresa e por vínculo owner ativo', async () => {
    const opening = await createOpening(scope)
    await insertBalance(scope, opening, 'cash', 'declared', 1_000)
    const otherOpening = await createOpening(other)
    await insertBalance(other, otherOpening, 'cash', 'declared', 2_000)

    for (const table of ['company_openings', 'opening_balances']) {
      const own = await asAuthenticated(scope.user, () => client.query(`select company_id from public.${table}`))
      expect(own.rows.map((row) => row.company_id)).toEqual([scope.company])
      const theirs = await asAuthenticated(other.user, () => client.query(`select company_id from public.${table}`))
      expect(theirs.rows.map((row) => row.company_id)).toEqual([other.company])
    }

    const stranger = randomUUID()
    await client.query('insert into auth.users (id) values ($1)', [stranger])
    const none = await asAuthenticated(stranger, () => client.query('select id from public.company_openings'))
    expect(none.rows).toEqual([])

    await client.query("update public.company_memberships set status = 'revoked' where company_id = $1", [scope.company])
    const revoked = await asAuthenticated(scope.user, () => client.query('select id from public.company_openings'))
    expect(revoked.rows).toEqual([])
  })

  it('não concede escrita direta a authenticated nem acesso a anon, e expõe apenas confirm_migration_opening para authenticated', async () => {
    const tables = ['company_openings', 'opening_stock_units', 'opening_balances', 'opening_balance_items',
      'opening_overlap_decisions', 'opening_straddling_months']
    const grants = await client.query<{ table_name: string; grantee: string; privilege_type: string }>(
      `select table_name, grantee, privilege_type from information_schema.role_table_grants
       where table_schema = 'public' and table_name = any($1) and grantee in ('PUBLIC', 'anon', 'authenticated')`,
      [tables],
    )
    expect(grants.rows.filter((row) => row.privilege_type !== 'SELECT' || row.grantee !== 'authenticated')).toEqual([])
    expect(new Set(grants.rows.map((row) => row.table_name))).toEqual(new Set(tables))

    const forced = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      'select relname, relrowsecurity, relforcerowsecurity from pg_class where relnamespace = $1::regnamespace and relname = any($2)',
      ['public', tables],
    )
    expect(forced.rows).toHaveLength(tables.length)
    expect(forced.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true)

    const opening = await createOpening(scope)
    await client.query('set local role authenticated')
    const denied = await rejects(() => client.query(
      `insert into public.opening_balances (company_id, opening_id, nature, amount_state, amount_cents, conferred_by_user)
       values ($1, $2, 'cash', 'declared', 1, true)`,
      [scope.company, opening],
    ))
    await client.query('reset role')
    expect(denied.code).toBe('42501')

    const commands = await client.query<{ proname: string; anon: boolean; authenticated: boolean }>(
      `select proname,
         has_function_privilege('anon', oid, 'execute') as anon,
         has_function_privilege('authenticated', oid, 'execute') as authenticated
       from pg_proc where pronamespace = 'public'::regnamespace
         and (proname like '%confirm%opening%' or proname like '%opening%command%' or proname like '%write%opening%')`,
    )
    expect(commands.rows).toEqual([
      { proname: 'confirm_migration_opening', anon: false, authenticated: true },
    ])
  })

  it('aceita o evento de origem de abertura e mantém os tipos existentes', async () => {
    const item = await createItem(scope.company)
    const insertEvent = (type: string) =>
      client.query(
        `insert into public.inventory_item_events (company_id, item_id, event_type, previous_status, new_status,
           business_date, actor_source, summary)
         values ($1, $2, $3, null, 'available', '2026-11-18', 'system', 'Evento sintético')`,
        [scope.company, item, type],
      )
    await insertEvent('opening_recorded')
    await insertEvent('acquired')
    await insertEvent('adjustment_note')
    expect((await rejects(() => insertEvent('opening_fabricated'))).constraint)
      .toBe('inventory_item_events_event_type_check')
  })
})
