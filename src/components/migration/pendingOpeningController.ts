/**
 * Estado da confirmação da abertura (MIG-03) pendente por (usuário, empresa).
 *
 * Vive fora do React para sobreviver à troca de etapa e à desmontagem da tela: uma resposta
 * que chega depois ainda resolve o marcador. O conteúdo enviado fica só em memória; em
 * `sessionStorage` fica apenas o marcador opaco (comando, chave, versão e instante), sem
 * nenhum item de estoque, saldo, valor ou texto da conferência.
 *
 * Regras de integridade:
 * - A chave idempotente é gerada uma vez por tentativa e reaproveitada em todo reenvio.
 * - Sem marcador persistido e relido, nada é enviado ao servidor.
 * - Nunca reenvia por conta própria. Depois de F5 só existem verificar e cancelar; o reenvio
 *   da mesma abertura é um gesto manual e exige o conteúdo ainda em memória.
 * - Resultado incerto (`network`/`unknown`), `opening_busy` e `idempotency_conflict` mantêm
 *   a pendência; recusa determinística libera.
 */
import {
  clearAllPendingOpeningCommandMarkers,
  clearPendingOpeningCommandMarker,
  isUncertainOpeningOutcome,
  loadPendingOpeningCommandMarker,
  savePendingOpeningCommandMarker,
  type ConfirmOpeningInput,
  type ConfirmOpeningResult,
  type MigrationOpeningService,
  type OpeningErrorCode,
  type OpeningFieldValidationError,
  type OpeningServiceResult,
  type PendingOpeningCommandMarker,
} from '../../migration'

const COMMAND_TYPE = 'confirm_opening' as const

/** Conteúdo revisado e confirmado pela pessoa. Existe apenas em memória. */
export interface OpeningConfirmAttempt {
  readonly input: ConfirmOpeningInput
  readonly referenceDate: string
  readonly unitsToCreateCount: number
  readonly linkedUnitsCount: number
  readonly keptInReviewCount: number
}

export type PendingOpeningActivity = 'idle' | 'submitting' | 'resending' | 'checking' | 'abandoning'

export interface OpeningResolution {
  readonly id: number
  readonly tone: 'success' | 'info' | 'error'
  readonly message: string
  readonly receipt: ConfirmOpeningResult | null
  readonly invalidatesReview: boolean
  readonly reloadOpeningState: boolean
  readonly fieldErrors: readonly OpeningFieldValidationError[]
  readonly batchErrors: readonly OpeningFieldValidationError[]
  readonly code: OpeningErrorCode | null
}

export interface PendingOpeningSnapshot {
  readonly marker: PendingOpeningCommandMarker | null
  readonly attempt: OpeningConfirmAttempt | null
  readonly activity: PendingOpeningActivity
  readonly detail: string | null
  /** Muda a cada resultado que mantém a pendência (orienta o foco). */
  readonly attention: number
  readonly resolution: OpeningResolution | null
  /** Muda quando uma confirmação é gravada ou recuperada com sucesso. */
  readonly confirmed: number
}

export interface PendingOpeningHandlers {
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
  readonly onSaved?: (message: string) => void
  readonly onOpeningStateChanged?: () => void
}

export interface PendingOpeningController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => PendingOpeningSnapshot
  readonly setHandlers: (handlers: PendingOpeningHandlers) => void
  readonly sync: () => void
  readonly reset: () => void
  readonly expireSession: () => void
  readonly dismissResolution: () => void
  readonly submit: (attempt: OpeningConfirmAttempt) => Promise<void>
  readonly resend: () => Promise<void>
  readonly check: () => Promise<void>
  readonly abandon: () => Promise<void>
}

export const OPENING_LOST_RESPONSE_DETAIL =
  'A resposta do servidor não chegou. A abertura pode ou não ter sido gravada. A mesma chave será usada em qualquer nova tentativa.'
const NOT_FOUND_DETAIL =
  'O servidor ainda não tem recibo desta tentativa, mas ela pode estar em trânsito. Isso não prova que a abertura falhou.'
const IN_PROGRESS_DETAIL =
  'A confirmação da abertura ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
const STORAGE_UNAVAILABLE_MESSAGE =
  'Não foi possível salvar o marcador de segurança na sessão do navegador para recuperação após recarga. Nada foi enviado ao servidor. Libere o armazenamento de sessão e tente novamente.'
const INVALIDATING_CODES: ReadonlySet<OpeningErrorCode> = new Set([
  'validation',
  'review_version_mismatch',
  'concurrent_conflict_detected',
  'pending_decision_scope',
  'opening_already_confirmed',
  'command_abandoned',
])

function describeOpeningReceipt(receipt: ConfirmOpeningResult, recovered: boolean): string {
  const counts = `${receipt.counters.createdUnits} unidade(s) criada(s), ${receipt.counters.linkedUnits} vinculada(s) e ${receipt.counters.balances} saldo(s) independente(s) na data de referência ${receipt.referenceDate}`
  return recovered
    ? `A abertura já estava gravada e o recibo foi recuperado sem duplicação: ${counts}. Caixa, obrigações financeiras, vendas, reservas e histórico não foram alterados.`
    : `Abertura confirmada: ${counts}. Caixa, obrigações financeiras, vendas, reservas e histórico não foram alterados.`
}

