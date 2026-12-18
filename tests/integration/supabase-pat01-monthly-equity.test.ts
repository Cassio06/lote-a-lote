import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { EquityMonth, MonthlyEquity, ValuedEquityMonth } from '../../src/finance/monthlyEquity'
import {
  callRpc, confirmFor, createOwner, review, seedItems, unit, type Scope,
} from './mig03-opening-fixtures'

const url = new URL(process.env.DATABASE_URL!)
const admin = new Client({ connectionString: url.href })
const database = 'pat01_' + randomUUID().replaceAll('-', '')
url.pathname = '/' + database
const db = new Client({ connectionString: url.href })
const migration = '20261218120000_pat01_monthly_equity.sql'
let owner: Scope, outsider: Scope, openingItem: string

/**
 * Corte em 18/11/2026: caixa 2.500,00, a receber 800,00 e uma unidade de 100,00.
 * Novembro fecha em 3.400,00 e é a base de dezembro.
 */
const BASE = 340000n

async function rpc<T = unknown>(name: string, args: object = {}, scope = owner) {
  const result = await callRpc<T>(db, scope.user, name, { p_company_id: scope.company, ...args })
  if (result.error) throw new Error(name + ': ' + JSON.stringify(result.error))
  return result.data!
}

async function table<T = Record<string, string>>(name: string, args: object = {}, scope = owner) {
  const result = await callRpc<{ response_payload: T }[]>(
    db, scope.user, name, { p_company_id: scope.company, p_idempotency_key: randomUUID(), ...args }, true)
  if (result.error) throw new Error(name + ': ' + JSON.stringify(result.error))
  return result.data![0]!.response_payload
}

const query = (from: string, to = from, scope = owner) =>
  rpc<MonthlyEquity>('query_monthly_equity', { p_from_month: from, p_to_month: to }, scope)

async function valued(month = '2026-12-01', scope = owner) {
  const [row] = (await query(month, month, scope)).months
  expect(row!.status).toBe('available')
  return row as ValuedEquityMonth
}

const big = (value: string | null) => BigInt(value!)

/** Todo cenário tem de fechar a conta: nada fica sem explicação. */
async function closes(expectedEquity: bigint) {
  const row = await valued()
  expect(row.equityCents).toBe(String(expectedEquity))
  expect(row.changeCents).toBe(String(expectedEquity - BASE))
  expect(row.unexplainedCents).toBe('0')
  return row
}

const transfer = (kind: 'contribution' | 'withdrawal', amount: number, date = '2026-12-05') =>
  rpc('record_owner_transfer', {
    p_idempotency_key: randomUUID(), p_kind: kind, p_amount_cents: amount,
    p_effective_date: date, p_payment_method: 'pix',
  })

async function purchase(costs: number[], mode: 'paid_now' | 'open', date = '2026-12-02') {
  const total = costs.reduce((sum, cost) => sum + cost, 0)
  const data = await table<{ acquisition_id: string; items: { id: string }[] }>('create_acquisition_with_items', {
    p_acquisition_type: costs.length > 1 ? 'lot' : 'single_item', p_title: 'Compra sintética',
    p_competence_date: date, p_contracted_amount_cents: total, p_allocation_mode: 'manual',
    p_items: costs.map((cost, index) => ({
      title: 'Unidade comprada ' + index, category: 'GPU', condition: 'used', allocated_cost_cents: cost,
    })),
    p_payment_setup: { supplier: { mode, amount_cents: total,
      ...(mode === 'open' ? { due_date: '2026-12-30' } : { payment_date: date, payment_method: 'pix' }) } },
  })
  return data.items.map((item) => item.id)
}

async function version(item: string) {
  const { rows: [row] } = await db.query('select version from public.inventory_items where id = $1', [item])
  return row.version as number
}

async function makeAvailable(item: string) {
  await rpc('record_inventory_item_technical_event', {
    p_idempotency_key: randomUUID(), p_item_id: item, p_expected_version: await version(item),
    p_record_kind: 'inspection', p_business_date: '2026-12-02', p_summary: 'Triagem sintética',
    p_target_status: 'available',
  })
}

