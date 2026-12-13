import type { SaleChannel } from '../domain/sales'
import {
  buildUnitOriginDetail,
  computeAggregateRatioPercent,
  evaluateLegacyCostBasisState,
} from './domain'
import {
  BI02_CONTRACT_VERSION,
  BI02_DEFAULT_MIN_SAMPLE,
  BI02_PENDING_CLASSIFICATION_GROUP_KEY,
  BI02_PROFIT_BASES,
  type Bi02AverageProfit,
  type Bi02ConfirmedAlias,
  type Bi02CoverageEvidence,
  type Bi02CoverageSummary,
  type Bi02CostBasisCounts,
  type Bi02Eligibility,
  type Bi02Evidence,
  type Bi02Exclusion,
  type Bi02AdjustmentAccounting,
  type Bi02Filters,
  type Bi02GroupAnalytics,
  type Bi02GroupBy,
  type Bi02GroupClassification,
  type Bi02LegacyDataset,
  type Bi02Metric,
  type Bi02OperationalDataset,
  type Bi02OperationalSaleFact,
  type Bi02OriginalDescription,
  type Bi02ProfitabilityExclusionReason,
  type Bi02PriorSaleAdjustments,
  type Bi02ProfitCoverage,
  type Bi02ProfitabilityMetrics,
  type Bi02RankedEntry,
  type Bi02Ranking,
  type Bi02RankingMetric,
  type Bi02RankingQuery,
  type Bi02RankingsReport,
  type Bi02RankingsResponse,
  type Bi02SampleFilterEffect,
  type Bi02SampleInfo,
  type Bi02SampledMetric,
  type Bi02ScopeAccounting,
  type Bi02ScopeSnapshot,
  type Bi02SellThroughExclusionReason,
  type Bi02SellThroughMetrics,
  type Bi02SellThroughNumeratorExclusionReason,
  type Bi02TaxonomyFacts,
  type Bi02TurnoverExclusionReason,
  type Bi02TurnoverMetrics,
  type Bi02UnattributedAdjustments,
  type Bi02UnavailableReason,
  type Bi02UnrankedEntry,
  type Bi02VolumeExclusionReason,
  type Bi02VolumeMetrics,
} from './bi02Types'
import type {
  ConcreteAnalyticsDataSource,
  OperationalSaleAdjustmentLineRecord,
  UnitCostBasisState,
} from './types'

const ISO_DAY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/
const MS_PER_DAY = 86_400_000

// =============================================================================
// Validação de consulta
// =============================================================================

export type Bi02QueryValidationErrorCode =
  | 'invalid_source'
  | 'invalid_date_window'
  | 'invalid_group_by'
  | 'invalid_min_sample'
  | 'unsupported_filter_for_source'
  | 'company_scope_mismatch'
  | 'dataset_missing_for_source'

export class Bi02QueryValidationError extends RangeError {
  readonly code: Bi02QueryValidationErrorCode
  readonly unsupportedFilters: readonly string[]

  constructor(
    code: Bi02QueryValidationErrorCode,
    message: string,
    unsupportedFilters: readonly string[] = [],
  ) {
    super(message)
    this.name = 'Bi02QueryValidationError'
    this.code = code
    this.unsupportedFilters = unsupportedFilters
  }
}

const GROUP_BY_VALUES: readonly Bi02GroupBy[] = ['product', 'category', 'brand', 'model', 'condition']

/** Compara por ponto de código: ordem estável e independente de idioma ou ambiente. */
export function compareCodepoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Converte `YYYY-MM-DD` em número de dias desde a época, validando o calendário. */
export function parseBi02IsoDay(raw: string, label: string): number {
  const match = ISO_DAY_REGEX.exec(raw)
  if (!match) {
    throw new RangeError(`${label}: data ISO inválida "${raw}".`)
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new RangeError(`${label}: data de calendário inválida "${raw}".`)
  }
  return probe.getTime() / MS_PER_DAY
}

/** Dias corridos entre duas datas de negócio (`to - from`); negativo quando `to` precede `from`. */
export function computeBi02DaysBetween(from: string, to: string): number {
  return parseBi02IsoDay(to, 'Data final') - parseBi02IsoDay(from, 'Data inicial')
}

function normalizeFilters(filters: Bi02Filters | undefined): Bi02ScopeSnapshot['filters'] {
  const category = filters?.category?.trim() ?? ''
  const brand = filters?.brand?.trim() ?? ''
  return {
    category: category === '' ? null : category,
    brand: brand === '' ? null : brand,
    condition: filters?.condition ?? 'all',
    salesChannel: filters?.salesChannel ?? 'all',
  }
}

export function validateBi02Query(query: Bi02RankingQuery): {
  /** Escopo com `timezone` vazio: o fuso vem do conjunto de dados da empresa. */
  readonly scope: Bi02ScopeSnapshot
  readonly startDay: number
  readonly endDay: number
} {
  if (query.source !== 'operational' && query.source !== 'legacy' && query.source !== 'reconciled') {
    throw new Bi02QueryValidationError(
      'invalid_source',
      `Fonte analítica inválida: "${String(query.source)}".`,
    )
  }
  if (!GROUP_BY_VALUES.includes(query.groupBy)) {
    throw new Bi02QueryValidationError(
      'invalid_group_by',
      `Agrupamento inválido: "${String(query.groupBy)}".`,
    )
  }
  const minSample = query.minSample ?? BI02_DEFAULT_MIN_SAMPLE
  if (!Number.isSafeInteger(minSample) || minSample < 1) {
    throw new Bi02QueryValidationError(
      'invalid_min_sample',
      `A amostra mínima deve ser um inteiro maior ou igual a 1 (recebido: ${String(minSample)}).`,
    )
  }
  let startDay: number
  let endDay: number
  try {
    startDay = parseBi02IsoDay(query.startDate, 'Início do recorte')
    endDay = parseBi02IsoDay(query.endDate, 'Fim do recorte')
  } catch (error) {
    throw new Bi02QueryValidationError(
      'invalid_date_window',
      error instanceof Error ? error.message : 'Recorte de datas inválido.',
    )
  }
  if (endDay < startDay) {
    throw new Bi02QueryValidationError(
      'invalid_date_window',
      'O fim do recorte não pode preceder o início.',
    )
  }
  const filters = normalizeFilters(query.filters)
  if (query.source !== 'operational') {
    const unsupported: string[] = []
    if (filters.category !== null) unsupported.push('category')
    if (filters.brand !== null) unsupported.push('brand')
    if (filters.condition !== 'all') unsupported.push('condition')
    if (filters.salesChannel !== 'all') unsupported.push('salesChannel')
    if (unsupported.length > 0) {
      throw new Bi02QueryValidationError(
        'unsupported_filter_for_source',
        `A fonte "${query.source}" não suporta os filtros operacionais (${unsupported.join(', ')}); remova-os em vez de ler o total legado global.`,
        unsupported,
      )
    }
  }
  return {
    scope: {
      source: query.source,
      startDate: query.startDate,
      endDate: query.endDate,
      timezone: '',
      groupBy: query.groupBy,
      filters,
      minSample,
      countingUnit: 'physical_unit_cycle',
      groupKey: null,
    },
    startDay,
    endDay,
  }
}

// =============================================================================
// Aritmética exata
// =============================================================================

/** Divisão inteira exata arredondada com meio afastando de zero. */
export function divideRoundedHalfAwayFromZero(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new RangeError('Denominador deve ser estritamente positivo.')
  }
  const negative = numerator < 0n
  const abs = negative ? -numerator : numerator
  const quotient = abs / denominator
  const remainder = abs % denominator
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient
  return negative ? -rounded : rounded
}

function averageWithTwoDecimals(total: number, count: number): number {
  const scaled = divideRoundedHalfAwayFromZero(BigInt(total) * 100n, BigInt(count))
  return Number(scaled) / 100
}

function medianOfSorted(sorted: readonly number[]): number {
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) {
    return sorted[mid] as number
  }
  const left = sorted[mid - 1] as number
  const right = sorted[mid] as number
  return (left + right) / 2
}

// =============================================================================
// Agrupamento preservando variantes (sem fusão por semelhança textual)
// =============================================================================

export interface ResolvedBi02Group {
  readonly key: string
  readonly label: string
  readonly classification: Bi02GroupClassification
}

function describeVariants(taxonomy: Bi02TaxonomyFacts): string {
  const parts: string[] = []
  parts.push(`capacidade ${taxonomy.capacity ?? 'não informada'}`)
  parts.push(`VRAM ${taxonomy.vram ?? 'não informada'}`)
  parts.push(`revisão ${taxonomy.revision ?? 'não informada'}`)
  parts.push(`condição ${taxonomy.condition}`)
  return parts.join(' · ')
}

/**
 * Chave do grupo de uma unidade operacional. Só um alias oficial confirmado une descrições;
 * capacidade, VRAM, revisão e condição sempre separam grupos de modelo. Ausência de
 * categoria ou marca forma um grupo próprio e explícito.
 */
