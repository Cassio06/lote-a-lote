import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { BI03_DEFAULT_MAX_ROWS, createSupabaseBi03AnalyticsService } from './supabaseBi03AnalyticsService'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'

function payload(over: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    company_id: COMPANY,
    business_date: '2026-06-30',
    timezone: 'America/Sao_Paulo',
    currency_code: 'BRL',
    acquisitions: [
      {
        acquisition_id: 'A',
        title: 'Lote A',
        acquisition_type: 'lot',
        competence_date: '2026-01-05',
        contracted_amount_cents: '100000',
        counterparty_name: 'Fornecedor sintético',
      },
    ],
    obligations: [
      {
        obligation_id: 'o1',
        origin_acquisition_id: 'A',
        origin: 'acquisition_supplier',
        original_amount_cents: '100000',
        status: 'paid',
        due_date: null,
        settlements: [
          { settlement_id: 's1', cash_entry_id: null, settlement_date: '2026-01-05', amount_cents: '100000' },
        ],
      },
    ],
    items: [
      {
        item_id: 'i1',
        title: 'Peça vendável',
        origin_acquisition_id: 'A',
        origin_exchange_id: null,
        operational_status: 'available',
        carried_cost_cents: '0',
        exit_date: null,
        listed_price_cents: '50000',
      },
      {
        item_id: 'i2',
        title: 'Peça sem custo',
        origin_acquisition_id: 'A',
        origin_exchange_id: null,
        operational_status: 'available',
        carried_cost_cents: null,
        exit_date: null,
        listed_price_cents: null,
      },
    ],
    sale_units: [],
    receivables: [],
    adjustments: [],
    charge_recoveries: [],
    disposals: [],
    cash_entries: [],
    exchanges: [],
    reservations: [],
    commitments: [],
    truncated_collections: [],
    read_gaps: [],
    ...over,
  }
}

function clientReturning(data: unknown, error: { code?: string; message: string } | null = null) {
  const rpc = vi.fn(async () => ({ data, error }))
  return { client: { rpc } as unknown as SupabaseClient, rpc }
}

describe('BI-03 · adaptador Supabase', () => {
  it('pede o snapshot da empresa e converte custo zero, custo ausente e preço anunciado', async () => {
    const { client, rpc } = clientReturning(payload())
    const result = await createSupabaseBi03AnalyticsService(client).queryPerformance(` ${COMPANY} `)
    if (!result.ok) throw new Error(result.message)
    expect(rpc).toHaveBeenCalledWith('query_bi03_acquisition_dataset', {
      p_company_id: COMPANY,
      p_max_rows: BI03_DEFAULT_MAX_ROWS,
    })
    const lot = result.data.lots[0]!
    expect(result.data.datasetCompleteness).toBe('complete')
    expect(lot.unknownCostItemIds).toEqual(['i2'])
    expect(lot.projection.premises.map((premise) => [premise.itemId, premise.basis, premise.carriedCostCents])).toEqual([
      ['i1', 'listed_price', 0],
      ['i2', null, null],
    ])
    expect(lot.consideration.kind).toBe('cash')
  })

  it('coleção truncada ou prova em aberto rebaixa a leitura para parcial', async () => {
    const { client } = clientReturning(
      payload({
        truncated_collections: ['sales'],
        read_gaps: [{ code: 'settlement_without_cash', count: 1, sample_ids: ['s1'] }],
      }),
    )
    const result = await createSupabaseBi03AnalyticsService(client, { maxRows: 50_000 }).queryPerformance(COMPANY)
    if (!result.ok) throw new Error(result.message)
    expect(result.data.datasetCompleteness).toBe('partial')
    expect(result.data.dataQuality.readGaps.map((gap) => gap.code)).toEqual([
      'settlement_without_cash',
      'collection_truncated',
    ])
    expect(result.data.rankings.closureDays.excluded).toEqual([
      { acquisitionId: 'A', reason: 'dataset_completeness_unproven' },
    ])
  })

  it('leva a data de liberação do sinal retido ao domínio sem mudar a data do lançamento', async () => {
    const { client } = clientReturning(
      payload({
        reservations: [
          {
            reservation_id: 'r1',
            status: 'cancelled',
            retention_confirmed: true,
            release_date: '2026-03-15',
            item_ids: ['i1'],
          },
        ],
        cash_entries: [
          {
            cash_entry_id: 'c1',
            effective_date: '2026-02-01',
            direction: 'inflow',
            origin: 'reservation_receipt',
            amount_cents: '6000',
            origin_reservation_id: 'r1',
          },
        ],
      }),
    )
    const result = await createSupabaseBi03AnalyticsService(client).queryPerformance(COMPANY)
    if (!result.ok) throw new Error(result.message)
    expect(result.data.cashEntries[0]).toMatchObject({ effectiveDate: '2026-02-01', releaseDate: '2026-03-15' })
    expect(result.data.lots[0]!.recovery.timeline.at(-1)).toMatchObject({
      date: '2026-03-15',
      netRecoveryCents: 6_000n,
    })
  })

  it('descarta resposta de outra empresa ou sem uma das coleções', async () => {
    for (const data of [payload({ company_id: OTHER }), payload({ commitments: undefined }), null]) {
      const { client } = clientReturning(data)
      const result = await createSupabaseBi03AnalyticsService(client).queryPerformance(COMPANY)
      expect(result).toMatchObject({ ok: false, code: 'unknown', message: expect.stringContaining('descartada') })
    }
  })

  it('mapeia falta de vínculo e não consulta com empresa ou recorte inválidos', async () => {
    const denied = clientReturning(null, { code: '42501', message: 'active company membership required' })
    expect(await createSupabaseBi03AnalyticsService(denied.client).queryPerformance(COMPANY)).toMatchObject({
      ok: false,
      code: 'forbidden',
    })

    const { client, rpc } = clientReturning(payload())
    const service = createSupabaseBi03AnalyticsService(client)
    for (const result of [
      await service.queryPerformance('  '),
      await service.queryPerformance(COMPANY, { acquiredFrom: '2026-02-30' }),
      await service.queryPerformance(COMPANY, { acquiredFrom: '2026-03-01', acquiredTo: '2026-02-01' }),
    ]) {
      expect(result).toMatchObject({ ok: false, code: 'validation' })
    }
    expect(rpc).not.toHaveBeenCalled()
  })
})
