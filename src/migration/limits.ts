/**
 * Limites proporcionais, reversíveis e verificáveis para preparação local
 * de planilhas XLSX e CSV em memória (MIG-01 · RF-10.4 / CA-34).
 *
 * Política de preparação (padrão reversível sujeito a ajuste por produto):
 * - Todos os tetos podem ser sobrescritos via `MigrationLimits` sem quebrar o contrato.
 * - Linhas com pendência ou aviso acionável partem desmarcadas (`defaultSelected = false`)
 *   até confirmação ou correção local em memória (CA-26).
 */

export const MIGRATION_MAPPING_VERSION = 'mig-01.v1' as const

export const MIGRATION_CONTRACT_VERSION = 'mig-01-contract.v1' as const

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
  readonly maxCellsPerWorkbook: number
  readonly maxCellsPerBatch: number
  readonly maxCellStringLength: number
  readonly maxXlsxZipEntries: number
  readonly maxXlsxSingleEntryUncompressedBytes: number
  readonly maxXlsxTotalUncompressedBytes: number
  readonly maxXlsxExpansionRatio: number
  readonly expansionRatioMinUncompressedBytes: number
  readonly maxQuantityPerRow: number
  readonly maxUnitAmountCents: number
}

/**
 * Tetos conservadores e reversíveis calibrados para planilhas operacionais de
 * revenda de hardware (dezenas de planilhas mensais, milhares de linhas), com
 * proteção contra ZIP bomb, exaustão de memória no navegador e overflow aritmético.
 *
 * Critérios verificáveis dos padrões de preparação:
 * - Sessão: até 24 arquivos acumulados, 40 MiB acumulados e 300 000 células acumuladas.
 * - Arquivo: até 10 MiB bruto, 16 abas, 150 000 células por pasta de trabalho.
 * - Aba: até 5 000 linhas não vazias, 64 colunas, 50 000 células preenchidas, 2 000 caracteres/célula.
 * - Pacote XLSX (fflate@0.8.4 em memória): até 250 entradas ZIP, 12 MiB por XML interno,
 *   30 MiB descompactados no total e razão máxima 100x acima de 256 KiB.
 * - Faixa numérica por linha: quantidade inteira [0, 1 000 000] e valor unitário absoluto
 *   até R$ 1.000.000.000,00 (100 000 000 000 centavos), evitando overflow em multiplicações.
 */
export const DEFAULT_MIGRATION_LIMITS: MigrationLimits = {
  maxFilesPerSelection: 24,
  maxFileSizeBytes: 10 * 1024 * 1024, // 10 MiB por arquivo
  maxTotalSelectionBytes: 40 * 1024 * 1024, // 40 MiB acumulados na sessão
  maxSheetsPerWorkbook: 16,
  maxRowsPerSheet: 5_000, // linhas não vazias por aba
  maxColumnsPerSheet: 64,
  maxCellsPerSheet: 50_000,
  maxCellsPerWorkbook: 150_000,
  maxCellsPerBatch: 300_000, // células acumuladas na sessão
  maxCellStringLength: 2_000,
  maxXlsxZipEntries: 250,
  maxXlsxSingleEntryUncompressedBytes: 12 * 1024 * 1024, // 12 MiB por XML interno
  maxXlsxTotalUncompressedBytes: 30 * 1024 * 1024, // 30 MiB descompactado total por XLSX
  maxXlsxExpansionRatio: 100, // razão máxima descompactado/compactado
  expansionRatioMinUncompressedBytes: 256 * 1024, // aplica razão a partir de 256 KiB para evitar falso positivo em XML mínimo
  maxQuantityPerRow: 1_000_000,
  maxUnitAmountCents: 100_000_000_000, // R$ 1 bilhão em centavos
} as const

export const MIGRATION_PREPARATION_DEFAULTS = {
  pendingRowsSelectedByDefault: false,
  reversibleLimitsPolicy:
    'Tetos conservadores de tamanho, memória, células e faixas numéricas podem ser ajustados via MigrationLimits sem quebrar o contrato.',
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
