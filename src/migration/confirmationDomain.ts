import {
  parseLegacyBusinessDate,
  parseMoneyCents,
  validateLegacyRowProvenance,
  type AggregateMoneyCents,
  type LegacyBusinessDate,
  type MoneyCents,
} from '../domain/contracts'
import { formatBrlCents } from '../domain/acquisitions'
import { formatCompetencePeriod, normalizeTextToken } from './layoutDetector'
import { DEFAULT_MIGRATION_LIMITS, type MigrationLimits } from './limits'
import { calculatePercentOfCents, formatPtBrPercent } from './ptBrMoney'
import { computeSha256Hex } from './security'
import type { ExpenseConferenceRow, PreparedProvenance, PreparedSalesRow } from './types'
import {
  MIGRATION_CONFIRMATION_CONTRACT_VERSION,
  MIGRATION_LEGACY_NON_EFFECTS,
  MIGRATION_PENDING_POLICIES_SNAPSHOT,
  MIGRATION_REVERSAL_PENDING_STATE,
  type CanonicalRowOrigin,
  type ConfirmMigrationBatchInput,
  type ConfirmMigrationBatchResult,
  type ExistingLegacyRecordSummary,
  type MigrationAuditProvenance,
  type MigrationBatchEffectSummary,
  type MigrationCommandType,
  type MigrationCompetenceSummary,
  type MigrationConflictAction,
  type MigrationConflictFieldComparison,
  type MigrationExpenseRowOutcome,
  type MigrationExpenseRowOutcomeStatus,
  type MigrationExpenseRowSubmissionInput,
  type MigrationFieldValidationError,
  type MigrationRowConflictDetail,
  type MigrationRowEffectDeclaration,
  type MigrationRowReviewState,
  type MigrationSalesRowOutcome,
  type MigrationSalesRowOutcomeStatus,
  type MigrationSalesRowSubmissionInput,
  type ReviewMigrationBatchInput,
  type ReviewMigrationBatchResult,
  type ReviewedExpenseRowResult,
  type ReviewedSalesRowResult,
} from './confirmationTypes'

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/
const NUMERIC_ONLY_REGEX = /^\d+(?:[.,]\d+)?$/
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER)
const MAX_PERCENT_BPS = 10_000_000

const FORBIDDEN_EXPENSE_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'control_total',
  'control_subtotal',
  'control_final_report',
  'control_section_header',
  'header',
  'pre_header_title',
])

const SIMILARITY_ALLOWED_ACTIONS: readonly MigrationConflictAction[] = [
  'import_as_distinct_occurrence',
  'discard_as_same_record',
  'keep_in_review_decide_later',
  'link_existing_pending_decision',
]

function safeBigIntToMoneyCents(value: bigint): MoneyCents | null {
  if (value > MAX_SAFE_BIGINT || value < MIN_SAFE_BIGINT) {
    return null
  }
  return parseMoneyCents(Number(value), { allowNegative: true })
}

function safeMultiplyNonNegativeCents(unitCents: MoneyCents, quantity: number): MoneyCents | null {
  const product = BigInt(unitCents) * BigInt(quantity)
  if (product < 0n || product > MAX_SAFE_BIGINT) {
    return null
  }
  return parseMoneyCents(Number(product))
}

function safeSubtractCents(a: MoneyCents, b: MoneyCents): MoneyCents | null {
  return safeBigIntToMoneyCents(BigInt(a) - BigInt(b))
}

function isNumericOnlyText(value: string): boolean {
  return NUMERIC_ONLY_REGEX.test(value.trim())
}

function formatOptionalMoneyDisplay(value: MoneyCents | null): string {
  return value === null ? 'Ausente' : formatBrlCents(value)
}

function formatOptionalQuantityDisplay(value: number | null): string {
  return value === null ? 'Ausente' : String(value)
}

function getCompetenceKey(competence: LegacyBusinessDate): string {
  if (
    competence.precision === 'unknown' ||
    typeof competence.competenceYear !== 'number' ||
    typeof competence.competenceMonth !== 'number' ||
    !Number.isInteger(competence.competenceYear) ||
    !Number.isInteger(competence.competenceMonth)
  ) {
    return 'unknown'
  }
  return `${String(competence.competenceYear).padStart(4, '0')}-${String(competence.competenceMonth).padStart(2, '0')}`
}

function areCompetencesEqual(a: LegacyBusinessDate, b: LegacyBusinessDate): boolean {
  return (
    a.precision === b.precision &&
    a.businessDate === b.businessDate &&
    a.competenceYear === b.competenceYear &&
    a.competenceMonth === b.competenceMonth
  )
}

function haveSameCompetenceMonth(a: LegacyBusinessDate, b: LegacyBusinessDate): boolean {
  if (a.precision === 'unknown' || b.precision === 'unknown') {
    return false
  }
  return a.competenceYear === b.competenceYear && a.competenceMonth === b.competenceMonth
}

/**
 * Valida a identidade canônica de origem (empresa + hash SHA-256 do conteúdo +
 * posição na aba `sheetIndex` e `rowNumber`), lançando `RangeError` se inválida.
 */
export function assertValidCanonicalOrigin(origin: CanonicalRowOrigin): CanonicalRowOrigin {
  const companyId = origin.companyId.trim()
  if (companyId.length === 0) {
    throw new RangeError('Identidade de origem exige companyId não vazio.')
  }
  const hash = origin.contentSha256.trim().toLowerCase()
  if (!SHA256_HEX_REGEX.test(hash)) {
    throw new RangeError('Identidade de origem exige contentSha256 hexadecimal de 64 caracteres.')
  }
  if (!Number.isInteger(origin.sheetIndex) || origin.sheetIndex < 0) {
    throw new RangeError('Identidade de origem exige sheetIndex inteiro >= 0.')
  }
  if (!Number.isInteger(origin.rowNumber) || origin.rowNumber < 1) {
    throw new RangeError('Identidade de origem exige rowNumber inteiro >= 1.')
  }
  return {
    companyId,
    contentSha256: hash,
    sheetIndex: origin.sheetIndex,
    rowNumber: origin.rowNumber,
  }
}

/**
 * Gera a chave canônica de identidade de origem por empresa, conteúdo e posição.
 *
 * `fileName` e `mappingVersion` ficam exclusivamente na trilha de auditoria:
 * renomear o arquivo ou alterar a versão do mapeamento produz a mesma chave
 * canônica e não transforma o mesmo conteúdo em registro novo (CA-27).
 */
export function buildCanonicalRowOriginKey(origin: CanonicalRowOrigin): string {
  const valid = assertValidCanonicalOrigin(origin)
  return `${valid.companyId}::${valid.contentSha256}::s${valid.sheetIndex}::r${valid.rowNumber}`
}

export function isSameCanonicalOrigin(a: CanonicalRowOrigin, b: CanonicalRowOrigin): boolean {
  return buildCanonicalRowOriginKey(a) === buildCanonicalRowOriginKey(b)
}

/**
 * Converte a proveniência preparada (MIG-01) em proveniência de auditoria
 * validada pelo contrato `LegacyRowProvenance` da FND-03.
 */
export function toMigrationAuditProvenance(
  prepared: PreparedProvenance,
  serverContext: {
    readonly importedByUserId: string | null
    readonly importedAt: string
  },
): MigrationAuditProvenance {
  const normalizedHash = prepared.contentSha256.trim().toLowerCase()
  const base = validateLegacyRowProvenance({
    fileName: prepared.fileName,
    contentSha256: normalizedHash,
    sheetName: prepared.sheetName,
    rowNumber: prepared.rowNumber,
    mappingVersion: prepared.mappingVersion,
    importedByUserId: serverContext.importedByUserId,
    importedAt: serverContext.importedAt,
  })
  if (!Number.isInteger(prepared.sheetIndex) || prepared.sheetIndex < 0) {
    throw new RangeError('Proveniência de migração exige sheetIndex inteiro >= 0.')
  }
  if (Number.isNaN(Date.parse(prepared.preparedAt))) {
    throw new RangeError('Proveniência de migração exige preparedAt em timestamp ISO válido.')
  }
  return {
    ...base,
    sheetIndex: prepared.sheetIndex,
    preparedAt: prepared.preparedAt,
  }
}

/**
 * Cria um rascunho editável de linha de venda para MIG-02 a partir de uma linha
 * preparada em MIG-01, preservando todos os campos originais intactos e iniciando
 * confirmações de zero como `false` (gesto explícito obrigatório por linha/campo).
 */
export function createSalesRowSubmissionFromPrepared(
  preparedRow: PreparedSalesRow,
): MigrationSalesRowSubmissionInput {
  return {
    rowId: preparedRow.id,
    selected: preparedRow.defaultSelected,
    provenance: preparedRow.provenance,
    original: {
      rawProductName: preparedRow.rawProductName,
      normalizedProductName: preparedRow.normalizedProductName,
      isNumericProductName: preparedRow.isNumericProductName,
      rawQuantity: preparedRow.rawQuantity,
      quantity: preparedRow.quantity,
      rawUnitCost: preparedRow.rawUnitCost,
      unitCostCents: preparedRow.unitCostCents,
      isExplicitZeroCost: preparedRow.isExplicitZeroCost,
      rawUnitSalePrice: preparedRow.rawUnitSalePrice,
      unitSalePriceCents: preparedRow.unitSalePriceCents,
      isExplicitZeroSalePrice: preparedRow.isExplicitZeroSalePrice,
      informedTotalCostCents: preparedRow.informedTotalCostCents,
      informedTotalCostSource: preparedRow.informedTotalCostSource,
      informedTotalRevenueCents: preparedRow.informedTotalRevenueCents,
      informedTotalRevenueSource: preparedRow.informedTotalRevenueSource,
      suggestedCompetence: preparedRow.suggestedCompetence,
      originalIssues: preparedRow.issues,
    },
    revised: {
      productName: preparedRow.normalizedProductName,
      numericProductNameConfirmed: false,
      quantity: preparedRow.quantity,
      unitCostCents: preparedRow.unitCostCents,
      unitSalePriceCents: preparedRow.unitSalePriceCents,
      zeroConfirmations: {
        unitCostZeroConfirmed: false,
        unitSalePriceZeroConfirmed: false,
      },
      subtotalDivergenceConfirmed: false,
      competence: preparedRow.suggestedCompetence,
      notes: null,
    },
    disposition: preparedRow.hasPendingReview ? 'keep_in_review' : 'confirm_legacy_sale',
    conflictResolution: null,
    ongoingAcquisitionRef: null,
  }
}

/**
 * Cria um rascunho editável de despesa para MIG-02 a partir de uma linha de
 * conferência de despesa da MIG-01, preservando valores originais, exigindo
 * aceite explícito por despesa e sem escolher escopo operacional pendente D-11/D-18.
 */
export function createExpenseRowSubmissionFromPrepared(
  expenseRow: ExpenseConferenceRow,
  competence: LegacyBusinessDate,
): MigrationExpenseRowSubmissionInput {
  const hasPercent = expenseRow.percentBasisPoints !== null
  const hasInformed = expenseRow.informedAmountCents !== null
  const inputMode = hasPercent ? 'percentage_of_base' : 'fixed_amount'
  const baseKind =
    expenseRow.baseKind === 'calculated_revenue'
      ? 'sheet_calculated_revenue'
      : expenseRow.baseKind === 'sheet_total_revenue'
        ? 'sheet_control_revenue'
        : null

  return {
    rowId: expenseRow.id,
    selected: expenseRow.defaultSelected,
    provenance: expenseRow.provenance,
    original: {
      label: expenseRow.label,
      sourceRowKind: 'expense_conference',
      percentBasisPoints: expenseRow.percentBasisPoints,
      rawPercentText: expenseRow.rawPercentText,
      baseCents: expenseRow.baseCents,
      calculatedAmountCents: expenseRow.calculatedAmountCents,
      informedAmountCents: expenseRow.informedAmountCents,
      informedAmountSource: expenseRow.informedAmountSource,
      divergenceCents: expenseRow.divergenceCents,
      hasFormula: expenseRow.hasFormula,
      originalIssues: expenseRow.issues,
    },
    revised: {
      label: expenseRow.label,
      inputMode,
      percentBasisPoints: hasPercent ? expenseRow.percentBasisPoints : null,
      baseKind: hasPercent ? baseKind : null,
      baseCents: hasPercent ? expenseRow.baseCents : null,
      fixedAmountCents: !hasPercent && hasInformed ? expenseRow.informedAmountCents : null,
      zeroConfirmations: {
        fixedAmountZeroConfirmed: false,
        percentZeroConfirmed: false,
      },
      divergenceConfirmed: false,
      acceptedByUser: false,
      competence,
      scopeRequest: 'legacy_period_history',
      notes: null,
    },
    disposition: expenseRow.hasPendingReview ? 'keep_in_review' : 'confirm_legacy_expense',
    conflictResolution: null,
  }
}

