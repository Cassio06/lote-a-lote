import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { IncomeStatement, IncomeStatementMonth } from '../../src/finance/incomeStatement'
import {
  callRpc, confirmFor, createOwner, review, seedLegacySales, seedSales, type Scope,
} from './mig03-opening-fixtures'

const url = new URL(process.env.DATABASE_URL!)
const admin = new Client({ connectionString: url.href })
const database = 'dre01_' + randomUUID().replaceAll('-', '')
url.pathname = '/' + database
const db = new Client({ connectionString: url.href })
const migration = '20261218100000_dre01_income_statement.sql'
let owner: Scope, outsider: Scope

async function rpc<T = unknown>(name: string, args: object = {}, scope = owner) {
  const result = await callRpc<T>(db, scope.user, name, { p_company_id: scope.company, ...args })
  if (result.error) throw new Error(name + ': ' + JSON.stringify(result.error))
  return result.data!
}

async function table<T = Record<string, string>>(name: string, args: object) {
  const result = await callRpc<{ response_payload: T }[]>(
    db, owner.user, name, { p_company_id: owner.company, p_idempotency_key: randomUUID(), ...args }, true)
  if (result.error) throw new Error(name + ': ' + JSON.stringify(result.error))
  return result.data![0]!.response_payload
}

const query = (from: string, to = from) =>
  rpc<IncomeStatement>('query_income_statement', { p_from_month: from, p_to_month: to })
const month = async (value: string) => (await query(value)).months[0]!
const bi = async (year: number, number: number) => (await rpc<{ evidence: {
  known_managerial_result_cents: string
  general_expenses_total_cents: string
  realized_profit_cents: string | null
} }>('review_bi01_period_closing', {
  p_source: 'operational', p_competence_year: year, p_competence_month: number,
})).evidence

const zero = {
  grossCents: '0', deductionsCents: '0', netRevenueCents: '0', cogsCents: '0', grossProfitCents: '0',
  feesCents: '0', freightCents: '0', taxesCents: '0', accountantCents: '0', maintenanceCents: '0',
  otherCents: '0', inventoryLossCents: '0', writeOffCents: '0', resultCents: '0',
}

function expense(category: string | null, amount: number, date: string) {
  const args = {
    p_obligation_origin: 'general_expense', p_description: 'Despesa sintética ' + category,
    p_competence_date: date, p_original_amount_cents: amount, p_due_date: date,
  }
  return category
    ? table('create_categorized_expense', { p_expense_category: category, ...args })
    : table('create_financial_obligation', args)
}

