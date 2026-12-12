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
  MIGRATION_BATCH_CONFIRMATION_LIMITS,
  MIGRATION_CONFIRMATION_CONTRACT_VERSION,
  MIGRATION_CONFIRMATION_HASH_CONTRACT_TAG,
  MIGRATION_LEGACY_NON_EFFECTS,
  MIGRATION_PENDING_POLICIES_SNAPSHOT,
  MIGRATION_REVERSAL_PENDING_STATE,
  type CanonicalRowOrigin,
  type ConfirmMigrationBatchInput,
  type ConfirmMigrationBatchResult,
  type ExistingLegacyRecordSummary,
  type IntraBatchSimilarRowSummary,
  type MigrationAuditFileEntry,
  type MigrationAuditProvenance,
  type MigrationBatchConfirmationLimits,
  type MigrationBatchEffectSummary,
  type MigrationCommandType,
  type MigrationCompetenceSummary,
  type MigrationConflictAction,
  type MigrationConflictFieldComparison,
  type MigrationConflictSourceScope,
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
  type MigrationServerValidationContext,
  type PersistedMigrationRecordIds,
  type ReviewMigrationBatchInput,
  type ReviewMigrationBatchResult,
  type ReviewedExpenseRowResult,
  type ReviewedSalesRowResult,
} from './confirmationTypes'

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i
const REVIEW_VERSION_REGEX = /^([0-9a-f]{64})\.([0-9a-f]{64})$/i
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

const SIMILARITY_PARTIAL_ALLOWED_ACTIONS: readonly MigrationConflictAction[] = [
  'discard_as_same_record',
  'keep_in_review_decide_later',
  'link_existing_pending_decision',
]

const ALLOWED_AUDIT_FILE_KEYS = new Set([
  'fileName',
  'contentSha256',
  'sheetName',
  'sheetIndex',
  'mappingVersion',
  'preparedAt',
])
const ALLOWED_PROVENANCE_KEYS = new Set([
  'fileName',
  'contentSha256',
  'sheetName',
  'sheetIndex',
  'rowNumber',
  'mappingVersion',
  'preparedAt',
])
const ALLOWED_COMPETENCE_KEYS = new Set([
  'precision',
  'businessDate',
  'competenceYear',
  'competenceMonth',
])
const ALLOWED_ISSUE_KEYS = new Set(['code', 'severity', 'message'])
const ALLOWED_CONFLICT_RESOLUTION_KEYS = new Set([
  'action',
  'targetExistingRecordId',
  'acknowledgedCandidateIds',
  'note',
])
const ALLOWED_ONGOING_ACQ_KEYS = new Set(['acquisitionId', 'expectedVersion', 'note'])
const ALLOWED_SALES_ROW_KEYS = new Set([
  'rowId',
  'selected',
  'disposition',
  'provenance',
  'original',
  'revised',
  'conflictResolution',
  'ongoingAcquisitionRef',
])
const ALLOWED_SALES_ORIGINAL_KEYS = new Set([
  'rawProductName',
  'normalizedProductName',
  'isNumericProductName',
  'rawQuantity',
  'quantity',
  'rawUnitCost',
  'unitCostCents',
  'isExplicitZeroCost',
  'rawUnitSalePrice',
  'unitSalePriceCents',
  'isExplicitZeroSalePrice',
  'informedTotalCostCents',
  'informedTotalCostSource',
  'informedTotalRevenueCents',
  'informedTotalRevenueSource',
  'suggestedCompetence',
  'originalIssues',
])
const ALLOWED_SALES_REVISED_KEYS = new Set([
  'productName',
  'numericProductNameConfirmed',
  'quantity',
  'unitCostCents',
  'unitSalePriceCents',
  'zeroConfirmations',
  'subtotalDivergenceConfirmed',
  'competence',
  'notes',
])
const ALLOWED_SALES_ZERO_KEYS = new Set([
  'unitCostZeroConfirmed',
  'unitSalePriceZeroConfirmed',
  'unitCostAbsentConfirmed',
])
const ALLOWED_EXPENSE_ROW_KEYS = new Set([
  'rowId',
  'selected',
  'disposition',
  'provenance',
  'original',
  'revised',
  'conflictResolution',
])
const ALLOWED_EXPENSE_ORIGINAL_KEYS = new Set([
  'label',
  'sourceRowKind',
  'percentBasisPoints',
  'rawPercentText',
  'baseCents',
  'calculatedAmountCents',
  'informedAmountCents',
  'informedAmountSource',
  'divergenceCents',
  'hasFormula',
  'originalIssues',
])
const ALLOWED_EXPENSE_REVISED_KEYS = new Set([
  'label',
  'inputMode',
  'percentBasisPoints',
  'baseKind',
  'baseCents',
  'fixedAmountCents',
  'zeroConfirmations',
  'divergenceConfirmed',
  'acceptedByUser',
  'competence',
  'scopeRequest',
  'notes',
])
const ALLOWED_EXPENSE_ZERO_KEYS = new Set(['fixedAmountZeroConfirmed', 'percentZeroConfirmed'])

function collectUnexpectedObjectKeys(
  value: unknown,
  allowed: ReadonlySet<string>,
  prefix: string,
  found: string[],
): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (!allowed.has(key)) {
      found.push(`${prefix}.${key}`)
      if (found.length >= 20) {
        return
      }
    }
  }
}

export function findUnexpectedMigrationPayloadKeys(input: ReviewMigrationBatchInput): readonly string[] {
  const found: string[] = []
  input.auditFiles.forEach((file, index) => {
    collectUnexpectedObjectKeys(file, ALLOWED_AUDIT_FILE_KEYS, `auditFiles[${index}]`, found)
  })
  input.salesRows.forEach((row, index) => {
    const prefix = `salesRows[${index}]`
    collectUnexpectedObjectKeys(row, ALLOWED_SALES_ROW_KEYS, prefix, found)
    collectUnexpectedObjectKeys(row.provenance, ALLOWED_PROVENANCE_KEYS, `${prefix}.provenance`, found)
    collectUnexpectedObjectKeys(row.original, ALLOWED_SALES_ORIGINAL_KEYS, `${prefix}.original`, found)
    collectUnexpectedObjectKeys(
      row.original?.suggestedCompetence,
      ALLOWED_COMPETENCE_KEYS,
      `${prefix}.original.suggestedCompetence`,
      found,
    )
    if (Array.isArray(row.original?.originalIssues)) {
      row.original.originalIssues.forEach((issue, issueIdx) => {
        collectUnexpectedObjectKeys(
          issue,
          ALLOWED_ISSUE_KEYS,
          `${prefix}.original.originalIssues[${issueIdx}]`,
          found,
        )
      })
    }
    collectUnexpectedObjectKeys(row.revised, ALLOWED_SALES_REVISED_KEYS, `${prefix}.revised`, found)
    collectUnexpectedObjectKeys(
      row.revised?.zeroConfirmations,
      ALLOWED_SALES_ZERO_KEYS,
      `${prefix}.revised.zeroConfirmations`,
      found,
    )
    collectUnexpectedObjectKeys(
      row.revised?.competence,
      ALLOWED_COMPETENCE_KEYS,
      `${prefix}.revised.competence`,
      found,
    )
    if (row.conflictResolution) {
      collectUnexpectedObjectKeys(
        row.conflictResolution,
        ALLOWED_CONFLICT_RESOLUTION_KEYS,
        `${prefix}.conflictResolution`,
        found,
      )
    }
    if (row.ongoingAcquisitionRef) {
      collectUnexpectedObjectKeys(
        row.ongoingAcquisitionRef,
        ALLOWED_ONGOING_ACQ_KEYS,
        `${prefix}.ongoingAcquisitionRef`,
        found,
      )
    }
  })
  input.expenseRows.forEach((row, index) => {
    const prefix = `expenseRows[${index}]`
    collectUnexpectedObjectKeys(row, ALLOWED_EXPENSE_ROW_KEYS, prefix, found)
    collectUnexpectedObjectKeys(row.provenance, ALLOWED_PROVENANCE_KEYS, `${prefix}.provenance`, found)
    collectUnexpectedObjectKeys(row.original, ALLOWED_EXPENSE_ORIGINAL_KEYS, `${prefix}.original`, found)
    if (Array.isArray(row.original?.originalIssues)) {
      row.original.originalIssues.forEach((issue, issueIdx) => {
        collectUnexpectedObjectKeys(
          issue,
          ALLOWED_ISSUE_KEYS,
          `${prefix}.original.originalIssues[${issueIdx}]`,
          found,
        )
      })
    }
    collectUnexpectedObjectKeys(row.revised, ALLOWED_EXPENSE_REVISED_KEYS, `${prefix}.revised`, found)
    collectUnexpectedObjectKeys(
      row.revised?.zeroConfirmations,
      ALLOWED_EXPENSE_ZERO_KEYS,
      `${prefix}.revised.zeroConfirmations`,
      found,
    )
    collectUnexpectedObjectKeys(
      row.revised?.competence,
      ALLOWED_COMPETENCE_KEYS,
      `${prefix}.revised.competence`,
      found,
    )
    if (row.conflictResolution) {
      collectUnexpectedObjectKeys(
        row.conflictResolution,
        ALLOWED_CONFLICT_RESOLUTION_KEYS,
        `${prefix}.conflictResolution`,
        found,
      )
    }
  })
  return found
}

export function formatExistingCandidateId(recordId: string): string {
  return `existing:${recordId.trim()}`
}

export function formatIntraBatchCandidateId(rowId: string): string {
  return `batch:${rowId.trim()}`
}

/**
 * Compara strings por ordem de code points Unicode (equivalente à ordem de bytes
 * UTF-8 / `COLLATE "C"` no PostgreSQL), sem depender do locale do navegador/celular.
 */
export function compareUnicodeCodePoints(a: string, b: string): number {
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    const cpA = a.codePointAt(i)!
    const cpB = b.codePointAt(j)!
    if (cpA !== cpB) {
      return cpA - cpB
    }
    i += cpA > 0xffff ? 2 : 1
    j += cpB > 0xffff ? 2 : 1
  }
  return a.length - b.length
}

