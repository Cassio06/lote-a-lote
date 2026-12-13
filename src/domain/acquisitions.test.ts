import { describe, expect, it } from 'vitest'
import {
  allocateCostProportional,
  canCompleteInitialAllocation,
  deriveAcquisitionAllocationStatus,
  formatBrlCents,
  formatCentsForInput,
  parseBrlInputToCents,
  parsePositiveWeightInput,
  summarizeManualAllocation,
} from './acquisitions'
import { parseMoneyCents } from './contracts'

describe('EST-01 · Domínio de aquisições e alocação de custo em centavos (D-04)', () => {
  describe('parseBrlInputToCents — ausência (null) vs zero explícito (0)', () => {
    it('mantém campo em branco como null (ausência), nunca zero', () => {
      expect(parseBrlInputToCents('')).toEqual({ ok: true, value: null })
      expect(parseBrlInputToCents('   ')).toEqual({ ok: true, value: null })
    })

    it('preserva zero explícito em múltiplas grafias', () => {
      expect(parseBrlInputToCents('0')).toEqual({ ok: true, value: 0 })
      expect(parseBrlInputToCents('0,00')).toEqual({ ok: true, value: 0 })
      expect(parseBrlInputToCents('R$ 0,00')).toEqual({ ok: true, value: 0 })
    })

    it('converte valores em BRL sem imprecisão de ponto flutuante', () => {
      expect(parseBrlInputToCents('3.500,00')).toEqual({ ok: true, value: 350000 })
      expect(parseBrlInputToCents('R$ 3.500')).toEqual({ ok: true, value: 350000 })
      expect(parseBrlInputToCents('19,99')).toEqual({ ok: true, value: 1999 })
      expect(parseBrlInputToCents('1,5')).toEqual({ ok: true, value: 150 })
      expect(parseBrlInputToCents('1.234.567,89')).toEqual({ ok: true, value: 123456789 })
      expect(formatBrlCents(parseMoneyCents(350000))).toContain('3.500,00')
      expect(formatBrlCents(null, 'Custo desconhecido')).toBe('Custo desconhecido')
      expect(formatCentsForInput(parseMoneyCents(350000))).toBe('3.500,00')
    })

    it('formata valores adjacentes no extremo da faixa segura sem perda de centavos (P2)', () => {
      const c89 = parseMoneyCents(9007199254740989)
      const c90 = parseMoneyCents(9007199254740990)
      const c91 = parseMoneyCents(9007199254740991)

      expect(formatBrlCents(c89)).toBe('R$\u00A090.071.992.547.409,89')
      expect(formatBrlCents(c90)).toBe('R$\u00A090.071.992.547.409,90')
      expect(formatBrlCents(c91)).toBe('R$\u00A090.071.992.547.409,91')
      expect(formatBrlCents(c90)).not.toBe(formatBrlCents(c91))

      expect(formatCentsForInput(c91)).toBe('90.071.992.547.409,91')
      expect(parseBrlInputToCents(formatCentsForInput(c91))).toEqual({ ok: true, value: c91 })

      const maxSummary = summarizeManualAllocation(c91, [c90, parseMoneyCents(1)])
      expect(maxSummary.matchesContracted).toBe(true)
      expect(formatBrlCents(maxSummary.allocatedSumCents)).toBe('R$\u00A090.071.992.547.409,91')
    })

    it('rejeita negativos, mais de duas casas decimais, texto inválido e overflow', () => {
      expect(parseBrlInputToCents('-10,00').ok).toBe(false)
      expect(parseBrlInputToCents('10,123').ok).toBe(false)
      expect(parseBrlInputToCents('abc').ok).toBe(false)
      expect(parseBrlInputToCents('12.34.56').ok).toBe(false)
      expect(parseBrlInputToCents('99999999999999999,00').ok).toBe(false)
    })
  })

  describe('parsePositiveWeightInput — pesos/estimativas proporcionais', () => {
    it('aceita pesos e estimativas estritamente positivos', () => {
      expect(parsePositiveWeightInput('1')).toEqual({ ok: true, value: 100 })
      expect(parsePositiveWeightInput('1.200,50')).toEqual({ ok: true, value: 120050 })
    })

    it('rejeita branco, zero e negativos', () => {
      expect(parsePositiveWeightInput('').ok).toBe(false)
      expect(parsePositiveWeightInput('0').ok).toBe(false)
      expect(parsePositiveWeightInput('0,00').ok).toBe(false)
      expect(parsePositiveWeightInput('-5').ok).toBe(false)
    })
  })

  describe('allocateCostProportional — maior resto com desempate determinístico por ordem', () => {
    it('rateia 100 centavos igualmente em três unidades como 34 / 33 / 33', () => {
      const result = allocateCostProportional(parseMoneyCents(100), [1, 1, 1])
      expect(result).toEqual([34, 33, 33])
      expect(result.reduce((acc, n) => acc + n, 0)).toBe(100)
    })

    it('desempata restos iguais pela ordem exata das unidades e favorece restos maiores primeiro', () => {
      // 200 centavos com pesos [1, 1, 1] -> base 66, resto 2 cada -> 67, 67, 66
      expect(allocateCostProportional(parseMoneyCents(200), [1, 1, 1])).toEqual([67, 67, 66])

      // 10 centavos com pesos [1, 2, 4] (soma 7):
      // u1: 10/7 = 1 r3; u2: 20/7 = 2 r6; u3: 40/7 = 5 r5. Base = 8, residual = 2.
      // Maiores restos: u2 (r6), u3 (r5) -> [1, 3, 6]
      expect(allocateCostProportional(parseMoneyCents(10), [1, 2, 4])).toEqual([1, 3, 6])
    })

    it('preserva zero explícito (R$ 0,00) distribuído em múltiplas unidades', () => {
      expect(allocateCostProportional(parseMoneyCents(0), [100, 200, 300])).toEqual([0, 0, 0])
    })

    it('rejeita lista vazia, peso zero, peso negativo ou não inteiro', () => {
      expect(() => allocateCostProportional(parseMoneyCents(100), [])).toThrow(RangeError)
      expect(() => allocateCostProportional(parseMoneyCents(100), [1, 0])).toThrow(RangeError)
      expect(() => allocateCostProportional(parseMoneyCents(100), [1, -2])).toThrow(RangeError)
      expect(() => allocateCostProportional(parseMoneyCents(100), [1, 1.5])).toThrow(RangeError)
    })
  })

  describe('summarizeManualAllocation e estados de alocação', () => {
    it('valida fechamento exato e aponta diferença ou unidades ausentes', () => {
      expect(
        summarizeManualAllocation(parseMoneyCents(350000), [
          parseMoneyCents(150000),
          parseMoneyCents(200000),
        ]),
      ).toEqual({
        allocatedSumCents: 350000,
        differenceCents: 0,
        hasMissingItems: false,
        matchesContracted: true,
      })

      expect(
        summarizeManualAllocation(parseMoneyCents(350000), [
          parseMoneyCents(150000),
          parseMoneyCents(199999),
        ]),
      ).toEqual({
        allocatedSumCents: 349999,
        differenceCents: 1,
        hasMissingItems: false,
        matchesContracted: false,
      })

      expect(
        summarizeManualAllocation(parseMoneyCents(350000), [parseMoneyCents(150000), null]),
      ).toEqual({
        allocatedSumCents: 150000,
        differenceCents: 200000,
        hasMissingItems: true,
        matchesContracted: false,
      })
    })

    it('classifica corretamente custo desconhecido, alocação pendente e alocação confirmada', () => {
      expect(
        deriveAcquisitionAllocationStatus(
          { contracted_amount_cents: null, cost_allocated_at: null },
          [{ allocated_cost_cents: null }],
        ),
      ).toBe('unknown_cost')

      expect(
        deriveAcquisitionAllocationStatus(
          { contracted_amount_cents: parseMoneyCents(350000), cost_allocated_at: null },
          [{ allocated_cost_cents: null }, { allocated_cost_cents: null }],
        ),
      ).toBe('pending')

      expect(
        canCompleteInitialAllocation(
          { status: 'open', contracted_amount_cents: parseMoneyCents(350000), cost_allocated_at: null },
          [{ allocated_cost_cents: null }, { allocated_cost_cents: null }],
        ),
      ).toBe(true)

      expect(
        canCompleteInitialAllocation(
          { status: 'open', contracted_amount_cents: null, cost_allocated_at: null },
          [{ allocated_cost_cents: null }],
        ),
      ).toBe(false)

      expect(
        canCompleteInitialAllocation(
          {
            status: 'open',
            contracted_amount_cents: parseMoneyCents(350000),
            cost_allocated_at: '2026-12-10T10:00:00Z',
          },
          [{ allocated_cost_cents: parseMoneyCents(350000) }],
        ),
      ).toBe(false)
    })
  })
})
