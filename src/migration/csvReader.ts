import { DEFAULT_MIGRATION_LIMITS, type MigrationLimits } from './limits'
import { isUntrustedFormulaPattern } from './security'
import type {
  CsvDelimiter,
  CsvEncodingOption,
  CsvResolvedEncoding,
  MigrationIssueError,
  RawParsedSheet,
  RawSheetCell,
  RawSheetRow,
  RowIssue,
} from './types'
import { indexToColLetter } from './xlsxReader'

export type CsvParseResult =
  | {
      readonly ok: true
      readonly delimiter: CsvDelimiter
      readonly detectedEncoding: CsvResolvedEncoding
      readonly warnings: readonly RowIssue[]
      readonly sheet: RawParsedSheet
    }
  | {
      readonly ok: false
      readonly error: MigrationIssueError
    }

function hasBinaryBytes(bytes: Uint8Array): boolean {
  const sampleLength = Math.min(bytes.byteLength, 4096)
  let controlCount = 0
  for (let i = 0; i < sampleLength; i += 1) {
    const byte = bytes[i]!
    if (byte === 0x00) {
      return true
    }
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) {
      controlCount += 1
    }
  }
  return sampleLength > 0 && controlCount / sampleLength > 0.1
}

function hasUtf8Bom(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
}

function decodeCsvText(
  bytes: Uint8Array,
  encodingOverride: CsvEncodingOption | null | undefined,
): {
  readonly text: string
  readonly detectedEncoding: CsvResolvedEncoding
  readonly warnings: readonly RowIssue[]
} {
  const mode: CsvEncodingOption = encodingOverride ?? 'auto'
  const bom = hasUtf8Bom(bytes)
  const warnings: RowIssue[] = []

  if (mode === 'windows-1252') {
    const text = new TextDecoder('windows-1252').decode(bytes)
    return {
      text: text.startsWith('\uFEFF') ? text.slice(1) : text,
      detectedEncoding: 'windows-1252',
      warnings,
    }
  }

  if (mode === 'utf-8') {
    const rawText = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    const stripped = rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText
    if (stripped.includes('\uFFFD')) {
      warnings.push({
        code: 'encoding_replacement',
        severity: 'warning',
        message:
          'Caracteres inválidos em UTF-8 foram substituídos por "". Tente reinterpretar o CSV como Windows-1252 se houver acentos corrompidos.',
      })
      return {
        text: stripped,
        detectedEncoding: 'utf-8-with-replacement',
        warnings,
      }
    }
    return {
      text: stripped,
      detectedEncoding: bom ? 'utf-8-bom' : 'utf-8',
      warnings,
    }
  }

  // Modo 'auto': valida UTF-8 estrito primeiro; em falha usa fallback Windows-1252 (comum em Excel pt-BR).
  try {
    const strictText = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return {
      text: strictText.startsWith('\uFEFF') ? strictText.slice(1) : strictText,
      detectedEncoding: bom ? 'utf-8-bom' : 'utf-8',
      warnings,
    }
  } catch {
    try {
      const winText = new TextDecoder('windows-1252').decode(bytes)
      warnings.push({
        code: 'encoding_fallback_used',
        severity: 'warning',
        message:
          'Arquivo CSV não é UTF-8 válido; decodificado automaticamente em Windows-1252. Confira acentos e símbolos na prévia.',
      })
      return {
        text: winText.startsWith('\uFEFF') ? winText.slice(1) : winText,
        detectedEncoding: 'windows-1252',
        warnings,
      }
    } catch {
      const fallbackText = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
      warnings.push({
        code: 'encoding_replacement',
        severity: 'warning',
        message:
          'Codificação do CSV não pôde ser decodificada sem perdas; caracteres desconhecidos foram substituídos por "".',
      })
      return {
        text: fallbackText.startsWith('\uFEFF') ? fallbackText.slice(1) : fallbackText,
        detectedEncoding: 'utf-8-with-replacement',
        warnings,
      }
    }
  }
}

function detectDelimiter(text: string): CsvDelimiter {
  const candidates: readonly CsvDelimiter[] = [';', ',', '\t']
  const sampleLines = text
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 12)

  if (sampleLines.length === 0) {
    return ';'
  }

  let bestDelimiter: CsvDelimiter = ';'
  let bestScore = -1

  for (const delim of candidates) {
    const counts = sampleLines.map((line) => {
      let inQuotes = false
      let count = 0
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i]
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            i += 1
          } else {
            inQuotes = !inQuotes
          }
        } else if (!inQuotes && ch === delim) {
          count += 1
        }
      }
      return count
    })

    const nonZeroCounts = counts.filter((c) => c > 0)
    if (nonZeroCounts.length === 0) {
      continue
    }
    const maxCount = Math.max(...nonZeroCounts)
    const minCount = Math.min(...nonZeroCounts)
    const consistencyBonus = minCount === maxCount ? 5 : 0
    // Em pt-BR ponto e vírgula tende a ser o separador nativo do Excel, ganhando leve desempate
    const ptBrTieBreaker = delim === ';' ? 0.5 : 0
    const score = nonZeroCounts.length * 10 + maxCount + consistencyBonus + ptBrTieBreaker

    if (score > bestScore) {
      bestScore = score
      bestDelimiter = delim
    }
  }

  return bestDelimiter
}

function isCsvFormulaCell(trimmed: string): boolean {
  if (trimmed.length === 0) {
    return false
  }
  if (trimmed.startsWith('=')) {
    return true
  }
  return isUntrustedFormulaPattern(trimmed)
}

