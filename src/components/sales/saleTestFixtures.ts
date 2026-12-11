// Dados sintéticos, usados somente nos testes e na verificação visual. Nunca importar em produção.
import { parseMoneyCents } from '../../domain/contracts'
import type { InventoryListItem } from '../../inventory/types'
import type { ReservationItemSnapshot, ReservationSummary } from '../../reservations/types'
import type {
  ConfirmSaleInput,
  ConfirmSaleResult,
  EligibleSaleReservationDetail,
  EligibleSaleReservationSummary,
  RecordSaleChargeSettlementInput,
  RecordSaleChargeSettlementResult,
  RecordSaleReceiptInput,
  RecordSaleReceiptResult,
  SaleCarriedReservationPayment,
  SaleChargeSummary,
  SaleDetail,
  SaleLineItem,
  SaleListPage,
  SaleSummary,
} from '../../sales/types'

export const cents = (value: number) => parseMoneyCents(value)

export function saleSummary(patch: Partial<SaleSummary> = {}): SaleSummary {
  return {
    id: 'sale-1',
    companyId: 'comp-1',
    status: 'confirmed',
    originKind: 'direct',
    originReservationId: null,
    version: 3,
    deliveryDate: '2026-12-10',
    competenceYear: 2026,
    competenceMonth: 12,
    customerName: 'Cliente Sintético',
    customerContact: null,
    salesChannel: 'whatsapp',
    salesChannelNote: null,
    currencyCode: 'BRL',
    grossAmountCents: cents(90000),
    discountAmountCents: cents(0),
    chargedAmountCents: cents(90000),
    feeAmountCents: cents(3000),
    sellerFreightAmountCents: cents(0),
    totalChargesCents: cents(3000),
    netRevenueAmountCents: cents(87000),
    costCompleteness: 'complete',
    knownCostItemCount: 1,
    unknownCostItemCount: 0,
    totalCostCents: cents(65000),
    profitCents: cents(22000),
    carriedReservationDepositCents: cents(0),
    directReceiptsGrossCents: cents(0),
    directReceiptsNetCashCents: cents(0),
    totalReceivableSettledCents: cents(0),
    receivableRemainingCents: cents(90000),
    receivableStatus: 'open',
    chargesWithheldTotalCents: cents(0),
    chargesPaidSeparatelyTotalCents: cents(0),
    chargesRemainingTotalCents: cents(3000),
    chargeSettlementStatus: 'open',
    totalCashCollectedCents: cents(0),
    netCashEffectCents: cents(0),
    itemCount: 1,
    itemSkus: ['SKU-0001'],
    installmentCount: 1,
    overdueInstallmentCount: 0,
    nextDueDate: '2026-12-20',
    notes: null,
    createdBy: 'user-1',
    recordedAt: '2026-12-10T12:00:00Z',
    updatedAt: '2026-12-10T12:00:00Z',
    ...patch,
  }
}

export function salesPage(patch: Partial<SaleListPage> = {}): SaleListPage {
  return {
    companyId: 'comp-1',
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    totals: {
      totalCount: 1,
      directCount: 1,
      reservationConversionCount: 0,
      openReceivableCount: 1,
      partiallyReceivedCount: 0,
      receivedCount: 0,
      overdueReceivableCount: 0,
      pendingChargeCount: 1,
      completeCostSaleCount: 1,
      incompleteCostSaleCount: 0,
      grossTotalCents: 90000n,
      discountTotalCents: 0n,
      chargedTotalCents: 90000n,
      feeTotalCents: 3000n,
      sellerFreightTotalCents: 0n,
      netRevenueTotalCents: 87000n,
      knownProfitTotalCents: 22000n,
      receivableRemainingTotalCents: 90000n,
      chargeRemainingTotalCents: 3000n,
    },
    filteredTotalCount: 1,
    limit: 25,
    offset: 0,
    hasMore: false,
    items: [saleSummary()],
    ...patch,
  }
}

export function saleLine(patch: Partial<SaleLineItem> = {}): SaleLineItem {
  return {
    id: 'line-1',
    saleId: 'sale-1',
    lineOrder: 1,
    itemId: 'item-1',
    sku: 'SKU-0001',
    title: 'Placa de vídeo sintética',
    category: 'GPU',
    condition: 'used',
    operationalStatusAfterSale: 'sold',
    itemVersionAfterSale: 5,
    originAcquisitionId: 'acq-1',
    originAcquisitionTitle: 'Lote teste',
    originAcquisitionCompetenceDate: '2026-11-05',
    itemEntryDate: '2026-11-06',
    listedPriceCents: cents(95000),
    grossAmountCents: cents(90000),
    discountAmountCents: cents(0),
    chargedAmountCents: cents(90000),
    feeAmountCents: cents(3000),
    sellerFreightAmountCents: cents(0),
    allocatedChargesCents: cents(3000),
    netRevenueAmountCents: cents(87000),
    costState: 'known',
    costOrigin: 'acquisition_plus_direct_costs',
    allocatedCostCents: cents(60000),
    directCostCents: cents(5000),
    directCostEntryCount: 1,
    totalCostCents: cents(65000),
    profitCents: cents(22000),
    deliveryDate: '2026-12-10',
    competenceYear: 2026,
    competenceMonth: 12,
    ...patch,
  }
}

