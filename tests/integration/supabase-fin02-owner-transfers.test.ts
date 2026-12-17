import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { buildBi03AcquisitionPerformance } from '../../src/analytics/bi03Domain'
import { buildBi03DatasetFromPayload } from '../../src/analytics/supabaseBi03AnalyticsService'
import { buildOperationalMonthlyAnalytics } from '../../src/analytics/domain'
import { normalizeOperationalDatasetPayload } from '../../src/analytics/supabaseAnalyticsService'
import { callRpc, cents, confirmFor, createOwner, REFERENCE, review, seedSales } from './mig03-opening-fixtures'

const url = new URL(process.env.DATABASE_URL!)
const admin = new Client({ connectionString: url.href })
const database = 'fin02_' + randomUUID().replaceAll('-', '')
url.pathname = '/' + database
const db = new Client({ connectionString: url.href })
const other = new Client({ connectionString: url.href })
let company: string, owner: string
const migration = '20261213090000_fin02_owner_transfers.sql'
const apply = async (file: string) => db.query(await readFile('supabase/migrations/' + file, 'utf8'))

beforeAll(async () => {
  await admin.connect()
  await admin.query('create database ' + database)
  await Promise.all([db.connect(), other.connect()])
  await db.query(`create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated;`)
  for (const file of (await readdir('supabase/migrations')).sort()) {
    if (file.endsWith('.sql') && file < migration) await apply(file)
  }
  await db.query('begin')
  const scope = await createOwner(db, 'FIN-02 sintética')
  company = scope.company
  owner = scope.user
  const input = review(company)
  const opening = await confirmFor({ client: db, company: () => company, owner: () => owner }, {
    ...input, balances: [{ ...input.balances[0]!, amount: { kind: 'declared', cents: cents(200000) } },
      input.balances[1]!, input.balances[2]!],
  })
  expect(opening.error).toBeNull()
  await db.query('set local session_replication_role = replica')
  await seedSales(db, company, [{ titles: ['GPU'], date: '2026-11-21' }])
  const lot = await db.query(`insert into public.acquisitions(company_id, acquisition_type, title, competence_date,
    contracted_amount_cents, recorded_by_source) values ($1,'lot','Lote','2026-11-01',100000,'system') returning id`, [company])
  await db.query(`update public.sale_lines set origin_acquisition_id=$1, origin_acquisition_title='Lote',
    origin_acquisition_competence_date='2026-11-01' where company_id=$2`, [lot.rows[0].id, company])
  await db.query('update public.inventory_items set origin_acquisition_id=$1, allocated_cost_cents=100000 where company_id=$2',
    [lot.rows[0].id, company])
  await db.query('set local session_replication_role = origin')
  const before = await rpc('query_company_financial_overview')
  await apply(migration)
  const after = await rpc('query_company_financial_overview')
  expect(after).toMatchObject(before as object)
  await db.query('commit')
}, 60000)

afterAll(async () => {
  await Promise.all([db.end(), other.end()])
  await admin.query('drop database if exists ' + database)
  await admin.end()
})

async function rpc<T = unknown>(name: string, args = {}) {
  const result = await callRpc<T>(db, owner, name, { p_company_id: company, ...args })
  expect(result.error).toBeNull()
  return result.data!
}

const withdrawal = { p_kind: 'withdrawal', p_amount_cents: 80000, p_effective_date: '2026-11-21', p_payment_method: 'pix' }
function write(args: object, client = db, user = owner) {
  return callRpc<{ eventId: string }>(client, user, 'record_owner_transfer', {
    p_company_id: company, p_idempotency_key: randomUUID(), ...args,
  })
}

async function snapshot(expectedCash: number) {
  const position = await rpc<{
    cash: { proof: { opening: { openingCashBalanceCents: string }; postCutoffLedger: { netCents: string } } }
    openingBalances: { receivable: { remainingCents: string }; payable: { remainingCents: string } }
  }>('query_bi04_position_components', { p_position_date: (await rpc<{ serverBusinessDate: string }>('query_opening_cash_position')).serverBusinessDate })
  const { opening, postCutoffLedger } = position.cash.proof
  const cash = Number(opening.openingCashBalanceCents) + Number(postCutoffLedger.netCents)
  expect(cash).toBe(expectedCash)
  const { receivable, payable } = position.openingBalances
  expect(cash + Number(receivable.remainingCents) - Number(payable.remainingCents)).toBe(expectedCash + 80000)
  const dataset = await rpc('query_bi01_operational_dataset', { p_start_month: '2026-11', p_end_month: '2026-11' })
  const report = buildOperationalMonthlyAnalytics(normalizeOperationalDatasetPayload(dataset), {
    source: 'operational', startMonth: '2026-11', endMonth: '2026-11',
  })
  const lots = buildBi03AcquisitionPerformance(buildBi03DatasetFromPayload(company, await rpc('query_bi03_acquisition_dataset')))
  expect(lots.lots).toHaveLength(1)
  return {
    lots: lots.lots, months: report.competenceSeries,
    result: await rpc('query_company_managerial_result'),
    closing: (await rpc<{ evidence: { evidence_fingerprint: string } }>('review_bi01_period_closing', period())).evidence,
  }
}

const period = () => ({ p_source: 'operational', p_competence_year: 2026, p_competence_month: 11 })

