import type { SupabaseClient } from '@supabase/supabase-js'
import {
  parseAggregateMoneyCents,
  parseMoneyCents,
  parseOptionalMoneyCents,
  type ItemCondition,
  type ItemOperationalStatus,
} from '../domain/contracts'
import {
  assertValidOpeningMonthlyHistoryProof,
  buildOpeningConsolidatedPreview,
  buildReviewOpeningResult,
} from './openingDomain'
import {
  OPENING_CONTRACT_VERSION,
  OPENING_LEGACY_CONTRACT_VERSION,
  type ConfirmOpeningInput,
  type ConfirmOpeningResult,
  type ExistingStockUnitSummary,
  type MigrationOpeningReviewService,
  type MigrationOpeningService,
  type OpeningCashCutoffContext,
  type OpeningCommandAbandonResult,
  type OpeningCommandCheckResult,
  type OpeningCommandType,
  type OpeningFieldValidationError,
  type OpeningHistoryDigest,
  type OpeningLookupCoverageDeclaration,
  type OpeningMonthlyHistoryProof,
  type OpeningSupabaseServiceOptions,
  type OpeningOverlapPairState,
  type OpeningPendingItem,
  type OpeningPersistedContractVersion,
  type OpeningReceiptCounters,
  type OpeningReceiptNonEffects,
  type OpeningSourceKind,
  type OpeningStraddlingMonthStatus,
  type OpeningUnitOutcome,
  type PersistedOpeningCashCutoffEvidence,
  type PersistedOpeningState,
  type OpeningCountKind,
  type OpeningErrorCode,
  type OpeningHistoryBucket,
  type OpeningHistoryContext,
  type OpeningLegacyCutoffPosition,
  type OpeningLegacyOverlapReview,
  type OpeningLegacyOverlapStatus,
  type OpeningLookupCoverage,
  type OpeningOverlapCandidatePair,
  type OpeningServerValidationContext,
  type OpeningServiceResult,
  type OpeningStateSnapshot,
  type OpeningUnitLookupResult,
  type OverlapSimilarityBasis,
  type ReviewOpeningInput,
  type ReviewOpeningResult,
} from './openingTypes'

/**
 * Serviço somente leitura da abertura (MIG-03).
 *
 * O servidor autoriza o owner, lê o estado da empresa e calcula os hashes. As regras por
 * campo rodam uma única vez, no domínio puro, sobre o contexto devolvido. O serviço recalcula
 * os dois hashes e só entrega a revisão quando são iguais aos do servidor: um campo perdido
 * no transporte ou uma divergência de critério nunca vira prévia.
 */

/** Resposta fora do contrato. Nunca é completada com valor presumido. */
class InvalidOpeningResponseError extends Error {}

type JsonRecord = Readonly<Record<string, unknown>>

function record(value: unknown, path: string): JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new InvalidOpeningResponseError(`${path} não é um objeto.`)
  }
  return value as JsonRecord
}

function list<T>(value: unknown, path: string, parse: (item: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) {
    throw new InvalidOpeningResponseError(`${path} não é uma lista.`)
  }
  return value.map((item, index) => parse(item, `${path}[${index}]`))
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string') {
    throw new InvalidOpeningResponseError(`${path} não é texto.`)
  }
  return value
}

function optionalText(value: unknown, path: string): string | null {
  return value === null ? null : text(value, path)
}

function count(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new InvalidOpeningResponseError(`${path} não é uma contagem.`)
  }
  return value
}

function flag(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') {
    throw new InvalidOpeningResponseError(`${path} não é booleano.`)
  }
  return value
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (!allowed.includes(value as T)) {
    throw new InvalidOpeningResponseError(`${path} tem valor desconhecido.`)
  }
  return value as T
}

const COVERAGES: readonly OpeningLookupCoverage[] = ['complete', 'partial_bounded', 'not_reviewed']
const COUNT_KINDS: readonly OpeningCountKind[] = ['exact', 'lower_bound']
const POSITIONS: readonly OpeningLegacyCutoffPosition[] = ['before_cutoff', 'straddling_month', 'after_cutoff']
const OVERLAP_STATUSES: readonly OpeningLegacyOverlapStatus[] = ['has_candidates', 'candidates_truncated']
const OVERLAP_BASES: readonly OverlapSimilarityBasis[] = ['same_month_same_revenue', 'same_month_similar_label']

function parseUnitLookup(value: unknown, path: string): OpeningUnitLookupResult {
  const raw = record(value, path)
  return {
    unitKey: text(raw.unitKey, `${path}.unitKey`),
    totalCount: count(raw.totalCount, `${path}.totalCount`),
    countKind: oneOf(raw.countKind, COUNT_KINDS, `${path}.countKind`),
    coverage: oneOf(raw.coverage, COVERAGES, `${path}.coverage`),
    suggestions: list(raw.suggestions, `${path}.suggestions`, (item, itemPath) => {
      const suggestion = record(item, itemPath)
      return {
        existingItemId: text(suggestion.existingItemId, `${itemPath}.existingItemId`),
        basis: oneOf(suggestion.basis, ['serial_number', 'title_and_condition'] as const, `${itemPath}.basis`),
      }
    }),
  }
}

function parseStockUnit(value: unknown, path: string): ExistingStockUnitSummary {
  const raw = record(value, path)
  return {
    itemId: text(raw.itemId, `${path}.itemId`),
    companyId: text(raw.companyId, `${path}.companyId`),
    sku: text(raw.sku, `${path}.sku`),
    title: text(raw.title, `${path}.title`),
    condition: text(raw.condition, `${path}.condition`) as ItemCondition,
    operationalStatus: text(raw.operationalStatus, `${path}.operationalStatus`) as ItemOperationalStatus,
    serialNumber: optionalText(raw.serialNumber, `${path}.serialNumber`),
    version: count(raw.version, `${path}.version`),
    allocatedCostCents: parseOptionalMoneyCents(raw.allocatedCostCents as number | null),
    entryDate: optionalText(raw.entryDate, `${path}.entryDate`),
    openingUnitOriginKey: optionalText(raw.openingUnitOriginKey, `${path}.openingUnitOriginKey`),
  }
}

