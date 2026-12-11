import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { MAX_SAFE_CENTS } from '../../src/domain/acquisitions'
import { parseMoneyCents } from '../../src/domain/contracts'
import { DEFAULT_INVENTORY_QUERY } from '../../src/domain/inventory'
import { createSupabaseFinanceService } from '../../src/finance/supabaseFinanceService'
import { createSupabaseInventoryService } from '../../src/inventory/supabaseInventoryService'
import { createSupabaseReservationsService } from '../../src/reservations/supabaseReservationsService'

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

describe('NEG-01 · Reservas, sinais, devoluções, retenção, validade, concorrência, precisão BigInt e RLS no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `neg01-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `neg01-owner-b-${runSuffix}@exemplo.invalid`
  const ownerBigEmail = `neg01-owner-big-${runSuffix}@exemplo.invalid`
  const revokedEmail = `neg01-revogado-${runSuffix}@exemplo.invalid`
  const unlinkedEmail = `neg01-sem-vinculo-${runSuffix}@exemplo.invalid`
  const password = `SenhaNeg01!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let ownerAClient: SupabaseClient
  let ownerBClient: SupabaseClient
  let ownerBigClient: SupabaseClient
  let revokedClient: SupabaseClient
  let unlinkedClient: SupabaseClient
  let anonClient: SupabaseClient

  let companyAId = ''
  let companyBId = ''
  let companyBigId = ''
  let ownerAUserId = ''
  let revokedUserId = ''
  let unlinkedUserId = ''
  let ownerBUserId = ''
  let ownerBigUserId = ''

  let today = ''
  let yesterday = ''
  let tomorrow = ''
  let nextWeek = ''

  const createdItemIdsA: string[] = []
  let bigItemId = ''
  let bigItemVersion = 1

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
    tomorrow = shiftIsoDate(today, 1)
    nextWeek = shiftIsoDate(today, 7)

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `NEG-01 Empresa A ${runSuffix}`,
    })
    companyAId = provA.company.id
    ownerAUserId = provA.userId

    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `NEG-01 Empresa B ${runSuffix}`,
    })
    companyBId = provB.company.id
    ownerBUserId = provB.userId

    const provBig = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBigEmail,
      password,
      companyName: `NEG-01 Empresa BigInt ${runSuffix}`,
    })
    companyBigId = provBig.company.id
    ownerBigUserId = provBig.userId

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
    ownerBigClient = createPublicClient(supabaseUrl, publishableKey)
    revokedClient = createPublicClient(supabaseUrl, publishableKey)
    unlinkedClient = createPublicClient(supabaseUrl, publishableKey)
    anonClient = createPublicClient(supabaseUrl, publishableKey)

    for (const [client, email] of [
      [ownerAClient, ownerAEmail],
      [ownerBClient, ownerBEmail],
      [ownerBigClient, ownerBigEmail],
      [revokedClient, revokedEmail],
      [unlinkedClient, unlinkedEmail],
    ] as const) {
      const { error } = await client.auth.signInWithPassword({ email, password })
      if (error) throw new Error(`Login sintético falhou para ${email}: ${error.message}`)
    }

    // Semeia lote de 6 unidades disponíveis na Empresa A (com custo alocado preservado)
    const acqA = createSupabaseAcquisitionsService(ownerAClient)
    const acqRes = await acqA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `neg01-seed-acq-a-${runSuffix}`,
      acquisitionType: 'lot',
      title: `Lote Base NEG-01 ${runSuffix}`,
      competenceDate: today,
      contractedAmountCents: parseMoneyCents(600000),
      allocationMode: 'manual',
      items: Array.from({ length: 6 }, (_, idx) => ({
        title: `Placa RTX NEG-01 #${idx + 1}`,
        category: 'GPU',
        condition: 'used' as const,
        allocated_cost_cents: parseMoneyCents(100000),
      })),
    })
    if (!acqRes.ok) throw new Error(`Falha ao semear aquisição A: ${acqRes.message}`)

    // Promove as 6 unidades para 'available' (simula inspeção concluída)
    for (const item of acqRes.data.items) {
      createdItemIdsA.push(item.id)
    }
    await pgAdmin.query(
      `update public.inventory_items set operational_status = 'available' where company_id = $1 and id = any($2::uuid[])`,
      [companyAId, createdItemIdsA],
    )

    // Semeia 1 unidade disponível na Empresa BigInt
    const acqBig = createSupabaseAcquisitionsService(ownerBigClient)
    const acqBigRes = await acqBig.createAcquisition({
      companyId: companyBigId,
      idempotencyKey: `neg01-seed-acq-big-${runSuffix}`,
      acquisitionType: 'single_item',
      title: `Item BigInt NEG-01 ${runSuffix}`,
      competenceDate: today,
      contractedAmountCents: parseMoneyCents(100000),
      allocationMode: 'manual',
      items: [
        {
          title: 'Workstation BigInt',
          category: 'PC',
          condition: 'used',
          allocated_cost_cents: parseMoneyCents(100000),
        },
      ],
    })
    if (!acqBigRes.ok) throw new Error(`Falha ao semear aquisição BigInt: ${acqBigRes.message}`)
    bigItemId = acqBigRes.data.items[0]!.id
    await pgAdmin.query(
      `update public.inventory_items set operational_status = 'available' where company_id = $1 and id = $2`,
      [companyBigId, bigItemId],
    )
    const verRes = await pgAdmin.query<{ version: number }>(
      `select version from public.inventory_items where id = $1`,
      [bigItemId],
    )
    bigItemVersion = verRes.rows[0]!.version
  }, 60000)

  afterAll(async () => {
    await pgAdmin?.end().catch(() => undefined)
    for (const uid of [ownerAUserId, ownerBUserId, ownerBigUserId, revokedUserId, unlinkedUserId]) {
      if (uid) {
        await adminClient.auth.admin.deleteUser(uid).catch(() => undefined)
      }
    }
    for (const cid of [companyAId, companyBId, companyBigId]) {
      if (cid) {
        try {
          await adminClient.from('companies').delete().eq('id', cid)
        } catch {
          // ignore teardown errors
        }
      }
    }
  })

  async function getItemVersion(itemId: string): Promise<number> {
    const res = await pgAdmin.query<{ version: number }>(
      `select version from public.inventory_items where id = $1`,
      [itemId],
    )
    return res.rows[0]!.version
  }

  it('1. CA-05 · Reserva multi-unidade por R$ 1.500 com sinal R$ 500, previsão futura sem caixa, vínculo explícito de parcela e coexistência com FIN-01', async () => {
    const invA = createSupabaseInventoryService(ownerAClient)
    const finA = createSupabaseFinanceService(ownerAClient)
    const resA = createSupabaseReservationsService(ownerAClient, invA)

    const invBefore = await invA.queryInventory(companyAId, DEFAULT_INVENTORY_QUERY)
    expect(invBefore.ok).toBe(true)
    if (!invBefore.ok) throw new Error(invBefore.message)
    const physicalBefore = invBefore.data.company.physical
    const availableBefore = invBefore.data.company.available

    const item1 = createdItemIdsA[0]!
    const item2 = createdItemIdsA[1]!
    const v1 = await getItemVersion(item1)
    const v2 = await getItemVersion(item2)

    // Cria reserva de R$ 1.500 com 1 parcela prevista futura de R$ 1.000 (sem vínculo no sinal) e sinal de R$ 500
    const created = await resA.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-ca05-create-${runSuffix}`,
      items: [
        { itemId: item1, expectedVersion: v1 },
        { itemId: item2, expectedVersion: v2 },
      ],
      agreedAmountCents: parseMoneyCents(150000),
      expiresOn: nextWeek,
      customerName: 'Cliente CA-05',
      installments: [
        {
          dueDate: nextWeek,
          expectedAmountCents: parseMoneyCents(100000),
          label: 'Saldo restante na entrega',
        },
      ],
      initialPayment: {
        amountCents: parseMoneyCents(50000),
        effectiveDate: today,
        paymentMethod: 'pix',
      },
    })
    expect(created.ok).toBe(true)
    if (!created.ok) throw new Error(created.message)
    expect(created.data.itemCount).toBe(2)
    expect(created.data.initialPaymentId).toBeTruthy()
    expect(created.data.initialCashEntryId).toBeTruthy()

    const reservationId = created.data.reservationId

    // Estoque físico preservado; estoque disponível caiu exatamente 2 unidades; custo mantido íntegro
    const invAfter = await invA.queryInventory(companyAId, DEFAULT_INVENTORY_QUERY)
    expect(invAfter.ok).toBe(true)
    if (!invAfter.ok) throw new Error(invAfter.message)
    expect(invAfter.data.company.physical).toBe(physicalBefore)
    expect(invAfter.data.company.available).toBe(availableBefore - 2)

    // Detalhe mostra sinal de R$ 500, saldo R$ 1.000 e parcela prevista intocada (received=0 porque não foi vinculada)
    const detail1 = await resA.getReservationDetail(companyAId, reservationId)
    expect(detail1.ok).toBe(true)
    if (!detail1.ok) throw new Error(detail1.message)
    expect(detail1.data.reservation.totalReceivedCents).toBe(50000n)
    expect(detail1.data.reservation.netReceivedCents).toBe(50000)
    expect(detail1.data.reservation.remainingAgreedCents).toBe(100000)
    expect(detail1.data.items).toHaveLength(2)
    expect(detail1.data.items.every((it) => it.allocatedCostCents === 100000)).toBe(true)
    expect(detail1.data.installments).toHaveLength(1)
    expect(detail1.data.installments[0]!.receivedAmountCents).toBe(0)
    expect(detail1.data.payments).toHaveLength(1)

    // Financeiro enxerga entrada exata de R$ 500 no caixa central sem criar obrigação de compra
    const finOv = await finA.queryOverview(companyAId)
    expect(finOv.ok).toBe(true)
    if (!finOv.ok) throw new Error(finOv.message)
    expect(finOv.data.cashCompany.totalInflowsCents).toBe(50000n)
    expect(finOv.data.cashCompany.totalOutflowsCents).toBe(0n)
    expect(finOv.data.cashCompany.netRegisteredMovementsCents).toBe(50000n)
    expect(finOv.data.cashFiltered.byOrigin.reservation_receipt).toBe(50000n)
    expect(finOv.data.obligationsSummary.totalCount).toBe(0)

    // Complemento de R$ 300 vinculado EXPLICITAMENTE à parcela prevista de R$ 1.000
    const instId = detail1.data.installments[0]!.id
    const comp1 = await resA.recordPayment({
      companyId: companyAId,
      idempotencyKey: `neg01-ca05-comp-${runSuffix}`,
      reservationId,
      expectedVersion: detail1.data.reservation.version,
      amountCents: parseMoneyCents(30000),
      effectiveDate: today,
      paymentKind: 'complement',
      paymentMethod: 'bank_transfer',
      installmentId: instId,
    })
    expect(comp1.ok).toBe(true)
    if (!comp1.ok) throw new Error(comp1.message)
    expect(comp1.data.totalReceivedCents).toBe(80000n)
    expect(comp1.data.netReceivedCents).toBe(80000)
    expect(comp1.data.remainingAgreedCents).toBe(70000)
    expect(comp1.data.installmentId).toBe(instId)

    // Tentar pagar mais que o saldo previsto da parcela (R$ 700,01 > R$ 700) é rejeitado
    const overInst = await resA.recordPayment({
      companyId: companyAId,
      idempotencyKey: `neg01-ca05-over-inst-${runSuffix}`,
      reservationId,
      expectedVersion: comp1.data.version,
      amountCents: parseMoneyCents(70001),
      effectiveDate: today,
      installmentId: instId,
    })
    expect(overInst.ok).toBe(false)
    if (!overInst.ok) expect(overInst.code).toBe('validation')

    // Limpa esta reserva devolvendo R$ 500 + R$ 300 e cancelando para liberar itens
    const d2 = await resA.getReservationDetail(companyAId, reservationId)
    if (!d2.ok) throw new Error(d2.message)
    let curVer = d2.data.reservation.version
    for (const pay of d2.data.payments) {
      const rf = await resA.recordRefund({
        companyId: companyAId,
        idempotencyKey: `neg01-ca05-clean-rf-${pay.id}-${runSuffix}`,
        reservationId,
        expectedVersion: curVer,
        paymentId: pay.id,
        amountCents: pay.amountCents,
        effectiveDate: today,
        reason: 'Limpeza cenário CA-05',
      })
      expect(rf.ok).toBe(true)
      if (!rf.ok) throw new Error(rf.message)
      curVer = rf.data.version
    }
    const closed = await resA.closeReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-ca05-clean-close-${runSuffix}`,
      reservationId,
      expectedVersion: curVer,
      action: 'cancel',
      reason: 'Encerramento após teste CA-05',
    })
    expect(closed.ok).toBe(true)
  })

  it('2. CA-07 · Cancelar sem sinal, devoluções parciais R$ 200 + R$ 300 (líquido 0), retenção confirmada sem novo caixa e validade inclusiva no fuso', async () => {
    const finA = createSupabaseFinanceService(ownerAClient)
    const resA = createSupabaseReservationsService(ownerAClient)

    // (A) Reserva sem sinal -> cancelamento imediato libera unidade e conserva histórico
    const item3 = createdItemIdsA[2]!
    const noDepCreate = await resA.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-nodep-create-${runSuffix}`,
      items: [{ itemId: item3, expectedVersion: await getItemVersion(item3) }],
      agreedAmountCents: parseMoneyCents(80000),
      expiresOn: today, // Dia de validade inclusivo!
      customerName: 'Sem Sinal',
    })
    expect(noDepCreate.ok).toBe(true)
    if (!noDepCreate.ok) throw new Error(noDepCreate.message)

    // No próprio dia de validade (expiresOn === today), NÃO está vencida (dia inclusivo no fuso da empresa)
    const detailToday = await resA.getReservationDetail(companyAId, noDepCreate.data.reservationId)
    expect(detailToday.ok).toBe(true)
    if (!detailToday.ok) throw new Error(detailToday.message)
    expect(detailToday.data.reservation.isExpiredPending).toBe(false)
    expect(detailToday.data.reservation.displayState).toBe('open')

    // Encerrar como 'expire' no dia do vencimento deve ser bloqueado
    const prematureExpire = await resA.closeReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-premature-expire-${runSuffix}`,
      reservationId: noDepCreate.data.reservationId,
      expectedVersion: 1,
      action: 'expire',
      reason: 'Tentativa prematura no dia inclusivo',
    })
    expect(prematureExpire.ok).toBe(false)
    if (!prematureExpire.ok) expect(prematureExpire.code).toBe('validation')

    // Cancelar sem sinal funciona imediatamente e libera unidade
    const cancelNoDep = await resA.closeReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-nodep-cancel-${runSuffix}`,
      reservationId: noDepCreate.data.reservationId,
      expectedVersion: 1,
      action: 'cancel',
      reason: 'Cliente desistiu antes do sinal',
    })
    expect(cancelNoDep.ok).toBe(true)
    if (!cancelNoDep.ok) throw new Error(cancelNoDep.message)
    expect(cancelNoDep.data.releasedItemIds).toEqual([item3])
    expect(cancelNoDep.data.depositHandlingStatus).toBe('none')

    // (B) Sinal de R$ 500 -> bloqueia encerramento pendente -> devolve R$ 200 e R$ 300 -> caixa líquido 0 -> encerra
    const cashBeforeB = await finA.queryOverview(companyAId)
    if (!cashBeforeB.ok) throw new Error(cashBeforeB.message)
    const netCashBeforeB = cashBeforeB.data.cashCompany.netRegisteredMovementsCents

    const resRefund = await resA.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-ref-create-${runSuffix}`,
      items: [{ itemId: item3, expectedVersion: await getItemVersion(item3) }],
      agreedAmountCents: parseMoneyCents(150000),
      expiresOn: tomorrow,
      customerName: 'Devolução Parcial CA-07',
      initialPayment: {
        amountCents: parseMoneyCents(50000),
        effectiveDate: today,
        paymentMethod: 'pix',
      },
    })
    expect(resRefund.ok).toBe(true)
    if (!resRefund.ok) throw new Error(resRefund.message)
    const paymentId = resRefund.data.initialPaymentId!

    // Bloqueia encerramento sem tratar sinal
    const blockedClose = await resA.closeReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-ref-blocked-${runSuffix}`,
      reservationId: resRefund.data.reservationId,
      expectedVersion: 1,
      action: 'cancel',
      reason: 'Tentativa sem tratar sinal',
    })
    expect(blockedClose.ok).toBe(false)
    if (!blockedClose.ok) expect(blockedClose.code).toBe('validation')

    // Devolve R$ 200, depois R$ 300 vinculados ao mesmo recebimento
    const rf1 = await resA.recordRefund({
      companyId: companyAId,
      idempotencyKey: `neg01-ref-200-${runSuffix}`,
      reservationId: resRefund.data.reservationId,
      expectedVersion: 1,
      paymentId,
      amountCents: parseMoneyCents(20000),
      effectiveDate: today,
      paymentMethod: 'pix',
      reason: 'Primeira devolução parcial',
    })
    expect(rf1.ok).toBe(true)
    if (!rf1.ok) throw new Error(rf1.message)
    expect(rf1.data.paymentRefundableRemainingCents).toBe(30000)

    const rf2 = await resA.recordRefund({
      companyId: companyAId,
      idempotencyKey: `neg01-ref-300-${runSuffix}`,
      reservationId: resRefund.data.reservationId,
      expectedVersion: rf1.data.version,
      paymentId,
      amountCents: parseMoneyCents(30000),
      effectiveDate: today,
      paymentMethod: 'pix',
      reason: 'Segunda devolução complementar',
    })
    expect(rf2.ok).toBe(true)
    if (!rf2.ok) throw new Error(rf2.message)
    expect(rf2.data.paymentRefundableRemainingCents).toBe(0)
    expect(rf2.data.reservationNetReceivedCents).toBe(0)

    // Excesso de devolução (R$ 0,01 a mais) rejeitado
    const overRf = await resA.recordRefund({
      companyId: companyAId,
      idempotencyKey: `neg01-ref-over-${runSuffix}`,
      reservationId: resRefund.data.reservationId,
      expectedVersion: rf2.data.version,
      paymentId,
      amountCents: parseMoneyCents(1),
      effectiveDate: today,
    })
    expect(overRf.ok).toBe(false)
    if (!overRf.ok) expect(overRf.code).toBe('validation')

    // Caixa líquido volta exatamente ao valor anterior (+500 -200 -300 = 0)
    const cashAfterB = await finA.queryOverview(companyAId)
    if (!cashAfterB.ok) throw new Error(cashAfterB.message)
    expect(cashAfterB.data.cashCompany.netRegisteredMovementsCents).toBe(netCashBeforeB)

    const closeAfterRf = await resA.closeReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-ref-close-${runSuffix}`,
      reservationId: resRefund.data.reservationId,
      expectedVersion: rf2.data.version,
      action: 'cancel',
      reason: 'Sinal devolvido integralmente',
    })
    expect(closeAfterRf.ok).toBe(true)
    if (!closeAfterRf.ok) throw new Error(closeAfterRf.message)
    expect(closeAfterRf.data.depositHandlingStatus).toBe('fully_refunded')
    expect(closeAfterRf.data.releasedItemIds).toEqual([item3])

    // (C) Reserva vencida com sinal R$ 500 -> devolução parcial R$ 200 + retenção explícita R$ 300 (sem novo caixa)
    const resRet = await resA.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-ret-create-${runSuffix}`,
      items: [{ itemId: item3, expectedVersion: await getItemVersion(item3) }],
      agreedAmountCents: parseMoneyCents(150000),
      expiresOn: today,
      customerName: 'Retenção Vencida',
      initialPayment: {
        amountCents: parseMoneyCents(50000),
        effectiveDate: today,
        paymentMethod: 'pix',
      },
    })
    expect(resRet.ok).toBe(true)
    if (!resRet.ok) throw new Error(resRet.message)

    // Simula virada de dia no fuso da empresa (expires_on = yesterday)
    await pgAdmin.query(`alter table public.reservations disable trigger trg_reservations_protect_immutables`)
    try {
      await pgAdmin.query(`update public.reservations set expires_on = $1 where id = $2`, [
        yesterday,
        resRet.data.reservationId,
      ])
    } finally {
      await pgAdmin.query(`alter table public.reservations enable trigger trg_reservations_protect_immutables`)
    }

    // Reserva vencida sem tratamento aparece como 'expired_pending' e mantém unidade reservada
    const expiredDetail = await resA.getReservationDetail(companyAId, resRet.data.reservationId)
    expect(expiredDetail.ok).toBe(true)
    if (!expiredDetail.ok) throw new Error(expiredDetail.message)
    expect(expiredDetail.data.reservation.isExpiredPending).toBe(true)
    expect(expiredDetail.data.reservation.displayState).toBe('expired_pending')

    // Novo recebimento em reserva vencida é rejeitado
    const payExpired = await resA.recordPayment({
      companyId: companyAId,
      idempotencyKey: `neg01-ret-pay-expired-${runSuffix}`,
      reservationId: resRet.data.reservationId,
      expectedVersion: 1,
      amountCents: parseMoneyCents(10000),
      effectiveDate: today,
    })
    expect(payExpired.ok).toBe(false)
    if (!payExpired.ok) expect(payExpired.code).toBe('validation')

    // Conflito com revisão aberta atravessando a meia-noite: 'cancel' em reserva vencida é bloqueado (exige 'expire')
    const staleCancel = await resA.closeReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-ret-stale-cancel-${runSuffix}`,
      reservationId: resRet.data.reservationId,
      expectedVersion: 1,
      action: 'cancel',
      reason: 'Revisão de cancelamento aberta antes da virada do dia',
      retainedAmountCents: parseMoneyCents(50000),
      retentionReason: 'Tentativa obsoleta com action cancel',
    })
    expect(staleCancel.ok).toBe(false)
    if (!staleCancel.ok) {
      expect(staleCancel.code).toBe('validation')
      expect(staleCancel.message).toMatch(/encerramento de reserva vencida/i)
    }

    // Devolve R$ 200 (sobram R$ 300 a tratar)
    const rfRet = await resA.recordRefund({
      companyId: companyAId,
      idempotencyKey: `neg01-ret-rf-200-${runSuffix}`,
      reservationId: resRet.data.reservationId,
      expectedVersion: 1,
      paymentId: resRet.data.initialPaymentId!,
      amountCents: parseMoneyCents(20000),
      effectiveDate: today,
      reason: 'Acordo de devolução parcial',
    })
    expect(rfRet.ok).toBe(true)
    if (!rfRet.ok) throw new Error(rfRet.message)

    const cashCountBeforeRet = await pgAdmin.query<{ cnt: number }>(
      `select count(*)::int as cnt from public.cash_entries where company_id = $1`,
      [companyAId],
    )

    // Encerrar como vencida confirmando retenção exata de R$ 300 + motivo
    const closeRet = await resA.closeReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-ret-expire-close-${runSuffix}`,
      reservationId: resRet.data.reservationId,
      expectedVersion: rfRet.data.version,
      action: 'expire',
      reason: 'Prazo vencido sem retirada',
      retainedAmountCents: parseMoneyCents(30000),
      retentionReason: 'Retenção acordada por perda de prazo',
    })
    expect(closeRet.ok).toBe(true)
    if (!closeRet.ok) throw new Error(closeRet.message)
    expect(closeRet.data.status).toBe('expired')
    expect(closeRet.data.retainedAmountCents).toBe(30000)
    expect(closeRet.data.depositHandlingStatus).toBe('refunded_and_retained')
    expect(closeRet.data.releasedItemIds).toEqual([item3])

    // Nenhum novo movimento de caixa gerado pela retenção
    const cashCountAfterRet = await pgAdmin.query<{ cnt: number }>(
      `select count(*)::int as cnt from public.cash_entries where company_id = $1`,
      [companyAId],
    )
    expect(cashCountAfterRet.rows[0]!.cnt).toBe(cashCountBeforeRet.rows[0]!.cnt)
  })

  it('3. Concorrência, atomicidade em falha de kit, reenvio idempotente, divergência e tombstone de abandono', async () => {
    const resA = createSupabaseReservationsService(ownerAClient)

    const item4 = createdItemIdsA[3]!
    const item5 = createdItemIdsA[4]!
    const item6 = createdItemIdsA[5]!
    const v4 = await getItemVersion(item4)

    // (A) Duas reservas concorrentes na mesma unidade: estritamente 1 vence, 1 recebe item_unavailable
    const [r1, r2] = await Promise.all([
      resA.createReservation({
        companyId: companyAId,
        idempotencyKey: `neg01-race-create-1-${runSuffix}`,
        items: [{ itemId: item4, expectedVersion: v4 }],
        agreedAmountCents: parseMoneyCents(100000),
        expiresOn: nextWeek,
        customerName: 'Concorrente 1',
      }),
      resA.createReservation({
        companyId: companyAId,
        idempotencyKey: `neg01-race-create-2-${runSuffix}`,
        items: [{ itemId: item4, expectedVersion: v4 }],
        agreedAmountCents: parseMoneyCents(100000),
        expiresOn: nextWeek,
        customerName: 'Concorrente 2',
      }),
    ])
    const won = [r1, r2].filter((r) => r.ok)
    const lost = [r1, r2].filter((r) => !r.ok)
    expect(won).toHaveLength(1)
    expect(lost).toHaveLength(1)
    if (!lost[0]!.ok) {
      expect(lost[0]!.code).toBe('item_unavailable')
      expect(lost[0]!.conflictingItemIds).toContain(item4)
    }
    const winnerResId = won[0]!.ok ? won[0]!.data.reservationId : ''

    // (B) Falha em 1 unidade do kit (item5 disponível + item4 já reservado) -> rollback integral (item5 permanece available!)
    const kitFail = await resA.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg01-kit-fail-${runSuffix}`,
      items: [
        { itemId: item5, expectedVersion: await getItemVersion(item5) },
        { itemId: item4, expectedVersion: await getItemVersion(item4) },
      ],
      agreedAmountCents: parseMoneyCents(200000),
      expiresOn: nextWeek,
      initialPayment: {
        amountCents: parseMoneyCents(50000),
        effectiveDate: today,
      },
    })
    expect(kitFail.ok).toBe(false)
    if (!kitFail.ok) {
      expect(kitFail.code).toBe('item_unavailable')
      expect(kitFail.conflictingItemIds).toEqual([item4])
    }
    const item5Row = await pgAdmin.query<{ operational_status: string }>(
      `select operational_status from public.inventory_items where id = $1`,
      [item5],
    )
    expect(item5Row.rows[0]!.operational_status).toBe('available')

    // (C) Pagamentos concorrentes na mesma reserva -> 1 vence, 1 recebe version_conflict; replay idempotente funciona
    const payKey = `neg01-race-pay-1-${runSuffix}`
    const [p1, p2] = await Promise.all([
      resA.recordPayment({
        companyId: companyAId,
        idempotencyKey: payKey,
        reservationId: winnerResId,
        expectedVersion: 1,
        amountCents: parseMoneyCents(60000),
        effectiveDate: today,
      }),
      resA.recordPayment({
        companyId: companyAId,
        idempotencyKey: `neg01-race-pay-2-${runSuffix}`,
        reservationId: winnerResId,
        expectedVersion: 1,
        amountCents: parseMoneyCents(60000),
        effectiveDate: today,
      }),
    ])
    expect([p1, p2].filter((r) => r.ok)).toHaveLength(1)
    const payLost = [p1, p2].find((r) => !r.ok)
    expect(payLost).toBeDefined()
    if (payLost && !payLost.ok) {
      expect(payLost.code).toBe('version_conflict')
      expect(payLost.currentVersion).toBe(2)
    }

    // Reenvio idêntico da chave vencedora devolve replayed = true sem duplicar caixa
    const winningPayKey = p1.ok ? payKey : `neg01-race-pay-2-${runSuffix}`
    const replayPay = await resA.recordPayment({
      companyId: companyAId,
      idempotencyKey: winningPayKey,
      reservationId: winnerResId,
      expectedVersion: 1,
      amountCents: parseMoneyCents(60000),
      effectiveDate: today,
    })
    expect(replayPay.ok).toBe(true)
    if (replayPay.ok) expect(replayPay.data.replayed).toBe(true)

    // Divergência de payload na mesma chave -> idempotency_conflict (P0409)
    const divergentPay = await resA.recordPayment({
      companyId: companyAId,
      idempotencyKey: winningPayKey,
      reservationId: winnerResId,
      expectedVersion: 1,
      amountCents: parseMoneyCents(59999),
      effectiveDate: today,
    })
    expect(divergentPay.ok).toBe(false)
    if (!divergentPay.ok) expect(divergentPay.code).toBe('idempotency_conflict')

    // Reconciliação e tombstone de abandono (bloqueia chegada atrasada com command_abandoned)
    const abandonKey = `neg01-abandon-create-${runSuffix}`
    const checkNotFound = await resA.checkCommandResult(companyAId, 'create_reservation', abandonKey)
    expect(checkNotFound.ok).toBe(true)
    if (checkNotFound.ok) expect(checkNotFound.data.status).toBe('not_found')

    const abandoned = await resA.abandonCommand(companyAId, 'create_reservation', abandonKey)
    expect(abandoned.ok).toBe(true)
    if (abandoned.ok) expect(abandoned.data.outcome).toBe('abandoned')

    const lateCreate = await resA.createReservation({
      companyId: companyAId,
      idempotencyKey: abandonKey,
      items: [{ itemId: item6, expectedVersion: await getItemVersion(item6) }],
      agreedAmountCents: parseMoneyCents(50000),
      expiresOn: nextWeek,
    })
    expect(lateCreate.ok).toBe(false)
    if (!lateCreate.ok) expect(lateCreate.code).toBe('command_abandoned')
  })

  it('4. Bruto acumulado acima de Number.MAX_SAFE_INTEGER com líquido válido + unidade legada reservada sem data (entryDate = null)', async () => {
    const resBig = createSupabaseReservationsService(ownerBigClient)
    const finBig = createSupabaseFinanceService(ownerBigClient)

    // Reserva no limite seguro MoneyCents (9007199254740991) com sinal = MAX_SAFE_CENTS
    const createdBig = await resBig.createReservation({
      companyId: companyBigId,
      idempotencyKey: `neg01-big-create-${runSuffix}`,
      items: [{ itemId: bigItemId, expectedVersion: bigItemVersion }],
      agreedAmountCents: parseMoneyCents(MAX_SAFE_CENTS),
      expiresOn: nextWeek,
      customerName: 'Ciclo BigInt',
      initialPayment: {
        amountCents: parseMoneyCents(MAX_SAFE_CENTS),
        effectiveDate: today,
        paymentMethod: 'bank_transfer',
      },
    })
    expect(createdBig.ok).toBe(true)
    if (!createdBig.ok) throw new Error(createdBig.message)

    // Devolve integralmente MAX_SAFE_CENTS (líquido volta a 0)
    const rfBig = await resBig.recordRefund({
      companyId: companyBigId,
      idempotencyKey: `neg01-big-rf-${runSuffix}`,
      reservationId: createdBig.data.reservationId,
      expectedVersion: 1,
      paymentId: createdBig.data.initialPaymentId!,
      amountCents: parseMoneyCents(MAX_SAFE_CENTS),
      effectiveDate: today,
      reason: 'Estorno total ciclo 1',
    })
    expect(rfBig.ok).toBe(true)
    if (!rfBig.ok) throw new Error(rfBig.message)
    expect(rfBig.data.reservationTotalRefundedCents).toBe(9007199254740991n)
    expect(rfBig.data.reservationNetReceivedCents).toBe(0)

    // Recebe mais 2 centavos -> bruto recebido = 9007199254740993n (ímpar acima de 2^53-1!), líquido = 2
    const pay2 = await resBig.recordPayment({
      companyId: companyBigId,
      idempotencyKey: `neg01-big-pay2-${runSuffix}`,
      reservationId: createdBig.data.reservationId,
      expectedVersion: rfBig.data.version,
      amountCents: parseMoneyCents(2),
      effectiveDate: today,
      paymentKind: 'complement',
      paymentMethod: 'pix',
    })
    expect(pay2.ok).toBe(true)
    if (!pay2.ok) throw new Error(pay2.message)
    expect(pay2.data.totalReceivedCents).toBe(9007199254740993n)
    expect(pay2.data.totalRefundedCents).toBe(9007199254740991n)
    expect(pay2.data.netReceivedCents).toBe(2)
    expect(pay2.data.remainingAgreedCents).toBe(9007199254740989)

    // Confirma leitura exata no detalhe, na lista e nos totais do Financeiro
    const detailBig = await resBig.getReservationDetail(companyBigId, createdBig.data.reservationId)
    expect(detailBig.ok).toBe(true)
    if (!detailBig.ok) throw new Error(detailBig.message)
    expect(detailBig.data.reservation.totalReceivedCents).toBe(9007199254740993n)
    expect(detailBig.data.reservation.totalRefundedCents).toBe(9007199254740991n)
    expect(detailBig.data.reservation.netReceivedCents).toBe(2)

    const finBigOv = await finBig.queryOverview(companyBigId)
    expect(finBigOv.ok).toBe(true)
    if (!finBigOv.ok) throw new Error(finBigOv.message)
    expect(finBigOv.data.cashCompany.totalInflowsCents).toBe(9007199254740993n)
    expect(finBigOv.data.cashCompany.totalOutflowsCents).toBe(9007199254740991n)
    expect(finBigOv.data.cashCompany.netRegisteredMovementsCents).toBe(2n)
    expect(finBigOv.data.cashFiltered.byOrigin.reservation_receipt).toBe(9007199254740993n)
    expect(finBigOv.data.cashFiltered.byOrigin.reservation_refund).toBe(9007199254740991n)

    // Insere unidade legada reservada sem origem e SEM entry_date (null)
    const legRes = await pgAdmin.query<{ id: string; version: number }>(
      `
        insert into public.inventory_items (
          company_id, sku, category, title, condition, operational_status,
          entry_date, recorded_by_source, created_by
        )
        values (
          $1, $2, 'GPU', 'GPU Legada Reservada Sem Data', 'used', 'reserved',
          null, 'migration', null
        )
        returning id, version
      `,
      [companyBigId, `LEG-${runSuffix.slice(-6)}`],
    )
    const legacyItemId = legRes.rows[0]!.id

    const listBig = await resBig.listReservations(companyBigId)
    expect(listBig.ok).toBe(true)
    if (!listBig.ok) throw new Error(listBig.message)
    expect(listBig.data.totals.unlinkedLegacyReservedItemCount).toBe(1)
    expect(listBig.data.legacyReservedItems).toHaveLength(1)
    expect(listBig.data.legacyReservedItems[0]!.itemId).toBe(legacyItemId)
    expect(listBig.data.legacyReservedItems[0]!.entryDate).toBeNull()

    // Tentar reservar a unidade legada reservada deve ser bloqueado (item_unavailable)
    const tryLegacy = await resBig.createReservation({
      companyId: companyBigId,
      idempotencyKey: `neg01-try-legacy-${runSuffix}`,
      items: [{ itemId: legacyItemId, expectedVersion: legRes.rows[0]!.version }],
      agreedAmountCents: parseMoneyCents(50000),
      expiresOn: nextWeek,
    })
    expect(tryLegacy.ok).toBe(false)
    if (!tryLegacy.ok) expect(tryLegacy.code).toBe('item_unavailable')
  })

  it('5. Isolamento por empresa, vínculo revogado, sem vínculo, anônimo e bloqueio de mutação direta via tabela', async () => {
    const resB = createSupabaseReservationsService(ownerBClient)
    const resRev = createSupabaseReservationsService(revokedClient)
    const resUnl = createSupabaseReservationsService(unlinkedClient)
    const resAnon = createSupabaseReservationsService(anonClient)

    for (const svc of [resB, resRev, resUnl, resAnon]) {
      const listBlocked = await svc.listReservations(companyAId)
      expect(listBlocked.ok).toBe(false)
      if (!listBlocked.ok) {
        expect(['forbidden', 'session_expired']).toContain(listBlocked.code)
      }

      const createBlocked = await svc.createReservation({
        companyId: companyAId,
        idempotencyKey: `neg01-sec-${runSuffix}-${Math.random()}`,
        items: [{ itemId: createdItemIdsA[5]!, expectedVersion: 1 }],
        agreedAmountCents: parseMoneyCents(10000),
        expiresOn: nextWeek,
      })
      expect(createBlocked.ok).toBe(false)
      if (!createBlocked.ok) {
        expect(['forbidden', 'session_expired']).toContain(createBlocked.code)
      }
    }

    // Mutação direta em tabelas NEG-01 pelo próprio dono via PostgREST é bloqueada por grants/RLS
    const directInsert = await ownerAClient.from('reservations').insert({
      company_id: companyAId,
      agreed_amount_cents: 10000,
      expires_on: nextWeek,
      command_execution_id: '00000000-0000-0000-0000-000000000000',
    })
    expect(directInsert.error).not.toBeNull()

    // Empresa B não enxerga linhas da Empresa A via SELECT direto
    const crossSelect = await ownerBClient
      .from('reservations')
      .select('id')
      .eq('company_id', companyAId)
    expect(crossSelect.error).toBeNull()
    expect(crossSelect.data).toEqual([])
  })

  it('6. Consulta pontual por IDs (getEligibleItemsByIds) alcança unidade antiga além da página 1 e separa indisponível/outra empresa de erro', async () => {
    const resA = createSupabaseReservationsService(ownerAClient)
    const resB = createSupabaseReservationsService(ownerBClient)

    // Semeia 28 unidades disponíveis adicionais na Empresa A (ultrapassando a janela padrão de 25)
    const acqA = createSupabaseAcquisitionsService(ownerAClient)
    const batchRes = await acqA.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `neg01-batch-28-${runSuffix}`,
      acquisitionType: 'lot',
      title: `Lote Paginação 28 ${runSuffix}`,
      competenceDate: today,
      contractedAmountCents: parseMoneyCents(280000),
      allocationMode: 'manual',
      items: Array.from({ length: 28 }, (_, idx) => ({
        title: `Unidade Paginada #${String(idx + 1).padStart(2, '0')}`,
        category: 'RAM',
        condition: 'used' as const,
        allocated_cost_cents: parseMoneyCents(10000),
      })),
    })
    expect(batchRes.ok).toBe(true)
    if (!batchRes.ok) throw new Error(batchRes.message)

    const batchIds = batchRes.data.items.map((item) => item.id)
    await pgAdmin.query(
      `update public.inventory_items set operational_status = 'available' where company_id = $1 and id = any($2::uuid[])`,
      [companyAId, batchIds],
    )

    // Confirma que queryEligibleItems respeita limit explicitamente (ex.: limit = 10)
    const pageSmall = await resA.queryEligibleItems(companyAId, { page: 0, limit: 10 })
    expect(pageSmall.ok).toBe(true)
    if (!pageSmall.ok) throw new Error(pageSmall.message)
    expect(pageSmall.data.limit).toBe(10)
    expect(pageSmall.data.items).toHaveLength(10)
    expect(pageSmall.data.hasMore).toBe(true)

    // A última unidade (fora da página 1) + 1 unidade reservada (item4) + 1 unidade da Empresa BigInt + 1 UUID inexistente
    const deepEligibleId = batchIds[batchIds.length - 1]!
    const alreadyReservedId = createdItemIdsA[3]!
    const missingId = '99999999-9999-4999-8999-999999999999'

    const lookup = await resA.getEligibleItemsByIds(companyAId, [
      deepEligibleId,
      alreadyReservedId,
      bigItemId, // pertence à outra empresa — nunca pode vazar!
      missingId,
    ])
    expect(lookup.ok).toBe(true)
    if (!lookup.ok) throw new Error(lookup.message)
    expect(lookup.data.items).toHaveLength(1)
    expect(lookup.data.items[0]!.item.id).toBe(deepEligibleId)
    expect(lookup.data.items[0]!.isAvailable).toBe(true)
    expect(lookup.data.unavailableItemIds).toEqual([alreadyReservedId, bigItemId, missingId])

    // Empresa B tentando consultar IDs da Empresa A recebe forbidden (diferenciado de unavailableItemIds)
    const blocked = await resB.getEligibleItemsByIds(companyAId, [deepEligibleId])
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.code).toBe('forbidden')
  })
})
