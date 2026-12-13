import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../domain/contracts'
import { CASH_ENTRY_ORIGIN_LABELS } from '../domain/finance'
import { evaluateSaleLineCost, SALE_LINE_COST_ORIGIN_LABELS } from '../domain/sales'
import { createSupabaseExchangesService } from './supabaseExchangesService'
import { isUncertainExchangeOutcome } from './types'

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

describe('NEG-03 · Serviço Supabase de trocas (erros, BigInt, linhagem, revisão, confirmação e reconciliação)', () => {
  it('mapeia toda a matriz de códigos ExchangeErrorCode com metadados de conflito e decisão pendente', async () => {
    const cases: readonly {
      readonly error: { code?: string; message?: string; details?: string }
      readonly expectedCode: string
      readonly expectedUncertain?: boolean
      readonly expectedVersion?: number
      readonly expectedItemIds?: readonly string[]
      readonly expectedReservationId?: string
      readonly expectedSku?: string
      readonly expectedPendingDecisionId?: string
      readonly expectedScopeGuardReason?: string
    }[] = [
      { error: { code: 'PGRST301', message: 'JWT expired' }, expectedCode: 'session_expired' },
      {
        error: { code: '42501', message: 'active company membership required to confirm exchange' },
        expectedCode: 'forbidden',
      },
      {
        error: { code: '23503', message: 'exchange not found in company' },
        expectedCode: 'not_found',
      },
      {
        error: {
          code: '22023',
          message: 'exchange_date (2026-12-12) cannot exceed company business_date (2026-12-11)',
        },
        expectedCode: 'validation',
      },
      {
        error: {
          code: 'P0423',
          message: 'allocation_confirmation_required: explicit owner confirmation required',
        },
        expectedCode: 'allocation_confirmation_required',
      },
      {
        error: {
          code: 'P0424',
          message: 'allocation_mismatch: manual sum does not match origin cost',
        },
        expectedCode: 'allocation_mismatch',
      },
      {
        error: {
          code: 'P0425',
          message: 'cost_unknown_pending_decision: item has unknown allocated_cost_cents',
          details:
            'pending_decision_id=D-07 scope_guard_reason=unknown_origin_cost_pending_decision item_ids=11111111-1111-1111-1111-111111111111',
        },
        expectedCode: 'cost_unknown_pending_decision',
        expectedItemIds: ['11111111-1111-1111-1111-111111111111'],
        expectedPendingDecisionId: 'D-07',
        expectedScopeGuardReason: 'unknown_origin_cost_pending_decision',
      },
      {
        error: {
          code: 'P0426',
          message: 'boot_exceeds_origin_cost: boot exceeds origin cost',
          details:
            'pending_decision_id=D-07 scope_guard_reason=boot_exceeds_origin_cost_pending_d07',
        },
        expectedCode: 'boot_exceeds_origin_cost',
        expectedPendingDecisionId: 'D-07',
        expectedScopeGuardReason: 'boot_exceeds_origin_cost_pending_d07',
      },
      {
        error: {
          code: 'P0427',
          message: 'pending_decision_scope: multi-origin exchange is pending D-07 approval',
          details: 'pending_decision_id=D-07 scope_guard_reason=multi_origin_pending_d07',
        },
        expectedCode: 'pending_decision_scope',
        expectedPendingDecisionId: 'D-07',
        expectedScopeGuardReason: 'multi_origin_pending_d07',
      },
      {
        error: {
          code: 'P0427',
          message: 'pending_decision_scope: boot_paid_pending_decision',
          details: 'pending_decision_id=D-22 scope_guard_reason=boot_paid_pending_decision',
        },
        expectedCode: 'pending_decision_scope',
        expectedPendingDecisionId: 'D-22',
        expectedScopeGuardReason: 'boot_paid_pending_decision',
      },
      {
        error: {
          code: 'P0428',
          message: 'item_reserved: inventory item GPU-01 is currently reserved',
          details:
            'item_ids=11111111-1111-1111-1111-111111111111 reservation_id=22222222-2222-2222-2222-222222222222',
        },
        expectedCode: 'item_reserved',
        expectedItemIds: ['11111111-1111-1111-1111-111111111111'],
        expectedReservationId: '22222222-2222-2222-2222-222222222222',
      },
      {
        error: {
          code: 'P0422',
          message: 'item_unavailable: inventory item GPU-01 has operational_status sold',
          details: 'item_ids=11111111-1111-1111-1111-111111111111',
        },
        expectedCode: 'item_unavailable',
        expectedItemIds: ['11111111-1111-1111-1111-111111111111'],
      },
      {
        error: {
          code: 'P0411',
          message: 'version_conflict: inventory item GPU-01 expected version 2, current version 3',
          details: 'current_version=3 item_ids=11111111-1111-1111-1111-111111111111',
        },
        expectedCode: 'version_conflict',
        expectedVersion: 3,
        expectedItemIds: ['11111111-1111-1111-1111-111111111111'],
      },
      {
        error: {
          code: '23505',
          message: 'sku_conflict: SKU "GPU-NEW-01" already exists',
          details: 'conflicting_sku=GPU-NEW-01',
        },
        expectedCode: 'sku_conflict',
        expectedSku: 'GPU-NEW-01',
      },
      {
        error: { code: 'P0409', message: 'idempotency_conflict: payload differs' },
        expectedCode: 'idempotency_conflict',
      },
      {
        error: { code: 'P0410', message: 'idempotency_abandoned' },
        expectedCode: 'command_abandoned',
      },
      {
        error: { message: 'Failed to fetch' },
        expectedCode: 'network',
        expectedUncertain: true,
      },
      {
        error: { message: 'Unexpected proxy 502 error' },
        expectedCode: 'unknown',
        expectedUncertain: true,
      },
    ]

    for (const tc of cases) {
      const client = createMockSupabaseClient(async () => ({ data: null, error: tc.error }))
      const service = createSupabaseExchangesService(client)
      const res = await service.confirmExchange({
        companyId: 'comp-1',
        idempotencyKey: 'ex-key-1',
        exchangeDate: '2026-12-11',
        allocationMode: 'proportional',
        allocationConfirmedByUser: true,
        deliveredItems: [
          {
            itemId: '11111111-1111-1111-1111-111111111111',
            expectedVersion: 2,
            agreedValueCents: parseMoneyCents(100000),
          },
        ],
        receivedItems: [
          {
            sku: 'GPU-NEW-01',
            category: 'GPU',
            title: 'RTX 4060',
            condition: 'used',
            initialOperationalStatus: 'available',
            agreedValueCents: parseMoneyCents(100000),
          },
        ],
        boot: { kind: 'none' },
      })

      expect(res.ok).toBe(false)
      if (res.ok) continue
      expect(res.code).toBe(tc.expectedCode)
      expect(isUncertainExchangeOutcome(res.code)).toBe(Boolean(tc.expectedUncertain))
      if (tc.expectedVersion !== undefined) {
        expect(res.currentVersion).toBe(tc.expectedVersion)
      }
      if (tc.expectedItemIds !== undefined) {
        expect(res.conflictingItemIds).toEqual(tc.expectedItemIds)
      }
      if (tc.expectedReservationId !== undefined) {
        expect(res.conflictingReservationId).toBe(tc.expectedReservationId)
      }
      if (tc.expectedSku !== undefined) {
        expect(res.conflictingSku).toBe(tc.expectedSku)
      }
      if (tc.expectedPendingDecisionId !== undefined) {
        expect(res.pendingDecisionId).toBe(tc.expectedPendingDecisionId)
      }
      if (tc.expectedScopeGuardReason !== undefined) {
        expect(res.scopeGuardReason).toBe(tc.expectedScopeGuardReason)
      }
    }
  })

  it('normaliza listExchanges preservando AggregateMoneyCents em BigInt e paginação zero-based', async () => {
    const rpcSpy = vi.fn(async (fn: string, params?: Record<string, unknown>) => {
      expect(fn).toBe('list_exchanges')
      expect(params).toEqual({
        p_company_id: 'comp-1',
        p_boot_filter: 'with_boot',
        p_resale_status: 'partially_resold',
        p_date_from: '2026-11-01',
        p_date_to: '2026-12-11',
        p_search: 'RTX',
        p_limit: 10,
        p_offset: 20,
      })
      return {
        data: {
          company_id: 'comp-1',
          business_date: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          filtered_total_count: 1,
          limit: 10,
          offset: 20,
          has_more: false,
          totals: {
            total_count: 1,
            with_boot_count: 1,
            without_boot_count: 0,
            in_stock_count: 0,
            partially_resold_count: 1,
            fully_resold_count: 0,
            exited_non_sale_count: 0,
            origin_cost_basis_total_cents: '150000',
            boot_received_total_cents: '55000',
            carried_cost_basis_total_cents: '95000',
            delivered_agreed_total_cents: '235000',
            received_agreed_total_cents: '180000',
            accumulated_realized_profit_total_cents: '85556',
          },
          items: [
            {
              id: 'ex-1',
              company_id: 'comp-1',
              status: 'confirmed',
              origin_scope: 'single_origin',
              origin_traceability_kind: 'acquisition',
              allocation_mode: 'proportional',
              allocation_confirmed_by_user: true,
              version: 1,
              exchange_date: '2026-11-10',
              counterparty_name: 'Carlos',
              counterparty_contact: null,
              currency_code: 'BRL',
              origin_acquisition_id: 'acq-1',
              origin_acquisition_title: 'Lote CA-09',
              delivered_item_count: 2,
              delivered_item_skus: ['GPU-A', 'PSU-A'],
              received_item_count: 2,
              received_item_skus: ['GPU-B', 'PSU-B'],
              origin_cost_basis_total_cents: 150000,
              boot_kind: 'received_now',
              boot_received_cents: 55000,
              boot_effective_date: '2026-11-12',
              carried_cost_basis_total_cents: 95000,
              delivered_agreed_total_cents: 235000,
              received_agreed_total_cents: 180000,
              agreed_balance_difference_cents: 0,
              recognized_revenue_on_exchange_cents: 0,
              recognized_profit_on_exchange_cents: 0,
              recovery_delta_on_exchange_cents: 55000,
              remaining_cost_to_recover_cents: 95000,
              resold_unit_count: 1,
              in_stock_unit_count: 1,
              accumulated_realized_profit_cents: '85556',
              resale_status: 'partially_resold',
              evidence_summary: 'Troca presencial',
              notes: null,
              created_by: 'user-1',
              actor_source: 'user',
              recorded_at: '2026-11-10T15:00:00Z',
              updated_at: '2026-11-10T15:00:00Z',
            },
          ],
        },
        error: null,
      }
    })

    const service = createSupabaseExchangesService(createMockSupabaseClient(rpcSpy))
    const res = await service.listExchanges('comp-1', {
      bootFilter: 'with_boot',
      resaleStatus: 'partially_resold',
      dateFrom: '2026-11-01',
      dateTo: '2026-12-11',
      search: 'RTX',
      page: 2,
      limit: 10,
    })

    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.totals.originCostBasisTotalCents).toBe(150000n)
    expect(res.data.totals.bootReceivedTotalCents).toBe(55000n)
    expect(res.data.totals.accumulatedRealizedProfitTotalCents).toBe(85556n)
    expect(res.data.items).toHaveLength(1)
    expect(res.data.items[0]!.accumulatedRealizedProfitCents).toBe(85556n)
    expect(res.data.items[0]!.bootEffectiveDate).toBe('2026-11-12')
  })

  it('normaliza checkCommandResult e abandonCommand para confirm_exchange', async () => {
    const receiptPayload = {
      exchange_id: 'ex-99',
      status: 'confirmed',
      origin_scope: 'single_origin',
      origin_traceability_kind: 'delivered_item_only',
      allocation_mode: 'proportional',
      allocation_confirmed_by_user: true,
      version: 1,
      exchange_date: '2026-12-10',
      delivered_items: [
        {
          item_id: 'item-a',
          sku: 'GPU-A',
          version_before: 2,
          version_after: 3,
          previous_status: 'available',
          new_status: 'traded',
          traded_out_event_id: 'ev-out-1',
          origin_acquisition_id: null,
          origin_cost_basis_cents: 100000,
          agreed_value_cents: 100000,
        },
      ],
      received_items: [
        {
          item_id: 'item-b',
          sku: 'GPU-B',
          version: 1,
          operational_status: 'available',
          traded_in_event_id: 'ev-in-1',
          origin_acquisition_id: null,
          origin_exchange_id: 'ex-99',
          chain_depth: 1,
          allocated_origin_cost_cents: 100000,
          allocated_boot_received_cents: 30000,
          carried_cost_basis_cents: 70000,
          agreed_value_cents: 70000,
          listed_price_cents: 95000,
        },
      ],
      boot: {
        kind: 'received_now',
        amount_cents: 30000,
        effective_date: '2026-12-09',
        cash_entry_id: 'cash-1',
        payment_method: 'pix',
      },
      origin_cost_basis_total_cents: 100000,
      carried_cost_basis_total_cents: 70000,
      cash_inflow_cents: 30000,
      recovery_delta_on_exchange_cents: 30000,
      remaining_cost_to_recover_cents: 70000,
      recognized_revenue_on_exchange_cents: 0,
      recognized_profit_on_exchange_cents: 0,
      delivered_agreed_total_cents: 100000,
      received_agreed_total_cents: 70000,
      agreed_balance_difference_cents: 0,
      recorded_at: '2026-12-10T18:00:00Z',
    }

    const clientCompleted = createMockSupabaseClient(async (fn) => {
      if (fn === 'get_idempotent_command_result') {
        return {
          data: [
            {
              found: true,
              command_status: 'completed',
              execution_id: 'exec-99',
              response_payload: receiptPayload,
            },
          ],
          error: null,
        }
      }
      return {
        data: [{ outcome: 'abandoned', execution_id: 'exec-ab', response_payload: null }],
        error: null,
      }
    })

    const service = createSupabaseExchangesService(clientCompleted)
    const checked = await service.checkCommandResult('comp-1', 'confirm_exchange', 'key-99')
    expect(checked.ok).toBe(true)
    if (checked.ok && checked.data.status === 'completed') {
      expect(checked.data.result.replayed).toBe(true)
      expect(checked.data.result.exchangeId).toBe('ex-99')
      expect(checked.data.result.originTraceabilityKind).toBe('delivered_item_only')
      expect(checked.data.result.boot.cashEntryId).toBe('cash-1')
      expect(checked.data.result.receivedItems[0]!.carriedCostBasisCents).toBe(70000)
    } else {
      throw new Error('Esperava status completed')
    }

    const abandoned = await service.abandonCommand('comp-1', 'confirm_exchange', 'key-ab')
    expect(abandoned.ok).toBe(true)
    if (abandoned.ok) {
      expect(abandoned.data.outcome).toBe('abandoned')
    }
  })

  it('mantém coexistência aditiva nos domínios FIN-01 e NEG-02 para volta de troca e custo carregado', () => {
    expect(CASH_ENTRY_ORIGIN_LABELS.exchange_boot_receipt).toBe('Volta recebida em troca')
    expect(SALE_LINE_COST_ORIGIN_LABELS.exchange_carried_cost).toContain('troca')
    expect(SALE_LINE_COST_ORIGIN_LABELS.exchange_carried_plus_direct_costs).toContain('pós-troca')

    const noDirect = evaluateSaleLineCost(parseMoneyCents(70000), parseMoneyCents(0), 'ex-1')
    expect(noDirect.costOrigin).toBe('exchange_carried_cost')
    expect(noDirect.totalCostCents).toBe(70000)

    const withDirect = evaluateSaleLineCost(parseMoneyCents(70000), parseMoneyCents(5000), 'ex-1')
    expect(withDirect.costOrigin).toBe('exchange_carried_plus_direct_costs')
    expect(withDirect.totalCostCents).toBe(75000)
  })
})
