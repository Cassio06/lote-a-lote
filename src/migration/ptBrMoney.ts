import { parseMoneyCents, type MoneyCents } from '../domain/contracts'
import { DEFAULT_MIGRATION_LIMITS } from './limits'

export type ParsedMoneyKind = 'absent' | 'valid' | 'invalid'

export interface ParsedPtBrMoneyResult {
  readonly kind: ParsedMoneyKind
  readonly cents: MoneyCents | null
  readonly isExplicitZero: boolean
  readonly roundingAdjusted: boolean
  readonly ambiguousSeparator: boolean
  readonly outOfRange: boolean
  readonly rawText: string
}

export interface ParsedPercentResult {
  readonly kind: 'absent' | 'valid' | 'invalid'
  /** Percentual em centésimos de ponto percentual (ex.: 12,50% => 1250 bps; 100% => 10000 bps). */
  readonly basisPoints: number | null
  readonly roundingAdjusted: boolean
  readonly outOfRange: boolean
  readonly rawText: string
}

export interface ParsedQuantityResult {
  readonly kind: 'absent' | 'valid' | 'invalid'
  readonly quantity: number | null
  readonly isExplicitZero: boolean
  readonly outOfRange: boolean
  readonly rawText: string
}

const CURRENCY_PREFIX_REGEX = /^(?:R\$|BRL)\s*/i
const WHITESPACE_AND_NBSP_REGEX = /[\s\u00A0]+/g

/**
 * Converte string decimal exata (ex.: "1234.567") para centavos inteiros sem float,
 * usando arredondamento metade-para-longe-de-zero (padrão comercial pt-BR) e
 * sinalizando se houve ajuste de arredondamento além da segunda casa decimal ou estouro de faixa.
 */
function decimalStringToCents(
  sign: 1 | -1,
  wholeDigits: string,
  fracDigits: string,
  maxAbsCents: number,
):
  | { readonly ok: true; readonly cents: MoneyCents; readonly roundingAdjusted: boolean }
  | { readonly ok: false; readonly outOfRange: boolean } {
  if (!/^\d+$/.test(wholeDigits) || (fracDigits.length > 0 && !/^\d+$/.test(fracDigits))) {
    return { ok: false, outOfRange: false }
  }

  const wholeBig = BigInt(wholeDigits)
  const padded = fracDigits.padEnd(2, '0')
  const centsTwo = BigInt(padded.slice(0, 2))
  const extra = fracDigits.slice(2)
  const hasNonZeroExtra = /[1-9]/.test(extra)

  let absCents = wholeBig * 100n + centsTwo
  if (extra.length > 0) {
    const thirdDigit = Number(extra[0])
    if (thirdDigit >= 5) {
      absCents += 1n
    }
  }

  const safeCeiling = BigInt(Math.min(maxAbsCents, Number.MAX_SAFE_INTEGER))
  if (absCents > safeCeiling) {
    return { ok: false, outOfRange: true }
  }

  const signed = sign < 0 && absCents > 0n ? -Number(absCents) : Number(absCents)
  return {
    ok: true,
    cents: parseMoneyCents(signed, { allowNegative: true }),
    roundingAdjusted: hasNonZeroExtra,
  }
}

/**
 * Interpreta valor monetário em pt-BR ("R$ 1.234,56", "1234,5", "0,00", "-50,00"),
 * formato numérico decimal ("1234.56") ou número vindo do Excel, preservando centavos,
 * distinguindo ausência de zero declarado e sinalizando separador ambíguo ou estouro de faixa.
 */
