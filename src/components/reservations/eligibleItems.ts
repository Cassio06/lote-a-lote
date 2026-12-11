import type { InventoryListItem } from '../../inventory/types'
import type { ReservationErrorCode, ReservationsService } from '../../reservations/types'

const LOOKUP_PAGE_SIZE = 100
const LOOKUP_MAX_PAGES = 20

export type EligibleLookup =
  | {
      readonly ok: true
      readonly found: ReadonlyMap<string, InventoryListItem>
      /** `false` quando a busca parou antes do fim da lista de disponíveis. */
      readonly complete: boolean
      readonly businessDate: string
    }
  | { readonly ok: false; readonly code: ReservationErrorCode; readonly message: string }

/**
 * Localiza unidades pelo ID entre as disponíveis. O contrato não consulta por ID,
 * então percorre as páginas até achar todas ou acabar a lista.
 */
export async function lookupEligibleItems(
  service: ReservationsService,
  companyId: string,
  ids: readonly string[],
): Promise<EligibleLookup> {
  const wanted = new Set(ids)
  const found = new Map<string, InventoryListItem>()
  for (let page = 0; ; page += 1) {
    const res = await service.queryEligibleItems(companyId, { page, limit: LOOKUP_PAGE_SIZE })
    if (!res.ok) {
      return { ok: false, code: res.code, message: res.message }
    }
    for (const row of res.data.items) {
      if (wanted.has(row.item.id)) {
        found.set(row.item.id, row)
      }
    }
    const complete = found.size === wanted.size || !res.data.hasMore
    if (complete || page + 1 >= LOOKUP_MAX_PAGES) {
      return { ok: true, found, complete, businessDate: res.data.businessDate }
    }
  }
}
