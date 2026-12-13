/**
 * Modelo puro da etapa de revisão e confirmação do histórico legado (MIG-02).
 *
 * Sem React, sem rede e sem armazenamento. Tudo o que a interface sabe sobre o rascunho
 * revisado fica aqui para ser testado sem renderização: construção do rascunho a partir
 * da prévia MIG-01 e da seleção, edição por campo com valor original preservado, leitura
 * de texto pt-BR, montagem do `ReviewMigrationBatchInput` e reconciliação das decisões de
 * conflito com os candidatos devolvidos pelo servidor.
 *
 * O rascunho nunca guarda contexto confiável de servidor (autoria, instante, fuso, dia de
 * negócio, registros existentes): isso só existe no resultado do pré-voo.
 */
import { parseLegacyBusinessDate, type LegacyBusinessDate, type MoneyCents } from '../../domain/contracts'
import { formatCentsForInput } from '../../domain/acquisitions'
import {
  calculatePercentOfCents,
  createExpenseRowSubmissionFromPrepared,
  createSalesRowSubmissionFromPrepared,
  formatPtBrPercent,
  parsePtBrMoneyCell,
  parsePtBrPercentCell,
  parseQuantityCell,
  type LegacyExpenseBaseKind,
  type LegacyExpenseInputMode,
  type MigrationAuditFileEntry,
  type MigrationExpenseRowDisposition,
  type MigrationExpenseRowSubmissionInput,
  type MigrationFieldValidationError,
  type MigrationRowConflictDetail,
  type MigrationRowConflictResolution,
  type MigrationSalesRowDisposition,
  type MigrationSalesRowSubmissionInput,
  type PreparedSheetPreview,
  type ReviewMigrationBatchInput,
  type ReviewMigrationBatchResult,
  type SheetLocalSelectionState,
} from '../../migration'

// ---------------------------------------------------------------------------
// Leitura de texto pt-BR
// ---------------------------------------------------------------------------

export type TextParse<T> =
  | { readonly ok: true; readonly value: T | null }
  | { readonly ok: false; readonly message: string }

export function parseMoneyText(text: string): TextParse<MoneyCents> {
  const trimmed = text.trim()
  if (trimmed === '') {
    return { ok: true, value: null }
  }
  const parsed = parsePtBrMoneyCell(trimmed)
  if (parsed.kind === 'invalid' || parsed.cents === null) {
    return { ok: false, message: 'Informe um valor em reais, por exemplo 1.200,00.' }
  }
  if (parsed.outOfRange) {
    return { ok: false, message: 'Valor acima do limite aceito para um item.' }
  }
  if (parsed.ambiguousSeparator) {
    return { ok: false, message: 'Separador ambíguo: use vírgula para os centavos, por exemplo 1.200,00.' }
  }
  if (parsed.roundingAdjusted) {
    return { ok: false, message: 'Use no máximo duas casas decimais.' }
  }
  if (parsed.cents < 0) {
    return { ok: false, message: 'Use um valor igual ou maior que zero.' }
  }
  return { ok: true, value: parsed.cents }
}

export function parseQuantityText(text: string): TextParse<number> {
  const trimmed = text.trim()
  if (trimmed === '') {
    return { ok: true, value: null }
  }
  const parsed = parseQuantityCell(trimmed)
  if (parsed.kind === 'invalid' || parsed.quantity === null) {
    return { ok: false, message: 'Informe uma quantidade inteira, sem frações nem sinal.' }
  }
  if (parsed.outOfRange) {
    return { ok: false, message: 'Quantidade acima do limite aceito para uma linha.' }
  }
  return { ok: true, value: parsed.quantity }
}

export function parsePercentText(text: string): TextParse<number> {
  const trimmed = text.trim()
  if (trimmed === '') {
    return { ok: true, value: null }
  }
  const parsed = parsePtBrPercentCell(trimmed)
  if (parsed.kind === 'invalid' || parsed.basisPoints === null) {
    return { ok: false, message: 'Informe um percentual, por exemplo 12,5%.' }
  }
  if (parsed.outOfRange || parsed.basisPoints < 0) {
    return { ok: false, message: 'Percentual fora da faixa aceita.' }
  }
  if (parsed.roundingAdjusted) {
    return { ok: false, message: 'Use no máximo duas casas decimais no percentual.' }
  }
  return { ok: true, value: parsed.basisPoints }
}

