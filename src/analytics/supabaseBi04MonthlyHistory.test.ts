import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'

import { OPENING_CONTRACT_VERSION } from '../migration/openingTypes'
import { createSupabaseBi04DashboardService } from './index'
import type { Bi04DashboardQuery, Bi04DashboardReport } from './index'
import { rawEvidence, type RawEvidenceScope, type RawMonthSpec } from './bi04MonthlyHistoryTestFixtures'

const COMPANY_A = 'company-a'
const TODAY = '2026-12-12'
const NOW = () => new Date('2026-12-12T15:00:00Z')
const RPC = 'query_opening_monthly_history_evidence'
const REFERENCE_DATE = '2026-11-15'

type RpcReply = { data: unknown; error: unknown }

const FAILURE: RpcReply = { data: null, error: { code: 'XX000', message: 'falha sintética' } }
const EXPIRED: RpcReply = { data: null, error: { code: 'PGRST301', message: 'JWT expired' } }

/** Cliente sintético: registra toda chamada; o que não for programado falha, nunca vira zero. */
function fakeClient(replies: Record<string, RpcReply> = {}) {
  const rpc = vi.fn(async (fn: string, args: unknown) => {
    void args
    return replies[fn] ?? FAILURE
  })
  const from = vi.fn(() => ({
    select: () => ({
      eq: () => ({ limit: async () => ({ data: [{ id: COMPANY_A, timezone: 'America/Sao_Paulo' }], error: null }) }),
    }),
  }))
  return {
    client: { rpc, from } as unknown as SupabaseClient,
    rpc,
    called: () => rpc.mock.calls.map(([fn]) => fn),
  }
}

function query(overrides: Partial<Bi04DashboardQuery> = {}): Bi04DashboardQuery {
  return {
    source: 'reconciled',
    startMonth: '2026-08',
    endMonth: '2026-10',
    cashWindow: { startDate: '2026-12-01', endDate: '2026-12-12' },
    ...overrides,
  }
}

const NO_OPENING: RpcReply = {
  data: { contractVersion: 'mig-03-opening.v1', companyId: COMPANY_A, opening: null },
  error: null,
}

/** Resposta crua da MIG-03 com o mínimo que o leitor de abertura exige. */
function openingReply({
  referenceDate,
  cashCents = 250_000,
  cashState = 'declared',
  serverTimezone = 'America/Sao_Paulo',
  companyId = COMPANY_A,
}: {
  referenceDate: string
  cashCents?: number
  cashState?: 'declared' | 'confirmed_zero'
  serverTimezone?: string
  companyId?: string
}): RpcReply {
  const bucket = {
    count: 0,
    revenueKnownCount: 0,
    revenueAggregateCents: '0',
    costKnownCount: 0,
    costAggregateCents: '0',
  }
  const slice = { recordCount: 0, recordIds: [], recordIdsTruncated: false, salesWithoutCandidatesCount: 0 }
  const zeros = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, 0]))
  const counters = zeros([
    'selectedUnits',
    'createdUnits',
    'linkedUnits',
    'keptInReviewUnits',
    'ignoredUnits',
    'reservedKeptOrIgnoredUnits',
    'balances',
    'balanceItems',
    'overlapDecisions',
    'overlapLinked',
    'overlapPendingValue',
    'overlapDistinct',
    'overlapUnreconciled',
    'straddlingMonths',
    'unselectedCandidateUnits',
  ])
  const nonEffects = zeros([
    'cashEntries',
    'financialObligations',
    'financialSettlements',
    'sales',
    'legacyRecords',
    'reservations',
    'deposits',
    'acquisitions',
    'existingItemsChanged',
  ])
  const balances = [
    { nature: 'cash', amountState: cashState, amountCents: cashCents },
    { nature: 'receivable', amountState: 'confirmed_zero', amountCents: 0 },
    { nature: 'payable', amountState: 'confirmed_zero', amountCents: 0 },
  ].map((balance) => ({
    ...balance,
    balanceId: `bal-${balance.nature}`,
    breakdownItemCount: 0,
    conferenceNote: null,
    breakdown: [],
  }))
  const header = {
    openingId: 'open-1',
    executionId: 'exec-1',
    defaultsVersion: 'mig-03-initial-defaults.v1',
    reviewVersion: 'rv-1',
    referenceDate,
    cutoffSemantics: 'end_of_day_inclusive',
    serverTimezone,
    serverBusinessDate: TODAY,
    confirmedAt: `${TODAY}T10:00:00Z`,
  }
  return {
    data: {
      contractVersion: OPENING_CONTRACT_VERSION,
      companyId,
      opening: {
        ...header,
        sourceKind: 'manual_conference',
        sourceDescription: 'Abertura sintética',
        confirmedBy: 'user-1',
        unselectedCandidateUnitsCount: 0,
        summary: {
          lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
          counters,
          nonEffects,
          legacyReviews: [],
          historyDigest: {
            operational: bucket,
            operationalSalesWithAdjustmentsCount: 0,
            legacyVerifiedNoCandidate: bucket,
            legacyNotReviewedCount: 0,
            straddling: { competenceYear: null, competenceMonth: null, ...slice },
            afterCutoff: slice,
          },
        },
        balances,
        overlapDecisions: [],
        straddlingMonths: [],
        receipt: {
          ...header,
          contractVersion: OPENING_CONTRACT_VERSION,
          companyId,
          counters,
          nonEffects,
          units: [],
          balances,
          overlapDecisions: [],
          straddlingMonths: [],
        },
      },
    },
    error: null,
  }
}


