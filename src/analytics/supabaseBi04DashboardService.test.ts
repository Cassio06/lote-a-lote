import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'

import { OPENING_CONTRACT_VERSION, OPENING_LEGACY_CONTRACT_VERSION } from '../migration/openingTypes'
import { BI04_OPENING_CASH_PROOF_CONTRACT_VERSION, createSupabaseBi04DashboardService } from './index'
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
  const lateCash: { reply: RpcReply; calls: unknown[][] } = { reply: { data: [], error: null }, calls: [] }
  const from = vi.fn((table: string) => {
    if (table === 'cash_entries') {
      const builder: Record<string, unknown> = {}
      for (const method of ['select', 'eq', 'lte', 'gt', 'order']) {
        builder[method] = (...args: unknown[]) => {
          lateCash.calls.push([method, ...args])
          return builder
        }
      }
      builder.limit = async (count: number) => {
        lateCash.calls.push(['limit', count])
        return lateCash.reply
      }
      return builder
    }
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
    lateCash,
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
  data: { contractVersion: OPENING_CONTRACT_VERSION, companyId: COMPANY_A, opening: null },
  error: null,
}

const POSITION_RPC = 'query_bi04_position_components'
const positionStock = {
  scope: 'all_physical',
  itemCount: 2,
  knownCostItemCount: 1,
  unknownCostItemCount: 1,
  declaredZeroCostItemCount: 0,
  knownCostSubtotalCents: '9007199254740993',
  coverageStatus: 'partial',
}

function positionReply(overrides: Record<string, unknown> = {}): RpcReply {
  return {
    data: {
      contractVersion: 'bi04-position-components.v3',
      singleSnapshot: true,
      companyId: COMPANY_A,
      positionDate: TODAY,
      businessDate: TODAY,
      currentTimezone: 'America/Sao_Paulo',
      scope: 'company_unfiltered_current_position',
      opening: null,
      cash: { proof: {
        contractVersion: BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
        singleSnapshot: true,
        companyId: COMPANY_A,
        currentTimezone: 'America/Sao_Paulo',
        serverBusinessDate: TODAY,
        requestedPositionDate: TODAY,
        opening: null,
        registeredCompanyNetCents: '17500',
      } },
      physicalStock: positionStock,
      operationalReceivables: { remainingCents: '32000' },
      payables: { remainingCents: '12500' },
      saleCharges: { remainingCents: '0' },
      refundableReservationDeposits: { netReceivedCents: '5000' },
      openingBalances: { receivable: null, payable: null, notLinkedToSettlements: false },
      ...overrides,
    },
    error: null,
  }
}

describe('BI-04 · posição empresarial em uma fotografia', () => {
  it('lê componentes exatos e preserva o fluxo da janela financeira', async () => {
    const fake = fakeClient({
      get_migration_opening_state: NO_OPENING,
      query_company_financial_overview: financeOverview(COMPANY_A),
      [POSITION_RPC]: positionReply(),
    })
    const result = await service(fake.client).queryDashboard(COMPANY_A, query({ filters: { minSample: 7 } }))
    if (!result.ok) throw new Error(result.message)

    expect(fake.rpc).toHaveBeenCalledWith(POSITION_RPC, { p_company_id: COMPANY_A, p_position_date: TODAY })
    expect(result.data.businessPosition.components).toEqual({
      cash: { status: 'partial', knownValue: 17_500n, reason: 'opening_cash_balance_unconfirmed' },
      stockAtCost: { status: 'partial', knownValue: 9_007_199_254_740_993n, reason: 'stock_cost_coverage_incomplete' },
      operationalReceivables: { status: 'available', value: 32_000n, isConfirmedZero: false },
      operationalPayables: { status: 'available', value: 12_500n, isConfirmedZero: false },
      openSaleCharges: { status: 'available', value: 0n, isConfirmedZero: true },
      refundableReservationDeposits: { status: 'available', value: 5_000n, isConfirmedZero: false },
    })
    expect(result.data.businessPosition.netBusinessPosition.status).toBe('partial')
    expect(result.data.finance.cashWindowFlow.netCashFlowCents).toBe(0n)
  })

  it.each([
    ['legado', { source: 'legacy' }],
    ['histórico', { positionDate: '2026-12-11' }],
    ['filtrado', { filters: { category: 'GPU' } }],
  ] as const)('não consulta a fotografia para recorte %s', async (_caption, overrides) => {
    const fake = fakeClient({ get_migration_opening_state: NO_OPENING, [POSITION_RPC]: positionReply() })
    await service(fake.client).queryDashboard(COMPANY_A, query(overrides))
    expect(fake.called()).not.toContain(POSITION_RPC)
  })

  it('recusa empresa alheia e propaga sessão expirada', async () => {
    const fake = fakeClient({
      get_migration_opening_state: NO_OPENING,
      [POSITION_RPC]: positionReply({ companyId: 'company-b' }),
    })
    expect(await service(fake.client).queryDashboard(COMPANY_A, query())).toMatchObject({ ok: false, code: 'unknown' })
    const expired = fakeClient({ get_migration_opening_state: NO_OPENING, [POSITION_RPC]: EXPIRED })
    expect(await service(expired.client).queryDashboard(COMPANY_A, query())).toMatchObject({ ok: false, code: 'session_expired' })
  })

  it.each([
    { ...positionStock, knownCostSubtotalCents: Number(positionStock.knownCostSubtotalCents) },
    { ...positionStock, knownCostItemCount: 0, unknownCostItemCount: 2, knownCostSubtotalCents: '0', coverageStatus: 'unavailable' },
  ])('rejeita subtotal numérico inexato ou incompatível com a cobertura', async (physicalStock) => {
    const fake = fakeClient({
      get_migration_opening_state: NO_OPENING,
      [POSITION_RPC]: positionReply({ physicalStock }),
    })
    const result = await service(fake.client).queryDashboard(COMPANY_A, query())
    if (!result.ok) throw new Error(result.message)
    expect(result.data.businessPosition.components.operationalReceivables.status).toBe('unavailable')
  })
})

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

describe('BI-04 · leitor do Painel · caixa depois da abertura', () => {
  /** Resposta crua da MIG-03 com o mínimo que o leitor de abertura exige. */
  function openingReply({
    referenceDate,
    cashCents = 250_000,
    cashState = 'declared',
    serverTimezone = 'America/Sao_Paulo',
    companyId = COMPANY_A,
  }: {
    referenceDate: string
    cashCents?: number
    cashState?: 'declared' | 'confirmed_zero'
    serverTimezone?: string
    companyId?: string
  }): RpcReply {
    const bucket = {
      count: 0,
      revenueKnownCount: 0,
      revenueAggregateCents: '0',
      costKnownCount: 0,
      costAggregateCents: '0',
    }
    const slice = { recordCount: 0, recordIds: [], recordIdsTruncated: false, salesWithoutCandidatesCount: 0 }
    const zeros = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, 0]))
    const counters = zeros([
      'selectedUnits',
      'createdUnits',
      'linkedUnits',
      'keptInReviewUnits',
      'ignoredUnits',
      'reservedKeptOrIgnoredUnits',
      'balances',
      'balanceItems',
      'overlapDecisions',
      'overlapLinked',
      'overlapPendingValue',
      'overlapDistinct',
      'overlapUnreconciled',
      'straddlingMonths',
      'unselectedCandidateUnits',
    ])
    const nonEffects = zeros([
      'cashEntries',
      'financialObligations',
      'financialSettlements',
      'sales',
      'legacyRecords',
      'reservations',
      'deposits',
      'acquisitions',
      'existingItemsChanged',
    ])
    const balances = [
      { nature: 'cash', amountState: cashState, amountCents: cashCents },
      { nature: 'receivable', amountState: 'confirmed_zero', amountCents: 0 },
      { nature: 'payable', amountState: 'confirmed_zero', amountCents: 0 },
    ].map((balance) => ({
      ...balance,
      balanceId: `bal-${balance.nature}`,
      breakdownItemCount: 0,
      conferenceNote: null,
      breakdown: [],
    }))
    const header = {
      openingId: 'open-1',
      executionId: 'exec-1',
      defaultsVersion: 'mig-03-initial-defaults.v1',
      reviewVersion: 'rv-1',
      referenceDate,
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone,
      serverBusinessDate: TODAY,
      confirmedAt: `${TODAY}T10:00:00Z`,
    }
    return {
      data: {
        contractVersion: OPENING_CONTRACT_VERSION,
        companyId,
        opening: {
          ...header,
          sourceKind: 'manual_conference',
          sourceDescription: 'Abertura sintética',
          confirmedBy: 'user-1',
          unselectedCandidateUnitsCount: 0,
          summary: {
            lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
            counters,
            nonEffects,
            legacyReviews: [],
            historyDigest: {
              operational: bucket,
              operationalSalesWithAdjustmentsCount: 0,
              legacyVerifiedNoCandidate: bucket,
              legacyNotReviewedCount: 0,
              straddling: { competenceYear: null, competenceMonth: null, ...slice },
              afterCutoff: slice,
            },
          },
          balances,
          overlapDecisions: [],
          straddlingMonths: [],
          receipt: {
            ...header,
            contractVersion: OPENING_CONTRACT_VERSION,
            companyId,
            counters,
            nonEffects,
            units: [],
            balances,
            overlapDecisions: [],
            straddlingMonths: [],
          },
        },
      },
      error: null,
    }
  }

  function overviewWithNet(net: string, companyId = COMPANY_A): RpcReply {
    const base = financeOverview(companyId).data as { cash_filtered: Record<string, unknown> }
    return {
      data: { ...base, cash_filtered: { ...base.cash_filtered, net_registered_movements_cents: net } },
      error: null,
    }
  }

  type FinanceArgs = { p_date_from: string; p_date_to: string; p_origin: unknown; p_acquisition_id: unknown }

  /** A janela do painel (dezembro) responde 7_000; a leitura pós-corte responde o que o teste pedir. */
  function fakeWith(opening: RpcReply, postCutoff: RpcReply = overviewWithNet('40000')) {
    const fake = fakeClient()
    fake.rpc.mockImplementation(async (fn: string, args: unknown) => {
      if (fn === 'get_migration_opening_state') return opening
      if (fn !== 'query_company_financial_overview') return FAILURE
      return (args as FinanceArgs).p_date_from === '2026-12-01' ? overviewWithNet('7000') : postCutoff
    })
    const financeArgs = () =>
      fake.rpc.mock.calls.filter(([fn]) => fn === 'query_company_financial_overview').map(([, args]) => args as FinanceArgs)
    return { ...fake, financeArgs }
  }

  async function dashboard(fake: ReturnType<typeof fakeWith>, overrides: Partial<Bi04DashboardQuery> = {}) {
    const result = await service(fake.client).queryDashboard(COMPANY_A, query(overrides))
    if (!result.ok) throw new Error(result.message)
    return result.data.finance
  }

  const balance = (knownValue: bigint, reason = 'cash_cutoff_coverage_unproven') => ({
    status: 'partial',
    knownValue,
    reason,
  })

  it('lê do dia seguinte ao corte até hoje, sem aquisição nem origem, à parte da janela do painel', async () => {
    const fake = fakeWith(openingReply({ referenceDate: '2026-11-15' }))
    const finance = await dashboard(fake, { filters: { acquisitionId: 'acq-1' } })

    expect(fake.financeArgs()).toEqual([
      expect.objectContaining({ p_date_from: '2026-12-01', p_date_to: TODAY, p_acquisition_id: 'acq-1' }),
      expect.objectContaining({ p_date_from: '2026-11-16', p_date_to: TODAY, p_acquisition_id: null, p_origin: null }),
    ])
    expect(finance.cashWindowFlow.netCashFlowCents).toBe(7_000n)
    expect(finance.cashPosition.reconciledCashBalance).toEqual(balance(290_000n))
  })

  it('procura no máximo um lançamento até o corte gravado depois da confirmação, por recorded_at', async () => {
    const fake = fakeWith(openingReply({ referenceDate: '2026-11-15' }))
    await dashboard(fake, { filters: { acquisitionId: 'acq-1' } })

    expect(fake.lateCash.calls).toEqual([
      ['select', 'company_id'],
      ['eq', 'company_id', COMPANY_A],
      ['lte', 'effective_date', '2026-11-15'],
      ['gt', 'recorded_at', `${TODAY}T10:00:00Z`],
      ['order', 'effective_date', { ascending: false }],
      ['limit', 1],
    ])
  })

  it('mostra o motivo quando há lançamento posterior, também no dia do corte', async () => {
    for (const [referenceDate, known] of [['2026-11-15', 290_000n], [TODAY, 250_000n]] as const) {
      const fake = fakeWith(openingReply({ referenceDate }))
      fake.lateCash.reply = { data: [{ company_id: COMPANY_A }], error: null }
      const finance = await dashboard(fake)

      expect(finance.cashPosition.reconciledCashBalance).toEqual(balance(known, 'cash_entry_recorded_after_opening'))
    }
  })

  it('trata falha na procura como prova ausente, sem derrubar o Painel', async () => {
    for (const reply of [FAILURE, { data: null, error: null }]) {
      const fake = fakeWith(openingReply({ referenceDate: '2026-11-15' }))
      fake.lateCash.reply = reply
      const finance = await dashboard(fake)

      expect(finance.cashPosition.reconciledCashBalance).toEqual(balance(290_000n))
    }
  })

  it('descarta a consulta se a procura vier de outra empresa ou a sessão expirar', async () => {
    const foreign = fakeWith(openingReply({ referenceDate: '2026-11-15' }))
    foreign.lateCash.reply = { data: [{ company_id: 'company-b' }], error: null }
    expect(await service(foreign.client).queryDashboard(COMPANY_A, query())).toMatchObject({ ok: false, code: 'unknown' })

    const expired = fakeWith(openingReply({ referenceDate: '2026-11-15' }))
    expired.lateCash.reply = EXPIRED
    expect(await service(expired.client).queryDashboard(COMPANY_A, query())).toMatchObject({
      ok: false,
      code: 'session_expired',
    })
  })

  it('atravessa a virada de mês e de ano no dia seguinte ao corte', async () => {
    for (const [referenceDate, from] of [['2026-02-28', '2026-03-01'], ['2025-12-31', '2026-01-01']] as const) {
      const fake = fakeWith(openingReply({ referenceDate }))
      await dashboard(fake)
      expect(fake.financeArgs()[1]?.p_date_from).toBe(from)
    }
  })

  it('no dia do corte mantém o saldo gravado sem uma segunda leitura FIN-01', async () => {
    const fake = fakeWith(openingReply({ referenceDate: TODAY, cashCents: 0, cashState: 'confirmed_zero' }))
    const finance = await dashboard(fake)

    expect(fake.financeArgs()).toHaveLength(1)
    expect(fake.lateCash.calls).toContainEqual(['lte', 'effective_date', TODAY])
    expect(finance.cashPosition.reconciledCashBalance).toEqual(balance(0n))
  })

  it.each([
    ['data passada', { referenceDate: '2026-11-15' }, { positionDate: '2026-12-01' }],
    ['fuso diferente do gravado', { referenceDate: '2026-11-15', serverTimezone: 'America/Manaus' }, {}],
    ['fonte legada', { referenceDate: '2026-11-15' }, { source: 'legacy' as const }],
  ])('não faz a leitura pós-corte com %s', async (_label, opening, overrides) => {
    const fake = fakeWith(openingReply(opening))
    const finance = await dashboard(fake, overrides)

    expect(fake.financeArgs().filter((args) => args.p_date_from !== '2026-12-01')).toEqual([])
    expect(fake.lateCash.calls).toEqual([])
    expect(finance.cashPosition.reconciledCashBalance.status).not.toBe('available')
  })

  it('mantém a lacuna quando a leitura pós-corte falha', async () => {
    const fake = fakeWith(openingReply({ referenceDate: '2026-11-15' }), FAILURE)
    const finance = await dashboard(fake)

    expect(finance.cashWindowFlow.status).toBe('available')
    expect(finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'partial',
      knownValue: 250_000n,
      reason: 'cash_cutoff_reconciliation_unproven',
    })
  })

  it('descarta a consulta se a leitura pós-corte vier de outra empresa ou a sessão expirar', async () => {
    const foreign = fakeWith(openingReply({ referenceDate: '2026-11-15' }), overviewWithNet('1', 'company-b'))
    expect(await service(foreign.client).queryDashboard(COMPANY_A, query())).toMatchObject({ ok: false, code: 'unknown' })

    const expired = fakeWith(openingReply({ referenceDate: '2026-11-15' }), EXPIRED)
    expect(await service(expired.client).queryDashboard(COMPANY_A, query())).toMatchObject({
      ok: false,
      code: 'session_expired',
    })
  })

  function sealedOpening() {
    const v4Opening = openingReply({ referenceDate: '2026-11-15', cashCents: 50_000, cashState: 'declared' })
    const openingObj = (v4Opening.data as { opening: Record<string, unknown> }).opening
    const evidence = {
      contractVersion: BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
      companyId: COMPANY_A,
      openingId: 'open-1',
      referenceDate: '2026-11-15',
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone: 'America/Sao_Paulo',
      boundReviewVersion: 'rv-1',
      cutoffEntryCount: 1,
      cutoffInflowsCents: '0',
      cutoffOutflowsCents: '11000',
    }
    openingObj.cashCutoffEvidence = evidence

    const makeProofReply = (overrides: Record<string, unknown> = {}): RpcReply => ({
      data: {
        contractVersion: BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
        singleSnapshot: true,
        companyId: COMPANY_A,
        currentTimezone: 'America/Sao_Paulo',
        serverBusinessDate: TODAY,
        requestedPositionDate: TODAY,
        opening: {
          openingId: 'open-1',
          companyId: COMPANY_A,
          contractVersion: OPENING_CONTRACT_VERSION,
          referenceDate: '2026-11-15',
          cutoffSemantics: 'end_of_day_inclusive',
          serverTimezone: 'America/Sao_Paulo',
          reviewVersion: 'rv-1',
          openingCashBalanceCents: '50000',
          openingCashAmountState: 'declared',
        },
        attestedEvidence: evidence,
        liveCutoffLedger: { entryCount: 1, inflowsCents: '0', outflowsCents: '11000' },
        postCutoffLedger: {
          windowStartDate: '2026-11-16',
          windowEndDate: TODAY,
          entryCount: 1,
          inflowsCents: '0',
          outflowsCents: '50000',
          netCents: '-50000',
        },
        registeredCompanyNetCents: '-61000',
        ...overrides,
      },
      error: null,
    })

    return { v4Opening, makeProofReply }
  }

  function withPosition(overrides: Record<string, unknown> = {}) {
    const { v4Opening, makeProofReply } = sealedOpening()
    const proof = makeProofReply().data as { opening: unknown }
    return fakeClient({
      get_migration_opening_state: v4Opening,
      [POSITION_RPC]: positionReply({
        opening: proof.opening,
        openingBalances: {
          receivable: { amountCents: '0', remainingCents: '0' },
          payable: { amountCents: '0', remainingCents: '0' },
          notLinkedToSettlements: false,
        },
        cash: { proof },
        physicalStock: {
          ...positionStock, knownCostItemCount: 2, unknownCostItemCount: 0,
          coverageStatus: 'complete', knownCostSubtotalCents: '100000',
        },
        ...overrides,
      }),
    })
  }

  it('aceita a fotografia v3 com os seis componentes e zero declarado nos encargos', async () => {
    const result = await service(withPosition().client).queryDashboard(COMPANY_A, query())
    if (!result.ok) throw new Error(result.message)
    expect(result.data.businessPosition.netBusinessPosition).toEqual({ status: 'available', value: 114_500n, isConfirmedZero: false })
  })

  it.each([
    { contractVersion: 'bi04-position-components.v1' },
    { contractVersion: 'bi04-position-components.v2' },
    { contractVersion: 'bi04-position-components.v99' },
    { openingBalances: { notLinkedToSettlements: false } },
    { openingBalances: {
      receivable: { amountCents: '1', remainingCents: '2' },
      payable: { amountCents: '0', remainingCents: '0' },
      notLinkedToSettlements: false,
    } },
    { singleSnapshot: false },
    { cash: null },
    { physicalStock: null },
    { operationalReceivables: null },
    { payables: null },
    { saleCharges: null },
    { refundableReservationDeposits: null },
  ])('recusa fotografia inválida ou componente ausente %o', async (overrides) => {
    const fake = withPosition(overrides)
    const result = await service(fake.client).queryDashboard(COMPANY_A, query())
    if (!result.ok) throw new Error(result.message)
    expect(result.data.businessPosition.netBusinessPosition.value).toBeNull()
    expect(result.data.businessPosition.components.operationalReceivables.status).toBe('unavailable')
  })

  it('abertura v4 com evidência selada usa snapshot único sem chamadas redundantes e respeita D-CAIXA-02', async () => {
    const { v4Opening, makeProofReply } = sealedOpening()

    // 1. Saldo não zero (50_000) + saída compensatória (-50_000) = 0 disponível, mas isConfirmedZero: false!
    const fake = fakeClient()
    fake.rpc.mockImplementation(async (fn: string) => {
      if (fn === 'get_migration_opening_state') return v4Opening
      if (fn === 'query_company_financial_overview') return overviewWithNet('7000')
      if (fn === 'query_opening_cash_position') return makeProofReply()
      return FAILURE
    })
    const report = await service(fake.client).queryDashboard(COMPANY_A, query())
    if (!report.ok) throw new Error(report.message)

    // Sem chamadas redundantes: FIN-01 só para a janela do painel (1x), zero procura recorded_at.
    expect(fake.called().filter((fn) => fn === 'query_opening_cash_position')).toHaveLength(1)
    expect(fake.called().filter((fn) => fn === 'query_company_financial_overview')).toHaveLength(1)
    expect(fake.lateCash.calls).toEqual([])
    expect(report.data.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'available',
      value: 0n,
      isConfirmedZero: false,
    })

    // A fotografia patrimonial reaproveita a mesma prova sem outra chamada de caixa.
    const atomic = fakeClient({
      get_migration_opening_state: v4Opening,
      query_company_financial_overview: overviewWithNet('7000'),
      [POSITION_RPC]: positionReply({
        opening: (makeProofReply().data as { opening: unknown }).opening,
        cash: { proof: makeProofReply().data },
        openingBalances: {
          receivable: { amountCents: '0', remainingCents: '0' },
          payable: { amountCents: '0', remainingCents: '0' },
          notLinkedToSettlements: false,
        },
      }),
    })
    const atomicReport = await service(atomic.client).queryDashboard(COMPANY_A, query())
    if (!atomicReport.ok) throw new Error(atomicReport.message)
    expect(atomic.called()).not.toContain('query_opening_cash_position')
    expect(atomicReport.data.businessPosition.components.cash).toEqual(report.data.finance.cashPosition.reconciledCashBalance)
    expect(atomicReport.data.businessPosition.netBusinessPosition).toMatchObject({
      status: 'partial',
      reason: 'incomplete_position_components',
    })

    // 2. Downgrade/ausência de evidência na resposta mantém partial (nunca promove).
    fake.rpc.mockImplementation(async (fn: string) => {
      if (fn === 'get_migration_opening_state') return v4Opening
      if (fn === 'query_company_financial_overview') return overviewWithNet('7000')
      if (fn === 'query_opening_cash_position') return makeProofReply({ attestedEvidence: null })
      return FAILURE
    })
    const downgraded = await service(fake.client).queryDashboard(COMPANY_A, query())
    if (!downgraded.ok) throw new Error(downgraded.message)
    expect(downgraded.data.finance.cashPosition.reconciledCashBalance).toEqual({
      status: 'partial',
      knownValue: 0n,
      reason: 'cash_cutoff_coverage_unproven',
    })

    // 3. Outra empresa ou sessão expirada na RPC de prova falha fechado.
    fake.rpc.mockImplementation(async (fn: string) => {
      if (fn === 'get_migration_opening_state') return v4Opening
      if (fn === 'query_opening_cash_position') return makeProofReply({ companyId: 'company-b' })
      return FAILURE
    })
    expect(await service(fake.client).queryDashboard(COMPANY_A, query())).toMatchObject({
      ok: false,
      code: 'unknown',
    })

    fake.rpc.mockImplementation(async (fn: string) => {
      if (fn === 'get_migration_opening_state') return v4Opening
      if (fn === 'query_opening_cash_position') return EXPIRED
      return FAILURE
    })
    expect(await service(fake.client).queryDashboard(COMPANY_A, query())).toMatchObject({
      ok: false,
      code: 'session_expired',
    })

    // 4. Abertura v3 sem evidência preserva envelope legado (partial, sem chamar query_opening_cash_position).
    const v3Opening = openingReply({ referenceDate: '2026-11-15' })
    ;(v3Opening.data as Record<string, unknown>).contractVersion = OPENING_LEGACY_CONTRACT_VERSION
    const v3Receipt = (v3Opening.data as { opening: { receipt: Record<string, unknown> } }).opening.receipt
    v3Receipt.contractVersion = OPENING_LEGACY_CONTRACT_VERSION
    const fakeV3 = fakeWith(v3Opening)
    const finV3 = await dashboard(fakeV3)
    expect(fakeV3.called()).not.toContain('query_opening_cash_position')
    expect(finV3.cashPosition.reconciledCashBalance).toEqual(balance(290_000n))
  })

  describe('lucro por mês', () => {
    const RECONCILED = 'query_bi04_reconciled_months'
    const part = (revenue: string, cost: string) => ({
      count: 1, missing: 0, expenseCount: 0, expenses: null, revenue, cost, profit: String(BigInt(revenue) - BigInt(cost)),
    })
    function monthsPayload(over: Record<string, Record<string, unknown>> = {}, companyId = COMPANY_A) {
      const keys: string[] = []
      for (let index = 0; index < 120; index += 1) {
        const total = 2017 * 12 + index
        keys.push(`${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`)
      }
      return {
        data: {
          contractVersion: 'bi04-reconciled-months.v1', singleSnapshot: true, companyId,
          opening: {
            openingId: 'open-1', referenceDate: '2026-11-15', reviewVersion: 'rv-1',
            cutoffSemantics: 'end_of_day_inclusive', serverTimezone: 'America/Sao_Paulo',
          },
          months: keys.map((month) => ({
            month, history: null, operation: null, linked: 0, closed: false, zero: false, attested: false, details: [], ...over[month],
          })),
        },
        error: null,
      } satisfies RpcReply
    }
    const withOpening = openingReply({ referenceDate: '2026-11-15' })
    const fakeWith = (reconciled: RpcReply, opening: RpcReply = withOpening) =>
      fakeClient({ get_migration_opening_state: opening, [RECONCILED]: reconciled })

    it('lê o consolidado uma vez, do mês atual para trás, e devolve do primeiro registro ao atual', async () => {
      const fake = fakeWith(monthsPayload({
        '2026-10': { history: part('90000', '60000') },
        '2026-12': { operation: part('10000', '9000') },
      }))
      const result = await service(fake.client).queryMonthlyProfit!(COMPANY_A)
      expect(result).toMatchObject({ ok: true, data: { status: 'ready' } })
      if (!result.ok || result.data.status !== 'ready') throw new Error('leitura esperada')
      expect(result.data.report.entries.map((e) => e.competenceKey)).toEqual(['2026-10', '2026-11', '2026-12'])
      expect(result.data.report.totals?.realizedProfit).toBe(31_000n)
      const reads = fake.rpc.mock.calls.filter(([fn]) => fn === RECONCILED)
      expect(reads).toEqual([[RECONCILED, { p_company_id: COMPANY_A, p_from_month: '2017-01-01', p_to_month: '2026-12-01' }]])
      expect(fake.called().filter((fn) => WRITE_RPC.test(fn))).toEqual([])
    })

    it('sem abertura confirmada responde assim, sem inventar meses', async () => {
      const fake = fakeWith(FAILURE, NO_OPENING)
      const result = await service(fake.client).queryMonthlyProfit!(COMPANY_A)
      expect(result).toEqual({ ok: true, data: { status: 'no_opening' } })
      expect(fake.called()).toEqual(['get_migration_opening_state'])
    })

    it('falha, sessão expirada, outra empresa e leitura fora da abertura viram erro', async () => {
      expect(await service(fakeWith(FAILURE).client).queryMonthlyProfit!(COMPANY_A)).toMatchObject({ ok: false })
      expect(await service(fakeWith(EXPIRED).client).queryMonthlyProfit!(COMPANY_A)).toMatchObject({ ok: false, code: 'session_expired' })
      expect(await service(fakeWith(monthsPayload({}, 'company-b')).client).queryMonthlyProfit!(COMPANY_A)).toMatchObject({ ok: false })
      // Histórico depois do corte contradiz a abertura.
      const wrong = monthsPayload({ '2026-12': { history: part('1', '1') } })
      expect(await service(fakeWith(wrong).client).queryMonthlyProfit!(COMPANY_A)).toMatchObject({ ok: false, code: 'unknown' })
      expect(await service(fakeWith({ data: { months: [] }, error: null }).client).queryMonthlyProfit!(COMPANY_A)).toMatchObject({ ok: false })
    })

    it('recusa empresa vazia e consulta já cancelada sem ler nada', async () => {
      const fake = fakeWith(monthsPayload())
      expect(await service(fake.client).queryMonthlyProfit!('  ')).toMatchObject({ ok: false, code: 'validation' })
      const request = new AbortController()
      request.abort()
      expect(await service(fake.client).queryMonthlyProfit!(COMPANY_A, request.signal)).toMatchObject({ ok: false, code: 'network' })
      expect(fake.rpc).not.toHaveBeenCalled()
    })
  })
})
