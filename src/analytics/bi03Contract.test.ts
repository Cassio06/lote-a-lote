import { describe, expect, it } from 'vitest'
import { parseMoneyCents, type MoneyCents } from '../domain/contracts'
import {
  allocateExchangeAmountDeterministically,
  evaluateExchangeChainResaleReconciliation,
} from '../domain/exchanges'
import type { CashEntryDirection, CashEntryOrigin } from '../domain/finance'
import type { SignedMoneyCents } from '../domain/sales'
import {
  BI03_CONTRACT_VERSION,
  assessBi03Consideration,
  buildBi03AcquisitionPerformance,
  buildBi03Projection,
  classifyBi03CashEntries,
  evaluateBi03CapitalTimeline,
  type Bi03AcquisitionRecord,
  type Bi03Consideration,
  type Bi03Dataset,
  type Bi03ExchangeRecord,
  type Bi03ItemRecord,
  type Bi03LotPerformance,
  type Bi03ObligationRecord,
  type Bi03PerformanceReport,
  type Bi03ProvenCashAttribution,
  type Bi03RankingMetric,
  type Bi03ReceivableRecord,
  type Bi03ReservationRecord,
  type OperationalCashEntryRecord,
  type OperationalDisposalRecord,
  type OperationalSaleAdjustmentRecord,
  type OperationalSaleUnitRecord,
} from './index'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER_COMPANY = '22222222-2222-4222-8222-222222222222'
const ACQUISITION_DATE = '2026-01-05'
const METRICS: readonly Bi03RankingMetric[] = ['realizedProfit', 'knownRoi', 'recoveryDays', 'closureDays']

function c(value: number): MoneyCents {
  return parseMoneyCents(value)
}

function signed(value: number): SignedMoneyCents {
  return parseMoneyCents(value, { allowNegative: true })
}

// -----------------------------------------------------------------------------
// Fábricas sintéticas
// -----------------------------------------------------------------------------

function acquisition(id: string, over: Partial<Bi03AcquisitionRecord> = {}): Bi03AcquisitionRecord {
  return {
    acquisitionId: id,
    title: `Lote ${id}`,
    acquisitionType: 'lot',
    competenceDate: ACQUISITION_DATE,
    contractedAmountCents: c(100_000),
    ...over,
  }
}

function principal(
  acquisitionId: string,
  amount: number,
  paid: readonly { readonly date: string; readonly amount: number }[],
  over: Partial<Bi03ObligationRecord> & { readonly id?: string } = {},
): Bi03ObligationRecord {
  const { id: overrideId, ...rest } = over
  const id = overrideId ?? `obl-${acquisitionId}`
  return {
    obligationId: id,
    originAcquisitionId: acquisitionId,
    origin: 'acquisition_supplier',
    originalAmountCents: c(amount),
    status: 'paid',
    dueDate: ACQUISITION_DATE,
    settlements: paid.map((payment, index) => ({
      settlementId: `set-${id}-${index}`,
      cashEntryId: `cash-${id}-${index}`,
      settlementDate: payment.date,
      amountCents: c(payment.amount),
    })),
    ...rest,
  }
}

function item(id: string, acquisitionId: string, over: Partial<Bi03ItemRecord> = {}): Bi03ItemRecord {
  return {
    itemId: id,
    title: `Peça ${id}`,
    originAcquisitionId: acquisitionId,
    originExchangeId: null,
    operationalStatus: 'sold',
    costBasis: 'known_positive',
    carriedCostCents: c(100_000),
    exitDate: '2026-02-10',
    estimatedExitValueCents: null,
    estimateBasis: null,
    ...over,
  }
}

interface UnitOptions {
  readonly line: string
  readonly item: string
  readonly sale: string
  readonly acquisition: string
  readonly date: string
  readonly revenue: number
  /** `null` = custo pendente; `0` = custo zero confirmado. */
  readonly cost: number | null
  readonly exchange?: string | null
}

function unit(o: UnitOptions): OperationalSaleUnitRecord {
  const known = o.cost !== null
  return {
    saleId: o.sale,
    saleLineId: o.line,
    itemId: o.item,
    sku: `SKU-${o.item}`,
    title: `Peça ${o.item}`,
    category: 'GPU',
    condition: 'used',
    itemCycleNumber: 1,
    deliveryDate: o.date,
    competenceYear: Number(o.date.slice(0, 4)),
    competenceMonth: Number(o.date.slice(5, 7)),
    salesChannel: 'direct_local',
    originAcquisitionId: o.acquisition,
    originAcquisitionTitle: `Lote ${o.acquisition}`,
    originAcquisitionCompetenceDate: ACQUISITION_DATE,
    originExchangeId: o.exchange ?? null,
    grossAmountCents: c(o.revenue),
    discountAmountCents: c(0),
    chargedAmountCents: c(o.revenue),
    feeAmountCents: c(0),
    sellerFreightAmountCents: c(0),
    netRevenueAmountCents: signed(o.revenue),
    costState: known ? 'known' : 'unknown',
    costOrigin: known ? (o.exchange ? 'exchange_carried_cost' : 'acquisition_allocation') : 'unknown',
    allocatedCostCents: o.cost === null ? null : c(o.cost),
    directCostCents: c(0),
    totalCostCents: o.cost === null ? null : c(o.cost),
    profitCents: o.cost === null ? null : signed(o.revenue - o.cost),
  }
}

interface CashOptions {
  readonly id: string
  readonly date: string
  readonly origin: CashEntryOrigin
  readonly amount: number
  readonly direction?: CashEntryDirection
  readonly sale?: string
  readonly reservation?: string
  readonly exchange?: string
  readonly acquisition?: string
  readonly itemId?: string
}

const INFLOW_ORIGINS: ReadonlySet<CashEntryOrigin> = new Set<CashEntryOrigin>([
  'sale_receipt',
  'sale_charge_recovery',
  'exchange_boot_receipt',
  'reservation_receipt',
])

function cash(o: CashOptions): OperationalCashEntryRecord {
  return {
    cashEntryId: o.id,
    effectiveDate: o.date,
    direction: o.direction ?? (INFLOW_ORIGINS.has(o.origin) ? 'inflow' : 'outflow'),
    origin: o.origin,
    amountCents: c(o.amount),
    ...(o.sale ? { originSaleId: o.sale } : {}),
    ...(o.reservation ? { originReservationId: o.reservation } : {}),
    ...(o.exchange ? { originExchangeId: o.exchange } : {}),
    ...(o.acquisition ? { originAcquisitionId: o.acquisition } : {}),
    ...(o.itemId ? { originItemId: o.itemId } : {}),
  }
}

interface Parts {
  acquisitions: Bi03AcquisitionRecord[]
  obligations: Bi03ObligationRecord[]
  items: Bi03ItemRecord[]
  units: OperationalSaleUnitRecord[]
  adjustments: OperationalSaleAdjustmentRecord[]
  disposals: OperationalDisposalRecord[]
  cash: OperationalCashEntryRecord[]
  exchanges: Bi03ExchangeRecord[]
  reservations: Bi03ReservationRecord[]
  receivables: Bi03ReceivableRecord[]
  proven: Bi03ProvenCashAttribution[]
}

function emptyParts(): Parts {
  return {
    acquisitions: [],
    obligations: [],
    items: [],
    units: [],
    adjustments: [],
    disposals: [],
    cash: [],
    exchanges: [],
    reservations: [],
    receivables: [],
    proven: [],
  }
}

function dataset(parts: Partial<Parts>, businessDate = '2026-06-30'): Bi03Dataset {
  const all = { ...emptyParts(), ...parts }
  return {
    readCompleteness: 'complete',
    companyId: COMPANY,
    businessDate,
    timezone: 'America/Sao_Paulo',
    operational: {
      companyId: COMPANY,
      businessDate,
      timezone: 'America/Sao_Paulo',
      saleUnits: all.units,
      adjustments: all.adjustments,
      disposals: all.disposals,
      cashEntries: all.cash,
    },
    acquisitions: all.acquisitions,
    obligations: all.obligations,
    items: all.items,
    exchanges: all.exchanges,
    reservations: all.reservations,
    receivables: all.receivables,
    provenCashAttributions: all.proven,
  }
}

function merge(...groups: readonly Partial<Parts>[]): Parts {
  const out = emptyParts()
  for (const group of groups) {
    out.acquisitions.push(...(group.acquisitions ?? []))
    out.obligations.push(...(group.obligations ?? []))
    out.items.push(...(group.items ?? []))
    out.units.push(...(group.units ?? []))
    out.adjustments.push(...(group.adjustments ?? []))
    out.disposals.push(...(group.disposals ?? []))
    out.cash.push(...(group.cash ?? []))
    out.exchanges.push(...(group.exchanges ?? []))
    out.reservations.push(...(group.reservations ?? []))
    out.receivables.push(...(group.receivables ?? []))
    out.proven.push(...(group.proven ?? []))
  }
  return out
}

interface SimpleLotOptions {
  readonly contracted?: number | null
  readonly cost: number | null
  readonly revenue: number
  readonly saleDate: string
  readonly paid?: boolean
  readonly sold?: boolean
  readonly estimate?: number
  readonly consideration?: Bi03Consideration
}

/** Lote de uma peça: compra paga em 05/01, uma venda e o recebimento na mesma data. */
function simpleLot(id: string, o: SimpleLotOptions): Partial<Parts> {
  const contracted = o.contracted === undefined ? 100_000 : o.contracted
  const sold = o.sold !== false
  const itemId = `${id}-i1`
  const saleId = `sale-${id}`
  return {
    acquisitions: [
      acquisition(id, {
        contractedAmountCents: contracted === null ? null : c(contracted),
        ...(o.consideration ? { consideration: o.consideration } : {}),
      }),
    ],
    obligations:
      contracted !== null && contracted > 0
        ? [principal(id, contracted, o.paid === false ? [] : [{ date: ACQUISITION_DATE, amount: contracted }])]
        : [],
    items: [
      item(itemId, id, {
        operationalStatus: sold ? 'sold' : 'available',
        exitDate: sold ? o.saleDate : null,
        costBasis: o.cost === null ? 'unknown' : o.cost === 0 ? 'confirmed_zero' : 'known_positive',
        carriedCostCents: o.cost === null ? null : c(o.cost),
        estimatedExitValueCents: o.estimate === undefined ? null : c(o.estimate),
        estimateBasis: o.estimate === undefined ? null : 'liquidation_estimate',
      }),
    ],
    units: sold
      ? [unit({ line: `line-${id}`, item: itemId, sale: saleId, acquisition: id, date: o.saleDate, revenue: o.revenue, cost: o.cost })]
      : [],
    cash: sold
      ? [cash({ id: `cash-${id}-r`, date: o.saleDate, origin: 'sale_receipt', amount: o.revenue, sale: saleId })]
      : [],
  }
}

function lotOf(report: Bi03PerformanceReport, id: string): Bi03LotPerformance {
  const lot = report.lots.find((candidate) => candidate.acquisitionId === id)
  if (!lot) throw new Error(`Lote ausente: ${id}`)
  return lot
}

function serialize(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v))
}

function available<T>(metric: { readonly status: string; readonly value?: T | null }): T {
  if (metric.status !== 'available') throw new Error(`Métrica não disponível: ${serialize(metric)}`)
  return metric.value as T
}

function monthProfit(lot: Bi03LotPerformance): Record<string, bigint> {
  const out: Record<string, bigint> = {}
  for (const month of lot.realized.byCompetenceMonth) {
    out[month.competenceKey] = available<bigint>(month.realizedProfit)
  }
  return out
}

// -----------------------------------------------------------------------------
// CA-09: a volta entra uma vez em caixa e cada revenda reconhece o lucro no seu mês
// -----------------------------------------------------------------------------

