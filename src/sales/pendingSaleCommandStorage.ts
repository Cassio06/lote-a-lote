import type { SaleCommandType } from './types'

const STORAGE_KEY_PREFIX = 'hm.neg02.pending-command.v1'

/**
 * Marcador estritamente opaco de tentativa de venda, recebimento, garantia ou liquidação de encargo
 * pendente de reconciliação.
 * Nunca armazena valores monetários, cliente, unidades, taxas, fretes, meios ou observações.
 */
export interface PendingSaleCommandMarker {
  readonly commandType: SaleCommandType
  readonly idempotencyKey: string
  readonly saleId?: string | null
  readonly reservationId?: string | null
  readonly startedAt: string
}

export interface PendingSaleCommandMarkerFilter {
  readonly commandType?: SaleCommandType
  readonly idempotencyKey?: string
  readonly saleId?: string | null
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

function isValidCommandType(value: unknown): value is SaleCommandType {
  return (
    value === 'record_sale_warranty' ||
    value === 'confirm_sale' ||
    value === 'correct_sale_invoice' ||
    value === 'record_sale_receipt' ||
    value === 'record_sale_charge_settlement'
  )
}

function sanitizeOptionalId(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function sanitizeMarker(raw: unknown): PendingSaleCommandMarker | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const candidate = raw as Partial<PendingSaleCommandMarker>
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
      saleId: sanitizeOptionalId(candidate.saleId),
      reservationId: sanitizeOptionalId(candidate.reservationId),
      startedAt: candidate.startedAt,
    }
  }
  return null
}

function readRawMarkers(storage: Storage, key: string): PendingSaleCommandMarker[] {
  try {
    const raw = storage.getItem(key)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed
        .map((entry) => sanitizeMarker(entry))
        .filter((entry): entry is PendingSaleCommandMarker => entry !== null)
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
  markers: readonly PendingSaleCommandMarker[],
): boolean {
  try {
    if (markers.length === 0) {
      storage.removeItem(key)
      return true
    }
    const opaquePayload = markers.map((entry) => ({
      commandType: entry.commandType,
      idempotencyKey: entry.idempotencyKey,
      saleId: entry.saleId ?? null,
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
  marker: PendingSaleCommandMarker,
  filter?: PendingSaleCommandMarkerFilter,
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
  if (filter.saleId !== undefined && (marker.saleId ?? null) !== (filter.saleId ?? null)) {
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
export function savePendingSaleCommandMarker(
  userId: string,
  companyId: string,
  marker: PendingSaleCommandMarker,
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

export function loadPendingSaleCommandMarkers(
  userId: string,
  companyId: string,
  filter?: PendingSaleCommandMarkerFilter,
): readonly PendingSaleCommandMarker[] {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return []
  }
  const key = getStorageKey(userId, companyId)
  const markers = readRawMarkers(storage, key)
  return markers.filter((entry) => matchesFilter(entry, filter))
}

export function loadPendingSaleCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingSaleCommandMarkerFilter,
): PendingSaleCommandMarker | null {
  const matching = loadPendingSaleCommandMarkers(userId, companyId, filter)
  if (matching.length === 0) {
    return null
  }
  return matching[matching.length - 1] ?? null
}

/**
 * Remove apenas os marcadores correspondentes ao filtro informado (preservando outros
 * marcadores pendentes na mesma empresa).
 */
export function clearPendingSaleCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingSaleCommandMarkerFilter,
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

export function clearPendingSaleCommandMarkersForUser(userId: string): void {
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

export function clearAllPendingSaleCommandMarkers(): void {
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
