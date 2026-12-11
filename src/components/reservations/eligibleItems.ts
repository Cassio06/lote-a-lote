import type {
  EligibleReservationItemsByIdsResult,
  ReservationResult,
  ReservationsService,
} from '../../reservations/types'

/** Máximo de IDs distintos que o servidor aceita por consulta. */
const IDS_PER_LOOKUP = 100

/**
 * Consulta pontual das unidades por ID, na ordem pedida, em lotes do tamanho aceito.
 * Qualquer falha devolve o erro inteiro: um lote não consultado nunca vira "indisponível".
 */
export async function lookupEligibleItems(
  service: ReservationsService,
  companyId: string,
  itemIds: readonly string[],
): Promise<ReservationResult<EligibleReservationItemsByIdsResult>> {
  const ids = [...new Set(itemIds)]
  const items: EligibleReservationItemsByIdsResult['items'][number][] = []
  const unavailableItemIds: string[] = []
  let start = 0
  for (;;) {
    const res = await service.getEligibleItemsByIds(
      companyId,
      ids.slice(start, start + IDS_PER_LOOKUP),
    )
    if (!res.ok) {
      return res
    }
    items.push(...res.data.items)
    unavailableItemIds.push(...res.data.unavailableItemIds)
    start += IDS_PER_LOOKUP
    if (start >= ids.length) {
      const { businessDate, timezone } = res.data
      return { ok: true, data: { businessDate, timezone, items, unavailableItemIds } }
    }
  }
}