describe('BI-03 · CA-09 · cadeia de troca com volta e duas revendas', () => {
  const origin = allocateExchangeAmountDeterministically(c(150_000), [160_000, 20_000])
  const boot = allocateExchangeAmountDeterministically(c(55_000), [160_000, 20_000])
  const reconciliation = evaluateExchangeChainResaleReconciliation({
    bootEffectiveDate: '2026-02-10',
    bootCashEntryId: 'cash-boot',
    units: [
      {
        unitLabel: 'GPU B',
        allocatedOriginCostCents: origin[0]!,
        allocatedBootReceivedCents: boot[0]!,
        resaleNetRevenueCents: signed(170_000),
        resaleDeliveryDate: '2026-03-15',
        resaleCashReceipts: [{ cashEntryId: 'cash-s1', saleId: 'S1', amountCents: c(170_000), effectiveDate: '2026-03-15' }],
      },
      {
        unitLabel: 'Fonte B',
        allocatedOriginCostCents: origin[1]!,
        allocatedBootReceivedCents: boot[1]!,
        resaleNetRevenueCents: signed(22_500),
        resaleDeliveryDate: '2026-04-20',
        resaleCashReceipts: [{ cashEntryId: 'cash-s2', saleId: 'S2', amountCents: c(22_500), effectiveDate: '2026-04-20' }],
      },
    ],
  })
  const gpuCost = reconciliation.units[0]!.carriedCostBasisCents
  const fonteCost = reconciliation.units[1]!.carriedCostBasisCents

  function chain(fonteSold: boolean): Partial<Parts> {
    const fonteUnit = unit({ line: 'l2', item: 'fonteB', sale: 'S2', acquisition: 'A', date: '2026-04-20', revenue: 22_500, cost: fonteCost, exchange: 'x1' })
    return {
      acquisitions: [acquisition('A', { contractedAmountCents: c(150_000), acquisitionType: 'kit' })],
      obligations: [principal('A', 150_000, [{ date: ACQUISITION_DATE, amount: 150_000 }])],
      exchanges: [
        {
          exchangeId: 'x1',
          exchangeDate: '2026-02-10',
          originAcquisitionId: 'A',
          deliveredItemIds: ['gpuA', 'fonteA'],
          receivedItemIds: ['gpuB', 'fonteB'],
        },
      ],
      items: [
        item('gpuA', 'A', { operationalStatus: 'traded', exitDate: '2026-02-10', carriedCostCents: c(100_000) }),
        item('fonteA', 'A', { operationalStatus: 'traded', exitDate: '2026-02-10', carriedCostCents: c(50_000) }),
        item('gpuB', 'A', { originExchangeId: 'x1', exitDate: '2026-03-15', carriedCostCents: gpuCost }),
        item('fonteB', 'A', {
          originExchangeId: 'x1',
          operationalStatus: fonteSold ? 'sold' : 'available',
          exitDate: fonteSold ? '2026-04-20' : null,
          carriedCostCents: fonteCost,
          estimatedExitValueCents: fonteSold ? null : c(22_500),
          estimateBasis: fonteSold ? null : 'liquidation_estimate',
        }),
      ],
      units: [
        unit({ line: 'l1', item: 'gpuB', sale: 'S1', acquisition: 'A', date: '2026-03-15', revenue: 170_000, cost: gpuCost, exchange: 'x1' }),
        ...(fonteSold ? [fonteUnit] : []),
      ],
      cash: [
        cash({ id: 'cash-boot', date: '2026-02-10', origin: 'exchange_boot_receipt', amount: 55_000, exchange: 'x1' }),
        // A mesma linha da volta chega duas vezes pelo mesmo identificador: entra uma única vez.
        cash({ id: 'cash-boot', date: '2026-02-10', origin: 'exchange_boot_receipt', amount: 55_000, exchange: 'x1' }),
        cash({ id: 'cash-s1', date: '2026-03-15', origin: 'sale_receipt', amount: 170_000, sale: 'S1' }),
        ...(fonteSold ? [cash({ id: 'cash-s2', date: '2026-04-20', origin: 'sale_receipt', amount: 22_500, sale: 'S2' })] : []),
      ],
    }
  }

  it('o domínio de trocas já fecha R$ 855,56 e R$ 119,44 nos meses das revendas (base reaproveitada)', () => {
    expect(reconciliation.units.map((u) => u.profitRecognizedOnResaleCents)).toEqual([85_556, 11_944])
    expect(reconciliation.accumulatedRealizedProfitCents).toBe(97_500n)
    expect(reconciliation.totalCashCollectedCents).toBe(247_500n)
  })

  it('antes da última revenda: caixa validado R$ 2.250,00, fonte em estoque e projeção separada', () => {
    const report = buildBi03AcquisitionPerformance(dataset(chain(false), '2026-04-10'))
    const lot = lotOf(report, 'A')
    expect(report.contractVersion).toBe(BI03_CONTRACT_VERSION)
    expect(lot.recovery.netRecoveryCents).toBe(225_000n)
    expect(lot.recovery.inflowsCents).toBe(225_000n)
    expect(lot.recovery.attributedCashEntryIds).toEqual(['cash-boot', 'cash-s1'])
    expect(report.dataQuality.duplicateCashEntryRows).toBe(1)
    expect(lot.chain.exchangeIds).toEqual(['x1'])
    expect(lot.chain.rootItemIds).toEqual(['fonteA', 'gpuA'])
    expect(lot.chain.descendantItemIds).toEqual(['fonteB', 'gpuB'])
    expect(lot.chain.depthByItemId).toMatchObject({ gpuA: 0, gpuB: 1, fonteB: 1 })
    expect(monthProfit(lot)).toEqual({ '2026-03': 85_556n })
    expect(lot.lifecycle).toBe('in_progress')
    expect(lot.physical).toMatchObject({ status: 'open', unitsInStock: 1, unitsExited: 3 })
    expect(lot.projection.isRealized).toBe(false)
    expect(lot.projection.remainingUnitCount).toBe(1)
    expect(available<bigint>(lot.projection.capitalInStockCents)).toBe(BigInt(fonteCost))
    expect(available<bigint>(lot.projection.projectedResultCents)).toBe(22_500n - BigInt(fonteCost))
    // A projeção não altera o lucro realizado.
    expect(available<bigint>(lot.realized.accumulatedRealizedProfit)).toBe(85_556n)
    expect(report.rankings.realizedProfit.ranked).toEqual([])
    expect(report.rankings.realizedProfit.excluded).toEqual([{ acquisitionId: 'A', reason: 'not_financially_closed' }])
  })

  it('o primeiro cruzamento do contratado ocorre na revenda da GPU, em 15/03', () => {
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(chain(false), '2026-04-10')), 'A')
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-03-15')
    expect(available<number>(lot.recovery.recoveryDays)).toBe(69)
    expect(lot.recovery.timeline.map((point) => [point.date, point.netRecoveryCents, point.covered])).toEqual([
      ['2026-01-05', 0n, false],
      ['2026-02-10', 55_000n, false],
      ['2026-03-15', 225_000n, true],
    ])
    expect(lot.recovery.currentlyCovered).toBe(true)
  })

  it('ao fechar a cadeia: lucro total R$ 975,00 em dois meses, encerramento financeiro e ranking definitivo', () => {
    const report = buildBi03AcquisitionPerformance(dataset(chain(true), '2026-05-01'))
    const lot = lotOf(report, 'A')
    expect(monthProfit(lot)).toEqual({ '2026-03': 85_556n, '2026-04': 11_944n })
    expect(available<bigint>(lot.realized.accumulatedRealizedProfit)).toBe(97_500n)
    expect(lot.recovery.netRecoveryCents).toBe(247_500n)
    expect(available<bigint>(lot.recovery.surplusOrShortfallCents)).toBe(97_500n)
    expect(lot.lifecycle).toBe('financially_closed')
    expect(lot.financial).toMatchObject({ status: 'closed', closedDate: '2026-04-20' })
    expect(available<number>(lot.closureDays)).toBe(105)
    expect(report.rankings.realizedProfit.ranked[0]).toMatchObject({ acquisitionId: 'A', rank: 1, value: 97_500n, detailRef: 'A' })
    expect(report.rankings.knownRoi.ranked[0]!.value).toBe(102.63)
    expect(lot.calculation.cashEntryIds).toEqual(['cash-boot', 'cash-s1', 'cash-s2'])
  })

  it('caixa e venda posteriores ao dia de negócio ficam fora da leitura', () => {
    const report = buildBi03AcquisitionPerformance(dataset(chain(true), '2026-04-10'))
    const lot = lotOf(report, 'A')
    expect(report.dataQuality.futureDatedCashEntryIds).toEqual(['cash-s2'])
    expect(lot.recovery.netRecoveryCents).toBe(225_000n)
    expect(lot.lifecycle).toBe('in_progress')
    expect(monthProfit(lot)).toEqual({ '2026-03': 85_556n })
  })
})

// -----------------------------------------------------------------------------
// CA-51: volta de R$ 300 e revenda de R$ 900 sobre custo de R$ 1.000
// -----------------------------------------------------------------------------

describe('BI-03 · CA-51 · troca 1:1 com volta e revenda em outro mês', () => {
  const reconciliation = evaluateExchangeChainResaleReconciliation({
    bootEffectiveDate: '2026-02-01',
    bootCashEntryId: 'cash-boot',
    units: [
      {
        unitLabel: 'Placa recebida',
        allocatedOriginCostCents: c(100_000),
        allocatedBootReceivedCents: c(30_000),
        resaleNetRevenueCents: signed(90_000),
        resaleDeliveryDate: '2026-03-10',
      },
    ],
  })
  const carried = reconciliation.units[0]!.carriedCostBasisCents

  function chain(receiptDate: string): Partial<Parts> {
    return {
      acquisitions: [acquisition('B')],
      obligations: [principal('B', 100_000, [{ date: ACQUISITION_DATE, amount: 100_000 }])],
      exchanges: [
        { exchangeId: 'x2', exchangeDate: '2026-02-01', originAcquisitionId: 'B', deliveredItemIds: ['pA'], receivedItemIds: ['pB'] },
      ],
      items: [
        item('pA', 'B', { operationalStatus: 'traded', exitDate: '2026-02-01' }),
        item('pB', 'B', { originExchangeId: 'x2', exitDate: '2026-03-10', carriedCostCents: carried }),
      ],
      units: [unit({ line: 'l', item: 'pB', sale: 'S', acquisition: 'B', date: '2026-03-10', revenue: 90_000, cost: carried, exchange: 'x2' })],
      cash: [
        cash({ id: 'cash-boot', date: '2026-02-01', origin: 'exchange_boot_receipt', amount: 30_000, exchange: 'x2' }),
        cash({ id: 'cash-resale', date: receiptDate, origin: 'sale_receipt', amount: 90_000, sale: 'S' }),
      ],
    }
  }

  it('a volta recupera R$ 300, a revenda recupera os R$ 700 restantes e o lucro de R$ 200 é de março', () => {
    expect(reconciliation.units[0]!.profitRecognizedOnResaleCents).toBe(20_000)
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(chain('2026-03-10'), '2026-03-31')), 'B')
    expect(lot.recovery.timeline.map((point) => [point.date, point.netRecoveryCents, point.remainingToCoverCents])).toEqual([
      ['2026-01-05', 0n, 100_000n],
      ['2026-02-01', 30_000n, 70_000n],
      ['2026-03-10', 120_000n, 0n],
    ])
    expect(monthProfit(lot)).toEqual({ '2026-03': 20_000n })
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-03-10')
    expect(available<number>(lot.recovery.progressOverContractedPercent)).toBe(120)
  })

  it('recebimento tardio: o lucro fica em março e a recuperação só cruza na data efetiva do caixa', () => {
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(chain('2026-05-20'))), 'B')
    expect(monthProfit(lot)).toEqual({ '2026-03': 20_000n })
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-05-20')
    expect(lot.financial.closedDate).toBe('2026-05-20')
  })
})

// -----------------------------------------------------------------------------
// CA-41: dois lotes encerrados, lote aberto com projeção maior e rankings definitivos
// -----------------------------------------------------------------------------