export function resolveBi02Group(taxonomy: Bi02TaxonomyFacts, groupBy: Bi02GroupBy): ResolvedBi02Group {
  switch (groupBy) {
    case 'product':
      return productGroup(taxonomy.originalTitle)
    case 'category': {
      if (taxonomy.category === '') {
        return {
          key: 'category:unspecified',
          label: 'Categoria não informada',
          classification: 'unspecified_dimension',
        }
      }
      return { key: `category:${taxonomy.category}`, label: taxonomy.category, classification: 'explicit' }
    }
    case 'brand': {
      if (taxonomy.brand === null || taxonomy.brand === '') {
        return {
          key: 'brand:unspecified',
          label: 'Marca não informada',
          classification: 'unspecified_dimension',
        }
      }
      return { key: `brand:${taxonomy.brand}`, label: taxonomy.brand, classification: 'explicit' }
    }
    case 'condition': {
      return {
        key: `condition:${taxonomy.condition}`,
        label: taxonomy.condition,
        classification: taxonomy.condition === 'unknown' ? 'unspecified_dimension' : 'explicit',
      }
    }
    case 'model': {
      const variants = [taxonomy.capacity, taxonomy.vram, taxonomy.revision, taxonomy.condition]
      if (taxonomy.alias !== null) {
        return {
          key: `model:${JSON.stringify(['alias', taxonomy.alias.canonicalModelKey, ...variants])}`,
          label: `${taxonomy.alias.canonicalModelKey} (alias oficial) · ${describeVariants(taxonomy)}`,
          classification: 'explicit',
        }
      }
      const base = taxonomy.model !== null && taxonomy.model !== '' ? taxonomy.model : taxonomy.originalTitle
      return {
        key: `model:${JSON.stringify(['raw', taxonomy.brand, base, ...variants])}`,
        label: `${base} · ${describeVariants(taxonomy)}`,
        classification: 'explicit',
      }
    }
  }
}

// D-27: o nome exato identifica um produto, sem inferir marca, modelo ou alias.
function productGroup(name: string): ResolvedBi02Group {
  return { key: `product:${name}`, label: name, classification: 'explicit' }
}

/** Sem alias oficial, as dimensões de taxonomia ficam em classificação pendente. */
export function resolveBi02LegacyGroup(
  alias: Bi02ConfirmedAlias | null,
  groupBy: Exclude<Bi02GroupBy, 'product'>,
): ResolvedBi02Group {
  const pending: ResolvedBi02Group = {
    key: BI02_PENDING_CLASSIFICATION_GROUP_KEY,
    label: 'Classificação pendente',
    classification: 'pending_classification',
  }
  if (alias === null) return pending
  switch (groupBy) {
    case 'model':
      return {
        key: `model:${JSON.stringify(['alias', alias.canonicalModelKey, null, null, null, null])}`,
        label: `${alias.canonicalModelKey} (alias oficial; variantes não informadas no legado)`,
        classification: 'explicit',
      }
    case 'category':
      return alias.category !== null && alias.category !== ''
        ? { key: `category:${alias.category}`, label: alias.category, classification: 'explicit' }
        : pending
    case 'brand':
      return alias.brand !== null && alias.brand !== ''
        ? { key: `brand:${alias.brand}`, label: alias.brand, classification: 'explicit' }
        : pending
    case 'condition':
      return pending
  }
}

// =============================================================================
// Contribuições por unidade (operacional) e por registro (legado)
// =============================================================================

interface Contribution {
  readonly source: ConcreteAnalyticsDataSource
  readonly ref: string
  readonly saleId: string | null
  readonly itemCycleNumber: number | null
  readonly units: number
  readonly returned: boolean
  readonly revenue: bigint | null
  readonly cost: bigint | null
  readonly profit: bigint | null
  readonly profitExclusion: Bi02ProfitabilityExclusionReason | null
  readonly costBasis: UnitCostBasisState
  readonly cash: bigint | null
  readonly entryDays: number | null
  readonly turnoverExclusion: Bi02TurnoverExclusionReason | null
}

interface GroupAccumulator {
  readonly group: ResolvedBi02Group
  readonly contributions: Contribution[]
  readonly volumeExclusions: Array<{ reason: Bi02VolumeExclusionReason; ref: string; units: number }>
  readonly descriptions: Map<string, { text: string; source: ConcreteAnalyticsDataSource; count: number }>
  readonly sources: Set<ConcreteAnalyticsDataSource>
  returnsOfPriorWindowSales: number
  readonly priorAdjustments: Array<{ ref: string; revenue: bigint; impact: bigint | null }>
  readonly cohort: CohortAccumulator
}

interface CohortAccumulator {
  aptAtStart: Set<string>
  entered: Set<string>
  eventExclusions: Array<{ reason: Bi02SellThroughExclusionReason; ref: string }>
  eventsConsidered: number
  numeratorSold: Set<string>
  numeratorReturned: Set<string>
  numeratorExclusions: Array<{ reason: Bi02SellThroughNumeratorExclusionReason; ref: string }>
  nonSaleExits: Set<string>
  unresolvedRefs: string[]
  eventRefs: string[]
}

function createAccumulator(group: ResolvedBi02Group): GroupAccumulator {
  return {
    group,
    contributions: [],
    volumeExclusions: [],
    descriptions: new Map(),
    sources: new Set(),
    returnsOfPriorWindowSales: 0,
    priorAdjustments: [],
    cohort: {
      aptAtStart: new Set(),
      entered: new Set(),
      eventExclusions: [],
      eventsConsidered: 0,
      numeratorSold: new Set(),
      numeratorReturned: new Set(),
      numeratorExclusions: [],
      nonSaleExits: new Set(),
      unresolvedRefs: [],
      eventRefs: [],
    },
  }
}

function getAccumulator(
  map: Map<string, GroupAccumulator>,
  group: ResolvedBi02Group,
): GroupAccumulator {
  const existing = map.get(group.key)
  if (existing) return existing
  const created = createAccumulator(group)
  map.set(group.key, created)
  return created
}

function addDescription(
  acc: GroupAccumulator,
  text: string,
  source: ConcreteAnalyticsDataSource,
): void {
  acc.sources.add(source)
  const mapKey = `${source}\u0000${text}`
  const existing = acc.descriptions.get(mapKey)
  if (existing) {
    existing.count += 1
  } else {
    acc.descriptions.set(mapKey, { text, source, count: 1 })
  }
}

function passesTaxonomyFilters(
  taxonomy: Bi02TaxonomyFacts,
  filters: Bi02ScopeSnapshot['filters'],
): boolean {
  if (filters.category !== null && taxonomy.category !== filters.category) return false
  if (filters.brand !== null && taxonomy.brand !== filters.brand) return false
  if (filters.condition !== 'all' && taxonomy.condition !== filters.condition) return false
  return true
}

function passesSalesChannelFilter(
  channel: SaleChannel | null | undefined,
  filter: SaleChannel | 'all',
): boolean {
  return filter === 'all' || channel === filter
}

function assertSameCompany(expected: string, actual: string, label: string): void {
  if (actual !== expected) {
    throw new Bi02QueryValidationError(
      'company_scope_mismatch',
      `${label} pertence a outra empresa e não pode entrar no recorte (esperada ${expected}, recebida ${actual}).`,
    )
  }
}

function cycleKey(companyId: string, itemId: string, cycle: number): string {
  return `${companyId}|${itemId}|${String(cycle)}`
}

function assertCycle(cycle: number, label: string): void {
  if (!Number.isInteger(cycle) || cycle < 1) {
    throw new RangeError(`${label}: ciclo inválido (${String(cycle)}).`)
  }
}

function evaluateEntry(
  fact: Bi02OperationalSaleFact,
): { readonly days: number | null; readonly exclusion: Bi02TurnoverExclusionReason | null } {
  const { entry, unit } = fact
  if (entry.date === null) {
    return { days: null, exclusion: 'missing_entry_date' }
  }
  if (entry.precision !== 'exact_date') {
    return { days: null, exclusion: 'entry_date_not_exact' }
  }
  if (entry.basis === 'unknown' || (unit.itemCycleNumber >= 2 && entry.basis !== 'cycle_entry')) {
    return { days: null, exclusion: 'cycle_entry_not_proven' }
  }
  const days = computeBi02DaysBetween(entry.date, unit.deliveryDate)
  if (days < 0) {
    return { days: null, exclusion: 'entry_after_sale' }
  }
  return { days, exclusion: null }
}

// =============================================================================
// Montagem de contribuições operacionais
// =============================================================================

interface AdjustmentLineWithRecord {
  readonly adjustmentId: string
  readonly effectiveDate: string
  readonly line: OperationalSaleAdjustmentLineRecord
}

