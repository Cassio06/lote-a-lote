/**
 * Limpeza do estado de sessão dos ajustes pós-venda e do descarte (NEG-04).
 *
 * O App chama `clearAllAdjustmentSessionState` ao encerrar ou perder a sessão. Cada seção chama
 * `clearAdjustmentMarkersOutsideScope` ao montar, para que marcadores de outro usuário ou empresa
 * nunca sobrevivam à troca de contexto na mesma aba.
 */
import { resetAllAdjustmentCommandControllers } from './adjustmentCommandController'
import { resetAllDisposalCommandControllers } from './disposalCommandController'
import { clearAllPendingDisposalMarkers, clearPendingDisposalMarkersExcept } from './pendingDisposalStorage'

/**
 * Prefixo do armazenamento de `src/sales/pendingSaleAdjustmentCommandStorage.ts`, que não o exporta
 * nem oferece limpeza total. Um teste grava um marcador pela API real e confere a remoção, para
 * denunciar qualquer divergência futura.
 */
export const SALE_ADJUSTMENT_MARKER_PREFIX = 'hm.neg04.pending-sale-adjustment-command.v1'

function sessionStorageOrNull(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null
    return window.sessionStorage
  } catch {
    return null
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
    // Sem armazenamento utilizável, não há marcador a limpar.
  }
}

/** Fim de sessão: apaga todos os marcadores e reinicia os controladores em memória. */
export function clearAllAdjustmentSessionState(): void {
  removeKeys((key) => key.startsWith(`${SALE_ADJUSTMENT_MARKER_PREFIX}:`))
  clearAllPendingDisposalMarkers()
  resetAllAdjustmentCommandControllers()
  resetAllDisposalCommandControllers()
}

/** Troca de usuário ou empresa: mantém somente os marcadores do par ativo. */
export function clearAdjustmentMarkersOutsideScope(userId: string, companyId: string): void {
  const keep = `${SALE_ADJUSTMENT_MARKER_PREFIX}:${userId}:${companyId}`
  removeKeys((key) => key.startsWith(`${SALE_ADJUSTMENT_MARKER_PREFIX}:`) && key !== keep)
  clearPendingDisposalMarkersExcept(userId, companyId)
}