describe('BI-03 · CA-41 · rankings definitivos só com lotes financeiramente encerrados', () => {
  const l1 = simpleLot('L1', { contracted: 100_000, cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' })
  const l2 = simpleLot('L2', { contracted: 400_000, cost: 400_000, revenue: 480_000, saleDate: '2026-03-20' })
  const l3 = simpleLot('L3', { contracted: 200_000, cost: 200_000, revenue: 0, saleDate: '2026-04-01', sold: false, estimate: 500_000 })
  const report = buildBi03AcquisitionPerformance(dataset(merge(l1, l2, l3)))

  it('ordena por lucro, ROI, prazo de recuperação e prazo de encerramento apenas os lotes encerrados', () => {
    expect(report.closedAcquisitionIds).toEqual(['L1', 'L2'])
    expect(report.rankings.realizedProfit.ranked.map((e) => [e.acquisitionId, e.rank, e.value])).toEqual([
      ['L2', 1, 80_000n],
      ['L1', 2, 50_000n],
    ])
    expect(report.rankings.knownRoi.ranked.map((e) => [e.acquisitionId, e.rank, e.value])).toEqual([
      ['L1', 1, 50],
      ['L2', 2, 20],
    ])
    for (const metric of ['recoveryDays', 'closureDays'] as const) {
      expect(report.rankings[metric].direction).toBe('ascending')
      expect(report.rankings[metric].ranked.map((e) => [e.acquisitionId, e.rank, e.value])).toEqual([
        ['L1', 1, 36],
        ['L2', 2, 74],
      ])
    }
  })

  it('o lote aberto mantém a projeção fora da ordenação definitiva', () => {
    for (const metric of METRICS) {
      expect(report.rankings[metric].excluded).toEqual([{ acquisitionId: 'L3', reason: 'not_financially_closed' }])
    }
    const open = lotOf(report, 'L3')
    expect(report.inProgressAcquisitionIds).toEqual(['L3'])
    expect(open.projection.isRealized).toBe(false)
    expect(available<bigint>(open.projection.projectedResultCents)).toBe(300_000n)
    expect(open.realized.accumulatedRealizedProfit).toMatchObject({ status: 'unavailable', reason: 'no_sales_in_period' })
  })

  it('cada posição abre o lote com itens, eventos e cálculo rastreáveis', () => {
    const entry = report.rankings.realizedProfit.ranked[0]!
    const detail = lotOf(report, entry.detailRef)
    expect(detail.calculation.itemIds).toEqual(['L2-i1'])
    expect(detail.calculation.saleIds).toEqual(['sale-L2'])
    expect(detail.calculation.cashEntryIds).toEqual(['cash-L2-r'])
    expect(detail.calculation.settlementIds).toEqual(['set-obl-L2-0'])
    expect(report.rankings.realizedProfit.basis).toContain('financeiramente encerrados')
  })

  it('empates dividem a posição e usam o identificador do lote como critério determinístico', () => {
    const l4 = simpleLot('L4', { contracted: 250_000, cost: 250_000, revenue: 300_000, saleDate: '2026-03-20' })
    const tied = buildBi03AcquisitionPerformance(dataset(merge(l4, l2, l1)))
    const profit = tied.rankings.realizedProfit.ranked
    expect(profit.map((e) => [e.acquisitionId, e.rank, e.isTied])).toEqual([
      ['L2', 1, false],
      ['L1', 2, true],
      ['L4', 2, true],
    ])
    expect(profit[1]!.tiedAcquisitionIds).toEqual(['L4'])
    expect(tied.rankings.knownRoi.ranked.map((e) => [e.acquisitionId, e.rank])).toEqual([
      ['L1', 1],
      ['L2', 2],
      ['L4', 2],
    ])
  })

  it('o recorte escolhe os lotes comparados sem cortar fatos e informa quantos ficaram fora', () => {
    const scoped = buildBi03AcquisitionPerformance(dataset(merge(l1, l2, l3)), {
      acquisitionIds: ['L2', 'L3'],
      acquisitionTypes: ['lot'],
      acquiredFrom: '2026-01-01',
      acquiredTo: '2026-01-31',
    })
    expect(scoped.lots.map((lot) => lot.acquisitionId)).toEqual(['L2', 'L3'])
    expect(scoped.outOfScopeAcquisitionCount).toBe(1)
    expect(scoped.scope).toMatchObject({ acquisitionIds: ['L2', 'L3'], acquiredFrom: '2026-01-01' })
    expect(available<bigint>(lotOf(scoped, 'L2').realized.accumulatedRealizedProfit)).toBe(80_000n)
    expect(buildBi03AcquisitionPerformance(dataset(merge(l1)), { acquisitionTypes: ['pc'] }).lots).toEqual([])
  })
})

// -----------------------------------------------------------------------------
// Compra parcelada: principal pago, contratado, saldo, cruzamento e perda posterior
// -----------------------------------------------------------------------------

describe('BI-03 · obrigação parcelada e devolução que reduz a cobertura', () => {
  function installments(thirdPaid: boolean): Partial<Parts> {
    return {
      acquisitions: [acquisition('P')],
      obligations: [
        principal('P', 40_000, [{ date: '2026-01-10', amount: 40_000 }], { id: 'p1', dueDate: '2026-01-10' }),
        principal('P', 30_000, [{ date: '2026-02-12', amount: 30_000 }], { id: 'p2', dueDate: '2026-02-10' }),
        principal('P', 30_000, thirdPaid ? [{ date: '2026-03-10', amount: 30_000 }] : [], {
          id: 'p3',
          dueDate: '2026-03-10',
          status: thirdPaid ? 'paid' : 'open',
        }),
      ],
      items: [item('P-i1', 'P', { exitDate: '2026-02-20' })],
      units: [unit({ line: 'lp', item: 'P-i1', sale: 'SP', acquisition: 'P', date: '2026-02-20', revenue: 110_000, cost: 100_000 })],
      cash: [
        cash({ id: 'cash-p-a', date: '2026-01-20', origin: 'sale_receipt', amount: 60_000, sale: 'SP' }),
        cash({ id: 'cash-p-b', date: '2026-02-20', origin: 'sale_receipt', amount: 50_000, sale: 'SP' }),
        cash({ id: 'cash-p-refund', date: '2026-03-01', origin: 'sale_refund', amount: 20_000, sale: 'SP' }),
      ],
    }
  }

  it('registra a evolução do principal pago, o saldo, o primeiro cruzamento e a perda posterior', () => {
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(installments(false), '2026-03-05')), 'P')
    expect(lot.recovery.isInstallmentPurchase).toBe(true)
    expect(lot.recovery.principalPaidCents).toBe(70_000n)
    expect(available<bigint>(lot.recovery.principalRemainingCents)).toBe(30_000n)
    expect(lot.financial.pending).toEqual([{ kind: 'principal_obligation_open', amountCents: 30_000n, refs: ['p3'] }])
    expect(lot.lifecycle).toBe('physically_closed_financially_open')
    expect(
      lot.recovery.timeline.map((p) => [p.date, p.principalPaidCents, p.principalRemainingCents, p.netRecoveryCents, p.covered]),
    ).toEqual([
      ['2026-01-10', 40_000n, 60_000n, 0n, false],
      ['2026-01-20', 40_000n, 60_000n, 60_000n, false],
      ['2026-02-12', 70_000n, 30_000n, 60_000n, false],
      ['2026-02-20', 70_000n, 30_000n, 110_000n, true],
      ['2026-03-01', 70_000n, 30_000n, 90_000n, false],
    ])
    expect(lot.recovery.coverageHistory.map((t) => [t.date, t.covered])).toEqual([
      ['2026-02-20', true],
      ['2026-03-01', false],
    ])
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-02-20')
    expect(lot.recovery.coverageLostAfterFirst).toBe(true)
    expect(lot.recovery.currentlyCovered).toBe(false)
    // Recuperação sobre o principal pago, acompanhada das obrigações remanescentes.
    expect(available<number>(lot.recovery.recoveryOverPrincipalPaidPercent)).toBe(128.57)
    expect(available<number>(lot.recovery.progressOverContractedPercent)).toBe(90)
    expect(available<bigint>(lot.recovery.surplusOrShortfallCents)).toBe(-10_000n)
  })

  it('separa a data de recuperação do principal pago da data de cobertura do contratado', () => {
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(installments(false), '2026-03-05')), 'P')
    const paid = lot.recovery.paidPrincipal
    expect(available<string>(paid.firstCoveredDate)).toBe('2026-01-20')
    expect(available<number>(paid.recoveryDays)).toBe(15)
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-02-20')
    expect(available<number>(lot.recovery.recoveryDays)).toBe(46)
    // A parcela de 12/02 derruba a cobertura do pago; o caixa seguinte a recupera.
    expect(paid.coverageHistory.map((t) => [t.date, t.covered, t.principalPaidCents, t.netRecoveryCents])).toEqual([
      ['2026-01-20', true, 40_000n, 60_000n],
      ['2026-02-12', false, 70_000n, 60_000n],
      ['2026-02-20', true, 70_000n, 110_000n],
    ])
    expect(paid.coverageLostAfterFirst).toBe(true)
    expect(paid.currentlyCovered).toBe(true)
    // A parcela entra só na base paga: a recuperação líquida não muda no dia do pagamento.
    expect(
      lot.recovery.timeline.map((p) => [p.date, p.netRecoveryCents, p.coveredPrincipalPaid, p.remainingToCoverPrincipalPaidCents]),
    ).toEqual([
      ['2026-01-10', 0n, false, 40_000n],
      ['2026-01-20', 60_000n, true, 0n],
      ['2026-02-12', 60_000n, false, 10_000n],
      ['2026-02-20', 110_000n, true, 0n],
      ['2026-03-01', 90_000n, true, 0n],
    ])
    expect(lot.recovery.netRecoveryCents).toBe(90_000n)
  })

  it('nova parcela depois da devolução faz perder a cobertura do pago', () => {
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(installments(true), '2026-03-15')), 'P')
    expect(lot.recovery.paidPrincipal.coverageHistory.at(-1)).toEqual({
      date: '2026-03-10',
      covered: false,
      principalPaidCents: 100_000n,
      netRecoveryCents: 90_000n,
    })
    expect(lot.recovery.paidPrincipal.currentlyCovered).toBe(false)
    expect(available<string>(lot.recovery.paidPrincipal.firstCoveredDate)).toBe('2026-01-20')
  })

  it('devolução atribuível derruba a cobertura do pago e é contada uma única vez', () => {
    const parts = merge(simpleLot('D', { cost: 100_000, revenue: 120_000, saleDate: '2026-02-10' }), {
      cash: [cash({ id: 'cash-d-refund', date: '2026-03-01', origin: 'sale_refund', amount: 30_000, sale: 'sale-D' })],
    })
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(parts)), 'D')
    expect(lot.recovery.netRecoveryCents).toBe(90_000n)
    expect(lot.recovery.paidPrincipal.coverageHistory.map((t) => [t.date, t.covered])).toEqual([
      ['2026-02-10', true],
      ['2026-03-01', false],
    ])
    expect(lot.recovery.paidPrincipal.coverageLostAfterFirst).toBe(true)
  })

  it('avalia o saldo do fim do dia: pagamento e recebimento na mesma data', () => {
    const result = evaluateBi03CapitalTimeline({
      contractedComparableCents: 100_000n,
      principalOriginalCents: 100_000n,
      principalPayments: [{ date: '2026-01-05', amountCents: 50_000n }],
      recoveryEffects: [
        { date: '2026-01-05', amountCents: 60_000n },
        { date: '2026-01-05', amountCents: -20_000n },
      ],
    })
    expect(result.paidPrincipal.firstCoveredDate).toBeNull()
    expect(result.paidPrincipal.coverageHistory).toEqual([])
  })

  it('principal pago zero não produz data, mesmo com o contratado já coberto', () => {
    const parts = simpleLot('N', { cost: 100_000, revenue: 120_000, saleDate: '2026-02-01', paid: false })
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(parts)), 'N')
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-02-01')
    for (const metric of [lot.recovery.paidPrincipal.firstCoveredDate, lot.recovery.paidPrincipal.recoveryDays]) {
      expect(metric).toEqual({ status: 'unavailable', value: null, reason: 'no_principal_paid' })
    }
    expect(lot.recovery.paidPrincipal.currentlyCovered).toBeNull()
    expect(lot.recovery.paidPrincipal.coverageHistory).toEqual([])
    expect(lot.recovery.timeline.map((p) => p.coveredPrincipalPaid)).toEqual([null])
  })

  it('pago ainda não coberto tem motivo próprio, distinto do contratado', () => {
    const parts = simpleLot('Q', { cost: 100_000, revenue: 80_000, saleDate: '2026-02-01' })
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(parts)), 'Q')
    expect(lot.recovery.paidPrincipal.firstCoveredDate).toMatchObject({ reason: 'principal_paid_not_covered' })
    expect(lot.recovery.firstCoveredDate).toMatchObject({ reason: 'not_yet_covered' })
  })

  it('principal sem baixa comprovada deixa o saldo e a base paga apenas conhecidos', () => {
    const base = simpleLot('U', { contracted: 100_000, cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' })
    const parts = { ...base, obligations: [principal('U', 40_000, [{ date: ACQUISITION_DATE, amount: 40_000 }])] }
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(parts)), 'U')
    expect(lot.recovery.principalIncompleteReason).toBe('principal_payment_unproven')
    for (const metric of [
      lot.recovery.principalRemainingCents,
      lot.recovery.recoveryOverPrincipalPaidPercent,
      lot.recovery.paidPrincipal.firstCoveredDate,
      lot.recovery.paidPrincipal.recoveryDays,
    ]) {
      expect(metric).toMatchObject({ status: 'partial', reason: 'principal_payment_unproven' })
    }
    // A base contratada não depende das baixas.
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-02-10')
    expect(available<number>(lot.recovery.progressOverContractedPercent)).toBe(150)
  })

  it('o ranking de prazo declara a base contratada', () => {
    const report = buildBi03AcquisitionPerformance(dataset(installments(false), '2026-03-05'))
    expect(report.rankings.recoveryDays.coverageBasis).toBe('contracted_capital')
    expect(report.rankings.recoveryDays.basis).toContain('Cobertura do contratado')
    expect(report.rankings.closureDays.coverageBasis).toBeNull()
  })

  it('lote encerrado que perdeu a cobertura sai do ranking de prazo, mas o histórico permanece', () => {
    const report = buildBi03AcquisitionPerformance(dataset(installments(true), '2026-03-15'))
    const lot = lotOf(report, 'P')
    expect(lot.lifecycle).toBe('financially_closed')
    expect(lot.financial.closedDate).toBe('2026-03-10')
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-02-20')
    expect(report.rankings.recoveryDays.ranked).toEqual([])
    expect(report.rankings.recoveryDays.excluded).toEqual([{ acquisitionId: 'P', reason: 'recovery_coverage_lost' }])
    expect(report.rankings.realizedProfit.ranked.map((e) => e.acquisitionId)).toEqual(['P'])
  })

  it('o encerramento financeiro só ocorre na última baixa, inclusive de frete pago depois da saída', () => {
    const freight = principal('F', 8_000, [{ date: '2026-04-01', amount: 8_000 }], {
      id: 'freight-f',
      origin: 'acquisition_freight',
    })
    const parts = merge(simpleLot('F', { cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' }), { obligations: [freight] })
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(parts)), 'F')
    expect(lot.physical.closedDate).toBe('2026-02-10')
    expect(lot.financial.closedDate).toBe('2026-04-01')
    expect(available<number>(lot.closureDays)).toBe(86)
    // Antes da baixa, a mesma obrigação mantém o lote aberto.
    const before = lotOf(buildBi03AcquisitionPerformance(dataset(parts, '2026-03-31')), 'F')
    expect(before.financial.pending).toEqual([{ kind: 'other_obligation_open', amountCents: 8_000n, refs: ['freight-f'] }])
    expect(before.lifecycle).toBe('physically_closed_financially_open')
  })

  it('percentual sobre o principal pago fica indisponível sem pagamento positivo', () => {
    const parts = simpleLot('N', { contracted: 100_000, cost: 100_000, revenue: 120_000, saleDate: '2026-02-01', paid: false })
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(parts)), 'N')
    expect(lot.recovery.recoveryOverPrincipalPaidPercent).toMatchObject({ status: 'unavailable', reason: 'no_principal_paid' })
    expect(lot.financial.pending[0]).toMatchObject({ kind: 'principal_obligation_open', amountCents: 100_000n })
  })

  it('obrigação de principal cancelada e sem baixa: saldo zero disponível, sem pagamento e sem lacuna', () => {
    const parts = simpleLot('X', { contracted: 0, cost: 100_000, revenue: 120_000, saleDate: '2026-02-01', paid: false })
    const lot = lotOf(
      buildBi03AcquisitionPerformance(dataset({ ...parts, obligations: [principal('X', 100_000, [], { status: 'cancelled' })] })),
      'X',
    )
    // Zero aqui não quer dizer "toda paga": a obrigação cancelada sai da base e nenhuma baixa existe.
    // (Com contratado em dinheiro maior que o registrado, o domínio já marca principal_payment_unproven.)
    expect(lot.recovery.principalPaidCents).toBe(0n)
    expect(lot.recovery.principalRemainingCents).toEqual({ status: 'available', value: 0n })
    expect(lot.recovery.principalIncompleteReason).toBeNull()
  })

  it('contratado sem obrigação registrada não prova quitação e não encerra o lote', () => {
    const parts = simpleLot('W', { contracted: 100_000, cost: 100_000, revenue: 120_000, saleDate: '2026-02-01' })
    const report = buildBi03AcquisitionPerformance(dataset({ ...parts, obligations: [] }))
    const lot = lotOf(report, 'W')
    expect(lot.financial.pending).toEqual([{ kind: 'principal_payment_unproven', amountCents: 100_000n, refs: ['W'] }])
    expect(lot.lifecycle).toBe('physically_closed_financially_open')
    expect(lot.recovery.principalRemainingCents).toMatchObject({ status: 'unavailable', reason: 'no_principal_obligation_recorded' })
    expect(report.rankings.realizedProfit.excluded).toEqual([{ acquisitionId: 'W', reason: 'not_financially_closed' }])
  })
})