export function feeCharge(patch: Partial<SaleChargeSummary> = {}): SaleChargeSummary {
  return {
    id: 'charge-fee',
    saleId: 'sale-1',
    chargeKind: 'sale_fee',
    description: 'Taxa de venda',
    counterpartyName: 'Marketplace Sintético',
    dueDate: '2026-12-15',
    originalAmountCents: cents(3000),
    withheldAmountCents: cents(0),
    paidSeparatelyCents: cents(0),
    settledAmountCents: cents(0),
    remainingAmountCents: cents(3000),
    status: 'open',
    isOverdue: false,
    settlementCount: 0,
    ...patch,
  }
}

export function saleDetail(
  patch: Partial<SaleDetail> = {},
  salePatch: Partial<SaleSummary> = {},
): SaleDetail {
  return {
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    sale: saleSummary(salePatch),
    lines: [saleLine()],
    conversionSource: null,
    carriedReservationPayments: [],
    installments: [
      {
        id: 'inst-1',
        saleId: 'sale-1',
        sequenceNumber: 1,
        label: 'Entrada combinada',
        dueDate: '2026-12-20',
        expectedAmountCents: cents(90000),
        receivedAmountCents: cents(0),
        remainingAmountCents: cents(90000),
        status: 'pending',
        isOverdue: false,
        notes: null,
      },
    ],
    receipts: [],
    charges: [feeCharge()],
    chargeSettlements: [],
    ...patch,
  }
}

export function carriedPayment(
  patch: Partial<SaleCarriedReservationPayment> = {},
): SaleCarriedReservationPayment {
  return {
    reservationPaymentId: 'rpay-1',
    reservationId: 'res-1',
    cashEntryId: 'cash-orig-1',
    paymentKind: 'deposit',
    effectiveDate: '2026-11-28',
    originalAmountCents: cents(50000),
    refundedAmountCents: cents(0),
    netAppliedCents: cents(50000),
    paymentMethod: 'pix',
    reconciliationStatus: 'unreconciled',
    notes: null,
    recordedAt: '2026-11-28T12:00:00Z',
    ...patch,
  }
}

/** Venda convertida de reserva: R$ 1.500 com sinal de R$ 500 já creditado. */
export function convertedDetail(): SaleDetail {
  return saleDetail(
    {
      lines: [
        saleLine({
          grossAmountCents: cents(150000),
          chargedAmountCents: cents(150000),
          feeAmountCents: cents(0),
          allocatedChargesCents: cents(0),
          netRevenueAmountCents: cents(150000),
          totalCostCents: cents(80000),
          allocatedCostCents: cents(80000),
          directCostCents: cents(0),
          costOrigin: 'acquisition_allocation',
          profitCents: cents(70000),
        }),
      ],
      conversionSource: {
        reservationId: 'res-1',
        reservationVersionBeforeConversion: 2,
        reservationVersionAfterConversion: 3,
        reservationExpiresOn: '2026-12-20',
        reservationAgreedAmountCents: cents(150000),
        reservationTotalReceivedCents: 50000n,
        reservationTotalRefundedCents: 0n,
        reservationNetDepositCents: cents(50000),
        convertedAt: '2026-12-10T12:00:00Z',
      },
      carriedReservationPayments: [carriedPayment()],
      charges: [],
      installments: [],
    },
    {
      originKind: 'reservation_conversion',
      originReservationId: 'res-1',
      grossAmountCents: cents(150000),
      chargedAmountCents: cents(150000),
      feeAmountCents: cents(0),
      totalChargesCents: cents(0),
      netRevenueAmountCents: cents(150000),
      totalCostCents: cents(80000),
      profitCents: cents(70000),
      carriedReservationDepositCents: cents(50000),
      totalReceivableSettledCents: cents(50000),
      receivableRemainingCents: cents(100000),
      receivableStatus: 'partially_received',
      chargesRemainingTotalCents: cents(0),
      chargeSettlementStatus: 'none',
      totalCashCollectedCents: cents(50000),
      netCashEffectCents: cents(50000),
      installmentCount: 0,
      nextDueDate: null,
    },
  )
}

