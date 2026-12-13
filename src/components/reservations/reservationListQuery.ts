import { MAX_RESERVATION_PAGE_SIZE, type ReservationListQuery } from '../../domain/reservations'
import type { ReservationsService, ReservationSummary } from '../../reservations/types'

export type ReservationScreenQuery = ReservationListQuery & { readonly expiresThrough?: string }

export function isOpenThrough(reservation: ReservationSummary, businessDate: string, expiresThrough: string) {
  return reservation.displayState === 'open' &&
    reservation.expiresOn >= businessDate && reservation.expiresOn <= expiresThrough
}

export async function readReservationList(
  service: Pick<ReservationsService, 'listReservations'>,
  companyId: string,
  { expiresThrough, ...query }: ReservationScreenQuery,
  signal: AbortSignal,
) {
  if (!expiresThrough) return service.listReservations(companyId, query)

  const items: ReservationSummary[] = []
  let businessDate: string | undefined
  for (let page = 0; !signal.aborted; page += 1) {
    const result = await service.listReservations(companyId, { ...query, limit: MAX_RESERVATION_PAGE_SIZE, page })
    if (signal.aborted || !result.ok) return result
    const { data } = result
    if (data.companyId !== companyId || (businessDate && data.businessDate !== businessDate)) {
      return { ok: false, code: 'list_changed', message: 'A lista mudou durante a consulta. Tente novamente.' } as const
    }
    businessDate = data.businessDate
    items.push(...data.items.filter((item) => isOpenThrough(item, data.businessDate, expiresThrough)))
    if (!data.hasMore) {
      const offset = query.page * query.limit
      return {
        ok: true,
        data: {
          ...data,
          items: items.slice(offset, offset + query.limit),
          offset,
          limit: query.limit,
          filteredTotalCount: items.length,
          hasMore: offset + query.limit < items.length,
        },
      } as const
    }
  }
  return null
}
