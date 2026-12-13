import { describeExchangeRestriction } from './exchangeFormat'
/**
 * Estado da confirmação de troca pendente por (serviço, usuário, empresa).
 *
 * Segue o padrão aprovado na FIN-01, NEG-01 e NEG-02. Vive fora do React para sobreviver à troca
 * de seção: uma resposta que chega depois da desmontagem ainda resolve o marcador, e o
 * conteúdo original continua disponível para reenvio enquanto a página não for recarregada.
 * Em Web Storage fica só o marcador opaco de `pendingExchangeCommandStorage`: nenhum valor,
 * contraparte, SKU ou observação.
 *
 * Regras de integridade:
 * - Exige confirmação de persistência do marcador antes de enviar qualquer escrita; se o
 *   armazenamento estiver bloqueado, nada vai ao servidor.
 * - Com um marcador pendente, nenhuma nova confirmação de troca da empresa é enviada.
 * - Limpa somente o marcador do comando e da chave resolvidos.
 * - Reenvio e reconsulta usam sempre a chave de idempotência original.
 */
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import type { MoneyCents } from '../../domain/contracts'
import { EXCHANGE_SCOPE_GUARD_LABELS } from '../../domain/exchanges'
import {
  clearAllPendingExchangeCommandMarkers,
  clearPendingExchangeCommandMarker,
  loadPendingExchangeCommandMarker,
  savePendingExchangeCommandMarker,
  type PendingExchangeCommandMarker,
} from '../../exchanges/pendingExchangeCommandStorage'
import {
  isUncertainExchangeOutcome,
  type ConfirmExchangeInput,
  type ConfirmExchangeResult,
  type ExchangeCommandType,
  type ExchangeErrorCode,
  type ExchangeResult,
  type ExchangesService,
} from '../../exchanges/types'

/** Conteúdo revisado pela pessoa. Existe apenas em memória. */
export interface ExchangeAttempt {
  readonly commandType: 'confirm_exchange'
  readonly payload: ConfirmExchangeInput
  readonly deliveredLabels: readonly string[]
  readonly receivedLabels: readonly string[]
  readonly originCostBasisTotalCents: MoneyCents
  readonly bootReceivedCents: MoneyCents
  readonly carriedCostBasisTotalCents: MoneyCents
}

export type PendingActivity = 'idle' | 'submitting' | 'resending' | 'checking' | 'abandoning'

export interface ExchangeResolution {
  readonly id: number
  readonly tone: 'success' | 'info' | 'error'
  readonly message: string
  readonly commandType: ExchangeCommandType
  readonly exchangeId: string | null
}

export interface PendingExchangeSnapshot {
  readonly marker: PendingExchangeCommandMarker | null
  readonly attempt: ExchangeAttempt | null
  readonly activity: PendingActivity
  /** Explica por que a tentativa segue pendente. */
  readonly detail: string | null
  /** Muda a cada resultado que mantém a pendência (orienta o foco). */
  readonly attention: number
  readonly resolution: ExchangeResolution | null
  /** Muda quando os dados exibidos podem ter ficado desatualizados. */
  readonly revision: number
  /** Muda quando uma gravação é confirmada. */
  readonly confirmed: number
}

export interface PendingExchangeHandlers {
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
  readonly onSaved?: (message: string) => void
}

export interface PendingExchangeController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => PendingExchangeSnapshot
  readonly setHandlers: (handlers: PendingExchangeHandlers) => void
  readonly sync: () => void
  readonly reset: () => void
  readonly expireSession: () => void
  readonly dismissResolution: () => void
  /** Retorna `false` quando nada foi enviado (pendência anterior ou armazenamento indisponível). */
  readonly submit: (attempt: ExchangeAttempt) => boolean
  readonly resend: () => Promise<void>
  readonly check: () => Promise<void>
  readonly abandon: () => Promise<void>
}

const LOST_RESPONSE_DETAIL =
  'A resposta do servidor não chegou. A gravação pode ou não ter acontecido.'
const IN_PROGRESS_DETAIL =
  'A tentativa ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
const NOT_FOUND_DETAIL =
  'O servidor ainda não tem recibo desta tentativa, mas ela pode estar em trânsito. Isso não prova que a operação falhou.'
const STORAGE_UNAVAILABLE_MESSAGE =
  'Não foi possível salvar o marcador de segurança na sessão do navegador para recuperação após recarga. Nada foi enviado ao servidor. Libere o armazenamento de sessão e confirme novamente.'

/** Recusas em que os dados conferidos mudaram ou deixaram de valer: exigem nova conferência. */
const REVIEW_AGAIN_CODES: readonly ExchangeErrorCode[] = [
  'validation',
  'allocation_confirmation_required',
  'allocation_mismatch',
  'item_unavailable',
  'item_reserved',
  'sku_conflict',
  'version_conflict',
  'cost_unknown_pending_decision',
  'boot_exceeds_origin_cost',
  'pending_decision_scope',
  'command_abandoned',
]

