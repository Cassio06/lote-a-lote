import { parseAggregateMoneyCents, type AggregateMoneyCents } from '../domain/contracts'
import type { FinancialObligationStatus } from '../domain/finance'
import type { PersistedOpeningState } from '../migration/openingTypes'
import { enumerateCompetenceMonths } from './domain'
import type { CompetenceMonthKey } from './types'

export const BI04_PRE_CUTOFF_EXPENSES_RPC = 'query_bi04_precutoff_expenses'
const CONTRACT_VERSION = 'bi04-precutoff-expenses.v1'
const MAX_MONTHS = 120
const DETAIL_LIMIT = 25

export interface Bi04ExpenseMonthRange {
  readonly fromMonth: CompetenceMonthKey
  readonly toMonth: CompetenceMonthKey
}

interface ExpenseRecord {
  readonly id: string
  readonly label: string
  readonly amountCents: AggregateMoneyCents
  readonly recordedAfterOpening: boolean
}

export interface Bi04LegacyExpenseRecord extends ExpenseRecord {
  readonly datePrecision: 'exact_date' | 'month_only'
  readonly businessDate: string | null
  readonly zeroConfirmed: boolean
}

export interface Bi04OperationalExpenseRecord extends ExpenseRecord {
  readonly competenceDate: string
  readonly counterpartyName: string | null
  readonly status: Exclude<FinancialObligationStatus, 'cancelled'>
}

export interface Bi04ExpenseSourceReview<T extends ExpenseRecord> {
  readonly count: number
  readonly subtotalCents: AggregateMoneyCents | null
  readonly records: readonly T[]
  readonly omittedRecordCount: number
}

type CandidateReason = 'same_amount' | 'same_normalized_label'

export interface Bi04ExpenseCandidate {
  readonly legacyExpenseId: string
  readonly obligationId: string
  readonly reasons: readonly CandidateReason[]
  readonly decision: 'undecided'
  readonly legacyRecordListed: boolean
  readonly operationalRecordListed: boolean
}

export interface Bi04ExpenseReviewMonth {
  readonly competenceKey: CompetenceMonthKey
  readonly legacy: Bi04ExpenseSourceReview<Bi04LegacyExpenseRecord>
  readonly operational: Bi04ExpenseSourceReview<Bi04OperationalExpenseRecord>
  readonly candidates: {
    readonly totalCount: number
    readonly items: readonly Bi04ExpenseCandidate[]
    readonly omittedCount: number
  }
}

export interface Bi04PrecutoffExpensesRead {
  readonly companyId: string
  readonly status: 'ready' | 'no_opening' | 'no_eligible_months'
  readonly requested: Bi04ExpenseMonthRange
  readonly eligible: Bi04ExpenseMonthRange | null
  readonly opening: Pick<PersistedOpeningState, 'openingId' | 'referenceDate' | 'reviewVersion' | 'serverTimezone'> | null
  readonly straddlingMonth: { readonly competenceKey: CompetenceMonthKey; readonly withinRequestedWindow: boolean } | null
  readonly truncated: boolean
  readonly months: readonly Bi04ExpenseReviewMonth[]
}

type Raw = Record<string, unknown>

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function cents(value: unknown): AggregateMoneyCents | null {
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) ? parseAggregateMoneyCents(value) : null
}

function monthKey(value: unknown): CompetenceMonthKey | null {
  return typeof value === 'string' && /^(19[7-9][0-9]|20[0-9]{2}|2100)-(0[1-9]|1[0-2])$/.test(value)
    ? value as CompetenceMonthKey
    : null
}

function date(value: unknown): string | null {
  if (typeof value !== 'string' || value.length !== 10 || !monthKey(value.slice(0, 7))) return null
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null
}

function range(raw: unknown): Bi04ExpenseMonthRange | null {
  if (!isRecord(raw)) return null
  const fromMonth = monthKey(raw.fromMonth)
  const toMonth = monthKey(raw.toMonth)
  if (!fromMonth || !toMonth || fromMonth > toMonth) return null
  const monthIndex = (key: CompetenceMonthKey) => Number(key.slice(0, 4)) * 12 + Number(key.slice(5))
  return monthIndex(toMonth) - monthIndex(fromMonth) < MAX_MONTHS ? { fromMonth, toMonth } : null
}

function parseRecord(raw: Raw): ExpenseRecord | null {
  const id = text(raw.id)
  const label = text(raw.label)
  const amountCents = cents(raw.amountCents)
  return id && label && amountCents !== null && typeof raw.recordedAfterOpening === 'boolean'
    ? { id, label, amountCents, recordedAfterOpening: raw.recordedAfterOpening }
    : null
}

