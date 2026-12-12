import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { callRpc, confirmFor, createBatch, createOwner, review, type Harness, type Scope } from './mig03-opening-fixtures'

/**
 * BI-04 · `public.query_bi04_position_components` (migration 20261212190000). Dados 100% sintéticos.
 * A paridade compara a fotografia com os leitores originais (FIN-01, NEG-01/02/04, ALT-01 e a prova
 * de caixa) sobre os mesmos dados. A atomicidade usa conexões separadas e transações confirmadas.
 */

interface Position {
  readonly contractVersion: string
  readonly singleSnapshot: boolean
  readonly companyId: string
  readonly positionDate: string
  readonly businessDate: string
  readonly currentTimezone: string
  readonly opening: { readonly openingId: string; readonly referenceDate: string; readonly reviewVersion: string } | null
  readonly cash: { readonly proof: Record<string, unknown> }
  readonly physicalStock: {
    readonly scope: string
    readonly itemCount: number
    readonly knownCostItemCount: number
    readonly unknownCostItemCount: number
    readonly declaredZeroCostItemCount: number
    readonly knownCostSubtotalCents: string | null
    readonly coverageStatus: string
    readonly countsByStatus: Record<string, number>
  }
  readonly operationalReceivables: { readonly saleCount: number; readonly remainingCents: string; readonly openCount: number }
  readonly saleCharges: { readonly remainingCents: string; readonly pendingSaleCount: number }
  readonly payables: {
    readonly remainingCents: string
    readonly openCount: number
    readonly partiallyPaidCount: number
    readonly overdueCount: number
    readonly overdueRemainingCents: string
    readonly noDueDateOpenCount: number
  }
  readonly refundableReservationDeposits: {
    readonly netReceivedCents: string
    readonly openReservationCount: number
    readonly expiredPendingReservationCount: number
  }
  readonly openingBalances: {
    readonly receivable: { readonly amountState: string; readonly amountCents: string; readonly breakdownItemCount: number } | null
    readonly payable: { readonly amountState: string; readonly amountCents: string; readonly breakdownItemCount: number } | null
    readonly notLinkedToSettlements: boolean
  }
  readonly d23: { readonly approvalPending: boolean; readonly netTotal: unknown }
}

interface FinanceReader {
  readonly obligations_summary: Record<string, string | number>
}
interface SalesReader {
  readonly totals: Record<string, string | number>
}
interface ReservationsReader {
  readonly totals: Record<string, string | number>
}
interface StockReader {
  readonly buckets: {
    readonly all_physical: {
      readonly item_count: number
      readonly counts_by_status: Record<string, number>
      readonly cost: {
        readonly known_item_count: number
        readonly declared_zero_item_count: number
        readonly known_subtotal_cents: string | null
      }
    }
  }
}

const connectionString = process.env.DATABASE_URL?.trim() ?? ''
let client: Client
const extra: Client[] = []
let owner = ''
let company = ''
let otherOwner = ''
let otherCompany = ''
const harness: Harness = { client: undefined as never, owner: () => owner, company: () => company }

beforeAll(async () => {
  if (!connectionString) {
    throw new Error('DATABASE_URL é obrigatória para validar a fotografia da posição BI-04.')
  }
  client = new Client({ connectionString })
  await client.connect()
  ;(harness as { client: Client }).client = client
})

afterAll(async () => {
  for (const other of extra) {
    await other.query('rollback').catch(() => undefined)
    await other.end()
  }
  await client.end()
})

beforeEach(async () => {
  await client.query('begin')
  ;({ user: owner, company } = await createOwner(client, 'Posição sintética A'))
  ;({ user: otherOwner, company: otherCompany } = await createOwner(client, 'Posição sintética B'))
})

afterEach(() => client.query('rollback').catch(() => undefined))

async function businessDateOf(db: Client, companyId: string): Promise<string> {
  const row = await db.query<{ d: string }>(
    `select to_char((now() at time zone coalesce(
       (select c.timezone from public.companies c, pg_timezone_names tz where c.id = $1 and tz.name = c.timezone),
       'America/Sao_Paulo'))::date, 'YYYY-MM-DD') as d`,
    [companyId],
  )
  return row.rows[0]!.d
}

async function position(db: Client, user: string | null, companyId: string, date: string) {
  return callRpc<Position>(db, user, 'query_bi04_position_components', {
    p_company_id: companyId,
    p_position_date: date,
  })
}