function parsePair(value: unknown, path: string): OpeningOverlapCandidatePair {
  const raw = record(value, path)
  return {
    pairKey: text(raw.pairKey, `${path}.pairKey`),
    legacyRecordId: text(raw.legacyRecordId, `${path}.legacyRecordId`),
    operationalSaleId: text(raw.operationalSaleId, `${path}.operationalSaleId`),
    basis: list(raw.basis, `${path}.basis`, (item, itemPath) => oneOf(item, OVERLAP_BASES, itemPath)),
    valuesDiverge: flag(raw.valuesDiverge, `${path}.valuesDiverge`),
    fieldComparisons: list(raw.fieldComparisons, `${path}.fieldComparisons`, (item, itemPath) => {
      const comparison = record(item, itemPath)
      return {
        field: text(comparison.field, `${itemPath}.field`),
        label: text(comparison.label, `${itemPath}.label`),
        incomingDisplay: text(comparison.incomingDisplay, `${itemPath}.incomingDisplay`),
        existingDisplay: text(comparison.existingDisplay, `${itemPath}.existingDisplay`),
        comparison: oneOf(comparison.comparison, ['equal', 'different'] as const, `${itemPath}.comparison`),
      }
    }),
  }
}

function parseLegacyReview(value: unknown, path: string): OpeningLegacyOverlapReview {
  const raw = record(value, path)
  return {
    legacyRecordId: text(raw.legacyRecordId, `${path}.legacyRecordId`),
    coverage: oneOf(raw.coverage, COVERAGES, `${path}.coverage`),
    totalCandidateCount: count(raw.totalCandidateCount, `${path}.totalCandidateCount`),
    countKind: oneOf(raw.countKind, COUNT_KINDS, `${path}.countKind`),
    shownCandidateCount: count(raw.shownCandidateCount, `${path}.shownCandidateCount`),
    status: oneOf(raw.status, OVERLAP_STATUSES, `${path}.status`),
    position: oneOf(raw.position, POSITIONS, `${path}.position`),
    legacyTotalRevenueCents: parseOptionalMoneyCents(raw.legacyTotalRevenueCents as number | null),
    legacyTotalCostCents: parseOptionalMoneyCents(raw.legacyTotalCostCents as number | null),
  }
}

function parseBucket(value: unknown, path: string): OpeningHistoryBucket {
  const raw = record(value, path)
  return {
    count: count(raw.count, `${path}.count`),
    revenueKnownCount: count(raw.revenueKnownCount, `${path}.revenueKnownCount`),
    revenueAggregateCents: parseAggregateMoneyCents(text(raw.revenueAggregateCents, `${path}.revenueAggregateCents`)),
    costKnownCount: count(raw.costKnownCount, `${path}.costKnownCount`),
    costAggregateCents: parseAggregateMoneyCents(text(raw.costAggregateCents, `${path}.costAggregateCents`)),
  }
}

function parseRecordSlice(raw: JsonRecord, path: string) {
  return {
    recordCount: count(raw.recordCount, `${path}.recordCount`),
    recordIds: list(raw.recordIds, `${path}.recordIds`, text),
    recordIdsTruncated: flag(raw.recordIdsTruncated, `${path}.recordIdsTruncated`),
    salesWithoutCandidatesCount: count(raw.salesWithoutCandidatesCount, `${path}.salesWithoutCandidatesCount`),
  }
}

function parseHistoryContext(value: unknown): OpeningHistoryContext {
  const raw = record(value, 'historyContext')
  return {
    legacyFingerprint: text(raw.legacyFingerprint, 'legacyFingerprint'),
    operationalFingerprint: text(raw.operationalFingerprint, 'operationalFingerprint'),
    digest: parseHistoryDigest(raw.digest),
  }
}

function parseHistoryDigest(value: unknown): OpeningHistoryDigest {
  const digest = record(value, 'digest')
  const straddling = record(digest.straddling, 'digest.straddling')
  return {
      operational: parseBucket(digest.operational, 'digest.operational'),
      operationalSalesWithAdjustmentsCount: count(
        digest.operationalSalesWithAdjustmentsCount,
        'digest.operationalSalesWithAdjustmentsCount',
      ),
      legacyVerifiedNoCandidate: parseBucket(digest.legacyVerifiedNoCandidate, 'digest.legacyVerifiedNoCandidate'),
      legacyNotReviewedCount: count(digest.legacyNotReviewedCount, 'digest.legacyNotReviewedCount'),
      straddling: {
        competenceYear:
          straddling.competenceYear === null ? null : count(straddling.competenceYear, 'straddling.competenceYear'),
        competenceMonth:
          straddling.competenceMonth === null ? null : count(straddling.competenceMonth, 'straddling.competenceMonth'),
        ...parseRecordSlice(straddling, 'digest.straddling'),
      },
      afterCutoff: parseRecordSlice(record(digest.afterCutoff, 'digest.afterCutoff'), 'digest.afterCutoff'),
  }
}

/**
 * Base mensal opcional. Hidratação estrita: a chave só existe se o pedido a solicitou; `null`,
 * status desconhecido, chave a mais ou digest/competência/contagem inválidos recusam a resposta.
 */
