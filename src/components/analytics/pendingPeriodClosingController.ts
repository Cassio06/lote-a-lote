/**
 * Controlador de confirmação de fechamento mensal (BI-01 / CA-37) por `(usuário, empresa)`.
 *
 * Vive fora do React para sobreviver à troca de mês, filtro ou desmontagem da tela: uma resposta
 * atrasada ainda resolve ou preserva o marcador corretamente. Os dados financeiros conferidos
 * ficam somente em memória; em `sessionStorage` é gravado apenas o marcador opaco sem valores
 * monetários, notas ou contagens (`src/analytics/pendingPeriodClosingCommandStorage.ts`).
 *
 * Regras de segurança:
 * - A `idempotencyKey` é gerada uma única vez por tentativa e reaproveitada em reenvios manuais.
 * - Nada é enviado ao servidor antes de confirmar a gravação e a releitura do marcador opaco.
 * - Resultado incerto (`network` / `unknown` / exceção) mantém o marcador e nunca reenvia sozinho.
 * - Após F5, o conteúdo da tentativa não está em memória: apenas Verificar e Abandonar ficam ativos.
 * - Sob conflito de evidência (`closing_evidence_stale` / já fechado), exige nova leitura de
 *   evidências (`requiresFreshReview: true`) antes de permitir nova confirmação.
 */
import {
  BI01_CLOSING_COMMAND_TYPE,
  formatCompetenceMonthKey,
  type AnalyticsErrorCode,
  type AnalyticsResult,
  type AnalyticsService,
  type CompetenceMonthKey,
  type ConcreteAnalyticsDataSource,
  type ConfirmPeriodClosingInput,
  type ConfirmPeriodClosingReceipt,
  type PeriodClosingService,
} from '../../analytics'
import {
  clearAllPendingPeriodClosingCommandMarkers,
  clearPendingPeriodClosingCommandMarker,
  clearPendingPeriodClosingCommandMarkersExcept,
  loadPendingPeriodClosingCommandMarker,
  savePendingPeriodClosingCommandMarker,
  type PendingPeriodClosingCommandMarker,
} from '../../analytics/pendingPeriodClosingCommandStorage'

export interface PeriodClosingConfirmAttempt {
  readonly input: ConfirmPeriodClosingInput
  readonly competenceKey: CompetenceMonthKey
  readonly competenceLabel: string
  readonly sourceLabel: string
}

export type PendingPeriodClosingActivity =
  | 'idle'
  | 'submitting'
  | 'resending'
  | 'checking'
  | 'abandoning'

export interface PeriodClosingResolution {
  readonly id: number
  readonly tone: 'success' | 'info' | 'error'
  readonly message: string
  readonly receipt: ConfirmPeriodClosingReceipt | null
  readonly code: AnalyticsErrorCode | null
  /** `true` quando a conferência anterior perdeu validade e exige nova leitura antes de confirmar. */
  readonly requiresFreshReview: boolean
  readonly competenceKey: CompetenceMonthKey | null
  readonly source: ConcreteAnalyticsDataSource | null
}

export interface PendingPeriodClosingSnapshot {
  readonly marker: PendingPeriodClosingCommandMarker | null
  readonly attempt: PeriodClosingConfirmAttempt | null
  readonly activity: PendingPeriodClosingActivity
  readonly detail: string | null
  /** Incrementa quando uma ação mantém a pendência (orienta foco acessível). */
  readonly attention: number
  readonly resolution: PeriodClosingResolution | null
  /** Incrementa quando um fechamento é gravado ou recuperado como concluído. */
  readonly confirmed: number
  /** Incrementa quando a tela deve recarregar a série mensal e o histórico. */
  readonly refreshNeeded: number
}

export interface PendingPeriodClosingHandlers {
  readonly onSessionExpired: () => void
  readonly onPendingMarkerChanged?: () => void
  readonly onSaved?: (message: string) => void
}

export interface PendingPeriodClosingController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => PendingPeriodClosingSnapshot
  readonly setHandlers: (handlers: PendingPeriodClosingHandlers) => void
  readonly sync: () => void
  readonly reset: () => void
  readonly expireSession: () => void
  readonly dismissResolution: () => void
  readonly submit: (attempt: PeriodClosingConfirmAttempt) => Promise<void>
  readonly resend: () => Promise<void>
  readonly check: () => Promise<void>
  readonly abandon: () => Promise<void>
}

