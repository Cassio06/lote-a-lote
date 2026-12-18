import { categoryName } from './expenses'
import { escapeCsvField, sanitizeCsvCell } from '../app/csv'
import {
  CASH_ENTRY_ORIGIN_LABELS,
  OBLIGATION_ORIGIN_LABELS,
  OBLIGATION_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
} from '../domain/finance'
import { SALE_RECEIVABLE_STATUS_LABELS } from '../domain/sales'
import { formatCentsAsCsvReais } from '../inventory/inventoryCsv'
import type { CashExportRow, FinanceExport, FinanceExportKind, ObligationExportRow, ReceivableExportRow } from './types'

export const FINANCE_CSV_DELIMITER = ';'

/** Caixa efetivo: o que o card "Movimentos de caixa" exibe, com os mesmos rótulos da tela. */
export const CASH_CSV_HEADERS = [
  'Data efetiva',
  'Direção',
  'Origem',
  'Meio de pagamento',
  'Valor (R$)',
  'Descrição',
  'Categoria',
] as const

/** Contas a pagar previstas (obrigações): o que o card "Obrigações" exibe, com os mesmos rótulos da tela. */
export const OBLIGATIONS_CSV_HEADERS = [
  'Origem',
  'Situação',
  'Vencida',
  'Descrição',
  'Valor original (R$)',
  'Em aberto (R$)',
  'Vencimento',
  'Contraparte',
  'Categoria',
] as const

export const RECEIVABLES_CSV_HEADERS = [
  'Data da venda',
  'Comprador',
  'Descrição',
  'Valor cobrado (R$)',
  'Recebido (R$)',
  'Saldo a receber (R$)',
  'Vencimento',
  'Situação',
] as const

type CellKind = 'free_text' | 'numeric_or_code'
type Cell = readonly [string | null, CellKind]
type DateFormatter = (raw: string | null) => string | null

const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/
const ISO_MONTH = /^(\d{4})-(\d{2})$/

/** Formata data ISO (`AAAA-MM-DD`, timestamp ISO ou `AAAA-MM`) para pt-BR (`dd/mm/aaaa` ou `mm/aaaa`). */
export function formatCsvDatePtBr(raw: string | null): string | null {
  if (raw === null) return null
  const trimmed = raw.trim()
  const full = ISO_DATE_PREFIX.exec(trimmed)
  if (full) return `${full[3]}/${full[2]}/${full[1]}`
  const month = ISO_MONTH.exec(trimmed)
  if (month) return `${month[2]}/${month[1]}`
  return trimmed
}

/** Deriva o período `mm/aaaa` a partir de uma data ISO, com recuo para o rótulo do recorte. */
export function formatCsvPeriodFromDate(raw: string | null, fallback: string): string {
  if (raw === null) return fallback
  const trimmed = raw.trim()
  const full = ISO_DATE_PREFIX.exec(trimmed)
  if (full) return `${full[2]}/${full[1]}`
  const month = ISO_MONTH.exec(trimmed)
  if (month) return `${month[2]}/${month[1]}`
  return fallback
}

const identityDate: DateFormatter = (raw) => raw

function cashCells(row: CashExportRow, formatDate: DateFormatter = identityDate): readonly Cell[] {
  return [
    [formatDate(row.effectiveDate), 'numeric_or_code'],
    [row.entryDirection === 'outflow' ? 'Saída' : 'Entrada', 'free_text'],
    [CASH_ENTRY_ORIGIN_LABELS[row.entryOrigin] ?? row.entryOrigin, 'free_text'],
    [row.paymentMethod ? (PAYMENT_METHOD_LABELS[row.paymentMethod] ?? row.paymentMethod) : null, 'free_text'],
    // Valor sempre positivo; a coluna Direção diz se entrou ou saiu (mesmo padrão da tela).
    [formatCentsAsCsvReais(row.amountCents), 'numeric_or_code'],
    [row.description, 'free_text'],
    [
      row.entryOrigin === 'general_expense' || row.entryOrigin === 'general_expense_reversal'
        ? categoryName(row.expenseCategory)
        : null,
      'free_text',
    ],
  ]
}