/**
 * Serialização JSON compacta e canônica com chaves ordenadas por code point Unicode,
 * garantindo paridade bit-a-bit com `internal.canonical_json_text(jsonb)` no PostgreSQL
 * mesmo com acentos, ordem alternativa de campos e sessões móveis/desktop.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort(compareUnicodeCodePoints)
  const entries: string[] = []
  for (const key of keys) {
    const propVal = record[key]
    if (propVal === undefined) {
      continue
    }
    entries.push(`${JSON.stringify(key)}:${canonicalJsonStringify(propVal)}`)
  }
  return `{${entries.join(',')}}`
}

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

function hasAcknowledgedAllCandidates(
  acknowledgedCandidateIds: readonly string[] | undefined,
  requiredCandidateIds: readonly string[],
): boolean {
  if (!acknowledgedCandidateIds || acknowledgedCandidateIds.length === 0) {
    return false
  }
  const ackSet = new Set(acknowledgedCandidateIds.map((id) => id.trim()).filter(Boolean))
  return requiredCandidateIds.every((required) => ackSet.has(required))
}

/**
 * Valida a identidade canônica anti-duplicata (empresa + hash SHA-256 do conteúdo +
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
 * Gera a chave canônica anti-duplicata de origem por empresa, conteúdo e posição.
 *
 * `fileName` e `mappingVersion` ficam na trilha de auditoria e no `requestHash`,
 * mas não entram nesta chave — renomear o arquivo ou mudar a versão do mapeamento
 * produz a mesma chave canônica anti-duplicata (CA-27).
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

function buildSalesFieldComparisonsFromTarget(
  row: MigrationSalesRowSubmissionInput,
  target: {
    readonly productOrLabel: string
    readonly competence: LegacyBusinessDate
    readonly quantity: number | null
    readonly unitCostCents: MoneyCents | null
    readonly unitSalePriceCents: MoneyCents | null
  },
): readonly MigrationConflictFieldComparison[] {
  const incomingProduct = (row.revised.productName ?? '').trim() || 'Ausente'
  const incomingCompetence = formatCompetencePeriod(row.revised.competence)
  const existingCompetence = formatCompetencePeriod(target.competence)
  const incomingQty = formatOptionalQuantityDisplay(row.revised.quantity)
  const existingQty = formatOptionalQuantityDisplay(target.quantity)
  const incomingCost = formatOptionalMoneyDisplay(row.revised.unitCostCents)
  const existingCost = formatOptionalMoneyDisplay(target.unitCostCents)
  const incomingPrice = formatOptionalMoneyDisplay(row.revised.unitSalePriceCents)
  const existingPrice = formatOptionalMoneyDisplay(target.unitSalePriceCents)

  return [
    {
      field: 'productName',
      label: 'Produto',
      incomingDisplay: incomingProduct,
      existingDisplay: target.productOrLabel,
      comparison:
        normalizeTextToken(incomingProduct) === normalizeTextToken(target.productOrLabel)
          ? 'equal'
          : 'different',
    },
    {
      field: 'competence',
      label: 'Competência',
      incomingDisplay: incomingCompetence,
      existingDisplay: existingCompetence,
      comparison: areCompetencesEqual(row.revised.competence, target.competence)
        ? 'equal'
        : 'different',
    },
    {
      field: 'quantity',
      label: 'Quantidade',
      incomingDisplay: incomingQty,
      existingDisplay: existingQty,
      comparison: row.revised.quantity === target.quantity ? 'equal' : 'different',
    },
    {
      field: 'unitCostCents',
      label: 'Custo unitário',
      incomingDisplay: incomingCost,
      existingDisplay: existingCost,
      comparison: row.revised.unitCostCents === target.unitCostCents ? 'equal' : 'different',
    },
    {
      field: 'unitSalePriceCents',
      label: 'Preço de venda unitário',
      incomingDisplay: incomingPrice,
      existingDisplay: existingPrice,
      comparison:
        row.revised.unitSalePriceCents === target.unitSalePriceCents ? 'equal' : 'different',
    },
  ]
}

function buildExpenseFieldComparisonsFromTarget(
  row: MigrationExpenseRowSubmissionInput,
  resolvedAmountCents: MoneyCents | null,
  target: {
    readonly productOrLabel: string
    readonly competence: LegacyBusinessDate
    readonly expenseAmountCents: MoneyCents | null
    readonly expensePercentBasisPoints: number | null
  },
): readonly MigrationConflictFieldComparison[] {
  const incomingLabel = row.revised.label.trim() || 'Ausente'
  const incomingCompetence = formatCompetencePeriod(row.revised.competence)
  const existingCompetence = formatCompetencePeriod(target.competence)
  const incomingAmount = formatOptionalMoneyDisplay(resolvedAmountCents)
  const existingAmount = formatOptionalMoneyDisplay(target.expenseAmountCents)
  const incomingPercent = formatPtBrPercent(row.revised.percentBasisPoints)
  const existingPercent = formatPtBrPercent(target.expensePercentBasisPoints)

  return [
    {
      field: 'label',
      label: 'Despesa',
      incomingDisplay: incomingLabel,
      existingDisplay: target.productOrLabel,
      comparison:
        normalizeTextToken(incomingLabel) === normalizeTextToken(target.productOrLabel)
          ? 'equal'
          : 'different',
    },
    {
      field: 'competence',
      label: 'Competência',
      incomingDisplay: incomingCompetence,
      existingDisplay: existingCompetence,
      comparison: areCompetencesEqual(row.revised.competence, target.competence)
        ? 'equal'
        : 'different',
    },
    {
      field: 'resolvedAmountCents',
      label: 'Valor',
      incomingDisplay: incomingAmount,
      existingDisplay: existingAmount,
      comparison: resolvedAmountCents === target.expenseAmountCents ? 'equal' : 'different',
    },
    {
      field: 'percentBasisPoints',
      label: 'Percentual',
      incomingDisplay: incomingPercent,
      existingDisplay: existingPercent,
      comparison:
        row.revised.percentBasisPoints === target.expensePercentBasisPoints ? 'equal' : 'different',
    },
  ]
}

function doesSalesRevisionDifferFromTarget(
  row: MigrationSalesRowSubmissionInput,
  target: {
    readonly recordKind?: 'legacy_sale' | 'legacy_expense'
    readonly productOrLabel: string
    readonly competence: LegacyBusinessDate
    readonly quantity: number | null
    readonly unitCostCents: MoneyCents | null
    readonly unitSalePriceCents: MoneyCents | null
  },
): boolean {
  if (target.recordKind !== undefined && target.recordKind !== 'legacy_sale') {
    return true
  }
  const incomingProduct = (row.revised.productName ?? '').trim()
  if (normalizeTextToken(incomingProduct) !== normalizeTextToken(target.productOrLabel)) {
    return true
  }
  if (!areCompetencesEqual(row.revised.competence, target.competence)) {
    return true
  }
  if (row.revised.quantity !== target.quantity) {
    return true
  }
  if (row.revised.unitCostCents !== target.unitCostCents) {
    return true
  }
  if (row.revised.unitSalePriceCents !== target.unitSalePriceCents) {
    return true
  }
  return false
}

function doesExpenseRevisionDifferFromTarget(
  row: MigrationExpenseRowSubmissionInput,
  resolvedAmountCents: MoneyCents | null,
  target: {
    readonly recordKind?: 'legacy_sale' | 'legacy_expense'
    readonly productOrLabel: string
    readonly competence: LegacyBusinessDate
    readonly expenseAmountCents: MoneyCents | null
    readonly expensePercentBasisPoints: number | null
  },
): boolean {
  if (target.recordKind !== undefined && target.recordKind !== 'legacy_expense') {
    return true
  }
  if (normalizeTextToken(row.revised.label) !== normalizeTextToken(target.productOrLabel)) {
    return true
  }
  if (!areCompetencesEqual(row.revised.competence, target.competence)) {
    return true
  }
  if (resolvedAmountCents !== target.expenseAmountCents) {
    return true
  }
  if (row.revised.percentBasisPoints !== target.expensePercentBasisPoints) {
    return true
  }
  return false
}

function isSalesRowCompetingForConfirmation(row: MigrationSalesRowSubmissionInput): boolean {
  if (!row.selected || row.disposition !== 'confirm_legacy_sale') {
    return false
  }
  const action = row.conflictResolution?.action
  return action !== 'discard_as_same_record' && action !== 'keep_in_review_decide_later'
}

function isExpenseRowCompetingForConfirmation(row: MigrationExpenseRowSubmissionInput): boolean {
  if (!row.selected || row.disposition !== 'confirm_legacy_expense') {
    return false
  }
  const action = row.conflictResolution?.action
  return action !== 'discard_as_same_record' && action !== 'keep_in_review_decide_later'
}

function areSalesCandidatesSimilar(
  incoming: MigrationSalesRowSubmissionInput,
  candidate: {
    readonly contentSha256: string
    readonly productOrLabel: string
    readonly competence: LegacyBusinessDate
    readonly quantity: number | null
    readonly unitCostCents: MoneyCents | null
    readonly unitSalePriceCents: MoneyCents | null
  },
): boolean {
  const incomingSha = incoming.provenance.contentSha256.trim().toLowerCase()
  const candidateSha = candidate.contentSha256.trim().toLowerCase()
  // Mesmo arquivo em outra posição => venda legítima repetida na mesma planilha.
  if (incomingSha === candidateSha) {
    return false
  }
  const normalizedIncoming = normalizeTextToken(incoming.revised.productName ?? '')
  if (normalizedIncoming.length === 0) {
    return false
  }
  if (normalizeTextToken(candidate.productOrLabel) !== normalizedIncoming) {
    return false
  }
  if (haveSameCompetenceMonth(incoming.revised.competence, candidate.competence)) {
    return true
  }
  const anyUnknownCompetence =
    incoming.revised.competence.precision === 'unknown' ||
    candidate.competence.precision === 'unknown'
  if (
    anyUnknownCompetence &&
    incoming.revised.quantity !== null &&
    incoming.revised.quantity === candidate.quantity &&
    incoming.revised.unitCostCents === candidate.unitCostCents &&
    incoming.revised.unitSalePriceCents !== null &&
    incoming.revised.unitSalePriceCents === candidate.unitSalePriceCents
  ) {
    return true
  }
  return false
}

function areExpenseCandidatesSimilar(
  incoming: MigrationExpenseRowSubmissionInput,
  candidate: {
    readonly contentSha256: string
    readonly productOrLabel: string
    readonly competence: LegacyBusinessDate
  },
): boolean {
  const incomingSha = incoming.provenance.contentSha256.trim().toLowerCase()
  const candidateSha = candidate.contentSha256.trim().toLowerCase()
  if (incomingSha === candidateSha) {
    return false
  }
  const normalizedIncoming = normalizeTextToken(incoming.revised.label)
  if (normalizedIncoming.length === 0) {
    return false
  }
  if (normalizeTextToken(candidate.productOrLabel) !== normalizedIncoming) {
    return false
  }
  return haveSameCompetenceMonth(incoming.revised.competence, candidate.competence)
}

function resolveExpenseAmountForComparison(
  row: MigrationExpenseRowSubmissionInput,
  limits: MigrationLimits,
): MoneyCents | null {
  if (row.revised.inputMode === 'percentage_of_base') {
    if (
      row.revised.baseCents === null ||
      row.revised.percentBasisPoints === null ||
      !Number.isInteger(row.revised.percentBasisPoints) ||
      row.revised.percentBasisPoints < 0 ||
      row.revised.percentBasisPoints > MAX_PERCENT_BPS
    ) {
      return null
    }
    try {
      const base = parseMoneyCents(row.revised.baseCents, { allowNegative: false })
      const calc = calculatePercentOfCents(base, row.revised.percentBasisPoints)
      return calc.overflow ? null : calc.amountCents
    } catch {
      return null
    }
  }
  if (row.revised.fixedAmountCents === null) {
    return null
  }
  try {
    const fixed = parseMoneyCents(row.revised.fixedAmountCents, { allowNegative: false })
    return fixed <= limits.maxUnitAmountCents ? fixed : null
  } catch {
    return null
  }
}

/**
 * Classifica conflito de uma linha de venda contra registros legados já existentes
 * na mesma empresa E contra linhas concorrentes de outros arquivos carregadas no
 * mesmo lote (P1.3 · CA-27/CA-28):
 * 1. Origem idêntica (`exact_origin_already_confirmed`): mesmo `(companyId, contentSha256,
 *    sheetIndex, rowNumber)` — independente de `fileName` ou `mappingVersion`.
 * 2. Similaridade entre arquivos diferentes (`similar_cross_file_record`): `contentSha256`
 *    diferente (seja no banco já confirmado ou em outra planilha carregada conjuntamente no
 *    lote) com produto normalizado + competência (ou valores) equivalentes.
 * 3. Linhas diferentes dentro do mesmo arquivo (`same contentSha256`, `rowNumber` diferente)
 *    NUNCA são tratadas como conflito, preservando vendas legítimas repetidas.
 */
