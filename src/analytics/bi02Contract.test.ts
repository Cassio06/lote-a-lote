import { describe, expect, it } from 'vitest'
import { parseMoneyCents, type ItemCondition, type MoneyCents } from '../domain/contracts'
import type { SaleChannel, SignedMoneyCents } from '../domain/sales'
import {
  BI02_CONTRACT_VERSION,
  BI02_DEFAULT_MIN_SAMPLE,
  BI02_PENDING_CLASSIFICATION_GROUP_KEY,
  Bi02QueryValidationError,
  buildBi02Rankings,
  compareCodepoint,
  computeBi02DaysBetween,
  divideRoundedHalfAwayFromZero,
  resolveBi02Group,
  type Bi02ConfirmedAlias,
  type Bi02CohortEvent,
  type Bi02CycleEntryEvidence,
  type Bi02GroupAnalytics,
  type Bi02LegacyDataset,
  type Bi02LegacySaleFact,
  type Bi02NonSaleMovementFact,
  type Bi02NonSaleMovementKind,
  type Bi02OperationalDataset,
  type Bi02OperationalSaleFact,
  type Bi02RankingQuery,
  type Bi02RankingsReport,
  type Bi02TaxonomyFacts,
  type LegacyMonthlySaleRecord,
  type OperationalSaleAdjustmentRecord,
  type OperationalSaleUnitRecord,
} from './index'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER_COMPANY = '22222222-2222-4222-8222-222222222222'
const WINDOW = { startDate: '2026-03-01', endDate: '2026-03-31' } as const

function cents(value: number): MoneyCents {
  return parseMoneyCents(value)
}

function signed(value: number): SignedMoneyCents {
  return parseMoneyCents(value, { allowNegative: true })
}

function addDays(iso: string, days: number): string {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number]
  const next = new Date(Date.UTC(year, month - 1, day + days))
  return next.toISOString().slice(0, 10)
}

interface UnitOptions {
  readonly line: string
  readonly item: string
  readonly sale?: string
  readonly cycle?: number
  readonly date?: string
  readonly revenue?: number
  /** `null` = custo desconhecido; `0` = custo zero conhecido (confirmado). */
  readonly cost?: number | null
  readonly category?: string
  readonly condition?: ItemCondition
  readonly channel?: SaleChannel
}

function makeUnit(options: UnitOptions): OperationalSaleUnitRecord {
  const date = options.date ?? '2026-03-10'
  const revenue = options.revenue ?? 100_000
  const cost = options.cost === undefined ? 60_000 : options.cost
  const known = cost !== null
  return {
    saleId: options.sale ?? `SALE-${options.line}`,
    saleLineId: options.line,
    itemId: options.item,
    sku: `SKU-${options.item}`,
    title: `Peça sintética ${options.item}`,
    category: options.category ?? 'GPU',
    condition: options.condition ?? 'used',
    itemCycleNumber: options.cycle ?? 1,
    deliveryDate: date,
    competenceYear: Number(date.slice(0, 4)),
    competenceMonth: Number(date.slice(5, 7)),
    salesChannel: options.channel ?? 'direct_local',
    originAcquisitionId: 'acq-synthetic',
    originAcquisitionTitle: 'Lote sintético',
    originAcquisitionCompetenceDate: '2026-01-10',
    originExchangeId: null,
    grossAmountCents: cents(revenue),
    discountAmountCents: cents(0),
    chargedAmountCents: cents(revenue),
    feeAmountCents: cents(0),
    sellerFreightAmountCents: cents(0),
    netRevenueAmountCents: signed(revenue),
    costState: known ? 'known' : 'unknown',
    costOrigin: known ? 'acquisition_allocation' : 'unknown',
    allocatedCostCents: known ? cents(cost) : null,
    directCostCents: cents(0),
    totalCostCents: known ? cents(cost) : null,
    profitCents: known ? signed(revenue - cost) : null,
  }
}

function makeTaxonomy(overrides: Partial<Bi02TaxonomyFacts> = {}): Bi02TaxonomyFacts {
  return {
    category: 'GPU',
    brand: 'NVIDIA',
    model: 'RTX 3060',
    condition: 'used',
    capacity: null,
    vram: '12GB',
    revision: null,
    originalTitle: 'RTX 3060 12GB',
    alias: null,
    ...overrides,
  }
}

function exactEntryDaysBefore(saleDate: string, days: number): Bi02CycleEntryEvidence {
  return { date: addDays(saleDate, -days), precision: 'exact_date', basis: 'cycle_entry' }
}

function makeFact(
  unitOptions: UnitOptions,
  options: {
    readonly taxonomy?: Partial<Bi02TaxonomyFacts>
    readonly entry?: Bi02CycleEntryEvidence
    readonly entryDays?: number
    readonly cash?: number | null
  } = {},
): Bi02OperationalSaleFact {
  const unit = makeUnit(unitOptions)
  return {
    companyId: COMPANY,
    unit,
    taxonomy: makeTaxonomy({
      category: unit.category,
      condition: unit.condition,
      ...options.taxonomy,
    }),
    entry: options.entry ?? exactEntryDaysBefore(unit.deliveryDate, options.entryDays ?? 7),
    cashReceivedCents: options.cash === undefined ? null : options.cash === null ? null : cents(options.cash),
  }
}

function makeReturn(
  id: string,
  fact: Bi02OperationalSaleFact,
  date: string,
  refund?: number,
): OperationalSaleAdjustmentRecord {
  const revenue = refund ?? Number(fact.unit.netRevenueAmountCents)
  const reintegrated = Number(fact.unit.totalCostCents)
  return {
    adjustmentId: id,
    saleId: fact.unit.saleId,
    adjustmentKind: 'physical_return',
    effectiveDate: date,
    competenceYear: Number(date.slice(0, 4)),
    competenceMonth: Number(date.slice(5, 7)),
    revenueAdjustmentCents: cents(revenue),
    cancelledReceivableCents: cents(0),
    costCompleteness: 'complete',
    reintegratedCostCents: cents(reintegrated),
    profitImpactCents: signed(reintegrated - revenue),
    reason: 'Devolução sintética',
    lines: [
      {
        saleLineId: fact.unit.saleLineId,
        itemId: fact.unit.itemId,
        physicalReturn: true,
        revenueAdjustmentCents: cents(revenue),
        reintegratedCostCents: cents(reintegrated),
        profitImpactCents: signed(reintegrated - revenue),
      },
    ],
  }
}

function makeMovement(
  id: string,
  kind: Bi02NonSaleMovementKind,
  item: string,
  date: string,
  taxonomy: Bi02TaxonomyFacts = makeTaxonomy(),
  cycle = 1,
): Bi02NonSaleMovementFact {
  return { companyId: COMPANY, eventId: id, kind, itemId: item, itemCycleNumber: cycle, date, taxonomy }
}

function makeCohortEvent(
  id: string,
  kind: Bi02CohortEvent['kind'],
  item: string,
  date: string,
  taxonomy: Bi02TaxonomyFacts = makeTaxonomy(),
  cycle = 1,
): Bi02CohortEvent {
  return {
    companyId: COMPANY,
    eventId: id,
    kind,
    itemId: item,
    itemCycleNumber: cycle,
    date,
    stateAtEvent: 'available',
    taxonomy,
  }
}

function operational(
  parts: Partial<Omit<Bi02OperationalDataset, 'companyId' | 'timezone'>>,
): Bi02OperationalDataset {
  return {
    companyId: COMPANY,
    timezone: 'America/Sao_Paulo',
    saleFacts: [],
    coverage: { declared: 'complete' },
    ...parts,
  }
}

function query(overrides: Partial<Bi02RankingQuery> = {}): Bi02RankingQuery {
  return { source: 'operational', ...WINDOW, groupBy: 'category', ...overrides }
}

function report(
  dataset: Bi02OperationalDataset,
  overrides: Partial<Bi02RankingQuery> = {},
): Bi02RankingsReport {
  const response = buildBi02Rankings({ companyId: COMPANY, query: query(overrides), operational: dataset })
  if (!response.available) {
    throw new Error('Relatório indisponível')
  }
  return response
}

function groupOf(result: Bi02RankingsReport, key: string): Bi02GroupAnalytics {
  const group = result.groups.find((item) => item.groupKey === key)
  if (!group) {
    throw new Error(`Grupo ausente: ${key}. Existentes: ${result.groups.map((g) => g.groupKey).join(', ')}`)
  }
  return group
}

function modelKey(taxonomy: Bi02TaxonomyFacts): string {
  return resolveBi02Group(taxonomy, 'model').key
}

function legacyRecord(
  id: string,
  overrides: Partial<LegacyMonthlySaleRecord> = {},
): LegacyMonthlySaleRecord {
  return {
    legacyRecordId: id,
    batchId: 'batch-synthetic',
    canonicalOriginKey: `origin-${id}`,
    fileName: 'planilha-sintetica.xlsx',
    sheetName: 'Vendas',
    sheetIndex: 0,
    rowNumber: 2,
    contentSha256: 'a'.repeat(64),
    productName: `Produto legado ${id}`,
    normalizedProductName: `produto legado ${id}`,
    competence: { precision: 'month_only', businessDate: null, competenceYear: 2026, competenceMonth: 3 },
    quantity: 1,
    unitCostCents: cents(60_000),
    unitSalePriceCents: cents(100_000),
    totalCostCents: cents(60_000),
    totalRevenueCents: cents(100_000),
    unitCostZeroConfirmed: false,
    unitSalePriceZeroConfirmed: false,
    ...overrides,
  }
}

function legacyDataset(
  records: readonly LegacyMonthlySaleRecord[],
  alias: Bi02ConfirmedAlias | null = null,
): Bi02LegacyDataset {
  const sales: Bi02LegacySaleFact[] = records.map((record) => ({ record, alias }))
  return { companyId: COMPANY, timezone: 'America/Sao_Paulo', sales, coverage: { declared: 'complete' } }
}

// =============================================================================

