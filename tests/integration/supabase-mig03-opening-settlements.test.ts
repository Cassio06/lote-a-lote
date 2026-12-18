import { buildOperationalMonthlyAnalytics } from '../../src/analytics/domain'
import { normalizeOperationalDatasetPayload } from '../../src/analytics/supabaseAnalyticsService'
import { evaluateLiveMonth, parseLiveMonths } from '../../src/analytics/bi04ReconciledMonths'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { parseLegacyBusinessDate } from '../../src/domain/contracts'
import { callRpc, cents, confirmFor, createOwner, REFERENCE, review, seedSales } from './mig03-opening-fixtures'

const connectionString = process.env.DATABASE_URL
const db = new Client({ connectionString })
const other = new Client({ connectionString })
let owner: string, company: string, today: string, payable: string, receivable: string, item: string

beforeAll(async () => {
  if (!connectionString) throw new Error('DATABASE_URL obrigatória')
  await Promise.all([db.connect(), other.connect()])
})
afterAll(async () => { await Promise.all([db.end(), other.end()]) })
afterEach(async () => { await Promise.all([db.query('rollback'), other.query('rollback')]) })

beforeEach(async () => {
  await db.query('begin')
  const scope = await createOwner(db, 'Saldos sintéticos')
  owner = scope.user
  company = scope.company
  const input = review(company)
  const confirmed = await confirmFor({ client: db, company: () => company, owner: () => owner }, {
    ...input,
    balances: [input.balances[0]!, input.balances[1]!, {
      ...input.balances[2]!, amount: { kind: 'declared', cents: cents(30000) },
      breakdown: [10000, 20000].map((amount, index) => ({
        itemKey: String(index), label: 'Conta ' + index, counterpartyLabel: null, amountCents: cents(amount),
        dueDate: parseLegacyBusinessDate(index ? { precision: 'month_only', competenceYear: 2026, competenceMonth: 12 }
          : { precision: 'unknown' }),
      })),
    }],
  })
  expect(confirmed.error).toBeNull()
  const rows = await read()
  today = rows.businessDate
  const [r, p] = rows.balances
  receivable = r!.balanceId
  payable = p!.balanceId
  item = p!.itemId
  expect(rows.balances.map(b => b.dueDate)).toEqual([null, null, '2026-12'])
})

type Balances = {
  businessDate: string
  balances: { balanceId: string; itemId: string; dueDate: string | null; remainingCents: number }[]
  cashProof: { postCutoffLedger: { netCents: string } | null }
}

async function read(date?: string) {
  const res = await callRpc<Balances>(db, owner, 'query_opening_settlements', {
    p_company_id: company, p_position_date: date ?? null,
  })
  expect(res.error).toBeNull()
  return res.data!
}

function record(args: Record<string, unknown> = {}, client = db, user = owner) {
  return callRpc<{ eventId: string }>(client, user, 'record_opening_settlement', {
    p_company_id: company, p_balance_id: receivable, p_idempotency_key: randomUUID(),
    p_amount_cents: 20000, p_effective_date: '2026-11-20', ...args,
  })
}

async function position(cashChange: number, remainingIn: number, remainingOut: number, net = 300000) {
  const { data, error } = await callRpc<{
    cash: { proof: { postCutoffLedger: { netCents: string } } }
    openingBalances: { receivable: { remainingCents: string }; payable: { remainingCents: string } }
  }>(db, owner, 'query_bi04_position_components', { p_company_id: company, p_position_date: today })
  expect(error).toBeNull()
  expect(data!.cash.proof).toMatchObject({
    opening: { openingCashBalanceCents: '250000' }, attestedEvidence: { cutoffEntryCount: 0 },
    liveCutoffLedger: { entryCount: 0 }, postCutoffLedger: { netCents: String(cashChange) },
  })
  expect(data!.openingBalances).toMatchObject({
    notLinkedToSettlements: false,
    receivable: { remainingCents: String(remainingIn) }, payable: { remainingCents: String(remainingOut) },
  })
  expect(250000 + Number(data!.cash.proof.postCutoffLedger.netCents)
    + Number(data!.openingBalances.receivable.remainingCents)
    - Number(data!.openingBalances.payable.remainingCents)).toBe(net)
}

