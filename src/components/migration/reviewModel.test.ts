import { beforeAll, describe, expect, it } from 'vitest'
import {
  buildSheetPreview,
  detectSheetProfile,
  parseBrowserMigrationBatch,
  type MigrationRowConflictDetail,
  type PreparedSheetPreview,
  type ReviewMigrationBatchResult,
} from '../../migration'
import { createInitialSheetSelection } from '../../migration'
import { expenseWorkbook, salesCsvFile } from './migrationTestFixtures'
import {
  buildReviewInput,
  buildSimilarityResolution,
  countLocalTextErrors,
  EMPTY_REVIEW_DRAFT,
  listReviewSources,
  parseMonthText,
  parseMoneyText,
  parsePercentText,
  parseQuantityText,
  reconcileConflictDecisions,
  setExpenseBaseKind,
  setExpenseMode,
  setExpenseText,
  setSalesConflictResolution,
  setSalesProductName,
  setSalesText,
  setSalesZeroConfirmation,
  syncReviewDraft,
  updateSalesRow,
  restoreSalesOriginal,
  type ReviewDraft,
  type ReviewSheetSource,
} from './reviewModel'

async function previewOf(file: File): Promise<PreparedSheetPreview> {
  const parsed = await parseBrowserMigrationBatch([file])
  const outcome = parsed.outcomes[0]!
  if (!outcome.ok) {
    throw new Error('arquivo sintético recusado')
  }
  const sheet = outcome.file.sheets[0]!
  return buildSheetPreview(outcome.file, sheet, detectSheetProfile(outcome.file, sheet), {
    targetMode: 'historical_sales',
  })
}

function sourceOf(preview: PreparedSheetPreview, selectedRowIds?: readonly string[]): ReviewSheetSource {
  const base = createInitialSheetSelection(preview)
  return {
    sheetKey: preview.sheetKey,
    preview,
    selection: { ...base, selectedRowIds: selectedRowIds ?? base.selectedRowIds },
  }
}

describe('reviewModel · leitura de texto pt-BR', () => {
  it('distingue ausência de zero e recusa o que não é legível', () => {
    expect(parseMoneyText('')).toEqual({ ok: true, value: null })
    expect(parseMoneyText('  ')).toEqual({ ok: true, value: null })
    expect(parseMoneyText('0,00')).toEqual({ ok: true, value: 0 })
    expect(parseMoneyText('1.200,50')).toEqual({ ok: true, value: 120050 })
    expect(parseMoneyText('abc').ok).toBe(false)
    expect(parseMoneyText('12,345').ok).toBe(false)
    expect(parseMoneyText('-5,00').ok).toBe(false)

    expect(parseQuantityText('')).toEqual({ ok: true, value: null })
    expect(parseQuantityText('0')).toEqual({ ok: true, value: 0 })
    expect(parseQuantityText('3')).toEqual({ ok: true, value: 3 })
    expect(parseQuantityText('1,5').ok).toBe(false)
    expect(parseQuantityText('-1').ok).toBe(false)
  })

  it('lê percentual e competência sem inventar dia', () => {
    expect(parsePercentText('10,00')).toEqual({ ok: true, value: 1000 })
    expect(parsePercentText('5,5%')).toEqual({ ok: true, value: 550 })
    expect(parsePercentText('')).toEqual({ ok: true, value: null })
    expect(parsePercentText('x').ok).toBe(false)

    const month = parseMonthText('2026-03')
    expect(month.ok && month.value).toMatchObject({
      precision: 'month_only',
      businessDate: null,
      competenceYear: 2026,
      competenceMonth: 3,
    })
    const none = parseMonthText('')
    expect(none.ok && none.value?.precision).toBe('unknown')
    expect(parseMonthText('2026-13').ok).toBe(false)
    expect(parseMonthText('03/2026').ok).toBe(false)
  })
})

