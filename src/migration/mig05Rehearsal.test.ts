// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  buildMigrationPreviewReportFile,
  buildSheetPreview,
  createInitialSheetSelection,
  detectSheetProfile,
  parseLocalMigrationBatch,
  toggleRowSelection,
  type LocalFilePayload,
  type PreparedSheetPreview,
} from './index'

/**
 * MIG-05 — ensaio de prévia com corpus 100% sintético (estrutura do DOCUMENTO_MESTRE 3.10.1).
 * O corpus vem do próprio harness do E2E (`scripts/verify-mig01-app-supabase-e2e.mjs`); aqui o parser REAL
 * lê os bytes e as contagens/centavos são comparados com o manifesto calculado de forma independente.
 * Nada é gravado em disco nem enviado à rede.
 */

interface CorpusRow {
  readonly globalIndex: number
  readonly rowNumber: number
  readonly productText: string | null
  readonly isNumericName: boolean
  readonly unitCostCents: number | null
  readonly quantity: number | null
  readonly unitPriceCents: number | null
  readonly isExplicitZeroCost: boolean
  readonly typedTotalCostDivergenceCents: number
  readonly expectedCalculatedCostCents: number | null
  readonly expectedCalculatedRevenueCents: number | null
  readonly expectedComplete: boolean
  readonly expectedPending: boolean
}

interface CorpusFile {
  readonly kind: 'monthly' | 'empty_model'
  readonly fileName: string
  readonly competence: string | null
  readonly sheetName: string
  readonly headerRow: number
  readonly totalRow: number
  readonly sectionRow: number
  readonly reportRow: number
  readonly expenseRows: readonly { readonly rowNumber: number; readonly label: string; readonly cents: number }[]
  readonly informedTotalCostCents: number
  readonly informedTotalRevenueCents: number
  readonly bytes: Uint8Array
  readonly rows: readonly CorpusRow[]
}

interface CorpusSummary {
  readonly monthlyFileCount: number
  readonly emptyModelCount: number
  readonly candidateCount: number
  readonly completeCount: number
  readonly incompleteCount: number
  readonly explicitZeroCostCount: number
  readonly numericNameCount: number
  readonly typedCostDivergenceCount: number
  readonly pendingCount: number
  readonly readyCount: number
  readonly totalRowsAt18: number
  readonly totalRowsAt38: number
  readonly expenseLineCount: number
  readonly calculatedCostCents: number
  readonly calculatedRevenueCents: number
  readonly readyCalculatedCostCents: number
  readonly readyCalculatedRevenueCents: number
}