async function mustPosition(db: Client, user: string, companyId: string): Promise<Position> {
  const date = await businessDateOf(db, companyId)
  const result = await position(db, user, companyId, date)
  if (result.error) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.data!
}

async function execution(db: Client, scope: Scope): Promise<string> {
  const row = await db.query<{ id: string }>(
    `insert into internal.command_executions (company_id, command_type, idempotency_key, actor_user_id, request_hash, request_payload, response_payload)
     values ($1, 'confirm_sale', $2, $3, $4, '{}', '{}') returning id`,
    [scope.company, randomUUID(), scope.user, 'c'.repeat(64)],
  )
  return row.rows[0]!.id
}

interface ItemSeed {
  readonly status: string
  readonly cost: number | null
}

async function seedStock(db: Client, companyId: string, items: readonly ItemSeed[]): Promise<void> {
  for (const [index, item] of items.entries()) {
    await db.query(
      `insert into public.inventory_items (company_id, sku, category, title, operational_status, allocated_cost_cents, recorded_by_source)
       values ($1, $2, 'GPU', $3, $4, $5, 'system')`,
      [companyId, `POS-${randomUUID()}-${index}`, `Peça ${index}`, item.status, item.cost],
    )
  }
}

interface SaleSeed {
  readonly charged: number
  readonly cancelled?: number
  readonly directGross?: number
  readonly charges?: number
  readonly withheld?: number
}

async function seedSales(db: Client, scope: Scope, sales: readonly SaleSeed[]): Promise<void> {
  for (const sale of sales) {
    const exec = await execution(db, scope)
    await db.query(
      `insert into public.sales (company_id, origin_kind, delivery_date, competence_year, competence_month,
         gross_amount_cents, charged_amount_cents, total_charges_cents, fee_amount_cents, net_revenue_amount_cents, cost_completeness,
         known_cost_item_count, unknown_cost_item_count, recorded_by_source, command_execution_id,
         cancelled_receivable_cents, direct_receipts_gross_cents, direct_receipts_net_cash_cents, charges_withheld_total_cents)
       values ($1, 'direct', '2026-12-01', 2026, 12, $2::bigint, $2::bigint, $3::bigint, $3::bigint, $2::bigint - $3::bigint, 'unknown', 0, 1, 'system', $4, $5, $6::bigint, $6::bigint - $7::bigint, $7)`,
      [scope.company, sale.charged, sale.charges ?? 0, exec, sale.cancelled ?? 0, sale.directGross ?? 0, sale.withheld ?? 0],
    )
  }
}

interface ObligationSeed {
  readonly original: number
  readonly paid?: number
  readonly status: 'open' | 'partially_paid' | 'paid' | 'cancelled'
  readonly due: string | null
}

async function seedObligations(db: Client, scope: Scope, obligations: readonly ObligationSeed[]): Promise<void> {
  for (const obligation of obligations) {
    const exec = await execution(db, scope)
    await db.query(
      `insert into public.financial_obligations (company_id, obligation_origin, description, competence_date,
         original_amount_cents, paid_amount_cents, status, due_date, command_execution_id)
       values ($1, 'general_expense', 'Obrigação sintética', '2026-12-01', $2, $3, $4, $5, $6)`,
      [scope.company, obligation.original, obligation.paid ?? 0, obligation.status, obligation.due, exec],
    )
  }
}

interface ReservationSeed {
  readonly received: number
  readonly refunded?: number
  readonly expiresOn: string
  readonly status?: 'open' | 'cancelled'
}

async function seedReservations(db: Client, scope: Scope, reservations: readonly ReservationSeed[]): Promise<void> {
  for (const reservation of reservations) {
    const exec = await execution(db, scope)
    const cancelled = reservation.status === 'cancelled'
    await db.query(
      `insert into public.reservations (company_id, agreed_amount_cents, expires_on, command_execution_id, status,
         total_received_cents, total_refunded_cents, closed_at, closed_action, closed_reason, closed_by)
       values ($1, 10000000, $2, $3, $4, $5, $6, ${cancelled ? 'now()' : 'null'}, ${cancelled ? "'cancel'" : 'null'},
         ${cancelled ? "'Cancelamento sintético'" : 'null'}, ${cancelled ? '$7::uuid' : 'null'})`,
      cancelled
        ? [scope.company, reservation.expiresOn, exec, 'cancelled', reservation.received, reservation.refunded ?? 0, scope.user]
        : [scope.company, reservation.expiresOn, exec, 'open', reservation.received, reservation.refunded ?? 0],
    )
  }
}

