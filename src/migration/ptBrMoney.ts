import { parseMoneyCents, type MoneyCents } from '../domain/contracts'

export type ParsedMoneyKind = 'absent' | 'valid' | 'invalid'

export interface ParsedPtBrMoneyResult {
  readonly kind: ParsedMoneyKind
  readonly cents: MoneyCents | null
  readonly isExplicitZero: boolean
  readonly roundingAdjusted: boolean
  readonly rawText: string
}

export interface ParsedPercentResult {
  readonly kind: 'absent' | 'valid' | 'invalid'
  /** Percentual em centésimos de ponto percentual (ex.: 12,50% => 1250 bps; 100% => 10000 bps). */
  readonly basisPoints: number | null
  readonly roundingAdjusted: boolean
  readonly rawText: string
}

export interface ParsedQuantityResult {
  readonly kind: 'absent' | 'valid' | 'invalid'
  readonly quantity: number | null
  readonly isExplicitZero: boolean
  readonly rawText: string
}

const CURRENCY_PREFIX_REGEX = /^(?:R\$|BRL)\s*/i
const WHITESPACE_AND_NBSP_REGEX = /[\s\u00A0]+/g

/**
 * Converte string decimal exata (ex.: "1234.567") para centavos inteiros sem float,
 * usando arredondamento metade-para-longe-de-zero (padrão comercial pt-BR) e
 * sinalizando se houve ajuste de arredondamento além da segunda casa decimal.
 */
function decimalStringToCents(
  sign: 1 | -1,
  wholeDigits: string,
  fracDigits: string,
): { readonly cents: MoneyCents; readonly roundingAdjusted: boolean } | null {
  if (!/^\d+$/.test(wholeDigits) || (fracDigits.length > 0 && !/^\d+$/.test(fracDigits))) {
    return null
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

  if (absCents > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null
  }

  const signed = sign < 0 && absCents > 0n ? -Number(absCents) : Number(absCents)
  return {
    cents: parseMoneyCents(signed, { allowNegative: true }),
    roundingAdjusted: hasNonZeroExtra,
  }
}

/**
 * Interpreta valor monetário em pt-BR ("R$ 1.234,56", "1234,5", "0,00", "-50,00"),
 * formato numérico decimal ("1234.56") ou número vindo do Excel, preservando centavos
 * e distinguindo explicitamente ausência (vazio) de zero declarado ("0", "R$ 0,00").
 */
export function parsePtBrMoneyCell(
  raw: string | number | boolean | null | undefined,
): ParsedPtBrMoneyResult {
  if (raw === null || raw === undefined) {
    return { kind: 'absent', cents: null, isExplicitZero: false, roundingAdjusted: false, rawText: '' }
  }

  if (typeof raw === 'boolean') {
    return {
      kind: 'invalid',
      cents: null,
      isExplicitZero: false,
      roundingAdjusted: false,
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
        rawText: String(raw),
      }
    }
    const sign: 1 | -1 = raw < 0 ? -1 : 1
    // Converte número JS com até 10 casas decimais para detectar dízimas/arredondamento sem ruído de IEEE-754.
    const normalized = Math.abs(raw).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
    const [wholePart = '0', fracPart = ''] = normalized.split('.')
    const converted = decimalStringToCents(sign, wholePart, fracPart)
    if (!converted) {
      return {
        kind: 'invalid',
        cents: null,
        isExplicitZero: false,
        roundingAdjusted: false,
        rawText: String(raw),
      }
    }
    return {
      kind: 'valid',
      cents: converted.cents,
      isExplicitZero: converted.cents === 0,
      roundingAdjusted: converted.roundingAdjusted,
      rawText: String(raw),
    }
  }

  const rawText = raw.trim()
  if (rawText.length === 0) {
    return { kind: 'absent', cents: null, isExplicitZero: false, roundingAdjusted: false, rawText: '' }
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
    return { kind: 'invalid', cents: null, isExplicitZero: false, roundingAdjusted: false, rawText }
  }

  // Detecta formato pt-BR (vírgula decimal, ponto milhar) vs formato ponto decimal (ex.: XML/CSV EN)
  let wholePart = ''
  let fracPart = ''

  if (working.includes(',')) {
    const commaParts = working.split(',')
    if (commaParts.length !== 2) {
      return { kind: 'invalid', cents: null, isExplicitZero: false, roundingAdjusted: false, rawText }
    }
    const [left = '', right = ''] = commaParts
    if (left.includes('.')) {
      if (!/^\d{1,3}(?:\.\d{3})+$/.test(left)) {
        return { kind: 'invalid', cents: null, isExplicitZero: false, roundingAdjusted: false, rawText }
      }
      wholePart = left.replace(/\./g, '')
    } else {
      wholePart = left
    }
    fracPart = right
  } else if (working.includes('.')) {
    // Pode ser separador de milhar pt-BR (1.500 ou 1.250.000) ou decimal com ponto (1234.56 / 12.5 / 12.3456)
    if (/^\d{1,3}(?:\.\d{3})+$/.test(working)) {
      // Se há múltiplos pontos (ex.: 1.234.567), certamente é milhar pt-BR.
      // Se há um único ponto com 3 dígitos exatos (ex.: 1.500), em planilhas pt-BR representa milhar.
      wholePart = working.replace(/\./g, '')
      fracPart = ''
    } else {
      const dotParts = working.split('.')
      if (dotParts.length !== 2) {
        return { kind: 'invalid', cents: null, isExplicitZero: false, roundingAdjusted: false, rawText }
      }
      wholePart = dotParts[0] ?? ''
      fracPart = dotParts[1] ?? ''
    }
  } else {
    wholePart = working
    fracPart = ''
  }

  const converted = decimalStringToCents(sign, wholePart, fracPart)
  if (!converted) {
    return { kind: 'invalid', cents: null, isExplicitZero: false, roundingAdjusted: false, rawText }
  }

  return {
    kind: 'valid',
    cents: converted.cents,
    isExplicitZero: converted.cents === 0,
    roundingAdjusted: converted.roundingAdjusted,
    rawText,
  }
}