/** Mês vazio é ausência explícita de competência; `YYYY-MM` vira período mensal sem dia. */
export function parseMonthText(text: string): TextParse<LegacyBusinessDate> {
  const trimmed = text.trim()
  if (trimmed === '') {
    return { ok: true, value: parseLegacyBusinessDate({ precision: 'unknown' }) }
  }
  const match = /^(\d{4})-(\d{2})$/.exec(trimmed)
  if (!match) {
    return { ok: false, message: 'Informe mês e ano válidos.' }
  }
  const year = Number.parseInt(match[1]!, 10)
  const month = Number.parseInt(match[2]!, 10)
  if (year < 1970 || year > 2100 || month < 1 || month > 12) {
    return { ok: false, message: 'Informe mês e ano entre 1970 e 2100.' }
  }
  return {
    ok: true,
    value: parseLegacyBusinessDate({ precision: 'month_only', competenceYear: year, competenceMonth: month }),
  }
}

export function competenceToMonthText(competence: LegacyBusinessDate): string {
  if (competence.precision === 'unknown' || competence.competenceYear === null) {
    return ''
  }
  return `${String(competence.competenceYear).padStart(4, '0')}-${String(competence.competenceMonth ?? 1).padStart(2, '0')}`
}

function centsToText(cents: MoneyCents | null): string {
  return cents === null ? '' : formatCentsForInput(cents)
}

function sameCompetence(a: LegacyBusinessDate, b: LegacyBusinessDate): boolean {
  return (
    a.precision === b.precision &&
    a.businessDate === b.businessDate &&
    a.competenceYear === b.competenceYear &&
    a.competenceMonth === b.competenceMonth
  )
}

// ---------------------------------------------------------------------------
// Rascunho de vendas
// ---------------------------------------------------------------------------

export type SalesTextField = 'quantity' | 'unitCost' | 'unitSalePrice' | 'competence'

export interface SalesDraftRow {
  readonly kind: 'sales'
  readonly sheetKey: string
  /** Estado de partida, para "restaurar originais" sem reler a planilha. */
  readonly initial: MigrationSalesRowSubmissionInput
  readonly submission: MigrationSalesRowSubmissionInput
  readonly texts: Readonly<Record<SalesTextField, string>>
  readonly textErrors: Readonly<Partial<Record<SalesTextField, string>>>
  readonly label: string
}

function salesTexts(submission: MigrationSalesRowSubmissionInput): Record<SalesTextField, string> {
  return {
    quantity: submission.revised.quantity === null ? '' : String(submission.revised.quantity),
    unitCost: centsToText(submission.revised.unitCostCents),
    unitSalePrice: centsToText(submission.revised.unitSalePriceCents),
    competence: competenceToMonthText(submission.revised.competence),
  }
}

function makeSalesDraft(sheetKey: string, submission: MigrationSalesRowSubmissionInput): SalesDraftRow {
  return {
    kind: 'sales',
    sheetKey,
    initial: submission,
    submission,
    texts: salesTexts(submission),
    textErrors: {},
    label: submission.original.rawProductName?.trim() || 'Produto ausente',
  }
}

function withSalesRevised(
  row: SalesDraftRow,
  revised: Partial<MigrationSalesRowSubmissionInput['revised']>,
  patch: Partial<MigrationSalesRowSubmissionInput> = {},
): MigrationSalesRowSubmissionInput {
  return { ...row.submission, ...patch, revised: { ...row.submission.revised, ...revised } }
}

function withoutKey<T extends object>(source: T, key: keyof T): T {
  const next = { ...source }
  delete next[key]
  return next
}

export function setSalesProductName(row: SalesDraftRow, productName: string): SalesDraftRow {
  return {
    ...row,
    submission: withSalesRevised(row, { productName, numericProductNameConfirmed: false }),
  }
}

export function setSalesText(row: SalesDraftRow, field: SalesTextField, text: string): SalesDraftRow {
  const texts = { ...row.texts, [field]: text }
  const revised = row.submission.revised

  if (field === 'quantity') {
    const parsed = parseQuantityText(text)
    if (!parsed.ok) {
      return { ...row, texts, textErrors: { ...row.textErrors, quantity: parsed.message } }
    }
    return {
      ...row,
      texts,
      textErrors: withoutKey(row.textErrors, 'quantity'),
      submission: withSalesRevised(row, {
        quantity: parsed.value,
        subtotalDivergenceConfirmed: parsed.value === revised.quantity ? revised.subtotalDivergenceConfirmed : false,
      }),
    }
  }

  if (field === 'unitCost' || field === 'unitSalePrice') {
    const parsed = parseMoneyText(text)
    if (!parsed.ok) {
      return { ...row, texts, textErrors: { ...row.textErrors, [field]: parsed.message } }
    }
    const isCost = field === 'unitCost'
    const previous = isCost ? revised.unitCostCents : revised.unitSalePriceCents
    const changed = parsed.value !== previous
    // O zero confirmado vale para o valor exato mostrado: qualquer mudança derruba a confirmação.
    // O mesmo vale para a escolha "Não sei quanto custou": digitar ou apagar o custo a desfaz.
    const zeroConfirmations = !changed
      ? revised.zeroConfirmations
      : isCost
        ? {
            unitCostZeroConfirmed: false,
            unitSalePriceZeroConfirmed: revised.zeroConfirmations.unitSalePriceZeroConfirmed,
          }
        : { ...revised.zeroConfirmations, unitSalePriceZeroConfirmed: false }
    return {
      ...row,
      texts,
      textErrors: withoutKey(row.textErrors, field),
      submission: withSalesRevised(row, {
        [isCost ? 'unitCostCents' : 'unitSalePriceCents']: parsed.value,
        zeroConfirmations,
        subtotalDivergenceConfirmed: changed ? false : revised.subtotalDivergenceConfirmed,
      }),
    }
  }

  const parsed = parseMonthText(text)
  if (!parsed.ok || parsed.value === null) {
    return {
      ...row,
      texts,
      textErrors: { ...row.textErrors, competence: parsed.ok ? 'Informe mês e ano válidos.' : parsed.message },
    }
  }
  return {
    ...row,
    texts,
    textErrors: withoutKey(row.textErrors, 'competence'),
    submission: withSalesRevised(row, { competence: parsed.value }),
  }
}

