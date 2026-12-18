import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { callRpc, createOwner, type Scope } from './mig03-opening-fixtures'

const db = new Client({ connectionString: process.env.DATABASE_URL })
let owner: Scope
let outsider: Scope

type Check = {
  items: { key: string; status: 'ok' | 'attention' | 'block'; count: number; detail?: unknown }[]
  fingerprint: string
  canClose: boolean
  blockingReasons: string[]
}
type Review = {
  evidence: { evidence_fingerprint: string }; checklist_fingerprint: string; can_close: boolean; checklist_blocked: boolean
}

beforeAll(() => db.connect())
afterAll(() => db.end())
beforeEach(async () => {
  await db.query('begin')
  owner = await createOwner(db, 'FEC-01 sintética')
  outsider = await createOwner(db, 'FEC-01 isolada')
})
afterEach(() => db.query('rollback'))

function attempt<T>(name: string, args: Record<string, unknown>, tableResult = false) {
  return callRpc<T>(db, owner.user, name, { p_company_id: owner.company, ...args }, tableResult)
}

async function rpc<T = unknown>(name: string, args: Record<string, unknown>, tableResult = false) {
  const result = await attempt<T>(name, args, tableResult)
  if (result.error) throw new Error(name + ': ' + JSON.stringify(result.error))
  return result.data!
}

const month = { p_year: 2025, p_month: 2 }
const closingMonth = { p_source: 'operational', p_competence_year: month.p_year, p_competence_month: month.p_month }
const checklist = () => rpc<Check>('query_month_closing_checklist', month)
const review = () => rpc<Review>('review_bi01_period_closing', closingMonth)
const status = (items: Check['items']) => Object.fromEntries(items.map(({ key, status, count }) => [key, [status, count]]))

async function command<T>(name: string, fields: Record<string, unknown>) {
  const result = await rpc<{ response_payload: T }[]>(name, { p_idempotency_key: randomUUID(), ...fields }, true)
  return result[0]!.response_payload
}

async function buy(mode: 'unknown_cost' | 'pending' | 'manual', date = '2025-02-03') {
  return command<{ acquisition_id: string; items: { id: string }[] }>('create_acquisition_with_items', {
    p_acquisition_type: 'single_item', p_title: 'Compra sintética ' + mode, p_competence_date: date,
    p_contracted_amount_cents: mode === 'unknown_cost' ? null : 100,
    p_allocation_mode: mode,
    p_items: [{ title: 'Unidade sintética', category: 'GPU', condition: 'used',
      ...(mode === 'manual' ? { allocated_cost_cents: 100 } : {}) }],
  })
}

function expense(date: string, options: Record<string, unknown> = {}, category?: string) {
  return command<{ obligation_id: string }>(category ? 'create_categorized_expense' : 'create_financial_obligation', {
    p_obligation_origin: 'general_expense', p_description: 'Despesa sintética',
    p_competence_date: date, p_original_amount_cents: 100, p_due_date: date,
    ...(category ? { p_expense_category: category } : {}), ...options,
  })
}

async function document(type: string, link: string, id: string) {
  const path = owner.company + '/2025/02/' + randomUUID() + '.txt'
  await db.query("insert into storage.objects (bucket_id,name,metadata) values ('documents',$1,$2)",
    [path, { mimetype: 'text/plain', size: 5 }])
  return rpc<{ id: string }>('register_document', {
    p_idempotency_key: randomUUID(), p_storage_path: path, p_original_name: 'Sintético.txt',
    p_mime: 'text/plain', p_size_bytes: 5, p_sha256: 'a'.repeat(64), p_document_type: type,
    p_reference_month: '2025-02-01', p_link_type: link, p_link_id: id,
  })
}

async function configureMei(limit: number) {
  await rpc('manage_fiscal_settings', { p_idempotency_key: randomUUID(),
    p_regime: 'mei', p_starts_on: '2025-01-01' })
  await rpc('manage_fiscal_settings', { p_idempotency_key: randomUUID(),
    p_regime: 'mei', p_year: 2025, p_annual_limit_cents: limit })
}

function legacyCloseFields(data: Review) {
  return {
    ...closingMonth, p_idempotency_key: randomUUID(), p_expected_evidence_fingerprint: data.evidence.evidence_fingerprint,
    p_zero_activity_verified: true, p_general_expenses_coverage_attested: true,
    p_note: 'Conferi os registros pendentes.',
  }
}

