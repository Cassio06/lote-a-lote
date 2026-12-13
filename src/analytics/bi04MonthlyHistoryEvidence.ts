/**
 * BI-04 · Diagnóstico de integridade da base mensal da abertura (CA-43), somente leitura.
 *
 * Adapta a resposta de `public.query_opening_monthly_history_evidence(p_company_id)` e a transforma em
 * um diagnóstico para o cartão "Consolidado conciliado". Este módulo NÃO libera mês, NÃO promove
 * `snapshotFreshness`, NÃO alimenta `byMonth` e NÃO calcula valor: ele só diz se a base gravada na
 * confirmação segue igual, mudou, está ausente ou não pôde ser lida. Qualquer dúvida degrada para
 * "não verificável"; nunca vira "base íntegra".
 *
 * Forma esperada (migrações `20261212110000`, `20261212130000` e `20261212140000`):
 *   - `opening_unavailable`, `opening_without_monthly_proof`, `attested_rows_digest_mismatch`:
 *     `{ status, companyId }`;
 *   - `live_read_unavailable`: `{ status, companyId, liveSource: { status, reason?, competenceKey? } }`;
 *   - `unchanged` / `changed`: abertura, corte, `attestedSource`/`liveSource` (meses com as impressões
 *     digitais das fontes) e `attestedOverlapMonths`/`liveOverlapMonths` (um item por mês, com
 *     `linkDigest`, `linkCounts`, cobertura e diagnóstico).
 */
import type { PersistedOpeningState } from '../migration/openingTypes'
import { compareCompetenceMonthKeys, parseCompetenceMonthKey } from './domain'
import type { Bi04SourceInput, Bi04SourceUnavailableReason } from './bi04Types'
import type { CompetenceMonthKey } from './types'

export const BI04_MONTHLY_HISTORY_EVIDENCE_RPC = 'query_opening_monthly_history_evidence' as const
export const BI04_MONTHLY_HISTORY_INTEGRITY_CONTRACT_VERSION = 'bi04-monthly-history-integrity.v1' as const

const SOURCE_CONTRACT_VERSION = 'bi04-monthly-review-inputs.v1'
const OVERLAP_CONTRACT_VERSION = 'bi04-monthly-overlap-evidence.v1'
const MAX_MONTHS = 120
const SHA256_HEX = /^[0-9a-f]{64}$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

// -----------------------------------------------------------------------------
// Leitura validada da RPC
// -----------------------------------------------------------------------------

export interface Bi04MonthlyHistorySourceFingerprint {
  readonly activityFactCount: number
  readonly activityFingerprint: string
  readonly pairingInputsFingerprint: string
  readonly combinedFingerprint: string
}

export interface Bi04MonthlyHistorySourceMonth {
  readonly competenceKey: CompetenceMonthKey
  readonly operational: Bi04MonthlyHistorySourceFingerprint
  readonly legacy: Bi04MonthlyHistorySourceFingerprint
}

export interface Bi04MonthlyHistoryLinkCounts {
  readonly linked: number
  readonly pendingValueDecision: number
  readonly distinct: number
  readonly unreconciled: number
  readonly verifiedNoCandidate: number
  readonly notReviewed: number
  readonly linkedCrossMonth: number
}

export interface Bi04MonthlyHistoryOverlapMonth {
  readonly competenceKey: CompetenceMonthKey
  readonly companyId: string
  readonly openingId: string
  readonly legacyRecordCount: number
  readonly linkDigest: string
  readonly linkCounts: Bi04MonthlyHistoryLinkCounts
  readonly coverage: { readonly legacy: string | null; readonly operational: string | null }
  readonly diagnostics: {
    readonly reviewSourceWellFormed: boolean
    readonly multiPairPocketCount: number
    readonly recordsAfterConfirmationCount: number
    readonly structuralAmbiguityCount: number
  }
}

export interface Bi04MonthlyHistorySide {
  readonly companyId: string
  readonly referenceDate: string
  readonly windowFromMonth: CompetenceMonthKey
  readonly sourceMonthsDigest: string
  readonly rowsBeforeWindow: { readonly operational: number; readonly legacy: number }
  readonly months: readonly Bi04MonthlyHistorySourceMonth[]
  readonly overlaps: readonly Bi04MonthlyHistoryOverlapMonth[]
}

