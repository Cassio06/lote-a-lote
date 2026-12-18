import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { buildBi03AcquisitionPerformance } from '../../src/analytics/bi03Domain'
import { buildLotProfit } from '../../src/analytics/lotProfit'
import { buildBi03DatasetFromPayload } from '../../src/analytics/supabaseBi03AnalyticsService'
import { callRpc, createOwner, type Scope } from './mig03-opening-fixtures'

const db = new Client({ connectionString: process.env.DATABASE_URL })
let owner: Scope
let outsider: Scope
let today: string
let purchaseDate: string

beforeAll(() => db.connect())
afterAll(() => db.end())
beforeEach(async () => {
  await db.query('begin')
  owner = await createOwner(db, 'CMP-01 sintética')
  outsider = await createOwner(db, 'CMP-01 isolada')
  const { rows: [dates] } = await db.query<{ today: string; purchase_date: string }>(`
    select to_char(date, 'YYYY-MM-DD') as today, to_char(date - 65, 'YYYY-MM-DD') as purchase_date
    from (select (now() at time zone 'America/Sao_Paulo')::date as date) q
  `)
  today = dates!.today
  purchaseDate = dates!.purchase_date
})
afterEach(async () => { await db.query('rollback') })

function rpc<T>(name: string, args = {}, scope = owner) {
  return callRpc<T>(db, scope.user, name, { p_company_id: scope.company, ...args })
}

async function ok<T>(name: string, args = {}, scope = owner) {
  const result = await rpc<T>(name, args, scope)
  expect(result.error, name).toBeNull()
  return result.data!
}

interface PurchaseResult { response_payload: { acquisition_id: string; items: { id: string }[] } }

async function purchase(mode: 'paid_now' | 'open', supplierId?: string, lot = false) {
  const title = lot ? 'Lote CMP-01' : 'Peça CMP-01'
  const unit = { title, category: 'GPU', condition: 'used', allocated_cost_cents: 12501, listed_price_cents: 18055 }
  const items = lot ? [unit, { ...unit, title: 'Segunda unidade' }] : [unit]
  const [row] = await ok<PurchaseResult[]>(supplierId ? 'create_acquisition_with_provenance' : 'create_acquisition_with_items', {
    p_idempotency_key: randomUUID(), p_title: title, p_acquisition_type: lot ? 'lot' : 'single_item',
    p_competence_date: purchaseDate, p_contracted_amount_cents: 12501 * items.length - 500,
    p_allocation_mode: 'manual', p_items: items, p_direct_freight_cents: 500, p_freight_mode: 'additional',
    p_payment_setup: { supplier: { mode, amount_cents: 12501 * items.length,
      ...(mode === 'open' ? { due_date: today } : { payment_date: purchaseDate, payment_method: 'pix' }) } },
    ...(supplierId ? { p_supplier_id: supplierId, p_provenance_note: 'Recibo sintético' } : {}),
  })
  return row!.response_payload
}

it.each(['paid_now', 'open'] as const)('cadastra uma unidade %s com rateio direto, com e sem fornecedor', async mode => {
  const supplier = await ok<{ supplierId: string }>('manage_suppliers', {
    p_idempotency_key: randomUUID(), p_action: 'create', p_kind: 'person', p_name: 'Fornecedor sintético',
  })
  for (const supplierId of [supplier.supplierId, undefined]) {
    const data = await purchase(mode, supplierId)
    const { rows: [row] } = await db.query(`
      select a.supplier_id, a.provenance_note, a.acquisition_type, i.allocated_cost_cents, i.listed_price_cents,
        f.status, f.original_amount_cents, f.paid_amount_cents, f.due_date::text,
        (select sum(c.amount_cents)::text from public.cash_entries c where c.origin_acquisition_id = a.id) as cash
      from public.acquisitions a join public.inventory_items i on i.origin_acquisition_id = a.id
      join public.financial_obligations f on f.origin_acquisition_id = a.id where a.id = $1
    `, [data.acquisition_id])
    expect(row).toEqual({
      supplier_id: supplierId ?? null, provenance_note: supplierId ? 'Recibo sintético' : null,
      acquisition_type: 'single_item', allocated_cost_cents: '12501', listed_price_cents: '18055',
      status: mode === 'open' ? 'open' : 'paid', original_amount_cents: '12501',
      paid_amount_cents: mode === 'open' ? '0' : '12501',
      cash: mode === 'open' ? null : '12501', due_date: mode === 'open' ? today : null,
    })
  }
})

