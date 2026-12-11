// Dados sintéticos, usados somente nos testes e na verificação visual. Nunca importar em produção.
import { parseMoneyCents, type MoneyCents } from '../../domain/contracts'
import {
  evaluateExchangeBreakdown,
  type ExchangeBreakdown,
  type ExchangeScopeGuardIssue,
} from '../../domain/exchanges'
import type {
  ConfirmExchangeInput,
  ConfirmExchangeResult,
  EligibleExchangeItemsByIdsResult,
  ExchangeDetail,
  ExchangeListPage,
  ExchangeReviewSnapshot,
  ExchangeSummary,
  ExchangeTotalsSummary,
  ReviewExchangeInput,
  ReviewedExchangeDeliveredItem,
} from '../../exchanges/types'
import type { InventoryListItem } from '../../inventory/types'

export const cents = (value: number): MoneyCents => parseMoneyCents(value)
export const NETWORK = { ok: false as const, code: 'network' as const, message: 'Resposta perdida.' }

export function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

export interface UnitSpec {
  readonly id: string
  readonly sku: string
  readonly version?: number
  readonly cost?: number | null
  readonly direct?: number
  readonly acquisition?: string | null
  readonly entryDate?: string | null
}

/** Duas unidades da mesma compra (CA-09): custo combinado de R$ 1.500,00. */
export const CATALOG: readonly UnitSpec[] = [
  { id: 'item-gpu-a', sku: 'GPU-A', version: 4, cost: 100000, acquisition: 'acq-1' },
  { id: 'item-psu-a', sku: 'PSU-A', version: 2, cost: 50000, acquisition: 'acq-1' },
  { id: 'item-ssd-x', sku: 'SSD-X', version: 7, cost: 30000, direct: 2500, acquisition: 'acq-2' },
  { id: 'item-cpu-n', sku: 'CPU-N', version: 1, cost: 100000, acquisition: null },
]

export function inventoryRow(spec: UnitSpec): InventoryListItem {
  const cost = spec.cost === undefined ? 60000 : spec.cost
  const acquisition = spec.acquisition === undefined ? 'acq-1' : spec.acquisition
  return {
    item: {
      id: spec.id,
      company_id: 'comp-1',
      origin_acquisition_id: acquisition,
      sku: spec.sku,
      category: 'GPU',
      title: `Peça sintética ${spec.sku}`,
      brand: null,
      model: null,
      serial_number: null,
      condition: 'used',
      operational_status: 'available',
      entry_date: spec.entryDate === undefined ? '2026-11-06' : spec.entryDate,
      currency_code: 'BRL',
      allocated_cost_cents: cost === null ? null : cents(cost),
      listed_price_cents: cents(95000),
      notes: null,
      recorded_by_source: 'user',
      created_by: null,
      recorded_at: '2026-11-06T12:00:00Z',
      updated_at: '2026-11-06T12:00:00Z',
      version: spec.version ?? 1,
    },
    origin: acquisition
      ? {
          acquisitionId: acquisition,
          title: `Compra ${acquisition}`,
          acquisitionType: 'lot',
          competenceDate: '2026-11-01',
          contractedAmountCents: cents(150000),
        }
      : null,
    costState: cost === null ? 'unknown' : 'allocated',
    directCostCents: cents(spec.direct ?? 0),
    isPhysical: true,
    isAvailable: true,
    ageState: 'known',
    ageDays: 10,
  } as InventoryListItem
}

export const catalogRows = () => CATALOG.map(inventoryRow)

export function byIds(
  ids: readonly string[],
  extra: Partial<Record<string, EligibleExchangeItemsByIdsResult['ineligibleItems'][number]>> = {},
): EligibleExchangeItemsByIdsResult {
  const items: InventoryListItem[] = []
  const ineligibleItems: EligibleExchangeItemsByIdsResult['ineligibleItems'][number][] = []
  for (const id of ids) {
    const blocked = extra[id]
    const spec = CATALOG.find((candidate) => candidate.id === id)
    if (blocked) {
      ineligibleItems.push(blocked)
    } else if (spec) {
      items.push(inventoryRow(spec))
    } else {
      ineligibleItems.push({
        itemId: id,
        sku: null,
        title: null,
        operationalStatus: null,
        reason: 'not_found',
        pendingDecisionId: null,
        message: 'Unidade não encontrada na empresa selecionada',
      })
    }
  }
  return { businessDate: '2026-12-11', timezone: 'America/Sao_Paulo', items, ineligibleItems }
}