export function detectSalesRowConflict(
  companyId: string,
  row: MigrationSalesRowSubmissionInput,
  existingRecords: readonly ExistingLegacyRecordSummary[],
  intraBatchPeers: readonly MigrationSalesRowSubmissionInput[] = [],
): MigrationRowConflictDetail | null {
  const normalizedCompanyId = companyId.trim()
  const originKey = buildCanonicalRowOriginKey({
    companyId: normalizedCompanyId,
    contentSha256: row.provenance.contentSha256,
    sheetIndex: row.provenance.sheetIndex,
    rowNumber: row.provenance.rowNumber,
  })

  const sameCompanyRecords = existingRecords.filter(
    (rec) => rec.companyId.trim() === normalizedCompanyId,
  )

  const exactMatch = sameCompanyRecords.find((rec) => rec.canonicalOriginKey === originKey)
  if (exactMatch) {
    const isCrossType = exactMatch.recordKind !== 'legacy_sale'
    const revisionDiffersFromExisting = doesSalesRevisionDifferFromTarget(row, exactMatch)
    const allowedActions: readonly MigrationConflictAction[] = revisionDiffersFromExisting
      ? ['keep_existing_history', 'link_existing_pending_decision']
      : ['keep_existing_history']
    return {
      kind: 'exact_origin_already_confirmed',
      sourceScope: 'existing_record',
      resolutionScope: 'per_row',
      allowedActions,
      candidateIds: [formatExistingCandidateId(exactMatch.recordId)],
      totalCandidateCount: 1,
      candidateCoverage: 'complete',
      omittedCandidateCount: 0,
      revisionDiffersFromExisting,
      existingRecord: exactMatch,
      similarRecords: [],
      intraBatchSimilarRows: [],
      fieldComparisons: buildSalesFieldComparisonsFromTarget(row, exactMatch),
      message: isCrossType
        ? `Esta origem já foi confirmada em ${exactMatch.provenance.importedAt} de "${exactMatch.provenance.fileName}" como despesa gerencial legada (origem idêntica independente de mapeamento). Reclassificar ou gravar novamente como venda não é permitido; mantenha o histórico existente ou deixe em revisão.`
        : revisionDiffersFromExisting
          ? `Esta linha já foi importada em ${exactMatch.provenance.importedAt} de "${exactMatch.provenance.fileName}" (origem idêntica), mas os valores revisados diferem do histórico existente; sobrescrita silenciosa é proibida.`
          : `Esta linha já foi importada em ${exactMatch.provenance.importedAt} de "${exactMatch.provenance.fileName}" (origem idêntica). Novo nome de arquivo ou versão de mapeamento não cria nova venda.`,
    }
  }

  const allSimilarRecords = sameCompanyRecords
    .filter(
      (rec) =>
        rec.recordKind === 'legacy_sale' &&
        areSalesCandidatesSimilar(row, {
          contentSha256: rec.provenance.contentSha256,
          productOrLabel: rec.productOrLabel,
          competence: rec.competence,
          quantity: rec.quantity,
          unitCostCents: rec.unitCostCents,
          unitSalePriceCents: rec.unitSalePriceCents,
        }),
    )
    .sort((a, b) => compareUnicodeCodePoints(a.recordId, b.recordId))

  const allIntraBatchSimilarRows: IntraBatchSimilarRowSummary[] = intraBatchPeers
    .filter((peer) => {
      if (peer.rowId === row.rowId || !isSalesRowCompetingForConfirmation(peer)) {
        return false
      }
      return areSalesCandidatesSimilar(row, {
        contentSha256: peer.provenance.contentSha256,
        productOrLabel: peer.revised.productName ?? '',
        competence: peer.revised.competence,
        quantity: peer.revised.quantity,
        unitCostCents: peer.revised.unitCostCents,
        unitSalePriceCents: peer.revised.unitSalePriceCents,
      })
    })
    .map((peer) => {
      let peerOriginKey: string
      try {
        peerOriginKey = buildCanonicalRowOriginKey({
          companyId: normalizedCompanyId,
          contentSha256: peer.provenance.contentSha256,
          sheetIndex: peer.provenance.sheetIndex,
          rowNumber: peer.provenance.rowNumber,
        })
      } catch {
        peerOriginKey = ''
      }
      return {
        candidateId: formatIntraBatchCandidateId(peer.rowId),
        rowId: peer.rowId,
        rowKind: 'sales' as const,
        canonicalOriginKey: peerOriginKey,
        provenance: peer.provenance,
        productOrLabel: (peer.revised.productName ?? '').trim() || 'Ausente',
        competence: peer.revised.competence,
        quantity: peer.revised.quantity,
        unitCostCents: peer.revised.unitCostCents,
        unitSalePriceCents: peer.revised.unitSalePriceCents,
        expenseAmountCents: null,
        expensePercentBasisPoints: null,
      }
    })
    .sort((a, b) => compareUnicodeCodePoints(a.rowId, b.rowId))

  if (allSimilarRecords.length === 0 && allIntraBatchSimilarRows.length === 0) {
    return null
  }

  const maxSimilar = MIGRATION_BATCH_CONFIRMATION_LIMITS.maxSimilarCandidatesPerRow
  const intraBatchSimilarRows = allIntraBatchSimilarRows.slice(0, maxSimilar)
  const remainingSlots = Math.max(0, maxSimilar - intraBatchSimilarRows.length)
  const similarRecords = allSimilarRecords.slice(0, remainingSlots)
  const totalCandidateCount = allIntraBatchSimilarRows.length + allSimilarRecords.length
  const omittedCandidateCount = Math.max(
    0,
    totalCandidateCount - (intraBatchSimilarRows.length + similarRecords.length),
  )
  const candidateCoverage = omittedCandidateCount > 0 ? 'partial_bounded' : 'complete'

  const sourceScope: MigrationConflictSourceScope =
    allSimilarRecords.length > 0 && allIntraBatchSimilarRows.length > 0
      ? 'existing_and_intra_batch'
      : allSimilarRecords.length > 0
        ? 'existing_record'
        : 'intra_batch_cross_file'

  const candidateIds = Array.from(
    new Set([
      ...similarRecords.map((r) => formatExistingCandidateId(r.recordId)),
      ...intraBatchSimilarRows.map((r) => r.candidateId),
    ]),
  ).sort(compareUnicodeCodePoints)

  const primaryExisting = similarRecords[0] ?? allSimilarRecords[0] ?? null
  const primaryPeer = intraBatchSimilarRows[0] ?? allIntraBatchSimilarRows[0] ?? null
  const primaryTarget = primaryExisting ?? primaryPeer!

  const message =
    candidateCoverage === 'partial_bounded'
      ? `Foram encontrados ${totalCandidateCount} candidatos semelhantes, acima do limite auditável de ${maxSimilar} por linha (${omittedCandidateCount} omitido(s)). Para evitar importação silenciosa sem reconhecimento completo, confirmar como ocorrência distinta fica bloqueado; mantenha a linha em revisão, descarte/ignore ou refine produto/competência/lote para reduzir os candidatos.`
      : sourceScope === 'existing_and_intra_batch'
        ? `Linha semelhante encontrada no histórico existente ("${primaryExisting!.provenance.fileName}") e também em outro arquivo neste mesmo lote ("${primaryPeer!.provenance.fileName}"). Decida explicitamente considerando todos os candidatos exibidos.`
        : sourceScope === 'existing_record'
          ? `Linha semelhante à linha ${primaryExisting!.provenance.rowNumber} de "${primaryExisting!.provenance.fileName}" (arquivo diferente já confirmado). Escolha explicitamente se são vendas distintas, se é a mesma venda ou se fica em revisão.`
          : `Linha semelhante à linha ${primaryPeer!.provenance.rowNumber} de "${primaryPeer!.provenance.fileName}" carregada neste mesmo lote (arquivo diferente). Escolha explicitamente se são vendas distintas, se descarta ou se mantém em revisão.`

  return {
    kind: 'similar_cross_file_record',
    sourceScope,
    resolutionScope: 'per_row',
    allowedActions:
      candidateCoverage === 'partial_bounded'
        ? SIMILARITY_PARTIAL_ALLOWED_ACTIONS
        : SIMILARITY_ALLOWED_ACTIONS,
    candidateIds,
    totalCandidateCount,
    candidateCoverage,
    omittedCandidateCount,
    revisionDiffersFromExisting: doesSalesRevisionDifferFromTarget(row, primaryTarget),
    existingRecord: null,
    similarRecords,
    intraBatchSimilarRows,
    fieldComparisons: buildSalesFieldComparisonsFromTarget(row, primaryTarget),
    message,
  }
}

export function detectExpenseRowConflict(
  companyId: string,
  row: MigrationExpenseRowSubmissionInput,
  resolvedAmountCents: MoneyCents | null,
  existingRecords: readonly ExistingLegacyRecordSummary[],
  intraBatchPeers: readonly MigrationExpenseRowSubmissionInput[] = [],
  limits: MigrationLimits = DEFAULT_MIGRATION_LIMITS,
): MigrationRowConflictDetail | null {
  const normalizedCompanyId = companyId.trim()
  const originKey = buildCanonicalRowOriginKey({
    companyId: normalizedCompanyId,
    contentSha256: row.provenance.contentSha256,
    sheetIndex: row.provenance.sheetIndex,
    rowNumber: row.provenance.rowNumber,
  })

  const sameCompanyRecords = existingRecords.filter(
    (rec) => rec.companyId.trim() === normalizedCompanyId,
  )

  const exactMatch = sameCompanyRecords.find((rec) => rec.canonicalOriginKey === originKey)
  if (exactMatch) {
    const isCrossType = exactMatch.recordKind !== 'legacy_expense'
    const revisionDiffersFromExisting = doesExpenseRevisionDifferFromTarget(
      row,
      resolvedAmountCents,
      exactMatch,
    )
    const allowedActions: readonly MigrationConflictAction[] = revisionDiffersFromExisting
      ? ['keep_existing_history', 'link_existing_pending_decision']
      : ['keep_existing_history']
    return {
      kind: 'exact_origin_already_confirmed',
      sourceScope: 'existing_record',
      resolutionScope: 'per_row',
      allowedActions,
      candidateIds: [formatExistingCandidateId(exactMatch.recordId)],
      totalCandidateCount: 1,
      candidateCoverage: 'complete',
      omittedCandidateCount: 0,
      revisionDiffersFromExisting,
      existingRecord: exactMatch,
      similarRecords: [],
      intraBatchSimilarRows: [],
      fieldComparisons: buildExpenseFieldComparisonsFromTarget(row, resolvedAmountCents, exactMatch),
      message: isCrossType
        ? `Esta origem já foi confirmada em ${exactMatch.provenance.importedAt} de "${exactMatch.provenance.fileName}" como venda histórica legada (origem idêntica independente de mapeamento). Reclassificar ou gravar novamente como despesa não é permitido; mantenha o histórico existente ou deixe em revisão.`
        : revisionDiffersFromExisting
          ? `Esta despesa já foi importada em ${exactMatch.provenance.importedAt} de "${exactMatch.provenance.fileName}" (origem idêntica), mas os valores revisados diferem do histórico existente.`
          : `Esta despesa já foi importada em ${exactMatch.provenance.importedAt} de "${exactMatch.provenance.fileName}" (origem idêntica).`,
    }
  }

  const allSimilarRecords = sameCompanyRecords
    .filter(
      (rec) =>
        rec.recordKind === 'legacy_expense' &&
        areExpenseCandidatesSimilar(row, {
          contentSha256: rec.provenance.contentSha256,
          productOrLabel: rec.productOrLabel,
          competence: rec.competence,
        }),
    )
    .sort((a, b) => compareUnicodeCodePoints(a.recordId, b.recordId))

  const allIntraBatchSimilarRows: IntraBatchSimilarRowSummary[] = intraBatchPeers
    .filter((peer) => {
      if (peer.rowId === row.rowId || !isExpenseRowCompetingForConfirmation(peer)) {
        return false
      }
      return areExpenseCandidatesSimilar(row, {
        contentSha256: peer.provenance.contentSha256,
        productOrLabel: peer.revised.label,
        competence: peer.revised.competence,
      })
    })
    .map((peer) => {
      let peerOriginKey: string
      try {
        peerOriginKey = buildCanonicalRowOriginKey({
          companyId: normalizedCompanyId,
          contentSha256: peer.provenance.contentSha256,
          sheetIndex: peer.provenance.sheetIndex,
          rowNumber: peer.provenance.rowNumber,
        })
      } catch {
        peerOriginKey = ''
      }
      return {
        candidateId: formatIntraBatchCandidateId(peer.rowId),
        rowId: peer.rowId,
        rowKind: 'expense' as const,
        canonicalOriginKey: peerOriginKey,
        provenance: peer.provenance,
        productOrLabel: peer.revised.label.trim() || 'Ausente',
        competence: peer.revised.competence,
        quantity: null,
        unitCostCents: null,
        unitSalePriceCents: null,
        expenseAmountCents: resolveExpenseAmountForComparison(peer, limits),
        expensePercentBasisPoints: peer.revised.percentBasisPoints,
      }
    })
    .sort((a, b) => compareUnicodeCodePoints(a.rowId, b.rowId))

  if (allSimilarRecords.length === 0 && allIntraBatchSimilarRows.length === 0) {
    return null
  }

  const maxSimilar = MIGRATION_BATCH_CONFIRMATION_LIMITS.maxSimilarCandidatesPerRow
  const intraBatchSimilarRows = allIntraBatchSimilarRows.slice(0, maxSimilar)
  const remainingSlots = Math.max(0, maxSimilar - intraBatchSimilarRows.length)
  const similarRecords = allSimilarRecords.slice(0, remainingSlots)
  const totalCandidateCount = allIntraBatchSimilarRows.length + allSimilarRecords.length
  const omittedCandidateCount = Math.max(
    0,
    totalCandidateCount - (intraBatchSimilarRows.length + similarRecords.length),
  )
  const candidateCoverage = omittedCandidateCount > 0 ? 'partial_bounded' : 'complete'

  const sourceScope: MigrationConflictSourceScope =
    allSimilarRecords.length > 0 && allIntraBatchSimilarRows.length > 0
      ? 'existing_and_intra_batch'
      : allSimilarRecords.length > 0
        ? 'existing_record'
        : 'intra_batch_cross_file'

  const candidateIds = Array.from(
    new Set([
      ...similarRecords.map((r) => formatExistingCandidateId(r.recordId)),
      ...intraBatchSimilarRows.map((r) => r.candidateId),
    ]),
  ).sort(compareUnicodeCodePoints)

  const primaryExisting = similarRecords[0] ?? allSimilarRecords[0] ?? null
  const primaryPeer = intraBatchSimilarRows[0] ?? allIntraBatchSimilarRows[0] ?? null
  const primaryTarget = primaryExisting ?? primaryPeer!

  const message =
    candidateCoverage === 'partial_bounded'
      ? `Foram encontradas ${totalCandidateCount} despesas semelhantes, acima do limite auditável de ${maxSimilar} por linha (${omittedCandidateCount} omitida(s)). Para evitar importação silenciosa sem reconhecimento completo, confirmar como ocorrência distinta fica bloqueado; mantenha a despesa em revisão, descarte/ignore ou refine descrição/competência/lote para reduzir os candidatos.`
      : sourceScope === 'existing_and_intra_batch'
        ? `Despesa semelhante encontrada no histórico existente ("${primaryExisting!.provenance.fileName}") e também em outro arquivo neste mesmo lote ("${primaryPeer!.provenance.fileName}"). Decida explicitamente considerando todos os candidatos exibidos.`
        : sourceScope === 'existing_record'
          ? `Despesa semelhante à linha ${primaryExisting!.provenance.rowNumber} de "${primaryExisting!.provenance.fileName}" (arquivo diferente já confirmado). Escolha explicitamente como tratar esta ocorrência.`
          : `Despesa semelhante à linha ${primaryPeer!.provenance.rowNumber} de "${primaryPeer!.provenance.fileName}" carregada neste mesmo lote (arquivo diferente). Escolha explicitamente se são ocorrências distintas, se descarta ou se mantém em revisão.`

  return {
    kind: 'similar_cross_file_record',
    sourceScope,
    resolutionScope: 'per_row',
    allowedActions:
      candidateCoverage === 'partial_bounded'
        ? SIMILARITY_PARTIAL_ALLOWED_ACTIONS
        : SIMILARITY_ALLOWED_ACTIONS,
    candidateIds,
    totalCandidateCount,
    candidateCoverage,
    omittedCandidateCount,
    revisionDiffersFromExisting: doesExpenseRevisionDifferFromTarget(
      row,
      resolvedAmountCents,
      primaryTarget,
    ),
    existingRecord: null,
    similarRecords,
    intraBatchSimilarRows,
    fieldComparisons: buildExpenseFieldComparisonsFromTarget(
      row,
      resolvedAmountCents,
      primaryTarget,
    ),
    message,
  }
}