// -----------------------------------------------------------------------------
// Caixa: exclusivo, deduplicado e kit misto sem atribuição comprovada
// -----------------------------------------------------------------------------

describe('BI-03 · kit misto e atribuição de caixa', () => {
  function kit(): Partial<Parts> {
    return {
      acquisitions: [
        acquisition('K1', { contractedAmountCents: c(50_000) }),
        acquisition('K2', { contractedAmountCents: c(30_000) }),
      ],
      obligations: [
        principal('K1', 50_000, [{ date: ACQUISITION_DATE, amount: 50_000 }]),
        principal('K2', 30_000, [{ date: ACQUISITION_DATE, amount: 30_000 }]),
      ],
      items: [
        item('k1a', 'K1', { carriedCostCents: c(25_000), exitDate: '2026-02-20' }),
        item('k1b', 'K1', { carriedCostCents: c(25_000), exitDate: '2026-03-05' }),
        item('k2', 'K2', { carriedCostCents: c(30_000), exitDate: '2026-03-05' }),
      ],
      units: [
        unit({ line: 'la', item: 'k1a', sale: 'S-K1a', acquisition: 'K1', date: '2026-02-20', revenue: 55_000, cost: 25_000 }),
        unit({ line: 'lb', item: 'k1b', sale: 'KIT', acquisition: 'K1', date: '2026-03-05', revenue: 60_000, cost: 25_000 }),
        unit({ line: 'lc', item: 'k2', sale: 'KIT', acquisition: 'K2', date: '2026-03-05', revenue: 40_000, cost: 30_000 }),
      ],
      cash: [
        cash({ id: 'cash-a', date: '2026-02-20', origin: 'sale_receipt', amount: 55_000, sale: 'S-K1a' }),
        cash({ id: 'cash-kit', date: '2026-03-05', origin: 'sale_receipt', amount: 100_000, sale: 'KIT' }),
      ],
    }
  }

  it('o caixa do kit não é atribuído a nenhum lote nem contado duas vezes; o lucro usa a alocação por linha', () => {
    const report = buildBi03AcquisitionPerformance(dataset(kit()))
    const k1 = lotOf(report, 'K1')
    const k2 = lotOf(report, 'K2')
    expect(k1.recovery.netRecoveryCents).toBe(55_000n)
    expect(k2.recovery.netRecoveryCents).toBe(0n)
    expect(k1.recovery.unattributedCash).toEqual({ cashEntryIds: ['cash-kit'], inflowsCents: 100_000n, outflowsCents: 0n })
    expect(k2.recovery.unattributedCash.cashEntryIds).toEqual(['cash-kit'])
    expect(report.dataQuality.unattributedCash).toEqual({ cashEntryIds: ['cash-kit'], inflowsCents: 100_000n, outflowsCents: 0n })
    expect(report.cashEntries.find((entry) => entry.cashEntryId === 'cash-kit')).toMatchObject({
      status: 'unattributed',
      reason: 'shared_cash_without_proven_attribution',
      candidateAcquisitionIds: ['K1', 'K2'],
    })
    expect(available<bigint>(k1.realized.accumulatedRealizedProfit)).toBe(65_000n)
    expect(available<bigint>(k2.realized.accumulatedRealizedProfit)).toBe(10_000n)
  })

  it('a data de recuperação do lote com caixa compartilhado fica parcial e fora do ranking de prazo', () => {
    const report = buildBi03AcquisitionPerformance(dataset(kit()))
    expect(lotOf(report, 'K1').recovery.firstCoveredDate).toEqual({
      status: 'partial',
      knownValue: '2026-02-20',
      reason: 'cash_attribution_incomplete',
    })
    expect(report.rankings.recoveryDays.excluded).toEqual([
      { acquisitionId: 'K1', reason: 'recovery_cash_attribution_incomplete' },
      { acquisitionId: 'K2', reason: 'recovery_cash_attribution_incomplete' },
    ])
    expect(report.rankings.realizedProfit.ranked.map((e) => e.acquisitionId)).toEqual(['K1', 'K2'])
  })

  it('com caixa sem atribuição, percentuais, saldos e as duas datas ficam parciais', () => {
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(kit())), 'K1')
    expect(lot.recovery.cashIncompleteReason).toBe('cash_attribution_incomplete')
    for (const metric of [
      lot.recovery.recoveryOverPrincipalPaidPercent,
      lot.recovery.progressOverContractedPercent,
      lot.recovery.surplusOrShortfallCents,
      lot.recovery.firstCoveredDate,
      lot.recovery.paidPrincipal.firstCoveredDate,
      lot.recovery.paidPrincipal.recoveryDays,
    ]) {
      expect(metric).toMatchObject({ status: 'partial', reason: 'cash_attribution_incomplete' })
    }
  })

  it('sem cruzamento sob caixa incompleto, as datas devolvem a lacuna e o histórico fica parcial', () => {
    const report = buildBi03AcquisitionPerformance(dataset(kit()))
    const lot = lotOf(report, 'K2')
    for (const metric of [
      lot.recovery.firstCoveredDate,
      lot.recovery.recoveryDays,
      lot.recovery.paidPrincipal.firstCoveredDate,
      lot.recovery.paidPrincipal.recoveryDays,
    ]) {
      expect(metric).toEqual({ status: 'unavailable', value: null, reason: 'cash_attribution_incomplete' })
    }
    expect(lot.recovery.currentlyCovered).toBeNull()
    expect(lot.recovery.paidPrincipal.currentlyCovered).toBeNull()
    expect(lot.recovery.coverageHistoryStatus).toBe('partial')
    expect(lot.recovery.paidPrincipal.coverageHistoryStatus).toBe('partial')
    expect(lot.recovery.timeline.at(-1)).toMatchObject({ netRecoveryCents: 0n, covered: false })
  })

  it('divisão comprovada que fecha com o lançamento atribui cada parte uma única vez', () => {
    const proven: Bi03ProvenCashAttribution = {
      cashEntryId: 'cash-kit',
      evidenceRef: 'conciliacao-2026-03-05',
      parts: [
        { acquisitionId: 'K1', amountCents: c(60_000) },
        { acquisitionId: 'K2', amountCents: c(40_000) },
      ],
    }
    const report = buildBi03AcquisitionPerformance(dataset(merge(kit(), { proven: [proven] })))
    const k1 = lotOf(report, 'K1')
    const k2 = lotOf(report, 'K2')
    expect(k1.recovery.netRecoveryCents + k2.recovery.netRecoveryCents).toBe(155_000n)
    expect(available<string>(k2.recovery.firstCoveredDate)).toBe('2026-03-05')
    expect(available<number>(k2.recovery.recoveryDays)).toBe(59)
    expect(report.cashEntries.find((entry) => entry.cashEntryId === 'cash-kit')).toMatchObject({
      status: 'attributed',
      attribution: 'proven_split',
    })
    expect(report.dataQuality.unattributedCash.cashEntryIds).toEqual([])
  })

  it('divisão que não fecha com o valor do lançamento permanece sem atribuição', () => {
    const mismatch: Bi03ProvenCashAttribution = {
      cashEntryId: 'cash-kit',
      evidenceRef: 'x',
      parts: [
        { acquisitionId: 'K1', amountCents: c(70_000) },
        { acquisitionId: 'K2', amountCents: c(40_000) },
      ],
    }
    const report = buildBi03AcquisitionPerformance(dataset(merge(kit(), { proven: [mismatch] })))
    expect(report.cashEntries.find((entry) => entry.cashEntryId === 'cash-kit')).toMatchObject({
      status: 'unattributed',
      reason: 'proven_attribution_does_not_match_entry',
    })
  })

  it('ajuste sem linha em venda de vários lotes deixa o lucro dos dois sem ser definitivo', () => {
    const adjustment: OperationalSaleAdjustmentRecord = {
      adjustmentId: 'adj-kit',
      saleId: 'KIT',
      adjustmentKind: 'post_sale_discount',
      effectiveDate: '2026-04-02',
      competenceYear: 2026,
      competenceMonth: 4,
      revenueAdjustmentCents: c(5_000),
      cancelledReceivableCents: c(0),
      costCompleteness: 'not_applicable',
      reintegratedCostCents: null,
      profitImpactCents: signed(-5_000),
      reason: 'Desconto sintético',
    }
    const report = buildBi03AcquisitionPerformance(dataset(merge(kit(), { adjustments: [adjustment] })))
    for (const id of ['K1', 'K2']) {
      const lot = lotOf(report, id)
      expect(lot.realized.unattributedResultEventIds).toEqual(['adj-kit'])
      expect(lot.realized.accumulatedRealizedProfit.status).toBe('partial')
      expect(lot.realized.roiPercent.status).toBe('unavailable')
    }
    expect(report.rankings.realizedProfit.excluded).toEqual([
      { acquisitionId: 'K1', reason: 'unattributed_result_event' },
      { acquisitionId: 'K2', reason: 'unattributed_result_event' },
    ])
  })

  it('venda com unidades de uma mesma linhagem (raiz e descendente) é exclusiva do lote', () => {
    const report = buildBi03AcquisitionPerformance(
      dataset({
        acquisitions: [acquisition('A')],
        obligations: [principal('A', 100_000, [{ date: ACQUISITION_DATE, amount: 100_000 }])],
        items: [item('r', 'A'), item('d', 'A', { originExchangeId: 'xx' })],
        units: [
          unit({ line: '1', item: 'r', sale: 'S', acquisition: 'A', date: '2026-02-10', revenue: 60_000, cost: 40_000 }),
          unit({ line: '2', item: 'd', sale: 'S', acquisition: 'A', date: '2026-02-10', revenue: 60_000, cost: 40_000, exchange: 'xx' }),
        ],
        cash: [cash({ id: 'cash-s', date: '2026-02-10', origin: 'sale_receipt', amount: 120_000, sale: 'S' })],
      }),
    )
    expect(lotOf(report, 'A').recovery.netRecoveryCents).toBe(120_000n)
    expect(report.cashEntries[0]).toMatchObject({ status: 'attributed', attribution: 'exclusive' })
  })

  it('exclui os quatro movimentos do titular sem lacunas ou mudança no lucro e recuperação', () => {
    const lot = simpleLot('E', { contracted: 100_000, cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' })
    const baseline = buildBi03AcquisitionPerformance(dataset(lot))
    const report = buildBi03AcquisitionPerformance(dataset(merge(lot, { cash: [
      cash({ id: 't1', date: '2026-02-15', origin: 'owner_withdrawal', amount: 80000 }),
      cash({ id: 't2', date: '2026-02-15', origin: 'owner_contribution', direction: 'inflow', amount: 50000 }),
      cash({ id: 't3', date: '2026-02-15', origin: 'owner_withdrawal_reversal', direction: 'inflow', amount: 80000 }),
      cash({ id: 't4', date: '2026-02-15', origin: 'owner_contribution_reversal', amount: 50000 }),
    ] })))
    expect(report.lots).toEqual(baseline.lots)
    expect(report.cashEntries.filter(row => row.status === 'excluded' &&
      row.reason === 'owner_transfer_not_attributable')).toHaveLength(4)
  })

  it('despesas efetivas atribuíveis reduzem a recuperação; despesa geral e frete ficam fora', () => {
    const freight = principal('E', 8_000, [{ date: '2026-01-06', amount: 8_000 }], {
      id: 'freight-e',
      origin: 'acquisition_freight',
    })
    const report = buildBi03AcquisitionPerformance(
      dataset(
        merge(simpleLot('E', { contracted: 100_000, cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' }), {
          obligations: [freight],
          cash: [
            cash({ id: 'cash-exp', date: '2026-02-15', origin: 'direct_item_cost', amount: 12_000, acquisition: 'E' }),
            cash({ id: 'cash-fee', date: '2026-02-16', origin: 'sale_fee_settlement', amount: 3_000, sale: 'sale-E' }),
            cash({ id: 'cash-freight', date: '2026-01-06', origin: 'acquisition_freight', amount: 8_000, acquisition: 'E' }),
            cash({ id: 'cash-general', date: '2026-02-17', origin: 'general_expense', amount: 5_000 }),
          ],
        }),
      ),
    )
    const lot = lotOf(report, 'E')
    expect(lot.recovery.inflowsCents).toBe(150_000n)
    expect(lot.recovery.attributableExpensesCents).toBe(15_000n)
    expect(lot.recovery.netRecoveryCents).toBe(135_000n)
    expect(lot.recovery.principalPaidCents).toBe(100_000n)
    expect(lot.recovery.entryCostsPaidCents).toBe(8_000n)
    expect(report.cashEntries.find((entry) => entry.cashEntryId === 'cash-general')).toMatchObject({
      status: 'excluded',
      reason: 'general_expense_not_attributable',
    })
    expect(report.pendingPolicies.map((policy) => policy.decisionId)).toEqual(['D-05', 'D-07', 'D-22'])
  })
})

// -----------------------------------------------------------------------------
// Sinais devolvíveis, venda a prazo e encerramento físico versus financeiro
// -----------------------------------------------------------------------------

describe('BI-03 · sinais devolvíveis separados da recuperação', () => {
  it('reserva aberta, convertida, cancelada com devolução e cancelada sem decisão', () => {
    const parts: Partial<Parts> = {
      acquisitions: [acquisition('R')],
      obligations: [principal('R', 100_000, [{ date: ACQUISITION_DATE, amount: 100_000 }])],
      items: [
        item('r1', 'R', { operationalStatus: 'reserved', exitDate: null }),
        item('r2', 'R', { exitDate: '2026-03-01' }),
        item('r3', 'R', { operationalStatus: 'available', exitDate: null }),
        item('r4', 'R', { operationalStatus: 'available', exitDate: null }),
      ],
      reservations: [
        { reservationId: 'RES1', status: 'open', itemIds: ['r1'] },
        { reservationId: 'RES2', status: 'converted', itemIds: ['r2'], releaseDate: '2026-03-01' },
        { reservationId: 'RES3', status: 'cancelled', itemIds: ['r3'] },
        { reservationId: 'RES4', status: 'cancelled', itemIds: ['r4'] },
      ],
      units: [unit({ line: 'l2', item: 'r2', sale: 'S2', acquisition: 'R', date: '2026-03-01', revenue: 100_000, cost: 60_000 })],
      cash: [
        cash({ id: 'dep1', date: '2026-02-01', origin: 'reservation_receipt', amount: 30_000, reservation: 'RES1' }),
        cash({ id: 'dep2', date: '2026-02-01', origin: 'reservation_receipt', amount: 20_000, reservation: 'RES2' }),
        cash({ id: 'sale2', date: '2026-03-01', origin: 'sale_receipt', amount: 80_000, sale: 'S2' }),
        cash({ id: 'dep3', date: '2026-02-05', origin: 'reservation_receipt', amount: 10_000, reservation: 'RES3' }),
        cash({ id: 'ref3', date: '2026-02-08', origin: 'reservation_refund', amount: 10_000, reservation: 'RES3' }),
        cash({ id: 'dep4', date: '2026-02-06', origin: 'reservation_receipt', amount: 5_000, reservation: 'RES4' }),
      ],
    }
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(parts)), 'R')
    // Sinal convertido entra como recebimento da venda; os demais ficam fora da recuperação.
    expect(lot.recovery.netRecoveryCents).toBe(100_000n)
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-03-01')
    expect(lot.recovery.returnableSignals).toEqual({
      openReservationCents: 30_000n,
      unresolvedAfterClosureCents: 5_000n,
      reservationIds: ['RES1', 'RES4'],
    })
    expect(lot.financial.pending).toEqual([
      { kind: 'returnable_signal_open', amountCents: 30_000n, refs: ['RES1'] },
      { kind: 'reservation_signal_unresolved', amountCents: 5_000n, refs: ['RES4'] },
    ])
  })

  it('sinal retido sem decisão impede o encerramento financeiro de um lote fisicamente vendido', () => {
    const parts = merge(simpleLot('U', { contracted: 100_000, cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' }), {
      items: [item('u2', 'U')],
      reservations: [{ reservationId: 'RESU', status: 'cancelled', itemIds: ['u2'] }],
      cash: [cash({ id: 'depu', date: '2026-02-01', origin: 'reservation_receipt', amount: 5_000, reservation: 'RESU' })],
    })
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(parts)), 'U')
    expect(lot.physical.status).toBe('closed')
    expect(lot.lifecycle).toBe('physically_closed_financially_open')
  })
})

