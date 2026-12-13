// Serviço falso, usado somente nos testes. Nunca importar em produção.
import { vi } from 'vitest'
import type { SalesService } from '../../sales/types'
import {
  byIds,
  confirmResult,
  eligibleReservation,
  eligibleReservationSummary,
  inventoryRow,
  receiptResult,
  saleDetail,
  salesPage,
  settlementResult,
} from './saleTestFixtures'

export function createService() {
  return {
    listSales: vi.fn<SalesService['listSales']>(async () => ({ ok: true, data: salesPage() })),
    getSaleDetail: vi.fn<SalesService['getSaleDetail']>(async () => ({
      ok: true,
      data: saleDetail(),
    })),
    queryEligibleItems: vi.fn<SalesService['queryEligibleItems']>(async () => ({
      ok: true,
      data: {
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        items: [
          inventoryRow('item-1', 'SKU-0001', 4, { direct: 5000 }),
          inventoryRow('item-2', 'SKU-0002', 7, { cost: null }),
        ],
        totalCount: 2,
        limit: 25,
        offset: 0,
        hasMore: false,
      },
    })),
    getEligibleItemsByIds: vi.fn<SalesService['getEligibleItemsByIds']>(async (_company, ids) => ({
      ok: true,
      data: byIds(ids),
    })),
    queryEligibleReservations: vi.fn<SalesService['queryEligibleReservations']>(async () => ({
      ok: true,
      data: {
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        items: [eligibleReservationSummary()],
        totalCount: 1,
        limit: 25,
        offset: 0,
        hasMore: false,
      },
    })),
    getEligibleReservationForSale: vi.fn<SalesService['getEligibleReservationForSale']>(async () => ({
      ok: true,
      data: eligibleReservation(),
    })),
    confirmSale: vi.fn<SalesService['confirmSale']>(async (input) => ({
      ok: true,
      data: confirmResult(input),
    })),
    recordReceipt: vi.fn<SalesService['recordReceipt']>(async (input) => ({
      ok: true,
      data: receiptResult(input),
    })),
    recordChargeSettlement: vi.fn<SalesService['recordChargeSettlement']>(async (input) => ({
      ok: true,
      data: settlementResult(input),
    })),
    checkCommandResult: vi.fn<SalesService['checkCommandResult']>(async () => ({
      ok: true,
      data: { status: 'not_found' },
    })),
    abandonCommand: vi.fn<SalesService['abandonCommand']>(async () => ({
      ok: true,
      data: { outcome: 'abandoned' },
    })),
  }
}

export type FakeSalesService = ReturnType<typeof createService>
