/**
 * Estado da confirmação de lote de migração pendente por (usuário, empresa).
 *
 * Vive fora do React para sobreviver à troca de etapa e à desmontagem da tela: uma resposta
 * que chega depois ainda resolve o marcador. O conteúdo enviado fica só em memória; em
 * `sessionStorage` fica apenas o marcador opaco (comando, chave, versão e instante), sem
 * nenhum dado de planilha.
 *
 * Regras de integridade (CA-33):
 * - A chave idempotente é gerada uma vez por tentativa e reaproveitada em todo reenvio.
 * - Sem marcador persistido, nada é enviado: o envio só ocorre depois de confirmar a gravação
 *   do marcador.
 * - Nunca reenvia por conta própria. Depois de F5 só existem verificar e abandonar; o reenvio
 *   do mesmo lote é um gesto manual e exige o conteúdo ainda em memória.
 * - Resultado incerto (`network`/`unknown`) mantém a pendência; recusa determinística libera.
 */
import {
  clearAllPendingMigrationCommandMarkers,
  clearPendingMigrationCommandMarker,
  isUncertainMigrationOutcome,
  loadPendingMigrationCommandMarker,
  savePendingMigrationCommandMarker,
  type ConfirmMigrationBatchInput,
  type ConfirmMigrationBatchResult,
  type MigrationConfirmationErrorCode,
  type MigrationConfirmationService,
  type MigrationServiceResult,
  type PendingMigrationCommandMarker,
} from '../../migration'

const COMMAND_TYPE = 'confirm_migration_batch' as const

/** Conteúdo revisado e confirmado pela pessoa. Existe apenas em memória. */
export interface MigrationConfirmAttempt {
  readonly input: ConfirmMigrationBatchInput
  /** Rótulos de exibição por `rowId`, só para o relatório desta sessão. */
  readonly labels: Readonly<Record<string, string>>
  readonly salesSelectedCount: number
  readonly expenseSelectedCount: number
}

export type PendingMigrationActivity = 'idle' | 'submitting' | 'resending' | 'checking' | 'abandoning'

export interface MigrationResolution {
  readonly id: number
  readonly tone: 'success' | 'info' | 'error'
  readonly message: string
  readonly receipt: ConfirmMigrationBatchResult | null
  /** Rótulos por `rowId` quando o conteúdo ainda estava em memória; vazio após F5. */
  readonly labels: Readonly<Record<string, string>>
  /** `true` quando a recusa exige nova revisão do lote (a revisão atual deixa de valer). */
  readonly invalidatesReview: boolean
  readonly conflictingRowIds: readonly string[]
  readonly code: MigrationConfirmationErrorCode | null
}

export interface PendingMigrationSnapshot {
  readonly marker: PendingMigrationCommandMarker | null
  readonly attempt: MigrationConfirmAttempt | null
  readonly activity: PendingMigrationActivity
  readonly detail: string | null
  /** Muda a cada resultado que mantém a pendência (orienta o foco). */
  readonly attention: number
  readonly resolution: MigrationResolution | null
  /** Muda quando uma confirmação é gravada com sucesso. */
  readonly confirmed: number
}

export interface PendingMigrationHandlers {
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
  readonly onSaved?: (message: string) => void
}

export interface PendingMigrationController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => PendingMigrationSnapshot
  readonly setHandlers: (handlers: PendingMigrationHandlers) => void
  readonly sync: () => void
  readonly reset: () => void
  readonly expireSession: () => void
  readonly dismissResolution: () => void
  readonly submit: (attempt: MigrationConfirmAttempt) => Promise<void>
  readonly resend: () => Promise<void>
  readonly check: () => Promise<void>
  readonly abandon: () => Promise<void>
}

export const LOST_RESPONSE_DETAIL =
  'A resposta do servidor não chegou. O lote pode ou não ter sido gravado. A mesma chave será usada em qualquer nova tentativa.'
const NOT_FOUND_DETAIL =
  'O servidor ainda não tem recibo desta tentativa, mas ela pode estar em trânsito. Isso não prova que o lote falhou.'
const IN_PROGRESS_DETAIL =
  'A tentativa ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
const STORAGE_UNAVAILABLE_MESSAGE =
  'Não foi possível salvar o marcador de segurança na sessão do navegador para recuperação após recarga. Nada foi enviado ao servidor. Libere o armazenamento de sessão e tente novamente.'
const INVALIDATING_CODES: ReadonlySet<MigrationConfirmationErrorCode> = new Set([
  'validation',
  'review_version_mismatch',
  'conflict_unresolved',
  'concurrent_conflict_detected',
  'pending_decision_scope',
])