/**
 * Interpreta percentual pt-BR ("12%", "12,5%", "0,12" formatado como percentual no Excel)
 * retornando basis points exatos (100 bps = 1,00%).
 */
export function parsePtBrPercentCell(
  raw: string | number | boolean | null | undefined,
  options: { readonly isExcelPercentFormat?: boolean } = {},
): ParsedPercentResult {
  if (raw === null || raw === undefined) {
    return { kind: 'absent', basisPoints: null, roundingAdjusted: false, rawText: '' }
  }
  if (typeof raw === 'boolean') {
    return { kind: 'invalid', basisPoints: null, roundingAdjusted: false, rawText: String(raw) }
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return { kind: 'invalid', basisPoints: null, roundingAdjusted: false, rawText: String(raw) }
    }
    // No Excel, células formatadas como percentual armazenam 0.12 para 12%.
    const percentValue = options.isExcelPercentFormat ? raw * 100 : raw
    const sign: 1 | -1 = percentValue < 0 ? -1 : 1
    const normalized = Math.abs(percentValue).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
    const [whole = '0', frac = ''] = normalized.split('.')
    const converted = decimalStringToCents(sign, whole, frac)
    if (!converted) {
      return { kind: 'invalid', basisPoints: null, roundingAdjusted: false, rawText: String(raw) }
    }
    return {
      kind: 'valid',
      basisPoints: converted.cents,
      roundingAdjusted: converted.roundingAdjusted,
      rawText: options.isExcelPercentFormat ? formatPtBrPercent(converted.cents) : String(raw),
    }
  }

  const rawText = raw.trim()
  if (rawText.length === 0) {
    return { kind: 'absent', basisPoints: null, roundingAdjusted: false, rawText: '' }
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

  let whole = ''
  let frac = ''
  if (numeric.includes(',')) {
    const parts = numeric.split(',')
    if (parts.length !== 2) {
      return { kind: 'invalid', basisPoints: null, roundingAdjusted: false, rawText }
    }
    whole = (parts[0] ?? '').replace(/\./g, '')
    frac = parts[1] ?? ''
  } else if (numeric.includes('.')) {
    const parts = numeric.split('.')
    if (parts.length !== 2) {
      return { kind: 'invalid', basisPoints: null, roundingAdjusted: false, rawText }
    }
    whole = parts[0] ?? ''
    frac = parts[1] ?? ''
  } else {
    whole = numeric
  }

  const converted = decimalStringToCents(sign, whole, frac)
  if (!converted) {
    return { kind: 'invalid', basisPoints: null, roundingAdjusted: false, rawText }
  }

  return {
    kind: 'valid',
    basisPoints: converted.cents,
    roundingAdjusted: converted.roundingAdjusted,
    rawText,
  }
}

