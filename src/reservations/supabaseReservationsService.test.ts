import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../domain/contracts'
import type { InventoryService } from '../inventory/types'
import { createSupabaseReservationsService } from './supabaseReservationsService'

function createMockSupabaseClient(
  rpcImpl: (fn: string, params?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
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

describe('NEG-01 · Serviço Supabase de reservas (BigInt bruto, legado sem data, erros e delegação ao estoque)', () => {
  it('converte totais brutos acima de Number.MAX_SAFE_INTEGER e preserva entryDate null em unidade legada', async () => {
    const client = createMockSupabaseClient(async () => ({
      error: null,
      data: {
        company_id: 'comp-1',
        business_date: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        totals: {
          total_count: 1,
          open_count: 1,
          expired_pending_count: 0,
          cancelled_count: 0,
          expired_count: 0,
          open_agreed_total_cents: '9007199254740991',
          open_net_received_total_cents: '2',
          open_remaining_total_cents: '9007199254740989',
          unlinked_legacy_reserved_item_count: 1,
        },
        filtered_total_count: 1,
        limit: 25,
        offset: 0,
        has_more: false,
        items: [
          {
            id: 'res-big',
            company_id: 'comp-1',
            status: 'open',
            display_state: 'open',
            is_expired_pending: false,
            version: 3,
            customer_name: 'Cliente Ciclo Longo',
            customer_contact: null,
            currency_code: 'BRL',
            agreed_amount_cents: 9007199254740991,
            total_received_cents: '9007199254740993',
            total_refunded_cents: '9007199254740991',
            net_received_cents: 2,
            retained_amount_cents: 0,
            remaining_agreed_cents: 9007199254740989,
            unsettled_deposit_cents: 2,
            deposit_handling_status: 'pending_settlement',
            expires_on: '2026-12-20',
            item_count: 1,
            item_skus: ['GPU-0001'],
            installment_count: 0,
            overdue_installment_count: 0,
            next_due_date: null,
            notes: null,
            closed_at: null,
            closed_action: null,
            closed_reason: null,
            closed_by: null,
            created_by: 'user-1',
            recorded_at: '2026-12-11T10:00:00Z',
            updated_at: '2026-12-11T10:05:00Z',
          },
        ],
        legacy_reserved_items: [
          {
            item_id: 'item-legacy',
            sku: 'LEG-0001',
            title: 'Peça Legada Reservada',
            category: 'GPU',
            origin_acquisition_id: null,
            entry_date: null,
            item_version: 2,
          },
        ],
      },
    }))

    const service = createSupabaseReservationsService(client)
    const res = await service.listReservations('comp-1')

    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.items[0]?.totalReceivedCents).toBe(9007199254740993n)
    expect(res.data.items[0]?.totalRefundedCents).toBe(9007199254740991n)
    expect(res.data.items[0]?.netReceivedCents).toBe(2)
    expect(res.data.legacyReservedItems[0]?.entryDate).toBeNull()
    expect(res.data.totals.unlinkedLegacyReservedItemCount).toBe(1)
  })

  it('mapeia toda a matriz de códigos ReservationErrorCode incluindo item_unavailable e version_conflict com IDs', async () => {
    const cases: readonly {
      readonly error: { code?: string; message?: string; details?: string }
      readonly expectedCode: string
      readonly expectedVersion?: number
      readonly expectedItemIds?: readonly string[]
    }[] = [
      { error: { code: 'PGRST301', message: 'JWT expired' }, expectedCode: 'session_expired' },
      { error: { code: '42501', message: 'active company membership required' }, expectedCode: 'forbidden' },
      { error: { code: '23503', message: 'reservation not found' }, expectedCode: 'not_found' },
      { error: { code: '22023', message: 'unsettled deposit balance (50000)' }, expectedCode: 'validation' },
      {
        error: {
          code: 'P0422',
          message: 'item_unavailable',
          details: 'item_ids=11111111-1111-1111-1111-111111111111,22222222-2222-2222-2222-222222222222',
        },
        expectedCode: 'item_unavailable',
        expectedItemIds: [
          '11111111-1111-1111-1111-111111111111',
          '22222222-2222-2222-2222-222222222222',
        ],
      },
      {
        error: { code: 'P0411', message: 'version_conflict', details: 'current_version=5' },
        expectedCode: 'version_conflict',
        expectedVersion: 5,
      },
      { error: { code: 'P0409', message: 'idempotency_conflict' }, expectedCode: 'idempotency_conflict' },
      { error: { code: 'P0410', message: 'idempotency_abandoned' }, expectedCode: 'command_abandoned' },
      { error: { message: 'Failed to fetch' }, expectedCode: 'network' },
      { error: { code: 'XX999', message: 'unexpected fault' }, expectedCode: 'unknown' },
    ]

    for (const item of cases) {
      const client = createMockSupabaseClient(async () => ({ data: null, error: item.error }))
      const service = createSupabaseReservationsService(client)
      const res = await service.recordPayment({
        companyId: 'comp-1',
        idempotencyKey: 'neg01-key-1',
        reservationId: 'res-1',
        expectedVersion: 1,
        amountCents: parseMoneyCents(1000),
        effectiveDate: '2026-12-11',
      })

      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.code).toBe(item.expectedCode)
        if (item.expectedVersion !== undefined) {
          expect(res.currentVersion).toBe(item.expectedVersion)
        }
        if (item.expectedItemIds !== undefined) {
          expect(res.conflictingItemIds).toEqual(item.expectedItemIds)
        }
      }
    }
  })

  it('reutiliza InventoryService filtrado para status available ao consultar unidades elegíveis', async () => {
    const queryInventorySpy = vi.fn(async () => ({
      ok: true as const,
      data: {
        items: [],
        filtered: { total: 42, physical: 42, available: 42, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
        company: { total: 50, physical: 50, available: 42, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        limit: 25,
        offset: 0,
        page: 0,
        pageCount: 2,
      },
    }))

    const mockInventory = {
      queryInventory: queryInventorySpy,
    } as unknown as InventoryService

    const client = createMockSupabaseClient(async () => ({ data: null, error: null }))
    const service = createSupabaseReservationsService(client, mockInventory)
    const res = await service.queryEligibleItems('comp-1', { search: 'RTX', page: 0, limit: 15 })

    expect(queryInventorySpy).toHaveBeenCalledWith(
      'comp-1',
      expect.objectContaining({ status: 'available', search: 'RTX', page: 0 }),
      15,
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.totalCount).toBe(42)
    expect(res.data.hasMore).toBe(true)
  })

  it('consulta unidades elegíveis pontualmente por IDs diferenciando indisponível/ausente de erro operacional', async () => {
    const rpcSpy = vi.fn(async () => ({
      error: null,
      data: {
        business_date: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        items: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            company_id: 'comp-1',
            origin_acquisition_id: 'acq-1',
            sku: 'GPU-0030',
            category: 'GPU',
            title: 'RTX 3080 Antiga Fora da Pagina 1',
            brand: 'MSI',
            model: 'RTX 3080',
            serial_number: null,
            condition: 'used',
            operational_status: 'available',
            entry_date: '2025-05-01',
            currency_code: 'BRL',
            allocated_cost_cents: 120000,
            listed_price_cents: 180000,
            notes: null,
            recorded_by_source: 'user',
            created_by: 'user-1',
            recorded_at: '2025-05-01T10:00:00Z',
            updated_at: '2025-05-01T10:00:00Z',
            version: 4,
            origin_title: 'Lote Antigo',
            origin_type: 'lot',
            origin_competence_date: '2025-05-01',
            origin_contracted_amount_cents: 120000,
            cost_state: 'declared',
            direct_cost_cents: 5000,
            direct_cost_entry_count: 1,
            total_cost_cents: 125000,
            is_physical: true,
            is_available: true,
            age_state: 'known',
            age_days: 589,
          },
        ],
        unavailable_item_ids: ['22222222-2222-4222-8222-222222222222'],
      },
    }))

    const client = createMockSupabaseClient(rpcSpy)
    const service = createSupabaseReservationsService(client)
    const res = await service.getEligibleItemsByIds('comp-1', [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      'id-invalido-nao-uuid',
    ])

    expect(rpcSpy).toHaveBeenCalledWith('query_eligible_reservation_items_by_ids', {
      p_company_id: 'comp-1',
      p_item_ids: [
        '11111111-1111-4111-8111-111111111111',
        '22222222-2222-4222-8222-222222222222',
      ],
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.items).toHaveLength(1)
    expect(res.data.items[0]!.item.id).toBe('11111111-1111-4111-8111-111111111111')
    expect(res.data.items[0]!.item.version).toBe(4)
    expect(res.data.unavailableItemIds).toEqual([
      '22222222-2222-4222-8222-222222222222',
      'id-invalido-nao-uuid',
    ])

    // Erro real de autorização retorna ok: false (nunca confundido com lista vazia)
    const forbiddenClient = createMockSupabaseClient(async () => ({
      data: null,
      error: { code: '42501', message: 'active company membership required' },
    }))
    const forbiddenService = createSupabaseReservationsService(forbiddenClient)
    const blocked = await forbiddenService.getEligibleItemsByIds('comp-1', [
      '11111111-1111-4111-8111-111111111111',
    ])
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.code).toBe('forbidden')
  })
})