function parseMonthlyHistoryProof(value: unknown): OpeningMonthlyHistoryProof {
  const raw = record(value, 'monthlyHistoryProof')
  try {
    assertValidOpeningMonthlyHistoryProof(raw)
  } catch (error) {
    throw new InvalidOpeningResponseError(error instanceof Error ? error.message : 'monthlyHistoryProof inválido.')
  }
  return raw as unknown as OpeningMonthlyHistoryProof
}

function parseServerContext(
  value: unknown,
  options: OpeningSupabaseServiceOptions = {},
): OpeningServerValidationContext {
  const raw = record(value, 'context')
  const hasMonthlyProof = Object.prototype.hasOwnProperty.call(raw, 'monthlyHistoryProof')
  if (hasMonthlyProof && options.includeMonthlyHistoryProof !== true) {
    throw new InvalidOpeningResponseError('monthlyHistoryProof devolvido sem ter sido solicitado.')
  }
  const coverage = record(raw.lookupCoverage, 'lookupCoverage')
  const overlap = record(raw.overlapDetection, 'overlapDetection')
  const existing = raw.existingOpening === null ? null : record(raw.existingOpening, 'existingOpening')
  return {
    serverBusinessDate: text(raw.serverBusinessDate, 'serverBusinessDate'),
    serverTimezone: text(raw.serverTimezone, 'serverTimezone'),
    existingOpening: existing
      ? {
          openingId: text(existing.openingId, 'existingOpening.openingId'),
          companyId: text(existing.companyId, 'existingOpening.companyId'),
          referenceDate: text(existing.referenceDate, 'existingOpening.referenceDate'),
        }
      : null,
    lookupCoverage: {
      stock: oneOf(coverage.stock, COVERAGES, 'lookupCoverage.stock'),
      legacy: oneOf(coverage.legacy, COVERAGES, 'lookupCoverage.legacy'),
      operational: oneOf(coverage.operational, COVERAGES, 'lookupCoverage.operational'),
    },
    unitLookups: list(raw.unitLookups, 'unitLookups', parseUnitLookup),
    existingStockUnits: list(raw.existingStockUnits, 'existingStockUnits', parseStockUnit),
    overlapDetection: {
      pairs: list(overlap.pairs, 'overlapDetection.pairs', parsePair),
      legacyReviews: list(overlap.legacyReviews, 'overlapDetection.legacyReviews', parseLegacyReview),
    },
    historyContext: parseHistoryContext(raw.historyContext),
    cashCutoffContext: parseCashCutoffContext(raw.cashCutoffContext),
    ...(hasMonthlyProof ? { monthlyHistoryProof: parseMonthlyHistoryProof(raw.monthlyHistoryProof) } : {}),
  }
}

const ACCEPTED_PERSISTED_VERSIONS: readonly OpeningPersistedContractVersion[] = [
  OPENING_LEGACY_CONTRACT_VERSION,
  OPENING_CONTRACT_VERSION,
]

function parseCashCutoffContext(value: unknown): OpeningCashCutoffContext | null {
  if (value === null || value === undefined) {
    return null
  }
  const raw = record(value, 'cashCutoffContext')
  return {
    referenceDate: text(raw.referenceDate, 'cashCutoffContext.referenceDate'),
    cutoffSemantics: oneOf(
      raw.cutoffSemantics,
      ['end_of_day_inclusive'] as const,
      'cashCutoffContext.cutoffSemantics',
    ),
    entryCount: count(raw.entryCount, 'cashCutoffContext.entryCount'),
    inflowsCents: parseAggregateMoneyCents(text(raw.inflowsCents, 'cashCutoffContext.inflowsCents')),
    outflowsCents: parseAggregateMoneyCents(text(raw.outflowsCents, 'cashCutoffContext.outflowsCents')),
  }
}

function parsePersistedCashCutoffEvidence(
  value: unknown,
  path: string,
): PersistedOpeningCashCutoffEvidence | null {
  if (value === null || value === undefined) {
    return null
  }
  const raw = record(value, path)
  const companyId = raw.companyId === undefined ? undefined : optionalText(raw.companyId, `${path}.companyId`)
  const openingId = raw.openingId === undefined ? undefined : optionalText(raw.openingId, `${path}.openingId`)
  return {
    contractVersion: oneOf(
      raw.contractVersion,
      ['bi04-opening-cash-proof.v1'] as const,
      `${path}.contractVersion`,
    ),
    ...(companyId ? { companyId } : {}),
    ...(openingId ? { openingId } : {}),
    referenceDate: text(raw.referenceDate, `${path}.referenceDate`),
    cutoffSemantics: oneOf(
      raw.cutoffSemantics,
      ['end_of_day_inclusive'] as const,
      `${path}.cutoffSemantics`,
    ),
    serverTimezone: text(raw.serverTimezone, `${path}.serverTimezone`),
    boundReviewVersion: text(raw.boundReviewVersion, `${path}.boundReviewVersion`),
    cutoffEntryCount: count(raw.cutoffEntryCount, `${path}.cutoffEntryCount`),
    cutoffInflowsCents: parseAggregateMoneyCents(text(raw.cutoffInflowsCents, `${path}.cutoffInflowsCents`)),
    cutoffOutflowsCents: parseAggregateMoneyCents(text(raw.cutoffOutflowsCents, `${path}.cutoffOutflowsCents`)),
  }
}

function requireContractVersion(raw: JsonRecord): void {
  if (raw.contractVersion !== OPENING_CONTRACT_VERSION) {
    throw new InvalidOpeningResponseError('Versão de contrato diferente entre aplicativo e servidor.')
  }
}

function requirePersistedContractVersion(raw: JsonRecord): OpeningPersistedContractVersion {
  if (
    typeof raw.contractVersion === 'string' &&
    (ACCEPTED_PERSISTED_VERSIONS as readonly string[]).includes(raw.contractVersion)
  ) {
    return raw.contractVersion as OpeningPersistedContractVersion
  }
  throw new InvalidOpeningResponseError('Versão de contrato diferente entre aplicativo e servidor.')
}

