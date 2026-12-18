import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { callRpc, createOwner, type Scope } from './mig03-opening-fixtures'

const url = new URL(process.env.DATABASE_URL!)
const admin = new Client({ connectionString: url.href })
const database = 'for01_' + randomUUID().replaceAll('-', '')
url.pathname = '/' + database
const db = new Client({ connectionString: url.href })
const other = new Client({ connectionString: url.href })
const migration = '20261217130000_for01_suppliers.sql'
const cpf = '00000000191'
const cnpj = '00000001000055'
let owner: Scope
let outsider: Scope
const oldKey = randomUUID()
let oldPurchase: PurchaseResult
const firstName = 'São José Peças'

type PurchaseResult = { replayed: boolean; response_payload: { acquisition_id: string; items: Array<{ id: string }> } }
type Write = { supplierId: string; version: number; linkedCount: number }
const legacyPurchase = {
  p_idempotency_key: oldKey, p_title: 'Compra antiga com pagamento', p_acquisition_type: 'single_item',
  p_competence_date: '2026-11-21', p_contracted_amount_cents: 12001, p_allocation_mode: 'manual',
  p_items: [{ title: 'Placa sintética', category: 'GPU', condition: 'used', allocated_cost_cents: 12001 }],
  p_payment_setup: { supplier: { mode: 'paid_now', amount_cents: 12001, payment_date: '2026-11-21',
    payment_method: 'pix', counterparty_name: firstName } },
}

async function rpc<T>(name: string, args: Record<string, unknown> = {}, scope = owner, client = db) {
  return callRpc<T>(client, scope.user, name, { p_company_id: scope.company, ...args })
}

async function ok<T>(name: string, args: Record<string, unknown> = {}, scope = owner, client = db): Promise<T> {
  const result = await rpc<T>(name, args, scope, client)
  expect(result.error, name).toBeNull()
  return result.data!
}

function manage(args: Record<string, unknown> = {}) {
  return { p_idempotency_key: randomUUID(), p_action: 'create', p_kind: 'person', p_name: firstName, ...args }
}

beforeAll(async () => {
  await admin.connect()
  await admin.query('create database ' + database)
  await Promise.all([db.connect(), other.connect()])
  await db.query(`create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated, anon;`)
  for (const file of (await readdir('supabase/migrations')).sort()) {
    if (!file.endsWith('.sql') || file >= migration) continue
    const sql = await readFile('supabase/migrations/' + file, 'utf8')
    await db.query(sql.replace(/\r?\n/g, file.startsWith('20261211001100') ? '\r\n' : '\n'))
  }
  await db.query('begin')
  owner = await createOwner(db, 'FOR-01 sintética')
  outsider = await createOwner(db, 'FOR-01 isolada')
  const [purchase] = await ok<[PurchaseResult]>('create_acquisition_with_items', legacyPurchase)
  oldPurchase = purchase
  await db.query('commit')
  await db.query((await readFile('supabase/migrations/' + migration, 'utf8')).replace(/\r?\n/g, '\r\n'))
}, 60000)

beforeEach(async () => { await db.query('begin') })
afterEach(async () => { await db.query('rollback') })
afterAll(async () => {
  await Promise.all([db.end(), other.end()])
  await admin.query('drop database if exists ' + database)
  await admin.end()
})

