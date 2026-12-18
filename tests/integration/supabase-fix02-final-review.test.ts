import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { callRpc, createOwner, type Scope } from './mig03-opening-fixtures'

const db = new Client({ connectionString: process.env.DATABASE_URL })
const saleDate = '2025-02-10'
let owner: Scope

beforeAll(() => db.connect())
afterAll(() => db.end())
beforeEach(async () => {
  await db.query('begin')
  owner = await createOwner(db, 'Empresa sintética FIX-02')
})
afterEach(() => db.query('rollback'))

async function rpc<T = unknown>(name: string, args: Record<string, unknown> = {}, tableResult = false) {
  const result = await callRpc<T>(db, owner.user, name, { p_company_id: owner.company, ...args }, tableResult)
  if (result.error) throw new Error(name + ': ' + JSON.stringify(result.error))
  return result.data!
}

async function command<T>(name: string, args: Record<string, unknown>) {
  const rows = await rpc<{ response_payload: T }[]>(name, { p_idempotency_key: randomUUID(), ...args }, true)
  return rows[0]!.response_payload
}

const key = () => ({ p_idempotency_key: randomUUID() })

function purchase() {
  return command<{ acquisition_id: string; items: { id: string }[] }>('create_acquisition_with_items', {
    p_acquisition_type: 'single_item', p_title: 'Compra sintética', p_competence_date: '2025-02-01',
    p_contracted_amount_cents: 100, p_allocation_mode: 'manual',
    p_items: [{ title: 'Unidade sintética', category: 'GPU', condition: 'used', allocated_cost_cents: 100 }],
  })
}

async function sale(invoice: boolean, amounts = [1000], extra: Record<string, unknown> = {}) {
  const items = []
  for (const amount of amounts) {
    const { items: [item] } = await purchase()
    await rpc('record_inventory_item_technical_event', {
      ...key(), p_item_id: item!.id, p_expected_version: 1, p_record_kind: 'inspection',
      p_business_date: saleDate, p_summary: 'Triagem sintética', p_target_status: 'available',
    })
    items.push({ item_id: item!.id, expected_version: 2, gross_amount_cents: amount })
  }
  return command<{ sale_id: string }>('confirm_sale_with_invoice', {
    p_origin_kind: 'direct', p_delivery_date: saleDate, p_invoice_issued: invoice, p_items: items, ...extra,
  })
}

function expense(dueDate = '2025-03-05') {
  return command<{ obligation_id: string }>('create_financial_obligation', {
    p_obligation_origin: 'general_expense', p_description: 'Despesa sintética',
    p_competence_date: saleDate, p_due_date: dueDate, p_original_amount_cents: 100,
  })
}

async function document(fields: Record<string, unknown>) {
  const path = owner.company + '/2025/02/' + randomUUID() + '.txt'
  await db.query("insert into storage.objects (bucket_id,name,metadata) values ('documents',$1,$2)",
    [path, { mimetype: 'text/plain', size: 5 }])
  return rpc<{ id: string }>('register_document', {
    ...key(), p_storage_path: path, p_original_name: 'Sintético.txt', p_mime: 'text/plain',
    p_size_bytes: 5, p_sha256: 'a'.repeat(64), p_document_type: 'payment_receipt',
    p_reference_month: '2025-02-01', ...fields,
  })
}

async function checklistItem(item: string, month = 2) {
  const { items } = await rpc<{ items: { key: string }[] }>('query_month_closing_checklist', { p_year: 2025, p_month: month })
  return items.find(({ key }) => key === item)
}