export function setSalesZeroConfirmation(
  row: SalesDraftRow,
  field: 'unitCostZeroConfirmed' | 'unitSalePriceZeroConfirmed',
  confirmed: boolean,
): SalesDraftRow {
  return {
    ...row,
    submission: withSalesRevised(row, {
      zeroConfirmations: { ...row.submission.revised.zeroConfirmations, [field]: confirmed },
    }),
  }
}

/**
 * Escolha explícita "Não sei quanto custou" (D-11). Marcar deixa o custo vazio, sem zero e sem
 * valor; desmarcar volta a linha para "custo pendente". Nunca grava R$ 0,00.
 */
export function setSalesCostAbsent(row: SalesDraftRow, absent: boolean): SalesDraftRow {
  const revised = row.submission.revised
  if (absent) {
    return {
      ...row,
      texts: { ...row.texts, unitCost: '' },
      textErrors: withoutKey(row.textErrors, 'unitCost'),
      submission: withSalesRevised(row, {
        unitCostCents: null,
        zeroConfirmations: {
          unitCostZeroConfirmed: false,
          unitSalePriceZeroConfirmed: revised.zeroConfirmations.unitSalePriceZeroConfirmed,
          unitCostAbsentConfirmed: true,
        },
        subtotalDivergenceConfirmed: revised.unitCostCents === null ? revised.subtotalDivergenceConfirmed : false,
      }),
    }
  }
  return {
    ...row,
    submission: withSalesRevised(row, {
      zeroConfirmations: {
        unitCostZeroConfirmed: revised.zeroConfirmations.unitCostZeroConfirmed,
        unitSalePriceZeroConfirmed: revised.zeroConfirmations.unitSalePriceZeroConfirmed,
      },
    }),
  }
}

/**
 * A planilha informa um custo total maior que zero para a linha. Declarar custo ausente ignora esse
 * total, então a pessoa precisa dar ciência explícita (total zero ou ausente não pede nada).
 */
export function informedTotalCostToIgnore(row: SalesDraftRow): MoneyCents | null {
  const informed = row.submission.original.informedTotalCostCents
  return informed !== null && informed > 0 ? informed : null
}

function isEligibleForCostAbsentChoice(row: SalesDraftRow): boolean {
  const { submission } = row
  return (
    submission.selected &&
    submission.disposition === 'confirm_legacy_sale' &&
    submission.revised.unitCostCents === null &&
    submission.revised.zeroConfirmations.unitCostAbsentConfirmed !== true &&
    row.textErrors.unitCost === undefined
  )
}

/**
 * Linha de venda que pode receber a escolha em lote: incluída, para confirmar e com custo vazio.
 * Linhas com custo total informado na planilha ficam de fora: a escolha é feita linha a linha.
 */
export function canMarkCostAbsent(row: SalesDraftRow): boolean {
  return isEligibleForCostAbsentChoice(row) && informedTotalCostToIgnore(row) === null
}

/** Linha sem custo que o lote pula porque a planilha informa um custo total (exige ciência por linha). */
export function isCostAbsentSkippedByInformedTotal(row: SalesDraftRow): boolean {
  return isEligibleForCostAbsentChoice(row) && informedTotalCostToIgnore(row) !== null
}

export function isCostMarkedAbsent(row: SalesDraftRow): boolean {
  const { submission } = row
  return (
    submission.selected &&
    submission.disposition === 'confirm_legacy_sale' &&
    submission.revised.zeroConfirmations.unitCostAbsentConfirmed === true
  )
}

export function setSalesFlag(
  row: SalesDraftRow,
  field: 'numericProductNameConfirmed' | 'subtotalDivergenceConfirmed',
  value: boolean,
): SalesDraftRow {
  return { ...row, submission: withSalesRevised(row, { [field]: value }) }
}

