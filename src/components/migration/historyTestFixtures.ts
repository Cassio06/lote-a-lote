/**
 * Fixtures sintéticas do histórico de lotes (MIG-02). Nenhum dado real: arquivos, valores e
 * identificadores são inventados. O serviço roteirizável permite segurar respostas, falhar a
 * próxima chamada e conferir exatamente o que a interface pediu.
 */
import {
  MIGRATION_CONFIRMATION_CONTRACT_VERSION,
  MIGRATION_LEGACY_NON_EFFECTS,
  MIGRATION_PENDING_POLICIES_SNAPSHOT,
  MIGRATION_REVERSAL_PENDING_STATE,
  type ConfirmMigrationBatchResult,
  type MigrationBatchListItem,
  type MigrationBatchListQuery,
  type MigrationCompetenceSummary,
  type MigrationConfirmationErrorCode,
  type MigrationConfirmationService,
  type MigrationServiceResult,
} from '../../migration'
import type { MoneyCents } from '../../domain/contracts'

export interface ReceiptOptions {
  readonly companyId?: string
  readonly confirmedAt?: string
  readonly confirmedByUserId?: string
  readonly fileName?: string
  readonly competences?: readonly { readonly year: number; readonly month: number }[]
  readonly sales?: number
  readonly expenses?: number
}

function competence(year: number, month: number, sales: number, expenses: number): MigrationCompetenceSummary {
  return {
    competenceKey: `${year}-${String(month).padStart(2, '0')}`,
    precision: 'month_only',
    competenceYear: year,
    competenceMonth: month,
    dayRecorded: false,
    salesConfirmedCount: sales,
    salesKeptInReviewCount: 0,
    salesIgnoredCount: 0,
    salesAlreadyExistingCount: 0,
    salesExcludedCount: 0,
    salesMissingCostCount: 0,
    salesMissingQuantityCount: 0,
    salesConfirmedZeroCostCount: 0,
    salesConfirmedAbsentCostCount: 0,
    salesConfirmedZeroSalePriceCount: 0,
    salesTotalCostAggregateCents: BigInt(sales) * 120_000n,
    salesTotalRevenueAggregateCents: BigInt(sales) * 180_000n,
    salesTotalQuantity: sales,
    expensesConfirmedCount: expenses,
    expensesKeptInReviewCount: 0,
    expensesIgnoredCount: 0,
    expensesAlreadyExistingCount: 0,
    expensesTotalAggregateCents: BigInt(expenses) * 25_000n,
  }
}

/** Recibo sintético de um lote confirmado; `n` varia identificadores e datas de forma estável. */
export function makeReceipt(n: number, options: ReceiptOptions = {}): ConfirmMigrationBatchResult {
  const companyId = options.companyId ?? 'comp-1'
  const sales = options.sales ?? 2
  const expenses = options.expenses ?? 1
  const competences = options.competences ?? [{ year: 2026, month: 3 }]
  const fileName = options.fileName ?? `vendas_sintetica_${n}.csv`
  const day = String(Math.min(28, n)).padStart(2, '0')
  const confirmedAt = options.confirmedAt ?? `2026-11-${day}T15:30:00.000Z`
  const sha = String(n).padStart(2, '0').repeat(32)
  return {
    contractVersion: MIGRATION_CONFIRMATION_CONTRACT_VERSION,
    batchId: `lote-historico-${String(n).padStart(3, '0')}`,
    companyId,
    executionId: `execucao-historico-${n}`,
    idempotencyKey: `chave-${String(n).padStart(3, '0')}-abcdef`,
    contentHash: `c${sha}`.slice(0, 64),
    reviewContextHash: `d${sha}`.slice(0, 64),
    reviewVersion: `c${sha}.d${sha}`,
    replayed: false,
    atomicityMode: 'atomic_logical_batch',
    confirmedByUserId: options.confirmedByUserId ?? 'user-1',
    confirmedAt,
    auditFiles: [
      {
        fileName,
        contentSha256: sha,
        sheetName: 'Março',
        sheetIndex: 0,
        mappingVersion: 'mig-01.v1',
        preparedAt: confirmedAt,
      },
    ],
    rowOutcomes: Array.from({ length: sales }, (_, index) => ({
      rowId: `venda-${n}-${index + 1}`,
      canonicalOriginKey: `origem-${n}-${index + 1}`,
      provenance: {
        fileName,
        contentSha256: sha,
        sheetName: 'Março',
        sheetIndex: 0,
        rowNumber: index + 2,
        mappingVersion: 'mig-01.v1',
        importedByUserId: options.confirmedByUserId ?? 'user-1',
        importedAt: confirmedAt,
        preparedAt: confirmedAt,
      },
      disposition: 'confirm_legacy_sale' as const,
      outcomeStatus: 'confirmed_legacy_sale' as const,
      createdLegacyRecordId: `registro-venda-${n}-${index + 1}`,
      existingRecordId: null,
      competence: {
        precision: 'month_only' as const,
        businessDate: null,
        competenceYear: competences[0]?.year ?? 2026,
        competenceMonth: competences[0]?.month ?? 3,
      },
      calculatedTotalCostCents: 120_000 as MoneyCents,
      calculatedTotalRevenueCents: 180_000 as MoneyCents,
      conflictDecision: null,
      reason: 'Gravada no histórico legado.',
      fieldErrors: [],
    })),
    expenseOutcomes: [],
    summary: {
      currencyCode: 'BRL',
      totalSubmittedSalesRows: sales,
      totalSubmittedExpenseRows: expenses,
      unselectedCandidateRowsCount: 0,
      salesReadyToConfirmCount: sales,
      salesKeptInReviewCount: 1,
      salesIgnoredCount: 0,
      salesAlreadyExistingCount: 0,
      salesBlockedCount: 0,
      expensesReadyToConfirmCount: expenses,
      expensesKeptInReviewCount: 0,
      expensesIgnoredCount: 0,
      expensesAlreadyExistingCount: 0,
      expensesBlockedCount: 0,
      conflictsTotalCount: 0,
      conflictsUnresolvedCount: 0,
      conflictsResolvedAsDistinctCount: 0,
      confirmedZeroFieldsCount: 0,
      confirmedAbsentCostCount: 0,
      totalSalesCostAggregateCents: BigInt(sales) * 120_000n,
      totalSalesRevenueAggregateCents: BigInt(sales) * 180_000n,
      totalSalesQuantity: sales,
      totalExpensesAggregateCents: BigInt(expenses) * 25_000n,
      byCompetence: competences.map((item) => competence(item.year, item.month, sales, expenses)),
      nonEffects: MIGRATION_LEGACY_NON_EFFECTS,
    },
    reversalState: MIGRATION_REVERSAL_PENDING_STATE,
    pendingPolicies: MIGRATION_PENDING_POLICIES_SNAPSHOT,
  }
}

