import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAllPendingReservationCommandMarkers,
  clearPendingReservationCommandMarker,
  loadPendingReservationCommandMarker,
  loadPendingReservationCommandMarkers,
  savePendingReservationCommandMarker,
  type PendingReservationCommandMarker,
} from './pendingReservationCommandStorage'

describe('NEG-01 · Armazenamento de marcadores opacos de reservas', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
  })

  it('persiste apenas campos opacos escopados por (userId, companyId) sem vazar payload financeiro', () => {
    const markerWithExtra = {
      commandType: 'record_reservation_payment',
      idempotencyKey: 'neg01-pay-1',
      reservationId: 'res-1',
      startedAt: '2026-12-11T15:00:00.000Z',
      amountCents: 50000,
      customerName: 'Cliente Sensível',
    } as unknown as PendingReservationCommandMarker

    expect(savePendingReservationCommandMarker('user-a', 'comp-1', markerWithExtra)).toBe(true)

    const raw = window.sessionStorage.getItem('hm.neg01.pending-command.v1:user-a:comp-1')
    expect(raw).toBeTruthy()
    expect(raw).not.toContain('50000')
    expect(raw).not.toContain('Cliente Sensível')

    expect(loadPendingReservationCommandMarker('user-a', 'comp-1')?.idempotencyKey).toBe(
      'neg01-pay-1',
    )
    expect(loadPendingReservationCommandMarker('user-b', 'comp-1')).toBeNull()
    expect(loadPendingReservationCommandMarker('user-a', 'comp-2')).toBeNull()
  })

  it('mantém múltiplos marcadores simultâneos e limpa somente o escopo resolvido', () => {
    expect(
      savePendingReservationCommandMarker('user-a', 'comp-1', {
        commandType: 'create_reservation',
        idempotencyKey: 'neg01-create-1',
        startedAt: '2026-12-11T15:00:00.000Z',
      }),
    ).toBe(true)
    expect(
      savePendingReservationCommandMarker('user-a', 'comp-1', {
        commandType: 'record_reservation_refund',
        idempotencyKey: 'neg01-refund-2',
        reservationId: 'res-2',
        startedAt: '2026-12-11T15:01:00.000Z',
      }),
    ).toBe(true)

    expect(loadPendingReservationCommandMarkers('user-a', 'comp-1')).toHaveLength(2)

    clearPendingReservationCommandMarker('user-a', 'comp-1', {
      commandType: 'create_reservation',
      idempotencyKey: 'neg01-create-1',
    })

    const remaining = loadPendingReservationCommandMarkers('user-a', 'comp-1')
    expect(remaining).toHaveLength(1)
    expect(remaining[0]?.idempotencyKey).toBe('neg01-refund-2')

    clearAllPendingReservationCommandMarkers()
    expect(loadPendingReservationCommandMarkers('user-a', 'comp-1')).toHaveLength(0)
  })

  it('retorna false quando sessionStorage lança erro ao gravar', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      const saved = savePendingReservationCommandMarker('user-a', 'comp-1', {
        commandType: 'close_reservation',
        idempotencyKey: 'neg01-close-1',
        reservationId: 'res-1',
        startedAt: '2026-12-11T15:02:00.000Z',
      })
      expect(saved).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})
