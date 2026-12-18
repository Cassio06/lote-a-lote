import { useCallback, useEffect, useState } from 'react'
import type { Bi03AnalyticsService, LotProfitEntry } from '../../analytics'

export type LotRecoveryState =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly entries: ReadonlyMap<string, LotProfitEntry> }

type Settled = {
  readonly service: Bi03AnalyticsService
  readonly companyId: string
  readonly revision: number
  readonly state: LotRecoveryState
}

/**
 * Compartilha a leitura do BI-03 entre lista e detalhe. Refresh invalida a leitura anterior.
 */
export function useLotRecovery(
  service: Bi03AnalyticsService | null | undefined,
  serviceLoading: boolean,
  companyId: string,
) {
  const [settled, setSettled] = useState<Settled | null>(null)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(previous => previous + 1), [])

  useEffect(() => {
    if (!service) return
    let active = true
    void (async () => {
      let state: LotRecoveryState = { status: 'error' }
      try {
        const result = await service.queryPerformance(companyId)
        if (result.ok && result.data.companyId === companyId) {
          const entries = new Map<string, LotProfitEntry>()
          for (const entry of result.data.lotProfit.entries) {
            if (entry.kind === 'acquisition') entries.set(entry.id, entry)
          }
          state = { status: 'ready', entries }
        }
      } catch {
        // Falha de leitura vira "indisponível"; a lista segue funcionando.
      }
      if (active) setSettled({ service, companyId, revision, state })
    })()
    return () => { active = false }
  }, [service, companyId, revision])

  let state: LotRecoveryState | null = { status: 'loading' }
  if (service === undefined) state = null
  else if (service === null && !serviceLoading) state = { status: 'error' }
  else if (settled?.service === service && settled.companyId === companyId && settled.revision === revision) {
    state = settled.state
  }
  return { state, refresh }
}