export const IDLE_PENDING_PERIOD_CLOSING_SNAPSHOT: PendingPeriodClosingSnapshot = {
  marker: null,
  attempt: null,
  activity: 'idle',
  detail: null,
  attention: 0,
  resolution: null,
  confirmed: 0,
  refreshNeeded: 0,
}

export const CLOSING_LOST_RESPONSE_DETAIL =
  'A resposta do servidor não chegou ou foi incerta. O fechamento pode ou não ter sido gravado. Verifique no servidor antes de tentar de novo; a mesma chave será preservada.'

const CLOSING_NOT_FOUND_DETAIL =
  'O servidor ainda não tem recibo desta tentativa, mas ela pode estar em trânsito. Isso não prova que o fechamento falhou.'

const CLOSING_IN_PROGRESS_DETAIL =
  'A tentativa de fechamento ainda está em processamento no servidor. Aguarde instantes e verifique novamente.'

export const CLOSING_STORAGE_UNAVAILABLE_MESSAGE =
  'Não foi possível gravar o marcador opaco de segurança na sessão do navegador para recuperação após recarga. Nada foi enviado ao servidor. Libere o armazenamento de sessão (sessionStorage) e tente novamente.'

export function hasPeriodClosingWriteSupport(
  service: AnalyticsService,
): service is AnalyticsService & Pick<PeriodClosingService, 'reviewPeriodClosing' | 'confirmPeriodClosing'> {
  return (
    typeof service.reviewPeriodClosing === 'function' &&
    typeof service.confirmPeriodClosing === 'function'
  )
}

export function generatePeriodClosingIdempotencyKey(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `bi01-close-${crypto.randomUUID()}`
    }
  } catch {
    // fallback abaixo
  }
  const suffix = Math.random().toString(36).slice(2, 10)
  return `bi01-close-${Date.now().toString(36)}-${suffix}`
}

function isUncertainCode(code: AnalyticsErrorCode): boolean {
  return code === 'network' || code === 'unknown'
}

function isIdempotencyKeyConflict(message: string): boolean {
  return /idempotency_conflict|chave de idempotência|mesma chave/i.test(message)
}

function describeReceipt(receipt: ConfirmPeriodClosingReceipt, recovered: boolean): string {
  const details: string[] = [`Fechamento #${receipt.closingSequence} (${receipt.competenceKey})`]
  if (receipt.zeroActivityVerified) {
    details.push('zero de atividade verificado')
  }
  if (receipt.source === 'operational') {
    details.push(
      receipt.generalExpensesCoverageAttested
        ? 'cobertura de despesas gerais atestada'
        : 'sem atestação de despesas gerais',
    )
  } else {
    details.push('histórico legado sem dedução automática de despesas')
  }
  const summary = details.join(' · ')
  return recovered
    ? `Fechamento já registrado e recuperado sem duplicação: ${summary}.`
    : `Fechamento confirmado: ${summary}.`
}