describe('BI-02 · utilitários exatos e determinísticos', () => {
  it('calcula dias corridos entre datas de negócio e valida o calendário', () => {
    expect(computeBi02DaysBetween('2026-02-18', '2026-03-10')).toBe(20)
    expect(computeBi02DaysBetween('2026-03-10', '2026-03-10')).toBe(0)
    expect(() => computeBi02DaysBetween('2026-02-30', '2026-03-10')).toThrow(RangeError)
  })

  it('arredonda divisão inteira com meio afastando de zero e preserva o sinal', () => {
    expect(divideRoundedHalfAwayFromZero(100_000n, 3n)).toBe(33_333n)
    expect(divideRoundedHalfAwayFromZero(5n, 2n)).toBe(3n)
    expect(divideRoundedHalfAwayFromZero(-5n, 2n)).toBe(-3n)
    expect(divideRoundedHalfAwayFromZero(-100_000n, 3n)).toBe(-33_333n)
    expect(() => divideRoundedHalfAwayFromZero(1n, 0n)).toThrow(RangeError)
  })

  it('ordena por ponto de código, sem depender de idioma', () => {
    expect(['b', 'B', 'a'].sort(compareCodepoint)).toEqual(['B', 'a', 'b'])
  })
})

describe('BI-02 · validação de consulta e isolamento', () => {
  it('usa 3 como amostra mínima padrão e aceita ajuste configurável', () => {
    expect(BI02_DEFAULT_MIN_SAMPLE).toBe(3)
    expect(report(operational({})).scope.minSample).toBe(3)
    expect(report(operational({}), { minSample: 5 }).scope.minSample).toBe(5)
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => report(operational({}), { minSample: bad })).toThrow(Bi02QueryValidationError)
    }
  })

  it('rejeita janela invertida, data inválida e agrupamento desconhecido', () => {
    expect(() => report(operational({}), { startDate: '2026-04-01', endDate: '2026-03-01' })).toThrow(
      Bi02QueryValidationError,
    )
    expect(() => report(operational({}), { startDate: '2026-02-30' })).toThrow(Bi02QueryValidationError)
    expect(() =>
      report(operational({}), { groupBy: 'size' as unknown as Bi02RankingQuery['groupBy'] }),
    ).toThrow(Bi02QueryValidationError)
  })

  it('soma nomes idênticos por competência, sem atribuir caixa ou giro ao histórico', () => {
    const productName = 'RTX 3060 12GB'
    const input = {
      companyId: COMPANY,
      query: query({ source: 'reconciled', groupBy: 'product', minSample: 1 }),
      operational: operational({ saleFacts: [makeFact({ line: '1', item: 'gpu' }, { cash: 12345 })] }),
      legacy: legacyDataset([
        legacyRecord('a', { productName }),
        legacyRecord('b', { productName: 'RTX 3060 8GB' }),
      ]),
    }
    const result = buildBi02Rankings(input)
    if (!result.available) throw new Error('Produto indisponível')
    expect(result.groups).toHaveLength(2)
    const group = groupOf(result, 'product:' + productName)
    expect(group.volume.bySource).toEqual({ operationalUnits: 1, legacyUnits: 1 })
    expect(group.profitability).toMatchObject({
      cashReceivedCents: { status: 'available', value: 12345n },
      recognizedRevenueCents: { status: 'available', value: 200000n },
      totalProfitCents: { status: 'available', value: 80000n },
    })
    expect(group.turnover.observedDays).toEqual([7])
    expect(result.rankings.volume.ranked[0]?.groupKey).toBe(group.groupKey)
    const partial = buildBi02Rankings({ ...input, legacy: { ...input.legacy, coverage: undefined } })
    expect(partial).toMatchObject({ coverage: { verified: false, declared: 'partial' } })
    expect(() => buildBi02Rankings({ ...input, legacy: { ...input.legacy, companyId: OTHER_COMPANY } })).toThrow(/outra empresa/)
  })

  it('mantém a visão conciliada indisponível fora do agrupamento por produto', () => {
    const response = buildBi02Rankings({
      companyId: COMPANY,
      query: query({ source: 'reconciled' }),
    })
    expect(response).toMatchObject({
      available: false,
      status: 'unavailable_pending_mig03',
      reason: 'reconciled_pending_mig03',
      groups: null,
      rankings: null,
    })
  })

  it('falha fechado quando um fato pertence a outra empresa', () => {
    const foreign = { ...makeFact({ line: 'F1', item: 'I-F1' }), companyId: OTHER_COMPANY }
    expect(() => report(operational({ saleFacts: [foreign] }))).toThrow(/outra empresa/)
    expect(() =>
      buildBi02Rankings({
        companyId: OTHER_COMPANY,
        query: query(),
        operational: operational({}),
      }),
    ).toThrow(Bi02QueryValidationError)
  })

  it('exige o conjunto de dados da fonte pedida e rejeita filtros operacionais no legado', () => {
    expect(() => buildBi02Rankings({ companyId: COMPANY, query: query() })).toThrow(Bi02QueryValidationError)
    expect(() =>
      buildBi02Rankings({
        companyId: COMPANY,
        query: query({ source: 'legacy', filters: { brand: 'NVIDIA' } }),
        legacy: legacyDataset([]),
      }),
    ).toThrow(/não suporta os filtros/)
  })
})

describe('BI-02 · CA-38 volume por unidade e ciclo', () => {
  const taxonomyB = makeTaxonomy({
    category: 'CPU',
    brand: 'AMD',
    model: 'Ryzen 5 5600',
    vram: null,
    originalTitle: 'Ryzen 5 5600',
  })

  function buildDataset() {
    const a1 = makeFact({ line: 'L-a1', item: 'I-a1', sale: 'S-1', date: '2026-03-05' })
    const a2 = makeFact({ line: 'L-a2', item: 'I-a2', sale: 'S-2', date: '2026-03-10' })
    // Kit: a unidade de B compartilha a negociação S-2 com a unidade de A.
    const b2 = makeFact(
      { line: 'L-b2', item: 'I-b2', sale: 'S-2', date: '2026-03-10', category: 'CPU', revenue: 70_000, cost: 60_000 },
      { taxonomy: taxonomyB },
    )
    const b1c1 = makeFact(
      { line: 'L-b1c1', item: 'I-b1', sale: 'S-3', date: '2026-03-03', category: 'CPU', revenue: 80_000, cost: 50_000 },
      { taxonomy: taxonomyB },
    )
    const b1c2 = makeFact(
      { line: 'L-b1c2', item: 'I-b1', sale: 'S-4', date: '2026-03-20', cycle: 2, category: 'CPU', revenue: 90_000, cost: 50_000 },
      { taxonomy: taxonomyB },
    )
    // Segundo evento de venda para o mesmo ciclo de I-b2: identidade própria impede contar duas vezes.
    const b2dup = makeFact(
      { line: 'L-b2-dup', item: 'I-b2', sale: 'S-9', date: '2026-03-11', category: 'CPU', revenue: 70_000, cost: 60_000 },
      { taxonomy: taxonomyB },
    )
    return operational({
      saleFacts: [a1, a2, b2, b1c1, b1c2, b2dup],
      adjustments: [makeReturn('ADJ-1', b1c1, '2026-03-12')],
      movements: [
        makeMovement('MOV-res', 'reservation', 'I-b3', '2026-03-08', taxonomyB),
        makeMovement('MOV-troca', 'exchange_out', 'I-b4', '2026-03-09', taxonomyB),
      ],
    })
  }

  it('conta cada unidade por ciclo uma vez e diferencia reserva, troca, devolução e revenda', () => {
    const result = report(buildDataset(), { groupBy: 'category' })
    const gpu = groupOf(result, 'category:GPU')
    const cpu = groupOf(result, 'category:CPU')

    expect(gpu.volume).toMatchObject({
      countingUnit: 'physical_unit_cycle',
      grossUnits: 2,
      returnedUnits: 0,
      netUnits: 2,
      distinctSales: 2,
    })

    expect(cpu.volume).toMatchObject({
      grossUnits: 3, // I-b1 ciclo 1, I-b1 ciclo 2 e I-b2
      returnedUnits: 1, // ciclo 1 de I-b1 devolvido até o fim do recorte
      netUnits: 2,
      resaleNetUnits: 1, // a revenda (ciclo 2) tem identidade própria
      distinctSales: 2, // quantidade não é número de negociações
    })
    const reasons = Object.fromEntries(
      cpu.volume.evidence.eligibility.exclusions.map((item) => [item.reason, item.count]),
    )
    expect(reasons).toEqual({ duplicate_cycle_identity: 1, exchange_out: 1, reservation: 1 })
    expect(cpu.volume.evidence.eligibility).toMatchObject({ considered: 6, eligible: 3, excluded: 3 })
    expect(
      cpu.volume.evidence.eligibility.exclusions.find((item) => item.reason === 'duplicate_cycle_identity')
        ?.refs,
    ).toEqual(['L-b2-dup'])
  })

  it('o resíduo da devolução total não cria lucro e o lucro total conta a unidade uma vez', () => {
    const cpu = groupOf(report(buildDataset()), 'category:CPU')
    expect(cpu.profitability.returnedResidualProfitCents).toEqual({ status: 'available', value: 0n })
    // b1c2: 90.000 - 50.000 = 40.000; b2: 70.000 - 60.000 = 10.000; b1c1 devolvido: 0.
    expect(cpu.profitability.totalProfitCents).toEqual({ status: 'available', value: 50_000n })
    expect(cpu.turnover.evidence.eligibility.exclusions.map((item) => item.reason)).toContain(
      'physical_return_reversed',
    )
  })

  it('empata no ranking de vendas com posição de competição e desempate explícito', () => {
    const volume = report(buildDataset()).rankings.volume
    expect(volume.direction).toBe('descending')
    expect(volume.ranked.map((entry) => [entry.groupKey, entry.rank, entry.isTied])).toEqual([
      ['category:CPU', 1, true], // desempate por unidades brutas (3 > 2)
      ['category:GPU', 1, true],
    ])
    expect(volume.ranked[0]?.tiedGroupKeys).toEqual(['category:GPU'])
    expect(volume.tiebreakers).toEqual(['gross_units_descending', 'group_key_ascending'])
  })

  it('devolução de venda anterior não altera o volume do recorte, mas entra no lucro por competência', () => {
    const prior = makeFact({ line: 'L-old', item: 'I-old', date: '2026-02-10', revenue: 100_000, cost: 60_000 })
    const current = makeFact({ line: 'L-new', item: 'I-new', date: '2026-03-10' })
    const result = report(
      operational({ saleFacts: [prior, current], adjustments: [makeReturn('ADJ-old', prior, '2026-03-15')] }),
    )
    const gpu = groupOf(result, 'category:GPU')
    expect(gpu.volume.grossUnits).toBe(1)
    expect(gpu.volume.netUnits).toBe(1)
    expect(gpu.volume.returnsOfPriorWindowSales).toBe(1)
    expect(result.scopeAccounting).toMatchObject({ saleFactsConsidered: 2, outsideWindow: 1, inScope: 1 })
    // Médias e razões seguem a coorte de vendas do recorte (1 unidade, lucro de 40.000)...
    expect(gpu.profitability.salesCohortProfitCents).toEqual({ status: 'available', value: 40_000n })
    expect(gpu.profitability.averageProfitPerUnit).toMatchObject({ status: 'below_minimum_sample' })
    // ...e o lucro por competência reconhece o ajuste efetivo no recorte: 40.000 - 40.000.
    expect(gpu.profitability.priorSaleAdjustments).toMatchObject({
      definition: 'adjustments_effective_in_window_on_sales_before_window',
      lineCount: 1,
      revenueAdjustmentCents: 100_000n,
      profitImpactCents: { status: 'available', value: -40_000n },
      refs: ['ADJ-old:L-old'],
    })
    expect(gpu.profitability.totalProfitCents).toEqual({ status: 'available', value: 0n })
    expect(gpu.profitability.bases).toEqual({
      salesCohort: 'sales_effective_in_window_net_of_adjustments_effective_in_window',
      competence: 'salesCohort_plus_adjustments_effective_in_window_on_prior_sales',
    })
    expect(result.profitCoverage.status).toBe('fully_attributed')
    expect(result.profitCoverage.adjustments).toMatchObject({ linesOnPriorSales: 1, linesOnWindowSales: 0 })
  })

  it('devolução depois do fim do recorte não retira a venda do volume', () => {
    const fact = makeFact({ line: 'L-late', item: 'I-late', date: '2026-03-10' })
    const result = report(operational({ saleFacts: [fact], adjustments: [makeReturn('ADJ-late', fact, '2026-04-02')] }))
    expect(groupOf(result, 'category:GPU').volume).toMatchObject({ grossUnits: 1, returnedUnits: 0, netUnits: 1 })
  })

  it('ajuste sem linha atribuível fica fora dos grupos e é exposto', () => {
    const fact = makeFact({ line: 'L-1', item: 'I-1' })
    const orphan: OperationalSaleAdjustmentRecord = {
      ...makeReturn('ADJ-orphan', fact, '2026-03-15'),
      lines: undefined,
      profitImpactCents: signed(-2_000),
    }
    const result = report(operational({ saleFacts: [fact], adjustments: [orphan] }))
    expect(result.unattributedAdjustments).toEqual({
      definition: 'adjustments_effective_in_window_without_provable_sale_line',
      count: 1,
      knownProfitImpactCents: -2_000n,
      unknownImpactCount: 0,
      refs: ['ADJ-orphan'],
    })
    expect(result.profitCoverage).toMatchObject({
      status: 'partial_unattributed_adjustments',
      unattributedProfitImpactCents: { status: 'available', value: -2_000n },
      narrowFilterActive: false,
    })
    // A parcela sem grupo não é somada a nenhum grupo.
    expect(groupOf(result, 'category:GPU').profitability.totalProfitCents).toEqual({
      status: 'available',
      value: 40_000n,
    })
    expect(groupOf(result, 'category:GPU').volume.returnedUnits).toBe(0)
  })
})

