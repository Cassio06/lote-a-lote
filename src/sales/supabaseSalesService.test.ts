import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../domain/contracts'
import type { InventoryService } from '../inventory/types'
import { createSupabaseSalesService } from './supabaseSalesService'

function createMockSupabaseClient(
  rpcImpl: (
    fn: string,
    params?: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: unknown }>,
): SupabaseClient {
  return {
    rpc: vi.fn((fn: string, params?: Record<string, unknown>) => {
      const promise = rpcImpl(fn, params)
      return Object.assign(promise, {
        returns: () => promise,
      })
    }),
  } as unknown as SupabaseClient
}

describe('NEG-02 · Serviço Supabase de vendas (erros, BigInt, retenção, elegibilidade e reconciliação)', () => {
  it('mapeia toda a matriz de códigos SaleErrorCode com metadados de versão, itens e sinal líquido', async () => {
    const cases: readonly {
      readonly error: { code?: string; message?: string; details?: string }
      readonly expectedCode: string
      readonly expectedVersion?: number
      readonly expectedReservationVersion?: number
      readonly expectedNetDepositCents?: number
      readonly expectedItemIds?: readonly string[]
    }[] = [
      { error: { code: 'PGRST301', message: 'JWT expired' }, expectedCode: 'session_expired' },
      { error: { code: '42501', message: 'active company membership required' }, expectedCode: 'forbidden' },
      { error: { code: '23503', message: 'sale not found' }, expectedCode: 'not_found' },
      { error: { code: '22023', message: 'discount_amount_cents must be strictly less' }, expectedCode: 'validation' },
      {
        error: { code: '22023', message: 'delivery_date (2026-12-12) cannot exceed company business_date (2026-12-11)' },
        expectedCode: 'validation',
      },
      {
        error: { code: '22023', message: 'delivery_date (2026-11-01) cannot precede known unit entry_date (2026-11-06) for item GPU-1' },
        expectedCode: 'validation',
      },
      {
        error: { code: '22023', message: 'unlinked_receipt_exceeds_unscheduled_balance: receipt without installment_id (50000) exceeds unscheduled receivable balance (0)' },
        expectedCode: 'validation',
      },
      {
        error: {
          code: 'P0422',
          message: 'item_unavailable',
          details: 'item_ids=11111111-1111-1111-1111-111111111111',
        },
        expectedCode: 'item_unavailable',
        expectedItemIds: ['11111111-1111-1111-1111-111111111111'],
      },
      {
        error: {
          code: 'P0423',
          message: 'reservation_expired',
          details: 'current_reservation_version=4',
        },
        expectedCode: 'reservation_expired',
        expectedReservationVersion: 4,
      },
      {
        error: {
          code: 'P0424',
          message: 'reservation_ineligible',
          details: 'current_reservation_version=5',
        },
        expectedCode: 'reservation_ineligible',
        expectedReservationVersion: 5,
      },
      {
        error: {
          code: 'P0425',
          message: 'deposit_exceeds_sale_charged',
          details: 'current_net_deposit_cents=50000',
        },
        expectedCode: 'deposit_exceeds_sale_charged',
        expectedNetDepositCents: 50000,
      },
      { error: { code: 'P0426', message: 'overpayment: exceeds remaining' }, expectedCode: 'overpayment' },
      { error: { code: 'P0427', message: 'charge_overpayment: exceeds fee' }, expectedCode: 'charge_overpayment' },
      {
        error: {
          code: 'P0411',
          message: 'version_conflict',
          details: 'current_version=7 current_reservation_version=3 current_net_deposit_cents=40000',
        },
        expectedCode: 'version_conflict',
        expectedVersion: 7,
        expectedReservationVersion: 3,
        expectedNetDepositCents: 40000,
      },
      { error: { code: 'P0409', message: 'idempotency_conflict' }, expectedCode: 'idempotency_conflict' },
      { error: { code: 'P0410', message: 'idempotency_abandoned' }, expectedCode: 'command_abandoned' },
      { error: { message: 'Failed to fetch' }, expectedCode: 'network' },
    ]

    for (const testCase of cases) {
      const client = createMockSupabaseClient(async () => ({
        data: null,
        error: testCase.error,
      }))
      const service = createSupabaseSalesService(client)
      const res = await service.confirmSale({
        originKind: 'direct',
        companyId: 'comp-1',
        idempotencyKey: 'key-1',
        deliveryDate: '2026-12-11',
        items: [{ itemId: 'item-1', expectedVersion: 1, grossAmountCents: parseMoneyCents(90000) }],
      })

      expect(res.ok).toBe(false)
      if (res.ok) continue
      expect(res.code).toBe(testCase.expectedCode)
      if (testCase.expectedVersion !== undefined) {
        expect(res.currentVersion).toBe(testCase.expectedVersion)
      }
      if (testCase.expectedReservationVersion !== undefined) {
        expect(res.currentReservationVersion).toBe(testCase.expectedReservationVersion)
      }
      if (testCase.expectedNetDepositCents !== undefined) {
        expect(res.currentNetDepositCents).toBe(parseMoneyCents(testCase.expectedNetDepositCents))
      }
      if (testCase.expectedItemIds !== undefined) {
        expect(res.conflictingItemIds).toEqual(testCase.expectedItemIds)
      }
    }
  })

  it('normaliza listSales com BigInt negativo em knownProfitTotalCents e custo nulo em venda parcial', async () => {
    const client = createMockSupabaseClient(async () => ({
      error: null,
      data: {
        company_id: 'comp-1',
        business_date: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        totals: {
          total_count: 1,
          direct_count: 1,
          reservation_conversion_count: 0,
          open_receivable_count: 0,
          partially_received_count: 0,
          received_count: 1,
          overdue_receivable_count: 0,
          pending_charge_count: 0,
          complete_cost_sale_count: 0,
          incomplete_cost_sale_count: 1,
          gross_total_cents: '9007199254740993',
          discount_total_cents: '0',
          charged_total_cents: '9007199254740993',
          fee_total_cents: '3000',
          seller_freight_total_cents: '0',
          net_revenue_total_cents: '9007199254737993',
          known_profit_total_cents: '-15000',
          receivable_remaining_total_cents: '0',
          charge_remaining_total_cents: '0',
        },
        filtered_total_count: 1,
        limit: 25,
        offset: 0,
        has_more: false,
        items: [
          {
            id: 'sale-1',
            company_id: 'comp-1',
            status: 'confirmed',
            origin_kind: 'direct',
            origin_reservation_id: null,
            version: 1,
            delivery_date: '2026-12-11',
            competence_year: 2026,
            competence_month: 12,
            customer_name: 'Comprador Kit',
            customer_contact: null,
            sales_channel: 'olx',
            sales_channel_note: null,
            currency_code: 'BRL',
            gross_amount_cents: 100000,
            discount_amount_cents: 0,
            charged_amount_cents: 100000,
            fee_amount_cents: 3000,
            seller_freight_amount_cents: 0,
            total_charges_cents: 3000,
            net_revenue_amount_cents: 97000,
            cost_completeness: 'partial',
            known_cost_item_count: 1,
            unknown_cost_item_count: 1,
            total_cost_cents: null,
            profit_cents: null,
            carried_reservation_deposit_cents: 0,
            direct_receipts_gross_cents: 100000,
            direct_receipts_net_cash_cents: 97000,
            total_receivable_settled_cents: 100000,
            receivable_remaining_cents: 0,
            receivable_status: 'received',
            charges_withheld_total_cents: 3000,
            charges_paid_separately_total_cents: 0,
            charges_remaining_total_cents: 0,
            charge_settlement_status: 'settled',
            total_cash_collected_cents: 97000,
            net_cash_effect_cents: 97000,
            item_count: 2,
            item_skus: ['GPU-0001', 'SSD-0001'],
            installment_count: 0,
            overdue_installment_count: 0,
            next_due_date: null,
            notes: null,
            created_by: 'user-1',
            recorded_at: '2026-12-11T15:00:00Z',
            updated_at: '2026-12-11T15:00:00Z',
          },
        ],
      },
    }))

    const service = createSupabaseSalesService(client)
    const res = await service.listSales('comp-1')

    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.totals.grossTotalCents).toBe(9007199254740993n)
    expect(res.data.totals.knownProfitTotalCents).toBe(-15000n)
    expect(res.data.items[0]?.costCompleteness).toBe('partial')
    expect(res.data.items[0]?.totalCostCents).toBeNull()
    expect(res.data.items[0]?.profitCents).toBeNull()
  })

  it('delega queryEligibleItems ao InventoryService com status available e paginação zero-based', async () => {
    const queryInventory = vi.fn(async () => ({
      ok: true as const,
      data: {
        items: [],
        filtered: { total: 0, physical: 0, available: 0, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
        company: { total: 0, physical: 0, available: 0, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        limit: 10,
        offset: 0,
        page: 0,
        pageCount: 1,
      },
    }))
    const mockInventory = { queryInventory } as unknown as InventoryService
    const client = createMockSupabaseClient(async () => ({ data: null, error: null }))
    const service = createSupabaseSalesService(client, mockInventory)

    const res = await service.queryEligibleItems('comp-1', { search: 'RTX', page: 0, limit: 10 })
    expect(res.ok).toBe(true)
    expect(queryInventory).toHaveBeenCalledWith(
      'comp-1',
      expect.objectContaining({ status: 'available', search: 'RTX', page: 0 }),
      10,
    )
  })

  it('reconcilia e abandona comandos de venda preservando cashEntryId nulo em retenção integral', async () => {
    const client = createMockSupabaseClient(async (fn) => {
      if (fn === 'get_idempotent_command_result') {
        return {
          error: null,
          data: [
            {
              found: true,
              command_status: 'completed',
              execution_id: 'exec-1',
              response_payload: {
                receipt_id: 'rec-1',
                cash_entry_id: null,
                sale_id: 'sale-1',
                installment_id: null,
                gross_amount_cents: 3000,
                withheld_fee_cents: 3000,
                withheld_freight_cents: 0,
                net_cash_inflow_cents: 0,
                effective_date: '2026-12-11',
                payment_method: null,
                total_receivable_settled_cents: 3000,
                receivable_remaining_cents: 0,
                receivable_status: 'received',
                charges_remaining_total_cents: 0,
                charge_settlement_status: 'settled',
                previous_version: 1,
                version: 2,
                recorded_at: '2026-12-11T15:00:00Z',
              },
            },
          ],
        }
      }
      return {
        error: null,
        data: [{ outcome: 'abandoned', execution_id: 'exec-2', response_payload: null }],
      }
    })

    const service = createSupabaseSalesService(client)
    const checked = await service.checkCommandResult('comp-1', 'record_sale_receipt', 'key-rec-1')
    expect(checked.ok).toBe(true)
    if (checked.ok && checked.data.status === 'completed' && checked.data.commandType === 'record_sale_receipt') {
      expect(checked.data.result.cashEntryId).toBeNull()
      expect(checked.data.result.netCashInflowCents).toBe(parseMoneyCents(0))
    }

    const abandoned = await service.abandonCommand('comp-1', 'confirm_sale', 'key-sale-2')
    expect(abandoned).toEqual({ ok: true, data: { outcome: 'abandoned' } })
  })
})
