import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createSupabaseBi03AnalyticsService } from '../../src/analytics/supabaseBi03AnalyticsService'
import type { WarrantyCost, WarrantyCostReport } from '../../src/sales/warrantyCosts'
import { callRpc, createOwner, type Scope } from './mig03-opening-fixtures'

const url = new URL(process.env.DATABASE_URL!)
const admin = new Client({ connectionString: url.href })
const database = 'gar02_' + randomUUID().replaceAll('-', '')
url.pathname = '/' + database
const db = new Client({ connectionString: url.href })
const migration = '20261217140000_gar02_warranty_costs.sql'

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
      for (const name of ['get_idempotent_command_result', 'abandon_idempotent_command', 'query_expenses']) {
        const { rows: [row] } = await db.query('select pg_get_functiondef($1::regproc) as ddl', ['public.' + name])
        await db.query(row.ddl.replace(/\r?\n/g, '\r\n'))
      }
      await db.query('begin')
    }
    await db.query((await readFile('supabase/migrations/' + file, 'utf8')).replaceAll('\r\n', '\n'))
    if (file === migration) await db.query('commit')
  }
}, 60000)

afterAll(async () => {
  await db.end()
  await admin.query('drop database if exists ' + database)
  await admin.end()
})

const date = '2025-02-14'
const key = () => ({ p_idempotency_key: randomUUID() })
const asCompany = (scope: Scope) => async <T = unknown>(name: string, args = {}) => {
  const result = await callRpc<T>(db, scope.user, name, { p_company_id: scope.company, ...args })
  if (result.error) throw new Error(name + ': ' + JSON.stringify(result.error))
  return result.data!
}

