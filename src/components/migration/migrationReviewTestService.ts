/**
 * Serviço de confirmação sintético para os testes da etapa de revisão (MIG-02).
 *
 * Roda a lógica de domínio real de `src/migration` em memória (pré-voo, máquina de
 * idempotência e recibo) e permite roteirizar falhas: resposta perdida depois do commit,
 * falha antes do commit, recusas determinísticas e respostas seguradas até serem liberadas.
 * Nenhum dado real: tudo vem de fixtures sintéticas.
 */
import {
  assembleConfirmedBatchResult,
  evaluateIdempotentBatchCommand,
  evaluateMigrationBatchReview,
  toMigrationAuditProvenance,
  buildCanonicalRowOriginKey,
  type ConfirmMigrationBatchInput,
  type ExistingLegacyRecordSummary,
  type MigrationCommandAbandonResult,
  type MigrationCommandCheckResult,
  type MigrationConfirmationErrorCode,
  type MigrationConfirmationService,
  type MigrationSalesRowSubmissionInput,
  type MigrationServiceResult,
  type ReviewMigrationBatchInput,
  type ReviewMigrationBatchResult,
  type StoredIdempotentCommandSnapshot,
} from '../../migration'

export type ConfirmScript =
  | 'commit'
  | 'commit_then_lose'
  | 'lose_before_commit'
  | {
      readonly error: MigrationConfirmationErrorCode
      readonly message?: string
      readonly conflictingRowIds?: readonly string[]
    }

export interface FakeServiceOptions {
  readonly actorUserId?: string
  readonly serverBusinessDate?: string
  /** Registros legados já existentes, derivados do conteúdo enviado em cada chamada. */
  readonly existing?: (input: ReviewMigrationBatchInput) => readonly ExistingLegacyRecordSummary[]
  /** Ajusta o resultado do pré-voo antes de a interface vê-lo (por exemplo, campos aditivos do contrato). */
  readonly transformReview?: (review: ReviewMigrationBatchResult) => ReviewMigrationBatchResult
}

export interface Gate {
  readonly release: () => void
}

export interface FakeMigrationService extends MigrationConfirmationService {
  readonly calls: {
    readonly review: ReviewMigrationBatchInput[]
    readonly confirm: ConfirmMigrationBatchInput[]
    readonly check: string[]
    readonly abandon: string[]
  }
  readonly commands: StoredIdempotentCommandSnapshot[]
  readonly script: ConfirmScript[]
  /** Segura a próxima resposta do pré-voo até `release()`. */
  holdNextReview: () => Gate
  /** Segura a próxima resposta da confirmação até `release()`. */
  holdNextConfirm: () => Gate
  lastReview: () => ReviewMigrationBatchResult | null
}

function summaryFromSalesRow(
  companyId: string,
  row: MigrationSalesRowSubmissionInput,
  overrides: Partial<ExistingLegacyRecordSummary> = {},
): ExistingLegacyRecordSummary {
  return {
    recordId: `rec-${row.rowId}`,
    recordKind: 'legacy_sale',
    companyId,
    canonicalOriginKey: buildCanonicalRowOriginKey({
      companyId,
      contentSha256: row.provenance.contentSha256,
      sheetIndex: row.provenance.sheetIndex,
      rowNumber: row.provenance.rowNumber,
    }),
    provenance: toMigrationAuditProvenance(row.provenance, {
      importedByUserId: 'user-antigo',
      importedAt: '2026-11-01T10:00:00.000Z',
    }),
    productOrLabel: row.revised.productName ?? '',
    competence: row.revised.competence,
    quantity: row.revised.quantity,
    unitCostCents: row.revised.unitCostCents,
    unitSalePriceCents: row.revised.unitSalePriceCents,
    totalCostCents: null,
    totalRevenueCents: null,
    expenseAmountCents: null,
    expensePercentBasisPoints: null,
    ...overrides,
  }
}

