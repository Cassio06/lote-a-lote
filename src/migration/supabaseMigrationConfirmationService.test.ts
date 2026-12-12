import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { parseLegacyBusinessDate, parseMoneyCents } from '../domain/contracts'
import {
  MIGRATION_CONFIRMATION_CONTRACT_VERSION,
  MIGRATION_MAPPING_VERSION,
  createSupabaseMigrationConfirmationService,
  type ConfirmMigrationBatchInput,
  type ReviewMigrationBatchInput,
} from './index'

const COMPANY_A = '11111111-1111-4111-8111-111111111111'
const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const HASH_A = 'a'.repeat(64)
const HASH_CONTENT = '1'.repeat(64)
const HASH_CONTEXT = '2'.repeat(64)
const REVIEW_VERSION = `${HASH_CONTENT}.${HASH_CONTEXT}`

function makeReviewInput(): ReviewMigrationBatchInput {
  const competence = parseLegacyBusinessDate({
    precision: 'month_only',
    competenceYear: 2026,
    competenceMonth: 5,
  })
  return {
    companyId: COMPANY_A,
    unselectedCandidateRowsCount: 2,
    auditFiles: [
      {
        fileName: 'maio_2026_sintetico.xlsx',
        contentSha256: HASH_A,
        sheetName: 'Planilha de Lucro por Venda',
        sheetIndex: 0,
        mappingVersion: MIGRATION_MAPPING_VERSION,
        preparedAt: '2026-12-11T19:00:00.000Z',
      },
    ],
    salesRows: [
      {
        rowId: 'r8',
        selected: true,
        provenance: {
          fileName: 'maio_2026_sintetico.xlsx',
          contentSha256: HASH_A,
          sheetName: 'Planilha de Lucro por Venda',
          sheetIndex: 0,
          rowNumber: 8,
          mappingVersion: MIGRATION_MAPPING_VERSION,
          preparedAt: '2026-12-11T19:00:00.000Z',
        },
        original: {
          rawProductName: 'Placa de Vídeo Sintética',
          normalizedProductName: 'Placa de Vídeo Sintética',
          isNumericProductName: false,
          rawQuantity: '2',
          quantity: 2,
          rawUnitCost: 'R$ 900,00',
          unitCostCents: parseMoneyCents(90_000),
          isExplicitZeroCost: false,
          rawUnitSalePrice: 'R$ 1.250,00',
          unitSalePriceCents: parseMoneyCents(125_000),
          isExplicitZeroSalePrice: false,
          informedTotalCostCents: parseMoneyCents(180_000),
          informedTotalCostSource: 'formula_cache',
          informedTotalRevenueCents: parseMoneyCents(250_000),
          informedTotalRevenueSource: 'formula_cache',
          suggestedCompetence: competence,
          originalIssues: [],
        },
        revised: {
          productName: 'Placa de Vídeo Sintética',
          numericProductNameConfirmed: false,
          quantity: 2,
          unitCostCents: parseMoneyCents(90_000),
          unitSalePriceCents: parseMoneyCents(125_000),
          zeroConfirmations: {
            unitCostZeroConfirmed: false,
            unitSalePriceZeroConfirmed: false,
          },
          subtotalDivergenceConfirmed: false,
          competence,
          notes: null,
        },
        disposition: 'confirm_legacy_sale',
        conflictResolution: null,
        ongoingAcquisitionRef: null,
      },
    ],
    expenseRows: [],
  }
}

function makeConfirmInput(): ConfirmMigrationBatchInput {
  return {
    ...makeReviewInput(),
    idempotencyKey: 'mig02-idem-service-test-1',
    expectedReviewVersion: REVIEW_VERSION,
    userConfirmedEffect: true,
  }
}