const writeOff = { p_write_off: true, p_reason: 'Crédito incobrável' }

it('FEC-01 · mostra os saldos abertos na conferência a partir do mês do corte', async () => {
  const check = (month: number) => callRpc<{ items: { key: string; status: string; count: number }[] }>(
    db, owner, 'query_month_closing_checklist', { p_company_id: company, p_year: 2026, p_month: month },
  )
  for (const [month, count] of [[10, 0], [11, 1]]) {
    const result = await check(month)
    expect(result.error).toBeNull()
    expect(result.data?.items).toEqual(expect.arrayContaining(
      ['opening_payables', 'opening_receivables'].map(key =>
        expect.objectContaining({ key, status: count ? 'attention' : 'ok', count })),
    ))
  }
})

it('D-25 · perda parcial e total, perdão e estornos sem caixa, com resultado e recorde independentes', async () => {
  await db.query('set local session_replication_role = replica')
  await seedSales(db, company, [{ titles: ['GPU'], date: '2026-11-21', revenue: 150000, cost: 100000 }])
  await db.query('set local session_replication_role = origin')
  const period = { p_company_id: company, p_source: 'operational', p_competence_year: 2026, p_competence_month: 11 }
  const reviewMonth = async () => {
    const response = await callRpc<{
      checklist_fingerprint: string
      evidence: { evidence_fingerprint: string; projected_result_after_general_expenses_cents: string }
    }>(
      db, owner, 'review_bi01_period_closing', period)
    expect(response.error).toBeNull()
    return { ...response.data!.evidence, checklist: response.data!.checklist_fingerprint }
  }
  const close = async (fingerprint: string) => callRpc(db, owner, 'confirm_bi01_period_closing_with_checklist', {
    ...period, p_expected_evidence_fingerprint: fingerprint, p_general_expenses_coverage_attested: true,
    p_idempotency_key: randomUUID(),
    p_zero_activity_verified: false, p_checklist_acknowledged: true,
    p_checklist_fingerprint: (await reviewMonth()).checklist, p_note: 'Conferência sintética da abertura.',
  })
  const check = async (loss: number, gain: number, closed = true) => {
    const live = await callRpc(db, owner, 'query_bi04_reconciled_months', {
      p_company_id: company, p_from_month: '2026-11-01', p_to_month: '2026-12-01',
    })
    expect(live.error).toBeNull()
    const [november, december] = parseLiveMonths(live.data)!.months
    expect(december?.openingEffects).toBeUndefined()
    const expected = 50000n - BigInt(loss) + BigInt(gain)
    expect(evaluateLiveMonth('2026-11', '2026-11', november, false)).toMatchObject({
      realizedProfit: { value: 50000n }, result: { value: expected },
    })
    const dataset = await callRpc(db, owner, 'query_bi01_operational_dataset', {
      p_company_id: company, p_start_month: '2026-11', p_end_month: '2026-11',
    })
    expect(dataset.error).toBeNull()
    const report = buildOperationalMonthlyAnalytics(normalizeOperationalDatasetPayload(dataset.data), {
      source: 'operational', startMonth: '2026-11', endMonth: '2026-11',
    })
    if (closed) {
      expect(report.competenceSeries[0]).toMatchObject({ resultAfterGeneralExpenses: { value: expected } })
      expect(report.recordSummary.recordProfitCents).toBe(50000n)
    }
    expect((await db.query('select count(*) from public.cash_entries where company_id=$1', [company])).rows[0].count).toBe('0')
    await position(0, 80000 - loss, 30000 - gain, 300000 - loss + gain)
  }
  const initial = await reviewMonth()
  const input = { ...writeOff, p_expected_version: 0, p_idempotency_key: randomUUID(), p_amount_cents: 20001 }
  const loss = await record(input)
  expect(loss.error).toBeNull()
  expect(await record(input)).toEqual(loss)
  expect((await record({ ...input, p_write_off: false })).error?.code).toBe('P0409')
  expect((await record({ p_expected_version: 0 })).error?.code).toBe('P0411')
  expect((await close(initial.evidence_fingerprint)).error?.code).toBe('P0409')
  await check(20001, 0, false)
  const evidence = await reviewMonth()
  expect(evidence.projected_result_after_general_expenses_cents).toBe('29999')
  const confirmed = await close(evidence.evidence_fingerprint)
  expect(confirmed.error).toBeNull()
  expect(confirmed.data).toMatchObject({ result_after_general_expenses_cents: '29999' })
  const rest = await record({ ...writeOff, p_expected_version: 1, p_amount_cents: 59999 })
  expect(rest.error).toBeNull()
  await check(80000, 0)
  expect((await record({ ...writeOff, p_amount_cents: 1 })).error?.message).toBe('opening_balance_exceeded')
  const target = { p_balance_id: payable, p_item_id: item }
  const forgiven = await record({ ...writeOff, ...target, p_amount_cents: 10000, p_reason: 'Dispensa formal' })
  expect(forgiven.error).toBeNull()
  await check(80000, 10000)
  expect((await read('2026-11-19')).balances.map(b => b.remainingCents)).toEqual([80000,10000,20000])
  expect((await read()).balances[1]).toMatchObject({ history: [{ writeOff: true, reason: 'Dispensa formal' }] })
  const reverse = async (id: string, args = {}) => {
    const request = { ...args, p_reversal_of: id, p_amount_cents: null, p_effective_date: null, p_idempotency_key: randomUUID() }
    expect((await record(request)).error?.code).toBe('22023')
    const valid = { ...request, p_reason: 'Correção' }
    const result = await record(valid)
    expect(result.error).toBeNull()
    expect(await record(valid)).toEqual(result)
  }
  await reverse(forgiven.data!.eventId, target)
  const exported = (kind: string) => callRpc<{ items: unknown[] }>(db, owner, 'export_company_financial_entries',
    { p_company_id: company, p_kind: kind })
  expect((await exported('cash')).data?.items).toEqual([])
  expect((await exported('obligations')).data?.items).toContainEqual(expect.objectContaining({
    remaining_amount_cents: 10000, forgiveness: [
      { amount: 10000, date: '2026-11-20', reason: 'Dispensa formal', reversed: false },
      { amount: 10000, date: '2026-11-20', reason: 'Correção', reversed: true },
    ],
  }))
  await reverse(loss.data!.eventId)
  await check(59999, 0)
  await reverse(rest.data!.eventId)
  await check(0, 0)
})

