import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import type { CreateAcquisitionInput } from '../../src/acquisitions/types'
import type { Bi03LotPerformance, Bi03PerformanceReport, Bi03Query } from '../../src/analytics'
import { createSupabaseBi03AnalyticsService } from '../../src/analytics/supabaseBi03AnalyticsService'
import { parseMoneyCents, type MoneyCents } from '../../src/domain/contracts'
import { createSupabaseExchangesService } from '../../src/exchanges/supabaseExchangesService'
import { createSupabaseFinanceService } from '../../src/finance/supabaseFinanceService'
import { createSupabaseInventoryService } from '../../src/inventory/supabaseInventoryService'
import { createSupabaseReservationsService } from '../../src/reservations/supabaseReservationsService'
import { createSupabaseSalesService } from '../../src/sales/supabaseSalesService'

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Variável de ambiente obrigatória ausente para o teste de integração: ${name}`)
  return value
}

function createPublicClient(url: string, key: string): SupabaseClient {
  const store = new Map<string, string>()
  return createClient(url, key, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storage: {
        getItem: (item: string): string | null => store.get(item) ?? null,
        setItem: (item: string, value: string): void => {
          store.set(item, value)
        },
        removeItem: (item: string): void => {
          store.delete(item)
        },
      },
    },
  })
}

function shiftIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10)
}

function monthDay(iso: string, deltaMonths: number, day: number): string {
  const [y, m] = iso.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1 + deltaMonths, day)).toISOString().slice(0, 10)
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

const cents = (value: number): MoneyCents => parseMoneyCents(value)

interface Outcome<T> {
  readonly ok: boolean
  readonly data?: T
  readonly message?: string
}

function must<T>(result: Outcome<T>, label: string): T {
  if (!result.ok) throw new Error(`${label}: ${result.message ?? 'falha sem mensagem'}`)
  return result.data as T
}

function known<T>(metric: { readonly status: string; readonly value?: T | null; readonly knownValue?: T }): T | null {
  if (metric.status === 'available') return metric.value ?? null
  return metric.status === 'partial' ? (metric.knownValue ?? null) : null
}

describe('BI-03 · leitor e adaptador no Supabase real (cadeias, parcelamento, kit, custos e isolamento)', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const run = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `bi03-owner-a-${run}@exemplo.invalid`
  const ownerBEmail = `bi03-owner-b-${run}@exemplo.invalid`
  const password = `SenhaBi03!${run}`

  let adminClient: SupabaseClient
  let pg: PgClient
  let clientA: SupabaseClient
  let clientB: SupabaseClient
  let companyA = ''
  let companyB = ''
  const userIds: string[] = []
  let today = ''
  const ago = (days: number) => shiftIso(today, -days)

  const lots = { a: '', b: '', p: '', k1: '', k2: '', z: '', u: '', m: '', f: '', r: '', d: '', v: '' }
  let step = 0
  const key = (label: string) => `bi03-${label}-${(step += 1)}-${run}`

  async function acquire(
    title: string,
    competenceDate: string,
    contracted: number | null,
    costs: readonly (number | null)[],
    extra: Partial<CreateAcquisitionInput> = {},
  ) {
    const created = must(
      await createSupabaseAcquisitionsService(clientA).createAcquisition({
        companyId: companyA,
        idempotencyKey: key('acq'),
        acquisitionType: 'lot',
        title,
        competenceDate,
        contractedAmountCents: contracted === null ? null : cents(contracted),
        allocationMode: 'manual',
        items: costs.map((cost, index) => ({
          category: 'GPU',
          title: `${title} #${index + 1}`,
          condition: 'used' as const,
          allocated_cost_cents: cost === null ? null : cents(cost),
          listed_price_cents: cents(90_000),
        })),
        ...extra,
      }),
      `aquisição ${title}`,
    )
    return { id: created.acquisitionId, itemIds: created.items.map((item) => item.id) }
  }

  async function inspect(itemId: string, businessDate: string, directCost?: number) {
    return must(
      await createSupabaseInventoryService(clientA).recordTechnicalEvent!({
        companyId: companyA,
        idempotencyKey: key('insp'),
        itemId,
        expectedVersion: 1,
        recordKind: 'inspection',
        businessDate,
        summary: 'Triagem sintética',
        targetStatus: 'available',
        details: { inspection_result: 'approved' },
        ...(directCost === undefined ? {} : { directCostCents: cents(directCost), costDescription: 'Teste técnico' }),
      }),
      'triagem',
    )
  }

  /** Obrigação de principal com as baixas informadas. */
  async function supplier(
    acquisitionId: string,
    competenceDate: string,
    amount: number,
    payments: readonly (readonly [string, number])[],
  ) {
    const finance = createSupabaseFinanceService(clientA)
    const obligation = must(
      await finance.createObligation({
        companyId: companyA,
        idempotencyKey: key('obl'),
        obligationOrigin: 'acquisition_supplier',
        description: 'Principal sintético',
        competenceDate,
        originalAmountCents: cents(amount),
        originAcquisitionId: acquisitionId,
      }),
      'obrigação',
    )
    for (const [date, value] of payments) {
      must(
        await finance.recordSettlement({
          companyId: companyA,
          idempotencyKey: key('set'),
          obligationId: obligation.obligationId,
          amountCents: cents(value),
          settlementDate: date,
          paymentMethod: 'pix',
        }),
        'baixa',
      )
    }
  }

  async function sell(
    units: readonly (readonly [string, number, number])[],
    deliveryDate: string,
    options: { readonly receipt?: number; readonly fee?: number } = {},
  ) {
    const gross = units.reduce((sum, [, , value]) => sum + value, 0)
    const receipt = options.receipt ?? gross
    return must(
      await createSupabaseSalesService(clientA).confirmSale({
        originKind: 'direct',
        companyId: companyA,
        idempotencyKey: key('sale'),
        deliveryDate,
        salesChannel: 'direct_local',
        items: units.map(([itemId, expectedVersion, value]) => ({
          itemId,
          expectedVersion,
          grossAmountCents: cents(value),
          ...(options.fee ? { feeAmountCents: cents(options.fee) } : {}),
        })),
        ...(options.fee ? { feeAmountCents: cents(options.fee) } : {}),
        initialReceipt: { grossAmountCents: cents(receipt), effectiveDate: deliveryDate, paymentMethod: 'pix' },
      }),
      'venda',
    )
  }

  async function report(query?: Bi03Query, maxRows?: number): Promise<Bi03PerformanceReport> {
    const service = createSupabaseBi03AnalyticsService(clientA, maxRows === undefined ? {} : { maxRows })
    return must(await service.queryPerformance(companyA, query), 'consulta BI-03')
  }

  function lot(data: Bi03PerformanceReport, id: string): Bi03LotPerformance {
    const found = data.lots.find((candidate) => candidate.acquisitionId === id)
    if (!found) throw new Error(`Lote ausente no relatório: ${id}`)
    return found
  }

  /** Lançamentos da reserva: data efetiva, liberação e valor. */
  const reservationCash = (data: Bi03PerformanceReport, reservationId: string) =>
    data.cashEntries
      .filter((entry) => entry.sourceId === reservationId)
      .map((entry) => [entry.effectiveDate, entry.releaseDate, entry.amountCents] as const)
      .sort((x, y) => x[0].localeCompare(y[0]))

  const monthlyProfit = (target: Bi03LotPerformance) =>
    target.realized.byCompetenceMonth.map((month) => known<bigint>(month.realizedProfit))

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    pg = new PgClient({ connectionString: databaseUrl })
    await pg.connect()
    today = (
      await pg.query<{ today: string }>(
        `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
      )
    ).rows[0]!.today

    const signIn = async (email: string, companyName: string) => {
      const provisioned = await provisionOwner({ supabaseUrl, serviceRoleKey, email, password, companyName })
      userIds.push(provisioned.userId)
      const client = createPublicClient(supabaseUrl, publishableKey)
      const session = await client.auth.signInWithPassword({ email, password })
      if (session.error) throw new Error(`Falha ao autenticar: ${session.error.message}`)
      return { client, companyId: provisioned.company.id }
    }
    ;({ client: clientA, companyId: companyA } = await signIn(ownerAEmail, `BI-03 Empresa A ${run}`))
    ;({ client: clientB, companyId: companyB } = await signIn(ownerBEmail, `BI-03 Empresa B ${run}`))
  }, 120_000)

  afterAll(async () => {
    await pg.end()
    for (const userId of userIds) await adminClient.auth.admin.deleteUser(userId)
  })

  it('CA-09: antes da última revenda há caixa validado, unidade em estoque e lucro só da GPU', async () => {
    const start = monthDay(today, -3, 2)
    const exchangeDate = monthDay(today, -3, 10)
    const chain = await acquire('Cadeia CA-09', start, 150_000, [120_000, 30_000])
    lots.a = chain.id
    for (const id of chain.itemIds) await inspect(id, start)
    await supplier(lots.a, start, 150_000, [[start, 150_000]])
    const exchange = must(
      await createSupabaseExchangesService(clientA).confirmExchange({
        companyId: companyA,
        idempotencyKey: key('exc'),
        exchangeDate,
        allocationMode: 'proportional',
        allocationConfirmedByUser: true,
        deliveredItems: [
          { itemId: chain.itemIds[0]!, expectedVersion: 2, agreedValueCents: cents(200_000) },
          { itemId: chain.itemIds[1]!, expectedVersion: 2, agreedValueCents: cents(35_000) },
        ],
        receivedItems: [
          { sku: `BI03-GPU-${run}`, category: 'GPU', title: 'GPU B', condition: 'like_new', initialOperationalStatus: 'available', agreedValueCents: cents(160_000) },
          { sku: `BI03-PSU-${run}`, category: 'PSU', title: 'Fonte B', condition: 'like_new', initialOperationalStatus: 'available', agreedValueCents: cents(20_000) },
        ],
        boot: { kind: 'received_now', amountCents: cents(55_000), effectiveDate: exchangeDate, paymentMethod: 'pix' },
      }),
      'troca CA-09',
    )
    const [gpu, psu] = exchange.receivedItems
    await sell([[gpu!.itemId, gpu!.version, 170_000]], monthDay(today, -2, 12))

    const data = await report()
    expect(data.datasetCompleteness).toBe('complete')
    expect(data.dataQuality.readGaps).toEqual([])
    const before = lot(data, lots.a)
    expect(before.recovery.netRecoveryCents).toBe(225_000n)
    expect(before.chain.descendantItemIds).toHaveLength(2)
    expect(before.projection.capitalInStockCents).toEqual({ status: 'available', value: 10_556n })
    expect(monthlyProfit(before)).toEqual([85_556n])
    expect(before.lifecycle).toBe('in_progress')

    await sell([[psu!.itemId, psu!.version, 22_500]], monthDay(today, -1, 15))
    const after = lot(await report(), lots.a)
    expect(monthlyProfit(after)).toEqual([85_556n, 11_944n])
    expect(after.realized.accumulatedRealizedProfit).toMatchObject({ status: 'available', value: 97_500n })
    expect(after.recovery.netRecoveryCents).toBe(247_500n)
    expect(after.recovery.firstCoveredDate).toEqual({ status: 'available', value: monthDay(today, -2, 12) })
    expect(after.recovery.paidPrincipal.firstCoveredDate).toEqual({ status: 'available', value: monthDay(today, -2, 12) })
    expect(after.lifecycle).toBe('financially_closed')
  }, 180_000)

  it('CA-51: a volta recupera parte do capital e o lucro nasce só na revenda', async () => {
    const chain = await acquire('Troca CA-51', ago(45), 100_000, [100_000])
    lots.b = chain.id
    await inspect(chain.itemIds[0]!, ago(45))
    await supplier(lots.b, ago(45), 100_000, [[ago(45), 100_000]])
    const exchange = must(
      await createSupabaseExchangesService(clientA).confirmExchange({
        companyId: companyA,
        idempotencyKey: key('exc'),
        exchangeDate: ago(35),
        allocationMode: 'proportional',
        allocationConfirmedByUser: true,
        deliveredItems: [{ itemId: chain.itemIds[0]!, expectedVersion: 2, agreedValueCents: cents(110_000) }],
        receivedItems: [
          { sku: `BI03-C51-${run}`, category: 'GPU', title: 'RTX recebida', condition: 'like_new', initialOperationalStatus: 'available', agreedValueCents: cents(80_000) },
        ],
        boot: { kind: 'received_now', amountCents: cents(30_000), effectiveDate: ago(35), paymentMethod: 'pix' },
      }),
      'troca CA-51',
    )
    const received = exchange.receivedItems[0]!
    await sell([[received.itemId, received.version, 90_000]], ago(20))
    const target = lot(await report(), lots.b)
    expect(target.recovery.netRecoveryCents).toBe(120_000n)
    expect(target.realized.accumulatedRealizedProfit).toMatchObject({ status: 'available', value: 20_000n })
    expect(target.recovery.recoveryDays).toEqual({ status: 'available', value: 25 })
    expect(target.lifecycle).toBe('financially_closed')
  }, 120_000)

  it('parcelamento: a data sobre o principal pago difere da contratada e a parcela ou o reembolso fazem perder cobertura', async () => {
    const chain = await acquire('Parcelado', ago(70), 100_000, [100_000])
    lots.p = chain.id
    await inspect(chain.itemIds[0]!, ago(70))
    await supplier(lots.p, ago(70), 100_000, [
      [ago(60), 40_000],
      [ago(40), 30_000],
    ])
    const sales = createSupabaseSalesService(clientA)
    const sale = await sell([[chain.itemIds[0]!, 2, 110_000]], ago(50), { receipt: 60_000 })
    const second = must(
      await sales.recordReceipt({
        companyId: companyA,
        idempotencyKey: key('rcpt'),
        saleId: sale.saleId,
        expectedVersion: sale.version,
        grossAmountCents: cents(50_000),
        effectiveDate: ago(30),
        paymentMethod: 'pix',
      }),
      'segundo recebimento',
    )
    const detail = must(await sales.getSaleDetail(companyA, sale.saleId), 'detalhe')
    const source = detail.receipts.find((receipt) => receipt.grossAmountCents === 60_000)!
    must(
      await sales.recordRefund!({
        companyId: companyA,
        idempotencyKey: key('refund'),
        saleId: sale.saleId,
        expectedVersion: detail.sale.version,
        sourceKind: 'sale_receipt',
        saleReceiptId: source.id,
        amountCents: cents(20_000),
        effectiveDate: ago(20),
        reason: 'Reembolso sintético',
      }),
      'reembolso',
    )
    expect(second.cashEntryId).not.toBeNull()

    const target = lot(await report(), lots.p)
    expect(target.recovery.paidPrincipal.firstCoveredDate).toEqual({ status: 'available', value: ago(50) })
    expect(target.recovery.firstCoveredDate).toEqual({ status: 'available', value: ago(30) })
    expect(target.recovery.paidPrincipal.coverageHistory.map((entry) => [entry.date, entry.covered])).toEqual([
      [ago(50), true],
      [ago(40), false],
      [ago(30), true],
    ])
    expect(target.recovery.coverageHistory.map((entry) => [entry.date, entry.covered])).toEqual([
      [ago(30), true],
      [ago(20), false],
    ])
    expect(target.recovery.netRecoveryCents).toBe(90_000n)
    expect(target.recovery.principalRemainingCents).toEqual({ status: 'available', value: 30_000n })
    expect(target.financial.pending.map((entry) => entry.kind)).toEqual(['principal_obligation_open'])
  }, 120_000)

  it('kit misto: o caixa comum não é rateado, o lucro segue a linha e as datas devolvem a lacuna', async () => {
    const first = await acquire('Kit um', ago(50), 100_000, [50_000, 50_000])
    const second = await acquire('Kit dois', ago(50), 40_000, [40_000])
    lots.k1 = first.id
    lots.k2 = second.id
    for (const id of [...first.itemIds, ...second.itemIds]) await inspect(id, ago(50))
    await supplier(lots.k1, ago(50), 100_000, [[ago(50), 100_000]])
    await supplier(lots.k2, ago(50), 40_000, [[ago(50), 40_000]])
    await sell([[first.itemIds[0]!, 2, 55_000]], ago(30))
    await sell(
      [
        [first.itemIds[1]!, 2, 60_000],
        [second.itemIds[0]!, 2, 40_000],
      ],
      ago(25),
    )

    const data = await report()
    const one = lot(data, lots.k1)
    const two = lot(data, lots.k2)
    expect(one.recovery.netRecoveryCents).toBe(55_000n)
    expect(two.recovery.netRecoveryCents).toBe(0n)
    expect(one.recovery.unattributedCash.inflowsCents).toBe(100_000n)
    expect(data.dataQuality.unattributedCash.inflowsCents).toBe(100_000n)
    expect(one.realized.accumulatedRealizedProfit).toMatchObject({ status: 'available', value: 15_000n })
    expect(two.realized.accumulatedRealizedProfit).toMatchObject({ status: 'available', value: 0n })
    for (const target of [one, two]) {
      expect(target.recovery.firstCoveredDate).toMatchObject({ reason: 'cash_attribution_incomplete' })
      expect(target.recovery.paidPrincipal.firstCoveredDate).toMatchObject({ reason: 'cash_attribution_incomplete' })
    }
  }, 120_000)

  it('custo zero confirmado mantém o lucro sem ROI; custo ausente não vira zero', async () => {
    const zero = await acquire('Doação', ago(30), 0, [0])
    lots.z = zero.id
    await inspect(zero.itemIds[0]!, ago(30))
    await sell([[zero.itemIds[0]!, 2, 10_000]], ago(15))
    const unknown = await acquire('Sem custo', ago(30), null, [null], { allocationMode: 'unknown_cost' })
    lots.u = unknown.id
    await inspect(unknown.itemIds[0]!, ago(30))
    await sell([[unknown.itemIds[0]!, 2, 20_000]], ago(15))

    const data = await report()
    expect(lot(data, lots.z).realized.accumulatedRealizedProfit).toMatchObject({ status: 'available', value: 10_000n })
    expect(lot(data, lots.z).lifecycle).toBe('financially_closed')
    expect(data.rankings.knownRoi.excluded).toContainEqual({ acquisitionId: lots.z, reason: 'zero_cost_denominator' })
    expect(lot(data, lots.u).unknownCostItemIds).toHaveLength(1)
    expect(lot(data, lots.u).realized.accumulatedRealizedProfit.status).not.toBe('available')
    expect(lot(data, lots.u).recovery.contractedComparableCents).toMatchObject({ reason: 'contracted_amount_missing' })
    expect(lot(data, lots.u).lifecycle).toBe('physically_closed_financially_open')
  }, 120_000)

  it('custo direto e taxa sem quitação seguram o encerramento até a baixa', async () => {
    const chain = await acquire('Compromissos', ago(40), 100_000, [100_000])
    lots.m = chain.id
    const inspection = await inspect(chain.itemIds[0]!, ago(40), 5_000)
    await supplier(lots.m, ago(40), 100_000, [[ago(40), 100_000]])
    const sale = await sell([[chain.itemIds[0]!, 2, 150_000]], ago(20), { fee: 3_000 })

    const open = lot(await report(), lots.m)
    expect(open.financial.pending.map((entry) => [entry.kind, entry.amountCents])).toEqual([
      ['direct_cost_payment_unproven', 5_000n],
      ['sale_charge_open', 3_000n],
    ])
    expect(open.recovery.firstCoveredDate).toMatchObject({ status: 'partial', reason: 'expense_payment_unproven' })

    const finance = createSupabaseFinanceService(clientA)
    must(
      await finance.createObligation({
        companyId: companyA,
        idempotencyKey: key('obl-cost'),
        obligationOrigin: 'direct_item_cost',
        description: 'Teste técnico',
        competenceDate: ago(40),
        originalAmountCents: cents(5_000),
        originCostEntryId: inspection.costEntryId!,
        initialPaymentCents: cents(5_000),
        initialPaymentDate: ago(10),
        paymentMethod: 'pix',
      }),
      'custo direto',
    )
    const sales = createSupabaseSalesService(clientA)
    const detail = must(await sales.getSaleDetail(companyA, sale.saleId), 'detalhe')
    must(
      await sales.recordChargeSettlement({
        companyId: companyA,
        idempotencyKey: key('charge'),
        saleId: sale.saleId,
        expectedVersion: detail.sale.version,
        chargeId: detail.charges[0]!.id,
        amountCents: cents(3_000),
        effectiveDate: ago(10),
        paymentMethod: 'pix',
      }),
      'taxa',
    )

    const closed = lot(await report(), lots.m)
    expect(closed.lifecycle).toBe('financially_closed')
    expect(closed.financial.closedDate).toBe(ago(10))
    expect(closed.recovery.attributableExpensesCents).toBe(8_000n)
    expect(closed.recovery.netRecoveryCents).toBe(142_000n)
    expect(closed.recovery.recoveryDays).toEqual({ status: 'available', value: 20 })
    expect(closed.realized.accumulatedRealizedProfit).toMatchObject({ status: 'available', value: 42_000n })
  }, 120_000)

  it('frete sem obrigação, sinal retido e descarte chegam com o estado correto', async () => {
    const freight = await acquire('Frete avulso', ago(30), 10_000, [12_000], {
      freightMode: 'additional',
      directFreightCents: cents(2_000),
    })
    lots.f = freight.id

    const reserved = await acquire('Reserva retida', ago(30), 5_000, [5_000])
    lots.r = reserved.id
    await inspect(reserved.itemIds[0]!, ago(30))
    await supplier(lots.r, ago(30), 5_000, [[ago(30), 5_000]])
    const reservations = createSupabaseReservationsService(clientA)
    const reservation = must(
      await reservations.createReservation({
        companyId: companyA,
        idempotencyKey: key('res'),
        items: [{ itemId: reserved.itemIds[0]!, expectedVersion: 2 }],
        agreedAmountCents: cents(80_000),
        expiresOn: shiftIso(today, 5),
        initialPayment: { amountCents: cents(10_000), effectiveDate: ago(12), paymentMethod: 'pix' },
      }),
      'reserva',
    )
    expect(lot(await report(), lots.r).recovery.returnableSignals.openReservationCents).toBe(10_000n)
    const refund = must(
      await reservations.recordRefund({
        companyId: companyA,
        idempotencyKey: key('res-refund'),
        reservationId: reservation.reservationId,
        expectedVersion: reservation.version,
        paymentId: reservation.initialPaymentId!,
        amountCents: cents(4_000),
        effectiveDate: ago(8),
      }),
      'devolução do sinal',
    )
    const current = await pg.query<{ version: number }>('select version from public.reservations where id = $1', [
      reservation.reservationId,
    ])
    expect(refund.cashEntryId).toBeTruthy()
    must(
      await reservations.closeReservation({
        companyId: companyA,
        idempotencyKey: key('res-close'),
        reservationId: reservation.reservationId,
        expectedVersion: current.rows[0]!.version,
        action: 'cancel',
        reason: 'Desistência sintética',
        retainedAmountCents: cents(6_000),
        retentionReason: 'Retenção combinada',
      }),
      'encerramento da reserva',
    )

    const discarded = await acquire('Descarte', ago(30), 30_000, [30_000])
    lots.d = discarded.id
    await supplier(lots.d, ago(30), 30_000, [[ago(30), 30_000]])
    must(
      await createSupabaseInventoryService(clientA).recordDisposal!({
        companyId: companyA,
        idempotencyKey: key('disposal'),
        itemId: discarded.itemIds[0]!,
        expectedVersion: 1,
        disposalDate: ago(5),
        reasonCode: 'irreparable_defect',
      }),
      'descarte',
    )

    const data = await report()
    expect(lot(data, lots.f).financial.pending.map((entry) => entry.kind)).toContain('freight_payment_unproven')
    const retained = lot(data, lots.r)
    expect(retained.recovery.netRecoveryCents).toBe(6_000n)
    expect(retained.recovery.returnableSignals).toMatchObject({ openReservationCents: 0n, unresolvedAfterClosureCents: 0n })
    // O sinal de ago(12) já superaria o contratado; só a confirmação da retenção (hoje) o libera.
    for (const basis of [retained.recovery, retained.recovery.paidPrincipal]) {
      expect(basis.firstCoveredDate).toEqual({ status: 'available', value: today })
      expect(basis.recoveryDays).toEqual({ status: 'available', value: 30 })
    }
    expect(retained.recovery.timeline.map((point) => [point.date, point.netRecoveryCents])).toEqual([
      [ago(30), 0n],
      [today, 6_000n],
    ])
    expect(reservationCash(data, reservation.reservationId)).toEqual([
      [ago(12), today, 10_000n],
      [ago(8), today, 4_000n],
    ])
    const lost = lot(data, lots.d)
    expect(lost.realized.accumulatedRealizedProfit).toMatchObject({ status: 'available', value: -30_000n })
    expect(lost.physical.closedDate).toBe(ago(5))
    expect(lost.lifecycle).toBe('financially_closed')
  }, 180_000)

  it('reserva convertida libera o saldo líquido na conversão, sem duplicar o sinal nem encerrar antes dela', async () => {
    const chain = await acquire('Reserva convertida', ago(30), 5_000, [5_000])
    lots.v = chain.id
    await inspect(chain.itemIds[0]!, ago(30))
    await supplier(lots.v, ago(30), 5_000, [[ago(30), 5_000]])
    const reservations = createSupabaseReservationsService(clientA)
    const reservation = must(
      await reservations.createReservation({
        companyId: companyA,
        idempotencyKey: key('res'),
        items: [{ itemId: chain.itemIds[0]!, expectedVersion: 2 }],
        agreedAmountCents: cents(22_000),
        expiresOn: shiftIso(today, 5),
        initialPayment: { amountCents: cents(10_000), effectiveDate: ago(12), paymentMethod: 'pix' },
      }),
      'reserva',
    )
    must(
      await reservations.recordRefund({
        companyId: companyA,
        idempotencyKey: key('res-refund'),
        reservationId: reservation.reservationId,
        expectedVersion: reservation.version,
        paymentId: reservation.initialPaymentId!,
        amountCents: cents(4_000),
        effectiveDate: ago(8),
      }),
      'devolução do sinal',
    )
    const current = await pg.query<{ version: number; item_version: number }>(
      `select r.version, i.version as item_version
         from public.reservations r
         join public.inventory_items i on i.id = $2
        where r.id = $1`,
      [reservation.reservationId, chain.itemIds[0]],
    )
    const sales = createSupabaseSalesService(clientA)
    const sale = must(
      await sales.confirmSale({
        originKind: 'reservation_conversion',
        companyId: companyA,
        idempotencyKey: key('conv'),
        deliveryDate: ago(3),
        salesChannel: 'direct_local',
        reservationId: reservation.reservationId,
        expectedReservationVersion: current.rows[0]!.version,
        expectedNetDepositCents: cents(6_000),
        items: [
          {
            itemId: chain.itemIds[0]!,
            expectedVersion: current.rows[0]!.item_version,
            grossAmountCents: cents(22_000),
          },
        ],
      }),
      'conversão',
    )

    const data = await report()
    const converted = lot(data, lots.v)
    expect(converted.recovery.netRecoveryCents).toBe(6_000n)
    expect(converted.recovery.firstCoveredDate).toEqual({ status: 'available', value: today })
    expect(converted.recovery.paidPrincipal.firstCoveredDate).toEqual({ status: 'available', value: today })
    expect(reservationCash(data, reservation.reservationId)).toEqual([
      [ago(12), today, 10_000n],
      [ago(8), today, 4_000n],
    ])
    expect(converted.calculation.cashEntryIds).toHaveLength(2)
    expect(converted.financial.pending.map((entry) => entry.kind)).toEqual(['receivable_open'])
    expect(converted.financial.closedDate).toBeNull()

    // Entrega e quitação ficam antes da conversão: o encerramento financeiro espera a liberação.
    must(
      await sales.recordReceipt({
        companyId: companyA,
        idempotencyKey: key('rcpt'),
        saleId: sale.saleId,
        expectedVersion: sale.version,
        grossAmountCents: cents(16_000),
        effectiveDate: ago(2),
        paymentMethod: 'pix',
      }),
      'quitação da venda',
    )
    const closed = lot(await report(), lots.v)
    expect(closed.physical.closedDate).toBe(ago(3))
    expect(closed.lifecycle).toBe('financially_closed')
    expect(closed.financial.closedDate).toBe(today)
    expect(closed.closureDays).toEqual({ status: 'available', value: 30 })
    expect(closed.recovery.firstCoveredDate).toEqual({ status: 'available', value: ago(2) })
  }, 120_000)

  it('CA-41: os rankings usam só lotes encerrados e a base de prazo é a contratada', async () => {
    const data = await report()
    expect(data.rankings.realizedProfit.ranked.map((entry) => [entry.acquisitionId, entry.value])).toEqual([
      [lots.a, 97_500n],
      [lots.m, 42_000n],
      [lots.b, 20_000n],
      [lots.v, 17_000n],
      [lots.k1, 15_000n],
      [lots.z, 10_000n],
      [lots.k2, 0n],
      [lots.d, -30_000n],
    ])
    expect(data.rankings.recoveryDays.coverageBasis).toBe('contracted_capital')
    expect(new Set(data.rankings.recoveryDays.ranked.map((entry) => entry.acquisitionId))).toEqual(
      new Set([lots.a, lots.b, lots.m, lots.v]),
    )
    expect(data.rankings.recoveryDays.ranked.find((entry) => entry.acquisitionId === lots.a)?.value).toBe(
      daysBetween(monthDay(today, -3, 2), monthDay(today, -2, 12)),
    )
    expect(data.rankings.realizedProfit.excluded.map((entry) => entry.acquisitionId)).toEqual(
      expect.arrayContaining([lots.p, lots.u, lots.f, lots.r]),
    )

    const scoped = await report({ acquisitionIds: [lots.p] })
    expect(scoped.lots.map((entry) => entry.acquisitionId)).toEqual([lots.p])
    expect(scoped.outOfScopeAcquisitionCount).toBe(data.lots.length - 1)
    expect(lot(scoped, lots.p).recovery).toEqual(lot(data, lots.p).recovery)
  }, 120_000)

  it('isola empresas e recusa sessão sem vínculo ou anônima', async () => {
    const own = must(await createSupabaseBi03AnalyticsService(clientB).queryPerformance(companyB), 'empresa B')
    expect(own.lots).toEqual([])
    expect(own.cashEntries).toEqual([])
    expect(own.datasetCompleteness).toBe('complete')

    const foreign = await createSupabaseBi03AnalyticsService(clientB).queryPerformance(companyA)
    expect(foreign).toMatchObject({ ok: false, code: 'forbidden' })

    const anonymous = createPublicClient(supabaseUrl, publishableKey)
    const raw = await anonymous.rpc('query_bi03_acquisition_dataset', { p_company_id: companyA })
    expect(raw.error).not.toBeNull()
    expect(raw.data).toBeNull()

    const invalid = await clientA.rpc('query_bi03_acquisition_dataset', { p_company_id: companyA, p_max_rows: 20_001 })
    expect(invalid.error?.code).toBe('22023')
  })

  it('coleção truncada vem parcial, com venda inteira, e sem ranking', async () => {
    const data = await report(undefined, 2)
    expect(data.datasetCompleteness).toBe('partial')
    const truncated = data.dataQuality.readGaps.find((gap) => gap.code === 'collection_truncated')
    expect(truncated?.sampleIds).toEqual(expect.arrayContaining(['acquisitions', 'sales', 'cash_entries']))
    expect(data.lots).toHaveLength(2)
    expect(data.rankings.realizedProfit.ranked).toEqual([])
  })

  it('prova de caixa ausente é declarada e rebaixa a leitura', async () => {
    const removed = await pg.query<{ id: string }>(
      `select ce.id from public.cash_entries ce
        where ce.company_id = $1 and ce.sale_receipt_id is not null
        order by ce.id limit 1`,
      [companyA],
    )
    // Somente no banco efêmero: o caixa é append-only e a remoção exige desligar os gatilhos da sessão.
    await pg.query('begin')
    await pg.query("set local session_replication_role = 'replica'")
    await pg.query('delete from public.cash_entries where id = $1', [removed.rows[0]!.id])
    await pg.query('commit')

    const data = await report()
    expect(data.datasetCompleteness).toBe('partial')
    expect(data.dataQuality.readGaps).toEqual([expect.objectContaining({ code: 'sale_receipt_without_cash', count: 1 })])
    expect(data.rankings.realizedProfit.ranked).toEqual([])
  })
})