export type Bi04MonthlyHistoryEvidenceRead =
  | {
      readonly status: 'opening_unavailable' | 'opening_without_monthly_proof' | 'attested_rows_digest_mismatch'
      readonly companyId: string
    }
  | {
      readonly status: 'live_read_unavailable'
      readonly companyId: string
      readonly liveStatus: string | null
      readonly liveReason: string | null
      readonly liveCompetenceKey: CompetenceMonthKey | null
    }
  | {
      readonly status: 'unchanged' | 'changed'
      readonly companyId: string
      readonly openingId: string
      readonly referenceDate: string
      readonly boundReviewVersion: string
      readonly attested: Bi04MonthlyHistorySide
      readonly live: Bi04MonthlyHistorySide
    }

// -----------------------------------------------------------------------------
// Parsing estrito
// -----------------------------------------------------------------------------

type Raw = Record<string, unknown>

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 && value === value.trim() ? value : null
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function hex(value: unknown): string | null {
  return typeof value === 'string' && SHA256_HEX.test(value) ? value : null
}

function isoDate(value: unknown): string | null {
  const candidate = text(value)
  if (!candidate || !ISO_DATE.test(candidate)) return null
  const parsed = new Date(`${candidate}T00:00:00Z`)
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== candidate ? null : candidate
}

function monthKey(value: unknown): CompetenceMonthKey | null {
  if (typeof value !== 'string') return null
  try {
    const parsed = parseCompetenceMonthKey(value)
    return parsed.competenceKey === value && parsed.competenceYear >= 1970 && parsed.competenceYear <= 2100
      ? parsed.competenceKey
      : null
  } catch {
    return null
  }
}

function monthIndex(key: CompetenceMonthKey): number {
  const parsed = parseCompetenceMonthKey(key)
  return parsed.competenceYear * 12 + (parsed.competenceMonth - 1)
}

function parseFingerprint(raw: unknown): Bi04MonthlyHistorySourceFingerprint | null {
  if (!isRecord(raw)) return null
  const activityFactCount = count(raw.activityFactCount)
  const activityFingerprint = hex(raw.activityFingerprint)
  const pairingInputsFingerprint = hex(raw.pairingInputsFingerprint)
  const combinedFingerprint = hex(raw.combinedFingerprint)
  if (activityFactCount === null || !activityFingerprint || !pairingInputsFingerprint || !combinedFingerprint) {
    return null
  }
  return { activityFactCount, activityFingerprint, pairingInputsFingerprint, combinedFingerprint }
}

function parseSourceMonths(raw: unknown, windowFromMonth: CompetenceMonthKey): readonly Bi04MonthlyHistorySourceMonth[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_MONTHS) return null
  const months: Bi04MonthlyHistorySourceMonth[] = []
  for (const [index, item] of raw.entries()) {
    if (!isRecord(item)) return null
    const competenceKey = monthKey(item.competenceKey)
    const operational = parseFingerprint(item.operational)
    const legacy = parseFingerprint(item.legacy)
    if (!competenceKey || !operational || !legacy) return null
    // Janela contínua, em ordem, começando no primeiro mês declarado.
    const previous = months[index - 1]
    if (previous ? monthIndex(competenceKey) !== monthIndex(previous.competenceKey) + 1 : competenceKey !== windowFromMonth) {
      return null
    }
    months.push({ competenceKey, operational, legacy })
  }
  return months
}

function parseLinkCounts(raw: unknown): Bi04MonthlyHistoryLinkCounts | null {
  if (!isRecord(raw)) return null
  const linked = count(raw.linked)
  const pendingValueDecision = count(raw.pendingValueDecision)
  const distinct = count(raw.distinct)
  const unreconciled = count(raw.unreconciled)
  const verifiedNoCandidate = count(raw.verifiedNoCandidate)
  const notReviewed = count(raw.notReviewed)
  const linkedCrossMonth = count(raw.linkedCrossMonth)
  if (
    linked === null ||
    pendingValueDecision === null ||
    distinct === null ||
    unreconciled === null ||
    verifiedNoCandidate === null ||
    notReviewed === null ||
    linkedCrossMonth === null
  ) {
    return null
  }
  return { linked, pendingValueDecision, distinct, unreconciled, verifiedNoCandidate, notReviewed, linkedCrossMonth }
}