/** Saída de caixa real: obrigação paga + baixa + lançamento, na data informada. */
async function seedCashOutflow(db: Client, scope: Scope, amount: number, date: string): Promise<void> {
  const exec = await execution(db, scope)
  const obligation = await db.query<{ id: string }>(
    `insert into public.financial_obligations (company_id, obligation_origin, description, competence_date,
       original_amount_cents, paid_amount_cents, status, command_execution_id)
     values ($1, 'general_expense', 'Despesa sintética', $2, $3, $3, 'paid', $4) returning id`,
    [scope.company, date, amount, exec],
  )
  const settlement = await db.query<{ id: string }>(
    `insert into public.financial_settlements (company_id, obligation_id, settlement_date, amount_cents, payment_method,
       actor_user_id, actor_source, command_execution_id)
     values ($1, $2, $3, $4, 'pix', $5, 'user', $6) returning id`,
    [scope.company, obligation.rows[0]!.id, date, amount, scope.user, exec],
  )
  await db.query(
    `insert into public.cash_entries (company_id, entry_direction, entry_origin, settlement_id, obligation_id,
       effective_date, amount_cents, description, payment_method, actor_user_id, actor_source, command_execution_id)
     values ($1, 'outflow', 'general_expense', $2, $3, $4, $5, 'Saída sintética', 'pix', $6, 'user', $7)`,
    [scope.company, settlement.rows[0]!.id, obligation.rows[0]!.id, date, amount, scope.user, exec],
  )
}

async function replica(db: Client): Promise<void> {
  await db.query('set local session_replication_role = replica')
}

async function restore(db: Client): Promise<void> {
  await db.query('set local session_replication_role = origin')
}