it('upgrade, caixa e posição líquida, sem alterar vendas, despesas, peças, lotes ou fechamento', async () => {
  await db.query('begin')
  try {
    const initial = await snapshot(200000)
    const request = { ...withdrawal, p_idempotency_key: randomUUID(), p_note: 'x'.repeat(500) }
    const first = await write(request)
    expect(first.error).toBeNull()
    expect(await write(request)).toEqual(first)
    expect((await write({ ...request, p_amount_cents: 1 })).error?.code).toBe('P0409')
    expect((await write({ ...withdrawal, p_kind: 'contribution', p_amount_cents: 50000 })).error).toBeNull()
    expect(await snapshot(170000)).toEqual(initial)
    const reversed = await write({ p_reversal_of: first.data!.eventId, p_reason: 'Correção' })
    expect(reversed.error).toBeNull()
    expect(await snapshot(250000)).toEqual(initial)
    expect(await rpc('query_owner_transfers', { p_start_date: '2026-11-01', p_end_date: '2026-11-30' }))
      .toMatchObject({ months: { '2026-11': { withdrawnCents: '0', contributedCents: '50000' } } })
    expect(await rpc('query_company_financial_overview', { p_origin: 'owner_withdrawal_reversal' }))
      .toMatchObject({ cash_filtered: { by_origin: { owner_withdrawal_reversal: '80000' } } })
    expect(await rpc('export_company_financial_entries', { p_kind: 'cash', p_origin: 'owner_withdrawal' }))
      .toMatchObject({ items: [{ entry_origin: 'owner_withdrawal', payment_method: 'pix' }] })
    expect(await rpc('get_idempotent_command_result', {
      p_command_type: 'record_owner_transfer', p_idempotency_key: request.p_idempotency_key,
    })).toMatchObject([{ command_status: 'completed' }])
    expect(await rpc('confirm_bi01_period_closing', { ...period(), p_idempotency_key: randomUUID(),
      p_expected_evidence_fingerprint: initial.closing.evidence_fingerprint, p_general_expenses_coverage_attested: true }))
      .toMatchObject({ result_after_general_expenses_cents: '50000' })
    expect((await write({ p_reversal_of: reversed.data!.eventId, p_reason: 'Não' })).error?.code).toBe('22023')
  } finally { await db.query('rollback') }
})

it('recusa valores e datas inválidos, outra empresa, acesso anônimo e escrita direta', async () => {
  await db.query('begin')
  try {
    for (const patch of [{ p_amount_cents: 0 }, { p_amount_cents: -1 }, { p_kind: 'sale' },
      { p_effective_date: REFERENCE }, { p_effective_date: '2099-01-01' }, { p_effective_date: '2020-01-01' },
      { p_payment_method: 'unknown' }, { p_note: 'a'.repeat(501) }]) {
      expect((await write({ ...withdrawal, ...patch })).error?.code).toBe('22023')
    }
    const outsider = await createOwner(db, 'Outra empresa')
    expect((await write(withdrawal, db, outsider.user)).error?.code).toBe('42501')
    expect((await callRpc(db, outsider.user, 'query_owner_transfers', {
      p_company_id: company, p_start_date: REFERENCE, p_end_date: REFERENCE,
    })).error?.code).toBe('42501')
    expect((await db.query(`select proname from pg_proc where proname in ('record_owner_transfer','query_owner_transfers')
      and has_function_privilege('anon',oid,'EXECUTE')`)).rows).toEqual([])
    await db.query('set local role authenticated')
    await expect(db.query('insert into public.owner_transfers default values')).rejects.toMatchObject({ code: '42501' })
  } finally { await db.query('rollback') }
})

it('isola os dados por RLS, cancela chave incerta e estorna aporte no mesmo dia', async () => {
  await db.query('begin')
  try {
    const key = randomUUID()
    expect(await rpc('abandon_idempotent_command', {
      p_command_type: 'record_owner_transfer', p_idempotency_key: key,
    })).toMatchObject([{ outcome: 'abandoned' }])
    expect((await write({ ...withdrawal, p_idempotency_key: key })).error?.code).toBe('P0410')
    const contribution = await write({ ...withdrawal, p_kind: 'contribution' })
    expect(contribution.error).toBeNull()
    const reversal = await write({ p_reversal_of: contribution.data!.eventId, p_reason: 'Correção' })
    expect(reversal.error).toBeNull()
    expect((await db.query(`select entry_direction, effective_date::text, payment_method from public.cash_entries
      where owner_transfer_id=$1`, [reversal.data!.eventId])).rows)
      .toEqual([{ entry_direction: 'outflow', effective_date: '2026-11-21', payment_method: 'pix' }])
    const outsider = await createOwner(db, 'Sem acesso')
    await db.query('set local role authenticated')
    await db.query("select set_config('request.jwt.claim.sub',$1,true)", [outsider.user])
    expect((await db.query('select id from public.owner_transfers where company_id=$1', [company])).rows).toEqual([])
    await db.query('reset role')
    await db.query("update public.company_memberships set status='revoked' where company_id=$1", [company])
    expect((await write(withdrawal)).error?.code).toBe('42501')
    expect((await callRpc(db, owner, 'query_owner_transfers', {
      p_company_id: company, p_start_date: REFERENCE, p_end_date: REFERENCE,
    })).error?.code).toBe('42501')
  } finally { await db.query('rollback') }
})

it('permite retirada acima do caixa e serializa estornos de chaves distintas', async () => {
  await db.query('begin')
  const first = await write({ ...withdrawal, p_amount_cents: 300000 })
  expect(first.error).toBeNull()
  const target = { p_reversal_of: first.data!.eventId }
  expect((await write({ ...target, p_reason: '   ' })).error?.code).toBe('22023')
  await db.query('commit')
  async function reverse(client: Client) {
    await client.query('begin')
    const result = await write({ ...target, p_reason: 'Correção' }, client)
    await client.query('commit')
    return result
  }
  const results = await Promise.all([reverse(db), reverse(other)])
  expect(results.filter(r => r.data)).toHaveLength(1)
  expect(results.find(r => r.error)?.error?.code).toBe('22023')
})
