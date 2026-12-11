// Dados sintéticos, usados somente nos testes. Nunca importar em código de produção.
import { vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import type { InventoryListItem } from '../../inventory/types'
import type {
  CloseReservationInput,
  CreateReservationInput,
  RecordReservationPaymentInput,
  RecordReservationRefundInput,
  ReservationDetail,
  ReservationItemSnapshot,
  ReservationListPage,
  ReservationPaymentItem,
  ReservationSummary,
  ReservationsService,
} from '../../reservations/types'

export const cents = (value: number) => parseMoneyCents(value)

export function summary(patch: Partial<ReservationSummary> = {}): ReservationSummary {
  return {
    id: 'res-1',
    companyId: 'comp-1',
    status: 'open',
    displayState: 'open',
    isExpiredPending: false,
    version: 2,
    customerName: 'Cliente Sintético',
    customerContact: null,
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
    installmentCount: 1,
    overdueInstallmentCount: 0,
    nextDueDate: '2026-12-18',
    notes: null,
    closedAt: null,
    closedAction: null,
    closedReason: null,
    closedBy: null,
    createdBy: 'user-1',
    recordedAt: '2026-12-10T12:00:00Z',
    updatedAt: '2026-12-10T12:00:00Z',
    ...patch,
  }
}

export function listPage(patch: Partial<ReservationListPage> = {}): ReservationListPage {
  return {
    companyId: 'comp-1',
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    totals: {
      totalCount: 1,
      openCount: 1,
      expiredPendingCount: 0,
      cancelledCount: 0,
      expiredCount: 0,
      openAgreedTotalCents: 150000n,
      openNetReceivedTotalCents: 50000n,
      openRemainingTotalCents: 100000n,
      unlinkedLegacyReservedItemCount: 0,
    },
    filteredTotalCount: 1,
    limit: 25,
    offset: 0,
    hasMore: false,
    items: [summary()],
    legacyReservedItems: [],
    ...patch,
  }
}

export function unit(patch: Partial<ReservationItemSnapshot> = {}): ReservationItemSnapshot {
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
    listedPriceCents: null,
    reservedAt: '2026-12-10T12:00:00Z',
    releasedAt: null,
    ...patch,
  }
}

export function payment(patch: Partial<ReservationPaymentItem> = {}): ReservationPaymentItem {
  return {
    id: 'pay-1',
    reservationId: 'res-1',
    cashEntryId: 'cash-1',
    installmentId: null,
    paymentKind: 'deposit',
    amountCents: cents(50000),
    refundedAmountCents: cents(0),
    refundableRemainingCents: cents(50000),
    effectiveDate: '2026-12-10',
    paymentMethod: 'pix',
    reconciliationStatus: 'unreconciled',
    notes: null,
    actorUserId: 'user-1',
    actorSource: 'user',
    recordedAt: '2026-12-10T12:00:00Z',
    ...patch,
  }
}

export function detail(
  patch: Partial<ReservationDetail> = {},
  reservationPatch: Partial<ReservationSummary> = {},
): ReservationDetail {
  const reservation = summary(reservationPatch)
  return {
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    reservation,
    depositResolution: {
      handlingStatus: reservation.depositHandlingStatus,
      totalReceivedCents: reservation.totalReceivedCents,
      totalRefundedCents: reservation.totalRefundedCents,
      netReceivedCents: reservation.netReceivedCents,
      retainedAmountCents: reservation.retainedAmountCents,
      unsettledBalanceCents: reservation.unsettledDepositCents,
      retentionConfirmedAt: null,
      retentionConfirmedBy: null,
      retentionReason: null,
    },
    items: [unit()],
    installments: [
      {
        id: 'inst-1',
        reservationId: 'res-1',
        sequenceNumber: 1,
        label: 'Entrada combinada',
        dueDate: '2026-12-18',
        expectedAmountCents: cents(60000),
        receivedAmountCents: cents(0),
        remainingAmountCents: cents(60000),
        status: 'pending',
        isOverdue: false,
        notes: null,
      },
    ],
    payments: [payment()],
    refunds: [],
    ...patch,
  }
}

export function eligible(
  id = 'item-1',
  sku = 'SKU-0001',
  version = 4,
): InventoryListItem {
  return {
    item: {
      id,
      company_id: 'comp-1',
      origin_acquisition_id: null,
      sku,
      category: 'GPU',
      title: `Peça sintética ${sku}`,
      brand: null,
      model: null,
      serial_number: null,
      condition: 'used',
      operational_status: 'available',
      entry_date: null,
      currency_code: 'BRL',
      allocated_cost_cents: null,
      listed_price_cents: cents(160000),
      notes: null,
      recorded_by_source: 'user',
      created_by: null,
      recorded_at: '2026-12-01T12:00:00Z',
      updated_at: '2026-12-01T12:00:00Z',
      version,
    },
    origin: null,
    costState: 'unknown',
    isPhysical: true,
    isAvailable: true,
    ageState: 'no_entry_date',
    ageDays: null,
  }
}