describe('BI-02 · CA-39 giro médio e mediano', () => {
  const sale = '2026-03-10'

  function turnoverDataset(extra: Bi02OperationalSaleFact[] = []) {
    return operational({
      saleFacts: [
        makeFact({ line: 'T1', item: 'I-t1', date: sale }, { entryDays: 2 }),
        makeFact({ line: 'T2', item: 'I-t2', date: sale }, { entryDays: 5 }),
        makeFact({ line: 'T3', item: 'I-t3', date: sale }, { entry: { date: '2026-02-18', precision: 'exact_date', basis: 'cycle_entry' } }),
        ...extra,
      ],
    })
  }

  it('girou em 2, 5 e 20 dias: média 9, mediana 5 sobre a mesma amostra de 3', () => {
    const turnover = groupOf(report(turnoverDataset()), 'category:GPU').turnover
    expect(turnover.observedDays).toEqual([2, 5, 20])
    expect(turnover.meanDays).toMatchObject({ status: 'available', value: 9 })
    expect(turnover.medianDays).toMatchObject({ status: 'available', value: 5 })
    expect(turnover.meanDays.sample).toEqual({ eligible: 3, excluded: 0, minimum: 3, meetsMinimum: true })
    expect(turnover.medianDays.sample).toEqual(turnover.meanDays.sample)
    expect(turnover.definition).toBe('entry_to_effective_sale_days')
  })

  it('exclui data ausente, aproximada, de ciclo não comprovado e inconsistente, com motivo e contagem', () => {
    const extras = [
      makeFact({ line: 'X-missing', item: 'I-x1', date: sale }, { entry: { date: null, precision: 'unknown', basis: 'unknown' } }),
      makeFact({ line: 'X-month', item: 'I-x2', date: sale }, { entry: { date: '2026-03-01', precision: 'month_only', basis: 'cycle_entry' } }),
      makeFact({ line: 'X-cycle', item: 'I-x3', date: sale, cycle: 2 }, { entry: { date: '2026-01-05', precision: 'exact_date', basis: 'item_first_entry' } }),
      makeFact({ line: 'X-after', item: 'I-x4', date: sale }, { entry: { date: '2026-03-12', precision: 'exact_date', basis: 'cycle_entry' } }),
    ]
    const turnover = groupOf(report(turnoverDataset(extras)), 'category:GPU').turnover
    expect(turnover.observedDays).toEqual([2, 5, 20])
    expect(turnover.meanDays).toMatchObject({ status: 'available', value: 9 })
    expect(turnover.medianDays).toMatchObject({ status: 'available', value: 5 })
    const byReason = Object.fromEntries(
      turnover.evidence.eligibility.exclusions.map((item) => [item.reason, item.refs]),
    )
    expect(byReason).toEqual({
      cycle_entry_not_proven: ['X-cycle'],
      entry_after_sale: ['X-after'],
      entry_date_not_exact: ['X-month'],
      missing_entry_date: ['X-missing'],
    })
    expect(turnover.evidence.eligibility).toMatchObject({ considered: 7, eligible: 3, excluded: 4 })
    // O volume continua contando as unidades excluídas do giro.
    expect(groupOf(report(turnoverDataset(extras)), 'category:GPU').volume.netUnits).toBe(7)
  })

  it('usa a média de dois valores centrais como mediana de amostra par', () => {
    const dataset = operational({
      saleFacts: [2, 4, 6, 100].map((days, index) =>
        makeFact({ line: `E${index}`, item: `I-e${index}`, date: sale }, { entryDays: days }),
      ),
    })
    const turnover = groupOf(report(dataset), 'category:GPU').turnover
    expect(turnover.medianDays).toMatchObject({ status: 'available', value: 5 })
    expect(turnover.meanDays).toMatchObject({ status: 'available', value: 28 })
  })

  it('oculta média e mediana abaixo da amostra configurada, sem reduzir o volume nem o lucro total', () => {
    const result = report(turnoverDataset(), { minSample: 4 })
    const group = groupOf(result, 'category:GPU')
    expect(group.turnover.meanDays).toMatchObject({
      status: 'below_minimum_sample',
      value: null,
      sample: { eligible: 3, minimum: 4, meetsMinimum: false },
    })
    expect(group.turnover.medianDays.status).toBe('below_minimum_sample')
    expect(group.volume.netUnits).toBe(3)
    expect(group.profitability.totalProfitCents).toEqual({ status: 'available', value: 120_000n })
    expect(result.sampleFilterEffect).toMatchObject({
      minimum: 4,
      groupsEvaluated: 1,
      groupsBelowMinimum: 1,
      belowMinimumGroupKeys: ['category:GPU'],
    })
    expect(result.rankings.turnover.unranked).toEqual([
      { groupKey: 'category:GPU', reason: 'below_minimum_sample' },
    ])
  })

  it('uma unidade isolada entra no volume e no lucro total, mas não em médias ou percentuais', () => {
    const single = report(operational({ saleFacts: [makeFact({ line: 'U1', item: 'I-u1' })] }))
    const group = groupOf(single, 'category:GPU')
    expect(group.volume.netUnits).toBe(1)
    expect(group.profitability.totalProfitCents).toEqual({ status: 'available', value: 40_000n })
    for (const metric of [
      group.turnover.meanDays,
      group.profitability.averageProfitPerUnit,
      group.profitability.marginPercent,
      group.profitability.roiPercent,
    ]) {
      expect(metric.status).toBe('below_minimum_sample')
    }
  })

  it('legado mensal sem datas exatas aparece excluído do giro, mas conta no volume', () => {
    const response = buildBi02Rankings({
      companyId: COMPANY,
      query: query({ source: 'legacy' }),
      legacy: legacyDataset([legacyRecord('LG-1', { quantity: 2, totalCostCents: cents(120_000), totalRevenueCents: cents(200_000) })]),
    })
    if (!response.available) throw new Error('indisponível')
    const group = groupOf(response, BI02_PENDING_CLASSIFICATION_GROUP_KEY)
    expect(group.volume).toMatchObject({ grossUnits: 2, netUnits: 2, bySource: { operationalUnits: 0, legacyUnits: 2 } })
    expect(group.turnover.observedDays).toEqual([])
    expect(group.turnover.meanDays).toMatchObject({ status: 'unavailable', reason: 'legacy_without_exact_dates' })
    expect(group.turnover.evidence.eligibility.exclusions).toEqual([
      { reason: 'legacy_without_exact_dates', count: 2, refs: ['LG-1'] },
    ])
  })
})

