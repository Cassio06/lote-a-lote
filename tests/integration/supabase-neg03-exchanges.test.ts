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

describe('NEG-03 · Trocas rastreáveis, rateio, volta, linhagem multi-salto, kit, concorrência e RLS no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `neg03-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `neg03-owner-b-${runSuffix}@exemplo.invalid`
  const revokedEmail = `neg03-revogado-${runSuffix}@exemplo.invalid`
  const password = `SenhaNeg03!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let ownerAClient: SupabaseClient
  let ownerBClient: SupabaseClient
  let revokedClient: SupabaseClient
  let anonClient: SupabaseClient

  let companyAId = ''
  let companyBId = ''
  let ownerAUserId = ''
  let ownerBUserId = ''
  let revokedUserId = ''

  let today = ''
  let tomorrow = ''

  async function createAvailableUnit(
    label: string,
    costCents: number | null,
    directRepairCents = 0,
    entryDateOverride?: string,
  ): Promise<{ itemId: string; sku: string; version: number; acquisitionId: string; entryDate: string }> {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)
    const entryDate = entryDateOverride ?? shiftIsoDate(today, -30)
    const inspectionDate = entryDate > shiftIsoDate(today, -20) ? entryDate : shiftIsoDate(today, -20)

    const acq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `neg03-acq-${label}-${runSuffix}`,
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
          listed_price_cents: cents(150000),
        },
      ],
    })
    if (!acq.ok) {
      throw new Error(`Falha ao criar aquisição ${label}: ${acq.message}`)
    }
    const item = acq.data.items[0]!
    const insp = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `neg03-insp-${label}-${runSuffix}`,
      itemId: item.id,
      expectedVersion: 1,
      recordKind: directRepairCents > 0 ? 'maintenance_complete' : 'inspection',
      businessDate: inspectionDate,
      summary: directRepairCents > 0 ? `Reparo pré-venda ${label}` : `Triagem ${label}`,
      targetStatus: 'available',
      directCostCents: directRepairCents > 0 ? cents(directRepairCents) : null,
      costDescription: directRepairCents > 0 ? `Reparo ${label}` : null,
    })
    if (!insp.ok) {
      throw new Error(`Falha na triagem ${label}: ${insp.message}`)
    }
    return {
      itemId: item.id,
      sku: item.sku,
      version: insp.data.version,
      acquisitionId: acq.data.acquisitionId,
      entryDate,
    }
  }

  async function createLotUnits(
    label: string,
    items: readonly { readonly category: string; readonly title: string; readonly costCents: number }[],
    entryDateOverride?: string,
  ): Promise<{
    acquisitionId: string
    entryDate: string
    units: { itemId: string; sku: string; version: number }[]
  }> {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)
    const entryDate = entryDateOverride ?? shiftIsoDate(today, -35)
    const totalCost = items.reduce((acc, it) => acc + it.costCents, 0)

    const acq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `neg03-lot-${label}-${runSuffix}`,
      acquisitionType: 'lot',
      title: `Lote ${label}`,
      competenceDate: entryDate,
      contractedAmountCents: cents(totalCost),
      allocationMode: 'manual',
      items: items.map((it) => ({
        category: it.category,
        title: it.title,
        condition: 'used',
        allocated_cost_cents: cents(it.costCents),
        listed_price_cents: cents(it.costCents + 30000),
      })),
    })
    if (!acq.ok) {
      throw new Error(`Falha ao criar lote ${label}: ${acq.message}`)
    }

    const units: { itemId: string; sku: string; version: number }[] = []
    for (let i = 0; i < acq.data.items.length; i += 1) {
      const created = acq.data.items[i]!
      const insp = await invService.recordTechnicalEvent!({
        companyId: companyAId,
        idempotencyKey: `neg03-lot-insp-${label}-${i}-${runSuffix}`,
        itemId: created.id,
        expectedVersion: 1,
        recordKind: 'inspection',
        businessDate: entryDate,
        summary: `Triagem ${label} #${i + 1}`,
        targetStatus: 'available',
      })
      if (!insp.ok) {
        throw new Error(`Falha na triagem do lote ${label}: ${insp.message}`)
      }
      units.push({
        itemId: created.id,
        sku: created.sku,
        version: insp.data.version,
      })
    }

    return { acquisitionId: acq.data.acquisitionId, entryDate, units }
  }

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    pgAdmin = new PgClient({ connectionString: databaseUrl })
    await pgAdmin.connect()

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `NEG03 Empresa A ${runSuffix}`,
    })
    companyAId = provA.company.id
    ownerAUserId = provA.userId

    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `NEG03 Empresa B ${runSuffix}`,
    })
    companyBId = provB.company.id
    ownerBUserId = provB.userId

    const revokedCreated = await adminClient.auth.admin.createUser({
      email: revokedEmail,
      password,
      email_confirm: true,
    })
    if (revokedCreated.error || !revokedCreated.data.user) {
      throw new Error(`Falha ao criar usuário revogado: ${revokedCreated.error?.message}`)
    }
    revokedUserId = revokedCreated.data.user.id
    await pgAdmin.query(
      `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'operator', 'revoked')`,
      [companyAId, revokedUserId],
    )

    ownerAClient = createPublicClient(supabaseUrl, publishableKey)
    const signA = await ownerAClient.auth.signInWithPassword({ email: ownerAEmail, password })
    if (signA.error) throw new Error(`Login A falhou: ${signA.error.message}`)

    ownerBClient = createPublicClient(supabaseUrl, publishableKey)
    const signB = await ownerBClient.auth.signInWithPassword({ email: ownerBEmail, password })
    if (signB.error) throw new Error(`Login B falhou: ${signB.error.message}`)

    revokedClient = createPublicClient(supabaseUrl, publishableKey)
    const signRev = await revokedClient.auth.signInWithPassword({ email: revokedEmail, password })
    if (signRev.error) throw new Error(`Login revogado falhou: ${signRev.error.message}`)

    anonClient = createPublicClient(supabaseUrl, publishableKey)

    const todayRes = await pgAdmin.query<{ today: string }>(
      `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
    )
    today = todayRes.rows[0]!.today
    tomorrow = shiftIsoDate(today, 1)
  })

  afterAll(async () => {
    try {
      await ownerAClient?.auth.signOut()
      await ownerBClient?.auth.signOut()
      await revokedClient?.auth.signOut()
      if (companyAId || companyBId) {
        const companyIds = [companyAId, companyBId].filter(Boolean)
        await pgAdmin.query(`delete from public.cash_entries where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.exchange_boot_settlements where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.exchange_origin_allocations where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.exchange_lines where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.sale_charge_settlements where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.sale_receipts where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.sale_charges where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.sale_installments where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.sale_carried_reservation_payments where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.sale_lines where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.sales where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.reservation_refunds where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.reservation_payments where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.reservation_installments where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.reservation_items where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.reservations where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.financial_settlements where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.financial_obligations where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.item_cost_entries where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.inventory_item_events where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`update public.inventory_items set origin_exchange_id = null, chain_depth = 0 where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.exchanges where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.inventory_items where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.acquisitions where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from internal.command_executions where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from internal.company_sku_counters where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.company_memberships where company_id = any($1::uuid[])`, [companyIds])
        await pgAdmin.query(`delete from public.companies where id = any($1::uuid[])`, [companyIds])
      }
      for (const uid of [ownerAUserId, ownerBUserId, revokedUserId].filter(Boolean)) {
        await adminClient.auth.admin.deleteUser(uid)
      }
    } catch {
      // ignora limpeza parcial de ambiente efêmero
    } finally {
      await pgAdmin?.end()
    }
  })

  it('CA-51: troca 1:1 com volta em data efetiva independente da troca, sem nova aquisição, e revenda em mês posterior fechando lucro e caixa ao centavo', async () => {
    const exService = createSupabaseExchangesService(ownerAClient)
    const saleService = createSupabaseSalesService(ownerAClient)
    const finService = createSupabaseFinanceService(ownerAClient)
    const acqService = createSupabaseAcquisitionsService(ownerAClient)

    const acqCountBefore = await pgAdmin.query<{ c: string }>(
      `select count(*)::text as c from public.acquisitions where company_id = $1`,
      [companyAId],
    )

    const exchangeDate = monthDayRelative(today, -2, 10)
    const bootEffectiveDate = monthDayRelative(today, -2, 14) // independente da exchangeDate!
    const resaleDate = monthDayRelative(today, -1, 18)

    const unit = await createAvailableUnit('CA51', 100000, 0, monthDayRelative(today, -2, 2))

    // Revisão autoritativa no servidor
    const rev = await exService.reviewExchange({
      companyId: companyAId,
      exchangeDate,
      allocationMode: 'proportional',
      deliveredItems: [
        { itemId: unit.itemId, expectedVersion: unit.version, agreedValueCents: cents(110000) },
      ],
      receivedItems: [
        {
          sku: `CA51-REC-${runSuffix}`,
          category: 'GPU',
          title: 'RTX 4060 CA-51',
          condition: 'like_new',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(80000),
          listedPriceCents: cents(95000),
        },
      ],
      boot: { kind: 'received_now', amountCents: cents(30000), effectiveDate: bootEffectiveDate },
    })
    expect(rev.ok).toBe(true)
    if (!rev.ok) return
    expect(rev.data.canConfirm).toBe(true)
    expect(rev.data.breakdown?.originCostBasisTotalCents).toBe(100000)
    expect(rev.data.breakdown?.bootReceivedCents).toBe(30000)
    expect(rev.data.breakdown?.bootEffectiveDate).toBe(bootEffectiveDate)
    expect(rev.data.breakdown?.carriedCostBasisTotalCents).toBe(70000)
    expect(rev.data.breakdown?.recognizedProfitOnExchangeCents).toBe(0)

    // Confirma troca
    const conf = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-ca51-conf-${runSuffix}`,
      exchangeDate,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [
        {
          itemId: unit.itemId,
          expectedVersion: unit.version,
          expectedOriginCostBasisCents: cents(100000),
          agreedValueCents: cents(110000),
        },
      ],
      receivedItems: [
        {
          sku: `CA51-REC-${runSuffix}`,
          category: 'GPU',
          title: 'RTX 4060 CA-51',
          condition: 'like_new',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(80000),
          listedPriceCents: cents(95000),
        },
      ],
      boot: {
        kind: 'received_now',
        amountCents: cents(30000),
        effectiveDate: bootEffectiveDate,
        paymentMethod: 'pix',
      },
      counterpartyName: 'Parceiro CA-51',
    })
    expect(conf.ok).toBe(true)
    if (!conf.ok) return

    expect(conf.data.replayed).toBe(false)
    expect(conf.data.cashInflowCents).toBe(30000)
    expect(conf.data.recoveryDeltaOnExchangeCents).toBe(30000)
    expect(conf.data.remainingCostToRecoverCents).toBe(70000)
    expect(conf.data.recognizedRevenueOnExchangeCents).toBe(0)
    expect(conf.data.recognizedProfitOnExchangeCents).toBe(0)
    expect(conf.data.boot.effectiveDate).toBe(bootEffectiveDate)
    expect(conf.data.boot.cashEntryId).toBeTruthy()
    expect(conf.data.receivedItems[0]!.carriedCostBasisCents).toBe(70000)
    expect(conf.data.receivedItems[0]!.originAcquisitionId).toBe(unit.acquisitionId)

    // Nenhuma nova aquisição criada e EST-01 não reconta a peça recebida como item original da compra
    const acqCountAfter = await pgAdmin.query<{ c: string }>(
      `select count(*)::text as c from public.acquisitions where company_id = $1`,
      [companyAId],
    )
    expect(Number(acqCountAfter.rows[0]!.c)).toBe(Number(acqCountBefore.rows[0]!.c) + 1)

    const acqDetail = await acqService.getAcquisitionDetail(companyAId, unit.acquisitionId)
    expect(acqDetail.ok).toBe(true)
    if (acqDetail.ok) {
      expect(acqDetail.data.items).toHaveLength(1)
      expect(acqDetail.data.items[0]!.id).toBe(unit.itemId)
    }

    // Financeiro enxerga exatamente 1 entrada exchange_boot_receipt de R$ 300 na bootEffectiveDate (nunca valor comercial!)
    const fin = await finService.queryOverview(companyAId, {
      origin: 'exchange_boot_receipt',
      dateFrom: bootEffectiveDate,
      dateTo: bootEffectiveDate,
    })
    expect(fin.ok).toBe(true)
    if (fin.ok) {
      const bootEntry = fin.data.cashEntries.find((e) => e.id === conf.data.boot.cashEntryId)
      expect(bootEntry).toBeDefined()
      expect(bootEntry?.amountCents).toBe(30000)
      expect(bootEntry?.effectiveDate).toBe(bootEffectiveDate)
      expect(bootEntry?.originExchangeId).toBe(conf.data.exchangeId)
    }

    // Revende a peça recebida em outro mês por R$ 900 à vista -> lucro R$ 200 somente no mês da revenda!
    const receivedItem = conf.data.receivedItems[0]!
    const sale = await saleService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg03-ca51-sale-${runSuffix}`,
      deliveryDate: resaleDate,
      items: [
        {
          itemId: receivedItem.itemId,
          expectedVersion: receivedItem.version,
          grossAmountCents: cents(90000),
        },
      ],
      initialReceipt: {
        grossAmountCents: cents(90000),
        effectiveDate: resaleDate,
        paymentMethod: 'pix',
      },
    })
    expect(sale.ok).toBe(true)
    if (!sale.ok) return
    expect(sale.data.profitCents).toBe(20000)

    const saleDetail = await saleService.getSaleDetail(companyAId, sale.data.saleId)
    expect(saleDetail.ok).toBe(true)
    if (saleDetail.ok) {
      expect(saleDetail.data.lines[0]!.costOrigin).toBe('exchange_carried_cost')
      expect(saleDetail.data.lines[0]!.originExchangeId).toBe(conf.data.exchangeId)
      expect(saleDetail.data.lines[0]!.allocatedCostCents).toBe(70000)
      expect(saleDetail.data.lines[0]!.profitCents).toBe(20000)
    }

    const detail = await exService.getExchangeDetail(companyAId, conf.data.exchangeId)
    expect(detail.ok).toBe(true)
    if (!detail.ok) return
    expect(detail.data.exchange.resaleStatus).toBe('fully_resold')
    expect(detail.data.exchange.accumulatedRealizedProfitCents).toBe(20000n)
    expect(detail.data.lineage.summary.totalBootCashReceivedCents).toBe(30000n)
    expect(detail.data.lineage.summary.totalSaleCashCollectedCents).toBe(90000n)
    expect(detail.data.lineage.summary.totalCashCollectedCents).toBe(120000n)
    expect(detail.data.lineage.summary.accumulatedRealizedProfitCents).toBe(20000n)
    expect(detail.data.lineage.summary.isChainClosed).toBe(true)
    expect(detail.data.lineage.cashEvents).toHaveLength(2)
    expect(detail.data.lineage.cashEvents[0]!.effectiveDate).toBe(bootEffectiveDate)
    expect(detail.data.lineage.cashEvents[1]!.effectiveDate).toBe(resaleDate)
  })

  it('CA-09 (2:2 proporcional + ajuste manual): centavos exatos, revendas em meses distintos, lucro por competência e fechamento total de R$ 975,00', async () => {
    const exService = createSupabaseExchangesService(ownerAClient)
    const saleService = createSupabaseSalesService(ownerAClient)

    const exchangeDate = monthDayRelative(today, -3, 10)
    const resaleMonth1 = monthDayRelative(today, -2, 12)
    const resaleMonth2 = monthDayRelative(today, -1, 15)

    const lot = await createLotUnits(
      'CA09-PROP',
      [
        { category: 'GPU', title: 'GPU A CA-09', costCents: 120000 },
        { category: 'PSU', title: 'Fonte A CA-09', costCents: 30000 },
      ],
      monthDayRelative(today, -3, 2),
    )

    const conf = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-ca09-prop-${runSuffix}`,
      exchangeDate,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [
        { itemId: lot.units[0]!.itemId, expectedVersion: lot.units[0]!.version, agreedValueCents: cents(200000) },
        { itemId: lot.units[1]!.itemId, expectedVersion: lot.units[1]!.version, agreedValueCents: cents(35000) },
      ],
      receivedItems: [
        {
          sku: `CA09-GPUB-${runSuffix}`,
          category: 'GPU',
          title: 'GPU B CA-09',
          condition: 'like_new',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(160000),
        },
        {
          sku: `CA09-PSUB-${runSuffix}`,
          category: 'PSU',
          title: 'Fonte B CA-09',
          condition: 'like_new',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(20000),
        },
      ],
      boot: { kind: 'received_now', amountCents: cents(55000), effectiveDate: exchangeDate, paymentMethod: 'pix' },
    })
    expect(conf.ok).toBe(true)
    if (!conf.ok) return

    // Rateio proporcional exato de CA-09:
    // GPU B: custo 1333.33, volta 488.89, carregado 844.44
    // Fonte B: custo 166.67, volta 61.11, carregado 105.56
    const gpuB = conf.data.receivedItems[0]!
    const psuB = conf.data.receivedItems[1]!
    expect(gpuB.allocatedOriginCostCents).toBe(133333)
    expect(gpuB.allocatedBootReceivedCents).toBe(48889)
    expect(gpuB.carriedCostBasisCents).toBe(84444)
    expect(psuB.allocatedOriginCostCents).toBe(16667)
    expect(psuB.allocatedBootReceivedCents).toBe(6111)
    expect(psuB.carriedCostBasisCents).toBe(10556)
    expect(conf.data.cashInflowCents).toBe(55000)

    // Revende GPU B no mês 1 por R$ 1.700,00 -> lucro R$ 855,56; Fonte B segue em estoque
    const saleGpu = await saleService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg03-ca09-salegpu-${runSuffix}`,
      deliveryDate: resaleMonth1,
      items: [{ itemId: gpuB.itemId, expectedVersion: gpuB.version, grossAmountCents: cents(170000) }],
      initialReceipt: { grossAmountCents: cents(170000), effectiveDate: resaleMonth1, paymentMethod: 'pix' },
    })
    expect(saleGpu.ok).toBe(true)
    if (!saleGpu.ok) return
    expect(saleGpu.data.profitCents).toBe(85556)

    const partialDetail = await exService.getExchangeDetail(companyAId, conf.data.exchangeId)
    expect(partialDetail.ok).toBe(true)
    if (partialDetail.ok) {
      expect(partialDetail.data.exchange.resaleStatus).toBe('partially_resold')
      expect(partialDetail.data.exchange.resoldUnitCount).toBe(1)
      expect(partialDetail.data.exchange.inStockUnitCount).toBe(1)
      expect(partialDetail.data.lineage.summary.totalCashCollectedCents).toBe(225000n)
      expect(partialDetail.data.lineage.summary.currentInStockCarriedCostTotalCents).toBe(10556n)
      expect(partialDetail.data.lineage.summary.isChainClosed).toBe(false)
    }

    // Revende Fonte B no mês 2 por R$ 225,00 -> lucro R$ 119,44; total cadeia R$ 975,00
    const salePsu = await saleService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg03-ca09-salepsu-${runSuffix}`,
      deliveryDate: resaleMonth2,
      items: [{ itemId: psuB.itemId, expectedVersion: psuB.version, grossAmountCents: cents(22500) }],
      initialReceipt: { grossAmountCents: cents(22500), effectiveDate: resaleMonth2, paymentMethod: 'pix' },
    })
    expect(salePsu.ok).toBe(true)
    if (!salePsu.ok) return
    expect(salePsu.data.profitCents).toBe(11944)

    const fullDetail = await exService.getExchangeDetail(companyAId, conf.data.exchangeId)
    expect(fullDetail.ok).toBe(true)
    if (!fullDetail.ok) return
    expect(fullDetail.data.exchange.resaleStatus).toBe('fully_resold')
    expect(fullDetail.data.lineage.summary.accumulatedRealizedProfitCents).toBe(97500n)
    expect(fullDetail.data.lineage.summary.realizedProfitByMonth).toHaveLength(2)
    expect(fullDetail.data.lineage.summary.realizedProfitByMonth[0]!.realizedProfitCents).toBe(85556n)
    expect(fullDetail.data.lineage.summary.realizedProfitByMonth[1]!.realizedProfitCents).toBe(11944n)
    expect(fullDetail.data.lineage.summary.isChainClosed).toBe(true)

    // Ajuste manual explícito na conferência (fechando exato) + bloqueio quando não fecha ou não confirma
    const lotMan = await createLotUnits(
      'CA09-MAN',
      [
        { category: 'GPU', title: 'GPU Man A', costCents: 100000 },
        { category: 'PSU', title: 'PSU Man A', costCents: 50000 },
      ],
      shiftIsoDate(today, -20),
    )

    const mismatch = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-man-bad-${runSuffix}`,
      exchangeDate: shiftIsoDate(today, -10),
      allocationMode: 'manual',
      allocationConfirmedByUser: true,
      deliveredItems: [
        { itemId: lotMan.units[0]!.itemId, expectedVersion: lotMan.units[0]!.version, agreedValueCents: cents(100000) },
        { itemId: lotMan.units[1]!.itemId, expectedVersion: lotMan.units[1]!.version, agreedValueCents: cents(50000) },
      ],
      receivedItems: [
        {
          sku: `MAN-BAD1-${runSuffix}`,
          category: 'GPU',
          title: 'GPU Man B1',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(100000),
          allocatedOriginCostCents: cents(100000),
          allocatedBootReceivedCents: cents(10000),
        },
        {
          sku: `MAN-BAD2-${runSuffix}`,
          category: 'PSU',
          title: 'PSU Man B2',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(50000),
          allocatedOriginCostCents: cents(49999), // falta 1 centavo!
          allocatedBootReceivedCents: cents(10000),
        },
      ],
      boot: { kind: 'received_now', amountCents: cents(20000), effectiveDate: shiftIsoDate(today, -10) },
    })
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) expect(mismatch.code).toBe('allocation_mismatch')

    const manOk = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-man-ok-${runSuffix}`,
      exchangeDate: shiftIsoDate(today, -10),
      allocationMode: 'manual',
      allocationConfirmedByUser: true,
      deliveredItems: [
        { itemId: lotMan.units[0]!.itemId, expectedVersion: lotMan.units[0]!.version, agreedValueCents: cents(100000) },
        { itemId: lotMan.units[1]!.itemId, expectedVersion: lotMan.units[1]!.version, agreedValueCents: cents(50000) },
      ],
      receivedItems: [
        {
          sku: `MAN-OK1-${runSuffix}`,
          category: 'GPU',
          title: 'GPU Man OK1',
          condition: 'used',
          initialOperationalStatus: 'pending_inspection',
          agreedValueCents: cents(100000),
          allocatedOriginCostCents: cents(120000),
          allocatedBootReceivedCents: cents(15000),
        },
        {
          sku: `MAN-OK2-${runSuffix}`,
          category: 'PSU',
          title: 'PSU Man OK2',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(50000),
          allocatedOriginCostCents: cents(30000),
          allocatedBootReceivedCents: cents(5000),
        },
      ],
      boot: { kind: 'received_now', amountCents: cents(20000), effectiveDate: shiftIsoDate(today, -10) },
    })
    expect(manOk.ok).toBe(true)
    if (manOk.ok) {
      expect(manOk.data.allocationMode).toBe('manual')
      expect(manOk.data.receivedItems[0]!.carriedCostBasisCents).toBe(105000)
      expect(manOk.data.receivedItems[1]!.carriedCostBasisCents).toBe(25000)
    }
  })

  it('Mais de um salto (2 trocas encadeadas + reparo EST-03 pós-troca) + 1:1 sem aquisição (origin_acquisition_id NULL) + kit exclusivo vs kit misto + parcelas + sinal reaproveitado NEG-01', async () => {
    const exService = createSupabaseExchangesService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)
    const resService = createSupabaseReservationsService(ownerAClient)
    const saleService = createSupabaseSalesService(ownerAClient)

    // --- 1. Cadeia de 2 saltos com custos diretos EST-03 em cada etapa ---
    const u0 = await createAvailableUnit('HOP0', 100000, 10000, shiftIsoDate(today, -45))
    // Salto 1: custo origem = 1000 + 100 = 1100; volta = 300 -> carregado = 800
    const hop1 = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-hop1-${runSuffix}`,
      exchangeDate: shiftIsoDate(today, -30),
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: u0.itemId, expectedVersion: u0.version, agreedValueCents: cents(120000) }],
      receivedItems: [
        {
          sku: `HOP1-ITEM-${runSuffix}`,
          category: 'GPU',
          title: 'GPU Salto 1',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(90000),
        },
      ],
      boot: { kind: 'received_now', amountCents: cents(30000), effectiveDate: shiftIsoDate(today, -29) },
    })
    expect(hop1.ok).toBe(true)
    if (!hop1.ok) return
    const itemHop1 = hop1.data.receivedItems[0]!
    expect(itemHop1.chainDepth).toBe(1)
    expect(itemHop1.carriedCostBasisCents).toBe(80000)

    // Reparo EST-03 pós-troca de R$ 50 na unidade do Salto 1
    const rep1 = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `neg03-hop1-rep-${runSuffix}`,
      itemId: itemHop1.itemId,
      expectedVersion: itemHop1.version,
      recordKind: 'maintenance_complete',
      targetStatus: 'available',
      businessDate: shiftIsoDate(today, -25),
      summary: 'Pasta térmica salto 1',
      directCostCents: cents(5000),
      costDescription: 'Manutenção salto 1',
    })
    expect(rep1.ok).toBe(true)
    if (!rep1.ok) return

    // Salto 2: custo origem = 800 + 50 = 850; volta = 200 -> carregado = 650
    const hop2 = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-hop2-${runSuffix}`,
      exchangeDate: shiftIsoDate(today, -20),
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [
        {
          itemId: itemHop1.itemId,
          expectedVersion: rep1.data.version,
          expectedOriginCostBasisCents: cents(85000),
          agreedValueCents: cents(95000),
        },
      ],
      receivedItems: [
        {
          sku: `HOP2-ITEM-${runSuffix}`,
          category: 'GPU',
          title: 'GPU Salto 2',
          condition: 'like_new',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(75000),
        },
      ],
      boot: { kind: 'received_now', amountCents: cents(20000), effectiveDate: shiftIsoDate(today, -19) },
    })
    expect(hop2.ok).toBe(true)
    if (!hop2.ok) return
    const itemHop2 = hop2.data.receivedItems[0]!
    expect(itemHop2.chainDepth).toBe(2)
    expect(itemHop2.originAcquisitionId).toBe(u0.acquisitionId)
    expect(itemHop2.carriedCostBasisCents).toBe(65000)

    // Reparo EST-03 pós-troca de R$ 25 na unidade do Salto 2
    const rep2 = await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `neg03-hop2-rep-${runSuffix}`,
      itemId: itemHop2.itemId,
      expectedVersion: itemHop2.version,
      recordKind: 'maintenance_complete',
      targetStatus: 'available',
      businessDate: shiftIsoDate(today, -15),
      summary: 'Limpeza salto 2',
      directCostCents: cents(2500),
      costDescription: 'Manutenção salto 2',
    })
    expect(rep2.ok).toBe(true)
    if (!rep2.ok) return

    // Reserva NEG-01 com sinal de R$ 200 -> conversão em venda NEG-02 por R$ 900 com 2 parcelas em meses distintos!
    const depositDate = shiftIsoDate(today, -12)
    const saleDeliveryDate = shiftIsoDate(today, -10)
    const installment1Date = shiftIsoDate(today, -8)
    const installment2Date = shiftIsoDate(today, -2)

    const resv = await resService.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg03-hop2-res-${runSuffix}`,
      items: [{ itemId: itemHop2.itemId, expectedVersion: rep2.data.version }],
      agreedAmountCents: cents(90000),
      expiresOn: shiftIsoDate(today, 5),
      customerName: 'Cliente Hop2',
      initialPayment: { amountCents: cents(20000), effectiveDate: depositDate, paymentMethod: 'pix' },
    })
    expect(resv.ok).toBe(true)
    if (!resv.ok) return

    const itemVerRes = await pgAdmin.query<{ version: number }>(
      `select version from public.inventory_items where id = $1`,
      [itemHop2.itemId],
    )
    const convSale = await saleService.confirmSale({
      originKind: 'reservation_conversion',
      companyId: companyAId,
      idempotencyKey: `neg03-hop2-sale-${runSuffix}`,
      reservationId: resv.data.reservationId,
      expectedReservationVersion: resv.data.version,
      expectedNetDepositCents: cents(20000),
      deliveryDate: saleDeliveryDate,
      items: [
        {
          itemId: itemHop2.itemId,
          expectedVersion: itemVerRes.rows[0]!.version,
          grossAmountCents: cents(90000),
        },
      ],
      initialReceipt: {
        grossAmountCents: cents(30000),
        effectiveDate: installment1Date,
        paymentMethod: 'pix',
      },
    })
    expect(convSale.ok).toBe(true)
    if (!convSale.ok) return

    // 2ª parcela em data distinta (R$ 400)
    const rec2 = await saleService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `neg03-hop2-rec2-${runSuffix}`,
      saleId: convSale.data.saleId,
      expectedVersion: convSale.data.version,
      grossAmountCents: cents(40000),
      effectiveDate: installment2Date,
      paymentMethod: 'bank_transfer',
    })
    expect(rec2.ok).toBe(true)

    const convSaleDetail = await saleService.getSaleDetail(companyAId, convSale.data.saleId)
    expect(convSaleDetail.ok).toBe(true)
    if (convSaleDetail.ok) {
      expect(convSaleDetail.data.lines[0]!.costOrigin).toBe('exchange_carried_plus_direct_costs')
      expect(convSaleDetail.data.lines[0]!.totalCostCents).toBe(67500) // 650 + 25
      expect(convSaleDetail.data.lines[0]!.profitCents).toBe(22500) // 900 - 675
    }

    // Confere linhagem completa de 2 saltos com 5 eventos de caixa distintos (2 voltas + 1 sinal reaproveitado + 2 recibos venda)
    const lineage = await exService.getItemLineage(companyAId, itemHop2.itemId)
    expect(lineage.ok).toBe(true)
    if (!lineage.ok) return
    expect(lineage.data.summary.hopCount).toBe(2)
    expect(lineage.data.summary.rootOriginCostCents).toBe(100000)
    expect(lineage.data.summary.cumulativeDirectCostsCents).toBe(17500n) // 100 + 50 + 25
    expect(lineage.data.summary.totalCapitalBasisCents).toBe(117500n)
    expect(lineage.data.summary.totalBootCashReceivedCents).toBe(50000n) // 300 + 200
    expect(lineage.data.summary.totalSaleCashCollectedCents).toBe(90000n) // 200 sinal + 300 + 400
    expect(lineage.data.summary.totalCashCollectedCents).toBe(140000n) // 1400 - 1175 = 225!
    expect(lineage.data.summary.accumulatedRealizedProfitCents).toBe(22500n)
    expect(lineage.data.summary.isChainClosed).toBe(true)
    expect(lineage.data.cashEvents.map((e) => e.kind)).toEqual([
      'exchange_boot_receipt',
      'exchange_boot_receipt',
      'reservation_deposit_carried',
      'sale_receipt',
      'sale_receipt',
    ])
    expect(lineage.data.cashEvents.map((e) => e.effectiveDate)).toEqual([
      shiftIsoDate(today, -29),
      shiftIsoDate(today, -19),
      depositDate,
      installment1Date,
      installment2Date,
    ])

    // --- 2. 1:1 com origin_acquisition_id NULL e custo conhecido (incluindo custo 0 confirmado) + entry_date NULL ---
    const nullOrigItemRes = await pgAdmin.query<{ id: string }>(
      `
        insert into public.inventory_items (
          company_id, origin_acquisition_id, sku, category, title, condition,
          operational_status, entry_date, allocated_cost_cents, recorded_by_source, created_by
        )
        values ($1, null, $2, 'GPU', 'Peça Avulsa Sem Compra', 'used', 'available', null, 0, 'user', $3)
        returning id
      `,
      [companyAId, `NULLORIG-${runSuffix}`, ownerAUserId],
    )
    const nullOrigId = nullOrigItemRes.rows[0]!.id

    const exNullOrig = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-nullorig-1to1-${runSuffix}`,
      exchangeDate: shiftIsoDate(today, -5),
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: nullOrigId, expectedVersion: 1, agreedValueCents: cents(50000) }],
      receivedItems: [
        {
          sku: `NULLORIG-REC-${runSuffix}`,
          category: 'GPU',
          title: 'Recebida 1:1 Sem Aquisição',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(50000),
        },
      ],
      boot: { kind: 'none' },
    })
    expect(exNullOrig.ok).toBe(true)
    if (exNullOrig.ok) {
      expect(exNullOrig.data.originTraceabilityKind).toBe('delivered_item_only')
      expect(exNullOrig.data.receivedItems[0]!.originAcquisitionId).toBeNull()
      expect(exNullOrig.data.receivedItems[0]!.carriedCostBasisCents).toBe(0)
      expect(exNullOrig.data.cashInflowCents).toBe(0)
      expect(exNullOrig.data.boot.cashEntryId).toBeNull()

      const detNull = await exService.getExchangeDetail(companyAId, exNullOrig.data.exchangeId)
      expect(detNull.ok).toBe(true)
      if (detNull.ok) {
        expect(detNull.data.originAllocations[0]!.traceabilityKind).toBe('delivered_item_only')
        expect(detNull.data.originAllocations[0]!.originDeliveredItemId).toBe(nullOrigId)
        expect(detNull.data.lineage.rootAcquisition).toBeNull()
      }
    }

    // --- 3. Venda em kit exclusivo (2 peças da mesma troca -> deduplica cash_entry_id sem dobrar caixa) ---
    const kitLot = await createLotUnits(
      'KIT-EXCL',
      [
        { category: 'GPU', title: 'GPU KitExcl', costCents: 60000 },
        { category: 'RAM', title: 'RAM KitExcl', costCents: 20000 },
      ],
      shiftIsoDate(today, -25),
    )
    const kitEx = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-kitexcl-${runSuffix}`,
      exchangeDate: shiftIsoDate(today, -15),
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [
        { itemId: kitLot.units[0]!.itemId, expectedVersion: kitLot.units[0]!.version, agreedValueCents: cents(60000) },
        { itemId: kitLot.units[1]!.itemId, expectedVersion: kitLot.units[1]!.version, agreedValueCents: cents(20000) },
      ],
      receivedItems: [
        {
          sku: `KITEX-R1-${runSuffix}`,
          category: 'GPU',
          title: 'GPU KitExcl Rec',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(60000),
        },
        {
          sku: `KITEX-R2-${runSuffix}`,
          category: 'RAM',
          title: 'RAM KitExcl Rec',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(20000),
        },
      ],
      boot: { kind: 'none' },
    })
    expect(kitEx.ok).toBe(true)
    if (!kitEx.ok) return

    const kitSale = await saleService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg03-kitexcl-sale-${runSuffix}`,
      deliveryDate: shiftIsoDate(today, -5),
      items: [
        { itemId: kitEx.data.receivedItems[0]!.itemId, expectedVersion: 1, grossAmountCents: cents(75000) },
        { itemId: kitEx.data.receivedItems[1]!.itemId, expectedVersion: 1, grossAmountCents: cents(25000) },
      ],
      initialReceipt: { grossAmountCents: cents(100000), effectiveDate: shiftIsoDate(today, -5), paymentMethod: 'pix' },
    })
    expect(kitSale.ok).toBe(true)

    const kitExDetail = await exService.getExchangeDetail(companyAId, kitEx.data.exchangeId)
    expect(kitExDetail.ok).toBe(true)
    if (kitExDetail.ok) {
      expect(kitExDetail.data.downstreamResales).toHaveLength(2)
      expect(kitExDetail.data.downstreamResales[0]!.saleLineCount).toBe(2)
      expect(kitExDetail.data.downstreamResales[0]!.saleIncludesExternalItems).toBe(false)
      expect(kitExDetail.data.lineage.cashEvents).toHaveLength(1)
      expect(kitExDetail.data.lineage.cashEvents[0]!.attributionScope).toBe('exchange_lineage_only')
      expect(kitExDetail.data.lineage.cashEvents[0]!.relatedItemIds).toHaveLength(2)
      expect(kitExDetail.data.lineage.summary.totalSaleCashCollectedCents).toBe(100000n)
      expect(kitExDetail.data.lineage.summary.totalCashCollectedCents).toBe(100000n)
      expect(kitExDetail.data.lineage.summary.hasSharedKitSaleCashEvents).toBe(false)
    }

    // --- 4. Venda em kit MISTO (peça da troca + peça externa -> separa sharedKitSaleCashCollectedCents sem inflar caixa exclusivo) ---
    const mixOrigin = await createAvailableUnit('MIX-ORIG', 50000, 0, shiftIsoDate(today, -20))
    const mixExternal = await createAvailableUnit('MIX-EXT', 30000, 0, shiftIsoDate(today, -20))
    const mixEx = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-mixex-${runSuffix}`,
      exchangeDate: shiftIsoDate(today, -12),
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: mixOrigin.itemId, expectedVersion: mixOrigin.version, agreedValueCents: cents(50000) }],
      receivedItems: [
        {
          sku: `MIX-REC-${runSuffix}`,
          category: 'GPU',
          title: 'GPU Kit Misto',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(40000),
        },
      ],
      boot: { kind: 'received_now', amountCents: cents(10000), effectiveDate: shiftIsoDate(today, -12) },
    })
    expect(mixEx.ok).toBe(true)
    if (!mixEx.ok) return

    const mixSale = await saleService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg03-mixsale-${runSuffix}`,
      deliveryDate: shiftIsoDate(today, -4),
      items: [
        { itemId: mixEx.data.receivedItems[0]!.itemId, expectedVersion: 1, grossAmountCents: cents(60000) },
        { itemId: mixExternal.itemId, expectedVersion: mixExternal.version, grossAmountCents: cents(40000) },
      ],
      initialReceipt: { grossAmountCents: cents(100000), effectiveDate: shiftIsoDate(today, -4), paymentMethod: 'pix' },
    })
    expect(mixSale.ok).toBe(true)

    const mixDetail = await exService.getExchangeDetail(companyAId, mixEx.data.exchangeId)
    expect(mixDetail.ok).toBe(true)
    if (mixDetail.ok) {
      expect(mixDetail.data.downstreamResales[0]!.saleIncludesExternalItems).toBe(true)
      expect(mixDetail.data.lineage.summary.hasSharedKitSaleCashEvents).toBe(true)
      expect(mixDetail.data.lineage.summary.totalBootCashReceivedCents).toBe(10000n)
      expect(mixDetail.data.lineage.summary.totalSaleCashCollectedCents).toBe(0n)
      expect(mixDetail.data.lineage.summary.totalCashCollectedCents).toBe(10000n)
      expect(mixDetail.data.lineage.summary.sharedKitSaleCashCollectedCents).toBe(100000n)
      const sharedEvent = mixDetail.data.lineage.cashEvents.find((e) => e.kind === 'sale_receipt')
      expect(sharedEvent?.attributionScope).toBe('shared_kit_sale')
    }
  })

  it('CA-10 (Atomicidade, concorrência, idempotência, resultado incerto), guardas D-07/D-22, datas no servidor e isolamento RLS', async () => {
    const exService = createSupabaseExchangesService(ownerAClient)
    const exServiceB = createSupabaseExchangesService(ownerBClient)
    const exServiceRevoked = createSupabaseExchangesService(revokedClient)
    const resService = createSupabaseReservationsService(ownerAClient)
    const saleService = createSupabaseSalesService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)

    // 1. Atomicidade: colisão de SKU case-insensitive na 2ª peça recebida faz rollback integral
    const atomUnit = await createAvailableUnit('ATOM', 80000, 0, shiftIsoDate(today, -15))
    const existingSku = atomUnit.sku.toLowerCase()
    const exCountBefore = await pgAdmin.query<{ c: string }>(
      `select count(*)::text as c from public.exchanges where company_id = $1`,
      [companyAId],
    )
    const cashCountBefore = await pgAdmin.query<{ c: string }>(
      `select count(*)::text as c from public.cash_entries where company_id = $1`,
      [companyAId],
    )

    const atomFail = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-atom-fail-${runSuffix}`,
      exchangeDate: shiftIsoDate(today, -5),
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: atomUnit.itemId, expectedVersion: atomUnit.version, agreedValueCents: cents(80000) }],
      receivedItems: [
        {
          sku: `ATOM-OK1-${runSuffix}`,
          category: 'GPU',
          title: 'Primeira Recebida',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(40000),
        },
        {
          sku: existingSku, // colide case-insensitive!
          category: 'RAM',
          title: 'Segunda Colide SKU',
          condition: 'used',
          initialOperationalStatus: 'available',
          agreedValueCents: cents(40000),
        },
      ],
      boot: { kind: 'received_now', amountCents: cents(10000), effectiveDate: shiftIsoDate(today, -5) },
    })
    expect(atomFail.ok).toBe(false)
    if (!atomFail.ok) {
      expect(atomFail.code).toBe('sku_conflict')
      expect(atomFail.conflictingSku?.toLowerCase()).toBe(existingSku)
    }
    const exCountAfter = await pgAdmin.query<{ c: string }>(
      `select count(*)::text as c from public.exchanges where company_id = $1`,
      [companyAId],
    )
    const cashCountAfter = await pgAdmin.query<{ c: string }>(
      `select count(*)::text as c from public.cash_entries where company_id = $1`,
      [companyAId],
    )
    const atomItemStill = await pgAdmin.query<{ operational_status: string; version: number }>(
      `select operational_status, version from public.inventory_items where id = $1`,
      [atomUnit.itemId],
    )
    expect(exCountAfter.rows[0]!.c).toBe(exCountBefore.rows[0]!.c)
    expect(cashCountAfter.rows[0]!.c).toBe(cashCountBefore.rows[0]!.c)
    expect(atomItemStill.rows[0]!.operational_status).toBe('available')
    expect(atomItemStill.rows[0]!.version).toBe(atomUnit.version)

    // 2. Datas no servidor: data futura, volta futura, exchangeDate < entry_date conhecida
    const futEx = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-fut-ex-${runSuffix}`,
      exchangeDate: tomorrow,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: atomUnit.itemId, expectedVersion: atomUnit.version, agreedValueCents: cents(80000) }],
      receivedItems: [
        { sku: `FUT-1-${runSuffix}`, category: 'GPU', title: 'Fut1', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(80000) },
      ],
      boot: { kind: 'none' },
    })
    expect(futEx.ok).toBe(false)
    if (!futEx.ok) expect(futEx.code).toBe('validation')

    const futBoot = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-fut-boot-${runSuffix}`,
      exchangeDate: today,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: atomUnit.itemId, expectedVersion: atomUnit.version, agreedValueCents: cents(80000) }],
      receivedItems: [
        { sku: `FUT-2-${runSuffix}`, category: 'GPU', title: 'Fut2', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(70000) },
      ],
      boot: { kind: 'received_now', amountCents: cents(10000), effectiveDate: tomorrow },
    })
    expect(futBoot.ok).toBe(false)
    if (!futBoot.ok) expect(futBoot.code).toBe('validation')

    const beforeEntry = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-before-entry-${runSuffix}`,
      exchangeDate: shiftIsoDate(atomUnit.entryDate, -1),
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: atomUnit.itemId, expectedVersion: atomUnit.version, agreedValueCents: cents(80000) }],
      receivedItems: [
        { sku: `PRE-1-${runSuffix}`, category: 'GPU', title: 'Pre1', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(80000) },
      ],
      boot: { kind: 'none' },
    })
    expect(beforeEntry.ok).toBe(false)
    if (!beforeEntry.ok) expect(beforeEntry.code).toBe('validation')

    // 3. Guardas de escopo D-07/D-22: multi-lote, multi com null, custo desconhecido, volta excessiva, despesa compartilhada
    const otherLotUnit = await createAvailableUnit('OTHER-LOT', 60000, 0, shiftIsoDate(today, -15))
    const multiOrigin = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-multi-orig-${runSuffix}`,
      exchangeDate: today,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [
        { itemId: atomUnit.itemId, expectedVersion: atomUnit.version, agreedValueCents: cents(80000) },
        { itemId: otherLotUnit.itemId, expectedVersion: otherLotUnit.version, agreedValueCents: cents(60000) },
      ],
      receivedItems: [
        { sku: `MO-1-${runSuffix}`, category: 'GPU', title: 'MO1', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(140000) },
      ],
      boot: { kind: 'none' },
    })
    expect(multiOrigin.ok).toBe(false)
    if (!multiOrigin.ok) {
      expect(multiOrigin.code).toBe('pending_decision_scope')
      expect(multiOrigin.scopeGuardReason).toBe('multi_origin_pending_d07')
    }

    const nullMulti1 = await pgAdmin.query<{ id: string }>(
      `insert into public.inventory_items (company_id, origin_acquisition_id, sku, category, title, condition, operational_status, allocated_cost_cents, recorded_by_source, created_by)
       values ($1, null, $2, 'GPU', 'NullMulti1', 'used', 'available', 50000, 'user', $3) returning id`,
      [companyAId, `NM1-${runSuffix}`, ownerAUserId],
    )
    const nullMulti2 = await pgAdmin.query<{ id: string }>(
      `insert into public.inventory_items (company_id, origin_acquisition_id, sku, category, title, condition, operational_status, allocated_cost_cents, recorded_by_source, created_by)
       values ($1, null, $2, 'GPU', 'NullMulti2', 'used', 'available', 50000, 'user', $3) returning id`,
      [companyAId, `NM2-${runSuffix}`, ownerAUserId],
    )
    const twoNullsBlocked = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-two-nulls-${runSuffix}`,
      exchangeDate: today,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [
        { itemId: nullMulti1.rows[0]!.id, expectedVersion: 1, agreedValueCents: cents(50000) },
        { itemId: nullMulti2.rows[0]!.id, expectedVersion: 1, agreedValueCents: cents(50000) },
      ],
      receivedItems: [
        { sku: `NM-REC-${runSuffix}`, category: 'GPU', title: 'NMRec', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(100000) },
      ],
      boot: { kind: 'none' },
    })
    expect(twoNullsBlocked.ok).toBe(false)
    if (!twoNullsBlocked.ok) {
      expect(twoNullsBlocked.code).toBe('pending_decision_scope')
      expect(twoNullsBlocked.scopeGuardReason).toBe('unknown_origin_acquisition_for_multi_exchange_pending_d07')
    }

    const unknownCostUnit = await createAvailableUnit('UNK-COST', null, 0, shiftIsoDate(today, -15))
    const unkBlocked = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-unk-cost-${runSuffix}`,
      exchangeDate: today,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: unknownCostUnit.itemId, expectedVersion: unknownCostUnit.version, agreedValueCents: cents(50000) }],
      receivedItems: [
        { sku: `UNK-REC-${runSuffix}`, category: 'GPU', title: 'UnkRec', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(50000) },
      ],
      boot: { kind: 'none' },
    })
    expect(unkBlocked.ok).toBe(false)
    if (!unkBlocked.ok) expect(unkBlocked.code).toBe('cost_unknown_pending_decision')

    const excessBoot = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-exc-boot-${runSuffix}`,
      exchangeDate: today,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: atomUnit.itemId, expectedVersion: atomUnit.version, agreedValueCents: cents(100000) }],
      receivedItems: [
        { sku: `EXC-REC-${runSuffix}`, category: 'GPU', title: 'ExcRec', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(10000) },
      ],
      boot: { kind: 'received_now', amountCents: cents(90000), effectiveDate: today }, // custo = 800, volta = 900
    })
    expect(excessBoot.ok).toBe(false)
    if (!excessBoot.ok) expect(excessBoot.code).toBe('boot_exceeds_origin_cost')

    const revGuards = await exService.reviewExchange({
      companyId: companyAId,
      exchangeDate: today,
      deliveredItems: [{ itemId: atomUnit.itemId, expectedVersion: atomUnit.version, agreedValueCents: cents(80000) }],
      receivedItems: [
        { sku: `GRD-REC-${runSuffix}`, category: 'GPU', title: 'Grd', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(80000) },
      ],
      boot: { kind: 'paid_now', amountCents: cents(10000), effectiveDate: today },
      hasSharedExchangeExpenses: true,
    })
    expect(revGuards.ok).toBe(true)
    if (revGuards.ok) {
      expect(revGuards.data.canConfirm).toBe(false)
      expect(revGuards.data.blockingIssues.some((i) => i.reason === 'boot_paid_pending_decision')).toBe(true)
      expect(revGuards.data.blockingIssues.some((i) => i.reason === 'shared_exchange_expense_pending_d05_d07')).toBe(true)
    }

    // 4. Concorrência: versão desatualizada, custo direto concorrente EST-03, reserva ativa NEG-01, venda NEG-02
    const staleVer = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-stale-ver-${runSuffix}`,
      exchangeDate: today,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: atomUnit.itemId, expectedVersion: atomUnit.version + 99, agreedValueCents: cents(80000) }],
      receivedItems: [
        { sku: `STALE-1-${runSuffix}`, category: 'GPU', title: 'Stale', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(80000) },
      ],
      boot: { kind: 'none' },
    })
    expect(staleVer.ok).toBe(false)
    if (!staleVer.ok) {
      expect(staleVer.code).toBe('version_conflict')
      expect(staleVer.currentVersion).toBe(atomUnit.version)
    }

    // Concorrência com custo direto EST-03 (snapshot expectedOriginCostBasisCents diverge)
    await invService.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `neg03-conc-cost-${runSuffix}`,
      itemId: otherLotUnit.itemId,
      expectedVersion: otherLotUnit.version,
      recordKind: 'maintenance_complete',
      targetStatus: 'available',
      businessDate: today,
      summary: 'Custo concorrente',
      directCostCents: cents(4000),
      costDescription: 'Frete técnico',
    })
    const latestOtherVer = await pgAdmin.query<{ version: number }>(
      `select version from public.inventory_items where id = $1`,
      [otherLotUnit.itemId],
    )
    const costDrift = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-cost-drift-${runSuffix}`,
      exchangeDate: today,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [
        {
          itemId: otherLotUnit.itemId,
          expectedVersion: latestOtherVer.rows[0]!.version,
          expectedOriginCostBasisCents: cents(60000), // real agora é 64000!
          agreedValueCents: cents(60000),
        },
      ],
      receivedItems: [
        { sku: `DRIFT-1-${runSuffix}`, category: 'GPU', title: 'Drift', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(60000) },
      ],
      boot: { kind: 'none' },
    })
    expect(costDrift.ok).toBe(false)
    if (!costDrift.ok) expect(costDrift.code).toBe('version_conflict')

    // Concorrência com reserva NEG-01
    const resUnit = await createAvailableUnit('CONC-RES', 50000, 0, shiftIsoDate(today, -10))
    const activeRes = await resService.createReservation({
      companyId: companyAId,
      idempotencyKey: `neg03-conc-res-${runSuffix}`,
      items: [{ itemId: resUnit.itemId, expectedVersion: resUnit.version }],
      agreedAmountCents: cents(70000),
      expiresOn: shiftIsoDate(today, 5),
      customerName: 'Cliente Concorrente',
    })
    expect(activeRes.ok).toBe(true)
    if (!activeRes.ok) return

    const resBlocked = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-res-blocked-${runSuffix}`,
      exchangeDate: today,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: resUnit.itemId, expectedVersion: resUnit.version, agreedValueCents: cents(50000) }],
      receivedItems: [
        { sku: `RESB-1-${runSuffix}`, category: 'GPU', title: 'ResB', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(50000) },
      ],
      boot: { kind: 'none' },
    })
    expect(resBlocked.ok).toBe(false)
    if (!resBlocked.ok) {
      expect(resBlocked.code).toBe('item_reserved')
      expect(resBlocked.conflictingReservationId).toBe(activeRes.data.reservationId)
    }

    // Concorrência com venda NEG-02
    const soldUnit = await createAvailableUnit('CONC-SOLD', 50000, 0, shiftIsoDate(today, -10))
    const soldRes = await saleService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `neg03-conc-sale-${runSuffix}`,
      deliveryDate: today,
      items: [{ itemId: soldUnit.itemId, expectedVersion: soldUnit.version, grossAmountCents: cents(70000) }],
    })
    expect(soldRes.ok).toBe(true)

    const soldBlocked = await exService.confirmExchange({
      companyId: companyAId,
      idempotencyKey: `neg03-sold-blocked-${runSuffix}`,
      exchangeDate: today,
      allocationMode: 'proportional',
      allocationConfirmedByUser: true,
      deliveredItems: [{ itemId: soldUnit.itemId, expectedVersion: soldUnit.version, agreedValueCents: cents(50000) }],
      receivedItems: [
        { sku: `SOLDB-1-${runSuffix}`, category: 'GPU', title: 'SoldB', condition: 'used', initialOperationalStatus: 'available', agreedValueCents: cents(50000) },
      ],
      boot: { kind: 'none' },
    })
    expect(soldBlocked.ok).toBe(false)
    if (!soldBlocked.ok) expect(soldBlocked.code).toBe('item_unavailable')

    // 5. Idempotência (replay + conflito de payload) e resultado incerto (checkCommandResult + abandonCommand)
    const idemKey = `neg03-idem-${runSuffix}`
    const idemPayload = {
      companyId: companyAId,
      idempotencyKey: idemKey,
      exchangeDate: today,
      allocationMode: 'proportional' as const,
      allocationConfirmedByUser: true as const,
      deliveredItems: [{ itemId: atomUnit.itemId, expectedVersion: atomUnit.version, agreedValueCents: cents(80000) }],
      receivedItems: [
        {
          sku: `IDEM-REC-${runSuffix}`,
          category: 'GPU',
          title: 'Recebida Idempotente',
          condition: 'used' as const,
          initialOperationalStatus: 'available' as const,
          agreedValueCents: cents(80000),
        },
      ],
      boot: { kind: 'none' as const },
    }
    const first = await exService.confirmExchange(idemPayload)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.data.replayed).toBe(false)

    const replay = await exService.confirmExchange(idemPayload)
    expect(replay.ok).toBe(true)
    if (replay.ok) {
      expect(replay.data.replayed).toBe(true)
      expect(replay.data.exchangeId).toBe(first.data.exchangeId)
    }

    const divergent = await exService.confirmExchange({
      ...idemPayload,
      notes: 'Payload divergente na mesma chave',
    })
    expect(divergent.ok).toBe(false)
    if (!divergent.ok) expect(divergent.code).toBe('idempotency_conflict')

    const checked = await exService.checkCommandResult(companyAId, 'confirm_exchange', idemKey)
    expect(checked.ok).toBe(true)
    if (checked.ok) {
      expect(checked.data.status).toBe('completed')
      if (checked.data.status === 'completed') {
        expect(checked.data.result.exchangeId).toBe(first.data.exchangeId)
      }
    }

    const abandonedKey = `neg03-abandoned-${runSuffix}`
    const ab = await exService.abandonCommand(companyAId, 'confirm_exchange', abandonedKey)
    expect(ab.ok).toBe(true)
    if (ab.ok) expect(ab.data.outcome).toBe('abandoned')

    const afterAbandon = await exService.confirmExchange({
      ...idemPayload,
      idempotencyKey: abandonedKey,
    })
    expect(afterAbandon.ok).toBe(false)
    if (!afterAbandon.ok) expect(afterAbandon.code).toBe('command_abandoned')

    // 6. Imutabilidade append-only (sem edição pós-confirmação) e RLS / isolamento entre empresas
    await expect(
      pgAdmin.query(`update public.exchanges set notes = 'editado' where id = $1`, [first.data.exchangeId]),
    ).rejects.toThrow()

    const crossList = await exServiceB.listExchanges(companyAId)
    expect(crossList.ok).toBe(false)
    if (!crossList.ok) expect(crossList.code).toBe('forbidden')

    const crossDetail = await exServiceB.getExchangeDetail(companyAId, first.data.exchangeId)
    expect(crossDetail.ok).toBe(false)
    if (!crossDetail.ok) expect(crossDetail.code).toBe('forbidden')

    const revList = await exServiceRevoked.listExchanges(companyAId)
    expect(revList.ok).toBe(false)
    if (!revList.ok) expect(revList.code).toBe('forbidden')

    // Escrita direta nas novas tabelas revogada para authenticated e anon
    const directInsertAuth = await ownerAClient.from('exchanges').insert({
      company_id: companyAId,
      origin_traceability_kind: 'delivered_item_only',
      origin_delivered_item_id: atomUnit.itemId,
      allocation_mode: 'proportional',
      allocation_confirmed_by_user: true,
      exchange_date: today,
      delivered_item_count: 1,
      received_item_count: 1,
      delivered_allocated_cost_total_cents: 100,
      delivered_direct_cost_total_cents: 0,
      origin_cost_basis_total_cents: 100,
      boot_kind: 'none',
      boot_received_cents: 0,
      carried_cost_basis_total_cents: 100,
      delivered_agreed_total_cents: 100,
      received_agreed_total_cents: 100,
      agreed_balance_difference_cents: 0,
      created_by: ownerAUserId,
      command_execution_id: first.data.executionId,
    })
    expect(directInsertAuth.error).toBeTruthy()

    const directSelectB = await ownerBClient
      .from('exchanges')
      .select('id')
      .eq('company_id', companyAId)
    expect(directSelectB.error).toBeNull()
    expect(directSelectB.data ?? []).toHaveLength(0)

    const directSelectAnon = await anonClient.from('exchanges').select('id')
    expect(directSelectAnon.error).toBeTruthy()
  })
})
