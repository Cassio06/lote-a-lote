/**
 * Dados sintéticos e serviço em memória da BI-03, só para testes e pré-visualização. Os fatos passam
 * pelo domínio real (`buildBi03AcquisitionPerformance`): nenhum número do relatório é escrito à mão.
 * Não exportar pelo índice.
 */
import {
  buildBi03AcquisitionPerformance,
  type AnalyticsResult,
  type Bi03AcquisitionRecord,
  type Bi03AnalyticsService,
  type Bi03Dataset,
  type Bi03ItemRecord,
  type Bi03ObligationRecord,
  type Bi03PerformanceReport,
  type Bi03Query,
  type OperationalCashEntryRecord,
  type OperationalSaleAdjustmentRecord,
  type OperationalSaleUnitRecord,
} from '../../../analytics'
import { parseMoneyCents, type MoneyCents } from '../../../domain/contracts'
import type { CashEntryDirection, CashEntryOrigin } from '../../../domain/finance'

export const FIXTURE_COMPANY_ID = '11111111-1111-4111-8111-111111111111'
export const FIXTURE_OTHER_COMPANY_ID = '22222222-2222-4222-8222-222222222222'
export const FIXTURE_USER_ID = '33333333-3333-4333-8333-333333333333'
export const FIXTURE_BUSINESS_DATE = '2026-06-30'

const c = (value: number): MoneyCents => parseMoneyCents(value)
const signed = (value: number) => parseMoneyCents(value, { allowNegative: true })

function acquisition(
  id: string,
  title: string,
  contracted: number,
  competenceDate = '2026-01-05',
  over: Partial<Bi03AcquisitionRecord> = {},
): Bi03AcquisitionRecord {
  return {
    acquisitionId: id,
    title,
    acquisitionType: 'lot',
    competenceDate,
    contractedAmountCents: c(contracted),
    ...over,
  }
}

function obligation(acquisitionId: string, amount: number, payments: readonly (readonly [string, number])[]): Bi03ObligationRecord {
  const paid = payments.reduce((sum, [, value]) => sum + value, 0)
  return {
    obligationId: `obl-${acquisitionId}`,
    originAcquisitionId: acquisitionId,
    origin: 'acquisition_supplier',
    originalAmountCents: c(amount),
    status: paid >= amount ? 'paid' : paid > 0 ? 'partially_paid' : 'open',
    dueDate: '2026-01-05',
    settlements: payments.map(([date, value], index) => ({
      settlementId: `set-${acquisitionId}-${index}`,
      cashEntryId: `cash-${acquisitionId}-pg${index}`,
      settlementDate: date,
      amountCents: c(value),
    })),
  }
}

function principalCash(records: readonly Bi03ObligationRecord[]): OperationalCashEntryRecord[] {
  return records.flatMap((record) =>
    record.settlements.map((settlement) => ({
      cashEntryId: settlement.cashEntryId,
      effectiveDate: settlement.settlementDate,
      direction: 'outflow' as const,
      origin: 'acquisition_supplier' as const,
      amountCents: settlement.amountCents,
      originAcquisitionId: record.originAcquisitionId,
      obligationId: record.obligationId,
    })),
  )
}

function item(id: string, acquisitionId: string, cost: number | null, over: Partial<Bi03ItemRecord> = {}): Bi03ItemRecord {
  return {
    itemId: id,
    title: `Unidade ${id}`,
    originAcquisitionId: acquisitionId,
    originExchangeId: null,
    operationalStatus: 'sold',
    costBasis: cost === null ? 'unknown' : cost === 0 ? 'confirmed_zero' : 'known_positive',
    carriedCostCents: cost === null ? null : c(cost),
    exitDate: '2026-02-10',
    estimatedExitValueCents: null,
    estimateBasis: null,
    ...over,
  }
}

function inStock(estimate: number | null): Partial<Bi03ItemRecord> {
  return {
    operationalStatus: 'available',
    exitDate: null,
    estimatedExitValueCents: estimate === null ? null : c(estimate),
    estimateBasis: estimate === null ? null : 'listed_price',
  }
}

function sold(
  saleId: string,
  itemId: string,
  acquisitionId: string,
  date: string,
  revenue: number,
  cost: number | null,
): OperationalSaleUnitRecord {
  return {
    saleId,
    saleLineId: `linha-${itemId}`,
    itemId,
    sku: `SKU-${itemId}`,
    title: `Unidade ${itemId}`,
    category: 'GPU',
    condition: 'used',
    itemCycleNumber: 1,
    deliveryDate: date,
    competenceYear: Number(date.slice(0, 4)),
    competenceMonth: Number(date.slice(5, 7)),
    salesChannel: 'direct_local',
    originAcquisitionId: acquisitionId,
    originAcquisitionTitle: null,
    originAcquisitionCompetenceDate: '2026-01-05',
    originExchangeId: null,
    grossAmountCents: c(revenue),
    discountAmountCents: c(0),
    chargedAmountCents: c(revenue),
    feeAmountCents: c(0),
    sellerFreightAmountCents: c(0),
    netRevenueAmountCents: signed(revenue),
    costState: cost === null ? 'unknown' : 'known',
    costOrigin: cost === null ? 'unknown' : 'acquisition_allocation',
    allocatedCostCents: cost === null ? null : c(cost),
    directCostCents: c(0),
    totalCostCents: cost === null ? null : c(cost),
    profitCents: cost === null ? null : signed(revenue - cost),
  }
}