function buildOperationalContribution(
  fact: Bi02OperationalSaleFact,
  lines: readonly AdjustmentLineWithRecord[],
): Contribution {
  const unit = fact.unit
  const detail = buildUnitOriginDetail(unit)
  const returned = lines.some((entry) => entry.line.physicalReturn)
  let revenueAdjustment = 0n
  for (const entry of lines) {
    revenueAdjustment += BigInt(entry.line.revenueAdjustmentCents)
  }
  const revenue = BigInt(unit.netRevenueAmountCents) - revenueAdjustment
  const { days, exclusion: entryExclusion } = evaluateEntry(fact)

  let cost: bigint | null = null
  let profit: bigint | null = null
  let profitExclusion: Bi02ProfitabilityExclusionReason | null = null

  if (detail.costBasisState === 'unknown') {
    profitExclusion = 'cost_unknown'
  } else if (
    lines.some(
      (entry) => entry.line.profitImpactCents === null || entry.line.reintegratedCostCents === null,
    )
  ) {
    profitExclusion = 'adjustment_cost_unknown'
  } else {
    let reintegrated = 0n
    let impact = 0n
    for (const entry of lines) {
      reintegrated += BigInt(entry.line.reintegratedCostCents as number)
      impact += BigInt(entry.line.profitImpactCents as number)
    }
    const baseProfit = detail.profit.status === 'available' ? BigInt(detail.profit.value) : 0n
    cost = BigInt(unit.totalCostCents as number) - reintegrated
    profit = baseProfit + impact
    if (profit !== revenue - cost) {
      throw new RangeError(
        `Lucro líquido da unidade ${unit.saleLineId} (${profit}) diverge de receita líquida (${revenue}) - custo líquido (${cost}) após ajustes NEG-04.`,
      )
    }
  }

  return {
    source: 'operational',
    ref: unit.saleLineId,
    saleId: unit.saleId,
    itemCycleNumber: unit.itemCycleNumber,
    units: 1,
    returned,
    revenue,
    cost,
    profit,
    profitExclusion,
    costBasis: detail.costBasisState,
    cash:
      fact.cashReceivedCents === undefined || fact.cashReceivedCents === null
        ? null
        : BigInt(fact.cashReceivedCents),
    entryDays: days,
    turnoverExclusion: returned ? 'physical_return_reversed' : entryExclusion,
  }
}

function buildLegacyContribution(
  record: Bi02LegacyDataset['sales'][number]['record'],
): Contribution {
  if (!Number.isSafeInteger(record.quantity) || record.quantity < 1) {
    throw new RangeError(
      `Registro legado ${record.legacyRecordId}: quantidade deve ser inteiro positivo.`,
    )
  }
  const costBasis = evaluateLegacyCostBasisState(record.totalCostCents, record.unitCostZeroConfirmed)
  const revenueKnown =
    record.totalRevenueCents !== null &&
    (record.totalRevenueCents > 0 || record.unitSalePriceZeroConfirmed)
  const revenue = revenueKnown ? BigInt(record.totalRevenueCents as number) : null
  const cost = costBasis === 'unknown' ? null : BigInt(record.totalCostCents as number)
  let profit: bigint | null = null
  let profitExclusion: Bi02ProfitabilityExclusionReason | null = null
  if (cost === null) {
    profitExclusion = 'cost_unknown'
  } else if (revenue === null) {
    profitExclusion = 'revenue_unknown'
  } else {
    profit = revenue - cost
  }
  return {
    source: 'legacy',
    ref: record.legacyRecordId,
    saleId: null,
    itemCycleNumber: null,
    units: record.quantity,
    returned: false,
    revenue,
    cost,
    profit,
    profitExclusion,
    costBasis,
    cash: null,
    entryDays: null,
    turnoverExclusion: 'legacy_without_exact_dates',
  }
}

// =============================================================================
// Evidência
// =============================================================================

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareCodepoint)
}

function summarizeExclusions<R extends string>(
  entries: ReadonlyArray<{ reason: R; ref: string; units?: number }>,
): Bi02Exclusion<R>[] {
  const byReason = new Map<R, { count: number; refs: string[] }>()
  for (const entry of entries) {
    const bucket = byReason.get(entry.reason) ?? { count: 0, refs: [] }
    bucket.count += entry.units ?? 1
    bucket.refs.push(entry.ref)
    byReason.set(entry.reason, bucket)
  }
  return [...byReason.entries()]
    .map(([reason, bucket]) => ({ reason, count: bucket.count, refs: sortedUnique(bucket.refs) }))
    .sort((a, b) => compareCodepoint(a.reason, b.reason))
}

function buildEligibility<R extends string>(
  eligible: number,
  exclusions: readonly Bi02Exclusion<R>[],
): Bi02Eligibility<R> {
  const excluded = exclusions.reduce((sum, item) => sum + item.count, 0)
  return { considered: eligible + excluded, eligible, excluded, exclusions }
}

function buildEvidence<R extends string>(
  scope: Bi02ScopeSnapshot,
  groupKey: string,
  sources: readonly ConcreteAnalyticsDataSource[],
  refs: readonly string[],
  eligibility: Bi02Eligibility<R>,
): Bi02Evidence<R> {
  return {
    provenance: {
      contractVersion: BI02_CONTRACT_VERSION,
      sources: [...sources].sort(compareCodepoint) as ConcreteAnalyticsDataSource[],
      recordRefs: sortedUnique(refs),
    },
    scope: { ...scope, groupKey },
    eligibility,
  }
}

function sampleInfo(eligible: number, excluded: number, minimum: number): Bi02SampleInfo {
  return { eligible, excluded, minimum, meetsMinimum: eligible >= minimum }
}

function unavailableSampled<T>(
  reason: Bi02UnavailableReason,
  sample: Bi02SampleInfo,
): Bi02SampledMetric<T> {
  return { status: 'unavailable', value: null, reason, sample }
}

function belowMinimumSampled<T>(sample: Bi02SampleInfo): Bi02SampledMetric<T> {
  return { status: 'below_minimum_sample', value: null, reason: 'below_minimum_sample', sample }
}

// =============================================================================
// Cobertura do recorte: sem evidência, nenhum total sai completo por omissão
// =============================================================================

/** Interpreta a evidência de cobertura; ausente ou `missing` equivale a não verificada. */
export function resolveBi02Coverage(evidence: Bi02CoverageEvidence | undefined): Bi02CoverageSummary {
  if (evidence === undefined) {
    return { declared: 'not_provided', verified: false, reason: 'missing_period_coverage_evidence' }
  }
  const detail = {
    ...(evidence.source === undefined ? {} : { source: evidence.source }),
    ...(evidence.intervals === undefined ? {} : { intervals: evidence.intervals }),
    ...(evidence.note === undefined || evidence.note === null ? {} : { note: evidence.note }),
  }
  if (evidence.declared === 'complete') {
    return { declared: 'complete', verified: true, reason: null, ...detail }
  }
  return {
    declared: evidence.declared,
    verified: false,
    reason: evidence.declared === 'partial' ? 'partial_period_coverage' : 'missing_period_coverage_evidence',
    ...detail,
  }
}

function combinedCoverage(operation: Bi02CoverageSummary, history: Bi02CoverageSummary): Bi02CoverageSummary {
  const bothComplete = operation.verified && history.verified
  const anyCoverage = [operation, history].some(({ declared }) => declared === 'complete' || declared === 'partial')
  return resolveBi02Coverage({
    declared: bothComplete ? 'complete' : anyCoverage ? 'partial' : 'missing',
    intervals: [...(operation.intervals ?? []), ...(history.intervals ?? [])],
    note: [operation.note, history.note].filter(Boolean).join(' '),
  })
}

function coverTotal<T>(
  metric: Bi02Metric<T>,
  coverage: Bi02CoverageSummary,
  knownRecords: number,
): Bi02Metric<T> {
  if (coverage.verified || coverage.reason === null || metric.status !== 'available') return metric
  return {
    status: 'partial',
    knownValue: metric.value,
    knownRecordCount: knownRecords,
    unavailableRecordCount: 0,
    reason: coverage.reason,
  }
}

/** Média sem cobertura verificada vira parcial; mantém o valor conhecido e a amostra. */
function coverAverage<T>(
  metric: Bi02SampledMetric<T>,
  coverage: Bi02CoverageSummary,
): Bi02SampledMetric<T> {
  if (coverage.verified || coverage.reason === null || metric.status !== 'available') return metric
  return {
    status: 'partial',
    knownValue: metric.value,
    knownRecordCount: metric.sample.eligible,
    unavailableRecordCount: 0,
    reason: coverage.reason,
    sample: metric.sample,
  }
}

/** Percentual sem cobertura verificada fica indisponível, como na BI-01. */
function coverPercent<T>(
  metric: Bi02SampledMetric<T>,
  coverage: Bi02CoverageSummary,
): Bi02SampledMetric<T> {
  if (coverage.verified || coverage.reason === null || metric.status !== 'available') return metric
  return { status: 'unavailable', value: null, reason: coverage.reason, sample: metric.sample }
}

// =============================================================================
// Volume
// =============================================================================

function buildVolume(
  acc: GroupAccumulator,
  scope: Bi02ScopeSnapshot,
): Bi02VolumeMetrics {
  let grossUnits = 0
  let returnedUnits = 0
  let resaleNetUnits = 0
  let operationalUnits = 0
  let legacyUnits = 0
  const saleIds = new Set<string>()
  const refs: string[] = []
  for (const item of acc.contributions) {
    grossUnits += item.units
    refs.push(item.ref)
    if (item.source === 'operational') operationalUnits += item.units
    else legacyUnits += item.units
    if (item.returned) {
      returnedUnits += item.units
      continue
    }
    if (item.itemCycleNumber !== null && item.itemCycleNumber >= 2) resaleNetUnits += item.units
    if (item.saleId !== null) saleIds.add(item.saleId)
  }
  const exclusions = summarizeExclusions(acc.volumeExclusions)
  for (const entry of acc.volumeExclusions) refs.push(entry.ref)
  return {
    countingUnit: 'physical_unit_cycle',
    grossUnits,
    returnedUnits,
    netUnits: grossUnits - returnedUnits,
    resaleNetUnits,
    distinctSales: saleIds.size,
    bySource: { operationalUnits, legacyUnits },
    returnsOfPriorWindowSales: acc.returnsOfPriorWindowSales,
    evidence: buildEvidence(
      scope,
      acc.group.key,
      [...acc.sources],
      refs,
      buildEligibility(grossUnits, exclusions),
    ),
  }
}

