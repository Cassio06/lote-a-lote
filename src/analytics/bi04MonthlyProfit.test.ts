import { describe, expect, it } from 'vitest'
import { FIXTURE_COMPANY_ID, openingState } from '../components/dashboard/dashboardFixtures'
import { buildHomeProfit, buildMonthlyProfit, monthlyProfitMonths, monthlyProfitWindow, withMonthlyProfit } from './bi04MonthlyProfit'
import type { LiveMonth, LiveMonths, MonthPart } from './bi04ReconciledMonths'
import type { Bi04CompetenceMonthView, Bi04ResultSection } from './bi04Types'
import type { CompetenceMonthKey } from './types'

// Abertura sintética confirmada em 15/04/2026; hoje é 12/07/2026.
const persisted = openingState().persisted!
const TODAY = '2026-07-12'
const KEYS = monthlyProfitMonths(TODAY)

const part = (revenue: bigint, cost: bigint | null, over: Partial<MonthPart> = {}): MonthPart => ({
  count: 1, missing: cost === null ? 1 : 0, expenseCount: 0, expenses: null,
  revenue, cost, profit: cost === null ? null : revenue - cost, ...over,
})
const empty = (month: string): LiveMonth => ({
  month, history: null, operation: null, closed: false, zero: false, attested: false, linked: 0, conflicts: [], events: [],
})

function live(over: Record<string, Partial<LiveMonth>> = {}, opening = persisted, keys = KEYS): LiveMonths {
  return {
    companyId: FIXTURE_COMPANY_ID,
    opening: {
      openingId: opening.openingId, referenceDate: opening.referenceDate, reviewVersion: opening.reviewVersion,
      serverTimezone: opening.serverTimezone, cutoffSemantics: opening.cutoffSemantics,
    },
    months: keys.map((key) => ({ ...empty(key), ...over[key] })),
  }
}

function build(over: Record<string, Partial<LiveMonth>>, extra: Partial<Parameters<typeof buildMonthlyProfit>[0]> = {}) {
  const read = buildMonthlyProfit({
    companyId: FIXTURE_COMPANY_ID, businessDate: TODAY, persisted, liveMonths: live(over), ...extra,
  })
  if (read.status !== 'ready') throw new Error(`esperava leitura pronta, veio ${read.status}`)
  return read.report
}

