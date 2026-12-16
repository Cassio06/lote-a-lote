import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDLE_LIMIT_MS, IDLE_NOTICE, endSessionActivity, startSessionActivity, useIdleLogout, wasIdleLogout } from './useIdleLogout'

const HOUR = 60 * 60 * 1000
const ACTIVITY_KEY = 'hm.auth.activity:user-1'
const PENDING_KEY = 'hm.fin01.pending-command.v1:user-1:comp-1'

/**
 * Gerenciador de travas mínimo, com a mesma ordem da especificação: a promessa de `request` só
 * resolve depois de a trava ser solta, e `ifAvailable` responde no momento do pedido.
 */
function createFakeLocks() {
  const shared = new Set<symbol>()
  let exclusive: symbol | null = null
  const waiting: Array<() => boolean> = []

  function drain() {
    for (let i = 0; i < waiting.length;) {
      if (waiting[i]!()) waiting.splice(i, 1)
      else i += 1
    }
  }

  return {
    heldShared: () => shared.size,
    request: vi.fn(async (
      _name: string,
      options: { mode?: 'shared' | 'exclusive'; ifAvailable?: boolean; signal?: AbortSignal },
      callback: (lock: object | null) => unknown,
    ) => {
      const mode = options.mode ?? 'exclusive'
      const free = () => (mode === 'shared' ? exclusive === null : exclusive === null && shared.size === 0)
      if (options.ifAvailable && !free()) return callback(null)

      const token = Symbol('lock')
      await new Promise<void>((resolve, reject) => {
        const grant = () => {
          if (!free()) return false
          if (mode === 'shared') shared.add(token)
          else exclusive = token
          resolve()
          return true
        }
        if (grant()) return
        waiting.push(grant)
        options.signal?.addEventListener('abort', () => {
          const index = waiting.indexOf(grant)
          if (index >= 0) waiting.splice(index, 1)
          reject(new DOMException('Cancelado', 'AbortError'))
        })
      })
      try {
        return await callback({})
      } finally {
        shared.delete(token)
        if (exclusive === token) exclusive = null
        drain()
      }
    }),
  }
}

function setLocks(locks: ReturnType<typeof createFakeLocks> | undefined) {
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true })
}

async function flush() {
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
}

async function wake(ms: number) {
  // O aparelho dormiu: o relógio avança, mas nenhum temporizador da aba disparou.
  vi.setSystemTime(Date.now() + ms)
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await flush()
}

function mountTab(userId: string | null, hasPending: () => boolean, signOut: (notice: string) => Promise<void>) {
  return renderHook(({ id }) => useIdleLogout(id, hasPending, signOut), { initialProps: { id: userId } })
}

