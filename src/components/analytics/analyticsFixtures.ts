// Dados sintéticos da BI-01, usados somente em testes e no harness local. Nada aqui é dado real.
// Os relatórios saem do próprio domínio puro (`src/analytics/domain.ts`), então cada estado da tela
// (zero confirmado, prejuízo, fechamento pendente, parcial, sem dados, legado só com mês) é um
// resultado contratual, não um objeto montado à mão.
import { parseMoneyCents, type MoneyCents } from '../../domain/contracts'
import type { SignedMoneyCents } from '../../domain/sales'
import {
  buildLegacyMonthlyAnalytics,
  buildOperationalMonthlyAnalytics,
  buildReconciledAnalyticsUnavailable,
  validateMonthlyAnalyticsQuery,
  type AnalyticsResult,
  type AnalyticsService,
  type ExplicitPeriodClosingState,
  type LegacyAnalyticsDataset,
  type LegacyMonthlySaleRecord,
  type MonthlyAnalyticsQuery,
  type MonthlyAnalyticsResponse,
  type OperationalAnalyticsDataset,
  type OperationalCashEntryRecord,
  type OperationalSaleUnitRecord,
} from '../../analytics'

export const FIXTURE_COMPANY_ID = '11111111-1111-4111-8111-111111111111'
export const FIXTURE_BUSINESS_DATE = '2026-07-12'
const SHA = 'b'.repeat(64)

/** Valores das fixtures em reais inteiros; o contrato trabalha em centavos exatos. */
const cents = (reais: number): MoneyCents => parseMoneyCents(Math.round(reais * 100))
const signed = (reais: number): SignedMoneyCents => parseMoneyCents(Math.round(reais * 100), { allowNegative: true })

const ACQ_PC = { id: 'acq-pc-gamer-01', title: 'PC Gamer Ryzen 5 (compra Campinas)', date: '2026-01-18' }
const ACQ_GPU = { id: 'acq-lote-gpu-02', title: 'Lote de 4 GPUs usadas', date: '2026-02-05' }
const ACQ_AM4 = { id: 'acq-kit-am4-03', title: 'Kit AM4 de troca', date: '2026-03-22' }

interface UnitInput {
  readonly line: string
  readonly sale: string
  readonly item: string
  readonly title: string
  readonly category: string
  readonly date: string
  readonly revenue: number
  readonly cost: number | null
  readonly acq?: typeof ACQ_PC
  readonly channel?: OperationalSaleUnitRecord['salesChannel']
  readonly condition?: OperationalSaleUnitRecord['condition']
  readonly fee?: number
  readonly direct?: number
  readonly zeroCost?: boolean
}

function unit(input: UnitInput): OperationalSaleUnitRecord {
  const [year, month] = input.date.split('-').map(Number) as [number, number]
  const fee = input.fee ?? 0
  const direct = input.direct ?? 0
  const known = input.cost !== null
  const allocated = known ? cents(input.cost! - direct) : null
  const total = known ? cents(input.cost!) : null
  const netRevenue = signed(input.revenue - fee)
  return {
    saleId: input.sale,
    saleLineId: input.line,
    itemId: input.item,
    sku: `HW-${input.item.toUpperCase()}`,
    title: input.title,
    category: input.category,
    condition: input.condition ?? 'used',
    itemCycleNumber: 1,
    deliveryDate: input.date,
    competenceYear: year,
    competenceMonth: month,
    salesChannel: input.channel ?? 'direct_local',
    originAcquisitionId: input.acq?.id ?? null,
    originAcquisitionTitle: input.acq?.title ?? null,
    originAcquisitionCompetenceDate: input.acq?.date ?? null,
    originExchangeId: null,
    grossAmountCents: cents(input.revenue),
    discountAmountCents: cents(0),
    chargedAmountCents: cents(input.revenue),
    feeAmountCents: cents(fee),
    sellerFreightAmountCents: cents(0),
    netRevenueAmountCents: netRevenue,
    costState: known ? 'known' : 'unknown',
    costOrigin: !known ? 'unknown' : direct > 0 ? 'acquisition_plus_direct_costs' : 'acquisition_allocation',
    allocatedCostCents: allocated,
    directCostCents: cents(direct),
    totalCostCents: total,
    profitCents: known ? signed(input.revenue - fee - input.cost!) : null,
  }
}

