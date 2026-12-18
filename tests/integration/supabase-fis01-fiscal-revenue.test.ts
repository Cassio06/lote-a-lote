import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import type { FiscalRevenue } from '../../src/finance/fiscalRevenue'
import { callRpc, createOwner, seedSales, snapshotUntouched, type Scope } from './mig03-opening-fixtures'

const url = new URL(process.env.DATABASE_URL!)
const admin = new Client({ connectionString: url.href })
const database = 'fis01_' + randomUUID().replaceAll('-', '')
url.pathname = '/' + database
const db = new Client({ connectionString: url.href })
let scope: Scope
const migration = '20261217110000_fis01_fiscal_revenue.sql'

beforeAll(async () => {
  await admin.connect()
  await admin.query('create database ' + database)
  await db.connect()
  await db.query(`create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated;`)
  for (const file of (await readdir('supabase/migrations')).sort()) {
    if (!file.endsWith('.sql') || file > migration) continue
    if (file === migration) {
      for (const name of ['get_idempotent_command_result','abandon_idempotent_command']) {
        const { rows: [row] } = await db.query('select pg_get_functiondef($1::regprocedure) as ddl',
          ['public.' + name + '(uuid,text,text)'])
        await db.query(row.ddl.replace(/\r?\n/g, '\r\n'))
      }
    }
    const sql = await readFile('supabase/migrations/' + file, 'utf8')
    await db.query(sql.replace(/\r?\n/g, file === migration ? '\r\n' : '\n'))
  }
}, 60000)

afterAll(async () => {
  await db.end()
  await admin.query('drop database if exists ' + database)
  await admin.end()
})

beforeEach(async () => {
  await db.query('begin')
  scope = await createOwner(db, 'Empresa sintética fiscal')
})
afterEach(() => db.query('rollback'))

const write = (fields: Record<string, unknown>, user = scope.user) =>
  callRpc<{ eventId: string }>(db, user, 'manage_fiscal_settings', {
    p_company_id: scope.company, p_idempotency_key: randomUUID(), p_regime: 'mei', ...fields,
  })

async function save(fields: Record<string, unknown>) {
  const result = await write(fields)
  expect(result.error).toBeNull()
  return result.data!
}

async function query(p_year = 2025) {
  const result = await callRpc<FiscalRevenue>(db, scope.user, 'query_fiscal_revenue', { p_company_id: scope.company, p_year })
  expect(result.error).toBeNull()
  return result.data!
}

async function at(today: string, alertOnly = false) {
  const { rows } = await db.query<{ data: FiscalRevenue | null }>(
    'select internal.compute_fiscal_revenue($1,2025,$2,$3) as data', [scope.company,today,alertOnly])
  return rows[0]!.data
}

const seed = (date: string, revenue: number) => ({ date, revenue, cost: 0, titles: ['GPU sintética'] })
const annual = { p_year: 2025, p_annual_limit_cents: 10000 }

