// Dados sintéticos dos rankings da BI-02, usados somente em testes e na verificação local.
// Nada aqui é dado real. Os relatórios saem do domínio puro (`src/analytics/bi02Domain.ts`), então
// cada estado da tela (empate, parcial, custo zero, prejuízo, amostra pequena, ajuste de venda
// anterior, ajuste sem linha, legado pendente) é um resultado contratual, não um objeto montado à mão.
import { parseMoneyCents, type ItemCondition, type MoneyCents } from '../../../domain/contracts'
import type { SaleChannel, SignedMoneyCents } from '../../../domain/sales'
import {
  Bi02QueryValidationError,
  buildBi02Rankings,
  type AnalyticsResult,
  type Bi02AnalyticsService,
  type Bi02CohortEvent,
  type Bi02CoverageEvidence,
  type Bi02CycleEntryEvidence,
  type Bi02LegacyDataset,
  type Bi02LegacySaleFact,
  type Bi02NonSaleMovementFact,
  type Bi02NonSaleMovementKind,
  type Bi02OperationalDataset,
  type Bi02OperationalSaleFact,
  type Bi02RankingQuery,
  type Bi02RankingsResponse,
  type Bi02TaxonomyFacts,
  type LegacyMonthlySaleRecord,
  type OperationalSaleAdjustmentRecord,
  type OperationalSaleUnitRecord,
} from '../../../analytics'
import { createDefaultBi02Query } from './rankingsModel'

export const FIXTURE_COMPANY_ID = '11111111-1111-4111-8111-111111111111'
export const FIXTURE_BUSINESS_DATE = '2026-07-12'
export const FIXTURE_TIMEZONE = 'America/Sao_Paulo'

/** Valores das fixtures em reais inteiros; o contrato trabalha em centavos exatos. */
const cents = (reais: number): MoneyCents => parseMoneyCents(Math.round(reais * 100))
const signed = (reais: number): SignedMoneyCents =>
  parseMoneyCents(Math.round(reais * 100), { allowNegative: true })

export function addDays(day: string, delta: number): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(year, month - 1, date + delta)).toISOString().slice(0, 10)
}

interface SaleInput {
  readonly line: string
  readonly item: string
  readonly category: string
  readonly date: string
  readonly revenue: number
  /** `null` = custo desconhecido; `0` = custo zero conhecido. */
  readonly cost: number | null
  readonly cycle?: number
  readonly brand?: string | null
  readonly model?: string | null
  readonly vram?: string | null
  readonly condition?: ItemCondition
  readonly channel?: SaleChannel
  readonly title?: string
  /** Dias entre a entrada do ciclo e a venda; `undefined` = 7. */
  readonly entryDays?: number
  readonly entry?: Bi02CycleEntryEvidence
  readonly cash?: number | null
}

function unitOf(input: SaleInput): OperationalSaleUnitRecord {
  const known = input.cost !== null
  return {
    saleId: `V-${input.line}`,
    saleLineId: input.line,
    itemId: input.item,
    sku: `SKU-${input.item}`,
    title: input.title ?? `Peça sintética ${input.item}`,
    category: input.category,
    condition: input.condition ?? 'used',
    itemCycleNumber: input.cycle ?? 1,
    deliveryDate: input.date,
    competenceYear: Number(input.date.slice(0, 4)),
    competenceMonth: Number(input.date.slice(5, 7)),
    salesChannel: input.channel ?? 'direct_local',
    originAcquisitionId: 'acq-sintetica',
    originAcquisitionTitle: 'Lote sintético',
    originAcquisitionCompetenceDate: '2026-01-10',
    originExchangeId: null,
    grossAmountCents: cents(input.revenue),
    discountAmountCents: cents(0),
    chargedAmountCents: cents(input.revenue),
    feeAmountCents: cents(0),
    sellerFreightAmountCents: cents(0),
    netRevenueAmountCents: signed(input.revenue),
    costState: known ? 'known' : 'unknown',
    costOrigin: known ? 'acquisition_allocation' : 'unknown',
    allocatedCostCents: known ? cents(input.cost as number) : null,
    directCostCents: cents(0),
    totalCostCents: known ? cents(input.cost as number) : null,
    profitCents: known ? signed(input.revenue - (input.cost as number)) : null,
  }
}

