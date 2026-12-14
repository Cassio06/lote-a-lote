import { useCallback, useEffect, useRef, useState } from 'react'
import type { AnalyticsResult, Bi04DashboardService, Bi04MonthlyProfitRead, Bi04MonthlyProfitReport } from '../../analytics'

export type MonthlyProfitState =
  | { readonly status: 'unsupported' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly report: Bi04MonthlyProfitReport; readonly refreshing: boolean }
  | { readonly status: 'no_opening' }
  | { readonly status: 'error'; readonly message: string }

type Settled =
  | { readonly status: 'ready'; readonly report: Bi04MonthlyProfitReport }
  | { readonly status: 'no_opening' }
  | { readonly status: 'error'; readonly message: string }

interface Stored {
  readonly service: Bi04DashboardService
  readonly companyId: string
  readonly token: string
  readonly settled: Settled
}

const UNEXPECTED = 'Não foi possível ler o lucro de todos os meses.'

/**
 * Lê o lucro de cada mês uma vez por carga: de novo só com o botão Atualizar ou "Tentar novamente".
 * Trocar de empresa ou de serviço cancela a leitura e descarta resposta atrasada.
 */
export function useMonthlyProfit({ service, companyId, reloadToken, onSessionExpired }: {
  readonly service: Bi04DashboardService
  readonly companyId: string
  readonly reloadToken: number
  readonly onSessionExpired: () => void
}): { readonly state: MonthlyProfitState; readonly retry: () => void } {
  const [retries, setRetries] = useState(0)
  const [stored, setStored] = useState<Stored | null>(null)
  const expired = useRef(onSessionExpired)
  const supported = typeof service.queryMonthlyProfit === 'function'
  const token = `${reloadToken}:${retries}`

  useEffect(() => {
    expired.current = onSessionExpired
  }, [onSessionExpired])

  useEffect(() => {
    if (!service.queryMonthlyProfit) return
    const request = new AbortController()
    void (async () => {
      let result: AnalyticsResult<Bi04MonthlyProfitRead>
      try {
        result = await service.queryMonthlyProfit!(companyId, request.signal)
      } catch {
        result = { ok: false, code: 'unknown', message: UNEXPECTED }
      }
      if (request.signal.aborted) return
      let settled: Settled
      if (!result.ok) {
        if (result.code === 'session_expired') expired.current()
        settled = { status: 'error', message: UNEXPECTED }
      } else if (result.data.status === 'ready' && result.data.report.companyId !== companyId) {
        settled = { status: 'error', message: UNEXPECTED }
      } else if (result.data.status === 'ready') {
        settled = { status: 'ready', report: result.data.report }
      } else if (result.data.status === 'no_opening') {
        settled = { status: 'no_opening' }
      } else {
        settled = { status: 'error', message: UNEXPECTED }
      }
      setStored({ service, companyId, token, settled })
    })()
    return () => request.abort()
  }, [companyId, service, token])

  const retry = useCallback(() => setRetries((previous) => previous + 1), [])
  if (!supported) return { state: { status: 'unsupported' }, retry }
  const sameScope = stored?.service === service && stored.companyId === companyId
  if (!stored || !sameScope) return { state: { status: 'loading' }, retry }
  if (stored.token !== token) {
    return {
      state: stored.settled.status === 'ready'
        ? { status: 'ready', report: stored.settled.report, refreshing: true }
        : { status: 'loading' },
      retry,
    }
  }
  return {
    state: stored.settled.status === 'ready'
      ? { status: 'ready', report: stored.settled.report, refreshing: false }
      : stored.settled,
    retry,
  }
}
