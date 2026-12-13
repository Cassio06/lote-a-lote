import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearPendingSaleAdjustmentCommandMarker,
  clearPendingSaleAdjustmentCommandMarkersForUser,
  loadPendingSaleAdjustmentCommandMarkers,
  savePendingSaleAdjustmentCommandMarker,
} from './pendingSaleAdjustmentCommandStorage'

describe('NEG-04 · pendingSaleAdjustmentCommandStorage', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
  })

  it('persiste, filtra e limpa marcadores opacos para ajuste, reembolso e recuperação de encargo', () => {
    expect(
      savePendingSaleAdjustmentCommandMarker('user-1', 'comp-1', {
        commandType: 'record_sale_adjustment',
        idempotencyKey: 'neg04-adj-1',
        saleId: 'sale-99',
        startedAt: '2026-12-11T18:00:00Z',
      }),
    ).toBe(true)
    expect(
      savePendingSaleAdjustmentCommandMarker('user-1', 'comp-1', {
        commandType: 'record_sale_refund',
        idempotencyKey: 'neg04-ref-1',
        saleId: 'sale-99',
        startedAt: '2026-12-11T18:01:00Z',
      }),
    ).toBe(true)
    expect(
      savePendingSaleAdjustmentCommandMarker('user-1', 'comp-1', {
        commandType: 'record_sale_charge_recovery',
        idempotencyKey: 'neg04-rec-1',
        saleId: 'sale-100',
        startedAt: '2026-12-11T18:02:00Z',
      }),
    ).toBe(true)

    const sale99 = loadPendingSaleAdjustmentCommandMarkers('user-1', 'comp-1', {
      saleId: 'sale-99',
    })
    expect(sale99.map((m) => m.commandType)).toEqual([
      'record_sale_adjustment',
      'record_sale_refund',
    ])

    clearPendingSaleAdjustmentCommandMarker('user-1', 'comp-1', {
      idempotencyKey: 'neg04-adj-1',
    })
    expect(
      loadPendingSaleAdjustmentCommandMarkers('user-1', 'comp-1', { saleId: 'sale-99' }),
    ).toHaveLength(1)

    clearPendingSaleAdjustmentCommandMarkersForUser('user-1')
    expect(loadPendingSaleAdjustmentCommandMarkers('user-1', 'comp-1')).toEqual([])
  })
})
