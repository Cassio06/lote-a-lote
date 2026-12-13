import { createHash, randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { parseLegacyBusinessDate, parseMoneyCents } from '../../src/domain/contracts'
import type { ExistingLegacyRecordSummary } from '../../src/migration/confirmationTypes'
import { buildOpeningUnitKey, evaluateOpeningReview } from '../../src/migration/openingDomain'
import {
  OPENING_LIMITS,
  type ExistingStockUnitSummary,
  type MigrationOpeningReviewService,
  type OpeningStockUnitInput,
  type OperationalSaleSummary,
  type ReviewOpeningInput,
  type ReviewOpeningResult,
} from '../../src/migration/openingTypes'
import { createSupabaseMigrationOpeningReviewService } from '../../src/migration/supabaseMigrationOpeningReviewService'

/**
 * Cada teste roda numa transação desfeita no fim. O serviço real fala com as RPCs reais, com
 * `role authenticated` e a identidade da sessão, sem deixar dados no banco efêmero.
 */

const SHA = 'a'.repeat(64)
const REFERENCE = '2026-11-18'
const cents = parseMoneyCents
let client: Client
let owner = ''
let company = ''
let otherOwner = ''
let otherCompany = ''
let batch = ''
let rowSequence = 0

function serviceAs(userId: string | null): MigrationOpeningReviewService {
  const rpc = async (name: string, args: Record<string, unknown>) => {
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
      const result = await client.query<{ data: unknown }>(
        `select public.${name}(${names.map((key, index) => `${key} => $${index + 1}`).join(', ')}) as data`,
        values,
      )
      await client.query('reset role')
      return { data: result.rows[0]!.data, error: null }
    } catch (error) {
      await client.query('rollback to savepoint rpc_call')
      const { code, message } = error as { code?: string; message: string }
      return { data: null, error: { code, message } }
    }
  }
  return createSupabaseMigrationOpeningReviewService({ rpc } as unknown as SupabaseClient)
}

async function createOwner(name: string): Promise<{ user: string; company: string }> {
  const user = randomUUID()
  await client.query('insert into auth.users (id) values ($1)', [user])
  const created = await client.query<{ id: string }>(
    'insert into public.companies (name) values ($1) returning id',
    [name],
  )
  const companyId = created.rows[0]!.id
  await client.query(
    "insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')",
    [companyId, user],
  )
  return { user, company: companyId }
}

async function createBatch(companyId: string, userId: string): Promise<string> {
  const hash = 'b'.repeat(64)
  const result = await client.query<{ id: string }>(
    `insert into public.import_batches (company_id, command_execution_id, idempotency_key, content_hash,
       review_context_hash, review_version, confirmed_by, audit_files, summary)
     values ($1, gen_random_uuid(), $2, $3, $3, $3 || '.' || $3, $4, '[]', '{}') returning id`,
    [companyId, randomUUID(), hash, userId],
  )
  return result.rows[0]!.id
}

interface LegacySeed {
  readonly label: string
  readonly year?: number
  readonly month?: number
  readonly date?: string
  readonly revenue?: number
  readonly cost?: number
  readonly quantity?: number
  readonly kind?: 'sale' | 'expense'
}

