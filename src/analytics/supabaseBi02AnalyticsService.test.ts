import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import {
  bi02CoverageSignature,
  deriveBi02CoverageEvidence,
  type Bi02CoverageMonthInput,
} from './bi02Coverage'
import {
  buildBi02CohortEvidence,
  normalizeBi02SaleFact,
  type RawBi02CohortRow,
  type RawBi02SaleFactRow,
} from './bi02Payloads'
import type { Bi02RankingQuery, Bi02RankingsReport } from './bi02Types'
import { createSupabaseBi02AnalyticsService } from './supabaseBi02AnalyticsService'
import type { ExplicitPeriodClosingState } from './types'

const COMPANY_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_COMPANY_ID = '22222222-2222-4222-8222-222222222222'

function client(rpc: ReturnType<typeof vi.fn>): SupabaseClient {
  return { rpc } as unknown as SupabaseClient
}

function closing(overrides: Partial<ExplicitPeriodClosingState> = {}): ExplicitPeriodClosingState {
  return {
    competenceYear: 2026,
    competenceMonth: 2,
    source: 'operational',
    closingStatus: 'closed',
    declaredCoverage: 'complete',
    closedAt: '2026-03-02T10:00:00.000Z',
    zeroActivityVerified: false,
    closingId: 'closing-1',
    closingSequence: 1,
    validationStatus: 'valid',
    currentEvidenceFingerprint: 'f'.repeat(64),
    ...overrides,
  }
}

function month(key: string, overrides: Partial<Bi02CoverageMonthInput> = {}): Bi02CoverageMonthInput {
  return {
    competenceKey: key,
    intervalStart: `${key}-01`,
    intervalEnd: `${key}-28`,
    fullyInsideWindow: true,
    closing: closing(),
    legacyMonthOnlyRecordCount: 0,
    ...overrides,
  }
}