it('D-25 · recusa motivo vazio, datas inválidas, excesso e acesso cruzado', async () => {
  for (const invalid of [{ p_reason: null }, { p_reason: ' \t' }, { p_reason: 'x'.repeat(501) },
    { p_effective_date: REFERENCE }, { p_effective_date: '2026-11-17' }, { p_effective_date: '2099-01-01' },
    { p_amount_cents: 0 }, { p_amount_cents: 80001 }]) {
    expect((await record({ ...writeOff, ...invalid })).error?.code).toBe('22023')
  }
  const outsider = await createOwner(db, 'Outra empresa')
  expect((await record(writeOff, db, outsider.user)).error?.code).toBe('42501')
  for (const user of [outsider.user, null]) {
    expect((await callRpc(db, user, 'query_bi04_reconciled_months', {
      p_company_id: company, p_from_month: '2026-11-01', p_to_month: '2026-12-01',
    })).error?.code).toBe('42501')
  }
  const grants = await db.query(`select proname, has_function_privilege('anon',oid,'EXECUTE') as anon,
    has_function_privilege('service_role',oid,'EXECUTE') as service,
    has_function_privilege('authenticated',oid,'EXECUTE') as member from pg_proc
    where proname in ('record_opening_settlement','query_opening_settlements')`)
  expect(grants.rows).toHaveLength(2)
  for (const row of grants.rows) expect(row).toMatchObject({ anon: false, service: false, member: true })
  expect((await record({ ...writeOff, p_company_id: outsider.company }, db, outsider.user)).error?.code).toBe('22023')
  await position(0, 80000, 30000)
})

