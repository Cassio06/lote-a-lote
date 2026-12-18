import { resolveBusinessTimezone, resolveCompanyBusinessDate } from '../app/businessDate'
import {
  parseMoneyCents,
  type AggregateMoneyCents,
  type ItemOperationalStatus,
  type MoneyCents,
} from '../domain/contracts'
import {
  EXITED_STATUSES,
  MAX_AGE_DAYS,
  PHYSICAL_STATUSES,
  isExitedStatus,
  isPhysicalStatus,
} from '../domain/inventory'
import type { InventoryListItem } from '../inventory/types'
import {
  AGING_BAND_LABELS,
  AGING_BAND_ORDER,
  ALERTABLE_AGING_BANDS,
  ALERT_RESOLUTION_NOTE_MAX_LENGTH,
  ALT01_CONTRACT_VERSION,
  DEFAULT_AGING_THRESHOLDS,
  DEFAULT_STATUS_ALERT_POLICY,
  MAX_ALERT_SNOOZE_DAYS,
  STOCK_AGING_AGE_UNAVAILABLE_REASONS,
  StockAlertValidationError,
  type AgingBand,
  type AgingBandReportRow,
  type AgingThresholds,
  type AlertEligibilityState,
  type AlertableAgingBand,
  type CategoryAgingPolicy,
  type CategoryAgingReportRow,
  type CycleAgeEvaluation,
  type EvaluateStockAgingAlertsInput,
  type MonetaryCoverageAggregate,
  type MonetaryCoverageStatus,
  type ResolvedCategoryAgingPolicy,
  type StockAgingAgeState,
  type StockAgingAlertCandidate,
  type StockAgingReport,
  type StockAlertDeduplicationKey,
  type StockAlertEvaluationResult,
  type StockAlertPolicySnapshot,
  type StockAlertRecord,
  type StockAlertResolutionReason,
  type StockAlertTransitionResult,
  type StockCapitalBucketSummary,
  type StockUnitAlertDisposition,
  type StockUnitCostBasisState,
  type StockUnitEvaluation,
  type StockUnitListedPriceState,
} from './types'

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/
const MS_PER_DAY = 86_400_000
const MIN_VALID_YEAR = 1970
const MAX_VALID_YEAR = 2100

const ALL_OPERATIONAL_STATUSES: readonly ItemOperationalStatus[] = [
  ...PHYSICAL_STATUSES,
  ...EXITED_STATUSES,
]

interface ParsedCalendarDate {
  readonly iso: string
  readonly utcMs: number
}

function parseIsoCalendarDate(raw: string | null | undefined): ParsedCalendarDate | null {
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  const match = ISO_DATE_REGEX.exec(trimmed)
  if (!match) {
    return null
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < MIN_VALID_YEAR || year > MAX_VALID_YEAR || month < 1 || month > 12 || day < 1 || day > 31) {
    return null
  }
  const utcMs = Date.UTC(year, month - 1, day)
  const probe = new Date(utcMs)
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null
  }
  return { iso: trimmed, utcMs }
}

function diffCalendarDays(later: ParsedCalendarDate, earlier: ParsedCalendarDate): number {
  return Math.round((later.utcMs - earlier.utcMs) / MS_PER_DAY)
}

/** Normaliza nome de categoria para comparação determinística entre políticas e itens. */
export function normalizeCategoryKey(category: string): string {
  return category.trim().toLocaleLowerCase('pt-BR')
}

/** Valida limites crescentes em dias inteiros (`1 <= attention < stalled < critical <= MAX_AGE_DAYS`). */
export function validateAgingThresholds(thresholds: AgingThresholds): AgingThresholds {
  const { attentionMinDays, stalledMinDays, criticalMinDays } = thresholds
  const values = [
    ['attentionMinDays', attentionMinDays],
    ['stalledMinDays', stalledMinDays],
    ['criticalMinDays', criticalMinDays],
  ] as const

  for (const [label, value] of values) {
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_AGE_DAYS) {
      throw new StockAlertValidationError(
        'invalid_thresholds',
        `Limite ${label} deve ser inteiro entre 1 e ${MAX_AGE_DAYS} dias (recebido: ${String(value)}).`,
      )
    }
  }

  if (!(attentionMinDays < stalledMinDays && stalledMinDays < criticalMinDays)) {
    throw new StockAlertValidationError(
      'invalid_thresholds',
      `Limites de faixa devem ser estritamente crescentes (recebido: atenção=${attentionMinDays}, parado=${stalledMinDays}, crítico=${criticalMinDays}).`,
    )
  }

  return {
    attentionMinDays,
    stalledMinDays,
    criticalMinDays,
  }
}

export function validateCategoryAgingPolicy(policy: CategoryAgingPolicy): CategoryAgingPolicy {
  const trimmedCategory = policy.category.trim()
  if (trimmedCategory.length === 0) {
    throw new StockAlertValidationError(
      'invalid_category_policy',
      'Política de categoria exige nome de categoria não vazio.',
    )
  }
  const thresholds = validateAgingThresholds(policy.thresholds)
  return {
    category: trimmedCategory,
    thresholds,
    alertOnReserved: Boolean(policy.alertOnReserved),
    alertOnInMaintenance: Boolean(policy.alertOnInMaintenance),
  }
}

function indexCategoryPolicies(
  policies: readonly CategoryAgingPolicy[] | undefined,
): ReadonlyMap<string, CategoryAgingPolicy> {
  const map = new Map<string, CategoryAgingPolicy>()
  if (!policies) {
    return map
  }
  for (const rawPolicy of policies) {
    const validated = validateCategoryAgingPolicy(rawPolicy)
    const key = normalizeCategoryKey(validated.category)
    if (map.has(key)) {
      throw new StockAlertValidationError(
        'duplicate_category_policy',
        `Política duplicada para a categoria "${validated.category}".`,
      )
    }
    map.set(key, validated)
  }
  return map
}