function parseOverlapMonths(
  raw: unknown,
  sourceMonths: readonly Bi04MonthlyHistorySourceMonth[],
): readonly Bi04MonthlyHistoryOverlapMonth[] | null {
  if (!Array.isArray(raw) || raw.length !== sourceMonths.length) return null
  const overlaps: Bi04MonthlyHistoryOverlapMonth[] = []
  for (const [index, item] of raw.entries()) {
    if (!isRecord(item) || !isRecord(item.evidence)) return null
    const competenceKey = monthKey(item.competenceKey)
    if (!competenceKey || competenceKey !== sourceMonths[index]?.competenceKey) return null
    const evidence = item.evidence
    const parsedKey = parseCompetenceMonthKey(competenceKey)
    const companyId = text(evidence.companyId)
    const openingId = text(evidence.openingId)
    const legacyRecordCount = count(evidence.legacyRecordCount)
    const linkDigest = hex(evidence.linkDigest)
    const linkCounts = parseLinkCounts(evidence.linkCounts)
    if (
      evidence.contractVersion !== OVERLAP_CONTRACT_VERSION ||
      !companyId ||
      !openingId ||
      evidence.competenceYear !== parsedKey.competenceYear ||
      evidence.competenceMonth !== parsedKey.competenceMonth ||
      legacyRecordCount === null ||
      !linkDigest ||
      !linkCounts
    ) {
      return null
    }
    // Cada registro legado cai em exatamente um resultado.
    const outcomes =
      linkCounts.linked +
      linkCounts.pendingValueDecision +
      linkCounts.distinct +
      linkCounts.unreconciled +
      linkCounts.verifiedNoCandidate +
      linkCounts.notReviewed
    if (outcomes !== legacyRecordCount) return null
    if (!isRecord(evidence.coverage) || !isRecord(evidence.diagnostics)) return null
    const coverageLegacy = evidence.coverage.legacy
    const coverageOperational = evidence.coverage.operational
    if (
      (coverageLegacy !== null && typeof coverageLegacy !== 'string') ||
      (coverageOperational !== null && typeof coverageOperational !== 'string')
    ) {
      return null
    }
    const multiPairPocketCount = count(evidence.diagnostics.multiPairPocketCount)
    const recordsAfterConfirmationCount = count(evidence.diagnostics.recordsAfterConfirmationCount)
    const structuralAmbiguityCount = count(evidence.diagnostics.structuralAmbiguityCount)
    if (
      typeof evidence.diagnostics.reviewSourceWellFormed !== 'boolean' ||
      multiPairPocketCount === null ||
      recordsAfterConfirmationCount === null ||
      structuralAmbiguityCount === null
    ) {
      return null
    }
    overlaps.push({
      competenceKey,
      companyId,
      openingId,
      legacyRecordCount,
      linkDigest,
      linkCounts,
      coverage: { legacy: coverageLegacy ?? null, operational: coverageOperational ?? null },
      diagnostics: {
        reviewSourceWellFormed: evidence.diagnostics.reviewSourceWellFormed,
        multiPairPocketCount,
        recordsAfterConfirmationCount,
        structuralAmbiguityCount,
      },
    })
  }
  return overlaps
}

