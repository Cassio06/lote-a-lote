import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { CompetenceMonthKey } from '../../src/analytics/types'
import { bestClosedMonths, evaluateLiveMonth, parseLiveMonths } from '../../src/analytics/bi04ReconciledMonths'
import { callRpc, seedLegacySales, seedSales, confirmFor, createOwner, review, type Harness, type Scope } from './mig03-opening-fixtures'

/**
 * BI-04 · `public.query_bi04_precutoff_expenses` (migration 20261212200000). Dados 100% sintéticos.
 * A abertura é confirmada pelo comando real; as despesas são semeadas por SQL privilegiado, depois dela,
 * com gatilhos desligados (`session_replication_role = replica`). A paridade compara a resposta com as
 * próprias tabelas e com os leitores já publicados (BI-01 legado e detalhe de obrigação da FIN-01).
 */

const RPC = 'query_bi04_precutoff_expenses'
const MAX_AMOUNT = '9007199254740991'

interface LegacyRecord {
  readonly id: string
  readonly datePrecision: 'exact_date' | 'month_only'
  readonly businessDate: string | null
  readonly label: string
  readonly amountCents: string
  readonly zeroConfirmed: boolean
  readonly recordedAfterOpening: boolean
}

interface OperationalRecord {
  readonly id: string
  readonly datePrecision: 'exact_date'
  readonly competenceDate: string
  readonly label: string
  readonly counterpartyName: string | null
  readonly amountCents: string
  readonly status: string
  readonly recordedAfterOpening: boolean
}

interface Source<T> {
  readonly count: number
  readonly subtotalCents: string | null
  readonly records: readonly T[]
  readonly omittedRecordCount: number
}

interface Candidate {
  readonly legacyExpenseId: string
  readonly obligationId: string
  readonly reasons: readonly string[]
  readonly decision: 'undecided'
  readonly legacyRecordListed: boolean
  readonly operationalRecordListed: boolean
}

interface MonthBlock {
  readonly competenceKey: string
  readonly legacy: Source<LegacyRecord>
  readonly operational: Source<OperationalRecord>
  readonly candidates: { readonly totalCount: number; readonly items: readonly Candidate[]; readonly omittedCount: number }
}

interface Review {
  readonly contractVersion: string
  readonly singleSnapshot: boolean
  readonly companyId: string
  readonly status: 'ready' | 'no_opening' | 'no_eligible_months'
  readonly requested: { readonly fromMonth: string; readonly toMonth: string }
  readonly eligible: { readonly fromMonth: string; readonly toMonth: string } | null
  readonly opening: Record<string, unknown> | null
  readonly straddlingMonth: { readonly competenceKey: string; readonly withinRequestedWindow: boolean; readonly excluded: boolean } | null
  readonly evidence: { readonly kind: string; readonly sealedByOpening: boolean; readonly promotesCoverage: boolean }
  readonly deduction: { readonly allowed: boolean; readonly pendingDecisions: readonly string[] }
  readonly limits: { readonly recordsPerSourcePerMonth: number; readonly candidatePairsPerMonth: number }
  readonly truncated: boolean
  readonly months: readonly MonthBlock[]
}

interface LegacySeed {
  readonly label: string
  readonly amount: number | string
  readonly month: string
  readonly date?: string
  readonly importedAt?: string
}

interface ObligationSeed {
  readonly label: string
  readonly amount: number | string
  readonly date: string
  readonly id?: string
  readonly counterparty?: string
  readonly status?: 'open' | 'partially_paid' | 'paid' | 'cancelled'
  readonly origin?: 'general_expense' | 'acquisition_supplier'
  readonly recordedAt?: string
}

const connectionString = process.env.DATABASE_URL?.trim() ?? ''
let client: Client
let a: Scope
let b: Scope
let sequence = 0
const harness: Harness = { client: undefined as never, owner: () => a.user, company: () => a.company }

beforeAll(async () => {
  if (!connectionString) {
    throw new Error('DATABASE_URL é obrigatória para validar a conferência de despesas anteriores ao corte.')
  }
  client = new Client({ connectionString })
  await client.connect()
  ;(harness as { client: Client }).client = client
})

afterAll(async () => {
  await client.end()
})

beforeEach(async () => {
  await client.query('begin')
  a = await createOwner(client, 'Despesas sintéticas A')
  b = await createOwner(client, 'Despesas sintéticas B')
})

afterEach(() => client.query('rollback').catch(() => undefined))

async function open(scope: Scope = a, referenceDate?: string): Promise<void> {
  const input = referenceDate
    ? review(scope.company, {
        cutoff: { referenceDate, sourceKind: 'spreadsheet_conference', sourceDescription: 'Conferência sintética' },
      })
    : review(scope.company)
  const result = await confirmFor(
    { client, owner: () => scope.user, company: () => scope.company },
    input,
  )
  expect(result.error).toBeNull()
}

async function privileged<T>(work: () => Promise<T>): Promise<T> {
  await client.query('set local session_replication_role = replica')
  const result = await work()
  await client.query('set local session_replication_role = origin')
  return result
}

