import { loadPendingCommandMarker } from '../acquisitions/pendingCommandStorage'
import { loadPendingPriceChangeMarker } from '../inventory/pendingPriceChangeStorage'
import { loadPendingTechnicalEventMarker } from '../inventory/pendingTechnicalEventStorage'
import { loadPendingReservationCommandMarker } from '../reservations/pendingReservationCommandStorage'
import { loadPendingSaleCommandMarker } from '../sales/pendingSaleCommandStorage'
import { loadPendingExchangeCommandMarker } from '../exchanges/pendingExchangeCommandStorage'
import { loadPendingMigrationCommandMarker } from '../migration/pendingMigrationCommandStorage'
import { loadPendingOpeningCommandMarker } from '../migration/pendingOpeningCommandStorage'
import { loadPendingPeriodClosingCommandMarker } from '../analytics/pendingPeriodClosingCommandStorage'

export function readPendingSections(userId: string, companyId: string) {
  return {
    acquisitions: loadPendingCommandMarker(userId, companyId),
    price: loadPendingPriceChangeMarker(userId, companyId),
    technical: loadPendingTechnicalEventMarker(userId, companyId),
    reservations: loadPendingReservationCommandMarker(userId, companyId),
    sales: loadPendingSaleCommandMarker(userId, companyId),
    exchanges: loadPendingExchangeCommandMarker(userId, companyId),
    migration: loadPendingMigrationCommandMarker(userId, companyId),
    opening: loadPendingOpeningCommandMarker(userId, companyId),
    periodClosing: loadPendingPeriodClosingCommandMarker(userId, companyId),
  }
}

const saleAdjustmentPrefix = 'hm.neg04.pending-sale-adjustment-command.v1:'

// Verificação sem parsing. Inclui todos os escopos que o logout local limparia.
export const PENDING_MARKER_PREFIXES = [
  'hm:est01:pending-command:',
  'hm:est02:pending-price-change:',
  'hm:est03:pending-technical-event:',
  'hm.neg01.pending-command.v1:',
  'hm.neg02.pending-command.v1:',
  'hm.neg03.pending-command.v1:',
  'hm.fin01.pending-command.v1:',
  'hm.mig02.pending-command.v1:',
  'hm.mig03.pending-opening.v1:',
  'hm.bi01.pending-period-closing-command.v1:',
  'hm.neg04.pending-inventory-disposal.v1:',
  saleAdjustmentPrefix,
]

export function hasPendingCommand(): boolean {
  try {
    const storage = window.sessionStorage
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i)
      if (PENDING_MARKER_PREFIXES.some((prefix) => key?.startsWith(prefix))) return true
    }
    return false
  } catch {
    // Sem acesso aos marcadores, não é seguro limpar a sessão por inatividade.
    return true
  }
}

export function clearSaleAdjustmentMarkers() {
  try {
    const storage = window.sessionStorage
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const key = storage.key(i)
      if (key?.startsWith(saleAdjustmentPrefix)) storage.removeItem(key)
    }
  } catch {
    // O armazenamento pode estar desabilitado.
  }
}
