import { describeCycleUnitCost, describeTotalUnitCost, type TotalUnitCostDescription } from '../domain/technicalEvents'
import type { InventoryListItem } from './types'

/**
 * Descrição do custo total da unidade, no mesmo critério do CSV do estoque.
 *
 * - Ciclo 1: custo atribuído da compra + custos diretos. Só descreve quando há custos diretos, a menos que
 *   `always` seja verdadeiro (ficha da unidade, que sempre mostra o total).
 * - Ciclo 2 em diante: base do ciclo (`cycleBaseCostCents`, que já inclui os custos herdados da venda
 *   anterior) + gastos deste ciclo. O custo original da compra não entra na conta, para o total fechar.
 */
export function describeInventoryRowTotalCost(
  row: Pick<
    InventoryListItem,
    'item' | 'costState' | 'directCostCents' | 'totalCostCents' | 'cycleNumber' | 'cycleBaseCostCents'
  >,
  options: { readonly always?: boolean } = {},
): TotalUnitCostDescription | null {
  const cycleNumber = row.cycleNumber ?? 1
  const allocated = row.item.allocated_cost_cents
  const direct = row.directCostCents ?? null
  if (cycleNumber > 1) {
    return describeCycleUnitCost(
      row.costState,
      cycleNumber,
      allocated,
      row.cycleBaseCostCents ?? null,
      direct,
      row.totalCostCents ?? null,
    )
  }
  if (!options.always && direct === null) {
    return null
  }
  const total = options.always
    ? row.totalCostCents !== undefined
      ? row.totalCostCents
      : allocated
    : (row.totalCostCents ?? null)
  return describeTotalUnitCost(row.costState, allocated, direct, total)
}
