/**
 * Estado da única confirmação financeira pendente por (usuário, empresa).
 *
 * Vive fora do React para sobreviver à troca de seção: uma resposta que chega depois da
 * desmontagem ainda resolve o marcador, e o conteúdo original continua disponível para
 * reenvio enquanto a página não for recarregada. Em Web Storage fica só o marcador opaco.
 */
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import type { MoneyCents } from '../../domain/contracts'
import {
  clearAllPendingFinanceCommandMarkers,
  clearPendingFinanceCommandMarker,
  loadPendingFinanceCommandMarker,
  savePendingFinanceCommandMarker,
  type PendingFinanceCommandMarker,
} from '../../finance/pendingFinanceCommandStorage'
import {
  isUncertainFinanceOutcome,
  type CreateObligationResult,
  type FinanceErrorCode,
  type FinanceResult,
  type FinanceService,
  type RecordSettlementInput,
  type RecordSettlementResult,
} from '../../finance/types'

/** Conteúdo revisado pela pessoa. Existe apenas em memória. */
export interface SettlementAttempt {
  readonly payload: RecordSettlementInput
  readonly balanceBeforeCents: MoneyCents
  readonly balanceAfterCents: MoneyCents
}

export type PendingActivity = 'idle' | 'submitting' | 'resending' | 'checking' | 'abandoning'

export interface FinanceResolution {
  readonly id: number
  readonly tone: 'success' | 'info' | 'error'
  readonly message: string
  readonly obligationId: string | null
}

export interface PendingFinanceSnapshot {
  readonly marker: PendingFinanceCommandMarker | null
  readonly attempt: SettlementAttempt | null
  readonly activity: PendingActivity
  /** Explica por que a tentativa segue pendente. */
  readonly detail: string | null
  /** Muda a cada resultado que mantém a pendência (orienta o foco). */
  readonly attention: number
  readonly resolution: FinanceResolution | null
  /** Muda quando os dados exibidos podem ter ficado desatualizados. */
  readonly revision: number
  /** Muda quando uma gravação é confirmada. */
  readonly confirmed: number
}

export interface PendingFinanceHandlers {
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}

export interface PendingFinanceController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => PendingFinanceSnapshot
  readonly setHandlers: (handlers: PendingFinanceHandlers) => void
  readonly sync: () => void
  readonly expireSession: () => void
  readonly dismissResolution: () => void
  readonly submit: (attempt: SettlementAttempt) => Promise<void>
  readonly resend: () => Promise<void>
  readonly check: () => Promise<void>
  readonly abandon: () => Promise<void>
}

const NOT_FOUND_DETAIL =
  'O servidor ainda não tem recibo desta tentativa, mas ela pode estar em trânsito. Isso não prova que o pagamento falhou.'
const IN_PROGRESS_DETAIL =
  'A tentativa ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
const LOST_RESPONSE_DETAIL =
  'A resposta do servidor não chegou. A gravação pode ou não ter acontecido.'