export function inventoryRow(
  id = 'item-1',
  sku = 'SKU-0001',
  version = 4,
  patch: {
    cost?: number | null
    direct?: number
    listed?: number | null
  } = {},
): InventoryListItem {
  const cost = patch.cost === undefined ? 60000 : patch.cost
  return {
    item: {
      id,
      company_id: 'comp-1',
      origin_acquisition_id: 'acq-1',
      sku,
      category: 'GPU',
      title: `Peça sintética ${sku}`,
      brand: null,
      model: null,
      serial_number: null,
      condition: 'used',
      operational_status: 'available',
      entry_date: '2026-11-06',
      currency_code: 'BRL',
      allocated_cost_cents: cost === null ? null : cents(cost),
      listed_price_cents: patch.listed === null ? null : cents(patch.listed ?? 95000),
      notes: null,
      recorded_by_source: 'user',
      created_by: null,
      recorded_at: '2026-11-06T12:00:00Z',
      updated_at: '2026-11-06T12:00:00Z',
      version,
    },
    origin: null,
    costState: cost === null ? 'unknown' : 'allocated',
    directCostCents: cents(patch.direct ?? 0),
    isPhysical: true,
    isAvailable: true,
    ageState: 'known',
    ageDays: 10,
  } as InventoryListItem
}

export function byIds(
  ids: readonly string[],
  available: readonly InventoryListItem[] = [
    inventoryRow('item-1', 'SKU-0001', 4, { direct: 5000 }),
    inventoryRow('item-2', 'SKU-0002', 7, { cost: null }),
  ],
) {
  return {
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    items: ids.flatMap((id) => available.filter((row) => row.item.id === id)),
    unavailableItemIds: ids.filter((id) => !available.some((row) => row.item.id === id)),
  }
}

export function eligibleReservationSummary(
  patch: Partial<EligibleSaleReservationSummary> = {},
): EligibleSaleReservationSummary {
  return {
    reservationId: 'res-1',
    version: 2,
    expiresOn: '2026-12-20',
    customerName: 'Cliente Sintético',
    customerContact: null,
    agreedAmountCents: cents(150000),
    totalReceivedCents: 50000n,
    totalRefundedCents: 0n,
    netDepositCents: cents(50000),
    itemCount: 1,
    itemSkus: ['SKU-0001'],
    paymentCount: 1,
    notes: null,
    recordedAt: '2026-11-28T12:00:00Z',
    ...patch,
  }
}

function reservationSummary(patch: Partial<ReservationSummary> = {}): ReservationSummary {
  return {
    id: 'res-1',
    companyId: 'comp-1',
    status: 'open',
    displayState: 'open',
    isExpiredPending: false,
    version: 2,
    customerName: 'Cliente Sintético',
    customerContact: 'contato@exemplo.test',
    currencyCode: 'BRL',
    agreedAmountCents: cents(150000),
    totalReceivedCents: 50000n,
    totalRefundedCents: 0n,
    netReceivedCents: cents(50000),
    retainedAmountCents: cents(0),
    remainingAgreedCents: cents(100000),
    unsettledDepositCents: cents(50000),
    depositHandlingStatus: 'pending_settlement',
    expiresOn: '2026-12-20',
    itemCount: 1,
    itemSkus: ['SKU-0001'],
    installmentCount: 0,
    overdueInstallmentCount: 0,
    nextDueDate: null,
    notes: null,
    closedAt: null,
    closedAction: null,
    closedReason: null,
    closedBy: null,
    createdBy: 'user-1',
    recordedAt: '2026-11-28T12:00:00Z',
    updatedAt: '2026-11-28T12:00:00Z',
    ...patch,
  }
}

export function reservedUnit(patch: Partial<ReservationItemSnapshot> = {}): ReservationItemSnapshot {
  return {
    reservationItemId: 'ri-1',
    itemId: 'item-1',
    sku: 'SKU-0001',
    title: 'Placa de vídeo sintética',
    category: 'GPU',
    condition: 'used',
    operationalStatus: 'reserved',
    itemVersion: 4,
    originAcquisitionId: 'acq-1',
    originAcquisitionTitle: 'Lote teste',
    allocatedCostCents: cents(80000),
    directCostCents: cents(0),
    totalCostCents: cents(80000),
    listedPriceCents: cents(160000),
    reservedAt: '2026-11-28T12:00:00Z',
    releasedAt: null,
    ...patch,
  }
}

export function eligibleReservation(
  patch: Partial<EligibleSaleReservationDetail> = {},
  reservationPatch: Partial<ReservationSummary> = {},
): EligibleSaleReservationDetail {
  return {
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    isEligibleForConversion: true,
    ineligibilityReason: null,
    reservation: reservationSummary(reservationPatch),
    items: [reservedUnit()],
    payments: [],
    refunds: [],
    installments: [],
    carriedPayments: [carriedPayment()],
    ...patch,
  }
}