function buildSalesFieldComparisons(
  row: MigrationSalesRowSubmissionInput,
  existing: ExistingLegacyRecordSummary,
): readonly MigrationConflictFieldComparison[] {
  const incomingProduct = (row.revised.productName ?? '').trim() || 'Ausente'
  const incomingCompetence = formatCompetencePeriod(row.revised.competence)
  const existingCompetence = formatCompetencePeriod(existing.competence)
  const incomingQty = formatOptionalQuantityDisplay(row.revised.quantity)
  const existingQty = formatOptionalQuantityDisplay(existing.quantity)
  const incomingCost = formatOptionalMoneyDisplay(row.revised.unitCostCents)
  const existingCost = formatOptionalMoneyDisplay(existing.unitCostCents)
  const incomingPrice = formatOptionalMoneyDisplay(row.revised.unitSalePriceCents)
  const existingPrice = formatOptionalMoneyDisplay(existing.unitSalePriceCents)

  return [
    {
      field: 'productName',
      label: 'Produto',
      incomingDisplay: incomingProduct,
      existingDisplay: existing.productOrLabel,
      comparison:
        normalizeTextToken(incomingProduct) === normalizeTextToken(existing.productOrLabel)
          ? 'equal'
          : 'different',
    },
    {
      field: 'competence',
      label: 'Competência',
      incomingDisplay: incomingCompetence,
      existingDisplay: existingCompetence,
      comparison: areCompetencesEqual(row.revised.competence, existing.competence)
        ? 'equal'
        : 'different',
    },
    {
      field: 'quantity',
      label: 'Quantidade',
      incomingDisplay: incomingQty,
      existingDisplay: existingQty,
      comparison: row.revised.quantity === existing.quantity ? 'equal' : 'different',
    },
    {
      field: 'unitCostCents',
      label: 'Custo unitário',
      incomingDisplay: incomingCost,
      existingDisplay: existingCost,
      comparison: row.revised.unitCostCents === existing.unitCostCents ? 'equal' : 'different',
    },
    {
      field: 'unitSalePriceCents',
      label: 'Preço de venda unitário',
      incomingDisplay: incomingPrice,
      existingDisplay: existingPrice,
      comparison:
        row.revised.unitSalePriceCents === existing.unitSalePriceCents ? 'equal' : 'different',
    },
  ]
}

function buildExpenseFieldComparisons(
  row: MigrationExpenseRowSubmissionInput,
  resolvedAmountCents: MoneyCents | null,
  existing: ExistingLegacyRecordSummary,
): readonly MigrationConflictFieldComparison[] {
  const incomingLabel = row.revised.label.trim() || 'Ausente'
  const incomingCompetence = formatCompetencePeriod(row.revised.competence)
  const existingCompetence = formatCompetencePeriod(existing.competence)
  const incomingAmount = formatOptionalMoneyDisplay(resolvedAmountCents)
  const existingAmount = formatOptionalMoneyDisplay(existing.expenseAmountCents)
  const incomingPercent = formatPtBrPercent(row.revised.percentBasisPoints)
  const existingPercent = formatPtBrPercent(existing.expensePercentBasisPoints)

  return [
    {
      field: 'label',
      label: 'Despesa',
      incomingDisplay: incomingLabel,
      existingDisplay: existing.productOrLabel,
      comparison:
        normalizeTextToken(incomingLabel) === normalizeTextToken(existing.productOrLabel)
          ? 'equal'
          : 'different',
    },
    {
      field: 'competence',
      label: 'Competência',
      incomingDisplay: incomingCompetence,
      existingDisplay: existingCompetence,
      comparison: areCompetencesEqual(row.revised.competence, existing.competence)
        ? 'equal'
        : 'different',
    },
    {
      field: 'resolvedAmountCents',
      label: 'Valor',
      incomingDisplay: incomingAmount,
      existingDisplay: existingAmount,
      comparison: resolvedAmountCents === existing.expenseAmountCents ? 'equal' : 'different',
    },
    {
      field: 'percentBasisPoints',
      label: 'Percentual',
      incomingDisplay: incomingPercent,
      existingDisplay: existingPercent,
      comparison:
        row.revised.percentBasisPoints === existing.expensePercentBasisPoints ? 'equal' : 'different',
    },
  ]
}

function doesSalesRevisionDifferFromExisting(
  row: MigrationSalesRowSubmissionInput,
  existing: ExistingLegacyRecordSummary,
): boolean {
  const incomingProduct = (row.revised.productName ?? '').trim()
  if (normalizeTextToken(incomingProduct) !== normalizeTextToken(existing.productOrLabel)) {
    return true
  }
  if (!areCompetencesEqual(row.revised.competence, existing.competence)) {
    return true
  }
  if (row.revised.quantity !== existing.quantity) {
    return true
  }
  if (row.revised.unitCostCents !== existing.unitCostCents) {
    return true
  }
  if (row.revised.unitSalePriceCents !== existing.unitSalePriceCents) {
    return true
  }
  return false
}

function doesExpenseRevisionDifferFromExisting(
  row: MigrationExpenseRowSubmissionInput,
  resolvedAmountCents: MoneyCents | null,
  existing: ExistingLegacyRecordSummary,
): boolean {
  if (normalizeTextToken(row.revised.label) !== normalizeTextToken(existing.productOrLabel)) {
    return true
  }
  if (!areCompetencesEqual(row.revised.competence, existing.competence)) {
    return true
  }
  if (resolvedAmountCents !== existing.expenseAmountCents) {
    return true
  }
  if (row.revised.percentBasisPoints !== existing.expensePercentBasisPoints) {
    return true
  }
  return false
}

/**
 * Classifica conflito de uma linha de venda contra registros legados já existentes
 * na mesma empresa, distinguindo estritamente:
 * 1. Origem idêntica (`exact_origin_already_confirmed`): mesmo `(companyId, contentSha256,
 *    sheetIndex, rowNumber)` — independente de `fileName` ou `mappingVersion` (CA-27).
 * 2. Similaridade entre arquivos diferentes (`similar_cross_file_record`): `contentSha256`
 *    diferente com produto normalizado + competência (ou valores) equivalentes — exige decisão
 *    por linha e nunca bloqueia nem mescla automaticamente ocorrências legítimas (CA-28).
 * 3. Linhas diferentes dentro do mesmo arquivo (`same contentSha256`, `rowNumber` diferente)
 *    NUNCA são tratadas como conflito, preservando vendas legítimas repetidas.
 */
export function detectSalesRowConflict(
  companyId: string,
  row: MigrationSalesRowSubmissionInput,
  existingRecords: readonly ExistingLegacyRecordSummary[],
): MigrationRowConflictDetail | null {
  const normalizedCompanyId = companyId.trim()
  const originKey = buildCanonicalRowOriginKey({
    companyId: normalizedCompanyId,
    contentSha256: row.provenance.contentSha256,
    sheetIndex: row.provenance.sheetIndex,
    rowNumber: row.provenance.rowNumber,
  })
  const incomingSha = row.provenance.contentSha256.trim().toLowerCase()

  const sameCompanyRecords = existingRecords.filter(
    (rec) => rec.companyId.trim() === normalizedCompanyId,
  )

  const exactMatch = sameCompanyRecords.find((rec) => rec.canonicalOriginKey === originKey)
  if (exactMatch) {
    const revisionDiffersFromExisting = doesSalesRevisionDifferFromExisting(row, exactMatch)
    const allowedActions: readonly MigrationConflictAction[] = revisionDiffersFromExisting
      ? ['keep_existing_history', 'link_existing_pending_decision']
      : ['keep_existing_history']
    return {
      kind: 'exact_origin_already_confirmed',
      resolutionScope: 'per_row',
      allowedActions,
      revisionDiffersFromExisting,
      existingRecord: exactMatch,
      similarRecords: [],
      fieldComparisons: buildSalesFieldComparisons(row, exactMatch),
      message: revisionDiffersFromExisting
        ? `Esta linha já foi importada em ${exactMatch.provenance.importedAt} de "${exactMatch.provenance.fileName}" (origem idêntica), mas os valores revisados diferem do histórico existente; sobrescrita silenciosa é proibida.`
        : `Esta linha já foi importada em ${exactMatch.provenance.importedAt} de "${exactMatch.provenance.fileName}" (origem idêntica). Novo nome de arquivo ou versão de mapeamento não cria nova venda.`,
    }
  }

  const normalizedIncomingProduct = normalizeTextToken(row.revised.productName ?? '')
  if (normalizedIncomingProduct.length === 0) {
    return null
  }

  const similarMatches = sameCompanyRecords.filter((rec) => {
    if (rec.recordKind !== 'legacy_sale') {
      return false
    }
    // Mesmo arquivo em outra linha => venda distinta legítima na mesma planilha.
    if (rec.provenance.contentSha256.trim().toLowerCase() === incomingSha) {
      return false
    }
    if (normalizeTextToken(rec.productOrLabel) !== normalizedIncomingProduct) {
      return false
    }
    if (haveSameCompetenceMonth(row.revised.competence, rec.competence)) {
      return true
    }
    const bothUnknownCompetence =
      row.revised.competence.precision === 'unknown' || rec.competence.precision === 'unknown'
    if (
      bothUnknownCompetence &&
      row.revised.quantity !== null &&
      row.revised.quantity === rec.quantity &&
      row.revised.unitCostCents !== null &&
      row.revised.unitCostCents === rec.unitCostCents &&
      row.revised.unitSalePriceCents !== null &&
      row.revised.unitSalePriceCents === rec.unitSalePriceCents
    ) {
      return true
    }
    return false
  })

  if (similarMatches.length === 0) {
    return null
  }

  const primarySimilar = similarMatches[0]!
  return {
    kind: 'similar_cross_file_record',
    resolutionScope: 'per_row',
    allowedActions: SIMILARITY_ALLOWED_ACTIONS,
    revisionDiffersFromExisting: doesSalesRevisionDifferFromExisting(row, primarySimilar),
    existingRecord: null,
    similarRecords: similarMatches,
    fieldComparisons: buildSalesFieldComparisons(row, primarySimilar),
    message: `Linha semelhante à linha ${primarySimilar.provenance.rowNumber} de "${primarySimilar.provenance.fileName}" (arquivo diferente). Escolha explicitamente se são vendas distintas, se é a mesma venda ou se fica em revisão.`,
  }
}