async function seedLegacy(scope: Scope, seeds: readonly LegacySeed[]): Promise<string[]> {
  const rows = seeds.map((seed) => {
    sequence += 1
    return {
      id: randomUUID(),
      n: sequence,
      label: seed.label,
      amount: String(seed.amount),
      precision: seed.date ? 'exact_date' : 'month_only',
      date: seed.date ?? null,
      year: Number(seed.month.slice(0, 4)),
      month: Number(seed.month.slice(5, 7)),
      imported_at: seed.importedAt ?? '2020-01-01T00:00:00Z',
    }
  })
  await privileged(() =>
    client.query(
      `insert into public.legacy_period_expenses (id, company_id, batch_id, command_execution_id, canonical_origin_key,
         content_sha256, sheet_index, row_number, file_name, sheet_name, mapping_version, prepared_at, imported_by,
         imported_at, label, normalized_label, input_mode, resolved_amount_cents, zero_confirmed, accepted_by_user,
         date_precision, business_date, competence_year, competence_month, original_snapshot)
       select id, $2, gen_random_uuid(), gen_random_uuid(), 'despesa-' || n, repeat('a', 64), 0, n, 'legado.csv',
         'Despesas', 'map.v1', now(), $3, imported_at, label, internal.normalize_migration_text_token(label),
         'fixed_amount', amount, amount = 0, true, precision, date, year, month, '{}'
       from jsonb_to_recordset($1::jsonb) as r(id uuid, n int, label text, amount bigint, precision text, date date,
         year int, month int, imported_at timestamptz)`,
      [JSON.stringify(rows), scope.company, scope.user],
    ),
  )
  return rows.map((row) => row.id)
}

async function seedObligations(scope: Scope, seeds: readonly ObligationSeed[]): Promise<string[]> {
  const rows = seeds.map((seed) => {
    const status = seed.status ?? 'open'
    const amount = String(seed.amount)
    return {
      id: seed.id ?? randomUUID(),
      origin: seed.origin ?? 'general_expense',
      acquisition: seed.origin === 'acquisition_supplier' ? randomUUID() : null,
      label: seed.label,
      counterparty: seed.counterparty ?? null,
      date: seed.date,
      amount,
      paid: status === 'paid' ? amount : status === 'partially_paid' ? '1' : '0',
      status,
      recorded_at: seed.recordedAt ?? '2020-01-01T00:00:00Z',
    }
  })
  await privileged(() =>
    client.query(
      `insert into public.financial_obligations (id, company_id, obligation_origin, origin_acquisition_id, description,
         counterparty_name, competence_date, original_amount_cents, paid_amount_cents, status, recorded_at)
       select id, $2, origin, acquisition, label, counterparty, date, amount, paid, status, recorded_at
       from jsonb_to_recordset($1::jsonb) as r(id uuid, origin text, acquisition uuid, label text, counterparty text,
         date date, amount bigint, paid bigint, status text, recorded_at timestamptz)`,
      [JSON.stringify(rows), scope.company],
    ),
  )
  return rows.map((row) => row.id)
}

async function query(from: string, to: string, scope: Scope = a): Promise<Review> {
  const result = await callRpc<Review>(client, scope.user, RPC, {
    p_company_id: scope.company,
    p_from_month: from,
    p_to_month: to,
  })
  expect(result.error).toBeNull()
  return result.data!
}

function monthOf(data: Review, key: string): MonthBlock {
  const block = data.months.find((month) => month.competenceKey === key)
  expect(block, `mês ${key}`).toBeDefined()
  return block!
}

const sequentialId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

describe('ambiguidade entre as duas fontes', () => {
  it('mantém os dois pares de "Aluguel" indecididos e não soma nem deduz as fontes', async () => {
    await open()
    const [l1] = await seedLegacy(a, [{ label: 'Aluguel', amount: 120_000, month: '2026-09' }])
    const [o1, o2] = await seedObligations(a, [
      { label: 'Aluguel', amount: 120_000, date: '2026-09-05' },
      { label: 'Aluguel', amount: 120_000, date: '2026-09-20', counterparty: 'Depósito sintético' },
    ])

    const data = await query('2026-09-01', '2026-09-01')

    expect(Object.keys(data).sort()).toEqual([
      'companyId', 'contractVersion', 'deduction', 'eligible', 'evidence', 'limits', 'months', 'opening',
      'requested', 'singleSnapshot', 'status', 'straddlingMonth', 'truncated',
    ])
    expect(data).toMatchObject({
      contractVersion: 'bi04-precutoff-expenses.v1',
      singleSnapshot: true,
      companyId: a.company,
      status: 'ready',
      evidence: { kind: 'live_read_not_sealed', sealedByOpening: false, promotesCoverage: false },
      deduction: { allowed: false, pendingDecisions: ['D-11', 'D-18'] },
      limits: { recordsPerSourcePerMonth: 25, candidatePairsPerMonth: 25 },
      truncated: false,
    })

    const month = monthOf(data, '2026-09')
    expect(Object.keys(month).sort()).toEqual(['candidates', 'competenceKey', 'legacy', 'operational'])
    expect(month.legacy).toEqual({
      count: 1,
      subtotalCents: '120000',
      omittedRecordCount: 0,
      records: [{
        id: l1, datePrecision: 'month_only', businessDate: null, label: 'Aluguel', amountCents: '120000',
        zeroConfirmed: false, recordedAfterOpening: false,
      }],
    })
    expect(month.operational).toEqual({
      count: 2,
      subtotalCents: '240000',
      omittedRecordCount: 0,
      records: [
        {
          id: o1, datePrecision: 'exact_date', competenceDate: '2026-09-05', label: 'Aluguel', counterpartyName: null,
          amountCents: '120000', status: 'open', recordedAfterOpening: false,
        },
        {
          id: o2, datePrecision: 'exact_date', competenceDate: '2026-09-20', label: 'Aluguel',
          counterpartyName: 'Depósito sintético', amountCents: '120000', status: 'open', recordedAfterOpening: false,
        },
      ],
    })
    expect(month.candidates.totalCount).toBe(2)
    expect(month.candidates.omittedCount).toBe(0)
    expect(month.candidates.items).toEqual(
      [o1, o2].sort().map((obligationId) => ({
        legacyExpenseId: l1,
        obligationId,
        reasons: ['same_amount', 'same_normalized_label'],
        decision: 'undecided',
        legacyRecordListed: true,
        operationalRecordListed: true,
      })),
    )
  })

  it('separa os motivos de valor e de rótulo normalizado e exige a mesma competência', async () => {
    await open()
    const [rent] = await seedLegacy(a, [{ label: 'Aluguel do depósito', amount: 120_000, month: '2026-09' }])
    const [byLabel, byValue] = await seedObligations(a, [
      { label: '  ALUGUEL   do Deposito ', amount: 130_000, date: '2026-09-10' },
      { label: 'Energia', amount: 120_000, date: '2026-09-11' },
      { label: 'Aluguel do depósito', amount: 120_000, date: '2026-10-01' },
      { label: 'Internet', amount: 9_900, date: '2026-09-12' },
    ])

    const data = await query('2026-09-01', '2026-10-01')
    const september = monthOf(data, '2026-09')

    expect(september.candidates.totalCount).toBe(2)
    expect(
      Object.fromEntries(september.candidates.items.map((item) => [item.obligationId, item.reasons])),
    ).toEqual({ [byLabel!]: ['same_normalized_label'], [byValue!]: ['same_amount'] })
    expect(september.candidates.items.every((item) => item.legacyExpenseId === rent && item.decision === 'undecided')).toBe(true)
    expect(monthOf(data, '2026-10').candidates).toEqual({ totalCount: 0, items: [], omittedCount: 0 })
  })
})