/** Registro existente da mesma origem (mesmo conteúdo e posição) vindo de outro nome de arquivo. */
export function existingSameOrigin(
  companyId: string,
  row: MigrationSalesRowSubmissionInput,
  overrides: Partial<ExistingLegacyRecordSummary> = {},
): ExistingLegacyRecordSummary {
  const base = summaryFromSalesRow(companyId, row, overrides)
  return {
    ...base,
    provenance: { ...base.provenance, fileName: 'nome-antigo-do-arquivo.csv', mappingVersion: 'mig-00.antigo' },
    ...overrides,
  }
}

/** Registro existente parecido, de outro arquivo (outro hash de conteúdo). */
export function existingSimilar(
  companyId: string,
  row: MigrationSalesRowSubmissionInput,
  recordId: string,
): ExistingLegacyRecordSummary {
  const base = summaryFromSalesRow(companyId, row, { recordId })
  const otherSha = 'f'.repeat(64)
  return {
    ...base,
    canonicalOriginKey: buildCanonicalRowOriginKey({
      companyId,
      contentSha256: otherSha,
      sheetIndex: 0,
      rowNumber: 3,
    }),
    provenance: { ...base.provenance, contentSha256: otherSha, rowNumber: 3, fileName: 'vendas-outro-arquivo.xlsx' },
  }
}

