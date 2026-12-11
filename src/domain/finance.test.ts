import { describe, expect, it } from 'vitest'
import { MAX_SAFE_CENTS, formatBrlCents } from './acquisitions'
import { parseMoneyCents } from './contracts'
import {
  DEFAULT_FINANCE_QUERY,
  areFinanceQueriesEqual,
  computeDistributableBaseCents,
  describeAcquisitionFreight,
} from './finance'

describe('FIN-01 · Domínio de frete direto, base distribuível e agregados exatos', () => {
  it('soma frete adicional uma vez à base distribuível e preserva valor contratado separado', () => {
    const base = computeDistributableBaseCents(
      parseMoneyCents(100000),
      parseMoneyCents(5000),
      'additional',
    )
    expect(base).toBe(105000)
  })

  it('não soma de novo quando frete já está incluído, é zero, não declarado ou compra legada', () => {
    expect(
      computeDistributableBaseCents(parseMoneyCents(100000), parseMoneyCents(5000), 'included'),
    ).toBe(100000)
    expect(
      computeDistributableBaseCents(parseMoneyCents(100000), parseMoneyCents(0), 'additional'),
    ).toBe(100000)
    expect(computeDistributableBaseCents(parseMoneyCents(100000), null, 'not_declared')).toBe(
      100000,
    )
    expect(computeDistributableBaseCents(parseMoneyCents(100000), undefined, undefined)).toBe(
      100000,
    )
    expect(computeDistributableBaseCents(null, null, 'not_declared')).toBeNull()
  })

  it('rejeita soma de valor contratado com frete adicional acima de MAX_SAFE_CENTS', () => {
    expect(() =>
      computeDistributableBaseCents(
        parseMoneyCents(MAX_SAFE_CENTS),
        parseMoneyCents(1),
        'additional',
      ),
    ).toThrow(RangeError)
  })

  it('descreve explicitamente frete não informado, zero declarado, adicional e incluído', () => {
    expect(describeAcquisitionFreight(null, 'not_declared')).toMatchObject({
      value: 'Não informado',
      tone: 'muted',
    })
    expect(describeAcquisitionFreight(parseMoneyCents(0), 'additional')).toMatchObject({
      value: 'R$\u00A00,00',
      note: expect.stringMatching(/Zero declarado/i),
    })
    expect(describeAcquisitionFreight(parseMoneyCents(5000), 'additional')).toMatchObject({
      value: 'R$\u00A050,00',
      note: expect.stringMatching(/Adicional/i),
    })
    expect(describeAcquisitionFreight(parseMoneyCents(5000), 'included')).toMatchObject({
      value: 'R$\u00A050,00',
      note: expect.stringMatching(/Já incluído/i),
    })
  })

  it('formata totais agregados em BigInt acima de Number.MAX_SAFE_INTEGER sem arredondamento', () => {
    // 9_007_199_254_740_993 centavos = R$ 90.071.992.547.409,93 (ímpar acima de 2^53 - 1)
    expect(formatBrlCents(9007199254740993n)).toBe('R$\u00A090.071.992.547.409,93')
    expect(formatBrlCents(-18014398509481982n)).toBe('-R$\u00A0180.143.985.094.819,82')
    expect(formatBrlCents(0n)).toBe('R$\u00A00,00')
  })

  it('compara consultas financeiras por valor', () => {
    expect(areFinanceQueriesEqual(DEFAULT_FINANCE_QUERY, { ...DEFAULT_FINANCE_QUERY })).toBe(true)
    expect(
      areFinanceQueriesEqual(DEFAULT_FINANCE_QUERY, {
        ...DEFAULT_FINANCE_QUERY,
        origin: 'general_expense',
      }),
    ).toBe(false)
  })
})