function taxonomyOf(input: SaleInput): Bi02TaxonomyFacts {
  return {
    category: input.category,
    brand: input.brand === undefined ? 'Marca Sintética' : input.brand,
    model: input.model === undefined ? `Modelo ${input.category}` : input.model,
    condition: input.condition ?? 'used',
    capacity: null,
    vram: input.vram ?? null,
    revision: null,
    originalTitle: input.title ?? `${input.category} sintética`,
    alias: null,
  }
}

function saleOf(input: SaleInput): Bi02OperationalSaleFact {
  const unit = unitOf(input)
  return {
    companyId: FIXTURE_COMPANY_ID,
    unit,
    taxonomy: taxonomyOf(input),
    entry:
      input.entry ?? {
        date: addDays(input.date, -(input.entryDays ?? 7)),
        precision: 'exact_date',
        basis: 'cycle_entry',
      },
    cashReceivedCents: input.cash === undefined || input.cash === null ? null : cents(input.cash),
  }
}

function returnOf(
  id: string,
  fact: Bi02OperationalSaleFact,
  date: string,
  refund?: number,
): OperationalSaleAdjustmentRecord {
  const revenue = refund === undefined ? Number(fact.unit.netRevenueAmountCents) : Math.round(refund * 100)
  const reintegrated = Number(fact.unit.totalCostCents)
  return {
    adjustmentId: id,
    saleId: fact.unit.saleId,
    adjustmentKind: 'physical_return',
    effectiveDate: date,
    competenceYear: Number(date.slice(0, 4)),
    competenceMonth: Number(date.slice(5, 7)),
    revenueAdjustmentCents: parseMoneyCents(revenue),
    cancelledReceivableCents: cents(0),
    costCompleteness: 'complete',
    reintegratedCostCents: parseMoneyCents(reintegrated),
    profitImpactCents: parseMoneyCents(reintegrated - revenue, { allowNegative: true }),
    reason: 'Devolução sintética',
    lines: [
      {
        saleLineId: fact.unit.saleLineId,
        itemId: fact.unit.itemId,
        physicalReturn: true,
        revenueAdjustmentCents: parseMoneyCents(revenue),
        reintegratedCostCents: parseMoneyCents(reintegrated),
        profitImpactCents: parseMoneyCents(reintegrated - revenue, { allowNegative: true }),
      },
    ],
  }
}

function orphanOf(id: string, date: string, impactReais: number): OperationalSaleAdjustmentRecord {
  return {
    adjustmentId: id,
    saleId: 'V-sem-linha',
    adjustmentKind: 'post_sale_discount',
    effectiveDate: date,
    competenceYear: Number(date.slice(0, 4)),
    competenceMonth: Number(date.slice(5, 7)),
    revenueAdjustmentCents: cents(Math.abs(impactReais)),
    cancelledReceivableCents: cents(0),
    costCompleteness: 'not_applicable',
    reintegratedCostCents: cents(0),
    profitImpactCents: signed(impactReais),
    reason: 'Desconto sintético sem linha de venda identificada',
  }
}

function movementOf(
  id: string,
  kind: Bi02NonSaleMovementKind,
  item: string,
  date: string,
  category: string,
): Bi02NonSaleMovementFact {
  return {
    companyId: FIXTURE_COMPANY_ID,
    eventId: id,
    kind,
    itemId: item,
    itemCycleNumber: 1,
    date,
    taxonomy: taxonomyOf({ line: id, item, category, date, revenue: 0, cost: 0 }),
  }
}

