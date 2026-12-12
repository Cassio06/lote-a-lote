import { describe, expect, it } from 'vitest'
import { evaluateStockAgingAlerts, type StockAgingAlertCandidate, type StockAlertListCounts } from '../alerts'
import { parseMoneyCents, type MoneyCents } from '../domain/contracts'
import type { SignedMoneyCents } from '../domain/sales'
import type { FinancialOverview } from '../finance/types'
import type { InventoryTotals } from '../inventory/types'
import type { OpeningStateSnapshot, PersistedOpeningState } from '../migration/openingTypes'
import type { ReservationTotalsSummary } from '../reservations/types'
import type { SaleTotalsSummary } from '../sales/types'
import {
  BI04_CONTRACT_VERSION,
  BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
  buildBi04BusinessPosition,
  type Bi04PositionComponentsSnapshot,
  BI04_EXPORT_SCHEMA_VERSION,
  Bi04ValidationError,
  buildBi02Rankings,
  buildBi03AcquisitionPerformance,
  buildBi04DashboardReport,
  buildBi04ExportDocument,
  buildLegacyMonthlyAnalytics,
  buildOperationalMonthlyAnalytics,
  evaluateBi04ReconciledIntersection,
  sanitizeCsvCell,
  serializeBi04ExportToCsv,
  serializeBi04ExportToJson,
  type Bi02OperationalDataset,
  type Bi03Dataset,
  type Bi04ReconciledEvidenceInput,
  normalizeBi04Filters,
  type Bi04DashboardQuery,
  type Bi04HistoricalEquitySnapshot,
  type OperationalAnalyticsDataset,
  type OperationalSaleUnitRecord,
} from './index'

const COMPANY_A = '11111111-1111-4111-8111-111111111111'
const COMPANY_B = '22222222-2222-4222-8222-222222222222'
const TZ = 'America/Sao_Paulo'

function c(value: number): MoneyCents {
  return parseMoneyCents(value)
}

function signed(value: number): SignedMoneyCents {
  return parseMoneyCents(value, { allowNegative: true })
}

// =============================================================================
// Fábricas sintéticas (reutilizando os domínios reais BI-01/02/03 e ALT-01)
// =============================================================================

function makeSaleUnit(over: Partial<OperationalSaleUnitRecord> = {}): OperationalSaleUnitRecord {
  return {
    saleId: 'sale-1',
    saleLineId: 'line-1',
    itemId: 'item-1',
    sku: 'GPU-001',
    title: 'RTX 4060 8GB',
    category: 'GPU',
    condition: 'used',
    itemCycleNumber: 1,
    deliveryDate: '2026-03-10',
    competenceYear: 2026,
    competenceMonth: 3,
    salesChannel: 'olx',
    originAcquisitionId: 'acq-1',
    originAcquisitionTitle: 'Lote Março',
    originAcquisitionCompetenceDate: '2026-03-01',
    originExchangeId: null,
    grossAmountCents: c(100_000),
    discountAmountCents: c(0),
    chargedAmountCents: c(100_000),
    feeAmountCents: c(0),
    sellerFreightAmountCents: c(0),
    netRevenueAmountCents: signed(100_000),
    costState: 'known',
    costOrigin: 'acquisition_allocation',
    allocatedCostCents: c(60_000),
    directCostCents: c(0),
    totalCostCents: c(60_000),
    profitCents: signed(40_000),
    ...over,
  }
}

function makeOperationalBi01Dataset(): OperationalAnalyticsDataset {
  return {
    companyId: COMPANY_A,
    businessDate: '2026-05-05',
    timezone: TZ,
    saleUnits: [
      makeSaleUnit({
        saleId: 'sale-mar-1',
        saleLineId: 'line-mar-1',
        itemId: 'item-mar-1',
        deliveryDate: '2026-03-12',
        competenceYear: 2026,
        competenceMonth: 3,
        chargedAmountCents: c(100_000),
        netRevenueAmountCents: signed(100_000),
        allocatedCostCents: c(60_000),
        totalCostCents: c(60_000),
        profitCents: signed(40_000),
      }),
      makeSaleUnit({
        saleId: 'sale-apr-1',
        saleLineId: 'line-apr-1',
        itemId: 'item-apr-1',
        sku: 'CPU-001',
        title: 'Ryzen 5 5600',
        category: 'CPU',
        deliveryDate: '2026-04-18',
        competenceYear: 2026,
        competenceMonth: 4,
        originAcquisitionId: 'acq-2',
        originAcquisitionTitle: 'Lote Abril',
        originAcquisitionCompetenceDate: '2026-04-01',
        chargedAmountCents: c(80_000),
        netRevenueAmountCents: signed(80_000),
        allocatedCostCents: c(50_000),
        totalCostCents: c(50_000),
        profitCents: signed(30_000),
      }),
      makeSaleUnit({
        saleId: 'sale-may-1',
        saleLineId: 'line-may-1',
        itemId: 'item-may-1',
        sku: 'GPU-002',
        title: 'RTX 4070',
        category: 'GPU',
        deliveryDate: '2026-05-02',
        competenceYear: 2026,
        competenceMonth: 5,
        originAcquisitionId: 'acq-2',
        originAcquisitionTitle: 'Lote Abril',
        originAcquisitionCompetenceDate: '2026-04-01',
        chargedAmountCents: c(200_000),
        netRevenueAmountCents: signed(200_000),
        allocatedCostCents: c(150_000),
        totalCostCents: c(150_000),
        profitCents: signed(50_000),
      }),
    ],
    generalExpensesReference: [
      {
        obligationId: 'exp-mar-1',
        competenceDate: '2026-03-20',
        competenceYear: 2026,
        competenceMonth: 3,
        amountCents: c(5_000),
        description: 'Energia bancada',
      },
    ],
    cashEntries: [
      {
        cashEntryId: 'cash-1',
        effectiveDate: '2026-04-20',
        direction: 'inflow',
        origin: 'sale_receipt',
        amountCents: c(80_000),
        originSaleId: 'sale-apr-1',
      },
    ],
    periodClosings: [
      {
        competenceYear: 2026,
        competenceMonth: 3,
        source: 'operational',
        closingStatus: 'closed',
        declaredCoverage: 'complete',
        closedAt: '2026-04-02T12:00:00Z',
        zeroActivityVerified: false,
        generalExpensesCoverageAttested: true,
        validationStatus: 'valid',
      },
      {
        competenceYear: 2026,
        competenceMonth: 4,
        source: 'operational',
        closingStatus: 'closed',
        declaredCoverage: 'complete',
        closedAt: '2026-05-02T12:00:00Z',
        zeroActivityVerified: false,
        generalExpensesCoverageAttested: false,
        validationStatus: 'valid',
      },
      {
        competenceYear: 2026,
        competenceMonth: 5,
        source: 'operational',
        closingStatus: 'open_partial',
        declaredCoverage: 'partial',
        closedAt: null,
        zeroActivityVerified: false,
      },
    ],
  }
}

function makeBi02OperationalDataset(
  coverageDeclared: 'complete' | 'partial' | 'missing' = 'complete',
): Bi02OperationalDataset {
  const units: OperationalSaleUnitRecord[] = [
    makeSaleUnit({
      saleId: 's1',
      saleLineId: 'l1',
      itemId: 'i1',
      category: 'GPU',
      deliveryDate: '2026-03-05',
      competenceYear: 2026,
      competenceMonth: 3,
      chargedAmountCents: c(100_000),
      netRevenueAmountCents: signed(100_000),
      allocatedCostCents: c(60_000),
      totalCostCents: c(60_000),
      profitCents: signed(40_000),
    }),
    makeSaleUnit({
      saleId: 's2',
      saleLineId: 'l2',
      itemId: 'i2',
      category: 'GPU',
      deliveryDate: '2026-03-10',
      competenceYear: 2026,
      competenceMonth: 3,
      chargedAmountCents: c(100_000),
      netRevenueAmountCents: signed(100_000),
      allocatedCostCents: c(60_000),
      totalCostCents: c(60_000),
      profitCents: signed(40_000),
    }),
    makeSaleUnit({
      saleId: 's3',
      saleLineId: 'l3',
      itemId: 'i3',
      category: 'GPU',
      deliveryDate: '2026-04-12',
      competenceYear: 2026,
      competenceMonth: 4,
      chargedAmountCents: c(120_000),
      netRevenueAmountCents: signed(120_000),
      allocatedCostCents: c(70_000),
      totalCostCents: c(70_000),
      profitCents: signed(50_000),
    }),
    // Categoria RAM com apenas 1 unidade (abaixo da amostra mínima 3 para médias/percentuais)
    makeSaleUnit({
      saleId: 's4',
      saleLineId: 'l4',
      itemId: 'i4',
      sku: 'RAM-001',
      title: 'DDR4 16GB',
      category: 'RAM',
      deliveryDate: '2026-04-15',
      competenceYear: 2026,
      competenceMonth: 4,
      chargedAmountCents: c(30_000),
      netRevenueAmountCents: signed(30_000),
      allocatedCostCents: c(20_000),
      totalCostCents: c(20_000),
      profitCents: signed(10_000),
    }),
  ]

  return {
    companyId: COMPANY_A,
    timezone: TZ,
    coverage: { declared: coverageDeclared },
    saleFacts: units.map((unit, idx) => ({
      companyId: COMPANY_A,
      unit,
      taxonomy: {
        category: unit.category,
        brand: unit.category === 'GPU' ? 'NVIDIA' : 'Corsair',
        model: unit.title,
        condition: unit.condition,
        capacity: null,
        vram: null,
        revision: null,
        originalTitle: unit.title,
        alias: null,
      },
      entry: {
        date: idx === 0 ? '2026-03-01' : idx === 1 ? '2026-03-04' : '2026-04-01',
        precision: 'exact_date',
        basis: 'cycle_entry',
      },
    })),
  }
}