function cash(
  id: string,
  date: string,
  origin: CashEntryOrigin,
  amount: number,
  link: Partial<OperationalCashEntryRecord> = {},
  direction: CashEntryDirection = origin === 'sale_refund' ? 'outflow' : 'inflow',
): OperationalCashEntryRecord {
  return { cashEntryId: id, effectiveDate: date, direction, origin, amountCents: c(amount), ...link }
}

/** Identificadores das aquisições sintéticas, um cenário de negócio por lote. */
export const LOTS = {
  trade: 'lote-troca',
  quick: 'lote-pc',
  installment: 'lote-parcelado',
  term: 'lote-prazo',
  pending: 'lote-sem-custo',
  returned: 'lote-devolvido',
  mixedA: 'lote-misto-a',
  mixedB: 'lote-misto-b',
} as const

export function createFixtureDataset(overrides: Partial<Bi03Dataset> = {}): Bi03Dataset {
  const obligations = [
    obligation(LOTS.trade, 150_000, [['2026-01-05', 150_000]]),
    obligation(LOTS.quick, 100_000, [['2026-01-05', 100_000]]),
    obligation(LOTS.installment, 100_000, [
      ['2026-01-05', 50_000],
      ['2026-03-01', 50_000],
    ]),
    obligation(LOTS.term, 100_000, [['2026-01-05', 100_000]]),
    obligation(LOTS.pending, 90_000, [['2026-01-05', 90_000]]),
    obligation(LOTS.returned, 100_000, [['2026-01-05', 100_000]]),
    obligation(LOTS.mixedA, 40_000, [['2026-01-05', 40_000]]),
    obligation(LOTS.mixedB, 30_000, [['2026-01-05', 30_000]]),
  ]
  const returnAdjustment: OperationalSaleAdjustmentRecord = {
    adjustmentId: 'ajuste-devolucao',
    saleId: 'venda-devolvida',
    adjustmentKind: 'physical_return',
    effectiveDate: '2026-02-20',
    competenceYear: 2026,
    competenceMonth: 2,
    revenueAdjustmentCents: c(40_000),
    cancelledReceivableCents: c(0),
    costCompleteness: 'complete',
    reintegratedCostCents: c(30_000),
    profitImpactCents: signed(-10_000),
    reason: 'Devolução sintética de uma peça',
    lines: [
      {
        saleLineId: 'linha-dev-2',
        itemId: 'dev-2',
        originAcquisitionId: LOTS.returned,
        physicalReturn: true,
        revenueAdjustmentCents: c(40_000),
        reintegratedCostCents: c(30_000),
        profitImpactCents: signed(-10_000),
      },
    ],
  }
  return {
    readCompleteness: 'complete',
    companyId: FIXTURE_COMPANY_ID,
    businessDate: FIXTURE_BUSINESS_DATE,
    timezone: 'America/Sao_Paulo',
    operational: {
      companyId: FIXTURE_COMPANY_ID,
      businessDate: FIXTURE_BUSINESS_DATE,
      timezone: 'America/Sao_Paulo',
      saleUnits: [
        sold('venda-gpu-b', 'gpu-b', LOTS.trade, '2026-03-15', 170_000, 85_000),
        sold('venda-fonte-b', 'fonte-b', LOTS.trade, '2026-04-20', 22_500, 10_000),
        sold('venda-pc', 'pc-1', LOTS.quick, '2026-02-01', 180_000, 100_000),
        sold('venda-parcela', 'par-1', LOTS.installment, '2026-02-01', 70_000, 50_000),
        sold('venda-prazo', 'prazo-1', LOTS.term, '2026-02-15', 200_000, 100_000),
        sold('venda-zero', 'zero-1', LOTS.pending, '2026-02-12', 20_000, 0),
        sold('venda-devolvida', 'dev-1', LOTS.returned, '2026-02-01', 80_000, 70_000),
        sold('venda-devolvida', 'dev-2', LOTS.returned, '2026-02-01', 40_000, 30_000),
        sold('venda-kit', 'misto-1', LOTS.mixedA, '2026-03-10', 60_000, 40_000),
        sold('venda-kit', 'misto-2', LOTS.mixedB, '2026-03-10', 30_000, 30_000),
      ],
      adjustments: [returnAdjustment],
      disposals: [],
      cashEntries: [
        ...principalCash(obligations),
        cash('cx-volta', '2026-02-10', 'exchange_boot_receipt', 55_000, { originExchangeId: 'troca-1' }),
        cash('cx-gpu-b', '2026-03-15', 'sale_receipt', 170_000, { originSaleId: 'venda-gpu-b' }),
        cash('cx-fonte-b', '2026-04-20', 'sale_receipt', 22_500, { originSaleId: 'venda-fonte-b' }),
        cash('cx-pc', '2026-02-01', 'sale_receipt', 180_000, { originSaleId: 'venda-pc' }),
        cash('cx-parcela', '2026-02-01', 'sale_receipt', 70_000, { originSaleId: 'venda-parcela' }),
        cash('cx-prazo', '2026-02-15', 'sale_receipt', 60_000, { originSaleId: 'venda-prazo' }),
        cash('cx-zero', '2026-02-12', 'sale_receipt', 20_000, { originSaleId: 'venda-zero' }),
        cash('cx-sinal', '2026-05-02', 'reservation_receipt', 10_000, { originReservationId: 'reserva-1' }),
        cash('cx-devolvida', '2026-02-01', 'sale_receipt', 120_000, { originSaleId: 'venda-devolvida' }),
        cash('cx-estorno', '2026-02-20', 'sale_refund', 40_000, { originSaleId: 'venda-devolvida' }),
        cash('cx-kit', '2026-03-10', 'sale_receipt', 90_000, { originSaleId: 'venda-kit' }),
      ],
    },
    acquisitions: [
      acquisition(LOTS.trade, 'Kit com troca', 150_000, '2026-01-05', { acquisitionType: 'kit', counterpartyName: 'Fornecedor sintético' }),
      acquisition(LOTS.quick, 'PC de giro rápido', 100_000, '2026-01-05', { acquisitionType: 'pc' }),
      acquisition(LOTS.installment, 'Lote parcelado', 100_000),
      acquisition(LOTS.term, 'Lote vendido a prazo', 100_000),
      acquisition(LOTS.pending, 'Lote com custo pendente', 90_000),
      acquisition(LOTS.returned, 'Lote com devolução', 100_000),
      acquisition(LOTS.mixedA, 'Kit misto A', 40_000, '2026-01-05', { acquisitionType: 'kit' }),
      acquisition(LOTS.mixedB, 'Peça mista B', 30_000, '2026-01-05', { acquisitionType: 'single_item' }),
    ],
    obligations,
    items: [
      item('gpu-a', LOTS.trade, 100_000, { operationalStatus: 'traded' }),
      item('fonte-a', LOTS.trade, 50_000, { operationalStatus: 'traded' }),
      item('gpu-b', LOTS.trade, 85_000, { originExchangeId: 'troca-1', exitDate: '2026-03-15' }),
      item('fonte-b', LOTS.trade, 10_000, { originExchangeId: 'troca-1', exitDate: '2026-04-20' }),
      item('pc-1', LOTS.quick, 100_000, { exitDate: '2026-02-01' }),
      item('par-1', LOTS.installment, 50_000, { exitDate: '2026-02-01' }),
      item('par-2', LOTS.installment, 50_000, inStock(65_000)),
      item('prazo-1', LOTS.term, 100_000, { exitDate: '2026-02-15' }),
      item('zero-1', LOTS.pending, 0, { exitDate: '2026-02-12' }),
      item('zero-2', LOTS.pending, 0, inStock(15_000)),
      item('pend-1', LOTS.pending, null, inStock(null)),
      item('dev-1', LOTS.returned, 70_000, { exitDate: '2026-02-01' }),
      item('dev-2', LOTS.returned, 30_000, { ...inStock(45_000), operationalStatus: 'returned_for_inspection' }),
      item('misto-1', LOTS.mixedA, 40_000, { exitDate: '2026-03-10' }),
      item('misto-2', LOTS.mixedB, 30_000, { exitDate: '2026-03-10' }),
    ],
    exchanges: [
      {
        exchangeId: 'troca-1',
        exchangeDate: '2026-02-10',
        originAcquisitionId: LOTS.trade,
        deliveredItemIds: ['gpu-a', 'fonte-a'],
        receivedItemIds: ['gpu-b', 'fonte-b'],
      },
    ],
    reservations: [{ reservationId: 'reserva-1', status: 'open', itemIds: ['zero-2'] }],
    receivables: [{ receivableId: 'receber-1', saleId: 'venda-prazo', openAmountCents: c(140_000), dueDate: '2026-07-15' }],
    ...overrides,
  }
}

export interface FixtureBi03Service extends Bi03AnalyticsService {
  readonly calls: { readonly companyId: string; readonly query: Bi03Query }[]
}

export function createFixtureReport(overrides: Partial<Bi03Dataset> = {}, query?: Bi03Query): Bi03PerformanceReport {
  return buildBi03AcquisitionPerformance(createFixtureDataset(overrides), query)
}

/** `respond` substitui uma resposta específica (erro, atraso); `undefined` segue com o domínio. */
export function createFixtureBi03Service(
  overrides: Partial<Bi03Dataset> = {},
  respond?: (call: number) => Promise<AnalyticsResult<Bi03PerformanceReport>> | undefined,
): FixtureBi03Service {
  const calls: { companyId: string; query: Bi03Query }[] = []
  return {
    calls,
    queryPerformance(companyId, query = {}) {
      calls.push({ companyId, query })
      const custom = respond?.(calls.length)
      if (custom) return custom
      return Promise.resolve({ ok: true, data: createFixtureReport(overrides, query) })
    },
  }
}