describe('BI-02 · CA-40 margem e ROI ponderados', () => {
  const dataset = operational({
    saleFacts: [
      makeFact({ line: 'P1', item: 'I-p1', category: 'RAM', revenue: 100_000, cost: 60_000 }),
      makeFact({ line: 'P2', item: 'I-p2', category: 'RAM', revenue: 300_000, cost: 280_000 }),
      makeFact({ line: 'P3', item: 'I-p3', category: 'RAM', revenue: 50_000, cost: 10_000 }),
    ],
  })

  it('calcula lucro total e médio, margem e ROI a partir dos agregados', () => {
    const profitability = groupOf(report(dataset), 'category:RAM').profitability
    expect(profitability.totalProfitCents).toEqual({ status: 'available', value: 100_000n })
    expect(profitability.recognizedRevenueCents).toEqual({ status: 'available', value: 450_000n })
    expect(profitability.knownCostCents).toBe(350_000n)
    expect(profitability.averageProfitPerUnit).toMatchObject({
      status: 'available',
      value: { roundedCents: 33_333n, basis: { totalProfitCents: 100_000n, units: 3 } },
    })
    // 100.000 / 450.000 = 22,22% e 100.000 / 350.000 = 28,57%.
    expect(profitability.marginPercent).toMatchObject({ status: 'available', value: 22.22 })
    expect(profitability.roiPercent).toMatchObject({ status: 'available', value: 28.57 })
  })

  it('difere da média simples de percentuais (40%, 6,67% e 80% dariam 42,22%)', () => {
    const margin = groupOf(report(dataset), 'category:RAM').profitability.marginPercent
    expect(margin.status === 'available' && margin.value).not.toBe(42.22)
  })

  it('separa receita reconhecida de caixa recebido e não mistura os dois', () => {
    const withCash = operational({
      saleFacts: [
        makeFact({ line: 'C1', item: 'I-c1', category: 'SSD', revenue: 100_000 }, { cash: 30_000 }),
        makeFact({ line: 'C2', item: 'I-c2', category: 'SSD', revenue: 100_000 }, { cash: null }),
        makeFact({ line: 'C3', item: 'I-c3', category: 'SSD', revenue: 100_000 }, { cash: 100_000 }),
      ],
    })
    const profitability = groupOf(report(withCash), 'category:SSD').profitability
    expect(profitability.recognizedRevenueCents).toEqual({ status: 'available', value: 300_000n })
    expect(profitability.cashReceivedCents).toMatchObject({
      status: 'partial',
      knownValue: 130_000n,
      knownRecordCount: 2,
      unavailableRecordCount: 1,
    })
    expect(profitability.totalProfitCents).toEqual({ status: 'available', value: 120_000n })
  })

  it('aplica descontos pós-venda sem devolução ao lucro e à receita, sem criar outra unidade', () => {
    const facts = [1, 2, 3].map((n) => makeFact({ line: `D${n}`, item: `I-d${n}`, category: 'PSU', revenue: 100_000, cost: 60_000 }))
    const discount: OperationalSaleAdjustmentRecord = {
      adjustmentId: 'ADJ-disc',
      saleId: 'SALE-D1',
      adjustmentKind: 'post_sale_discount',
      effectiveDate: '2026-03-20',
      competenceYear: 2026,
      competenceMonth: 3,
      revenueAdjustmentCents: cents(10_000),
      cancelledReceivableCents: cents(0),
      costCompleteness: 'not_applicable',
      reintegratedCostCents: cents(0),
      profitImpactCents: signed(-10_000),
      reason: 'Desconto sintético',
      lines: [
        {
          saleLineId: 'D1',
          itemId: 'I-d1',
          physicalReturn: false,
          revenueAdjustmentCents: cents(10_000),
          reintegratedCostCents: cents(0),
          profitImpactCents: signed(-10_000),
        },
      ],
    }
    const group = groupOf(report(operational({ saleFacts: facts, adjustments: [discount] })), 'category:PSU')
    expect(group.volume).toMatchObject({ grossUnits: 3, returnedUnits: 0, netUnits: 3 })
    expect(group.profitability.totalProfitCents).toEqual({ status: 'available', value: 110_000n })
    expect(group.profitability.recognizedRevenueCents).toEqual({ status: 'available', value: 290_000n })
  })

  it('devolução parcial com taxa retida mantém o resíduo no total e fora da amostra líquida', () => {
    const facts = [1, 2, 3, 4].map((n) => makeFact({ line: `R${n}`, item: `I-r${n}`, category: 'FAN', revenue: 100_000, cost: 60_000 }))
    // Devolução do R4 com reembolso de 90.000: a loja retém 10.000; custo reintegrado integralmente.
    const result = report(
      operational({ saleFacts: facts, adjustments: [makeReturn('ADJ-fee', facts[3] as Bi02OperationalSaleFact, '2026-03-20', 90_000)] }),
    )
    const group = groupOf(result, 'category:FAN')
    expect(group.volume).toMatchObject({ grossUnits: 4, returnedUnits: 1, netUnits: 3 })
    expect(group.profitability.returnedResidualProfitCents).toEqual({ status: 'available', value: 10_000n })
    expect(group.profitability.totalProfitCents).toEqual({ status: 'available', value: 130_000n })
    expect(group.profitability.averageProfitPerUnit).toMatchObject({
      status: 'available',
      value: { roundedCents: 40_000n, basis: { totalProfitCents: 120_000n, units: 3 } },
    })
  })
})

describe('BI-02 · CA-45 custo pendente, custo zero, ausência de venda e prejuízo', () => {
  const dataset = operational({
    saleFacts: [
      // Custo pendente em uma das quatro unidades.
      makeFact({ line: 'K1', item: 'I-k1', category: 'CPU', revenue: 100_000, cost: 60_000 }),
      makeFact({ line: 'K2', item: 'I-k2', category: 'CPU', revenue: 100_000, cost: 60_000 }),
      makeFact({ line: 'K3', item: 'I-k3', category: 'CPU', revenue: 100_000, cost: 60_000 }),
      makeFact({ line: 'K4', item: 'I-k4', category: 'CPU', revenue: 100_000, cost: null }),
      // Custo zero confirmado em três unidades.
      makeFact({ line: 'Z1', item: 'I-z1', category: 'CASE', revenue: 50_000, cost: 0 }),
      makeFact({ line: 'Z2', item: 'I-z2', category: 'CASE', revenue: 50_000, cost: 0 }),
      makeFact({ line: 'Z3', item: 'I-z3', category: 'CASE', revenue: 50_000, cost: 0 }),
      // Prejuízo válido em três unidades.
      makeFact({ line: 'N1', item: 'I-n1', category: 'MOBO', revenue: 50_000, cost: 80_000 }),
      makeFact({ line: 'N2', item: 'I-n2', category: 'MOBO', revenue: 40_000, cost: 70_000 }),
      makeFact({ line: 'N3', item: 'I-n3', category: 'MOBO', revenue: 60_000, cost: 70_000 }),
      // Grupo de boa rentabilidade para comparar na classificação.
      makeFact({ line: 'G1', item: 'I-g1', category: 'COOLER', revenue: 100_000, cost: 40_000 }),
      makeFact({ line: 'G2', item: 'I-g2', category: 'COOLER', revenue: 100_000, cost: 40_000 }),
      makeFact({ line: 'G3', item: 'I-g3', category: 'COOLER', revenue: 100_000, cost: 40_000 }),
    ],
    // Grupo sem nenhuma venda: apenas uma reserva.
    movements: [makeMovement('MOV-r', 'reservation', 'I-v1', '2026-03-09', makeTaxonomy({ category: 'FONTE' }))],
  })
  const result = report(dataset)

  it('custo pendente deixa lucro parcial e impede margem e ROI, sem virar zero', () => {
    const cpu = groupOf(result, 'category:CPU').profitability
    expect(cpu.costBasisCounts).toEqual({ knownPositive: 3, confirmedZero: 0, unknown: 1 })
    expect(cpu.totalProfitCents).toEqual({
      status: 'partial',
      knownValue: 120_000n,
      knownRecordCount: 3,
      unavailableRecordCount: 1,
      reason: 'incomplete_cost_coverage',
    })
    expect(cpu.averageProfitPerUnit).toMatchObject({
      status: 'partial',
      knownValue: { roundedCents: 40_000n },
      knownRecordCount: 3,
      unavailableRecordCount: 1,
    })
    expect(cpu.marginPercent).toMatchObject({ status: 'unavailable', reason: 'incomplete_cost_coverage' })
    expect(cpu.roiPercent).toMatchObject({ status: 'unavailable', reason: 'incomplete_cost_coverage' })
    expect(cpu.evidence.eligibility.exclusions).toEqual([{ reason: 'cost_unknown', count: 1, refs: ['K4'] }])
    expect(result.rankings.total_profit.unranked).toContainEqual({
      groupKey: 'category:CPU',
      reason: 'partial_result_not_comparable',
    })
  })

  it('custo zero confirmado permite lucro e margem, mas deixa o ROI indisponível', () => {
    const caseGroup = groupOf(result, 'category:CASE').profitability
    expect(caseGroup.costBasisCounts).toEqual({ knownPositive: 0, confirmedZero: 3, unknown: 0 })
    expect(caseGroup.totalProfitCents).toEqual({ status: 'available', value: 150_000n })
    expect(caseGroup.marginPercent).toMatchObject({ status: 'available', value: 100 })
    expect(caseGroup.roiPercent).toMatchObject({ status: 'unavailable', reason: 'zero_confirmed_cost_denominator' })
  })

  it('prejuízo válido permanece negativo, visível e classificado por último', () => {
    const mobo = groupOf(result, 'category:MOBO').profitability
    expect(mobo.totalProfitCents).toEqual({ status: 'available', value: -70_000n })
    expect(mobo.negativeProfit).toEqual({ unitCount: 3, sumCents: -70_000n })
    expect(mobo.marginPercent).toMatchObject({ status: 'available', value: -46.67 })
    expect(mobo.roiPercent).toMatchObject({ status: 'available', value: -31.82 })
    const ranking = result.rankings.total_profit.ranked
    expect(ranking[ranking.length - 1]).toMatchObject({ groupKey: 'category:MOBO', sortValue: '-70000' })
  })

  it('grupo sem venda fica indisponível por falta de venda, nunca zero', () => {
    const fonte = groupOf(result, 'category:FONTE')
    expect(fonte.volume.netUnits).toBe(0)
    expect(fonte.profitability.totalProfitCents).toEqual({ status: 'unavailable', value: null, reason: 'no_sales_in_period' })
    expect(fonte.profitability.marginPercent).toMatchObject({ status: 'unavailable', reason: 'no_sales_in_period' })
    expect(result.rankings.volume.unranked).toContainEqual({ groupKey: 'category:FONTE', reason: 'no_sales_in_period' })
    expect(fonte.volume.evidence.eligibility.exclusions).toEqual([{ reason: 'reservation', count: 1, refs: ['MOV-r'] }])
  })

  it('classifica por margem e ROI usando só resultados completos e amostra suficiente', () => {
    expect(result.rankings.margin.ranked.map((item) => item.groupKey)).toEqual([
      'category:CASE',
      'category:COOLER',
      'category:MOBO',
    ])
    expect(result.rankings.roi.ranked.map((item) => item.groupKey)).toEqual(['category:COOLER', 'category:MOBO'])
    expect(result.rankings.roi.unranked.map((item) => [item.groupKey, item.reason])).toContainEqual([
      'category:CASE',
      'zero_confirmed_cost_denominator',
    ])
  })
})