it('ignora comprovantes do movimento estornado e do estorno ao conferir a nova baixa', async () => {
  const { obligation_id } = await expense()
  const pay = (date: string) => command<{ settlement_id: string; cash_entry_id: string }>('record_financial_settlement', {
    p_obligation_id: obligation_id, p_settlement_date: date, p_amount_cents: 100, p_payment_method: 'pix',
  })
  const first = await pay('2025-02-11')
  await document({ p_link_type: 'cash_entry', p_link_id: first.cash_entry_id })
  expect(await checklistItem('expense_receipt')).toMatchObject({ status: 'ok', count: 0 })
  const reversal = await command<{ cash_entry_id: string }>('reverse_financial_settlement', {
    p_settlement_id: first.settlement_id, p_reason: 'Pagamento sintético lançado duas vezes', p_reversal_date: '2025-02-12',
  })
  const second = await pay('2025-02-13')
  expect.soft(await checklistItem('expense_receipt')).toMatchObject({ status: 'attention', count: 1 })
  await document({ p_link_type: 'cash_entry', p_link_id: reversal.cash_entry_id })
  expect.soft(await checklistItem('expense_receipt')).toMatchObject({ status: 'attention', count: 1 })
  await document({ p_link_type: 'cash_entry', p_link_id: second.cash_entry_id })
  expect(await checklistItem('expense_receipt')).toMatchObject({ status: 'ok', count: 0 })
})

it('concilia e abandona os dois comandos de documentos com guarda de dono', async () => {
  const registerKey = randomUUID()
  const archiveKey = randomUUID()
  const { id } = await document({ p_idempotency_key: registerKey })
  await rpc('archive_document', { p_idempotency_key: archiveKey, p_document_id: id })
  const outsider = await createOwner(db, 'Outra empresa sintética')
  for (const [type, doneKey] of [['register_document', registerKey], ['archive_document', archiveKey]]) {
    const lookup = { p_company_id: owner.company, p_command_type: type, p_idempotency_key: doneKey }
    const unused = { ...lookup, p_idempotency_key: randomUUID() }
    const reconcile = 'get_idempotent_command_result'
    const abandon = 'abandon_idempotent_command'
    for (const name of [reconcile, abandon]) {
      expect.soft((await callRpc(db, outsider.user, name, unused, true)).error?.code).toBe('42501')
    }
    expect.soft((await callRpc(db, owner.user, reconcile, lookup, true)).data).toMatchObject([{ command_status: 'completed' }])
    expect.soft((await callRpc(db, owner.user, abandon, lookup, true)).data).toMatchObject([{ outcome: 'completed' }])
    expect.soft((await callRpc(db, owner.user, abandon, unused, true)).data).toMatchObject([{ outcome: 'abandoned' }])
    expect.soft((await callRpc(db, owner.user, reconcile, unused, true)).data).toMatchObject([{ command_status: 'abandoned' }])
  }
})

it('usa o valor cobrado e atribui a devolução tardia ao mês da venda no MEI e na reserva', async () => {
  await rpc('manage_fiscal_settings', { ...key(), p_regime: 'mei', p_starts_on: '2025-01-01' })
  await rpc('manage_fiscal_settings', { ...key(), p_regime: 'mei', p_year: 2025, p_annual_limit_cents: 10000 })
  await rpc('manage_cash_boxes', { ...key(), p_action: 'rate', p_basis_points: 1000, p_start_month: '2025-02-01' })
  const { sale_id } = await sale(true, [1000, 1000], {
    p_discount_amount_cents: 100, p_fee_amount_cents: 100, p_seller_freight_amount_cents: 50,
    p_initial_receipt: { gross_amount_cents: 1900, effective_date: saleDate, payment_method: 'pix' },
  })
  await sale(false, [500], { p_fee_amount_cents: 100 })
  const { rows: [line] } = await db.query('select id, item_version_after_sale from public.sale_lines where sale_id = $1 and line_order = 1', [sale_id])
  await command('record_sale_adjustment', {
    p_sale_id: sale_id, p_expected_version: 1, p_adjustment_kind: 'physical_return',
    p_effective_date: '2025-03-02', p_reason: 'Devolução sintética após o mês da venda',
    p_lines: [{ sale_line_id: line.id, physical_return: true,
      expected_item_version: line.item_version_after_sale, revenue_adjustment_cents: 950 }],
  })
  await rpc('manage_cash_boxes', { ...key(), p_action: 'transfer', p_source: 'free', p_target: 'tax_reserve',
    p_amount_cents: 145, p_effective_date: saleDate })

  expect.soft(await rpc('query_fiscal_revenue', { p_year: 2025 })).toMatchObject({
    revenueCents: '1450',
    months: expect.arrayContaining([{ month: '2025-02', revenueCents: '1450' }, { month: '2025-03', revenueCents: '0' }]),
  })
  expect.soft(await rpc('query_mei_obligations', { p_month: '2025-02-01', p_year: 2025 })).toMatchObject({
    monthReport: { totalCents: '1450', withInvoiceCents: '950', withoutInvoiceCents: '500' },
    annualReport: { commerceCents: '1450' },
  })
  expect.soft(await rpc('query_cash_boxes', { p_month: '2025-02-01' })).toMatchObject({
    period: { recommended: '145' }, missing: '0',
  })
  expect.soft(await rpc('query_cash_boxes', { p_month: '2025-03-01' })).toMatchObject({
    period: { recommended: '0' }, year: { recommended: '145' }, missing: '0',
  })
  expect.soft(await checklistItem('mei_revenue')).toMatchObject({ detail: { monthCents: '1450' } })
  expect.soft(await checklistItem('mei_revenue', 3)).toMatchObject({ detail: { monthCents: '0' } })
  expect.soft(await checklistItem('tax_reserve')).toMatchObject({ status: 'ok', detail: { missingCents: '0' } })
  expect.soft(await checklistItem('tax_reserve', 3)).toMatchObject({ status: 'ok', detail: { missingCents: '0' } })
})