function parseLegacyRecord(raw: Raw, month: CompetenceMonthKey): Bi04LegacyExpenseRecord | null {
  const parsed = parseRecord(raw)
  const { datePrecision, zeroConfirmed } = raw
  if (!parsed || (datePrecision !== 'exact_date' && datePrecision !== 'month_only') ||
    typeof zeroConfirmed !== 'boolean') return null
  const businessDate = date(raw.businessDate)
  if (datePrecision === 'month_only' ? raw.businessDate !== null : businessDate?.slice(0, 7) !== month) return null
  return { ...parsed, datePrecision, businessDate, zeroConfirmed }
}

function parseOperationalRecord(raw: Raw, month: CompetenceMonthKey): Bi04OperationalExpenseRecord | null {
  const parsed = parseRecord(raw)
  const competenceDate = date(raw.competenceDate)
  const { status, counterpartyName } = raw
  if (!parsed || raw.datePrecision !== 'exact_date' || !competenceDate || competenceDate.slice(0, 7) !== month ||
    (status !== 'open' && status !== 'partially_paid' && status !== 'paid') ||
    (counterpartyName !== null && typeof counterpartyName !== 'string')) return null
  return { ...parsed, competenceDate, status, counterpartyName }
}

function parseSource<T extends ExpenseRecord>(
  raw: unknown,
  month: CompetenceMonthKey,
  parse: (raw: Raw, month: CompetenceMonthKey) => T | null,
): Bi04ExpenseSourceReview<T> | null {
  if (!isRecord(raw) || !Array.isArray(raw.records) || raw.records.length > DETAIL_LIMIT) return null
  const totalCount = count(raw.count)
  const omittedRecordCount = count(raw.omittedRecordCount)
  if (totalCount === null || omittedRecordCount !== totalCount - raw.records.length) return null
  const subtotalCents = cents(raw.subtotalCents)
  if (totalCount === 0 ? raw.subtotalCents !== null : subtotalCents === null) return null
  const ids = new Set<string>()
  const records: T[] = []
  let shownSubtotal = 0n
  for (const item of raw.records) {
    const record = isRecord(item) ? parse(item, month) : null
    if (!record || ids.has(record.id)) return null
    ids.add(record.id)
    records.push(record)
    shownSubtotal += record.amountCents
  }
  if (subtotalCents !== null && (shownSubtotal > subtotalCents ||
    (omittedRecordCount === 0 && shownSubtotal !== subtotalCents))) return null
  return { count: totalCount, subtotalCents, records, omittedRecordCount }
}

function parseCandidates(
  raw: unknown,
  legacy: Bi04ExpenseReviewMonth['legacy'],
  operational: Bi04ExpenseReviewMonth['operational'],
): Bi04ExpenseReviewMonth['candidates'] | null {
  if (!isRecord(raw) || !Array.isArray(raw.items) || raw.items.length > DETAIL_LIMIT) return null
  const totalCount = count(raw.totalCount)
  const omittedCount = count(raw.omittedCount)
  if (totalCount === null || omittedCount !== totalCount - raw.items.length ||
    BigInt(totalCount) > BigInt(legacy.count) * BigInt(operational.count)) return null

  const seen = new Map<string, Set<string>>()
  const items: Bi04ExpenseCandidate[] = []
  for (const candidate of raw.items) {
    if (!isRecord(candidate) || candidate.decision !== 'undecided' || !Array.isArray(candidate.reasons) ||
      candidate.reasons.length === 0 || candidate.reasons.length > 2) return null
    const legacyExpenseId = text(candidate.legacyExpenseId)
    const obligationId = text(candidate.obligationId)
    if (!legacyExpenseId || !obligationId || seen.get(legacyExpenseId)?.has(obligationId)) return null
    const reasons = new Set<CandidateReason>()
    for (const reason of candidate.reasons) {
      if ((reason !== 'same_amount' && reason !== 'same_normalized_label') || reasons.has(reason)) return null
      reasons.add(reason)
    }
    const legacyRecord = legacy.records.find(({ id }) => id === legacyExpenseId)
    const operationalRecord = operational.records.find(({ id }) => id === obligationId)
    const legacyRecordListed = legacyRecord !== undefined
    const operationalRecordListed = operationalRecord !== undefined
    if (candidate.legacyRecordListed !== legacyRecordListed || candidate.operationalRecordListed !== operationalRecordListed ||
      (!legacyRecordListed && legacy.omittedRecordCount === 0) ||
      (!operationalRecordListed && operational.omittedRecordCount === 0) ||
      (legacyRecord && operationalRecord && (legacyRecord.amountCents === operationalRecord.amountCents) !== reasons.has('same_amount'))) return null
    const matches = seen.get(legacyExpenseId) ?? new Set<string>()
    matches.add(obligationId)
    seen.set(legacyExpenseId, matches)
    items.push({ legacyExpenseId, obligationId, reasons: [...reasons], decision: 'undecided', legacyRecordListed, operationalRecordListed })
  }
  return { totalCount, items, omittedCount }
}