describe('Lucro por mês · domínio', () => {
  it('lê 120 meses terminando no mês atual', () => {
    expect(monthlyProfitWindow(TODAY)).toEqual({ fromMonth: '2016-08', toMonth: '2026-07' })
    expect(KEYS).toHaveLength(120)
  })

  it('só histórico: começa no primeiro mês com venda e vai até o mês atual', () => {
    const report = build({
      '2026-02': { history: part(100_000n, 60_000n), closed: true },
      '2026-03': { history: part(50_000n, 20_000n), closed: true },
    })
    expect(report.entries.map((e) => e.competenceKey)).toEqual(['2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07'])
    expect(report.entries[0]).toMatchObject({ kind: 'recorded', realizedProfit: { status: 'available', value: 40_000n } })
    expect(report.entries[2]).toMatchObject({ kind: 'empty', mixedSources: true })
    expect(report.entries[5]).toMatchObject({ kind: 'empty', inProgress: true })
    expect(report.totals).toMatchObject({ monthCount: 2, netRevenue: 150_000n, recognizedCost: 80_000n, realizedProfit: 70_000n })
  })

  it('só o app: o primeiro mês é o da primeira venda', () => {
    const report = build({ '2026-06': { operation: part(80_000n, 50_000n) }, '2026-07': { operation: part(20_000n, 5_000n) } })
    expect(report.entries.map((e) => e.competenceKey)).toEqual(['2026-06', '2026-07'])
    expect(report.entries[1]).toMatchObject({ inProgress: true, realizedProfit: { value: 15_000n } })
    expect(report.totals?.realizedProfit).toBe(45_000n)
  })

  it('mês de transição soma a planilha e o app uma vez', () => {
    const report = build({
      '2026-04': { history: part(50_000n, 30_000n), operation: part(100_000n, 70_000n), linked: 1 },
    })
    const april = report.entries[0]!
    expect(april).toMatchObject({ mixedSources: true, kind: 'recorded', realizedProfit: { status: 'available', value: 50_000n } })
    expect(april.netRevenue).toEqual({ status: 'available', value: 150_000n })
  })

  it('mês vazio no meio fica como sem registro e fora do total, nunca como zero', () => {
    const report = build({
      '2026-02': { history: part(10_000n, 4_000n) },
      '2026-05': { operation: part(30_000n, 10_000n) },
    })
    const march = report.entries.find((e) => e.competenceKey === '2026-03')!
    expect(march.kind).toBe('empty')
    expect(march.confirmedZero).toBe(false)
    expect(report.totals).toMatchObject({ monthCount: 2, realizedProfit: 26_000n })
  })

  it('zero atestado é diferente de vazio', () => {
    const report = build({
      '2026-02': { history: part(10_000n, 4_000n) },
      '2026-03': { zero: true, closed: true },
      '2026-05': { operation: part(30_000n, 10_000n) },
    })
    const march = report.entries.find((e) => e.competenceKey === '2026-03')!
    expect(march).toMatchObject({ kind: 'recorded', confirmedZero: true, realizedProfit: { status: 'available', value: 0n } })
  })

  it('prejuízo continua negativo e entra no total', () => {
    const report = build({
      '2026-02': { history: part(10_000n, 25_000n) },
      '2026-03': { history: part(40_000n, 10_000n) },
    })
    expect(report.entries[0]!.realizedProfit).toEqual({ status: 'available', value: -15_000n })
    expect(report.totals?.realizedProfit).toBe(15_000n)
  })

  it('custo faltando deixa o mês parcial e avisa no total', () => {
    const report = build({
      '2026-02': { history: { ...part(10_000n, 4_000n), count: 2, missing: 1, revenue: 30_000n, cost: 4_000n, profit: 6_000n } },
      '2026-03': { history: part(5_000n, null) },
    })
    expect(report.entries[0]).toMatchObject({ missingCostCount: 1, realizedProfit: { status: 'partial', knownValue: 6_000n } })
    expect(report.entries[1]).toMatchObject({ kind: 'recorded', realizedProfit: { status: 'unavailable', reason: 'cost_unknown' } })
    expect(report.totals).toMatchObject({ partialCount: 2, realizedProfit: 6_000n })
  })

  it('conflito bloqueia o mês: sem valor e fora do total', () => {
    const report = build({
      '2026-02': { history: part(10_000n, 4_000n) },
      '2026-03': { history: part(70_000n, 10_000n), conflicts: ['Venda x em março com divergência.'] },
    })
    expect(report.entries[1]).toMatchObject({ kind: 'blocked', realizedProfit: { status: 'unavailable' }, conflicts: ['Venda x em março com divergência.'] })
    expect(report.totals).toMatchObject({ monthCount: 1, blockedCount: 1, realizedProfit: 6_000n })
  })

  it('mês só com conflito já conta como primeiro registro', () => {
    const report = build({ '2026-01': { conflicts: ['Venda y no histórico após o corte.'] } })
    expect(report.entries[0]).toMatchObject({ competenceKey: '2026-01', kind: 'blocked' })
  })

  it('mais de 12 meses ficam todos na sequência', () => {
    const over: Record<string, Partial<LiveMonth>> = {}
    for (const key of KEYS.filter((k) => k >= '2025-01' && k <= '2026-03')) over[key] = { history: part(10_000n, 6_000n) }
    const report = build(over)
    expect(report.entries).toHaveLength(19)
    expect(report.entries[0]!.competenceKey).toBe('2025-01')
    expect(report.totals).toMatchObject({ monthCount: 15, realizedProfit: 60_000n })
  })

  it('sem nenhuma venda: sem meses e sem total', () => {
    const report = build({})
    expect(report.entries).toEqual([])
    expect(report.totals).toBeNull()
  })

  it('sem abertura confirmada não calcula nada', () => {
    expect(buildMonthlyProfit({ companyId: FIXTURE_COMPANY_ID, businessDate: TODAY, persisted: null, liveMonths: null }))
      .toEqual({ status: 'no_opening' })
  })

  it('leitura de outra abertura, de outra empresa ou com meses faltando não é aceita', () => {
    const base = { companyId: FIXTURE_COMPANY_ID, businessDate: TODAY, persisted }
    const ok = live()
    expect(buildMonthlyProfit({ ...base, liveMonths: { ...ok, opening: { ...ok.opening, reviewVersion: 'outra' } } })).toEqual({ status: 'unverified' })
    expect(buildMonthlyProfit({ ...base, liveMonths: { ...ok, companyId: 'outra-empresa' } })).toEqual({ status: 'unverified' })
    expect(buildMonthlyProfit({ ...base, liveMonths: { ...ok, months: ok.months.slice(1) } })).toEqual({ status: 'unverified' })
    expect(buildMonthlyProfit({ ...base, liveMonths: null })).toEqual({ status: 'unverified' })
    // histórico depois do corte contradiz a abertura
    expect(buildMonthlyProfit({ ...base, liveMonths: live({ '2026-06': { history: part(1n, 1n) } }) })).toEqual({ status: 'unverified' })
  })
})

