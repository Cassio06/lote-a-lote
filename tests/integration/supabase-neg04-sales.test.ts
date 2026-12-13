import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { parseMoneyCents } from '../../src/domain/contracts'
import { createSupabaseExchangesService } from '../../src/exchanges/supabaseExchangesService'
import { createSupabaseFinanceService } from '../../src/finance/supabaseFinanceService'
import { createSupabaseInventoryService } from '../../src/inventory/supabaseInventoryService'
import { createSupabaseReservationsService } from '../../src/reservations/supabaseReservationsService'
import { createSupabaseSalesService } from '../../src/sales/supabaseSalesService'

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente para o teste de integração: ${name}`)
  }
  return value
}

function createMemoryStorage() {
  const store = new Map<string, string>()
  return {
    getItem: (key: string): string | null => store.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      store.set(key, value)
    },
    removeItem: (key: string): void => {
      store.delete(key)
    },
  }
}

function createPublicClient(url: string, key: string): SupabaseClient {
  return createClient(url, key, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storage: createMemoryStorage(),
    },
  })
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

function monthDayRelative(isoDate: string, deltaMonths: number, day: number): string {
  const [y, m] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1 + deltaMonths, day))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

const cents = (v: number) => parseMoneyCents(v)

describe('NEG-04 · Ajustes compensatórios, reembolsos por origem, ciclos de revenda, descarte e leitores no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `neg04s-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `neg04s-owner-b-${runSuffix}@exemplo.invalid`
  const password = `SenhaNeg04s!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let ownerAClient: SupabaseClient
  let ownerBClient: SupabaseClient
  let anonClient: SupabaseClient

  let companyAId = ''
  let companyBId = ''
  let ownerAUserId = ''
  let ownerBUserId = ''

  let today = ''
  let lastMonthDay = ''
  let twoMonthsAgoDay = ''
  let nextWeek = ''

  async function createAvailableUnit(
    label: string,
    costCents: number | null,
    directRepairCents = 0,
    entryDate = twoMonthsAgoDay,
  ): Promise<{ itemId: string; version: number; acquisitionId: string; entryDate: string }> {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)
    const acq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `neg04s-acq-${label}-${runSuffix}`,
      acquisitionType: 'single_item',
      title: `Compra ${label}`,
      competenceDate: entryDate,
      contractedAmountCents: costCents === null ? null : cents(costCents),
      allocationMode: costCents === null ? 'unknown_cost' : 'manual',
      items: [
        {
          category: 'GPU',
          title: `Unidade ${label}`,
          condition: 'used',
          allocated_cost_cents: costCents === null ? null : cents(costCents),
          listed_price_cents: cents(120000),
        },
      ],
    })
    if (!acq.ok) throw new Error(`Falha ao criar aquisição ${label}: ${acq.message}`)
    const itemId = acq.data.items[0]!.id
    const insp = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `neg04s-insp-${label}-${runSuffix}`,
      itemId,
      expectedVersion: 1,
      recordKind: directRepairCents > 0 ? 'maintenance_complete' : 'inspection',
      businessDate: shiftIsoDate(entryDate, 1),
      summary: `Preparação ${label}`,
      targetStatus: 'available',
      directCostCents: directRepairCents > 0 ? cents(directRepairCents) : null,
      costDescription: directRepairCents > 0 ? `Reparo técnico ${label}` : null,
    })
    if (!insp.ok) throw new Error(`Falha ao disponibilizar unidade ${label}: ${insp.message}`)
    return { itemId, version: insp.data.version, acquisitionId: acq.data.acquisitionId, entryDate }
  }

  async function itemRow(itemId: string) {
    const r = await pgAdmin.query<{
      operational_status: string
      version: number
      current_cycle_number: number
    }>(
      `select operational_status, version, current_cycle_number from public.inventory_items where id = $1`,
      [itemId],
    )
    return r.rows[0]!
  }

  async function saleRow(saleId: string) {
    const r = await pgAdmin.query<{
      version: number
      cancelled_receivable_cents: string
      adjusted_revenue_total_cents: string
      refunded_amount_total_cents: string
      charge_recovered_total_cents: string
      returned_item_count: number
      direct_receipts_gross_cents: string
      carried_reservation_deposit_cents: string
      charged_amount_cents: string
    }>(
      `select version, cancelled_receivable_cents::text, adjusted_revenue_total_cents::text,
              refunded_amount_total_cents::text, charge_recovered_total_cents::text, returned_item_count,
              direct_receipts_gross_cents::text, carried_reservation_deposit_cents::text, charged_amount_cents::text
         from public.sales where id = $1`,
      [saleId],
    )
    return r.rows[0]!
  }

  async function cashRows(saleId: string) {
    const r = await pgAdmin.query<{
      entry_direction: string
      entry_origin: string
      amount_cents: string
      effective_date: string
    }>(
      `select entry_direction, entry_origin, amount_cents::text, to_char(effective_date, 'YYYY-MM-DD') as effective_date
         from public.cash_entries where origin_sale_id = $1
        order by effective_date, entry_origin, amount_cents`,
      [saleId],
    )
    return r.rows
  }

  async function approveReturnedUnit(itemId: string, label: string, repairCents = 0) {
    const invService = createSupabaseInventoryService(ownerAClient)
    const row = await itemRow(itemId)
    expect(row.operational_status).toBe('returned_for_inspection')
    const res = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `neg04s-eval-${label}-${runSuffix}`,
      itemId,
      expectedVersion: row.version,
      recordKind: repairCents > 0 ? 'maintenance_complete' : 'inspection',
      businessDate: today,
      summary: `Avaliação pós-devolução ${label}`,
      targetStatus: 'available',
      directCostCents: repairCents > 0 ? cents(repairCents) : null,
      costDescription: repairCents > 0 ? `Reparo ciclo ${label}` : null,
      details: { inspection_result: 'approved' },
    })
    if (!res.ok) throw new Error(`Falha ao aprovar unidade devolvida ${label}: ${res.message}`)
    return res.data.version
  }

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    pgAdmin = new PgClient({ connectionString: databaseUrl })
    await pgAdmin.connect()
    const dateRes = await pgAdmin.query<{ today: string }>(
      `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
    )
    today = dateRes.rows[0]!.today
    lastMonthDay = monthDayRelative(today, -1, 10)
    twoMonthsAgoDay = monthDayRelative(today, -2, 3)
    nextWeek = shiftIsoDate(today, 7)

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `NEG-04 Vendas Empresa A ${runSuffix}`,
    })
    companyAId = provA.company.id
    ownerAUserId = provA.userId
    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `NEG-04 Vendas Empresa B ${runSuffix}`,
    })
    companyBId = provB.company.id
    ownerBUserId = provB.userId

    ownerAClient = createPublicClient(supabaseUrl, publishableKey)
    ownerBClient = createPublicClient(supabaseUrl, publishableKey)
    anonClient = createPublicClient(supabaseUrl, publishableKey)
    const signA = await ownerAClient.auth.signInWithPassword({ email: ownerAEmail, password })
    if (signA.error) throw signA.error
    const signB = await ownerBClient.auth.signInWithPassword({ email: ownerBEmail, password })
    if (signB.error) throw signB.error
  }, 60_000)

  afterAll(async () => {
    await pgAdmin.end().catch(() => {})
    for (const uid of [ownerAUserId, ownerBUserId]) {
      if (uid) await adminClient.auth.admin.deleteUser(uid).catch(() => {})
    }
  })

  it('CA-36: sinal anterior + recebimento com taxa, saldo cancelado sem caixa, estorno em outra competência, reembolsos parcelados por origem com teto, recuperação documentada', async () => {
    const salesService = createSupabaseSalesService(ownerAClient)
    const resService = createSupabaseReservationsService(ownerAClient)
    const financeService = createSupabaseFinanceService(ownerAClient)

    const unit = await createAvailableUnit('CA36', 60000, 0)
    const depositDate = monthDayRelative(today, -2, 20)
    const createdRes = await resService.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-res-${runSuffix}`,
      items: [{ itemId: unit.itemId, expectedVersion: unit.version }],
      agreedAmountCents: cents(100000),
      expiresOn: nextWeek,
      customerName: 'Cliente CA-36',
      initialPayment: { amountCents: cents(20000), effectiveDate: depositDate, paymentMethod: 'pix' },
    })
    expect(createdRes.ok).toBe(true)
    if (!createdRes.ok) return
    const eligible = await salesService.getEligibleReservationForSale(companyAId, createdRes.data.reservationId)
    expect(eligible.ok).toBe(true)
    if (!eligible.ok) return

    // Venda na competência do mês anterior: R$ 1.000, sinal R$ 200 reaproveitado, recebimento bruto R$ 300 com taxa R$ 50 retida.
    const sale = await salesService.confirmSale({
      originKind: 'reservation_conversion',
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-sale-${runSuffix}`,
      deliveryDate: lastMonthDay,
      reservationId: createdRes.data.reservationId,
      expectedReservationVersion: 1,
      expectedNetDepositCents: cents(20000),
      items: [{ itemId: unit.itemId, expectedVersion: eligible.data.items[0]!.itemVersion, grossAmountCents: cents(100000) }],
      feeAmountCents: cents(5000),
      feeCounterpartyName: 'Gateway CA-36',
      customerName: 'Cliente CA-36',
      initialReceipt: {
        grossAmountCents: cents(30000),
        effectiveDate: lastMonthDay,
        withheldFeeCents: cents(5000),
        paymentMethod: 'pix',
      },
    })
    expect(sale.ok).toBe(true)
    if (!sale.ok) return
    const saleId = sale.data.saleId
    expect(sale.data.receivableRemainingCents).toBe(cents(50000))
    expect(sale.data.totalCostCents).toBe(cents(60000))
    const cashBefore = await cashRows(saleId)
    expect(cashBefore).toHaveLength(1)
    expect(cashBefore[0]).toMatchObject({ entry_origin: 'sale_receipt', amount_cents: '25000' })

    const detail0 = await salesService.getSaleDetail(companyAId, saleId)
    expect(detail0.ok).toBe(true)
    if (!detail0.ok) return
    const lineId = detail0.data.lines[0]!.id
    const receiptId = detail0.data.receipts[0]!.id
    const carriedId = detail0.data.carriedReservationPayments[0]!.id!
    const feeChargeId = detail0.data.charges.find((c) => c.chargeKind === 'sale_fee')!.id
    expect(detail0.data.lines[0]!.itemCycleNumber).toBe(1)
    expect(detail0.data.carriedReservationPayments[0]!.saleRefundableRemainingCents).toBe(cents(20000))
    expect(detail0.data.receipts[0]!.refundableRemainingCents).toBe(cents(30000))

    // 1) Cancelar o saldo a receber (R$ 500) sem mexer no caixa; competência = data efetiva (mês atual)
    const adjDate = shiftIsoDate(today, -2)
    const cancel = await salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-cancel-${runSuffix}`,
      saleId,
      expectedVersion: 1,
      adjustmentKind: 'receivable_cancellation',
      effectiveDate: adjDate,
      reason: 'Cliente desistiu do saldo',
      lines: [{ saleLineId: lineId, physicalReturn: false, revenueAdjustmentCents: cents(50000) }],
    })
    expect(cancel.ok).toBe(true)
    if (!cancel.ok) return
    expect(cancel.data.cancelledReceivableCents).toBe(cents(50000))
    expect(cancel.data.receivableRemainingCents).toBe(cents(0))
    expect(cancel.data.receivableStatus).toBe('received')
    expect(cancel.data.profitImpactCents).toBe(-50000)
    expect(cancel.data.version).toBe(2)
    expect(await cashRows(saleId)).toEqual(cashBefore) // nenhum caixa novo

    // Receber além do saldo cancelado é recusado (capacidade de receber considera o cancelamento)
    const lateReceipt = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-late-${runSuffix}`,
      saleId,
      expectedVersion: 2,
      grossAmountCents: cents(100),
      effectiveDate: today,
      paymentMethod: 'pix',
    })
    expect(lateReceipt.ok).toBe(false)

    // Cancelar mais que a linha comporta ou além do saldo falha sem resíduo
    const overCancel = await salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-over-${runSuffix}`,
      saleId,
      expectedVersion: 2,
      adjustmentKind: 'receivable_cancellation',
      effectiveDate: adjDate,
      reason: 'Cancelamento acima do saldo',
      lines: [{ saleLineId: lineId, physicalReturn: false, revenueAdjustmentCents: cents(100) }],
    })
    expect(overCancel.ok).toBe(false)
    expect((await saleRow(saleId)).version).toBe(2)

    // 2) Devolução física na competência atual: reintegra custo R$ 600 no mês do estorno; abre ciclo 2
    const itemBefore = await itemRow(unit.itemId)
    expect(itemBefore.operational_status).toBe('sold')
    const returnDate = shiftIsoDate(today, -1)
    const ret = await salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-return-${runSuffix}`,
      saleId,
      expectedVersion: 2,
      adjustmentKind: 'physical_return',
      effectiveDate: returnDate,
      reason: 'Devolução da peça pelo cliente',
      lines: [
        {
          saleLineId: lineId,
          physicalReturn: true,
          expectedItemVersion: itemBefore.version,
          revenueAdjustmentCents: cents(50000),
        },
      ],
    })
    expect(ret.ok).toBe(true)
    if (!ret.ok) return
    expect(ret.data.costCompleteness).toBe('complete')
    expect(ret.data.reintegratedCostCents).toBe(cents(60000))
    expect(ret.data.profitImpactCents).toBe(10000)
    expect(ret.data.cancelledReceivableCents).toBe(cents(0))
    expect(ret.data.returnedItems[0]).toMatchObject({ saleLineId: lineId, previousCycleNumber: 1, openedCycleNumber: 2 })
    const itemAfter = await itemRow(unit.itemId)
    expect(itemAfter).toMatchObject({ operational_status: 'returned_for_inspection', current_cycle_number: 2 })
    // A venda original continua intacta e o custo da venda original foi preservado
    const origLine = await pgAdmin.query<{ total_cost_cents: string; charged_amount_cents: string; item_cycle_number: number }>(
      `select total_cost_cents::text, charged_amount_cents::text, item_cycle_number from public.sale_lines where id = $1`,
      [lineId],
    )
    expect(origLine.rows[0]).toEqual({ total_cost_cents: '60000', charged_amount_cents: '100000', item_cycle_number: 1 })
    expect(await cashRows(saleId)).toEqual(cashBefore)

    // Segunda devolução da mesma linha é recusada (uma devolução física por linha vendida)
    const retAgain = await salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-return2-${runSuffix}`,
      saleId,
      expectedVersion: 3,
      adjustmentKind: 'physical_return',
      effectiveDate: returnDate,
      reason: 'Devolução repetida',
      lines: [{ saleLineId: lineId, physicalReturn: true, expectedItemVersion: itemAfter.version, revenueAdjustmentCents: cents(0) }],
    })
    expect(retAgain.ok).toBe(false)
    if (!retAgain.ok) expect(retAgain.code).toBe('line_already_returned')

    // 3) Reembolsos reais por origem em datas efetivas distintas: recebimento R$ 300 em duas parcelas e sinal R$ 200
    const refund1Date = shiftIsoDate(today, -1)
    const refund2Date = today
    const refundA = await salesService.recordRefund!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-ref-a-${runSuffix}`,
      saleId,
      expectedVersion: 3,
      sourceKind: 'sale_receipt',
      saleReceiptId: receiptId,
      saleAdjustmentId: ret.data.adjustmentId,
      amountCents: cents(10000),
      effectiveDate: refund1Date,
      reason: 'Reembolso parcial do recebimento',
      paymentMethod: 'pix',
    })
    expect(refundA.ok).toBe(true)
    if (!refundA.ok) return
    expect(refundA.data.sourceRefundableRemainingCents).toBe(cents(20000))
    const refundB = await salesService.recordRefund!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-ref-b-${runSuffix}`,
      saleId,
      expectedVersion: 4,
      sourceKind: 'sale_receipt',
      saleReceiptId: receiptId,
      amountCents: cents(20000),
      effectiveDate: refund2Date,
      reason: 'Restante do recebimento',
      paymentMethod: 'pix',
    })
    expect(refundB.ok).toBe(true)
    if (!refundB.ok) return
    expect(refundB.data.sourceRefundableRemainingCents).toBe(cents(0))

    // Teto cumulativo por origem: nenhum centavo além do bruto pago
    const refundOver = await salesService.recordRefund!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-ref-over-${runSuffix}`,
      saleId,
      expectedVersion: 5,
      sourceKind: 'sale_receipt',
      saleReceiptId: receiptId,
      amountCents: cents(1),
      effectiveDate: refund2Date,
      reason: 'Excedente do recebimento',
    })
    expect(refundOver.ok).toBe(false)
    if (!refundOver.ok) expect(refundOver.code).toBe('refund_exceeds_source_cap')

    // Reembolso do sinal reaproveitado referencia o pagamento original da reserva
    const refundDeposit = await salesService.recordRefund!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-ref-dep-${runSuffix}`,
      saleId,
      expectedVersion: 5,
      sourceKind: 'carried_reservation_payment',
      carriedReservationPaymentId: carriedId,
      amountCents: cents(20000),
      effectiveDate: refund2Date,
      reason: 'Devolução do sinal',
      paymentMethod: 'pix',
    })
    expect(refundDeposit.ok).toBe(true)
    if (!refundDeposit.ok) return
    expect(refundDeposit.data.originReservationPaymentId).toBeTruthy()
    expect(refundDeposit.data.saleRefundableRemainingCents).toBe(cents(0))
    const depositOverCap = await salesService.recordRefund!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-ref-dep2-${runSuffix}`,
      saleId,
      expectedVersion: 6,
      sourceKind: 'carried_reservation_payment',
      carriedReservationPaymentId: carriedId,
      amountCents: cents(1),
      effectiveDate: refund2Date,
      reason: 'Sinal acima do teto',
    })
    expect(depositOverCap.ok).toBe(false)

    // Caixa: somente saídas efetivas na data real; nenhuma reversão automática de taxa
    const cashAfter = await cashRows(saleId)
    expect(cashAfter).toEqual([
      { entry_direction: 'inflow', entry_origin: 'sale_receipt', amount_cents: '25000', effective_date: lastMonthDay },
      { entry_direction: 'outflow', entry_origin: 'sale_refund', amount_cents: '10000', effective_date: refund1Date },
      { entry_direction: 'outflow', entry_origin: 'sale_refund', amount_cents: '20000', effective_date: refund2Date },
      { entry_direction: 'outflow', entry_origin: 'sale_refund', amount_cents: '20000', effective_date: refund2Date },
    ].sort((a, b) => (a.effective_date + a.entry_origin + a.amount_cents.padStart(10, '0')).localeCompare(b.effective_date + b.entry_origin + b.amount_cents.padStart(10, '0'))))
    const sr = await saleRow(saleId)
    expect(sr.refunded_amount_total_cents).toBe('50000')
    expect(sr.charge_recovered_total_cents).toBe('0')

    // 4) Recuperação de taxa só com registro explícito, dentro do teto da taxa efetiva (R$ 50)
    const recOver = await salesService.recordChargeRecovery!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-rec-over-${runSuffix}`,
      saleId,
      expectedVersion: 6,
      chargeId: feeChargeId,
      amountCents: cents(5001),
      effectiveDate: today,
      reason: 'Crédito acima da taxa',
    })
    expect(recOver.ok).toBe(false)
    if (!recOver.ok) expect(recOver.code).toBe('charge_recovery_exceeds_settled')
    const rec1 = await salesService.recordChargeRecovery!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca36-rec1-${runSuffix}`,
      saleId,
      expectedVersion: 6,
      chargeId: feeChargeId,
      saleAdjustmentId: ret.data.adjustmentId,
      amountCents: cents(3000),
      effectiveDate: today,
      reason: 'Crédito da taxa devolvido pelo gateway',
      creditReference: 'CRED-36-001',
      paymentMethod: 'pix',
    })
    expect(rec1.ok).toBe(true)
    if (!rec1.ok) return
    expect(rec1.data.chargeRecoverableRemainingCents).toBe(cents(2000))

    const detail = await salesService.getSaleDetail(companyAId, saleId)
    expect(detail.ok).toBe(true)
    if (!detail.ok) return
    expect(detail.data.sale).toMatchObject({
      cancelledReceivableCents: cents(50000),
      adjustedRevenueTotalCents: cents(100000),
      effectiveChargedAmountCents: cents(0),
      refundedAmountTotalCents: cents(50000),
      refundableRemainingTotalCents: cents(0),
      chargeRecoveredTotalCents: cents(3000),
      returnedItemCount: 1,
      adjustmentCount: 2,
      refundCount: 3,
      adjustmentStatus: 'full_return',
    })
    // caixa líquido real: 200 (sinal) + 250 (líquido recebido) − 500 (reembolsos) + 30 (recuperação) = −20
    expect(detail.data.sale.netCashEffectCents).toBe(-2000)
    expect(detail.data.adjustments).toHaveLength(2)
    expect(detail.data.refunds).toHaveLength(3)
    expect(detail.data.chargeRecoveries).toHaveLength(1)
    expect(detail.data.lines[0]).toMatchObject({
      returnedInAdjustmentId: ret.data.adjustmentId,
      openedCycleNumber: 2,
      adjustedRevenueTotalCents: cents(100000),
      remainingAdjustableRevenueCents: cents(0),
    })
    const refundedSources = (detail.data.refunds ?? []).map((r) => [r.sourceKind, r.amountCents])
    expect(refundedSources).toEqual(
      expect.arrayContaining([
        ['sale_receipt', cents(10000)],
        ['sale_receipt', cents(20000)],
        ['carried_reservation_payment', cents(20000)],
      ]),
    )

    // Lista de vendas reflete o cancelamento e filtros
    const list = await salesService.listSales(companyAId, { search: 'Cliente CA-36' })
    expect(list.ok).toBe(true)
    if (!list.ok) return
    expect(list.data.items[0]).toMatchObject({
      id: saleId,
      receivableStatus: 'received',
      cancelledReceivableCents: cents(50000),
      refundedAmountTotalCents: cents(50000),
      adjustmentStatus: 'full_return',
    })

    // Relatório gerencial por competência: mês da venda mantém o lucro original, o mês do estorno recebe os ajustes
    const report = await financeService.queryManagerialResult!(companyAId, {
      dateFrom: twoMonthsAgoDay,
      dateTo: today,
    })
    expect(report.ok).toBe(true)
    if (!report.ok) return
    const saleMonth = report.data.byMonth.find(
      (m) => m.competenceYear === Number(lastMonthDay.slice(0, 4)) && m.competenceMonth === Number(lastMonthDay.slice(5, 7)),
    )
    expect(saleMonth).toBeTruthy()
    expect(saleMonth!.salesKnownProfitCents).toBeGreaterThanOrEqual(0n)
    const adjMonth = report.data.byMonth.find(
      (m) => m.competenceYear === Number(today.slice(0, 4)) && m.competenceMonth === Number(today.slice(5, 7)),
    )
    expect(adjMonth).toBeTruthy()
    // Estorno total acumulado: −R$ 400 (−500 do cancelamento + R$ 100 de lucro reintegrado), na competência do estorno.
    const saleAdjustments = report.data.adjustments.filter((a) => a.saleId === saleId)
    expect(saleAdjustments.reduce((acc, a) => acc + (a.profitImpactCents ?? 0), 0)).toBe(-40000)
    expect(report.data.chargeRecoveries.find((r) => r.saleId === saleId)?.amountCents).toBe(cents(3000))
    // Mesmo mês de adjDate e returnDate (ou de hoje) fica separado do mês da venda, sem reescrever o original
    const currentMonthAdj = report.data.adjustments.filter(
      (a) => a.saleId === saleId && a.competenceMonth === Number(today.slice(5, 7)),
    )
    expect(currentMonthAdj.length).toBeGreaterThanOrEqual(1)

    // Caixa geral reflete as saídas de reembolso e a entrada de recuperação sem alterar a venda
    const overview = await financeService.queryOverview(companyAId, {})
    expect(overview.ok).toBe(true)
    if (!overview.ok) return
    expect(BigInt(overview.data.cashFiltered.byOrigin.sale_refund ?? 0)).toBeGreaterThanOrEqual(50000n)
    expect(BigInt(overview.data.cashFiltered.byOrigin.sale_charge_recovery ?? 0)).toBeGreaterThanOrEqual(3000n)
  }, 120_000)

  it('CA-16: kit parcial, corrida da mesma linha, avaliação, reparo, revenda por ciclo, segunda devolução e Trocas sem duplicar', async () => {
    const salesService = createSupabaseSalesService(ownerAClient)
    const exService = createSupabaseExchangesService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)

    const kitA = await createAvailableUnit('CA16-KA', 30000, 0)
    const kitB = await createAvailableUnit('CA16-KB', 20001, 0)
    // Kit: R$ 1.000,01 divididos em 50001 + 50000 (centavos rateados preservados)
    const sale = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg04s-ca16-sale-${runSuffix}`,
      deliveryDate: lastMonthDay,
      items: [
        { itemId: kitA.itemId, expectedVersion: kitA.version, grossAmountCents: cents(50001) },
        { itemId: kitB.itemId, expectedVersion: kitB.version, grossAmountCents: cents(50000) },
      ],
      customerName: 'Cliente CA-16 Kit',
      initialReceipt: { grossAmountCents: cents(100001), effectiveDate: lastMonthDay, paymentMethod: 'pix' },
    })
    expect(sale.ok).toBe(true)
    if (!sale.ok) return
    const saleId = sale.data.saleId
    const detail = await salesService.getSaleDetail(companyAId, saleId)
    expect(detail.ok).toBe(true)
    if (!detail.ok) return
    const lineA = detail.data.lines.find((l) => l.itemId === kitA.itemId)!
    expect(lineA.chargedAmountCents).toBe(cents(50001))
    const vA = (await itemRow(kitA.itemId)).version

    // Duas tentativas concorrentes de devolver a mesma linha: exatamente uma vence
    const attempt = (suffix: string) =>
      salesService.recordAdjustment!({
        companyId: companyAId,
        idempotencyKey: `neg04s-ca16-race-${suffix}-${runSuffix}`,
        saleId,
        expectedVersion: 1,
        adjustmentKind: 'physical_return',
        effectiveDate: shiftIsoDate(today, -3),
        reason: `Corrida ${suffix}`,
        lines: [{ saleLineId: lineA.id, physicalReturn: true, expectedItemVersion: vA, revenueAdjustmentCents: cents(50001) }],
      })
    const [r1, r2] = await Promise.all([attempt('a'), attempt('b')])
    expect([r1.ok, r2.ok].filter(Boolean)).toHaveLength(1)
    const winner = r1.ok ? r1 : r2
    if (!winner.ok) return
    expect(winner.data.returnedItemCount).toBe(1)
    const loser = r1.ok ? r2 : r1
    expect(loser.ok).toBe(false)
    // Só uma saída/devolução, uma linha compensatória e um ciclo aberto
    const adjCount = await pgAdmin.query<{ n: string }>(`select count(*)::text n from public.sale_adjustments where sale_id = $1`, [saleId])
    expect(adjCount.rows[0]!.n).toBe('1')
    const cycles = await pgAdmin.query<{ n: string }>(`select count(*)::text n from public.inventory_item_cycles where item_id = $1`, [kitA.itemId])
    expect(cycles.rows[0]!.n).toBe('1')
    // A outra unidade original e a venda original permanecem
    expect((await itemRow(kitB.itemId)).operational_status).toBe('sold')
    expect((await saleRow(saleId)).adjusted_revenue_total_cents).toBe('50001')

    // Detalhe preserva rateio: linha B ainda ajustável por inteiro
    const d2 = await salesService.getSaleDetail(companyAId, saleId)
    expect(d2.ok).toBe(true)
    if (!d2.ok) return
    expect(d2.data.lines.find((l) => l.itemId === kitB.itemId)).toMatchObject({
      remainingAdjustableRevenueCents: cents(50000),
      chargedAmountCents: cents(50000),
    })
    expect(d2.data.sale.adjustmentStatus).toBe('partial_return')

    // Avaliação + reparo no ciclo 2 e revenda como nova venda do ciclo 2: custo 300 + 40 = 340
    await approveReturnedUnit(kitA.itemId, 'ca16-a', 4000)
    const itemAfterEval = await itemRow(kitA.itemId)
    expect(itemAfterEval.operational_status).toBe('available')
    const resale = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg04s-ca16-resale-${runSuffix}`,
      deliveryDate: today,
      items: [{ itemId: kitA.itemId, expectedVersion: itemAfterEval.version, grossAmountCents: cents(65000) }],
      customerName: 'Cliente CA-16 Revenda',
      initialReceipt: { grossAmountCents: cents(65000), effectiveDate: today, paymentMethod: 'pix' },
    })
    expect(resale.ok).toBe(true)
    if (!resale.ok) return
    expect(resale.data.totalCostCents).toBe(cents(34000))
    expect(resale.data.profitCents).toBe(31000)
    const resaleLines = await pgAdmin.query<{ sale_id: string; item_cycle_number: number; total_cost_cents: string }>(
      `select sale_id, item_cycle_number, total_cost_cents::text from public.sale_lines where item_id = $1 order by item_cycle_number`,
      [kitA.itemId],
    )
    expect(resaleLines.rows).toEqual([
      { sale_id: saleId, item_cycle_number: 1, total_cost_cents: '30000' },
      { sale_id: resale.data.saleId, item_cycle_number: 2, total_cost_cents: '34000' },
    ])
    // Revenda do mesmo ciclo é impossível (constraint por unidade e ciclo)
    const dupConn = new PgClient({ connectionString: databaseUrl })
    await dupConn.connect()
    try {
      await dupConn.query('begin')
      await dupConn.query(`create temp table dup_line on commit drop as select * from public.sale_lines where id = $1`, [lineA.id])
      await dupConn.query(`update dup_line set id = gen_random_uuid(), line_order = 99`)
      const dup = await dupConn
        .query(`insert into public.sale_lines select * from dup_line`)
        .then(() => 'inserted')
        .catch((e: { code?: string }) => e.code ?? 'error')
      expect(dup).toBe('23505')
    } finally {
      await dupConn.query('rollback').catch(() => {})
      await dupConn.end()
    }

    // A segunda devolução da mesma unidade (venda do ciclo 2) abre o ciclo 3 sem apagar o ciclo 2
    const resaleDetail = await salesService.getSaleDetail(companyAId, resale.data.saleId)
    expect(resaleDetail.ok).toBe(true)
    if (!resaleDetail.ok) return
    const resaleLine = resaleDetail.data.lines[0]!
    expect(resaleLine.itemCycleNumber).toBe(2)
    const v2 = (await itemRow(kitA.itemId)).version
    const ret2 = await salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca16-ret2-${runSuffix}`,
      saleId: resale.data.saleId,
      expectedVersion: 1,
      adjustmentKind: 'physical_return',
      effectiveDate: today,
      reason: 'Segunda devolução',
      lines: [{ saleLineId: resaleLine.id, physicalReturn: true, expectedItemVersion: v2, revenueAdjustmentCents: cents(65000) }],
    })
    expect(ret2.ok).toBe(true)
    if (!ret2.ok) return
    expect(ret2.data.reintegratedCostCents).toBe(cents(34000))
    expect(ret2.data.returnedItems[0]!.openedCycleNumber).toBe(3)
    const cyc = await pgAdmin.query<{ cycle_number: number; base_cost_cents: string }>(
      `select cycle_number, base_cost_cents::text from public.inventory_item_cycles where item_id = $1 order by cycle_number`,
      [kitA.itemId],
    )
    expect(cyc.rows).toEqual([
      { cycle_number: 2, base_cost_cents: '30000' },
      { cycle_number: 3, base_cost_cents: '34000' },
    ])
    // A primeira devolução (ciclo 1) não pode ser reaplicada à venda anterior com a unidade já fora do ciclo
    const stale = await salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-ca16-stale-${runSuffix}`,
      saleId,
      expectedVersion: (await saleRow(saleId)).version,
      adjustmentKind: 'physical_return',
      effectiveDate: today,
      reason: 'Devolução obsoleta',
      lines: [{ saleLineId: lineA.id, physicalReturn: true, expectedItemVersion: v2, revenueAdjustmentCents: cents(0) }],
    })
    expect(stale.ok).toBe(false)

    // Leitores de Trocas: linhagem do item com duas vendas não duplica nós, caixa ou lucro
    const lineage = await exService.getItemLineage(companyAId, kitA.itemId)
    expect(lineage.ok).toBe(true)
    if (!lineage.ok) return
    const nodeIds = lineage.data.nodes.map((n) => n.itemId)
    expect(new Set(nodeIds).size).toBe(nodeIds.length)
    const cashIds = lineage.data.cashEvents.map((e) => e.cashEntryId)
    expect(new Set(cashIds).size).toBe(cashIds.length)
    // Lucro acumulado da peça: venda 1 (1 × 50001 − 30000 = 20001), estorno −50001+30000 = −20001, venda 2 +31000, estorno −31000 → 0
    expect(lineage.data.summary.accumulatedRealizedProfitCents).toBe(0n)

    // Estoque: ciclo vigente 3 volta à avaliação; elegibilidade para troca só depois da avaliação aprovada
    const detailInv = await invService.getItemDetail(companyAId, kitA.itemId)
    expect(detailInv.ok).toBe(true)
    const elig = await exService.queryEligibleItems(companyAId, { search: 'CA16-KA' })
    expect(elig.ok).toBe(true)
    if (!elig.ok) return
    expect(elig.data.items.some((i) => i.item.id === kitA.itemId)).toBe(false)
  }, 180_000)

  it('Idempotência, divergência, rollback sem resíduo, reconciliação/abandono e concorrência entre recebimento e cancelamento', async () => {
    const salesService = createSupabaseSalesService(ownerAClient)
    const unit = await createAvailableUnit('IDEM', 40000, 0)
    const sale = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg04s-idem-sale-${runSuffix}`,
      deliveryDate: lastMonthDay,
      items: [{ itemId: unit.itemId, expectedVersion: unit.version, grossAmountCents: cents(80000) }],
      customerName: 'Cliente Idempotência',
      initialReceipt: { grossAmountCents: cents(30000), effectiveDate: lastMonthDay, paymentMethod: 'pix' },
    })
    expect(sale.ok).toBe(true)
    if (!sale.ok) return
    const saleId = sale.data.saleId
    const detail = await salesService.getSaleDetail(companyAId, saleId)
    if (!detail.ok) throw new Error('detalhe indisponível')
    const lineId = detail.data.lines[0]!.id
    const receiptId = detail.data.receipts[0]!.id

    const baseInput = {
      companyId: companyAId,
      idempotencyKey: `neg04s-idem-adj-${runSuffix}`,
      saleId,
      expectedVersion: 1,
      adjustmentKind: 'post_sale_discount' as const,
      effectiveDate: shiftIsoDate(today, -1),
      reason: 'Desconto posterior combinado',
      lines: [{ saleLineId: lineId, physicalReturn: false, revenueAdjustmentCents: cents(10000) }],
    }
    const first = await salesService.recordAdjustment!(baseInput)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.data.replayed).toBe(false)
    expect(first.data.cancelledReceivableCents).toBe(cents(10000))
    const replay = await salesService.recordAdjustment!(baseInput)
    expect(replay.ok).toBe(true)
    if (!replay.ok) return
    expect(replay.data.replayed).toBe(true)
    expect(replay.data.adjustmentId).toBe(first.data.adjustmentId)
    expect((await saleRow(saleId)).version).toBe(2)
    const diverge = await salesService.recordAdjustment!({ ...baseInput, reason: 'Outro motivo diferente' })
    expect(diverge.ok).toBe(false)
    if (!diverge.ok) expect(diverge.code).toBe('idempotency_conflict')

    // Reconciliação e abandono usam os tipos NEG-04 nas funções compartilhadas
    const checked = await salesService.checkAdjustmentCommandResult!(companyAId, 'record_sale_adjustment', baseInput.idempotencyKey)
    expect(checked.ok).toBe(true)
    if (checked.ok) {
      expect(checked.data.status).toBe('completed')
    }
    const notFound = await salesService.checkAdjustmentCommandResult!(companyAId, 'record_sale_refund', `neg04s-never-${runSuffix}`)
    expect(notFound.ok && notFound.data.status).toBe('not_found')
    const abandonedKey = `neg04s-tomb-${runSuffix}`
    const abandoned = await salesService.abandonAdjustmentCommand!(companyAId, 'record_sale_refund', abandonedKey)
    expect(abandoned.ok).toBe(true)
    if (abandoned.ok) expect(abandoned.data.outcome).toBe('abandoned')
    // Tombstone: o mesmo comando atrasado não grava depois do abandono
    const late = await salesService.recordRefund!({
      companyId: companyAId,
      idempotencyKey: abandonedKey,
      saleId,
      expectedVersion: 2,
      sourceKind: 'sale_receipt',
      saleReceiptId: receiptId,
      amountCents: cents(1000),
      effectiveDate: today,
      reason: 'Comando atrasado',
    })
    expect(late.ok).toBe(false)
    const refundsAfter = await pgAdmin.query<{ n: string }>(`select count(*)::text n from public.sale_refunds where sale_id = $1`, [saleId])
    expect(refundsAfter.rows[0]!.n).toBe('0')

    // Rollback: ajuste com segunda linha inexistente não deixa resíduo (nem ciclo, nem evento, nem versão)
    const unitState = await itemRow(unit.itemId)
    const rollback = await salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-idem-rb-${runSuffix}`,
      saleId,
      expectedVersion: 2,
      adjustmentKind: 'physical_return',
      effectiveDate: today,
      reason: 'Rollback esperado',
      lines: [
        { saleLineId: lineId, physicalReturn: true, expectedItemVersion: unitState.version, revenueAdjustmentCents: cents(70000) },
        { saleLineId: '00000000-0000-4000-8000-000000000000', physicalReturn: false, revenueAdjustmentCents: cents(1) },
      ],
    })
    expect(rollback.ok).toBe(false)
    expect(await itemRow(unit.itemId)).toEqual(unitState)
    expect((await saleRow(saleId)).version).toBe(2)
    const rbAdj = await pgAdmin.query<{ n: string }>(`select count(*)::text n from public.sale_adjustments where sale_id = $1`, [saleId])
    expect(rbAdj.rows[0]!.n).toBe('1')

    // Concorrência: recebimento do saldo e cancelamento do saldo na mesma versão — só um vence e o saldo nunca fica negativo
    const receipt = salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg04s-idem-race-rec-${runSuffix}`,
      saleId,
      expectedVersion: 2,
      grossAmountCents: cents(40000),
      effectiveDate: today,
      paymentMethod: 'pix',
    })
    const cancel = salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-idem-race-can-${runSuffix}`,
      saleId,
      expectedVersion: 2,
      adjustmentKind: 'receivable_cancellation',
      effectiveDate: today,
      reason: 'Cancelamento concorrente',
      lines: [{ saleLineId: lineId, physicalReturn: false, revenueAdjustmentCents: cents(40000) }],
    })
    const [rc, cn] = await Promise.all([receipt, cancel])
    expect([rc.ok, cn.ok].filter(Boolean)).toHaveLength(1)
    const sr = await saleRow(saleId)
    expect(
      BigInt(sr.direct_receipts_gross_cents) + BigInt(sr.carried_reservation_deposit_cents) + BigInt(sr.cancelled_receivable_cents) <=
        BigInt(sr.charged_amount_cents),
    ).toBe(true)

    // Imutabilidade: eventos compensatórios não admitem UPDATE/DELETE
    await expect(pgAdmin.query(`update public.sale_adjustments set reason = 'adulterado' where sale_id = $1`, [saleId])).rejects.toThrow()
    await expect(pgAdmin.query(`delete from public.sale_adjustment_lines where sale_id = $1`, [saleId])).rejects.toThrow()
  }, 120_000)

  it('Trocas: unidade de segundo ciclo entra na troca pelo custo do ciclo e a linhagem não duplica nó, caixa nem lucro', async () => {
    const salesService = createSupabaseSalesService(ownerAClient)
    const exService = createSupabaseExchangesService(ownerAClient)

    const unit = await createAvailableUnit('CYC-EX', 50000, 0)
    const sale = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg04s-cycex-sale-${runSuffix}`,
      deliveryDate: lastMonthDay,
      items: [{ itemId: unit.itemId, expectedVersion: unit.version, grossAmountCents: cents(80000) }],
      customerName: 'Cliente Ciclo Troca',
      initialReceipt: { grossAmountCents: cents(80000), effectiveDate: lastMonthDay, paymentMethod: 'pix' },
    })
    expect(sale.ok).toBe(true)
    if (!sale.ok) return
    const detail = await salesService.getSaleDetail(companyAId, sale.data.saleId)
    if (!detail.ok) throw new Error('detalhe indisponível')
    const vBefore = (await itemRow(unit.itemId)).version
    const ret = await salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-cycex-ret-${runSuffix}`,
      saleId: sale.data.saleId,
      expectedVersion: 1,
      adjustmentKind: 'physical_return',
      effectiveDate: shiftIsoDate(today, -4),
      reason: 'Devolução antes da troca',
      lines: [{ saleLineId: detail.data.lines[0]!.id, physicalReturn: true, expectedItemVersion: vBefore, revenueAdjustmentCents: cents(80000) }],
    })
    expect(ret.ok).toBe(true)
    if (!ret.ok) return
    // Versão efetiva informada no recibo é a versão real da unidade após a abertura do ciclo
    const afterReturn = await itemRow(unit.itemId)
    expect(ret.data.returnedItems[0]!.itemVersionAfterReturn).toBe(afterReturn.version)
    expect(afterReturn.version).toBeGreaterThan(vBefore)
    // Enquanto em avaliação, a unidade não aparece como elegível para troca
    const eligBefore = await exService.queryEligibleItems(companyAId, { search: 'CYC-EX' })
    expect(eligBefore.ok).toBe(true)
    if (eligBefore.ok) expect(eligBefore.data.items.some((i) => i.item.id === unit.itemId)).toBe(false)

    // Avaliação aprovada com reparo de R$ 50 no ciclo 2: custo do ciclo = 500 + 50
    const vApproved = await approveReturnedUnit(unit.itemId, 'cycex', 5000)
    const eligAfter = await exService.queryEligibleItems(companyAId, { search: 'CYC-EX' })
    expect(eligAfter.ok).toBe(true)
    if (!eligAfter.ok) return
    const eligible = eligAfter.data.items.filter((i) => i.item.id === unit.itemId)
    expect(eligible).toHaveLength(1)
    expect(eligible[0]!.totalCostCents).toBe(cents(55000))

    const exchangeDate = shiftIsoDate(today, -1)
    const review = await exService.reviewExchange({
      companyId: companyAId,
      exchangeDate,
      allocationMode: 'proportional',
      deliveredItems: [{ itemId: unit.itemId, expectedVersion: vApproved, agreedValueCents: cents(90000) }],
      receivedItems: [
        {
          sku: `CYC-EX-REC-${runSuffix}`,
          category: 'GPU',
          title: 'Peça recebida na troca do ciclo 2',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(90000),
          listedPriceCents: cents(100000),
        },
      ],
      boot: { kind: 'none' },
    })
    expect(review.ok).toBe(true)
    if (!review.ok) return
    expect(review.data.canConfirm).toBe(true)
    expect(review.data.breakdown?.originCostBasisTotalCents).toBe(55000)
    const conf = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg04s-cycex-conf-${runSuffix}`,
      exchangeDate,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [
        { itemId: unit.itemId, expectedVersion: vApproved, expectedOriginCostBasisCents: cents(55000), agreedValueCents: cents(90000) },
      ],
      receivedItems: [
        {
          sku: `CYC-EX-REC-${runSuffix}`,
          category: 'GPU',
          title: 'Peça recebida na troca do ciclo 2',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(90000),
          listedPriceCents: cents(100000),
        },
      ],
      boot: { kind: 'none' },
    })
    expect(conf.ok).toBe(true)
    if (!conf.ok) return
    expect(conf.data.deliveredItems[0]!.originCostBasisCents).toBe(55000)
    expect(conf.data.receivedItems[0]!.carriedCostBasisCents).toBe(55000)
    const receivedId = conf.data.receivedItems[0]!.itemId

    // A linhagem da peça recebida atravessa a troca e o histórico do ciclo anterior sem duplicar nós, caixa ou lucro
    const lineage = await exService.getItemLineage(companyAId, receivedId)
    expect(lineage.ok).toBe(true)
    if (!lineage.ok) return
    const nodeIds = lineage.data.nodes.map((n) => n.itemId)
    expect(new Set(nodeIds).size).toBe(nodeIds.length)
    expect(nodeIds).toEqual(expect.arrayContaining([unit.itemId, receivedId]))
    const cashIds = lineage.data.cashEvents.map((e) => e.cashEntryId)
    expect(new Set(cashIds).size).toBe(cashIds.length)
    // Venda de R$ 800 sobre custo R$ 500 (+R$ 300) estornada por inteiro (−R$ 300): lucro realizado acumulado zero
    expect(lineage.data.summary.accumulatedRealizedProfitCents).toBe(0n)
    // Entrada R$ 800 e reembolso zero: caixa recebido preservado uma única vez
    expect(lineage.data.summary.totalSaleCashCollectedCents).toBe(80000n)
    expect(lineage.data.summary.cumulativeDirectCostsCents).toBe(5000n)
    const exDetail = await exService.getExchangeDetail(companyAId, conf.data.exchangeId)
    expect(exDetail.ok).toBe(true)
    const list = await exService.listExchanges(companyAId, {})
    expect(list.ok).toBe(true)
  }, 120_000)

  it('Concorrência entre reembolso e devolução na mesma versão, e reconciliação de reembolso e recuperação concluídos', async () => {
    const salesService = createSupabaseSalesService(ownerAClient)
    const unit = await createAvailableUnit('RACE2', 30000, 0)
    const sale = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg04s-race2-sale-${runSuffix}`,
      deliveryDate: lastMonthDay,
      items: [{ itemId: unit.itemId, expectedVersion: unit.version, grossAmountCents: cents(60000) }],
      feeAmountCents: cents(2000),
      feeCounterpartyName: 'Gateway Race',
      customerName: 'Cliente Race2',
      initialReceipt: { grossAmountCents: cents(60000), effectiveDate: lastMonthDay, withheldFeeCents: cents(2000), paymentMethod: 'pix' },
    })
    expect(sale.ok).toBe(true)
    if (!sale.ok) return
    const saleId = sale.data.saleId
    const detail = await salesService.getSaleDetail(companyAId, saleId)
    if (!detail.ok) throw new Error('detalhe indisponível')
    const lineId = detail.data.lines[0]!.id
    const receiptId = detail.data.receipts[0]!.id
    const feeChargeId = detail.data.charges.find((c) => c.chargeKind === 'sale_fee')!.id
    const itemVersion = (await itemRow(unit.itemId)).version

    const refund = salesService.recordRefund!({
      companyId: companyAId,
      idempotencyKey: `neg04s-race2-ref-${runSuffix}`,
      saleId,
      expectedVersion: 1,
      sourceKind: 'sale_receipt',
      saleReceiptId: receiptId,
      amountCents: cents(60000),
      effectiveDate: today,
      reason: 'Reembolso concorrente',
      paymentMethod: 'pix',
    })
    const ret = salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-race2-ret-${runSuffix}`,
      saleId,
      expectedVersion: 1,
      adjustmentKind: 'physical_return',
      effectiveDate: today,
      reason: 'Devolução concorrente',
      lines: [{ saleLineId: lineId, physicalReturn: true, expectedItemVersion: itemVersion, revenueAdjustmentCents: cents(60000) }],
    })
    const [rf, rt] = await Promise.all([refund, ret])
    expect([rf.ok, rt.ok].filter(Boolean)).toHaveLength(1)
    const loser = rf.ok ? rt : rf
    expect(loser.ok).toBe(false)
    if (!loser.ok) expect(loser.code).toBe('version_conflict')

    // O perdedor refaz com a versão atual e termina consistente (um reembolso, uma devolução, um ciclo)
    const cur = (await saleRow(saleId)).version
    if (rf.ok) {
      const retry = await salesService.recordAdjustment!({
        companyId: companyAId,
        idempotencyKey: `neg04s-race2-ret-b-${runSuffix}`,
        saleId,
        expectedVersion: cur,
        adjustmentKind: 'physical_return',
        effectiveDate: today,
        reason: 'Devolução após reembolso',
        lines: [{ saleLineId: lineId, physicalReturn: true, expectedItemVersion: itemVersion, revenueAdjustmentCents: cents(60000) }],
      })
      expect(retry.ok).toBe(true)
    } else {
      const retry = await salesService.recordRefund!({
        companyId: companyAId,
        idempotencyKey: `neg04s-race2-ref-b-${runSuffix}`,
        saleId,
        expectedVersion: cur,
        sourceKind: 'sale_receipt',
        saleReceiptId: receiptId,
        amountCents: cents(60000),
        effectiveDate: today,
        reason: 'Reembolso após devolução',
        paymentMethod: 'pix',
      })
      expect(retry.ok).toBe(true)
    }
    const sr = await saleRow(saleId)
    expect(sr.refunded_amount_total_cents).toBe('60000')
    expect(sr.returned_item_count).toBe(1)
    expect((await itemRow(unit.itemId)).current_cycle_number).toBe(2)
    const refundCash = (await cashRows(saleId)).filter((c) => c.entry_origin === 'sale_refund')
    expect(refundCash).toEqual([{ entry_direction: 'outflow', entry_origin: 'sale_refund', amount_cents: '60000', effective_date: today }])

    // Recuperação documentada parcial + reconciliação completa dos três tipos de comando
    const recoveryKey = `neg04s-race2-rec-${runSuffix}`
    const rec = await salesService.recordChargeRecovery!({
      companyId: companyAId,
      idempotencyKey: recoveryKey,
      saleId,
      expectedVersion: sr.version,
      chargeId: feeChargeId,
      amountCents: cents(2000),
      effectiveDate: today,
      reason: 'Crédito integral da taxa',
      creditReference: 'CRED-RACE2',
    })
    expect(rec.ok).toBe(true)
    const checkedRec = await salesService.checkAdjustmentCommandResult!(companyAId, 'record_sale_charge_recovery', recoveryKey)
    expect(checkedRec.ok).toBe(true)
    if (checkedRec.ok && checkedRec.data.status === 'completed') {
      expect(checkedRec.data.commandType).toBe('record_sale_charge_recovery')
    } else {
      throw new Error('reconciliação da recuperação deveria estar concluída')
    }
    const abandonCompleted = await salesService.abandonAdjustmentCommand!(companyAId, 'record_sale_charge_recovery', recoveryKey)
    expect(abandonCompleted.ok).toBe(true)
    if (abandonCompleted.ok) expect(abandonCompleted.data.outcome).toBe('completed')
    const checkedRefund = await salesService.checkAdjustmentCommandResult!(
      companyAId,
      'record_sale_refund',
      rf.ok ? `neg04s-race2-ref-${runSuffix}` : `neg04s-race2-ref-b-${runSuffix}`,
    )
    expect(checkedRefund.ok).toBe(true)
    if (checkedRefund.ok) expect(checkedRefund.data.status).toBe('completed')
    // Recuperação acima do teto da taxa já recuperada é recusada
    const recAgain = await salesService.recordChargeRecovery!({
      companyId: companyAId,
      idempotencyKey: `neg04s-race2-rec2-${runSuffix}`,
      saleId,
      expectedVersion: (await saleRow(saleId)).version,
      chargeId: feeChargeId,
      amountCents: cents(1),
      effectiveDate: today,
      reason: 'Acima do teto',
    })
    expect(recAgain.ok).toBe(false)
    if (!recAgain.ok) expect(recAgain.code).toBe('charge_recovery_exceeds_settled')
  }, 120_000)

  it('Descarte: perda gerencial separada do caixa, custo desconhecido, reconciliação e abandono de record_inventory_disposal', async () => {
    const salesService = createSupabaseSalesService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)
    const financeService = createSupabaseFinanceService(ownerAClient)

    const known = await createAvailableUnit('DISP-KNOWN', 50000, 0)
    const unknown = await createAvailableUnit('DISP-UNK', null, 0)
    const sale = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg04s-disp-sale-${runSuffix}`,
      deliveryDate: lastMonthDay,
      items: [
        { itemId: known.itemId, expectedVersion: known.version, grossAmountCents: cents(70000) },
        { itemId: unknown.itemId, expectedVersion: unknown.version, grossAmountCents: cents(30000) },
      ],
      customerName: 'Cliente Descarte',
      initialReceipt: { grossAmountCents: cents(100000), effectiveDate: lastMonthDay, paymentMethod: 'pix' },
    })
    expect(sale.ok).toBe(true)
    if (!sale.ok) return
    const detail = await salesService.getSaleDetail(companyAId, sale.data.saleId)
    if (!detail.ok) throw new Error('detalhe indisponível')
    const lineK = detail.data.lines.find((l) => l.itemId === known.itemId)!
    const lineU = detail.data.lines.find((l) => l.itemId === unknown.itemId)!
    const vK = (await itemRow(known.itemId)).version
    const vU = (await itemRow(unknown.itemId)).version
    const ret = await salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-disp-ret-${runSuffix}`,
      saleId: sale.data.saleId,
      expectedVersion: 1,
      adjustmentKind: 'physical_return',
      effectiveDate: shiftIsoDate(today, -2),
      reason: 'Devolução com custo parcialmente desconhecido',
      lines: [
        { saleLineId: lineK.id, physicalReturn: true, expectedItemVersion: vK, revenueAdjustmentCents: cents(70000) },
        { saleLineId: lineU.id, physicalReturn: true, expectedItemVersion: vU, revenueAdjustmentCents: cents(30000) },
      ],
    })
    expect(ret.ok).toBe(true)
    if (!ret.ok) return
    // Custo parcial: não inventa lucro; custo conhecido ≠ desconhecido
    expect(ret.data.costCompleteness).toBe('partial')
    expect(ret.data.reintegratedCostCents).toBeNull()
    expect(ret.data.profitImpactCents).toBeNull()

    const cashBefore = await pgAdmin.query<{ n: string }>(`select count(*)::text n from public.cash_entries where company_id = $1`, [companyAId])
    // Descarte permitido em returned_for_inspection: custo conhecido gera perda; desconhecido, baixa sem valor
    const kRow = await itemRow(known.itemId)
    const disposalKnown = await invService.recordDisposal!({
      companyId: companyAId,
      idempotencyKey: `neg04s-disp-known-${runSuffix}`,
      itemId: known.itemId,
      expectedVersion: kRow.version,
      disposalDate: today,
      reasonCode: 'physical_damage',
    })
    expect(disposalKnown.ok).toBe(true)
    if (!disposalKnown.ok) return
    const uRow = await itemRow(unknown.itemId)
    const disposalUnknown = await invService.recordDisposal!({
      companyId: companyAId,
      idempotencyKey: `neg04s-disp-unk-${runSuffix}`,
      itemId: unknown.itemId,
      expectedVersion: uRow.version,
      disposalDate: today,
      reasonCode: 'irreparable_defect',
    })
    expect(disposalUnknown.ok).toBe(true)
    if (!disposalUnknown.ok) return
    const cashAfter = await pgAdmin.query<{ n: string }>(`select count(*)::text n from public.cash_entries where company_id = $1`, [companyAId])
    expect(cashAfter.rows[0]!.n).toBe(cashBefore.rows[0]!.n)

    // Reconciliação: check devolve o resultado completo e o comando concluído não pode ser abandonado
    const checkDone = await invService.checkDisposal!(companyAId, `neg04s-disp-known-${runSuffix}`)
    expect(checkDone.ok).toBe(true)
    if (checkDone.ok) expect(checkDone.data.status).toBe('completed')
    const abandonDone = await invService.abandonDisposal!(companyAId, `neg04s-disp-known-${runSuffix}`)
    expect(abandonDone.ok).toBe(true)
    if (abandonDone.ok) expect(abandonDone.data.outcome).toBe('completed')
    // Abandono de uma chave sem execução cria tombstone e bloqueia o envio atrasado
    const tombKey = `neg04s-disp-tomb-${runSuffix}`
    const tomb = await invService.abandonDisposal!(companyAId, tombKey)
    expect(tomb.ok).toBe(true)
    if (tomb.ok) expect(tomb.data.outcome).toBe('abandoned')
    const lateDisposal = await invService.recordDisposal!({
      companyId: companyAId,
      idempotencyKey: tombKey,
      itemId: known.itemId,
      expectedVersion: kRow.version,
      disposalDate: today,
      reasonCode: 'physical_damage',
    })
    expect(lateDisposal.ok).toBe(false)

    // Relatório gerencial: perda conhecida na competência do descarte e cobertura parcial
    const report = await financeService.queryManagerialResult!(companyAId, { dateFrom: shiftIsoDate(today, -5), dateTo: today })
    expect(report.ok).toBe(true)
    if (!report.ok) return
    const disposals = report.data.disposals.filter((d) => d.itemId === known.itemId || d.itemId === unknown.itemId)
    expect(disposals).toHaveLength(2)
    expect(disposals.find((d) => d.itemId === known.itemId)).toMatchObject({ costState: 'known', managerialLossCents: cents(50000), cashImpactCents: cents(0) })
    expect(disposals.find((d) => d.itemId === unknown.itemId)).toMatchObject({ costState: 'unknown', managerialLossCents: null, cashImpactCents: cents(0) })
    expect(report.data.summary.disposalLossCoverage).toBe('partial')
    expect(report.data.summary.hasIncompleteCostCoverage).toBe(true)
  }, 120_000)

  it('RLS e escopo por empresa: Empresa B não lê, não ajusta, não reembolsa nem concilia dados da Empresa A', async () => {
    const salesA = createSupabaseSalesService(ownerAClient)
    const salesB = createSupabaseSalesService(ownerBClient)
    const unit = await createAvailableUnit('RLS', 20000, 0)
    const sale = await salesA.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg04s-rls-sale-${runSuffix}`,
      deliveryDate: lastMonthDay,
      items: [{ itemId: unit.itemId, expectedVersion: unit.version, grossAmountCents: cents(50000) }],
      customerName: 'Cliente RLS',
      initialReceipt: { grossAmountCents: cents(50000), effectiveDate: lastMonthDay, paymentMethod: 'pix' },
    })
    expect(sale.ok).toBe(true)
    if (!sale.ok) return
    const detail = await salesA.getSaleDetail(companyAId, sale.data.saleId)
    if (!detail.ok) throw new Error('detalhe indisponível')
    const lineId = detail.data.lines[0]!.id
    const receiptId = detail.data.receipts[0]!.id
    const adj = await salesA.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-rls-adj-${runSuffix}`,
      saleId: sale.data.saleId,
      expectedVersion: 1,
      adjustmentKind: 'post_sale_discount',
      effectiveDate: today,
      reason: 'Desconto RLS',
      lines: [{ saleLineId: lineId, physicalReturn: false, revenueAdjustmentCents: cents(1000) }],
    })
    expect(adj.ok).toBe(true)

    // B tentando operar a venda de A com a própria empresa ou com a de A
    const crossCompany = await salesB.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `neg04s-rls-x1-${runSuffix}`,
      saleId: sale.data.saleId,
      expectedVersion: 2,
      adjustmentKind: 'post_sale_discount',
      effectiveDate: today,
      reason: 'Tentativa cruzada',
      lines: [{ saleLineId: lineId, physicalReturn: false, revenueAdjustmentCents: cents(1000) }],
    })
    expect(crossCompany.ok).toBe(false)
    const ownCompanyForeignSale = await salesB.recordRefund!({
      companyId: companyBId,
      idempotencyKey: `neg04s-rls-x2-${runSuffix}`,
      saleId: sale.data.saleId,
      expectedVersion: 2,
      sourceKind: 'sale_receipt',
      saleReceiptId: receiptId,
      amountCents: cents(1000),
      effectiveDate: today,
      reason: 'Tentativa com venda alheia',
    })
    expect(ownCompanyForeignSale.ok).toBe(false)
    const recoveryForeign = await salesB.recordChargeRecovery!({
      companyId: companyBId,
      idempotencyKey: `neg04s-rls-x3-${runSuffix}`,
      saleId: sale.data.saleId,
      expectedVersion: 2,
      chargeId: '00000000-0000-4000-8000-000000000001',
      amountCents: cents(100),
      effectiveDate: today,
      reason: 'Tentativa de recuperação alheia',
    })
    expect(recoveryForeign.ok).toBe(false)
    expect((await saleRow(sale.data.saleId)).refunded_amount_total_cents).toBe('0')
    expect((await saleRow(sale.data.saleId)).version).toBe(2)

    // Leitura direta das tabelas novas respeita RLS
    for (const table of ['sale_adjustments', 'sale_adjustment_lines', 'sale_refunds', 'sale_charge_recoveries']) {
      const asB = await ownerBClient.from(table).select('id').eq('company_id', companyAId)
      expect(asB.error).toBeNull()
      expect(asB.data).toEqual([])
      const asAnon = await anonClient.from(table).select('id').limit(1)
      expect(asAnon.data ?? []).toEqual([])
      const insertAttempt = await ownerAClient.from(table).insert({ company_id: companyAId } as never)
      expect(insertAttempt.error).not.toBeNull()
    }
    const asA = await ownerAClient.from('sale_adjustments').select('id').eq('sale_id', sale.data.saleId)
    expect(asA.data).toHaveLength(1)

    // RPCs recusadas para anônimo; relatório gerencial isolado
    const anonRpc = await anonClient.rpc('query_company_managerial_result', { p_company_id: companyAId })
    expect(anonRpc.error).not.toBeNull()
    const financeB = createSupabaseFinanceService(ownerBClient)
    const reportB = await financeB.queryManagerialResult!(companyBId)
    expect(reportB.ok).toBe(true)
    if (reportB.ok) {
      expect(reportB.data.adjustments).toEqual([])
      expect(reportB.data.disposals).toEqual([])
    }
    const foreignReport = await financeB.queryManagerialResult!(companyAId)
    expect(foreignReport.ok).toBe(false)
  }, 120_000)
})
