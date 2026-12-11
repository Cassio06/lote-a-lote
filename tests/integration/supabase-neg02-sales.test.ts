import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { parseMoneyCents } from '../../src/domain/contracts'
import { computeSaleFinancialBreakdown } from '../../src/domain/sales'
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
    getItem(key: string): string | null {
      return store.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      store.set(key, value)
    },
    removeItem(key: string): void {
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
  const yy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

function monthDayRelative(isoDate: string, deltaMonths: number, day: number): string {
  const [y, m] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1 + deltaMonths, day))
  const yy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

const cents = (v: number) => parseMoneyCents(v)
const signedCents = (v: number) => parseMoneyCents(v, { allowNegative: true })

describe('NEG-02 · Vendas, conversão de reserva, recebíveis, retenção, kit, concorrência e RLS no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `neg02-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `neg02-owner-b-${runSuffix}@exemplo.invalid`
  const revokedEmail = `neg02-revogado-${runSuffix}@exemplo.invalid`
  const unlinkedEmail = `neg02-sem-vinculo-${runSuffix}@exemplo.invalid`
  const password = `SenhaNeg02!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let ownerAClient: SupabaseClient
  let ownerBClient: SupabaseClient
  let revokedClient: SupabaseClient
  let unlinkedClient: SupabaseClient
  let anonClient: SupabaseClient

  let companyAId = ''
  let companyBId = ''
  let ownerAUserId = ''
  let ownerBUserId = ''
  let revokedUserId = ''
  let unlinkedUserId = ''

  let today = ''
  let yesterday = ''
  let nextWeek = ''

  async function createAvailableUnit(
    label: string,
    costCents: number | null,
    directRepairCents = 0,
    acquisitionTitle?: string,
    entryDateOverride?: string,
  ): Promise<{ itemId: string; version: number; acquisitionId: string; entryDate: string }> {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)
    const entryDate = entryDateOverride ?? shiftIsoDate(today, -15)
    const inspectionDate = entryDate > shiftIsoDate(today, -10) ? entryDate : shiftIsoDate(today, -10)

    const acq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `neg02-acq-${label}-${runSuffix}`,
      acquisitionType: 'single_item',
      title: acquisitionTitle ?? `Compra ${label}`,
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
    if (!acq.ok) {
      throw new Error(`Falha ao criar aquisição ${label}: ${acq.message}`)
    }
    const itemId = acq.data.items[0]!.id
    const acquisitionId = acq.data.acquisitionId

    const insp = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `neg02-insp-${label}-${runSuffix}`,
      itemId,
      expectedVersion: 1,
      recordKind: directRepairCents > 0 ? 'maintenance_complete' : 'inspection',
      businessDate: inspectionDate,
      summary: directRepairCents > 0 ? `Reparo pré-venda ${label}` : `Triagem ${label}`,
      targetStatus: 'available',
      directCostCents: directRepairCents > 0 ? cents(directRepairCents) : null,
      costDescription: directRepairCents > 0 ? `Reparo técnico ${label}` : null,
    })
    if (!insp.ok) {
      throw new Error(`Falha ao disponibilizar unidade ${label}: ${insp.message}`)
    }

    return { itemId, version: insp.data.version, acquisitionId, entryDate }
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
    yesterday = shiftIsoDate(today, -1)
    nextWeek = shiftIsoDate(today, 7)

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `NEG-02 Empresa A ${runSuffix}`,
    })
    companyAId = provA.company.id
    ownerAUserId = provA.userId

    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `NEG-02 Empresa B ${runSuffix}`,
    })
    companyBId = provB.company.id
    ownerBUserId = provB.userId

    const revUser = await adminClient.auth.admin.createUser({
      email: revokedEmail,
      password,
      email_confirm: true,
    })
    revokedUserId = revUser.data.user!.id
    await adminClient.from('company_memberships').insert({
      company_id: companyAId,
      user_id: revokedUserId,
      role: 'owner',
      status: 'revoked',
    })

    const unlUser = await adminClient.auth.admin.createUser({
      email: unlinkedEmail,
      password,
      email_confirm: true,
    })
    unlinkedUserId = unlUser.data.user!.id

    ownerAClient = createPublicClient(supabaseUrl, publishableKey)
    ownerBClient = createPublicClient(supabaseUrl, publishableKey)
    revokedClient = createPublicClient(supabaseUrl, publishableKey)
    unlinkedClient = createPublicClient(supabaseUrl, publishableKey)
    anonClient = createPublicClient(supabaseUrl, publishableKey)

    const signA = await ownerAClient.auth.signInWithPassword({ email: ownerAEmail, password })
    if (signA.error) throw signA.error
    const signB = await ownerBClient.auth.signInWithPassword({ email: ownerBEmail, password })
    if (signB.error) throw signB.error
    const signR = await revokedClient.auth.signInWithPassword({ email: revokedEmail, password })
    if (signR.error) throw signR.error
    const signU = await unlinkedClient.auth.signInWithPassword({ email: unlinkedEmail, password })
    if (signU.error) throw signU.error
  }, 60_000)

  afterAll(async () => {
    await pgAdmin.end().catch(() => {})
    for (const uid of [ownerAUserId, ownerBUserId, revokedUserId, unlinkedUserId]) {
      if (uid) {
        await adminClient.auth.admin.deleteUser(uid).catch(() => {})
      }
    }
  })

  it('CA-08: venda R$ 900, taxa R$ 30, custo R$ 600 + reparo R$ 50 -> receita líquida R$ 870 e lucro R$ 220 (taxa retida, separada e isenção por retenção integral)', async () => {
    const salesService = createSupabaseSalesService(ownerAClient)

    // 1) Taxa retida na fonte no recebimento -> entrada líquida única de R$ 870 no caixa
    const unitWithheld = await createAvailableUnit('CA08-RETIDA', 60000, 5000)
    const saleWithheld = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-ca08-withheld-${runSuffix}`,
      deliveryDate: today,
      items: [
        {
          itemId: unitWithheld.itemId,
          expectedVersion: unitWithheld.version,
          grossAmountCents: cents(90000),
        },
      ],
      feeAmountCents: cents(3000),
      feeCounterpartyName: 'OLX Pay',
      customerName: 'Comprador CA-08 Retida',
      salesChannel: 'olx',
      initialReceipt: {
        grossAmountCents: cents(90000),
        effectiveDate: today,
        withheldFeeCents: cents(3000),
        paymentMethod: 'pix',
      },
    })

    expect(saleWithheld.ok).toBe(true)
    if (!saleWithheld.ok) return
    expect(saleWithheld.data.netRevenueAmountCents).toBe(signedCents(87000))
    expect(saleWithheld.data.totalCostCents).toBe(cents(65000))
    expect(saleWithheld.data.profitCents).toBe(signedCents(22000))
    expect(saleWithheld.data.initialReceiptGrossCents).toBe(cents(90000))
    expect(saleWithheld.data.initialReceiptNetCashCents).toBe(cents(87000))
    expect(saleWithheld.data.initialReceiptCashEntryId).toBeTruthy()
    expect(saleWithheld.data.receivableRemainingCents).toBe(cents(0))
    expect(saleWithheld.data.chargesRemainingTotalCents).toBe(cents(0))
    expect(saleWithheld.data.chargeSettlementStatus).toBe('settled')

    // Verifica no banco: exatamente 1 movimento de caixa de +87.000 (sem saída duplicada de 3.000)
    const cashRowsW = await pgAdmin.query<{
      entry_direction: string
      entry_origin: string
      amount_cents: string
    }>(
      `select entry_direction, entry_origin, amount_cents::text from public.cash_entries where origin_sale_id = $1`,
      [saleWithheld.data.saleId],
    )
    expect(cashRowsW.rows).toEqual([
      { entry_direction: 'inflow', entry_origin: 'sale_receipt', amount_cents: '87000' },
    ])

    // Tentativa de liquidar separadamente a taxa já retida -> charge_overpayment
    const detailW = await salesService.getSaleDetail(companyAId, saleWithheld.data.saleId)
    expect(detailW.ok).toBe(true)
    if (!detailW.ok) return
    const feeChargeW = detailW.data.charges.find((c) => c.chargeKind === 'sale_fee')!
    expect(feeChargeW.withheldAmountCents).toBe(cents(3000))
    expect(feeChargeW.remainingAmountCents).toBe(cents(0))

    const dupFeePay = await salesService.recordChargeSettlement({
      companyId: companyAId,
      idempotencyKey: `neg02-ca08-dup-fee-${runSuffix}`,
      saleId: saleWithheld.data.saleId,
      expectedVersion: detailW.data.sale.version,
      chargeId: feeChargeW.id,
      amountCents: cents(100),
      effectiveDate: today,
    })
    expect(dupFeePay.ok).toBe(false)
    if (!dupFeePay.ok) expect(dupFeePay.code).toBe('charge_overpayment')

    // 2) Taxa liquidada em separado (venda ontem, taxa liquidada hoje) -> entrada R$ 900 + saída R$ 30 = efeito líquido R$ 870
    const unitSep = await createAvailableUnit('CA08-SEPARADA', 60000, 5000)
    const saleSep = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-ca08-sep-${runSuffix}`,
      deliveryDate: yesterday,
      items: [
        { itemId: unitSep.itemId, expectedVersion: unitSep.version, grossAmountCents: cents(90000) },
      ],
      feeAmountCents: cents(3000),
      customerName: 'Comprador CA-08 Separada',
      initialReceipt: {
        grossAmountCents: cents(90000),
        effectiveDate: yesterday,
        paymentMethod: 'credit_card',
      },
    })
    expect(saleSep.ok).toBe(true)
    if (!saleSep.ok) return
    expect(saleSep.data.netRevenueAmountCents).toBe(signedCents(87000))
    expect(saleSep.data.profitCents).toBe(signedCents(22000))
    expect(saleSep.data.chargesRemainingTotalCents).toBe(cents(3000))

    const detailSepBefore = await salesService.getSaleDetail(companyAId, saleSep.data.saleId)
    expect(detailSepBefore.ok).toBe(true)
    if (!detailSepBefore.ok) return
    const feeChargeSep = detailSepBefore.data.charges[0]!

    const settleSep = await salesService.recordChargeSettlement({
      companyId: companyAId,
      idempotencyKey: `neg02-ca08-settle-sep-${runSuffix}`,
      saleId: saleSep.data.saleId,
      expectedVersion: detailSepBefore.data.sale.version,
      chargeId: feeChargeSep.id,
      amountCents: cents(3000),
      effectiveDate: today,
      paymentMethod: 'pix',
    })
    expect(settleSep.ok).toBe(true)
    if (!settleSep.ok) return
    expect(settleSep.data.chargeStatus).toBe('settled')
    expect(settleSep.data.saleChargeSettlementStatus).toBe('settled')

    const detailSepAfter = await salesService.getSaleDetail(companyAId, saleSep.data.saleId)
    expect(detailSepAfter.ok).toBe(true)
    if (!detailSepAfter.ok) return
    expect(detailSepAfter.data.sale.totalCashCollectedCents).toBe(cents(90000))
    expect(detailSepAfter.data.sale.chargesPaidSeparatelyTotalCents).toBe(cents(3000))
    expect(detailSepAfter.data.sale.netCashEffectCents).toBe(signedCents(87000))

    // 3) Isenção de lançamento no caixa por retenção integral (recebimento parcial R$ 30 com taxa retida R$ 30 -> líquido R$ 0)
    const unitZeroNet = await createAvailableUnit('CA08-ISENCAO', 50000, 0)
    const saleZeroNet = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-ca08-zeronet-${runSuffix}`,
      deliveryDate: today,
      items: [
        {
          itemId: unitZeroNet.itemId,
          expectedVersion: unitZeroNet.version,
          grossAmountCents: cents(10000),
        },
      ],
      feeAmountCents: cents(3000),
      customerName: 'Comprador Retenção Integral',
    })
    expect(saleZeroNet.ok).toBe(true)
    if (!saleZeroNet.ok) return

    const recZeroNet = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg02-ca08-rec-zeronet-${runSuffix}`,
      saleId: saleZeroNet.data.saleId,
      expectedVersion: 1,
      grossAmountCents: cents(3000),
      withheldFeeCents: cents(3000),
      effectiveDate: today,
    })
    expect(recZeroNet.ok).toBe(true)
    if (!recZeroNet.ok) return
    expect(recZeroNet.data.netCashInflowCents).toBe(cents(0))
    expect(recZeroNet.data.cashEntryId).toBeNull()
    expect(recZeroNet.data.receivableRemainingCents).toBe(cents(7000))
    expect(recZeroNet.data.chargesRemainingTotalCents).toBe(cents(0))

    const cashRowsZero = await pgAdmin.query(
      `select id from public.cash_entries where origin_sale_id = $1`,
      [saleZeroNet.data.saleId],
    )
    expect(cashRowsZero.rows).toHaveLength(0)
  }, 60_000)

  it('CA-06: conversão de reserva vigente conserva recibos/datas originais, cobre devolução parcial, excedente bloqueado, reserva vencida e leitura da convertida', async () => {
    const resService = createSupabaseReservationsService(ownerAClient)
    const salesService = createSupabaseSalesService(ownerAClient)

    // 1) Reserva vigente de R$ 1.500 com sinal de R$ 500 na data anterior -> converte e recebe R$ 1.000
    const unit1 = await createAvailableUnit('CA06-MAIN', 100000, 0)
    const createdRes = await resService.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg02-ca06-res-${runSuffix}`,
      items: [{ itemId: unit1.itemId, expectedVersion: unit1.version }],
      agreedAmountCents: cents(150000),
      expiresOn: nextWeek,
      customerName: 'Cliente CA-06',
      initialPayment: {
        amountCents: cents(50000),
        effectiveDate: shiftIsoDate(today, -3),
        paymentMethod: 'pix',
      },
    })
    expect(createdRes.ok).toBe(true)
    if (!createdRes.ok) return
    const reservationId = createdRes.data.reservationId
    const originalDepositCashId = createdRes.data.initialCashEntryId!

    // Elegibilidade da reserva deve trazê-la como elegível
    const eligList = await salesService.queryEligibleReservations(companyAId, {
      search: 'Cliente CA-06',
    })
    expect(eligList.ok).toBe(true)
    if (!eligList.ok) return
    expect(eligList.data.items.some((r) => r.reservationId === reservationId)).toBe(true)

    const eligDetail = await salesService.getEligibleReservationForSale(companyAId, reservationId)
    expect(eligDetail.ok).toBe(true)
    if (!eligDetail.ok) return
    expect(eligDetail.data.isEligibleForConversion).toBe(true)
    const resItemVer = eligDetail.data.items[0]!.itemVersion

    // Tentativa de converter abaixo do sinal líquido (R$ 400 < R$ 500) -> deposit_exceeds_sale_charged
    const belowDeposit = await salesService.confirmSale({
      originKind: 'reservation_conversion',
      companyId: companyAId,
      idempotencyKey: `neg02-ca06-below-${runSuffix}`,
      deliveryDate: today,
      reservationId,
      expectedReservationVersion: 1,
      expectedNetDepositCents: cents(50000),
      items: [{ itemId: unit1.itemId, expectedVersion: resItemVer, grossAmountCents: cents(40000) }],
    })
    expect(belowDeposit.ok).toBe(false)
    if (!belowDeposit.ok) {
      expect(belowDeposit.code).toBe('deposit_exceeds_sale_charged')
      expect(belowDeposit.currentNetDepositCents).toBe(cents(50000))
    }

    // Conflito de versão na reserva -> version_conflict
    const staleResVer = await salesService.confirmSale({
      originKind: 'reservation_conversion',
      companyId: companyAId,
      idempotencyKey: `neg02-ca06-stalever-${runSuffix}`,
      deliveryDate: today,
      reservationId,
      expectedReservationVersion: 99,
      expectedNetDepositCents: cents(50000),
      items: [{ itemId: unit1.itemId, expectedVersion: resItemVer, grossAmountCents: cents(150000) }],
    })
    expect(staleResVer.ok).toBe(false)
    if (!staleResVer.ok) {
      expect(staleResVer.code).toBe('version_conflict')
      expect(staleResVer.currentReservationVersion).toBe(1)
    }

    // Conversão válida por R$ 1.500 (sem pagamento inicial -> R$ 1.000 a receber e zero novo caixa)
    const conv = await salesService.confirmSale({
      originKind: 'reservation_conversion',
      companyId: companyAId,
      idempotencyKey: `neg02-ca06-conv-${runSuffix}`,
      deliveryDate: today,
      reservationId,
      expectedReservationVersion: 1,
      expectedNetDepositCents: cents(50000),
      items: [{ itemId: unit1.itemId, expectedVersion: resItemVer, grossAmountCents: cents(150000) }],
    })
    expect(conv.ok).toBe(true)
    if (!conv.ok) return
    expect(conv.data.carriedReservationDepositCents).toBe(cents(50000))
    expect(conv.data.carriedReservationPaymentCount).toBe(1)
    expect(conv.data.receivableRemainingCents).toBe(cents(100000))
    expect(conv.data.receivableStatus).toBe('partially_received')

    // Zero novo cash_entries criado para a venda ainda (sinal continua apenas na data original)
    const saleCashBefore = await pgAdmin.query(
      `select id from public.cash_entries where origin_sale_id = $1`,
      [conv.data.saleId],
    )
    expect(saleCashBefore.rows).toHaveLength(0)

    // Segunda conversão da mesma reserva -> reservation_ineligible
    const secondConv = await salesService.confirmSale({
      originKind: 'reservation_conversion',
      companyId: companyAId,
      idempotencyKey: `neg02-ca06-conv2-${runSuffix}`,
      deliveryDate: today,
      reservationId,
      expectedReservationVersion: 2,
      expectedNetDepositCents: cents(50000),
      items: [{ itemId: unit1.itemId, expectedVersion: resItemVer + 1, grossAmountCents: cents(150000) }],
    })
    expect(secondConv.ok).toBe(false)
    if (!secondConv.ok) expect(secondConv.code).toBe('reservation_ineligible')

    // Recebe o saldo restante de R$ 1.000
    const recRest = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg02-ca06-rest-${runSuffix}`,
      saleId: conv.data.saleId,
      expectedVersion: 1,
      grossAmountCents: cents(100000),
      effectiveDate: today,
      paymentMethod: 'pix',
    })
    expect(recRest.ok).toBe(true)
    if (!recRest.ok) return
    expect(recRest.data.receivableRemainingCents).toBe(cents(0))
    expect(recRest.data.receivableStatus).toBe('received')

    // Detalhe da venda conserva recibo original + novo recebimento -> total caixa acumulado R$ 1.500
    const saleDetail = await salesService.getSaleDetail(companyAId, conv.data.saleId)
    expect(saleDetail.ok).toBe(true)
    if (!saleDetail.ok) return
    expect(saleDetail.data.sale.totalCashCollectedCents).toBe(cents(150000))
    expect(saleDetail.data.sale.receivableRemainingCents).toBe(cents(0))
    expect(saleDetail.data.carriedReservationPayments).toHaveLength(1)
    expect(saleDetail.data.carriedReservationPayments[0]).toMatchObject({
      cashEntryId: originalDepositCashId,
      effectiveDate: shiftIsoDate(today, -3),
      originalAmountCents: cents(50000),
      refundedAmountCents: cents(0),
      netAppliedCents: cents(50000),
    })

    // Leitura da reserva convertida em NEG-01 (lista com filtro 'converted' e detalhe)
    const convertedList = await resService.listReservations(companyAId, { status: 'converted' })
    expect(convertedList.ok).toBe(true)
    if (!convertedList.ok) return
    expect(convertedList.data.totals.convertedCount).toBeGreaterThanOrEqual(1)
    expect(convertedList.data.items.some((r) => r.id === reservationId && r.convertedSaleId === conv.data.saleId)).toBe(true)

    const resDetailAfter = await resService.getReservationDetail(companyAId, reservationId)
    expect(resDetailAfter.ok).toBe(true)
    if (!resDetailAfter.ok) return
    expect(resDetailAfter.data.reservation.status).toBe('converted')
    expect(resDetailAfter.data.reservation.displayState).toBe('converted')
    expect(resDetailAfter.data.reservation.depositHandlingStatus).toBe('applied_to_sale')
    expect(resDetailAfter.data.reservation.unsettledDepositCents).toBe(cents(0))
    expect(resDetailAfter.data.reservation.convertedSaleId).toBe(conv.data.saleId)

    // 2) Conversão com devolução prévia parcial do sinal (R$ 500 - R$ 200 = R$ 300 líquido -> R$ 1.200 a receber)
    const unit2 = await createAvailableUnit('CA06-PARTREF', 90000, 0)
    const resPart = await resService.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg02-ca06-partres-${runSuffix}`,
      items: [{ itemId: unit2.itemId, expectedVersion: unit2.version }],
      agreedAmountCents: cents(150000),
      expiresOn: nextWeek,
      customerName: 'Cliente Devolução Parcial',
      initialPayment: { amountCents: cents(50000), effectiveDate: shiftIsoDate(today, -4) },
    })
    expect(resPart.ok).toBe(true)
    if (!resPart.ok) return
    const refundPart = await resService.recordRefund({
      companyId: companyAId,
      idempotencyKey: `neg02-ca06-partref-${runSuffix}`,
      reservationId: resPart.data.reservationId,
      expectedVersion: 1,
      paymentId: resPart.data.initialPaymentId!,
      amountCents: cents(20000),
      effectiveDate: shiftIsoDate(today, -2),
      reason: 'Ajuste de sinal',
    })
    expect(refundPart.ok).toBe(true)

    const partElig = await salesService.getEligibleReservationForSale(
      companyAId,
      resPart.data.reservationId,
    )
    expect(partElig.ok).toBe(true)
    if (!partElig.ok) return
    expect(partElig.data.reservation.netReceivedCents).toBe(cents(30000))

    const convPart = await salesService.confirmSale({
      originKind: 'reservation_conversion',
      companyId: companyAId,
      idempotencyKey: `neg02-ca06-convpart-${runSuffix}`,
      deliveryDate: today,
      reservationId: resPart.data.reservationId,
      expectedReservationVersion: partElig.data.reservation.version,
      expectedNetDepositCents: cents(30000),
      items: [
        {
          itemId: unit2.itemId,
          expectedVersion: partElig.data.items[0]!.itemVersion,
          grossAmountCents: cents(150000),
        },
      ],
    })
    expect(convPart.ok).toBe(true)
    if (!convPart.ok) return
    expect(convPart.data.carriedReservationDepositCents).toBe(cents(30000))
    expect(convPart.data.receivableRemainingCents).toBe(cents(120000))

    // 3) Reserva vencida -> inelegível e bloqueada por reservation_expired
    const unitExp = await createAvailableUnit('CA06-EXPIRED', 80000, 0)
    const resExp = await resService.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg02-ca06-expres-${runSuffix}`,
      items: [{ itemId: unitExp.itemId, expectedVersion: unitExp.version }],
      agreedAmountCents: cents(100000),
      expiresOn: today,
      customerName: 'Cliente Vencida',
    })
    expect(resExp.ok).toBe(true)
    if (!resExp.ok) return
    // Simula vencimento retroagindo expires_on via trigger bypass apenas para fixture de teste
    await pgAdmin.query(`alter table public.reservations disable trigger trg_reservations_protect_immutables`)
    try {
      await pgAdmin.query(`update public.reservations set expires_on = $1 where id = $2`, [
        yesterday,
        resExp.data.reservationId,
      ])
    } finally {
      await pgAdmin.query(`alter table public.reservations enable trigger trg_reservations_protect_immutables`)
    }

    const expElig = await salesService.getEligibleReservationForSale(
      companyAId,
      resExp.data.reservationId,
    )
    expect(expElig.ok).toBe(true)
    if (!expElig.ok) return
    expect(expElig.data.isEligibleForConversion).toBe(false)
    expect(expElig.data.ineligibilityReason).toBe('expired_pending')

    const expConv = await salesService.confirmSale({
      originKind: 'reservation_conversion',
      companyId: companyAId,
      idempotencyKey: `neg02-ca06-expconv-${runSuffix}`,
      deliveryDate: today,
      reservationId: resExp.data.reservationId,
      expectedReservationVersion: 1,
      expectedNetDepositCents: cents(0),
      items: [
        {
          itemId: unitExp.itemId,
          expectedVersion: expElig.data.items[0]!.itemVersion,
          grossAmountCents: cents(100000),
        },
      ],
    })
    expect(expConv.ok).toBe(false)
    if (!expConv.ok) expect(expConv.code).toBe('reservation_expired')
  }, 60_000)

  it('CA-15, CA-22 e CA-50: venda a prazo em meses distintos, kit com paridade SQL/TS, custo nulo vs zero, e duas peças do mesmo PC em competências diferentes', async () => {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)
    const salesService = createSupabaseSalesService(ownerAClient)

    // --- CA-15: entrega no mês anterior, parcela prevista futura, recebimento efetivo no mês atual ---
    const prevMonthDelivery = monthDayRelative(today, -1, 20)
    const [prevYear, prevMonth] = prevMonthDelivery.split('-').map(Number)
    const unitTerm = await createAvailableUnit(
      'CA15-PRAZO',
      70000,
      0,
      undefined,
      shiftIsoDate(prevMonthDelivery, -10),
    )
    const saleTerm = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-ca15-${runSuffix}`,
      deliveryDate: prevMonthDelivery,
      items: [
        { itemId: unitTerm.itemId, expectedVersion: unitTerm.version, grossAmountCents: cents(120000) },
      ],
      installments: [{ dueDate: nextWeek, expectedAmountCents: cents(120000), label: 'Parcela única' }],
      customerName: 'Cliente A Prazo',
    })
    expect(saleTerm.ok).toBe(true)
    if (!saleTerm.ok) return
    expect(saleTerm.data.competenceYear).toBe(prevYear)
    expect(saleTerm.data.competenceMonth).toBe(prevMonth)
    expect(saleTerm.data.receivableRemainingCents).toBe(cents(120000))

    // Zero caixa na confirmação (parcela prevista nunca gera caixa)
    const termCashBefore = await pgAdmin.query(
      `select id from public.cash_entries where origin_sale_id = $1`,
      [saleTerm.data.saleId],
    )
    expect(termCashBefore.rows).toHaveLength(0)

    const termDetailBefore = await salesService.getSaleDetail(companyAId, saleTerm.data.saleId)
    expect(termDetailBefore.ok).toBe(true)
    if (!termDetailBefore.ok) return
    const instId = termDetailBefore.data.installments[0]!.id

    const termRec = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg02-ca15-rec-${runSuffix}`,
      saleId: saleTerm.data.saleId,
      expectedVersion: 1,
      grossAmountCents: cents(120000),
      effectiveDate: today,
      installmentId: instId,
      paymentMethod: 'bank_transfer',
    })
    expect(termRec.ok).toBe(true)
    const termCashAfter = await pgAdmin.query<{ effective_date: string; amount_cents: string }>(
      `select to_char(effective_date, 'YYYY-MM-DD') as effective_date, amount_cents::text from public.cash_entries where origin_sale_id = $1`,
      [saleTerm.data.saleId],
    )
    expect(termCashAfter.rows).toEqual([{ effective_date: today, amount_cents: '120000' }])

    // --- CA-22: Kit com 3 peças -> paridade SQL vs TS + validação de snapshot divergente + custo parcial (0 vs null) ---
    const kitA = await createAvailableUnit('CA22-A', 0, 0) // custo ZERO confirmado
    const kitB = await createAvailableUnit('CA22-B', null, 4000) // custo-base AUSENTE + custo direto R$ 40
    const kitC = await createAvailableUnit('CA22-C', 50000, 0) // custo conhecido R$ 500

    // Snapshot divergente deve ser rejeitado (soma de descontos manuais != desconto da venda)
    const badSnapshot = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-ca22-bad-${runSuffix}`,
      deliveryDate: today,
      discountAmountCents: cents(10000),
      items: [
        { itemId: kitA.itemId, expectedVersion: kitA.version, grossAmountCents: cents(100000), discountAmountCents: cents(3000) },
        { itemId: kitB.itemId, expectedVersion: kitB.version, grossAmountCents: cents(100000), discountAmountCents: cents(3000) },
        { itemId: kitC.itemId, expectedVersion: kitC.version, grossAmountCents: cents(100000), discountAmountCents: cents(3000) },
      ],
    })
    expect(badSnapshot.ok).toBe(false)
    if (!badSnapshot.ok) expect(badSnapshot.code).toBe('validation')

    // Paridade exata SQL vs TypeScript no rateio determinístico
    const tsPreview = computeSaleFinancialBreakdown({
      items: [
        { itemId: kitA.itemId, grossAmountCents: cents(100000), allocatedCostCents: cents(0), directCostCents: cents(0) },
        { itemId: kitB.itemId, grossAmountCents: cents(100000), allocatedCostCents: null, directCostCents: cents(4000) },
        { itemId: kitC.itemId, grossAmountCents: cents(100000), allocatedCostCents: cents(50000), directCostCents: cents(0) },
      ],
      discountAmountCents: cents(10000),
      feeAmountCents: cents(5000),
      sellerFreightAmountCents: cents(2500),
    })

    const kitSale = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-ca22-ok-${runSuffix}`,
      deliveryDate: today,
      discountAmountCents: cents(10000),
      feeAmountCents: cents(5000),
      sellerFreightAmountCents: cents(2500),
      items: [
        { itemId: kitA.itemId, expectedVersion: kitA.version, grossAmountCents: cents(100000) },
        { itemId: kitB.itemId, expectedVersion: kitB.version, grossAmountCents: cents(100000) },
        { itemId: kitC.itemId, expectedVersion: kitC.version, grossAmountCents: cents(100000) },
      ],
    })
    expect(kitSale.ok).toBe(true)
    if (!kitSale.ok) return
    expect(kitSale.data.costCompleteness).toBe('partial')
    expect(kitSale.data.totalCostCents).toBeNull()
    expect(kitSale.data.profitCents).toBeNull()

    const kitDetail = await salesService.getSaleDetail(companyAId, kitSale.data.saleId)
    expect(kitDetail.ok).toBe(true)
    if (!kitDetail.ok) return
    expect(kitDetail.data.lines.length).toBe(3)
    for (let i = 0; i < 3; i += 1) {
      const sqlLine = kitDetail.data.lines[i]!
      const tsLine = tsPreview.lines[i]!
      expect(sqlLine.discountAmountCents).toBe(tsLine.discountAmountCents)
      expect(sqlLine.chargedAmountCents).toBe(tsLine.chargedAmountCents)
      expect(sqlLine.feeAmountCents).toBe(tsLine.feeAmountCents)
      expect(sqlLine.sellerFreightAmountCents).toBe(tsLine.sellerFreightAmountCents)
      expect(sqlLine.netRevenueAmountCents).toBe(tsLine.netRevenueAmountCents)
      expect(sqlLine.costState).toBe(tsLine.costState)
      expect(sqlLine.costOrigin).toBe(tsLine.costOrigin)
      expect(sqlLine.totalCostCents).toBe(tsLine.totalCostCents)
      expect(sqlLine.profitCents).toBe(tsLine.profitCents)
    }

    // --- CA-50: duas peças do mesmo PC vendidas em meses distintos com lucros de R$ 500 e R$ 1.000 ---
    const ca50AcqDate = monthDayRelative(today, -2, 15)
    const ca50InspDate = shiftIsoDate(ca50AcqDate, 1)
    const ca50Sale1Date = monthDayRelative(today, -1, 15)
    const ca50Sale2Date = today
    const [sale1Year, sale1Month] = ca50Sale1Date.split('-').map(Number)
    const [sale2Year, sale2Month] = ca50Sale2Date.split('-').map(Number)

    const pcAcq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `neg02-ca50-pc-${runSuffix}`,
      acquisitionType: 'pc',
      title: `PC Completo CA-50 ${runSuffix}`,
      competenceDate: ca50AcqDate,
      contractedAmountCents: cents(250000),
      allocationMode: 'manual',
      items: [
        { category: 'CPU', title: 'Ryzen CA-50', condition: 'used', allocated_cost_cents: cents(100000) },
        { category: 'GPU', title: 'RTX CA-50', condition: 'used', allocated_cost_cents: cents(150000) },
      ],
    })
    expect(pcAcq.ok).toBe(true)
    if (!pcAcq.ok) return
    const [pcPartA, pcPartB] = pcAcq.data.items
    const inspA = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `neg02-ca50-ia-${runSuffix}`,
      itemId: pcPartA!.id,
      expectedVersion: 1,
      recordKind: 'inspection',
      businessDate: ca50InspDate,
      summary: 'Triagem peça A',
      targetStatus: 'available',
    })
    const inspB = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `neg02-ca50-ib-${runSuffix}`,
      itemId: pcPartB!.id,
      expectedVersion: 1,
      recordKind: 'inspection',
      businessDate: ca50InspDate,
      summary: 'Triagem peça B',
      targetStatus: 'available',
    })
    if (!inspA.ok || !inspB.ok) throw new Error('Falha ao inspecionar peças CA-50')

    const saleNov = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-ca50-nov-${runSuffix}`,
      deliveryDate: ca50Sale1Date,
      items: [{ itemId: pcPartA!.id, expectedVersion: inspA.data.version, grossAmountCents: cents(150000) }],
    })
    const saleDec = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-ca50-dec-${runSuffix}`,
      deliveryDate: ca50Sale2Date,
      items: [{ itemId: pcPartB!.id, expectedVersion: inspB.data.version, grossAmountCents: cents(250000) }],
    })
    expect(saleNov.ok && saleDec.ok).toBe(true)
    if (!saleNov.ok || !saleDec.ok) return

    const detailNov = await salesService.getSaleDetail(companyAId, saleNov.data.saleId)
    const detailDec = await salesService.getSaleDetail(companyAId, saleDec.data.saleId)
    expect(detailNov.ok && detailDec.ok).toBe(true)
    if (!detailNov.ok || !detailDec.ok) return

    expect(detailNov.data.lines[0]).toMatchObject({
      originAcquisitionId: pcAcq.data.acquisitionId,
      originAcquisitionCompetenceDate: ca50AcqDate,
      competenceYear: sale1Year,
      competenceMonth: sale1Month,
      profitCents: signedCents(50000),
    })
    expect(detailDec.data.lines[0]).toMatchObject({
      originAcquisitionId: pcAcq.data.acquisitionId,
      originAcquisitionCompetenceDate: ca50AcqDate,
      competenceYear: sale2Year,
      competenceMonth: sale2Month,
      profitCents: signedCents(100000),
    })
    expect(
      (detailNov.data.lines[0]!.profitCents ?? 0) + (detailDec.data.lines[0]!.profitCents ?? 0),
    ).toBe(150000)
  }, 60_000)

  it('CA-11: concorrência real (duas vendas simultâneas na mesma unidade), idempotência, reconciliação sob transação em andamento e abandono', async () => {
    const salesService = createSupabaseSalesService(ownerAClient)

    // 1) Corrida real para a mesma GPU -> exatamente 1 vencedora e 1 rejeitada
    const unitRace = await createAvailableUnit('CA11-RACE', 100000, 0)
    const [r1, r2] = await Promise.all([
      salesService.confirmSale({
        originKind: 'direct',
        companyId: companyAId,
        idempotencyKey: `neg02-race-1-${runSuffix}`,
        deliveryDate: today,
        items: [{ itemId: unitRace.itemId, expectedVersion: unitRace.version, grossAmountCents: cents(140000) }],
        initialReceipt: { grossAmountCents: cents(140000), effectiveDate: today },
      }),
      salesService.confirmSale({
        originKind: 'direct',
        companyId: companyAId,
        idempotencyKey: `neg02-race-2-${runSuffix}`,
        deliveryDate: today,
        items: [{ itemId: unitRace.itemId, expectedVersion: unitRace.version, grossAmountCents: cents(145000) }],
        initialReceipt: { grossAmountCents: cents(145000), effectiveDate: today },
      }),
    ])

    const winners = [r1, r2].filter((r) => r.ok)
    const losers = [r1, r2].filter((r) => !r.ok)
    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(1)
    const loser = losers[0]!
    if (!loser.ok) {
      expect(['item_unavailable', 'version_conflict']).toContain(loser.code)
    }

    const lineCount = await pgAdmin.query<{ c: string }>(
      `select count(*)::text as c from public.sale_lines where item_id = $1`,
      [unitRace.itemId],
    )
    expect(lineCount.rows[0]!.c).toBe('1')

    // 2) Replay idempotente + conflito de chave com payload diferente + sobrepagamento
    const winner = winners[0]!
    if (!winner.ok) return
    const winnerKey = r1.ok ? `neg02-race-1-${runSuffix}` : `neg02-race-2-${runSuffix}`
    const winnerGross = r1.ok ? cents(140000) : cents(145000)

    const replayed = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: winnerKey,
      deliveryDate: today,
      items: [{ itemId: unitRace.itemId, expectedVersion: unitRace.version, grossAmountCents: winnerGross }],
      initialReceipt: { grossAmountCents: winnerGross, effectiveDate: today },
    })
    expect(replayed.ok).toBe(true)
    if (replayed.ok) {
      expect(replayed.data.replayed).toBe(true)
      expect(replayed.data.saleId).toBe(winner.data.saleId)
    }

    const conflictKey = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: winnerKey,
      deliveryDate: today,
      items: [{ itemId: unitRace.itemId, expectedVersion: unitRace.version, grossAmountCents: cents(199900) }],
    })
    expect(conflictKey.ok).toBe(false)
    if (!conflictKey.ok) expect(conflictKey.code).toBe('idempotency_conflict')

    const overpay = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg02-overpay-${runSuffix}`,
      saleId: winner.data.saleId,
      expectedVersion: 1,
      grossAmountCents: cents(100),
      effectiveDate: today,
    })
    expect(overpay.ok).toBe(false)
    if (!overpay.ok) expect(overpay.code).toBe('overpayment')

    // 3) Reconciliação sob transação em andamento ('in_progress' -> 'completed') + abandono bloqueando chave
    const inFlightKey = `neg02-inflight-${runSuffix}`
    const lockConn = new PgClient({ connectionString: databaseUrl })
    await lockConn.connect()
    try {
      await lockConn.query('begin')
      await lockConn.query(
        `select pg_advisory_xact_lock(hashtextextended($1 || ':confirm_sale:' || $2, 0))`,
        [companyAId, inFlightKey],
      )

      const whileLocked = await salesService.checkCommandResult(
        companyAId,
        'confirm_sale',
        inFlightKey,
      )
      expect(whileLocked).toEqual({ ok: true, data: { status: 'in_progress' } })

      await lockConn.query('rollback')
    } finally {
      await lockConn.end()
    }

    const notFoundBeforeAbandon = await salesService.checkCommandResult(
      companyAId,
      'confirm_sale',
      inFlightKey,
    )
    expect(notFoundBeforeAbandon).toEqual({ ok: true, data: { status: 'not_found' } })

    const abandoned = await salesService.abandonCommand(companyAId, 'confirm_sale', inFlightKey)
    expect(abandoned).toEqual({ ok: true, data: { outcome: 'abandoned' } })

    const afterAbandonCheck = await salesService.checkCommandResult(
      companyAId,
      'confirm_sale',
      inFlightKey,
    )
    expect(afterAbandonCheck).toEqual({ ok: true, data: { status: 'abandoned' } })

    const unitLate = await createAvailableUnit('CA11-LATE', 40000, 0)
    const lateSubmit = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: inFlightKey,
      deliveryDate: today,
      items: [{ itemId: unitLate.itemId, expectedVersion: unitLate.version, grossAmountCents: cents(60000) }],
    })
    expect(lateSubmit.ok).toBe(false)
    if (!lateSubmit.ok) expect(lateSubmit.code).toBe('command_abandoned')

    // Reconciliação da venda vencedora retorna recibo completed
    const reconciledWinner = await salesService.checkCommandResult(
      companyAId,
      'confirm_sale',
      winnerKey,
    )
    expect(reconciledWinner.ok).toBe(true)
    if (
      reconciledWinner.ok &&
      reconciledWinner.data.status === 'completed' &&
      reconciledWinner.data.commandType === 'confirm_sale'
    ) {
      expect(reconciledWinner.data.result.saleId).toBe(winner.data.saleId)
    } else {
      throw new Error('Esperado recibo completed na reconciliação da venda vencedora')
    }
  }, 60_000)

  it('RLS, duas empresas, vínculo revogado/sem vínculo/anônimo, proteção append-only/immutables e coexistência com FIN-01', async () => {
    const salesA = createSupabaseSalesService(ownerAClient)
    const salesB = createSupabaseSalesService(ownerBClient)
    const salesRevoked = createSupabaseSalesService(revokedClient)
    const salesUnlinked = createSupabaseSalesService(unlinkedClient)
    const salesAnon = createSupabaseSalesService(anonClient)
    const financeA = createSupabaseFinanceService(ownerAClient)

    const listA = await salesA.listSales(companyAId)
    expect(listA.ok).toBe(true)
    if (!listA.ok) return
    expect(listA.data.items.length).toBeGreaterThanOrEqual(5)
    const targetSaleId = listA.data.items[0]!.id

    const listB = await salesB.listSales(companyBId)
    expect(listB.ok).toBe(true)
    if (listB.ok) {
      expect(listB.data.items).toHaveLength(0)
      expect(listB.data.totals.totalCount).toBe(0)
    }

    // Empresa B, revogado e sem vínculo não leem empresa A
    for (const svc of [salesB, salesRevoked, salesUnlinked]) {
      const deniedList = await svc.listSales(companyAId)
      expect(deniedList.ok).toBe(false)
      if (!deniedList.ok) expect(deniedList.code).toBe('forbidden')

      const deniedDetail = await svc.getSaleDetail(companyAId, targetSaleId)
      expect(deniedDetail.ok).toBe(false)
      if (!deniedDetail.ok) expect(deniedDetail.code).toBe('forbidden')
    }

    const anonDenied = await salesAnon.listSales(companyAId)
    expect(anonDenied.ok).toBe(false)
    if (!anonDenied.ok) expect(['session_expired', 'forbidden']).toContain(anonDenied.code)

    // Proteção estrutural de linha: DELETE em sales e sale_lines é bloqueado mesmo para o superusuário/owner via trigger
    await expect(
      pgAdmin.query(`delete from public.sales where id = $1`, [targetSaleId]),
    ).rejects.toThrow(/does not allow DELETE/i)

    await expect(
      pgAdmin.query(`delete from public.sale_lines where sale_id = $1`, [targetSaleId]),
    ).rejects.toThrow(/append-only|cannot be modified|does not allow/i)

    await expect(
      pgAdmin.query(`update public.sales set gross_amount_cents = gross_amount_cents + 1 where id = $1`, [
        targetSaleId,
      ]),
    ).rejects.toThrow(/immutable columns/i)

    // Coexistência com FIN-01: painel financeiro soma exatamente sale_receipt e sale_fee_settlement
    const overview = await financeA.queryOverview(companyAId)
    expect(overview.ok).toBe(true)
    if (!overview.ok) return
    expect(overview.data.cashFiltered.byOrigin.sale_receipt ?? 0n).toBeGreaterThan(0n)
    expect(overview.data.cashFiltered.byOrigin.sale_fee_settlement ?? 0n).toBe(3000n)
    expect(overview.data.cashFiltered.byOrigin.reservation_receipt ?? 0n).toBeGreaterThan(0n)
    expect(
      overview.data.cashEntries.some(
        (entry) => entry.entryOrigin === 'sale_receipt' && entry.originSaleId !== null,
      ),
    ).toBe(true)
  }, 60_000)

  it('P1.1: bloqueia datas futuras (entrega, recebimentos e liquidações) e saída anterior à entrada conhecida sem escrita residual, respeita entryDate nula, vencimentos futuros, fuso horário e fallback', async () => {
    const resService = createSupabaseReservationsService(ownerAClient)
    const salesService = createSupabaseSalesService(ownerAClient)
    const tomorrow = shiftIsoDate(today, 1)
    const futureDue = shiftIsoDate(today, 30)

    const countRowsForItem = async (itemId: string) => {
      const res = await pgAdmin.query<{
        sales_lines: number
        sold_events: number
        status: string
      }>(
        `
          select
            (select count(*)::int from public.sale_lines where company_id = $1 and item_id = $2) as sales_lines,
            (select count(*)::int from public.inventory_item_events where company_id = $1 and item_id = $2 and event_type = 'sold') as sold_events,
            (select operational_status from public.inventory_items where company_id = $1 and id = $2) as status
        `,
        [companyAId, itemId],
      )
      return res.rows[0]!
    }

    const companyCounts = async () => {
      const res = await pgAdmin.query<{
        sales: number
        receipts: number
        settlements: number
        cash: number
      }>(
        `
          select
            (select count(*)::int from public.sales where company_id = $1) as sales,
            (select count(*)::int from public.sale_receipts where company_id = $1) as receipts,
            (select count(*)::int from public.sale_charge_settlements where company_id = $1) as settlements,
            (select count(*)::int from public.cash_entries where company_id = $1) as cash
        `,
        [companyAId],
      )
      return res.rows[0]!
    }

    // 1) Datas futuras rejeitadas em confirm_sale (delivery_date, initial_receipt, initial_charge_settlement) sem nenhuma escrita
    const unitFut = await createAvailableUnit('P11-FUT', 50000, 0, undefined, shiftIsoDate(today, -10))
    const beforeReject = await companyCounts()

    const rejDelivery = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-p11-fut-del-${runSuffix}`,
      deliveryDate: tomorrow,
      items: [{ itemId: unitFut.itemId, expectedVersion: unitFut.version, grossAmountCents: cents(80000) }],
    })
    expect(rejDelivery.ok).toBe(false)
    if (!rejDelivery.ok) expect(rejDelivery.code).toBe('validation')

    const rejInitRec = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-p11-fut-rec-${runSuffix}`,
      deliveryDate: today,
      items: [{ itemId: unitFut.itemId, expectedVersion: unitFut.version, grossAmountCents: cents(80000) }],
      initialReceipt: { grossAmountCents: cents(40000), effectiveDate: tomorrow, paymentMethod: 'pix' },
    })
    expect(rejInitRec.ok).toBe(false)
    if (!rejInitRec.ok) expect(rejInitRec.code).toBe('validation')

    const rejInitCharge = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-p11-fut-cs-${runSuffix}`,
      deliveryDate: today,
      feeAmountCents: cents(3000),
      items: [{ itemId: unitFut.itemId, expectedVersion: unitFut.version, grossAmountCents: cents(80000) }],
      initialChargeSettlements: [
        { chargeKind: 'sale_fee', amountCents: cents(3000), effectiveDate: tomorrow, paymentMethod: 'pix' },
      ],
    })
    expect(rejInitCharge.ok).toBe(false)
    if (!rejInitCharge.ok) expect(rejInitCharge.code).toBe('validation')

    // 2) Saída anterior à entrada real conhecida bloqueada em venda direta e kit (sem escrita)
    const rejBeforeEntry = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-p11-pre-entry-${runSuffix}`,
      deliveryDate: shiftIsoDate(unitFut.entryDate, -1),
      items: [{ itemId: unitFut.itemId, expectedVersion: unitFut.version, grossAmountCents: cents(80000) }],
    })
    expect(rejBeforeEntry.ok).toBe(false)
    if (!rejBeforeEntry.ok) expect(rejBeforeEntry.code).toBe('validation')

    const unitOlder = await createAvailableUnit('P11-KIT-OLD', 40000, 0, undefined, shiftIsoDate(today, -20))
    const unitNewer = await createAvailableUnit('P11-KIT-NEW', 40000, 0, undefined, shiftIsoDate(today, -4))
    const rejKitPreEntry = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-p11-kit-pre-${runSuffix}`,
      deliveryDate: shiftIsoDate(today, -6),
      items: [
        { itemId: unitOlder.itemId, expectedVersion: unitOlder.version, grossAmountCents: cents(60000) },
        { itemId: unitNewer.itemId, expectedVersion: unitNewer.version, grossAmountCents: cents(60000) },
      ],
    })
    expect(rejKitPreEntry.ok).toBe(false)
    if (!rejKitPreEntry.ok) expect(rejKitPreEntry.code).toBe('validation')

    expect(await companyCounts()).toEqual(beforeReject)
    expect(await countRowsForItem(unitFut.itemId)).toEqual({ sales_lines: 0, sold_events: 0, status: 'available' })
    expect(await countRowsForItem(unitOlder.itemId)).toEqual({ sales_lines: 0, sold_events: 0, status: 'available' })
    expect(await countRowsForItem(unitNewer.itemId)).toEqual({ sales_lines: 0, sold_events: 0, status: 'available' })

    // 3) Saída anterior à entrada conhecida bloqueada também na conversão de reserva (reserva permanece aberta)
    const unitRes = await createAvailableUnit('P11-RES-PRE', 50000, 0, undefined, shiftIsoDate(today, -5))
    const createdRes = await resService.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg02-p11-res-${runSuffix}`,
      items: [{ itemId: unitRes.itemId, expectedVersion: unitRes.version }],
      agreedAmountCents: cents(90000),
      expiresOn: nextWeek,
      customerName: 'Cliente P11 Reserva',
    })
    expect(createdRes.ok).toBe(true)
    if (!createdRes.ok) return
    const resItemVer = (
      await pgAdmin.query<{ version: number }>(`select version from public.inventory_items where id = $1`, [
        unitRes.itemId,
      ])
    ).rows[0]!.version

    const rejConvPreEntry = await salesService.confirmSale({
      originKind: 'reservation_conversion',
      companyId: companyAId,
      idempotencyKey: `neg02-p11-conv-pre-${runSuffix}`,
      deliveryDate: shiftIsoDate(unitRes.entryDate, -1),
      items: [{ itemId: unitRes.itemId, expectedVersion: resItemVer, grossAmountCents: cents(90000) }],
      reservationId: createdRes.data.reservationId,
      expectedReservationVersion: 1,
      expectedNetDepositCents: cents(0),
    })
    expect(rejConvPreEntry.ok).toBe(false)
    if (!rejConvPreEntry.ok) expect(rejConvPreEntry.code).toBe('validation')
    const resStillOpen = await pgAdmin.query<{ status: string }>(
      `select status from public.reservations where id = $1`,
      [createdRes.data.reservationId],
    )
    expect(resStillOpen.rows[0]!.status).toBe('open')

    // 4) Confirma venda válida com vencimentos futuros (+30d), entrega retroativa e recebimento/liquidação futuros rejeitados em RPCs posteriores
    const prevMonthDel = monthDayRelative(today, -1, 18)
    const unitValid = await createAvailableUnit(
      'P11-VALID',
      50000,
      0,
      undefined,
      shiftIsoDate(prevMonthDel, -5),
    )
    const validSale = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-p11-valid-${runSuffix}`,
      deliveryDate: prevMonthDel,
      feeAmountCents: cents(3000),
      feeDueDate: futureDue,
      sellerFreightAmountCents: cents(2000),
      sellerFreightDueDate: futureDue,
      installments: [{ dueDate: futureDue, expectedAmountCents: cents(80000), label: 'Futura válida' }],
      items: [{ itemId: unitValid.itemId, expectedVersion: unitValid.version, grossAmountCents: cents(80000) }],
    })
    expect(validSale.ok).toBe(true)
    if (!validSale.ok) return

    const validDetail = await salesService.getSaleDetail(companyAId, validSale.data.saleId)
    expect(validDetail.ok).toBe(true)
    if (!validDetail.ok) return
    const validInstId = validDetail.data.installments[0]!.id
    const validFeeId = validDetail.data.charges.find((c) => c.chargeKind === 'sale_fee')!.id

    const countsBeforePostFut = await companyCounts()
    const rejRecFut = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg02-p11-post-rec-fut-${runSuffix}`,
      saleId: validSale.data.saleId,
      expectedVersion: 1,
      grossAmountCents: cents(40000),
      effectiveDate: tomorrow,
      installmentId: validInstId,
    })
    expect(rejRecFut.ok).toBe(false)
    if (!rejRecFut.ok) expect(rejRecFut.code).toBe('validation')

    const rejChargeFut = await salesService.recordChargeSettlement({
      companyId: companyAId,
      idempotencyKey: `neg02-p11-post-cs-fut-${runSuffix}`,
      saleId: validSale.data.saleId,
      expectedVersion: 1,
      chargeId: validFeeId,
      amountCents: cents(3000),
      effectiveDate: tomorrow,
    })
    expect(rejChargeFut.ok).toBe(false)
    if (!rejChargeFut.ok) expect(rejChargeFut.code).toBe('validation')
    expect(await companyCounts()).toEqual(countsBeforePostFut)

    // Recebimento válido no mês atual (mês diferente da entrega) funciona normalmente
    const okDiffMonthRec = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg02-p11-diff-month-rec-${runSuffix}`,
      saleId: validSale.data.saleId,
      expectedVersion: 1,
      grossAmountCents: cents(80000),
      effectiveDate: today,
      installmentId: validInstId,
    })
    expect(okDiffMonthRec.ok).toBe(true)

    // 5) Unidade com entry_date nula aceita entrega retroativa sem presumir data
    const unitNullEntry = await createAvailableUnit('P11-NULL-ENTRY', 30000, 0)
    await pgAdmin.query(`update public.inventory_items set entry_date = null where id = $1`, [
      unitNullEntry.itemId,
    ])
    const nullEntrySale = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-p11-null-entry-${runSuffix}`,
      deliveryDate: shiftIsoDate(today, -60),
      items: [
        {
          itemId: unitNullEntry.itemId,
          expectedVersion: unitNullEntry.version,
          grossAmountCents: cents(60000),
        },
      ],
    })
    expect(nullEntrySale.ok).toBe(true)

    // 6) Fronteiras de fuso horário (Pacific/Kiritimati UTC+14 vs Pacific/Niue UTC-11) e fallback inválido + replay preservado
    const tzDates = await pgAdmin.query<{ d_plus: string; d_minus: string }>(
      `select to_char((now() at time zone 'Pacific/Kiritimati')::date, 'YYYY-MM-DD') as d_plus,
              to_char((now() at time zone 'Pacific/Niue')::date, 'YYYY-MM-DD') as d_minus`,
    )
    const { d_plus: dPlus, d_minus: dMinus } = tzDates.rows[0]!
    expect(dPlus > dMinus).toBe(true)

    const salesB = createSupabaseSalesService(ownerBClient)
    const acqB = createSupabaseAcquisitionsService(ownerBClient)
    const invB = createSupabaseInventoryService(ownerBClient)
    const tzAcq = await acqB.createAcquisition({
      companyId: companyBId,
      idempotencyKey: `neg02-p11-tz-acq-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Compra Fuso B',
      competenceDate: shiftIsoDate(dMinus, -10),
      contractedAmountCents: cents(40000),
      allocationMode: 'manual',
      items: [{ category: 'GPU', title: 'GPU Fuso B', condition: 'used', allocated_cost_cents: cents(40000) }],
    })
    if (!tzAcq.ok) throw new Error(tzAcq.message)
    const tzItemId = tzAcq.data.items[0]!.id
    const tzInsp = await invB.recordTechnicalEvent!({
      companyId: companyBId,
      idempotencyKey: `neg02-p11-tz-insp-${runSuffix}`,
      itemId: tzItemId,
      expectedVersion: 1,
      recordKind: 'inspection',
      businessDate: shiftIsoDate(dMinus, -5),
      summary: 'Triagem fuso',
      targetStatus: 'available',
    })
    if (!tzInsp.ok) throw new Error(tzInsp.message)

    try {
      // Em Pacific/Niue (UTC-11), dPlus (UTC+14) é futuro e deve ser bloqueado
      await pgAdmin.query(`update public.companies set timezone = 'Pacific/Niue' where id = $1`, [
        companyBId,
      ])
      const rejTz = await salesB.confirmSale({
        originKind: 'direct',
        companyId: companyBId,
        idempotencyKey: `neg02-p11-tz-rej-${runSuffix}`,
        deliveryDate: dPlus,
        items: [{ itemId: tzItemId, expectedVersion: tzInsp.data.version, grossAmountCents: cents(70000) }],
      })
      expect(rejTz.ok).toBe(false)
      if (!rejTz.ok) expect(rejTz.code).toBe('validation')

      // Em Pacific/Kiritimati (UTC+14), a mesma data dPlus é hoje e deve ser aceita
      await pgAdmin.query(`update public.companies set timezone = 'Pacific/Kiritimati' where id = $1`, [
        companyBId,
      ])
      const tzOkKey = `neg02-p11-tz-ok-${runSuffix}`
      const okTz = await salesB.confirmSale({
        originKind: 'direct',
        companyId: companyBId,
        idempotencyKey: tzOkKey,
        deliveryDate: dPlus,
        items: [{ itemId: tzItemId, expectedVersion: tzInsp.data.version, grossAmountCents: cents(70000) }],
      })
      expect(okTz.ok).toBe(true)

      // Mesmo se o fuso recuar depois (ou ficar inválido com fallback America/Sao_Paulo), replay do comando já concluído continua válido!
      await pgAdmin.query(`update public.companies set timezone = 'Invalid/Zone_Test' where id = $1`, [
        companyBId,
      ])
      const replayTz = await salesB.confirmSale({
        originKind: 'direct',
        companyId: companyBId,
        idempotencyKey: tzOkKey,
        deliveryDate: dPlus,
        items: [{ itemId: tzItemId, expectedVersion: tzInsp.data.version, grossAmountCents: cents(70000) }],
      })
      expect(replayTz.ok).toBe(true)
      if (replayTz.ok && okTz.ok) {
        expect(replayTz.data.replayed).toBe(true)
        expect(replayTz.data.saleId).toBe(okTz.data.saleId)
      }

      // Com fuso inválido, fallback America/Sao_Paulo bloqueia today + 1 no recebimento posterior
      if (okTz.ok) {
        const rejFallback = await salesB.recordReceipt({
          companyId: companyBId,
          idempotencyKey: `neg02-p11-tz-fallback-${runSuffix}`,
          saleId: okTz.data.saleId,
          expectedVersion: 1,
          grossAmountCents: cents(70000),
          effectiveDate: tomorrow,
        })
        expect(rejFallback.ok).toBe(false)
        if (!rejFallback.ok) expect(rejFallback.code).toBe('validation')
      }
    } finally {
      await pgAdmin.query(`update public.companies set timezone = 'America/Sao_Paulo' where id = $1`, [
        companyBId,
      ])
    }
  }, 60_000)

  it('P1.2: impede previsões acima do saldo e falsa inadimplência (recebimento inicial/posterior com e sem vínculo, saldo livre, retenção, reserva e filtros/totais)', async () => {
    const resService = createSupabaseReservationsService(ownerAClient)
    const salesService = createSupabaseSalesService(ownerAClient)
    const pastDue = shiftIsoDate(today, -5)
    const futureDue = shiftIsoDate(today, 12)

    // 1) Venda R$ 1.000 com previsões comprometendo todo o saldo (600 vencida + 400 futura):
    //    recebimento inicial sem vínculo deve ser bloqueado (zero escrita); vinculado à parcela 1 é aceito.
    const unitFullSched = await createAvailableUnit('P12-FULL', 50000, 0)
    const rejInitUnlinked = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-p12-init-rej-${runSuffix}`,
      deliveryDate: shiftIsoDate(today, -8),
      items: [
        { itemId: unitFullSched.itemId, expectedVersion: unitFullSched.version, grossAmountCents: cents(100000) },
      ],
      installments: [
        { dueDate: pastDue, expectedAmountCents: cents(60000), label: 'P1 vencida' },
        { dueDate: futureDue, expectedAmountCents: cents(40000), label: 'P2 futura' },
      ],
      initialReceipt: {
        grossAmountCents: cents(20000),
        effectiveDate: today,
      },
    })
    expect(rejInitUnlinked.ok).toBe(false)
    if (!rejInitUnlinked.ok) expect(rejInitUnlinked.code).toBe('validation')

    // 2) Venda R$ 1.000 com 1 previsão vencida de R$ 600 -> saldo livre = R$ 400
    const unitPartialSched = await createAvailableUnit('P12-PARTIAL', 50000, 0)
    const rejOverUnschedInit = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-p12-init-over-${runSuffix}`,
      deliveryDate: shiftIsoDate(today, -8),
      feeAmountCents: cents(3000),
      items: [
        { itemId: unitPartialSched.itemId, expectedVersion: unitPartialSched.version, grossAmountCents: cents(100000) },
      ],
      installments: [{ dueDate: pastDue, expectedAmountCents: cents(60000), label: 'Parcela única' }],
      initialReceipt: {
        grossAmountCents: cents(45000),
        effectiveDate: today,
      },
    })
    expect(rejOverUnschedInit.ok).toBe(false)
    if (!rejOverUnschedInit.ok) expect(rejOverUnschedInit.code).toBe('validation')

    // Recebimento inicial sem vínculo de R$ 400 (exatamente o saldo livre) -> aceito!
    const okFreeInit = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg02-p12-init-ok-${runSuffix}`,
      deliveryDate: shiftIsoDate(today, -8),
      feeAmountCents: cents(3000),
      customerName: `Cliente P12 Parcial ${runSuffix}`,
      items: [
        { itemId: unitPartialSched.itemId, expectedVersion: unitPartialSched.version, grossAmountCents: cents(100000) },
      ],
      installments: [{ dueDate: pastDue, expectedAmountCents: cents(60000), label: 'Parcela única' }],
      initialReceipt: {
        grossAmountCents: cents(40000),
        effectiveDate: yesterday,
        paymentMethod: 'pix',
      },
    })
    expect(okFreeInit.ok).toBe(true)
    if (!okFreeInit.ok) return
    const p12SaleId = okFreeInit.data.saleId
    expect(okFreeInit.data.receivableRemainingCents).toBe(cents(60000))

    // Agora saldo livre = 0 -> recebimento posterior sem vínculo deve ser bloqueado (zero novo caixa)
    const rejPostUnlinked = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg02-p12-post-rej-${runSuffix}`,
      saleId: p12SaleId,
      expectedVersion: 1,
      grossAmountCents: cents(10000),
      effectiveDate: today,
    })
    expect(rejPostUnlinked.ok).toBe(false)
    if (!rejPostUnlinked.ok) expect(rejPostUnlinked.code).toBe('validation')

    // Antes de quitar a parcela vencida: aparece no filtro overdue e conta nos totais
    const overdueBefore = await salesService.listSales(companyAId, {
      receivableStatus: 'overdue',
      search: `Cliente P12 Parcial ${runSuffix}`,
    })
    expect(overdueBefore.ok).toBe(true)
    if (!overdueBefore.ok) return
    expect(overdueBefore.data.items).toHaveLength(1)
    expect(overdueBefore.data.totals.overdueReceivableCount).toBe(1)

    const detMid = await salesService.getSaleDetail(companyAId, p12SaleId)
    expect(detMid.ok).toBe(true)
    if (!detMid.ok) return
    const p12InstId = detMid.data.installments[0]!.id
    expect(detMid.data.installments[0]!.remainingAmountCents).toBe(cents(60000))
    expect(detMid.data.installments[0]!.isOverdue).toBe(true)

    // Recebimento parcial vinculado (R$ 200) + quitação final vinculada com retenção de R$ 30 (R$ 400 -> caixa R$ 370)
    const recPart1 = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg02-p12-post-part1-${runSuffix}`,
      saleId: p12SaleId,
      expectedVersion: 1,
      grossAmountCents: cents(20000),
      effectiveDate: today,
      installmentId: p12InstId,
      paymentMethod: 'pix',
    })
    expect(recPart1.ok).toBe(true)

    const recPart2 = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg02-p12-post-part2-${runSuffix}`,
      saleId: p12SaleId,
      expectedVersion: 2,
      grossAmountCents: cents(40000),
      withheldFeeCents: cents(3000),
      effectiveDate: today,
      installmentId: p12InstId,
      paymentMethod: 'pix',
    })
    expect(recPart2.ok).toBe(true)

    // Após quitação: fora do filtro overdue, overdueInstallmentCount = 0, nextDueDate = null e caixa exato 1x por recibo
    const overdueAfter = await salesService.listSales(companyAId, {
      receivableStatus: 'overdue',
      search: `Cliente P12 Parcial ${runSuffix}`,
    })
    expect(overdueAfter.ok).toBe(true)
    if (overdueAfter.ok) {
      expect(overdueAfter.data.items).toHaveLength(0)
      expect(overdueAfter.data.totals.overdueReceivableCount).toBe(0)
    }

    const detFinal = await salesService.getSaleDetail(companyAId, p12SaleId)
    expect(detFinal.ok).toBe(true)
    if (!detFinal.ok) return
    expect(detFinal.data.sale.receivableStatus).toBe('received')
    expect(detFinal.data.sale.receivableRemainingCents).toBe(cents(0))
    expect(detFinal.data.sale.overdueInstallmentCount).toBe(0)
    expect(detFinal.data.sale.nextDueDate).toBeNull()
    expect(detFinal.data.installments[0]!.remainingAmountCents).toBe(cents(0))
    expect(detFinal.data.installments[0]!.isOverdue).toBe(false)
    expect(detFinal.data.installments[0]!.status).toBe('received')

    const p12Cash = await pgAdmin.query<{ amount_cents: string }>(
      `select amount_cents::text from public.cash_entries where origin_sale_id = $1 order by recorded_at asc, id asc`,
      [p12SaleId],
    )
    expect(p12Cash.rows.map((r) => r.amount_cents)).toEqual(['40000', '20000', '37000'])

    // 3) Conversão de reserva com sinal R$ 300 + saldo restante R$ 700 + previsão R$ 500 -> saldo livre = R$ 200
    const unitResP12 = await createAvailableUnit('P12-RES', 50000, 0)
    const resP12 = await resService.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg02-p12-res-${runSuffix}`,
      items: [{ itemId: unitResP12.itemId, expectedVersion: unitResP12.version }],
      agreedAmountCents: cents(100000),
      expiresOn: nextWeek,
      customerName: `Cliente P12 Reserva ${runSuffix}`,
      initialPayment: { amountCents: cents(30000), effectiveDate: yesterday, paymentMethod: 'pix' },
    })
    expect(resP12.ok).toBe(true)
    if (!resP12.ok) return
    const resP12ItemVer = (
      await pgAdmin.query<{ version: number }>(`select version from public.inventory_items where id = $1`, [
        unitResP12.itemId,
      ])
    ).rows[0]!.version

    const convP12 = await salesService.confirmSale({
      originKind: 'reservation_conversion',
      companyId: companyAId,
      idempotencyKey: `neg02-p12-conv-${runSuffix}`,
      deliveryDate: today,
      items: [{ itemId: unitResP12.itemId, expectedVersion: resP12ItemVer, grossAmountCents: cents(100000) }],
      reservationId: resP12.data.reservationId,
      expectedReservationVersion: 1,
      expectedNetDepositCents: cents(30000),
      installments: [{ dueDate: futureDue, expectedAmountCents: cents(50000), label: 'Saldo parcelado' }],
      initialReceipt: { grossAmountCents: cents(20000), effectiveDate: today, paymentMethod: 'pix' },
    })
    expect(convP12.ok).toBe(true)
    if (!convP12.ok) return
    expect(convP12.data.receivableRemainingCents).toBe(cents(50000))

    // Após consumir os R$ 200 livres, próximo recebimento sem vínculo falha; vinculado à parcela quita 100%
    const rejConvUnlinked = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg02-p12-conv-unlinked-${runSuffix}`,
      saleId: convP12.data.saleId,
      expectedVersion: 1,
      grossAmountCents: cents(10000),
      effectiveDate: today,
    })
    expect(rejConvUnlinked.ok).toBe(false)
    if (!rejConvUnlinked.ok) expect(rejConvUnlinked.code).toBe('validation')

    const convDet = await salesService.getSaleDetail(companyAId, convP12.data.saleId)
    expect(convDet.ok).toBe(true)
    if (!convDet.ok) return
    const convInstId = convDet.data.installments[0]!.id
    const okConvLinked = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg02-p12-conv-linked-${runSuffix}`,
      saleId: convP12.data.saleId,
      expectedVersion: 1,
      grossAmountCents: cents(50000),
      effectiveDate: today,
      installmentId: convInstId,
    })
    expect(okConvLinked.ok).toBe(true)
  }, 60_000)
})
