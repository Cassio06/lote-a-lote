import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAllPendingExchangeCommandMarkers,
  clearPendingExchangeCommandMarker,
  clearPendingExchangeCommandMarkersForUser,
  loadPendingExchangeCommandMarker,
  loadPendingExchangeCommandMarkers,
  savePendingExchangeCommandMarker,
  type PendingExchangeCommandMarker,
} from './pendingExchangeCommandStorage'

describe('NEG-03 · Armazenamento de marcadores opacos de trocas', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
  })

  it('persiste apenas campos opacos escopados por (userId, companyId) sem vazar payload financeiro ou comercial', () => {
    const markerWithExtra = {
      commandType: 'confirm_exchange',
      idempotencyKey: 'neg03-exchange-1',
      exchangeId: null,
      deliveredItemId: 'gpu-a-1',
      startedAt: '2026-12-11T16:10:00.000Z',
      bootAmountCents: 30000,
      agreedValueCents: 115000,
      counterpartyName: 'Contraparte Privada',
      receivedSku: 'RTX-4060-TI',
      notes: 'Anotação sensível',
    } as unknown as PendingExchangeCommandMarker

    expect(savePendingExchangeCommandMarker('user-a', 'comp-1', markerWithExtra)).toBe(true)

    const raw = window.sessionStorage.getItem('hm.neg03.pending-command.v1:user-a:comp-1')
    expect(raw).toBeTruthy()
    expect(raw).not.toContain('30000')
    expect(raw).not.toContain('115000')
    expect(raw).not.toContain('Contraparte Privada')
    expect(raw).not.toContain('RTX-4060-TI')
    expect(raw).not.toContain('Anotação sensível')

    expect(loadPendingExchangeCommandMarker('user-a', 'comp-1')).toEqual({
      commandType: 'confirm_exchange',
      idempotencyKey: 'neg03-exchange-1',
      exchangeId: null,
      deliveredItemId: 'gpu-a-1',
      startedAt: '2026-12-11T16:10:00.000Z',
    })
    expect(loadPendingExchangeCommandMarker('user-b', 'comp-1')).toBeNull()
    expect(loadPendingExchangeCommandMarker('user-a', 'comp-2')).toBeNull()
  })

  it('mantém múltiplos marcadores simultâneos e limpa somente o escopo resolvido', () => {
    expect(
      savePendingExchangeCommandMarker('user-a', 'comp-1', {
        commandType: 'confirm_exchange',
        idempotencyKey: 'neg03-ex-1',
        deliveredItemId: 'gpu-1',
        startedAt: '2026-12-11T16:10:00.000Z',
      }),
    ).toBe(true)
    expect(
      savePendingExchangeCommandMarker('user-a', 'comp-1', {
        commandType: 'confirm_exchange',
        idempotencyKey: 'neg03-ex-2',
        deliveredItemId: 'gpu-2',
        startedAt: '2026-12-11T16:11:00.000Z',
      }),
    ).toBe(true)
    expect(
      savePendingExchangeCommandMarker('user-b', 'comp-1', {
        commandType: 'confirm_exchange',
        idempotencyKey: 'neg03-other-user',
        startedAt: '2026-12-11T16:12:00.000Z',
      }),
    ).toBe(true)

    expect(loadPendingExchangeCommandMarkers('user-a', 'comp-1')).toHaveLength(2)

    clearPendingExchangeCommandMarker('user-a', 'comp-1', {
      commandType: 'confirm_exchange',
      idempotencyKey: 'neg03-ex-1',
    })

    const remainingUserA = loadPendingExchangeCommandMarkers('user-a', 'comp-1')
    expect(remainingUserA).toHaveLength(1)
    expect(remainingUserA[0]?.idempotencyKey).toBe('neg03-ex-2')

    clearPendingExchangeCommandMarkersForUser('user-a')
    expect(loadPendingExchangeCommandMarkers('user-a', 'comp-1')).toHaveLength(0)
    expect(loadPendingExchangeCommandMarkers('user-b', 'comp-1')).toHaveLength(1)

    clearAllPendingExchangeCommandMarkers()
    expect(loadPendingExchangeCommandMarkers('user-b', 'comp-1')).toHaveLength(0)
  })

  it('retorna false quando sessionStorage lança erro ao gravar', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      const saved = savePendingExchangeCommandMarker('user-a', 'comp-1', {
        commandType: 'confirm_exchange',
        idempotencyKey: 'neg03-blocked',
        startedAt: '2026-12-11T16:15:00.000Z',
      })
      expect(saved).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})
