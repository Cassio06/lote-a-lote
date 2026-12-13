/**
 * Rascunho da abertura (MIG-03): estado local, leitura de texto pt-BR, montagem do payload
 * de `reviewOpening` e reconciliação com o resultado do servidor. Sem React e sem rede.
 *
 * Regras que o modelo preserva:
 * - a data de referência nunca é presumida;
 * - custo ausente é "desconhecido", nunca zero; zero só com confirmação por unidade;
 * - saldo não informado é diferente de zero confirmado e de "não sei";
 * - quantidade ausente nunca vira 0 ou 1;
 * - nenhuma regra de negócio é decidida aqui: o servidor avalia e a interface mostra.
 */
import type { ItemCondition, LegacyBusinessDate, MoneyCents } from '../../domain/contracts'
import { formatCentsForInput } from '../../domain/acquisitions'
import { parseLegacyBusinessDate } from '../../domain/contracts'
import {
  OPENING_BALANCE_NATURES,
  OPENING_LIMITS,
  buildOpeningUnitKey,
  computeOpeningContentHash,
  parseMigrationReviewVersion,
  toMigrationAuditProvenance,
  type MigrationAuditFileEntry,
  type OpeningBalanceInput,
  type OpeningBalanceNature,
  type OpeningOverlapDecisionInput,
  type OpeningOverlapDecisionKind,
  type OpeningSourceKind,
  type OpeningStockDisposition,
  type OpeningStockStatus,
  type OpeningStockUnitInput,
  type OpeningStraddlingMonthDecisionInput,
  type OpeningUnitCost,
  type PreparedProvenance,
  type PreparedSheetPreview,
  type PreparedStockRow,
  type ReviewOpeningInput,
  type ReviewOpeningResult,
} from '../../migration'
import { conditionFromSheetText, statusFromSheetText } from './openingLabels'
import { parseMoneyText, type ReviewSheetSource } from './reviewModel'

/** Aba de estoque inicial da prévia MIG-01 com a seleção local de linhas. */
export type OpeningStockSource = ReviewSheetSource

export function isOpeningStockSheet(preview: PreparedSheetPreview): boolean {
  return preview.targetMode === 'initial_stock' && !preview.isPatrimonyNotice && !preview.isEmptySheet
}

export function listOpeningStockSources(
  results: readonly {
    readonly sheetKey: string
    readonly preview: PreparedSheetPreview | null
    readonly selection: ReviewSheetSource['selection']
  }[],
): readonly OpeningStockSource[] {
  const sources: OpeningStockSource[] = []
  for (const result of results) {
    if (result.preview && isOpeningStockSheet(result.preview)) {
      sources.push({ sheetKey: result.sheetKey, preview: result.preview, selection: result.selection })
    }
  }
  return sources
}

// ---------------------------------------------------------------------------
// Rascunho
// ---------------------------------------------------------------------------

export type CostMode = 'declared' | 'zero' | 'unknown'
export type EntryMode = 'exact' | 'month' | 'unknown'

export interface OpeningUnitDraft {
  readonly unitKey: string
  readonly rowId: string
  readonly sheetKey: string
  readonly sheetLabel: string
  readonly unitOrdinal: number
  readonly declaredRowQuantity: number | null
  readonly prepared: PreparedProvenance
  readonly original: {
    readonly rawProductName: string | null
    readonly rawQuantity: string | null
    readonly rawUnitCost: string | null
    readonly rawEntryDate: string | null
    readonly rawCondition: string | null
    readonly rawStatus: string | null
  }
  readonly selected: boolean
  readonly disposition: OpeningStockDisposition
  readonly title: string
  readonly category: string
  readonly condition: ItemCondition
  /** `null` = a planilha não trouxe uma situação reconhecível: o usuário precisa escolher. */
  readonly status: OpeningStockStatus | null
  readonly costMode: CostMode
  readonly costText: string
  /** Zero só vale com confirmação explícita desta unidade. */
  readonly costZeroConfirmed: boolean
  readonly entryMode: EntryMode
  readonly entryDateText: string
  readonly entryMonthText: string
  readonly listedPriceText: string
  readonly serialNumber: string
  readonly acknowledgedSuggestionItemIds: readonly string[]
  readonly linkTargetItemId: string
}

