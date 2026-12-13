import { describe, expect, it } from 'vitest'

import type { PersistedOpeningState } from '../migration/openingTypes'
import {
  evaluateBi04MonthlyHistoryIntegrity,
  parseOpeningMonthlyHistoryEvidence,
  type Bi04MonthlyHistoryEvidenceRead,
} from './bi04MonthlyHistoryEvidence'
import { rawEvidence, type RawEvidenceScope, type RawMonthSpec } from './bi04MonthlyHistoryTestFixtures'

const SCOPE: RawEvidenceScope = {
  companyId: 'empresa-a',
  openingId: 'abertura-1',
  referenceDate: '2026-04-15',
  boundReviewVersion: `${'a'.repeat(64)}.${'b'.repeat(64)}`,
}
const OPENING = {
  openingId: SCOPE.openingId,
  referenceDate: SCOPE.referenceDate,
  reviewVersion: SCOPE.boundReviewVersion,
} as PersistedOpeningState

const MONTHS: readonly RawMonthSpec[] = [
  { key: '2026-02', seed: 1 },
  { key: '2026-03', seed: 2 },
]

function read(raw: unknown): Bi04MonthlyHistoryEvidenceRead {
  const parsed = parseOpeningMonthlyHistoryEvidence(raw)
  if (!parsed) throw new Error('fixture inválida')
  return parsed
}

function evaluate(raw: unknown, companyId = SCOPE.companyId) {
  return evaluateBi04MonthlyHistoryIntegrity({
    companyId,
    persistedOpening: OPENING,
    evidence: { status: 'loaded', data: read(raw) },
  })
}

type Mutable = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

function mutated(change: (raw: Mutable) => void) {
  const raw = structuredClone(rawEvidence('unchanged', SCOPE, { attested: MONTHS })) as Mutable
  change(raw)
  return raw
}

describe('BI-04 · prova mensal da abertura · leitura estrita da RPC', () => {
  it('aceita os quatro estados sem conteúdo mensal', () => {
    for (const status of ['opening_unavailable', 'opening_without_monthly_proof', 'attested_rows_digest_mismatch'] as const) {
      expect(parseOpeningMonthlyHistoryEvidence({ status, companyId: 'empresa-a' })).toEqual({ status, companyId: 'empresa-a' })
    }
    expect(
      parseOpeningMonthlyHistoryEvidence({
        status: 'live_read_unavailable',
        companyId: 'empresa-a',
        liveSource: { status: 'unavailable', reason: 'month_unreadable', competenceKey: '2026-03' },
      }),
    ).toEqual({
      status: 'live_read_unavailable',
      companyId: 'empresa-a',
      liveStatus: 'unavailable',
      liveReason: 'month_unreadable',
      liveCompetenceKey: '2026-03',
    })
  })

  it('aceita unchanged e changed válidos e preserva a janela, os meses e os vínculos', () => {
    const parsed = read(rawEvidence('unchanged', SCOPE, { attested: MONTHS }))
    if (parsed.status !== 'unchanged') throw new Error('status')
    expect(parsed.openingId).toBe('abertura-1')
    expect(parsed.attested.windowFromMonth).toBe('2026-02')
    expect(parsed.attested.months.map((month) => month.competenceKey)).toEqual(['2026-02', '2026-03'])
    expect(parsed.live.overlaps[1]?.linkCounts.verifiedNoCandidate).toBe(1)
  })

  it.each<[string, (raw: Mutable) => void]>([
    ['status desconhecido', (raw) => { raw.status = 'verified' }],
    ['sem empresa', (raw) => { delete raw.companyId }],
    ['snapshot único não garantido', (raw) => { raw.singleSnapshotGuaranteed = false }],
    ['corte inválido', (raw) => { raw.referenceDate = '2026-02-31' }],
    ['fonte gravada sem disponibilidade', (raw) => { raw.attestedSource.status = 'empty' }],
    ['contrato da fonte diferente', (raw) => { raw.liveSource.contractVersion = 'outro' }],
    ['digest não hexadecimal', (raw) => { raw.attestedSource.sourceMonthsDigest = 'XYZ' }],
    ['digest em maiúsculas', (raw) => { raw.liveSource.sourceMonthsDigest = 'A'.repeat(64) }],
    ['sem meses', (raw) => { raw.attestedSource.months = []; raw.attestedOverlapMonths = [] }],
    ['mês com formato errado', (raw) => { raw.attestedSource.months[1].competenceKey = '2026-3' }],
    ['janela com buraco', (raw) => { raw.liveSource.months[1].competenceKey = '2026-04'; raw.liveOverlapMonths[1].competenceKey = '2026-04' }],
    ['primeiro mês diferente da janela', (raw) => { raw.attestedSource.windowFromMonth = '2026-01' }],
    ['impressão digital malformada', (raw) => { raw.attestedSource.months[0].operational.combinedFingerprint = '1' }],
    ['contagem de fatos negativa', (raw) => { raw.attestedSource.months[0].legacy.activityFactCount = -1 }],
    ['linhas anteriores à janela em texto', (raw) => { raw.attestedSource.rowsBeforeWindow.legacy = '0' }],
    ['vetor de vínculos mais curto', (raw) => { raw.attestedOverlapMonths.pop() }],
    ['vínculo de outro mês', (raw) => { raw.liveOverlapMonths[0].competenceKey = '2026-03' }],
    ['ano do vínculo não bate', (raw) => { raw.attestedOverlapMonths[0].evidence.competenceYear = 2025 }],
    ['contrato de vínculo diferente', (raw) => { raw.attestedOverlapMonths[0].evidence.contractVersion = 'v0' }],
    ['contagens que não fecham', (raw) => { raw.attestedOverlapMonths[0].evidence.legacyRecordCount = 5 }],
    ['contagem fracionária', (raw) => { raw.attestedOverlapMonths[0].evidence.linkCounts.linked = 0.5 }],
    ['diagnóstico sem booleano', (raw) => { raw.attestedOverlapMonths[0].evidence.diagnostics.reviewSourceWellFormed = 'sim' }],
    ['cobertura inválida', (raw) => { raw.attestedOverlapMonths[0].evidence.coverage.legacy = 1 }],
  ])('recusa %s', (_label, change) => {
    expect(parseOpeningMonthlyHistoryEvidence(mutated(change))).toBeNull()
  })

  it('recusa mais de 120 meses e respostas que não são objeto', () => {
    const many: RawMonthSpec[] = Array.from({ length: 121 }, (_, index) => ({
      key: `${2010 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`,
      seed: index + 1,
    }))
    expect(parseOpeningMonthlyHistoryEvidence(rawEvidence('unchanged', SCOPE, { attested: many }))).toBeNull()
    for (const raw of [null, undefined, 'unchanged', 7, [], [{ status: 'unchanged' }]]) {
      expect(parseOpeningMonthlyHistoryEvidence(raw)).toBeNull()
    }
  })
})

