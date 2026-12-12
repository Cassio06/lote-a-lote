import type { SaleAdjustmentCommandType } from './types'

const STORAGE_KEY_PREFIX = 'hm.neg04.pending-sale-adjustment-command.v1'

/**
 * Marcador estritamente opaco de tentativa pós-venda NEG-04 pendente de reconciliação
 * (ajuste/devolução, reembolso efetivo ou recuperação documentada de encargo).
 * Nunca armazena valores monetários, motivos, meios ou observações.
 */
export interface PendingSaleAdjustmentCommandMarker {
  readonly commandType: SaleAdjustmentCommandType
  readonly idempotencyKey: string
  readonly saleId: string
  readonly startedAt: string
}

export interface PendingSaleAdjustmentCommandMarkerFilter {
  readonly commandType?: SaleAdjustmentCommandType
  readonly idempotencyKey?: string
  readonly saleId?: string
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

function isValidCommandType(value: unknown): value is SaleAdjustmentCommandType {
  return (
    value === 'record_sale_adjustment' ||
    value === 'record_sale_refund' ||
    value === 'record_sale_charge_recovery'
  )
}

function sanitizeMarker(raw: unknown): PendingSaleAdjustmentCommandMarker | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const candidate = raw as Partial<PendingSaleAdjustmentCommandMarker>
  if (
    isValidCommandType(candidate.commandType) &&
    typeof candidate.idempotencyKey === 'string' &&
    candidate.idempotencyKey.trim().length > 0 &&
    typeof candidate.saleId === 'string' &&
    candidate.saleId.trim().length > 0 &&
    typeof candidate.startedAt === 'string' &&
    candidate.startedAt.trim().length > 0
  ) {
    return {
      commandType: candidate.commandType,
      idempotencyKey: candidate.idempotencyKey.trim(),
      saleId: candidate.saleId.trim(),
      startedAt: candidate.startedAt,
    }
  }
  return null
}

function readRawMarkers(storage: Storage, key: string): PendingSaleAdjustmentCommandMarker[] {
  try {
    const raw = storage.getItem(key)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((entry) => sanitizeMarker(entry))
      .filter((entry): entry is PendingSaleAdjustmentCommandMarker => entry !== null)
  } catch {
    return []
  }
}

function writeRawMarkers(
  storage: Storage,
  key: string,
  markers: readonly PendingSaleAdjustmentCommandMarker[],
): boolean {
  try {
    if (markers.length === 0) {
      storage.removeItem(key)
      return true
    }
    const opaquePayload = markers.map((entry) => ({
      commandType: entry.commandType,
      idempotencyKey: entry.idempotencyKey,
      saleId: entry.saleId,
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
  marker: PendingSaleAdjustmentCommandMarker,
  filter?: PendingSaleAdjustmentCommandMarkerFilter,
): boolean {
  if (!filter) return true
  if (filter.commandType !== undefined && marker.commandType !== filter.commandType) return false
  if (filter.idempotencyKey !== undefined && marker.idempotencyKey !== filter.idempotencyKey) {
    return false
  }
  if (filter.saleId !== undefined && marker.saleId !== filter.saleId) return false
  return true
}

export function savePendingSaleAdjustmentCommandMarker(
  userId: string,
  companyId: string,
  marker: PendingSaleAdjustmentCommandMarker,
): boolean {
  const storage = getSessionStorageSafe()
  if (!storage) return false
  const normalized = sanitizeMarker(marker)
  if (!normalized) return false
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

export function loadPendingSaleAdjustmentCommandMarkers(
  userId: string,
  companyId: string,
  filter?: PendingSaleAdjustmentCommandMarkerFilter,
): readonly PendingSaleAdjustmentCommandMarker[] {
  const storage = getSessionStorageSafe()
  if (!storage) return []
  const key = getStorageKey(userId, companyId)
  return readRawMarkers(storage, key).filter((entry) => matchesFilter(entry, filter))
}

export function clearPendingSaleAdjustmentCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingSaleAdjustmentCommandMarkerFilter,
): void {
  const storage = getSessionStorageSafe()
  if (!storage) return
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

export function clearPendingSaleAdjustmentCommandMarkersForUser(userId: string): void {
  const storage = getSessionStorageSafe()
  if (!storage) return
  const prefix = `${STORAGE_KEY_PREFIX}:${userId}:`
  try {
    const keys: string[] = []
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i)
      if (k && k.startsWith(prefix)) keys.push(k)
    }
    for (const k of keys) storage.removeItem(k)
  } catch {
    // ignore
  }
}