export function detectExpenseRowConflict(
  companyId: string,
  row: MigrationExpenseRowSubmissionInput,
  resolvedAmountCents: MoneyCents | null,
  existingRecords: readonly ExistingLegacyRecordSummary[],
): MigrationRowConflictDetail | null {
  const normalizedCompanyId = companyId.trim()
  const originKey = buildCanonicalRowOriginKey({
    companyId: normalizedCompanyId,
    contentSha256: row.provenance.contentSha256,
    sheetIndex: row.provenance.sheetIndex,
    rowNumber: row.provenance.rowNumber,
  })
  const incomingSha = row.provenance.contentSha256.trim().toLowerCase()

  const sameCompanyRecords = existingRecords.filter(
    (rec) => rec.companyId.trim() === normalizedCompanyId,
  )

  const exactMatch = sameCompanyRecords.find((rec) => rec.canonicalOriginKey === originKey)
  if (exactMatch) {
    const revisionDiffersFromExisting = doesExpenseRevisionDifferFromExisting(
      row,
      resolvedAmountCents,
      exactMatch,
    )
    const allowedActions: readonly MigrationConflictAction[] = revisionDiffersFromExisting
      ? ['keep_existing_history', 'link_existing_pending_decision']
      : ['keep_existing_history']
    return {
      kind: 'exact_origin_already_confirmed',
      resolutionScope: 'per_row',
      allowedActions,
      revisionDiffersFromExisting,
      existingRecord: exactMatch,
      similarRecords: [],
      fieldComparisons: buildExpenseFieldComparisons(row, resolvedAmountCents, exactMatch),
      message: revisionDiffersFromExisting
        ? `Esta despesa já foi importada em ${exactMatch.provenance.importedAt} de "${exactMatch.provenance.fileName}" (origem idêntica), mas os valores revisados diferem do histórico existente.`
        : `Esta despesa já foi importada em ${exactMatch.provenance.importedAt} de "${exactMatch.provenance.fileName}" (origem idêntica).`,
    }
  }

  const normalizedIncomingLabel = normalizeTextToken(row.revised.label)
  if (normalizedIncomingLabel.length === 0) {
    return null
  }

  const similarMatches = sameCompanyRecords.filter((rec) => {
    if (rec.recordKind !== 'legacy_expense') {
      return false
    }
    if (rec.provenance.contentSha256.trim().toLowerCase() === incomingSha) {
      return false
    }
    if (normalizeTextToken(rec.productOrLabel) !== normalizedIncomingLabel) {
      return false
    }
    return haveSameCompetenceMonth(row.revised.competence, rec.competence)
  })

  if (similarMatches.length === 0) {
    return null
  }

  const primarySimilar = similarMatches[0]!
  return {
    kind: 'similar_cross_file_record',
    resolutionScope: 'per_row',
    allowedActions: SIMILARITY_ALLOWED_ACTIONS,
    revisionDiffersFromExisting: doesExpenseRevisionDifferFromExisting(
      row,
      resolvedAmountCents,
      primarySimilar,
    ),
    existingRecord: null,
    similarRecords: similarMatches,
    fieldComparisons: buildExpenseFieldComparisons(row, resolvedAmountCents, primarySimilar),
    message: `Despesa semelhante à linha ${primarySimilar.provenance.rowNumber} de "${primarySimilar.provenance.fileName}" (arquivo diferente). Escolha explicitamente como tratar esta ocorrência.`,
  }
}

export interface ValidateRowOptions {
  readonly companyId: string
  readonly existingRecords?: readonly ExistingLegacyRecordSummary[]
  readonly serverBusinessDate?: string | null
  readonly limits?: MigrationLimits
}

function validateCompetenceField(
  rowId: string,
  rowKind: 'sales' | 'expense',
  competence: LegacyBusinessDate,
  requireKnownPeriod: boolean,
  serverBusinessDate: string | null | undefined,
  errors: MigrationFieldValidationError[],
): LegacyBusinessDate | null {
  let validated: LegacyBusinessDate
  try {
    validated = parseLegacyBusinessDate({
      precision: competence.precision,
      businessDate: competence.businessDate,
      competenceYear: competence.competenceYear,
      competenceMonth: competence.competenceMonth,
    })
  } catch (err) {
    errors.push({
      rowId,
      rowKind,
      field: 'competence',
      code: 'invalid_competence_date',
      severity: 'error',
      message:
        err instanceof Error
          ? err.message
          : 'Competência inválida: use apenas mês/ano (sem dia fictício) ou data ISO real.',
    })
    return null
  }

  if (
    validated.precision === 'exact_date' &&
    serverBusinessDate &&
    ISO_DATE_REGEX.test(serverBusinessDate) &&
    validated.businessDate > serverBusinessDate
  ) {
    errors.push({
      rowId,
      rowKind,
      field: 'competence',
      code: 'future_business_date_not_allowed',
      severity: 'error',
      message: `Data de negócio (${validated.businessDate}) não pode ser posterior à data atual da empresa (${serverBusinessDate}).`,
    })
    return null
  }

  if (requireKnownPeriod && validated.precision === 'unknown') {
    errors.push({
      rowId,
      rowKind,
      field: 'competence',
      code: 'missing_competence_period',
      severity: 'error',
      message:
        'Competência ausente. Informe mês e ano válidos ou mantenha a linha em revisão/ignorada.',
    })
  }

  return validated
}

function validateNonNegativeMoneyField(
  value: MoneyCents | null,
  maxCents: number,
):
  | { readonly ok: true; readonly cents: MoneyCents | null }
  | { readonly ok: false; readonly outOfRange: boolean } {
  if (value === null) {
    return { ok: true, cents: null }
  }
  try {
    const parsed = parseMoneyCents(value, { allowNegative: false })
    if (parsed > maxCents) {
      return { ok: false, outOfRange: true }
    }
    return { ok: true, cents: parsed }
  } catch {
    return { ok: false, outOfRange: false }
  }
}

function wasSalesRowRevised(row: MigrationSalesRowSubmissionInput): boolean {
  const originalProduct = (row.original.normalizedProductName ?? '').trim()
  const revisedProduct = (row.revised.productName ?? '').trim()
  return (
    originalProduct !== revisedProduct ||
    row.original.quantity !== row.revised.quantity ||
    row.original.unitCostCents !== row.revised.unitCostCents ||
    row.original.unitSalePriceCents !== row.revised.unitSalePriceCents ||
    !areCompetencesEqual(row.original.suggestedCompetence, row.revised.competence)
  )
}

function wasExpenseRowRevised(row: MigrationExpenseRowSubmissionInput): boolean {
  return (
    row.original.label.trim() !== row.revised.label.trim() ||
    row.original.percentBasisPoints !== row.revised.percentBasisPoints ||
    row.original.baseCents !== row.revised.baseCents ||
    (row.revised.fixedAmountCents !== null &&
      row.revised.fixedAmountCents !== row.original.informedAmountCents)
  )
}

/**
 * Valida uma linha de venda revisada para MIG-02 (CA-25, CA-26, CA-27, CA-28, CA-29):
 * - Preserva origem e campos originais.
 * - Exige confirmação isolada por linha/campo para custo ou preço zero.
 * - Nunca preenche quantidade ausente como 0 ou 1 nem converte custo ausente em 0.
 * - Recalcula subtotais em centavos exatos (`BigInt`) e compara com valores em cache.
 * - Valida competência sem inventar dia em `month_only`.
 * - Tipifica operações pendentes de D-11/D-18 sem eleger política financeira.
 */
