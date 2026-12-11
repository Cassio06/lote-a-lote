import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAllPendingSaleCommandMarkers,
  clearPendingSaleCommandMarker,
  clearPendingSaleCommandMarkersForUser,
  loadPendingSaleCommandMarker,
  loadPendingSaleCommandMarkers,
  savePendingSaleCommandMarker,
  type PendingSaleCommandMarker,
} from './pendingSaleCommandStorage'

describe('NEG-02 · Armazenamento de marcadores opacos de vendas', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
  })

  it('persiste apenas campos opacos escopados por (userId, companyId) sem vazar payload financeiro', () => {
    const markerWithExtra = {
      commandType: 'record_sale_receipt',
      idempotencyKey: 'neg02-receipt-1',
      saleId: 'sale-1',
      reservationId: null,
      startedAt: '2026-12-11T15:30:00.000Z',
      grossAmountCents: 90000,
      withheldFeeCents: 3000,
      customerName: 'Cliente Privado',
    } as unknown as PendingSaleCommandMarker

    expect(savePendingSaleCommandMarker('user-a', 'comp-1', markerWithExtra)).toBe(true)

    const raw = window.sessionStorage.getItem('hm.neg02.pending-command.v1:user-a:comp-1')
    expect(raw).toBeTruthy()
    expect(raw).not.toContain('90000')
    expect(raw).not.toContain('3000')
    expect(raw).not.toContain('Cliente Privado')

    expect(loadPendingSaleCommandMarker('user-a', 'comp-1')?.idempotencyKey).toBe('neg02-receipt-1')
    expect(loadPendingSaleCommandMarker('user-b', 'comp-1')).toBeNull()
    expect(loadPendingSaleCommandMarker('user-a', 'comp-2')).toBeNull()
  })

  it('mantém múltiplos marcadores simultâneos e limpa somente o escopo resolvido', () => {
    expect(
      savePendingSaleCommandMarker('user-a', 'comp-1', {
        commandType: 'confirm_sale',
        idempotencyKey: 'neg02-conv-1',
        reservationId: 'res-9',
        startedAt: '2026-12-11T15:30:00.000Z',
      }),
    ).toBe(true)
    expect(
      savePendingSaleCommandMarker('user-a', 'comp-1', {
        commandType: 'record_sale_charge_settlement',
        idempotencyKey: 'neg02-charge-2',
        saleId: 'sale-2',
        startedAt: '2026-12-11T15:31:00.000Z',
      }),
    ).toBe(true)
    expect(
      savePendingSaleCommandMarker('user-b', 'comp-1', {
        commandType: 'confirm_sale',
        idempotencyKey: 'neg02-other-user',
        startedAt: '2026-12-11T15:32:00.000Z',
      }),
    ).toBe(true)

    expect(loadPendingSaleCommandMarkers('user-a', 'comp-1')).toHaveLength(2)

    clearPendingSaleCommandMarker('user-a', 'comp-1', {
      commandType: 'confirm_sale',
      idempotencyKey: 'neg02-conv-1',
    })

    const remainingUserA = loadPendingSaleCommandMarkers('user-a', 'comp-1')
    expect(remainingUserA).toHaveLength(1)
    expect(remainingUserA[0]?.idempotencyKey).toBe('neg02-charge-2')

    clearPendingSaleCommandMarkersForUser('user-a')
    expect(loadPendingSaleCommandMarkers('user-a', 'comp-1')).toHaveLength(0)
    expect(loadPendingSaleCommandMarkers('user-b', 'comp-1')).toHaveLength(1)

    clearAllPendingSaleCommandMarkers()
    expect(loadPendingSaleCommandMarkers('user-b', 'comp-1')).toHaveLength(0)
  })

  it('retorna false quando sessionStorage lança erro ao gravar', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      const saved = savePendingSaleCommandMarker('user-a', 'comp-1', {
        commandType: 'confirm_sale',
        idempotencyKey: 'neg02-sale-blocked',
        startedAt: '2026-12-11T15:35:00.000Z',
      })
      expect(saved).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})
