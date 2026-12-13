import { formatBrlCents, generateIdempotencyKey } from '../../domain/acquisitions'
import type { MoneyCents } from '../../domain/contracts'
import { isExitedStatus } from '../../domain/inventory'
import {
  clearAllPendingPriceChangeMarkers,
  clearPendingPriceChangeMarker,
  savePendingPriceChangeMarker,
} from '../../inventory/pendingPriceChangeStorage'
import {
  clearAllPendingTechnicalEventMarkers,
  clearPendingTechnicalEventMarker,
  savePendingTechnicalEventMarker,
} from '../../inventory/pendingTechnicalEventStorage'
import {
  isUncertainInventoryOutcome,
  type InventoryListItem,
  type InventoryService,
} from '../../inventory/types'

/** Contexto comum das ações rápidas da lista de estoque. */
export interface QuickMutationContext {
  readonly service: InventoryService
  readonly userId: string
  readonly companyId: string
  /** Data de negócio da empresa (vinda da própria listagem). */
  readonly businessDate: string
  /** Chamado sempre que um marcador de pendência é gravado ou removido. */
  readonly onMarkersChanged: () => void
  readonly onSessionExpired: () => void
}

/**
 * done: gravado; failed: recusado com segurança (nada foi gravado);
 * pending: resultado incerto que não pôde ser resolvido, o marcador fica para a reconciliação da lista;
 * session: a sessão expirou.
 */
export type QuickOutcome =
  | { readonly status: 'done'; readonly message: string }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'pending'; readonly message: string }
  | { readonly status: 'session' }

export const RELEASE_SUMMARY = 'Liberada da triagem'

/** Só unidades do primeiro ciclo: após devolução a liberação exige avaliação aprovada, feita no detalhe. */
export function canReleaseFromTriage(row: InventoryListItem, service: InventoryService | null): boolean {
  return (
    Boolean(service?.recordTechnicalEvent) &&
    row.item.operational_status === 'pending_inspection' &&
    (row.cycleNumber ?? 1) === 1
  )
}

export function canChangeListedPrice(row: InventoryListItem): boolean {
  return !isExitedStatus(row.item.operational_status)
}

export function canSellRow(row: InventoryListItem, onSellItem: unknown): boolean {
  return row.item.operational_status === 'available' && Boolean(onSellItem)
}

export function canReserveRow(row: InventoryListItem, onReserveItem: unknown): boolean {
  return row.item.operational_status === 'available' && Boolean(onReserveItem)
}

/** Registra uma inspeção com situação Disponível, com o mesmo payload e a mesma reconciliação do registro técnico. */
export async function releaseFromTriage(
  ctx: QuickMutationContext,
  row: InventoryListItem,
): Promise<QuickOutcome> {
  const { service, userId, companyId } = ctx
  const { item } = row
  if (!service.recordTechnicalEvent) {
    return { status: 'failed', message: 'O registro de inspeção não está disponível neste ambiente.' }
  }
  const payload = {
    companyId,
    idempotencyKey: generateIdempotencyKey('est03-tech'),
    itemId: item.id,
    expectedVersion: item.version,
    recordKind: 'inspection' as const,
    businessDate: ctx.businessDate,
    summary: RELEASE_SUMMARY,
    targetStatus: 'available' as const,
    newCondition: null,
    relatedEventId: null,
    directCostCents: null,
    costDescription: null,
    details: { tested_status: 'not_evaluated', physical_opening: 'not_evaluated' },
  }

  savePendingTechnicalEventMarker(userId, companyId, {
    commandType: 'record_inventory_item_technical_event',
    idempotencyKey: payload.idempotencyKey,
    itemId: item.id,
    startedAt: new Date().toISOString(),
  })
  ctx.onMarkersChanged()

  const result = await service.recordTechnicalEvent(payload)
  if (result.ok) {
    clearPendingTechnicalEventMarker(userId, companyId)
    ctx.onMarkersChanged()
    return { status: 'done', message: 'Liberada e disponível para venda.' }
  }
  if (result.code === 'session_expired') {
    clearAllPendingTechnicalEventMarkers()
    ctx.onMarkersChanged()
    ctx.onSessionExpired()
    return { status: 'session' }
  }
  if (!isUncertainInventoryOutcome(result.code)) {
    clearPendingTechnicalEventMarker(userId, companyId)
    ctx.onMarkersChanged()
    return { status: 'failed', message: result.message }
  }

  // Resultado incerto: consulta o recibo uma vez antes de decidir.
  const uncertainMessage =
    'Não foi possível confirmar se a liberação foi gravada. Use "Verificar registro anterior" no aviso da lista.'
  if (!service.checkTechnicalEvent) return { status: 'pending', message: uncertainMessage }
  const check = await service.checkTechnicalEvent(companyId, payload.idempotencyKey)
  if (!check.ok) {
    if (check.code === 'session_expired') {
      clearAllPendingTechnicalEventMarkers()
      ctx.onMarkersChanged()
      ctx.onSessionExpired()
      return { status: 'session' }
    }
    return { status: 'pending', message: uncertainMessage }
  }
  if (check.data.status === 'completed') {
    clearPendingTechnicalEventMarker(userId, companyId)
    ctx.onMarkersChanged()
    return { status: 'done', message: 'Liberada (recuperada com segurança, sem duplicação).' }
  }
  if (check.data.status === 'abandoned') {
    clearPendingTechnicalEventMarker(userId, companyId)
    ctx.onMarkersChanged()
    return { status: 'failed', message: 'A tentativa anterior estava cancelada no servidor. Tente liberar de novo.' }
  }
  return { status: 'pending', message: uncertainMessage }
}