export function validateReviewedSalesRow(
  row: MigrationSalesRowSubmissionInput,
  options: ValidateRowOptions,
): ReviewedSalesRowResult {
  const limits = options.limits ?? DEFAULT_MIGRATION_LIMITS
  const existingRecords = options.existingRecords ?? []
  const errors: MigrationFieldValidationError[] = []

  let canonicalOriginKey = ''
  try {
    canonicalOriginKey = buildCanonicalRowOriginKey({
      companyId: options.companyId,
      contentSha256: row.provenance.contentSha256,
      sheetIndex: row.provenance.sheetIndex,
      rowNumber: row.provenance.rowNumber,
    })
  } catch (err) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'row',
      code: 'invalid_origin_identity',
      severity: 'error',
      message: err instanceof Error ? err.message : 'Identidade de origem inválida.',
    })
  }

  try {
    toMigrationAuditProvenance(row.provenance, {
      importedByUserId: null,
      importedAt: row.provenance.preparedAt,
    })
  } catch (err) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'row',
      code: 'invalid_provenance',
      severity: 'error',
      message: err instanceof Error ? err.message : 'Proveniência da linha inválida.',
    })
  }

  const wasRevisedByUser = wasSalesRowRevised(row)
  const conflict =
    canonicalOriginKey.length > 0
      ? detectSalesRowConflict(options.companyId, row, existingRecords)
      : null

  // Validação estrutural de quantidade/valores mesmo fora de confirmação (evita rascunho corrompido).
  const qty = row.revised.quantity
  if (qty !== null) {
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 0) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'quantity',
        code: 'invalid_quantity',
        severity: 'error',
        message: 'Quantidade deve ser um número inteiro não negativo.',
      })
    } else if (qty > limits.maxQuantityPerRow) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'quantity',
        code: 'quantity_out_of_range',
        severity: 'error',
        message: `Quantidade deve ser inteira entre 0 e ${limits.maxQuantityPerRow.toLocaleString('pt-BR')}.`,
      })
    }
  }

  const costCheck = validateNonNegativeMoneyField(row.revised.unitCostCents, limits.maxUnitAmountCents)
  if (!costCheck.ok) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'unitCostCents',
      code: costCheck.outOfRange ? 'value_out_of_range' : 'invalid_unit_cost',
      severity: 'error',
      message: costCheck.outOfRange
        ? 'Custo unitário excede a faixa monetária segura do contrato.'
        : 'Custo unitário deve ser inteiro não negativo em centavos ou ausente (null).',
    })
  }

  const priceCheck = validateNonNegativeMoneyField(
    row.revised.unitSalePriceCents,
    limits.maxUnitAmountCents,
  )
  if (!priceCheck.ok) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'unitSalePriceCents',
      code: priceCheck.outOfRange ? 'value_out_of_range' : 'invalid_unit_sale_price',
      severity: 'error',
      message: priceCheck.outOfRange
        ? 'Preço de venda unitário excede a faixa monetária segura do contrato.'
        : 'Preço de venda unitário deve ser inteiro não negativo em centavos ou ausente (null).',
    })
  }

  // Cálculo de subtotais em centavos exatos (BigInt).
  let calculatedTotalCostCents: MoneyCents | null = null
  let calculatedTotalRevenueCents: MoneyCents | null = null
  const qtyValidForCalc = qty !== null && Number.isInteger(qty) && qty >= 0 && qty <= limits.maxQuantityPerRow

  if (qtyValidForCalc && costCheck.ok && costCheck.cents !== null) {
    const prod = safeMultiplyNonNegativeCents(costCheck.cents, qty)
    if (prod === null) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'subtotals',
        code: 'subtotal_overflow',
        severity: 'error',
        message: 'Subtotal calculado de custo excede a faixa inteira segura.',
      })
    } else {
      calculatedTotalCostCents = prod
    }
  }

  if (qtyValidForCalc && priceCheck.ok && priceCheck.cents !== null) {
    const prod = safeMultiplyNonNegativeCents(priceCheck.cents, qty)
    if (prod === null) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'subtotals',
        code: 'subtotal_overflow',
        severity: 'error',
        message: 'Subtotal calculado de receita excede a faixa inteira segura.',
      })
    } else {
      calculatedTotalRevenueCents = prod
    }
  }

  const totalCostDivergenceCents =
    calculatedTotalCostCents !== null && row.original.informedTotalCostCents !== null
      ? safeSubtractCents(row.original.informedTotalCostCents, calculatedTotalCostCents)
      : null
  const totalRevenueDivergenceCents =
    calculatedTotalRevenueCents !== null && row.original.informedTotalRevenueCents !== null
      ? safeSubtractCents(row.original.informedTotalRevenueCents, calculatedTotalRevenueCents)
      : null

  const hasConfirmedZeroCost =
    costCheck.ok && costCheck.cents === 0 && row.revised.zeroConfirmations.unitCostZeroConfirmed
  const hasConfirmedZeroSalePrice =
    priceCheck.ok &&
    priceCheck.cents === 0 &&
    row.revised.zeroConfirmations.unitSalePriceZeroConfirmed

  // Competência estrutural sempre validada; exigência de período conhecido só para confirmação de venda.
  const isAttemptingLegacySaleConfirm =
    row.selected && row.disposition === 'confirm_legacy_sale'
  const isResolvingAsDiscardOrLater =
    conflict?.kind === 'similar_cross_file_record' &&
    (row.conflictResolution?.action === 'discard_as_same_record' ||
      row.conflictResolution?.action === 'keep_in_review_decide_later')
  const isKeptExistingSameOrigin =
    conflict?.kind === 'exact_origin_already_confirmed' &&
    !conflict.revisionDiffersFromExisting &&
    (!row.conflictResolution || row.conflictResolution.action === 'keep_existing_history')

  validateCompetenceField(
    row.rowId,
    'sales',
    row.revised.competence,
    isAttemptingLegacySaleConfirm && !isResolvingAsDiscardOrLater && !isKeptExistingSameOrigin,
    options.serverBusinessDate,
    errors,
  )

  const baseNoOperationalEffects: MigrationRowEffectDeclaration = {
    affectsLegacyHistory: false,
    createsCashEntry: false,
    createsStockItem: false,
    createsOperationalSale: false,
    createsWarranty: false,
    turnoverEligible: false,
  }

  // Guarda explícita para "operação em andamento" (pendente D-11/D-18).
  if (row.disposition === 'ongoing_operation_link_pending_decision') {
    if (
      row.ongoingAcquisitionRef &&
      row.ongoingAcquisitionRef.acquisitionId.trim().length === 0
    ) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'ongoingAcquisitionRef',
        code: 'invalid_provenance',
        severity: 'error',
        message: 'Referência de aquisição em andamento exige acquisitionId não vazio.',
      })
    }
    if (
      row.ongoingAcquisitionRef?.expectedVersion !== undefined &&
      row.ongoingAcquisitionRef.expectedVersion !== null &&
      (!Number.isInteger(row.ongoingAcquisitionRef.expectedVersion) ||
        row.ongoingAcquisitionRef.expectedVersion < 1)
    ) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'ongoingAcquisitionRef',
        code: 'invalid_provenance',
        severity: 'error',
        message: 'Versão esperada da aquisição em andamento deve ser inteiro >= 1.',
      })
    }
    if (row.selected) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'disposition',
        code: 'pending_decision_scope',
        severity: 'error',
        pendingDecisionId: 'D-11_D-18',
        scopeGuardReason: 'ongoing_operation_acquisition_link_pending_d11_d18',
        message:
          'Vínculo de "operação em andamento" com aquisição operacional depende das decisões pendentes D-11/D-18. Mantenha a linha em revisão ou fora da seleção.',
      })
    }
  }

  // Linha fora da seleção
  if (!row.selected) {
    return {
      rowId: row.rowId,
      canonicalOriginKey,
      selected: false,
      disposition: row.disposition,
      reviewState: errors.length > 0 ? 'validation_error' : 'excluded_from_selection',
      wasRevisedByUser,
      calculatedTotalCostCents,
      calculatedTotalRevenueCents,
      totalCostDivergenceCents,
      totalRevenueDivergenceCents,
      hasConfirmedZeroCost,
      hasConfirmedZeroSalePrice,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

  // Tratamento de conflitos (origem idêntica vs similaridade entre arquivos)
  if (conflict?.kind === 'exact_origin_already_confirmed') {
    const action = row.conflictResolution?.action
    if (action === 'link_existing_pending_decision') {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'conflictResolution',
        code: 'pending_decision_scope',
        severity: 'error',
        pendingDecisionId: 'D-11_D-18',
        scopeGuardReason: 'existing_record_link_or_merge_pending_d11_d18',
        message:
          'Revisão ou vínculo sobre registro legado já confirmado aguarda fechamento das decisões D-11/D-18.',
      })
    } else if (action && action !== 'keep_existing_history') {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'conflictResolution',
        code: 'invalid_conflict_action',
        severity: 'error',
        message:
          'Origem idêntica já confirmada não pode ser importada como nova venda; mantenha o histórico existente.',
      })
    } else if (conflict.revisionDiffersFromExisting && action !== 'keep_existing_history') {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'conflictResolution',
        code: 'same_origin_revision_pending_decision',
        severity: 'error',
        pendingDecisionId: 'D-11_D-18',
        scopeGuardReason: 'same_origin_revision_policy_pending_d11_d18',
        message:
          'Os valores revisados diferem do histórico já confirmado para a mesma origem. Escolha manter o histórico existente; alteração pós-confirmação depende de D-11/D-18.',
      })
    }

    return {
      rowId: row.rowId,
      canonicalOriginKey,
      selected: true,
      disposition: row.disposition,
      reviewState:
        errors.some((e) => e.code === 'pending_decision_scope' || e.code === 'same_origin_revision_pending_decision')
          ? 'pending_decision_blocked'
          : errors.length > 0
            ? 'conflict_unresolved'
            : 'already_existing_same_origin',
      wasRevisedByUser,
      calculatedTotalCostCents,
      calculatedTotalRevenueCents,
      totalCostDivergenceCents,
      totalRevenueDivergenceCents,
      hasConfirmedZeroCost,
      hasConfirmedZeroSalePrice,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

  if (conflict?.kind === 'similar_cross_file_record' && row.disposition === 'confirm_legacy_sale') {
    const action = row.conflictResolution?.action
    if (!action) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'conflictResolution',
        code: 'similarity_conflict_unresolved',
        severity: 'error',
        message:
          'Linha semelhante encontrada em outro arquivo. Decida explicitamente se são vendas distintas, se é a mesma venda ou se fica em revisão.',
      })
    } else if (action === 'link_existing_pending_decision') {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'conflictResolution',
        code: 'pending_decision_scope',
        severity: 'error',
        pendingDecisionId: 'D-11_D-18',
        scopeGuardReason: 'existing_record_link_or_merge_pending_d11_d18',
        message:
          'Vínculo ou mesclagem com registro existente aguarda definição nas decisões D-11/D-18.',
      })
    } else if (action === 'keep_existing_history') {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'conflictResolution',
        code: 'invalid_conflict_action',
        severity: 'error',
        message:
          'Ação "keep_existing_history" é exclusiva de origem idêntica; para similaridade escolha venda distinta, descartar ou decidir depois.',
      })
    } else if (action === 'discard_as_same_record') {
      return {
        rowId: row.rowId,
        canonicalOriginKey,
        selected: true,
        disposition: 'ignore',
        reviewState: errors.length > 0 ? 'validation_error' : 'ignored',
        wasRevisedByUser,
        calculatedTotalCostCents,
        calculatedTotalRevenueCents,
        totalCostDivergenceCents,
        totalRevenueDivergenceCents,
        hasConfirmedZeroCost,
        hasConfirmedZeroSalePrice,
        conflict,
        fieldErrors: errors,
        effects: baseNoOperationalEffects,
      }
    } else if (action === 'keep_in_review_decide_later') {
      return {
        rowId: row.rowId,
        canonicalOriginKey,
        selected: true,
        disposition: 'keep_in_review',
        reviewState: errors.length > 0 ? 'validation_error' : 'pending_review',
        wasRevisedByUser,
        calculatedTotalCostCents,
        calculatedTotalRevenueCents,
        totalCostDivergenceCents,
        totalRevenueDivergenceCents,
        hasConfirmedZeroCost,
        hasConfirmedZeroSalePrice,
        conflict,
        fieldErrors: errors,
        effects: baseNoOperationalEffects,
      }
    }
  }

  if (row.disposition === 'ignore') {
    return {
      rowId: row.rowId,
      canonicalOriginKey,
      selected: true,
      disposition: 'ignore',
      reviewState: errors.length > 0 ? 'validation_error' : 'ignored',
      wasRevisedByUser,
      calculatedTotalCostCents,
      calculatedTotalRevenueCents,
      totalCostDivergenceCents,
      totalRevenueDivergenceCents,
      hasConfirmedZeroCost,
      hasConfirmedZeroSalePrice,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

  if (row.disposition === 'keep_in_review') {
    return {
      rowId: row.rowId,
      canonicalOriginKey,
      selected: true,
      disposition: 'keep_in_review',
      reviewState: errors.length > 0 ? 'validation_error' : 'pending_review',
      wasRevisedByUser,
      calculatedTotalCostCents,
      calculatedTotalRevenueCents,
      totalCostDivergenceCents,
      totalRevenueDivergenceCents,
      hasConfirmedZeroCost,
      hasConfirmedZeroSalePrice,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

  if (row.disposition === 'ongoing_operation_link_pending_decision') {
    return {
      rowId: row.rowId,
      canonicalOriginKey,
      selected: true,
      disposition: row.disposition,
      reviewState: 'pending_decision_blocked',
      wasRevisedByUser,
      calculatedTotalCostCents,
      calculatedTotalRevenueCents,
      totalCostDivergenceCents,
      totalRevenueDivergenceCents,
      hasConfirmedZeroCost,
      hasConfirmedZeroSalePrice,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

  // Regras obrigatórias para confirmar como venda histórica legada (`confirm_legacy_sale`)
  const productTrimmed = (row.revised.productName ?? '').trim()
  if (productTrimmed.length === 0) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'productName',
      code: 'missing_product_name',
      severity: 'error',
      message: 'Informe o nome do produto antes de confirmar a venda histórica.',
    })
  } else if (isNumericOnlyText(productTrimmed) && !row.revised.numericProductNameConfirmed) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'productName',
      code: 'numeric_product_name_requires_confirmation',
      severity: 'error',
      message:
        'Nome do produto contém apenas dígitos (valor original preservado). Edite a descrição ou confirme explicitamente o nome numérico.',
    })
  }

  if (qty === null) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'quantity',
      code: 'missing_quantity_blocks_confirmation',
      severity: 'error',
      message:
        'Quantidade ausente não pode ser presumida como 0 ou 1. Preencha a quantidade ou mantenha a linha em revisão.',
    })
  } else if (qty === 0) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'quantity',
      code: 'zero_quantity_blocks_legacy_sale',
      severity: 'error',
      message:
        'Quantidade zero não pode ser confirmada como venda histórica. Corrija a quantidade, mantenha em revisão ou ignore a linha.',
    })
  }

  if (costCheck.ok) {
    if (costCheck.cents === null) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'unitCostCents',
        code: 'missing_unit_cost_blocks_confirmation',
        severity: 'error',
        message:
          'Custo unitário ausente (diferente de zero). Preencha o custo ou mantenha a linha em revisão.',
      })
    } else if (costCheck.cents === 0 && !row.revised.zeroConfirmations.unitCostZeroConfirmed) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'unitCostCents',
        code: 'explicit_zero_cost_requires_confirmation',
        severity: 'error',
        message:
          'Custo R$ 0,00 exige confirmação explícita nesta linha (zero informado é diferente de valor ausente).',
      })
    }
  }

  if (priceCheck.ok) {
    if (priceCheck.cents === null) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'unitSalePriceCents',
        code: 'missing_unit_sale_price_blocks_confirmation',
        severity: 'error',
        message:
          'Preço de venda unitário ausente. Preencha o valor ou mantenha a linha em revisão.',
      })
    } else if (priceCheck.cents === 0 && !row.revised.zeroConfirmations.unitSalePriceZeroConfirmed) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'unitSalePriceCents',
        code: 'explicit_zero_sale_price_requires_confirmation',
        severity: 'error',
        message:
          'Preço de venda R$ 0,00 exige confirmação explícita nesta linha (zero informado é diferente de valor ausente).',
      })
    }
  }

  const hasSubtotalDivergence =
    (totalCostDivergenceCents !== null && totalCostDivergenceCents !== 0) ||
    (totalRevenueDivergenceCents !== null && totalRevenueDivergenceCents !== 0)

  if (hasSubtotalDivergence && !row.revised.subtotalDivergenceConfirmed) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'subtotals',
      code: 'subtotal_divergence_requires_confirmation',
      severity: 'error',
      message:
        'Subtotal recalculado diverge do valor informado/em cache na planilha. Confirme explicitamente a divergência antes de efetivar.',
    })
  }

  let reviewState: MigrationRowReviewState
  if (errors.some((e) => e.code === 'pending_decision_scope')) {
    reviewState = 'pending_decision_blocked'
  } else if (errors.some((e) => e.code === 'similarity_conflict_unresolved' || e.code === 'invalid_conflict_action')) {
    reviewState = 'conflict_unresolved'
  } else if (
    errors.length > 0 &&
    errors.every(
      (e) =>
        e.code === 'explicit_zero_cost_requires_confirmation' ||
        e.code === 'explicit_zero_sale_price_requires_confirmation',
    )
  ) {
    reviewState = 'zero_confirmation_required'
  } else if (errors.length > 0) {
    reviewState = 'validation_error'
  } else {
    reviewState = wasRevisedByUser ? 'revised_ready' : 'ready_to_confirm'
  }

  const willConfirm = errors.length === 0
  return {
    rowId: row.rowId,
    canonicalOriginKey,
    selected: true,
    disposition: 'confirm_legacy_sale',
    reviewState,
    wasRevisedByUser,
    calculatedTotalCostCents,
    calculatedTotalRevenueCents,
    totalCostDivergenceCents,
    totalRevenueDivergenceCents,
    hasConfirmedZeroCost,
    hasConfirmedZeroSalePrice,
    conflict,
    fieldErrors: errors,
    effects: {
      affectsLegacyHistory: willConfirm,
      createsCashEntry: false,
      createsStockItem: false,
      createsOperationalSale: false,
      createsWarranty: false,
      // Venda legada sem data de entrada/saída exata nunca entra em giro (CA-29).
      turnoverEligible: false,
    },
  }
}

