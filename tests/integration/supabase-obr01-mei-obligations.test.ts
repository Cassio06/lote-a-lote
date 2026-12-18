import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import type { FiscalRevenue } from '../../src/finance/fiscalRevenue'
import type { MeiItem, MeiObligations } from '../../src/finance/meiObligations'
import { callRpc, createOwner, seedItems, seedSales, snapshotUntouched, type Scope } from './mig03-opening-fixtures'

const url = new URL(process.env.DATABASE_URL!)
const admin = new Client({ connectionString: url.href })
const database = 'obr01_' + randomUUID().replaceAll('-', '')
url.pathname = '/' + database
const db = new Client({ connectionString: url.href })
const migration = '20261217120000_obr01_mei_obligations.sql'
let scope: Scope
let beforeUpgrade: { scope: Scope; args: Record<string, unknown> }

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
      await db.query('begin')
      const owner = await createOwner(db, 'Venda anterior à migration')
      const [item] = await seedItems(db, owner.company, [{ title: 'GPU anterior' }])
      const { rows: [date] } = await db.query("select (now() at time zone 'America/Sao_Paulo')::date::text as today")
      const args = { p_company_id: owner.company, p_idempotency_key: randomUUID(), p_origin_kind: 'direct',
        p_delivery_date: date.today, p_items: [{ item_id: item, expected_version: 1, gross_amount_cents: 1000 }] }
      expect((await callRpc(db, owner.user, 'confirm_sale', args)).error).toBeNull()
      beforeUpgrade = { scope: owner, args }
      await db.query('commit')
      for (const name of [
        'confirm_sale(uuid,text,text,date,jsonb,bigint,bigint,text,date,bigint,text,date,text,text,text,text,text,uuid,integer,bigint,jsonb,jsonb,jsonb)',
        'get_sale_detail(uuid,uuid)', 'get_idempotent_command_result(uuid,text,text)', 'abandon_idempotent_command(uuid,text,text)',
      ]) {
        const { rows: [row] } = await db.query('select pg_get_functiondef($1::regprocedure) as ddl', ['public.' + name])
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
  scope = await createOwner(db, 'Empresa sintética OBR')
})
afterEach(() => db.query('rollback'))

const rpc = <T = unknown>(name: string, args: Record<string, unknown> = {}, actor = scope.user, client = db) =>
  callRpc<T>(client, actor, name, { p_company_id: scope.company, ...args })

async function ok<T = unknown>(name: string, args: Record<string, unknown> = {}) {
  const result = await rpc<T>(name, args)
  expect(result.error).toBeNull()
  return result.data!
}

const settings = (p_starts_on: string, p_regime = 'mei') => ok('manage_fiscal_settings', {
  p_idempotency_key: randomUUID(), p_regime, p_starts_on,
})
const query = (args = {}) => ok<MeiObligations>('query_mei_obligations', args)
const manage = (change: Record<string, unknown>, key = randomUUID(), user = scope.user, client = db) =>
  rpc<{ eventId: string }>('manage_mei_obligations', { p_idempotency_key: key, p_change: change }, user, client)

async function save(change: Record<string, unknown>) {
  const result = await manage(change)
  expect(result.error).toBeNull()
  return result.data!
}

async function at(today: string) {
  const { rows } = await db.query<{ kind: MeiItem['kind']; period: string; due: string; reference_id: string | null }>(
    `select kind,period::text,due_on::text as due,reference_id
     from internal.obligation_items($1,$2,internal.obligation_mei_start($1,$2))`, [scope.company, today])
  return rows
}