export function toListItem(receipt: ConfirmMigrationBatchResult): MigrationBatchListItem {
  return {
    batchId: receipt.batchId,
    companyId: receipt.companyId,
    idempotencyKey: receipt.idempotencyKey,
    reviewVersion: receipt.reviewVersion,
    confirmedByUserId: receipt.confirmedByUserId,
    confirmedAt: receipt.confirmedAt,
    fileCount: receipt.auditFiles.length,
    salesConfirmedCount: receipt.summary.salesReadyToConfirmCount,
    expensesConfirmedCount: receipt.summary.expensesReadyToConfirmCount,
    keptInReviewCount: receipt.summary.salesKeptInReviewCount + receipt.summary.expensesKeptInReviewCount,
    alreadyExistingCount: receipt.summary.salesAlreadyExistingCount + receipt.summary.expensesAlreadyExistingCount,
    reversalState: receipt.reversalState,
  }
}

export type HistoryFailureScript = MigrationConfirmationErrorCode | 'throw'

export interface Gate {
  readonly release: () => void
}

export interface FakeHistoryService extends MigrationConfirmationService {
  readonly calls: {
    readonly list: { readonly companyId: string; readonly query: MigrationBatchListQuery | undefined }[]
    readonly detail: { readonly companyId: string; readonly batchId: string }[]
  }
  /** Substitui os lotes que a próxima consulta enxerga (simula lote novo ou lista que encolheu). */
  setBatches: (next: readonly ConfirmMigrationBatchResult[]) => void
  holdNextList: () => Gate
  holdNextDetail: () => Gate
  failNextList: (code: HistoryFailureScript) => void
  failNextDetail: (code: HistoryFailureScript) => void
}

function hold(set: (promise: Promise<void>) => void): Gate {
  let release = () => undefined as void
  set(
    new Promise<void>((resolve) => {
      release = () => resolve()
    }),
  )
  return { release }
}

function refusal(code: MigrationConfirmationErrorCode): MigrationServiceResult<never> {
  return { ok: false, code, message: `Recusa roteirizada (${code}).` }
}

export function createFakeHistoryService(initial: readonly ConfirmMigrationBatchResult[]): FakeHistoryService {
  let batches = [...initial]
  let listGate: Promise<void> | null = null
  let detailGate: Promise<void> | null = null
  let listFailure: HistoryFailureScript | null = null
  let detailFailure: HistoryFailureScript | null = null
  const calls: FakeHistoryService['calls'] = { list: [], detail: [] }
  const unused = async (): Promise<never> => {
    throw new Error('Fora do escopo dos testes do histórico.')
  }

  return {
    calls,
    setBatches: (next) => {
      batches = [...next]
    },
    holdNextList: () => hold((promise) => (listGate = promise)),
    holdNextDetail: () => hold((promise) => (detailGate = promise)),
    failNextList: (code) => {
      listFailure = code
    },
    failNextDetail: (code) => {
      detailFailure = code
    },
    reviewBatch: unused,
    confirmBatch: unused,
    checkCommandResult: unused,
    abandonCommand: unused,

    async listImportBatches(companyId, query) {
      calls.list.push({ companyId, query })
      const gate = listGate
      listGate = null
      if (gate) {
        await gate
      }
      const failure = listFailure
      listFailure = null
      if (failure === 'throw') {
        throw new Error('rede caiu')
      }
      if (failure) {
        return refusal(failure)
      }
      const limit = query?.limit ?? 25
      const offset = query?.offset ?? 0
      const own = batches.filter((batch) => batch.companyId === companyId)
      return {
        ok: true,
        data: {
          companyId,
          items: own.slice(offset, offset + limit).map(toListItem),
          totalCount: own.length,
          limit,
          offset,
        },
      }
    },

    async getImportBatchDetail(companyId, batchId) {
      calls.detail.push({ companyId, batchId })
      const gate = detailGate
      detailGate = null
      if (gate) {
        await gate
      }
      const failure = detailFailure
      detailFailure = null
      if (failure === 'throw') {
        throw new Error('rede caiu')
      }
      if (failure) {
        return refusal(failure)
      }
      const found = batches.find((batch) => batch.companyId === companyId && batch.batchId === batchId)
      return found ? { ok: true, data: { batch: found } } : refusal('not_found')
    },
  }
}