describe('BI-02 · CA-44 sell-through com coorte comprovada', () => {
  const startItems = Array.from({ length: 10 }, (_, index) => `I-s${index + 1}`)
  const entryItems = Array.from({ length: 5 }, (_, index) => `I-e${index + 1}`)

  function cohortDataset(options: { start?: 'proven' | 'missing'; entries?: 'proven' | 'missing'; states?: 'proven' | 'missing' } = {}) {
    const taxonomy = makeTaxonomy()
    const events: Bi02CohortEvent[] = [
      ...startItems.map((item) => makeCohortEvent(`EV-${item}`, 'apt_at_start', item, '2026-03-01')),
      ...entryItems.map((item, index) =>
        makeCohortEvent(`EV-${item}`, 'became_apt', item, `2026-03-0${index + 2}`),
      ),
      // Duplicações por evento: início + reaptidão do mesmo ciclo, e a mesma entrada duas vezes.
      makeCohortEvent('EV-dup-1', 'became_apt', 'I-s1', '2026-03-12'),
      makeCohortEvent('EV-dup-2', 'became_apt', 'I-e1', '2026-03-15'),
      // Evento fora do recorte nunca entra.
      makeCohortEvent('EV-late', 'became_apt', 'I-late', '2026-04-02'),
    ]
    const sold = [...startItems.slice(0, 7), 'I-e1', 'I-e2'] // 9 vendas líquidas da coorte
    const saleFacts = sold.map((item, index) =>
      makeFact({ line: `SL-${item}`, item, date: `2026-03-${String(10 + index).padStart(2, '0')}` }, { taxonomy }),
    )
    const returned = makeFact({ line: 'SL-I-s8', item: 'I-s8', date: '2026-03-25' }, { taxonomy })
    const outside = makeFact({ line: 'SL-I-x1', item: 'I-x1', date: '2026-03-26' }, { taxonomy })
    return operational({
      saleFacts: [...saleFacts, returned, outside],
      adjustments: [makeReturn('ADJ-s8', returned, '2026-03-28')],
      movements: [
        makeMovement('MOV-s9', 'exchange_out', 'I-s9', '2026-03-18', taxonomy),
        makeMovement('MOV-s10', 'reservation', 'I-s10', '2026-03-19', taxonomy),
      ],
      cohort: { start: options.start ?? 'proven', entries: options.entries ?? 'proven', states: options.states ?? 'proven', events },
    })
  }

  it('10 unidades aptas, 5 entradas e 9 vendas da coorte: 9/15 = 60%', () => {
    const sell = groupOf(report(cohortDataset()), 'category:GPU').sellThrough
    expect(sell).toMatchObject({
      aptAtStart: 10,
      enteredDuringWindow: 5,
      cohortSize: 15,
      soldFromCohort: 9,
      returnedFromCohort: 1,
      nonSaleExits: 1,
    })
    expect(sell.ratePercent).toMatchObject({ status: 'available', value: 60 })
    expect(sell.ratePercent.sample).toEqual({ eligible: 15, excluded: 3, minimum: 3, meetsMinimum: true })
  })

  it('deduplica por empresa, unidade e ciclo e separa exclusões do denominador e do numerador', () => {
    const sell = groupOf(report(cohortDataset()), 'category:GPU').sellThrough
    expect(sell.evidence.eligibility).toMatchObject({ considered: 18, eligible: 15, excluded: 3 })
    expect(Object.fromEntries(sell.evidence.eligibility.exclusions.map((item) => [item.reason, item.refs]))).toEqual({
      cohort_event_outside_window: ['EV-late'],
      duplicate_cohort_event: ['EV-dup-1', 'EV-dup-2'],
    })
    expect(Object.fromEntries(sell.numeratorExclusions.map((item) => [item.reason, item.refs]))).toEqual({
      physical_return_reversed: ['SL-I-s8'],
      sale_not_in_proven_cohort: ['SL-I-x1'],
    })
  })

  it('reserva isolada e saídas por troca nunca entram no numerador', () => {
    const group = groupOf(report(cohortDataset()), 'category:GPU')
    expect(group.sellThrough.soldFromCohort).toBe(9)
    expect(group.volume.evidence.eligibility.exclusions.map((item) => item.reason)).toEqual([
      'exchange_out',
      'reservation',
    ])
  })

  it('ciclos de revenda têm identidade própria na coorte', () => {
    const taxonomy = makeTaxonomy()
    const events = [
      makeCohortEvent('EV-c1', 'apt_at_start', 'I-r1', '2026-03-01', taxonomy, 1),
      makeCohortEvent('EV-c2', 'became_apt', 'I-r1', '2026-03-12', taxonomy, 2),
      makeCohortEvent('EV-o', 'apt_at_start', 'I-r2', '2026-03-01', taxonomy, 1),
    ]
    const dataset = operational({
      saleFacts: [
        makeFact({ line: 'RS1', item: 'I-r1', cycle: 1, date: '2026-03-05' }, { taxonomy }),
        makeFact({ line: 'RS2', item: 'I-r1', cycle: 2, date: '2026-03-20' }, { taxonomy }),
      ],
      cohort: { start: 'proven', entries: 'proven', states: 'proven', events },
    })
    const sell = groupOf(report(dataset), 'category:GPU').sellThrough
    expect(sell).toMatchObject({ cohortSize: 3, soldFromCohort: 2 })
    expect(sell.ratePercent).toMatchObject({ status: 'available', value: 66.67 })
  })

  it.each([
    ['start', 'missing_cohort_start_evidence'],
    ['entries', 'missing_cohort_entry_evidence'],
    ['states', 'missing_cohort_state_evidence'],
  ] as const)('falta de evidência de %s torna a taxa indisponível', (field, reason) => {
    const sell = groupOf(report(cohortDataset({ [field]: 'missing' })), 'category:GPU').sellThrough
    expect(sell.ratePercent).toMatchObject({ status: 'unavailable', value: null, reason })
    // Os contadores continuam visíveis para auditoria, mas nenhuma taxa é fabricada.
    expect(sell.soldFromCohort).toBe(9)
  })

  it('sem nenhuma evidência de coorte a taxa fica indisponível', () => {
    const dataset = operational({ saleFacts: [makeFact({ line: 'Q1', item: 'I-q1' })] })
    expect(groupOf(report(dataset), 'category:GPU').sellThrough.ratePercent).toMatchObject({
      status: 'unavailable',
      reason: 'missing_cohort_start_evidence',
    })
  })

  it('ciclo com estado indeterminado impede a taxa do grupo', () => {
    const base = cohortDataset()
    const dataset = {
      ...base,
      cohort: {
        ...(base.cohort as NonNullable<typeof base.cohort>),
        unresolvedCycles: [
          { companyId: COMPANY, itemId: 'I-mystery', itemCycleNumber: 1, taxonomy: makeTaxonomy(), note: 'estado desconhecido' },
        ],
      },
    }
    expect(groupOf(report(dataset), 'category:GPU').sellThrough.ratePercent).toMatchObject({
      status: 'unavailable',
      reason: 'unresolved_cohort_cycle_state',
    })
  })

  it('o filtro por canal de venda não se aplica à coorte e indisponibiliza a taxa', () => {
    const result = report(cohortDataset(), { filters: { salesChannel: 'direct_local' } })
    expect(groupOf(result, 'category:GPU').sellThrough.ratePercent).toMatchObject({
      status: 'unavailable',
      reason: 'sales_channel_filter_not_applicable_to_cohort',
    })
  })

  it('coorte pequena respeita a amostra mínima configurada', () => {
    const taxonomy = makeTaxonomy()
    const dataset = operational({
      saleFacts: [makeFact({ line: 'S1', item: 'I-1' }, { taxonomy })],
      cohort: {
        start: 'proven',
        entries: 'proven',
        states: 'proven',
        events: [
          makeCohortEvent('E1', 'apt_at_start', 'I-1', '2026-03-01', taxonomy),
          makeCohortEvent('E2', 'apt_at_start', 'I-2', '2026-03-01', taxonomy),
        ],
      },
    })
    expect(groupOf(report(dataset), 'category:GPU').sellThrough.ratePercent).toMatchObject({
      status: 'below_minimum_sample',
    })
    expect(groupOf(report(dataset, { minSample: 2 }), 'category:GPU').sellThrough.ratePercent).toMatchObject({
      status: 'available',
      value: 50,
    })
  })

  it('o legado nunca alimenta o sell-through (coorte desconhecida)', () => {
    const response = buildBi02Rankings({
      companyId: COMPANY,
      query: query({ source: 'legacy' }),
      legacy: legacyDataset([legacyRecord('LG-9')]),
    })
    if (!response.available) throw new Error('indisponível')
    expect(groupOf(response, BI02_PENDING_CLASSIFICATION_GROUP_KEY).sellThrough.ratePercent).toMatchObject({
      status: 'unavailable',
      reason: 'legacy_cohort_unknown',
    })
  })
})

