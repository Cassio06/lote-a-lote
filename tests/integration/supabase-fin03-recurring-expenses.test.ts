import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { callRpc, createOwner } from './mig03-opening-fixtures'

const url = new URL(process.env.DATABASE_URL!)
const admin = new Client({ connectionString: url.href })
const database = 'fin03_' + randomUUID().replaceAll('-', '')
url.pathname = '/' + database
const db = new Client({ connectionString: url.href })
const other = new Client({ connectionString: url.href })
let company: string, owner: string
const migration = '20261217090000_fin03_recurring_expenses.sql'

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
    if (file.endsWith('.sql') && file < migration) await db.query((await readFile('supabase/migrations/' + file, 'utf8')).replaceAll('\r\n', '\n'))
  }
  await db.query('begin')
  const scope = await createOwner(db, 'FIN-03 sintética')
  company = scope.company
  owner = scope.user
  await rpc('create_financial_obligation', manual)
  await db.query('commit; begin')
  await db.query((await readFile('supabase/migrations/' + migration, 'utf8')).replace(/\r?\n/g, '\r\n'))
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

const manual = { p_obligation_origin: 'general_expense', p_description: 'Anterior', p_competence_date: '2024-01-10',
  p_original_amount_cents: 2000, p_idempotency_key: randomUUID() }
const template = { p_action: 'create', p_category: 'das_mei', p_amount_cents: 5000, p_due_day: 20,
  p_due_month_offset: 1, p_start_month: '2024-01-01', p_end_month: '2024-05-01', p_description: 'DAS' }
const month = { p_source: 'operational', p_competence_year: 2024, p_competence_month: 1 }
const generate = (through: string) => rpc<{ created: number; skipped: string[] }>('materialize_recurring_expenses', { p_up_to_month: through })
const manage = (args: object) => rpc<{ id: string }>('manage_expense', { p_idempotency_key: randomUUID(), ...args })
const review = () => rpc<{ evidence: { evidence_fingerprint: string } }>('review_bi01_period_closing', month)
const reject = async (name: string, args: object, user = owner) => {
  const result = await callRpc(db, user, name, { p_company_id: company, p_idempotency_key: randomUUID(), ...args })
  expect(result.error).toBeTruthy()
}

it('classifica sem mudar fechamento, caixa ou valor e preserva o contrato antigo', async () => {
  await db.query('begin')
  const { id, expense_category } = (await db.query('select * from financial_obligations')).rows[0]
  expect(expense_category).toBeNull()
  const before = await review()
  expect(before.evidence.evidence_fingerprint).toMatch(/^[a-f0-9]{64}$/)
  const command = { p_action: 'classify', p_id: id, p_version: 1, p_category: 'other', p_idempotency_key: randomUUID() }
  expect(await manage(command)).toEqual(await manage(command))
  expect((await review()).evidence).toEqual(before.evidence)
  expect((await db.query('select expense_category,original_amount_cents,status from financial_obligations')).rows)
    .toEqual([{ expense_category: 'other', original_amount_cents: '2000', status: 'open' }])
  expect((await db.query('select * from cash_entries')).rowCount).toBe(0)
  const args = { ...manual, p_idempotency_key: randomUUID(), p_expense_category: 'marketing', p_initial_payment_cents: 2000,
    p_initial_payment_date: '2024-01-10', p_payment_method: 'pix' }
  await reject('create_categorized_expense', { ...args, p_expense_category: null })
  await reject('create_categorized_expense', { ...args, p_expense_category: 'invalid' })
  await rpc('create_categorized_expense', args)
  await reject('create_categorized_expense', { ...args, p_expense_category: 'other' })
  for (const p_kind of ['cash', 'obligations']) {
    expect(await rpc('export_company_financial_entries', { p_kind })).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ expense_category: 'marketing' })]),
    })
  }
  expect(await rpc('query_company_financial_overview')).toMatchObject({ cash_entries: [{ expense_category: 'marketing' }] })
  await db.query('rollback')
})