/** Revisão autoritativa sintética: usa o mesmo domínio que o servidor reutiliza. */
export function reviewSnapshotFor(
  input: ReviewExchangeInput,
  versions: Readonly<Record<string, number>> = {},
): ExchangeReviewSnapshot {
  const delivered: ReviewedExchangeDeliveredItem[] = input.deliveredItems.map((line) => {
    const spec = CATALOG.find((candidate) => candidate.id === line.itemId)!
    const currentVersion = versions[line.itemId] ?? spec.version ?? 1
    const allocated = spec.cost === undefined ? 60000 : spec.cost
    const direct = spec.direct ?? 0
    return {
      itemId: spec.id,
      sku: spec.sku,
      title: `Peça sintética ${spec.sku}`,
      category: 'GPU',
      condition: 'used',
      operationalStatus: 'available',
      currentVersion,
      versionMatchesExpected: line.expectedVersion === undefined || line.expectedVersion === currentVersion,
      originAcquisition:
        spec.acquisition === null
          ? null
          : {
              acquisitionId: spec.acquisition ?? 'acq-1',
              title: `Compra ${spec.acquisition ?? 'acq-1'}`,
              acquisitionType: 'lot',
              competenceDate: '2026-11-01',
              contractedAmountCents: cents(150000),
            },
      priorOriginExchangeId: null,
      priorChainDepth: 0,
      itemEntryDate: spec.entryDate === undefined ? '2026-11-06' : spec.entryDate,
      allocatedCostCents: allocated === null ? null : cents(allocated),
      directCostCents: cents(direct),
      directCostEntryCount: direct > 0 ? 1 : 0,
      originCostBasisCents: allocated === null ? null : cents(allocated + direct),
      listedPriceCents: cents(95000),
      agreedValueCents: line.agreedValueCents,
      eligible: true,
      ineligibilityReason: null,
    }
  })

  const result = evaluateExchangeBreakdown({
    exchangeDate: input.exchangeDate,
    businessDate: '2026-12-11',
    allocationMode: input.allocationMode,
    deliveredItems: delivered.map((item, index) => ({
      itemId: item.itemId,
      originAcquisitionId: item.originAcquisition?.acquisitionId ?? null,
      entryDate: item.itemEntryDate,
      allocatedCostCents: item.allocatedCostCents,
      directCostCents: item.directCostCents,
      agreedValueCents: input.deliveredItems[index]!.agreedValueCents,
    })),
    receivedItems: input.receivedItems.map((line) => ({
      agreedValueCents: line.agreedValueCents,
      initialOperationalStatus: line.initialOperationalStatus,
      manualAllocatedOriginCostCents: line.manualAllocatedOriginCostCents,
      manualAllocatedBootReceivedCents: line.manualAllocatedBootReceivedCents,
    })),
    boot: input.boot as never,
  })

  const breakdown: ExchangeBreakdown | null = result.ok ? result.breakdown : null
  const issues: readonly ExchangeScopeGuardIssue[] = result.ok ? [] : result.issues
  return {
    companyId: input.companyId,
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    reviewedAt: '2026-12-11T15:00:00Z',
    canConfirm: result.ok,
    deliveredItems: delivered,
    receivedItems: input.receivedItems.map((line, index) => {
      const allocation = breakdown?.receivedAllocations[index]
      return {
        lineIndex: index,
        sku: line.sku,
        skuAvailable: true,
        conflictingItemId: null,
        duplicateSkuInDraft: false,
        category: line.category,
        title: line.title,
        condition: line.condition,
        initialOperationalStatus: line.initialOperationalStatus,
        agreedValueCents: line.agreedValueCents,
        listedPriceCents: line.listedPriceCents ?? null,
        allocatedOriginCostCents: allocation?.allocatedOriginCostCents ?? null,
        allocatedBootReceivedCents: allocation?.allocatedBootReceivedCents ?? null,
        carriedCostBasisCents: allocation?.carriedCostBasisCents ?? null,
      }
    }),
    breakdown,
    blockingIssues: issues,
  }
}

