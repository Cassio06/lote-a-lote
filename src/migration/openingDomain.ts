import {
  parseLegacyBusinessDate,
  type AggregateMoneyCents,
  type ItemOperationalStatus,
  type LegacyBusinessDate,
  type MoneyCents,
} from '../domain/contracts'
import {
  canonicalJsonStringify,
  compareUnicodeCodePoints,
  composeMigrationReviewVersion,
  parseMigrationReviewVersion,
} from './confirmationDomain'
import type {
  ExistingLegacyRecordSummary,
  MigrationAuditFileEntry,
} from './confirmationTypes'
import { ITEM_CONDITION_OPTIONS } from '../domain/acquisitions'
import { normalizeTextToken } from './layoutDetector'
import { computeSha256Hex } from './security'
import {
  OPENING_BALANCE_NATURES,
  OPENING_CONTRACT_VERSION,
  OPENING_DETECTION_CRITERIA_VERSION,
  OPENING_LIMITS,
  OPENING_LOOKUP_NOT_REVIEWED,
  OPENING_MONTHLY_HISTORY_PROOF_MAX_MONTHS,
  OPENING_NON_EFFECTS,
  OPENING_PENDING_POLICIES_SNAPSHOT,
  OPENING_STOCK_STATUSES,
  type ConfirmOpeningInput,
  type ConfirmOpeningResult,
  type ExistingStockUnitSummary,
  type OpeningBalanceEffectSummary,
  type OpeningBalanceInput,
  type OpeningCommandType,
  type OpeningConsolidatedPreview,
  type OpeningCostCoverage,
  type OpeningCountKind,
  type OpeningHistoryDigest,
  type OpeningLegacyCutoffPosition,
  type OpeningErrorCode,
  type OpeningFieldValidationError,
  type OpeningLegacyOverlapReview,
  type OpeningLimits,
  type OpeningLinkedStockEffectSummary,
  type OpeningLinkedUnitDifference,
  type OpeningLookupCoverage,
  type OpeningLookupCoverageDeclaration,
  type OpeningMonthlyHistoryProof,
  type OpeningOverlapCandidatePair,
  type OpeningOverlapDecisionInput,
  type OpeningOverlapPairEvaluation,
  type OpeningOverlapPairState,
  type OpeningOverlapSummary,
  type OpeningPendingDecisionId,
  type OpeningPendingItem,
  type OpeningReviewEvaluation,
  type OpeningServerValidationContext,
  type OpeningStockEffectSummary,
  type OpeningStockSuggestion,
  type OpeningStockUnitInput,
  type OpeningStockUnitReviewState,
  type OpeningStraddlingMonth,
  type OpeningUnitEvaluation,
  type OpeningUnitOrigin,
  type OpeningValidationCode,
  type OperationalSaleSummary,
  type OverlapSimilarityBasis,
  type ReviewOpeningInput,
  type ReviewOpeningResult,
} from './openingTypes'

/**
 * Validação pura e sintética do contrato de abertura (MIG-03).
 *
 * Sem rede, sem Supabase, sem React e sem efeito operacional. Tudo o que depende do
 * estado do banco entra por `OpeningServerValidationContext`, que o cliente nunca envia.
 */

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i
const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Chaves que só o servidor resolve. Presença em qualquer nível do payload é recusada.
 * `importedByUserId` e `importedAt` ficam de fora: já existem na proveniência MIG-02, que o
 * servidor sempre sobrescreve (nunca autoritativos vindos do cliente).
 */
export const OPENING_SERVER_ONLY_KEYS: readonly string[] = [
  'actorUserId',
  'confirmedByUserId',
  'confirmedAt',
  'membershipRole',
  'serverBusinessDate',
  'serverTimezone',
  'existingStockUnits',
  'existingLegacyRecords',
  'operationalSales',
  'existingOpening',
  'historyContext',
  'unitLookups',
  'overlapDetection',
  'lookupCoverage',
  'limits',
  'monthlyHistoryProof',
] as const

const PHYSICAL_STATUS_SET: ReadonlySet<ItemOperationalStatus> = new Set<ItemOperationalStatus>([
  'pending_inspection',
  'available',
  'reserved',
  'in_maintenance',
  'in_testing',
  'returned_for_inspection',
])

// ---------------------------------------------------------------------------
// Autorização
// ---------------------------------------------------------------------------

export type OpeningAuthorizationDecision =
  | { readonly ok: true; readonly actorUserId: string }
  | { readonly ok: false; readonly code: Extract<OpeningErrorCode, 'session_expired' | 'forbidden'> }

/**
 * Fronteira de autorização. Sem sessão: `session_expired`. Sem vínculo ativo `owner`
 * na empresa: `forbidden`. O servidor aplica o mesmo critério antes de qualquer leitura.
 */
export function evaluateOpeningAuthorization(
  context: OpeningServerValidationContext,
): OpeningAuthorizationDecision {
  const actor = context.actorUserId?.trim()
  if (!actor) {
    return { ok: false, code: 'session_expired' }
  }
  if (context.membershipRole !== 'owner') {
    return { ok: false, code: 'forbidden' }
  }
  return { ok: true, actorUserId: actor }
}

// ---------------------------------------------------------------------------
// Identidade
// ---------------------------------------------------------------------------

export function buildOpeningUnitOriginKey(origin: OpeningUnitOrigin): string {
  if (origin.kind === 'manual_entry') {
    return `${origin.companyId}::manual::${origin.entryId}::u${origin.unitOrdinal}`
  }
  return `${origin.companyId}::${origin.contentSha256.toLowerCase()}::s${origin.sheetIndex}::r${origin.rowNumber}::u${origin.unitOrdinal}`
}

export function buildOpeningUnitKey(rowId: string, unitOrdinal: number): string {
  return `${rowId}#${unitOrdinal}`
}

export function formatOverlapPairKey(legacyRecordId: string, operationalSaleId: string): string {
  return `overlap:${legacyRecordId.trim()}::${operationalSaleId.trim()}`
}