describe('BI-02 · variantes de hardware, alias e legado', () => {
  const rtx8 = makeTaxonomy({ vram: '8GB', originalTitle: 'RTX 3060 8GB' })
  const rtx12 = makeTaxonomy({ vram: '12GB', originalTitle: 'RTX 3060 12GB' })
  const rtx12New = makeTaxonomy({ vram: '12GB', condition: 'new_sealed', originalTitle: 'RTX 3060 12GB lacrada' })
  const rtx12Typo = makeTaxonomy({ vram: '12GB', originalTitle: 'RTX3060 12 GB' })

  it('não une variantes de VRAM, condição ou texto semelhante sem alias oficial', () => {
    const facts = [rtx8, rtx12, rtx12New, rtx12Typo].map((taxonomy, index) =>
      makeFact({ line: `V${index}`, item: `I-v${index}`, condition: taxonomy.condition }, { taxonomy }),
    )
    const result = report(operational({ saleFacts: facts }), { groupBy: 'model' })
    // 8GB, 12GB usado, 12GB lacrado: três grupos. O texto "RTX3060 12 GB" tem modelo igual ao
    // de 12GB usado e mesmo conjunto de variantes, portanto compartilha o grupo de 12GB usado.
    expect(result.groups).toHaveLength(3)
    expect(new Set(result.groups.map((group) => group.groupKey)).size).toBe(3)
    const used12 = groupOf(result, modelKey(rtx12))
    expect(used12.volume.netUnits).toBe(2)
    expect(used12.originalDescriptions.map((item) => item.text)).toEqual(['RTX 3060 12GB', 'RTX3060 12 GB'])
  })

  it('variantes ausentes formam grupo próprio e nunca se fundem com valores específicos', () => {
    const unspecified = makeTaxonomy({ vram: null, originalTitle: 'RTX 3060' })
    expect(modelKey(unspecified)).not.toBe(modelKey(rtx12))
    expect(modelKey(makeTaxonomy({ capacity: '512GB' }))).not.toBe(modelKey(makeTaxonomy({ capacity: null })))
    expect(modelKey(makeTaxonomy({ revision: 'rev B' }))).not.toBe(modelKey(makeTaxonomy({ revision: 'rev A' })))
  })

  it('só o alias oficial confirmado une descrições, e as variantes continuam separando', () => {
    const alias: Bi02ConfirmedAlias = { aliasId: 'AL-1', canonicalModelKey: 'rtx-3060', category: 'GPU', brand: 'NVIDIA' }
    const a = makeTaxonomy({ model: 'RTX 3060 Dual', vram: '12GB', originalTitle: 'RTX 3060 Dual', alias })
    const b = makeTaxonomy({ model: 'GeForce 3060', vram: '12GB', originalTitle: 'GeForce 3060 12G', alias })
    const c = makeTaxonomy({ model: 'GeForce 3060', vram: '8GB', originalTitle: 'GeForce 3060 8G', alias })
    expect(modelKey(a)).toBe(modelKey(b))
    expect(modelKey(a)).not.toBe(modelKey(c))
    const facts = [a, b, c].map((taxonomy, index) => makeFact({ line: `A${index}`, item: `I-a${index}` }, { taxonomy }))
    const result = report(operational({ saleFacts: facts }), { groupBy: 'model' })
    expect(result.groups).toHaveLength(2)
    expect(groupOf(result, modelKey(a)).originalDescriptions).toEqual([
      { text: 'GeForce 3060 12G', source: 'operational', count: 1 },
      { text: 'RTX 3060 Dual', source: 'operational', count: 1 },
    ])
  })

  it('categoria, marca ou condição ausentes ficam em grupo explícito de dimensão não informada', () => {
    expect(resolveBi02Group(makeTaxonomy({ category: '' }), 'category')).toMatchObject({ classification: 'unspecified_dimension' })
    expect(resolveBi02Group(makeTaxonomy({ brand: null }), 'brand')).toMatchObject({ key: 'brand:unspecified', classification: 'unspecified_dimension' })
    expect(resolveBi02Group(makeTaxonomy({ condition: 'unknown' }), 'condition')).toMatchObject({ classification: 'unspecified_dimension' })
    expect(resolveBi02Group(makeTaxonomy(), 'condition')).toMatchObject({ key: 'condition:used', classification: 'explicit' })
  })

  it('aplica filtros de categoria, marca, condição e canal ao recorte, com contagem', () => {
    const facts = [
      makeFact({ line: 'F1', item: 'I-f1', category: 'GPU' }),
      makeFact({ line: 'F2', item: 'I-f2', category: 'CPU' }, { taxonomy: { brand: 'AMD' } }),
      makeFact({ line: 'F3', item: 'I-f3', category: 'GPU', condition: 'new_sealed' }),
      makeFact({ line: 'F4', item: 'I-f4', category: 'GPU', channel: 'olx' }),
    ]
    const dataset = operational({ saleFacts: facts })
    const byCategory = report(dataset, { filters: { category: 'GPU', condition: 'used', salesChannel: 'direct_local' } })
    expect(byCategory.groups.map((group) => [group.groupKey, group.volume.netUnits])).toEqual([['category:GPU', 1]])
    expect(byCategory.scopeAccounting).toMatchObject({ saleFactsConsidered: 4, filteredOut: 3, inScope: 1 })
    const byBrand = report(dataset, { filters: { brand: 'AMD' } })
    expect(byBrand.groups.map((group) => group.groupKey)).toEqual(['category:CPU'])
  })

  it('legado sem alias oficial fica no grupo explícito de classificação pendente com descrição original', () => {
    const response = buildBi02Rankings({
      companyId: COMPANY,
      query: query({ source: 'legacy', groupBy: 'model' }),
      legacy: legacyDataset([
        legacyRecord('LG-1', { productName: 'Placa de vídeo 3060 12g' }),
        legacyRecord('LG-2', { productName: 'placa 3060 8g' }),
      ]),
    })
    if (!response.available) throw new Error('indisponível')
    expect(response.groups).toHaveLength(1)
    const pending = groupOf(response, BI02_PENDING_CLASSIFICATION_GROUP_KEY)
    expect(pending.classification).toBe('pending_classification')
    expect(pending.originalDescriptions).toEqual([
      { text: 'Placa de vídeo 3060 12g', source: 'legacy', count: 1 },
      { text: 'placa 3060 8g', source: 'legacy', count: 1 },
    ])
    expect(pending.volume.evidence.provenance).toMatchObject({ sources: ['legacy'], recordRefs: ['LG-1', 'LG-2'] })
  })

  it('legado com alias oficial entra no grupo do alias para volume e valores compatíveis', () => {
    const alias: Bi02ConfirmedAlias = { aliasId: 'AL-2', canonicalModelKey: 'rtx-3060', category: 'GPU', brand: 'NVIDIA' }
    const response = buildBi02Rankings({
      companyId: COMPANY,
      query: query({ source: 'legacy', groupBy: 'category' }),
      legacy: legacyDataset(
        [
          legacyRecord('LG-1', { quantity: 2, totalCostCents: cents(100_000), totalRevenueCents: cents(180_000) }),
          legacyRecord('LG-2', { quantity: 1, totalCostCents: cents(40_000), totalRevenueCents: cents(70_000) }),
        ],
        alias,
      ),
    })
    if (!response.available) throw new Error('indisponível')
    const gpu = groupOf(response, 'category:GPU')
    expect(gpu.classification).toBe('explicit')
    expect(gpu.volume.grossUnits).toBe(3)
    expect(gpu.profitability.totalProfitCents).toEqual({ status: 'available', value: 110_000n })
    expect(gpu.profitability.marginPercent).toMatchObject({ status: 'available', value: 44 })
    // Condição não existe no legado: continua pendente mesmo com alias.
    const byCondition = buildBi02Rankings({
      companyId: COMPANY,
      query: query({ source: 'legacy', groupBy: 'condition' }),
      legacy: legacyDataset([legacyRecord('LG-3')], alias),
    })
    if (!byCondition.available) throw new Error('indisponível')
    expect(byCondition.groups.map((group) => group.groupKey)).toEqual([BI02_PENDING_CLASSIFICATION_GROUP_KEY])
  })

  it('legado: custo zero não confirmado é desconhecido; zero confirmado é custo zero', () => {
    const response = buildBi02Rankings({
      companyId: COMPANY,
      query: query({ source: 'legacy', minSample: 1 }),
      legacy: legacyDataset([
        legacyRecord('LG-ok', { totalCostCents: cents(50_000), totalRevenueCents: cents(80_000) }),
        legacyRecord('LG-unc', { totalCostCents: cents(0), unitCostZeroConfirmed: false }),
        legacyRecord('LG-zero', { totalCostCents: cents(0), unitCostZeroConfirmed: true, totalRevenueCents: cents(30_000) }),
        legacyRecord('LG-norev', { totalRevenueCents: null }),
      ]),
    })
    if (!response.available) throw new Error('indisponível')
    const group = groupOf(response, BI02_PENDING_CLASSIFICATION_GROUP_KEY)
    expect(group.profitability.costBasisCounts).toEqual({ knownPositive: 2, confirmedZero: 1, unknown: 1 })
    expect(group.profitability.totalProfitCents).toMatchObject({
      status: 'partial',
      knownValue: 60_000n, // 30.000 + 30.000; o desconhecido e o sem receita ficam fora
      knownRecordCount: 2,
      unavailableRecordCount: 2,
    })
    expect(group.profitability.evidence.eligibility.exclusions.map((item) => [item.reason, item.refs])).toEqual([
      ['cost_unknown', ['LG-unc']],
      ['revenue_unknown', ['LG-norev']],
    ])
    expect(group.profitability.recognizedRevenueCents).toMatchObject({ status: 'partial' })
  })

  it('legado mensal só entra quando o mês inteiro cabe no recorte', () => {
    const march = legacyRecord('LG-mar')
    const april = legacyRecord('LG-apr', {
      competence: { precision: 'month_only', businessDate: null, competenceYear: 2026, competenceMonth: 4 },
    })
    const may = legacyRecord('LG-may', {
      competence: { precision: 'month_only', businessDate: null, competenceYear: 2026, competenceMonth: 5 },
    })
    const unknownMonth = legacyRecord('LG-unk', {
      competence: { precision: 'unknown', businessDate: null, competenceYear: null, competenceMonth: null },
    })
    const exact = legacyRecord('LG-exact', {
      competence: { precision: 'exact_date', businessDate: '2026-04-10', competenceYear: 2026, competenceMonth: 4 },
    })
    const response = buildBi02Rankings({
      companyId: COMPANY,
      query: query({ source: 'legacy', startDate: '2026-03-15', endDate: '2026-04-30' }),
      legacy: legacyDataset([march, april, may, unknownMonth, exact]),
    })
    if (!response.available) throw new Error('indisponível')
    const group = groupOf(response, BI02_PENDING_CLASSIFICATION_GROUP_KEY)
    expect(group.volume.grossUnits).toBe(2) // abril inteiro + data exata de abril; maio fora do recorte
    expect(
      Object.fromEntries(group.volume.evidence.eligibility.exclusions.map((item) => [item.reason, item.refs])),
    ).toEqual({
      legacy_competence_unknown: ['LG-unk'],
      legacy_month_not_fully_inside_window: ['LG-mar'],
    })
  })
})