describe('reviewModel · rascunho de vendas', () => {
  let preview: PreparedSheetPreview

  beforeAll(async () => {
    preview = await previewOf(salesCsvFile())
  })

  function draftWith(ids?: readonly string[]): { draft: ReviewDraft; source: ReviewSheetSource } {
    const source = sourceOf(preview, ids)
    return { draft: syncReviewDraft(EMPTY_REVIEW_DRAFT, [source]), source }
  }

  it('parte do contrato: seleção da prévia, zeros desligados e originais preservados', () => {
    const allIds = preview.salesRows.map((row) => row.id)
    const { draft } = draftWith(allIds)
    expect(draft.sales).toHaveLength(5)
    const cabo = draft.sales.find((row) => row.label === 'Cabo Delta')!
    expect(cabo.submission.revised.unitCostCents).toBe(0)
    expect(cabo.submission.revised.zeroConfirmations).toEqual({
      unitCostZeroConfirmed: false,
      unitSalePriceZeroConfirmed: false,
    })
    expect(cabo.submission.original.rawUnitCost).toBe('0')
    expect(cabo.submission.disposition).toBe('keep_in_review')
    const fonte = draft.sales.find((row) => row.label === 'Fonte Gama')!
    expect(fonte.submission.revised.quantity).toBeNull()
    expect(fonte.submission.revised.unitCostCents).toBeNull()
  })

  it('ausência nunca vira zero e o zero confirmado cai quando o valor muda', () => {
    const { draft } = draftWith(preview.salesRows.map((row) => row.id))
    const cabo = draft.sales.find((row) => row.label === 'Cabo Delta')!
    const confirmed = setSalesZeroConfirmation(cabo, 'unitCostZeroConfirmed', true)
    expect(confirmed.submission.revised.zeroConfirmations.unitCostZeroConfirmed).toBe(true)

    const same = setSalesText(confirmed, 'unitCost', '0,00')
    expect(same.submission.revised.zeroConfirmations.unitCostZeroConfirmed).toBe(true)
    const changed = setSalesText(confirmed, 'unitCost', '1,00')
    expect(changed.submission.revised.unitCostCents).toBe(100)
    expect(changed.submission.revised.zeroConfirmations.unitCostZeroConfirmed).toBe(false)
    const back = setSalesText(changed, 'unitCost', '0')
    expect(back.submission.revised.zeroConfirmations.unitCostZeroConfirmed).toBe(false)

    const emptied = setSalesText(confirmed, 'unitCost', '')
    expect(emptied.submission.revised.unitCostCents).toBeNull()
    // O original continua intacto em qualquer edição.
    expect(emptied.submission.original.rawUnitCost).toBe('0')
    expect(emptied.initial.revised.unitCostCents).toBe(0)
  })

  it('texto ilegível mantém o último valor válido, registra o erro e conta como bloqueio', () => {
    const { draft } = draftWith()
    const row = draft.sales[0]!
    const bad = setSalesText(row, 'quantity', '1,5')
    expect(bad.submission.revised.quantity).toBe(row.submission.revised.quantity)
    expect(bad.textErrors.quantity).toMatch(/inteira/)
    expect(countLocalTextErrors({ sales: [bad], expenses: [] })).toBe(1)
    expect(countLocalTextErrors({ sales: [{ ...bad, submission: { ...bad.submission, selected: false } }], expenses: [] })).toBe(0)
    const ok = setSalesText(bad, 'quantity', '4')
    expect(ok.textErrors).toEqual({})
    expect(ok.submission.revised.quantity).toBe(4)
  })

  it('editar o nome tira a confirmação de nome numérico e restaurar volta ao original', () => {
    const { draft } = draftWith(preview.salesRows.map((row) => row.id))
    const numeric = draft.sales.find((row) => row.label === '12345')!
    const edited = setSalesProductName(numeric, 'Fonte 80 Plus')
    expect(edited.submission.revised.numericProductNameConfirmed).toBe(false)
    const restored = restoreSalesOriginal(edited)
    expect(restored.submission.revised.productName).toBe('12345')
    expect(restored.submission.selected).toBe(true)
  })

  it('sincroniza com a prévia: mantém edições, recolhe o que saiu da seleção e conta as candidatas fora', () => {
    const readyIds = preview.salesRows.filter((row) => row.defaultSelected).map((row) => row.id)
    const { draft, source } = draftWith(readyIds)
    expect(draft.sales).toHaveLength(2)
    const first = draft.sales[0]!.submission.rowId
    const edited = updateSalesRow(draft, first, (row) => setSalesText(row, 'quantity', '9'))

    const same = syncReviewDraft(edited, [source])
    expect(same.sales[0]!.submission.revised.quantity).toBe(9)

    const narrowed = syncReviewDraft(edited, [sourceOf(preview, [first])])
    expect(narrowed.sales.map((row) => row.submission.rowId)).toEqual([first])

    const input = buildReviewInput('comp-1', same, [source])
    expect(input.unselectedCandidateRowsCount).toBe(3)
    expect(input.auditFiles).toHaveLength(1)
    expect(input.auditFiles[0]).toMatchObject({ fileName: 'vendas_marco_2026.csv', sheetIndex: 0 })
    expect(input.salesRows).toHaveLength(2)
    expect(input.expenseRows).toHaveLength(0)
    // Sem linhas no rascunho, nenhuma aba entra na auditoria.
    expect(buildReviewInput('comp-1', EMPTY_REVIEW_DRAFT, [source]).auditFiles).toEqual([])
  })

  it('só abas de vendas históricas entram na revisão', async () => {
    const results = [{ sheetKey: preview.sheetKey, preview, selection: createInitialSheetSelection(preview) }]
    expect(listReviewSources(results)).toHaveLength(1)
    expect(listReviewSources([{ ...results[0]!, preview: null }])).toHaveLength(0)
    expect(listReviewSources([{ ...results[0]!, preview: { ...preview, targetMode: 'initial_stock' } }])).toHaveLength(0)
  })
})

