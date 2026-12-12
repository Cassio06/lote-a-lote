import { describe, expect, it, beforeEach, vi } from 'vitest'
import {
  parseLegacyBusinessDate,
  parseMoneyCents,
  type LegacyBusinessDate,
  type MoneyCents,
} from '../domain/contracts'
import {
  MIGRATION_BATCH_CONFIRMATION_LIMITS,
  MIGRATION_CONFIRMATION_CONTRACT_VERSION,
  MIGRATION_CONFIRMATION_HASH_CONTRACT_TAG,
  MIGRATION_CONFIRMATION_LEGACY_CONTRACT_VERSION,
  MIGRATION_CONTRACT_VERSION,
  MIGRATION_LEGACY_NON_EFFECTS,
  MIGRATION_MAPPING_VERSION,
  MIGRATION_PENDING_POLICIES_SNAPSHOT,
  MIGRATION_REVERSAL_PENDING_STATE,
  assembleConfirmedBatchResult,
  assertValidCanonicalOrigin,
  buildCanonicalRowOriginKey,
  canonicalJsonStringify,
  clearAllPendingMigrationCommandMarkers,
  clearPendingMigrationCommandMarker,
  clearPendingMigrationCommandMarkersForUser,
  compareUnicodeCodePoints,
  computeMigrationCommandRequestHash,
  computeMigrationContentHash,
  createExpenseRowSubmissionFromPrepared,
  createSalesRowSubmissionFromPrepared,
  detectExpenseRowConflict,
  detectSalesRowConflict,
  evaluateIdempotentBatchCommand,
  evaluateMigrationBatchReview,
  formatExistingCandidateId,
  formatIntraBatchCandidateId,
  isReviewVersionValidForContent,
  isSameCanonicalOrigin,
  isUncertainMigrationOutcome,
  loadPendingMigrationCommandMarker,
  loadPendingMigrationCommandMarkers,
  parseMigrationReviewVersion,
  savePendingMigrationCommandMarker,
  serializeCanonicalMigrationBatch,
  toMigrationAuditProvenance,
  validateReviewedExpenseRow,
  validateReviewedSalesRow,
  type ConfirmMigrationBatchInput,
  type ExistingLegacyRecordSummary,
  type ExpenseConferenceRow,
  type MigrationAuditFileEntry,
  type MigrationExpenseRowSubmissionInput,
  type MigrationSalesRowSubmissionInput,
  type PersistedMigrationRecordIds,
  type PreparedProvenance,
  type PreparedSalesRow,
  type ReviewMigrationBatchInput,
  type StoredIdempotentCommandSnapshot,
} from './index'

const COMPANY_A = '11111111-1111-4111-8111-111111111111'
const COMPANY_B = '22222222-2222-4222-8222-222222222222'
const USER_OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const USER_OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const HASH_FILE_1 = 'a'.repeat(64)
const HASH_FILE_2 = 'b'.repeat(64)
const HASH_FILE_3 = 'c'.repeat(64)

const MARCH_2026: LegacyBusinessDate = parseLegacyBusinessDate({
  precision: 'month_only',
  competenceYear: 2026,
  competenceMonth: 3,
})

const APRIL_2026: LegacyBusinessDate = parseLegacyBusinessDate({
  precision: 'month_only',
  competenceYear: 2026,
  competenceMonth: 4,
})

const UNKNOWN_DATE: LegacyBusinessDate = parseLegacyBusinessDate({ precision: 'unknown' })

function cents(value: number): MoneyCents {
  return parseMoneyCents(value)
}

function makeProvenance(overrides: Partial<PreparedProvenance> = {}): PreparedProvenance {
  return {
    fileName: 'marco_2026_sintetico.xlsx',
    contentSha256: HASH_FILE_1,
    sheetName: 'Planilha de Lucro por Venda',
    sheetIndex: 0,
    rowNumber: 8,
    mappingVersion: MIGRATION_MAPPING_VERSION,
    preparedAt: '2026-12-11T18:00:00.000Z',
    ...overrides,
  }
}

function makeSalesRow(
  overrides: Partial<MigrationSalesRowSubmissionInput> & {
    readonly revisedOverrides?: Partial<MigrationSalesRowSubmissionInput['revised']>
    readonly originalOverrides?: Partial<MigrationSalesRowSubmissionInput['original']>
    readonly provenanceOverrides?: Partial<PreparedProvenance>
  } = {},
): MigrationSalesRowSubmissionInput {
  const provenance = makeProvenance(overrides.provenanceOverrides)
  return {
    rowId: overrides.rowId ?? `f1::s${provenance.sheetIndex}::r${provenance.rowNumber}`,
    selected: overrides.selected ?? true,
    provenance,
    original: {
      rawProductName: 'Placa Sintética RX 6600',
      normalizedProductName: 'Placa Sintética RX 6600',
      isNumericProductName: false,
      rawQuantity: '2',
      quantity: 2,
      rawUnitCost: 'R$ 900,00',
      unitCostCents: cents(90_000),
      isExplicitZeroCost: false,
      rawUnitSalePrice: 'R$ 1.250,00',
      unitSalePriceCents: cents(125_000),
      isExplicitZeroSalePrice: false,
      informedTotalCostCents: cents(180_000),
      informedTotalCostSource: 'formula_cache',
      informedTotalRevenueCents: cents(250_000),
      informedTotalRevenueSource: 'formula_cache',
      suggestedCompetence: MARCH_2026,
      originalIssues: [],
      ...overrides.original,
      ...overrides.originalOverrides,
    },
    revised: {
      productName: 'Placa Sintética RX 6600',
      numericProductNameConfirmed: false,
      quantity: 2,
      unitCostCents: cents(90_000),
      unitSalePriceCents: cents(125_000),
      zeroConfirmations: {
        unitCostZeroConfirmed: false,
        unitSalePriceZeroConfirmed: false,
      },
      subtotalDivergenceConfirmed: false,
      competence: MARCH_2026,
      notes: null,
      ...overrides.revisedOverrides,
    },
    disposition: overrides.disposition ?? 'confirm_legacy_sale',
    conflictResolution: overrides.conflictResolution ?? null,
    ongoingAcquisitionRef: overrides.ongoingAcquisitionRef ?? null,
  }
}

function makeExpenseRow(
  overrides: Partial<MigrationExpenseRowSubmissionInput> & {
    readonly revisedOverrides?: Partial<MigrationExpenseRowSubmissionInput['revised']>
    readonly originalOverrides?: Partial<MigrationExpenseRowSubmissionInput['original']>
    readonly provenanceOverrides?: Partial<PreparedProvenance>
  } = {},
): MigrationExpenseRowSubmissionInput {
  const provenance = makeProvenance({ rowNumber: 21, ...overrides.provenanceOverrides })
  return {
    rowId: overrides.rowId ?? `f1::s${provenance.sheetIndex}::expense::r${provenance.rowNumber}`,
    selected: overrides.selected ?? true,
    provenance,
    original: {
      label: 'Comissão sintética',
      sourceRowKind: 'expense_conference',
      percentBasisPoints: 1000, // 10,00%
      rawPercentText: '10%',
      baseCents: cents(250_000),
      calculatedAmountCents: cents(25_000),
      informedAmountCents: cents(25_000),
      informedAmountSource: 'formula_cache',
      divergenceCents: null,
      hasFormula: true,
      originalIssues: [],
      ...overrides.originalOverrides,
    },
    revised: {
      label: 'Comissão sintética',
      inputMode: 'percentage_of_base',
      percentBasisPoints: 1000,
      baseKind: 'selected_sales_revenue',
      baseCents: cents(250_000),
      fixedAmountCents: null,
      zeroConfirmations: {
        fixedAmountZeroConfirmed: false,
        percentZeroConfirmed: false,
      },
      divergenceConfirmed: false,
      acceptedByUser: true,
      competence: MARCH_2026,
      scopeRequest: 'legacy_period_history',
      notes: null,
      ...overrides.revisedOverrides,
    },
    disposition: overrides.disposition ?? 'confirm_legacy_expense',
    conflictResolution: overrides.conflictResolution ?? null,
  }
}

function makeAuditFiles(
  provenance: PreparedProvenance = makeProvenance(),
): readonly MigrationAuditFileEntry[] {
  return [
    {
      fileName: provenance.fileName,
      contentSha256: provenance.contentSha256,
      sheetName: provenance.sheetName,
      sheetIndex: provenance.sheetIndex,
      mappingVersion: provenance.mappingVersion,
      preparedAt: provenance.preparedAt,
    },
  ]
}

function makeExistingSaleRecord(
  overrides: Partial<ExistingLegacyRecordSummary> = {},
): ExistingLegacyRecordSummary {
  const provenance = toMigrationAuditProvenance(makeProvenance(), {
    importedByUserId: USER_OWNER,
    importedAt: '2026-12-10T12:00:00.000Z',
  })
  const companyId = overrides.companyId ?? COMPANY_A
  return {
    recordId: 'legacy-sale-001',
    recordKind: 'legacy_sale',
    companyId,
    canonicalOriginKey: buildCanonicalRowOriginKey({
      companyId,
      contentSha256: provenance.contentSha256,
      sheetIndex: provenance.sheetIndex,
      rowNumber: provenance.rowNumber,
    }),
    provenance,
    productOrLabel: 'Placa Sintética RX 6600',
    competence: MARCH_2026,
    quantity: 2,
    unitCostCents: cents(90_000),
    unitSalePriceCents: cents(125_000),
    totalCostCents: cents(180_000),
    totalRevenueCents: cents(250_000),
    expenseAmountCents: null,
    expensePercentBasisPoints: null,
    ...overrides,
  }
}

