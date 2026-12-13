import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import {
  parseLegacyBusinessDate,
  parseMoneyCents,
  type LegacyBusinessDate,
  type MoneyCents,
} from '../../src/domain/contracts'
import {
  evaluateMigrationBatchReview,
  formatIntraBatchCandidateId,
} from '../../src/migration/confirmationDomain'
import {
  MIGRATION_BATCH_CONFIRMATION_LIMITS,
  type ConfirmMigrationBatchInput,
  type ExistingLegacyRecordSummary,
  type MigrationAuditFileEntry,
  type MigrationExpenseRowSubmissionInput,
  type MigrationSalesRowSubmissionInput,
  type ReviewMigrationBatchInput,
} from '../../src/migration/confirmationTypes'
import { MIGRATION_MAPPING_VERSION } from '../../src/migration/limits'
import { createSupabaseMigrationConfirmationService } from '../../src/migration/supabaseMigrationConfirmationService'
import type { PreparedProvenance } from '../../src/migration/types'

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

const cents = (v: number): MoneyCents => parseMoneyCents(v)

const MARCH_2026: LegacyBusinessDate = parseLegacyBusinessDate({
  precision: 'month_only',
  competenceYear: 2026,
  competenceMonth: 3,
})

const APRIL_2026: LegacyBusinessDate = parseLegacyBusinessDate({
  precision: 'month_only',
  competenceYear: 2026,
  competenceMonth: 4,
})

const UNKNOWN_DATE: LegacyBusinessDate = parseLegacyBusinessDate({ precision: 'unknown' })

function makeHash(hexChar: string, suffix = ''): string {
  return (hexChar.repeat(64 - suffix.length) + suffix).slice(0, 64).toLowerCase()
}

function makeProvenance(overrides: Partial<PreparedProvenance> = {}): PreparedProvenance {
  return {
    fileName: 'marco_2026_sintetico.xlsx',
    contentSha256: makeHash('a'),
    sheetName: 'Planilha de Lucro por Venda',
    sheetIndex: 0,
    rowNumber: 8,
    mappingVersion: MIGRATION_MAPPING_VERSION,
    preparedAt: '2026-12-11T18:00:00.000Z',
    ...overrides,
  }
}

function makeAuditFiles(
  provenances: readonly PreparedProvenance[],
): readonly MigrationAuditFileEntry[] {
  return provenances.map((p) => ({
    fileName: p.fileName,
    contentSha256: p.contentSha256,
    sheetName: p.sheetName,
    sheetIndex: p.sheetIndex,
    mappingVersion: p.mappingVersion,
    preparedAt: p.preparedAt,
  }))
}

function makeSalesRow(
  overrides: Partial<MigrationSalesRowSubmissionInput> & {
    readonly revisedOverrides?: Partial<MigrationSalesRowSubmissionInput['revised']>
    readonly originalOverrides?: Partial<MigrationSalesRowSubmissionInput['original']>
    readonly provenanceOverrides?: Partial<PreparedProvenance>
  } = {},
): MigrationSalesRowSubmissionInput {
  const provenance = makeProvenance(overrides.provenanceOverrides)
  return {
    rowId: overrides.rowId ?? `sale-${provenance.contentSha256.slice(0, 6)}-r${provenance.rowNumber}`,
    selected: overrides.selected ?? true,
    provenance,
    original: {
      rawProductName: 'Placa Sintética RX 6600',
      normalizedProductName: 'Placa Sintética RX 6600',
      isNumericProductName: false,
      rawQuantity: '2',
      quantity: 2,
      rawUnitCost: 'R$ 900,00',
      unitCostCents: cents(90_000),
      isExplicitZeroCost: false,
      rawUnitSalePrice: 'R$ 1.250,00',
      unitSalePriceCents: cents(125_000),
      isExplicitZeroSalePrice: false,
      informedTotalCostCents: cents(180_000),
      informedTotalCostSource: 'formula_cache',
      informedTotalRevenueCents: cents(250_000),
      informedTotalRevenueSource: 'formula_cache',
      suggestedCompetence: MARCH_2026,
      originalIssues: [],
      ...overrides.original,
      ...overrides.originalOverrides,
    },
    revised: {
      productName: 'Placa Sintética RX 6600',
      numericProductNameConfirmed: false,
      quantity: 2,
      unitCostCents: cents(90_000),
      unitSalePriceCents: cents(125_000),
      zeroConfirmations: {
        unitCostZeroConfirmed: false,
        unitSalePriceZeroConfirmed: false,
      },
      subtotalDivergenceConfirmed: false,
      competence: MARCH_2026,
      notes: null,
      ...overrides.revisedOverrides,
    },
    disposition: overrides.disposition ?? 'confirm_legacy_sale',
    conflictResolution: overrides.conflictResolution ?? null,
    ongoingAcquisitionRef: overrides.ongoingAcquisitionRef ?? null,
  }
}

function makeExpenseRow(
  overrides: Partial<MigrationExpenseRowSubmissionInput> & {
    readonly revisedOverrides?: Partial<MigrationExpenseRowSubmissionInput['revised']>
    readonly originalOverrides?: Partial<MigrationExpenseRowSubmissionInput['original']>
    readonly provenanceOverrides?: Partial<PreparedProvenance>
  } = {},
): MigrationExpenseRowSubmissionInput {
  const provenance = makeProvenance({ rowNumber: 21, ...overrides.provenanceOverrides })
  return {
    rowId: overrides.rowId ?? `exp-${provenance.contentSha256.slice(0, 6)}-r${provenance.rowNumber}`,
    selected: overrides.selected ?? true,
    provenance,
    original: {
      label: 'Comissão sintética',
      sourceRowKind: 'expense_conference',
      percentBasisPoints: 1000,
      rawPercentText: '10%',
      baseCents: cents(250_000),
      calculatedAmountCents: cents(25_000),
      informedAmountCents: cents(25_000),
      informedAmountSource: 'formula_cache',
      divergenceCents: null,
      hasFormula: true,
      originalIssues: [],
      ...overrides.originalOverrides,
    },
    revised: {
      label: 'Comissão sintética',
      inputMode: 'percentage_of_base',
      percentBasisPoints: 1000,
      baseKind: 'selected_sales_revenue',
      baseCents: cents(250_000),
      fixedAmountCents: null,
      zeroConfirmations: {
        fixedAmountZeroConfirmed: false,
        percentZeroConfirmed: false,
      },
      divergenceConfirmed: false,
      acceptedByUser: true,
      competence: MARCH_2026,
      scopeRequest: 'legacy_period_history',
      notes: null,
      ...overrides.revisedOverrides,
    },
    disposition: overrides.disposition ?? 'confirm_legacy_expense',
    conflictResolution: overrides.conflictResolution ?? null,
  }
}

