/**
 * Leitura da versão vigente das unidades no Estoque, exigida antes de revisar uma devolução física.
 *
 * A única dependência é `InventoryService.getItemDetail`, que já devolve `row.item.version`. A versão
 * gravada na venda (`itemVersionAfterSale`) descreve o passado e nunca substitui a vigente.
 */
import type { InventoryErrorCode, InventoryService } from '../../inventory/types'

/** Recorte mínimo do serviço de Estoque que a montagem da venda recebe. */
export type ItemVersionSource = Pick<InventoryService, 'getItemDetail'>

export type CurrentItemVersionsResult =
  | { readonly ok: true; readonly versions: Readonly<Record<string, number>> }
  | {
      readonly ok: false
      readonly code: InventoryErrorCode | 'unavailable'
      readonly message: string
    }

const UNAVAILABLE_MESSAGE =
  'A versão atual da unidade no estoque não está disponível neste ambiente. A devolução física fica bloqueada até que ela possa ser conferida.'

/**
 * Lê a versão vigente de cada unidade. Qualquer falha interrompe a leitura inteira: uma revisão com
 * versões parciais nunca é montada.
 */
export async function loadCurrentItemVersions(
  source: ItemVersionSource | null,
  companyId: string,
  itemIds: readonly string[],
): Promise<CurrentItemVersionsResult> {
  if (source === null) return { ok: false, code: 'unavailable', message: UNAVAILABLE_MESSAGE }
  const unique = [...new Set(itemIds)]
  try {
    const results = await Promise.all(unique.map((itemId) => source.getItemDetail(companyId, itemId)))
    const versions: Record<string, number> = {}
    for (const [index, result] of results.entries()) {
      const itemId = unique[index]!
      if (!result.ok) return { ok: false, code: result.code, message: result.message }
      const version = result.data.row.item.version
      if (result.data.row.item.id !== itemId || !Number.isInteger(version) || version < 0) {
        return {
          ok: false,
          code: 'unknown',
          message: 'O estoque devolveu uma versão inválida para a unidade. Atualize e tente de novo.',
        }
      }
      versions[itemId] = version
    }
    return { ok: true, versions }
  } catch {
    return {
      ok: false,
      code: 'network',
      message: 'Não foi possível ler a versão atual da unidade no estoque. Tente de novo antes de revisar a devolução.',
    }
  }
}
