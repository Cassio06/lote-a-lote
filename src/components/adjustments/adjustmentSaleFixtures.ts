// Fixtures sintéticas, usadas somente nos testes. Nunca importar em produção.
import { vi, type Mock } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import type { InventoryItemDetail, InventoryService } from '../../inventory/types'
import type {
  ReconciledSaleAdjustmentCommand,
  RecordSaleAdjustmentInput,
  RecordSaleAdjustmentResult,
  RecordSaleChargeRecoveryInput,
  RecordSaleChargeRecoveryResult,
  RecordSaleRefundInput,
  RecordSaleRefundResult,
  SaleDetail,
  SaleResult,
  SalesAdjustmentOperations,
} from '../../sales/types'
import { createService } from '../sales/saleTestService'
import { carriedPayment, inventoryRow, cents, feeCharge, saleDetail, saleLine } from '../sales/saleTestFixtures'

/**
 * Kit de duas unidades vendido em março: R$ 1.000,01 cobrados (600,01 + 400,00), sinal reaproveitado de
 * R$ 200,00 e recebimento direto de R$ 300,00 com taxa retida de R$ 50,00. Saldo a receber: R$ 500,01.
 */
/** Versões vigentes lidas do estoque; diferentes das versões após a venda de propósito. */
export const VERSIONS = { 'item-1': 41, 'item-2': 42 } as const

export function kitDetail(patch: Partial<SaleDetail> = {}, salePatch = {}): SaleDetail {
  return saleDetail(
    {
      businessDate: '2026-12-11',
      lines: [
        saleLine({ id: 'line-1', itemId: 'item-1', title: 'GPU Teste', sku: 'GPU-1', chargedAmountCents: cents(60001), totalCostCents: cents(40000), itemVersionAfterSale: 5, remainingAdjustableRevenueCents: cents(60001), adjustedRevenueTotalCents: cents(0) }),
        saleLine({ id: 'line-2', itemId: 'item-2', title: 'Placa-mãe Teste', sku: 'MB-1', chargedAmountCents: cents(40000), totalCostCents: null, allocatedCostCents: null, itemVersionAfterSale: 8, remainingAdjustableRevenueCents: cents(40000), adjustedRevenueTotalCents: cents(0) }),
      ],
      carriedReservationPayments: [carriedPayment({ id: 'car-1', netAppliedCents: cents(20000), originalAmountCents: cents(20000), effectiveDate: '2026-03-02' })],
      receipts: [
        {
          id: 'rec-1',
          saleId: 'sale-1',
          cashEntryId: 'cash-1',
          installmentId: null,
          grossAmountCents: cents(30000),
          withheldFeeCents: cents(5000),
          withheldFeeChargeId: 'charge-fee',
          withheldFreightCents: cents(0),
          withheldFreightChargeId: null,
          netCashInflowCents: cents(25000),
          refundedAmountCents: cents(0),
          refundableRemainingCents: cents(30000),
          effectiveDate: '2026-03-12',
          paymentMethod: 'pix',
          reconciliationStatus: 'unreconciled',
          actorUserId: null,
          actorSource: 'user',
          notes: null,
          recordedAt: '2026-03-12T12:00:00Z',
        },
      ],
      charges: [feeCharge({ id: 'charge-fee', withheldAmountCents: cents(5000), settledAmountCents: cents(5000), recoveredAmountCents: cents(0), recoverableRemainingCents: cents(5000) })],
      ...patch,
    },
    {
      deliveryDate: '2026-03-10',
      chargedAmountCents: cents(100001),
      totalReceivableSettledCents: cents(50000),
      receivableRemainingCents: cents(50001),
      cancelledReceivableCents: cents(0),
      adjustedRevenueTotalCents: cents(0),
      refundedAmountTotalCents: cents(0),
      version: 7,
      ...salePatch,
    },
  )
}

export function adjustmentResult(input: RecordSaleAdjustmentInput, replayed = false): RecordSaleAdjustmentResult {
  return {
    replayed,
    executionId: 'exec-1',
    adjustmentId: 'adj-1',
    saleId: input.saleId,
    adjustmentKind: input.adjustmentKind,
    effectiveDate: input.effectiveDate,
    competenceYear: 2026,
    competenceMonth: 4,
    affectedLineCount: 1,
    returnedItemCount: 1,
    revenueAdjustmentCents: cents(60001),
    cancelledReceivableCents: cents(50001),
    costCompleteness: 'complete',
    reintegratedCostCents: cents(40000),
    profitImpactCents: parseMoneyCents(-20001, { allowNegative: true }),
    returnedItems: [],
    receivableRemainingCents: cents(0),
    receivableStatus: 'cancelled',
    cancelledReceivableTotalCents: cents(50001),
    adjustedRevenueTotalCents: cents(60001),
    refundableRemainingTotalCents: cents(50000),
    adjustmentStatus: 'partial_return',
    previousVersion: 7,
    version: 8,
    recordedAt: '2026-04-20T12:00:00Z',
  }
}