describe('BI-03 · venda a prazo sem estoque remanescente', () => {
  const sale: Partial<Parts> = {
    acquisitions: [acquisition('T')],
    obligations: [principal('T', 100_000, [{ date: ACQUISITION_DATE, amount: 100_000 }])],
    items: [item('t1', 'T', { exitDate: '2026-03-01' })],
    units: [unit({ line: 'lt', item: 't1', sale: 'ST', acquisition: 'T', date: '2026-03-01', revenue: 150_000, cost: 100_000 })],
  }

  it('mostra encerramento físico, recebível em aberto e nenhum ranking definitivo', () => {
    const report = buildBi03AcquisitionPerformance(
      dataset(
        {
          ...sale,
          cash: [cash({ id: 'cash-t1', date: '2026-03-01', origin: 'sale_receipt', amount: 50_000, sale: 'ST' })],
          receivables: [{ receivableId: 'rec-1', saleId: 'ST', openAmountCents: c(100_000), dueDate: '2026-04-15' }],
        },
        '2026-03-31',
      ),
    )
    const lot = lotOf(report, 'T')
    expect(lot.physical).toMatchObject({ status: 'closed', closedDate: '2026-03-01' })
    expect(lot.lifecycle).toBe('physically_closed_financially_open')
    expect(lot.financial.pending).toEqual([{ kind: 'receivable_open', amountCents: 100_000n, refs: ['rec-1'] }])
    expect(lot.closureDays).toMatchObject({ status: 'unavailable', reason: 'lot_not_financially_closed' })
    expect(available<bigint>(lot.realized.accumulatedRealizedProfit)).toBe(50_000n)
    expect(lot.recovery.firstCoveredDate).toMatchObject({ status: 'unavailable', reason: 'not_yet_covered' })
    expect(report.rankings.realizedProfit.excluded).toEqual([{ acquisitionId: 'T', reason: 'not_financially_closed' }])
  })

  it('o recebível de venda de kit sem atribuição trava o encerramento sem inventar valor por lote', () => {
    const report = buildBi03AcquisitionPerformance(
      dataset({
        ...sale,
        acquisitions: [acquisition('T'), acquisition('V')],
        items: [item('t1', 'T', { exitDate: '2026-03-01' }), item('v1', 'V', { exitDate: '2026-03-01' })],
        units: [
          unit({ line: 'a', item: 't1', sale: 'KIT2', acquisition: 'T', date: '2026-03-01', revenue: 100_000, cost: 60_000 }),
          unit({ line: 'b', item: 'v1', sale: 'KIT2', acquisition: 'V', date: '2026-03-01', revenue: 100_000, cost: 60_000 }),
        ],
        receivables: [{ receivableId: 'rec-kit', saleId: 'KIT2', openAmountCents: c(80_000), dueDate: null }],
      }),
    )
    for (const id of ['T', 'V']) {
      expect(lotOf(report, id).financial.pending).toContainEqual({
        kind: 'receivable_attribution_pending',
        amountCents: null,
        refs: ['rec-kit'],
      })
    }
  })
})

