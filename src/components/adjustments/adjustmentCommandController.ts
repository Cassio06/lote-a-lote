/**
 * Estado dos comandos pós-venda da NEG-04 (ajuste e retorno físico, reembolso e recuperação de
 * encargo) por (serviço, usuário, empresa). Mesmo padrão aprovado em `pendingSaleController`:
 * vive fora do React, mantém o conteúdo revisado só em memória para reenviar com a MESMA chave
 * e guarda em Web Storage apenas o marcador opaco de `pendingSaleAdjustmentCommandStorage`.
 *
 * - Exige a confirmação de persistência do marcador antes de enviar qualquer escrita.
 * - Com um marcador pendente, nenhum novo comando pós-venda da empresa é enviado.
 * - Limpa somente o marcador do comando e da chave resolvidos.
 */
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import { SALE_ADJUSTMENT_KIND_LABELS, SALE_CHARGE_KIND_LABELS, SALE_REFUND_SOURCE_KIND_LABELS } from '../../domain/sales'
import {
  clearPendingSaleAdjustmentCommandMarker,
  clearPendingSaleAdjustmentCommandMarkersForUser,
  loadPendingSaleAdjustmentCommandMarkers,
  savePendingSaleAdjustmentCommandMarker,
  type PendingSaleAdjustmentCommandMarker,
} from '../../sales/pendingSaleAdjustmentCommandStorage'
import {
  isUncertainSaleOutcome,
  type ReconciledSaleAdjustmentCommand,
  type RecordSaleAdjustmentInput,
  type RecordSaleChargeRecoveryInput,
  type RecordSaleRefundInput,
  type SaleAdjustmentCommandType,
  type SaleErrorCode,
  type SaleResult,
  type SalesAdjustmentOperations,
  type SalesService,
} from '../../sales/types'
import type { OperationView } from './adjustmentTypes'

/** Conteúdo revisado pela pessoa. Existe apenas em memória. */
export type AdjustmentAttempt =
  | { readonly commandType: 'record_sale_adjustment'; readonly payload: RecordSaleAdjustmentInput }
  | { readonly commandType: 'record_sale_refund'; readonly payload: RecordSaleRefundInput }
  | { readonly commandType: 'record_sale_charge_recovery'; readonly payload: RecordSaleChargeRecoveryInput }

export type AdjustmentActivity = 'idle' | 'submitting' | 'resending' | 'checking' | 'abandoning'

export interface AdjustmentResolution {
  readonly id: number
  readonly tone: 'success' | 'info' | 'error'
  readonly message: string
  readonly commandType: SaleAdjustmentCommandType
  readonly saleId: string
  /** Código da recusa definitiva, para distinguir conflito de versão de outras falhas. */
  readonly code: SaleErrorCode | null
}

export interface AdjustmentSnapshot {
  readonly marker: PendingSaleAdjustmentCommandMarker | null
  readonly attempt: AdjustmentAttempt | null
  readonly activity: AdjustmentActivity
  /** Explica por que a tentativa segue pendente. */
  readonly detail: string | null
  /** Muda a cada resultado que mantém a pendência (orienta o foco). */
  readonly attention: number
  readonly resolution: AdjustmentResolution | null
  /** Muda quando os dados exibidos podem ter ficado desatualizados. */
  readonly revision: number
  /** Muda quando uma gravação é confirmada. */
  readonly confirmed: number
}

export interface AdjustmentControllerHandlers {
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}

export interface AdjustmentCommandController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => AdjustmentSnapshot
  readonly setHandlers: (handlers: AdjustmentControllerHandlers) => void
  readonly sync: () => void
  readonly reset: () => void
  readonly expireSession: () => void
  readonly dismissResolution: () => void
  /** Retorna `false` quando nada foi enviado (pendência anterior ou armazenamento indisponível). */
  readonly submit: (attempt: AdjustmentAttempt) => boolean
  readonly resend: () => Promise<void>
  readonly check: () => Promise<void>
  readonly abandon: () => Promise<void>
}