describe('reviewModel · despesas', () => {
  let preview: PreparedSheetPreview

  beforeAll(async () => {
    preview = await previewOf(expenseWorkbook())
  })

  it('um único registro por despesa: o modo decide o que viaja', () => {
    const draft = syncReviewDraft(EMPTY_REVIEW_DRAFT, [sourceOf(preview)])
    const row = draft.expenses[0]!
    expect(row.submission.revised.inputMode).toBe('percentage_of_base')
    expect(row.submission.revised.percentBasisPoints).toBe(1000)
    expect(row.submission.revised.fixedAmountCents).toBeNull()
    expect(row.submission.revised.baseCents).toBe(180000)
    expect(row.texts.percent).toBe('10,00')
    expect(row.submission.revised.scopeRequest).toBe('legacy_period_history')
    expect(row.submission.revised.acceptedByUser).toBe(false)

    const typed = setExpenseText(row, 'fixedAmount', '180,00')
    // Em percentual, o valor digitado não viaja junto.
    expect(typed.submission.revised.fixedAmountCents).toBeNull()

    const fixed = setExpenseMode(typed, 'fixed_amount')
    expect(fixed.submission.revised.percentBasisPoints).toBeNull()
    expect(fixed.submission.revised.baseKind).toBeNull()
    expect(fixed.submission.revised.baseCents).toBeNull()
    expect(fixed.submission.revised.fixedAmountCents).toBe(18000)

    const override = setExpenseMode(fixed, 'percentage_with_confirmed_override')
    expect(override.submission.revised.percentBasisPoints).toBe(1000)
    expect(override.submission.revised.fixedAmountCents).toBe(18000)
  })

  it('aceite, divergência e zero caem quando o valor ou a base mudam', () => {
    const draft = syncReviewDraft(EMPTY_REVIEW_DRAFT, [sourceOf(preview)])
    const row = draft.expenses[0]!
    const accepted = {
      ...row,
      submission: {
        ...row.submission,
        revised: { ...row.submission.revised, acceptedByUser: true, divergenceConfirmed: true },
      },
    }
    const unchanged = setExpenseText(accepted, 'percent', '10,00')
    expect(unchanged.submission.revised.acceptedByUser).toBe(true)
    const changed = setExpenseText(accepted, 'percent', '12')
    expect(changed.submission.revised.percentBasisPoints).toBe(1200)
    expect(changed.submission.revised.acceptedByUser).toBe(false)
    expect(changed.submission.revised.divergenceConfirmed).toBe(false)

    const noBase = setExpenseBaseKind(accepted, null)
    expect(noBase.submission.revised.baseKind).toBeNull()
    expect(noBase.submission.revised.baseCents).toBeNull()
    const control = setExpenseBaseKind(noBase, 'sheet_control_revenue')
    expect(control.submission.revised.baseCents).toBe(180000)
    const manual = setExpenseText(setExpenseBaseKind(control, 'manual_confirmed_base'), 'baseAmount', '2.000,00')
    expect(manual.submission.revised.baseCents).toBe(200000)
  })
})