/** Resposta da consulta por ID: o que não está em `available` volta como indisponível. */
export function byIds(
  ids: readonly string[],
  available: readonly InventoryListItem[] = [eligible(), eligible('item-2', 'SKU-0002', 7)],
) {
  return {
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    items: ids.flatMap((id) => available.filter((row) => row.item.id === id)),
    unavailableItemIds: ids.filter((id) => !available.some((row) => row.item.id === id)),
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

export function createResult(input: CreateReservationInput) {
  return {
    replayed: false,
    executionId: 'exec-1',
    reservationId: 'res-1',
    status: 'open' as const,
    version: 1,
    agreedAmountCents: input.agreedAmountCents,
    expiresOn: input.expiresOn,
    itemCount: input.items.length,
    itemIds: input.items.map((item) => item.itemId),
    initialPaymentId: input.initialPayment ? 'pay-1' : null,
    initialCashEntryId: input.initialPayment ? 'cash-1' : null,
    initialPaymentCents: input.initialPayment?.amountCents ?? null,
    initialPaymentDate: input.initialPayment?.effectiveDate ?? null,
    recordedAt: '2026-12-11T12:00:00Z',
  }
}

export function paymentResult(input: RecordReservationPaymentInput) {
  return {
    replayed: false,
    executionId: 'exec-2',
    paymentId: 'pay-2',
    cashEntryId: 'cash-2',
    reservationId: input.reservationId,
    installmentId: input.installmentId ?? null,
    paymentKind: input.paymentKind ?? ('complement' as const),
    amountCents: input.amountCents,
    effectiveDate: input.effectiveDate,
    paymentMethod: input.paymentMethod ?? null,
    totalReceivedCents: 80000n,
    totalRefundedCents: 0n,
    netReceivedCents: cents(80000),
    // Diferente da subtração local: o exibido após gravar é o do servidor.
    remainingAgreedCents: cents(69999),
    previousVersion: input.expectedVersion,
    version: input.expectedVersion + 1,
    recordedAt: '2026-12-11T12:00:00Z',
  }
}

export function refundResult(input: RecordReservationRefundInput) {
  return {
    replayed: false,
    executionId: 'exec-3',
    refundId: 'ref-1',
    cashEntryId: 'cash-3',
    reservationId: input.reservationId,
    paymentId: input.paymentId,
    amountCents: input.amountCents,
    effectiveDate: input.effectiveDate,
    paymentMethod: input.paymentMethod ?? null,
    paymentRefundedTotalCents: input.amountCents,
    paymentRefundableRemainingCents: cents(30000),
    reservationTotalRefundedCents: BigInt(input.amountCents),
    reservationNetReceivedCents: cents(30000),
    previousVersion: input.expectedVersion,
    version: input.expectedVersion + 1,
    recordedAt: '2026-12-11T12:00:00Z',
  }
}

export function closeResult(input: CloseReservationInput) {
  return {
    replayed: false,
    executionId: 'exec-4',
    reservationId: input.reservationId,
    action: input.action,
    status: input.action === 'cancel' ? ('cancelled' as const) : ('expired' as const),
    releasedItemIds: ['item-1'],
    releasedItemCount: 1,
    totalReceivedCents: 50000n,
    totalRefundedCents: 0n,
    retainedAmountCents: input.retainedAmountCents ?? cents(0),
    depositHandlingStatus: 'retained' as const,
    retentionReason: input.retentionReason ?? null,
    reason: input.reason,
    previousVersion: input.expectedVersion,
    version: input.expectedVersion + 1,
    closedAt: '2026-12-11T12:00:00Z',
  }
}

export function createService() {
  return {
    listReservations: vi.fn<ReservationsService['listReservations']>(async () => ({
      ok: true,
      data: listPage(),
    })),
    getReservationDetail: vi.fn<ReservationsService['getReservationDetail']>(async () => ({
      ok: true,
      data: detail(),
    })),
    queryEligibleItems: vi.fn<ReservationsService['queryEligibleItems']>(async () => ({
      ok: true,
      data: {
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        items: [eligible(), eligible('item-2', 'SKU-0002', 7)],
        totalCount: 2,
        limit: 25,
        offset: 0,
        hasMore: false,
      },
    })),
    getEligibleItemsByIds: vi.fn<ReservationsService['getEligibleItemsByIds']>(
      async (_company, ids) => ({ ok: true, data: byIds(ids) }),
    ),
    createReservation: vi.fn<ReservationsService['createReservation']>(async (input) => ({
      ok: true,
      data: createResult(input),
    })),
    recordPayment: vi.fn<ReservationsService['recordPayment']>(async (input) => ({
      ok: true,
      data: paymentResult(input),
    })),
    recordRefund: vi.fn<ReservationsService['recordRefund']>(async (input) => ({
      ok: true,
      data: refundResult(input),
    })),
    closeReservation: vi.fn<ReservationsService['closeReservation']>(async (input) => ({
      ok: true,
      data: closeResult(input),
    })),
    checkCommandResult: vi.fn<ReservationsService['checkCommandResult']>(async () => ({
      ok: true,
      data: { status: 'not_found' },
    })),
    abandonCommand: vi.fn<ReservationsService['abandonCommand']>(async () => ({
      ok: true,
      data: { outcome: 'abandoned' },
    })),
  }
}

export type FakeReservationsService = ReturnType<typeof createService>
