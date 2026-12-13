/**
 * Estado do descarte gerencial (NEG-04 / D-14) por (serviço, usuário, empresa). Segue o padrão do
 * controlador de comandos pós-venda: vive fora do React, mantém o conteúdo revisado só em memória
 * para reenviar com a MESMA chave e guarda em Web Storage apenas o marcador opaco.
 *
 * - O envio só acontece depois que o marcador foi gravado e conferido.
 * - Com uma tentativa pendente, nenhum outro descarte da empresa é enviado.
 * - Verificação e cancelamento usam `checkDisposal` e `abandonDisposal` do serviço de Estoque.
 */
import {
  isUncertainInventoryOutcome,
  type DisposalReconciliation,
  type InventoryErrorCode,
  type InventoryResult,
  type InventoryService,
  type RecordDisposalInput,
  type RecordDisposalResult,
} from '../../inventory/types'
import { describeDisposalOutcome } from './inventoryAdjustmentAdapter'
import type { OperationView } from './adjustmentTypes'
import {
  clearPendingDisposalMarker,
  clearPendingDisposalMarkersForUser,
  loadPendingDisposalMarker,
  savePendingDisposalMarker,
  type PendingDisposalMarker,
} from './pendingDisposalStorage'

/** Operações de descarte que o controlador exige do serviço de Estoque. */
export type DisposalOperations = Required<Pick<InventoryService, 'recordDisposal' | 'checkDisposal' | 'abandonDisposal'>>

export function hasDisposalOperations(service: InventoryService | null | undefined): service is InventoryService & DisposalOperations {
  return (
    service !== null &&
    service !== undefined &&
    typeof service.recordDisposal === 'function' &&
    typeof service.checkDisposal === 'function' &&
    typeof service.abandonDisposal === 'function'
  )
}

export type DisposalActivity = 'idle' | 'submitting' | 'resending' | 'checking' | 'abandoning'

export interface DisposalResolution {
  readonly id: number
  readonly tone: 'success' | 'info' | 'error'
  readonly message: string
  readonly itemId: string
  readonly code: InventoryErrorCode | null
}

export interface DisposalSnapshot {
  readonly marker: PendingDisposalMarker | null
  /** Conteúdo revisado; ausente depois de recarregar a página (só resta o marcador). */
  readonly attempt: RecordDisposalInput | null
  readonly activity: DisposalActivity
  readonly detail: string | null
  readonly attention: number
  readonly resolution: DisposalResolution | null
  readonly revision: number
  readonly confirmed: number
}

export interface DisposalControllerHandlers {
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}

export interface DisposalCommandController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => DisposalSnapshot
  readonly setHandlers: (handlers: DisposalControllerHandlers) => void
  readonly sync: () => void
  readonly reset: () => void
  readonly expireSession: () => void
  readonly dismissResolution: () => void
  /** Retorna `false` quando nada foi enviado (pendência anterior ou armazenamento indisponível). */
  readonly submit: (input: RecordDisposalInput) => boolean
  readonly resend: () => Promise<void>
  readonly check: () => Promise<void>
  readonly abandon: () => Promise<void>
}

const LOST_RESPONSE_DETAIL = 'A resposta do servidor não chegou. O descarte pode ou não ter sido gravado.'
const IN_PROGRESS_DETAIL = 'A tentativa ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
const NOT_FOUND_DETAIL =
  'O servidor ainda não tem recibo desta tentativa, mas ela pode estar em trânsito. Isso não prova que o descarte falhou.'
const STORAGE_UNAVAILABLE_MESSAGE =
  'Não foi possível salvar o marcador de segurança na sessão do navegador para recuperação após recarga. Nada foi enviado ao servidor. Libere o armazenamento de sessão e confirme novamente.'

/** Recusas em que os dados conferidos mudaram no servidor. */
const STALE_CODES: readonly InventoryErrorCode[] = ['version_conflict', 'status_locked', 'not_found']