export function setSalesSelected(row: SalesDraftRow, selected: boolean): SalesDraftRow {
  return { ...row, submission: { ...row.submission, selected } }
}

/** Só as três disposições sem decisão pendente são oferecidas (D-11/D-18). */
export function setSalesDisposition(
  row: SalesDraftRow,
  disposition: Exclude<MigrationSalesRowDisposition, 'ongoing_operation_link_pending_decision'>,
): SalesDraftRow {
  return { ...row, submission: { ...row.submission, disposition } }
}

export function setSalesConflictResolution(
  row: SalesDraftRow,
  conflictResolution: MigrationRowConflictResolution | null,
): SalesDraftRow {
  return { ...row, submission: { ...row.submission, conflictResolution } }
}

export function restoreSalesOriginal(row: SalesDraftRow): SalesDraftRow {
  return {
    ...row,
    submission: { ...row.initial, selected: row.submission.selected },
    texts: salesTexts(row.initial),
    textErrors: {},
  }
}

export function isSalesRowRevised(row: SalesDraftRow): boolean {
  const { initial, submission } = row
  return (
    initial.revised.productName !== submission.revised.productName ||
    initial.revised.quantity !== submission.revised.quantity ||
    initial.revised.unitCostCents !== submission.revised.unitCostCents ||
    initial.revised.unitSalePriceCents !== submission.revised.unitSalePriceCents ||
    !sameCompetence(initial.revised.competence, submission.revised.competence)
  )
}

export interface LocalSalesTotals {
  readonly costCents: bigint | null
  readonly revenueCents: bigint | null
  readonly costDivergent: boolean
  readonly revenueDivergent: boolean
}

/** Recalcula subtotais em BigInt para mostrar a divergência antes mesmo do pré-voo. */
export function computeLocalSalesTotals(submission: MigrationSalesRowSubmissionInput): LocalSalesTotals {
  const { quantity, unitCostCents, unitSalePriceCents } = submission.revised
  const costCents =
    quantity !== null && unitCostCents !== null ? BigInt(quantity) * BigInt(unitCostCents) : null
  const revenueCents =
    quantity !== null && unitSalePriceCents !== null ? BigInt(quantity) * BigInt(unitSalePriceCents) : null
  const informedCost = submission.original.informedTotalCostCents
  const informedRevenue = submission.original.informedTotalRevenueCents
  return {
    costCents,
    revenueCents,
    costDivergent: costCents !== null && informedCost !== null && costCents !== BigInt(informedCost),
    revenueDivergent:
      revenueCents !== null && informedRevenue !== null && revenueCents !== BigInt(informedRevenue),
  }
}

// ---------------------------------------------------------------------------
// Rascunho de despesas
// ---------------------------------------------------------------------------

export type ExpenseTextField = 'percent' | 'fixedAmount' | 'baseAmount' | 'competence'

export interface ExpenseBaseOptions {
  readonly sheetCalculatedRevenueCents: MoneyCents | null
  readonly sheetControlRevenueCents: MoneyCents | null
}

export interface ExpenseParsedValues {
  readonly percentBasisPoints: number | null
  readonly fixedAmountCents: MoneyCents | null
  readonly manualBaseCents: MoneyCents | null
}

export interface ExpenseDraftRow {
  readonly kind: 'expense'
  readonly sheetKey: string
  readonly initial: MigrationExpenseRowSubmissionInput
  readonly submission: MigrationExpenseRowSubmissionInput
  readonly bases: ExpenseBaseOptions
  readonly parsed: ExpenseParsedValues
  readonly texts: Readonly<Record<ExpenseTextField, string>>
  readonly textErrors: Readonly<Partial<Record<ExpenseTextField, string>>>
  readonly label: string
}

function expenseTexts(
  submission: MigrationExpenseRowSubmissionInput,
  parsed: ExpenseParsedValues,
): Record<ExpenseTextField, string> {
  return {
    percent:
      parsed.percentBasisPoints === null
        ? ''
        : formatPtBrPercent(parsed.percentBasisPoints).replace('%', ''),
    fixedAmount: centsToText(parsed.fixedAmountCents),
    baseAmount: centsToText(parsed.manualBaseCents),
    competence: competenceToMonthText(submission.revised.competence),
  }
}

function makeExpenseDraft(
  sheetKey: string,
  submission: MigrationExpenseRowSubmissionInput,
  bases: ExpenseBaseOptions,
): ExpenseDraftRow {
  const parsed: ExpenseParsedValues = {
    percentBasisPoints: submission.revised.percentBasisPoints,
    fixedAmountCents: submission.revised.fixedAmountCents,
    manualBaseCents: submission.revised.baseKind === 'manual_confirmed_base' ? submission.revised.baseCents : null,
  }
  return {
    kind: 'expense',
    sheetKey,
    initial: submission,
    submission,
    bases,
    parsed,
    texts: expenseTexts(submission, parsed),
    textErrors: {},
    label: submission.original.label.trim() || 'Despesa sem descrição',
  }
}