describe('BI-04 · fotografia da posição · contrato e paridade', () => {
  it('expõe o contrato sem líquido, estimativa ou histórico e com D-23 pendente', async () => {
    const result = await mustPosition(client, owner, company)
    expect(result).toMatchObject({
      contractVersion: 'bi04-position-components.v1',
      singleSnapshot: true,
      companyId: company,
      d23: { approvalPending: true, netTotal: null },
    })
    expect(result.positionDate).toBe(result.businessDate)
    expect(result.opening).toBeNull()
    expect(Object.keys(result)).not.toEqual(expect.arrayContaining(['netPosition', 'netTotal', 'estimate', 'history']))
  })

  it('reproduz os totais dos leitores originais sobre os mesmos dados', async () => {
    const scope = { user: owner, company }
    await replica(client)
    await seedStock(client, company, [
      { status: 'available', cost: 100_000 },
      { status: 'reserved', cost: 0 },
      { status: 'in_maintenance', cost: null },
      { status: 'pending_inspection', cost: 25_050 },
      { status: 'sold', cost: 999_999 },
    ])
    await seedSales(client, scope, [
      { charged: 100_000, directGross: 40_000, charges: 5_000, withheld: 2_000 },
      { charged: 50_000, directGross: 50_000 },
      { charged: 30_000, cancelled: 30_000 },
    ])
    const yesterday = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)
    await seedObligations(client, scope, [
      { original: 1_000_000, status: 'open', due: yesterday },
      { original: 500_000, paid: 200_000, status: 'partially_paid', due: null },
      { original: 70_000, paid: 70_000, status: 'paid', due: null },
      { original: 11_000, status: 'cancelled', due: null },
    ])
    await seedReservations(client, scope, [
      { received: 30_000, refunded: 5_000, expiresOn: '2099-01-01' },
      { received: 10_000, expiresOn: '2020-01-01' },
      { received: 7_000, refunded: 7_000, status: 'cancelled', expiresOn: '2099-01-01' },
    ])
    await seedCashOutflow(client, scope, 12_345, '2026-12-01')
    await restore(client)

    const snapshot = await mustPosition(client, owner, company)
    const date = snapshot.positionDate

    const finance = (await callRpc<FinanceReader>(client, owner, 'query_company_financial_overview', { p_company_id: company })).data!
    const sales = (await callRpc<SalesReader>(client, owner, 'query_company_sales', { p_company_id: company })).data!
    const reservations = (await callRpc<ReservationsReader>(client, owner, 'query_company_reservations', { p_company_id: company })).data!
    const stock = (await callRpc<StockReader>(client, owner, 'query_stock_aging_report', { p_company_id: company })).data!
    const cash = (await callRpc<Record<string, unknown>>(client, owner, 'query_opening_cash_position', { p_company_id: company, p_position_date: date })).data

    expect(snapshot.payables).toMatchObject({
      remainingCents: finance.obligations_summary.total_expected_remaining_cents,
      openCount: finance.obligations_summary.open_count,
      partiallyPaidCount: finance.obligations_summary.partially_paid_count,
      overdueCount: finance.obligations_summary.overdue_count,
      overdueRemainingCents: finance.obligations_summary.overdue_remaining_cents,
      noDueDateOpenCount: finance.obligations_summary.no_due_date_open_count,
    })
    expect(snapshot.payables.remainingCents).toBe('1300000')
    expect(snapshot.operationalReceivables.remainingCents).toBe(sales.totals.receivable_remaining_total_cents)
    expect(snapshot.operationalReceivables.remainingCents).toBe('60000')
    expect(snapshot.operationalReceivables.openCount).toBe(
      Number(sales.totals.open_receivable_count) + Number(sales.totals.partially_received_count),
    )
    expect(snapshot.saleCharges.remainingCents).toBe(sales.totals.charge_remaining_total_cents)
    expect(snapshot.saleCharges.remainingCents).toBe('3000')
    expect(snapshot.saleCharges.pendingSaleCount).toBe(sales.totals.pending_charge_count)
    expect(snapshot.refundableReservationDeposits).toEqual({
      netReceivedCents: reservations.totals.open_net_received_total_cents,
      openReservationCount: reservations.totals.open_count,
      expiredPendingReservationCount: reservations.totals.expired_pending_count,
    })
    expect(snapshot.refundableReservationDeposits.netReceivedCents).toBe('35000')

    const all = stock.buckets.all_physical
    expect(snapshot.physicalStock).toMatchObject({
      scope: 'all_physical',
      itemCount: all.item_count,
      knownCostItemCount: all.cost.known_item_count,
      declaredZeroCostItemCount: all.cost.declared_zero_item_count,
      knownCostSubtotalCents: all.cost.known_subtotal_cents,
      coverageStatus: 'partial',
    })
    expect(snapshot.physicalStock.unknownCostItemCount).toBe(1)
    expect(snapshot.physicalStock.knownCostSubtotalCents).toBe('125050')
    expect(snapshot.physicalStock.countsByStatus).toMatchObject(all.counts_by_status)
    expect(snapshot.cash.proof).toEqual(cash)
  })

  it('distingue custo ausente de custo zero declarado e de estoque vazio', async () => {
    await replica(client)
    expect((await mustPosition(client, owner, company)).physicalStock).toMatchObject({
      itemCount: 0,
      coverageStatus: 'empty',
      knownCostSubtotalCents: '0',
    })

    await seedStock(client, company, [{ status: 'available', cost: 0 }])
    expect((await mustPosition(client, owner, company)).physicalStock).toMatchObject({
      itemCount: 1,
      knownCostItemCount: 1,
      unknownCostItemCount: 0,
      declaredZeroCostItemCount: 1,
      coverageStatus: 'complete',
      knownCostSubtotalCents: '0',
    })

    const { company: absentCompany } = await createOwner(client, 'Custo ausente')
    await replica(client)
    await seedStock(client, absentCompany, [{ status: 'available', cost: null }])
    const absentOwner = (
      await client.query<{ user_id: string }>('select user_id from public.company_memberships where company_id = $1', [absentCompany])
    ).rows[0]!.user_id
    expect((await mustPosition(client, absentOwner, absentCompany)).physicalStock).toMatchObject({
      itemCount: 1,
      knownCostItemCount: 0,
      unknownCostItemCount: 1,
      declaredZeroCostItemCount: 0,
      coverageStatus: 'unavailable',
      knownCostSubtotalCents: null,
    })
  })

  it('liga a abertura confirmada e sinaliza saldos a receber e a pagar sem vínculo de baixas', async () => {
    await createBatch(client, company, owner)
    const confirmed = await confirmFor(harness, review(company))
    expect(confirmed.error).toBeNull()
    const snapshot = await mustPosition(client, owner, company)
    const openingId = (snapshot.cash.proof as { opening: { openingId: string } }).opening.openingId
    expect(snapshot.opening).toMatchObject({ openingId, referenceDate: '2026-11-18' })
    expect(snapshot.openingBalances.receivable).toMatchObject({ amountState: 'declared', amountCents: '80000' })
    expect(snapshot.openingBalances.payable).toMatchObject({ amountState: 'confirmed_zero', amountCents: '0' })
    expect(snapshot.openingBalances.notLinkedToSettlements).toBe(true)
  })

  it('soma o caixa posterior ao corte pela mesma prova de caixa da abertura', async () => {
    const scope = { user: owner, company }
    const confirmed = await confirmFor(harness, review(company))
    expect(confirmed.error).toBeNull()
    await replica(client)
    await seedCashOutflow(client, scope, 4_000, '2026-12-01')
    await restore(client)
    const snapshot = await mustPosition(client, owner, company)
    expect(snapshot.cash.proof).toMatchObject({
      opening: { openingCashBalanceCents: '250000' },
      postCutoffLedger: { outflowsCents: '4000', netCents: '-4000' },
    })
  })
})