describe('paridade com as fontes', () => {
  it('devolve exatamente os registros elegíveis de cada fonte, iguais às tabelas e aos leitores existentes', async () => {
    await open()
    await seedLegacy(a, [
      { label: 'Aluguel', amount: 120_000, month: '2026-08' },
      { label: 'Energia', amount: 33_333, month: '2026-09', date: '2026-09-14' },
      { label: 'Taxa', amount: 0, month: '2026-10' },
      { label: 'Depois do corte', amount: 5_000, month: '2026-11' },
    ])
    const [, , , cancelled, supplier] = await seedObligations(a, [
      { label: 'Frete administrativo', amount: 4_500, date: '2026-08-01' },
      { label: 'Contador', amount: 40_000, date: '2026-09-30', status: 'paid' },
      { label: 'Manutenção', amount: 25_000, date: '2026-10-31', status: 'partially_paid' },
      { label: 'Cancelada', amount: 99_000, date: '2026-09-02', status: 'cancelled' },
      { label: 'Fornecedor', amount: 77_000, date: '2026-09-03', origin: 'acquisition_supplier' },
      { label: 'Depois do corte', amount: 1_000, date: '2026-11-05' },
    ])
    await seedLegacy(b, [{ label: 'Aluguel', amount: 1, month: '2026-09' }])
    await seedObligations(b, [{ label: 'Contador', amount: 2, date: '2026-09-01' }])

    const data = await query('2026-08-01', '2026-10-01')
    const legacy = data.months.flatMap((month) => month.legacy.records)
    const operational = data.months.flatMap((month) => month.operational.records)

    const legacyRows = await client.query<{ id: string; label: string; amount: string; date: string | null }>(
      `select id, label, resolved_amount_cents::text as amount, to_char(business_date, 'YYYY-MM-DD') as date
       from public.legacy_period_expenses
       where company_id = $1 and (competence_year, competence_month) between (2026, 8) and (2026, 10)`,
      [a.company],
    )
    const byId = (x: { id: string }, y: { id: string }) => x.id.localeCompare(y.id)
    expect(
      legacy.map(({ id, label, amountCents, businessDate }) => ({ id, label, amount: amountCents, date: businessDate })).sort(byId),
    ).toEqual([...legacyRows.rows].sort(byId))

    const obligationRows = await client.query<{ id: string; label: string; amount: string; date: string; status: string }>(
      `select id, description as label, original_amount_cents::text as amount,
         to_char(competence_date, 'YYYY-MM-DD') as date, status
       from public.financial_obligations
       where company_id = $1 and obligation_origin = 'general_expense' and status <> 'cancelled'
         and competence_date between '2026-08-01' and '2026-10-31'`,
      [a.company],
    )
    expect(
      operational
        .map(({ id, label, amountCents, competenceDate, status }) => ({ id, label, amount: amountCents, date: competenceDate, status }))
        .sort(byId),
    ).toEqual([...obligationRows.rows].sort(byId))
    expect(operational.map((record) => record.id)).not.toContain(cancelled)
    expect(operational.map((record) => record.id)).not.toContain(supplier)

    const bi01 = await callRpc<{ expenses: { legacy_expense_id: string; resolved_amount_cents: string }[] }>(
      client, a.user, 'query_bi01_legacy_dataset',
      { p_company_id: a.company, p_start_month: '2026-08', p_end_month: '2026-10' },
    )
    expect(bi01.error).toBeNull()
    expect(bi01.data!.expenses.map((row) => [row.legacy_expense_id, row.resolved_amount_cents]).sort()).toEqual(
      legacy.map((row) => [row.id, row.amountCents]).sort(),
    )

    for (const record of operational) {
      const detail = await callRpc<{ obligation: { original_amount_cents: number; description: string; competence_date: string } }>(
        client, a.user, 'get_financial_obligation_detail', { p_company_id: a.company, p_obligation_id: record.id },
      )
      expect(detail.error).toBeNull()
      expect(detail.data!.obligation).toMatchObject({
        description: record.label,
        competence_date: record.competenceDate,
      })
      expect(String(detail.data!.obligation.original_amount_cents)).toBe(record.amountCents)
    }

    for (const month of data.months) {
      for (const source of [month.legacy, month.operational]) {
        expect(source.count).toBe(source.records.length)
        const expected = source.records.length
          ? String(source.records.reduce((sum, record) => sum + BigInt(record.amountCents), 0n))
          : null
        expect(source.subtotalCents).toBe(expected)
      }
    }
  })

  it('separa zero declarado de ausência e preserva centavos acima do limite seguro do JavaScript', async () => {
    await open()
    await seedLegacy(a, [{ label: 'Taxa isenta', amount: 0, month: '2026-09' }])
    await seedObligations(a, [
      { label: 'Grande 1', amount: MAX_AMOUNT, date: '2026-10-01' },
      { label: 'Grande 2', amount: MAX_AMOUNT, date: '2026-10-02' },
      { label: 'Grande 3', amount: MAX_AMOUNT, date: '2026-10-03' },
    ])

    const data = await query('2026-08-01', '2026-10-01')

    expect(monthOf(data, '2026-08')).toMatchObject({
      legacy: { count: 0, subtotalCents: null, records: [] },
      operational: { count: 0, subtotalCents: null, records: [] },
    })
    const september = monthOf(data, '2026-09')
    expect(september.legacy).toMatchObject({ count: 1, subtotalCents: '0' })
    expect(september.legacy.records[0]).toMatchObject({ amountCents: '0', zeroConfirmed: true })
    expect(september.operational).toMatchObject({ count: 0, subtotalCents: null })
    const october = monthOf(data, '2026-10')
    expect(october.operational.subtotalCents).toBe('27021597764222973')
    expect(october.operational.records.map((record) => record.amountCents)).toEqual([MAX_AMOUNT, MAX_AMOUNT, MAX_AMOUNT])
  })

  it('marca registro posterior à abertura sem tratá-lo como prova selada e não grava nada', async () => {
    await open()
    await seedLegacy(a, [{ label: 'Tardia', amount: 100, month: '2026-09', importedAt: '2099-01-01T00:00:00Z' }])
    await seedObligations(a, [{ label: 'Tardia', amount: 100, date: '2026-09-01', recordedAt: '2099-01-01T00:00:00Z' }])
    const digest = async () =>
      (
        await client.query<{ digest: string }>(
          `select md5(coalesce((select string_agg(t::text, '|' order by t::text) from public.legacy_period_expenses t
               where t.company_id = $1), '')
             || coalesce((select string_agg(o::text, '|' order by o::text) from public.financial_obligations o
               where o.company_id = $1), '')
             || coalesce((select string_agg(c::text, '|' order by c::text) from public.company_openings c
               where c.company_id = $1), '')) as digest`,
          [a.company],
        )
      ).rows[0]!.digest
    const before = await digest()

    const data = await query('2026-09-01', '2026-09-01')

    const month = monthOf(data, '2026-09')
    expect(month.legacy.records[0]!.recordedAfterOpening).toBe(true)
    expect(month.operational.records[0]!.recordedAfterOpening).toBe(true)
    expect(data.evidence).toEqual({ kind: 'live_read_not_sealed', sealedByOpening: false, promotesCoverage: false })
    expect(await digest()).toBe(before)
  })
})

