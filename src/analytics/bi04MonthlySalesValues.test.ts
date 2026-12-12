import { describe, expect, it } from 'vitest'
import type { PersistedOpeningState } from '../migration/openingTypes'
import type { CompetenceMonthKey } from './types'
import {
  BI04_MONTHLY_SALES_BLOCK_REASONS,
  evaluateBi04MonthlySalesValues,
  parseOpeningMonthlySalesValues,
  resolveBi04MonthlySalesValuesRequest,
  type Bi04MonthlySalesValuesInput,
} from './bi04MonthlySalesValues'

const COMPANY = 'company-a'
const OPENING = 'opening-1'
const REFERENCE = '2026-11-15'
const VERSION = 'rv-1'

const candidate = (competenceKey: string, net = '174000', cost = '112000', profit = '62000') => ({
  competenceKey,
  status: 'candidate',
  netRevenueCents: net,
  recognizedCostCents: cost,
  salesProfitCents: profit,
})

function ready(months: readonly unknown[], over: Record<string, unknown> = {}) {
  return {
    companyId: COMPANY,
    status: 'ready',
    openingId: OPENING,
    referenceDate: REFERENCE,
    boundReviewVersion: VERSION,
    months,
    ...over,
  }
}

const persisted = {
  openingId: OPENING,
  referenceDate: REFERENCE,
  reviewVersion: VERSION,
} as unknown as PersistedOpeningState

function evaluate(
  raw: unknown,
  request: { fromMonth: CompetenceMonthKey; toMonth: CompetenceMonthKey } = { fromMonth: '2026-07', toMonth: '2026-10' },
  companyId = COMPANY,
) {
  const parsed = parseOpeningMonthlySalesValues(raw)
  if (!parsed) throw new Error('resposta inválida no teste')
  const input: Bi04MonthlySalesValuesInput = { ...request, evidence: { status: 'loaded', data: parsed } }
  return evaluateBi04MonthlySalesValues({ companyId, persistedOpening: persisted, input })
}