describe('MIG-02 · Revisão server-side, confirmação atômica, conflitos, concorrência, replay, tombstone, paridade e RLS no Supabase real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `mig02-owner-a-${runSuffix}@exemplo.invalid`
  const ownerA2Email = `mig02-owner-a2-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `mig02-owner-b-${runSuffix}@exemplo.invalid`
  const password = `SenhaMig02!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient
  let ownerAClient: SupabaseClient
  let ownerA2Client: SupabaseClient
  let ownerBClient: SupabaseClient
  let anonClient: SupabaseClient

  let companyAId = ''
  let companyBId = ''
  let ownerAUserId = ''
  let ownerA2UserId = ''
  let ownerBUserId = ''
  let today = ''
  let tomorrow = ''

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    pgAdmin = new PgClient({ connectionString: databaseUrl })
    await pgAdmin.connect()

    const provA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `Empresa MIG-02 A ${runSuffix}`,
      timezone: 'America/Sao_Paulo',
    })
    companyAId = provA.company.id
    ownerAUserId = provA.userId

    // Segundo membro ativo na mesma empresa A para testar conflito de ator na idempotência
    const { data: userA2Data, error: userA2Err } = await adminClient.auth.admin.createUser({
      email: ownerA2Email,
      password,
      email_confirm: true,
    })
    if (userA2Err || !userA2Data.user) {
      throw new Error(`Falha ao criar segundo usuário na empresa A: ${userA2Err?.message}`)
    }
    ownerA2UserId = userA2Data.user.id
    await pgAdmin.query(
      `insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')`,
      [companyAId, ownerA2UserId],
    )

    const provB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `Empresa MIG-02 B ${runSuffix}`,
      timezone: 'America/Sao_Paulo',
    })
    companyBId = provB.company.id
    ownerBUserId = provB.userId

    ownerAClient = createPublicClient(supabaseUrl, publishableKey)
    const signInA = await ownerAClient.auth.signInWithPassword({ email: ownerAEmail, password })
    if (signInA.error) throw new Error(`Falha login A: ${signInA.error.message}`)

    ownerA2Client = createPublicClient(supabaseUrl, publishableKey)
    const signInA2 = await ownerA2Client.auth.signInWithPassword({ email: ownerA2Email, password })
    if (signInA2.error) throw new Error(`Falha login A2: ${signInA2.error.message}`)

    ownerBClient = createPublicClient(supabaseUrl, publishableKey)
    const signInB = await ownerBClient.auth.signInWithPassword({ email: ownerBEmail, password })
    if (signInB.error) throw new Error(`Falha login B: ${signInB.error.message}`)

    anonClient = createPublicClient(supabaseUrl, publishableKey)

    const dateRes = await pgAdmin.query<{ today: string }>(
      `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
    )
    today = dateRes.rows[0]!.today
    tomorrow = shiftIsoDate(today, 1)
  })

  afterAll(async () => {
    await pgAdmin?.end()
    if (adminClient) {
      if (ownerAUserId) await adminClient.auth.admin.deleteUser(ownerAUserId).catch(() => {})
      if (ownerA2UserId) await adminClient.auth.admin.deleteUser(ownerA2UserId).catch(() => {})
      if (ownerBUserId) await adminClient.auth.admin.deleteUser(ownerBUserId).catch(() => {})
    }
  })

  it('CA-25, CA-29, CA-30 e paridade TS/PostgreSQL (acentos, ordem alternativa e zero efeito operacional)', async () => {
    const service = createSupabaseMigrationConfirmationService(ownerAClient)
    const hash1 = makeHash('1', 'ca25')

    const saleMonthOnly = makeSalesRow({
      rowId: 'á-venda-01',
      provenanceOverrides: {
        fileName: 'março_edição_ação_2026.xlsx',
        contentSha256: hash1,
        sheetName: 'Vendas — Março & Ações',
        rowNumber: 8,
      },
      originalOverrides: {
        rawProductName: 'Placa de Vídeo RTX 4070 — Edição Especial çãõéíóú',
        normalizedProductName: 'Placa de Vídeo RTX 4070 — Edição Especial çãõéíóú',
        informedTotalCostCents: cents(180_000),
        informedTotalRevenueCents: cents(250_000),
      },
      revisedOverrides: {
        productName: 'Placa de Vídeo RTX 4070 — Edição Especial çãõéíóú',
        quantity: 2,
        unitCostCents: cents(90_000),
        unitSalePriceCents: cents(125_000),
        competence: MARCH_2026,
        notes: 'Acentuação preservada: áéíóú çãõ êôü',
      },
    })

    // Segunda linha legítima NO MESMO ARQUIVO (mesmo contentSha256, rowNumber diferente): nunca gera conflito!
    const saleSameFileSecond = makeSalesRow({
      rowId: 'z-venda-02',
      provenanceOverrides: {
        fileName: 'março_edição_ação_2026.xlsx',
        contentSha256: hash1,
        sheetName: 'Vendas — Março & Ações',
        rowNumber: 9,
      },
      originalOverrides: {
        rawProductName: 'Placa de Vídeo RTX 4070 — Edição Especial çãõéíóú',
        normalizedProductName: 'Placa de Vídeo RTX 4070 — Edição Especial çãõéíóú',
        informedTotalCostCents: cents(180_000),
        informedTotalRevenueCents: cents(250_000),
      },
      revisedOverrides: {
        productName: 'Placa de Vídeo RTX 4070 — Edição Especial çãõéíóú',
        quantity: 2,
        unitCostCents: cents(90_000),
        unitSalePriceCents: cents(125_000),
        competence: MARCH_2026,
      },
    })

    // Linha não selecionada (CA-25 seleção parcial)
    const saleUnselected = makeSalesRow({
      rowId: 'm-venda-unselected',
      selected: false,
      provenanceOverrides: {
        fileName: 'março_edição_ação_2026.xlsx',
        contentSha256: hash1,
        sheetName: 'Vendas — Março & Ações',
        rowNumber: 10,
      },
      revisedOverrides: {
        productName: 'Fonte Fora da Seleção',
        competence: MARCH_2026,
      },
    })

    // Despesa percentual com arredondamento exato em centavos (CA-30: 1 registro único, sem caixa)
    const expPercent = makeExpenseRow({
      rowId: 'exp-comissao-01',
      provenanceOverrides: {
        fileName: 'março_edição_ação_2026.xlsx',
        contentSha256: hash1,
        sheetName: 'Vendas — Março & Ações',
        rowNumber: 21,
      },
      originalOverrides: {
        label: 'Comissão — Marketplace çãõ',
        percentBasisPoints: 1150, // 11,50%
        baseCents: cents(500_001),
        calculatedAmountCents: cents(57_500),
        informedAmountCents: cents(57_500),
      },
      revisedOverrides: {
        label: 'Comissão — Marketplace çãõ',
        inputMode: 'percentage_of_base',
        percentBasisPoints: 1150,
        baseKind: 'selected_sales_revenue',
        baseCents: cents(500_001),
        fixedAmountCents: null,
        acceptedByUser: true,
        competence: MARCH_2026,
      },
    })

    // Despesa com % e R$ coexistentes usando override confirmado (CA-30: 1 único registro!)
    const expOverride = makeExpenseRow({
      rowId: 'exp-override-02',
      provenanceOverrides: {
        fileName: 'março_edição_ação_2026.xlsx',
        contentSha256: hash1,
        sheetName: 'Vendas — Março & Ações',
        rowNumber: 22,
      },
      originalOverrides: {
        label: 'Imposto com Override',
        percentBasisPoints: 500,
        baseCents: cents(500_000),
        calculatedAmountCents: cents(25_000),
        informedAmountCents: cents(24_000),
      },
      revisedOverrides: {
        label: 'Imposto com Override',
        inputMode: 'percentage_with_confirmed_override',
        percentBasisPoints: 500,
        baseKind: 'selected_sales_revenue',
        baseCents: cents(500_000),
        fixedAmountCents: cents(24_000),
        divergenceConfirmed: true,
        acceptedByUser: true,
        competence: MARCH_2026,
      },
    })

    const inputOrderA: ReviewMigrationBatchInput = {
      companyId: companyAId,
      unselectedCandidateRowsCount: 3,
      auditFiles: makeAuditFiles([saleMonthOnly.provenance]),
      salesRows: [saleMonthOnly, saleSameFileSecond, saleUnselected],
      expenseRows: [expPercent, expOverride],
    }

    // Ordem alternativa das linhas para provar paridade bit-a-bit TS <-> PostgreSQL!
    const inputOrderB: ReviewMigrationBatchInput = {
      ...inputOrderA,
      salesRows: [saleUnselected, saleSameFileSecond, saleMonthOnly],
      expenseRows: [expOverride, expPercent],
    }

    const pgReviewA = await service.reviewBatch(inputOrderA)
    const pgReviewB = await service.reviewBatch(inputOrderB)
    expect(pgReviewA.ok).toBe(true)
    expect(pgReviewB.ok).toBe(true)
    if (!pgReviewA.ok || !pgReviewB.ok) throw new Error('Falha no pré-voo')

    const tsReviewA = await evaluateMigrationBatchReview(inputOrderA, {
      serverBusinessDate: today,
      serverTimezone: 'America/Sao_Paulo',
      existingRecords: [],
    })

    // Paridade bit-a-bit entre TypeScript e PostgreSQL mesmo com acentos e ordem alternativa!
    expect(pgReviewA.data.contentHash).toBe(tsReviewA.contentHash)
    expect(pgReviewA.data.reviewContextHash).toBe(tsReviewA.reviewContextHash)
    expect(pgReviewA.data.reviewVersion).toBe(tsReviewA.reviewVersion)
    expect(pgReviewB.data.contentHash).toBe(pgReviewA.data.contentHash)
    expect(pgReviewB.data.reviewContextHash).toBe(pgReviewA.data.reviewContextHash)
    expect(pgReviewB.data.reviewVersion).toBe(pgReviewA.data.reviewVersion)
    expect(pgReviewA.data.resolvedServerBusinessDate).toBe(today)
    expect(pgReviewA.data.canConfirm).toBe(true)
    expect(pgReviewA.data.effectSummary.conflictsTotalCount).toBe(0)
    expect(pgReviewA.data.effectSummary.unselectedCandidateRowsCount).toBe(4) // 3 externos + 1 no payload
    expect(pgReviewA.data.effectSummary.totalSalesCostAggregateCents).toBe(360_000n)
    expect(pgReviewA.data.effectSummary.totalSalesRevenueAggregateCents).toBe(500_000n)
    expect(pgReviewA.data.effectSummary.totalExpensesAggregateCents).toBe(81_500n) // 57500 + 24000

    // Pré-voo é estritamente somente leitura: zero linhas gravadas antes da confirmação (CA-25)
    const preCount = await pgAdmin.query<{ batches: string; sales: string; expenses: string }>(
      `select
         (select count(*) from public.import_batches where company_id = $1) as batches,
         (select count(*) from public.legacy_sales_records where company_id = $1) as sales,
         (select count(*) from public.legacy_period_expenses where company_id = $1) as expenses`,
      [companyAId],
    )
    expect(preCount.rows[0]).toEqual({ batches: '0', sales: '0', expenses: '0' })

    // Confirmação atômica com linhas em ordem alternativa (B) usando reviewVersion de (A)!
    const confirmInput: ConfirmMigrationBatchInput = {
      ...inputOrderB,
      idempotencyKey: `mig02-ca25-confirm-${runSuffix}`,
      expectedReviewVersion: pgReviewA.data.reviewVersion,
      userConfirmedEffect: true,
    }
    const confirmRes = await service.confirmBatch(confirmInput)
    expect(confirmRes.ok).toBe(true)
    if (!confirmRes.ok) throw new Error(confirmRes.message)

    expect(confirmRes.data.replayed).toBe(false)
    expect(confirmRes.data.confirmedByUserId).toBe(ownerAUserId)
    expect(confirmRes.data.reversalState.undoAvailable).toBe(false)
    expect(confirmRes.data.reversalState.cascadeDeleteForbidden).toBe(true)
    expect(confirmRes.data.rowOutcomes.filter((r) => r.outcomeStatus === 'confirmed_legacy_sale')).toHaveLength(2)
    expect(confirmRes.data.rowOutcomes.filter((r) => r.outcomeStatus === 'not_selected')).toHaveLength(1)
    expect(confirmRes.data.expenseOutcomes.filter((e) => e.outcomeStatus === 'confirmed_legacy_expense')).toHaveLength(2)

    // Prova no PostgreSQL: IDs reais persistidos, competência month_only com business_date NULL,
    // 1 despesa por origem e ZERO movimento operacional!
    const dbCheck = await pgAdmin.query<{
      legacy_sales: string
      legacy_sales_with_day: string
      legacy_expenses: string
      op_acquisitions: string
      op_items: string
      op_sales: string
      op_cash: string
      op_obligations: string
      op_reservations: string
      op_exchanges: string
    }>(
      `select
         (select count(*) from public.legacy_sales_records where company_id = $1) as legacy_sales,
         (select count(*) from public.legacy_sales_records where company_id = $1 and business_date is not null) as legacy_sales_with_day,
         (select count(*) from public.legacy_period_expenses where company_id = $1) as legacy_expenses,
         (select count(*) from public.acquisitions where company_id = $1) as op_acquisitions,
         (select count(*) from public.inventory_items where company_id = $1) as op_items,
         (select count(*) from public.sales where company_id = $1) as op_sales,
         (select count(*) from public.cash_entries where company_id = $1) as op_cash,
         (select count(*) from public.financial_obligations where company_id = $1) as op_obligations,
         (select count(*) from public.reservations where company_id = $1) as op_reservations,
         (select count(*) from public.exchanges where company_id = $1) as op_exchanges`,
      [companyAId],
    )
    expect(dbCheck.rows[0]).toEqual({
      legacy_sales: '2',
      legacy_sales_with_day: '0',
      legacy_expenses: '2',
      op_acquisitions: '0',
      op_items: '0',
      op_sales: '0',
      op_cash: '0',
      op_obligations: '0',
      op_reservations: '0',
      op_exchanges: '0',
    })

    // Replay pós-commit (mesma chave + mesmo ator + mesma carga em ordem A original):
    // devolve recibo original ANTES da revalidação de estado causada pelo próprio commit!
    const replayRes = await service.confirmBatch({
      ...inputOrderA,
      idempotencyKey: confirmInput.idempotencyKey,
      expectedReviewVersion: pgReviewA.data.reviewVersion,
      userConfirmedEffect: true,
    })
    expect(replayRes.ok).toBe(true)
    if (!replayRes.ok) throw new Error(replayRes.message)
    expect(replayRes.data.replayed).toBe(true)
    expect(replayRes.data.batchId).toBe(confirmRes.data.batchId)
    expect(replayRes.data.executionId).toBe(confirmRes.data.executionId)

    // Reuso da mesma chave com conteúdo divergente -> idempotency_conflict (P0409)
    const divergentPayloadRes = await service.confirmBatch({
      ...inputOrderA,
      unselectedCandidateRowsCount: 99,
      idempotencyKey: confirmInput.idempotencyKey,
      expectedReviewVersion: pgReviewA.data.reviewVersion,
      userConfirmedEffect: true,
    })
    expect(divergentPayloadRes.ok).toBe(false)
    if (!divergentPayloadRes.ok) {
      expect(divergentPayloadRes.code).toBe('idempotency_conflict')
    }

    // Reuso da mesma chave por outro usuário na mesma empresa -> idempotency_conflict (P0409)
    const serviceA2 = createSupabaseMigrationConfirmationService(ownerA2Client)
    const differentActorRes = await serviceA2.confirmBatch(confirmInput)
    expect(differentActorRes.ok).toBe(false)
    if (!differentActorRes.ok) {
      expect(differentActorRes.code).toBe('idempotency_conflict')
    }

    // Reconciliação após perda de resposta: checkCommandResult devolve completed + recibo imutável;
    // abandonCommand sobre chave já concluída NÃO grava tombstone e devolve completed + recibo!
    const checkRes = await service.checkCommandResult(
      companyAId,
      'confirm_migration_batch',
      confirmInput.idempotencyKey,
    )
    expect(checkRes.ok && checkRes.data.status === 'completed' && checkRes.data.receipt.batchId).toBe(
      confirmRes.data.batchId,
    )
    const abandonCompleted = await service.abandonCommand(
      companyAId,
      'confirm_migration_batch',
      confirmInput.idempotencyKey,
    )
    expect(
      abandonCompleted.ok &&
        abandonCompleted.data.status === 'completed' &&
        abandonCompleted.data.receipt.batchId,
    ).toBe(confirmRes.data.batchId)

    // Histórico e detalhe de lote auditável
    const listRes = await service.listImportBatches(companyAId, { limit: 10, offset: 0 })
    expect(listRes.ok).toBe(true)
    if (listRes.ok) {
      expect(listRes.data.totalCount).toBeGreaterThanOrEqual(1)
      expect(listRes.data.items[0]?.batchId).toBe(confirmRes.data.batchId)
    }

    const detailRes = await service.getImportBatchDetail(companyAId, confirmRes.data.batchId)
    expect(detailRes.ok).toBe(true)
    if (detailRes.ok) {
      expect(detailRes.data.batch.batchId).toBe(confirmRes.data.batchId)
      expect(detailRes.data.batch.summary.totalSalesRevenueAggregateCents).toBe(500_000n)
      expect(detailRes.data.batch.rowOutcomes).toHaveLength(3)
      expect(detailRes.data.batch.expenseOutcomes).toHaveLength(2)
    }
  })

  it('CA-26, CA-29 (data futura), CA-30 (linha de controle proibida), D-11/D-18 e rollback atômico', async () => {
    const service = createSupabaseMigrationConfirmationService(ownerAClient)
    const hash2 = makeHash('2', 'ca26')

    const missingQtySale = makeSalesRow({
      rowId: 'ca26-missing-qty',
      provenanceOverrides: { contentSha256: hash2, rowNumber: 8 },
      revisedOverrides: { quantity: null, unitCostCents: null },
    })
    const zeroUnconfirmedSale = makeSalesRow({
      rowId: 'ca26-zero-unconf',
      provenanceOverrides: { contentSha256: hash2, rowNumber: 9 },
      revisedOverrides: {
        unitCostCents: cents(0),
        unitSalePriceCents: cents(0),
        zeroConfirmations: { unitCostZeroConfirmed: false, unitSalePriceZeroConfirmed: false },
      },
    })
    const numericNameSale = makeSalesRow({
      rowId: 'ca26-numeric-name',
      provenanceOverrides: { contentSha256: hash2, rowNumber: 10 },
      originalOverrides: { rawProductName: '3060', normalizedProductName: '3060', isNumericProductName: true },
      revisedOverrides: { productName: '3060', numericProductNameConfirmed: false },
    })
    const futureDateSale = makeSalesRow({
      rowId: 'ca29-future-date',
      provenanceOverrides: { contentSha256: hash2, rowNumber: 11 },
      revisedOverrides: {
        competence: parseLegacyBusinessDate({ precision: 'exact_date', businessDate: tomorrow }),
      },
    })
    const ongoingPendingD11 = makeSalesRow({
      rowId: 'd11-ongoing-link',
      disposition: 'ongoing_operation_link_pending_decision',
      provenanceOverrides: { contentSha256: hash2, rowNumber: 12 },
      ongoingAcquisitionRef: { acquisitionId: 'acq-pending-ref', expectedVersion: 1 },
    })
    const controlRowExpense = makeExpenseRow({
      rowId: 'ca30-control-row',
      provenanceOverrides: { contentSha256: hash2, rowNumber: 30 },
      originalOverrides: { label: 'RELATÓRIO FINAL', sourceRowKind: 'control_final_report' },
      revisedOverrides: { label: 'RELATÓRIO FINAL', acceptedByUser: true },
    })
    const operationalScopeExpense = makeExpenseRow({
      rowId: 'd11-exp-op-scope',
      provenanceOverrides: { contentSha256: hash2, rowNumber: 31 },
      revisedOverrides: {
        label: 'Despesa Escopo Operacional',
        scopeRequest: 'operational_deal_link_pending_decision',
        acceptedByUser: true,
      },
    })

    const badBatchInput: ReviewMigrationBatchInput = {
      companyId: companyAId,
      auditFiles: makeAuditFiles([missingQtySale.provenance]),
      salesRows: [missingQtySale, zeroUnconfirmedSale, numericNameSale, futureDateSale, ongoingPendingD11],
      expenseRows: [controlRowExpense, operationalScopeExpense],
    }

    const rev = await service.reviewBatch(badBatchInput)
    expect(rev.ok).toBe(true)
    if (!rev.ok) throw new Error(rev.message)
    expect(rev.data.canConfirm).toBe(false)

    const codes = new Set(rev.data.fieldErrors.map((e) => e.code))
    expect(codes.has('missing_quantity_blocks_confirmation')).toBe(true)
    expect(codes.has('missing_unit_cost_blocks_confirmation')).toBe(true)
    expect(codes.has('explicit_zero_cost_requires_confirmation')).toBe(true)
    expect(codes.has('explicit_zero_sale_price_requires_confirmation')).toBe(true)
    expect(codes.has('numeric_product_name_requires_confirmation')).toBe(true)
    expect(codes.has('future_business_date_not_allowed')).toBe(true)
    expect(codes.has('pending_decision_scope')).toBe(true)
    expect(codes.has('control_row_forbidden_as_expense')).toBe(true)

    // Tentar confirmar com 1 linha válida + 1 linha bloqueada faz rollback atômico completo (zero gravação)
    const validRow = makeSalesRow({
      rowId: 'rollback-valid-row',
      provenanceOverrides: { contentSha256: makeHash('2', 'fb01'), rowNumber: 8 },
      revisedOverrides: { productName: 'SSD Rollback Sintético', competence: APRIL_2026 },
    })
    const rollbackReview = await service.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([validRow.provenance]),
      salesRows: [validRow, ongoingPendingD11],
      expenseRows: [],
    })
    expect(rollbackReview.ok && !rollbackReview.data.canConfirm).toBe(true)
    if (!rollbackReview.ok) throw new Error(rollbackReview.message)

    const rollbackKey = `mig02-rollback-${runSuffix}`
    const rollbackConfirm = await service.confirmBatch({
      companyId: companyAId,
      idempotencyKey: rollbackKey,
      expectedReviewVersion: rollbackReview.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([validRow.provenance]),
      salesRows: [validRow, ongoingPendingD11],
      expenseRows: [],
    })
    expect(rollbackConfirm.ok).toBe(false)
    if (!rollbackConfirm.ok) {
      expect(rollbackConfirm.code).toBe('pending_decision_scope')
      expect(rollbackConfirm.pendingDecisionId).toBe('D-11_D-18')
    }

    const checkRollback = await pgAdmin.query<{ cnt: string }>(
      `select count(*) as cnt from public.legacy_sales_records where company_id = $1 and product_name = 'SSD Rollback Sintético'`,
      [companyAId],
    )
    expect(checkRollback.rows[0]!.cnt).toBe('0')

    // Agora confirma zero explícito, nome numérico confirmado, keep_in_review (com unknown) e despesa 0% confirmada
    const confirmedZeroSale = makeSalesRow({
      rowId: 'ca26-zero-confirmed',
      provenanceOverrides: { contentSha256: hash2, rowNumber: 15 },
      originalOverrides: { rawProductName: '3060', normalizedProductName: '3060', isNumericProductName: true },
      revisedOverrides: {
        productName: '3060',
        numericProductNameConfirmed: true,
        quantity: 1,
        unitCostCents: cents(0),
        unitSalePriceCents: cents(95_000),
        zeroConfirmations: { unitCostZeroConfirmed: true, unitSalePriceZeroConfirmed: false },
        subtotalDivergenceConfirmed: true,
        competence: APRIL_2026,
      },
    })
    const keptUnknownSale = makeSalesRow({
      rowId: 'ca26-keep-unknown',
      disposition: 'keep_in_review',
      provenanceOverrides: { contentSha256: hash2, rowNumber: 16 },
      revisedOverrides: {
        productName: 'PC 2080 SUPER em andamento',
        quantity: null,
        unitCostCents: null,
        competence: UNKNOWN_DATE,
      },
    })
    const zeroBasePctExpense = makeExpenseRow({
      rowId: 'ca30-zero-base-pct',
      provenanceOverrides: { contentSha256: hash2, rowNumber: 25 },
      originalOverrides: {
        label: 'Taxa base zero sintética',
        percentBasisPoints: 500,
        baseCents: cents(0),
        calculatedAmountCents: cents(0),
        informedAmountCents: cents(0),
      },
      revisedOverrides: {
        label: 'Taxa base zero sintética',
        inputMode: 'percentage_of_base',
        percentBasisPoints: 500,
        baseKind: 'manual_confirmed_base',
        baseCents: cents(0),
        fixedAmountCents: null,
        acceptedByUser: true,
        competence: APRIL_2026,
      },
    })

    const cleanRev = await service.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([confirmedZeroSale.provenance]),
      salesRows: [confirmedZeroSale, keptUnknownSale],
      expenseRows: [zeroBasePctExpense],
    })
    expect(cleanRev.ok && cleanRev.data.canConfirm).toBe(true)
    if (!cleanRev.ok) throw new Error(cleanRev.message)

    const cleanConfirm = await service.confirmBatch({
      companyId: companyAId,
      idempotencyKey: `mig02-ca26-clean-${runSuffix}`,
      expectedReviewVersion: cleanRev.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([confirmedZeroSale.provenance]),
      salesRows: [confirmedZeroSale, keptUnknownSale],
      expenseRows: [zeroBasePctExpense],
    })
    expect(cleanConfirm.ok).toBe(true)
    if (!cleanConfirm.ok) throw new Error(cleanConfirm.message)
    expect(cleanConfirm.data.rowOutcomes.find((r) => r.rowId === 'ca26-zero-confirmed')?.outcomeStatus).toBe(
      'confirmed_legacy_sale',
    )
    expect(cleanConfirm.data.rowOutcomes.find((r) => r.rowId === 'ca26-keep-unknown')?.outcomeStatus).toBe(
      'kept_in_review',
    )
    expect(
      cleanConfirm.data.expenseOutcomes.find((e) => e.rowId === 'ca30-zero-base-pct')?.outcomeStatus,
    ).toBe('confirmed_legacy_expense')
  })

  it('CA-27 (reimportação renomeada sem duplicar) e CA-28 (similaridade banco + intra-lote em vendas e despesas sem 42P10)', async () => {
    const service = createSupabaseMigrationConfirmationService(ownerAClient)
    const hash1 = makeHash('1', 'ca25') // já confirmado no 1º teste!
    const hashFileB = makeHash('3', 'b001')
    const hashFileC = makeHash('4', 'c001')

    // CA-27: reimportar EXATAMENTE a mesma linha (hash1, s0, r8) com outro fileName e mappingVersion
    const renamedSameOrigin = makeSalesRow({
      rowId: 'ca27-renamed',
      provenanceOverrides: {
        fileName: 'copia_renomeada_marco.xlsx',
        contentSha256: hash1,
        sheetName: 'Planilha de Lucro por Venda',
        sheetIndex: 0,
        rowNumber: 8,
        mappingVersion: 'mig-01.v2',
      },
      originalOverrides: {
        rawProductName: 'Placa de Vídeo RTX 4070 — Edição Especial çãõéíóú',
        normalizedProductName: 'Placa de Vídeo RTX 4070 — Edição Especial çãõéíóú',
      },
      revisedOverrides: {
        productName: 'Placa de Vídeo RTX 4070 — Edição Especial çãõéíóú',
        quantity: 2,
        unitCostCents: cents(90_000),
        unitSalePriceCents: cents(125_000),
        competence: MARCH_2026,
      },
    })

    // CA-28 (vendas): arquivo B + arquivo C semelhantes ao existente (hash1) E entre si (exercita `union` + `array_agg` sem 42P10!)
    const simSaleB = makeSalesRow({
      rowId: 'ca28-sale-b',
      provenanceOverrides: {
        fileName: 'marco_arquivo_b.xlsx',
        contentSha256: hashFileB,
        rowNumber: 8,
      },
      revisedOverrides: {
        productName: 'placa de video rtx 4070 — edicao especial caoeiou', // sem acento -> mesmo token normalizado!
        competence: MARCH_2026,
      },
    })
    const simSaleC = makeSalesRow({
      rowId: 'ca28-sale-c',
      provenanceOverrides: {
        fileName: 'marco_arquivo_c.xlsx',
        contentSha256: hashFileC,
        rowNumber: 8,
      },
      revisedOverrides: {
        productName: 'PLACA DE VIDEO RTX 4070 — EDICAO ESPECIAL CAOEIOU',
        competence: MARCH_2026,
      },
    })

    // CA-28 (despesas): arquivo B + arquivo C semelhantes à despesa existente ('Comissão — Marketplace çãõ') E entre si!
    const simExpB = makeExpenseRow({
      rowId: 'ca28-exp-b',
      provenanceOverrides: {
        fileName: 'marco_arquivo_b.xlsx',
        contentSha256: hashFileB,
        rowNumber: 21,
      },
      originalOverrides: {
        label: 'comissao — marketplace cao',
        informedAmountCents: cents(57_500),
      },
      revisedOverrides: {
        label: 'comissao — marketplace cao',
        inputMode: 'fixed_amount',
        percentBasisPoints: null,
        baseKind: null,
        baseCents: null,
        fixedAmountCents: cents(57_500),
        acceptedByUser: true,
        competence: MARCH_2026,
      },
    })
    const simExpC = makeExpenseRow({
      rowId: 'ca28-exp-c',
      provenanceOverrides: {
        fileName: 'marco_arquivo_c.xlsx',
        contentSha256: hashFileC,
        rowNumber: 21,
      },
      originalOverrides: {
        label: 'COMISSAO — MARKETPLACE CAO',
        informedAmountCents: cents(57_500),
      },
      revisedOverrides: {
        label: 'COMISSAO — MARKETPLACE CAO',
        inputMode: 'fixed_amount',
        percentBasisPoints: null,
        baseKind: null,
        baseCents: null,
        fixedAmountCents: cents(57_500),
        acceptedByUser: true,
        competence: MARCH_2026,
      },
    })

    const initialConflictRev = await service.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([renamedSameOrigin.provenance, simSaleB.provenance, simSaleC.provenance]),
      salesRows: [renamedSameOrigin, simSaleB, simSaleC],
      expenseRows: [simExpB, simExpC],
    })
    expect(initialConflictRev.ok).toBe(true)
    if (!initialConflictRev.ok) throw new Error(initialConflictRev.message)

    // CA-27: mesma origem reconhecida sem erro
    const evalRenamed = initialConflictRev.data.salesRows.find((r) => r.rowId === 'ca27-renamed')!
    expect(evalRenamed.reviewState).toBe('already_existing_same_origin')
    expect(evalRenamed.conflict?.kind).toBe('exact_origin_already_confirmed')

    // CA-28 vendas: detectou existing_and_intra_batch com candidateIds ordenados e únicos (sem 42P10!)
    const evalSaleB = initialConflictRev.data.salesRows.find((r) => r.rowId === 'ca28-sale-b')!
    expect(evalSaleB.reviewState).toBe('conflict_unresolved')
    expect(evalSaleB.conflict?.sourceScope).toBe('existing_and_intra_batch')
    expect(evalSaleB.conflict?.candidateIds).toContain(formatIntraBatchCandidateId('ca28-sale-c'))
    expect(evalSaleB.conflict?.similarRecords.length).toBeGreaterThanOrEqual(2)

    // CA-28 despesas: detectou existing_and_intra_batch com candidateIds ordenados e únicos (sem 42P10!)
    const evalExpB = initialConflictRev.data.expenseRows.find((r) => r.rowId === 'ca28-exp-b')!
    expect(evalExpB.reviewState).toBe('conflict_unresolved')
    expect(evalExpB.conflict?.sourceScope).toBe('existing_and_intra_batch')
    expect(evalExpB.conflict?.candidateIds).toContain(formatIntraBatchCandidateId('ca28-exp-c'))
    expect(evalExpB.conflict?.similarRecords.length).toBeGreaterThanOrEqual(1)

    // Paridade TS vs PG também quando há conflitos existentes + intra-lote!
    const existingSalesDb = await pgAdmin.query<{
      id: string
      company_id: string
      canonical_origin_key: string
      file_name: string
      content_sha256: string
      sheet_name: string
      sheet_index: number
      row_number: number
      mapping_version: string
      prepared_at: Date
      imported_by: string
      imported_at: Date
      product_name: string
      date_precision: 'exact_date' | 'month_only'
      business_date: string | null
      competence_year: number
      competence_month: number
      quantity: number
      unit_cost_cents: string
      unit_sale_price_cents: string
      total_cost_cents: string
      total_revenue_cents: string
    }>(`select id, company_id, canonical_origin_key, file_name, content_sha256, sheet_name, sheet_index, row_number, mapping_version, prepared_at, imported_by, imported_at, product_name, date_precision, to_char(business_date, 'YYYY-MM-DD') as business_date, competence_year, competence_month, quantity, unit_cost_cents::text, unit_sale_price_cents::text, total_cost_cents::text, total_revenue_cents::text from public.legacy_sales_records where company_id = $1`, [companyAId])

    const existingExpDb = await pgAdmin.query<{
      id: string
      company_id: string
      canonical_origin_key: string
      file_name: string
      content_sha256: string
      sheet_name: string
      sheet_index: number
      row_number: number
      mapping_version: string
      prepared_at: Date
      imported_by: string
      imported_at: Date
      label: string
      date_precision: 'exact_date' | 'month_only'
      business_date: string | null
      competence_year: number
      competence_month: number
      resolved_amount_cents: string
      percent_basis_points: number | null
    }>(`select id, company_id, canonical_origin_key, file_name, content_sha256, sheet_name, sheet_index, row_number, mapping_version, prepared_at, imported_by, imported_at, label, date_precision, to_char(business_date, 'YYYY-MM-DD') as business_date, competence_year, competence_month, resolved_amount_cents::text, percent_basis_points from public.legacy_period_expenses where company_id = $1`, [companyAId])

    const existingRecordsForTs: ExistingLegacyRecordSummary[] = [
      ...existingSalesDb.rows.map((r) => ({
        recordId: r.id,
        recordKind: 'legacy_sale' as const,
        companyId: r.company_id,
        canonicalOriginKey: r.canonical_origin_key,
        provenance: {
          fileName: r.file_name,
          contentSha256: r.content_sha256,
          sheetName: r.sheet_name,
          sheetIndex: r.sheet_index,
          rowNumber: r.row_number,
          mappingVersion: r.mapping_version,
          preparedAt: r.prepared_at.toISOString(),
          importedByUserId: r.imported_by,
          importedAt: r.imported_at.toISOString(),
        },
        productOrLabel: r.product_name,
        competence: parseLegacyBusinessDate({
          precision: r.date_precision,
          businessDate: r.business_date,
          competenceYear: r.competence_year,
          competenceMonth: r.competence_month,
        }),
        quantity: r.quantity,
        unitCostCents: parseMoneyCents(r.unit_cost_cents),
        unitSalePriceCents: parseMoneyCents(r.unit_sale_price_cents),
        totalCostCents: parseMoneyCents(r.total_cost_cents),
        totalRevenueCents: parseMoneyCents(r.total_revenue_cents),
        expenseAmountCents: null,
        expensePercentBasisPoints: null,
      })),
      ...existingExpDb.rows.map((r) => ({
        recordId: r.id,
        recordKind: 'legacy_expense' as const,
        companyId: r.company_id,
        canonicalOriginKey: r.canonical_origin_key,
        provenance: {
          fileName: r.file_name,
          contentSha256: r.content_sha256,
          sheetName: r.sheet_name,
          sheetIndex: r.sheet_index,
          rowNumber: r.row_number,
          mappingVersion: r.mapping_version,
          preparedAt: r.prepared_at.toISOString(),
          importedByUserId: r.imported_by,
          importedAt: r.imported_at.toISOString(),
        },
        productOrLabel: r.label,
        competence: parseLegacyBusinessDate({
          precision: r.date_precision,
          businessDate: r.business_date,
          competenceYear: r.competence_year,
          competenceMonth: r.competence_month,
        }),
        quantity: null,
        unitCostCents: null,
        unitSalePriceCents: null,
        totalCostCents: null,
        totalRevenueCents: null,
        expenseAmountCents: parseMoneyCents(r.resolved_amount_cents),
        expensePercentBasisPoints: r.percent_basis_points,
      })),
    ]

    const tsConflictRev = await evaluateMigrationBatchReview(
      {
        companyId: companyAId,
        auditFiles: makeAuditFiles([renamedSameOrigin.provenance, simSaleB.provenance, simSaleC.provenance]),
        salesRows: [renamedSameOrigin, simSaleB, simSaleC],
        expenseRows: [simExpB, simExpC],
      },
      {
        serverBusinessDate: today,
        serverTimezone: 'America/Sao_Paulo',
        existingRecords: existingRecordsForTs,
      },
    )
    expect(initialConflictRev.data.contentHash).toBe(tsConflictRev.contentHash)
    expect(initialConflictRev.data.reviewContextHash).toBe(tsConflictRev.reviewContextHash)
    expect(initialConflictRev.data.reviewVersion).toBe(tsConflictRev.reviewVersion)

    // Agora resolve conflitos explicitamente:
    // - ca28-sale-b: import_as_distinct_occurrence (com todos os candidateIds reconhecidos)
    // - ca28-sale-c: discard_as_same_record (com todos os candidateIds reconhecidos -> ignored)
    // - ca28-exp-b: import_as_distinct_occurrence
    // - ca28-exp-c: keep_in_review_decide_later
    const evalSaleC = initialConflictRev.data.salesRows.find((r) => r.rowId === 'ca28-sale-c')!
    const evalExpC = initialConflictRev.data.expenseRows.find((r) => r.rowId === 'ca28-exp-c')!

    const resolvedInput: ReviewMigrationBatchInput = {
      companyId: companyAId,
      auditFiles: makeAuditFiles([renamedSameOrigin.provenance, simSaleB.provenance, simSaleC.provenance]),
      salesRows: [
        renamedSameOrigin,
        {
          ...simSaleB,
          conflictResolution: {
            action: 'import_as_distinct_occurrence',
            acknowledgedCandidateIds: evalSaleB.conflict!.candidateIds,
          },
        },
        {
          ...simSaleC,
          conflictResolution: {
            action: 'discard_as_same_record',
            acknowledgedCandidateIds: evalSaleC.conflict!.candidateIds,
          },
        },
      ],
      expenseRows: [
        {
          ...simExpB,
          conflictResolution: {
            action: 'import_as_distinct_occurrence',
            acknowledgedCandidateIds: evalExpB.conflict!.candidateIds,
          },
        },
        {
          ...simExpC,
          conflictResolution: {
            action: 'keep_in_review_decide_later',
            acknowledgedCandidateIds: evalExpC.conflict!.candidateIds,
          },
        },
      ],
    }

    const resolvedRev = await service.reviewBatch(resolvedInput)
    expect(resolvedRev.ok && resolvedRev.data.canConfirm).toBe(true)
    if (!resolvedRev.ok) throw new Error(resolvedRev.message)

    const resolvedConfirm = await service.confirmBatch({
      ...resolvedInput,
      idempotencyKey: `mig02-ca27-ca28-${runSuffix}`,
      expectedReviewVersion: resolvedRev.data.reviewVersion,
      userConfirmedEffect: true,
    })
    expect(resolvedConfirm.ok).toBe(true)
    if (!resolvedConfirm.ok) throw new Error(resolvedConfirm.message)

    expect(
      resolvedConfirm.data.rowOutcomes.find((r) => r.rowId === 'ca27-renamed')?.outcomeStatus,
    ).toBe('already_processed_same_origin')
    expect(
      resolvedConfirm.data.rowOutcomes.find((r) => r.rowId === 'ca27-renamed')?.createdLegacyRecordId,
    ).toBeNull()
    expect(
      resolvedConfirm.data.rowOutcomes.find((r) => r.rowId === 'ca28-sale-b')?.outcomeStatus,
    ).toBe('confirmed_legacy_sale')
    expect(
      resolvedConfirm.data.rowOutcomes.find((r) => r.rowId === 'ca28-sale-c')?.outcomeStatus,
    ).toBe('ignored')
    expect(
      resolvedConfirm.data.expenseOutcomes.find((e) => e.rowId === 'ca28-exp-b')?.outcomeStatus,
    ).toBe('confirmed_legacy_expense')
    expect(
      resolvedConfirm.data.expenseOutcomes.find((e) => e.rowId === 'ca28-exp-c')?.outcomeStatus,
    ).toBe('kept_in_review')
  })

  it('Concorrência com chaves/arquivos diferentes e candidatos semelhantes: 1 confirma e 1 recebe concurrent_conflict_detected (P0412)', async () => {
    const service1 = createSupabaseMigrationConfirmationService(ownerAClient)
    const service2 = createSupabaseMigrationConfirmationService(ownerA2Client)

    const hashConc1 = makeHash('5', 'c001')
    const hashConc2 = makeHash('6', 'c002')

    const rowSession1 = makeSalesRow({
      rowId: 'conc-s1-r8',
      provenanceOverrides: { fileName: 'concorrente_1.xlsx', contentSha256: hashConc1, rowNumber: 8 },
      revisedOverrides: {
        productName: 'Placa Concorrente Unica RTX 5090 Sintetica',
        competence: APRIL_2026,
      },
    })
    const rowSession2 = makeSalesRow({
      rowId: 'conc-s2-r8',
      provenanceOverrides: { fileName: 'concorrente_2.xlsx', contentSha256: hashConc2, rowNumber: 8 },
      revisedOverrides: {
        productName: 'Placa Concorrente Unica RTX 5090 Sintetica',
        competence: APRIL_2026,
      },
    })

    const input1: ReviewMigrationBatchInput = {
      companyId: companyAId,
      auditFiles: makeAuditFiles([rowSession1.provenance]),
      salesRows: [rowSession1],
      expenseRows: [],
    }
    const input2: ReviewMigrationBatchInput = {
      companyId: companyAId,
      auditFiles: makeAuditFiles([rowSession2.provenance]),
      salesRows: [rowSession2],
      expenseRows: [],
    }

    // Ambas as sessões executam pré-voo antes de qualquer commit (ambas veem canConfirm = true)
    const [rev1, rev2] = await Promise.all([service1.reviewBatch(input1), service2.reviewBatch(input2)])
    expect(rev1.ok && rev1.data.canConfirm).toBe(true)
    expect(rev2.ok && rev2.data.canConfirm).toBe(true)
    if (!rev1.ok || !rev2.ok) throw new Error('Pré-voo concorrente falhou')

    // Ambas disparam confirmação SIMULTANEAMENTE com chaves e arquivos diferentes!
    const [res1, res2] = await Promise.all([
      service1.confirmBatch({
        ...input1,
        idempotencyKey: `mig02-conc-k1-${runSuffix}`,
        expectedReviewVersion: rev1.data.reviewVersion,
        userConfirmedEffect: true,
      }),
      service2.confirmBatch({
        ...input2,
        idempotencyKey: `mig02-conc-k2-${runSuffix}`,
        expectedReviewVersion: rev2.data.reviewVersion,
        userConfirmedEffect: true,
      }),
    ])

    const successes = [res1, res2].filter((r) => r.ok)
    const failures = [res1, res2].filter((r) => !r.ok)
    expect(successes).toHaveLength(1)
    expect(failures).toHaveLength(1)

    const loser = failures[0]!
    if (!loser.ok) {
      expect(loser.code).toBe('concurrent_conflict_detected')
      expect(loser.currentReviewVersion).toBeTruthy()
      expect(loser.conflictingRowIds?.length).toBe(1)
    }

    const dbConc = await pgAdmin.query<{ cnt: string }>(
      `select count(*) as cnt from public.legacy_sales_records where company_id = $1 and product_name = 'Placa Concorrente Unica RTX 5090 Sintetica'`,
      [companyAId],
    )
    expect(dbConc.rows[0]!.cnt).toBe('1')

    // Tombstone: abandonar chave nunca confirmada bloqueia chegada atrasada com command_abandoned (P0410)
    const lateKey = `mig02-abandoned-late-${runSuffix}`
    const abRes = await service1.abandonCommand(companyAId, 'confirm_migration_batch', lateKey)
    expect(abRes.ok && abRes.data.status === 'abandoned').toBe(true)

    const checkAb = await service1.checkCommandResult(companyAId, 'confirm_migration_batch', lateKey)
    expect(checkAb.ok && checkAb.data.status === 'abandoned').toBe(true)

    const lateArrival = await service1.confirmBatch({
      ...input1,
      idempotencyKey: lateKey,
      expectedReviewVersion: rev1.data.reviewVersion,
      userConfirmedEffect: true,
    })
    expect(lateArrival.ok).toBe(false)
    if (!lateArrival.ok) {
      expect(lateArrival.code).toBe('command_abandoned')
    }
  })

  it('Limites de lote, busca indexada (EXPLAIN sem Seq Scan em lote grande) e isolamento RLS / append-only (CA-18)', async () => {
    const serviceA = createSupabaseMigrationConfirmationService(ownerAClient)
    const serviceB = createSupabaseMigrationConfirmationService(ownerBClient)
    const serviceAnon = createSupabaseMigrationConfirmationService(anonClient)

    // 1. Limite de contagem de arquivos de auditoria no servidor
    const tooManyFiles = Array.from(
      { length: MIGRATION_BATCH_CONFIRMATION_LIMITS.maxAuditFilesPerBatch + 1 },
      (_, i) => makeProvenance({ fileName: `f_${i}.xlsx`, contentSha256: makeHash('7', String(i)) }),
    )
    const limRev = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles(tooManyFiles),
      salesRows: [makeSalesRow({ provenanceOverrides: { contentSha256: makeHash('7', '0') } })],
      expenseRows: [],
    })
    expect(limRev.ok && !limRev.data.canConfirm).toBe(true)
    if (limRev.ok) {
      expect(limRev.data.batchErrors.some((e) => e.code === 'batch_limit_exceeded')).toBe(true)
    }

    // 2. Lote grande sintético (300 linhas) confirma rápido sem O(N²)
    const hashBig = makeHash('8', 'b100')
    const bigSales = Array.from({ length: 300 }, (_, i) =>
      makeSalesRow({
        rowId: `big-${String(i).padStart(4, '0')}`,
        provenanceOverrides: { fileName: 'lote_grande_sintetico.xlsx', contentSha256: hashBig, rowNumber: i + 8 },
        originalOverrides: {
          rawProductName: `Item Lote Grande ${i}`,
          normalizedProductName: `Item Lote Grande ${i}`,
        },
        revisedOverrides: {
          productName: `Item Lote Grande ${i}`,
          competence: APRIL_2026,
        },
      }),
    )
    const t0 = Date.now()
    const bigRev = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([bigSales[0]!.provenance]),
      salesRows: bigSales,
      expenseRows: [],
    })
    expect(bigRev.ok && bigRev.data.canConfirm).toBe(true)
    if (!bigRev.ok) throw new Error(bigRev.message)
    const bigConfirm = await serviceA.confirmBatch({
      companyId: companyAId,
      idempotencyKey: `mig02-big-300-${runSuffix}`,
      expectedReviewVersion: bigRev.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([bigSales[0]!.provenance]),
      salesRows: bigSales,
      expenseRows: [],
    })
    const elapsedMs = Date.now() - t0
    expect(bigConfirm.ok).toBe(true)
    expect(elapsedMs).toBeLessThan(15_000)

    // Prova que o índice dedicado de similaridade é utilizável pelo planejador do PostgreSQL
    await pgAdmin.query(`analyze public.legacy_sales_records`)
    await pgAdmin.query(`set local enable_seqscan = off`)
    const planRes = await pgAdmin.query<{ 'QUERY PLAN': string }>(
      `explain select id from public.legacy_sales_records
       where company_id = $1 and normalized_product_name = 'item lote grande 150'
         and competence_year = 2026 and competence_month = 4`,
      [companyAId],
    )
    const planText = planRes.rows.map((r) => r['QUERY PLAN']).join('\n')
    expect(planText).toMatch(/Index Scan using idx_legacy_sales_(similarity_lookup|norm_product)/i)

    // 3. Isolamento multi-empresa (CA-18): usuário B e anônimo são bloqueados em todas as RPCs e tabelas
    const bReviewA = await serviceB.reviewBatch({
      companyId: companyAId,
      auditFiles: [],
      salesRows: [],
      expenseRows: [],
    })
    expect(bReviewA.ok).toBe(false)
    if (!bReviewA.ok) expect(bReviewA.code).toBe('forbidden')

    const bListA = await serviceB.listImportBatches(companyAId)
    expect(bListA.ok).toBe(false)
    if (!bListA.ok) expect(bListA.code).toBe('forbidden')

    const anonListA = await serviceAnon.listImportBatches(companyAId)
    expect(anonListA.ok).toBe(false)
    if (!anonListA.ok) expect(anonListA.code).toBe('forbidden')

    const bDirectSelect = await ownerBClient
      .from('legacy_sales_records')
      .select('id')
      .eq('company_id', companyAId)
    expect(bDirectSelect.error).toBeNull()
    expect(bDirectSelect.data).toEqual([])

    const aDirectInsert = await ownerAClient.from('import_batches').insert({
      company_id: companyAId,
      command_execution_id: '00000000-0000-4000-8000-000000000001',
      idempotency_key: 'forbidden-direct-insert',
      content_hash: makeHash('9'),
      review_context_hash: makeHash('9'),
      review_version: `${makeHash('9')}.${makeHash('9')}`,
      confirmed_by: ownerAUserId,
      audit_files: [],
      summary: {},
    })
    expect(aDirectInsert.error).not.toBeNull()

    // Append-only: UPDATE e DELETE falham até como administrador
    await expect(
      pgAdmin.query(`delete from public.legacy_sales_records where company_id = $1`, [companyAId]),
    ).rejects.toThrow()
    await expect(
      pgAdmin.query(`update public.import_batches set summary = '{}'::jsonb where company_id = $1`, [
        companyAId,
      ]),
    ).rejects.toThrow()
    await expect(
      pgAdmin.query(`delete from public.legacy_confirmed_origins where company_id = $1`, [companyAId]),
    ).rejects.toThrow()
    const bOriginsSelect = await ownerBClient
      .from('legacy_confirmed_origins')
      .select('canonical_origin_key')
      .eq('company_id', companyAId)
    expect(bOriginsSelect.error).toBeNull()
    expect(bOriginsSelect.data).toEqual([])
  })

  it('P1.1 · exclusividade de origem canônica entre vendas e despesas no banco (venda->despesa, despesa->venda, FK durável, coexistência multi-empresa e corrida concorrente)', async () => {
    const serviceA = createSupabaseMigrationConfirmationService(ownerAClient)
    const serviceA2 = createSupabaseMigrationConfirmationService(ownerA2Client)
    const serviceB = createSupabaseMigrationConfirmationService(ownerBClient)

    // 1. Venda confirmada primeiro -> mesma origem (company + sha + aba + linha) enviada depois como despesa sob outro mapeamento
    const hashSaleFirst = makeHash('a', 'c101')
    const saleFirst = makeSalesRow({
      rowId: 'p11-sale-first',
      provenanceOverrides: {
        fileName: 'mapa_v1.xlsx',
        contentSha256: hashSaleFirst,
        sheetIndex: 0,
        rowNumber: 41,
        mappingVersion: 'mig-01.v1',
      },
      revisedOverrides: { productName: 'Item Cross Venda Primeiro', competence: APRIL_2026 },
    })
    const rev1 = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([saleFirst.provenance]),
      salesRows: [saleFirst],
      expenseRows: [],
    })
    expect(rev1.ok && rev1.data.canConfirm).toBe(true)
    if (!rev1.ok) throw new Error(rev1.message)
    const conf1 = await serviceA.confirmBatch({
      companyId: companyAId,
      idempotencyKey: `mig02-p11-s1-${runSuffix}`,
      expectedReviewVersion: rev1.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([saleFirst.provenance]),
      salesRows: [saleFirst],
      expenseRows: [],
    })
    expect(conf1.ok).toBe(true)
    if (!conf1.ok) throw new Error(conf1.message)
    const saleRecordId = conf1.data.rowOutcomes[0]!.createdLegacyRecordId!

    const expSameOrigin = makeExpenseRow({
      rowId: 'p11-exp-same-origin',
      provenanceOverrides: {
        fileName: 'mapa_v2_renomeado.xlsx',
        contentSha256: hashSaleFirst,
        sheetIndex: 0,
        rowNumber: 41,
        mappingVersion: 'mig-01.v2',
      },
      originalOverrides: { label: 'Reclassificada Despesa', informedAmountCents: cents(10_000) },
      revisedOverrides: {
        label: 'Reclassificada Despesa',
        inputMode: 'fixed_amount',
        percentBasisPoints: null,
        baseKind: null,
        baseCents: null,
        fixedAmountCents: cents(10_000),
        competence: APRIL_2026,
      },
    })
    const revCrossExpBlocked = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([expSameOrigin.provenance]),
      salesRows: [],
      expenseRows: [expSameOrigin],
    })
    expect(revCrossExpBlocked.ok && !revCrossExpBlocked.data.canConfirm).toBe(true)
    if (!revCrossExpBlocked.ok) throw new Error(revCrossExpBlocked.message)
    expect(revCrossExpBlocked.data.expenseRows[0]!.reviewState).toBe('pending_decision_blocked')
    expect(revCrossExpBlocked.data.expenseRows[0]!.conflict?.kind).toBe('exact_origin_already_confirmed')
    expect(revCrossExpBlocked.data.expenseRows[0]!.conflict?.existingRecord?.recordKind).toBe('legacy_sale')
    expect(revCrossExpBlocked.data.expenseRows[0]!.conflict?.existingRecord?.recordId).toBe(saleRecordId)

    // Com keep_existing_history -> confirma lote sem segunda gravação em legacy_period_expenses
    const expKeep = { ...expSameOrigin, conflictResolution: { action: 'keep_existing_history' as const } }
    const revCrossExpKeep = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([expKeep.provenance]),
      salesRows: [],
      expenseRows: [expKeep],
    })
    expect(revCrossExpKeep.ok && revCrossExpKeep.data.canConfirm).toBe(true)
    if (!revCrossExpKeep.ok) throw new Error(revCrossExpKeep.message)
    const confCrossExpKeep = await serviceA.confirmBatch({
      companyId: companyAId,
      idempotencyKey: `mig02-p11-e1-keep-${runSuffix}`,
      expectedReviewVersion: revCrossExpKeep.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([expKeep.provenance]),
      salesRows: [],
      expenseRows: [expKeep],
    })
    expect(confCrossExpKeep.ok).toBe(true)
    if (confCrossExpKeep.ok) {
      expect(confCrossExpKeep.data.expenseOutcomes[0]!.outcomeStatus).toBe('already_processed_same_origin')
      expect(confCrossExpKeep.data.expenseOutcomes[0]!.createdLegacyExpenseId).toBeNull()
      expect(confCrossExpKeep.data.expenseOutcomes[0]!.existingRecordId).toBe(saleRecordId)
    }

    // 2. Despesa confirmada primeiro -> mesma origem enviada depois como venda
    const hashExpFirst = makeHash('a', 'c102')
    const expFirst = makeExpenseRow({
      rowId: 'p11-exp-first',
      provenanceOverrides: {
        fileName: 'exp_primeiro.xlsx',
        contentSha256: hashExpFirst,
        sheetIndex: 0,
        rowNumber: 55,
      },
      originalOverrides: { label: 'Despesa Cross Primeiro', informedAmountCents: cents(12_000) },
      revisedOverrides: {
        label: 'Despesa Cross Primeiro',
        inputMode: 'fixed_amount',
        percentBasisPoints: null,
        baseKind: null,
        baseCents: null,
        fixedAmountCents: cents(12_000),
        competence: APRIL_2026,
      },
    })
    const revExp1 = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([expFirst.provenance]),
      salesRows: [],
      expenseRows: [expFirst],
    })
    expect(revExp1.ok && revExp1.data.canConfirm).toBe(true)
    if (!revExp1.ok) throw new Error(revExp1.message)
    const confExp1 = await serviceA.confirmBatch({
      companyId: companyAId,
      idempotencyKey: `mig02-p11-e2-${runSuffix}`,
      expectedReviewVersion: revExp1.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([expFirst.provenance]),
      salesRows: [],
      expenseRows: [expFirst],
    })
    expect(confExp1.ok).toBe(true)
    if (!confExp1.ok) throw new Error(confExp1.message)
    const expRecordId = confExp1.data.expenseOutcomes[0]!.createdLegacyExpenseId!

    const saleSameOrigin = makeSalesRow({
      rowId: 'p11-sale-same-origin',
      provenanceOverrides: {
        fileName: 'exp_primeiro_mapa_venda.xlsx',
        contentSha256: hashExpFirst,
        sheetIndex: 0,
        rowNumber: 55,
        mappingVersion: 'mig-01.v3',
      },
      revisedOverrides: { productName: 'Tentativa Reclassificar Venda', competence: APRIL_2026 },
    })
    const revCrossSaleBlocked = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([saleSameOrigin.provenance]),
      salesRows: [saleSameOrigin],
      expenseRows: [],
    })
    expect(revCrossSaleBlocked.ok && !revCrossSaleBlocked.data.canConfirm).toBe(true)
    if (!revCrossSaleBlocked.ok) throw new Error(revCrossSaleBlocked.message)
    expect(revCrossSaleBlocked.data.salesRows[0]!.reviewState).toBe('pending_decision_blocked')
    expect(revCrossSaleBlocked.data.salesRows[0]!.conflict?.existingRecord?.recordKind).toBe('legacy_expense')
    expect(revCrossSaleBlocked.data.salesRows[0]!.conflict?.existingRecord?.recordId).toBe(expRecordId)

    // 3. Invariante durável de banco (FK composta para legacy_confirmed_origins): tentativa direta SQL cross-type falha!
    await expect(
      pgAdmin.query(
        `insert into public.legacy_confirmed_origins
          (company_id, canonical_origin_key, content_sha256, sheet_index, row_number, record_kind, record_id, batch_id, command_execution_id)
         values ($1, $2, $3, 0, 41, 'legacy_expense', gen_random_uuid(), $4, $5)`,
        [
          companyAId,
          `${companyAId}::${hashSaleFirst}::s0::r41`,
          hashSaleFirst,
          conf1.data.batchId,
          conf1.data.executionId,
        ],
      ),
    ).rejects.toThrow()

    // 4. Coexistência multi-empresa: Empresa B pode confirmar a MESMA (sha, aba, linha) como despesa!
    const expCompanyB = makeExpenseRow({
      rowId: 'p11-exp-company-b',
      provenanceOverrides: {
        fileName: 'mapa_v1.xlsx',
        contentSha256: hashSaleFirst,
        sheetIndex: 0,
        rowNumber: 41,
      },
      originalOverrides: { label: 'Despesa Empresa B Mesma Origem', informedAmountCents: cents(9_000) },
      revisedOverrides: {
        label: 'Despesa Empresa B Mesma Origem',
        inputMode: 'fixed_amount',
        percentBasisPoints: null,
        baseKind: null,
        baseCents: null,
        fixedAmountCents: cents(9_000),
        competence: APRIL_2026,
      },
    })
    const revB = await serviceB.reviewBatch({
      companyId: companyBId,
      auditFiles: makeAuditFiles([expCompanyB.provenance]),
      salesRows: [],
      expenseRows: [expCompanyB],
    })
    expect(revB.ok && revB.data.canConfirm).toBe(true)
    if (!revB.ok) throw new Error(revB.message)
    const confB = await serviceB.confirmBatch({
      companyId: companyBId,
      idempotencyKey: `mig02-p11-b-${runSuffix}`,
      expectedReviewVersion: revB.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([expCompanyB.provenance]),
      salesRows: [],
      expenseRows: [expCompanyB],
    })
    expect(confB.ok).toBe(true)

    // 5. Corrida concorrente na mesma empresa: Sessão 1 (venda) vs Sessão 2 (despesa) sobre a mesma origem!
    const hashRace = makeHash('a', 'c103')
    const raceSale = makeSalesRow({
      rowId: 'p11-race-sale',
      provenanceOverrides: { fileName: 'race_cross.xlsx', contentSha256: hashRace, sheetIndex: 0, rowNumber: 77 },
      revisedOverrides: { productName: 'Corrida Cross Venda', competence: APRIL_2026 },
    })
    const raceExp = makeExpenseRow({
      rowId: 'p11-race-exp',
      provenanceOverrides: { fileName: 'race_cross.xlsx', contentSha256: hashRace, sheetIndex: 0, rowNumber: 77 },
      originalOverrides: { label: 'Corrida Cross Despesa', informedAmountCents: cents(8_000) },
      revisedOverrides: {
        label: 'Corrida Cross Despesa',
        inputMode: 'fixed_amount',
        percentBasisPoints: null,
        baseKind: null,
        baseCents: null,
        fixedAmountCents: cents(8_000),
        competence: APRIL_2026,
      },
    })
    const [revRaceSale, revRaceExp] = await Promise.all([
      serviceA.reviewBatch({
        companyId: companyAId,
        auditFiles: makeAuditFiles([raceSale.provenance]),
        salesRows: [raceSale],
        expenseRows: [],
      }),
      serviceA2.reviewBatch({
        companyId: companyAId,
        auditFiles: makeAuditFiles([raceExp.provenance]),
        salesRows: [],
        expenseRows: [raceExp],
      }),
    ])
    expect(revRaceSale.ok && revRaceSale.data.canConfirm).toBe(true)
    expect(revRaceExp.ok && revRaceExp.data.canConfirm).toBe(true)
    if (!revRaceSale.ok || !revRaceExp.ok) throw new Error('Falha no pré-voo da corrida cross-type')

    const [resRaceSale, resRaceExp] = await Promise.all([
      serviceA.confirmBatch({
        companyId: companyAId,
        idempotencyKey: `mig02-p11-race-s-${runSuffix}`,
        expectedReviewVersion: revRaceSale.data.reviewVersion,
        userConfirmedEffect: true,
        auditFiles: makeAuditFiles([raceSale.provenance]),
        salesRows: [raceSale],
        expenseRows: [],
      }),
      serviceA2.confirmBatch({
        companyId: companyAId,
        idempotencyKey: `mig02-p11-race-e-${runSuffix}`,
        expectedReviewVersion: revRaceExp.data.reviewVersion,
        userConfirmedEffect: true,
        auditFiles: makeAuditFiles([raceExp.provenance]),
        salesRows: [],
        expenseRows: [raceExp],
      }),
    ])
    const raceWinners = [resRaceSale, resRaceExp].filter((r) => r.ok)
    const raceLosers = [resRaceSale, resRaceExp].filter((r) => !r.ok)
    expect(raceWinners).toHaveLength(1)
    expect(raceLosers).toHaveLength(1)
    if (!raceLosers[0]!.ok) {
      expect(raceLosers[0]!.code).toBe('concurrent_conflict_detected')
    }

    const raceOrigins = await pgAdmin.query<{ cnt: string }>(
      `select count(*)::text as cnt from public.legacy_confirmed_origins where company_id = $1 and content_sha256 = $2 and row_number = 77`,
      [companyAId, hashRace],
    )
    expect(Number(raceOrigins.rows[0]!.cnt)).toBe(1)
  })

  it('P1.2 · rejeita mutação somente em campos extras (revisão, confirmação e replay) e garante congruência canônica em lote, snapshots e recibo', async () => {
    const serviceA = createSupabaseMigrationConfirmationService(ownerAClient)
    const hashP12A = makeHash('b', 'c201')
    const hashP12B = makeHash('b', 'c202')
    const baseSale = makeSalesRow({
      rowId: 'p12-sale-1',
      provenanceOverrides: {
        fileName: 'canon_z.xlsx',
        contentSha256: hashP12B.toUpperCase(),
        sheetIndex: 0,
        rowNumber: 12,
      },
      revisedOverrides: { productName: 'Fonte Canônica P1.2', competence: APRIL_2026 },
    })
    const auditFilesUnordered: MigrationAuditFileEntry[] = [
      {
        fileName: 'canon_z.xlsx',
        contentSha256: hashP12B.toUpperCase(),
        sheetName: 'Planilha de Lucro por Venda',
        sheetIndex: 0,
        mappingVersion: MIGRATION_MAPPING_VERSION,
        preparedAt: '2026-12-11T18:00:00.000Z',
      },
      {
        fileName: 'canon_a.xlsx',
        contentSha256: hashP12A.toUpperCase(),
        sheetName: 'Planilha de Lucro por Venda',
        sheetIndex: 0,
        mappingVersion: MIGRATION_MAPPING_VERSION,
        preparedAt: '2026-12-11T18:00:00.000Z',
      },
    ]

    // 1. Mutação SOMENTE em campos extras via RPC direto (contornando serializador TS) ->
    //    rejeitada no PostgreSQL na revisão (unexpected_payload_fields) e na confirmação (P0422)
    const tamperedAuditFiles = [
      { ...auditFilesUnordered[0]!, extraTamper: 'nao-deve-persistir' },
      auditFilesUnordered[1]!,
    ]
    const tamperedSale = {
      ...baseSale,
      original: { ...baseSale.original, extraOrig: 'tamper-orig' },
      revised: { ...baseSale.revised, extraRev: 'tamper-rev' },
    }

    const revTamperedRpc = await ownerAClient.rpc('review_migration_batch', {
      p_company_id: companyAId,
      p_audit_files: tamperedAuditFiles,
      p_sales_rows: [tamperedSale],
      p_expense_rows: [],
      p_unselected_candidate_rows_count: 0,
    })
    expect(revTamperedRpc.error).toBeNull()
    const revTamperedData = revTamperedRpc.data as {
      canConfirm: boolean
      batchErrors: { code: string }[]
    }
    expect(revTamperedData.canConfirm).toBe(false)
    expect(revTamperedData.batchErrors.some((e) => e.code === 'unexpected_payload_fields')).toBe(true)

    // 2. Pré-voo limpo e confirmação válida com auditFiles em ordem alternativa e SHA em maiúsculas
    const revClean = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: auditFilesUnordered,
      salesRows: [baseSale],
      expenseRows: [],
    })
    expect(revClean.ok && revClean.data.canConfirm).toBe(true)
    if (!revClean.ok) throw new Error(revClean.message)

    // Tentar confirmar via RPC direto passando reviewVersion válido MAS injetando campo extra -> rejeitado P0422!
    const confirmTamperedRpc = await ownerAClient.rpc('confirm_migration_batch', {
      p_company_id: companyAId,
      p_idempotency_key: `mig02-p12-tamper-${runSuffix}`,
      p_expected_review_version: revClean.data.reviewVersion,
      p_user_confirmed_effect: true,
      p_audit_files: tamperedAuditFiles,
      p_sales_rows: [tamperedSale],
      p_expense_rows: [],
      p_unselected_candidate_rows_count: 0,
    })
    expect(confirmTamperedRpc.error).not.toBeNull()
    expect(confirmTamperedRpc.error?.code).toBe('P0422')

    // Confirmação limpa -> persiste projeção canônica normalizada (ordenada + SHA minúsculo)
    const idempKey = `mig02-p12-clean-${runSuffix}`
    const confClean = await serviceA.confirmBatch({
      companyId: companyAId,
      idempotencyKey: idempKey,
      expectedReviewVersion: revClean.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: auditFilesUnordered,
      salesRows: [baseSale],
      expenseRows: [],
    })
    expect(confClean.ok).toBe(true)
    if (!confClean.ok) throw new Error(confClean.message)

    // Replay via RPC direto com mutação somente em campo extra -> rejeitado P0422!
    const replayTamperedRpc = await ownerAClient.rpc('confirm_migration_batch', {
      p_company_id: companyAId,
      p_idempotency_key: idempKey,
      p_expected_review_version: revClean.data.reviewVersion,
      p_user_confirmed_effect: true,
      p_audit_files: tamperedAuditFiles,
      p_sales_rows: [baseSale],
      p_expense_rows: [],
      p_unselected_candidate_rows_count: 0,
    })
    expect(replayTamperedRpc.error).not.toBeNull()
    expect(replayTamperedRpc.error?.code).toBe('P0422')

    // Replay legítimo (ordem invertida de auditFiles, sem extras) -> recibo idêntico e congruente com o banco!
    const replayClean = await serviceA.confirmBatch({
      companyId: companyAId,
      idempotencyKey: idempKey,
      expectedReviewVersion: revClean.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: [auditFilesUnordered[1]!, auditFilesUnordered[0]!],
      salesRows: [baseSale],
      expenseRows: [],
    })
    expect(replayClean.ok && replayClean.data.replayed).toBe(true)
    if (!replayClean.ok) throw new Error(replayClean.message)

    const dbBatch = await pgAdmin.query<{ audit_files: MigrationAuditFileEntry[] }>(
      `select audit_files from public.import_batches where id = $1`,
      [confClean.data.batchId],
    )
    expect(dbBatch.rows[0]!.audit_files).toEqual(confClean.data.auditFiles)
    expect(replayClean.data.auditFiles).toEqual(confClean.data.auditFiles)
    expect(confClean.data.auditFiles[0]!.contentSha256).toBe(hashP12A)
    expect(confClean.data.auditFiles[1]!.contentSha256).toBe(hashP12B)
  })

  it('P1.3 · resolve 101 candidatos semelhantes (vendas, despesas e intra-lote) com paridade TS/SQL e aplica teto acotado (200) sob 205 candidatos bloqueando importação silenciosa', async () => {
    const serviceA = createSupabaseMigrationConfirmationService(ownerAClient)

    // 1. Semeia 205 vendas semelhantes no arquivo base (mesmo produto + competência 2026-05)
    const hashBase205 = makeHash('c', 'c301')
    const base205Sales = Array.from({ length: 205 }, (_, i) =>
      makeSalesRow({
        rowId: `p13-base-s-${String(i).padStart(4, '0')}`,
        provenanceOverrides: { fileName: 'base_205_vendas.xlsx', contentSha256: hashBase205, rowNumber: i + 10 },
        originalOverrides: {
          rawProductName: 'Cooler P13 Similar',
          normalizedProductName: 'Cooler P13 Similar',
        },
        revisedOverrides: {
          productName: 'Cooler P13 Similar',
          competence: parseLegacyBusinessDate({ precision: 'month_only', competenceYear: 2026, competenceMonth: 5 }),
        },
      }),
    )
    const revBase205 = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([base205Sales[0]!.provenance]),
      salesRows: base205Sales,
      expenseRows: [],
    })
    expect(revBase205.ok && revBase205.data.canConfirm).toBe(true)
    if (!revBase205.ok) throw new Error(revBase205.message)
    const confBase205 = await serviceA.confirmBatch({
      companyId: companyAId,
      idempotencyKey: `mig02-p13-base205-${runSuffix}`,
      expectedReviewVersion: revBase205.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([base205Sales[0]!.provenance]),
      salesRows: base205Sales,
      expenseRows: [],
    })
    expect(confBase205.ok).toBe(true)

    // 2. Semeia 100 vendas semelhantes em competência 2026-06 + 1 intra-lote = 101 candidatos (vendas)!
    const hashBase100Sale = makeHash('c', 'c302')
    const june2026 = parseLegacyBusinessDate({ precision: 'month_only', competenceYear: 2026, competenceMonth: 6 })
    const base100Sales = Array.from({ length: 100 }, (_, i) =>
      makeSalesRow({
        rowId: `p13-100s-${String(i).padStart(4, '0')}`,
        provenanceOverrides: { fileName: 'base_100_vendas.xlsx', contentSha256: hashBase100Sale, rowNumber: i + 10 },
        originalOverrides: { rawProductName: 'SSD P13 101', normalizedProductName: 'SSD P13 101' },
        revisedOverrides: { productName: 'SSD P13 101', competence: june2026 },
      }),
    )
    const revBase100S = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([base100Sales[0]!.provenance]),
      salesRows: base100Sales,
      expenseRows: [],
    })
    expect(revBase100S.ok && revBase100S.data.canConfirm).toBe(true)
    if (!revBase100S.ok) throw new Error(revBase100S.message)
    const confBase100S = await serviceA.confirmBatch({
      companyId: companyAId,
      idempotencyKey: `mig02-p13-base100s-${runSuffix}`,
      expectedReviewVersion: revBase100S.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([base100Sales[0]!.provenance]),
      salesRows: base100Sales,
      expenseRows: [],
    })
    expect(confBase100S.ok).toBe(true)

    // 3. Semeia 100 despesas semelhantes em competência 2026-06 + 1 intra-lote = 101 candidatos (despesas)!
    const hashBase100Exp = makeHash('c', 'c303')
    const base100Exps = Array.from({ length: 100 }, (_, i) =>
      makeExpenseRow({
        rowId: `p13-100e-${String(i).padStart(4, '0')}`,
        provenanceOverrides: { fileName: 'base_100_despesas.xlsx', contentSha256: hashBase100Exp, rowNumber: i + 10 },
        originalOverrides: { label: 'Taxa P13 101', informedAmountCents: cents(5_000) },
        revisedOverrides: {
          label: 'Taxa P13 101',
          inputMode: 'fixed_amount',
          percentBasisPoints: null,
          baseKind: null,
          baseCents: null,
          fixedAmountCents: cents(5_000),
          competence: june2026,
        },
      }),
    )
    const revBase100E = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([base100Exps[0]!.provenance]),
      salesRows: [],
      expenseRows: base100Exps,
    })
    expect(revBase100E.ok && revBase100E.data.canConfirm).toBe(true)
    if (!revBase100E.ok) throw new Error(revBase100E.message)
    const confBase100E = await serviceA.confirmBatch({
      companyId: companyAId,
      idempotencyKey: `mig02-p13-base100e-${runSuffix}`,
      expectedReviewVersion: revBase100E.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([base100Exps[0]!.provenance]),
      salesRows: [],
      expenseRows: base100Exps,
    })
    expect(confBase100E.ok).toBe(true)

    // 4. Lote com 2 arquivos distintos competindo intra-lote sobre os 100 do banco -> 101 candidatos em vendas E 101 em despesas!
    const hashIncA = makeHash('c', 'c304')
    const hashIncB = makeHash('c', 'c305')
    const incSaleA = makeSalesRow({
      rowId: 'p13-inc-sa',
      provenanceOverrides: { fileName: 'inc_a.xlsx', contentSha256: hashIncA, rowNumber: 8 },
      originalOverrides: { rawProductName: 'SSD P13 101', normalizedProductName: 'SSD P13 101' },
      revisedOverrides: { productName: 'SSD P13 101', competence: june2026 },
    })
    const incSaleB = makeSalesRow({
      rowId: 'p13-inc-sb',
      provenanceOverrides: { fileName: 'inc_b.xlsx', contentSha256: hashIncB, rowNumber: 8 },
      originalOverrides: { rawProductName: 'SSD P13 101', normalizedProductName: 'SSD P13 101' },
      revisedOverrides: { productName: 'SSD P13 101', competence: june2026 },
    })
    const incExpA = makeExpenseRow({
      rowId: 'p13-inc-ea',
      provenanceOverrides: { fileName: 'inc_a.xlsx', contentSha256: hashIncA, rowNumber: 20 },
      originalOverrides: { label: 'Taxa P13 101', informedAmountCents: cents(5_000) },
      revisedOverrides: {
        label: 'Taxa P13 101',
        inputMode: 'fixed_amount',
        percentBasisPoints: null,
        baseKind: null,
        baseCents: null,
        fixedAmountCents: cents(5_000),
        competence: june2026,
      },
    })
    const incExpB = makeExpenseRow({
      rowId: 'p13-inc-eb',
      provenanceOverrides: { fileName: 'inc_b.xlsx', contentSha256: hashIncB, rowNumber: 20 },
      originalOverrides: { label: 'Taxa P13 101', informedAmountCents: cents(5_000) },
      revisedOverrides: {
        label: 'Taxa P13 101',
        inputMode: 'fixed_amount',
        percentBasisPoints: null,
        baseKind: null,
        baseCents: null,
        fixedAmountCents: cents(5_000),
        competence: june2026,
      },
    })
    const rev101 = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([incSaleA.provenance, incSaleB.provenance]),
      salesRows: [incSaleA, incSaleB],
      expenseRows: [incExpA, incExpB],
    })
    expect(rev101.ok && !rev101.data.canConfirm).toBe(true)
    if (!rev101.ok) throw new Error(rev101.message)
    const saleAConflict = rev101.data.salesRows[0]!.conflict!
    const saleBConflict = rev101.data.salesRows[1]!.conflict!
    const expAConflict = rev101.data.expenseRows[0]!.conflict!
    const expBConflict = rev101.data.expenseRows[1]!.conflict!
    expect(saleAConflict.candidateIds).toHaveLength(101)
    expect(saleAConflict.candidateCoverage).toBe('complete')
    expect(expAConflict.candidateIds).toHaveLength(101)
    expect(expAConflict.candidateCoverage).toBe('complete')

    // Reconhece todos os 101 candidatos (vendas e despesas) e confirma no banco real sem erro de limite!
    const rev101Resolved = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([incSaleA.provenance, incSaleB.provenance]),
      salesRows: [
        {
          ...incSaleA,
          conflictResolution: {
            action: 'import_as_distinct_occurrence',
            acknowledgedCandidateIds: saleAConflict.candidateIds,
          },
        },
        {
          ...incSaleB,
          conflictResolution: {
            action: 'import_as_distinct_occurrence',
            acknowledgedCandidateIds: saleBConflict.candidateIds,
          },
        },
      ],
      expenseRows: [
        {
          ...incExpA,
          conflictResolution: {
            action: 'import_as_distinct_occurrence',
            acknowledgedCandidateIds: expAConflict.candidateIds,
          },
        },
        {
          ...incExpB,
          conflictResolution: {
            action: 'import_as_distinct_occurrence',
            acknowledgedCandidateIds: expBConflict.candidateIds,
          },
        },
      ],
    })
    expect(rev101Resolved.ok && rev101Resolved.data.canConfirm).toBe(true)
    if (!rev101Resolved.ok) throw new Error(rev101Resolved.message)
    const conf101 = await serviceA.confirmBatch({
      companyId: companyAId,
      idempotencyKey: `mig02-p13-conf101-${runSuffix}`,
      expectedReviewVersion: rev101Resolved.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([incSaleA.provenance, incSaleB.provenance]),
      salesRows: [
        {
          ...incSaleA,
          conflictResolution: {
            action: 'import_as_distinct_occurrence',
            acknowledgedCandidateIds: saleAConflict.candidateIds,
          },
        },
        {
          ...incSaleB,
          conflictResolution: {
            action: 'import_as_distinct_occurrence',
            acknowledgedCandidateIds: saleBConflict.candidateIds,
          },
        },
      ],
      expenseRows: [
        {
          ...incExpA,
          conflictResolution: {
            action: 'import_as_distinct_occurrence',
            acknowledgedCandidateIds: expAConflict.candidateIds,
          },
        },
        {
          ...incExpB,
          conflictResolution: {
            action: 'import_as_distinct_occurrence',
            acknowledgedCandidateIds: expBConflict.candidateIds,
          },
        },
      ],
    })
    expect(conf101.ok).toBe(true)

    // 5. Cenário acima do teto (205 similares): bounded a 200, bloqueia import_as_distinct_occurrence,
    //    mas permite keep_in_review_decide_later sem deadlock nem importação silenciosa!
    const hashInc205 = makeHash('c', 'c306')
    const inc205Sale = makeSalesRow({
      rowId: 'p13-inc-205',
      provenanceOverrides: { fileName: 'inc_205.xlsx', contentSha256: hashInc205, rowNumber: 8 },
      originalOverrides: { rawProductName: 'Cooler P13 Similar', normalizedProductName: 'Cooler P13 Similar' },
      revisedOverrides: {
        productName: 'Cooler P13 Similar',
        competence: parseLegacyBusinessDate({ precision: 'month_only', competenceYear: 2026, competenceMonth: 5 }),
      },
    })
    const rev205 = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([inc205Sale.provenance]),
      salesRows: [inc205Sale],
      expenseRows: [],
    })
    expect(rev205.ok && !rev205.data.canConfirm).toBe(true)
    if (!rev205.ok) throw new Error(rev205.message)
    const c205 = rev205.data.salesRows[0]!.conflict!
    expect(c205.candidateIds).toHaveLength(MIGRATION_BATCH_CONFIRMATION_LIMITS.maxSimilarCandidatesPerRow)
    expect(c205.totalCandidateCount).toBe(205)
    expect(c205.candidateCoverage).toBe('partial_bounded')
    expect(c205.omittedCandidateCount).toBe(5)
    expect(c205.allowedActions).not.toContain('import_as_distinct_occurrence')

    // Tentar forçar import_as_distinct_occurrence sob cobertura parcial -> bloqueado!
    const rev205Import = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([inc205Sale.provenance]),
      salesRows: [
        {
          ...inc205Sale,
          conflictResolution: {
            action: 'import_as_distinct_occurrence',
            acknowledgedCandidateIds: c205.candidateIds,
          },
        },
      ],
      expenseRows: [],
    })
    expect(rev205Import.ok && !rev205Import.data.canConfirm).toBe(true)
    if (rev205Import.ok) {
      expect(
        rev205Import.data.salesRows[0]!.fieldErrors.some(
          (e) => e.code === 'similarity_candidates_partial_coverage',
        ),
      ).toBe(true)
    }

    // Alternativa operacional: keep_in_review_decide_later confirma sem gravar venda silenciosa!
    const rev205Keep = await serviceA.reviewBatch({
      companyId: companyAId,
      auditFiles: makeAuditFiles([inc205Sale.provenance]),
      salesRows: [
        {
          ...inc205Sale,
          conflictResolution: {
            action: 'keep_in_review_decide_later',
            acknowledgedCandidateIds: c205.candidateIds,
          },
        },
      ],
      expenseRows: [],
    })
    expect(rev205Keep.ok && rev205Keep.data.canConfirm).toBe(true)
    if (!rev205Keep.ok) throw new Error(rev205Keep.message)
    const conf205Keep = await serviceA.confirmBatch({
      companyId: companyAId,
      idempotencyKey: `mig02-p13-205-keep-${runSuffix}`,
      expectedReviewVersion: rev205Keep.data.reviewVersion,
      userConfirmedEffect: true,
      auditFiles: makeAuditFiles([inc205Sale.provenance]),
      salesRows: [
        {
          ...inc205Sale,
          conflictResolution: {
            action: 'keep_in_review_decide_later',
            acknowledgedCandidateIds: c205.candidateIds,
          },
        },
      ],
      expenseRows: [],
    })
    expect(conf205Keep.ok).toBe(true)
    if (conf205Keep.ok) {
      expect(conf205Keep.data.rowOutcomes[0]!.outcomeStatus).toBe('kept_in_review')
      expect(conf205Keep.data.rowOutcomes[0]!.createdLegacyRecordId).toBeNull()
    }
  })
})
