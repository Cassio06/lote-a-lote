import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ConfirmMigrationBatchResult,
  MigrationBatchListResult,
  MigrationConfirmationErrorCode,
  MigrationConfirmationService,
  MigrationServiceResult,
} from '../../migration'
import { HISTORY_PAGE_SIZE, lastPageOffset } from './historyModel'

export interface HistoryFailure {
  readonly code: MigrationConfirmationErrorCode
  readonly message: string
}

/** Estado de uma consulta: `loading` enquanto a chave pedida ainda não foi respondida. */
export type HistoryQuery<T> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly previous: T | null }
  | { readonly status: 'ready'; readonly data: T }
  | { readonly status: 'error'; readonly failure: HistoryFailure; readonly previous: T | null }

interface Settled<T> {
  readonly key: string
  readonly outcome: { readonly ok: true; readonly data: T } | { readonly ok: false; readonly failure: HistoryFailure }
}

const UNREACHABLE: HistoryFailure = {
  code: 'unknown',
  message: 'Não foi possível consultar o histórico agora. Tente de novo em instantes.',
}

async function settle<T>(call: () => Promise<MigrationServiceResult<T>>): Promise<Settled<T>['outcome']> {
  try {
    const result = await call()
    return result.ok
      ? { ok: true, data: result.data }
      : { ok: false, failure: { code: result.code, message: result.message } }
  } catch {
    return { ok: false, failure: UNREACHABLE }
  }
}

/** Mantém a função mais recente sem recriar o efeito que a usa. */
function useLatest<T>(value: T) {
  const ref = useRef(value)
  useEffect(() => {
    ref.current = value
  })
  return ref
}

interface HistoryScope {
  readonly service: MigrationConfirmationService | null
  readonly companyId: string
  readonly onSessionExpired?: () => void
}

/**
 * Lista paginada de lotes. A resposta só vale para a consulta que a pediu: trocar de empresa, de
 * página ou de serviço, atualizar ou desmontar descarta qualquer resultado que chegue depois.
 */
export function useBatchList({
  service,
  companyId,
  refreshKey,
  onSessionExpired,
}: HistoryScope & { readonly refreshKey: number }) {
  const [offset, setOffset] = useState(0)
  const [retryTick, setRetryTick] = useState(0)
  const [settled, setSettled] = useState<Settled<MigrationBatchListResult> | null>(null)
  const expiredRef = useLatest(onSessionExpired)

  const key = `${companyId}|${offset}|${refreshKey}|${retryTick}`

  useEffect(() => {
    if (!service) {
      return
    }
    let cancelled = false
    void settle(() => service.listImportBatches(companyId, { limit: HISTORY_PAGE_SIZE, offset })).then((outcome) => {
      if (cancelled) {
        return
      }
      if (outcome.ok) {
        if (outcome.data.companyId !== companyId) {
          setSettled({
            key,
            outcome: {
              ok: false,
              failure: {
                code: 'forbidden',
                message: 'O servidor devolveu o histórico de outra empresa. Nada foi exibido.',
              },
            },
          })
          return
        }
        if (outcome.data.items.length === 0 && outcome.data.totalCount > 0 && offset > 0) {
          // A lista encolheu e a página pedida deixou de existir: volta para a última página real.
          setOffset(lastPageOffset(outcome.data.totalCount, HISTORY_PAGE_SIZE))
          return
        }
      } else if (outcome.failure.code === 'session_expired') {
        expiredRef.current?.()
      }
      setSettled({ key, outcome })
    })
    return () => {
      cancelled = true
    }
  }, [companyId, expiredRef, key, offset, service])

  const current = settled?.key === key ? settled : null
  const previous = settled?.outcome.ok ? settled.outcome.data : null
  let query: HistoryQuery<MigrationBatchListResult>
  if (!service) {
    query = { status: 'idle' }
  } else if (!current) {
    query = { status: 'loading', previous: previous?.companyId === companyId ? previous : null }
  } else if (current.outcome.ok) {
    query = { status: 'ready', data: current.outcome.data }
  } else {
    query = {
      status: 'error',
      failure: current.outcome.failure,
      previous: previous?.companyId === companyId ? previous : null,
    }
  }

  const goToOffset = useCallback((next: number) => setOffset(Math.max(0, next)), [])
  const retry = useCallback(() => setRetryTick((value) => value + 1), [])
  return { query, offset, goToOffset, retry }
}

/**
 * Detalhe de um lote. Sem `batchId` não há consulta; ao fechar ou trocar o lote, a resposta
 * pendente é descartada. O lote devolvido precisa ser o pedido, da empresa atual.
 */
export function useBatchDetail({
  service,
  companyId,
  batchId,
  onSessionExpired,
}: HistoryScope & { readonly batchId: string | null }) {
  const [retryTick, setRetryTick] = useState(0)
  const [settled, setSettled] = useState<Settled<ConfirmMigrationBatchResult> | null>(null)
  const expiredRef = useLatest(onSessionExpired)

  const key = `${companyId}|${batchId ?? ''}|${retryTick}`

  useEffect(() => {
    if (!service || batchId === null) {
      return
    }
    let cancelled = false
    void settle(async () => {
      const result = await service.getImportBatchDetail(companyId, batchId)
      return result.ok ? { ok: true as const, data: result.data.batch } : result
    }).then((outcome) => {
      if (cancelled) {
        return
      }
      if (outcome.ok && (outcome.data.companyId !== companyId || outcome.data.batchId !== batchId)) {
        setSettled({
          key,
          outcome: {
            ok: false,
            failure: {
              code: 'forbidden',
              message: 'O servidor devolveu outro lote que não o pedido. Nada foi exibido.',
            },
          },
        })
        return
      }
      if (!outcome.ok && outcome.failure.code === 'session_expired') {
        expiredRef.current?.()
      }
      setSettled({ key, outcome })
    })
    return () => {
      cancelled = true
    }
  }, [batchId, companyId, expiredRef, key, service])

  const current = settled?.key === key ? settled : null
  let query: HistoryQuery<ConfirmMigrationBatchResult>
  if (!service || batchId === null) {
    query = { status: 'idle' }
  } else if (!current) {
    query = { status: 'loading', previous: null }
  } else if (current.outcome.ok) {
    query = { status: 'ready', data: current.outcome.data }
  } else {
    query = { status: 'error', failure: current.outcome.failure, previous: null }
  }

  const retry = useCallback(() => setRetryTick((value) => value + 1), [])
  return { query, retry }
}