function makeBi03Dataset(completeness: 'complete' | 'partial' = 'complete'): Bi03Dataset {
  return {
    companyId: COMPANY_A,
    businessDate: '2026-05-05',
    timezone: TZ,
    readCompleteness: completeness,
    operational: {
      companyId: COMPANY_A,
      businessDate: '2026-05-05',
      timezone: TZ,
      saleUnits: [
        makeSaleUnit({
          saleId: 'sale-lote-1',
          saleLineId: 'line-lote-1',
          itemId: 'item-lote-1',
          originAcquisitionId: 'acq-closed',
          originAcquisitionTitle: 'Lote Encerrado',
          originAcquisitionCompetenceDate: '2026-03-01',
          deliveryDate: '2026-03-20',
          competenceYear: 2026,
          competenceMonth: 3,
          chargedAmountCents: c(150_000),
          netRevenueAmountCents: signed(150_000),
          allocatedCostCents: c(100_000),
          totalCostCents: c(100_000),
          profitCents: signed(50_000),
        }),
        makeSaleUnit({
          saleId: 'sale-lote-2',
          saleLineId: 'line-lote-2',
          itemId: 'item-lote-2a',
          originAcquisitionId: 'acq-open',
          originAcquisitionTitle: 'Lote Parcelado Aberto',
          originAcquisitionCompetenceDate: '2026-04-01',
          deliveryDate: '2026-04-15',
          competenceYear: 2026,
          competenceMonth: 4,
          chargedAmountCents: c(120_000),
          netRevenueAmountCents: signed(120_000),
          allocatedCostCents: c(80_000),
          totalCostCents: c(80_000),
          profitCents: signed(40_000),
        }),
      ],
      cashEntries: [
        {
          cashEntryId: 'ce-buy-1',
          effectiveDate: '2026-03-01',
          direction: 'outflow',
          origin: 'acquisition_supplier',
          amountCents: c(100_000),
          originAcquisitionId: 'acq-closed',
        },
        {
          cashEntryId: 'ce-sell-1',
          effectiveDate: '2026-03-20',
          direction: 'inflow',
          origin: 'sale_receipt',
          amountCents: c(150_000),
          originSaleId: 'sale-lote-1',
        },
        // Lote parcelado: pagou 100k de 200k contratados e já recuperou 120k (cobriu pago, não contratado!)
        {
          cashEntryId: 'ce-buy-2a',
          effectiveDate: '2026-04-01',
          direction: 'outflow',
          origin: 'acquisition_supplier',
          amountCents: c(100_000),
          originAcquisitionId: 'acq-open',
        },
        {
          cashEntryId: 'ce-sell-2a',
          effectiveDate: '2026-04-15',
          direction: 'inflow',
          origin: 'sale_receipt',
          amountCents: c(120_000),
          originSaleId: 'sale-lote-2',
        },
      ],
    },
    acquisitions: [
      {
        acquisitionId: 'acq-closed',
        title: 'Lote Encerrado',
        acquisitionType: 'lot',
        competenceDate: '2026-03-01',
        contractedAmountCents: c(100_000),
      },
      {
        acquisitionId: 'acq-open',
        title: 'Lote Parcelado Aberto',
        acquisitionType: 'pc',
        competenceDate: '2026-04-01',
        contractedAmountCents: c(200_000),
      },
    ],
    obligations: [
      {
        obligationId: 'obl-1',
        originAcquisitionId: 'acq-closed',
        origin: 'acquisition_supplier',
        originalAmountCents: c(100_000),
        status: 'paid',
        dueDate: '2026-03-01',
        settlements: [
          {
            settlementId: 'set-1',
            cashEntryId: 'ce-buy-1',
            settlementDate: '2026-03-01',
            amountCents: c(100_000),
          },
        ],
      },
      {
        obligationId: 'obl-2',
        originAcquisitionId: 'acq-open',
        origin: 'acquisition_supplier',
        originalAmountCents: c(200_000),
        status: 'partially_paid',
        dueDate: '2026-05-20',
        settlements: [
          {
            settlementId: 'set-2a',
            cashEntryId: 'ce-buy-2a',
            settlementDate: '2026-04-01',
            amountCents: c(100_000),
          },
        ],
      },
    ],
    items: [
      {
        itemId: 'item-lote-1',
        title: 'Placa Encerrada',
        originAcquisitionId: 'acq-closed',
        originExchangeId: null,
        operationalStatus: 'sold',
        costBasis: 'known_positive',
        carriedCostCents: c(100_000),
        exitDate: '2026-03-20',
        estimatedExitValueCents: null,
        estimateBasis: null,
      },
      {
        itemId: 'item-lote-2a',
        title: 'GPU do PC',
        originAcquisitionId: 'acq-open',
        originExchangeId: null,
        operationalStatus: 'sold',
        costBasis: 'known_positive',
        carriedCostCents: c(80_000),
        exitDate: '2026-04-15',
        estimatedExitValueCents: null,
        estimateBasis: null,
      },
      {
        itemId: 'item-lote-2b',
        title: 'CPU do PC em estoque',
        originAcquisitionId: 'acq-open',
        originExchangeId: null,
        operationalStatus: 'available',
        costBasis: 'known_positive',
        carriedCostCents: c(120_000),
        exitDate: null,
        estimatedExitValueCents: c(160_000),
        estimateBasis: 'listed_price',
      },
    ],
  }
}

function makeFinanceOverview(over: Partial<FinancialOverview> = {}): FinancialOverview {
  return {
    companyId: COMPANY_A,
    businessDate: '2026-05-05',
    timezone: TZ,
    hasOpeningBalance: false,
    acquisitionCoverage: null,
    cashCompany: {
      entryCount: 4,
      totalInflowsCents: 270_000n,
      totalOutflowsCents: 200_000n,
      netRegisteredMovementsCents: 70_000n,
    },
    cashFiltered: {
      entryCount: 2,
      totalInflowsCents: 120_000n,
      totalOutflowsCents: 100_000n,
      netRegisteredMovementsCents: 20_000n,
      byOrigin: {
        acquisition_supplier: 100_000n,
        acquisition_freight: 0n,
        direct_item_cost: 0n,
        general_expense: 0n,
        sale_receipt: 120_000n,
      },
    },
    obligationsSummary: {
      totalCount: 2,
      openCount: 0,
      partiallyPaidCount: 1,
      paidCount: 1,
      totalExpectedRemainingCents: 100_000n,
      overdueCount: 0,
      overdueRemainingCents: 0n,
      noDueDateOpenCount: 0,
    },
    obligationsFilteredTotal: 2,
    obligations: [],
    cashEntries: [],
    unlinkedDirectCostsTotal: 1,
    unlinkedDirectCosts: [],
    ...over,
  }
}

function makeSalesTotals(over: Partial<SaleTotalsSummary> = {}): SaleTotalsSummary {
  return {
    totalCount: 3,
    directCount: 3,
    reservationConversionCount: 0,
    openReceivableCount: 1,
    partiallyReceivedCount: 0,
    receivedCount: 2,
    overdueReceivableCount: 0,
    pendingChargeCount: 1,
    completeCostSaleCount: 3,
    incompleteCostSaleCount: 0,
    grossTotalCents: 380_000n,
    discountTotalCents: 0n,
    chargedTotalCents: 380_000n,
    feeTotalCents: 10_000n,
    sellerFreightTotalCents: 0n,
    netRevenueTotalCents: 370_000n,
    knownProfitTotalCents: 120_000n,
    receivableRemainingTotalCents: 45_000n,
    chargeRemainingTotalCents: 5_000n,
    ...over,
  }
}

function makeReservationTotals(over: Partial<ReservationTotalsSummary> = {}): ReservationTotalsSummary {
  return {
    totalCount: 1,
    openCount: 1,
    expiredPendingCount: 0,
    cancelledCount: 0,
    expiredCount: 0,
    openAgreedTotalCents: 90_000n,
    openNetReceivedTotalCents: 20_000n,
    openRemainingTotalCents: 70_000n,
    unlinkedLegacyReservedItemCount: 0,
    ...over,
  }
}

function makeInventoryTotals(over: Partial<InventoryTotals> = {}): InventoryTotals {
  return {
    total: 5,
    physical: 2,
    available: 1,
    costMissing: 0,
    priceMissing: 0,
    ageUnavailable: 0,
    ...over,
  }
}

function makeAlertsData(opts: { unknownCost?: boolean } = {}) {
  const candidates: StockAgingAlertCandidate[] = [
    {
      companyId: COMPANY_A,
      itemId: 'inv-1',
      sku: 'GPU-100',
      title: 'RTX 3070',
      category: 'GPU',
      condition: 'used',
      operationalStatus: 'available',
      cycleNumber: 1,
      cycleEntryDate: '2026-03-10',
      currencyCode: 'BRL',
      costState: 'declared',
      totalCostCents: c(120_000),
      listedPriceCents: c(170_000),
    },
    {
      companyId: COMPANY_A,
      itemId: 'inv-2',
      sku: 'CPU-100',
      title: 'Ryzen 7 5700X',
      category: 'CPU',
      condition: 'used',
      operationalStatus: 'reserved',
      cycleNumber: 1,
      cycleEntryDate: '2026-03-15',
      currencyCode: 'BRL',
      costState: opts.unknownCost ? 'pending' : 'declared',
      totalCostCents: opts.unknownCost ? null : c(80_000),
      listedPriceCents: c(110_000),
    },
  ]

  const evaluated = evaluateStockAgingAlerts({
    companyId: COMPANY_A,
    timezone: TZ,
    now: new Date('2026-05-05T15:00:00Z'),
    businessDateOverride: '2026-05-05',
    candidates,
    existingAlerts: [],
  })

  const counts: StockAlertListCounts = {
    actionableCount: 1,
    unreadCount: 1,
    snoozedCount: 0,
    suspendedCount: 1,
    resolvedCount: 0,
    totalCount: 2,
    actionableByBand: { attention: 0, stalled: 0, critical: 1 },
  }

  return { report: evaluated.report, counts }
}

function makePersistedOpening(over: Partial<PersistedOpeningState> = {}): OpeningStateSnapshot {
  const persisted: PersistedOpeningState = {
    openingId: 'open-1',
    executionId: 'exec-1',
    defaultsVersion: 'mig-03-initial-defaults.v1',
    referenceDate: '2026-04-15',
    cutoffSemantics: 'end_of_day_inclusive',
    serverTimezone: TZ,
    serverBusinessDate: '2026-05-05',
    sourceKind: 'spreadsheet_conference',
    sourceDescription: 'Conferência sintética de abertura',
    confirmedBy: 'user-owner-1',
    confirmedAt: '2026-04-16T10:00:00Z',
    reviewVersion: `${'a'.repeat(64)}.${'b'.repeat(64)}`,
    unselectedCandidateUnitsCount: 0,
    counters: {
      selectedUnits: 2,
      createdUnits: 2,
      linkedUnits: 0,
      keptInReviewUnits: 0,
      ignoredUnits: 0,
      reservedKeptOrIgnoredUnits: 0,
      balances: 3,
      balanceItems: 0,
      overlapDecisions: 2,
      overlapLinked: 1,
      overlapPendingValue: 0,
      overlapDistinct: 1,
      overlapUnreconciled: 0,
      straddlingMonths: 1,
      unselectedCandidateUnits: 0,
    },
    nonEffects: {
      cashEntries: 0,
      financialObligations: 0,
      financialSettlements: 0,
      sales: 0,
      legacyRecords: 0,
      reservations: 0,
      deposits: 0,
      acquisitions: 0,
      existingItemsChanged: 0,
    },
    historyDigest: {
      operational: {
        count: 1,
        revenueKnownCount: 1,
        revenueAggregateCents: 100_000n,
        costKnownCount: 1,
        costAggregateCents: 60_000n,
      },
      operationalSalesWithAdjustmentsCount: 0,
      legacyVerifiedNoCandidate: {
        count: 1,
        revenueKnownCount: 1,
        revenueAggregateCents: 50_000n,
        costKnownCount: 1,
        costAggregateCents: 30_000n,
      },
      legacyNotReviewedCount: 0,
      straddling: {
        competenceYear: 2026,
        competenceMonth: 4,
        recordCount: 2,
        recordIds: ['leg-apr-1', 'leg-apr-2'],
        recordIdsTruncated: false,
        salesWithoutCandidatesCount: 2,
      },
      afterCutoff: {
        recordCount: 0,
        recordIds: [],
        recordIdsTruncated: false,
        salesWithoutCandidatesCount: 0,
      },
    },
    lookupCoverage: {
      stock: 'complete',
      legacy: 'complete',
      operational: 'complete',
    },
    balances: [
      {
        balanceId: 'bal-cash',
        nature: 'cash',
        amountState: 'declared',
        amountCents: c(500_000),
        breakdownItemCount: 0,
        conferenceNote: null,
        breakdown: [],
      },
      {
        balanceId: 'bal-rec',
        nature: 'receivable',
        amountState: 'confirmed_zero',
        amountCents: c(0),
        breakdownItemCount: 0,
        conferenceNote: null,
        breakdown: [],
      },
      {
        balanceId: 'bal-pay',
        nature: 'payable',
        amountState: 'confirmed_zero',
        amountCents: c(0),
        breakdownItemCount: 0,
        conferenceNote: null,
        breakdown: [],
      },
    ],
    overlapDecisions: [
      {
        decisionId: 'dec-1',
        pairKey: 'overlap:leg-mar-dup::sale-mar-1',
        legacyRecordId: 'leg-mar-dup',
        operationalSaleId: 'sale-mar-1',
        decision: 'link_same_fact',
        state: 'linked',
        valuesDiverge: false,
        note: null,
      },
      {
        decisionId: 'dec-2',
        pairKey: 'overlap:leg-mar-dist::sale-mar-1',
        legacyRecordId: 'leg-mar-dist',
        operationalSaleId: 'sale-mar-1',
        decision: 'distinct_occurrences',
        state: 'distinct',
        valuesDiverge: false,
        note: null,
      },
    ],
    straddlingMonths: [
      {
        monthId: 'str-1',
        competenceYear: 2026,
        competenceMonth: 4,
        status: 'explicitly_reconciled',
        userConfirmed: true,
        reconciliationNote: 'Conferido manualmente fora do consolidado',
        legacyRecordCount: 2,
      },
    ],
    receipt: {
      contractVersion: 'mig-03-contract.v3',
      defaultsVersion: 'mig-03-initial-defaults.v1',
      openingId: 'open-1',
      executionId: 'exec-1',
      companyId: COMPANY_A,
      replayed: false,
      reviewVersion: `${'a'.repeat(64)}.${'b'.repeat(64)}`,
      referenceDate: '2026-04-15',
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone: TZ,
      serverBusinessDate: '2026-05-05',
      confirmedAt: '2026-04-16T10:00:00Z',
      counters: {
        selectedUnits: 2,
        createdUnits: 2,
        linkedUnits: 0,
        keptInReviewUnits: 0,
        ignoredUnits: 0,
        reservedKeptOrIgnoredUnits: 0,
        balances: 3,
        balanceItems: 0,
        overlapDecisions: 2,
        overlapLinked: 1,
        overlapPendingValue: 0,
        overlapDistinct: 1,
        overlapUnreconciled: 0,
        straddlingMonths: 1,
        unselectedCandidateUnits: 0,
      },
      nonEffects: {
        cashEntries: 0,
        financialObligations: 0,
        financialSettlements: 0,
        sales: 0,
        legacyRecords: 0,
        reservations: 0,
        deposits: 0,
        acquisitions: 0,
        existingItemsChanged: 0,
      },
      units: [],
      balances: [],
      overlapDecisions: [],
      straddlingMonths: [],
    },
    ...over,
  }

  return {
    contractVersion: 'mig-03-contract.v3',
    opening: {
      openingId: persisted.openingId,
      cutoff: {
        companyId: persisted.receipt.companyId,
        referenceDate: persisted.referenceDate,
        sourceKind: persisted.sourceKind,
        sourceDescription: persisted.sourceDescription,
        confirmedByUserId: persisted.confirmedBy,
        confirmedAt: persisted.confirmedAt,
        serverTimezone: persisted.serverTimezone,
      },
    },
    effectSummary: null,
    pendingItems: [],
    consolidated: null,
    persisted,
  }
}

