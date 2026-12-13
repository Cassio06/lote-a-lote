import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import {
  createSupabaseAnalyticsService,
  createSupabaseBi02AnalyticsService,
  formatCompetenceMonthKey,
  type CompetenceMonthKey,
  type AnalyticsResult,
  type Bi02GroupAnalytics,
  type Bi02RankingQuery,
  type Bi02RankingsReport,
  type Bi02RankingsResponse,
} from '../../src/analytics'
import { parseLegacyBusinessDate, parseMoneyCents, type MoneyCents } from '../../src/domain/contracts'
import { createSupabaseFinanceService } from '../../src/finance/supabaseFinanceService'
import { createSupabaseInventoryService } from '../../src/inventory/supabaseInventoryService'
import type { ReviewMigrationBatchInput } from '../../src/migration/confirmationTypes'
import { MIGRATION_MAPPING_VERSION } from '../../src/migration/limits'
import { createSupabaseMigrationConfirmationService } from '../../src/migration/supabaseMigrationConfirmationService'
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

interface MonthRef {
  readonly year: number
  readonly month: number
  readonly key: CompetenceMonthKey
  readonly first: string
  readonly last: string
  day(day: number): string
}

function monthRelative(isoToday: string, deltaMonths: number): MonthRef {
  const [y, m] = isoToday.split('-').map(Number)
  const first = new Date(Date.UTC(y!, m! - 1 + deltaMonths, 1))
  const year = first.getUTCFullYear()
  const month = first.getUTCMonth() + 1
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const pad = (n: number) => String(n).padStart(2, '0')
  const dayOf = (d: number) => `${year}-${pad(month)}-${pad(d)}`
  return {
    year,
    month,
    key: formatCompetenceMonthKey(year, month),
    first: dayOf(1),
    last: dayOf(lastDay),
    day: dayOf,
  }
}

function shiftIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number)
  const [ty, tm, td] = to.split('-').map(Number)
  return Math.round((Date.UTC(ty!, tm! - 1, td!) - Date.UTC(fy!, fm! - 1, fd!)) / 86_400_000)
}

const cents = (v: number): MoneyCents => parseMoneyCents(v)

function asReport(res: AnalyticsResult<Bi02RankingsResponse>): Bi02RankingsReport {
  if (!res.ok) throw new Error(`Consulta BI-02 falhou: ${res.code} ${res.message}`)
  if (!res.data.available) throw new Error('Consulta BI-02 indisponível (conciliada).')
  return res.data
}

function groupOf(report: Bi02RankingsReport, key: string): Bi02GroupAnalytics {
  const group = report.groups.find((g) => g.groupKey === key)
  if (!group) throw new Error(`Grupo ${key} ausente: ${report.groups.map((g) => g.groupKey).join(', ')}`)
  return group
}

function metricValue<T>(metric: { readonly status: string; readonly value?: T | null; readonly knownValue?: T }): T | null {
  if (metric.status === 'available') return (metric.value ?? null) as T | null
  if (metric.status === 'partial') return (metric.knownValue ?? null) as T | null
  return null
}