function parseSide(source: unknown, overlaps: unknown): Bi04MonthlyHistorySide | null {
  if (!isRecord(source)) return null
  const companyId = text(source.companyId)
  const referenceDate = isoDate(source.referenceDate)
  const windowFromMonth = monthKey(source.windowFromMonth)
  const sourceMonthsDigest = hex(source.sourceMonthsDigest)
  if (
    source.status !== 'available' ||
    source.contractVersion !== SOURCE_CONTRACT_VERSION ||
    source.cutoffSemantics !== 'end_of_day_inclusive' ||
    !companyId ||
    !referenceDate ||
    !windowFromMonth ||
    !sourceMonthsDigest ||
    !isRecord(source.rowsBeforeWindow)
  ) {
    return null
  }
  const operationalBefore = count(source.rowsBeforeWindow.operational)
  const legacyBefore = count(source.rowsBeforeWindow.legacy)
  if (operationalBefore === null || legacyBefore === null) return null
  const months = parseSourceMonths(source.months, windowFromMonth)
  if (!months) return null
  const overlapMonths = parseOverlapMonths(overlaps, months)
  if (!overlapMonths) return null
  return {
    companyId,
    referenceDate,
    windowFromMonth,
    sourceMonthsDigest,
    rowsBeforeWindow: { operational: operationalBefore, legacy: legacyBefore },
    months,
    overlaps: overlapMonths,
  }
}

/** `null` para qualquer resposta que não tenha exatamente a forma e a coerência esperadas. */
export function parseOpeningMonthlyHistoryEvidence(raw: unknown): Bi04MonthlyHistoryEvidenceRead | null {
  if (!isRecord(raw)) return null
  const companyId = text(raw.companyId)
  if (!companyId) return null

  switch (raw.status) {
    case 'opening_unavailable':
    case 'opening_without_monthly_proof':
    case 'attested_rows_digest_mismatch':
      return { status: raw.status, companyId }
    case 'live_read_unavailable': {
      if (!isRecord(raw.liveSource)) return null
      const liveStatus = typeof raw.liveSource.status === 'string' ? raw.liveSource.status : null
      const liveReason = typeof raw.liveSource.reason === 'string' ? raw.liveSource.reason : null
      const liveCompetenceKey = monthKey(raw.liveSource.competenceKey)
      return { status: raw.status, companyId, liveStatus, liveReason, liveCompetenceKey }
    }
    case 'unchanged':
    case 'changed': {
      const openingId = text(raw.openingId)
      const referenceDate = isoDate(raw.referenceDate)
      const boundReviewVersion = text(raw.boundReviewVersion)
      if (!openingId || !referenceDate || !boundReviewVersion || raw.singleSnapshotGuaranteed !== true) return null
      const attested = parseSide(raw.attestedSource, raw.attestedOverlapMonths)
      const live = parseSide(raw.liveSource, raw.liveOverlapMonths)
      if (!attested || !live) return null
      return { status: raw.status, companyId, openingId, referenceDate, boundReviewVersion, attested, live }
    }
    default:
      return null
  }
}

// -----------------------------------------------------------------------------
// Diagnóstico para o Painel
// -----------------------------------------------------------------------------

export type Bi04MonthlyHistoryIntegrityStatus =
  | 'proof_unchanged'
  | 'proof_changed'
  | 'no_proof'
  | 'opening_unavailable'
  | 'digest_mismatch'
  | 'live_read_unavailable'
  | 'read_unavailable'

export type Bi04MonthlyHistoryChange =
  | 'operational_changed'
  | 'legacy_changed'
  | 'links_changed'
  | 'month_added'
  | 'month_missing'

export type Bi04MonthlyHistoryLinkNote =
  | 'pending_links'
  | 'ambiguous_review'
  | 'coverage_incomplete'
  | 'cross_month_links'

export type Bi04MonthlyHistoryUnreadableReason = Bi04SourceUnavailableReason | 'inconsistent_response'

export interface Bi04MonthlyHistoryMonthDiagnostic {
  readonly competenceKey: CompetenceMonthKey
  /** O que mudou desde a confirmação neste mês; vazio quando nada mudou. */
  readonly changes: readonly Bi04MonthlyHistoryChange[]
  /** Pendências de vínculo gravadas na confirmação (ou lidas agora, se o mês é novo). */
  readonly linkNotes: readonly Bi04MonthlyHistoryLinkNote[]
  /** Registros legados do mês sem vínculo resolvido: valor pendente, não conciliado ou não revisado. */
  readonly unresolvedLegacyCount: number
}

