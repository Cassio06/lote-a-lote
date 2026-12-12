import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import {
  createSupabaseAnalyticsService,
  normalizeLegacyDatasetPayload,
  normalizeOperationalDatasetPayload,
} from './supabaseAnalyticsService'

const COMPANY_ID = '11111111-1111-4111-8111-111111111111'
const SHA256 = 'b'.repeat(64)

function createMockSupabase(rpcImpl: ReturnType<typeof vi.fn>): SupabaseClient {
  return { rpc: rpcImpl } as unknown as SupabaseClient
}

describe('BI-01 · SupabaseAnalyticsService (unitário)', () => {
  it('rejeita filtros operacionais na fonte legada sem chamar RPC e devolve código tipado', async () => {
    const rpc = vi.fn()
    const service = createSupabaseAnalyticsService(createMockSupabase(rpc))

    const res = await service.queryMonthlyMetrics(COMPANY_ID, {
      source: 'legacy',
      startMonth: '2026-03',
      endMonth: '2026-03',
      category: 'GPU',
    })

    expect(rpc).not.toHaveBeenCalled()
    expect(res).toEqual({
      ok: false,
      code: 'unsupported_filter_for_source',
      message: expect.stringContaining('category'),
    })
  })

  it('desserializa centavos exatos em string decimal na fonte operacional, omite caixa quando solicitado e explicita ausência de fechamento', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        company_id: COMPANY_ID,
        business_date: '2026-04-15',
        timezone: 'America/Sao_Paulo',
        currency_code: 'BRL',
        sale_units: [
          {
            sale_id: 'sale-1',
            sale_line_id: 'line-1',
            item_id: 'item-1',
            sku: 'GPU-001',
            title: 'RTX 4060 Ti',
            category: 'GPU',
            condition: 'used',
            item_cycle_number: 1,
            delivery_date: '2026-03-12',
            competence_year: 2026,
            competence_month: 3,
            sales_channel: 'whatsapp',
            origin_acquisition_id: 'acq-1',
            origin_acquisition_title: 'PC Sintético',
            origin_acquisition_competence_date: '2026-02-15',
            origin_exchange_id: null,
            gross_amount_cents: '150000',
            discount_amount_cents: '0',
            charged_amount_cents: '150000',
            fee_amount_cents: '0',
            seller_freight_amount_cents: '0',
            net_revenue_amount_cents: '150000',
            cost_state: 'known',
            cost_origin: 'acquisition_allocation',
            allocated_cost_cents: '100000',
            direct_cost_cents: '0',
            total_cost_cents: '100000',
            profit_cents: '50000',
          },
        ],
        adjustments: [],
        charge_recoveries: [],
        disposals: [],
        cash_entries: null,
        general_expenses_reference: [],
        period_closings: [],
      },
      error: null,
    })

    const service = createSupabaseAnalyticsService(createMockSupabase(rpc))
    const res = await service.queryMonthlyMetrics(COMPANY_ID, {
      source: 'operational',
      startMonth: '2026-03',
      endMonth: '2026-03',
      includeCashSeries: false,
    })

    expect(rpc).toHaveBeenCalledWith('query_bi01_operational_dataset', {
      p_company_id: COMPANY_ID,
      p_start_month: '2026-03',
      p_end_month: '2026-03',
      p_include_cash_series: false,
      p_acquisition_id: null,
      p_category: null,
      p_condition: null,
      p_sales_channel: null,
    })
    expect(res.ok).toBe(true)
    if (res.ok && res.data.source === 'operational') {
      expect(res.data.cashSeries).toEqual({
        status: 'omitted_by_query',
        reason: 'excluded_by_query_option',
        currencyCode: 'BRL',
        cashWindow: null,
        byMonth: null,
      })
      const mar = res.data.competenceSeries[0]!
      // Sem evidência de fechamento/cobertura no servidor -> unconfirmed + unverified_coverage + partial
      expect(mar.closingStatus).toBe('unconfirmed')
      expect(mar.coverageStatus).toBe('unverified_coverage')
      expect(mar.realizedProfit).toMatchObject({
        status: 'partial',
        knownValue: 500_00n,
        reason: 'missing_period_coverage_evidence',
      })
      expect(mar.recordEligibility).toEqual({
        eligible: false,
        exclusionReasons: ['not_closed', 'missing_coverage_evidence'],
      })
    }
  })

  it('consulta operacional e legado na visão conciliada mantendo available=false até MIG-03 com diagnósticos de sobreposição', async () => {
    const rpc = vi.fn().mockImplementation((fnName: string) => {
      if (fnName === 'query_bi01_operational_dataset') {
        return Promise.resolve({
          data: {
            company_id: COMPANY_ID,
            business_date: '2026-04-15',
            timezone: 'America/Sao_Paulo',
            currency_code: 'BRL',
            sale_units: [
              {
                sale_id: 'sale-op-1',
                sale_line_id: 'line-op-1',
                item_id: 'item-op-1',
                sku: 'SKU-4070',
                title: 'RTX 4070 Super',
                category: 'GPU',
                condition: 'used',
                item_cycle_number: 1,
                delivery_date: '2026-03-14',
                competence_year: 2026,
                competence_month: 3,
                sales_channel: 'direct_local',
                origin_acquisition_id: 'acq-1',
                origin_acquisition_title: 'Lote 1',
                origin_acquisition_competence_date: '2026-02-01',
                origin_exchange_id: null,
                gross_amount_cents: '320000',
                discount_amount_cents: '0',
                charged_amount_cents: '320000',
                fee_amount_cents: '0',
                seller_freight_amount_cents: '0',
                net_revenue_amount_cents: '320000',
                cost_state: 'known',
                cost_origin: 'acquisition_allocation',
                allocated_cost_cents: '260000',
                direct_cost_cents: '0',
                total_cost_cents: '260000',
                profit_cents: '60000',
              },
            ],
            adjustments: [],
            charge_recoveries: [],
            disposals: [],
            cash_entries: null,
            general_expenses_reference: [],
            period_closings: [],
          },
          error: null,
        })
      }
      return Promise.resolve({
        data: {
          company_id: COMPANY_ID,
          business_date: '2026-04-15',
          timezone: 'America/Sao_Paulo',
          currency_code: 'BRL',
          sales: [
            {
              legacy_record_id: 'leg-1',
              batch_id: 'batch-1',
              canonical_origin_key: `${COMPANY_ID}::${SHA256}::s0::r1`,
              file_name: 'sintetico.xlsx',
              sheet_name: 'Marco',
              sheet_index: 0,
              row_number: 1,
              content_sha256: SHA256,
              product_name: 'RTX 4070 Super',
              normalized_product_name: 'rtx 4070 super',
              date_precision: 'month_only',
              business_date: null,
              competence_year: 2026,
              competence_month: 3,
              quantity: 1,
              unit_cost_cents: '260000',
              unit_sale_price_cents: '320000',
              total_cost_cents: '260000',
              total_revenue_cents: '320000',
              unit_cost_zero_confirmed: false,
              unit_sale_price_zero_confirmed: false,
            },
          ],
          expenses: [],
          period_closings: [],
        },
        error: null,
      })
    })

    const service = createSupabaseAnalyticsService(createMockSupabase(rpc))
    const res = await service.queryMonthlyMetrics(COMPANY_ID, {
      source: 'reconciled',
      startMonth: '2026-03',
      endMonth: '2026-03',
    })

    expect(res.ok).toBe(true)
    if (res.ok && res.data.source === 'reconciled') {
      expect(res.data.available).toBe(false)
      expect(res.data.status).toBe('unavailable_pending_mig03')
      expect(res.data.series).toBeNull()
      expect(res.data.overlappingCompetenceKeys).toEqual(['2026-03'])
      expect(res.data.potentialOverlapDiagnostics).toHaveLength(1)
    }
  })

  it('mapeia erros de sessão expirada, permissão, validação e rede e rejeita centavos fracionários', async () => {
    const cases = [
      { error: { code: 'PGRST301', message: 'JWT expired' }, expected: 'session_expired' },
      {
        error: { code: '42501', message: 'active company membership required' },
        expected: 'forbidden',
      },
      { error: { code: '22023', message: 'month span cannot exceed 120 months' }, expected: 'validation' },
      { error: { message: 'TypeError: fetch failed' }, expected: 'network' },
    ] as const

    for (const c of cases) {
      const rpc = vi.fn().mockResolvedValue({ data: null, error: c.error })
      const service = createSupabaseAnalyticsService(createMockSupabase(rpc))
      const res = await service.queryMonthlyMetrics(COMPANY_ID, {
        source: 'operational',
        startMonth: '2026-03',
        endMonth: '2026-03',
      })
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.code).toBe(c.expected)
      }
    }

    expect(() =>
      normalizeOperationalDatasetPayload({
        company_id: COMPANY_ID,
        business_date: '2026-04-15',
        timezone: 'America/Sao_Paulo',
        sale_units: [
          {
            sale_id: 's',
            sale_line_id: 'l',
            item_id: 'i',
            sku: 'SKU',
            title: 'Item',
            category: 'GPU',
            condition: 'used',
            item_cycle_number: 1,
            delivery_date: '2026-03-10',
            competence_year: 2026,
            competence_month: 3,
            sales_channel: null,
            origin_acquisition_id: null,
            origin_acquisition_title: null,
            origin_acquisition_competence_date: null,
            origin_exchange_id: null,
            gross_amount_cents: '100.50', // ponto flutuante proibido!
            discount_amount_cents: '0',
            charged_amount_cents: '100',
            fee_amount_cents: '0',
            seller_freight_amount_cents: '0',
            net_revenue_amount_cents: '100',
            cost_state: 'unknown',
            cost_origin: 'unknown',
            allocated_cost_cents: null,
            direct_cost_cents: '0',
            total_cost_cents: null,
            profit_cents: null,
          },
        ],
      }),
    ).toThrow(/dígitos inteiros exatos/)

    expect(() =>
      normalizeLegacyDatasetPayload({
        company_id: COMPANY_ID,
        business_date: '2026-04-15',
        timezone: 'America/Sao_Paulo',
        sales: [
          {
            legacy_record_id: 'l1',
            batch_id: 'b1',
            canonical_origin_key: 'k1',
            file_name: 'f.xlsx',
            sheet_name: 's',
            sheet_index: 0,
            row_number: 1,
            content_sha256: SHA256,
            product_name: 'P',
            normalized_product_name: 'p',
            date_precision: 'month_only',
            business_date: '2026-03-01', // proibido em month_only!
            competence_year: 2026,
            competence_month: 3,
            quantity: 1,
            unit_cost_cents: '100',
            unit_sale_price_cents: '200',
            total_cost_cents: '100',
            total_revenue_cents: '200',
            unit_cost_zero_confirmed: false,
            unit_sale_price_zero_confirmed: false,
          },
        ],
      }),
    ).toThrow(/month_only/)
  })
})