/** Altera o preço anunciado com o mesmo comando, a mesma idempotência e a mesma reconciliação do detalhe. */
export async function changeRowPrice(
  ctx: QuickMutationContext,
  row: InventoryListItem,
  newListedPriceCents: MoneyCents,
): Promise<QuickOutcome> {
  const { service, userId, companyId } = ctx
  const { item } = row
  const payload = {
    companyId,
    idempotencyKey: generateIdempotencyKey('est02-price'),
    itemId: item.id,
    expectedVersion: item.version,
    newListedPriceCents,
  }

  savePendingPriceChangeMarker(userId, companyId, {
    commandType: 'change_inventory_item_listed_price',
    idempotencyKey: payload.idempotencyKey,
    itemId: item.id,
    startedAt: new Date().toISOString(),
  })
  ctx.onMarkersChanged()

  const result = await service.changeListedPrice(payload)
  if (result.ok) {
    clearPendingPriceChangeMarker(userId, companyId)
    ctx.onMarkersChanged()
    return { status: 'done', message: `Preço anunciado em ${formatBrlCents(result.data.listedPriceCents)}.` }
  }
  if (result.code === 'session_expired') {
    clearAllPendingPriceChangeMarkers()
    ctx.onMarkersChanged()
    ctx.onSessionExpired()
    return { status: 'session' }
  }
  if (!isUncertainInventoryOutcome(result.code)) {
    clearPendingPriceChangeMarker(userId, companyId)
    ctx.onMarkersChanged()
    return { status: 'failed', message: result.message }
  }

  const uncertainMessage =
    'Não foi possível confirmar se o preço foi gravado. Use "Verificar alteração anterior" no aviso da lista.'
  const check = await service.checkPriceChange(companyId, payload.idempotencyKey)
  if (!check.ok) {
    if (check.code === 'session_expired') {
      clearAllPendingPriceChangeMarkers()
      ctx.onMarkersChanged()
      ctx.onSessionExpired()
      return { status: 'session' }
    }
    return { status: 'pending', message: uncertainMessage }
  }
  if (check.data.status === 'completed') {
    clearPendingPriceChangeMarker(userId, companyId)
    ctx.onMarkersChanged()
    return {
      status: 'done',
      message: `Preço recuperado com segurança: ${formatBrlCents(check.data.result.listedPriceCents)}.`,
    }
  }
  if (check.data.status === 'abandoned') {
    clearPendingPriceChangeMarker(userId, companyId)
    ctx.onMarkersChanged()
    return { status: 'failed', message: 'A tentativa anterior estava cancelada no servidor. Tente de novo.' }
  }
  return { status: 'pending', message: uncertainMessage }
}

export interface BatchFailure {
  readonly itemId: string
  readonly sku: string
  readonly message: string
}

export interface BatchReport {
  readonly total: number
  readonly succeeded: number
  readonly failures: readonly BatchFailure[]
  /** Unidades não processadas porque um resultado incerto ou a sessão expirada interrompeu o lote. */
  readonly skipped: readonly string[]
  readonly interruptedMessage: string | null
}

/**
 * Processa uma a uma. Falhas comuns não interrompem o lote; só resultado incerto (um único marcador de
 * pendência por vez) ou sessão expirada interrompem, e as restantes ficam como não processadas.
 */
export async function runBatch(
  rows: readonly InventoryListItem[],
  run: (row: InventoryListItem) => Promise<QuickOutcome>,
  onProgress: (done: number, total: number) => void,
): Promise<BatchReport> {
  const failures: BatchFailure[] = []
  const skipped: string[] = []
  let succeeded = 0
  let interruptedMessage: string | null = null
  onProgress(0, rows.length)
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (!row) continue
    if (interruptedMessage !== null) {
      skipped.push(row.item.sku)
      continue
    }
    const outcome = await run(row)
    if (outcome.status === 'done') succeeded += 1
    else if (outcome.status === 'failed') {
      failures.push({ itemId: row.item.id, sku: row.item.sku, message: outcome.message })
    } else if (outcome.status === 'pending') {
      failures.push({ itemId: row.item.id, sku: row.item.sku, message: outcome.message })
      interruptedMessage = outcome.message
    } else {
      interruptedMessage = 'A sessão expirou. Entre novamente para continuar.'
    }
    onProgress(index + 1, rows.length)
  }
  return { total: rows.length, succeeded, failures, skipped, interruptedMessage }
}