function cohortOf(
  id: string,
  kind: Bi02CohortEvent['kind'],
  item: string,
  date: string,
  category: string,
): Bi02CohortEvent {
  return {
    companyId: FIXTURE_COMPANY_ID,
    eventId: id,
    kind,
    itemId: item,
    itemCycleNumber: 1,
    date,
    stateAtEvent: 'available',
    taxonomy: taxonomyOf({ line: id, item, category, date, revenue: 0, cost: 0 }),
  }
}

// ---------- Operacional ----------

const JUN = '2026-06'
const day = (n: number, month = JUN) => `${month}-${String(n).padStart(2, '0')}`

const GPU_DAYS = [2, 5, 20, 3, 4, 6, 7, 8, 9]
const gpuSales = GPU_DAYS.map((days, index) =>
  saleOf({
    line: `GPU-${index + 1}`,
    item: `I-gpu-${index + 1}`,
    category: 'GPU',
    brand: 'NVIDIA',
    model: 'RTX 3060',
    vram: index % 3 === 0 ? '8GB' : '12GB',
    title: index % 3 === 0 ? 'RTX 3060 8GB' : 'RTX 3060 12GB',
    date: day(15 + index),
    revenue: 1800 + index * 40,
    cost: 1200 + index * 10,
    entryDays: days,
    cash: index === 0 ? 600 : 1800 + index * 40,
  }),
)

const cpuSales = [
  saleOf({ line: 'CPU-1', item: 'I-cpu-1', category: 'CPU', brand: 'AMD', model: 'Ryzen 5 5600', date: day(16), revenue: 700, cost: 480, entryDays: 11 }),
  saleOf({ line: 'CPU-2', item: 'I-cpu-2', category: 'CPU', brand: 'AMD', model: 'Ryzen 5 5600', date: day(18), revenue: 720, cost: 470, entryDays: 4 }),
  saleOf({ line: 'CPU-3', item: 'I-cpu-3', category: 'CPU', brand: 'Intel', model: 'Core i5 10400F', date: day(20), revenue: 560, cost: 400, entryDays: 9 }),
  saleOf({ line: 'CPU-4', item: 'I-cpu-4', category: 'CPU', brand: 'Intel', model: 'Core i5 10400F', date: day(22), revenue: 540, cost: 410, entryDays: 6 }),
]
// Venda de maio devolvida em junho: o ajuste entra no lucro por competência do grupo CPU.
const cpuPrior = saleOf({ line: 'CPU-MAIO', item: 'I-cpu-maio', category: 'CPU', brand: 'AMD', model: 'Ryzen 7 5700X', date: '2026-05-20', revenue: 1100, cost: 800, entryDays: 30 })

const ramSales = [
  saleOf({ line: 'RAM-1', item: 'I-ram-1', category: 'RAM', date: day(17), revenue: 200, cost: 120, entryDays: 3 }),
  saleOf({ line: 'RAM-2', item: 'I-ram-2', category: 'RAM', date: day(19), revenue: 210, cost: 125, entryDays: 5 }),
  saleOf({ line: 'RAM-3', item: 'I-ram-3', category: 'RAM', date: day(21), revenue: 190, cost: 115, entryDays: 8 }),
  saleOf({ line: 'RAM-4', item: 'I-ram-4', category: 'RAM', date: day(23), revenue: 220, cost: null, entry: { date: null, precision: 'unknown', basis: 'unknown' } }),
]

const caseSales = [1, 2, 3].map((n) =>
  saleOf({ line: `CASE-${n}`, item: `I-case-${n}`, category: 'CASE', date: day(24 + n), revenue: 150, cost: 0, entryDays: 10 + n }),
)