// ---------------------------------------------------------------------------
// Recibo e estado persistidos
// ---------------------------------------------------------------------------

const COUNTER_KEYS = [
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
] as const satisfies readonly (keyof OpeningReceiptCounters)[]

const NON_EFFECT_KEYS = [
  'cashEntries',
  'financialObligations',
  'financialSettlements',
  'sales',
  'legacyRecords',
  'reservations',
  'deposits',
  'acquisitions',
  'existingItemsChanged',
] as const satisfies readonly (keyof OpeningReceiptNonEffects)[]

const OUTCOMES: readonly OpeningUnitOutcome[] = ['created', 'linked', 'kept_in_review', 'ignored']
const NATURES = ['cash', 'receivable', 'payable'] as const
const OVERLAP_DECISIONS = ['link_same_fact', 'distinct_occurrences', 'keep_unreconciled'] as const
const OVERLAP_STATES: readonly OpeningOverlapPairState[] = ['linked', 'pending_value_decision', 'distinct', 'unreconciled']
const MONTH_STATUSES: readonly OpeningStraddlingMonthStatus[] = ['pending_reconciliation', 'explicitly_reconciled']
const SOURCE_KINDS: readonly OpeningSourceKind[] = ['spreadsheet_conference', 'csv_template', 'manual_conference']

function parseCounters(value: unknown, path: string): OpeningReceiptCounters {
  const raw = record(value, path)
  return Object.fromEntries(COUNTER_KEYS.map((key) => [key, count(raw[key], `${path}.${key}`)])) as unknown as OpeningReceiptCounters
}

function parseNonEffects(value: unknown, path: string): OpeningReceiptNonEffects {
  const raw = record(value, path)
  return Object.fromEntries(NON_EFFECT_KEYS.map((key) => [key, count(raw[key], `${path}.${key}`)])) as unknown as OpeningReceiptNonEffects
}

function parseReceipt(value: unknown, replayed: boolean): ConfirmOpeningResult {
  const raw = record(value, 'recibo')
  const contractVersion = requirePersistedContractVersion(raw)
  const cashCutoffEvidence = parsePersistedCashCutoffEvidence(
    raw.cashCutoffEvidence,
    'recibo.cashCutoffEvidence',
  )
  return {
    contractVersion,
    defaultsVersion: text(raw.defaultsVersion, 'recibo.defaultsVersion'),
    openingId: text(raw.openingId, 'recibo.openingId'),
    executionId: text(raw.executionId, 'recibo.executionId'),
    companyId: text(raw.companyId, 'recibo.companyId'),
    replayed,
    reviewVersion: text(raw.reviewVersion, 'recibo.reviewVersion'),
    referenceDate: text(raw.referenceDate, 'recibo.referenceDate'),
    cutoffSemantics: oneOf(raw.cutoffSemantics, ['end_of_day_inclusive'] as const, 'recibo.cutoffSemantics'),
    serverTimezone: text(raw.serverTimezone, 'recibo.serverTimezone'),
    serverBusinessDate: text(raw.serverBusinessDate, 'recibo.serverBusinessDate'),
    confirmedAt: text(raw.confirmedAt, 'recibo.confirmedAt'),
    ...(cashCutoffEvidence !== null ? { cashCutoffEvidence } : {}),
    counters: parseCounters(raw.counters, 'recibo.counters'),
    nonEffects: parseNonEffects(raw.nonEffects, 'recibo.nonEffects'),
    units: list(raw.units, 'recibo.units', (item, path) => {
      const unit = record(item, path)
      return {
        unitKey: text(unit.unitKey, `${path}.unitKey`),
        canonicalUnitOriginKey: text(unit.unitOriginKey, `${path}.unitOriginKey`),
        outcome: oneOf(unit.outcome, OUTCOMES, `${path}.outcome`),
        itemId: optionalText(unit.itemId, `${path}.itemId`),
        sku: optionalText(unit.sku, `${path}.sku`),
      }
    }),
    balances: list(raw.balances, 'recibo.balances', (item, path) => parseBalanceIds(item, path)),
    overlapDecisions: list(raw.overlapDecisions, 'recibo.overlapDecisions', (item, path) => parseOverlapIds(item, path)),
    straddlingMonths: list(raw.straddlingMonths, 'recibo.straddlingMonths', (item, path) => parseMonthIds(item, path)),
  }
}

function parseBalanceIds(item: unknown, path: string) {
  const balance = record(item, path)
  return {
    balanceId: text(balance.balanceId, `${path}.balanceId`),
    nature: oneOf(balance.nature, NATURES, `${path}.nature`),
    amountState: oneOf(balance.amountState, ['declared', 'confirmed_zero'] as const, `${path}.amountState`),
    amountCents: parseMoneyCents(count(balance.amountCents, `${path}.amountCents`)),
    breakdownItemCount: count(balance.breakdownItemCount, `${path}.breakdownItemCount`),
  }
}

function parseOverlapIds(item: unknown, path: string) {
  const decision = record(item, path)
  return {
    decisionId: text(decision.decisionId, `${path}.decisionId`),
    pairKey: text(decision.pairKey, `${path}.pairKey`),
    decision: oneOf(decision.decision, OVERLAP_DECISIONS, `${path}.decision`),
    state: oneOf(decision.state, OVERLAP_STATES, `${path}.state`),
  }
}

function parseMonthIds(item: unknown, path: string) {
  const month = record(item, path)
  return {
    monthId: text(month.monthId, `${path}.monthId`),
    competenceYear: count(month.competenceYear, `${path}.competenceYear`),
    competenceMonth: count(month.competenceMonth, `${path}.competenceMonth`),
    status: oneOf(month.status, MONTH_STATUSES, `${path}.status`),
  }
}

