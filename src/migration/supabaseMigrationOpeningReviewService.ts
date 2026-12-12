import type { SupabaseClient } from '@supabase/supabase-js'
import {
  parseAggregateMoneyCents,
  parseOptionalMoneyCents,
  type ItemCondition,
  type ItemOperationalStatus,
} from '../domain/contracts'
import { buildReviewOpeningResult } from './openingDomain'
import {
  OPENING_CONTRACT_VERSION,
  type ExistingStockUnitSummary,
  type MigrationOpeningReviewService,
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
  const digest = record(raw.digest, 'digest')
  const straddling = record(digest.straddling, 'digest.straddling')
  return {
    legacyFingerprint: text(raw.legacyFingerprint, 'legacyFingerprint'),
    operationalFingerprint: text(raw.operationalFingerprint, 'operationalFingerprint'),
    digest: {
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
    },
  }
}

function parseServerContext(value: unknown): OpeningServerValidationContext {
  const raw = record(value, 'context')
  const coverage = record(raw.lookupCoverage, 'lookupCoverage')
  const overlap = record(raw.overlapDetection, 'overlapDetection')
  if (raw.existingOpening !== null) {
    throw new InvalidOpeningResponseError('existingOpening ainda não faz parte desta versão do serviço.')
  }
  return {
    serverBusinessDate: text(raw.serverBusinessDate, 'serverBusinessDate'),
    serverTimezone: text(raw.serverTimezone, 'serverTimezone'),
    existingOpening: null,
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
  }
}

function requireContractVersion(raw: JsonRecord): void {
  if (raw.contractVersion !== OPENING_CONTRACT_VERSION) {
    throw new InvalidOpeningResponseError('Versão de contrato diferente entre aplicativo e servidor.')
  }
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

export function createSupabaseMigrationOpeningReviewService(
  supabase: SupabaseClient,
): MigrationOpeningReviewService {
  return {
    async reviewOpening(input: ReviewOpeningInput): Promise<OpeningServiceResult<ReviewOpeningResult>> {
      const fallback = 'Não foi possível revisar a abertura no servidor. Nada foi gravado.'
      try {
        const { data, error } = await supabase.rpc('review_migration_opening', {
          p_company_id: input.companyId,
          p_review: input,
        })
        if (error) {
          return mapOpeningError(error, fallback)
        }
        const raw = record(data, 'revisão')
        requireContractVersion(raw)
        const review = await buildReviewOpeningResult(input, parseServerContext(raw.context))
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
        requireContractVersion(raw)
        if (raw.companyId !== companyId || raw.opening !== null) {
          throw new InvalidOpeningResponseError('Estado de abertura fora desta versão do serviço.')
        }
        return {
          ok: true,
          data: {
            contractVersion: OPENING_CONTRACT_VERSION,
            opening: null,
            effectSummary: null,
            pendingItems: [],
            consolidated: null,
          },
        }
      } catch (error) {
        return mapOpeningError(error, fallback)
      }
    },
  }
}