describe('recorte e corte', () => {
  it('para no último mês inteiro e sinaliza o mês atravessado sem incluir seus registros', async () => {
    await open()
    await seedLegacy(a, [{ label: 'Novembro', amount: 10, month: '2026-11' }])
    await seedObligations(a, [
      { label: 'Primeiro dia', amount: 1, date: '2026-10-01' },
      { label: 'Último dia', amount: 2, date: '2026-10-31' },
      { label: 'Novembro', amount: 10, date: '2026-11-01' },
    ])

    const data = await query('2026-08-01', '2026-12-01')

    expect(data.status).toBe('ready')
    expect(data.requested).toEqual({ fromMonth: '2026-08', toMonth: '2026-12' })
    expect(data.eligible).toEqual({ fromMonth: '2026-08', toMonth: '2026-10' })
    expect(data.straddlingMonth).toEqual({ competenceKey: '2026-11', withinRequestedWindow: true, excluded: true })
    expect(data.opening).toMatchObject({
      referenceDate: '2026-11-18',
      cutoffSemantics: 'end_of_day_inclusive',
    })
    expect(Object.keys(data.opening!).sort()).toEqual([
      'confirmedAt', 'contractVersion', 'cutoffSemantics', 'openingId', 'referenceDate', 'reviewVersion', 'serverTimezone',
    ])
    expect(data.months.map((month) => month.competenceKey)).toEqual(['2026-08', '2026-09', '2026-10'])
    expect(monthOf(data, '2026-10').operational).toMatchObject({ count: 2, subtotalCents: '3' })

    const earlier = await query('2026-09-01', '2026-09-01')
    expect(earlier.straddlingMonth).toEqual({ competenceKey: '2026-11', withinRequestedWindow: false, excluded: true })

    const after = await query('2026-11-01', '2026-12-01')
    expect(after).toMatchObject({ status: 'no_eligible_months', eligible: null, months: [], truncated: false })
    expect(after.straddlingMonth).toEqual({ competenceKey: '2026-11', withinRequestedWindow: true, excluded: true })
  })

  it('inclui o mês do corte quando a referência é o último dia dele', async () => {
    await open(a, '2026-10-31')
    await seedObligations(a, [{ label: 'Fim de outubro', amount: 7, date: '2026-10-31' }])

    const data = await query('2026-10-01', '2026-11-01')

    expect(data.straddlingMonth).toBeNull()
    expect(data.eligible).toEqual({ fromMonth: '2026-10', toMonth: '2026-10' })
    expect(monthOf(data, '2026-10').operational.subtotalCents).toBe('7')
  })

  it('declara a falta de abertura sem listar registros', async () => {
    await seedLegacy(a, [{ label: 'Sem abertura', amount: 10, month: '2026-09' }])
    await seedObligations(a, [{ label: 'Sem abertura', amount: 10, date: '2026-09-01' }])

    const data = await query('2026-09-01', '2026-10-01')

    expect(data).toMatchObject({
      status: 'no_opening', opening: null, eligible: null, straddlingMonth: null, months: [], truncated: false,
    })
  })

  it('aceita 120 meses e recusa recortes inválidos', async () => {
    await open()
    const widest = await query('2016-11-01', '2026-10-01')
    expect(widest.months).toHaveLength(120)

    const invalid: readonly [string | null, string | null][] = [
      ['2016-10-01', '2026-10-01'],
      ['2026-10-01', '2026-09-01'],
      ['2026-09-02', '2026-10-01'],
      ['2026-09-01', '2026-10-31'],
      ['1969-12-01', '1970-01-01'],
      ['2100-12-01', '2101-01-01'],
      [null, '2026-10-01'],
      ['2026-10-01', null],
    ]
    for (const [from, to] of invalid) {
      const result = await callRpc(client, a.user, RPC, { p_company_id: a.company, p_from_month: from, p_to_month: to })
      expect(result.error?.code, `${from} → ${to}`).toBe('22023')
    }
  })
})

