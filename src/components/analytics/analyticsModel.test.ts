import { describe, expect, it } from 'vitest'
import {
  describeInvalidationReason,
  describeMoney,
  describePercent,
  describeResultAfterGeneralExpenses,
  formatBrlCompact,
  formatPercent,
  monthLabel,
  monthLabelLong,
  monthTags,
  shortFingerprint,
} from './analyticsModel'

describe('modelo de apresentação da BI-01', () => {
  it('formato mês de referência e percentuais em português', () => {
    expect(monthLabel('2026-03')).toBe('mar/2026')
    expect(monthLabelLong('2026-12')).toBe('dezembro de 2026')
    expect(formatPercent(37.38)).toBe('37,38%')
    expect(formatPercent(59.7)).toBe('59,7%')
    expect(formatBrlCompact(640000n)).toBe('R$ 6,4 mil')
    expect(shortFingerprint('a'.repeat(64))).toBe('aaaaaaaaaaaa…')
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

  it('nunca chama de fechado um mês sem registro, só marca o legado sem dia e destaca fechamento invalidado', () => {
    const base = { hasNegativeResult: false, monthOnly: false }
    const empty = monthTags({ ...base, closingStatus: 'unconfirmed', coverageStatus: 'no_data' })
    expect(empty.map((tag) => tag.id)).toEqual(['no_data'])
    const pending = monthTags({ ...base, closingStatus: 'unconfirmed', coverageStatus: 'unverified_coverage' })
    expect(pending.map((tag) => tag.id)).toEqual(['unconfirmed', 'unverified_coverage'])
    const legacy = monthTags({ hasNegativeResult: true, monthOnly: true, closingStatus: 'closed', coverageStatus: 'complete' })
    expect(legacy.map((tag) => tag.id)).toEqual(['closed', 'loss', 'month_only'])
    const invalidated = monthTags({
      ...base,
      closingStatus: 'unconfirmed',
      coverageStatus: 'unverified_coverage',
      closingInvalidated: true,
    })
    expect(invalidated.map((tag) => tag.id)).toEqual([
      'unconfirmed',
      'closing_invalidated',
      'unverified_coverage',
    ])
  })

  it('traduz resultado após despesas gerais separado (positivo, negativo, zero e motivos indisponíveis)', () => {
    const available = describeResultAfterGeneralExpenses({
      status: 'available',
      value: 180000n,
      deductedGeneralExpensesCents: 60000n,
      deductedObligationCount: 2,
      policyVersion: 'operational_v1_attested_once_per_competence',
    })
    expect(available.tone).toBe('value')
    expect(available.text).toBe('R$\u00A01.800,00')
    expect(available.note).toContain('2 despesa(s)')

    const negative = describeResultAfterGeneralExpenses({
      status: 'available',
      value: -15000n,
      deductedGeneralExpensesCents: 75000n,
      deductedObligationCount: 1,
      policyVersion: 'operational_v1_attested_once_per_competence',
    })
    expect(negative.tone).toBe('negative')
    expect(negative.spoken).toContain('resultado negativo')

    const unattested = describeResultAfterGeneralExpenses({
      status: 'unavailable',
      value: null,
      reason: 'general_expenses_coverage_unattested',
    })
    expect(unattested).toMatchObject({
      tone: 'unavailable',
      text: 'Despesas não atestadas',
    })
    expect(unattested.note).toContain('Cobertura das despesas gerais não atestada')

    const filtered = describeResultAfterGeneralExpenses({
      status: 'unavailable',
      value: null,
      reason: 'narrow_filter_excludes_company_general_expenses',
    })
    expect(filtered.text).toBe('Indisponível com filtro')

    const legacy = describeResultAfterGeneralExpenses({
      status: 'unavailable',
      value: null,
      reason: 'legacy_expense_deduction_disabled_pending_mig03_d11_d18',
    })
    expect(legacy.text).toBe('Sem dedução no legado')
    expect(legacy.note).toContain('Painel')

    expect(describeInvalidationReason('activity_changed', 'operational')).toContain('vendas')
    expect(describeInvalidationReason('general_expenses_changed', 'legacy')).toContain('históricas')
  })
})