function baseCentsFor(
  baseKind: LegacyExpenseBaseKind | null,
  bases: ExpenseBaseOptions,
  parsed: ExpenseParsedValues,
): MoneyCents | null {
  switch (baseKind) {
    case 'sheet_calculated_revenue':
      return bases.sheetCalculatedRevenueCents
    case 'sheet_control_revenue':
      return bases.sheetControlRevenueCents
    case 'manual_confirmed_base':
      return parsed.manualBaseCents
    default:
      return null
  }
}

/**
 * Projeta os valores digitados no formato do contrato conforme o modo escolhido: valor fixo
 * não leva percentual nem base; percentual não leva valor fixo (um único registro por despesa).
 * Confirmações de divergência e de zero acompanham o valor exato: mudou, caiu.
 */
function projectExpense(
  row: ExpenseDraftRow,
  parsed: ExpenseParsedValues,
  mode: LegacyExpenseInputMode,
  baseKind: LegacyExpenseBaseKind | null,
  competence: LegacyBusinessDate,
): MigrationExpenseRowSubmissionInput {
  const previous = row.submission.revised
  const percent = mode === 'fixed_amount' ? null : parsed.percentBasisPoints
  const fixed = mode === 'percentage_of_base' ? null : parsed.fixedAmountCents
  const kind = mode === 'fixed_amount' ? null : baseKind
  const baseCents = mode === 'fixed_amount' ? null : baseCentsFor(kind, row.bases, parsed)
  const valuesChanged =
    percent !== previous.percentBasisPoints ||
    fixed !== previous.fixedAmountCents ||
    baseCents !== previous.baseCents ||
    mode !== previous.inputMode
  return {
    ...row.submission,
    revised: {
      ...previous,
      inputMode: mode,
      percentBasisPoints: percent,
      fixedAmountCents: fixed,
      baseKind: kind,
      baseCents,
      competence,
      zeroConfirmations: valuesChanged
        ? { fixedAmountZeroConfirmed: false, percentZeroConfirmed: false }
        : previous.zeroConfirmations,
      divergenceConfirmed: valuesChanged ? false : previous.divergenceConfirmed,
      acceptedByUser: valuesChanged ? false : previous.acceptedByUser,
    },
  }
}

export function setExpenseLabel(row: ExpenseDraftRow, label: string): ExpenseDraftRow {
  return {
    ...row,
    submission: { ...row.submission, revised: { ...row.submission.revised, label, acceptedByUser: false } },
  }
}

export function setExpenseMode(row: ExpenseDraftRow, mode: LegacyExpenseInputMode): ExpenseDraftRow {
  const revised = row.submission.revised
  return {
    ...row,
    submission: projectExpense(row, row.parsed, mode, revised.baseKind, revised.competence),
  }
}

export function setExpenseBaseKind(row: ExpenseDraftRow, baseKind: LegacyExpenseBaseKind | null): ExpenseDraftRow {
  const revised = row.submission.revised
  return {
    ...row,
    submission: projectExpense(row, row.parsed, revised.inputMode, baseKind, revised.competence),
  }
}

export function setExpenseText(row: ExpenseDraftRow, field: ExpenseTextField, text: string): ExpenseDraftRow {
  const texts = { ...row.texts, [field]: text }
  const revised = row.submission.revised

  if (field === 'competence') {
    const parsed = parseMonthText(text)
    if (!parsed.ok || parsed.value === null) {
      return {
        ...row,
        texts,
        textErrors: { ...row.textErrors, competence: parsed.ok ? 'Informe mês e ano válidos.' : parsed.message },
      }
    }
    return {
      ...row,
      texts,
      textErrors: withoutKey(row.textErrors, 'competence'),
      submission: { ...row.submission, revised: { ...revised, competence: parsed.value } },
    }
  }

  let nextParsed: ExpenseParsedValues
  if (field === 'percent') {
    const percent = parsePercentText(text)
    if (!percent.ok) {
      return { ...row, texts, textErrors: { ...row.textErrors, percent: percent.message } }
    }
    nextParsed = { ...row.parsed, percentBasisPoints: percent.value }
  } else {
    const money = parseMoneyText(text)
    if (!money.ok) {
      return { ...row, texts, textErrors: { ...row.textErrors, [field]: money.message } }
    }
    nextParsed =
      field === 'fixedAmount'
        ? { ...row.parsed, fixedAmountCents: money.value }
        : { ...row.parsed, manualBaseCents: money.value }
  }
  return {
    ...row,
    texts,
    textErrors: withoutKey(row.textErrors, field),
    parsed: nextParsed,
    submission: projectExpense(row, nextParsed, revised.inputMode, revised.baseKind, revised.competence),
  }
}