describe('teto das evidências', () => {
  it('conta 750 mil pares com coincidência parcial e preserva a ordem das 25 sugestões', async () => {
    await open()
    const size = 1000
    const legacyIds = await seedLegacy(a, Array.from({ length: size }, (_, index) => ({
      label: 'Aluguel', month: '2026-09', amount: 100 + index % 2,
    })))
    const operationalIds = await seedObligations(a, Array.from({ length: size }, (_, index) => ({
      label: index % 2 === 0 ? 'Aluguel' : 'Condomínio',
      date: '2026-09-01',
      amount: 100,
    })))

    const month = monthOf(await query('2026-09-01', '2026-09-01'), '2026-09')
    expect(month.legacy).toMatchObject({ count: size, subtotalCents: '100500', omittedRecordCount: 975 })
    expect(month.operational).toMatchObject({ count: size, subtotalCents: '100000', omittedRecordCount: 975 })
    expect(month.candidates).toMatchObject({ totalCount: 750000, omittedCount: 749975 })
    const [firstLegacy] = [...legacyIds].sort()
    const firstMatchesByAmount = legacyIds.indexOf(firstLegacy!) % 2 === 0
    const firstOperationalIds = operationalIds.filter((_, index) => firstMatchesByAmount || index % 2 === 0)
      .sort().slice(0, 25)
    expect(month.candidates.items.map((candidate) => [candidate.legacyExpenseId, candidate.obligationId]))
      .toEqual(firstOperationalIds.map((id) => [firstLegacy, id]))
  }, 30_000)

  it('conta e soma antes do teto e informa o que ficou de fora', async () => {
    await open()
    await seedLegacy(a, Array.from({ length: 30 }, () => ({ label: 'Aluguel', amount: 100, month: '2026-09' })))
    await seedObligations(a, Array.from({ length: 30 }, () => ({ label: 'Aluguel', amount: 100, date: '2026-09-01' })))

    const data = await query('2026-09-01', '2026-10-01')

    expect(data.truncated).toBe(true)
    const month = monthOf(data, '2026-09')
    for (const source of [month.legacy, month.operational]) {
      expect(source).toMatchObject({ count: 30, subtotalCents: '3000', omittedRecordCount: 5 })
      expect(source.records).toHaveLength(25)
    }
    expect(month.candidates).toMatchObject({ totalCount: 900, omittedCount: 875 })
    expect(month.candidates.items).toHaveLength(25)
  })

  it('não marca truncamento no limite exato', async () => {
    await open()
    await seedObligations(a, Array.from({ length: 25 }, (_, n) => ({ label: `Item ${n}`, amount: 100 + n, date: '2026-09-01' })))

    const data = await query('2026-09-01', '2026-09-01')

    expect(data.truncated).toBe(false)
    expect(monthOf(data, '2026-09').operational).toMatchObject({ count: 25, omittedRecordCount: 0 })
  })

  it('lista primeiro os registros com candidato e avisa quando o par cita um registro fora da lista', async () => {
    await open()
    await seedLegacy(a, [{ label: 'Aluguel', amount: 100, month: '2026-09' }])
    const late = await seedObligations(a, [{ label: 'Aluguel', amount: 100, date: '2026-09-30' }])
    await seedObligations(a, Array.from({ length: 30 }, (_, n) => ({ label: `Outro ${n}`, amount: 1_000 + n, date: '2026-09-01' })))

    const first = monthOf(await query('2026-09-01', '2026-09-01'), '2026-09')
    expect(first.operational.records[0]!.id).toBe(late[0])
    expect(first.operational.omittedRecordCount).toBe(6)

    // 26 candidatos cujas datas andam na ordem inversa dos ids: o primeiro par cita o registro mais tardio.
    await seedObligations(a, Array.from({ length: 26 }, (_, n) => ({
      id: sequentialId(n + 1),
      label: 'Aluguel',
      amount: 100,
      date: `2026-10-${String(26 - n).padStart(2, '0')}`,
    })))
    await seedLegacy(a, [{ label: 'Aluguel', amount: 100, month: '2026-10' }])

    const october = monthOf(await query('2026-10-01', '2026-10-01'), '2026-10')
    expect(october.candidates).toMatchObject({ totalCount: 26, omittedCount: 1 })
    expect(october.candidates.items[0]).toMatchObject({
      obligationId: sequentialId(1), legacyRecordListed: true, operationalRecordListed: false,
    })
    expect(october.operational.records.map((record) => record.id)).not.toContain(sequentialId(1))
  })
})

