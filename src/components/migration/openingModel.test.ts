import { describe, expect, it } from 'vitest'
import { parseBrowserMigrationBatch, type PreparedSheetPreview } from '../../migration'
import { buildPreviewForSheet, buildInitialSheetConfig, listSheetRefs, createSafeInitialSelection } from './migrationModel'
import { detectSheetProfile } from '../../migration'
import { stockCsvFile } from './migrationTestFixtures'
import {
  EMPTY_OPENING_DRAFT,
  buildOpeningReviewInput,
  isOpeningReviewValidForContent,
  isStraddlingDecisionComplete,
  legacyIdFromPairKey,
  listLocalBlockers,
  syncOpeningDraft,
  unitTextErrors,
  updateUnit,
  type OpeningDraft,
  type OpeningStockSource,
} from './openingModel'
import { buildReviewOpeningResult } from '../../migration'
import { OPENING_SERVER_CONTEXT } from './openingTestService'

async function stockSource(): Promise<OpeningStockSource> {
  const batch = await parseBrowserMigrationBatch([stockCsvFile()])
  const outcome = batch.outcomes[0]
  if (!outcome?.ok) {
    throw new Error('arquivo sintético inválido')
  }
  const sheet = outcome.file.sheets[0]!
  const profile = detectSheetProfile(outcome.file, sheet)
  const accepted = [{ kind: 'accepted' as const, file: outcome.file, profiles: [profile] }]
  const configs = Object.fromEntries(
    listSheetRefs(accepted, {}).map((ref) => [ref.sheetKey, buildInitialSheetConfig(ref.profile)]),
  )
  const [ref] = listSheetRefs(accepted, configs)
  const built = buildPreviewForSheet(ref!)
  if (!built.ok) {
    throw new Error('prévia sintética inválida')
  }
  const preview: PreparedSheetPreview = built.preview
  return { sheetKey: ref!.sheetKey, preview, selection: createSafeInitialSelection(preview) }
}

async function readyDraft(): Promise<OpeningDraft> {
  const source = await stockSource()
  // Inclui as duas linhas do estoque (a segunda tem custo e data ausentes).
  const all: OpeningStockSource = {
    ...source,
    selection: { ...source.selection, selectedRowIds: source.preview.stockRows.map((row) => row.id) },
  }
  let draft = syncOpeningDraft(EMPTY_OPENING_DRAFT, [all])
  draft = {
    ...draft,
    referenceDate: '2026-12-10',
    sourceDescription: 'Conferência sintética',
    balances: {
      cash: { mode: 'declared', amountText: '2.500,00', conferred: true, note: '' },
      receivable: { mode: 'unknown', amountText: '', conferred: true, note: '' },
      payable: { mode: 'zero', amountText: '', conferred: true, note: '' },
    },
  }
  for (const unit of draft.units) {
    draft = updateUnit(draft, unit.unitKey, (current) => ({ ...current, status: 'available' }))
  }
  return draft
}