// -----------------------------------------------------------------------------
// Custo pendente ou zero, contraprestação em itens e estados sem prova
// -----------------------------------------------------------------------------

describe('BI-03 · custo pendente, custo zero e contraprestação em itens', () => {
  it('custo pendente sai de lucro e ROI; custo zero confirmado mantém o lucro e remove o ROI', () => {
    const report = buildBi03AcquisitionPerformance(
      dataset(
        merge(
          simpleLot('P1', { contracted: 100_000, cost: null, revenue: 150_000, saleDate: '2026-02-10' }),
          simpleLot('Z1', { contracted: 0, cost: 0, revenue: 20_000, saleDate: '2026-02-10' }),
          simpleLot('G1', { contracted: 100_000, cost: 100_000, revenue: 130_000, saleDate: '2026-02-10' }),
        ),
      ),
    )
    const pending = lotOf(report, 'P1')
    expect(pending.unknownCostItemIds).toEqual(['P1-i1'])
    expect(pending.realized.accumulatedRealizedProfit).toMatchObject({ status: 'unavailable', reason: 'cost_unknown' })
    const zero = lotOf(report, 'Z1')
    expect(available<bigint>(zero.realized.accumulatedRealizedProfit)).toBe(20_000n)
    expect(zero.realized.roiPercent).toMatchObject({ status: 'unavailable', reason: 'zero_confirmed_cost_denominator' })
    expect(zero.recovery.firstCoveredDate).toMatchObject({ status: 'unavailable', reason: 'zero_contracted_capital' })
    expect(report.rankings.realizedProfit.ranked.map((e) => e.acquisitionId)).toEqual(['G1', 'Z1'])
    expect(report.rankings.realizedProfit.excluded).toEqual([{ acquisitionId: 'P1', reason: 'cost_incomplete' }])
    expect(report.rankings.knownRoi.ranked.map((e) => e.acquisitionId)).toEqual(['G1'])
    expect(report.rankings.knownRoi.excluded).toEqual([
      { acquisitionId: 'P1', reason: 'cost_incomplete' },
      { acquisitionId: 'Z1', reason: 'zero_cost_denominator' },
    ])
    // Prazo é uma métrica de caixa: custo pendente não a invalida.
    expect(report.rankings.recoveryDays.ranked.map((e) => e.acquisitionId)).toEqual(['G1', 'P1'])
    expect(report.rankings.recoveryDays.excluded).toEqual([{ acquisitionId: 'Z1', reason: 'zero_contracted_capital' }])
  })

  it('contraprestação sem prova não produz data sobre o principal pago', () => {
    const mixed: Bi03Consideration = {
      kind: 'mixed',
      items: [{ description: 'Placa sem avaliação', attributedValueCents: null, valueSource: null, evidenceRef: null }],
    }
    const parts = simpleLot('X', { cost: 100_000, revenue: 150_000, saleDate: '2026-02-10', consideration: mixed })
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(parts)), 'X')
    for (const metric of [lot.recovery.paidPrincipal.firstCoveredDate, lot.recovery.recoveryOverPrincipalPaidPercent]) {
      expect(metric).toMatchObject({ status: 'unavailable', reason: 'consideration_value_not_attributed' })
    }
    expect(lot.recovery.paidPrincipal.currentlyCovered).toBeNull()
  })

  it('contraprestação em itens sem valor atribuído mostra cobertura insuficiente e sai de todos os rankings', () => {
    const noValue: Bi03Consideration = {
      kind: 'items',
      items: [{ description: 'RTX usada dada na compra', attributedValueCents: null, valueSource: null, evidenceRef: null }],
    }
    const report = buildBi03AcquisitionPerformance(
      dataset(simpleLot('C1', { contracted: null, cost: 100_000, revenue: 150_000, saleDate: '2026-02-10', consideration: noValue })),
    )
    const lot = lotOf(report, 'C1')
    expect(lot.consideration).toMatchObject({ status: 'insufficient', unattributedItemCount: 1 })
    expect(lot.recovery.contractedComparableCents).toMatchObject({ status: 'unavailable', reason: 'consideration_value_not_attributed' })
    expect(lot.recovery.progressOverContractedPercent).toMatchObject({ status: 'unavailable', reason: 'consideration_value_not_attributed' })
    for (const metric of METRICS) {
      expect(report.rankings[metric].excluded).toEqual([{ acquisitionId: 'C1', reason: 'consideration_value_not_attributed' }])
    }
  })

  it('só o valor histórico atribuído e rastreável compõe o contratado comparável', () => {
    const gpu = {
      description: 'GPU',
      attributedValueCents: c(30_000),
      valueSource: 'documented_appraisal' as const,
      evidenceRef: 'laudo-1',
    }
    const mixed: Bi03Consideration = { kind: 'mixed', items: [gpu] }
    expect(assessBi03Consideration(acquisition('M', { consideration: mixed }))).toMatchObject({
      status: 'sufficient',
      itemValueCents: 30_000n,
    })
    const comparable = (id: string, contracted: number | null, consideration: Bi03Consideration) =>
      lotOf(
        buildBi03AcquisitionPerformance(
          dataset(simpleLot(id, { contracted, cost: 100_000, revenue: 120_000, saleDate: '2026-02-10', consideration })),
        ),
        id,
      ).recovery.contractedComparableCents
    expect(available<bigint>(comparable('M', 70_000, mixed))).toBe(100_000n)
    expect(comparable('N', null, mixed)).toMatchObject({ status: 'unavailable', reason: 'contracted_amount_missing' })
    expect(available<bigint>(comparable('O', null, { kind: 'items', items: [gpu] }))).toBe(30_000n)
  })

  it('valor sem fonte rastreável não conta como atribuído', () => {
    const assessment = assessBi03Consideration(
      acquisition('S', {
        consideration: {
          kind: 'items',
          items: [{ description: 'GPU', attributedValueCents: c(30_000), valueSource: null, evidenceRef: null }],
        },
      }),
    )
    expect(assessment).toMatchObject({ status: 'insufficient', itemValueCents: 0n, unattributedItemCount: 1 })
  })
})