const moboSales = [
  saleOf({ line: 'MOBO-1', item: 'I-mobo-1', category: 'MOBO', date: day(25), revenue: 500, cost: 800, entryDays: 12 }),
  saleOf({ line: 'MOBO-2', item: 'I-mobo-2', category: 'MOBO', date: day(26), revenue: 400, cost: 700, entryDays: 14 }),
  saleOf({ line: 'MOBO-3', item: 'I-mobo-3', category: 'MOBO', date: day(27), revenue: 600, cost: 700, entryDays: 16 }),
]

const ssdSales = [1, 2, 3].map((n) =>
  saleOf({
    line: `SSD-${n}`,
    item: `I-ssd-${n}`,
    category: 'SSD',
    date: day(20 + n),
    revenue: 250,
    cost: 150,
    entry: n === 2 ? { date: day(10), precision: 'month_only', basis: 'cycle_entry' } : undefined,
    entryDays: 6 + n,
  }),
)

const coolerSale = saleOf({ line: 'COOLER-1', item: 'I-cooler-1', category: 'COOLER', date: day(28), revenue: 120, cost: 60, entryDays: 5 })

const GPU_START = Array.from({ length: 10 }, (_, i) => `I-gpu-${i + 1}`)
const GPU_ENTRIES = Array.from({ length: 5 }, (_, i) => `I-gpu-nova-${i + 1}`)
const CPU_START = ['I-cpu-1', 'I-cpu-2', 'I-cpu-3', 'I-cpu-4', 'I-cpu-x']

const operationalSaleFacts = [
  ...gpuSales,
  ...cpuSales,
  cpuPrior,
  ...ramSales,
  ...caseSales,
  ...moboSales,
  ...ssdSales,
  coolerSale,
]

export const OPERATIONAL_BI02_DATASET: Bi02OperationalDataset = {
  companyId: FIXTURE_COMPANY_ID,
  timezone: FIXTURE_TIMEZONE,
  saleFacts: operationalSaleFacts,
  adjustments: [
    returnOf('AJ-CPU-4', cpuSales[3] as Bi02OperationalSaleFact, day(24)),
    returnOf('AJ-CPU-MAIO', cpuPrior, day(25)),
    orphanOf('AJ-SEM-LINHA', '2026-07-01', -50),
    orphanOf('AJ-SEM-LINHA-MAIO', '2026-05-10', -30),
  ],
  movements: [
    movementOf('MOV-FONTE-1', 'reservation', 'I-fonte-1', day(20), 'FONTE'),
    movementOf('MOV-GPU-RES', 'reservation', 'I-gpu-reservada', day(21), 'GPU'),
    movementOf('MOV-GPU-TROCA', 'exchange_out', 'I-gpu-10', day(22), 'GPU'),
  ],
  cohort: {
    start: 'proven',
    entries: 'proven',
    states: 'proven',
    events: [
      ...GPU_START.map((item) => cohortOf(`EV-${item}`, 'apt_at_start', item, '2026-06-13', 'GPU')),
      ...GPU_ENTRIES.map((item, i) => cohortOf(`EV-${item}`, 'became_apt', item, day(14 + i), 'GPU')),
      cohortOf('EV-gpu-1-dup', 'became_apt', 'I-gpu-1', day(30), 'GPU'),
      ...CPU_START.map((item) => cohortOf(`EV-${item}`, 'apt_at_start', item, '2026-06-13', 'CPU')),
      cohortOf('EV-cpu-nova', 'became_apt', 'I-cpu-nova', day(14), 'CPU'),
    ],
  },
  coverage: { declared: 'complete' },
}

// ---------- Legado ----------