describe('acesso', () => {
  const args = (company: string) => ({ p_company_id: company, p_from_month: '2026-09-01', p_to_month: '2026-09-01' })

  it('isola empresas e recusa estranho, vínculo revogado e sessão sem identidade', async () => {
    await open(a)
    await open(b)
    await seedObligations(a, [{ label: 'Só da A', amount: 100, date: '2026-09-01' }])

    expect(monthOf(await query('2026-09-01', '2026-09-01', b), '2026-09').operational.count).toBe(0)

    const stranger = await callRpc(client, b.user, RPC, args(a.company))
    expect(stranger.error?.code).toBe('42501')
    const reverse = await callRpc(client, a.user, RPC, args(b.company))
    expect(reverse.error?.code).toBe('42501')
    const noIdentity = await callRpc(client, null, RPC, args(a.company))
    expect(noIdentity.error?.code).toBe('42501')

    await client.query("update public.company_memberships set status = 'revoked' where company_id = $1", [a.company])
    const revoked = await callRpc(client, a.user, RPC, args(a.company))
    expect(revoked.error?.code).toBe('42501')
  })

  it('só concede execução a authenticated e é estável, definer e de search_path fixo', async () => {
    const signature = `public.${RPC}(uuid, date, date)`
    for (const [role, expected] of [['authenticated', true], ['anon', false], ['service_role', false]] as const) {
      const granted = await client.query<{ ok: boolean }>(
        'select has_function_privilege($1, $2::regprocedure, $3) as ok',
        [role, signature, 'execute'],
      )
      expect(granted.rows[0]!.ok, role).toBe(expected)
    }
    const publicGrant = await client.query<{ n: string }>(
      `select count(*) as n from pg_proc p, aclexplode(p.proacl) acl
       where p.oid = $1::regprocedure and acl.grantee = 0`,
      [signature],
    )
    expect(publicGrant.rows[0]!.n).toBe('0')
    const definition = await client.query<{ provolatile: string; prosecdef: boolean; proconfig: string[] }>(
      'select provolatile, prosecdef, proconfig from pg_proc where oid = $1::regprocedure',
      [signature],
    )
    expect(definition.rows[0]).toEqual({ provolatile: 's', prosecdef: true, proconfig: ['search_path=pg_catalog'] })

    await client.query('savepoint anon_call')
    await client.query('set local role anon')
    await expect(client.query(`select public.${RPC}($1, '2026-09-01', '2026-09-01')`, [a.company])).rejects.toMatchObject({
      code: '42501',
    })
    await client.query('rollback to savepoint anon_call')
    await client.query('reset role')
  })
})

