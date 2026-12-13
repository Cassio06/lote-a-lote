import type { ExchangeCommandType } from './types'

const STORAGE_KEY_PREFIX = 'hm.neg03.pending-command.v1'

/**
 * Marcador estritamente opaco de tentativa de confirmação de troca pendente de reconciliação.
 * Nunca armazena valores monetários, contraparte, SKU, dados da peça recebida, volta ou notas.
 */
export interface PendingExchangeCommandMarker {
  readonly commandType: ExchangeCommandType
  readonly idempotencyKey: string
  readonly exchangeId?: string | null
  readonly deliveredItemId?: string | null
  readonly startedAt: string
}

export interface PendingExchangeCommandMarkerFilter {
  readonly commandType?: ExchangeCommandType
  readonly idempotencyKey?: string
  readonly exchangeId?: string | null
  readonly deliveredItemId?: string | null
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

function isValidCommandType(value: unknown): value is ExchangeCommandType {
  return value === 'confirm_exchange'
}

function sanitizeOptionalId(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function sanitizeMarker(raw: unknown): PendingExchangeCommandMarker | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const candidate = raw as Partial<PendingExchangeCommandMarker>
  if (
    isValidCommandType(candidate.commandType) &&
    typeof candidate.idempotencyKey === 'string' &&
    candidate.idempotencyKey.trim().length > 0 &&
    typeof candidate.startedAt === 'string' &&
    candidate.startedAt.trim().length > 0
  ) {
    return {
      commandType: candidate.commandType,
      idempotencyKey: candidate.idempotencyKey.trim(),
      exchangeId: sanitizeOptionalId(candidate.exchangeId),
      deliveredItemId: sanitizeOptionalId(candidate.deliveredItemId),
      startedAt: candidate.startedAt,
    }
  }
  return null
}

function readRawMarkers(storage: Storage, key: string): PendingExchangeCommandMarker[] {
  try {
    const raw = storage.getItem(key)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed
        .map((entry) => sanitizeMarker(entry))
        .filter((entry): entry is PendingExchangeCommandMarker => entry !== null)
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
  markers: readonly PendingExchangeCommandMarker[],
): boolean {
  try {
    if (markers.length === 0) {
      storage.removeItem(key)
      return true
    }
    const opaquePayload = markers.map((entry) => ({
      commandType: entry.commandType,
      idempotencyKey: entry.idempotencyKey,
      exchangeId: entry.exchangeId ?? null,
      deliveredItemId: entry.deliveredItemId ?? null,
      startedAt: entry.startedAt,
    }))
    storage.setItem(key, JSON.stringify(opaquePayload))
    const verified = readRawMarkers(storage, key)
    return markers.every((expected) =>
      verified.some(
        (actual) =>
          actual.commandType === expected.commandType &&
          actual.idempotencyKey === expected.idempotencyKey,
      ),
    )
  } catch {
    return false
  }
}

function matchesFilter(
  marker: PendingExchangeCommandMarker,
  filter?: PendingExchangeCommandMarkerFilter,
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
  if (
    filter.exchangeId !== undefined &&
    (marker.exchangeId ?? null) !== (filter.exchangeId ?? null)
  ) {
    return false
  }
  if (
    filter.deliveredItemId !== undefined &&
    (marker.deliveredItemId ?? null) !== (filter.deliveredItemId ?? null)
  ) {
    return false
  }
  return true
}

/**
 * Grava o marcador opaco em `sessionStorage` e retorna `true` somente quando a leitura
 * de volta confirma a gravação. Retorna `false` se o navegador bloquear Web Storage
 * (obrigando a UI a bloquear o envio com aviso recuperável antes de chamar o servidor).
 */
export function savePendingExchangeCommandMarker(
  userId: string,
  companyId: string,
  marker: PendingExchangeCommandMarker,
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

export function loadPendingExchangeCommandMarkers(
  userId: string,
  companyId: string,
  filter?: PendingExchangeCommandMarkerFilter,
): readonly PendingExchangeCommandMarker[] {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return []
  }
  const key = getStorageKey(userId, companyId)
  const markers = readRawMarkers(storage, key)
  return markers.filter((entry) => matchesFilter(entry, filter))
}

export function loadPendingExchangeCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingExchangeCommandMarkerFilter,
): PendingExchangeCommandMarker | null {
  const matching = loadPendingExchangeCommandMarkers(userId, companyId, filter)
  if (matching.length === 0) {
    return null
  }
  return matching[matching.length - 1] ?? null
}

/**
 * Remove apenas os marcadores correspondentes ao filtro informado (preservando outros
 * marcadores pendentes na mesma empresa).
 */
export function clearPendingExchangeCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingExchangeCommandMarkerFilter,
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

export function clearPendingExchangeCommandMarkersForUser(userId: string): void {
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

export function clearAllPendingExchangeCommandMarkers(): void {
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