export function setExpenseZeroConfirmation(
  row: ExpenseDraftRow,
  field: 'fixedAmountZeroConfirmed' | 'percentZeroConfirmed',
  confirmed: boolean,
): ExpenseDraftRow {
  const revised = row.submission.revised
  return {
    ...row,
    submission: {
      ...row.submission,
      revised: { ...revised, zeroConfirmations: { ...revised.zeroConfirmations, [field]: confirmed } },
    },
  }
}

export function setExpenseFlag(
  row: ExpenseDraftRow,
  field: 'divergenceConfirmed' | 'acceptedByUser',
  value: boolean,
): ExpenseDraftRow {
  return {
    ...row,
    submission: { ...row.submission, revised: { ...row.submission.revised, [field]: value } },
  }
}

export function setExpenseSelected(row: ExpenseDraftRow, selected: boolean): ExpenseDraftRow {
  return { ...row, submission: { ...row.submission, selected } }
}

export function setExpenseDisposition(
  row: ExpenseDraftRow,
  disposition: MigrationExpenseRowDisposition,
): ExpenseDraftRow {
  return { ...row, submission: { ...row.submission, disposition } }
}

export function setExpenseConflictResolution(
  row: ExpenseDraftRow,
  conflictResolution: MigrationRowConflictResolution | null,
): ExpenseDraftRow {
  return { ...row, submission: { ...row.submission, conflictResolution } }
}

export function restoreExpenseOriginal(row: ExpenseDraftRow): ExpenseDraftRow {
  return makeExpenseDraft(row.sheetKey, { ...row.initial, selected: row.submission.selected }, row.bases)
}

export function calculateExpenseAmount(row: ExpenseDraftRow): MoneyCents | null {
  const { percentBasisPoints, baseCents } = row.submission.revised
  if (percentBasisPoints === null || baseCents === null) {
    return null
  }
  return calculatePercentOfCents(baseCents, percentBasisPoints).amountCents
}

// ---------------------------------------------------------------------------
// Rascunho do lote
// ---------------------------------------------------------------------------

export type ReviewDraftRow = SalesDraftRow | ExpenseDraftRow

export interface ReviewDraft {
  readonly sales: readonly SalesDraftRow[]
  readonly expenses: readonly ExpenseDraftRow[]
}

export const EMPTY_REVIEW_DRAFT: ReviewDraft = { sales: [], expenses: [] }

/** Fonte de uma aba de vendas elegível para a revisão (prévia MIG-01 + seleção local). */
export interface ReviewSheetSource {
  readonly sheetKey: string
  readonly preview: PreparedSheetPreview
  readonly selection: SheetLocalSelectionState
}

export function isReviewableSheet(preview: PreparedSheetPreview): boolean {
  return preview.targetMode === 'historical_sales' && !preview.isPatrimonyNotice && !preview.isEmptySheet
}

export function listReviewSources(
  results: readonly {
    readonly sheetKey: string
    readonly preview: PreparedSheetPreview | null
    readonly selection: SheetLocalSelectionState
  }[],
): readonly ReviewSheetSource[] {
  const sources: ReviewSheetSource[] = []
  for (const result of results) {
    if (result.preview && isReviewableSheet(result.preview)) {
      sources.push({ sheetKey: result.sheetKey, preview: result.preview, selection: result.selection })
    }
  }
  return sources
}

