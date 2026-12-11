/**
 * Contrato público congelado da camada de preparação local de planilhas (MIG-01).
 *
 * Fronteira pura em memória: sem React, sem Supabase, sem chamadas de rede e sem
 * gravação em domínio operacional. A UI (`src/components/migration/`) deve consumir
 * exclusivamente esta superfície.
 */

export {
  ALLOWED_MIGRATION_EXTENSIONS,
  DEFAULT_MIGRATION_LIMITS,
  MIGRATION_CONTRACT_VERSION,
  MIGRATION_MAPPING_VERSION,
  MIGRATION_PREPARATION_DEFAULTS,
  formatBytesHuman,
  type AllowedMigrationExtension,
  type MigrationLimits,
} from './limits'

export {
  buildSessionFileId,
  parseBrowserMigrationBatch,
  parseLocalMigrationBatch,
  parseLocalMigrationPayload,
  readBrowserFilesToPayloads,
  type BatchParseResult,
  type LocalFilePayload,
  type ParseLocalMigrationBatchOptions,
} from './fileParser'

export {
  detectSheetProfile,
  extractHeaderLabelsForRow,
  formatCompetencePeriod,
  isExpenseSectionHeaderText,
  isFinalReportControlText,
  isSubtotalControlText,
  isTotalControlRow,
  isTotalControlText,
  normalizeTextToken,
  suggestCompetenceForSheet,
  type TotalControlRowContext,
} from './layoutDetector'

export {
  buildSheetKey,
  buildSheetPreview,
  buildStableOriginKey,
  type BuildSheetPreviewOptions,
} from './previewBuilder'

export {
  clearSheetSelection,
  createInitialSheetSelection,
  selectSheetCandidateRows,
  summarizeSheetSelection,
  toggleRowSelection,
} from './selection'

export {
  calculatePercentOfCents,
  formatPtBrPercent,
  parsePtBrMoneyCell,
  parsePtBrPercentCell,
  parseQuantityCell,
  type ParsedMoneyKind,
  type ParsedPercentResult,
  type ParsedPtBrMoneyResult,
  type ParsedQuantityResult,
} from './ptBrMoney'

export {
  colLetterToIndex,
  indexToColLetter,
} from './xlsxReader'

export type {
  BatchUsageSummary,
  ControlRowSummary,
  CsvDelimiter,
  CsvEncodingOption,
  CsvResolvedEncoding,
  DetectedLayoutKind,
  DetectedSheetProfile,
  DuplicateContentGroup,
  ExcludedRowSummary,
  ExpenseConferenceRow,
  ImportTargetMode,
  InformedAmountSource,
  MigrationBatchNotice,
  MigrationBatchSessionContext,
  MigrationErrorCode,
  MigrationIssueError,
  ParsedFileOutcome,
  PreparedProvenance,
  PreparedSalesRow,
  PreparedSheetPreview,
  PreparedStockRow,
  RawCellValueType,
  RawParsedFile,
  RawParsedSheet,
  RawSheetCell,
  RawSheetRow,
  RowClassificationKind,
  RowIssue,
  RowIssueCode,
  SalesColumnMapping,
  SheetLocalSelectionState,
  SheetLocalSelectionSummary,
  SheetReconciliationTotals,
  SheetRowClassificationLedger,
  StockColumnMapping,
} from './types'
