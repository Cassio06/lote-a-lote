import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { callRpc, cents, confirmFor, createOwner, review, seedSales } from './mig03-opening-fixtures'

const url = new URL(process.env.DATABASE_URL!)
const admin = new Client({ connectionString: url.href })
const database = 'fin04_' + randomUUID().replaceAll('-', '')
url.pathname = '/' + database
const db = new Client({ connectionString: url.href })
const other = new Client({ connectionString: url.href })
let company: string, owner: string
const migration = '20261217100000_fin04_cash_boxes.sql'
const apply = async (file: string) => db.query(
  (await readFile('supabase/migrations/' + file, 'utf8')).replace(/\r?\n/g, file === migration ? '\r\n' : '\n'))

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
  const scope = await createOwner(db, 'FIN-04 sintética')
  company = scope.company
  owner = scope.user
  const input = review(company)
  const opening = await confirmFor({ client: db, company: () => company, owner: () => owner }, {
    ...input, balances: [{ ...input.balances[0]!, amount: { kind: 'declared', cents: cents(200000) } },
      input.balances[1]!, input.balances[2]!],
  })
  expect(opening.error).toBeNull()
  await db.query('set local session_replication_role = replica')
  const [id] = await seedSales(db, company, [{ titles: ['GPU'], date: '2026-11-21', revenue: 150010 }])
  await db.query(`insert into public.sale_adjustments(company_id,sale_id,adjustment_kind,effective_date,
    competence_year,competence_month,reason,affected_line_count,returned_item_count,revenue_adjustment_cents,
    cost_completeness,reintegrated_cost_cents,profit_impact_cents,actor_source,command_execution_id)
    values($1,$2,'physical_return','2026-11-22',2026,11,'Devolução',1,1,10000,'complete',5000,-5000,
      'system',gen_random_uuid())`, [company,id])
  await db.query('set local session_replication_role = origin')
  const before = await rpc('query_company_financial_overview')
  for (const signature of [
    'public.get_idempotent_command_result(uuid,text,text)',
    'public.abandon_idempotent_command(uuid,text,text)',
  ]) {
    const { rows: [row] } = await db.query('select pg_get_functiondef($1::regprocedure) as ddl', [signature])
    await db.query(row.ddl.replace(/\r?\n/g, '\r\n'))
  }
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


const move = { p_action: 'transfer', p_source: 'free', p_target: 'tax_reserve',
  p_amount_cents: 3000, p_effective_date: '2026-11-24' }
const rate = { p_action: 'rate', p_basis_points: 500, p_start_month: '2026-11-01' }
const write = (args: object, client = db, user = owner) =>
  callRpc<{ eventId: string }>(client,user,'manage_cash_boxes',{
    p_company_id: company, p_idempotency_key: randomUUID(), ...args,
  })
const boxes = (p_month = '2026-11-01') => rpc('query_cash_boxes',{ p_month })

it('aplica a taxa vigente ao BI-01 líquido, arredonda por mês e acumula sem alterar caixa ou fechamento', async () => {
  await db.query('begin')
  try {
    const closing = () => rpc('review_bi01_period_closing', {
      p_source: 'operational', p_competence_year: 2026, p_competence_month: 11,
    })
    const initial = await closing()
    expect(await boxes()).toMatchObject({ basisPoints: null, period: { recommended: null } })
    const firstRate = await write({ ...rate, p_basis_points: 300 })
    expect(firstRate.error).toBeNull()
    const latestRate = await write(rate)
    expect(latestRate.error).toBeNull()
    const { rows: rateHistory } = await db.query(
      'select id, basis_points from public.tax_reserve_rates where company_id = $1 order by version', [company],
    )
    expect(rateHistory).toEqual([
      { id: firstRate.data!.eventId, basis_points: 300 },
      { id: latestRate.data!.eventId, basis_points: 500 },
    ])
    expect((await write({ ...rate, p_basis_points: 400, p_start_month: '2026-12-01' })).error).toBeNull()
    const request = { ...move, p_idempotency_key: randomUUID() }
    const first = await write(request)
    expect(first.error).toBeNull()
    expect(await write(request)).toEqual(first)
    expect((await write({ ...request, p_amount_cents: 1 })).error?.code).toBe('P0409')
    expect(await rpc('get_idempotent_command_result', {
      p_command_type: 'manage_cash_boxes', p_idempotency_key: request.p_idempotency_key,
    })).toMatchObject([{ command_status: 'completed' }])
    expect(await boxes()).toMatchObject({ basisPoints: 500, period: { recommended: '7001', saved: '3000' },
      balances: { free: '197000', tax_reserve: '3000' }, missing: '4001' })
    const use = await write({ ...move, p_action: 'use', p_source: 'tax_reserve', p_target: 'free',
      p_amount_cents: 100, p_effective_date: '2026-12-01' })
    expect(use.error).toBeNull()
    expect(await boxes('2026-12-01')).toMatchObject({ basisPoints: 400, period: { recommended: '0', used: '100' },
      year: { recommended: '7001', saved: '3000', used: '100' }, missing: '4101' })
    const reverse = (id: string) => write({ p_action: 'reverse', p_reversal_of: id, p_reason: 'Erro' })
    expect((await reverse(first.data!.eventId)).error?.code).toBe('22023')
    expect((await reverse(use.data!.eventId)).error).toBeNull()
    expect((await reverse(use.data!.eventId)).error?.code).toBe('22023')
    expect((await reverse(first.data!.eventId)).error).toBeNull()
    expect(await boxes('2026-12-01')).toMatchObject({ balances: { free: '200000' }, missing: '7001' })
    expect((await db.query('select id from public.cash_entries')).rows).toEqual([])
    expect(await closing()).toEqual(initial)
  } finally { await db.query('rollback') }
})