function sameContent(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Sincroniza o rascunho com a prévia e a seleção atuais. Linhas que continuam selecionadas
 * mantêm as edições se a origem e os valores originais não mudaram; linhas novas partem do
 * contrato (zero e aceites desligados); linhas que saíram da seleção deixam o rascunho.
 */
export function syncReviewDraft(
  previous: ReviewDraft,
  sources: readonly ReviewSheetSource[],
): ReviewDraft {
  const previousSales = new Map(previous.sales.map((row) => [row.submission.rowId, row]))
  const previousExpenses = new Map(previous.expenses.map((row) => [row.submission.rowId, row]))
  const sales: SalesDraftRow[] = []
  const expenses: ExpenseDraftRow[] = []

  for (const source of sources) {
    const selected = new Set(source.selection.selectedRowIds)
    for (const prepared of source.preview.salesRows) {
      if (!selected.has(prepared.id)) {
        continue
      }
      const fresh = createSalesRowSubmissionFromPrepared(prepared)
      const kept = previousSales.get(prepared.id)
      const base: MigrationSalesRowSubmissionInput = { ...fresh, selected: true }
      if (
        kept &&
        sameContent(kept.initial.original, base.original) &&
        sameContent(kept.initial.provenance, base.provenance)
      ) {
        sales.push(kept)
      } else {
        sales.push(makeSalesDraft(source.sheetKey, base))
      }
    }

    const bases: ExpenseBaseOptions = {
      sheetCalculatedRevenueCents: source.preview.totals.calculatedTotalRevenueCents,
      sheetControlRevenueCents: source.preview.totals.sheetControlTotalRevenueCents,
    }
    for (const prepared of source.preview.expenseRows) {
      const fresh = createExpenseRowSubmissionFromPrepared(prepared, source.preview.suggestedCompetence)
      const kept = previousExpenses.get(prepared.id)
      if (
        kept &&
        sameContent(kept.initial.original, fresh.original) &&
        sameContent(kept.initial.provenance, fresh.provenance)
      ) {
        expenses.push(kept)
      } else {
        expenses.push(makeExpenseDraft(source.sheetKey, fresh, bases))
      }
    }
  }
  return { sales, expenses }
}

export function updateSalesRow(
  draft: ReviewDraft,
  rowId: string,
  update: (row: SalesDraftRow) => SalesDraftRow,
): ReviewDraft {
  let changed = false
  const sales = draft.sales.map((row) => {
    if (row.submission.rowId !== rowId) {
      return row
    }
    const next = update(row)
    changed = changed || next !== row
    return next
  })
  return changed ? { ...draft, sales } : draft
}

export function updateExpenseRow(
  draft: ReviewDraft,
  rowId: string,
  update: (row: ExpenseDraftRow) => ExpenseDraftRow,
): ReviewDraft {
  let changed = false
  const expenses = draft.expenses.map((row) => {
    if (row.submission.rowId !== rowId) {
      return row
    }
    const next = update(row)
    changed = changed || next !== row
    return next
  })
  return changed ? { ...draft, expenses } : draft
}

/** Candidatas fora da seleção da prévia: sempre contadas, nunca enviadas como linhas. */
export function countUnselectedCandidates(sources: readonly ReviewSheetSource[]): number {
  let count = 0
  for (const source of sources) {
    const selected = new Set(source.selection.selectedRowIds)
    count += source.preview.salesRows.filter((row) => !selected.has(row.id)).length
  }
  return count
}

export function countExcludedStockSheets(
  results: readonly { readonly preview: PreparedSheetPreview | null }[],
): number {
  return results.filter((item) => item.preview !== null && item.preview.targetMode === 'initial_stock').length
}

export function buildReviewInput(
  companyId: string,
  draft: ReviewDraft,
  sources: readonly ReviewSheetSource[],
): ReviewMigrationBatchInput {
  const usedSheets = new Set([...draft.sales, ...draft.expenses].map((row) => row.sheetKey))
  const auditFiles: MigrationAuditFileEntry[] = sources
    .filter((source) => usedSheets.has(source.sheetKey))
    .map(({ preview }) => ({
      fileName: preview.fileName,
      contentSha256: preview.contentSha256,
      sheetName: preview.sheetName,
      sheetIndex: preview.sheetIndex,
      mappingVersion: preview.mappingVersion,
      preparedAt: preview.preparedAt,
    }))
  return {
    companyId,
    auditFiles,
    salesRows: draft.sales.map((row) => row.submission),
    expenseRows: draft.expenses.map((row) => row.submission),
    unselectedCandidateRowsCount: countUnselectedCandidates(sources),
  }
}

export function countSelectedRows(draft: ReviewDraft): { readonly sales: number; readonly expenses: number } {
  return {
    sales: draft.sales.filter((row) => row.submission.selected).length,
    expenses: draft.expenses.filter((row) => row.submission.selected).length,
  }
}

/** Erros de leitura de texto das linhas selecionadas: impedem o pré-voo até serem corrigidos. */
export function countLocalTextErrors(draft: ReviewDraft): number {
  const count = (row: ReviewDraftRow) =>
    row.submission.selected ? Object.keys(row.textErrors).length : 0
  return draft.sales.reduce((sum, row) => sum + count(row), 0) + draft.expenses.reduce((sum, row) => sum + count(row), 0)
}

export function mapRowLabels(draft: ReviewDraft): Readonly<Record<string, string>> {
  const labels: Record<string, string> = {}
  for (const row of draft.sales) {
    labels[row.submission.rowId] = row.label
  }
  for (const row of draft.expenses) {
    labels[row.submission.rowId] = row.label
  }
  return labels
}

// ---------------------------------------------------------------------------
// Conflitos
// ---------------------------------------------------------------------------

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false
  }
  const set = new Set(a)
  return b.every((id) => set.has(id))
}

export interface ClearedDecision {
  readonly rowId: string
  readonly label: string
  readonly reason: 'candidates_changed' | 'conflict_gone'
}

/**
 * Compara as decisões de conflito guardadas com os candidatos que o servidor apresentou no
 * pré-voo mais recente. A confirmação vale só para o conjunto exato que a pessoa viu; se o
 * conjunto mudou, a decisão é desfeita e precisa ser tomada de novo.
 */