/**
 * Calcula percentual (em basis points, onde 10000 = 100,00%) sobre base em centavos
 * usando aritmética exata em BigInt (sem ponto flutuante) e sinaliza arredondamento.
 */
export function calculatePercentOfCents(
  baseCents: MoneyCents,
  basisPoints: number,
): { readonly amountCents: MoneyCents; readonly roundingAdjusted: boolean } {
  const baseBig = BigInt(parseMoneyCents(baseCents, { allowNegative: true }))
  const bpsBig = BigInt(basisPoints)
  const product = baseBig * bpsBig
  const negative = product < 0n
  const absProduct = negative ? -product : product
  const quotient = absProduct / 10_000n
  const remainder = absProduct % 10_000n
  const roundedAbs = remainder >= 5_000n ? quotient + 1n : quotient
  const signed = negative && roundedAbs > 0n ? -Number(roundedAbs) : Number(roundedAbs)

  return {
    amountCents: parseMoneyCents(signed, { allowNegative: true }),
    roundingAdjusted: remainder !== 0n,
  }
}

/**
 * Interpreta quantidade inteira, distinguindo ausência (null) de zero explícito (0)
 * e rejeitando frações ou valores negativos.
 */
export function parseQuantityCell(
  raw: string | number | boolean | null | undefined,
): ParsedQuantityResult {
  if (raw === null || raw === undefined) {
    return { kind: 'absent', quantity: null, isExplicitZero: false, rawText: '' }
  }
  if (typeof raw === 'boolean') {
    return { kind: 'invalid', quantity: null, isExplicitZero: false, rawText: String(raw) }
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      return { kind: 'invalid', quantity: null, isExplicitZero: false, rawText: String(raw) }
    }
    return {
      kind: 'valid',
      quantity: raw,
      isExplicitZero: raw === 0,
      rawText: String(raw),
    }
  }

  const rawText = raw.trim()
  if (rawText.length === 0) {
    return { kind: 'absent', quantity: null, isExplicitZero: false, rawText: '' }
  }

  const normalized = rawText.replace(WHITESPACE_AND_NBSP_REGEX, '')
  if (/^\d+$/.test(normalized)) {
    const qty = Number(normalized)
    if (!Number.isSafeInteger(qty)) {
      return { kind: 'invalid', quantity: null, isExplicitZero: false, rawText }
    }
    return { kind: 'valid', quantity: qty, isExplicitZero: qty === 0, rawText }
  }

  // Aceita inteiro escrito com casas decimais zeradas (ex.: "2,00" ou "2.0")
  const zeroDecMatch = /^(\d+)[,.]0+$/.exec(normalized)
  if (zeroDecMatch) {
    const qty = Number(zeroDecMatch[1])
    if (Number.isSafeInteger(qty)) {
      return { kind: 'valid', quantity: qty, isExplicitZero: qty === 0, rawText }
    }
  }

  return { kind: 'invalid', quantity: null, isExplicitZero: false, rawText }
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