/** Resolve a política aplicável a uma categoria, caindo nos padrões D-08 (16/31/46 e suspensão de reserva/manutenção). */
export function resolveCategoryAgingPolicy(
  category: string,
  policies?: readonly CategoryAgingPolicy[],
): ResolvedCategoryAgingPolicy {
  const indexed = indexCategoryPolicies(policies)
  return resolveCategoryAgingPolicyFromIndex(category, indexed)
}

function resolveCategoryAgingPolicyFromIndex(
  category: string,
  indexed: ReadonlyMap<string, CategoryAgingPolicy>,
): ResolvedCategoryAgingPolicy {
  const normalized = normalizeCategoryKey(category)
  const matched = indexed.get(normalized)
  if (matched) {
    return {
      categoryNormalized: normalized,
      matchedCategory: matched.category,
      policySource: 'category',
      thresholds: matched.thresholds,
      alertOnReserved: matched.alertOnReserved,
      alertOnInMaintenance: matched.alertOnInMaintenance,
    }
  }
  return {
    categoryNormalized: normalized,
    matchedCategory: null,
    policySource: 'default',
    thresholds: DEFAULT_AGING_THRESHOLDS,
    alertOnReserved: DEFAULT_STATUS_ALERT_POLICY.alertOnReserved,
    alertOnInMaintenance: DEFAULT_STATUS_ALERT_POLICY.alertOnInMaintenance,
  }
}

/** Chave canônica durável de deduplicação por `(companyId, itemId, cycleNumber, band)`. */
export function formatStockAlertDeduplicationKey(key: StockAlertDeduplicationKey): string {
  if (key.companyId.trim().length === 0) {
    throw new StockAlertValidationError('invalid_company_id', 'companyId obrigatório na chave de deduplicação.')
  }
  if (key.itemId.trim().length === 0) {
    throw new StockAlertValidationError('invalid_alert_record', 'itemId obrigatório na chave de deduplicação.')
  }
  if (!Number.isSafeInteger(key.cycleNumber) || key.cycleNumber < 1) {
    throw new StockAlertValidationError(
      'invalid_cycle_number',
      `cycleNumber deve ser inteiro positivo >= 1 (recebido: ${String(key.cycleNumber)}).`,
    )
  }
  return `${key.companyId}:${key.itemId}:c${key.cycleNumber}:${key.band}`
}

export function isAlertableAgingBand(band: AgingBand | null): band is AlertableAgingBand {
  return band === 'attention' || band === 'stalled' || band === 'critical'
}

export function compareAgingBands(a: AgingBand, b: AgingBand): number {
  return AGING_BAND_ORDER.indexOf(a) - AGING_BAND_ORDER.indexOf(b)
}

/**
 * Classifica a idade em dias nas faixas RF-09/D-08.
 * Idade indisponível (`null`) ou negativa nunca é forçada para `'healthy'`.
 */
export function classifyAgingBand(
  ageDays: number | null,
  thresholds: AgingThresholds = DEFAULT_AGING_THRESHOLDS,
): AgingBand | null {
  const valid = validateAgingThresholds(thresholds)
  if (ageDays === null || !Number.isSafeInteger(ageDays) || ageDays < 0) {
    return null
  }
  if (ageDays < valid.attentionMinDays) {
    return 'healthy'
  }
  if (ageDays < valid.stalledMinDays) {
    return 'attention'
  }
  if (ageDays < valid.criticalMinDays) {
    return 'stalled'
  }
  return 'critical'
}

/**
 * Apura a idade do ciclo em dias no fuso da empresa (reaproveitando os estados da EST-02/NEG-04).
 * Sem data confiável (ausente, malformada, impossível no calendário ou futura), sinaliza idade
 * indisponível sem inventar data ou zerar idade.
 */
export function evaluateCycleAge(input: {
  readonly cycleNumber: number
  readonly operationalStatus: ItemOperationalStatus
  readonly cycleEntryDate: string | null
  readonly cycleExitDate?: string | null
  readonly businessDate: string
}): CycleAgeEvaluation {
  if (!Number.isSafeInteger(input.cycleNumber) || input.cycleNumber < 1) {
    throw new StockAlertValidationError(
      'invalid_cycle_number',
      `Número de ciclo inválido: ${String(input.cycleNumber)}.`,
    )
  }
  const today = parseIsoCalendarDate(input.businessDate)
  if (!today) {
    throw new StockAlertValidationError(
      'invalid_business_date',
      `Data de negócio inválida: "${input.businessDate}".`,
    )
  }

  const rawEntry = input.cycleEntryDate?.trim() ?? ''
  const rawExit = input.cycleExitDate?.trim() ?? ''
  const exited = isExitedStatus(input.operationalStatus)

  const unavailable = (ageState: Exclude<StockAgingAgeState, 'known'>): CycleAgeEvaluation => ({
    cycleNumber: input.cycleNumber,
    entryDate: rawEntry === '' ? null : rawEntry,
    exitDate: rawExit === '' ? null : rawExit,
    referenceDate: today.iso,
    ageState,
    ageDays: null,
    isAvailable: false,
    unavailableReason: STOCK_AGING_AGE_UNAVAILABLE_REASONS[ageState],
  })

  if (rawEntry === '') {
    return unavailable('no_entry_date')
  }
  const parsedEntry = parseIsoCalendarDate(rawEntry)
  if (!parsedEntry) {
    return unavailable('invalid_entry_date')
  }
  if (parsedEntry.utcMs > today.utcMs) {
    return unavailable('future_entry_date')
  }

  if (exited) {
    if (rawExit === '') {
      return unavailable('exit_not_recorded')
    }
    const parsedExit = parseIsoCalendarDate(rawExit)
    if (!parsedExit) {
      return unavailable('invalid_exit_date')
    }
    if (parsedExit.utcMs > today.utcMs) {
      return unavailable('future_exit_date')
    }
    if (parsedExit.utcMs < parsedEntry.utcMs) {
      return unavailable('invalid_exit_date')
    }
    const ageDays = diffCalendarDays(parsedExit, parsedEntry)
    return {
      cycleNumber: input.cycleNumber,
      entryDate: parsedEntry.iso,
      exitDate: parsedExit.iso,
      referenceDate: parsedExit.iso,
      ageState: 'known',
      ageDays,
      isAvailable: true,
      unavailableReason: null,
    }
  }

  const ageDays = diffCalendarDays(today, parsedEntry)
  return {
    cycleNumber: input.cycleNumber,
    entryDate: parsedEntry.iso,
    exitDate: null,
    referenceDate: today.iso,
    ageState: 'known',
    ageDays,
    isAvailable: true,
    unavailableReason: null,
  }
}