export function reconcileConflictDecisions(
  draft: ReviewDraft,
  review: ReviewMigrationBatchResult,
): { readonly draft: ReviewDraft; readonly cleared: readonly ClearedDecision[] } {
  const conflictByRow = new Map<string, MigrationRowConflictDetail | null>()
  for (const row of review.salesRows) {
    conflictByRow.set(row.rowId, row.conflict)
  }
  for (const row of review.expenseRows) {
    conflictByRow.set(row.rowId, row.conflict)
  }
  const cleared: ClearedDecision[] = []

  function needsClearing(rowId: string, resolution: MigrationRowConflictResolution | null | undefined) {
    if (!resolution) {
      return null
    }
    const conflict = conflictByRow.get(rowId) ?? null
    if (!conflict) {
      return 'conflict_gone' as const
    }
    if (
      resolution.action !== 'keep_existing_history' &&
      !sameIdSet(resolution.acknowledgedCandidateIds ?? [], conflict.candidateIds)
    ) {
      return 'candidates_changed' as const
    }
    return null
  }

  let changed = false
  const sales = draft.sales.map((row) => {
    const reason = needsClearing(row.submission.rowId, row.submission.conflictResolution)
    if (!reason) {
      return row
    }
    changed = true
    cleared.push({ rowId: row.submission.rowId, label: row.label, reason })
    return setSalesConflictResolution(row, null)
  })
  const expenses = draft.expenses.map((row) => {
    const reason = needsClearing(row.submission.rowId, row.submission.conflictResolution)
    if (!reason) {
      return row
    }
    changed = true
    cleared.push({ rowId: row.submission.rowId, label: row.label, reason })
    return setExpenseConflictResolution(row, null)
  })
  return { draft: changed ? { sales, expenses } : draft, cleared }
}

/** Decisão de similaridade vinculada exatamente aos candidatos que o servidor mostrou. */
export function buildSimilarityResolution(
  action: 'import_as_distinct_occurrence' | 'discard_as_same_record' | 'keep_in_review_decide_later',
  conflict: MigrationRowConflictDetail,
): MigrationRowConflictResolution {
  return { action, acknowledgedCandidateIds: [...conflict.candidateIds] }
}

// ---------------------------------------------------------------------------
// Cobertura de candidatos do conflito (MIG-02 P1)
// ---------------------------------------------------------------------------

/**
 * Campos aditivos do contrato de conflito: quantos candidatos o servidor viu e quantos ficaram
 * fora da lista auditável. São opcionais; um servidor sem eles equivale a cobertura completa.
 * A forma é estrutural, então continua compatível quando o contrato passar a declará-los.
 */
export type ConflictWithCoverage = MigrationRowConflictDetail & {
  readonly candidateCoverage?: 'complete' | 'partial_bounded'
  readonly totalCandidateCount?: number
  readonly omittedCandidateCount?: number
}

export interface ConflictCoverage {
  readonly coverage: 'complete' | 'partial_bounded'
  /** Candidatos que o servidor mostrou e que a decisão reconhece. */
  readonly seen: number
  /** Total que o servidor encontrou (igual a `seen` quando a cobertura é completa). */
  readonly total: number
  /** Candidatos que ficaram fora da lista. Zero com cobertura parcial significa "quantidade não informada". */
  readonly omitted: number
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null
}

export function describeConflictCoverage(conflict: ConflictWithCoverage): ConflictCoverage {
  const seen = conflict.candidateIds.length
  const declaredTotal = nonNegativeInteger(conflict.totalCandidateCount)
  const declaredOmitted = nonNegativeInteger(conflict.omittedCandidateCount)
  const omitted = declaredOmitted ?? Math.max(0, (declaredTotal ?? seen) - seen)
  const total = Math.max(declaredTotal ?? seen, seen + omitted)
  // Qualquer sinal de truncamento vence a declaração "complete": na dúvida, a cobertura é parcial.
  const partial = conflict.candidateCoverage === 'partial_bounded' || omitted > 0
  return { coverage: partial ? 'partial_bounded' : 'complete', seen, total, omitted }
}

/** Ações que o servidor autorizou para esta linha. Sem a lista, nada é oferecido além do que já era seguro. */
export function isConflictActionAllowed(conflict: MigrationRowConflictDetail, action: string): boolean {
  return (conflict.allowedActions as readonly string[] | undefined)?.includes(action) ?? false
}

// ---------------------------------------------------------------------------
// Erros por campo
// ---------------------------------------------------------------------------

export function errorsForField(
  errors: readonly MigrationFieldValidationError[],
  field: MigrationFieldValidationError['field'],
): readonly MigrationFieldValidationError[] {
  return errors.filter((error) => error.field === field)
}
