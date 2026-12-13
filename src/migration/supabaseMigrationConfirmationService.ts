import type { SupabaseClient } from '@supabase/supabase-js'
import {
  parseAggregateMoneyCents,
  parseLegacyBusinessDate,
  parseMoneyCents,
  parseOptionalMoneyCents,
  type CurrencyCode,
  type LegacyBusinessDate,
  type LegacyDatePrecision,
  type MoneyCents,
} from '../domain/contracts'
import type { PreparedProvenance } from './types'
import {
  MIGRATION_CONFIRMATION_CONTRACT_VERSION,
  MIGRATION_CONFIRMATION_LEGACY_CONTRACT_VERSION,
  type MigrationConfirmationPersistedContractVersion,
  MIGRATION_LEGACY_NON_EFFECTS,
  MIGRATION_PENDING_POLICIES_SNAPSHOT,
  MIGRATION_REVERSAL_PENDING_STATE,
  type ConfirmMigrationBatchInput,
  type ConfirmMigrationBatchResult,
  type ExistingLegacyRecordSummary,
  type IntraBatchSimilarRowSummary,
  type MigrationAuditFileEntry,
  type MigrationAuditProvenance,
  type MigrationBatchDetail,
  type MigrationBatchEffectSummary,
  type MigrationBatchListItem,
  type MigrationBatchListQuery,
  type MigrationBatchListResult,
  type MigrationBatchReversalState,
  type MigrationCommandAbandonResult,
  type MigrationCommandCheckResult,
  type MigrationCommandType,
  type MigrationCompetenceSummary,
  type MigrationConfirmationErrorCode,
  type MigrationConfirmationService,
  type MigrationConflictAction,
  type MigrationConflictCandidateCoverage,
  type MigrationConflictFieldComparison,
  type MigrationConflictKind,
  type MigrationConflictSourceScope,
  type MigrationExpenseRowDisposition,
  type MigrationExpenseRowOutcome,
  type MigrationExpenseRowOutcomeStatus,
  type MigrationFieldValidationError,
  type MigrationPendingDecisionId,
  type MigrationPendingPoliciesSummary,
  type MigrationPendingScopeReason,
  type MigrationRowConflictDetail,
  type MigrationRowConflictResolution,
  type MigrationRowReviewState,
  type MigrationSalesRowDisposition,
  type MigrationSalesRowOutcome,
  type MigrationSalesRowOutcomeStatus,
  type MigrationServiceResult,
  type ReviewMigrationBatchInput,
  type ReviewMigrationBatchResult,
  type ReviewedExpenseRowResult,
  type ReviewedSalesRowResult,
} from './confirmationTypes'

interface SupabaseErrorLike {
  readonly code?: string
  readonly message?: string
  readonly details?: string
  readonly hint?: string
}

interface RpcConfirmCommandRow {
  readonly replayed: boolean
  readonly execution_id: string
  readonly response_payload: Record<string, unknown>
}

interface RpcReconcileRow {
  readonly found: boolean
  readonly command_status: 'in_progress' | 'not_found' | 'abandoned' | 'completed'
  readonly execution_id: string | null
  readonly response_payload: Record<string, unknown> | null
}