/**
 * Valida uma linha de despesa revisada para MIG-02 (CA-30 + D-11/D-18):
 * - Rejeita linhas de controle / relatório final como despesa.
 * - Garante 1 único registro por despesa mesmo quando % e R$ constam na planilha.
 * - Exige aceite explícito por despesa e confirmação de divergência/zero.
 * - Não cria desembolso de caixa (`cashImpactStatus = 'not_paid_not_cash'`).
 * - Bloqueia com `pending_decision_scope` escopos operacionais pendentes de D-11/D-18.
 */
export function validateReviewedExpenseRow(
  row: MigrationExpenseRowSubmissionInput,
  options: ValidateRowOptions,
): ReviewedExpenseRowResult {
  const limits = options.limits ?? DEFAULT_MIGRATION_LIMITS
  const existingRecords = options.existingRecords ?? []
  const errors: MigrationFieldValidationError[] = []

  let canonicalOriginKey = ''
  try {
    canonicalOriginKey = buildCanonicalRowOriginKey({
      companyId: options.companyId,
      contentSha256: row.provenance.contentSha256,
      sheetIndex: row.provenance.sheetIndex,
      rowNumber: row.provenance.rowNumber,
    })
  } catch (err) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'row',
      code: 'invalid_origin_identity',
      severity: 'error',
      message: err instanceof Error ? err.message : 'Identidade de origem da despesa inválida.',
    })
  }

  try {
    toMigrationAuditProvenance(row.provenance, {
      importedByUserId: null,
      importedAt: row.provenance.preparedAt,
    })
  } catch (err) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'row',
      code: 'invalid_provenance',
      severity: 'error',
      message: err instanceof Error ? err.message : 'Proveniência da despesa inválida.',
    })
  }

  if (FORBIDDEN_EXPENSE_SOURCE_KINDS.has(row.original.sourceRowKind)) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'row',
      code: 'control_row_forbidden_as_expense',
      severity: 'error',
      message:
        'Linhas de TOTAL, subtotal ou RELATÓRIO FINAL servem apenas para conferência e nunca podem ser confirmadas como despesa (CA-30).',
    })
  }

  // Cálculo e resolução do valor único da despesa
  let calculatedAmountCents: MoneyCents | null = null
  let roundingAdjusted = false

  const baseCheck = validateNonNegativeMoneyField(row.revised.baseCents, Number.MAX_SAFE_INTEGER)
  if (!baseCheck.ok) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'baseCents',
      code: 'invalid_expense_base',
      severity: 'error',
      message: 'Base de cálculo da despesa deve ser inteiro não negativo em centavos.',
    })
  }

  const fixedCheck = validateNonNegativeMoneyField(
    row.revised.fixedAmountCents,
    limits.maxUnitAmountCents,
  )
  if (!fixedCheck.ok) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'fixedAmountCents',
      code: fixedCheck.outOfRange ? 'value_out_of_range' : 'invalid_expense_amount',
      severity: 'error',
      message: fixedCheck.outOfRange
        ? 'Valor fixo da despesa excede a faixa monetária segura.'
        : 'Valor fixo da despesa deve ser inteiro não negativo em centavos.',
    })
  }

  const bps = row.revised.percentBasisPoints
  let percentValid = true
  if (bps !== null) {
    if (typeof bps !== 'number' || !Number.isInteger(bps) || bps < 0 || bps > MAX_PERCENT_BPS) {
      percentValid = false
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'percentBasisPoints',
        code: 'invalid_expense_percent',
        severity: 'error',
        message: 'Percentual da despesa deve ser inteiro não negativo em basis points (0 a 100.000,00%).',
      })
    }
  }

  if (percentValid && bps !== null && baseCheck.ok && baseCheck.cents !== null) {
    const calc = calculatePercentOfCents(baseCheck.cents, bps)
    if (calc.overflow || calc.amountCents === null) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'percentBasisPoints',
        code: 'expense_calculation_overflow',
        severity: 'error',
        message: 'Cálculo percentual da despesa excedeu a faixa monetária segura.',
      })
    } else {
      calculatedAmountCents = calc.amountCents
      roundingAdjusted = calc.roundingAdjusted
    }
  }

  const resolvedAmountCents: MoneyCents | null =
    row.revised.inputMode === 'percentage_of_base'
      ? calculatedAmountCents
      : fixedCheck.ok
        ? fixedCheck.cents
        : null

  const comparisonTargetCents =
    row.revised.inputMode === 'percentage_with_confirmed_override'
      ? calculatedAmountCents
      : row.original.informedAmountCents

  const divergenceCents =
    resolvedAmountCents !== null && comparisonTargetCents !== null
      ? safeSubtractCents(resolvedAmountCents, comparisonTargetCents)
      : null

  const wasRevisedByUser = wasExpenseRowRevised(row)
  const conflict =
    canonicalOriginKey.length > 0
      ? detectExpenseRowConflict(options.companyId, row, resolvedAmountCents, existingRecords)
      : null

  const isAttemptingConfirm = row.selected && row.disposition === 'confirm_legacy_expense'
  const isResolvingAsDiscardOrLater =
    conflict?.kind === 'similar_cross_file_record' &&
    (row.conflictResolution?.action === 'discard_as_same_record' ||
      row.conflictResolution?.action === 'keep_in_review_decide_later')
  const isKeptExistingSameOrigin =
    conflict?.kind === 'exact_origin_already_confirmed' &&
    !conflict.revisionDiffersFromExisting &&
    (!row.conflictResolution || row.conflictResolution.action === 'keep_existing_history')

  validateCompetenceField(
    row.rowId,
    'expense',
    row.revised.competence,
    isAttemptingConfirm && !isResolvingAsDiscardOrLater && !isKeptExistingSameOrigin,
    options.serverBusinessDate,
    errors,
  )

  const baseNoOperationalEffects: MigrationRowEffectDeclaration = {
    affectsLegacyHistory: false,
    createsCashEntry: false,
    createsStockItem: false,
    createsOperationalSale: false,
    createsWarranty: false,
    turnoverEligible: false,
  }

  if (!row.selected) {
    return {
      rowId: row.rowId,
      canonicalOriginKey,
      selected: false,
      disposition: row.disposition,
      reviewState: errors.length > 0 ? 'validation_error' : 'excluded_from_selection',
      wasRevisedByUser,
      singleRecordGuarantee: true,
      cashImpactStatus: 'not_paid_not_cash',
      calculatedAmountCents,
      resolvedAmountCents,
      divergenceCents,
      roundingAdjusted,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

  // Conflito de origem idêntica
  if (conflict?.kind === 'exact_origin_already_confirmed') {
    const action = row.conflictResolution?.action
    if (action === 'link_existing_pending_decision') {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'conflictResolution',
        code: 'pending_decision_scope',
        severity: 'error',
        pendingDecisionId: 'D-11_D-18',
        scopeGuardReason: 'existing_record_link_or_merge_pending_d11_d18',
        message:
          'Revisão ou vínculo sobre despesa legada já confirmada aguarda fechamento das decisões D-11/D-18.',
      })
    } else if (action && action !== 'keep_existing_history') {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'conflictResolution',
        code: 'invalid_conflict_action',
        severity: 'error',
        message:
          'Origem idêntica já confirmada não pode gerar nova despesa; mantenha o histórico existente.',
      })
    } else if (conflict.revisionDiffersFromExisting && action !== 'keep_existing_history') {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'conflictResolution',
        code: 'same_origin_revision_pending_decision',
        severity: 'error',
        pendingDecisionId: 'D-11_D-18',
        scopeGuardReason: 'same_origin_revision_policy_pending_d11_d18',
        message:
          'Os valores revisados da despesa diferem do histórico já confirmado para a mesma origem.',
      })
    }

    return {
      rowId: row.rowId,
      canonicalOriginKey,
      selected: true,
      disposition: row.disposition,
      reviewState:
        errors.some((e) => e.code === 'pending_decision_scope' || e.code === 'same_origin_revision_pending_decision')
          ? 'pending_decision_blocked'
          : errors.length > 0
            ? 'conflict_unresolved'
            : 'already_existing_same_origin',
      wasRevisedByUser,
      singleRecordGuarantee: true,
      cashImpactStatus: 'not_paid_not_cash',
      calculatedAmountCents,
      resolvedAmountCents,
      divergenceCents,
      roundingAdjusted,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

  // Conflito de similaridade entre arquivos diferentes
  if (conflict?.kind === 'similar_cross_file_record' && row.disposition === 'confirm_legacy_expense') {
    const action = row.conflictResolution?.action
    if (!action) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'conflictResolution',
        code: 'similarity_conflict_unresolved',
        severity: 'error',
        message:
          'Despesa semelhante encontrada em outro arquivo. Decida explicitamente se é ocorrência distinta, se descarta ou se mantém em revisão.',
      })
    } else if (action === 'link_existing_pending_decision') {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'conflictResolution',
        code: 'pending_decision_scope',
        severity: 'error',
        pendingDecisionId: 'D-11_D-18',
        scopeGuardReason: 'existing_record_link_or_merge_pending_d11_d18',
        message:
          'Vínculo ou mesclagem de despesa com registro existente aguarda definição nas decisões D-11/D-18.',
      })
    } else if (action === 'keep_existing_history') {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'conflictResolution',
        code: 'invalid_conflict_action',
        severity: 'error',
        message: 'Ação "keep_existing_history" aplica-se apenas a origem idêntica.',
      })
    } else if (action === 'discard_as_same_record') {
      return {
        rowId: row.rowId,
        canonicalOriginKey,
        selected: true,
        disposition: 'ignore',
        reviewState: errors.length > 0 ? 'validation_error' : 'ignored',
        wasRevisedByUser,
        singleRecordGuarantee: true,
        cashImpactStatus: 'not_paid_not_cash',
        calculatedAmountCents,
        resolvedAmountCents,
        divergenceCents,
        roundingAdjusted,
        conflict,
        fieldErrors: errors,
        effects: baseNoOperationalEffects,
      }
    } else if (action === 'keep_in_review_decide_later') {
      return {
        rowId: row.rowId,
        canonicalOriginKey,
        selected: true,
        disposition: 'keep_in_review',
        reviewState: errors.length > 0 ? 'validation_error' : 'pending_review',
        wasRevisedByUser,
        singleRecordGuarantee: true,
        cashImpactStatus: 'not_paid_not_cash',
        calculatedAmountCents,
        resolvedAmountCents,
        divergenceCents,
        roundingAdjusted,
        conflict,
        fieldErrors: errors,
        effects: baseNoOperationalEffects,
      }
    }
  }

  if (row.disposition === 'ignore') {
    return {
      rowId: row.rowId,
      canonicalOriginKey,
      selected: true,
      disposition: 'ignore',
      reviewState: errors.length > 0 ? 'validation_error' : 'ignored',
      wasRevisedByUser,
      singleRecordGuarantee: true,
      cashImpactStatus: 'not_paid_not_cash',
      calculatedAmountCents,
      resolvedAmountCents,
      divergenceCents,
      roundingAdjusted,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

  if (row.disposition === 'keep_in_review') {
    return {
      rowId: row.rowId,
      canonicalOriginKey,
      selected: true,
      disposition: 'keep_in_review',
      reviewState: errors.length > 0 ? 'validation_error' : 'pending_review',
      wasRevisedByUser,
      singleRecordGuarantee: true,
      cashImpactStatus: 'not_paid_not_cash',
      calculatedAmountCents,
      resolvedAmountCents,
      divergenceCents,
      roundingAdjusted,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

  // Guarda de escopo pendente D-11/D-18 para despesas operacionais / consolidação
  if (row.revised.scopeRequest !== 'legacy_period_history') {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'scope',
      code: 'pending_decision_scope',
      severity: 'error',
      pendingDecisionId: 'D-11_D-18',
      scopeGuardReason: 'expense_operational_scope_pending_d11_d18',
      message:
        'Vincular despesa legada a negociação operacional ou abater no lucro operacional consolidado depende das decisões pendentes D-11/D-18.',
    })
  }

  if (row.revised.label.trim().length === 0) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'label',
      code: 'missing_expense_label',
      severity: 'error',
      message: 'Informe a descrição da despesa antes de confirmar.',
    })
  }

  // Regra CA-30: 1 único registro — proibir envio ambíguo de % e R$ sem modo explícito
  if (row.revised.inputMode === 'fixed_amount') {
    if (row.revised.percentBasisPoints !== null) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'inputMode',
        code: 'expense_mode_conflict_requires_single_choice',
        severity: 'error',
        message:
          'Despesa gera apenas 1 registro (CA-30). Escolha somente valor fixo, somente percentual sobre base, ou override explícito do valor em R$.',
      })
    }
    if (fixedCheck.ok) {
      if (fixedCheck.cents === null) {
        errors.push({
          rowId: row.rowId,
          rowKind: 'expense',
          field: 'fixedAmountCents',
          code: 'missing_expense_amount',
          severity: 'error',
          message: 'Informe o valor fixo da despesa em centavos.',
        })
      } else if (
        fixedCheck.cents === 0 &&
        !row.revised.zeroConfirmations.fixedAmountZeroConfirmed
      ) {
        errors.push({
          rowId: row.rowId,
          rowKind: 'expense',
          field: 'fixedAmountCents',
          code: 'explicit_zero_expense_requires_confirmation',
          severity: 'error',
          message: 'Despesa com valor R$ 0,00 exige confirmação explícita nesta linha.',
        })
      }
    }
  } else if (row.revised.inputMode === 'percentage_of_base') {
    if (row.revised.fixedAmountCents !== null) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'inputMode',
        code: 'expense_mode_conflict_requires_single_choice',
        severity: 'error',
        message:
          'Modo percentual não aceita valor fixo simultâneo. Para prevalecer o valor em R$ como registro único, use "percentage_with_confirmed_override".',
      })
    }
    if (bps === null) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'percentBasisPoints',
        code: 'missing_expense_percent',
        severity: 'error',
        message: 'Informe o percentual da despesa para o modo percentual.',
      })
    } else if (bps === 0 && !row.revised.zeroConfirmations.percentZeroConfirmed) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'percentBasisPoints',
        code: 'explicit_zero_expense_requires_confirmation',
        severity: 'error',
        message: 'Despesa com percentual 0,00% exige confirmação explícita nesta linha.',
      })
    }
    if (row.revised.baseKind === null || row.revised.baseCents === null) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: row.revised.baseKind === null ? 'baseKind' : 'baseCents',
        code: 'missing_expense_base',
        severity: 'error',
        message: 'Escolha explicitamente a base de cálculo e confirme o valor-base da despesa.',
      })
    }
  } else {
    // percentage_with_confirmed_override: 1 único registro usando o valor em R$ confirmado, preservando referência do percentual
    if (fixedCheck.ok) {
      if (fixedCheck.cents === null) {
        errors.push({
          rowId: row.rowId,
          rowKind: 'expense',
          field: 'fixedAmountCents',
          code: 'missing_expense_amount',
          severity: 'error',
          message: 'Modo override exige o valor final confirmado em R$.',
        })
      } else if (
        fixedCheck.cents === 0 &&
        !row.revised.zeroConfirmations.fixedAmountZeroConfirmed
      ) {
        errors.push({
          rowId: row.rowId,
          rowKind: 'expense',
          field: 'fixedAmountCents',
          code: 'explicit_zero_expense_requires_confirmation',
          severity: 'error',
          message: 'Despesa com valor final R$ 0,00 exige confirmação explícita nesta linha.',
        })
      }
    }
  }

  if (divergenceCents !== null && divergenceCents !== 0 && !row.revised.divergenceConfirmed) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'acceptance',
      code: 'expense_divergence_requires_confirmation',
      severity: 'error',
      message:
        'Há divergência entre o valor calculado e o valor informado/em cache da despesa. Confirme explicitamente a divergência.',
    })
  }

  if (!row.revised.acceptedByUser) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'acceptance',
      code: 'expense_acceptance_required',
      severity: 'error',
      message: 'A conferência da despesa exige aceite explícito nesta linha (CA-30).',
    })
  }

  let reviewState: MigrationRowReviewState
  if (errors.some((e) => e.code === 'pending_decision_scope')) {
    reviewState = 'pending_decision_blocked'
  } else if (
    errors.some((e) => e.code === 'similarity_conflict_unresolved' || e.code === 'invalid_conflict_action')
  ) {
    reviewState = 'conflict_unresolved'
  } else if (
    errors.length > 0 &&
    errors.every((e) => e.code === 'explicit_zero_expense_requires_confirmation')
  ) {
    reviewState = 'zero_confirmation_required'
  } else if (errors.length > 0) {
    reviewState = 'validation_error'
  } else {
    reviewState = wasRevisedByUser ? 'revised_ready' : 'ready_to_confirm'
  }

  const willConfirm = errors.length === 0
  return {
    rowId: row.rowId,
    canonicalOriginKey,
    selected: true,
    disposition: 'confirm_legacy_expense',
    reviewState,
    wasRevisedByUser,
    singleRecordGuarantee: true,
    cashImpactStatus: 'not_paid_not_cash',
    calculatedAmountCents,
    resolvedAmountCents,
    divergenceCents,
    roundingAdjusted,
    conflict,
    fieldErrors: errors,
    effects: {
      affectsLegacyHistory: willConfirm,
      createsCashEntry: false,
      createsStockItem: false,
      createsOperationalSale: false,
      createsWarranty: false,
      turnoverEligible: false,
    },
  }
}

