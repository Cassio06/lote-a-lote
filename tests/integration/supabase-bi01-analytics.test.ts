import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import {
  createSupabaseAnalyticsService,
  formatCompetenceMonthKey,
  reconcileMonthlyPointWithNeg04Slice,
  type CompetenceMonthKey,
} from '../../src/analytics'
import {
  parseLegacyBusinessDate,
  parseMoneyCents,
  type MoneyCents,
} from '../../src/domain/contracts'
import { createSupabaseFinanceService } from '../../src/finance/supabaseFinanceService'
import { createSupabaseInventoryService } from '../../src/inventory/supabaseInventoryService'
import type { ReviewMigrationBatchInput } from '../../src/migration/confirmationTypes'
import { MIGRATION_MAPPING_VERSION } from '../../src/migration/limits'
import { createSupabaseMigrationConfirmationService } from '../../src/migration/supabaseMigrationConfirmationService'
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

function monthDayRelative(
  isoDate: string,
  deltaMonths: number,
  day: number,
): { readonly date: string; readonly year: number; readonly month: number; readonly key: CompetenceMonthKey } {
  const [y, m] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1 + deltaMonths, day))
  const year = dt.getUTCFullYear()
  const month = dt.getUTCMonth() + 1
  const dd = dt.getUTCDate()
  return {
    date: `${year}-${String(month).padStart(2, '0')}-${String(dd).padStart(2, '0')}`,
    year,
    month,
    key: formatCompetenceMonthKey(year, month),
  }
}

const cents = (v: number): MoneyCents => parseMoneyCents(v)

