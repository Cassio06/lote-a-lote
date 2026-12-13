import type { MigrationBatchEffectSummary, MigrationBatchListItem, MigrationCompetenceSummary } from '../../migration'

/** Tamanho da página do histórico. O servidor limita a consulta; a interface nunca pede tudo de uma vez. */
export const HISTORY_PAGE_SIZE = 10

export interface HistoryPageInfo {
  readonly page: number
  readonly pageCount: number
  readonly firstItem: number
  readonly lastItem: number
  readonly hasPrevious: boolean
  readonly hasNext: boolean
}

/** Posição legível da página a partir do que o servidor devolveu (nunca do que a tela supõe). */
export function describeHistoryPage(
  totalCount: number,
  limit: number,
  offset: number,
  itemCount: number,
): HistoryPageInfo {
  const size = Math.max(1, limit)
  const total = Math.max(0, totalCount)
  const pageCount = Math.max(1, Math.ceil(total / size))
  const page = Math.min(pageCount, Math.floor(Math.max(0, offset) / size) + 1)
  return {
    page,
    pageCount,
    firstItem: itemCount === 0 ? 0 : offset + 1,
    lastItem: offset + itemCount,
    hasPrevious: offset > 0,
    hasNext: offset + itemCount < total,
  }
}

/** Deslocamento da última página existente, usado quando a lista encolheu e a página pedida sumiu. */
export function lastPageOffset(totalCount: number, limit: number): number {
  const size = Math.max(1, limit)
  return Math.max(0, Math.ceil(Math.max(0, totalCount) / size) - 1) * size
}

function monthIndex(item: MigrationCompetenceSummary): number | null {
  if (item.precision === 'unknown' || item.competenceYear === null || item.competenceMonth === null) {
    return null
  }
  return item.competenceYear * 12 + (item.competenceMonth - 1)
}

function monthText(index: number): string {
  const year = Math.floor(index / 12)
  const month = (index % 12) + 1
  return `${String(month).padStart(2, '0')}/${year}`
}

function movedAnything(item: MigrationCompetenceSummary): boolean {
  return item.salesConfirmedCount + item.expensesConfirmedCount > 0
}

/**
 * Período de referência do lote, só a partir do recibo do servidor. Considera as competências
 * em que algo foi gravado; se nada foi gravado, as que o lote tocou. Competência ausente é dita
 * como tal e nunca vira um mês inventado.
 */
export function describeBatchPeriod(summary: Pick<MigrationBatchEffectSummary, 'byCompetence'>): string {
  const all = summary.byCompetence
  if (all.length === 0) {
    return 'Sem mês de referência registrado'
  }
  const considered = all.some(movedAnything) ? all.filter(movedAnything) : all
  const months = considered.map(monthIndex).filter((value): value is number => value !== null)
  const hasUnknown = considered.some((item) => monthIndex(item) === null)
  if (months.length === 0) {
    return 'Mês de referência ausente'
  }
  const first = Math.min(...months)
  const last = Math.max(...months)
  const range = first === last ? monthText(first) : `${monthText(first)} a ${monthText(last)}`
  return hasUnknown ? `${range} · inclui linhas sem mês de referência` : range
}

export function batchStatusLabel(): string {
  // Todo lote listado já foi confirmado de forma atômica: o contrato não tem lote parcial nem rascunho.
  return 'Confirmado'
}

export function batchCounts(
  item: MigrationBatchListItem,
): readonly { readonly label: string; readonly value: number }[] {
  return [
    { label: 'Vendas gravadas', value: item.salesConfirmedCount },
    { label: 'Despesas gravadas', value: item.expensesConfirmedCount },
    { label: 'Mantidas em revisão', value: item.keptInReviewCount },
    { label: 'Origem já importada', value: item.alreadyExistingCount },
  ]
}

export function pluralizeFiles(count: number): string {
  return `${count} ${count === 1 ? 'arquivo' : 'arquivos'}`
}
