/**
 * Estado da confirmação de venda pendente por (serviço, usuário, empresa).
 *
 * Segue o padrão aprovado na FIN-01 e na NEG-01. Vive fora do React para sobreviver à troca
 * de seção: uma resposta que chega depois da desmontagem ainda resolve o marcador, e o
 * conteúdo original continua disponível para reenvio enquanto a página não for recarregada.
 * Em Web Storage fica só o marcador opaco de `pendingSaleCommandStorage`.
 *
 * Regras de integridade:
 * - Exige confirmação de persistência do marcador antes de enviar qualquer escrita.
 * - Com um marcador pendente, nenhuma nova operação de venda da empresa é enviada.
 * - Limpa somente o marcador do comando e chave resolvidos.
 */
import type { WarrantyInput } from '../../sales/warranties'
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import type { MoneyCents } from '../../domain/contracts'
import { SALE_CHARGE_KIND_LABELS } from '../../domain/sales'
import {
  clearAllPendingSaleCommandMarkers,
  clearPendingSaleCommandMarker,
  loadPendingSaleCommandMarker,
  savePendingSaleCommandMarker,
  type PendingSaleCommandMarker,
} from '../../sales/pendingSaleCommandStorage'
import {
  isUncertainSaleOutcome,
  type ConfirmSaleInput,
  type CorrectSaleInvoiceInput,
  type ReconciledSaleCommand,
  type RecordSaleChargeSettlementInput,
  type RecordSaleReceiptInput,
  type SaleCommandType,
  type SaleErrorCode,
  type SaleResult,
  type SalesService,
} from '../../sales/types'

/** Conteúdo revisado pela pessoa. Existe apenas em memória. */
export type SaleAttempt =
  | { readonly commandType: 'correct_sale_invoice'; readonly payload: CorrectSaleInvoiceInput }
  | { readonly commandType: 'record_sale_warranty'; readonly payload: WarrantyInput }
  | {
      readonly commandType: 'confirm_sale'
      readonly payload: ConfirmSaleInput
      readonly unitLabels: readonly string[]
      readonly chargedAmountCents: MoneyCents
    }
  | { readonly commandType: 'record_sale_receipt'; readonly payload: RecordSaleReceiptInput }
  | {
      readonly commandType: 'record_sale_charge_settlement'
      readonly payload: RecordSaleChargeSettlementInput
    }

export type PendingActivity = 'idle' | 'submitting' | 'resending' | 'checking' | 'abandoning'

export interface SaleResolution {
  readonly id: number
  readonly tone: 'success' | 'info' | 'error'
  readonly message: string
  readonly commandType: SaleCommandType
  readonly saleId: string | null
}

export interface PendingSaleSnapshot {
  readonly marker: PendingSaleCommandMarker | null
  readonly attempt: SaleAttempt | null
  readonly activity: PendingActivity
  /** Explica por que a tentativa segue pendente. */
  readonly detail: string | null
  /** Muda a cada resultado que mantém a pendência (orienta o foco). */
  readonly attention: number
  readonly resolution: SaleResolution | null
  /** Muda quando os dados exibidos podem ter ficado desatualizados. */
  readonly revision: number
  /** Muda quando uma gravação é confirmada. */
  readonly confirmed: number
}

export interface PendingSaleHandlers {
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
}

export interface PendingSaleController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => PendingSaleSnapshot
  readonly setHandlers: (handlers: PendingSaleHandlers) => void
  readonly sync: () => void
  readonly reset: () => void
  readonly expireSession: () => void
  readonly dismissResolution: () => void
  /** Retorna `false` quando nada foi enviado (pendência anterior ou armazenamento indisponível). */
  readonly submit: (attempt: SaleAttempt) => boolean
  readonly resend: () => Promise<void>
  readonly check: () => Promise<void>
  readonly abandon: () => Promise<void>
}

type CompletedCommand = Extract<ReconciledSaleCommand, { status: 'completed' }>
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

/** Recusas em que os dados conferidos mudaram no servidor. */
const STALE_CODES: readonly SaleErrorCode[] = [
  'version_conflict',
  'item_unavailable',
  'reservation_ineligible',
  'reservation_expired',
  'deposit_exceeds_sale_charged',
  'overpayment',
  'charge_overpayment',
]

