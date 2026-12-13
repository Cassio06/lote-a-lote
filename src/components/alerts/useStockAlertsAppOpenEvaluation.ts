/**
 * Verificação de alertas ao abrir o app (RF-09, D-08): executa `evaluateOnAppOpen({ trigger: 'app_open' })`
 * uma vez por serviço, usuário e empresa, independentemente de a tela de alertas estar aberta. O
 * resultado alimenta o contador da navegação e pode ser repassado à seção, que então não repete a
 * verificação. Novas verificações (atualizar, mudança de política) chegam por `applyResult`.
 *
 * Quem monta o hook cuida do ciclo da sessão: ao sair, chame `resetStockAlertsAppOpenEvaluations()`
 * ou troque `userId`/`companyId`, o que descarta o resultado anterior.
 */
import { useCallback, useEffect, useState } from 'react'
import type {
  EvaluateStockAlertsOnOpenResult,
  StockAlertResult,
  StockAlertServiceErrorCode,
  StockAlertsService,
} from '../../alerts'

export type AppOpenEvaluationStatus = 'idle' | 'running' | 'done' | 'error'

export interface AppOpenEvaluationState {
  readonly status: AppOpenEvaluationStatus
  /** Última verificação conhecida (abertura, atualização manual ou mudança de política). */
  readonly result: EvaluateStockAlertsOnOpenResult | null
  readonly errorCode: StockAlertServiceErrorCode | null
  readonly errorMessage: string | null
  /** Chave da empresa e do usuário a que o estado pertence, para o chamador descartar estado antigo. */
  readonly scope: string | null
}

export interface UseStockAlertsAppOpenEvaluationOptions {
  readonly service: StockAlertsService | null
  readonly companyId: string | null
  readonly userId: string | null
  /** Desligado, o hook não faz nenhuma chamada (por exemplo, antes de a sessão estar pronta). */
  readonly enabled?: boolean
  readonly onSessionExpired?: () => void
}

export interface UseStockAlertsAppOpenEvaluation extends AppOpenEvaluationState {
  /** Repete a verificação de abertura depois de uma falha. */
  readonly retry: () => void
  /** Registra uma verificação feita em outro lugar (seção de alertas) para manter os contadores em dia. */
  readonly applyResult: (result: EvaluateStockAlertsOnOpenResult) => void
  /** Acompanha as contagens da fila (ler, adiar, resolver) sem inventar uma verificação nova. */
  readonly applyCounts: (counts: AppOpenEvaluationCounts) => void
}

export interface AppOpenEvaluationCounts {
  readonly actionableCount: number
  readonly unreadCount: number
  readonly suspendedCount: number
}

const IDLE: AppOpenEvaluationState = { status: 'idle', result: null, errorCode: null, errorMessage: null, scope: null }

/** Uma verificação de abertura por serviço e escopo: duas montagens seguidas compartilham a mesma chamada. */
const inFlight = new WeakMap<StockAlertsService, Map<string, Promise<StockAlertResult<EvaluateStockAlertsOnOpenResult>>>>()

export function resetStockAlertsAppOpenEvaluations(service?: StockAlertsService): void {
  if (service) inFlight.delete(service)
  // Sem argumento não há como enumerar um WeakMap: cada serviço novo já começa vazio.
}

function scopeKey(userId: string, companyId: string): string {
  return `${userId}:${companyId}`
}

function runOnce(
  service: StockAlertsService,
  companyId: string,
  key: string,
): Promise<StockAlertResult<EvaluateStockAlertsOnOpenResult>> {
  let perService = inFlight.get(service)
  if (!perService) {
    perService = new Map()
    inFlight.set(service, perService)
  }
  const existing = perService.get(key)
  if (existing) return existing
  const promise = service.evaluateOnAppOpen({ companyId, trigger: 'app_open' }).then(
    (result) => {
      // Só a verificação bem-sucedida fica registrada: uma falha pode ser repetida.
      if (!result.ok) perService.delete(key)
      return result
    },
    (error: unknown) => {
      perService.delete(key)
      throw error
    },
  )
  perService.set(key, promise)
  return promise
}

export function useStockAlertsAppOpenEvaluation({
  service,
  companyId,
  userId,
  enabled = true,
  onSessionExpired,
}: UseStockAlertsAppOpenEvaluationOptions): UseStockAlertsAppOpenEvaluation {
  const [state, setState] = useState<AppOpenEvaluationState>(IDLE)
  const [attempt, setAttempt] = useState(0)
  const scope = userId && companyId ? scopeKey(userId, companyId) : null
  const active = enabled && service !== null && scope !== null

  useEffect(() => {
    if (!active || !service || !companyId || !scope) return
    let current = true
    const run = async () => {
      try {
        const result = await runOnce(service, companyId, scope)
        if (!current) return
        if (result.ok) {
          setState((previous) => ({
            status: 'done',
            // Uma verificação mais recente aplicada em outro lugar não é sobrescrita pela da abertura.
            result:
              previous.scope === scope && previous.result && previous.result.evaluatedAt > result.data.evaluatedAt
                ? previous.result
                : result.data,
            errorCode: null,
            errorMessage: null,
            scope,
          }))
          return
        }
        if (result.code === 'session_expired') onSessionExpired?.()
        setState({ status: 'error', result: null, errorCode: result.code, errorMessage: result.message, scope })
      } catch {
        if (!current) return
        setState({
          status: 'error',
          result: null,
          errorCode: 'network',
          errorMessage: 'Não foi possível verificar os alertas agora.',
          scope,
        })
      }
    }
    void run()
    return () => {
      current = false
    }
  }, [active, service, companyId, scope, attempt, onSessionExpired])

  const retry = useCallback(() => {
    // Uma nova tentativa depois de falha precisa de uma chamada nova e de um estado sem o erro anterior.
    setState((previous) => ({ ...IDLE, scope: previous.scope }))
    setAttempt((previous) => previous + 1)
  }, [])
  // Um chamador antigo (seção de outra sessão) só enxerga o escopo em que nasceu: se a sessão já é outra, a
  // resposta atrasada é descartada e nunca altera o contador do escopo atual.
  const applyResult = useCallback(
    (result: EvaluateStockAlertsOnOpenResult) => {
      if (!scope) return
      setState((previous) =>
        previous.scope !== null && previous.scope !== scope
          ? previous
          : { status: 'done', result, errorCode: null, errorMessage: null, scope },
      )
    },
    [scope],
  )
  const applyCounts = useCallback(
    (counts: AppOpenEvaluationCounts) => {
      setState((previous) => {
        if (previous.scope !== scope || !previous.result) return previous
        const current = previous.result
        if (
          current.actionableCount === counts.actionableCount &&
          current.unreadCount === counts.unreadCount &&
          current.suspendedCount === counts.suspendedCount
        ) {
          return previous
        }
        return { ...previous, result: { ...current, ...counts } }
      })
    },
    [scope],
  )

  // Ao sair ou trocar de usuário/empresa, o resultado anterior é descartado de vez (inclusive ao voltar ao mesmo escopo).
  if (state.scope !== null && state.scope !== scope) setState(IDLE)
  const visible = state.scope === scope ? state : IDLE
  // Ativo e sem resposta ainda conta como verificando: a primeira renderização não libera a lista antes da hora.
  const status: AppOpenEvaluationStatus = !active ? 'idle' : visible.status === 'idle' ? 'running' : visible.status
  return { ...visible, status, retry, applyResult, applyCounts }
}
