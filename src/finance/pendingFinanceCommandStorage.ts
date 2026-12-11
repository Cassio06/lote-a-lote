import type { FinanceCommandType } from './types'

const STORAGE_KEY_PREFIX = 'hm.fin01.pending-command.v1'

export interface PendingFinanceCommandMarker {
  readonly commandType: FinanceCommandType
  readonly idempotencyKey: string
  readonly obligationId?: string | null
  readonly startedAt: string
}

function getStorageKey(userId: string, companyId: string): string {
  return `${STORAGE_KEY_PREFIX}:${userId}:${companyId}`
}

function getSessionStorageSafe(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) {
      return null
    }
    return window.sessionStorage
  } catch {
    return null
  }
}

export function savePendingFinanceCommandMarker(
  userId: string,
  companyId: string,
  marker: PendingFinanceCommandMarker,
): void {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return
  }
  try {
    storage.setItem(getStorageKey(userId, companyId), JSON.stringify(marker))
  } catch {
    // Armazenamento indisponível ou bloqueado; segue em memória.
  }
}

export function loadPendingFinanceCommandMarker(
  userId: string,
  companyId: string,
): PendingFinanceCommandMarker | null {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(getStorageKey(userId, companyId))
    if (!raw) {
      return null
    }
    const parsed = JSON.parse(raw) as Partial<PendingFinanceCommandMarker>
    if (
      (parsed.commandType === 'create_financial_obligation' ||
        parsed.commandType === 'record_financial_settlement') &&
      typeof parsed.idempotencyKey === 'string' &&
      parsed.idempotencyKey.trim().length > 0 &&
      typeof parsed.startedAt === 'string'
    ) {
      return {
        commandType: parsed.commandType,
        idempotencyKey: parsed.idempotencyKey,
        obligationId: typeof parsed.obligationId === 'string' ? parsed.obligationId : null,
        startedAt: parsed.startedAt,
      }
    }
    return null
  } catch {
    return null
  }
}

export function clearPendingFinanceCommandMarker(userId: string, companyId: string): void {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return
  }
  try {
    storage.removeItem(getStorageKey(userId, companyId))
  } catch {
    // Sem ação se storage estiver bloqueado.
  }
}

export function clearAllPendingFinanceCommandMarkers(): void {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return
  }
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i)
      if (key && key.startsWith(`${STORAGE_KEY_PREFIX}:`)) {
        keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key)
    }
  } catch {
    // Sem ação se storage estiver bloqueado.
  }
}
