import { escapeCsvField, sanitizeCsvCell } from '../app/csv'
import { ACQUISITION_TYPE_LABELS, ITEM_CONDITION_LABELS, OPERATIONAL_STATUS_LABELS } from '../domain/acquisitions'
import { AGE_UNAVAILABLE_REASONS } from '../domain/inventory'
import type { InventoryExport, InventoryExportItem } from './types'

export const INVENTORY_CSV_DELIMITER = ';'

export const INVENTORY_CSV_HEADERS = [
  'SKU',
  'Categoria',
  'Título',
  'Marca',
  'Modelo',
  'Número de série',
  'Condição',
  'Situação',
  'Data de entrada no ciclo',
  'Ciclo',
  'Origem',
  'Tipo de origem',
  'Custo base do ciclo (R$)',
  'Estado do custo',
  'Custos diretos (R$)',
  'Custo total da unidade (R$)',
  'Preço anunciado (R$)',
  'Idade (dias)',
  'Estado da idade',
] as const

/**
 * Centavos inteiros para reais exatos (`1234,56`), sem separador de milhar e sem ponto flutuante.
 * Recusa valores que não sejam inteiros seguros.
 */
export function formatCentsAsCsvReais(cents: number | bigint): string {
  if (typeof cents === 'number' && !Number.isSafeInteger(cents)) {
    throw new RangeError('Valor em centavos inválido para exportação.')
  }
  const big = BigInt(cents)
  const negative = big < 0n
  const abs = negative ? -big : big
  const whole = abs / 100n
  const frac = (abs % 100n).toString().padStart(2, '0')
  return `${negative ? '-' : ''}${whole.toString()},${frac}`
}

function costStateLabel(item: InventoryExportItem): string {
  if (item.costState === 'declared' && item.cycleBaseCostCents !== null) return 'conhecido'
  if (item.costState === 'pending') return 'pendente'
  return 'ausente'
}

function ageStateLabel(item: InventoryExportItem): string {
  if (item.ageState === 'known' && item.ageDays !== null) return 'conhecida'
  const reason = item.ageState === 'known' ? 'sem data válida' : AGE_UNAVAILABLE_REASONS[item.ageState]
  return `ausente (${reason})`
}

type CellKind = 'free_text' | 'numeric_or_code'
type Cell = readonly [string | null, CellKind]
type DateFormatter = (raw: string | null) => string | null

const identityDate: DateFormatter = (raw) => raw
const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/

function formatInventoryDatePtBr(raw: string | null): string | null {
  if (raw === null) return null
  const match = ISO_DATE_PREFIX.exec(raw.trim())
  return match ? `${match[3]}/${match[2]}/${match[1]}` : raw
}

function rowCells(item: InventoryExportItem, formatDate: DateFormatter = identityDate): readonly Cell[] {
  const cost =
    item.costState === 'declared' && item.cycleBaseCostCents !== null
      ? formatCentsAsCsvReais(item.cycleBaseCostCents)
      : null
  // Sem base do ciclo ou sem total, o total fica indisponível.
  const totalCost =
    item.cycleBaseCostCents !== null && item.totalCostCents !== null
      ? formatCentsAsCsvReais(item.totalCostCents)
      : null
  return [
    [item.sku, 'free_text'],
    [item.category, 'free_text'],
    [item.title, 'free_text'],
    [item.brand, 'free_text'],
    [item.model, 'free_text'],
    [item.serialNumber, 'free_text'],
    [ITEM_CONDITION_LABELS[item.condition] ?? item.condition, 'free_text'],
    [OPERATIONAL_STATUS_LABELS[item.operationalStatus] ?? item.operationalStatus, 'free_text'],
    [formatDate(item.cycleEntryDate), 'numeric_or_code'],
    [String(item.cycleNumber), 'numeric_or_code'],
    [item.originTitle, 'free_text'],
    [item.originType ? (ACQUISITION_TYPE_LABELS[item.originType] ?? item.originType) : null, 'free_text'],
    [cost, 'numeric_or_code'],
    [costStateLabel(item), 'free_text'],
    [item.directCostCents === null ? null : formatCentsAsCsvReais(item.directCostCents), 'numeric_or_code'],
    [totalCost, 'numeric_or_code'],
    [item.listedPriceCents === null ? null : formatCentsAsCsvReais(item.listedPriceCents), 'numeric_or_code'],
    [item.ageState === 'known' && item.ageDays !== null ? String(item.ageDays) : null, 'numeric_or_code'],
    [ageStateLabel(item), 'free_text'],
  ]
}