it('valida CPF/CNPJ, devolve o duplicado sem expor seu documento e bloqueia edição concorrente', async () => {
  const key = randomUUID()
  const input = manage({ p_idempotency_key: key, p_tax_document: cpf })
  expect((await rpc('manage_suppliers', { ...input, p_tax_document: '00000000190' })).error?.code).toBe('22023')
  expect((await rpc('manage_suppliers', { ...input, p_kind: 'company' })).error?.code).toBe('22023')
  const first = await ok<Write>('manage_suppliers', input)
  expect(await ok('manage_suppliers', input)).toEqual(first)
  const duplicate = await rpc('manage_suppliers', manage({ p_tax_document: cpf }))
  expect(duplicate.error).toMatchObject({ code: '23505', message: 'supplier_document_duplicate', detail: first.supplierId })
  expect(await ok('manage_suppliers', manage({ p_tax_document: cpf }), outsider)).toMatchObject({ version: 1 })
  const company = await ok<Write>('manage_suppliers', manage({ p_kind: 'company', p_tax_document: cnpj }))
  expect((await rpc('manage_suppliers', manage({ p_kind: 'company', p_tax_document: '00000001000056' }))).error?.code).toBe('22023')
  const fingerprint = await ok('get_idempotent_command_result', { p_command_type: 'manage_suppliers', p_idempotency_key: key })
  expect(fingerprint).toMatchObject([{ command_status: 'completed', response_payload: first }])
  const request = await db.query('select request_payload from internal.command_executions where idempotency_key = $1', [key])
  expect(JSON.stringify(request.rows)).not.toContain(cpf)
  const edit = manage({ p_action: 'edit', p_supplier_id: first.supplierId, p_expected_version: 1, p_tax_document: cpf, p_city: 'Recife' })
  expect(await ok('manage_suppliers', edit)).toMatchObject({ version: 2 })
  expect((await rpc('manage_suppliers', { ...edit, p_idempotency_key: randomUUID() })).error?.code).toBe('P0409')
  expect(await ok('query_supplier_detail', { p_supplier_id: first.supplierId })).toMatchObject({ taxDocument: cpf, city: 'Recife', version: 2 })
  expect(await ok('query_supplier_detail', { p_supplier_id: company.supplierId })).toMatchObject({ taxDocument: cnpj })
  expect((await rpc('query_supplier_detail', { p_supplier_id: first.supplierId }, outsider)).error?.code).toBe('22023')
  expect((await rpc('query_supplier_history', { p_company_id: owner.company }, outsider)).error?.code).toBe('42501')

  await db.query('set local role authenticated')
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [owner.user])
  const visible = await db.query('select masked_document from public.suppliers order by masked_document')
  expect(new Set(visible.rows.map(row => row.masked_document))).toEqual(new Set(['**.000.001/****-**', '***.000.001-**']))
  for (const query of ['select tax_document from public.suppliers', "update public.suppliers set name='X'", 'delete from public.suppliers']) {
    await db.query('savepoint attempt')
    await expect(db.query(query)).rejects.toMatchObject({ code: '42501' })
    await db.query('rollback to savepoint attempt')
  }
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [outsider.user])
  expect((await db.query('select id from public.suppliers where company_id=$1', [owner.company])).rowCount).toBe(0)
})

it('mantém o replay anterior e associa compra nova de forma atômica e reconciliável', async () => {
  const [replay] = await ok<[PurchaseResult]>('create_acquisition_with_items', legacyPurchase)
  expect(replay).toEqual({ ...oldPurchase, replayed: true })
  const supplier = await ok<Write>('manage_suppliers', manage())
  const outsideSupplier = await ok<Write>('manage_suppliers', manage(), outsider)
  const input = { ...legacyPurchase, p_idempotency_key: randomUUID(), p_supplier_id: supplier.supplierId,
    p_provenance_note: 'Recibo sintético 12' }
  expect((await rpc('create_acquisition_with_provenance', { ...input, p_supplier_id: outsideSupplier.supplierId })).error?.code).toBe('22023')
  expect((await rpc('create_acquisition_with_provenance', { ...input, p_provenance_note: 'x'.repeat(1001) })).error?.code).toBe('22023')
  const [purchase] = await ok<[PurchaseResult]>('create_acquisition_with_provenance', input)
  expect(await ok('create_acquisition_with_provenance', input)).toEqual([{ ...purchase, replayed: true }])
  expect((await rpc('create_acquisition_with_provenance', { ...input, p_provenance_note: 'Outra' })).error?.code).toBe('P0409')
  expect(await ok('get_idempotent_command_result', { p_command_type: 'create_acquisition_with_items', p_idempotency_key: input.p_idempotency_key }))
    .toMatchObject([{ command_status: 'completed', response_payload: purchase.response_payload }])
  expect((await db.query('select supplier_id, provenance_note from public.acquisitions where id=$1', [purchase.response_payload.acquisition_id])).rows)
    .toEqual([{ supplier_id: supplier.supplierId, provenance_note: 'Recibo sintético 12' }])
  const abandoned = { p_command_type: 'update_acquisition_provenance', p_idempotency_key: randomUUID() }
  expect(await ok('abandon_idempotent_command', abandoned)).toMatchObject([{ outcome: 'abandoned' }])
  expect((await rpc('update_acquisition_provenance', { p_idempotency_key: abandoned.p_idempotency_key,
    p_acquisition_id: purchase.response_payload.acquisition_id, p_supplier_id: null, p_provenance_note: null })).error?.code).toBe('P0410')
})

