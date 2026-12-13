import { describe, expect, it } from 'vitest'
import {
  parseAggregateMoneyCents,
  parseLegacyBusinessDate,
  parseMoneyCents,
  parseOptionalMoneyCents,
  validateLegacyRowProvenance,
} from './contracts'

describe('FND-03 · Contratos de precisão monetária, datas legadas e proveniência', () => {
  describe('MoneyCents (centavos exatos de BRL)', () => {
    it('aceita centavos inteiros positivos, zero declarado e strings vindas de bigint do PostgreSQL', () => {
      expect(parseMoneyCents(350000)).toBe(350000)
      expect(parseMoneyCents('350000')).toBe(350000)
      expect(parseMoneyCents(0)).toBe(0)
      expect(parseMoneyCents('0')).toBe(0)
      expect(parseMoneyCents(-0)).toBe(0)
      expect(parseMoneyCents('-150', { allowNegative: true })).toBe(-150)
    })

    it('distingue explicitamente ausente/desconhecido (null) de zero declarado (0)', () => {
      expect(parseOptionalMoneyCents(null)).toBeNull()
      expect(parseOptionalMoneyCents(undefined)).toBeNull()
      expect(parseOptionalMoneyCents(0)).toBe(0)
      expect(parseOptionalMoneyCents('0')).toBe(0)
      expect(parseOptionalMoneyCents(0)).not.toBeNull()
    })

    it('rejeita ponto flutuante fracionário, strings vazias, NaN, negativos por padrão e overflow', () => {
      expect(() => parseMoneyCents(19.99)).toThrow(RangeError)
      expect(() => parseMoneyCents('19.99')).toThrow(RangeError)
      expect(() => parseMoneyCents('19,99')).toThrow(RangeError)
      expect(() => parseMoneyCents('')).toThrow(RangeError)
      expect(() => parseMoneyCents('   ')).toThrow(RangeError)
      expect(() => parseMoneyCents(Number.NaN)).toThrow(RangeError)
      expect(() => parseMoneyCents(Number.POSITIVE_INFINITY)).toThrow(RangeError)
      expect(() => parseMoneyCents(-1)).toThrow(RangeError)
      expect(() => parseMoneyCents('9007199254740992')).toThrow(RangeError)
    })

    it('preserva precisão arbitrária em AggregateMoneyCents (BigInt) acima de Number.MAX_SAFE_INTEGER e int8', () => {
      expect(parseAggregateMoneyCents('9007199254740993')).toBe(9007199254740993n)
      expect(parseAggregateMoneyCents('18014398509481982')).toBe(18014398509481982n)
      expect(parseAggregateMoneyCents('99999999999999999999999999')).toBe(
        99999999999999999999999999n,
      )
      expect(
        parseAggregateMoneyCents('-18014398509481982', { allowNegative: true }),
      ).toBe(-18014398509481982n)
      expect(parseAggregateMoneyCents(0)).toBe(0n)
      expect(parseAggregateMoneyCents(-0)).toBe(0n)
      expect(parseAggregateMoneyCents(123456n)).toBe(123456n)

      expect(() => parseAggregateMoneyCents(-1n)).toThrow(RangeError)
      expect(() => parseAggregateMoneyCents('-1')).toThrow(RangeError)
      expect(() => parseAggregateMoneyCents('12.34')).toThrow(RangeError)
      expect(() => parseAggregateMoneyCents('')).toThrow(RangeError)
      expect(() => parseAggregateMoneyCents(9007199254740992)).toThrow(RangeError)
    })
  })

  describe('LegacyBusinessDate (granularidade temporal do legado)', () => {
    it('preserva data exata com competência coerente', () => {
      expect(
        parseLegacyBusinessDate({
          precision: 'exact_date',
          businessDate: '2026-03-14',
        }),
      ).toEqual({
        precision: 'exact_date',
        businessDate: '2026-03-14',
        competenceYear: 2026,
        competenceMonth: 3,
      })
    })

    it('preserva competência apenas mensal sem inventar dia fictício', () => {
      const monthOnly = parseLegacyBusinessDate({
        precision: 'month_only',
        competenceYear: 2026,
        competenceMonth: 5,
      })

      expect(monthOnly).toEqual({
        precision: 'month_only',
        businessDate: null,
        competenceYear: 2026,
        competenceMonth: 5,
      })
    })

    it('rejeita tentativa de preencher dia fictício em estado month_only', () => {
      expect(() =>
        parseLegacyBusinessDate({
          precision: 'month_only',
          businessDate: '2026-05-01',
          competenceYear: 2026,
          competenceMonth: 5,
        }),
      ).toThrow(RangeError)
    })

    it('preserva data desconhecida como estado próprio sem valores fictícios', () => {
      expect(parseLegacyBusinessDate({ precision: 'unknown' })).toEqual({
        precision: 'unknown',
        businessDate: null,
        competenceYear: null,
        competenceMonth: null,
      })
    })

    it('rejeita datas impossíveis ou incoerência entre businessDate e competência', () => {
      expect(() =>
        parseLegacyBusinessDate({
          precision: 'exact_date',
          businessDate: '2026-02-30',
        }),
      ).toThrow(RangeError)

      expect(() =>
        parseLegacyBusinessDate({
          precision: 'exact_date',
          businessDate: '2026-03-14',
          competenceYear: 2026,
          competenceMonth: 4,
        }),
      ).toThrow(RangeError)

      expect(() =>
        parseLegacyBusinessDate({
          precision: 'unknown',
          competenceYear: 2026,
          competenceMonth: 3,
        }),
      ).toThrow(RangeError)
    })
  })

  describe('LegacyRowProvenance (origem de linha legada)', () => {
    it('valida metadados de proveniência obrigatórios e rejeita hash ou linha inválidos', () => {
      const valid = validateLegacyRowProvenance({
        fileName: 'vendas-ficticias-2026-03.xlsx',
        contentSha256: 'a'.repeat(64),
        sheetName: 'Planilha de Lucro por Venda',
        rowNumber: 8,
        mappingVersion: 'v1',
        importedByUserId: null,
        importedAt: '2026-12-11T15:00:00.000Z',
      })
      expect(valid.rowNumber).toBe(8)

      expect(() =>
        validateLegacyRowProvenance({
          ...valid,
          contentSha256: 'hash-curto',
        }),
      ).toThrow(RangeError)

      expect(() =>
        validateLegacyRowProvenance({
          ...valid,
          rowNumber: 0,
        }),
      ).toThrow(RangeError)
    })
  })
})