export interface Bi04MonthlyHistoryIntegrity {
  readonly contractVersion: typeof BI04_MONTHLY_HISTORY_INTEGRITY_CONTRACT_VERSION
  readonly status: Bi04MonthlyHistoryIntegrityStatus
  /** Invariantes: este diagnóstico nunca libera mês nem altera total. */
  readonly releasesMonths: false
  readonly affectsTotals: false
  readonly windowFromMonth: CompetenceMonthKey | null
  readonly attestedMonthCount: number | null
  readonly liveMonthCount: number | null
  readonly rowsBeforeWindowChanged: boolean
  /** Só os meses com mudança ou com pendência de vínculo, em ordem de competência. */
  readonly months: readonly Bi04MonthlyHistoryMonthDiagnostic[]
  readonly liveRead: {
    readonly status: string | null
    readonly reason: string | null
    readonly competenceKey: CompetenceMonthKey | null
  } | null
  readonly unreadableReason: Bi04MonthlyHistoryUnreadableReason | null
}

function integrity(
  status: Bi04MonthlyHistoryIntegrityStatus,
  overrides: Partial<Omit<Bi04MonthlyHistoryIntegrity, 'contractVersion' | 'status' | 'releasesMonths' | 'affectsTotals'>> = {},
): Bi04MonthlyHistoryIntegrity {
  return {
    contractVersion: BI04_MONTHLY_HISTORY_INTEGRITY_CONTRACT_VERSION,
    status,
    releasesMonths: false,
    affectsTotals: false,
    windowFromMonth: null,
    attestedMonthCount: null,
    liveMonthCount: null,
    rowsBeforeWindowChanged: false,
    months: [],
    liveRead: null,
    unreadableReason: null,
    ...overrides,
  }
}

function unreadable(reason: Bi04MonthlyHistoryUnreadableReason): Bi04MonthlyHistoryIntegrity {
  return integrity('read_unavailable', { unreadableReason: reason })
}

function linkNotesOf(overlap: Bi04MonthlyHistoryOverlapMonth): readonly Bi04MonthlyHistoryLinkNote[] {
  const notes: Bi04MonthlyHistoryLinkNote[] = []
  const { linkCounts, diagnostics, coverage } = overlap
  if (linkCounts.pendingValueDecision + linkCounts.unreconciled + linkCounts.notReviewed > 0) notes.push('pending_links')
  if (!diagnostics.reviewSourceWellFormed || diagnostics.structuralAmbiguityCount > 0) notes.push('ambiguous_review')
  if (overlap.legacyRecordCount > 0 && (coverage.legacy !== 'complete' || coverage.operational !== 'complete')) {
    notes.push('coverage_incomplete')
  }
  if (linkCounts.linkedCrossMonth > 0) notes.push('cross_month_links')
  return notes
}

function unresolvedOf(overlap: Bi04MonthlyHistoryOverlapMonth): number {
  const { linkCounts } = overlap
  return linkCounts.pendingValueDecision + linkCounts.unreconciled + linkCounts.notReviewed
}

function overlapSignature(overlap: Bi04MonthlyHistoryOverlapMonth): string {
  return JSON.stringify([
    overlap.legacyRecordCount,
    overlap.linkDigest,
    Object.entries(overlap.linkCounts),
    Object.entries(overlap.coverage),
    Object.entries(overlap.diagnostics),
  ])
}

/**
 * Compara a base gravada com a leitura atual, mês a mês. A associação à empresa, à abertura, ao corte
 * e à revisão é conferida aqui; resposta de outra empresa ou incoerente degrada, nunca vira diagnóstico.
 */
