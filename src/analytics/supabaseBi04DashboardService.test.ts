import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'

import { createSupabaseBi04DashboardService } from './index'
import type { Bi04DashboardQuery } from './index'

const COMPANY_A = 'company-a'
const TODAY = '2026-12-12'
const NOW = () => new Date('2026-12-12T15:00:00Z')

type RpcReply = { data: unknown; error: unknown }

const FAILURE: RpcReply = { data: null, error: { code: 'XX000', message: 'falha sintética' } }
const EXPIRED: RpcReply = { data: null, error: { code: 'PGRST301', message: 'JWT expired' } }

/** Cliente sintético: registra toda chamada; o que não for programado falha, nunca vira zero. */
function fakeClient(
  replies: Record<string, RpcReply> = {},
  company: { id: string; timezone: string } | null = { id: COMPANY_A, timezone: 'America/Sao_Paulo' },
) {
  const rpc = vi.fn(async (fn: string, args: unknown) => {
    void args
    return replies[fn] ?? FAILURE
  })
  const from = vi.fn((table: string) => {
    void table
    return {
      select: () => ({
        eq: () => ({ limit: async () => ({ data: company ? [company] : [], error: null }) }),
      }),
    }
  })
  return {
    client: { rpc, from } as unknown as SupabaseClient,
    rpc,
    from,
    called: () => rpc.mock.calls.map(([fn]) => fn),
  }
}

function query(overrides: Partial<Bi04DashboardQuery> = {}): Bi04DashboardQuery {
  return {
    source: 'operational',
    startMonth: '2026-10',
    endMonth: '2026-11',
    cashWindow: { startDate: '2026-12-01', endDate: '2026-12-12' },
    ...overrides,
  }
}

function service(client: SupabaseClient) {
  return createSupabaseBi04DashboardService(client, { now: NOW })
}

const WRITE_RPC = /evaluate|confirm|create|update|upsert|delete|register|record|cancel|abandon|snooze|read_state|mark/i

function financeOverview(companyId: string): RpcReply {
  const totals = {
    entry_count: 0,
    total_inflows_cents: '0',
    total_outflows_cents: '0',
    net_registered_movements_cents: '0',
  }
  return {
    data: {
      company_id: companyId,
      business_date: TODAY,
      timezone: 'America/Sao_Paulo',
      cash_company: totals,
      cash_filtered: {
        ...totals,
        by_origin: {
          acquisition_supplier: '0',
          acquisition_freight: '0',
          direct_item_cost: '0',
          general_expense: '0',
        },
      },
      obligations_summary: {
        total_expected_remaining_cents: '0',
        overdue_remaining_cents: '0',
      },
    },
    error: null,
  }
}

const NO_OPENING: RpcReply = {
  data: { contractVersion: 'mig-03-opening.v1', companyId: COMPANY_A, opening: null },
  error: null,
}