function encode(cell: Cell): string {
  const [raw, kind] = cell
  if (raw === null) return ''
  return escapeCsvField(sanitizeCsvCell(raw, kind).value, INVENTORY_CSV_DELIMITER)
}

export interface InventoryCsvFile {
  readonly filename: string
  readonly mimeType: string
  readonly content: string
  readonly rowCount: number
}

export type InventoryCsvResult =
  | { readonly ok: true; readonly file: InventoryCsvFile }
  | { readonly ok: false; readonly reason: 'too_large' | 'incomplete'; readonly total: number; readonly maxRows: number }

const UTF8_BOM = String.fromCharCode(0xfeff)
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Serializa a exportação do estoque (`;`, BOM UTF-8, CRLF). Recusa qualquer resposta que não seja
 * `status: 'ok'` com todas as linhas do recorte, para nunca entregar um CSV parcial.
 */
export function buildInventoryCsv(data: InventoryExport): InventoryCsvResult {
  if (data.status === 'too_large') {
    return { ok: false, reason: 'too_large', total: data.total, maxRows: data.maxRows }
  }
  if (
    data.status !== 'ok' ||
    !Number.isSafeInteger(data.total) ||
    data.maxRows !== 5000 || data.total > data.maxRows ||
    data.items.some((item) => item.cycleBaseCostCents === undefined) ||
    data.items.length !== data.total ||
    !ISO_DATE.test(data.businessDate)
  ) {
    return { ok: false, reason: 'incomplete', total: data.total, maxRows: data.maxRows }
  }
  const lines = [
    INVENTORY_CSV_HEADERS.map((h) => encode([h, 'free_text'])).join(INVENTORY_CSV_DELIMITER),
    ...data.items.map((item) => rowCells(item).map(encode).join(INVENTORY_CSV_DELIMITER)),
  ]
  return {
    ok: true,
    file: {
      filename: `estoque-${data.businessDate}.csv`,
      mimeType: 'text/csv;charset=utf-8',
      content: `${UTF8_BOM}${lines.join('\r\n')}`,
      rowCount: data.items.length,
    },
  }
}

/**
 * Reaproveita as regras do CSV de estoque para o pacote do contador (EXP-01),
 * acrescentando `Período` e `Identificador` e datas em `dd/mm/aaaa`.
 */
export function buildAccountantInventoryCsv(
  data: InventoryExport,
  options: { readonly periodLabel: string },
): InventoryCsvResult {
  if (data.status === 'too_large') {
    return { ok: false, reason: 'too_large', total: data.total, maxRows: data.maxRows }
  }
  if (
    data.status !== 'ok' ||
    !Number.isSafeInteger(data.total) ||
    data.maxRows !== 5000 || data.total > data.maxRows ||
    data.items.some((item) => item.cycleBaseCostCents === undefined) ||
    data.items.length !== data.total ||
    !ISO_DATE.test(data.businessDate)
  ) {
    return { ok: false, reason: 'incomplete', total: data.total, maxRows: data.maxRows }
  }
  const headers = ['Período', 'Identificador', ...INVENTORY_CSV_HEADERS]
  const lines = [
    headers.map((h) => encode([h, 'free_text'])).join(INVENTORY_CSV_DELIMITER),
    ...data.items.map((item) =>
      [
        [options.periodLabel, 'free_text'] as const,
        [item.id, 'numeric_or_code'] as const,
        ...rowCells(item, formatInventoryDatePtBr),
      ]
        .map(encode)
        .join(INVENTORY_CSV_DELIMITER),
    ),
  ]
  return {
    ok: true,
    file: {
      filename: `estoque-no-fim-do-periodo-${data.businessDate}.csv`,
      mimeType: 'text/csv;charset=utf-8',
      content: `${UTF8_BOM}${lines.join('\r\n')}`,
      rowCount: data.items.length,
    },
  }
}
