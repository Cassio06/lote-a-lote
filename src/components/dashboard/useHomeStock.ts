import { useCallback, useEffect, useState } from 'react'
import { DEFAULT_INVENTORY_QUERY } from '../../domain/inventory'
import type { InventoryListItem, InventoryService } from '../../inventory/types'
import { AGE_RANGES, stockAgeRange } from './homeModel'

interface HomeStockData {
  readonly businessDate: string
  readonly counts: readonly number[]
  readonly ageUnavailable: number
  readonly stalledItems: readonly InventoryListItem[]
}

export interface StockAttention {
  readonly pendingInspection: number | null
  readonly missingPrice: number | null
}

interface StockRequest {
  readonly scope: string
  readonly service: InventoryService
  readonly revision: number
  readonly data: HomeStockData | null
}

export function useHomeStock({
  scope, companyId, service, revision, onSessionExpired,
}: {
  scope: string | null
  companyId: string | null
  service: InventoryService | null
  revision: number
  onSessionExpired: () => void
}) {
  const [load, setLoad] = useState<StockRequest | null>(null)
  const readAttention = useCallback(async (signal: AbortSignal): Promise<StockAttention | null> => {
    if (!scope || !companyId || !service) return null
    const [inspection, missingPrice] = await Promise.allSettled([
      service.queryInventory(companyId, { ...DEFAULT_INVENTORY_QUERY, status: 'pending_inspection' }, 1),
      service.queryInventory(companyId, { ...DEFAULT_INVENTORY_QUERY, status: 'physical', priceMode: 'missing' }, 1),
    ])
    if (signal.aborted) return null
    if ([inspection, missingPrice].some((result) =>
      result.status === 'fulfilled' && !result.value.ok && result.value.code === 'session_expired',
    )) {
      onSessionExpired()
      return null
    }
    return {
      pendingInspection: inspection.status === 'fulfilled' && inspection.value.ok ? inspection.value.data.filtered.total : null,
      missingPrice: missingPrice.status === 'fulfilled' && missingPrice.value.ok ? missingPrice.value.data.filtered.total : null,
    }
  }, [companyId, onSessionExpired, scope, service])
  useEffect(() => {
    if (!scope || !companyId || !service) return
    let cancelled = false
    const finish = (data: HomeStockData | null) => {
      if (!cancelled) setLoad({ scope, service, revision, data })
    }
    const physical = { ...DEFAULT_INVENTORY_QUERY, status: 'physical', sort: 'entry_asc' } as const
    const requests = AGE_RANGES.map(({ min, max }) =>
      service.queryInventory(companyId, {
        ...physical, ageMode: 'range', ageMinDays: min, ageMaxDays: max,
      }, min >= 31 ? 3 : 1),
    )
    requests.push(service.queryInventory(companyId, { ...physical, ageMode: 'unavailable' }, 1))
    void Promise.all(requests).then((results) => {
      if (cancelled) return
      if (results.some((result) => !result.ok && result.code === 'session_expired')) {
        finish(null)
        onSessionExpired()
        return
      }
      const pages = results.flatMap((result) => result.ok ? [result.data] : [])
      const first = pages[0]
      const unavailable = pages[AGE_RANGES.length]
      if (!first || !unavailable || pages.length !== requests.length || pages.some((page) => page.businessDate !== first.businessDate)) {
        finish(null)
        return
      }
      const stalledItems = pages.slice(2, AGE_RANGES.length).reverse().flatMap((page) => page.items)
        .filter(({ ageDays }) => (stockAgeRange(ageDays)?.min ?? 0) >= 31).slice(0, 3)
      finish({
        businessDate: first.businessDate,
        counts: pages.slice(0, AGE_RANGES.length).map((page) => page.filtered.physical),
        ageUnavailable: unavailable.filtered.physical,
        stalledItems,
      })
    }).catch(() => finish(null))
    return () => { cancelled = true }
  }, [companyId, onSessionExpired, revision, scope, service])

  if (!scope || !companyId || !service) return { status: 'unsupported' } as const
  if (load?.scope !== scope || load.service !== service || load.revision !== revision) return { status: 'loading', readAttention } as const
  if (!load.data) return { status: 'unavailable', readAttention } as const
  return { status: 'ready', ...load.data, readAttention } as const
}

export type HomeStock = ReturnType<typeof useHomeStock>