describe('BI-01 · Leitores somente leitura no Supabase real (Auth, PostgREST, RLS, janela, kit misto e paridade NEG-04)', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `bi01-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `bi01-owner-b-${runSuffix}@exemplo.invalid`
  const password = `SenhaBi01!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let ownerAClient: SupabaseClient
  let ownerBClient: SupabaseClient
  let anonClient: SupabaseClient

  let companyAId = ''
  let companyBId = ''
  let ownerAUserId = ''
  let ownerBUserId = ''
  let ownerAAccessToken = ''
  let ownerBAccessToken = ''

  let today = ''
  let mMinus3!: ReturnType<typeof monthDayRelative>
  let mMinus2!: ReturnType<typeof monthDayRelative>
  let mMinus1!: ReturnType<typeof monthDayRelative>
  let mCurrent!: ReturnType<typeof monthDayRelative>

  async function inspectAvailable(
    client: SupabaseClient,
    companyId: string,
    itemId: string,
    expectedVersion: number,
    businessDate: string,
    keySuffix: string,
    directCostCents = 0,
  ): Promise<number> {
    const inv = createSupabaseInventoryService(client)
    const res = await inv.recordTechnicalEvent!({
      companyId,
      idempotencyKey: `bi01-tech-${keySuffix}-${runSuffix}`,
      itemId,
      expectedVersion,
      recordKind: directCostCents > 0 ? 'maintenance_complete' : 'inspection',
      businessDate,
      summary: `Preparação ${keySuffix}`,
      targetStatus: 'available',
      directCostCents: directCostCents > 0 ? cents(directCostCents) : null,
      costDescription: directCostCents > 0 ? `Reparo direto ${keySuffix}` : null,
    })
    if (!res.ok) throw new Error(`Falha ao preparar item ${keySuffix}: ${res.message}`)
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
    mMinus3 = monthDayRelative(today, -3, 10)
    mMinus2 = monthDayRelative(today, -2, 12)
    mMinus1 = monthDayRelative(today, -1, 10)
    const [cy, cm] = today.split('-').map(Number)
    mCurrent = {
      date: today,
      year: cy!,
      month: cm!,
      key: formatCompetenceMonthKey(cy!, cm!),
    }

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `BI-01 Empresa A ${runSuffix}`,
    })
    companyAId = provA.company.id
    ownerAUserId = provA.userId

    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `BI-01 Empresa B ${runSuffix}`,
    })
    companyBId = provB.company.id
    ownerBUserId = provB.userId

    ownerAClient = createPublicClient(supabaseUrl, publishableKey)
    const signA = await ownerAClient.auth.signInWithPassword({ email: ownerAEmail, password })
    if (signA.error || !signA.data.session) {
      throw new Error(`Falha ao autenticar ownerA: ${signA.error?.message}`)
    }
    ownerAAccessToken = signA.data.session.access_token

    ownerBClient = createPublicClient(supabaseUrl, publishableKey)
    const signB = await ownerBClient.auth.signInWithPassword({ email: ownerBEmail, password })
    if (signB.error || !signB.data.session) {
      throw new Error(`Falha ao autenticar ownerB: ${signB.error?.message}`)
    }
    ownerBAccessToken = signB.data.session.access_token

    anonClient = createPublicClient(supabaseUrl, publishableKey)
  })

  afterAll(async () => {
    await pgAdmin.end()
    if (ownerAUserId) await adminClient.auth.admin.deleteUser(ownerAUserId)
    if (ownerBUserId) await adminClient.auth.admin.deleteUser(ownerBUserId)
  })

  it('valida Auth, PostgREST HTTP real, RLS cross-tenant e limites de consulta nas RPCs operacional e legada', async () => {
    const restBase = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/rpc`

    // 1. Chamada HTTP anônima direta ao PostgREST é bloqueada (401/403)
    const anonOpHttp = await fetch(`${restBase}/query_bi01_operational_dataset`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_company_id: companyAId,
        p_start_month: mMinus2.key,
        p_end_month: mCurrent.key,
      }),
    })
    expect([401, 403]).toContain(anonOpHttp.status)

    const anonLegHttp = await fetch(`${restBase}/query_bi01_legacy_dataset`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_company_id: companyAId,
        p_start_month: mMinus2.key,
        p_end_month: mCurrent.key,
      }),
    })
    expect([401, 403]).toContain(anonLegHttp.status)

    // 2. Cliente anon via AnalyticsService também falha com permissão/sessão
    const anonAnalytics = createSupabaseAnalyticsService(anonClient)
    const anonRes = await anonAnalytics.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mMinus2.key,
      endMonth: mCurrent.key,
    })
    expect(anonRes.ok).toBe(false)
    if (!anonRes.ok) {
      expect(['forbidden', 'session_expired']).toContain(anonRes.code)
    }

    // 3. Isolamento entre empresas (RLS + vínculo ativo): ownerB tentando ler companyAId via HTTP PostgREST e via SDK
    const crossOpHttp = await fetch(`${restBase}/query_bi01_operational_dataset`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${ownerBAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_company_id: companyAId,
        p_start_month: mMinus2.key,
        p_end_month: mCurrent.key,
      }),
    })
    expect(crossOpHttp.ok).toBe(false)
    expect([400, 403]).toContain(crossOpHttp.status)

    const ownerBAnalytics = createSupabaseAnalyticsService(ownerBClient)
    const crossOp = await ownerBAnalytics.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mMinus2.key,
      endMonth: mCurrent.key,
    })
    expect(crossOp.ok).toBe(false)
    if (!crossOp.ok) expect(crossOp.code).toBe('forbidden')

    const crossLeg = await ownerBAnalytics.queryMonthlyMetrics(companyAId, {
      source: 'legacy',
      startMonth: mMinus2.key,
      endMonth: mCurrent.key,
    })
    expect(crossLeg.ok).toBe(false)
    if (!crossLeg.ok) expect(crossLeg.code).toBe('forbidden')

    const crossRec = await ownerBAnalytics.queryMonthlyMetrics(companyAId, {
      source: 'reconciled',
      startMonth: mMinus2.key,
      endMonth: mCurrent.key,
    })
    expect(crossRec.ok).toBe(false)
    if (!crossRec.ok) expect(crossRec.code).toBe('forbidden')

    // 4. Validação server-side de limites (> 120 meses, intervalo invertido, condição inválida) via PostgREST HTTP com JWT válido de ownerA
    const badSpanHttp = await fetch(`${restBase}/query_bi01_operational_dataset`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${ownerAAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_company_id: companyAId,
        p_start_month: '2010-01',
        p_end_month: '2026-12',
      }),
    })
    expect(badSpanHttp.status).toBe(400)
    const badSpanBody = (await badSpanHttp.json()) as { code?: string; message?: string }
    expect(badSpanBody.code).toBe('22023')
    expect(badSpanBody.message).toContain('120')

    const badCondHttp = await fetch(`${restBase}/query_bi01_operational_dataset`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${ownerAAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_company_id: companyAId,
        p_start_month: mMinus2.key,
        p_end_month: mCurrent.key,
        p_condition: 'invalid_state',
      }),
    })
    expect(badCondHttp.status).toBe(400)

    // 5. Empresa B autenticada lê seu próprio escopo vazio sem enxergar nada da Empresa A
    const ownB = await ownerBAnalytics.queryMonthlyMetrics(companyBId, {
      source: 'operational',
      startMonth: mMinus2.key,
      endMonth: mCurrent.key,
    })
    expect(ownB.ok).toBe(true)
    if (ownB.ok && ownB.data.source === 'operational') {
      expect(ownB.data.unitOrigins).toEqual([])
      expect(ownB.data.competenceSeries.every((p) => p.coverageStatus === 'no_data')).toBe(true)
    }
  })

  it('reconcilia CA-50, estornos/recuperações/descartes com NEG-04, atribui kit misto fora da janela e isola fonte legada + conciliado indisponível', async () => {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const salesService = createSupabaseSalesService(ownerAClient)
    const financeService = createSupabaseFinanceService(ownerAClient)
    const invService = createSupabaseInventoryService(ownerAClient)
    const migService = createSupabaseMigrationConfirmationService(ownerAClient)
    const analyticsService = createSupabaseAnalyticsService(ownerAClient)

    // --- 1. CA-50: PC com 2 peças (GPU + CPU) compradas em mMinus3 ---
    const pcAcq = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `bi01-pc-${runSuffix}`,
      acquisitionType: 'pc',
      title: 'PC Gamer CA-50 Sintético',
      competenceDate: mMinus3.date,
      contractedAmountCents: cents(2450_00),
      allocationMode: 'manual',
      items: [
        {
          category: 'GPU',
          title: 'RTX 4060 Ti CA-50',
          condition: 'used',
          allocated_cost_cents: cents(950_00),
          listed_price_cents: cents(1500_00),
        },
        {
          category: 'CPU',
          title: 'Ryzen 7 + B550 CA-50',
          condition: 'used',
          allocated_cost_cents: cents(1500_00),
          listed_price_cents: cents(2500_00),
        },
      ],
    })
    if (!pcAcq.ok) throw new Error(`Falha PC CA-50: ${pcAcq.message}`)
    const pcAcqId = pcAcq.data.acquisitionId
    const pcGpuId = pcAcq.data.items[0]!.id
    const pcCpuId = pcAcq.data.items[1]!.id

    // Custo direto de R$ 50 na GPU (custo total GPU = 950 + 50 = 1000)
    const pcGpuVer = await inspectAvailable(
      ownerAClient,
      companyAId,
      pcGpuId,
      1,
      mMinus3.date,
      'pc-gpu',
      50_00,
    )
    const pcCpuVer = await inspectAvailable(
      ownerAClient,
      companyAId,
      pcCpuId,
      1,
      mMinus3.date,
      'pc-cpu',
      0,
    )

    // Venda 1 (mMinus2): GPU por R$ 1.500 -> lucro R$ 500; recebimento posterior em mCurrent!
    const salePcGpu = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `bi01-sale-pc-gpu-${runSuffix}`,
      deliveryDate: mMinus2.date,
      salesChannel: 'whatsapp',
      items: [{ itemId: pcGpuId, expectedVersion: pcGpuVer, grossAmountCents: cents(1500_00) }],
    })
    if (!salePcGpu.ok) throw new Error(`Falha venda PC GPU: ${salePcGpu.message}`)

    // Venda 2 (mMinus1): CPU por R$ 2.500 -> lucro R$ 1.000; recebimento em mCurrent!
    const salePcCpu = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `bi01-sale-pc-cpu-${runSuffix}`,
      deliveryDate: mMinus1.date,
      salesChannel: 'direct_local',
      items: [{ itemId: pcCpuId, expectedVersion: pcCpuVer, grossAmountCents: cents(2500_00) }],
    })
    if (!salePcCpu.ok) throw new Error(`Falha venda PC CPU: ${salePcCpu.message}`)

    // Recebimentos em mCurrent (data efetiva de caixa distinta das vendas!)
    const rcptGpu = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `bi01-rcpt-pc-gpu-${runSuffix}`,
      saleId: salePcGpu.data.saleId,
      expectedVersion: salePcGpu.data.version,
      grossAmountCents: cents(1500_00),
      effectiveDate: mCurrent.date,
      paymentMethod: 'pix',
    })
    if (!rcptGpu.ok) throw new Error(`Falha recebimento PC GPU: ${rcptGpu.message}`)

    const rcptCpu = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `bi01-rcpt-pc-cpu-${runSuffix}`,
      saleId: salePcCpu.data.saleId,
      expectedVersion: salePcCpu.data.version,
      grossAmountCents: cents(2500_00),
      effectiveDate: mCurrent.date,
      paymentMethod: 'pix',
    })
    if (!rcptCpu.ok) throw new Error(`Falha recebimento PC CPU: ${rcptCpu.message}`)

    // Despesa geral registrada em mMinus1 (mantida separada conforme D-19)
    const genExp = await financeService.createObligation({
      companyId: companyAId,
      idempotencyKey: `bi01-genexp-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Despesa geral sintética BI-01',
      competenceDate: mMinus1.date,
      originalAmountCents: cents(220_00),
    })
    if (!genExp.ok) throw new Error(`Falha despesa geral: ${genExp.message}`)

    // --- 2. Kit misto (Lote X + Lote Y) vendido em mMinus2 + devolução/recuperação/caixa posterior + descarte ---
    const acqX = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `bi01-acqx-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote X Kit Misto',
      competenceDate: mMinus3.date,
      contractedAmountCents: cents(1200_00),
      allocationMode: 'manual',
      items: [
        {
          category: 'GPU',
          title: 'GPU Lote X (Kit Misto)',
          condition: 'used',
          allocated_cost_cents: cents(700_00),
          listed_price_cents: cents(1000_00),
        },
        {
          category: 'Fonte',
          title: 'Fonte Lote X (Descarte)',
          condition: 'defective',
          allocated_cost_cents: cents(500_00),
          listed_price_cents: cents(600_00),
        },
      ],
    })
    if (!acqX.ok) throw new Error(`Falha Lote X: ${acqX.message}`)
    const acqXId = acqX.data.acquisitionId
    const itemXKitId = acqX.data.items[0]!.id
    const itemXDispId = acqX.data.items[1]!.id
    const itemXKitVer = await inspectAvailable(
      ownerAClient,
      companyAId,
      itemXKitId,
      1,
      mMinus3.date,
      'x-kit',
    )

    const acqY = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `bi01-acqy-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Lote Y Kit Misto',
      competenceDate: mMinus3.date,
      contractedAmountCents: cents(600_00),
      allocationMode: 'manual',
      items: [
        {
          category: 'Memória RAM',
          title: 'RAM 32GB Lote Y (Kit Misto)',
          condition: 'like_new',
          allocated_cost_cents: cents(600_00),
          listed_price_cents: cents(900_00),
        },
      ],
    })
    if (!acqY.ok) throw new Error(`Falha Lote Y: ${acqY.message}`)
    const acqYId = acqY.data.acquisitionId
    const itemYKitId = acqY.data.items[0]!.id
    const itemYKitVer = await inspectAvailable(
      ownerAClient,
      companyAId,
      itemYKitId,
      1,
      mMinus3.date,
      'y-kit',
    )

    // Venda mista em mMinus2 com taxa de R$ 100 paga na fonte no recebimento em mCurrent
    const saleKitXY = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `bi01-sale-kitxy-${runSuffix}`,
      deliveryDate: mMinus2.date,
      salesChannel: 'mercado_livre',
      feeAmountCents: cents(100_00),
      items: [
        { itemId: itemXKitId, expectedVersion: itemXKitVer, grossAmountCents: cents(1000_00) },
        { itemId: itemYKitId, expectedVersion: itemYKitVer, grossAmountCents: cents(1000_00) },
      ],
    })
    if (!saleKitXY.ok) throw new Error(`Falha venda kit XY: ${saleKitXY.message}`)

    const kitDetail = await salesService.getSaleDetail(companyAId, saleKitXY.data.saleId)
    if (!kitDetail.ok) throw new Error(`Falha detalhe kit XY: ${kitDetail.message}`)
    const kitLineX = kitDetail.data.lines.find((l) => l.itemId === itemXKitId)!
    const kitFeeCharge = kitDetail.data.charges.find((c) => c.chargeKind === 'sale_fee')!

    // Recebimento parcial de R$ 1.200 (com R$ 100 de taxa retida -> R$ 1.100 líquido em caixa) em mCurrent
    const kitRcpt = await salesService.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `bi01-rcpt-kitxy-${runSuffix}`,
      saleId: saleKitXY.data.saleId,
      expectedVersion: saleKitXY.data.version,
      grossAmountCents: cents(1200_00),
      withheldFeeCents: cents(100_00),
      effectiveDate: mCurrent.date,
      paymentMethod: 'pix',
    })
    if (!kitRcpt.ok) throw new Error(`Falha recebimento kit XY: ${kitRcpt.message}`)

    // Ajuste NEG-04 (devolução física da linha do Lote X em mMinus1, cancelando R$ 800 de saldo sem caixa)
    const kitAdj = await salesService.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `bi01-adj-kitxy-${runSuffix}`,
      saleId: saleKitXY.data.saleId,
      expectedVersion: kitRcpt.data.version,
      adjustmentKind: 'physical_return',
      effectiveDate: mMinus1.date,
      reason: 'Devolução parcial da GPU do kit misto',
      cancelReceivableCents: cents(800_00),
      lines: [
        {
          saleLineId: kitLineX.id,
          expectedItemVersion: kitLineX.itemVersionAfterSale,
          physicalReturn: true,
          revenueAdjustmentCents: cents(1000_00),
        },
      ],
    })
    if (!kitAdj.ok) throw new Error(`Falha ajuste kit XY: ${kitAdj.message}`)

    // Recuperação documentada de R$ 40 da taxa da venda mista em mCurrent
    const kitRecovery = await salesService.recordChargeRecovery!({
      companyId: companyAId,
      idempotencyKey: `bi01-rec-kitxy-${runSuffix}`,
      saleId: saleKitXY.data.saleId,
      expectedVersion: kitAdj.data.version,
      chargeId: kitFeeCharge.id,
      amountCents: cents(40_00),
      effectiveDate: mCurrent.date,
      reason: 'Estorno parcial de taxa do marketplace',
      creditReference: `CRED-BI01-${runSuffix}`,
    })
    if (!kitRecovery.ok) throw new Error(`Falha recuperação kit XY: ${kitRecovery.message}`)

    // Descarte NEG-04 de custo conhecido (R$ 500) em mMinus1 (zero caixa)
    const disposal = await invService.recordDisposal!({
      companyId: companyAId,
      idempotencyKey: `bi01-disp-${runSuffix}`,
      itemId: itemXDispId,
      expectedVersion: 1,
      disposalDate: mMinus1.date,
      reasonCode: 'irreparable_defect',
    })
    if (!disposal.ok) throw new Error(`Falha descarte: ${disposal.message}`)

    // --- 3. Conferência de paridade total BI-01 vs NEG-04 (`query_company_managerial_result`) ---
    const [opFullRes, neg04Res] = await Promise.all([
      analyticsService.queryMonthlyMetrics(companyAId, {
        source: 'operational',
        startMonth: mMinus3.key,
        endMonth: mCurrent.key,
      }),
      financeService.queryManagerialResult!(companyAId, {
        dateFrom: `${mMinus3.key}-01`,
        dateTo: mCurrent.date,
      }),
    ])
    expect(opFullRes.ok).toBe(true)
    expect(neg04Res.ok).toBe(true)
    if (!opFullRes.ok || opFullRes.data.source !== 'operational' || !neg04Res.ok) {
      throw new Error('Falha ao consultar BI-01 operacional ou NEG-04.')
    }

    // Cada mês presente no relatório NEG-04 reconcilia ao centavo com a BI-01
    for (const negSlice of neg04Res.data.byMonth) {
      const biPoint = opFullRes.data.competenceSeries.find(
        (p) =>
          p.competenceYear === negSlice.competenceYear &&
          p.competenceMonth === negSlice.competenceMonth,
      )
      expect(biPoint).toBeDefined()
      expect(reconcileMonthlyPointWithNeg04Slice(biPoint!, negSlice)).toEqual({
        reconciled: true,
        discrepancies: [],
      })
    }

    // Sem evidência de fechamento/cobertura no servidor (D-19 em aberto): nenhum mês vira fechado/completo
    const opMar = opFullRes.data.competenceSeries.find((p) => p.competenceKey === mMinus2.key)!
    expect(opMar.closingStatus).toBe('unconfirmed')
    expect(opMar.coverageStatus).toBe('unverified_coverage')
    expect(opMar.recordEligibility).toEqual({
      eligible: false,
      exclusionReasons: ['not_closed', 'missing_coverage_evidence'],
    })
    expect(opFullRes.data.recordSummary.status).toBe('unavailable')
    expect(opFullRes.data.recordSummary.unavailableReason).toBe('no_comparable_closed_months')

    // Despesa geral separada em mMinus1 (sem fechamento -> resultado após despesas indisponível)
    const opM1 = opFullRes.data.competenceSeries.find((p) => p.competenceKey === mMinus1.key)!
    expect(opM1.recordedGeneralExpensesReferenceCents).toBe(220_00n)
    expect(opM1.resultAfterGeneralExpenses).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'month_not_closed',
    })

    // --- 4. CA-50 via filtro de aquisição no PC (R$ 500 em mMinus2, R$ 1.000 em mMinus1, R$ 1.500 acumulados; caixa em mCurrent) ---
    const pcOnlyRes = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mMinus2.key,
      endMonth: mCurrent.key,
      acquisitionId: pcAcqId,
    })
    expect(pcOnlyRes.ok).toBe(true)
    if (!pcOnlyRes.ok || pcOnlyRes.data.source !== 'operational') {
      throw new Error('Falha consulta CA-50 por aquisição.')
    }
    expect(pcOnlyRes.data.acquisitionRollups).toHaveLength(1)
    const pcRollup = pcOnlyRes.data.acquisitionRollups[0]!
    expect(pcRollup.accumulatedRealizedProfit).toEqual({ status: 'available', value: 1500_00n })
    expect(pcRollup.byCompetenceMonth.map((m) => [m.competenceKey, m.realizedProfit])).toEqual([
      [mMinus2.key, { status: 'available', value: 500_00n }],
      [mMinus1.key, { status: 'available', value: 1000_00n }],
    ])
    expect(pcRollup.attributedCash).toMatchObject({
      status: 'available',
      cashWindow: { kind: 'query_period', startMonth: mMinus2.key, endMonth: mCurrent.key },
      inflowsCents: 4000_00n,
    })

    // --- 5. Janela SOMENTE de mCurrent (vendas do PC e do Kit XY estão FORA da janela!) ---
    // Verifica que o SQL buscou todas as linhas das vendas referidas no caixa/recuperação de mCurrent:
    // (a) PC (compra única): recebimentos de R$ 4.000 atribuídos verificavelmente ao PC!
    const pcCurrentCashOnly = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mCurrent.key,
      endMonth: mCurrent.key,
      acquisitionId: pcAcqId,
    })
    expect(pcCurrentCashOnly.ok).toBe(true)
    if (
      pcCurrentCashOnly.ok &&
      pcCurrentCashOnly.data.source === 'operational' &&
      pcCurrentCashOnly.data.cashSeries.status === 'available'
    ) {
      expect(pcCurrentCashOnly.data.cashSeries.totalInflowsCents).toBe(4000_00n)
      expect(pcCurrentCashOnly.data.cashSeries.unattributedCash.hasUnattributedEntries).toBe(false)
    }

    // (b) Lote X (kit misto X+Y): nem recebimento de R$ 1.100 nem recuperação de R$ 40 vazam para Lote X ou Lote Y!
    const kitXCurrent = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mCurrent.key,
      endMonth: mCurrent.key,
      acquisitionId: acqXId,
    })
    const kitYCurrent = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mCurrent.key,
      endMonth: mCurrent.key,
      acquisitionId: acqYId,
    })
    expect(kitXCurrent.ok).toBe(true)
    expect(kitYCurrent.ok).toBe(true)
    if (
      kitXCurrent.ok &&
      kitXCurrent.data.source === 'operational' &&
      kitXCurrent.data.cashSeries.status === 'available' &&
      kitYCurrent.ok &&
      kitYCurrent.data.source === 'operational' &&
      kitYCurrent.data.cashSeries.status === 'available'
    ) {
      expect(kitXCurrent.data.competenceSeries[0]!.chargeRecoveriesTotalCents).toBe(0n)
      expect(kitYCurrent.data.competenceSeries[0]!.chargeRecoveriesTotalCents).toBe(0n)
      expect(kitXCurrent.data.sliceAttributionGaps.unattributedChargeRecoveriesCents).toBe(40_00n)
      expect(kitYCurrent.data.sliceAttributionGaps.unattributedChargeRecoveriesCents).toBe(40_00n)
      expect(kitXCurrent.data.cashSeries.totalInflowsCents).toBe(0n)
      expect(kitYCurrent.data.cashSeries.totalInflowsCents).toBe(0n)
      expect(kitXCurrent.data.cashSeries.unattributedCash.inflowsCents).toBe(1140_00n) // 1100 receipt + 40 recovery cash
      expect(kitXCurrent.data.cashSeries.companyCashWindowTotals.inflowsCents).toBe(5140_00n) // 4000 PC + 1140 kit
    }

    // (c) includeCashSeries = false retorna omitted_by_query (sem zeros fabricados)
    const noCashRes = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mMinus2.key,
      endMonth: mCurrent.key,
      includeCashSeries: false,
    })
    expect(noCashRes.ok).toBe(true)
    if (noCashRes.ok && noCashRes.data.source === 'operational') {
      expect(noCashRes.data.cashSeries).toEqual({
        status: 'omitted_by_query',
        reason: 'excluded_by_query_option',
        currencyCode: 'BRL',
        cashWindow: null,
        byMonth: null,
      })
    }

    // --- 6. Fonte legada MIG-02 real + visão conciliada indisponível (CA-43) ---
    const legacyHash = 'c'.repeat(64)
    const legacyComp = parseLegacyBusinessDate({
      precision: 'month_only',
      competenceYear: mMinus2.year,
      competenceMonth: mMinus2.month,
    })
    const prov = {
      fileName: 'historico-bi01.xlsx',
      contentSha256: legacyHash,
      sheetName: 'Vendas',
      sheetIndex: 0,
      rowNumber: 2,
      mappingVersion: MIGRATION_MAPPING_VERSION,
      preparedAt: new Date().toISOString(),
    }
    const expProv = { ...prov, rowNumber: 10 }
    const reviewInput: ReviewMigrationBatchInput = {
      companyId: companyAId,
      auditFiles: [
        {
          fileName: prov.fileName,
          contentSha256: prov.contentSha256,
          sheetName: prov.sheetName,
          sheetIndex: prov.sheetIndex,
          mappingVersion: prov.mappingVersion,
          preparedAt: prov.preparedAt,
        },
      ],
      salesRows: [
        {
          rowId: 'leg-ca43-1',
          selected: true,
          provenance: prov,
          original: {
            rawProductName: 'RTX 4060 Ti CA-50',
            normalizedProductName: 'RTX 4060 Ti CA-50',
            isNumericProductName: false,
            rawQuantity: '1',
            quantity: 1,
            rawUnitCost: 'R$ 1.000,00',
            unitCostCents: cents(1000_00),
            isExplicitZeroCost: false,
            rawUnitSalePrice: 'R$ 1.500,00',
            unitSalePriceCents: cents(1500_00),
            isExplicitZeroSalePrice: false,
            informedTotalCostCents: cents(1000_00),
            informedTotalCostSource: 'formula_cache' as const,
            informedTotalRevenueCents: cents(1500_00),
            informedTotalRevenueSource: 'formula_cache' as const,
            suggestedCompetence: legacyComp,
            originalIssues: [],
          },
          revised: {
            productName: 'RTX 4060 Ti CA-50',
            numericProductNameConfirmed: false,
            quantity: 1,
            unitCostCents: cents(1000_00),
            unitSalePriceCents: cents(1500_00),
            zeroConfirmations: {
              unitCostZeroConfirmed: false,
              unitSalePriceZeroConfirmed: false,
            },
            subtotalDivergenceConfirmed: false,
            competence: legacyComp,
          },
          disposition: 'confirm_legacy_sale' as const,
        },
      ],
      expenseRows: [
        {
          rowId: 'leg-exp-1',
          selected: true,
          provenance: expProv,
          original: {
            label: 'Taxa mensal histórica',
            sourceRowKind: 'expense_conference' as const,
            percentBasisPoints: null,
            rawPercentText: null,
            baseCents: null,
            calculatedAmountCents: cents(80_00),
            informedAmountCents: cents(80_00),
            informedAmountSource: 'direct' as const,
            divergenceCents: null,
            hasFormula: false,
            originalIssues: [],
          },
          revised: {
            label: 'Taxa mensal histórica',
            inputMode: 'fixed_amount' as const,
            percentBasisPoints: null,
            baseKind: null,
            baseCents: null,
            fixedAmountCents: cents(80_00),
            zeroConfirmations: {
              fixedAmountZeroConfirmed: false,
              percentZeroConfirmed: false,
            },
            divergenceConfirmed: false,
            acceptedByUser: true,
            competence: legacyComp,
            scopeRequest: 'legacy_period_history' as const,
          },
          disposition: 'confirm_legacy_expense' as const,
        },
      ],
    }

    const revBatch = await migService.reviewBatch(reviewInput)
    if (!revBatch.ok || !revBatch.data.canConfirm) {
      throw new Error(`Falha revisão MIG-02: ${revBatch.ok ? JSON.stringify(revBatch.data.fieldErrors) : revBatch.message}`)
    }
    const confBatch = await migService.confirmBatch({
      ...reviewInput,
      idempotencyKey: `bi01-mig02-${runSuffix}`,
      expectedReviewVersion: revBatch.data.reviewVersion,
      userConfirmedEffect: true,
    })
    if (!confBatch.ok) throw new Error(`Falha confirmação MIG-02: ${confBatch.message}`)

    // Consulta fonte legada pura
    const legRes = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'legacy',
      startMonth: mMinus2.key,
      endMonth: mMinus1.key,
    })
    expect(legRes.ok).toBe(true)
    if (!legRes.ok || legRes.data.source !== 'legacy') {
      throw new Error('Falha consulta fonte legada BI-01.')
    }
    expect(legRes.data.cashSeries.status).toBe('not_applicable_legacy_no_cash')
    const legM2 = legRes.data.competenceSeries[0]!
    expect(legM2.dailyGranularityAvailable).toBe(false)
    expect(legM2.datePrecisionsPresent).toEqual(['month_only'])
    expect(legM2.closingStatus).toBe('unconfirmed')
    expect(legM2.coverageStatus).toBe('unverified_coverage')
    expect(legM2.realizedProfit).toMatchObject({
      status: 'partial',
      knownValue: 500_00n,
      reason: 'missing_period_coverage_evidence',
    })
    expect(legM2.legacyRecordedExpensesCents).toBe(80_00n)

    // Rejeição tipada de filtro operacional na fonte legada
    const legBadFilter = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'legacy',
      startMonth: mMinus2.key,
      endMonth: mMinus1.key,
      acquisitionId: pcAcqId,
    })
    expect(legBadFilter.ok).toBe(false)
    if (!legBadFilter.ok) {
      expect(legBadFilter.code).toBe('unsupported_filter_for_source')
    }

    // Visão conciliada permanece indisponível até MIG-03, expondo o diagnóstico real de sobreposição CA-43
    const recRes = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'reconciled',
      startMonth: mMinus2.key,
      endMonth: mCurrent.key,
    })
    expect(recRes.ok).toBe(true)
    if (recRes.ok && recRes.data.source === 'reconciled') {
      expect(recRes.data.available).toBe(false)
      expect(recRes.data.status).toBe('unavailable_pending_mig03')
      expect(recRes.data.series).toBeNull()
      expect(recRes.data.overlappingCompetenceKeys).toEqual([mMinus2.key])
      expect(recRes.data.potentialOverlapDiagnostics.length).toBeGreaterThanOrEqual(1)
      expect(
        recRes.data.potentialOverlapDiagnostics.some(
          (d) =>
            d.operationalSaleId === salePcGpu.data.saleId &&
            d.legacyDatePrecision === 'month_only',
        ),
      ).toBe(true)
    }
  })
})