export function confirmResult(input: ConfirmExchangeInput, replayed = false): ConfirmExchangeResult {
  const origin = input.deliveredItems.reduce((sum, line) => {
    const spec = CATALOG.find((candidate) => candidate.id === line.itemId)!
    return sum + (spec.cost ?? 0) + (spec.direct ?? 0)
  }, 0)
  const boot = input.boot.kind === 'received_now' ? input.boot.amountCents : 0
  return {
    replayed,
    executionId: 'exec-1',
    exchangeId: 'exch-new',
    status: 'confirmed',
    originScope: 'single_origin',
    originTraceabilityKind: 'acquisition',
    allocationMode: input.allocationMode,
    allocationConfirmedByUser: true,
    version: 1,
    exchangeDate: input.exchangeDate,
    deliveredItems: input.deliveredItems.map((line) => ({
      itemId: line.itemId,
      sku: CATALOG.find((candidate) => candidate.id === line.itemId)?.sku ?? line.itemId,
      versionBefore: line.expectedVersion,
      versionAfter: line.expectedVersion + 1,
      previousStatus: 'available',
      newStatus: 'traded',
      tradedOutEventId: `out-${line.itemId}`,
      originAcquisitionId: null,
      originCostBasisCents: line.expectedOriginCostBasisCents ?? cents(0),
      agreedValueCents: line.agreedValueCents,
    })),
    receivedItems: input.receivedItems.map((line, index) => ({
      itemId: `new-${index}`,
      sku: line.sku,
      version: 1,
      operationalStatus: line.initialOperationalStatus,
      tradedInEventId: `in-${index}`,
      originAcquisitionId: null,
      originExchangeId: 'exch-new',
      chainDepth: 1,
      allocatedOriginCostCents: line.allocatedOriginCostCents ?? cents(0),
      allocatedBootReceivedCents: line.allocatedBootReceivedCents ?? cents(0),
      carriedCostBasisCents: cents(0),
      agreedValueCents: line.agreedValueCents,
      listedPriceCents: line.listedPriceCents ?? null,
    })),
    boot: {
      kind: input.boot.kind,
      amountCents: cents(boot),
      effectiveDate: input.boot.kind === 'received_now' ? input.boot.effectiveDate : null,
      cashEntryId: input.boot.kind === 'received_now' ? 'cash-boot-1' : null,
      paymentMethod: null,
    },
    originCostBasisTotalCents: cents(origin),
    carriedCostBasisTotalCents: cents(origin - boot),
    cashInflowCents: cents(boot),
    recoveryDeltaOnExchangeCents: cents(boot),
    remainingCostToRecoverCents: cents(origin - boot),
    recognizedRevenueOnExchangeCents: cents(0),
    recognizedProfitOnExchangeCents: 0 as never,
    deliveredAgreedTotalCents: cents(0),
    receivedAgreedTotalCents: cents(0),
    agreedBalanceDifferenceCents: 0 as never,
    recordedAt: '2026-12-11T15:01:00Z',
  } as ConfirmExchangeResult
}

export function exchangeTotals(patch: Partial<ExchangeTotalsSummary> = {}): ExchangeTotalsSummary {
  return {
    totalCount: 1,
    withBootCount: 1,
    withoutBootCount: 0,
    inStockCount: 1,
    partiallyResoldCount: 0,
    fullyResoldCount: 0,
    exitedNonSaleCount: 0,
    originCostBasisTotalCents: 150000n,
    bootReceivedTotalCents: 55000n,
    carriedCostBasisTotalCents: 95000n,
    deliveredAgreedTotalCents: 180000n,
    receivedAgreedTotalCents: 180000n,
    accumulatedRealizedProfitTotalCents: 0n,
    ...patch,
  }
}

export function exchangeSummary(patch: Partial<ExchangeSummary> = {}): ExchangeSummary {
  return {
    id: 'exch-1',
    companyId: 'comp-1',
    status: 'confirmed',
    originScope: 'single_origin',
    originTraceabilityKind: 'acquisition',
    allocationMode: 'proportional',
    allocationConfirmedByUser: true,
    version: 1,
    exchangeDate: '2026-12-05',
    counterpartyName: 'Contraparte Sintética',
    counterpartyContact: null,
    currencyCode: 'BRL',
    originAcquisitionId: 'acq-1',
    originAcquisitionTitle: 'Compra acq-1',
    deliveredItemCount: 2,
    deliveredItemSkus: ['GPU-A', 'PSU-A'],
    receivedItemCount: 2,
    receivedItemSkus: ['GPU-B', 'PSU-B'],
    originCostBasisTotalCents: cents(150000),
    bootKind: 'received_now',
    bootReceivedCents: cents(55000),
    bootEffectiveDate: '2026-12-07',
    carriedCostBasisTotalCents: cents(95000),
    deliveredAgreedTotalCents: cents(180000),
    receivedAgreedTotalCents: cents(180000),
    agreedBalanceDifferenceCents: 55000 as never,
    recognizedRevenueOnExchangeCents: cents(0),
    recognizedProfitOnExchangeCents: 0 as never,
    recoveryDeltaOnExchangeCents: cents(55000),
    remainingCostToRecoverCents: cents(95000),
    resoldUnitCount: 0,
    inStockUnitCount: 2,
    accumulatedRealizedProfitCents: 0n,
    resaleStatus: 'in_stock',
    evidenceSummary: null,
    notes: null,
    createdBy: null,
    actorSource: 'user',
    recordedAt: '2026-12-05T12:00:00Z',
    updatedAt: '2026-12-05T12:00:00Z',
    ...patch,
  } as ExchangeSummary
}