function describeOutcome(outcome: CommandOutcome, recovered: boolean): string {
  switch (outcome.commandType) {
    case 'correct_sale_invoice':
      return recovered ? 'Correção da nota fiscal recuperada.' : 'Nota fiscal da venda atualizada.'
    case 'record_sale_warranty': {
      const message = { set: 'Garantia salva', open: 'Atendimento registrado', close: 'Atendimento encerrado' }
      return message[outcome.result.action] + (recovered ? '. Registro recuperado sem duplicação.' : '.')
    }
    case 'confirm_sale': {
      const result = outcome.result
      const units = `${result.itemCount} ${result.itemCount === 1 ? 'unidade' : 'unidades'}`
      const opening = recovered
        ? 'A venda já estava gravada e foi recuperada sem duplicação'
        : 'Venda confirmada'
      const deposit =
        result.carriedReservationDepositCents > 0
          ? ` Sinal creditado: ${formatBrlCents(result.carriedReservationDepositCents)}, sem novo movimento de caixa.`
          : ''
      const cash = result.initialReceiptNetCashCents
        ? ` Entrada no caixa pelo recebimento inicial: ${formatBrlCents(result.initialReceiptNetCashCents)}.`
        : ''
      return `${opening}: ${units}, entrega em ${formatIsoDatePtBr(result.deliveryDate)}, valor cobrado ${formatBrlCents(result.chargedAmountCents)}.${deposit}${cash} Saldo a receber: ${formatBrlCents(result.receivableRemainingCents)}.`
    }
    case 'record_sale_receipt': {
      const result = outcome.result
      const gross = formatBrlCents(result.grossAmountCents)
      const date = formatIsoDatePtBr(result.effectiveDate)
      const withheld = result.withheldFeeCents + result.withheldFreightCents
      const cash =
        result.netCashInflowCents > 0
          ? ` Entrada no caixa: ${formatBrlCents(result.netCashInflowCents)}${withheld > 0 ? ', após descontar taxa ou frete' : ''}.`
          : ' Todo o valor foi descontado do pagamento: nenhuma entrada no caixa.'
      const opening = recovered
        ? `Recebimento de ${gross} em ${date} já estava gravado e foi recuperado sem duplicação.`
        : `Recebimento de ${gross} em ${date} confirmado.`
      return `${opening}${cash} Saldo a receber: ${formatBrlCents(result.receivableRemainingCents)}.`
    }
    case 'record_sale_charge_settlement': {
      const result = outcome.result
      const amount = formatBrlCents(result.amountCents)
      const date = formatIsoDatePtBr(result.effectiveDate)
      const kind = SALE_CHARGE_KIND_LABELS[result.chargeKind]
      const opening = recovered
        ? `O pagamento de ${amount} (${kind}) já constava no caixa em ${date}.`
        : `Pagamento de ${amount} (${kind}) registrado no caixa em ${date}.`
      return `${opening} Falta pagar: ${formatBrlCents(result.chargeRemainingCents)}.`
    }
  }
}

function targetsOf(attempt: SaleAttempt): {
  readonly saleId: string | null
  readonly reservationId: string | null
} {
  if (attempt.commandType !== 'confirm_sale') {
    return { saleId: attempt.payload.saleId, reservationId: null }
  }
  return {
    saleId: null,
    reservationId:
      attempt.payload.originKind === 'reservation_conversion'
        ? attempt.payload.reservationId
        : null,
  }
}