it('preserva líquido, prova v4, competência e datas nas baixas e na correção', async () => {
  const report = () => callRpc(db, owner, 'query_company_managerial_result', { p_company_id: company })
  const before = await report()
  expect(before.error).toBeNull()
  await position(0, 80000, 30000)
  const key = randomUUID()
  const first = await record({ p_idempotency_key: key })
  expect(first.error).toBeNull()
  expect(await record({ p_idempotency_key: key })).toEqual(first)
  expect((await record({ p_idempotency_key: key, p_amount_cents: 1 })).error?.code).toBe('P0409')
  await position(20000, 60000, 30000)
  expect((await record({ p_balance_id: payable, p_item_id: item, p_amount_cents: 10000,
    p_effective_date: '2026-11-21' })).error).toBeNull()
  await position(10000, 60000, 20000)
  expect((await record({ p_amount_cents: 60000, p_effective_date: '2026-11-22' })).error).toBeNull()
  await position(70000, 0, 20000)
  for (const [date, net, balances] of [
    [REFERENCE, undefined, [80000,10000,20000]],
    ['2026-11-20', '20000', [60000,10000,20000]],
    ['2026-11-21', '10000', [60000,0,20000]],
    ['2026-11-22', '70000', [0,0,20000]],
  ] as const) {
    const rows = await read(date)
    expect(rows.cashProof.postCutoffLedger?.netCents).toBe(net)
    expect(rows.balances.map(b => b.remainingCents)).toEqual(balances)
  }
  const reverse = { p_amount_cents: null, p_effective_date: null, p_reversal_of: first.data!.eventId }
  expect((await record({ ...reverse, p_reason: ' ' })).error?.code).toBe('22023')
  const correction = { ...reverse, p_reason: 'Duplicidade', p_idempotency_key: randomUUID() }
  const undone = await record(correction)
  expect(undone.error).toBeNull()
  expect(await record(correction)).toEqual(undone)
  expect((await record({ ...reverse, p_reason: 'De novo' })).error?.code).toBe('22023')
  await position(50000, 20000, 20000)
  expect((await read('2026-11-20')).cashProof.postCutoffLedger?.netCents).toBe('0')
  expect(await report()).toEqual(before)
  const cash = await callRpc(db, owner, 'query_company_financial_overview', {
    p_company_id: company, p_origin: 'opening_receipt_reversal',
  })
  expect(cash.data).toMatchObject({ cash_filtered: { by_origin: { opening_receipt_reversal: '20000' } },
    cash_entries: [{ entry_direction: 'outflow', entry_origin: 'opening_receipt_reversal' }] })
  const exported = (kind: string) => callRpc<{ items: unknown[] }>(db, owner, 'export_company_financial_entries',
    { p_company_id: company, p_kind: kind })
  expect((await exported('cash')).data?.items).toHaveLength(4)
  expect((await exported('obligations')).data?.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ obligation_origin: 'opening_payable', status: 'paid', remaining_amount_cents: 0, due_date: null }),
    expect.objectContaining({ status: 'open', remaining_amount_cents: 20000, due_date: '2026-12', is_overdue: null }),
  ]))
  expect((await exported('receivables')).data?.items).toEqual([])
  const receipt = await callRpc(db, owner, 'get_idempotent_command_result', {
    p_company_id: company, p_command_type: 'record_opening_settlement', p_idempotency_key: key,
  })
  expect(receipt.data).toMatchObject([{ command_status: 'completed', response_payload: first.data }])
})

it('recusa valor, data, empresa e detalhe inválidos e impede escrita direta', async () => {
  for (const invalid of [
    { p_amount_cents: 0 }, { p_amount_cents: 80001 }, { p_effective_date: REFERENCE },
    { p_effective_date: '2026-11-17' }, { p_effective_date: '2099-01-01' }, { p_item_id: item },
    { p_balance_id: payable }, { p_balance_id: payable, p_item_id: item, p_amount_cents: 10001 },
  ]) expect((await record(invalid)).error?.code).toBe('22023')
  const outsider = await createOwner(db, 'Outra empresa')
  expect((await record({}, db, outsider.user)).error?.code).toBe('42501')
  expect((await record({ p_company_id: outsider.company }, db, outsider.user)).error?.code).toBe('22023')
  expect((await callRpc(db, outsider.user, 'query_opening_settlements', { p_company_id: company })).error?.code).toBe('42501')
  await position(0, 80000, 30000)
  expect((await record()).error).toBeNull()
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [outsider.user])
  await db.query('set local role authenticated')
  expect((await db.query('select * from public.opening_settlements where company_id=$1', [company])).rowCount).toBe(0)
  await expect(db.query('delete from public.opening_settlements')).rejects.toMatchObject({ code: '42501' })
})