function parseMonth(raw: unknown, competenceKey: CompetenceMonthKey): Bi04ExpenseReviewMonth | null {
  if (!isRecord(raw) || raw.competenceKey !== competenceKey) return null
  const legacy = parseSource(raw.legacy, competenceKey, parseLegacyRecord)
  const operational = parseSource(raw.operational, competenceKey, parseOperationalRecord)
  if (!legacy || !operational) return null
  const candidates = parseCandidates(raw.candidates, legacy, operational)
  return candidates ? { competenceKey, legacy, operational, candidates } : null
}

/** Lê a conferência viva de duas fontes, sem promover cobertura ou inferir duplicidade pelo valor. */
export function parseBi04PrecutoffExpenses(raw: unknown): Bi04PrecutoffExpensesRead | null {
  if (!isRecord(raw) || raw.contractVersion !== CONTRACT_VERSION || raw.singleSnapshot !== true ||
    !Array.isArray(raw.months) || raw.months.length > MAX_MONTHS) return null
  const { status, truncated, evidence, deduction, limits } = raw
  if ((status !== 'ready' && status !== 'no_opening' && status !== 'no_eligible_months') ||
    typeof truncated !== 'boolean' || !isRecord(evidence) || evidence.kind !== 'live_read_not_sealed' ||
    evidence.sealedByOpening !== false || evidence.promotesCoverage !== false ||
    !isRecord(deduction) || deduction.allowed !== false ||
    !isRecord(limits) || limits.recordsPerSourcePerMonth !== DETAIL_LIMIT || limits.candidatePairsPerMonth !== DETAIL_LIMIT) return null
  const companyId = text(raw.companyId)
  const requested = range(raw.requested)
  if (!companyId || !requested) return null
  if (status === 'no_opening') {
    return raw.opening === null && raw.eligible === null && raw.straddlingMonth === null && raw.months.length === 0 && !truncated
      ? { companyId, status, requested, eligible: null, opening: null, straddlingMonth: null, truncated, months: [] }
      : null
  }

  if (!isRecord(raw.opening) || raw.opening.cutoffSemantics !== 'end_of_day_inclusive') return null
  const openingId = text(raw.opening.openingId)
  const referenceDate = date(raw.opening.referenceDate)
  const reviewVersion = text(raw.opening.reviewVersion)
  const serverTimezone = text(raw.opening.serverTimezone)
  if (!openingId || !referenceDate || !reviewVersion || !serverTimezone) return null
  const opening = { openingId, referenceDate, reviewVersion, serverTimezone }

  const cutoffDay = new Date(`${referenceDate}T00:00:00Z`)
  const lastDay = new Date(Date.UTC(cutoffDay.getUTCFullYear(), cutoffDay.getUTCMonth() + 1, 0)).getUTCDate()
  const monthEndsOnCutoff = cutoffDay.getUTCDate() === lastDay
  const cutoffMonth = monthKey(referenceDate.slice(0, 7))!
  const isEligible = (month: CompetenceMonthKey) => month < cutoffMonth || (monthEndsOnCutoff && month === cutoffMonth)
  const expected = enumerateCompetenceMonths(requested.fromMonth, requested.toMonth)
    .map(({ competenceKey }) => competenceKey)
    .filter(isEligible)
  let straddlingMonth: Bi04PrecutoffExpensesRead['straddlingMonth'] = null
  if (monthEndsOnCutoff) {
    if (raw.straddlingMonth !== null) return null
  } else {
    if (!isRecord(raw.straddlingMonth) || raw.straddlingMonth.competenceKey !== cutoffMonth ||
      raw.straddlingMonth.excluded !== true) return null
    const withinRequestedWindow = requested.fromMonth <= cutoffMonth && cutoffMonth <= requested.toMonth
    if (raw.straddlingMonth.withinRequestedWindow !== withinRequestedWindow) return null
    straddlingMonth = { competenceKey: cutoffMonth, withinRequestedWindow }
  }
  if (expected.length === 0) {
    return status === 'no_eligible_months' && raw.eligible === null && raw.months.length === 0 && !truncated
      ? { companyId, status, requested, eligible: null, opening, straddlingMonth, truncated, months: [] }
      : null
  }
  const eligible = range(raw.eligible)
  if (status !== 'ready' || !eligible || eligible.fromMonth !== expected[0] || eligible.toMonth !== expected.at(-1) ||
    raw.months.length !== expected.length) return null
  const months: Bi04ExpenseReviewMonth[] = []
  for (const [index, key] of expected.entries()) {
    const parsed = parseMonth(raw.months[index], key)
    if (!parsed) return null
    months.push(parsed)
  }
  if (truncated !== months.some((month) => month.legacy.omittedRecordCount > 0 ||
    month.operational.omittedRecordCount > 0 || month.candidates.omittedCount > 0)) return null
  return { companyId, status, requested, eligible, opening, straddlingMonth, truncated, months }
}