export const NETWORK = { ok: false as const, code: 'network' as const, message: 'Resposta perdida.' }

export function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

export function confirmResult(input: ConfirmSaleInput): ConfirmSaleResult {
  const gross = input.items.reduce((total, item) => total + item.grossAmountCents, 0)
  const discount = input.discountAmountCents ?? 0
  const charged = gross - discount
  const deposit = input.originKind === 'reservation_conversion' ? input.expectedNetDepositCents : 0
  const receipt = input.initialReceipt
  const held = (receipt?.withheldFeeCents ?? 0) + (receipt?.withheldFreightCents ?? 0)
  return {
    replayed: false,
    executionId: 'exec-1',
    saleId: 'sale-1',
    originKind: input.originKind,
    originReservationId: input.originKind === 'reservation_conversion' ? input.reservationId : null,
    status: 'confirmed',
    version: 1,
    deliveryDate: input.deliveryDate,
    competenceYear: 2026,
    competenceMonth: 12,
    itemCount: input.items.length,
    itemIds: input.items.map((item) => item.itemId),
    grossAmountCents: cents(gross),
    discountAmountCents: cents(discount),
    chargedAmountCents: cents(charged),
    feeAmountCents: cents(input.feeAmountCents ?? 0),
    sellerFreightAmountCents: cents(input.sellerFreightAmountCents ?? 0),
    netRevenueAmountCents: cents(charged - (input.feeAmountCents ?? 0)),
    costCompleteness: 'complete',
    totalCostCents: cents(65000),
    profitCents: cents(22000),
    carriedReservationDepositCents: cents(deposit),
    carriedReservationPaymentCount: deposit > 0 ? 1 : 0,
    initialReceiptId: receipt ? 'receipt-1' : null,
    initialReceiptCashEntryId: receipt ? 'cash-1' : null,
    initialReceiptGrossCents: receipt ? receipt.grossAmountCents : null,
    initialReceiptNetCashCents: receipt ? cents(receipt.grossAmountCents - held) : null,
    initialChargeSettlementIds: [],
    // Diferente da subtração local: o exibido após gravar é o do servidor.
    receivableRemainingCents: cents(charged - deposit - (receipt?.grossAmountCents ?? 0) + 1),
    receivableStatus: 'open',
    chargesRemainingTotalCents: cents(input.feeAmountCents ?? 0),
    chargeSettlementStatus: (input.feeAmountCents ?? 0) > 0 ? 'open' : 'none',
    recordedAt: '2026-12-11T12:00:00Z',
  }
}

export function receiptResult(input: RecordSaleReceiptInput): RecordSaleReceiptResult {
  const held = (input.withheldFeeCents ?? 0) + (input.withheldFreightCents ?? 0)
  return {
    replayed: false,
    executionId: 'exec-2',
    receiptId: 'receipt-2',
    cashEntryId: input.grossAmountCents - held > 0 ? 'cash-2' : null,
    saleId: input.saleId,
    installmentId: input.installmentId ?? null,
    grossAmountCents: input.grossAmountCents,
    withheldFeeCents: cents(input.withheldFeeCents ?? 0),
    withheldFreightCents: cents(input.withheldFreightCents ?? 0),
    netCashInflowCents: cents(input.grossAmountCents - held),
    effectiveDate: input.effectiveDate,
    paymentMethod: input.paymentMethod ?? null,
    totalReceivableSettledCents: cents(input.grossAmountCents),
    // Diferente da subtração local: o exibido após gravar é o do servidor.
    receivableRemainingCents: cents(60001),
    receivableStatus: 'partially_received',
    chargesRemainingTotalCents: cents(3000 - (input.withheldFeeCents ?? 0)),
    chargeSettlementStatus: 'open',
    previousVersion: input.expectedVersion,
    version: input.expectedVersion + 1,
    recordedAt: '2026-12-11T12:00:00Z',
  }
}

export function settlementResult(
  input: RecordSaleChargeSettlementInput,
): RecordSaleChargeSettlementResult {
  return {
    replayed: false,
    executionId: 'exec-3',
    settlementId: 'settlement-1',
    cashEntryId: 'cash-3',
    saleId: input.saleId,
    chargeId: input.chargeId,
    chargeKind: 'sale_fee',
    amountCents: input.amountCents,
    effectiveDate: input.effectiveDate,
    paymentMethod: input.paymentMethod ?? null,
    chargeSettledTotalCents: input.amountCents,
    chargeRemainingCents: cents(1234),
    chargeStatus: 'partially_settled',
    saleChargesRemainingTotalCents: cents(1234),
    saleChargeSettlementStatus: 'partially_settled',
    previousVersion: input.expectedVersion,
    version: input.expectedVersion + 1,
    recordedAt: '2026-12-11T12:00:00Z',
  }
}