// =============================================================================
// 1. Painel completo operacional (eixos explícitos, reuso canônico e links)
// =============================================================================

describe('BI-04 · Contrato do Painel/Início (valores canônicos, eixos explícitos e links)', () => {
  it('monta o Painel operacional reutilizando BI-01, BI-02, BI-03, FIN-01 e EST/ALT com eixos temporais separados', () => {
    const query: Bi04DashboardQuery = {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-04',
      focusMonth: '2026-03',
      cashWindow: { startDate: '2026-04-01', endDate: '2026-04-30' },
      rankingGroupBy: 'category',
      rankingMetric: 'total_profit',
      acquisitionRankingMetric: 'realizedProfit',
    }

    const bi01 = buildOperationalMonthlyAnalytics(makeOperationalBi01Dataset(), {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-04',
      includeCashSeries: true,
    })
    const bi02 = buildBi02Rankings({
      companyId: COMPANY_A,
      query: {
        source: 'operational',
        startDate: '2026-03-01',
        endDate: '2026-04-30',
        groupBy: 'category',
      },
      operational: makeBi02OperationalDataset('complete'),
    })
    const bi03 = buildBi03AcquisitionPerformance(makeBi03Dataset('complete'))
    const alerts = makeAlertsData()
    const opening = makePersistedOpening()

    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query,
      bi01: { status: 'loaded', data: bi01 },
      bi02: { status: 'loaded', data: bi02 },
      bi03: { status: 'loaded', data: bi03 },
      finance: { status: 'loaded', data: makeFinanceOverview() },
      salesTotals: { status: 'loaded', data: makeSalesTotals() },
      reservationTotals: { status: 'loaded', data: makeReservationTotals() },
      inventoryTotals: { status: 'loaded', data: makeInventoryTotals() },
      alertsReport: { status: 'loaded', data: alerts.report },
      alertsCounts: { status: 'loaded', data: alerts.counts },
      openingState: { status: 'loaded', data: opening },
      reconciledEvidence: {
        operationalReport: bi01,
        snapshotFreshness: 'verified_unchanged',
      },
      postCutoffCash: {
        window: { startDate: '2026-04-16', endDate: '2026-05-05' },
        overview: { status: 'loaded', data: makeFinanceOverview() },
      },
    })

    expect(report.contractVersion).toBe(BI04_CONTRACT_VERSION)

    // Eixos temporais explicitamente distintos
    expect(report.temporalAxes.positionDate).toBe('2026-05-05')
    expect(report.temporalAxes.competencePeriod).toEqual({
      startMonth: '2026-03',
      endMonth: '2026-04',
      focusMonth: '2026-03',
    })
    expect(report.temporalAxes.cashWindow).toEqual({
      startDate: '2026-04-01',
      endDate: '2026-04-30',
      basis: 'effective_cash_date',
    })

    // Resultado canônico da BI-01 (março 40k + abril 30k = 70k; margem 70/180 = 38.89%; ROI 70/110 = 63.64%)
    expect(report.result.status).toBe('available')
    expect(report.result.focusMonth?.competenceKey).toBe('2026-03')
    expect(report.result.focusMonth?.realizedProfit).toEqual({ status: 'available', value: 40_000n })
    expect(report.result.focusMonth?.resultAfterGeneralExpenses).toEqual({
      status: 'available',
      value: 35_000n,
      deductedGeneralExpensesCents: 5_000n,
      deductedObligationCount: 1,
      policyVersion: 'operational_v1_attested_once_per_competence',
    })
    expect(report.result.periodSummary?.realizedProfit).toEqual({ status: 'available', value: 70_000n })
    expect(report.result.periodSummary?.marginPercent).toEqual({ status: 'available', value: 38.89 })
    expect(report.result.periodSummary?.roiPercent).toEqual({ status: 'available', value: 63.64 })
    expect(report.result.recordSummary?.status).toBe('single_winner')
    expect(report.result.recordSummary?.tiedMonths[0]?.competenceKey).toBe('2026-03')

    // BI-02 ranking e giro com cobertura verificada
    expect(report.rankings.bi02.isComparable).toBe(true)
    expect(report.rankings.bi02.ranking?.ranked[0]?.groupKey).toBe('category:GPU')
    expect(report.rankings.bi02.turnoverHighlight?.groupKey).toBe('category:GPU')
    expect(report.rankings.bi02.turnoverHighlight?.medianDays.status).toBe('available')

    // BI-03: ranking definitivo somente de lotes encerrados; lote em andamento separado com pago vs contratado
    expect(report.rankings.bi03.isComparable).toBe(true)
    expect(report.rankings.bi03.closedCount).toBe(1)
    expect(report.rankings.bi03.inProgressCount).toBe(1)
    expect(report.rankings.bi03.ranking?.ranked.map((r) => r.acquisitionId)).toEqual(['acq-closed'])
    expect(report.rankings.bi03.ranking?.excluded).toEqual([
      { acquisitionId: 'acq-open', reason: 'not_financially_closed' },
    ])
    const openLot = report.rankings.bi03.inProgressHighlights[0]!
    expect(openLot.acquisitionId).toBe('acq-open')
    expect(openLot.paidPrincipalRecovery.currentlyCovered).toBe(true) // 120k >= 100k pago
    expect(openLot.contractedCurrentlyCovered).toBe(false) // 120k < 200k contratado

    // Caixa (janela explícita vs posição conciliada) e compromissos
    expect(report.finance.cashWindowFlow.netCashFlowCents).toBe(20_000n)
    expect(report.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'partial',
      knownValue: 520_000n, // 500k abertura + 20k pós-corte
      reason: 'cash_cutoff_coverage_unproven',
    })
    expect(report.finance.commitments.payablesRemaining).toEqual({
      status: 'available',
      value: 100_000n,
      isConfirmedZero: false,
    })
    expect(report.finance.commitments.refundableReservationDeposits).toEqual({
      status: 'available',
      value: 20_000n,
      isConfirmedZero: false,
    })
    expect(report.finance.commitments.reservationAgreedRemainingForecastCents).toBe(70_000n)

    // EST/ALT: custo, preço anunciado e estimativa de liquidação separados; alertas acionáveis vs suspensos
    expect(report.stockAndAlerts.costCapital?.completeTotalCents).toBe(200_000n)
    expect(report.stockAndAlerts.listedSaleValue?.completeTotalCents).toBe(280_000n)
    expect(report.stockAndAlerts.confirmedLiquidationEstimate).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'liquidation_estimate_not_modeled',
    })
    expect(report.stockAndAlerts.alerts?.actionableCount).toBe(1)
    expect(report.stockAndAlerts.alerts?.suspendedCount).toBe(1)

    // Posição empresarial D-23 (base única de estoque = custo 200k, sem bens pessoais)
    // Ativos = 520k caixa + 200k estoque custo + 45k recebíveis = 765k
    // Passivos = 100k a pagar + 5k encargos venda + 20k sinais devolvíveis = 125k
    expect(report.businessPosition.stockBasis).toBe('cost')
    expect(report.businessPosition.personalAssetsExcluded).toBe(true)
    expect(report.businessPosition.knownGrossAssetsSubtotalCents).toBe(765_000n)
    expect(report.businessPosition.knownLiabilitiesSubtotalCents).toBe(125_000n)
    // Caixa parcial permite subtotais separados, nunca o líquido.
    expect(report.businessPosition.netBusinessPosition).toEqual({
      status: 'partial',
      value: null,
      reason: 'incomplete_position_components',
    })
    expect(report.pendingDecisions.map(({ decisionId }) => decisionId)).toEqual(['D-11 / D-18 / MIG-03', 'D-22'])
    expect(report.businessPosition.historicalSnapshots.status).toBe('after_mvp')

    // Links rápidos e drill-downs coerentes
    expect(report.quickActions.length).toBeGreaterThanOrEqual(6)
    expect(report.result.drillDown.targetSection).toBe('inteligencia')
    expect(report.result.drillDown.supportedParams.focusMonth).toBe('2026-03')
  })
})

// =============================================================================
// 2. Filtros, escopo por bloco, rejeição no legado e isolamento
// =============================================================================