function parseDueDatePrecision(value: unknown, path: string) {
  return oneOf(value, ['exact_date', 'month_only', 'unknown'] as const, path)
}

function parsePersistedOpening(value: unknown): PersistedOpeningState {
  const raw = record(value, 'abertura')
  const summary = record(raw.summary, 'abertura.summary')
  const coverage = record(summary.lookupCoverage, 'abertura.summary.lookupCoverage')
  const lookupCoverage: OpeningLookupCoverageDeclaration = {
    stock: oneOf(coverage.stock, COVERAGES, 'lookupCoverage.stock'),
    legacy: oneOf(coverage.legacy, COVERAGES, 'lookupCoverage.legacy'),
    operational: oneOf(coverage.operational, COVERAGES, 'lookupCoverage.operational'),
  }
  const receipt = parseReceipt(raw.receipt, false)
  const openingVersion: OpeningPersistedContractVersion =
    raw.contractVersion === undefined
      ? receipt.contractVersion
      : requirePersistedContractVersion({ contractVersion: raw.contractVersion })
  const cashCutoffEvidence = parsePersistedCashCutoffEvidence(
    raw.cashCutoffEvidence,
    'abertura.cashCutoffEvidence',
  )
  return {
    contractVersion: openingVersion,
    openingId: text(raw.openingId, 'abertura.openingId'),
    executionId: text(raw.executionId, 'abertura.executionId'),
    defaultsVersion: text(raw.defaultsVersion, 'abertura.defaultsVersion'),
    referenceDate: text(raw.referenceDate, 'abertura.referenceDate'),
    cutoffSemantics: oneOf(raw.cutoffSemantics, ['end_of_day_inclusive'] as const, 'abertura.cutoffSemantics'),
    serverTimezone: text(raw.serverTimezone, 'abertura.serverTimezone'),
    serverBusinessDate: text(raw.serverBusinessDate, 'abertura.serverBusinessDate'),
    sourceKind: oneOf(raw.sourceKind, SOURCE_KINDS, 'abertura.sourceKind'),
    sourceDescription: text(raw.sourceDescription, 'abertura.sourceDescription'),
    confirmedBy: text(raw.confirmedBy, 'abertura.confirmedBy'),
    confirmedAt: text(raw.confirmedAt, 'abertura.confirmedAt'),
    reviewVersion: text(raw.reviewVersion, 'abertura.reviewVersion'),
    unselectedCandidateUnitsCount: count(raw.unselectedCandidateUnitsCount, 'abertura.unselectedCandidateUnitsCount'),
    cashCutoffEvidence,
    counters: parseCounters(summary.counters, 'abertura.summary.counters'),
    nonEffects: parseNonEffects(summary.nonEffects, 'abertura.summary.nonEffects'),
    historyDigest: parseHistoryDigest(summary.historyDigest),
    lookupCoverage,
    balances: list(raw.balances, 'abertura.balances', (item, path) => {
      const balance = record(item, path)
      return {
        ...parseBalanceIds(item, path),
        conferenceNote: optionalText(balance.conferenceNote, `${path}.conferenceNote`),
        breakdown: list(balance.breakdown, `${path}.breakdown`, (detail, detailPath) => {
          const row = record(detail, detailPath)
          return {
            itemKey: text(row.itemKey, `${detailPath}.itemKey`),
            label: text(row.label, `${detailPath}.label`),
            counterpartyLabel: optionalText(row.counterpartyLabel, `${detailPath}.counterpartyLabel`),
            amountCents: parseMoneyCents(count(row.amountCents, `${detailPath}.amountCents`)),
            dueDatePrecision: parseDueDatePrecision(row.dueDatePrecision, `${detailPath}.dueDatePrecision`),
            dueBusinessDate: optionalText(row.dueBusinessDate, `${detailPath}.dueBusinessDate`),
            dueCompetenceYear: row.dueCompetenceYear === null ? null : count(row.dueCompetenceYear, `${detailPath}.dueCompetenceYear`),
            dueCompetenceMonth: row.dueCompetenceMonth === null ? null : count(row.dueCompetenceMonth, `${detailPath}.dueCompetenceMonth`),
          }
        }),
      }
    }),
    overlapDecisions: list(raw.overlapDecisions, 'abertura.overlapDecisions', (item, path) => {
      const decision = record(item, path)
      return {
        ...parseOverlapIds(item, path),
        legacyRecordId: text(decision.legacyRecordId, `${path}.legacyRecordId`),
        operationalSaleId: text(decision.operationalSaleId, `${path}.operationalSaleId`),
        valuesDiverge: flag(decision.valuesDiverge, `${path}.valuesDiverge`),
        note: optionalText(decision.note, `${path}.note`),
      }
    }),
    straddlingMonths: list(raw.straddlingMonths, 'abertura.straddlingMonths', (item, path) => {
      const month = record(item, path)
      return {
        ...parseMonthIds(item, path),
        userConfirmed: flag(month.userConfirmed, `${path}.userConfirmed`),
        reconciliationNote: optionalText(month.reconciliationNote, `${path}.reconciliationNote`),
        legacyRecordCount: count(month.legacyRecordCount, `${path}.legacyRecordCount`),
      }
    }),
    receipt,
  }
}