/** Determina se a situação operacional da unidade é elegível, suspensa por política ou saída definitiva. */
export function resolveAlertEligibility(
  status: ItemOperationalStatus,
  policy: ResolvedCategoryAgingPolicy,
): AlertEligibilityState {
  if (isExitedStatus(status)) {
    return 'exited'
  }
  if (status === 'reserved') {
    return policy.alertOnReserved ? 'eligible' : 'suspended_reserved'
  }
  if (status === 'in_maintenance' || status === 'in_testing') {
    return policy.alertOnInMaintenance ? 'eligible' : 'suspended_in_maintenance'
  }
  return 'eligible'
}

/** Mapeia o status de saída definitiva (EST-02 / NEG-04) para o motivo de resolução do alerta. */
export function mapExitStatusToResolutionReason(
  status: ItemOperationalStatus,
): Extract<StockAlertResolutionReason, 'sold' | 'traded_out' | 'discarded' | 'own_use'> | null {
  if (status === 'sold') {
    return 'sold'
  }
  if (status === 'traded') {
    return 'traded_out'
  }
  if (status === 'discarded') {
    return 'discarded'
  }
  if (status === 'own_use') return 'own_use'
  return null
}

/**
 * Converte uma linha `InventoryListItem` (EST-02 / NEG-04) em `StockAgingAlertCandidate`,
 * reaproveitando o ciclo vigente, a data de entrada do ciclo, o custo total do ciclo e o preço anunciado.
 */
export function alertCandidateFromInventoryListItem(
  row: InventoryListItem,
  options?: { readonly cycleExitDate?: string | null },
): StockAgingAlertCandidate {
  const cycleNumber = row.cycleNumber ?? 1
  const cycleEntryDate =
    row.cycleEntryDate !== undefined ? row.cycleEntryDate : row.item.entry_date

  let totalCostCents: MoneyCents | null = null
  if (row.costState === 'declared') {
    if (row.totalCostCents !== undefined) {
      totalCostCents = row.totalCostCents
    } else {
      const baseCost = cycleNumber >= 2 ? (row.cycleBaseCostCents ?? null) : row.item.allocated_cost_cents
      if (baseCost !== null) {
        const direct = row.directCostCents ?? parseMoneyCents(0)
        totalCostCents = parseMoneyCents(baseCost + direct)
      }
    }
  }

  // CA-14: custo declarado sem valor calculável vira "desconhecido"; nunca zero fictício nem erro de lote.
  const costState = row.costState === 'declared' && totalCostCents === null ? 'unknown' : row.costState

  return {
    companyId: row.item.company_id,
    itemId: row.item.id,
    sku: row.item.sku,
    title: row.item.title,
    category: row.item.category,
    condition: row.item.condition,
    operationalStatus: row.item.operational_status,
    cycleNumber,
    cycleEntryDate,
    cycleExitDate: options?.cycleExitDate ?? null,
    currencyCode: row.item.currency_code,
    costState,
    totalCostCents,
    listedPriceCents: row.item.listed_price_cents,
  }
}