describe('BI-04 · Filtros, aplicabilidade, rejeição no legado e isolamento', () => {
  it('declara exatamente onde cada filtro se aplica e preserva o recorte nos links (CA-42)', () => {
    const query: Bi04DashboardQuery = {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-04',
      cashWindow: { startDate: '2026-03-01', endDate: '2026-04-30' },
      rankingGroupBy: 'category',
      rankingMetric: 'margin',
      filters: {
        category: 'GPU',
        brand: 'NVIDIA',
        condition: 'used',
        salesChannel: 'olx',
        acquisitionId: 'acq-1',
        minSample: 2,
      },
    }

    const bi01Filtered = buildOperationalMonthlyAnalytics(makeOperationalBi01Dataset(), {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-04',
      category: 'GPU',
      condition: 'used',
      salesChannel: 'olx',
      acquisitionId: 'acq-1',
    })
    const bi02Filtered = buildBi02Rankings({
      companyId: COMPANY_A,
      query: {
        source: 'operational',
        startDate: '2026-03-01',
        endDate: '2026-04-30',
        groupBy: 'category',
        filters: { category: 'GPU', brand: 'NVIDIA', condition: 'used', salesChannel: 'olx' },
        minSample: 2,
      },
      operational: makeBi02OperationalDataset('complete'),
    })

    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query,
      bi01: { status: 'loaded', data: bi01Filtered },
      bi02: { status: 'loaded', data: bi02Filtered },
    })

    expect(report.result.filterScope.appliedFilters).toEqual([
      'category',
      'condition',
      'salesChannel',
      'acquisitionId',
    ])
    expect(report.result.filterScope.ignoredFilters).toEqual(['brand', 'minSample'])
    expect(report.rankings.bi02.filterScope.appliedFilters).toEqual([
      'category',
      'brand',
      'condition',
      'salesChannel',
      'minSample',
    ])
    expect(report.rankings.bi02.filterScope.ignoredFilters).toEqual(['acquisitionId'])
    expect(report.rankings.bi03.filterScope.appliedFilters).toEqual(['acquisitionId'])
    expect(report.finance.cashWindowFlow.filterScope.appliedFilters).toEqual(['acquisitionId'])
    expect(report.finance.cashWindowFlow.filterScope.ignoredFilters).toContain('category')
    expect(report.stockAndAlerts.filterScope.appliedFilters).toEqual(['category'])
    expect(report.stockAndAlerts.drillDowns.stock.supportedParams).toMatchObject({
      category: 'GPU',
      condition: 'used',
    })
    expect(report.rankings.bi02.drillDown.supportedParams).toMatchObject({
      category: 'GPU',
      brand: 'NVIDIA',
      minSample: 2,
    })
  })

  it('rejeita filtros operacionais em source=legacy sem devolver total global legado', () => {
    const legacyBi01 = buildLegacyMonthlyAnalytics(
      {
        companyId: COMPANY_A,
        businessDate: '2026-05-05',
        timezone: TZ,
        sales: [],
      },
      { source: 'legacy', startMonth: '2026-03', endMonth: '2026-04' },
    )

    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'legacy',
        startMonth: '2026-03',
        endMonth: '2026-04',
        cashWindow: { startDate: '2026-03-01', endDate: '2026-04-30' },
        filters: { category: 'GPU' },
      },
      bi01: { status: 'loaded', data: legacyBi01 },
    })

    expect(report.result.status).toBe('unavailable')
    expect(report.result.unavailableReason).toBe('unsupported_filter_for_source')
    expect(report.rankings.bi02.status).toBe('unavailable')
    expect(report.rankings.bi02.unavailableReason).toBe('unsupported_filter_for_source')
    expect(report.rankings.bi03.unavailableReason).toBe('not_applicable_for_source')
    expect(report.finance.unavailableReason).toBe('legacy_history_does_not_create_cash_entries')
  })

  it('falha fechado com scope_mismatch se BI-01/BI-02 recebidos não corresponderem aos filtros ativos', () => {
    const unfilteredBi01 = buildOperationalMonthlyAnalytics(makeOperationalBi01Dataset(), {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-04',
    })
    const unfilteredBi02 = buildBi02Rankings({
      companyId: COMPANY_A,
      query: {
        source: 'operational',
        startDate: '2026-03-01',
        endDate: '2026-04-30',
        groupBy: 'category',
      },
      operational: makeBi02OperationalDataset('complete'),
    })

    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-04',
        cashWindow: { startDate: '2026-03-01', endDate: '2026-04-30' },
        filters: { category: 'GPU' },
      },
      bi01: { status: 'loaded', data: unfilteredBi01 },
      bi02: { status: 'loaded', data: unfilteredBi02 },
    })

    expect(report.result.unavailableReason).toBe('scope_mismatch')
    expect(report.rankings.bi02.unavailableReason).toBe('scope_mismatch')
  })

  it('rejeita mistura entre empresas (cross_company_record) e parâmetros temporais inválidos', () => {
    const otherCompanyFinance = makeFinanceOverview({ companyId: COMPANY_B })
    expect(() =>
      buildBi04DashboardReport({
        companyId: COMPANY_A,
        timezone: TZ,
        businessDate: '2026-05-05',
        query: {
          source: 'operational',
          startMonth: '2026-03',
          endMonth: '2026-04',
          cashWindow: { startDate: '2026-03-01', endDate: '2026-04-30' },
        },
        finance: { status: 'loaded', data: otherCompanyFinance },
      }),
    ).toThrow(Bi04ValidationError)

    expect(() =>
      buildBi04DashboardReport({
        companyId: COMPANY_A,
        timezone: TZ,
        businessDate: '2026-05-05',
        query: {
          source: 'operational',
          startMonth: '2026-03',
          endMonth: '2026-04',
          cashWindow: { startDate: '2026-05-01', endDate: '2026-04-01' },
        },
      }),
    ).toThrow(Bi04ValidationError)

    expect(() =>
      buildBi04DashboardReport({
        companyId: COMPANY_A,
        timezone: TZ,
        businessDate: '2026-05-05',
        query: {
          source: 'operational',
          startMonth: '2026-03',
          endMonth: '2026-04',
          focusMonth: '2026-05',
          cashWindow: { startDate: '2026-03-01', endDate: '2026-04-30' },
        },
      }),
    ).toThrow(Bi04ValidationError)
  })
})

// =============================================================================
// 3. Ranking sem cobertura falsa e fontes indisponíveis
// =============================================================================

describe('BI-04 · Ranking sem cobertura falsa e degradação por fonte indisponível', () => {
  it('preserva ranking BI-02 sem cobertura falsa quando cobertura é parcial/ausente ou truncada', () => {
    const partialBi02 = buildBi02Rankings({
      companyId: COMPANY_A,
      query: {
        source: 'operational',
        startDate: '2026-03-01',
        endDate: '2026-04-30',
        groupBy: 'category',
      },
      operational: makeBi02OperationalDataset('missing'),
    })

    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-04',
        cashWindow: { startDate: '2026-03-01', endDate: '2026-04-30' },
        rankingGroupBy: 'category',
        rankingMetric: 'total_profit',
      },
      bi02: { status: 'loaded', data: partialBi02 },
    })

    expect(report.rankings.bi02.isComparable).toBe(false)
    expect(report.rankings.bi02.status).toBe('partial')
    expect(report.rankings.bi02.ranking?.ranked).toHaveLength(0)
    expect(report.rankings.bi02.ranking?.unranked.length).toBeGreaterThan(0)

    const exported = buildBi04ExportDocument(report)
    const bi02Rows = exported.rows.filter((r) => r.section === 'ranking_bi02')
    expect(bi02Rows.every((r) => r.rank === null && r.valueState === 'unranked')).toBe(true)
  })

  it('degrada apenas os blocos afetados quando uma fonte falha sem fabricar zeros', () => {
    const bi01 = buildOperationalMonthlyAnalytics(makeOperationalBi01Dataset(), {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-04',
    })
    const bi03Partial = buildBi03AcquisitionPerformance(makeBi03Dataset('partial'))

    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-04',
        cashWindow: { startDate: '2026-04-01', endDate: '2026-04-30' },
      },
      bi01: { status: 'loaded', data: bi01 },
      bi02: { status: 'unavailable', reason: 'read_failed' },
      bi03: { status: 'loaded', data: bi03Partial },
      finance: { status: 'unavailable', reason: 'permission_denied' },
      alertsReport: { status: 'unavailable', reason: 'not_configured' },
    })

    // BI-01 segue disponível normalmente
    expect(report.result.status).toBe('available')
    // BI-02, FIN-01 e Estoque degradam com motivos explícitos e valores nulos (nunca zero)
    expect(report.rankings.bi02.status).toBe('unavailable')
    expect(report.rankings.bi02.unavailableReason).toBe('read_failed')
    expect(report.rankings.bi03.isComparable).toBe(false)
    expect(report.rankings.bi03.ranking?.ranked).toHaveLength(0)
    expect(report.finance.status).toBe('unavailable')
    expect(report.finance.cashWindowFlow.netCashFlowCents).toBeNull()
    expect(report.finance.commitments.payablesRemaining).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'permission_denied',
    })
    expect(report.stockAndAlerts.status).toBe('unavailable')
    expect(report.stockAndAlerts.costCapital).toBeNull()
    expect(report.businessPosition.netBusinessPosition.status).toBe('unavailable')
  })
})

// =============================================================================
// 4. Consolidado (MIG-03 persistido, interseção comprovada, atravessado e lacunas)
// =============================================================================