export type BalanceMode = 'unset' | 'declared' | 'zero' | 'unknown'

export interface OpeningBalanceDraft {
  readonly mode: BalanceMode
  readonly amountText: string
  readonly conferred: boolean
  readonly note: string
}

export interface OverlapDecisionDraft {
  readonly decision: OpeningOverlapDecisionKind
  readonly note: string
}

export interface StraddlingDecisionDraft {
  readonly kind: 'keep_pending' | 'explicit_reconciliation'
  readonly userConfirmed: boolean
  readonly note: string
}

export interface OpeningDraft {
  readonly referenceDate: string
  readonly sourceKind: Extract<OpeningSourceKind, 'spreadsheet_conference' | 'csv_template'>
  readonly sourceDescription: string
  readonly units: readonly OpeningUnitDraft[]
  readonly unselectedCandidateUnitsCount: number
  readonly balances: Readonly<Record<OpeningBalanceNature, OpeningBalanceDraft>>
  /** Por `pairKey`. */
  readonly overlapDecisions: Readonly<Record<string, OverlapDecisionDraft>>
  /** Por linha legada: chaves dos pares exibidos quando o usuário os conferiu. */
  readonly overlapAcks: Readonly<Record<string, readonly string[]>>
  /** Por `YYYY-MM`. */
  readonly straddlingDecisions: Readonly<Record<string, StraddlingDecisionDraft>>
}

const EMPTY_BALANCE: OpeningBalanceDraft = { mode: 'unset', amountText: '', conferred: false, note: '' }

export const EMPTY_OPENING_DRAFT: OpeningDraft = {
  referenceDate: '',
  sourceKind: 'spreadsheet_conference',
  sourceDescription: '',
  units: [],
  unselectedCandidateUnitsCount: 0,
  balances: { cash: EMPTY_BALANCE, receivable: EMPTY_BALANCE, payable: EMPTY_BALANCE },
  overlapDecisions: {},
  overlapAcks: {},
  straddlingDecisions: {},
}

function entryFromRow(entry: LegacyBusinessDate): Pick<OpeningUnitDraft, 'entryMode' | 'entryDateText' | 'entryMonthText'> {
  if (entry.precision === 'exact_date') {
    return {
      entryMode: 'exact',
      entryDateText: entry.businessDate,
      entryMonthText: `${entry.competenceYear}-${String(entry.competenceMonth).padStart(2, '0')}`,
    }
  }
  if (entry.precision === 'month_only') {
    return {
      entryMode: 'month',
      entryDateText: '',
      entryMonthText: `${entry.competenceYear}-${String(entry.competenceMonth).padStart(2, '0')}`,
    }
  }
  return { entryMode: 'unknown', entryDateText: '', entryMonthText: '' }
}

function unitsFromRow(source: OpeningStockSource, row: PreparedStockRow): readonly OpeningUnitDraft[] {
  const quantity = row.quantity
  // Quantidade ausente gera uma única unidade sinalizada: nunca vira 0 nem 1 de verdade.
  const count =
    quantity !== null && Number.isInteger(quantity) && quantity >= 1
      ? Math.min(quantity, OPENING_LIMITS.maxUnitsPerSourceRow)
      : 1
  const hasCost = row.unitCostCents !== null && row.unitCostCents > 0
  const units: OpeningUnitDraft[] = []
  for (let ordinal = 1; ordinal <= count; ordinal += 1) {
    units.push({
      unitKey: buildOpeningUnitKey(row.id, ordinal),
      rowId: row.id,
      sheetKey: source.sheetKey,
      sheetLabel: `${source.preview.fileName} · ${source.preview.sheetName}`,
      unitOrdinal: ordinal,
      declaredRowQuantity: quantity,
      prepared: row.provenance,
      original: {
        rawProductName: row.rawProductName,
        rawQuantity: row.rawQuantity,
        rawUnitCost: row.rawUnitCost,
        rawEntryDate: row.rawEntryDate,
        rawCondition: row.condition,
        rawStatus: row.operationalStatus,
      },
      selected: true,
      disposition: 'create_physical_unit',
      title: row.normalizedProductName ?? row.rawProductName ?? '',
      category: row.category ?? '',
      condition: conditionFromSheetText(row.condition),
      status: statusFromSheetText(row.operationalStatus),
      costMode: hasCost ? 'declared' : row.isExplicitZeroCost ? 'zero' : 'unknown',
      costText: hasCost ? formatCentsForInput(row.unitCostCents) : '',
      costZeroConfirmed: false,
      ...entryFromRow(row.entryDate),
      listedPriceText:
        row.listedPriceCents !== null && row.listedPriceCents > 0 ? formatCentsForInput(row.listedPriceCents) : '',
      serialNumber: '',
      acknowledgedSuggestionItemIds: [],
      linkTargetItemId: '',
    })
  }
  return units
}