export function exchangesPage(patch: Partial<ExchangeListPage> = {}): ExchangeListPage {
  return {
    companyId: 'comp-1',
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    totals: exchangeTotals(),
    filteredTotalCount: 1,
    limit: 25,
    offset: 0,
    hasMore: false,
    items: [exchangeSummary()],
    ...patch,
  }
}

export function exchangeDetail(patch: Partial<ExchangeDetail> = {}): ExchangeDetail {
  const base: ExchangeDetail = {
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    exchange: exchangeSummary(),
    deliveredLines: [
      {
        id: 'dl-1',
        exchangeId: 'exch-1',
        lineOrder: 1,
        itemId: 'item-gpu-a',
        sku: 'GPU-A',
        title: 'Peça sintética GPU-A',
        category: 'GPU',
        condition: 'used',
        operationalStatusBefore: 'available',
        operationalStatusAfter: 'traded',
        itemVersionBefore: 4,
        itemVersionAfter: 5,
        tradedOutEventId: 'ev-1',
        originAcquisitionId: 'acq-1',
        originAcquisitionTitle: 'Compra acq-1',
        originAcquisitionCompetenceDate: '2026-11-01',
        priorOriginExchangeId: null,
        priorChainDepth: 0,
        itemEntryDate: '2026-11-06',
        allocatedCostCents: cents(100000),
        directCostCents: cents(0),
        directCostEntryCount: 0,
        originCostBasisCents: cents(100000),
        listedPriceCents: null,
        agreedValueCents: cents(120000),
      },
    ],
    receivedLines: [
      {
        id: 'rl-1',
        exchangeId: 'exch-1',
        lineOrder: 1,
        itemId: 'item-gpu-b',
        sku: 'GPU-B',
        title: 'Peça sintética GPU-B',
        category: 'GPU',
        brand: null,
        model: null,
        serialNumber: null,
        condition: 'used',
        initialOperationalStatus: 'available',
        currentOperationalStatus: 'sold',
        currentItemVersion: 3,
        tradedInEventId: 'ev-2',
        originAcquisitionId: 'acq-1',
        originAcquisitionTitle: 'Compra acq-1',
        originAcquisitionCompetenceDate: '2026-11-01',
        chainDepth: 1,
        entryDate: '2026-12-05',
        allocatedOriginCostCents: cents(133333),
        allocatedBootReceivedCents: cents(48889),
        carriedCostBasisCents: cents(84444),
        agreedValueCents: cents(160000),
        listedPriceCents: null,
        postTradeDirectCostCents: cents(0),
        resaleStatus: 'resold',
        resaleSaleId: 'sale-1',
        resaleDeliveryDate: '2027-01-09',
        resaleCompetenceYear: 2027,
        resaleCompetenceMonth: 1,
        resaleNetRevenueCents: 170000 as never,
        resaleProfitCents: 85556 as never,
        notes: null,
      },
    ],
    bootSettlement: {
      kind: 'received_now',
      amountCents: cents(55000),
      effectiveDate: '2026-12-07',
      cashEntryId: 'cash-boot-1',
      paymentMethod: 'pix',
      reconciliationStatus: 'unreconciled',
      notes: null,
      recordedAt: '2026-12-05T12:00:00Z',
    },
    originAllocations: [
      {
        traceabilityKind: 'acquisition',
        originAcquisitionId: 'acq-1',
        originAcquisitionTitle: 'Compra acq-1',
        originAcquisitionCompetenceDate: '2026-11-01',
        originDeliveredItemId: null,
        originDeliveredItemSku: null,
        shareBasisPoints: 10000,
        originCostBasisCents: cents(150000),
        carriedCostBasisCents: cents(95000),
      },
    ],
    lineage: {
      companyId: 'comp-1',
      businessDate: '2026-12-11',
      timezone: 'America/Sao_Paulo',
      rootAcquisition: null,
      nodes: [
        {
          itemId: 'item-gpu-b',
          sku: 'GPU-B',
          title: 'Peça sintética GPU-B',
          category: 'GPU',
          condition: 'used',
          operationalStatus: 'sold',
          chainDepth: 1,
          entryDate: '2026-12-05',
          originAcquisitionId: 'acq-1',
          originExchangeId: 'exch-1',
          allocatedCostCents: cents(84444),
          directCostCents: cents(0),
          totalCostCents: cents(84444),
          resaleSaleId: 'sale-1',
          resaleDeliveryDate: '2027-01-09',
          resaleProfitCents: 85556 as never,
        },
      ],
      edges: [],
      cashEvents: [
        {
          cashEntryId: 'cash-boot-1',
          kind: 'exchange_boot_receipt',
          sourceId: 'exch-1',
          relatedItemIds: ['item-gpu-b'],
          attributionScope: 'exchange_lineage_only',
          effectiveDate: '2026-12-07',
          amountCents: cents(55000),
          paymentMethod: 'pix',
          reconciliationStatus: 'unreconciled',
        },
        {
          cashEntryId: 'cash-sale-1',
          kind: 'sale_receipt',
          sourceId: 'sale-1',
          relatedItemIds: ['item-gpu-b'],
          attributionScope: 'exchange_lineage_only',
          effectiveDate: '2027-01-09',
          amountCents: cents(100000),
          paymentMethod: 'pix',
          reconciliationStatus: 'unreconciled',
        },
        {
          cashEntryId: 'cash-sale-2',
          kind: 'sale_receipt',
          sourceId: 'sale-1',
          relatedItemIds: ['item-gpu-b'],
          attributionScope: 'exchange_lineage_only',
          effectiveDate: '2027-02-09',
          amountCents: cents(70000),
          paymentMethod: 'pix',
          reconciliationStatus: 'unreconciled',
        },
        {
          cashEntryId: 'cash-kit-1',
          kind: 'sale_receipt',
          sourceId: 'sale-kit',
          relatedItemIds: ['item-psu-b'],
          attributionScope: 'shared_kit_sale',
          effectiveDate: '2027-02-15',
          amountCents: cents(22500),
          paymentMethod: 'pix',
          reconciliationStatus: 'unreconciled',
        },
      ],
      summary: {
        hopCount: 1,
        rootOriginCostCents: cents(150000),
        cumulativeDirectCostsCents: 0n,
        totalCapitalBasisCents: 150000n,
        totalBootCashReceivedCents: 55000n,
        totalSaleCashCollectedCents: 170000n,
        sharedKitSaleCashCollectedCents: 22500n,
        hasSharedKitSaleCashEvents: true,
        totalCashCollectedCents: 225000n,
        currentInStockCarriedCostTotalCents: 10556n,
        accumulatedRealizedProfitCents: 85556n,
        realizedProfitByMonth: [
          { competenceYear: 2027, competenceMonth: 1, resoldItemCount: 1, realizedProfitCents: 85556n },
        ],
        isChainClosed: false,
        definitiveInvestmentRecoveryMetricStatus: 'pending_d22_approval',
      },
    },
    downstreamResales: [
      {
        saleId: 'sale-1',
        saleLineId: 'sl-1',
        receivedItemId: 'item-gpu-b',
        receivedItemSku: 'GPU-B',
        deliveryDate: '2027-01-09',
        competenceYear: 2027,
        competenceMonth: 1,
        chargedAmountCents: cents(170000),
        netRevenueAmountCents: 170000 as never,
        allocatedOriginCostCents: cents(133333),
        allocatedBootReceivedCents: cents(48889),
        carriedCostBasisCents: cents(84444),
        postTradeDirectCostCents: cents(0),
        totalCostCents: cents(84444),
        profitCents: 85556 as never,
        saleLineCount: 2,
        saleIncludesExternalItems: true,
        saleCashReceiptCount: 2,
        saleCashCollectedCents: cents(170000),
        saleReceivableRemainingCents: cents(0),
      },
      {
        saleId: 'sale-1',
        saleLineId: 'sl-2',
        receivedItemId: 'item-psu-b',
        receivedItemSku: 'PSU-B',
        deliveryDate: '2027-01-09',
        competenceYear: 2027,
        competenceMonth: 1,
        chargedAmountCents: cents(20000),
        netRevenueAmountCents: 20000 as never,
        allocatedOriginCostCents: cents(16667),
        allocatedBootReceivedCents: cents(6111),
        carriedCostBasisCents: cents(10556),
        postTradeDirectCostCents: cents(0),
        totalCostCents: cents(10556),
        profitCents: 9444 as never,
        saleLineCount: 2,
        saleIncludesExternalItems: true,
        saleCashReceiptCount: 2,
        saleCashCollectedCents: cents(170000),
        saleReceivableRemainingCents: cents(0),
      },
    ],
    postConfirmationAdjustmentStatus: 'pending_d07_approval',
  }
  return { ...base, ...patch } as ExchangeDetail
}