export function createFakeMigrationService(options: FakeServiceOptions = {}): FakeMigrationService {
  const actorUserId = options.actorUserId ?? 'user-1'
  const serverBusinessDate = options.serverBusinessDate ?? '2026-12-11'
  const commands: StoredIdempotentCommandSnapshot[] = []
  const committed: ExistingLegacyRecordSummary[] = []
  const script: ConfirmScript[] = []
  const calls = {
    review: [] as ReviewMigrationBatchInput[],
    confirm: [] as ConfirmMigrationBatchInput[],
    check: [] as string[],
    abandon: [] as string[],
  }
  let reviewGate: Promise<void> | null = null
  let confirmGate: Promise<void> | null = null
  let last: ReviewMigrationBatchResult | null = null
  let sequence = 0

  const serverContext = (input: ReviewMigrationBatchInput) => ({
    serverBusinessDate,
    serverTimezone: 'America/Sao_Paulo',
    existingRecords: [...(options.existing?.(input) ?? []), ...committed],
  })

  function hold(set: (promise: Promise<void> | null) => void): Gate {
    let release = () => undefined as void
    const promise = new Promise<void>((resolve) => {
      release = () => resolve()
    })
    set(promise)
    return { release }
  }

  const service: FakeMigrationService = {
    calls,
    commands,
    script,
    holdNextReview: () => hold((promise) => (reviewGate = promise)),
    holdNextConfirm: () => hold((promise) => (confirmGate = promise)),
    lastReview: () => last,

    async reviewBatch(input) {
      calls.review.push(input)
      const gate = reviewGate
      reviewGate = null
      if (gate) {
        await gate
      }
      const evaluated = await evaluateMigrationBatchReview(input, serverContext(input))
      const result = options.transformReview ? options.transformReview(evaluated) : evaluated
      last = result
      return { ok: true, data: result }
    },

    async confirmBatch(input): Promise<MigrationServiceResult<Awaited<ReturnType<typeof assembleConfirmedBatchResult>>>> {
      calls.confirm.push(input)
      const step = script.shift() ?? 'commit'
      const gate = confirmGate
      confirmGate = null
      if (gate) {
        await gate
      }
      if (step === 'lose_before_commit') {
        return { ok: false, code: 'network', message: 'Falha de rede antes de chegar ao servidor.' }
      }
      if (typeof step === 'object') {
        return {
          ok: false,
          code: step.error,
          message: step.message ?? 'Recusa roteirizada.',
          conflictingRowIds: step.conflictingRowIds,
        }
      }
      const decision = await evaluateIdempotentBatchCommand({
        input,
        actorUserId,
        existingCommands: commands,
        serverContext: serverContext(input),
      })
      switch (decision.decision) {
        case 'replay_completed':
          return { ok: true, data: decision.receipt }
        case 'idempotency_conflict':
          return { ok: false, code: 'idempotency_conflict', message: decision.message }
        case 'command_abandoned':
          return { ok: false, code: 'command_abandoned', message: decision.message }
        case 'in_progress':
          return { ok: false, code: 'unknown', message: decision.message }
        case 'concurrent_conflict_detected':
          return {
            ok: false,
            code: 'concurrent_conflict_detected',
            message: decision.message,
            currentReviewVersion: decision.currentReviewVersion,
            conflictingRowIds: decision.conflictingRowIds,
          }
        case 'review_blocked':
          return { ok: false, code: 'conflict_unresolved', message: decision.message }
        case 'validation_failed':
          return {
            ok: false,
            code: decision.code === 'review_version_mismatch' ? 'review_version_mismatch' : 'validation',
            message: decision.message,
            currentReviewVersion: decision.currentReviewVersion,
          }
        case 'execute_new': {
          sequence += 1
          const review = decision.liveReview
          const salesRecordIdsByRowId: Record<string, string> = {}
          const expenseRecordIdsByRowId: Record<string, string> = {}
          for (const row of review.salesRows) {
            if (row.reviewState === 'ready_to_confirm' || row.reviewState === 'revised_ready') {
              salesRecordIdsByRowId[row.rowId] = `venda-legada-${sequence}-${Object.keys(salesRecordIdsByRowId).length + 1}`
            }
          }
          for (const row of review.expenseRows) {
            if (row.reviewState === 'ready_to_confirm' || row.reviewState === 'revised_ready') {
              expenseRecordIdsByRowId[row.rowId] = `despesa-legada-${sequence}-${Object.keys(expenseRecordIdsByRowId).length + 1}`
            }
          }
          const receipt = await assembleConfirmedBatchResult({
            input,
            review,
            persistedIds: { salesRecordIdsByRowId, expenseRecordIdsByRowId },
            batchId: `lote-${sequence}`,
            executionId: `execucao-${sequence}`,
            confirmedByUserId: actorUserId,
            confirmedAt: '2026-12-11T15:30:00.000Z',
          })
          commands.push({
            companyId: input.companyId,
            commandType: 'confirm_migration_batch',
            idempotencyKey: input.idempotencyKey,
            actorUserId,
            requestHash: decision.requestHash,
            status: 'completed',
            executionId: receipt.executionId,
            receipt,
          })
          for (const row of input.salesRows) {
            if (salesRecordIdsByRowId[row.rowId]) {
              committed.push(summaryFromSalesRow(input.companyId, row, { recordId: salesRecordIdsByRowId[row.rowId] }))
            }
          }
          if (step === 'commit_then_lose') {
            return { ok: false, code: 'network', message: 'A resposta se perdeu depois do commit.' }
          }
          return { ok: true, data: receipt }
        }
      }
    },

    async checkCommandResult(_companyId, _commandType, idempotencyKey) {
      calls.check.push(idempotencyKey)
      const found = commands.find((command) => command.idempotencyKey === idempotencyKey)
      const data: MigrationCommandCheckResult =
        found?.status === 'completed' && found.receipt
          ? { status: 'completed', executionId: found.executionId, receipt: found.receipt }
          : found?.status === 'abandoned'
            ? { status: 'abandoned', executionId: found.executionId, receipt: null }
            : { status: 'not_found', executionId: null, receipt: null }
      return { ok: true, data }
    },

    async abandonCommand(companyId, _commandType, idempotencyKey) {
      calls.abandon.push(idempotencyKey)
      const found = commands.find((command) => command.idempotencyKey === idempotencyKey)
      if (found?.status === 'completed' && found.receipt) {
        const done: MigrationCommandAbandonResult = {
          status: 'completed',
          executionId: found.executionId,
          receipt: found.receipt,
        }
        return { ok: true, data: done }
      }
      sequence += 1
      commands.push({
        companyId,
        commandType: 'confirm_migration_batch',
        idempotencyKey,
        actorUserId,
        requestHash: 'tombstone',
        status: 'abandoned',
        executionId: `execucao-cancelada-${sequence}`,
        receipt: null,
      })
      return { ok: true, data: { status: 'abandoned', executionId: `execucao-cancelada-${sequence}`, receipt: null } }
    },

    async listImportBatches() {
      return { ok: false, code: 'not_found', message: 'Histórico não faz parte destes testes.' }
    },

    async getImportBatchDetail() {
      return { ok: false, code: 'not_found', message: 'Histórico não faz parte destes testes.' }
    },
  }
  return service
}