it('mantém histórico, resolve pela data de vigência e pela última versão e protege reenvios', async () => {
  expect(await query()).toMatchObject({ regime: null, revenueCents: '0', limitCents: null })
  const key = randomUUID()
  const start = { p_starts_on: '2025-07-01', p_idempotency_key: key }
  expect(await write(start)).toEqual(await write(start))
  expect((await write({ ...start, p_starts_on: '2025-08-01' })).error?.code).toBe('P0409')
  expect((await callRpc(db, scope.user, 'get_idempotent_command_result', {
    p_company_id: scope.company, p_idempotency_key: key, p_command_type: 'manage_fiscal_settings',
  })).data).toMatchObject([{ command_status: 'completed' }])
  await save({ p_regime: 'me_simples', p_starts_on: '2024-11-01' })
  await save({ p_regime: 'me_simples', p_starts_on: '2026-01-01' })
  await save(annual)
  await save({ ...annual, p_annual_limit_cents: 10001, p_tolerance_basis_points: 1500 })
  await save({ ...annual, p_regime: 'me_simples', p_annual_limit_cents: 12000 })
  expect(await query()).toMatchObject({ regime: 'mei', startsOn: '2025-07-01',
    configuredLimitCents: '10001', limitCents: '5001', ceilingCents: '5751', toleranceBasisPoints: 1500 })
  expect(await at('2025-06-30')).toMatchObject({ regime: 'me_simples', limitCents: '12000', toleranceBasisPoints: 2000 })
  expect(await query(2024)).toMatchObject({ regime: 'me_simples', limitCents: null })
  expect((await db.query('select regime from public.company_fiscal_regimes order by version')).rows)
    .toEqual([{ regime: 'mei' }, { regime: 'me_simples' }, { regime: 'me_simples' }])
  expect((await db.query("select annual_limit_cents from public.fiscal_revenue_limits where regime = 'mei' order by version")).rows)
    .toEqual([{ annual_limit_cents: '10000' }, { annual_limit_cents: '10001' }])
  await save({ p_regime: 'me_simples', p_starts_on: '2025-07-01' })
  expect(await query()).toMatchObject({ regime: 'me_simples', startsOn: '2025-07-01', limitCents: '6000' })
})

it('recorta a atividade por dia, desconta ajustes no mês da venda e projeta com os últimos três meses completos', async () => {
  await db.query('set local session_replication_role = replica')
  const [, , sale, cancelled] = await seedSales(db, scope.company, [
    seed('2025-06-22',900), seed('2025-07-03',800), seed('2025-07-16',2000), seed('2025-08-05',100),
    seed('2025-08-20',2000), seed('2025-09-20',2200), seed('2025-10-20',1800), seed('2025-11-02',500),
    seed('2025-11-20',200),
  ])
  await db.query(`insert into public.sale_adjustments(company_id,sale_id,adjustment_kind,effective_date,
    competence_year,competence_month,reason,affected_line_count,returned_item_count,revenue_adjustment_cents,cancelled_receivable_cents,
    cost_completeness,reintegrated_cost_cents,profit_impact_cents,actor_source,command_execution_id)
    values($1,$2,'physical_return','2025-08-22',2025,8,'Devolução',1,1,500,0,'complete',0,-500,'system',gen_random_uuid()),
          ($1,$3,'receivable_cancellation','2025-08-22',2025,8,'Cancelamento',1,0,100,100,'not_applicable',
            0,-100,'system',gen_random_uuid())`,
  [scope.company,sale,cancelled])
  await db.query('set local session_replication_role = origin')
  expect(await query()).toMatchObject({ regime: null, revenueCents: '9900' })
  const before = await snapshotUntouched(db, scope.company)
  await save({ p_starts_on: '2025-07-15' })
  await save({ ...annual, p_annual_limit_cents: 19000 })
  expect(await at('2025-07-31')).toMatchObject({ revenueCents: '1500', forecastMonth: null })
  expect(await at('2025-09-01')).toMatchObject({ revenueCents: '3500', forecastMonth: '2025-12' })
  expect(await at('2025-11-05')).toMatchObject({
    revenueCents: '8000', limitCents: '9500', remainingCents: '1500', ceilingCents: '11400',
    forecastMonth: '2025-12', ceilingForecastMonth: null, warning: 'attention',
    months: [
      { month: '2025-07', revenueCents: '1500' }, { month: '2025-08', revenueCents: '2000' },
      { month: '2025-09', revenueCents: '2200' }, { month: '2025-10', revenueCents: '1800' },
      { month: '2025-11', revenueCents: '500' },
    ],
  })
  await save({ ...annual, p_annual_limit_cents: 16500 })
  expect(await at('2025-11-05')).toMatchObject({ ceilingForecastMonth: '2025-12' })
  expect(await snapshotUntouched(db, scope.company)).toEqual(before)
})