export interface ValidateRowOptions {
  readonly companyId: string
  readonly existingRecords?: readonly ExistingLegacyRecordSummary[]
  readonly intraBatchSalesPeers?: readonly MigrationSalesRowSubmissionInput[]
  readonly intraBatchExpensePeers?: readonly MigrationExpenseRowSubmissionInput[]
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
 * Valida uma linha de venda revisada para MIG-02 (CA-25 a CA-29):
 * - Preserva origem e campos originais.
 * - Exige confirmação isolada por linha/campo para custo ou preço zero.
 * - Nunca preenche quantidade ausente como 0 ou 1 nem converte custo ausente em 0.
 * - Recalcula subtotais em centavos exatos (`BigInt`) e compara com valores em cache.
 * - Valida competência contra `serverBusinessDate` confiável (sem inventar dia em `month_only`).
 * - Vincula decisões de similaridade ao conjunto exato de candidatos exibidos (`acknowledgedCandidateIds`).
 * - Tipifica operações pendentes de D-11/D-18 sem eleger política financeira.
 */
export function validateReviewedSalesRow(
  row: MigrationSalesRowSubmissionInput,
  options: ValidateRowOptions,
): ReviewedSalesRowResult {
  const limits = options.limits ?? DEFAULT_MIGRATION_LIMITS
  const existingRecords = options.existingRecords ?? []
  const intraBatchPeers = options.intraBatchSalesPeers ?? []
  const errors: MigrationFieldValidationError[] = []

  if (row.rowId.trim().length === 0) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'row',
      code: 'invalid_row_id',
      severity: 'error',
      message: 'Identificador estável da linha (rowId) não pode estar vazio.',
    })
  } else if (row.rowId.trim().length > MIGRATION_BATCH_CONFIRMATION_LIMITS.maxRowIdLength) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'row',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: `Identificador da linha excede o limite de ${MIGRATION_BATCH_CONFIRMATION_LIMITS.maxRowIdLength} caracteres.`,
    })
  }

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

  if (
    row.provenance.fileName.trim().length > MIGRATION_BATCH_CONFIRMATION_LIMITS.maxFileNameLength ||
    row.provenance.sheetName.trim().length >
      MIGRATION_BATCH_CONFIRMATION_LIMITS.maxSheetNameLength ||
    row.provenance.mappingVersion.trim().length >
      MIGRATION_BATCH_CONFIRMATION_LIMITS.maxMappingVersionLength
  ) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'row',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: 'Metadados de proveniência da linha excedem os limites de tamanho permitidos.',
    })
  }

  if (
    (row.revised.productName ?? '').trim().length >
    MIGRATION_BATCH_CONFIRMATION_LIMITS.maxFieldTextLength
  ) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'productName',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: `Descrição do produto excede o limite de ${MIGRATION_BATCH_CONFIRMATION_LIMITS.maxFieldTextLength} caracteres.`,
    })
  }

  if (
    (row.revised.notes ?? '').length > MIGRATION_BATCH_CONFIRMATION_LIMITS.maxNotesLength
  ) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'row',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: `Observação da linha excede o limite de ${MIGRATION_BATCH_CONFIRMATION_LIMITS.maxNotesLength} caracteres.`,
    })
  }

  if (
    (row.conflictResolution?.acknowledgedCandidateIds?.length ?? 0) >
    MIGRATION_BATCH_CONFIRMATION_LIMITS.maxAcknowledgedCandidatesPerRow
  ) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'conflictResolution',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: 'Lista de candidatos reconhecidos excede o limite permitido.',
    })
  }

  const wasRevisedByUser = wasSalesRowRevised(row)
  const conflict =
    canonicalOriginKey.length > 0
      ? detectSalesRowConflict(options.companyId, row, existingRecords, intraBatchPeers)
      : null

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
  // D-11: custo ausente só vale por escolha explícita; ausente nunca é zero.
  const absentCostFlag = row.revised.zeroConfirmations.unitCostAbsentConfirmed === true
  const hasConfirmedAbsentCost = costCheck.ok && costCheck.cents === null && absentCostFlag
  const hasConfirmedZeroSalePrice =
    priceCheck.ok &&
    priceCheck.cents === 0 &&
    row.revised.zeroConfirmations.unitSalePriceZeroConfirmed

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
          'Vínculo de "operação em andamento" com aquisição operacional não está disponível nesta etapa. Mantenha a linha em revisão ou fora da seleção.',
      })
    }
  }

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
      hasConfirmedAbsentCost,
      hasConfirmedZeroSalePrice,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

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
          'Revisão ou vínculo sobre registro legado já confirmado não está disponível nesta etapa.',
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
          'Os valores revisados diferem do histórico já confirmado para a mesma origem. Escolha manter o histórico existente.',
      })
    }

    return {
      rowId: row.rowId,
      canonicalOriginKey,
      selected: true,
      disposition: row.disposition,
      reviewState:
        errors.some(
          (e) =>
            e.code === 'pending_decision_scope' ||
            e.code === 'same_origin_revision_pending_decision',
        )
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
      hasConfirmedAbsentCost,
      hasConfirmedZeroSalePrice,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

  if (conflict?.kind === 'similar_cross_file_record' && row.disposition === 'confirm_legacy_sale') {
    const resolution = row.conflictResolution
    const action = resolution?.action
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
          'Vínculo ou mesclagem com registro existente não está disponível nesta etapa.',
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
    } else if (
      action === 'import_as_distinct_occurrence' &&
      conflict.candidateCoverage === 'partial_bounded'
    ) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'conflictResolution',
        code: 'similarity_candidates_partial_coverage',
        severity: 'error',
        message:
          `Há ${conflict.totalCandidateCount ?? conflict.candidateIds.length} candidatos semelhantes (acima do limite auditável de ${MIGRATION_BATCH_CONFIRMATION_LIMITS.maxSimilarCandidatesPerRow}). Confirmar como ocorrência distinta fica bloqueado sem cobertura completa; mantenha em revisão, descarte/ignore ou refine produto/competência/lote.`,
      })
    } else if (
      (action === 'import_as_distinct_occurrence' || action === 'discard_as_same_record') &&
      !hasAcknowledgedAllCandidates(resolution?.acknowledgedCandidateIds, conflict.candidateIds)
    ) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'conflictResolution',
        code: 'conflict_candidates_changed',
        severity: 'error',
        message:
          'A decisão de conflito precisa reconhecer todos os candidatos semelhantes atualmente exibidos na revisão (acknowledgedCandidateIds). Revise o conjunto atualizado.',
      })
    } else if (
      action === 'keep_in_review_decide_later' &&
      resolution?.acknowledgedCandidateIds !== undefined &&
      !hasAcknowledgedAllCandidates(resolution.acknowledgedCandidateIds, conflict.candidateIds)
    ) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'conflictResolution',
        code: 'conflict_candidates_changed',
        severity: 'error',
        message:
          'O conjunto de candidatos semelhantes mudou desde a última revisão. Atualize a revisão.',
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
        hasConfirmedAbsentCost,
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
        hasConfirmedAbsentCost,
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
      hasConfirmedAbsentCost,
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
      hasConfirmedAbsentCost,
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
      hasConfirmedAbsentCost,
      hasConfirmedZeroSalePrice,
      conflict,
      fieldErrors: errors,
      effects: baseNoOperationalEffects,
    }
  }

  // Regras obrigatórias para confirmar como venda histórica legada (`confirm_legacy_sale`)
  const productTrimmed = (row.revised.productName ?? '').trim()
  if (productTrimmed.length === 0 || normalizeTextToken(productTrimmed).length === 0) {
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
      if (!absentCostFlag) {
        errors.push({
          rowId: row.rowId,
          rowKind: 'sales',
          field: 'unitCostCents',
          code: 'missing_unit_cost_blocks_confirmation',
          severity: 'error',
          message:
            'Custo unitário não informado. Preencha o custo ou escolha "Não sei quanto custou".',
        })
      } else if (row.revised.zeroConfirmations.unitCostZeroConfirmed) {
        errors.push({
          rowId: row.rowId,
          rowKind: 'sales',
          field: 'unitCostCents',
          code: 'cost_absent_and_zero_confirmed_exclusive',
          severity: 'error',
          message:
            'Custo ausente e custo zero confirmado não podem valer ao mesmo tempo. Escolha só um.',
        })
      }
    } else {
      if (absentCostFlag) {
        errors.push({
          rowId: row.rowId,
          rowKind: 'sales',
          field: 'unitCostCents',
          code: 'cost_absent_conflicts_with_value',
          severity: 'error',
          message:
            'A linha tem custo preenchido e também está marcada como custo desconhecido. Limpe o custo ou desfaça a marca.',
        })
      }
      if (costCheck.cents === 0 && !row.revised.zeroConfirmations.unitCostZeroConfirmed) {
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

  // D-11: o custo total que a planilha informa é ignorado quando a pessoa declara custo ausente.
  // Total informado zero ou ausente não exige ciência. Reaproveita subtotalDivergenceConfirmed.
  if (
    hasConfirmedAbsentCost &&
    (row.original.informedTotalCostCents ?? 0) > 0 &&
    !row.revised.subtotalDivergenceConfirmed
  ) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'sales',
      field: 'subtotals',
      code: 'absent_cost_ignores_informed_total',
      severity: 'error',
      message:
        'A planilha informa um custo total para esta venda, mas ela será confirmada sem custo e esse total será ignorado. Confirme que está ciente.',
    })
  }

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
  } else if (
    errors.some(
      (e) =>
        e.code === 'similarity_conflict_unresolved' ||
        e.code === 'similarity_candidates_partial_coverage' ||
        e.code === 'conflict_candidates_changed' ||
        e.code === 'invalid_conflict_action',
    )
  ) {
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
    hasConfirmedAbsentCost,
    hasConfirmedZeroSalePrice,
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

/**
 * Valida uma linha de despesa revisada para MIG-02 (CA-30 + D-11/D-18):
 * - Rejeita linhas de controle / relatório final como despesa.
 * - Garante 1 único registro por despesa mesmo quando % e R$ constam na planilha.
 * - Exige aceite explícito por despesa e confirmação de divergência/zero.
 * - Não cria desembolso de caixa (`cashImpactStatus = 'not_paid_not_cash'`).
 * - Detecta similaridade contra registros existentes e contra despesas de outros
 *   arquivos no mesmo lote, exigindo `acknowledgedCandidateIds`.
 * - Bloqueia com `pending_decision_scope` escopos operacionais pendentes de D-11/D-18.
 */
export function validateReviewedExpenseRow(
  row: MigrationExpenseRowSubmissionInput,
  options: ValidateRowOptions,
): ReviewedExpenseRowResult {
  const limits = options.limits ?? DEFAULT_MIGRATION_LIMITS
  const existingRecords = options.existingRecords ?? []
  const intraBatchPeers = options.intraBatchExpensePeers ?? []
  const errors: MigrationFieldValidationError[] = []

  if (row.rowId.trim().length === 0) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'row',
      code: 'invalid_row_id',
      severity: 'error',
      message: 'Identificador estável da despesa (rowId) não pode estar vazio.',
    })
  } else if (row.rowId.trim().length > MIGRATION_BATCH_CONFIRMATION_LIMITS.maxRowIdLength) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'row',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: `Identificador da despesa excede o limite de ${MIGRATION_BATCH_CONFIRMATION_LIMITS.maxRowIdLength} caracteres.`,
    })
  }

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

  if (
    row.provenance.fileName.trim().length > MIGRATION_BATCH_CONFIRMATION_LIMITS.maxFileNameLength ||
    row.provenance.sheetName.trim().length >
      MIGRATION_BATCH_CONFIRMATION_LIMITS.maxSheetNameLength ||
    row.provenance.mappingVersion.trim().length >
      MIGRATION_BATCH_CONFIRMATION_LIMITS.maxMappingVersionLength
  ) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'row',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: 'Metadados de proveniência da despesa excedem os limites de tamanho permitidos.',
    })
  }

  if (
    row.revised.label.trim().length > MIGRATION_BATCH_CONFIRMATION_LIMITS.maxFieldTextLength
  ) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'label',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: `Descrição da despesa excede o limite de ${MIGRATION_BATCH_CONFIRMATION_LIMITS.maxFieldTextLength} caracteres.`,
    })
  }

  if (
    (row.revised.notes ?? '').length > MIGRATION_BATCH_CONFIRMATION_LIMITS.maxNotesLength
  ) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'row',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: `Observação da despesa excede o limite de ${MIGRATION_BATCH_CONFIRMATION_LIMITS.maxNotesLength} caracteres.`,
    })
  }

  if (
    (row.conflictResolution?.acknowledgedCandidateIds?.length ?? 0) >
    MIGRATION_BATCH_CONFIRMATION_LIMITS.maxAcknowledgedCandidatesPerRow
  ) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'conflictResolution',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: 'Lista de candidatos reconhecidos excede o limite permitido.',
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
      ? detectExpenseRowConflict(
          options.companyId,
          row,
          resolvedAmountCents,
          existingRecords,
          intraBatchPeers,
          limits,
        )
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
          'Revisão ou vínculo sobre despesa legada já confirmada não está disponível nesta etapa.',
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
        errors.some(
          (e) =>
            e.code === 'pending_decision_scope' ||
            e.code === 'same_origin_revision_pending_decision',
        )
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

  if (conflict?.kind === 'similar_cross_file_record' && row.disposition === 'confirm_legacy_expense') {
    const resolution = row.conflictResolution
    const action = resolution?.action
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
          'Vínculo ou mesclagem de despesa com registro existente não está disponível nesta etapa.',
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
    } else if (
      action === 'import_as_distinct_occurrence' &&
      conflict.candidateCoverage === 'partial_bounded'
    ) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'conflictResolution',
        code: 'similarity_candidates_partial_coverage',
        severity: 'error',
        message:
          `Há ${conflict.totalCandidateCount ?? conflict.candidateIds.length} despesas semelhantes (acima do limite auditável de ${MIGRATION_BATCH_CONFIRMATION_LIMITS.maxSimilarCandidatesPerRow}). Confirmar como ocorrência distinta fica bloqueado sem cobertura completa; mantenha em revisão, descarte/ignore ou refine descrição/competência/lote.`,
      })
    } else if (
      (action === 'import_as_distinct_occurrence' || action === 'discard_as_same_record') &&
      !hasAcknowledgedAllCandidates(resolution?.acknowledgedCandidateIds, conflict.candidateIds)
    ) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'conflictResolution',
        code: 'conflict_candidates_changed',
        severity: 'error',
        message:
          'A decisão de conflito da despesa precisa reconhecer todos os candidatos semelhantes atualmente exibidos na revisão (acknowledgedCandidateIds).',
      })
    } else if (
      action === 'keep_in_review_decide_later' &&
      resolution?.acknowledgedCandidateIds !== undefined &&
      !hasAcknowledgedAllCandidates(resolution.acknowledgedCandidateIds, conflict.candidateIds)
    ) {
      errors.push({
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'conflictResolution',
        code: 'conflict_candidates_changed',
        severity: 'error',
        message: 'O conjunto de despesas semelhantes mudou desde a última revisão. Atualize a revisão.',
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
        'Vincular despesa legada a negociação operacional ou abater no lucro operacional consolidado não está disponível nesta etapa.',
    })
  }

  if (
    row.revised.label.trim().length === 0 ||
    normalizeTextToken(row.revised.label).length === 0
  ) {
    errors.push({
      rowId: row.rowId,
      rowKind: 'expense',
      field: 'label',
      code: 'missing_expense_label',
      severity: 'error',
      message: 'Informe a descrição da despesa antes de confirmar.',
    })
  }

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
    errors.some(
      (e) =>
        e.code === 'similarity_conflict_unresolved' ||
        e.code === 'similarity_candidates_partial_coverage' ||
        e.code === 'conflict_candidates_changed' ||
        e.code === 'invalid_conflict_action',
    )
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

