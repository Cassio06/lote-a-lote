import { describe, expect, it } from 'vitest'
import { describeMoney, describePercent, formatBrlCompact, formatPercent, monthLabel, monthLabelLong, monthTags } from './analyticsModel'

describe('modelo de apresentação da BI-01', () => {
  it('formata competência e percentuais em português', () => {
    expect(monthLabel('2026-03')).toBe('mar/2026')
    expect(monthLabelLong('2026-12')).toBe('dezembro de 2026')
    expect(formatPercent(37.38)).toBe('37,38%')
    expect(formatPercent(59.7)).toBe('59,7%')
    expect(formatBrlCompact(640000n)).toBe('R$ 6,4 mil')
  })

  it('mantém disponível, parcial e indisponível como estados distintos', () => {
    expect(describeMoney({ status: 'available', value: 0n })).toMatchObject({ tone: 'zero', text: 'R$\u00A00,00' })
    expect(describeMoney({ status: 'available', value: -47000n })).toMatchObject({ tone: 'negative', text: '-R$\u00A0470,00' })
    const partial = describeMoney({ status: 'partial', knownValue: 11000n, knownRecordCount: 2, unavailableRecordCount: 1, reason: 'incomplete_cost_coverage' })
    expect(partial.tone).toBe('partial')
    expect(partial.note).toContain('2 de 3 registros')
    const missing = describeMoney({ status: 'unavailable', value: null, reason: 'no_data' })
    expect(missing).toMatchObject({ tone: 'unavailable', text: 'Sem dados' })
    expect(missing.text).not.toContain('R$')
    expect(describePercent({ status: 'unavailable', value: null, reason: 'zero_confirmed_cost_denominator' }).text).toBe('Custo zero confirmado')
  })

  it('nunca chama de fechado um mês sem registro, e só marca o mês legado quando falta o dia', () => {
    const base = { hasNegativeResult: false, monthOnly: false }
    const empty = monthTags({ ...base, closingStatus: 'unconfirmed', coverageStatus: 'no_data' })
    expect(empty.map((tag) => tag.id)).toEqual(['no_data'])
    const pending = monthTags({ ...base, closingStatus: 'unconfirmed', coverageStatus: 'unverified_coverage' })
    expect(pending.map((tag) => tag.id)).toEqual(['unconfirmed', 'unverified_coverage'])
    const legacy = monthTags({ hasNegativeResult: true, monthOnly: true, closingStatus: 'closed', coverageStatus: 'complete' })
    expect(legacy.map((tag) => tag.id)).toEqual(['closed', 'loss', 'month_only'])
  })
})