it('reconhece a vigência do MEI e detecta DAS ausente, próximo, vencido e pago pela baixa existente', async () => {
  expect(await query()).toMatchObject({ startsOn: null, items: [], monthReport: null, annualReport: null })
  await settings('2027-01-01')
  expect(await at('2026-12-31')).toEqual([])
  expect(await at('2027-12-31')).not.toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'dasn' })]))
  expect(await at('2028-01-01')).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'dasn', period: '2027-01-01', due: '2028-05-31' }),
  ]))
  await settings('2024-01-15')
  expect(await at('2024-01-14')).toEqual([])
  expect(await at('2024-01-15')).toEqual([
    { kind: 'das_missing', period: '2024-01-01', due: '2024-02-20', reference_id: null },
  ])
  await ok('create_categorized_expense', {
    p_expense_category: 'das_mei', p_idempotency_key: randomUUID(), p_obligation_origin: 'general_expense',
    p_description: 'DAS sintético', p_original_amount_cents: 7000, p_competence_date: '2024-01-15', p_due_date: '2024-02-20',
  })
  const das = () => db.query<{ id: string }>("select id from financial_obligations where expense_category = 'das_mei'")
  const id = (await das()).rows[0]!.id
  expect((await at('2024-02-12')).some(item => item.reference_id === id)).toBe(false)
  for (const today of ['2024-02-13', '2024-02-21']) {
    expect(await at(today)).toEqual(expect.arrayContaining([
      { kind: 'das_open', period: '2024-01-01', due: '2024-02-20', reference_id: id },
    ]))
  }
  await ok('record_financial_settlement', {
    p_idempotency_key: randomUUID(), p_obligation_id: id, p_amount_cents: 7000,
    p_settlement_date: '2024-02-21', p_payment_method: 'pix',
  })
  expect((await at('2024-02-22')).filter(item => item.kind.startsWith('das_'))).toEqual([
    { kind: 'das_missing', period: '2024-02-01', due: '2024-03-20', reference_id: null },
  ])
  await settings('2024-03-01', 'me_simples')
  expect(await at('2024-03-02')).toEqual([])
})

it('registra conclusões e estornos append-only, preserva o reenvio e protege outra empresa', async () => {
  await settings('2024-07-15')
  for (const [kind, period] of [['monthly_report', '2024-07'], ['dasn', '2024']]) {
    const change = { operation: 'confirm', kind, period, note: 'Documento guardado' }
    const key = randomUUID()
    expect((await query()).items).toContainEqual(expect.objectContaining({ kind, period }))
    const first = await manage(change, key)
    expect(first.error).toBeNull()
    expect(await manage(change, key)).toEqual(first)
    expect((await manage({ ...change, note: 'Diferente' }, key)).error?.code).toBe('P0409')
    expect((await manage(change)).error?.code).toBe('P0409')
    expect((await query()).items).not.toContainEqual(expect.objectContaining({ kind, period }))
    const referenceId = first.data!.eventId
    expect((await manage({ operation: 'reverse', referenceId, note: '  ' })).error?.code).toBe('22023')
    await save({ operation: 'reverse', referenceId, note: 'Reabrir para conferência' })
    expect((await query()).items).toContainEqual(expect.objectContaining({ kind, period }))
    expect((await ok('get_idempotent_command_result', {
      p_command_type: 'manage_mei_obligations', p_idempotency_key: key,
    }))).toMatchObject([{ command_status: 'completed' }])
  }
  const dasn = { p_year: 2024 }
  expect((await query(dasn)).annualReport).toEqual({ year: 2024, commerceCents: '0', hadEmployee: false })
  await save({ operation: 'set_employee', period: '2024', hadEmployee: true })
  expect((await query(dasn)).annualReport?.hadEmployee).toBe(true)
  const outsider = await createOwner(db, 'Empresa vizinha')
  expect((await rpc('query_mei_obligations', {}, outsider.user)).error?.code).toBe('42501')
  expect((await manage({ operation: 'set_employee', period: '2024', hadEmployee: false }, randomUUID(), outsider.user)).error?.code).toBe('42501')
  await db.query('set local role authenticated')
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [outsider.user])
  for (const table of ['obligation_confirmations', 'obligation_reminders', 'obligation_dasn_settings']) {
    expect((await db.query('select * from public.' + table)).rows).toEqual([])
    const { rows: [grants] } = await db.query(`select relforcerowsecurity as forced,
      has_table_privilege(oid,'INSERT,UPDATE,DELETE') as write from pg_class where oid = $1::regclass`, ['public.' + table])
    expect(grants).toEqual({ forced: true, write: false })
  }
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [scope.user])
  expect((await db.query('select id from public.obligation_confirmations')).rowCount).toBe(4)
  await db.query('reset role')
})