function createController(
  service: SalesService,
  userId: string,
  companyId: string,
): PendingSaleController {
  const listeners = new Set<() => void>()
  let handlers: PendingSaleHandlers = { onSessionExpired: () => undefined }
  let persisted = false
  let sequence = 0
  let snapshot: PendingSaleSnapshot = {
    marker: null,
    attempt: null,
    activity: 'idle',
    detail: null,
    attention: 0,
    resolution: null,
    revision: 0,
    confirmed: 0,
  }

  function update(patch: Partial<PendingSaleSnapshot>) {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listeners) {
      listener()
    }
  }

  function isCurrent(commandType: SaleCommandType, key: string): boolean {
    return snapshot.marker?.commandType === commandType && snapshot.marker.idempotencyKey === key
  }

  function sync() {
    if (snapshot.activity !== 'idle') {
      return
    }
    const stored = loadPendingSaleCommandMarker(userId, companyId)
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
    clearAllPendingSaleCommandMarkers()
    reset()
    handlers.onPendingMarkerChanged?.()
    handlers.onSessionExpired()
  }

  function resolve(
    commandType: SaleCommandType,
    key: string,
    resolution: Omit<SaleResolution, 'id' | 'commandType'>,
    wasRecorded: boolean,
  ) {
    clearPendingSaleCommandMarker(userId, companyId, { commandType, idempotencyKey: key })
    const remaining = loadPendingSaleCommandMarker(userId, companyId)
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
    commandType: SaleCommandType,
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
        saleId: outcome.result.saleId,
        message: describeOutcome(outcome, recovered),
      },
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
    if (isUncertainSaleOutcome(code) || code === 'idempotency_conflict') {
      return false
    }
    // Perder acesso antes do reenvio não diz nada sobre a primeira tentativa.
    return !(isResend && code === 'forbidden')
  }

  async function call(attempt: SaleAttempt): Promise<SaleResult<CommandOutcome>> {
    switch (attempt.commandType) {
      case 'correct_sale_invoice': {
        if (!service.correctSaleInvoice) return { ok: false, code: 'validation', message: 'Correção de nota fiscal indisponível.' }
        const res = await service.correctSaleInvoice(attempt.payload)
        return res.ok ? { ok: true, data: { commandType: attempt.commandType, result: res.data } } : res
      }
      case 'record_sale_warranty': {
        if (!service.recordWarranty) return { ok: false, code: 'validation', message: 'Garantias indisponíveis.' }
        const res = await service.recordWarranty(attempt.payload)
        return res.ok ? { ok: true, data: { commandType: attempt.commandType, result: res.data } } : res
      }
      case 'confirm_sale': {
        const res = await service.confirmSale(attempt.payload)
        return res.ok
          ? { ok: true, data: { commandType: attempt.commandType, result: res.data } }
          : res
      }
      case 'record_sale_receipt': {
        const res = await service.recordReceipt(attempt.payload)
        return res.ok
          ? { ok: true, data: { commandType: attempt.commandType, result: res.data } }
          : res
      }
      case 'record_sale_charge_settlement': {
        const res = await service.recordChargeSettlement(attempt.payload)
        return res.ok
          ? { ok: true, data: { commandType: attempt.commandType, result: res.data } }
          : res
      }
    }
  }

  async function send(attempt: SaleAttempt, isResend: boolean) {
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
          saleId: targetsOf(attempt).saleId,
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
      if (snapshot.resolution) {
        update({ resolution: null })
      }
    },

    submit(attempt) {
      sync()
      if (snapshot.marker || snapshot.activity !== 'idle') {
        return false
      }
      const targets = targetsOf(attempt)
      const marker: PendingSaleCommandMarker = {
        commandType: attempt.commandType,
        idempotencyKey: attempt.payload.idempotencyKey,
        ...targets,
        startedAt: new Date().toISOString(),
      }
      if (!savePendingSaleCommandMarker(userId, companyId, marker)) {
        sequence += 1
        update({
          resolution: {
            id: sequence,
            tone: 'error',
            commandType: attempt.commandType,
            saleId: targets.saleId,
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
          isUncertainSaleOutcome(res.code)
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
            saleId: marker.saleId ?? null,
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
          saleId: marker.saleId ?? null,
          message:
            'Tentativa anterior cancelada no servidor: ela não gravou e não poderá mais gravar. Novas operações estão liberadas.',
        },
        false,
      )
    },
  }
}

const controllers = new WeakMap<SalesService, Map<string, PendingSaleController>>()
const activeControllers = new Set<PendingSaleController>()

export function getPendingSaleController(
  service: SalesService,
  userId: string,
  companyId: string,
): PendingSaleController {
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
export function resetAllPendingSaleControllers(): void {
  for (const controller of activeControllers) {
    controller.reset()
  }
}