export function refundResult(input: RecordSaleRefundInput, replayed = false): RecordSaleRefundResult {
  return {
    replayed,
    executionId: 'exec-2',
    refundId: 'ref-1',
    cashEntryId: 'cash-9',
    saleId: input.saleId,
    saleAdjustmentId: null,
    sourceKind: input.sourceKind,
    saleReceiptId: input.saleReceiptId ?? null,
    carriedReservationPaymentId: null,
    originReservationPaymentId: null,
    amountCents: input.amountCents,
    effectiveDate: input.effectiveDate,
    paymentMethod: null,
    reason: input.reason,
    sourceRefundedTotalCents: input.amountCents,
    sourceRefundableRemainingCents: cents(0),
    saleRefundedTotalCents: input.amountCents,
    saleRefundableRemainingCents: cents(20000),
    previousVersion: 8,
    version: 9,
    recordedAt: '2026-05-02T12:00:00Z',
  }
}

export function recoveryResult(input: RecordSaleChargeRecoveryInput, replayed = false): RecordSaleChargeRecoveryResult {
  return {
    replayed,
    executionId: 'exec-3',
    recoveryId: 'rec-1',
    cashEntryId: 'cash-10',
    saleId: input.saleId,
    saleAdjustmentId: null,
    chargeId: input.chargeId,
    chargeKind: 'sale_fee',
    amountCents: input.amountCents,
    effectiveDate: input.effectiveDate,
    competenceYear: 2026,
    competenceMonth: 5,
    paymentMethod: null,
    reason: input.reason,
    creditReference: null,
    chargeRecoveredTotalCents: input.amountCents,
    chargeRecoverableRemainingCents: cents(0),
    saleChargeRecoveredTotalCents: input.amountCents,
    previousVersion: 9,
    version: 10,
    recordedAt: '2026-05-10T12:00:00Z',
  }
}

const adjustmentFailure = <T,>(code: 'network' | 'unknown'): SaleResult<T> => ({
  ok: false,
  code,
  message: 'Falha de rede sintética.',
})
export { adjustmentFailure }

/** Serviço de Vendas falso com as cinco operações pós-venda, sempre bem-sucedidas por padrão. */
type AdjustmentMocks = { [K in keyof SalesAdjustmentOperations]: Mock<SalesAdjustmentOperations[K]> }

export function createAdjustmentService(overrides: Partial<AdjustmentMocks> = {}) {
  const base = createService()
  const operations = {
    recordAdjustment: vi.fn(async (input: RecordSaleAdjustmentInput): Promise<SaleResult<RecordSaleAdjustmentResult>> => ({
      ok: true,
      data: adjustmentResult(input),
    })),
    recordRefund: vi.fn(async (input: RecordSaleRefundInput): Promise<SaleResult<RecordSaleRefundResult>> => ({
      ok: true,
      data: refundResult(input),
    })),
    recordChargeRecovery: vi.fn(
      async (input: RecordSaleChargeRecoveryInput): Promise<SaleResult<RecordSaleChargeRecoveryResult>> => ({
        ok: true,
        data: recoveryResult(input),
      }),
    ),
    checkAdjustmentCommandResult: vi.fn(async (): Promise<SaleResult<ReconciledSaleAdjustmentCommand>> => ({
      ok: true,
      data: { status: 'not_found' },
    })),
    abandonAdjustmentCommand: vi.fn(async () => ({ ok: true as const, data: { outcome: 'abandoned' as const } })),
    ...overrides,
  }
  return { ...base, ...operations }
}

export type FakeAdjustmentService = ReturnType<typeof createAdjustmentService>

/** Detalhe de estoque sintético com a versão vigente informada. */
export function inventoryDetailAt(itemId: string, version: number): InventoryItemDetail {
  return {
    row: inventoryRow(itemId, `SKU-${itemId}`, version),
    origin: null,
    events: [],
    cycles: [],
    disposal: null,
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
  }
}

/** Fonte de versões vigentes falsa: só `getItemDetail`, como o contrato mínimo da montagem. */
export function createVersionSource(versions: Readonly<Record<string, number>> = VERSIONS) {
  return {
    getItemDetail: vi.fn<InventoryService['getItemDetail']>(async (_companyId, itemId) => {
      const version = versions[itemId]
      return version === undefined
        ? { ok: false, code: 'not_found', message: 'Unidade não encontrada.' }
        : { ok: true, data: inventoryDetailAt(itemId, version) }
    }),
  }
}