describe('reviewModel · conflitos', () => {
  let preview: PreparedSheetPreview

  beforeAll(async () => {
    preview = await previewOf(salesCsvFile())
  })

  function conflict(candidateIds: readonly string[]): MigrationRowConflictDetail {
    return {
      kind: 'similar_cross_file_record',
      sourceScope: 'existing_record',
      resolutionScope: 'per_row',
      allowedActions: [],
      candidateIds,
      revisionDiffersFromExisting: false,
      existingRecord: null,
      similarRecords: [],
      intraBatchSimilarRows: [],
      fieldComparisons: [],
      message: 'x',
    }
  }

  function reviewWith(rowId: string, detail: MigrationRowConflictDetail | null): ReviewMigrationBatchResult {
    return {
      salesRows: [{ rowId, conflict: detail }],
      expenseRows: [],
    } as unknown as ReviewMigrationBatchResult
  }

  it('reconhece exatamente os candidatos exibidos', () => {
    const resolution = buildSimilarityResolution('import_as_distinct_occurrence', conflict(['batch:b', 'existing:a']))
    expect(resolution).toEqual({
      action: 'import_as_distinct_occurrence',
      acknowledgedCandidateIds: ['batch:b', 'existing:a'],
    })
  })

  it('mantém a decisão se o conjunto é o mesmo, desfaz se mudou ou se o conflito sumiu', () => {
    const draft = syncReviewDraft(EMPTY_REVIEW_DRAFT, [sourceOf(preview)])
    const rowId = draft.sales[0]!.submission.rowId
    const detail = conflict(['existing:a', 'batch:b'])
    const decided = updateSalesRow(draft, rowId, (row) =>
      setSalesConflictResolution(row, buildSimilarityResolution('discard_as_same_record', detail)),
    )

    // Ordem diferente, mesmo conjunto: mantém.
    const kept = reconcileConflictDecisions(decided, reviewWith(rowId, conflict(['batch:b', 'existing:a'])))
    expect(kept.cleared).toEqual([])
    expect(kept.draft).toBe(decided)

    const grown = reconcileConflictDecisions(decided, reviewWith(rowId, conflict(['batch:b', 'existing:a', 'existing:c'])))
    expect(grown.cleared).toMatchObject([{ rowId, reason: 'candidates_changed' }])
    expect(grown.draft.sales[0]!.submission.conflictResolution).toBeNull()

    const gone = reconcileConflictDecisions(decided, reviewWith(rowId, null))
    expect(gone.cleared).toMatchObject([{ rowId, reason: 'conflict_gone' }])

    // Manter o histórico (origem idêntica) não tem conjunto de candidatos a reconhecer.
    const exact = updateSalesRow(draft, rowId, (row) =>
      setSalesConflictResolution(row, { action: 'keep_existing_history' }),
    )
    const sameOrigin = { ...conflict(['existing:z']), kind: 'exact_origin_already_confirmed' as const }
    expect(reconcileConflictDecisions(exact, reviewWith(rowId, sameOrigin)).cleared).toEqual([])
  })
})
