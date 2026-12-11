/**
 * Estado da confirmação de reserva pendente por (serviço, usuário, empresa).
 *
 * Segue o padrão aprovado na FIN-01. Vive fora do React para sobreviver à troca de seção:
 * uma resposta que chega depois da desmontagem ainda resolve o marcador, e o conteúdo
 * original continua disponível para reenvio enquanto a página não for recarregada.
 * Em Web Storage fica só o marcador opaco de `pendingReservationCommandStorage`.
 *
 * Regras de integridade:
 * - Exige confirmação de persistência do marcador antes de enviar qualquer escrita.
 * - Com um marcador pendente, nenhuma nova operação de reserva da empresa é enviada.
 * - Limpa somente o marcador do comando e chave resolvidos.
 */
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import {
  clearAllPendingReservationCommandMarkers,
  clearPendingReservationCommandMarker,
  loadPendingReservationCommandMarker,
  savePendingReservationCommandMarker,
  type PendingReservationCommandMarker,
} from '../../reservations/pendingReservationCommandStorage'
import {
  isUncertainReservationOutcome,
  type CloseReservationInput,
  type CreateReservationInput,
  type RecordReservationPaymentInput,
  type RecordReservationRefundInput,
  type ReconciledReservationCommand,
  type ReservationCommandType,
  type ReservationErrorCode,
  type ReservationResult,
  type ReservationsService,
} from '../../reservations/types'

/** Conteúdo revisado pela pessoa. Existe apenas em memória. */
export type ReservationAttempt =
  | {
      readonly commandType: 'create_reservation'
      readonly payload: CreateReservationInput
      readonly unitLabels: readonly string[]
    }
  | {
      readonly commandType: 'record_reservation_payment'
      readonly payload: RecordReservationPaymentInput
    }
  | {
      readonly commandType: 'record_reservation_refund'
      readonly payload: RecordReservationRefundInput
    }
  | {
      readonly commandType: 'close_reservation'
      readonly payload: CloseReservationInput
    }

export type PendingActivity = 'idle' | 'submitting' | 'resending' | 'checking' | 'abandoning'

export interface ReservationResolution {
  readonly id: number
  readonly tone: 'success' | 'info' | 'error'
  readonly message: string
  readonly commandType: ReservationCommandType
  readonly reservationId: string | null
}

export interface PendingReservationSnapshot {
  readonly marker: PendingReservationCommandMarker | null
  readonly attempt: ReservationAttempt | null
  readonly activity: PendingActivity
  /** Explica por que a tentativa segue pendente. */
  readonly detail: string | null
  /** Muda a cada resultado que mantém a pendência (orienta o foco). */
  readonly attention: number
  readonly resolution: ReservationResolution | null
  /** Muda quando os dados exibidos podem ter ficado desatualizados. */
  readonly revision: number
  /** Muda quando uma gravação é confirmada. */
  readonly confirmed: number
}

export interface PendingReservationHandlers {
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}

export interface PendingReservationController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => PendingReservationSnapshot
  readonly setHandlers: (handlers: PendingReservationHandlers) => void
  readonly sync: () => void
  readonly reset: () => void
  readonly expireSession: () => void
  readonly dismissResolution: () => void
  /** Retorna `false` quando nada foi enviado (pendência anterior ou armazenamento indisponível). */
  readonly submit: (attempt: ReservationAttempt) => boolean
  readonly resend: () => Promise<void>
  readonly check: () => Promise<void>
  readonly abandon: () => Promise<void>
}

type CompletedCommand = Extract<ReconciledReservationCommand, { status: 'completed' }>
// Distributivo: preserva a união discriminada por `commandType`.
type WithoutStatus<T> = T extends unknown ? Omit<T, 'status'> : never
type CommandOutcome = WithoutStatus<CompletedCommand>

const LOST_RESPONSE_DETAIL =
  'A resposta do servidor não chegou. A gravação pode ou não ter acontecido.'
const IN_PROGRESS_DETAIL =
  'A tentativa ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
const NOT_FOUND_DETAIL =
  'O servidor ainda não tem recibo desta tentativa, mas ela pode estar em trânsito. Isso não prova que a operação falhou.'
const STORAGE_UNAVAILABLE_MESSAGE =
  'Não foi possível salvar o marcador de segurança na sessão do navegador para recuperação após recarga. Nada foi enviado ao servidor. Libere o armazenamento de sessão e confirme novamente.'

function units(count: number): string {
  return `${count} ${count === 1 ? 'unidade' : 'unidades'}`
}