it('recusa entradas inválidas e isola as duas tabelas e RPCs por empresa', async () => {
  await db.query('begin')
  try {
    for (const args of [{ ...move, p_action: 'use' }, { ...move, p_target: 'free' }, { ...move, p_amount_cents: 0 },
      { ...move, p_effective_date: '2099-01-01' }, { ...move, p_reason: 'a'.repeat(501) },
      { ...rate, p_basis_points: 10001 }, { ...rate, p_start_month: '2026-01-02' }]) {
      expect((await write(args)).error?.code).toBe('22023')
    }
    const key = randomUUID()
    expect(await rpc('abandon_idempotent_command', {
      p_command_type: 'manage_cash_boxes', p_idempotency_key: key,
    })).toMatchObject([{ outcome: 'abandoned' }])
    expect((await write({ ...rate, p_idempotency_key: key })).error?.code).toBe('P0410')
    expect((await write(rate)).error).toBeNull()
    expect((await write(move)).error).toBeNull()
    const outsider = await createOwner(db, 'Outra empresa')
    expect((await write(move, db, outsider.user)).error?.code).toBe('42501')
    expect((await callRpc(db, outsider.user, 'query_cash_boxes', {
      p_company_id: company, p_month: '2026-11-01',
    })).error?.code).toBe('42501')
    await db.query('set local role authenticated')
    await db.query("select set_config('request.jwt.claim.sub',$1,true)", [outsider.user])
    for (const table of ['cash_box_movements','tax_reserve_rates']) {
      expect((await db.query('select id from public.' + table)).rows).toEqual([])
      expect((await db.query("select has_table_privilege($1,'INSERT,UPDATE,DELETE') as can_write", [table])).rows[0].can_write).toBe(false)
    }
  } finally { await db.query('rollback') }
})

it('recusa alocação acima do caixa livre e mantém a reserva quando há saída no caixa', async () => {
  await db.query('begin')
  try {
    expect((await write({ ...move, p_amount_cents: 200001 })).error?.message).toBe('insufficient_box_balance')
    expect((await write({ ...move, p_amount_cents: 200000 })).error).toBeNull()
    await rpc('record_owner_transfer', {
      p_idempotency_key: randomUUID(), p_kind: 'withdrawal', p_amount_cents: 1000,
      p_effective_date: '2026-11-24', p_payment_method: 'pix',
    })
    expect(await boxes()).toMatchObject({ balances: { free: '-1000', tax_reserve: '200000' } })
    expect((await write({ ...move, p_action: 'use', p_source: 'tax_reserve', p_target: 'free',
      p_amount_cents: 1000 })).error).toBeNull()
    expect(await boxes()).toMatchObject({ balances: { free: '0', tax_reserve: '199000' } })
  } finally { await db.query('rollback') }
})

it('serializa débitos concorrentes de uma caixinha', async () => {
  await db.query('begin')
  expect((await write(move)).error).toBeNull()
  await db.query('commit')
  async function debit(client: Client) {
    await client.query('begin')
    const result = await write({ ...move, p_source: 'tax_reserve', p_target: 'warranty_reserve' }, client)
    await client.query('commit')
    return result
  }
  const results = await Promise.all([debit(db), debit(other)])
  expect(results.filter(r => r.data)).toHaveLength(1)
  expect(results.find(r => r.error)?.error?.code).toBe('22023')
})