function createController(service: DisposalOperations, userId: string, companyId: string): DisposalCommandController {
  const listeners = new Set<() => void>()
  let handlers: DisposalControllerHandlers = { onSessionExpired: () => undefined }
  let persisted = false
  let sequence = 0
  let snapshot: DisposalSnapshot = {
    marker: loadPendingDisposalMarker(userId, companyId),
    attempt: null,
    activity: 'idle',
    detail: null,
    attention: 0,
    resolution: null,
    revision: 0,
    confirmed: 0,
  }
  persisted = snapshot.marker !== null

  const isCurrent = (key: string) => snapshot.marker?.idempotencyKey === key

  function update(patch: Partial<DisposalSnapshot>) {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listeners) listener()
  }

  function sync() {
    if (snapshot.activity !== 'idle') return
    const stored = loadPendingDisposalMarker(userId, companyId)
    if (stored) {
      persisted = true
      if (!isCurrent(stored.idempotencyKey)) update({ marker: stored, attempt: null, detail: null })
      return
    }
    // Marcador que sumiu foi limpo por fim de sessão ou resolvido em outro fluxo.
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
    clearPendingDisposalMarkersForUser(userId)
    reset()
    handlers.onPendingMarkerChanged?.()
    handlers.onSessionExpired()
  }

  function resolve(key: string, itemId: string, resolution: Omit<DisposalResolution, 'id' | 'itemId'>, wasRecorded: boolean) {
    clearPendingDisposalMarker(userId, companyId, key)
    const remaining = loadPendingDisposalMarker(userId, companyId)
    persisted = remaining !== null
    sequence += 1
    update({
      marker: remaining,
      attempt: null,
      activity: 'idle',
      detail: null,
      resolution: { ...resolution, itemId, id: sequence },
      revision: snapshot.revision + 1,
      confirmed: snapshot.confirmed + (wasRecorded ? 1 : 0),
    })
    handlers.onPendingMarkerChanged?.()
  }

  function resolveCompleted(key: string, result: RecordDisposalResult, recovered: boolean) {
    resolve(key, result.itemId, { tone: 'success', code: null, message: describeDisposalOutcome(result, recovered) }, true)
  }

  function keepPending(detail: string) {
    update({ activity: 'idle', detail, attention: snapshot.attention + 1 })
  }

  async function guard<T>(call: () => Promise<InventoryResult<T>>): Promise<InventoryResult<T>> {
    try {
      return await call()
    } catch {
      return { ok: false, code: 'unknown', message: LOST_RESPONSE_DETAIL }
    }
  }

  /** Recusas que provam que nada foi gravado com esta chave. */
  function isDefinitiveRejection(code: InventoryErrorCode, isResend: boolean): boolean {
    if (isUncertainInventoryOutcome(code) || code === 'idempotency_conflict') return false
    // Perder acesso antes do reenvio não diz nada sobre a primeira tentativa.
    return !(isResend && code === 'forbidden')
  }

  async function send(input: RecordDisposalInput, isResend: boolean) {
    const key = input.idempotencyKey
    const res = await guard(() => service.recordDisposal(input))
    if (!isCurrent(key)) return
    if (res.ok) {
      resolveCompleted(key, res.data, res.data.replayed)
      return
    }
    if (res.code === 'session_expired') {
      expireSession()
      return
    }
    if (isDefinitiveRejection(res.code, isResend)) {
      resolve(
        key,
        input.itemId,
        {
          tone: 'error',
          code: res.code,
          message: STALE_CODES.includes(res.code)
            ? `${res.message} Nada foi gravado: confira os dados atualizados e revise novamente.`
            : res.message,
        },
        false,
      )
      return
    }
    keepPending(isUncertainInventoryOutcome(res.code) ? LOST_RESPONSE_DETAIL : res.message)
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
      if (snapshot.resolution) update({ resolution: null })
    },

    submit(input) {
      sync()
      if (snapshot.marker || snapshot.activity !== 'idle') return false
      const marker: PendingDisposalMarker = {
        commandType: 'record_inventory_disposal',
        idempotencyKey: input.idempotencyKey,
        itemId: input.itemId,
        startedAt: new Date().toISOString(),
      }
      if (!savePendingDisposalMarker(userId, companyId, marker)) {
        sequence += 1
        update({
          resolution: { id: sequence, tone: 'error', itemId: input.itemId, code: null, message: STORAGE_UNAVAILABLE_MESSAGE },
        })
        return false
      }
      persisted = true
      update({ marker, attempt: input, activity: 'submitting', detail: null, resolution: null })
      handlers.onPendingMarkerChanged?.()
      void send(input, false)
      return true
    },

    async resend() {
      const { marker, attempt, activity } = snapshot
      if (!marker || !attempt || activity !== 'idle' || !isCurrent(attempt.idempotencyKey)) return
      update({ activity: 'resending', detail: null })
      await send(attempt, true)
    },

    async check() {
      const { marker, activity } = snapshot
      if (!marker || activity !== 'idle') return
      const key = marker.idempotencyKey
      update({ activity: 'checking', detail: null })
      const res: InventoryResult<DisposalReconciliation> = await guard(() => service.checkDisposal(companyId, key))
      if (!isCurrent(key)) return
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainInventoryOutcome(res.code) ? 'Não foi possível consultar o servidor. A tentativa continua pendente.' : res.message,
        )
        return
      }
      if (res.data.status === 'completed') {
        resolveCompleted(key, res.data.result, true)
        return
      }
      if (res.data.status === 'abandoned') {
        resolve(
          key,
          marker.itemId,
          {
            tone: 'info',
            code: null,
            message: 'A tentativa anterior já estava cancelada no servidor: ela não gravou nada. Novos descartes estão liberados.',
          },
          false,
        )
        return
      }
      keepPending(res.data.status === 'in_progress' ? IN_PROGRESS_DETAIL : NOT_FOUND_DETAIL)
    },

    async abandon() {
      const { marker, activity } = snapshot
      if (!marker || activity !== 'idle') return
      const key = marker.idempotencyKey
      update({ activity: 'abandoning', detail: null })
      const res = await guard(() => service.abandonDisposal(companyId, key))
      if (!isCurrent(key)) return
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainInventoryOutcome(res.code)
            ? 'Não foi possível confirmar o cancelamento. A tentativa continua pendente.'
            : res.message,
        )
        return
      }
      if (res.data.outcome === 'completed') {
        resolveCompleted(key, res.data.result, true)
        return
      }
      resolve(
        key,
        marker.itemId,
        {
          tone: 'info',
          code: null,
          message: 'Tentativa anterior cancelada no servidor: ela não gravou e não poderá mais gravar. Novos descartes estão liberados.',
        },
        false,
      )
    },
  }
}

const controllers = new WeakMap<DisposalOperations, Map<string, DisposalCommandController>>()
const activeControllers = new Set<DisposalCommandController>()

export function getDisposalCommandController(service: DisposalOperations, userId: string, companyId: string): DisposalCommandController {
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

export function resetAllDisposalCommandControllers(): void {
  for (const controller of activeControllers) controller.reset()
}

/** Traduz o estado do controlador para o que o painel de descarte exibe. */
export function toDisposalOperationView(snapshot: DisposalSnapshot, itemId: string): OperationView {
  const { marker, activity, resolution } = snapshot
  if (marker?.itemId === itemId) {
    if (activity === 'submitting') return { status: 'saving' }
    return { status: 'uncertain', detail: snapshot.detail ?? undefined }
  }
  if (resolution && resolution.itemId === itemId) {
    if (resolution.tone === 'error') {
      return resolution.code === 'version_conflict'
        ? { status: 'version_conflict', message: resolution.message }
        : { status: 'failed', message: resolution.message }
    }
    return { status: 'done', message: resolution.message }
  }
  return { status: 'idle' }
}