function describeRejection(res: {
  readonly code: ExchangeErrorCode
  readonly message: string
  readonly currentVersion?: number
  readonly conflictingSku?: string
  readonly conflictingReservationId?: string
  readonly conflictingItemIds?: readonly string[]
  readonly pendingDecisionId?: string
  readonly scopeGuardReason?: keyof typeof EXCHANGE_SCOPE_GUARD_LABELS
}): string {
  const parts = [describeExchangeRestriction(res.message)]
  if (res.code === 'version_conflict' && res.currentVersion !== undefined) {
    parts.push(`Versão atual da unidade: ${res.currentVersion}.`)
  }
  if (res.code === 'sku_conflict' && res.conflictingSku) {
    parts.push(`SKU em conflito: ${res.conflictingSku}.`)
  }
  if (res.code === 'item_reserved' && res.conflictingReservationId) {
    parts.push('A unidade tem uma reserva ativa: libere ou converta a reserva antes de trocar.')
  }
  if (res.code === 'pending_decision_scope') {
    const guard = res.scopeGuardReason ? EXCHANGE_SCOPE_GUARD_LABELS[res.scopeGuardReason] : null
    if (guard) parts.push(describeExchangeRestriction(guard))
    if (res.pendingDecisionId) parts.push('Esta opção ainda está em definição.')
  }
  if (res.code === 'command_abandoned') {
    parts.push('A tentativa anterior foi cancelada e não grava mais; uma nova conferência gera outra tentativa.')
  }
  parts.push(
    REVIEW_AGAIN_CODES.includes(res.code)
      ? 'Nada foi gravado: confira os dados atualizados e revise a troca novamente.'
      : 'Nada foi gravado.',
  )
  return parts.join(' ')
}

export function describeConfirmed(result: ConfirmExchangeResult, recovered: boolean): string {
  const out = `${result.deliveredItems.length} ${result.deliveredItems.length === 1 ? 'unidade entregue' : 'unidades entregues'}`
  const inn = `${result.receivedItems.length} ${result.receivedItems.length === 1 ? 'recebida' : 'recebidas'}`
  const opening = recovered
    ? 'A troca já estava gravada e foi recuperada sem duplicação'
    : 'Troca confirmada'
  const cash =
    result.cashInflowCents > 0 && result.boot.effectiveDate
      ? ` Entrou no caixa uma única vez: ${formatBrlCents(result.cashInflowCents)} em ${formatIsoDatePtBr(result.boot.effectiveDate)}.`
      : ' Nada entrou no caixa.'
  return `${opening}: ${out} e ${inn} em ${formatIsoDatePtBr(result.exchangeDate)}.${cash} Custo carregado: ${formatBrlCents(result.carriedCostBasisTotalCents)}. Sem receita nem lucro na troca: o lucro é reconhecido no mês de cada revenda.`
}