/** Insere registros legados sintéticos, com a origem canônica exigida pela MIG-02. */
async function seedLegacy(seeds: readonly LegacySeed[], scope = { company, owner, batch }): Promise<string[]> {
  const rows = seeds.map((seed) => {
    rowSequence += 1
    return {
      id: randomUUID(),
      n: rowSequence,
      kind: seed.kind ?? 'sale',
      label: seed.label,
      precision: seed.date ? 'exact_date' : 'month_only',
      date: seed.date ?? null,
      year: seed.date ? Number(seed.date.slice(0, 4)) : (seed.year ?? 2026),
      month: seed.date ? Number(seed.date.slice(5, 7)) : (seed.month ?? 10),
      revenue: seed.revenue ?? 150_000,
      cost: seed.cost ?? 100_000,
      quantity: seed.quantity ?? 1,
    }
  })
  const source = `jsonb_to_recordset($1::jsonb) as r(id uuid, n int, kind text, label text, precision text,
    date date, year int, month int, revenue bigint, cost bigint, quantity int)`
  const params = [JSON.stringify(rows), scope.company, scope.batch]
  await client.query(
    `insert into public.legacy_confirmed_origins (company_id, canonical_origin_key, content_sha256, sheet_index,
       row_number, record_kind, record_id, batch_id, command_execution_id)
     select $2, 'origin-' || n, '${SHA}', 0, n, 'legacy_' || kind, id, $3, gen_random_uuid() from ${source}`,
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
       quantity, cost, revenue, cost * quantity, revenue * quantity, true, '{}' from ${source} where kind = 'sale'`,
    [...params, scope.owner],
  )
  await client.query(
    `insert into public.legacy_period_expenses (id, company_id, batch_id, command_execution_id, canonical_origin_key,
       content_sha256, sheet_index, row_number, file_name, sheet_name, mapping_version, prepared_at, imported_by,
       label, normalized_label, input_mode, resolved_amount_cents, accepted_by_user, date_precision, business_date,
       competence_year, competence_month, original_snapshot)
     select id, $2, $3, gen_random_uuid(), 'origin-' || n, '${SHA}', 0, n, 'legado.csv', 'Despesas', 'map.v1', now(), $4,
       label, internal.normalize_migration_text_token(label), 'fixed_amount', cost, true, precision, date, year, month,
       '{}' from ${source} where kind = 'expense'`,
    [...params, scope.owner],
  )
  return rows.map((row) => row.id)
}

interface SaleSeed {
  readonly titles: readonly string[]
  readonly date: string
  readonly revenue?: number
  readonly cost?: number | null
}

/** Insere vendas sintéticas já entregues, uma unidade vendida por título. */
async function seedSales(seeds: readonly SaleSeed[], companyId = company): Promise<string[]> {
  const sales = seeds.map((seed) => ({
    id: randomUUID(),
    date: seed.date,
    titles: seed.titles,
    revenue: seed.revenue ?? 150_000,
    cost: seed.cost === undefined ? 100_000 : seed.cost,
  }))
  const lines = sales.flatMap((sale) =>
    sale.titles.map((title, index) => ({
      item: randomUUID(),
      sale: sale.id,
      title,
      line: index + 1,
      date: sale.date,
      revenue: index === 0 ? sale.revenue : 0,
      cost: sale.cost === null ? null : index === 0 ? sale.cost : 0,
    })),
  )
  await client.query(
    `insert into public.sales (id, company_id, origin_kind, delivery_date, competence_year, competence_month,
       gross_amount_cents, charged_amount_cents, total_charges_cents, net_revenue_amount_cents, cost_completeness,
       known_cost_item_count, unknown_cost_item_count, total_cost_cents, profit_cents, recorded_by_source,
       command_execution_id)
     select id, $2, 'direct', date, extract(year from date), extract(month from date), revenue, revenue, 0, revenue,
       case when cost is null then 'unknown' else 'complete' end,
       case when cost is null then 0 else 1 end, case when cost is null then 1 else 0 end,
       cost, revenue - cost, 'system', gen_random_uuid()
     from jsonb_to_recordset($1::jsonb) as r(id uuid, date date, revenue bigint, cost bigint)`,
    [JSON.stringify(sales), companyId],
  )
  const lineSource = `jsonb_to_recordset($1::jsonb) as r(item uuid, sale uuid, title text, line int, date date,
    revenue bigint, cost bigint)`
  await client.query(
    `insert into public.inventory_items (id, company_id, sku, category, title, operational_status, recorded_by_source, version)
     select item, $2, 'VENDIDO-' || item, 'GPU', title, 'sold', 'system', 2 from ${lineSource}`,
    [JSON.stringify(lines), companyId],
  )
  await client.query(
    `insert into public.sale_lines (company_id, sale_id, line_order, item_id, sku, title, category, condition,
       item_version_after_sale, gross_amount_cents, charged_amount_cents, allocated_charges_cents,
       net_revenue_amount_cents, cost_state, cost_origin, allocated_cost_cents, total_cost_cents, profit_cents,
       delivery_date, competence_year, competence_month)
     select $2, sale, line, item, 'VENDIDO-' || item, title, 'GPU', 'used', 2, revenue, revenue, 0, revenue,
       case when cost is null then 'unknown' else 'known' end,
       case when cost is null then 'unknown' else 'acquisition_allocation' end,
       cost, cost, revenue - cost, date, extract(year from date), extract(month from date) from ${lineSource}`,
    [JSON.stringify(lines), companyId],
  )
  return sales.map((sale) => sale.id)
}

interface ItemSeed {
  readonly title: string
  readonly status?: string
  readonly serial?: string | null
  readonly cost?: number | null
  readonly entryDate?: string | null
}

async function seedItems(seeds: readonly ItemSeed[], companyId = company): Promise<string[]> {
  const rows = seeds.map((seed) => ({
    id: randomUUID(),
    title: seed.title,
    status: seed.status ?? 'available',
    serial: seed.serial ?? null,
    cost: seed.cost ?? null,
    entry: seed.entryDate ?? null,
  }))
  await client.query(
    `insert into public.inventory_items (id, company_id, sku, category, title, serial_number, condition,
       operational_status, allocated_cost_cents, entry_date, recorded_by_source)
     select id, $2, 'SKU-' || id, 'GPU', title, serial, 'used', status, cost, entry, 'system'
     from jsonb_to_recordset($1::jsonb) as r(id uuid, title text, status text, serial text, cost bigint, entry date)`,
    [JSON.stringify(rows), companyId],
  )
  return rows.map((row) => row.id)
}

function unit(rowNumber: number, overrides: Partial<OpeningStockUnitInput> = {}): OpeningStockUnitInput {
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

function review(overrides: Partial<ReviewOpeningInput> = {}): ReviewOpeningInput {
  const balance = { conferredByUser: true, conferenceNote: null, breakdown: null }
  return {
    companyId: company,
    cutoff: {
      referenceDate: REFERENCE,
      sourceKind: 'spreadsheet_conference',
      sourceDescription: 'Conferência sintética',
    },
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

async function reviewAsOwner(input: ReviewOpeningInput): Promise<ReviewOpeningResult> {
  const result = await serviceAs(owner).reviewOpening(input)
  if (!result.ok) {
    throw new Error(`${result.code}: ${result.message}`)
  }
  return result.data
}

/** Lê as listas completas da empresa para a avaliação de referência, sem contexto indexado. */
async function loadReferenceLists() {
  const legacy = await client.query(
    `select id, 'legacy_sale' as kind, product_name as label, date_precision, business_date::text as date,
       competence_year as year, competence_month as month, total_revenue_cents as revenue, total_cost_cents as cost
     from public.legacy_sales_records where company_id = $1
     union all
     select id, 'legacy_expense', label, date_precision, business_date::text, competence_year, competence_month, null, null
     from public.legacy_period_expenses where company_id = $1`,
    [company],
  )
  const sales = await client.query(
    `select s.id, s.delivery_date::text as date, s.charged_amount_cents as revenue, s.total_cost_cents as cost,
       array(select title from public.sale_lines l where l.sale_id = s.id order by line_order) as titles
     from public.sales s where s.company_id = $1`,
    [company],
  )
  const items = await client.query(
    `select id, sku, title, condition, operational_status, serial_number, version, allocated_cost_cents,
       entry_date::text as entry_date from public.inventory_items where company_id = $1`,
    [company],
  )
  const money = (value: string | null) => (value === null ? null : cents(value))
  return {
    existingLegacyRecords: legacy.rows.map(
      (row): ExistingLegacyRecordSummary => ({
        recordId: row.id,
        recordKind: row.kind,
        companyId: company,
        canonicalOriginKey: '',
        provenance: unit(1).provenance!,
        productOrLabel: row.label,
        competence: parseLegacyBusinessDate({
          precision: row.date_precision,
          businessDate: row.date,
          competenceYear: row.year,
          competenceMonth: row.month,
        }),
        quantity: 1,
        unitCostCents: null,
        unitSalePriceCents: null,
        totalCostCents: money(row.cost),
        totalRevenueCents: money(row.revenue),
        expenseAmountCents: null,
        expensePercentBasisPoints: null,
      }),
    ),
    operationalSales: sales.rows.map(
      (row): OperationalSaleSummary => ({
        saleId: row.id,
        companyId: company,
        businessDate: row.date,
        itemTitles: row.titles,
        totalRevenueCents: cents(row.revenue),
        totalCostCents: money(row.cost),
      }),
    ),
    existingStockUnits: items.rows.map(
      (row): ExistingStockUnitSummary => ({
        itemId: row.id,
        companyId: company,
        sku: row.sku,
        title: row.title,
        condition: row.condition,
        operationalStatus: row.operational_status,
        serialNumber: row.serial_number,
        version: row.version,
        allocatedCostCents: money(row.allocated_cost_cents),
        entryDate: row.entry_date,
        openingUnitOriginKey: null,
      }),
    ),
  }
}

/** A revisão do servidor tem de ser a mesma da avaliação pura sobre as listas completas. */
async function expectParityWithLists(input: ReviewOpeningInput): Promise<ReviewOpeningResult> {
  const actual = await reviewAsOwner(input)
  const { operationalSalesWithAdjustmentsCount, ...digest } = actual.historyDigest
  const expected = evaluateOpeningReview(input, {
    ...(await loadReferenceLists()),
    serverBusinessDate: actual.resolvedServerBusinessDate,
    lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
  })
  expect(operationalSalesWithAdjustmentsCount).toEqual(expect.any(Number))
  expect(digest).toEqual(expected.historyDigest)
  expect(actual.effectSummary).toEqual(expected.effectSummary)
  expect(actual.consolidatedPreview).toEqual(expected.consolidatedPreview)
  expect(actual.lookupCoverage).toEqual(expected.lookupCoverage)
  expect(actual.pendingItems).toEqual(expected.pendingItems)
  expect(actual.canConfirm).toBe(expected.canConfirm)
  return actual
}

beforeAll(async () => {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) {
    throw new Error('DATABASE_URL é obrigatória para validar a revisão da MIG-03.')
  }
  client = new Client({ connectionString })
  await client.connect()
})

afterAll(() => client.end())

beforeEach(async () => {
  await client.query('begin')
  ;({ user: owner, company } = await createOwner('Abertura sintética A'))
  ;({ user: otherOwner, company: otherCompany } = await createOwner('Abertura sintética B'))
  batch = await createBatch(company, owner)
})

afterEach(() => client.query('rollback'))

describe('BI-04 · Entradas da prova mensal', () => {
  async function readSource(companyId: string, source: 'operational' | 'legacy', month = 10) {
    const { rows } = await client.query<{
      combined: {
        status: string
        activityFingerprint: string
        pairingInputsFingerprint: string
        combinedFingerprint: string
        activityFactCount: number
      }
      original: string
    }>(
      `select internal.compute_bi04_monthly_source_evidence($1, $2, 2026, $3) as combined,
              internal.compute_bi01_period_evidence($1, $2, 2026, $3) ->> 'activity_fingerprint' as original`,
      [companyId, source, month],
    )
    return rows[0]!
  }

  it('detecta mudanças no pareamento que preservam a assinatura financeira e isola empresa e competência', async () => {
    const [legacy] = await seedLegacy([{ label: 'Peça legada' }])
    const [sale] = await seedSales([{ titles: ['Peça operacional'], date: '2026-10-12' }])
    const operationalBefore = await readSource(company, 'operational')
    const legacyBefore = await readSource(company, 'legacy')
    for (const evidence of [operationalBefore, legacyBefore]) {
      expect(evidence.combined).toMatchObject({
        status: 'available',
        activityFactCount: 1,
        activityFingerprint: evidence.original,
        pairingInputsFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        combinedFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      })
    }
    await seedSales([{ titles: ['Outra empresa'], date: '2026-10-12' }], otherCompany)
    await seedLegacy([{ label: 'Outro mês', month: 9 }])
    expect(await readSource(company, 'operational')).toEqual(operationalBefore)
    expect(await readSource(company, 'legacy')).toEqual(legacyBefore)

    // Simulação de restauração privilegiada. Esta fixture inteira é desfeita em afterEach.
    await client.query('set local session_replication_role = replica')
    await client.query("update public.sale_lines set title = 'GPU alterada' where sale_id = $1", [sale])
    await client.query("update public.legacy_sales_records set normalized_product_name = 'gpu alterada' where id = $1", [legacy])
    await client.query('set local session_replication_role = origin')
    const operationalAfter = await readSource(company, 'operational')
    const legacyAfter = await readSource(company, 'legacy')
    for (const [before, after] of [[operationalBefore, operationalAfter], [legacyBefore, legacyAfter]] as const) {
      expect(after.original).toBe(before.original)
      expect(after.combined.activityFactCount).toBe(before.combined.activityFactCount)
      expect(after.combined.activityFingerprint).toBe(before.combined.activityFingerprint)
      expect(after.combined.pairingInputsFingerprint).not.toBe(before.combined.pairingInputsFingerprint)
      expect(after.combined.combinedFingerprint).not.toBe(before.combined.combinedFingerprint)
    }
  })

  it('inclui no pareamento ajustes da venda feitos em outra competência', async () => {
    const [sale] = await seedSales([{ titles: ['GPU'], date: '2026-10-12' }])
    const october = await readSource(company, 'operational')
    const november = await readSource(company, 'operational', 11)
    await client.query(
      `insert into public.sale_adjustments (company_id, sale_id, adjustment_kind, effective_date, competence_year,
         competence_month, reason, affected_line_count, revenue_adjustment_cents, cost_completeness,
         reintegrated_cost_cents, profit_impact_cents, actor_source, command_execution_id)
       values ($1, $2, 'post_sale_discount', '2026-11-02', 2026, 11, 'Ajuste sintético', 1, 500, 'not_applicable', 0, -500,
         'system', gen_random_uuid())`,
      [company, sale],
    )
    const octoberAfter = await readSource(company, 'operational')
    const novemberAfter = await readSource(company, 'operational', 11)
    expect(octoberAfter.combined.activityFingerprint).toBe(october.combined.activityFingerprint)
    expect(octoberAfter.combined.pairingInputsFingerprint).not.toBe(october.combined.pairingInputsFingerprint)
    expect(novemberAfter.combined.activityFingerprint).not.toBe(november.combined.activityFingerprint)
    expect(novemberAfter.combined.pairingInputsFingerprint).toBe(november.combined.pairingInputsFingerprint)
  })

  it('fica indisponível quando a soma da BI-01 excede bigint e mantém a função privada', async () => {
    await seedLegacy(Array.from({ length: 93 }, () => ({
      label: 'Venda no teto', revenue: 100_000_000_000, cost: 1, quantity: 1_000_000,
    })))
    const { rows } = await client.query<{ evidence: unknown; authenticated: boolean; anon: boolean }>(
      `select internal.compute_bi04_monthly_source_evidence($1, 'legacy', 2026, 10) as evidence,
         has_function_privilege('authenticated', 'internal.compute_bi04_monthly_source_evidence(uuid,text,integer,integer)', 'EXECUTE') as authenticated,
         has_function_privilege('anon', 'internal.compute_bi04_monthly_source_evidence(uuid,text,integer,integer)', 'EXECUTE') as anon`,
      [company],
    )
    expect(rows).toEqual([{ evidence: { status: 'numeric_overflow' }, authenticated: false, anon: false }])
  })
})

describe('BI-04 · Captura mensal anterior ao corte', () => {
  async function capture(referenceDate: string) {
    const { rows } = await client.query<{
      evidence: { sourceMonthsDigest: string; months: readonly { competenceKey: string }[] }
    }>('select internal.compute_bi04_review_monthly_inputs($1, $2::date) as evidence', [company, referenceDate])
    return rows[0]!.evidence
  }

  it('inclui meses completos e lacunas internas e só muda com fatos da empresa no recorte', async () => {
    expect(await capture('2026-12-15')).toEqual({ status: 'empty' })
    await seedLegacy([{ label: 'Agosto', month: 8 }])
    await seedSales([{ titles: ['Outubro'], date: '2026-10-05' }])
    const before = await capture('2026-11-15')
    expect(before).toMatchObject({ status: 'available', windowFromMonth: '2026-08' })
    expect(before.months.map((month) => month.competenceKey)).toEqual(['2026-08', '2026-09', '2026-10'])
    expect(before.months[1]).toMatchObject({ operational: { activityFactCount: 0 }, legacy: { activityFactCount: 0 } })
    expect(before.sourceMonthsDigest).toMatch(/^[a-f0-9]{64}$/)

    await seedLegacy([{ label: 'Mês atravessado', month: 11 }])
    await seedSales([{ titles: ['Outra empresa'], date: '2026-10-12' }], otherCompany)
    expect(await capture('2026-11-15')).toEqual(before)
    expect((await capture('2026-11-30')).months.at(-1)?.competenceKey).toBe('2026-11')
    await seedLegacy([{ label: 'Retroativo', month: 9 }])
    expect((await capture('2026-11-15')).sourceMonthsDigest).not.toBe(before.sourceMonthsDigest)
  })

  it('bloqueia uma janela com fatos anteriores ao limite de 120 meses', async () => {
    await seedLegacy([{ label: 'Fato anterior ao limite', year: 2016, month: 11 }])
    expect(await capture('2026-11-30')).toEqual({
      status: 'unavailable', reason: 'rows_before_attested_window', rowsBeforeWindow: { operational: 0, legacy: 1 },
    })
  })
})

describe('BI-04 · Vínculo da base mensal à revisão', () => {
  async function reviewRaw(includeMonthlyHistoryProof?: true) {
    const input = includeMonthlyHistoryProof === undefined ? review() : { ...review(), includeMonthlyHistoryProof }
    const { rows } = await client.query<{
      data: { contentHash: string; reviewContextHash: string; context: { monthlyHistoryProof?: Record<string, unknown> } }
    }>('select public.review_migration_opening($1, $2) as data', [company, JSON.stringify(input)])
    return rows[0]!.data
  }

  it('apura em privado um mês sem ambiguidade, na base de vendas da BI-01, e bloqueia após mudança', async () => {
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [owner])
    const readValues = async (month: number) => (await client.query(
      'select internal.compute_bi04_unambiguous_month_values($1, 2026, $2) as values', [company, month],
    )).rows[0]?.values
    const readWindow = async () => (await client.query(
      "select public.query_opening_monthly_sales_values($1, '2026-07', '2026-12') as values", [company],
    )).rows[0]?.values
    expect(await readValues(10)).toEqual({ status: 'blocked', reason: 'history_proof_unverified' })
    expect(await readWindow()).toEqual({ status: 'proof_unverified', companyId: company })

    const [legacy] = await seedLegacy([{ label: 'Gabinete de outra venda', month: 8, revenue: 24_000, cost: 12_000 }])
    await client.query('set local session_replication_role = replica')
    await client.query("update public.legacy_sales_records set imported_at = now() - interval '1 day' where id = $1", [legacy])
    await client.query('set local session_replication_role = origin')
    await seedSales([
      { titles: ['Placa de vídeo'], date: '2026-08-12', revenue: 150_000, cost: 100_000 },
      { titles: ['Unidade sem custo'], date: '2026-10-12', cost: null },
    ])
    const preview = await reviewRaw(true)
    const version = `${preview.contentHash}.${preview.reviewContextHash}`
    await client.query('select * from public.confirm_migration_opening($1, $2, $3, true, $4)', [
      company, randomUUID(), version, JSON.stringify({ ...review(), includeMonthlyHistoryProof: true }),
    ])
    expect(await readValues(8)).toEqual({
      status: 'candidate', competenceKey: '2026-08', netRevenueCents: '174000', recognizedCostCents: '112000', salesProfitCents: '62000',
    })
    expect(await readValues(9)).toEqual({ status: 'no_data' })
    expect(await readValues(10)).toEqual({ status: 'blocked', reason: 'incomplete_cost_or_revenue' })
    expect(await readValues(11)).toEqual({ status: 'blocked', reason: 'month_outside_attested_window' })
    expect(await readWindow()).toMatchObject({
      status: 'ready', companyId: company, referenceDate: REFERENCE, boundReviewVersion: version,
      openingId: expect.stringMatching(/^[a-f0-9-]{36}$/),
      months: [
        { competenceKey: '2026-07', status: 'blocked', reason: 'month_outside_attested_window' },
        { competenceKey: '2026-08', status: 'candidate', netRevenueCents: '174000', recognizedCostCents: '112000', salesProfitCents: '62000' },
        { competenceKey: '2026-09', status: 'no_data' },
        { competenceKey: '2026-10', status: 'blocked', reason: 'incomplete_cost_or_revenue' },
      ],
    })
    for (const [from, to] of [['2026-13', '2026-11'], ['2026-12', '2026-11'], ['2016-01', '2026-01']]) {
      await client.query('savepoint invalid_window')
      await expect(client.query('select public.query_opening_monthly_sales_values($1, $2, $3)', [company, from, to]))
        .rejects.toMatchObject({ code: '22023' })
      await client.query('rollback to savepoint invalid_window')
    }
    await seedLegacy([{ label: 'Retroativo', month: 8 }])
    expect(await readValues(8)).toEqual({ status: 'blocked', reason: 'history_proof_unverified' })
    expect(await readWindow()).toEqual({ status: 'proof_unverified', companyId: company })
    await client.query('set local role authenticated')
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [otherOwner])
    await expect(readWindow()).rejects.toMatchObject({ code: '42501' })
  })

  type MonthValues = Record<string, unknown>
  const readMonth = async (month: number, year = 2026): Promise<MonthValues> => (await client.query<{ v: MonthValues }>(
    'select internal.compute_bi04_unambiguous_month_values($1, $2, $3) as v', [company, year, month],
  )).rows[0]!.v
  const backdate = async (ids: readonly string[]) => {
    await client.query('set local session_replication_role = replica')
    await client.query("update public.legacy_sales_records set imported_at = now() - interval '1 day' where id = any($1::uuid[])", [ids])
    await client.query('set local session_replication_role = origin')
  }
  /** Confirma a abertura com a prova mensal e aplica as decisões escolhidas sobre pares legado/venda. */
  const confirmWith = async (decisions: readonly { legacy: string; sale: string; decision: 'link_same_fact' | 'distinct_occurrences' }[] = []) => {
    const input = {
      ...review(),
      includeMonthlyHistoryProof: true,
      overlapDecisions: decisions.map((item) => {
        const pairKey = `overlap:${item.legacy}::${item.sale}`
        return { pairKey, decision: item.decision, acknowledgedPairKeys: [pairKey], note: null }
      }),
    } as ReviewOpeningInput
    const preview = (await client.query<{ data: { contentHash: string; reviewContextHash: string } }>(
      'select public.review_migration_opening($1, $2) as data', [company, JSON.stringify(input)],
    )).rows[0]!.data
    await client.query('select * from public.confirm_migration_opening($1, $2, $3, true, $4)', [
      company, randomUUID(), `${preview.contentHash}.${preview.reviewContextHash}`, JSON.stringify(input),
    ])
  }
  const liveLinkCounts = async (month: number) => {
    const { rows } = await client.query<{ proof: { liveOverlapMonths: { competenceKey: string; evidence: { linkCounts: Record<string, number> } }[] } }>(
      'select public.query_opening_monthly_history_evidence($1) as proof', [company],
    )
    const key = `2026-${String(month).padStart(2, '0')}`
    return rows[0]!.proof.liveOverlapMonths.find((entry) => entry.competenceKey === key)?.evidence.linkCounts
  }
  const expectBlocked = (value: MonthValues, reason: string) => {
    expect(value).toEqual({ status: 'blocked', reason })
    expect(JSON.stringify(value)).not.toMatch(/\d/)
  }

  it('deduplica o vínculo equivalente e mantém fora divergência e par sem decisão', async () => {
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [owner])
    const legacy = await seedLegacy([
      { label: 'Placa vinculada', month: 1, revenue: 150_000, cost: 100_000 },
      { label: 'Fonte divergente', month: 2, revenue: 90_000, cost: 50_000 },
      { label: 'Caixa sem decisão', month: 3, revenue: 150_000, cost: 100_000 },
      { label: 'Cabo distinto', month: 4, revenue: 70_000, cost: 30_000 },
      { label: 'Peça única', month: 5, revenue: 12_345, cost: 2_345 },
    ])
    await backdate(legacy)
    const sales = await seedSales([
      { titles: ['Placa vinculada'], date: '2026-01-10', revenue: 150_000, cost: 100_000 },
      { titles: ['Fonte divergente 650W'], date: '2026-02-10', revenue: 80_000, cost: 50_000 },
      { titles: ['Caixa sem decisão'], date: '2026-03-10', revenue: 150_000, cost: 100_000 },
      { titles: ['Cabo distinto'], date: '2026-04-10', revenue: 70_000, cost: 30_000 },
    ])
    await confirmWith([
      { legacy: legacy[0]!, sale: sales[0]!, decision: 'link_same_fact' },
      { legacy: legacy[1]!, sale: sales[1]!, decision: 'link_same_fact' },
      { legacy: legacy[3]!, sale: sales[3]!, decision: 'distinct_occurrences' },
    ])

    expect(await liveLinkCounts(1)).toMatchObject({ linked: 1, pendingValueDecision: 0, unreconciled: 0 })
    expect(await liveLinkCounts(2)).toMatchObject({ linked: 0, pendingValueDecision: 1, unreconciled: 0 })
    expect(await liveLinkCounts(3)).toMatchObject({ linked: 0, pendingValueDecision: 0, unreconciled: 1 })
    expect(await liveLinkCounts(4)).toMatchObject({ distinct: 1, verifiedNoCandidate: 0 })
    expect(await liveLinkCounts(5)).toMatchObject({ distinct: 0, verifiedNoCandidate: 1 })

    expect(await readMonth(1)).toEqual({
      status: 'candidate', competenceKey: '2026-01', netRevenueCents: '150000', recognizedCostCents: '100000', salesProfitCents: '50000',
    })
    expectBlocked(await readMonth(2), 'overlap_unresolved')
    expectBlocked(await readMonth(3), 'overlap_unresolved')
    // Distinto soma as duas fontes; sem candidato é só o legado. Nenhum campo é nulo.
    expect(await readMonth(4)).toEqual({
      status: 'candidate', competenceKey: '2026-04', netRevenueCents: '140000', recognizedCostCents: '60000', salesProfitCents: '80000',
    })
    expect(await readMonth(5)).toEqual({
      status: 'candidate', competenceKey: '2026-05', netRevenueCents: '12345', recognizedCostCents: '2345', salesProfitCents: '10000',
    })
  })

  it('taxa, frete, ajuste, recuperação de encargo e descarte não passam em silêncio', async () => {
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [owner])
    const [fee, freight, adjusted, recovered] = await seedSales([
      { titles: ['Venda com taxa'], date: '2026-01-10' },
      { titles: ['Venda com frete'], date: '2026-02-10' },
      { titles: ['Venda com ajuste'], date: '2026-03-10' },
      { titles: ['Venda com recuperação'], date: '2026-04-10' },
      { titles: ['Venda para descarte'], date: '2026-05-10' },
      { titles: ['Venda limpa'], date: '2026-06-10' },
    ])
    await client.query('set local session_replication_role = replica')
    for (const [sale, column] of [[fee, 'fee_amount_cents'], [freight, 'seller_freight_amount_cents']] as const) {
      await client.query(
        `update public.sale_lines set ${column} = 1000, allocated_charges_cents = 1000, net_revenue_amount_cents = charged_amount_cents - 1000,
           profit_cents = charged_amount_cents - 1000 - total_cost_cents where sale_id = $1`, [sale],
      )
      await client.query(
        `update public.sales set ${column} = 1000, total_charges_cents = 1000, net_revenue_amount_cents = charged_amount_cents - 1000,
           profit_cents = charged_amount_cents - 1000 - total_cost_cents where id = $1`, [sale],
      )
    }
    await client.query(
      `insert into public.sale_adjustments (company_id, sale_id, adjustment_kind, effective_date, competence_year,
         competence_month, reason, affected_line_count, revenue_adjustment_cents, cost_completeness,
         reintegrated_cost_cents, profit_impact_cents, actor_source, command_execution_id)
       values ($1, $2, 'post_sale_discount', '2026-03-20', 2026, 3, 'Ajuste sintético', 1, 500, 'not_applicable', 0, -500,
         'system', gen_random_uuid())`, [company, adjusted],
    )
    await client.query(
      `insert into public.sale_charge_recoveries (company_id, sale_id, charge_id, charge_kind, amount_cents, effective_date,
         competence_year, competence_month, reason, actor_source, command_execution_id)
       values ($1, $2, gen_random_uuid(), 'sale_fee', 700, '2026-04-20', 2026, 4, 'Recuperação sintética', 'system', gen_random_uuid())`,
      [company, recovered],
    )
    await client.query(
      `insert into public.inventory_item_disposals (company_id, item_id, cycle_number, disposal_date, competence_year,
         competence_month, reason_code, previous_status, previous_item_version, cost_state, base_cost_cents,
         management_loss_cents, loss_state, event_id, command_execution_id, actor_user_id)
       values ($1, gen_random_uuid(), 1, '2026-05-20', 2026, 5, 'obsolete', 'available', 1, 'known', 900, 900,
         'recognized', gen_random_uuid(), gen_random_uuid(), $2)`, [company, owner],
    )
    await client.query('set local session_replication_role = origin')
    await confirmWith()
    for (const month of [1, 2, 3, 4, 5]) expectBlocked(await readMonth(month), 'operational_value_basis_pending')
    expect(await readMonth(6)).toMatchObject({ status: 'candidate', competenceKey: '2026-06' })
  })

  it('mantém os centavos exatos acima de 2^53, com lucro negativo e sem campo nulo', async () => {
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [owner])
    const [legacy] = await seedLegacy([{ label: 'Lote legado alto', month: 1, revenue: 100_000_000_000, cost: 1 }])
    await backdate([legacy!])
    await seedSales([
      { titles: ['Lote operacional alto'], date: '2026-01-10', revenue: 9_000_000_000_000_000, cost: 2 },
      { titles: ['Outro lote operacional alto'], date: '2026-01-11', revenue: 9_000_000_000_000_000, cost: 1 },
      { titles: ['Venda no prejuízo'], date: '2026-02-10', revenue: 1_000, cost: 5_000 },
    ])
    await confirmWith()
    const high = await readMonth(1)
    expect(high).toEqual({
      status: 'candidate', competenceKey: '2026-01',
      netRevenueCents: '18000100000000000', recognizedCostCents: '4', salesProfitCents: '18000099999999996',
    })
    expect(Number.isSafeInteger(Number(high.netRevenueCents))).toBe(false)
    expect(await readMonth(2)).toEqual({
      status: 'candidate', competenceKey: '2026-02', netRevenueCents: '1000', recognizedCostCents: '5000', salesProfitCents: '-4000',
    })
  })

  it('bloqueia janela atravessada, mês fora da janela e leitura após retroativo de qualquer fonte', async () => {
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [owner])
    await seedSales([
      { titles: ['Primeira venda'], date: '2026-03-10' },
      { titles: ['Venda no mês do corte'], date: '2026-11-05' },
      { titles: ['Venda após o corte'], date: '2026-12-05' },
    ])
    await confirmWith()
    expect(await readMonth(3)).toMatchObject({ status: 'candidate' })
    expect(await readMonth(4)).toEqual({ status: 'no_data' })
    expectBlocked(await readMonth(2), 'month_outside_attested_window')
    expectBlocked(await readMonth(12, 2025), 'month_outside_attested_window')
    expectBlocked(await readMonth(11), 'month_outside_attested_window')
    expectBlocked(await readMonth(12), 'month_outside_attested_window')

    await seedSales([{ titles: ['Venda retroativa'], date: '2026-04-15' }])
    for (const month of [3, 4, 11]) expectBlocked(await readMonth(month), 'history_proof_unverified')
  })

  it('mantém a função privada, estável e na mesma fotografia da prova', async () => {
    const { rows } = await client.query<{ name: string; volatility: string; definer: boolean; config: string[] | null }>(
      `select p.proname as name, p.provolatile as volatility, p.prosecdef as definer, p.proconfig as config
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname = 'internal' and p.proname in ('compute_bi04_unambiguous_month_values',
           'compute_bi04_monthly_overlap_evidence', 'compute_bi04_monthly_source_evidence', 'compute_bi04_review_monthly_inputs',
           'compute_bi01_period_evidence'))
         or (n.nspname = 'public' and p.proname = 'query_opening_monthly_history_evidence')
       order by p.proname`,
    )
    expect(rows.map((row) => row.name)).toEqual([
      'compute_bi01_period_evidence', 'compute_bi04_monthly_overlap_evidence', 'compute_bi04_monthly_source_evidence',
      'compute_bi04_review_monthly_inputs', 'compute_bi04_unambiguous_month_values', 'query_opening_monthly_history_evidence',
    ])
    // Tudo STABLE: a prova e os valores são lidos na mesma fotografia da consulta.
    expect(rows.every((row) => row.volatility === 's')).toBe(true)
    const own = rows.find((row) => row.name === 'compute_bi04_unambiguous_month_values')!
    expect(own.definer).toBe(false)
    expect(own.config).toEqual(['search_path=pg_catalog'])
    const grants = await client.query<{ role: string; allowed: boolean }>(
      `select r as role, has_function_privilege(r, 'internal.compute_bi04_unambiguous_month_values(uuid, integer, integer)', 'execute') as allowed
       from unnest(array['public', 'anon', 'authenticated', 'service_role']) as r`,
    )
    expect(grants.rows.filter((row) => row.allowed)).toEqual([])
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [owner])
    await client.query('set local role authenticated')
    await expect(client.query('select internal.compute_bi04_unambiguous_month_values($1, 2026, 8)', [company]))
      .rejects.toMatchObject({ code: '42501' })
  })

  it('preserva a revisão v4 antiga e vincula o digest mensal apenas com opt-in', async () => {
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [owner])
    expect((await reviewRaw(true)).context.monthlyHistoryProof).toEqual({ status: 'empty' })
    await seedLegacy([{ label: 'Outubro', month: 10 }])
    const base = await reviewRaw()
    const optedIn = await reviewRaw(true)
    const proof = optedIn.context.monthlyHistoryProof!
    expect(base.context).not.toHaveProperty('monthlyHistoryProof')
    expect(optedIn.contentHash).toBe(base.contentHash)
    expect(proof).toEqual({
      status: 'available', windowFromMonth: '2026-10', monthCount: 1,
      sourceMonthsDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    const canonicalMonthlyProof = Object.fromEntries(Object.entries(proof).sort(([a], [b]) => a.localeCompare(b, 'en')))
    const canonical = JSON.stringify({ baseReviewContextHash: base.reviewContextHash, monthlyHistoryProof: canonicalMonthlyProof })
    expect(optedIn.reviewContextHash).toBe(createHash('sha256').update(canonical).digest('hex'))

    await seedLegacy([{ label: 'Inclusão retroativa', month: 9 }])
    const staleVersion = `${optedIn.contentHash}.${optedIn.reviewContextHash}`
    await client.query('savepoint before_confirmation')
    await expect(client.query(
      'select * from public.confirm_migration_opening($1, $2, $3, true, $4)',
      [company, randomUUID(), staleVersion, JSON.stringify({ ...review(), includeMonthlyHistoryProof: true })],
    )).rejects.toMatchObject({ code: 'P0412' })
    await client.query('rollback to savepoint before_confirmation')
    const current = await reviewRaw(true)
    expect(current.context.monthlyHistoryProof?.sourceMonthsDigest).not.toBe(proof.sourceMonthsDigest)
    expect(current.contentHash).toBe(base.contentHash)
  })

  it('carrega indisponibilidade de forma explícita e rejeita prova fornecida pelo cliente', async () => {
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [owner])
    await seedLegacy([{ label: 'Fato anterior ao limite', year: 2016, month: 10 }])
    expect((await reviewRaw(true)).context.monthlyHistoryProof).toEqual({ status: 'unavailable' })
    for (const extraFields of [{ includeMonthlyHistoryProof: false }, { monthlyHistoryProof: { status: 'empty' } }]) {
      await client.query('savepoint invalid_payload')
      await expect(client.query('select public.review_migration_opening($1, $2)', [
        company, JSON.stringify({ ...review(), ...extraFields }),
      ])).rejects.toMatchObject({ code: '22023' })
      await client.query('rollback to savepoint invalid_payload')
    }
  })

  it('sela a captura revista junto da abertura e devolve o mesmo recibo no replay', async () => {
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [owner])
    const readAttestation = async () => (await client.query(
      'select public.query_opening_monthly_history_evidence($1) as proof', [company],
    )).rows[0]?.proof
    expect(await readAttestation()).toMatchObject({ status: 'opening_unavailable' })
    await seedSales([{ titles: ['Venda operacional'], date: '2026-10-12' }])
    const optIn = { ...review(), includeMonthlyHistoryProof: true }
    const preview = await reviewRaw(true)
    const version = `${preview.contentHash}.${preview.reviewContextHash}`
    const args = [company, randomUUID(), version, JSON.stringify(optIn)]
    const sql = 'select * from public.confirm_migration_opening($1, $2, $3, true, $4)'
    const { rows: initial } = await client.query(sql, args)
    const { rows: repeated } = await client.query(sql, args)
    expect(initial[0]?.replayed).toBe(false)
    expect(repeated).toEqual([{ ...initial[0], replayed: true }])
    const { rows: seal } = await client.query(
      `select opening_id, bound_review_version, source_months_digest, sealed_months_digest, overlap_months
       from public.opening_monthly_history_evidence where company_id = $1`, [company],
    )
    expect(seal).toEqual([expect.objectContaining({
      opening_id: initial[0]?.response_payload.openingId,
      bound_review_version: version,
      source_months_digest: preview.context.monthlyHistoryProof?.sourceMonthsDigest,
      sealed_months_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      overlap_months: [expect.objectContaining({
        competenceKey: '2026-10', evidence: expect.objectContaining({ legacyRecordCount: 0 }),
      })],
    })])

    await client.query('savepoint immutable_proof')
    await expect(client.query('update public.opening_monthly_history_evidence set overlap_months = overlap_months where company_id = $1', [company]))
      .rejects.toMatchObject({ code: '42501' })
    await client.query('rollback to savepoint immutable_proof')
    expect(await readAttestation()).toMatchObject({
      status: 'unchanged', boundReviewVersion: version, singleSnapshotGuaranteed: true,
      liveSource: { sourceMonthsDigest: preview.context.monthlyHistoryProof?.sourceMonthsDigest },
    })

    // Emula restauro privilegiado de um contexto com digest coerente, mas escopo errado.
    await client.query('savepoint wrong_scope')
    await client.query('set local session_replication_role = replica')
    await client.query(
      `with substituted as (
         select jsonb_set(source_context - array['status', 'sourceMonthsDigest'], '{companyId}', to_jsonb($2::text)) as base
         from public.opening_monthly_history_evidence where company_id = $1
       ), rehashed as (
         select base, internal.compute_migration_sha256_hex(base::text) as digest from substituted
       )
       update public.opening_monthly_history_evidence e set
         source_context = r.base || jsonb_build_object('status', 'available', 'sourceMonthsDigest', r.digest),
         source_months_digest = r.digest,
         sealed_months_digest = internal.compute_migration_sha256_hex(jsonb_build_array(
           'bi04-monthly-seal.v1', e.bound_review_version, r.digest, e.overlap_months)::text)
       from rehashed r where e.company_id = $1`, [company, otherCompany],
    )
    expect(await readAttestation()).toMatchObject({ status: 'attested_rows_digest_mismatch' })
    await client.query('rollback to savepoint wrong_scope')

    await seedLegacy([{ label: 'Retroativo após a abertura', month: 10 }])
    const changed = await readAttestation()
    expect(changed).toMatchObject({
      status: 'changed', boundReviewVersion: version, singleSnapshotGuaranteed: true,
      attestedSource: { sourceMonthsDigest: preview.context.monthlyHistoryProof?.sourceMonthsDigest },
      liveOverlapMonths: [expect.objectContaining({ evidence: expect.objectContaining({ linkCounts: expect.objectContaining({ notReviewed: 1 }) }) })],
    })
    expect(changed.liveSource.sourceMonthsDigest).not.toBe(changed.attestedSource.sourceMonthsDigest)

    await client.query('set local role authenticated')
    expect((await client.query('select opening_id from public.opening_monthly_history_evidence')).rows).toHaveLength(1)
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [otherOwner])
    expect((await client.query('select opening_id from public.opening_monthly_history_evidence')).rows).toHaveLength(0)
    await expect(readAttestation()).rejects.toMatchObject({ code: '42501' })
  })
})

describe('MIG-03 · autorização e forma do pedido', () => {
  it('exige sessão e owner ativo antes de validar ou ler qualquer dado', async () => {
    const invalid = { ...review(), inesperado: true } as ReviewOpeningInput
    for (const [userId, code] of [[null, 'session_expired'], [otherOwner, 'forbidden']] as const) {
      expect(await serviceAs(userId).reviewOpening(invalid)).toMatchObject({ ok: false, code })
      expect(await serviceAs(userId).getOpeningState(company)).toMatchObject({ ok: false, code })
    }
    expect(await serviceAs(owner).reviewOpening(invalid)).toMatchObject({ ok: false, code: 'validation' })

    await client.query("update public.company_memberships set status = 'revoked' where company_id = $1", [company])
    expect(await serviceAs(owner).reviewOpening(review())).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await serviceAs(owner).getOpeningState(company)).toMatchObject({ ok: false, code: 'forbidden' })
  })

  it('só as RPCs da abertura são executáveis pelo cliente e nenhuma função da revisão pode gravar', async () => {
    const functions = await client.query<{ name: string; volatility: string; anon: boolean; authenticated: boolean }>(
      `select n.nspname || '.' || p.proname as name, p.provolatile as volatility,
         has_function_privilege('anon', p.oid, 'execute') as anon,
         has_function_privilege('authenticated', p.oid, 'execute') as authenticated
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'internal') and p.proname like '%opening%' order by 1`,
    )
    expect(functions.rows.filter((row) => row.authenticated).map((row) => row.name)).toEqual([
      'public.confirm_migration_opening',
      'public.get_migration_opening_state',
      'public.query_opening_cash_position',
      'public.query_opening_monthly_history_evidence',
      'public.query_opening_monthly_sales_values',
      'public.query_opening_settlements',
      'public.record_opening_settlement',
      'public.review_migration_opening',
    ])
    expect(functions.rows.some((row) => row.anon)).toBe(false)
    // A revisão não grava: as consultas continuam estáveis. As voláteis são os gatilhos de defesa do
    // esquema (20261211002400 e 20261211002500), o avaliador (usa tabela temporária) e os dois
    // comandos de escrita autorizados, efetivação e baixa/estorno.
    const volatile = functions.rows.filter((row) => row.volatility === 'v')
    expect(volatile.map((row) => row.name)).toEqual([
      'internal.assert_opening_balance_breakdown_exact',
      'internal.assert_opening_child_in_opening_transaction',
      'internal.evaluate_opening_confirmation',
      'internal.guard_opening_inputs_write',
      'public.confirm_migration_opening',
      'public.record_opening_settlement',
    ])
    expect(volatile.filter((row) => row.authenticated).map((row) => row.name)).toEqual(['public.confirm_migration_opening', 'public.record_opening_settlement'])
    expect(volatile.some((row) => row.anon)).toBe(false)
    const review = functions.rows.filter(
      (row) =>
        row.name === 'public.review_migration_opening' ||
        row.name === 'public.get_migration_opening_state' ||
        row.name === 'public.query_opening_monthly_history_evidence' ||
        row.name === 'public.query_opening_monthly_sales_values' ||
        row.name === 'public.query_opening_settlements' ||
        row.name === 'public.query_opening_cash_position',
    )
    expect(review.every((row) => row.volatility === 's')).toBe(true)
  })

  it('recusa campo do servidor, tipo errado, empresa trocada e lote acima do limite', async () => {
    const service = serviceAs(owner)
    const rejected = async (input: unknown, message: RegExp) => {
      const result = await service.reviewOpening(input as ReviewOpeningInput)
      expect(result).toMatchObject({ ok: false, code: 'validation' })
      expect(result.ok ? '' : result.message).toMatch(message)
    }
    await rejected({ ...review(), existingStockUnits: [] }, /\$\.existingStockUnits/)
    await rejected(review({ stockUnits: [{ ...unit(1), actorUserId: owner } as never] }), /stockUnits\[0\]\.actorUserId/)
    await rejected(review({ stockUnits: [unit(1, { title: 10 as never })] }), /stockUnits\[0\]\.title/)
    await rejected(review({ stockUnits: [unit(1, { unitCost: { kind: 'outro' } as never })] }), /unitCost\.kind/)
    await rejected(review({ stockUnits: [unit(1, { acknowledgedSuggestionItemIds: [1 as never] })] }), /acknowledged/)
    await rejected(
      review({ stockUnits: Array.from({ length: OPENING_LIMITS.maxStockUnitsPerBatch + 1 }, () => unit(1)) }),
      /excede o limite/,
    )
    await rejected(review({ stockUnits: [unit(1, { notes: 'nulo \u0000' })] }), /recusou/)
    await client.query('savepoint raw')
    await expect(
      client.query('select internal.assert_opening_review_request($1, $2)', [otherCompany, JSON.stringify(review())]),
    ).rejects.toThrow(/company_scope_mismatch/)
    await client.query('rollback to savepoint raw')
  })

  it('sem abertura confirmada, o estado da abertura é vazio', async () => {
    expect(await serviceAs(owner).getOpeningState(company)).toEqual({
      ok: true,
      data: {
        contractVersion: 'mig-03-contract.v4',
        opening: null,
        effectSummary: null,
        pendingItems: [],
        consolidated: null,
        persisted: null,
      },
    })
  })
})

describe('MIG-03 · paridade com o domínio puro', () => {
  it('conteúdo com acentos, controle, detalhe e decisões tem o mesmo hash e a mesma avaliação', async () => {
    const [legacyId] = await seedLegacy([{ label: 'Plácа de Vídeo "RX" 🎮', month: 10 }])
    const [saleId] = await seedSales([{ titles: ['placa'], date: '2026-10-09' }])
    const pairKey = `overlap:${legacyId}::${saleId}`
    const input = review({
      auditFiles: [
        { ...review().auditFiles[0]!, fileName: 'é.csv' },
        { ...review().auditFiles[0]!, contentSha256: SHA.toUpperCase() },
      ],
      stockUnits: [
        unit(2, { title: 'Memória\t"DDR4"\n\\ \u0001 🎮', notes: 'ação', unitCost: { kind: 'unknown' } }),
        unit(10, { entryDate: parseLegacyBusinessDate({ precision: 'unknown' }), listedPriceCents: cents(0) }),
        unit(1, {
          entryDate: parseLegacyBusinessDate({ precision: 'month_only', competenceYear: 2026, competenceMonth: 9 }),
          unitCost: { kind: 'confirmed_zero', confirmedByUser: true },
        }),
        unit(3, { selected: false }),
        unit(4, { disposition: 'keep_in_review' }),
      ],
      balances: [
        {
          ...review().balances[1]!,
          breakdown: ['z', 'á', 'b'].map((itemKey, index) => ({
            itemKey,
            label: `Parcela ${itemKey}`,
            counterpartyLabel: null,
            amountCents: cents([50_000, 20_000, 10_000][index]!),
            dueDate: parseLegacyBusinessDate({ precision: 'unknown' }),
          })),
        },
        review().balances[0]!,
        review().balances[2]!,
      ],
      overlapDecisions: [{ pairKey, decision: 'link_same_fact', acknowledgedPairKeys: [pairKey], note: 'mesmo' }],
    })
    const result = await expectParityWithLists(input)
    expect(result.effectSummary.stock).toMatchObject({
      unitsToCreate: 3,
      costUnknownUnits: 1,
      entryDateUnknownUnits: 1,
      entryDateMonthOnlyUnits: 1,
      ageEligibleUnits: 1,
    })
    expect(result.consolidatedPreview.linkedCountedOnceCount).toBe(1)
  })

  it('classifica corte, mês atravessado, despesa, custo ausente e rótulo parecido como a referência', async () => {
    await seedLegacy([
      { label: 'Notebook X', month: 10, revenue: 200_000 },
      { label: 'Notebook X', date: '2026-11-18', revenue: 150_000 },
      { label: 'Notebook X', date: '2026-11-19' },
      { label: 'Notebook X', month: 11 },
      { label: 'Sem par', month: 11, revenue: 1 },
      { label: 'Sem par', month: 12, revenue: 2 },
      { label: 'Sem par', month: 9, revenue: 3 },
      { label: 'Aluguel', month: 11, kind: 'expense' },
      { label: 'Frete', month: 12, kind: 'expense' },
      { label: 'gpu', month: 10, revenue: 77 },
    ])
    await seedSales([
      { titles: ['Kit', 'NOTEBOOK  x 15 polegadas'], date: '2026-10-20', cost: null },
      { titles: ['Outro'], date: '2026-11-02' },
      { titles: ['gpu'], date: '2026-10-21', revenue: 78 },
    ])
    for (const referenceDate of [REFERENCE, '2026-11-30', '2026-10-31', '2026-02-30']) {
      const input = review()
      await expectParityWithLists({ ...input, cutoff: { ...input.cutoff, referenceDate } })
    }
    const result = await reviewAsOwner(review())
    expect(result.historyDigest.straddling).toMatchObject({ competenceMonth: 11, recordCount: 3 })
    expect(result.historyDigest.afterCutoff.recordCount).toBe(3)
  })
})

describe('MIG-03 · estoque existente', () => {
  it('expõe candidatos, separa o vínculo do estoque novo e não vaza alvo de outra empresa', async () => {
    const [bySerial, byTitle, sold, unknownTarget] = await seedItems([
      { title: 'Outro nome', serial: ' SN-9 ' },
      { title: 'PEÇA sintetica  2' },
      { title: 'Vendida', status: 'sold' },
      { title: 'Alvo', cost: null, entryDate: null },
    ])
    const [foreign] = await seedItems([{ title: 'Peça sintética 2', serial: 'sn-9' }], otherCompany)
    const link = (row: number, target: string) =>
      unit(row, { disposition: 'link_existing_unit', linkTargetItemId: target })
    const result = await expectParityWithLists(
      review({ stockUnits: [unit(2, { serialNumber: 'sn-9' }), link(3, unknownTarget!), link(4, sold!), link(5, foreign!)] }),
    )
    const [created, linked, soldUnit, foreignUnit] = result.units
    expect(created).toMatchObject({
      suggestions: [
        { existingItemId: bySerial, basis: 'serial_number' },
        { existingItemId: byTitle, basis: 'title_and_condition' },
      ],
      suggestionTotalCount: 2,
      suggestionCountKind: 'exact',
      suggestionCoverage: 'complete',
    })
    expect(created!.errors.map((error) => error.code)).toContain('serial_already_registered')
    expect(linked!.state).toBe('ready_to_link')
    expect(soldUnit!.errors.map((error) => error.code)).toContain('link_target_not_physical')
    expect(foreignUnit!.errors.map((error) => error.code)).toContain('link_target_not_in_company')
    expect(JSON.stringify(result.units[0])).not.toContain(foreign)
    expect(result.effectSummary.stock).toMatchObject({ unitsToCreate: 0, unitsToLink: 1, costKnownUnits: 0 })
    expect(result.effectSummary.linkedStock).toMatchObject({
      linkedUnits: 1,
      currentCostUnknownUnits: 1,
      currentEntryDateUnknownUnits: 1,
      countedAsNewStock: false,
    })
  })

  it('leitura com sentinela vira limite inferior e cobertura parcial, e bloqueia criar', async () => {
    const ids = await seedItems(Array.from({ length: 20 }, () => ({ title: 'Peça sintética 2' })))
    const acknowledged = unit(2, { acknowledgedSuggestionItemIds: ids })
    const complete = await reviewAsOwner(review({ stockUnits: [acknowledged, unit(3, { disposition: 'ignore' })] }))
    expect(complete.units[0]).toMatchObject({
      state: 'ready_to_create', suggestionTotalCount: 20, suggestionCountKind: 'exact',
    })
    expect(complete.units[1]).toMatchObject({ suggestionCountKind: 'lower_bound', suggestionCoverage: 'not_reviewed' })

    await seedItems(Array.from({ length: 12 }, () => ({ title: 'Peça sintética 2' })))
    const truncated = await reviewAsOwner(review({ stockUnits: [acknowledged] }))
    expect(truncated.units[0]).toMatchObject({
      state: 'candidate_coverage_incomplete',
      suggestionTotalCount: 21,
      suggestionCountKind: 'lower_bound',
      suggestionCoverage: 'partial_bounded',
    })
    expect(truncated.units[0]!.errors[0]!.message).toContain('pelo menos 21')
    expect(truncated.canConfirm).toBe(false)
  })

  it('mudança de versão, situação ou histórico altera só o hash de contexto', async () => {
    const [target] = await seedItems([{ title: 'Alvo' }])
    const input = review({
      stockUnits: [unit(2, { disposition: 'link_existing_unit', linkTargetItemId: target! })],
    })
    const versions = [await reviewAsOwner(input)]
    const repeated = await reviewAsOwner(input)
    expect(repeated.reviewVersion).toBe(versions[0]!.reviewVersion)
    await client.query('update public.inventory_items set version = version + 1 where id = $1', [target])
    versions.push(await reviewAsOwner(input))
    await client.query("update public.inventory_items set operational_status = 'in_maintenance' where id = $1", [target])
    versions.push(await reviewAsOwner(input))
    await seedLegacy([{ label: 'Despesa nova', month: 3, kind: 'expense' }])
    versions.push(await reviewAsOwner(input))
    const [sale] = await seedSales([{ titles: ['Venda nova'], date: '2026-05-05' }])
    versions.push(await reviewAsOwner(input))
    await client.query(
      `insert into public.sale_adjustments (company_id, sale_id, adjustment_kind, effective_date, competence_year,
         competence_month, reason, affected_line_count, revenue_adjustment_cents, cost_completeness,
         reintegrated_cost_cents, profit_impact_cents, actor_source, command_execution_id)
       values ($1, $2, 'post_sale_discount', '2026-06-01', 2026, 6, 'Ajuste sintético', 1, 500, 'not_applicable', 0, -500,
         'system', gen_random_uuid())`,
      [company, sale],
    )
    versions.push(await reviewAsOwner(input))
    expect(new Set(versions.map((item) => item.reviewContextHash)).size).toBe(versions.length)
    expect(new Set(versions.map((item) => item.contentHash)).size).toBe(1)
    expect(versions.at(-1)!.historyDigest).toMatchObject({
      operationalSalesWithAdjustmentsCount: 1,
      operational: { count: 1, revenueAggregateCents: 150_000n },
    })
  })
})

describe('MIG-03 · sobreposição limitada', () => {
  it('conta todos os pares, mostra 20 e bloqueia ocorrência distinta', async () => {
    const [legacyId] = await seedLegacy([{ label: 'Notebook X' }])
    await seedSales(Array.from({ length: 33 }, () => ({ titles: ['Outro'], date: '2026-10-10' })))
    const input = review()
    const open = await expectParityWithLists(input)
    expect(open.effectSummary.overlap.legacyReviews).toEqual([
      expect.objectContaining({
        legacyRecordId: legacyId,
        totalCandidateCount: 33,
        countKind: 'exact',
        shownCandidateCount: 20,
        coverage: 'partial_bounded',
        status: 'candidates_truncated',
      }),
    ])
    const keys = open.effectSummary.overlap.candidatePairs.map((item) => item.pair.pairKey)
    expect(keys).toHaveLength(20)
    const decided = await reviewAsOwner({
      ...input,
      overlapDecisions: [
        { pairKey: keys[0]!, decision: 'distinct_occurrences', acknowledgedPairKeys: keys, note: null },
      ],
    })
    expect(decided.fieldErrors.map((error) => error.code)).toContain('overlap_coverage_incomplete')
    expect(decided.canConfirm).toBe(false)
  })

  it('linhas com candidatos acima do teto da revisão ficam não revisadas, nunca verificadas', async () => {
    await seedLegacy([
      ...Array.from({ length: 3 }, () => ({ label: 'Atravessada', month: 11 })),
      ...Array.from({ length: OPENING_LIMITS.maxOverlapLegacyReviews + 7 }, () => ({ label: 'Notebook X' })),
      { label: 'Sem par', revenue: 9 },
    ])
    await seedSales([
      { titles: ['Outro'], date: '2026-10-10' },
      { titles: ['Outro'], date: '2026-11-10' },
    ])
    const result = await expectParityWithLists(review())
    expect(result.effectSummary.overlap.legacyReviews).toHaveLength(OPENING_LIMITS.maxOverlapLegacyReviews)
    expect(result.lookupCoverage.legacy).toBe('partial_bounded')
    expect(result.consolidatedPreview).toMatchObject({
      legacyOnlyReconciledCount: 1,
      excludedNotReviewedLegacyCount: 7,
      excludedStraddlingMonthLegacyCount: 3,
      overlapReviewCoverage: 'partial_bounded',
    })
    expect(result.pendingItems.map((item) => item.kind)).toContain('overlap_coverage_incomplete')
  })

  it('histórico, vendas e estoque de outra empresa não aparecem nem mudam a versão', async () => {
    await seedLegacy([{ label: 'Notebook X' }])
    const before = await reviewAsOwner(review({ stockUnits: [unit(2)] }))
    await seedLegacy([{ label: 'Notebook X' }], {
      company: otherCompany,
      owner: otherOwner,
      batch: await createBatch(otherCompany, otherOwner),
    })
    await seedSales([{ titles: ['Notebook X'], date: '2026-10-10' }], otherCompany)
    await seedItems([{ title: 'Peça sintética 2' }], otherCompany)
    const after = await reviewAsOwner(review({ stockUnits: [unit(2)] }))
    expect(after.reviewVersion).toBe(before.reviewVersion)
    expect(after.historyDigest).toEqual(before.historyDigest)
  })

  it('usa o fuso válido da empresa para serverTimezone e dia de negócio sem perder paridade de hash', async () => {
    await client.query("update public.companies set timezone = 'Asia/Tokyo' where id = $1", [company])
    const expectedDate = await client.query<{ today: string }>(
      "select (now() at time zone 'Asia/Tokyo')::date::text as today",
    )
    const raw = await client.query<{ data: { context: { serverTimezone: string; serverBusinessDate: string } } }>(
      `select set_config('request.jwt.claim.sub', $3, true), set_config('request.jwt.claims', $4, true),
         public.review_migration_opening($1, $2) as data`,
      [company, JSON.stringify(review()), owner, JSON.stringify({ sub: owner })],
    )
    expect(raw.rows[0]!.data.context.serverTimezone).toBe('Asia/Tokyo')
    expect(raw.rows[0]!.data.context.serverBusinessDate).toBe(expectedDate.rows[0]!.today)

    const result = await reviewAsOwner(review())
    expect(result.resolvedServerBusinessDate).toBe(expectedDate.rows[0]!.today)
  })

  it('aplica fallback para America/Sao_Paulo quando companies.timezone contém fuso legado inválido (22023)', async () => {
    await client.query("update public.companies set timezone = 'Invalid/Legacy_Zone' where id = $1", [company])
    const expectedDate = await client.query<{ today: string }>(
      "select (now() at time zone 'America/Sao_Paulo')::date::text as today",
    )
    const raw = await client.query<{ data: { context: { serverTimezone: string; serverBusinessDate: string } } }>(
      `select set_config('request.jwt.claim.sub', $3, true), set_config('request.jwt.claims', $4, true),
         public.review_migration_opening($1, $2) as data`,
      [company, JSON.stringify(review()), owner, JSON.stringify({ sub: owner })],
    )
    expect(raw.rows[0]!.data.context.serverTimezone).toBe('America/Sao_Paulo')
    expect(raw.rows[0]!.data.context.serverBusinessDate).toBe(expectedDate.rows[0]!.today)

    const result = await reviewAsOwner(review())
    expect(result.resolvedServerBusinessDate).toBe(expectedDate.rows[0]!.today)

    // Continua recusando acesso sem vínculo owner ativo mesmo com fuso legado inválido.
    const forbidden = await serviceAs(otherOwner).reviewOpening(review())
    expect(forbidden).toMatchObject({ ok: false, code: 'forbidden' })
  })
})

describe('MIG-03 · lote grande e ausência de efeito', () => {
  it('revisa 5.000 unidades com índice, dentro do tempo da API, sem alterar nenhuma tabela', async () => {
    await client.query(
      `insert into public.inventory_items (company_id, sku, category, title, serial_number, condition,
         operational_status, recorded_by_source)
       select $1, 'G-' || n, 'GPU', 'Peça sintética ' || (n % 10000), 'serie-' || n, 'used', 'available', 'system'
       from generate_series(1, 30000) n`,
      [company],
    )
    await seedLegacy(
      Array.from({ length: 4_000 }, (_, index) => ({
        label: `Produto legado ${index}`, month: 1 + (index % 10), revenue: 1_000_000 + index,
      })),
    )
    await seedSales(
      Array.from({ length: 1_500 }, (_, index) => ({
        titles: [`Produto legado ${index}0`], date: `2026-${String(1 + (index % 10)).padStart(2, '0')}-15`,
      })),
    )
    await client.query('analyze public.inventory_items')
    const input = review({
      stockUnits: Array.from({ length: OPENING_LIMITS.maxStockUnitsPerBatch }, (_, index) =>
        unit(index + 1, { serialNumber: `nova-${index}` }),
      ),
    })
    const snapshot = async () => {
      const tables = await client.query<{ name: string }>(
        `select format('%I.%I', schemaname, tablename) as name from pg_tables
         where schemaname in ('public', 'internal') order by 1`,
      )
      const counts = await client.query(
        `select * from (${tables.rows
          .map(({ name }) => `select '${name}' as name, count(*)::text as n, md5(string_agg(t::text, '' order by t::text)) as h from ${name} t`)
          .join(' union all ')}) as snap order by name`,
      )
      return counts.rows
    }
    const scans = async () => {
      const result = await client.query<{ seq: string; idx: string }>(
        "select seq_scan as seq, idx_scan as idx from pg_stat_xact_user_tables where relname = 'inventory_items'",
      )
      return { seq: Number(result.rows[0]!.seq), idx: Number(result.rows[0]!.idx) }
    }

    const before = await snapshot()
    const scansBefore = await scans()
    const startedAt = performance.now()
    const raw = await client.query<{ data: { context: unknown } }>(
      `select set_config('request.jwt.claim.sub', $3, true), set_config('request.jwt.claims', $4, true),
         public.review_migration_opening($1, $2) as data`,
      [company, JSON.stringify(input), owner, JSON.stringify({ sub: owner })],
    )
    const elapsed = performance.now() - startedAt
    const scansAfter = await scans()
    expect(raw.rows[0]!.data.context).toBeDefined()
    // O papel `authenticated` tem limite de 8 s por consulta.
    expect(elapsed).toBeLessThan(8_000)
    expect(scansAfter.seq - scansBefore.seq).toBeLessThanOrEqual(1)
    expect(scansAfter.idx - scansBefore.idx).toBeGreaterThanOrEqual(5_000)

    const result = await reviewAsOwner(input)
    expect(result.units).toHaveLength(5_000)
    expect(result.units.every((item) => item.suggestionCoverage === 'complete' && item.suggestionTotalCount === 3)).toBe(true)
    expect(await snapshot()).toEqual(before)
  }, 120_000)
})
