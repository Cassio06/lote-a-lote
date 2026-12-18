import { useEffect, useState } from 'react'
import type { Bi03AnalyticsService, LotProfitEntry } from '../../analytics'

export type LotRecoveryState =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly entries: ReadonlyMap<string, LotProfitEntry> }

type Settled = { readonly service: Bi03AnalyticsService; readonly companyId: string; readonly state: LotRecoveryState }

/**
 * Uma única leitura do BI-03 para a tela inteira; a lista aparece sem esperar por ela.
 * `service` indefinido desliga o recurso (devolve `null`); `null` com `serviceLoading` espera o serviço.
 */
export function useLotRecovery(
  service: Bi03AnalyticsService | null | undefined,
  serviceLoading: boolean,
  companyId: string,
): LotRecoveryState | null {
  const [settled, setSettled] = useState<Settled | null>(null)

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
      if (active) setSettled({ service, companyId, state })
    })()
    return () => { active = false }
  }, [service, companyId])

  if (service === undefined) return null
  if (service === null) return serviceLoading ? { status: 'loading' } : { status: 'error' }
  return settled?.service === service && settled.companyId === companyId ? settled.state : { status: 'loading' }
}