type CompletedCommand = Extract<ReconciledSaleAdjustmentCommand, { status: 'completed' }>
type WithoutStatus<T> = T extends unknown ? Omit<T, 'status'> : never
type CommandOutcome = WithoutStatus<CompletedCommand>

const LOST_RESPONSE_DETAIL = 'A resposta do servidor não chegou. A gravação pode ou não ter acontecido.'
const IN_PROGRESS_DETAIL = 'A tentativa ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
const NOT_FOUND_DETAIL =
  'O servidor ainda não tem recibo desta tentativa, mas ela pode estar em trânsito. Isso não prova que a operação falhou.'
const STORAGE_UNAVAILABLE_MESSAGE =
  'Não foi possível salvar o marcador de segurança na sessão do navegador para recuperação após recarga. Nada foi enviado ao servidor. Libere o armazenamento de sessão e confirme novamente.'

/** Recusas em que os dados conferidos mudaram no servidor. */
const STALE_CODES: readonly SaleErrorCode[] = [
  'version_conflict',
  'line_already_returned',
  'refund_exceeds_source_cap',
  'charge_recovery_exceeds_settled',
  'overpayment',
  'item_unavailable',
]

export function describeAdjustmentOutcome(outcome: CommandOutcome, recovered: boolean): string {
  switch (outcome.commandType) {
    case 'record_sale_adjustment': {
      const r = outcome.result
      const opening = recovered
        ? `${SALE_ADJUSTMENT_KIND_LABELS[r.adjustmentKind]} já estava gravado e foi recuperado sem duplicação`
        : `${SALE_ADJUSTMENT_KIND_LABELS[r.adjustmentKind]} confirmado`
      const returned =
        r.returnedItemCount > 0
          ? ` ${r.returnedItemCount} ${r.returnedItemCount === 1 ? 'unidade voltou' : 'unidades voltaram'} ao estoque em avaliação.`
          : ''
      return `${opening} em ${formatIsoDatePtBr(r.effectiveDate)}: contra-receita de ${formatBrlCents(r.revenueAdjustmentCents)}, saldo cancelado de ${formatBrlCents(r.cancelledReceivableCents)} sem movimento de caixa.${returned} Saldo a receber: ${formatBrlCents(r.receivableRemainingCents)}.`
    }
    case 'record_sale_refund': {
      const r = outcome.result
      const opening = recovered
        ? `Reembolso de ${formatBrlCents(r.amountCents)} já estava gravado no caixa e foi recuperado sem duplicação`
        : `Reembolso de ${formatBrlCents(r.amountCents)} confirmado com saída no caixa`
      return `${opening} em ${formatIsoDatePtBr(r.effectiveDate)} (${SALE_REFUND_SOURCE_KIND_LABELS[r.sourceKind]}). Ainda reembolsável na venda: ${formatBrlCents(r.saleRefundableRemainingCents)}.`
    }
    case 'record_sale_charge_recovery': {
      const r = outcome.result
      const opening = recovered
        ? `Recuperação de ${formatBrlCents(r.amountCents)} (${SALE_CHARGE_KIND_LABELS[r.chargeKind]}) já estava gravada e foi recuperada sem duplicação`
        : `Recuperação de ${formatBrlCents(r.amountCents)} (${SALE_CHARGE_KIND_LABELS[r.chargeKind]}) confirmada com entrada no caixa`
      return `${opening} em ${formatIsoDatePtBr(r.effectiveDate)}. Ainda recuperável neste encargo: ${formatBrlCents(r.chargeRecoverableRemainingCents)}.`
    }
  }
}