function createController(
  service: AnalyticsService,
  userId: string,
  companyId: string,
): PendingPeriodClosingController {
  const listeners = new Set<() => void>()
  let handlers: PendingPeriodClosingHandlers = { onSessionExpired: () => undefined }
  let persisted = false
  let sequence = 0
  let snapshot: PendingPeriodClosingSnapshot = { ...IDLE_PENDING_PERIOD_CLOSING_SNAPSHOT }

  function update(patch: Partial<PendingPeriodClosingSnapshot>) {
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
    const stored = loadPendingPeriodClosingCommandMarker(userId, companyId, {
      commandType: BI01_CLOSING_COMMAND_TYPE,
    })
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
    update({
      marker: null,
      attempt: null,
      activity: 'idle',
      detail: null,
      resolution: null,
    })
  }

  function expireSession() {
    clearAllPendingPeriodClosingCommandMarkers()
    reset()
    handlers.onPendingMarkerChanged?.()
    handlers.onSessionExpired()
  }

  function resolve(
    key: string,
    resolution: Omit<PeriodClosingResolution, 'id'>,
    options: { readonly wasConfirmed: boolean; readonly shouldRefresh: boolean },
  ) {
    clearPendingPeriodClosingCommandMarker(userId, companyId, {
      commandType: BI01_CLOSING_COMMAND_TYPE,
      idempotencyKey: key,
    })
    const remaining = loadPendingPeriodClosingCommandMarker(userId, companyId, {
      commandType: BI01_CLOSING_COMMAND_TYPE,
    })
    persisted = remaining !== null
    sequence += 1
    update({
      marker: remaining,
      attempt: null,
      activity: 'idle',
      detail: null,
      resolution: { ...resolution, id: sequence },
      confirmed: snapshot.confirmed + (options.wasConfirmed ? 1 : 0),
      refreshNeeded: snapshot.refreshNeeded + (options.shouldRefresh ? 1 : 0),
    })
    if (options.wasConfirmed) handlers.onSaved?.('Fechamento do mês registrado.')
    handlers.onPendingMarkerChanged?.()
  }

  function resolveReceipt(key: string, receipt: ConfirmPeriodClosingReceipt, recovered: boolean) {
    resolve(
      key,
      {
        tone: 'success',
        message: describeReceipt(receipt, recovered),
        receipt,
        code: null,
        requiresFreshReview: false,
        competenceKey: receipt.competenceKey,
        source: receipt.source,
      },
      { wasConfirmed: true, shouldRefresh: true },
    )
  }

  function keepPending(detail: string) {
    update({ activity: 'idle', detail, attention: snapshot.attention + 1 })
  }

  function reportBlockedBeforeSend(
    message: string,
    competenceKey: CompetenceMonthKey,
    source: ConcreteAnalyticsDataSource,
  ) {
    sequence += 1
    update({
      resolution: {
        id: sequence,
        tone: 'error',
        message,
        receipt: null,
        code: null,
        requiresFreshReview: false,
        competenceKey,
        source,
      },
    })
  }

  async function guard<T>(call: Promise<AnalyticsResult<T>>): Promise<AnalyticsResult<T>> {
    try {
      return await call
    } catch {
      return { ok: false, code: 'unknown', message: CLOSING_LOST_RESPONSE_DETAIL }
    }
  }

  function isDefinitiveRejection(code: AnalyticsErrorCode, isResend: boolean): boolean {
    if (isUncertainCode(code)) {
      return false
    }
    // No reenvio, perda de permissão ou registro não encontrado não provam que o primeiro envio falhou.
    return !(isResend && (code === 'forbidden' || code === 'not_found'))
  }

  async function send(attempt: PeriodClosingConfirmAttempt, isResend: boolean) {
    const key = attempt.input.idempotencyKey
    if (!service.confirmPeriodClosing) {
      keepPending('Operação de confirmação de fechamento indisponível neste serviço.')
      return
    }
    const res = await guard(service.confirmPeriodClosing(attempt.input))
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
    if (res.code === 'conflict' && isIdempotencyKeyConflict(res.message)) {
      keepPending(
        `${res.message} Verifique no servidor antes de qualquer outra ação: esta chave pode já ter gravado ou estar em andamento.`,
      )
      return
    }
    if (res.code === 'conflict') {
      resolve(
        key,
        {
          tone: 'error',
          message:
            'As evidências do mês de referência mudaram desde a conferência anterior (conflito). Nada foi gravado com esta confirmação; leia a evidência atualizada antes de confirmar novamente.',
          receipt: null,
          code: 'conflict',
          requiresFreshReview: true,
          competenceKey: attempt.competenceKey,
          source: attempt.input.source,
        },
        { wasConfirmed: false, shouldRefresh: true },
      )
      return
    }
    if (res.code === 'abandoned') {
      resolve(
        key,
        {
          tone: 'info',
          message:
            'Esta chave de fechamento já estava abandonada no servidor e não gravou nada. Faça uma nova conferência para tentar novamente.',
          receipt: null,
          code: 'abandoned',
          requiresFreshReview: true,
          competenceKey: attempt.competenceKey,
          source: attempt.input.source,
        },
        { wasConfirmed: false, shouldRefresh: true },
      )
      return
    }
    if (isDefinitiveRejection(res.code, isResend)) {
      resolve(
        key,
        {
          tone: 'error',
          message: `${res.message} Nada foi gravado.`,
          receipt: null,
          code: res.code,
          requiresFreshReview: res.code === 'validation',
          competenceKey: attempt.competenceKey,
          source: attempt.input.source,
        },
        { wasConfirmed: false, shouldRefresh: false },
      )
      return
    }
    keepPending(isUncertainCode(res.code) ? CLOSING_LOST_RESPONSE_DETAIL : res.message)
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
      const competenceKey = formatCompetenceMonthKey(
        attempt.input.competenceYear,
        attempt.input.competenceMonth,
      )
      const marker: PendingPeriodClosingCommandMarker = {
        commandType: BI01_CLOSING_COMMAND_TYPE,
        idempotencyKey: attempt.input.idempotencyKey,
        source: attempt.input.source,
        competenceKey,
        evidenceFingerprint: attempt.input.expectedEvidenceFingerprint.trim().toLowerCase(),
        startedAt: new Date().toISOString(),
      }
      // Nada sai do navegador antes de o marcador opaco estar gravado e relido.
      if (!savePendingPeriodClosingCommandMarker(userId, companyId, marker)) {
        reportBlockedBeforeSend(
          CLOSING_STORAGE_UNAVAILABLE_MESSAGE,
          competenceKey,
          attempt.input.source,
        )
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
      if (!service.checkPeriodClosingCommand) {
        keepPending('A consulta de reconciliação não está disponível neste ambiente.')
        return
      }
      update({ activity: 'checking', detail: null })
      const res = await guard(service.checkPeriodClosingCommand(companyId, key))
      if (!isCurrent(key)) {
        return
      }
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainCode(res.code)
            ? 'Não foi possível consultar o servidor agora. A tentativa continua pendente.'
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
              'A tentativa anterior já estava abandonada no servidor: ela não gravou nada. Uma nova confirmação exige nova conferência do mês de referência.',
            receipt: null,
            code: 'abandoned',
            requiresFreshReview: true,
            competenceKey: marker.competenceKey,
            source: marker.source,
          },
          { wasConfirmed: false, shouldRefresh: true },
        )
        return
      }
      keepPending(res.data.status === 'in_progress' ? CLOSING_IN_PROGRESS_DETAIL : CLOSING_NOT_FOUND_DETAIL)
    },

    async abandon() {
      const { marker, activity } = snapshot
      if (!marker || activity !== 'idle') {
        return
      }
      const key = marker.idempotencyKey
      if (!service.abandonPeriodClosingCommand) {
        keepPending('O abandono de tentativa pendente não está disponível neste ambiente.')
        return
      }
      update({ activity: 'abandoning', detail: null })
      const res = await guard(service.abandonPeriodClosingCommand(companyId, key))
      if (!isCurrent(key)) {
        return
      }
      if (!res.ok) {
        if (res.code === 'session_expired') {
          expireSession()
          return
        }
        keepPending(
          isUncertainCode(res.code)
            ? 'Não foi possível confirmar o abandono no servidor. A tentativa continua pendente.'
            : res.message,
        )
        return
      }
      if (res.data.outcome === 'completed') {
        // O fechamento já tinha sido concluído: abandonar não desfaz nada e o recibo prevalece.
        resolveReceipt(key, res.data.receipt, true)
        return
      }
      resolve(
        key,
        {
          tone: 'info',
          message:
            'Tentativa anterior abandonada no servidor: ela não gravou e não poderá mais gravar com esta chave. Uma nova confirmação exige nova conferência do mês de referência.',
          receipt: null,
          code: 'abandoned',
          requiresFreshReview: true,
          competenceKey: marker.competenceKey,
          source: marker.source,
        },
        { wasConfirmed: false, shouldRefresh: true },
      )
    },
  }
}