async function sell(item: string, gross: number, received: number, extra: { fee?: number; freight?: number; date?: string } = {}) {
  const date = extra.date ?? '2026-12-08'
  return table<{ sale_id: string }>('confirm_sale', {
    p_origin_kind: 'direct', p_delivery_date: date,
    p_items: [{ item_id: item, expected_version: await version(item), gross_amount_cents: gross,
      ...(extra.fee ? { fee_amount_cents: extra.fee } : {}),
      ...(extra.freight ? { seller_freight_amount_cents: extra.freight } : {}) }],
    ...(extra.fee ? { p_fee_amount_cents: extra.fee } : {}),
    ...(extra.freight ? { p_seller_freight_amount_cents: extra.freight } : {}),
    ...(received ? { p_initial_receipt: { gross_amount_cents: received, effective_date: date, payment_method: 'pix' } } : {}),
  })
}

async function withdrawProduct(item: string) {
  await rpc('change_inventory_status', {
    p_idempotency_key: randomUUID(), p_item_id: item, p_expected_version: await version(item),
    p_target_status: 'own_use', p_reason: 'Uso na bancada', p_business_date: '2026-12-09',
  })
}

async function expense(amount: number, competence: string, paidOn?: string) {
  const data = await table<{ obligation_id: string }>('create_financial_obligation', {
    p_obligation_origin: 'general_expense', p_description: 'Despesa sintética',
    p_competence_date: competence, p_original_amount_cents: amount, p_due_date: competence,
  })
  if (!paidOn) return null
  return table<{ settlement_id: string }>('record_financial_settlement', {
    p_obligation_id: data.obligation_id, p_amount_cents: amount, p_settlement_date: paidOn,
    p_payment_method: 'pix',
  })
}

const reversePayment = (settlement: string, date: string) => table('reverse_financial_settlement', {
  p_settlement_id: settlement, p_reason: 'Pagamento lançado por engano', p_reversal_date: date,
})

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
    await db.query((await readFile('supabase/migrations/' + file, 'utf8')).replaceAll('\r\n', '\n'))
  }
  await db.query('begin')
  owner = await createOwner(db, 'PAT-01 sintética')
  outsider = await createOwner(db, 'Outra empresa sintética')
  const harness = { client: db, company: () => owner.company, owner: () => owner.user }
  const opened = await confirmFor(harness, review(owner.company, { stockUnits: [unit(owner.company, 1)] }))
  if (opened.error) throw new Error(JSON.stringify(opened.error))
  const { rows: [row] } = await db.query('select id from public.inventory_items where company_id = $1', [owner.company])
  openingItem = row.id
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