/** Consolidado e pendências nascem só da evidência gravada, nunca do estoque ou histórico atuais. */
function snapshotFromPersisted(companyId: string, state: PersistedOpeningState, legacyReviews: ReturnType<typeof parseLegacyReviews>): OpeningStateSnapshot {
  const statesByLegacy = new Map<string, readonly OpeningOverlapPairState[]>(
    legacyReviews.map((review) => [review.review.legacyRecordId, review.states]),
  )
  const consolidated = buildOpeningConsolidatedPreview({
    digest: state.historyDigest,
    overlap: {
      legacyReviews: legacyReviews.map((entry) => entry.review),
      legacyWithoutCandidates: {
        verifiedCount: state.historyDigest.legacyVerifiedNoCandidate.count,
        notReviewedCount: state.historyDigest.legacyNotReviewedCount,
      },
      candidatePairs: [],
      linkedPairs: state.counters.overlapLinked,
      pendingValueDecisionPairs: state.counters.overlapPendingValue,
      distinctPairs: state.counters.overlapDistinct,
      unreconciledPairs: state.counters.overlapUnreconciled,
    },
    sourceCoverage: { legacy: state.lookupCoverage.legacy, operational: state.lookupCoverage.operational },
    persistedStatesByLegacy: statesByLegacy,
  })
  const pendingItems: OpeningPendingItem[] = [
    ...state.receipt.units
      .filter((unit) => unit.outcome === 'kept_in_review')
      .map((unit): OpeningPendingItem => ({
        pendingId: `unit:${unit.unitKey}:review`,
        kind: 'unit_kept_in_review',
        status: 'open',
        blocksConfirmation: false,
        subjectId: unit.unitKey,
        decisionId: null,
        message: 'Unidade mantida em revisão. Não virou estoque e segue consultável na abertura.',
      })),
    ...state.overlapDecisions
      .filter((decision) => decision.state === 'pending_value_decision' || decision.state === 'unreconciled')
      .map((decision): OpeningPendingItem => ({
        pendingId: `overlap:${decision.pairKey}:${decision.state}`,
        kind: decision.state === 'pending_value_decision' ? 'overlap_value_divergence' : 'overlap_unreconciled',
        status: 'open',
        blocksConfirmation: false,
        subjectId: decision.pairKey,
        decisionId: decision.state === 'pending_value_decision' ? ('MIG03-OVERLAP-VALUE-PRECEDENCE' as const) : null,
        message:
          decision.state === 'pending_value_decision'
            ? 'Valores divergentes ficam fora do consolidado até decisão sobre qual fonte vale.'
            : 'Par sem conciliação. Fica fora do consolidado e consultável nas duas fontes.',
      })),
    ...state.straddlingMonths
      .filter((month) => month.status === 'pending_reconciliation')
      .map((month): OpeningPendingItem => {
        const label = `${month.competenceYear}-${String(month.competenceMonth).padStart(2, '0')}`
        return {
          pendingId: `straddling:${label}`,
          kind: 'straddling_month',
          status: 'open',
          blocksConfirmation: false,
          subjectId: label,
          decisionId: null,
          message: 'Mês atravessado pelo corte sem atestação. Fica fora do consolidado.',
        }
      }),
  ]
  return {
    contractVersion: OPENING_CONTRACT_VERSION,
    opening: {
      openingId: state.openingId,
      cutoff: {
        companyId,
        referenceDate: state.referenceDate,
        sourceKind: state.sourceKind,
        sourceDescription: state.sourceDescription,
        confirmedByUserId: state.confirmedBy,
        confirmedAt: state.confirmedAt,
        serverTimezone: state.serverTimezone,
      },
    },
    effectSummary: null,
    pendingItems,
    consolidated,
    persisted: state,
  }
}

function parseLegacyReviews(value: unknown) {
  const summary = record(record(value, 'abertura').summary, 'abertura.summary')
  return list(summary.legacyReviews, 'abertura.summary.legacyReviews', (item, path) => {
    const raw = record(item, path)
    return {
      review: parseLegacyReview(item, path),
      states: list(raw.states, `${path}.states`, (state, statePath) => oneOf(state, OVERLAP_STATES, statePath)),
    }
  })
}

// ---------------------------------------------------------------------------
// Erros
// ---------------------------------------------------------------------------

type OpeningFailure = Extract<OpeningServiceResult<never>, { readonly ok: false }>

const SESSION_CODES: ReadonlySet<string> = new Set(['PGRST301', 'PGRST302', 'PGRST303'])
/** Parâmetro inválido, texto/data/JSON que o PostgreSQL não aceita. */
const VALIDATION_CODES: ReadonlySet<string> = new Set(['22023', '22P02', '22P05', '22007', '22008', '22003'])
const NETWORK_MESSAGE = /failed to fetch|fetch failed|network\s?error|network request failed|load failed|timeout|aborted/i

function failure(code: OpeningErrorCode, message: string): OpeningFailure {
  return { ok: false, code, message }
}

function mapOpeningError(error: unknown, fallbackMessage: string): OpeningFailure {
  if (error instanceof InvalidOpeningResponseError || error instanceof RangeError || error instanceof TypeError) {
    // `fetch` também lança TypeError sem conexão. A mensagem separa os dois casos.
    if (!NETWORK_MESSAGE.test(error.message)) {
      return failure('unknown', 'O servidor devolveu uma revisão fora do contrato. Atualize o aplicativo e revise de novo.')
    }
  }
  const raw = (error ?? {}) as { readonly code?: unknown; readonly message?: unknown }
  const code = typeof raw.code === 'string' ? raw.code.toUpperCase() : ''
  const message = typeof raw.message === 'string' ? raw.message.trim() : ''

  if (SESSION_CODES.has(code) || /jwt expired|invalid jwt|authenticated session required/i.test(message)) {
    return failure('session_expired', 'Sua sessão expirou. Entre novamente para continuar a abertura.')
  }
  if (code === '42501') {
    return failure('forbidden', 'Acesso negado: só o responsável ativo desta empresa pode revisar a abertura.')
  }
  if (VALIDATION_CODES.has(code)) {
    const detail = /^(?:invalid_payload|batch_limit_exceeded|company_scope_mismatch):\s*(.+)$/s.exec(message)?.[1]
    return failure('validation', detail ?? 'O servidor recusou o conteúdo da abertura.')
  }
  if (NETWORK_MESSAGE.test(message) && code === '') {
    return failure('network', 'Sem resposta do servidor. Nada foi gravado. Tente revisar novamente.')
  }
  return failure('unknown', fallbackMessage)
}