interface RpcAbandonRow {
  readonly outcome: 'abandoned' | 'completed'
  readonly execution_id: string
  readonly response_payload: Record<string, unknown> | null
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function parseOptionalSignedMoneyCents(value: unknown): MoneyCents | null {
  if (value === null || value === undefined) {
    return null
  }
  return parseMoneyCents(value as number | string, { allowNegative: true })
}

function parseCompetence(raw: unknown): LegacyBusinessDate {
  const rec = asRecord(raw)
  const precision = (rec.precision as LegacyDatePrecision | undefined) ?? 'unknown'
  return parseLegacyBusinessDate({
    precision,
    businessDate: (rec.businessDate as string | null | undefined) ?? null,
    competenceYear:
      rec.competenceYear === null || rec.competenceYear === undefined
        ? null
        : Number(rec.competenceYear),
    competenceMonth:
      rec.competenceMonth === null || rec.competenceMonth === undefined
        ? null
        : Number(rec.competenceMonth),
  })
}

function parseAuditFileEntry(raw: unknown): MigrationAuditFileEntry {
  const rec = asRecord(raw)
  return {
    fileName: String(rec.fileName ?? ''),
    contentSha256: String(rec.contentSha256 ?? ''),
    sheetName: String(rec.sheetName ?? ''),
    sheetIndex: Number(rec.sheetIndex ?? 0),
    mappingVersion: String(rec.mappingVersion ?? ''),
    preparedAt: String(rec.preparedAt ?? ''),
  }
}

function parsePreparedProvenance(raw: unknown): PreparedProvenance {
  const rec = asRecord(raw)
  return {
    fileName: String(rec.fileName ?? ''),
    contentSha256: String(rec.contentSha256 ?? ''),
    sheetName: String(rec.sheetName ?? ''),
    sheetIndex: Number(rec.sheetIndex ?? 0),
    rowNumber: Number(rec.rowNumber ?? 0),
    mappingVersion: String(rec.mappingVersion ?? ''),
    preparedAt: String(rec.preparedAt ?? ''),
  }
}

function parseAuditProvenance(raw: unknown): MigrationAuditProvenance {
  const rec = asRecord(raw)
  return {
    ...parsePreparedProvenance(rec),
    importedByUserId:
      rec.importedByUserId === null || rec.importedByUserId === undefined
        ? null
        : String(rec.importedByUserId),
    importedAt: String(rec.importedAt ?? ''),
  }
}

function parseFieldValidationError(raw: unknown): MigrationFieldValidationError {
  const rec = asRecord(raw)
  const base: MigrationFieldValidationError = {
    rowId: rec.rowId === null || rec.rowId === undefined ? null : String(rec.rowId),
    rowKind: (rec.rowKind as 'sales' | 'expense' | 'batch') ?? 'batch',
    field: (rec.field as MigrationFieldValidationError['field']) ?? 'batch',
    code: rec.code as MigrationFieldValidationError['code'],
    severity: (rec.severity as 'error' | 'warning') ?? 'error',
    message: String(rec.message ?? ''),
  }
  return {
    ...base,
    ...(rec.pendingDecisionId
      ? { pendingDecisionId: rec.pendingDecisionId as MigrationPendingDecisionId }
      : {}),
    ...(rec.scopeGuardReason
      ? { scopeGuardReason: rec.scopeGuardReason as MigrationPendingScopeReason }
      : {}),
  }
}

function parseExistingRecordSummary(raw: unknown): ExistingLegacyRecordSummary {
  const rec = asRecord(raw)
  return {
    recordId: String(rec.recordId ?? ''),
    recordKind: (rec.recordKind as 'legacy_sale' | 'legacy_expense') ?? 'legacy_sale',
    companyId: String(rec.companyId ?? ''),
    canonicalOriginKey: String(rec.canonicalOriginKey ?? ''),
    provenance: parseAuditProvenance(rec.provenance),
    productOrLabel: String(rec.productOrLabel ?? ''),
    competence: parseCompetence(rec.competence),
    quantity: rec.quantity === null || rec.quantity === undefined ? null : Number(rec.quantity),
    unitCostCents: parseOptionalMoneyCents(
      rec.unitCostCents as number | string | null | undefined,
    ),
    unitSalePriceCents: parseOptionalMoneyCents(
      rec.unitSalePriceCents as number | string | null | undefined,
    ),
    totalCostCents: parseOptionalMoneyCents(
      rec.totalCostCents as number | string | null | undefined,
    ),
    totalRevenueCents: parseOptionalMoneyCents(
      rec.totalRevenueCents as number | string | null | undefined,
    ),
    expenseAmountCents: parseOptionalMoneyCents(
      rec.expenseAmountCents as number | string | null | undefined,
    ),
    expensePercentBasisPoints:
      rec.expensePercentBasisPoints === null || rec.expensePercentBasisPoints === undefined
        ? null
        : Number(rec.expensePercentBasisPoints),
  }
}

function parseIntraBatchSimilarRow(raw: unknown): IntraBatchSimilarRowSummary {
  const rec = asRecord(raw)
  return {
    candidateId: String(rec.candidateId ?? ''),
    rowId: String(rec.rowId ?? ''),
    rowKind: (rec.rowKind as 'sales' | 'expense') ?? 'sales',
    canonicalOriginKey: String(rec.canonicalOriginKey ?? ''),
    provenance: parsePreparedProvenance(rec.provenance),
    productOrLabel: String(rec.productOrLabel ?? ''),
    competence: parseCompetence(rec.competence),
    quantity: rec.quantity === null || rec.quantity === undefined ? null : Number(rec.quantity),
    unitCostCents: parseOptionalMoneyCents(
      rec.unitCostCents as number | string | null | undefined,
    ),
    unitSalePriceCents: parseOptionalMoneyCents(
      rec.unitSalePriceCents as number | string | null | undefined,
    ),
    expenseAmountCents: parseOptionalMoneyCents(
      rec.expenseAmountCents as number | string | null | undefined,
    ),
    expensePercentBasisPoints:
      rec.expensePercentBasisPoints === null || rec.expensePercentBasisPoints === undefined
        ? null
        : Number(rec.expensePercentBasisPoints),
  }
}

function parseFieldComparison(raw: unknown): MigrationConflictFieldComparison {
  const rec = asRecord(raw)
  return {
    field: String(rec.field ?? ''),
    label: String(rec.label ?? ''),
    incomingDisplay: String(rec.incomingDisplay ?? ''),
    existingDisplay: String(rec.existingDisplay ?? ''),
    comparison: rec.comparison === 'equal' ? 'equal' : 'different',
  }
}

function parseRowConflict(raw: unknown): MigrationRowConflictDetail | null {
  if (raw === null || raw === undefined) {
    return null
  }
  const rec = asRecord(raw)
  const candidateIds = asArray(rec.candidateIds).map((c) => String(c))
  const totalCandidateCount =
    typeof rec.totalCandidateCount === 'number' && Number.isFinite(rec.totalCandidateCount)
      ? Math.trunc(rec.totalCandidateCount)
      : candidateIds.length
  const omittedCandidateCount =
    typeof rec.omittedCandidateCount === 'number' && Number.isFinite(rec.omittedCandidateCount)
      ? Math.max(0, Math.trunc(rec.omittedCandidateCount))
      : Math.max(0, totalCandidateCount - candidateIds.length)
  const candidateCoverage: MigrationConflictCandidateCoverage =
    rec.candidateCoverage === 'partial_bounded' || omittedCandidateCount > 0
      ? 'partial_bounded'
      : 'complete'
  return {
    kind: rec.kind as MigrationConflictKind,
    sourceScope: rec.sourceScope as MigrationConflictSourceScope,
    resolutionScope: 'per_row',
    allowedActions: asArray(rec.allowedActions).map((a) => String(a) as MigrationConflictAction),
    candidateIds,
    totalCandidateCount,
    candidateCoverage,
    omittedCandidateCount,
    revisionDiffersFromExisting: Boolean(rec.revisionDiffersFromExisting),
    existingRecord:
      rec.existingRecord === null || rec.existingRecord === undefined
        ? null
        : parseExistingRecordSummary(rec.existingRecord),
    similarRecords: asArray(rec.similarRecords).map(parseExistingRecordSummary),
    intraBatchSimilarRows: asArray(rec.intraBatchSimilarRows).map(parseIntraBatchSimilarRow),
    fieldComparisons: asArray(rec.fieldComparisons).map(parseFieldComparison),
    message: String(rec.message ?? ''),
  }
}

function parseConflictResolution(raw: unknown): MigrationRowConflictResolution | null {
  if (raw === null || raw === undefined) {
    return null
  }
  const rec = asRecord(raw)
  if (!rec.action) {
    return null
  }
  return {
    action: rec.action as MigrationRowConflictResolution['action'],
    targetExistingRecordId:
      rec.targetExistingRecordId === null || rec.targetExistingRecordId === undefined
        ? null
        : String(rec.targetExistingRecordId),
    ...(Array.isArray(rec.acknowledgedCandidateIds)
      ? { acknowledgedCandidateIds: rec.acknowledgedCandidateIds.map((id) => String(id)) }
      : {}),
    note: rec.note === null || rec.note === undefined ? null : String(rec.note),
  }
}

function parseCompetenceSummary(raw: unknown): MigrationCompetenceSummary {
  const rec = asRecord(raw)
  return {
    competenceKey: String(rec.competenceKey ?? 'unknown'),
    precision: (rec.precision as LegacyDatePrecision) ?? 'unknown',
    competenceYear:
      rec.competenceYear === null || rec.competenceYear === undefined
        ? null
        : Number(rec.competenceYear),
    competenceMonth:
      rec.competenceMonth === null || rec.competenceMonth === undefined
        ? null
        : Number(rec.competenceMonth),
    dayRecorded: Boolean(rec.dayRecorded),
    salesConfirmedCount: Number(rec.salesConfirmedCount ?? 0),
    salesKeptInReviewCount: Number(rec.salesKeptInReviewCount ?? 0),
    salesIgnoredCount: Number(rec.salesIgnoredCount ?? 0),
    salesAlreadyExistingCount: Number(rec.salesAlreadyExistingCount ?? 0),
    salesExcludedCount: Number(rec.salesExcludedCount ?? 0),
    salesMissingCostCount: Number(rec.salesMissingCostCount ?? 0),
    salesMissingQuantityCount: Number(rec.salesMissingQuantityCount ?? 0),
    salesConfirmedZeroCostCount: Number(rec.salesConfirmedZeroCostCount ?? 0),
    salesConfirmedAbsentCostCount: Number(rec.salesConfirmedAbsentCostCount ?? 0),
    salesConfirmedZeroSalePriceCount: Number(rec.salesConfirmedZeroSalePriceCount ?? 0),
    salesTotalCostAggregateCents: parseAggregateMoneyCents(
      (rec.salesTotalCostAggregateCents as string | number | bigint | undefined) ?? '0',
    ),
    salesTotalRevenueAggregateCents: parseAggregateMoneyCents(
      (rec.salesTotalRevenueAggregateCents as string | number | bigint | undefined) ?? '0',
    ),
    salesTotalQuantity: Number(rec.salesTotalQuantity ?? 0),
    expensesConfirmedCount: Number(rec.expensesConfirmedCount ?? 0),
    expensesKeptInReviewCount: Number(rec.expensesKeptInReviewCount ?? 0),
    expensesIgnoredCount: Number(rec.expensesIgnoredCount ?? 0),
    expensesAlreadyExistingCount: Number(rec.expensesAlreadyExistingCount ?? 0),
    expensesTotalAggregateCents: parseAggregateMoneyCents(
      (rec.expensesTotalAggregateCents as string | number | bigint | undefined) ?? '0',
    ),
  }
}

function parseEffectSummary(raw: unknown): MigrationBatchEffectSummary {
  const rec = asRecord(raw)
  return {
    currencyCode: ((rec.currencyCode as CurrencyCode | undefined) ?? 'BRL'),
    totalSubmittedSalesRows: Number(rec.totalSubmittedSalesRows ?? 0),
    totalSubmittedExpenseRows: Number(rec.totalSubmittedExpenseRows ?? 0),
    unselectedCandidateRowsCount: Number(rec.unselectedCandidateRowsCount ?? 0),
    salesReadyToConfirmCount: Number(rec.salesReadyToConfirmCount ?? 0),
    salesKeptInReviewCount: Number(rec.salesKeptInReviewCount ?? 0),
    salesIgnoredCount: Number(rec.salesIgnoredCount ?? 0),
    salesAlreadyExistingCount: Number(rec.salesAlreadyExistingCount ?? 0),
    salesBlockedCount: Number(rec.salesBlockedCount ?? 0),
    expensesReadyToConfirmCount: Number(rec.expensesReadyToConfirmCount ?? 0),
    expensesKeptInReviewCount: Number(rec.expensesKeptInReviewCount ?? 0),
    expensesIgnoredCount: Number(rec.expensesIgnoredCount ?? 0),
    expensesAlreadyExistingCount: Number(rec.expensesAlreadyExistingCount ?? 0),
    expensesBlockedCount: Number(rec.expensesBlockedCount ?? 0),
    conflictsTotalCount: Number(rec.conflictsTotalCount ?? 0),
    conflictsUnresolvedCount: Number(rec.conflictsUnresolvedCount ?? 0),
    conflictsResolvedAsDistinctCount: Number(rec.conflictsResolvedAsDistinctCount ?? 0),
    confirmedZeroFieldsCount: Number(rec.confirmedZeroFieldsCount ?? 0),
    confirmedAbsentCostCount: Number(rec.confirmedAbsentCostCount ?? 0),
    totalSalesCostAggregateCents: parseAggregateMoneyCents(
      (rec.totalSalesCostAggregateCents as string | number | bigint | undefined) ?? '0',
    ),
    totalSalesRevenueAggregateCents: parseAggregateMoneyCents(
      (rec.totalSalesRevenueAggregateCents as string | number | bigint | undefined) ?? '0',
    ),
    totalSalesQuantity: Number(rec.totalSalesQuantity ?? 0),
    totalExpensesAggregateCents: parseAggregateMoneyCents(
      (rec.totalExpensesAggregateCents as string | number | bigint | undefined) ?? '0',
    ),
    byCompetence: asArray(rec.byCompetence).map(parseCompetenceSummary),
    nonEffects: MIGRATION_LEGACY_NON_EFFECTS,
  }
}

function parseReviewedSalesRow(raw: unknown): ReviewedSalesRowResult {
  const rec = asRecord(raw)
  const effects = asRecord(rec.effects)
  return {
    rowId: String(rec.rowId ?? ''),
    canonicalOriginKey: String(rec.canonicalOriginKey ?? ''),
    selected: Boolean(rec.selected),
    disposition: rec.disposition as MigrationSalesRowDisposition,
    reviewState: rec.reviewState as MigrationRowReviewState,
    wasRevisedByUser: Boolean(rec.wasRevisedByUser),
    calculatedTotalCostCents: parseOptionalMoneyCents(
      rec.calculatedTotalCostCents as number | string | null | undefined,
    ),
    calculatedTotalRevenueCents: parseOptionalMoneyCents(
      rec.calculatedTotalRevenueCents as number | string | null | undefined,
    ),
    totalCostDivergenceCents: parseOptionalSignedMoneyCents(rec.totalCostDivergenceCents),
    totalRevenueDivergenceCents: parseOptionalSignedMoneyCents(rec.totalRevenueDivergenceCents),
    hasConfirmedZeroCost: Boolean(rec.hasConfirmedZeroCost),
    hasConfirmedAbsentCost: Boolean(rec.hasConfirmedAbsentCost),
    hasConfirmedZeroSalePrice: Boolean(rec.hasConfirmedZeroSalePrice),
    conflict: parseRowConflict(rec.conflict),
    fieldErrors: asArray(rec.fieldErrors).map(parseFieldValidationError),
    effects: {
      affectsLegacyHistory: Boolean(effects.affectsLegacyHistory),
      createsCashEntry: false,
      createsStockItem: false,
      createsOperationalSale: false,
      createsWarranty: false,
      turnoverEligible: false,
    },
  }
}

function parseReviewedExpenseRow(raw: unknown): ReviewedExpenseRowResult {
  const rec = asRecord(raw)
  const effects = asRecord(rec.effects)
  return {
    rowId: String(rec.rowId ?? ''),
    canonicalOriginKey: String(rec.canonicalOriginKey ?? ''),
    selected: Boolean(rec.selected),
    disposition: rec.disposition as MigrationExpenseRowDisposition,
    reviewState: rec.reviewState as MigrationRowReviewState,
    wasRevisedByUser: Boolean(rec.wasRevisedByUser),
    singleRecordGuarantee: true,
    cashImpactStatus: 'not_paid_not_cash',
    calculatedAmountCents: parseOptionalMoneyCents(
      rec.calculatedAmountCents as number | string | null | undefined,
    ),
    resolvedAmountCents: parseOptionalMoneyCents(
      rec.resolvedAmountCents as number | string | null | undefined,
    ),
    divergenceCents: parseOptionalSignedMoneyCents(rec.divergenceCents),
    roundingAdjusted: Boolean(rec.roundingAdjusted),
    conflict: parseRowConflict(rec.conflict),
    fieldErrors: asArray(rec.fieldErrors).map(parseFieldValidationError),
    effects: {
      affectsLegacyHistory: Boolean(effects.affectsLegacyHistory),
      createsCashEntry: false,
      createsStockItem: false,
      createsOperationalSale: false,
      createsWarranty: false,
      turnoverEligible: false,
    },
  }
}

/**
 * Recibos gravados antes da v2 trazem `mig-02-contract.v1` e continuam recuperáveis; qualquer
 * outro valor é tratado como a versão atual.
 */
function parseContractVersion(raw: unknown): MigrationConfirmationPersistedContractVersion {
  return raw === MIGRATION_CONFIRMATION_LEGACY_CONTRACT_VERSION
    ? MIGRATION_CONFIRMATION_LEGACY_CONTRACT_VERSION
    : MIGRATION_CONFIRMATION_CONTRACT_VERSION
}

function parseReviewBatchResult(raw: unknown): ReviewMigrationBatchResult {
  const rec = asRecord(raw)
  return {
    contractVersion: parseContractVersion(rec.contractVersion),
    companyId: String(rec.companyId ?? ''),
    contentHash: String(rec.contentHash ?? ''),
    reviewContextHash: String(rec.reviewContextHash ?? ''),
    reviewVersion: String(rec.reviewVersion ?? ''),
    resolvedServerBusinessDate:
      rec.resolvedServerBusinessDate === null || rec.resolvedServerBusinessDate === undefined
        ? null
        : String(rec.resolvedServerBusinessDate),
    canConfirm: Boolean(rec.canConfirm),
    salesRows: asArray(rec.salesRows).map(parseReviewedSalesRow),
    expenseRows: asArray(rec.expenseRows).map(parseReviewedExpenseRow),
    fieldErrors: asArray(rec.fieldErrors).map(parseFieldValidationError),
    batchErrors: asArray(rec.batchErrors).map(parseFieldValidationError),
    effectSummary: parseEffectSummary(rec.effectSummary),
    pendingPolicies:
      (rec.pendingPolicies as MigrationPendingPoliciesSummary | undefined) ??
      MIGRATION_PENDING_POLICIES_SNAPSHOT,
  }
}

function parseSalesRowOutcome(raw: unknown): MigrationSalesRowOutcome {
  const rec = asRecord(raw)
  return {
    rowId: String(rec.rowId ?? ''),
    canonicalOriginKey: String(rec.canonicalOriginKey ?? ''),
    provenance: parseAuditProvenance(rec.provenance),
    disposition: rec.disposition as MigrationSalesRowDisposition,
    outcomeStatus: rec.outcomeStatus as MigrationSalesRowOutcomeStatus,
    createdLegacyRecordId:
      rec.createdLegacyRecordId === null || rec.createdLegacyRecordId === undefined
        ? null
        : String(rec.createdLegacyRecordId),
    existingRecordId:
      rec.existingRecordId === null || rec.existingRecordId === undefined
        ? null
        : String(rec.existingRecordId),
    competence: parseCompetence(rec.competence),
    calculatedTotalCostCents: parseOptionalMoneyCents(
      rec.calculatedTotalCostCents as number | string | null | undefined,
    ),
    calculatedTotalRevenueCents: parseOptionalMoneyCents(
      rec.calculatedTotalRevenueCents as number | string | null | undefined,
    ),
    conflictDecision: parseConflictResolution(rec.conflictDecision),
    reason: String(rec.reason ?? ''),
    fieldErrors: asArray(rec.fieldErrors).map(parseFieldValidationError),
  }
}

function parseExpenseRowOutcome(raw: unknown): MigrationExpenseRowOutcome {
  const rec = asRecord(raw)
  return {
    rowId: String(rec.rowId ?? ''),
    canonicalOriginKey: String(rec.canonicalOriginKey ?? ''),
    provenance: parseAuditProvenance(rec.provenance),
    disposition: rec.disposition as MigrationExpenseRowDisposition,
    outcomeStatus: rec.outcomeStatus as MigrationExpenseRowOutcomeStatus,
    singleRecordGuarantee: true,
    cashImpactStatus: 'not_paid_not_cash',
    createdLegacyExpenseId:
      rec.createdLegacyExpenseId === null || rec.createdLegacyExpenseId === undefined
        ? null
        : String(rec.createdLegacyExpenseId),
    existingRecordId:
      rec.existingRecordId === null || rec.existingRecordId === undefined
        ? null
        : String(rec.existingRecordId),
    competence: parseCompetence(rec.competence),
    resolvedAmountCents: parseOptionalMoneyCents(
      rec.resolvedAmountCents as number | string | null | undefined,
    ),
    conflictDecision: parseConflictResolution(rec.conflictDecision),
    reason: String(rec.reason ?? ''),
    fieldErrors: asArray(rec.fieldErrors).map(parseFieldValidationError),
  }
}

function parseReversalState(raw: unknown): MigrationBatchReversalState {
  const rec = asRecord(raw)
  return {
    policyStatus: 'pending_d11_d18_approval',
    undoAvailable: false,
    cascadeDeleteForbidden: true,
    dependencyCheckRequired: true,
    reason:
      typeof rec.reason === 'string' && rec.reason.trim().length > 0
        ? rec.reason
        : MIGRATION_REVERSAL_PENDING_STATE.reason,
  }
}

function parseConfirmBatchResult(
  raw: unknown,
  overrides?: { readonly replayed?: boolean; readonly executionId?: string },
): ConfirmMigrationBatchResult {
  const rec = asRecord(raw)
  return {
    contractVersion: parseContractVersion(rec.contractVersion),
    batchId: String(rec.batchId ?? ''),
    companyId: String(rec.companyId ?? ''),
    executionId: overrides?.executionId ?? String(rec.executionId ?? ''),
    idempotencyKey: String(rec.idempotencyKey ?? ''),
    contentHash: String(rec.contentHash ?? ''),
    reviewContextHash: String(rec.reviewContextHash ?? ''),
    reviewVersion: String(rec.reviewVersion ?? ''),
    replayed: overrides?.replayed ?? Boolean(rec.replayed),
    atomicityMode: 'atomic_logical_batch',
    confirmedByUserId: String(rec.confirmedByUserId ?? ''),
    confirmedAt: String(rec.confirmedAt ?? ''),
    auditFiles: asArray(rec.auditFiles).map(parseAuditFileEntry),
    rowOutcomes: asArray(rec.rowOutcomes).map(parseSalesRowOutcome),
    expenseOutcomes: asArray(rec.expenseOutcomes).map(parseExpenseRowOutcome),
    summary: parseEffectSummary(rec.summary),
    reversalState: parseReversalState(rec.reversalState),
    pendingPolicies:
      (rec.pendingPolicies as MigrationPendingPoliciesSummary | undefined) ??
      MIGRATION_PENDING_POLICIES_SNAPSHOT,
  }
}

function parseBatchListItem(raw: unknown): MigrationBatchListItem {
  const rec = asRecord(raw)
  return {
    batchId: String(rec.batchId ?? ''),
    companyId: String(rec.companyId ?? ''),
    idempotencyKey: String(rec.idempotencyKey ?? ''),
    reviewVersion: String(rec.reviewVersion ?? ''),
    confirmedByUserId: String(rec.confirmedByUserId ?? ''),
    confirmedAt: String(rec.confirmedAt ?? ''),
    fileCount: Number(rec.fileCount ?? 0),
    salesConfirmedCount: Number(rec.salesConfirmedCount ?? 0),
    expensesConfirmedCount: Number(rec.expensesConfirmedCount ?? 0),
    keptInReviewCount: Number(rec.keptInReviewCount ?? 0),
    alreadyExistingCount: Number(rec.alreadyExistingCount ?? 0),
    reversalState: parseReversalState(rec.reversalState),
  }
}

function parseTagValue(tag: string, details?: string, message?: string): string | undefined {
  const combined = `${details ?? ''} ${message ?? ''}`
  const match = new RegExp(`${tag}=([^\\s]+)`).exec(combined)
  const val = match?.[1]?.trim()
  return val && val.length > 0 ? val : undefined
}

function parseConflictingRowIds(details?: string, message?: string): readonly string[] | undefined {
  const raw = parseTagValue('conflicting_row_ids', details, message)
  if (!raw) {
    return undefined
  }
  const ids = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  return ids.length > 0 ? ids : undefined
}

function tryParseFieldErrorsJson(raw: string | undefined): readonly MigrationFieldValidationError[] | undefined {
  if (!raw || raw.trim().length === 0) {
    return undefined
  }
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return undefined
    }
    return parsed.map(parseFieldValidationError)
  } catch {
    return undefined
  }
}

