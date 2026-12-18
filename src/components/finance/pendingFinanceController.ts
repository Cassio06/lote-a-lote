import type { FiscalInput } from '../../finance/fiscalRevenue'
import type { MeiInput } from '../../finance/meiObligations'
import type { BoxInput } from '../../finance/cashBoxes'
import type { ExpenseInput } from '../../finance/expenses'
/**
 * Estado da confirmação financeira pendente por (usuário, empresa).
 *
 * Vive fora do React para sobreviver à troca de seção: uma resposta que chega depois da
 * desmontagem ainda resolve o marcador, e o conteúdo original continua disponível para
 * reenvio enquanto a página não for recarregada. Em Web Storage fica só o marcador opaco.
 *
 * Regras de integridade:
 * - Nunca sobrescreve um marcador pendente já gravado em Compra ou Financeiro.
 * - Exige confirmação de persistência do marcador opaco antes de enviar qualquer escrita.
 * - Limpa somente o marcador do comando e chave resolvidos, preservando quaisquer outros.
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
  type CreateObligationInput,
  type CreateObligationResult,
  type FinanceCommandType,
  type FinanceMovement,
  isFinanceMovement,
  type FinanceErrorCode,
  type FinanceResult,
  type FinanceService,
  type OpeningSettlementInput,
  type OwnerTransferInput,
  type RecordSettlementInput,
  type RecordSettlementResult,
  type ReverseSettlementInput,
  type ReverseSettlementResult,
} from '../../finance/types'

/** Conteúdo revisado pela pessoa para pagamento. Existe apenas em memória. */
export interface SettlementAttempt {
  readonly payload: RecordSettlementInput
  readonly balanceBeforeCents: MoneyCents
  readonly balanceAfterCents: MoneyCents
}

/** Conteúdo revisado pela pessoa para estorno de pagamento. Existe apenas em memória. */
export interface ReversalAttempt {
  readonly payload: ReverseSettlementInput
  readonly amountCents: MoneyCents
  readonly settlementDate: string
  readonly balanceBeforeCents: MoneyCents
  readonly balanceAfterCents: MoneyCents
}

/** Conteúdo revisado pela pessoa para abertura de obrigação. Existe apenas em memória. */
export interface ObligationAttempt {
  readonly payload: CreateObligationInput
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
  readonly reversalAttempt: ReversalAttempt | null
  readonly obligationAttempt: ObligationAttempt | null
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
  readonly onSaved?: (message: string) => void
}

export interface PendingFinanceController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => PendingFinanceSnapshot
  readonly setHandlers: (handlers: PendingFinanceHandlers) => void
  readonly sync: () => void
  readonly reset: () => void
  readonly expireSession: () => void
  readonly dismissResolution: () => void
  readonly submit: (attempt: SettlementAttempt) => Promise<void>
  readonly submitReversal: (attempt: ReversalAttempt) => Promise<void>
  readonly submitExpense: (input: ExpenseInput) => Promise<void>
  readonly submitFiscalSettings: (input: FiscalInput) => Promise<void>
  readonly submitMeiObligations: (input: MeiInput) => Promise<void>
  readonly submitBox: (input: BoxInput) => Promise<void>
  readonly submitTransfer: (input: OwnerTransferInput) => Promise<void>
  readonly submitOpening: (input: OpeningSettlementInput) => Promise<void>
  readonly submitObligation: (attempt: ObligationAttempt) => Promise<void>
  readonly resend: () => Promise<void>
  readonly check: () => Promise<void>
  readonly abandon: () => Promise<void>
}

const NOT_FOUND_SETTLEMENT_DETAIL =
  'O servidor ainda não tem recibo desta tentativa, mas ela pode estar em trânsito. Isso não prova que o pagamento falhou.'
const NOT_FOUND_REVERSAL_DETAIL =
  'O servidor ainda não tem recibo desta tentativa, mas ela pode estar em trânsito. Isso não prova que o estorno falhou.'
const NOT_FOUND_OBLIGATION_DETAIL =
  'O servidor ainda não tem recibo desta tentativa, mas ela pode estar em trânsito. Isso não prova que a obrigação falhou.'
const IN_PROGRESS_DETAIL =
  'A tentativa ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'
const LOST_RESPONSE_DETAIL =
  'A resposta do servidor não chegou. A gravação pode ou não ter acontecido.'