describe('BI-04 · Consolidado conciliado sobre provas persistidas pela MIG-03 (CA-43)', () => {
  it('bloqueia o consolidado quando não existe abertura confirmada pela MIG-03', () => {
    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'reconciled',
        startMonth: '2026-03',
        endMonth: '2026-05',
        cashWindow: { startDate: '2026-03-01', endDate: '2026-05-05' },
      },
    })

    expect(report.reconciled.hasConfirmedOpening).toBe(false)
    expect(report.reconciled.intersectionStatus).toBe('blocked')
    expect(report.reconciled.periodTotals).toBeNull()
    expect(report.reconciled.blockingGaps.map((g) => g.code)).toContain('no_confirmed_mig03_opening')
  })

  it('calcula apenas na interseção comprovada sem duplicar vínculo 1:1 e destaca a competência atravessada', () => {
    const opBi01 = buildOperationalMonthlyAnalytics(makeOperationalBi01Dataset(), {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-05',
    })
    const opening = makePersistedOpening()

    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'reconciled',
        startMonth: '2026-03',
        endMonth: '2026-05',
        cashWindow: { startDate: '2026-03-01', endDate: '2026-05-05' },
      },
      openingState: { status: 'loaded', data: opening },
      reconciledEvidence: {
        operationalReport: opBi01,
        snapshotFreshness: 'verified_unchanged',
        legacyPresenceByMonth: [{ competenceKey: '2026-05', readCompleteness: 'complete', legacyRecordCount: 0 }],
        byMonth: [
          {
            // Em 2026-03: operacional BI-01 já tem venda de 100k / custo 60k / lucro 40k.
            // Par linked (1 linha legada) é deduplicado; 1 legado sem candidato (50k/30k/20k) + 1 distinct (40k/25k/15k).
            competenceKey: '2026-03',
            legacyVerifiedNoCandidateCount: 1,
            legacyVerifiedNoCandidateRevenueCents: 50_000n,
            legacyVerifiedNoCandidateKnownCostCents: 30_000n,
            legacyVerifiedNoCandidateKnownProfitCents: 20_000n,
            legacyVerifiedNoCandidateUnknownCostCount: 0,
            distinctLegacyCount: 1,
            distinctLegacyRevenueCents: 40_000n,
            distinctLegacyKnownCostCents: 25_000n,
            distinctLegacyKnownProfitCents: 15_000n,
            distinctLegacyUnknownCostCount: 0,
            linkedDedupedLegacyCount: 1,
            pendingValueDecisionCount: 0,
            unreconciledLegacyCount: 0,
            notReviewedLegacyCount: 0,
            afterCutoffLegacyCount: 0,
          },
        ],
      },
    })

    expect(report.reconciled.hasConfirmedOpening).toBe(true)
    expect(report.reconciled.intersectionStatus).toBe('proven_partial')
    expect(report.reconciled.calculableMonthCount).toBe(2) // 2026-03 e 2026-05
    expect(report.reconciled.excludedMonthCount).toBe(1) // 2026-04 atravessado

    // Competência atravessada destacada e SEMPRE fora do consolidado
    expect(report.reconciled.straddlingCompetence).toMatchObject({
      competenceKey: '2026-04',
      referenceDate: '2026-04-15',
      status: 'explicitly_reconciled',
      userConfirmed: true,
      legacyRecordCount: 2,
      sideOfCutoffDeduced: false,
      includedInConsolidatedView: false,
    })

    const mar = report.reconciled.months.find((m) => m.competenceKey === '2026-03')!
    const apr = report.reconciled.months.find((m) => m.competenceKey === '2026-04')!
    const may = report.reconciled.months.find((m) => m.competenceKey === '2026-05')!

    // Março: operacional (100k/60k/40k) + legado verificado (50k/30k/20k) + distinto (40k/25k/15k) = 190k/115k/75k
    // Linha legada vinculada (linkedDedupedLegacyCount=1) NÃO duplicada!
    expect(mar.status).toBe('proven_intersection_calculable')
    expect(mar.deduplicatedLinkedCount).toBe(1)
    expect(mar.netRevenue).toEqual({ status: 'available', value: 190_000n })
    expect(mar.recognizedCost).toEqual({ status: 'available', value: 115_000n })
    expect(mar.realizedProfit).toEqual({ status: 'available', value: 75_000n })

    // Abril atravessado: excluído mesmo com atestação do usuário
    expect(apr.status).toBe('excluded_straddling_month')
    expect(apr.includedInTotals).toBe(false)
    expect(apr.isStraddlingCompetence).toBe(true)
    expect(apr.realizedProfit).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'reconciled_pending_mig03',
    })

    // Maio pós-corte: reusa ponto operacional da BI-01 (aberto/parcial, 50k lucro conhecido)
    expect(may.status).toBe('operational_post_cutoff')
    expect(may.includedInTotals).toBe(true)
    expect(may.realizedProfit.status).toBe('partial')
    if (may.realizedProfit.status === 'partial') {
      expect(may.realizedProfit.knownValue).toBe(50_000n)
    }

    // Total do período fica parcial (abril excluído + maio parcial), nunca falsamente disponível
    expect(report.reconciled.periodTotals?.realizedProfit.status).toBe('partial')
    if (report.reconciled.periodTotals?.realizedProfit.status === 'partial') {
      expect(report.reconciled.periodTotals.realizedProfit.knownValue).toBe(125_000n)
    }

    // Legado nunca alimenta caixa, giro, sell-through ou resultado após despesas
    expect(report.reconciled.nonApplicableCapabilities).toEqual({
      cashSeries: 'operational_only_legacy_has_no_cash',
      turnover: 'operational_only_legacy_lacks_exact_dates',
      sellThrough: 'operational_only_legacy_lacks_cohort',
      resultAfterGeneralExpenses: 'unavailable_pending_d11_d18',
    })
  })

  it('bloqueia mês pré-corte sob snapshot não revalidado, divergência de valor, cobertura parcial ou legado pós-corte', () => {
    const opBi01 = buildOperationalMonthlyAnalytics(makeOperationalBi01Dataset(), {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-05',
    })
    const partialLookupOpening = makePersistedOpening({
      lookupCoverage: { stock: 'complete', legacy: 'partial_bounded', operational: 'complete' },
    })

    const blocked = evaluateBi04ReconciledIntersection({
      companyId: COMPANY_A,
      temporal: {
        positionDate: '2026-05-05',
        timezone: TZ,
        competencePeriod: { startMonth: '2026-03', endMonth: '2026-05', focusMonth: '2026-05' },
        cashWindow: { startDate: '2026-03-01', endDate: '2026-05-05', basis: 'effective_cash_date' },
      },
      filters: {
        category: null,
        brand: null,
        condition: 'all',
        salesChannel: 'all',
        acquisitionId: null,
        minSample: 3,
      },
      persistedOpening: partialLookupOpening.persisted,
      reconciledEvidence: {
        operationalReport: opBi01,
        snapshotFreshness: 'stale_or_unverified',
        byMonth: [
          {
            competenceKey: '2026-03',
            legacyVerifiedNoCandidateCount: 0,
            legacyVerifiedNoCandidateRevenueCents: 0n,
            legacyVerifiedNoCandidateKnownCostCents: 0n,
            legacyVerifiedNoCandidateKnownProfitCents: 0n,
            legacyVerifiedNoCandidateUnknownCostCount: 0,
            distinctLegacyCount: 0,
            distinctLegacyRevenueCents: 0n,
            distinctLegacyKnownCostCents: 0n,
            distinctLegacyKnownProfitCents: 0n,
            distinctLegacyUnknownCostCount: 0,
            linkedDedupedLegacyCount: 0,
            pendingValueDecisionCount: 1,
            unreconciledLegacyCount: 0,
            notReviewedLegacyCount: 0,
            afterCutoffLegacyCount: 0,
          },
          {
            competenceKey: '2026-05',
            legacyVerifiedNoCandidateCount: 0,
            legacyVerifiedNoCandidateRevenueCents: 0n,
            legacyVerifiedNoCandidateKnownCostCents: 0n,
            legacyVerifiedNoCandidateKnownProfitCents: 0n,
            legacyVerifiedNoCandidateUnknownCostCount: 0,
            distinctLegacyCount: 0,
            distinctLegacyRevenueCents: 0n,
            distinctLegacyKnownCostCents: 0n,
            distinctLegacyKnownProfitCents: 0n,
            distinctLegacyUnknownCostCount: 0,
            linkedDedupedLegacyCount: 0,
            pendingValueDecisionCount: 0,
            unreconciledLegacyCount: 0,
            notReviewedLegacyCount: 0,
            afterCutoffLegacyCount: 2,
          },
        ],
      },
    })

    expect(blocked.intersectionStatus).toBe('blocked')
    expect(blocked.periodTotals).toBeNull()
    const mar = blocked.months.find((m) => m.competenceKey === '2026-03')!
    const may = blocked.months.find((m) => m.competenceKey === '2026-05')!
    expect(mar.blockingReasons).toContain('mig03_lookup_coverage_incomplete')
    expect(mar.blockingReasons).toContain('mig03_snapshot_not_live_revalidated')
    expect(mar.blockingReasons).toContain('mig03_unresolved_or_divergent_overlap')
    expect(may.blockingReasons).toContain('mig03_legacy_records_after_cutoff')
  })

  it('não infla lucro consolidado com receita de linha legada sem custo conhecido', () => {
    const opBi01 = buildOperationalMonthlyAnalytics(makeOperationalBi01Dataset(), {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-03',
    })
    const opening = makePersistedOpening()

    const res = evaluateBi04ReconciledIntersection({
      companyId: COMPANY_A,
      temporal: {
        positionDate: '2026-05-05',
        timezone: TZ,
        competencePeriod: { startMonth: '2026-03', endMonth: '2026-03', focusMonth: '2026-03' },
        cashWindow: { startDate: '2026-03-01', endDate: '2026-03-31', basis: 'effective_cash_date' },
      },
      filters: {
        category: null,
        brand: null,
        condition: 'all',
        salesChannel: 'all',
        acquisitionId: null,
        minSample: 3,
      },
      persistedOpening: opening.persisted,
      reconciledEvidence: {
        operationalReport: opBi01,
        snapshotFreshness: 'verified_unchanged',
        legacyPresenceByMonth: [{ competenceKey: '2026-05', readCompleteness: 'complete', legacyRecordCount: 0 }],
        byMonth: [
          {
            // 1 linha legada com custo desconhecido (receita 50k, custo conhecido 0, lucro conhecido 0)
            competenceKey: '2026-03',
            legacyVerifiedNoCandidateCount: 1,
            legacyVerifiedNoCandidateRevenueCents: 50_000n,
            legacyVerifiedNoCandidateKnownCostCents: 0n,
            legacyVerifiedNoCandidateKnownProfitCents: 0n,
            legacyVerifiedNoCandidateUnknownCostCount: 1,
            distinctLegacyCount: 0,
            distinctLegacyRevenueCents: 0n,
            distinctLegacyKnownCostCents: 0n,
            distinctLegacyKnownProfitCents: 0n,
            distinctLegacyUnknownCostCount: 0,
            linkedDedupedLegacyCount: 0,
            pendingValueDecisionCount: 0,
            unreconciledLegacyCount: 0,
            notReviewedLegacyCount: 0,
            afterCutoffLegacyCount: 0,
          },
        ],
      },
    })

    const mar = res.months[0]!
    expect(mar.realizedProfit.status).toBe('partial')
    if (mar.realizedProfit.status === 'partial') {
      // Só 40k do operacional (a receita de 50k sem custo NÃO virou 50k de lucro!)
      expect(mar.realizedProfit.knownValue).toBe(40_000n)
      expect(mar.realizedProfit.reason).toBe('incomplete_cost_coverage')
    }
  })

  it('rejeita prova reconciliada inconsistente e bloqueia pré-corte quando há filtro operacional ativo', () => {
    const opBi01 = buildOperationalMonthlyAnalytics(makeOperationalBi01Dataset(), {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-03',
    })
    const opening = makePersistedOpening()

    // Prova inconsistente (unknownCostCount = 0 mas lucro != receita - custo)
    expect(() =>
      evaluateBi04ReconciledIntersection({
        companyId: COMPANY_A,
        temporal: {
          positionDate: '2026-05-05',
          timezone: TZ,
          competencePeriod: { startMonth: '2026-03', endMonth: '2026-03', focusMonth: '2026-03' },
          cashWindow: { startDate: '2026-03-01', endDate: '2026-03-31', basis: 'effective_cash_date' },
        },
        filters: {
          category: null,
          brand: null,
          condition: 'all',
          salesChannel: 'all',
          acquisitionId: null,
          minSample: 3,
        },
        persistedOpening: opening.persisted,
        reconciledEvidence: {
          operationalReport: opBi01,
          snapshotFreshness: 'verified_unchanged',
          byMonth: [
            {
              competenceKey: '2026-03',
              legacyVerifiedNoCandidateCount: 1,
              legacyVerifiedNoCandidateRevenueCents: 50_000n,
              legacyVerifiedNoCandidateKnownCostCents: 30_000n,
              legacyVerifiedNoCandidateKnownProfitCents: 99_999n,
              legacyVerifiedNoCandidateUnknownCostCount: 0,
              distinctLegacyCount: 0,
              distinctLegacyRevenueCents: 0n,
              distinctLegacyKnownCostCents: 0n,
              distinctLegacyKnownProfitCents: 0n,
              distinctLegacyUnknownCostCount: 0,
              linkedDedupedLegacyCount: 0,
              pendingValueDecisionCount: 0,
              unreconciledLegacyCount: 0,
              notReviewedLegacyCount: 0,
              afterCutoffLegacyCount: 0,
            },
          ],
        },
      }),
    ).toThrow(Bi04ValidationError)

    // Filtro operacional ativo (categoria GPU) bloqueia mês pré-corte no consolidado
    const filteredReconciled = evaluateBi04ReconciledIntersection({
      companyId: COMPANY_A,
      temporal: {
        positionDate: '2026-05-05',
        timezone: TZ,
        competencePeriod: { startMonth: '2026-03', endMonth: '2026-03', focusMonth: '2026-03' },
        cashWindow: { startDate: '2026-03-01', endDate: '2026-03-31', basis: 'effective_cash_date' },
      },
      filters: {
        category: 'GPU',
        brand: null,
        condition: 'all',
        salesChannel: 'all',
        acquisitionId: null,
        minSample: 3,
      },
      persistedOpening: opening.persisted,
      reconciledEvidence: {
        operationalReport: opBi01,
        snapshotFreshness: 'verified_unchanged',
      },
    })
    expect(filteredReconciled.months[0]?.blockingReasons).toContain(
      'unsupported_operational_filters_for_legacy',
    )
  })
})

// =============================================================================
// 5. Posição empresarial (D-23) e fotografias condicionais MIG-04
// =============================================================================