function canonicalizeProvenance(p: PreparedProvenance): Record<string, unknown> {
  return {
    fileName: p.fileName,
    contentSha256: p.contentSha256.trim().toLowerCase(),
    sheetName: p.sheetName,
    sheetIndex: p.sheetIndex,
    rowNumber: p.rowNumber,
    mappingVersion: p.mappingVersion,
    preparedAt: p.preparedAt,
  }
}

function canonicalizeAuditFile(f: MigrationAuditFileEntry): Record<string, unknown> {
  return {
    fileName: f.fileName,
    contentSha256: f.contentSha256.trim().toLowerCase(),
    sheetName: f.sheetName,
    sheetIndex: f.sheetIndex,
    mappingVersion: f.mappingVersion,
    preparedAt: f.preparedAt,
  }
}

function canonicalizeCompetence(c: LegacyBusinessDate): Record<string, unknown> {
  return {
    precision: c.precision,
    businessDate: c.businessDate,
    competenceYear: c.competenceYear,
    competenceMonth: c.competenceMonth,
  }
}

function canonicalizeIssues(
  issues: readonly { readonly code: string; readonly severity: string; readonly message: string }[],
): readonly Record<string, unknown>[] {
  return [...issues]
    .map((issue) => ({
      code: issue.code,
      severity: issue.severity,
      message: issue.message,
    }))
    .sort((a, b) =>
      compareUnicodeCodePoints(
        `${a.code}::${a.severity}::${a.message}`,
        `${b.code}::${b.severity}::${b.message}`,
      ),
    )
}

function canonicalizeConflictResolution(
  resolution: MigrationSalesRowSubmissionInput['conflictResolution'],
): Record<string, unknown> | null {
  if (!resolution) {
    return null
  }
  return {
    action: resolution.action,
    targetExistingRecordId: resolution.targetExistingRecordId ?? null,
    acknowledgedCandidateIds: resolution.acknowledgedCandidateIds
      ? [...resolution.acknowledgedCandidateIds]
          .map((id) => id.trim())
          .sort(compareUnicodeCodePoints)
      : null,
    note: resolution.note ?? null,
  }
}

function canonicalizeSalesRowForContentHash(
  row: MigrationSalesRowSubmissionInput,
): Record<string, unknown> {
  return {
    rowId: row.rowId,
    selected: row.selected,
    disposition: row.disposition,
    provenance: canonicalizeProvenance(row.provenance),
    original: {
      rawProductName: row.original.rawProductName,
      normalizedProductName: row.original.normalizedProductName,
      isNumericProductName: row.original.isNumericProductName,
      rawQuantity: row.original.rawQuantity,
      quantity: row.original.quantity,
      rawUnitCost: row.original.rawUnitCost,
      unitCostCents: row.original.unitCostCents,
      isExplicitZeroCost: row.original.isExplicitZeroCost,
      rawUnitSalePrice: row.original.rawUnitSalePrice,
      unitSalePriceCents: row.original.unitSalePriceCents,
      isExplicitZeroSalePrice: row.original.isExplicitZeroSalePrice,
      informedTotalCostCents: row.original.informedTotalCostCents,
      informedTotalCostSource: row.original.informedTotalCostSource,
      informedTotalRevenueCents: row.original.informedTotalRevenueCents,
      informedTotalRevenueSource: row.original.informedTotalRevenueSource,
      suggestedCompetence: canonicalizeCompetence(row.original.suggestedCompetence),
      originalIssues: canonicalizeIssues(row.original.originalIssues),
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
        // Só entra na forma canônica quando verdadeira: pedidos antigos mantêm o mesmo hash.
        ...(row.revised.zeroConfirmations.unitCostAbsentConfirmed === true
          ? { unitCostAbsentConfirmed: true }
          : {}),
      },
      subtotalDivergenceConfirmed: row.revised.subtotalDivergenceConfirmed,
      competence: canonicalizeCompetence(row.revised.competence),
      notes: row.revised.notes ?? null,
    },
    conflictResolution: canonicalizeConflictResolution(row.conflictResolution),
    ongoingAcquisitionRef: row.ongoingAcquisitionRef
      ? {
          acquisitionId: row.ongoingAcquisitionRef.acquisitionId,
          expectedVersion: row.ongoingAcquisitionRef.expectedVersion ?? null,
          note: row.ongoingAcquisitionRef.note ?? null,
        }
      : null,
  }
}

function canonicalizeExpenseRowForContentHash(
  row: MigrationExpenseRowSubmissionInput,
): Record<string, unknown> {
  return {
    rowId: row.rowId,
    selected: row.selected,
    disposition: row.disposition,
    provenance: canonicalizeProvenance(row.provenance),
    original: {
      label: row.original.label,
      sourceRowKind: row.original.sourceRowKind,
      percentBasisPoints: row.original.percentBasisPoints,
      rawPercentText: row.original.rawPercentText,
      baseCents: row.original.baseCents,
      calculatedAmountCents: row.original.calculatedAmountCents,
      informedAmountCents: row.original.informedAmountCents,
      informedAmountSource: row.original.informedAmountSource,
      divergenceCents: row.original.divergenceCents,
      hasFormula: row.original.hasFormula,
      originalIssues: canonicalizeIssues(row.original.originalIssues),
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
      competence: canonicalizeCompetence(row.revised.competence),
      scopeRequest: row.revised.scopeRequest,
      notes: row.revised.notes ?? null,
    },
    conflictResolution: canonicalizeConflictResolution(row.conflictResolution),
  }
}