describe('BI-02 · cobertura por fonte e intervalo', () => {
  it('só fica completa quando todos os intervalos têm fechamento válido', () => {
    const evidence = deriveBi02CoverageEvidence({
      source: 'operational',
      months: [month('2026-02'), month('2026-03', { closing: closing({ competenceMonth: 3, closingId: 'closing-2' }) })],
      truncated: false,
      changedDuringRead: false,
    })
    expect(evidence.declared).toBe('complete')
    expect(evidence.source).toBe('operational')
    expect(evidence.intervals?.map((i) => [i.competenceKey, i.declared, i.basis, i.closingId])).toEqual([
      ['2026-02', 'complete', 'closing_valid', 'closing-1'],
      ['2026-03', 'complete', 'closing_valid', 'closing-2'],
    ])
  })

  it('sem fechamento ou com fechamento invalidado o intervalo é lacuna; misto é parcial; nenhum coberto é ausente', () => {
    const invalidated = closing({ validationStatus: 'invalidated_by_retroactive_change', closingStatus: 'unconfirmed', declaredCoverage: 'missing' })
    const mixed = deriveBi02CoverageEvidence({
      source: 'operational',
      months: [month('2026-02'), month('2026-03', { closing: invalidated }), month('2026-04', { closing: null })],
      truncated: false,
      changedDuringRead: false,
    })
    expect(mixed.declared).toBe('partial')
    expect(mixed.intervals?.map((i) => [i.competenceKey, i.declared, i.basis])).toEqual([
      ['2026-02', 'complete', 'closing_valid'],
      ['2026-03', 'missing', 'closing_invalidated_by_retroactive_change'],
      ['2026-04', 'missing', 'no_closing'],
    ])
    const none = deriveBi02CoverageEvidence({
      source: 'operational',
      months: [month('2026-03', { closing: invalidated }), month('2026-04', { closing: null })],
      truncated: false,
      changedDuringRead: false,
    })
    expect(none.declared).toBe('missing')
    expect(
      deriveBi02CoverageEvidence({ source: 'operational', months: [], truncated: false, changedDuringRead: false }).declared,
    ).toBe('missing')
  })

  it('fechamento sem validação explícita nunca promove o intervalo', () => {
    const evidence = deriveBi02CoverageEvidence({
      source: 'operational',
      months: [month('2026-02', { closing: closing({ validationStatus: undefined }) })],
      truncated: false,
      changedDuringRead: false,
    })
    expect(evidence.declared).toBe('missing')
  })

  it('legado apenas mensal rebaixa o mês cortado pelo recorte, mas não o mês inteiro', () => {
    const evidence = deriveBi02CoverageEvidence({
      source: 'legacy',
      months: [
        month('2026-02', { fullyInsideWindow: false, legacyMonthOnlyRecordCount: 3, closing: closing({ source: 'legacy' }) }),
        month('2026-03', { fullyInsideWindow: true, legacyMonthOnlyRecordCount: 4, closing: closing({ source: 'legacy', closingId: 'closing-2' }) }),
      ],
      truncated: false,
      changedDuringRead: false,
    })
    expect(evidence.intervals?.map((i) => [i.competenceKey, i.declared, i.basis])).toEqual([
      ['2026-02', 'partial', 'legacy_month_only_without_daily_granularity'],
      ['2026-03', 'complete', 'closing_valid'],
    ])
    expect(evidence.declared).toBe('partial')
    // Mês cortado sem registros mensais continua dependendo só do fechamento.
    const noMonthOnly = deriveBi02CoverageEvidence({
      source: 'legacy',
      months: [month('2026-02', { fullyInsideWindow: false, legacyMonthOnlyRecordCount: 0, closing: closing({ source: 'legacy' }) })],
      truncated: false,
      changedDuringRead: false,
    })
    expect(noMonthOnly.declared).toBe('complete')
  })

  it('truncamento e alteração durante a leitura rebaixam intervalos completos e deixam nota', () => {
    const truncated = deriveBi02CoverageEvidence({ source: 'operational', months: [month('2026-02')], truncated: true, changedDuringRead: false })
    expect(truncated.declared).toBe('partial')
    expect(truncated.intervals?.[0]?.basis).toBe('result_truncated')
    expect(truncated.note).toContain('truncada')
    const changed = deriveBi02CoverageEvidence({ source: 'operational', months: [month('2026-02')], truncated: false, changedDuringRead: true })
    expect(changed.declared).toBe('partial')
    expect(changed.intervals?.[0]?.basis).toBe('changed_during_read')
  })

  it('a assinatura muda quando o fechamento, a validação ou a evidência atual mudam', () => {
    const base = bi02CoverageSignature([month('2026-02')])
    expect(bi02CoverageSignature([month('2026-02')])).toBe(base)
    expect(bi02CoverageSignature([month('2026-02', { closing: closing({ validationStatus: 'invalidated_by_retroactive_change' }) })])).not.toBe(base)
    expect(bi02CoverageSignature([month('2026-02', { closing: closing({ currentEvidenceFingerprint: 'a'.repeat(64) }) })])).not.toBe(base)
    expect(bi02CoverageSignature([month('2026-02', { closing: null })])).not.toBe(base)
  })
})

function cohortRow(overrides: Partial<RawBi02CohortRow>): RawBi02CohortRow {
  return {
    kind: 'apt_at_start',
    item_id: 'item-1',
    item_cycle_number: 1,
    event_id: 'event-1',
    date: '2026-01-10',
    state_at_event: 'available',
    note: null,
    sku: 'SKU-1',
    title: 'GPU 1',
    category: 'GPU',
    brand: null,
    model: null,
    condition: 'used',
    ...overrides,
  }
}