const SALE_UNITS: readonly OperationalSaleUnitRecord[] = [
  // Jan/2026: fechado, mas sem evidência de cobertura declarada.
  unit({ line: 'l-jan-1', sale: 's-jan-1', item: 'ssd-01', title: 'SSD NVMe 500 GB', category: 'SSD', date: '2026-01-27', revenue: 260, cost: 150, acq: ACQ_PC }),
  // Mar/2026: lucro R$ 2.400,00 (empata com abril).
  unit({ line: 'l-mar-1', sale: 's-mar-1', item: 'gpu-3060', title: 'RTX 3060 12 GB', category: 'GPU', date: '2026-03-06', revenue: 1790, cost: 1190, acq: ACQ_GPU, channel: 'olx' }),
  unit({ line: 'l-mar-2', sale: 's-mar-2', item: 'pc-01', title: 'PC Gamer Ryzen 5 5600 + RX 6600', category: 'PC', date: '2026-03-14', revenue: 3690, cost: 2390, acq: ACQ_PC, direct: 50, channel: 'whatsapp' }),
  unit({ line: 'l-mar-3', sale: 's-mar-3', item: 'ram-16', title: 'Memória DDR4 16 GB (2 x 8)', category: 'Memória RAM', date: '2026-03-20', revenue: 260, cost: 160, acq: ACQ_PC }),
  unit({ line: 'l-mar-4', sale: 's-mar-4', item: 'ssd-1tb', title: 'SSD NVMe 1 TB', category: 'SSD', date: '2026-03-28', revenue: 680, cost: 280, acq: ACQ_GPU, condition: 'like_new' }),
  // Abr/2026: lucro R$ 2.400,00, incluindo um kit misto (duas aquisições na mesma venda).
  unit({ line: 'l-abr-1', sale: 's-abr-kit', item: 'cpu-5600', title: 'Ryzen 5 5600', category: 'CPU', date: '2026-04-09', revenue: 780, cost: 480, acq: ACQ_PC, channel: 'mercado_livre', fee: 60 }),
  unit({ line: 'l-abr-2', sale: 's-abr-kit', item: 'mb-b450', title: 'Placa-mãe B450M', category: 'Placa-mãe', date: '2026-04-09', revenue: 560, cost: 300, acq: ACQ_AM4, channel: 'mercado_livre', fee: 45 }),
  unit({ line: 'l-abr-3', sale: 's-abr-2', item: 'gpu-6600', title: 'RX 6600 8 GB', category: 'GPU', date: '2026-04-15', revenue: 1450, cost: 980, acq: ACQ_GPU }),
  unit({ line: 'l-abr-4', sale: 's-abr-3', item: 'gpu-3070', title: 'RTX 3070 8 GB', category: 'GPU', date: '2026-04-22', revenue: 2660, cost: 1490, acq: ACQ_GPU, channel: 'olx' }),
  unit({ line: 'l-abr-5', sale: 's-abr-4', item: 'psu-650', title: 'Fonte 650 W 80 Plus', category: 'Fonte', date: '2026-04-25', revenue: 525, cost: 220, acq: ACQ_PC, condition: 'new_sealed' }),
  // Mai/2026: prejuízo apurado (venda abaixo do custo com reparo).
  unit({ line: 'l-mai-1', sale: 's-mai-1', item: 'gpu-1660', title: 'GTX 1660 Super', category: 'GPU', date: '2026-05-08', revenue: 700, cost: 1150, acq: ACQ_GPU, direct: 100, channel: 'olx' }),
  unit({ line: 'l-mai-2', sale: 's-mai-2', item: 'ram-8', title: 'Memória DDR4 8 GB', category: 'Memória RAM', date: '2026-05-19', revenue: 150, cost: 50, acq: ACQ_PC }),
  // Jun/2026: sem registro de fechamento (pendente).
  unit({ line: 'l-jun-1', sale: 's-jun-1', item: 'nb-01', title: 'Notebook i5 8 GB', category: 'Notebook', date: '2026-06-11', revenue: 1900, cost: 1300, acq: ACQ_AM4, channel: 'whatsapp' }),
  unit({ line: 'l-jun-2', sale: 's-jun-2', item: 'mon-24', title: 'Monitor 24" Full HD', category: 'Monitor', date: '2026-06-24', revenue: 520, cost: 340, acq: ACQ_PC }),
  // Jul/2026: mês em andamento; uma unidade ainda sem custo apurado.
  unit({ line: 'l-jul-1', sale: 's-jul-1', item: 'gpu-4060', title: 'RTX 4060 Ti 8 GB', category: 'GPU', date: '2026-07-03', revenue: 2650, cost: 1550, acq: ACQ_GPU, channel: 'mercado_livre', fee: 190 }),
  unit({ line: 'l-jul-2', sale: 's-jul-2', item: 'cpu-12400', title: 'Core i5 12400F', category: 'CPU', date: '2026-07-07', revenue: 1100, cost: 600, acq: ACQ_AM4 }),
  unit({ line: 'l-jul-3', sale: 's-jul-3', item: 'sem-origem-1', title: 'Placa de captura (sem lote)', category: 'Outro componente', date: '2026-07-09', revenue: 300, cost: null }),
]