interface HarnessModule {
  readonly buildMig05Corpus: () => { readonly files: readonly CorpusFile[]; readonly summary: CorpusSummary }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function loadCorpus() {
  const harnessUrl = new URL('../../scripts/verify-mig01-app-supabase-e2e.mjs', import.meta.url).href
  const harness = (await import(/* @vite-ignore */ harnessUrl)) as HarnessModule
  return harness.buildMig05Corpus()
}

async function previewCorpus() {
  const corpus = await loadCorpus()
  const payloads: LocalFilePayload[] = corpus.files.map((file) => ({ fileName: file.fileName, bytes: file.bytes }))
  const batch = await parseLocalMigrationBatch(payloads, { preparedAt: '2026-12-12T12:00:00.000Z' })
  const previews = new Map<string, PreparedSheetPreview>()
  const profiles = new Map<string, ReturnType<typeof detectSheetProfile>>()
  const hashes = new Map<string, string>()
  batch.outcomes.forEach((outcome, index) => {
    const source = corpus.files[index]!
    expect(outcome.ok, `${source.fileName} deve ser lido`).toBe(true)
    if (!outcome.ok) {
      return
    }
    expect(outcome.file.sheets).toHaveLength(1)
    const sheet = outcome.file.sheets[0]!
    const profile = detectSheetProfile(outcome.file, sheet)
    profiles.set(source.fileName, profile)
    hashes.set(source.fileName, outcome.file.contentSha256)
    previews.set(
      source.fileName,
      buildSheetPreview(outcome.file, sheet, profile, { targetMode: 'historical_sales' }),
    )
  })
  return { corpus, previews, profiles, hashes }
}

describe('MIG-05 ensaio sintético da prévia (parser real)', () => {
  it('gera o corpus com a estrutura do DOCUMENTO_MESTRE 3.10.1', async () => {
    const { files, summary } = await loadCorpus()
    expect(summary).toMatchObject({
      monthlyFileCount: 10,
      emptyModelCount: 1,
      candidateCount: 72,
      completeCount: 63,
      incompleteCount: 9,
      explicitZeroCostCount: 4,
      numericNameCount: 2,
      totalRowsAt18: 6,
      totalRowsAt38: 4,
    })
    expect(files).toHaveLength(11)
    expect(files.filter((file) => file.kind === 'monthly').map((file) => file.competence)).toEqual([
      '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12',
    ])
    expect(new Set(files.map((file) => file.fileName)).size).toBe(11)
    expect(summary.expenseLineCount).toBeGreaterThanOrEqual(1)
  })

  it('o parser real reproduz contagens, cabeçalho na linha 7 e TOTAL nas linhas 18 ou 38', async () => {
    const { corpus, previews, profiles } = await previewCorpus()
    let candidates = 0
    let complete = 0
    let incomplete = 0
    let zeroCost = 0
    let numeric = 0
    for (const file of corpus.files.filter((f) => f.kind === 'monthly')) {
      const profile = profiles.get(file.fileName)!
      const preview = previews.get(file.fileName)!
      expect(profile.layoutKind, file.fileName).toBe('monthly_sales')
      expect(profile.headerRowNumber, file.fileName).toBe(7)
      expect(profile.totalRowNumbers, file.fileName).toContain(file.totalRow)
      expect([18, 38]).toContain(file.totalRow)
      expect(preview.salesRows, file.fileName).toHaveLength(file.rows.length)
      candidates += preview.salesRows.length
      complete += preview.salesRows.filter((row) => row.isCompleteBasicFields).length
      incomplete += preview.salesRows.filter((row) => !row.isCompleteBasicFields).length
      zeroCost += preview.salesRows.filter((row) => row.isExplicitZeroCost).length
      numeric += preview.salesRows.filter((row) => row.isNumericProductName).length
    }
    expect({ candidates, complete, incomplete, zeroCost, numeric }).toEqual({
      candidates: 72,
      complete: 63,
      incomplete: 9,
      zeroCost: 4,
      numeric: 2,
    })
  })

  it('mantém TOTAL, despesas e relatório final fora das candidatas e preserva a proveniência por linha', async () => {
    const { corpus, previews, hashes } = await previewCorpus()
    for (const file of corpus.files) {
      const preview = previews.get(file.fileName)!
      const candidateRows = new Set(preview.salesRows.map((row) => row.provenance.rowNumber))
      expect(candidateRows.has(file.totalRow), `${file.fileName}: TOTAL não é candidata`).toBe(false)
      expect(candidateRows.has(file.sectionRow)).toBe(false)
      expect(candidateRows.has(file.reportRow)).toBe(false)
      for (const expense of file.expenseRows) {
        expect(candidateRows.has(expense.rowNumber), `${file.fileName}: despesa ${expense.label}`).toBe(false)
      }
      expect(preview.controlRows.some((row) => row.rowNumber === file.totalRow)).toBe(true)
      expect(
        preview.expenseRows.map((row) => ({
          rowNumber: row.provenance.rowNumber,
          label: row.label,
          cents: row.informedAmountCents,
          fileName: row.provenance.fileName,
        })),
      ).toEqual(
        file.expenseRows.map((row) => ({
          rowNumber: row.rowNumber,
          label: row.label,
          cents: row.cents,
          fileName: file.fileName,
        })),
      )
      expect(
        Object.fromEntries(preview.controlRows.map((row) => [row.rowNumber, row.kind])),
      ).toEqual({
        [file.totalRow]: 'total',
        [file.sectionRow]: 'section_header',
        [file.reportRow]: 'final_report',
      })
      const sha = await sha256Hex(file.bytes)
      expect(hashes.get(file.fileName)).toBe(sha)
      for (const row of preview.salesRows) {
        expect(row.provenance).toMatchObject({
          fileName: file.fileName,
          contentSha256: sha,
          sheetName: file.sheetName,
        })
      }
    }
  })

  it('confere cada linha candidata e os totais em centavos contra o cálculo independente', async () => {
    const { corpus, previews } = await previewCorpus()
    let calculatedCost = 0
    let calculatedRevenue = 0
    let readyCost = 0
    let readyRevenue = 0
    let pending = 0
    let selected = 0
    for (const file of corpus.files.filter((f) => f.kind === 'monthly')) {
      const preview = previews.get(file.fileName)!
      const byRow = new Map(preview.salesRows.map((row) => [row.provenance.rowNumber, row]))
      for (const expected of file.rows) {
        const actual = byRow.get(expected.rowNumber)
        expect(actual, `${file.fileName} linha ${expected.rowNumber}`).toBeDefined()
        if (!actual) {
          continue
        }
        const label = `${file.fileName} linha ${expected.rowNumber}`
        expect(actual.isCompleteBasicFields, label).toBe(expected.expectedComplete)
        expect(actual.isExplicitZeroCost, label).toBe(expected.isExplicitZeroCost)
        expect(actual.isNumericProductName, label).toBe(expected.isNumericName)
        expect(actual.hasPendingReview, label).toBe(expected.expectedPending)
        expect(actual.defaultSelected, label).toBe(!expected.expectedPending && expected.expectedComplete)
        expect(actual.unitCostCents, label).toBe(expected.unitCostCents)
        expect(actual.quantity, label).toBe(expected.quantity)
        expect(actual.calculatedTotalCostCents, label).toBe(expected.expectedCalculatedCostCents)
        expect(actual.calculatedTotalRevenueCents, label).toBe(expected.expectedCalculatedRevenueCents)
        if (expected.typedTotalCostDivergenceCents !== 0) {
          expect(actual.issues.some((issue) => issue.code === 'total_cost_divergence'), label).toBe(true)
        }
        calculatedCost += actual.calculatedTotalCostCents ?? 0
        calculatedRevenue += actual.calculatedTotalRevenueCents ?? 0
        if (actual.defaultSelected) {
          selected += 1
          readyCost += actual.calculatedTotalCostCents ?? 0
          readyRevenue += actual.calculatedTotalRevenueCents ?? 0
        }
        if (actual.hasPendingReview) {
          pending += 1
        }
      }
    }
    for (const file of corpus.files) {
      const { totals } = previews.get(file.fileName)!
      // TOTAL digitado na planilha (cache de fórmula) = soma dos custos totais digitados/em cache, em centavos.
      expect(totals.sheetControlTotalCostCents, file.fileName).toBe(
        file.kind === 'monthly' ? file.informedTotalCostCents : 0,
      )
      expect(totals.sheetControlTotalRevenueCents, file.fileName).toBe(
        file.kind === 'monthly' ? file.informedTotalRevenueCents : 0,
      )
    }
    expect(calculatedCost).toBe(corpus.summary.calculatedCostCents)
    expect(calculatedRevenue).toBe(corpus.summary.calculatedRevenueCents)
    expect(pending).toBe(corpus.summary.pendingCount)
    expect(selected).toBe(corpus.summary.readyCount)
    expect(readyCost).toBe(corpus.summary.readyCalculatedCostCents)
    expect(readyRevenue).toBe(corpus.summary.readyCalculatedRevenueCents)
  })

  it('o modelo vazio não produz nenhuma candidata', async () => {
    const { corpus, previews } = await previewCorpus()
    const model = corpus.files.find((file) => file.kind === 'empty_model')!
    const preview = previews.get(model.fileName)!
    expect(preview.salesRows).toHaveLength(0)
  })

  it('exporta a conferência por aba, com seleção atual, origem e centavos exatos', async () => {
    const { corpus, previews, profiles, hashes } = await previewCorpus()
    const model = corpus.files.find((file) => file.kind === 'empty_model')!
    const monthly = corpus.files.filter((file) => file.kind === 'monthly')
    const emptySheet = {
      fileName: model.fileName,
      contentSha256: hashes.get(model.fileName)!,
      sheetName: model.sheetName,
      sheetIndex: 0,
      layoutKind: profiles.get(model.fileName)!.layoutKind,
    }
    const rejectedFile = { fileName: 'rejeitado.xlsx', contentSha256: null, reasonCode: 'parse_failed' }
    const file = buildMigrationPreviewReportFile({
      sheets: [
        ...monthly.map(({ fileName }) => {
          const preview = previews.get(fileName)!
          return { status: 'prepared' as const, preview, selection: createInitialSheetSelection(preview) }
        }),
        { status: 'skipped', ...emptySheet, reason: 'empty_sheet' },
        { status: 'failed', ...emptySheet, sheetName: 'Falhou', sheetIndex: 1, reason: 'preview_failed' },
      ],
      rejectedFiles: [rejectedFile],
    })
    expect(file).toMatchObject({
      filename: 'relatorio-previa-migracao.json',
      mimeType: 'application/json;charset=utf-8',
    })
    const report = JSON.parse(file.content)
    expect(report).toMatchObject({
      schemaVersion: 'migration-preview-report.v1',
      effect: 'preview_only',
      rejectedFiles: [rejectedFile],
      sheets: expect.arrayContaining([
        { status: 'skipped', ...emptySheet, reason: 'empty_sheet' },
        { status: 'failed', ...emptySheet, sheetName: 'Falhou', sheetIndex: 1, reason: 'preview_failed' },
      ]),
    })
    expect(report.sheets).toHaveLength(monthly.length + 2)
    let selectedCost = 0n
    let selectedRevenue = 0n
    let selectedCount = 0
    for (const [index, source] of monthly.entries()) {
      const sheet = report.sheets[index]
      expect(sheet).toMatchObject({
        status: 'prepared',
        fileName: source.fileName,
        sheetName: source.sheetName,
        contentSha256: hashes.get(source.fileName),
        headerRowNumber: source.headerRow,
        mappingVersion: previews.get(source.fileName)!.mappingVersion,
        totals: {
          sheetControlTotalCostCents: String(source.informedTotalCostCents),
          sheetControlTotalRevenueCents: String(source.informedTotalRevenueCents),
        },
      })
      expect(sheet.salesRows).toHaveLength(source.rows.length)
      expect(sheet.expenseRows).toEqual(source.expenseRows.map(({ rowNumber, cents }) => expect.objectContaining({
        rowNumber, informedAmountCents: String(cents),
      })))
      expect(sheet.controlRows).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'total', rowNumber: source.totalRow }),
      ]))
      for (const [rowIndex, expected] of source.rows.entries()) {
        const row = sheet.salesRows[rowIndex]
        expect(row).toMatchObject({
          rowNumber: expected.rowNumber,
          selected: expected.expectedComplete && !expected.expectedPending,
          pending: expected.expectedPending,
          isExplicitZeroCost: expected.isExplicitZeroCost,
          calculatedTotalCostCents: expected.expectedCalculatedCostCents?.toString() ?? null,
          calculatedTotalRevenueCents: expected.expectedCalculatedRevenueCents?.toString() ?? null,
        })
        if (expected.typedTotalCostDivergenceCents !== 0) {
          expect(row.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'total_cost_divergence' })]))
        }
      }
      selectedCount += sheet.selection.selectedRowsCount
      selectedCost += BigInt(sheet.selection.cost.subtotalCents ?? 0)
      selectedRevenue += BigInt(sheet.selection.revenue.subtotalCents ?? 0)
    }
    expect(selectedCount).toBe(corpus.summary.readyCount)
    expect(selectedCost).toBe(BigInt(corpus.summary.readyCalculatedCostCents))
    expect(selectedRevenue).toBe(BigInt(corpus.summary.readyCalculatedRevenueCents))
    expect(file.content).not.toMatch(/"(rawProductName|rawSummaryText|previewText|stableOriginKey|fileId|sheetKey|note)"/)
  })

  it('preserva zero declarado, falta de valor e a confirmação somente local da seleção', async () => {
    const { previews } = await previewCorpus()
    const reports = Array.from(previews.values()).flatMap((preview) => {
      const zeroRow = preview.salesRows.find((row) => row.isExplicitZeroCost && row.calculatedTotalCostCents === 0)
      const missingRow = preview.salesRows.find((row) => row.calculatedTotalCostCents === null && row.hasPendingReview)
      return [zeroRow, missingRow].flatMap((row) => row ? [{
        status: 'prepared' as const,
        preview,
        selection: toggleRowSelection(preview, {
          sheetKey: preview.sheetKey,
          selectedRowIds: [],
          confirmedPendingRowIds: [],
        }, row.id),
      }] : [])
    })
    const file = buildMigrationPreviewReportFile({ sheets: reports, rejectedFiles: [] })
    const { sheets } = JSON.parse(file.content)
    expect(sheets).toEqual(expect.arrayContaining([
      expect.objectContaining({
        selection: expect.objectContaining({ cost: { subtotalCents: '0', knownRows: 1, totalRows: 1 } }),
      }),
      expect.objectContaining({
        selection: expect.objectContaining({
          selectedPendingRowsCount: 1,
          cost: { subtotalCents: null, knownRows: 0, totalRows: 1 },
        }),
        salesRows: expect.arrayContaining([expect.objectContaining({
          selected: true, pending: true, pendingSelectionAcknowledged: true,
        })]),
      }),
    ]))
  })
})