function describeReceipt(receipt: ConfirmMigrationBatchResult, recovered: boolean): string {
  const sales = receipt.rowOutcomes.filter((row) => row.outcomeStatus === 'confirmed_legacy_sale').length
  const expenses = receipt.expenseOutcomes.filter(
    (row) => row.outcomeStatus === 'confirmed_legacy_expense',
  ).length
  const counts = `${sales} venda(s) e ${expenses} despesa(s) no histórico legado`
  return recovered
    ? `O lote já estava gravado e foi recuperado sem duplicação: ${counts}. Caixa, estoque, vendas operacionais e garantias não foram alterados.`
    : `Lote confirmado: ${counts}. Caixa, estoque, vendas operacionais e garantias não foram alterados.`
}

function createController(
  service: MigrationConfirmationService,
  userId: string,
  companyId: string,
): PendingMigrationController {
  const listeners = new Set<() => void>()
  let handlers: PendingMigrationHandlers = { onSessionExpired: () => undefined }
  let persisted = false
  let sequence = 0
  let snapshot: PendingMigrationSnapshot = {
    marker: null,
    attempt: null,
    activity: 'idle',
    detail: null,
    attention: 0,
    resolution: null,
    confirmed: 0,
  }

  function update(patch: Partial<PendingMigrationSnapshot>) {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listeners) {
      listener()
    }
  }

  function isCurrent(key: string): boolean {
    return snapshot.marker?.idempotencyKey === key
  }

  function sync() {
    if (snapshot.activity !== 'idle') {
      return
    }
    const stored = loadPendingMigrationCommandMarker(userId, companyId, { commandType: COMMAND_TYPE })
    if (stored) {
      persisted = true
      if (!isCurrent(stored.idempotencyKey)) {
        update({ marker: stored, attempt: null, detail: null })
      }
      return
    }
    // Marcador gravado que sumiu foi limpo por fim de sessão ou resolvido em outro fluxo.
    if (snapshot.marker && persisted) {
      persisted = false
      update({ marker: null, attempt: null, detail: null, resolution: null })
    }
  }

  function reset() {
    persisted = false
    update({ marker: null, attempt: null, activity: 'idle', detail: null, resolution: null })
  }

  function expireSession() {
    clearAllPendingMigrationCommandMarkers()
    reset()
    handlers.onPendingMarkerChanged?.()
    handlers.onSessionExpired()
  }

  function resolve(key: string, resolution: Omit<MigrationResolution, 'id' | 'labels'>, wasConfirmed: boolean) {
    const labels = snapshot.attempt?.labels ?? {}
    clearPendingMigrationCommandMarker(userId, companyId, { commandType: COMMAND_TYPE, idempotencyKey: key })
    const remaining = loadPendingMigrationCommandMarker(userId, companyId, { commandType: COMMAND_TYPE })
    persisted = remaining !== null
    sequence += 1
    update({
      marker: remaining,
      attempt: null,
      activity: 'idle',
      detail: null,
      resolution: { ...resolution, id: sequence, labels },
      confirmed: snapshot.confirmed + (wasConfirmed ? 1 : 0),
    })
    if (wasConfirmed) handlers.onSaved?.('Importação registrada.')
    handlers.onPendingMarkerChanged?.()
  }

  function resolveReceipt(key: string, receipt: ConfirmMigrationBatchResult, recovered: boolean) {
    resolve(
      key,
      {
        tone: 'success',
        message: describeReceipt(receipt, recovered),
        receipt,
        invalidatesReview: false,
        conflictingRowIds: [],
        code: null,
      },
      true,
    )
  }

  function keepPending(detail: string) {
    update({ activity: 'idle', detail, attention: snapshot.attention + 1 })
  }

  function reportBlockedBeforeSend(message: string) {
    sequence += 1
    update({
      resolution: {
        id: sequence,
        tone: 'error',
        message,
        receipt: null,
        labels: {},
        invalidatesReview: false,
        conflictingRowIds: [],
        code: null,
      },
    })
  }

  async function guard<T>(call: Promise<MigrationServiceResult<T>>): Promise<MigrationServiceResult<T>> {
    try {
      return await call
    } catch {
      return { ok: false, code: 'unknown', message: LOST_RESPONSE_DETAIL }
    }
  }

  /** Recusas que provam que nada foi gravado com esta chave. */
  function isDefinitiveRejection(code: MigrationConfirmationErrorCode, isResend: boolean): boolean {
    if (isUncertainMigrationOutcome(code) || code === 'idempotency_conflict') {
      return false
    }
    // Perder acesso ou não achar o lote no reenvio não diz nada sobre a primeira tentativa.
    return !(isResend && (code === 'forbidden' || code === 'not_found'))
  }

  async function send(attempt: MigrationConfirmAttempt, isResend: boolean) {
    const key = attempt.input.idempotencyKey
    const res = await guard(service.confirmBatch(attempt.input))
    if (!isCurrent(key)) {
      return
    }
    if (res.ok) {
      resolveReceipt(key, res.data, res.data.replayed)
      return
    }
    if (res.code === 'session_expired') {
      expireSession()
      return
    }
    if (isDefinitiveRejection(res.code, isResend)) {
      resolve(
        key,
        {
          tone: 'error',
          message: `${res.message} Nada foi gravado.`,
          receipt: null,
          invalidatesReview: INVALIDATING_CODES.has(res.code),
          conflictingRowIds: res.conflictingRowIds ?? [],
          code: res.code,
        },
        false,
      )
      return
    }
    keepPending(
      res.code === 'idempotency_conflict'
        ? `${res.message} Verifique no servidor antes de qualquer outra ação: a chave pode já ter gravado o lote.`
        : isUncertainMigrationOutcome(res.code)
          ? LOST_RESPONSE_DETAIL
          : res.message,
    )
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => snapshot,
    setHandlers(next) {
      handlers = next
    },
    sync,
    reset,
    expireSession,
    dismissResolution() {
      if (snapshot.resolution) {
        update({ resolution: null })
      }
    },

    async submit(attempt) {
      sync()
      if (snapshot.marker || snapshot.activity !== 'idle') {
        return
      }
      const marker: PendingMigrationCommandMarker = {
        commandType: COMMAND_TYPE,
        idempotencyKey: attempt.input.idempotencyKey,
        reviewVersion: attempt.input.expectedReviewVersion,
        startedAt: new Date().toISOString(),
      }
      // Nada sai do navegador antes de o marcador opaco estar gravado e relido.
      if (!savePendingMigrationCommandMarker(userId, companyId, marker)) {
        reportBlockedBeforeSend(STORAGE_UNAVAILABLE_MESSAGE)
        return
      }
      persisted = true
      update({ marker, attempt, activity: 'submitting', detail: null, resolution: null })
      handlers.onPendingMarkerChanged?.()
      await send(attempt, false)
    },

    async resend() {
      const { marker, attempt, activity } = snapshot
      if (!marker || !attempt || activity !== 'idle' || !isCurrent(attempt.input.idempotencyKey)) {
        return
      }
      update({ activity: 'resending', detail: null })
      await send(attempt, true)
    },

    async check() {
      const { marker, activity } = snapshot
      if (!marker || activity !== 'idle') {
        return
      }
      const key = marker.idempotencyKey
      update({ activity: 'checking', detail: null })
      const res = await guard(service.checkCommandResult(companyId, COMMAND_TYPE, key))
      if (!isCurrent(key)) {
        return
      }
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainMigrationOutcome(res.code)
            ? 'Não foi possível consultar o servidor. A tentativa continua pendente.'
            : res.message,
        )
        return
      }
      if (res.data.status === 'completed') {
        resolveReceipt(key, res.data.receipt, true)
        return
      }
      if (res.data.status === 'abandoned') {
        resolve(
          key,
          {
            tone: 'info',
            message:
              'A tentativa anterior já estava cancelada no servidor: ela não gravou nada. Uma nova confirmação exige nova conferência do lote.',
            receipt: null,
            invalidatesReview: true,
            conflictingRowIds: [],
            code: 'command_abandoned',
          },
          false,
        )
        return
      }
      keepPending(res.data.status === 'in_progress' ? IN_PROGRESS_DETAIL : NOT_FOUND_DETAIL)
    },

    async abandon() {
      const { marker, activity } = snapshot
      if (!marker || activity !== 'idle') {
        return
      }
      const key = marker.idempotencyKey
      update({ activity: 'abandoning', detail: null })
      const res = await guard(service.abandonCommand(companyId, COMMAND_TYPE, key))
      if (!isCurrent(key)) {
        return
      }
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainMigrationOutcome(res.code)
            ? 'Não foi possível confirmar o cancelamento. A tentativa continua pendente.'
            : res.message,
        )
        return
      }
      if (res.data.status === 'completed') {
        // O lote já tinha sido confirmado: cancelar não desfaz nada e o recibo é o resultado.
        resolveReceipt(key, res.data.receipt, true)
        return
      }
      resolve(
        key,
        {
          tone: 'info',
          message:
            'Tentativa anterior cancelada no servidor: ela não gravou e não poderá mais gravar com esta chave. Uma nova confirmação exige nova conferência do lote.',
          receipt: null,
          invalidatesReview: true,
          conflictingRowIds: [],
          code: 'command_abandoned',
        },
        false,
      )
    },
  }
}

const controllers = new WeakMap<MigrationConfirmationService, Map<string, PendingMigrationController>>()
const activeControllers = new Set<PendingMigrationController>()

export function getPendingMigrationController(
  service: MigrationConfirmationService,
  userId: string,
  companyId: string,
): PendingMigrationController {
  let byScope = controllers.get(service)
  if (!byScope) {
    byScope = new Map()
    controllers.set(service, byScope)
  }
  const scope = `${userId}:${companyId}`
  let controller = byScope.get(scope)
  if (!controller) {
    controller = createController(service, userId, companyId)
    byScope.set(scope, controller)
    activeControllers.add(controller)
  }
  controller.sync()
  return controller
}

export function resetAllPendingMigrationControllers(): void {
  for (const controller of activeControllers) {
    controller.reset()
  }
}
