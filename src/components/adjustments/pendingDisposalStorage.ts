/**
 * Marcador opaco de uma tentativa de descarte ainda sem resposta confirmada (NEG-04 / D-14).
 *
 * Guarda apenas o tipo do comando, a chave de idempotência, o id da unidade e o horário, em
 * `sessionStorage`, estritamente escopado por (usuário, empresa). Nunca persiste motivo, observação,
 * custo nem valores. Existe só para recuperar a tentativa após recarregar a página.
 */
export interface PendingDisposalMarker {
  readonly commandType: 'record_inventory_disposal'
  readonly idempotencyKey: string
  readonly itemId: string
  readonly startedAt: string
}

export const PENDING_DISPOSAL_STORAGE_PREFIX = 'hm.neg04.pending-inventory-disposal.v1'

function storageKey(userId: string, companyId: string): string {
  return `${PENDING_DISPOSAL_STORAGE_PREFIX}:${userId}:${companyId}`
}

function sessionStorageOrNull(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null
    return window.sessionStorage
  } catch {
    return null
  }
}

function sanitize(raw: unknown): PendingDisposalMarker | null {
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Partial<PendingDisposalMarker>
  if (
    candidate.commandType === 'record_inventory_disposal' &&
    typeof candidate.idempotencyKey === 'string' &&
    candidate.idempotencyKey.trim() !== '' &&
    typeof candidate.itemId === 'string' &&
    candidate.itemId.trim() !== '' &&
    typeof candidate.startedAt === 'string' &&
    candidate.startedAt.trim() !== ''
  ) {
    return {
      commandType: 'record_inventory_disposal',
      idempotencyKey: candidate.idempotencyKey.trim(),
      itemId: candidate.itemId.trim(),
      startedAt: candidate.startedAt.trim(),
    }
  }
  return null
}

/** Grava e confere a leitura: `false` quando o navegador não guarda o marcador. */
export function savePendingDisposalMarker(userId: string, companyId: string, marker: PendingDisposalMarker): boolean {
  const storage = sessionStorageOrNull()
  const normalized = sanitize(marker)
  if (!storage || !normalized) return false
  try {
    storage.setItem(storageKey(userId, companyId), JSON.stringify(normalized))
    const verified = loadPendingDisposalMarker(userId, companyId)
    return verified?.idempotencyKey === normalized.idempotencyKey && verified.itemId === normalized.itemId
  } catch {
    return false
  }
}

export function loadPendingDisposalMarker(userId: string, companyId: string): PendingDisposalMarker | null {
  const storage = sessionStorageOrNull()
  if (!storage) return null
  const key = storageKey(userId, companyId)
  try {
    const raw = storage.getItem(key)
    if (raw === null) return null
    const marker = sanitize(JSON.parse(raw))
    if (!marker) storage.removeItem(key)
    return marker
  } catch {
    try {
      storage.removeItem(key)
    } catch {
      // Sem armazenamento utilizável, não há o que limpar.
    }
    return null
  }
}

/** Limpa só o marcador da chave informada; outra tentativa gravada depois permanece. */
export function clearPendingDisposalMarker(userId: string, companyId: string, idempotencyKey?: string): void {
  const storage = sessionStorageOrNull()
  if (!storage) return
  try {
    if (idempotencyKey !== undefined) {
      const current = loadPendingDisposalMarker(userId, companyId)
      if (current && current.idempotencyKey !== idempotencyKey) return
    }
    storage.removeItem(storageKey(userId, companyId))
  } catch {
    // Ignora: sem armazenamento utilizável, não há marcador a limpar.
  }
}

function removeKeys(match: (key: string) => boolean): void {
  const storage = sessionStorageOrNull()
  if (!storage) return
  try {
    const keys: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key !== null && match(key)) keys.push(key)
    }
    for (const key of keys) storage.removeItem(key)
  } catch {
    // Ignora: sem armazenamento utilizável, não há marcador a limpar.
  }
}

export function clearPendingDisposalMarkersForUser(userId: string): void {
  removeKeys((key) => key.startsWith(`${PENDING_DISPOSAL_STORAGE_PREFIX}:${userId}:`))
}

export function clearAllPendingDisposalMarkers(): void {
  removeKeys((key) => key.startsWith(`${PENDING_DISPOSAL_STORAGE_PREFIX}:`))
}

/** Remove os marcadores de qualquer outro usuário ou empresa, preservando o par ativo. */
export function clearPendingDisposalMarkersExcept(userId: string, companyId: string): void {
  const keep = storageKey(userId, companyId)
  removeKeys((key) => key.startsWith(`${PENDING_DISPOSAL_STORAGE_PREFIX}:`) && key !== keep)
}
