import { clearClosingDrafts } from './closingDraftStorage'
import {
  BI01_CLOSING_COMMAND_TYPE,
  type CompetenceMonthKey,
  type ConcreteAnalyticsDataSource,
} from './types'

export const PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX =
  'hm.bi01.pending-period-closing-command.v1' as const

const COMPETENCE_KEY_REGEX = /^\d{4}-(?:0[1-9]|1[0-2])$/
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/

/**
 * Marcador estritamente opaco de tentativa de fechamento mensal (BI-01 / CA-37)
 * pendente de reconciliação após falha de rede ou recarga da página.
 *
 * Nunca armazena lucros, despesas, contagens, observações ou qualquer dado financeiro —
 * apenas o tipo do comando, a chave de idempotência, a fonte, a competência (`YYYY-MM`),
 * o fingerprint SHA-256 conferido e o timestamp de início, escopados por usuário e empresa.
 */
export interface PendingPeriodClosingCommandMarker {
  readonly commandType: typeof BI01_CLOSING_COMMAND_TYPE
  readonly idempotencyKey: string
  readonly source: ConcreteAnalyticsDataSource
  readonly competenceKey: CompetenceMonthKey
  readonly evidenceFingerprint: string
  readonly startedAt: string
}

export interface PendingPeriodClosingCommandMarkerFilter {
  readonly commandType?: typeof BI01_CLOSING_COMMAND_TYPE
  readonly idempotencyKey?: string
  readonly source?: ConcreteAnalyticsDataSource
  readonly competenceKey?: CompetenceMonthKey
  readonly evidenceFingerprint?: string
}

function getStorageKey(userId: string, companyId: string): string {
  return `${PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX}:${userId}:${companyId}`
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

function sanitizeNonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function isConcreteSource(value: unknown): value is ConcreteAnalyticsDataSource {
  return value === 'operational' || value === 'legacy'
}

function isCompetenceMonthKey(value: unknown): value is CompetenceMonthKey {
  return typeof value === 'string' && COMPETENCE_KEY_REGEX.test(value.trim())
}

function sanitizeMarker(raw: unknown): PendingPeriodClosingCommandMarker | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const candidate = raw as Partial<PendingPeriodClosingCommandMarker>
  const idempotencyKey = sanitizeNonEmpty(candidate.idempotencyKey)
  const startedAt = sanitizeNonEmpty(candidate.startedAt)
  const rawFingerprint = sanitizeNonEmpty(candidate.evidenceFingerprint)?.toLowerCase() ?? null

  if (
    candidate.commandType === BI01_CLOSING_COMMAND_TYPE &&
    idempotencyKey &&
    idempotencyKey.length <= 128 &&
    isConcreteSource(candidate.source) &&
    isCompetenceMonthKey(candidate.competenceKey) &&
    rawFingerprint &&
    SHA256_HEX_REGEX.test(rawFingerprint) &&
    startedAt
  ) {
    return {
      commandType: BI01_CLOSING_COMMAND_TYPE,
      idempotencyKey,
      source: candidate.source,
      competenceKey: candidate.competenceKey.trim() as CompetenceMonthKey,
      evidenceFingerprint: rawFingerprint,
      startedAt,
    }
  }
  return null
}

function readRawMarkers(storage: Storage, key: string): PendingPeriodClosingCommandMarker[] {
  try {
    const raw = storage.getItem(key)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed
        .map((entry) => sanitizeMarker(entry))
        .filter((entry): entry is PendingPeriodClosingCommandMarker => entry !== null)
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
  markers: readonly PendingPeriodClosingCommandMarker[],
): boolean {
  try {
    if (markers.length === 0) {
      storage.removeItem(key)
      return true
    }
    const opaquePayload = markers.map((entry) => ({
      commandType: entry.commandType,
      idempotencyKey: entry.idempotencyKey,
      source: entry.source,
      competenceKey: entry.competenceKey,
      evidenceFingerprint: entry.evidenceFingerprint,
      startedAt: entry.startedAt,
    }))
    storage.setItem(key, JSON.stringify(opaquePayload))
    const verified = readRawMarkers(storage, key)
    return markers.every((expected) =>
      verified.some(
        (actual) =>
          actual.commandType === expected.commandType &&
          actual.idempotencyKey === expected.idempotencyKey &&
          actual.source === expected.source &&
          actual.competenceKey === expected.competenceKey &&
          actual.evidenceFingerprint === expected.evidenceFingerprint,
      ),
    )
  } catch {
    return false
  }
}

function matchesFilter(
  marker: PendingPeriodClosingCommandMarker,
  filter?: PendingPeriodClosingCommandMarkerFilter,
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
  if (filter.source !== undefined && marker.source !== filter.source) {
    return false
  }
  if (filter.competenceKey !== undefined && marker.competenceKey !== filter.competenceKey) {
    return false
  }
  if (
    filter.evidenceFingerprint !== undefined &&
    marker.evidenceFingerprint !== filter.evidenceFingerprint.trim().toLowerCase()
  ) {
    return false
  }
  return true
}

function removeKeys(match: (key: string) => boolean): void {
  const storage = getSessionStorageSafe()
  if (!storage) {
    return
  }
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i)
      if (key && match(key)) {
        keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key)
    }
  } catch {
    // ignore storage errors on cleanup
  }
}