export function findForbiddenOpeningPayloadKeys(input: unknown): readonly string[] {
  const forbidden = new Set<string>(OPENING_SERVER_ONLY_KEYS)
  const found: string[] = []
  const walk = (value: unknown, path: string, depth: number): void => {
    if (found.length >= 20 || depth > 8 || value === null || typeof value !== 'object') {
      return
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}[${index}]`, depth + 1))
      return
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (forbidden.has(key)) {
        found.push(`${path}.${key}`)
      }
      walk(child, `${path}.${key}`, depth + 1)
    }
  }
  walk(input, '$', 0)
  return found
}

// ---------------------------------------------------------------------------
// Datas
// ---------------------------------------------------------------------------

function parseIsoDate(value: unknown): { year: number; month: number; day: number } | null {
  if (typeof value !== 'string') {
    return null
  }
  const match = ISO_DATE_REGEX.exec(value)
  if (!match) {
    return null
  }
  try {
    const parsed = parseLegacyBusinessDate({ precision: 'exact_date', businessDate: value })
    return {
      year: parsed.competenceYear as number,
      month: parsed.competenceMonth as number,
      day: Number(match[3]),
    }
  } catch {
    return null
  }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function monthIndex(year: number, month: number): number {
  return year * 12 + (month - 1)
}

function safeLegacyDate(date: LegacyBusinessDate): LegacyBusinessDate | null {
  try {
    return parseLegacyBusinessDate({
      precision: date.precision,
      businessDate: date.businessDate,
      competenceYear: date.competenceYear,
      competenceMonth: date.competenceMonth,
    })
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Mês atravessado pelo corte
// ---------------------------------------------------------------------------

/**
 * Com corte inclusivo, um registro
 * `month_only` no mês da data de referência é atravessado quando a data não é o último
 * dia do mês. O contrato nunca atribui um lado do corte a esse registro.
 * Registro `unknown` não tem posição verificável e é tratado como antes do corte, mas
 * nunca vira "verificado sem candidato".
 */
export function classifyLegacyRecordPosition(
  referenceDate: string,
  competence: LegacyBusinessDate,
): OpeningLegacyCutoffPosition {
  const ref = parseIsoDate(referenceDate)
  if (!ref || competence.precision === 'unknown') {
    return 'before_cutoff'
  }
  if (competence.precision === 'exact_date') {
    return competence.businessDate > referenceDate ? 'after_cutoff' : 'before_cutoff'
  }
  const idx = monthIndex(competence.competenceYear, competence.competenceMonth)
  const refIdx = monthIndex(ref.year, ref.month)
  if (idx > refIdx) {
    return 'after_cutoff'
  }
  if (idx === refIdx && ref.day < daysInMonth(ref.year, ref.month)) {
    return 'straddling_month'
  }
  return 'before_cutoff'
}

/**
 * Mês atravessado e status, a partir do digest do servidor e das decisões do usuário.
 */
export function buildOpeningStraddlingMonths(
  digest: OpeningHistoryDigest,
  decisions: ReviewOpeningInput['straddlingMonthDecisions'],
): readonly OpeningStraddlingMonth[] {
  const { straddling } = digest
  if (
    straddling.recordCount === 0 ||
    straddling.competenceYear === null ||
    straddling.competenceMonth === null
  ) {
    return []
  }
  const decision = decisions.find(
    (item) =>
      item.competenceYear === straddling.competenceYear &&
      item.competenceMonth === straddling.competenceMonth,
  )
  return [
    {
      competenceYear: straddling.competenceYear,
      competenceMonth: straddling.competenceMonth,
      status:
        decision?.decision.kind === 'explicit_reconciliation'
          ? 'explicitly_reconciled'
          : 'pending_reconciliation',
      legacyRecordIds: straddling.recordIds,
      legacyRecordCount: straddling.recordCount,
      legacyRecordIdsTruncated: straddling.recordIdsTruncated,
      sideOfCutoffDeduced: false,
      includedInConsolidatedView: false,
    },
  ]
}

// ---------------------------------------------------------------------------
// Cobertura da consulta
// ---------------------------------------------------------------------------

const COVERAGE_RANK: Readonly<Record<OpeningLookupCoverage, number>> = {
  complete: 0,
  partial_bounded: 1,
  not_reviewed: 2,
}

/** Pior cobertura entre as informadas. Só `complete` com tudo `complete`. */
export function combineOpeningCoverage(
  ...values: readonly OpeningLookupCoverage[]
): OpeningLookupCoverage {
  return values.reduce<OpeningLookupCoverage>(
    (worst, value) => (COVERAGE_RANK[value] > COVERAGE_RANK[worst] ? value : worst),
    'complete',
  )
}

export function resolveOpeningLookupCoverage(
  context: OpeningServerValidationContext,
): OpeningLookupCoverageDeclaration {
  const declared = context.lookupCoverage
  if (!declared) {
    return OPENING_LOOKUP_NOT_REVIEWED
  }
  const valid = (value: unknown): value is OpeningLookupCoverage =>
    value === 'complete' || value === 'partial_bounded' || value === 'not_reviewed'
  return {
    stock: valid(declared.stock) ? declared.stock : 'not_reviewed',
    legacy: valid(declared.legacy) ? declared.legacy : 'not_reviewed',
    operational: valid(declared.operational) ? declared.operational : 'not_reviewed',
  }
}

// ---------------------------------------------------------------------------
// Sobreposição de fontes
// ---------------------------------------------------------------------------

/** Limite inferior nunca aparece como total. */
function describeCount(count: number, kind: OpeningCountKind): string {
  return kind === 'exact' ? String(count) : `pelo menos ${count}`
}

const OVERLAP_UNKNOWN_COST_DISPLAY = 'Não informado'

function formatCents(value: MoneyCents | null): string {
  return value === null ? OVERLAP_UNKNOWN_COST_DISPLAY : String(value)
}

/**
 * O par tem custo total desconhecido em pelo menos um dos lados (D-11). Isso conta como divergência:
 * vincular esse par bloqueia o mês no consolidado, que só aceita custos conhecidos e iguais.
 * A leitura vem da comparação de custo, que o servidor e o domínio preenchem do mesmo jeito.
 */
export function isOverlapPairCostUnknown(pair: OpeningOverlapCandidatePair): boolean {
  const cost = pair.fieldComparisons.find((row) => row.field === 'totalCostCents')
  return (
    cost !== undefined &&
    (cost.incomingDisplay === OVERLAP_UNKNOWN_COST_DISPLAY ||
      cost.existingDisplay === OVERLAP_UNKNOWN_COST_DISPLAY)
  )
}

export interface OverlapDetection {
  readonly pairs: readonly OpeningOverlapCandidatePair[]
  readonly legacyReviews: readonly OpeningLegacyOverlapReview[]
}

type MutableBucket = {
  count: number
  revenueKnownCount: number
  revenueAggregateCents: AggregateMoneyCents
  costKnownCount: number
  costAggregateCents: AggregateMoneyCents
}

function emptyBucket(): MutableBucket {
  return {
    count: 0,
    revenueKnownCount: 0,
    revenueAggregateCents: 0n,
    costKnownCount: 0,
    costAggregateCents: 0n,
  }
}

function addToBucket(
  bucket: MutableBucket,
  revenue: MoneyCents | null,
  cost: MoneyCents | null,
): void {
  bucket.count += 1
  if (revenue !== null) {
    bucket.revenueKnownCount += 1
    bucket.revenueAggregateCents += BigInt(revenue)
  }
  if (cost !== null) {
    bucket.costKnownCount += 1
    bucket.costAggregateCents += BigInt(cost)
  }
}

function pairBasis(
  legacy: ExistingLegacyRecordSummary,
  legacyLabel: string,
  sale: OperationalSaleSummary,
): OverlapSimilarityBasis[] {
  const basis: OverlapSimilarityBasis[] = []
  if (legacy.totalRevenueCents !== null && legacy.totalRevenueCents === sale.totalRevenueCents) {
    basis.push('same_month_same_revenue')
  }
  const similarLabel =
    legacyLabel.length >= 4 &&
    sale.itemTitles.some((title) => {
      const normalized = normalizeTextToken(title)
      return (
        normalized.length >= 4 &&
        (normalized === legacyLabel ||
          normalized.includes(legacyLabel) ||
          legacyLabel.includes(normalized))
      )
    })
  if (similarLabel) {
    basis.push('same_month_similar_label')
  }
  return basis
}

function buildPair(
  legacy: ExistingLegacyRecordSummary,
  sale: OperationalSaleSummary,
  basis: OverlapSimilarityBasis[],
): OpeningOverlapCandidatePair {
  const revenueDiffers =
    legacy.totalRevenueCents !== null && legacy.totalRevenueCents !== sale.totalRevenueCents
  // D-11: custo desconhecido (em qualquer lado, inclusive nos dois) nunca conta como igual: o leitor
  // mensal só aceita custos conhecidos e iguais, então o par precisa avisar antes de vincular.
  const costComparable =
    legacy.totalCostCents !== null &&
    sale.totalCostCents !== null &&
    legacy.totalCostCents === sale.totalCostCents
  const costDiffers = !costComparable
  return {
    pairKey: formatOverlapPairKey(legacy.recordId, sale.saleId),
    legacyRecordId: legacy.recordId,
    operationalSaleId: sale.saleId,
    basis,
    fieldComparisons: [
      {
        field: 'totalRevenueCents',
        label: 'Receita total (centavos)',
        incomingDisplay: formatCents(sale.totalRevenueCents),
        existingDisplay: formatCents(legacy.totalRevenueCents),
        comparison: legacy.totalRevenueCents === sale.totalRevenueCents ? 'equal' : 'different',
      },
      {
        field: 'totalCostCents',
        label: 'Custo total (centavos)',
        incomingDisplay: formatCents(sale.totalCostCents),
        existingDisplay: formatCents(legacy.totalCostCents),
        comparison: costComparable ? 'equal' : 'different',
      },
    ],
    valuesDiverge: revenueDiffers || costDiffers,
  }
}

/**
 * Referência em listas (fixtures puras) do que o servidor calcula por consulta indexada:
 * candidatos por linha legada (vendas operacionais indexadas por empresa + ano-mês, teto
 * `maxOverlapPairsPerLegacyRecord`, total exato) e agregados exatos do histórico.
 *
 * - Linhas legadas COM candidatos vão para `legacyReviews`, com posição frente ao corte.
 * - Linhas SEM candidatos viram agregados: `legacyVerifiedNoCandidate` só com cobertura
 *   completa e competência conhecida, e `legacyNotReviewedCount` caso contrário.
 * - Só `maxOverlapLegacyReviews` linhas com candidatos são listadas (antes do corte primeiro).
 *   O excedente conta como não revisado e `legacyReviewsTruncated` rebaixa a fonte legada.
 * - Mês atravessado e posteriores ao corte são contados de forma exata, com ids em recorte.
 */
export function buildOpeningHistoryFromLists(args: {
  readonly companyId: string
  readonly referenceDate: string | null
  readonly legacyRecords: readonly ExistingLegacyRecordSummary[]
  readonly operationalSales: readonly OperationalSaleSummary[]
  readonly limits: OpeningLimits
  readonly sourceCoverage: Pick<OpeningLookupCoverageDeclaration, 'legacy' | 'operational'>
}): {
  readonly detection: OverlapDetection
  readonly digest: OpeningHistoryDigest
  readonly legacyReviewsTruncated: boolean
} {
  const { companyId, referenceDate, limits } = args
  const refParsed = referenceDate ? parseIsoDate(referenceDate) : null
  const sourcesCoverage = combineOpeningCoverage(
    args.sourceCoverage.legacy,
    args.sourceCoverage.operational,
  )
  const cap = Math.min(limits.maxOverlapPairsPerLegacyRecord, limits.maxAcknowledgedCandidatesPerPair)

  const operational = emptyBucket()
  const salesByMonth = new Map<string, OperationalSaleSummary[]>()
  for (const sale of args.operationalSales) {
    if (sale.companyId !== companyId) {
      continue
    }
    addToBucket(operational, sale.totalRevenueCents, sale.totalCostCents)
    const date = parseIsoDate(sale.businessDate)
    if (date) {
      const key = `${date.year}-${date.month}`
      const bucket = salesByMonth.get(key) ?? []
      bucket.push(sale)
      salesByMonth.set(key, bucket)
    }
  }

  const found: { review: OpeningLegacyOverlapReview; pairs: OpeningOverlapCandidatePair[] }[] = []
  const verified = emptyBucket()
  let notReviewed = 0
  const straddlingIds: string[] = []
  const afterIds: string[] = []
  let straddlingSalesWithout = 0
  let afterSalesWithout = 0

  const sortedLegacy = args.legacyRecords
    .filter((record) => record.companyId === companyId)
    .sort((a, b) => compareUnicodeCodePoints(a.recordId, b.recordId))

  for (const legacy of sortedLegacy) {
    const position: OpeningLegacyCutoffPosition = referenceDate
      ? classifyLegacyRecordPosition(referenceDate, legacy.competence)
      : 'before_cutoff'
    if (position === 'straddling_month') {
      straddlingIds.push(legacy.recordId)
    } else if (position === 'after_cutoff') {
      afterIds.push(legacy.recordId)
    }
    if (legacy.recordKind !== 'legacy_sale') {
      continue
    }

    let matches: OpeningOverlapCandidatePair[] = []
    if (legacy.competence.precision !== 'unknown') {
      const legacyLabel = normalizeTextToken(legacy.productOrLabel)
      const bucket =
        salesByMonth.get(`${legacy.competence.competenceYear}-${legacy.competence.competenceMonth}`) ?? []
      for (const sale of bucket) {
        const basis = pairBasis(legacy, legacyLabel, sale)
        if (basis.length > 0) {
          matches.push(buildPair(legacy, sale, basis))
        }
      }
      matches = matches.sort((a, b) => compareUnicodeCodePoints(a.pairKey, b.pairKey))
    }

    if (matches.length > 0) {
      const shown = matches.slice(0, cap)
      const coverage = combineOpeningCoverage(
        sourcesCoverage,
        matches.length > cap ? 'partial_bounded' : 'complete',
      )
      found.push({
        pairs: shown,
        review: {
          legacyRecordId: legacy.recordId,
          coverage,
          totalCandidateCount: matches.length,
          countKind: sourcesCoverage === 'complete' ? 'exact' : 'lower_bound',
          shownCandidateCount: shown.length,
          status: coverage === 'complete' ? 'has_candidates' : 'candidates_truncated',
          position,
          legacyTotalRevenueCents: legacy.totalRevenueCents,
          legacyTotalCostCents: legacy.totalCostCents,
        },
      })
      continue
    }

    if (position === 'after_cutoff') {
      afterSalesWithout += 1
    } else if (position === 'straddling_month') {
      straddlingSalesWithout += 1
    } else if (legacy.competence.precision !== 'unknown' && sourcesCoverage === 'complete') {
      addToBucket(verified, legacy.totalRevenueCents, legacy.totalCostCents)
    } else {
      notReviewed += 1
    }
  }

  // `found` já está em ordem de id. A ordenação estável por posição preserva essa ordem.
  const byPosition = [...found].sort(
    (a, b) => POSITION_RANK[a.review.position] - POSITION_RANK[b.review.position],
  )
  const listed = byPosition.slice(0, limits.maxOverlapLegacyReviews)
  for (const { review } of byPosition.slice(limits.maxOverlapLegacyReviews)) {
    if (review.position === 'after_cutoff') {
      afterSalesWithout += 1
    } else if (review.position === 'straddling_month') {
      straddlingSalesWithout += 1
    } else {
      notReviewed += 1
    }
  }

  const sortedStraddling = [...straddlingIds].sort(compareUnicodeCodePoints)
  const sortedAfter = [...afterIds].sort(compareUnicodeCodePoints)
  return {
    detection: {
      pairs: sortedBy(listed.flatMap((item) => item.pairs), (pair) => pair.pairKey),
      legacyReviews: sortedBy(listed.map((item) => item.review), (review) => review.legacyRecordId),
    },
    legacyReviewsTruncated: found.length > listed.length,
    digest: {
      operational,
      legacyVerifiedNoCandidate: verified,
      legacyNotReviewedCount: notReviewed,
      straddling: {
        competenceYear: straddlingIds.length > 0 && refParsed ? refParsed.year : null,
        competenceMonth: straddlingIds.length > 0 && refParsed ? refParsed.month : null,
        recordCount: straddlingIds.length,
        recordIds: sortedStraddling.slice(0, limits.maxStraddlingRecordIds),
        recordIdsTruncated: sortedStraddling.length > limits.maxStraddlingRecordIds,
        salesWithoutCandidatesCount: straddlingSalesWithout,
      },
      afterCutoff: {
        recordCount: afterIds.length,
        recordIds: sortedAfter.slice(0, limits.maxAfterCutoffRecordIds),
        recordIdsTruncated: sortedAfter.length > limits.maxAfterCutoffRecordIds,
        salesWithoutCandidatesCount: afterSalesWithout,
      },
    },
  }
}

const POSITION_RANK: Readonly<Record<OpeningLegacyCutoffPosition, number>> = {
  before_cutoff: 0,
  straddling_month: 1,
  after_cutoff: 2,
}

interface OverlapEvaluationOutcome {
  readonly summary: OpeningOverlapSummary
  readonly errors: readonly OpeningFieldValidationError[]
}

function evaluateOverlapDecisions(
  detection: OverlapDetection,
  digest: OpeningHistoryDigest,
  decisions: readonly OpeningOverlapDecisionInput[],
  limits: OpeningLimits,
): OverlapEvaluationOutcome {
  const candidates = detection.pairs
  const errors: OpeningFieldValidationError[] = []
  const candidateByKey = new Map(candidates.map((pair) => [pair.pairKey, pair]))
  const reviewByLegacy = new Map(detection.legacyReviews.map((review) => [review.legacyRecordId, review]))
  const keysByLegacy = new Map<string, string[]>()
  for (const pair of candidates) {
    const list = keysByLegacy.get(pair.legacyRecordId) ?? []
    list.push(pair.pairKey)
    keysByLegacy.set(pair.legacyRecordId, list)
  }

  if (decisions.length > limits.maxOverlapDecisionsPerBatch) {
    errors.push({
      subjectId: null,
      subjectKind: 'batch',
      field: 'overlapDecisions',
      code: 'too_many_units',
      severity: 'error',
      message: 'Quantidade de decisões de sobreposição excede o limite do lote.',
    })
  }

  const stateByKey = new Map<string, OpeningOverlapPairState>()
  const seen = new Set<string>()
  const linkedLegacy = new Map<string, string>()
  const linkedSale = new Map<string, string>()

  for (const decision of decisions) {
    const pair = candidateByKey.get(decision.pairKey)
    if (!pair) {
      errors.push({
        subjectId: decision.pairKey,
        subjectKind: 'overlap',
        field: 'pairKey',
        code: 'overlap_decision_unknown_pair',
        severity: 'error',
        message: 'A decisão cita um par que não é candidato exibido nesta revisão.',
      })
      continue
    }
    if (seen.has(decision.pairKey)) {
      errors.push({
        subjectId: decision.pairKey,
        subjectKind: 'overlap',
        field: 'pairKey',
        code: 'overlap_decision_duplicated',
        severity: 'error',
        message: 'Há mais de uma decisão para o mesmo par.',
      })
      continue
    }
    seen.add(decision.pairKey)

    if (decision.decision === 'keep_unreconciled') {
      stateByKey.set(decision.pairKey, 'unreconciled')
      continue
    }

    const review = reviewByLegacy.get(pair.legacyRecordId)
    if (decision.decision === 'distinct_occurrences' && review?.coverage !== 'complete') {
      errors.push({
        subjectId: decision.pairKey,
        subjectKind: 'overlap',
        field: 'decision',
        code: 'overlap_coverage_incomplete',
        severity: 'error',
        message: `Busca de candidatos incompleta (${describeCount(review?.totalCandidateCount ?? 0, review?.countKind ?? 'lower_bound')} encontrado(s), ${review?.shownCandidateCount ?? 0} exibido(s)). Confirmar como ocorrência distinta fica bloqueado. Mantenha sem conciliar.`,
      })
      continue
    }

    const shown = keysByLegacy.get(pair.legacyRecordId) ?? []
    const acknowledged = new Set(decision.acknowledgedPairKeys)
    if (
      decision.acknowledgedPairKeys.length > limits.maxAcknowledgedCandidatesPerPair ||
      !shown.every((key) => acknowledged.has(key))
    ) {
      errors.push({
        subjectId: decision.pairKey,
        subjectKind: 'overlap',
        field: 'acknowledgedPairKeys',
        code: 'overlap_not_acknowledged',
        severity: 'error',
        message: 'A decisão precisa reconhecer todos os pares exibidos para a mesma linha legada.',
      })
      continue
    }

    if (decision.decision === 'distinct_occurrences') {
      stateByKey.set(decision.pairKey, 'distinct')
      continue
    }

    // link_same_fact: estritamente 1:1 (MIG03-OVERLAP-CARDINALITY).
    const legacyOwner = linkedLegacy.get(pair.legacyRecordId)
    const saleOwner = linkedSale.get(pair.operationalSaleId)
    if (legacyOwner !== undefined || saleOwner !== undefined) {
      errors.push({
        subjectId: decision.pairKey,
        subjectKind: 'overlap',
        field: 'decision',
        code: 'overlap_link_not_one_to_one',
        severity: 'error',
        message: 'O vínculo só aceita uma linha legada para uma venda detalhada.',
        pendingDecisionId: 'MIG03-OVERLAP-CARDINALITY',
      })
      continue
    }
    linkedLegacy.set(pair.legacyRecordId, decision.pairKey)
    linkedSale.set(pair.operationalSaleId, decision.pairKey)
    if (pair.valuesDiverge) {
      stateByKey.set(decision.pairKey, 'pending_value_decision')
      errors.push({
        subjectId: decision.pairKey,
        subjectKind: 'overlap',
        field: 'decision',
        code: 'overlap_values_diverge',
        severity: 'warning',
        message:
          'Os valores divergem. O vínculo é registrado e o par fica fora da prévia por divergência de valores.',
      })
    } else {
      stateByKey.set(decision.pairKey, 'linked')
    }
  }

  const evaluations: OpeningOverlapPairEvaluation[] = candidates.map((pair) => ({
    pair,
    state: stateByKey.get(pair.pairKey) ?? 'unreconciled',
  }))
  const count = (state: OpeningOverlapPairState): number =>
    evaluations.filter((item) => item.state === state).length

  return {
    summary: {
      legacyReviews: detection.legacyReviews,
      legacyWithoutCandidates: {
        verifiedCount: digest.legacyVerifiedNoCandidate.count,
        notReviewedCount: digest.legacyNotReviewedCount,
      },
      candidatePairs: evaluations,
      linkedPairs: count('linked'),
      pendingValueDecisionPairs: count('pending_value_decision'),
      distinctPairs: count('distinct'),
      unreconciledPairs: count('unreconciled'),
    },
    errors,
  }
}

/**
 * Visão consolidada, calculada só com o digest exato e as linhas legadas COM candidatos.
 * O mesmo fato aparece uma vez: a venda detalhada é a que conta, e a linha legada só entra
 * quando a consulta de sobreposição foi verificável e não há par pendente nem vínculo.
 * Não revisado (cobertura incompleta ou competência desconhecida), não conciliado,
 * divergente, mês atravessado e posterior ao corte ficam fora e são contados à parte,
 * sempre consultáveis na própria fonte.
 */
export function buildOpeningConsolidatedPreview(args: {
  readonly digest: OpeningHistoryDigest
  readonly overlap: OpeningOverlapSummary
  readonly sourceCoverage: Pick<OpeningLookupCoverageDeclaration, 'legacy' | 'operational'>
  /**
   * Estado persistido de cada par por registro legado (abertura confirmada). Quando informado,
   * substitui os pares avaliados: o consolidado vigente nasce da evidência gravada.
   */
  readonly persistedStatesByLegacy?: ReadonlyMap<string, readonly OpeningOverlapPairState[]>
}): OpeningConsolidatedPreview {
  const { digest } = args
  const statesByLegacy = new Map<string, readonly OpeningOverlapPairState[]>(args.persistedStatesByLegacy ?? [])
  if (!args.persistedStatesByLegacy) {
    for (const evaluation of args.overlap.candidatePairs) {
      const list = [...(statesByLegacy.get(evaluation.pair.legacyRecordId) ?? []), evaluation.state]
      statesByLegacy.set(evaluation.pair.legacyRecordId, list)
    }
  }

  const operationalOnlyCount = digest.operational.count
  let facts = digest.operational.count
  let revenue: AggregateMoneyCents = digest.operational.revenueAggregateCents
  let cost: AggregateMoneyCents = digest.operational.costAggregateCents
  let factsWithRevenue = digest.operational.revenueKnownCount
  let factsWithCost = digest.operational.costKnownCount

  let linkedCountedOnceCount = 0
  let distinctOccurrencesCount = 0
  let excludedUnreconciled = 0
  let excludedPendingValue = 0
  let excludedStraddling = digest.straddling.salesWithoutCandidatesCount

  for (const review of args.overlap.legacyReviews) {
    if (review.position === 'after_cutoff') {
      continue
    }
    if (review.position === 'straddling_month') {
      excludedStraddling += 1
      continue
    }
    const states = statesByLegacy.get(review.legacyRecordId) ?? []
    if (states.includes('linked')) {
      linkedCountedOnceCount += 1
    } else if (states.includes('pending_value_decision')) {
      excludedPendingValue += 1
    } else if (states.length === 0 || states.includes('unreconciled')) {
      excludedUnreconciled += 1
    } else {
      distinctOccurrencesCount += 1
      facts += 1
      if (review.legacyTotalRevenueCents !== null) {
        factsWithRevenue += 1
        revenue += BigInt(review.legacyTotalRevenueCents)
      }
      if (review.legacyTotalCostCents !== null) {
        factsWithCost += 1
        cost += BigInt(review.legacyTotalCostCents)
      }
    }
  }

  const verified = digest.legacyVerifiedNoCandidate
  facts += verified.count
  revenue += verified.revenueAggregateCents
  cost += verified.costAggregateCents
  factsWithRevenue += verified.revenueKnownCount
  factsWithCost += verified.costKnownCount

  const coverage = (known: number): OpeningCostCoverage =>
    facts === 0 || known === facts ? 'complete' : known === 0 ? 'none' : 'partial'

  return {
    legacyOnlyReconciledCount: verified.count,
    operationalOnlyCount,
    linkedCountedOnceCount,
    distinctOccurrencesCount,
    excludedUnreconciledLegacyCount: excludedUnreconciled,
    excludedPendingValueLegacyCount: excludedPendingValue,
    excludedStraddlingMonthLegacyCount: excludedStraddling,
    excludedNotReviewedLegacyCount: digest.legacyNotReviewedCount,
    overlapReviewCoverage: combineOpeningCoverage(
      args.sourceCoverage.legacy,
      args.sourceCoverage.operational,
      ...args.overlap.legacyReviews.map((review) => review.coverage),
    ),
    consolidatedFactsCount: facts,
    consolidatedRevenueAggregateCents: revenue,
    consolidatedKnownCostAggregateCents: cost,
    revenueCoverage: coverage(factsWithRevenue),
    costCoverage: coverage(factsWithCost),
  }
}

// ---------------------------------------------------------------------------
// Estoque: sugestões e validação por unidade
// ---------------------------------------------------------------------------

function normalizeSerial(value: string | null): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed.toLowerCase() : null
}

/** Índice de unidades físicas da empresa. Construído uma vez por revisão. */
export interface StockSuggestionIndex {
  readonly bySerial: ReadonlyMap<string, readonly ExistingStockUnitSummary[]>
  readonly byTitleCondition: ReadonlyMap<string, readonly ExistingStockUnitSummary[]>
}

function titleConditionKey(title: string, condition: string): string {
  return `${normalizeTextToken(title)}::${condition}`
}

export function buildStockSuggestionIndex(
  companyId: string,
  existingUnits: readonly ExistingStockUnitSummary[],
): StockSuggestionIndex {
  const bySerial = new Map<string, ExistingStockUnitSummary[]>()
  const byTitleCondition = new Map<string, ExistingStockUnitSummary[]>()
  for (const existing of existingUnits) {
    if (existing.companyId !== companyId || !PHYSICAL_STATUS_SET.has(existing.operationalStatus)) {
      continue
    }
    const serial = normalizeSerial(existing.serialNumber)
    if (serial !== null) {
      bySerial.set(serial, [...(bySerial.get(serial) ?? []), existing])
    }
    const title = normalizeTextToken(existing.title)
    if (title.length > 0) {
      const key = titleConditionKey(existing.title, existing.condition)
      byTitleCondition.set(key, [...(byTitleCondition.get(key) ?? []), existing])
    }
  }
  return { bySerial, byTitleCondition }
}

function compareStockSuggestions(a: OpeningStockSuggestion, b: OpeningStockSuggestion): number {
  if (a.basis !== b.basis) {
    return a.basis === 'serial_number' ? -1 : 1
  }
  return compareUnicodeCodePoints(a.existingItemId, b.existingItemId)
}

export interface StockSuggestionLookup {
  readonly suggestions: readonly OpeningStockSuggestion[]
  readonly totalCount: number
  readonly countKind: OpeningCountKind
  readonly coverage: OpeningLookupCoverage
}

/**
 * Sugestões por unidade via índice, limitadas a `maxSuggestionsPerUnit`. Série exata vem
 * primeiro, então o teto nunca esconde uma correspondência por série. Cobertura `complete`
 * exige consulta de estoque completa e nenhum corte.
 */
export function lookupStockSuggestions(
  index: StockSuggestionIndex,
  unit: Pick<OpeningStockUnitInput, 'title' | 'condition' | 'serialNumber'>,
  limits: OpeningLimits,
  stockCoverage: OpeningLookupCoverage,
): StockSuggestionLookup {
  const found = new Map<string, OpeningStockSuggestion>()
  const serial = normalizeSerial(unit.serialNumber)
  if (serial !== null) {
    for (const existing of index.bySerial.get(serial) ?? []) {
      found.set(existing.itemId, { existingItemId: existing.itemId, basis: 'serial_number' })
    }
  }
  if (normalizeTextToken(unit.title).length > 0) {
    for (const existing of index.byTitleCondition.get(titleConditionKey(unit.title, unit.condition)) ?? []) {
      if (!found.has(existing.itemId)) {
        found.set(existing.itemId, {
          existingItemId: existing.itemId,
          basis: 'title_and_condition',
        })
      }
    }
  }
  const all = [...found.values()].sort(compareStockSuggestions)
  const cap = Math.min(limits.maxSuggestionsPerUnit, limits.maxAcknowledgedCandidatesPerPair)
  return {
    suggestions: all.slice(0, cap),
    totalCount: all.length,
    countKind: stockCoverage === 'complete' ? 'exact' : 'lower_bound',
    coverage: combineOpeningCoverage(stockCoverage, all.length > cap ? 'partial_bounded' : 'complete'),
  }
}

type PushError = (
  error: Omit<OpeningFieldValidationError, 'subjectId' | 'subjectKind'>,
) => void

function isSafePositiveCents(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max
}

function validateUnitStructure(
  unit: OpeningStockUnitInput,
  companyId: string,
  sourceKind: string | undefined,
  auditFiles: readonly MigrationAuditFileEntry[],
  push: PushError,
): string | null {
  const key = typeof unit.unitKey === 'string' ? unit.unitKey.trim() : ''
  const origin = unit.origin
  if (key.length === 0 || key.length > 256) {
    push({ field: 'unitKey', code: 'invalid_unit_key', severity: 'error', message: 'Identificador da unidade ausente ou longo demais.' })
  }
  const ordinalOk = !!origin && Number.isInteger(origin.unitOrdinal) && origin.unitOrdinal >= 1
  if (!origin || (origin.kind !== 'spreadsheet_row' && origin.kind !== 'manual_entry')) {
    push({ field: 'origin', code: 'invalid_unit_origin', severity: 'error', message: 'Origem da unidade ausente ou desconhecida.' })
    return null
  }
  if (origin.companyId !== companyId) {
    push({ field: 'origin', code: 'company_scope_mismatch', severity: 'error', message: 'A origem da unidade pertence a outra empresa.' })
    return null
  }
  const expectedKind = sourceKind === 'manual_conference' ? 'manual_entry' : 'spreadsheet_row'
  if (sourceKind !== undefined && origin.kind !== expectedKind) {
    push({
      field: 'origin',
      code: 'unit_source_mismatch',
      severity: 'error',
      message:
        expectedKind === 'manual_entry'
          ? 'Conferência manual não aceita origem de planilha.'
          : 'Fonte em arquivo exige origem de linha de planilha.',
    })
    return null
  }

  if (origin.kind === 'manual_entry') {
    if (!origin.entryId?.trim() || !ordinalOk) {
      push({ field: 'origin', code: 'invalid_unit_origin', severity: 'error', message: 'Origem manual inválida.' })
      return null
    }
    if (unit.provenance !== null) {
      push({ field: 'provenance', code: 'unit_source_mismatch', severity: 'error', message: 'Conferência manual não tem proveniência de planilha.' })
    }
    if (unit.rowId !== origin.entryId || key !== buildOpeningUnitKey(unit.rowId, origin.unitOrdinal)) {
      push({ field: 'unitKey', code: 'invalid_unit_key', severity: 'error', message: 'unitKey precisa ser entryId#ordinal da unidade.' })
    }
    return buildOpeningUnitOriginKey(origin)
  }

  if (
    !SHA256_HEX_REGEX.test(origin.contentSha256 ?? '') ||
    !Number.isInteger(origin.sheetIndex) ||
    origin.sheetIndex < 0 ||
    !Number.isInteger(origin.rowNumber) ||
    origin.rowNumber < 1 ||
    !ordinalOk
  ) {
    push({ field: 'origin', code: 'invalid_unit_origin', severity: 'error', message: 'Origem da unidade inválida.' })
    return null
  }
  const originKey = buildOpeningUnitOriginKey(origin)
  if (key !== buildOpeningUnitKey(unit.rowId, origin.unitOrdinal)) {
    push({ field: 'unitKey', code: 'invalid_unit_key', severity: 'error', message: 'unitKey precisa ser rowId#ordinal da unidade.' })
  }
  const prov = unit.provenance
  if (
    !prov ||
    prov.contentSha256?.toLowerCase() !== origin.contentSha256.toLowerCase() ||
    prov.rowNumber !== origin.rowNumber ||
    prov.sheetIndex !== origin.sheetIndex
  ) {
    push({ field: 'provenance', code: 'invalid_unit_origin', severity: 'error', message: 'Proveniência diverge da origem canônica da unidade.' })
  } else if (
    !auditFiles.some(
      (file) =>
        file.contentSha256?.toLowerCase() === prov.contentSha256.toLowerCase() &&
        file.sheetIndex === prov.sheetIndex &&
        file.sheetName === prov.sheetName &&
        file.fileName === prov.fileName &&
        file.mappingVersion === prov.mappingVersion,
    )
  ) {
    push({
      field: 'provenance',
      code: 'unit_provenance_not_in_audit_files',
      severity: 'error',
      message: 'A proveniência da unidade não corresponde a nenhum arquivo, aba e versão de mapeamento de auditFiles.',
    })
  }
  return originKey
}

function validateUnitQuantity(
  unit: OpeningStockUnitInput,
  limits: OpeningLimits,
  push: PushError,
): void {
  const quantity = unit.declaredRowQuantity
  if (quantity === null || quantity === undefined) {
    push({ field: 'declaredRowQuantity', code: 'quantity_unknown', severity: 'error', message: 'Quantidade ausente não vira 0 nem 1. Informe a quantidade real.' })
  } else if (!Number.isInteger(quantity) || quantity < 1 || quantity > limits.maxUnitsPerSourceRow) {
    push({ field: 'declaredRowQuantity', code: 'quantity_invalid', severity: 'error', message: 'Quantidade deve ser inteira, positiva e dentro do limite.' })
  } else if (unit.origin && unit.origin.unitOrdinal > quantity) {
    push({ field: 'origin', code: 'unit_ordinal_out_of_range', severity: 'error', message: 'A posição da unidade excede a quantidade declarada da linha.' })
  }
}

function validateUnitValues(
  unit: OpeningStockUnitInput,
  referenceDate: string | null,
  limits: OpeningLimits,
  push: PushError,
): void {
  validateUnitQuantity(unit, limits, push)

  if (!unit.title?.trim() || unit.title.length > limits.maxItemTitleLength) {
    push({ field: 'title', code: 'title_missing', severity: 'error', message: 'Informe a identificação da unidade.' })
  }
  if (!unit.category?.trim() || unit.category.length > limits.maxItemCategoryLength) {
    push({ field: 'category', code: 'category_missing', severity: 'error', message: 'Informe a categoria da unidade.' })
  }

  if (!ITEM_CONDITION_OPTIONS.some((option) => option.value === unit.condition)) {
    push({ field: 'condition', code: 'condition_invalid', severity: 'error', message: 'Condição desconhecida.' })
  }

  if (!OPENING_STOCK_STATUSES.includes(unit.status)) {
    push({ field: 'status', code: 'status_not_allowed', severity: 'error', message: 'Situação fora da abertura. Saídas e manutenção não entram.' })
  } else if (unit.status === 'reserved') {
    push({
      field: 'status',
      code: 'reserved_unit_pending_decision',
      severity: 'error',
      message: 'Unidade reservada na abertura depende de decisão sobre reserva e sinal.',
      pendingDecisionId: 'MIG03-RESERVED-UNITS',
    })
  }

  const cost = unit.unitCost
  if (!cost || typeof cost !== 'object') {
    push({ field: 'unitCost', code: 'cost_invalid', severity: 'error', message: 'Custo ausente no formato. Use declarado, zero confirmado ou desconhecido.' })
  } else if (cost.kind === 'declared') {
    if (cost.cents === 0) {
      push({ field: 'unitCost', code: 'cost_zero_requires_confirmation', severity: 'error', message: 'Custo zero exige confirmação explícita por unidade.' })
    } else if (!isSafePositiveCents(cost.cents, limits.maxUnitCostCents)) {
      push({ field: 'unitCost', code: 'cost_invalid', severity: 'error', message: 'Custo inválido ou fora do limite.' })
    }
  } else if (cost.kind === 'confirmed_zero') {
    if ((cost as { confirmedByUser?: unknown }).confirmedByUser !== true) {
      push({ field: 'unitCost', code: 'cost_zero_requires_confirmation', severity: 'error', message: 'Custo zero exige confirmação explícita por unidade.' })
    }
  } else if (cost.kind === 'unknown') {
    push({ field: 'unitCost', code: 'cost_unknown', severity: 'warning', message: 'Custo desconhecido. Indicadores de custo ficam indisponíveis até o complemento.' })
  } else {
    push({ field: 'unitCost', code: 'cost_invalid', severity: 'error', message: 'Tipo de custo desconhecido.' })
  }

  const entry = unit.entryDate ? safeLegacyDate(unit.entryDate) : null
  if (!entry) {
    push({ field: 'entryDate', code: 'entry_date_invalid', severity: 'error', message: 'Data de entrada inválida.' })
  } else if (entry.precision === 'unknown') {
    push({ field: 'entryDate', code: 'entry_date_unknown', severity: 'warning', message: 'Data de entrada desconhecida. A unidade fica fora de idade e giro.' })
  } else {
    const ref = referenceDate ? parseIsoDate(referenceDate) : null
    if (ref) {
      const after =
        entry.precision === 'exact_date'
          ? entry.businessDate > referenceDate!
          : monthIndex(entry.competenceYear, entry.competenceMonth) > monthIndex(ref.year, ref.month)
      if (after) {
        push({ field: 'entryDate', code: 'entry_date_after_reference_date', severity: 'error', message: 'A entrada não pode ser posterior à data de referência.' })
      }
    }
    if (entry.precision === 'month_only') {
      push({ field: 'entryDate', code: 'entry_date_month_only', severity: 'warning', message: 'Só o mês é conhecido. O dia não é deduzido e a unidade fica fora de idade e giro.' })
    }
  }

  if (
    unit.listedPriceCents !== null &&
    (typeof unit.listedPriceCents !== 'number' ||
      !Number.isSafeInteger(unit.listedPriceCents) ||
      unit.listedPriceCents < 0 ||
      unit.listedPriceCents > limits.maxUnitCostCents)
  ) {
    push({ field: 'listedPriceCents', code: 'listed_price_invalid', severity: 'error', message: 'Preço anunciado inválido.' })
  }
}

// ---------------------------------------------------------------------------
// Saldos
// ---------------------------------------------------------------------------

interface BalanceEvaluation {
  readonly summaries: readonly OpeningBalanceEffectSummary[]
  readonly errors: readonly OpeningFieldValidationError[]
}

function evaluateBalances(
  balances: readonly OpeningBalanceInput[],
  limits: OpeningLimits,
): BalanceEvaluation {
  const errors: OpeningFieldValidationError[] = []
  const summaries: OpeningBalanceEffectSummary[] = []

  for (const nature of OPENING_BALANCE_NATURES) {
    const entries = balances.filter((balance) => balance.nature === nature)
    const push = (e: Omit<OpeningFieldValidationError, 'subjectId' | 'subjectKind'>): void => {
      errors.push({ subjectId: nature, subjectKind: 'balance', ...e })
    }
    if (entries.length === 0) {
      push({
        field: 'nature',
        code: 'balance_nature_missing',
        severity: 'error',
        message: 'A abertura exige as três naturezas de saldo declaradas ou com zero confirmado.',
        pendingDecisionId: 'MIG03-PARTIAL-OPENING',
      })
      summaries.push({
        nature,
        state: 'missing',
        amountCents: null,
        breakdownItemsCount: 0,
        breakdownTotalCents: null,
        breakdownDifferenceCents: null,
      })
      continue
    }
    if (entries.length > 1) {
      push({ field: 'nature', code: 'balance_nature_duplicated', severity: 'error', message: 'Natureza de saldo repetida.' })
    }
    const balance = entries[0]!
    let state: OpeningBalanceEffectSummary['state'] = 'unknown'
    let amount: AggregateMoneyCents | null = null
    const amountInput = balance.amount

    if (!amountInput || typeof amountInput !== 'object') {
      push({ field: 'amount', code: 'balance_amount_invalid', severity: 'error', message: 'Valor do saldo inválido.' })
    } else if (amountInput.kind === 'declared') {
      const cents = amountInput.cents
      if (typeof cents === 'number' && Number.isSafeInteger(cents) && cents === 0) {
        push({ field: 'amount', code: 'balance_zero_requires_confirmation', severity: 'error', message: 'Saldo zero exige confirmação explícita.' })
      } else if (
        typeof cents !== 'number' ||
        !Number.isSafeInteger(cents) ||
        cents < 0 ||
        BigInt(cents) > limits.maxBalanceCents
      ) {
        push({
          field: 'amount',
          code: 'balance_amount_invalid',
          severity: 'error',
          message: 'Saldo precisa ser um inteiro positivo em centavos.',
          ...(nature === 'cash' && typeof cents === 'number' && cents < 0
            ? { pendingDecisionId: 'MIG03-NEGATIVE-CASH' as OpeningPendingDecisionId }
            : {}),
        })
      } else {
        state = 'declared'
        amount = BigInt(cents)
      }
    } else if (amountInput.kind === 'confirmed_zero') {
      if ((amountInput as { confirmedByUser?: unknown }).confirmedByUser === true) {
        state = 'confirmed_zero'
        amount = 0n
      } else {
        push({ field: 'amount', code: 'balance_zero_requires_confirmation', severity: 'error', message: 'Saldo zero exige confirmação explícita.' })
      }
    } else if (amountInput.kind === 'unknown') {
      push({ field: 'amount', code: 'balance_amount_unknown', severity: 'error', message: 'Saldo desconhecido não confirma a abertura.' })
    } else {
      push({ field: 'amount', code: 'balance_amount_invalid', severity: 'error', message: 'Tipo de valor do saldo desconhecido.' })
    }

    if (balance.conferredByUser !== true) {
      push({ field: 'conferredByUser', code: 'balance_not_conferred', severity: 'error', message: 'O saldo precisa ser conferido como fotografia conciliada.' })
    }

    let breakdownCount = 0
    let breakdownTotal: AggregateMoneyCents | null = null
    let difference: AggregateMoneyCents | null = null
    if (balance.breakdown !== null && balance.breakdown !== undefined) {
      if (nature === 'cash') {
        push({ field: 'breakdown', code: 'breakdown_not_allowed', severity: 'error', message: 'Caixa não aceita detalhamento neste contrato.', pendingDecisionId: 'MIG03-CASH-BOXES' })
      } else {
        breakdownCount = balance.breakdown.length
        breakdownTotal = 0n
        const keys = new Set<string>()
        if (balance.breakdown.length > limits.maxBreakdownItemsPerBalance) {
          push({ field: 'breakdown', code: 'breakdown_item_invalid', severity: 'error', message: 'Detalhamento excede o limite.', pendingDecisionId: 'MIG03-OBLIGATION-DETAIL' })
        }
        for (const item of balance.breakdown) {
          const dueDate = item.dueDate ? safeLegacyDate(item.dueDate) : null
          if (
            !item.itemKey?.trim() ||
            keys.has(item.itemKey) ||
            !item.label?.trim() ||
            !Number.isSafeInteger(item.amountCents) ||
            item.amountCents <= 0 ||
            dueDate === null
          ) {
            push({ field: 'breakdown', code: 'breakdown_item_invalid', severity: 'error', message: `Item de detalhamento inválido (${item.itemKey ?? 'sem chave'}).` })
            continue
          }
          keys.add(item.itemKey)
          breakdownTotal += BigInt(item.amountCents)
        }
        if (amount !== null) {
          difference = amount - breakdownTotal
          if (difference !== 0n) {
            push({ field: 'breakdown', code: 'breakdown_total_mismatch', severity: 'error', message: 'A soma do detalhamento precisa ser exatamente o total do saldo.' })
          }
        }
      }
    }

    summaries.push({
      nature,
      state,
      amountCents: amount,
      breakdownItemsCount: breakdownCount,
      breakdownTotalCents: breakdownTotal,
      breakdownDifferenceCents: difference,
    })
  }
  return { summaries, errors }
}


// ---------------------------------------------------------------------------
// Consultas server-side resolvidas uma vez por revisão
// ---------------------------------------------------------------------------

interface OpeningLookups {
  readonly coverage: OpeningLookupCoverageDeclaration
  readonly limits: OpeningLimits
  readonly legacyRecords: readonly ExistingLegacyRecordSummary[]
  readonly operationalSales: readonly OperationalSaleSummary[]
  readonly unitLookups: ReadonlyMap<string, StockSuggestionLookup>
  readonly overlap: OverlapDetection
  readonly historyDigest: OpeningHistoryDigest
}

/**
 * Resolve uma única vez as consultas que alimentam a revisão e o `reviewContextHash`.
 * Avaliação e hash usam o mesmo resultado, então não divergem.
 */
function resolveOpeningLookups(
  input: ReviewOpeningInput,
  context: OpeningServerValidationContext,
): OpeningLookups {
  const limits = context.limits ?? OPENING_LIMITS
  const declaredCoverage = resolveOpeningLookupCoverage(context)
  const hasHistoryContext = context.historyContext !== undefined
  const hasOverlapDetection = context.overlapDetection !== undefined
  const coverage: OpeningLookupCoverageDeclaration = hasHistoryContext === hasOverlapDetection
    ? declaredCoverage
    : { ...declaredCoverage, legacy: 'not_reviewed', operational: 'not_reviewed' }
  const legacyRecords = (context.existingLegacyRecords ?? []).filter(
    (record) => record.companyId === input.companyId,
  )
  const operationalSales = (context.operationalSales ?? []).filter(
    (sale) => sale.companyId === input.companyId,
  )
  const unitLookups = new Map<string, StockSuggestionLookup>()
  if (context.unitLookups) {
    for (const lookup of context.unitLookups) {
      unitLookups.set(lookup.unitKey, {
        ...lookup,
        coverage: combineOpeningCoverage(coverage.stock, lookup.coverage),
        suggestions: [...lookup.suggestions].sort(compareStockSuggestions),
      })
    }
  } else {
    const stockIndex = buildStockSuggestionIndex(input.companyId, context.existingStockUnits ?? [])
    for (const unit of input.stockUnits ?? []) {
      if (typeof unit.unitKey === 'string') {
        unitLookups.set(unit.unitKey, lookupStockSuggestions(stockIndex, unit, limits, coverage.stock))
      }
    }
  }
  const history = context.historyContext && context.overlapDetection
    ? {
        detection: {
          pairs: sortedBy(context.overlapDetection.pairs, (pair) => pair.pairKey),
          legacyReviews: sortedBy(context.overlapDetection.legacyReviews, (review) => review.legacyRecordId),
        },
        digest: context.historyContext.digest,
      }
    : buildOpeningHistoryFromLists({
        companyId: input.companyId,
        referenceDate: parseIsoDate(input.cutoff?.referenceDate) ? input.cutoff.referenceDate : null,
        legacyRecords,
        operationalSales,
        limits,
        sourceCoverage: coverage,
      })
  return {
    coverage:
      'legacyReviewsTruncated' in history && history.legacyReviewsTruncated
        ? { ...coverage, legacy: combineOpeningCoverage(coverage.legacy, 'partial_bounded') }
        : coverage,
    limits,
    legacyRecords,
    operationalSales,
    unitLookups,
    overlap: history.detection,
    historyDigest: history.digest,
  }
}

// ---------------------------------------------------------------------------
// Avaliação da revisão
// ---------------------------------------------------------------------------

function emptyStockSummary(unselectedCandidateUnits: number): MutableStockSummary {
  return {
    selectedUnits: 0,
    unitsToCreate: 0,
    unitsToLink: 0,
    unitsKeptInReview: 0,
    unitsIgnored: 0,
    unitsExcluded: 0,
    unitsAlreadyExisting: 0,
    unitsBlocked: 0,
    unselectedCandidateUnits,
    byStatus: { available: 0, reserved: 0, pending_inspection: 0 },
    costKnownUnits: 0,
    costConfirmedZeroUnits: 0,
    costUnknownUnits: 0,
    knownCostAggregateCents: 0n,
    costCoverage: 'none',
    entryDateExactUnits: 0,
    entryDateMonthOnlyUnits: 0,
    entryDateUnknownUnits: 0,
    ageEligibleUnits: 0,
  }
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type MutableStockSummary = Mutable<Omit<OpeningStockEffectSummary, 'byStatus'>> & {
  byStatus: Mutable<OpeningStockEffectSummary['byStatus']>
}

function describeSheetCost(cost: OpeningStockUnitInput['unitCost']): string {
  if (cost?.kind === 'declared') {
    return `${cost.cents} centavos`
  }
  if (cost?.kind === 'confirmed_zero') {
    return '0 centavos'
  }
  return 'desconhecido'
}

function describeSheetEntryDate(date: LegacyBusinessDate | undefined): string {
  if (!date || date.precision === 'unknown') {
    return 'desconhecida'
  }
  if (date.precision === 'exact_date') {
    return date.businessDate
  }
  return `${date.competenceYear}-${String(date.competenceMonth).padStart(2, '0')}`
}

/**
 * Avaliação pura da revisão. O conteúdo e o contexto do servidor entram como dados; o
 * resultado nunca grava nada. `canConfirm` só é `true` sem nenhum erro bloqueante.
 *
 * Efeito de estoque novo (`effectSummary.stock`) considera somente unidades a criar. Unidades
 * vinculadas descrevem o estado atual do item em `effectSummary.linkedStock`, com as
 * diferenças em relação à planilha, e nunca somam ao estoque novo.
 */
export function evaluateOpeningReview(
  input: ReviewOpeningInput,
  context: OpeningServerValidationContext = {},
): OpeningReviewEvaluation {
  const lookups = resolveOpeningLookups(input, context)
  const { limits, historyDigest } = lookups
  const batchErrors: OpeningFieldValidationError[] = []
  const pendingItems: OpeningPendingItem[] = []
  const pushBatch = (
    e: Omit<OpeningFieldValidationError, 'subjectId' | 'subjectKind'>,
    subjectKind: OpeningFieldValidationError['subjectKind'] = 'batch',
    subjectId: string | null = null,
  ): void => {
    batchErrors.push({ subjectId, subjectKind, ...e })
  }

  if (!input.companyId?.trim()) {
    pushBatch({ field: 'companyId', code: 'invalid_company_id', severity: 'error', message: 'Empresa não informada.' })
  }
  for (const path of findForbiddenOpeningPayloadKeys(input)) {
    pushBatch({ field: path, code: 'forbidden_server_field', severity: 'error', message: `O campo ${path} só é resolvido no servidor.` })
  }

  // Corte
  const serverDate = context.serverBusinessDate ?? null
  const referenceParsed = parseIsoDate(input.cutoff?.referenceDate)
  const referenceDate = referenceParsed ? input.cutoff.referenceDate : null
  if (!referenceParsed) {
    pushBatch({ field: 'cutoff.referenceDate', code: 'invalid_reference_date', severity: 'error', message: 'Data de referência inválida. Use YYYY-MM-DD.' })
  } else if (serverDate === null || parseIsoDate(serverDate) === null) {
    pushBatch({ field: 'cutoff.referenceDate', code: 'invalid_reference_date', severity: 'error', message: 'Data de negócio do servidor indisponível para validar a referência.' })
  } else if (input.cutoff.referenceDate > serverDate) {
    pushBatch({ field: 'cutoff.referenceDate', code: 'reference_date_in_future', severity: 'error', message: 'A data de referência não pode ser futura.' })
  }
  const sourceKindValid = ['spreadsheet_conference', 'csv_template', 'manual_conference'].includes(
    input.cutoff?.sourceKind,
  )
  if (
    !sourceKindValid ||
    !input.cutoff?.sourceDescription?.trim() ||
    input.cutoff.sourceDescription.length > limits.maxFieldTextLength
  ) {
    pushBatch({ field: 'cutoff.source', code: 'invalid_source', severity: 'error', message: 'Informe o tipo e a descrição da fonte conferida.' })
  }
  const auditFiles = input.auditFiles ?? []
  if (input.cutoff?.sourceKind === 'manual_conference') {
    if (auditFiles.length > 0) {
      pushBatch({ field: 'auditFiles', code: 'invalid_audit_files', severity: 'error', message: 'Conferência manual não tem arquivo de origem. Não informe auditFiles.' })
    }
  } else if (auditFiles.length === 0 || auditFiles.some((file) => !SHA256_HEX_REGEX.test(file.contentSha256 ?? ''))) {
    pushBatch({ field: 'auditFiles', code: 'invalid_audit_files', severity: 'error', message: 'Fonte em arquivo exige proveniência com hash SHA-256 válido.' })
  }
  if (context.existingOpening) {
    pushBatch({
      field: 'cutoff',
      code: 'opening_already_confirmed',
      severity: 'error',
      message: 'A empresa já tem abertura confirmada.',
      pendingDecisionId: 'MIG03-REOPENING',
    })
  }
  pendingItems.push({
    pendingId: 'cutoff:real-values',
    kind: 'cutoff_real_values_unapproved',
    status: 'blocked_by_decision',
    blocksConfirmation: false,
    subjectId: 'cutoff',
    decisionId: 'MIG03-CUTOFF-REAL',
    message: 'Data de corte e valores reais dependem de aprovação antes do ensaio privado.',
  })

  // Estoque
  const units = input.stockUnits ?? []
  const existingUnits = context.existingStockUnits ?? []
  if (units.length > limits.maxStockUnitsPerBatch) {
    pushBatch({ field: 'stockUnits', code: 'too_many_units', severity: 'error', message: 'Quantidade de unidades excede o limite do lote.' })
  }
  const stock = emptyStockSummary(
    Number.isSafeInteger(input.unselectedCandidateUnitsCount) && input.unselectedCandidateUnitsCount > 0
      ? input.unselectedCandidateUnitsCount
      : 0,
  )
  const linkedByStatus: Record<string, number> = {}
  const linkedDifferences: OpeningLinkedUnitDifference[] = []
  let linkedUnits = 0
  let linkedCostKnown = 0
  let linkedCostUnknown = 0
  let linkedKnownCost: AggregateMoneyCents = 0n
  let linkedDateKnown = 0
  let linkedDateUnknown = 0

  const unitKeys = new Set<string>()
  const originKeys = new Set<string>()
  const serials = new Set<string>()
  const linkTargets = new Set<string>()
  const existingById = new Map(existingUnits.map((unit) => [unit.itemId, unit]))
  const existingOriginKeys = new Set(
    existingUnits
      .filter((unit) => unit.companyId === input.companyId && unit.openingUnitOriginKey !== null)
      .map((unit) => unit.openingUnitOriginKey as string),
  )
  const unitEvaluations: OpeningUnitEvaluation[] = []

  for (const unit of units) {
    const errors: OpeningFieldValidationError[] = []
    const subjectId = typeof unit.unitKey === 'string' ? unit.unitKey : null
    const push: PushError = (e) => {
      errors.push({ subjectId, subjectKind: 'unit', ...e })
    }
    const originKey = validateUnitStructure(
      unit,
      input.companyId,
      sourceKindValid ? input.cutoff.sourceKind : undefined,
      auditFiles,
      push,
    )
    if (subjectId !== null) {
      if (unitKeys.has(subjectId)) {
        push({ field: 'unitKey', code: 'duplicate_unit_key', severity: 'error', message: 'unitKey repetido no lote.' })
      }
      unitKeys.add(subjectId)
    }
    if (originKey !== null) {
      if (originKeys.has(originKey)) {
        push({ field: 'origin', code: 'duplicate_unit_origin_in_batch', severity: 'error', message: 'A mesma origem de unidade aparece duas vezes no lote.' })
      }
      originKeys.add(originKey)
    }

    const lookup = subjectId !== null ? lookups.unitLookups.get(subjectId) : undefined
    let suggestions: readonly OpeningStockSuggestion[] = []
    let suggestionTotalCount = 0
    let suggestionCountKind: OpeningCountKind = 'lower_bound'
    let suggestionCoverage: OpeningLookupCoverage = 'not_reviewed'
    let state: OpeningStockUnitReviewState

    if (!unit.selected) {
      state = 'excluded_from_selection'
      stock.unitsExcluded += 1
    } else if (unit.disposition === 'ignore') {
      state = 'ignored'
      stock.selectedUnits += 1
      stock.unitsIgnored += 1
    } else if (unit.disposition === 'keep_in_review') {
      state = 'kept_in_review'
      stock.selectedUnits += 1
      stock.unitsKeptInReview += 1
      pendingItems.push({
        pendingId: `unit:${subjectId}:review`,
        kind: 'unit_kept_in_review',
        status: 'open',
        blocksConfirmation: false,
        subjectId: subjectId ?? '',
        decisionId: null,
        message: 'Unidade mantida em revisão. Não vira estoque até decisão explícita.',
      })
    } else if (originKey !== null && existingOriginKeys.has(originKey)) {
      state = 'already_existing_same_origin'
      stock.selectedUnits += 1
      stock.unitsAlreadyExisting += 1
      push({ field: 'origin', code: 'already_existing_same_origin', severity: 'warning', message: 'Esta unidade já foi criada ou vinculada a partir da mesma origem. Nada é duplicado.' })
    } else {
      stock.selectedUnits += 1
      suggestions = lookup?.suggestions ?? []
      suggestionTotalCount = lookup?.totalCount ?? 0
      suggestionCountKind = lookup?.countKind ?? 'lower_bound'
      suggestionCoverage = lookup?.coverage ?? 'not_reviewed'
      let linkTarget: ExistingStockUnitSummary | undefined

      if (unit.disposition === 'create_physical_unit') {
        validateUnitValues(unit, referenceDate, limits, push)
        const serial = normalizeSerial(unit.serialNumber)
        if (serial !== null) {
          if (serials.has(serial)) {
            push({ field: 'serialNumber', code: 'serial_duplicate_in_batch', severity: 'error', message: 'Número de série repetido no lote.' })
          }
          serials.add(serial)
        }
        if (unit.linkTargetItemId !== null && unit.linkTargetItemId !== undefined) {
          push({ field: 'linkTargetItemId', code: 'link_target_not_allowed', severity: 'error', message: 'Vínculo só é aceito na disposição de vincular.' })
        }
        const serialMatches = suggestions.filter((suggestion) => suggestion.basis === 'serial_number')
        if (serialMatches.length > 0) {
          push({
            field: 'serialNumber',
            code: 'serial_already_registered',
            severity: 'error',
            message: `O número de série já está registrado em estoque físico (${serialMatches.map((match) => match.existingItemId).join(', ')}). Reconhecer a sugestão não cria outra unidade. Vincule a unidade existente ou mantenha em revisão.`,
          })
        }
        if (suggestionCoverage !== 'complete') {
          push({
            field: 'acknowledgedSuggestionItemIds',
            code: 'suggestion_coverage_incomplete',
            severity: 'error',
            message: `A busca de unidades existentes é incompleta (${describeCount(suggestionTotalCount, suggestionCountKind)} encontrada(s), ${suggestions.length} exibida(s), cobertura ${suggestionCoverage}). Criar como unidade nova fica bloqueado. Vincule ou mantenha em revisão.`,
          })
        } else {
          const acknowledged = new Set(unit.acknowledgedSuggestionItemIds ?? [])
          if (
            serialMatches.length === 0 &&
            suggestions.some((suggestion) => !acknowledged.has(suggestion.existingItemId))
          ) {
            push({ field: 'acknowledgedSuggestionItemIds', code: 'suggestion_not_acknowledged', severity: 'error', message: 'Há unidade existente sugerida. Reconheça todas ou vincule.' })
          }
        }
      } else if (unit.disposition === 'link_existing_unit') {
        validateUnitQuantity(unit, limits, push)
        // Peça reservada não vira vínculo: reserva e sinal dependem de decisão aberta (MIG03-RESERVED-UNITS).
        if (unit.status === 'reserved') {
          push({
            field: 'status',
            code: 'reserved_unit_pending_decision',
            severity: 'error',
            message: 'Unidade reservada na abertura depende de decisão sobre reserva e sinal. Mantenha em revisão ou ignore.',
            pendingDecisionId: 'MIG03-RESERVED-UNITS',
          })
        }
        const targetId = unit.linkTargetItemId?.trim() ?? ''
        const target = existingById.get(targetId)
        if (!targetId) {
          push({ field: 'linkTargetItemId', code: 'link_target_missing', severity: 'error', message: 'Informe a unidade existente do vínculo.' })
        } else if (!target || target.companyId !== input.companyId) {
          push({ field: 'linkTargetItemId', code: 'link_target_not_in_company', severity: 'error', message: 'A unidade do vínculo não pertence a esta empresa.' })
        } else if (!PHYSICAL_STATUS_SET.has(target.operationalStatus)) {
          push({ field: 'linkTargetItemId', code: 'link_target_not_physical', severity: 'error', message: 'A unidade do vínculo já saiu do estoque físico.' })
        } else if (target.openingUnitOriginKey !== null && target.openingUnitOriginKey !== originKey) {
          push({ field: 'linkTargetItemId', code: 'link_target_not_allowed', severity: 'error', message: 'A unidade já está ligada a outra origem de abertura.' })
        } else if (linkTargets.has(targetId)) {
          push({ field: 'linkTargetItemId', code: 'link_target_duplicated_in_batch', severity: 'error', message: 'A mesma unidade existente foi escolhida duas vezes no lote.' })
        } else {
          linkTarget = target
        }
        if (targetId) {
          linkTargets.add(targetId)
        }
      } else {
        push({ field: 'disposition', code: 'invalid_unit_key', severity: 'error', message: 'Disposição desconhecida.' })
      }

      const blocking = errors.filter((error) => error.severity === 'error')
      const blockedByDecision = blocking.some((error) => error.pendingDecisionId !== undefined)
      const onlyCode = (code: OpeningValidationCode): boolean =>
        blocking.length > 0 && blocking.every((error) => error.code === code)
      if (blockedByDecision) {
        state = 'pending_decision_blocked'
        stock.unitsBlocked += 1
        pendingItems.push({
          pendingId: `unit:${subjectId}:reserved`,
          kind: 'reserved_unit_decision',
          status: 'blocked_by_decision',
          blocksConfirmation: true,
          subjectId: subjectId ?? '',
          decisionId: 'MIG03-RESERVED-UNITS',
          message: 'Unidade reservada depende de decisão sobre reserva e sinal.',
        })
      } else if (onlyCode('suggestion_coverage_incomplete')) {
        state = 'candidate_coverage_incomplete'
        stock.unitsBlocked += 1
      } else if (onlyCode('suggestion_not_acknowledged')) {
        state = 'suggestion_unacknowledged'
        stock.unitsBlocked += 1
      } else if (blocking.length > 0) {
        state = 'validation_error'
        stock.unitsBlocked += 1
      } else if (unit.disposition === 'link_existing_unit') {
        state = 'ready_to_link'
        stock.unitsToLink += 1
      } else {
        state = 'ready_to_create'
        stock.unitsToCreate += 1
      }

      const countsAsNewStock =
        unit.disposition === 'create_physical_unit' &&
        (state === 'ready_to_create' ||
          state === 'pending_decision_blocked' ||
          state === 'suggestion_unacknowledged' ||
          state === 'candidate_coverage_incomplete')

      if (state === 'ready_to_link' && linkTarget) {
        // Eixo próprio: estado ATUAL do item. Nada da planilha é aplicado nem somado como novo.
        linkedUnits += 1
        linkedByStatus[linkTarget.operationalStatus] =
          (linkedByStatus[linkTarget.operationalStatus] ?? 0) + 1
        if (linkTarget.allocatedCostCents === null) {
          linkedCostUnknown += 1
        } else {
          linkedCostKnown += 1
          linkedKnownCost += BigInt(linkTarget.allocatedCostCents)
        }
        if (linkTarget.entryDate === null) {
          linkedDateUnknown += 1
        } else {
          linkedDateKnown += 1
        }
        const diffs: OpeningLinkedUnitDifference[] = []
        const compare = (
          field: OpeningLinkedUnitDifference['field'],
          sheetDisplay: string,
          currentDisplay: string,
        ): void => {
          if (sheetDisplay !== currentDisplay) {
            diffs.push({ unitKey: subjectId ?? '', itemId: linkTarget.itemId, field, sheetDisplay, currentDisplay })
          }
        }
        compare(
          'cost',
          describeSheetCost(unit.unitCost),
          linkTarget.allocatedCostCents === null ? 'desconhecido' : `${linkTarget.allocatedCostCents} centavos`,
        )
        compare('condition', String(unit.condition), linkTarget.condition)
        compare('status', String(unit.status), linkTarget.operationalStatus)
        compare('entryDate', describeSheetEntryDate(unit.entryDate), linkTarget.entryDate ?? 'desconhecida')
        if (diffs.length > 0) {
          linkedDifferences.push(...diffs)
          push({
            field: 'linkTargetItemId',
            code: 'link_value_differs_from_existing',
            severity: 'warning',
            message: `O vínculo não aplica valores da planilha. Diferem do item atual: ${diffs.map((diff) => diff.field).join(', ')}.`,
          })
        }
      }

      if (countsAsNewStock) {
        if (OPENING_STOCK_STATUSES.includes(unit.status)) {
          stock.byStatus[unit.status] += 1
        }
        if (unit.unitCost?.kind === 'declared' && isSafePositiveCents(unit.unitCost.cents, limits.maxUnitCostCents)) {
          stock.costKnownUnits += 1
          stock.knownCostAggregateCents += BigInt(unit.unitCost.cents)
        } else if (unit.unitCost?.kind === 'confirmed_zero' && unit.unitCost.confirmedByUser === true) {
          stock.costConfirmedZeroUnits += 1
        } else if (unit.unitCost?.kind === 'unknown') {
          stock.costUnknownUnits += 1
          pendingItems.push({
            pendingId: `unit:${subjectId}:cost`,
            kind: 'unit_cost_unknown',
            status: 'open',
            blocksConfirmation: false,
            subjectId: subjectId ?? '',
            decisionId: null,
            message: 'Custo desconhecido. Indicadores de custo ficam indisponíveis até o complemento.',
          })
        }
        const entry = unit.entryDate ? safeLegacyDate(unit.entryDate) : null
        if (entry?.precision === 'exact_date') {
          stock.entryDateExactUnits += 1
          stock.ageEligibleUnits += 1
        } else if (entry?.precision === 'month_only') {
          stock.entryDateMonthOnlyUnits += 1
          pendingItems.push({
            pendingId: `unit:${subjectId}:entry-month`,
            kind: 'unit_entry_date_month_only',
            status: 'open',
            blocksConfirmation: false,
            subjectId: subjectId ?? '',
            decisionId: null,
            message: 'Só o mês de entrada é conhecido. Fora de idade e giro.',
          })
        } else if (entry?.precision === 'unknown') {
          stock.entryDateUnknownUnits += 1
          pendingItems.push({
            pendingId: `unit:${subjectId}:entry-unknown`,
            kind: 'unit_entry_date_unknown',
            status: 'open',
            blocksConfirmation: false,
            subjectId: subjectId ?? '',
            decisionId: null,
            message: 'Data de entrada desconhecida. Fora de idade e giro.',
          })
        }
      }
    }

    unitEvaluations.push({
      unitKey: subjectId ?? '',
      state,
      canonicalUnitOriginKey: originKey,
      suggestions,
      suggestionTotalCount,
      suggestionCountKind,
      suggestionCoverage,
      errors,
    })
  }

  const known = stock.costKnownUnits + stock.costConfirmedZeroUnits
  const costed = known + stock.costUnknownUnits
  stock.costCoverage =
    costed === 0 ? 'none' : stock.costUnknownUnits === 0 ? 'complete' : known === 0 ? 'none' : 'partial'

  const linkedStock: OpeningLinkedStockEffectSummary = {
    linkedUnits,
    sheetValuesApplied: false,
    countedAsNewStock: false,
    byCurrentStatus: linkedByStatus,
    currentCostKnownUnits: linkedCostKnown,
    currentCostUnknownUnits: linkedCostUnknown,
    currentKnownCostAggregateCents: linkedKnownCost,
    currentCostCoverage:
      linkedUnits === 0
        ? 'none'
        : linkedCostUnknown === 0
          ? 'complete'
          : linkedCostKnown === 0
            ? 'none'
            : 'partial',
    currentEntryDateKnownUnits: linkedDateKnown,
    currentEntryDateUnknownUnits: linkedDateUnknown,
    differences: linkedDifferences,
  }

  // Saldos
  const balances = evaluateBalances(input.balances ?? [], limits)
  for (const summary of balances.summaries) {
    if (summary.state === 'missing') {
      pendingItems.push({
        pendingId: `balance:${summary.nature}:missing`,
        kind: 'balance_nature_missing',
        status: 'blocked_by_decision',
        blocksConfirmation: true,
        subjectId: summary.nature,
        decisionId: 'MIG03-PARTIAL-OPENING',
        message: 'Natureza de saldo ausente. Abertura parcial depende de decisão.',
      })
    }
  }

  // Sobreposição e mês atravessado
  const overlap = evaluateOverlapDecisions(
    lookups.overlap, historyDigest, input.overlapDecisions ?? [], limits,
  )
  for (const evaluation of overlap.summary.candidatePairs) {
    if (evaluation.state === 'unreconciled') {
      pendingItems.push({
        pendingId: `overlap:${evaluation.pair.pairKey}`,
        kind: 'overlap_unreconciled',
        status: 'open',
        blocksConfirmation: false,
        subjectId: evaluation.pair.pairKey,
        decisionId: null,
        message: 'Sem vínculo confirmado. O Painel confere os dois lados do corte.',
      })
    } else if (evaluation.state === 'pending_value_decision') {
      pendingItems.push({
        pendingId: `overlap:${evaluation.pair.pairKey}`,
        kind: 'overlap_value_divergence',
        status: 'blocked_by_decision',
        blocksConfirmation: false,
        subjectId: evaluation.pair.pairKey,
        decisionId: null,
        message: 'O Painel bloqueia os meses com vínculos de valores divergentes.',
      })
    }
  }
  const incompleteReviews = overlap.summary.legacyReviews.filter((review) => review.coverage !== 'complete')
  if (
    incompleteReviews.length > 0 ||
    historyDigest.legacyNotReviewedCount > 0 ||
    lookups.coverage.legacy !== 'complete' ||
    lookups.coverage.operational !== 'complete'
  ) {
    pendingItems.push({
      pendingId: 'overlap:coverage',
      kind: 'overlap_coverage_incomplete',
      status: 'open',
      blocksConfirmation: false,
      subjectId: 'overlap',
      decisionId: null,
      message: `Consulta de sobreposição incompleta (legado ${lookups.coverage.legacy}, operacional ${lookups.coverage.operational}, ${incompleteReviews.length} linha(s) legada(s) sem cobertura completa). Ausência de par não prova que não há sobreposição. Essas linhas ficam fora da prévia da abertura.`,
    })
  }

  const straddlingDecisions = input.straddlingMonthDecisions ?? []
  const straddlingMonths = referenceDate
    ? buildOpeningStraddlingMonths(historyDigest, straddlingDecisions)
    : []
  const straddlingErrors: OpeningFieldValidationError[] = []
  const decisionKeys = new Set<string>()
  const knownMonthKeys = new Set(
    straddlingMonths.map((month) => `${month.competenceYear}-${month.competenceMonth}`),
  )
  if (straddlingDecisions.length > limits.maxStraddlingDecisionsPerBatch) {
    straddlingErrors.push({ subjectId: null, subjectKind: 'batch', field: 'straddlingMonthDecisions', code: 'too_many_units', severity: 'error', message: 'Decisões de mês atravessado acima do limite.' })
  }
  for (const decision of straddlingDecisions) {
    const monthKey = `${decision.competenceYear}-${decision.competenceMonth}`
    const label = `${decision.competenceYear}-${String(decision.competenceMonth).padStart(2, '0')}`
    if (!knownMonthKeys.has(monthKey)) {
      straddlingErrors.push({ subjectId: label, subjectKind: 'straddling_month', field: 'competenceMonth', code: 'straddling_decision_unknown_month', severity: 'error', message: 'O mês informado não é atravessado pelo corte.' })
      continue
    }
    if (decisionKeys.has(monthKey)) {
      straddlingErrors.push({ subjectId: label, subjectKind: 'straddling_month', field: 'competenceMonth', code: 'straddling_decision_duplicated', severity: 'error', message: 'Há mais de uma decisão para o mesmo mês.' })
      continue
    }
    decisionKeys.add(monthKey)
    if (
      decision.decision.kind === 'explicit_reconciliation' &&
      (decision.decision.userConfirmed !== true || !decision.decision.reconciliationNote?.trim())
    ) {
      straddlingErrors.push({ subjectId: label, subjectKind: 'straddling_month', field: 'decision', code: 'straddling_reconciliation_not_confirmed', severity: 'error', message: 'A conciliação explícita exige confirmação e justificativa.' })
    }
  }
  for (const month of straddlingMonths) {
    const label = `${month.competenceYear}-${String(month.competenceMonth).padStart(2, '0')}`
    straddlingErrors.push({
      subjectId: label,
      subjectKind: 'straddling_month',
      field: 'competenceMonth',
      code: 'straddling_month_pending',
      severity: 'warning',
      message:
        month.status === 'pending_reconciliation'
          ? 'Mês de transição. O Painel verifica os dois lados do corte.'
          : 'Conciliação explícita registrada. O Painel confere os fatos atuais.',
    })
    pendingItems.push({
      pendingId: `straddling:${label}`,
      kind: 'straddling_month',
      status: month.status === 'explicitly_reconciled' ? 'resolved' : 'open',
      blocksConfirmation: false,
      subjectId: label,
      decisionId: null,
      message:
        month.status === 'explicitly_reconciled'
          ? 'Mês atravessado com conciliação explícita registrada.'
          : 'Mês de transição sem atestação na abertura. O Painel verifica os dois lados do corte.',
    })
  }
  for (const recordId of historyDigest.afterCutoff.recordIds) {
    straddlingErrors.push({ subjectId: recordId, subjectKind: 'batch', field: 'legacyRecord', code: 'legacy_record_after_cutoff', severity: 'warning', message: 'Registro legado posterior ao corte. Fica fora da abertura e do consolidado.' })
    pendingItems.push({
      pendingId: `legacy-after-cutoff:${recordId}`,
      kind: 'legacy_record_after_cutoff',
      status: 'open',
      blocksConfirmation: false,
      subjectId: recordId,
      decisionId: null,
      message: 'Registro legado posterior ao corte.',
    })
  }

  const consolidated = buildOpeningConsolidatedPreview({
    digest: historyDigest,
    overlap: overlap.summary,
    sourceCoverage: lookups.coverage,
  })

  const unitErrors = unitEvaluations.flatMap((evaluation) => evaluation.errors)
  const allErrors = [
    ...batchErrors,
    ...unitErrors,
    ...balances.errors,
    ...overlap.errors,
    ...straddlingErrors,
  ]
  const canConfirm = !allErrors.some((error) => error.severity === 'error')

  const resolvedCashCutoffContext = hasOpeningCashBalanceSelection(input)
    ? (context.cashCutoffContext ?? null)
    : null

  return {
    canConfirm,
    resolvedServerBusinessDate: serverDate,
    lookupCoverage: lookups.coverage,
    units: unitEvaluations,
    fieldErrors: allErrors.filter((error) => error.subjectKind !== 'batch'),
    batchErrors: allErrors.filter((error) => error.subjectKind === 'batch'),
    consolidatedPreview: consolidated,
    historyDigest,
    cashCutoffContext: resolvedCashCutoffContext,
    effectSummary: {
      referenceDate,
      stock,
      linkedStock,
      balances: balances.summaries,
      overlap: overlap.summary,
      straddlingMonths,
      nonEffects: OPENING_NON_EFFECTS,
    },
    pendingItems,
    pendingPolicies: OPENING_PENDING_POLICIES_SNAPSHOT,
  }
}

/**
 * Paridade com `internal.opening_review_has_cash_balance`: só deriva e vincula o contexto
 * do razão de caixa quando há saldo de caixa declarado ou zero confirmado no payload.
 */
export function hasOpeningCashBalanceSelection(input: ReviewOpeningInput): boolean {
  return input.balances.some(
    (balance) =>
      balance.nature === 'cash' &&
      (balance.amount.kind === 'declared' ||
        (balance.amount.kind === 'confirmed_zero' && balance.amount.confirmedByUser === true)),
  )
}

// ---------------------------------------------------------------------------
// Hashes (mesmo padrão canônico da MIG-02)
// ---------------------------------------------------------------------------

function sortedBy<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  return [...items].sort((a, b) => compareUnicodeCodePoints(keyOf(a), keyOf(b)))
}

function canonicalDate(date: LegacyBusinessDate): Record<string, unknown> {
  return {
    precision: date.precision,
    businessDate: date.businessDate,
    competenceYear: date.competenceYear,
    competenceMonth: date.competenceMonth,
  }
}

function canonicalOrigin(origin: OpeningUnitOrigin): Record<string, unknown> {
  return origin.kind === 'manual_entry'
    ? { ...origin }
    : { ...origin, contentSha256: origin.contentSha256.toLowerCase() }
}

function buildCanonicalOpeningContent(input: ReviewOpeningInput): Record<string, unknown> {
  return {
    contractVersion: OPENING_CONTRACT_VERSION,
    companyId: input.companyId,
    cutoff: {
      referenceDate: input.cutoff.referenceDate,
      sourceKind: input.cutoff.sourceKind,
      sourceDescription: input.cutoff.sourceDescription,
    },
    auditFiles: sortedBy(
      input.auditFiles.map((file) => ({
        fileName: file.fileName,
        contentSha256: file.contentSha256.trim().toLowerCase(),
        sheetName: file.sheetName,
        sheetIndex: file.sheetIndex,
        mappingVersion: file.mappingVersion,
        preparedAt: file.preparedAt,
      })),
      (file) => canonicalJsonStringify(file),
    ),
    unselectedCandidateUnitsCount: input.unselectedCandidateUnitsCount,
    stockUnits: sortedBy(input.stockUnits, (unit) => unit.unitKey).map((unit) => ({
      unitKey: unit.unitKey,
      rowId: unit.rowId,
      origin: canonicalOrigin(unit.origin),
      declaredRowQuantity: unit.declaredRowQuantity,
      provenance:
        unit.provenance === null
          ? null
          : {
              fileName: unit.provenance.fileName,
              contentSha256: unit.provenance.contentSha256.toLowerCase(),
              sheetName: unit.provenance.sheetName,
              sheetIndex: unit.provenance.sheetIndex,
              rowNumber: unit.provenance.rowNumber,
              mappingVersion: unit.provenance.mappingVersion,
              preparedAt: unit.provenance.preparedAt,
            },
      selected: unit.selected,
      disposition: unit.disposition,
      original: unit.original,
      title: unit.title,
      category: unit.category,
      condition: unit.condition,
      status: unit.status,
      unitCost: unit.unitCost,
      entryDate: canonicalDate(unit.entryDate),
      listedPriceCents: unit.listedPriceCents,
      serialNumber: unit.serialNumber,
      acknowledgedSuggestionItemIds: [...unit.acknowledgedSuggestionItemIds].sort(
        compareUnicodeCodePoints,
      ),
      linkTargetItemId: unit.linkTargetItemId,
      notes: unit.notes,
    })),
    balances: sortedBy(input.balances, (balance) => balance.nature).map((balance) => ({
      nature: balance.nature,
      amount: balance.amount,
      conferredByUser: balance.conferredByUser,
      conferenceNote: balance.conferenceNote,
      breakdown:
        balance.breakdown === null
          ? null
          : sortedBy(balance.breakdown, (item) => item.itemKey).map((item) => ({
              itemKey: item.itemKey,
              label: item.label,
              counterpartyLabel: item.counterpartyLabel,
              amountCents: item.amountCents,
              dueDate: canonicalDate(item.dueDate),
            })),
    })),
    overlapDecisions: sortedBy(input.overlapDecisions, (decision) => decision.pairKey).map((decision) => ({
      pairKey: decision.pairKey,
      decision: decision.decision,
      acknowledgedPairKeys: [...decision.acknowledgedPairKeys].sort(compareUnicodeCodePoints),
      note: decision.note,
    })),
    straddlingMonthDecisions: sortedBy(
      input.straddlingMonthDecisions,
      (decision) => `${decision.competenceYear}-${String(decision.competenceMonth).padStart(2, '0')}`,
    ).map((decision) => ({
      competenceYear: decision.competenceYear,
      competenceMonth: decision.competenceMonth,
      decision: decision.decision,
    })),
  }
}

export function serializeCanonicalOpeningBatch(input: ReviewOpeningInput): string {
  return canonicalJsonStringify(buildCanonicalOpeningContent(input))
}

export async function computeOpeningContentHash(input: ReviewOpeningInput): Promise<string> {
  return computeSha256Hex(new TextEncoder().encode(serializeCanonicalOpeningBatch(input)))
}

/**
 * Hash do PEDIDO (idempotência): conteúdo + `expectedReviewVersion` + `userConfirmedEffect`.
 * Separado do contexto do servidor, como na MIG-02: o mesmo pedido reenviado após o commit
 * tem o mesmo hash, mesmo com o estado do banco já alterado pela própria confirmação.
 */
export function serializeCanonicalOpeningCommandRequest(input: ConfirmOpeningInput): string {
  return canonicalJsonStringify({
    commandType: 'confirm_opening' as const,
    expectedReviewVersion: input.expectedReviewVersion.trim().toLowerCase(),
    userConfirmedEffect: input.userConfirmedEffect,
    content: buildCanonicalOpeningContent(input),
  })
}

export async function computeOpeningCommandRequestHash(input: ConfirmOpeningInput): Promise<string> {
  return computeSha256Hex(new TextEncoder().encode(serializeCanonicalOpeningCommandRequest(input)))
}

function canonicalContextLegacyRecord(record: ExistingLegacyRecordSummary): Record<string, unknown> {
  return {
    recordId: record.recordId,
    recordKind: record.recordKind,
    canonicalOriginKey: record.canonicalOriginKey,
    contentSha256: record.provenance.contentSha256.toLowerCase(),
    fileName: record.provenance.fileName,
    sheetName: record.provenance.sheetName,
    rowNumber: record.provenance.rowNumber,
    mappingVersion: record.provenance.mappingVersion,
    productOrLabel: record.productOrLabel,
    competence: canonicalDate(record.competence),
    quantity: record.quantity,
    unitCostCents: record.unitCostCents,
    unitSalePriceCents: record.unitSalePriceCents,
    totalCostCents: record.totalCostCents,
    totalRevenueCents: record.totalRevenueCents,
    expenseAmountCents: record.expenseAmountCents,
    expensePercentBasisPoints: record.expensePercentBasisPoints,
  }
}

/**
 * Vincula a versão da revisão a TUDO o que o servidor leu e que muda o resultado ou o efeito
 * exibido: dia de negócio e fuso, abertura existente, critérios e tetos de detecção, cobertura
 * declarada de cada consulta, estado completo das unidades sugeridas ou alvo de vínculo
 * (custo, data, condição, situação, série, origem), TODAS as vendas legadas e operacionais da
 * empresa com seus valores (a prévia consolidada soma esses valores), pares candidatos com
 * comparações exibidas, cobertura por linha legada e meses atravessados. Qualquer mudança
 * (um valor de candidato, uma venda nova sem candidato, uma versão de mapeamento) altera o
 * hash. Listas entram em ordem canônica, independente da ordem de leitura.
 *
 * Uso obrigatório no primeiro commit: o servidor recomputa este hash DENTRO da transação,
 * com o mesmo contexto lido sob trava, e só prossegue se for igual ao da `expectedReviewVersion`.
 * Em replay de comando já confirmado o hash NÃO é recomputado nem comparado.
 */
export async function computeBaseOpeningReviewContextHash(
  input: ReviewOpeningInput,
  context: OpeningServerValidationContext,
): Promise<string> {
  const lookups = resolveOpeningLookups(input, context)
  const existingUnits = context.existingStockUnits ?? []
  const referencedItemIds = new Set<string>()
  const unitLookups = sortedBy([...lookups.unitLookups.entries()], ([unitKey]) => unitKey).map(
    ([unitKey, lookup]) => {
      lookup.suggestions.forEach((suggestion) => referencedItemIds.add(suggestion.existingItemId))
      return {
        unitKey,
        coverage: lookup.coverage,
        totalCount: lookup.totalCount,
        countKind: lookup.countKind,
        suggestions: lookup.suggestions.map((suggestion) => [suggestion.existingItemId, suggestion.basis]),
      }
    },
  )
  for (const unit of input.stockUnits) {
    if (unit.linkTargetItemId) {
      referencedItemIds.add(unit.linkTargetItemId)
    }
  }
  const referencedUnits = sortedBy(
    existingUnits.filter((unit) => referencedItemIds.has(unit.itemId)),
    (unit) => unit.itemId,
  ).map((unit) => ({
    itemId: unit.itemId,
    companyId: unit.companyId,
    sku: unit.sku,
    title: unit.title,
    condition: unit.condition,
    operationalStatus: unit.operationalStatus,
    serialNumber: unit.serialNumber,
    allocatedCostCents: unit.allocatedCostCents,
    entryDate: unit.entryDate,
    version: unit.version,
    openingUnitOriginKey: unit.openingUnitOriginKey,
  }))
  const digest = lookups.historyDigest
  function serializeBucket(bucket: OpeningHistoryDigest['operational']) {
    return {
      ...bucket,
      revenueAggregateCents: bucket.revenueAggregateCents.toString(),
      costAggregateCents: bucket.costAggregateCents.toString(),
    }
  }

  const effectiveCashCutoffContext = hasOpeningCashBalanceSelection(input)
    ? (context.cashCutoffContext ?? null)
    : null

  const canonical = canonicalJsonStringify({
    contractVersion: OPENING_CONTRACT_VERSION,
    detectionCriteriaVersion: OPENING_DETECTION_CRITERIA_VERSION,
    serverBusinessDate: context.serverBusinessDate ?? null,
    serverTimezone: context.serverTimezone ?? null,
    cashCutoffContext: effectiveCashCutoffContext
      ? {
          referenceDate: effectiveCashCutoffContext.referenceDate,
          cutoffSemantics: effectiveCashCutoffContext.cutoffSemantics,
          entryCount: effectiveCashCutoffContext.entryCount,
          inflowsCents: effectiveCashCutoffContext.inflowsCents.toString(),
          outflowsCents: effectiveCashCutoffContext.outflowsCents.toString(),
        }
      : null,
    existingOpening: context.existingOpening
      ? {
          openingId: context.existingOpening.openingId,
          companyId: context.existingOpening.companyId,
          referenceDate: context.existingOpening.referenceDate,
        }
      : null,
    coverage: lookups.coverage,
    limits: {
      maxSuggestionsPerUnit: lookups.limits.maxSuggestionsPerUnit,
      maxOverlapPairsPerLegacyRecord: lookups.limits.maxOverlapPairsPerLegacyRecord,
      maxOverlapLegacyReviews: lookups.limits.maxOverlapLegacyReviews,
      maxAcknowledgedCandidatesPerPair: lookups.limits.maxAcknowledgedCandidatesPerPair,
      maxStraddlingRecordIds: lookups.limits.maxStraddlingRecordIds,
      maxAfterCutoffRecordIds: lookups.limits.maxAfterCutoffRecordIds,
    },
    unitLookups,
    referencedUnits,
    legacyRecords: sortedBy(lookups.legacyRecords, (record) => record.recordId).map(
      canonicalContextLegacyRecord,
    ),
    operationalSales: sortedBy(lookups.operationalSales, (sale) => sale.saleId).map((sale) => ({
      saleId: sale.saleId,
      businessDate: sale.businessDate,
      itemTitles: [...sale.itemTitles].sort(compareUnicodeCodePoints),
      totalRevenueCents: sale.totalRevenueCents,
      totalCostCents: sale.totalCostCents,
    })),
    overlapPairs: lookups.overlap.pairs.map((pair) => ({
      pairKey: pair.pairKey,
      basis: [...pair.basis].sort(compareUnicodeCodePoints),
      valuesDiverge: pair.valuesDiverge,
      fieldComparisons: pair.fieldComparisons,
    })),
    legacyReviews: lookups.overlap.legacyReviews,
    historyFingerprints: context.historyContext
      ? [context.historyContext.legacyFingerprint, context.historyContext.operationalFingerprint]
      : null,
    historyDigest: {
      ...digest,
      operational: serializeBucket(digest.operational),
      legacyVerifiedNoCandidate: serializeBucket(digest.legacyVerifiedNoCandidate),
      straddling: {
        ...digest.straddling,
        recordIds: [...digest.straddling.recordIds].sort(compareUnicodeCodePoints),
      },
      afterCutoff: {
        ...digest.afterCutoff,
        recordIds: [...digest.afterCutoff.recordIds].sort(compareUnicodeCodePoints),
      },
    },
  })
  return computeSha256Hex(new TextEncoder().encode(canonical))
}

const COMPETENCE_MONTH_PATTERN = /^(?:19[7-9]\d|20\d\d|2100)-(?:0[1-9]|1[0-2])$/
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/

/**
 * Validação estrita da base mensal: forma exata, sem chaves a mais, digest SHA-256 em hex
 * minúsculo, competência inicial `YYYY-MM` (1970–2100) e 1 a 120 meses. Lança `RangeError`.
 */
export function assertValidOpeningMonthlyHistoryProof(
  value: unknown,
): asserts value is OpeningMonthlyHistoryProof {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new RangeError('monthlyHistoryProof não é um objeto.')
  }
  const raw = value as Record<string, unknown>
  const keys = Object.keys(raw).sort()
  const expect = (expected: readonly string[]): void => {
    if (keys.length !== expected.length || keys.some((key, index) => key !== [...expected].sort()[index])) {
      throw new RangeError('monthlyHistoryProof tem chaves fora do contrato.')
    }
  }
  if (raw.status === 'empty' || raw.status === 'unavailable') {
    expect(['status'])
    return
  }
  if (raw.status !== 'available') {
    throw new RangeError('monthlyHistoryProof.status desconhecido.')
  }
  expect(['status', 'sourceMonthsDigest', 'windowFromMonth', 'monthCount'])
  if (typeof raw.sourceMonthsDigest !== 'string' || !SHA256_HEX_PATTERN.test(raw.sourceMonthsDigest)) {
    throw new RangeError('monthlyHistoryProof.sourceMonthsDigest não é SHA-256 hex minúsculo.')
  }
  if (typeof raw.windowFromMonth !== 'string' || !COMPETENCE_MONTH_PATTERN.test(raw.windowFromMonth)) {
    throw new RangeError('monthlyHistoryProof.windowFromMonth não é uma competência YYYY-MM.')
  }
  if (
    typeof raw.monthCount !== 'number' ||
    !Number.isSafeInteger(raw.monthCount) ||
    raw.monthCount < 1 ||
    raw.monthCount > OPENING_MONTHLY_HISTORY_PROOF_MAX_MONTHS
  ) {
    throw new RangeError('monthlyHistoryProof.monthCount fora de 1..120.')
  }
}

/**
 * Hash do contexto da revisão. Sem `context.monthlyHistoryProof` devolve EXATAMENTE o hash base
 * (v4 anterior). Com ela, estende por composição:
 * `SHA-256(canonicalJsonStringify({ baseReviewContextHash, monthlyHistoryProof }))`.
 */
export async function computeOpeningReviewContextHash(
  input: ReviewOpeningInput,
  context: OpeningServerValidationContext,
): Promise<string> {
  const baseReviewContextHash = await computeBaseOpeningReviewContextHash(input, context)
  if (context.monthlyHistoryProof === undefined) {
    return baseReviewContextHash
  }
  assertValidOpeningMonthlyHistoryProof(context.monthlyHistoryProof)
  return computeSha256Hex(
    new TextEncoder().encode(
      canonicalJsonStringify({ baseReviewContextHash, monthlyHistoryProof: context.monthlyHistoryProof }),
    ),
  )
}

/**
 * Revisão completa (avaliação + hashes + versão), como o servidor a recomputa sob trava.
 */
export async function buildReviewOpeningResult(
  input: ReviewOpeningInput,
  context: OpeningServerValidationContext = {},
): Promise<ReviewOpeningResult> {
  const evaluation = evaluateOpeningReview(input, context)
  const contentHash = await computeOpeningContentHash(input)
  const reviewContextHash = await computeOpeningReviewContextHash(input, context)
  return {
    ...evaluation,
    contractVersion: OPENING_CONTRACT_VERSION,
    contentHash,
    reviewContextHash,
    reviewVersion: composeMigrationReviewVersion(contentHash, reviewContextHash),
    ...(context.monthlyHistoryProof !== undefined ? { monthlyHistoryProof: context.monthlyHistoryProof } : {}),
  }
}

// ---------------------------------------------------------------------------
// Máquina de estados do comando idempotente (mesma ordem da MIG-02)
// ---------------------------------------------------------------------------

export interface StoredOpeningCommandSnapshot {
  readonly companyId: string
  readonly commandType: OpeningCommandType
  readonly idempotencyKey: string
  readonly requestHash: string
  readonly actorUserId: string
  readonly status: 'in_progress' | 'completed' | 'abandoned'
  readonly executionId: string
  readonly receipt: ConfirmOpeningResult | null
}

export type OpeningIdempotentDecision =
  | { readonly decision: 'unauthorized'; readonly code: 'session_expired' | 'forbidden' }
  | { readonly decision: 'validation_failed'; readonly code: 'missing_idempotency_key' | 'effect_confirmation_required' | 'review_version_mismatch' | 'forbidden_server_field'; readonly currentReviewVersion?: string; readonly message: string }
  | { readonly decision: 'replay_completed'; readonly executionId: string; readonly receipt: ConfirmOpeningResult }
  | { readonly decision: 'in_progress'; readonly message: string }
  | { readonly decision: 'command_abandoned'; readonly message: string }
  | { readonly decision: 'idempotency_conflict'; readonly message: string }
  | { readonly decision: 'concurrent_conflict_detected'; readonly currentReviewVersion: string; readonly liveReview: ReviewOpeningResult; readonly message: string }
  | { readonly decision: 'review_blocked'; readonly liveReview: ReviewOpeningResult; readonly message: string }
  | { readonly decision: 'execute_new'; readonly requestHash: string; readonly liveReview: ReviewOpeningResult }

/**
 * Ordem obrigatória no servidor:
 * 1. autorização (sessão + vínculo `owner`);
 * 2. estrutura do pedido e `requestHash`;
 * 3. replay ANTES de reler o estado vivo: `completed` com mesmo `requestHash` e mesmo ator
 *    devolve o recibo original. O `reviewContextHash` NÃO é recomputado nem presumido novo,
 *    porque a própria confirmação alterou o estado lido;
 * 4. só na chave inédita: recomputar `liveReview` DENTRO da transação, sob trava, com o mesmo
 *    contexto que será gravado, e comparar `contentHash` e `reviewContextHash` da versão
 *    esperada. Divergência recusa sem gravar. Aprovado, `execute_new` grava na mesma transação.
 */
export async function evaluateOpeningIdempotentCommand(params: {
  readonly input: ConfirmOpeningInput
  readonly existingCommands: readonly StoredOpeningCommandSnapshot[]
  readonly serverContext: OpeningServerValidationContext
}): Promise<OpeningIdempotentDecision> {
  const auth = evaluateOpeningAuthorization(params.serverContext)
  if (!auth.ok) {
    return { decision: 'unauthorized', code: auth.code }
  }
  if (findForbiddenOpeningPayloadKeys(params.input).length > 0) {
    return {
      decision: 'validation_failed',
      code: 'forbidden_server_field',
      message: 'O pedido contém campos reservados ao servidor.',
    }
  }
  const key = params.input.idempotencyKey?.trim() ?? ''
  if (key.length === 0) {
    return { decision: 'validation_failed', code: 'missing_idempotency_key', message: 'Confirmação exige chave de idempotência não vazia.' }
  }
  if (params.input.userConfirmedEffect !== true) {
    return { decision: 'validation_failed', code: 'effect_confirmation_required', message: 'Confirme que revisou o efeito da abertura antes de efetivar.' }
  }
  const parsedExpected = parseMigrationReviewVersion(params.input.expectedReviewVersion ?? '')
  if (!parsedExpected) {
    return { decision: 'validation_failed', code: 'review_version_mismatch', message: 'Versão de revisão inválida ou ausente. Execute a revisão antes de confirmar.' }
  }

  const requestHash = await computeOpeningCommandRequestHash(params.input)
  const existing = params.existingCommands.find(
    (command) =>
      command.companyId.trim() === params.input.companyId.trim() &&
      command.commandType === 'confirm_opening' &&
      command.idempotencyKey.trim() === key,
  )
  if (existing) {
    if (existing.status === 'abandoned') {
      return { decision: 'command_abandoned', message: 'Esta chave foi encerrada definitivamente. Gere nova revisão para enviar de novo.' }
    }
    if (existing.status === 'in_progress') {
      return { decision: 'in_progress', message: 'A confirmação ainda está em processamento. Consulte o resultado novamente.' }
    }
    if (existing.requestHash !== requestHash || existing.actorUserId !== auth.actorUserId) {
      return { decision: 'idempotency_conflict', message: 'A chave já foi usada para outro conteúdo, versão de revisão ou usuário. Faça nova revisão com nova chave.' }
    }
    if (!existing.receipt) {
      return { decision: 'in_progress', message: 'Recibo imutável ainda não disponível. Consulte novamente.' }
    }
    return {
      decision: 'replay_completed',
      executionId: existing.executionId,
      receipt: { ...existing.receipt, replayed: true },
    }
  }

  const liveReview = await buildReviewOpeningResult(params.input, params.serverContext)
  if (parsedExpected.contentHash !== liveReview.contentHash) {
    return {
      decision: 'validation_failed',
      code: 'review_version_mismatch',
      currentReviewVersion: liveReview.reviewVersion,
      message: 'O conteúdo revisado mudou desde a última revisão. Refaça a revisão antes de confirmar.',
    }
  }
  if (parsedExpected.reviewContextHash !== liveReview.reviewContextHash) {
    return {
      decision: 'concurrent_conflict_detected',
      currentReviewVersion: liveReview.reviewVersion,
      liveReview,
      message: 'O estado do servidor mudou desde a revisão (valores, vendas, unidades, cobertura, critérios ou dia de negócio). Atualize a revisão antes de confirmar.',
    }
  }
  if (!liveReview.canConfirm) {
    return {
      decision: 'review_blocked',
      liveReview,
      message: 'A abertura ainda tem erros de validação, cobertura incompleta ou decisão aberta que bloqueia.',
    }
  }
  return { decision: 'execute_new', requestHash, liveReview }
}

export { composeMigrationReviewVersion as composeOpeningReviewVersion }