function change(itemId: string, version: number, status: string, reason: string | null = null) {
  return {
    p_idempotency_key: randomUUID(), p_item_id: itemId, p_expected_version: version,
    p_target_status: status, p_reason: reason, p_business_date: today,
  }
}

it('mantém custo em teste, retira custo no uso próprio e preserva caixa e resultado das peças', async () => {
  const { acquisition_id: lotId, items: [unit, second] } = await purchase('paid_now', undefined, true)
  const id = unit!.id
  const statement = () => ok('query_owner_transfers', { p_start_date: today.slice(0, 7) + '-01', p_end_date: today })
  const position = () => ok('query_bi04_position_components', { p_position_date: today })
  const bi01 = () => ok('query_bi01_operational_dataset', {
    p_start_month: purchaseDate.slice(0, 7), p_end_month: today.slice(0, 7),
  })
  const bi03 = () => ok('query_bi03_acquisition_dataset')
  const cash = (await db.query('select * from public.cash_entries where company_id = $1', [owner.company])).rows
  const sales = await bi01()
  await ok('evaluate_stock_aging_alerts', { p_trigger: 'manual_refresh' })

  const testing = change(id, 1, 'in_testing')
  const first = await ok('change_inventory_status', testing)
  expect(await ok('change_inventory_status', testing)).toEqual(first)
  expect(first).toMatchObject({ itemId: id, status: 'in_testing', version: 2 })
  expect((await rpc('change_inventory_status', { ...testing, p_reason: 'Outra confirmação' })).error?.code).toBe('P0409')
  expect((await rpc('change_inventory_status', change(id, 1, 'available'))).error?.code).toBe('P0411')
  expect(await position()).toMatchObject({ physicalStock: {
    itemCount: 2, knownCostSubtotalCents: '25002', countsByStatus: { in_testing: 1 },
  } })
  expect(await ok('query_stock_aging_report')).toMatchObject({ buckets: {
    all_physical: { item_count: 2, counts_by_status: { in_testing: 1 } },
  } })
  expect((await db.query('select eligibility from internal.stock_aging_units($1,$2) where item_id = $3',
    [owner.company, today, id])).rows).toEqual([{ eligibility: 'suspended_in_maintenance' }])
  expect(await ok('query_company_inventory', { p_status: 'in_testing' })).toMatchObject({
    items: [{ id, operational_status: 'in_testing', is_physical: true, is_available: false }],
  })
  for (const [from, to, version] of [
    ['in_testing', 'in_maintenance', 2], ['in_maintenance', 'in_testing', 3],
    ['in_testing', 'pending_inspection', 4], ['pending_inspection', 'in_testing', 5],
    ['in_testing', 'available', 6], ['available', 'in_testing', 7],
  ] as const) {
    expect(await ok('change_inventory_status', change(id, version, to)), from).toMatchObject({ status: to })
  }
  expect((await rpc('change_inventory_status', change(id, 8, 'own_use', ' '))).error?.code).toBe('22023')
  const withdrawal = change(id, 8, 'own_use', 'Bancada própria')
  const owned = await ok('change_inventory_status', withdrawal)
  expect(await ok('get_idempotent_command_result', {
    p_command_type: 'change_inventory_status', p_idempotency_key: withdrawal.p_idempotency_key,
  })).toMatchObject([{ command_status: 'completed', response_payload: owned }])
  expect(await position()).toMatchObject({ physicalStock: { itemCount: 1, knownCostSubtotalCents: '12501' } })
  expect((await db.query('select resolution_reason from public.stock_alerts where company_id = $1 and item_id = $2',
    [owner.company, id])).rows).toContainEqual({ resolution_reason: 'own_use' })
  expect(await ok('export_company_inventory', { p_status: 'own_use' })).toMatchObject({
    items: [{ operational_status: 'own_use', total_cost_cents: 12501, age_state: 'known' }],
  })
  expect(await statement()).toMatchObject({ months: {}, events: [], productWithdrawals: [
    { itemId: id, costCents: '12501', reason: 'Bancada própria', effectiveDate: today, reversedDate: null },
  ] })
  expect(await bi01()).toEqual(sales)
  expect((await db.query('select * from public.cash_entries where company_id = $1', [owner.company])).rows).toEqual(cash)

  // Descarte da outra unidade encerra o lote. O custo de uso próprio não vira
  // perda de descarte no resultado das peças.
  await callRpc(db, owner.user, 'record_inventory_disposal', {
    p_company_id: owner.company, p_idempotency_key: randomUUID(), p_item_id: second!.id,
    p_expected_version: 1, p_disposal_date: today, p_reason_code: 'obsolete',
  }).then(result => expect(result.error).toBeNull())
  const dataset = buildBi03DatasetFromPayload(owner.company, await bi03())
  expect(dataset.items.find(item => item.itemId === id)).toMatchObject({ operationalStatus: 'own_use', exitDate: today })
  const asDiscarded = { ...dataset, items: dataset.items.map(item => item.itemId === id
    ? { ...item, operationalStatus: 'discarded' as const } : item) }
  const lot = buildBi03AcquisitionPerformance(dataset).lots.find(row => row.acquisitionId === lotId)
  expect(lot?.physical).toMatchObject({ status: 'closed', unitsExited: 2 })
  const profit = buildLotProfit(dataset, today)
  expect(profit.entries.find(row => row.id === lotId)).toMatchObject({ closedOn: today })
  expect(profit).toEqual(buildLotProfit(asDiscarded, today))
  expect((await rpc('change_inventory_status', change(id, 9, 'available'))).error?.code).toBe('22023')
  expect(await ok('change_inventory_status', change(id, 9, 'available', 'Retorno ao estoque')))
    .toMatchObject({ status: 'available', version: 10 })
  expect(await statement()).toMatchObject({ productWithdrawals: [
    { itemId: id, costCents: '12501', reversedDate: today, reversalReason: 'Retorno ao estoque' },
  ] })
  expect(await position()).toMatchObject({ physicalStock: { itemCount: 1, knownCostSubtotalCents: '12501' } })
})

it('bloqueia situações encerradas ou reservadas, isolamento entre empresas e chegada após cancelamento', async () => {
  const { items: [unit] } = await purchase('open')
  const id = unit!.id
  const request = change(id, 1, 'in_testing')
  expect((await rpc('change_inventory_status', { ...request, p_company_id: owner.company }, outsider)).error?.code).toBe('42501')
  expect((await rpc('change_inventory_status', request, outsider)).error?.code).toBe('23503')
  expect((await rpc('query_owner_transfers', {
    p_company_id: owner.company, p_start_date: today, p_end_date: today,
  }, outsider)).error?.code).toBe('42501')
  for (const status of ['reserved', 'sold', 'traded', 'discarded']) {
    await db.query('update public.inventory_items set operational_status = $1 where id = $2', [status, id])
    expect((await rpc('change_inventory_status', request)).error?.code).toBe('22023')
  }
  await ok('abandon_idempotent_command', { p_command_type: 'change_inventory_status', p_idempotency_key: request.p_idempotency_key })
  expect((await rpc('change_inventory_status', request)).error?.code).toBe('P0410')
})
