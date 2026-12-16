/**
 * Modelo puro da interface do importador MIG-01 (sem React, sem rede, sem armazenamento).
 *
 * Tudo o que a interface sabe sobre a sessão de preparação fica aqui, para ser testado
 * sem renderização: contrato do callback de leitura, contexto de sessão acumulado,
 * configuração editável por aba (destino, mapeamento, competência) e filtros de linhas.
 *
 * Procedência: a decomposição em etapas (arquivos → mapeamento → prévia) e a ideia de
 * configuração por aba partem do rascunho de UI preservado em
 * `C:/Users/cassi/orca/workspaces/hardware-manager/mig-01/src/components/migration`
 * (rascunho sem commit próprio, registrado sob autoria de Antigravity no checkpoint 94e341a).
 * A leitura de arquivos, a seleção, o mês de referência e as regras de bloqueio foram reescritas
 * sobre o contrato congelado `src/migration/index.ts` (mig-01-contract.v1).
 */
import { parseLegacyBusinessDate, type LegacyBusinessDate } from '../../domain/contracts'
import type { OpeningSectionService } from './useOpeningSession'
import {
  buildSheetKey,
  buildSheetPreview,
  createInitialSheetSelection,
  type BatchParseResult,
  type DetectedSheetProfile,
  type DuplicateContentGroup,
  type ImportTargetMode,
  type MigrationBatchNotice,
  type MigrationBatchSessionContext,
  type MigrationConfirmationService,
  type MigrationIssueError,
  type ParseLocalMigrationBatchOptions,
  type PreparedSalesRow,
  type PreparedSheetPreview,
  type PreparedStockRow,
  type RawParsedFile,
  type RawParsedSheet,
  type SalesColumnMapping,
  type SheetLocalSelectionState,
  type StockColumnMapping,
} from '../../migration'

/**
 * Assinatura do callback de leitura injetado. É a mesma da API aditiva
 * `parseBrowserMigrationBatch` que o Antigravity exporta de `src/migration`.
 * A interface nunca lê bytes de arquivo por conta própria.
 */
export type ParseBrowserMigrationBatch = (
  files: readonly File[],
  options?: ParseLocalMigrationBatchOptions,
) => Promise<BatchParseResult>

export interface MigrationSectionProps {
  /** Escopo da sessão: a troca de usuário ou de empresa descarta todo o estado em memória. */
  readonly userId: string
  readonly companyId: string
  /** Ausente quando o ambiente não oferece a leitura local. */
  readonly parseBrowserMigrationBatch?: ParseBrowserMigrationBatch
  /**
   * Serviço de confirmação do histórico legado (MIG-02), injetado pelo shell. Sem ele a tela
   * continua sendo só preparação local e a etapa de revisão e confirmação não é oferecida.
   */
  readonly confirmationService?: MigrationConfirmationService
  /**
   * Serviço de abertura (MIG-03): aceita o recorte somente leitura (prévia) ou o serviço
   * completo com confirmação idempotente. Sem ele a etapa de abertura não é oferecida.
   */
  readonly openingService?: OpeningSectionService
  /** Etapa inicial opcional: só abre em `'opening'` quando `openingService` está disponível. */
  readonly initialStep?: 'opening'
  /** Acesso encerrado durante pré-voo ou confirmação. */
  readonly onSessionExpired?: () => void
  /** O marcador opaco de confirmação pendente foi gravado, resolvido ou limpo. */
  readonly onPendingMarkerChanged?: () => void
}

// ---------------------------------------------------------------------------
// Arquivos da sessão
// ---------------------------------------------------------------------------

export interface AcceptedFileEntry {
  readonly kind: 'accepted'
  readonly file: RawParsedFile
  readonly profiles: readonly DetectedSheetProfile[]
}

export interface RejectedFileEntry {
  readonly kind: 'rejected'
  readonly entryId: string
  readonly fileId: string
  readonly fileName: string
  readonly sizeBytes: number
  readonly contentSha256: string | null
  readonly error: MigrationIssueError
}

export interface NoticeView {
  readonly severity: 'error' | 'warning' | 'info'
  readonly message: string
}

const OCCURRENCE_SUFFIX = /-occ(\d+)$/

/**
 * Próxima ocorrência por hash. É monotônica: remover um arquivo nunca reaproveita
 * uma ocorrência já usada, o que evitaria colisão de `fileId` entre arquivos idênticos.
 */