describe('BI-04 · fotografia da posição · data de negócio e fuso', () => {
  it('recusa data nula, passada e futura sem devolver valores', async () => {
    const today = await businessDateOf(client, company)
    const shift = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
    for (const date of [shift(-1), shift(1), '2020-01-01']) {
      const result = await position(client, owner, company, date)
      expect(result.data).toBeNull()
      expect(result.error?.code).toBe('22023')
      expect(result.error?.message).toContain('position_date_not_current')
    }
    const missing = await callRpc(client, owner, 'query_bi04_position_components', {
      p_company_id: company,
      p_position_date: null,
    })
    expect(missing.error?.code).toBe('22023')
    expect(missing.error?.message).toContain('position_date_required')
  })

  it('usa a data de negócio do fuso da empresa e recai em America/Sao_Paulo se o fuso for inválido', async () => {
    const dateIn = async (zone: string) =>
      (await client.query<{ d: string }>(`select to_char((now() at time zone $1)::date, 'YYYY-MM-DD') as d`, [zone])).rows[0]!.d
    const east = await dateIn('Pacific/Kiritimati')
    const west = await dateIn('Pacific/Pago_Pago')
    expect(east).not.toBe(west)

    await replica(client)
    await client.query("update public.companies set timezone = 'Pacific/Kiritimati' where id = $1", [company])
    expect((await position(client, owner, company, east)).data?.currentTimezone).toBe('Pacific/Kiritimati')
    expect((await position(client, owner, company, west)).error?.code).toBe('22023')

    await client.query("update public.companies set timezone = 'Pacific/Pago_Pago' where id = $1", [company])
    expect((await position(client, owner, company, west)).data?.positionDate).toBe(west)
    expect((await position(client, owner, company, east)).error?.code).toBe('22023')

    await client.query("update public.companies set timezone = 'Zona/Inexistente' where id = $1", [company])
    const fallback = await position(client, owner, company, await dateIn('America/Sao_Paulo'))
    expect(fallback.data?.currentTimezone).toBe('America/Sao_Paulo')
  })
})

describe('BI-04 · fotografia da posição · acesso', () => {
  it('isola as empresas A e B e recusa anônimo', async () => {
    const dateA = await businessDateOf(client, company)
    const dateB = await businessDateOf(client, otherCompany)
    expect((await position(client, owner, company, dateA)).error).toBeNull()
    expect((await position(client, otherOwner, otherCompany, dateB)).data?.companyId).toBe(otherCompany)
    expect((await position(client, owner, otherCompany, dateB)).error?.code).toBe('42501')
    expect((await position(client, otherOwner, company, dateA)).error?.code).toBe('42501')
    expect((await position(client, null, company, dateA)).error?.code).toBe('42501')
    expect((await position(client, randomUUID(), company, dateA)).error?.code).toBe('42501')
  })

  it('recusa o membro revogado e volta a aceitar quando reativado', async () => {
    const date = await businessDateOf(client, company)
    expect((await position(client, owner, company, date)).error).toBeNull()
    await replica(client)
    await client.query("update public.company_memberships set status = 'revoked' where company_id = $1 and user_id = $2", [company, owner])
    await restore(client)
    expect((await position(client, owner, company, date)).error?.code).toBe('42501')
    await replica(client)
    await client.query("update public.company_memberships set status = 'active' where company_id = $1 and user_id = $2", [company, owner])
    await restore(client)
    expect((await position(client, owner, company, date)).error).toBeNull()
  })

  it('mantém execute só para authenticated', async () => {
    const grants = await client.query<{ grantee: string }>(
      `select grantee from information_schema.routine_privileges
       where routine_schema = 'public' and routine_name = 'query_bi04_position_components' and privilege_type = 'EXECUTE'`,
    )
    const grantees = grants.rows.map((row) => row.grantee)
    expect(grantees).toContain('authenticated')
    expect(grantees).not.toContain('anon')
    expect(grantees).not.toContain('PUBLIC')
    expect(grantees).not.toContain('service_role')
    const meta = await client.query<{ provolatile: string; prosecdef: boolean }>(
      `select provolatile, prosecdef from pg_proc where proname = 'query_bi04_position_components'`,
    )
    expect(meta.rows[0]).toEqual({ provolatile: 's', prosecdef: true })
  })
})