function closing(
  month: number,
  patch: Partial<ExplicitPeriodClosingState> = {},
  year = 2026,
): ExplicitPeriodClosingState {
  return {
    competenceYear: year,
    competenceMonth: month,
    source: 'operational',
    closingStatus: 'closed',
    declaredCoverage: 'complete',
    closedAt: `${year}-${String(month + 1).padStart(2, '0')}-03T12:00:00Z`,
    zeroActivityVerified: false,
    ...patch,
  }
}

const CASH: readonly OperationalCashEntryRecord[] = [
  { cashEntryId: 'c-01', effectiveDate: '2026-01-18', direction: 'outflow', origin: 'acquisition_supplier', amountCents: cents(3900), originAcquisitionId: ACQ_PC.id },
  { cashEntryId: 'c-02', effectiveDate: '2026-02-05', direction: 'outflow', origin: 'acquisition_supplier', amountCents: cents(4200), originAcquisitionId: ACQ_GPU.id },
  { cashEntryId: 'c-03', effectiveDate: '2026-02-26', direction: 'inflow', origin: 'reservation_receipt', amountCents: cents(500), originReservationId: 'res-pc-01' },
  { cashEntryId: 'c-04', effectiveDate: '2026-03-06', direction: 'inflow', origin: 'sale_receipt', amountCents: cents(1790), originSaleId: 's-mar-1', originAcquisitionId: ACQ_GPU.id },
  { cashEntryId: 'c-05', effectiveDate: '2026-03-22', direction: 'outflow', origin: 'acquisition_supplier', amountCents: cents(1150), originAcquisitionId: ACQ_AM4.id },
  { cashEntryId: 'c-06', effectiveDate: '2026-04-02', direction: 'inflow', origin: 'sale_receipt', amountCents: cents(3190), originSaleId: 's-mar-2', originAcquisitionId: ACQ_PC.id },
  { cashEntryId: 'c-07', effectiveDate: '2026-04-12', direction: 'inflow', origin: 'sale_receipt', amountCents: cents(1235), originSaleId: 's-abr-kit' },
  { cashEntryId: 'c-08', effectiveDate: '2026-04-15', direction: 'inflow', origin: 'sale_receipt', amountCents: cents(1450), originSaleId: 's-abr-2', originAcquisitionId: ACQ_GPU.id },
  { cashEntryId: 'c-09', effectiveDate: '2026-05-10', direction: 'inflow', origin: 'sale_receipt', amountCents: cents(700), originSaleId: 's-mai-1', originAcquisitionId: ACQ_GPU.id },
  { cashEntryId: 'c-10', effectiveDate: '2026-05-21', direction: 'outflow', origin: 'sale_refund', amountCents: cents(150), originSaleId: 's-mai-2', originAcquisitionId: ACQ_PC.id },
  { cashEntryId: 'c-11', effectiveDate: '2026-06-12', direction: 'inflow', origin: 'sale_receipt', amountCents: cents(1900), originSaleId: 's-jun-1', originAcquisitionId: ACQ_AM4.id },
  { cashEntryId: 'c-12', effectiveDate: '2026-07-04', direction: 'inflow', origin: 'sale_receipt', amountCents: cents(2460), originSaleId: 's-jul-1', originAcquisitionId: ACQ_GPU.id },
]