describe('BI-04 · Posição empresarial (D-23) e fotografias condicionais MIG-04', () => {
  const positionDate = '2026-05-05'
  const header = {
    companyId: COMPANY_A, openingId: 'open-1', referenceDate: positionDate,
    cutoffSemantics: 'end_of_day_inclusive', serverTimezone: TZ,
  } as const
  const snapshot: Bi04PositionComponentsSnapshot = {
    companyId: COMPANY_A, positionDate, openingBalancesNotLinkedToSettlements: false,
    cashProof: {
      companyId: COMPANY_A, currentTimezone: TZ, singleSnapshotGuaranteed: true,
      requestedPositionDate: positionDate, serverBusinessDate: positionDate,
      opening: { ...header, reviewVersion: 'rv-1', openingCashBalanceCents: 500_000n, openingCashAmountState: 'declared' },
      attestedEvidence: {
        ...header, contractVersion: BI04_OPENING_CASH_PROOF_CONTRACT_VERSION, boundReviewVersion: 'rv-1',
        cutoffEntryCount: 0, cutoffInflowsCents: 0n, cutoffOutflowsCents: 0n,
      },
      liveCutoffLedger: { entryCount: 0, inflowsCents: 0n, outflowsCents: 0n },
      postCutoffLedger: null, registeredCompanyNetCents: 0n,
    },
    stockCost: {
      coverageStatus: 'complete', itemCount: 1, knownItemCount: 1, unknownItemCount: 0,
      declaredZeroItemCount: 0, coverageBasisPoints: 10_000,
      knownSubtotalCents: 1_200_000n, completeTotalCents: 1_200_000n,
    },
    receivablesCents: 150_000n, payablesCents: 180_000n, saleChargesCents: 20_000n, refundableDepositsCents: 30_000n,
  }

  function positionReport(overrides: Partial<Bi04PositionComponentsSnapshot> = {}) {
    return buildBi04DashboardReport({
      companyId: COMPANY_A, timezone: TZ, businessDate: positionDate,
      query: {
        source: 'operational', startMonth: '2026-05', endMonth: '2026-05',
        cashWindow: { startDate: '2026-05-01', endDate: positionDate },
      },
      positionSnapshot: { ...snapshot, ...overrides },
      alertsReport: { status: 'loaded', data: makeAlertsData().report },
    })
  }

  it('soma 500.000 + 1.200.000 + 150.000 − (180.000 + 20.000) − 30.000 e exporta o líquido', () => {
    const report = positionReport()
    const position = report.businessPosition
    expect(position.knownLiabilitiesSubtotalCents).toBe(230_000n)
    expect(position.netBusinessPosition).toEqual({ status: 'available', value: 1_620_000n, isConfirmedZero: false })
    expect(position.coverageGaps).toEqual([])
    expect(buildBi04ExportDocument(report).rows.find((row) => row.metricKey === 'business_position_net'))
      .toMatchObject({ valueState: 'available', rawValue: '1620000' })

    const withEstimate = buildBi04BusinessPosition({
      positionDate, snapshot, finance: report.finance,
      stockAndAlerts: {
        ...report.stockAndAlerts,
        confirmedLiquidationEstimate: { status: 'available', value: 9_000_000n },
      },
    })
    expect(withEstimate.stockValuationReferences.listedSaleValue?.completeTotalCents).toBeGreaterThan(0n)
    expect(withEstimate.netBusinessPosition.value).toBe(1_620_000n)
  })

  it('aceita custo zero declarado e deduz encargos abertos uma só vez mesmo com posição negativa', () => {
    const stockCost = { ...snapshot.stockCost, knownSubtotalCents: 0n, completeTotalCents: 0n, declaredZeroItemCount: 1 }
    const position = positionReport({ stockCost, payablesCents: 700_000n }).businessPosition
    expect(position.components.stockAtCost).toEqual({ status: 'available', value: 0n, isConfirmedZero: true })
    expect(position.netBusinessPosition).toEqual({ status: 'available', value: -100_000n, isConfirmedZero: false })
    expect(positionReport({ stockCost, payablesCents: 600_000n }).businessPosition.netBusinessPosition)
      .toEqual({ status: 'available', value: 0n, isConfirmedZero: true })
  })

  it('omite o total da tela e da exportação quando falta custo ou prova do caixa', () => {
    const stockCost = {
      ...snapshot.stockCost, coverageStatus: 'unavailable', knownItemCount: 0, unknownItemCount: 1,
      knownSubtotalCents: null, completeTotalCents: null, coverageBasisPoints: 0,
    } as const
    for (const report of [positionReport({ stockCost }), positionReport({ cashProof: { ...snapshot.cashProof, attestedEvidence: null } })]) {
      expect(report.businessPosition.netBusinessPosition).toMatchObject({ status: 'partial', value: null })
      expect(buildBi04ExportDocument(report).rows.find((row) => row.metricKey === 'business_position_net'))
        .toMatchObject({ valueState: 'partial', rawValue: null, formattedValue: 'Total incompleto' })
    }
  })

  it('mantém lacunas D-23 explícitas quando caixa pós-corte não é isolado ou há saldos iniciais a receber/pagar', () => {
    const alerts = makeAlertsData({ unknownCost: true })
    const openingWithOpenBalances = makePersistedOpening({
      balances: [
        {
          balanceId: 'bal-cash',
          nature: 'cash',
          amountState: 'declared',
          amountCents: c(500_000),
          breakdownItemCount: 0,
          conferenceNote: null,
          breakdown: [],
        },
        {
          balanceId: 'bal-rec',
          nature: 'receivable',
          amountState: 'declared',
          amountCents: c(30_000),
          breakdownItemCount: 0,
          conferenceNote: null,
          breakdown: [],
        },
        {
          balanceId: 'bal-pay',
          nature: 'payable',
          amountState: 'confirmed_zero',
          amountCents: c(0),
          breakdownItemCount: 0,
          conferenceNote: null,
          breakdown: [],
        },
      ],
    })

    const snapshots: readonly Bi04HistoricalEquitySnapshot[] = [
      {
        snapshotId: 'snap-may',
        snapshotDate: '2026-05-01',
        basis: 'planilha_patrimonio_historico',
        scope: 'mixed_business_and_personal',
        isProjection: false,
        items: [
          { categoryLabel: 'Dinheiro + Estoque', kind: 'business', amountCents: c(600_000) },
          { categoryLabel: 'PC de uso próprio', kind: 'personal', amountCents: c(900_000) },
          { categoryLabel: 'Celular pessoal', kind: 'personal', amountCents: c(450_000) },
        ],
      },
      {
        snapshotId: 'snap-personal-only',
        snapshotDate: '2026-04-01',
        basis: 'planilha_patrimonio_historico',
        scope: 'personal_only',
        isProjection: false,
        items: [{ categoryLabel: 'Notebook pessoal', kind: 'personal', amountCents: c(500_000) }],
      },
      {
        snapshotId: 'snap-proj',
        snapshotDate: '2026-12-01',
        basis: 'meta_projetada',
        scope: 'business_only',
        isProjection: true,
        items: [{ categoryLabel: 'Meta empresarial', kind: 'business', amountCents: c(2_000_000) }],
      },
    ]

    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-04',
        cashWindow: { startDate: '2026-04-01', endDate: '2026-04-30' },
      },
      finance: { status: 'loaded', data: makeFinanceOverview() },
      salesTotals: { status: 'loaded', data: makeSalesTotals() },
      reservationTotals: { status: 'loaded', data: makeReservationTotals() },
      alertsReport: { status: 'loaded', data: alerts.report },
      alertsCounts: { status: 'loaded', data: alerts.counts },
      openingState: { status: 'loaded', data: openingWithOpenBalances },
      historicalEquitySnapshots: { status: 'loaded', data: snapshots },
    })

    // Caixa não soma abertura ao histórico bruto sem prova pós-corte
    expect(report.businessPosition.components.cash).toEqual({
      status: 'partial',
      knownValue: 500_000n,
      reason: 'cash_cutoff_reconciliation_unproven',
    })
    // Estoque a custo parcial (1 de 2 unidades sem custo)
    expect(report.businessPosition.components.stockAtCost).toEqual({
      status: 'partial',
      knownValue: 120_000n,
      reason: 'stock_cost_coverage_incomplete',
    })
    // Saldo de abertura a receber (30k) separado dos recebíveis operacionais (45k)
    expect(report.businessPosition.separateOpeningSnapshots.receivables?.amountCents).toBe(30_000n)
    expect(report.businessPosition.netBusinessPosition.status).toBe('partial')
    expect(report.businessPosition.coverageGaps.map((g) => g.reason)).toEqual(
      expect.arrayContaining([
        'cash_cutoff_reconciliation_unproven',
        'stock_cost_coverage_incomplete',
        'opening_balances_not_linked_to_settlements',
      ]),
    )

    // Fotografias MIG-04: excluem bens pessoais e projeções; nunca somadas à posição operacional
    expect(report.businessPosition.personalAssetsExcluded).toBe(true)
    expect(report.businessPosition.excludedPersonalItemsCount).toBe(3)
    expect(report.businessPosition.historicalSnapshots.status).toBe('available')
    expect(report.businessPosition.historicalSnapshots.separateFromOperationalPosition).toBe(true)
    expect(report.businessPosition.historicalSnapshots.excludedProjectionCount).toBe(1)
    expect(report.businessPosition.historicalSnapshots.excludedPersonalOnlySnapshotCount).toBe(1)
    expect(report.businessPosition.historicalSnapshots.snapshots).toHaveLength(1)
    expect(report.businessPosition.historicalSnapshots.snapshots[0]?.businessSubtotalCents).toBe(
      600_000n,
    )
  })
})

// =============================================================================
// 6. Exportação: consistência, distinção zero/parcial/indisponível e segurança CSV
// =============================================================================