function obligationCells(row: ObligationExportRow, formatDate: DateFormatter = identityDate): readonly Cell[] {
  return [
    [row.obligationOrigin === 'opening_payable' ? 'Saldo de abertura a pagar' : OBLIGATION_ORIGIN_LABELS[row.obligationOrigin] ?? row.obligationOrigin, 'free_text'],
    [row.forgiveness?.length && row.status === 'paid' ? 'Baixada' :
      row.forgiveness?.length && row.status === 'partially_paid' ? 'Baixada parcialmente' :
        OBLIGATION_STATUS_LABELS[row.status] ?? row.status, 'free_text'],
    [row.isOverdue === null ? null : row.isOverdue ? 'Sim' : 'Não', 'free_text'],
    [[row.description, ...(row.forgiveness ?? []).map(event =>
      `${event.reversed ? 'Estorno de perdão' : 'Ganho por perdão de dívida'} em ${formatDate(event.date) ?? event.date} · R$ ${formatCentsAsCsvReais(event.amount)} · ${event.reason}`
    )].join(' | '), 'free_text'],
    [formatCentsAsCsvReais(row.originalAmountCents), 'numeric_or_code'],
    [formatCentsAsCsvReais(row.remainingAmountCents), 'numeric_or_code'],
    [formatDate(row.dueDate), 'numeric_or_code'],
    [row.counterpartyName, 'free_text'],
    [row.obligationOrigin === 'general_expense' ? categoryName(row.expenseCategory) : null, 'free_text'],
  ]
}

function receivableCells(row: ReceivableExportRow, formatDate: DateFormatter = identityDate): readonly Cell[] {
  return [
    [formatDate(row.deliveryDate), 'numeric_or_code'],
    [row.customerName, 'free_text'],
    [row.description, 'free_text'],
    [formatCentsAsCsvReais(row.chargedAmountCents), 'numeric_or_code'],
    [formatCentsAsCsvReais(row.receivedCents), 'numeric_or_code'],
    [formatCentsAsCsvReais(row.remainingCents), 'numeric_or_code'],
    [formatDate(row.dueDate), 'numeric_or_code'],
    [SALE_RECEIVABLE_STATUS_LABELS[row.status], 'free_text'],
  ]
}

function encode(cell: Cell): string {
  const [raw, kind] = cell
  if (raw === null) return ''
  return escapeCsvField(sanitizeCsvCell(raw, kind).value, FINANCE_CSV_DELIMITER)
}

export interface FinanceCsvFile {
  readonly filename: string
  readonly mimeType: string
  readonly content: string
  readonly rowCount: number
  readonly kind: FinanceExportKind
}

export type FinanceCsvResult =
  | { readonly ok: true; readonly file: FinanceCsvFile }
  | {
      readonly ok: false
      readonly reason: 'too_large' | 'incomplete'
      readonly total: number
      readonly maxRows: number
    }

const UTF8_BOM = String.fromCharCode(0xfeff)
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Serializa uma base do Financeiro (`;`, BOM UTF-8, CRLF). Cada arquivo contém só a base pedida:
 * `expectedKind` impede que uma resposta de outra base vire o arquivo errado. Recusa qualquer
 * resposta que não seja `status: 'ok'` com todas as linhas do recorte (nunca um CSV parcial).
 */
export function buildFinanceCsv(data: FinanceExport, expectedKind: FinanceExportKind): FinanceCsvResult {
  const incomplete = {
    ok: false,
    reason: 'incomplete',
    total: data.total,
    maxRows: data.maxRows,
  } as const
  if (data.kind !== expectedKind) return incomplete
  if (data.status === 'too_large') {
    return { ok: false, reason: 'too_large', total: data.total, maxRows: data.maxRows }
  }
  if (
    data.status !== 'ok' ||
    !Number.isSafeInteger(data.total) ||
    data.maxRows !== 5000 || data.total > data.maxRows ||
    data.items.length !== data.total ||
    !ISO_DATE.test(data.businessDate)
  ) {
    return incomplete
  }
  const [prefix, headers, rows] = csvRows(data)
  const body = rows.map((cells) => cells.map(encode).join(FINANCE_CSV_DELIMITER))
  const lines = [headers.map((h) => encode([h, 'free_text'])).join(FINANCE_CSV_DELIMITER), ...body]
  return {
    ok: true,
    file: {
      filename: `${prefix}-${data.businessDate}.csv`,
      mimeType: 'text/csv;charset=utf-8',
      content: `${UTF8_BOM}${lines.join('\r\n')}`,
      rowCount: data.items.length,
      kind: data.kind,
    },
  }
}

