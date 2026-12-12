/**
 * BI-04 · Prova técnica executável no PostgreSQL/Supabase real (dados 100% sintéticos)
 * da cobertura do caixa de abertura sob `public.cash_entries` append-only.
 *
 * Não altera nenhuma migration publicada nem habilita o saldo `available` no App.
 * Executa contra o esquema real já publicado em `supabase/migrations/` para provar:
 *   1. Invariante append-only de `public.cash_entries` (`42501` em UPDATE/DELETE);
 *   2. Reprovação da Alternativa A (`recorded_at > confirmed_at`) sob baixa real iniciada
 *      antes da abertura e comitada depois, enquanto a Alternativa D detecta sem trava em caixa;
 *   3. Reprovação da Alternativa C (contagem só na confirmação, sem vínculo à revisão);
 *   4. Reprovação de leitura partida (`READ COMMITTED` em duas consultas) frente a uma única
 *      consulta consistente (mesmo snapshot MVCC) em transação atômica dos dois lados do corte;
 *   5. Retroativo pós-corte, lançamento futuro excluído da posição, retroativo pré-corte e
 *      lançamento tardio no próprio dia do corte (nenhum fato perdido na trilha);
 *   6. Abertura anterior sem evidência (sempre `partial`), mudança de fuso e isolamento A/B.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import {
  BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
  evaluateOpeningCashPositionProof,
  verifyReviewToConfirmCashCutoffBinding,
  type OpeningCashCutoffEvidence,
  type OpeningCashCutoffLedgerAggregate,
  type OpeningCashSingleSnapshotRead,
} from '../../src/analytics/bi04OpeningCashProof'
import { parseLegacyBusinessDate, parseMoneyCents, type MoneyCents } from '../../src/domain/contracts'
import { createSupabaseFinanceService } from '../../src/finance/supabaseFinanceService'
import type { ReviewOpeningInput } from '../../src/migration/openingTypes'
import { createSupabaseMigrationOpeningService } from '../../src/migration/supabaseMigrationOpeningReviewService'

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

interface SingleSnapshotSqlRow {
  readonly company_id: string
  readonly current_timezone: string
  readonly server_business_date: string
  readonly opening_id: string | null
  readonly reference_date: string | null
  readonly cutoff_semantics: 'end_of_day_inclusive' | null
  readonly opening_timezone: string | null
  readonly review_version: string | null
  readonly opening_cash_cents: string | null
  readonly opening_cash_state: 'declared' | 'confirmed_zero' | null
  readonly cutoff_entry_count: string
  readonly cutoff_inflows_cents: string
  readonly cutoff_outflows_cents: string
  readonly post_entry_count: string
  readonly post_inflows_cents: string
  readonly post_outflows_cents: string
  readonly company_net_cents: string
}

/**
 * Uma única consulta SQL (mesmo snapshot MVCC no PostgreSQL) que lê empresa/fuso, abertura,
 * contagem e somas até o corte (`effective_date <= reference_date`) e soma líquida estritamente
 * posterior ao corte até `requestedPositionDate`.
 */