function createController(
  service: MigrationOpeningService,
  userId: string,
  companyId: string,
): PendingOpeningController {
  const listeners = new Set<() => void>()
  let handlers: PendingOpeningHandlers = { onSessionExpired: () => undefined }
  let persisted = false
  let sequence = 0
  let snapshot: PendingOpeningSnapshot = {
    marker: null,
    attempt: null,
    activity: 'idle',
    detail: null,
    attention: 0,
    resolution: null,
    confirmed: 0,
  }

  function update(patch: Partial<PendingOpeningSnapshot>) {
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
    const stored = loadPendingOpeningCommandMarker(userId, companyId, { commandType: COMMAND_TYPE })
    if (stored) {
      persisted = true
      if (!isCurrent(stored.idempotencyKey)) {
        update({ marker: stored, attempt: null, detail: null })
      }
      return
    }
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
    clearAllPendingOpeningCommandMarkers()
    reset()
    handlers.onPendingMarkerChanged?.()
    handlers.onSessionExpired()
  }

  function resolve(key: string, resolution: Omit<OpeningResolution, 'id'>, wasConfirmed: boolean) {
    clearPendingOpeningCommandMarker(userId, companyId, { commandType: COMMAND_TYPE, idempotencyKey: key })
    const remaining = loadPendingOpeningCommandMarker(userId, companyId, { commandType: COMMAND_TYPE })
    persisted = remaining !== null
    sequence += 1
    update({
      marker: remaining,
      attempt: null,
      activity: 'idle',
      detail: null,
      resolution: { ...resolution, id: sequence },
      confirmed: snapshot.confirmed + (wasConfirmed ? 1 : 0),
    })
    if (wasConfirmed) handlers.onSaved?.('Abertura registrada.')
    handlers.onPendingMarkerChanged?.()
    if (wasConfirmed || resolution.reloadOpeningState) {
      handlers.onOpeningStateChanged?.()
    }
  }

  function resolveReceipt(key: string, receipt: ConfirmOpeningResult, recovered: boolean) {
    resolve(
      key,
      {
        tone: 'success',
        message: describeOpeningReceipt(receipt, recovered),
        receipt,
        invalidatesReview: false,
        reloadOpeningState: true,
        fieldErrors: [],
        batchErrors: [],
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
        invalidatesReview: false,
        reloadOpeningState: false,
        fieldErrors: [],
        batchErrors: [],
        code: null,
      },
    })
  }

  async function guard<T>(call: Promise<OpeningServiceResult<T>>): Promise<OpeningServiceResult<T>> {
    try {
      return await call
    } catch {
      return { ok: false, code: 'unknown', message: OPENING_LOST_RESPONSE_DETAIL }
    }
  }

  /** Recusas que provam que nada foi gravado com esta chave. */
  function isDefinitiveRejection(code: OpeningErrorCode, isResend: boolean): boolean {
    if (isUncertainOpeningOutcome(code) || code === 'idempotency_conflict' || code === 'opening_busy') {
      return false
    }
    return !(isResend && (code === 'forbidden' || code === 'not_found'))
  }

  async function send(attempt: OpeningConfirmAttempt, isResend: boolean) {
    const key = attempt.input.idempotencyKey
    const res = await guard(service.confirmOpening(attempt.input))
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
          reloadOpeningState: res.code === 'opening_already_confirmed',
          fieldErrors: res.fieldErrors ?? [],
          batchErrors: res.batchErrors ?? [],
          code: res.code,
        },
        false,
      )
      return
    }
    keepPending(
      res.code === 'idempotency_conflict'
        ? `${res.message} Verifique no servidor antes de qualquer outra ação: a chave pode já ter gravado a abertura.`
        : res.code === 'opening_busy'
          ? `${res.message} Nada foi gravado nesta tentativa: você pode reenviar com a mesma chave ou cancelar.`
          : isUncertainOpeningOutcome(res.code)
            ? OPENING_LOST_RESPONSE_DETAIL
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
      const marker: PendingOpeningCommandMarker = {
        commandType: COMMAND_TYPE,
        idempotencyKey: attempt.input.idempotencyKey,
        reviewVersion: attempt.input.expectedReviewVersion,
        startedAt: new Date().toISOString(),
      }
      // Nada sai do navegador antes de o marcador opaco estar gravado e relido.
      if (!savePendingOpeningCommandMarker(userId, companyId, marker)) {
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
      const res = await guard(service.checkOpeningCommandResult(companyId, COMMAND_TYPE, key))
      if (!isCurrent(key)) {
        return
      }
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainOpeningOutcome(res.code)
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
              'A tentativa anterior da abertura já estava cancelada no servidor: ela não gravou nada. Uma nova confirmação exige nova conferência.',
            receipt: null,
            invalidatesReview: true,
            reloadOpeningState: false,
            fieldErrors: [],
            batchErrors: [],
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
      const res = await guard(service.abandonOpeningCommand(companyId, COMMAND_TYPE, key))
      if (!isCurrent(key)) {
        return
      }
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainOpeningOutcome(res.code)
            ? 'Não foi possível confirmar o cancelamento. A tentativa continua pendente.'
            : res.message,
        )
        return
      }
      if (res.data.status === 'completed') {
        // A abertura já tinha sido confirmada: cancelar não desfaz nada e o recibo é o resultado.
        resolveReceipt(key, res.data.receipt, true)
        return
      }
      resolve(
        key,
        {
          tone: 'info',
          message:
            'Tentativa anterior da abertura cancelada no servidor: ela não gravou e não poderá mais gravar com esta chave. Uma nova confirmação exige nova conferência.',
          receipt: null,
          invalidatesReview: true,
          reloadOpeningState: false,
          fieldErrors: [],
          batchErrors: [],
          code: 'command_abandoned',
        },
        false,
      )
    },
  }
}

const controllers = new WeakMap<MigrationOpeningService, Map<string, PendingOpeningController>>()
const activeControllers = new Set<PendingOpeningController>()

export function getPendingOpeningController(
  service: MigrationOpeningService,
  userId: string,
  companyId: string,
): PendingOpeningController {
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

export function resetAllPendingOpeningControllers(): void {
  for (const controller of activeControllers) {
    controller.reset()
  }
}