describe('BI-04 · prova mensal da abertura · diagnóstico de integridade', () => {
  it('unchanged: base confere, informa janela e total de meses e nunca libera mês nem mexe em total', () => {
    const result = evaluate(rawEvidence('unchanged', SCOPE, { attested: MONTHS }))
    expect(result).toMatchObject({
      status: 'proof_unchanged',
      windowFromMonth: '2026-02',
      attestedMonthCount: 2,
      liveMonthCount: 2,
      rowsBeforeWindowChanged: false,
      months: [],
      releasesMonths: false,
      affectsTotals: false,
    })
  })

  it('mês com vínculo pendente aparece com o motivo, mesmo com a base inalterada', () => {
    const attested: RawMonthSpec[] = [
      { key: '2026-02', seed: 1, linkCounts: { pendingValueDecision: 1, notReviewed: 2, verifiedNoCandidate: 1 } },
      { key: '2026-03', seed: 2, linkCounts: { unreconciled: 1 }, diagnostics: { structuralAmbiguityCount: 1 } },
      { key: '2026-04', seed: 3, linkCounts: { linked: 1, linkedCrossMonth: 1 }, coverage: { legacy: 'partial_bounded', operational: 'complete' } },
      { key: '2026-05', seed: 4 },
    ]
    const result = evaluate(rawEvidence('unchanged', SCOPE, { attested }))
    expect(result.status).toBe('proof_unchanged')
    expect(result.months).toEqual([
      { competenceKey: '2026-02', changes: [], linkNotes: ['pending_links'], unresolvedLegacyCount: 3 },
      { competenceKey: '2026-03', changes: [], linkNotes: ['pending_links', 'ambiguous_review'], unresolvedLegacyCount: 1 },
      { competenceKey: '2026-04', changes: [], linkNotes: ['coverage_incomplete', 'cross_month_links'], unresolvedLegacyCount: 0 },
    ])
  })

  it('changed: aponta o mês e a razão derivável (aplicativo, legado, vínculos)', () => {
    const attested: RawMonthSpec[] = [
      { key: '2026-02', seed: 1 },
      { key: '2026-03', seed: 2 },
      { key: '2026-04', seed: 3 },
    ]
    const live: RawMonthSpec[] = [
      { key: '2026-02', seed: 1 },
      { key: '2026-03', seed: 12, linkSeed: 2 },
      { key: '2026-04', seed: 3, linkSeed: 99 },
    ]
    const raw = rawEvidence('changed', SCOPE, { attested, live, liveDigestSeed: 7 }) as Mutable
    // Mês 03: só a fonte legada muda; mês 04: só o vínculo muda.
    raw.liveSource.months[1].operational = raw.attestedSource.months[1].operational
    const result = evaluate(raw)
    expect(result.status).toBe('proof_changed')
    expect(result.months.map((month) => [month.competenceKey, month.changes])).toEqual([
      ['2026-03', ['legacy_changed']],
      ['2026-04', ['links_changed']],
    ])
  })

  it('changed: mês novo e mês ausente na leitura atual, com a janela alterada', () => {
    const live: RawMonthSpec[] = [
      { key: '2026-03', seed: 2 },
      { key: '2026-04', seed: 3, linkCounts: { unreconciled: 1 } },
    ]
    const result = evaluate(rawEvidence('changed', SCOPE, { attested: MONTHS, live, liveDigestSeed: 5 }))
    expect(result).toMatchObject({ status: 'proof_changed', rowsBeforeWindowChanged: true, attestedMonthCount: 2, liveMonthCount: 2 })
    expect(result.months).toEqual([
      { competenceKey: '2026-02', changes: ['month_missing'], linkNotes: [], unresolvedLegacyCount: 0 },
      { competenceKey: '2026-04', changes: ['month_added'], linkNotes: ['pending_links'], unresolvedLegacyCount: 1 },
    ])
  })

  it('changed por linhas anteriores à janela, sem mês isolado', () => {
    const raw = rawEvidence('changed', SCOPE, { attested: MONTHS, liveDigestSeed: 9, liveRowsBeforeWindow: { operational: 0, legacy: 2 } })
    const result = evaluate(raw)
    expect(result).toMatchObject({ status: 'proof_changed', rowsBeforeWindowChanged: true, months: [] })
  })

  it('resposta incoerente com o status afirmado degrada em vez de confirmar', () => {
    const live: RawMonthSpec[] = [{ key: '2026-02', seed: 1 }, { key: '2026-03', seed: 22 }]
    expect(evaluate(rawEvidence('unchanged', SCOPE, { attested: MONTHS, live }))).toMatchObject({
      status: 'read_unavailable',
      unreadableReason: 'inconsistent_response',
    })
    expect(evaluate(rawEvidence('changed', SCOPE, { attested: MONTHS }))).toMatchObject({
      status: 'read_unavailable',
      unreadableReason: 'inconsistent_response',
    })
  })

  it.each<[string, (raw: Mutable) => void]>([
    ['abertura diferente da persistida', (raw) => { raw.openingId = 'abertura-2' }],
    ['corte diferente do persistido', (raw) => { raw.referenceDate = '2026-04-16'; raw.attestedSource.referenceDate = '2026-04-16'; raw.liveSource.referenceDate = '2026-04-16' }],
    ['revisão diferente da persistida', (raw) => { raw.boundReviewVersion = `${'c'.repeat(64)}.${'d'.repeat(64)}` }],
    ['fonte gravada de outra empresa', (raw) => { raw.attestedSource.companyId = 'empresa-b' }],
    ['fonte viva de outra empresa', (raw) => { raw.liveSource.companyId = 'empresa-b' }],
    ['corte da fonte viva diferente', (raw) => { raw.liveSource.referenceDate = '2026-04-14' }],
    ['vínculo de outra abertura', (raw) => { raw.attestedOverlapMonths[0].evidence.openingId = 'abertura-x' }],
    ['vínculo vivo de outra empresa', (raw) => { raw.liveOverlapMonths[1].evidence.companyId = 'empresa-b' }],
  ])('resposta alheia: %s degrada como escopo divergente', (_label, change) => {
    expect(evaluate(mutated(change))).toMatchObject({ status: 'read_unavailable', unreadableReason: 'scope_mismatch' })
  })

  it('resposta de outra empresa degrada, inclusive nos estados simples', () => {
    expect(evaluate({ status: 'opening_without_monthly_proof', companyId: 'empresa-b' })).toMatchObject({
      status: 'read_unavailable',
      unreadableReason: 'scope_mismatch',
    })
    expect(evaluate(rawEvidence('unchanged', { ...SCOPE, companyId: 'empresa-b' }, { attested: MONTHS }))).toMatchObject({
      status: 'read_unavailable',
      unreadableReason: 'scope_mismatch',
    })
  })

  it('estados simples: ausência de prova, abertura indisponível, resumo divergente e leitura viva', () => {
    expect(evaluate({ status: 'opening_without_monthly_proof', companyId: 'empresa-a' }).status).toBe('no_proof')
    expect(evaluate({ status: 'opening_unavailable', companyId: 'empresa-a' }).status).toBe('opening_unavailable')
    expect(evaluate({ status: 'attested_rows_digest_mismatch', companyId: 'empresa-a' }).status).toBe('digest_mismatch')
    const live = evaluate({
      status: 'live_read_unavailable',
      companyId: 'empresa-a',
      liveSource: { status: 'unavailable', reason: 'rows_before_attested_window', rowsBeforeWindow: { operational: 0, legacy: 3 } },
    })
    expect(live).toMatchObject({
      status: 'live_read_unavailable',
      liveRead: { status: 'unavailable', reason: 'rows_before_attested_window', competenceKey: null },
      months: [],
      releasesMonths: false,
      affectsTotals: false,
    })
  })

  it('leitura que falhou degrada com o motivo da fonte, sem confirmar nada', () => {
    for (const reason of ['read_failed', 'permission_denied', 'scope_mismatch'] as const) {
      expect(
        evaluateBi04MonthlyHistoryIntegrity({
          companyId: SCOPE.companyId,
          persistedOpening: OPENING,
          evidence: { status: 'unavailable', reason },
        }),
      ).toMatchObject({ status: 'read_unavailable', unreadableReason: reason, months: [], releasesMonths: false })
    }
  })
})
