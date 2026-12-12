import { afterEach, describe, expect, it, vi } from 'vitest'
import { BI01_CLOSING_COMMAND_TYPE } from './types'
import {
  PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX,
  clearAllPendingPeriodClosingCommandMarkers,
  clearPendingPeriodClosingCommandMarker,
  clearPendingPeriodClosingCommandMarkersExcept,
  clearPendingPeriodClosingCommandMarkersForUser,
  loadPendingPeriodClosingCommandMarker,
  loadPendingPeriodClosingCommandMarkers,
  savePendingPeriodClosingCommandMarker,
  type PendingPeriodClosingCommandMarker,
} from './pendingPeriodClosingCommandStorage'

const FP_A = 'a'.repeat(64)
const FP_B = 'b'.repeat(64)

function makeMarker(
  overrides: Partial<PendingPeriodClosingCommandMarker> = {},
): PendingPeriodClosingCommandMarker {
  return {
    commandType: BI01_CLOSING_COMMAND_TYPE,
    idempotencyKey: 'bi01-key-001',
    source: 'operational',
    competenceKey: '2026-06',
    evidenceFingerprint: FP_A,
    startedAt: '2026-07-12T10:00:00.000Z',
    ...overrides,
  }
}

afterEach(() => {
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('pendingPeriodClosingCommandStorage', () => {
  it('persiste e carrega marcador opaco escopado por usuário e empresa sem dados financeiros', () => {
    const markerWithExtra = {
      ...makeMarker(),
      realizedProfitCents: '999999',
      note: 'segredo financeiro',
      generalExpensesTotalCents: '50000',
    } as PendingPeriodClosingCommandMarker

    expect(savePendingPeriodClosingCommandMarker('user-1', 'company-1', markerWithExtra)).toBe(true)

    const raw = sessionStorage.getItem(
      `${PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX}:user-1:company-1`,
    )
    expect(raw).not.toBeNull()
    expect(raw).not.toContain('999999')
    expect(raw).not.toContain('segredo financeiro')
    expect(raw).not.toContain('50000')
    expect(JSON.parse(raw!)).toEqual([makeMarker()])

    expect(loadPendingPeriodClosingCommandMarker('user-1', 'company-1')).toEqual(makeMarker())
    expect(loadPendingPeriodClosingCommandMarker('user-1', 'company-2')).toBeNull()
    expect(loadPendingPeriodClosingCommandMarker('user-2', 'company-1')).toBeNull()
  })

  it('retorna false quando sessionStorage lança erro ou não confirma leitura', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError')
    })
    expect(savePendingPeriodClosingCommandMarker('user-1', 'company-1', makeMarker())).toBe(false)
    spy.mockRestore()

    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(null)
    expect(savePendingPeriodClosingCommandMarker('user-1', 'company-1', makeMarker())).toBe(false)
    getSpy.mockRestore()
  })

  it('rejeita marcador com fingerprint ou competência inválidos', () => {
    expect(
      savePendingPeriodClosingCommandMarker(
        'user-1',
        'company-1',
        makeMarker({ evidenceFingerprint: 'invalido' }),
      ),
    ).toBe(false)

    expect(
      savePendingPeriodClosingCommandMarker(
        'user-1',
        'company-1',
        makeMarker({ competenceKey: '2026-13' as '2026-06' }),
      ),
    ).toBe(false)
  })

  it('limpa seletivamente por filtro, usuário, escopo ativo ou sessão inteira', () => {
    const m1 = makeMarker({ idempotencyKey: 'k1', competenceKey: '2026-05' })
    const m2 = makeMarker({ idempotencyKey: 'k2', competenceKey: '2026-06', evidenceFingerprint: FP_B })
    savePendingPeriodClosingCommandMarker('user-1', 'company-1', m1)
    savePendingPeriodClosingCommandMarker('user-1', 'company-1', m2)
    savePendingPeriodClosingCommandMarker('user-1', 'company-2', makeMarker({ idempotencyKey: 'k3' }))
    savePendingPeriodClosingCommandMarker('user-2', 'company-1', makeMarker({ idempotencyKey: 'k4' }))

    clearPendingPeriodClosingCommandMarker('user-1', 'company-1', { idempotencyKey: 'k1' })
    expect(loadPendingPeriodClosingCommandMarkers('user-1', 'company-1')).toEqual([m2])

    clearPendingPeriodClosingCommandMarkersExcept('user-1', 'company-1')
    expect(loadPendingPeriodClosingCommandMarkers('user-1', 'company-1')).toEqual([m2])
    expect(loadPendingPeriodClosingCommandMarker('user-1', 'company-2')).toBeNull()
    expect(loadPendingPeriodClosingCommandMarker('user-2', 'company-1')).toBeNull()

    savePendingPeriodClosingCommandMarker('user-2', 'company-1', makeMarker({ idempotencyKey: 'k5' }))
    clearPendingPeriodClosingCommandMarkersForUser('user-1')
    expect(loadPendingPeriodClosingCommandMarker('user-1', 'company-1')).toBeNull()
    expect(loadPendingPeriodClosingCommandMarker('user-2', 'company-1')?.idempotencyKey).toBe('k5')

    clearAllPendingPeriodClosingCommandMarkers()
    expect(loadPendingPeriodClosingCommandMarker('user-2', 'company-1')).toBeNull()
  })
})