describe('BI-02 · evidência de coorte (CA-44) sem imputar o estado inicial', () => {
  const base = { companyId: COMPANY_ID, startDate: '2026-02-01', truncated: false }

  it('prova o início só com histórico anterior ao recorte e sem abertura dentro dele', () => {
    const proven = buildBi02CohortEvidence({ ...base, rows: [cohortRow({})], evidence: { earliest_event_date: '2026-01-05', opening_recorded_in_window: false } })
    expect(proven).toMatchObject({ start: 'proven', entries: 'proven', states: 'proven' })
    expect(proven.events).toEqual([expect.objectContaining({ kind: 'apt_at_start', stateAtEvent: 'available', companyId: COMPANY_ID })])

    const sameDay = buildBi02CohortEvidence({ ...base, rows: [], evidence: { earliest_event_date: '2026-02-01', opening_recorded_in_window: false } })
    expect(sameDay).toMatchObject({ start: 'missing', entries: 'proven' })

    const noLedger = buildBi02CohortEvidence({ ...base, rows: [], evidence: { earliest_event_date: null } })
    expect(noLedger).toMatchObject({ start: 'missing', entries: 'missing', states: 'proven' })

    const opening = buildBi02CohortEvidence({ ...base, rows: [], evidence: { earliest_event_date: '2026-01-05', opening_recorded_in_window: true } })
    expect(opening).toMatchObject({ start: 'missing', entries: 'missing' })

    const truncated = buildBi02CohortEvidence({ ...base, truncated: true, rows: [], evidence: { earliest_event_date: '2026-01-05' } })
    expect(truncated).toMatchObject({ start: 'missing', entries: 'missing', states: 'missing' })
  })

  it('linhas sem evidência de evento ou de estado apto viram ciclo indeterminado, nunca apto', () => {
    const evidence = buildBi02CohortEvidence({
      ...base,
      evidence: { earliest_event_date: '2026-01-05' },
      rows: [
        cohortRow({ kind: 'unresolved', item_id: 'orphan', event_id: null, date: null, state_at_event: null, note: 'no_inventory_events' }),
        cohortRow({ kind: 'became_apt', item_id: 'bad-state', state_at_event: 'in_maintenance' }),
        cohortRow({ kind: 'became_apt', item_id: 'no-event', event_id: null }),
        cohortRow({ kind: 'became_apt', item_id: 'ok', event_id: 'event-ok', date: '2026-02-10', state_at_event: 'reserved' }),
      ],
    })
    expect(evidence.events.map((e) => [e.itemId, e.kind, e.stateAtEvent])).toEqual([['ok', 'became_apt', 'reserved']])
    expect(evidence.unresolvedCycles?.map((c) => [c.itemId, c.note])).toEqual([
      ['orphan', 'no_inventory_events'],
      ['bad-state', 'cohort_row_without_event_evidence'],
      ['no-event', 'cohort_row_without_event_evidence'],
    ])
  })
})

function saleRow(overrides: Partial<RawBi02SaleFactRow> = {}): RawBi02SaleFactRow {
  return {
    sale_id: 'sale-1',
    sale_line_id: 'line-1',
    item_id: 'item-1',
    sku: 'SKU-1',
    title: 'GPU 1',
    category: 'GPU',
    condition: 'used',
    item_cycle_number: 1,
    delivery_date: '2026-02-12',
    competence_year: 2026,
    competence_month: 2,
    sales_channel: 'direct_local',
    origin_acquisition_id: null,
    origin_acquisition_title: null,
    origin_acquisition_competence_date: null,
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
    item_brand: 'Marca',
    item_model: 'Modelo',
    entry_date: '2026-01-10',
    entry_basis: 'cycle_entry',
    cash_received_cents: null,
    ...overrides,
  }
}

describe('BI-02 · fatos de venda', () => {
  it('preserva entrada do ciclo, taxonomia disponível e caixa não comprovado como ausência', () => {
    const fact = normalizeBi02SaleFact(COMPANY_ID, saleRow())
    expect(fact.entry).toEqual({ date: '2026-01-10', precision: 'exact_date', basis: 'cycle_entry' })
    expect(fact.taxonomy).toMatchObject({ category: 'GPU', brand: 'Marca', model: 'Modelo', capacity: null, vram: null, revision: null, alias: null, originalTitle: 'GPU 1' })
    expect(fact.cashReceivedCents).toBeNull()
    expect(fact.unit.profitCents).toBe(50000)
  })

  it('sem data de entrada não imputa precisão nem base; caixa líquido negativo é preservado', () => {
    const fact = normalizeBi02SaleFact(COMPANY_ID, saleRow({ entry_date: null, entry_basis: 'cycle_entry', cash_received_cents: '-2500' }))
    expect(fact.entry).toEqual({ date: null, precision: 'unknown', basis: 'unknown' })
    expect(fact.cashReceivedCents).toBe(-2500)
  })

  it('ciclo posterior sem entrada própria mantém a base da primeira entrada', () => {
    const fact = normalizeBi02SaleFact(COMPANY_ID, saleRow({ item_cycle_number: 2, entry_basis: 'item_first_entry' }))
    expect(fact.entry.basis).toBe('item_first_entry')
  })
})

interface PageSpec {
  readonly rows: readonly unknown[]
  readonly has_more?: boolean
  readonly next_after?: string | null
  readonly evidence?: Record<string, unknown>
  readonly company_id?: string
  readonly section?: string
}