describe('BI-04 · Exportação coerente com o resultado filtrado e segurança de texto livre', () => {
  it('distingue zero confirmado, parcial, indisponível, prejuízo negativo e abaixo da amostra mínima na exportação', () => {
    // 2026-02: zero confirmado; 2026-03: prejuízo negativo fechado; 2026-04: sem dados (no_data)
    const dataset: OperationalAnalyticsDataset = {
      companyId: COMPANY_A,
      businessDate: '2026-05-05',
      timezone: TZ,
      saleUnits: [
        makeSaleUnit({
          saleId: 'sale-loss',
          saleLineId: 'line-loss',
          itemId: 'item-loss',
          deliveryDate: '2026-03-10',
          competenceYear: 2026,
          competenceMonth: 3,
          chargedAmountCents: c(60_000),
          netRevenueAmountCents: signed(60_000),
          allocatedCostCents: c(100_000),
          totalCostCents: c(100_000),
          profitCents: signed(-40_000),
        }),
      ],
      periodClosings: [
        {
          competenceYear: 2026,
          competenceMonth: 2,
          source: 'operational',
          closingStatus: 'closed',
          declaredCoverage: 'complete',
          closedAt: '2026-03-02T10:00:00Z',
          zeroActivityVerified: true,
          validationStatus: 'valid',
        },
        {
          competenceYear: 2026,
          competenceMonth: 3,
          source: 'operational',
          closingStatus: 'closed',
          declaredCoverage: 'complete',
          closedAt: '2026-04-02T10:00:00Z',
          zeroActivityVerified: false,
          validationStatus: 'valid',
        },
      ],
    }

    const bi01 = buildOperationalMonthlyAnalytics(dataset, {
      source: 'operational',
      startMonth: '2026-02',
      endMonth: '2026-04',
    })
    const bi02 = buildBi02Rankings({
      companyId: COMPANY_A,
      query: {
        source: 'operational',
        startDate: '2026-02-01',
        endDate: '2026-04-30',
        groupBy: 'category',
      },
      operational: makeBi02OperationalDataset('complete'),
    })

    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'operational',
        startMonth: '2026-02',
        endMonth: '2026-04',
        cashWindow: { startDate: '2026-02-01', endDate: '2026-04-30' },
        rankingGroupBy: 'category',
        rankingMetric: 'margin',
      },
      bi01: { status: 'loaded', data: bi01 },
      bi02: { status: 'loaded', data: bi02 },
    })

    const doc = buildBi04ExportDocument(report, {
      exportedAt: '2026-05-05T14:00:00.000Z',
      companyName: 'Hardware Lab',
    })

    expect(doc.metadata.schemaVersion).toBe(BI04_EXPORT_SCHEMA_VERSION)
    expect(doc.metadata.rowCount).toBe(doc.rows.length)

    // Mês 2026-02: zero confirmado explícito (rawValue === '0', valueState === 'confirmed_zero')
    const febRow = doc.rows.find(
      (r) => r.metricKey === 'month_realized_profit' && r.dimensionKey === '2026-02',
    )!
    expect(febRow.valueState).toBe('confirmed_zero')
    expect(febRow.rawValue).toBe('0')

    // Mês 2026-03: prejuízo negativo válido preservado (rawValue === '-40000', valueState === 'available')
    const marRow = doc.rows.find(
      (r) => r.metricKey === 'month_realized_profit' && r.dimensionKey === '2026-03',
    )!
    expect(marRow.valueState).toBe('available')
    expect(marRow.rawValue).toBe('-40000')

    // Mês 2026-04: sem dados (rawValue === null, NUNCA '0', valueState === 'unavailable')
    const aprRow = doc.rows.find(
      (r) => r.metricKey === 'month_realized_profit' && r.dimensionKey === '2026-04',
    )!
    expect(aprRow.valueState).toBe('unavailable')
    expect(aprRow.rawValue).toBeNull()
    expect(aprRow.reasonCode).toBe('no_data')

    // Total do período (2026-02..2026-04): parcial porque abril está sem dados
    const periodRow = doc.rows.find((r) => r.metricKey === 'period_realized_profit')!
    expect(periodRow.valueState).toBe('partial')
    expect(periodRow.rawValue).toBe('-40000')

    // BI-02 ranking de margem: GPU ranqueada (amostra 3) e RAM abaixo da amostra mínima (amostra 1)
    const gpuRank = doc.rows.find(
      (r) => r.section === 'ranking_bi02' && r.dimensionKey === 'category:GPU',
    )!
    const ramRank = doc.rows.find(
      (r) => r.section === 'ranking_bi02' && r.dimensionKey === 'category:RAM',
    )!
    expect(gpuRank.valueState).toBe('available')
    expect(gpuRank.rank).toBe(1)
    expect(gpuRank.sampleEligible).toBe(3)
    expect(ramRank.valueState).toBe('below_minimum_sample')
    expect(ramRank.rank).toBeNull()
    expect(ramRank.rawValue).toBeNull()
    expect(ramRank.sampleEligible).toBe(1)

    // JSON serializável sem perda de centavos e sem erro de BigInt
    const json = serializeBi04ExportToJson(doc)
    const parsed = JSON.parse(json) as { metadata: { rowCount: number }; rows: readonly unknown[] }
    expect(parsed.metadata.rowCount).toBe(doc.rows.length)
  })

  it('neutraliza injeção de fórmulas em texto livre no CSV e preserva centavos negativos puros', () => {
    expect(sanitizeCsvCell("=CMD|' /C calc'!A0", 'free_text')).toEqual({
      value: "'=CMD|' /C calc'!A0",
      neutralized: true,
    })
    expect(sanitizeCsvCell('+SUM(A1:A5)', 'free_text')).toEqual({
      value: "'+SUM(A1:A5)",
      neutralized: true,
    })
    expect(sanitizeCsvCell('-2+3', 'free_text')).toEqual({
      value: "'-2+3",
      neutralized: true,
    })
    expect(sanitizeCsvCell('@SUM(1,2)', 'free_text')).toEqual({
      value: "'@SUM(1,2)",
      neutralized: true,
    })
    expect(sanitizeCsvCell('\t=HYPERLINK("http://evil")', 'free_text')).toEqual({
      value: "'\t=HYPERLINK(\"http://evil\")",
      neutralized: true,
    })
    expect(sanitizeCsvCell('   =1+1', 'free_text')).toEqual({
      value: "'   =1+1",
      neutralized: true,
    })
    expect(sanitizeCsvCell('\r\n=1+1', 'free_text')).toEqual({
      value: "'\r\n=1+1",
      neutralized: true,
    })
    expect(sanitizeCsvCell('Texto\0com nulo', 'free_text')).toEqual({
      value: 'Textocom nulo',
      neutralized: false,
    })
    // Número negativo puro em coluna numérica (centavos) NÃO recebe aspa simples
    expect(sanitizeCsvCell('-40000', 'numeric_or_code')).toEqual({
      value: '-40000',
      neutralized: false,
    })
    // Mas fórmula em coluna numérica/código continua neutralizada
    expect(sanitizeCsvCell('-40000+CMD()', 'numeric_or_code')).toEqual({
      value: "'-40000+CMD()",
      neutralized: true,
    })

    // End-to-end no CSV com texto livre perigoso no nome da empresa, título do lote e categoria
    const maliciousBi03 = buildBi03AcquisitionPerformance({
      ...makeBi03Dataset('complete'),
      acquisitions: [
        {
          acquisitionId: 'acq-closed',
          title: '=HYPERLINK("https://evil.example";"Clique aqui")',
          acquisitionType: 'lot',
          competenceDate: '2026-03-01',
          contractedAmountCents: c(100_000),
        },
        {
          acquisitionId: 'acq-open',
          title: '+Lote "Especial";\nLinha 2',
          acquisitionType: 'pc',
          competenceDate: '2026-04-01',
          contractedAmountCents: c(200_000),
        },
      ],
    })

    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-04',
        cashWindow: { startDate: '2026-03-01', endDate: '2026-04-30' },
        filters: { category: '@GPU' },
      },
      bi03: { status: 'loaded', data: maliciousBi03 },
    })

    const doc = buildBi04ExportDocument(report, {
      companyName: '=CMD|calc!A0',
      exportedAt: '2026-05-05T15:00:00.000Z',
    })
    const csv = serializeBi04ExportToCsv(doc, { delimiter: ';', includeBom: true })

    expect(csv.mimeType).toBe('text/csv;charset=utf-8')
    expect(csv.content.startsWith('\uFEFF')).toBe(true)
    expect(csv.sanitizedFormulaCellsCount).toBeGreaterThanOrEqual(3)
    expect(csv.content).toContain("meta:company_name;'=CMD|calc!A0")
    expect(csv.content).toContain(`"'=HYPERLINK(""https://evil.example"";""Clique aqui"")"`)
    expect(csv.content).toContain(`"'+Lote ""Especial"";\nLinha 2"`)
    expect(csv.content).not.toContain('\0')
  })

  it('reconcilia a exportação da visão consolidada com competência atravessada e leitura truncada da BI-02', () => {
    const opBi01 = buildOperationalMonthlyAnalytics(makeOperationalBi01Dataset(), {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-05',
    })
    const bi02Full = buildBi02Rankings({
      companyId: COMPANY_A,
      query: {
        source: 'operational',
        startDate: '2026-03-01',
        endDate: '2026-04-30',
        groupBy: 'category',
      },
      operational: makeBi02OperationalDataset('complete'),
    })
    if (!bi02Full.available) throw new Error('expected available bi02')

    // Simula truncamento de páginas na BI-02: mesmo com coverage.verified, não é comparável
    const truncatedReport = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-04',
        cashWindow: { startDate: '2026-03-01', endDate: '2026-04-30' },
        rankingGroupBy: 'category',
        rankingMetric: 'volume',
      },
      bi02: {
        status: 'loaded',
        data: {
          ...bi02Full,
          retrieval: {
            pageSize: 500,
            maxPagesPerSection: 40,
            maxRowsPerSection: 20_000,
            sections: [],
            truncated: true,
          },
        },
      },
    })
    expect(truncatedReport.rankings.bi02.truncated).toBe(true)
    expect(truncatedReport.rankings.bi02.isComparable).toBe(false)
    const truncatedDoc = buildBi04ExportDocument(truncatedReport)
    const volRow = truncatedDoc.rows.find(
      (r) => r.section === 'ranking_bi02' && r.dimensionKey === 'category:GPU',
    )!
    expect(volRow.valueState).toBe('partial')

    // Exportação da visão consolidada preserva mês comprovado (75k) e mês atravessado excluído (null)
    const reconciledReport = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'reconciled',
        startMonth: '2026-03',
        endMonth: '2026-05',
        cashWindow: { startDate: '2026-03-01', endDate: '2026-05-05' },
      },
      openingState: { status: 'loaded', data: makePersistedOpening() },
      reconciledEvidence: {
        operationalReport: opBi01,
        snapshotFreshness: 'verified_unchanged',
        legacyPresenceByMonth: [{ competenceKey: '2026-05', readCompleteness: 'complete', legacyRecordCount: 0 }],
        byMonth: [
          {
            competenceKey: '2026-03',
            legacyVerifiedNoCandidateCount: 1,
            legacyVerifiedNoCandidateRevenueCents: 50_000n,
            legacyVerifiedNoCandidateKnownCostCents: 30_000n,
            legacyVerifiedNoCandidateKnownProfitCents: 20_000n,
            legacyVerifiedNoCandidateUnknownCostCount: 0,
            distinctLegacyCount: 1,
            distinctLegacyRevenueCents: 40_000n,
            distinctLegacyKnownCostCents: 25_000n,
            distinctLegacyKnownProfitCents: 15_000n,
            distinctLegacyUnknownCostCount: 0,
            linkedDedupedLegacyCount: 1,
            pendingValueDecisionCount: 0,
            unreconciledLegacyCount: 0,
            notReviewedLegacyCount: 0,
            afterCutoffLegacyCount: 0,
          },
        ],
      },
    })

    const reconciledDoc = buildBi04ExportDocument(reconciledReport)
    const marRec = reconciledDoc.rows.find(
      (r) => r.section === 'reconciled_status' && r.dimensionKey === '2026-03',
    )!
    const aprRec = reconciledDoc.rows.find(
      (r) => r.section === 'reconciled_status' && r.dimensionKey === '2026-04',
    )!
    const totalRec = reconciledDoc.rows.find(
      (r) => r.metricKey === 'reconciled_period_realized_profit',
    )!

    expect(marRec.valueState).toBe('available')
    expect(marRec.rawValue).toBe('75000')
    expect(aprRec.valueState).toBe('unavailable')
    expect(aprRec.rawValue).toBeNull()
    expect(aprRec.label).toContain('Competência atravessada')
    expect(totalRec.valueState).toBe('partial')
    expect(totalRec.rawValue).toBe('125000')
  })
})

describe('BI-04 · mês pós-corte só entra com a ausência de legado comprovada', () => {
  const evaluate = (evidence: Partial<Bi04ReconciledEvidenceInput>) => {
    const operationalReport = buildOperationalMonthlyAnalytics(makeOperationalBi01Dataset(), {
      source: 'operational',
      startMonth: '2026-05',
      endMonth: '2026-05',
    })
    const section = evaluateBi04ReconciledIntersection({
      companyId: COMPANY_A,
      temporal: {
        positionDate: '2026-05-05',
        timezone: TZ,
        competencePeriod: { startMonth: '2026-05', endMonth: '2026-05', focusMonth: '2026-05' },
        cashWindow: { startDate: '2026-05-01', endDate: '2026-05-05', basis: 'effective_cash_date' },
      },
      filters: normalizeBi04Filters(undefined),
      persistedOpening: makePersistedOpening().persisted,
      reconciledEvidence: { operationalReport, snapshotFreshness: 'stale_or_unverified', ...evidence },
    })
    return { section, may: section.months[0]! }
  }
  const presence = (readCompleteness: 'complete' | 'partial', legacyRecordCount: number) => ({
    legacyPresenceByMonth: [{ competenceKey: '2026-05' as const, readCompleteness, legacyRecordCount }],
  })

  it.each([
    ['sem evidência alguma', {}],
    ['sem a competência na leitura', { legacyPresenceByMonth: [] }],
    ['com leitura incompleta', presence('partial', 0)],
  ])('%s: bloqueado, sem tratar o desconhecido como zero', (_label, evidence) => {
    const { section, may } = evaluate(evidence)
    expect(may).toMatchObject({
      zone: 'after_cutoff',
      status: 'blocked_by_overlap_or_coverage',
      includedInTotals: false,
      blockingReasons: ['mig03_after_cutoff_absence_unproven'],
    })
    expect(may.realizedProfit).toMatchObject({ status: 'unavailable', value: null })
    expect(section.intersectionStatus).toBe('blocked')
    expect(section.periodTotals).toBeNull()
  })

  it('leitura completa sem legado admite o mês; com legado, mantém bloqueado', () => {
    const proven = evaluate(presence('complete', 0))
    expect(proven.may.status).toBe('operational_post_cutoff')
    expect(proven.section.intersectionStatus).toBe('post_cutoff_operational_only')

    const present = evaluate(presence('complete', 2))
    expect(present.may).toMatchObject({
      includedInTotals: false,
      excludedAfterCutoffLegacyCount: 2,
      blockingReasons: ['mig03_legacy_records_after_cutoff'],
    })
  })
})

