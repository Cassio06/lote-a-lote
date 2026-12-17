import { describe, expect, it } from 'vitest'
import bi01Migration from '../../supabase/migrations/20261212020000_bi01_period_closings_and_general_expenses.sql?raw'
import mig02Migration from '../../supabase/migrations/20261211001700_mig02_legacy_history_confirmation.sql?raw'
import mig03SchemaMigration from '../../supabase/migrations/20261211002400_mig03_opening_persistence_schema.sql?raw'
import neg02Migration from '../../supabase/migrations/20261211001400_neg02_sales_conversions_and_receivables.sql?raw'
import neg04AdjustmentsMigration from '../../supabase/migrations/20261211002000_neg04_sale_adjustments_and_refunds.sql?raw'
import neg04DisposalsMigration from '../../supabase/migrations/20261211001900_neg04_inventory_cycles_and_disposals.sql?raw'
import mig03ReviewMigration from '../../supabase/migrations/20261211002200_mig03_opening_review.sql?raw'
import moduleSource from './bi04MonthlyReconciliationProof.ts?raw'
import {
  BI04_MONTHLY_RECONCILIATION_PROOF_CONTRACT_VERSION,
  evaluateMonthlyReconciliationProof,
  verifyMonthlyReviewToConfirmBinding,
  type MonthlyReconciliationAttestedEvidence,
  type MonthlyReconciliationLinkCounts,
  type MonthlyReconciliationLiveMonth,
  type MonthlyReconciliationOpeningHeader,
  type MonthlyReconciliationSingleSnapshotRead,
} from './bi04MonthlyReconciliationProof'
import type { CompetenceMonthKey } from './types'

// -----------------------------------------------------------------------------
// Base sintética mínima (sem dados reais). O fingerprint espelha a BI-01: SHA-256 do JSON
// ordenado por `id` com ids, valores e datas das linhas. Só o teste calcula hash; o módulo compara.
// -----------------------------------------------------------------------------

const COMPANY = 'company-1'
const OPENING = 'opening-1'
const CONFIRMED_AT = '2026-05-10T12:00:00Z'
const REVIEW_VERSION = `${'a'.repeat(64)}.${'b'.repeat(64)}`

interface LegacyRow {
  readonly id: string
  readonly month: CompetenceMonthKey
  /** Entrada do pareamento: fora do payload da BI-01. */
  readonly normalizedProductName: string
  readonly revenueCents: number
  readonly costCents: number
  readonly importedAt: string
}
interface SaleLine {
  readonly id: string
  readonly saleId: string
  readonly month: CompetenceMonthKey
  readonly netRevenueCents: number
  readonly totalCostCents: number
  readonly recordedAt: string
  /** Entradas do pareamento: `sale_lines.title` e valores de `sales` lidos pela MIG-03. */
  readonly title: string
  readonly saleChargedCents: number
  readonly saleVersion: number
}
interface Pair {
  readonly legacyId: string
  readonly saleId: string
  readonly state: 'linked' | 'pending_value_decision' | 'distinct' | 'unreconciled'
}
interface Db {
  readonly legacy: readonly LegacyRow[]
  readonly lines: readonly SaleLine[]
  readonly pairs: readonly Pair[]
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const byId = <T extends { readonly id: string }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => a.id.localeCompare(b.id))

/** Espelha a BI-01: o payload de atividade NÃO traz nome normalizado nem título; o pareamento sim. */
async function sourceEvidence(
  activityPayload: unknown,
  pairingPayload: unknown,
  activityFactCount: number,
): Promise<MonthlyReconciliationLiveMonth['operational']> {
  const activityFingerprint = await sha256Hex(JSON.stringify(activityPayload))
  const pairingInputsFingerprint = await sha256Hex(JSON.stringify(pairingPayload))
  const combinedFingerprint = await sha256Hex(
    JSON.stringify({ activityFingerprint, pairingInputsFingerprint }),
  )
  return { activityFingerprint, pairingInputsFingerprint, combinedFingerprint, activityFactCount }
}