describe('openingModel · rascunho e payload', () => {
  it('expande quantidade em unidades com a origem canônica e mantém ausência como desconhecida', async () => {
    const draft = await readyDraft()
    expect(draft.units.map((unit) => unit.unitKey).sort()).toHaveLength(3)
    const ddr = draft.units.filter((unit) => unit.title.startsWith('Memória'))
    expect(ddr).toHaveLength(2)
    expect(ddr.every((unit) => unit.costMode === 'unknown' && unit.entryMode === 'unknown')).toBe(true)
    expect(ddr.every((unit) => unit.serialNumber === '')).toBe(true)
  })

  it('não inventa data de referência, saldo nem zero: o payload reflete exatamente o rascunho', async () => {
    const draft = await readyDraft()
    const input = buildOpeningReviewInput('comp-1', draft)
    expect(input.cutoff.referenceDate).toBe('2026-12-10')
    expect(input.stockUnits.map((unit) => unit.unitCost.kind).sort()).toEqual(['declared', 'unknown', 'unknown'])
    expect(input.stockUnits.filter((unit) => unit.entryDate.precision === 'unknown')).toHaveLength(2)
    expect(input.balances.map((balance) => `${balance.nature}:${balance.amount.kind}`).sort()).toEqual([
      'cash:declared',
      'payable:confirmed_zero',
      'receivable:unknown',
    ])
    expect(input.auditFiles).toHaveLength(1)
    const empty = buildOpeningReviewInput('comp-1', { ...draft, balances: EMPTY_OPENING_DRAFT.balances })
    expect(empty.balances).toHaveLength(0)
  })

  it('custo declarado ilegível, vazio ou zero nunca vira zero no envio e bloqueia a conferência', async () => {
    let draft = await readyDraft()
    const key = draft.units[0]!.unitKey
    for (const text of ['', '0,00', 'abc']) {
      draft = updateUnit(draft, key, (unit) => ({ ...unit, costMode: 'declared', costText: text }))
      expect(unitTextErrors(draft.units[0]!).cost).toBeTruthy()
      expect(listLocalBlockers(draft).join(' ')).toMatch(/Corrija 1 campo/)
      expect(buildOpeningReviewInput('comp-1', draft).stockUnits[0]?.unitCost.kind).toBe('unknown')
    }
    draft = updateUnit(draft, key, (unit) => ({ ...unit, costMode: 'zero', costZeroConfirmed: false }))
    expect(unitTextErrors(draft.units[0]!).cost).toMatch(/Confirme/)
    draft = updateUnit(draft, key, (unit) => ({ ...unit, costZeroConfirmed: true }))
    expect(unitTextErrors(draft.units[0]!).cost).toBeUndefined()
  })

  it('exige data de referência, descrição da fonte e atestação completa de mês atravessado', async () => {
    let draft = await readyDraft()
    expect(listLocalBlockers(draft)).toEqual([])
    expect(listLocalBlockers({ ...draft, referenceDate: '' })[0]).toMatch(/data de referência/)
    expect(listLocalBlockers({ ...draft, referenceDate: '2026-02-31' })[0]).toMatch(/data válida/)
    expect(listLocalBlockers({ ...draft, sourceDescription: ' ' })[0]).toMatch(/fonte/)
    draft = { ...draft, straddlingDecisions: { '2026-12': { kind: 'explicit_reconciliation', userConfirmed: true, note: '' } } }
    expect(isStraddlingDecisionComplete(draft.straddlingDecisions['2026-12']!)).toBe(false)
    expect(listLocalBlockers(draft).join(' ')).toMatch(/atestação de 1 mês/)
    // Atestação incompleta nunca vai ao servidor como atestada.
    expect(buildOpeningReviewInput('comp-1', draft).straddlingMonthDecisions).toHaveLength(0)
  })

  it('preserva edições quando a prévia não muda e descarta quando a origem muda', async () => {
    const source = await stockSource()
    const all: OpeningStockSource = {
      ...source,
      selection: { ...source.selection, selectedRowIds: source.preview.stockRows.map((row) => row.id) },
    }
    const first = syncOpeningDraft(EMPTY_OPENING_DRAFT, [all])
    const edited = updateUnit(first, first.units[0]!.unitKey, (unit) => ({ ...unit, serialNumber: 'SN-1' }))
    expect(syncOpeningDraft(edited, [all])).toBe(edited)
    const narrowed = syncOpeningDraft(edited, [{ ...all, selection: { ...all.selection, selectedRowIds: [source.preview.stockRows[0]!.id] } }])
    expect(narrowed.units).toHaveLength(1)
    expect(narrowed.units[0]?.serialNumber).toBe('SN-1')
    expect(narrowed.unselectedCandidateUnitsCount).toBe(2)
  })

  it('a versão da conferência só vale para o conteúdo exato que ela leu', async () => {
    const draft = await readyDraft()
    const input = buildOpeningReviewInput('comp-1', draft)
    const result = await buildReviewOpeningResult(input, OPENING_SERVER_CONTEXT)
    expect(await isOpeningReviewValidForContent(result.reviewVersion, input)).toBe(true)
    const changed = buildOpeningReviewInput('comp-1', updateUnit(draft, draft.units[0]!.unitKey, (unit) => ({ ...unit, serialNumber: 'X' })))
    expect(await isOpeningReviewValidForContent(result.reviewVersion, changed)).toBe(false)
    expect(await isOpeningReviewValidForContent('invalida', input)).toBe(false)
  })

  it('extrai a linha legada da chave do par', () => {
    expect(legacyIdFromPairKey('overlap:leg-1::sale-1')).toBe('leg-1')
  })
})