// =============================================================================
// Giro
// =============================================================================

function buildTurnover(
  acc: GroupAccumulator,
  scope: Bi02ScopeSnapshot,
  coverage: Bi02CoverageSummary,
): Bi02TurnoverMetrics {
  const observed: number[] = []
  const exclusionEntries: Array<{ reason: Bi02TurnoverExclusionReason; ref: string; units: number }> = []
  const refs: string[] = []
  for (const item of acc.contributions) {
    refs.push(item.ref)
    if (item.turnoverExclusion === null && item.entryDays !== null) {
      observed.push(item.entryDays)
    } else {
      exclusionEntries.push({
        reason: item.turnoverExclusion ?? 'missing_entry_date',
        ref: item.ref,
        units: item.units,
      })
    }
  }
  observed.sort((a, b) => a - b)
  const exclusions = summarizeExclusions(exclusionEntries)
  const eligibility = buildEligibility(observed.length, exclusions)
  const sample = sampleInfo(observed.length, eligibility.excluded, scope.minSample)

  let meanDays: Bi02SampledMetric<number>
  let medianDays: Bi02SampledMetric<number>
  if (observed.length === 0) {
    const reason: Bi02UnavailableReason =
      acc.contributions.length === 0
        ? 'no_sales_in_period'
        : acc.contributions.every((item) => item.source === 'legacy')
          ? 'legacy_without_exact_dates'
          : 'no_eligible_turnover_observations'
    meanDays = unavailableSampled(reason, sample)
    medianDays = unavailableSampled(reason, sample)
  } else if (!sample.meetsMinimum) {
    meanDays = belowMinimumSampled(sample)
    medianDays = belowMinimumSampled(sample)
  } else {
    const total = observed.reduce((sum, days) => sum + days, 0)
    meanDays = { status: 'available', value: averageWithTwoDecimals(total, observed.length), sample }
    medianDays = { status: 'available', value: medianOfSorted(observed), sample }
  }
  return {
    definition: 'entry_to_effective_sale_days',
    observedDays: observed,
    meanDays: coverAverage(meanDays, coverage),
    medianDays: coverAverage(medianDays, coverage),
    evidence: buildEvidence(scope, acc.group.key, [...acc.sources], refs, eligibility),
  }
}

// =============================================================================
// Rentabilidade
// =============================================================================

function sumMetric(
  items: readonly Contribution[],
  pick: (item: Contribution) => bigint | null,
  emptyReason: Bi02UnavailableReason,
  partialReason: Bi02UnavailableReason,
): Bi02Metric<bigint> {
  if (items.length === 0) {
    return { status: 'unavailable', value: null, reason: emptyReason }
  }
  let total = 0n
  let knownUnits = 0
  let unknownUnits = 0
  for (const item of items) {
    const value = pick(item)
    if (value === null) {
      unknownUnits += item.units
    } else {
      total += value
      knownUnits += item.units
    }
  }
  if (unknownUnits === 0) return { status: 'available', value: total }
  if (knownUnits === 0) return { status: 'unavailable', value: null, reason: partialReason }
  return {
    status: 'partial',
    knownValue: total,
    knownRecordCount: knownUnits,
    unavailableRecordCount: unknownUnits,
    reason: partialReason,
  }
}

/** Combina uma soma conhecida com registros desconhecidos sem converter lacuna em zero. */
function combineProfit(
  knownValue: bigint,
  knownRecords: number,
  unknownRecords: number,
  emptyReason: Bi02UnavailableReason | null,
): Bi02Metric<bigint> {
  if (emptyReason !== null) {
    return { status: 'unavailable', value: null, reason: emptyReason }
  }
  if (unknownRecords === 0) return { status: 'available', value: knownValue }
  if (knownRecords === 0) return { status: 'unavailable', value: null, reason: 'cost_unknown' }
  return {
    status: 'partial',
    knownValue,
    knownRecordCount: knownRecords,
    unavailableRecordCount: unknownRecords,
    reason: 'incomplete_cost_coverage',
  }
}

function buildProfitability(
  acc: GroupAccumulator,
  scope: Bi02ScopeSnapshot,
  coverage: Bi02CoverageSummary,
  operationalCoverage: Bi02CoverageSummary,
): Bi02ProfitabilityMetrics {
  const net = acc.contributions.filter((item) => !item.returned)
  const returned = acc.contributions.filter((item) => item.returned)
  const minimum = scope.minSample

  const costBasisCounts: { knownPositive: number; confirmedZero: number; unknown: number } = {
    knownPositive: 0,
    confirmedZero: 0,
    unknown: 0,
  }
  let netUnits = 0
  for (const item of net) {
    netUnits += item.units
    if (item.costBasis === 'known_positive') costBasisCounts.knownPositive += item.units
    else if (item.costBasis === 'confirmed_zero') costBasisCounts.confirmedZero += item.units
    else costBasisCounts.unknown += item.units
  }

  const recognizedRevenueCents = sumMetric(
    net,
    (item) => item.revenue,
    net.length === 0 && acc.contributions.length > 0 ? 'no_net_units' : 'no_sales_in_period',
    'no_data',
  )
  const cashItems = scope.source === 'reconciled' ? net.filter((item) => item.source === 'operational') : net
  const cashReceivedCents = sumMetric(cashItems, (item) => item.cash, 'no_sales_in_period', 'no_data')

  const knownNet = net.filter((item) => item.profit !== null)
  const unknownNetUnits = net.reduce((sum, item) => sum + (item.profit === null ? item.units : 0), 0)
  const knownNetUnits = knownNet.reduce((sum, item) => sum + item.units, 0)
  const knownNetProfit = knownNet.reduce((sum, item) => sum + (item.profit as bigint), 0n)
  const knownNetRevenue = knownNet.reduce((sum, item) => sum + (item.revenue as bigint), 0n)
  const knownNetCost = knownNet.reduce((sum, item) => sum + (item.cost as bigint), 0n)

  const returnedResidualProfitCents: Bi02Metric<bigint> =
    returned.length === 0
      ? { status: 'available', value: 0n }
      : sumMetric(returned, (item) => item.profit, 'no_data', 'cost_unknown')

  const returnedKnownProfit =
    returnedResidualProfitCents.status === 'available'
      ? returnedResidualProfitCents.value
      : returnedResidualProfitCents.status === 'partial'
        ? returnedResidualProfitCents.knownValue
        : 0n
  const returnedUnknownUnits = returned.reduce(
    (sum, item) => sum + (item.profit === null ? item.units : 0),
    0,
  )
  const returnedKnownUnits = returned.reduce(
    (sum, item) => sum + (item.profit === null ? 0 : item.units),
    0,
  )

  // Base 1 · coorte de vendas do recorte: unidades líquidas + resíduo das devolvidas.
  const cohortKnownProfit = knownNetProfit + returnedKnownProfit
  const cohortKnownRecords = knownNetUnits + returnedKnownUnits
  const cohortUnknownRecords = unknownNetUnits + returnedUnknownUnits
  const salesCohortProfitCents = combineProfit(
    cohortKnownProfit,
    cohortKnownRecords,
    cohortUnknownRecords,
    acc.contributions.length === 0 ? 'no_sales_in_period' : null,
  )

  // Base 2 · competência: ajustes efetivos no recorte sobre vendas anteriores, no grupo da venda.
  let priorKnownImpact = 0n
  let priorKnownLines = 0
  let priorUnknownLines = 0
  let priorRevenueAdjustment = 0n
  for (const entry of acc.priorAdjustments) {
    priorRevenueAdjustment += entry.revenue
    if (entry.impact === null) {
      priorUnknownLines += 1
    } else {
      priorKnownImpact += entry.impact
      priorKnownLines += 1
    }
  }
  const priorSaleAdjustments: Bi02PriorSaleAdjustments = {
    definition: 'adjustments_effective_in_window_on_sales_before_window',
    lineCount: acc.priorAdjustments.length,
    revenueAdjustmentCents: priorRevenueAdjustment,
    profitImpactCents:
      acc.priorAdjustments.length === 0
        ? { status: 'available', value: 0n }
        : combineProfit(priorKnownImpact, priorKnownLines, priorUnknownLines, null),
    refs: sortedUnique(acc.priorAdjustments.map((entry) => entry.ref)),
  }

  const totalProfitCents =
    acc.contributions.length === 0 && acc.priorAdjustments.length === 0
      ? ({ status: 'unavailable', value: null, reason: 'no_sales_in_period' } as Bi02Metric<bigint>)
      : combineProfit(
          cohortKnownProfit + priorKnownImpact,
          cohortKnownRecords + priorKnownLines,
          cohortUnknownRecords + priorUnknownLines,
          null,
        )

  const sample = sampleInfo(knownNetUnits, unknownNetUnits, minimum)

  let averageProfitPerUnit: Bi02SampledMetric<Bi02AverageProfit>
  let marginPercent: Bi02SampledMetric<number>
  let roiPercent: Bi02SampledMetric<number>

  if (netUnits === 0) {
    const reason: Bi02UnavailableReason =
      acc.contributions.length === 0 ? 'no_sales_in_period' : 'no_net_units'
    averageProfitPerUnit = unavailableSampled(reason, sample)
    marginPercent = unavailableSampled(reason, sample)
    roiPercent = unavailableSampled(reason, sample)
  } else if (knownNetUnits === 0) {
    averageProfitPerUnit = unavailableSampled('cost_unknown', sample)
    marginPercent = unavailableSampled('cost_unknown', sample)
    roiPercent = unavailableSampled('cost_unknown', sample)
  } else {
    const average: Bi02AverageProfit = {
      roundedCents: divideRoundedHalfAwayFromZero(knownNetProfit, BigInt(knownNetUnits)),
      basis: { totalProfitCents: knownNetProfit, units: knownNetUnits },
    }
    if (!sample.meetsMinimum) {
      averageProfitPerUnit = belowMinimumSampled(sample)
    } else if (unknownNetUnits > 0) {
      averageProfitPerUnit = {
        status: 'partial',
        knownValue: average,
        knownRecordCount: knownNetUnits,
        unavailableRecordCount: unknownNetUnits,
        reason: 'incomplete_cost_coverage',
        sample,
      }
    } else {
      averageProfitPerUnit = { status: 'available', value: average, sample }
    }

    if (unknownNetUnits > 0) {
      marginPercent = unavailableSampled('incomplete_cost_coverage', sample)
      roiPercent = unavailableSampled('incomplete_cost_coverage', sample)
    } else if (!sample.meetsMinimum) {
      marginPercent = belowMinimumSampled(sample)
      roiPercent = belowMinimumSampled(sample)
    } else {
      const margin = computeAggregateRatioPercent(knownNetProfit, knownNetRevenue)
      marginPercent =
        margin === null
          ? unavailableSampled('non_positive_revenue_denominator', sample)
          : { status: 'available', value: margin, sample }
      const roi = computeAggregateRatioPercent(knownNetProfit, knownNetCost)
      if (roi === null) {
        const reason: Bi02UnavailableReason =
          knownNetCost === 0n ? 'zero_confirmed_cost_denominator' : 'non_positive_cost_denominator'
        roiPercent = unavailableSampled(reason, sample)
      } else {
        roiPercent = { status: 'available', value: roi, sample }
      }
    }
  }

  let negativeCount = 0
  let negativeSum = 0n
  for (const item of net) {
    if (item.profit !== null && item.profit < 0n) {
      negativeCount += item.units
      negativeSum += item.profit
    }
  }

  const exclusionEntries: Array<{ reason: Bi02ProfitabilityExclusionReason; ref: string; units: number }> = []
  for (const item of acc.contributions) {
    if (item.returned) {
      exclusionEntries.push({ reason: 'physical_return_reversed', ref: item.ref, units: item.units })
    } else if (item.profitExclusion !== null) {
      exclusionEntries.push({ reason: item.profitExclusion, ref: item.ref, units: item.units })
    }
  }
  const exclusions = summarizeExclusions(exclusionEntries)

  const refs = acc.contributions.map((item) => item.ref)
  const eligibility = buildEligibility(knownNetUnits, exclusions)

  return {
    bases: BI02_PROFIT_BASES,
    netUnits,
    costBasisCounts: costBasisCounts as Bi02CostBasisCounts,
    recognizedRevenueCents: coverTotal(recognizedRevenueCents, coverage, netUnits),
    cashReceivedCents: coverTotal(cashReceivedCents, operationalCoverage, cashItems.length),
    knownCostCents: knownNetCost,
    totalProfitCents: coverTotal(
      totalProfitCents,
      coverage,
      cohortKnownRecords + priorKnownLines,
    ),
    salesCohortProfitCents: coverTotal(salesCohortProfitCents, coverage, cohortKnownRecords),
    priorSaleAdjustments: {
      ...priorSaleAdjustments,
      profitImpactCents: coverTotal(
        priorSaleAdjustments.profitImpactCents,
        coverage,
        priorKnownLines,
      ),
    },
    returnedResidualProfitCents,
    averageProfitPerUnit: coverAverage(averageProfitPerUnit, coverage),
    marginPercent: coverPercent(marginPercent, coverage),
    roiPercent: coverPercent(roiPercent, coverage),
    negativeProfit: { unitCount: negativeCount, sumCents: negativeSum },
    evidence: buildEvidence(scope, acc.group.key, [...acc.sources], refs, eligibility),
  }
}

