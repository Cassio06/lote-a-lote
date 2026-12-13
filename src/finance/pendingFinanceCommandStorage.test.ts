import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAllPendingFinanceCommandMarkers,
  clearPendingFinanceCommandMarker,
  clearPendingFinanceCommandMarkersForUser,
  loadPendingFinanceCommandMarker,
  loadPendingFinanceCommandMarkers,
  savePendingFinanceCommandMarker,
} from './pendingFinanceCommandStorage'

describe('FIN-01 · Armazenamento escopado de marcadores opacos financeiros', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
  })

  it('persiste apenas campos opacos sem valores financeiros e isola limpeza por marcador correspondente', () => {
    savePendingFinanceCommandMarker('user-1', 'comp-1', {
      commandType: 'create_financial_obligation',
      idempotencyKey: 'fin01-acq-ob-1',
      acquisitionId: 'acq-1',
      startedAt: '2026-12-11T15:00:00.000Z',
    })
    savePendingFinanceCommandMarker('user-1', 'comp-1', {
      commandType: 'record_financial_settlement',
      idempotencyKey: 'fin01-pay-1',
      obligationId: 'ob-1',
      startedAt: '2026-12-11T15:01:00.000Z',
    })

    const raw = window.sessionStorage.getItem('hm.fin01.pending-command.v1:user-1:comp-1')
    expect(raw).not.toBeNull()
    const parsed = JSON.parse(raw!) as Record<string, unknown>[]
    expect(parsed).toHaveLength(2)
    for (const entry of parsed) {
      expect(Object.keys(entry).sort()).toEqual([
        'acquisitionId',
        'commandType',
        'idempotencyKey',
        'obligationId',
        'startedAt',
      ])
    }

    // Limpeza escopada remove apenas o marcador resolvido e preserva o outro
    clearPendingFinanceCommandMarker('user-1', 'comp-1', {
      commandType: 'create_financial_obligation',
      idempotencyKey: 'fin01-acq-ob-1',
    })

    expect(
      loadPendingFinanceCommandMarker('user-1', 'comp-1', {
        commandType: 'create_financial_obligation',
        acquisitionId: 'acq-1',
      }),
    ).toBeNull()

    expect(
      loadPendingFinanceCommandMarker('user-1', 'comp-1', {
        commandType: 'record_financial_settlement',
        obligationId: 'ob-1',
      }),
    ).toMatchObject({
      commandType: 'record_financial_settlement',
      idempotencyKey: 'fin01-pay-1',
      obligationId: 'ob-1',
    })
  })

  it('isola marcadores por usuário/empresa e limpa todos os marcadores ao encerrar sessão', () => {
    savePendingFinanceCommandMarker('user-1', 'comp-a', {
      commandType: 'record_financial_settlement',
      idempotencyKey: 'key-a',
      obligationId: 'ob-a',
      startedAt: '2026-12-11T15:00:00.000Z',
    })
    savePendingFinanceCommandMarker('user-2', 'comp-b', {
      commandType: 'record_financial_settlement',
      idempotencyKey: 'key-b',
      obligationId: 'ob-b',
      startedAt: '2026-12-11T15:00:00.000Z',
    })

    expect(loadPendingFinanceCommandMarkers('user-1', 'comp-b')).toHaveLength(0)

    clearPendingFinanceCommandMarkersForUser('user-1')
    expect(loadPendingFinanceCommandMarkers('user-1', 'comp-a')).toHaveLength(0)
    expect(loadPendingFinanceCommandMarkers('user-2', 'comp-b')).toHaveLength(1)

    clearAllPendingFinanceCommandMarkers()
    expect(loadPendingFinanceCommandMarkers('user-2', 'comp-b')).toHaveLength(0)
  })

  it('retorna false quando sessionStorage falha ao gravar o marcador opaco', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      const saved = savePendingFinanceCommandMarker('user-1', 'comp-1', {
        commandType: 'record_financial_settlement',
        idempotencyKey: 'key-blocked',
        obligationId: 'ob-1',
        startedAt: '2026-12-11T15:00:00.000Z',
      })
      expect(saved).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})