function canonicalizeSalesRowForFingerprint(row: MigrationSalesRowSubmissionInput): Record<string, unknown> {
  return {
    rowId: row.rowId,
    selected: row.selected,
    disposition: row.disposition,
    origin: {
      contentSha256: row.provenance.contentSha256.trim().toLowerCase(),
      sheetIndex: row.provenance.sheetIndex,
      rowNumber: row.provenance.rowNumber,
      mappingVersion: row.provenance.mappingVersion,
    },
    revised: {
      productName: row.revised.productName,
      numericProductNameConfirmed: row.revised.numericProductNameConfirmed,
      quantity: row.revised.quantity,
      unitCostCents: row.revised.unitCostCents,
      unitSalePriceCents: row.revised.unitSalePriceCents,
      zeroConfirmations: {
        unitCostZeroConfirmed: row.revised.zeroConfirmations.unitCostZeroConfirmed,
        unitSalePriceZeroConfirmed: row.revised.zeroConfirmations.unitSalePriceZeroConfirmed,
      },
      subtotalDivergenceConfirmed: row.revised.subtotalDivergenceConfirmed,
      competence: {
        precision: row.revised.competence.precision,
        businessDate: row.revised.competence.businessDate,
        competenceYear: row.revised.competence.competenceYear,
        competenceMonth: row.revised.competence.competenceMonth,
      },
      notes: row.revised.notes ?? null,
    },
    conflictResolution: row.conflictResolution
      ? {
          action: row.conflictResolution.action,
          targetExistingRecordId: row.conflictResolution.targetExistingRecordId ?? null,
          note: row.conflictResolution.note ?? null,
        }
      : null,
    ongoingAcquisitionRef: row.ongoingAcquisitionRef
      ? {
          acquisitionId: row.ongoingAcquisitionRef.acquisitionId,
          expectedVersion: row.ongoingAcquisitionRef.expectedVersion ?? null,
          note: row.ongoingAcquisitionRef.note ?? null,
        }
      : null,
  }
}

function canonicalizeExpenseRowForFingerprint(
  row: MigrationExpenseRowSubmissionInput,
): Record<string, unknown> {
  return {
    rowId: row.rowId,
    selected: row.selected,
    disposition: row.disposition,
    origin: {
      contentSha256: row.provenance.contentSha256.trim().toLowerCase(),
      sheetIndex: row.provenance.sheetIndex,
      rowNumber: row.provenance.rowNumber,
      mappingVersion: row.provenance.mappingVersion,
    },
    revised: {
      label: row.revised.label,
      inputMode: row.revised.inputMode,
      percentBasisPoints: row.revised.percentBasisPoints,
      baseKind: row.revised.baseKind,
      baseCents: row.revised.baseCents,
      fixedAmountCents: row.revised.fixedAmountCents,
      zeroConfirmations: {
        fixedAmountZeroConfirmed: row.revised.zeroConfirmations.fixedAmountZeroConfirmed,
        percentZeroConfirmed: row.revised.zeroConfirmations.percentZeroConfirmed,
      },
      divergenceConfirmed: row.revised.divergenceConfirmed,
      acceptedByUser: row.revised.acceptedByUser,
      competence: {
        precision: row.revised.competence.precision,
        businessDate: row.revised.competence.businessDate,
        competenceYear: row.revised.competence.competenceYear,
        competenceMonth: row.revised.competence.competenceMonth,
      },
      scopeRequest: row.revised.scopeRequest,
      notes: row.revised.notes ?? null,
    },
    conflictResolution: row.conflictResolution
      ? {
          action: row.conflictResolution.action,
          targetExistingRecordId: row.conflictResolution.targetExistingRecordId ?? null,
          note: row.conflictResolution.note ?? null,
        }
      : null,
  }
}

/**
 * Serialização canônica determinística do lote em revisão/confirmação.
 *
 * Qualquer mudança em seleção, disposição, valor revisado, confirmação de zero,
 * competência, decisão de conflito ou escolha de despesa altera a string canônica
 * e consequentemente invalida `reviewVersion`. Reordenar linhas ou chaves de objeto
 * sem mudar o conteúdo produz a mesma string canônica.
 */
export function serializeCanonicalMigrationBatch(input: ReviewMigrationBatchInput): string {
  const sortedSales = [...input.salesRows]
    .map(canonicalizeSalesRowForFingerprint)
    .sort((a, b) => String(a.rowId).localeCompare(String(b.rowId)))
  const sortedExpenses = [...input.expenseRows]
    .map(canonicalizeExpenseRowForFingerprint)
    .sort((a, b) => String(a.rowId).localeCompare(String(b.rowId)))

  return JSON.stringify({
    contractVersion: MIGRATION_CONFIRMATION_CONTRACT_VERSION,
    companyId: input.companyId.trim(),
    unselectedCandidateRowsCount: input.unselectedCandidateRowsCount ?? 0,
    salesRows: sortedSales,
    expenseRows: sortedExpenses,
  })
}

/**
 * Calcula o hash SHA-256 canônico da versão de revisão (`reviewVersion`).
 */
export async function computeMigrationReviewVersion(
  input: ReviewMigrationBatchInput,
): Promise<string> {
  const canonical = serializeCanonicalMigrationBatch(input)
  const bytes = new TextEncoder().encode(canonical)
  return computeSha256Hex(bytes)
}

export async function isReviewVersionMatching(
  expectedReviewVersion: string,
  currentInput: ReviewMigrationBatchInput,
): Promise<boolean> {
  if (expectedReviewVersion.trim().length === 0) {
    return false
  }
  const actual = await computeMigrationReviewVersion(currentInput)
  return actual === expectedReviewVersion.trim().toLowerCase()
}

interface MutableCompetenceBucket {
  readonly competenceKey: string
  precision: LegacyBusinessDate['precision']
  readonly competenceYear: number | null
  readonly competenceMonth: number | null
  dayRecorded: boolean
  salesConfirmedCount: number
  salesKeptInReviewCount: number
  salesIgnoredCount: number
  salesAlreadyExistingCount: number
  salesExcludedCount: number
  salesMissingCostCount: number
  salesMissingQuantityCount: number
  salesConfirmedZeroCostCount: number
  salesConfirmedZeroSalePriceCount: number
  salesTotalCostAggregateCents: AggregateMoneyCents
  salesTotalRevenueAggregateCents: AggregateMoneyCents
  salesTotalQuantity: number
  expensesConfirmedCount: number
  expensesKeptInReviewCount: number
  expensesIgnoredCount: number
  expensesAlreadyExistingCount: number
  expensesTotalAggregateCents: AggregateMoneyCents
}