// =============================================================================
// Sell-through
// =============================================================================

function buildSellThrough(
  acc: GroupAccumulator,
  scope: Bi02ScopeSnapshot,
  cohortEvidence: Bi02OperationalDataset['cohort'] | undefined,
  isLegacy: boolean,
  coverage: Bi02CoverageSummary,
): Bi02SellThroughMetrics {
  const cohort = acc.cohort
  const aptAtStart = cohort.aptAtStart.size
  const entered = cohort.entered.size
  const cohortSize = aptAtStart + entered
  const sold = cohort.numeratorSold.size
  const eventExclusions = summarizeExclusions(cohort.eventExclusions)
  const evidenceEligibility: Bi02Eligibility<Bi02SellThroughExclusionReason> = {
    considered: cohort.eventsConsidered,
    eligible: cohortSize,
    excluded: cohort.eventsConsidered - cohortSize,
    exclusions: eventExclusions,
  }
  const sample = sampleInfo(cohortSize, evidenceEligibility.excluded, scope.minSample)

  let reason: Bi02UnavailableReason | null = null
  if (isLegacy) {
    reason = 'legacy_cohort_unknown'
  } else if (scope.filters.salesChannel !== 'all') {
    reason = 'sales_channel_filter_not_applicable_to_cohort'
  } else if (cohortEvidence === undefined || cohortEvidence.start !== 'proven') {
    reason = 'missing_cohort_start_evidence'
  } else if (cohortEvidence.entries !== 'proven') {
    reason = 'missing_cohort_entry_evidence'
  } else if (cohortEvidence.states !== 'proven') {
    reason = 'missing_cohort_state_evidence'
  } else if (cohort.unresolvedRefs.length > 0) {
    reason = 'unresolved_cohort_cycle_state'
  } else if (cohortSize === 0) {
    reason = 'empty_cohort'
  }

  let ratePercent: Bi02SampledMetric<number>
  if (reason !== null) {
    ratePercent = unavailableSampled(reason, sample)
  } else if (!sample.meetsMinimum) {
    ratePercent = belowMinimumSampled(sample)
  } else {
    const rate = computeAggregateRatioPercent(BigInt(sold), BigInt(cohortSize))
    ratePercent =
      rate === null
        ? unavailableSampled('empty_cohort', sample)
        : { status: 'available', value: rate, sample }
  }

  return {
    aptAtStart,
    enteredDuringWindow: entered,
    cohortSize,
    soldFromCohort: sold,
    returnedFromCohort: cohort.numeratorReturned.size,
    nonSaleExits: cohort.nonSaleExits.size,
    ratePercent: coverPercent(ratePercent, coverage),
    numeratorExclusions: summarizeExclusions(cohort.numeratorExclusions),
    evidence: buildEvidence(
      scope,
      acc.group.key,
      isLegacy ? ['legacy'] : ['operational'],
      [...cohort.eventRefs, ...cohort.unresolvedRefs],
      evidenceEligibility,
    ),
  }
}

// =============================================================================
// Ranking determinístico com empates explícitos
// =============================================================================

interface RankCandidate {
  readonly groupKey: string
  readonly primary: bigint | number
  readonly secondary: ReadonlyArray<bigint | number>
}

function compareValues(a: bigint | number, b: bigint | number): number {
  if (typeof a === 'bigint' && typeof b === 'bigint') return a < b ? -1 : a > b ? 1 : 0
  const x = Number(a)
  const y = Number(b)
  return x < y ? -1 : x > y ? 1 : 0
}

function buildRanking(
  coverage: Bi02CoverageSummary,
  metric: Bi02RankingMetric,
  direction: 'descending' | 'ascending',
  tiebreakers: readonly string[],
  candidates: readonly RankCandidate[],
  unranked: readonly Bi02UnrankedEntry[],
): Bi02Ranking {
  const sign = direction === 'descending' ? -1 : 1
  const ordered = [...candidates].sort((a, b) => {
    const primary = compareValues(a.primary, b.primary) * sign
    if (primary !== 0) return primary
    for (let index = 0; index < a.secondary.length; index += 1) {
      // Os desempates secundários seguem a direção declarada em `tiebreakers`.
      const diff = compareValues(a.secondary[index] as bigint | number, b.secondary[index] as bigint | number)
      if (diff !== 0) return diff * secondaryDirection(tiebreakers[index])
    }
    return compareCodepoint(a.groupKey, b.groupKey)
  })
  const ranked: Bi02RankedEntry[] = []
  let position = 0
  while (position < ordered.length) {
    const head = ordered[position] as RankCandidate
    let end = position + 1
    while (end < ordered.length && compareValues((ordered[end] as RankCandidate).primary, head.primary) === 0) {
      end += 1
    }
    const tied = ordered.slice(position, end).map((item) => item.groupKey)
    for (let index = position; index < end; index += 1) {
      const entry = ordered[index] as RankCandidate
      ranked.push({
        rank: position + 1,
        groupKey: entry.groupKey,
        isTied: tied.length > 1,
        tiedGroupKeys: tied.length > 1 ? tied.filter((key) => key !== entry.groupKey) : [],
        sortValue: String(entry.primary),
      })
    }
    position = end
  }
  return {
    metric,
    coverage,
    direction,
    tiebreakers: [...tiebreakers, 'group_key_ascending'],
    ranked,
    unranked: [...unranked].sort((a, b) => compareCodepoint(a.groupKey, b.groupKey)),
  }
}