it('respeita fechamento, vigência, edição, vencimento e cancelamento sem duplicar', async () => {
  await db.query('begin')
  await rpc('confirm_bi01_period_closing', { ...month, p_idempotency_key: randomUUID(),
    p_expected_evidence_fingerprint: (await review()).evidence.evidence_fingerprint, p_zero_activity_verified: true })
  const { id } = await manage(template)
  await reject('materialize_recurring_expenses', { p_up_to_month: '2999-01-01' })
  expect(await generate('2024-02-01')).toMatchObject({ created: 1, skipped: ['2024-01'] })
  expect((await generate('2024-02-01')).created).toBe(0)
  await manage({ ...template, p_id: id, p_version: 1, p_action: 'edit', p_amount_cents: 6000, p_due_month_offset: 0 })
  await manage({ p_action: 'end', p_id: id, p_version: 2, p_end_month: '2024-03-01' })
  expect((await generate('2024-06-01')).created).toBe(1)
  const rows = (await db.query(`select id,competence_date::text,due_date::text,original_amount_cents from financial_obligations
    where recurring_template_id = $1 order by recurring_month`, [id])).rows
  expect(rows).toMatchObject([
    { competence_date: '2024-02-01', due_date: '2024-03-20', original_amount_cents: '5000' },
    { competence_date: '2024-03-01', due_date: '2024-03-20', original_amount_cents: '6000' },
  ])
  const skip = { p_action: 'skip', p_version: 1, p_id: rows[0].id }
  await reject('manage_expense', { ...skip, p_reason: ' ' })
  await manage({ ...skip, p_reason: 'Isento' })
  await reject('record_financial_settlement', { p_obligation_id: rows[0].id, p_amount_cents: 100, p_settlement_date: '2024-03-20' })
  await rpc('record_financial_settlement', { p_idempotency_key: randomUUID(), p_obligation_id: rows[1].id,
    p_amount_cents: 100, p_settlement_date: '2024-03-20', p_payment_method: 'pix' })
  await reject('manage_expense', { ...skip, p_id: rows[1].id, p_version: 2, p_reason: 'Parcial' })
  expect(await rpc('export_company_financial_entries', { p_kind: 'cash' })).toMatchObject({
    items: [{ expense_category: 'das_mei', entry_origin: 'general_expense' }],
  })
  expect((await generate('2024-06-01')).created).toBe(0)
  expect(await rpc('query_expenses', { p_month: '2024-02-01' })).toMatchObject({ expenses: [{ status: 'cancelled' }] })
  await db.query('rollback')
})

it('reconcilia os comandos, rejeita versões antigas e valida os limites do modelo', async () => {
  await db.query('begin')
  for (const patch of [{ p_amount_cents: 0 }, { p_due_day: 29 }, { p_due_month_offset: 2 },
    { p_description: ' ' }, { p_start_month: '2024-06-01' }, { p_category: 'invalid' }]) {
    await reject('manage_expense', { ...template, ...patch })
  }
  const key = randomUUID()
  const { id } = await manage({ ...template, p_idempotency_key: key })
  await reject('manage_expense', { ...template, p_id: id, p_action: 'edit', p_version: 2 })
  const materialize = { p_up_to_month: '2024-01-01', p_idempotency_key: randomUUID() }
  expect(await rpc('materialize_recurring_expenses', materialize)).toEqual(await rpc('materialize_recurring_expenses', materialize))
  for (const [command, execution] of [['manage_expense', key], ['materialize_recurring_expenses', materialize.p_idempotency_key]]) {
    expect(await rpc('get_idempotent_command_result', { p_command_type: command, p_idempotency_key: execution }))
      .toMatchObject([{ found: true, command_status: 'completed' }])
    expect(await rpc('abandon_idempotent_command', { p_command_type: command, p_idempotency_key: randomUUID() }))
      .toMatchObject([{ outcome: 'abandoned' }])
  }
  await db.query('rollback')
})

it('isola empresas e serializa duas sessões', async () => {
  await db.query('begin')
  const outsider = await createOwner(db, 'Outra')
  await manage({ ...template, p_start_month: '2024-05-01' })
  await reject('manage_expense', template, outsider.user)
  await db.query('set local role authenticated')
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [outsider.user])
  expect((await db.query('select * from recurring_expense_templates')).rowCount).toBe(0)
  await db.query('commit')
  async function run(client: Client) {
    await client.query('begin')
    const result = await callRpc<{ created: number }>(client, owner, 'materialize_recurring_expenses', { p_company_id: company })
    await client.query('commit')
    expect(result.error).toBeNull()
    return result.data!.created
  }
  expect((await Promise.all([run(db), run(other)])).sort()).toEqual([0, 1])
})
