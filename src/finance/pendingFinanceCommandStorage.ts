import type { FinanceCommandType } from './types'

const STORAGE_KEY_PREFIX = 'hm.fin01.pending-command.v1'

/**
 * Marcador estritamente opaco de tentativa financeira pendente de reconciliação.
 * Nunca armazena valores, meios de pagamento, observações ou payload financeiro.
 */
export interface PendingFinanceCommandMarker {
  readonly commandType: FinanceCommandType
  readonly idempotencyKey: string
  readonly obligationId?: string | null
  readonly acquisitionId?: string | null
  readonly startedAt: string
}

export interface PendingFinanceCommandMarkerFilter {
  readonly commandType?: FinanceCommandType
  readonly idempotencyKey?: string
  readonly obligationId?: string | null
  readonly acquisitionId?: string | null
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

function sanitizeMarker(raw: unknown): PendingFinanceCommandMarker | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const candidate = raw as Partial<PendingFinanceCommandMarker>
  if (
    (candidate.commandType === 'create_financial_obligation' ||
      candidate.commandType === 'manage_cash_boxes' ||
      candidate.commandType === 'manage_fiscal_settings' ||
      candidate.commandType === 'manage_mei_obligations' ||
      candidate.commandType === 'manage_expense' ||
      candidate.commandType === 'record_owner_transfer' ||
      candidate.commandType === 'record_opening_settlement' ||
      candidate.commandType === 'record_financial_settlement' ||
      candidate.commandType === 'reverse_financial_settlement') &&
    typeof candidate.idempotencyKey === 'string' &&
    candidate.idempotencyKey.trim().length > 0 &&
    typeof candidate.startedAt === 'string' &&
    candidate.startedAt.trim().length > 0
  ) {
    return {
      commandType: candidate.commandType,
      idempotencyKey: candidate.idempotencyKey.trim(),
      obligationId:
        typeof candidate.obligationId === 'string' && candidate.obligationId.trim().length > 0
          ? candidate.obligationId.trim()
          : null,
      acquisitionId:
        typeof candidate.acquisitionId === 'string' && candidate.acquisitionId.trim().length > 0
          ? candidate.acquisitionId.trim()
          : null,
      startedAt: candidate.startedAt,
    }
  }
  return null
}

function readRawMarkers(storage: Storage, key: string): PendingFinanceCommandMarker[] {
  try {
    const raw = storage.getItem(key)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed
        .map((entry) => sanitizeMarker(entry))
        .filter((entry): entry is PendingFinanceCommandMarker => entry !== null)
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
  markers: readonly PendingFinanceCommandMarker[],
): boolean {
  try {
    if (markers.length === 0) {
      storage.removeItem(key)
      return true
    }
    // Persiste exclusivamente campos opacos (sem valores ou dados financeiros).
    const opaquePayload = markers.map((entry) => ({
      commandType: entry.commandType,
      idempotencyKey: entry.idempotencyKey,
      obligationId: entry.obligationId ?? null,
      acquisitionId: entry.acquisitionId ?? null,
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
  marker: PendingFinanceCommandMarker,
  filter?: PendingFinanceCommandMarkerFilter,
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
  if (filter.obligationId !== undefined && (marker.obligationId ?? null) !== (filter.obligationId ?? null)) {
    return false
  }
  if (
    filter.acquisitionId !== undefined &&
    (marker.acquisitionId ?? null) !== (filter.acquisitionId ?? null)
  ) {
    return false
  }
  return true
}

/**
 * Salva o marcador opaco em `sessionStorage` e retorna `true` somente quando a
 * gravação foi confirmada na leitura de volta. Retorna `false` se o navegador
 * não permitir persistência (impedindo envios sem recuperação segura após F5).
 */
export function savePendingFinanceCommandMarker(
  userId: string,
  companyId: string,
  marker: PendingFinanceCommandMarker,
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

export function loadPendingFinanceCommandMarkers(
  userId: string,
  companyId: string,
  filter?: PendingFinanceCommandMarkerFilter,
): readonly PendingFinanceCommandMarker[] {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return []
  }
  const key = getStorageKey(userId, companyId)
  const markers = readRawMarkers(storage, key)
  return markers.filter((entry) => matchesFilter(entry, filter))
}

export function loadPendingFinanceCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingFinanceCommandMarkerFilter,
): PendingFinanceCommandMarker | null {
  const matching = loadPendingFinanceCommandMarkers(userId, companyId, filter)
  if (matching.length === 0) {
    return null
  }
  return matching[matching.length - 1] ?? null
}

/**
 * Remove somente o marcador correspondente ao filtro informado (ou limpa o escopo
 * `(userId, companyId)` quando chamado sem filtro por compatibilidade).
 */
export function clearPendingFinanceCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingFinanceCommandMarkerFilter,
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
      // Sem ação se storage estiver bloqueado.
    }
    return
  }
  const existing = readRawMarkers(storage, key)
  const remaining = existing.filter((entry) => !matchesFilter(entry, filter))
  writeRawMarkers(storage, key, remaining)
}

export function clearPendingFinanceCommandMarkersForUser(userId: string): void {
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