describe('Lucro por mês · topo do Início', () => {
  const view = (key: CompetenceMonthKey): Bi04CompetenceMonthView => ({
    competenceKey: key, competenceYear: 2026, competenceMonth: Number(key.slice(5)), source: 'operational',
    closingStatus: 'open_partial', coverageStatus: 'partial_period', closingEvidence: null, recordEligible: false,
    soldUnitCount: 3, netRevenue: { status: 'available', value: 1n }, recognizedCost: { status: 'available', value: 1n },
    realizedProfit: { status: 'available', value: 999n }, marginPercent: { status: 'available', value: 1 },
    roiPercent: { status: 'available', value: 1 }, hasNegativeRealizedResult: false,
    recordedGeneralExpensesReferenceCents: 0n,
    resultAfterGeneralExpenses: { status: 'unavailable', value: null, reason: 'general_expenses_coverage_unattested' },
    originRefCount: 0,
  })
  const result = (focus: CompetenceMonthKey): Bi04ResultSection => ({
    status: 'available', unavailableReason: null, source: 'operational', temporalAxis: 'competence_period',
    filterScope: {} as Bi04ResultSection['filterScope'], focusMonth: view(focus), periodSummary: null,
    recordSummary: null, sliceAttributionGaps: null, series: [view(focus)], drillDown: {} as Bi04ResultSection['drillDown'],
  })

  it('troca o mês em foco pelo valor da barra, com receita, margem e retorno', () => {
    const report = build({
      '2026-06': { operation: part(80_000n, 50_000n), closed: true },
      '2026-07': { operation: part(20_000n, 5_000n) },
    })
    const swapped = withMonthlyProfit(result('2026-07'), report)
    const july = swapped.focusMonth!
    expect(july.realizedProfit).toMatchObject({ status: 'partial', knownValue: 15_000n, reason: 'partial_period_coverage' })
    expect(july.netRevenue).toEqual({ status: 'available', value: 20_000n })
    expect(july.marginPercent).toEqual({ status: 'available', value: 75 })
    expect(july.roiPercent).toEqual({ status: 'available', value: 300 })
    expect(july.closingStatus).toBe('open_partial')
    expect(swapped.series.map((m) => m.competenceKey)).toEqual(['2026-06', '2026-07'])
    expect(swapped.series[0]).toMatchObject({ closingStatus: 'closed', coverageStatus: 'complete' })
  })

  it('mês bloqueado aparece como indisponível, sem zero', () => {
    const report = build({ '2026-07': { operation: part(20_000n, 5_000n), conflicts: ['x'] } })
    const july = withMonthlyProfit(result('2026-07'), report).focusMonth!
    expect(july.realizedProfit).toMatchObject({ status: 'unavailable', reason: 'reconciled_pending_mig03' })
    expect(july.marginPercent.status).toBe('unavailable')
  })

  it('devolve o resultado como veio quando o mês não está no consolidado', () => {
    const report = build({ '2026-07': { operation: part(20_000n, 5_000n) } })
    const original = result('2026-03')
    expect(withMonthlyProfit(original, report)).toBe(original)
  })
})

