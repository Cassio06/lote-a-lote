import { describe, expect, it } from 'vitest'
import {
  buildSheetPreview,
  detectSheetProfile,
  parseBrowserMigrationBatch,
  toggleRowSelection,
  type BatchParseResult,
  type PreparedSheetPreview,
} from '../../migration'
import {
  advanceOccurrences,
  buildInitialSheetConfig,
  buildPreviewForSheet,
  buildSessionContext,
  competenceToMonthValue,
  countSelectedMissingAmounts,
  createSafeInitialSelection,
  deriveDuplicateGroups,
  filterCandidateRows,
  getCandidateRows,
  listBlockingProblems,
  listSheetRefs,
  makeSheetKey,
  monthValueToChoice,
  pageCountFor,
  resolveCompetenceOverride,
  selectAllReadyKeepingConfirmed,
  type AcceptedFileEntry,
} from './migrationModel'
import { monthlyWorkbook, salesCsvFile, stockCsvFile } from './migrationTestFixtures'

async function accept(result: BatchParseResult): Promise<AcceptedFileEntry[]> {
  return result.outcomes.flatMap((outcome) =>
    outcome.ok
      ? [
          {
            kind: 'accepted' as const,
            file: outcome.file,
            profiles: outcome.file.sheets.map((sheet) => detectSheetProfile(outcome.file, sheet)),
          },
        ]
      : [],
  )
}

async function salesPreview(): Promise<PreparedSheetPreview> {
  const accepted = await accept(await parseBrowserMigrationBatch([salesCsvFile()]))
  const [ref] = listSheetRefs(accepted, {})
  const outcome = buildPreviewForSheet(ref!)
  if (!outcome.ok) {
    throw new Error(outcome.message)
  }
  return outcome.preview
}

describe('migrationModel · sessão', () => {
  it('monta o contexto acumulado de arquivos, bytes, células e identidade', async () => {
    const accepted = await accept(await parseBrowserMigrationBatch([salesCsvFile(), stockCsvFile()]))
    const context = buildSessionContext(accepted, { abc: 3 })
    expect(context.existingFileCount).toBe(2)
    expect(context.existingTotalBytes).toBe(accepted[0]!.file.sizeBytes + accepted[1]!.file.sizeBytes)
    expect(context.existingTotalCells).toBe(accepted[0]!.file.totalCells + accepted[1]!.file.totalCells)
    expect(Object.keys(context.existingHashesByFileId ?? {})).toHaveLength(2)
    expect(context.nextOccurrenceByHash).toEqual({ abc: 3 })
  })

  it('avança a ocorrência por hash sem nunca voltar, inclusive para arquivos recusados', async () => {
    const result = await parseBrowserMigrationBatch([salesCsvFile('a.csv'), salesCsvFile('b.csv')])
    const firstOutcome = result.outcomes[0]
    const hash = firstOutcome?.ok ? firstOutcome.file.contentSha256 : ''
    const first = advanceOccurrences({}, result.outcomes)
    expect(first[hash]).toBe(3)
    // Mesmo que o arquivo seja removido da sessão, o contador não regride.
    expect(advanceOccurrences(first, [])[hash]).toBe(3)
    const rejectedWithHash: BatchParseResult['outcomes'] = [
      {
        ok: false,
        fileId: `${hash.slice(0, 12)}-occ5`,
        fileName: 'x.csv',
        sizeBytes: 1,
        contentSha256: hash,
        error: { code: 'corrupted_file', message: 'x' },
      },
    ]
    expect(advanceOccurrences(first, rejectedWithHash)[hash]).toBe(6)
  })

  it('agrupa conteúdo idêntico entre arquivos presentes', async () => {
    const accepted = await accept(
      await parseBrowserMigrationBatch([salesCsvFile('a.csv'), salesCsvFile('b.csv'), stockCsvFile()]),
    )
    const groups = deriveDuplicateGroups(accepted)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.fileNames).toEqual(['a.csv', 'b.csv'])
    expect(deriveDuplicateGroups(accepted.slice(1))).toHaveLength(0)
  })
})