export function advanceOccurrences(
  previous: Readonly<Record<string, number>>,
  outcomes: BatchParseResult['outcomes'],
): Record<string, number> {
  const next: Record<string, number> = { ...previous }
  for (const outcome of outcomes) {
    const hash = outcome.ok ? outcome.file.contentSha256 : outcome.contentSha256
    if (!hash) {
      continue
    }
    const fileId = outcome.ok ? outcome.file.fileId : outcome.fileId
    const match = OCCURRENCE_SUFFIX.exec(fileId)
    const used = match ? Number.parseInt(match[1]!, 10) : 0
    next[hash] = Math.max(next[hash] ?? 1, used + 1)
  }
  return next
}

/** Contexto que faz os limites e a identidade de arquivo valerem para a sessão inteira. */
export function buildSessionContext(
  accepted: readonly AcceptedFileEntry[],
  nextOccurrenceByHash: Readonly<Record<string, number>>,
): MigrationBatchSessionContext {
  const existingHashesByFileId: Record<string, string> = {}
  const existingFileNamesByFileId: Record<string, string> = {}
  let existingTotalBytes = 0
  let existingTotalCells = 0
  for (const entry of accepted) {
    existingHashesByFileId[entry.file.fileId] = entry.file.contentSha256
    existingFileNamesByFileId[entry.file.fileId] = entry.file.fileName
    existingTotalBytes += entry.file.sizeBytes
    existingTotalCells += entry.file.totalCells
  }
  return {
    existingFileCount: accepted.length,
    existingTotalBytes,
    existingTotalCells,
    existingHashesByFileId,
    existingFileNamesByFileId,
    nextOccurrenceByHash,
  }
}

/** Conteúdo idêntico (mesmo SHA-256) entre arquivos hoje presentes na sessão. */
export function deriveDuplicateGroups(
  accepted: readonly AcceptedFileEntry[],
): readonly DuplicateContentGroup[] {
  const byHash = new Map<string, { fileIds: string[]; fileNames: string[] }>()
  for (const entry of accepted) {
    const group = byHash.get(entry.file.contentSha256) ?? { fileIds: [], fileNames: [] }
    group.fileIds.push(entry.file.fileId)
    group.fileNames.push(entry.file.fileName)
    byHash.set(entry.file.contentSha256, group)
  }
  return Array.from(byHash.entries())
    .filter(([, group]) => group.fileIds.length > 1)
    .map(([contentSha256, group]) => ({ contentSha256, ...group }))
}

export function toNoticeViews(notices: readonly MigrationBatchNotice[]): readonly NoticeView[] {
  return notices
    .filter((notice) => notice.code !== 'duplicate_content_detected')
    .map((notice) => ({ severity: notice.severity, message: notice.message }))
}

// ---------------------------------------------------------------------------
// Configuração por aba (destino, mapeamento, competência)
// ---------------------------------------------------------------------------

export type CompetenceChoice =
  | { readonly kind: 'suggested' }
  | { readonly kind: 'month'; readonly year: number; readonly month: number }
  | { readonly kind: 'absent' }

export interface SheetConfig {
  readonly included: boolean
  /** `null` quando o layout não permite inferir o destino: o usuário precisa escolher. */
  readonly targetMode: ImportTargetMode | null
  readonly salesMapping: SalesColumnMapping
  readonly stockMapping: StockColumnMapping
  readonly competence: CompetenceChoice
}

export function makeSheetKey(fileId: string, sheetIndex: number): string {
  return buildSheetKey(fileId, sheetIndex)
}

export function buildInitialSheetConfig(profile: DetectedSheetProfile): SheetConfig {
  const eligible =
    !profile.isHidden && profile.layoutKind !== 'empty_sheet' && profile.layoutKind !== 'patrimony_optional'
  return {
    included: eligible,
    targetMode: profile.suggestedTargetMode,
    salesMapping: profile.salesMapping,
    stockMapping: profile.stockMapping,
    competence: { kind: 'suggested' },
  }
}

export function resolveCompetenceOverride(choice: CompetenceChoice): LegacyBusinessDate | null {
  if (choice.kind === 'suggested') {
    return null
  }
  if (choice.kind === 'absent') {
    return parseLegacyBusinessDate({ precision: 'unknown' })
  }
  return parseLegacyBusinessDate({
    precision: 'month_only',
    competenceYear: choice.year,
    competenceMonth: choice.month,
  })
}

