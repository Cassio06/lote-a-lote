import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import {
  createSupabaseAnalyticsService,
  formatCompetenceMonthKey,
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

function monthDayRelative(
  isoDate: string,
  deltaMonths: number,
  day: number,
): {
  readonly date: string
  readonly year: number
  readonly month: number
  readonly key: CompetenceMonthKey
} {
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

describe('BI-01 Fechamento · Persistência auditável, revalidação retroativa, despesas gerais v1 e isolamento', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `bi01cl-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `bi01cl-owner-b-${runSuffix}@exemplo.invalid`
  const revokedOwnerEmail = `bi01cl-revoked-${runSuffix}@exemplo.invalid`
  const password = `SenhaBi01Cl!${runSuffix}`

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
  let ownerAAccessToken = ''
  let ownerBAccessToken = ''
  let revokedAccessToken = ''

  let today = ''
  let mMinus5!: ReturnType<typeof monthDayRelative>
  let mMinus4!: ReturnType<typeof monthDayRelative>
  let mMinus3!: ReturnType<typeof monthDayRelative>
  let mMinus2!: ReturnType<typeof monthDayRelative>
  let mMinus1!: ReturnType<typeof monthDayRelative>
  let mCurrent!: ReturnType<typeof monthDayRelative>
  let mPlus1!: ReturnType<typeof monthDayRelative>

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
      idempotencyKey: `bi01cl-tech-${keySuffix}-${runSuffix}`,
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
    await pgAdmin.query(`notify pgrst, 'reload schema'`)

    const dateRes = await pgAdmin.query<{ today: string }>(
      `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
    )
    today = dateRes.rows[0]!.today
    mMinus5 = monthDayRelative(today, -5, 10)
    mMinus4 = monthDayRelative(today, -4, 10)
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
    mPlus1 = monthDayRelative(today, 1, 5)

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `BI-01 Fechamento Empresa A ${runSuffix}`,
    })
    companyAId = provA.company.id
    ownerAUserId = provA.userId

    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `BI-01 Fechamento Empresa B ${runSuffix}`,
    })
    companyBId = provB.company.id
    ownerBUserId = provB.userId

    // Cria um terceiro usuário com vínculo 'owner' REVOGADO na Empresa A para validar dono ativo
    const createdRevoked = await adminClient.auth.admin.createUser({
      email: revokedOwnerEmail,
      password,
      email_confirm: true,
    })
    if (createdRevoked.error || !createdRevoked.data.user) {
      throw new Error(`Falha ao criar usuário revogado: ${createdRevoked.error?.message}`)
    }
    revokedUserId = createdRevoked.data.user.id
    await pgAdmin.query(
      `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'revoked')`,
      [companyAId, revokedUserId],
    )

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

    revokedClient = createPublicClient(supabaseUrl, publishableKey)
    const signRev = await revokedClient.auth.signInWithPassword({
      email: revokedOwnerEmail,
      password,
    })
    if (signRev.error || !signRev.data.session) {
      throw new Error(`Falha ao autenticar revokedOwner: ${signRev.error?.message}`)
    }
    revokedAccessToken = signRev.data.session.access_token

    anonClient = createPublicClient(supabaseUrl, publishableKey)
  })

  afterAll(async () => {
    await pgAdmin.end()
    if (ownerAUserId) await adminClient.auth.admin.deleteUser(ownerAUserId)
    if (ownerBUserId) await adminClient.auth.admin.deleteUser(ownerBUserId)
    if (revokedUserId) await adminClient.auth.admin.deleteUser(revokedUserId)
  })

  it('valida Auth/PostgREST HTTP, duas empresas, dono ativo vs revogado, faixa do fuso e bloqueio de mês em curso/futuro', async () => {
    const restBase = `${supabaseUrl.replace(/\/$/, '')}/rest/v1`
    const fakeFp = 'a'.repeat(64)

    // 1. Anônimo bloqueado em todas as RPCs de fechamento via HTTP PostgREST
    for (const [rpcName, payload] of [
      [
        'review_bi01_period_closing',
        {
          p_company_id: companyAId,
          p_source: 'operational',
          p_competence_year: mMinus3.year,
          p_competence_month: mMinus3.month,
        },
      ],
      [
        'confirm_bi01_period_closing',
        {
          p_company_id: companyAId,
          p_idempotency_key: `anon-${runSuffix}`,
          p_source: 'operational',
          p_competence_year: mMinus3.year,
          p_competence_month: mMinus3.month,
          p_expected_evidence_fingerprint: fakeFp,
        },
      ],
      ['list_bi01_period_closings', { p_company_id: companyAId }],
    ] as const) {
      const httpRes = await fetch(`${restBase}/rpc/${rpcName}`, {
        method: 'POST',
        headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      expect([401, 403]).toContain(httpRes.status)
    }

    // 2. Cliente anon via SDK bloqueado
    const anonService = createSupabaseAnalyticsService(anonClient)
    const anonReview = await anonService.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
    })
    expect(anonReview.ok).toBe(false)
    if (!anonReview.ok) expect(['forbidden', 'session_expired']).toContain(anonReview.code)

    // 3. Escrita direta na tabela public.monthly_period_closings via PostgREST é bloqueada (somente SELECT para authenticated)
    const directInsert = await fetch(`${restBase}/monthly_period_closings`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${ownerAAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        company_id: companyAId,
        source: 'operational',
        competence_year: mMinus3.year,
        competence_month: mMinus3.month,
      }),
    })
    expect([401, 403]).toContain(directInsert.status)

    // 4. Isolamento entre empresas: ownerB (Empresa B) bloqueado em todas as RPCs da Empresa A
    const ownerBService = createSupabaseAnalyticsService(ownerBClient)
    const crossReview = await ownerBService.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
    })
    expect(crossReview.ok).toBe(false)
    if (!crossReview.ok) expect(crossReview.code).toBe('forbidden')

    const crossConfirm = await ownerBService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `cross-${runSuffix}`,
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
      expectedEvidenceFingerprint: fakeFp,
    })
    expect(crossConfirm.ok).toBe(false)
    if (!crossConfirm.ok) expect(crossConfirm.code).toBe('forbidden')

    const crossList = await ownerBService.listPeriodClosings(companyAId)
    expect(crossList.ok).toBe(false)
    if (!crossList.ok) expect(crossList.code).toBe('forbidden')

    const crossHttp = await fetch(`${restBase}/rpc/confirm_bi01_period_closing`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${ownerBAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_company_id: companyAId,
        p_idempotency_key: `cross-http-${runSuffix}`,
        p_source: 'operational',
        p_competence_year: mMinus3.year,
        p_competence_month: mMinus3.month,
        p_expected_evidence_fingerprint: fakeFp,
      }),
    })
    expect(crossHttp.ok).toBe(false)
    expect([400, 403]).toContain(crossHttp.status)

    // 5. Dono com vínculo REVOGADO na Empresa A é bloqueado em revisão, fechamento, listagem e leitura
    const revokedService = createSupabaseAnalyticsService(revokedClient)
    const revReview = await revokedService.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
    })
    expect(revReview.ok).toBe(false)
    if (!revReview.ok) expect(revReview.code).toBe('forbidden')

    const revConfirm = await revokedService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `rev-${runSuffix}`,
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
      expectedEvidenceFingerprint: fakeFp,
    })
    expect(revConfirm.ok).toBe(false)
    if (!revConfirm.ok) expect(revConfirm.code).toBe('forbidden')

    const revHttp = await fetch(`${restBase}/rpc/list_bi01_period_closings`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${revokedAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_company_id: companyAId }),
    })
    expect(revHttp.ok).toBe(false)
    expect([400, 403]).toContain(revHttp.status)

    // 6. Mês em curso e mês futuro nunca podem ser fechados (nem na conferência nem na confirmação)
    const ownerAService = createSupabaseAnalyticsService(ownerAClient)
    const curReview = await ownerAService.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mCurrent.year,
      competenceMonth: mCurrent.month,
    })
    expect(curReview.ok).toBe(true)
    if (!curReview.ok) throw new Error(curReview.message)
    expect(curReview.data.isPastMonth).toBe(false)
    expect(curReview.data.canClose).toBe(false)
    expect(curReview.data.blockingReasons).toContain('current_or_future_month_not_closable')

    const closeCurrent = await ownerAService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `close-cur-${runSuffix}`,
      source: 'operational',
      competenceYear: mCurrent.year,
      competenceMonth: mCurrent.month,
      expectedEvidenceFingerprint: curReview.data.evidence.evidenceFingerprint,
      zeroActivityVerified: true,
    })
    expect(closeCurrent.ok).toBe(false)
    if (!closeCurrent.ok) {
      expect(closeCurrent.code).toBe('validation')
      expect(closeCurrent.message).toContain('current_or_future_month_cannot_be_closed')
    }

    const futReview = await ownerAService.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mPlus1.year,
      competenceMonth: mPlus1.month,
    })
    expect(futReview.ok).toBe(true)
    if (!futReview.ok) throw new Error(futReview.message)
    expect(futReview.data.isPastMonth).toBe(false)
    expect(futReview.data.canClose).toBe(false)

    const closeFuture = await ownerAService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `close-fut-${runSuffix}`,
      source: 'operational',
      competenceYear: mPlus1.year,
      competenceMonth: mPlus1.month,
      expectedEvidenceFingerprint: futReview.data.evidence.evidenceFingerprint,
      zeroActivityVerified: true,
    })
    expect(closeFuture.ok).toBe(false)
    if (!closeFuture.ok) expect(closeFuture.code).toBe('validation')

    // 7. Faixa do fuso na virada do mês (2026-05-01T01:30:00Z):
    //    - America/Sao_Paulo e Pacific/Pago_Pago ainda estão em 2026-04-30 -> 2026-04 NÃO é passado
    //    - Asia/Tokyo e Pacific/Kiritimati já estão em 2026-05-01 -> 2026-04 É passado, 2026-05 NÃO é passado
    const tzBoundary = await pgAdmin.query<{
      sp_apr: boolean
      sp_mar: boolean
      pago_apr: boolean
      tokyo_apr: boolean
      tokyo_may: boolean
      kiritimati_apr: boolean
      invalid_tz: string
      invalid_date: string
    }>(`
      select
        internal.is_competence_past_in_timezone(2026, 4, 'America/Sao_Paulo', '2026-05-01T01:30:00Z'::timestamptz) as sp_apr,
        internal.is_competence_past_in_timezone(2026, 3, 'America/Sao_Paulo', '2026-05-01T01:30:00Z'::timestamptz) as sp_mar,
        internal.is_competence_past_in_timezone(2026, 4, 'Pacific/Pago_Pago', '2026-05-01T01:30:00Z'::timestamptz) as pago_apr,
        internal.is_competence_past_in_timezone(2026, 4, 'Asia/Tokyo', '2026-05-01T01:30:00Z'::timestamptz) as tokyo_apr,
        internal.is_competence_past_in_timezone(2026, 5, 'Asia/Tokyo', '2026-05-01T01:30:00Z'::timestamptz) as tokyo_may,
        internal.is_competence_past_in_timezone(2026, 4, 'Pacific/Kiritimati', '2026-05-01T01:30:00Z'::timestamptz) as kiritimati_apr,
        (select resolved_timezone from internal.resolve_company_business_date('Mars/Invalid_Zone', '2026-05-01T01:30:00Z'::timestamptz)) as invalid_tz,
        (select to_char(business_date, 'YYYY-MM-DD') from internal.resolve_company_business_date('Mars/Invalid_Zone', '2026-05-01T01:30:00Z'::timestamptz)) as invalid_date
    `)
    expect(tzBoundary.rows[0]).toEqual({
      sp_apr: false,
      sp_mar: true,
      pago_apr: false,
      tokyo_apr: true,
      tokyo_may: false,
      kiritimati_apr: true,
      invalid_tz: 'America/Sao_Paulo',
      invalid_date: '2026-04-30',
    })

    // Fuso inválido na empresa cai de forma segura para America/Sao_Paulo via RPC real
    await pgAdmin.query(`update public.companies set timezone = 'Invalid/Timezone' where id = $1`, [
      companyBId,
    ])
    const fallbackRev = await ownerBService.reviewPeriodClosing(companyBId, {
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
    })
    expect(fallbackRev.ok).toBe(true)
    if (fallbackRev.ok) {
      expect(fallbackRev.data.timezone).toBe('America/Sao_Paulo')
      expect(fallbackRev.data.businessDate).toBe(today)
    }
    await pgAdmin.query(`update public.companies set timezone = 'America/Sao_Paulo' where id = $1`, [
      companyBId,
    ])
  })

  it('valida zero confirmado vs ausência, dedução única separada de despesas gerais, empate de recorde, invalidação retroativa, histórico append-only, idempotência e legado', async () => {
    const acqService = createSupabaseAcquisitionsService(ownerAClient)
    const resService = createSupabaseReservationsService(ownerAClient)
    const salesService = createSupabaseSalesService(ownerAClient)
    const financeService = createSupabaseFinanceService(ownerAClient)
    const migService = createSupabaseMigrationConfirmationService(ownerAClient)
    const analyticsService = createSupabaseAnalyticsService(ownerAClient)

    // =========================================================================
    // 1. Cenário operacional:
    //    - mMinus5: vazio e NÃO fechado -> permanece 'no_data' (ausência)
    //    - mMinus4: vazio -> fechado com zero confirmado -> depois invalidado por venda retroativa
    //    - mMinus3: venda lucro R$ 600 + frete/custo direto/principal/sinal/taxa + 2 despesas gerais (R$ 150 + R$ 50 = R$ 200) + 1 despesa cancelada (R$ 99)
    //    - mMinus2: venda lucro R$ 600 -> empate no recorde fechado [mMinus3, mMinus2]! Depois despesa retroativa invalida mMinus2 e re-fecha em seq 2!
    //    - mMinus1: venda com custo desconhecido + despesa geral R$ 80 -> fecha, mas fora de recorde e sem resultado após despesas
    //    - mCurrent: venda lucro R$ 900 (> recorde fechado R$ 600) -> fica fora do recorde fechado (partialHighlights)
    // =========================================================================

    // Compra 1 (mMinus4): R$ 1.200 contratado + R$ 50 frete adicional (= R$ 1.250 distribuível)
    const acq1 = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `bi01cl-acq1-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote Fechamento BI-01',
      competenceDate: mMinus4.date,
      contractedAmountCents: cents(1200_00),
      directFreightCents: cents(50_00),
      freightMode: 'additional',
      allocationMode: 'manual',
      items: [
        {
          category: 'GPU',
          title: 'GPU mMinus3 (Lucro 600)',
          condition: 'used',
          allocated_cost_cents: cents(450_00),
          listed_price_cents: cents(1200_00),
        },
        {
          category: 'CPU',
          title: 'CPU mMinus2 (Lucro 600 Empate)',
          condition: 'used',
          allocated_cost_cents: cents(400_00),
          listed_price_cents: cents(1000_00),
        },
        {
          category: 'Placa-mãe',
          title: 'MB mCurrent (Lucro 900 Parcial)',
          condition: 'used',
          allocated_cost_cents: cents(200_00),
          listed_price_cents: cents(1100_00),
        },
        {
          category: 'SSD',
          title: 'SSD Reserva (Sinal fora de despesa)',
          condition: 'used',
          allocated_cost_cents: cents(100_00),
          listed_price_cents: cents(350_00),
        },
        {
          category: 'Fonte',
          title: 'Fonte Retroativa mMinus4',
          condition: 'used',
          allocated_cost_cents: cents(100_00),
          listed_price_cents: cents(250_00),
        },
      ],
    })
    if (!acq1.ok) throw new Error(`Falha acq1: ${acq1.message}`)
    const [gpuM3, cpuM2, mbCur, ssdRes, psuRetro] = acq1.data.items

    // Compra 2 (mMinus4): custo desconhecido para exercitar o fechamento parcial de mMinus1.
    const acqUnknown = await acqService.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `bi01cl-acq-unk-${runSuffix}`,
      acquisitionType: 'single_item',
      title: 'Item Custo Desconhecido BI-01',
      competenceDate: mMinus4.date,
      contractedAmountCents: null,
      allocationMode: 'unknown_cost',
      items: [
        {
          category: 'Monitor',
          title: 'Monitor Custo Desconhecido mMinus1',
          condition: 'used',
          listed_price_cents: cents(800_00),
        },
      ],
    })
    if (!acqUnknown.ok) throw new Error(`Falha acqUnknown: ${acqUnknown.message}`)
    const monUnk = acqUnknown.data.items[0]!

    // Prepara itens: GPU recebe custo direto pré-venda de R$ 50 (total custo GPU = 450 + 50 = R$ 500)
    const gpuM3Ver = await inspectAvailable(
      ownerAClient,
      companyAId,
      gpuM3!.id,
      1,
      mMinus4.date,
      'gpu-m3',
      50_00,
    )
    const cpuM2Ver = await inspectAvailable(
      ownerAClient,
      companyAId,
      cpuM2!.id,
      1,
      mMinus4.date,
      'cpu-m2',
    )
    const mbCurVer = await inspectAvailable(
      ownerAClient,
      companyAId,
      mbCur!.id,
      1,
      mMinus4.date,
      'mb-cur',
    )
    const ssdResVer = await inspectAvailable(
      ownerAClient,
      companyAId,
      ssdRes!.id,
      1,
      mMinus4.date,
      'ssd-res',
    )
    const psuRetroVer = await inspectAvailable(
      ownerAClient,
      companyAId,
      psuRetro!.id,
      1,
      mMinus4.date,
      'psu-retro',
    )
    const monUnkVer = await inspectAvailable(
      ownerAClient,
      companyAId,
      monUnk.id,
      1,
      mMinus4.date,
      'mon-unk',
    )

    // Obrigações NÃO-general_expense em mMinus3 (principal da compra, frete, custo direto) + liquidação em caixa:
    // NENHUMA delas pode entrar na dedução de despesas gerais!
    const supObl = await financeService.createObligation({
      companyId: companyAId,
      idempotencyKey: `bi01cl-sup-${runSuffix}`,
      obligationOrigin: 'acquisition_supplier',
      originAcquisitionId: acq1.data.acquisitionId,
      description: 'Principal fornecedor compra 1',
      competenceDate: mMinus3.date,
      originalAmountCents: cents(1200_00),
    })
    if (!supObl.ok) throw new Error(`Falha obrigação fornecedor: ${supObl.message}`)
    const supPay = await financeService.recordSettlement({
      companyId: companyAId,
      idempotencyKey: `bi01cl-sup-pay-${runSuffix}`,
      obligationId: supObl.data.obligationId,
      expectedVersion: supObl.data.version,
      amountCents: cents(1200_00),
      settlementDate: mMinus3.date,
      paymentMethod: 'pix',
    })
    if (!supPay.ok) throw new Error(`Falha pagamento fornecedor: ${supPay.message}`)

    const frtObl = await financeService.createObligation({
      companyId: companyAId,
      idempotencyKey: `bi01cl-frt-${runSuffix}`,
      obligationOrigin: 'acquisition_freight',
      originAcquisitionId: acq1.data.acquisitionId,
      description: 'Frete terceiro compra 1',
      competenceDate: mMinus3.date,
      originalAmountCents: cents(50_00),
    })
    if (!frtObl.ok) throw new Error(`Falha obrigação frete: ${frtObl.message}`)

    // Vincula e paga o custo direto pré-venda de R$ 50 da GPU (EST-03) em mMinus3: não pode duplicar nem entrar em despesa geral!
    const unlinkedRes = await financeService.queryUnlinkedDirectCosts!(companyAId, {})
    if (!unlinkedRes.ok) throw new Error(`Falha unlinked direct costs: ${unlinkedRes.message}`)
    const gpuDirectEntry = unlinkedRes.data.items.find((x) => x.itemId === gpuM3!.id)!
    const directObl = await financeService.createObligation({
      companyId: companyAId,
      idempotencyKey: `bi01cl-dir-${runSuffix}`,
      obligationOrigin: 'direct_item_cost',
      originCostEntryId: gpuDirectEntry.costEntryId,
      description: 'Pagamento reparo direto GPU',
      competenceDate: mMinus3.date,
      originalAmountCents: cents(50_00),
    })
    if (!directObl.ok) throw new Error(`Falha obrigação custo direto: ${directObl.message}`)

    // Reserva com sinal de R$ 300 em mMinus3: sinal não é venda nem despesa geral!
    const reservation = await resService.createReservation({
      companyId: companyAId,
      idempotencyKey: `bi01cl-res-${runSuffix}`,
      expiresOn: mPlus1.date,
      agreedAmountCents: cents(350_00),
      items: [{ itemId: ssdRes!.id, expectedVersion: ssdResVer }],
      initialPayment: {
        amountCents: cents(300_00),
        effectiveDate: mMinus3.date,
        paymentMethod: 'pix',
      },
    })
    if (!reservation.ok) throw new Error(`Falha reserva: ${reservation.message}`)

    // Venda mMinus3: GPU por R$ 1.200 bruto - R$ 100 taxa = R$ 1.100 receita líquida - R$ 500 custo (450+50) = R$ 600 lucro!
    const saleM3 = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `bi01cl-sale-m3-${runSuffix}`,
      deliveryDate: mMinus3.date,
      salesChannel: 'mercado_livre',
      feeAmountCents: cents(100_00),
      items: [{ itemId: gpuM3!.id, expectedVersion: gpuM3Ver, grossAmountCents: cents(1200_00) }],
    })
    if (!saleM3.ok) throw new Error(`Falha venda mMinus3: ${saleM3.message}`)

    // Venda mMinus2: CPU por R$ 1.000 - R$ 400 custo = R$ 600 lucro (EMPATE com mMinus3!)
    const saleM2 = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `bi01cl-sale-m2-${runSuffix}`,
      deliveryDate: mMinus2.date,
      salesChannel: 'whatsapp',
      items: [{ itemId: cpuM2!.id, expectedVersion: cpuM2Ver, grossAmountCents: cents(1000_00) }],
    })
    if (!saleM2.ok) throw new Error(`Falha venda mMinus2: ${saleM2.message}`)

    // Venda mMinus1: Monitor com custo desconhecido por R$ 800
    const saleM1 = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `bi01cl-sale-m1-${runSuffix}`,
      deliveryDate: mMinus1.date,
      salesChannel: 'direct_local',
      items: [{ itemId: monUnk.id, expectedVersion: monUnkVer, grossAmountCents: cents(800_00) }],
    })
    if (!saleM1.ok) throw new Error(`Falha venda mMinus1: ${saleM1.message}`)

    // Venda mCurrent: Placa-mãe por R$ 1.100 - R$ 200 custo = R$ 900 lucro (supera recorde fechado de R$ 600!)
    const saleCur = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `bi01cl-sale-cur-${runSuffix}`,
      deliveryDate: mCurrent.date,
      salesChannel: 'direct_local',
      items: [{ itemId: mbCur!.id, expectedVersion: mbCurVer, grossAmountCents: cents(1100_00) }],
    })
    if (!saleCur.ok) throw new Error(`Falha venda mCurrent: ${saleCur.message}`)

    // Despesas gerais operacionais em mMinus3:
    // G1 = R$ 150 (paga em 2 liquidações parciais: R$ 60 em mMinus3 e R$ 90 em mCurrent -> deve entrar UMA única vez!)
    const g1 = await financeService.createObligation({
      companyId: companyAId,
      idempotencyKey: `bi01cl-g1-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Aluguel bancada mMinus3',
      competenceDate: mMinus3.date,
      originalAmountCents: cents(150_00),
    })
    if (!g1.ok) throw new Error(`Falha G1: ${g1.message}`)
    const g1Pay1 = await financeService.recordSettlement({
      companyId: companyAId,
      idempotencyKey: `bi01cl-g1-p1-${runSuffix}`,
      obligationId: g1.data.obligationId,
      expectedVersion: g1.data.version,
      amountCents: cents(60_00),
      settlementDate: mMinus3.date,
      paymentMethod: 'pix',
    })
    if (!g1Pay1.ok) throw new Error(`Falha G1 p1: ${g1Pay1.message}`)
    const g1Pay2 = await financeService.recordSettlement({
      companyId: companyAId,
      idempotencyKey: `bi01cl-g1-p2-${runSuffix}`,
      obligationId: g1.data.obligationId,
      expectedVersion: g1Pay1.data.version,
      amountCents: cents(90_00),
      settlementDate: mCurrent.date,
      paymentMethod: 'pix',
    })
    if (!g1Pay2.ok) throw new Error(`Falha G1 p2: ${g1Pay2.message}`)

    // G2 = R$ 50 (em aberto inicialmente; será liquidada em caixa DEPOIS do fechamento!)
    const g2 = await financeService.createObligation({
      companyId: companyAId,
      idempotencyKey: `bi01cl-g2-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Internet loja mMinus3',
      competenceDate: mMinus3.date,
      originalAmountCents: cents(50_00),
    })
    if (!g2.ok) throw new Error(`Falha G2: ${g2.message}`)

    // G3 = R$ 99 CANCELADA -> fica estritamente fora da dedução!
    const g3 = await financeService.createObligation({
      companyId: companyAId,
      idempotencyKey: `bi01cl-g3-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Despesa cancelada mMinus3',
      competenceDate: mMinus3.date,
      originalAmountCents: cents(99_00),
    })
    if (!g3.ok) throw new Error(`Falha G3: ${g3.message}`)
    await pgAdmin.query(
      `update public.financial_obligations set status = 'cancelled', version = version + 1 where id = $1`,
      [g3.data.obligationId],
    )

    // Despesa geral em mMinus1 (mês com custo desconhecido)
    const gM1 = await financeService.createObligation({
      companyId: companyAId,
      idempotencyKey: `bi01cl-gm1-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Despesa geral mMinus1',
      competenceDate: mMinus1.date,
      originalAmountCents: cents(80_00),
    })
    if (!gM1.ok) throw new Error(`Falha G mMinus1: ${gM1.message}`)

    // =========================================================================
    // 2. Zero confirmado vs ausência (mMinus4 vs mMinus5)
    // =========================================================================
    const revM4 = await analyticsService.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mMinus4.year,
      competenceMonth: mMinus4.month,
    })
    expect(revM4.ok).toBe(true)
    if (!revM4.ok) throw new Error(revM4.message)
    expect(revM4.data.canClose).toBe(true)
    expect(revM4.data.requiresZeroActivityAttestation).toBe(true)
    expect(revM4.data.emptyActivitySetVerified).toBe(true)
    expect(revM4.data.evidence.activityFactCount).toBe(0)

    // Tentar fechar mMinus4 vazio SEM atestação expressa de zero -> rejeitado!
    const failM4NoZero = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `bi01cl-m4-nozero-${runSuffix}`,
      source: 'operational',
      competenceYear: mMinus4.year,
      competenceMonth: mMinus4.month,
      expectedEvidenceFingerprint: revM4.data.evidence.evidenceFingerprint,
      zeroActivityVerified: false,
    })
    expect(failM4NoZero.ok).toBe(false)
    if (!failM4NoZero.ok) {
      expect(failM4NoZero.code).toBe('validation')
      expect(failM4NoZero.message).toContain('zero_activity_attestation_required')
    }

    // Fechar mMinus4 COM atestação expressa de zero -> sucesso!
    const closeM4 = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `bi01cl-m4-zero-${runSuffix}`,
      source: 'operational',
      competenceYear: mMinus4.year,
      competenceMonth: mMinus4.month,
      expectedEvidenceFingerprint: revM4.data.evidence.evidenceFingerprint,
      checklistFingerprint: revM4.data.checklist?.fingerprint,
      checklistAcknowledged: true,
      zeroActivityVerified: true,
      generalExpensesCoverageAttested: true,
      note: 'Sem vendas no mês, confirmado.',
    })
    expect(closeM4.ok).toBe(true)
    if (!closeM4.ok) throw new Error(closeM4.message)
    expect(closeM4.data.zeroActivityVerified).toBe(true)
    expect(closeM4.data.emptyActivitySetVerified).toBe(true)
    expect(closeM4.data.realizedProfitCents).toBe(0n)
    expect(closeM4.data.resultAfterGeneralExpensesCents).toBe(0n)

    // Append-only: UPDATE e DELETE em public.monthly_period_closings são bloqueados até para admin
    await expect(
      pgAdmin.query(`update public.monthly_period_closings set note = 'alterado' where id = $1`, [
        closeM4.data.closingId,
      ]),
    ).rejects.toThrow(/append-only/i)
    await expect(
      pgAdmin.query(`delete from public.monthly_period_closings where id = $1`, [
        closeM4.data.closingId,
      ]),
    ).rejects.toThrow(/append-only/i)

    // =========================================================================
    // 3. Fechamento de mMinus3 (prova de não-zero, não-atestado -> upgrade para atestado,
    //    dedução separada sem duplicar e sem invalidar ao liquidar G2 em caixa)
    // =========================================================================
    const revM3 = await analyticsService.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
    })
    expect(revM3.ok).toBe(true)
    if (!revM3.ok) throw new Error(revM3.message)
    expect(revM3.data.requiresZeroActivityAttestation).toBe(false)
    expect(revM3.data.evidence.realizedProfitCents).toBe(600_00n)
    expect(revM3.data.evidence.generalExpensesCount).toBe(2) // apenas G1 e G2; G3 cancelada + principal/frete/direto/sinal/taxa fora!
    expect(revM3.data.evidence.generalExpensesTotalCents).toBe(200_00n)
    expect(revM3.data.evidence.projectedResultAfterGeneralExpensesCents).toBe(400_00n)

    // Tentar fechar mês com vendas marcando zeroActivityVerified=true -> rejeitado!
    const failM3FakeZero = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `bi01cl-m3-fakezero-${runSuffix}`,
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
      expectedEvidenceFingerprint: revM3.data.evidence.evidenceFingerprint,
      zeroActivityVerified: true,
    })
    expect(failM3FakeZero.ok).toBe(false)
    if (!failM3FakeZero.ok) {
      expect(failM3FakeZero.code).toBe('validation')
      expect(failM3FakeZero.message).toContain('activity_exists_cannot_attest_zero')
    }

    // Fechar mMinus3 primeiro SEM atestação das despesas gerais (closingSequence = 1)
    const closeM3Key1 = `bi01cl-m3-seq1-${runSuffix}`
    const closeM3Seq1 = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: closeM3Key1,
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
      expectedEvidenceFingerprint: revM3.data.evidence.evidenceFingerprint,
      checklistFingerprint: revM3.data.checklist?.fingerprint,
      checklistAcknowledged: true,
      generalExpensesCoverageAttested: false,
      note: 'Conferência inicial sem atestação de despesas gerais',
    })
    expect(closeM3Seq1.ok).toBe(true)
    if (!closeM3Seq1.ok) throw new Error(closeM3Seq1.message)
    expect(closeM3Seq1.data.replayed).toBe(false)
    expect(closeM3Seq1.data.closingSequence).toBe(1)
    expect(closeM3Seq1.data.resultAfterGeneralExpensesCents).toBeNull()

    // Replay idempotente com a mesma chave e mesmo payload -> devolve recibo idêntico sem duplicar linha
    const replayM3Seq1 = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: closeM3Key1,
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
      expectedEvidenceFingerprint: revM3.data.evidence.evidenceFingerprint,
      checklistFingerprint: revM3.data.checklist?.fingerprint,
      checklistAcknowledged: true,
      generalExpensesCoverageAttested: false,
      note: 'Conferência inicial sem atestação de despesas gerais',
    })
    expect(replayM3Seq1.ok).toBe(true)
    if (!replayM3Seq1.ok) throw new Error(replayM3Seq1.message)
    expect(replayM3Seq1.data.replayed).toBe(true)
    expect(replayM3Seq1.data.closingId).toBe(closeM3Seq1.data.closingId)

    // Conflito de idempotência com payload divergente -> 'conflict' (P0409)
    const conflictIdemp = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: closeM3Key1,
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
      expectedEvidenceFingerprint: revM3.data.evidence.evidenceFingerprint,
      checklistFingerprint: revM3.data.checklist?.fingerprint,
      checklistAcknowledged: true,
      generalExpensesCoverageAttested: false,
      note: 'Nota divergente',
    })
    expect(conflictIdemp.ok).toBe(false)
    if (!conflictIdemp.ok) expect(conflictIdemp.code).toBe('conflict')

    // Reconciliação da chave concluída e abandono (tombstone P0410) de chave não executada
    const checkCompleted = await analyticsService.checkPeriodClosingCommand(companyAId, closeM3Key1)
    expect(checkCompleted.ok).toBe(true)
    if (checkCompleted.ok && checkCompleted.data.status === 'completed') {
      expect(checkCompleted.data.receipt.closingId).toBe(closeM3Seq1.data.closingId)
    } else {
      throw new Error('Esperado status completed na reconciliação de comando')
    }

    const abandonKey = `bi01cl-abandoned-${runSuffix}`
    const abandoned = await analyticsService.abandonPeriodClosingCommand(companyAId, abandonKey)
    expect(abandoned.ok).toBe(true)
    if (abandoned.ok) expect(abandoned.data.outcome).toBe('abandoned')

    const afterAbandon = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: abandonKey,
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
      expectedEvidenceFingerprint: revM3.data.evidence.evidenceFingerprint,
      generalExpensesCoverageAttested: true,
    })
    expect(afterAbandon.ok).toBe(false)
    if (!afterAbandon.ok) expect(afterAbandon.code).toBe('abandoned')

    // Leitura após seq 1 (sem atestação): lucro R$ 600 disponível, resultado após despesas indisponível
    const readM3Unattested = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mMinus3.key,
      endMonth: mMinus3.key,
    })
    expect(readM3Unattested.ok).toBe(true)
    if (readM3Unattested.ok && readM3Unattested.data.source === 'operational') {
      const pt = readM3Unattested.data.competenceSeries[0]!
      expect(pt.closingStatus).toBe('closed')
      expect(pt.realizedProfit).toEqual({ status: 'available', value: 600_00n })
      expect(pt.recordedGeneralExpensesReferenceCents).toBe(200_00n)
      expect(pt.resultAfterGeneralExpenses).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'general_expenses_coverage_unattested',
      })
    }

    // Upgrade de mMinus3 para atestar cobertura de despesas gerais (appends closingSequence = 2!)
    // + corrida concorrente com duas chaves distintas: exatamente 1 vence e a outra retorna conflict!
    const [raceA, raceB] = await Promise.all([
      analyticsService.confirmPeriodClosing({
        companyId: companyAId,
        idempotencyKey: `bi01cl-m3-race-a-${runSuffix}`,
        source: 'operational',
        competenceYear: mMinus3.year,
        competenceMonth: mMinus3.month,
        expectedEvidenceFingerprint: revM3.data.evidence.evidenceFingerprint,
        checklistFingerprint: revM3.data.checklist?.fingerprint,
        checklistAcknowledged: true,
        generalExpensesCoverageAttested: true,
        note: 'Fechamento com cobertura de despesas gerais atestada',
      }),
      analyticsService.confirmPeriodClosing({
        companyId: companyAId,
        idempotencyKey: `bi01cl-m3-race-b-${runSuffix}`,
        source: 'operational',
        competenceYear: mMinus3.year,
        competenceMonth: mMinus3.month,
        expectedEvidenceFingerprint: revM3.data.evidence.evidenceFingerprint,
        checklistFingerprint: revM3.data.checklist?.fingerprint,
        checklistAcknowledged: true,
        generalExpensesCoverageAttested: true,
        note: 'Fechamento concorrente',
      }),
    ])
    const raceSuccesses = [raceA, raceB].filter((r) => r.ok)
    const raceFailures = [raceA, raceB].filter((r) => !r.ok)
    expect(raceSuccesses).toHaveLength(1)
    expect(raceFailures).toHaveLength(1)
    if (raceSuccesses[0]!.ok) {
      expect(raceSuccesses[0]!.data.closingSequence).toBe(2)
      expect(raceSuccesses[0]!.data.resultAfterGeneralExpensesCents).toBe(400_00n)
    }
    if (!raceFailures[0]!.ok) {
      expect(raceFailures[0]!.code).toBe('conflict')
    }

    // Liquida G2 (R$ 50) em caixa em mCurrent DEPOIS de fechar mMinus3:
    // NÃO duplica a despesa E NÃO invalida o fechamento de mMinus3!
    const g2Pay = await financeService.recordSettlement({
      companyId: companyAId,
      idempotencyKey: `bi01cl-g2-pay-${runSuffix}`,
      obligationId: g2.data.obligationId,
      expectedVersion: g2.data.version,
      amountCents: cents(50_00),
      settlementDate: mCurrent.date,
      paymentMethod: 'pix',
    })
    if (!g2Pay.ok) throw new Error(`Falha pagamento posterior G2: ${g2Pay.message}`)

    // =========================================================================
    // 4. Fecha mMinus2 (empate R$ 600) e mMinus1 (custo desconhecido -> sem dedução e fora de recorde)
    // =========================================================================
    const revM2 = await analyticsService.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mMinus2.year,
      competenceMonth: mMinus2.month,
    })
    expect(revM2.ok).toBe(true)
    if (!revM2.ok) throw new Error(revM2.message)
    const closeM2Seq1 = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `bi01cl-m2-seq1-${runSuffix}`,
      source: 'operational',
      competenceYear: mMinus2.year,
      competenceMonth: mMinus2.month,
      expectedEvidenceFingerprint: revM2.data.evidence.evidenceFingerprint,
      checklistFingerprint: revM2.data.checklist?.fingerprint,
      checklistAcknowledged: true,
      note: 'Recebimentos e despesas conferidos.',
      generalExpensesCoverageAttested: true,
    })
    expect(closeM2Seq1.ok).toBe(true)

    const revM1 = await analyticsService.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mMinus1.year,
      competenceMonth: mMinus1.month,
    })
    expect(revM1.ok).toBe(true)
    if (!revM1.ok) throw new Error(revM1.message)
    expect(revM1.data.hasIncompleteCost).toBe(true)
    expect(revM1.data.wouldBeRecordEligibleAfterClose).toBe(false)
    expect(revM1.data.wouldComputeResultAfterGeneralExpensesIfAttested).toBe(false)
    const closeM1 = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `bi01cl-m1-${runSuffix}`,
      source: 'operational',
      competenceYear: mMinus1.year,
      competenceMonth: mMinus1.month,
      expectedEvidenceFingerprint: revM1.data.evidence.evidenceFingerprint,
      checklistFingerprint: revM1.data.checklist?.fingerprint,
      checklistAcknowledged: true,
      note: 'Mês conferido com custo parcial.',
      generalExpensesCoverageAttested: true,
    })
    expect(closeM1.ok).toBe(true)
    if (closeM1.ok) {
      expect(closeM1.data.realizedProfitCents).toBeNull()
      expect(closeM1.data.resultAfterGeneralExpensesCents).toBeNull()
    }

    // Consulta completa mMinus5..mCurrent:
    // - mMinus5: no_data (ausência)
    // - mMinus4: zero_activity_confirmed (R$ 0,00 verificado)
    // - mMinus3: closed + valid (mesmo após pagar G2 em caixa!) -> lucro R$ 600, despesas R$ 200, após despesas R$ 400
    // - mMinus2: closed + valid -> lucro R$ 600 (empate com mMinus3!)
    // - mMinus1: closed + partial_cost -> fora de recorde, sem resultado após despesas
    // - mCurrent: unconfirmed -> lucro R$ 900 parcial, fora do recorde fechado (destacado em partialHighlights)
    const fullOp = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mMinus5.key,
      endMonth: mCurrent.key,
    })
    expect(fullOp.ok).toBe(true)
    if (!fullOp.ok || fullOp.data.source !== 'operational') throw new Error('Falha fullOp')

    const byKey = new Map(fullOp.data.competenceSeries.map((p) => [p.competenceKey, p]))
    expect(byKey.get(mMinus5.key)!.coverageStatus).toBe('no_data')
    expect(byKey.get(mMinus5.key)!.realizedProfit).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'no_data',
    })

    expect(byKey.get(mMinus4.key)!.coverageStatus).toBe('zero_activity_confirmed')
    expect(byKey.get(mMinus4.key)!.realizedProfit).toEqual({ status: 'available', value: 0n })
    expect(byKey.get(mMinus4.key)!.recordEligibility.eligible).toBe(true)

    const ptM3 = byKey.get(mMinus3.key)!
    expect(ptM3.closingStatus).toBe('closed')
    expect(ptM3.closingEvidence?.validationStatus).toBe('valid')
    expect(ptM3.realizedProfit).toEqual({ status: 'available', value: 600_00n })
    expect(ptM3.recordedGeneralExpensesReferenceCents).toBe(200_00n)
    expect(ptM3.resultAfterGeneralExpenses).toEqual({
      status: 'available',
      value: 400_00n,
      deductedGeneralExpensesCents: 200_00n,
      deductedObligationCount: 2,
      policyVersion: 'operational_v1_attested_once_per_competence',
    })

    const ptM1 = byKey.get(mMinus1.key)!
    expect(ptM1.closingStatus).toBe('closed')
    expect(ptM1.coverageStatus).toBe('partial_cost')
    expect(ptM1.recordEligibility.eligible).toBe(false)
    expect(ptM1.resultAfterGeneralExpenses).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'cost_unknown',
    })

    // Empate preservado entre mMinus3 e mMinus2 (R$ 600); mCurrent (R$ 900) fora do recorde fechado!
    expect(fullOp.data.recordSummary.status).toBe('tied')
    expect(fullOp.data.recordSummary.isTie).toBe(true)
    expect(fullOp.data.recordSummary.recordProfitCents).toBe(600_00n)
    expect(fullOp.data.recordSummary.tiedMonths.map((w) => w.competenceKey)).toEqual([
      mMinus3.key,
      mMinus2.key,
    ])
    const curHighlight = fullOp.data.recordSummary.partialHighlights.find(
      (h) => h.competenceKey === mCurrent.key,
    )
    expect(curHighlight).toMatchObject({
      exceedsClosedRecord: true,
      deltaAgainstClosedRecordCents: 300_00n,
    })

    // Caixa segue estritamente a data efetiva (pagamento posterior de G2 aparece em mCurrent, não em mMinus3)
    if (fullOp.data.cashSeries.status === 'available') {
      const cashCur = fullOp.data.cashSeries.byMonth.find((m) => m.competenceKey === mCurrent.key)!
      expect(cashCur.byOrigin.general_expense).toBe(140_00n) // R$ 90 (G1 p2) + R$ 50 (G2)
    }

    // Recorte filtrado não deduz despesa geral da empresa
    const filteredGpu = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mMinus3.key,
      endMonth: mMinus3.key,
      category: 'GPU',
    })
    expect(filteredGpu.ok).toBe(true)
    if (filteredGpu.ok && filteredGpu.data.source === 'operational') {
      expect(filteredGpu.data.competenceSeries[0]!.resultAfterGeneralExpenses).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'narrow_filter_excludes_company_general_expenses',
      })
    }

    // =========================================================================
    // 5. Alteração retroativa invalida elegibilidade até nova conferência sem sobrescrever histórico
    // =========================================================================
    // (a) Despesa geral retroativa em mMinus2 (invalida o empate de mMinus2!)
    const retroExpM2 = await financeService.createObligation({
      companyId: companyAId,
      idempotencyKey: `bi01cl-retro-m2-${runSuffix}`,
      obligationOrigin: 'general_expense',
      description: 'Despesa retroativa mMinus2',
      competenceDate: mMinus2.date,
      originalAmountCents: cents(75_00),
    })
    if (!retroExpM2.ok) throw new Error(`Falha despesa retroativa mMinus2: ${retroExpM2.message}`)

    // (b) Venda retroativa em mMinus4 (que era zero confirmado!)
    const retroSaleM4 = await salesService.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: `bi01cl-retro-m4-${runSuffix}`,
      deliveryDate: mMinus4.date,
      salesChannel: 'direct_local',
      items: [{ itemId: psuRetro!.id, expectedVersion: psuRetroVer, grossAmountCents: cents(250_00) }],
    })
    if (!retroSaleM4.ok) throw new Error(`Falha venda retroativa mMinus4: ${retroSaleM4.message}`)

    // Tentativa de fechar mMinus2 com o fingerprint ANTIGO -> falha com conflict (closing_evidence_stale)!
    const staleConfirmM2 = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `bi01cl-m2-stale-${runSuffix}`,
      source: 'operational',
      competenceYear: mMinus2.year,
      competenceMonth: mMinus2.month,
      expectedEvidenceFingerprint: revM2.data.evidence.evidenceFingerprint,
      generalExpensesCoverageAttested: true,
    })
    expect(staleConfirmM2.ok).toBe(false)
    if (!staleConfirmM2.ok) {
      expect(staleConfirmM2.code).toBe('conflict')
      expect(staleConfirmM2.message).toContain('closing_evidence_stale')
    }

    // Releitura comprova invalidação imediata de mMinus2 e mMinus4; empate desfeito -> apenas mMinus3 vencedor!
    const afterRetro = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mMinus4.key,
      endMonth: mMinus2.key,
    })
    expect(afterRetro.ok).toBe(true)
    if (!afterRetro.ok || afterRetro.data.source !== 'operational') throw new Error('Falha afterRetro')
    const [afterM4, afterM3, afterM2] = afterRetro.data.competenceSeries

    expect(afterM4!.closingStatus).toBe('unconfirmed')
    expect(afterM4!.coverageStatus).toBe('unverified_coverage')
    expect(afterM4!.recordEligibility.eligible).toBe(false)
    expect(afterM4!.closingEvidence).toMatchObject({
      validationStatus: 'invalidated_by_retroactive_change',
      invalidationReasons: ['activity_changed'],
    })

    expect(afterM3!.closingStatus).toBe('closed')
    expect(afterM3!.closingEvidence?.validationStatus).toBe('valid')

    expect(afterM2!.closingStatus).toBe('unconfirmed')
    expect(afterM2!.coverageStatus).toBe('unverified_coverage')
    expect(afterM2!.recordEligibility.eligible).toBe(false)
    expect(afterM2!.resultAfterGeneralExpenses).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'closing_invalidated_by_retroactive_change',
    })
    expect(afterM2!.closingEvidence).toMatchObject({
      validationStatus: 'invalidated_by_retroactive_change',
      invalidationReasons: ['general_expenses_changed'],
    })
    expect(afterRetro.data.recordSummary.status).toBe('single_winner')
    expect(afterRetro.data.recordSummary.tiedMonths.map((w) => w.competenceKey)).toEqual([mMinus3.key])

    // Nova conferência e re-fechamento de mMinus2 gera closingSequence = 2 preservando seq 1!
    const revM2Again = await analyticsService.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mMinus2.year,
      competenceMonth: mMinus2.month,
    })
    expect(revM2Again.ok).toBe(true)
    if (!revM2Again.ok) throw new Error(revM2Again.message)
    expect(revM2Again.data.canClose).toBe(true)
    expect(revM2Again.data.latestClosing?.validationStatus).toBe('invalidated_by_retroactive_change')
    expect(revM2Again.data.evidence.evidenceFingerprint).not.toBe(
      revM2.data.evidence.evidenceFingerprint,
    )

    const closeM2Seq2 = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `bi01cl-m2-seq2-${runSuffix}`,
      source: 'operational',
      competenceYear: mMinus2.year,
      competenceMonth: mMinus2.month,
      expectedEvidenceFingerprint: revM2Again.data.evidence.evidenceFingerprint,
      checklistFingerprint: revM2Again.data.checklist?.fingerprint,
      checklistAcknowledged: true,
      generalExpensesCoverageAttested: true,
      note: 'Re-fechado após conferência de despesa retroativa',
    })
    expect(closeM2Seq2.ok).toBe(true)
    if (closeM2Seq2.ok) {
      expect(closeM2Seq2.data.closingSequence).toBe(2)
      expect(closeM2Seq2.data.realizedProfitCents).toBe(600_00n)
      expect(closeM2Seq2.data.generalExpensesTotalCents).toBe(75_00n)
      expect(closeM2Seq2.data.resultAfterGeneralExpensesCents).toBe(525_00n)
    }

    // Histórico append-only preserva seq 1 ('superseded') e seq 2 ('valid')
    const m2History = await analyticsService.listPeriodClosings(companyAId, {
      source: 'operational',
      startMonth: mMinus2.key,
      endMonth: mMinus2.key,
    })
    expect(m2History.ok).toBe(true)
    if (m2History.ok) {
      expect(m2History.data).toHaveLength(2)
      expect(m2History.data[0]).toMatchObject({
        closingSequence: 2,
        isLatestForPeriod: true,
        validationStatus: 'valid',
      })
      expect(m2History.data[1]).toMatchObject({
        closingSequence: 1,
        isLatestForPeriod: false,
        validationStatus: 'superseded',
      })
    }

    // =========================================================================
    // 6. Fonte legada (MIG-02): fechamento explícito por fonte, sem dedução automática
    //    de despesas e visão conciliada bloqueada até MIG-03 e D-11/D-18
    // =========================================================================
    const legacyHash = 'e'.repeat(64)
    const legacyComp = parseLegacyBusinessDate({
      precision: 'month_only',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
    })
    const prov = {
      fileName: 'legado-fechamento.xlsx',
      contentSha256: legacyHash,
      sheetName: 'Vendas',
      sheetIndex: 0,
      rowNumber: 2,
      mappingVersion: MIGRATION_MAPPING_VERSION,
      preparedAt: new Date().toISOString(),
    }
    const reviewMigInput: ReviewMigrationBatchInput = {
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
          rowId: 'leg-cl-1',
          selected: true,
          provenance: prov,
          original: {
            rawProductName: 'Placa Legada Fechamento',
            normalizedProductName: 'Placa Legada Fechamento',
            isNumericProductName: false,
            rawQuantity: '1',
            quantity: 1,
            rawUnitCost: 'R$ 500,00',
            unitCostCents: cents(500_00),
            isExplicitZeroCost: false,
            rawUnitSalePrice: 'R$ 900,00',
            unitSalePriceCents: cents(900_00),
            isExplicitZeroSalePrice: false,
            informedTotalCostCents: cents(500_00),
            informedTotalCostSource: 'formula_cache' as const,
            informedTotalRevenueCents: cents(900_00),
            informedTotalRevenueSource: 'formula_cache' as const,
            suggestedCompetence: legacyComp,
            originalIssues: [],
          },
          revised: {
            productName: 'Placa Legada Fechamento',
            numericProductNameConfirmed: false,
            quantity: 1,
            unitCostCents: cents(500_00),
            unitSalePriceCents: cents(900_00),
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
          rowId: 'leg-exp-cl-1',
          selected: true,
          provenance: { ...prov, rowNumber: 10 },
          original: {
            label: 'Comissão legada',
            sourceRowKind: 'expense_conference' as const,
            percentBasisPoints: null,
            rawPercentText: null,
            baseCents: null,
            calculatedAmountCents: cents(90_00),
            informedAmountCents: cents(90_00),
            informedAmountSource: 'direct' as const,
            divergenceCents: null,
            hasFormula: false,
            originalIssues: [],
          },
          revised: {
            label: 'Comissão legada',
            inputMode: 'fixed_amount' as const,
            percentBasisPoints: null,
            baseKind: null,
            baseCents: null,
            fixedAmountCents: cents(90_00),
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

    const migRev = await migService.reviewBatch(reviewMigInput)
    if (!migRev.ok || !migRev.data.canConfirm) {
      throw new Error(
        `Falha review MIG-02: ${migRev.ok ? JSON.stringify(migRev.data.fieldErrors) : migRev.message}`,
      )
    }
    const migConf = await migService.confirmBatch({
      ...reviewMigInput,
      idempotencyKey: `bi01cl-mig-${runSuffix}`,
      expectedReviewVersion: migRev.data.reviewVersion,
      userConfirmedEffect: true,
    })
    if (!migConf.ok) throw new Error(`Falha confirm MIG-02: ${migConf.message}`)

    const revLegM3 = await analyticsService.reviewPeriodClosing(companyAId, {
      source: 'legacy',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
    })
    expect(revLegM3.ok).toBe(true)
    if (!revLegM3.ok) throw new Error(revLegM3.message)
    expect(revLegM3.data.canAttestGeneralExpensesCoverage).toBe(false)
    expect(revLegM3.data.wouldComputeResultAfterGeneralExpensesIfAttested).toBe(false)

    // Tentar atestar dedução de despesas no legado diretamente via PostgREST HTTP -> rejeitado no servidor!
    const badLegHttp = await fetch(
      `${supabaseUrl.replace(/\/$/, '')}/rest/v1/rpc/confirm_bi01_period_closing`,
      {
        method: 'POST',
        headers: {
          apikey: publishableKey,
          Authorization: `Bearer ${ownerAAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          p_company_id: companyAId,
          p_idempotency_key: `bi01cl-leg-bad-${runSuffix}`,
          p_source: 'legacy',
          p_competence_year: mMinus3.year,
          p_competence_month: mMinus3.month,
          p_expected_evidence_fingerprint: revLegM3.data.evidence.evidenceFingerprint,
          p_general_expenses_coverage_attested: true,
        }),
      },
    )
    expect(badLegHttp.status).toBe(400)

    const closeLegM3 = await analyticsService.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: `bi01cl-leg-ok-${runSuffix}`,
      source: 'legacy',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
      expectedEvidenceFingerprint: revLegM3.data.evidence.evidenceFingerprint,
      checklistFingerprint: revLegM3.data.checklist?.fingerprint,
      checklistAcknowledged: true,
      note: 'Registros históricos conferidos.',
      generalExpensesCoverageAttested: false,
    })
    expect(closeLegM3.ok).toBe(true)
    if (closeLegM3.ok) {
      expect(closeLegM3.data.generalExpensesPolicyVersion).toBe(
        'legacy_disabled_pending_mig03_d11_d18',
      )
      expect(closeLegM3.data.resultAfterGeneralExpensesCents).toBeNull()
    }

    const readLeg = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'legacy',
      startMonth: mMinus3.key,
      endMonth: mMinus3.key,
    })
    expect(readLeg.ok).toBe(true)
    if (readLeg.ok && readLeg.data.source === 'legacy') {
      const legPt = readLeg.data.competenceSeries[0]!
      expect(legPt.closingStatus).toBe('closed')
      expect(legPt.realizedProfit).toEqual({ status: 'available', value: 400_00n })
      expect(legPt.legacyRecordedExpensesCents).toBe(90_00n)
      expect(legPt.resultAfterGeneralExpenses).toEqual({
        status: 'unavailable',
        value: null,
        reason: 'legacy_expense_deduction_disabled_pending_mig03_d11_d18',
      })
    }

    // Visão conciliada segue indisponível até MIG-03 e D-11/D-18
    const reconciled = await analyticsService.queryMonthlyMetrics(companyAId, {
      source: 'reconciled',
      startMonth: mMinus3.key,
      endMonth: mMinus3.key,
    })
    expect(reconciled.ok).toBe(true)
    if (reconciled.ok && reconciled.data.source === 'reconciled') {
      expect(reconciled.data.available).toBe(false)
      expect(reconciled.data.status).toBe('unavailable_pending_mig03')
      expect(reconciled.data.series).toBeNull()
    }
  })
})