async function monthEvidence(
  db: Db,
  month: CompetenceMonthKey,
  confirmedAt: string,
  outcomes: Partial<MonthlyReconciliationLinkCounts> = {},
): Promise<MonthlyReconciliationLiveMonth> {
  const lines = byId(db.lines.filter((l) => l.month === month))
  const legacy = byId(db.legacy.filter((l) => l.month === month))
  const legacyIds = new Set(legacy.map((l) => l.id))
  const pairs = db.pairs
    .filter((p) => legacyIds.has(p.legacyId))
    .map((p) => `overlap:${p.legacyId}::${p.saleId}|${p.state}`)
    .sort()
  const stateCount = (s: Pair['state']): number =>
    db.pairs.filter((p) => legacyIds.has(p.legacyId) && p.state === s).length
  const linked = stateCount('linked')
  const pendingValueDecision = stateCount('pending_value_decision')
  const distinct = stateCount('distinct')
  const unreconciled = stateCount('unreconciled')
  const decided = new Set(db.pairs.map((p) => p.legacyId))
  const undecided = legacy.filter((l) => !decided.has(l.id)).length
  return {
    competenceKey: month,
    operational: await sourceEvidence(
      { sale_lines: lines.map((l) => ({ id: l.id, net: l.netRevenueCents, cost: l.totalCostCents })) },
      { lines: lines.map((l) => [l.id, l.title, l.saleChargedCents, l.saleVersion]) },
      lines.length,
    ),
    legacy: await sourceEvidence(
      { legacy_sales: legacy.map((l) => ({ id: l.id, rev: l.revenueCents, cost: l.costCents })) },
      { legacy: legacy.map((l) => [l.id, l.normalizedProductName]) },
      legacy.length,
    ),
    linkDigest: await sha256Hex(JSON.stringify(pairs)),
    linkCounts: {
      linked,
      pendingValueDecision,
      distinct,
      unreconciled,
      verifiedNoCandidate: undecided,
      notReviewed: 0,
      linkedCrossMonth: 0,
      ...outcomes,
    },
    recordedAfterConfirmation: {
      operational: lines.filter((l) => l.recordedAt > confirmedAt).length,
      legacy: legacy.filter((l) => l.importedAt > confirmedAt).length,
    },
  }
}

const MONTHS: readonly CompetenceMonthKey[] = ['2026-01', '2026-02', '2026-03', '2026-04']

const BASE_DB: Db = {
  legacy: [
    { id: 'leg-1', month: '2026-01', normalizedProductName: 'ryzen 5 5600', revenueCents: 100_00, costCents: 60_00, importedAt: '2026-04-01T00:00:00Z' },
    { id: 'leg-2', month: '2026-02', normalizedProductName: 'rtx 4070', revenueCents: 200_00, costCents: 120_00, importedAt: '2026-04-01T00:00:00Z' },
    { id: 'leg-4', month: '2026-02', normalizedProductName: 'ssd 1tb', revenueCents: 50_00, costCents: 30_00, importedAt: '2026-04-01T00:00:00Z' },
    { id: 'leg-3', month: '2026-03', normalizedProductName: 'ram 16gb', revenueCents: 50_00, costCents: 30_00, importedAt: '2026-04-01T00:00:00Z' },
  ],
  lines: [
    { id: 'ln-1', saleId: 'sale-1', month: '2026-03', netRevenueCents: 50_00, totalCostCents: 30_00, recordedAt: '2026-03-20T00:00:00Z', title: 'Memória 16GB', saleChargedCents: 50_00, saleVersion: 2 },
    { id: 'ln-2', saleId: 'sale-2', month: '2026-04', netRevenueCents: 80_00, totalCostCents: 50_00, recordedAt: '2026-04-18T00:00:00Z', title: 'Placa RTX', saleChargedCents: 80_00, saleVersion: 2 },
  ],
  pairs: [{ legacyId: 'leg-3', saleId: 'sale-1', state: 'linked' }],
}

/** Digest dos meses atestados (a SQL usará o mesmo papel no `reviewContextHash`). */
async function digestOf(months: readonly MonthlyReconciliationLiveMonth[]): Promise<string> {
  return sha256Hex(
    JSON.stringify(
      months.map((m) => [m.competenceKey, m.operational, m.legacy, m.linkDigest, m.linkCounts]),
    ),
  )
}

async function attest(db: Db, referenceDate: string): Promise<MonthlyReconciliationAttestedEvidence> {
  const months = await Promise.all(MONTHS.map((m) => monthEvidence(db, m, CONFIRMED_AT)))
  return {
    contractVersion: BI04_MONTHLY_RECONCILIATION_PROOF_CONTRACT_VERSION,
    companyId: COMPANY,
    openingId: OPENING,
    referenceDate,
    cutoffSemantics: 'end_of_day_inclusive',
    boundReviewVersion: REVIEW_VERSION,
    monthsDigest: await digestOf(months),
    reviewContextBinding: 'monthly_digest_in_review_context_hash',
    windowFromMonth: '2026-01',
    rowsBeforeWindow: { operational: 0, legacy: 0 },
    months: months.map((m) => ({
      competenceKey: m.competenceKey,
      operational: m.operational,
      legacy: m.legacy,
      linkDigest: m.linkDigest,
      linkCounts: m.linkCounts,
    })),
  }
}

function header(overrides: Partial<MonthlyReconciliationOpeningHeader> = {}): MonthlyReconciliationOpeningHeader {
  return {
    openingId: OPENING,
    companyId: COMPANY,
    referenceDate: '2026-03-31',
    cutoffSemantics: 'end_of_day_inclusive',
    contractVersion: 'mig-03-contract.v4',
    reviewVersion: REVIEW_VERSION,
    lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
    ...overrides,
  }
}