function describeOutcome(outcome: CommandOutcome, recovered: boolean): string {
  switch (outcome.commandType) {
    case 'create_reservation': {
      const result = outcome.result
      const agreed = formatBrlCents(result.agreedAmountCents)
      const cash =
        result.initialPaymentCents && result.initialPaymentDate
          ? `Entrada no caixa de ${formatBrlCents(result.initialPaymentCents)} em ${formatIsoDatePtBr(result.initialPaymentDate)}.`
          : 'Nenhuma entrada no caixa.'
      const opening = recovered
        ? 'A reserva já estava gravada e foi recuperada sem duplicação'
        : 'Reserva confirmada'
      return `${opening}: ${units(result.itemCount)}, valor combinado ${agreed}, válida até ${formatIsoDatePtBr(result.expiresOn)}. ${cash}`
    }
    case 'record_reservation_payment': {
      const result = outcome.result
      const amount = formatBrlCents(result.amountCents)
      const date = formatIsoDatePtBr(result.effectiveDate)
      const balance = formatBrlCents(result.remainingAgreedCents)
      return recovered
        ? `Recebimento de ${amount} em ${date} já estava gravado no caixa e foi recuperado sem duplicação. Saldo da reserva após esse recebimento: ${balance}.`
        : `Recebimento de ${amount} confirmado com entrada no caixa em ${date}. Saldo da reserva: ${balance}.`
    }
    case 'record_reservation_refund': {
      const result = outcome.result
      const amount = formatBrlCents(result.amountCents)
      const date = formatIsoDatePtBr(result.effectiveDate)
      const remaining = formatBrlCents(result.paymentRefundableRemainingCents)
      return recovered
        ? `Devolução de ${amount} em ${date} já estava gravada no caixa e foi recuperada sem duplicação.`
        : `Devolução de ${amount} confirmada com saída no caixa em ${date}. Ainda devolvível deste recebimento: ${remaining}.`
    }
    case 'close_reservation': {
      const result = outcome.result
      const opening = result.action === 'cancel' ? 'Reserva cancelada' : 'Reserva vencida encerrada'
      const retained =
        result.retainedAmountCents > 0
          ? ` Valor retido: ${formatBrlCents(result.retainedAmountCents)}, sem novo movimento de caixa.`
          : ''
      const suffix = recovered ? ' (recuperado sem duplicação)' : ''
      return `${opening}${suffix}: ${units(result.releasedItemCount)} sem vínculo de reserva.${retained}`
    }
  }
}