const OPENING = openingReply({ referenceDate: REFERENCE_DATE })
const SCOPE: RawEvidenceScope = {
  companyId: COMPANY_A,
  openingId: 'open-1',
  referenceDate: REFERENCE_DATE,
  boundReviewVersion: 'rv-1',
}
const MONTHS: readonly RawMonthSpec[] = [
  { key: '2026-09', seed: 1 },
  { key: '2026-10', seed: 2, linkCounts: { pendingValueDecision: 1 } },
]

function evidenceReply(data: unknown): RpcReply {
  return { data, error: null }
}

async function dashboard(
  evidence: RpcReply | undefined,
  overrides: Partial<Bi04DashboardQuery> = {},
  opening: RpcReply = OPENING,
) {
  const fake = fakeClient({ get_migration_opening_state: opening, ...(evidence ? { [RPC]: evidence } : {}) })
  const result = await createSupabaseBi04DashboardService(fake.client, { now: NOW }).queryDashboard(
    COMPANY_A,
    query(overrides),
  )
  return { fake, result }
}

function reportOf(result: Awaited<ReturnType<typeof dashboard>>['result']): Bi04DashboardReport {
  if (!result.ok) throw new Error(result.message)
  return result.data
}

describe('BI-04 · leitor do Painel · prova mensal da abertura (visão conciliada)', () => {
  it('lê a RPC uma vez, só com a empresa, e diagnostica a base gravada como inalterada', async () => {
    const { fake, result } = await dashboard(evidenceReply(rawEvidence('unchanged', SCOPE, { attested: MONTHS })))
    const report = reportOf(result)

    expect(fake.called().filter((fn) => fn === RPC)).toHaveLength(1)
    expect(fake.rpc.mock.calls.find(([fn]) => fn === RPC)?.[1]).toEqual({ p_company_id: COMPANY_A })
    expect(report.reconciled.monthlyHistoryIntegrity).toMatchObject({
      status: 'proof_unchanged',
      windowFromMonth: '2026-09',
      attestedMonthCount: 2,
      releasesMonths: false,
      affectsTotals: false,
    })
    expect(report.reconciled.monthlyHistoryIntegrity?.months).toEqual([
      { competenceKey: '2026-10', changes: [], linkNotes: ['pending_links'], unresolvedLegacyCount: 1 },
    ])
  })

  it('o diagnóstico não muda totais, meses, lacunas nem a frescura do instantâneo', async () => {
    const valid = reportOf((await dashboard(evidenceReply(rawEvidence('unchanged', SCOPE, { attested: MONTHS })))).result)
    const changed = reportOf(
      (await dashboard(evidenceReply(rawEvidence('changed', SCOPE, { attested: MONTHS, live: [{ key: '2026-09', seed: 9 }, MONTHS[1]!], liveDigestSeed: 4 })))).result,
    )
    const failed = reportOf((await dashboard(FAILURE)).result)

    const strip = (report: Bi04DashboardReport) => {
      const { monthlyHistoryIntegrity, ...rest } = report.reconciled
      void monthlyHistoryIntegrity
      return rest
    }
    expect(strip(valid)).toEqual(strip(failed))
    expect(strip(changed)).toEqual(strip(failed))
    expect(valid.reconciled.snapshotFreshness).toBe('stale_or_unverified')
    expect(valid.reconciled.periodTotals).toBeNull()
    expect(valid.reconciled.months.every((month) => !month.includedInTotals)).toBe(true)
    expect(changed.reconciled.monthlyHistoryIntegrity?.status).toBe('proof_changed')
  })

  it.each([
    ['opening_without_monthly_proof', 'no_proof'],
    ['opening_unavailable', 'opening_unavailable'],
    ['attested_rows_digest_mismatch', 'digest_mismatch'],
  ] as const)('estado %s vira %s, sem erro no relatório', async (status, integrity) => {
    const { result } = await dashboard(evidenceReply({ status, companyId: COMPANY_A }))
    expect(reportOf(result).reconciled.monthlyHistoryIntegrity?.status).toBe(integrity)
  })

  it('leitura viva indisponível aparece como tal', async () => {
    const { result } = await dashboard(
      evidenceReply({ status: 'live_read_unavailable', companyId: COMPANY_A, liveSource: { status: 'unavailable', reason: 'month_unreadable', competenceKey: '2026-10' } }),
    )
    expect(reportOf(result).reconciled.monthlyHistoryIntegrity).toMatchObject({
      status: 'live_read_unavailable',
      liveRead: { reason: 'month_unreadable', competenceKey: '2026-10' },
    })
  })

  it('erro da RPC degrada o diagnóstico e mantém o relatório', async () => {
    const { result } = await dashboard(FAILURE)
    expect(reportOf(result).reconciled.monthlyHistoryIntegrity).toMatchObject({
      status: 'read_unavailable',
      unreadableReason: 'read_failed',
    })
  })

  it('permissão negada degrada com o motivo', async () => {
    const { result } = await dashboard({ data: null, error: { code: '42501', message: 'permission denied' } })
    expect(reportOf(result).reconciled.monthlyHistoryIntegrity).toMatchObject({
      status: 'read_unavailable',
      unreadableReason: 'permission_denied',
    })
  })

  it('sessão expirada na RPC falha o relatório como nas demais fontes', async () => {
    const { result } = await dashboard(EXPIRED)
    expect(result).toMatchObject({ ok: false, code: 'session_expired' })
  })

  it.each<[string, unknown]>([
    ['sem corpo', null],
    ['status desconhecido', { status: 'verified', companyId: COMPANY_A }],
    ['sem empresa', { status: 'unchanged' }],
    ['conteúdo mensal truncado', { ...rawEvidence('unchanged', SCOPE, { attested: MONTHS }), attestedOverlapMonths: [] }],
    ['digest malformado', (() => {
      const raw = rawEvidence('unchanged', SCOPE, { attested: MONTHS })
      return { ...raw, liveSource: { ...raw.liveSource, sourceMonthsDigest: 'nope' } }
    })()],
  ])('resposta malformada (%s) degrada sem derrubar o painel', async (_label, data) => {
    const { result } = await dashboard(evidenceReply(data))
    expect(reportOf(result).reconciled.monthlyHistoryIntegrity).toMatchObject({
      status: 'read_unavailable',
      unreadableReason: 'read_failed',
    })
  })

  it.each<[string, unknown]>([
    ['empresa alheia no estado simples', { status: 'opening_without_monthly_proof', companyId: 'company-b' }],
    ['empresa alheia no conteúdo', rawEvidence('unchanged', { ...SCOPE, companyId: 'company-b' }, { attested: MONTHS })],
    ['abertura alheia', rawEvidence('unchanged', { ...SCOPE, openingId: 'open-9' }, { attested: MONTHS })],
    ['corte alheio', rawEvidence('unchanged', { ...SCOPE, referenceDate: '2026-11-16' }, { attested: MONTHS })],
    ['revisão alheia', rawEvidence('unchanged', { ...SCOPE, boundReviewVersion: 'rv-2' }, { attested: MONTHS })],
  ])('resposta alheia (%s) degrada como escopo divergente, sem descartar o relatório', async (_label, data) => {
    const { result } = await dashboard(evidenceReply(data))
    expect(reportOf(result).reconciled.monthlyHistoryIntegrity).toMatchObject({
      status: 'read_unavailable',
      unreadableReason: 'scope_mismatch',
    })
  })

  it('resposta incoerente com o status afirmado degrada', async () => {
    const { result } = await dashboard(
      evidenceReply(rawEvidence('unchanged', SCOPE, { attested: MONTHS, live: [{ key: '2026-09', seed: 7 }, MONTHS[1]!] })),
    )
    expect(reportOf(result).reconciled.monthlyHistoryIntegrity).toMatchObject({
      status: 'read_unavailable',
      unreadableReason: 'inconsistent_response',
    })
  })

  it.each(['operational', 'legacy'] as const)('no modo %s não consulta a RPC e não cria o campo', async (source) => {
    const { fake, result } = await dashboard(evidenceReply(rawEvidence('unchanged', SCOPE, { attested: MONTHS })), { source })
    expect(fake.called()).not.toContain(RPC)
    expect(reportOf(result).reconciled).not.toHaveProperty('monthlyHistoryIntegrity')
  })

  it('na conciliada sem abertura confirmada ou com filtro de registro não consulta a RPC', async () => {
    const withoutOpening = await dashboard(evidenceReply({ status: 'opening_unavailable', companyId: COMPANY_A }), {}, NO_OPENING)
    expect(withoutOpening.fake.called()).not.toContain(RPC)
    expect(reportOf(withoutOpening.result).reconciled).not.toHaveProperty('monthlyHistoryIntegrity')

    const filtered = await dashboard(evidenceReply({ status: 'opening_unavailable', companyId: COMPANY_A }), {
      filters: { category: 'GPU' },
    })
    expect(filtered.fake.called()).not.toContain(RPC)
    expect(reportOf(filtered.result).reconciled).not.toHaveProperty('monthlyHistoryIntegrity')
  })

  it('só lê: nenhuma chamada de escrita e a nova leitura recebe apenas a empresa', async () => {
    const { fake } = await dashboard(evidenceReply(rawEvidence('unchanged', SCOPE, { attested: MONTHS })))
    expect(fake.called().filter((fn) => /evaluate|confirm|create|update|upsert|delete|register|record|cancel|abandon|snooze|read_state|mark/i.test(fn))).toEqual([])
    const monthlyCalls = fake.rpc.mock.calls.filter(([fn]) => fn === RPC)
    expect(monthlyCalls).toEqual([[RPC, { p_company_id: COMPANY_A }]])
  })
})

