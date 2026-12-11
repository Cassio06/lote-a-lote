import { parseCsvBytes } from './csvReader'
import {
  DEFAULT_MIGRATION_LIMITS,
  formatBytesHuman,
  type AllowedMigrationExtension,
  type MigrationLimits,
} from './limits'
import { computeSha256Hex, validateFileExtensionAndSize } from './security'
import type {
  BatchUsageSummary,
  CsvDelimiter,
  CsvEncodingOption,
  DuplicateContentGroup,
  MigrationBatchNotice,
  MigrationBatchSessionContext,
  ParsedFileOutcome,
} from './types'
import { parseXlsxBytes } from './xlsxReader'

export interface LocalFilePayload {
  readonly fileName: string
  readonly bytes: Uint8Array
  readonly delimiterOverride?: CsvDelimiter | null
  readonly encodingOverride?: CsvEncodingOption | null
}

/**
 * Gera identificador estável de sessão por conteúdo e ocorrência,
 * evitando colisão quando dois arquivos possuem o mesmo nome ou o mesmo conteúdo.
 */
export function buildSessionFileId(contentSha256: string, occurrence: number): string {
  const safeOccurrence = Number.isInteger(occurrence) && occurrence >= 1 ? occurrence : 1
  return `${contentSha256.slice(0, 12)}-occ${safeOccurrence}`
}

function parseValidatedMigrationBytes(params: {
  readonly fileId: string
  readonly fileName: string
  readonly extension: AllowedMigrationExtension
  readonly bytes: Uint8Array
  readonly contentSha256: string
  readonly preparedAt: string
  readonly limits: MigrationLimits
  readonly delimiterOverride?: CsvDelimiter | null
  readonly encodingOverride?: CsvEncodingOption | null
}): ParsedFileOutcome {
  const {
    fileId,
    fileName,
    extension,
    bytes,
    contentSha256,
    preparedAt,
    limits,
    delimiterOverride,
    encodingOverride,
  } = params
  const sizeBytes = bytes.byteLength

  if (extension === '.xlsx') {
    const parsed = parseXlsxBytes(bytes, limits)
    if (!parsed.ok) {
      return {
        ok: false,
        fileId,
        fileName,
        sizeBytes,
        contentSha256,
        error: parsed.error,
      }
    }

    return {
      ok: true,
      file: {
        fileId,
        fileName,
        extension: '.xlsx',
        sizeBytes,
        contentSha256,
        preparedAt,
        detectedDelimiter: null,
        detectedEncoding: null,
        date1904: parsed.workbook.date1904,
        totalCells: parsed.workbook.totalCells,
        fileWarnings: parsed.workbook.warnings,
        sheets: parsed.workbook.sheets,
      },
    }
  }

  const parsedCsv = parseCsvBytes(bytes, {
    sheetName: 'CSV',
    delimiterOverride,
    encodingOverride,
    limits,
  })
  if (!parsedCsv.ok) {
    return {
      ok: false,
      fileId,
      fileName,
      sizeBytes,
      contentSha256,
      error: parsedCsv.error,
    }
  }

  return {
    ok: true,
    file: {
      fileId,
      fileName,
      extension: '.csv',
      sizeBytes,
      contentSha256,
      preparedAt,
      detectedDelimiter: parsedCsv.delimiter,
      detectedEncoding: parsedCsv.detectedEncoding,
      date1904: false,
      totalCells: parsedCsv.sheet.cellCount,
      fileWarnings: parsedCsv.warnings,
      sheets: [parsedCsv.sheet],
    },
  }
}

/**
 * Lê um único arquivo local (.xlsx ou .csv) a partir de bytes em memória,
 * sem alterar o arquivo original e sem qualquer chamada de rede ou escrita.
 */
export async function parseLocalMigrationPayload(
  payload: LocalFilePayload,
  options: {
    readonly fileId?: string
    readonly occurrence?: number
    readonly preparedAt?: string
    readonly limits?: MigrationLimits
  } = {},
): Promise<ParsedFileOutcome> {
  const limits = options.limits ?? DEFAULT_MIGRATION_LIMITS
  const preparedAt = options.preparedAt ?? new Date().toISOString()
  const sizeBytes = payload.bytes.byteLength

  const validation = validateFileExtensionAndSize(payload.fileName, sizeBytes, limits)
  if (!validation.ok) {
    return {
      ok: false,
      fileId: options.fileId ?? 'rejected-1',
      fileName: payload.fileName,
      sizeBytes,
      contentSha256: null,
      error: validation.error,
    }
  }

  const contentSha256 = await computeSha256Hex(payload.bytes)
  const resolvedFileId = options.fileId ?? buildSessionFileId(contentSha256, options.occurrence ?? 1)

  return parseValidatedMigrationBytes({
    fileId: resolvedFileId,
    fileName: payload.fileName,
    extension: validation.extension,
    bytes: payload.bytes,
    contentSha256,
    preparedAt,
    limits,
    delimiterOverride: payload.delimiterOverride,
    encodingOverride: payload.encodingOverride,
  })
}