export function parsePtBrMoneyCell(
  raw: string | number | boolean | null | undefined,
  options: { readonly maxAbsCents?: number } = {},
): ParsedPtBrMoneyResult {
  const maxAbsCents = options.maxAbsCents ?? DEFAULT_MIGRATION_LIMITS.maxUnitAmountCents

  if (raw === null || raw === undefined) {
    return {
      kind: 'absent',
      cents: null,
      isExplicitZero: false,
      roundingAdjusted: false,
      ambiguousSeparator: false,
      outOfRange: false,
      rawText: '',
    }
  }

  if (typeof raw === 'boolean') {
    return {
      kind: 'invalid',
      cents: null,
      isExplicitZero: false,
      roundingAdjusted: false,
      ambiguousSeparator: false,
      outOfRange: false,
      rawText: String(raw),
    }
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return {
        kind: 'invalid',
        cents: null,
        isExplicitZero: false,
        roundingAdjusted: false,
        ambiguousSeparator: false,
        outOfRange: true,
        rawText: String(raw),
      }
    }
    if (Math.abs(raw) * 100 > Math.min(maxAbsCents, Number.MAX_SAFE_INTEGER)) {
      return {
        kind: 'invalid',
        cents: null,
        isExplicitZero: false,
        roundingAdjusted: false,
        ambiguousSeparator: false,
        outOfRange: true,
        rawText: String(raw),
      }
    }
    const sign: 1 | -1 = raw < 0 ? -1 : 1
    const normalized = Math.abs(raw).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
    const [wholePart = '0', fracPart = ''] = normalized.split('.')
    const converted = decimalStringToCents(sign, wholePart, fracPart, maxAbsCents)
    if (!converted.ok) {
      return {
        kind: 'invalid',
        cents: null,
        isExplicitZero: false,
        roundingAdjusted: false,
        ambiguousSeparator: false,
        outOfRange: converted.outOfRange,
        rawText: String(raw),
      }
    }
    return {
      kind: 'valid',
      cents: converted.cents,
      isExplicitZero: converted.cents === 0,
      roundingAdjusted: converted.roundingAdjusted,
      ambiguousSeparator: false,
      outOfRange: false,
      rawText: String(raw),
    }
  }

  const rawText = raw.trim()
  if (rawText.length === 0) {
    return {
      kind: 'absent',
      cents: null,
      isExplicitZero: false,
      roundingAdjusted: false,
      ambiguousSeparator: false,
      outOfRange: false,
      rawText: '',
    }
  }

  // Suporta parênteses contábeis: "(R$ 50,00)" ou "(50,00)"
  let working = rawText
  let sign: 1 | -1 = 1
  if (working.startsWith('(') && working.endsWith(')')) {
    sign = -1
    working = working.slice(1, -1).trim()
  }

  working = working.replace(CURRENCY_PREFIX_REGEX, '').trim()
  if (working.startsWith('-')) {
    sign = -1
    working = working.slice(1).trim()
  } else if (working.startsWith('+')) {
    working = working.slice(1).trim()
  }
  working = working.replace(CURRENCY_PREFIX_REGEX, '').trim()
  working = working.replace(WHITESPACE_AND_NBSP_REGEX, '')

  if (working.length === 0) {
    return {
      kind: 'invalid',
      cents: null,
      isExplicitZero: false,
      roundingAdjusted: false,
      ambiguousSeparator: false,
      outOfRange: false,
      rawText,
    }
  }

  // Detecta formato pt-BR (vírgula decimal, ponto milhar) vs formato ponto decimal (ex.: XML/CSV EN)
  let wholePart: string
  let fracPart: string
  let ambiguousSeparator = false

  if (working.includes(',')) {
    const commaParts = working.split(',')
    if (commaParts.length !== 2) {
      return {
        kind: 'invalid',
        cents: null,
        isExplicitZero: false,
        roundingAdjusted: false,
        ambiguousSeparator: false,
        outOfRange: false,
        rawText,
      }
    }
    const [left = '', right = ''] = commaParts
    if (left.includes('.')) {
      if (!/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(left)) {
        return {
          kind: 'invalid',
          cents: null,
          isExplicitZero: false,
          roundingAdjusted: false,
          ambiguousSeparator: false,
          outOfRange: false,
          rawText,
        }
      }
      wholePart = left.replace(/\./g, '')
    } else {
      wholePart = left
    }
    fracPart = right
  } else if (working.includes('.')) {
    if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(working)) {
      // Um único ponto com 3 dígitos exatos (ex.: "1.500") é interpretado como milhar pt-BR,
      // mas sinalizado como separador ambíguo para confirmação do usuário.
      // Valores iniciados por "0." (ex.: "0.500") nunca são milhar e caem no ramo decimal.
      const dotCount = working.split('.').length - 1
      ambiguousSeparator = dotCount === 1
      wholePart = working.replace(/\./g, '')
      fracPart = ''
    } else {
      const dotParts = working.split('.')
      if (dotParts.length !== 2) {
        return {
          kind: 'invalid',
          cents: null,
          isExplicitZero: false,
          roundingAdjusted: false,
          ambiguousSeparator: false,
          outOfRange: false,
          rawText,
        }
      }
      wholePart = dotParts[0] ?? ''
      fracPart = dotParts[1] ?? ''
    }
  } else {
    wholePart = working
    fracPart = ''
  }

  const converted = decimalStringToCents(sign, wholePart, fracPart, maxAbsCents)
  if (!converted.ok) {
    return {
      kind: 'invalid',
      cents: null,
      isExplicitZero: false,
      roundingAdjusted: false,
      ambiguousSeparator,
      outOfRange: converted.outOfRange,
      rawText,
    }
  }

  return {
    kind: 'valid',
    cents: converted.cents,
    isExplicitZero: converted.cents === 0,
    roundingAdjusted: converted.roundingAdjusted,
    ambiguousSeparator,
    outOfRange: false,
    rawText,
  }
}