it('uma falha ao lançar no caixa desfaz o evento e libera a chave para nova tentativa', async () => {
  const key = randomUUID()
  await db.query(`create function pg_temp.refuse_cash() returns trigger language plpgsql as
    $$ begin raise exception 'falha de caixa'; end; $$`)
  await db.query(`create trigger refuse_cash before insert on public.cash_entries
    for each row execute function pg_temp.refuse_cash()`)
  expect((await record({ p_idempotency_key: key })).error?.message).toBe('falha de caixa')
  await db.query('drop trigger refuse_cash on public.cash_entries')
  await position(0, 80000, 30000)
  expect((await record({ p_idempotency_key: key })).error).toBeNull()
  await position(20000, 60000, 30000)
  await expect(db.query('update public.opening_settlements set amount_cents=1 where company_id=$1', [company]))
    .rejects.toMatchObject({ code: '42501' })
})

it('preserva os recibos dos comandos anteriores e bloqueia a chegada de uma baixa abandonada', async () => {
  const commands = ['record_financial_settlement', 'confirm_opening', 'confirm_bi01_period_closing']
  if ((await db.query("select to_regclass('public.sale_warranties') as warranty")).rows[0].warranty) {
    commands.push('record_sale_warranty')
  }
  for (const command of commands) {
    const key = randomUUID()
    const args = { p_company_id: company, p_command_type: command, p_idempotency_key: key }
    await db.query(
      `insert into internal.command_executions
        (company_id, command_type, idempotency_key, actor_user_id, request_hash, request_payload, response_payload)
       values ($1, $2, $3, $4, repeat('b',64), '{}', jsonb_build_object('command',$2::text))`,
      [company, command, key, owner],
    )
    expect((await callRpc(db, owner, 'get_idempotent_command_result', args)).data)
      .toMatchObject([{ command_status: 'completed', response_payload: { command } }])
    expect((await callRpc(db, owner, 'abandon_idempotent_command', args)).data)
      .toMatchObject([{ outcome: 'completed', response_payload: { command } }])
  }
  const key = randomUUID()
  expect((await callRpc(db, owner, 'abandon_idempotent_command', {
    p_company_id: company, p_command_type: 'record_opening_settlement', p_idempotency_key: key,
  })).data).toMatchObject([{ outcome: 'abandoned' }])
  expect((await record({ p_idempotency_key: key })).error?.code).toBe('P0410')
  await position(0, 80000, 30000)
})

it.each([false, true])('duas sessões não ultrapassam o saldo com perda concorrente = %s', async (loss) => {
  await db.query('commit')
  await Promise.all([db.query('begin'), other.query('begin')])
  const args = loss ? { p_amount_cents: 50000 } : { p_balance_id: payable, p_item_id: item, p_amount_cents: 6000 }
  expect((await record(args)).error).toBeNull()
  const pid = (await other.query('select pg_backend_pid() as pid')).rows[0].pid
  const competing = record(loss ? { ...args, ...writeOff } : args, other)
  const limit = Date.now() + 5000
  let waiting: boolean
  do {
    await db.query('select pg_sleep(0.02)')
    waiting = (await db.query('select pg_backend_pid() = any(pg_blocking_pids($1)) as waiting', [pid])).rows[0].waiting
  } while (!waiting && Date.now() < limit)
  await db.query('commit')
  expect(waiting).toBe(true)
  expect((await competing).error?.message).toBe('opening_balance_exceeded')
  await db.query('begin')
  if (loss) await position(50000, 30000, 30000)
  else await position(-6000, 80000, 24000)
})
