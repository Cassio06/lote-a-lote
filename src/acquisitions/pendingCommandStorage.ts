import type { IdempotentCommandType } from './types'

/**
 * Armazena apenas metadados opacos (tipo de comando, chave de idempotência e ID opcional)
 * em `sessionStorage`, estritamente escopados por (userId, companyId).
 *
 * Não persiste dados de negócio (títulos, valores, unidades ou observações) em Web Storage
 * e é limpo imediatamente ao sair ou expirar a sessão.
 */
export interface PendingCommandMarker {
  readonly commandType: IdempotentCommandType
  readonly idempotencyKey: string
  readonly acquisitionId?: string
  readonly startedAt: string
}

const STORAGE_PREFIX = 'hm:est01:pending-command:'

function getStorageKey(userId: string, companyId: string): string {
  return `${STORAGE_PREFIX}${userId}:${companyId}`
}

function getSessionStorage(): Storage | null {
  if (typeof window === 'undefined') {
    return null
  }
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function savePendingCommandMarker(
  userId: string,
  companyId: string,
  marker: PendingCommandMarker,
): void {
  const storage = getSessionStorage()
  if (!storage) {
    return
  }
  try {
    storage.setItem(getStorageKey(userId, companyId), JSON.stringify(marker))
  } catch {
    // Falha silenciosa em navegadores restritivos; trava em memória continua protegendo.
  }
}

export function loadPendingCommandMarker(
  userId: string,
  companyId: string,
): PendingCommandMarker | null {
  const storage = getSessionStorage()
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(getStorageKey(userId, companyId))
    if (!raw) {
      return null
    }
    const parsed = JSON.parse(raw) as Partial<PendingCommandMarker> | null
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (parsed.commandType !== 'create_acquisition_with_items' &&
        parsed.commandType !== 'complete_acquisition_cost_allocation') ||
      typeof parsed.idempotencyKey !== 'string' ||
      parsed.idempotencyKey.trim().length === 0
    ) {
      storage.removeItem(getStorageKey(userId, companyId))
      return null
    }
    return {
      commandType: parsed.commandType,
      idempotencyKey: parsed.idempotencyKey.trim(),
      acquisitionId: typeof parsed.acquisitionId === 'string' ? parsed.acquisitionId : undefined,
      startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : new Date().toISOString(),
    }
  } catch {
    return null
  }
}

export function clearPendingCommandMarker(userId: string, companyId: string): void {
  const storage = getSessionStorage()
  if (!storage) {
    return
  }
  try {
    storage.removeItem(getStorageKey(userId, companyId))
  } catch {
    // ignore
  }
}

export function clearAllPendingCommandMarkers(): void {
  const storage = getSessionStorage()
  if (!storage) {
    return
  }
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i)
      if (key && key.startsWith(STORAGE_PREFIX)) {
        keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key)
    }
  } catch {
    // ignore
  }
}
