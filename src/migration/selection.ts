import { parseMoneyCents, type AggregateMoneyCents, type MoneyCents } from '../domain/contracts'
import type {
  PreparedSheetPreview,
  SheetLocalSelectionState,
  SheetLocalSelectionSummary,
} from './types'

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER)

function toSafeMoneyCents(value: AggregateMoneyCents): MoneyCents | null {
  if (value > MAX_SAFE_BIGINT || value < MIN_SAFE_BIGINT) {
    return null
  }
  return parseMoneyCents(Number(value), { allowNegative: true })
}

function getCandidateRows(preview: PreparedSheetPreview): readonly {
  readonly id: string
  readonly defaultSelected: boolean
  readonly requiresConfirmation: boolean
  readonly hasPendingReview: boolean
}[] {
  return preview.targetMode === 'initial_stock' ? preview.stockRows : preview.salesRows
}

/**
 * Cria o estado inicial de seleção local em memória para uma aba preparada.
 * Padrão reversível de preparação (CA-26): somente linhas sem pendências e com
 * `defaultSelected === true` iniciam marcadas; linhas pendentes iniciam desmarcadas.
 */
export function createInitialSheetSelection(
  preview: PreparedSheetPreview,
): SheetLocalSelectionState {
  const candidates = getCandidateRows(preview)
  const selectedRowIds = candidates.filter((row) => row.defaultSelected).map((row) => row.id)

  return {
    sheetKey: preview.sheetKey,
    selectedRowIds,
    confirmedPendingRowIds: [],
  }
}

/**
 * Alterna a seleção local de uma linha em memória.
 * Ao marcar uma linha com `requiresConfirmation`, registra a confirmação local em
 * `confirmedPendingRowIds` (e remove ao desmarcar).
 */
export function toggleRowSelection(
  preview: PreparedSheetPreview,
  state: SheetLocalSelectionState,
  rowId: string,
): SheetLocalSelectionState {
  const candidate = getCandidateRows(preview).find((row) => row.id === rowId)
  if (!candidate) {
    return state
  }

  const selectedSet = new Set(state.selectedRowIds)
  const confirmedSet = new Set(state.confirmedPendingRowIds)

  if (selectedSet.has(rowId)) {
    selectedSet.delete(rowId)
    confirmedSet.delete(rowId)
  } else {
    selectedSet.add(rowId)
    if (candidate.requiresConfirmation) {
      confirmedSet.add(rowId)
    }
  }

  return {
    sheetKey: state.sheetKey,
    selectedRowIds: Array.from(selectedSet),
    confirmedPendingRowIds: Array.from(confirmedSet),
  }
}

/**
 * Seleciona linhas candidatas da aba: por padrão apenas as linhas prontas
 * (`defaultSelected === true`); com `includePending: true`, inclui pendentes
 * registrando confirmação explícita.
 */
export function selectSheetCandidateRows(
  preview: PreparedSheetPreview,
  options: { readonly includePending?: boolean } = {},
): SheetLocalSelectionState {
  const includePending = options.includePending ?? false
  const candidates = getCandidateRows(preview)

  const selectedRowIds: string[] = []
  const confirmedPendingRowIds: string[] = []

  for (const row of candidates) {
    if (row.defaultSelected) {
      selectedRowIds.push(row.id)
    } else if (includePending) {
      selectedRowIds.push(row.id)
      if (row.requiresConfirmation) {
        confirmedPendingRowIds.push(row.id)
      }
    }
  }

  return {
    sheetKey: preview.sheetKey,
    selectedRowIds,
    confirmedPendingRowIds,
  }
}

/**
 * Desmarca todas as linhas da prévia local em memória.
 */
export function clearSheetSelection(preview: PreparedSheetPreview): SheetLocalSelectionState {
  return {
    sheetKey: preview.sheetKey,
    selectedRowIds: [],
    confirmedPendingRowIds: [],
  }
}

/**
 * Resume a seleção local em memória (contagens e somatórios exatos em BigInt),
 * sem qualquer efeito colateral ou persistência.
 */
export function summarizeSheetSelection(
  preview: PreparedSheetPreview,
  state: SheetLocalSelectionState,
): SheetLocalSelectionSummary {
  const selectedSet = new Set(state.selectedRowIds)
  let selectedReadyRowsCount = 0
  let selectedPendingRowsCount = 0
  let unselectedPendingRowsCount = 0
  let selectedCostAggregateCents: AggregateMoneyCents = 0n
  let selectedRevenueAggregateCents: AggregateMoneyCents = 0n
  let selectedQuantity = 0

  if (preview.targetMode === 'initial_stock') {
    for (const row of preview.stockRows) {
      const isSelected = selectedSet.has(row.id)
      if (!isSelected) {
        if (row.hasPendingReview) {
          unselectedPendingRowsCount += 1
        }
        continue
      }
      if (row.hasPendingReview) {
        selectedPendingRowsCount += 1
      } else {
        selectedReadyRowsCount += 1
      }
      if (row.quantity !== null) {
        selectedQuantity += row.quantity
      }
      if (row.unitCostCents !== null && row.quantity !== null) {
        selectedCostAggregateCents += BigInt(row.unitCostCents) * BigInt(row.quantity)
      }
      if (row.listedPriceCents !== null && row.quantity !== null) {
        selectedRevenueAggregateCents += BigInt(row.listedPriceCents) * BigInt(row.quantity)
      }
    }

    return {
      totalCandidateRows: preview.stockRows.length,
      selectedRowsCount: selectedReadyRowsCount + selectedPendingRowsCount,
      selectedReadyRowsCount,
      selectedPendingRowsCount,
      unselectedPendingRowsCount,
      selectedCostAggregateCents,
      selectedRevenueAggregateCents,
      selectedCostCents: toSafeMoneyCents(selectedCostAggregateCents),
      selectedRevenueCents: toSafeMoneyCents(selectedRevenueAggregateCents),
      selectedQuantity,
    }
  }

  for (const row of preview.salesRows) {
    const isSelected = selectedSet.has(row.id)
    if (!isSelected) {
      if (row.hasPendingReview) {
        unselectedPendingRowsCount += 1
      }
      continue
    }
    if (row.hasPendingReview) {
      selectedPendingRowsCount += 1
    } else {
      selectedReadyRowsCount += 1
    }
    if (row.quantity !== null) {
      selectedQuantity += row.quantity
    }
    if (row.calculatedTotalCostCents !== null) {
      selectedCostAggregateCents += BigInt(row.calculatedTotalCostCents)
    }
    if (row.calculatedTotalRevenueCents !== null) {
      selectedRevenueAggregateCents += BigInt(row.calculatedTotalRevenueCents)
    }
  }

  return {
    totalCandidateRows: preview.salesRows.length,
    selectedRowsCount: selectedReadyRowsCount + selectedPendingRowsCount,
    selectedReadyRowsCount,
    selectedPendingRowsCount,
    unselectedPendingRowsCount,
    selectedCostAggregateCents,
    selectedRevenueAggregateCents,
    selectedCostCents: toSafeMoneyCents(selectedCostAggregateCents),
    selectedRevenueCents: toSafeMoneyCents(selectedRevenueAggregateCents),
    selectedQuantity,
  }
}