beforeAll(async () => {
  await admin.connect()
  await admin.query('create database ' + database)
  await db.connect()
  await db.query(`create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated;
    create schema storage;
    create table storage.buckets (
      id text primary key, name text not null, public boolean, file_size_limit bigint, allowed_mime_types text[]
    );
    create table storage.objects (
      id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
      name text not null, metadata jsonb, unique(bucket_id, name)
    );
    alter table storage.objects enable row level security;`)
  for (const file of (await readdir('supabase/migrations')).sort()) {
    if (!file.endsWith('.sql') || file > migration) continue
    await db.query((await readFile('supabase/migrations/' + file, 'utf8')).replaceAll('\r\n', '\n'))
  }
  await db.query('begin')
  owner = await createOwner(db, 'DRE-01 sintética')
  outsider = await createOwner(db, 'Outra empresa sintética')

  // Compra de quatro unidades; a quarta nunca é vendida.
  const acquisition = await callRpc<{ response_payload: { items: { id: string }[] } }[]>(
    db, owner.user, 'create_acquisition_with_items', {
      p_company_id: owner.company, p_idempotency_key: randomUUID(), p_acquisition_type: 'lot',
      p_title: 'Lote sintético', p_competence_date: '2025-02-01', p_contracted_amount_cents: 100000,
      p_allocation_mode: 'manual',
      p_items: [40000, 20000, 10000, 30000].map((cost, index) => ({
        title: 'Unidade ' + index, category: 'GPU', condition: 'used', allocated_cost_cents: cost,
      })),
    }, true)
  if (acquisition.error) throw new Error(JSON.stringify(acquisition.error))
  const [a, b, c] = acquisition.data![0]!.response_payload.items.map((item) => item.id) as string[]
  for (const id of [a, b, c]) {
    await rpc('record_inventory_item_technical_event', {
      p_idempotency_key: randomUUID(), p_item_id: id, p_expected_version: 1, p_record_kind: 'inspection',
      p_business_date: '2025-02-02', p_summary: 'Triagem sintética', p_target_status: 'available',
    })
  }
  const sell = (item: string, date: string, gross: number, extra: { line?: object; sale?: object } = {}) => table<{ sale_id: string }>('confirm_sale', {
    p_origin_kind: 'direct', p_delivery_date: date,
    p_items: [{ item_id: item, expected_version: 2, gross_amount_cents: gross, ...extra.line }],
    ...extra.sale,
    p_initial_receipt: {
      gross_amount_cents: gross - 20000, effective_date: date, payment_method: 'pix',
    },
  })

  // Fevereiro: venda com desconto, taxa e frete, mais uma despesa de cada tipo.
  await sell(a!, '2025-02-10', 100000,
    {
      line: { discount_amount_cents: 5000, fee_amount_cents: 3000, seller_freight_amount_cents: 2000 },
      sale: { p_discount_amount_cents: 5000, p_fee_amount_cents: 3000, p_seller_freight_amount_cents: 2000 },
    })
  for (const [category, amount] of [['das_mei', 7500], ['other_taxes', 1000], ['shipping_packaging', 800],
    ['sales_fees', 200], ['accounting_bank', 9000], ['warranty', 1500], ['software_internet', 600],
    [null, 400]] as const) {
    await expense(category, amount, '2025-02-15')
  }
  // Dinheiro que só muda de lugar não é despesa.
  await rpc('record_owner_transfer', {
    p_idempotency_key: randomUUID(), p_kind: 'contribution', p_amount_cents: 500000,
    p_effective_date: '2025-02-20', p_payment_method: 'pix',
  })
  await rpc('record_owner_transfer', {
    p_idempotency_key: randomUUID(), p_kind: 'withdrawal', p_amount_cents: 7000,
    p_effective_date: '2025-02-21', p_payment_method: 'pix',
  })
  await rpc('manage_cash_boxes', {
    p_idempotency_key: randomUUID(), p_action: 'rate', p_basis_points: 500, p_start_month: '2025-02-01',
  })

  // Março: segunda venda e descarte da terceira unidade.
  const second = await sell(b!, '2025-03-05', 50000)
  await table('record_inventory_disposal', {
    p_item_id: c, p_expected_version: 2, p_disposal_date: '2025-03-20', p_reason_code: 'irreparable_defect',
  })

  // Abril: nenhuma venda, só a devolução da venda de março.
  const { rows: [line] } = await db.query(
    'select l.id, i.version from public.sale_lines l join public.inventory_items i on i.id = l.item_id where l.sale_id = $1',
    [second.sale_id])
  await table('record_sale_adjustment', {
    p_sale_id: second.sale_id, p_expected_version: 1, p_adjustment_kind: 'physical_return',
    p_effective_date: '2025-04-08', p_reason: 'Devolução sintética',
    p_cancel_receivable_cents: 20000,
    p_lines: [{ sale_line_id: line.id, physical_return: true, expected_item_version: line.version,
      revenue_adjustment_cents: 50000 }],
  })

  // Maio: mês sem venda.
  await expense('software_internet', 600, '2025-05-10')

  // Junho: venda sem custo conhecido, planilha antiga e sinal retido.
  await db.query('set local session_replication_role = replica')
  const [unknown] = await seedSales(db, owner.company, [{ titles: ['Sem custo'], date: '2025-06-03', revenue: 30000 }])
  await db.query(`update public.sale_lines set cost_state = 'unknown', cost_origin = 'unknown',
    allocated_cost_cents = null, total_cost_cents = null, profit_cents = null where sale_id = $1`, [unknown])
  await seedLegacySales(db, { company: owner.company, owner: owner.user, batch: randomUUID() },
    [{ label: 'Venda antiga', date: '2025-06-04' }])
  await db.query(`insert into public.reservations(company_id, status, agreed_amount_cents, expires_on,
      total_received_cents, retained_amount_cents, retention_confirmed_at, retention_reason, closed_at,
      closed_action, closed_reason, recorded_by_source, command_execution_id)
    values($1, 'cancelled', 20000, '2025-06-30', 5000, 5000, '2025-06-10 12:00Z', 'Desistência',
      '2025-06-10 12:00Z', 'cancel', 'Desistência', 'system', gen_random_uuid())`, [owner.company])
  await db.query('set local session_replication_role = origin')
  await db.query('commit')
}, 90000)

afterAll(async () => {
  await db.end()
  await admin.query('drop database if exists ' + database)
  await admin.end()
})

/** Uma transação por teste: `callRpc` usa savepoint. */
function scenario(name: string, run: () => Promise<void>) {
  it(name, async () => {
    await db.query('begin')
    try { await run() } finally { await db.query('rollback') }
  })
}