function closeFields(data: Review) {
  return { ...legacyCloseFields(data), p_checklist_fingerprint: data.checklist_fingerprint, p_checklist_acknowledged: true }
}

it('calcula todos os itens com dados sintéticos e isola a empresa', async () => {
  expect((await checklist()).items).toHaveLength(16)
  expect((await checklist()).items.every(item => item.status === 'ok')).toBe(true)
  const outside = await callRpc(db, outsider.user, 'query_month_closing_checklist', { p_company_id: owner.company, ...month })
  expect(outside.error?.code).toBe('42501')
  expect((await callRpc(db, null, 'query_month_closing_checklist', { p_company_id: owner.company, ...month })).error?.code)
    .toBe('42501')
  expect((await attempt('query_month_closing_checklist', { ...month, p_month: 13 })).error?.code).toBe('22023')

  await configureMei(1000)
  await buy('pending')
  const unknown = await buy('unknown_cost')
  const testUnit = await buy('manual', '2024-12-03')
  const saleItem = unknown.items[0]!.id
  await rpc('record_inventory_item_technical_event', {
    p_idempotency_key: randomUUID(), p_item_id: saleItem, p_expected_version: 1,
    p_record_kind: 'inspection', p_business_date: '2025-02-04', p_summary: 'Triagem sintética', p_target_status: 'available',
  })
  const sale = await command<{ sale_id: string }>('confirm_sale', {
    p_origin_kind: 'direct', p_delivery_date: '2025-02-05',
    p_items: [{ item_id: saleItem, expected_version: 2, gross_amount_cents: 900 }],
  })
  await rpc('change_inventory_status', {
    p_idempotency_key: randomUUID(), p_item_id: testUnit.items[0]!.id, p_expected_version: 1,
    p_target_status: 'in_testing', p_business_date: '2025-01-28',
  })
  await expense('2025-01-15', {}, 'marketing')
  await expense('2025-02-07')
  const paid = await expense('2025-02-08', { p_initial_payment_cents: 100, p_initial_payment_date: '2025-02-08',
    p_payment_method: 'pix' }, 'software_internet')
  await expense('2025-02-10', { p_due_date: '2025-03-20' }, 'das_mei')
  await rpc('manage_cash_boxes', { p_idempotency_key: randomUUID(), p_action: 'rate',
    p_basis_points: 1000, p_start_month: '2025-02-01' })

  const initial = await checklist()
  expect(initial.canClose).toBe(false)
  expect(status(initial.items)).toEqual({
    sales_cost: ['attention', 1], purchase_allocation: ['block', 1], purchase_cost: ['attention', 1],
    payables: ['attention', 2], das: ['attention', 1], receivables: ['attention', 1],
    expense_category: ['attention', 1], sale_invoice: ['attention', 1], expense_receipt: ['attention', 1],
    purchase_document: ['attention', 2], tax_reserve: ['attention', 1], mei_revenue: ['attention', 1],
    long_testing: ['attention', 1], income_statement: ['attention', 1],
    opening_payables: ['ok', 0], opening_receivables: ['ok', 0],
  })
  expect(initial.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: 'mei_revenue', detail: { yearCents: '900', monthCents: '900', limitCents: '1000' } }),
    expect.objectContaining({ key: 'tax_reserve', detail: { missingCents: '90' } }),
    expect.objectContaining({ key: 'income_statement', detail: expect.objectContaining({
      resultCents: '600', gaps: expect.objectContaining({ unknownCostUnits: 1 }),
    }) }),
  ]))
  expect((await callRpc<Check>(db, outsider.user, 'query_month_closing_checklist', {
    p_company_id: outsider.company, ...month,
  })).data?.items.every(item => item.status === 'ok')).toBe(true)

  // get_sale_detail é security invoker: precisa rodar como authenticated, do jeito que o app chama.
  const reported = async () => JSON.stringify(await rpc('get_sale_detail', { p_sale_id: sale.sale_id }))
  expect(await reported()).toContain('"invoice_reported":false')
  await rpc('correct_sale_invoice', {
    p_idempotency_key: randomUUID(), p_sale_id: sale.sale_id, p_invoice_issued: false,
  })
  expect(await reported()).toContain('"invoice_reported":true')
  expect((await callRpc(db, outsider.user, 'query_sale_invoice_reported', {
    p_company_id: owner.company, p_sale_id: sale.sale_id,
  })).data).toBeNull()
  await document('purchase_invoice', 'acquisition', unknown.acquisition_id)
  const receipt = await document('payment_receipt', 'obligation', paid.obligation_id)
  await rpc('manage_fiscal_settings', { p_idempotency_key: randomUUID(),
    p_regime: 'mei', p_year: 2025, p_annual_limit_cents: 1125 })
  expect(status((await checklist()).items)).toMatchObject({
    sale_invoice: ['ok', 0], expense_receipt: ['ok', 0], purchase_document: ['attention', 1], mei_revenue: ['ok', 0],
  })
  await rpc('archive_document', { p_idempotency_key: randomUUID(), p_document_id: receipt.id })
  expect(status((await checklist()).items).expense_receipt).toEqual(['attention', 1])
})