describe('MIG-02 · Contrato aditivo de confirmação, conflitos e reconciliação idempotente', () => {
  describe('Versão do contrato, estados pendentes D-11/D-18 e classificação de erros', () => {
    it('preserva contrato MIG-01 e expõe versão aditiva e políticas pendentes explícitas', () => {
      expect(MIGRATION_CONTRACT_VERSION).toBe('mig-01-contract.v1')
      expect(MIGRATION_CONFIRMATION_CONTRACT_VERSION).toBe('mig-02-contract.v2')
      expect(MIGRATION_CONFIRMATION_LEGACY_CONTRACT_VERSION).toBe('mig-02-contract.v1')
      expect(MIGRATION_CONFIRMATION_HASH_CONTRACT_TAG).toBe('mig-02-contract.v1')
      expect(MIGRATION_PENDING_POLICIES_SNAPSHOT).toEqual({
        consolidationWithOperational: 'pending_d11_d18_approval',
        expenseOperationalScope: 'pending_d11_d18_approval',
        ongoingOperationLinkPolicy: 'pending_d11_d18_approval',
        existingRecordLinkOrMergePolicy: 'pending_d11_d18_approval',
        batchReversalPolicy: 'pending_d11_d18_approval',
        bulkZeroConfirmationPolicy: 'pending_product_decision',
        reportExportPolicy: 'pending_product_decision',
        expenseDefaultBasePolicy: 'explicit_user_choice_no_silent_default',
        initialStockOpeningScope: 'deferred_to_mig03',
        patrimonySnapshotsScope: 'deferred_to_mig04',
      })
      expect(MIGRATION_REVERSAL_PENDING_STATE.policyStatus).toBe('pending_d11_d18_approval')
      expect(MIGRATION_REVERSAL_PENDING_STATE.undoAvailable).toBe(false)
      expect(MIGRATION_REVERSAL_PENDING_STATE.cascadeDeleteForbidden).toBe(true)
      expect(MIGRATION_LEGACY_NON_EFFECTS).toEqual({
        createsCashEntries: false,
        createsStockItems: false,
        createsOperationalSales: false,
        createsWarranties: false,
        altersOperationalProfit: false,
        recordsDayWhenMonthOnly: false,
      })
    })

    it('distingue resultado incerto (network/unknown) de recusa determinística', () => {
      expect(isUncertainMigrationOutcome('network')).toBe(true)
      expect(isUncertainMigrationOutcome('unknown')).toBe(true)
      expect(isUncertainMigrationOutcome('validation')).toBe(false)
      expect(isUncertainMigrationOutcome('review_version_mismatch')).toBe(false)
      expect(isUncertainMigrationOutcome('conflict_unresolved')).toBe(false)
      expect(isUncertainMigrationOutcome('concurrent_conflict_detected')).toBe(false)
      expect(isUncertainMigrationOutcome('idempotency_conflict')).toBe(false)
      expect(isUncertainMigrationOutcome('command_abandoned')).toBe(false)
      expect(isUncertainMigrationOutcome('pending_decision_scope')).toBe(false)
    })
  })

  describe('Identidade de origem por empresa + conteúdo + posição (CA-27)', () => {
    it('mantém a mesma chave anti-duplicata quando fileName ou mappingVersion muda', () => {
      const originA = {
        companyId: COMPANY_A,
        contentSha256: HASH_FILE_1.toUpperCase(),
        sheetIndex: 0,
        rowNumber: 8,
      }
      const originB = {
        companyId: COMPANY_A,
        contentSha256: HASH_FILE_1,
        sheetIndex: 0,
        rowNumber: 8,
      }
      expect(isSameCanonicalOrigin(originA, originB)).toBe(true)
      expect(buildCanonicalRowOriginKey(originA)).toBe(`${COMPANY_A}::${HASH_FILE_1}::s0::r8`)

      const renamedProvenance = toMigrationAuditProvenance(
        makeProvenance({ fileName: 'copia_marco_renomeada.xlsx', mappingVersion: 'mig-01.v2' }),
        { importedByUserId: USER_OWNER, importedAt: '2026-12-11T19:00:00.000Z' },
      )
      expect(renamedProvenance.fileName).toBe('copia_marco_renomeada.xlsx')
      expect(renamedProvenance.mappingVersion).toBe('mig-01.v2')
    })

    it('separa identidades entre empresas distintas e entre posições diferentes do mesmo arquivo', () => {
      const keyCompanyA = buildCanonicalRowOriginKey({
        companyId: COMPANY_A,
        contentSha256: HASH_FILE_1,
        sheetIndex: 0,
        rowNumber: 8,
      })
      const keyCompanyB = buildCanonicalRowOriginKey({
        companyId: COMPANY_B,
        contentSha256: HASH_FILE_1,
        sheetIndex: 0,
        rowNumber: 8,
      })
      const keyRow9 = buildCanonicalRowOriginKey({
        companyId: COMPANY_A,
        contentSha256: HASH_FILE_1,
        sheetIndex: 0,
        rowNumber: 9,
      })

      expect(keyCompanyA).not.toBe(keyCompanyB)
      expect(keyCompanyA).not.toBe(keyRow9)
    })

    it('rejeita identidade de origem malformada', () => {
      expect(() =>
        assertValidCanonicalOrigin({
          companyId: '  ',
          contentSha256: HASH_FILE_1,
          sheetIndex: 0,
          rowNumber: 8,
        }),
      ).toThrow(RangeError)

      expect(() =>
        assertValidCanonicalOrigin({
          companyId: COMPANY_A,
          contentSha256: 'hash-invalido',
          sheetIndex: 0,
          rowNumber: 8,
        }),
      ).toThrow(RangeError)

      expect(() =>
        assertValidCanonicalOrigin({
          companyId: COMPANY_A,
          contentSha256: HASH_FILE_1,
          sheetIndex: 0,
          rowNumber: 0,
        }),
      ).toThrow(RangeError)
    })
  })

  describe('P1.1 · Separação de hashes (anti-duplicata vs conteúdo/pedido vs contexto server-side), replay e concorrência', () => {
    it('altera contentHash e requestHash quando mudam original, proveniência ou auditFiles, preservando chave anti-duplicata', async () => {
      const baseRow = makeSalesRow({ rowId: 'r8' })
      const baseExpense = makeExpenseRow({ rowId: 'e21' })
      const baseInput: ReviewMigrationBatchInput = {
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(baseRow.provenance),
        salesRows: [baseRow],
        expenseRows: [baseExpense],
      }
      const baseHash = await computeMigrationContentHash(baseInput)

      // 1. Mudar original.informedTotalRevenueCents (muda validação de divergência) altera contentHash
      const changedOriginalTotal: ReviewMigrationBatchInput = {
        ...baseInput,
        salesRows: [makeSalesRow({ rowId: 'r8', originalOverrides: { informedTotalRevenueCents: cents(260_000) } })],
      }
      expect(await computeMigrationContentHash(changedOriginalTotal)).not.toBe(baseHash)

      // 2. Mudar original.sourceRowKind em despesa (ex.: control_final_report) altera contentHash
      const changedExpenseSourceKind: ReviewMigrationBatchInput = {
        ...baseInput,
        expenseRows: [makeExpenseRow({ rowId: 'e21', originalOverrides: { sourceRowKind: 'control_final_report' } })],
      }
      expect(await computeMigrationContentHash(changedExpenseSourceKind)).not.toBe(baseHash)

      // 3. Mudar metadados de proveniência (fileName / mappingVersion) altera contentHash e requestHash,
      //    mas preserva a mesma chave canônica anti-duplicata
      const renamedProvenanceRow = makeSalesRow({
        rowId: 'r8',
        provenanceOverrides: { fileName: 'outro_nome.xlsx', mappingVersion: 'mig-01.v2' },
      })
      const changedProvenance: ReviewMigrationBatchInput = {
        ...baseInput,
        salesRows: [renamedProvenanceRow],
      }
      expect(await computeMigrationContentHash(changedProvenance)).not.toBe(baseHash)
      expect(
        buildCanonicalRowOriginKey({
          companyId: COMPANY_A,
          contentSha256: baseRow.provenance.contentSha256,
          sheetIndex: baseRow.provenance.sheetIndex,
          rowNumber: baseRow.provenance.rowNumber,
        }),
      ).toBe(
        buildCanonicalRowOriginKey({
          companyId: COMPANY_A,
          contentSha256: renamedProvenanceRow.provenance.contentSha256,
          sheetIndex: renamedProvenanceRow.provenance.sheetIndex,
          rowNumber: renamedProvenanceRow.provenance.rowNumber,
        }),
      )

      // 4. Mudar auditFiles altera contentHash e requestHash
      const changedAuditFiles: ReviewMigrationBatchInput = {
        ...baseInput,
        auditFiles: makeAuditFiles(makeProvenance({ fileName: 'audit_alterado.xlsx' })),
      }
      expect(await computeMigrationContentHash(changedAuditFiles)).not.toBe(baseHash)

      // 5. Reusar a mesma chave idempotente com auditFiles ou original divergente gera idempotency_conflict
      const baseReview = await evaluateMigrationBatchReview(baseInput)
      const baseConfirm: ConfirmMigrationBatchInput = {
        ...baseInput,
        idempotencyKey: 'idem-p11-hash-binding',
        expectedReviewVersion: baseReview.reviewVersion,
        userConfirmedEffect: true,
      }
      const baseReqHash = await computeMigrationCommandRequestHash(baseConfirm)
      const baseReceipt = await assembleConfirmedBatchResult({
        input: baseConfirm,
        review: baseReview,
        persistedIds: {
          salesRecordIdsByRowId: { r8: 'db-sale-1' },
          expenseRecordIdsByRowId: { e21: 'db-exp-1' },
        },
        batchId: 'db-batch-1',
        executionId: 'db-exec-1',
        confirmedByUserId: USER_OWNER,
        confirmedAt: '2026-12-11T20:00:00.000Z',
      })

      const stored: StoredIdempotentCommandSnapshot = {
        companyId: COMPANY_A,
        commandType: 'confirm_migration_batch',
        idempotencyKey: 'idem-p11-hash-binding',
        actorUserId: USER_OWNER,
        requestHash: baseReqHash,
        status: 'completed',
        executionId: 'db-exec-1',
        receipt: baseReceipt,
      }

      const conflictOriginal = await evaluateIdempotentBatchCommand({
        input: {
          ...changedOriginalTotal,
          idempotencyKey: 'idem-p11-hash-binding',
          expectedReviewVersion: baseReview.reviewVersion,
          userConfirmedEffect: true,
        },
        actorUserId: USER_OWNER,
        existingCommands: [stored],
      })
      expect(conflictOriginal.decision).toBe('idempotency_conflict')

      const conflictAudit = await evaluateIdempotentBatchCommand({
        input: {
          ...changedAuditFiles,
          idempotencyKey: 'idem-p11-hash-binding',
          expectedReviewVersion: baseReview.reviewVersion,
          userConfirmedEffect: true,
        },
        actorUserId: USER_OWNER,
        existingCommands: [stored],
      })
      expect(conflictAudit.decision).toBe('idempotency_conflict')
    })

    it('no retry já confirmado devolve o recibo anterior mesmo depois de o próprio commit popular existingRecords', async () => {
      const row = makeSalesRow({ rowId: 'r8' })
      const reviewInput: ReviewMigrationBatchInput = {
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(row.provenance),
        salesRows: [row],
        expenseRows: [],
      }
      const preflight = await evaluateMigrationBatchReview(reviewInput, {
        serverBusinessDate: '2026-12-11',
        serverTimezone: 'America/Sao_Paulo',
        existingRecords: [],
      })
      const confirmInput: ConfirmMigrationBatchInput = {
        ...reviewInput,
        idempotencyKey: 'idem-retry-after-commit',
        expectedReviewVersion: preflight.reviewVersion,
        userConfirmedEffect: true,
      }

      const first = await evaluateIdempotentBatchCommand({
        input: confirmInput,
        actorUserId: USER_OWNER,
        existingCommands: [],
        serverContext: {
          serverBusinessDate: '2026-12-11',
          serverTimezone: 'America/Sao_Paulo',
          existingRecords: [],
        },
      })
      expect(first.decision).toBe('execute_new')
      if (first.decision !== 'execute_new') {
        throw new Error('Esperado execute_new')
      }

      const committedReceipt = await assembleConfirmedBatchResult({
        input: confirmInput,
        review: first.liveReview,
        persistedIds: {
          salesRecordIdsByRowId: { r8: 'db-sale-committed-1' },
          expenseRecordIdsByRowId: {},
        },
        batchId: 'db-batch-committed-1',
        executionId: 'db-exec-committed-1',
        confirmedByUserId: USER_OWNER,
        confirmedAt: '2026-12-11T20:05:00.000Z',
      })

      // O próprio commit agora existe em existingRecords — retry equivalente NÃO pode invalidar!
      const postCommitExisting = makeExistingSaleRecord({
        recordId: 'db-sale-committed-1',
      })
      const retry = await evaluateIdempotentBatchCommand({
        input: confirmInput,
        actorUserId: USER_OWNER,
        existingCommands: [
          {
            companyId: COMPANY_A,
            commandType: 'confirm_migration_batch',
            idempotencyKey: 'idem-retry-after-commit',
            actorUserId: USER_OWNER,
            requestHash: first.requestHash,
            status: 'completed',
            executionId: 'db-exec-committed-1',
            receipt: committedReceipt,
          },
        ],
        serverContext: {
          serverBusinessDate: '2026-12-12', // até o dia de negócio pode ter avançado no retry
          serverTimezone: 'America/Sao_Paulo',
          existingRecords: [postCommitExisting],
        },
      })

      expect(retry.decision).toBe('replay_completed')
      if (retry.decision === 'replay_completed') {
        expect(retry.receipt.replayed).toBe(true)
        expect(retry.receipt.batchId).toBe('db-batch-committed-1')
        expect(retry.receipt.rowOutcomes[0]?.createdLegacyRecordId).toBe('db-sale-committed-1')
      }
    })

    it('no primeiro commit detecta conflito concorrente (nova origem ou similaridade no banco) e exige nova revisão', async () => {
      const row = makeSalesRow({
        rowId: 'r8-file2',
        provenanceOverrides: { fileName: 'marco_v2.xlsx', contentSha256: HASH_FILE_2 },
      })
      const reviewInput: ReviewMigrationBatchInput = {
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(row.provenance),
        salesRows: [row],
        expenseRows: [],
      }

      // Pré-voo viu banco vazio
      const preflight = await evaluateMigrationBatchReview(reviewInput, {
        serverBusinessDate: '2026-12-11',
        serverTimezone: 'America/Sao_Paulo',
        existingRecords: [],
      })
      expect(preflight.canConfirm).toBe(true)
      const parsed = parseMigrationReviewVersion(preflight.reviewVersion)
      expect(parsed).toEqual({
        contentHash: preflight.contentHash,
        reviewContextHash: preflight.reviewContextHash,
      })

      // Outra sessão confirmou registro semelhante antes do primeiro commit
      const concurrentExisting = makeExistingSaleRecord({ recordId: 'concurrent-sale-99' })
      const commitDecision = await evaluateIdempotentBatchCommand({
        input: {
          ...reviewInput,
          idempotencyKey: 'idem-first-commit-concurrent',
          expectedReviewVersion: preflight.reviewVersion,
          userConfirmedEffect: true,
        },
        actorUserId: USER_OWNER,
        existingCommands: [],
        serverContext: {
          serverBusinessDate: '2026-12-11',
          serverTimezone: 'America/Sao_Paulo',
          existingRecords: [concurrentExisting],
        },
      })

      expect(commitDecision.decision).toBe('concurrent_conflict_detected')
      if (commitDecision.decision === 'concurrent_conflict_detected') {
        expect(commitDecision.conflictingRowIds).toEqual(['r8-file2'])
        expect(commitDecision.currentReviewVersion).not.toBe(preflight.reviewVersion)
        expect(commitDecision.liveReview.canConfirm).toBe(false)
        expect(commitDecision.liveReview.salesRows[0]?.conflict?.candidateIds).toEqual([
          formatExistingCandidateId('concurrent-sale-99'),
        ])
      }
    })
  })

  describe('P1.2 · Correspondência estrita por identidade estável em reordenação e IDs persistidos', () => {
    it('preserva centavos, origens e IDs persistidos quando vendas e despesas vêm reordenadas entre pré-voo e confirmação', async () => {
      const saleA = makeSalesRow({
        rowId: 'sale-a',
        provenanceOverrides: { rowNumber: 8 },
        originalOverrides: {
          rawProductName: 'GPU Sintética A',
          normalizedProductName: 'GPU Sintética A',
          informedTotalCostCents: cents(100_000),
          informedTotalRevenueCents: cents(150_000),
        },
        revisedOverrides: {
          productName: 'GPU Sintética A',
          quantity: 1,
          unitCostCents: cents(100_000),
          unitSalePriceCents: cents(150_000),
        },
      })
      const saleB = makeSalesRow({
        rowId: 'sale-b',
        provenanceOverrides: { rowNumber: 9 },
        originalOverrides: {
          rawProductName: 'Fonte Sintética B',
          normalizedProductName: 'Fonte Sintética B',
          informedTotalCostCents: cents(30_000),
          informedTotalRevenueCents: cents(45_000),
        },
        revisedOverrides: {
          productName: 'Fonte Sintética B',
          quantity: 3,
          unitCostCents: cents(10_000),
          unitSalePriceCents: cents(15_000),
        },
      })

      const expA = makeExpenseRow({
        rowId: 'exp-a',
        provenanceOverrides: { rowNumber: 21 },
        originalOverrides: {
          label: 'Comissão A',
          informedAmountCents: cents(25_000),
        },
        revisedOverrides: {
          label: 'Comissão A',
          inputMode: 'fixed_amount',
          percentBasisPoints: null,
          baseKind: null,
          baseCents: null,
          fixedAmountCents: cents(25_000),
          acceptedByUser: true,
        },
      })
      const expB = makeExpenseRow({
        rowId: 'exp-b',
        provenanceOverrides: { rowNumber: 22 },
        originalOverrides: {
          label: 'Frete B',
          informedAmountCents: cents(7_500),
        },
        revisedOverrides: {
          label: 'Frete B',
          inputMode: 'fixed_amount',
          percentBasisPoints: null,
          baseKind: null,
          baseCents: null,
          fixedAmountCents: cents(7_500),
          acceptedByUser: true,
        },
      })

      // Pré-voo em ordem [A, B]
      const preflight = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(),
        salesRows: [saleA, saleB],
        expenseRows: [expA, expB],
      })
      expect(preflight.canConfirm).toBe(true)

      // Confirmação chega em ordem invertida [B, A]
      const reorderedConfirm: ConfirmMigrationBatchInput = {
        companyId: COMPANY_A,
        idempotencyKey: 'idem-reordered-exact',
        expectedReviewVersion: preflight.reviewVersion,
        userConfirmedEffect: true,
        auditFiles: makeAuditFiles(),
        salesRows: [saleB, saleA],
        expenseRows: [expB, expA],
      }

      expect(await isReviewVersionValidForContent(preflight.reviewVersion, reorderedConfirm)).toBe(
        true,
      )

      const persistedIds: PersistedMigrationRecordIds = {
        salesRecordIdsByRowId: {
          'sale-a': 'pg-sale-uuid-a',
          'sale-b': 'pg-sale-uuid-b',
        },
        expenseRecordIdsByRowId: {
          'exp-a': 'pg-exp-uuid-a',
          'exp-b': 'pg-exp-uuid-b',
        },
      }

      const receipt = await assembleConfirmedBatchResult({
        input: reorderedConfirm,
        review: preflight,
        persistedIds,
        batchId: 'pg-batch-reordered',
        executionId: 'pg-exec-reordered',
        confirmedByUserId: USER_OWNER,
        confirmedAt: '2026-12-11T20:10:00.000Z',
      })

      // Nenhum cruzamento de valores, origens ou IDs persistidos!
      const outcomeSaleB = receipt.rowOutcomes.find((o) => o.rowId === 'sale-b')!
      const outcomeSaleA = receipt.rowOutcomes.find((o) => o.rowId === 'sale-a')!
      expect(outcomeSaleB.createdLegacyRecordId).toBe('pg-sale-uuid-b')
      expect(outcomeSaleB.calculatedTotalCostCents).toBe(30_000)
      expect(outcomeSaleB.calculatedTotalRevenueCents).toBe(45_000)
      expect(outcomeSaleB.provenance.rowNumber).toBe(9)

      expect(outcomeSaleA.createdLegacyRecordId).toBe('pg-sale-uuid-a')
      expect(outcomeSaleA.calculatedTotalCostCents).toBe(100_000)
      expect(outcomeSaleA.calculatedTotalRevenueCents).toBe(150_000)
      expect(outcomeSaleA.provenance.rowNumber).toBe(8)

      const outcomeExpB = receipt.expenseOutcomes.find((o) => o.rowId === 'exp-b')!
      const outcomeExpA = receipt.expenseOutcomes.find((o) => o.rowId === 'exp-a')!
      expect(outcomeExpB.createdLegacyExpenseId).toBe('pg-exp-uuid-b')
      expect(outcomeExpB.resolvedAmountCents).toBe(7_500)
      expect(outcomeExpB.provenance.rowNumber).toBe(22)

      expect(outcomeExpA.createdLegacyExpenseId).toBe('pg-exp-uuid-a')
      expect(outcomeExpA.resolvedAmountCents).toBe(25_000)
      expect(outcomeExpA.provenance.rowNumber).toBe(21)
    })

    it('recusa revisão incompatível (empresa, versão, seleção/conteúdo, rowId duplicado/ausente e persistedIds inválidos)', async () => {
      const saleA = makeSalesRow({ rowId: 'sale-a', provenanceOverrides: { rowNumber: 8 } })
      const saleIgnored = makeSalesRow({
        rowId: 'sale-ignored',
        disposition: 'ignore',
        provenanceOverrides: { rowNumber: 9 },
      })

      const preflight = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(),
        salesRows: [saleA, saleIgnored],
        expenseRows: [],
      })

      const validConfirm: ConfirmMigrationBatchInput = {
        companyId: COMPANY_A,
        idempotencyKey: 'idem-strict-checks',
        expectedReviewVersion: preflight.reviewVersion,
        userConfirmedEffect: true,
        auditFiles: makeAuditFiles(),
        salesRows: [saleA, saleIgnored],
        expenseRows: [],
      }

      // 1. Cruzamento de empresa
      await expect(
        assembleConfirmedBatchResult({
          input: { ...validConfirm, companyId: COMPANY_B },
          review: preflight,
          persistedIds: { salesRecordIdsByRowId: { 'sale-a': 'pg-1' }, expenseRecordIdsByRowId: {} },
          batchId: 'b1',
          executionId: 'e1',
          confirmedByUserId: USER_OWNER,
          confirmedAt: '2026-12-11T20:15:00.000Z',
        }),
      ).rejects.toThrow(/companyId/i)

      // 2. Divergência de reviewVersion
      await expect(
        assembleConfirmedBatchResult({
          input: { ...validConfirm, expectedReviewVersion: `${'0'.repeat(64)}.${'0'.repeat(64)}` },
          review: preflight,
          persistedIds: { salesRecordIdsByRowId: { 'sale-a': 'pg-1' }, expenseRecordIdsByRowId: {} },
          batchId: 'b1',
          executionId: 'e1',
          confirmedByUserId: USER_OWNER,
          confirmedAt: '2026-12-11T20:15:00.000Z',
        }),
      ).rejects.toThrow(/reviewVersion/i)

      // 3. Seleção alterada sem refazer revisão (contentHash diverge)
      await expect(
        assembleConfirmedBatchResult({
          input: { ...validConfirm, salesRows: [{ ...saleA, selected: false }, saleIgnored] },
          review: preflight,
          persistedIds: { salesRecordIdsByRowId: {}, expenseRecordIdsByRowId: {} },
          batchId: 'b1',
          executionId: 'e1',
          confirmedByUserId: USER_OWNER,
          confirmedAt: '2026-12-11T20:15:00.000Z',
        }),
      ).rejects.toThrow(/contentHash/i)

      // 4. ID persistido ausente para linha confirmada
      await expect(
        assembleConfirmedBatchResult({
          input: validConfirm,
          review: preflight,
          persistedIds: { salesRecordIdsByRowId: {}, expenseRecordIdsByRowId: {} },
          batchId: 'b1',
          executionId: 'e1',
          confirmedByUserId: USER_OWNER,
          confirmedAt: '2026-12-11T20:15:00.000Z',
        }),
      ).rejects.toThrow(/ID persistido ausente/i)

      // 5. ID persistido indevido em linha ignorada
      await expect(
        assembleConfirmedBatchResult({
          input: validConfirm,
          review: preflight,
          persistedIds: {
            salesRecordIdsByRowId: { 'sale-a': 'pg-1', 'sale-ignored': 'pg-stray' },
            expenseRecordIdsByRowId: {},
          },
          batchId: 'b1',
          executionId: 'e1',
          confirmedByUserId: USER_OWNER,
          confirmedAt: '2026-12-11T20:15:00.000Z',
        }),
      ).rejects.toThrow(/não confirmada/i)

      // 6. rowId duplicado ou ausente no pré-voo é recusado deterministicamente
      const dupIdReview = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(),
        salesRows: [
          makeSalesRow({ rowId: 'same-id', provenanceOverrides: { rowNumber: 8 } }),
          makeSalesRow({ rowId: 'same-id', provenanceOverrides: { rowNumber: 9 } }),
        ],
        expenseRows: [],
      })
      expect(dupIdReview.canConfirm).toBe(false)
      expect(dupIdReview.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'duplicate_row_id_in_batch', field: 'row' }),
        ]),
      )

      const blankIdReview = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(),
        salesRows: [makeSalesRow({ rowId: '   ', provenanceOverrides: { rowNumber: 8 } })],
        expenseRows: [],
      })
      expect(blankIdReview.canConfirm).toBe(false)
      expect(blankIdReview.fieldErrors).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'invalid_row_id', field: 'row' })]),
      )
    })
  })

  describe('P1.3 · Similaridade intra-lote entre arquivos diferentes (CA-28 em rodada conjunta)', () => {
    it('expõe conflito no pré-voo quando duas planilhas diferentes trazem linha semelhante juntas e vincula decisão ao conjunto mostrado', async () => {
      const file1Row = makeSalesRow({
        rowId: 'f1::r8',
        provenanceOverrides: { fileName: 'marco_original.xlsx', contentSha256: HASH_FILE_1, rowNumber: 8 },
      })
      const file2Row = makeSalesRow({
        rowId: 'f2::r8',
        provenanceOverrides: { fileName: 'marco_revisado.xlsx', contentSha256: HASH_FILE_2, rowNumber: 8 },
      })
      const auditFiles = [
        ...makeAuditFiles(file1Row.provenance),
        ...makeAuditFiles(file2Row.provenance),
      ]

      // 1. Sem decisão explícita => ambas bloqueadas no pré-voo
      const unresolved = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles,
        salesRows: [file1Row, file2Row],
        expenseRows: [],
      })
      expect(unresolved.canConfirm).toBe(false)
      expect(unresolved.salesRows[0]?.conflict?.kind).toBe('similar_cross_file_record')
      expect(unresolved.salesRows[0]?.conflict?.sourceScope).toBe('intra_batch_cross_file')
      expect(unresolved.salesRows[0]?.conflict?.candidateIds).toEqual([
        formatIntraBatchCandidateId('f2::r8'),
      ])
      expect(unresolved.salesRows[1]?.conflict?.candidateIds).toEqual([
        formatIntraBatchCandidateId('f1::r8'),
      ])
      expect(unresolved.salesRows[0]?.reviewState).toBe('conflict_unresolved')
      expect(unresolved.salesRows[1]?.reviewState).toBe('conflict_unresolved')

      // 2. Decisão sem acknowledgedCandidateIds (ou conjunto incompleto) é bloqueada por conflict_candidates_changed
      const missingAck = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles,
        salesRows: [
          { ...file1Row, conflictResolution: { action: 'import_as_distinct_occurrence' } },
          { ...file2Row, conflictResolution: { action: 'import_as_distinct_occurrence', acknowledgedCandidateIds: ['batch:outro-inexistente'] } },
        ],
        expenseRows: [],
      })
      expect(missingAck.canConfirm).toBe(false)
      expect(missingAck.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rowId: 'f1::r8', code: 'conflict_candidates_changed' }),
          expect.objectContaining({ rowId: 'f2::r8', code: 'conflict_candidates_changed' }),
        ]),
      )

      // 3. Ambas confirmam explicitamente cientes do par => ambas elegíveis como ocorrências distintas
      const bothDistinct = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles,
        salesRows: [
          {
            ...file1Row,
            conflictResolution: {
              action: 'import_as_distinct_occurrence',
              acknowledgedCandidateIds: [formatIntraBatchCandidateId('f2::r8')],
            },
          },
          {
            ...file2Row,
            conflictResolution: {
              action: 'import_as_distinct_occurrence',
              acknowledgedCandidateIds: [formatIntraBatchCandidateId('f1::r8')],
            },
          },
        ],
        expenseRows: [],
      })
      expect(bothDistinct.canConfirm).toBe(true)
      expect(bothDistinct.effectSummary.salesReadyToConfirmCount).toBe(2)
      expect(bothDistinct.effectSummary.conflictsResolvedAsDistinctCount).toBe(2)

      // 4. Descartar a duplicata da 2ª planilha desbloqueia a 1ª sem atrito
      const discardSecond = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles,
        salesRows: [
          file1Row,
          {
            ...file2Row,
            conflictResolution: {
              action: 'discard_as_same_record',
              acknowledgedCandidateIds: [formatIntraBatchCandidateId('f1::r8')],
            },
          },
        ],
        expenseRows: [],
      })
      expect(discardSecond.canConfirm).toBe(true)
      expect(discardSecond.effectSummary.salesReadyToConfirmCount).toBe(1)
      expect(discardSecond.effectSummary.salesIgnoredCount).toBe(1)

      // 5. Terceiro arquivo semelhante adicionado invalida decisão que só reconhecia 1 candidato
      const file3Row = makeSalesRow({
        rowId: 'f3::r8',
        provenanceOverrides: { fileName: 'marco_v3.xlsx', contentSha256: HASH_FILE_3, rowNumber: 8 },
      })
      const thirdAdded = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: [...auditFiles, ...makeAuditFiles(file3Row.provenance)],
        salesRows: [
          {
            ...file1Row,
            conflictResolution: {
              action: 'import_as_distinct_occurrence',
              acknowledgedCandidateIds: [formatIntraBatchCandidateId('f2::r8')], // falta f3::r8!
            },
          },
          file2Row,
          file3Row,
        ],
        expenseRows: [],
      })
      expect(thirdAdded.canConfirm).toBe(false)
      expect(thirdAdded.salesRows[0]?.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rowId: 'f1::r8', code: 'conflict_candidates_changed' }),
        ]),
      )

      // 6. Combinação de existente no banco + outro arquivo no mesmo lote exige reconhecer ambos
      const existing = makeExistingSaleRecord({ recordId: 'existing-db-1' })
      const combined = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: [...makeAuditFiles(file2Row.provenance), ...makeAuditFiles(file3Row.provenance)],
          salesRows: [file2Row, file3Row],
          expenseRows: [],
        },
        { existingRecords: [existing] },
      )
      expect(combined.salesRows[0]?.conflict?.sourceScope).toBe('existing_and_intra_batch')
      expect(combined.salesRows[0]?.conflict?.candidateIds).toEqual([
        formatIntraBatchCandidateId('f3::r8'),
        formatExistingCandidateId('existing-db-1'),
      ].sort())

      // 7. Preserva D-11/D-18: vínculo/mesclagem em conflito intra-lote segue bloqueado
      const linkBlocked = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles,
        salesRows: [
          file1Row,
          { ...file2Row, conflictResolution: { action: 'link_existing_pending_decision' } },
        ],
        expenseRows: [],
      })
      expect(linkBlocked.canConfirm).toBe(false)
      expect(linkBlocked.salesRows[1]?.reviewState).toBe('pending_decision_blocked')
      expect(linkBlocked.salesRows[1]?.fieldErrors[0]?.pendingDecisionId).toBe('D-11_D-18')
    })

    it('detecta similaridade intra-lote em despesas de arquivos diferentes sem bloquear duas despesas na mesma planilha', async () => {
      const expFile1 = makeExpenseRow({
        rowId: 'exp-f1',
        provenanceOverrides: { fileName: 'marco_1.xlsx', contentSha256: HASH_FILE_1, rowNumber: 21 },
      })
      const expFile2 = makeExpenseRow({
        rowId: 'exp-f2',
        provenanceOverrides: { fileName: 'marco_2.xlsx', contentSha256: HASH_FILE_2, rowNumber: 21 },
      })

      // Rodada conjunta de 2 arquivos diferentes => conflito no pré-voo
      const unresolved = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: [...makeAuditFiles(expFile1.provenance), ...makeAuditFiles(expFile2.provenance)],
        salesRows: [],
        expenseRows: [expFile1, expFile2],
      })
      expect(unresolved.canConfirm).toBe(false)
      expect(unresolved.expenseRows[0]?.conflict?.sourceScope).toBe('intra_batch_cross_file')
      expect(unresolved.expenseRows[0]?.reviewState).toBe('conflict_unresolved')

      // Confirmar ambas como ocorrências distintas com acknowledgedCandidateIds => sucesso
      const resolvedBoth = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: [...makeAuditFiles(expFile1.provenance), ...makeAuditFiles(expFile2.provenance)],
        salesRows: [],
        expenseRows: [
          {
            ...expFile1,
            conflictResolution: {
              action: 'import_as_distinct_occurrence',
              acknowledgedCandidateIds: [formatIntraBatchCandidateId('exp-f2')],
            },
          },
          {
            ...expFile2,
            conflictResolution: {
              action: 'import_as_distinct_occurrence',
              acknowledgedCandidateIds: [formatIntraBatchCandidateId('exp-f1')],
            },
          },
        ],
      })
      expect(resolvedBoth.canConfirm).toBe(true)
      expect(resolvedBoth.effectSummary.expensesReadyToConfirmCount).toBe(2)

      // Duas linhas na MESMA planilha (mesmo contentSha256, rowNumber 21 e 22) => sem conflito
      const expSameFileRow22 = makeExpenseRow({
        rowId: 'exp-f1-r22',
        provenanceOverrides: { fileName: 'marco_1.xlsx', contentSha256: HASH_FILE_1, rowNumber: 22 },
      })
      const sameFileReview = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(expFile1.provenance),
        salesRows: [],
        expenseRows: [expFile1, expSameFileRow22],
      })
      expect(sameFileReview.canConfirm).toBe(true)
      expect(sameFileReview.expenseRows[0]?.conflict).toBeNull()
      expect(sameFileReview.expenseRows[1]?.conflict).toBeNull()
    })
  })

  describe('Distinção entre origem repetida (CA-27), similaridade contra banco (CA-28) e vendas legítimas repetidas', () => {
    it('classifica reimportação de conteúdo idêntico com nome e mappingVersion novos como origem repetida sem duplicar', async () => {
      const existing = makeExistingSaleRecord()
      const renamedRow = makeSalesRow({
        rowId: 'renamed::r8',
        provenanceOverrides: {
          fileName: 'marco_2026_copia_v2.xlsx',
          mappingVersion: 'mig-01.v2',
          contentSha256: HASH_FILE_1,
          sheetIndex: 0,
          rowNumber: 8,
        },
      })

      const conflict = detectSalesRowConflict(COMPANY_A, renamedRow, [existing])
      expect(conflict?.kind).toBe('exact_origin_already_confirmed')
      expect(conflict?.revisionDiffersFromExisting).toBe(false)
      expect(conflict?.allowedActions).toEqual(['keep_existing_history'])
      expect(conflict?.allowedActions).not.toContain('import_as_distinct_occurrence')

      const review = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(renamedRow.provenance),
          salesRows: [renamedRow],
          expenseRows: [],
        },
        { existingRecords: [existing] },
      )

      expect(review.canConfirm).toBe(true)
      expect(review.salesRows[0]?.reviewState).toBe('already_existing_same_origin')
      expect(review.effectSummary.salesAlreadyExistingCount).toBe(1)
      expect(review.effectSummary.salesReadyToConfirmCount).toBe(0)

      const receipt = await assembleConfirmedBatchResult({
        input: {
          companyId: COMPANY_A,
          idempotencyKey: 'key-reimport-same-origin',
          expectedReviewVersion: review.reviewVersion,
          userConfirmedEffect: true,
          auditFiles: makeAuditFiles(renamedRow.provenance),
          salesRows: [renamedRow],
          expenseRows: [],
        },
        review,
        persistedIds: { salesRecordIdsByRowId: {}, expenseRecordIdsByRowId: {} },
        batchId: 'batch-1',
        executionId: 'exec-1',
        confirmedByUserId: USER_OWNER,
        confirmedAt: '2026-12-11T19:00:00.000Z',
      })

      expect(receipt.rowOutcomes[0]?.outcomeStatus).toBe('already_processed_same_origin')
      expect(receipt.rowOutcomes[0]?.createdLegacyRecordId).toBeNull()
      expect(receipt.rowOutcomes[0]?.existingRecordId).toBe('legacy-sale-001')
    })

    it('reimportação da mesma origem com custo ausente nos dois lados compara o custo como igual', () => {
      const existing = makeExistingSaleRecord({ unitCostCents: null, totalCostCents: null })
      const absentRow = makeSalesRow({
        originalOverrides: { informedTotalCostCents: null },
        revisedOverrides: {
          unitCostCents: null,
          zeroConfirmations: {
            unitCostZeroConfirmed: false,
            unitSalePriceZeroConfirmed: false,
            unitCostAbsentConfirmed: true,
          },
        },
      })
      const sameOrigin = validateReviewedSalesRow(absentRow, { companyId: COMPANY_A, existingRecords: [existing] })
      const cost = sameOrigin.conflict?.fieldComparisons.find((entry) => entry.field === 'unitCostCents')
      expect(sameOrigin.conflict?.kind).toBe('exact_origin_already_confirmed')
      expect(cost?.comparison).toBe('equal')
      // Ausente contra custo conhecido, e zero contra ausente, continuam diferentes.
      const knownExisting = makeExistingSaleRecord()
      const againstKnown = validateReviewedSalesRow(absentRow, { companyId: COMPANY_A, existingRecords: [knownExisting] })
      expect(againstKnown.conflict?.fieldComparisons.find((entry) => entry.field === 'unitCostCents')?.comparison).toBe('different')
      const zeroExisting = makeExistingSaleRecord({ unitCostCents: cents(0), totalCostCents: cents(0) })
      const againstZero = validateReviewedSalesRow(absentRow, { companyId: COMPANY_A, existingRecords: [zeroExisting] })
      expect(againstZero.conflict?.fieldComparisons.find((entry) => entry.field === 'unitCostCents')?.comparison).toBe('different')
    })

    it('bloqueia sobrescrita silenciosa quando mesma origem já confirmada recebe valores revisados diferentes', () => {
      const existing = makeExistingSaleRecord()
      const editedSameOrigin = makeSalesRow({
        revisedOverrides: { unitSalePriceCents: cents(140_000), subtotalDivergenceConfirmed: true },
      })

      const result = validateReviewedSalesRow(editedSameOrigin, {
        companyId: COMPANY_A,
        existingRecords: [existing],
      })

      expect(result.conflict?.kind).toBe('exact_origin_already_confirmed')
      expect(result.conflict?.revisionDiffersFromExisting).toBe(true)
      expect(result.reviewState).toBe('pending_decision_blocked')
      expect(result.fieldErrors.some((e) => e.code === 'same_origin_revision_pending_decision')).toBe(true)
    })

    it('classifica arquivo modificado semelhante contra banco como conflito revisável por linha (CA-28)', async () => {
      const existing = makeExistingSaleRecord()
      const similarCrossFileRow = makeSalesRow({
        rowId: 'file2::r8',
        provenanceOverrides: {
          fileName: 'marco_2026_revisado.xlsx',
          contentSha256: HASH_FILE_2,
          rowNumber: 8,
        },
      })

      const unresolved = validateReviewedSalesRow(similarCrossFileRow, {
        companyId: COMPANY_A,
        existingRecords: [existing],
      })
      expect(unresolved.conflict?.kind).toBe('similar_cross_file_record')
      expect(unresolved.conflict?.sourceScope).toBe('existing_record')
      expect(unresolved.conflict?.candidateIds).toEqual([
        formatExistingCandidateId('legacy-sale-001'),
      ])
      expect(unresolved.conflict?.fieldComparisons[0]?.comparison).toBe('equal')
      expect(unresolved.reviewState).toBe('conflict_unresolved')

      // Com decisão explícita reconhecendo o candidato => confirma legitimamente
      const distinctRow: MigrationSalesRowSubmissionInput = {
        ...similarCrossFileRow,
        conflictResolution: {
          action: 'import_as_distinct_occurrence',
          acknowledgedCandidateIds: [formatExistingCandidateId('legacy-sale-001')],
          note: 'Segunda venda no mesmo mês',
        },
      }
      const reviewDistinct = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(distinctRow.provenance),
          salesRows: [distinctRow],
          expenseRows: [],
        },
        { existingRecords: [existing] },
      )
      expect(reviewDistinct.canConfirm).toBe(true)
      expect(reviewDistinct.effectSummary.salesReadyToConfirmCount).toBe(1)
      expect(reviewDistinct.effectSummary.conflictsResolvedAsDistinctCount).toBe(1)

      // Com decisão "É a mesma venda" => descartada como ignorada
      const discarded = validateReviewedSalesRow(
        {
          ...similarCrossFileRow,
          conflictResolution: {
            action: 'discard_as_same_record',
            acknowledgedCandidateIds: [formatExistingCandidateId('legacy-sale-001')],
          },
        },
        { companyId: COMPANY_A, existingRecords: [existing] },
      )
      expect(discarded.reviewState).toBe('ignored')
      expect(discarded.disposition).toBe('ignore')

      // Com decisão "Decidir depois" => mantida em revisão
      const decideLater = validateReviewedSalesRow(
        {
          ...similarCrossFileRow,
          conflictResolution: { action: 'keep_in_review_decide_later' },
        },
        { companyId: COMPANY_A, existingRecords: [existing] },
      )
      expect(decideLater.reviewState).toBe('pending_review')
      expect(decideLater.disposition).toBe('keep_in_review')

      // Com decisão de vínculo/fusão => bloqueada como pendente D-11/D-18
      const linkPending = validateReviewedSalesRow(
        {
          ...similarCrossFileRow,
          conflictResolution: { action: 'link_existing_pending_decision' },
        },
        { companyId: COMPANY_A, existingRecords: [existing] },
      )
      expect(linkPending.reviewState).toBe('pending_decision_blocked')
      expect(linkPending.fieldErrors[0]?.code).toBe('pending_decision_scope')
      expect(linkPending.fieldErrors[0]?.pendingDecisionId).toBe('D-11_D-18')
    })

    it('permite duas vendas legítimas idênticas em linhas distintas da mesma planilha e isola empresas', async () => {
      const existingCompanyB = makeExistingSaleRecord({ companyId: COMPANY_B })
      const row8 = makeSalesRow({ rowId: 'r8', provenanceOverrides: { rowNumber: 8 } })
      const row9 = makeSalesRow({ rowId: 'r9', provenanceOverrides: { rowNumber: 9 } })

      const review = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(),
          salesRows: [row8, row9],
          expenseRows: [],
        },
        { existingRecords: [existingCompanyB] },
      )

      expect(review.canConfirm).toBe(true)
      expect(review.salesRows[0]?.conflict).toBeNull()
      expect(review.salesRows[1]?.conflict).toBeNull()
      expect(review.effectSummary.salesReadyToConfirmCount).toBe(2)
      expect(review.effectSummary.totalSalesQuantity).toBe(4)
      expect(review.effectSummary.totalSalesRevenueAggregateCents).toBe(500_000n)
    })

    it('rejeita duplicação intra-lote da mesma origem canônica', async () => {
      const rowA = makeSalesRow({ rowId: 'dup-1', provenanceOverrides: { rowNumber: 8 } })
      const rowB = makeSalesRow({ rowId: 'dup-2', provenanceOverrides: { rowNumber: 8 } })

      const review = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(),
        salesRows: [rowA, rowB],
        expenseRows: [],
      })

      expect(review.canConfirm).toBe(false)
      expect(review.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rowId: 'dup-2',
            field: 'row',
            code: 'duplicate_origin_in_batch',
          }),
        ]),
      )
    })
  })

  describe('Validação de linhas de venda, zeros explícitos, competência e pendências (CA-25, CA-26, CA-29)', () => {
    it('nunca converte ausência em zero/1, exige confirmação isolada por linha/campo para zero e preserva nome numérico', () => {
      const missingRow = makeSalesRow({
        rowId: 'missing-1',
        revisedOverrides: {
          quantity: null,
          unitCostCents: null,
          unitSalePriceCents: cents(50_000),
        },
      })
      const missingEval = validateReviewedSalesRow(missingRow, { companyId: COMPANY_A })
      expect(missingEval.reviewState).toBe('validation_error')
      expect(missingEval.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rowId: 'missing-1',
            field: 'quantity',
            code: 'missing_quantity_blocks_confirmation',
          }),
          expect.objectContaining({
            rowId: 'missing-1',
            field: 'unitCostCents',
            code: 'missing_unit_cost_blocks_confirmation',
          }),
        ]),
      )

      const inReviewEval = validateReviewedSalesRow(
        { ...missingRow, disposition: 'keep_in_review' },
        { companyId: COMPANY_A },
      )
      expect(inReviewEval.reviewState).toBe('pending_review')
      expect(inReviewEval.fieldErrors).toHaveLength(0)
      expect(inReviewEval.effects.affectsLegacyHistory).toBe(false)

      const zeroCostAndPrice = makeSalesRow({
        rowId: 'zero-1',
        originalOverrides: {
          informedTotalCostCents: cents(0),
          informedTotalRevenueCents: cents(0),
        },
        revisedOverrides: {
          quantity: 1,
          unitCostCents: cents(0),
          unitSalePriceCents: cents(0),
          zeroConfirmations: { unitCostZeroConfirmed: true, unitSalePriceZeroConfirmed: false },
        },
      })
      const zeroEval = validateReviewedSalesRow(zeroCostAndPrice, { companyId: COMPANY_A })
      expect(zeroEval.reviewState).toBe('zero_confirmation_required')
      expect(zeroEval.hasConfirmedZeroCost).toBe(true)
      expect(zeroEval.hasConfirmedZeroSalePrice).toBe(false)
      expect(zeroEval.fieldErrors).toHaveLength(1)
      expect(zeroEval.fieldErrors[0]).toMatchObject({
        rowId: 'zero-1',
        field: 'unitSalePriceCents',
        code: 'explicit_zero_sale_price_requires_confirmation',
      })

      const numericNameRow = makeSalesRow({
        rowId: 'num-1',
        originalOverrides: {
          rawProductName: '4060',
          normalizedProductName: '4060',
          isNumericProductName: true,
        },
        revisedOverrides: {
          productName: '4060',
          numericProductNameConfirmed: false,
        },
      })
      const numEval = validateReviewedSalesRow(numericNameRow, { companyId: COMPANY_A })
      expect(numEval.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rowId: 'num-1',
            field: 'productName',
            code: 'numeric_product_name_requires_confirmation',
          }),
        ]),
      )

      const numConfirmedEval = validateReviewedSalesRow(
        makeSalesRow({
          rowId: 'num-1',
          original: numericNameRow.original,
          revisedOverrides: { productName: '4060', numericProductNameConfirmed: true },
        }),
        { companyId: COMPANY_A },
      )
      expect(numConfirmedEval.fieldErrors).toHaveLength(0)
      expect(numConfirmedEval.reviewState).toBe('ready_to_confirm')
    })

    it('custo ausente (D-11): só vale por escolha explícita, nunca vira zero e é excludente com zero confirmado', () => {
      const absentRevised = { unitCostCents: null, quantity: 2 } as const

      // Em branco sem escolha continua pendente.
      const blank = validateReviewedSalesRow(
        makeSalesRow({ rowId: 'ab-blank', revisedOverrides: absentRevised }),
        { companyId: COMPANY_A },
      )
      expect(blank.reviewState).toBe('validation_error')
      expect(blank.hasConfirmedAbsentCost).toBe(false)
      expect(blank.fieldErrors).toEqual([
        expect.objectContaining({ field: 'unitCostCents', code: 'missing_unit_cost_blocks_confirmation' }),
      ])

      // Escolha explícita: confirmável, sem custo total e sem zero.
      const absent = validateReviewedSalesRow(
        makeSalesRow({
          rowId: 'ab-ok',
          originalOverrides: { informedTotalCostCents: null },
          revisedOverrides: {
            ...absentRevised,
            zeroConfirmations: {
              unitCostZeroConfirmed: false,
              unitSalePriceZeroConfirmed: false,
              unitCostAbsentConfirmed: true,
            },
          },
        }),
        { companyId: COMPANY_A },
      )
      expect(absent.fieldErrors).toHaveLength(0)
      expect(absent.reviewState).toBe('revised_ready')
      expect(absent.hasConfirmedAbsentCost).toBe(true)
      expect(absent.hasConfirmedZeroCost).toBe(false)
      expect(absent.calculatedTotalCostCents).toBeNull()
      expect(absent.calculatedTotalRevenueCents).toBe(250_000)

      // Receita continua obrigatória.
      const noRevenue = validateReviewedSalesRow(
        makeSalesRow({
          rowId: 'ab-norev',
          originalOverrides: { informedTotalCostCents: null },
          revisedOverrides: {
            ...absentRevised,
            unitSalePriceCents: null,
            zeroConfirmations: {
              unitCostZeroConfirmed: false,
              unitSalePriceZeroConfirmed: false,
              unitCostAbsentConfirmed: true,
            },
          },
        }),
        { companyId: COMPANY_A },
      )
      expect(noRevenue.fieldErrors).toEqual([
        expect.objectContaining({ code: 'missing_unit_sale_price_blocks_confirmation' }),
      ])

      // Ausência e zero confirmado são excludentes.
      const both = validateReviewedSalesRow(
        makeSalesRow({
          rowId: 'ab-both',
          originalOverrides: { informedTotalCostCents: null },
          revisedOverrides: {
            ...absentRevised,
            zeroConfirmations: {
              unitCostZeroConfirmed: true,
              unitSalePriceZeroConfirmed: false,
              unitCostAbsentConfirmed: true,
            },
          },
        }),
        { companyId: COMPANY_A },
      )
      expect(both.fieldErrors).toEqual([
        expect.objectContaining({ code: 'cost_absent_and_zero_confirmed_exclusive' }),
      ])

      // Marca de ausência com custo preenchido é inconsistente; zero continua exigindo confirmação própria.
      const withValue = validateReviewedSalesRow(
        makeSalesRow({
          rowId: 'ab-value',
          revisedOverrides: {
            unitCostCents: cents(0),
            zeroConfirmations: {
              unitCostZeroConfirmed: false,
              unitSalePriceZeroConfirmed: false,
              unitCostAbsentConfirmed: true,
            },
          },
        }),
        { companyId: COMPANY_A },
      )
      expect(withValue.fieldErrors.map((e) => e.code)).toEqual(
        expect.arrayContaining([
          'cost_absent_conflicts_with_value',
          'explicit_zero_cost_requires_confirmation',
        ]),
      )
    })

    it('custo ausente com total informado na planilha exige ciência própria; total zero ou ausente não exige', async () => {
      const absentChoice = {
        unitCostZeroConfirmed: false,
        unitSalePriceZeroConfirmed: false,
        unitCostAbsentConfirmed: true,
      }
      const build = (
        rowId: string,
        informedTotalCostCents: ReturnType<typeof cents> | null,
        subtotalDivergenceConfirmed = false,
      ) =>
        makeSalesRow({
          rowId,
          originalOverrides: { informedTotalCostCents },
          revisedOverrides: {
            unitCostCents: null,
            zeroConfirmations: absentChoice,
            subtotalDivergenceConfirmed,
          },
        })

      const ignored = validateReviewedSalesRow(build('inf-1', cents(180_000)), { companyId: COMPANY_A })
      expect(ignored.reviewState).toBe('validation_error')
      expect(ignored.fieldErrors).toEqual([
        expect.objectContaining({ field: 'subtotals', code: 'absent_cost_ignores_informed_total' }),
      ])
      expect(ignored.fieldErrors[0]?.message).toMatch(/total será ignorado/)

      // Com a ciência explícita (mesma marca de subtotal), a linha confirma.
      const aware = validateReviewedSalesRow(build('inf-2', cents(180_000), true), { companyId: COMPANY_A })
      expect(aware.fieldErrors).toHaveLength(0)
      expect(aware.hasConfirmedAbsentCost).toBe(true)

      // Total informado zero ou ausente não exige ciência.
      for (const [rowId, informed] of [['inf-3', cents(0)], ['inf-4', null]] as const) {
        const row = validateReviewedSalesRow(build(rowId, informed), { companyId: COMPANY_A })
        expect(row.fieldErrors).toHaveLength(0)
      }

      // Sem a escolha de ausência a regra não se aplica (o custo em branco já bloqueia por outro motivo).
      const blank = validateReviewedSalesRow(
        makeSalesRow({ rowId: 'inf-5', revisedOverrides: { unitCostCents: null } }),
        { companyId: COMPANY_A },
      )
      expect(blank.fieldErrors.map((e) => e.code)).toEqual(['missing_unit_cost_blocks_confirmation'])

      // O pedido antigo (custo conhecido, total informado) mantém o mesmo hash e a mesma avaliação.
      const known = makeSalesRow({ rowId: 'inf-6' })
      expect(validateReviewedSalesRow(known, { companyId: COMPANY_A }).fieldErrors).toHaveLength(0)
    })

    it('custo ausente: o resumo conta as vendas sem custo e a forma canônica só muda quando a escolha é verdadeira', async () => {
      const noTotal = { informedTotalCostCents: null }
      const row = makeSalesRow({
        rowId: 'ab-hash',
        originalOverrides: noTotal,
        revisedOverrides: { unitCostCents: null },
      })
      const explicitFalse = makeSalesRow({
        rowId: 'ab-hash',
        originalOverrides: noTotal,
        revisedOverrides: {
          unitCostCents: null,
          zeroConfirmations: {
            unitCostZeroConfirmed: false,
            unitSalePriceZeroConfirmed: false,
            unitCostAbsentConfirmed: false,
          },
        },
      })
      const chosen = makeSalesRow({
        rowId: 'ab-hash',
        originalOverrides: noTotal,
        revisedOverrides: {
          unitCostCents: null,
          zeroConfirmations: {
            unitCostZeroConfirmed: false,
            unitSalePriceZeroConfirmed: false,
            unitCostAbsentConfirmed: true,
          },
        },
      })
      const input = (r: MigrationSalesRowSubmissionInput): ReviewMigrationBatchInput => ({
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(r.provenance),
        salesRows: [r],
        expenseRows: [],
      })
      // Pedido antigo (sem a chave) e pedido com falso explícito geram o mesmo hash.
      expect(await computeMigrationContentHash(input(explicitFalse))).toBe(
        await computeMigrationContentHash(input(row)),
      )
      expect(await computeMigrationContentHash(input(chosen))).not.toBe(
        await computeMigrationContentHash(input(row)),
      )
      expect(serializeCanonicalMigrationBatch(input(row))).not.toContain(
        'unitCostAbsentConfirmed',
      )
      expect(serializeCanonicalMigrationBatch(input(chosen))).toContain(
        '"unitCostAbsentConfirmed":true',
      )

      const review = await evaluateMigrationBatchReview(input(chosen))
      expect(review.canConfirm).toBe(true)
      expect(review.contractVersion).toBe('mig-02-contract.v2')
      expect(review.effectSummary.confirmedAbsentCostCount).toBe(1)
      expect(review.effectSummary.confirmedZeroFieldsCount).toBe(0)
      expect(review.effectSummary.totalSalesCostAggregateCents).toBe(0n)
      expect(review.effectSummary.totalSalesRevenueAggregateCents).toBe(250_000n)
      expect(review.effectSummary.byCompetence[0]).toMatchObject({
        salesConfirmedCount: 1,
        salesConfirmedAbsentCostCount: 1,
        salesConfirmedZeroCostCount: 0,
      })
    })

    it('rejeita dia fictício em month_only, bloqueia data futura via contexto server-only e preserva ausência de giro/caixa (CA-29)', async () => {
      const forgedDayRow = makeSalesRow({
        rowId: 'forged-day',
        revisedOverrides: {
          competence: {
            precision: 'month_only',
            businessDate: '2026-03-01',
            competenceYear: 2026,
            competenceMonth: 3,
          } as unknown as LegacyBusinessDate,
        },
      })
      const forgedEval = validateReviewedSalesRow(forgedDayRow, { companyId: COMPANY_A })
      expect(forgedEval.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rowId: 'forged-day',
            field: 'competence',
            code: 'invalid_competence_date',
          }),
        ]),
      )

      const futureExactRow = makeSalesRow({
        rowId: 'future-date',
        revisedOverrides: {
          competence: parseLegacyBusinessDate({
            precision: 'exact_date',
            businessDate: '2026-12-20',
          }),
        },
      })
      const futureReview = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(),
          salesRows: [futureExactRow],
          expenseRows: [],
        },
        { serverBusinessDate: '2026-12-11', serverTimezone: 'America/Sao_Paulo' },
      )
      expect(futureReview.canConfirm).toBe(false)
      expect(futureReview.resolvedServerBusinessDate).toBe('2026-12-11')
      expect(futureReview.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rowId: 'future-date',
            field: 'competence',
            code: 'future_business_date_not_allowed',
          }),
        ]),
      )

      const validMonthOnly = validateReviewedSalesRow(makeSalesRow(), { companyId: COMPANY_A })
      expect(validMonthOnly.reviewState).toBe('ready_to_confirm')
      expect(validMonthOnly.effects).toEqual({
        affectsLegacyHistory: true,
        createsCashEntry: false,
        createsStockItem: false,
        createsOperationalSale: false,
        createsWarranty: false,
        turnoverEligible: false,
      })
    })

    it('exige confirmação de divergência de subtotal e tipa operação em andamento como pendente D-11/D-18', () => {
      const divergentRow = makeSalesRow({
        rowId: 'div-1',
        revisedOverrides: {
          unitSalePriceCents: cents(130_000),
          subtotalDivergenceConfirmed: false,
        },
      })
      const divEval = validateReviewedSalesRow(divergentRow, { companyId: COMPANY_A })
      expect(divEval.totalRevenueDivergenceCents).toBe(-10_000)
      expect(divEval.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rowId: 'div-1',
            field: 'subtotals',
            code: 'subtotal_divergence_requires_confirmation',
          }),
        ]),
      )

      const ongoingRow = makeSalesRow({
        rowId: 'ongoing-1',
        disposition: 'ongoing_operation_link_pending_decision',
        ongoingAcquisitionRef: {
          acquisitionId: '33333333-3333-4333-8333-333333333333',
          expectedVersion: 2,
          note: 'PC em venda parcial',
        },
      })
      const ongoingEval = validateReviewedSalesRow(ongoingRow, { companyId: COMPANY_A })
      expect(ongoingEval.reviewState).toBe('pending_decision_blocked')
      expect(ongoingEval.fieldErrors[0]).toMatchObject({
        rowId: 'ongoing-1',
        field: 'disposition',
        code: 'pending_decision_scope',
        pendingDecisionId: 'D-11_D-18',
        scopeGuardReason: 'ongoing_operation_acquisition_link_pending_d11_d18',
      })
    })

    it('constrói rascunhos de venda e despesa a partir da prévia MIG-01 preservando origem e zeros sem confirmação', () => {
      const preparedSale: PreparedSalesRow = {
        id: 'f1::s0::r10',
        stableOriginKey: `${HASH_FILE_1}::s0::r10::${MIGRATION_MAPPING_VERSION}`,
        provenance: makeProvenance({ rowNumber: 10 }),
        rawProductName: 'SSD Sintético 1TB',
        normalizedProductName: 'SSD Sintético 1TB',
        isNumericProductName: false,
        unitCostCents: cents(0),
        rawUnitCost: '0,00',
        isExplicitZeroCost: true,
        quantity: 1,
        rawQuantity: '1',
        informedTotalCostCents: cents(0),
        informedTotalCostSource: 'direct',
        calculatedTotalCostCents: cents(0),
        totalCostDifferenceCents: null,
        unitSalePriceCents: cents(35_000),
        rawUnitSalePrice: '350,00',
        isExplicitZeroSalePrice: false,
        informedTotalRevenueCents: cents(35_000),
        informedTotalRevenueSource: 'formula_cache',
        calculatedTotalRevenueCents: cents(35_000),
        totalRevenueDifferenceCents: null,
        suggestedCompetence: MARCH_2026,
        issues: [],
        hasPendingReview: true,
        isCompleteBasicFields: true,
        defaultSelected: false,
        requiresConfirmation: true,
      }

      const salesDraft = createSalesRowSubmissionFromPrepared(preparedSale)
      expect(salesDraft.selected).toBe(false)
      expect(salesDraft.disposition).toBe('keep_in_review')
      expect(salesDraft.revised.zeroConfirmations.unitCostZeroConfirmed).toBe(false)
      expect(salesDraft.original.rawUnitCost).toBe('0,00')

      const preparedExpense: ExpenseConferenceRow = {
        id: 'f1::s0::expense::r22',
        stableOriginKey: `${HASH_FILE_1}::s0::r22::${MIGRATION_MAPPING_VERSION}`,
        provenance: makeProvenance({ rowNumber: 22 }),
        label: 'Taxa sintética',
        percentBasisPoints: 500,
        rawPercentText: '5%',
        baseKind: 'calculated_revenue',
        baseCents: cents(100_000),
        calculatedAmountCents: cents(5_000),
        informedAmountCents: cents(5_000),
        informedAmountSource: 'formula_cache',
        divergenceCents: null,
        hasFormula: true,
        roundingAdjusted: false,
        note: 'Conferência única',
        issues: [],
        hasPendingReview: false,
        defaultSelected: true,
        requiresConfirmation: false,
      }

      const expenseDraft = createExpenseRowSubmissionFromPrepared(preparedExpense, MARCH_2026)
      expect(expenseDraft.revised.inputMode).toBe('percentage_of_base')
      expect(expenseDraft.revised.acceptedByUser).toBe(false)
      expect(expenseDraft.revised.scopeRequest).toBe('legacy_period_history')
    })
  })

  describe('Conferência de despesas (CA-30) e escopo pendente D-11/D-18', () => {
    it('garante registro único, proíbe relatório final como despesa e não gera desembolso de caixa', () => {
      const validPct = validateReviewedExpenseRow(makeExpenseRow(), { companyId: COMPANY_A })
      expect(validPct.reviewState).toBe('ready_to_confirm')
      expect(validPct.singleRecordGuarantee).toBe(true)
      expect(validPct.cashImpactStatus).toBe('not_paid_not_cash')
      expect(validPct.resolvedAmountCents).toBe(25_000)
      expect(validPct.effects.createsCashEntry).toBe(false)

      const ambiguous = validateReviewedExpenseRow(
        makeExpenseRow({
          rowId: 'exp-ambig',
          revisedOverrides: {
            inputMode: 'percentage_of_base',
            percentBasisPoints: 1000,
            fixedAmountCents: cents(25_000),
          },
        }),
        { companyId: COMPANY_A },
      )
      expect(ambiguous.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rowId: 'exp-ambig',
            field: 'inputMode',
            code: 'expense_mode_conflict_requires_single_choice',
          }),
        ]),
      )

      const overrideOk = validateReviewedExpenseRow(
        makeExpenseRow({
          rowId: 'exp-override',
          revisedOverrides: {
            inputMode: 'percentage_with_confirmed_override',
            percentBasisPoints: 1000,
            baseKind: 'selected_sales_revenue',
            baseCents: cents(250_000),
            fixedAmountCents: cents(26_000),
            divergenceConfirmed: true,
            acceptedByUser: true,
          },
        }),
        { companyId: COMPANY_A },
      )
      expect(overrideOk.fieldErrors).toHaveLength(0)
      expect(overrideOk.resolvedAmountCents).toBe(26_000)
      expect(overrideOk.calculatedAmountCents).toBe(25_000)
      expect(overrideOk.divergenceCents).toBe(1_000)
      expect(overrideOk.singleRecordGuarantee).toBe(true)

      const finalReport = validateReviewedExpenseRow(
        makeExpenseRow({
          rowId: 'exp-final-report',
          originalOverrides: { sourceRowKind: 'control_final_report' },
        }),
        { companyId: COMPANY_A },
      )
      expect(finalReport.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rowId: 'exp-final-report',
            field: 'row',
            code: 'control_row_forbidden_as_expense',
          }),
        ]),
      )

      const operationalScope = validateReviewedExpenseRow(
        makeExpenseRow({
          rowId: 'exp-op-scope',
          revisedOverrides: { scopeRequest: 'consolidated_profit_deduction_pending_decision' },
        }),
        { companyId: COMPANY_A },
      )
      expect(operationalScope.reviewState).toBe('pending_decision_blocked')
      expect(operationalScope.fieldErrors[0]).toMatchObject({
        rowId: 'exp-op-scope',
        field: 'scope',
        code: 'pending_decision_scope',
        pendingDecisionId: 'D-11_D-18',
        scopeGuardReason: 'expense_operational_scope_pending_d11_d18',
      })
    })

    it('detecta conflito de similaridade entre arquivos em despesas contra histórico existente', () => {
      const existingExpense: ExistingLegacyRecordSummary = {
        ...makeExistingSaleRecord({
          recordId: 'legacy-exp-001',
          recordKind: 'legacy_expense',
          productOrLabel: 'Comissão sintética',
          quantity: null,
          unitCostCents: null,
          unitSalePriceCents: null,
          totalCostCents: null,
          totalRevenueCents: null,
          expenseAmountCents: cents(25_000),
          expensePercentBasisPoints: 1000,
        }),
        canonicalOriginKey: buildCanonicalRowOriginKey({
          companyId: COMPANY_A,
          contentSha256: HASH_FILE_1,
          sheetIndex: 0,
          rowNumber: 21,
        }),
      }
      const incomingOtherFile = makeExpenseRow({
        provenanceOverrides: { contentSha256: HASH_FILE_2, fileName: 'marco_v2.xlsx' },
      })
      const conflict = detectExpenseRowConflict(
        COMPANY_A,
        incomingOtherFile,
        cents(25_000),
        [existingExpense],
      )
      expect(conflict?.kind).toBe('similar_cross_file_record')
      expect(conflict?.sourceScope).toBe('existing_record')
    })
  })

  describe('Revisão em duas etapas, resumo por competência e máquina de idempotência (CA-33)', () => {
    it('calcula resumo exato por competência e invalida reviewVersion ao mudar seleção ou valor', async () => {
      const marchRow = makeSalesRow({
        rowId: 'mar-1',
        provenanceOverrides: { rowNumber: 8 },
        revisedOverrides: { competence: MARCH_2026 },
      })
      const aprilZeroRow = makeSalesRow({
        rowId: 'apr-1',
        provenanceOverrides: { rowNumber: 9 },
        originalOverrides: {
          informedTotalCostCents: cents(0),
          informedTotalRevenueCents: cents(40_000),
        },
        revisedOverrides: {
          productName: 'Cooler Sintético',
          quantity: 1,
          unitCostCents: cents(0),
          unitSalePriceCents: cents(40_000),
          zeroConfirmations: { unitCostZeroConfirmed: true, unitSalePriceZeroConfirmed: false },
          competence: APRIL_2026,
        },
      })
      const pendingUnknownRow = makeSalesRow({
        rowId: 'unk-1',
        provenanceOverrides: { rowNumber: 10 },
        disposition: 'keep_in_review',
        revisedOverrides: {
          quantity: null,
          unitCostCents: null,
          competence: UNKNOWN_DATE,
        },
      })
      const unselectedRow = makeSalesRow({
        rowId: 'unsel-1',
        selected: false,
        provenanceOverrides: { rowNumber: 11 },
      })
      const marchExpense = makeExpenseRow({ rowId: 'mar-exp-1' })

      const batchInput: ReviewMigrationBatchInput = {
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(),
        salesRows: [marchRow, aprilZeroRow, pendingUnknownRow, unselectedRow],
        expenseRows: [marchExpense],
        unselectedCandidateRowsCount: 2,
      }

      const review = await evaluateMigrationBatchReview(batchInput)
      expect(review.canConfirm).toBe(true)
      expect(review.effectSummary.salesReadyToConfirmCount).toBe(2)
      expect(review.effectSummary.salesKeptInReviewCount).toBe(1)
      expect(review.effectSummary.unselectedCandidateRowsCount).toBe(3)
      expect(review.effectSummary.expensesReadyToConfirmCount).toBe(1)
      expect(review.effectSummary.confirmedZeroFieldsCount).toBe(1)
      expect(review.effectSummary.totalSalesCostAggregateCents).toBe(180_000n)
      expect(review.effectSummary.totalSalesRevenueAggregateCents).toBe(290_000n)
      expect(review.effectSummary.totalExpensesAggregateCents).toBe(25_000n)
      expect(review.effectSummary.nonEffects.createsCashEntries).toBe(false)

      expect(review.effectSummary.byCompetence.map((c) => c.competenceKey)).toEqual([
        '2026-03',
        '2026-04',
        'unknown',
      ])
      expect(review.effectSummary.byCompetence[0]).toMatchObject({
        competenceKey: '2026-03',
        dayRecorded: false,
        salesConfirmedCount: 1,
        salesExcludedCount: 1,
        expensesConfirmedCount: 1,
        salesTotalRevenueAggregateCents: 250_000n,
        expensesTotalAggregateCents: 25_000n,
      })
      expect(review.effectSummary.byCompetence[1]).toMatchObject({
        competenceKey: '2026-04',
        dayRecorded: false,
        salesConfirmedCount: 1,
        salesConfirmedZeroCostCount: 1,
        salesTotalCostAggregateCents: 0n,
        salesTotalRevenueAggregateCents: 40_000n,
      })
      expect(review.effectSummary.byCompetence[2]).toMatchObject({
        competenceKey: 'unknown',
        dayRecorded: false,
        salesKeptInReviewCount: 1,
        salesMissingCostCount: 1,
        salesMissingQuantityCount: 1,
      })

      const reorderedInput: ReviewMigrationBatchInput = {
        ...batchInput,
        salesRows: [unselectedRow, pendingUnknownRow, aprilZeroRow, marchRow],
      }
      expect(serializeCanonicalMigrationBatch(reorderedInput)).toBe(
        serializeCanonicalMigrationBatch(batchInput),
      )
      expect(await isReviewVersionValidForContent(review.reviewVersion, reorderedInput)).toBe(true)

      const editedInput: ReviewMigrationBatchInput = {
        ...batchInput,
        salesRows: [{ ...marchRow, selected: false }, aprilZeroRow, pendingUnknownRow, unselectedRow],
      }
      expect(await isReviewVersionValidForContent(review.reviewVersion, editedInput)).toBe(false)
    })

    it('controla escopo por empresa, ator, versão defasada, confirmação de efeito, abandoned e in_progress', async () => {
      const row = makeSalesRow({ rowId: 'r8' })
      const reviewInput: ReviewMigrationBatchInput = {
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(),
        salesRows: [row],
        expenseRows: [],
      }
      const review = await evaluateMigrationBatchReview(reviewInput)
      const confirmInput: ConfirmMigrationBatchInput = {
        ...reviewInput,
        idempotencyKey: 'mig02-idem-key-001',
        expectedReviewVersion: review.reviewVersion,
        userConfirmedEffect: true,
      }

      const firstDecision = await evaluateIdempotentBatchCommand({
        input: confirmInput,
        actorUserId: USER_OWNER,
        existingCommands: [],
      })
      expect(firstDecision.decision).toBe('execute_new')
      if (firstDecision.decision !== 'execute_new') {
        throw new Error('Esperado execute_new')
      }

      const receipt = await assembleConfirmedBatchResult({
        input: confirmInput,
        review: firstDecision.liveReview,
        persistedIds: { salesRecordIdsByRowId: { r8: 'pg-sale-001' }, expenseRecordIdsByRowId: {} },
        batchId: 'batch-uuid-001',
        executionId: 'exec-uuid-001',
        confirmedByUserId: USER_OWNER,
        confirmedAt: '2026-12-11T19:15:00.000Z',
      })

      const storedCompleted: StoredIdempotentCommandSnapshot = {
        companyId: COMPANY_A,
        commandType: 'confirm_migration_batch',
        idempotencyKey: 'mig02-idem-key-001',
        actorUserId: USER_OWNER,
        requestHash: firstDecision.requestHash,
        status: 'completed',
        executionId: 'exec-uuid-001',
        receipt,
      }

      // Outro ator com a mesma chave => idempotency_conflict
      const otherActor = await evaluateIdempotentBatchCommand({
        input: confirmInput,
        actorUserId: USER_OTHER,
        existingCommands: [storedCompleted],
      })
      expect(otherActor.decision).toBe('idempotency_conflict')

      // Outra empresa com a mesma chave => execute_new
      const companyBInput: ReviewMigrationBatchInput = { ...reviewInput, companyId: COMPANY_B }
      const companyBReview = await evaluateMigrationBatchReview(companyBInput)
      const companyBDecision = await evaluateIdempotentBatchCommand({
        input: {
          ...companyBInput,
          idempotencyKey: 'mig02-idem-key-001',
          expectedReviewVersion: companyBReview.reviewVersion,
          userConfirmedEffect: true,
        },
        actorUserId: USER_OWNER,
        existingCommands: [storedCompleted],
      })
      expect(companyBDecision.decision).toBe('execute_new')

      // Versão de revisão defasada => review_version_mismatch
      const staleDecision = await evaluateIdempotentBatchCommand({
        input: { ...confirmInput, expectedReviewVersion: `${'0'.repeat(64)}.${'0'.repeat(64)}` },
        actorUserId: USER_OWNER,
        existingCommands: [],
      })
      expect(staleDecision).toMatchObject({
        decision: 'validation_failed',
        code: 'review_version_mismatch',
      })

      // Sem confirmação de efeito => effect_confirmation_required
      const unconfirmedDecision = await evaluateIdempotentBatchCommand({
        input: { ...confirmInput, userConfirmedEffect: false },
        actorUserId: USER_OWNER,
        existingCommands: [],
      })
      expect(unconfirmedDecision).toMatchObject({
        decision: 'validation_failed',
        code: 'effect_confirmation_required',
      })

      // Abandoned & in_progress
      const abandonedDecision = await evaluateIdempotentBatchCommand({
        input: confirmInput,
        actorUserId: USER_OWNER,
        existingCommands: [{ ...storedCompleted, status: 'abandoned', receipt: null }],
      })
      expect(abandonedDecision.decision).toBe('command_abandoned')

      const inProgressDecision = await evaluateIdempotentBatchCommand({
        input: confirmInput,
        actorUserId: USER_OWNER,
        existingCommands: [{ ...storedCompleted, status: 'in_progress', receipt: null }],
      })
      expect(inProgressDecision.decision).toBe('in_progress')
    })
  })

  describe('Armazenamento opaco de marcador pendente de reconciliação (CA-33)', () => {
    beforeEach(() => {
      clearAllPendingMigrationCommandMarkers()
      vi.restoreAllMocks()
    })

    it('salva apenas metadados opacos escopados por usuário/empresa sem vazar conteúdo de planilha', () => {
      const opaqueReviewVersion = `${'c'.repeat(64)}.${'d'.repeat(64)}`
      const saved = savePendingMigrationCommandMarker(USER_OWNER, COMPANY_A, {
        commandType: 'confirm_migration_batch',
        idempotencyKey: 'idem-key-opaque-1',
        reviewVersion: opaqueReviewVersion,
        startedAt: '2026-12-11T19:30:00.000Z',
        ...({ secretFileName: 'planilha_privada.xlsx', product: 'RTX 4090' } as Record<string, unknown>),
      })
      expect(saved).toBe(true)

      const rawStored = window.sessionStorage.getItem(
        `hm.mig02.pending-command.v1:${USER_OWNER}:${COMPANY_A}`,
      )
      expect(rawStored).toBeTruthy()
      expect(rawStored).not.toContain('planilha_privada')
      expect(rawStored).not.toContain('RTX 4090')

      const loaded = loadPendingMigrationCommandMarker(USER_OWNER, COMPANY_A)
      expect(loaded).toEqual({
        commandType: 'confirm_migration_batch',
        idempotencyKey: 'idem-key-opaque-1',
        reviewVersion: opaqueReviewVersion,
        startedAt: '2026-12-11T19:30:00.000Z',
      })

      expect(loadPendingMigrationCommandMarkers(USER_OWNER, COMPANY_B)).toHaveLength(0)
      expect(loadPendingMigrationCommandMarkers(USER_OTHER, COMPANY_A)).toHaveLength(0)

      savePendingMigrationCommandMarker(USER_OWNER, COMPANY_A, {
        commandType: 'confirm_migration_batch',
        idempotencyKey: 'idem-key-opaque-2',
        reviewVersion: `${'e'.repeat(64)}.${'f'.repeat(64)}`,
        startedAt: '2026-12-11T19:31:00.000Z',
      })
      clearPendingMigrationCommandMarker(USER_OWNER, COMPANY_A, {
        idempotencyKey: 'idem-key-opaque-1',
      })
      expect(loadPendingMigrationCommandMarkers(USER_OWNER, COMPANY_A)).toHaveLength(1)

      clearPendingMigrationCommandMarkersForUser(USER_OWNER)
      expect(loadPendingMigrationCommandMarkers(USER_OWNER, COMPANY_A)).toHaveLength(0)
    })

    it('retorna false quando sessionStorage falha ou está indisponível', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('QuotaExceededError')
      })
      const saved = savePendingMigrationCommandMarker(USER_OWNER, COMPANY_A, {
        commandType: 'confirm_migration_batch',
        idempotencyKey: 'idem-key-blocked',
        reviewVersion: `${'e'.repeat(64)}.${'f'.repeat(64)}`,
        startedAt: '2026-12-11T19:32:00.000Z',
      })
      expect(saved).toBe(false)
    })
  })

  describe('Limites de lote, canonização Unicode (acentos/ordem alternativa) e busca pré-indexada', () => {
    it('mantém paridade canônica independente de ordem de linhas, chaves, acentos e locale', async () => {
      const rowA = makeSalesRow({
        rowId: 'á-linha-01',
        provenanceOverrides: {
          fileName: 'março_edição_ação_2026.xlsx',
          sheetName: 'Vendas — Março & Ações',
          rowNumber: 8,
        },
        originalOverrides: {
          rawProductName: 'Placa de Vídeo — Edição Especial çãõéíóú',
          normalizedProductName: 'Placa de Vídeo — Edição Especial çãõéíóú',
        },
        revisedOverrides: {
          productName: 'Placa de Vídeo — Edição Especial çãõéíóú',
          notes: 'Conferência técnica com acentuação: é, ê, ã, õ, ç, ü.',
        },
      })
      const rowB = makeSalesRow({
        rowId: 'z-linha-02',
        provenanceOverrides: {
          fileName: 'abril_2026.xlsx',
          contentSha256: HASH_FILE_2,
          rowNumber: 9,
        },
        originalOverrides: {
          rawProductName: 'Memória DDR5 32GB',
          normalizedProductName: 'Memória DDR5 32GB',
        },
        revisedOverrides: {
          productName: 'Memória DDR5 32GB',
        },
      })

      const auditA = makeAuditFiles(rowA.provenance)[0]!
      const auditB = makeAuditFiles(rowB.provenance)[0]!

      const reviewOrder1 = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: [auditA, auditB],
          salesRows: [rowA, rowB],
          expenseRows: [],
        },
        { serverBusinessDate: '2026-12-11', serverTimezone: 'America/Sao_Paulo' },
      )
      const reviewOrder2 = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: [auditB, auditA],
          salesRows: [rowB, rowA],
          expenseRows: [],
        },
        { serverBusinessDate: '2026-12-11', serverTimezone: 'America/Sao_Paulo' },
      )

      expect(reviewOrder1.contentHash).toBe(reviewOrder2.contentHash)
      expect(reviewOrder1.reviewContextHash).toBe(reviewOrder2.reviewContextHash)
      expect(reviewOrder1.reviewVersion).toBe(reviewOrder2.reviewVersion)
      expect(compareUnicodeCodePoints('z', 'á')).toBeLessThan(0)
      expect(canonicalJsonStringify({ b: 1, á: 2, a: 3 })).toBe('{"a":3,"b":1,"á":2}')
    })

    it('rejeita excesso de limites de tamanho/contagem com batch_limit_exceeded', async () => {
      const tooLongRow = makeSalesRow({
        rowId: 'r-limit',
        revisedOverrides: {
          productName: 'X'.repeat(MIGRATION_BATCH_CONFIRMATION_LIMITS.maxFieldTextLength + 1),
          notes: 'N'.repeat(MIGRATION_BATCH_CONFIRMATION_LIMITS.maxNotesLength + 1),
        },
      })
      const reviewTextLimit = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: makeAuditFiles(),
        salesRows: [tooLongRow],
        expenseRows: [],
      })
      expect(reviewTextLimit.canConfirm).toBe(false)
      expect(reviewTextLimit.fieldErrors.filter((e) => e.code === 'batch_limit_exceeded')).toHaveLength(
        2,
      )

      const tooManyAuditFiles = Array.from(
        { length: MIGRATION_BATCH_CONFIRMATION_LIMITS.maxAuditFilesPerBatch + 1 },
        (_, i) => ({
          ...makeAuditFiles()[0]!,
          fileName: `arquivo_${i}.xlsx`,
        }),
      )
      const reviewAuditLimit = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: tooManyAuditFiles,
        salesRows: [makeSalesRow()],
        expenseRows: [],
      })
      expect(reviewAuditLimit.canConfirm).toBe(false)
      expect(reviewAuditLimit.batchErrors.some((e) => e.code === 'batch_limit_exceeded')).toBe(true)
    })

    it('pré-indexa candidatos sem varredura quadrática em lote grande sintético (500 linhas)', async () => {
      const largeSales = Array.from({ length: 500 }, (_, i) =>
        makeSalesRow({
          rowId: `big-${String(i).padStart(4, '0')}`,
          provenanceOverrides: { rowNumber: i + 8 },
          originalOverrides: {
            rawProductName: `Componente Sintético #${i}`,
            normalizedProductName: `Componente Sintético #${i}`,
          },
          revisedOverrides: {
            productName: `Componente Sintético #${i}`,
          },
        }),
      )

      const start = performance.now()
      const review = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(),
          salesRows: largeSales,
          expenseRows: [],
        },
        { serverBusinessDate: '2026-12-11', serverTimezone: 'America/Sao_Paulo' },
      )
      const elapsedMs = performance.now() - start

      expect(review.canConfirm).toBe(true)
      expect(review.effectSummary.salesReadyToConfirmCount).toBe(500)
      expect(elapsedMs).toBeLessThan(3_000)
    })

    it('P1.1 · trata origem canônica cruzada (venda -> despesa e despesa -> venda) como já confirmada preservando política pendente sem segunda gravação', async () => {
      const originSale = makeSalesRow({
        rowId: 'cross-s1',
        provenanceOverrides: { contentSha256: HASH_FILE_1, sheetIndex: 0, rowNumber: 33 },
      })
      const originKey = buildCanonicalRowOriginKey({
        companyId: COMPANY_A,
        contentSha256: HASH_FILE_1,
        sheetIndex: 0,
        rowNumber: 33,
      })

      const existingSaleSummary: ExistingLegacyRecordSummary = {
        recordId: 'sale-rec-cross',
        recordKind: 'legacy_sale',
        companyId: COMPANY_A,
        canonicalOriginKey: originKey,
        provenance: {
          ...originSale.provenance,
          importedByUserId: USER_OWNER,
          importedAt: '2026-12-11T10:00:00.000Z',
        },
        productOrLabel: 'Placa RTX 4060',
        competence: MARCH_2026,
        quantity: 1,
        unitCostCents: cents(150000),
        unitSalePriceCents: cents(210000),
        totalCostCents: cents(150000),
        totalRevenueCents: cents(210000),
        expenseAmountCents: null,
        expensePercentBasisPoints: null,
      }

      // Mesmo (empresa, hash, aba, linha) agora submetido como despesa sob outro mapeamento
      const expenseSameOrigin = makeExpenseRow({
        rowId: 'cross-e1',
        provenanceOverrides: {
          fileName: 'outro_nome_mapa_v2.xlsx',
          mappingVersion: 'mig-01.v2',
          contentSha256: HASH_FILE_1,
          sheetIndex: 0,
          rowNumber: 33,
        },
      })

      const revCrossExpBlocked = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(expenseSameOrigin.provenance),
          salesRows: [],
          expenseRows: [expenseSameOrigin],
        },
        { existingRecords: [existingSaleSummary] },
      )
      expect(revCrossExpBlocked.canConfirm).toBe(false)
      expect(revCrossExpBlocked.expenseRows[0]!.reviewState).toBe('pending_decision_blocked')
      expect(revCrossExpBlocked.expenseRows[0]!.conflict?.kind).toBe('exact_origin_already_confirmed')
      expect(revCrossExpBlocked.expenseRows[0]!.conflict?.existingRecord?.recordKind).toBe('legacy_sale')
      expect(revCrossExpBlocked.expenseRows[0]!.conflict?.revisionDiffersFromExisting).toBe(true)

      const revCrossExpKeep = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(expenseSameOrigin.provenance),
          salesRows: [],
          expenseRows: [
            {
              ...expenseSameOrigin,
              conflictResolution: { action: 'keep_existing_history' },
            },
          ],
        },
        { existingRecords: [existingSaleSummary] },
      )
      expect(revCrossExpKeep.canConfirm).toBe(true)
      expect(revCrossExpKeep.expenseRows[0]!.reviewState).toBe('already_existing_same_origin')
      expect(revCrossExpKeep.expenseRows[0]!.effects.affectsLegacyHistory).toBe(false)

      // Inverso: despesa confirmada -> mesma origem submetida como venda
      const existingExpSummary: ExistingLegacyRecordSummary = {
        recordId: 'exp-rec-cross',
        recordKind: 'legacy_expense',
        companyId: COMPANY_A,
        canonicalOriginKey: originKey,
        provenance: {
          ...expenseSameOrigin.provenance,
          importedByUserId: USER_OWNER,
          importedAt: '2026-12-11T10:00:00.000Z',
        },
        productOrLabel: 'Taxa anúncio',
        competence: MARCH_2026,
        quantity: null,
        unitCostCents: null,
        unitSalePriceCents: null,
        totalCostCents: null,
        totalRevenueCents: null,
        expenseAmountCents: cents(25000),
        expensePercentBasisPoints: null,
      }

      const revCrossSaleBlocked = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(originSale.provenance),
          salesRows: [originSale],
          expenseRows: [],
        },
        { existingRecords: [existingExpSummary] },
      )
      expect(revCrossSaleBlocked.canConfirm).toBe(false)
      expect(revCrossSaleBlocked.salesRows[0]!.reviewState).toBe('pending_decision_blocked')
      expect(revCrossSaleBlocked.salesRows[0]!.conflict?.existingRecord?.recordKind).toBe('legacy_expense')
    })

    it('P1.2 · rejeita campos extras fora do contrato canônico em auditFiles, original e revised', async () => {
      const tamperedAuditFile = {
        ...makeAuditFiles()[0]!,
        extraInjected: 'mutacao-fora-do-hash',
      } as unknown as MigrationAuditFileEntry
      const tamperedSale = {
        ...makeSalesRow(),
        original: {
          ...makeSalesRow().original,
          extraOriginalField: 'tamper',
        },
      } as unknown as MigrationSalesRowSubmissionInput

      const rev = await evaluateMigrationBatchReview({
        companyId: COMPANY_A,
        auditFiles: [tamperedAuditFile],
        salesRows: [tamperedSale],
        expenseRows: [],
      })
      expect(rev.canConfirm).toBe(false)
      expect(rev.batchErrors.some((e) => e.code === 'unexpected_payload_fields')).toBe(true)
    })

    it('P1.3 · permite resolver 101 candidatos semelhantes com reconhecimento completo e aplica teto acotado (200) bloqueando importação silenciosa sob cobertura parcial', async () => {
      const makeExistingSale = (idx: number): ExistingLegacyRecordSummary => ({
        recordId: `sim-sale-${String(idx).padStart(4, '0')}`,
        recordKind: 'legacy_sale',
        companyId: COMPANY_A,
        canonicalOriginKey: buildCanonicalRowOriginKey({
          companyId: COMPANY_A,
          contentSha256: HASH_FILE_1,
          sheetIndex: 0,
          rowNumber: idx + 10,
        }),
        provenance: {
          fileName: 'base_101.xlsx',
          contentSha256: HASH_FILE_1,
          sheetName: 'Vendas',
          sheetIndex: 0,
          rowNumber: idx + 10,
          mappingVersion: 'mig-01.v1',
          preparedAt: '2026-12-11T10:00:00.000Z',
          importedByUserId: USER_OWNER,
          importedAt: '2026-12-11T10:05:00.000Z',
        },
        productOrLabel: 'Placa RTX 4060',
        competence: MARCH_2026,
        quantity: 1,
        unitCostCents: cents(150000),
        unitSalePriceCents: cents(210000),
        totalCostCents: cents(150000),
        totalRevenueCents: cents(210000),
        expenseAmountCents: null,
        expensePercentBasisPoints: null,
      })

      const incoming = makeSalesRow({
        rowId: 'inc-101',
        provenanceOverrides: { fileName: 'outro.xlsx', contentSha256: HASH_FILE_2, rowNumber: 8 },
        originalOverrides: {
          rawProductName: 'Placa RTX 4060',
          normalizedProductName: 'Placa RTX 4060',
        },
        revisedOverrides: {
          productName: 'Placa RTX 4060',
        },
      })

      // 101 similares -> cobertura completa (<= 200), resolução total funciona sem deadlock!
      const existing101 = Array.from({ length: 101 }, (_, i) => makeExistingSale(i))
      const rev101 = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(incoming.provenance),
          salesRows: [incoming],
          expenseRows: [],
        },
        { existingRecords: existing101 },
      )
      expect(rev101.canConfirm).toBe(false)
      const c101 = rev101.salesRows[0]!.conflict!
      expect(c101.candidateIds).toHaveLength(101)
      expect(c101.totalCandidateCount).toBe(101)
      expect(c101.candidateCoverage).toBe('complete')
      expect(c101.omittedCandidateCount).toBe(0)

      const rev101Resolved = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(incoming.provenance),
          salesRows: [
            {
              ...incoming,
              conflictResolution: {
                action: 'import_as_distinct_occurrence',
                acknowledgedCandidateIds: c101.candidateIds,
              },
            },
          ],
          expenseRows: [],
        },
        { existingRecords: existing101 },
      )
      expect(rev101Resolved.canConfirm).toBe(true)
      expect(rev101Resolved.salesRows[0]!.reviewState).toBe('ready_to_confirm')

      // 205 similares -> truncamento acotado a 200 (partial_bounded): bloqueia import_as_distinct_occurrence,
      // mas permite keep_in_review_decide_later e discard_as_same_record sem deadlock!
      const existing205 = Array.from({ length: 205 }, (_, i) => makeExistingSale(i))
      const rev205 = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(incoming.provenance),
          salesRows: [incoming],
          expenseRows: [],
        },
        { existingRecords: existing205 },
      )
      const c205 = rev205.salesRows[0]!.conflict!
      expect(c205.candidateIds).toHaveLength(MIGRATION_BATCH_CONFIRMATION_LIMITS.maxSimilarCandidatesPerRow)
      expect(c205.totalCandidateCount).toBe(205)
      expect(c205.candidateCoverage).toBe('partial_bounded')
      expect(c205.omittedCandidateCount).toBe(5)
      expect(c205.allowedActions).not.toContain('import_as_distinct_occurrence')

      // Tentar forçar import_as_distinct_occurrence sob cobertura parcial é bloqueado!
      const rev205ImportBlocked = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(incoming.provenance),
          salesRows: [
            {
              ...incoming,
              conflictResolution: {
                action: 'import_as_distinct_occurrence',
                acknowledgedCandidateIds: c205.candidateIds,
              },
            },
          ],
          expenseRows: [],
        },
        { existingRecords: existing205 },
      )
      expect(rev205ImportBlocked.canConfirm).toBe(false)
      expect(
        rev205ImportBlocked.salesRows[0]!.fieldErrors.some(
          (e) => e.code === 'similarity_candidates_partial_coverage',
        ),
      ).toBe(true)

      // Alternativas operacionais funcionam sem deadlock!
      const rev205KeepInReview = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(incoming.provenance),
          salesRows: [
            {
              ...incoming,
              conflictResolution: {
                action: 'keep_in_review_decide_later',
                acknowledgedCandidateIds: c205.candidateIds,
              },
            },
          ],
          expenseRows: [],
        },
        { existingRecords: existing205 },
      )
      expect(rev205KeepInReview.canConfirm).toBe(true)
      expect(rev205KeepInReview.salesRows[0]!.reviewState).toBe('pending_review')

      // 206º candidato ainda altera reviewContextHash mesmo além do teto de 200!
      const existing206 = [...existing205, makeExistingSale(205)]
      const rev206 = await evaluateMigrationBatchReview(
        {
          companyId: COMPANY_A,
          auditFiles: makeAuditFiles(incoming.provenance),
          salesRows: [incoming],
          expenseRows: [],
        },
        { existingRecords: existing206 },
      )
      expect(rev206.reviewContextHash).not.toBe(rev205.reviewContextHash)
    })
  })
})