function mapSupabaseMigrationError(
  error: SupabaseErrorLike | null | undefined,
  fallbackMessage: string,
): {
  readonly ok: false
  readonly code: MigrationConfirmationErrorCode
  readonly message: string
  readonly fieldErrors?: readonly MigrationFieldValidationError[]
  readonly batchErrors?: readonly MigrationFieldValidationError[]
  readonly currentReviewVersion?: string
  readonly conflictingRowIds?: readonly string[]
  readonly pendingDecisionId?: MigrationPendingDecisionId
  readonly scopeGuardReason?: MigrationPendingScopeReason
} {
  const code = (error?.code ?? '').toUpperCase()
  const rawMessage = (error?.message ?? '').trim()
  const lower = rawMessage.toLowerCase()

  if (
    code === 'PGRST301' ||
    code === 'PGRST302' ||
    code === 'PGRST303' ||
    lower.includes('jwt expired') ||
    lower.includes('invalid jwt') ||
    lower.includes('authenticated session required')
  ) {
    return {
      ok: false,
      code: 'session_expired',
      message: 'Sua sessão expirou. Entre novamente para continuar a importação.',
    }
  }

  if (code === '42501' || lower.includes('active company membership required')) {
    return {
      ok: false,
      code: 'forbidden',
      message: 'Acesso negado: sua conta não tem permissão ativa nesta empresa.',
    }
  }

  if (code === 'P0409' || lower.includes('idempotency_conflict')) {
    return {
      ok: false,
      code: 'idempotency_conflict',
      message:
        'Esta chave de confirmação já foi usada com outro conteúdo ou por outro usuário. Inicie uma nova revisão limpa.',
    }
  }

  if (code === 'P0410' || lower.includes('idempotency_abandoned')) {
    return {
      ok: false,
      code: 'command_abandoned',
      message:
        'Esta chave de confirmação foi encerrada no servidor (abandoned). Gere uma nova revisão para enviar novamente.',
    }
  }

  if (code === 'P0412' || lower.includes('concurrent_conflict_detected')) {
    const currentReviewVersion = parseTagValue('current_review_version', error?.details, rawMessage)
    const conflictingRowIds = parseConflictingRowIds(error?.details, rawMessage)
    return {
      ok: false,
      code: 'concurrent_conflict_detected',
      message:
        'O estado do histórico no servidor mudou desde o pré-voo (nova confirmação concorrente ou mudança de data da empresa). Atualize a revisão antes de confirmar.',
      ...(currentReviewVersion ? { currentReviewVersion } : {}),
      ...(conflictingRowIds ? { conflictingRowIds } : {}),
    }
  }

  if (code === 'P0413' || lower.includes('review_version_mismatch')) {
    const currentReviewVersion = parseTagValue('current_review_version', error?.details, rawMessage)
    return {
      ok: false,
      code: 'review_version_mismatch',
      message:
        'O conteúdo revisado mudou desde o último pré-voo ou a versão de revisão é inválida. Refaça o pré-voo antes de confirmar.',
      ...(currentReviewVersion ? { currentReviewVersion } : {}),
    }
  }

  if (code === 'P0414' || lower.includes('conflict_unresolved')) {
    const conflictingRowIds = parseConflictingRowIds(error?.details, rawMessage)
    const fieldErrors = tryParseFieldErrorsJson(error?.hint)
    return {
      ok: false,
      code: 'conflict_unresolved',
      message: 'Há conflitos pendentes que exigem decisão explícita por linha antes de confirmar.',
      ...(conflictingRowIds ? { conflictingRowIds } : {}),
      ...(fieldErrors ? { fieldErrors } : {}),
    }
  }

  if (code === 'P0428' || lower.includes('pending_decision_scope')) {
    const pendingDecisionId = parseTagValue('pending_decision_id', error?.details, rawMessage) as
      | MigrationPendingDecisionId
      | undefined
    const scopeGuardReason = parseTagValue('scope_guard_reason', error?.details, rawMessage) as
      | MigrationPendingScopeReason
      | undefined
    const fieldErrors = tryParseFieldErrorsJson(error?.hint)
    return {
      ok: false,
      code: 'pending_decision_scope',
      message:
        rawMessage.replace(/^pending_decision_scope:\s*/i, '') ||
        'A operação solicitada não está disponível nesta etapa da importação.',
      ...(pendingDecisionId ? { pendingDecisionId } : {}),
      ...(scopeGuardReason ? { scopeGuardReason } : {}),
      ...(fieldErrors ? { fieldErrors } : {}),
    }
  }

  if (code === 'P0404' || lower.includes('not found')) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Lote de importação ou empresa não encontrado.',
    }
  }

  if (
    code === 'P0422' ||
    code === '22023' ||
    code === '22P02' ||
    code === '23514' ||
    code === '22007'
  ) {
    const batchErrors = tryParseFieldErrorsJson(error?.details)
    const fieldErrors = tryParseFieldErrorsJson(error?.hint)
    const cleanMessage =
      rawMessage
        .replace(/^(validation|batch_limit_exceeded|effect_confirmation_required|review_row_mismatch):\s*/i, '')
        .trim() || 'O lote contém erros de validação pendentes.'
    return {
      ok: false,
      code: 'validation',
      message: cleanMessage,
      ...(fieldErrors ? { fieldErrors } : {}),
      ...(batchErrors ? { batchErrors } : {}),
    }
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('load failed') ||
    lower.includes('timeout') ||
    lower.includes('aborted') ||
    lower.includes('fetch failed')
  ) {
    return {
      ok: false,
      code: 'network',
      message:
        'Sem resposta confirmada do servidor. Consulte o resultado pela mesma chave antes de reenviar para evitar duplicação.',
    }
  }

  return {
    ok: false,
    code: 'unknown',
    message: fallbackMessage,
  }
}

