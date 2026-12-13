/**
 * Fixtures sintéticas da resposta crua de `query_opening_monthly_history_evidence`. Só para testes:
 * nenhum dado real, e cada impressão digital é derivada de uma semente numérica.
 */

export interface RawEvidenceScope {
  readonly companyId: string
  readonly openingId: string
  readonly referenceDate: string
  readonly boundReviewVersion: string
}

export interface RawMonthSpec {
  readonly key: string
  /** Semente das impressões digitais: mudar a semente muda o conteúdo do mês. */
  readonly seed?: number
  readonly linkSeed?: number
  readonly linkCounts?: Partial<Record<
    'linked' | 'pendingValueDecision' | 'distinct' | 'unreconciled' | 'verifiedNoCandidate' | 'notReviewed' | 'linkedCrossMonth',
    number
  >>
  readonly coverage?: { readonly legacy: string | null; readonly operational: string | null }
  readonly diagnostics?: Partial<{
    reviewSourceWellFormed: boolean
    multiPairPocketCount: number
    recordsAfterConfirmationCount: number
    structuralAmbiguityCount: number
  }>
}

export const hexOf = (n: number): string => n.toString(16).padStart(64, '0')

function rawFingerprint(seed: number) {
  return {
    activityFactCount: seed % 5,
    activityFingerprint: hexOf(seed * 10 + 1),
    pairingInputsFingerprint: hexOf(seed * 10 + 2),
    combinedFingerprint: hexOf(seed * 10 + 3),
  }
}

export function rawSourceMonth(spec: RawMonthSpec) {
  const seed = spec.seed ?? 1
  return { competenceKey: spec.key, operational: rawFingerprint(seed), legacy: rawFingerprint(seed + 100) }
}

export function rawOverlapMonth(scope: RawEvidenceScope, spec: RawMonthSpec) {
  const [year, month] = spec.key.split('-').map(Number)
  const counts = {
    linked: 0,
    pendingValueDecision: 0,
    distinct: 0,
    unreconciled: 0,
    verifiedNoCandidate: spec.linkCounts ? 0 : 1,
    notReviewed: 0,
    linkedCrossMonth: 0,
    ...spec.linkCounts,
  }
  const legacyRecordCount =
    counts.linked +
    counts.pendingValueDecision +
    counts.distinct +
    counts.unreconciled +
    counts.verifiedNoCandidate +
    counts.notReviewed
  return {
    competenceKey: spec.key,
    evidence: {
      contractVersion: 'bi04-monthly-overlap-evidence.v1',
      companyId: scope.companyId,
      openingId: scope.openingId,
      competenceYear: year,
      competenceMonth: month,
      legacyRecordCount,
      linkDigest: hexOf((spec.linkSeed ?? spec.seed ?? 1) * 10 + 4),
      linkCounts: counts,
      coverage: spec.coverage ?? { legacy: 'complete', operational: 'complete' },
      diagnostics: {
        reviewSourceWellFormed: true,
        multiPairPocketCount: 0,
        recordsAfterConfirmationCount: 0,
        structuralAmbiguityCount: 0,
        ...spec.diagnostics,
      },
    },
  }
}

export function rawSource(
  scope: RawEvidenceScope,
  specs: readonly RawMonthSpec[],
  options: { readonly digestSeed?: number; readonly rowsBeforeWindow?: { operational: number; legacy: number } } = {},
) {
  return {
    status: 'available',
    contractVersion: 'bi04-monthly-review-inputs.v1',
    companyId: scope.companyId,
    referenceDate: scope.referenceDate,
    cutoffSemantics: 'end_of_day_inclusive',
    windowFromMonth: specs[0]?.key,
    rowsBeforeWindow: options.rowsBeforeWindow ?? { operational: 0, legacy: 0 },
    months: specs.map(rawSourceMonth),
    sourceMonthsDigest: hexOf(options.digestSeed ?? 1),
  }
}

export interface RawEvidenceOptions {
  readonly attested: readonly RawMonthSpec[]
  /** Padrão: o mesmo conteúdo gravado. */
  readonly live?: readonly RawMonthSpec[]
  readonly attestedDigestSeed?: number
  readonly liveDigestSeed?: number
  readonly liveRowsBeforeWindow?: { operational: number; legacy: number }
}

/** Resposta `unchanged`/`changed`; o chamador escolhe o status e o conteúdo vivo coerente com ele. */
export function rawEvidence(status: 'unchanged' | 'changed', scope: RawEvidenceScope, options: RawEvidenceOptions) {
  const live = options.live ?? options.attested
  return {
    status,
    companyId: scope.companyId,
    openingId: scope.openingId,
    referenceDate: scope.referenceDate,
    boundReviewVersion: scope.boundReviewVersion,
    singleSnapshotGuaranteed: true,
    attestedSource: rawSource(scope, options.attested, { digestSeed: options.attestedDigestSeed }),
    attestedOverlapMonths: options.attested.map((spec) => rawOverlapMonth(scope, spec)),
    liveSource: rawSource(scope, live, {
      digestSeed: options.liveDigestSeed ?? options.attestedDigestSeed,
      rowsBeforeWindow: options.liveRowsBeforeWindow,
    }),
    liveOverlapMonths: live.map((spec) => rawOverlapMonth(scope, spec)),
  }
}