const SINGLE_SNAPSHOT_OPENING_CASH_SQL = `
with company_ctx as (
  select
    c.id as company_id,
    coalesce(nullif(pg_catalog.btrim(c.timezone), ''), 'America/Sao_Paulo') as current_timezone,
    ((pg_catalog.now() at time zone coalesce(nullif(pg_catalog.btrim(c.timezone), ''), 'America/Sao_Paulo'))::date) as server_business_date
  from public.companies c
  where c.id = $1
),
opening_ctx as (
  select
    o.id as opening_id,
    o.company_id,
    o.reference_date,
    o.cutoff_semantics,
    o.server_timezone as opening_timezone,
    o.review_version,
    b.amount_cents as opening_cash_cents,
    b.amount_state as opening_cash_state
  from public.company_openings o
  join public.opening_balances b
    on b.company_id = o.company_id
   and b.opening_id = o.id
   and b.nature = 'cash'
  where o.company_id = $1
),
ledger as (
  select
    pg_catalog.count(*) filter (
      where o.reference_date is not null and e.effective_date <= o.reference_date
    )::bigint as cutoff_entry_count,
    coalesce(pg_catalog.sum(e.amount_cents) filter (
      where o.reference_date is not null
        and e.effective_date <= o.reference_date
        and e.entry_direction = 'inflow'
    ), 0)::bigint as cutoff_inflows_cents,
    coalesce(pg_catalog.sum(e.amount_cents) filter (
      where o.reference_date is not null
        and e.effective_date <= o.reference_date
        and e.entry_direction = 'outflow'
    ), 0)::bigint as cutoff_outflows_cents,
    pg_catalog.count(*) filter (
      where o.reference_date is not null
        and e.effective_date > o.reference_date
        and e.effective_date <= $2::date
    )::bigint as post_entry_count,
    coalesce(pg_catalog.sum(e.amount_cents) filter (
      where o.reference_date is not null
        and e.effective_date > o.reference_date
        and e.effective_date <= $2::date
        and e.entry_direction = 'inflow'
    ), 0)::bigint as post_inflows_cents,
    coalesce(pg_catalog.sum(e.amount_cents) filter (
      where o.reference_date is not null
        and e.effective_date > o.reference_date
        and e.effective_date <= $2::date
        and e.entry_direction = 'outflow'
    ), 0)::bigint as post_outflows_cents,
    coalesce(pg_catalog.sum(
      case when e.entry_direction = 'inflow' then e.amount_cents else -e.amount_cents end
    ), 0)::bigint as company_net_cents
  from company_ctx ctx
  left join opening_ctx o on o.company_id = ctx.company_id
  left join public.cash_entries e on e.company_id = ctx.company_id
)
select
  ctx.company_id,
  ctx.current_timezone,
  to_char(ctx.server_business_date, 'YYYY-MM-DD') as server_business_date,
  o.opening_id,
  to_char(o.reference_date, 'YYYY-MM-DD') as reference_date,
  o.cutoff_semantics,
  o.opening_timezone,
  o.review_version,
  o.opening_cash_cents::text as opening_cash_cents,
  o.opening_cash_state,
  l.cutoff_entry_count::text as cutoff_entry_count,
  l.cutoff_inflows_cents::text as cutoff_inflows_cents,
  l.cutoff_outflows_cents::text as cutoff_outflows_cents,
  l.post_entry_count::text as post_entry_count,
  l.post_inflows_cents::text as post_inflows_cents,
  l.post_outflows_cents::text as post_outflows_cents,
  l.company_net_cents::text as company_net_cents
from company_ctx ctx
left join opening_ctx o on o.company_id = ctx.company_id
cross join ledger l
`

function toSingleSnapshotRead(
  row: SingleSnapshotSqlRow,
  requestedPositionDate: string,
  attestedEvidence: OpeningCashCutoffEvidence | null,
): OpeningCashSingleSnapshotRead {
  const opening =
    row.opening_id &&
    row.reference_date &&
    row.cutoff_semantics &&
    row.opening_timezone &&
    row.review_version &&
    row.opening_cash_cents !== null &&
    row.opening_cash_state
      ? {
          openingId: row.opening_id,
          companyId: row.company_id,
          referenceDate: row.reference_date,
          cutoffSemantics: row.cutoff_semantics,
          serverTimezone: row.opening_timezone,
          reviewVersion: row.review_version,
          openingCashBalanceCents: BigInt(row.opening_cash_cents),
          openingCashAmountState: row.opening_cash_state,
        }
      : null

  const postInflows = BigInt(row.post_inflows_cents)
  const postOutflows = BigInt(row.post_outflows_cents)
  const postCutoffLedger =
    opening && requestedPositionDate > opening.referenceDate
      ? {
          windowStartDate: shiftIso(opening.referenceDate, 1),
          windowEndDate: requestedPositionDate,
          entryCount: Number(row.post_entry_count),
          inflowsCents: postInflows,
          outflowsCents: postOutflows,
          netCents: postInflows - postOutflows,
        }
      : null

  return {
    companyId: row.company_id,
    currentTimezone: row.current_timezone,
    serverBusinessDate: row.server_business_date,
    requestedPositionDate,
    singleSnapshotGuaranteed: true,
    opening,
    attestedEvidence,
    liveCutoffLedger: opening
      ? {
          entryCount: Number(row.cutoff_entry_count),
          inflowsCents: BigInt(row.cutoff_inflows_cents),
          outflowsCents: BigInt(row.cutoff_outflows_cents),
        }
      : null,
    postCutoffLedger,
    registeredCompanyNetCents: BigInt(row.company_net_cents),
  }
}