function classifyUnitCostBasis(candidate: StockAgingAlertCandidate): {
  readonly state: StockUnitCostBasisState
  readonly cents: MoneyCents | null
} {
  let validatedCents: MoneyCents | null = null
  if (candidate.totalCostCents !== null) {
    try {
      validatedCents = parseMoneyCents(candidate.totalCostCents)
    } catch (error) {
      throw new StockAlertValidationError(
        'invalid_money_value',
        `Custo inválido para a unidade ${candidate.itemId}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  if (candidate.costState === 'declared') {
    if (validatedCents === null) {
      throw new StockAlertValidationError(
        'inconsistent_cost_state',
        `Unidade ${candidate.itemId} com costState "declared" exige totalCostCents não nulo.`,
      )
    }
    return {
      state: validatedCents === 0 ? 'declared_zero' : 'known_positive',
      cents: validatedCents,
    }
  }

  if (validatedCents !== null) {
    throw new StockAlertValidationError(
      'inconsistent_cost_state',
      `Unidade ${candidate.itemId} com costState "${candidate.costState}" não pode informar totalCostCents preenchido.`,
    )
  }

  return { state: 'unknown', cents: null }
}

function classifyUnitListedPrice(candidate: StockAgingAlertCandidate): {
  readonly state: StockUnitListedPriceState
  readonly cents: MoneyCents | null
} {
  if (candidate.listedPriceCents === null) {
    return { state: 'missing', cents: null }
  }
  let validatedCents: MoneyCents
  try {
    validatedCents = parseMoneyCents(candidate.listedPriceCents)
  } catch (error) {
    throw new StockAlertValidationError(
      'invalid_money_value',
      `Preço anunciado inválido para a unidade ${candidate.itemId}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  return {
    state: validatedCents === 0 ? 'declared_zero' : 'declared_positive',
    cents: validatedCents,
  }
}

/**
 * Monta a cobertura monetária a partir de contagens e do subtotal exato dos itens conhecidos.
 * Reaproveitada pela agregação em memória e pela leitura do relatório no banco, para que os dois
 * caminhos produzam exatamente o mesmo contrato.
 */
export function monetaryCoverageFromTotals(input: {
  readonly itemCount: number
  readonly knownItemCount: number
  readonly declaredZeroItemCount: number
  /** Soma exata dos itens conhecidos; `null` quando nenhum item possui valor conhecido. */
  readonly knownSubtotalCents: AggregateMoneyCents | null
}): MonetaryCoverageAggregate {
  const { itemCount, knownItemCount, declaredZeroItemCount } = input
  if (itemCount === 0) {
    return {
      itemCount: 0,
      knownItemCount: 0,
      unknownItemCount: 0,
      declaredZeroItemCount: 0,
      coverageStatus: 'empty',
      coverageBasisPoints: null,
      completeTotalCents: 0n,
      knownSubtotalCents: 0n,
    }
  }
  if (
    !Number.isSafeInteger(itemCount) ||
    !Number.isSafeInteger(knownItemCount) ||
    knownItemCount < 0 ||
    knownItemCount > itemCount ||
    declaredZeroItemCount < 0 ||
    declaredZeroItemCount > knownItemCount ||
    (knownItemCount > 0) !== (input.knownSubtotalCents !== null)
  ) {
    throw new StockAlertValidationError(
      'invalid_money_value',
      'Totais de cobertura monetária inconsistentes.',
    )
  }

  let coverageStatus: MonetaryCoverageStatus
  if (knownItemCount === itemCount) {
    coverageStatus = 'complete'
  } else if (knownItemCount === 0) {
    coverageStatus = 'unavailable'
  } else {
    coverageStatus = 'partial'
  }

  return {
    itemCount,
    knownItemCount,
    unknownItemCount: itemCount - knownItemCount,
    declaredZeroItemCount,
    coverageStatus,
    coverageBasisPoints: Math.round((knownItemCount * 10000) / itemCount),
    completeTotalCents: coverageStatus === 'complete' ? input.knownSubtotalCents : null,
    knownSubtotalCents: input.knownSubtotalCents,
  }
}

/** Agrega valores monetários em `bigint` exato mantendo cobertura explícita e diferenciando `null` de `0`. */
export function aggregateMonetaryCoverage(
  values: readonly (MoneyCents | null)[],
): MonetaryCoverageAggregate {
  let knownItemCount = 0
  let declaredZeroItemCount = 0
  let subtotal: AggregateMoneyCents = 0n

  for (const value of values) {
    if (value !== null) {
      const validated = parseMoneyCents(value)
      knownItemCount += 1
      if (validated === 0) {
        declaredZeroItemCount += 1
      }
      subtotal += BigInt(validated)
    }
  }

  return monetaryCoverageFromTotals({
    itemCount: values.length,
    knownItemCount,
    declaredZeroItemCount,
    knownSubtotalCents: knownItemCount > 0 ? subtotal : null,
  })
}

function createEmptyStatusCounts(): Record<ItemOperationalStatus, number> {
  return {
    pending_inspection: 0,
    available: 0,
    reserved: 0,
    in_maintenance: 0,
    in_testing: 0,
    sold: 0,
    returned_for_inspection: 0,
    traded: 0,
    discarded: 0,
    own_use: 0,
  }
}

function createEmptyBandCounts(): Record<AgingBand, number> {
  return {
    healthy: 0,
    attention: 0,
    stalled: 0,
    critical: 0,
  }
}

function createEmptyUnavailableAgeReasonCounts(): Record<Exclude<StockAgingAgeState, 'known'>, number> {
  return {
    no_entry_date: 0,
    invalid_entry_date: 0,
    future_entry_date: 0,
    exit_not_recorded: 0,
    invalid_exit_date: 0,
    future_exit_date: 0,
  }
}

function summarizeCapitalBucket(units: readonly StockUnitEvaluation[]): StockCapitalBucketSummary {
  const countsByStatus = createEmptyStatusCounts()
  const costs: (MoneyCents | null)[] = []
  const prices: (MoneyCents | null)[] = []

  for (const unit of units) {
    countsByStatus[unit.operationalStatus] += 1
    costs.push(unit.knownCostCents)
    prices.push(unit.knownListedPriceCents)
  }

  return {
    itemCount: units.length,
    costCapital: aggregateMonetaryCoverage(costs),
    estimatedSaleValue: aggregateMonetaryCoverage(prices),
    countsByStatus,
  }
}

function buildStockAgingReport(input: {
  readonly companyId: string
  readonly timezone: string
  readonly businessDate: string
  readonly evaluatedAt: string
  readonly unitEvaluations: readonly StockUnitEvaluation[]
}): StockAgingReport {
  const physicalUnits = input.unitEvaluations.filter((unit) => unit.isPhysical)

  const attentionOrOlderUnits = physicalUnits.filter(
    (unit) => unit.band !== null && isAlertableAgingBand(unit.band),
  )
  const stalledOrCriticalUnits = physicalUnits.filter(
    (unit) => unit.band === 'stalled' || unit.band === 'critical',
  )
  const criticalOnlyUnits = physicalUnits.filter((unit) => unit.band === 'critical')
  const suspendedUnits = physicalUnits.filter(
    (unit) =>
      unit.eligibility === 'suspended_reserved' || unit.eligibility === 'suspended_in_maintenance',
  )
  const unavailableAgeUnits = physicalUnits.filter((unit) => !unit.age.isAvailable)

  const unavailableReasonCounts = createEmptyUnavailableAgeReasonCounts()
  for (const unit of unavailableAgeUnits) {
    if (unit.age.ageState !== 'known') {
      unavailableReasonCounts[unit.age.ageState] += 1
    }
  }

  const byBand: AgingBandReportRow[] = AGING_BAND_ORDER.map((band) => {
    const bucketUnits = physicalUnits.filter((unit) => unit.band === band)
    return {
      band,
      label: AGING_BAND_LABELS[band],
      ...summarizeCapitalBucket(bucketUnits),
    }
  })

  const categoryGroups = new Map<string, { displayCategory: string; units: StockUnitEvaluation[] }>()
  for (const unit of physicalUnits) {
    const key = normalizeCategoryKey(unit.category)
    const group = categoryGroups.get(key)
    if (group) {
      group.units.push(unit)
    } else {
      categoryGroups.set(key, {
        displayCategory: unit.policy.matchedCategory ?? unit.category.trim(),
        units: [unit],
      })
    }
  }

  const byCategory: CategoryAgingReportRow[] = [...categoryGroups.values()]
    .sort((a, b) => a.displayCategory.localeCompare(b.displayCategory, 'pt-BR'))
    .map(({ displayCategory, units }) => {
      const countsByBand = createEmptyBandCounts()
      let ageUnavailableCount = 0
      let suspendedActionableCount = 0
      for (const unit of units) {
        if (unit.band !== null) {
          countsByBand[unit.band] += 1
        } else {
          ageUnavailableCount += 1
        }
        if (
          unit.eligibility === 'suspended_reserved' ||
          unit.eligibility === 'suspended_in_maintenance'
        ) {
          suspendedActionableCount += 1
        }
      }
      return {
        category: displayCategory,
        policy: units[0]!.policy,
        ...summarizeCapitalBucket(units),
        countsByBand,
        ageUnavailableCount,
        suspendedActionableCount,
      }
    })

  return {
    contractVersion: ALT01_CONTRACT_VERSION,
    companyId: input.companyId,
    timezone: input.timezone,
    businessDate: input.businessDate,
    evaluatedAt: input.evaluatedAt,
    allPhysical: summarizeCapitalBucket(physicalUnits),
    attentionOrOlder: summarizeCapitalBucket(attentionOrOlderUnits),
    stalledOrCritical: summarizeCapitalBucket(stalledOrCriticalUnits),
    criticalOnly: summarizeCapitalBucket(criticalOnlyUnits),
    suspendedByStatus: summarizeCapitalBucket(suspendedUnits),
    unavailableAge: {
      ...summarizeCapitalBucket(unavailableAgeUnits),
      countsByReason: unavailableReasonCounts,
    },
    byBand,
    byCategory,
  }
}

function toPolicySnapshot(policy: ResolvedCategoryAgingPolicy): StockAlertPolicySnapshot {
  return {
    policySource: policy.policySource,
    matchedCategory: policy.matchedCategory,
    thresholds: policy.thresholds,
    alertOnReserved: policy.alertOnReserved,
    alertOnInMaintenance: policy.alertOnInMaintenance,
  }
}

function computeSkippedLowerBands(
  currentBand: AlertableAgingBand,
  existingCycleBands: ReadonlySet<AlertableAgingBand>,
): readonly AlertableAgingBand[] {
  const skipped: AlertableAgingBand[] = []
  for (const band of ALERTABLE_AGING_BANDS) {
    if (compareAgingBands(band, currentBand) >= 0) {
      break
    }
    if (!existingCycleBands.has(band)) {
      skipped.push(band)
    }
  }
  return skipped
}

function resolveAlertInPlace(
  alert: StockAlertRecord,
  input: {
    readonly resolvedAt: string
    readonly resolvedBusinessDate: string
    readonly resolutionReason: StockAlertResolutionReason
    readonly resolutionNote?: string | null
  },
): StockAlertRecord {
  return {
    ...alert,
    status: 'resolved',
    resolvedAt: input.resolvedAt,
    resolvedBusinessDate: input.resolvedBusinessDate,
    resolutionReason: input.resolutionReason,
    resolutionNote: input.resolutionNote ?? alert.resolutionNote,
  }
}

function defaultAlertIdFactory(key: StockAlertDeduplicationKey): string {
  return `alt:${formatStockAlertDeduplicationKey(key)}`
}

/**
 * Avalia o estoque de uma empresa no fuso configurado, reconciliando alertas internos com:
 * - deduplicação durável por `(companyId, itemId, cycleNumber, band)`;
 * - preservação integral do histórico de alertas lidos, adiados e resolvidos;
 * - destaque apenas da faixa atual após ausência longa (sem fabricar sequência retroativa);
 * - suspensão de novos avisos acionáveis em `reserved` e `in_maintenance` por padrão
 *   (configurável por categoria) preservando idade, relatório físico e histórico;
 * - resolução automática em saída (`sold`, `traded`, `discarded`) e reinício em novo ciclo;
 * - relatório de capital parado separando custo conhecido, cobertura monetária e preço anunciado.
 */
export function evaluateStockAgingAlerts(
  input: EvaluateStockAgingAlertsInput,
): StockAlertEvaluationResult {
  const companyId = input.companyId.trim()
  if (companyId.length === 0) {
    throw new StockAlertValidationError('invalid_company_id', 'companyId é obrigatório para avaliação.')
  }
  if (!(input.now instanceof Date) || Number.isNaN(input.now.getTime())) {
    throw new StockAlertValidationError('invalid_business_date', 'Instante "now" inválido.')
  }

  const timezone = resolveBusinessTimezone(input.timezone)
  let businessDate: string
  if (input.businessDateOverride !== undefined && input.businessDateOverride !== null) {
    const parsedOverride = parseIsoCalendarDate(input.businessDateOverride)
    if (!parsedOverride) {
      throw new StockAlertValidationError(
        'invalid_business_date',
        `businessDateOverride inválido: "${input.businessDateOverride}".`,
      )
    }
    businessDate = parsedOverride.iso
  } else {
    businessDate = resolveCompanyBusinessDate(timezone, input.now)
  }

  const evaluatedAt = input.now.toISOString()
  const policyIndex = indexCategoryPolicies(input.categoryPolicies)
  const alertIdFactory = input.alertIdFactory ?? defaultAlertIdFactory

  // Validar e indexar alertas existentes preservando histórico e unicidade por dedup key.
  const alertsById = new Map<string, StockAlertRecord>()
  const alertsByDedupKey = new Map<string, StockAlertRecord>()
  const alertIdsByItem = new Map<string, string[]>()

  for (const existing of input.existingAlerts) {
    if (existing.companyId !== companyId) {
      throw new StockAlertValidationError(
        'cross_company_record',
        `Alerta "${existing.id}" pertence à empresa "${existing.companyId}", divergente de "${companyId}".`,
      )
    }
    const canonicalKey = formatStockAlertDeduplicationKey({
      companyId: existing.companyId,
      itemId: existing.itemId,
      cycleNumber: existing.cycleNumber,
      band: existing.band,
    })
    if (existing.deduplicationKey !== canonicalKey) {
      throw new StockAlertValidationError(
        'invalid_alert_record',
        `Chave de deduplicação inconsistente no alerta "${existing.id}": esperado "${canonicalKey}", recebido "${existing.deduplicationKey}".`,
      )
    }
    if (alertsByDedupKey.has(canonicalKey)) {
      throw new StockAlertValidationError(
        'invalid_alert_record',
        `Alerta duplicado na entrada para a chave de deduplicação "${canonicalKey}".`,
      )
    }
    if (alertsById.has(existing.id)) {
      throw new StockAlertValidationError(
        'invalid_alert_record',
        `Identificador de alerta duplicado na entrada: "${existing.id}".`,
      )
    }

    alertsById.set(existing.id, existing)
    alertsByDedupKey.set(canonicalKey, existing)
    const list = alertIdsByItem.get(existing.itemId) ?? []
    list.push(existing.id)
    alertIdsByItem.set(existing.itemId, list)
  }

  const seenCandidateIds = new Set<string>()
  const createdAlerts: StockAlertRecord[] = []
  const resolvedAlerts: StockAlertRecord[] = []
  const reopenedAlerts: StockAlertRecord[] = []
  const suspendedAlertIdSet = new Set<string>()
  const unitEvaluations: StockUnitEvaluation[] = []

  const updateAlert = (updated: StockAlertRecord): void => {
    alertsById.set(updated.id, updated)
    alertsByDedupKey.set(updated.deduplicationKey, updated)
  }

  for (const candidate of input.candidates) {
    if (candidate.companyId !== companyId) {
      throw new StockAlertValidationError(
        'cross_company_record',
        `Unidade "${candidate.itemId}" pertence à empresa "${candidate.companyId}", divergente de "${companyId}".`,
      )
    }
    if (!ALL_OPERATIONAL_STATUSES.includes(candidate.operationalStatus)) {
      throw new StockAlertValidationError(
        'invalid_alert_record',
        `Status operacional desconhecido na unidade "${candidate.itemId}".`,
      )
    }
    if (seenCandidateIds.has(candidate.itemId)) {
      throw new StockAlertValidationError(
        'duplicate_candidate_item',
        `Unidade duplicada na avaliação: "${candidate.itemId}".`,
      )
    }
    seenCandidateIds.add(candidate.itemId)

    const policy = resolveCategoryAgingPolicyFromIndex(candidate.category, policyIndex)
    const age = evaluateCycleAge({
      cycleNumber: candidate.cycleNumber,
      operationalStatus: candidate.operationalStatus,
      cycleEntryDate: candidate.cycleEntryDate,
      cycleExitDate: candidate.cycleExitDate,
      businessDate,
    })
    const band = classifyAgingBand(age.ageDays, policy.thresholds)
    const eligibility = resolveAlertEligibility(candidate.operationalStatus, policy)
    const costBasis = classifyUnitCostBasis(candidate)
    const listedPrice = classifyUnitListedPrice(candidate)

    const itemAlertIds = alertIdsByItem.get(candidate.itemId) ?? []
    const itemAlerts = itemAlertIds.map((id) => alertsById.get(id)!)

    const unitResolvedIds: string[] = []
    const unitReopenedIds: string[] = []
    const suspendedExistingAlertIds: string[] = []
    let createdAlertId: string | null = null
    let activeAlertId: string | null = null
    let disposition: StockUnitAlertDisposition

    const resolveOpenAlert = (
      alert: StockAlertRecord,
      reason: StockAlertResolutionReason,
    ): void => {
      if (alert.status === 'resolved') {
        return
      }
      const resolved = resolveAlertInPlace(alert, {
        resolvedAt: evaluatedAt,
        resolvedBusinessDate: businessDate,
        resolutionReason: reason,
      })
      updateAlert(resolved)
      resolvedAlerts.push(resolved)
      unitResolvedIds.push(resolved.id)
    }

    const exitReason = mapExitStatusToResolutionReason(candidate.operationalStatus)
    if (exitReason !== null) {
      for (const alert of itemAlerts) {
        resolveOpenAlert(alert, exitReason)
      }
      disposition = 'exited_resolved'
    } else {
      // Encerra alertas abertos de ciclos anteriores quando a unidade já avançou para novo ciclo (NEG-04).
      for (const alert of itemAlerts) {
        if (alert.cycleNumber < candidate.cycleNumber && alert.status !== 'resolved') {
          resolveOpenAlert(alert, 'superseded_by_new_cycle')
        }
      }

      const currentCycleAlerts = itemAlerts
        .map((alert) => alertsById.get(alert.id)!)
        .filter((alert) => alert.cycleNumber === candidate.cycleNumber)

      if (
        eligibility === 'suspended_reserved' ||
        eligibility === 'suspended_in_maintenance'
      ) {
        // Suspende novos avisos acionáveis, preservando integralmente idade e histórico existente.
        for (const alert of currentCycleAlerts) {
          if (alert.status !== 'resolved') {
            suspendedExistingAlertIds.push(alert.id)
            suspendedAlertIdSet.add(alert.id)
          }
        }
        disposition = 'suspended_by_status'
      } else if (band === null) {
        disposition = 'age_unavailable'
      } else if (!isAlertableAgingBand(band)) {
        // Faixa saudável: não cria alertas e resolve eventuais alertas abertos reclassificados por ajuste de política.
        for (const alert of currentCycleAlerts) {
          if (alert.status !== 'resolved') {
            resolveOpenAlert(alert, 'reclassified_healthy')
          }
        }
        disposition = 'healthy'
      } else {
        const dedupKeyObj: StockAlertDeduplicationKey = {
          companyId,
          itemId: candidate.itemId,
          cycleNumber: candidate.cycleNumber,
          band,
        }
        const dedupKey = formatStockAlertDeduplicationKey(dedupKeyObj)
        const existingForBand = alertsByDedupKey.get(dedupKey)

        // A fila aponta para a faixa atual: avisos abertos de faixa inferior são substituídos pela mais grave
        // e avisos abertos de faixa superior (política afrouxada) saem da fila. Todos ficam no histórico.
        for (const alert of currentCycleAlerts) {
          if (alert.status === 'resolved') {
            continue
          }
          const comparison = compareAgingBands(alert.band, band)
          if (comparison < 0) {
            resolveOpenAlert(alert, 'superseded_by_higher_band')
          } else if (comparison > 0) {
            resolveOpenAlert(alert, 'superseded_by_policy_change')
          }
        }

        if (existingForBand) {
          if (existingForBand.status === 'resolved') {
            disposition = 'alert_already_resolved_in_cycle'
          } else if (existingForBand.status === 'snoozed') {
            if (
              existingForBand.snoozedUntilBusinessDate !== null &&
              businessDate >= existingForBand.snoozedUntilBusinessDate
            ) {
              const reopened: StockAlertRecord = {
                ...existingForBand,
                status: existingForBand.readAt !== null ? 'read' : 'unread',
              }
              updateAlert(reopened)
              reopenedAlerts.push(reopened)
              unitReopenedIds.push(reopened.id)
              activeAlertId = reopened.id
              disposition = 'alert_reopened_from_snooze'
            } else {
              disposition = 'alert_snoozed_deduplicated'
            }
          } else {
            activeAlertId = existingForBand.id
            disposition = 'alert_active_deduplicated'
          }
        } else {
          const existingCycleBands = new Set<AlertableAgingBand>(
            currentCycleAlerts.map((alert) => alert.band),
          )
          const skippedLowerBands = computeSkippedLowerBands(band, existingCycleBands)
          const newAlertId = alertIdFactory(dedupKeyObj)
          const newAlert: StockAlertRecord = {
            id: newAlertId,
            companyId,
            itemId: candidate.itemId,
            itemSku: candidate.sku,
            itemTitle: candidate.title,
            itemCategory: candidate.category,
            cycleNumber: candidate.cycleNumber,
            band,
            deduplicationKey: dedupKey,
            status: 'unread',
            triggeredAt: evaluatedAt,
            triggeredBusinessDate: businessDate,
            triggeredAgeDays: age.ageDays!,
            skippedLowerBands,
            policySnapshot: toPolicySnapshot(policy),
            readAt: null,
            snoozedAt: null,
            snoozedUntilBusinessDate: null,
            snoozeCount: 0,
            resolvedAt: null,
            resolvedBusinessDate: null,
            resolutionReason: null,
            resolutionNote: null,
          }
          alertsById.set(newAlert.id, newAlert)
          alertsByDedupKey.set(newAlert.deduplicationKey, newAlert)
          const list = alertIdsByItem.get(candidate.itemId) ?? []
          list.push(newAlert.id)
          alertIdsByItem.set(candidate.itemId, list)
          createdAlerts.push(newAlert)
          createdAlertId = newAlert.id
          activeAlertId = newAlert.id
          disposition = 'alert_created'
        }
      }
    }

    unitEvaluations.push({
      companyId,
      itemId: candidate.itemId,
      sku: candidate.sku,
      title: candidate.title,
      category: candidate.category,
      operationalStatus: candidate.operationalStatus,
      isPhysical: isPhysicalStatus(candidate.operationalStatus),
      isExited: isExitedStatus(candidate.operationalStatus),
      cycleNumber: candidate.cycleNumber,
      age,
      policy,
      band,
      eligibility,
      costBasisState: costBasis.state,
      knownCostCents: costBasis.cents,
      listedPriceState: listedPrice.state,
      knownListedPriceCents: listedPrice.cents,
      disposition,
      activeAlertId,
      suspendedExistingAlertIds,
      createdAlertId,
      resolvedAlertIds: unitResolvedIds,
      reopenedAlertIds: unitReopenedIds,
    })
  }

  const finalAlerts = [...alertsById.values()]
  const actionableAlerts = finalAlerts.filter(
    (alert) =>
      (alert.status === 'unread' || alert.status === 'read') && !suspendedAlertIdSet.has(alert.id),
  )

  const report = buildStockAgingReport({
    companyId,
    timezone,
    businessDate,
    evaluatedAt,
    unitEvaluations,
  })

  return {
    contractVersion: ALT01_CONTRACT_VERSION,
    companyId,
    timezone,
    businessDate,
    evaluatedAt,
    alerts: finalAlerts,
    createdAlerts,
    resolvedAlerts,
    reopenedAlerts,
    actionableAlerts,
    unitEvaluations,
    report,
  }
}

/** Marca um alerta interno como lido preservando histórico e bloqueando alteração em alerta já resolvido. */
export function markStockAlertRead(
  alert: StockAlertRecord,
  actedAt: string,
): StockAlertTransitionResult {
  if (alert.status === 'resolved') {
    return {
      ok: false,
      code: 'alert_already_resolved',
      message: 'Alerta já resolvido preserva histórico imutável e não pode ser marcado como lido.',
    }
  }
  if (alert.status === 'read') {
    return { ok: true, alert, changed: false }
  }
  if (alert.status === 'snoozed') {
    if (alert.readAt !== null) {
      return { ok: true, alert, changed: false }
    }
    return {
      ok: true,
      changed: true,
      alert: {
        ...alert,
        readAt: actedAt,
      },
    }
  }
  return {
    ok: true,
    changed: true,
    alert: {
      ...alert,
      status: 'read',
      readAt: alert.readAt ?? actedAt,
    },
  }
}

/** Adia um alerta interno até data de negócio futura no fuso da empresa, preservando leitura e contagem de adiamentos. */
export function snoozeStockAlert(
  alert: StockAlertRecord,
  input: {
    readonly businessDate: string
    readonly snoozedUntilBusinessDate: string
    readonly actedAt: string
  },
): StockAlertTransitionResult {
  if (alert.status === 'resolved') {
    return {
      ok: false,
      code: 'alert_already_resolved',
      message: 'Alerta já resolvido não pode ser adiado.',
    }
  }
  const today = parseIsoCalendarDate(input.businessDate)
  if (!today) {
    return {
      ok: false,
      code: 'invalid_business_date',
      message: 'Data de negócio inválida para registrar adiamento.',
    }
  }
  const target = parseIsoCalendarDate(input.snoozedUntilBusinessDate)
  if (!target) {
    return {
      ok: false,
      code: 'invalid_snooze_date',
      message: 'Informe uma data válida (YYYY-MM-DD) para adiar o alerta.',
    }
  }
  const daysAhead = diffCalendarDays(target, today)
  if (daysAhead <= 0) {
    return {
      ok: false,
      code: 'snooze_date_not_future',
      message: 'A data de adiamento deve ser estritamente posterior ao dia de negócio atual.',
    }
  }
  if (daysAhead > MAX_ALERT_SNOOZE_DAYS) {
    return {
      ok: false,
      code: 'snooze_window_exceeded',
      message: `O adiamento aceita no máximo ${MAX_ALERT_SNOOZE_DAYS} dias à frente.`,
    }
  }
  return {
    ok: true,
    changed: true,
    alert: {
      ...alert,
      status: 'snoozed',
      snoozedAt: input.actedAt,
      snoozedUntilBusinessDate: target.iso,
      snoozeCount: alert.snoozeCount + 1,
    },
  }
}

/** Resolve manualmente um alerta preservando integralmente leitura, adiamentos e deduplicação do ciclo. */
export function resolveStockAlertManually(
  alert: StockAlertRecord,
  input: {
    readonly businessDate: string
    readonly actedAt: string
    readonly note?: string | null
  },
): StockAlertTransitionResult {
  if (alert.status === 'resolved') {
    return {
      ok: false,
      code: 'alert_already_resolved',
      message: 'Alerta já resolvido preserva histórico imutável.',
    }
  }
  const today = parseIsoCalendarDate(input.businessDate)
  if (!today) {
    return {
      ok: false,
      code: 'invalid_business_date',
      message: 'Data de negócio inválida para registrar resolução.',
    }
  }
  const trimmedNote = input.note?.trim() ?? ''
  if (trimmedNote.length > ALERT_RESOLUTION_NOTE_MAX_LENGTH) {
    return {
      ok: false,
      code: 'invalid_resolution_note',
      message: `A observação de resolução aceita no máximo ${ALERT_RESOLUTION_NOTE_MAX_LENGTH} caracteres.`,
    }
  }
  return {
    ok: true,
    changed: true,
    alert: resolveAlertInPlace(alert, {
      resolvedAt: input.actedAt,
      resolvedBusinessDate: today.iso,
      resolutionReason: 'manual',
      resolutionNote: trimmedNote === '' ? null : trimmedNote,
    }),
  }
}