function normalizeThrownError(err: unknown): SupabaseErrorLike {
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>
    return {
      code: typeof rec.code === 'string' ? rec.code : undefined,
      message: typeof rec.message === 'string' ? rec.message : String(err),
      details: typeof rec.details === 'string' ? rec.details : undefined,
      hint: typeof rec.hint === 'string' ? rec.hint : undefined,
    }
  }
  return { message: String(err) }
}

export function createSupabaseMigrationConfirmationService(
  supabase: SupabaseClient,
): MigrationConfirmationService {
  return {
    async reviewBatch(
      input: ReviewMigrationBatchInput,
    ): Promise<MigrationServiceResult<ReviewMigrationBatchResult>> {
      try {
        const { data, error } = await supabase.rpc('review_migration_batch', {
          p_company_id: input.companyId,
          p_audit_files: input.auditFiles,
          p_sales_rows: input.salesRows,
          p_expense_rows: input.expenseRows,
          p_unselected_candidate_rows_count: input.unselectedCandidateRowsCount ?? 0,
        })
        if (error) {
          return mapSupabaseMigrationError(
            error,
            'Não foi possível executar o pré-voo do lote no servidor.',
          )
        }
        return {
          ok: true,
          data: parseReviewBatchResult(data),
        }
      } catch (err) {
        return mapSupabaseMigrationError(
          normalizeThrownError(err),
          'Falha inesperada ao consultar o pré-voo no servidor.',
        )
      }
    },

    async confirmBatch(
      input: ConfirmMigrationBatchInput,
    ): Promise<MigrationServiceResult<ConfirmMigrationBatchResult>> {
      try {
        const { data, error } = await supabase.rpc('confirm_migration_batch', {
          p_company_id: input.companyId,
          p_idempotency_key: input.idempotencyKey,
          p_expected_review_version: input.expectedReviewVersion,
          p_user_confirmed_effect: input.userConfirmedEffect,
          p_audit_files: input.auditFiles,
          p_sales_rows: input.salesRows,
          p_expense_rows: input.expenseRows,
          p_unselected_candidate_rows_count: input.unselectedCandidateRowsCount ?? 0,
        })
        if (error) {
          return mapSupabaseMigrationError(
            error,
            'Não foi possível confirmar se o lote foi gravado. Consulte o servidor pela mesma chave.',
          )
        }
        const row = (Array.isArray(data) ? data[0] : data) as RpcConfirmCommandRow | undefined
        if (!row || !row.response_payload) {
          return {
            ok: false,
            code: 'unknown',
            message:
              'Resposta incompleta do servidor na confirmação do lote. Consulte o resultado pela mesma chave.',
          }
        }
        return {
          ok: true,
          data: parseConfirmBatchResult(row.response_payload, {
            replayed: Boolean(row.replayed),
            executionId: String(row.execution_id),
          }),
        }
      } catch (err) {
        return mapSupabaseMigrationError(
          normalizeThrownError(err),
          'Sem confirmação final do servidor. Consulte o resultado pela mesma chave antes de tentar novamente.',
        )
      }
    },

    async checkCommandResult(
      companyId: string,
      commandType: MigrationCommandType,
      idempotencyKey: string,
    ): Promise<MigrationServiceResult<MigrationCommandCheckResult>> {
      try {
        const { data, error } = await supabase.rpc('get_idempotent_command_result', {
          p_company_id: companyId,
          p_command_type: commandType,
          p_idempotency_key: idempotencyKey,
        })
        if (error) {
          return mapSupabaseMigrationError(
            error,
            'Não foi possível consultar o estado da confirmação no servidor.',
          )
        }
        const row = (Array.isArray(data) ? data[0] : data) as RpcReconcileRow | undefined
        if (!row) {
          return {
            ok: true,
            data: { status: 'not_found', executionId: null, receipt: null },
          }
        }
        if (row.command_status === 'completed' && row.execution_id && row.response_payload) {
          return {
            ok: true,
            data: {
              status: 'completed',
              executionId: String(row.execution_id),
              receipt: parseConfirmBatchResult(row.response_payload, {
                executionId: String(row.execution_id),
              }),
            },
          }
        }
        return {
          ok: true,
          data: {
            status: row.command_status === 'completed' ? 'not_found' : row.command_status,
            executionId: row.execution_id ? String(row.execution_id) : null,
            receipt: null,
          },
        }
      } catch (err) {
        return mapSupabaseMigrationError(
          normalizeThrownError(err),
          'Falha de comunicação ao reconciliar o resultado do comando.',
        )
      }
    },

    async abandonCommand(
      companyId: string,
      commandType: MigrationCommandType,
      idempotencyKey: string,
    ): Promise<MigrationServiceResult<MigrationCommandAbandonResult>> {
      try {
        const { data, error } = await supabase.rpc('abandon_idempotent_command', {
          p_company_id: companyId,
          p_command_type: commandType,
          p_idempotency_key: idempotencyKey,
        })
        if (error) {
          return mapSupabaseMigrationError(
            error,
            'Não foi possível encerrar a tentativa pendente no servidor.',
          )
        }
        const row = (Array.isArray(data) ? data[0] : data) as RpcAbandonRow | undefined
        if (!row) {
          return {
            ok: false,
            code: 'unknown',
            message: 'Resposta inesperada do servidor ao encerrar a chave de confirmação.',
          }
        }
        if (row.outcome === 'completed' && row.response_payload) {
          return {
            ok: true,
            data: {
              status: 'completed',
              executionId: String(row.execution_id),
              receipt: parseConfirmBatchResult(row.response_payload, {
                executionId: String(row.execution_id),
              }),
            },
          }
        }
        return {
          ok: true,
          data: {
            status: 'abandoned',
            executionId: String(row.execution_id),
            receipt: null,
          },
        }
      } catch (err) {
        return mapSupabaseMigrationError(
          normalizeThrownError(err),
          'Falha de comunicação ao abandonar a chave de confirmação no servidor.',
        )
      }
    },

    async listImportBatches(
      companyId: string,
      query?: MigrationBatchListQuery,
    ): Promise<MigrationServiceResult<MigrationBatchListResult>> {
      try {
        const { data, error } = await supabase.rpc('list_import_batches', {
          p_company_id: companyId,
          p_limit: query?.limit ?? 25,
          p_offset: query?.offset ?? 0,
        })
        if (error) {
          return mapSupabaseMigrationError(
            error,
            'Não foi possível carregar o histórico de lotes importados.',
          )
        }
        const rec = asRecord(data)
        return {
          ok: true,
          data: {
            companyId: String(rec.companyId ?? companyId),
            items: asArray(rec.items).map(parseBatchListItem),
            totalCount: Number(rec.totalCount ?? 0),
            limit: Number(rec.limit ?? query?.limit ?? 25),
            offset: Number(rec.offset ?? query?.offset ?? 0),
          },
        }
      } catch (err) {
        return mapSupabaseMigrationError(
          normalizeThrownError(err),
          'Falha de comunicação ao listar os lotes importados.',
        )
      }
    },

    async getImportBatchDetail(
      companyId: string,
      batchId: string,
    ): Promise<MigrationServiceResult<MigrationBatchDetail>> {
      try {
        const { data, error } = await supabase.rpc('get_import_batch_detail', {
          p_company_id: companyId,
          p_batch_id: batchId,
        })
        if (error) {
          return mapSupabaseMigrationError(
            error,
            'Não foi possível carregar os detalhes do lote importado.',
          )
        }
        const rec = asRecord(data)
        return {
          ok: true,
          data: {
            batch: parseConfirmBatchResult(rec.batch),
          },
        }
      } catch (err) {
        return mapSupabaseMigrationError(
          normalizeThrownError(err),
          'Falha de comunicação ao consultar o detalhe do lote.',
        )
      }
    },
  }
}
