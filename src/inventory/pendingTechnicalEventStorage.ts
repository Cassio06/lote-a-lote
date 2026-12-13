/**
 * Armazena apenas metadados opacos (tipo de comando, chave de idempotência e itemId)
 * em `sessionStorage`, estritamente escopados por (userId, companyId).
 *
 * Nunca persiste valores de custo, descrições de avaria ou notas técnicas em Web Storage,
 * e é limpo imediatamente ao sair ou expirar a sessão (contrato EST-01/EST-02).
 */
export interface PendingTechnicalEventMarker {
  readonly commandType: 'record_inventory_item_technical_event'
  readonly idempotencyKey: string
  readonly itemId: string
  readonly startedAt: string
}

const STORAGE_PREFIX = 'hm:est03:pending-technical-event:'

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

export function savePendingTechnicalEventMarker(
  userId: string,
  companyId: string,
  marker: PendingTechnicalEventMarker,
): void {
  const storage = getSessionStorage()
  if (!storage) {
    return
  }
  try {
    storage.setItem(getStorageKey(userId, companyId), JSON.stringify(marker))
  } catch {
    // Falha silenciosa em navegadores restritivos; a trava em memória continua protegendo.
  }
}

export function loadPendingTechnicalEventMarker(
  userId: string,
  companyId: string,
): PendingTechnicalEventMarker | null {
  const storage = getSessionStorage()
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(getStorageKey(userId, companyId))
    if (!raw) {
      return null
    }
    const parsed = JSON.parse(raw) as Partial<PendingTechnicalEventMarker> | null
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.commandType !== 'record_inventory_item_technical_event' ||
      typeof parsed.idempotencyKey !== 'string' ||
      parsed.idempotencyKey.trim().length === 0 ||
      typeof parsed.itemId !== 'string' ||
      parsed.itemId.trim().length === 0
    ) {
      storage.removeItem(getStorageKey(userId, companyId))
      return null
    }
    return {
      commandType: 'record_inventory_item_technical_event',
      idempotencyKey: parsed.idempotencyKey.trim(),
      itemId: parsed.itemId.trim(),
      startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : new Date().toISOString(),
    }
  } catch {
    return null
  }
}

export function clearPendingTechnicalEventMarker(userId: string, companyId: string): void {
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

export function clearAllPendingTechnicalEventMarkers(): void {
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