function createController(
  service: ReservationsService,
  userId: string,
  companyId: string,
): PendingReservationController {
  const listeners = new Set<() => void>()
  let handlers: PendingReservationHandlers = { onSessionExpired: () => undefined }
  let persisted = false
  let sequence = 0
  let snapshot: PendingReservationSnapshot = {
    marker: null,
    attempt: null,
    activity: 'idle',
    detail: null,
    attention: 0,
    resolution: null,
    revision: 0,
    confirmed: 0,
  }

  function update(patch: Partial<PendingReservationSnapshot>) {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listeners) {
      listener()
    }
  }

  function isCurrent(commandType: ReservationCommandType, key: string): boolean {
    return (
      snapshot.marker?.commandType === commandType && snapshot.marker.idempotencyKey === key
    )
  }

  function sync() {
    if (snapshot.activity !== 'idle') {
      return
    }
    const stored = loadPendingReservationCommandMarker(userId, companyId)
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
    clearAllPendingReservationCommandMarkers()
    reset()
    handlers.onPendingMarkerChanged?.()
    handlers.onSessionExpired()
  }

  function resolve(
    commandType: ReservationCommandType,
    key: string,
    resolution: Omit<ReservationResolution, 'id' | 'commandType'>,
    wasRecorded: boolean,
  ) {
    clearPendingReservationCommandMarker(userId, companyId, {
      commandType,
      idempotencyKey: key,
    })
    const remaining = loadPendingReservationCommandMarker(userId, companyId)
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
    handlers.onPendingMarkerChanged?.()
  }

  function resolveCompleted(
    commandType: ReservationCommandType,
    key: string,
    outcome: CommandOutcome,
    recovered: boolean,
  ) {
    // Limpa pelo tipo gravado no marcador, que é o que bloqueia novas operações.
    resolve(
      commandType,
      key,
      {
        tone: 'success',
        reservationId: outcome.result.reservationId,
        message: describeOutcome(outcome, recovered),
      },
      true,
    )
  }

  function keepPending(detail: string) {
    update({ activity: 'idle', detail, attention: snapshot.attention + 1 })
  }

  async function guard<T>(call: () => Promise<ReservationResult<T>>): Promise<ReservationResult<T>> {
    try {
      return await call()
    } catch {
      return { ok: false, code: 'unknown', message: LOST_RESPONSE_DETAIL }
    }
  }

  /** Recusas que provam que nada foi gravado com esta chave. */
  function isDefinitiveRejection(code: ReservationErrorCode, isResend: boolean): boolean {
    if (isUncertainReservationOutcome(code) || code === 'idempotency_conflict') {
      return false
    }
    // Perder acesso antes do reenvio não diz nada sobre a primeira tentativa.
    return !(isResend && code === 'forbidden')
  }

  async function call(attempt: ReservationAttempt): Promise<ReservationResult<CommandOutcome>> {
    switch (attempt.commandType) {
      case 'create_reservation': {
        const res = await service.createReservation(attempt.payload)
        return res.ok
          ? { ok: true, data: { commandType: attempt.commandType, result: res.data } }
          : res
      }
      case 'record_reservation_payment': {
        const res = await service.recordPayment(attempt.payload)
        return res.ok
          ? { ok: true, data: { commandType: attempt.commandType, result: res.data } }
          : res
      }
      case 'record_reservation_refund': {
        const res = await service.recordRefund(attempt.payload)
        return res.ok
          ? { ok: true, data: { commandType: attempt.commandType, result: res.data } }
          : res
      }
      case 'close_reservation': {
        const res = await service.closeReservation(attempt.payload)
        return res.ok
          ? { ok: true, data: { commandType: attempt.commandType, result: res.data } }
          : res
      }
    }
  }

  async function send(attempt: ReservationAttempt, isResend: boolean) {
    const { commandType } = attempt
    const key = attempt.payload.idempotencyKey
    const res = await guard(() => call(attempt))
    if (!isCurrent(commandType, key)) {
      return
    }
    if (res.ok) {
      resolveCompleted(commandType, key, res.data, res.data.result.replayed)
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
        {
          tone: 'error',
          reservationId:
            attempt.commandType === 'create_reservation' ? null : attempt.payload.reservationId,
          message:
            res.code === 'version_conflict' || res.code === 'item_unavailable'
              ? `${res.message} Nada foi gravado: confira os dados atualizados e revise novamente.`
              : res.message,
        },
        false,
      )
      return
    }
    keepPending(isUncertainReservationOutcome(res.code) ? LOST_RESPONSE_DETAIL : res.message)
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
      const reservationId =
        attempt.commandType === 'create_reservation' ? null : attempt.payload.reservationId
      const marker: PendingReservationCommandMarker = {
        commandType: attempt.commandType,
        idempotencyKey: attempt.payload.idempotencyKey,
        reservationId,
        startedAt: new Date().toISOString(),
      }
      if (!savePendingReservationCommandMarker(userId, companyId, marker)) {
        sequence += 1
        update({
          resolution: {
            id: sequence,
            tone: 'error',
            commandType: attempt.commandType,
            reservationId,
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
          isUncertainReservationOutcome(res.code)
            ? 'Não foi possível consultar o servidor. A tentativa continua pendente.'
            : res.message,
        )
        return
      }
      if (res.data.status === 'completed') {
        resolveCompleted(commandType, key, res.data, true)
        return
      }
      if (res.data.status === 'abandoned') {
        resolve(
          commandType,
          key,
          {
            tone: 'info',
            reservationId: marker.reservationId ?? null,
            message:
              'A tentativa anterior já estava cancelada no servidor: ela não gravou nada. Novas operações estão liberadas.',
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
          isUncertainReservationOutcome(res.code)
            ? 'Não foi possível confirmar o cancelamento. A tentativa continua pendente.'
            : res.message,
        )
        return
      }
      if (res.data.outcome === 'completed') {
        resolveCompleted(commandType, key, res.data, true)
        return
      }
      resolve(
        commandType,
        key,
        {
          tone: 'info',
          reservationId: marker.reservationId ?? null,
          message:
            'Tentativa anterior cancelada no servidor: ela não gravou e não poderá mais gravar. Novas operações estão liberadas.',
        },
        false,
      )
    },
  }
}

const controllers = new WeakMap<ReservationsService, Map<string, PendingReservationController>>()
const activeControllers = new Set<PendingReservationController>()

export function getPendingReservationController(
  service: ReservationsService,
  userId: string,
  companyId: string,
): PendingReservationController {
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
export function resetAllPendingReservationControllers(): void {
  for (const controller of activeControllers) {
    controller.reset()
  }
}