describe('PAT-01 · patrimônio mês a mês', () => {
  scenario('deixa vazio o que vem antes do corte ou ainda não chegou', async () => {
    const report = await query('2026-10-01', '2026-12-01')
    expect(report.cutoffDate).toBe('2026-11-18')
    expect(report.months[0]).toEqual({ month: '2026-10-01', status: 'before_cutoff' })
    expect(report.months[1]).toMatchObject({
      month: '2026-11-01', status: 'available', asOfDate: '2026-11-30',
      availableCashCents: '250000', reservesCents: '0', stockCents: '10000', receivablesCents: '80000',
      payablesCents: '0', depositsCents: '0', equityCents: String(BASE),
      // O mês do corte não tem mês anterior para comparar.
      changeCents: null, unexplainedCents: null,
    })
    await closes(BASE)
    expect((await query('2090-01-01')).months).toEqual([{ month: '2090-01-01', status: 'future' }])
  })

  scenario('não muda o patrimônio ao passar dinheiro para a caixinha', async () => {
    await rpc('manage_cash_boxes', {
      p_idempotency_key: randomUUID(), p_action: 'transfer', p_source: 'free', p_target: 'tax_reserve',
      p_amount_cents: 30000, p_effective_date: '2026-12-05',
    })
    expect(await closes(BASE)).toMatchObject({ availableCashCents: '220000', reservesCents: '30000' })
  })

  scenario('sobe com aporte e desce com retirada', async () => {
    await transfer('contribution', 50000)
    expect(await closes(BASE + 50000n)).toMatchObject({ contributionsCents: '50000' })
    await transfer('withdrawal', 20000)
    expect(await closes(BASE + 30000n)).toMatchObject({ cashWithdrawalsCents: '20000' })
  })

  scenario('troca caixa por estoque na compra à vista sem mudar o patrimônio', async () => {
    await purchase([40000], 'paid_now')
    expect(await closes(BASE)).toMatchObject({
      availableCashCents: '210000', stockCents: '50000', payablesCents: '0',
    })
  })

  scenario('registra a compra a prazo como estoque e conta a pagar', async () => {
    await purchase([40000], 'open')
    expect(await closes(BASE)).toMatchObject({
      availableCashCents: '250000', stockCents: '50000', payablesCents: '40000',
    })
  })

  scenario('sobe o valor do lucro na venda à vista', async () => {
    await sell(openingItem, 25000, 25000)
    expect(await closes(BASE + 15000n)).toMatchObject({
      stockCents: '0', availableCashCents: '275000', receivablesCents: '80000', resultCents: '15000',
    })
  })

  scenario('transforma a venda a prazo em a receber', async () => {
    await sell(openingItem, 25000, 5000)
    expect(await closes(BASE + 15000n)).toMatchObject({
      availableCashCents: '255000', receivablesCents: '100000',
    })
  })

  scenario('tira o custo do estoque no uso próprio e o mostra como retirada em produto', async () => {
    await withdrawProduct(openingItem)
    expect(await closes(BASE - 10000n)).toMatchObject({
      stockCents: '0', productWithdrawalsCents: '10000', resultCents: '0',
    })
    // Voltou ao estoque: a retirada se desfaz.
    await rpc('change_inventory_status', {
      p_idempotency_key: randomUUID(), p_item_id: openingItem, p_expected_version: await version(openingItem),
      p_target_status: 'available', p_reason: 'Voltou da bancada', p_business_date: '2026-12-10',
    })
    expect(await closes(BASE)).toMatchObject({ stockCents: '10000', productWithdrawalsCents: '0' })
  })

  scenario('fecha a conta num mês com todas as movimentações', async () => {
    const [sold, returned, discarded, kept, reserved] = await purchase([30000, 20000, 10000, 5000, 4000], 'paid_now')
    for (const item of [sold!, returned!, reserved!]) await makeAvailable(item)
    await purchase([7000], 'open')
    await sell(sold!, 60000, 40000, { fee: 3000, freight: 2000 })
    const sale = await sell(returned!, 35000, 30000)
    const { rows: [line] } = await db.query(
      'select id from public.sale_lines where sale_id = $1', [sale.sale_id])
    // Devolvida: 5.000 não recebidos são cancelados e 30.000 ficam para reembolsar.
    await table('record_sale_adjustment', {
      p_sale_id: sale.sale_id, p_expected_version: 1, p_adjustment_kind: 'physical_return',
      p_effective_date: '2026-12-10', p_reason: 'Devolução sintética', p_cancel_receivable_cents: 5000,
      p_lines: [{ sale_line_id: line.id, physical_return: true, expected_item_version: await version(returned!),
        revenue_adjustment_cents: 35000 }],
    })
    await table('record_inventory_disposal', {
      p_item_id: discarded, p_expected_version: await version(discarded!), p_disposal_date: '2026-12-11',
      p_reason_code: 'irreparable_defect',
    })
    await withdrawProduct(kept!)
    const reservation = await table<{ reservation_id: string }>('create_reservation', {
      p_items: [{ item_id: reserved, expected_version: await version(reserved!) }],
      p_agreed_amount_cents: 20000, p_expires_on: '2026-12-31',
      p_initial_payment: { amount_cents: 6000, effective_date: '2026-12-12', payment_method: 'pix' },
    })
    await transfer('contribution', 50000)
    await transfer('withdrawal', 7000)
    await rpc('manage_cash_boxes', {
      p_idempotency_key: randomUUID(), p_action: 'transfer', p_source: 'free', p_target: 'emergency_reserve',
      p_amount_cents: 1000, p_effective_date: '2026-12-12',
    })
    await expense(4000, '2026-12-13', '2026-12-13')
    await expense(2500, '2026-12-14')
    // Conta de janeiro paga adiantado: saiu do caixa, mas ainda não é despesa.
    await expense(1200, '2027-01-05', '2026-12-15')
    const { rows: [balance] } = await db.query(
      "select id from public.opening_balances where company_id = $1 and nature = 'receivable'", [owner.company])
    await rpc('record_opening_settlement', {
      p_balance_id: balance.id, p_idempotency_key: randomUUID(), p_amount_cents: 30000,
      p_effective_date: '2026-12-16',
    })

    const row = await valued()
    expect(row.explained).toEqual({
      retainedDepositsCents: '0', pendingRefundsCents: '30000', prepaidCents: '-1200',
    })
    expect(row.unexplainedCents).toBe('0')
    expect(row).toMatchObject({
      contributionsCents: '50000', cashWithdrawalsCents: '7000', productWithdrawalsCents: '5000',
      depositsCents: '6000', reservesCents: '1000',
    })
    expect(big(row.equityCents) - BASE).toBe(
      big(row.resultCents) + 50000n - 7000n - 5000n + 30000n - 1200n)
    expect(big(row.equityCents)).toBe(big(row.availableCashCents) + big(row.reservesCents) + big(row.stockCents)
      + big(row.receivablesCents) - big(row.payablesCents) - big(row.depositsCents))

    // Sinal retido ao cancelar a reserva: entra no patrimônio e não no resultado.
    await table('close_reservation', {
      p_reservation_id: reservation.reservation_id, p_expected_version: 1, p_action: 'cancel',
      p_reason: 'Desistência', p_retained_amount_cents: 6000, p_retention_reason: 'Sinal combinado',
    })
    // Encerrado hoje: aparece no mês corrente, que pode não ser mais dezembro.
    const { businessDate } = await query('2026-12-01')
    const current = await valued(businessDate.slice(0, 7) + '-01')
    expect(current.depositsCents).toBe('0')
    expect(current.explained.retainedDepositsCents).toBe('6000')
    expect(current.unexplainedCents).toBe('0')
  })

  scenario('devolve a despesa ao a pagar quando o pagamento é desfeito, sem mudar o patrimônio', async () => {
    const payment = await expense(4000, '2026-12-03', '2026-12-05')
    expect(await closes(BASE - 4000n)).toMatchObject({ availableCashCents: '246000', payablesCents: '0' })
    await reversePayment(payment!.settlement_id, '2026-12-10')
    expect(await closes(BASE - 4000n)).toMatchObject({ availableCashCents: '250000', payablesCents: '4000' })
  })

  scenario('mantém pago o mês anterior ao estorno e desfaz o adiantamento', async () => {
    const november = await expense(900, '2026-11-20', '2026-11-25')
    const ahead = await expense(1200, '2027-01-05', '2026-12-05')
    await reversePayment(november!.settlement_id, '2026-12-10')
    await reversePayment(ahead!.settlement_id, '2026-12-10')
    expect(await valued('2026-11-01')).toMatchObject({ availableCashCents: '249100', payablesCents: '0' })
    expect(await valued()).toMatchObject({
      availableCashCents: '250000', payablesCents: '900', unexplainedCents: '0',
      explained: { prepaidCents: '0' },
    })
  })

  scenario('bate com a posição de hoje usada no Início', async () => {
    await purchase([40000, 12000], 'open')
    await sell(openingItem, 25000, 5000, { fee: 1000 })
    await transfer('withdrawal', 7000)
    await expense(2500, '2026-12-14')
    const { businessDate } = await query('2026-12-01')
    const today = await valued(businessDate.slice(0, 7) + '-01')
    const position = await rpc<{
      physicalStock: { knownCostSubtotalCents: string }
      operationalReceivables: { remainingCents: string }
      payables: { remainingCents: string }
      saleCharges: { remainingCents: string }
      refundableReservationDeposits: { netReceivedCents: string }
      cash: { proof: { opening: { openingCashBalanceCents: string }; postCutoffLedger: { netCents: string } } }
    }>('query_bi04_position_components', { p_position_date: businessDate })
    const openingRemaining = await rpc<{ balances: { nature: string; remainingCents: number }[] }>(
      'query_opening_settlements', {})
    const remaining = (nature: string) => openingRemaining.balances
      .filter((item) => item.nature === nature).reduce((sum, item) => sum + BigInt(item.remainingCents), 0n)

    expect(today.asOfDate).toBe(businessDate)
    expect(big(today.availableCashCents) + big(today.reservesCents)).toBe(
      BigInt(position.cash.proof.opening.openingCashBalanceCents) + BigInt(position.cash.proof.postCutoffLedger.netCents))
    expect(today.stockCents).toBe(position.physicalStock.knownCostSubtotalCents)
    expect(big(today.receivablesCents)).toBe(
      BigInt(position.operationalReceivables.remainingCents) + remaining('receivable'))
    expect(big(today.payablesCents)).toBe(BigInt(position.payables.remainingCents)
      + BigInt(position.saleCharges.remainingCents) + remaining('payable'))
    expect(today.depositsCents).toBe(position.refundableReservationDeposits.netReceivedCents)
  })

  scenario('não mostra o total quando falta o custo ou a data de uma unidade', async () => {
    await db.query('set local session_replication_role = replica')
    await db.query('update public.inventory_items set allocated_cost_cents = null where id = $1', [openingItem])
    await db.query('set local session_replication_role = origin')
    expect(await valued()).toMatchObject({
      stockCents: null, equityCents: null, changeCents: null, unexplainedCents: null,
      availableCashCents: '250000', receivablesCents: '80000', gaps: { unknownCostUnits: 1, undatedUnits: 0 },
    })

    await seedItems(db, owner.company, [{ title: 'Sem data' }, { title: 'Saída sem data', status: 'sold' }])
    expect((await valued()).gaps.undatedUnits).toBe(2)
  })

  scenario('avisa quando o caixa anterior ao corte mudou depois do saldo inicial', async () => {
    await expense(900, '2026-11-02', '2026-11-03')
    expect(await valued()).toMatchObject({ equityCents: null, gaps: { cashUnverified: true } })
  })

  scenario('não inventa histórico sem saldo inicial confirmado', async () => {
    const report = await query('2026-12-01', '2026-12-01', outsider)
    expect(report.cutoffDate).toBeNull()
    expect(report.months).toEqual([{ month: '2026-12-01', status: 'no_opening' }] satisfies EquityMonth[])
  })

  scenario('só o dono consulta, em períodos válidos', async () => {
    const call = (user: string | null, from: string, to: string) =>
      callRpc(db, user, 'query_monthly_equity', { p_company_id: owner.company, p_from_month: from, p_to_month: to })
    expect((await call(outsider.user, '2026-12-01', '2026-12-01')).error?.code).toBe('42501')
    expect((await call(null, '2026-12-01', '2026-12-01')).error?.code).toBe('42501')
    expect((await query('2026-12-01')).companyId).toBe(owner.company)
    for (const [from, to] of [['2026-12-02', '2026-12-02'], ['2026-12-01', '2026-11-01'],
      ['2016-12-01', '2026-12-01'], ['1969-12-01', '1969-12-01']] as const) {
      expect((await call(owner.user, from, to)).error?.code).toBe('22023')
    }
    const { rows: [privileges] } = await db.query(`select
      has_function_privilege('anon', 'public.query_monthly_equity(uuid,date,date)', 'execute') as anon,
      has_function_privilege('authenticated', 'public.query_monthly_equity(uuid,date,date)', 'execute') as owner`)
    expect(privileges).toEqual({ anon: false, owner: true })
  })
})
