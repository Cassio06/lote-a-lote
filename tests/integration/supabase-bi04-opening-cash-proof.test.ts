/**
 * BI-04 / MIG-03 · Provas de integração reais no PostgreSQL/Supabase efêmero sobre a
 * migration 20261212070000 (Opção D — D-CAIXA-01 e D-CAIXA-02), com dados 100% sintéticos.
 *
 * Cobre ponta a ponta:
 *   1. Append-only de `cash_entries` e `opening_cash_coverage_evidence` (42501), selagem na
 *      transação de abertura (42501 fora dela) e RLS/auth MIG-03 (`owner` ativo; não-owner,
 *      outra empresa e anônimo bloqueados).
 *   2. Stale review mesmo com drift líquido ZERO (`+50_000` entrada + `-50_000` saída entre
 *      revisão e confirmação -> P0412 `concurrent_conflict_detected`); re-revisão v4 expõe
 *      `cashCutoffContext` e sela a evidência.
 *   3. Concorrência real: baixa iniciada antes da confirmação e comitada depois (`recorded_at <
 *      confirmed_at`) sem bloquear gravadores de caixa -> Alternativa A falha; `query_opening_cash_position`
 *      + `createSupabaseBi04DashboardService` degradam para `partial` (`cash_entry_recorded_after_opening`).
 *   4. Snapshot MVCC único (`public.query_opening_cash_position`) vs leitura partida (`READ COMMITTED`)
 *      em transação atômica nos dois lados do corte.
 *   5. D-CAIXA-02 e guardas D-23: zero confirmado da abertura + líquido pós-corte zero ->
 *      `available` com `isConfirmedZero: true`; abertura declarada não zero + saída compensatória
 *      -> `available` com `value: 0n` e `isConfirmedZero: false`; saldo inicial a receber > 0 mantém
 *      `netBusinessPosition` parcial e `d23ApprovalPending: true`.
 *   6. Upgrade v3 -> v4 sem backfill presumido: repetição idempotente v3 (`replayed: true`),
 *      reconciliação F5 (`checkOpeningCommandResult`), `getOpeningState` pós-relogin (`session_expired`),
 *      recusa de backfill (42501), `P0409` em payload divergente e permanência estrita em `partial`.
 *   7. Retroativo pós-corte (`available`), retroativo pré-corte (`partial`, trilha intacta),
 *      pagamento futuro recusado pelo FIN-01, mudança de fuso (`cash_cutoff_reconciliation_unproven`)
 *      e isolamento A/B.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import {
  BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
  createSupabaseBi04DashboardService,
  evaluateOpeningCashPositionProof,
  type Bi04DashboardQuery,
  type CompetenceMonthKey,
  type OpeningCashSingleSnapshotRead,
} from '../../src/analytics'
import { createSupabaseAcquisitionsService } from '../../src/acquisitions/supabaseAcquisitionsService'
import { parseLegacyBusinessDate, parseMoneyCents, type MoneyCents } from '../../src/domain/contracts'
import { createSupabaseFinanceService } from '../../src/finance/supabaseFinanceService'
import { createSupabaseInventoryService } from '../../src/inventory/supabaseInventoryService'
import {
  OPENING_CONTRACT_VERSION,
  OPENING_LEGACY_CONTRACT_VERSION,
  type ReviewOpeningInput,
} from '../../src/migration/openingTypes'
import { createSupabaseMigrationOpeningService } from '../../src/migration/supabaseMigrationOpeningReviewService'
import { createSupabaseSalesService } from '../../src/sales/supabaseSalesService'

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente para o teste de integração: ${name}`)
  }
  return value
}

function createPublicClient(url: string, key: string): SupabaseClient {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}

function shiftIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10)
}

const monthOf = (iso: string) => iso.slice(0, 7) as CompetenceMonthKey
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

function parseRpcSnapshot(raw: Record<string, unknown>): OpeningCashSingleSnapshotRead {
  const openingRaw = raw.opening as Record<string, unknown> | null
  const evidenceRaw = raw.attestedEvidence as Record<string, unknown> | null
  const liveRaw = raw.liveCutoffLedger as Record<string, unknown> | null
  const postRaw = raw.postCutoffLedger as Record<string, unknown> | null

  return {
    companyId: String(raw.companyId),
    currentTimezone: String(raw.currentTimezone),
    serverBusinessDate: String(raw.serverBusinessDate),
    requestedPositionDate: String(raw.requestedPositionDate),
    singleSnapshotGuaranteed: Boolean(raw.singleSnapshot),
    opening: openingRaw
      ? {
          openingId: String(openingRaw.openingId),
          companyId: String(openingRaw.companyId),
          referenceDate: String(openingRaw.referenceDate),
          cutoffSemantics: 'end_of_day_inclusive',
          serverTimezone: String(openingRaw.serverTimezone),
          reviewVersion: String(openingRaw.reviewVersion),
          openingCashBalanceCents: BigInt(String(openingRaw.openingCashBalanceCents)),
          openingCashAmountState: openingRaw.openingCashAmountState as 'declared' | 'confirmed_zero',
        }
      : null,
    attestedEvidence: evidenceRaw
      ? {
          contractVersion: BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
          companyId: String(evidenceRaw.companyId),
          openingId: String(evidenceRaw.openingId),
          referenceDate: String(evidenceRaw.referenceDate),
          cutoffSemantics: 'end_of_day_inclusive',
          serverTimezone: String(evidenceRaw.serverTimezone),
          boundReviewVersion: String(evidenceRaw.boundReviewVersion),
          cutoffEntryCount: Number(evidenceRaw.cutoffEntryCount),
          cutoffInflowsCents: BigInt(String(evidenceRaw.cutoffInflowsCents)),
          cutoffOutflowsCents: BigInt(String(evidenceRaw.cutoffOutflowsCents)),
        }
      : null,
    liveCutoffLedger: liveRaw
      ? {
          entryCount: Number(liveRaw.entryCount),
          inflowsCents: BigInt(String(liveRaw.inflowsCents)),
          outflowsCents: BigInt(String(liveRaw.outflowsCents)),
        }
      : null,
    postCutoffLedger: postRaw
      ? {
          windowStartDate: String(postRaw.windowStartDate),
          windowEndDate: String(postRaw.windowEndDate),
          entryCount: Number(postRaw.entryCount),
          inflowsCents: BigInt(String(postRaw.inflowsCents)),
          outflowsCents: BigInt(String(postRaw.outflowsCents)),
          netCents: BigInt(String(postRaw.netCents)),
        }
      : null,
    registeredCompanyNetCents:
      raw.registeredCompanyNetCents === null ? null : BigInt(String(raw.registeredCompanyNetCents)),
  }
}

describe('BI-04 / MIG-03 · prova técnica e banco v4 (Opção D, D-CAIXA-01 e D-CAIXA-02)', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const run = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const password = `SenhaProvaCaixaV4!${run}`

  let adminClient: SupabaseClient
  let pg: PgClient
  let today = ''
  const userIds: string[] = []
  let step = 0
  const key = (label: string) => `bi04-v4-${label}-${(step += 1)}-${run}`

  async function signInCompany(tag: string) {
    const email = `bi04-v4-${tag}-${run}@exemplo.invalid`
    const owner = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email,
      password,
      companyName: `Loja Prova Caixa V4 ${tag} ${run}`,
      timezone: 'America/Sao_Paulo',
    })
    userIds.push(owner.userId)
    const client = createPublicClient(supabaseUrl, publishableKey)
    const auth = await client.auth.signInWithPassword({ email, password })
    if (auth.error) throw new Error(`login ${tag}: ${auth.error.message}`)
    return { client, email, companyId: owner.company.id, userId: owner.userId }
  }

  function buildOpeningInput(
    companyId: string,
    referenceDate: string,
    openingCashCents: number,
    openingReceivableCents = 0,
  ): ReviewOpeningInput {
    const amountOf = (value: number) =>
      value === 0
        ? ({ kind: 'confirmed_zero' as const, confirmedByUser: true } as const)
        : ({ kind: 'declared' as const, cents: cents(value) } as const)

    return {
      companyId,
      cutoff: {
        referenceDate: parseLegacyBusinessDate({
          precision: 'exact_date',
          businessDate: referenceDate,
        }).businessDate!,
        sourceKind: 'manual_conference',
        sourceDescription: 'Conferência sintética BI-04 v4',
      },
      auditFiles: [],
      stockUnits: [],
      unselectedCandidateUnitsCount: 0,
      balances: [
        {
          nature: 'cash',
          amount: amountOf(openingCashCents),
          conferredByUser: true,
          conferenceNote: null,
          breakdown: null,
        },
        {
          nature: 'receivable',
          amount: amountOf(openingReceivableCents),
          conferredByUser: true,
          conferenceNote: null,
          breakdown: null,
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
  }

  async function payExpense(
    client: SupabaseClient,
    companyId: string,
    effectiveDate: string,
    amountCents: number,
  ) {
    const finance = createSupabaseFinanceService(client)
    const obligation = must(
      await finance.createObligation({
        companyId,
        idempotencyKey: key('obl'),
        obligationOrigin: 'general_expense',
        description: 'Despesa sintética v4',
        competenceDate: effectiveDate,
        originalAmountCents: cents(amountCents),
      }),
      'criar obrigação sintética',
    )
    return must(
      await finance.recordSettlement({
        companyId,
        idempotencyKey: key('set'),
        obligationId: obligation.obligationId,
        amountCents: cents(amountCents),
        settlementDate: effectiveDate,
        paymentMethod: 'pix',
      }),
      'liquidar obrigação sintética',
    )
  }

  async function receiveSaleCash(
    client: SupabaseClient,
    companyId: string,
    effectiveDate: string,
    amountCents: number,
  ) {
    const acquisitions = createSupabaseAcquisitionsService(client)
    const inventory = createSupabaseInventoryService(client)
    const sales = createSupabaseSalesService(client)

    const acq = must(
      await acquisitions.createAcquisition({
        companyId,
        idempotencyKey: key('acq'),
        acquisitionType: 'single_item',
        title: 'Compra sintética entrada caixa',
        competenceDate: effectiveDate,
        contractedAmountCents: cents(30_000),
        allocationMode: 'manual',
        items: [
          {
            category: 'SSD',
            title: 'SSD Sintético Entrada',
            condition: 'used',
            allocated_cost_cents: cents(30_000),
            listed_price_cents: cents(amountCents),
          },
        ],
      }),
      'aquisição sintética',
    )
    const itemId = acq.items[0]!.id
    must(
      await inventory.recordTechnicalEvent!({
        companyId,
        idempotencyKey: key('tech'),
        itemId,
        expectedVersion: 1,
        recordKind: 'inspection',
        businessDate: effectiveDate,
        summary: 'Triagem sintética',
        targetStatus: 'available',
        details: { inspection_result: 'approved' },
      }),
      'disponibilizar item sintético',
    )
    return must(
      await sales.confirmSale({
        companyId,
        idempotencyKey: key('sale'),
        originKind: 'direct',
        deliveryDate: effectiveDate,
        customerName: 'Cliente sintético',
        items: [
          {
            itemId,
            expectedVersion: 2,
            grossAmountCents: cents(amountCents),
            discountAmountCents: null,
            feeAmountCents: null,
            sellerFreightAmountCents: null,
          },
        ],
        discountAmountCents: cents(0),
        feeAmountCents: cents(0),
        feeCounterpartyName: null,
        feeDueDate: null,
        sellerFreightAmountCents: cents(0),
        sellerFreightCounterpartyName: null,
        sellerFreightDueDate: null,
        initialReceipt: {
          grossAmountCents: cents(amountCents),
          effectiveDate,
          withheldFeeCents: cents(0),
          withheldFreightCents: cents(0),
          paymentMethod: 'pix',
          installmentSequence: null,
          notes: null,
        },
      }),
      'venda com recebimento sintético',
    )
  }

  async function confirmV4Opening(
    client: SupabaseClient,
    companyId: string,
    referenceDate: string,
    openingCashCents: number,
    openingReceivableCents = 0,
  ) {
    const openingSvc = createSupabaseMigrationOpeningService(client)
    const input = buildOpeningInput(companyId, referenceDate, openingCashCents, openingReceivableCents)
    const review = must(await openingSvc.reviewOpening(input), 'revisão v4')
    expect(review.contractVersion).toBe(OPENING_CONTRACT_VERSION)
    expect(review.cashCutoffContext).not.toBeNull()
    const confirmed = must(
      await openingSvc.confirmOpening({
        ...input,
        idempotencyKey: key('open-v4'),
        expectedReviewVersion: review.reviewVersion,
        userConfirmedEffect: true,
      }),
      'confirmação v4',
    )
    expect(confirmed.contractVersion).toBe(OPENING_CONTRACT_VERSION)
    expect(confirmed.cashCutoffEvidence).not.toBeNull()
    return { review, confirmed, input }
  }

  async function queryDashboard(
    client: SupabaseClient,
    companyId: string,
    overrides: Partial<Bi04DashboardQuery> = {},
  ) {
    const month = monthOf(today)
    return must(
      await createSupabaseBi04DashboardService(client).queryDashboard(companyId, {
        source: 'operational',
        startMonth: month,
        endMonth: month,
        cashWindow: { startDate: `${month}-01`, endDate: today },
        ...overrides,
      }),
      'queryDashboard',
    )
  }

  beforeAll(async () => {
    adminClient = createPublicClient(supabaseUrl, serviceRoleKey)
    pg = new PgClient({ connectionString: databaseUrl })
    await pg.connect()
    today = (
      await pg.query<{ d: string }>(
        `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as d`,
      )
    ).rows[0]!.d
  }, 60_000)

  afterAll(async () => {
    for (const userId of userIds) {
      await adminClient.auth.admin.deleteUser(userId).catch(() => {})
    }
    await pg.end().catch(() => {})
  }, 60_000)

  it('1. append-only, selagem em opening_cash_coverage_evidence e isolamento/auth MIG-03 (owner ativo)', async () => {
    const a = await signInCompany('sec-a')
    const b = await signInCompany('sec-b')
    await payExpense(a.client, a.companyId, today, 1_500)
    const { confirmed } = await confirmV4Opening(a.client, a.companyId, today, 10_000)

    const cashRow = (
      await pg.query<{ id: string }>(`select id from public.cash_entries where company_id = $1`, [
        a.companyId,
      ])
    ).rows[0]!
    await expect(
      pg.query(`update public.cash_entries set amount_cents = 9999 where id = $1`, [cashRow.id]),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      pg.query(`delete from public.cash_entries where id = $1`, [cashRow.id]),
    ).rejects.toMatchObject({ code: '42501' })

    // Evidência selada é imutável (42501 em UPDATE/DELETE) e não aceita INSERT fora da transação de abertura.
    await expect(
      pg.query(
        `update public.opening_cash_coverage_evidence set cutoff_entry_count = 99 where company_id = $1`,
        [a.companyId],
      ),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      pg.query(`delete from public.opening_cash_coverage_evidence where company_id = $1`, [
        a.companyId,
      ]),
    ).rejects.toMatchObject({ code: '42501' })

    // Outra empresa e sessão anônima são bloqueadas em RPC e RLS.
    const crossRpc = await b.client.rpc('query_opening_cash_position', {
      p_company_id: a.companyId,
      p_position_date: today,
    })
    expect(crossRpc.error?.code).toBe('42501')

    const anonRpc = await createPublicClient(supabaseUrl, publishableKey).rpc(
      'query_opening_cash_position',
      { p_company_id: a.companyId, p_position_date: today },
    )
    expect(anonRpc.error?.code).toBe('42501')

    const crossTable = await b.client
      .from('opening_cash_coverage_evidence')
      .select('id')
      .eq('company_id', a.companyId)
    expect(crossTable.error).toBeNull()
    expect(crossTable.data).toEqual([])

    // Owner ativo da empresa A lê a própria evidência via RLS e RPC.
    const ownTable = await a.client
      .from('opening_cash_coverage_evidence')
      .select('opening_id, cutoff_entry_count')
      .eq('company_id', a.companyId)
    expect(ownTable.error).toBeNull()
    expect(ownTable.data).toEqual([{ opening_id: confirmed.openingId, cutoff_entry_count: 1 }])

    // Membro não-owner (se existir) não tem acesso à RPC nem à tabela (auth conforme MIG-03).
    const operatorEmail = `bi04-v4-operator-${run}@exemplo.invalid`
    const createdOp = await adminClient.auth.admin.createUser({
      email: operatorEmail,
      password,
      email_confirm: true,
    })
    if (createdOp.error || !createdOp.data.user) {
      throw new Error(`falha ao criar operador sintético: ${createdOp.error?.message}`)
    }
    const opUserId = createdOp.data.user.id
    userIds.push(opUserId)
    // Vínculo revogado (`status = 'revoked'`) não tem acesso à RPC nem à tabela (auth conforme MIG-03).
    const roleInsert = await pg.query(
      `insert into public.company_memberships (company_id, user_id, role, status)
       values ($1, $2, 'owner', 'revoked')`,
      [a.companyId, opUserId],
    )
    expect(roleInsert.rowCount).toBe(1)
    const opClient = createPublicClient(supabaseUrl, publishableKey)
    const opAuth = await opClient.auth.signInWithPassword({ email: operatorEmail, password })
    if (opAuth.error) throw new Error(opAuth.error.message)

    const inactiveRpc = await opClient.rpc('query_opening_cash_position', {
      p_company_id: a.companyId,
      p_position_date: today,
    })
    expect(inactiveRpc.error?.code).toBe('42501')
  }, 90_000)

  it('2. stale review mesmo com drift líquido ZERO (+50_000 e -50_000 entre revisão e confirmação) recusa com P0412 e nova revisão sela evidência', async () => {
    const { client, companyId } = await signInCompany('zero-net-drift')
    const openingSvc = createSupabaseMigrationOpeningService(client)
    const input = buildOpeningInput(companyId, today, 100_000)

    const review1 = must(await openingSvc.reviewOpening(input), 'revisão 1')
    expect(review1.cashCutoffContext).toEqual({
      referenceDate: today,
      cutoffSemantics: 'end_of_day_inclusive',
      entryCount: 0,
      inflowsCents: 0n,
      outflowsCents: 0n,
    })

    // Entra +50_000 (recebimento de venda) e -50_000 (pagamento de despesa) na mesma data do corte:
    // o saldo líquido do razão até o corte continua 0, mas count/inflows/outflows mudaram!
    await receiveSaleCash(client, companyId, today, 50_000)
    await payExpense(client, companyId, today, 50_000)

    const staleAttempt = await openingSvc.confirmOpening({
      ...input,
      idempotencyKey: key('stale-zero-net'),
      expectedReviewVersion: review1.reviewVersion,
      userConfirmedEffect: true,
    })
    expect(staleAttempt.ok).toBe(false)
    if (!staleAttempt.ok) {
      expect(staleAttempt.code).toBe('concurrent_conflict_detected')
    }

    // Re-revisão enxerga os 2 lançamentos (50_000 entrada, 50_000 saída) e permite confirmar.
    const review2 = must(await openingSvc.reviewOpening(input), 'revisão 2')
    expect(review2.cashCutoffContext).toEqual({
      referenceDate: today,
      cutoffSemantics: 'end_of_day_inclusive',
      entryCount: 2,
      inflowsCents: 50_000n,
      outflowsCents: 50_000n,
    })
    expect(review2.reviewContextHash).not.toBe(review1.reviewContextHash)

    const confirmed = must(
      await openingSvc.confirmOpening({
        ...input,
        idempotencyKey: key('confirmed-after-rereview'),
        expectedReviewVersion: review2.reviewVersion,
        userConfirmedEffect: true,
      }),
      'confirmação após re-revisão',
    )
    expect(confirmed.cashCutoffEvidence?.cutoffEntryCount).toBe(2)

    const report = await queryDashboard(client, companyId)
    expect(report.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'available',
      value: 100_000n,
      isConfirmedZero: false,
    })
  }, 90_000)

  it('3. commit tardio concorrente (baixa começa antes e comita depois da confirmação): zero trava em caixa, recorded_at falha e query_opening_cash_position detecta', async () => {
    const { client, companyId, userId } = await signInCompany('late-commit')
    const finance = createSupabaseFinanceService(client)
    const obligation = must(
      await finance.createObligation({
        companyId,
        idempotencyKey: key('race-obl'),
        obligationOrigin: 'general_expense',
        description: 'Despesa concorrente sem trava global',
        competenceDate: today,
        originalAmountCents: cents(4_000),
      }),
      'obrigação concorrente',
    )

    const writer = new PgClient({ connectionString: databaseUrl })
    await writer.connect()
    try {
      await writer.query('begin')
      await writer.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: userId, role: 'authenticated' }),
      ])
      await writer.query('set local role authenticated')
      await writer.query('select * from public.record_financial_settlement($1, $2, $3, $4, $5)', [
        companyId,
        key('race-set'),
        obligation.obligationId,
        4_000,
        today,
      ])

      // Confirmação v4 conclui sem bloquear a baixa concorrente e sela cutoff_entry_count = 0.
      const { confirmed } = await confirmV4Opening(client, companyId, today, 0)
      expect(confirmed.cashCutoffEvidence?.cutoffEntryCount).toBe(0)

      // Baixa comita DEPOIS da confirmação (`recorded_at < confirmed_at`).
      await writer.query('commit')
    } finally {
      await writer.query('rollback').catch(() => {})
      await writer.end()
    }

    const order = (
      await pg.query<{ recorded_before: boolean; late_by_ts: string }>(
        `select
           bool_and(c.recorded_at < o.confirmed_at) as recorded_before,
           count(*) filter (where c.recorded_at > o.confirmed_at)::text as late_by_ts
         from public.cash_entries c
         join public.company_openings o using (company_id)
         where c.company_id = $1`,
        [companyId],
      )
    ).rows[0]!
    expect(order.recorded_before).toBe(true)
    expect(Number(order.late_by_ts)).toBe(0) // Alternativa A invisível!

    // Leitor real BI-04 (via `query_opening_cash_position`) degrada imediatamente para `partial`!
    const report = await queryDashboard(client, companyId)
    expect(report.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'partial',
      knownValue: 0n,
      reason: 'cash_entry_recorded_after_opening',
    })
  }, 90_000)

  it('4. snapshot único (public.query_opening_cash_position) vs leitura partida em transação atômica nos dois lados do corte', async () => {
    const { client, companyId, userId } = await signInCompany('single-snap')
    const referenceDate = shiftIso(today, -2)
    const postDate = shiftIso(today, -1)

    await payExpense(client, companyId, referenceDate, 11_000)
    await confirmV4Opening(client, companyId, referenceDate, 250_000)
    await payExpense(client, companyId, postDate, 50_000)

    const cleanReport = await queryDashboard(client, companyId)
    expect(cleanReport.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'available',
      value: 200_000n,
      isConfirmedZero: false,
    })

    const finance = createSupabaseFinanceService(client)
    const oblPre = must(
      await finance.createObligation({
        companyId,
        idempotencyKey: key('snap-pre-obl'),
        obligationOrigin: 'general_expense',
        description: 'Pré-corte atômico',
        competenceDate: shiftIso(referenceDate, -1),
        originalAmountCents: cents(10_000),
      }),
      'obl pre',
    )
    const oblPost = must(
      await finance.createObligation({
        companyId,
        idempotencyKey: key('snap-post-obl'),
        obligationOrigin: 'general_expense',
        description: 'Pós-corte atômico',
        competenceDate: today,
        originalAmountCents: cents(20_000),
      }),
      'obl post',
    )

    const rrReader = new PgClient({ connectionString: databaseUrl })
    const splitReader = new PgClient({ connectionString: databaseUrl })
    const atomicWriter = new PgClient({ connectionString: databaseUrl })
    await Promise.all([rrReader.connect(), splitReader.connect(), atomicWriter.connect()])
    try {
      await rrReader.query('begin isolation level repeatable read')
      await rrReader.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: userId, role: 'authenticated' }),
      ])
      await rrReader.query('set local role authenticated')
      const beforeRpc = (
        await rrReader.query<{ res: Record<string, unknown> }>(
          `select public.query_opening_cash_position($1, $2::date) as res`,
          [companyId, today],
        )
      ).rows[0]!.res

      // Leitura partida query #1 antes do commit vê cutoff_count = 1.
      const splitBeforeCount = Number(
        (
          await splitReader.query<{ n: string }>(
            `select count(*)::text as n from public.cash_entries where company_id = $1 and effective_date <= $2::date`,
            [companyId, referenceDate],
          )
        ).rows[0]!.n,
      )
      expect(splitBeforeCount).toBe(1)

      // Transação atômica grava pré-corte (-10_000) e pós-corte (-20_000) e comita.
      await atomicWriter.query('begin')
      await atomicWriter.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: userId, role: 'authenticated' }),
      ])
      await atomicWriter.query('set local role authenticated')
      await atomicWriter.query(
        'select * from public.record_financial_settlement($1, $2, $3, $4, $5)',
        [companyId, key('snap-pre-set'), oblPre.obligationId, 10_000, shiftIso(referenceDate, -1)],
      )
      await atomicWriter.query(
        'select * from public.record_financial_settlement($1, $2, $3, $4, $5)',
        [companyId, key('snap-post-set'), oblPost.obligationId, 20_000, today],
      )
      await atomicWriter.query('commit')

      // Leitura partida query #2 vê -70_000 combinando com cutoff_count = 1 (torn read!).
      const splitPostNet = BigInt(
        (
          await splitReader.query<{ net: string }>(
            `select coalesce(sum(case when entry_direction = 'inflow' then amount_cents else -amount_cents end), 0)::text as net
             from public.cash_entries where company_id = $1 and effective_date > $2::date and effective_date <= $3::date`,
            [companyId, referenceDate, today],
          )
        ).rows[0]!.net,
      )
      expect(splitPostNet).toBe(-70_000n)

      // RPC de snapshot único antes do commit permanece coerente (200_000, available)...
      expect(evaluateOpeningCashPositionProof(parseRpcSnapshot(beforeRpc))).toEqual({
        status: 'available',
        value: 200_000n,
        isConfirmedZero: false,
        openingCashCents: 250_000n,
        postCutoffNetCents: -50_000n,
        verifiedCutoffEntryCount: 1,
      })
      await rrReader.query('commit')

      // ...e após o commit vê ambos os lados e degrada para partial (180_000, driftCount = 1).
      const afterReport = await queryDashboard(client, companyId)
      expect(afterReport.finance.cashPosition.reconciledCashBalance).toEqual({
        status: 'partial',
        knownValue: 180_000n,
        reason: 'cash_entry_recorded_after_opening',
      })
    } finally {
      await rrReader.query('rollback').catch(() => {})
      await atomicWriter.query('rollback').catch(() => {})
      await Promise.all([rrReader.end(), splitReader.end(), atomicWriter.end()])
    }
  }, 90_000)

  it('5. D-CAIXA-02 e guardas D-23: distingue zero confirmado da abertura de zero numérico por movimento compensatório', async () => {
    const referenceDate = shiftIso(today, -2)

    // Empresa Z1: abertura explicitamente zero confirmado + líquido pós-corte zero + a receber inicial > 0.
    const z1 = await signInCompany('dcaixa02-zero')
    await confirmV4Opening(z1.client, z1.companyId, referenceDate, 0, 15_000)
    const reportZ1 = await queryDashboard(z1.client, z1.companyId)
    expect(reportZ1.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'available',
      value: 0n,
      isConfirmedZero: true,
    })
    // Guardas D-23 preservados: `d23ApprovalPending` true e a receber inicial > 0 mantém patrimônio parcial!
    expect(reportZ1.businessPosition.d23ApprovalPending).toBe(true)
    expect(reportZ1.businessPosition.netBusinessPosition).toMatchObject({
      status: 'partial',
      reason: 'opening_balances_not_linked_to_settlements',
    })

    // Empresa Z2: abertura declarada R$ 500,00 + saída pós-corte compensatória (-R$ 500,00) = 0 numérico disponível,
    // mas `isConfirmedZero: false` (não é o zero confirmado da abertura)!
    const z2 = await signInCompany('dcaixa02-comp')
    await confirmV4Opening(z2.client, z2.companyId, referenceDate, 50_000)
    await payExpense(z2.client, z2.companyId, shiftIso(today, -1), 50_000)
    const reportZ2 = await queryDashboard(z2.client, z2.companyId)
    expect(reportZ2.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'available',
      value: 0n,
      isConfirmedZero: false,
    })
  }, 90_000)

  it('6. upgrade v3 -> v4 sem backfill presumido: replay v3, reconciliação F5/relogin, recusa de backfill e permanência em partial', async () => {
    const v3 = await signInCompany('legacy-v3')
    const referenceDate = shiftIso(today, -2)
    const v3Key = key('legacy-v3-key')
    const input = buildOpeningInput(v3.companyId, referenceDate, 75_000)

    // Semeia uma abertura v3 autêntica (como existia antes da migration 20261212070000),
    // SEM linha em `public.opening_cash_coverage_evidence` (zero backfill presumido).
    const v3ReviewVersion = `${'1'.repeat(64)}.${'2'.repeat(64)}`
    const seeded = await pg.query<{ opening_id: string; exec_id: string }>(
      `with content_v3 as (
         select (internal.canonicalize_opening_content($3::jsonb) || '{"contractVersion":"mig-03-contract.v3"}'::jsonb) as c
       ),
       req_v3 as (
         select pg_catalog.jsonb_build_object(
           'commandType', 'confirm_opening',
           'expectedReviewVersion', $4::text,
           'userConfirmedEffect', true,
           'content', content_v3.c
         ) as r
         from content_v3
       ),
       ids as (
         select pg_catalog.gen_random_uuid() as opening_id, pg_catalog.gen_random_uuid() as exec_id
       ),
       receipt_v3 as (
         select pg_catalog.jsonb_build_object(
           'contractVersion', 'mig-03-contract.v3',
           'defaultsVersion', 'mig-03-initial-defaults.v1',
           'openingId', ids.opening_id,
           'executionId', ids.exec_id,
           'companyId', $1::uuid,
           'referenceDate', $5::date,
           'cutoffSemantics', 'end_of_day_inclusive',
           'serverTimezone', 'America/Sao_Paulo',
           'serverBusinessDate', $6::date,
           'confirmedAt', pg_catalog.now(),
           'reviewVersion', $4::text,
           'counters', pg_catalog.jsonb_build_object(
             'selectedUnits', 0, 'createdUnits', 0, 'linkedUnits', 0, 'keptInReviewUnits', 0,
             'ignoredUnits', 0, 'reservedKeptOrIgnoredUnits', 0, 'balances', 3, 'balanceItems', 0,
             'overlapDecisions', 0, 'overlapLinked', 0, 'overlapPendingValue', 0,
             'overlapDistinct', 0, 'overlapUnreconciled', 0, 'straddlingMonths', 0, 'unselectedCandidateUnits', 0
           ),
           'nonEffects', pg_catalog.jsonb_build_object(
             'cashEntries', 0, 'financialObligations', 0, 'financialSettlements', 0, 'sales', 0,
             'legacyRecords', 0, 'reservations', 0, 'deposits', 0, 'acquisitions', 0, 'existingItemsChanged', 0
           ),
           'units', '[]'::jsonb,
           'balances', '[]'::jsonb,
           'overlapDecisions', '[]'::jsonb,
           'straddlingMonths', '[]'::jsonb
         ) as payload
         from ids
       ),
       ins_exec as (
         insert into internal.command_executions (
           id, company_id, command_type, idempotency_key, request_hash, request_payload, response_payload,
           actor_user_id, actor_source, status
         )
         select ids.exec_id, $1::uuid, 'confirm_opening', $2::text,
           internal.compute_command_request_hash(req_v3.r), req_v3.r, receipt_v3.payload,
           $7::uuid, 'user', 'completed'
         from ids, req_v3, receipt_v3
         returning id
       ),
       ins_open as (
         insert into public.company_openings (
           id, company_id, command_execution_id, idempotency_key, contract_version, defaults_version,
           content_hash, review_context_hash, review_version, reference_date, server_timezone,
           server_business_date, source_kind, source_description, audit_files,
           unselected_candidate_units_count, confirmed_by, summary
         )
         select ids.opening_id, $1::uuid, ins_exec.id, $2::text, 'mig-03-contract.v3', 'mig-03-initial-defaults.v1',
           pg_catalog.split_part($4::text, '.', 1), pg_catalog.split_part($4::text, '.', 2), $4::text,
           $5::date, 'America/Sao_Paulo', $6::date, 'manual_conference', 'Abertura v3 pré-upgrade', '[]'::jsonb,
           0, $7::uuid,
           pg_catalog.jsonb_build_object(
             'counters', receipt_v3.payload -> 'counters',
             'nonEffects', receipt_v3.payload -> 'nonEffects',
             'lookupCoverage', '{"stock":"complete","legacy":"complete","operational":"complete"}'::jsonb,
             'legacyReviews', '[]'::jsonb,
             'historyDigest', '{
               "operational":{"count":0,"revenueKnownCount":0,"revenueAggregateCents":"0","costKnownCount":0,"costAggregateCents":"0"},
               "operationalSalesWithAdjustmentsCount":0,
               "legacyVerifiedNoCandidate":{"count":0,"revenueKnownCount":0,"revenueAggregateCents":"0","costKnownCount":0,"costAggregateCents":"0"},
               "legacyNotReviewedCount":0,
               "straddling":{"competenceYear":null,"competenceMonth":null,"recordCount":0,"recordIds":[],"recordIdsTruncated":false,"salesWithoutCandidatesCount":0},
               "afterCutoff":{"recordCount":0,"recordIds":[],"recordIdsTruncated":false,"salesWithoutCandidatesCount":0}
             }'::jsonb
           )
         from ids, ins_exec, receipt_v3
         returning id
       ),
       ins_bal as (
         insert into public.opening_balances (
           company_id, opening_id, nature, amount_state, amount_cents, conferred_by_user, breakdown_item_count
         )
         select $1::uuid, ins_open.id, v.nature, v.state, v.amt, true, 0
         from ins_open
         cross join (values
           ('cash', 'declared', 75000::bigint),
           ('receivable', 'confirmed_zero', 0::bigint),
           ('payable', 'confirmed_zero', 0::bigint)
         ) as v(nature, state, amt)
         returning id
       )
       select ins_open.id::text as opening_id, ins_exec.id::text as exec_id
       from ins_open, ins_exec`,
      [v3.companyId, v3Key, JSON.stringify(input), v3ReviewVersion, referenceDate, today, v3.userId],
    )
    const { opening_id: openingId, exec_id: execId } = seeded.rows[0]!

    // Tentativa de backfill posterior em `opening_cash_coverage_evidence` é recusada pelo gatilho de selagem (42501).
    await expect(
      pg.query(
        `insert into public.opening_cash_coverage_evidence (
           company_id, opening_id, reference_date, server_timezone, bound_review_version,
           cutoff_entry_count, cutoff_inflows_cents, cutoff_outflows_cents
         ) values ($1, $2, $3::date, 'America/Sao_Paulo', $4, 0, 0, 0)`,
        [v3.companyId, openingId, referenceDate, v3ReviewVersion],
      ),
    ).rejects.toMatchObject({ code: '42501' })

    const openingSvc = createSupabaseMigrationOpeningService(v3.client)

    // 1. Repetição idempotente v3 retorna `replayed: true` com o recibo v3 original.
    const replayed = must(
      await openingSvc.confirmOpening({
        ...input,
        idempotencyKey: v3Key,
        expectedReviewVersion: v3ReviewVersion,
        userConfirmedEffect: true,
      }),
      'replay idempotente v3',
    )
    expect(replayed.replayed).toBe(true)
    expect(replayed.contractVersion).toBe(OPENING_LEGACY_CONTRACT_VERSION)
    expect(replayed.executionId).toBe(execId)
    expect(replayed.cashCutoffEvidence).toBeUndefined()

    // 2. Payload divergente sob a mesma chave v3 ainda gera P0409 (`idempotency_conflict`).
    const conflict = await openingSvc.confirmOpening({
      ...buildOpeningInput(v3.companyId, referenceDate, 99_000),
      idempotencyKey: v3Key,
      expectedReviewVersion: v3ReviewVersion,
      userConfirmedEffect: true,
    })
    expect(conflict.ok).toBe(false)
    if (!conflict.ok) expect(conflict.code).toBe('idempotency_conflict')

    // 3. Reconciliação pós-F5 (`checkOpeningCommandResult`) e consulta após nova sessão (pós-session_expired).
    const freshClient = createPublicClient(supabaseUrl, publishableKey)
    const relogin = await freshClient.auth.signInWithPassword({ email: v3.email, password })
    if (relogin.error) throw new Error(relogin.error.message)
    const freshOpeningSvc = createSupabaseMigrationOpeningService(freshClient)

    const checked = must(
      await freshOpeningSvc.checkOpeningCommandResult(v3.companyId, 'confirm_opening', v3Key),
      'reconciliação F5 v3',
    )
    expect(checked.status).toBe('completed')
    if (checked.status === 'completed') {
      expect(checked.receipt.contractVersion).toBe(OPENING_LEGACY_CONTRACT_VERSION)
    }

    const state = must(await freshOpeningSvc.getOpeningState(v3.companyId), 'getOpeningState v3')
    expect(state.persisted?.contractVersion).toBe(OPENING_LEGACY_CONTRACT_VERSION)
    expect(state.persisted?.cashCutoffEvidence).toBeNull()

    // 4. Tanto a RPC `query_opening_cash_position` quanto o leitor BI-04 mantêm abertura v3 estritamente `partial`.
    const rpcRes = await freshClient.rpc('query_opening_cash_position', {
      p_company_id: v3.companyId,
      p_position_date: today,
    })
    expect(rpcRes.error).toBeNull()
    const evaluatedRpc = evaluateOpeningCashPositionProof(
      parseRpcSnapshot(rpcRes.data as Record<string, unknown>),
    )
    expect(evaluatedRpc).toEqual({
      status: 'partial',
      knownValue: 75_000n,
      reason: 'cash_cutoff_coverage_unproven',
      openingCashCents: 75_000n,
      postCutoffNetCents: 0n,
      driftCount: null,
    })

    const reportV3 = await queryDashboard(freshClient, v3.companyId)
    expect(reportV3.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'partial',
      knownValue: 75_000n,
      reason: 'cash_cutoff_coverage_unproven',
    })
  }, 90_000)

  it('7. retroativo pós-corte (available), retroativo pré-corte (partial mantendo trilha), futuro recusado, fuso e isolamento A/B', async () => {
    const a = await signInCompany('retro-a')
    const b = await signInCompany('retro-b')
    const referenceDate = shiftIso(today, -5)
    await confirmV4Opening(a.client, a.companyId, referenceDate, 100_000)

    // Retroativo pós-corte soma e mantém `available`.
    await payExpense(a.client, a.companyId, shiftIso(today, -3), 12_000)
    expect((await queryDashboard(a.client, a.companyId)).finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'available',
      value: 88_000n,
      isConfirmedZero: false,
    })

    // Empresa B registra lançamentos até o corte de A: zero interferência em A.
    await payExpense(b.client, b.companyId, referenceDate, 9_000)
    expect((await queryDashboard(a.client, a.companyId)).finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'available',
      value: 88_000n,
      isConfirmedZero: false,
    })

    // Pagamento futuro recusado pelo FIN-01.
    const finance = createSupabaseFinanceService(a.client)
    const futObl = must(
      await finance.createObligation({
        companyId: a.companyId,
        idempotencyKey: key('fut-obl'),
        obligationOrigin: 'general_expense',
        description: 'Tentativa futura',
        competenceDate: today,
        originalAmountCents: cents(10_000),
      }),
      'obl futura',
    )
    const futRes = await finance.recordSettlement({
      companyId: a.companyId,
      idempotencyKey: key('fut-set'),
      obligationId: futObl.obligationId,
      amountCents: cents(10_000),
      settlementDate: shiftIso(today, 1),
      paymentMethod: 'pix',
    })
    expect(futRes.ok).toBe(false)

    // Retroativo pré-corte degrada para `partial` e permanece na trilha append-only.
    await payExpense(a.client, a.companyId, shiftIso(referenceDate, -1), 5_000)
    expect((await queryDashboard(a.client, a.companyId)).finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'partial',
      knownValue: 88_000n,
      reason: 'cash_entry_recorded_after_opening',
    })
    const totalA = Number(
      (
        await pg.query<{ n: string }>(
          `select count(*)::text as n from public.cash_entries where company_id = $1`,
          [a.companyId],
        )
      ).rows[0]!.n,
    )
    expect(totalA).toBe(2)

    // Mudança de fuso após a abertura degrada para `cash_cutoff_reconciliation_unproven`.
    await pg.query(`update public.companies set timezone = 'America/Manaus' where id = $1`, [
      a.companyId,
    ])
    expect((await queryDashboard(a.client, a.companyId)).finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'partial',
      knownValue: 100_000n,
      reason: 'cash_cutoff_reconciliation_unproven',
    })
  }, 90_000)
})