describe('BI-04 · apuração mensal de vendas · leitura estrita', () => {
  it('lê candidato, sem dados e bloqueado com valores exatos e sinal', () => {
    const parsed = parseOpeningMonthlySalesValues(
      ready([
        candidate('2026-07'),
        { competenceKey: '2026-08', status: 'no_data' },
        { competenceKey: '2026-09', status: 'blocked', reason: 'overlap_unresolved' },
        candidate('2026-10', '1000', '5000', '-4000'),
      ]),
    )
    expect(parsed).toMatchObject({ status: 'ready', companyId: COMPANY, openingId: OPENING, referenceDate: REFERENCE })
    if (parsed?.status !== 'ready') throw new Error('esperado ready')
    expect(parsed.months[0]).toEqual({
      competenceKey: '2026-07', status: 'candidate', netRevenueCents: 174000n, recognizedCostCents: 112000n, salesProfitCents: 62000n,
    })
    expect(parsed.months[3]).toMatchObject({ salesProfitCents: -4000n })
  })

  it('mantém os centavos exatos acima de 2^53', () => {
    const parsed = parseOpeningMonthlySalesValues(
      ready([candidate('2026-07', '18000100000000000', '4', '18000099999999996')]),
    )
    expect(parsed).not.toBeNull()
    if (parsed?.status !== 'ready' || parsed.months[0]?.status !== 'candidate') throw new Error('esperado candidato')
    expect(parsed.months[0].netRevenueCents).toBe(18000100000000000n)
    expect(parsed.months[0].salesProfitCents).toBe(18000099999999996n)
  })

  it('aceita o envelope sem prova só com a empresa', () => {
    expect(parseOpeningMonthlySalesValues({ companyId: COMPANY, status: 'proof_unverified' })).toEqual({
      status: 'proof_unverified', companyId: COMPANY,
    })
  })

  it.each<[string, unknown]>([
    ['sem corpo', null],
    ['lista', []],
    ['status desconhecido', { companyId: COMPANY, status: 'verified' }],
    ['sem empresa', { status: 'proof_unverified' }],
    ['prova não verificada com meses', { companyId: COMPANY, status: 'proof_unverified', months: [] }],
    ['sem abertura', ready([], { openingId: undefined })],
    ['data de corte inválida', ready([], { referenceDate: '2026-02-30' })],
    ['sem versão da revisão', ready([], { boundReviewVersion: ' ' })],
    ['meses fora de lista', ready('2026-07' as unknown as unknown[])],
    ['mais de 120 meses', ready(Array.from({ length: 121 }, (_, index) => ({ competenceKey: `${2010 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`, status: 'no_data' })))],
    ['mês inválido', ready([{ competenceKey: '2026-13', status: 'no_data' }])],
    ['mês repetido', ready([candidate('2026-07'), candidate('2026-07')])],
    ['meses fora de ordem', ready([candidate('2026-08'), candidate('2026-07')])],
    ['status de mês desconhecido', ready([{ competenceKey: '2026-07', status: 'ok' }])],
    ['valor como número', ready([{ ...candidate('2026-07'), netRevenueCents: 174000 }])],
    ['valor com decimal', ready([{ ...candidate('2026-07'), netRevenueCents: '1740.00' }])],
    ['valor com zero à esquerda', ready([{ ...candidate('2026-07'), recognizedCostCents: '0112000' }])],
    ['menos zero', ready([candidate('2026-07', '0', '0', '-0')])],
    ['valor ausente', ready([{ competenceKey: '2026-07', status: 'candidate', netRevenueCents: '1', recognizedCostCents: '0' }])],
    ['lucro diferente de receita menos custo', ready([candidate('2026-07', '174000', '112000', '62001')])],
    ['candidato com motivo', ready([{ ...candidate('2026-07'), reason: 'overlap_unresolved' }])],
    ['sem dados com valor', ready([{ competenceKey: '2026-07', status: 'no_data', netRevenueCents: '0' }])],
    ['sem dados com motivo', ready([{ competenceKey: '2026-07', status: 'no_data', reason: 'overlap_unresolved' }])],
    ['bloqueado com valor', ready([{ competenceKey: '2026-07', status: 'blocked', reason: 'overlap_unresolved', salesProfitCents: '1' }])],
    ['bloqueado sem motivo', ready([{ competenceKey: '2026-07', status: 'blocked' }])],
    ['bloqueado com motivo desconhecido', ready([{ competenceKey: '2026-07', status: 'blocked', reason: 'whatever' }])],
  ])('rejeita resposta malformada (%s)', (_label, raw) => {
    expect(parseOpeningMonthlySalesValues(raw)).toBeNull()
  })

  it.each(BI04_MONTHLY_SALES_BLOCK_REASONS)('aceita o motivo de bloqueio %s', (reason) => {
    expect(parseOpeningMonthlySalesValues(ready([{ competenceKey: '2026-07', status: 'blocked', reason }]))).not.toBeNull()
  })

  it('aceita até 120 meses e a lista vazia', () => {
    expect(parseOpeningMonthlySalesValues(ready([]))).not.toBeNull()
    const months = Array.from({ length: 120 }, (_, index) => ({
      competenceKey: `${2010 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`, status: 'no_data',
    }))
    expect(parseOpeningMonthlySalesValues(ready(months))).not.toBeNull()
  })
})