it('registra a baixa imediata de garantia no dia informado e preserva o replay', async () => {
  const { sale_id } = await sale(false)
  const { rows: [line] } = await db.query('select id from public.sale_lines where sale_id = $1', [sale_id])
  const warranty = (revision: number, event: object) => command<{ case_id: string }>('record_sale_warranty', {
    p_sale_id: sale_id, p_sale_version: 1, p_expected_revision: revision, p_event: event,
  })
  await warranty(0, { action: 'set', coverage: 'covered', duration: 30, unit: 'days' })
  const { case_id } = await warranty(1, { action: 'open', date: saleDate, lineId: line.id, problem: 'Falha sintética' })
  const request = { ...key(), p_sale_id: sale_id, p_case_id: case_id, p_event: {
    action: 'add', type: 'parts', date: saleDate, description: 'Peça sintética', amountCents: 100, method: 'pix',
  } }
  const cost = await rpc<{ id: string }>('manage_warranty_cost', request)
  expect(await rpc('manage_warranty_cost', request)).toEqual(cost)
  const { rows } = await db.query(`
    select c.effective_date::text, s.settlement_date::text
    from public.financial_settlements s
    join public.cash_entries c on c.company_id = s.company_id and c.settlement_id = s.id
    where s.company_id = $1 and s.obligation_id = $2`, [owner.company, cost.id])
  expect(rows).toEqual([{ effective_date: saleDate, settlement_date: saleDate }])
})

it('expõe a nota emitida e a não emitida na lista de vendas', async () => {
  const issued = await sale(true)
  const unissued = await sale(false)
  const { items } = await rpc<{ items: unknown[] }>('query_company_sales')
  expect(items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: issued.sale_id, invoice_issued: true }),
    expect.objectContaining({ id: unissued.sale_id, invoice_issued: false }),
  ]))
})

it('expõe vínculo, nome e procedência de fornecedor na lista de compras', async () => {
  const { acquisition_id } = await purchase()
  const { supplierId } = await rpc<{ supplierId: string }>('manage_suppliers', {
    ...key(), p_action: 'create', p_name: 'Fornecedor sintético', p_kind: 'company',
  })
  await rpc('update_acquisition_provenance', {
    ...key(), p_acquisition_id: acquisition_id, p_supplier_id: supplierId, p_provenance_note: 'Procedência sintética',
  })
  expect(await rpc('list_company_acquisitions_summary', {}, true)).toMatchObject([
    { id: acquisition_id, supplier_id: supplierId, supplier_name: 'Fornecedor sintético', provenance_note: 'Procedência sintética' },
  ])
})

it('expõe a competência da conta a pagar junto da data de vencimento', async () => {
  const { obligation_id } = await expense()
  expect(await rpc('export_company_financial_entries', { p_kind: 'obligations' })).toMatchObject({
    items: [{ id: obligation_id, competence_date: saleDate, due_date: '2025-03-05' }],
  })
})