/** Valor `YYYY-MM` do campo de mês; vazio quando não há mês conhecido. */
export function competenceToMonthValue(
  choice: CompetenceChoice,
  suggested: LegacyBusinessDate,
): string {
  const source =
    choice.kind === 'month'
      ? { year: choice.year, month: choice.month }
      : choice.kind === 'suggested' && suggested.competenceYear !== null
        ? { year: suggested.competenceYear, month: suggested.competenceMonth }
        : null
  if (!source) {
    return ''
  }
  return `${String(source.year).padStart(4, '0')}-${String(source.month).padStart(2, '0')}`
}

/** Lê o campo de mês. Vazio vira ausência explícita; valor inválido é recusado (null). */
export function monthValueToChoice(value: string): CompetenceChoice | null {
  if (value.trim() === '') {
    return { kind: 'absent' }
  }
  const match = /^(\d{4})-(\d{2})$/.exec(value)
  if (!match) {
    return null
  }
  const year = Number.parseInt(match[1]!, 10)
  const month = Number.parseInt(match[2]!, 10)
  if (year < 1970 || year > 2100 || month < 1 || month > 12) {
    return null
  }
  return { kind: 'month', year, month }
}

/** Motivos que impedem gerar a prévia de uma aba incluída. Vazio = pode gerar. */
export function listBlockingProblems(
  profile: DetectedSheetProfile,
  config: SheetConfig,
): readonly string[] {
  if (!config.included || profile.layoutKind === 'empty_sheet' || profile.layoutKind === 'patrimony_optional') {
    return []
  }
  if (config.targetMode === null) {
    return ['Escolha o destino da aba: o layout não permitiu inferir se é venda ou estoque.']
  }
  const productCol =
    config.targetMode === 'historical_sales' ? config.salesMapping.productCol : config.stockMapping.productCol
  if (productCol === null) {
    return ['Mapeie a coluna de produto: sem ela nenhuma linha pode ser reconhecida.']
  }
  return []
}

export interface SheetRef {
  readonly sheetKey: string
  readonly file: RawParsedFile
  readonly sheet: RawParsedSheet
  readonly profile: DetectedSheetProfile
  readonly config: SheetConfig
}

/** Abas de todos os arquivos aceitos, na ordem da sessão, com a configuração atual. */
export function listSheetRefs(
  accepted: readonly AcceptedFileEntry[],
  configs: Readonly<Record<string, SheetConfig>>,
): readonly SheetRef[] {
  const refs: SheetRef[] = []
  for (const entry of accepted) {
    entry.file.sheets.forEach((sheet, index) => {
      const profile = entry.profiles[index]
      if (!profile) {
        return
      }
      const sheetKey = makeSheetKey(entry.file.fileId, sheet.sheetIndex)
      refs.push({
        sheetKey,
        file: entry.file,
        sheet,
        profile,
        config: configs[sheetKey] ?? buildInitialSheetConfig(profile),
      })
    })
  }
  return refs
}

export type PreviewOutcome =
  | { readonly ok: true; readonly preview: PreparedSheetPreview }
  | { readonly ok: false; readonly message: string }

/** Gera a prévia de uma aba em memória; falha de uma aba não derruba as demais. */
export function buildPreviewForSheet(ref: SheetRef): PreviewOutcome {
  const { targetMode } = ref.config
  if (targetMode === null) {
    return { ok: false, message: 'Destino da aba não escolhido.' }
  }
  try {
    const preview = buildSheetPreview(ref.file, ref.sheet, ref.profile, {
      targetMode,
      salesMapping: ref.config.salesMapping,
      stockMapping: ref.config.stockMapping,
      competenceOverride: resolveCompetenceOverride(ref.config.competence),
    })
    return { ok: true, preview }
  } catch {
    return {
      ok: false,
      message: 'Não foi possível preparar a prévia desta aba com o mapeamento atual. As demais abas não foram afetadas.',
    }
  }
}

// ---------------------------------------------------------------------------
// Seleção e filtros de linhas
// ---------------------------------------------------------------------------

export type CandidateRow = PreparedSalesRow | PreparedStockRow

export function getCandidateRows(preview: PreparedSheetPreview): readonly CandidateRow[] {
  return preview.targetMode === 'initial_stock' ? preview.stockRows : preview.salesRows
}