describe('BI-02 · classificação determinística, empates e proveniência', () => {
  function buildMixed() {
    const facts: Bi02OperationalSaleFact[] = []
    for (const [category, count] of [['GPU', 3], ['CPU', 3], ['RAM', 4], ['SSD', 3]] as const) {
      for (let n = 1; n <= count; n += 1) {
        facts.push(makeFact({ line: `${category}-${n}`, item: `I-${category}-${n}`, category, revenue: 100_000, cost: 60_000 }, { entryDays: n }))
      }
    }
    return operational({ saleFacts: facts })
  }

  it('produz o mesmo resultado quando a ordem de entrada muda', () => {
    const dataset = buildMixed()
    const reversed = operational({ saleFacts: [...dataset.saleFacts].reverse() })
    expect(report(reversed)).toEqual(report(dataset))
    expect(report(dataset).groups.map((group) => group.groupKey)).toEqual([
      'category:CPU',
      'category:GPU',
      'category:RAM',
      'category:SSD',
    ])
  })

  it('empates em lucro e margem recebem a mesma posição e saltam a seguinte', () => {
    const result = report(buildMixed())
    const margin = result.rankings.margin
    // CPU, GPU e SSD têm margem idêntica (40%) e lucro total de 120.000; RAM tem lucro maior.
    expect(margin.ranked.map((item) => [item.groupKey, item.rank, item.isTied])).toEqual([
      ['category:RAM', 1, true],
      ['category:CPU', 1, true],
      ['category:GPU', 1, true],
      ['category:SSD', 1, true],
    ])
    const profit = result.rankings.total_profit.ranked
    expect(profit.map((item) => [item.groupKey, item.rank])).toEqual([
      ['category:RAM', 1],
      ['category:CPU', 2],
      ['category:GPU', 2],
      ['category:SSD', 2],
    ])
    expect(profit[1]?.tiedGroupKeys).toEqual(['category:GPU', 'category:SSD'])
  })

  it('ordena giro por mediana crescente com desempate pela média e depois pela chave', () => {
    const turnover = report(buildMixed()).rankings.turnover
    expect(turnover.direction).toBe('ascending')
    // Medianas: CPU/GPU/SSD = 2 (1,2,3); RAM = 2,5 (1,2,3,4).
    expect(turnover.ranked.map((item) => [item.groupKey, item.rank])).toEqual([
      ['category:CPU', 1],
      ['category:GPU', 1],
      ['category:SSD', 1],
      ['category:RAM', 4],
    ])
  })

  it('carrega proveniência, recorte e elegibilidade em cada bloco de métrica', () => {
    const group = groupOf(report(buildMixed(), { filters: { condition: 'used' } }), 'category:RAM')
    for (const evidence of [
      group.volume.evidence,
      group.turnover.evidence,
      group.profitability.evidence,
    ]) {
      expect(evidence.provenance.contractVersion).toBe(BI02_CONTRACT_VERSION)
      expect(evidence.provenance.sources).toEqual(['operational'])
      expect(evidence.provenance.recordRefs).toEqual(['RAM-1', 'RAM-2', 'RAM-3', 'RAM-4'])
      expect(evidence.scope).toMatchObject({
        source: 'operational',
        startDate: '2026-03-01',
        endDate: '2026-03-31',
        timezone: 'America/Sao_Paulo',
        groupBy: 'category',
        groupKey: 'category:RAM',
        minSample: 3,
        countingUnit: 'physical_unit_cycle',
        filters: { category: null, brand: null, condition: 'used', salesChannel: 'all' },
      })
      expect(evidence.eligibility.considered).toBe(
        evidence.eligibility.eligible + evidence.eligibility.excluded,
      )
    }
  })

  it('rejeita taxonomia divergente da unidade e lucro incoerente após ajustes', () => {
    const wrong = makeFact({ line: 'W1', item: 'I-w1', category: 'GPU' }, { taxonomy: { category: 'CPU' } })
    expect(() => report(operational({ saleFacts: [wrong] }))).toThrow(/taxonomia diverge/)
    const fact = makeFact({ line: 'W2', item: 'I-w2' })
    const incoherent = makeReturn('ADJ-bad', fact, '2026-03-12')
    const broken: OperationalSaleAdjustmentRecord = {
      ...incoherent,
      lines: incoherent.lines?.map((line) => ({ ...line, profitImpactCents: signed(1) })),
    }
    expect(() => report(operational({ saleFacts: [fact], adjustments: [broken] }))).toThrow(/diverge de receita líquida/)
  })

  it('devolução com custo desconhecido torna o resultado parcial em vez de inventar zero', () => {
    const fact = makeFact({ line: 'U1', item: 'I-u1', category: 'NIC' })
    const others = [2, 3, 4].map((n) => makeFact({ line: `U${n}`, item: `I-u${n}`, category: 'NIC' }))
    const unknownReturn: OperationalSaleAdjustmentRecord = {
      ...makeReturn('ADJ-unk', fact, '2026-03-12'),
      costCompleteness: 'unknown',
      reintegratedCostCents: null,
      profitImpactCents: null,
      lines: [
        {
          saleLineId: 'U1',
          itemId: 'I-u1',
          physicalReturn: true,
          revenueAdjustmentCents: cents(100_000),
          reintegratedCostCents: null,
          profitImpactCents: null,
        },
      ],
    }
    const group = groupOf(report(operational({ saleFacts: [fact, ...others], adjustments: [unknownReturn] })), 'category:NIC')
    expect(group.profitability.totalProfitCents).toMatchObject({ status: 'partial', unavailableRecordCount: 1 })
    expect(group.profitability.returnedResidualProfitCents).toMatchObject({ status: 'unavailable' })
    expect(group.profitability.evidence.eligibility.exclusions.map((item) => item.reason)).toContain('physical_return_reversed')
  })
})

describe('BI-02 · ajustes por competência: venda em um mês, ajuste no seguinte', () => {
  const FEB = { startDate: '2026-02-01', endDate: '2026-02-28' } as const
  const MAR = { startDate: '2026-03-01', endDate: '2026-03-31' } as const
  const BOTH = { startDate: '2026-02-01', endDate: '2026-03-31' } as const

  // Venda de GPU em fevereiro (lucro 40.000) devolvida integralmente em março (impacto -40.000),
  // mais uma venda de CPU em março para ter coorte no recorte de março.
  const sold = makeFact({ line: 'FEB-1', item: 'I-feb', date: '2026-02-20', revenue: 100_000, cost: 60_000 })
  const march = makeFact({ line: 'MAR-1', item: 'I-mar', date: '2026-03-12', category: 'CPU', revenue: 80_000, cost: 50_000 })
  const dataset = operational({
    saleFacts: [sold, march],
    adjustments: [makeReturn('ADJ-FEB-RET', sold, '2026-03-10')],
  })

  it('janela de fevereiro: a venda conta e o ajuste de março fica de fora (sem lacuna)', () => {
    const result = report(dataset, FEB)
    const gpu = groupOf(result, 'category:GPU')
    expect(gpu.volume).toMatchObject({ grossUnits: 1, returnedUnits: 0, netUnits: 1 })
    expect(gpu.profitability.totalProfitCents).toEqual({ status: 'available', value: 40_000n })
    expect(result.unattributedAdjustments.count).toBe(0)
    expect(result.profitCoverage.adjustments).toMatchObject({
      adjustmentsReceived: 1,
      effectiveInWindow: 0,
      effectiveOutsideWindow: 1,
    })
  })

  it('janela de março: o ajuste vai ao grupo da venda original, sem alterar o volume de março', () => {
    const result = report(dataset, MAR)
    const gpu = groupOf(result, 'category:GPU')
    expect(gpu.volume).toMatchObject({ grossUnits: 0, netUnits: 0, returnsOfPriorWindowSales: 1 })
    expect(gpu.profitability.salesCohortProfitCents).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'no_sales_in_period',
    })
    expect(gpu.profitability.priorSaleAdjustments.profitImpactCents).toEqual({ status: 'available', value: -40_000n })
    expect(gpu.profitability.totalProfitCents).toEqual({ status: 'available', value: -40_000n })
    // O grupo da venda de março (CPU) não recebe o ajuste de GPU.
    expect(groupOf(result, 'category:CPU').profitability.totalProfitCents).toEqual({
      status: 'available',
      value: 30_000n,
    })
    // Prejuízo por competência é válido e aparece no ranking de lucro total.
    const ranking = result.rankings.total_profit.ranked
    expect(ranking.map((entry) => [entry.groupKey, entry.sortValue])).toEqual([
      ['category:CPU', '30000'],
      ['category:GPU', '-40000'],
    ])
    expect(result.rankings.volume.unranked).toContainEqual({ groupKey: 'category:GPU', reason: 'no_sales_in_period' })
  })

  it('janela que cobre os dois meses: devolução da coorte reduz o volume e o ajuste não é contado duas vezes', () => {
    const result = report(dataset, BOTH)
    const gpu = groupOf(result, 'category:GPU')
    expect(gpu.volume).toMatchObject({ grossUnits: 1, returnedUnits: 1, netUnits: 0, returnsOfPriorWindowSales: 0 })
    expect(gpu.profitability.priorSaleAdjustments.lineCount).toBe(0)
    expect(gpu.profitability.returnedResidualProfitCents).toEqual({ status: 'available', value: 0n })
    expect(gpu.profitability.totalProfitCents).toEqual({ status: 'available', value: 0n })
    expect(result.profitCoverage.adjustments).toMatchObject({ linesOnWindowSales: 1, linesOnPriorSales: 0 })
  })

  it('os totais dos recortes consecutivos reconciliam com o recorte combinado', () => {
    const profitOf = (query: Partial<Bi02RankingQuery>): bigint => {
      const total = report(dataset, { ...query, groupBy: 'condition' }).groups.reduce((sum, group) => {
        const metric = group.profitability.totalProfitCents
        return sum + (metric.status === 'available' ? metric.value : 0n)
      }, 0n)
      return total
    }
    expect(profitOf(FEB) + profitOf(MAR)).toBe(profitOf(BOTH))
    expect(profitOf(BOTH)).toBe(30_000n)
  })

  it('caixa não se mistura com o ajuste de competência', () => {
    const withCash = operational({
      saleFacts: [{ ...sold, cashReceivedCents: cents(100_000) }, { ...march, cashReceivedCents: cents(20_000) }],
      adjustments: [makeReturn('ADJ-FEB-RET', sold, '2026-03-10')],
    })
    const gpu = groupOf(report(withCash, MAR), 'category:GPU').profitability
    // Nenhuma venda de GPU no recorte: sem caixa atribuível e sem efeito do ajuste no caixa.
    expect(gpu.cashReceivedCents).toMatchObject({ status: 'unavailable' })
    expect(gpu.totalProfitCents).toEqual({ status: 'available', value: -40_000n })
    const cpu = groupOf(report(withCash, MAR), 'category:CPU').profitability
    expect(cpu.cashReceivedCents).toEqual({ status: 'available', value: 20_000n })
  })

  it('ajuste sobre venda anterior com custo desconhecido deixa o total parcial, sem inventar zero', () => {
    const unknownPrior = makeFact({ line: 'FEB-U', item: 'I-febu', date: '2026-02-20', cost: null })
    const adjustment: OperationalSaleAdjustmentRecord = {
      adjustmentId: 'ADJ-U',
      saleId: unknownPrior.unit.saleId,
      adjustmentKind: 'post_sale_discount',
      effectiveDate: '2026-03-05',
      competenceYear: 2026,
      competenceMonth: 3,
      revenueAdjustmentCents: cents(5_000),
      cancelledReceivableCents: cents(0),
      costCompleteness: 'unknown',
      reintegratedCostCents: null,
      profitImpactCents: null,
      reason: 'Desconto sobre venda sem custo',
      lines: [
        {
          saleLineId: 'FEB-U',
          itemId: 'I-febu',
          physicalReturn: false,
          revenueAdjustmentCents: cents(5_000),
          reintegratedCostCents: null,
          profitImpactCents: null,
        },
      ],
    }
    const result = report(operational({ saleFacts: [unknownPrior, march], adjustments: [adjustment] }), MAR)
    const gpu = groupOf(result, 'category:GPU').profitability
    expect(gpu.priorSaleAdjustments.profitImpactCents).toMatchObject({ status: 'unavailable', reason: 'cost_unknown' })
    expect(gpu.totalProfitCents).toMatchObject({ status: 'unavailable', reason: 'cost_unknown' })
  })

  it('ajuste sem linha só entra nas lacunas quando efetivo dentro do recorte', () => {
    const orphan = (id: string, date: string, impact: number | null): OperationalSaleAdjustmentRecord => ({
      ...makeReturn(id, sold, date),
      lines: undefined,
      profitImpactCents: impact === null ? null : signed(impact),
    })
    const withOrphans = operational({
      saleFacts: [march],
      adjustments: [
        orphan('ORPH-BEFORE', '2026-02-27', -1_000), // antes do recorte de março
        orphan('ORPH-IN', '2026-03-15', -2_000),
        orphan('ORPH-IN-UNKNOWN', '2026-03-16', null),
        orphan('ORPH-AFTER', '2026-04-02', -4_000), // depois do recorte
      ],
    })
    const result = report(withOrphans, MAR)
    expect(result.unattributedAdjustments).toMatchObject({
      count: 2,
      knownProfitImpactCents: -2_000n,
      unknownImpactCount: 1,
      refs: ['ORPH-IN', 'ORPH-IN-UNKNOWN'],
    })
    expect(result.profitCoverage).toMatchObject({
      status: 'partial_unattributed_adjustments',
      unattributedProfitImpactCents: {
        status: 'partial',
        knownValue: -2_000n,
        knownRecordCount: 1,
        unavailableRecordCount: 1,
      },
      adjustments: { adjustmentsReceived: 4, effectiveInWindow: 2, effectiveOutsideWindow: 2, unattributedItems: 2 },
    })
    // Os mesmos ajustes caem inteiros na lacuna do recorte em que são efetivos, nunca em dois.
    const april = report(withOrphans, { startDate: '2026-04-01', endDate: '2026-04-30' })
    expect(april.unattributedAdjustments.refs).toEqual(['ORPH-AFTER'])
    const february = report(withOrphans, FEB)
    expect(february.unattributedAdjustments.refs).toEqual(['ORPH-BEFORE'])
  })

  it('linha desconhecida entra na lacuna uma única vez, mesmo repetida na entrada', () => {
    const base = makeReturn('ADJ-GHOST', sold, '2026-03-10')
    const ghost: OperationalSaleAdjustmentRecord = {
      ...base,
      lines: base.lines?.map((line) => ({ ...line, saleLineId: 'L-nao-existe' })),
    }
    const result = report(operational({ saleFacts: [march], adjustments: [ghost, ghost] }), MAR)
    expect(result.unattributedAdjustments).toMatchObject({ count: 1, refs: ['ADJ-GHOST:L-nao-existe'] })
    expect(result.profitCoverage.adjustments.duplicateLinesIgnored).toBe(1)
    expect(result.profitCoverage.adjustments.adjustmentsReceived).toBe(1)
  })

  it('linha de venda filtrada ou posterior ao recorte é descartada com contagem, sem lacuna', () => {
    const filteredPrior = makeFact({ line: 'FEB-CPU', item: 'I-febcpu', date: '2026-02-20', category: 'CPU' })
    const later = makeFact({ line: 'APR-1', item: 'I-apr', date: '2026-04-10' })
    const result = report(
      operational({
        saleFacts: [sold, filteredPrior, later, march],
        adjustments: [
          makeReturn('ADJ-GPU', sold, '2026-03-10'),
          makeReturn('ADJ-CPU', filteredPrior, '2026-03-11'),
          makeReturn('ADJ-APR', later, '2026-03-12'), // data efetiva anterior à venda: dado incoerente
        ],
      }),
      { ...MAR, filters: { category: 'GPU' } },
    )
    expect(result.profitCoverage.adjustments).toMatchObject({
      linesOnPriorSales: 1,
      linesIgnoredFilteredOut: 1,
      linesIgnoredOnExcludedSales: 1,
      unattributedItems: 0,
    })
    expect(result.profitCoverage.narrowFilterActive).toBe(true)
    expect(result.groups.map((group) => group.groupKey)).toEqual(['category:GPU'])
  })

  it('rejeita linha de venda repetida no conjunto de fatos', () => {
    expect(() => report(operational({ saleFacts: [sold, sold] }))).toThrow(/repetida/)
  })
})

