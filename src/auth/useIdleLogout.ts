import { useEffect, useEffectEvent } from 'react'

export const IDLE_LIMIT_MS = 8 * 60 * 60 * 1000
export const IDLE_NOTICE = 'Sua sessão foi encerrada neste aparelho após 8 horas sem atividade. Entre novamente para continuar.'
const RECHECK_DELAY = 30_000
const WRITE_INTERVAL = 5_000
const LOCK_NAME = 'hm.auth.idle-logout'
const activityEvents = ['pointerdown', 'keydown', 'click', 'wheel', 'touchstart', 'input'] as const

function activityKey(userId: string) { return `hm.auth.activity:${userId}` }
function idleNoticeKey(userId: string) { return `hm.auth.idle-notice:${userId}` }

export function startSessionActivity(userId: string) {
  try {
    localStorage.setItem(activityKey(userId), String(Date.now()))
    localStorage.removeItem(idleNoticeKey(userId))
  } catch {
    // O temporizador da aba continua disponível.
  }
}

/** Remove só o horário de atividade; o aviso de inatividade fica para a tela de entrada. */
export function endSessionActivity(userId: string) {
  try {
    localStorage.removeItem(activityKey(userId))
  } catch {
    // Sem acesso ao armazenamento local não há o que apagar.
  }
}

export function wasIdleLogout(userId: string): boolean {
  try {
    const time = Number(localStorage.getItem(idleNoticeKey(userId)))
    return time > 0 && Date.now() - time < RECHECK_DELAY
  } catch {
    return false
  }
}

/**
 * Encerra a sessão deste aparelho após 8 horas sem interação, sem nunca descartar um comando de
 * resultado incerto. O tempo é medido pelo relógio real (o aparelho pode ter dormido) e a última
 * atividade é compartilhada entre as abas pelo armazenamento local.
 *
 * Os marcadores de comando pendente ficam no `sessionStorage`, que é próprio de cada aba, e o
 * encerramento da sessão vale para todas as abas. Por isso cada aba mantém uma trava compartilhada
 * (Web Locks) enquanto não confirmou, ela mesma, que está inativa e sem pendência. Só quem obtém a
 * trava exclusiva, ou seja, quando nenhuma outra aba a mantém, pode encerrar a sessão. Uma aba
 * suspensa, que ainda não conferiu os próprios marcadores, continua segurando a trava.
 */
export function useIdleLogout(
  userId: string | null,
  hasPending: () => boolean,
  signOut: (notice: string) => Promise<void>,
) {
  const checkPending = useEffectEvent(hasPending)
  const finishSession = useEffectEvent(signOut)

  useEffect(() => {
    // Sem Web Locks não há como verificar com segurança as pendências das outras abas.
    if (!userId || !navigator.locks) return

    const sessionUserId = userId
    const lockName = `${LOCK_NAME}:${userId}`
    const key = activityKey(sessionUserId)
    const lifetime = new AbortController()
    let timer: number | undefined
    let closing = false
    let blockedByAnotherTab = false
    let lastActivity = 0
    let lastWrite = 0
    let holdLock: Promise<void> | undefined
    let releaseLock: (() => void) | undefined
    let tabProtected = false

    function refreshActivity() {
      try {
        const shared = Number(localStorage.getItem(key))
        if (Number.isFinite(shared)) lastActivity = Math.max(lastActivity, shared)
      } catch {
        // Mantém a última atividade conhecida nesta aba.
      }
    }

    function recordActivity() {
      const now = Date.now()
      lastActivity = now
      // Evita uma gravação por evento; a precisão de segundos basta para um limite de horas.
      if (now - lastWrite < WRITE_INTERVAL && now >= lastWrite) return
      lastWrite = now
      try {
        localStorage.setItem(key, String(now))
      } catch {
        // Mantém a última atividade nesta aba.
      }
    }

    function protectTab() {
      if (releaseLock) return
      const held = new Promise<void>((resolve) => { releaseLock = resolve })
      holdLock = navigator.locks.request(lockName, { mode: 'shared', signal: lifetime.signal }, async () => {
        tabProtected = true
        try {
          await held
        } finally {
          tabProtected = false
        }
      }).then(() => undefined, () => undefined)
    }

    /** Resolve só depois de a trava ter sido solta, para a própria aba não bloquear o seu pedido. */
    async function allowLogout() {
      const release = releaseLock
      const done = holdLock
      releaseLock = undefined
      holdLock = undefined
      release?.()
      await done
    }

    async function endIfStillIdle() {
      refreshActivity()
      if (lifetime.signal.aborted || Date.now() - lastActivity < IDLE_LIMIT_MS || checkPending()) return
      try {
        localStorage.setItem(idleNoticeKey(sessionUserId), String(Date.now()))
      } catch {
        // A aba que encerra a sessão ainda recebe o aviso diretamente.
      }
      await finishSession(IDLE_NOTICE)
    }

    async function tryEndSession() {
      await allowLogout()
      if (lifetime.signal.aborted) return
      await navigator.locks.request(lockName, { ifAvailable: true }, (lock) => {
        blockedByAnotherTab = !lock
        if (lock) return endIfStillIdle()
      })
    }

    function check() {
      if (closing || lifetime.signal.aborted) return
      window.clearTimeout(timer)
      refreshActivity()
      const remaining = IDLE_LIMIT_MS - (Date.now() - lastActivity)

      if (remaining > 0 || checkPending()) {
        protectTab()
        timer = window.setTimeout(check, remaining > 0 ? remaining : RECHECK_DELAY)
        return
      }

      closing = true
      void tryEndSession().catch(() => undefined).finally(() => {
        closing = false
        if (!lifetime.signal.aborted) timer = window.setTimeout(check, RECHECK_DELAY)
      })
    }

    function onActivity(event: Event) {
      refreshActivity()
      const idle = Date.now() - lastActivity >= IDLE_LIMIT_MS
      if (!blockedByAnotherTab && idle && !checkPending()) {
        // A sessão está sendo encerrada: a interação não pode enviar um comando agora.
        event.preventDefault()
        event.stopImmediatePropagation()
        check()
        return
      }
      blockedByAnotherTab = false
      protectTab()
      recordActivity()
      check()
      if (!tabProtected && (idle || wasIdleLogout(sessionUserId))) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }

    function onStorage(event: StorageEvent) {
      if (event.key === key) check()
    }

    protectTab()
    refreshActivity()
    if (!lastActivity) recordActivity()
    check()
    for (const event of activityEvents) window.addEventListener(event, onActivity, { capture: true })
    window.addEventListener('focus', check)
    window.addEventListener('pageshow', check)
    window.addEventListener('storage', onStorage)
    document.addEventListener('visibilitychange', check)

    return () => {
      lifetime.abort()
      releaseLock?.()
      releaseLock = undefined
      holdLock = undefined
      window.clearTimeout(timer)
      for (const event of activityEvents) window.removeEventListener(event, onActivity, true)
      window.removeEventListener('focus', check)
      window.removeEventListener('pageshow', check)
      window.removeEventListener('storage', onStorage)
      document.removeEventListener('visibilitychange', check)
    }
  }, [userId])
}