async function buildRead(
  attestedDb: Db,
  liveDb: Db,
  overrides: Partial<MonthlyReconciliationSingleSnapshotRead> & { referenceDate?: string } = {},
): Promise<MonthlyReconciliationSingleSnapshotRead> {
  const { referenceDate = '2026-03-31', ...rest } = overrides
  return {
    companyId: COMPANY,
    singleSnapshotGuaranteed: true,
    opening: header({ referenceDate }),
    attested: await attest(attestedDb, referenceDate),
    recomputedAttestedMonthsDigest: await digestOf(
      await Promise.all(MONTHS.map((m) => monthEvidence(attestedDb, m, CONFIRMED_AT))),
    ),
    liveRowsBeforeWindow: { operational: 0, legacy: 0 },
    liveMonths: await Promise.all(MONTHS.map((m) => monthEvidence(liveDb, m, CONFIRMED_AT))),
    ...rest,
  }
}

const PRE: readonly CompetenceMonthKey[] = ['2026-01', '2026-02', '2026-03']
const statusOf = (
  read: MonthlyReconciliationSingleSnapshotRead,
  months: readonly CompetenceMonthKey[] = PRE,
) => evaluateMonthlyReconciliationProof({ requestedMonths: months, read })
const month = (e: ReturnType<typeof statusOf>, key: CompetenceMonthKey) =>
  e.months.find((m) => m.competenceKey === key)!

