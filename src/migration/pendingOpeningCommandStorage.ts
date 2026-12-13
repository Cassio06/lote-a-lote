import type { OpeningCommandType } from './openingTypes'

const STORAGE_KEY_PREFIX = 'hm.mig03.pending-opening.v1'

/**
 * Marcador estritamente opaco de tentativa de confirmação da abertura (MIG-03)
 * pendente de reconciliação.
 *
 * Nunca armazena itens de estoque, saldos, valores monetários, nomes de arquivos,
 * notas ou qualquer conteúdo revisado — apenas tipo do comando, chave idempotente,
 * versão canônica da revisão e timestamp de início, escopados por usuário e empresa.
 */
export interface PendingOpeningCommandMarker {
  readonly commandType: OpeningCommandType
  readonly idempotencyKey: string
  readonly reviewVersion: string
  readonly startedAt: string
}

export interface PendingOpeningCommandMarkerFilter {
  readonly commandType?: OpeningCommandType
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

function isValidCommandType(value: unknown): value is OpeningCommandType {
  return value === 'confirm_opening'
}

function sanitizeNonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function sanitizeMarker(raw: unknown): PendingOpeningCommandMarker | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const candidate = raw as Partial<PendingOpeningCommandMarker>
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

function readRawMarkers(storage: Storage, key: string): PendingOpeningCommandMarker[] {
  try {
    const raw = storage.getItem(key)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed
        .map((entry) => sanitizeMarker(entry))
        .filter((entry): entry is PendingOpeningCommandMarker => entry !== null)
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
  markers: readonly PendingOpeningCommandMarker[],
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
  marker: PendingOpeningCommandMarker,
  filter?: PendingOpeningCommandMarkerFilter,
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
export function savePendingOpeningCommandMarker(
  userId: string,
  companyId: string,
  marker: PendingOpeningCommandMarker,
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

export function loadPendingOpeningCommandMarkers(
  userId: string,
  companyId: string,
  filter?: PendingOpeningCommandMarkerFilter,
): readonly PendingOpeningCommandMarker[] {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return []
  }
  const key = getStorageKey(userId, companyId)
  const markers = readRawMarkers(storage, key)
  return markers.filter((entry) => matchesFilter(entry, filter))
}

export function loadPendingOpeningCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingOpeningCommandMarkerFilter,
): PendingOpeningCommandMarker | null {
  const matching = loadPendingOpeningCommandMarkers(userId, companyId, filter)
  if (matching.length === 0) {
    return null
  }
  return matching[matching.length - 1] ?? null
}

/**
 * Remove apenas os marcadores correspondentes ao filtro informado (preservando
 * outros marcadores pendentes na mesma empresa).
 */
export function clearPendingOpeningCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingOpeningCommandMarkerFilter,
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

export function clearPendingOpeningCommandMarkersForUser(userId: string): void {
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

export function clearAllPendingOpeningCommandMarkers(): void {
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