function legacySale(
  id: string,
  competence: LegacyMonthlySaleRecord['competence'],
  productName: string,
  quantity: number,
  costReais: number | null,
  revenueReais: number,
  extra: Partial<LegacyMonthlySaleRecord> = {},
): Bi02LegacySaleFact {
  return {
    alias: null,
    record: {
      legacyRecordId: id,
      batchId: 'lote-historico-sintetico',
      canonicalOriginKey: `${FIXTURE_COMPANY_ID}::${'c'.repeat(64)}::s0::${id}`,
      fileName: 'planilha-sintetica.xlsx',
      sheetName: 'Vendas',
      sheetIndex: 0,
      rowNumber: 2,
      contentSha256: 'c'.repeat(64),
      productName,
      normalizedProductName: productName.toLowerCase(),
      competence,
      quantity,
      unitCostCents: costReais === null ? null : cents(costReais / quantity),
      unitSalePriceCents: cents(revenueReais / quantity),
      totalCostCents: costReais === null ? null : cents(costReais),
      totalRevenueCents: cents(revenueReais),
      unitCostZeroConfirmed: false,
      unitSalePriceZeroConfirmed: false,
      ...extra,
    },
  }
}

const monthOnly = (year: number, month: number): LegacyMonthlySaleRecord['competence'] => ({
  precision: 'month_only',
  businessDate: null,
  competenceYear: year,
  competenceMonth: month,
})
const exactDay = (date: string): LegacyMonthlySaleRecord['competence'] => ({
  precision: 'exact_date',
  businessDate: date,
  competenceYear: Number(date.slice(0, 4)),
  competenceMonth: Number(date.slice(5, 7)),
})

export const LEGACY_BI02_DATASET: Bi02LegacyDataset = {
  companyId: FIXTURE_COMPANY_ID,
  timezone: FIXTURE_TIMEZONE,
  sales: [
    legacySale('lg-mai-1', monthOnly(2026, 5), 'Placa de vídeo 3060 12g', 2, 1800, 2900),
    legacySale('lg-mai-2', monthOnly(2026, 5), 'placa 3060 8g', 1, 800, 1200),
    legacySale('lg-mai-3', monthOnly(2026, 5), 'Fonte 500 W', 1, null, 280),
    legacySale('lg-jun-1', exactDay('2026-06-20'), 'Memória DDR3 8 GB', 3, 420, 780),
    legacySale('lg-jun-2', monthOnly(2026, 6), 'Notebook Dell i5', 1, 1700, 2650),
  ],
  coverage: { declared: 'complete' },
}

// ---------- Serviço fictício ----------

export interface FixtureBi02ServiceOptions {
  readonly coverage?: Bi02CoverageEvidence | null
  readonly operational?: Bi02OperationalDataset
  readonly legacy?: Bi02LegacyDataset
}

/** Serviço fictício que aplica o domínio puro da BI-02 às fixtures, com as rejeições tipadas. */
export function createFixtureBi02Service(
  options: FixtureBi02ServiceOptions = {},
): Bi02AnalyticsService & { readonly calls: Bi02RankingQuery[] } {
  const calls: Bi02RankingQuery[] = []
  const coverage = options.coverage === null ? undefined : (options.coverage ?? { declared: 'complete' as const })
  const operational: Bi02OperationalDataset = { ...(options.operational ?? OPERATIONAL_BI02_DATASET), coverage }
  const legacy: Bi02LegacyDataset = { ...(options.legacy ?? LEGACY_BI02_DATASET), coverage }
  return {
    calls,
    async queryRankings(companyId, query): Promise<AnalyticsResult<Bi02RankingsResponse>> {
      calls.push(query)
      if (companyId !== FIXTURE_COMPANY_ID) {
        return { ok: false, code: 'forbidden', message: 'Empresa fora do escopo.' }
      }
      try {
        return { ok: true, data: buildBi02Rankings({ companyId, query, operational, legacy }) }
      } catch (error) {
        if (error instanceof Bi02QueryValidationError) {
          return {
            ok: false,
            code: error.code === 'unsupported_filter_for_source' ? 'unsupported_filter_for_source' : 'validation',
            message: error.message,
          }
        }
        throw error
      }
    },
  }
}

export const FIXTURE_DEFAULT_QUERY: Bi02RankingQuery = createDefaultBi02Query(FIXTURE_BUSINESS_DATE)
