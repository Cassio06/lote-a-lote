import { describe, expect, it } from 'vitest'
import {
  compareCents, emptyMonth, gapMessages, marginLabel, periodFor, sumMonths, topExpenses,
} from './incomeStatement'
import type { IncomeStatementMonth } from './incomeStatement'

const month = (value: string, changes: Partial<IncomeStatementMonth> = {}): IncomeStatementMonth =>
  ({ ...emptyMonth(value), ...changes })

describe('períodos', () => {
  it('compara o mês com o anterior e pede os 12 meses do gráfico', () => {
    expect(periodFor('month', '2026-01', '2026-12-18')).toEqual({
      from: '2025-02-01', to: '2026-01-01',
      current: ['2026-01-01', '2026-01-01'], previous: ['2025-12-01', '2025-12-01'],
    })
  })

  it('compara o ano em andamento com os mesmos meses do ano anterior', () => {
    expect(periodFor('year', '2026', '2026-03-10')).toEqual({
      from: '2025-01-01', to: '2026-03-01',
      current: ['2026-01-01', '2026-03-01'], previous: ['2025-01-01', '2025-03-01'],
    })
  })

  it('usa o ano inteiro quando ele já terminou', () => {
    expect(periodFor('year', '2025', '2026-03-10')).toMatchObject({
      current: ['2025-01-01', '2025-12-01'], previous: ['2024-01-01', '2024-12-01'],
    })
  })
})

describe('cálculo do período', () => {
  it('soma o ano igual à soma dos meses, sem perder centavos grandes', () => {
    const total = sumMonths([
      month('2026-01-01', { grossCents: '9007199254740993', resultCents: '-5', otherCents: '2',
        otherByCategory: { marketing: '2' }, gaps: { ...emptyMonth('').gaps, unknownCostUnits: 1 } }),
      month('2026-02-01', { grossCents: '7', resultCents: '12', otherCents: '3',
        otherByCategory: { marketing: '1', other: '2' },
        gaps: { ...emptyMonth('').gaps, unknownCostUnits: 2, retainedDepositsCents: '50' } }),
    ])
    expect(total.grossCents).toBe('9007199254741000')
    expect(total.resultCents).toBe('7')
    expect(total.otherByCategory).toEqual({ marketing: '3', other: '2' })
    expect(total.gaps).toMatchObject({ unknownCostUnits: 3, retainedDepositsCents: '50' })
  })

  it('mostra diferença em centavos e percentual sobre o período anterior', () => {
    expect(compareCents('15000', '10000')).toEqual({ difference: 5000n, percent: '+50%' })
    expect(compareCents('5000', '10000')).toEqual({ difference: -5000n, percent: '-50%' })
    // Sair de prejuízo para lucro é melhora: o sinal segue a diferença.
    expect(compareCents('5000', '-10000')).toEqual({ difference: 15000n, percent: '+150%' })
    expect(compareCents('5000', '0')).toEqual({ difference: 5000n, percent: null })
  })

  it('calcula a margem sobre a receita líquida e não inventa margem sem receita', () => {
    expect(marginLabel('29000', '95000')).toBe('30,5%')
    expect(marginLabel('-600', '0')).toBe('—')
    expect(marginLabel('-30000', '-50000')).toBe('—')
  })

  it('lista as três maiores despesas, com as categorias de "Outras" separadas', () => {
    expect(topExpenses(month('2026-01-01', {
      cogsCents: '999999', taxesCents: '700', freightCents: '100', otherCents: '1400',
      otherByCategory: { marketing: '900', uncategorized: '500' },
    }))).toEqual([
      { label: 'Divulgação', cents: 900n },
      { label: 'Impostos', cents: 700n },
      { label: 'Sem categoria', cents: 500n },
    ])
    expect(topExpenses(emptyMonth('2026-01-01'))).toEqual([])
  })

  it('escreve as lacunas em texto simples', () => {
    expect(gapMessages(emptyMonth('2026-01-01'))).toEqual([])
    const messages = gapMessages(month('2026-01-01', { gaps: {
      unknownCostUnits: 1, unknownCostAdjustments: 1, unknownCostDisposals: 2, legacyRecords: 3,
      retainedDepositsCents: '5000',
    } }))
    expect(messages).toEqual([
      'Venda sem custo alocado (1): o lucro pode estar maior que o real.',
      'Devolução ou desconto sem custo conhecido (1): o resultado pode mudar.',
      'Peça descartada sem custo conhecido (2): a perda não está somada.',
      'Há registros da planilha antiga neste período que não entram aqui (3). Veja a Visão mensal.',
      'Há R$\u00A050,00 de sinal retido de reserva que não entra neste resultado.',
    ])
  })
})
