import { randomUUID } from 'node:crypto'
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
import { buildOpeningUnitKey } from '../../src/migration/openingDomain'
import type { OpeningStockUnitInput, ReviewOpeningInput } from '../../src/migration/openingTypes'
import { createSupabaseMigrationOpeningService } from '../../src/migration/supabaseMigrationOpeningReviewService'
import { createSupabaseSalesService } from '../../src/sales/supabaseSalesService'
import { snapshotUntouched } from './mig03-opening-fixtures'

/**
 * Prova de coexistência backend MIG-03 (efetivação da abertura) + BI-01 (fechamento mensal)
 * após todas as migrations aplicadas (incluindo a reconciliação aditiva 20261212030000).
 *
 * Cobre via Auth + PostgREST + PostgreSQL reais (dados estritamente sintéticos):
 * 1. União de comandos, guarda de owner e grants em get_idempotent_command_result e
 *    abandon_idempotent_command.
 * 2. Preservação dos casos NEG/FIN (venda e obrigação financeira: confirmar, consultar e abandonar).
 * 3. BI-01: fechar mês operacional com atividade, mês operacional sem atividade e mês legado sem
 *    atividade; consultar recibo; replay; encerrar chave nova; isolamento por empresa, ator e
 *    usuário revogado; ausência de efeitos colaterais.
 * 4. MIG-03: confirmar abertura com estoque (criação + vínculo) e saldos (caixa + receber com
 *    detalhamento + pagar zerado); consultar recibo; replay; encerrar chave nova; isolamento por
 *    empresa, ator e usuário revogado; ausência de efeitos colaterais em BI-01, caixa e vendas.
 */

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente para o teste de coexistência: ${name}`)
  }
  return value
}

function createPublicClient(url: string, key: string): SupabaseClient {
  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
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

function manualUnit(
  companyId: string,
  entryId: string,
  entryDate: string,
  overrides: Partial<OpeningStockUnitInput> = {},
): OpeningStockUnitInput {
  return {
    unitKey: buildOpeningUnitKey(entryId, 1),
    rowId: entryId,
    origin: { kind: 'manual_entry', companyId, entryId, unitOrdinal: 1 },
    declaredRowQuantity: 1,
    provenance: null,
    selected: true,
    disposition: 'create_physical_unit',
    original: { rawProductName: null, rawQuantity: null, rawUnitCost: null, rawEntryDate: null },
    title: `Peça Coexistência ${entryId}`,
    category: 'GPU',
    condition: 'used',
    status: 'available',
    unitCost: { kind: 'declared', cents: cents(450_00) },
    entryDate: parseLegacyBusinessDate({ precision: 'exact_date', businessDate: entryDate }),
    listedPriceCents: cents(790_00),
    serialNumber: null,
    acknowledgedSuggestionItemIds: [],
    linkTargetItemId: null,
    notes: null,
    ...overrides,
  }
}

describe('MIG-03 + BI-01 · Coexistência de abertura, fechamento mensal e reconciliação idempotente', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 100_000)}`
  const password = `SenhaCoex!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient

  let companyAId = ''
  let companyBId = ''
  let ownerA1Client!: SupabaseClient
  let ownerA2Client!: SupabaseClient
  let revokedAClient!: SupabaseClient
  let ownerBClient!: SupabaseClient
  let anonClient!: SupabaseClient

  let today = ''
  let mMinus4!: ReturnType<typeof monthDayRelative>
  let mMinus3!: ReturnType<typeof monthDayRelative>
  let mMinus2!: ReturnType<typeof monthDayRelative>
  let mMinus1!: ReturnType<typeof monthDayRelative>

  async function signInUser(email: string): Promise<SupabaseClient> {
    const client = createPublicClient(supabaseUrl, publishableKey)
    const res = await client.auth.signInWithPassword({ email, password })
    if (res.error || !res.data.session) {
      throw new Error(`Falha ao autenticar ${email}: ${res.error?.message}`)
    }
    return client
  }

  async function tableCounts(companyId: string): Promise<Record<string, number>> {
    const tables = [
      'acquisitions',
      'inventory_items',
      'inventory_item_events',
      'financial_obligations',
      'financial_settlements',
      'cash_entries',
      'sales',
      'sale_lines',
      'legacy_sales_records',
      'legacy_period_expenses',
      'company_openings',
      'opening_stock_units',
      'opening_balances',
      'opening_balance_items',
      'monthly_period_closings',
    ] as const
    const out: Record<string, number> = {}
    for (const table of tables) {
      const res = await pgAdmin.query<{ n: string }>(
        `select count(*)::text as n from public.${table} where company_id = $1`,
        [companyId],
      )
      out[table] = Number(res.rows[0]!.n)
    }
    return out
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
    mMinus4 = monthDayRelative(today, -4, 10)
    mMinus3 = monthDayRelative(today, -3, 10)
    mMinus2 = monthDayRelative(today, -2, 10)
    mMinus1 = monthDayRelative(today, -1, 15)

    const ownerA1Email = `coex-a1-${runSuffix}@exemplo.invalid`
    const ownerA2Email = `coex-a2-${runSuffix}@exemplo.invalid`
    const revokedAEmail = `coex-rev-${runSuffix}@exemplo.invalid`
    const ownerBEmail = `coex-b-${runSuffix}@exemplo.invalid`

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerA1Email,
      password,
      companyName: `Coexistência A ${runSuffix}`,
      timezone: 'America/Sao_Paulo',
    })
    companyAId = provA.company.id

    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `Coexistência B ${runSuffix}`,
      timezone: 'America/Sao_Paulo',
    })
    companyBId = provB.company.id

    // Segundo owner ativo na mesma Empresa A (para validar escopo de ator em chaves de idempotência)
    const createdA2 = await adminClient.auth.admin.createUser({
      email: ownerA2Email,
      password,
      email_confirm: true,
    })
    if (createdA2.error || !createdA2.data.user) {
      throw new Error(`Falha ao criar ownerA2: ${createdA2.error?.message}`)
    }
    await pgAdmin.query(
      `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')`,
      [companyAId, createdA2.data.user.id],
    )

    // Usuário com vínculo revogado na Empresa A
    const createdRev = await adminClient.auth.admin.createUser({
      email: revokedAEmail,
      password,
      email_confirm: true,
    })
    if (createdRev.error || !createdRev.data.user) {
      throw new Error(`Falha ao criar revokedA: ${createdRev.error?.message}`)
    }
    await pgAdmin.query(
      `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'revoked')`,
      [companyAId, createdRev.data.user.id],
    )

    ownerA1Client = await signInUser(ownerA1Email)
    ownerA2Client = await signInUser(ownerA2Email)
    revokedAClient = await signInUser(revokedAEmail)
    ownerBClient = await signInUser(ownerBEmail)
    anonClient = createPublicClient(supabaseUrl, publishableKey)
  })

  afterAll(async () => {
    await pgAdmin?.end()
  })

  it('audita união de comandos, guarda de owner, SECURITY DEFINER e grants mínimos após todas as migrations', async () => {
    const fnMeta = await pgAdmin.query<{
      proname: string
      prosecdef: boolean
      proconfig: string[] | null
      definition: string
    }>(`
      select p.proname, p.prosecdef, p.proconfig, pg_catalog.pg_get_functiondef(p.oid) as definition
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname in ('get_idempotent_command_result', 'abandon_idempotent_command')
       order by p.proname
    `)
    expect(fnMeta.rows).toHaveLength(2)
    for (const row of fnMeta.rows) {
      expect(row.prosecdef).toBe(true)
      expect(row.proconfig).toContain('search_path=pg_catalog')
      expect(row.definition).toContain("'confirm_opening'")
      expect(row.definition).toContain("'confirm_bi01_period_closing'")
      expect(row.definition).toContain("'confirm_sale'")
      expect(row.definition).toContain("'create_financial_obligation'")
      expect(row.definition).toContain('internal.assert_opening_owner')
      expect(row.definition).toContain("m.role = 'owner'")
    }

    const routineGrants = await pgAdmin.query<{
      routine_name: string
      grantee: string
      privilege_type: string
    }>(`
      select routine_name, grantee, privilege_type
        from information_schema.role_routine_grants
       where routine_schema = 'public'
         and routine_name in (
           'get_idempotent_command_result',
           'abandon_idempotent_command',
           'confirm_migration_opening',
           'review_migration_opening',
           'get_migration_opening_state',
           'review_bi01_period_closing',
           'confirm_bi01_period_closing',
           'list_bi01_period_closings',
           'query_bi01_operational_dataset',
           'query_bi01_legacy_dataset'
         )
         and grantee in ('PUBLIC', 'anon', 'authenticated')
       order by routine_name, grantee
    `)
    expect(routineGrants.rows).toEqual([
      { routine_name: 'abandon_idempotent_command', grantee: 'authenticated', privilege_type: 'EXECUTE' },
      { routine_name: 'confirm_bi01_period_closing', grantee: 'authenticated', privilege_type: 'EXECUTE' },
      { routine_name: 'confirm_migration_opening', grantee: 'authenticated', privilege_type: 'EXECUTE' },
      { routine_name: 'get_idempotent_command_result', grantee: 'authenticated', privilege_type: 'EXECUTE' },
      { routine_name: 'get_migration_opening_state', grantee: 'authenticated', privilege_type: 'EXECUTE' },
      { routine_name: 'list_bi01_period_closings', grantee: 'authenticated', privilege_type: 'EXECUTE' },
      { routine_name: 'query_bi01_legacy_dataset', grantee: 'authenticated', privilege_type: 'EXECUTE' },
      { routine_name: 'query_bi01_operational_dataset', grantee: 'authenticated', privilege_type: 'EXECUTE' },
      { routine_name: 'review_bi01_period_closing', grantee: 'authenticated', privilege_type: 'EXECUTE' },
      { routine_name: 'review_migration_opening', grantee: 'authenticated', privilege_type: 'EXECUTE' },
    ])
  })

  it('mantém NEG/FIN, confirma/reconcilia/abandona BI-01 e MIG-03 sem efeitos colaterais e isola empresa, ator e revogado', async () => {
    const acqA1 = createSupabaseAcquisitionsService(ownerA1Client)
    const invA1 = createSupabaseInventoryService(ownerA1Client)
    const finA1 = createSupabaseFinanceService(ownerA1Client)
    const salesA1 = createSupabaseSalesService(ownerA1Client)

    const analyticsA1 = createSupabaseAnalyticsService(ownerA1Client)
    const analyticsA2 = createSupabaseAnalyticsService(ownerA2Client)
    const analyticsRev = createSupabaseAnalyticsService(revokedAClient)
    const analyticsB = createSupabaseAnalyticsService(ownerBClient)
    const analyticsAnon = createSupabaseAnalyticsService(anonClient)

    const openingA1 = createSupabaseMigrationOpeningService(ownerA1Client)
    const openingA2 = createSupabaseMigrationOpeningService(ownerA2Client)
    const openingRev = createSupabaseMigrationOpeningService(revokedAClient)
    const openingB = createSupabaseMigrationOpeningService(ownerBClient)
    const openingAnon = createSupabaseMigrationOpeningService(anonClient)

    // =========================================================================
    // 1. Casos NEG/FIN preservados após a migration aditiva
    // =========================================================================
    const acqRes = await acqA1.createAcquisition({
      companyId: companyAId,
      idempotencyKey: `coex-acq-${runSuffix}`,
      acquisitionType: 'lot',
      title: 'Lote Coexistência Sintético',
      competenceDate: mMinus3.date,
      contractedAmountCents: cents(700_00),
      directFreightCents: cents(0),
      freightMode: 'additional',
      allocationMode: 'manual',
      items: [
        {
          category: 'GPU',
          title: 'GPU Venda M-2',
          condition: 'used',
          allocated_cost_cents: cents(400_00),
          listed_price_cents: cents(950_00),
        },
        {
          category: 'SSD',
          title: 'SSD Estoque Pré-existente',
          condition: 'used',
          allocated_cost_cents: cents(300_00),
          listed_price_cents: cents(520_00),
        },
      ],
    })
    expect(acqRes.ok).toBe(true)
    if (!acqRes.ok) return
    const [gpuForSale, ssdToLink] = acqRes.data.items

    const prepGpu = await invA1.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `coex-prep-gpu-${runSuffix}`,
      itemId: gpuForSale!.id,
      expectedVersion: 1,
      recordKind: 'inspection',
      businessDate: mMinus3.date,
      summary: 'Inspeção GPU',
      targetStatus: 'available',
      directCostCents: null,
      costDescription: null,
    })
    expect(prepGpu.ok).toBe(true)
    if (!prepGpu.ok) return

    const prepSsd = await invA1.recordTechnicalEvent!({
      companyId: companyAId,
      idempotencyKey: `coex-prep-ssd-${runSuffix}`,
      itemId: ssdToLink!.id,
      expectedVersion: 1,
      recordKind: 'inspection',
      businessDate: mMinus3.date,
      summary: 'Inspeção SSD',
      targetStatus: 'available',
      directCostCents: null,
      costDescription: null,
    })
    expect(prepSsd.ok).toBe(true)

    // FIN-01: criar despesa geral em M-2 + consultar recibo + abandonar chave nova
    const finKey = `coex-fin-exp-${runSuffix}`
    const finRes = await finA1.createObligation({
      companyId: companyAId,
      idempotencyKey: finKey,
      obligationOrigin: 'general_expense',
      description: 'Hospedagem sintética M-2',
      competenceDate: mMinus2.date,
      originalAmountCents: cents(100_00),
    })
    expect(finRes.ok).toBe(true)
    if (!finRes.ok) return

    const finCheck = await finA1.checkCommandResult(companyAId, 'create_financial_obligation', finKey)
    expect(finCheck).toMatchObject({
      ok: true,
      data: {
        status: 'completed',
        commandType: 'create_financial_obligation',
        result: { obligationId: finRes.data.obligationId },
      },
    })

    const finAbandonKey = `coex-fin-abandon-${runSuffix}`
    const finAbandon = await finA1.abandonCommand(
      companyAId,
      'create_financial_obligation',
      finAbandonKey,
    )
    expect(finAbandon).toMatchObject({ ok: true, data: { outcome: 'abandoned' } })
    expect(
      await finA1.checkCommandResult(companyAId, 'create_financial_obligation', finAbandonKey),
    ).toMatchObject({ ok: true, data: { status: 'abandoned' } })

    // NEG-02: confirmar venda em M-2 + consultar recibo + abandonar chave nova
    const saleKey = `coex-sale-m2-${runSuffix}`
    const saleRes = await salesA1.confirmSale({
      originKind: 'direct',
      companyId: companyAId,
      idempotencyKey: saleKey,
      deliveryDate: mMinus2.date,
      salesChannel: 'direct_local',
      items: [{ itemId: gpuForSale!.id, expectedVersion: prepGpu.data.version, grossAmountCents: cents(950_00) }],
    })
    expect(saleRes.ok).toBe(true)
    if (!saleRes.ok) return

    const saleCheck = await salesA1.checkCommandResult(companyAId, 'confirm_sale', saleKey)
    expect(saleCheck).toMatchObject({
      ok: true,
      data: {
        status: 'completed',
        commandType: 'confirm_sale',
        result: { saleId: saleRes.data.saleId },
      },
    })

    const saleAbandonKey = `coex-sale-abandon-${runSuffix}`
    const saleAbandon = await salesA1.abandonCommand(companyAId, 'confirm_sale', saleAbandonKey)
    expect(saleAbandon).toMatchObject({ ok: true, data: { outcome: 'abandoned' } })
    expect(
      await salesA1.checkCommandResult(companyAId, 'confirm_sale', saleAbandonKey),
    ).toMatchObject({ ok: true, data: { status: 'abandoned' } })

    // =========================================================================
    // 2. BI-01: confirmar mês com atividade (M-2 operacional), mês sem atividade
    //    (M-4 operacional e M-3 legado), consultar recibo, replay, abandonar
    //    chave nova e validar isolamento / ausência de efeitos colaterais.
    // =========================================================================
    const countsBeforeBi01 = await tableCounts(companyAId)

    // 2a. Mês operacional COM atividade (M-2: venda lucro R$ 550, despesa geral R$ 100)
    const revOpAct = await analyticsA1.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mMinus2.year,
      competenceMonth: mMinus2.month,
    })
    expect(revOpAct.ok).toBe(true)
    if (!revOpAct.ok) return
    expect(revOpAct.data.canClose).toBe(true)
    expect(revOpAct.data.evidence.activityFactCount).toBeGreaterThan(0)
    expect(revOpAct.data.evidence.emptyActivitySetVerified).toBe(false)

    const bi01ActKey = `coex-bi01-op-act-${runSuffix}`
    const closeOpAct = await analyticsA1.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: bi01ActKey,
      source: 'operational',
      competenceYear: mMinus2.year,
      competenceMonth: mMinus2.month,
      expectedEvidenceFingerprint: revOpAct.data.evidence.evidenceFingerprint,
      zeroActivityVerified: false,
      generalExpensesCoverageAttested: true,
      note: 'Fechamento operacional com atividade',
    })
    expect(closeOpAct.ok).toBe(true)
    if (!closeOpAct.ok) return
    expect(closeOpAct.data.replayed).toBe(false)
    expect(closeOpAct.data.closingSequence).toBe(1)

    // Replay com mesma chave e payload idêntico
    const closeOpActReplay = await analyticsA1.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: bi01ActKey,
      source: 'operational',
      competenceYear: mMinus2.year,
      competenceMonth: mMinus2.month,
      expectedEvidenceFingerprint: revOpAct.data.evidence.evidenceFingerprint,
      zeroActivityVerified: false,
      generalExpensesCoverageAttested: true,
      note: 'Fechamento operacional com atividade',
    })
    expect(closeOpActReplay.ok).toBe(true)
    if (!closeOpActReplay.ok) return
    expect(closeOpActReplay.data.replayed).toBe(true)
    expect(closeOpActReplay.data.closingId).toBe(closeOpAct.data.closingId)
    expect(closeOpActReplay.data.executionId).toBe(closeOpAct.data.executionId)

    // Consulta de recibo (ownerA1)
    const bi01ActCheck = await analyticsA1.checkPeriodClosingCommand(companyAId, bi01ActKey)
    expect(bi01ActCheck).toMatchObject({
      ok: true,
      data: {
        status: 'completed',
        executionId: closeOpAct.data.executionId,
        receipt: {
          closingId: closeOpAct.data.closingId,
          closingSequence: 1,
        },
      },
    })

    // Escopo de ator na mesma empresa: ownerA2 não lê recibo de ownerA1 nem pode abandonar a chave
    expect(await analyticsA2.checkPeriodClosingCommand(companyAId, bi01ActKey)).toMatchObject({
      ok: true,
      data: { status: 'not_found' },
    })
    expect(await analyticsA2.abandonPeriodClosingCommand(companyAId, bi01ActKey)).toMatchObject({
      ok: false,
      code: 'conflict',
    })

    // 2b. Mês operacional SEM atividade (M-4) e mês legado SEM atividade (M-3)
    const revOpZero = await analyticsA1.reviewPeriodClosing(companyAId, {
      source: 'operational',
      competenceYear: mMinus4.year,
      competenceMonth: mMinus4.month,
    })
    expect(revOpZero.ok).toBe(true)
    if (!revOpZero.ok) return
    expect(revOpZero.data.canClose).toBe(true)
    expect(revOpZero.data.evidence.activityFactCount).toBe(0)
    expect(revOpZero.data.evidence.emptyActivitySetVerified).toBe(true)

    const bi01OpZeroKey = `coex-bi01-op-zero-${runSuffix}`
    const closeOpZero = await analyticsA1.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: bi01OpZeroKey,
      source: 'operational',
      competenceYear: mMinus4.year,
      competenceMonth: mMinus4.month,
      expectedEvidenceFingerprint: revOpZero.data.evidence.evidenceFingerprint,
      zeroActivityVerified: true,
      generalExpensesCoverageAttested: true,
      note: 'Sem movimento operacional em M-4',
    })
    expect(closeOpZero.ok).toBe(true)
    if (!closeOpZero.ok) return
    expect(closeOpZero.data.replayed).toBe(false)
    expect(await analyticsA1.checkPeriodClosingCommand(companyAId, bi01OpZeroKey)).toMatchObject({
      ok: true,
      data: {
        status: 'completed',
        executionId: closeOpZero.data.executionId,
      },
    })

    const revLegZero = await analyticsA1.reviewPeriodClosing(companyAId, {
      source: 'legacy',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
    })
    expect(revLegZero.ok).toBe(true)
    if (!revLegZero.ok) return
    expect(revLegZero.data.canClose).toBe(true)
    expect(revLegZero.data.evidence.activityFactCount).toBe(0)
    expect(revLegZero.data.evidence.emptyActivitySetVerified).toBe(true)

    const bi01LegZeroKey = `coex-bi01-leg-zero-${runSuffix}`
    const closeLegZero = await analyticsA1.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: bi01LegZeroKey,
      source: 'legacy',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
      expectedEvidenceFingerprint: revLegZero.data.evidence.evidenceFingerprint,
      zeroActivityVerified: true,
      note: 'Sem movimento legado em M-3',
    })
    expect(closeLegZero.ok).toBe(true)
    if (!closeLegZero.ok) return
    expect(closeLegZero.data.replayed).toBe(false)

    // Replay do fechamento legado
    const closeLegZeroReplay = await analyticsA1.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: bi01LegZeroKey,
      source: 'legacy',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
      expectedEvidenceFingerprint: revLegZero.data.evidence.evidenceFingerprint,
      zeroActivityVerified: true,
      note: 'Sem movimento legado em M-3',
    })
    expect(closeLegZeroReplay.ok).toBe(true)
    if (!closeLegZeroReplay.ok) return
    expect(closeLegZeroReplay.data.replayed).toBe(true)
    expect(closeLegZeroReplay.data.closingId).toBe(closeLegZero.data.closingId)

    // 2c. Encerrar chave nova para confirm_bi01_period_closing
    const bi01AbandonKey = `coex-bi01-abandon-${runSuffix}`
    expect(await analyticsA1.abandonPeriodClosingCommand(companyAId, bi01AbandonKey)).toMatchObject(
      {
        ok: true,
        data: { outcome: 'abandoned' },
      },
    )
    expect(await analyticsA1.checkPeriodClosingCommand(companyAId, bi01AbandonKey)).toMatchObject({
      ok: true,
      data: { status: 'abandoned' },
    })
    expect(await analyticsA2.checkPeriodClosingCommand(companyAId, bi01AbandonKey)).toMatchObject({
      ok: true,
      data: { status: 'not_found' },
    })
    expect(await analyticsA2.abandonPeriodClosingCommand(companyAId, bi01AbandonKey)).toMatchObject(
      {
        ok: false,
        code: 'conflict',
      },
    )
    const bi01AfterAbandon = await analyticsA1.confirmPeriodClosing({
      companyId: companyAId,
      idempotencyKey: bi01AbandonKey,
      source: 'legacy',
      competenceYear: mMinus4.year,
      competenceMonth: mMinus4.month,
      expectedEvidenceFingerprint: revLegZero.data.evidence.evidenceFingerprint,
      zeroActivityVerified: true,
    })
    expect(bi01AfterAbandon).toMatchObject({ ok: false, code: 'abandoned' })

    // 2d. Isolamento cross-company, usuário revogado e anônimo em BI-01
    for (const denied of [analyticsB, analyticsRev, analyticsAnon]) {
      const checkDenied = await denied.checkPeriodClosingCommand(companyAId, bi01ActKey)
      expect(checkDenied.ok).toBe(false)
      if (!checkDenied.ok) expect(['forbidden', 'session_expired']).toContain(checkDenied.code)

      const abandonDenied = await denied.abandonPeriodClosingCommand(
        companyAId,
        `denied-bi01-${randomUUID()}`,
      )
      expect(abandonDenied.ok).toBe(false)
      if (!abandonDenied.ok) expect(['forbidden', 'session_expired']).toContain(abandonDenied.code)

      const confirmDenied = await denied.confirmPeriodClosing({
        companyId: companyAId,
        idempotencyKey: `denied-bi01-conf-${randomUUID()}`,
        source: 'operational',
        competenceYear: mMinus4.year,
        competenceMonth: mMinus4.month,
        expectedEvidenceFingerprint: revOpZero.data.evidence.evidenceFingerprint,
        zeroActivityVerified: true,
      })
      expect(confirmDenied.ok).toBe(false)
      if (!confirmDenied.ok) expect(['forbidden', 'session_expired']).toContain(confirmDenied.code)
    }

    // 2e. Ausência de efeitos colaterais do BI-01 fora de monthly_period_closings
    const countsAfterBi01 = await tableCounts(companyAId)
    expect(countsAfterBi01).toEqual({
      ...countsBeforeBi01,
      monthly_period_closings: countsBeforeBi01.monthly_period_closings + 3,
    })

    // =========================================================================
    // 3. MIG-03: encerrar chave nova, confirmar abertura com estoque e saldos,
    //    consultar recibo, replay, isolamento e ausência de efeitos colaterais.
    // =========================================================================
    const openingInput: ReviewOpeningInput = {
      companyId: companyAId,
      cutoff: {
        referenceDate: mMinus1.date,
        sourceKind: 'manual_conference',
        sourceDescription: 'Conferência sintética coexistência MIG-03 + BI-01',
      },
      auditFiles: [],
      stockUnits: [
        manualUnit(companyAId, 'coex-create', mMinus2.date, { serialNumber: `SN-COEX-${runSuffix}` }),
        manualUnit(companyAId, 'coex-link', mMinus3.date, {
          disposition: 'link_existing_unit',
          linkTargetItemId: ssdToLink!.id,
        }),
      ],
      unselectedCandidateUnitsCount: 0,
      balances: [
        {
          nature: 'cash',
          amount: { kind: 'declared', cents: cents(2500_00) },
          conferredByUser: true,
          conferenceNote: 'Caixa conferido sintético',
          breakdown: null,
        },
        {
          nature: 'receivable',
          amount: { kind: 'declared', cents: cents(600_00) },
          conferredByUser: true,
          conferenceNote: 'A receber conferido',
          breakdown: [
            {
              itemKey: 'rec-coex-1',
              label: 'Parcela cliente sintético',
              counterpartyLabel: 'Cliente Coex',
              amountCents: cents(600_00),
              dueDate: parseLegacyBusinessDate({
                precision: 'month_only',
                competenceYear: mMinus1.year,
                competenceMonth: mMinus1.month,
              }),
            },
          ],
        },
        {
          nature: 'payable',
          amount: { kind: 'confirmed_zero', confirmedByUser: true },
          conferredByUser: true,
          conferenceNote: null,
          breakdown: null,
        },
      ],
      overlapDecisions: [],
      straddlingMonthDecisions: [],
    }

    const openingReview = await openingA1.reviewOpening(openingInput)
    expect(openingReview.ok).toBe(true)
    if (!openingReview.ok) return
    expect(openingReview.data.canConfirm).toBe(true)

    // 3a. Encerrar chave nova para confirm_opening
    const openingAbandonKey = `coex-mig03-abandon-${runSuffix}`
    expect(
      await openingA1.abandonOpeningCommand(companyAId, 'confirm_opening', openingAbandonKey),
    ).toMatchObject({
      ok: true,
      data: { status: 'abandoned', receipt: null },
    })
    expect(
      await openingA1.checkOpeningCommandResult(companyAId, 'confirm_opening', openingAbandonKey),
    ).toMatchObject({
      ok: true,
      data: { status: 'abandoned', receipt: null },
    })
    expect(
      await openingA2.checkOpeningCommandResult(companyAId, 'confirm_opening', openingAbandonKey),
    ).toMatchObject({
      ok: true,
      data: { status: 'not_found', receipt: null },
    })
    expect(
      await openingA2.abandonOpeningCommand(companyAId, 'confirm_opening', openingAbandonKey),
    ).toMatchObject({
      ok: false,
      code: 'idempotency_conflict',
    })

    // Tentativa de confirmar com chave abandonada é recusada sem efeito
    expect(
      await openingA1.confirmOpening({
        ...openingInput,
        idempotencyKey: openingAbandonKey,
        expectedReviewVersion: openingReview.data.reviewVersion,
        userConfirmedEffect: true,
      }),
    ).toMatchObject({ ok: false, code: 'command_abandoned' })

    // 3b. Confirmar abertura com estoque e saldos
    const untouchedBeforeOpening = await snapshotUntouched(pgAdmin, companyAId)
    const countsBeforeOpening = await tableCounts(companyAId)
    const openingConfirmKey = `coex-mig03-confirm-${runSuffix}`

    const openingConfirmed = await openingA1.confirmOpening({
      ...openingInput,
      idempotencyKey: openingConfirmKey,
      expectedReviewVersion: openingReview.data.reviewVersion,
      userConfirmedEffect: true,
    })
    expect(openingConfirmed.ok).toBe(true)
    if (!openingConfirmed.ok) return
    expect(openingConfirmed.data.replayed).toBe(false)
    expect(openingConfirmed.data.counters).toMatchObject({
      selectedUnits: 2,
      createdUnits: 1,
      linkedUnits: 1,
      balances: 3,
      balanceItems: 1,
    })

    // Ausência de efeitos colaterais da abertura em vendas, caixa, obrigações, aquisições, legado e fechamentos BI-01
    expect(await snapshotUntouched(pgAdmin, companyAId)).toEqual(untouchedBeforeOpening)
    const countsAfterOpening = await tableCounts(companyAId)
    expect(countsAfterOpening).toEqual({
      ...countsBeforeOpening,
      inventory_items: countsBeforeOpening.inventory_items + 1,
      inventory_item_events: countsBeforeOpening.inventory_item_events + 1,
      company_openings: 1,
      opening_stock_units: 2,
      opening_balances: 3,
      opening_balance_items: 1,
      monthly_period_closings: countsBeforeOpening.monthly_period_closings,
    })

    // Replay da abertura devolve recibo idêntico sem criar novos registros
    const openingReplay = await openingA1.confirmOpening({
      ...openingInput,
      idempotencyKey: openingConfirmKey,
      expectedReviewVersion: openingReview.data.reviewVersion,
      userConfirmedEffect: true,
    })
    expect(openingReplay.ok).toBe(true)
    if (!openingReplay.ok) return
    expect(openingReplay.data.replayed).toBe(true)
    expect(openingReplay.data.executionId).toBe(openingConfirmed.data.executionId)
    expect(openingReplay.data.openingId).toBe(openingConfirmed.data.openingId)
    expect(await tableCounts(companyAId)).toEqual(countsAfterOpening)

    // Consulta de recibo (ownerA1)
    expect(
      await openingA1.checkOpeningCommandResult(companyAId, 'confirm_opening', openingConfirmKey),
    ).toMatchObject({
      ok: true,
      data: {
        status: 'completed',
        executionId: openingConfirmed.data.executionId,
        receipt: { openingId: openingConfirmed.data.openingId },
      },
    })

    // Escopo de ator na mesma empresa: ownerA2 não enxerga recibo de ownerA1 nem pode abandonar a chave
    expect(
      await openingA2.checkOpeningCommandResult(companyAId, 'confirm_opening', openingConfirmKey),
    ).toMatchObject({
      ok: true,
      data: { status: 'not_found', receipt: null },
    })
    expect(
      await openingA2.abandonOpeningCommand(companyAId, 'confirm_opening', openingConfirmKey),
    ).toMatchObject({
      ok: false,
      code: 'idempotency_conflict',
    })

    // Isolamento cross-company, usuário revogado e anônimo em MIG-03
    for (const denied of [openingB, openingRev, openingAnon]) {
      const checkDenied = await denied.checkOpeningCommandResult(
        companyAId,
        'confirm_opening',
        openingConfirmKey,
      )
      expect(checkDenied.ok).toBe(false)
      if (!checkDenied.ok) expect(['forbidden', 'session_expired']).toContain(checkDenied.code)

      const abandonDenied = await denied.abandonOpeningCommand(
        companyAId,
        'confirm_opening',
        `denied-mig03-${randomUUID()}`,
      )
      expect(abandonDenied.ok).toBe(false)
      if (!abandonDenied.ok) expect(['forbidden', 'session_expired']).toContain(abandonDenied.code)

      const stateDenied = await denied.getOpeningState(companyAId)
      expect(stateDenied.ok).toBe(false)
      if (!stateDenied.ok) expect(['forbidden', 'session_expired']).toContain(stateDenied.code)
    }

    // =========================================================================
    // 4. Coexistência contínua pós-abertura e independência entre Empresa A e B
    // =========================================================================
    const opClosingsA = await analyticsA1.listPeriodClosings(companyAId, {
      source: 'operational',
      startMonth: mMinus4.key,
      endMonth: mMinus2.key,
    })
    expect(opClosingsA.ok).toBe(true)
    if (!opClosingsA.ok) return
    expect(opClosingsA.data).toHaveLength(2)
    expect(opClosingsA.data.every((c) => c.validationStatus === 'valid')).toBe(true)

    const legClosingsA = await analyticsA1.listPeriodClosings(companyAId, {
      source: 'legacy',
      startMonth: mMinus4.key,
      endMonth: mMinus2.key,
    })
    expect(legClosingsA.ok).toBe(true)
    if (!legClosingsA.ok) return
    expect(legClosingsA.data).toHaveLength(1)
    expect(legClosingsA.data[0]!.validationStatus).toBe('valid')

    const opMetricsA = await analyticsA1.queryMonthlyMetrics(companyAId, {
      source: 'operational',
      startMonth: mMinus4.key,
      endMonth: mMinus2.key,
    })
    expect(opMetricsA.ok).toBe(true)
    if (!opMetricsA.ok || opMetricsA.data.source !== 'operational') return
    expect(
      opMetricsA.data.competenceSeries.find((m) => m.competenceKey === mMinus2.key)?.closingStatus,
    ).toBe('closed')
    expect(
      opMetricsA.data.competenceSeries.find((m) => m.competenceKey === mMinus4.key)?.closingStatus,
    ).toBe('closed')

    // Empresa A lê abertura confirmada e Empresa B segue independente sem abertura da A
    const stateA = await openingA1.getOpeningState(companyAId)
    expect(stateA).toMatchObject({
      ok: true,
      data: { opening: { openingId: openingConfirmed.data.openingId } },
    })
    const stateB = await openingB.getOpeningState(companyBId)
    expect(stateB).toMatchObject({ ok: true, data: { opening: null } })

    const revB = await analyticsB.reviewPeriodClosing(companyBId, {
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
    })
    expect(revB.ok).toBe(true)
    if (!revB.ok) return
    const closeB = await analyticsB.confirmPeriodClosing({
      companyId: companyBId,
      idempotencyKey: `coex-b-close-${runSuffix}`,
      source: 'operational',
      competenceYear: mMinus3.year,
      competenceMonth: mMinus3.month,
      expectedEvidenceFingerprint: revB.data.evidence.evidenceFingerprint,
      zeroActivityVerified: true,
      generalExpensesCoverageAttested: true,
    })
    expect(closeB.ok).toBe(true)
    if (!closeB.ok) return
    expect(closeB.data.replayed).toBe(false)
    expect(await tableCounts(companyAId)).toEqual(countsAfterOpening)
  })
})