interface TrackedController {
  readonly scope: string
  readonly controller: PendingPeriodClosingController
}

const controllers = new WeakMap<AnalyticsService, Map<string, PendingPeriodClosingController>>()
const activeControllers = new Set<TrackedController>()

export function getPendingPeriodClosingController(
  service: AnalyticsService,
  userId: string,
  companyId: string,
): PendingPeriodClosingController {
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
    activeControllers.add({ scope, controller })
  }
  controller.sync()
  return controller
}

export function resetAllPendingPeriodClosingControllers(): void {
  for (const entry of activeControllers) {
    entry.controller.reset()
  }
}

/**
 * Troca de usuário ou empresa na mesma aba: mantém apenas os marcadores do par ativo
 * e limpa controladores em memória de outros escopos.
 */
export function clearPendingPeriodClosingMarkersOutsideScope(
  userId: string,
  companyId: string,
): void {
  const keepScope = `${userId}:${companyId}`
  clearPendingPeriodClosingCommandMarkersExcept(userId, companyId)
  for (const entry of activeControllers) {
    if (entry.scope !== keepScope) {
      entry.controller.reset()
    }
  }
}

/**
 * Limpeza completa de sessão para ligação no `src/App.tsx` (ao sair, expirar sessão ou trocar contexto):
 * remove todos os marcadores opacos de fechamento mensal do `sessionStorage` e reinicia todos os
 * controladores em memória.
 */
export function clearAllPendingPeriodClosingSessionState(): void {
  clearAllPendingPeriodClosingCommandMarkers()
  resetAllPendingPeriodClosingControllers()
}