describe('BI-04 · prova técnica de cobertura do caixa de abertura no PostgreSQL real', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const run = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const password = `SenhaProvaCaixa!${run}`

  let adminClient: SupabaseClient
  let pg: PgClient
  let today = ''
  const userIds: string[] = []
  let step = 0
  const key = (label: string) => `bi04-cash-proof-${label}-${(step += 1)}-${run}`

  async function signInCompany(tag: string) {
    const email = `bi04-cash-proof-${tag}-${run}@exemplo.invalid`
    const owner = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email,
      password,
      companyName: `Loja Prova Caixa ${tag} ${run}`,
      timezone: 'America/Sao_Paulo',
    })
    userIds.push(owner.userId)
    const client = createPublicClient(supabaseUrl, publishableKey)
    const auth = await client.auth.signInWithPassword({ email, password })
    if (auth.error) throw new Error(`login ${tag}: ${auth.error.message}`)
    return { client, companyId: owner.company.id, userId: owner.userId }
  }

  function buildOpeningInput(
    companyId: string,
    referenceDate: string,
    openingCashCents: number,
  ): ReviewOpeningInput {
    const cashAmount =
      openingCashCents === 0
        ? ({ kind: 'confirmed_zero' as const, confirmedByUser: true } as const)
        : ({ kind: 'declared' as const, cents: cents(openingCashCents) } as const)

    return {
      companyId,
      cutoff: {
        referenceDate: parseLegacyBusinessDate({
          precision: 'exact_date',
          businessDate: referenceDate,
        }).businessDate!,
        sourceKind: 'manual_conference',
        sourceDescription: 'Conferência sintética da prova de caixa BI-04',
      },
      auditFiles: [],
      stockUnits: [],
      unselectedCandidateUnitsCount: 0,
      balances: [
        {
          nature: 'cash',
          amount: cashAmount,
          conferredByUser: true,
          conferenceNote: null,
          breakdown: null,
        },
        {
          nature: 'receivable',
          amount: { kind: 'confirmed_zero', confirmedByUser: true },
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

  async function readCutoffAggregate(
    conn: PgClient,
    companyId: string,
    referenceDate: string,
  ): Promise<OpeningCashCutoffLedgerAggregate> {
    const res = await conn.query<{
      entry_count: string
      inflows_cents: string
      outflows_cents: string
    }>(
      `select
         pg_catalog.count(*)::bigint::text as entry_count,
         coalesce(pg_catalog.sum(amount_cents) filter (where entry_direction = 'inflow'), 0)::bigint::text as inflows_cents,
         coalesce(pg_catalog.sum(amount_cents) filter (where entry_direction = 'outflow'), 0)::bigint::text as outflows_cents
       from public.cash_entries
       where company_id = $1
         and effective_date <= $2::date`,
      [companyId, referenceDate],
    )
    const row = res.rows[0]!
    return {
      entryCount: Number(row.entry_count),
      inflowsCents: BigInt(row.inflows_cents),
      outflowsCents: BigInt(row.outflows_cents),
    }
  }

  async function readSingleSnapshot(
    conn: PgClient,
    companyId: string,
    requestedPositionDate: string,
    attestedEvidence: OpeningCashCutoffEvidence | null,
  ) {
    const res = await conn.query<SingleSnapshotSqlRow>(SINGLE_SNAPSHOT_OPENING_CASH_SQL, [
      companyId,
      requestedPositionDate,
    ])
    const row = res.rows[0]
    if (!row) throw new Error(`Empresa ${companyId} não encontrada no snapshot único.`)
    return toSingleSnapshotRead(row, requestedPositionDate, attestedEvidence)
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
        description: 'Despesa sintética prova caixa',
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

  async function confirmOpeningWithEvidence(
    client: SupabaseClient,
    companyId: string,
    referenceDate: string,
    openingCashCents: number,
  ) {
    const openingSvc = createSupabaseMigrationOpeningService(client)
    const input = buildOpeningInput(companyId, referenceDate, openingCashCents)
    // Captura a evidência de caixa e o fuso da empresa na etapa da revisão atestada.
    const reviewCutoffLedger = await readCutoffAggregate(pg, companyId, referenceDate)
    const reviewTz = (
      await pg.query<{ tz: string }>(`select timezone as tz from public.companies where id = $1`, [
        companyId,
      ])
    ).rows[0]!.tz
    const review = must(await openingSvc.reviewOpening(input), 'revisar abertura')

    // Revalida vínculo revisão -> confirmação antes de selar.
    const confirmCutoffLedger = await readCutoffAggregate(pg, companyId, referenceDate)
    const confirmTz = (
      await pg.query<{ tz: string }>(`select timezone as tz from public.companies where id = $1`, [
        companyId,
      ])
    ).rows[0]!.tz
    const binding = verifyReviewToConfirmCashCutoffBinding(
      {
        companyId,
        referenceDate,
        cutoffSemantics: 'end_of_day_inclusive',
        serverTimezone: reviewTz,
        ledger: reviewCutoffLedger,
      },
      {
        companyId,
        referenceDate,
        cutoffSemantics: 'end_of_day_inclusive',
        serverTimezone: confirmTz,
        ledger: confirmCutoffLedger,
      },
    )
    if (!binding.ok) {
      return { ok: false as const, binding }
    }

    const confirmed = must(
      await openingSvc.confirmOpening({
        ...input,
        idempotencyKey: key('open'),
        expectedReviewVersion: review.reviewVersion,
        userConfirmedEffect: true,
      }),
      'confirmar abertura',
    )

    const evidence: OpeningCashCutoffEvidence = {
      contractVersion: BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
      companyId,
      openingId: confirmed.openingId,
      referenceDate,
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone: confirmed.serverTimezone,
      boundReviewVersion: confirmed.reviewVersion,
      cutoffEntryCount: confirmCutoffLedger.entryCount,
      cutoffInflowsCents: confirmCutoffLedger.inflowsCents,
      cutoffOutflowsCents: confirmCutoffLedger.outflowsCents,
    }
    return { ok: true as const, confirmed, evidence }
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

  it('1. confirma invariante append-only de public.cash_entries (UPDATE e DELETE recusados com 42501)', async () => {
    const { client, companyId } = await signInCompany('append')
    await payExpense(client, companyId, today, 1_500)

    const row = (
      await pg.query<{ id: string }>(`select id from public.cash_entries where company_id = $1`, [
        companyId,
      ])
    ).rows[0]!

    await expect(
      pg.query(`update public.cash_entries set amount_cents = 9999 where id = $1`, [row.id]),
    ).rejects.toMatchObject({ code: '42501' })

    await expect(
      pg.query(`delete from public.cash_entries where id = $1`, [row.id]),
    ).rejects.toMatchObject({ code: '42501' })
  }, 60_000)

  it('2. concorrência real: baixa iniciada antes da abertura e comitada depois reprova recorded_at e é detectada pela contagem append-only sem travar caixa', async () => {
    const { client, companyId, userId } = await signInCompany('race-commit-after')
    const finance = createSupabaseFinanceService(client)
    const obligation = must(
      await finance.createObligation({
        companyId,
        idempotencyKey: key('race-obl'),
        obligationOrigin: 'general_expense',
        description: 'Despesa concorrente iniciada antes da abertura',
        competenceDate: today,
        originalAmountCents: cents(4_000),
      }),
      'obrigação concorrente',
    )

    const writer = new PgClient({ connectionString: databaseUrl })
    await writer.connect()
    let openingEvidence!: OpeningCashCutoffEvidence
    try {
      // Transação da baixa inicia ANTES da revisão/confirmação (`recorded_at = now()` anterior) e fica aberta.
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

      // Abertura confirma concorrentemente SEM bloquear nem enfileirar a baixa de caixa!
      const res = await confirmOpeningWithEvidence(client, companyId, today, 0)
      expect(res.ok).toBe(true)
      if (!res.ok) throw new Error('abertura deveria confirmar')
      openingEvidence = res.evidence
      expect(openingEvidence.cutoffEntryCount).toBe(0)

      // Baixa comita DEPOIS da confirmação.
      await writer.query('commit')
    } finally {
      await writer.query('rollback').catch(() => {})
      await writer.end()
    }

    // Prova que `recorded_at < confirmed_at` no banco real -> Alternativa A (recorded_at > confirmed_at) FALHA!
    const order = (
      await pg.query<{ recorded_before: boolean; late_by_timestamp_count: string }>(
        `select
           bool_and(c.recorded_at < o.confirmed_at) as recorded_before,
           count(*) filter (where c.recorded_at > o.confirmed_at)::text as late_by_timestamp_count
         from public.cash_entries c
         join public.company_openings o using (company_id)
         where c.company_id = $1`,
        [companyId],
      )
    ).rows[0]!
    expect(order.recorded_before).toBe(true)
    expect(Number(order.late_by_timestamp_count)).toBe(0) // Alternativa A invisível!

    // Alternativa D (snapshot único + contagem append-only) DETECTA o desvio (+1) imediatamente!
    const snap = await readSingleSnapshot(pg, companyId, today, openingEvidence)
    const evaluation = evaluateOpeningCashPositionProof(snap)
    expect(evaluation).toEqual({
      status: 'partial',
      knownValue: 0n,
      reason: 'cash_entry_recorded_after_opening',
      openingCashCents: 0n,
      postCutoffNetCents: 0n,
      driftCount: 1,
    })
  }, 90_000)

  it('3. concorrência revisão -> confirmação: baixa comitada entre a revisão e a confirmação é recusada pelo vínculo da Alternativa D (reprova Alternativa C)', async () => {
    const { client, companyId } = await signInCompany('race-review-confirm')
    const openingSvc = createSupabaseMigrationOpeningService(client)
    const input = buildOpeningInput(companyId, today, 100_000)

    // Usuário revisa e atesta com 0 lançamentos até o corte.
    const reviewCutoff = await readCutoffAggregate(pg, companyId, today)
    expect(reviewCutoff.entryCount).toBe(0)
    const review = must(await openingSvc.reviewOpening(input), 'revisão inicial')
    expect(review.canConfirm).toBe(true)

    // Antes do clique em confirmar, entra uma baixa efetiva na data do corte.
    await payExpense(client, companyId, today, 3_500)

    // Na hora da confirmação, o banco já tem 1 lançamento até o corte.
    const confirmCutoff = await readCutoffAggregate(pg, companyId, today)
    expect(confirmCutoff.entryCount).toBe(1)

    // Alternativa D recusa com concurrent_conflict antes de selar a abertura!
    const binding = verifyReviewToConfirmCashCutoffBinding(
      {
        companyId,
        referenceDate: today,
        cutoffSemantics: 'end_of_day_inclusive',
        serverTimezone: 'America/Sao_Paulo',
        ledger: reviewCutoff,
      },
      {
        companyId,
        referenceDate: today,
        cutoffSemantics: 'end_of_day_inclusive',
        serverTimezone: 'America/Sao_Paulo',
        ledger: confirmCutoff,
      },
    )
    expect(binding).toEqual({
      ok: false,
      code: 'concurrent_conflict',
      reason: 'cutoff_cash_entries_changed_since_review',
      expectedCount: 0,
      currentCount: 1,
      driftCount: 1,
    })
  }, 60_000)

  it('4. snapshot MVCC único vs leitura partida (READ COMMITTED): transação atômica nos dois lados do corte nunca gera leitura inconsistente', async () => {
    const { client, companyId, userId } = await signInCompany('single-snapshot')
    const referenceDate = shiftIso(today, -2)
    const postCutoffDate = shiftIso(today, -1)

    // Semente: 1 movimento até o corte + abertura confirmada (R$ 2.500,00) + 1 movimento pós-corte (-R$ 500,00).
    await payExpense(client, companyId, referenceDate, 11_000)
    const opened = await confirmOpeningWithEvidence(client, companyId, referenceDate, 250_000)
    expect(opened.ok).toBe(true)
    if (!opened.ok) throw new Error('abertura deveria confirmar')
    await payExpense(client, companyId, postCutoffDate, 50_000)

    // Posição limpa: 250_000 - 50_000 = 200_000 (`available`).
    const cleanSnap = await readSingleSnapshot(pg, companyId, today, opened.evidence)
    expect(evaluateOpeningCashPositionProof(cleanSnap)).toEqual({
      status: 'available',
      value: 200_000n,
      isConfirmedZero: false,
      openingCashCents: 250_000n,
      postCutoffNetCents: -50_000n,
      verifiedCutoffEntryCount: 1,
    })

    // Prepara duas obrigações para uma transação atômica que grava nos DOIS lados do corte.
    const finance = createSupabaseFinanceService(client)
    const oblPre = must(
      await finance.createObligation({
        companyId,
        idempotencyKey: key('split-pre-obl'),
        obligationOrigin: 'general_expense',
        description: 'Retroativo pré-corte em transação dupla',
        competenceDate: shiftIso(referenceDate, -1),
        originalAmountCents: cents(10_000),
      }),
      'obl pre',
    )
    const oblPost = must(
      await finance.createObligation({
        companyId,
        idempotencyKey: key('split-post-obl'),
        obligationOrigin: 'general_expense',
        description: 'Lançamento pós-corte na mesma transação',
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
      // Leitor de snapshot único congela o snapshot ANTES do commit da transação dupla.
      await rrReader.query('begin isolation level repeatable read')
      const beforeCommitSnap = await readSingleSnapshot(rrReader, companyId, today, opened.evidence)

      // Leitor partido (READ COMMITTED em 2 queries) faz a query #1 (contagem do corte) ANTES do commit.
      const splitQuery1Cutoff = await readCutoffAggregate(splitReader, companyId, referenceDate)
      expect(splitQuery1Cutoff.entryCount).toBe(1) // aparenta cobertura intacta!

      // Transação atômica grava UM lançamento pré-corte e UM lançamento pós-corte e comita.
      await atomicWriter.query('begin')
      await atomicWriter.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: userId, role: 'authenticated' }),
      ])
      await atomicWriter.query('set local role authenticated')
      await atomicWriter.query(
        'select * from public.record_financial_settlement($1, $2, $3, $4, $5)',
        [companyId, key('split-pre-set'), oblPre.obligationId, 10_000, shiftIso(referenceDate, -1)],
      )
      await atomicWriter.query(
        'select * from public.record_financial_settlement($1, $2, $3, $4, $5)',
        [companyId, key('split-post-set'), oblPost.obligationId, 20_000, today],
      )
      await atomicWriter.query('commit')

      // Leitor partido faz a query #2 (soma pós-corte) DEPOIS do commit -> TORN READ!
      // Viu cutoff_count=1 (pré-commit) mas post_cutoff_net=-70_000 (pós-commit)!
      const splitQuery2Post = (
        await splitReader.query<{ net_cents: string }>(
          `select coalesce(sum(case when entry_direction = 'inflow' then amount_cents else -amount_cents end), 0)::text as net_cents
           from public.cash_entries
           where company_id = $1 and effective_date > $2::date and effective_date <= $3::date`,
          [companyId, referenceDate, today],
        )
      ).rows[0]!
      expect(splitQuery1Cutoff.entryCount).toBe(opened.evidence.cutoffEntryCount)
      expect(BigInt(splitQuery2Post.net_cents)).toBe(-70_000n) // inconsistente com cutoff_count=1!

      // Enquanto isso, o leitor de snapshot único ANTES do commit mantém coerência total (200_000, available)...
      expect(evaluateOpeningCashPositionProof(beforeCommitSnap)).toEqual({
        status: 'available',
        value: 200_000n,
        isConfirmedZero: false,
        openingCashCents: 250_000n,
        postCutoffNetCents: -50_000n,
        verifiedCutoffEntryCount: 1,
      })
      await rrReader.query('commit')

      // ...e qualquer leitura de snapshot único APÓS o commit vê AMBOS os lados e degrada imediatamente para partial!
      const afterCommitSnap = await readSingleSnapshot(pg, companyId, today, opened.evidence)
      expect(evaluateOpeningCashPositionProof(afterCommitSnap)).toEqual({
        status: 'partial',
        knownValue: 180_000n,
        reason: 'cash_entry_recorded_after_opening',
        openingCashCents: 250_000n,
        postCutoffNetCents: -70_000n,
        driftCount: 1,
      })
    } finally {
      await rrReader.query('rollback').catch(() => {})
      await atomicWriter.query('rollback').catch(() => {})
      await Promise.all([rrReader.end(), splitReader.end(), atomicWriter.end()])
    }
  }, 90_000)

  it('5. retroativo pós-corte soma e mantém available; pagamento futuro é recusado pelo FIN-01; retroativo pré-corte degrada mantendo trilha intacta', async () => {
    const { client, companyId } = await signInCompany('retro-future')
    const referenceDate = shiftIso(today, -5)
    const opened = await confirmOpeningWithEvidence(client, companyId, referenceDate, 100_000)
    expect(opened.ok).toBe(true)
    if (!opened.ok) throw new Error('abertura deveria confirmar')

    // Retroativo estritamente pós-corte: entra na soma pós-corte e continua `available`.
    await payExpense(client, companyId, shiftIso(today, -3), 12_000)
    expect(
      evaluateOpeningCashPositionProof(await readSingleSnapshot(pg, companyId, today, opened.evidence)),
    ).toEqual({
      status: 'available',
      value: 88_000n,
      isConfirmedZero: false,
      openingCashCents: 100_000n,
      postCutoffNetCents: -12_000n,
      verifiedCutoffEntryCount: 0,
    })

    // Lançamento futuro (`today + 1`) é recusado pelo FIN-01; posição futura/passada não sai `available`.
    const finance = createSupabaseFinanceService(client)
    const futureObl = must(
      await finance.createObligation({
        companyId,
        idempotencyKey: key('fut-obl'),
        obligationOrigin: 'general_expense',
        description: 'Despesa para tentativa de baixa futura',
        competenceDate: today,
        originalAmountCents: cents(30_000),
      }),
      'obrigação futura',
    )
    const futureAttempt = await finance.recordSettlement({
      companyId,
      idempotencyKey: key('fut-set'),
      obligationId: futureObl.obligationId,
      amountCents: cents(30_000),
      settlementDate: shiftIso(today, 1),
      paymentMethod: 'pix',
    })
    expect(futureAttempt.ok).toBe(false)
    expect(
      evaluateOpeningCashPositionProof(
        await readSingleSnapshot(pg, companyId, shiftIso(today, 1), opened.evidence),
      ),
    ).toEqual({ status: 'unavailable', value: null, reason: 'scope_mismatch' })
    expect(
      evaluateOpeningCashPositionProof(
        await readSingleSnapshot(pg, companyId, shiftIso(today, -1), opened.evidence),
      ),
    ).toEqual({ status: 'unavailable', value: null, reason: 'position_history_not_supported' })

    // Retroativo pré-corte (`<= referenceDate`): degrada para `partial` e permanece na trilha append-only.
    await payExpense(client, companyId, shiftIso(referenceDate, -1), 5_000)
    expect(
      evaluateOpeningCashPositionProof(await readSingleSnapshot(pg, companyId, today, opened.evidence)),
    ).toEqual({
      status: 'partial',
      knownValue: 88_000n,
      reason: 'cash_entry_recorded_after_opening',
      openingCashCents: 100_000n,
      postCutoffNetCents: -12_000n,
      driftCount: 1,
    })

    // Nenhum fato foi bloqueado ou removido da trilha `cash_entries`.
    const totalEntries = Number(
      (
        await pg.query<{ n: string }>(
          `select count(*)::text as n from public.cash_entries where company_id = $1`,
          [companyId],
        )
      ).rows[0]!.n,
    )
    expect(totalEntries).toBe(2)
  }, 90_000)

  it('6. abertura anterior sem evidência segue partial, mudança de fuso degrada e Empresa B não interfere em Empresa A', async () => {
    const a = await signInCompany('iso-a')
    const b = await signInCompany('iso-b')
    const referenceDate = shiftIso(today, -2)

    const openedA = await confirmOpeningWithEvidence(a.client, a.companyId, referenceDate, 50_000)
    expect(openedA.ok).toBe(true)
    if (!openedA.ok) throw new Error('abertura A deveria confirmar')

    // Abertura anterior sem evidência persistida (`attestedEvidence = null`) SEMPRE sai `partial`, mesmo com 0 lançamentos!
    const withoutEvidence = await readSingleSnapshot(pg, a.companyId, today, null)
    expect(evaluateOpeningCashPositionProof(withoutEvidence)).toEqual({
      status: 'partial',
      knownValue: 50_000n,
      reason: 'cash_cutoff_coverage_unproven',
      openingCashCents: 50_000n,
      postCutoffNetCents: 0n,
      driftCount: null,
    })

    // Lançamentos na Empresa B (inclusive até o corte de A) NUNCA afetam a Empresa A.
    await payExpense(b.client, b.companyId, referenceDate, 7_500)
    await payExpense(b.client, b.companyId, today, 2_500)
    const snapAWithBNoise = await readSingleSnapshot(pg, a.companyId, today, openedA.evidence)
    expect(evaluateOpeningCashPositionProof(snapAWithBNoise)).toEqual({
      status: 'available',
      value: 50_000n,
      isConfirmedZero: false,
      openingCashCents: 50_000n,
      postCutoffNetCents: 0n,
      verifiedCutoffEntryCount: 0,
    })

    // RLS: sessão de B não enxerga `cash_entries` de A.
    const crossRead = await b.client
      .from('cash_entries')
      .select('id')
      .eq('company_id', a.companyId)
    expect(crossRead.error).toBeNull()
    expect(crossRead.data).toEqual([])

    // Mudança de fuso em A após a abertura degrada imediatamente para `cash_cutoff_reconciliation_unproven`.
    await pg.query(`update public.companies set timezone = 'America/Manaus' where id = $1`, [
      a.companyId,
    ])
    const snapATzDrift = await readSingleSnapshot(pg, a.companyId, today, openedA.evidence)
    expect(evaluateOpeningCashPositionProof(snapATzDrift)).toEqual({
      status: 'partial',
      knownValue: 50_000n,
      reason: 'cash_cutoff_reconciliation_unproven',
      openingCashCents: 50_000n,
      postCutoffNetCents: 0n,
      driftCount: null,
    })
  }, 90_000)
})