it('agenda lembretes mensais, trimestrais e anuais e mantém a conclusão por ocorrência', async () => {
  await settings('2024-01-13')
  const frequencies = ['monthly', 'quarterly', 'yearly'] as const
  for (const frequency of frequencies) {
    await save({ operation: 'create_reminder', period: '2024-01', frequency, title: frequency, day: 15 })
  }
  const remindersAt = async (today: string) => (await at(today)).filter(item => item.kind === 'reminder').map(item => item.period).sort()
  expect(await remindersAt('2024-01-14')).toEqual([])
  expect(await remindersAt('2024-01-15')).toEqual(['2024-01-01', '2024-01-01', '2024-01-01'])
  expect(await remindersAt('2024-02-15')).toEqual(['2024-01-01', '2024-01-01', '2024-02-01'])
  expect(await remindersAt('2024-04-15')).toEqual(['2024-01-01', '2024-04-01', '2024-04-01'])
  expect(await remindersAt('2025-01-15')).toEqual(['2025-01-01', '2025-01-01', '2025-01-01'])
  const current = (await query()).businessDate.slice(0, 7)
  const { eventId: referenceId } = await save({ operation: 'create_reminder', period: current, frequency: 'monthly', title: 'Caixa postal', day: 1 })
  const { eventId } = await save({ operation: 'confirm', kind: 'reminder', period: current, referenceId })
  expect((await query()).items.some(i => i.referenceId === referenceId)).toBe(false)
  await save({ operation: 'reverse', referenceId: eventId, note: 'Reabrir' })
  expect((await query()).items.some(i => i.referenceId === referenceId)).toBe(true)
  await save({ operation: 'end_reminder', referenceId })
  expect((await query()).reminders.find(r => r.id === referenceId)?.ended).toBe(true)
  expect((await query()).items.some(i => i.referenceId === referenceId)).toBe(false)
})

it('concilia as notas com o FIS-01, atribui devoluções tardias à venda e preserva valores e fechamento', async () => {
  await settings('2024-07-15')
  await db.query('set local session_replication_role = replica')
  const [, invoiced] = await seedSales(db, scope.company, [
    { date: '2024-07-10', revenue: 444, titles: ['Anterior ao MEI'] },
    { date: '2024-07-15', revenue: 2000, titles: ['Com nota'] },
    { date: '2024-07-16', revenue: 1234, titles: ['Sem nota'] },
  ])
  await db.query(`insert into public.sale_adjustments(company_id,sale_id,adjustment_kind,effective_date,
    competence_year,competence_month,reason,affected_line_count,returned_item_count,revenue_adjustment_cents,cancelled_receivable_cents,
    cost_completeness,reintegrated_cost_cents,profit_impact_cents,actor_source,command_execution_id)
    values($1,$2,'physical_return','2024-08-22',2024,8,'Devolução',1,1,500,0,'complete',0,-500,'system',gen_random_uuid())`,
  [scope.company, invoiced])
  await db.query('set local session_replication_role = origin')
  const p_month = '2024-07-01'
  expect((await query({ p_month })).monthReport).toMatchObject({ withInvoiceCents: '0', withoutInvoiceCents: '2734' })
  const closingArgs = { p_source: 'operational', p_competence_year: 2024, p_competence_month: 7 }
  const before = await snapshotUntouched(db, scope.company)
  const closing = await ok('review_bi01_period_closing', closingArgs)
  const beforeSale = (await db.query("select to_jsonb(s) - 'invoice_issued' as sale from public.sales s where id = $1", [invoiced])).rows
  const p_idempotency_key = randomUUID()
  const invoice = { p_sale_id: invoiced, p_invoice_issued: true, p_idempotency_key }
  const outsider = await createOwner(db, 'Outra empresa')
  expect((await rpc('correct_sale_invoice', invoice, outsider.user)).error?.code).toBe('42501')
  expect(await ok('correct_sale_invoice', invoice)).toEqual(await ok('correct_sale_invoice', invoice))
  expect((await rpc('correct_sale_invoice', { ...invoice, p_invoice_issued: false })).error?.code).toBe('P0409')
  expect(await ok('get_sale_detail', { p_sale_id: invoiced })).toMatchObject({ sale: { invoice_issued: true } })
  expect((await query({ p_month, p_year: 2024 })).monthReport).toEqual({
    period: '2024-07', withInvoiceCents: '1500', withoutInvoiceCents: '1234', totalCents: '2734',
  })
  const fiscal = await ok<FiscalRevenue>('query_fiscal_revenue', { p_year: 2024 })
  expect(fiscal.months[0]?.revenueCents).toBe('2734')
  expect((await query({ p_year: 2024 })).annualReport?.commerceCents).toBe(fiscal.revenueCents)
  expect(await ok('review_bi01_period_closing', closingArgs)).toEqual(closing)
  expect((await db.query("select to_jsonb(s) - 'invoice_issued' as sale from public.sales s where id = $1", [invoiced])).rows).toEqual(beforeSale)
  const after = await snapshotUntouched(db, scope.company)
  delete before['public.sales']
  delete after['public.sales']
  expect(after).toEqual(before)
  expect(await ok('get_idempotent_command_result', {
    p_command_type: 'correct_sale_invoice', p_idempotency_key,
  })).toMatchObject([{ command_status: 'completed' }])
  const abandoned = randomUUID()
  await ok('abandon_idempotent_command', { p_command_type: 'correct_sale_invoice', p_idempotency_key: abandoned })
  expect((await rpc('correct_sale_invoice', { ...invoice, p_idempotency_key: abandoned })).error?.code).toBe('P0410')
})

