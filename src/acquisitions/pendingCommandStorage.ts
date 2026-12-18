import type { IdempotentCommandType } from './types'
import type { SupplierCommand } from './suppliers'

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

/**
 * Persiste apenas os metadados opacos do comando em `sessionStorage` e retorna
 * `true` somente quando a leitura de volta confirma que o marcador foi gravado.
 * Retorna `false` quando o armazenamento estiver indisponível ou bloqueado.
 */
export function savePendingCommandMarker(
  userId: string,
  companyId: string,
  marker: PendingCommandMarker,
): boolean {
  const storage = getSessionStorage()
  if (!storage) {
    return false
  }
  const normalizedKey = marker.idempotencyKey.trim()
  if (!normalizedKey) {
    return false
  }
  const opaquePayload: PendingCommandMarker = {
    commandType: marker.commandType,
    idempotencyKey: normalizedKey,
    ...(marker.acquisitionId ? { acquisitionId: marker.acquisitionId } : {}),
    startedAt: marker.startedAt,
  }
  try {
    storage.setItem(getStorageKey(userId, companyId), JSON.stringify(opaquePayload))
    const verified = loadPendingCommandMarker(userId, companyId)
    return (
      verified !== null &&
      verified.commandType === opaquePayload.commandType &&
      verified.idempotencyKey === opaquePayload.idempotencyKey
    )
  } catch {
    return false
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

export interface PendingSupplierCommand {
  readonly command: SupplierCommand
  readonly key: string
}

export function loadPendingSupplierCommand(userId: string, companyId: string): PendingSupplierCommand | null {
  try {
    const raw = getSessionStorage()?.getItem(`${getStorageKey(userId, companyId)}:suppliers`)
    if (!raw) return null
    const marker = JSON.parse(raw) as Partial<PendingSupplierCommand> | null
    if (typeof marker?.key === 'string' && marker.key &&
        (marker.command === 'manage_suppliers' || marker.command === 'update_acquisition_provenance')) {
      return { key: marker.key, command: marker.command }
    }
  } catch {
    // Ignore malformed or inaccessible storage.
  }
  return null
}

export function persistPendingSupplierCommand(userId: string, companyId: string, marker: PendingSupplierCommand | null): boolean {
  try {
    const storage = getSessionStorage()
    if (!storage) return false
    const key = `${getStorageKey(userId, companyId)}:suppliers`
    if (!marker) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify(marker))
    return true
  } catch {
    return false
  }
}