function secondaryDirection(label: string | undefined): number {
  return label !== undefined && label.endsWith('_ascending') ? 1 : -1
}

function rankGroups(
  groups: readonly Bi02GroupAnalytics[],
  coverage: Bi02CoverageSummary,
  operationalCoverage: Bi02CoverageSummary,
): Readonly<Record<Bi02RankingMetric, Bi02Ranking>> {
  const unavailableUnranked = (
    group: Bi02GroupAnalytics,
    metric: Bi02SampledMetric<unknown> | Bi02Metric<unknown>,
  ): Bi02UnrankedEntry => ({
    groupKey: group.groupKey,
    reason:
      metric.status === 'partial'
        ? 'partial_result_not_comparable'
        : (metric as { reason: Bi02UnavailableReason }).reason,
  })

  const totalProfitOf = (group: Bi02GroupAnalytics): bigint => {
    const metric = group.profitability.totalProfitCents
    return metric.status === 'available' ? metric.value : 0n
  }

  const volumeCandidates: RankCandidate[] = []
  const volumeUnranked: Bi02UnrankedEntry[] = []
  const turnoverCandidates: RankCandidate[] = []
  const turnoverUnranked: Bi02UnrankedEntry[] = []
  const sellCandidates: RankCandidate[] = []
  const sellUnranked: Bi02UnrankedEntry[] = []
  const profitCandidates: RankCandidate[] = []
  const profitUnranked: Bi02UnrankedEntry[] = []
  const averageCandidates: RankCandidate[] = []
  const averageUnranked: Bi02UnrankedEntry[] = []
  const marginCandidates: RankCandidate[] = []
  const marginUnranked: Bi02UnrankedEntry[] = []
  const roiCandidates: RankCandidate[] = []
  const roiUnranked: Bi02UnrankedEntry[] = []

  for (const group of groups) {
    if (group.volume.netUnits > 0) {
      volumeCandidates.push({
        groupKey: group.groupKey,
        primary: group.volume.netUnits,
        secondary: [group.volume.grossUnits],
      })
    } else {
      volumeUnranked.push({
        groupKey: group.groupKey,
        reason: group.volume.grossUnits > 0 ? 'no_net_units' : 'no_sales_in_period',
      })
    }

    const median = group.turnover.medianDays
    const mean = group.turnover.meanDays
    if (median.status === 'available' && mean.status === 'available') {
      turnoverCandidates.push({
        groupKey: group.groupKey,
        primary: median.value,
        secondary: [mean.value, median.sample.eligible],
      })
    } else {
      turnoverUnranked.push(unavailableUnranked(group, median))
    }

    const rate = group.sellThrough.ratePercent
    if (rate.status === 'available') {
      sellCandidates.push({
        groupKey: group.groupKey,
        primary: rate.value,
        secondary: [group.sellThrough.cohortSize],
      })
    } else {
      sellUnranked.push(unavailableUnranked(group, rate))
    }

    const total = group.profitability.totalProfitCents
    if (total.status === 'available') {
      profitCandidates.push({
        groupKey: group.groupKey,
        primary: total.value,
        secondary: [group.profitability.netUnits],
      })
    } else {
      profitUnranked.push(unavailableUnranked(group, total))
    }

    const average = group.profitability.averageProfitPerUnit
    if (average.status === 'available') {
      averageCandidates.push({
        groupKey: group.groupKey,
        primary: average.value.roundedCents,
        secondary: [totalProfitOf(group)],
      })
    } else {
      averageUnranked.push(unavailableUnranked(group, average))
    }

    const margin = group.profitability.marginPercent
    if (margin.status === 'available') {
      marginCandidates.push({
        groupKey: group.groupKey,
        primary: margin.value,
        secondary: [totalProfitOf(group)],
      })
    } else {
      marginUnranked.push(unavailableUnranked(group, margin))
    }

    const roi = group.profitability.roiPercent
    if (roi.status === 'available') {
      roiCandidates.push({
        groupKey: group.groupKey,
        primary: roi.value,
        secondary: [totalProfitOf(group)],
      })
    } else {
      roiUnranked.push(unavailableUnranked(group, roi))
    }
  }

  return {
    volume: buildRanking(coverage, 'volume', 'descending', ['gross_units_descending'], volumeCandidates, volumeUnranked),
    turnover: buildRanking(
      operationalCoverage,
      'turnover',
      'ascending',
      ['mean_days_ascending', 'sample_size_descending'],
      turnoverCandidates,
      turnoverUnranked,
    ),
    sell_through: buildRanking(
      operationalCoverage,
      'sell_through',
      'descending',
      ['cohort_size_descending'],
      sellCandidates,
      sellUnranked,
    ),
    total_profit: buildRanking(
      coverage,
      'total_profit',
      'descending',
      ['net_units_descending'],
      profitCandidates,
      profitUnranked,
    ),
    average_profit_per_unit: buildRanking(
      coverage,
      'average_profit_per_unit',
      'descending',
      ['total_profit_descending'],
      averageCandidates,
      averageUnranked,
    ),
    margin: buildRanking(coverage, 'margin', 'descending', ['total_profit_descending'], marginCandidates, marginUnranked),
    roi: buildRanking(coverage, 'roi', 'descending', ['total_profit_descending'], roiCandidates, roiUnranked),
  }
}

// =============================================================================
// Orquestração pura: dados do backend -> relatório de rankings
// =============================================================================

function finalizeGroups(
  accumulators: Map<string, GroupAccumulator>,
  scope: Bi02ScopeSnapshot,
  groupBy: Bi02GroupBy,
  cohortEvidence: Bi02OperationalDataset['cohort'] | undefined,
  isLegacy: boolean,
  coverage: Bi02CoverageSummary,
  operationalCoverage: Bi02CoverageSummary,
): Bi02GroupAnalytics[] {
  return [...accumulators.values()]
    .sort((a, b) => compareCodepoint(a.group.key, b.group.key))
    .map((acc): Bi02GroupAnalytics => {
      const originalDescriptions: Bi02OriginalDescription[] = [...acc.descriptions.values()].sort(
        (a, b) => compareCodepoint(a.source, b.source) || compareCodepoint(a.text, b.text),
      )
      return {
        coverage,
        groupKey: acc.group.key,
        groupLabel: acc.group.label,
        groupBy,
        classification: acc.group.classification,
        sources: ([...acc.sources] as ConcreteAnalyticsDataSource[]).sort(compareCodepoint),
        originalDescriptions,
        volume: buildVolume(acc, scope),
        turnover: buildTurnover(acc, scope, operationalCoverage),
        profitability: buildProfitability(acc, scope, coverage, operationalCoverage),
        sellThrough: buildSellThrough(acc, scope, cohortEvidence, isLegacy || !acc.sources.has('operational'), operationalCoverage),
      }
    })
}

function computeSampleFilterEffect(
  groups: readonly Bi02GroupAnalytics[],
  minimum: number,
): Bi02SampleFilterEffect {
  const below = groups
    .filter(
      (group) =>
        group.turnover.meanDays.status === 'below_minimum_sample' ||
        group.profitability.averageProfitPerUnit.status === 'below_minimum_sample' ||
        group.profitability.marginPercent.status === 'below_minimum_sample' ||
        group.profitability.roiPercent.status === 'below_minimum_sample' ||
        group.sellThrough.ratePercent.status === 'below_minimum_sample',
    )
    .map((group) => group.groupKey)
    .sort(compareCodepoint)
  return {
    minimum,
    groupsEvaluated: groups.length,
    groupsMeetingMinimum: groups.length - below.length,
    groupsBelowMinimum: below.length,
    belowMinimumGroupKeys: below,
    appliesTo: ['averages', 'percentages'],
  }
}