describe('BI-04 · fotografia da posição · atomicidade com gravação concorrente', () => {
  it('lê todos os componentes do mesmo instante enquanto outra conexão grava e confirma', async () => {
    // Dados confirmados em conexões separadas (empresa nova); o banco é efêmero.
    await client.query('rollback')
    const admin = new Client({ connectionString })
    const reader = new Client({ connectionString })
    const writer = new Client({ connectionString })
    for (const connection of [admin, reader, writer]) {
      await connection.connect()
      extra.push(connection)
    }
    const scope = await createOwner(admin, `Atomicidade ${randomUUID()}`)
    await admin.query('begin')
    await admin.query('set local session_replication_role = replica')
    await seedStock(admin, scope.company, [{ status: 'available', cost: 10_000 }])
    await seedSales(admin, scope, [{ charged: 50_000, directGross: 10_000 }])
    await seedObligations(admin, scope, [{ original: 20_000, status: 'open', due: null }])
    await seedReservations(admin, scope, [{ received: 5_000, expiresOn: '2099-01-01' }])
    await admin.query('commit')

    const date = await businessDateOf(admin, scope.company)
    await admin.query('begin')
    const before = await position(admin, scope.user, scope.company, date)
    await admin.query('rollback')
    expect(before.error).toBeNull()

    const [{ rows: [readerBackend] }, { rows: [writerBackend] }] = await Promise.all([
      reader.query<{ pid: number }>('select pg_catalog.pg_backend_pid() as pid'),
      writer.query<{ pid: number }>('select pg_catalog.pg_backend_pid() as pid'),
    ])
    // O escritor trava `sales` (leitores bloqueiam), grava em TODAS as fontes e só então libera.
    await writer.query('begin')
    await writer.query('set local session_replication_role = replica')
    await writer.query('lock table public.sales in access exclusive mode')

    await reader.query('begin')
    const pending = callRpc<Position>(reader, scope.user, 'query_bi04_position_components', {
      p_company_id: scope.company,
      p_position_date: date,
    })
    try {
      await expect.poll(async () => {
        const blocked = await admin.query<{ blockers: number[] }>(
          'select pg_catalog.pg_blocking_pids($1) as blockers', [readerBackend!.pid],
        )
        return blocked.rows[0]!.blockers
      }, { timeout: 5_000 }).toContain(writerBackend!.pid)
      await seedStock(writer, scope.company, [{ status: 'available', cost: 777_000 }])
      await seedSales(writer, scope, [{ charged: 900_000 }])
      await seedObligations(writer, scope, [{ original: 600_000, status: 'open', due: null }])
      await seedReservations(writer, scope, [{ received: 300_000, expiresOn: '2099-01-01' }])
      await writer.query('commit')
    } catch (error) {
      await writer.query('rollback')
      await pending.catch(() => undefined)
      throw error
    }

    const during = await pending
    await reader.query('rollback')
    expect(during.error).toBeNull()
    // Uma fotografia só: nada da gravação concorrente aparece, em nenhuma fonte.
    expect(during.data!.physicalStock).toEqual(before.data!.physicalStock)
    expect(during.data!.operationalReceivables).toEqual(before.data!.operationalReceivables)
    expect(during.data!.payables).toEqual(before.data!.payables)
    expect(during.data!.refundableReservationDeposits).toEqual(before.data!.refundableReservationDeposits)

    // Controle: a gravação foi real e confirmada; uma chamada nova enxerga tudo.
    await admin.query('begin')
    const after = await position(admin, scope.user, scope.company, date)
    await admin.query('rollback')
    expect(after.data!.physicalStock.knownCostSubtotalCents).toBe('787000')
    expect(after.data!.operationalReceivables.remainingCents).toBe('940000')
    expect(after.data!.payables.remainingCents).toBe('620000')
    expect(after.data!.refundableReservationDeposits.netReceivedCents).toBe('305000')
  })
})