const STORAGE_UNAVAILABLE_MESSAGE =
  'Não foi possível salvar o marcador de segurança na sessão do navegador para recuperação após recarga. Nada foi enviado ao servidor. Libere o armazenamento de sessão e tente novamente.'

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
    reversalAttempt: null,
    obligationAttempt: null,
    activity: 'idle',
    detail: null,
    attention: 0,
    resolution: null,
    revision: 0,
    confirmed: 0,
  }

  let createdExpenseKey: string | null = null

  function update(patch: Partial<PendingFinanceSnapshot>) {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listeners) {
      listener()
    }
  }

  function isCurrent(commandType: FinanceCommandType, key: string): boolean {
    return (
      snapshot.marker?.commandType === commandType && snapshot.marker.idempotencyKey === key
    )
  }

  function sync() {
    if (snapshot.activity !== 'idle') {
      return
    }
    const stored = loadPendingFinanceCommandMarker(userId, companyId)
    if (stored) {
      persisted = true
      if (!isCurrent(stored.commandType, stored.idempotencyKey)) {
        update({ marker: stored, attempt: null, reversalAttempt: null, obligationAttempt: null, detail: null })
      }
      return
    }
    // Marcador gravado que sumiu foi limpo por fim de sessão ou resolvido em outro fluxo.
    if (snapshot.marker && persisted) {
      persisted = false
      update({ marker: null, attempt: null, reversalAttempt: null, obligationAttempt: null, detail: null, resolution: null })
    }
  }

  function reset() {
    persisted = false
    update({
      marker: null,
      attempt: null,
      reversalAttempt: null,
      obligationAttempt: null,
      activity: 'idle',
      detail: null,
      resolution: null,
    })
  }

  function expireSession() {
    clearAllPendingFinanceCommandMarkers()
    reset()
    handlers.onPendingMarkerChanged?.()
    handlers.onSessionExpired()
  }

  function resolve(
    commandType: FinanceCommandType,
    key: string,
    resolution: Omit<FinanceResolution, 'id'>,
    wasRecorded: boolean,
  ) {
    // Limpa estritamente o marcador correspondente (escopo + comando + chave), preservando outros.
    clearPendingFinanceCommandMarker(userId, companyId, {
      commandType,
      idempotencyKey: key,
    })
    const remainingMarker = loadPendingFinanceCommandMarker(userId, companyId)
    persisted = remainingMarker !== null
    sequence += 1
    update({
      marker: remainingMarker,
      attempt: null,
      reversalAttempt: null,
      obligationAttempt: null,
      activity: 'idle',
      detail: null,
      resolution: { ...resolution, id: sequence },
      revision: snapshot.revision + 1,
      confirmed: snapshot.confirmed + (wasRecorded ? 1 : 0),
    })
    if (wasRecorded) handlers.onSaved?.({
      record_financial_settlement: 'Pagamento registrado.',
      reverse_financial_settlement: 'Pagamento desfeito.',
      manage_fiscal_settings: 'Configuração fiscal salva.',
      manage_mei_obligations: 'Central de obrigações atualizada.',
      manage_cash_boxes: 'Caixinhas atualizadas.',
      manage_expense: expenseMessage(key),
      record_owner_transfer: 'Movimento do titular registrado.',
      record_opening_settlement: 'Movimentação de abertura registrada.',
      create_financial_obligation: 'Obrigação financeira salva.',
    }[commandType])
    handlers.onPendingMarkerChanged?.()
  }

  function reportBlockedBeforeSend(message: string, obligationId: string | null) {
    sequence += 1
    update({
      resolution: {
        id: sequence,
        tone: 'error',
        obligationId,
        message,
      },
    })
  }

  function keepPending(detail: string) {
    update({ activity: 'idle', detail, attention: snapshot.attention + 1 })
  }

  function resolveSettlement(key: string, result: RecordSettlementResult, recovered: boolean) {
    const amount = formatBrlCents(result.amountCents)
    const date = formatIsoDatePtBr(result.settlementDate)
    const balance = formatBrlCents(result.remainingAmountCents)
    resolve(
      'record_financial_settlement',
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

  function resolveReversal(key: string, result: ReverseSettlementResult, recovered: boolean) {
    const amount = formatBrlCents(result.amountCents)
    const date = formatIsoDatePtBr(result.reversalDate)
    const balance = formatBrlCents(result.remainingAmountCents)
    resolve(
      'reverse_financial_settlement',
      key,
      {
        tone: 'success',
        obligationId: result.obligationId,
        message: recovered
          ? `Estorno de ${amount} em ${date} já estava gravado no caixa e foi recuperado sem duplicação. Saldo em aberto: ${balance}.`
          : `Pagamento de ${amount} desfeito com retorno ao caixa em ${date}. Saldo em aberto: ${balance}.`,
      },
      true,
    )
  }

  /** Só a memória sabe se a chave criou uma despesa fixa; após recarregar vale o texto genérico. */
  function expenseMessage(key: string) {
    return key === createdExpenseKey ? 'Despesa fixa salva.' : 'Despesa atualizada.'
  }

  function resolveMovement(commandType: FinanceMovement, key: string) {
    resolve(commandType, key, {
      tone: 'success', obligationId: null, message: commandType === 'manage_fiscal_settings' ? 'Configuração fiscal salva.'
        : commandType === 'manage_mei_obligations' ? 'Central de obrigações atualizada.'
        : commandType === 'manage_cash_boxes' ? 'Caixinhas atualizadas.'
        : commandType === 'manage_expense' ? expenseMessage(key) : commandType === 'record_owner_transfer'
        ? 'Movimento do titular confirmado.' : 'Movimento de abertura confirmado.',
    }, true)
  }

  function resolveObligation(key: string, result: CreateObligationResult, recovered: boolean) {
    const amount = formatBrlCents(result.originalAmountCents)
    const message = recovered
      ? `A obrigação de ${amount} já estava registrada e foi recuperada sem duplicação.`
      : result.cashEntryId && result.initialPaymentDate
        ? `Obrigação de ${amount} confirmada com saída no caixa em ${formatIsoDatePtBr(result.initialPaymentDate)}.`
        : `Obrigação de ${amount} registrada em aberto (sem saída imediata no caixa).`
    resolve(
      'create_financial_obligation',
      key,
      {
        tone: 'success',
        obligationId: result.obligationId,
        message,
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

  async function sendSettlement(attempt: SettlementAttempt, isResend: boolean) {
    const key = attempt.payload.idempotencyKey
    const res = await guard(service.recordSettlement(attempt.payload))
    if (!isCurrent('record_financial_settlement', key)) {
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
        'record_financial_settlement',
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

  async function sendReversal(attempt: ReversalAttempt, isResend: boolean) {
    if (!service.reverseSettlement) return
    const key = attempt.payload.idempotencyKey
    const res = await guard(service.reverseSettlement(attempt.payload))
    if (!isCurrent('reverse_financial_settlement', key)) {
      return
    }
    if (res.ok) {
      resolveReversal(key, res.data, res.data.replayed)
      return
    }
    if (res.code === 'session_expired') {
      expireSession()
      return
    }
    if (isDefinitiveRejection(res.code, isResend)) {
      resolve(
        'reverse_financial_settlement',
        key,
        {
          tone: 'error',
          obligationId: attempt.payload.obligationId,
          message:
            res.code === 'version_conflict'
              ? `${res.message} Nada foi gravado: confira o saldo atualizado e tente novamente.`
              : res.message,
        },
        false,
      )
      return
    }
    keepPending(isUncertainFinanceOutcome(res.code) ? LOST_RESPONSE_DETAIL : res.message)
  }

  async function sendObligation(attempt: ObligationAttempt, isResend: boolean) {
    const key = attempt.payload.idempotencyKey
    const res = await guard(service.createObligation(attempt.payload))
    if (!isCurrent('create_financial_obligation', key)) {
      return
    }
    if (res.ok) {
      resolveObligation(key, res.data, res.data.replayed)
      return
    }
    if (res.code === 'session_expired') {
      expireSession()
      return
    }
    if (isDefinitiveRejection(res.code, isResend)) {
      resolve(
        'create_financial_obligation',
        key,
        {
          tone: 'error',
          obligationId: null,
          message: res.message,
        },
        false,
      )
      return
    }
    keepPending(isUncertainFinanceOutcome(res.code) ? LOST_RESPONSE_DETAIL : res.message)
  }

  async function submitMovement(
    commandType: FinanceMovement,
    key: string,
    send: () => Promise<FinanceResult<string>>,
  ) {
    sync()
    if (snapshot.marker || snapshot.activity !== 'idle') return
    const marker = { commandType, idempotencyKey: key, startedAt: new Date().toISOString() } as const
    if (!savePendingFinanceCommandMarker(userId, companyId, marker)) {
      reportBlockedBeforeSend(STORAGE_UNAVAILABLE_MESSAGE, null)
      return
    }
    persisted = true
    update({ marker, activity: 'submitting', detail: null, resolution: null })
    handlers.onPendingMarkerChanged?.()
    const res = await guard(send())
    if (!isCurrent(commandType, key)) return
    if (res.ok) return resolveMovement(commandType, key)
    if (res.code === 'session_expired') return expireSession()
    if (isDefinitiveRejection(res.code, false)) {
      resolve(commandType, key, { tone: 'error', obligationId: null, message: res.message }, false)
    } else {
      keepPending(LOST_RESPONSE_DETAIL)
    }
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
      const marker: PendingFinanceCommandMarker = {
        commandType: 'record_financial_settlement',
        idempotencyKey: attempt.payload.idempotencyKey,
        obligationId: attempt.payload.obligationId,
        startedAt: new Date().toISOString(),
      }
      const saved = savePendingFinanceCommandMarker(userId, companyId, marker)
      if (!saved) {
        reportBlockedBeforeSend(STORAGE_UNAVAILABLE_MESSAGE, attempt.payload.obligationId)
        return
      }
      persisted = true
      update({
        marker,
        attempt,
        reversalAttempt: null,
        obligationAttempt: null,
        activity: 'submitting',
        detail: null,
        resolution: null,
      })
      handlers.onPendingMarkerChanged?.()
      await sendSettlement(attempt, false)
    },

    async submitReversal(attempt) {
      if (!service.reverseSettlement) {
        return
      }
      sync()
      if (snapshot.marker || snapshot.activity !== 'idle') {
        return
      }
      const marker: PendingFinanceCommandMarker = {
        commandType: 'reverse_financial_settlement',
        idempotencyKey: attempt.payload.idempotencyKey,
        obligationId: attempt.payload.obligationId,
        startedAt: new Date().toISOString(),
      }
      const saved = savePendingFinanceCommandMarker(userId, companyId, marker)
      if (!saved) {
        reportBlockedBeforeSend(STORAGE_UNAVAILABLE_MESSAGE, attempt.payload.obligationId)
        return
      }
      persisted = true
      update({
        marker,
        attempt: null,
        reversalAttempt: attempt,
        obligationAttempt: null,
        activity: 'submitting',
        detail: null,
        resolution: null,
      })
      handlers.onPendingMarkerChanged?.()
      await sendReversal(attempt, false)
    },

    async submitOpening(input) {
      if (service.recordOpeningSettlement) {
        await submitMovement('record_opening_settlement', input.idempotencyKey, () => service.recordOpeningSettlement!(input))
      }
    },
    async submitExpense(input) {
      if (service.manageExpense) {
        if (input.change.action === 'create') createdExpenseKey = input.idempotencyKey
        await submitMovement('manage_expense', input.idempotencyKey, () => service.manageExpense!(input))
      }
    },
    async submitMeiObligations(input) {
      if (service.manageMeiObligations) {
        await submitMovement('manage_mei_obligations', input.idempotencyKey, () => service.manageMeiObligations!(input))
      }
    },
    async submitFiscalSettings(input) {
      if (service.manageFiscalSettings) {
        await submitMovement('manage_fiscal_settings', input.idempotencyKey, () => service.manageFiscalSettings!(input))
      }
    },
    async submitBox(input) {
      if (service.manageCashBoxes) {
        await submitMovement('manage_cash_boxes', input.idempotencyKey, () => service.manageCashBoxes!(input))
      }
    },
    async submitTransfer(input) {
      if (service.recordOwnerTransfer) {
        await submitMovement('record_owner_transfer', input.idempotencyKey, () => service.recordOwnerTransfer!(input))
      }
    },
    async submitObligation(attempt) {
      sync()
      if (snapshot.marker || snapshot.activity !== 'idle') {
        return
      }
      const marker: PendingFinanceCommandMarker = {
        commandType: 'create_financial_obligation',
        idempotencyKey: attempt.payload.idempotencyKey,
        acquisitionId: attempt.payload.originAcquisitionId ?? null,
        startedAt: new Date().toISOString(),
      }
      const saved = savePendingFinanceCommandMarker(userId, companyId, marker)
      if (!saved) {
        reportBlockedBeforeSend(STORAGE_UNAVAILABLE_MESSAGE, null)
        return
      }
      persisted = true
      update({
        marker,
        attempt: null,
        reversalAttempt: null,
        obligationAttempt: attempt,
        activity: 'submitting',
        detail: null,
        resolution: null,
      })
      handlers.onPendingMarkerChanged?.()
      await sendObligation(attempt, false)
    },

    async resend() {
      const { marker, attempt, reversalAttempt, obligationAttempt, activity } = snapshot
      if (!marker || activity !== 'idle') {
        return
      }
      if (
        attempt &&
        marker.commandType === 'record_financial_settlement' &&
        isCurrent('record_financial_settlement', attempt.payload.idempotencyKey)
      ) {
        update({ activity: 'resending', detail: null })
        await sendSettlement(attempt, true)
        return
      }
      if (
        reversalAttempt &&
        marker.commandType === 'reverse_financial_settlement' &&
        isCurrent('reverse_financial_settlement', reversalAttempt.payload.idempotencyKey)
      ) {
        update({ activity: 'resending', detail: null })
        await sendReversal(reversalAttempt, true)
        return
      }
      if (
        obligationAttempt &&
        marker.commandType === 'create_financial_obligation' &&
        isCurrent('create_financial_obligation', obligationAttempt.payload.idempotencyKey)
      ) {
        update({ activity: 'resending', detail: null })
        await sendObligation(obligationAttempt, true)
      }
    },

    async check() {
      const { marker, activity } = snapshot
      if (!marker || activity !== 'idle') {
        return
      }
      const key = marker.idempotencyKey
      const commandType = marker.commandType
      update({ activity: 'checking', detail: null })
      const res = await guard(service.checkCommandResult(companyId, commandType, key))
      if (!isCurrent(commandType, key)) {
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
        } else if (res.data.commandType === 'reverse_financial_settlement') {
          resolveReversal(key, res.data.result, true)
        } else if (res.data.commandType === 'create_financial_obligation') {
          resolveObligation(key, res.data.result, true)
        } else {
          resolveMovement(res.data.commandType, key)
        }
        return
      }
      if (res.data.status === 'abandoned') {
        resolve(
          commandType,
          key,
          {
            tone: 'info',
            obligationId: marker.obligationId ?? null,
            message:
              'A tentativa anterior já estava cancelada no servidor: ela não gravou nada. Novas operações estão liberadas.',
          },
          false,
        )
        return
      }
      keepPending(
        res.data.status === 'in_progress'
          ? IN_PROGRESS_DETAIL
          : isFinanceMovement(commandType)
            ? 'O movimento pode estar em trânsito. Verifique novamente ou cancele a tentativa.'
            : commandType === 'record_financial_settlement'
              ? NOT_FOUND_SETTLEMENT_DETAIL
              : commandType === 'reverse_financial_settlement'
                ? NOT_FOUND_REVERSAL_DETAIL
                : NOT_FOUND_OBLIGATION_DETAIL,
      )
    },

    async abandon() {
      const { marker, activity } = snapshot
      if (!marker || activity !== 'idle') {
        return
      }
      const key = marker.idempotencyKey
      const commandType = marker.commandType
      update({ activity: 'abandoning', detail: null })
      const res = await guard(service.abandonCommand(companyId, commandType, key))
      if (!isCurrent(commandType, key)) {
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
        } else if (res.data.commandType === 'reverse_financial_settlement') {
          resolveReversal(key, res.data.result, true)
        } else if (res.data.commandType === 'create_financial_obligation') {
          resolveObligation(key, res.data.result, true)
        } else {
          resolveMovement(res.data.commandType, key)
        }
        return
      }
      resolve(
        commandType,
        key,
        {
          tone: 'info',
          obligationId: marker.obligationId ?? null,
          message:
            'Tentativa anterior cancelada no servidor: ela não gravou e não poderá mais gravar. Novas operações estão liberadas.',
        },
        false,
      )
    },
  }
}

const controllers = new WeakMap<FinanceService, Map<string, PendingFinanceController>>()
const activeControllers = new Set<PendingFinanceController>()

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
    activeControllers.add(controller)
  }
  controller.sync()
  return controller
}

export function resetAllPendingFinanceControllers(): void {
  for (const controller of activeControllers) {
    controller.reset()
  }
}