export const OPERATIONAL_DATASET: OperationalAnalyticsDataset = {
  companyId: FIXTURE_COMPANY_ID,
  businessDate: FIXTURE_BUSINESS_DATE,
  timezone: 'America/Sao_Paulo',
  saleUnits: SALE_UNITS,
  cashEntries: CASH,
  disposals: [
    {
      eventId: 'ev-desc-mai',
      itemId: 'item-desc-1',
      sku: 'HW-DESC-1',
      title: 'Placa-mãe com trilha rompida',
      category: 'Placa-mãe',
      condition: 'defective',
      cycleNumber: 1,
      originAcquisitionId: ACQ_GPU.id,
      disposalDate: '2026-05-27',
      competenceYear: 2026,
      competenceMonth: 5,
      costState: 'known',
      managerialLossCents: cents(120),
      cashImpactCents: 0,
      reason: 'irreparable_defect',
    },
  ],
  generalExpensesReference: [
    {
      obligationId: 'ob-aluguel-mar',
      competenceDate: '2026-03-05',
      competenceYear: 2026,
      competenceMonth: 3,
      amountCents: cents(600),
      description: 'Aluguel da sala',
    },
  ],
  periodClosings: [
    closing(1, { declaredCoverage: 'missing' }),
    closing(2, { zeroActivityVerified: true }),
    closing(3),
    closing(4),
    closing(5),
    closing(7, { closingStatus: 'open_partial', declaredCoverage: 'partial', closedAt: null }),
  ],
}

function legacySale(
  id: string,
  row: number,
  month: number,
  name: string,
  cost: number | null,
  revenue: number,
  extra: Partial<LegacyMonthlySaleRecord> = {},
): LegacyMonthlySaleRecord {
  return {
    legacyRecordId: id,
    batchId: 'lote-historico-2025',
    canonicalOriginKey: `${FIXTURE_COMPANY_ID}::${SHA}::s0::r${row}`,
    fileName: 'vendas-2025.xlsx',
    sheetName: `Mês ${month}`,
    sheetIndex: 0,
    rowNumber: row,
    contentSha256: SHA,
    productName: name,
    normalizedProductName: name.toLowerCase(),
    competence: { precision: 'month_only', businessDate: null, competenceYear: 2025, competenceMonth: month },
    quantity: 1,
    unitCostCents: cost === null ? null : cents(cost),
    unitSalePriceCents: cents(revenue),
    totalCostCents: cost === null ? null : cents(cost),
    totalRevenueCents: cents(revenue),
    unitCostZeroConfirmed: false,
    unitSalePriceZeroConfirmed: false,
    ...extra,
  }
}

function legacyClosing(month: number, patch: Partial<ExplicitPeriodClosingState> = {}): ExplicitPeriodClosingState {
  return { ...closing(month, patch, 2025), source: 'legacy' }
}