const MAX_PERCENT_ABS_BPS = 10_000_000 // +/- 100.000,00%

/**
 * Interpreta percentual pt-BR ("12%", "12,5%", "0,12" formatado como percentual no Excel)
 * retornando basis points exatos (100 bps = 1,00%).
 */
export function parsePtBrPercentCell(
  raw: string | number | boolean | null | undefined,
  options: { readonly isExcelPercentFormat?: boolean } = {},
): ParsedPercentResult {
  if (raw === null || raw === undefined) {
    return { kind: 'absent', basisPoints: null, roundingAdjusted: false, outOfRange: false, rawText: '' }
  }
  if (typeof raw === 'boolean') {
    return { kind: 'invalid', basisPoints: null, roundingAdjusted: false, outOfRange: false, rawText: String(raw) }
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return { kind: 'invalid', basisPoints: null, roundingAdjusted: false, outOfRange: true, rawText: String(raw) }
    }
    const percentValue = options.isExcelPercentFormat ? raw * 100 : raw
    if (Math.abs(percentValue) * 100 > MAX_PERCENT_ABS_BPS) {
      return { kind: 'invalid', basisPoints: null, roundingAdjusted: false, outOfRange: true, rawText: String(raw) }
    }
    const sign: 1 | -1 = percentValue < 0 ? -1 : 1
    const normalized = Math.abs(percentValue).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
    const [whole = '0', frac = ''] = normalized.split('.')
    const converted = decimalStringToCents(sign, whole, frac, MAX_PERCENT_ABS_BPS)
    if (!converted.ok) {
      return {
        kind: 'invalid',
        basisPoints: null,
        roundingAdjusted: false,
        outOfRange: converted.outOfRange,
        rawText: String(raw),
      }
    }
    return {
      kind: 'valid',
      basisPoints: converted.cents,
      roundingAdjusted: converted.roundingAdjusted,
      outOfRange: false,
      rawText: options.isExcelPercentFormat ? formatPtBrPercent(converted.cents) : String(raw),
    }
  }

  const rawText = raw.trim()
  if (rawText.length === 0) {
    return { kind: 'absent', basisPoints: null, roundingAdjusted: false, outOfRange: false, rawText: '' }
  }

  const hasPercentSymbol = rawText.endsWith('%')
  const stripped = hasPercentSymbol ? rawText.slice(0, -1).trim() : rawText
  const cleaned = stripped.replace(WHITESPACE_AND_NBSP_REGEX, '')
  let sign: 1 | -1 = 1
  let numeric = cleaned
  if (numeric.startsWith('-')) {
    sign = -1
    numeric = numeric.slice(1)
  } else if (numeric.startsWith('+')) {
    numeric = numeric.slice(1)
  }

  let whole: string
  let frac = ''
  if (numeric.includes(',')) {
    const parts = numeric.split(',')
    if (parts.length !== 2) {
      return { kind: 'invalid', basisPoints: null, roundingAdjusted: false, outOfRange: false, rawText }
    }
    whole = (parts[0] ?? '').replace(/\./g, '')
    frac = parts[1] ?? ''
  } else if (numeric.includes('.')) {
    const parts = numeric.split('.')
    if (parts.length !== 2) {
      return { kind: 'invalid', basisPoints: null, roundingAdjusted: false, outOfRange: false, rawText }
    }
    whole = parts[0] ?? ''
    frac = parts[1] ?? ''
  } else {
    whole = numeric
  }

  const converted = decimalStringToCents(sign, whole, frac, MAX_PERCENT_ABS_BPS)
  if (!converted.ok) {
    return {
      kind: 'invalid',
      basisPoints: null,
      roundingAdjusted: false,
      outOfRange: converted.outOfRange,
      rawText,
    }
  }

  return {
    kind: 'valid',
    basisPoints: converted.cents,
    roundingAdjusted: converted.roundingAdjusted,
    outOfRange: false,
    rawText,
  }
}

/**
 * Calcula percentual (em basis points, onde 10000 = 100,00%) sobre base em centavos
 * usando aritmética exata em BigInt (sem ponto flutuante), sinalizando arredondamento e overflow.
 */