describe('BI-03 · projeção, descarte e estados sem prova', () => {
  it('projeção parcial preserva o conhecido e nunca vira resultado realizado', () => {
    const view = buildBi03Projection([
      item('a', 'X', { operationalStatus: 'available', exitDate: null, carriedCostCents: c(10_000), estimatedExitValueCents: c(15_000), estimateBasis: 'listed_price' }),
      item('b', 'X', { operationalStatus: 'available', exitDate: null, costBasis: 'unknown', carriedCostCents: null }),
    ])
    expect(view.isRealized).toBe(false)
    expect(view.capitalInStockCents).toEqual({ status: 'partial', knownValue: 10_000n, reason: 'cost_pending_in_stock' })
    expect(view.estimatedExitValueCents).toEqual({ status: 'partial', knownValue: 15_000n, reason: 'estimate_missing' })
    expect(view.projectedResultCents).toMatchObject({ status: 'unavailable', reason: 'cost_pending_in_stock' })
    expect(buildBi03Projection([]).projectedResultCents).toMatchObject({ status: 'unavailable', reason: 'no_remaining_stock' })
  })

  it('lote só com descarte mostra o prejuízo realizado', () => {
    const disposal: OperationalDisposalRecord = {
      eventId: 'disc-1',
      itemId: 'H-i1',
      sku: 'SKU-H',
      title: 'Peça descartada',
      cycleNumber: 1,
      disposalDate: '2026-02-03',
      competenceYear: 2026,
      competenceMonth: 2,
      costState: 'known',
      managerialLossCents: c(100_000),
      cashImpactCents: 0,
      reason: 'Defeito sintético',
    }
    const report = buildBi03AcquisitionPerformance(
      dataset({
        acquisitions: [acquisition('H')],
        obligations: [principal('H', 100_000, [{ date: ACQUISITION_DATE, amount: 100_000 }])],
        items: [item('H-i1', 'H', { operationalStatus: 'discarded', exitDate: '2026-02-03' })],
        disposals: [disposal],
      }),
    )
    const lot = lotOf(report, 'H')
    expect(available<bigint>(lot.realized.accumulatedRealizedProfit)).toBe(-100_000n)
    expect(monthProfit(lot)).toEqual({ '2026-02': -100_000n })
    expect(lot.lifecycle).toBe('financially_closed')
    expect(report.rankings.realizedProfit.ranked).toMatchObject([{ acquisitionId: 'H', value: -100_000n }])
    expect(report.rankings.recoveryDays.excluded).toEqual([{ acquisitionId: 'H', reason: 'recovery_not_covered' }])
    expect(report.rankings.knownRoi.excluded).toEqual([{ acquisitionId: 'H', reason: 'no_realized_result' }])
  })

  it('principal sem baixa comprovada não vira afirmação de principal zero nem de pago não coberto', () => {
    const unrecorded = simpleLot('V', { contracted: 100_000, cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' })
    const none = lotOf(buildBi03AcquisitionPerformance(dataset({ ...unrecorded, obligations: [] })), 'V')
    expect(none.recovery.paidPrincipal.firstCoveredDate).toMatchObject({ reason: 'principal_payment_unproven' })
    const low = simpleLot('W', { contracted: 100_000, cost: 100_000, revenue: 20_000, saleDate: '2026-02-10' })
    const partialPaid = { ...low, obligations: [principal('W', 40_000, [{ date: ACQUISITION_DATE, amount: 40_000 }])] }
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(partialPaid)), 'W')
    expect(lot.recovery.paidPrincipal.firstCoveredDate).toMatchObject({
      status: 'unavailable',
      reason: 'principal_payment_unproven',
    })
    expect(lot.recovery.paidPrincipal.currentlyCovered).toBeNull()
    // A base contratada continua provada.
    expect(lot.recovery.firstCoveredDate).toMatchObject({ reason: 'not_yet_covered' })
    expect(lot.recovery.currentlyCovered).toBe(false)
    expect(lot.recovery.coverageHistoryStatus).toBe('complete')
  })

  it('leitura incompleta deixa lucro, série mensal e bases parciais e retira o ROI por cobertura', () => {
    const complete = dataset(simpleLot('L', { cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' }))
    const lot = lotOf(buildBi03AcquisitionPerformance({ ...complete, readCompleteness: 'partial' }), 'L')
    const coverage = 'missing_period_coverage_evidence'
    expect(lot.realized.incompleteReason).toBe('dataset_completeness_unproven')
    expect(lot.realized.accumulatedRealizedProfit).toMatchObject({ status: 'partial', knownValue: 50_000n, reason: coverage })
    expect(lot.realized.roiPercent).toEqual({ status: 'unavailable', value: null, reason: coverage })
    expect(lot.realized.costCoverage).toBe('partial')
    expect(lot.realized.byCompetenceMonth.map((month) => [month.realizedProfit.status, month.recognizedCost.status])).toEqual([
      ['partial', 'partial'],
    ])
    expect(lot.recovery.contractedComparableCents).toMatchObject({ status: 'partial', knownValue: 100_000n })
    expect(lot.projection.capitalInStockCents).toMatchObject({ status: 'partial', reason: 'dataset_completeness_unproven' })
    expect(lot.projection.projectedResultCents).toMatchObject({ reason: 'dataset_completeness_unproven' })
  })

  it('leitura incompleta não conclui que o lote não teve venda', () => {
    const complete = dataset(simpleLot('E', { cost: 100_000, revenue: 0, saleDate: '2026-02-10', sold: false }))
    const lot = lotOf(buildBi03AcquisitionPerformance({ ...complete, readCompleteness: 'partial' }), 'E')
    expect(lot.realized.accumulatedRealizedProfit).toMatchObject({
      status: 'unavailable',
      reason: 'missing_period_coverage_evidence',
    })
    expect(lot.recovery.firstCoveredDate).toMatchObject({ reason: 'dataset_completeness_unproven' })
  })

  it('leitura incompleta mantém percentuais, saldos e datas como apenas conhecidos', () => {
    const complete = dataset(simpleLot('L', { cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' }))
    const lot = lotOf(buildBi03AcquisitionPerformance({ ...complete, readCompleteness: 'partial' }), 'L')
    for (const metric of [
      lot.recovery.principalRemainingCents,
      lot.recovery.recoveryOverPrincipalPaidPercent,
      lot.recovery.progressOverContractedPercent,
      lot.recovery.surplusOrShortfallCents,
      lot.recovery.firstCoveredDate,
      lot.recovery.recoveryDays,
      lot.recovery.paidPrincipal.firstCoveredDate,
    ]) {
      expect(metric).toMatchObject({ status: 'partial', reason: 'dataset_completeness_unproven' })
    }
  })

  it('leitura parcial ou sem declaração não encerra nem ranqueia lote', () => {
    const complete = dataset(simpleLot('L1', { cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' }))
    const undeclared: Bi03Dataset = { ...complete, readCompleteness: undefined }
    for (const [data, completeness] of [
      [{ ...complete, readCompleteness: 'partial' as const }, 'partial'],
      [undeclared, 'not_provided'],
    ] as const) {
      const report = buildBi03AcquisitionPerformance(data)
      expect(report.datasetCompleteness).toBe(completeness)
      expect(report.closedAcquisitionIds).toEqual([])
      expect(lotOf(report, 'L1').financial.pending).toContainEqual({
        kind: 'dataset_completeness_unproven',
        amountCents: null,
        refs: [],
      })
      for (const metric of METRICS) {
        expect(report.rankings[metric].excluded).toEqual([{ acquisitionId: 'L1', reason: 'dataset_completeness_unproven' }])
      }
    }
  })

  it('lote sem unidades registradas tem estado físico sem prova e nunca entra em ranking', () => {
    const report = buildBi03AcquisitionPerformance(dataset({ acquisitions: [acquisition('Q')] }))
    expect(lotOf(report, 'Q').lifecycle).toBe('physical_state_unproven')
    expect(report.rankings.realizedProfit.excluded).toEqual([{ acquisitionId: 'Q', reason: 'physical_state_unproven' }])
  })

  it('saída sem data efetiva mantém o encerramento sem data e com justificativa', () => {
    const parts = simpleLot('D', { cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' })
    const withoutDate: Partial<Parts> = { ...parts, items: parts.items!.map((entry) => ({ ...entry, exitDate: null })) }
    const report = buildBi03AcquisitionPerformance(dataset(withoutDate))
    const lot = lotOf(report, 'D')
    expect(lot.physical).toMatchObject({ status: 'closed', closedDate: null, exitDateMissingItemIds: ['D-i1'] })
    expect(lot.closureDays).toMatchObject({ status: 'unavailable', reason: 'exit_date_missing' })
    expect(report.rankings.closureDays.excluded).toEqual([{ acquisitionId: 'D', reason: 'closure_date_unproven' }])
  })

  it('a linha do tempo não presume cobertura sem contratado comprovado', () => {
    const result = evaluateBi03CapitalTimeline({
      contractedComparableCents: null,
      principalOriginalCents: null,
      principalPayments: [{ date: '2026-01-05', amountCents: 10_000n }],
      recoveryEffects: [{ date: '2026-01-06', amountCents: 50_000n }],
    })
    expect(result.firstCoveredDate).toBeNull()
    expect(result.currentlyCovered).toBeNull()
    expect(result.timeline.map((p) => [p.covered, p.remainingToCoverCents, p.principalRemainingCents])).toEqual([
      [null, null, null],
      [null, null, null],
    ])
  })
})

describe('BI-03 · compromissos sem quitação, retenção e lacunas de leitura', () => {
  const sold = () => simpleLot('M', { cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' })

  it('custo direto sem obrigação mantém o lote aberto e qualifica só o que foi coberto', () => {
    const report = buildBi03AcquisitionPerformance({
      ...dataset(sold()),
      commitments: [
        { commitmentId: 'ce-1', kind: 'direct_cost_payment_unproven', amountCents: c(5_000), acquisitionId: 'M', saleId: null },
      ],
    })
    const lot = lotOf(report, 'M')
    expect(lot.financial.pending).toEqual([{ kind: 'direct_cost_payment_unproven', amountCents: 5_000n, refs: ['ce-1'] }])
    expect(lot.lifecycle).toBe('physically_closed_financially_open')
    for (const metric of [lot.recovery.firstCoveredDate, lot.recovery.paidPrincipal.firstCoveredDate]) {
      expect(metric).toMatchObject({ status: 'partial', reason: 'expense_payment_unproven' })
    }
  })

  it('encargo de venda em aberto e frete sem obrigação impedem o encerramento sem afetar o caixa conhecido', () => {
    const report = buildBi03AcquisitionPerformance({
      ...dataset(sold()),
      commitments: [
        { commitmentId: 'ch-1', kind: 'sale_charge_open', amountCents: c(3_000), acquisitionId: null, saleId: 'sale-M' },
        { commitmentId: 'M', kind: 'freight_payment_unproven', amountCents: c(1_000), acquisitionId: 'M', saleId: null },
      ],
    })
    const lot = lotOf(report, 'M')
    expect(lot.financial.pending.map((entry) => entry.kind)).toEqual(['freight_payment_unproven', 'sale_charge_open'])
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-02-10')
    expect(report.rankings.realizedProfit.excluded).toEqual([{ acquisitionId: 'M', reason: 'not_financially_closed' }])
  })

  it('sinal retido e confirmado vira recuperação líquida e não trava o encerramento', () => {
    const parts = merge(sold(), {
      reservations: [
        {
          reservationId: 'res-m',
          status: 'cancelled',
          itemIds: ['M-i1'],
          retentionConfirmed: true,
          releaseDate: '2026-01-25',
        },
      ],
      cash: [
        cash({ id: 'r-in', date: '2026-01-20', origin: 'reservation_receipt', amount: 10_000, reservation: 'res-m' }),
        cash({ id: 'r-out', date: '2026-01-22', origin: 'reservation_refund', amount: 4_000, reservation: 'res-m' }),
      ],
    })
    const lot = lotOf(buildBi03AcquisitionPerformance(dataset(parts)), 'M')
    expect(lot.recovery.netRecoveryCents).toBe(156_000n)
    expect(lot.recovery.returnableSignals.unresolvedAfterClosureCents).toBe(0n)
    expect(lot.lifecycle).toBe('financially_closed')
  })

  it('lacuna declarada rebaixa a leitura mesmo que o leitor a tenha marcado como completa', () => {
    const gap = { code: 'sale_receipt_without_cash', count: 1, sampleIds: ['x'] }
    const report = buildBi03AcquisitionPerformance({ ...dataset(sold()), readGaps: [gap] })
    expect(report.datasetCompleteness).toBe('partial')
    expect(report.dataQuality.readGaps).toEqual([gap])
    expect(lotOf(report, 'M').realized.roiPercent.status).toBe('unavailable')
    expect(report.rankings.realizedProfit.ranked).toEqual([])
  })
})

// -----------------------------------------------------------------------------
// Classificação do caixa e validações de entrada
// -----------------------------------------------------------------------------

describe('BI-03 · liberação do sinal convertido ou retido', () => {
  const signal = [
    cash({ id: 'sig-in', date: '2026-01-20', origin: 'reservation_receipt', amount: 10_000, reservation: 'sig' }),
    cash({ id: 'sig-out', date: '2026-01-22', origin: 'reservation_refund', amount: 4_000, reservation: 'sig' }),
  ]
  const retained = (releaseDate?: string): Bi03ReservationRecord => ({
    reservationId: 'sig',
    status: 'cancelled',
    itemIds: ['N-i1'],
    retentionConfirmed: true,
    ...(releaseDate === undefined ? {} : { releaseDate }),
  })
  const inStock = (contracted: number) =>
    simpleLot('N', { contracted, cost: contracted, revenue: 1, saleDate: '2026-02-10', sold: false })
  const build = (...groups: Partial<Parts>[]) => buildBi03AcquisitionPerformance(dataset(merge(...groups)))

  it('a cobertura começa na liberação, com o saldo líquido e as datas efetivas preservadas', () => {
    const report = build(inStock(5_000), { reservations: [retained('2026-03-15')], cash: signal })
    const lot = lotOf(report, 'N')
    for (const basis of [lot.recovery, lot.recovery.paidPrincipal]) {
      expect(available<string>(basis.firstCoveredDate)).toBe('2026-03-15')
      expect(available<number>(basis.recoveryDays)).toBe(69)
    }
    expect(lot.recovery.netRecoveryCents).toBe(6_000n)
    expect(lot.recovery.timeline.map((point) => [point.date, point.netRecoveryCents])).toEqual([
      [ACQUISITION_DATE, 0n],
      ['2026-03-15', 6_000n],
    ])
    expect(report.cashEntries.map((entry) => [entry.cashEntryId, entry.effectiveDate, entry.releaseDate])).toEqual([
      ['sig-in', '2026-01-20', '2026-03-15'],
      ['sig-out', '2026-01-22', '2026-03-15'],
    ])
    expect(lot.recovery.attributedCashEntryIds).toEqual(['sig-in', 'sig-out'])
  })

  it('devolução anterior não gera cruzamento transitório e efeito posterior fica na própria data', () => {
    const above = lotOf(build(inStock(8_000), { reservations: [retained('2026-03-15')], cash: signal }), 'N')
    expect(above.recovery.coverageHistory).toEqual([])
    expect(above.recovery.firstCoveredDate).toMatchObject({ status: 'unavailable', reason: 'not_yet_covered' })

    const later = cash({ id: 'sig-late', date: '2026-04-01', origin: 'reservation_refund', amount: 2_000, reservation: 'sig' })
    const lost = lotOf(
      build(inStock(5_000), { reservations: [retained('2026-03-15')], cash: [...signal, later] }),
      'N',
    )
    expect(lost.recovery.coverageHistory.map((step) => [step.date, step.covered])).toEqual([
      ['2026-03-15', true],
      ['2026-04-01', false],
    ])
  })

  it('reserva convertida com devolução antes da conversão soma uma única vez', () => {
    const report = build(simpleLot('N', { contracted: 10_000, cost: 10_000, revenue: 4_000, saleDate: '2026-03-01' }), {
      reservations: [{ reservationId: 'sig', status: 'converted', itemIds: ['N-i1'], releaseDate: '2026-03-01' }],
      cash: signal,
    })
    const lot = lotOf(report, 'N')
    expect(lot.recovery.netRecoveryCents).toBe(10_000n)
    expect(lot.recovery.inflowsCents).toBe(14_000n)
    expect(lot.recovery.refundsCents).toBe(4_000n)
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-03-01')
    expect(report.cashEntries).toHaveLength(3)
    expect(lot.calculation.cashEntryIds).toEqual(['cash-N-r', 'sig-in', 'sig-out'])
  })

  it('na classificação por prazo o lote fechado usa a data da liberação', () => {
    const report = build(simpleLot('N', { contracted: 8_000, cost: 8_000, revenue: 5_000, saleDate: '2026-02-10' }), {
      reservations: [retained('2026-03-15')],
      cash: signal,
    })
    expect(report.rankings.recoveryDays.ranked.map((entry) => [entry.acquisitionId, entry.value])).toEqual([['N', 69]])
  })

  it.each([
    ['ausente', undefined],
    ['posterior à data de referência', '2026-07-01'],
  ])('data de liberação %s deixa o saldo fora e declara a lacuna', (_label, releaseDate) => {
    const report = build(inStock(5_000), { reservations: [retained(releaseDate)], cash: signal })
    const lot = lotOf(report, 'N')
    expect(lot.recovery.netRecoveryCents).toBe(0n)
    expect(lot.recovery.cashIncompleteReason).toBe('reservation_release_unproven')
    for (const basis of [lot.recovery, lot.recovery.paidPrincipal]) {
      expect(basis.firstCoveredDate).toMatchObject({ status: 'unavailable', reason: 'reservation_release_unproven' })
      expect(basis.currentlyCovered).toBeNull()
    }
    expect(lot.recovery.unreleasedReservationCash).toEqual({ cashEntryIds: ['sig-in', 'sig-out'], netCents: 6_000n })
    expect(lot.recovery.attributedCashEntryIds).toEqual([])
    expect(lot.calculation.cashEntryIds).toEqual(['sig-in', 'sig-out'])
  })

  it('cobertura obtida sem o sinal fica parcial e o lote segue pendente enquanto faltar a data', () => {
    const report = build(simpleLot('N', { contracted: 8_000, cost: 8_000, revenue: 9_000, saleDate: '2026-02-10' }), {
      reservations: [retained()],
      cash: signal,
    })
    const lot = lotOf(report, 'N')
    expect(lot.recovery.netRecoveryCents).toBe(9_000n)
    expect(lot.recovery.firstCoveredDate).toMatchObject({
      status: 'partial',
      knownValue: '2026-02-10',
      reason: 'reservation_release_unproven',
    })
    expect(lot.physical.status).toBe('closed')
    expect(lot.lifecycle).toBe('physically_closed_financially_open')
    expect(lot.financial.closedDate).toBeNull()
    expect(lot.financial.pending).toEqual([
      { kind: 'reservation_release_unproven', amountCents: 6_000n, refs: ['sig'] },
    ])
    expect(report.rankings.recoveryDays.excluded).toEqual([{ acquisitionId: 'N', reason: 'not_financially_closed' }])
  })

  const soldOn = (date: string) => simpleLot('N', { contracted: 8_000, cost: 8_000, revenue: 9_000, saleDate: date })

  it('lote já encerrado fisicamente só encerra o financeiro na liberação posterior do sinal', () => {
    const report = build(soldOn('2026-02-10'), { reservations: [retained('2026-03-15')], cash: signal })
    const lot = lotOf(report, 'N')
    expect(lot.physical.closedDate).toBe('2026-02-10')
    expect(lot.lifecycle).toBe('financially_closed')
    expect(lot.financial.closedDate).toBe('2026-03-15')
    expect(available<number>(lot.closureDays)).toBe(69)
    expect(report.cashEntries.map((entry) => entry.effectiveDate)).toEqual(['2026-02-10', '2026-01-20', '2026-01-22'])

    const later = cash({ id: 'sig-late', date: '2026-04-01', origin: 'reservation_refund', amount: 2_000, reservation: 'sig' })
    const after = build(soldOn('2026-02-10'), { reservations: [retained('2026-03-15')], cash: [...signal, later] })
    expect(lotOf(after, 'N').financial.closedDate).toBe('2026-04-01')
  })

  it.each([
    ['sem data', undefined],
    ['com data posterior à venda', '2026-03-15'],
  ])('sinal integralmente devolvido e %s não segura nem adia o encerramento', (_label, releaseDate) => {
    const refunded = [
      signal[0]!,
      cash({ id: 'sig-out', date: '2026-01-22', origin: 'reservation_refund', amount: 10_000, reservation: 'sig' }),
    ]
    const report = build(soldOn('2026-02-10'), {
      reservations: [
        { reservationId: 'sig', status: 'converted', itemIds: ['N-i1'], ...(releaseDate ? { releaseDate } : {}) },
      ],
      cash: refunded,
    })
    const lot = lotOf(report, 'N')
    expect(lot.lifecycle).toBe('financially_closed')
    expect(lot.financial.closedDate).toBe('2026-02-10')
    expect(lot.financial.pending).toEqual([])
    expect(lot.recovery.cashIncompleteReason).toBeNull()
    expect(lot.recovery.netRecoveryCents).toBe(9_000n)
    expect(available<string>(lot.recovery.firstCoveredDate)).toBe('2026-02-10')
    expect(lot.recovery.unreleasedReservationCash).toEqual({ cashEntryIds: [], netCents: 0n })
  })

  it.each([
    ['com data', '2026-03-15'],
    ['sem data', undefined],
  ])('reserva compartilhada entre lotes, %s, vale para o encerramento dos dois', (_label, releaseDate) => {
    const other = simpleLot('O', { contracted: 8_000, cost: 8_000, revenue: 9_000, saleDate: '2026-02-12' })
    const report = build(soldOn('2026-02-10'), other, {
      reservations: [
        {
          reservationId: 'sig',
          status: 'converted',
          itemIds: ['N-i1', 'O-i1'],
          ...(releaseDate ? { releaseDate } : {}),
        },
      ],
      cash: [signal[0]!],
    })
    for (const id of ['N', 'O']) {
      const lot = lotOf(report, id)
      expect(lot.financial.closedDate).toBe(releaseDate ?? null)
      expect(lot.financial.pending).toEqual(
        releaseDate ? [] : [{ kind: 'reservation_release_unproven', amountCents: null, refs: ['sig'] }],
      )
    }
  })
})

describe('BI-03 · classificação do caixa e validações', () => {
  it('lançamentos sem origem comprovada ou divergentes ficam à parte com motivo tipado', () => {
    const data = dataset({
      acquisitions: [acquisition('A')],
      obligations: [principal('A', 100_000, [{ date: ACQUISITION_DATE, amount: 100_000 }])],
      exchanges: [
        { exchangeId: 'x-null', exchangeDate: '2026-02-01', originAcquisitionId: null, deliveredItemIds: [], receivedItemIds: [] },
      ],
      cash: [
        cash({ id: 'boot-null', date: '2026-02-01', origin: 'exchange_boot_receipt', amount: 1_000, exchange: 'x-null' }),
        cash({ id: 'boot-unknown', date: '2026-02-01', origin: 'exchange_boot_receipt', amount: 1_000, exchange: 'x-missing' }),
        cash({ id: 'sale-missing', date: '2026-02-01', origin: 'sale_receipt', amount: 1_000, sale: 'nao-existe' }),
        cash({ id: 'wrong-dir', date: '2026-02-01', origin: 'sale_receipt', amount: 1_000, direction: 'outflow', sale: 'x' }),
        cash({ id: 'dup', date: '2026-02-01', origin: 'sale_receipt', amount: 1_000, sale: 'x' }),
        cash({ id: 'dup', date: '2026-02-02', origin: 'sale_receipt', amount: 1_000, sale: 'x' }),
        cash({ id: 'pay-orphan', date: '2026-01-05', origin: 'acquisition_supplier', amount: 100_000, acquisition: 'A' }),
        cash({ id: 'future', date: '2026-12-01', origin: 'sale_receipt', amount: 1_000, sale: 'x' }),
      ],
    })
    const result = classifyBi03CashEntries(data, '2026-06-30')
    const byId = new Map(result.entries.map((entry) => [entry.cashEntryId, entry]))
    expect(byId.get('boot-null')).toMatchObject({ status: 'unattributed', reason: 'exchange_origin_not_proven' })
    expect(byId.get('boot-unknown')).toMatchObject({ status: 'unattributed', reason: 'exchange_origin_not_proven' })
    expect(byId.get('sale-missing')).toMatchObject({ status: 'unattributed', reason: 'cash_origin_not_in_dataset' })
    expect(byId.get('wrong-dir')).toMatchObject({ status: 'excluded', reason: 'unexpected_cash_direction' })
    expect(byId.get('dup')).toMatchObject({ status: 'excluded', reason: 'conflicting_duplicate_cash_entry' })
    expect(result.conflictingCashEntryIds).toEqual(['dup'])
    expect(byId.get('future')).toMatchObject({ status: 'excluded', reason: 'future_dated_event' })
    expect(byId.get('pay-orphan')).toMatchObject({ status: 'attributed', role: 'principal_payment' })
    const report = buildBi03AcquisitionPerformance(data)
    expect(report.dataQuality.principalCashWithoutSettlementIds).toEqual(['pay-orphan'])
    expect(report.dataQuality.conflictingCashEntryIds).toEqual(['dup'])
  })

  it('valida empresa, recorte, aquisição repetida e dinheiro inválido', () => {
    const base = dataset(simpleLot('A', { cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' }))
    expect(() => buildBi03AcquisitionPerformance({ ...base, operational: { ...base.operational, companyId: OTHER_COMPANY } })).toThrow(/outra empresa/)
    expect(() => buildBi03AcquisitionPerformance(base, { acquiredFrom: '2026-02-30' })).toThrow(RangeError)
    expect(() => buildBi03AcquisitionPerformance(base, { acquiredFrom: '2026-03-01', acquiredTo: '2026-02-01' })).toThrow(/início do recorte/)
    expect(() => buildBi03AcquisitionPerformance({ ...base, acquisitions: [...base.acquisitions, ...base.acquisitions] })).toThrow(/repetida/)
    expect(() =>
      buildBi03AcquisitionPerformance({
        ...base,
        obligations: [{ ...base.obligations[0]!, originalAmountCents: -5 as unknown as MoneyCents }],
      }),
    ).toThrow(/obl-A/)
  })

  it('é determinística e não altera o conjunto de dados recebido', () => {
    const base = dataset(
      merge(
        simpleLot('L2', { contracted: 400_000, cost: 400_000, revenue: 480_000, saleDate: '2026-03-20' }),
        simpleLot('L1', { contracted: 100_000, cost: 100_000, revenue: 150_000, saleDate: '2026-02-10' }),
      ),
    )
    const snapshot = serialize(base)
    const first = buildBi03AcquisitionPerformance(base)
    const second = buildBi03AcquisitionPerformance(base)
    expect(serialize(base)).toBe(snapshot)
    expect(serialize(first)).toBe(serialize(second))
    expect(first.lots.map((lot) => lot.acquisitionId)).toEqual(['L1', 'L2'])
  })
})

it('mantém no lucro inclusive o lote encerrado fora do recorte', () => {
  const options = { cost: 100000, revenue: 120000, saleDate: '2026-02-14' }
  const input = dataset(merge(simpleLot('A', options), simpleLot('B', options)))
  const filtered = buildBi03AcquisitionPerformance(input, { acquisitionIds: ['A'] })
  expect(filtered.lotProfit).toEqual(buildBi03AcquisitionPerformance(input).lotProfit)
  expect(filtered.lotProfit.entries).toHaveLength(2)
  expect(filtered.lotProfit.months[0]?.profitCents).toBe(40000n)
})
