import { MAX_RESERVATION_PAGE_SIZE } from '../../domain/reservations'
import type { ReservationsService } from '../../reservations/types'
import { addDaysToBusinessDate } from '../alerts/alertsModel'
import { isOpenThrough } from '../reservations/reservationListQuery'

export type TodayReservationFilter =
  | { readonly status: 'expired_pending' }
  | { readonly status: 'open'; readonly expiresThrough: string }

export async function readTodayReservations(
  service: Pick<ReservationsService, 'listReservations'>,
  companyId: string,
  signal: AbortSignal,
) {
  let firstDate: string | undefined
  let expiresThrough = ''
  let dueSoon = 0
  for (let page = 0; !signal.aborted; page += 1) {
    const result = await service.listReservations(companyId, {
      status: 'open',
      limit: MAX_RESERVATION_PAGE_SIZE,
      page,
    })
    if (!result.ok) return result
    const { data } = result
    if (data.companyId !== companyId || (firstDate && data.businessDate !== firstDate)) return null
    if (!firstDate) {
      firstDate = data.businessDate
      expiresThrough = addDaysToBusinessDate(firstDate, 3)
    }
    dueSoon += data.items.filter((item) => isOpenThrough(item, data.businessDate, expiresThrough)).length
    if (!data.hasMore) {
      return { ok: true, data: { dueSoon, expiresThrough, expired: data.totals.expiredPendingCount } } as const
    }
  }
  return null
}