it('confirma venda com a assinatura nova e a anterior sem regressão de replay', async () => {
  const past = await callRpc(db, beforeUpgrade.scope.user, 'confirm_sale_with_invoice',
    { ...beforeUpgrade.args, p_invoice_issued: false })
  expect(past.error).toBeNull()
  expect((await db.query('select invoice_issued from sales where company_id = $1', [beforeUpgrade.scope.company])).rows)
    .toEqual([{ invoice_issued: false }])
  const [older, newer] = await seedItems(db, scope.company, [{ title: 'GPU A' }, { title: 'GPU B' }])
  const { businessDate } = await query()
  const base = { p_origin_kind: 'direct', p_delivery_date: businessDate }
  const old = { ...base, p_idempotency_key: randomUUID(),
    p_items: [{ item_id: older, expected_version: 1, gross_amount_cents: 3200 }] }
  const next = { ...base, p_idempotency_key: randomUUID(),
    p_items: [{ item_id: newer, expected_version: 1, gross_amount_cents: 3200 }], p_invoice_issued: true }
  await ok('confirm_sale', old)
  await ok('confirm_sale_with_invoice', { ...old, p_invoice_issued: false })
  await ok('confirm_sale_with_invoice', next)
  await ok('confirm_sale_with_invoice', next)
  const legacy = { ...base, p_idempotency_key: next.p_idempotency_key, p_items: next.p_items }
  expect((await rpc('confirm_sale', legacy)).error?.code).toBe('P0409')
  expect((await db.query('select invoice_issued, charged_amount_cents from sales where company_id = $1 order by invoice_issued',
    [scope.company])).rows).toEqual([
    { invoice_issued: false, charged_amount_cents: '3200' }, { invoice_issued: true, charged_amount_cents: '3200' },
  ])
})

it('serializa confirmações da mesma ocorrência com chaves distintas', async () => {
  await settings('2024-07-15')
  await db.query('commit')
  const other = new Client({ connectionString: url.href })
  await other.connect()
  const change = { operation: 'confirm', kind: 'monthly_report', period: '2024-07' }
  async function submit(client: Client) {
    await client.query('begin')
    try {
      return await manage(change, randomUUID(), scope.user, client)
    } finally {
      await client.query('commit')
    }
  }
  try {
    const outcomes = await Promise.all([submit(db), submit(other)])
    expect(outcomes.filter(result => result.error === null)).toHaveLength(1)
    expect(outcomes.filter(result => result.error?.code === 'P0409')).toHaveLength(1)
    expect((await db.query('select id from obligation_confirmations where company_id = $1', [scope.company])).rowCount).toBe(1)
  } finally {
    await other.end()
    await db.query('begin')
  }
})