export function parseCsvBytes(
  bytes: Uint8Array,
  options: {
    readonly sheetName?: string
    readonly delimiterOverride?: CsvDelimiter | null
    readonly encodingOverride?: CsvEncodingOption | null
    readonly limits?: MigrationLimits
  } = {},
): CsvParseResult {
  const limits = options.limits ?? DEFAULT_MIGRATION_LIMITS

  if (hasBinaryBytes(bytes)) {
    return {
      ok: false,
      error: {
        code: 'corrupted_file',
        message: 'Arquivo CSV contém bytes binários ou nulos e foi recusado.',
      },
    }
  }

  const { text, detectedEncoding, warnings } = decodeCsvText(bytes, options.encodingOverride)
  const delimiter = options.delimiterOverride ?? detectDelimiter(text)

  const matrix: string[][] = []
  let currentRow: string[] = []
  let currentField = ''
  let inQuotes = false
  const maxRawMatrixRows = Math.max(limits.maxRowsPerSheet * 4, 20_000)

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        currentField += ch
      }
      if (currentField.length > limits.maxCellStringLength) {
        return {
          ok: false,
          error: {
            code: 'limit_exceeded',
            message: `Célula CSV excede o limite de ${limits.maxCellStringLength} caracteres.`,
          },
        }
      }
      continue
    }

    if (ch === '"' && currentField.length === 0) {
      inQuotes = true
      continue
    }

    if (ch === delimiter) {
      currentRow.push(currentField)
      currentField = ''
      if (currentRow.length >= limits.maxColumnsPerSheet) {
        return {
          ok: false,
          error: {
            code: 'limit_exceeded',
            message: `Arquivo CSV excede o limite de ${limits.maxColumnsPerSheet} colunas.`,
          },
        }
      }
      continue
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 1
      }
      currentRow.push(currentField)
      currentField = ''
      matrix.push(currentRow)
      currentRow = []
      if (matrix.length > maxRawMatrixRows) {
        return {
          ok: false,
          error: {
            code: 'limit_exceeded',
            message: `Arquivo CSV excede o limite estrutural de ${maxRawMatrixRows} linhas.`,
          },
        }
      }
      continue
    }

    currentField += ch
    if (currentField.length > limits.maxCellStringLength) {
      return {
        ok: false,
        error: {
          code: 'limit_exceeded',
          message: `Célula CSV excede o limite de ${limits.maxCellStringLength} caracteres.`,
        },
      }
    }
  }

  if (inQuotes) {
    return {
      ok: false,
      error: {
        code: 'corrupted_file',
        message: 'Arquivo CSV malformado: aspas abertas sem fechamento.',
      },
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField)
    matrix.push(currentRow)
    if (matrix.length > maxRawMatrixRows) {
      return {
        ok: false,
        error: {
          code: 'limit_exceeded',
          message: `Arquivo CSV excede o limite estrutural de ${maxRawMatrixRows} linhas.`,
        },
      }
    }
  }

  const maxAllowedCells = Math.min(limits.maxCellsPerSheet, limits.maxCellsPerWorkbook)
  const rows: RawSheetRow[] = []
  let totalCells = 0
  let maxColumnIndex = -1
  let hasAnyContent = false

  for (let r = 0; r < matrix.length; r += 1) {
    const rawCols = matrix[r]!
    const rowNumber = r + 1
    const cells: Record<number, RawSheetCell> = {}
    let rowMaxCol = -1

    for (let c = 0; c < rawCols.length; c += 1) {
      const value = rawCols[c] ?? ''
      const trimmed = value.trim()
      if (trimmed.length === 0) {
        continue
      }

      totalCells += 1
      if (totalCells > maxAllowedCells) {
        return {
          ok: false,
          error: {
            code: 'limit_exceeded',
            message: `Arquivo CSV excede o limite de ${maxAllowedCells} células preenchidas.`,
          },
        }
      }

      hasAnyContent = true
      rowMaxCol = c
      if (c > maxColumnIndex) {
        maxColumnIndex = c
      }

      const hasFormula = isCsvFormulaCell(trimmed)
      const isPercentFormat = trimmed.endsWith('%')
      const isCurrencyFormat = /^R\$|\bBRL\b/i.test(trimmed)

      cells[c] = {
        colIndex: c,
        colLetter: indexToColLetter(c),
        rowNumber,
        rawValue: value,
        displayText: value,
        valueType: 'string',
        hasFormula,
        formulaText: hasFormula ? trimmed : null,
        hasUntrustedFormulaPattern: hasFormula && isUntrustedFormulaPattern(trimmed),
        cachedValue: null,
        isNumericStored: false,
        isPercentFormat,
        isCurrencyFormat,
        isDateFormat: false,
      }
    }

    if (rowMaxCol >= 0) {
      rows.push({
        rowNumber,
        cells,
        maxColIndex: rowMaxCol,
      })
      if (rows.length > limits.maxRowsPerSheet) {
        return {
          ok: false,
          error: {
            code: 'limit_exceeded',
            message: `Arquivo CSV excede o limite de ${limits.maxRowsPerSheet} linhas preenchidas.`,
          },
        }
      }
    }
  }

  return {
    ok: true,
    delimiter,
    detectedEncoding,
    warnings,
    sheet: {
      name: options.sheetName ?? 'CSV',
      sheetIndex: 0,
      isHidden: false,
      rows,
      rowCount: rows.length,
      maxColumnCount: maxColumnIndex + 1,
      cellCount: totalCells,
      hasAnyContent,
    },
  }
}
