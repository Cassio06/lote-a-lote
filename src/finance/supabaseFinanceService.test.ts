import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../domain/contracts'
import { createSupabaseFinanceService } from './supabaseFinanceService'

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

it('FIN-02 · rejeita histórico de outra empresa e envia só alvo e motivo no estorno', async () => {
  const client = createMockSupabaseClient(async fn => ({
    error: null, data: fn === 'record_owner_transfer' ? { eventId: 'reversal', companyId: 'comp-1' }
      : { companyId: 'comp-2', startDate: '2026-11-01', endDate: '2026-11-30', months: {}, events: [] },
  }))
  const service = createSupabaseFinanceService(client)
  expect(await service.queryOwnerTransfers!('comp-1', '2026-11-01', '2026-11-30')).toMatchObject({ ok: false })
  expect(await service.recordOwnerTransfer!({ companyId: 'comp-1', idempotencyKey: 'key',
    reversalOf: 'original', reason: 'Correção' })).toEqual({ ok: true, data: 'reversal' })
  expect(client.rpc).toHaveBeenCalledWith('record_owner_transfer', {
    p_company_id: 'comp-1', p_idempotency_key: 'key', p_reversal_of: 'original', p_reason: 'Correção',
  })
})

describe('FIN-01 · Serviço Supabase financeiro (precisão BigInt, cobertura e matriz de erros)', () => {
  it('converte totais agregados acima de Number.MAX_SAFE_INTEGER e cobertura da aquisição sem perda de centavos', async () => {
    const client = createMockSupabaseClient(async () => ({
      error: null,
      data: {
        company_id: 'comp-1',
        business_date: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        has_opening_balance: false,
        acquisition_coverage: {
          acquisition_id: 'acq-1',
          contracted_amount_cents: 100000,
          direct_freight_cents: 5000,
          freight_mode: 'additional',
          distributable_base_cents: 105000,
          active_obligation_count: 2,
          covered_total_cents: '105000',
          covered_supplier_cents: '100000',
          covered_freight_cents: '5000',
          has_active_freight_obligation: true,
          uncovered_total_cents: 0,
        },
        cash_company: {
          entry_count: 2,
          total_inflows_cents: '0',
          total_outflows_cents: '9007199254740993',
          net_registered_movements_cents: '-9007199254740993',
        },
        cash_filtered: {
          entry_count: 2,
          total_inflows_cents: '0',
          total_outflows_cents: '9007199254740993',
          net_registered_movements_cents: '-9007199254740993',
          by_origin: {
            acquisition_supplier: '9007199254740991',
            acquisition_freight: '2',
            direct_item_cost: '0',
            general_expense: '0',
          },
        },
        obligations_summary: {
          total_count: 3,
          open_count: 1,
          partially_paid_count: 1,
          paid_count: 1,
          total_expected_remaining_cents: '18014398509481982',
          overdue_count: 1,
          overdue_remaining_cents: '9007199254740993',
          no_due_date_open_count: 1,
        },
        obligations_filtered_total: 2,
        obligations: [],
        cash_entries: [],
        unlinked_direct_costs: [],
      },
    }))

    const service = createSupabaseFinanceService(client)
    const res = await service.queryOverview('comp-1', { acquisitionId: 'acq-1' })

    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.cashCompany.totalOutflowsCents).toBe(9007199254740993n)
    expect(res.data.cashCompany.netRegisteredMovementsCents).toBe(-9007199254740993n)
    expect(res.data.cashFiltered.byOrigin.acquisition_supplier).toBe(9007199254740991n)
    expect(res.data.cashFiltered.byOrigin.acquisition_freight).toBe(2n)
    expect(res.data.obligationsSummary.totalExpectedRemainingCents).toBe(18014398509481982n)
    expect(res.data.obligationsSummary.overdueRemainingCents).toBe(9007199254740993n)
    expect(res.data.acquisitionCoverage).toEqual({
      acquisitionId: 'acq-1',
      contractedAmountCents: 100000,
      directFreightCents: 5000,
      freightMode: 'additional',
      distributableBaseCents: 105000,
      activeObligationCount: 2,
      coveredTotalCents: 105000n,
      coveredSupplierCents: 100000n,
      coveredFreightCents: 5000n,
      hasActiveFreightObligation: true,
      uncoveredTotalCents: 0,
    })
  })

  it('mapeia integralmente os códigos de erro tipados do contrato FinanceErrorCode', async () => {
    const cases: readonly {
      readonly error: { code?: string; message?: string; details?: string }
      readonly expectedCode: string
      readonly expectedVersion?: number
      readonly messagePattern?: RegExp
    }[] = [
      { error: { code: 'PGRST301', message: 'JWT expired' }, expectedCode: 'session_expired' },
      { error: { code: '42501', message: 'active company membership required' }, expectedCode: 'forbidden' },
      { error: { code: '22023', message: 'settlement amount exceeds remaining obligation balance' }, expectedCode: 'validation' },
      {
        error: { code: '23505', message: 'acquisition acq-1 already has an active freight financial obligation' },
        expectedCode: 'duplicate_link',
        messagePattern: /frete direto/i,
      },
      {
        error: { code: '23505', message: 'direct cost entry ce-1 already has an active financial obligation' },
        expectedCode: 'duplicate_link',
        messagePattern: /gasto direto/i,
      },
      { error: { code: 'P0409', message: 'idempotency_conflict' }, expectedCode: 'idempotency_conflict' },
      { error: { code: 'P0410', message: 'idempotency_abandoned' }, expectedCode: 'command_abandoned' },
      {
        error: { code: 'P0411', message: 'version_conflict', details: 'current_version=4' },
        expectedCode: 'version_conflict',
        expectedVersion: 4,
      },
      { error: { code: '23503', message: 'financial_obligation not found' }, expectedCode: 'not_found' },
      { error: { message: 'Failed to fetch' }, expectedCode: 'network' },
      { error: { code: 'XX999', message: 'unexpected backend fault' }, expectedCode: 'unknown' },
    ]

    for (const item of cases) {
      const client = createMockSupabaseClient(async () => ({ data: null, error: item.error }))
      const service = createSupabaseFinanceService(client)
      const res = await service.recordSettlement({
        companyId: 'comp-1',
        idempotencyKey: 'key-1',
        obligationId: 'ob-1',
        amountCents: parseMoneyCents(1000),
        settlementDate: '2026-12-11',
        expectedVersion: 1,
      })

      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.code).toBe(item.expectedCode)
        if (item.expectedVersion !== undefined) {
          expect(res.currentVersion).toBe(item.expectedVersion)
        }
        if (item.messagePattern) {
          expect(res.message).toMatch(item.messagePattern)
        }
      }
    }
  })

  it('consulta custos diretos elegíveis paginados e filtrados no servidor (P1.2)', async () => {
    const rpcSpy = vi.fn(async () => ({
      error: null,
      data: {
        company_id: 'comp-1',
        total_unlinked_count: 101,
        filtered_total_count: 1,
        limit: 25,
        offset: 100,
        has_more: false,
        items: [
          {
            cost_entry_id: 'ce-101',
            item_id: 'item-1',
            item_sku: 'GPU-0101',
            item_title: 'RTX 3070 Antiga',
            cost_origin: 'repair',
            amount_cents: 5000,
            business_date: '2025-01-15',
            description: 'Reparo antigo 101',
            recorded_at: '2025-01-15T10:00:00Z',
          },
        ],
      },
    }))
    const client = createMockSupabaseClient(rpcSpy)
    const service = createSupabaseFinanceService(client)

    const res = await service.queryUnlinkedDirectCosts!('comp-1', {
      search: '  antigo 101 ',
      limit: 25,
      offset: 100,
    })

    expect(rpcSpy).toHaveBeenCalledWith('query_unlinked_direct_costs', {
      p_company_id: 'comp-1',
      p_search: 'antigo 101',
      p_limit: 25,
      p_offset: 100,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.totalUnlinkedCount).toBe(101)
    expect(res.data.filteredTotalCount).toBe(1)
    expect(res.data.hasMore).toBe(false)
    expect(res.data.items).toHaveLength(1)
    expect(res.data.items[0]!.costEntryId).toBe('ce-101')
    expect(res.data.items[0]!.itemSku).toBe('GPU-0101')
    expect(res.data.items[0]!.amountCents).toBe(5000)
  })

  it('mapeia entradas e devoluções de reserva (NEG-01) no overview financeiro mantendo compatibilidade FIN-01', async () => {
    const client = createMockSupabaseClient(async () => ({
      error: null,
      data: {
        company_id: 'comp-1',
        business_date: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        has_opening_balance: false,
        acquisition_coverage: null,
        cash_company: {
          entry_count: 2,
          total_inflows_cents: '50000',
          total_outflows_cents: '20000',
          net_registered_movements_cents: '30000',
        },
        cash_filtered: {
          entry_count: 2,
          total_inflows_cents: '50000',
          total_outflows_cents: '20000',
          net_registered_movements_cents: '30000',
          by_origin: {
            acquisition_supplier: '0',
            acquisition_freight: '0',
            direct_item_cost: '0',
            general_expense: '0',
            reservation_receipt: '50000',
            reservation_refund: '20000',
          },
        },
        obligations_summary: {
          total_count: 0,
          open_count: 0,
          partially_paid_count: 0,
          paid_count: 0,
          total_expected_remaining_cents: '0',
          overdue_count: 0,
          overdue_remaining_cents: '0',
          no_due_date_open_count: 0,
        },
        obligations_filtered_total: 0,
        obligations: [],
        cash_entries: [
          {
            id: 'ce-res-in',
            company_id: 'comp-1',
            entry_direction: 'inflow',
            entry_origin: 'reservation_receipt',
            settlement_id: null,
            obligation_id: null,
            origin_acquisition_id: null,
            origin_item_id: null,
            origin_cost_entry_id: null,
            origin_reservation_id: 'res-1',
            reservation_payment_id: 'pay-1',
            reservation_refund_id: null,
            effective_date: '2026-12-11',
            currency_code: 'BRL',
            amount_cents: 50000,
            description: 'Sinal de reserva · Cliente',
            payment_method: 'pix',
            reconciliation_status: 'unreconciled',
            actor_user_id: 'user-1',
            actor_source: 'user',
            recorded_at: '2026-12-11T10:00:00Z',
            counterparty_name: 'Cliente',
            obligation_competence_date: null,
            obligation_due_date: null,
            acquisition_title: null,
            item_sku: null,
            item_title: null,
            reservation_customer_name: 'Cliente',
          },
        ],
        unlinked_direct_costs_total: 0,
        unlinked_direct_costs: [],
      },
    }))

    const service = createSupabaseFinanceService(client)
    const res = await service.queryOverview('comp-1')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.cashCompany.totalInflowsCents).toBe(50000n)
    expect(res.data.cashCompany.totalOutflowsCents).toBe(20000n)
    expect(res.data.cashCompany.netRegisteredMovementsCents).toBe(30000n)
    expect(res.data.cashFiltered.byOrigin.reservation_receipt).toBe(50000n)
    expect(res.data.cashFiltered.byOrigin.reservation_refund).toBe(20000n)
    expect(res.data.cashEntries[0]?.obligationId).toBeNull()
    expect(res.data.cashEntries[0]?.originReservationId).toBe('res-1')
  })

  it('consulta relatório gerencial separado de caixa com ajustes, recuperações e perdas de descarte conhecido/desconhecido', async () => {
    const client = createMockSupabaseClient(async (fn) => {
      expect(fn).toBe('query_company_managerial_result')
      return {
        error: null,
        data: {
          company_id: 'comp-1',
          business_date: '2026-05-10',
          timezone: 'America/Sao_Paulo',
          date_from: '2026-03-01',
          date_to: '2026-05-31',
          summary: {
            sales_net_revenue_cents: '120000',
            sales_known_cost_cents: '80000',
            sales_known_profit_cents: '40000',
            sales_complete_cost_count: 1,
            sales_incomplete_cost_count: 0,
            adjustments_revenue_impact_cents: '-120000',
            adjustments_reintegrated_cost_cents: '80000',
            adjustments_known_profit_impact_cents: '-40000',
            adjustments_complete_count: 1,
            adjustments_incomplete_cost_count: 0,
            charge_recoveries_total_cents: '5000',
            disposal_count: 2,
            disposal_known_cost_count: 1,
            disposal_unknown_cost_count: 1,
            disposal_known_loss_cents: '65000',
            disposal_profit_impact_cents: '-65000',
            disposal_loss_coverage: 'partial',
            net_known_managerial_result_cents: '-60000',
            has_incomplete_cost_coverage: true,
          },
          by_month: [
            {
              competence_year: 2026,
              competence_month: 3,
              sales_net_revenue_cents: '120000',
              sales_known_profit_cents: '40000',
              sales_incomplete_cost_count: 0,
              adjustments_revenue_impact_cents: '0',
              adjustments_reintegrated_cost_cents: '0',
              adjustments_known_profit_impact_cents: '0',
              adjustments_incomplete_cost_count: 0,
              charge_recoveries_total_cents: '0',
              disposal_count: 0,
              disposal_known_cost_count: 0,
              disposal_unknown_cost_count: 0,
              disposal_known_loss_cents: '0',
              net_known_managerial_result_cents: '40000',
              has_incomplete_cost_coverage: false,
            },
            {
              competence_year: 2026,
              competence_month: 4,
              sales_net_revenue_cents: '0',
              sales_known_profit_cents: '0',
              sales_incomplete_cost_count: 0,
              adjustments_revenue_impact_cents: '-120000',
              adjustments_reintegrated_cost_cents: '80000',
              adjustments_known_profit_impact_cents: '-40000',
              adjustments_incomplete_cost_count: 0,
              charge_recoveries_total_cents: '5000',
              disposal_count: 2,
              disposal_known_cost_count: 1,
              disposal_unknown_cost_count: 1,
              disposal_known_loss_cents: '65000',
              net_known_managerial_result_cents: '-100000',
              has_incomplete_cost_coverage: true,
            },
          ],
          disposals: [
            {
              event_id: 'ev-disp-1',
              item_id: 'item-d1',
              sku: 'HM-0010',
              title: 'Placa com curto',
              cycle_number: 2,
              disposal_date: '2026-04-20',
              competence_year: 2026,
              competence_month: 4,
              reason: 'Curto irreparável após avaliação',
              cost_state: 'known',
              remaining_cost_cents: 65000,
              managerial_loss_cents: 65000,
              recorded_at: '2026-04-20T14:00:00Z',
            },
            {
              event_id: 'ev-disp-2',
              item_id: 'item-d2',
              sku: 'HM-0011',
              title: 'Peça sem custo alocado',
              cycle_number: 1,
              disposal_date: '2026-04-21',
              competence_year: 2026,
              competence_month: 4,
              reason: 'Inviável para reparo',
              cost_state: 'unknown',
              remaining_cost_cents: null,
              managerial_loss_cents: null,
              recorded_at: '2026-04-21T14:00:00Z',
            },
          ],
          adjustments: [],
          charge_recoveries: [],
        },
      }
    })

    const service = createSupabaseFinanceService(client)
    const res = await service.queryManagerialResult?.('comp-1', {
      dateFrom: '2026-03-01',
      dateTo: '2026-05-31',
    })
    expect(res?.ok).toBe(true)
    if (!res || !res.ok) return
    expect(res.data.summary.disposalLossCoverage).toBe('partial')
    expect(res.data.summary.disposalKnownLossCents).toBe(65000n)
    expect(res.data.summary.disposalProfitImpactCents).toBe(-65000n)
    expect(res.data.summary.netKnownManagerialResultCents).toBe(-60000n)
    expect(res.data.summary.hasIncompleteCostCoverage).toBe(true)
    expect(res.data.disposals[0]?.cashImpactCents).toBe(0)
    expect(res.data.disposals[1]?.managerialLossCents).toBeNull()
    expect(res.data.byMonth).toHaveLength(2)
  })

  it('MVP-02 · exportEntries envia só os filtros aplicados, sem paginação, e converte centavos exatos', async () => {
    const calls: { fn: string; params: Record<string, unknown> | undefined }[] = []
    const client = createMockSupabaseClient(async (fn, params) => {
      calls.push({ fn, params })
      const kind = params?.p_kind
      return {
        error: null,
        data:
          kind === 'cash'
            ? {
                status: 'ok',
                kind: 'cash',
                company_id: 'comp-1',
                business_date: '2026-12-12',
                timezone: 'America/Sao_Paulo',
                total: 1,
                max_rows: 5000,
                items: [
                  {
                    id: 'c1',
                    effective_date: '2026-12-10',
                    entry_direction: 'outflow',
                    entry_origin: 'general_expense',
                    amount_cents: 9007199254740991,
                    description: 'Teto',
                    payment_method: null,
                  },
                ],
              }
            : {
                status: 'too_large',
                kind: 'obligations',
                company_id: 'comp-1',
                business_date: '2026-12-12',
                timezone: 'America/Sao_Paulo',
                total: 5001,
                max_rows: 5000,
                items: [],
              },
      }
    })
    const service = createSupabaseFinanceService(client)
    const cash = await service.exportEntries?.('comp-1', 'cash', {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
      origin: 'general_expense',
      obligationStatus: 'open',
    })
    expect(cash?.ok).toBe(true)
    if (!cash?.ok || cash.data.kind !== 'cash') throw new Error('esperava caixa')
    expect(cash.data.items[0]?.amountCents).toBe(9007199254740991)
    expect(cash.data.items[0]?.paymentMethod).toBeNull()
    expect(calls[0]).toEqual({
      fn: 'export_company_financial_entries',
      params: {
        p_company_id: 'comp-1',
        p_kind: 'cash',
        p_date_from: '2026-12-01',
        p_date_to: '2026-12-31',
        p_origin: 'general_expense',
        p_obligation_status: 'open',
        p_acquisition_id: null,
      },
    })

    const ob = await service.exportEntries?.('comp-1', 'obligations')
    expect(ob?.ok).toBe(true)
    if (!ob?.ok) return
    expect(ob.data).toMatchObject({ kind: 'obligations', status: 'too_large', total: 5001, items: [] })
    expect(calls[1]?.params).toMatchObject({
      p_kind: 'obligations',
      p_date_from: null,
      p_origin: null,
      p_obligation_status: null,
    })
  })

  it('MVP-02 · exportEntries recusa resposta de outra base e mapeia erro do servidor', async () => {
    const wrongKind = createSupabaseFinanceService(
      createMockSupabaseClient(async () => ({
        error: null,
        data: { status: 'ok', kind: 'obligations', total: 0, max_rows: 5000, items: [] },
      })),
    )
    const r1 = await wrongKind.exportEntries?.('comp-1', 'cash')
    expect(r1).toMatchObject({ ok: false, code: 'unknown' })

    const forbidden = createSupabaseFinanceService(
      createMockSupabaseClient(async () => ({
        data: null,
        error: { code: '42501', message: 'active company membership required for financial query' },
      })),
    )
    const r2 = await forbidden.exportEntries?.('comp-1', 'cash')
    expect(r2).toMatchObject({ ok: false, code: 'forbidden' })
  })

  it('FIN-05 · reverseSettlement envia RPC, normaliza resposta, concilia comando e mapeia recusas', async () => {
    const calls: Array<{ fn: string; params?: Record<string, unknown> }> = []
    const payload = {
      reversal_settlement_id: 'set-rev-1',
      reversed_settlement_id: 'set-1',
      cash_entry_id: 'cash-in-1',
      obligation_id: 'ob-1',
      company_id: 'comp-1',
      obligation_origin: 'general_expense',
      amount_cents: 7500,
      reversal_date: '2026-12-18',
      reason: 'Baixa feita por engano',
      payment_method: 'pix',
      original_amount_cents: 7500,
      previous_paid_amount_cents: 7500,
      paid_amount_cents: 0,
      remaining_amount_cents: 7500,
      status: 'open',
      previous_version: 2,
      version: 3,
      recorded_at: '2026-12-18T12:00:00Z',
    }
    const client = createMockSupabaseClient(async (fn, params) => {
      calls.push({ fn, params })
      if (fn === 'reverse_financial_settlement') {
        return { error: null, data: [{ replayed: false, execution_id: 'exec-1', response_payload: payload }] }
      }
      if (fn === 'get_idempotent_command_result') {
        return { error: null, data: [{ command_status: 'completed', execution_id: 'exec-1', response_payload: payload }] }
      }
      return { error: null, data: [{ outcome: 'completed', execution_id: 'exec-1', response_payload: payload }] }
    })
    const service = createSupabaseFinanceService(client)

    const res = await service.reverseSettlement!({
      companyId: 'comp-1',
      idempotencyKey: 'fin05-rev-1',
      settlementId: 'set-1',
      obligationId: 'ob-1',
      reason: 'Baixa feita por engano',
      expectedVersion: 2,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data).toMatchObject({
      replayed: false,
      reversalSettlementId: 'set-rev-1',
      reversedSettlementId: 'set-1',
      amountCents: 7500,
      remainingAmountCents: 7500,
      status: 'open',
      version: 3,
    })
    expect(calls[0]).toEqual({
      fn: 'reverse_financial_settlement',
      params: {
        p_company_id: 'comp-1',
        p_idempotency_key: 'fin05-rev-1',
        p_settlement_id: 'set-1',
        p_reason: 'Baixa feita por engano',
        p_reversal_date: null,
        p_expected_version: 2,
      },
    })

    const checked = await service.checkCommandResult('comp-1', 'reverse_financial_settlement', 'fin05-rev-1')
    expect(checked).toMatchObject({ ok: true, data: { status: 'completed', commandType: 'reverse_financial_settlement' } })
    const abandoned = await service.abandonCommand('comp-1', 'reverse_financial_settlement', 'fin05-rev-1')
    expect(abandoned).toMatchObject({ ok: true, data: { outcome: 'completed', commandType: 'reverse_financial_settlement' } })

    const rejected = createSupabaseFinanceService(
      createMockSupabaseClient(async () => ({
        data: null,
        error: { code: '22023', message: 'Este pagamento já foi desfeito anteriormente' },
      })),
    )
    expect(
      await rejected.reverseSettlement!({
        companyId: 'comp-1',
        idempotencyKey: 'fin05-rev-2',
        settlementId: 'set-1',
        obligationId: 'ob-1',
        reason: 'Duplo estorno',
      }),
    ).toMatchObject({
      ok: false,
      code: 'validation',
      message: 'Este pagamento já foi desfeito anteriormente.',
    })
  })
})

it('FIX-03 · leitura sem rede não fala em operação gravada; gravação continua avisando', async () => {
  const client = createMockSupabaseClient(async () => ({ data: null, error: { message: 'Failed to fetch' } }))
  const service = createSupabaseFinanceService(client)
  const read = { ok: false, code: 'network', message: 'Não foi possível carregar agora.' }
  expect(await service.queryOverview('comp-1')).toEqual(read)
  expect(await service.queryExpenses!('comp-1', '2026-12')).toEqual(read)
  expect(await service.queryManagerialResult!('comp-1')).toEqual(read)
  const write = await service.recordSettlement({
    companyId: 'comp-1', idempotencyKey: 'key', obligationId: 'ob', amountCents: parseMoneyCents(1),
    settlementDate: '2026-12-11', expectedVersion: 1,
  })
  expect(write).toMatchObject({ ok: false, message: expect.stringContaining('pode já ter sido gravada') })
})