describe('BI-04 · leitor de posição atual não vale como histórico', () => {
  const build = (positionDate: string | null) =>
    buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-05',
        cashWindow: { startDate: '2026-03-01', endDate: '2026-03-31' },
        positionDate,
      },
      finance: { status: 'loaded', data: makeFinanceOverview() },
      salesTotals: { status: 'loaded', data: makeSalesTotals() },
      reservationTotals: { status: 'loaded', data: makeReservationTotals() },
      inventoryTotals: { status: 'loaded', data: makeInventoryTotals() },
      alertsReport: { status: 'loaded', data: makeAlertsData().report },
      alertsCounts: { status: 'loaded', data: makeAlertsData().counts },
    })

  it('data passada bloqueia saldos, compromissos, estoque e alertas e mantém o fluxo da janela', () => {
    const report = build('2026-03-31')
    const gap = { status: 'unavailable', value: null, reason: 'position_history_not_supported' }
    expect(report.finance.cashWindowFlow.status).toBe('available')
    expect(report.finance.cashPosition.registeredMovementsNetCents).toBeNull()
    for (const metric of [
      report.finance.cashPosition.reconciledCashBalance,
      report.finance.commitments.payablesRemaining,
      report.finance.commitments.receivablesRemaining,
      report.finance.commitments.saleChargesOpen,
      report.finance.commitments.refundableReservationDeposits,
    ]) {
      expect(metric).toEqual(gap)
    }
    expect(report.finance.commitments.openReservationCount).toBeNull()
    expect(report.stockAndAlerts).toMatchObject({
      status: 'unavailable',
      unavailableReason: 'position_history_not_supported',
      positionDate: '2026-03-31',
      physicalUnitCount: null,
      costCapital: null,
      alerts: null,
    })
    expect(report.businessPosition.netBusinessPosition.status).toBe('unavailable')
    const rows = buildBi04ExportDocument(report).rows.filter(
      (row) => row.section === 'stock_and_alerts' || row.section === 'business_position',
    )
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((row) => row.valueState === 'unavailable' && row.rawValue === null)).toBe(true)
  })

  it('a data de hoje usa os leitores e um relatório de outro dia não vale por ela', () => {
    expect(build(null).finance.commitments.payablesRemaining.status).toBe('available')
    expect(build('2026-05-05').stockAndAlerts.costCapital).not.toBeNull()

    const stale = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'operational',
        startMonth: '2026-05',
        endMonth: '2026-05',
        cashWindow: { startDate: '2026-05-01', endDate: '2026-05-05' },
      },
      finance: { status: 'loaded', data: makeFinanceOverview({ businessDate: '2026-05-04' }) },
      alertsReport: { status: 'loaded', data: { ...makeAlertsData().report, businessDate: '2026-05-04' } },
    })
    expect(stale.finance.commitments.payablesRemaining).toMatchObject({ reason: 'scope_mismatch' })
    expect(stale.stockAndAlerts).toMatchObject({ status: 'unavailable', unavailableReason: 'scope_mismatch' })
  })
})

describe('BI-04 · abertura não lida não é abertura inexistente', () => {
  it('declara a falha de leitura no consolidado e no caixa', () => {
    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: {
        source: 'reconciled',
        startMonth: '2026-05',
        endMonth: '2026-05',
        cashWindow: { startDate: '2026-05-01', endDate: '2026-05-05' },
      },
      finance: { status: 'loaded', data: makeFinanceOverview() },
      openingState: { status: 'unavailable', reason: 'read_failed' },
    })
    expect(report.reconciled.blockingGaps.map((gap) => gap.code)).toEqual(['mig03_opening_state_unavailable'])
    expect(report.finance.cashPosition.reconciledCashBalance).toMatchObject({
      status: 'partial',
      reason: 'read_failed',
    })
  })
})

describe('BI-04 · caixa na posição a partir da abertura confirmada', () => {
  // Abertura de 2026-04-15 (caixa 500k), posição em 2026-05-05.
  const AFTER_CUTOFF = { startDate: '2026-04-16', endDate: '2026-05-05' }
  const BASE_QUERY: Bi04DashboardQuery = {
    source: 'operational',
    startMonth: '2026-03',
    endMonth: '2026-04',
    cashWindow: { startDate: '2026-04-01', endDate: '2026-04-30' },
  }

  function movements(net: bigint, over: Partial<FinancialOverview> = {}): FinancialOverview {
    const base = makeFinanceOverview(over)
    return { ...base, cashFiltered: { ...base.cashFiltered, netRegisteredMovementsCents: net } }
  }

  function cash(
    params: {
      opening?: OpeningStateSnapshot
      overview?: FinancialOverview | null
      window?: { startDate: string; endDate: string }
      query?: Partial<Bi04DashboardQuery>
      /** Resultado da procura por lançamento até o corte gravado depois da abertura. */
      late?: boolean | 'failed'
      lateCompanyId?: string
    } = {},
  ) {
    const overview = params.overview === undefined ? movements(20_000n) : params.overview
    return buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: { ...BASE_QUERY, ...params.query },
      finance: { status: 'loaded', data: makeFinanceOverview() },
      openingState: { status: 'loaded', data: params.opening ?? makePersistedOpening() },
      ...(overview
        ? {
            postCutoffCash: {
              window: params.window ?? AFTER_CUTOFF,
              overview: { status: 'loaded' as const, data: overview },
            },
          }
        : {}),
      lateCashEntry:
        params.late === 'failed'
          ? { status: 'unavailable', reason: 'read_failed' }
          : { status: 'loaded', data: { companyId: params.lateCompanyId ?? COMPANY_A, found: params.late ?? false } },
    }).finance.cashPosition.reconciledCashBalance
  }

  function openingWithCash(amountCents: number, amountState: 'declared' | 'confirmed_zero'): OpeningStateSnapshot {
    const balances = makePersistedOpening().persisted!.balances.map((balance) =>
      balance.nature === 'cash' ? { ...balance, amountCents: c(amountCents), amountState } : balance,
    )
    return makePersistedOpening({ balances })
  }

  const UNPROVEN = { status: 'partial', knownValue: 500_000n, reason: 'cash_cutoff_reconciliation_unproven' }
  const subtotal = (knownValue: bigint, reason = 'cash_cutoff_coverage_unproven') => ({
    status: 'partial',
    knownValue,
    reason,
  })

  it('soma ao saldo gravado só os movimentos do dia seguinte ao corte, sem declarar o total completo', () => {
    expect(cash()).toEqual(subtotal(520_000n))
    expect(cash({ overview: movements(-500_000n) })).toEqual(subtotal(0n))
  })

  it('aponta o lançamento até o corte gravado depois da abertura, sem somá-lo', () => {
    expect(cash({ late: true })).toEqual(subtotal(520_000n, 'cash_entry_recorded_after_opening'))
    expect(cash({ late: true, overview: null })).toEqual(subtotal(500_000n, 'cash_entry_recorded_after_opening'))
  })

  it('trata a procura que falhou como prova ausente', () => {
    expect(cash({ late: 'failed' })).toEqual(subtotal(520_000n))
  })

  it('distingue saldo zero de abertura ausente', () => {
    const zero = openingWithCash(0, 'confirmed_zero')
    expect(cash({ opening: zero, overview: movements(0n) })).toEqual(subtotal(0n))
    const without = makePersistedOpening()
    expect(cash({ opening: { ...without, persisted: null }, overview: null })).toEqual({
      status: 'partial',
      knownValue: 70_000n,
      reason: 'opening_cash_balance_unconfirmed',
    })
  })

  it('no próprio dia do corte mantém só o saldo gravado, com ou sem lançamento posterior', () => {
    const opening = makePersistedOpening({ referenceDate: '2026-05-05' })
    expect(cash({ opening, overview: null })).toEqual(subtotal(500_000n))
    expect(cash({ opening, overview: movements(9_999n), window: { startDate: '2026-05-05', endDate: '2026-05-05' } }))
      .toEqual(subtotal(500_000n))
    expect(cash({ opening, overview: null, late: true })).toEqual(
      subtotal(500_000n, 'cash_entry_recorded_after_opening'),
    )
  })

  it.each([
    ['período que inclui o dia do corte', { window: { startDate: '2026-04-15', endDate: '2026-05-05' } }],
    ['período que começa depois do dia seguinte', { window: { startDate: '2026-04-17', endDate: '2026-05-05' } }],
    ['período que termina antes da posição', { window: { startDate: '2026-04-16', endDate: '2026-05-04' } }],
    ['leitura de outro dia', { overview: movements(20_000n, { businessDate: '2026-05-06' }) }],
    ['leitura em outro fuso', { overview: movements(20_000n, { timezone: 'America/Manaus' }) }],
    ['abertura gravada em outro fuso', { opening: makePersistedOpening({ serverTimezone: 'America/Manaus' }) }],
    ['falta da leitura própria', { overview: null }],
  ])('não soma movimentos com %s', (_label, params) => {
    expect(cash(params)).toEqual(UNPROVEN)
  })

  it('não exibe saldo de abertura posterior como posição nem informa saldo em data passada', () => {
    expect(cash({ opening: makePersistedOpening({ referenceDate: '2026-05-06' }), overview: null })).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'cash_position_before_opening',
    })
    expect(cash({ query: { positionDate: '2026-04-30' } })).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'position_history_not_supported',
    })
  })

  it('descarta respostas de outra empresa', () => {
    expect(() => cash({ overview: movements(20_000n, { companyId: COMPANY_B }) })).toThrow(Bi04ValidationError)
    expect(() => cash({ lateCompanyId: COMPANY_B })).toThrow(Bi04ValidationError)
  })

  it('não fecha o resultado da empresa enquanto há saldo inicial a receber ou pagar sem baixa', () => {
    const balances = makePersistedOpening().persisted!.balances.map((balance) =>
      balance.nature === 'receivable' ? { ...balance, amountCents: c(30_000), amountState: 'declared' as const } : balance,
    )
    const report = buildBi04DashboardReport({
      companyId: COMPANY_A,
      timezone: TZ,
      businessDate: '2026-05-05',
      query: BASE_QUERY,
      finance: { status: 'loaded', data: makeFinanceOverview() },
      openingState: { status: 'loaded', data: makePersistedOpening({ balances }) },
      postCutoffCash: { window: AFTER_CUTOFF, overview: { status: 'loaded', data: movements(20_000n) } },
    })
    expect(report.businessPosition.components.cash.status).toBe('partial')
    expect(report.businessPosition.netBusinessPosition.status).toBe('partial')
    expect(report.businessPosition.coverageGaps.map((gap) => gap.reason)).toContain(
      'opening_balances_not_linked_to_settlements',
    )
  })
})
