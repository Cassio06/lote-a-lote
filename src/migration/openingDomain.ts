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
} from './confirmationDomain'
import type { ExistingLegacyRecordSummary, MigrationConflictFieldComparison } from './confirmationTypes'
import { normalizeTextToken } from './layoutDetector'
import { computeSha256Hex } from './security'
import {
  OPENING_BALANCE_NATURES,
  OPENING_CONTRACT_VERSION,
  OPENING_LIMITS,
  OPENING_NON_EFFECTS,
  OPENING_PENDING_POLICIES_SNAPSHOT,
  OPENING_STOCK_STATUSES,
  type ConfirmOpeningInput,
  type ExistingStockUnitSummary,
  type OpeningBalanceEffectSummary,
  type OpeningBalanceInput,
  type OpeningConsolidatedPreview,
  type OpeningCostCoverage,
  type OpeningErrorCode,
  type OpeningFieldValidationError,
  type OpeningLimits,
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
  type OperationalSaleSummary,
  type OverlapSimilarityBasis,
  type ReviewOpeningInput,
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
] as const

const PHYSICAL_STATUS_SET: ReadonlySet<ItemOperationalStatus> = new Set<ItemOperationalStatus>([
  'pending_inspection',
  'available',
  'reserved',
  'in_maintenance',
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

export interface LegacyRecordsRelativeToCutoff {
  readonly straddlingMonths: readonly OpeningStraddlingMonth[]
  readonly afterCutoffRecordIds: readonly string[]
}

/**
 * Com corte inclusivo (proposta provisória de `MIG03-CUTOFF-INCLUSIVITY`), um registro
 * `month_only` no mês da data de referência é atravessado quando a data não é o último
 * dia do mês. O contrato nunca atribui um lado do corte a esse registro.
 */
export function classifyLegacyRecordsAgainstCutoff(
  referenceDate: string,
  records: readonly ExistingLegacyRecordSummary[],
  decisions: ReviewOpeningInput['straddlingMonthDecisions'] = [],
): LegacyRecordsRelativeToCutoff {
  const ref = parseIsoDate(referenceDate)
  if (!ref) {
    return { straddlingMonths: [], afterCutoffRecordIds: [] }
  }
  const refMonthIdx = monthIndex(ref.year, ref.month)
  const lastDay = daysInMonth(ref.year, ref.month)
  const straddlingIds: string[] = []
  const afterIds: string[] = []

  for (const record of records) {
    const competence = record.competence
    if (competence.precision === 'unknown') {
      continue
    }
    if (competence.precision === 'exact_date') {
      if (competence.businessDate > referenceDate) {
        afterIds.push(record.recordId)
      }
      continue
    }
    const idx = monthIndex(competence.competenceYear, competence.competenceMonth)
    if (idx > refMonthIdx) {
      afterIds.push(record.recordId)
    } else if (idx === refMonthIdx && ref.day < lastDay) {
      straddlingIds.push(record.recordId)
    }
  }

  const decisionByMonth = new Map(
    decisions.map((item) => [`${item.competenceYear}-${item.competenceMonth}`, item.decision]),
  )
  const status =
    decisionByMonth.get(`${ref.year}-${ref.month}`)?.kind === 'explicit_reconciliation'
      ? ('explicitly_reconciled' as const)
      : ('pending_reconciliation' as const)

  const straddlingMonths: OpeningStraddlingMonth[] =
    straddlingIds.length === 0
      ? []
      : [
          {
            competenceYear: ref.year,
            competenceMonth: ref.month,
            status,
            legacyRecordIds: [...straddlingIds].sort(compareUnicodeCodePoints),
            sideOfCutoffDeduced: false,
            includedInConsolidatedView: false,
          },
        ]
  return {
    straddlingMonths,
    afterCutoffRecordIds: [...afterIds].sort(compareUnicodeCodePoints),
  }
}

// ---------------------------------------------------------------------------
// Sobreposição de fontes
// ---------------------------------------------------------------------------

function formatCents(value: MoneyCents | null): string {
  return value === null ? 'Não informado' : String(value)
}

/**
 * Heurística de sugestão. Nunca decide nem vincula: devolve candidatos para decisão
 * explícita. Considera só venda legada confirmada e venda operacional da mesma empresa
 * no mesmo mês de competência.
 */
export function detectOverlapCandidates(
  companyId: string,
  legacyRecords: readonly ExistingLegacyRecordSummary[],
  operationalSales: readonly OperationalSaleSummary[],
): readonly OpeningOverlapCandidatePair[] {
  const pairs: OpeningOverlapCandidatePair[] = []
  for (const legacy of legacyRecords) {
    if (
      legacy.companyId !== companyId ||
      legacy.recordKind !== 'legacy_sale' ||
      legacy.competence.precision === 'unknown'
    ) {
      continue
    }
    const legacyLabel = normalizeTextToken(legacy.productOrLabel)
    for (const sale of operationalSales) {
      if (sale.companyId !== companyId) {
        continue
      }
      const saleDate = parseIsoDate(sale.businessDate)
      if (
        !saleDate ||
        saleDate.year !== legacy.competence.competenceYear ||
        saleDate.month !== legacy.competence.competenceMonth
      ) {
        continue
      }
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
      if (basis.length === 0) {
        continue
      }
      const revenueDiffers =
        legacy.totalRevenueCents !== null && legacy.totalRevenueCents !== sale.totalRevenueCents
      const costDiffers =
        legacy.totalCostCents !== null &&
        sale.totalCostCents !== null &&
        legacy.totalCostCents !== sale.totalCostCents
      const comparisons: MigrationConflictFieldComparison[] = [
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
          comparison: legacy.totalCostCents === sale.totalCostCents ? 'equal' : 'different',
        },
      ]
      pairs.push({
        pairKey: formatOverlapPairKey(legacy.recordId, sale.saleId),
        legacyRecordId: legacy.recordId,
        operationalSaleId: sale.saleId,
        basis,
        fieldComparisons: comparisons,
        valuesDiverge: revenueDiffers || costDiffers,
      })
    }
  }
  return pairs.sort((a, b) => compareUnicodeCodePoints(a.pairKey, b.pairKey))
}

interface OverlapEvaluationOutcome {
  readonly summary: OpeningOverlapSummary
  readonly errors: readonly OpeningFieldValidationError[]
}

function evaluateOverlapDecisions(
  candidates: readonly OpeningOverlapCandidatePair[],
  decisions: readonly OpeningOverlapDecisionInput[],
  limits: OpeningLimits,
): OverlapEvaluationOutcome {
  const errors: OpeningFieldValidationError[] = []
  const candidateByKey = new Map(candidates.map((pair) => [pair.pairKey, pair]))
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
        message: 'A decisão cita um par que não é candidato nesta revisão.',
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
          'Os valores divergem. O vínculo é registrado e o par fica fora do consolidado até a decisão de precedência.',
        pendingDecisionId: 'MIG03-OVERLAP-VALUE-PRECEDENCE',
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
 * Visão consolidada. O mesmo fato aparece uma vez: a venda detalhada é a que conta, e a
 * linha legada só entra quando não há par pendente nem vínculo. Não conciliados, pares
 * com valores divergentes, meses atravessados e registros posteriores ao corte ficam
 * fora e seguem consultáveis na própria fonte.
 */
export function buildOpeningConsolidatedPreview(args: {
  readonly companyId: string
  readonly legacyRecords: readonly ExistingLegacyRecordSummary[]
  readonly operationalSales: readonly OperationalSaleSummary[]
  readonly overlap: OpeningOverlapSummary
  readonly straddlingMonths: readonly OpeningStraddlingMonth[]
  readonly afterCutoffRecordIds: readonly string[]
}): OpeningConsolidatedPreview {
  const straddlingIds = new Set(args.straddlingMonths.flatMap((month) => month.legacyRecordIds))
  const afterIds = new Set(args.afterCutoffRecordIds)
  const statesByLegacy = new Map<string, OpeningOverlapPairState[]>()
  for (const evaluation of args.overlap.candidatePairs) {
    const list = statesByLegacy.get(evaluation.pair.legacyRecordId) ?? []
    list.push(evaluation.state)
    statesByLegacy.set(evaluation.pair.legacyRecordId, list)
  }

  let legacyOnlyReconciledCount = 0
  let distinctOccurrencesCount = 0
  let linkedCountedOnceCount = 0
  let excludedUnreconciled = 0
  let excludedPendingValue = 0
  let excludedStraddling = 0
  let revenue: AggregateMoneyCents = 0n
  let cost: AggregateMoneyCents = 0n
  let factsWithRevenue = 0
  let factsWithCost = 0
  let facts = 0

  for (const sale of args.operationalSales) {
    if (sale.companyId !== args.companyId) {
      continue
    }
    facts += 1
    factsWithRevenue += 1
    revenue += BigInt(sale.totalRevenueCents)
    if (sale.totalCostCents !== null) {
      factsWithCost += 1
      cost += BigInt(sale.totalCostCents)
    }
  }
  const operationalOnlyCount = facts

  for (const legacy of args.legacyRecords) {
    if (
      legacy.companyId !== args.companyId ||
      legacy.recordKind !== 'legacy_sale' ||
      afterIds.has(legacy.recordId)
    ) {
      continue
    }
    if (straddlingIds.has(legacy.recordId)) {
      excludedStraddling += 1
      continue
    }
    const states = statesByLegacy.get(legacy.recordId) ?? []
    if (states.includes('linked')) {
      linkedCountedOnceCount += 1
      continue
    }
    if (states.includes('pending_value_decision')) {
      excludedPendingValue += 1
      continue
    }
    if (states.includes('unreconciled')) {
      excludedUnreconciled += 1
      continue
    }
    if (states.length > 0) {
      distinctOccurrencesCount += 1
    } else {
      legacyOnlyReconciledCount += 1
    }
    facts += 1
    if (legacy.totalRevenueCents !== null) {
      factsWithRevenue += 1
      revenue += BigInt(legacy.totalRevenueCents)
    }
    if (legacy.totalCostCents !== null) {
      factsWithCost += 1
      cost += BigInt(legacy.totalCostCents)
    }
  }

  const coverage = (known: number): OpeningCostCoverage =>
    facts === 0 || known === facts ? 'complete' : known === 0 ? 'none' : 'partial'

  return {
    legacyOnlyReconciledCount,
    operationalOnlyCount,
    linkedCountedOnceCount,
    distinctOccurrencesCount,
    excludedUnreconciledLegacyCount: excludedUnreconciled,
    excludedPendingValueLegacyCount: excludedPendingValue,
    excludedStraddlingMonthLegacyCount: excludedStraddling,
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

export function detectStockSuggestions(
  companyId: string,
  unit: Pick<OpeningStockUnitInput, 'title' | 'condition' | 'serialNumber'>,
  existingUnits: readonly ExistingStockUnitSummary[],
): readonly OpeningStockSuggestion[] {
  const serial = normalizeSerial(unit.serialNumber)
  const title = normalizeTextToken(unit.title)
  const suggestions = new Map<string, OpeningStockSuggestion>()
  for (const existing of existingUnits) {
    if (existing.companyId !== companyId || !PHYSICAL_STATUS_SET.has(existing.operationalStatus)) {
      continue
    }
    if (serial !== null && normalizeSerial(existing.serialNumber) === serial) {
      suggestions.set(existing.itemId, { existingItemId: existing.itemId, basis: 'serial_number' })
    } else if (
      title.length > 0 &&
      normalizeTextToken(existing.title) === title &&
      existing.condition === unit.condition
    ) {
      suggestions.set(existing.itemId, {
        existingItemId: existing.itemId,
        basis: 'title_and_condition',
      })
    }
  }
  return [...suggestions.values()].sort((a, b) =>
    compareUnicodeCodePoints(a.existingItemId, b.existingItemId),
  )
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
  push: PushError,
): string | null {
  const key = typeof unit.unitKey === 'string' ? unit.unitKey.trim() : ''
  const origin = unit.origin
  let originKey: string | null = null
  if (key.length === 0 || key.length > 256) {
    push({ field: 'unitKey', code: 'invalid_unit_key', severity: 'error', message: 'Identificador da unidade ausente ou longo demais.' })
  }
  if (
    !origin ||
    origin.companyId !== companyId ||
    !SHA256_HEX_REGEX.test(origin.contentSha256 ?? '') ||
    !Number.isInteger(origin.sheetIndex) ||
    origin.sheetIndex < 0 ||
    !Number.isInteger(origin.rowNumber) ||
    origin.rowNumber < 1 ||
    !Number.isInteger(origin.unitOrdinal) ||
    origin.unitOrdinal < 1
  ) {
    push({
      field: 'origin',
      code: origin && origin.companyId !== companyId ? 'company_scope_mismatch' : 'invalid_unit_origin',
      severity: 'error',
      message: 'Origem da unidade inválida ou de outra empresa.',
    })
  } else {
    originKey = buildOpeningUnitOriginKey(origin)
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
    }
  }
  return originKey
}

function validateUnitValues(
  unit: OpeningStockUnitInput,
  referenceDate: string | null,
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

  if (!unit.title?.trim() || unit.title.length > limits.maxFieldTextLength) {
    push({ field: 'title', code: 'title_missing', severity: 'error', message: 'Informe a identificação da unidade.' })
  }
  if (!unit.category?.trim() || unit.category.length > limits.maxFieldTextLength) {
    push({ field: 'category', code: 'category_missing', severity: 'error', message: 'Informe a categoria da unidade.' })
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

/**
 * Avaliação pura da revisão. O conteúdo e o contexto do servidor entram como dados; o
 * resultado nunca grava nada. `canConfirm` só é `true` sem nenhum erro bloqueante.
 */
export function evaluateOpeningReview(
  input: ReviewOpeningInput,
  context: OpeningServerValidationContext = {},
): OpeningReviewEvaluation {
  const limits = context.limits ?? OPENING_LIMITS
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
  if (
    !['spreadsheet_conference', 'csv_template', 'manual_conference'].includes(input.cutoff?.sourceKind) ||
    !input.cutoff?.sourceDescription?.trim() ||
    input.cutoff.sourceDescription.length > limits.maxFieldTextLength
  ) {
    pushBatch({ field: 'cutoff.source', code: 'invalid_source', severity: 'error', message: 'Informe o tipo e a descrição da fonte conferida.' })
  }
  if (input.cutoff?.sourceKind !== 'manual_conference') {
    const files = input.auditFiles ?? []
    if (files.length === 0 || files.some((file) => !SHA256_HEX_REGEX.test(file.contentSha256 ?? ''))) {
      pushBatch({ field: 'auditFiles', code: 'invalid_audit_files', severity: 'error', message: 'Fonte em arquivo exige proveniência com hash SHA-256 válido.' })
    }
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
    const originKey = validateUnitStructure(unit, input.companyId, push)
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

    let suggestions: readonly OpeningStockSuggestion[] = []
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
      validateUnitValues(unit, referenceDate, limits, push)
      suggestions = detectStockSuggestions(input.companyId, unit, existingUnits)

      const serial = normalizeSerial(unit.serialNumber)
      if (serial !== null) {
        if (serials.has(serial)) {
          push({ field: 'serialNumber', code: 'serial_duplicate_in_batch', severity: 'error', message: 'Número de série repetido no lote.' })
        }
        serials.add(serial)
      }

      if (unit.disposition === 'create_physical_unit') {
        if (unit.linkTargetItemId !== null && unit.linkTargetItemId !== undefined) {
          push({ field: 'linkTargetItemId', code: 'link_target_not_allowed', severity: 'error', message: 'Vínculo só é aceito na disposição de vincular.' })
        }
        const acknowledged = new Set(unit.acknowledgedSuggestionItemIds ?? [])
        if (suggestions.some((s) => !acknowledged.has(s.existingItemId))) {
          push({ field: 'acknowledgedSuggestionItemIds', code: 'suggestion_not_acknowledged', severity: 'error', message: 'Há unidade existente sugerida. Reconheça todas ou vincule.' })
        }
      } else if (unit.disposition === 'link_existing_unit') {
        const targetId = unit.linkTargetItemId?.trim() ?? ''
        const target = existingById.get(targetId)
        if (!targetId) {
          push({ field: 'linkTargetItemId', code: 'link_target_missing', severity: 'error', message: 'Informe a unidade existente do vínculo.' })
        } else if (!target || target.companyId !== input.companyId) {
          push({ field: 'linkTargetItemId', code: 'link_target_not_in_company', severity: 'error', message: 'A unidade do vínculo não pertence a esta empresa.' })
        } else if (!PHYSICAL_STATUS_SET.has(target.operationalStatus)) {
          push({ field: 'linkTargetItemId', code: 'link_target_not_physical', severity: 'error', message: 'A unidade do vínculo já saiu do estoque físico.' })
        } else if (
          target.openingUnitOriginKey !== null &&
          target.openingUnitOriginKey !== originKey
        ) {
          push({ field: 'linkTargetItemId', code: 'link_target_not_allowed', severity: 'error', message: 'A unidade já está ligada a outra origem de abertura.' })
        } else if (linkTargets.has(targetId)) {
          push({ field: 'linkTargetItemId', code: 'link_target_duplicated_in_batch', severity: 'error', message: 'A mesma unidade existente foi escolhida duas vezes no lote.' })
        }
        if (targetId) {
          linkTargets.add(targetId)
        }
      } else {
        push({ field: 'disposition', code: 'invalid_unit_key', severity: 'error', message: 'Disposição desconhecida.' })
      }

      const hasBlocking = errors.some((e) => e.severity === 'error')
      const blockedByDecision = errors.some(
        (e) => e.severity === 'error' && e.pendingDecisionId !== undefined,
      )
      const onlySuggestion =
        hasBlocking &&
        errors.filter((e) => e.severity === 'error').every((e) => e.code === 'suggestion_not_acknowledged')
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
      } else if (onlySuggestion) {
        state = 'suggestion_unacknowledged'
        stock.unitsBlocked += 1
      } else if (hasBlocking) {
        state = 'validation_error'
        stock.unitsBlocked += 1
      } else if (unit.disposition === 'link_existing_unit') {
        state = 'ready_to_link'
        stock.unitsToLink += 1
      } else {
        state = 'ready_to_create'
        stock.unitsToCreate += 1
      }

      if (!hasBlocking || state === 'pending_decision_blocked' || state === 'suggestion_unacknowledged') {
        if (OPENING_STOCK_STATUSES.includes(unit.status)) {
          stock.byStatus[unit.status] += 1
        }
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

    unitEvaluations.push({
      unitKey: subjectId ?? '',
      state,
      canonicalUnitOriginKey: originKey,
      suggestions,
      errors,
    })
  }

  const known = stock.costKnownUnits + stock.costConfirmedZeroUnits
  const costed = known + stock.costUnknownUnits
  stock.costCoverage =
    costed === 0 ? 'none' : stock.costUnknownUnits === 0 ? 'complete' : known === 0 ? 'none' : 'partial'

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
  const legacyRecords = (context.existingLegacyRecords ?? []).filter(
    (record) => record.companyId === input.companyId,
  )
  const operationalSales = (context.operationalSales ?? []).filter(
    (sale) => sale.companyId === input.companyId,
  )
  const candidates = detectOverlapCandidates(input.companyId, legacyRecords, operationalSales)
  const overlap = evaluateOverlapDecisions(candidates, input.overlapDecisions ?? [], limits)
  for (const evaluation of overlap.summary.candidatePairs) {
    if (evaluation.state === 'unreconciled') {
      pendingItems.push({
        pendingId: `overlap:${evaluation.pair.pairKey}`,
        kind: 'overlap_unreconciled',
        status: 'open',
        blocksConfirmation: false,
        subjectId: evaluation.pair.pairKey,
        decisionId: null,
        message: 'Sobreposição sem decisão. O legado fica fora do consolidado e visível na própria fonte.',
      })
    } else if (evaluation.state === 'pending_value_decision') {
      pendingItems.push({
        pendingId: `overlap:${evaluation.pair.pairKey}`,
        kind: 'overlap_value_divergence',
        status: 'blocked_by_decision',
        blocksConfirmation: false,
        subjectId: evaluation.pair.pairKey,
        decisionId: 'MIG03-OVERLAP-VALUE-PRECEDENCE',
        message: 'Valores divergem entre as fontes. Fora do consolidado até a decisão de precedência.',
      })
    }
  }

  const straddlingDecisions = input.straddlingMonthDecisions ?? []
  const relative = referenceDate
    ? classifyLegacyRecordsAgainstCutoff(referenceDate, legacyRecords, straddlingDecisions)
    : { straddlingMonths: [], afterCutoffRecordIds: [] }
  const straddlingErrors: OpeningFieldValidationError[] = []
  const decisionKeys = new Set<string>()
  const knownMonthKeys = new Set(
    relative.straddlingMonths.map((month) => `${month.competenceYear}-${month.competenceMonth}`),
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
  for (const month of relative.straddlingMonths) {
    const label = `${month.competenceYear}-${String(month.competenceMonth).padStart(2, '0')}`
    straddlingErrors.push({
      subjectId: label,
      subjectKind: 'straddling_month',
      field: 'competenceMonth',
      code: 'straddling_month_pending',
      severity: 'warning',
      message:
        month.status === 'pending_reconciliation'
          ? 'Mês atravessado pelo corte. O lado de cada registro não é deduzido e o mês fica fora do consolidado.'
          : 'Conciliação explícita registrada. O mês continua fora do consolidado até a decisão do método.',
      pendingDecisionId: 'MIG03-STRADDLING-METHOD',
    })
    pendingItems.push({
      pendingId: `straddling:${label}`,
      kind: 'straddling_month',
      status: month.status === 'explicitly_reconciled' ? 'resolved' : 'open',
      blocksConfirmation: false,
      subjectId: label,
      decisionId: 'MIG03-STRADDLING-METHOD',
      message:
        month.status === 'explicitly_reconciled'
          ? 'Mês atravessado com conciliação explícita registrada.'
          : 'Mês atravessado pendente de conciliação explícita.',
    })
  }
  for (const recordId of relative.afterCutoffRecordIds) {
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
    companyId: input.companyId,
    legacyRecords,
    operationalSales,
    overlap: overlap.summary,
    straddlingMonths: relative.straddlingMonths,
    afterCutoffRecordIds: relative.afterCutoffRecordIds,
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

  return {
    canConfirm,
    resolvedServerBusinessDate: serverDate,
    units: unitEvaluations,
    fieldErrors: allErrors.filter((error) => error.subjectKind !== 'batch'),
    batchErrors: allErrors.filter((error) => error.subjectKind === 'batch'),
    consolidatedPreview: consolidated,
    effectSummary: {
      referenceDate,
      stock,
      balances: balances.summaries,
      overlap: overlap.summary,
      straddlingMonths: relative.straddlingMonths,
      nonEffects: OPENING_NON_EFFECTS,
    },
    pendingItems,
    pendingPolicies: OPENING_PENDING_POLICIES_SNAPSHOT,
  }
}

// ---------------------------------------------------------------------------
// Hashes (mesmo padrão canônico da MIG-02)
// ---------------------------------------------------------------------------

function sortedBy<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  return [...items].sort((a, b) => compareUnicodeCodePoints(keyOf(a), keyOf(b)))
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
      origin: { ...unit.origin, contentSha256: unit.origin.contentSha256.toLowerCase() },
      declaredRowQuantity: unit.declaredRowQuantity,
      provenance: {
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
      entryDate: {
        precision: unit.entryDate.precision,
        businessDate: unit.entryDate.businessDate,
        competenceYear: unit.entryDate.competenceYear,
        competenceMonth: unit.entryDate.competenceMonth,
      },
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
              dueDate: {
                precision: item.dueDate.precision,
                businessDate: item.dueDate.businessDate,
                competenceYear: item.dueDate.competenceYear,
                competenceMonth: item.dueDate.competenceMonth,
              },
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

/**
 * Vincula o estado confiável do servidor lido na revisão: dia de negócio, fuso, abertura
 * existente, sugestões de estoque, pares candidatos, mês atravessado e situação das
 * unidades alvo de vínculo. Mudança nesse conjunto invalida a revisão no primeiro commit.
 */
export async function computeOpeningReviewContextHash(
  input: ReviewOpeningInput,
  context: OpeningServerValidationContext,
): Promise<string> {
  const existingUnits = context.existingStockUnits ?? []
  const legacyRecords = (context.existingLegacyRecords ?? []).filter(
    (record) => record.companyId === input.companyId,
  )
  const operationalSales = (context.operationalSales ?? []).filter(
    (sale) => sale.companyId === input.companyId,
  )
  const candidates = detectOverlapCandidates(input.companyId, legacyRecords, operationalSales)
  const relative = parseIsoDate(input.cutoff.referenceDate)
    ? classifyLegacyRecordsAgainstCutoff(input.cutoff.referenceDate, legacyRecords)
    : { straddlingMonths: [], afterCutoffRecordIds: [] }
  const referencedItemIds = new Set<string>()
  const suggestions = sortedBy(input.stockUnits, (unit) => unit.unitKey).map((unit) => {
    const ids = detectStockSuggestions(input.companyId, unit, existingUnits).map(
      (suggestion) => suggestion.existingItemId,
    )
    ids.forEach((id) => referencedItemIds.add(id))
    if (unit.linkTargetItemId) {
      referencedItemIds.add(unit.linkTargetItemId)
    }
    return [unit.unitKey, ids]
  })
  const referencedStatuses = sortedBy(
    existingUnits.filter((unit) => referencedItemIds.has(unit.itemId)),
    (unit) => unit.itemId,
  ).map((unit) => [unit.itemId, unit.operationalStatus, unit.openingUnitOriginKey])

  const canonical = canonicalJsonStringify({
    contractVersion: OPENING_CONTRACT_VERSION,
    serverBusinessDate: context.serverBusinessDate ?? null,
    serverTimezone: context.serverTimezone ?? null,
    existingOpeningId: context.existingOpening?.openingId ?? null,
    suggestions,
    referencedStatuses,
    overlapCandidates: candidates.map((pair) => [pair.pairKey, pair.valuesDiverge]),
    straddlingMonths: relative.straddlingMonths.map((month) => [
      month.competenceYear,
      month.competenceMonth,
      month.legacyRecordIds,
    ]),
    afterCutoffRecordIds: relative.afterCutoffRecordIds,
  })
  return computeSha256Hex(new TextEncoder().encode(canonical))
}

export { composeMigrationReviewVersion as composeOpeningReviewVersion }