describe('bi04MonthlyReconciliationProof', () => {
  describe('base inalterada', () => {
    it('prova os meses pré-corte quando evidência selada e leitura viva coincidem', async () => {
      const e = statusOf(await buildRead(BASE_DB, BASE_DB))
      expect(e.months.map((m) => m.status)).toEqual(['proven', 'proven', 'proven'])
      expect(e.snapshotFreshness).toBe('verified_unchanged')
      expect(month(e, '2026-03').sideOfCutoffDeduced).toBe(false)
    })

    it('não prova nada sem mês pré-corte pedido', async () => {
      const e = statusOf(await buildRead(BASE_DB, BASE_DB), ['2026-04'])
      expect(e.months[0]?.status).toBe('not_applicable_after_cutoff')
      expect(e.snapshotFreshness).toBe('stale_or_unverified')
    })
  })

  describe('detecção de alteração na base', () => {
    it('inserção retroativa de venda legada após a confirmação bloqueia o mês e explica a causa', async () => {
      const live: Db = {
        ...BASE_DB,
        legacy: [
          ...BASE_DB.legacy,
          { id: 'leg-9', month: '2026-02', normalizedProductName: 'cabo hdmi', revenueCents: 10_00, costCents: 5_00, importedAt: '2026-06-01T00:00:00Z' },
        ],
      }
      const e = statusOf(await buildRead(BASE_DB, live))
      const feb = month(e, '2026-02')
      expect(feb.status).toBe('blocked')
      expect(feb.blockingReasons).toContain('legacy_activity_changed')
      expect(feb.drift.legacy).toBe('rows_added_after_confirmation')
      expect(month(e, '2026-01').status).toBe('proven')
      expect(e.snapshotFreshness).toBe('stale_or_unverified')
    })

    it('inserção retroativa de venda operacional com data de entrega anterior ao corte bloqueia o mês', async () => {
      const live: Db = {
        ...BASE_DB,
        lines: [
          ...BASE_DB.lines,
          { id: 'ln-9', saleId: 'sale-9', month: '2026-02', netRevenueCents: 70_00, totalCostCents: 40_00, recordedAt: '2026-07-01T00:00:00Z', title: 'Cabo', saleChargedCents: 70_00, saleVersion: 2 },
        ],
      }
      const feb = month(statusOf(await buildRead(BASE_DB, live)), '2026-02')
      expect(feb.blockingReasons).toContain('operational_activity_changed')
      expect(feb.drift.operational).toBe('rows_added_after_confirmation')
    })

    it('correção que mantém contagem e soma muda o fingerprint e bloqueia, onde contagem e soma passariam', async () => {
      // Fevereiro: duas linhas, receita total 250,00 e custo total 150,00 antes e depois;
      // só a distribuição entre as linhas muda (correção entre dois registros).
      const live: Db = {
        ...BASE_DB,
        legacy: BASE_DB.legacy.map((l) => {
          if (l.id === 'leg-2') return { ...l, revenueCents: 150_00, costCents: 90_00 }
          if (l.id === 'leg-4') return { ...l, revenueCents: 100_00, costCents: 60_00 }
          return l
        }),
      }
      const naive = (db: Db) => {
        const rows = db.legacy.filter((l) => l.month === '2026-02')
        return {
          count: rows.length,
          revenue: rows.reduce((s, r) => s + r.revenueCents, 0),
          cost: rows.reduce((s, r) => s + r.costCents, 0),
        }
      }
      expect(naive(live)).toEqual(naive(BASE_DB))

      const feb = month(statusOf(await buildRead(BASE_DB, live)), '2026-02')
      expect(feb.status).toBe('blocked')
      expect(feb.blockingReasons).toContain('legacy_activity_changed')
      expect(feb.drift.legacy).toBe('same_count_content_changed')
    })

    it('remoção de linha (restauração ou intervenção privilegiada) é detectada como rows_removed', async () => {
      const live: Db = { ...BASE_DB, legacy: BASE_DB.legacy.filter((l) => l.id !== 'leg-1') }
      const jan = month(statusOf(await buildRead(BASE_DB, live)), '2026-01')
      expect(jan.status).toBe('blocked')
      expect(jan.drift.legacy).toBe('rows_removed')
    })

    it('troca de vínculo mantendo as contagens muda o linkDigest e bloqueia', async () => {
      const live: Db = {
        ...BASE_DB,
        pairs: [{ legacyId: 'leg-3', saleId: 'sale-2', state: 'linked' }],
      }
      const mar = month(statusOf(await buildRead(BASE_DB, live)), '2026-03')
      expect(mar.status).toBe('blocked')
      expect(mar.blockingReasons).toEqual(['link_digest_changed'])
      expect(mar.drift).toEqual({ operational: null, legacy: null })
    })

    it('linha inserida em mês anterior à janela atestada bloqueia todos os meses', async () => {
      const read = await buildRead(BASE_DB, BASE_DB, { liveRowsBeforeWindow: { operational: 0, legacy: 1 } })
      const e = statusOf(read)
      expect(e.months.every((m) => m.blockingReasons.includes('rows_before_attested_window'))).toBe(true)
      expect(e.snapshotFreshness).toBe('stale_or_unverified')
    })

    it('mês anterior à janela só é aceito se a leitura viva mostrar atividade zero', async () => {
      const missing = statusOf(await buildRead(BASE_DB, BASE_DB), ['2025-12', '2026-01'])
      expect(month(missing, '2025-12').status).toBe('blocked')
      expect(month(missing, '2025-12').blockingReasons).toEqual(['live_month_missing'])

      const base = await buildRead(BASE_DB, BASE_DB)
      const emptyDec = await monthEvidence({ legacy: [], lines: [], pairs: [] }, '2025-12', CONFIRMED_AT)
      const proven = statusOf({ ...base, liveMonths: [...base.liveMonths, emptyDec] }, ['2025-12'])
      expect(month(proven, '2025-12').status).toBe('proven')

      const withActivity = await monthEvidence(
        {
          ...BASE_DB,
          legacy: BASE_DB.legacy
            .filter((l) => l.id === 'leg-1')
            .map((l) => ({ ...l, month: '2025-12' as CompetenceMonthKey })),
        },
        '2025-12',
        CONFIRMED_AT,
      )
      const blocked = statusOf({ ...base, liveMonths: [...base.liveMonths, withActivity] }, ['2025-12'])
      expect(month(blocked, '2025-12').blockingReasons).toEqual(['rows_before_attested_window'])
    })
  })

  describe('revisão incompleta e conciliação pendente', () => {
    it('registro legado sem revisão bloqueia o mês', async () => {
      const read = await buildRead(BASE_DB, BASE_DB)
      const attested = read.attested!
      const patched = {
        ...attested,
        months: attested.months.map((m) =>
          m.competenceKey === '2026-01'
            ? { ...m, linkCounts: { ...m.linkCounts, verifiedNoCandidate: 0, notReviewed: 1 } }
            : m,
        ),
      }
      const jan = month(statusOf({ ...read, attested: patched }), '2026-01')
      expect(jan.blockingReasons).toEqual(['review_incomplete'])
    })

    it.each(['unreconciled', 'pendingValueDecision'] as const)('par %s mantém o mês fora', async (field) => {
      const read = await buildRead(BASE_DB, BASE_DB)
      const attested = read.attested!
      const patched = {
        ...attested,
        months: attested.months.map((m) =>
          m.competenceKey === '2026-02'
            ? { ...m, linkCounts: { ...m.linkCounts, verifiedNoCandidate: 1, [field]: 1 } }
            : m,
        ),
      }
      const feb = month(statusOf({ ...read, attested: patched }), '2026-02')
      expect(feb.blockingReasons).toEqual(['overlap_unresolved'])
    })

    it('contagens que não fecham com os registros legados do mês são inconsistência', async () => {
      const read = await buildRead(BASE_DB, BASE_DB)
      const attested = read.attested!
      const patched = {
        ...attested,
        months: attested.months.map((m) =>
          m.competenceKey === '2026-01'
            ? { ...m, linkCounts: { ...m.linkCounts, verifiedNoCandidate: 0 } }
            : m,
        ),
      }
      expect(month(statusOf({ ...read, attested: patched }), '2026-01').blockingReasons).toEqual([
        'link_counts_inconsistent',
      ])
    })

    it('vínculo cujo mês da venda difere do mês legado deixa a atribuição indefinida e bloqueia', async () => {
      const read = await buildRead(BASE_DB, BASE_DB)
      const attested = read.attested!
      const patched = {
        ...attested,
        months: attested.months.map((m) =>
          m.competenceKey === '2026-03'
            ? { ...m, linkCounts: { ...m.linkCounts, linkedCrossMonth: 1 } }
            : m,
        ),
      }
      expect(month(statusOf({ ...read, attested: patched }), '2026-03').blockingReasons).toEqual([
        'link_month_inconsistent',
      ])
    })

    it('cobertura de consulta parcial ou não revisada bloqueia todos os meses pré-corte', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const read = {
        ...base,
        opening: header({ lookupCoverage: { stock: 'complete', legacy: 'partial_bounded', operational: 'complete' } }),
      }
      const e = statusOf(read)
      expect(e.months.every((m) => m.blockingReasons.includes('lookup_coverage_incomplete'))).toBe(true)
    })
  })

  describe('ausência ou inconsistência de prova trava', () => {
    it('sem leitura da abertura, tudo bloqueia', async () => {
      const read = { ...(await buildRead(BASE_DB, BASE_DB)), opening: null }
      const e = statusOf(read)
      expect(e.months.every((m) => m.status === 'blocked')).toBe(true)
      expect(month(e, '2026-01').blockingReasons).toContain('opening_unavailable')
    })

    it('sem garantia de snapshot único, nada é provado', async () => {
      const e = statusOf(await buildRead(BASE_DB, BASE_DB, { singleSnapshotGuaranteed: false }))
      expect(month(e, '2026-01').blockingReasons).toContain('single_snapshot_not_guaranteed')
      expect(e.snapshotFreshness).toBe('stale_or_unverified')
    })

    it('mês sem evidência atestada ou sem leitura viva bloqueia (desconhecido não é zero)', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const noAttested = {
        ...base,
        attested: { ...base.attested!, months: base.attested!.months.filter((m) => m.competenceKey !== '2026-02') },
      }
      expect(month(statusOf(noAttested), '2026-02').blockingReasons).toEqual(['attested_month_missing'])
      const noLive = { ...base, liveMonths: base.liveMonths.filter((m) => m.competenceKey !== '2026-02') }
      expect(month(statusOf(noLive), '2026-02').blockingReasons).toEqual(['live_month_missing'])
    })

    it('mês duplicado na evidência ou na leitura viva bloqueia', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const january = base.liveMonths.find((m) => m.competenceKey === '2026-01')!
      const dup = { ...base, liveMonths: [...base.liveMonths, january] }
      expect(month(statusOf(dup), '2026-01').blockingReasons).toEqual(['duplicate_month_evidence'])
    })

    it('fingerprint malformado ou contagem inválida bloqueia', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const bad = {
        ...base,
        liveMonths: base.liveMonths.map((m) =>
          m.competenceKey === '2026-01'
            ? { ...m, legacy: { ...m.legacy, activityFingerprint: 'ABC' } }
            : m,
        ),
      }
      expect(month(statusOf(bad), '2026-01').blockingReasons).toEqual(['fingerprint_malformed'])
      const negative = {
        ...base,
        liveMonths: base.liveMonths.map((m) =>
          m.competenceKey === '2026-02'
            ? { ...m, recordedAfterConfirmation: { operational: -1, legacy: 0 } }
            : m,
        ),
      }
      expect(month(statusOf(negative), '2026-02').blockingReasons).toEqual(['fingerprint_malformed'])
    })

    it('evidência de outra abertura, empresa, data de corte ou revisão não vale', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const cases: Array<[Partial<MonthlyReconciliationAttestedEvidence>, string]> = [
        [{ openingId: 'opening-other' }, 'attested_scope_mismatch'],
        [{ companyId: 'company-other' }, 'attested_scope_mismatch'],
        [{ referenceDate: '2026-02-28' }, 'attested_scope_mismatch'],
        [{ boundReviewVersion: `${'c'.repeat(64)}.${'d'.repeat(64)}` }, 'review_version_mismatch'],
      ]
      for (const [patch, reason] of cases) {
        const e = statusOf({ ...base, attested: { ...base.attested!, ...patch } })
        expect(month(e, '2026-01').blockingReasons).toContain(reason)
        expect(e.snapshotFreshness).toBe('stale_or_unverified')
      }
    })
  })

  describe('abertura antiga sem backfill presumido', () => {
    it('abertura v3 sem prova mensal selada nunca é provada, mesmo com base idêntica', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const v3 = { ...base, opening: header({ contractVersion: 'mig-03-contract.v3' }), attested: null }
      const e = statusOf(v3)
      expect(e.months.map((m) => m.blockingReasons)).toEqual([
        ['opening_without_monthly_proof'],
        ['opening_without_monthly_proof'],
        ['opening_without_monthly_proof'],
      ])
      expect(e.snapshotFreshness).toBe('stale_or_unverified')
    })

    it('v4 confirmada antes da prova mensal também fica sem prova', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const e = statusOf({ ...base, attested: null })
      expect(month(e, '2026-02').blockingReasons).toEqual(['opening_without_monthly_proof'])
    })

    it('evidência anexada a uma abertura v3 não é aceita (nenhuma conversão retroativa)', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const e = statusOf({ ...base, opening: header({ contractVersion: 'mig-03-contract.v3' }) })
      expect(month(e, '2026-01').blockingReasons).toContain('opening_contract_not_supported')
    })
  })

  describe('mês atravessado pelo corte', () => {
    it('corte no meio do mês exclui o mês, sem deduzir o lado, mesmo com prova idêntica', async () => {
      const read = await buildRead(BASE_DB, BASE_DB, { referenceDate: '2026-03-15' })
      const e = statusOf(read)
      const mar = month(e, '2026-03')
      expect(mar).toMatchObject({
        zone: 'straddling_cutoff',
        status: 'excluded_straddling',
        provenForReconciledTotals: false,
        sideOfCutoffDeduced: false,
        blockingReasons: ['straddling_month_excluded'],
      })
      expect(month(e, '2026-02').status).toBe('proven')
    })

    it('o mês atravessado continua excluído quando a base mudou (nem compara nem libera)', async () => {
      const live: Db = {
        ...BASE_DB,
        legacy: [
          ...BASE_DB.legacy,
          { id: 'leg-8', month: '2026-03', normalizedProductName: 'fonte 500w', revenueCents: 1_00, costCents: 1_00, importedAt: '2026-06-01T00:00:00Z' },
        ],
      }
      const e = statusOf(await buildRead(BASE_DB, live, { referenceDate: '2026-03-15' }))
      expect(month(e, '2026-03').blockingReasons).toEqual(['straddling_month_excluded'])
      expect(month(e, '2026-03').drift).toEqual({ operational: null, legacy: null })
    })

    it('o consolidado só vira verified_unchanged com os meses anteriores provados, sem contar o atravessado', async () => {
      const e = statusOf(await buildRead(BASE_DB, BASE_DB, { referenceDate: '2026-03-15' }))
      expect(e.snapshotFreshness).toBe('verified_unchanged')
    })

    it('corte exatamente no último dia fecha o mês: ele entra como pré-corte', async () => {
      const e = statusOf(await buildRead(BASE_DB, BASE_DB, { referenceDate: '2026-03-31' }))
      expect(month(e, '2026-03').zone).toBe('before_cutoff')
    })
  })

  describe('entradas do pareamento fora do payload da BI-01', () => {
    it('mudança no nome normalizado legado mantém o fingerprint de atividade e ainda assim bloqueia', async () => {
      const live: Db = {
        ...BASE_DB,
        legacy: BASE_DB.legacy.map((l) => (l.id === 'leg-1' ? { ...l, normalizedProductName: 'ryzen 7 5700' } : l)),
      }
      const read = await buildRead(BASE_DB, live)
      const attestedJan = read.attested!.months.find((m) => m.competenceKey === '2026-01')!
      const liveJan = read.liveMonths.find((m) => m.competenceKey === '2026-01')!
      expect(liveJan.legacy.activityFingerprint).toBe(attestedJan.legacy.activityFingerprint)
      const jan = month(statusOf(read), '2026-01')
      expect(jan.status).toBe('blocked')
      expect(jan.blockingReasons).toEqual(['legacy_pairing_inputs_changed'])
      expect(jan.drift.legacy).toBe('pairing_inputs_changed_only')
    })

    it.each([
      ['título da linha de venda', { title: 'Outra placa' }],
      ['valor cobrado em sales', { saleChargedCents: 81_00 }],
      ['versão de sales', { saleVersion: 3 }],
    ] as const)('mudança em %s bloqueia o mês operacional', async (_label, patch) => {
      const live: Db = {
        ...BASE_DB,
        lines: BASE_DB.lines.map((l) => (l.id === 'ln-1' ? { ...l, ...patch } : l)),
      }
      const mar = month(statusOf(await buildRead(BASE_DB, live)), '2026-03')
      expect(mar.blockingReasons).toEqual(['operational_pairing_inputs_changed'])
      expect(mar.drift.operational).toBe('pairing_inputs_changed_only')
    })

    it('combinado que discorda das partes é inconsistência, nunca prova', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const tampered = {
        ...base,
        liveMonths: base.liveMonths.map((m) =>
          m.competenceKey === '2026-02'
            ? { ...m, legacy: { ...m.legacy, combinedFingerprint: 'f'.repeat(64) } }
            : m,
        ),
      }
      expect(month(statusOf(tampered), '2026-02').blockingReasons).toEqual(['fingerprint_inconsistent'])
    })
  })

  describe('leitura viva que não completa', () => {
    it('estouro numérico (22003) bloqueia o mês e não o trata como zero; os demais seguem', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const read = { ...base, unreadableMonths: [{ competenceKey: '2026-02' as CompetenceMonthKey, reason: 'numeric_overflow' as const }] }
      const e = statusOf(read)
      expect(month(e, '2026-02').blockingReasons).toEqual(['live_read_numeric_overflow'])
      expect(month(e, '2026-01').status).toBe('proven')
      expect(e.snapshotFreshness).toBe('stale_or_unverified')
    })

    it('falha de leitura prevalece mesmo que exista linha viva idêntica', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const read = { ...base, unreadableMonths: [{ competenceKey: '2026-01' as CompetenceMonthKey, reason: 'read_error' as const }] }
      expect(month(statusOf(read), '2026-01').blockingReasons).toEqual(['live_read_failed'])
    })

    it('mês antes da janela com leitura que estourou também bloqueia', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const read = { ...base, unreadableMonths: [{ competenceKey: '2025-12' as CompetenceMonthKey, reason: 'numeric_overflow' as const }] }
      expect(month(statusOf(read, ['2025-12']), '2025-12').blockingReasons).toEqual(['live_read_numeric_overflow'])
    })
  })

  describe('amarração da evidência à revisão', () => {
    it('linhas seladas que não batem com o digest da revisão bloqueiam todos os meses', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      for (const recomputed of ['9'.repeat(64), null]) {
        const e = statusOf({ ...base, recomputedAttestedMonthsDigest: recomputed })
        expect(e.months.every((m) => m.blockingReasons.includes('attested_rows_digest_mismatch'))).toBe(true)
      }
    })

    it('digest malformado na evidência bloqueia', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const e = statusOf({ ...base, attested: { ...base.attested!, monthsDigest: 'xyz' }, recomputedAttestedMonthsDigest: 'xyz' })
      expect(month(e, '2026-01').blockingReasons).toContain('attested_rows_digest_mismatch')
    })

    it('evidência sem a marca de que o digest entrou no reviewContextHash não vale', async () => {
      const base = await buildRead(BASE_DB, BASE_DB)
      const legacyShape = { ...base.attested!, reviewContextBinding: undefined } as unknown as MonthlyReconciliationAttestedEvidence
      expect(month(statusOf({ ...base, attested: legacyShape }), '2026-01').blockingReasons).toEqual(['review_binding_missing'])
    })

    it('na confirmação, a base mudada depois da revisão muda o digest e a evidência é recusada', async () => {
      const reviewedMonths = await Promise.all(MONTHS.map((m) => monthEvidence(BASE_DB, m, CONFIRMED_AT)))
      const changedDb: Db = {
        ...BASE_DB,
        legacy: BASE_DB.legacy.map((l) => (l.id === 'leg-1' ? { ...l, normalizedProductName: 'outro nome' } : l)),
      }
      const confirmingMonths = await Promise.all(MONTHS.map((m) => monthEvidence(changedDb, m, CONFIRMED_AT)))
      const reviewed = { reviewVersion: REVIEW_VERSION, monthsDigest: await digestOf(reviewedMonths) }
      const confirming = { reviewVersion: REVIEW_VERSION, monthsDigest: await digestOf(confirmingMonths) }
      expect(verifyMonthlyReviewToConfirmBinding({ reviewed, confirming })).toEqual({
        ok: false,
        reason: 'monthly_digest_changed_since_review',
      })
      expect(verifyMonthlyReviewToConfirmBinding({ reviewed, confirming: reviewed })).toEqual({ ok: true })
    })

    it('review_version diferente ou digest ausente na revisão ou na confirmação recusa', async () => {
      const digest = 'a'.repeat(64)
      const same = { reviewVersion: REVIEW_VERSION, monthsDigest: digest }
      expect(
        verifyMonthlyReviewToConfirmBinding({ reviewed: same, confirming: { ...same, reviewVersion: `${'e'.repeat(64)}.${'f'.repeat(64)}` } }),
      ).toEqual({ ok: false, reason: 'review_version_changed' })
      // Revisão feita sem o digest (cliente ou servidor antigos): nunca gera evidência mensal.
      expect(verifyMonthlyReviewToConfirmBinding({ reviewed: { ...same, monthsDigest: null }, confirming: same })).toEqual({ ok: false, reason: 'monthly_digest_missing' })
      expect(verifyMonthlyReviewToConfirmBinding({ reviewed: same, confirming: { ...same, monthsDigest: 'nope' } })).toEqual({ ok: false, reason: 'monthly_digest_missing' })
    })
  })

  describe('reutilização do mecanismo de fingerprint da BI-01 (sem duplicar o hash)', () => {
    it('o módulo não calcula hash: só compara hex SHA-256 produzido pela SQL', () => {
      expect(moduleSource).not.toMatch(/crypto|digest\(|createHash|sha256\(/)
    })

    it('compute_bi01_period_evidence já cobre os campos e a ordenação exigidos pela prova', () => {
      const start = bi01Migration.indexOf('function internal.compute_bi01_period_evidence')
      const body = bi01Migration.slice(start, bi01Migration.indexOf('\n$$;', start)).replaceAll('\r\n', '\n')
      // Hash determinístico sobre JSONB ordenado por id, dos dois lados.
      expect(body).toContain("'activity_fingerprint', v_activity_fingerprint")
      expect(body).toContain('order by sl.id asc')
      expect(body).toContain('order by ls.id asc')
      expect(body).toContain("pg_catalog.encode(\n    pg_catalog.sha256(pg_catalog.convert_to(v_activity_payload::text, 'UTF8'))")
      // Operacional: linhas de venda, ajustes NEG-04 (e linhas), recuperações e descartes.
      for (const key of ["'sale_lines'", "'adjustments'", "'charge_recoveries'", "'disposals'", "'net_revenue_amount_cents'", "'profit_impact_cents'"]) {
        expect(body).toContain(key)
      }
      // Legado: id, chave canônica, data/precisão, quantidade e valores com confirmações de zero.
      for (const key of ["'legacy_sales'", "'canonical_origin_key'", "'total_revenue_cents'", "'total_cost_cents'", "'unit_sale_price_zero_confirmed'"]) {
        expect(body).toContain(key)
      }
      // O que a BI-01 NÃO cobre e a prova mensal precisa acrescentar: o vínculo da MIG-03.
      expect(body).not.toContain('opening_overlap_decisions')
    })

    it('a BI-01 não hasheia as entradas do pareamento que a MIG-03 usa, então o combinado é necessário', () => {
      const start = bi01Migration.indexOf('function internal.compute_bi01_period_evidence')
      const body = bi01Migration.slice(start, bi01Migration.indexOf('\n$$;', start)).replaceAll('\r\n', '\n')
      for (const absent of ['normalized_product_name', "'title'", 'charged_amount_cents', "'version'"]) {
        // `charged_amount_cents` aparece só por linha (`sl.`), nunca em `sales`.
        if (absent === 'charged_amount_cents') expect(body).not.toContain('s.charged_amount_cents')
        else expect(body).not.toContain(absent)
      }
      // Entradas lidas pela MIG-03 para classificar pares (revisão 002200).
      for (const used of [
        'normalized_product_name as label',
        'sales.id, sales.delivery_date, sales.revenue, sales.cost, sales.version, titles.entries, sales.adjustments',
        'internal.normalize_migration_text_token(lines.title)',
      ]) {
        expect(mig03ReviewMigration).toContain(used)
      }
    })

    it('registra o risco de estouro: a BI-01 soma em bigint, então a leitura pode falhar e o mês não vale como zero', () => {
      const start = bi01Migration.indexOf('function internal.compute_bi01_period_evidence')
      const body = bi01Migration.slice(start, bi01Migration.indexOf('\n$$;', start)).replaceAll('\r\n', '\n')
      expect(body).toContain('coalesce(sum(sl.net_revenue_amount_cents), 0)::bigint')
      expect(body).toContain('v_sales_net_revenue_cents bigint')
    })

    it('as fontes são append-only: id + conteúdo no hash fecha a detecção, sem coluna updated_at', () => {
      const appendOnly: Array<[string, string]> = [
        [mig02Migration, 'trg_legacy_sales_records_append_only'],
        [neg02Migration, 'trg_sale_lines_append_only'],
        [neg04AdjustmentsMigration, 'trg_sale_adjustments_append_only'],
        [neg04AdjustmentsMigration, 'trg_sale_charge_recoveries_append_only'],
        [neg04DisposalsMigration, 'trg_inventory_item_disposals_append_only'],
        [mig03SchemaMigration, 'trg_opening_overlap_decisions_append_only'],
      ]
      for (const [sql, trigger] of appendOnly) expect(sql).toContain(trigger)
      // `sales` não é append-only, mas o BI-01 não a usa: as colunas monetárias e de competência são imutáveis.
      expect(neg02Migration).toContain('immutable columns on sale')
    })
  })
})