function buildCanonicalContentObject(input: ReviewMigrationBatchInput): Record<string, unknown> {
  const sortedAuditFiles = [...input.auditFiles]
    .map(canonicalizeAuditFile)
    .sort((a, b) =>
      compareUnicodeCodePoints(
        `${String(a.contentSha256)}::${String(a.sheetIndex)}::${String(a.fileName)}::${String(a.sheetName)}::${String(a.mappingVersion)}::${String(a.preparedAt)}`,
        `${String(b.contentSha256)}::${String(b.sheetIndex)}::${String(b.fileName)}::${String(b.sheetName)}::${String(b.mappingVersion)}::${String(b.preparedAt)}`,
      ),
    )

  const sortedSales = [...input.salesRows]
    .map(canonicalizeSalesRowForContentHash)
    .sort((a, b) => compareUnicodeCodePoints(String(a.rowId), String(b.rowId)))

  const sortedExpenses = [...input.expenseRows]
    .map(canonicalizeExpenseRowForContentHash)
    .sort((a, b) => compareUnicodeCodePoints(String(a.rowId), String(b.rowId)))

  return {
    contractVersion: MIGRATION_CONFIRMATION_HASH_CONTRACT_TAG,
    companyId: input.companyId.trim(),
    unselectedCandidateRowsCount: input.unselectedCandidateRowsCount ?? 0,
    auditFiles: sortedAuditFiles,
    salesRows: sortedSales,
    expenseRows: sortedExpenses,
  }
}

/**
 * Serialização canônica completa do conteúdo validado do lote (P1.1).
 *
 * Vincula `auditFiles`, `provenance` completa (incluindo `fileName`, `sheetName`,
 * `mappingVersion`, `preparedAt`), `original` completo (incluindo totais informados/cache
 * e `sourceRowKind`), `revised`, seleção, disposições e decisões de conflito com
 * `acknowledgedCandidateIds`, em JSON compacto com chaves ordenadas por code point
 * Unicode (paridade bit-a-bit com PostgreSQL `internal.canonical_json_text`).
 */
export function serializeCanonicalMigrationBatch(input: ReviewMigrationBatchInput): string {
  return canonicalJsonStringify(buildCanonicalContentObject(input))
}

/**
 * Calcula o hash SHA-256 canônico do conteúdo validado (`contentHash`).
 */
export async function computeMigrationContentHash(
  input: ReviewMigrationBatchInput,
): Promise<string> {
  const canonical = serializeCanonicalMigrationBatch(input)
  return computeSha256Hex(new TextEncoder().encode(canonical))
}

/**
 * Serialização canônica do pedido de comando idempotente (`confirm_migration_batch`),
 * combinando o conteúdo completo validado com `expectedReviewVersion` e
 * `userConfirmedEffect`.
 */
export function serializeCanonicalCommandRequest(input: ConfirmMigrationBatchInput): string {
  return canonicalJsonStringify({
    commandType: 'confirm_migration_batch' as const,
    expectedReviewVersion: input.expectedReviewVersion.trim().toLowerCase(),
    userConfirmedEffect: input.userConfirmedEffect,
    content: buildCanonicalContentObject(input),
  })
}

/**
 * Calcula o `requestHash` SHA-256 usado pela tabela de idempotência do servidor.
 *
 * Separado tanto da chave canônica anti-duplicata (`CanonicalRowOrigin`) quanto do
 * `reviewContextHash` server-side: no retry de um comando já confirmado, o servidor
 * compara este hash puro do pedido antes de reler o estado pós-commit do banco.
 */
export async function computeMigrationCommandRequestHash(
  input: ConfirmMigrationBatchInput,
): Promise<string> {
  const canonical = serializeCanonicalCommandRequest(input)
  return computeSha256Hex(new TextEncoder().encode(canonical))
}

function canonicalizeConflictForServerContext(
  conflict: MigrationRowConflictDetail | null,
): Record<string, unknown> | null {
  if (!conflict) {
    return null
  }
  return {
    kind: conflict.kind,
    sourceScope: conflict.sourceScope,
    candidateIds: [...conflict.candidateIds].sort(compareUnicodeCodePoints),
    totalCandidateCount: conflict.totalCandidateCount ?? conflict.candidateIds.length,
    candidateCoverage: conflict.candidateCoverage ?? 'complete',
    revisionDiffersFromExisting: conflict.revisionDiffersFromExisting,
    existingRecord: conflict.existingRecord
      ? {
          recordId: conflict.existingRecord.recordId,
          recordKind: conflict.existingRecord.recordKind,
          canonicalOriginKey: conflict.existingRecord.canonicalOriginKey,
          productOrLabel: conflict.existingRecord.productOrLabel,
          competence: canonicalizeCompetence(conflict.existingRecord.competence),
          quantity: conflict.existingRecord.quantity,
          unitCostCents: conflict.existingRecord.unitCostCents,
          unitSalePriceCents: conflict.existingRecord.unitSalePriceCents,
          expenseAmountCents: conflict.existingRecord.expenseAmountCents,
          expensePercentBasisPoints: conflict.existingRecord.expensePercentBasisPoints,
        }
      : null,
  }
}

/**
 * Calcula o hash SHA-256 do contexto confiável server-side apresentado na revisão
 * (`serverBusinessDate`, `serverTimezone` e conflitos/candidatos efetivamente vistos).
 */
export async function computeMigrationReviewContextHash(params: {
  readonly companyId: string
  readonly serverBusinessDate: string | null
  readonly serverTimezone: string | null
  readonly salesRows: readonly ReviewedSalesRowResult[]
  readonly expenseRows: readonly ReviewedExpenseRowResult[]
}): Promise<string> {
  const canonicalContext = canonicalJsonStringify({
    contractVersion: MIGRATION_CONFIRMATION_HASH_CONTRACT_TAG,
    companyId: params.companyId.trim(),
    serverBusinessDate: params.serverBusinessDate,
    serverTimezone: params.serverTimezone,
    salesContexts: [...params.salesRows]
      .sort((a, b) => compareUnicodeCodePoints(a.rowId, b.rowId))
      .map((row) => ({
        rowId: row.rowId,
        canonicalOriginKey: row.canonicalOriginKey,
        conflict: canonicalizeConflictForServerContext(row.conflict),
      })),
    expenseContexts: [...params.expenseRows]
      .sort((a, b) => compareUnicodeCodePoints(a.rowId, b.rowId))
      .map((row) => ({
        rowId: row.rowId,
        canonicalOriginKey: row.canonicalOriginKey,
        conflict: canonicalizeConflictForServerContext(row.conflict),
      })),
  })
  return computeSha256Hex(new TextEncoder().encode(canonicalContext))
}

export function composeMigrationReviewVersion(
  contentHash: string,
  reviewContextHash: string,
): string {
  return `${contentHash.trim().toLowerCase()}.${reviewContextHash.trim().toLowerCase()}`
}

export function parseMigrationReviewVersion(
  reviewVersion: string,
): { readonly contentHash: string; readonly reviewContextHash: string } | null {
  const match = REVIEW_VERSION_REGEX.exec(reviewVersion.trim())
  if (!match) {
    return null
  }
  return {
    contentHash: match[1]!.toLowerCase(),
    reviewContextHash: match[2]!.toLowerCase(),
  }
}

/**
 * Verifica localmente (sem chamada ao banco) se o conteúdo atual do rascunho ainda
 * corresponde ao `contentHash` embutido em `expectedReviewVersion`.
 * Qualquer alteração em seleção, valores revisados, originais, proveniência ou
 * `auditFiles` retorna `false`, invalidando imediatamente o pré-voo na UI.
 */