function addOperational(
  dataset: Bi02OperationalDataset,
  scope: Bi02ScopeSnapshot,
  startDay: number,
  endDay: number,
  accumulators: Map<string, GroupAccumulator>,
): {
  accounting: Omit<Bi02ScopeAccounting, 'legacyRecordsConsidered'>
  unattributed: Bi02UnattributedAdjustments
  adjustments: Bi02AdjustmentAccounting
} {
  const groupBy = scope.groupBy
  const filters = scope.filters
  const dayOf = (iso: string, label: string): number => parseBi02IsoDay(iso, label)

  let outsideWindow = 0
  let filteredOut = 0
  const inWindow: Bi02OperationalSaleFact[] = []
  // Situação de cada linha de venda frente à consulta, para atribuir ajustes sem ambiguidade.
  type LineStatus = 'kept' | 'prior' | 'future' | 'filtered' | 'duplicate'
  const lineStatus = new Map<string, LineStatus>()
  const factByLine = new Map<string, Bi02OperationalSaleFact>()

  for (const fact of dataset.saleFacts) {
    if (factByLine.has(fact.unit.saleLineId)) {
      throw new RangeError(`Linha de venda ${fact.unit.saleLineId} repetida no conjunto de fatos.`)
    }
    factByLine.set(fact.unit.saleLineId, fact)
    assertSameCompany(dataset.companyId, fact.companyId, `Venda ${fact.unit.saleLineId}`)
    assertCycle(fact.unit.itemCycleNumber, `Venda ${fact.unit.saleLineId}`)
    if (
      fact.taxonomy.category !== fact.unit.category ||
      fact.taxonomy.condition !== fact.unit.condition
    ) {
      throw new RangeError(
        `Venda ${fact.unit.saleLineId}: taxonomia diverge da categoria/condição da unidade vendida.`,
      )
    }
    const saleDay = dayOf(fact.unit.deliveryDate, `Venda ${fact.unit.saleLineId}`)
    const passes =
      passesTaxonomyFilters(fact.taxonomy, filters) &&
      passesSalesChannelFilter(fact.unit.salesChannel, filters.salesChannel)
    if (saleDay < startDay || saleDay > endDay) {
      outsideWindow += 1
      lineStatus.set(
        fact.unit.saleLineId,
        !passes ? 'filtered' : saleDay < startDay ? 'prior' : 'future',
      )
      continue
    }
    if (!passes) {
      filteredOut += 1
      lineStatus.set(fact.unit.saleLineId, 'filtered')
      continue
    }
    inWindow.push(fact)
  }

  // Identidade por ciclo: a primeira venda (data, linha) de cada par unidade/ciclo vale uma vez.
  inWindow.sort(
    (a, b) =>
      compareCodepoint(a.unit.deliveryDate, b.unit.deliveryDate) ||
      compareCodepoint(a.unit.saleLineId, b.unit.saleLineId),
  )
  const seenCycles = new Set<string>()
  const kept: Bi02OperationalSaleFact[] = []
  for (const fact of inWindow) {
    const key = cycleKey(dataset.companyId, fact.unit.itemId, fact.unit.itemCycleNumber)
    const acc = getAccumulator(accumulators, resolveBi02Group(fact.taxonomy, groupBy))
    if (seenCycles.has(key)) {
      lineStatus.set(fact.unit.saleLineId, 'duplicate')
      acc.volumeExclusions.push({
        reason: 'duplicate_cycle_identity',
        ref: fact.unit.saleLineId,
        units: 1,
      })
      continue
    }
    seenCycles.add(key)
    lineStatus.set(fact.unit.saleLineId, 'kept')
    kept.push(fact)
  }

  // Ajustes NEG-04: somente os efetivos dentro do recorte entram, uma única vez, atribuídos
  // por linha ao grupo da venda original quando ela é comprovada (competência da BI-01).
  const linesByLine = new Map<string, AdjustmentLineWithRecord[]>()
  const priorReturnLineIds = new Set<string>()
  const unattributedRefs: string[] = []
  let unattributedKnownImpact = 0n
  let unattributedUnknown = 0
  const adjustmentIds = new Set<string>()
  const inWindowAdjustmentIds = new Set<string>()
  const outsideAdjustmentIds = new Set<string>()
  const seenAdjustmentItems = new Set<string>()
  const adjustmentAccounting = {
    linesOnWindowSales: 0,
    linesOnPriorSales: 0,
    linesIgnoredFilteredOut: 0,
    linesIgnoredOnExcludedSales: 0,
    duplicateLinesIgnored: 0,
  }
  const addUnattributed = (ref: string, impact: number | null): void => {
    unattributedRefs.push(ref)
    if (impact === null) unattributedUnknown += 1
    else unattributedKnownImpact += BigInt(impact)
  }

  for (const adjustment of dataset.adjustments ?? []) {
    adjustmentIds.add(adjustment.adjustmentId)
    const effectiveDay = dayOf(adjustment.effectiveDate, `Ajuste ${adjustment.adjustmentId}`)
    if (effectiveDay < startDay || effectiveDay > endDay) {
      outsideAdjustmentIds.add(adjustment.adjustmentId)
      continue
    }
    inWindowAdjustmentIds.add(adjustment.adjustmentId)
    const lines = adjustment.lines ?? []
    if (lines.length === 0) {
      const itemKey = `${adjustment.adjustmentId}|`
      if (seenAdjustmentItems.has(itemKey)) {
        adjustmentAccounting.duplicateLinesIgnored += 1
        continue
      }
      seenAdjustmentItems.add(itemKey)
      addUnattributed(adjustment.adjustmentId, adjustment.profitImpactCents)
      continue
    }
    for (const line of lines) {
      const itemKey = `${adjustment.adjustmentId}|${line.saleLineId}`
      if (seenAdjustmentItems.has(itemKey)) {
        adjustmentAccounting.duplicateLinesIgnored += 1
        continue
      }
      seenAdjustmentItems.add(itemKey)
      const status = lineStatus.get(line.saleLineId)
      if (status === undefined) {
        addUnattributed(`${adjustment.adjustmentId}:${line.saleLineId}`, line.profitImpactCents)
      } else if (status === 'kept') {
        const bucket = linesByLine.get(line.saleLineId) ?? []
        bucket.push({ adjustmentId: adjustment.adjustmentId, effectiveDate: adjustment.effectiveDate, line })
        linesByLine.set(line.saleLineId, bucket)
        adjustmentAccounting.linesOnWindowSales += 1
      } else if (status === 'prior') {
        const fact = factByLine.get(line.saleLineId) as Bi02OperationalSaleFact
        const acc = getAccumulator(accumulators, resolveBi02Group(fact.taxonomy, groupBy))
        acc.sources.add('operational')
        acc.priorAdjustments.push({
          ref: `${adjustment.adjustmentId}:${line.saleLineId}`,
          revenue: BigInt(line.revenueAdjustmentCents),
          impact: line.profitImpactCents === null ? null : BigInt(line.profitImpactCents),
        })
        if (line.physicalReturn) priorReturnLineIds.add(line.saleLineId)
        adjustmentAccounting.linesOnPriorSales += 1
      } else if (status === 'filtered') {
        adjustmentAccounting.linesIgnoredFilteredOut += 1
      } else {
        adjustmentAccounting.linesIgnoredOnExcludedSales += 1
      }
    }
  }

  const contributionByLine = new Map<string, Contribution>()
  for (const fact of kept) {
    const acc = getAccumulator(accumulators, resolveBi02Group(fact.taxonomy, groupBy))
    const contribution = buildOperationalContribution(
      fact,
      linesByLine.get(fact.unit.saleLineId) ?? [],
    )
    contributionByLine.set(fact.unit.saleLineId, contribution)
    acc.contributions.push(contribution)
    addDescription(acc, fact.taxonomy.originalTitle, 'operational')
  }
  for (const lineId of [...priorReturnLineIds].sort(compareCodepoint)) {
    const fact = factByLine.get(lineId) as Bi02OperationalSaleFact
    getAccumulator(accumulators, resolveBi02Group(fact.taxonomy, groupBy)).returnsOfPriorWindowSales += 1
  }

  // Movimentos que nunca viram venda: aparecem como exclusão do volume.
  if (filters.salesChannel === 'all') {
    for (const movement of dataset.movements ?? []) {
      assertSameCompany(dataset.companyId, movement.companyId, `Movimento ${movement.eventId}`)
      assertCycle(movement.itemCycleNumber, `Movimento ${movement.eventId}`)
      const day = dayOf(movement.date, `Movimento ${movement.eventId}`)
      if (day < startDay || day > endDay) continue
      if (!passesTaxonomyFilters(movement.taxonomy, filters)) continue
      const acc = getAccumulator(accumulators, resolveBi02Group(movement.taxonomy, groupBy))
      acc.volumeExclusions.push({ reason: movement.kind, ref: movement.eventId, units: 1 })
      acc.sources.add('operational')
    }
  }

  // Coorte de sell-through: eventos aptos deduplicados por empresa, unidade e ciclo.
  const cohortEvents = dataset.cohort?.events ?? []
  const orderedEvents = [...cohortEvents].sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === 'apt_at_start' ? -1 : 1) ||
      compareCodepoint(a.date, b.date) ||
      compareCodepoint(a.eventId, b.eventId),
  )
  const cohortKeyToGroup = new Map<string, GroupAccumulator>()
  const seenCohortKeys = new Set<string>()
  for (const event of orderedEvents) {
    assertSameCompany(dataset.companyId, event.companyId, `Evento de coorte ${event.eventId}`)
    assertCycle(event.itemCycleNumber, `Evento de coorte ${event.eventId}`)
    if (!passesTaxonomyFilters(event.taxonomy, filters)) continue
    const acc = getAccumulator(accumulators, resolveBi02Group(event.taxonomy, groupBy))
    acc.sources.add('operational')
    acc.cohort.eventsConsidered += 1
    acc.cohort.eventRefs.push(event.eventId)
    const key = cycleKey(event.companyId, event.itemId, event.itemCycleNumber)
    if (event.kind === 'became_apt') {
      const day = dayOf(event.date, `Evento de coorte ${event.eventId}`)
      if (day < startDay || day > endDay) {
        acc.cohort.eventExclusions.push({ reason: 'cohort_event_outside_window', ref: event.eventId })
        continue
      }
    }
    if (seenCohortKeys.has(key)) {
      acc.cohort.eventExclusions.push({ reason: 'duplicate_cohort_event', ref: event.eventId })
      continue
    }
    seenCohortKeys.add(key)
    cohortKeyToGroup.set(key, acc)
    if (event.kind === 'apt_at_start') acc.cohort.aptAtStart.add(key)
    else acc.cohort.entered.add(key)
  }
  for (const unresolved of dataset.cohort?.unresolvedCycles ?? []) {
    assertSameCompany(dataset.companyId, unresolved.companyId, `Ciclo ${unresolved.itemId}`)
    if (!passesTaxonomyFilters(unresolved.taxonomy, filters)) continue
    const acc = getAccumulator(accumulators, resolveBi02Group(unresolved.taxonomy, groupBy))
    acc.sources.add('operational')
    acc.cohort.unresolvedRefs.push(`${unresolved.itemId}#${String(unresolved.itemCycleNumber)}`)
  }

  // Numerador: somente vendas efetivas da própria coorte; devolvidas e fora da coorte ficam fora.
  for (const fact of kept) {
    const key = cycleKey(dataset.companyId, fact.unit.itemId, fact.unit.itemCycleNumber)
    const contribution = contributionByLine.get(fact.unit.saleLineId)
    const owner = cohortKeyToGroup.get(key)
    if (owner === undefined) {
      getAccumulator(accumulators, resolveBi02Group(fact.taxonomy, groupBy)).cohort.numeratorExclusions.push({
        reason: 'sale_not_in_proven_cohort',
        ref: fact.unit.saleLineId,
      })
      continue
    }
    if (contribution?.returned) {
      owner.cohort.numeratorReturned.add(key)
      owner.cohort.numeratorExclusions.push({
        reason: 'physical_return_reversed',
        ref: fact.unit.saleLineId,
      })
      continue
    }
    owner.cohort.numeratorSold.add(key)
  }
  for (const movement of dataset.movements ?? []) {
    if (movement.kind !== 'exchange_out' && movement.kind !== 'discard') continue
    const key = cycleKey(movement.companyId, movement.itemId, movement.itemCycleNumber)
    const day = dayOf(movement.date, `Movimento ${movement.eventId}`)
    const owner = cohortKeyToGroup.get(key)
    if (owner !== undefined && day >= startDay && day <= endDay) {
      owner.cohort.nonSaleExits.add(key)
    }
  }

  return {
    accounting: {
      saleFactsConsidered: dataset.saleFacts.length,
      outsideWindow,
      filteredOut,
      inScope: inWindow.length,
    },
    adjustments: {
      adjustmentsReceived: adjustmentIds.size,
      effectiveInWindow: inWindowAdjustmentIds.size,
      effectiveOutsideWindow: outsideAdjustmentIds.size,
      ...adjustmentAccounting,
      unattributedItems: unattributedRefs.length,
    },
    unattributed: {
      definition: 'adjustments_effective_in_window_without_provable_sale_line',
      count: unattributedRefs.length,
      knownProfitImpactCents: unattributedKnownImpact,
      unknownImpactCount: unattributedUnknown,
      refs: sortedUnique(unattributedRefs),
    },
  }
}

