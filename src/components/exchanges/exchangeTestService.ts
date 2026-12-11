// Serviço falso, usado somente nos testes e na verificação visual. Nunca importar em produção.
import { vi } from 'vitest'
import type { ExchangesService } from '../../exchanges/types'
import {
  byIds,
  catalogRows,
  confirmResult,
  exchangeDetail,
  exchangesPage,
  reviewSnapshotFor,
} from './exchangeTestFixtures'

export function createService() {
  return {
    listExchanges: vi.fn<ExchangesService['listExchanges']>(async () => ({
      ok: true,
      data: exchangesPage(),
    })),
    getExchangeDetail: vi.fn<ExchangesService['getExchangeDetail']>(async () => ({
      ok: true,
      data: exchangeDetail(),
    })),
    getItemLineage: vi.fn<ExchangesService['getItemLineage']>(async () => ({
      ok: true,
      data: exchangeDetail().lineage,
    })),
    queryEligibleItems: vi.fn<ExchangesService['queryEligibleItems']>(async () => {
      const items = catalogRows()
      return {
        ok: true,
        data: {
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          items,
          totalCount: items.length,
          limit: 25,
          offset: 0,
          hasMore: false,
        },
      }
    }),
    getEligibleItemsByIds: vi.fn<ExchangesService['getEligibleItemsByIds']>(async (_company, ids) => ({
      ok: true,
      data: byIds(ids),
    })),
    reviewExchange: vi.fn<ExchangesService['reviewExchange']>(async (input) => ({
      ok: true,
      data: reviewSnapshotFor(input),
    })),
    confirmExchange: vi.fn<ExchangesService['confirmExchange']>(async (input) => ({
      ok: true,
      data: confirmResult(input),
    })),
    checkCommandResult: vi.fn<ExchangesService['checkCommandResult']>(async () => ({
      ok: true,
      data: { status: 'not_found' },
    })),
    abandonCommand: vi.fn<ExchangesService['abandonCommand']>(async () => ({
      ok: true,
      data: { outcome: 'abandoned' },
    })),
  }
}

export type FakeExchangesService = ReturnType<typeof createService>
