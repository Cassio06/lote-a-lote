import { escapeCsvField, sanitizeCsvCell } from '../app/csv'
import { formatCentsAsCsvReais } from '../inventory/inventoryCsv'
import { formatCsvDatePtBr, formatCsvPeriodFromDate } from './financeCsv'

export const ACCOUNTANT_CSV_BOM = '\uFEFF'
export const ACCOUNTANT_CSV_DELIMITER = ';'

export type AccountantCsvCellKind = 'free_text' | 'numeric_or_code'
export type AccountantCsvCell = readonly [string | null | undefined, AccountantCsvCellKind]

function encodeCell([raw, kind]: AccountantCsvCell): string {
  if (raw === null || raw === undefined) return ''
  return escapeCsvField(sanitizeCsvCell(raw, kind).value, ACCOUNTANT_CSV_DELIMITER)
}

/**
 * Serializa CSV em UTF-8 com BOM, separador `;`, CRLF e proteção contra injeção de fórmulas,
 * pronto para abrir direto no Microsoft Excel em pt-BR.
 */
export function buildPtBrCsv(
  headers: readonly string[],
  rows: readonly (readonly AccountantCsvCell[])[],
): string {
  const headerLine = headers
    .map((header) => encodeCell([header, 'free_text']))
    .join(ACCOUNTANT_CSV_DELIMITER)
  const bodyLines = rows.map((cells) => cells.map(encodeCell).join(ACCOUNTANT_CSV_DELIMITER))
  return `${ACCOUNTANT_CSV_BOM}${[headerLine, ...bodyLines].join('\r\n')}`
}

/** Converte pontos-base inteiros (ex.: `7525n` = 75,25%) para texto decimal com vírgula. */
export function formatBasisPointsAsCsvPercent(basisPoints: bigint): string {
  const negative = basisPoints < 0n
  const abs = negative ? -basisPoints : basisPoints
  const whole = abs / 100n
  const frac = (abs % 100n).toString().padStart(2, '0')
  return `${negative ? '-' : ''}${whole.toString()},${frac}`
}

export function formatPeriodMonthPtBr(yyyyMm: string): string {
  return formatCsvDatePtBr(yyyyMm) ?? yyyyMm
}

export { formatCentsAsCsvReais, formatCsvDatePtBr, formatCsvPeriodFromDate }