export interface BatchParseResult {
  readonly outcomes: readonly ParsedFileOutcome[]
  readonly batchErrors: readonly MigrationBatchNotice[]
  readonly duplicateContentGroups: readonly DuplicateContentGroup[]
  readonly usage: BatchUsageSummary
}

export interface ParseLocalMigrationBatchOptions {
  readonly limits?: MigrationLimits
  readonly preparedAt?: string
  readonly idPrefix?: string
  readonly sessionContext?: MigrationBatchSessionContext
  readonly signal?: AbortSignal
}

interface LazyBatchItem {
  readonly fileName: string
  readonly declaredSizeBytes: number
  readonly delimiterOverride?: CsvDelimiter | null
  readonly encodingOverride?: CsvEncodingOption | null
  readonly loadBytes: () => Promise<Uint8Array>
}

async function runBatchPipeline(
  items: readonly LazyBatchItem[],
  options: ParseLocalMigrationBatchOptions = {},
): Promise<BatchParseResult> {
  const limits = options.limits ?? DEFAULT_MIGRATION_LIMITS
  const preparedAt = options.preparedAt ?? new Date().toISOString()
  const idPrefix = options.idPrefix ?? 'batch'
  const session = options.sessionContext
  const batchErrors: MigrationBatchNotice[] = []

  const existingFiles = Math.max(0, session?.existingFileCount ?? 0)
  let runningTotalBytes = Math.max(0, session?.existingTotalBytes ?? 0)
  let runningTotalCells = Math.max(0, session?.existingTotalCells ?? 0)
  let runningFilesCount = existingFiles

  const occurrenceByHash = new Map<string, number>()
  if (session?.nextOccurrenceByHash) {
    for (const [hash, nextOcc] of Object.entries(session.nextOccurrenceByHash)) {
      occurrenceByHash.set(hash, Math.max(1, nextOcc))
    }
  }

  const hashEntriesMap = new Map<string, { fileIds: string[]; fileNames: string[] }>()
  if (session?.existingHashesByFileId) {
    for (const [existingFileId, hash] of Object.entries(session.existingHashesByFileId)) {
      const group = hashEntriesMap.get(hash) ?? { fileIds: [], fileNames: [] }
      group.fileIds.push(existingFileId)
      group.fileNames.push(session.existingFileNamesByFileId?.[existingFileId] ?? existingFileId)
      hashEntriesMap.set(hash, group)
      if (!occurrenceByHash.has(hash)) {
        occurrenceByHash.set(hash, group.fileIds.length + 1)
      }
    }
  }

  const remainingFileSlots = Math.max(0, limits.maxFilesPerSelection - existingFiles)
  const effectiveItems = items.slice(0, remainingFileSlots)
  if (items.length > remainingFileSlots) {
    batchErrors.push({
      code: 'too_many_files',
      severity: 'warning',
      message:
        remainingFileSlots === 0
          ? `O limite acumulado de ${limits.maxFilesPerSelection} arquivos na sessão já foi atingido.`
          : `Foram selecionados ${items.length} arquivos, mas apenas ${remainingFileSlots} cabem no limite acumulado de ${limits.maxFilesPerSelection} na sessão.`,
    })
  }

  const outcomes: ParsedFileOutcome[] = []
  let rejectedSeq = 0

  for (let i = 0; i < effectiveItems.length; i += 1) {
    const item = effectiveItems[i]!
    const declaredSize = item.declaredSizeBytes

    if (options.signal?.aborted) {
      rejectedSeq += 1
      batchErrors.push({
        code: 'cancelled',
        severity: 'warning',
        message: 'Leitura do lote interrompida por cancelamento antes de concluir todos os arquivos.',
      })
      outcomes.push({
        ok: false,
        fileId: `${idPrefix}-rejected-${rejectedSeq}`,
        fileName: item.fileName,
        sizeBytes: declaredSize,
        contentSha256: null,
        error: {
          code: 'cancelled',
          message: 'Leitura cancelada antes de processar este arquivo.',
        },
      })
      break
    }

    // Valida extensão e tamanho individual pelos metadados antes de carregar qualquer buffer em memória
    const preValidation = validateFileExtensionAndSize(item.fileName, declaredSize, limits)
    if (!preValidation.ok) {
      rejectedSeq += 1
      outcomes.push({
        ok: false,
        fileId: `${idPrefix}-rejected-${rejectedSeq}`,
        fileName: item.fileName,
        sizeBytes: declaredSize,
        contentSha256: null,
        error: preValidation.error,
      })
      continue
    }

    // Valida limite acumulado de bytes na sessão antes de ler o buffer
    if (runningTotalBytes + declaredSize > limits.maxTotalSelectionBytes) {
      rejectedSeq += 1
      outcomes.push({
        ok: false,
        fileId: `${idPrefix}-rejected-${rejectedSeq}`,
        fileName: item.fileName,
        sizeBytes: declaredSize,
        contentSha256: null,
        error: {
          code: 'total_size_exceeded',
          message: `Lote excede o limite acumulado de ${formatBytesHuman(limits.maxTotalSelectionBytes)} na sessão.`,
        },
      })
      continue
    }

    // Lê um arquivo por vez, isolando falhas de leitura (ex.: File.arrayBuffer rejeitado)
    let bytes: Uint8Array
    try {
      bytes = await item.loadBytes()
    } catch (err) {
      rejectedSeq += 1
      const detail = err instanceof Error ? err.message : undefined
      outcomes.push({
        ok: false,
        fileId: `${idPrefix}-rejected-${rejectedSeq}`,
        fileName: item.fileName,
        sizeBytes: declaredSize,
        contentSha256: null,
        error: {
          code: 'file_read_failed',
          message: 'Não foi possível ler os bytes locais deste arquivo no navegador.',
          ...(detail ? { detail } : {}),
        },
      })
      continue
    }

    if (options.signal?.aborted) {
      rejectedSeq += 1
      batchErrors.push({
        code: 'cancelled',
        severity: 'warning',
        message: 'Leitura do lote interrompida por cancelamento antes de concluir todos os arquivos.',
      })
      outcomes.push({
        ok: false,
        fileId: `${idPrefix}-rejected-${rejectedSeq}`,
        fileName: item.fileName,
        sizeBytes: bytes.byteLength,
        contentSha256: null,
        error: {
          code: 'cancelled',
          message: 'Leitura cancelada antes de concluir o processamento deste arquivo.',
        },
      })
      break
    }

    const actualSize = bytes.byteLength
    // Revalida tamanho real após leitura caso os metadados do File divirjam do buffer
    const actualValidation = validateFileExtensionAndSize(item.fileName, actualSize, limits)
    if (!actualValidation.ok) {
      rejectedSeq += 1
      outcomes.push({
        ok: false,
        fileId: `${idPrefix}-rejected-${rejectedSeq}`,
        fileName: item.fileName,
        sizeBytes: actualSize,
        contentSha256: null,
        error: actualValidation.error,
      })
      continue
    }

    if (runningTotalBytes + actualSize > limits.maxTotalSelectionBytes) {
      rejectedSeq += 1
      outcomes.push({
        ok: false,
        fileId: `${idPrefix}-rejected-${rejectedSeq}`,
        fileName: item.fileName,
        sizeBytes: actualSize,
        contentSha256: null,
        error: {
          code: 'total_size_exceeded',
          message: `Lote excede o limite acumulado de ${formatBytesHuman(limits.maxTotalSelectionBytes)} na sessão.`,
        },
      })
      continue
    }

    const contentSha256 = await computeSha256Hex(bytes)
    const occurrence = occurrenceByHash.get(contentSha256) ?? 1
    occurrenceByHash.set(contentSha256, occurrence + 1)
    const sessionFileId = buildSessionFileId(contentSha256, occurrence)

    const outcome = parseValidatedMigrationBytes({
      fileId: sessionFileId,
      fileName: item.fileName,
      extension: actualValidation.extension,
      bytes,
      contentSha256,
      preparedAt,
      limits,
      delimiterOverride: item.delimiterOverride,
      encodingOverride: item.encodingOverride,
    })

    if (!outcome.ok) {
      outcomes.push(outcome)
      continue
    }

    if (runningTotalCells + outcome.file.totalCells > limits.maxCellsPerBatch) {
      outcomes.push({
        ok: false,
        fileId: sessionFileId,
        fileName: item.fileName,
        sizeBytes: actualSize,
        contentSha256,
        error: {
          code: 'batch_cell_limit_exceeded',
          message: `Lote excede o limite acumulado de ${limits.maxCellsPerBatch} células preenchidas na sessão.`,
        },
      })
      continue
    }

    runningFilesCount += 1
    runningTotalBytes += actualSize
    runningTotalCells += outcome.file.totalCells
    outcomes.push(outcome)

    const group = hashEntriesMap.get(contentSha256) ?? { fileIds: [], fileNames: [] }
    group.fileIds.push(outcome.file.fileId)
    group.fileNames.push(outcome.file.fileName)
    hashEntriesMap.set(contentSha256, group)
  }

  const duplicateContentGroups: DuplicateContentGroup[] = []
  for (const [contentSha256, group] of hashEntriesMap.entries()) {
    if (group.fileIds.length > 1) {
      duplicateContentGroups.push({
        contentSha256,
        fileIds: group.fileIds,
        fileNames: group.fileNames,
      })
    }
  }

  if (duplicateContentGroups.length > 0) {
    batchErrors.push({
      code: 'duplicate_content_detected',
      severity: 'info',
      message: `${duplicateContentGroups.length} grupo(s) de arquivos com conteúdo idêntico detectado(s) na sessão (mesmo SHA-256).`,
    })
  }

  return {
    outcomes,
    batchErrors,
    duplicateContentGroups,
    usage: {
      filesCount: runningFilesCount,
      totalBytes: runningTotalBytes,
      totalCells: runningTotalCells,
    },
  }
}