describe('BI-02 · Rankings, rentabilidade e giro no Supabase real (competência, cobertura, coorte, legado e isolamento)', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `bi02-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `bi02-owner-b-${runSuffix}@exemplo.invalid`
  const password = `SenhaBi02!${runSuffix}`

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
  let m2!: MonthRef
  let m1!: MonthRef
  let cur!: MonthRef

  const S_COUNT = 6
  const K_COUNT = 4
  let itemIds: { p1: string; s: string[]; k: string[]; pend: string; n: string[] } | null = null
  let p1SaleLineId = ''
  let acqEntryDate = ''

  const bi02 = () => createSupabaseBi02AnalyticsService(ownerAClient)

  function query(overrides: Partial<Bi02RankingQuery> & Pick<Bi02RankingQuery, 'startDate' | 'endDate'>): Bi02RankingQuery {
    return { source: 'operational', groupBy: 'category', ...overrides }
  }

  async function inspectAvailable(
    client: SupabaseClient,
    companyId: string,
    itemId: string,
    expectedVersion: number,
    businessDate: string,
    keySuffix: string,
  ): Promise<number> {
    const inv = createSupabaseInventoryService(client)
    const res = await inv.recordTechnicalEvent!({
      companyId,
      idempotencyKey: `bi02-tech-${keySuffix}-${runSuffix}`,
      itemId,
      expectedVersion,
      recordKind: 'inspection',
      businessDate,
      summary: `Preparação ${keySuffix}`,
      targetStatus: 'available',
      details: { inspection_result: 'approved' },
    })
    if (!res.ok) throw new Error(`Falha ao preparar item ${keySuffix}: ${res.message}`)
    return res.data.version
  }

  async function sell(
    client: SupabaseClient,
    companyId: string,
    label: string,
    itemId: string,
    expectedVersion: number,
    deliveryDate: string,
    grossCents: number,
  ) {
    const sales = createSupabaseSalesService(client)
    const sale = await sales.confirmSale({
      originKind: 'direct',
      companyId,
      idempotencyKey: `bi02-sale-${label}-${runSuffix}`,
      deliveryDate,
      salesChannel: 'direct_local',
      items: [{ itemId, expectedVersion, grossAmountCents: cents(grossCents) }],
    })
    if (!sale.ok) throw new Error(`Falha na venda ${label}: ${sale.message}`)
    return sale.data
  }

  async function closeMonth(source: 'operational' | 'legacy', month: MonthRef, attest: boolean) {
    const analytics = createSupabaseAnalyticsService(ownerAClient)
    const review = await analytics.reviewPeriodClosing(companyAId, {
      source,
      competenceYear: month.year,
      competenceMonth: month.month,
    })
    if (!review.ok) throw new Error(`Falha na conferência ${source} ${month.key}: ${review.message}`)
    const confirm = await analytics.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `bi02-close-${source}-${month.key}-${runSuffix}-${Math.random().toString(36).slice(2, 8)}`,
      source,
      competenceYear: month.year,
      competenceMonth: month.month,
      expectedEvidenceFingerprint: review.data.evidence.evidenceFingerprint,
      generalExpensesCoverageAttested: attest,
    })
    if (!confirm.ok) throw new Error(`Falha ao fechar ${source} ${month.key}: ${confirm.message}`)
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
    m2 = monthRelative(today, -2)
    m1 = monthRelative(today, -1)
    cur = monthRelative(today, 0)

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `BI-02 Empresa A ${runSuffix}`,
    })
    companyAId = provA.company.id
    ownerAUserId = provA.userId

    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `BI-02 Empresa B ${runSuffix}`,
    })
    companyBId = provB.company.id
    ownerBUserId = provB.userId

    ownerAClient = createPublicClient(supabaseUrl, publishableKey)
    const signA = await ownerAClient.auth.signInWithPassword({ email: ownerAEmail, password })
    if (signA.error || !signA.data.session) throw new Error(`Falha ao autenticar ownerA: ${signA.error?.message}`)
    ownerAAccessToken = signA.data.session.access_token

    ownerBClient = createPublicClient(supabaseUrl, publishableKey)
    const signB = await ownerBClient.auth.signInWithPassword({ email: ownerBEmail, password })
    if (signB.error || !signB.data.session) throw new Error(`Falha ao autenticar ownerB: ${signB.error?.message}`)
    ownerBAccessToken = signB.data.session.access_token

    anonClient = createPublicClient(supabaseUrl, publishableKey)
  }, 120_000)

  afterAll(async () => {
    await pgAdmin.end()
    if (ownerAUserId) await adminClient.auth.admin.deleteUser(ownerAUserId)
    if (ownerBUserId) await adminClient.auth.admin.deleteUser(ownerBUserId)
  })

  // ===========================================================================
  // Massa sintética da empresa A (categoria GPU)
  // ===========================================================================
  it('cria a massa: 10 unidades aptas na entrada, 1 pendente, venda original em outubro e devolução em novembro', async () => {
    const acq = createSupabaseAcquisitionsService(ownerAClient)
    const sales = createSupabaseSalesService(ownerAClient)

    const acqDate = shiftIso(m2.first, -25) // mês anterior a m2
    const names = ['P1', ...Array.from({ length: S_COUNT }, (_, i) => `S${i + 1}`), ...Array.from({ length: K_COUNT }, (_, i) => `K${i + 1}`), 'PEND']
    const created = await acq.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `bi02-acq-start-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote inicial BI-02',
      competenceDate: acqDate,
      contractedAmountCents: cents(names.length * 1000_00),
      allocationMode: 'manual',
      items: names.map((name) => ({
        category: 'GPU',
        title: `GPU ${name} BI-02`,
        condition: 'used' as const,
        allocated_cost_cents: cents(1000_00),
        listed_price_cents: cents(1500_00),
      })),
    })
    if (!created.ok) throw new Error(`Falha lote inicial: ${created.message}`)
    acqEntryDate = acqDate
    const ids = created.data.items.map((i) => i.id)
    const idByName = new Map(names.map((n, i) => [n, ids[i]!]))
    const versions = new Map<string, number>()
    for (const name of names) {
      if (name === 'PEND') continue
      versions.set(
        name,
        await inspectAvailable(ownerAClient, companyAId, idByName.get(name)!, 1, shiftIso(acqDate, 1), `start-${name}`),
      )
    }

    // Venda original de P1 em m2 (sem recebimento); devolução física em m1 dia 10 com novo ciclo.
    const p1Sale = await sell(ownerAClient, companyAId, 'p1c1', idByName.get('P1')!, versions.get('P1')!, m2.day(12), 1500_00)
    const p1Detail = await sales.getSaleDetail(companyAId, p1Sale.saleId)
    if (!p1Detail.ok) throw new Error(p1Detail.message)
    const p1Line = p1Detail.data.lines[0]!
    p1SaleLineId = p1Line.id
    const ret = await sales.recordAdjustment!({
      companyId: companyAId,
      idempotencyKey: `bi02-p1-return-${runSuffix}`,
      saleId: p1Sale.saleId,
      expectedVersion: p1Sale.version,
      adjustmentKind: 'physical_return',
      effectiveDate: m1.day(10),
      reason: 'Devolução sintética do ciclo 1',
      cancelReceivableCents: cents(1500_00),
      lines: [
        {
          saleLineId: p1Line.id,
          expectedItemVersion: p1Line.itemVersionAfterSale,
          physicalReturn: true,
          revenueAdjustmentCents: cents(1500_00),
        },
      ],
    })
    if (!ret.ok) throw new Error(`Falha na devolução de P1: ${ret.message}`)
    const p1CycleVersion = await inspectAvailable(
      ownerAClient,
      companyAId,
      idByName.get('P1')!,
      ret.data.returnedItems[0]!.itemVersionAfterReturn,
      m1.day(15),
      'p1-cycle2',
    )
    await sell(ownerAClient, companyAId, 'p1c2', idByName.get('P1')!, p1CycleVersion, m1.day(20), 1400_00)

    // Seis unidades do estoque inicial vendidas em novembro (S2 recebida em novembro, S1 recebida em dezembro).
    const sLabels = Array.from({ length: S_COUNT }, (_, i) => `S${i + 1}`)
    const saleResults = new Map<string, { saleId: string; version: number }>()
    for (const [index, name] of sLabels.entries()) {
      saleResults.set(name, await sell(ownerAClient, companyAId, name, idByName.get(name)!, versions.get(name)!, m1.day(11 + index), 1500_00))
    }
    const s1 = saleResults.get('S1')!
    const s2 = saleResults.get('S2')!
    const r2 = await sales.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `bi02-rcpt-s2-${runSuffix}`,
      saleId: s2.saleId,
      expectedVersion: s2.version,
      grossAmountCents: cents(1500_00),
      effectiveDate: m1.day(13),
      paymentMethod: 'pix',
    })
    if (!r2.ok) throw new Error(`Falha no recebimento de S2: ${r2.message}`)
    const r1 = await sales.recordReceipt({
      companyId: companyAId,
      idempotencyKey: `bi02-rcpt-s1-${runSuffix}`,
      saleId: s1.saleId,
      expectedVersion: s1.version,
      grossAmountCents: cents(1500_00),
      effectiveDate: cur.day(2),
      paymentMethod: 'pix',
    })
    if (!r1.ok) throw new Error(`Falha no recebimento de S1: ${r1.message}`)

    // Quatro entradas aptas em novembro (dia 5 aquisição, dia 6 avaliação); duas vendidas no dia 25.
    const nNames = ['N1', 'N2', 'N3', 'N4']
    const nAcq = await acq.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `bi02-acq-entries-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Entradas de novembro BI-02',
      competenceDate: m1.day(5),
      contractedAmountCents: cents(nNames.length * 1000_00),
      allocationMode: 'manual',
      items: nNames.map((name) => ({
        category: 'GPU',
        title: `GPU ${name} BI-02`,
        condition: 'used' as const,
        allocated_cost_cents: cents(1000_00),
        listed_price_cents: cents(1300_00),
      })),
    })
    if (!nAcq.ok) throw new Error(`Falha nas entradas de novembro: ${nAcq.message}`)
    const nIds = nAcq.data.items.map((i) => i.id)
    for (const [index, name] of nNames.entries()) {
      const v = await inspectAvailable(ownerAClient, companyAId, nIds[index]!, 1, m1.day(6), `entries-${name}`)
      if (index < 2) await sell(ownerAClient, companyAId, name, nIds[index]!, v, m1.day(25), 1300_00)
    }

    itemIds = {
      p1: idByName.get('P1')!,
      s: sLabels.map((n) => idByName.get(n)!),
      k: Array.from({ length: K_COUNT }, (_, i) => idByName.get(`K${i + 1}`)!),
      pend: idByName.get('PEND')!,
      n: nIds,
    }
  }, 600_000)

  // ===========================================================================
  // Ausência de cobertura: sem fechamento nenhum total sai completo
  // ===========================================================================
  it('sem fechamento: cobertura ausente por intervalo, totais parciais e sell-through indisponível', async () => {
    const res = asReport(await bi02().queryRankings(companyAId, query({ startDate: m1.first, endDate: m1.last })))
    expect(res.coverage).toMatchObject({ declared: 'missing', verified: false, reason: 'missing_period_coverage_evidence', source: 'operational' })
    expect(res.coverage.intervals).toEqual([
      expect.objectContaining({ competenceKey: m1.key, startDate: m1.first, endDate: m1.last, declared: 'missing', basis: 'no_closing' }),
    ])
    const gpu = groupOf(res, 'category:GPU')
    expect(gpu.profitability.totalProfitCents.status).toBe('partial')
    expect(gpu.profitability.marginPercent.status).toBe('unavailable')
    expect(gpu.sellThrough.ratePercent.status).toBe('unavailable')
    // A coorte é derivada dos eventos mesmo sem cobertura: o fechamento não substitui nem altera a prova.
    expect(gpu.sellThrough).toMatchObject({ aptAtStart: 10, enteredDuringWindow: 5, cohortSize: 15, soldFromCohort: 9 })
    expect(res.retrieval?.truncated).toBe(false)
  })

  // ===========================================================================
  // Competência: mesma venda e ajuste em meses diferentes
  // ===========================================================================
  it('mesma venda e ajuste em meses diferentes: outubro, novembro e acumulado combinado batem com a competência da BI-01', async () => {
    await closeMonth('operational', m2, true)
    await closeMonth('operational', m1, true)

    const oct = asReport(await bi02().queryRankings(companyAId, query({ startDate: m2.first, endDate: m2.last })))
    const nov = asReport(await bi02().queryRankings(companyAId, query({ startDate: m1.first, endDate: m1.last })))
    const both = asReport(await bi02().queryRankings(companyAId, query({ startDate: m2.first, endDate: m1.last })))

    for (const r of [oct, nov, both]) {
      expect(r.coverage).toMatchObject({ declared: 'complete', verified: true, reason: null })
      expect(r.coverage.intervals?.every((i) => i.declared === 'complete' && i.basis === 'closing_valid')).toBe(true)
    }

    const gOct = groupOf(oct, 'category:GPU')
    expect(gOct.volume).toMatchObject({ grossUnits: 1, returnedUnits: 0, netUnits: 1, returnsOfPriorWindowSales: 0 })
    expect(gOct.profitability.totalProfitCents).toEqual({ status: 'available', value: 500_00n })
    expect(gOct.profitability.averageProfitPerUnit.status).toBe('below_minimum_sample')

    const gNov = groupOf(nov, 'category:GPU')
    expect(gNov.volume).toMatchObject({ grossUnits: 9, returnedUnits: 0, netUnits: 9, returnsOfPriorWindowSales: 1 })
    expect(gNov.profitability.salesCohortProfitCents).toEqual({ status: 'available', value: 4000_00n })
    expect(gNov.profitability.priorSaleAdjustments.profitImpactCents).toEqual({ status: 'available', value: -500_00n })
    expect(gNov.profitability.priorSaleAdjustments.refs).toEqual([expect.stringContaining(p1SaleLineId)])
    expect(gNov.profitability.totalProfitCents).toEqual({ status: 'available', value: 3500_00n })
    expect(gNov.profitability.averageProfitPerUnit).toMatchObject({
      status: 'available',
      value: { roundedCents: 444_44n },
    })
    expect(gNov.profitability.marginPercent).toMatchObject({ status: 'available', value: 30.77 })
    expect(gNov.profitability.roiPercent).toMatchObject({ status: 'available', value: 44.44 })
    // Caixa segue a data efetiva do recebimento: só S2 (novembro) entra; S1 foi recebida em dezembro.
    expect(gNov.profitability.cashReceivedCents).toEqual({ status: 'available', value: 1500_00n })

    const gBoth = groupOf(both, 'category:GPU')
    expect(gBoth.volume).toMatchObject({ grossUnits: 10, returnedUnits: 1, netUnits: 9, returnsOfPriorWindowSales: 0 })
    expect(gBoth.profitability.totalProfitCents).toEqual({ status: 'available', value: 4000_00n })
    // Reconciliação: soma dos recortes mensais = recorte combinado = competência da BI-01.
    expect(500_00n + 3500_00n).toBe(4000_00n)

    const bi01 = await createSupabaseAnalyticsService(ownerAClient).queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: m2.key,
      endMonth: m1.key,
    })
    if (!bi01.ok || bi01.data.source !== 'operational') throw new Error('Falha na consulta BI-01 de referência.')
    const bi01Total = bi01.data.competenceSeries.reduce((sum, point) => {
      if (point.realizedProfit.status !== 'available') throw new Error(`BI-01 ${point.competenceKey} sem lucro disponível.`)
      return sum + point.realizedProfit.value
    }, 0n)
    expect(bi01Total).toBe(4000_00n)
    expect(metricValue<bigint>(gBoth.profitability.totalProfitCents)).toBe(bi01Total)
  }, 120_000)

  it('coorte 9/15 derivada de eventos e ciclos: 10 aptas na entrada, 5 entradas aptas, 9 vendidas', async () => {
    const nov = asReport(await bi02().queryRankings(companyAId, query({ startDate: m1.first, endDate: m1.last })))
    const gpu = groupOf(nov, 'category:GPU')
    expect(gpu.sellThrough).toMatchObject({
      aptAtStart: 10,
      enteredDuringWindow: 5,
      cohortSize: 15,
      soldFromCohort: 9,
      returnedFromCohort: 0,
    })
    expect(gpu.sellThrough.ratePercent).toMatchObject({ status: 'available', value: 60 })
    // Unidade pendente de inspeção nunca é apta; o ciclo 1 de P1 (vendida em outubro) não está na coorte de novembro.
    expect(gpu.sellThrough.evidence.eligibility.excluded).toBe(0)

    // Giro: P1 ciclo 2 usa a entrada do próprio ciclo (devolução em novembro); N1/N2 usam a aquisição de novembro.
    expect(gpu.turnover.observedDays).toHaveLength(9)
    expect(gpu.turnover.observedDays).toContain(10)
    expect(gpu.turnover.observedDays.filter((d) => d === 20)).toHaveLength(2)
    expect(gpu.turnover.observedDays).toContain(daysBetween(acqEntryDate, m1.day(11)))

    // O recorte combinado conta a devolvida e mantém o estoque de outubro: 11 + 5 = 16 e 9 vendas líquidas.
    const both = asReport(await bi02().queryRankings(companyAId, query({ startDate: m2.first, endDate: m1.last })))
    const gBoth = groupOf(both, 'category:GPU')
    expect(gBoth.sellThrough).toMatchObject({ aptAtStart: 11, enteredDuringWindow: 5, cohortSize: 16, soldFromCohort: 9, returnedFromCohort: 1 })
    expect(gBoth.sellThrough.ratePercent).toMatchObject({ status: 'available', value: 56.25 })
  })

  // ===========================================================================
  // Fechamento retroativamente invalidado
  // ===========================================================================
  it('fechamento invalidado por alteração retroativa rebaixa o intervalo e o acumulado, sem tocar no mês íntegro', async () => {
    const finance = createSupabaseFinanceService(ownerAClient)
    const retro = await finance.createObligation({
      companyId: companyAId,
      idempotencyKey: `bi02-retro-expense-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Despesa retroativa em outubro',
      competenceDate: m2.day(20),
      originalAmountCents: cents(75_00),
    })
    if (!retro.ok) throw new Error(`Falha na despesa retroativa: ${retro.message}`)

    const oct = asReport(await bi02().queryRankings(companyAId, query({ startDate: m2.first, endDate: m2.last })))
    expect(oct.coverage).toMatchObject({ declared: 'missing', verified: false, reason: 'missing_period_coverage_evidence' })
    expect(oct.coverage.intervals).toEqual([
      expect.objectContaining({ competenceKey: m2.key, declared: 'missing', basis: 'closing_invalidated_by_retroactive_change' }),
    ])
    expect(groupOf(oct, 'category:GPU').profitability.totalProfitCents).toMatchObject({ status: 'partial', knownValue: 500_00n })

    const both = asReport(await bi02().queryRankings(companyAId, query({ startDate: m2.first, endDate: m1.last })))
    expect(both.coverage).toMatchObject({ declared: 'partial', verified: false, reason: 'partial_period_coverage' })
    expect(both.coverage.intervals?.map((i) => [i.competenceKey, i.declared, i.basis])).toEqual([
      [m2.key, 'missing', 'closing_invalidated_by_retroactive_change'],
      [m1.key, 'complete', 'closing_valid'],
    ])
    const gBoth = groupOf(both, 'category:GPU')
    expect(gBoth.profitability.totalProfitCents).toMatchObject({ status: 'partial', knownValue: 4000_00n })
    expect(gBoth.sellThrough.ratePercent.status).toBe('unavailable')

    // O mês íntegro continua completo e o histórico do fechamento não foi sobrescrito.
    const nov = asReport(await bi02().queryRankings(companyAId, query({ startDate: m1.first, endDate: m1.last })))
    expect(nov.coverage).toMatchObject({ declared: 'complete', verified: true })
  })

  // ===========================================================================
  // Limite e paginação explícitos
  // ===========================================================================
  it('pagina por limite explícito e marca truncamento sem parecer completo', async () => {
    const small = createSupabaseBi02AnalyticsService(ownerAClient, { pageSize: 2 })
    const paged = asReport(await small.queryRankings(companyAId, query({ startDate: m1.first, endDate: m1.last })))
    const full = asReport(await bi02().queryRankings(companyAId, query({ startDate: m1.first, endDate: m1.last })))
    expect(paged.retrieval?.truncated).toBe(false)
    const saleSection = paged.retrieval!.sections.find((s) => s.section === 'sale_facts')!
    expect(saleSection.pages).toBeGreaterThan(1)
    expect(saleSection.rows).toBe(10) // 9 vendas do recorte + a linha original de P1 com ajuste efetivo no recorte
    expect(groupOf(paged, 'category:GPU').profitability.totalProfitCents).toEqual(
      groupOf(full, 'category:GPU').profitability.totalProfitCents,
    )
    expect(groupOf(paged, 'category:GPU').sellThrough.cohortSize).toBe(15)

    const truncatedService = createSupabaseBi02AnalyticsService(ownerAClient, { pageSize: 2, maxPagesPerSection: 1 })
    const truncated = asReport(await truncatedService.queryRankings(companyAId, query({ startDate: m1.first, endDate: m1.last })))
    expect(truncated.retrieval?.truncated).toBe(true)
    expect(truncated.retrieval?.sections.find((s) => s.section === 'sale_facts')).toMatchObject({ pages: 1, rows: 2, truncated: true })
    expect(truncated.coverage).toMatchObject({ declared: 'partial', verified: false, reason: 'partial_period_coverage' })
    expect(truncated.coverage.intervals?.[0]).toMatchObject({ declared: 'partial', basis: 'result_truncated' })
    const gpu = groupOf(truncated, 'category:GPU')
    expect(gpu.profitability.totalProfitCents.status).toBe('partial')
    expect(gpu.sellThrough.ratePercent.status).toBe('unavailable')
  })

  it('valida limite, janela e cursor no servidor via PostgREST', async () => {
    const restBase = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/rpc/query_bi02_fact_page`
    const call = async (body: Record<string, unknown>) =>
      fetch(restBase, {
        method: 'POST',
        headers: { apikey: publishableKey, Authorization: `Bearer ${ownerAAccessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_company_id: companyAId, p_section: 'sale_facts', p_start_date: m1.first, p_end_date: m1.last, ...body }),
      })
    expect((await call({ p_limit: 0 })).status).toBe(400)
    expect((await call({ p_limit: 1001 })).status).toBe(400)
    expect((await call({ p_section: 'outra' })).status).toBe(400)
    expect((await call({ p_after: 'não-é-uuid' })).status).toBe(400)
    expect((await call({ p_start_date: '2010-01-01', p_end_date: '2026-12-31' })).status).toBe(400)
    expect((await call({ p_start_date: m1.last, p_end_date: m1.first })).status).toBe(400)
    const ok = await call({ p_limit: 3 })
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as { limit: number; row_count: number; has_more: boolean; next_after: string | null }
    expect(body).toMatchObject({ limit: 3, row_count: 3, has_more: true })
    expect(body.next_after).toEqual(expect.any(String))
  })

  // ===========================================================================
  // Movimentos, reserva apta e lacuna de coorte
  // ===========================================================================
  it('reserva conta como apta na entrada sem imputar estado e aparece como exclusão de volume', async () => {
    const reservations = createSupabaseReservationsService(ownerAClient)
    const k1 = itemIds!.k[0]!
    const k1Row = await pgAdmin.query<{ version: number }>('select version from public.inventory_items where id = $1', [k1])
    const created = await reservations.createReservation({
      companyId: companyAId,
      idempotencyKey: `bi02-reservation-${runSuffix}`,
      items: [{ itemId: k1, expectedVersion: k1Row.rows[0]!.version }],
      agreedAmountCents: cents(1500_00),
      expiresOn: shiftIso(today, 10),
      customerName: 'Cliente sintético BI-02',
    })
    if (!created.ok) throw new Error(`Falha na reserva: ${created.message}`)

    const tomorrow = shiftIso(today, 1)
    const future = asReport(await bi02().queryRankings(companyAId, query({ startDate: tomorrow, endDate: shiftIso(today, 7) })))
    const gpu = groupOf(future, 'category:GPU')
    // K1 reservada + K2..K4 disponíveis + N3 e N4 disponíveis; nenhuma imputação para a unidade pendente.
    expect(gpu.sellThrough).toMatchObject({ aptAtStart: 6, enteredDuringWindow: 0, cohortSize: 6, soldFromCohort: 0 })
    expect(gpu.sellThrough.ratePercent.status).toBe('unavailable')

    const dec = asReport(await bi02().queryRankings(companyAId, query({ startDate: cur.first, endDate: today })))
    const decGpu = groupOf(dec, 'category:GPU')
    expect(decGpu.volume.evidence.eligibility.exclusions).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'reservation', count: 1 })]),
    )
  })

  it('ciclo sem eventos não imputa estado: coorte indisponível por ciclo indeterminado', async () => {
    await pgAdmin.query(
      `insert into public.inventory_items (company_id, sku, category, title, condition, operational_status, entry_date, recorded_by_source)
       values ($1, $2, 'GPU', 'GPU legado sem eventos BI-02', 'used', 'available', $3, 'migration')`,
      [companyAId, `ORF-${runSuffix}`, shiftIso(m2.first, -40)],
    )
    const nov = asReport(await bi02().queryRankings(companyAId, query({ startDate: m1.first, endDate: m1.last })))
    const gpu = groupOf(nov, 'category:GPU')
    expect(gpu.sellThrough.ratePercent).toMatchObject({ status: 'unavailable', reason: 'unresolved_cohort_cycle_state' })
    // O restante da métrica não imputa a unidade órfã como apta nem inapta.
    expect(gpu.sellThrough).toMatchObject({ aptAtStart: 10, enteredDuringWindow: 5 })
  })

  // ===========================================================================
  // Legado mensal
  // ===========================================================================
  it('legado mensal: sem granularidade diária fica parcial; mês fechado e inteiro dentro do recorte fica completo', async () => {
    const legacyComp = parseLegacyBusinessDate({ precision: 'month_only', competenceYear: m2.year, competenceMonth: m2.month })
    const prov = {
      fileName: 'historico-bi02.xlsx',
      contentSha256: 'd'.repeat(64),
      sheetName: 'Vendas',
      sheetIndex: 0,
      rowNumber: 2,
      mappingVersion: MIGRATION_MAPPING_VERSION,
      preparedAt: new Date().toISOString(),
    }
    const reviewInput: ReviewMigrationBatchInput = {
      companyId: companyAId,
      auditFiles: [
        { fileName: prov.fileName, contentSha256: prov.contentSha256, sheetName: prov.sheetName, sheetIndex: prov.sheetIndex, mappingVersion: prov.mappingVersion, preparedAt: prov.preparedAt },
      ],
      salesRows: [
        {
          rowId: 'leg-bi02-1',
          selected: true,
          provenance: prov,
          original: {
            rawProductName: 'Placa legada sintética BI-02',
            normalizedProductName: 'Placa legada sintética BI-02',
            isNumericProductName: false,
            rawQuantity: '2',
            quantity: 2,
            rawUnitCost: 'R$ 800,00',
            unitCostCents: cents(800_00),
            isExplicitZeroCost: false,
            rawUnitSalePrice: 'R$ 1.200,00',
            unitSalePriceCents: cents(1200_00),
            isExplicitZeroSalePrice: false,
            informedTotalCostCents: cents(1600_00),
            informedTotalCostSource: 'formula_cache' as const,
            informedTotalRevenueCents: cents(2400_00),
            informedTotalRevenueSource: 'formula_cache' as const,
            suggestedCompetence: legacyComp,
            originalIssues: [],
          },
          revised: {
            productName: 'Placa legada sintética BI-02',
            numericProductNameConfirmed: false,
            quantity: 2,
            unitCostCents: cents(800_00),
            unitSalePriceCents: cents(1200_00),
            zeroConfirmations: { unitCostZeroConfirmed: false, unitSalePriceZeroConfirmed: false },
            subtotalDivergenceConfirmed: false,
            competence: legacyComp,
          },
          disposition: 'confirm_legacy_sale' as const,
        },
      ],
      expenseRows: [],
    }
    const migration = createSupabaseMigrationConfirmationService(ownerAClient)
    const review = await migration.reviewBatch(reviewInput)
    if (!review.ok || !review.data.canConfirm) throw new Error(`Falha na revisão MIG-02: ${review.ok ? JSON.stringify(review.data.fieldErrors) : review.message}`)
    const confirmed = await migration.confirmBatch({
      ...reviewInput,
      idempotencyKey: `bi02-mig02-${runSuffix}`,
      expectedReviewVersion: review.data.reviewVersion,
      userConfirmedEffect: true,
    })
    if (!confirmed.ok) throw new Error(`Falha na confirmação MIG-02: ${confirmed.message}`)

    const legacyQuery = (startDate: string, endDate: string): Bi02RankingQuery => ({ source: 'legacy', startDate, endDate, groupBy: 'category' })

    // Sem fechamento legado: cobertura ausente, valores parciais.
    const noClosing = asReport(await bi02().queryRankings(companyAId, legacyQuery(m2.first, m2.last)))
    expect(noClosing.coverage).toMatchObject({ declared: 'missing', source: 'legacy' })
    expect(groupOf(noClosing, 'pending_classification').volume).toMatchObject({ grossUnits: 2, netUnits: 2 })
    expect(groupOf(noClosing, 'pending_classification').profitability.totalProfitCents).toMatchObject({ status: 'partial', knownValue: 800_00n })

    await closeMonth('legacy', m2, false)

    const full = asReport(await bi02().queryRankings(companyAId, legacyQuery(m2.first, m2.last)))
    expect(full.coverage).toMatchObject({ declared: 'complete', verified: true, source: 'legacy' })
    const legacyGroup = groupOf(full, 'pending_classification')
    expect(legacyGroup.classification).toBe('pending_classification')
    expect(legacyGroup.profitability.totalProfitCents).toEqual({ status: 'available', value: 800_00n })
    expect(legacyGroup.originalDescriptions).toEqual([expect.objectContaining({ text: 'Placa legada sintética BI-02', source: 'legacy', count: 1 })])
    // Giro e sell-through nunca vêm do legado mensal.
    expect(legacyGroup.turnover.meanDays.status).toBe('unavailable')
    expect(legacyGroup.sellThrough.ratePercent).toMatchObject({ status: 'unavailable', reason: 'legacy_cohort_unknown' })

    const combined = asReport(await bi02().queryRankings(companyAId, {
      source: 'reconciled', groupBy: 'product', startDate: m2.first, endDate: m1.last,
    }))
    expect(groupOf(combined, 'product:Placa legada sintética BI-02').volume.bySource.legacyUnits).toBe(2)
    expect(combined.groups.some((group) => group.volume.bySource.operationalUnits > 0)).toBe(true)
    expect(combined.retrieval?.sections).toHaveLength(5)

    // Recorte que corta o mês: o registro mensal não é distribuído em dias e a cobertura fica parcial.
    const partialWindow = asReport(await bi02().queryRankings(companyAId, legacyQuery(m2.day(10), m2.day(20))))
    expect(partialWindow.coverage).toMatchObject({ declared: 'partial', verified: false, reason: 'partial_period_coverage' })
    expect(partialWindow.coverage.intervals).toEqual([
      expect.objectContaining({ declared: 'partial', basis: 'legacy_month_only_without_daily_granularity', startDate: m2.day(10), endDate: m2.day(20) }),
    ])
    const partialGroup = groupOf(partialWindow, 'pending_classification')
    expect(partialGroup.volume.grossUnits).toBe(0)
    expect(partialGroup.volume.evidence.eligibility.exclusions).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'legacy_month_not_fully_inside_window', count: 2 })]),
    )

    const unsupported = await bi02().queryRankings(companyAId, { ...legacyQuery(m2.first, m2.last), filters: { category: 'GPU' } })
    expect(unsupported.ok).toBe(false)
    if (!unsupported.ok) expect(unsupported.code).toBe('unsupported_filter_for_source')
  }, 120_000)

  // ===========================================================================
  // Isolamento entre empresas
  // ===========================================================================
  it('isola empresas: B não lê A, A não vê B, anônimo é barrado e as funções negam acesso entre tenants', async () => {
    const acqB = createSupabaseAcquisitionsService(ownerBClient)
    const createdB = await acqB.createAcquisition({
      companyId: companyBId,
      idempotencyKey: `bi02-b-acq-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Monitor sintético B',
      competenceDate: shiftIso(m1.first, -3),
      contractedAmountCents: cents(500_00),
      allocationMode: 'manual',
      items: [
        { category: 'Monitor', title: 'Monitor 24 B BI-02', condition: 'used' as const, allocated_cost_cents: cents(500_00), listed_price_cents: cents(900_00) },
      ],
    })
    if (!createdB.ok) throw new Error(`Falha na aquisição de B: ${createdB.message}`)
    const bItem = createdB.data.items[0]!.id
    const bVersion = await inspectAvailable(ownerBClient, companyBId, bItem, 1, shiftIso(m1.first, -2), 'b-monitor')
    await sell(ownerBClient, companyBId, 'b-monitor', bItem, bVersion, m1.day(8), 900_00)

    const bService = createSupabaseBi02AnalyticsService(ownerBClient)
    const cross = await bService.queryRankings(companyAId, query({ startDate: m1.first, endDate: m1.last }))
    expect(cross.ok).toBe(false)
    if (!cross.ok) expect(cross.code).toBe('forbidden')
    const crossLegacy = await bService.queryRankings(companyAId, { source: 'legacy', startDate: m2.first, endDate: m2.last, groupBy: 'category' })
    expect(crossLegacy.ok).toBe(false)
    if (!crossLegacy.ok) expect(crossLegacy.code).toBe('forbidden')

    // Fuso por empresa: B passa a um fuso muito distinto de A e o leitor segue o de cada uma.
    const tzA = 'America/Sao_Paulo'
    const tzB = 'Pacific/Kiritimati'
    await pgAdmin.query('update public.companies set timezone = $2 where id = $1', [companyBId, tzB])
    const ownB = asReport(await bService.queryRankings(companyBId, query({ startDate: m1.first, endDate: m1.last })))
    expect(ownB.scope.timezone).toBe(tzB)
    const rawB = await ownerBClient.rpc('query_bi02_fact_page', { p_company_id: companyBId, p_section: 'sale_facts', p_start_date: m1.first, p_end_date: m1.last, p_limit: 10 })
    const rawA = await ownerAClient.rpc('query_bi02_fact_page', { p_company_id: companyAId, p_section: 'sale_facts', p_start_date: m1.first, p_end_date: m1.last, p_limit: 10 })
    expect(rawB.error).toBeNull()
    expect(rawA.error).toBeNull()
    const todayIn = async (zone: string) =>
      (await pgAdmin.query<{ d: string }>(`select to_char((now() at time zone $1)::date, 'YYYY-MM-DD') as d`, [zone])).rows[0]!.d
    const pageA = rawA.data as { timezone: string; business_date: string }
    const pageB = rawB.data as { timezone: string; business_date: string }
    expect([pageA.timezone, pageB.timezone]).toEqual([tzA, tzB])
    expect(pageB.business_date).toBe(await todayIn(tzB))
    expect(pageA.business_date).toBe(await todayIn(tzA))
    expect(ownB.groups.map((g) => g.groupKey)).toEqual(['category:Monitor'])
    expect(groupOf(ownB, 'category:Monitor').volume.netUnits).toBe(1)
    expect(ownB.groups.some((g) => g.groupKey === 'category:GPU')).toBe(false)

    const ownA = asReport(await bi02().queryRankings(companyAId, query({ startDate: m1.first, endDate: m1.last })))
    expect(ownA.groups.some((g) => g.groupKey === 'category:Monitor')).toBe(false)
    // Nenhuma referência de B vaza para A.
    expect(JSON.stringify(ownA, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).not.toContain(bItem)

    const anon = await createSupabaseBi02AnalyticsService(anonClient).queryRankings(companyAId, query({ startDate: m1.first, endDate: m1.last }))
    expect(anon.ok).toBe(false)
    if (!anon.ok) expect(['forbidden', 'session_expired']).toContain(anon.code)

    const restBase = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/rpc`
    const body = JSON.stringify({ p_company_id: companyAId, p_section: 'sale_facts', p_start_date: m1.first, p_end_date: m1.last })
    const anonHttp = await fetch(`${restBase}/query_bi02_fact_page`, { method: 'POST', headers: { apikey: publishableKey, 'Content-Type': 'application/json' }, body })
    expect([401, 403]).toContain(anonHttp.status)
    const crossHttp = await fetch(`${restBase}/query_bi02_fact_page`, {
      method: 'POST',
      headers: { apikey: publishableKey, Authorization: `Bearer ${ownerBAccessToken}`, 'Content-Type': 'application/json' },
      body,
    })
    expect([400, 403]).toContain(crossHttp.status)
    const coverageBody = JSON.stringify({ p_company_id: companyAId, p_source: 'operational', p_start_date: m1.first, p_end_date: m1.last })
    const crossCoverage = await fetch(`${restBase}/query_bi02_period_coverage`, {
      method: 'POST',
      headers: { apikey: publishableKey, Authorization: `Bearer ${ownerBAccessToken}`, 'Content-Type': 'application/json' },
      body: coverageBody,
    })
    expect([400, 403]).toContain(crossCoverage.status)
    const anonCoverage = await fetch(`${restBase}/query_bi02_period_coverage`, { method: 'POST', headers: { apikey: publishableKey, 'Content-Type': 'application/json' }, body: coverageBody })
    expect([401, 403]).toContain(anonCoverage.status)

    // D-27 só combina fontes por produto, sem inferir categoria.
    const reconciled = await bi02().queryRankings(companyAId, { source: 'reconciled', startDate: m1.first, endDate: m1.last, groupBy: 'category' })
    expect(reconciled.ok).toBe(true)
    if (reconciled.ok) expect(reconciled.data).toMatchObject({ available: false, status: 'unavailable_pending_mig03' })
  }, 120_000)
})