/** SQLSTATE de recusa determinística do comando e o código que a interface recebe. */
function parseRefusalErrors(hint: unknown): OpeningFieldValidationError[] {
  if (typeof hint !== 'string') {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(hint)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.flatMap((item): OpeningFieldValidationError[] => {
      const row = item as Record<string, unknown>
      if (typeof row.code !== 'string' || typeof row.subjectKind !== 'string') {
        return []
      }
      return [
        {
          subjectKind: row.subjectKind as OpeningFieldValidationError['subjectKind'],
          subjectId: typeof row.subjectId === 'string' ? row.subjectId : null,
          field: typeof row.field === 'string' ? row.field : '',
          code: row.code as OpeningFieldValidationError['code'],
          severity: 'error',
          message: `O servidor recusou este item (${row.code}).`,
          ...(typeof row.pendingDecisionId === 'string'
            ? { pendingDecisionId: row.pendingDecisionId as NonNullable<OpeningFieldValidationError['pendingDecisionId']> }
            : {}),
        },
      ]
    })
  } catch {
    return []
  }
}

function mapConfirmError(error: unknown, fallbackMessage: string): OpeningFailure {
  const raw = (error ?? {}) as { readonly code?: unknown; readonly message?: unknown; readonly hint?: unknown; readonly details?: unknown; readonly detail?: unknown }
  const code = typeof raw.code === 'string' ? raw.code.toUpperCase() : ''
  switch (code) {
    case 'P0422':
    case 'P0428': {
      const errors = parseRefusalErrors(raw.hint)
      const pending = errors.find((item) => item.pendingDecisionId !== undefined)?.pendingDecisionId
      return {
        ok: false,
        code: code === 'P0428' ? 'pending_decision_scope' : 'validation',
        message: 'O servidor recusou a abertura. Nada foi gravado.',
        fieldErrors: errors.filter((item) => item.subjectKind !== 'batch'),
        batchErrors: errors.filter((item) => item.subjectKind === 'batch'),
        ...(pending ? { pendingDecisionId: pending } : {}),
      }
    }
    case 'P0413':
      return failure('review_version_mismatch', 'O conteúdo revisado mudou. Refaça a revisão antes de confirmar.')
    case 'P0412': {
      const detail = typeof raw.detail === 'string' ? raw.detail : typeof raw.details === 'string' ? raw.details : ''
      let current: string | undefined
      try {
        const parsed = JSON.parse(detail) as { currentReviewVersion?: unknown }
        current = typeof parsed.currentReviewVersion === 'string' ? parsed.currentReviewVersion : undefined
      } catch {
        current = undefined
      }
      return {
        ok: false,
        code: 'concurrent_conflict_detected',
        message: 'Estoque ou histórico mudou depois da revisão. Refaça a revisão. Nada foi gravado.',
        ...(current ? { currentReviewVersion: current } : {}),
      }
    }
    case 'P0431':
      return failure('opening_already_confirmed', 'Esta empresa já tem abertura confirmada.')
    case 'P0432':
    case '55P03':
    case '40001':
    case '40P01':
      return failure('opening_busy', 'Há uma gravação de estoque ou histórico em andamento. Nada foi gravado. Repita com a mesma chave.')
    case 'P0409':
      return failure('idempotency_conflict', 'A chave já foi usada para outro conteúdo ou usuário. Faça nova revisão com nova chave.')
    case 'P0410':
      return failure('command_abandoned', 'Esta chave foi encerrada. Gere nova revisão para enviar de novo.')
    default:
      return mapOpeningError(error, fallbackMessage)
  }
}

function singleRow(data: unknown, path: string): JsonRecord {
  const rows = Array.isArray(data) ? data : [data]
  if (rows.length !== 1) {
    throw new InvalidOpeningResponseError(`${path} não devolveu exatamente uma linha.`)
  }
  return record(rows[0], path)
}

export function createSupabaseMigrationOpeningReviewService(
  supabase: SupabaseClient,
  options: OpeningSupabaseServiceOptions = {},
): MigrationOpeningReviewService {
  const service = createSupabaseMigrationOpeningService(supabase, options)
  return { reviewOpening: service.reviewOpening, getOpeningState: service.getOpeningState }
}

/**
 * Serviço completo da abertura. A confirmação só existe aqui: a interface segue em prévia e
 * não recebe este serviço até a revisão e as provas. A autorização é sempre do servidor
 * (sessão + vínculo \`owner\`): \`canConfirm\` nunca é enviado nem lido como permissão.
 */