/**
 * Grava o marcador opaco em `sessionStorage` e retorna `true` somente quando a
 * leitura de confirmação valida a persistência. Retorna `false` se o navegador
 * bloquear Web Storage ou se os dados forem inválidos, permitindo que a UI
 * bloqueie o envio antes de chamar o servidor.
 */
export function savePendingPeriodClosingCommandMarker(
  userId: string,
  companyId: string,
  marker: PendingPeriodClosingCommandMarker,
): boolean {
  const normalizedUser = sanitizeNonEmpty(userId)
  const normalizedCompany = sanitizeNonEmpty(companyId)
  if (!normalizedUser || !normalizedCompany) {
    return false
  }
  const storage = getSessionStorageSafe()
  if (!storage) {
    return false
  }
  const normalized = sanitizeMarker(marker)
  if (!normalized) {
    return false
  }
  const key = getStorageKey(normalizedUser, normalizedCompany)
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

export function loadPendingPeriodClosingCommandMarkers(
  userId: string,
  companyId: string,
  filter?: PendingPeriodClosingCommandMarkerFilter,
): readonly PendingPeriodClosingCommandMarker[] {
  const normalizedUser = sanitizeNonEmpty(userId)
  const normalizedCompany = sanitizeNonEmpty(companyId)
  if (!normalizedUser || !normalizedCompany) {
    return []
  }
  const storage = getSessionStorageSafe()
  if (!storage) {
    return []
  }
  const key = getStorageKey(normalizedUser, normalizedCompany)
  return readRawMarkers(storage, key).filter((entry) => matchesFilter(entry, filter))
}

export function loadPendingPeriodClosingCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingPeriodClosingCommandMarkerFilter,
): PendingPeriodClosingCommandMarker | null {
  const matching = loadPendingPeriodClosingCommandMarkers(userId, companyId, filter)
  if (matching.length === 0) {
    return null
  }
  return matching[matching.length - 1] ?? null
}

export function clearPendingPeriodClosingCommandMarker(
  userId: string,
  companyId: string,
  filter?: PendingPeriodClosingCommandMarkerFilter,
): void {
  const normalizedUser = sanitizeNonEmpty(userId)
  const normalizedCompany = sanitizeNonEmpty(companyId)
  if (!normalizedUser || !normalizedCompany) {
    return
  }
  const storage = getSessionStorageSafe()
  if (!storage) {
    return
  }
  const key = getStorageKey(normalizedUser, normalizedCompany)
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

export function clearPendingPeriodClosingCommandMarkersForUser(userId: string): void {
  const normalizedUser = sanitizeNonEmpty(userId)
  if (!normalizedUser) {
    return
  }
  const prefix = `${PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX}:${normalizedUser}:`
  removeKeys((key) => key.startsWith(prefix))
}

export function clearPendingPeriodClosingCommandMarkersExcept(
  userId: string,
  companyId: string,
): void {
  const normalizedUser = sanitizeNonEmpty(userId)
  const normalizedCompany = sanitizeNonEmpty(companyId)
  if (!normalizedUser || !normalizedCompany) {
    return
  }
  const keepKey = getStorageKey(normalizedUser, normalizedCompany)
  const prefix = `${PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX}:`
  removeKeys((key) => key.startsWith(prefix) && key !== keepKey)
}

export function clearAllPendingPeriodClosingCommandMarkers(): void {
  const prefix = `${PENDING_PERIOD_CLOSING_STORAGE_KEY_PREFIX}:`
  removeKeys((key) => key.startsWith(prefix))
  // Mesmo momento de fim de sessão ou troca de empresa: o texto digitado não passa adiante.
  clearClosingDrafts()
}