/**
 * Seleção inicial: somente linhas prontas. Defesa adicional ao contrato: nunca parte
 * marcada uma linha com pendência ou que exija confirmação (CA-26).
 */
export function createSafeInitialSelection(preview: PreparedSheetPreview): SheetLocalSelectionState {
  const base = createInitialSheetSelection(preview)
  const safeIds = new Set(
    getCandidateRows(preview)
      .filter((row) => !row.hasPendingReview && !row.requiresConfirmation)
      .map((row) => row.id),
  )
  return {
    sheetKey: base.sheetKey,
    selectedRowIds: base.selectedRowIds.filter((id) => safeIds.has(id)),
    confirmedPendingRowIds: [],
  }
}

export type RowStatusFilter = 'all' | 'pending' | 'ready' | 'selected' | 'unselected'

export interface RowFilterInput {
  readonly search: string
  readonly status: RowStatusFilter
}

function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

export function filterCandidateRows(
  rows: readonly CandidateRow[],
  selectedIds: ReadonlySet<string>,
  filter: RowFilterInput,
): readonly CandidateRow[] {
  const needle = normalizeSearch(filter.search)
  return rows.filter((row) => {
    if (filter.status === 'pending' && !row.hasPendingReview) {
      return false
    }
    if (filter.status === 'ready' && row.hasPendingReview) {
      return false
    }
    if (filter.status === 'selected' && !selectedIds.has(row.id)) {
      return false
    }
    if (filter.status === 'unselected' && selectedIds.has(row.id)) {
      return false
    }
    if (needle === '') {
      return true
    }
    const haystack = normalizeSearch(
      `${row.rawProductName ?? ''} L${row.provenance.rowNumber} ${row.provenance.rowNumber}`,
    )
    return haystack.includes(needle)
  })
}

export interface MissingAmountCounts {
  readonly selectedWithoutCalculatedCost: number
  readonly selectedWithoutCalculatedRevenue: number
}

/**
 * Linhas selecionadas sem total calculável. Os somatórios do contrato ignoram valores
 * ausentes; a interface precisa dizer quantas linhas ficaram de fora em vez de sugerir zero.
 */
export function countSelectedMissingAmounts(
  preview: PreparedSheetPreview,
  selectedIds: ReadonlySet<string>,
): MissingAmountCounts {
  let cost = 0
  let revenue = 0
  if (preview.targetMode === 'initial_stock') {
    for (const row of preview.stockRows) {
      if (!selectedIds.has(row.id)) {
        continue
      }
      if (row.unitCostCents === null || row.quantity === null) {
        cost += 1
      }
      if (row.listedPriceCents === null || row.quantity === null) {
        revenue += 1
      }
    }
  } else {
    for (const row of preview.salesRows) {
      if (!selectedIds.has(row.id)) {
        continue
      }
      if (row.calculatedTotalCostCents === null) {
        cost += 1
      }
      if (row.calculatedTotalRevenueCents === null) {
        revenue += 1
      }
    }
  }
  return { selectedWithoutCalculatedCost: cost, selectedWithoutCalculatedRevenue: revenue }
}

export function pageCountFor(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize))
}

/**
 * "Selecionar todas as prontas": acrescenta as linhas sem pendência e mantém as pendentes
 * que o usuário já incluiu de forma explícita. Nunca marca uma pendente por conta própria.
 */
export function selectAllReadyKeepingConfirmed(
  preview: PreparedSheetPreview,
  current: SheetLocalSelectionState,
): SheetLocalSelectionState {
  const ready = getCandidateRows(preview)
    .filter((row) => !row.hasPendingReview && !row.requiresConfirmation)
    .map((row) => row.id)
  const existing = new Set(getCandidateRows(preview).map((row) => row.id))
  const confirmed = current.confirmedPendingRowIds.filter((id) => existing.has(id))
  return {
    sheetKey: current.sheetKey,
    selectedRowIds: Array.from(new Set([...ready, ...confirmed])),
    confirmedPendingRowIds: confirmed,
  }
}

export function describeImportNote(message: string): string {
  return message
    .replace(/(?:segue|continua) em MIG-04(?: \(D-17\/D-23\))?/g, 'está prevista para uma etapa futura')
    .replace(/ \((?:MIG|D)-\d{2}(?:\/(?:MIG|D)-\d{2})*\)/g, '')
    .replace(/1:N ou N:1/g, 'um registro ligado a vários')
}