function getOrCreateBucket(
  buckets: Map<string, MutableCompetenceBucket>,
  competence: LegacyBusinessDate,
): MutableCompetenceBucket {
  const key = getCompetenceKey(competence)
  const existing = buckets.get(key)
  if (existing) {
    if (competence.precision === 'exact_date') {
      existing.dayRecorded = true
    } else if (existing.precision === 'exact_date' && competence.precision === 'month_only') {
      // Misto no mesmo mês: mantém precisão mensal agregada, sinalizando que há datas exatas onde aplicável
      existing.precision = 'month_only'
    }
    return existing
  }
  const created: MutableCompetenceBucket = {
    competenceKey: key,
    precision: competence.precision,
    competenceYear: competence.competenceYear,
    competenceMonth: competence.competenceMonth,
    dayRecorded: competence.precision === 'exact_date',
    salesConfirmedCount: 0,
    salesKeptInReviewCount: 0,
    salesIgnoredCount: 0,
    salesAlreadyExistingCount: 0,
    salesExcludedCount: 0,
    salesMissingCostCount: 0,
    salesMissingQuantityCount: 0,
    salesConfirmedZeroCostCount: 0,
    salesConfirmedZeroSalePriceCount: 0,
    salesTotalCostAggregateCents: 0n,
    salesTotalRevenueAggregateCents: 0n,
    salesTotalQuantity: 0,
    expensesConfirmedCount: 0,
    expensesKeptInReviewCount: 0,
    expensesIgnoredCount: 0,
    expensesAlreadyExistingCount: 0,
    expensesTotalAggregateCents: 0n,
  }
  buckets.set(key, created)
  return created
}

export interface EvaluateMigrationBatchReviewContext {
  readonly existingRecords?: readonly ExistingLegacyRecordSummary[]
  readonly limits?: MigrationLimits
}

/**
 * Executa a etapa 1 (pré-voo / revisão completa) de forma pura e determinística,
 * sem persistência nem efeitos operacionais:
 * - Valida escopo de empresa e duplicação intra-lote de mesma origem.
 * - Valida cada linha de venda e cada despesa com erros estáveis por `rowId` e `field`.
 * - Classifica conflitos (origem idêntica vs similaridade entre arquivos).
 * - Calcula o resumo de efeitos por competência (`byCompetence`) em `AggregateMoneyCents` (`bigint`).
 * - Emite `reviewVersion` canônica para a etapa 2 (`confirmBatch`).
 */
export async function evaluateMigrationBatchReview(
  input: ReviewMigrationBatchInput,
  context: EvaluateMigrationBatchReviewContext = {},
): Promise<ReviewMigrationBatchResult> {
  const batchErrors: MigrationFieldValidationError[] = []
  const normalizedCompanyId = input.companyId.trim()

  if (normalizedCompanyId.length === 0) {
    batchErrors.push({
      rowId: null,
      rowKind: 'batch',
      field: 'batch',
      code: 'invalid_company_scope',
      severity: 'error',
      message: 'A revisão do lote exige companyId válido da sessão autenticada.',
    })
  }

  const rowOptions: ValidateRowOptions = {
    companyId: normalizedCompanyId,
    existingRecords: context.existingRecords ?? [],
    serverBusinessDate: input.serverBusinessDate,
    limits: context.limits,
  }

  const reviewedSalesRows = input.salesRows.map((row) => validateReviewedSalesRow(row, rowOptions))
  const reviewedExpenseRows = input.expenseRows.map((row) =>
    validateReviewedExpenseRow(row, rowOptions),
  )

  // Detecta duplicação intra-lote de mesma identidade canônica (empresa + hash + aba + linha)
  const seenOrigins = new Map<string, string>()
  const duplicateOriginErrors: MigrationFieldValidationError[] = []
  const duplicateRowIds = new Set<string>()

  for (const row of reviewedSalesRows) {
    if (!row.selected || row.canonicalOriginKey.length === 0) {
      continue
    }
    const previousRowId = seenOrigins.get(row.canonicalOriginKey)
    if (previousRowId) {
      duplicateRowIds.add(row.rowId)
      duplicateOriginErrors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'row',
        code: 'duplicate_origin_in_batch',
        severity: 'error',
        message: `Origem canônica duplicada no mesmo lote (conflita com a linha "${previousRowId}").`,
      })
    } else {
      seenOrigins.set(row.canonicalOriginKey, row.rowId)
    }
  }

  for (const row of reviewedExpenseRows) {
    if (!row.selected || row.canonicalOriginKey.length === 0) {
      continue
    }
    const previousRowId = seenOrigins.get(row.canonicalOriginKey)
    if (previousRowId) {
      duplicateRowIds.add(row.rowId)
      duplicateOriginErrors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'row',
        code: 'duplicate_origin_in_batch',
        severity: 'error',
        message: `Origem canônica de despesa duplicada no mesmo lote (conflita com "${previousRowId}").`,
      })
    } else {
      seenOrigins.set(row.canonicalOriginKey, row.rowId)
    }
  }

  const finalSalesRows = reviewedSalesRows.map((row) => {
    if (!duplicateRowIds.has(row.rowId)) {
      return row
    }
    const extra = duplicateOriginErrors.filter((e) => e.rowId === row.rowId)
    return {
      ...row,
      reviewState: 'validation_error' as const,
      fieldErrors: [...row.fieldErrors, ...extra],
      effects: { ...row.effects, affectsLegacyHistory: false },
    }
  })

  const finalExpenseRows = reviewedExpenseRows.map((row) => {
    if (!duplicateRowIds.has(row.rowId)) {
      return row
    }
    const extra = duplicateOriginErrors.filter((e) => e.rowId === row.rowId)
    return {
      ...row,
      reviewState: 'validation_error' as const,
      fieldErrors: [...row.fieldErrors, ...extra],
      effects: { ...row.effects, affectsLegacyHistory: false },
    }
  })

  const allFieldErrors: MigrationFieldValidationError[] = [
    ...finalSalesRows.flatMap((row) => row.fieldErrors),
    ...finalExpenseRows.flatMap((row) => row.fieldErrors),
  ]

  // Resumo agregado e por competência
  const competenceBuckets = new Map<string, MutableCompetenceBucket>()
  let salesReadyToConfirmCount = 0
  let salesKeptInReviewCount = 0
  let salesIgnoredCount = 0
  let salesAlreadyExistingCount = 0
  let salesBlockedCount = 0
  let expensesReadyToConfirmCount = 0
  let expensesKeptInReviewCount = 0
  let expensesIgnoredCount = 0
  let expensesAlreadyExistingCount = 0
  let expensesBlockedCount = 0
  let conflictsTotalCount = 0
  let conflictsUnresolvedCount = 0
  let conflictsResolvedAsDistinctCount = 0
  let confirmedZeroFieldsCount = 0
  let totalSalesCostAggregateCents: AggregateMoneyCents = 0n
  let totalSalesRevenueAggregateCents: AggregateMoneyCents = 0n
  let totalSalesQuantity = 0
  let totalExpensesAggregateCents: AggregateMoneyCents = 0n
  let unselectedInPayloadCount = 0

  for (let i = 0; i < input.salesRows.length; i += 1) {
    const rawRow = input.salesRows[i]!
    const evaluated = finalSalesRows[i]!
    const bucket = getOrCreateBucket(competenceBuckets, rawRow.revised.competence)

    if (evaluated.conflict) {
      conflictsTotalCount += 1
      if (evaluated.reviewState === 'conflict_unresolved') {
        conflictsUnresolvedCount += 1
      } else if (
        evaluated.conflict.kind === 'similar_cross_file_record' &&
        rawRow.conflictResolution?.action === 'import_as_distinct_occurrence' &&
        (evaluated.reviewState === 'ready_to_confirm' || evaluated.reviewState === 'revised_ready')
      ) {
        conflictsResolvedAsDistinctCount += 1
      }
    }

    if (!evaluated.selected) {
      unselectedInPayloadCount += 1
      bucket.salesExcludedCount += 1
      continue
    }

    if (rawRow.revised.unitCostCents === null) {
      bucket.salesMissingCostCount += 1
    }
    if (rawRow.revised.quantity === null) {
      bucket.salesMissingQuantityCount += 1
    }

    if (evaluated.reviewState === 'ready_to_confirm' || evaluated.reviewState === 'revised_ready') {
      salesReadyToConfirmCount += 1
      bucket.salesConfirmedCount += 1
      if (evaluated.hasConfirmedZeroCost) {
        confirmedZeroFieldsCount += 1
        bucket.salesConfirmedZeroCostCount += 1
      }
      if (evaluated.hasConfirmedZeroSalePrice) {
        confirmedZeroFieldsCount += 1
        bucket.salesConfirmedZeroSalePriceCount += 1
      }
      if (evaluated.calculatedTotalCostCents !== null) {
        const delta = BigInt(evaluated.calculatedTotalCostCents)
        totalSalesCostAggregateCents += delta
        bucket.salesTotalCostAggregateCents += delta
      }
      if (evaluated.calculatedTotalRevenueCents !== null) {
        const delta = BigInt(evaluated.calculatedTotalRevenueCents)
        totalSalesRevenueAggregateCents += delta
        bucket.salesTotalRevenueAggregateCents += delta
      }
      if (rawRow.revised.quantity !== null) {
        totalSalesQuantity += rawRow.revised.quantity
        bucket.salesTotalQuantity += rawRow.revised.quantity
      }
    } else if (evaluated.reviewState === 'pending_review') {
      salesKeptInReviewCount += 1
      bucket.salesKeptInReviewCount += 1
    } else if (evaluated.reviewState === 'ignored') {
      salesIgnoredCount += 1
      bucket.salesIgnoredCount += 1
    } else if (evaluated.reviewState === 'already_existing_same_origin') {
      salesAlreadyExistingCount += 1
      bucket.salesAlreadyExistingCount += 1
    } else {
      salesBlockedCount += 1
    }
  }

  for (let i = 0; i < input.expenseRows.length; i += 1) {
    const rawRow = input.expenseRows[i]!
    const evaluated = finalExpenseRows[i]!
    const bucket = getOrCreateBucket(competenceBuckets, rawRow.revised.competence)

    if (evaluated.conflict) {
      conflictsTotalCount += 1
      if (evaluated.reviewState === 'conflict_unresolved') {
        conflictsUnresolvedCount += 1
      } else if (
        evaluated.conflict.kind === 'similar_cross_file_record' &&
        rawRow.conflictResolution?.action === 'import_as_distinct_occurrence' &&
        (evaluated.reviewState === 'ready_to_confirm' || evaluated.reviewState === 'revised_ready')
      ) {
        conflictsResolvedAsDistinctCount += 1
      }
    }

    if (!evaluated.selected) {
      unselectedInPayloadCount += 1
      continue
    }

    if (evaluated.reviewState === 'ready_to_confirm' || evaluated.reviewState === 'revised_ready') {
      expensesReadyToConfirmCount += 1
      bucket.expensesConfirmedCount += 1
      if (
        rawRow.revised.zeroConfirmations.fixedAmountZeroConfirmed &&
        rawRow.revised.fixedAmountCents === 0
      ) {
        confirmedZeroFieldsCount += 1
      }
      if (
        rawRow.revised.zeroConfirmations.percentZeroConfirmed &&
        rawRow.revised.percentBasisPoints === 0
      ) {
        confirmedZeroFieldsCount += 1
      }
      if (evaluated.resolvedAmountCents !== null) {
        const delta = BigInt(evaluated.resolvedAmountCents)
        totalExpensesAggregateCents += delta
        bucket.expensesTotalAggregateCents += delta
      }
    } else if (evaluated.reviewState === 'pending_review') {
      expensesKeptInReviewCount += 1
      bucket.expensesKeptInReviewCount += 1
    } else if (evaluated.reviewState === 'ignored') {
      expensesIgnoredCount += 1
      bucket.expensesIgnoredCount += 1
    } else if (evaluated.reviewState === 'already_existing_same_origin') {
      expensesAlreadyExistingCount += 1
      bucket.expensesAlreadyExistingCount += 1
    } else {
      expensesBlockedCount += 1
    }
  }

  const totalSelectedCount =
    input.salesRows.filter((r) => r.selected).length +
    input.expenseRows.filter((r) => r.selected).length

  if (totalSelectedCount === 0) {
    batchErrors.push({
      rowId: null,
      rowKind: 'batch',
      field: 'batch',
      code: 'empty_batch_selection',
      severity: 'error',
      message: 'Selecione ao menos uma linha ou despesa para revisar e confirmar o lote.',
    })
  }

  const byCompetence: readonly MigrationCompetenceSummary[] = Array.from(competenceBuckets.values())
    .sort((a, b) => {
      if (a.competenceKey === 'unknown') {
        return 1
      }
      if (b.competenceKey === 'unknown') {
        return -1
      }
      return a.competenceKey.localeCompare(b.competenceKey)
    })
    .map((b) => ({ ...b }))

  const effectSummary: MigrationBatchEffectSummary = {
    currencyCode: 'BRL',
    totalSubmittedSalesRows: input.salesRows.length,
    totalSubmittedExpenseRows: input.expenseRows.length,
    unselectedCandidateRowsCount:
      (input.unselectedCandidateRowsCount ?? 0) + unselectedInPayloadCount,
    salesReadyToConfirmCount,
    salesKeptInReviewCount,
    salesIgnoredCount,
    salesAlreadyExistingCount,
    salesBlockedCount,
    expensesReadyToConfirmCount,
    expensesKeptInReviewCount,
    expensesIgnoredCount,
    expensesAlreadyExistingCount,
    expensesBlockedCount,
    conflictsTotalCount,
    conflictsUnresolvedCount,
    conflictsResolvedAsDistinctCount,
    confirmedZeroFieldsCount,
    totalSalesCostAggregateCents,
    totalSalesRevenueAggregateCents,
    totalSalesQuantity,
    totalExpensesAggregateCents,
    byCompetence,
    nonEffects: MIGRATION_LEGACY_NON_EFFECTS,
  }

  const hasBlockingFieldErrors = allFieldErrors.some((e) => e.severity === 'error')
  const canConfirm = batchErrors.length === 0 && !hasBlockingFieldErrors
  const reviewVersion = await computeMigrationReviewVersion(input)

  return {
    contractVersion: MIGRATION_CONFIRMATION_CONTRACT_VERSION,
    companyId: normalizedCompanyId,
    reviewVersion,
    canConfirm,
    salesRows: finalSalesRows,
    expenseRows: finalExpenseRows,
    fieldErrors: allFieldErrors,
    batchErrors,
    effectSummary,
    pendingPolicies: MIGRATION_PENDING_POLICIES_SNAPSHOT,
  }
}