function page(section: string, spec: PageSpec) {
  return {
    company_id: spec.company_id ?? COMPANY_ID,
    section,
    business_date: '2026-03-15',
    timezone: 'America/Sao_Paulo',
    limit: 2,
    row_count: spec.rows.length,
    has_more: spec.has_more ?? false,
    next_after: spec.next_after ?? null,
    evidence: spec.evidence ?? {},
    rows: spec.rows,
  }
}

function coveragePayload(opts: { closing: boolean; legacyMonthOnly?: number } = { closing: true }) {
  return {
    company_id: COMPANY_ID,
    source: 'operational',
    timezone: 'America/Sao_Paulo',
    months: [
      {
        competence_year: 2026,
        competence_month: 2,
        competence_key: '2026-02',
        interval_start: '2026-02-01',
        interval_end: '2026-02-28',
        fully_inside_window: true,
        closing: opts.closing
          ? {
              closing_id: 'closing-1',
              closing_sequence: 1,
              competence_year: 2026,
              competence_month: 2,
              source: 'operational',
              validation_status: 'valid',
              closing_status: 'closed',
              declared_coverage: 'complete',
              closed_at: '2026-03-02T10:00:00.000Z',
              zero_activity_verified: false,
              current_evidence_fingerprint: 'f'.repeat(64),
            }
          : null,
        legacy_month_only_record_count: opts.legacyMonthOnly ?? 0,
      },
    ],
  }
}

type RpcArgs = Record<string, unknown>

function operationalRpc(options: {
  readonly pages?: Readonly<Record<string, readonly PageSpec[]>>
  readonly coverage?: () => unknown
}) {
  const calls: { fn: string; args: RpcArgs }[] = []
  const counters = new Map<string, number>()
  const rpc = vi.fn(async (fn: string, args: RpcArgs) => {
    calls.push({ fn, args })
    if (fn === 'query_bi02_period_coverage') {
      return { data: (options.coverage ?? (() => coveragePayload()))(), error: null }
    }
    const section = String(args.p_section)
    const specs = options.pages?.[section] ?? [{ rows: [] }]
    const index = counters.get(section) ?? 0
    counters.set(section, index + 1)
    const spec = specs[Math.min(index, specs.length - 1)]!
    return { data: page(section, spec), error: null }
  })
  return { rpc, calls }
}

const FEB_QUERY: Bi02RankingQuery = { source: 'operational', startDate: '2026-02-01', endDate: '2026-02-28', groupBy: 'category' }

function ok(result: Awaited<ReturnType<ReturnType<typeof createSupabaseBi02AnalyticsService>['queryRankings']>>): Bi02RankingsReport {
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
  if (!result.data.available) throw new Error('indisponível')
  return result.data
}