describe('BI-02 · cobertura do recorte: sem evidência, nenhum total sai completo', () => {
  const facts = [1, 2, 3].map((n) =>
    makeFact({ line: `CV${n}`, item: `I-cv${n}`, revenue: 100_000, cost: 60_000 }, { entryDays: n }),
  )
  const cohortEvents = facts.map((fact) =>
    makeCohortEvent(`EV-${fact.unit.itemId}`, 'apt_at_start', fact.unit.itemId, '2026-03-01'),
  )
  const base = operational({
    saleFacts: facts,
    cohort: { start: 'proven', entries: 'proven', states: 'proven', events: cohortEvents },
  })

  it('com cobertura completa declarada os totais e razões ficam disponíveis (controle)', () => {
    const result = report(base)
    const group = groupOf(result, 'category:GPU')
    expect(result.coverage).toEqual({ declared: 'complete', verified: true, reason: null })
    expect(group.profitability.totalProfitCents).toEqual({ status: 'available', value: 120_000n })
    expect(group.profitability.marginPercent.status).toBe('available')
    expect(group.sellThrough.ratePercent).toMatchObject({ status: 'available', value: 100 })
  })

  it.each([
    ['ausente', undefined, 'not_provided', 'missing_period_coverage_evidence'],
    ['declarada como missing', { declared: 'missing' as const }, 'missing', 'missing_period_coverage_evidence'],
    ['declarada como partial', { declared: 'partial' as const }, 'partial', 'partial_period_coverage'],
  ])('cobertura %s: totais parciais, razões e taxa indisponíveis, nada fora do ranking financeiro', (_label, coverage, declared, reason) => {
    const dataset: Bi02OperationalDataset = { ...base, coverage }
    const result = report(dataset)
    const group = groupOf(result, 'category:GPU')
    expect(result.coverage).toEqual({ declared, verified: false, reason })
    expect(group.coverage).toEqual(result.coverage)
    expect(group.profitability.totalProfitCents).toMatchObject({
      status: 'partial',
      knownValue: 120_000n,
      knownRecordCount: 3,
      unavailableRecordCount: 0,
      reason,
    })
    expect(group.profitability.recognizedRevenueCents).toMatchObject({ status: 'partial', knownValue: 300_000n, reason })
    expect(group.profitability.salesCohortProfitCents).toMatchObject({ status: 'partial', reason })
    expect(group.profitability.averageProfitPerUnit).toMatchObject({ status: 'partial', reason })
    expect(group.profitability.marginPercent).toMatchObject({ status: 'unavailable', reason })
    expect(group.profitability.roiPercent).toMatchObject({ status: 'unavailable', reason })
    expect(group.turnover.meanDays).toMatchObject({ status: 'partial', knownValue: 2, reason })
    expect(group.turnover.medianDays).toMatchObject({ status: 'partial', knownValue: 2, reason })
    expect(group.sellThrough.ratePercent).toMatchObject({ status: 'unavailable', reason })
    // Quantidades continuam visíveis, mas os rankings carregam a cobertura e não ranqueiam parciais.
    expect(group.volume.netUnits).toBe(3)
    expect(result.rankings.volume.coverage.verified).toBe(false)
    expect(result.rankings.total_profit.ranked).toEqual([])
    expect(result.rankings.total_profit.unranked).toEqual([
      { groupKey: 'category:GPU', reason: 'partial_result_not_comparable' },
    ])
    expect(result.rankings.margin.unranked).toEqual([{ groupKey: 'category:GPU', reason }])
  })

  it('o ajuste de venda anterior também não gera total completo sem cobertura', () => {
    const prior = makeFact({ line: 'PR-1', item: 'I-pr1', date: '2026-02-10' })
    const dataset: Bi02OperationalDataset = {
      ...base,
      coverage: undefined,
      saleFacts: [...facts, prior],
      adjustments: [makeReturn('ADJ-PR', prior, '2026-03-15')],
    }
    const group = groupOf(report(dataset), 'category:GPU')
    expect(group.profitability.priorSaleAdjustments.profitImpactCents).toMatchObject({
      status: 'partial',
      knownValue: -40_000n,
      reason: 'missing_period_coverage_evidence',
    })
    expect(group.profitability.totalProfitCents).toMatchObject({ status: 'partial', knownValue: 80_000n })
  })

  it('custo desconhecido mantém o motivo de custo mesmo sem cobertura (mais específico)', () => {
    const dataset: Bi02OperationalDataset = {
      ...base,
      coverage: undefined,
      saleFacts: [...facts, makeFact({ line: 'CV4', item: 'I-cv4', cost: null })],
    }
    expect(groupOf(report(dataset), 'category:GPU').profitability.totalProfitCents).toMatchObject({
      status: 'partial',
      reason: 'incomplete_cost_coverage',
    })
  })

  it('legado sem evidência de cobertura também não produz totais completos', () => {
    const records = [legacyRecord('LC-1'), legacyRecord('LC-2'), legacyRecord('LC-3')]
    const response = buildBi02Rankings({
      companyId: COMPANY,
      query: query({ source: 'legacy' }),
      legacy: { ...legacyDataset(records), coverage: undefined },
    })
    if (!response.available) throw new Error('indisponível')
    const group = groupOf(response, BI02_PENDING_CLASSIFICATION_GROUP_KEY)
    expect(response.coverage).toMatchObject({ declared: 'not_provided', verified: false })
    expect(group.profitability.totalProfitCents).toMatchObject({
      status: 'partial',
      reason: 'missing_period_coverage_evidence',
    })
    expect(group.profitability.marginPercent).toMatchObject({ status: 'unavailable' })
  })
})