describe('DRE-01 · resultado do mês', () => {
  scenario('separa cada linha do mês e deixa estoque parado e dinheiro movimentado fora', async () => {
    expect(await month('2025-02-01')).toMatchObject({
      month: '2025-02-01',
      grossCents: '100000', deductionsCents: '5000', netRevenueCents: '95000',
      // Só a unidade vendida: a compra foi de 100000.
      cogsCents: '40000', grossProfitCents: '55000',
      feesCents: '3200', freightCents: '2800',
      // DAS e outros impostos; a reserva de 5% não entra.
      taxesCents: '8500', accountantCents: '9000', maintenanceCents: '1500',
      // Retirada, aporte e caixinha não aparecem.
      otherCents: '1000', otherByCategory: { software_internet: '600', uncategorized: '400' },
      inventoryLossCents: '0', writeOffCents: '0', resultCents: '29000',
    })
  })

  scenario('registra a perda do descarte e a devolução no mês em que aconteceram', async () => {
    expect(await month('2025-03-01')).toMatchObject({
      grossCents: '50000', netRevenueCents: '50000', cogsCents: '20000',
      inventoryLossCents: '10000', resultCents: '20000',
    })
    expect(await month('2025-04-01')).toMatchObject({
      grossCents: '0', deductionsCents: '50000', netRevenueCents: '-50000', cogsCents: '-20000',
      grossProfitCents: '-30000', resultCents: '-30000',
    })
  })

  scenario('mostra mês sem venda e mês vazio', async () => {
    expect(await month('2025-05-01')).toMatchObject({
      ...zero, otherCents: '600', resultCents: '-600',
    })
    expect(await month('2025-07-01')).toMatchObject({
      ...zero,
      otherByCategory: {},
      gaps: { unknownCostUnits: 0, unknownCostAdjustments: 0, unknownCostDisposals: 0,
        legacyRecords: 0, retainedDepositsCents: '0' },
    })
  })

  scenario('devolve no período os mesmos meses das consultas isoladas', async () => {
    const year = await query('2025-01-01', '2025-12-01')
    expect(year.months).toHaveLength(12)
    let alone: IncomeStatementMonth[] = []
    for (const item of year.months) alone = [...alone, await month(item.month)]
    expect(year.months).toEqual(alone)
    expect(year.months.reduce((total, item) => total + BigInt(item.resultCents), 0n))
      .toBe(29000n + 20000n - 30000n - 600n + 30000n)
  })

  scenario('concilia com o Resultado das peças vendidas quando o custo é conhecido', async () => {
    for (const number of [2, 3, 4, 5]) {
      const evidence = await bi(2025, number)
      expect(BigInt((await month(`2025-0${number}-01`)).resultCents)).toBe(
        BigInt(evidence.known_managerial_result_cents) - BigInt(evidence.general_expenses_total_cents))
    }
  })

  scenario('avisa as lacunas e explica a diferença para o BI quando falta custo', async () => {
    const june = await month('2025-06-01')
    expect(june).toMatchObject({
      grossCents: '30000', netRevenueCents: '30000', cogsCents: '0', resultCents: '30000',
      gaps: { unknownCostUnits: 1, legacyRecords: 1, retainedDepositsCents: '5000' },
    })
    const evidence = await bi(2025, 6)
    // O BI não publica lucro realizado e tira do conhecido a peça sem custo inteira. A DRE mantém
    // a receita, sem inventar custo, e avisa que o resultado pode estar maior que o real.
    expect(evidence.realized_profit_cents).toBeNull()
    expect(evidence.known_managerial_result_cents).toBe('0')
  })

  scenario('soma a dívida do saldo inicial perdoada como o BI soma', async () => {
    const opened = await createOwner(db, 'Abertura sintética')
    const harness = { client: db, company: () => opened.company, owner: () => opened.user }
    expect((await confirmFor(harness, review(opened.company))).error).toBeNull()
    const { rows: [balance] } = await db.query(
      "select id from public.opening_balances where company_id = $1 and nature = 'receivable'", [opened.company])
    await rpc('record_opening_settlement', {
      p_balance_id: balance.id, p_idempotency_key: randomUUID(), p_amount_cents: 20000,
      p_effective_date: '2026-11-20', p_write_off: true, p_reason: 'Dívida perdoada',
    }, opened)
    const report = await rpc<IncomeStatement>('query_income_statement',
      { p_from_month: '2026-11-01', p_to_month: '2026-11-01' }, opened)
    expect(report.months[0]).toMatchObject({ writeOffCents: '20000', resultCents: '-20000' })
  })

  scenario('só o dono consulta, em períodos válidos', async () => {
    const call = (user: string | null, from: string, to: string, company = owner.company) =>
      callRpc(db, user, 'query_income_statement', { p_company_id: company, p_from_month: from, p_to_month: to })
    expect((await call(outsider.user, '2025-01-01', '2025-01-01')).error?.code).toBe('42501')
    expect((await call(null, '2025-01-01', '2025-01-01')).error?.code).toBe('42501')
    expect((await query('2025-02-01')).companyId).toBe(owner.company)
    for (const [from, to] of [['2025-02-02', '2025-02-02'], ['2025-03-01', '2025-02-01'],
      ['2022-01-01', '2025-01-01'], ['1969-12-01', '1969-12-01']] as const) {
      expect((await call(owner.user, from, to)).error?.code).toBe('22023')
    }
    const { rows: [privileges] } = await db.query(`select
      has_function_privilege('anon', 'public.query_income_statement(uuid,date,date)', 'execute') as anon,
      has_function_privilege('authenticated', 'public.query_income_statement(uuid,date,date)', 'execute') as owner`)
    expect(privileges).toEqual({ anon: false, owner: true })
  })
})