describe('BI-02 · adaptador Supabase (unitário)', () => {
  it('a visão conciliada fora de Produto não consulta o banco', async () => {
    const rpc = vi.fn()
    const result = await createSupabaseBi02AnalyticsService(client(rpc)).queryRankings(COMPANY_ID, { ...FEB_QUERY, source: 'reconciled' })
    expect(rpc).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok: true, data: { available: false, status: 'unavailable_pending_mig03' } })
  })

  it('valida empresa, janela e filtros antes de qualquer RPC', async () => {
    const rpc = vi.fn()
    const service = createSupabaseBi02AnalyticsService(client(rpc))
    expect(await service.queryRankings('  ', FEB_QUERY)).toMatchObject({ ok: false, code: 'validation' })
    expect(await service.queryRankings(COMPANY_ID, { ...FEB_QUERY, endDate: '2026-01-01' })).toMatchObject({ ok: false, code: 'validation' })
    expect(await service.queryRankings(COMPANY_ID, { ...FEB_QUERY, startDate: '2020-01-01', endDate: '2026-02-28' })).toMatchObject({
      ok: false,
      code: 'validation',
      message: expect.stringContaining('1830'),
    })
    expect(await service.queryRankings(COMPANY_ID, { ...FEB_QUERY, source: 'legacy', filters: { brand: 'X' } })).toMatchObject({
      ok: false,
      code: 'unsupported_filter_for_source',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('pagina cada coleção pelo cursor do servidor e informa páginas e linhas lidas', async () => {
    const { rpc, calls } = operationalRpc({
      pages: {
        sale_facts: [
          { rows: [saleRow({ sale_line_id: 'line-1' }), saleRow({ sale_line_id: 'line-2', item_id: 'item-2' })], has_more: true, next_after: 'line-2' },
          { rows: [saleRow({ sale_line_id: 'line-3', item_id: 'item-3' })] },
        ],
      },
    })
    const report = ok(await createSupabaseBi02AnalyticsService(client(rpc), { pageSize: 2 }).queryRankings(COMPANY_ID, FEB_QUERY))
    const saleCalls = calls.filter((c) => c.args.p_section === 'sale_facts')
    expect(saleCalls.map((c) => c.args.p_after)).toEqual([null, 'line-2'])
    expect(saleCalls.every((c) => c.args.p_limit === 2 && c.args.p_start_date === '2026-02-01' && c.args.p_end_date === '2026-02-28')).toBe(true)
    expect(report.retrieval?.sections.find((s) => s.section === 'sale_facts')).toEqual({ section: 'sale_facts', pages: 2, rows: 3, pageSize: 2, truncated: false })
    expect(report.retrieval?.truncated).toBe(false)
    expect(report.scopeAccounting.saleFactsConsidered).toBe(3)
    // Sem consulta por item: uma chamada por página e por coleção, mais duas de cobertura.
    expect(calls.filter((c) => c.fn === 'query_bi02_period_coverage')).toHaveLength(2)
    expect(calls.filter((c) => c.fn === 'query_bi02_fact_page')).toHaveLength(2 + 3)
  })

  it('limite de páginas atingido marca truncamento, rebaixa a cobertura e impede total completo', async () => {
    const { rpc } = operationalRpc({
      pages: {
        sale_facts: [
          { rows: [saleRow({ sale_line_id: 'line-1' })], has_more: true, next_after: 'line-1' },
          { rows: [saleRow({ sale_line_id: 'line-2', item_id: 'item-2' })], has_more: true, next_after: 'line-2' },
        ],
      },
    })
    const report = ok(await createSupabaseBi02AnalyticsService(client(rpc), { pageSize: 1, maxPagesPerSection: 2 }).queryRankings(COMPANY_ID, FEB_QUERY))
    expect(report.retrieval?.sections.find((s) => s.section === 'sale_facts')).toMatchObject({ pages: 2, rows: 2, truncated: true })
    expect(report.retrieval?.truncated).toBe(true)
    expect(report.retrieval?.maxRowsPerSection).toBe(2)
    expect(report.coverage).toMatchObject({ declared: 'partial', verified: false, reason: 'partial_period_coverage' })
    const gpu = report.groups.find((g) => g.groupKey === 'category:GPU')!
    expect(gpu.profitability.totalProfitCents.status).toBe('partial')
  })

  it('cursor ausente com mais páginas é tratado como truncamento e não gera laço', async () => {
    const { rpc, calls } = operationalRpc({ pages: { movements: [{ rows: [], has_more: true, next_after: null }] } })
    const report = ok(await createSupabaseBi02AnalyticsService(client(rpc)).queryRankings(COMPANY_ID, FEB_QUERY))
    expect(report.retrieval?.sections.find((s) => s.section === 'movements')?.truncated).toBe(true)
    expect(calls.filter((c) => c.args.p_section === 'movements')).toHaveLength(1)
  })

  it('descarta página de outra empresa ou de outra coleção', async () => {
    const other = operationalRpc({ pages: { sale_facts: [{ rows: [saleRow()], company_id: OTHER_COMPANY_ID }] } })
    const wrongCompany = await createSupabaseBi02AnalyticsService(client(other.rpc)).queryRankings(COMPANY_ID, FEB_QUERY)
    expect(wrongCompany).toMatchObject({ ok: false, code: 'unknown', message: expect.stringContaining('outra empresa') })
    const wrong = operationalRpc({ pages: { sale_facts: [{ rows: [], section: 'adjustments' }] } })
    wrong.rpc.mockImplementation(async (fn: string, args: RpcArgs) =>
      fn === 'query_bi02_period_coverage'
        ? { data: coveragePayload(), error: null }
        : { data: { ...page(String(args.p_section), { rows: [] }), section: 'outra' }, error: null },
    )
    expect(await createSupabaseBi02AnalyticsService(client(wrong.rpc)).queryRankings(COMPANY_ID, FEB_QUERY)).toMatchObject({ ok: false })
    const coverageOther = operationalRpc({ coverage: () => ({ ...coveragePayload(), company_id: OTHER_COMPANY_ID }) })
    expect(await createSupabaseBi02AnalyticsService(client(coverageOther.rpc)).queryRankings(COMPANY_ID, FEB_QUERY)).toMatchObject({ ok: false, message: expect.stringContaining('Cobertura') })
  })

  it('fechamento válido nas duas leituras mantém cobertura completa; mudança entre leituras rebaixa', async () => {
    const stable = operationalRpc({ pages: { sale_facts: [{ rows: [saleRow()] }] } })
    const report = ok(await createSupabaseBi02AnalyticsService(client(stable.rpc)).queryRankings(COMPANY_ID, FEB_QUERY))
    expect(report.coverage).toMatchObject({ declared: 'complete', verified: true, source: 'operational' })
    expect(report.coverage.intervals).toEqual([
      expect.objectContaining({ competenceKey: '2026-02', declared: 'complete', basis: 'closing_valid', closingId: 'closing-1' }),
    ])

    let reads = 0
    const changing = operationalRpc({
      pages: { sale_facts: [{ rows: [saleRow()] }] },
      coverage: () => {
        reads += 1
        const payload = coveragePayload()
        if (reads === 1) return payload
        const invalid = {
          ...payload.months[0]!,
          closing: { ...payload.months[0]!.closing!, validation_status: 'invalidated_by_retroactive_change', closing_status: 'unconfirmed', declared_coverage: 'missing' },
        }
        return { ...payload, months: [invalid] }
      },
    })
    const changed = ok(await createSupabaseBi02AnalyticsService(client(changing.rpc)).queryRankings(COMPANY_ID, FEB_QUERY))
    expect(changed.coverage.declared).toBe('missing')
    expect(changed.coverage.intervals?.[0]).toMatchObject({ basis: 'closing_invalidated_by_retroactive_change' })
  })

  it('ausência de fechamento mantém a lacuna e nenhum total sai completo', async () => {
    const { rpc } = operationalRpc({
      coverage: () => coveragePayload({ closing: false }),
      pages: { sale_facts: [{ rows: [saleRow()] }] },
    })
    const report = ok(await createSupabaseBi02AnalyticsService(client(rpc)).queryRankings(COMPANY_ID, { ...FEB_QUERY, minSample: 1 }))
    expect(report.coverage).toMatchObject({ declared: 'missing', verified: false, reason: 'missing_period_coverage_evidence' })
    expect(report.groups[0]!.profitability.totalProfitCents.status).toBe('partial')
    expect(report.groups[0]!.profitability.marginPercent.status).toBe('unavailable')
  })

  it('a coorte vem dos eventos: início provado, reserva apta, sem fechar a evidência pelo fechamento mensal', async () => {
    const { rpc } = operationalRpc({
      coverage: () => coveragePayload({ closing: false }),
      pages: {
        cohort: [
          {
            rows: [
              cohortRow({ item_id: 'a', event_id: 'ea' }),
              cohortRow({ item_id: 'b', event_id: 'eb', state_at_event: 'reserved' }),
              cohortRow({ kind: 'became_apt', item_id: 'c', event_id: 'ec', date: '2026-02-10' }),
            ],
            evidence: { earliest_event_date: '2026-01-01', opening_recorded_in_window: false },
          },
        ],
        sale_facts: [{ rows: [saleRow({ item_id: 'a', sale_line_id: 'la' }), saleRow({ item_id: 'c', sale_line_id: 'lc' })] }],
      },
    })
    const report = ok(await createSupabaseBi02AnalyticsService(client(rpc)).queryRankings(COMPANY_ID, FEB_QUERY))
    const gpu = report.groups.find((g) => g.groupKey === 'category:GPU')!
    expect(gpu.sellThrough).toMatchObject({ aptAtStart: 2, enteredDuringWindow: 1, cohortSize: 3, soldFromCohort: 2 })
    // Cobertura ausente: a taxa não sai completa, mesmo com a coorte provada pelos eventos.
    expect(gpu.sellThrough.ratePercent.status).toBe('unavailable')
  })

  it('traduz erros do servidor sem expor detalhes e preserva a causa tipada', async () => {
    const forbidden = vi.fn(async () => ({ data: null, error: { code: '42501', message: 'active company membership required for analytics query' } }))
    expect(await createSupabaseBi02AnalyticsService(client(forbidden)).queryRankings(COMPANY_ID, FEB_QUERY)).toMatchObject({ ok: false, code: 'forbidden' })
    const expired = vi.fn(async () => ({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } }))
    expect(await createSupabaseBi02AnalyticsService(client(expired)).queryRankings(COMPANY_ID, FEB_QUERY)).toMatchObject({ ok: false, code: 'session_expired' })
    const invalid = vi.fn(async () => ({ data: null, error: { code: '22023', message: 'limit must be between 1 and 1000' } }))
    expect(await createSupabaseBi02AnalyticsService(client(invalid)).queryRankings(COMPANY_ID, FEB_QUERY)).toMatchObject({ ok: false, code: 'validation' })
  })

  it('o tamanho de página é limitado ao intervalo aceito pelo servidor', async () => {
    const { rpc, calls } = operationalRpc({})
    await createSupabaseBi02AnalyticsService(client(rpc), { pageSize: 50_000 }).queryRankings(COMPANY_ID, FEB_QUERY)
    expect(calls.filter((c) => c.fn === 'query_bi02_fact_page').every((c) => c.args.p_limit === 1000)).toBe(true)
    const small = operationalRpc({})
    await createSupabaseBi02AnalyticsService(client(small.rpc), { pageSize: 0 }).queryRankings(COMPANY_ID, FEB_QUERY)
    expect(small.calls.filter((c) => c.fn === 'query_bi02_fact_page').every((c) => c.args.p_limit === 1)).toBe(true)
  })

  it('fonte legada lê só vendas legadas e deixa os registros mensais como lacuna do recorte parcial', async () => {
    const calls: { fn: string; args: RpcArgs }[] = []
    const rpc = vi.fn(async (fn: string, args: RpcArgs) => {
      calls.push({ fn, args })
      if (fn === 'query_bi02_period_coverage') {
        const payload = coveragePayload({ closing: true, legacyMonthOnly: 1 })
        return { data: { ...payload, source: 'legacy', months: [{ ...payload.months[0]!, fully_inside_window: false, interval_start: '2026-02-10', interval_end: '2026-02-20' }] }, error: null }
      }
      return {
        data: page('legacy_sales', {
          rows: [
            {
              legacy_record_id: 'leg-1',
              batch_id: 'batch-1',
              canonical_origin_key: 'k',
              file_name: 'f.xlsx',
              sheet_name: 'Vendas',
              sheet_index: 0,
              row_number: 2,
              content_sha256: 'c'.repeat(64),
              product_name: 'Placa',
              normalized_product_name: 'placa',
              date_precision: 'month_only',
              business_date: null,
              competence_year: 2026,
              competence_month: 2,
              quantity: 2,
              unit_cost_cents: '80000',
              unit_sale_price_cents: '120000',
              total_cost_cents: '160000',
              total_revenue_cents: '240000',
              unit_cost_zero_confirmed: false,
              unit_sale_price_zero_confirmed: false,
            },
          ],
        }),
        error: null,
      }
    })
    const report = ok(
      await createSupabaseBi02AnalyticsService(client(rpc)).queryRankings(COMPANY_ID, { source: 'legacy', startDate: '2026-02-10', endDate: '2026-02-20', groupBy: 'category' }),
    )
    expect(calls.map((c) => c.fn)).toEqual(['query_bi02_period_coverage', 'query_bi02_fact_page', 'query_bi02_period_coverage'])
    expect(calls.filter((c) => c.fn === 'query_bi02_fact_page').map((c) => c.args.p_section)).toEqual(['legacy_sales'])
    expect(report.coverage).toMatchObject({ declared: 'partial', source: 'legacy' })
    expect(report.coverage.intervals?.[0]).toMatchObject({ basis: 'legacy_month_only_without_daily_granularity' })
    const pending = report.groups.find((g) => g.groupKey === 'pending_classification')!
    expect(pending.volume.grossUnits).toBe(0)
    expect(pending.volume.evidence.eligibility.exclusions).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'legacy_month_not_fully_inside_window', count: 2 })]),
    )
  })
})