describe('BI-04 · leitor do Painel · o que é consultado', () => {
  it('interrompe o início das leituras do relatório se a aba sair durante a consulta de abertura', async () => {
    const fake = fakeClient()
    const controller = new AbortController()
    let finishOpening!: (reply: RpcReply) => void
    const opening = new Promise<RpcReply>((resolve) => { finishOpening = resolve })
    fake.rpc.mockImplementationOnce(async () => opening)

    const result = service(fake.client).queryDashboard(COMPANY_A, query(), controller.signal)
    await vi.waitFor(() => expect(fake.called()).toEqual(['get_migration_opening_state']))
    controller.abort()
    finishOpening(NO_OPENING)

    expect(await result).toMatchObject({ ok: false, message: 'Consulta do Painel cancelada.' })
    expect(fake.called()).toEqual(['get_migration_opening_state'])
  })

  it('só lê: nenhuma avaliação de alerta, nenhuma escrita e só a tabela da empresa', async () => {
    const fake = fakeClient()
    const result = await service(fake.client).queryDashboard(COMPANY_A, query())

    expect(result.ok).toBe(true)
    expect(fake.called().filter((fn) => WRITE_RPC.test(fn))).toEqual([])
    expect(fake.from.mock.calls.map(([table]) => table)).toEqual(['companies'])
    for (const fn of [
      'query_bi01_operational_dataset',
      'query_bi03_acquisition_dataset',
      'query_company_financial_overview',
      'query_company_sales',
      'query_company_reservations',
      'query_stock_aging_report',
      'list_stock_aging_alerts',
      'get_migration_opening_state',
    ]) {
      expect(fake.called().filter((called) => called === fn), fn).toHaveLength(1)
    }
    expect(fake.called()).not.toContain('query_bi01_legacy_dataset')
  })

  it('usa a janela de caixa em FIN-01 e a competência na BI-01, sem misturar', async () => {
    const fake = fakeClient()
    await service(fake.client).queryDashboard(COMPANY_A, query())
    const argsOf = (name: string) => fake.rpc.mock.calls.find(([fn]) => fn === name)?.[1]

    expect(argsOf('query_company_financial_overview')).toMatchObject({
      p_date_from: '2026-12-01',
      p_date_to: '2026-12-12',
    })
    expect(argsOf('query_bi01_operational_dataset')).toMatchObject({
      p_start_month: '2026-10',
      p_end_month: '2026-11',
    })
  })

  it('não consulta fonte que ignoraria o filtro no legado', async () => {
    const fake = fakeClient()
    const result = await service(fake.client).queryDashboard(
      COMPANY_A,
      query({ source: 'legacy', filters: { category: 'GPU' } }),
    )
    if (!result.ok) throw new Error(result.message)

    expect(fake.called()).not.toContain('query_bi01_legacy_dataset')
    expect(fake.called()).not.toContain('query_bi01_operational_dataset')
    expect(fake.called()).not.toContain('query_company_financial_overview')
    expect(fake.called()).not.toContain('query_company_sales')
    expect(fake.called()).not.toContain('query_company_reservations')
    expect(fake.called()).not.toContain('query_bi03_acquisition_dataset')
    expect(fake.called().filter((fn) => fn.startsWith('query_bi02'))).toEqual([])
    expect(result.data.result.unavailableReason).toBe('unsupported_filter_for_source')
    expect(result.data.rankings.bi02.unavailableReason).toBe('unsupported_filter_for_source')
  })

  it('em data passada não consulta posição atual e mantém o caixa da janela', async () => {
    const fake = fakeClient({
      query_company_financial_overview: financeOverview(COMPANY_A),
    })
    const result = await service(fake.client).queryDashboard(
      COMPANY_A,
      query({ positionDate: '2026-11-30' }),
    )
    if (!result.ok) throw new Error(result.message)

    for (const fn of [
      'query_company_sales',
      'query_company_reservations',
      'query_stock_aging_report',
      'list_stock_aging_alerts',
    ]) {
      expect(fake.called(), fn).not.toContain(fn)
    }
    expect(result.data.finance.cashWindowFlow.status).toBe('available')
    expect(result.data.finance.commitments.payablesRemaining).toMatchObject({
      status: 'unavailable',
      reason: 'position_history_not_supported',
    })
    expect(result.data.stockAndAlerts.unavailableReason).toBe('position_history_not_supported')
    expect(result.data.stockAndAlerts.physicalUnitCount).toBeNull()
  })

  it('só recorre à EST-02 quando o relatório da ALT-01 falha', async () => {
    const failed = fakeClient()
    await service(failed.client).queryDashboard(COMPANY_A, query())
    const inventoryCalls = failed.called().filter((fn) => fn.includes('inventory'))
    expect(inventoryCalls).toHaveLength(1)

    const filtered = fakeClient()
    await service(filtered.client).queryDashboard(COMPANY_A, query({ filters: { category: 'GPU' } }))
    expect(filtered.called().filter((fn) => fn.includes('inventory'))).toEqual([])
    expect(filtered.called()).not.toContain('list_stock_aging_alerts')
  })

  it('na visão conciliada sem abertura confirmada não lê o legado', async () => {
    const fake = fakeClient({ get_migration_opening_state: NO_OPENING })
    const result = await service(fake.client).queryDashboard(COMPANY_A, query({ source: 'reconciled' }))

    expect(result.ok).toBe(true)
    expect(fake.called()).not.toContain('query_bi01_legacy_dataset')
    expect(fake.called()).not.toContain('query_bi03_acquisition_dataset')
    expect(fake.called().filter((fn) => fn.startsWith('query_bi02'))).toEqual([])
  })
})

describe('BI-04 · leitor do Painel · falhas, sessão e isolamento', () => {
  it('cada fonte falha sozinha e a ausência não vira zero', async () => {
    const result = await service(fakeClient().client).queryDashboard(COMPANY_A, query())
    if (!result.ok) throw new Error(result.message)

    expect(result.data.result).toMatchObject({ status: 'unavailable', unavailableReason: 'read_failed' })
    expect(result.data.finance.cashWindowFlow).toMatchObject({
      status: 'unavailable',
      reason: 'read_failed',
      netCashFlowCents: null,
    })
    expect(result.data.finance.commitments.saleChargesOpen.status).toBe('unavailable')
    expect(result.data.stockAndAlerts).toMatchObject({
      status: 'unavailable',
      physicalUnitCount: null,
      costCapital: null,
    })
  })

  it('preserva a sessão expirada de qualquer fonte', async () => {
    for (const fn of [
      'get_migration_opening_state',
      'query_company_financial_overview',
      'query_bi01_operational_dataset',
      'list_stock_aging_alerts',
    ]) {
      const result = await service(fakeClient({ [fn]: EXPIRED }).client).queryDashboard(COMPANY_A, query())
      expect(result, fn).toMatchObject({ ok: false, code: 'session_expired' })
    }
  })

  it('descarta a consulta inteira quando uma fonte responde por outra empresa', async () => {
    const fake = fakeClient({ query_company_financial_overview: financeOverview('company-b') })
    const result = await service(fake.client).queryDashboard(COMPANY_A, query())
    expect(result).toMatchObject({ ok: false, code: 'unknown' })
  })

  it('recusa empresa sem vínculo antes de consultar qualquer fonte', async () => {
    const fake = fakeClient({}, null)
    const result = await service(fake.client).queryDashboard(COMPANY_A, query())
    expect(result).toMatchObject({ ok: false, code: 'forbidden' })
    expect(fake.rpc).not.toHaveBeenCalled()
  })

  it('recusa consulta inválida antes de consultar qualquer fonte', async () => {
    for (const invalid of [
      query({ cashWindow: { startDate: '2026-12-12', endDate: '2026-12-01' } }),
      query({ startMonth: '2026-13' as Bi04DashboardQuery['startMonth'] }),
      query({ filters: { minSample: 0 } }),
    ]) {
      const fake = fakeClient()
      const result = await service(fake.client).queryDashboard(COMPANY_A, invalid)
      expect(result).toMatchObject({ ok: false, code: 'validation' })
      expect(fake.rpc).not.toHaveBeenCalled()
    }
  })
})