function makeRawReceiptPayload(replayed = false): Record<string, unknown> {
  return {
    contractVersion: MIGRATION_CONFIRMATION_CONTRACT_VERSION,
    batchId: 'batch-uuid-1',
    companyId: COMPANY_A,
    executionId: 'exec-uuid-1',
    idempotencyKey: 'mig02-idem-service-test-1',
    contentHash: HASH_CONTENT,
    reviewContextHash: HASH_CONTEXT,
    reviewVersion: REVIEW_VERSION,
    replayed,
    atomicityMode: 'atomic_logical_batch',
    confirmedByUserId: USER_A,
    confirmedAt: '2026-12-11T20:00:00.000Z',
    auditFiles: makeReviewInput().auditFiles,
    rowOutcomes: [
      {
        rowId: 'r8',
        canonicalOriginKey: `${COMPANY_A}::${HASH_A}::s0::r8`,
        provenance: {
          ...makeReviewInput().salesRows[0]!.provenance,
          importedByUserId: USER_A,
          importedAt: '2026-12-11T20:00:00.000Z',
        },
        disposition: 'confirm_legacy_sale',
        outcomeStatus: 'confirmed_legacy_sale',
        createdLegacyRecordId: 'sale-uuid-1',
        existingRecordId: null,
        competence: {
          precision: 'month_only',
          businessDate: null,
          competenceYear: 2026,
          competenceMonth: 5,
        },
        calculatedTotalCostCents: 180_000,
        calculatedTotalRevenueCents: 250_000,
        conflictDecision: null,
        reason: 'Confirmada no histórico mensal legado.',
        fieldErrors: [],
      },
    ],
    expenseOutcomes: [],
    summary: {
      currencyCode: 'BRL',
      totalSubmittedSalesRows: 1,
      totalSubmittedExpenseRows: 0,
      unselectedCandidateRowsCount: 2,
      salesReadyToConfirmCount: 1,
      salesKeptInReviewCount: 0,
      salesIgnoredCount: 0,
      salesAlreadyExistingCount: 0,
      salesBlockedCount: 0,
      expensesReadyToConfirmCount: 0,
      expensesKeptInReviewCount: 0,
      expensesIgnoredCount: 0,
      expensesAlreadyExistingCount: 0,
      expensesBlockedCount: 0,
      conflictsTotalCount: 0,
      conflictsUnresolvedCount: 0,
      conflictsResolvedAsDistinctCount: 0,
      confirmedZeroFieldsCount: 0,
      totalSalesCostAggregateCents: '180000',
      totalSalesRevenueAggregateCents: '250000',
      totalSalesQuantity: 2,
      totalExpensesAggregateCents: '0',
      byCompetence: [
        {
          competenceKey: '2026-05',
          precision: 'month_only',
          competenceYear: 2026,
          competenceMonth: 5,
          dayRecorded: false,
          salesConfirmedCount: 1,
          salesKeptInReviewCount: 0,
          salesIgnoredCount: 0,
          salesAlreadyExistingCount: 0,
          salesExcludedCount: 0,
          salesMissingCostCount: 0,
          salesMissingQuantityCount: 0,
          salesConfirmedZeroCostCount: 0,
          salesConfirmedZeroSalePriceCount: 0,
          salesTotalCostAggregateCents: '180000',
          salesTotalRevenueAggregateCents: '250000',
          salesTotalQuantity: 2,
          expensesConfirmedCount: 0,
          expensesKeptInReviewCount: 0,
          expensesIgnoredCount: 0,
          expensesAlreadyExistingCount: 0,
          expensesTotalAggregateCents: '0',
        },
      ],
    },
    reversalState: {
      policyStatus: 'pending_d11_d18_approval',
      undoAvailable: false,
      cascadeDeleteForbidden: true,
      dependencyCheckRequired: true,
      reason: 'Aguardando D-11/D-18.',
    },
  }
}

function createMockSupabase(rpcImpl: ReturnType<typeof vi.fn>): SupabaseClient {
  return { rpc: rpcImpl } as unknown as SupabaseClient
}