it('bloqueia compra tratável pela assinatura nova e permite fechar após distribuir o custo', async () => {
  const acquisition = await buy('pending')
  const first = await review()
  expect(first).toMatchObject({ can_close: true, checklist_blocked: true })
  expect((await checklist()).canClose).toBe(false)
  const submit = closeFields(first)
  expect((await attempt('confirm_bi01_period_closing_with_checklist', submit)).error)
    .toMatchObject({ code: 'P0409', message: 'month_closing_checklist_blocked' })
  expect((await db.query('select from public.monthly_period_closings where company_id = $1', [owner.company])).rowCount).toBe(0)
  await command('complete_acquisition_cost_allocation', {
    p_acquisition_id: acquisition.acquisition_id, p_allocation_mode: 'manual',
    p_allocations: [{ item_id: acquisition.items[0]!.id, allocated_cost_cents: 100 }],
  })
  expect(await review()).toMatchObject({ can_close: true, checklist_blocked: false })
  expect((await checklist()).canClose).toBe(true)
  expect((await attempt('confirm_bi01_period_closing_with_checklist', submit)).error?.message).toContain('closing_evidence_stale')
  await rpc('confirm_bi01_period_closing_with_checklist', closeFields(await review()))
})

it('mantém a assinatura antiga como antes: a lista não a bloqueia nem exige justificativa', async () => {
  await buy('pending')
  const current = await review()
  expect(current.checklist_blocked).toBe(true)
  const closing = await rpc<{ closing_id: string; note: string | null }>(
    'confirm_bi01_period_closing', { ...legacyCloseFields(current), p_note: null })
  expect(closing.note).toBeNull()
  expect((await db.query('select from public.monthly_period_closings where company_id = $1', [owner.company])).rowCount).toBe(1)
})

it('exige aceite e justificativa, grava uma única vez e reconcilia pelo comando existente', async () => {
  await configureMei(1000)
  expect(status((await checklist()).items).das).toEqual(['attention', 1])
  const submit = closeFields(await review())
  for (const patch of [{ p_checklist_acknowledged: false }, { p_note: ' \t ' }]) {
    expect((await attempt('confirm_bi01_period_closing_with_checklist', { ...submit, ...patch })).error)
      .toMatchObject({ code: '22023', message: 'month_closing_justification_required' })
  }
  expect((await attempt('confirm_bi01_period_closing_with_checklist', { ...submit, p_note: 'a'.repeat(301) })).error)
    .toMatchObject({ code: '22023', message: 'month_closing_justification_too_long' })
  const first = await rpc<{ closing_id: string; note: string }>('confirm_bi01_period_closing_with_checklist', submit)
  expect(first.note).toBe(submit.p_note)
  expect(await rpc('confirm_bi01_period_closing_with_checklist', submit)).toMatchObject({ ...first, replayed: true })
  expect((await attempt('confirm_bi01_period_closing_with_checklist', { ...submit, p_note: 'Outro motivo' })).error?.code)
    .toBe('P0409')
  expect((await db.query('select note from public.monthly_period_closings where company_id = $1', [owner.company])).rows)
    .toEqual([{ note: submit.p_note }])
  expect(await rpc('get_idempotent_command_result', {
    p_command_type: 'confirm_bi01_period_closing', p_idempotency_key: submit.p_idempotency_key,
  }, true)).toMatchObject([{ command_status: 'completed', response_payload: { closing_id: first.closing_id } }])
  expect((await checklist()).blockingReasons).toContain('already_closed_with_current_evidence')
})
