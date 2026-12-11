import type { MigrationCommandType } from './confirmationTypes'

const STORAGE_KEY_PREFIX = 'hm.mig02.pending-command.v1'

/**
 * Marcador estritamente opaco de tentativa de confirmação de lote de migração
 * pendente de reconciliação (CA-33).
 *
 * Nunca armazena nomes de arquivos, descrições de produtos, valores monetários,
 * notas ou qualquer conteúdo de planilha — apenas chave idempotente, tipo do
 * comando, versão canônica da revisão e timestamp de início, escopados por
 * usuário e empresa.
 */
export interface PendingMigrationCommandMarker {
  readonly commandType: MigrationCommandType
  readonly idempotencyKey: string
  readonly reviewVersion: string
  readonly startedAt: string
}

export interface PendingMigrationCommandMarkerFilter {
  readonly commandType?: MigrationCommandType
  readonly idempotencyKey?: string
  readonly reviewVersion?: string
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

function isValidCommandType(value: unknown): value is MigrationCommandType {
  return value === 'confirm_migration_batch'
}

function sanitizeNonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function sanitizeMarker(raw: unknown): PendingMigrationCommandMarker | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const candidate = raw as Partial<PendingMigrationCommandMarker>
  const idempotencyKey = sanitizeNonEmpty(candidate.idempotencyKey)
  const reviewVersion = sanitizeNonEmpty(candidate.reviewVersion)
  const startedAt = sanitizeNonEmpty(candidate.startedAt)
  if (isValidCommandType(candidate.commandType) && idempotencyKey && reviewVersion && startedAt) {
    return {
      commandType: candidate.commandType,
      idempotencyKey,
      reviewVersion,
      startedAt,
    }
  }
  return null
}

function readRawMarkers(storage: Storage, key: string): PendingMigrationCommandMarker[] {
  try {
    const raw = storage.getItem(key)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed
        .map((entry) => sanitizeMarker(entry))
        .filter((entry): entry is PendingMigrationCommandMarker => entry !== null)
    }
    const single = sanitizeMarker(parsed)
    return single ? [single] : []
  } catch {
    return []
  }
}

function writeRawMarkers(
  storage: Storage,
  key: string,
  markers: readonly PendingMigrationCommandMarker[],
): boolean {
  try {
    if (markers.length === 0) {
      storage.removeItem(key)
      return true
    }
    const opaquePayload = markers.map((entry) => ({
      commandType: entry.commandType,
      idempotencyKey: entry.idempotencyKey,
      reviewVersion: entry.reviewVersion,
      startedAt: entry.startedAt,
    }))
    storage.setItem(key, JSON.stringify(opaquePayload))
    const verified = readRawMarkers(storage, key)
    return markers.every((expected) =>
      verified.some(
        (actual) =>
          actual.commandType === expected.commandType &&
          actual.idempotencyKey === expected.idempotencyKey &&
          actual.reviewVersion === expected.reviewVersion,
      ),
    )
  } catch {
    return false
  }
}

function matchesFilter(
  marker: PendingMigrationCommandMarker,
  filter?: PendingMigrationCommandMarkerFilter,
): boolean {
  if (!filter) {
    return true
  }
  if (filter.commandType !== undefined && marker.commandType !== filter.commandType) {
    return false
  }
  if (filter.idempotencyKey !== undefined && marker.idempotencyKey !== filter.idempotencyKey) {
    return false
  }
  if (filter.reviewVersion !== undefined && marker.reviewVersion !== filter.reviewVersion) {
    return false
  }
  return true
}

/**
 * Grava o marcador opaco em `sessionStorage` e retorna `true` somente quando a
 * leitura de confirmação valida a persistência. Retorna `false` se o navegador
 * bloquear Web Storage, permitindo que a UI bloqueie o envio antes de chamar o servidor.
 */
export function savePendingMigrationCommandMarker(
  userId: string,
  companyId: string,
  marker: PendingMigrationCommandMarker,
): boolean {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return false
  }
  const normalized = sanitizeMarker(marker)
  if (!normalized) {
    return false
  }
  const key = getStorageKey(userId, companyId)
  const existing = readRawMarkers(storage, key)
  const next = existing.filter(
    (entry) =>
      !(
        entry.commandType === normalized.commandType &&
        entry.idempotencyKey === normalized.idempotencyKey
      ),
  )
  next.push(normalized)
  return writeRawMarkers(storage, key, next)
}

export function loadPendingMigrationCommandMarkers(
  userId: string,
  companyId: string,
  filter?: PendingMigrationCommandMarkerFilter,
): readonly PendingMigrationCommandMarker[] {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return []
  }
  const key = getStorageKey(userId, companyId)
  const markers = readRawMarkers(storage, key)
  return markers.filter((entry) => matchesFilter(entry, filter))
}

export function loadPendingMigrationCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingMigrationCommandMarkerFilter,
): PendingMigrationCommandMarker | null {
  const matching = loadPendingMigrationCommandMarkers(userId, companyId, filter)
  if (matching.length === 0) {
    return null
  }
  return matching[matching.length - 1] ?? null
}

/**
 * Remove apenas os marcadores correspondentes ao filtro informado (preservando
 * outros marcadores pendentes na mesma empresa).
 */
export function clearPendingMigrationCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingMigrationCommandMarkerFilter,
): void {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return
  }
  const key = getStorageKey(userId, companyId)
  if (!filter) {
    try {
      storage.removeItem(key)
    } catch {
      // ignore
    }
    return
  }
  const existing = readRawMarkers(storage, key)
  const remaining = existing.filter((entry) => !matchesFilter(entry, filter))
  writeRawMarkers(storage, key, remaining)
}

export function clearPendingMigrationCommandMarkersForUser(userId: string): void {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return
  }
  const prefix = `${STORAGE_KEY_PREFIX}:${userId}:`
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i)
      if (key && key.startsWith(prefix)) {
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

export function clearAllPendingMigrationCommandMarkers(): void {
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
    // ignore
  }
}
