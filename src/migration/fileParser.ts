import { parseCsvBytes } from './csvReader'
import {
  DEFAULT_MIGRATION_LIMITS,
  formatBytesHuman,
  type MigrationLimits,
} from './limits'
import { computeSha256Hex, validateFileExtensionAndSize } from './security'
import type { CsvDelimiter, ParsedFileOutcome } from './types'
import { parseXlsxBytes } from './xlsxReader'

export interface LocalFilePayload {
  readonly fileName: string
  readonly bytes: Uint8Array
  readonly delimiterOverride?: CsvDelimiter | null
}

/**
 * Lê um único arquivo local (.xlsx ou .csv) a partir de bytes em memória,
 * sem alterar o arquivo original e sem qualquer chamada de rede ou escrita.
 */
export async function parseLocalMigrationPayload(
  payload: LocalFilePayload,
  options: {
    readonly fileId: string
    readonly preparedAt?: string
    readonly limits?: MigrationLimits
  },
): Promise<ParsedFileOutcome> {
  const limits = options.limits ?? DEFAULT_MIGRATION_LIMITS
  const preparedAt = options.preparedAt ?? new Date().toISOString()
  const sizeBytes = payload.bytes.byteLength

  const validation = validateFileExtensionAndSize(payload.fileName, sizeBytes, limits)
  if (!validation.ok) {
    return {
      ok: false,
      fileId: options.fileId,
      fileName: payload.fileName,
      sizeBytes,
      contentSha256: null,
      error: validation.error,
    }
  }

  const contentSha256 = await computeSha256Hex(payload.bytes)

  if (validation.extension === '.xlsx') {
    const parsed = parseXlsxBytes(payload.bytes, limits)
    if (!parsed.ok) {
      return {
        ok: false,
        fileId: options.fileId,
        fileName: payload.fileName,
        sizeBytes,
        contentSha256,
        error: parsed.error,
      }
    }

    return {
      ok: true,
      file: {
        fileId: options.fileId,
        fileName: payload.fileName,
        extension: '.xlsx',
        sizeBytes,
        contentSha256,
        preparedAt,
        detectedDelimiter: null,
        date1904: parsed.workbook.date1904,
        sheets: parsed.workbook.sheets,
      },
    }
  }

  const parsedCsv = parseCsvBytes(payload.bytes, {
    sheetName: 'CSV',
    delimiterOverride: payload.delimiterOverride,
    limits,
  })
  if (!parsedCsv.ok) {
    return {
      ok: false,
      fileId: options.fileId,
      fileName: payload.fileName,
      sizeBytes,
      contentSha256,
      error: parsedCsv.error,
    }
  }

  return {
    ok: true,
    file: {
      fileId: options.fileId,
      fileName: payload.fileName,
      extension: '.csv',
      sizeBytes,
      contentSha256,
      preparedAt,
      detectedDelimiter: parsedCsv.delimiter,
      date1904: false,
      sheets: [parsedCsv.sheet],
    },
  }
}

export interface BatchParseResult {
  readonly outcomes: readonly ParsedFileOutcome[]
  readonly batchErrors: readonly string[]
}

/**
 * Processa seleção múltipla de arquivos locais respeitando limites proporcionais
 * de quantidade e tamanho total do lote. Um arquivo inválido é isolado e recusado
 * sem comprometer os demais arquivos válidos selecionados.
 */
export async function parseLocalMigrationBatch(
  payloads: readonly LocalFilePayload[],
  options: {
    readonly limits?: MigrationLimits
    readonly preparedAt?: string
    readonly idPrefix?: string
  } = {},
): Promise<BatchParseResult> {
  const limits = options.limits ?? DEFAULT_MIGRATION_LIMITS
  const preparedAt = options.preparedAt ?? new Date().toISOString()
  const idPrefix = options.idPrefix ?? 'file'
  const batchErrors: string[] = []

  const effectivePayloads = payloads.slice(0, limits.maxFilesPerSelection)
  if (payloads.length > limits.maxFilesPerSelection) {
    batchErrors.push(
      `Foram selecionados ${payloads.length} arquivos, mas o limite por lote é de ${limits.maxFilesPerSelection}. Somente os ${limits.maxFilesPerSelection} primeiros foram processados.`,
    )
  }

  let runningTotalBytes = 0
  const outcomes: ParsedFileOutcome[] = []

  for (let i = 0; i < effectivePayloads.length; i += 1) {
    const payload = effectivePayloads[i]!
    const fileId = `${idPrefix}-${i + 1}`
    const sizeBytes = payload.bytes.byteLength

    if (runningTotalBytes + sizeBytes > limits.maxTotalSelectionBytes) {
      outcomes.push({
        ok: false,
        fileId,
        fileName: payload.fileName,
        sizeBytes,
        contentSha256: null,
        error: {
          code: 'total_size_exceeded',
          message: `Lote excede o limite acumulado de ${formatBytesHuman(limits.maxTotalSelectionBytes)}.`,
        },
      })
      continue
    }

    runningTotalBytes += sizeBytes
    const outcome = await parseLocalMigrationPayload(payload, {
      fileId,
      preparedAt,
      limits,
    })
    outcomes.push(outcome)
  }

  return { outcomes, batchErrors }
}

/**
 * Converte FileList / File[] do navegador em LocalFilePayload sem mutar os arquivos originais.
 */
export async function readBrowserFilesToPayloads(files: readonly File[]): Promise<readonly LocalFilePayload[]> {
  const results: LocalFilePayload[] = []
  for (const file of files) {
    const buffer =
      typeof file.arrayBuffer === 'function'
        ? await file.arrayBuffer()
        : await new Response(file).arrayBuffer()
    results.push({
      fileName: file.name,
      bytes: new Uint8Array(buffer),
    })
  }
  return results
}