function createController(
  service: FinanceService,
  userId: string,
  companyId: string,
): PendingFinanceController {
  const listeners = new Set<() => void>()
  let handlers: PendingFinanceHandlers = { onSessionExpired: () => undefined }
  let persisted = false
  let sequence = 0
  let snapshot: PendingFinanceSnapshot = {
    marker: null,
    attempt: null,
    activity: 'idle',
    detail: null,
    attention: 0,
    resolution: null,
    revision: 0,
    confirmed: 0,
  }

  function update(patch: Partial<PendingFinanceSnapshot>) {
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
    const stored = loadPendingFinanceCommandMarker(userId, companyId)
    if (stored) {
      persisted = true
      if (!isCurrent(stored.idempotencyKey)) {
        update({ marker: stored, attempt: null, detail: null })
      }
      return
    }
    // Marcador gravado que sumiu foi limpo por fim de sessão ou resolvido em outro fluxo.
    if (snapshot.marker && persisted) {
      update({ marker: null, attempt: null, detail: null, resolution: null })
    }
  }

  function expireSession() {
    clearAllPendingFinanceCommandMarkers()
    update({ marker: null, attempt: null, activity: 'idle', detail: null, resolution: null })
    handlers.onPendingMarkerChanged?.()
    handlers.onSessionExpired()
  }

  function resolve(
    key: string,
    resolution: Omit<FinanceResolution, 'id'>,
    wasRecorded: boolean,
  ) {
    if (loadPendingFinanceCommandMarker(userId, companyId)?.idempotencyKey === key) {
      clearPendingFinanceCommandMarker(userId, companyId)
    }
    sequence += 1
    update({
      marker: null,
      attempt: null,
      activity: 'idle',
      detail: null,
      resolution: { ...resolution, id: sequence },
      revision: snapshot.revision + 1,
      confirmed: snapshot.confirmed + (wasRecorded ? 1 : 0),
    })
    handlers.onPendingMarkerChanged?.()
  }

  function keepPending(detail: string) {
    update({ activity: 'idle', detail, attention: snapshot.attention + 1 })
  }

  function resolveSettlement(key: string, result: RecordSettlementResult, recovered: boolean) {
    const amount = formatBrlCents(result.amountCents)
    const date = formatIsoDatePtBr(result.settlementDate)
    const balance = formatBrlCents(result.remainingAmountCents)
    resolve(
      key,
      {
        tone: 'success',
        obligationId: result.obligationId,
        message: recovered
          ? `Pagamento de ${amount} em ${date} já estava gravado no caixa e foi recuperado sem duplicação. Saldo após esse pagamento: ${balance}.`
          : `Pagamento de ${amount} confirmado com saída no caixa em ${date}. Saldo em aberto: ${balance}.`,
      },
      true,
    )
  }

  function resolveObligation(key: string, result: CreateObligationResult) {
    resolve(
      key,
      {
        tone: 'success',
        obligationId: result.obligationId,
        message: `A obrigação de ${formatBrlCents(result.originalAmountCents)} já estava registrada e foi recuperada sem duplicação.`,
      },
      true,
    )
  }

  async function guard<T>(call: Promise<FinanceResult<T>>): Promise<FinanceResult<T>> {
    try {
      return await call
    } catch {
      return { ok: false, code: 'unknown', message: LOST_RESPONSE_DETAIL }
    }
  }

  /** Recusas que provam que nada foi gravado com esta chave. */
  function isDefinitiveRejection(code: FinanceErrorCode, isResend: boolean): boolean {
    if (isUncertainFinanceOutcome(code) || code === 'idempotency_conflict') {
      return false
    }
    // Perder acesso antes do reenvio não diz nada sobre a primeira tentativa.
    return !(isResend && code === 'forbidden')
  }

  async function send(attempt: SettlementAttempt, isResend: boolean) {
    const key = attempt.payload.idempotencyKey
    const res = await guard(service.recordSettlement(attempt.payload))
    if (!isCurrent(key)) {
      return
    }
    if (res.ok) {
      resolveSettlement(key, res.data, res.data.replayed)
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
          obligationId: attempt.payload.obligationId,
          message:
            res.code === 'version_conflict'
              ? `${res.message} Nada foi gravado: confira o saldo atualizado e revise novamente.`
              : res.message,
        },
        false,
      )
      return
    }
    keepPending(isUncertainFinanceOutcome(res.code) ? LOST_RESPONSE_DETAIL : res.message)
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
      const marker: PendingFinanceCommandMarker = {
        commandType: 'record_financial_settlement',
        idempotencyKey: attempt.payload.idempotencyKey,
        obligationId: attempt.payload.obligationId,
        startedAt: new Date().toISOString(),
      }
      savePendingFinanceCommandMarker(userId, companyId, marker)
      persisted =
        loadPendingFinanceCommandMarker(userId, companyId)?.idempotencyKey ===
        marker.idempotencyKey
      update({ marker, attempt, activity: 'submitting', detail: null, resolution: null })
      handlers.onPendingMarkerChanged?.()
      await send(attempt, false)
    },

    async resend() {
      const { attempt, activity } = snapshot
      if (!attempt || activity !== 'idle' || !isCurrent(attempt.payload.idempotencyKey)) {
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
      const res = await guard(service.checkCommandResult(companyId, marker.commandType, key))
      if (!isCurrent(key)) {
        return
      }
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainFinanceOutcome(res.code)
            ? 'Não foi possível consultar o servidor. A tentativa continua pendente.'
            : res.message,
        )
        return
      }
      if (res.data.status === 'completed') {
        if (res.data.commandType === 'record_financial_settlement') {
          resolveSettlement(key, res.data.result, true)
        } else {
          resolveObligation(key, res.data.result)
        }
        return
      }
      if (res.data.status === 'abandoned') {
        resolve(
          key,
          {
            tone: 'info',
            obligationId: marker.obligationId ?? null,
            message:
              'A tentativa anterior já estava cancelada no servidor: ela não gravou nada. Novos pagamentos estão liberados.',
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
      const res = await guard(service.abandonCommand(companyId, marker.commandType, key))
      if (!isCurrent(key)) {
        return
      }
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainFinanceOutcome(res.code)
            ? 'Não foi possível confirmar o cancelamento. A tentativa continua pendente.'
            : res.message,
        )
        return
      }
      if (res.data.outcome === 'completed') {
        if (res.data.commandType === 'record_financial_settlement') {
          resolveSettlement(key, res.data.result, true)
        } else {
          resolveObligation(key, res.data.result)
        }
        return
      }
      resolve(
        key,
        {
          tone: 'info',
          obligationId: marker.obligationId ?? null,
          message:
            'Tentativa anterior cancelada no servidor: ela não gravou e não poderá mais gravar. Novos pagamentos estão liberados.',
        },
        false,
      )
    },
  }
}

const controllers = new WeakMap<FinanceService, Map<string, PendingFinanceController>>()

export function getPendingFinanceController(
  service: FinanceService,
  userId: string,
  companyId: string,
): PendingFinanceController {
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
  }
  controller.sync()
  return controller
}