function createController(
  service: ExchangesService,
  userId: string,
  companyId: string,
): PendingExchangeController {
  const listeners = new Set<() => void>()
  let handlers: PendingExchangeHandlers = { onSessionExpired: () => undefined }
  let persisted = false
  let sequence = 0
  let snapshot: PendingExchangeSnapshot = {
    marker: null,
    attempt: null,
    activity: 'idle',
    detail: null,
    attention: 0,
    resolution: null,
    revision: 0,
    confirmed: 0,
  }

  function update(patch: Partial<PendingExchangeSnapshot>) {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listeners) {
      listener()
    }
  }

  function isCurrent(commandType: ExchangeCommandType, key: string): boolean {
    return snapshot.marker?.commandType === commandType && snapshot.marker.idempotencyKey === key
  }

  function sync() {
    if (snapshot.activity !== 'idle') {
      return
    }
    const stored = loadPendingExchangeCommandMarker(userId, companyId)
    if (stored) {
      persisted = true
      if (!isCurrent(stored.commandType, stored.idempotencyKey)) {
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
    clearAllPendingExchangeCommandMarkers()
    reset()
    handlers.onPendingMarkerChanged?.()
    handlers.onSessionExpired()
  }

  function resolve(
    commandType: ExchangeCommandType,
    key: string,
    resolution: Omit<ExchangeResolution, 'id' | 'commandType'>,
    wasRecorded: boolean,
  ) {
    clearPendingExchangeCommandMarker(userId, companyId, { commandType, idempotencyKey: key })
    const remaining = loadPendingExchangeCommandMarker(userId, companyId)
    persisted = remaining !== null
    sequence += 1
    update({
      marker: remaining,
      attempt: null,
      activity: 'idle',
      detail: null,
      resolution: { ...resolution, commandType, id: sequence },
      revision: snapshot.revision + 1,
      confirmed: snapshot.confirmed + (wasRecorded ? 1 : 0),
    })
    if (wasRecorded) handlers.onSaved?.(commandType === 'confirm_exchange' ? 'Troca registrada.' : 'Venda da peça recebida registrada.')
    handlers.onPendingMarkerChanged?.()
  }

  function resolveCompleted(
    commandType: ExchangeCommandType,
    key: string,
    result: ConfirmExchangeResult,
    recovered: boolean,
  ) {
    resolve(
      commandType,
      key,
      {
        tone: 'success',
        exchangeId: result.exchangeId,
        message: describeConfirmed(result, recovered),
      },
      true,
    )
  }

  function keepPending(detail: string) {
    update({ activity: 'idle', detail, attention: snapshot.attention + 1 })
  }

  async function guard<T>(call: () => Promise<ExchangeResult<T>>): Promise<ExchangeResult<T>> {
    try {
      return await call()
    } catch {
      return { ok: false, code: 'unknown', message: LOST_RESPONSE_DETAIL }
    }
  }

  /** Recusas que provam que nada foi gravado com esta chave. */
  function isDefinitiveRejection(code: ExchangeErrorCode, isResend: boolean): boolean {
    if (isUncertainExchangeOutcome(code) || code === 'idempotency_conflict') {
      return false
    }
    // Perder acesso antes do reenvio não diz nada sobre a primeira tentativa.
    return !(isResend && code === 'forbidden')
  }

  async function send(attempt: ExchangeAttempt, isResend: boolean) {
    const { commandType } = attempt
    const key = attempt.payload.idempotencyKey
    const res = await guard(() => service.confirmExchange(attempt.payload))
    if (!isCurrent(commandType, key)) {
      return
    }
    if (res.ok) {
      resolveCompleted(commandType, key, res.data, res.data.replayed)
      return
    }
    if (res.code === 'session_expired') {
      expireSession()
      return
    }
    if (isDefinitiveRejection(res.code, isResend)) {
      resolve(
        commandType,
        key,
        { tone: 'error', exchangeId: null, message: describeRejection(res) },
        false,
      )
      return
    }
    keepPending(isUncertainExchangeOutcome(res.code) ? LOST_RESPONSE_DETAIL : res.message)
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

    submit(attempt) {
      sync()
      if (snapshot.marker || snapshot.activity !== 'idle') {
        return false
      }
      const marker: PendingExchangeCommandMarker = {
        commandType: attempt.commandType,
        idempotencyKey: attempt.payload.idempotencyKey,
        exchangeId: null,
        deliveredItemId: attempt.payload.deliveredItems[0]?.itemId ?? null,
        startedAt: new Date().toISOString(),
      }
      if (!savePendingExchangeCommandMarker(userId, companyId, marker)) {
        sequence += 1
        update({
          resolution: {
            id: sequence,
            tone: 'error',
            commandType: attempt.commandType,
            exchangeId: null,
            message: STORAGE_UNAVAILABLE_MESSAGE,
          },
        })
        return false
      }
      persisted = true
      update({ marker, attempt, activity: 'submitting', detail: null, resolution: null })
      handlers.onPendingMarkerChanged?.()
      void send(attempt, false)
      return true
    },

    async resend() {
      const { marker, attempt, activity } = snapshot
      if (!marker || !attempt || activity !== 'idle') {
        return
      }
      if (!isCurrent(attempt.commandType, attempt.payload.idempotencyKey)) {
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
      const { commandType, idempotencyKey: key } = marker
      update({ activity: 'checking', detail: null })
      const res = await guard(() => service.checkCommandResult(companyId, commandType, key))
      if (!isCurrent(commandType, key)) {
        return
      }
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainExchangeOutcome(res.code)
            ? 'Não foi possível consultar o servidor. A tentativa continua pendente.'
            : res.message,
        )
        return
      }
      if (res.data.status === 'completed') {
        resolveCompleted(commandType, key, res.data.result, true)
        return
      }
      if (res.data.status === 'abandoned') {
        resolve(
          commandType,
          key,
          {
            tone: 'info',
            exchangeId: marker.exchangeId ?? null,
            message:
              'A tentativa anterior já estava cancelada no servidor: ela não gravou nada. Novas confirmações estão liberadas.',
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
      const { commandType, idempotencyKey: key } = marker
      update({ activity: 'abandoning', detail: null })
      const res = await guard(() => service.abandonCommand(companyId, commandType, key))
      if (!isCurrent(commandType, key)) {
        return
      }
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainExchangeOutcome(res.code)
            ? 'Não foi possível confirmar o cancelamento. A tentativa continua pendente.'
            : res.message,
        )
        return
      }
      if (res.data.outcome === 'completed') {
        resolveCompleted(commandType, key, res.data.result, true)
        return
      }
      resolve(
        commandType,
        key,
        {
          tone: 'info',
          exchangeId: marker.exchangeId ?? null,
          message:
            'Tentativa anterior cancelada no servidor: ela não gravou e não poderá mais gravar. Novas confirmações estão liberadas.',
        },
        false,
      )
    },
  }
}

const controllers = new WeakMap<ExchangesService, Map<string, PendingExchangeController>>()
const activeControllers = new Set<PendingExchangeController>()

export function getPendingExchangeController(
  service: ExchangesService,
  userId: string,
  companyId: string,
): PendingExchangeController {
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

/** Para o App chamar no fim da sessão, junto da limpeza dos marcadores. */
export function resetAllPendingExchangeControllers(): void {
  for (const controller of activeControllers) {
    controller.reset()
  }
}