it('aplica os limiares exatos de aviso, incluindo 95% estrito do teto', async () => {
  await save({ p_starts_on: '2025-01-01' })
  await save(annual)
  await db.query('set local session_replication_role = replica')
  await seedSales(db, scope.company, [6999,1,1500,1500,1400,1,599,1]
    .map((amount,i) => seed('2025-01-0' + (i + 1),amount)))
  await db.query('set local session_replication_role = origin')
  for (const [day, points, warning, nearCeiling] of [
    [1,'6999','normal',false], [2,'7000','attention',false], [3,'8500','near',false],
    [4,'10000','reached',false], [5,'11400','reached',false], [6,'11401','reached',true],
    [7,'12000','reached',true], [8,'12001','reached',true],
  ] as const) {
    expect(await at('2025-01-0' + day)).toMatchObject({ usedBasisPoints: points, warning, nearCeiling, forecastMonth: null })
    const alert = await at('2025-01-0' + day,true)
    if (warning === 'normal') expect(alert).toBeNull()
    else expect(alert?.warning).toBe(warning)
  }
})

it('exige dono ativo, impede escrita direta e reconcilia abandono', async () => {
  const start = { p_starts_on: '2025-07-01' }
  await save(start)
  await save(annual)
  const outsider = await createOwner(db, 'Empresa vizinha')
  expect((await write(start, outsider.user)).error?.code).toBe('42501')
  expect((await callRpc(db, outsider.user, 'query_fiscal_revenue', { p_company_id: scope.company })).error?.code).toBe('42501')
  const key = randomUUID()
  expect((await callRpc(db, scope.user, 'abandon_idempotent_command', {
    p_company_id: scope.company, p_idempotency_key: key, p_command_type: 'manage_fiscal_settings',
  })).data).toMatchObject([{ outcome: 'abandoned' }])
  expect((await write({ ...start, p_idempotency_key: key })).error?.code).toBe('P0410')
  for (const fields of [{ ...start, ...annual }, { ...annual, p_annual_limit_cents: 0 }, { ...annual, p_tolerance_basis_points: 10001 }]) {
    expect((await write(fields)).error?.code).toBe('22023')
  }
  await db.query('set local role authenticated')
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [outsider.user])
  for (const table of ['company_fiscal_regimes','fiscal_revenue_limits']) {
    expect((await db.query('select id from public.' + table)).rows).toEqual([])
    const { rows: [grants] } = await db.query(`select relforcerowsecurity as forced,
      has_table_privilege(oid,'INSERT,UPDATE,DELETE') as write from pg_class where oid = $1::regclass`, ['public.' + table])
    expect(grants).toEqual({ forced: true, write: false })
  }
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [scope.user])
  expect((await db.query('select id from public.company_fiscal_regimes')).rowCount).toBe(1)
  expect((await db.query('select id from public.fiscal_revenue_limits')).rowCount).toBe(1)
})

it('grava uma única versão quando a mesma tentativa chega simultaneamente', async () => {
  await db.query('commit')
  const second = new Client({ connectionString: url.href })
  await second.connect()
  const args = { ...annual, p_company_id: scope.company, p_regime: 'mei', p_idempotency_key: randomUUID() }
  async function submit(client: Client) {
    await client.query('begin')
    try {
      const result = await callRpc(client, scope.user, 'manage_fiscal_settings', args)
      await client.query('commit')
      return result
    } catch (error) {
      await client.query('rollback')
      throw error
    }
  }
  try {
    const [first, replay] = await Promise.all([submit(db), submit(second)])
    expect(first).toMatchObject({ error: null, data: { eventId: expect.any(String) } })
    expect(replay).toEqual(first)
    expect((await db.query('select id from public.fiscal_revenue_limits where company_id = $1', [scope.company])).rowCount)
      .toBe(1)
  } finally {
    await second.end()
    await db.query('begin')
  }
})