it('liga só compras daquele nome, mantém arquivados no histórico e preserva dinheiro, estoque, fechamento e exportação', async () => {
  const [second] = await ok<[PurchaseResult]>('create_acquisition_with_items', { ...legacyPurchase, p_idempotency_key: randomUUID() })
  const [different] = await ok<[PurchaseResult]>('create_acquisition_with_items', { ...legacyPurchase, p_idempotency_key: randomUUID(),
    p_payment_setup: { supplier: { ...legacyPurchase.p_payment_setup.supplier, counterparty_name: 'Outra empresa' } } })
  const oldId = oldPurchase.response_payload.acquisition_id
  const period = { p_source: 'operational', p_competence_year: 2026, p_competence_month: 11 }
  const review = await ok<{ evidence: { evidence_fingerprint: string } }>('review_bi01_period_closing', period)
  await ok('confirm_bi01_period_closing', { ...period, p_idempotency_key: randomUUID(),
    p_expected_evidence_fingerprint: review.evidence.evidence_fingerprint, p_general_expenses_coverage_attested: true,
    p_zero_activity_verified: true })
  async function snapshot() {
    return {
      cash: await ok('export_company_financial_entries', { p_kind: 'cash' }),
      payable: await ok('export_company_financial_entries', { p_kind: 'obligations' }),
      stock: (await db.query('select * from public.inventory_items where company_id=$1 order by id', [owner.company])).rows,
      costs: (await db.query('select id, contracted_amount_cents, cost_allocation_method, cost_allocated_at from public.acquisitions where company_id=$1 order by id', [owner.company])).rows,
      closing: (await db.query('select * from public.monthly_period_closings where company_id=$1 order by id', [owner.company])).rows,
      review: await ok('review_bi01_period_closing', period),
    }
  }
  const baseline = await snapshot()
  expect(await ok('query_supplier_history')).toEqual(['Outra empresa', firstName])
  const importedRequest = manage({ p_legacy_name: firstName, p_tax_document: cpf })
  const imported = await ok<Write>('manage_suppliers', importedRequest)
  expect(imported.linkedCount).toBe(2)
  expect(await ok('manage_suppliers', importedRequest)).toEqual(imported)
  expect(await ok('query_supplier_history')).toEqual(['Outra empresa'])
  const profile = await ok('query_supplier_detail', { p_supplier_id: imported.supplierId })
  expect(profile).toMatchObject({ totalCents: '24002', purchaseCount: 2, lastPurchase: '2026-11-21' })
  expect(profile).toHaveProperty('purchases', expect.arrayContaining([
    expect.objectContaining({ id: oldId }), expect.objectContaining({ id: second.response_payload.acquisition_id }),
  ]))
  const replacement = await ok<Write>('manage_suppliers', manage({ p_name: 'Outro fornecedor' }))
  const link = { p_idempotency_key: randomUUID(), p_acquisition_id: oldId,
    p_supplier_id: replacement.supplierId, p_provenance_note: 'Conversa e recibo' }
  const result = await ok('update_acquisition_provenance', link)
  expect(await ok('update_acquisition_provenance', link)).toEqual(result)
  expect(await ok('get_idempotent_command_result', { p_command_type: 'update_acquisition_provenance', p_idempotency_key: link.p_idempotency_key }))
    .toMatchObject([{ command_status: 'completed', response_payload: result }])
  await ok('manage_suppliers', manage({ p_action: 'archive', p_supplier_id: replacement.supplierId, p_expected_version: 1 }))
  expect((await rpc('update_acquisition_provenance', { ...link, p_idempotency_key: randomUUID(),
    p_acquisition_id: different.response_payload.acquisition_id })).error?.message).toBe('supplier_unavailable')
  await ok('update_acquisition_provenance', { ...link, p_idempotency_key: randomUUID(), p_provenance_note: 'Recibo revisado' })
  expect(await ok('query_supplier_detail', { p_supplier_id: replacement.supplierId })).toMatchObject({ archived: true, purchaseCount: 1 })
  const linked = await ok<Write>('manage_suppliers', { p_idempotency_key: randomUUID(), p_action: 'link_history',
    p_supplier_id: imported.supplierId, p_legacy_name: 'Outra empresa' })
  expect(linked.linkedCount).toBe(1)
  expect(await ok('query_supplier_history')).toEqual([])
  expect(await snapshot()).toEqual(baseline)
  expect(JSON.stringify(baseline.payable)).not.toContain(cpf)
  await ok('manage_suppliers', manage({ p_action: 'reactivate', p_supplier_id: replacement.supplierId, p_expected_version: 2 }))
  expect(await ok('query_supplier_detail', { p_supplier_id: replacement.supplierId })).toMatchObject({ archived: false })
})

it('devolve a mesma ficha quando duas sessões tentam cadastrar o mesmo documento', async () => {
  await other.query('begin')
  try {
    const first = await ok<Write>('manage_suppliers', manage({ p_tax_document: cpf }))
    const competing = rpc('manage_suppliers', manage({ p_tax_document: cpf }), owner, other)
    await db.query('commit')
    await db.query('begin')
    expect((await competing).error).toMatchObject({ code: '23505', detail: first.supplierId })
    expect((await db.query('select count(*)::int as count from public.suppliers where company_id=$1 and tax_document=$2',
      [owner.company, cpf])).rows).toEqual([{ count: 1 }])
  } finally {
    await other.query('rollback')
  }
})
