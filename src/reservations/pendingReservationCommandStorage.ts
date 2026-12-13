import type { ReservationCommandType } from './types'

const STORAGE_KEY_PREFIX = 'hm.neg01.pending-command.v1'

/**
 * Marcador estritamente opaco de tentativa de reserva pendente de reconciliação.
 * Nunca armazena valores, cliente, unidades, meios de pagamento ou motivos.
 */
export interface PendingReservationCommandMarker {
  readonly commandType: ReservationCommandType
  readonly idempotencyKey: string
  readonly reservationId?: string | null
  readonly startedAt: string
}

export interface PendingReservationCommandMarkerFilter {
  readonly commandType?: ReservationCommandType
  readonly idempotencyKey?: string
  readonly reservationId?: string | null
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

function isValidCommandType(value: unknown): value is ReservationCommandType {
  return (
    value === 'create_reservation' ||
    value === 'record_reservation_payment' ||
    value === 'record_reservation_refund' ||
    value === 'close_reservation'
  )
}

function sanitizeMarker(raw: unknown): PendingReservationCommandMarker | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const candidate = raw as Partial<PendingReservationCommandMarker>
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
      reservationId:
        typeof candidate.reservationId === 'string' && candidate.reservationId.trim().length > 0
          ? candidate.reservationId.trim()
          : null,
      startedAt: candidate.startedAt,
    }
  }
  return null
}

function readRawMarkers(storage: Storage, key: string): PendingReservationCommandMarker[] {
  try {
    const raw = storage.getItem(key)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed
        .map((entry) => sanitizeMarker(entry))
        .filter((entry): entry is PendingReservationCommandMarker => entry !== null)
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
  markers: readonly PendingReservationCommandMarker[],
): boolean {
  try {
    if (markers.length === 0) {
      storage.removeItem(key)
      return true
    }
    const opaquePayload = markers.map((entry) => ({
      commandType: entry.commandType,
      idempotencyKey: entry.idempotencyKey,
      reservationId: entry.reservationId ?? null,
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
  marker: PendingReservationCommandMarker,
  filter?: PendingReservationCommandMarkerFilter,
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
    filter.reservationId !== undefined &&
    (marker.reservationId ?? null) !== (filter.reservationId ?? null)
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
export function savePendingReservationCommandMarker(
  userId: string,
  companyId: string,
  marker: PendingReservationCommandMarker,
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

export function loadPendingReservationCommandMarkers(
  userId: string,
  companyId: string,
  filter?: PendingReservationCommandMarkerFilter,
): readonly PendingReservationCommandMarker[] {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return []
  }
  const key = getStorageKey(userId, companyId)
  const markers = readRawMarkers(storage, key)
  return markers.filter((entry) => matchesFilter(entry, filter))
}

export function loadPendingReservationCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingReservationCommandMarkerFilter,
): PendingReservationCommandMarker | null {
  const matching = loadPendingReservationCommandMarkers(userId, companyId, filter)
  if (matching.length === 0) {
    return null
  }
  return matching[matching.length - 1] ?? null
}

/**
 * Remove apenas os marcadores correspondentes ao filtro informado (preservando outros
 * marcadores pendentes na mesma empresa).
 */
export function clearPendingReservationCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingReservationCommandMarkerFilter,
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

export function clearPendingReservationCommandMarkersForUser(userId: string): void {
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

export function clearAllPendingReservationCommandMarkers(): void {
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