function sameContent(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Sincroniza as unidades com a prévia e a seleção atuais. Unidades que continuam e cuja origem
 * e valores originais não mudaram mantêm as edições; as demais partem do contrato.
 */
export function syncOpeningDraft(previous: OpeningDraft, sources: readonly OpeningStockSource[]): OpeningDraft {
  const before = new Map(previous.units.map((unit) => [unit.unitKey, unit]))
  const units: OpeningUnitDraft[] = []
  let unselected = 0
  for (const source of sources) {
    const selected = new Set(source.selection.selectedRowIds)
    for (const row of source.preview.stockRows) {
      if (!selected.has(row.id)) {
        unselected +=
          row.quantity !== null && Number.isInteger(row.quantity) && row.quantity >= 1 ? row.quantity : 1
        continue
      }
      for (const fresh of unitsFromRow(source, row)) {
        const kept = before.get(fresh.unitKey)
        units.push(
          kept &&
            sameContent(kept.original, fresh.original) &&
            sameContent(kept.prepared, fresh.prepared) &&
            kept.declaredRowQuantity === fresh.declaredRowQuantity
            ? kept
            : fresh,
        )
      }
    }
  }
  if (sameContent(units, previous.units) && previous.unselectedCandidateUnitsCount === unselected) {
    return previous
  }
  return { ...previous, units, unselectedCandidateUnitsCount: unselected }
}

export function updateUnit(
  draft: OpeningDraft,
  unitKey: string,
  update: (unit: OpeningUnitDraft) => OpeningUnitDraft,
): OpeningDraft {
  let changed = false
  const units = draft.units.map((unit) => {
    if (unit.unitKey !== unitKey) {
      return unit
    }
    const next = update(unit)
    changed = changed || next !== unit
    return next
  })
  return changed ? { ...draft, units } : draft
}

/** Aplica a mesma edição a várias unidades (por linha de origem ou por lista filtrada). */
export function updateUnits(
  draft: OpeningDraft,
  unitKeys: ReadonlySet<string>,
  update: (unit: OpeningUnitDraft) => OpeningUnitDraft,
): OpeningDraft {
  return { ...draft, units: draft.units.map((unit) => (unitKeys.has(unit.unitKey) ? update(unit) : unit)) }
}

// ---------------------------------------------------------------------------
// Leitura de texto e erros locais
// ---------------------------------------------------------------------------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const ISO_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

export function isValidIsoDate(text: string): boolean {
  if (!ISO_DATE.test(text)) {
    return false
  }
  const date = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text
}

function parseEntry(unit: OpeningUnitDraft): { readonly ok: true; readonly value: LegacyBusinessDate } | { readonly ok: false; readonly message: string } {
  try {
    if (unit.entryMode === 'exact') {
      if (!isValidIsoDate(unit.entryDateText)) {
        return { ok: false, message: 'Informe uma data válida ou escolha “Não sei a data”.' }
      }
      return { ok: true, value: parseLegacyBusinessDate({ precision: 'exact_date', businessDate: unit.entryDateText }) }
    }
    if (unit.entryMode === 'month') {
      if (!ISO_MONTH.test(unit.entryMonthText)) {
        return { ok: false, message: 'Informe o mês ou escolha “Não sei a data”.' }
      }
      const [year, month] = unit.entryMonthText.split('-').map(Number)
      return {
        ok: true,
        value: parseLegacyBusinessDate({ precision: 'month_only', competenceYear: year, competenceMonth: month }),
      }
    }
    return { ok: true, value: parseLegacyBusinessDate({ precision: 'unknown' }) }
  } catch {
    return { ok: false, message: 'Data de entrada inválida.' }
  }
}

export type UnitTextErrors = Partial<Record<'cost' | 'entry' | 'listedPrice' | 'status' | 'link', string>>

/** Erros que a interface detecta sozinha, sem servidor. Bloqueiam a conferência. */
export function unitTextErrors(unit: OpeningUnitDraft): UnitTextErrors {
  if (!unit.selected || unit.disposition === 'ignore' || unit.disposition === 'keep_in_review') {
    return {}
  }
  const errors: UnitTextErrors = {}
  if (unit.costMode === 'declared') {
    const parsed = parseMoneyText(unit.costText)
    if (!parsed.ok) {
      errors.cost = parsed.message
    } else if (parsed.value === null) {
      errors.cost = 'Informe o custo ou escolha “Custo desconhecido”. Vazio nunca vira zero.'
    } else if (parsed.value === 0) {
      errors.cost = 'Zero precisa ser confirmado: escolha “Custo zero confirmado”.'
    }
  } else if (unit.costMode === 'zero' && !unit.costZeroConfirmed) {
    errors.cost = 'Confirme que o custo desta unidade é realmente zero.'
  }
  const entry = parseEntry(unit)
  if (!entry.ok) {
    errors.entry = entry.message
  }
  if (unit.listedPriceText.trim() !== '') {
    const parsed = parseMoneyText(unit.listedPriceText)
    if (!parsed.ok) {
      errors.listedPrice = parsed.message
    }
  }
  if (unit.status === null) {
    errors.status = 'A planilha não trouxe uma situação reconhecível. Escolha a situação.'
  }
  if (unit.disposition === 'link_existing_unit' && unit.linkTargetItemId === '') {
    errors.link = 'Escolha a unidade já registrada para vincular.'
  }
  return errors
}

export function countUnitTextErrors(draft: OpeningDraft): number {
  return draft.units.reduce((total, unit) => total + Object.keys(unitTextErrors(unit)).length, 0)
}

export function balanceTextError(balance: OpeningBalanceDraft): string | null {
  if (balance.mode !== 'declared') {
    return null
  }
  const parsed = parseMoneyText(balance.amountText)
  if (!parsed.ok) {
    return parsed.message
  }
  if (parsed.value === null) {
    return 'Informe o valor. Vazio não é zero: se for zero, escolha “Zero confirmado”.'
  }
  if (parsed.value === 0) {
    return 'Zero precisa ser confirmado: escolha “Zero confirmado”.'
  }
  return null
}

export function countBalanceTextErrors(draft: OpeningDraft): number {
  return OPENING_BALANCE_NATURES.filter((nature) => balanceTextError(draft.balances[nature]) !== null).length
}

/** Conciliação explícita só vale com atestação e justificativa. Incompleta nunca é enviada. */
export function isStraddlingDecisionComplete(decision: StraddlingDecisionDraft): boolean {
  return decision.kind === 'keep_pending' || (decision.userConfirmed && decision.note.trim() !== '')
}

export function referenceDateError(referenceDate: string): string | null {
  if (referenceDate.trim() === '') {
    return 'Informe a data de referência. Ela nunca é presumida.'
  }
  return isValidIsoDate(referenceDate) ? null : 'Use uma data válida.'
}

export interface OpeningBlockers {
  readonly reasons: readonly string[]
}

/** Motivos locais que impedem conferir. Lista curta e acionável. */
export function listLocalBlockers(draft: OpeningDraft): readonly string[] {
  const reasons: string[] = []
  const date = referenceDateError(draft.referenceDate)
  if (date) {
    reasons.push(date)
  }
  if (draft.sourceDescription.trim() === '') {
    reasons.push('Descreva a fonte conferida.')
  }
  if (draft.units.length === 0) {
    reasons.push('Nenhuma unidade de estoque na seleção. Volte à prévia e inclua linhas.')
  }
  const unitErrors = countUnitTextErrors(draft)
  if (unitErrors > 0) {
    reasons.push(`Corrija ${unitErrors} campo(s) de unidade antes de conferir.`)
  }
  const incompleteMonths = Object.values(draft.straddlingDecisions).filter((d) => !isStraddlingDecisionComplete(d)).length
  if (incompleteMonths > 0) {
    reasons.push(`Complete a atestação de ${incompleteMonths} mês(es) atravessado(s) ou mantenha pendente.`)
  }
  const balanceErrors = countBalanceTextErrors(draft)
  if (balanceErrors > 0) {
    reasons.push(`Corrija ${balanceErrors} saldo(s) antes de conferir.`)
  }
  return reasons
}

// ---------------------------------------------------------------------------
// Payload de `reviewOpening`
// ---------------------------------------------------------------------------

function toUnitCost(unit: OpeningUnitDraft): OpeningUnitCost {
  if (unit.costMode === 'unknown') {
    return { kind: 'unknown' }
  }
  if (unit.costMode === 'zero') {
    return { kind: 'confirmed_zero', confirmedByUser: true }
  }
  const parsed = parseMoneyText(unit.costText)
  // Texto ilegível ou vazio já é bloqueado localmente. Aqui nunca vira zero.
  return parsed.ok && parsed.value !== null && parsed.value > 0
    ? { kind: 'declared', cents: parsed.value }
    : { kind: 'unknown' }
}

function toUnitInput(companyId: string, unit: OpeningUnitDraft): OpeningStockUnitInput {
  const entry = parseEntry(unit)
  const listed = unit.listedPriceText.trim() === '' ? null : parseMoneyText(unit.listedPriceText)
  const listedCents: MoneyCents | null = listed && listed.ok ? listed.value : null
  return {
    unitKey: unit.unitKey,
    rowId: unit.rowId,
    origin: {
      kind: 'spreadsheet_row',
      companyId,
      contentSha256: unit.prepared.contentSha256,
      sheetIndex: unit.prepared.sheetIndex,
      rowNumber: unit.prepared.rowNumber,
      unitOrdinal: unit.unitOrdinal,
    },
    declaredRowQuantity: unit.declaredRowQuantity,
    provenance: toMigrationAuditProvenance(unit.prepared, {
      importedByUserId: null,
      importedAt: unit.prepared.preparedAt,
    }),
    selected: unit.selected,
    disposition: unit.disposition,
    original: {
      rawProductName: unit.original.rawProductName,
      rawQuantity: unit.original.rawQuantity,
      rawUnitCost: unit.original.rawUnitCost,
      rawEntryDate: unit.original.rawEntryDate,
    },
    title: unit.title.trim(),
    category: unit.category.trim(),
    condition: unit.condition,
    status: unit.status ?? 'pending_inspection',
    unitCost: toUnitCost(unit),
    entryDate: entry.ok ? entry.value : parseLegacyBusinessDate({ precision: 'unknown' }),
    listedPriceCents: listedCents,
    serialNumber: unit.serialNumber.trim() === '' ? null : unit.serialNumber.trim(),
    acknowledgedSuggestionItemIds: unit.acknowledgedSuggestionItemIds,
    linkTargetItemId: unit.disposition === 'link_existing_unit' && unit.linkTargetItemId !== '' ? unit.linkTargetItemId : null,
    notes: null,
  }
}

function toBalanceInput(nature: OpeningBalanceNature, balance: OpeningBalanceDraft): OpeningBalanceInput | null {
  if (balance.mode === 'unset') {
    return null
  }
  const note = balance.note.trim() === '' ? null : balance.note.trim()
  if (balance.mode === 'zero') {
    return {
      nature,
      amount: { kind: 'confirmed_zero', confirmedByUser: true },
      conferredByUser: balance.conferred,
      conferenceNote: note,
      breakdown: null,
    }
  }
  if (balance.mode === 'unknown') {
    return { nature, amount: { kind: 'unknown' }, conferredByUser: balance.conferred, conferenceNote: note, breakdown: null }
  }
  const parsed = parseMoneyText(balance.amountText)
  return {
    nature,
    amount: parsed.ok && parsed.value !== null && parsed.value > 0 ? { kind: 'declared', cents: parsed.value } : { kind: 'unknown' },
    conferredByUser: balance.conferred,
    conferenceNote: note,
    breakdown: null,
  }
}

function buildAuditFiles(units: readonly OpeningUnitDraft[]): readonly MigrationAuditFileEntry[] {
  const files = new Map<string, MigrationAuditFileEntry>()
  for (const unit of units) {
    const p = unit.prepared
    const key = `${p.contentSha256.toLowerCase()}::${p.sheetIndex}::${p.sheetName}::${p.fileName}::${p.mappingVersion}`
    if (!files.has(key)) {
      files.set(key, {
        fileName: p.fileName,
        contentSha256: p.contentSha256.toLowerCase(),
        sheetName: p.sheetName,
        sheetIndex: p.sheetIndex,
        mappingVersion: p.mappingVersion,
        preparedAt: p.preparedAt,
      })
    }
  }
  return [...files.values()]
}

export function buildOpeningReviewInput(companyId: string, draft: OpeningDraft): ReviewOpeningInput {
  const overlapDecisions: OpeningOverlapDecisionInput[] = Object.entries(draft.overlapDecisions).map(
    ([pairKey, decision]) => {
      const legacyId = legacyIdFromPairKey(pairKey)
      return {
        pairKey,
        decision: decision.decision,
        acknowledgedPairKeys: draft.overlapAcks[legacyId] ?? [],
        note: decision.note.trim() === '' ? null : decision.note.trim(),
      }
    },
  )
  const straddlingMonthDecisions: OpeningStraddlingMonthDecisionInput[] = Object.entries(draft.straddlingDecisions)
    .filter(([, decision]) => isStraddlingDecisionComplete(decision))
    .map(
    ([month, decision]) => {
      const [year = 0, monthNumber = 0] = month.split('-').map(Number)
      return {
        competenceYear: year,
        competenceMonth: monthNumber,
        decision:
          decision.kind === 'keep_pending'
            ? { kind: 'keep_pending' as const }
            : {
                kind: 'explicit_reconciliation' as const,
                userConfirmed: true as const,
                reconciliationNote: decision.note.trim(),
              },
      }
    },
  )
  return {
    companyId,
    cutoff: {
      referenceDate: draft.referenceDate.trim(),
      sourceKind: draft.sourceKind,
      sourceDescription: draft.sourceDescription.trim(),
    },
    auditFiles: buildAuditFiles(draft.units),
    stockUnits: draft.units.map((unit) => toUnitInput(companyId, unit)),
    unselectedCandidateUnitsCount: draft.unselectedCandidateUnitsCount,
    balances: OPENING_BALANCE_NATURES.flatMap((nature) => {
      const built = toBalanceInput(nature, draft.balances[nature])
      return built ? [built] : []
    }),
    overlapDecisions,
    straddlingMonthDecisions,
  }
}

/** `overlap:{legacyRecordId}::{operationalSaleId}` (ver `formatOverlapPairKey`). */
export function legacyIdFromPairKey(pairKey: string): string {
  const body = pairKey.startsWith('overlap:') ? pairKey.slice('overlap:'.length) : pairKey
  const separator = body.lastIndexOf('::')
  return separator === -1 ? body : body.slice(0, separator)
}

export function straddlingKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`
}

/** A revisão só vale para o conteúdo exato que ela leu: confere o hash embutido na versão. */
export async function isOpeningReviewValidForContent(
  reviewVersion: string,
  input: ReviewOpeningInput,
): Promise<boolean> {
  const parsed = parseMigrationReviewVersion(reviewVersion)
  if (!parsed) {
    return false
  }
  return (await computeOpeningContentHash(input)) === parsed.contentHash
}

// ---------------------------------------------------------------------------
// Reconciliação com o resultado do servidor
// ---------------------------------------------------------------------------

export interface ClearedOpeningDecision {
  readonly subjectId: string
  readonly label: string
  readonly reason: 'candidates_changed' | 'subject_gone'
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n')
}

/**
 * Depois de cada conferência, desfaz decisões que dependem de candidatos que mudaram:
 * a ciência vale só para o conjunto exibido quando foi dada.
 */
export function reconcileOpeningDraft(
  draft: OpeningDraft,
  result: ReviewOpeningResult,
): { readonly draft: OpeningDraft; readonly cleared: readonly ClearedOpeningDecision[] } {
  const cleared: ClearedOpeningDecision[] = []
  let next = draft

  // Unidades: ciência das sugestões e alvo do vínculo.
  const evaluations = new Map(result.units.map((unit) => [unit.unitKey, unit]))
  const units = next.units.map((unit) => {
    const evaluation = evaluations.get(unit.unitKey)
    if (!evaluation) {
      return unit
    }
    const suggested = evaluation.suggestions.map((s) => s.existingItemId)
    let updated = unit
    if (unit.acknowledgedSuggestionItemIds.length > 0 && !sameSet(unit.acknowledgedSuggestionItemIds, suggested)) {
      updated = { ...updated, acknowledgedSuggestionItemIds: [] }
      cleared.push({ subjectId: unit.unitKey, label: unit.title, reason: 'candidates_changed' })
    }
    if (updated.linkTargetItemId !== '' && !suggested.includes(updated.linkTargetItemId)) {
      updated = { ...updated, linkTargetItemId: '', disposition: 'keep_in_review' }
      if (!cleared.some((item) => item.subjectId === unit.unitKey)) {
        cleared.push({ subjectId: unit.unitKey, label: unit.title, reason: 'candidates_changed' })
      }
    }
    return updated
  })
  if (units.some((unit, index) => unit !== next.units[index])) {
    next = { ...next, units }
  }

  // Sobreposição: decisão por par e ciência por linha legada.
  const pairsByLegacy = new Map<string, string[]>()
  for (const { pair } of result.effectSummary.overlap.candidatePairs) {
    pairsByLegacy.set(pair.legacyRecordId, [...(pairsByLegacy.get(pair.legacyRecordId) ?? []), pair.pairKey])
  }
  const validPairs = new Set([...pairsByLegacy.values()].flat())
  const decisions = { ...next.overlapDecisions }
  const acks = { ...next.overlapAcks }
  let overlapChanged = false
  for (const pairKey of Object.keys(decisions)) {
    if (!validPairs.has(pairKey)) {
      delete decisions[pairKey]
      overlapChanged = true
      cleared.push({ subjectId: pairKey, label: 'Decisão de sobreposição', reason: 'subject_gone' })
    }
  }
  for (const legacyId of Object.keys(acks)) {
    const current = pairsByLegacy.get(legacyId)
    if (!current || !sameSet(acks[legacyId]!, current)) {
      delete acks[legacyId]
      overlapChanged = true
      for (const pairKey of Object.keys(decisions)) {
        if (legacyIdFromPairKey(pairKey) === legacyId) {
          delete decisions[pairKey]
          cleared.push({ subjectId: pairKey, label: 'Decisão de sobreposição', reason: 'candidates_changed' })
        }
      }
    }
  }
  if (overlapChanged) {
    next = { ...next, overlapDecisions: decisions, overlapAcks: acks }
  }

  // Mês atravessado: some se deixou de existir.
  const months = new Set(result.effectSummary.straddlingMonths.map((m) => straddlingKey(m.competenceYear, m.competenceMonth)))
  const straddling = { ...next.straddlingDecisions }
  let straddlingChanged = false
  for (const key of Object.keys(straddling)) {
    if (!months.has(key)) {
      delete straddling[key]
      straddlingChanged = true
      cleared.push({ subjectId: key, label: `Mês ${key}`, reason: 'subject_gone' })
    }
  }
  if (straddlingChanged) {
    next = { ...next, straddlingDecisions: straddling }
  }

  return { draft: next, cleared }
}

// ---------------------------------------------------------------------------
// Contagens
// ---------------------------------------------------------------------------

export function countSelectedUnits(draft: OpeningDraft): number {
  return draft.units.filter((unit) => unit.selected).length
}

export function mapUnitLabels(draft: OpeningDraft): ReadonlyMap<string, string> {
  return new Map(draft.units.map((unit) => [unit.unitKey, `${unit.title || 'Sem nome'} · unidade ${unit.unitOrdinal}`]))
}