export function evaluateBi04MonthlyHistoryIntegrity(params: {
  readonly companyId: string
  readonly persistedOpening: PersistedOpeningState
  readonly evidence: Bi04SourceInput<Bi04MonthlyHistoryEvidenceRead>
}): Bi04MonthlyHistoryIntegrity {
  const { companyId, persistedOpening, evidence } = params
  if (evidence.status !== 'loaded') return unreadable(evidence.reason)
  const read = evidence.data
  if (read.companyId !== companyId) return unreadable('scope_mismatch')

  switch (read.status) {
    case 'opening_without_monthly_proof':
      return integrity('no_proof')
    case 'opening_unavailable':
      return integrity('opening_unavailable')
    case 'attested_rows_digest_mismatch':
      return integrity('digest_mismatch')
    case 'live_read_unavailable':
      return integrity('live_read_unavailable', {
        liveRead: { status: read.liveStatus, reason: read.liveReason, competenceKey: read.liveCompetenceKey },
      })
    default:
      break
  }

  const { attested, live } = read
  if (
    read.openingId !== persistedOpening.openingId ||
    read.referenceDate !== persistedOpening.referenceDate ||
    read.boundReviewVersion !== persistedOpening.reviewVersion ||
    attested.companyId !== companyId ||
    live.companyId !== companyId ||
    attested.referenceDate !== read.referenceDate ||
    live.referenceDate !== read.referenceDate ||
    [...attested.overlaps, ...live.overlaps].some(
      (overlap) => overlap.companyId !== companyId || overlap.openingId !== read.openingId,
    )
  ) {
    return unreadable('scope_mismatch')
  }

  const liveByKey = new Map(live.months.map((month) => [month.competenceKey, month]))
  const liveOverlapByKey = new Map(live.overlaps.map((overlap) => [overlap.competenceKey, overlap]))
  const attestedByKey = new Set(attested.months.map((month) => month.competenceKey))
  const months: Bi04MonthlyHistoryMonthDiagnostic[] = []

  for (const [index, month] of attested.months.entries()) {
    const overlap = attested.overlaps[index]
    if (!overlap) return unreadable('inconsistent_response')
    const liveMonth = liveByKey.get(month.competenceKey)
    const liveOverlap = liveOverlapByKey.get(month.competenceKey)
    const changes: Bi04MonthlyHistoryChange[] = []
    if (!liveMonth || !liveOverlap) {
      changes.push('month_missing')
    } else {
      if (month.operational.combinedFingerprint !== liveMonth.operational.combinedFingerprint) changes.push('operational_changed')
      if (month.legacy.combinedFingerprint !== liveMonth.legacy.combinedFingerprint) changes.push('legacy_changed')
      if (overlapSignature(overlap) !== overlapSignature(liveOverlap)) changes.push('links_changed')
    }
    const linkNotes = linkNotesOf(overlap)
    if (changes.length > 0 || linkNotes.length > 0) {
      months.push({ competenceKey: month.competenceKey, changes, linkNotes, unresolvedLegacyCount: unresolvedOf(overlap) })
    }
  }
  for (const [index, month] of live.months.entries()) {
    if (attestedByKey.has(month.competenceKey)) continue
    const overlap = live.overlaps[index]
    if (!overlap) return unreadable('inconsistent_response')
    months.push({
      competenceKey: month.competenceKey,
      changes: ['month_added'],
      linkNotes: linkNotesOf(overlap),
      unresolvedLegacyCount: unresolvedOf(overlap),
    })
  }
  months.sort((a, b) => compareCompetenceMonthKeys(a.competenceKey, b.competenceKey))

  const rowsBeforeWindowChanged =
    attested.rowsBeforeWindow.operational !== live.rowsBeforeWindow.operational ||
    attested.rowsBeforeWindow.legacy !== live.rowsBeforeWindow.legacy ||
    attested.windowFromMonth !== live.windowFromMonth

  // A resposta precisa ser coerente com o que o servidor afirmou: `unchanged` sem nenhuma diferença,
  // `changed` com pelo menos uma.
  const anyDifference =
    attested.sourceMonthsDigest !== live.sourceMonthsDigest ||
    rowsBeforeWindowChanged ||
    months.some((month) => month.changes.length > 0)
  if ((read.status === 'unchanged') === anyDifference) return unreadable('inconsistent_response')

  return integrity(read.status === 'unchanged' ? 'proof_unchanged' : 'proof_changed', {
    windowFromMonth: attested.windowFromMonth,
    attestedMonthCount: attested.months.length,
    liveMonthCount: live.months.length,
    rowsBeforeWindowChanged,
    months,
  })
}