export function createSupabaseMigrationOpeningService(
  supabase: SupabaseClient,
  options: OpeningSupabaseServiceOptions = {},
): MigrationOpeningService {
  // Opt-in aditivo: só `true` emite a chave. Sem ela o pedido é byte a byte o anterior.
  const withOptIn = <T extends object>(payload: T): T | (T & { readonly includeMonthlyHistoryProof: true }) =>
    options.includeMonthlyHistoryProof === true ? { ...payload, includeMonthlyHistoryProof: true } : payload
  return {
    async confirmOpening(input: ConfirmOpeningInput): Promise<OpeningServiceResult<ConfirmOpeningResult>> {
      const fallback = 'Não foi possível confirmar a abertura. Consulte o resultado com a mesma chave antes de repetir.'
      if (input.userConfirmedEffect !== true) {
        return failure('validation', 'Confirme que revisou o efeito da abertura antes de efetivar.')
      }
      const key = input.idempotencyKey?.trim() ?? ''
      if (key.length === 0) {
        return failure('validation', 'Confirmação exige chave de idempotência não vazia.')
      }
      const { idempotencyKey: _key, expectedReviewVersion, userConfirmedEffect, ...content } = input
      void _key
      try {
        const { data, error } = await supabase.rpc('confirm_migration_opening', {
          p_company_id: input.companyId,
          p_idempotency_key: key,
          p_expected_review_version: expectedReviewVersion,
          p_user_confirmed_effect: userConfirmedEffect,
          p_review: withOptIn(content),
        })
        if (error) {
          return mapConfirmError(error, fallback)
        }
        const row = singleRow(data, 'confirmação')
        const receipt = parseReceipt(row.response_payload, flag(row.replayed, 'confirmação.replayed'))
        if (receipt.companyId !== input.companyId || receipt.executionId !== row.execution_id) {
          throw new InvalidOpeningResponseError('Recibo de outra empresa ou de outra execução.')
        }
        return { ok: true, data: receipt }
      } catch (error) {
        return mapConfirmError(error, fallback)
      }
    },

    async checkOpeningCommandResult(
      companyId: string,
      commandType: OpeningCommandType,
      idempotencyKey: string,
    ): Promise<OpeningServiceResult<OpeningCommandCheckResult>> {
      const fallback = 'Não foi possível consultar o resultado da confirmação.'
      try {
        const { data, error } = await supabase.rpc('get_idempotent_command_result', {
          p_company_id: companyId,
          p_command_type: commandType,
          p_idempotency_key: idempotencyKey,
        })
        if (error) {
          return mapConfirmError(error, fallback)
        }
        const row = singleRow(data, 'resultado')
        const status = oneOf(row.command_status, ['completed', 'abandoned', 'in_progress', 'not_found'] as const, 'resultado.command_status')
        if (status === 'completed') {
          const receipt = parseReceipt(row.response_payload, true)
          return { ok: true, data: { status, executionId: text(row.execution_id, 'resultado.execution_id'), receipt } }
        }
        return { ok: true, data: { status, executionId: optionalText(row.execution_id, 'resultado.execution_id'), receipt: null } }
      } catch (error) {
        return mapConfirmError(error, fallback)
      }
    },

    async abandonOpeningCommand(
      companyId: string,
      commandType: OpeningCommandType,
      idempotencyKey: string,
    ): Promise<OpeningServiceResult<OpeningCommandAbandonResult>> {
      const fallback = 'Não foi possível encerrar a chave da confirmação.'
      try {
        const { data, error } = await supabase.rpc('abandon_idempotent_command', {
          p_company_id: companyId,
          p_command_type: commandType,
          p_idempotency_key: idempotencyKey,
        })
        if (error) {
          return mapConfirmError(error, fallback)
        }
        const row = singleRow(data, 'abandono')
        const outcome = oneOf(row.outcome, ['completed', 'abandoned'] as const, 'abandono.outcome')
        if (outcome === 'completed') {
          const receipt = parseReceipt(row.response_payload, true)
          return { ok: true, data: { status: 'completed', executionId: text(row.execution_id, 'abandono.execution_id'), receipt } }
        }
        return { ok: true, data: { status: 'abandoned', executionId: optionalText(row.execution_id, 'abandono.execution_id'), receipt: null } }
      } catch (error) {
        return mapConfirmError(error, fallback)
      }
    },

    async reviewOpening(input: ReviewOpeningInput): Promise<OpeningServiceResult<ReviewOpeningResult>> {
      const fallback = 'Não foi possível revisar a abertura no servidor. Nada foi gravado.'
      try {
        const { data, error } = await supabase.rpc('review_migration_opening', {
          p_company_id: input.companyId,
          p_review: withOptIn(input),
        })
        if (error) {
          return mapOpeningError(error, fallback)
        }
        const raw = record(data, 'revisão')
        requireContractVersion(raw)
        const review = await buildReviewOpeningResult(input, parseServerContext(raw.context, options))
        if (review.contentHash !== raw.contentHash || review.reviewContextHash !== raw.reviewContextHash) {
          throw new InvalidOpeningResponseError('Hashes diferentes entre aplicativo e servidor.')
        }
        return { ok: true, data: review }
      } catch (error) {
        return mapOpeningError(error, fallback)
      }
    },

    async getOpeningState(companyId: string): Promise<OpeningServiceResult<OpeningStateSnapshot>> {
      const fallback = 'Não foi possível consultar o estado da abertura.'
      try {
        const { data, error } = await supabase.rpc('get_migration_opening_state', { p_company_id: companyId })
        if (error) {
          return mapOpeningError(error, fallback)
        }
        const raw = record(data, 'estado')
        requirePersistedContractVersion(raw)
        if (raw.companyId !== companyId) {
          throw new InvalidOpeningResponseError('Estado de abertura de outra empresa.')
        }
        if (raw.opening === null) {
          return {
            ok: true,
            data: {
              contractVersion: OPENING_CONTRACT_VERSION,
              opening: null,
              effectSummary: null,
              pendingItems: [],
              consolidated: null,
              persisted: null,
            },
          }
        }
        const persisted = parsePersistedOpening(raw.opening)
        if (persisted.receipt.companyId !== companyId) {
          throw new InvalidOpeningResponseError('Recibo de abertura de outra empresa.')
        }
        return { ok: true, data: snapshotFromPersisted(companyId, persisted, parseLegacyReviews(raw.opening)) }
      } catch (error) {
        return mapOpeningError(error, fallback)
      }
    },
  }
}