export interface StoredIdempotentCommandSnapshot {
  readonly companyId: string
  readonly commandType: MigrationCommandType
  readonly idempotencyKey: string
  readonly actorUserId: string
  readonly requestHash: string
  readonly status: 'completed' | 'in_progress' | 'abandoned'
  readonly executionId: string
  readonly receipt: ConfirmMigrationBatchResult | null
}

export type IdempotentCommandDecision =
  | { readonly decision: 'execute_new'; readonly requestHash: string }
  | {
      readonly decision: 'replay_completed'
      readonly executionId: string
      readonly receipt: ConfirmMigrationBatchResult
    }
  | { readonly decision: 'idempotency_conflict'; readonly message: string }
  | { readonly decision: 'command_abandoned'; readonly message: string }
  | { readonly decision: 'in_progress'; readonly message: string }
  | {
      readonly decision: 'validation_failed'
      readonly code: 'missing_idempotency_key' | 'review_version_mismatch' | 'effect_confirmation_required'
      readonly message: string
    }

/**
 * Avalia deterministicamente a máquina de estados de idempotência e revisão do
 * comando `confirm_migration_batch` (CA-33):
 * - Rejeita chave ausente, confirmação de efeito ausente ou `reviewVersion` desatualizada.
 * - Escopa estritamente por `(companyId, commandType, idempotencyKey)`.
 * - Reenvio equivalente (mesmo `requestHash` e mesmo ator) devolve o recibo anterior (`replayed: true`).
 * - Reuso da chave com seleção/conteúdo alterado ou outro ator retorna `idempotency_conflict`.
 * - Chave previamente encerrada via tombstone retorna `command_abandoned`.
 */
export async function evaluateIdempotentBatchCommand(params: {
  readonly input: ConfirmMigrationBatchInput
  readonly actorUserId: string
  readonly existingCommands: readonly StoredIdempotentCommandSnapshot[]
}): Promise<IdempotentCommandDecision> {
  const key = params.input.idempotencyKey.trim()
  if (key.length === 0) {
    return {
      decision: 'validation_failed',
      code: 'missing_idempotency_key',
      message: 'Confirmação do lote exige chave de idempotência não vazia.',
    }
  }

  if (!params.input.userConfirmedEffect) {
    return {
      decision: 'validation_failed',
      code: 'effect_confirmation_required',
      message: 'Confirme que revisou o efeito somente histórico antes de efetivar o lote.',
    }
  }

  const currentReviewVersion = await computeMigrationReviewVersion(params.input)
  if (params.input.expectedReviewVersion.trim().toLowerCase() !== currentReviewVersion) {
    return {
      decision: 'validation_failed',
      code: 'review_version_mismatch',
      message:
        'A seleção ou os valores revisados mudaram desde o último pré-voo. Refaça a revisão antes de confirmar.',
    }
  }

  const normalizedCompanyId = params.input.companyId.trim()
  const existing = params.existingCommands.find(
    (cmd) =>
      cmd.companyId.trim() === normalizedCompanyId &&
      cmd.commandType === 'confirm_migration_batch' &&
      cmd.idempotencyKey.trim() === key,
  )

  if (!existing) {
    return {
      decision: 'execute_new',
      requestHash: currentReviewVersion,
    }
  }

  if (existing.status === 'abandoned') {
    return {
      decision: 'command_abandoned',
      message:
        'Esta chave de confirmação foi encerrada definitivamente (abandoned). Gere uma nova revisão para enviar novamente.',
    }
  }

  if (existing.status === 'in_progress') {
    return {
      decision: 'in_progress',
      message: 'Esta confirmação ainda está em processamento no servidor. Consulte o resultado novamente.',
    }
  }

  if (
    existing.requestHash !== currentReviewVersion ||
    existing.actorUserId !== params.actorUserId
  ) {
    return {
      decision: 'idempotency_conflict',
      message:
        'A chave de idempotência já foi utilizada para outro conjunto de linhas, valores ou usuário. Faça uma nova revisão com nova chave.',
    }
  }

  if (!existing.receipt) {
    return {
      decision: 'in_progress',
      message: 'Recibo imutável ainda não disponível; consulte novamente.',
    }
  }

  return {
    decision: 'replay_completed',
    executionId: existing.executionId,
    receipt: {
      ...existing.receipt,
      replayed: true,
    },
  }
}

/**
 * Monta o recibo imutável de confirmação a partir de uma revisão aprovada
 * (`canConfirm === true`), preservando proveniência por linha, resultados distintos
 * para confirmadas / já existentes / em revisão / ignoradas / não selecionadas,
 * e garantia de zero efeito operacional (útil para validação de domínio e fakes).
 */
export function buildConfirmedBatchOutcomeFromReview(params: {
  readonly input: ConfirmMigrationBatchInput
  readonly review: ReviewMigrationBatchResult
  readonly batchId: string
  readonly executionId: string
  readonly confirmedByUserId: string
  readonly confirmedAt: string
  readonly replayed?: boolean
}): ConfirmMigrationBatchResult {
  if (!params.review.canConfirm) {
    throw new RangeError(
      'Não é possível gerar resultado confirmado a partir de uma revisão com bloqueios pendentes.',
    )
  }

  const rowOutcomes: MigrationSalesRowOutcome[] = params.input.salesRows.map((rawRow, idx) => {
    const evaluated = params.review.salesRows[idx]!
    const provenance = toMigrationAuditProvenance(rawRow.provenance, {
      importedByUserId: params.confirmedByUserId,
      importedAt: params.confirmedAt,
    })

    let outcomeStatus: MigrationSalesRowOutcomeStatus
    let createdLegacyRecordId: string | null = null
    let existingRecordId: string | null = null
    let reason: string

    if (!evaluated.selected) {
      outcomeStatus = 'not_selected'
      reason = 'Linha não selecionada pelo usuário para envio neste lote.'
    } else if (evaluated.reviewState === 'already_existing_same_origin') {
      outcomeStatus = 'already_processed_same_origin'
      existingRecordId = evaluated.conflict?.existingRecord?.recordId ?? null
      reason = 'Origem idêntica já confirmada anteriormente; nenhum registro duplicado criado.'
    } else if (evaluated.reviewState === 'pending_review') {
      outcomeStatus = 'kept_in_review'
      reason = 'Linha mantida em revisão com proveniência preservada, fora das vendas confirmadas.'
    } else if (evaluated.reviewState === 'ignored') {
      outcomeStatus = 'ignored'
      reason =
        rawRow.conflictResolution?.action === 'discard_as_same_record'
          ? 'Linha descartada como mesma venda de registro semelhante existente.'
          : 'Linha explicitamente ignorada pelo usuário.'
    } else {
      outcomeStatus = 'confirmed_legacy_sale'
      createdLegacyRecordId = `${params.batchId}::sale::${idx + 1}`
      reason =
        rawRow.conflictResolution?.action === 'import_as_distinct_occurrence'
          ? 'Confirmada como ocorrência legítima distinta no histórico mensal legado (sem efeito operacional).'
          : 'Confirmada no histórico mensal legado (sem movimento de caixa, estoque ou venda operacional).'
    }

    return {
      rowId: rawRow.rowId,
      canonicalOriginKey: evaluated.canonicalOriginKey,
      provenance,
      disposition: evaluated.disposition,
      outcomeStatus,
      createdLegacyRecordId,
      existingRecordId,
      competence: rawRow.revised.competence,
      calculatedTotalCostCents: evaluated.calculatedTotalCostCents,
      calculatedTotalRevenueCents: evaluated.calculatedTotalRevenueCents,
      conflictDecision: rawRow.conflictResolution ?? null,
      reason,
      fieldErrors: evaluated.fieldErrors,
    }
  })

  const expenseOutcomes: MigrationExpenseRowOutcome[] = params.input.expenseRows.map(
    (rawRow, idx) => {
      const evaluated = params.review.expenseRows[idx]!
      const provenance = toMigrationAuditProvenance(rawRow.provenance, {
        importedByUserId: params.confirmedByUserId,
        importedAt: params.confirmedAt,
      })

      let outcomeStatus: MigrationExpenseRowOutcomeStatus
      let createdLegacyExpenseId: string | null = null
      let existingRecordId: string | null = null
      let reason: string

      if (!evaluated.selected) {
        outcomeStatus = 'not_selected'
        reason = 'Despesa não selecionada pelo usuário neste lote.'
      } else if (evaluated.reviewState === 'already_existing_same_origin') {
        outcomeStatus = 'already_processed_same_origin'
        existingRecordId = evaluated.conflict?.existingRecord?.recordId ?? null
        reason = 'Origem idêntica de despesa já confirmada anteriormente; sem duplicação.'
      } else if (evaluated.reviewState === 'pending_review') {
        outcomeStatus = 'kept_in_review'
        reason = 'Despesa mantida em revisão com proveniência preservada.'
      } else if (evaluated.reviewState === 'ignored') {
        outcomeStatus = 'ignored'
        reason = 'Despesa ignorada explicitamente pelo usuário.'
      } else {
        outcomeStatus = 'confirmed_legacy_expense'
        createdLegacyExpenseId = `${params.batchId}::expense::${idx + 1}`
        reason =
          'Confirmada como registro único no histórico mensal legado (CA-30, sem desembolso de caixa).'
      }

      return {
        rowId: rawRow.rowId,
        canonicalOriginKey: evaluated.canonicalOriginKey,
        provenance,
        disposition: evaluated.disposition,
        outcomeStatus,
        singleRecordGuarantee: true,
        cashImpactStatus: 'not_paid_not_cash',
        createdLegacyExpenseId,
        existingRecordId,
        competence: rawRow.revised.competence,
        resolvedAmountCents: evaluated.resolvedAmountCents,
        conflictDecision: rawRow.conflictResolution ?? null,
        reason,
        fieldErrors: evaluated.fieldErrors,
      }
    },
  )

  return {
    contractVersion: MIGRATION_CONFIRMATION_CONTRACT_VERSION,
    batchId: params.batchId,
    companyId: params.review.companyId,
    executionId: params.executionId,
    idempotencyKey: params.input.idempotencyKey.trim(),
    reviewVersion: params.review.reviewVersion,
    replayed: params.replayed ?? false,
    atomicityMode: 'atomic_logical_batch',
    confirmedByUserId: params.confirmedByUserId,
    confirmedAt: params.confirmedAt,
    auditFiles: params.input.auditFiles,
    rowOutcomes,
    expenseOutcomes,
    summary: params.review.effectSummary,
    reversalState: MIGRATION_REVERSAL_PENDING_STATE,
    pendingPolicies: MIGRATION_PENDING_POLICIES_SNAPSHOT,
  }
}
