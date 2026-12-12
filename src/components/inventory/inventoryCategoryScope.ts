import { areInventoryQueriesEqual, countActiveInventoryFilters } from '../../domain/inventory'
import type { InventoryQuery } from '../../inventory/types'

/**
 * Escopo de categoria exata do Estoque. É um campo separado da busca textual: ausente, nulo ou só
 * com espaços significa "todas as categorias". O valor normalizado (sem espaços nas pontas) é o
 * que vai à consulta e o que entra nas comparações.
 */
export function normalizeInventoryCategory(category: string | null | undefined): string | null {
  const trimmed = category?.trim() ?? ''
  return trimmed === '' ? null : trimmed
}

export function queryCategory(query: InventoryQuery): string | null {
  return normalizeInventoryCategory(query.category)
}

/** Consulta com a categoria aplicada (ou removida, com `null`). Não mexe em busca, página nem ordenação. */
export function withInventoryCategory(query: InventoryQuery, category: string | null): InventoryQuery {
  const { category: _previous, ...rest } = query
  void _previous
  const normalized = normalizeInventoryCategory(category)
  return normalized === null ? rest : { ...rest, category: normalized }
}

/** Igualdade por valor que também considera a categoria normalizada (evita recarga órfã e perda de escopo). */
export function inventoryQueriesEqual(a: InventoryQuery, b: InventoryQuery): boolean {
  return queryCategory(a) === queryCategory(b) && areInventoryQueriesEqual(a, b)
}

/**
 * Filtros ativos, incluindo a categoria uma única vez: a contagem do domínio é medida sem categoria,
 * de modo que o total não dobra se o domínio passar a contá-la.
 */
export function countInventoryFilters(query: InventoryQuery): number {
  return countActiveInventoryFilters(withInventoryCategory(query, null)) + (queryCategory(query) === null ? 0 : 1)
}
