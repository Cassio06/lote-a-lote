import { describe, expect, it, beforeEach, vi } from 'vitest'
import {
  parseLegacyBusinessDate,
  parseMoneyCents,
  type LegacyBusinessDate,
  type MoneyCents,
} from '../domain/contracts'
import {
  MIGRATION_CONFIRMATION_CONTRACT_VERSION,
  MIGRATION_CONTRACT_VERSION,
  MIGRATION_LEGACY_NON_EFFECTS,
  MIGRATION_MAPPING_VERSION,
  MIGRATION_PENDING_POLICIES_SNAPSHOT,
  MIGRATION_REVERSAL_PENDING_STATE,
  assertValidCanonicalOrigin,
  buildCanonicalRowOriginKey,
  buildConfirmedBatchOutcomeFromReview,
  clearAllPendingMigrationCommandMarkers,
  clearPendingMigrationCommandMarker,
  clearPendingMigrationCommandMarkersForUser,
  computeMigrationReviewVersion,
  createExpenseRowSubmissionFromPrepared,
  createSalesRowSubmissionFromPrepared,
  detectExpenseRowConflict,
  detectSalesRowConflict,
  evaluateIdempotentBatchCommand,
  evaluateMigrationBatchReview,
  isReviewVersionMatching,
  isSameCanonicalOrigin,
  isUncertainMigrationOutcome,
  loadPendingMigrationCommandMarker,
  loadPendingMigrationCommandMarkers,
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
    readonly provenanceOverrides?: Partial<PreparedProvenance>
  } = {},
): MigrationSalesRowSubmissionInput {
  const provenance = makeProvenance(overrides.provenanceOverrides)
  const base: MigrationSalesRowSubmissionInput = {
    rowId: overrides.rowId ?? `f1::s${provenance.sheetIndex}::r${provenance.rowNumber}`,
    selected: overrides.selected ?? true,
    provenance,
    original: overrides.original ?? {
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
  return base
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

function makeAuditFiles(provenance: PreparedProvenance = makeProvenance()): readonly MigrationAuditFileEntry[] {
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
      expect(MIGRATION_CONFIRMATION_CONTRACT_VERSION).toBe('mig-02-contract.v1')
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
    it('mantém a mesma identidade canônica quando o nome do arquivo ou mappingVersion muda', () => {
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

      // Proveniência de auditoria preserva o nome novo e a nova versão do mapeamento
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

  describe('Distinção entre origem repetida (CA-27), similaridade entre arquivos (CA-28) e vendas legítimas repetidas', () => {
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

      const receipt = buildConfirmedBatchOutcomeFromReview({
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
        batchId: 'batch-1',
        executionId: 'exec-1',
        confirmedByUserId: USER_OWNER,
        confirmedAt: '2026-12-11T19:00:00.000Z',
      })

      expect(receipt.rowOutcomes[0]?.outcomeStatus).toBe('already_processed_same_origin')
      expect(receipt.rowOutcomes[0]?.createdLegacyRecordId).toBeNull()
      expect(receipt.rowOutcomes[0]?.existingRecordId).toBe('legacy-sale-001')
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

    it('classifica arquivo modificado semelhante como conflito revisável por linha e permite vendas legítimas distintas (CA-28)', async () => {
      const existing = makeExistingSaleRecord()
      const similarCrossFileRow = makeSalesRow({
        rowId: 'file2::r8',
        provenanceOverrides: {
          fileName: 'marco_2026_revisado.xlsx',
          contentSha256: HASH_FILE_2,
          rowNumber: 8,
        },
      })

      // Sem decisão explícita => bloqueia confirmação com comparação lado a lado
      const unresolved = validateReviewedSalesRow(similarCrossFileRow, {
        companyId: COMPANY_A,
        existingRecords: [existing],
      })
      expect(unresolved.conflict?.kind).toBe('similar_cross_file_record')
      expect(unresolved.conflict?.resolutionScope).toBe('per_row')
      expect(unresolved.conflict?.allowedActions).toEqual([
        'import_as_distinct_occurrence',
        'discard_as_same_record',
        'keep_in_review_decide_later',
        'link_existing_pending_decision',
      ])
      expect(unresolved.conflict?.fieldComparisons.length).toBeGreaterThanOrEqual(5)
      expect(unresolved.conflict?.fieldComparisons[0]?.comparison).toBe('equal')
      expect(unresolved.reviewState).toBe('conflict_unresolved')
      expect(unresolved.fieldErrors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rowId: 'file2::r8',
            field: 'conflictResolution',
            code: 'similarity_conflict_unresolved',
          }),
        ]),
      )

      // Com decisão explícita "São vendas distintas" => confirma legitimamente
      const distinctRow: MigrationSalesRowSubmissionInput = {
        ...similarCrossFileRow,
        conflictResolution: { action: 'import_as_distinct_occurrence', note: 'Segunda venda no mesmo mês' },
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
        { ...similarCrossFileRow, conflictResolution: { action: 'discard_as_same_record' } },
        { companyId: COMPANY_A, existingRecords: [existing] },
      )
      expect(discarded.reviewState).toBe('ignored')
      expect(discarded.disposition).toBe('ignore')

      // Com decisão "Decidir depois" => mantida em revisão
      const decideLater = validateReviewedSalesRow(
        { ...similarCrossFileRow, conflictResolution: { action: 'keep_in_review_decide_later' } },
        { companyId: COMPANY_A, existingRecords: [existing] },
      )
      expect(decideLater.reviewState).toBe('pending_review')
      expect(decideLater.disposition).toBe('keep_in_review')

      // Com decisão de vínculo/fusão => bloqueada como pendente D-11/D-18
      const linkPending = validateReviewedSalesRow(
        { ...similarCrossFileRow, conflictResolution: { action: 'link_existing_pending_decision' } },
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
      // Quantidade e custo ausentes bloqueiam confirm_legacy_sale com erros por campo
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

      // Mesma linha mantida em revisão é aceita sem presumir venda
      const inReviewEval = validateReviewedSalesRow(
        { ...missingRow, disposition: 'keep_in_review' },
        { companyId: COMPANY_A },
      )
      expect(inReviewEval.reviewState).toBe('pending_review')
      expect(inReviewEval.fieldErrors).toHaveLength(0)
      expect(inReviewEval.effects.affectsLegacyHistory).toBe(false)

      // Zero explícito em custo exige confirmação por campo; confirmar custo NÃO confirma preço zero
      const zeroCostAndPrice = makeSalesRow({
        rowId: 'zero-1',
        original: {
          ...makeSalesRow().original,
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

      // Nome numérico exige confirmação ou edição preservando original
      const numericNameRow = makeSalesRow({
        rowId: 'num-1',
        original: {
          ...makeSalesRow().original,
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

    it('rejeita dia fictício em month_only, bloqueia data futura e preserva ausência de giro/caixa (CA-29)', () => {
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
      const futureEval = validateReviewedSalesRow(futureExactRow, {
        companyId: COMPANY_A,
        serverBusinessDate: '2026-12-11',
      })
      expect(futureEval.fieldErrors).toEqual(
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
          unitSalePriceCents: cents(130_000), // 2 * 1300 = 2600 vs cache 2500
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
      // Percentual válido aceito
      const validPct = validateReviewedExpenseRow(makeExpenseRow(), { companyId: COMPANY_A })
      expect(validPct.reviewState).toBe('ready_to_confirm')
      expect(validPct.singleRecordGuarantee).toBe(true)
      expect(validPct.cashImpactStatus).toBe('not_paid_not_cash')
      expect(validPct.resolvedAmountCents).toBe(25_000)
      expect(validPct.effects.createsCashEntry).toBe(false)

      // Preencher % e valor fixo no modo percentage_of_base é bloqueado (1 único registro)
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

      // Override explícito resolve divergência com 1 registro único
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

      // Linha de RELATÓRIO FINAL nunca pode ser confirmada como despesa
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

      // Escopo operacional / dedução consolidada => bloqueio pendente D-11/D-18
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

    it('detecta conflito de similaridade entre arquivos em despesas', () => {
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
    })
  })

  describe('Revisão em duas etapas, invalidação de reviewVersion, resumo por competência e idempotência (CA-33)', () => {
    it('calcula resumo exato por competência e invalida reviewVersion ao mudar seleção ou valor', async () => {
      const marchRow = makeSalesRow({
        rowId: 'mar-1',
        provenanceOverrides: { rowNumber: 8 },
        revisedOverrides: { competence: MARCH_2026 },
      })
      const aprilZeroRow = makeSalesRow({
        rowId: 'apr-1',
        provenanceOverrides: { rowNumber: 9 },
        original: {
          ...makeSalesRow().original,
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
      expect(review.effectSummary.unselectedCandidateRowsCount).toBe(3) // 2 externos + 1 no payload
      expect(review.effectSummary.expensesReadyToConfirmCount).toBe(1)
      expect(review.effectSummary.confirmedZeroFieldsCount).toBe(1)
      expect(review.effectSummary.totalSalesCostAggregateCents).toBe(180_000n)
      expect(review.effectSummary.totalSalesRevenueAggregateCents).toBe(290_000n)
      expect(review.effectSummary.totalExpensesAggregateCents).toBe(25_000n)
      expect(review.effectSummary.nonEffects.createsCashEntries).toBe(false)

      // Resumo ordenado por competência: 2026-03, 2026-04, unknown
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

      // Reordenar linhas sem alterar conteúdo mantém a mesma reviewVersion
      const reorderedInput: ReviewMigrationBatchInput = {
        ...batchInput,
        salesRows: [unselectedRow, pendingUnknownRow, aprilZeroRow, marchRow],
      }
      expect(serializeCanonicalMigrationBatch(reorderedInput)).toBe(
        serializeCanonicalMigrationBatch(batchInput),
      )
      expect(await isReviewVersionMatching(review.reviewVersion, reorderedInput)).toBe(true)

      // Alterar seleção ou valor revisado invalida reviewVersion imediatamente
      const editedInput: ReviewMigrationBatchInput = {
        ...batchInput,
        salesRows: [{ ...marchRow, selected: false }, aprilZeroRow, pendingUnknownRow, unselectedRow],
      }
      expect(await isReviewVersionMatching(review.reviewVersion, editedInput)).toBe(false)
      expect(await computeMigrationReviewVersion(editedInput)).not.toBe(review.reviewVersion)
    })

    it('controla idempotência por empresa, replay equivalente, conflito de payload, versão defasada e tombstone abandoned', async () => {
      const row = makeSalesRow()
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

      // 1. Primeira execução
      const firstDecision = await evaluateIdempotentBatchCommand({
        input: confirmInput,
        actorUserId: USER_OWNER,
        existingCommands: [],
      })
      expect(firstDecision.decision).toBe('execute_new')
      if (firstDecision.decision !== 'execute_new') {
        throw new Error('Esperado execute_new')
      }

      const receipt = buildConfirmedBatchOutcomeFromReview({
        input: confirmInput,
        review,
        batchId: 'batch-uuid-001',
        executionId: 'exec-uuid-001',
        confirmedByUserId: USER_OWNER,
        confirmedAt: '2026-12-11T19:15:00.000Z',
      })
      expect(receipt.replayed).toBe(false)
      expect(receipt.reversalState.policyStatus).toBe('pending_d11_d18_approval')
      expect(receipt.rowOutcomes[0]?.outcomeStatus).toBe('confirmed_legacy_sale')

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

      // 2. Reenvio equivalente (mesma chave, mesmo conteúdo, mesmo ator) => replay_completed
      const replayDecision = await evaluateIdempotentBatchCommand({
        input: confirmInput,
        actorUserId: USER_OWNER,
        existingCommands: [storedCompleted],
      })
      expect(replayDecision.decision).toBe('replay_completed')
      if (replayDecision.decision === 'replay_completed') {
        expect(replayDecision.receipt.replayed).toBe(true)
        expect(replayDecision.receipt.batchId).toBe('batch-uuid-001')
      }

      // 3. Mesmo key com conteúdo revisado diferente (nova reviewVersion) => idempotency_conflict
      const modifiedInput: ReviewMigrationBatchInput = {
        ...reviewInput,
        salesRows: [
          makeSalesRow({
            revisedOverrides: { unitSalePriceCents: cents(130_000), subtotalDivergenceConfirmed: true },
          }),
        ],
      }
      const modifiedReview = await evaluateMigrationBatchReview(modifiedInput)
      const conflictDecision = await evaluateIdempotentBatchCommand({
        input: {
          ...modifiedInput,
          idempotencyKey: 'mig02-idem-key-001',
          expectedReviewVersion: modifiedReview.reviewVersion,
          userConfirmedEffect: true,
        },
        actorUserId: USER_OWNER,
        existingCommands: [storedCompleted],
      })
      expect(conflictDecision.decision).toBe('idempotency_conflict')

      // 4. Mesmo key com outro ator => idempotency_conflict
      const otherActorDecision = await evaluateIdempotentBatchCommand({
        input: confirmInput,
        actorUserId: USER_OTHER,
        existingCommands: [storedCompleted],
      })
      expect(otherActorDecision.decision).toBe('idempotency_conflict')

      // 5. Mesmo key em outra empresa => escopo independente (execute_new)
      const companyBReviewInput: ReviewMigrationBatchInput = {
        ...reviewInput,
        companyId: COMPANY_B,
      }
      const companyBReview = await evaluateMigrationBatchReview(companyBReviewInput)
      const companyBDecision = await evaluateIdempotentBatchCommand({
        input: {
          ...companyBReviewInput,
          idempotencyKey: 'mig02-idem-key-001',
          expectedReviewVersion: companyBReview.reviewVersion,
          userConfirmedEffect: true,
        },
        actorUserId: USER_OWNER,
        existingCommands: [storedCompleted],
      })
      expect(companyBDecision.decision).toBe('execute_new')

      // 6. Versão de revisão defasada => validation_failed (review_version_mismatch)
      const staleDecision = await evaluateIdempotentBatchCommand({
        input: { ...confirmInput, expectedReviewVersion: '0'.repeat(64) },
        actorUserId: USER_OWNER,
        existingCommands: [],
      })
      expect(staleDecision).toMatchObject({
        decision: 'validation_failed',
        code: 'review_version_mismatch',
      })

      // 7. Sem confirmação explícita de efeito => validation_failed
      const unconfirmedDecision = await evaluateIdempotentBatchCommand({
        input: { ...confirmInput, userConfirmedEffect: false },
        actorUserId: USER_OWNER,
        existingCommands: [],
      })
      expect(unconfirmedDecision).toMatchObject({
        decision: 'validation_failed',
        code: 'effect_confirmation_required',
      })

      // 8. Chave abandonada (tombstone) e chave em andamento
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
      const saved = savePendingMigrationCommandMarker(USER_OWNER, COMPANY_A, {
        commandType: 'confirm_migration_batch',
        idempotencyKey: 'idem-key-opaque-1',
        reviewVersion: 'c'.repeat(64),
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
        reviewVersion: 'c'.repeat(64),
        startedAt: '2026-12-11T19:30:00.000Z',
      })

      // Isolamento entre empresas e usuários
      expect(loadPendingMigrationCommandMarkers(USER_OWNER, COMPANY_B)).toHaveLength(0)
      expect(loadPendingMigrationCommandMarkers(USER_OTHER, COMPANY_A)).toHaveLength(0)

      // Remoção seletiva por chave e limpeza por usuário
      savePendingMigrationCommandMarker(USER_OWNER, COMPANY_A, {
        commandType: 'confirm_migration_batch',
        idempotencyKey: 'idem-key-opaque-2',
        reviewVersion: 'd'.repeat(64),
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
        reviewVersion: 'e'.repeat(64),
        startedAt: '2026-12-11T19:32:00.000Z',
      })
      expect(saved).toBe(false)
    })
  })
})