export interface AccountantFinanceCsvOptions {
  readonly periodLabel: string
  readonly resolveReceivableId?: (row: ReceivableExportRow, index: number) => string
}

/**
 * Reaproveita as regras do CSV financeiro para o pacote do contador (EXP-01),
 * acrescentando `Período` e `Identificador` em toda linha e datas `dd/mm/aaaa`.
 */
export function buildAccountantFinanceCsv(
  data: FinanceExport,
  expectedKind: FinanceExportKind,
  options: AccountantFinanceCsvOptions,
): FinanceCsvResult {
  const incomplete = {
    ok: false,
    reason: 'incomplete',
    total: data.total,
    maxRows: data.maxRows,
  } as const
  if (data.kind !== expectedKind) return incomplete
  if (data.status === 'too_large') {
    return { ok: false, reason: 'too_large', total: data.total, maxRows: data.maxRows }
  }
  if (
    data.status !== 'ok' ||
    !Number.isSafeInteger(data.total) ||
    data.maxRows !== 5000 || data.total > data.maxRows ||
    data.items.length !== data.total ||
    !ISO_DATE.test(data.businessDate)
  ) {
    return incomplete
  }
  const [prefix, baseHeaders, rows] = accountantCsvRows(data, options)
  const headers = ['Período', 'Identificador', ...baseHeaders]
  const body = rows.map((cells) => cells.map(encode).join(FINANCE_CSV_DELIMITER))
  const lines = [headers.map((h) => encode([h, 'free_text'])).join(FINANCE_CSV_DELIMITER), ...body]
  return {
    ok: true,
    file: {
      filename: `${prefix}-${data.businessDate}.csv`,
      mimeType: 'text/csv;charset=utf-8',
      content: `${UTF8_BOM}${lines.join('\r\n')}`,
      rowCount: data.items.length,
      kind: data.kind,
    },
  }
}

function csvRows(data: FinanceExport) {
  switch (data.kind) {
    case 'cash':
      return ['caixa-efetivo', CASH_CSV_HEADERS, data.items.map((row) => cashCells(row))] as const
    case 'obligations':
      return ['contas-a-pagar', OBLIGATIONS_CSV_HEADERS, data.items.map((row) => obligationCells(row))] as const
    case 'receivables':
      return ['contas-a-receber', RECEIVABLES_CSV_HEADERS, data.items.map((row) => receivableCells(row))] as const
  }
}

function accountantCsvRows(data: FinanceExport, options: AccountantFinanceCsvOptions) {
  switch (data.kind) {
    case 'cash':
      return [
        'caixa',
        CASH_CSV_HEADERS,
        data.items.map((row) => [
          [formatCsvPeriodFromDate(row.effectiveDate, options.periodLabel), 'free_text'] as const,
          [row.id, 'numeric_or_code'] as const,
          ...cashCells(row, formatCsvDatePtBr),
        ]),
      ] as const
    case 'obligations':
      return [
        'contas-a-pagar',
        OBLIGATIONS_CSV_HEADERS,
        data.items.map((row) => [
          [formatCsvPeriodFromDate(row.competenceDate ?? null, options.periodLabel), 'free_text'] as const,
          [row.id, 'numeric_or_code'] as const,
          ...obligationCells(row, formatCsvDatePtBr),
        ]),
      ] as const
    case 'receivables':
      return [
        'contas-a-receber',
        RECEIVABLES_CSV_HEADERS,
        data.items.map((row, index) => [
          [formatCsvPeriodFromDate(row.deliveryDate, options.periodLabel), 'free_text'] as const,
          [options.resolveReceivableId?.(row, index) ?? `recebivel-${row.deliveryDate}-${index + 1}`, 'numeric_or_code'] as const,
          ...receivableCells(row, formatCsvDatePtBr),
        ]),
      ] as const
  }
}