/**
 * Processa seleção múltipla de payloads em memória respeitando limites acumulados
 * na sessão (arquivos, bytes e células). Um arquivo inválido é isolado e recusado
 * sem comprometer os demais arquivos válidos selecionados.
 */
export async function parseLocalMigrationBatch(
  payloads: readonly LocalFilePayload[],
  options: ParseLocalMigrationBatchOptions = {},
): Promise<BatchParseResult> {
  const lazyItems: readonly LazyBatchItem[] = payloads.map((payload) => ({
    fileName: payload.fileName,
    declaredSizeBytes: payload.bytes.byteLength,
    delimiterOverride: payload.delimiterOverride,
    encodingOverride: payload.encodingOverride,
    loadBytes: () => Promise.resolve(payload.bytes),
  }))

  return runBatchPipeline(lazyItems, options)
}

async function readSingleBrowserFileBytes(file: File): Promise<Uint8Array> {
  const buffer =
    typeof file.arrayBuffer === 'function'
      ? await file.arrayBuffer()
      : await new Response(file).arrayBuffer()
  return new Uint8Array(buffer)
}

/**
 * Processa diretamente objetos `File` do navegador validando contagem, extensão,
 * tamanho individual e teto acumulado pelos metadados ANTES de carregar cada buffer.
 * Lê um arquivo por vez, não retém bytes de arquivos descartados e isola falhas de
 * leitura (`file_read_failed`) sem interromper os arquivos elegíveis seguintes.
 */
export async function parseBrowserMigrationBatch(
  files: readonly File[],
  options: ParseLocalMigrationBatchOptions = {},
): Promise<BatchParseResult> {
  const lazyItems: readonly LazyBatchItem[] = files.map((file) => ({
    fileName: file.name,
    declaredSizeBytes: Number.isFinite(file.size) && file.size >= 0 ? file.size : 0,
    loadBytes: () => readSingleBrowserFileBytes(file),
  }))

  return runBatchPipeline(lazyItems, options)
}

/**
 * Converte FileList / File[] do navegador em LocalFilePayload sem mutar os arquivos originais.
 *
 * @deprecated Prefira `parseBrowserMigrationBatch`, que aplica os tetos pelos metadados antes
 * de carregar buffers em memória e isola falhas de leitura por arquivo.
 */
export async function readBrowserFilesToPayloads(files: readonly File[]): Promise<readonly LocalFilePayload[]> {
  const results: LocalFilePayload[] = []
  for (const file of files) {
    results.push({
      fileName: file.name,
      bytes: await readSingleBrowserFileBytes(file),
    })
  }
  return results
}