it('concilia custo, baixa inicial, contas a pagar e fechamento, com histórico, idempotência e isolamento', async () => {
  await db.query('begin')
  try {
    const owner = await createOwner(db, 'GAR-02 sintética')
    const outsider = await createOwner(db, 'Outra empresa sintética')
    const rpc = asCompany(owner)
    const table = async <T>(name: string, args: object) => {
      const result = await callRpc<T[]>(db, owner.user, name, { p_company_id: owner.company, ...args }, true)
      if (result.error) throw new Error(name + ': ' + JSON.stringify(result.error))
      return result.data![0]!
    }
    const acq = await table<{ response_payload: { items: { id: string }[] } }>('create_acquisition_with_items', {
      ...key(), p_acquisition_type: 'single_item', p_title: 'Lote sintético',
      p_competence_date: '2025-02-01', p_contracted_amount_cents: 40000, p_allocation_mode: 'manual',
      p_items: [{ title: 'Placa de vídeo sintética', category: 'GPU', condition: 'used', allocated_cost_cents: 40000 }],
    })
    const item = acq.response_payload.items[0]!
    await rpc('record_inventory_item_technical_event', {
      ...key(), p_item_id: item.id, p_expected_version: 1, p_record_kind: 'inspection',
      p_business_date: date, p_summary: 'Triagem sintética', p_target_status: 'available',
    })
    const sale = await table<{ response_payload: { sale_id: string } }>('confirm_sale', {
      ...key(), p_origin_kind: 'direct', p_delivery_date: date,
      p_items: [{ item_id: item.id, expected_version: 2, gross_amount_cents: 100000 }],
      p_initial_receipt: { gross_amount_cents: 100000, effective_date: date, payment_method: 'pix' },
    })
    const saleId = sale.response_payload.sale_id
    const { rows: [line] } = await db.query('select id from public.sale_lines where sale_id = $1', [saleId])
    const warranty = (revision: number, event: object) => table<{ response_payload: { case_id: string } }>('record_sale_warranty', {
      ...key(), p_sale_id: saleId, p_sale_version: 1, p_expected_revision: revision, p_event: event,
    })
    await warranty(0, { action: 'set', coverage: 'covered', duration: 30, unit: 'days' })
    const caseId = (await warranty(1, { action: 'open', date, lineId: line.id, problem: 'Falha sintética' })).response_payload.case_id
    await warranty(2, { action: 'close', date, caseId, outcome: 'Atendimento concluído' })

    const target = { p_sale_id: saleId, p_case_id: caseId }
    const period = { p_from: '2025-02-01', p_through: '2025-02-28' }
    const report = (args = period) => rpc<WarrantyCostReport>('query_warranty_cost_report', args)
    const list = () => rpc<WarrantyCost[]>('query_warranty_costs', { p_sale_id: saleId })
    const performance = createSupabaseBi03AnalyticsService({
      rpc: (name: string, args: Record<string, unknown>) => callRpc(db, owner.user, name, args),
    } as unknown as SupabaseClient)
    const lotBefore = await performance.queryPerformance(owner.company)
    if (!lotBefore.ok) throw new Error(lotBefore.message)
    expect(lotBefore.data.lots).toHaveLength(1)
    expect(lotBefore.data.lotProfit.months).toEqual(expect.arrayContaining([
      expect.objectContaining({ profitCents: 60000n }),
    ]))
    const evidence = async () => (await rpc<{ evidence: { snapshot_summary: Record<string, unknown> } }>(
      'review_bi01_period_closing', { p_source: 'operational', p_competence_year: 2025, p_competence_month: 2 },
    )).evidence.snapshot_summary
    const before = await evidence()
    expect(Number(before.realized_profit_cents)).toBe(60000)

    const add = { action: 'add', type: 'parts', date, description: 'Peça sintética', amountCents: 2500, method: 'pix' }
    const command = { ...target, ...key(), p_event: add }
    const manage = (event: object) => rpc<{ id: string }>('manage_warranty_cost', { ...target, ...key(), p_event: event })
    const paid = await rpc<{ id: string }>('manage_warranty_cost', command)
    expect(await rpc('manage_warranty_cost', command)).toEqual(paid)
    const lookup = { p_command_type: 'manage_warranty_cost', p_idempotency_key: command.p_idempotency_key }
    expect(await rpc('get_idempotent_command_result', lookup)).toMatchObject([{ command_status: 'completed' }])
    expect(await rpc('abandon_idempotent_command', lookup)).toMatchObject([{ outcome: 'completed' }])

    const reject = async (args: object, actor = owner) => {
      expect((await callRpc(db, actor.user, 'manage_warranty_cost', {
        p_company_id: owner.company, ...command, ...args,
      })).error).toBeTruthy()
    }
    await reject({ p_event: { ...add, amountCents: 5 } })
    await reject({ ...key(), p_event: { ...add, date: '2999-12-31' } })
    await reject({ ...key(), p_event: { ...add, method: null } })
    await reject({ ...key(), p_event: { ...add, dueOn: '2025-03-01' } })
    await reject({ ...key() }, outsider)
    expect((await callRpc(db, outsider.user, 'query_warranty_costs', { p_company_id: owner.company, p_sale_id: saleId })).error).toBeTruthy()
    expect((await callRpc(db, outsider.user, 'query_warranty_cost_report', { p_company_id: owner.company, ...period })).error).toBeTruthy()
    expect(await asCompany(outsider)('query_warranty_costs', { p_sale_id: saleId })).toEqual([])
    await db.query('set local role authenticated')
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [outsider.user])
    expect((await db.query('select id from public.financial_obligations where warranty_case_id = $1', [caseId])).rows).toEqual([])
    await db.query('reset role')

    const open = await manage({ ...add, type: 'shipping', description: 'Frete sintético', method: null,
      amountCents: 1500, dueOn: '2025-03-01' })
    const temporary = await manage({ ...add, type: 'service', description: 'Despesa lançada por engano',
      method: null, amountCents: 300, dueOn: '2025-03-01' })
    const rows = await list()
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: paid.id, status: 'paid', amountCents: '2500' }),
      expect.objectContaining({ id: open.id, status: 'open', amountCents: '1500', dueOn: '2025-03-01' }),
    ]))
    const cancel = (id: string, reason: string) => ({ action: 'cancel', id, reason,
      version: rows.find(row => row.id === id)!.version })
    await reject({ ...key(), p_event: cancel(paid.id, 'Já houve baixa') })
    await reject({ ...key(), p_event: cancel(temporary.id, ' ') })
    await manage(cancel(temporary.id, 'Duplicata sintética'))
    expect((await list()).find(row => row.id === temporary.id)).toMatchObject({
      status: 'cancelled', cancelReason: 'Duplicata sintética',
    })
    const { rows: [clock] } = await db.query(`select (now() at time zone timezone)::date::text as today
      from public.companies where id = $1`, [owner.company])
    expect(await rpc('query_company_financial_overview')).toMatchObject({
      obligations: expect.arrayContaining([expect.objectContaining({ id: open.id, status: 'open' })]),
      cash_entries: expect.arrayContaining([expect.objectContaining({
        obligation_id: paid.id, expense_category: 'warranty', entry_direction: 'outflow', effective_date: clock.today,
      })]),
    })
    expect(await rpc('query_expenses', { p_month: '2025-02-01' })).toMatchObject({
      expenses: expect.arrayContaining([expect.objectContaining({ id: open.id, status: 'open', warrantyCost: true })]),
    })
    const after = await evidence()
    expect(after.realized_profit_cents).toBe(before.realized_profit_cents)
    expect(Number(after.general_expenses_total_cents)).toBe(4000)
    const lotAfter = await performance.queryPerformance(owner.company)
    if (!lotAfter.ok) throw new Error(lotAfter.message)
    expect(lotAfter.data.lots).toEqual(lotBefore.data.lots)
    expect(lotAfter.data.lotProfit).toEqual(lotBefore.data.lotProfit)
    expect(await report()).toMatchObject({
      coveredSales: 1, openedCases: 1, closedCases: 1, totalCents: '4000', revenueCents: '100000', costPercent: 4,
      returnCount: 0, returnCents: '0',
      byType: [{ label: 'parts', amountCents: '2500' }, { label: 'shipping', amountCents: '1500' }],
      byCategory: [{ label: 'GPU', amountCents: '4000' }],
      byProduct: [{ label: 'Placa de vídeo sintética', category: 'GPU', amountCents: '4000' }],
    })
    expect(await report({ p_from: '2025-02-15', p_through: period.p_through }))
      .toMatchObject({ coveredSales: 0, openedCases: 0, closedCases: 0, totalCents: '0', revenueCents: '0', costPercent: null })

    await rpc('record_sale_adjustment', {
      ...key(), p_sale_id: saleId, p_expected_version: 1, p_adjustment_kind: 'physical_return',
      p_effective_date: '2025-03-01', p_reason: 'Devolução sintética',
      p_lines: [{ sale_line_id: line.id, physical_return: true, expected_item_version: 3, revenue_adjustment_cents: 20000 }],
    })
    expect(await report()).toMatchObject({ totalCents: '4000', returnCount: 0, revenueCents: '80000', costPercent: 5 })
    expect(await report({ p_from: '2025-03-01', p_through: '2025-03-31' }))
      .toMatchObject({ totalCents: '0', returnCount: 1, returnCents: '20000', revenueCents: '0', costPercent: null })
    await table('record_financial_settlement', {
      ...key(), p_obligation_id: open.id, p_settlement_date: '2025-03-01', p_amount_cents: 100,
      p_payment_method: 'pix',
    })
    const partial = (await list()).find(row => row.id === open.id)!
    expect(partial.status).toBe('partially_paid')
    await reject({ ...key(), p_event: { ...cancel(open.id, 'Baixa parcial'), version: partial.version } })
    await db.query('set constraints all immediate')
  } finally {
    await db.query('rollback')
  }
})