describe('useIdleLogout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-13T09:00:00-03:00'))
    localStorage.clear()
    sessionStorage.clear()
    setLocks(createFakeLocks())
  })

  afterEach(() => {
    vi.useRealTimers()
    setLocks(undefined)
  })

  it('encerra a sessão deste aparelho após 8 horas sem interação e deixa o aviso para o login', async () => {
    const signOut = vi.fn(async () => endSessionActivity('user-1'))
    mountTab('user-1', () => false, signOut)

    await act(async () => { await vi.advanceTimersByTimeAsync(IDLE_LIMIT_MS - 1_000) })
    expect(signOut).not.toHaveBeenCalled()

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(signOut).toHaveBeenCalledWith(IDLE_NOTICE)
    expect(wasIdleLogout('user-1')).toBe(true)
    expect(localStorage.getItem(ACTIVITY_KEY)).toBeNull()
  })

  it('conta pelo horário real quando o aparelho dormiu, sem esperar o temporizador', async () => {
    const signOut = vi.fn(async () => undefined)
    mountTab('user-1', () => false, signOut)

    await wake(9 * HOUR)

    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it('confere também ao voltar para a aba visível', async () => {
    const signOut = vi.fn(async () => undefined)
    mountTab('user-1', () => false, signOut)

    vi.setSystemTime(Date.now() + 9 * HOUR)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await flush()

    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it('ao abrir o aplicativo, usa a última atividade guardada e encerra na hora', async () => {
    localStorage.setItem(ACTIVITY_KEY, String(Date.now() - IDLE_LIMIT_MS - 1))
    const signOut = vi.fn(async () => undefined)
    mountTab('user-1', () => false, signOut)
    await flush()

    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it('não encerra enquanto houver comando de resultado incerto e preserva a chave', async () => {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ idempotencyKey: 'sem-resposta' }))
    const signOut = vi.fn(async () => undefined)
    mountTab('user-1', () => sessionStorage.getItem(PENDING_KEY) !== null, signOut)

    await wake(9 * HOUR)
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000) })

    expect(signOut).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(PENDING_KEY)).toContain('sem-resposta')
    expect(wasIdleLogout('user-1')).toBe(false)

    // Resolvida a pendência, a próxima conferência encerra a sessão.
    sessionStorage.removeItem(PENDING_KEY)
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it('uma interação renova o prazo e a atividade de outra aba também', async () => {
    const signOut = vi.fn(async () => undefined)
    mountTab('user-1', () => false, signOut)

    await act(async () => { await vi.advanceTimersByTimeAsync(7 * HOUR) })
    await act(async () => { window.dispatchEvent(new Event('keydown')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(7 * HOUR) })
    expect(signOut).not.toHaveBeenCalled()

    // Outra aba registrou atividade mais recente no armazenamento compartilhado.
    localStorage.setItem(ACTIVITY_KEY, String(Date.now()))
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: ACTIVITY_KEY })) })
    await act(async () => { await vi.advanceTimersByTimeAsync(7 * HOUR) })
    expect(signOut).not.toHaveBeenCalled()

    await act(async () => { await vi.advanceTimersByTimeAsync(2 * HOUR) })
    expect(signOut).toHaveBeenCalled()
  })

  it('a primeira interação depois do repouso não dispara outra ação enquanto a sessão é encerrada', async () => {
    const signOut = vi.fn(async () => undefined)
    mountTab('user-1', () => false, signOut)
    const reachedApp = vi.fn()
    document.addEventListener('click', reachedApp)

    vi.setSystemTime(Date.now() + 9 * HOUR)
    await act(async () => { document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await flush()

    expect(reachedApp).not.toHaveBeenCalled()
    expect(signOut).toHaveBeenCalledTimes(1)
    document.removeEventListener('click', reachedApp)
  })

  it('com pendência, a interação depois do repouso segue normalmente e renova o prazo', async () => {
    const signOut = vi.fn(async () => undefined)
    mountTab('user-1', () => true, signOut)
    const reachedApp = vi.fn()
    document.addEventListener('click', reachedApp)

    vi.setSystemTime(Date.now() + 9 * HOUR)
    await flush()
    await act(async () => { document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })

    expect(reachedApp).toHaveBeenCalledTimes(1)
    expect(signOut).not.toHaveBeenCalled()
    expect(Number(localStorage.getItem(ACTIVITY_KEY))).toBeGreaterThan(Date.now() - 1_000)
    document.removeEventListener('click', reachedApp)
  })

  it('não grava o armazenamento a cada evento de interação', async () => {
    mountTab('user-1', () => false, vi.fn(async () => undefined))
    const setItem = vi.spyOn(Storage.prototype, 'setItem')

    for (let i = 0; i < 50; i += 1) {
      await act(async () => { window.dispatchEvent(new Event('wheel')) })
    }

    expect(setItem.mock.calls.filter(([key]) => key === ACTIVITY_KEY).length).toBeLessThanOrEqual(1)
    setItem.mockRestore()
  })

  it('não faz nada sem usuário autenticado e para de vigiar ao sair', async () => {
    const signOut = vi.fn(async () => undefined)
    const { rerender } = mountTab(null, () => false, signOut)
    await wake(9 * HOUR)
    expect(signOut).not.toHaveBeenCalled()

    rerender({ id: 'user-1' })
    rerender({ id: null })
    localStorage.setItem(ACTIVITY_KEY, String(Date.now() - 10 * HOUR))
    await wake(HOUR)
    expect(signOut).not.toHaveBeenCalled()
  })

  describe('com trava compartilhada entre abas (Web Locks)', () => {
    it('aceita a primeira interação numa sessão ativa enquanto a trava compartilhada é solicitada', async () => {
      const signOut = vi.fn(async () => undefined)
      const button = document.createElement('button')
      const onClick = vi.fn()
      button.addEventListener('click', onClick)
      document.body.append(button)
      try {
        mountTab('user-1', () => false, signOut)
        button.click()
        expect(onClick).toHaveBeenCalledTimes(1)
        expect(signOut).not.toHaveBeenCalled()
        await flush()
      } finally {
        button.remove()
      }
    })

    it('uma aba sozinha encerra na primeira conferência, sem esperar nova tentativa', async () => {
      setLocks(createFakeLocks())
      const signOut = vi.fn(async () => undefined)
      mountTab('user-1', () => false, signOut)

      await wake(9 * HOUR)

      expect(signOut).toHaveBeenCalledTimes(1)
    })

    it('sem a API de travas, preserva a sessão compartilhada quando não pode conferir outra aba', async () => {
      setLocks(undefined)
      const signOutB = vi.fn(async () => undefined)
      mountTab('user-1', () => true, vi.fn(async () => undefined))
      mountTab('user-1', () => false, signOutB)

      await wake(9 * HOUR)

      expect(signOutB).not.toHaveBeenCalled()
    })

    it('a aba sem pendência não encerra enquanto outra aba, que decide depois, guarda uma chave pendente', async () => {
      const locks = createFakeLocks()
      setLocks(locks)
      const signOutA = vi.fn(async () => undefined)
      const signOutB = vi.fn(async () => undefined)
      let pendingInA = true
      // A aba B decide primeiro. A aba A, suspensa, ainda não conferiu os próprios marcadores.
      const tabB = mountTab('user-1', () => false, signOutB)
      const tabA = mountTab('user-1', () => pendingInA, signOutA)
      expect(locks.heldShared()).toBe(2)

      await wake(9 * HOUR)

      expect(signOutB).not.toHaveBeenCalled()
      expect(signOutA).not.toHaveBeenCalled()

      // A pendência da aba A foi resolvida: alguma aba encerra a sessão, e ela vale para todas.
      pendingInA = false
      await act(async () => { await vi.advanceTimersByTimeAsync(RECHECK) })
      expect(signOutA.mock.calls.length + signOutB.mock.calls.length).toBeGreaterThanOrEqual(1)
      tabA.unmount()
      tabB.unmount()
    })

    it('com a aba que tem pendência ativa, a outra aba inativa tenta de novo sem nunca encerrar', async () => {
      const locks = createFakeLocks()
      setLocks(locks)
      const signOutA = vi.fn(async () => undefined)
      const signOutB = vi.fn(async () => undefined)
      mountTab('user-1', () => true, signOutA)
      mountTab('user-1', () => false, signOutB)

      await wake(9 * HOUR)
      await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000) })

      expect(signOutA).not.toHaveBeenCalled()
      expect(signOutB).not.toHaveBeenCalled()
    })

    it('duas abas inativas e sem pendência: a sessão é encerrada uma única vez', async () => {
      setLocks(createFakeLocks())
      const calls: string[] = []
      const tabs: Array<{ unmount: () => void }> = []
      const signOutFrom = (name: string) => vi.fn(async () => {
        calls.push(name)
        tabs.forEach((tab) => tab.unmount())
      })
      tabs.push(mountTab('user-1', () => false, signOutFrom('A')))
      tabs.push(mountTab('user-1', () => false, signOutFrom('B')))

      await wake(9 * HOUR)
      await act(async () => { await vi.advanceTimersByTimeAsync(2 * 60_000) })

      expect(calls).toHaveLength(1)
    })

    it('a aba que desistiu de encerrar volta a segurar a trava quando é usada de novo', async () => {
      const locks = createFakeLocks()
      setLocks(locks)
      mountTab('user-1', () => true, vi.fn(async () => undefined))
      mountTab('user-1', () => false, vi.fn(async () => undefined))
      expect(locks.heldShared()).toBe(2)

      await wake(9 * HOUR)
      expect(locks.heldShared()).toBe(1)

      await act(async () => { window.dispatchEvent(new Event('keydown')) })
      expect(locks.heldShared()).toBe(2)
    })
  })
})

const RECHECK = 30_000

describe('atividade da sessão', () => {
  beforeEach(() => localStorage.clear())

  it('começa no login e é apagada na saída sem perder o aviso de inatividade', () => {
    startSessionActivity('user-1')
    expect(localStorage.getItem(ACTIVITY_KEY)).not.toBeNull()
    endSessionActivity('user-1')
    expect(localStorage.getItem(ACTIVITY_KEY)).toBeNull()
  })
})