export const LEGACY_DATASET: LegacyAnalyticsDataset = {
  companyId: FIXTURE_COMPANY_ID,
  businessDate: FIXTURE_BUSINESS_DATE,
  timezone: 'America/Sao_Paulo',
  sales: [
    legacySale('lg-07-1', 2, 7, 'RTX 2060 6 GB', 900, 1450),
    legacySale('lg-07-2', 3, 7, 'Ryzen 5 3600', 520, 880),
    legacySale('lg-08-1', 5, 8, 'Notebook Dell i5', 1700, 2650),
    legacySale('lg-08-2', 6, 8, 'SSD 480 GB', 120, 250),
    // Custo desconhecido (célula vazia na planilha) e custo zero confirmado ficam distintos.
    legacySale('lg-09-1', 8, 9, 'Fonte 500 W', null, 280),
    legacySale('lg-09-2', 9, 9, 'Memória DDR3 8 GB', 140, 260),
    legacySale('lg-10-1', 11, 10, 'Brinde de kit (custo zero confirmado)', 0, 150, { unitCostZeroConfirmed: true }),
    legacySale('lg-11-1', 13, 11, 'GTX 1070 8 GB', 1100, 900),
    legacySale('lg-12-1', 15, 12, 'Monitor 22"', 380, 640),
  ],
  expenses: [
    {
      legacyExpenseId: 'lx-09-1',
      batchId: 'lote-historico-2025',
      canonicalOriginKey: `${FIXTURE_COMPANY_ID}::${SHA}::s0::r40`,
      label: 'Embalagens e fretes do mês',
      competence: { precision: 'month_only', businessDate: null, competenceYear: 2025, competenceMonth: 9 },
      resolvedAmountCents: cents(185),
      zeroConfirmed: false,
      cashImpactStatus: 'not_paid_not_cash',
    },
  ],
  periodClosings: [
    legacyClosing(7),
    legacyClosing(8),
    legacyClosing(9, { declaredCoverage: 'partial', closingStatus: 'open_partial', closedAt: null }),
    legacyClosing(10),
    legacyClosing(11),
  ],
}

/** Serviço fictício que aplica o domínio puro da BI-01 às fixtures, inclusive os filtros e as rejeições tipadas. */
export function createFixtureAnalyticsService(): AnalyticsService & {
  readonly calls: MonthlyAnalyticsQuery[]
} {
  const calls: MonthlyAnalyticsQuery[] = []
  return {
    calls,
    async queryMonthlyMetrics(companyId, query): Promise<AnalyticsResult<MonthlyAnalyticsResponse>> {
      calls.push(query)
      if (companyId !== FIXTURE_COMPANY_ID) return { ok: false, code: 'forbidden', message: 'Empresa fora do escopo.' }
      const validation = validateMonthlyAnalyticsQuery(query)
      if (!validation.ok) {
        return {
          ok: false,
          code: validation.code === 'unsupported_filter_for_source' ? 'unsupported_filter_for_source' : 'validation',
          message: validation.error,
        }
      }
      if (query.source === 'operational') return { ok: true, data: buildOperationalMonthlyAnalytics(OPERATIONAL_DATASET, query) }
      if (query.source === 'legacy') return { ok: true, data: buildLegacyMonthlyAnalytics(LEGACY_DATASET, query) }
      return {
        ok: true,
        data: buildReconciledAnalyticsUnavailable({
          companyId,
          businessDate: FIXTURE_BUSINESS_DATE,
          timezone: 'America/Sao_Paulo',
          query,
          operationalSaleUnits: OPERATIONAL_DATASET.saleUnits,
          legacySales: LEGACY_DATASET.sales,
        }),
      }
    },
  }
}

export const FIXTURE_OPERATIONAL_QUERY: MonthlyAnalyticsQuery = {
  source: 'operational',
  startMonth: '2025-12',
  endMonth: '2026-07',
  acquisitionId: null,
  category: null,
  condition: 'all',
  salesChannel: 'all',
  includeCashSeries: true,
  includeAcquisitionRollups: true,
  includeUnitOrigins: true,
}