describe('BI-02 · ordem da coleta: cobertura inicial antes de qualquer página de fatos', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((r) => {
      resolve = r
    })
    return { promise, resolve }
  }
  const flush = () => new Promise<void>((r) => setTimeout(r, 0))

  async function runBlocked(source: 'operational' | 'legacy') {
    const events: string[] = []
    const gate = deferred<void>()
    let coverageReads = 0
    let factPagesInFlight = 0
    let maxParallelFactPages = 0
    const rpc = vi.fn(async (fn: string, args: RpcArgs) => {
      if (fn === 'query_bi02_period_coverage') {
        coverageReads += 1
        const n = coverageReads
        events.push(`coverage:${n}:start`)
        const payload = coveragePayload()
        const data = { ...payload, source }
        if (n === 1) {
          await gate.promise
          events.push('coverage:1:end')
          return { data, error: null }
        }
        events.push(`coverage:${n}:end`)
        return { data, error: null }
      }
      const section = String(args.p_section)
      events.push(`page:${section}:start`)
      factPagesInFlight += 1
      maxParallelFactPages = Math.max(maxParallelFactPages, factPagesInFlight)
      await flush()
      factPagesInFlight -= 1
      events.push(`page:${section}:end`)
      return { data: page(section, { rows: [] }), error: null }
    })
    const query: Bi02RankingQuery =
      source === 'legacy' ? { ...FEB_QUERY, source: 'legacy' } : FEB_QUERY
    const pending = createSupabaseBi02AnalyticsService(client(rpc)).queryRankings(COMPANY_ID, query)
    await flush()
    await flush()
    // Cobertura inicial bloqueada: nenhuma página de fatos pode ter começado.
    const beforeRelease = [...events]
    expect(rpc.mock.calls.filter(([fn]) => fn === 'query_bi02_fact_page')).toHaveLength(0)
    gate.resolve()
    const result = await pending
    return { beforeRelease, events, result, maxParallelFactPages }
  }

  it('operacional: nenhuma página começa enquanto a cobertura inicial não termina; cobertura final vem depois de todas', async () => {
    const { beforeRelease, events, result, maxParallelFactPages } = await runBlocked('operational')
    expect(beforeRelease).toEqual(['coverage:1:start'])
    expect(result.ok).toBe(true)
    const firstPage = events.findIndex((e) => e.startsWith('page:'))
    expect(events.indexOf('coverage:1:end')).toBeLessThan(firstPage)
    const lastPageEnd = events.map((e) => e.startsWith('page:') && e.endsWith(':end')).lastIndexOf(true)
    expect(events.indexOf('coverage:2:start')).toBeGreaterThan(lastPageEnd)
    // As quatro coleções continuam paralelas depois da cobertura inicial.
    expect(maxParallelFactPages).toBe(4)
  })

  it('legado: nenhuma página começa enquanto a cobertura inicial não termina; cobertura final vem depois da página', async () => {
    const { beforeRelease, events, result } = await runBlocked('legacy')
    expect(beforeRelease).toEqual(['coverage:1:start'])
    expect(result.ok).toBe(true)
    expect(events).toEqual([
      'coverage:1:start',
      'coverage:1:end',
      'page:legacy_sales:start',
      'page:legacy_sales:end',
      'coverage:2:start',
      'coverage:2:end',
    ])
  })

  it.each(['operational', 'legacy'] as const)(
    '%s: cancela páginas em voo e não pede a cobertura final depois de sair',
    async (source) => {
      const controller = new AbortController()
      const gate = deferred<void>()
      const signals: AbortSignal[] = []
      const rpc = vi.fn((fn: string, args: RpcArgs) => ({
        abortSignal: async (signal: AbortSignal) => {
          signals.push(signal)
          if (fn === 'query_bi02_period_coverage') {
            return { data: { ...coveragePayload(), source }, error: null }
          }
          await gate.promise
          return { data: page(String(args.p_section), { rows: [] }), error: null }
        },
      }))
      const pending = createSupabaseBi02AnalyticsService(client(rpc)).queryRankings(
        COMPANY_ID,
        { ...FEB_QUERY, source },
        controller.signal,
      )
      await vi.waitFor(() => expect(signals).toHaveLength(source === 'legacy' ? 2 : 5))
      controller.abort()
      gate.resolve()

      expect(await pending).toMatchObject({ ok: false, message: 'Consulta de rankings cancelada.' })
      expect(signals.every((signal) => signal === controller.signal && signal.aborted)).toBe(true)
      expect(rpc.mock.calls.filter(([fn]) => fn === 'query_bi02_period_coverage')).toHaveLength(1)
    },
  )
})