function createController(
  service: SalesAdjustmentOperations,
  userId: string,
  companyId: string,
): AdjustmentCommandController {
  const listeners = new Set<() => void>()
  let handlers: AdjustmentControllerHandlers = { onSessionExpired: () => undefined }
  let persisted = false
  let sequence = 0
  let snapshot: AdjustmentSnapshot = {
    marker: null,
    attempt: null,
    activity: 'idle',
    detail: null,
    attention: 0,
    resolution: null,
    revision: 0,
    confirmed: 0,
  }

  const currentMarker = () => loadPendingSaleAdjustmentCommandMarkers(userId, companyId)[0] ?? null

  function update(patch: Partial<AdjustmentSnapshot>) {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listeners) listener()
  }

  function isCurrent(commandType: SaleAdjustmentCommandType, key: string): boolean {
    return snapshot.marker?.commandType === commandType && snapshot.marker.idempotencyKey === key
  }

  function sync() {
    if (snapshot.activity !== 'idle') return
    const stored = currentMarker()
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
    clearPendingSaleAdjustmentCommandMarkersForUser(userId)
    reset()
    handlers.onPendingMarkerChanged?.()
    handlers.onSessionExpired()
  }

  function resolve(
    commandType: SaleAdjustmentCommandType,
    key: string,
    resolution: Omit<AdjustmentResolution, 'id' | 'commandType'>,
    wasRecorded: boolean,
  ) {
    clearPendingSaleAdjustmentCommandMarker(userId, companyId, { commandType, idempotencyKey: key })
    const remaining = currentMarker()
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

  function resolveCompleted(commandType: SaleAdjustmentCommandType, key: string, outcome: CommandOutcome, recovered: boolean) {
    resolve(
      commandType,
      key,
      { tone: 'success', saleId: outcome.result.saleId, message: describeAdjustmentOutcome(outcome, recovered), code: null },
      true,
    )
  }

  function keepPending(detail: string) {
    update({ activity: 'idle', detail, attention: snapshot.attention + 1 })
  }

  async function guard<T>(call: () => Promise<SaleResult<T>>): Promise<SaleResult<T>> {
    try {
      return await call()
    } catch {
      return { ok: false, code: 'unknown', message: LOST_RESPONSE_DETAIL }
    }
  }

  /** Recusas que provam que nada foi gravado com esta chave. */
  function isDefinitiveRejection(code: SaleErrorCode, isResend: boolean): boolean {
    if (isUncertainSaleOutcome(code) || code === 'idempotency_conflict') return false
    // Perder acesso antes do reenvio não diz nada sobre a primeira tentativa.
    return !(isResend && code === 'forbidden')
  }

  async function call(attempt: AdjustmentAttempt): Promise<SaleResult<CommandOutcome>> {
    switch (attempt.commandType) {
      case 'record_sale_adjustment': {
        const res = await service.recordAdjustment(attempt.payload)
        return res.ok ? { ok: true, data: { commandType: attempt.commandType, result: res.data } } : res
      }
      case 'record_sale_refund': {
        const res = await service.recordRefund(attempt.payload)
        return res.ok ? { ok: true, data: { commandType: attempt.commandType, result: res.data } } : res
      }
      case 'record_sale_charge_recovery': {
        const res = await service.recordChargeRecovery(attempt.payload)
        return res.ok ? { ok: true, data: { commandType: attempt.commandType, result: res.data } } : res
      }
    }
  }

  async function send(attempt: AdjustmentAttempt, isResend: boolean) {
    const { commandType } = attempt
    const key = attempt.payload.idempotencyKey
    const res = await guard(() => call(attempt))
    if (!isCurrent(commandType, key)) return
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
          saleId: attempt.payload.saleId,
          code: res.code,
          message: STALE_CODES.includes(res.code)
            ? `${res.message} Nada foi gravado: confira os dados atualizados e revise novamente.`
            : res.message,
        },
        false,
      )
      return
    }
    keepPending(isUncertainSaleOutcome(res.code) ? LOST_RESPONSE_DETAIL : res.message)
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

    submit(attempt) {
      sync()
      if (snapshot.marker || snapshot.activity !== 'idle') return false
      const marker: PendingSaleAdjustmentCommandMarker = {
        commandType: attempt.commandType,
        idempotencyKey: attempt.payload.idempotencyKey,
        saleId: attempt.payload.saleId,
        startedAt: new Date().toISOString(),
      }
      if (!savePendingSaleAdjustmentCommandMarker(userId, companyId, marker)) {
        sequence += 1
        update({
          resolution: {
            id: sequence,
            tone: 'error',
            commandType: attempt.commandType,
            saleId: attempt.payload.saleId,
            code: null,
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
      if (!marker || !attempt || activity !== 'idle') return
      if (!isCurrent(attempt.commandType, attempt.payload.idempotencyKey)) return
      update({ activity: 'resending', detail: null })
      await send(attempt, true)
    },

    async check() {
      const { marker, activity } = snapshot
      if (!marker || activity !== 'idle') return
      const { commandType, idempotencyKey: key } = marker
      update({ activity: 'checking', detail: null })
      const res = await guard(() => service.checkAdjustmentCommandResult(companyId, commandType, key))
      if (!isCurrent(commandType, key)) return
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainSaleOutcome(res.code) ? 'Não foi possível consultar o servidor. A tentativa continua pendente.' : res.message,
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
            saleId: marker.saleId,
            code: null,
            message: 'A tentativa anterior já estava cancelada no servidor: ela não gravou nada. Novas operações estão liberadas.',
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
      const { commandType, idempotencyKey: key } = marker
      update({ activity: 'abandoning', detail: null })
      const res = await guard(() => service.abandonAdjustmentCommand(companyId, commandType, key))
      if (!isCurrent(commandType, key)) return
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainSaleOutcome(res.code)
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
          saleId: marker.saleId,
          code: null,
          message: 'Tentativa anterior cancelada no servidor: ela não gravou e não poderá mais gravar. Novas operações estão liberadas.',
        },
        false,
      )
    },
  }
}