describe('Lucro do Início por lote', () => {
  const lots = { companyId: FIXTURE_COMPANY_ID, businessDate: TODAY, entries: [], excludedCount: 0,
    months: KEYS.slice(-4).map((competenceKey, i) => ({ competenceKey, profitCents: 20n, partial: i === 3 })) }
  it('mantém planilha, soma só o histórico ao lote no corte e ignora resultado por peça depois', () => {
    const monthly = build({
      '2026-03': { history: part(40n, 10n) },
      '2026-04': { history: part(50n, 10n), operation: part(100n, 10n) },
      '2026-05': { operation: part(30n, null) },
    })
    expect(buildHomeProfit(monthly, lots)).toMatchObject([
      { source: 'history', profit: { value: 30n } },
      { source: 'mixed', profit: { value: 60n } },
      { source: 'lots', profit: { value: 20n } },
      { kind: 'recorded', profit: { value: 20n } },
      { inProgress: true, profit: { status: 'partial', knownValue: 20n } },
    ])
    expect(buildHomeProfit(monthly, null)).toBeNull()
    expect(buildHomeProfit(null, lots)?.[0]).toMatchObject({ source: 'lots', profit: { value: 20n } })
  })
  it('sinaliza possível repetição de R$ 50 no corte só quando o lucro dos lotes é diferente de zero', () => {
    const businessDate = '2026-12-17'
    const opening = { ...persisted, referenceDate: '2026-12-12' }
    // Venda vinculada de 05/12 mantida na planilha. A leitura só informa o par e os totais mensais.
    const liveMonths = live({ '2026-12': { history: part(15000n, 10000n), linked: 1 } },
      opening, monthlyProfitMonths(businessDate))
    const monthly = build({}, { persisted: opening, businessDate, liveMonths })
    const atCutoff = (profitCents: bigint) => buildHomeProfit(monthly, {
      ...lots, businessDate, months: [{ competenceKey: '2026-12', profitCents, partial: false }],
    })?.[0]
    expect(atCutoff(5000n)).toMatchObject({
      source: 'mixed', profit: { status: 'partial', knownValue: 10000n },
      notes: ['1 venda está na planilha e no app. O valor pode estar repetido.'],
    })
    expect(atCutoff(-1000n)?.profit).toMatchObject({ status: 'partial', knownValue: 4000n })
    expect(atCutoff(0n)).toMatchObject({ profit: { status: 'available', value: 5000n }, notes: [] })
  })

  it('preserva bloqueio e diferencia custo desconhecido de parcial', () => {
    const monthly = build({
      '2026-02': { history: part(40n, null) },
      '2026-03': { history: part(40n, 10n, { count: 2, missing: 1 }) },
      '2026-04': { history: part(50n, null) },
      '2026-05': { conflicts: ['Conflito'] },
    })
    expect(buildHomeProfit(monthly, lots)?.slice(0, 4)).toMatchObject([
      { profit: { status: 'unavailable', reason: 'cost_unknown' } },
      { profit: { status: 'partial', knownValue: 30n } },
      { profit: { status: 'partial', knownValue: 20n } },
      { kind: 'blocked', profit: { status: 'unavailable' } },
    ])
  })
})