function addLegacy(
  dataset: Bi02LegacyDataset,
  scope: Bi02ScopeSnapshot,
  startDay: number,
  endDay: number,
  accumulators: Map<string, GroupAccumulator>,
): number {
  for (const fact of dataset.sales) {
    const record = fact.record
    const group = scope.groupBy === 'product'
      ? productGroup(record.productName)
      : resolveBi02LegacyGroup(fact.alias, scope.groupBy)
    const acc = getAccumulator(accumulators, group)
    acc.sources.add('legacy')
    const competence = record.competence
    if (competence.precision === 'unknown') {
      acc.volumeExclusions.push({
        reason: 'legacy_competence_unknown',
        ref: record.legacyRecordId,
        units: record.quantity,
      })
      addDescription(acc, record.productName, 'legacy')
      continue
    }
    let inside: boolean
    if (competence.precision === 'exact_date') {
      const day = parseBi02IsoDay(competence.businessDate, `Registro legado ${record.legacyRecordId}`)
      inside = day >= startDay && day <= endDay
      if (!inside) continue
    } else {
      const monthStart = Date.UTC(competence.competenceYear, competence.competenceMonth - 1, 1) / MS_PER_DAY
      const monthEnd = Date.UTC(competence.competenceYear, competence.competenceMonth, 0) / MS_PER_DAY
      if (monthEnd < startDay || monthStart > endDay) continue
      inside = monthStart >= startDay && monthEnd <= endDay
      if (!inside) {
        acc.volumeExclusions.push({
          reason: 'legacy_month_not_fully_inside_window',
          ref: record.legacyRecordId,
          units: record.quantity,
        })
        addDescription(acc, record.productName, 'legacy')
        continue
      }
    }
    acc.contributions.push(buildLegacyContribution(record))
    addDescription(acc, record.productName, 'legacy')
  }
  return dataset.sales.length
}

export interface BuildBi02RankingsParams {
  readonly companyId: string
  readonly query: Bi02RankingQuery
  readonly operational?: Bi02OperationalDataset
  readonly legacy?: Bi02LegacyDataset
}

/**
 * Consolida fatos fornecidos pelo backend em grupos, métricas e rankings. Não consulta banco,
 * não usa relógio e é determinística: a mesma entrada produz exatamente a mesma saída.
 */
export function buildBi02Rankings(params: BuildBi02RankingsParams): Bi02RankingsResponse {
  const { companyId, query } = params
  const validated = validateBi02Query(query)
  if (query.source === 'reconciled' && query.groupBy !== 'product') {
    return {
      available: false,
      contractVersion: BI02_CONTRACT_VERSION,
      source: 'reconciled',
      status: 'unavailable_pending_mig03',
      reason: 'reconciled_pending_mig03',
      groups: null,
      rankings: null,
    }
  }
  const accumulators = new Map<string, GroupAccumulator>()
  let accounting: Omit<Bi02ScopeAccounting, 'legacyRecordsConsidered'> = {
    saleFactsConsidered: 0,
    outsideWindow: 0,
    filteredOut: 0,
    inScope: 0,
  }
  let adjustments: Bi02AdjustmentAccounting = {
    adjustmentsReceived: 0,
    effectiveInWindow: 0,
    effectiveOutsideWindow: 0,
    linesOnWindowSales: 0,
    linesOnPriorSales: 0,
    unattributedItems: 0,
    linesIgnoredFilteredOut: 0,
    linesIgnoredOnExcludedSales: 0,
    duplicateLinesIgnored: 0,
  }
  let unattributed: Bi02UnattributedAdjustments = {
    definition: 'adjustments_effective_in_window_without_provable_sale_line',
    count: 0,
    knownProfitImpactCents: 0n,
    unknownImpactCount: 0,
    refs: [],
  }
  let legacyRecordsConsidered = 0
  const isLegacy = query.source === 'legacy'
  const scope = {
    ...validated.scope,
    timezone: (isLegacy ? params.legacy : params.operational)?.timezone ?? '',
  }

  if (!isLegacy) {
    if (params.operational === undefined) {
      throw new Bi02QueryValidationError(
        'dataset_missing_for_source',
        'A fonte operacional exige o conjunto de dados operacional.',
      )
    }
    assertSameCompany(companyId, params.operational.companyId, 'Conjunto operacional')
    const added = addOperational(params.operational, scope, validated.startDay, validated.endDay, accumulators)
    accounting = added.accounting
    unattributed = added.unattributed
    adjustments = added.adjustments
  }
  if (query.source !== 'operational') {
    if (params.legacy === undefined) {
      throw new Bi02QueryValidationError(
        'dataset_missing_for_source',
        'A fonte legada exige o conjunto de dados legado.',
      )
    }
    assertSameCompany(companyId, params.legacy.companyId, 'Conjunto legado')
    if (params.legacy.timezone !== scope.timezone) {
      throw new RangeError('As fontes de vendas têm fusos diferentes.')
    }
    legacyRecordsConsidered = addLegacy(
      params.legacy,
      scope,
      validated.startDay,
      validated.endDay,
      accumulators,
    )
  }

  const primaryCoverage = resolveBi02Coverage(
    isLegacy ? params.legacy?.coverage : params.operational?.coverage,
  )
  const coverage = query.source === 'reconciled'
    ? combinedCoverage(primaryCoverage, resolveBi02Coverage(params.legacy?.coverage))
    : primaryCoverage
  const groups = finalizeGroups(
    accumulators,
    scope,
    scope.groupBy,
    params.operational?.cohort,
    isLegacy,
    coverage,
    primaryCoverage,
  )
  const narrowFilterActive =
    scope.filters.category !== null ||
    scope.filters.brand !== null ||
    scope.filters.condition !== 'all' ||
    scope.filters.salesChannel !== 'all'
  const profitCoverage: Bi02ProfitCoverage = {
    status: unattributed.count === 0 ? 'fully_attributed' : 'partial_unattributed_adjustments',
    unattributedProfitImpactCents: coverTotal(
      combineProfit(
        unattributed.knownProfitImpactCents,
        unattributed.count - unattributed.unknownImpactCount,
        unattributed.unknownImpactCount,
        null,
      ),
      primaryCoverage,
      unattributed.count - unattributed.unknownImpactCount,
    ),
    narrowFilterActive,
    adjustments,
  }
  const report: Bi02RankingsReport = {
    available: true,
    coverage,
    contractVersion: BI02_CONTRACT_VERSION,
    scope,
    groups,
    rankings: rankGroups(groups, coverage, primaryCoverage),
    sampleFilterEffect: computeSampleFilterEffect(groups, scope.minSample),
    scopeAccounting: { ...accounting, legacyRecordsConsidered },
    unattributedAdjustments: unattributed,
    profitCoverage,
  }
  return report
}