export function calculatePercentOfCents(
  baseCents: MoneyCents,
  basisPoints: number,
): { readonly amountCents: MoneyCents | null; readonly roundingAdjusted: boolean; readonly overflow: boolean } {
  const baseBig = BigInt(parseMoneyCents(baseCents, { allowNegative: true }))
  const bpsBig = BigInt(basisPoints)
  const product = baseBig * bpsBig
  const negative = product < 0n
  const absProduct = negative ? -product : product
  const quotient = absProduct / 10_000n
  const remainder = absProduct % 10_000n
  const roundedAbs = remainder >= 5_000n ? quotient + 1n : quotient

  if (roundedAbs > BigInt(Number.MAX_SAFE_INTEGER)) {
    return {
      amountCents: null,
      roundingAdjusted: remainder !== 0n,
      overflow: true,
    }
  }

  const signed = negative && roundedAbs > 0n ? -Number(roundedAbs) : Number(roundedAbs)

  return {
    amountCents: parseMoneyCents(signed, { allowNegative: true }),
    roundingAdjusted: remainder !== 0n,
    overflow: false,
  }
}

/**
 * Interpreta quantidade inteira, distinguindo ausência (null) de zero explícito (0),
 * aplicando teto defensivo de faixa e rejeitando frações ou valores negativos sem lançar exceção.
 */
export function parseQuantityCell(
  raw: string | number | boolean | null | undefined,
  options: { readonly maxQuantity?: number } = {},
): ParsedQuantityResult {
  const maxQuantity = options.maxQuantity ?? DEFAULT_MIGRATION_LIMITS.maxQuantityPerRow

  if (raw === null || raw === undefined) {
    return { kind: 'absent', quantity: null, isExplicitZero: false, outOfRange: false, rawText: '' }
  }
  if (typeof raw === 'boolean') {
    return { kind: 'invalid', quantity: null, isExplicitZero: false, outOfRange: false, rawText: String(raw) }
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return { kind: 'invalid', quantity: null, isExplicitZero: false, outOfRange: true, rawText: String(raw) }
    }
    if (!Number.isInteger(raw) || raw < 0) {
      return { kind: 'invalid', quantity: null, isExplicitZero: false, outOfRange: false, rawText: String(raw) }
    }
    if (!Number.isSafeInteger(raw) || raw > maxQuantity) {
      return { kind: 'invalid', quantity: null, isExplicitZero: false, outOfRange: true, rawText: String(raw) }
    }
    return {
      kind: 'valid',
      quantity: raw,
      isExplicitZero: raw === 0,
      outOfRange: false,
      rawText: String(raw),
    }
  }

  const rawText = raw.trim()
  if (rawText.length === 0) {
    return { kind: 'absent', quantity: null, isExplicitZero: false, outOfRange: false, rawText: '' }
  }

  const normalized = rawText.replace(WHITESPACE_AND_NBSP_REGEX, '')
  if (/^\d+$/.test(normalized)) {
    const qtyBig = BigInt(normalized)
    if (qtyBig > BigInt(Math.min(maxQuantity, Number.MAX_SAFE_INTEGER))) {
      return { kind: 'invalid', quantity: null, isExplicitZero: false, outOfRange: true, rawText }
    }
    const qty = Number(qtyBig)
    return { kind: 'valid', quantity: qty, isExplicitZero: qty === 0, outOfRange: false, rawText }
  }

  // Aceita inteiro escrito com casas decimais zeradas (ex.: "2,00" ou "2.0")
  const zeroDecMatch = /^(\d+)[,.]0+$/.exec(normalized)
  if (zeroDecMatch) {
    const qtyBig = BigInt(zeroDecMatch[1]!)
    if (qtyBig > BigInt(Math.min(maxQuantity, Number.MAX_SAFE_INTEGER))) {
      return { kind: 'invalid', quantity: null, isExplicitZero: false, outOfRange: true, rawText }
    }
    const qty = Number(qtyBig)
    return { kind: 'valid', quantity: qty, isExplicitZero: qty === 0, outOfRange: false, rawText }
  }

  return { kind: 'invalid', quantity: null, isExplicitZero: false, outOfRange: false, rawText }
}

/**
 * Formata basis points (ex.: 1250 -> "12,50%", 500 -> "5,00%") em pt-BR.
 */
export function formatPtBrPercent(basisPoints: number | null | undefined): string {
  if (basisPoints === null || basisPoints === undefined) {
    return 'Não informado'
  }
  const negative = basisPoints < 0
  const abs = Math.abs(Math.trunc(basisPoints))
  const whole = Math.floor(abs / 100)
  const frac = String(abs % 100).padStart(2, '0')
  return `${negative ? '-' : ''}${whole},${frac}%`
}