describe('BI-04 · apuração mensal de vendas · escopo contra a abertura confirmada', () => {
  const months = [candidate('2026-07'), { competenceKey: '2026-08', status: 'no_data' }, { competenceKey: '2026-09', status: 'blocked', reason: 'linked_values_pending' }]

  it('pronto: conta os meses por estado, sem somar nada e sem liberar mês', () => {
    const values = evaluate(ready(months))
    expect(values).toMatchObject({
      status: 'ready',
      scope: 'pre_cutoff_sales_only',
      releasesMonths: false,
      affectsTotals: false,
      referenceDate: REFERENCE,
      candidateMonthCount: 1,
      noDataMonthCount: 1,
      blockedMonthCount: 1,
      unreadableReason: null,
    })
    expect(values.months).toHaveLength(3)
    expect(Object.keys(values)).not.toContain('periodTotals')
  })

  it('prova não verificada não traz mês nem valor', () => {
    const values = evaluate({ companyId: COMPANY, status: 'proof_unverified' })
    expect(values).toMatchObject({ status: 'proof_unverified', months: [], candidateMonthCount: 0 })
  })

  it.each<[string, Record<string, unknown>]>([
    ['empresa alheia', { companyId: 'company-b' }],
    ['abertura alheia', { openingId: 'opening-9' }],
    ['corte alheio', { referenceDate: '2026-11-16' }],
    ['revisão alheia', { boundReviewVersion: 'rv-2' }],
  ])('resposta com %s degrada como escopo divergente, sem valor', (_label, over) => {
    const values = evaluate(ready(months, over))
    expect(values).toMatchObject({ status: 'read_unavailable', unreadableReason: 'scope_mismatch', months: [] })
  })

  it('proof_unverified de outra empresa também degrada', () => {
    expect(evaluate({ companyId: 'company-b', status: 'proof_unverified' })).toMatchObject({
      status: 'read_unavailable', unreadableReason: 'scope_mismatch',
    })
  })

  it.each<[string, readonly unknown[]]>([
    ['mês antes do pedido', [candidate('2026-06')]],
    ['mês depois do pedido', [candidate('2026-11')]],
    ['mês do corte, atravessado', [candidate('2026-11')]],
  ])('%s degrada como incoerente, sem valor', (_label, items) => {
    const values = evaluate(ready(items), { fromMonth: '2026-07', toMonth: '2026-12' })
    expect(values).toMatchObject({ status: 'read_unavailable', unreadableReason: 'inconsistent_response', months: [] })
  })

  it('mês de calendário do corte só vale quando o corte é o último dia do mês', () => {
    const raw = ready([candidate('2026-11')], { referenceDate: '2026-11-30' })
    const input: { fromMonth: CompetenceMonthKey; toMonth: CompetenceMonthKey } = { fromMonth: '2026-07', toMonth: '2026-11' }
    const parsed = parseOpeningMonthlySalesValues(raw)!
    const endOfMonth = evaluateBi04MonthlySalesValues({
      companyId: COMPANY,
      persistedOpening: { ...persisted, referenceDate: '2026-11-30' } as PersistedOpeningState,
      input: { ...input, evidence: { status: 'loaded', data: parsed } },
    })
    expect(endOfMonth.status).toBe('ready')
    expect(evaluate(ready([candidate('2026-11')]), input).status).toBe('read_unavailable')
  })

  it('fonte indisponível degrada com o motivo', () => {
    const values = evaluateBi04MonthlySalesValues({
      companyId: COMPANY,
      persistedOpening: persisted,
      input: { fromMonth: '2026-07', toMonth: '2026-10', evidence: { status: 'unavailable', reason: 'permission_denied' } },
    })
    expect(values).toMatchObject({ status: 'read_unavailable', unreadableReason: 'permission_denied', months: [] })
  })
})

describe('BI-04 · apuração mensal de vendas · recorte pedido', () => {
  const period = { startMonth: '2026-08', endMonth: '2026-12' } as const

  it('limita o fim ao último mês inteiro anterior ao corte', () => {
    expect(resolveBi04MonthlySalesValuesRequest(period, '2026-11-15')).toEqual({ fromMonth: '2026-08', toMonth: '2026-10' })
  })

  it('inclui o mês do corte quando o corte é o último dia do mês', () => {
    expect(resolveBi04MonthlySalesValuesRequest(period, '2026-11-30')).toEqual({ fromMonth: '2026-08', toMonth: '2026-11' })
  })

  it('respeita um período que termina antes do corte', () => {
    expect(resolveBi04MonthlySalesValuesRequest({ startMonth: '2026-03', endMonth: '2026-05' }, '2026-11-15')).toEqual({
      fromMonth: '2026-03', toMonth: '2026-05',
    })
  })

  it('não pede nada quando o período começa no mês do corte ou depois', () => {
    expect(resolveBi04MonthlySalesValuesRequest({ startMonth: '2026-11', endMonth: '2026-12' }, '2026-11-15')).toBeNull()
    expect(resolveBi04MonthlySalesValuesRequest({ startMonth: '2026-12', endMonth: '2026-12' }, '2026-11-30')).toBeNull()
  })

  it('pede no máximo 120 meses, os mais recentes, e atravessa a virada do ano', () => {
    const request = resolveBi04MonthlySalesValuesRequest({ startMonth: '2000-01', endMonth: '2026-12' }, '2026-11-15')
    expect(request).toEqual({ fromMonth: '2016-11', toMonth: '2026-10' })
    expect(resolveBi04MonthlySalesValuesRequest({ startMonth: '2025-11', endMonth: '2026-12' }, '2026-02-10')).toEqual({
      fromMonth: '2025-11', toMonth: '2026-01',
    })
  })
})
