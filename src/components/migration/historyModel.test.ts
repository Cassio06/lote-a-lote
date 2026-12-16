import { describe, expect, it } from 'vitest'
import { describeBatchPeriod, describeHistoryPage, lastPageOffset } from './historyModel'
import { makeReceipt } from './historyTestFixtures'

describe('historyModel', () => {
  it('descreve a página a partir do que o servidor devolveu', () => {
    expect(describeHistoryPage(23, 10, 0, 10)).toMatchObject({ page: 1, pageCount: 3, firstItem: 1, lastItem: 10, hasPrevious: false, hasNext: true })
    expect(describeHistoryPage(23, 10, 20, 3)).toMatchObject({ page: 3, pageCount: 3, firstItem: 21, lastItem: 23, hasPrevious: true, hasNext: false })
    expect(describeHistoryPage(0, 10, 0, 0)).toMatchObject({ page: 1, pageCount: 1, firstItem: 0, lastItem: 0, hasNext: false })
  })

  it('calcula o deslocamento da última página existente', () => {
    expect(lastPageOffset(23, 10)).toBe(20)
    expect(lastPageOffset(20, 10)).toBe(10)
    expect(lastPageOffset(0, 10)).toBe(0)
  })

  it('resume o período só pelas competências em que algo foi gravado', () => {
    const one = makeReceipt(1, { competences: [{ year: 2026, month: 3 }] })
    expect(describeBatchPeriod(one.summary)).toBe('03/2026')
    const range = makeReceipt(2, {
      competences: [
        { year: 2026, month: 5 },
        { year: 2025, month: 11 },
        { year: 2026, month: 3 },
      ],
    })
    expect(describeBatchPeriod(range.summary)).toBe('11/2025 a 05/2026')
  })

  it('não inventa mês paro mês de referência ausente', () => {
    const base = makeReceipt(3, { competences: [{ year: 2026, month: 3 }] })
    const unknown = {
      ...base.summary.byCompetence[0]!,
      competenceKey: 'unknown',
      precision: 'unknown' as const,
      competenceYear: null,
      competenceMonth: null,
    }
    expect(describeBatchPeriod({ byCompetence: [unknown] })).toBe('Mês de referência ausente')
    expect(describeBatchPeriod({ byCompetence: [...base.summary.byCompetence, unknown] })).toBe(
      '03/2026 · inclui linhas sem mês de referência',
    )
    expect(describeBatchPeriod({ byCompetence: [] })).toBe('Sem mês de referência registrado')
  })
})
