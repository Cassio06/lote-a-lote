import { DEFAULT_MIGRATION_LIMITS, type MigrationLimits } from './limits'
import { isUntrustedFormulaPattern } from './security'
import type {
  CsvDelimiter,
  MigrationIssueError,
  RawParsedSheet,
  RawSheetCell,
  RawSheetRow,
} from './types'
import { indexToColLetter } from './xlsxReader'

export type CsvParseResult =
  | {
      readonly ok: true
      readonly delimiter: CsvDelimiter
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

  const decoder = new TextDecoder('utf-8', { fatal: false })
  let text = decoder.decode(bytes)
  if (text.startsWith('\uFEFF')) {
    text = text.slice(1)
  }

  const delimiter = options.delimiterOverride ?? detectDelimiter(text)

  const matrix: string[][] = []
  let currentRow: string[] = []
  let currentField = ''
  let inQuotes = false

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
      if (currentRow.length > limits.maxColumnsPerSheet) {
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
      if (matrix.length > limits.maxRowsPerSheet) {
        return {
          ok: false,
          error: {
            code: 'limit_exceeded',
            message: `Arquivo CSV excede o limite de ${limits.maxRowsPerSheet} linhas.`,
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
    if (matrix.length > limits.maxRowsPerSheet) {
      return {
        ok: false,
        error: {
          code: 'limit_exceeded',
          message: `Arquivo CSV excede o limite de ${limits.maxRowsPerSheet} linhas.`,
        },
      }
    }
  }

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
      if (totalCells > limits.maxCellsPerSheet) {
        return {
          ok: false,
          error: {
            code: 'limit_exceeded',
            message: `Arquivo CSV excede o limite de ${limits.maxCellsPerSheet} células preenchidas.`,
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
    }
  }

  return {
    ok: true,
    delimiter,
    sheet: {
      name: options.sheetName ?? 'CSV',
      sheetIndex: 0,
      rows,
      rowCount: rows.length,
      maxColumnCount: maxColumnIndex + 1,
      cellCount: totalCells,
      hasAnyContent,
    },
  }
}