describe('migrationModel · configuração e competência', () => {
  it('inclui por padrão só abas legíveis: oculta e vazia ficam de fora', async () => {
    const accepted = await accept(await parseBrowserMigrationBatch([monthlyWorkbook()]))
    const refs = listSheetRefs(accepted, {})
    expect(refs.map((ref) => [ref.sheet.name, ref.config.included])).toEqual([
      ['Planilha de Lucro por Venda', true],
      ['Rascunho oculto', false],
    ])
  })

  it('converte o mês entre campo e escolha sem criar dia e recusa valores inválidos', () => {
    expect(monthValueToChoice('2026-05')).toEqual({ kind: 'month', year: 2026, month: 5 })
    expect(monthValueToChoice('')).toEqual({ kind: 'absent' })
    expect(monthValueToChoice('2026-13')).toBeNull()
    expect(monthValueToChoice('1900-01')).toBeNull()
    expect(monthValueToChoice('maio')).toBeNull()

    const choice = monthValueToChoice('2026-05')!
    const date = resolveCompetenceOverride(choice)
    expect(date).toMatchObject({ precision: 'month_only', businessDate: null, competenceYear: 2026, competenceMonth: 5 })
    expect(resolveCompetenceOverride({ kind: 'suggested' })).toBeNull()
    expect(resolveCompetenceOverride({ kind: 'absent' })).toMatchObject({ precision: 'unknown', competenceYear: null })

    const unknown = resolveCompetenceOverride({ kind: 'absent' })!
    expect(competenceToMonthValue({ kind: 'absent' }, unknown)).toBe('')
    expect(competenceToMonthValue(choice, unknown)).toBe('2026-05')
  })

  it('bloqueia a prévia sem destino ou sem coluna de produto, e libera ao corrigir', async () => {
    const accepted = await accept(await parseBrowserMigrationBatch([salesCsvFile()]))
    const [ref] = listSheetRefs(accepted, {})
    const base = ref!.config
    expect(listBlockingProblems(ref!.profile, base)).toEqual([])
    expect(listBlockingProblems(ref!.profile, { ...base, targetMode: null })[0]).toMatch(/Escolha o destino/)
    expect(
      listBlockingProblems(ref!.profile, { ...base, salesMapping: { ...base.salesMapping, productCol: null } })[0],
    ).toMatch(/Mapeie a coluna de produto/)
    expect(listBlockingProblems(ref!.profile, { ...base, included: false })).toEqual([])
    expect(makeSheetKey('id', 0)).toBe('id::s0')
  })

  it('isola a falha de uma prévia sem derrubar a aba', async () => {
    const accepted = await accept(await parseBrowserMigrationBatch([salesCsvFile()]))
    const [ref] = listSheetRefs(accepted, {})
    const blocked = buildPreviewForSheet({ ...ref!, config: { ...ref!.config, targetMode: null } })
    expect(blocked.ok).toBe(false)
    expect(buildInitialSheetConfig(ref!.profile).competence).toEqual({ kind: 'suggested' })
  })
})

describe('migrationModel · seleção e filtros', () => {
  it('parte só com linhas prontas e nunca marca pendentes sozinha', async () => {
    const preview = await salesPreview()
    const selection = createSafeInitialSelection(preview)
    const rows = getCandidateRows(preview)
    const pendingIds = rows.filter((row) => row.hasPendingReview).map((row) => row.id)
    expect(pendingIds).toHaveLength(3)
    expect(selection.selectedRowIds.filter((id) => pendingIds.includes(id))).toEqual([])
    expect(selection.confirmedPendingRowIds).toEqual([])
    expect(selection.selectedRowIds).toHaveLength(2)
  })

  it('mantém pendentes confirmadas ao incluir as prontas e ignora ids que sumiram', async () => {
    const preview = await salesPreview()
    const pending = getCandidateRows(preview).find((row) => row.hasPendingReview)!
    const initial = createSafeInitialSelection(preview)
    const confirmed = toggleRowSelection(preview, initial, pending.id)
    expect(confirmed.confirmedPendingRowIds).toEqual([pending.id])

    const cleared = { ...confirmed, selectedRowIds: [] }
    const again = selectAllReadyKeepingConfirmed(preview, cleared)
    expect(again.selectedRowIds).toContain(pending.id)
    expect(again.selectedRowIds).toHaveLength(3)

    const stale = selectAllReadyKeepingConfirmed(preview, { ...cleared, confirmedPendingRowIds: ['id-antigo'] })
    expect(stale.confirmedPendingRowIds).toEqual([])
    expect(stale.selectedRowIds).toHaveLength(2)
  })

  it('filtra por busca sem acento, número da linha e status', async () => {
    const preview = await salesPreview()
    const rows = getCandidateRows(preview)
    const selected = new Set(createSafeInitialSelection(preview).selectedRowIds)
    const names = (input: { search: string; status: Parameters<typeof filterCandidateRows>[2]['status'] }) =>
      filterCandidateRows(rows, selected, input).map((row) => row.rawProductName)

    expect(names({ search: 'placa de video', status: 'all' })).toEqual(['Placa de vídeo Alfa'])
    expect(names({ search: '4', status: 'all' })).toContain('Fonte Gama')
    expect(names({ search: '', status: 'pending' })).toHaveLength(3)
    expect(names({ search: '', status: 'ready' })).toHaveLength(2)
    expect(names({ search: '', status: 'selected' })).toHaveLength(2)
    expect(names({ search: '', status: 'unselected' })).toHaveLength(3)
    expect(names({ search: 'nada', status: 'all' })).toEqual([])
    expect(pageCountFor(0, 25)).toBe(1)
    expect(pageCountFor(26, 25)).toBe(2)
  })

  it('conta linhas selecionadas sem total calculável em vez de tratá-las como zero', async () => {
    const preview = await salesPreview()
    const all = new Set(getCandidateRows(preview).map((row) => row.id))
    const counts = countSelectedMissingAmounts(preview, all)
    expect(counts.selectedWithoutCalculatedCost).toBeGreaterThanOrEqual(1)
    expect(counts.selectedWithoutCalculatedRevenue).toBeGreaterThanOrEqual(1)
    expect(countSelectedMissingAmounts(preview, new Set())).toEqual({
      selectedWithoutCalculatedCost: 0,
      selectedWithoutCalculatedRevenue: 0,
    })
  })

  it('usa a mesma prévia do contrato para estoque inicial', async () => {
    const accepted = await accept(await parseBrowserMigrationBatch([stockCsvFile()]))
    const [ref] = listSheetRefs(accepted, {})
    const direct = buildSheetPreview(ref!.file, ref!.sheet, ref!.profile, { targetMode: 'initial_stock' })
    const outcome = buildPreviewForSheet(ref!)
    expect(outcome.ok && outcome.preview.stockRows.length).toBe(direct.stockRows.length)
    expect(outcome.ok && getCandidateRows(outcome.preview)).toEqual(direct.stockRows)
  })
})