describe('BI-04 · leitura viva da passagem única', () => {
  const rpc = 'query_bi04_reconciled_months'
  const args = (p_company_id = a.company, p_from_month = '2026-10-01', p_to_month = '2026-12-01') =>
    ({ p_company_id, p_from_month, p_to_month })
  async function live(db = client) {
    const result = await callRpc(db, a.user, rpc, args())
    expect(result.error).toBeNull()
    const parsed = parseLiveMonths(result.data)
    expect(parsed).not.toBeNull()
    return parsed!.months
  }
  const legacy = (seeds: Parameters<typeof seedLegacySales>[2], db = client) =>
    seedLegacySales(db, { company: a.company, owner: a.user, batch: randomUUID() }, seeds)

  async function close(month: number, source: 'legacy' | 'operational') {
    const period = { p_company_id: a.company, p_source: source, p_competence_year: 2026, p_competence_month: month }
    const check = await callRpc<{ evidence: { evidence_fingerprint: string }; checklist_fingerprint: string }>(
      client, a.user, 'review_bi01_period_closing', period)
    expect(check.error).toBeNull()
    const result = await callRpc(client, a.user, 'confirm_bi01_period_closing_with_checklist', {
      ...period, p_idempotency_key: randomUUID(), p_expected_evidence_fingerprint: check.data!.evidence.evidence_fingerprint,
      p_zero_activity_verified: false, p_general_expenses_coverage_attested: false,
      p_checklist_fingerprint: check.data!.checklist_fingerprint, p_checklist_acknowledged: true,
      p_note: 'Conferência sintética para o recorde.',
    })
    expect(result.error).toBeNull()
  }

  it.each([
    [50_001, ['2026-10']], [50_000, ['2026-10', '2026-11']], [49_999, ['2026-11']],
  ] as const)('D-24 · histórico com lucro de %i concorre com a transição inteira', async (profit, winners) => {
    await open(a, '2026-11-15')
    await privileged(async () => {
      await legacy([{ label: 'GPU', month: 10, revenue: profit + 1, cost: 1 },
        { label: 'SSD', month: 11, revenue: 50_000, cost: 30_000 }])
      await seedSales(client, a.company, [{ titles: ['GPU'], date: '2026-11-16', revenue: 100_000, cost: 70_000 }])
    })
    const best = async () => bestClosedMonths((await live()).map(m =>
      evaluateLiveMonth(m.month as CompetenceMonthKey, '2026-11', m, false)))
    await close(11, 'legacy')
    expect(await best()).toEqual([])
    await close(11, 'operational')
    expect(await best()).toEqual(['2026-11'])
    await close(10, 'legacy')
    expect(await best()).toEqual(winners)
    await privileged(() => seedSales(client, a.company, [{ titles: ['Retroativa'], date: '2026-11-18' }]))
    expect(await best()).toEqual(['2026-10'])
  })

  it('D-24 · custo ausente impede recorde mesmo com venda conhecida no mês', async () => {
    await open(a, '2026-11-15')
    await privileged(async () => {
      const [id] = await legacy([{ label: 'GPU' }, { label: 'SSD' }])
      await client.query(`update public.legacy_sales_records set unit_cost_cents=null,total_cost_cents=null,
        unit_cost_zero_confirmed=false,unit_cost_absent_confirmed=true where id=$1`, [id])
    })
    await close(10, 'legacy')
    const october = (await live())[0]!
    expect(october.closed).toBe(true)
    expect(evaluateLiveMonth('2026-10', '2026-11', october, false))
      .toMatchObject({ missing: 1, eligible: false, realizedProfit: { status: 'partial' } })
  })

  it('soma outubro, novembro de transição e dezembro, ignora cancelada e detecta inclusão tardia', async () => {
    await open(a, '2026-11-15')
    await privileged(async () => {
      await legacy([
        { label: 'GPU', month: 10, revenue: 90_000, cost: 60_000 },
        { label: 'SSD', month: 11, revenue: 50_000, cost: 30_000 },
      ])
      await seedSales(client, a.company, [
        { titles: ['GPU'], date: '2026-11-16', revenue: 100_000, cost: 70_000 },
        { titles: ['RAM'], date: '2026-12-01', revenue: 15_000, cost: 10_000 },
      ])
    })
    await seedLegacy(a, [
      { label: 'Aluguel', month: '2026-10', amount: 7_000 },
      { label: 'Luz', month: '2026-11', amount: 4_000 },
    ])
    await seedObligations(a, [
      { label: 'Frete geral', date: '2026-11-17', amount: 3_000 },
      { label: 'Cancelada', date: '2026-11-15', amount: 100, status: 'cancelled' },
    ])
    const months = await live()
    const [oct, nov, dec] = months.map((m) => evaluateLiveMonth(m.month as CompetenceMonthKey, '2026-11', m, false))
    expect(oct).toMatchObject({ realizedProfit: { value: 30_000n }, result: { value: 23_000n } })
    expect(nov).toMatchObject({ realizedProfit: { value: 50_000n }, result: { value: 43_000n }, provisional: true })
    expect(dec).toMatchObject({ history: null, realizedProfit: { value: 5_000n } })
    await privileged(async () => {
      await legacy([{ label: 'Após corte', date: '2026-11-16' }, { label: 'Mês posterior', month: 12 }])
      await seedSales(client, a.company, [{ titles: ['Anterior'], date: '2026-10-15' }, { titles: ['Corte'], date: '2026-11-15' }])
    })
    expect((await live()).map((m) => m.conflicts.length)).toEqual([1, 2, 1])
  })

  it('último dia inclui histórico, inclusive zero confirmado, e recusa despesas do outro lado', async () => {
    await open(a, '2026-11-30')
    await privileged(() => legacy([{ label: 'Brinde', date: '2026-11-30', cost: 0, revenue: 12_345 }]))
    expect((await live())[1]).toMatchObject({ conflicts: [], history: { cost: 0n, profit: 12_345n } })
    await seedObligations(a, [{ label: 'Antes', date: '2026-11-30', amount: 1 }])
    await seedLegacy(a, [{ label: 'Depois', month: '2026-12', amount: 2 }])
    expect((await live()).map((m) => m.conflicts.length)).toEqual([0, 1, 1])
  })

  it.each([
    { cost: 100_000, date: '2026-10-01' },
    { cost: 100_001, date: '2026-10-01' },
    { cost: 100_000, date: '2026-11-02' },
  ])('reconfere centavos e competência de vínculo e identifica movimentos posteriores ($cost, $date)', async ({ cost, date }) => {
    await open(a, '2026-11-15')
    const sale = await privileged(async () => {
      const [history] = await legacy([{ label: 'GPU', date: '2026-10-01' }])
      const [id] = await seedSales(client, a.company, [{ titles: ['GPU'], date, cost }])
      await client.query(`insert into public.opening_overlap_decisions
        (company_id,opening_id,pair_key,legacy_record_id,operational_sale_id,decision,state,basis,values_diverge,field_comparisons,acknowledged_pair_keys)
        select company_id,id,'overlap:' || $2::uuid::text || '::' || $3::uuid::text,$2,$3,'link_same_fact','linked','[]',false,'[]','[]'
        from public.company_openings where company_id=$1`, [a.company, history, id])
      await client.query(`insert into public.sale_adjustments
        (company_id,sale_id,adjustment_kind,effective_date,competence_year,competence_month,reason,affected_line_count,
         returned_item_count,revenue_adjustment_cents,cancelled_receivable_cents,cost_completeness,reintegrated_cost_cents,profit_impact_cents,actor_source,command_execution_id)
        values ($1,$2,'post_sale_discount','2026-11-20',2026,11,'Desconto',1,0,500,0,'not_applicable',0,-500,'system',gen_random_uuid())`, [a.company, id])
      await client.query(`insert into public.sale_charge_recoveries
        (company_id,sale_id,charge_id,charge_kind,amount_cents,effective_date,competence_year,competence_month,reason,actor_source,command_execution_id)
        values ($1,$2,gen_random_uuid(),'sale_fee',700,'2026-12-05',2026,12,'Recuperação','system',gen_random_uuid())`, [a.company, id])
      await client.query(`insert into public.inventory_item_cycles
        (company_id,item_id,cycle_number,entry_date,origin_sale_id,base_cost_state,base_cost_cents,base_allocated_cost_cents,
         base_direct_cost_cents,base_direct_cost_entry_count,base_cost_origin,previous_item_version,actor_user_id)
        select company_id,item_id,2,'2026-12-06',sale_id,'known',900,900,0,0,'acquisition_allocation',1,$2
        from public.sale_lines where sale_id=$1`, [id, a.user])
      await client.query(`insert into public.inventory_item_disposals
        (company_id,item_id,cycle_number,disposal_date,competence_year,competence_month,reason_code,previous_status,
         previous_item_version,cost_state,base_cost_cents,management_loss_cents,loss_state,event_id,command_execution_id,actor_user_id)
        select company_id,item_id,2,'2026-12-07',2026,12,'obsolete','available',1,'known',900,900,'recognized',
          gen_random_uuid(),gen_random_uuid(),$2 from public.sale_lines where sale_id=$1`, [id, a.user])
      return id
    })
    const [oct, nov, dec] = await live()
    if (date === '2026-11-02') {
      expect(oct?.conflicts).toHaveLength(1)
      expect(nov?.conflicts).toEqual(oct?.conflicts)
      expect(oct?.conflicts[0]).toContain('2026-10')
      expect(oct?.conflicts[0]).toContain('2026-11')
    } else if (cost === 100_000) {
      expect(oct).toMatchObject({ linked: 1, history: { profit: 50_000n }, operation: null, conflicts: [] })
    } else {
      expect(oct?.conflicts[0]).toContain('1.000,01')
      expect(oct?.conflicts[0]).toContain('1.000,00')
    }
    expect(nov?.operation).toMatchObject({ count: 1, profit: -500n })
    expect(nov?.events[0]).toContain(sale)
    expect(dec?.operation).toMatchObject({ count: 2, profit: -200n, cost: 900n })
    expect(dec?.events).toHaveLength(2)
    expect(dec?.events.every((event) => event.includes(sale))).toBe(true)
  })

  it('isola empresas, recusa revogado e anônimo e confere privilégios e limites', async () => {
    await open(a, '2026-11-15')
    for (const [owner, company] of [[a.user, b.company], [b.user, a.company], [null, a.company]] as const) {
      expect((await callRpc(client, owner, rpc, args(company))).error?.code).toBe('42501')
    }
    for (const [start, end] of [['2026-11-02','2026-12-01'], ['2026-11-01','2026-10-01'], ['2016-12-01','2026-12-01']]) {
      expect((await callRpc(client, a.user, rpc, args(a.company, start, end))).error?.code).toBe('22023')
    }
    const full = await callRpc(client, a.user, rpc, args(a.company, '2017-01-01'))
    expect(parseLiveMonths(full.data)?.months).toHaveLength(120)
    const meta = await client.query(`select provolatile,prosecdef,proconfig,
      has_function_privilege('anon',oid,'execute') as anon,
      has_function_privilege('service_role',oid,'execute') as service,
      has_function_privilege('authenticated',oid,'execute') as member from pg_proc where proname=$1`, [rpc])
    expect(meta.rows).toEqual([{ provolatile: 's', prosecdef: true, proconfig: ['search_path=pg_catalog'], anon: false, service: false, member: true }])
    await privileged(() => client.query("update public.company_memberships set status='revoked' where company_id=$1", [a.company]))
    expect((await callRpc(client, a.user, rpc, args())).error?.code).toBe('42501')
  })

  it('mantém uma fotografia enquanto outra transação confirma nas duas fontes', async () => {
    await open(a, '2026-11-15')
    await client.query('commit')
    const reader = new Client({ connectionString })
    const writer = new Client({ connectionString })
    try {
      await reader.connect()
      await writer.connect()
      await reader.query('begin')
      const pid = (await reader.query('select pg_backend_pid() as id')).rows[0].id
      await writer.query('begin')
      await writer.query('set local session_replication_role = replica')
      await writer.query('lock table public.sale_lines in access exclusive mode')
      const pending = live(reader)
      try {
        await expect.poll(async () => (await client.query('select cardinality(pg_blocking_pids($1)) as n', [pid])).rows[0].n).toBeGreaterThan(0)
        await legacy([{ label: 'Antiga', month: 11 }], writer)
        await seedSales(writer, a.company, [{ titles: ['Nova'], date: '2026-11-16' }])
        await writer.query('commit')
      } catch (err) {
        await writer.query('rollback')
        await pending.catch(() => undefined)
        throw err
      }
      expect((await pending)[1]).toMatchObject({ history: null, operation: null })
      expect((await live(reader))[1]).toMatchObject({ history: { count: 1 }, operation: { count: 1 } })
    } finally {
      await writer.end()
      await reader.end()
    }
  })
})