export async function isReviewVersionValidForContent(
  expectedReviewVersion: string,
  currentInput: ReviewMigrationBatchInput,
): Promise<boolean> {
  const parsed = parseMigrationReviewVersion(expectedReviewVersion)
  if (!parsed) {
    return false
  }
  const actualContentHash = await computeMigrationContentHash(currentInput)
  return actualContentHash === parsed.contentHash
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
  salesConfirmedAbsentCostCount: number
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
    salesConfirmedAbsentCostCount: 0,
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

/**
 * Executa a etapa 1 (pré-voo / revisão completa) sob contexto confiável server-side:
 * - Valida escopo de empresa, unicidade de `rowId` e duplicação intra-lote de mesma origem.
 * - Valida cada linha de venda e cada despesa com erros estáveis por `rowId` e `field`.
 * - Classifica conflitos de origem idêntica e similaridade tanto contra `existingRecords`
 *   quanto entre arquivos diferentes carregados conjuntamente no mesmo lote (P1.3).
 * - Calcula `contentHash`, `reviewContextHash` e `reviewVersion` separados (P1.1).
 * - Calcula o resumo de efeitos por competência (`byCompetence`) em `AggregateMoneyCents` (`bigint`).
 */
export async function evaluateMigrationBatchReview(
  input: ReviewMigrationBatchInput,
  serverContext: MigrationServerValidationContext = {},
): Promise<ReviewMigrationBatchResult> {
  const batchErrors: MigrationFieldValidationError[] = []
  const normalizedCompanyId = input.companyId.trim()
  const resolvedServerBusinessDate = serverContext.serverBusinessDate ?? null
  const resolvedServerTimezone = serverContext.serverTimezone ?? null
  const batchLimits: MigrationBatchConfirmationLimits = MIGRATION_BATCH_CONFIRMATION_LIMITS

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

  if (input.salesRows.length > batchLimits.maxSalesRowsPerBatch) {
    batchErrors.push({
      rowId: null,
      rowKind: 'batch',
      field: 'batch',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: `Lote excede o limite de ${batchLimits.maxSalesRowsPerBatch} linhas de venda por revisão/confirmação.`,
    })
  }
  if (input.expenseRows.length > batchLimits.maxExpenseRowsPerBatch) {
    batchErrors.push({
      rowId: null,
      rowKind: 'batch',
      field: 'batch',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: `Lote excede o limite de ${batchLimits.maxExpenseRowsPerBatch} despesas por revisão/confirmação.`,
    })
  }
  if (input.auditFiles.length > batchLimits.maxAuditFilesPerBatch) {
    batchErrors.push({
      rowId: null,
      rowKind: 'batch',
      field: 'batch',
      code: 'batch_limit_exceeded',
      severity: 'error',
      message: `Lote excede o limite de ${batchLimits.maxAuditFilesPerBatch} arquivos de auditoria por confirmação.`,
    })
  }

  const unexpectedKeys = findUnexpectedMigrationPayloadKeys(input)
  if (unexpectedKeys.length > 0) {
    batchErrors.push({
      rowId: null,
      rowKind: 'batch',
      field: 'batch',
      code: 'unexpected_payload_fields',
      severity: 'error',
      message: `Payload contém campos fora do contrato canônico MIG-02: ${unexpectedKeys.slice(0, 5).join(', ')}.`,
    })
  }

  // Pré-indexação O(N + M) para busca de candidatos sem varredura quadrática
  const existingByOrigin = new Map<string, ExistingLegacyRecordSummary>()
  const existingSalesByToken = new Map<string, ExistingLegacyRecordSummary[]>()
  const existingExpensesByToken = new Map<string, ExistingLegacyRecordSummary[]>()

  for (const rec of serverContext.existingRecords ?? []) {
    if (rec.companyId.trim() !== normalizedCompanyId) {
      continue
    }
    existingByOrigin.set(rec.canonicalOriginKey, rec)
    const token = normalizeTextToken(rec.productOrLabel)
    if (token.length === 0) {
      continue
    }
    const targetMap = rec.recordKind === 'legacy_sale' ? existingSalesByToken : existingExpensesByToken
    const list = targetMap.get(token)
    if (list) {
      list.push(rec)
    } else {
      targetMap.set(token, [rec])
    }
  }

  const competingSalesByToken = new Map<string, MigrationSalesRowSubmissionInput[]>()
  for (const row of input.salesRows) {
    if (!isSalesRowCompetingForConfirmation(row)) {
      continue
    }
    const token = normalizeTextToken(row.revised.productName ?? '')
    if (token.length === 0) {
      continue
    }
    const list = competingSalesByToken.get(token)
    if (list) {
      list.push(row)
    } else {
      competingSalesByToken.set(token, [row])
    }
  }

  const competingExpensesByToken = new Map<string, MigrationExpenseRowSubmissionInput[]>()
  for (const row of input.expenseRows) {
    if (!isExpenseRowCompetingForConfirmation(row)) {
      continue
    }
    const token = normalizeTextToken(row.revised.label)
    if (token.length === 0) {
      continue
    }
    const list = competingExpensesByToken.get(token)
    if (list) {
      list.push(row)
    } else {
      competingExpensesByToken.set(token, [row])
    }
  }

  const reviewedSalesRows = input.salesRows.map((row) => {
    let originKey: string
    try {
      originKey = buildCanonicalRowOriginKey({
        companyId: normalizedCompanyId,
        contentSha256: row.provenance.contentSha256,
        sheetIndex: row.provenance.sheetIndex,
        rowNumber: row.provenance.rowNumber,
      })
    } catch {
      originKey = ''
    }
    const token = normalizeTextToken(row.revised.productName ?? '')
    const exactCandidate = originKey.length > 0 ? existingByOrigin.get(originKey) : undefined
    const similarCandidates = token.length > 0 ? (existingSalesByToken.get(token) ?? []) : []
    const scopedExisting = exactCandidate
      ? similarCandidates.some((c) => c.recordId === exactCandidate.recordId)
        ? similarCandidates
        : [exactCandidate, ...similarCandidates]
      : similarCandidates
    const scopedPeers = token.length > 0 ? (competingSalesByToken.get(token) ?? []) : []

    return validateReviewedSalesRow(row, {
      companyId: normalizedCompanyId,
      existingRecords: scopedExisting,
      intraBatchSalesPeers: scopedPeers,
      serverBusinessDate: resolvedServerBusinessDate,
      limits: serverContext.limits,
    })
  })

  const reviewedExpenseRows = input.expenseRows.map((row) => {
    let originKey: string
    try {
      originKey = buildCanonicalRowOriginKey({
        companyId: normalizedCompanyId,
        contentSha256: row.provenance.contentSha256,
        sheetIndex: row.provenance.sheetIndex,
        rowNumber: row.provenance.rowNumber,
      })
    } catch {
      originKey = ''
    }
    const token = normalizeTextToken(row.revised.label)
    const exactCandidate = originKey.length > 0 ? existingByOrigin.get(originKey) : undefined
    const similarCandidates = token.length > 0 ? (existingExpensesByToken.get(token) ?? []) : []
    const scopedExisting = exactCandidate
      ? similarCandidates.some((c) => c.recordId === exactCandidate.recordId)
        ? similarCandidates
        : [exactCandidate, ...similarCandidates]
      : similarCandidates
    const scopedPeers = token.length > 0 ? (competingExpensesByToken.get(token) ?? []) : []

    return validateReviewedExpenseRow(row, {
      companyId: normalizedCompanyId,
      existingRecords: scopedExisting,
      intraBatchExpensePeers: scopedPeers,
      serverBusinessDate: resolvedServerBusinessDate,
      limits: serverContext.limits,
    })
  })

  // Detecta rowId repetido no lote (P1.2: impede ambiguidade de correspondência por identidade)
  const seenRowIds = new Set<string>()
  const duplicateRowIdErrorsByIndexSales = new Map<number, MigrationFieldValidationError>()
  const duplicateRowIdErrorsByIndexExpense = new Map<number, MigrationFieldValidationError>()

  input.salesRows.forEach((row, idx) => {
    const trimmed = row.rowId.trim()
    if (trimmed.length === 0) {
      return
    }
    if (seenRowIds.has(trimmed)) {
      duplicateRowIdErrorsByIndexSales.set(idx, {
        rowId: row.rowId,
        rowKind: 'sales',
        field: 'row',
        code: 'duplicate_row_id_in_batch',
        severity: 'error',
        message: `Identificador de linha duplicado no lote ("${row.rowId}"). Cada linha precisa de rowId único.`,
      })
    } else {
      seenRowIds.add(trimmed)
    }
  })

  input.expenseRows.forEach((row, idx) => {
    const trimmed = row.rowId.trim()
    if (trimmed.length === 0) {
      return
    }
    if (seenRowIds.has(trimmed)) {
      duplicateRowIdErrorsByIndexExpense.set(idx, {
        rowId: row.rowId,
        rowKind: 'expense',
        field: 'row',
        code: 'duplicate_row_id_in_batch',
        severity: 'error',
        message: `Identificador de despesa duplicado no lote ("${row.rowId}"). Cada linha precisa de rowId único.`,
      })
    } else {
      seenRowIds.add(trimmed)
    }
  })

  // Detecta duplicação intra-lote de mesma identidade canônica anti-duplicata (empresa + hash + aba + linha)
  const seenOrigins = new Map<string, string>()
  const duplicateOriginErrorsByIndexSales = new Map<number, MigrationFieldValidationError>()
  const duplicateOriginErrorsByIndexExpense = new Map<number, MigrationFieldValidationError>()

  reviewedSalesRows.forEach((row, idx) => {
    if (!row.selected || row.canonicalOriginKey.length === 0) {
      return
    }
    const previousRowId = seenOrigins.get(row.canonicalOriginKey)
    if (previousRowId) {
      duplicateOriginErrorsByIndexSales.set(idx, {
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
  })

  reviewedExpenseRows.forEach((row, idx) => {
    if (!row.selected || row.canonicalOriginKey.length === 0) {
      return
    }
    const previousRowId = seenOrigins.get(row.canonicalOriginKey)
    if (previousRowId) {
      duplicateOriginErrorsByIndexExpense.set(idx, {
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
  })

  const finalSalesRows = reviewedSalesRows.map((row, idx) => {
    const extra: MigrationFieldValidationError[] = []
    const dupIdErr = duplicateRowIdErrorsByIndexSales.get(idx)
    if (dupIdErr) {
      extra.push(dupIdErr)
    }
    const dupOrigErr = duplicateOriginErrorsByIndexSales.get(idx)
    if (dupOrigErr) {
      extra.push(dupOrigErr)
    }
    if (extra.length === 0) {
      return row
    }
    return {
      ...row,
      reviewState: 'validation_error' as const,
      fieldErrors: [...row.fieldErrors, ...extra],
      effects: { ...row.effects, affectsLegacyHistory: false },
    }
  })

  const finalExpenseRows = reviewedExpenseRows.map((row, idx) => {
    const extra: MigrationFieldValidationError[] = []
    const dupIdErr = duplicateRowIdErrorsByIndexExpense.get(idx)
    if (dupIdErr) {
      extra.push(dupIdErr)
    }
    const dupOrigErr = duplicateOriginErrorsByIndexExpense.get(idx)
    if (dupOrigErr) {
      extra.push(dupOrigErr)
    }
    if (extra.length === 0) {
      return row
    }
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
  let confirmedAbsentCostCount = 0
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
      if (evaluated.hasConfirmedAbsentCost) {
        confirmedAbsentCostCount += 1
        bucket.salesConfirmedAbsentCostCount += 1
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
      return compareUnicodeCodePoints(a.competenceKey, b.competenceKey)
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
    confirmedAbsentCostCount,
    totalSalesCostAggregateCents,
    totalSalesRevenueAggregateCents,
    totalSalesQuantity,
    totalExpensesAggregateCents,
    byCompetence,
    nonEffects: MIGRATION_LEGACY_NON_EFFECTS,
  }

  const hasBlockingFieldErrors = allFieldErrors.some((e) => e.severity === 'error')
  const canConfirm = batchErrors.length === 0 && !hasBlockingFieldErrors

  const contentHash = await computeMigrationContentHash(input)
  const reviewContextHash = await computeMigrationReviewContextHash({
    companyId: normalizedCompanyId,
    serverBusinessDate: resolvedServerBusinessDate,
    serverTimezone: resolvedServerTimezone,
    salesRows: finalSalesRows,
    expenseRows: finalExpenseRows,
  })
  const reviewVersion = composeMigrationReviewVersion(contentHash, reviewContextHash)

  return {
    contractVersion: MIGRATION_CONFIRMATION_CONTRACT_VERSION,
    companyId: normalizedCompanyId,
    contentHash,
    reviewContextHash,
    reviewVersion,
    resolvedServerBusinessDate,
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
  /** Hash SHA-256 canônico do comando completo (`computeMigrationCommandRequestHash`). */
  readonly requestHash: string
  readonly status: 'completed' | 'in_progress' | 'abandoned'
  readonly executionId: string
  readonly receipt: ConfirmMigrationBatchResult | null
}

export type IdempotentCommandDecision =
  | {
      readonly decision: 'execute_new'
      readonly requestHash: string
      readonly contentHash: string
      readonly reviewContextHash: string
      readonly liveReview: ReviewMigrationBatchResult
    }
  | {
      readonly decision: 'replay_completed'
      readonly executionId: string
      readonly receipt: ConfirmMigrationBatchResult
    }
  | { readonly decision: 'idempotency_conflict'; readonly message: string }
  | { readonly decision: 'command_abandoned'; readonly message: string }
  | { readonly decision: 'in_progress'; readonly message: string }
  | {
      readonly decision: 'concurrent_conflict_detected'
      readonly currentReviewVersion: string
      readonly liveReview: ReviewMigrationBatchResult
      readonly conflictingRowIds: readonly string[]
      readonly message: string
    }
  | {
      readonly decision: 'review_blocked'
      readonly liveReview: ReviewMigrationBatchResult
      readonly message: string
    }
  | {
      readonly decision: 'validation_failed'
      readonly code:
        | 'missing_idempotency_key'
        | 'review_version_mismatch'
        | 'effect_confirmation_required'
      readonly currentReviewVersion?: string
      readonly message: string
    }

/**
 * Avalia deterministicamente a máquina de estados do comando `confirm_migration_batch`
 * sob trava transacional (P1.1 / P1.3 / CA-33):
 *
 * 1. Valida pré-requisitos estruturais (`idempotencyKey`, `userConfirmedEffect`, formato de `expectedReviewVersion`).
 * 2. Calcula `requestHash` puro sobre o pedido completo (incluindo `original`, `provenance` e `auditFiles`).
 * 3. Consulta `(companyId, 'confirm_migration_batch', idempotencyKey)` **ANTES** de reler o banco:
 *    - Se `completed` com `requestHash` e `actorUserId` equivalentes → retorna `replay_completed`
 *      (`replayed: true`) sem invalidar pelas gravações provocadas pelo próprio commit.
 *    - Se `completed` com payload divergente ou outro ator → `idempotency_conflict`.
 *    - Se `abandoned` → `command_abandoned`; se `in_progress` → `in_progress`.
 * 4. Apenas no **primeiro commit** (chave inédita):
 *    - Recomputa `liveReview` sob trava com o contexto confiável atual do servidor (`serverContext`).
 *    - Se `expectedContentHash !== liveReview.contentHash` → `review_version_mismatch`.
 *    - Se `expectedContextHash !== liveReview.reviewContextHash` → `concurrent_conflict_detected`
 *      (nova origem/conflito concorrente ou mudança de contexto exige nova revisão).
 *    - Se `!liveReview.canConfirm` → `review_blocked`.
 *    - Caso contrário → `execute_new` com `liveReview` autoritativa.
 */
export async function evaluateIdempotentBatchCommand(params: {
  readonly input: ConfirmMigrationBatchInput
  readonly actorUserId: string
  readonly existingCommands: readonly StoredIdempotentCommandSnapshot[]
  readonly serverContext?: MigrationServerValidationContext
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

  const parsedExpected = parseMigrationReviewVersion(params.input.expectedReviewVersion)
  if (!parsedExpected) {
    return {
      decision: 'validation_failed',
      code: 'review_version_mismatch',
      message:
        'Versão de revisão inválida ou ausente. Execute o pré-voo antes de confirmar o lote.',
    }
  }

  const requestHash = await computeMigrationCommandRequestHash(params.input)
  const normalizedCompanyId = params.input.companyId.trim()

  // Passo 3: checar replay / idempotência ANTES de recomputar contexto vivo do banco
  const existing = params.existingCommands.find(
    (cmd) =>
      cmd.companyId.trim() === normalizedCompanyId &&
      cmd.commandType === 'confirm_migration_batch' &&
      cmd.idempotencyKey.trim() === key,
  )

  if (existing) {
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
        message:
          'Esta confirmação ainda está em processamento no servidor. Consulte o resultado novamente.',
      }
    }

    if (existing.requestHash !== requestHash || existing.actorUserId !== params.actorUserId) {
      return {
        decision: 'idempotency_conflict',
        message:
          'A chave de idempotência já foi utilizada para outro conjunto de linhas, metadados/originais, valores ou usuário. Faça uma nova revisão com nova chave.',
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

  // Passo 4: primeiro commit — recomputar e validar contexto confiável sob trava
  const liveReview = await evaluateMigrationBatchReview(params.input, params.serverContext ?? {})

  if (parsedExpected.contentHash !== liveReview.contentHash) {
    return {
      decision: 'validation_failed',
      code: 'review_version_mismatch',
      currentReviewVersion: liveReview.reviewVersion,
      message:
        'A seleção, os valores revisados, os campos originais ou os arquivos de auditoria mudaram desde o último pré-voo. Refaça a revisão antes de confirmar.',
    }
  }

  if (parsedExpected.reviewContextHash !== liveReview.reviewContextHash) {
    const conflictingRowIds = [
      ...liveReview.salesRows.filter((r) => r.conflict !== null).map((r) => r.rowId),
      ...liveReview.expenseRows.filter((r) => r.conflict !== null).map((r) => r.rowId),
    ]
    return {
      decision: 'concurrent_conflict_detected',
      currentReviewVersion: liveReview.reviewVersion,
      liveReview,
      conflictingRowIds,
      message:
        'O contexto do servidor mudou desde o pré-voo (nova confirmação concorrente, conflito alterado ou mudança de dia de negócio). Atualize a revisão antes de confirmar.',
    }
  }

  if (!liveReview.canConfirm) {
    return {
      decision: 'review_blocked',
      liveReview,
      message:
        'O lote ainda possui pendências, erros de validação, conflitos não resolvidos ou escopo pendente de decisão.',
    }
  }

  return {
    decision: 'execute_new',
    requestHash,
    contentHash: liveReview.contentHash,
    reviewContextHash: liveReview.reviewContextHash,
    liveReview,
  }
}

/**
 * Monta o recibo imutável de confirmação com correspondência estrita por identidade
 * estável (`rowId` + `canonicalOriginKey`) e IDs efetivamente persistidos pelo banco
 * (P1.2):
 *
 * - Nunca combina arrays por índice posicional (reordenação de linhas entre pré-voo
 *   e confirmação preserva exatamente os valores, origens e IDs de cada linha).
 * - Recusa revisão com `canConfirm !== true`, divergência de `companyId`,
 *   `expectedReviewVersion !== review.reviewVersion`, divergência de `contentHash`
 *   (alteração de seleção/valores/originais/proveniência), `rowId` ausente/duplicado
 *   ou desalinhamento de `persistedIds`.
 */
export async function assembleConfirmedBatchResult(params: {
  readonly input: ConfirmMigrationBatchInput
  readonly review: ReviewMigrationBatchResult
  readonly persistedIds: PersistedMigrationRecordIds
  readonly batchId: string
  readonly executionId: string
  readonly confirmedByUserId: string
  readonly confirmedAt: string
  readonly replayed?: boolean
}): Promise<ConfirmMigrationBatchResult> {
  if (!params.review.canConfirm) {
    throw new RangeError(
      'Não é possível montar recibo confirmado a partir de uma revisão com bloqueios pendentes.',
    )
  }

  const inputCompanyId = params.input.companyId.trim()
  const reviewCompanyId = params.review.companyId.trim()
  if (inputCompanyId.length === 0 || inputCompanyId !== reviewCompanyId) {
    throw new RangeError(
      'Incompatibilidade de empresa (companyId) entre o comando de confirmação e a revisão.',
    )
  }

  if (
    params.input.expectedReviewVersion.trim().toLowerCase() !==
    params.review.reviewVersion.trim().toLowerCase()
  ) {
    throw new RangeError(
      'Incompatibilidade de reviewVersion entre o comando de confirmação e a revisão.',
    )
  }

  const actualContentHash = await computeMigrationContentHash(params.input)
  if (actualContentHash !== params.review.contentHash) {
    throw new RangeError(
      'Conteúdo do comando diverge do contentHash da revisão aprovada (seleção, valores, originais ou metadados alterados).',
    )
  }

  if (params.batchId.trim().length === 0 || params.executionId.trim().length === 0) {
    throw new RangeError('Recibo confirmado exige batchId e executionId persistidos não vazios.')
  }

  // Indexação estrita por rowId (recusa ausentes, duplicados e conjuntos divergentes)
  const salesReviewById = new Map<string, ReviewedSalesRowResult>()
  for (const evaluated of params.review.salesRows) {
    const id = evaluated.rowId.trim()
    if (id.length === 0 || salesReviewById.has(id)) {
      throw new RangeError(`rowId inválido ou duplicado na revisão de vendas: "${evaluated.rowId}".`)
    }
    salesReviewById.set(id, evaluated)
  }

  const expenseReviewById = new Map<string, ReviewedExpenseRowResult>()
  for (const evaluated of params.review.expenseRows) {
    const id = evaluated.rowId.trim()
    if (id.length === 0 || expenseReviewById.has(id) || salesReviewById.has(id)) {
      throw new RangeError(
        `rowId inválido ou duplicado na revisão de despesas: "${evaluated.rowId}".`,
      )
    }
    expenseReviewById.set(id, evaluated)
  }

  if (
    params.input.salesRows.length !== salesReviewById.size ||
    params.input.expenseRows.length !== expenseReviewById.size
  ) {
    throw new RangeError(
      'Quantidade de linhas no comando diverge do conjunto avaliado na revisão.',
    )
  }

  const seenInputSalesIds = new Set<string>()
  const expectedConfirmedSalesIds = new Set<string>()

  const rowOutcomes: MigrationSalesRowOutcome[] = params.input.salesRows.map((rawRow) => {
    const id = rawRow.rowId.trim()
    if (id.length === 0 || seenInputSalesIds.has(id)) {
      throw new RangeError(`rowId inválido ou duplicado no comando de vendas: "${rawRow.rowId}".`)
    }
    seenInputSalesIds.add(id)

    const evaluated = salesReviewById.get(id)
    if (!evaluated) {
      throw new RangeError(`Linha de venda "${rawRow.rowId}" não encontrada na revisão aprovada.`)
    }

    const expectedOriginKey = buildCanonicalRowOriginKey({
      companyId: inputCompanyId,
      contentSha256: rawRow.provenance.contentSha256,
      sheetIndex: rawRow.provenance.sheetIndex,
      rowNumber: rawRow.provenance.rowNumber,
    })
    if (evaluated.canonicalOriginKey !== expectedOriginKey) {
      throw new RangeError(
        `Divergência de identidade canônica para a linha "${rawRow.rowId}" entre comando e revisão.`,
      )
    }
    if (evaluated.selected !== rawRow.selected) {
      throw new RangeError(
        `Divergência de seleção para a linha "${rawRow.rowId}" entre comando e revisão.`,
      )
    }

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
      const persistedId = params.persistedIds.salesRecordIdsByRowId[rawRow.rowId]?.trim()
      if (!persistedId) {
        throw new RangeError(
          `ID persistido ausente em persistedIds.salesRecordIdsByRowId para a linha confirmada "${rawRow.rowId}".`,
        )
      }
      expectedConfirmedSalesIds.add(rawRow.rowId)
      createdLegacyRecordId = persistedId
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

  for (const persistedRowId of Object.keys(params.persistedIds.salesRecordIdsByRowId)) {
    if (!expectedConfirmedSalesIds.has(persistedRowId)) {
      throw new RangeError(
        `persistedIds.salesRecordIdsByRowId contém ID para linha não confirmada ou desconhecida: "${persistedRowId}".`,
      )
    }
  }

  const seenInputExpenseIds = new Set<string>()
  const expectedConfirmedExpenseIds = new Set<string>()

  const expenseOutcomes: MigrationExpenseRowOutcome[] = params.input.expenseRows.map((rawRow) => {
    const id = rawRow.rowId.trim()
    if (id.length === 0 || seenInputExpenseIds.has(id) || seenInputSalesIds.has(id)) {
      throw new RangeError(
        `rowId inválido ou duplicado no comando de despesas: "${rawRow.rowId}".`,
      )
    }
    seenInputExpenseIds.add(id)

    const evaluated = expenseReviewById.get(id)
    if (!evaluated) {
      throw new RangeError(`Despesa "${rawRow.rowId}" não encontrada na revisão aprovada.`)
    }

    const expectedOriginKey = buildCanonicalRowOriginKey({
      companyId: inputCompanyId,
      contentSha256: rawRow.provenance.contentSha256,
      sheetIndex: rawRow.provenance.sheetIndex,
      rowNumber: rawRow.provenance.rowNumber,
    })
    if (evaluated.canonicalOriginKey !== expectedOriginKey) {
      throw new RangeError(
        `Divergência de identidade canônica para a despesa "${rawRow.rowId}" entre comando e revisão.`,
      )
    }
    if (evaluated.selected !== rawRow.selected) {
      throw new RangeError(
        `Divergência de seleção para a despesa "${rawRow.rowId}" entre comando e revisão.`,
      )
    }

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
      const persistedId = params.persistedIds.expenseRecordIdsByRowId[rawRow.rowId]?.trim()
      if (!persistedId) {
        throw new RangeError(
          `ID persistido ausente em persistedIds.expenseRecordIdsByRowId para a despesa confirmada "${rawRow.rowId}".`,
        )
      }
      expectedConfirmedExpenseIds.add(rawRow.rowId)
      createdLegacyExpenseId = persistedId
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
  })

  for (const persistedRowId of Object.keys(params.persistedIds.expenseRecordIdsByRowId)) {
    if (!expectedConfirmedExpenseIds.has(persistedRowId)) {
      throw new RangeError(
        `persistedIds.expenseRecordIdsByRowId contém ID para despesa não confirmada ou desconhecida: "${persistedRowId}".`,
      )
    }
  }

  return {
    contractVersion: MIGRATION_CONFIRMATION_CONTRACT_VERSION,
    batchId: params.batchId,
    companyId: reviewCompanyId,
    executionId: params.executionId,
    idempotencyKey: params.input.idempotencyKey.trim(),
    contentHash: params.review.contentHash,
    reviewContextHash: params.review.reviewContextHash,
    reviewVersion: params.review.reviewVersion,
    replayed: params.replayed ?? false,
    atomicityMode: 'atomic_logical_batch',
    confirmedByUserId: params.confirmedByUserId,
    confirmedAt: params.confirmedAt,
    auditFiles: [...params.input.auditFiles]
      .map((file) => ({
        fileName: file.fileName,
        contentSha256: file.contentSha256.trim().toLowerCase(),
        sheetName: file.sheetName,
        sheetIndex: file.sheetIndex,
        mappingVersion: file.mappingVersion,
        preparedAt: file.preparedAt,
      }))
      .sort((a, b) =>
        compareUnicodeCodePoints(
          `${a.contentSha256}::${a.sheetIndex}::${a.fileName}::${a.sheetName}::${a.mappingVersion}::${a.preparedAt}`,
          `${b.contentSha256}::${b.sheetIndex}::${b.fileName}::${b.sheetName}::${b.mappingVersion}::${b.preparedAt}`,
        ),
      ),
    rowOutcomes,
    expenseOutcomes,
    summary: params.review.effectSummary,
    reversalState: MIGRATION_REVERSAL_PENDING_STATE,
    pendingPolicies: MIGRATION_PENDING_POLICIES_SNAPSHOT,
  }
}