const SALES_RPC = 'query_opening_monthly_sales_values'

const salesMonths = [
  { competenceKey: '2026-08', status: 'candidate', netRevenueCents: '150000', recognizedCostCents: '100000', salesProfitCents: '50000' },
  { competenceKey: '2026-09', status: 'no_data' },
  { competenceKey: '2026-10', status: 'blocked', reason: 'overlap_unresolved' },
]

function salesReady(over: Record<string, unknown> = {}) {
  return {
    companyId: COMPANY_A,
    status: 'ready',
    openingId: 'open-1',
    referenceDate: REFERENCE_DATE,
    boundReviewVersion: 'rv-1',
    months: salesMonths,
    ...over,
  }
}

async function salesDashboard(
  sales: RpcReply | undefined,
  overrides: Partial<Bi04DashboardQuery> = {},
  opening: RpcReply = OPENING,
) {
  const fake = fakeClient({ get_migration_opening_state: opening, ...(sales ? { [SALES_RPC]: sales } : {}) })
  const result = await createSupabaseBi04DashboardService(fake.client, { now: NOW }).queryDashboard(
    COMPANY_A,
    query(overrides),
  )
  return { fake, result }
}

describe('BI-04 · leitor do Painel · apuração mensal de vendas (visão conciliada)', () => {
  it('lê a RPC uma vez, com empresa e recorte pré-corte, e entrega os meses sem somar', async () => {
    const { fake, result } = await salesDashboard({ data: salesReady(), error: null })
    const report = reportOf(result)

    expect(fake.called().filter((fn) => fn === SALES_RPC)).toHaveLength(1)
    expect(fake.rpc.mock.calls.find(([fn]) => fn === SALES_RPC)?.[1]).toEqual({
      p_company_id: COMPANY_A,
      p_from_month: '2026-08',
      p_to_month: '2026-10',
    })
    expect(report.reconciled.monthlySalesValues).toMatchObject({
      status: 'ready',
      scope: 'pre_cutoff_sales_only',
      releasesMonths: false,
      affectsTotals: false,
      candidateMonthCount: 1,
      noDataMonthCount: 1,
      blockedMonthCount: 1,
    })
    expect(report.reconciled.monthlySalesValues?.months[0]).toMatchObject({ salesProfitCents: 50000n })
  })

  it('limita o fim do pedido ao último mês inteiro antes do corte', async () => {
    const { fake } = await salesDashboard({ data: salesReady({ months: [] }), error: null }, { endMonth: '2026-12' })
    expect(fake.rpc.mock.calls.find(([fn]) => fn === SALES_RPC)?.[1]).toMatchObject({ p_to_month: '2026-10' })
  })

  it('não consulta quando o período não tem mês inteiro antes do corte', async () => {
    const { fake, result } = await salesDashboard(undefined, { startMonth: '2026-11', endMonth: '2026-12' })
    expect(fake.called()).not.toContain(SALES_RPC)
    expect(reportOf(result).reconciled).not.toHaveProperty('monthlySalesValues')
  })

  it('a apuração não muda totais, meses, lacunas, frescura nem a prova mensal', async () => {
    const ok = reportOf((await salesDashboard({ data: salesReady(), error: null })).result)
    const failed = reportOf((await salesDashboard(FAILURE)).result)
    const strip = (report: Bi04DashboardReport) => {
      const { monthlySalesValues, ...rest } = report.reconciled
      void monthlySalesValues
      return rest
    }
    expect(strip(ok)).toEqual(strip(failed))
    expect(ok.reconciled.periodTotals).toBeNull()
    expect(ok.reconciled.snapshotFreshness).toBe('stale_or_unverified')
    expect(ok.reconciled.months.every((month) => !month.includedInTotals)).toBe(true)
  })

  it('prova não verificada chega sem valores', async () => {
    const { result } = await salesDashboard({ data: { companyId: COMPANY_A, status: 'proof_unverified' }, error: null })
    expect(reportOf(result).reconciled.monthlySalesValues).toMatchObject({ status: 'proof_unverified', months: [] })
  })

  it('erro da RPC, permissão negada e resposta malformada degradam só o cartão', async () => {
    const failed = await salesDashboard(FAILURE)
    expect(reportOf(failed.result).reconciled.monthlySalesValues).toMatchObject({ status: 'read_unavailable', unreadableReason: 'read_failed' })
    const denied = await salesDashboard({ data: null, error: { code: '42501', message: 'permission denied' } })
    expect(reportOf(denied.result).reconciled.monthlySalesValues).toMatchObject({ status: 'read_unavailable', unreadableReason: 'permission_denied' })
    for (const data of [null, { status: 'ready', companyId: COMPANY_A }, salesReady({ months: [{ ...salesMonths[0], salesProfitCents: '1' }] })]) {
      const malformed = await salesDashboard({ data, error: null })
      expect(reportOf(malformed.result).reconciled.monthlySalesValues).toMatchObject({ status: 'read_unavailable', unreadableReason: 'read_failed' })
    }
  })

  it('sessão expirada falha o relatório como nas demais fontes', async () => {
    expect((await salesDashboard(EXPIRED)).result).toMatchObject({ ok: false, code: 'session_expired' })
  })

  it.each<[string, Record<string, unknown>]>([
    ['empresa alheia', { companyId: 'company-b' }],
    ['abertura alheia', { openingId: 'open-9' }],
    ['corte alheio', { referenceDate: '2026-11-16' }],
    ['revisão alheia', { boundReviewVersion: 'rv-2' }],
  ])('resposta com %s degrada como escopo divergente, sem valor', async (_label, over) => {
    const { result } = await salesDashboard({ data: salesReady(over), error: null })
    expect(reportOf(result).reconciled.monthlySalesValues).toMatchObject({
      status: 'read_unavailable', unreadableReason: 'scope_mismatch', months: [],
    })
  })

  it('mês fora do pedido degrada como incoerente', async () => {
    const { result } = await salesDashboard({ data: salesReady({ months: [{ competenceKey: '2026-11', status: 'no_data' }] }), error: null })
    expect(reportOf(result).reconciled.monthlySalesValues).toMatchObject({
      status: 'read_unavailable', unreadableReason: 'inconsistent_response',
    })
  })

  it.each(['operational', 'legacy'] as const)('no modo %s não consulta a RPC e não cria o campo', async (source) => {
    const { fake, result } = await salesDashboard({ data: salesReady(), error: null }, { source })
    expect(fake.called()).not.toContain(SALES_RPC)
    expect(reportOf(result).reconciled).not.toHaveProperty('monthlySalesValues')
  })

  it('na conciliada sem abertura confirmada ou com filtro de registro não consulta a RPC', async () => {
    const withoutOpening = await salesDashboard({ data: salesReady(), error: null }, {}, NO_OPENING)
    expect(withoutOpening.fake.called()).not.toContain(SALES_RPC)
    expect(reportOf(withoutOpening.result).reconciled).not.toHaveProperty('monthlySalesValues')
    const filtered = await salesDashboard({ data: salesReady(), error: null }, { filters: { category: 'GPU' } })
    expect(filtered.fake.called()).not.toContain(SALES_RPC)
    expect(reportOf(filtered.result).reconciled).not.toHaveProperty('monthlySalesValues')
  })

  it('só lê: a nova RPC recebe apenas empresa e meses', async () => {
    const { fake } = await salesDashboard({ data: salesReady(), error: null })
    expect(fake.called().filter((fn) => /evaluate|confirm|create|update|upsert|delete|register|record|cancel|abandon|snooze|read_state|mark/i.test(fn))).toEqual([])
    expect(Object.keys(fake.rpc.mock.calls.find(([fn]) => fn === SALES_RPC)![1] as object).sort()).toEqual(['p_company_id', 'p_from_month', 'p_to_month'])
  })
})
