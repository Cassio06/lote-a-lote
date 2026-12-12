import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadPendingSaleAdjustmentCommandMarkers, savePendingSaleAdjustmentCommandMarker } from '../../sales/pendingSaleAdjustmentCommandStorage'
import type { InventoryResult, RecordDisposalInput } from '../../inventory/types'
import { detail, disposalResult, createDisposalService } from './adjustmentInventoryFixtures'
import { getAdjustmentCommandController } from './adjustmentCommandController'
import { clearAdjustmentMarkersOutsideScope, clearAllAdjustmentSessionState } from './adjustmentSessionState'
import { getDisposalCommandController, hasDisposalOperations, type DisposalOperations } from './disposalCommandController'
import { loadPendingDisposalMarker, savePendingDisposalMarker } from './pendingDisposalStorage'

const COMPANY = 'comp-1'
const USER = 'user-1'

function input(key = 'k-disp'): RecordDisposalInput {
  return {
    companyId: COMPANY,
    idempotencyKey: key,
    itemId: 'item-1',
    expectedVersion: 7,
    disposalDate: '2026-12-10',
    reasonCode: 'irreparable_defect',
  }
}

function setup(overrides: Parameters<typeof createDisposalService>[1] = {}) {
  const service = createDisposalService(() => detail({}), overrides)
  if (!hasDisposalOperations(service)) throw new Error('serviço de descarte esperado')
  return { service, ops: service as DisposalOperations }
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

beforeEach(() => {
  window.sessionStorage.clear()
  clearAllAdjustmentSessionState()
})
afterEach(() => {
  vi.restoreAllMocks()
  clearAllAdjustmentSessionState()
})

describe('limpeza de sessão dos ajustes e do descarte', () => {
  const saleMarker = { commandType: 'record_sale_adjustment', idempotencyKey: 'k-adj', saleId: 'sale-1', startedAt: '2026-12-10T10:00:00Z' } as const
  const disposalMarker = { commandType: 'record_inventory_disposal', idempotencyKey: 'k-d', itemId: 'item-1', startedAt: '2026-12-10T10:00:00Z' } as const

  it('fim de sessão remove marcadores de venda e de descarte de todos os usuários e empresas', () => {
    expect(savePendingSaleAdjustmentCommandMarker(USER, COMPANY, saleMarker)).toBe(true)
    expect(savePendingSaleAdjustmentCommandMarker('user-2', 'comp-2', saleMarker)).toBe(true)
    expect(savePendingDisposalMarker(USER, COMPANY, disposalMarker)).toBe(true)
    expect(savePendingDisposalMarker('user-2', 'comp-2', disposalMarker)).toBe(true)
    clearAllAdjustmentSessionState()
    expect(loadPendingSaleAdjustmentCommandMarkers(USER, COMPANY)).toEqual([])
    expect(loadPendingSaleAdjustmentCommandMarkers('user-2', 'comp-2')).toEqual([])
    expect(loadPendingDisposalMarker(USER, COMPANY)).toBeNull()
    expect(loadPendingDisposalMarker('user-2', 'comp-2')).toBeNull()
  })

  it('troca de usuário ou empresa preserva só o par ativo', () => {
    savePendingSaleAdjustmentCommandMarker(USER, COMPANY, saleMarker)
    savePendingSaleAdjustmentCommandMarker('user-2', COMPANY, saleMarker)
    savePendingSaleAdjustmentCommandMarker(USER, 'comp-2', saleMarker)
    savePendingDisposalMarker(USER, COMPANY, disposalMarker)
    savePendingDisposalMarker('user-2', COMPANY, disposalMarker)
    clearAdjustmentMarkersOutsideScope(USER, COMPANY)
    expect(loadPendingSaleAdjustmentCommandMarkers(USER, COMPANY)).toHaveLength(1)
    expect(loadPendingSaleAdjustmentCommandMarkers('user-2', COMPANY)).toEqual([])
    expect(loadPendingSaleAdjustmentCommandMarkers(USER, 'comp-2')).toEqual([])
    expect(loadPendingDisposalMarker(USER, COMPANY)).not.toBeNull()
    expect(loadPendingDisposalMarker('user-2', COMPANY)).toBeNull()
  })

  it('reinicia os controladores em memória: o marcador sumido não reaparece no controlador', () => {
    const { ops } = setup({ recordDisposal: vi.fn(() => new Promise<InventoryResult<never>>(() => undefined)) as never })
    const controller = getDisposalCommandController(ops, USER, COMPANY)
    expect(controller.submit(input())).toBe(true)
    expect(controller.getSnapshot().marker).not.toBeNull()
    clearAllAdjustmentSessionState()
    expect(loadPendingDisposalMarker(USER, COMPANY)).toBeNull()
    expect(getDisposalCommandController(ops, USER, COMPANY).getSnapshot().marker).toBeNull()
  })

  it('sem armazenamento de sessão a limpeza não falha', () => {
    vi.spyOn(Storage.prototype, 'key').mockImplementation(() => {
      throw new Error('indisponível')
    })
    expect(() => clearAllAdjustmentSessionState()).not.toThrow()
    expect(() => clearAdjustmentMarkersOutsideScope(USER, COMPANY)).not.toThrow()
  })

  it('o controlador de ajuste também perde o marcador', () => {
    const service = { recordSaleAdjustment: vi.fn(), recordSaleRefund: vi.fn(), recordSaleChargeRecovery: vi.fn(), checkSaleAdjustmentCommand: vi.fn(), abandonSaleAdjustmentCommand: vi.fn() }
    savePendingSaleAdjustmentCommandMarker(USER, COMPANY, { commandType: 'record_sale_adjustment', idempotencyKey: 'k-adj', saleId: 'sale-1', startedAt: '2026-12-10T10:00:00Z' })
    const controller = getAdjustmentCommandController(service as never, USER, COMPANY)
    expect(controller.getSnapshot().marker?.idempotencyKey).toBe('k-adj')
    clearAllAdjustmentSessionState()
    controller.sync()
    expect(controller.getSnapshot().marker).toBeNull()
  })
})

describe('controlador de descarte: confirmação incerta, recarga e armazenamento', () => {
  it('grava o marcador opaco antes de enviar e resolve com sucesso limpando o marcador', async () => {
    const { ops, service } = setup()
    const controller = getDisposalCommandController(ops, USER, COMPANY)
    expect(controller.submit(input())).toBe(true)
    expect(loadPendingDisposalMarker(USER, COMPANY)).toMatchObject({ commandType: 'record_inventory_disposal', idempotencyKey: 'k-disp', itemId: 'item-1' })
    expect(JSON.stringify(window.sessionStorage)).not.toContain('irreparable_defect')
    await flush()
    expect(service.recordDisposal).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().marker).toBeNull()
    expect(controller.getSnapshot().confirmed).toBe(1)
    expect(loadPendingDisposalMarker(USER, COMPANY)).toBeNull()
  })

  it('resposta incerta mantém o marcador e o reenvio usa a mesma chave', async () => {
    const recordDisposal = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, code: 'unknown', message: 'rede' })
      .mockImplementation(async (value: RecordDisposalInput) => ({ ok: true, data: disposalResult(value, {}, true) }))
    const { ops } = setup({ recordDisposal })
    const controller = getDisposalCommandController(ops, USER, COMPANY)
    controller.submit(input())
    await flush()
    expect(controller.getSnapshot().marker).not.toBeNull()
    expect(controller.getSnapshot().detail).toMatch(/pode ou não ter sido gravado/)
    expect(controller.submit(input('outra-chave'))).toBe(false)
    await controller.resend()
    expect(recordDisposal.mock.calls[1]![0].idempotencyKey).toBe('k-disp')
    expect(controller.getSnapshot().marker).toBeNull()
  })

  it('exceção do serviço também vira pendência, sem inferir falha', async () => {
    const { ops } = setup({ recordDisposal: vi.fn().mockRejectedValue(new Error('boom')) })
    const controller = getDisposalCommandController(ops, USER, COMPANY)
    controller.submit(input())
    await flush()
    expect(controller.getSnapshot().marker).not.toBeNull()
    expect(controller.getSnapshot().resolution).toBeNull()
  })

  it('depois de recarregar só resta o marcador: sem reenvio, com verificação e cancelamento', async () => {
    const { ops, service } = setup({ recordDisposal: vi.fn(() => new Promise<never>(() => undefined)) })
    getDisposalCommandController(ops, USER, COMPANY).submit(input())
    // Recarga: controladores em memória somem, o marcador da sessão permanece.
    const fresh = setup()
    const { resetAllDisposalCommandControllers } = await import('./disposalCommandController')
    resetAllDisposalCommandControllers()
    const controller = getDisposalCommandController(fresh.ops, USER, COMPANY)
    expect(controller.getSnapshot().marker?.idempotencyKey).toBe('k-disp')
    expect(controller.getSnapshot().attempt).toBeNull()
    await controller.resend()
    expect(fresh.service.recordDisposal).not.toHaveBeenCalled()
    expect(service.recordDisposal).toHaveBeenCalledTimes(1)
    await controller.check()
    expect(fresh.service.checkDisposal).toHaveBeenCalledWith(COMPANY, 'k-disp')
    expect(controller.getSnapshot().marker).not.toBeNull()
    expect(controller.getSnapshot().detail).toMatch(/não prova/)
    await controller.abandon()
    expect(fresh.service.abandonDisposal).toHaveBeenCalledWith(COMPANY, 'k-disp')
    expect(controller.getSnapshot().marker).toBeNull()
    expect(controller.getSnapshot().resolution?.message).toMatch(/cancelada no servidor/)
  })

  it('verificação encontra o descarte concluído e libera o marcador', async () => {
    const checkDisposal = vi.fn(async () => ({ ok: true as const, data: { status: 'completed' as const, result: disposalResult(input()) } }))
    savePendingDisposalMarker(USER, COMPANY, { commandType: 'record_inventory_disposal', idempotencyKey: 'k-disp', itemId: 'item-1', startedAt: '2026-12-10T10:00:00Z' })
    const { ops } = setup({ checkDisposal })
    const controller = getDisposalCommandController(ops, USER, COMPANY)
    await controller.check()
    expect(controller.getSnapshot().marker).toBeNull()
    expect(controller.getSnapshot().resolution?.tone).toBe('success')
  })

  it('armazenamento indisponível: nada é enviado ao servidor', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('cota')
    })
    const { ops, service } = setup()
    const controller = getDisposalCommandController(ops, USER, COMPANY)
    expect(controller.submit(input())).toBe(false)
    await flush()
    expect(service.recordDisposal).not.toHaveBeenCalled()
    expect(controller.getSnapshot().resolution?.message).toMatch(/marcador de segurança/)
    expect(controller.getSnapshot().marker).toBeNull()
  })

  it('recusa definitiva por versão desatualizada limpa o marcador e orienta a revisar de novo', async () => {
    const { ops } = setup({ recordDisposal: vi.fn(async () => ({ ok: false as const, code: 'version_conflict' as const, message: 'A peça mudou.' })) })
    const controller = getDisposalCommandController(ops, USER, COMPANY)
    controller.submit(input())
    await flush()
    expect(controller.getSnapshot().marker).toBeNull()
    expect(controller.getSnapshot().resolution).toMatchObject({ tone: 'error', code: 'version_conflict' })
    expect(controller.getSnapshot().resolution?.message).toMatch(/Nada foi gravado/)
  })

  it('sessão expirada limpa os marcadores do usuário e avisa o anfitrião', async () => {
    const onSessionExpired = vi.fn()
    const { ops } = setup({ recordDisposal: vi.fn(async () => ({ ok: false as const, code: 'session_expired' as const, message: 'x' })) })
    const controller = getDisposalCommandController(ops, USER, COMPANY)
    controller.setHandlers({ onSessionExpired })
    controller.submit(input())
    await flush()
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
    expect(loadPendingDisposalMarker(USER, COMPANY)).toBeNull()
  })
})
