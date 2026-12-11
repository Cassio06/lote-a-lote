/**
 * Limites proporcionais e documentados de segurança para preparação local
 * de planilhas XLSX e CSV (MIG-01 · RF-10.4 / CA-34).
 */

export const MIGRATION_MAPPING_VERSION = 'mig-01.v1' as const

export const ALLOWED_MIGRATION_EXTENSIONS = ['.xlsx', '.csv'] as const

export type AllowedMigrationExtension = (typeof ALLOWED_MIGRATION_EXTENSIONS)[number]

export interface MigrationLimits {
  readonly maxFilesPerSelection: number
  readonly maxFileSizeBytes: number
  readonly maxTotalSelectionBytes: number
  readonly maxSheetsPerWorkbook: number
  readonly maxRowsPerSheet: number
  readonly maxColumnsPerSheet: number
  readonly maxCellsPerSheet: number
  readonly maxCellStringLength: number
  readonly maxXlsxZipEntries: number
  readonly maxXlsxSingleEntryUncompressedBytes: number
  readonly maxXlsxTotalUncompressedBytes: number
  readonly maxXlsxExpansionRatio: number
  readonly expansionRatioMinUncompressedBytes: number
}

/**
 * Limites padrão calibrados para planilhas operacionais de revenda de hardware
 * (dezenas de planilhas mensais, milhares de linhas) com proteção contra ZIP bomb,
 * exaustão de memória no navegador e arquivos anômalos.
 */
export const DEFAULT_MIGRATION_LIMITS: MigrationLimits = {
  maxFilesPerSelection: 24,
  maxFileSizeBytes: 10 * 1024 * 1024, // 10 MiB por arquivo
  maxTotalSelectionBytes: 40 * 1024 * 1024, // 40 MiB por lote selecionado
  maxSheetsPerWorkbook: 16,
  maxRowsPerSheet: 5_000,
  maxColumnsPerSheet: 64,
  maxCellsPerSheet: 50_000,
  maxCellStringLength: 2_000,
  maxXlsxZipEntries: 250,
  maxXlsxSingleEntryUncompressedBytes: 12 * 1024 * 1024, // 12 MiB por XML interno
  maxXlsxTotalUncompressedBytes: 30 * 1024 * 1024, // 30 MiB descompactado total por XLSX
  maxXlsxExpansionRatio: 100, // razão máxima descompactado/compactado
  expansionRatioMinUncompressedBytes: 256 * 1024, // aplica razão a partir de 256 KiB para evitar falso positivo em XML mínimo
} as const

export function formatBytesHuman(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1).replace('.', ',')} KiB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MiB`
}