/** `true` quando o serviço de Vendas do ambiente oferece todas as operações pós-venda. */
export function hasAdjustmentOperations(service: SalesService | null | undefined): service is SalesService & SalesAdjustmentOperations {
  return (
    service !== null &&
    service !== undefined &&
    typeof service.recordAdjustment === 'function' &&
    typeof service.recordRefund === 'function' &&
    typeof service.recordChargeRecovery === 'function' &&
    typeof service.checkAdjustmentCommandResult === 'function' &&
    typeof service.abandonAdjustmentCommand === 'function'
  )
}

const controllers = new WeakMap<SalesAdjustmentOperations, Map<string, AdjustmentCommandController>>()
const activeControllers = new Set<AdjustmentCommandController>()

export function getAdjustmentCommandController(
  service: SalesAdjustmentOperations,
  userId: string,
  companyId: string,
): AdjustmentCommandController {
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
export function resetAllAdjustmentCommandControllers(): void {
  for (const controller of activeControllers) controller.reset()
}

/**
 * Traduz o estado do controlador para o que os painéis exibem de um comando.
 * `commandType` restringe a leitura ao painel que está na tela.
 */
export function toOperationView(snapshot: AdjustmentSnapshot, commandType: SaleAdjustmentCommandType): OperationView {
  const { marker, activity, resolution } = snapshot
  if (marker?.commandType === commandType) {
    if (activity === 'submitting') return { status: 'saving' }
    return { status: 'uncertain', detail: snapshot.detail ?? undefined }
  }
  if (resolution && resolution.commandType === commandType) {
    if (resolution.tone === 'error') {
      return resolution.code === 'version_conflict'
        ? { status: 'version_conflict', message: resolution.message }
        : { status: 'failed', message: resolution.message }
    }
    return { status: 'done', message: resolution.message }
  }
  return { status: 'idle' }
}