describe('MIG-02 · createSupabaseMigrationConfirmationService', () => {
  it('reviewBatch envia parâmetros esperados e hidrata BigInt, divergências assinadas e competência', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        contractVersion: MIGRATION_CONFIRMATION_CONTRACT_VERSION,
        companyId: COMPANY_A,
        contentHash: HASH_CONTENT,
        reviewContextHash: HASH_CONTEXT,
        reviewVersion: REVIEW_VERSION,
        resolvedServerBusinessDate: '2026-12-11',
        canConfirm: true,
        salesRows: [
          {
            rowId: 'r8',
            canonicalOriginKey: `${COMPANY_A}::${HASH_A}::s0::r8`,
            selected: true,
            disposition: 'confirm_legacy_sale',
            reviewState: 'ready_to_confirm',
            wasRevisedByUser: false,
            calculatedTotalCostCents: 180_000,
            calculatedTotalRevenueCents: 250_000,
            totalCostDivergenceCents: -500,
            totalRevenueDivergenceCents: 0,
            hasConfirmedZeroCost: false,
            hasConfirmedZeroSalePrice: false,
            conflict: null,
            fieldErrors: [],
            effects: { affectsLegacyHistory: true },
          },
        ],
        expenseRows: [],
        fieldErrors: [],
        batchErrors: [],
        effectSummary: makeRawReceiptPayload().summary,
      },
      error: null,
    })

    const service = createSupabaseMigrationConfirmationService(createMockSupabase(rpc))
    const input = makeReviewInput()
    const res = await service.reviewBatch(input)

    expect(rpc).toHaveBeenCalledWith('review_migration_batch', {
      p_company_id: COMPANY_A,
      p_audit_files: input.auditFiles,
      p_sales_rows: input.salesRows,
      p_expense_rows: input.expenseRows,
      p_unselected_candidate_rows_count: 2,
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.reviewVersion).toBe(REVIEW_VERSION)
      expect(res.data.resolvedServerBusinessDate).toBe('2026-12-11')
      expect(res.data.salesRows[0]?.totalCostDivergenceCents).toBe(-500)
      expect(res.data.effectSummary.totalSalesCostAggregateCents).toBe(180_000n)
      expect(res.data.effectSummary.totalSalesRevenueAggregateCents).toBe(250_000n)
      expect(res.data.effectSummary.byCompetence[0]?.salesTotalRevenueAggregateCents).toBe(250_000n)
      expect(res.data.effectSummary.nonEffects.createsCashEntries).toBe(false)
    }
  })

  it('confirmBatch hidrata recibo com IDs persistidos e sinalização de replay', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          replayed: true,
          execution_id: 'exec-uuid-1',
          response_payload: makeRawReceiptPayload(true),
        },
      ],
      error: null,
    })

    const service = createSupabaseMigrationConfirmationService(createMockSupabase(rpc))
    const input = makeConfirmInput()
    const res = await service.confirmBatch(input)

    expect(rpc).toHaveBeenCalledWith('confirm_migration_batch', {
      p_company_id: COMPANY_A,
      p_idempotency_key: input.idempotencyKey,
      p_expected_review_version: REVIEW_VERSION,
      p_user_confirmed_effect: true,
      p_audit_files: input.auditFiles,
      p_sales_rows: input.salesRows,
      p_expense_rows: input.expenseRows,
      p_unselected_candidate_rows_count: 2,
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.replayed).toBe(true)
      expect(res.data.batchId).toBe('batch-uuid-1')
      expect(res.data.rowOutcomes[0]?.createdLegacyRecordId).toBe('sale-uuid-1')
      expect(res.data.summary.totalSalesCostAggregateCents).toBe(180_000n)
      expect(res.data.reversalState.undoAvailable).toBe(false)
    }
  })

  it('checkCommandResult e abandonCommand reconciliam completed, in_progress, abandoned e not_found', async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: [
          {
            found: true,
            command_status: 'completed',
            execution_id: 'exec-uuid-1',
            response_payload: makeRawReceiptPayload(false),
          },
        ],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [{ found: false, command_status: 'in_progress', execution_id: null, response_payload: null }],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [{ outcome: 'abandoned', execution_id: 'tomb-uuid-1', response_payload: null }],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [
          {
            outcome: 'completed',
            execution_id: 'exec-uuid-1',
            response_payload: makeRawReceiptPayload(false),
          },
        ],
        error: null,
      })

    const service = createSupabaseMigrationConfirmationService(createMockSupabase(rpc))

    const completed = await service.checkCommandResult(COMPANY_A, 'confirm_migration_batch', 'k1')
    expect(completed.ok && completed.data.status === 'completed' && completed.data.receipt.batchId).toBe(
      'batch-uuid-1',
    )

    const inProgress = await service.checkCommandResult(COMPANY_A, 'confirm_migration_batch', 'k2')
    expect(inProgress).toEqual({
      ok: true,
      data: { status: 'in_progress', executionId: null, receipt: null },
    })

    const abandoned = await service.abandonCommand(COMPANY_A, 'confirm_migration_batch', 'k3')
    expect(abandoned).toEqual({
      ok: true,
      data: { status: 'abandoned', executionId: 'tomb-uuid-1', receipt: null },
    })

    const abandonAlreadyDone = await service.abandonCommand(
      COMPANY_A,
      'confirm_migration_batch',
      'k1',
    )
    expect(
      abandonAlreadyDone.ok &&
        abandonAlreadyDone.data.status === 'completed' &&
        abandonAlreadyDone.data.receipt.batchId,
    ).toBe('batch-uuid-1')
  })

  it('listImportBatches e getImportBatchDetail hidratam histórico e recibo completo', async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          companyId: COMPANY_A,
          totalCount: 1,
          limit: 10,
          offset: 0,
          items: [
            {
              batchId: 'batch-uuid-1',
              companyId: COMPANY_A,
              idempotencyKey: 'mig02-idem-service-test-1',
              reviewVersion: REVIEW_VERSION,
              confirmedByUserId: USER_A,
              confirmedAt: '2026-12-11T20:00:00.000Z',
              fileCount: 1,
              salesConfirmedCount: 1,
              expensesConfirmedCount: 0,
              keptInReviewCount: 0,
              alreadyExistingCount: 0,
              reversalState: { undoAvailable: false },
            },
          ],
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { batch: makeRawReceiptPayload(false) },
        error: null,
      })

    const service = createSupabaseMigrationConfirmationService(createMockSupabase(rpc))
    const listRes = await service.listImportBatches(COMPANY_A, { limit: 10, offset: 0 })
    expect(listRes.ok).toBe(true)
    if (listRes.ok) {
      expect(listRes.data.totalCount).toBe(1)
      expect(listRes.data.items[0]?.batchId).toBe('batch-uuid-1')
    }

    const detailRes = await service.getImportBatchDetail(COMPANY_A, 'batch-uuid-1')
    expect(detailRes.ok).toBe(true)
    if (detailRes.ok) {
      expect(detailRes.data.batch.summary.totalSalesRevenueAggregateCents).toBe(250_000n)
      expect(detailRes.data.batch.rowOutcomes[0]?.createdLegacyRecordId).toBe('sale-uuid-1')
    }
  })

  it('mapeia SQLSTATEs da MIG-02 (concorrência, versão, conflito, D-11/D-18, validação, idempotência, sessão e rede)', async () => {
    const cases: Array<{
      readonly error: { code?: string; message: string; details?: string; hint?: string }
      readonly expectedCode: string
      readonly extraCheck?: (res: Extract<Awaited<ReturnType<ReturnType<typeof createSupabaseMigrationConfirmationService>['confirmBatch']>>, { ok: false }>) => void
    }> = [
      {
        error: { code: 'PGRST301', message: 'JWT expired' },
        expectedCode: 'session_expired',
      },
      {
        error: { code: '42501', message: 'active company membership required' },
        expectedCode: 'forbidden',
      },
      {
        error: { code: 'P0404', message: 'import batch not found' },
        expectedCode: 'not_found',
      },
      {
        error: { code: 'P0409', message: 'idempotency_conflict: divergent payload' },
        expectedCode: 'idempotency_conflict',
      },
      {
        error: { code: 'P0410', message: 'idempotency_abandoned: key was abandoned' },
        expectedCode: 'command_abandoned',
      },
      {
        error: {
          code: 'P0412',
          message: 'concurrent_conflict_detected: contexto mudou',
          details: `current_review_version=${REVIEW_VERSION} conflicting_row_ids=r8,r9`,
        },
        expectedCode: 'concurrent_conflict_detected',
        extraCheck: (res) => {
          expect(res.currentReviewVersion).toBe(REVIEW_VERSION)
          expect(res.conflictingRowIds).toEqual(['r8', 'r9'])
        },
      },
      {
        error: {
          code: 'P0413',
          message: 'review_version_mismatch: conteúdo mudou',
          details: `current_review_version=${REVIEW_VERSION}`,
        },
        expectedCode: 'review_version_mismatch',
        extraCheck: (res) => {
          expect(res.currentReviewVersion).toBe(REVIEW_VERSION)
        },
      },
      {
        error: {
          code: 'P0414',
          message: 'conflict_unresolved: resolva conflitos',
          details: 'conflicting_row_ids=r8',
          hint: JSON.stringify([
            {
              rowId: 'r8',
              rowKind: 'sales',
              field: 'conflictResolution',
              code: 'similarity_conflict_unresolved',
              severity: 'error',
              message: 'Decida explicitamente.',
            },
          ]),
        },
        expectedCode: 'conflict_unresolved',
        extraCheck: (res) => {
          expect(res.conflictingRowIds).toEqual(['r8'])
          expect(res.fieldErrors?.[0]?.code).toBe('similarity_conflict_unresolved')
        },
      },
      {
        error: {
          code: 'P0428',
          message: 'pending_decision_scope: aguarda D-11/D-18',
          details:
            'pending_decision_id=D-11_D-18 scope_guard_reason=ongoing_operation_acquisition_link_pending_d11_d18',
        },
        expectedCode: 'pending_decision_scope',
        extraCheck: (res) => {
          expect(res.pendingDecisionId).toBe('D-11_D-18')
          expect(res.scopeGuardReason).toBe('ongoing_operation_acquisition_link_pending_d11_d18')
        },
      },
      {
        error: {
          code: 'P0422',
          message: 'validation: lote inválido',
          details: JSON.stringify([
            {
              rowId: null,
              rowKind: 'batch',
              field: 'batch',
              code: 'empty_batch_selection',
              severity: 'error',
              message: 'Selecione ao menos uma linha.',
            },
          ]),
          hint: '[]',
        },
        expectedCode: 'validation',
        extraCheck: (res) => {
          expect(res.batchErrors?.[0]?.code).toBe('empty_batch_selection')
        },
      },
    ]

    for (const tc of cases) {
      const rpc = vi.fn().mockResolvedValue({ data: null, error: tc.error })
      const service = createSupabaseMigrationConfirmationService(createMockSupabase(rpc))
      const res = await service.confirmBatch(makeConfirmInput())
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.code).toBe(tc.expectedCode)
        tc.extraCheck?.(res)
      }
    }

    // Exceção de rede capturada sem lançar -> resultado incerto (`network`)
    const networkRpc = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    const networkService = createSupabaseMigrationConfirmationService(createMockSupabase(networkRpc))
    const netRes = await networkService.confirmBatch(makeConfirmInput())
    expect(netRes.ok).toBe(false)
    if (!netRes.ok) {
      expect(netRes.code).toBe('network')
    }
  })
})
