import { strToU8, zipSync, type Zippable } from 'fflate'
import type { AcquisitionSummary, AcquisitionsService } from '../acquisitions/types'
import { documentLinks, documentPageSize, documentTypes, type DocumentRow, type DocumentsService } from '../documents/documentsService'
import { ACQUISITION_TYPE_LABELS } from '../domain/acquisitions'
import { CASH_ENTRY_ORIGIN_LABELS, FREIGHT_MODE_LABELS, PAYMENT_METHOD_LABELS } from '../domain/finance'
import { DEFAULT_INVENTORY_QUERY } from '../domain/inventory'
import {
  SALE_CHANNEL_LABELS,
  SALE_COST_COMPLETENESS_LABELS,
  SALE_ORIGIN_LABELS,
  SALE_RECEIVABLE_STATUS_LABELS,
} from '../domain/sales'
import { buildAccountantInventoryCsv } from '../inventory/inventoryCsv'
import type { InventoryService } from '../inventory/types'
import type { SaleSummary, SalesService } from '../sales/types'
import {
  buildPtBrCsv,
  formatBasisPointsAsCsvPercent,
  formatCentsAsCsvReais,
  formatCsvDatePtBr,
  formatCsvPeriodFromDate,
  formatPeriodMonthPtBr,
  type AccountantCsvCell,
} from './accountantCsv'
import { buildAccountantFinanceCsv } from './financeCsv'
import { fiscalRegimeLabels, type FiscalRevenue } from './fiscalRevenue'
import { gapMessages, type IncomeStatement, type IncomeStatementReader } from './incomeStatement'
import { confirmationTitles, periodLabel as formatMeiPeriod, type MeiObligations } from './meiObligations'
import type { FinanceService, OwnerTransferStatement, ReceivableExportRow } from './types'

export type AccountantPackagePeriod =
  | { readonly mode: 'month'; readonly month: string }
  | { readonly mode: 'year'; readonly year: number }
  | { readonly mode: 'range'; readonly fromMonth: string; readonly toMonth: string }

export interface ResolvedAccountantPeriod {
  readonly mode: AccountantPackagePeriod['mode']
  readonly fromMonth: string
  readonly toMonth: string
  readonly dateFrom: string
  readonly dateTo: string
  readonly months: readonly string[]
  readonly years: readonly number[]
  readonly label: string
  readonly zipFilename: string
}

export type AccountantStepId =
  | 'income_statement'
  | 'fiscal_revenue'
  | 'cash'
  | 'obligations'
  | 'sales'
  | 'receivables'
  | 'acquisitions'
  | 'owner_transfers'
  | 'inventory'
  | 'mei_obligations'
  | 'documents'
  | 'zip'

export type AccountantStepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'error' | 'cancelled'

export interface AccountantStepState {
  readonly id: AccountantStepId
  readonly label: string
  readonly targetPath: string
  readonly status: AccountantStepStatus
  readonly detail?: string
  readonly error?: string
  readonly rowCount?: number
}

export interface AccountantPackageProgress {
  readonly completedSteps: number
  readonly totalSteps: number
  readonly currentStepId: AccountantStepId | null
  readonly steps: readonly AccountantStepState[]
}

export interface AccountantPackageDeps {
  readonly financeService: Pick<
    FinanceService,
    'exportEntries' | 'queryFiscalRevenue' | 'queryMeiObligations' | 'queryOwnerTransfers'
  >
  readonly queryIncomeStatement?: IncomeStatementReader
  readonly loadSalesService?: () => Promise<Pick<SalesService, 'listSales'> | null>
  readonly loadAcquisitionsService?: () => Promise<Pick<AcquisitionsService, 'listAcquisitions' | 'suppliers'> | null>
  readonly loadInventoryService?: () => Promise<Pick<InventoryService, 'exportInventory'> | null>
  readonly documentsService?: Pick<DocumentsService, 'query' | 'signedUrl'> | null
  readonly fetchImpl?: typeof fetch
}

export interface BuildAccountantPackageInput {
  readonly companyId: string
  readonly companyName: string
  readonly period: AccountantPackagePeriod
  readonly includeDocuments: boolean
  readonly generatedAt?: string
  readonly deps: AccountantPackageDeps
  readonly signal?: AbortSignal
  readonly onProgress?: (progress: AccountantPackageProgress) => void
}

export type AccountantPackageResult =
  | {
      readonly status: 'done'
      readonly filename: string
      readonly bytes: Uint8Array
      readonly filePaths: readonly string[]
      readonly steps: readonly AccountantStepState[]
      readonly warnings: readonly string[]
      readonly errors: readonly { readonly stepId: AccountantStepId; readonly label: string; readonly reason: string }[]
    }
  | {
      readonly status: 'cancelled'
      readonly steps: readonly AccountantStepState[]
    }
  | {
      readonly status: 'session_expired'
      readonly steps: readonly AccountantStepState[]
    }

const ISO_MONTH_REGEX = /^(\d{4})-(0[1-9]|1[0-2])$/
export const MAX_ACCOUNTANT_PACKAGE_MONTHS = 36

const ACQUISITION_STATUS_LABELS: Record<AcquisitionSummary['acquisition']['status'], string> = {
  draft: 'Rascunho',
  open: 'Aberta',
  closed: 'Encerrada',
  cancelled: 'Cancelada',
}

const ALLOCATION_STATUS_LABELS: Record<AcquisitionSummary['allocationStatus'], string> = {
  allocated: 'Alocado',
  pending: 'Pendente',
  unknown_cost: 'Custo desconhecido',
}

const DOCUMENT_TYPE_SLUGS: Record<keyof typeof documentTypes, string> = {
  purchase_invoice: 'nota-de-compra',
  sales_invoice: 'nota-de-venda',
  xml: 'xml',
  purchase_receipt: 'recibo-de-compra',
  sale_receipt: 'recibo-de-venda',
  payment_receipt: 'comprovante-de-pagamento',
  bank_statement: 'extrato-bancario',
  provenance: 'origem-da-compra',
  cnpj: 'documento-do-cnpj',
  tax_receipt: 'comprovante-de-imposto',
  warranty: 'garantia',
  contract: 'contrato',
  other: 'outro',
}

interface StepDefinition {
  readonly id: AccountantStepId
  readonly label: string
  readonly targetPath: string
  readonly description: string
}

const STEP_DEFINITIONS: readonly StepDefinition[] = [
  {
    id: 'income_statement',
    label: 'Resultado do mês (DRE)',
    targetPath: 'resumo/resultado-do-mes.csv',
    description: 'Receitas, custos das peças vendidas, despesas por grupo e resultado líquido mês a mês.',
  },
  {
    id: 'fiscal_revenue',
    label: 'Faturamento e limite MEI',
    targetPath: 'resumo/faturamento-mei.csv',
    description: 'Faturamento de cada mês e acumulado no ano comparado ao limite do regime fiscal.',
  },
  {
    id: 'cash',
    label: 'Movimentos de caixa',
    targetPath: 'movimentos/caixa.csv',
    description: 'Entradas e saídas efetivas de dinheiro no período escolhido.',
  },
  {
    id: 'obligations',
    label: 'Contas a pagar',
    targetPath: 'movimentos/contas-a-pagar.csv',
    description: 'Obrigações e despesas a pagar registradas para a empresa (incluindo saldos de abertura).',
  },
  {
    id: 'sales',
    label: 'Vendas do período',
    targetPath: 'movimentos/vendas.csv',
    description: 'Vendas entregues no período com valores brutos, descontos, taxas, fretes, custos e recebíveis.',
  },
  {
    id: 'receivables',
    label: 'Contas a receber',
    targetPath: 'movimentos/contas-a-receber.csv',
    description: 'Situação de recebimento das vendas operacionais entregues no período.',
  },
  {
    id: 'acquisitions',
    label: 'Compras do período',
    targetPath: 'movimentos/compras.csv',
    description: 'Compras e lotes registrados com data de competência dentro do período.',
  },
  {
    id: 'owner_transfers',
    label: 'Retiradas e aportes',
    targetPath: 'movimentos/retiradas-e-aportes.csv',
    description: 'Retiradas e aportes do titular em dinheiro ou produto no período.',
  },
  {
    id: 'inventory',
    label: 'Estoque atual',
    targetPath: 'estoque/estoque-no-fim-do-periodo.csv',
    description: 'Unidades fisicamente em estoque na data de geração, com custos e preços anunciados.',
  },
  {
    id: 'mei_obligations',
    label: 'DAS e obrigações do MEI',
    targetPath: 'impostos/das-e-obrigacoes.csv',
    description: 'Relatórios mensais de receitas brutas, DASN-SIMEI, DAS pendentes e confirmações registradas.',
  },
  {
    id: 'documents',
    label: 'Documentos anexados',
    targetPath: 'documentos/indice.csv',
    description: 'Índice dos documentos do período e arquivos organizados em documentos/<tipo>/<aaaa-mm>/.',
  },
  {
    id: 'zip',
    label: 'Montar arquivo ZIP',
    targetPath: 'LEIA-ME.txt',
    description: 'Guia em português simples com o resumo do pacote, explicação dos arquivos e avisos.',
  },
]

function lastDayOfMonth(yyyyMm: string): string {
  const year = Number(yyyyMm.slice(0, 4))
  const month = Number(yyyyMm.slice(5, 7))
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${yyyyMm}-${String(day).padStart(2, '0')}`
}

function enumerateMonths(fromMonth: string, toMonth: string): string[] {
  const result: string[] = []
  let year = Number(fromMonth.slice(0, 4))
  let month = Number(fromMonth.slice(5, 7))
  const endYear = Number(toMonth.slice(0, 4))
  const endMonth = Number(toMonth.slice(5, 7))
  while (year < endYear || (year === endYear && month <= endMonth)) {
    result.push(`${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`)
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
  return result
}

export function resolveAccountantPeriod(period: AccountantPackagePeriod): ResolvedAccountantPeriod {
  if (period.mode === 'month') {
    if (!ISO_MONTH_REGEX.test(period.month)) {
      throw new RangeError('Escolha um mês válido.')
    }
    const year = Number(period.month.slice(0, 4))
    return {
      mode: 'month',
      fromMonth: period.month,
      toMonth: period.month,
      dateFrom: `${period.month}-01`,
      dateTo: lastDayOfMonth(period.month),
      months: [period.month],
      years: [year],
      label: formatPeriodMonthPtBr(period.month),
      zipFilename: `pacote-contador-${period.month}.zip`,
    }
  }
  if (period.mode === 'year') {
    if (!Number.isInteger(period.year) || period.year < 1970 || period.year > 2100) {
      throw new RangeError('Escolha um ano válido entre 1970 e 2100.')
    }
    const yyyy = String(period.year)
    const fromMonth = `${yyyy}-01`
    const toMonth = `${yyyy}-12`
    return {
      mode: 'year',
      fromMonth,
      toMonth,
      dateFrom: `${yyyy}-01-01`,
      dateTo: `${yyyy}-12-31`,
      months: enumerateMonths(fromMonth, toMonth),
      years: [period.year],
      label: yyyy,
      zipFilename: `pacote-contador-${yyyy}.zip`,
    }
  }
  if (!ISO_MONTH_REGEX.test(period.fromMonth) || !ISO_MONTH_REGEX.test(period.toMonth)) {
    throw new RangeError('Informe o mês inicial e o mês final do intervalo.')
  }
  if (period.fromMonth > period.toMonth) {
    throw new RangeError('O mês inicial não pode ser posterior ao mês final.')
  }
  const months = enumerateMonths(period.fromMonth, period.toMonth)
  if (months.length > MAX_ACCOUNTANT_PACKAGE_MONTHS) {
    throw new RangeError(`Escolha um intervalo de até ${MAX_ACCOUNTANT_PACKAGE_MONTHS} meses.`)
  }
  const years = [...new Set(months.map((m) => Number(m.slice(0, 4))))]
  return {
    mode: 'range',
    fromMonth: period.fromMonth,
    toMonth: period.toMonth,
    dateFrom: `${period.fromMonth}-01`,
    dateTo: lastDayOfMonth(period.toMonth),
    months,
    years,
    label: `${formatPeriodMonthPtBr(period.fromMonth)} a ${formatPeriodMonthPtBr(period.toMonth)}`,
    zipFilename: `pacote-contador-${period.fromMonth}-a-${period.toMonth}.zip`,
  }
}

export function sanitizeDocumentFilename(rawName: string): string {
  const withoutControl = Array.from(rawName)
    .filter((ch) => {
      const code = ch.charCodeAt(0)
      return code >= 32 && code !== 127
    })
    .join('')
  const basename = withoutControl.split(/[\\/]/).at(-1) ?? ''
  const cleaned = basename
    .replace(/[:*?"<>|]/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/^\.+/, '')
    .trim()
  return cleaned || 'documento'
}

export function allocateDocumentZipPath(
  row: Pick<DocumentRow, 'document_type' | 'reference_month' | 'original_name'>,
  usedPathsLower: Set<string>,
): { readonly path: string; readonly renamed: boolean } {
  const typeFolder = DOCUMENT_TYPE_SLUGS[row.document_type] ?? 'outro'
  const monthMatch = /^\d{4}-(0[1-9]|1[0-2])/.exec(row.reference_month)
  const monthFolder = monthMatch ? monthMatch[0] : 'sem-mes'
  const safeName = sanitizeDocumentFilename(row.original_name)
  const prefix = `documentos/${typeFolder}/${monthFolder}/`

  const candidate = `${prefix}${safeName}`
  if (!usedPathsLower.has(candidate.toLowerCase())) {
    usedPathsLower.add(candidate.toLowerCase())
    return { path: candidate, renamed: false }
  }

  const dotIndex = safeName.lastIndexOf('.')
  const stem = dotIndex > 0 ? safeName.slice(0, dotIndex) : safeName
  const ext = dotIndex > 0 ? safeName.slice(dotIndex) : ''

  let suffix = 2
  for (;;) {
    const nextPath = `${prefix}${stem}-${suffix}${ext}`
    if (!usedPathsLower.has(nextPath.toLowerCase())) {
      usedPathsLower.add(nextPath.toLowerCase())
      return { path: nextPath, renamed: true }
    }
    suffix += 1
  }
}

export function buildIncomeStatementCsv(statement: IncomeStatement, periodLabel: string): string {
  const headers = [
    'Período',
    'Identificador',
    'Receita bruta (R$)',
    'Cancelamentos e descontos (R$)',
    'Receita líquida (R$)',
    'Custo das mercadorias vendidas (R$)',
    'Lucro bruto (R$)',
    'Taxas de pagamento (R$)',
    'Fretes (R$)',
    'Impostos (R$)',
    'Contador e banco (R$)',
    'Garantias e manutenção (R$)',
    'Outras despesas (R$)',
    'Perdas de estoque (R$)',
    'Perdões e baixas (R$)',
    'Resultado do mês (R$)',
    'Avisos',
  ] as const

  const rows: AccountantCsvCell[][] = statement.months.map((item) => {
    const monthKey = item.month.slice(0, 7)
    const period = formatCsvPeriodFromDate(item.month, periodLabel)
    return [
      [period, 'free_text'],
      [`dre-${monthKey}`, 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.grossCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.deductionsCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.netRevenueCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.cogsCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.grossProfitCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.feesCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.freightCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.taxesCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.accountantCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.maintenanceCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.otherCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.inventoryLossCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.writeOffCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(item.resultCents)), 'numeric_or_code'],
      [gapMessages(item).join(' | ') || null, 'free_text'],
    ]
  })

  return buildPtBrCsv(headers, rows)
}

export function buildFiscalRevenueCsv(
  months: readonly string[],
  byYear: ReadonlyMap<number, FiscalRevenue | null>,
): string {
  const headers = [
    'Período',
    'Identificador',
    'Regime',
    'Faturamento do mês (R$)',
    'Acumulado no ano (R$)',
    'Limite do ano (R$)',
    'Teto com tolerância (R$)',
    'Saldo até o limite (R$)',
    'Uso do limite (%)',
  ] as const

  const rows: AccountantCsvCell[][] = months.map((monthKey) => {
    const year = Number(monthKey.slice(0, 4))
    const fiscal = byYear.get(year) ?? null
    const monthEntry = fiscal?.months.find((entry) => entry.month === monthKey)
    const monthCents = BigInt(monthEntry?.revenueCents ?? '0')
    const accumulatedCents = (fiscal?.months ?? [])
      .filter((entry) => entry.month <= monthKey)
      .reduce((sum, entry) => sum + BigInt(entry.revenueCents), 0n)
    const limitCents = fiscal?.limitCents !== null && fiscal?.limitCents !== undefined ? BigInt(fiscal.limitCents) : null
    const ceilingCents =
      fiscal?.ceilingCents !== null && fiscal?.ceilingCents !== undefined ? BigInt(fiscal.ceilingCents) : null
    const remainingCents = limitCents !== null ? limitCents - accumulatedCents : null
    const usedBasisPoints =
      limitCents !== null && limitCents > 0n ? (accumulatedCents * 10000n) / limitCents : null

    return [
      [formatPeriodMonthPtBr(monthKey), 'free_text'],
      [`faturamento-mei-${monthKey}`, 'numeric_or_code'],
      [fiscal?.regime ? fiscalRegimeLabels[fiscal.regime] : 'Não configurado', 'free_text'],
      [formatCentsAsCsvReais(monthCents), 'numeric_or_code'],
      [formatCentsAsCsvReais(accumulatedCents), 'numeric_or_code'],
      [limitCents !== null ? formatCentsAsCsvReais(limitCents) : null, 'numeric_or_code'],
      [ceilingCents !== null ? formatCentsAsCsvReais(ceilingCents) : null, 'numeric_or_code'],
      [remainingCents !== null ? formatCentsAsCsvReais(remainingCents) : null, 'numeric_or_code'],
      [usedBasisPoints !== null ? formatBasisPointsAsCsvPercent(usedBasisPoints) : null, 'numeric_or_code'],
    ]
  })

  return buildPtBrCsv(headers, rows)
}

export function buildSalesCsv(sales: readonly SaleSummary[], periodLabel: string): string {
  const headers = [
    'Período',
    'Identificador',
    'Data da entrega',
    'Origem',
    'Comprador',
    'Canal',
    'Nota fiscal emitida',
    'Qtd. unidades',
    'SKUs',
    'Valor bruto (R$)',
    'Desconto (R$)',
    'Valor cobrado (R$)',
    'Taxa de venda (R$)',
    'Frete do vendedor (R$)',
    'Receita líquida (R$)',
    'Custo total (R$)',
    'Situação do custo',
    'Lucro (R$)',
    'Recebido (R$)',
    'Saldo a receber (R$)',
    'Situação do recebível',
    'Ajustes de receita (R$)',
    'Reembolsos (R$)',
    'Observações',
  ] as const

  const rows: AccountantCsvCell[][] = sales.map((sale) => {
    const period = formatCsvPeriodFromDate(sale.deliveryDate, periodLabel)
    return [
      [period, 'free_text'],
      [sale.id, 'numeric_or_code'],
      [formatCsvDatePtBr(sale.deliveryDate), 'numeric_or_code'],
      [SALE_ORIGIN_LABELS[sale.originKind] ?? sale.originKind, 'free_text'],
      [sale.customerName, 'free_text'],
      [sale.salesChannel ? (SALE_CHANNEL_LABELS[sale.salesChannel] ?? sale.salesChannel) : null, 'free_text'],
      [sale.invoiceIssued === undefined ? null : sale.invoiceIssued ? 'Sim' : 'Não', 'free_text'],
      [String(sale.itemCount), 'numeric_or_code'],
      [sale.itemSkus.join(', ') || null, 'free_text'],
      [formatCentsAsCsvReais(sale.grossAmountCents), 'numeric_or_code'],
      [formatCentsAsCsvReais(sale.discountAmountCents), 'numeric_or_code'],
      [formatCentsAsCsvReais(sale.chargedAmountCents), 'numeric_or_code'],
      [formatCentsAsCsvReais(sale.feeAmountCents), 'numeric_or_code'],
      [formatCentsAsCsvReais(sale.sellerFreightAmountCents), 'numeric_or_code'],
      [formatCentsAsCsvReais(sale.netRevenueAmountCents), 'numeric_or_code'],
      [sale.totalCostCents !== null ? formatCentsAsCsvReais(sale.totalCostCents) : null, 'numeric_or_code'],
      [SALE_COST_COMPLETENESS_LABELS[sale.costCompleteness] ?? sale.costCompleteness, 'free_text'],
      [sale.profitCents !== null ? formatCentsAsCsvReais(sale.profitCents) : null, 'numeric_or_code'],
      [formatCentsAsCsvReais(sale.totalReceivableSettledCents), 'numeric_or_code'],
      [formatCentsAsCsvReais(sale.receivableRemainingCents), 'numeric_or_code'],
      [SALE_RECEIVABLE_STATUS_LABELS[sale.receivableStatus] ?? sale.receivableStatus, 'free_text'],
      [formatCentsAsCsvReais(sale.adjustedRevenueTotalCents ?? 0), 'numeric_or_code'],
      [formatCentsAsCsvReais(sale.refundedAmountTotalCents ?? 0), 'numeric_or_code'],
      [sale.notes, 'free_text'],
    ]
  })

  return buildPtBrCsv(headers, rows)
}

export function buildAcquisitionsCsv(
  acquisitions: readonly AcquisitionSummary[],
  suppliersById: ReadonlyMap<string, string>,
  periodLabel: string,
): string {
  const headers = [
    'Período',
    'Identificador',
    'Data da compra',
    'Tipo',
    'Título',
    'Situação',
    'Fornecedor',
    'Qtd. unidades',
    'Valor contratado (R$)',
    'Frete direto (R$)',
    'Tipo de frete',
    'Rateio de custo',
    'Soma alocada (R$)',
    'Origem / procedência',
    'Observações',
  ] as const

  const rows: AccountantCsvCell[][] = acquisitions.map((summary) => {
    const { acquisition } = summary
    const supplierName = acquisition.supplier_name ??
      (acquisition.supplier_id ? (suppliersById.get(acquisition.supplier_id) ?? null) : null)
    const freightMode = acquisition.freight_mode ?? 'not_declared'
    return [
      [formatCsvPeriodFromDate(acquisition.competence_date, periodLabel), 'free_text'],
      [acquisition.id, 'numeric_or_code'],
      [formatCsvDatePtBr(acquisition.competence_date), 'numeric_or_code'],
      [ACQUISITION_TYPE_LABELS[acquisition.acquisition_type] ?? acquisition.acquisition_type, 'free_text'],
      [acquisition.title, 'free_text'],
      [ACQUISITION_STATUS_LABELS[acquisition.status] ?? acquisition.status, 'free_text'],
      [supplierName, 'free_text'],
      [String(summary.itemCount), 'numeric_or_code'],
      [
        acquisition.contracted_amount_cents !== null
          ? formatCentsAsCsvReais(acquisition.contracted_amount_cents)
          : null,
        'numeric_or_code',
      ],
      [
        acquisition.direct_freight_cents !== null && acquisition.direct_freight_cents !== undefined
          ? formatCentsAsCsvReais(acquisition.direct_freight_cents)
          : null,
        'numeric_or_code',
      ],
      [FREIGHT_MODE_LABELS[freightMode] ?? freightMode, 'free_text'],
      [ALLOCATION_STATUS_LABELS[summary.allocationStatus] ?? summary.allocationStatus, 'free_text'],
      [summary.allocatedSumCents !== null ? formatCentsAsCsvReais(summary.allocatedSumCents) : null, 'numeric_or_code'],
      [acquisition.provenance_note ?? null, 'free_text'],
      [acquisition.notes, 'free_text'],
    ]
  })

  return buildPtBrCsv(headers, rows)
}

export function buildOwnerTransfersCsv(statement: OwnerTransferStatement, periodLabel: string): string {
  const headers = [
    'Período',
    'Identificador',
    'Data efetiva',
    'Tipo',
    'Modalidade',
    'Valor ou custo (R$)',
    'Meio de pagamento',
    'Peça / SKU',
    'Observação',
    'Estorno de',
    'Motivo',
  ] as const

  const rows: AccountantCsvCell[][] = []

  for (const event of statement.events) {
    const origin = event.reversalOf
      ? (`owner_${event.kind}_reversal` as const)
      : (`owner_${event.kind}` as const)
    rows.push([
      [formatCsvPeriodFromDate(event.effectiveDate, periodLabel), 'free_text'],
      [event.id, 'numeric_or_code'],
      [formatCsvDatePtBr(event.effectiveDate), 'numeric_or_code'],
      [CASH_ENTRY_ORIGIN_LABELS[origin] ?? origin, 'free_text'],
      ['Dinheiro', 'free_text'],
      [formatCentsAsCsvReais(event.amountCents), 'numeric_or_code'],
      [event.paymentMethod ? (PAYMENT_METHOD_LABELS[event.paymentMethod] ?? event.paymentMethod) : null, 'free_text'],
      [null, 'free_text'],
      [event.note, 'free_text'],
      [event.reversalOf, 'numeric_or_code'],
      [event.reason, 'free_text'],
    ])
  }

  for (const product of statement.productWithdrawals ?? []) {
    const note = product.reversedDate
      ? `Estornada em ${formatCsvDatePtBr(product.reversedDate)}${product.reversalReason ? ` · ${product.reversalReason}` : ''}`
      : null
    rows.push([
      [formatCsvPeriodFromDate(product.effectiveDate, periodLabel), 'free_text'],
      [product.id, 'numeric_or_code'],
      [formatCsvDatePtBr(product.effectiveDate), 'numeric_or_code'],
      [product.reversedDate ? 'Retirada em produto (estornada)' : 'Retirada em produto', 'free_text'],
      ['Produto', 'free_text'],
      [product.costCents !== null ? formatCentsAsCsvReais(BigInt(product.costCents)) : null, 'numeric_or_code'],
      [null, 'free_text'],
      [`${product.sku} · ${product.title}`, 'free_text'],
      [note, 'free_text'],
      [null, 'numeric_or_code'],
      [product.reason, 'free_text'],
    ])
  }

  return buildPtBrCsv(headers, rows)
}

export function buildMeiObligationsCsv(
  records: readonly MeiObligations[],
  months: readonly string[],
  years: readonly number[],
): string {
  const headers = [
    'Período',
    'Identificador',
    'Tipo',
    'Título',
    'Situação',
    'Vencimento',
    'Receita sem nota (R$)',
    'Receita com nota (R$)',
    'Receita total (R$)',
    'Registrado em',
    'Observação',
  ] as const

  const monthSet = new Set(months)
  const yearSet = new Set(years.map(String))
  const inPeriod = (period: string) => monthSet.has(period) || yearSet.has(period)

  const latest = records[0]
  const pendingItems = (latest?.items ?? []).filter((item) => inPeriod(item.period))
  const confirmations = (latest?.confirmations ?? []).filter((item) => inPeriod(item.period))
  const rows: AccountantCsvCell[][] = []
  const seenKeys = new Set<string>()

  // 1. Relatórios mensais de receitas brutas (OBR-01)
  for (const record of records) {
    const report = record.monthReport
    if (!report || !monthSet.has(report.period)) continue
    const key = `monthly_report:${report.period}`
    if (seenKeys.has(key)) continue
    seenKeys.add(key)

    const confirmation = confirmations.find((c) => c.kind === 'monthly_report' && c.period === report.period)
    const pending = pendingItems.find((i) => i.kind === 'monthly_report' && i.period === report.period)
    rows.push([
      [formatMeiPeriod(report.period), 'free_text'],
      [confirmation?.id ?? `mei-relatorio-${report.period}`, 'numeric_or_code'],
      [confirmationTitles.monthly_report, 'free_text'],
      ['Receitas brutas de comércio (revenda)', 'free_text'],
      [confirmation ? 'Confirmado' : pending ? 'Pendente' : 'Informativo', 'free_text'],
      [pending ? formatCsvDatePtBr(pending.dueOn) : null, 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(report.withoutInvoiceCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(report.withInvoiceCents)), 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(report.totalCents)), 'numeric_or_code'],
      [confirmation ? formatCsvDatePtBr(confirmation.recordedAt) : null, 'numeric_or_code'],
      [confirmation?.note ?? null, 'free_text'],
    ])
  }

  // 2. Preparação da DASN-SIMEI por ano no período
  for (const record of records) {
    const annual = record.annualReport
    if (!annual || !yearSet.has(String(annual.year))) continue
    const yearStr = String(annual.year)
    const key = `dasn:${yearStr}`
    if (seenKeys.has(key)) continue
    seenKeys.add(key)

    const confirmation = confirmations.find((c) => c.kind === 'dasn' && c.period === yearStr)
    const pending = pendingItems.find((i) => i.kind === 'dasn' && i.period === yearStr)
    const notes = [`Teve empregado: ${annual.hadEmployee ? 'Sim' : 'Não'}`]
    if (confirmation?.note) notes.push(confirmation.note)
    rows.push([
      [yearStr, 'free_text'],
      [confirmation?.id ?? `mei-dasn-${yearStr}`, 'numeric_or_code'],
      [confirmationTitles.dasn, 'free_text'],
      ['Declaração anual do MEI (comércio)', 'free_text'],
      [confirmation ? 'Confirmada' : pending ? 'Pendente' : 'Informativa', 'free_text'],
      [pending ? formatCsvDatePtBr(pending.dueOn) : null, 'numeric_or_code'],
      [null, 'numeric_or_code'],
      [null, 'numeric_or_code'],
      [formatCentsAsCsvReais(BigInt(annual.commerceCents)), 'numeric_or_code'],
      [confirmation ? formatCsvDatePtBr(confirmation.recordedAt) : null, 'numeric_or_code'],
      [notes.join(' | '), 'free_text'],
    ])
  }

  // 3. Pendências de DAS e lembretes (ou relatórios/DASN pendentes sem resumo correspondente)
  for (const item of pendingItems) {
    const dedupKey = `${item.kind}:${item.period}:${item.referenceId ?? ''}`
    if (seenKeys.has(`${item.kind}:${item.period}`) || seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)
    const kindLabel =
      item.kind === 'das_open'
        ? 'DAS em aberto'
        : item.kind === 'das_missing'
          ? 'DAS não lançado'
          : confirmationTitles[item.kind]
    rows.push([
      [formatMeiPeriod(item.period), 'free_text'],
      [item.referenceId ?? `obr-${item.kind}-${item.period}`, 'numeric_or_code'],
      [kindLabel, 'free_text'],
      [item.title, 'free_text'],
      ['Pendente', 'free_text'],
      [formatCsvDatePtBr(item.dueOn), 'numeric_or_code'],
      [null, 'numeric_or_code'],
      [null, 'numeric_or_code'],
      [null, 'numeric_or_code'],
      [null, 'numeric_or_code'],
      [null, 'free_text'],
    ])
  }

  // 4. Confirmações de lembretes (e outras confirmações sem relatório acima)
  for (const confirmation of confirmations) {
    const baseKey = `${confirmation.kind}:${confirmation.period}`
    if (confirmation.kind !== 'reminder' && seenKeys.has(baseKey)) continue
    const dedupKey = `confirm:${confirmation.id}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)
    rows.push([
      [formatMeiPeriod(confirmation.period), 'free_text'],
      [confirmation.id, 'numeric_or_code'],
      [confirmationTitles[confirmation.kind], 'free_text'],
      [confirmation.title ?? confirmationTitles[confirmation.kind], 'free_text'],
      ['Confirmado', 'free_text'],
      [null, 'numeric_or_code'],
      [null, 'numeric_or_code'],
      [null, 'numeric_or_code'],
      [null, 'numeric_or_code'],
      [formatCsvDatePtBr(confirmation.recordedAt), 'numeric_or_code'],
      [confirmation.note, 'free_text'],
    ])
  }

  return buildPtBrCsv(headers, rows)
}

export interface DocumentIndexEntry {
  readonly row: DocumentRow
  readonly zipPath: string | null
  readonly renamed: boolean
  readonly errorReason: string | null
}

export function buildDocumentsIndexCsv(entries: readonly DocumentIndexEntry[], periodLabel: string): string {
  const headers = [
    'Período',
    'Identificador',
    'Tipo',
    'Mês de referência',
    'Nome original',
    'Arquivo no pacote',
    'Vínculo',
    'Identificador do vínculo',
    'Descrição',
    'Tamanho (bytes)',
    'SHA-256',
    'Enviado em',
    'Situação',
  ] as const

  const rows: AccountantCsvCell[][] = entries.map(({ row, zipPath, renamed, errorReason }) => {
    const status = errorReason
      ? `não incluído: ${errorReason}`
      : renamed
        ? 'Incluído (nome ajustado para evitar repetição)'
        : 'Incluído'
    return [
      [formatCsvPeriodFromDate(row.reference_month, periodLabel), 'free_text'],
      [row.id, 'numeric_or_code'],
      [documentTypes[row.document_type] ?? row.document_type, 'free_text'],
      [formatCsvPeriodFromDate(row.reference_month, periodLabel), 'free_text'],
      [row.original_name, 'free_text'],
      [zipPath, 'free_text'],
      [row.link_type ? (documentLinks[row.link_type] ?? row.link_type) : 'Sem vínculo', 'free_text'],
      [row.link_id, 'numeric_or_code'],
      [row.description, 'free_text'],
      [String(row.size_bytes), 'numeric_or_code'],
      [row.sha256, 'numeric_or_code'],
      [formatCsvDatePtBr(row.created_at), 'numeric_or_code'],
      [status, 'free_text'],
    ]
  })

  return buildPtBrCsv(headers, rows)
}

function buildReadmeText(input: {
  readonly companyName: string
  readonly period: ResolvedAccountantPeriod
  readonly generatedAt: string
  readonly steps: readonly AccountantStepState[]
  readonly warnings: readonly string[]
  readonly documentFailures: readonly { readonly originalName: string; readonly reason: string }[]
}): string {
  const lines: string[] = [
    'PACOTE DO CONTADOR — Lote a Lote',
    '================================',
    '',
    `Empresa: ${input.companyName}`,
    `Período: ${input.period.label} (${formatCsvDatePtBr(input.period.dateFrom)} a ${formatCsvDatePtBr(input.period.dateTo)})`,
    `Data de geração: ${formatCsvDatePtBr(input.generatedAt) ?? input.generatedAt}`,
    '',
    'COMO ABRIR AS PLANILHAS',
    '-----------------------',
    'Os arquivos CSV estão em UTF-8 com BOM, separados por ponto e vírgula (;),',
    'com vírgula nas casas decimais e datas no formato dd/mm/aaaa, prontos para',
    'abrir direto no Microsoft Excel em português do Brasil.',
    'Todos os valores monetários são apurados em centavos inteiros no sistema e',
    'convertidos para reais somente na exportação. Toda linha traz o período e o',
    'identificador da operação.',
    '',
    'ARQUIVOS DO PACOTE',
    '------------------',
  ]

  for (const def of STEP_DEFINITIONS) {
    if (def.id === 'zip') continue
    const state = input.steps.find((step) => step.id === def.id)
    if (!state) continue
    if (state.status === 'done') {
      const countText =
        state.rowCount !== undefined
          ? ` (${state.rowCount} ${state.rowCount === 1 ? 'registro' : 'registros'})`
          : ''
      lines.push(`- ${def.targetPath} — incluído${countText}`)
      lines.push(`  ${def.description}`)
    } else if (state.status === 'skipped') {
      lines.push(`- ${def.targetPath} — não incluído: ${state.detail ?? 'não selecionado'}`)
    } else if (state.status === 'error') {
      lines.push(`- ${def.targetPath} — não incluído: ${state.error ?? 'erro ao consultar os dados'}`)
    }
  }

  if (input.documentFailures.length > 0) {
    lines.push('')
    lines.push('DOCUMENTOS COM FALHA NO DOWNLOAD')
    lines.push('--------------------------------')
    for (const failure of input.documentFailures) {
      lines.push(`- ${failure.originalName} — não incluído: ${failure.reason}`)
    }
  }

  lines.push('')
  lines.push('AVISOS E LACUNAS')
  lines.push('----------------')
  if (input.warnings.length === 0) {
    lines.push('- Nenhum aviso adicional registrado para este período.')
  } else {
    for (const warning of input.warnings) {
      lines.push(`- ${warning}`)
    }
  }

  return `${lines.join('\r\n')}\r\n`
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  return error instanceof Error && error.name === 'AbortError'
}

function friendlyFailureMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    const raw = error.message.trim()
    if (/sqlstate|pg_catalog|relation\s+"|syntax error/i.test(raw)) return fallback
    return raw
  }
  return fallback
}

function createReceivableIdResolver(sales: readonly SaleSummary[] | null) {
  if (!sales || sales.length === 0) return undefined
  const bySignature = new Map<string, string[]>()
  for (const sale of sales) {
    const sig = [
      sale.deliveryDate,
      sale.customerName ?? '',
      sale.chargedAmountCents,
      sale.totalReceivableSettledCents,
      sale.receivableRemainingCents,
      sale.receivableStatus,
    ].join('|')
    const list = bySignature.get(sig) ?? []
    list.push(sale.id)
    bySignature.set(sig, list)
  }
  const used = new Set<string>()
  return (row: ReceivableExportRow, index: number): string => {
    const sig = [
      row.deliveryDate,
      row.customerName ?? '',
      row.chargedAmountCents,
      row.receivedCents,
      row.remainingCents,
      row.status,
    ].join('|')
    const candidates = bySignature.get(sig)
    if (candidates) {
      const next = candidates.find((id) => !used.has(id))
      if (next) {
        used.add(next)
        return next
      }
    }
    return `recebivel-${row.deliveryDate}-${index + 1}`
  }
}

function todayIsoLocal(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

async function yieldToUi(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

export async function buildAccountantPackage(
  input: BuildAccountantPackageInput,
): Promise<AccountantPackageResult> {
  const period = resolveAccountantPeriod(input.period)
  const generatedAt = input.generatedAt ?? todayIsoLocal()
  const { companyId, companyName, includeDocuments, deps, signal, onProgress } = input
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch

  const steps: AccountantStepState[] = STEP_DEFINITIONS.map((def) => ({
    id: def.id,
    label: def.label,
    targetPath: def.targetPath,
    status: def.id === 'documents' && !includeDocuments ? 'skipped' : 'pending',
    ...(def.id === 'documents' && !includeDocuments
      ? { detail: 'opção de documentos anexados desmarcada' }
      : {}),
  }))

  const activeStepsCount = steps.filter((step) => step.status !== 'skipped').length
  const zipEntries: Zippable = {}
  const filePaths: string[] = []
  const warnings: string[] = []
  const errors: { readonly stepId: AccountantStepId; readonly label: string; readonly reason: string }[] = []
  const documentFailures: { readonly originalName: string; readonly reason: string }[] = []
  let loadedSales: readonly SaleSummary[] | null = null
  let sessionExpired = false

  function emit(currentStepId: AccountantStepId | null) {
    const completedSteps = steps.filter(
      (step) => step.status === 'done' || step.status === 'error',
    ).length
    onProgress?.({
      completedSteps,
      totalSteps: activeStepsCount,
      currentStepId,
      steps: steps.map((step) => ({ ...step })),
    })
  }

  function updateStep(id: AccountantStepId, patch: Partial<AccountantStepState>) {
    const index = steps.findIndex((step) => step.id === id)
    if (index >= 0) {
      steps[index] = { ...steps[index]!, ...patch }
    }
  }

  function checkCancelled(): boolean {
    if (!signal?.aborted) return false
    for (let i = 0; i < steps.length; i += 1) {
      if (steps[i]!.status === 'pending' || steps[i]!.status === 'running') {
        steps[i] = { ...steps[i]!, status: 'cancelled' }
      }
    }
    emit(null)
    return true
  }

  function addCsv(path: string, content: string) {
    zipEntries[path] = [strToU8(content), { level: 6 }]
    filePaths.push(path)
  }

  async function runStep(
    id: AccountantStepId,
    executor: () => Promise<{ readonly rowCount?: number } | 'session_expired'>,
  ): Promise<boolean> {
    if (checkCancelled()) return false
    updateStep(id, { status: 'running', detail: undefined, error: undefined })
    emit(id)
    try {
      const outcome = await executor()
      if (outcome === 'session_expired') {
        sessionExpired = true
        updateStep(id, { status: 'error', error: 'Sessão encerrada.' })
        emit(null)
        return false
      }
      if (checkCancelled()) return false
      updateStep(id, { status: 'done', rowCount: outcome.rowCount, detail: undefined })
      emit(null)
      return true
    } catch (err) {
      if (isAbortError(err, signal)) {
        checkCancelled()
        return false
      }
      const stepDef = STEP_DEFINITIONS.find((def) => def.id === id)!
      const reason = friendlyFailureMessage(err, `não foi possível consultar ${stepDef.label.toLowerCase()}.`)
      updateStep(id, { status: 'error', error: reason, detail: undefined })
      errors.push({ stepId: id, label: stepDef.label, reason })
      emit(null)
      return true
    }
  }

  emit(null)

  // 1. DRE (resumo/resultado-do-mes.csv)
  if (
    !(await runStep('income_statement', async () => {
      if (!deps.queryIncomeStatement) {
        throw new Error('serviço de resultado do mês indisponível neste ambiente')
      }
      const res = await deps.queryIncomeStatement(
        companyId,
        `${period.fromMonth}-01`,
        `${period.toMonth}-01`,
      )
      if (!res.ok) {
        if (res.code === 'session_expired') return 'session_expired'
        throw new Error(res.message)
      }
      addCsv('resumo/resultado-do-mes.csv', buildIncomeStatementCsv(res.data, period.label))
      for (const month of res.data.months) {
        for (const msg of gapMessages(month)) {
          warnings.push(`Resultado (${formatCsvPeriodFromDate(month.month, period.label)}): ${msg}`)
        }
      }
      return { rowCount: res.data.months.length }
    }))
  ) {
    return sessionExpired ? { status: 'session_expired', steps } : { status: 'cancelled', steps }
  }

  // 2. Faturamento MEI (resumo/faturamento-mei.csv)
  if (
    !(await runStep('fiscal_revenue', async () => {
      const queryFiscal = deps.financeService.queryFiscalRevenue
      if (!queryFiscal) {
        throw new Error('consulta de limite do MEI indisponível neste ambiente')
      }
      const byYear = new Map<number, FiscalRevenue | null>()
      let unconfiguredNoted = false
      for (const year of period.years) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        const res = await queryFiscal.call(deps.financeService, companyId, year, false)
        if (!res.ok) {
          if (res.code === 'session_expired') return 'session_expired'
          throw new Error(res.message)
        }
        byYear.set(year, res.data)
        if (!res.data?.regime && !unconfiguredNoted) {
          unconfiguredNoted = true
          warnings.push('Faturamento MEI: regime fiscal não configurado; limites ficam em branco.')
        }
      }
      addCsv('resumo/faturamento-mei.csv', buildFiscalRevenueCsv(period.months, byYear))
      return { rowCount: period.months.length }
    }))
  ) {
    return sessionExpired ? { status: 'session_expired', steps } : { status: 'cancelled', steps }
  }

  // 3. Movimentos de caixa (movimentos/caixa.csv)
  if (
    !(await runStep('cash', async () => {
      const exportEntries = deps.financeService.exportEntries
      if (!exportEntries) {
        throw new Error('exportação de caixa indisponível neste ambiente')
      }
      const res = await exportEntries.call(deps.financeService, companyId, 'cash', {
        dateFrom: period.dateFrom,
        dateTo: period.dateTo,
      })
      if (!res.ok) {
        if (res.code === 'session_expired') return 'session_expired'
        throw new Error(res.message)
      }
      const csv = buildAccountantFinanceCsv(res.data, 'cash', { periodLabel: period.label })
      if (!csv.ok) {
        throw new Error(
          csv.reason === 'too_large'
            ? `recorte com ${csv.total} movimentos (limite de ${csv.maxRows}); escolha um período menor`
            : 'exportação de caixa veio incompleta',
        )
      }
      addCsv('movimentos/caixa.csv', csv.file.content)
      return { rowCount: csv.file.rowCount }
    }))
  ) {
    return sessionExpired ? { status: 'session_expired', steps } : { status: 'cancelled', steps }
  }

  // 4. Contas a pagar (movimentos/contas-a-pagar.csv)
  if (
    !(await runStep('obligations', async () => {
      const exportEntries = deps.financeService.exportEntries
      if (!exportEntries) {
        throw new Error('exportação de contas a pagar indisponível neste ambiente')
      }
      const res = await exportEntries.call(deps.financeService, companyId, 'obligations', {
        dateFrom: period.dateFrom,
        dateTo: period.dateTo,
      })
      if (!res.ok) {
        if (res.code === 'session_expired') return 'session_expired'
        throw new Error(res.message)
      }
      const csv = buildAccountantFinanceCsv(res.data, 'obligations', { periodLabel: period.label })
      if (!csv.ok) {
        throw new Error(
          csv.reason === 'too_large'
            ? `recorte com ${csv.total} contas a pagar (limite de ${csv.maxRows})`
            : 'exportação de contas a pagar veio incompleta',
        )
      }
      addCsv('movimentos/contas-a-pagar.csv', csv.file.content)
      warnings.push(
        'Contas a pagar: inclui todas as obrigações da empresa (incluindo contas de abertura), pois obrigações podem vencer fora do período escolhido.',
      )
      return { rowCount: csv.file.rowCount }
    }))
  ) {
    return sessionExpired ? { status: 'session_expired', steps } : { status: 'cancelled', steps }
  }

  // 5. Vendas do período (movimentos/vendas.csv)
  if (
    !(await runStep('sales', async () => {
      const salesService = deps.loadSalesService ? await deps.loadSalesService() : null
      if (!salesService) {
        throw new Error('serviço de vendas indisponível neste ambiente')
      }
      const collected: SaleSummary[] = []
      let page = 0
      const maxPages = 500
      while (page < maxPages) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        const res = await salesService.listSales(companyId, {
          dateFrom: period.dateFrom,
          dateTo: period.dateTo,
          page,
          limit: 100,
        })
        if (!res.ok) {
          if (res.code === 'session_expired') return 'session_expired'
          throw new Error(res.message)
        }
        collected.push(...res.data.items)
        if (!res.data.hasMore || res.data.items.length === 0) break
        page += 1
      }
      loadedSales = collected
      addCsv('movimentos/vendas.csv', buildSalesCsv(collected, period.label))
      return { rowCount: collected.length }
    }))
  ) {
    return sessionExpired ? { status: 'session_expired', steps } : { status: 'cancelled', steps }
  }

  // 6. Contas a receber (movimentos/contas-a-receber.csv)
  if (
    !(await runStep('receivables', async () => {
      const exportEntries = deps.financeService.exportEntries
      if (!exportEntries) {
        throw new Error('exportação de contas a receber indisponível neste ambiente')
      }
      const res = await exportEntries.call(deps.financeService, companyId, 'receivables', {
        dateFrom: period.dateFrom,
        dateTo: period.dateTo,
      })
      if (!res.ok) {
        if (res.code === 'session_expired') return 'session_expired'
        throw new Error(res.message)
      }
      const csv = buildAccountantFinanceCsv(res.data, 'receivables', {
        periodLabel: period.label,
        resolveReceivableId: createReceivableIdResolver(loadedSales),
      })
      if (!csv.ok) {
        throw new Error(
          csv.reason === 'too_large'
            ? `recorte com ${csv.total} contas a receber (limite de ${csv.maxRows}); escolha um período menor`
            : 'exportação de contas a receber veio incompleta',
        )
      }
      addCsv('movimentos/contas-a-receber.csv', csv.file.content)
      warnings.push(
        'Contas a receber: cobre vendas operacionais entregues no período; saldos de reservas e de abertura ficam de fora.',
      )
      return { rowCount: csv.file.rowCount }
    }))
  ) {
    return sessionExpired ? { status: 'session_expired', steps } : { status: 'cancelled', steps }
  }

  // 7. Compras do período (movimentos/compras.csv)
  if (
    !(await runStep('acquisitions', async () => {
      const acquisitionsService = deps.loadAcquisitionsService ? await deps.loadAcquisitionsService() : null
      if (!acquisitionsService) {
        throw new Error('serviço de compras indisponível neste ambiente')
      }
      const res = await acquisitionsService.listAcquisitions(companyId)
      if (!res.ok) {
        if (res.code === 'session_expired') return 'session_expired'
        throw new Error(res.message)
      }
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      const filtered = res.data.filter(
        (summary) =>
          summary.acquisition.competence_date >= period.dateFrom &&
          summary.acquisition.competence_date <= period.dateTo,
      )
      const suppliersById = new Map<string, string>()
      if (acquisitionsService.suppliers && filtered.some(({ acquisition }) => acquisition.supplier_id && !acquisition.supplier_name)) {
        try {
          const supRes = await acquisitionsService.suppliers.list(companyId)
          if (supRes.ok) {
            for (const sup of supRes.data) {
              suppliersById.set(sup.id, sup.name)
            }
          }
        } catch {
          // Fornecedor é informação complementar; não bloqueia a exportação de compras.
        }
      }
      addCsv('movimentos/compras.csv', buildAcquisitionsCsv(filtered, suppliersById, period.label))
      return { rowCount: filtered.length }
    }))
  ) {
    return sessionExpired ? { status: 'session_expired', steps } : { status: 'cancelled', steps }
  }

  // 8. Retiradas e aportes (movimentos/retiradas-e-aportes.csv)
  if (
    !(await runStep('owner_transfers', async () => {
      const queryOwnerTransfers = deps.financeService.queryOwnerTransfers
      if (!queryOwnerTransfers) {
        throw new Error('consulta de retiradas e aportes indisponível neste ambiente')
      }
      const res = await queryOwnerTransfers.call(deps.financeService, companyId, period.dateFrom, period.dateTo)
      if (!res.ok) {
        if (res.code === 'session_expired') return 'session_expired'
        throw new Error(res.message)
      }
      addCsv('movimentos/retiradas-e-aportes.csv', buildOwnerTransfersCsv(res.data, period.label))
      return { rowCount: res.data.events.length + (res.data.productWithdrawals?.length ?? 0) }
    }))
  ) {
    return sessionExpired ? { status: 'session_expired', steps } : { status: 'cancelled', steps }
  }

  // 9. Estoque no fim do período (posição atual + aviso no LEIA-ME)
  if (
    !(await runStep('inventory', async () => {
      const inventoryService = deps.loadInventoryService ? await deps.loadInventoryService() : null
      if (!inventoryService?.exportInventory) {
        throw new Error('exportação de estoque indisponível neste ambiente')
      }
      const res = await inventoryService.exportInventory(companyId, {
        ...DEFAULT_INVENTORY_QUERY,
        status: 'physical',
      })
      if (!res.ok) {
        if (res.code === 'session_expired') return 'session_expired'
        throw new Error(res.message)
      }
      const csv = buildAccountantInventoryCsv(res.data, { periodLabel: period.label })
      if (!csv.ok) {
        throw new Error(
          csv.reason === 'too_large'
            ? `estoque atual com ${csv.total} unidades (limite de ${csv.maxRows})`
            : 'exportação de estoque veio incompleta',
        )
      }
      addCsv('estoque/estoque-no-fim-do-periodo.csv', csv.file.content)
      warnings.push(
        `Estoque: ainda não existe posição histórica de estoque em datas passadas; o arquivo estoque/estoque-no-fim-do-periodo.csv traz o estoque físico atual em ${formatCsvDatePtBr(res.data.businessDate) ?? res.data.businessDate}.`,
      )
      return { rowCount: csv.file.rowCount }
    }))
  ) {
    return sessionExpired ? { status: 'session_expired', steps } : { status: 'cancelled', steps }
  }

  // 10. DAS e obrigações do MEI (impostos/das-e-obrigacoes.csv)
  if (
    !(await runStep('mei_obligations', async () => {
      const queryMei = deps.financeService.queryMeiObligations
      if (!queryMei) {
        throw new Error('consulta de obrigações do MEI indisponível neste ambiente')
      }
      const records: MeiObligations[] = []
      const queriedYears = new Set<number>()
      for (const month of period.months) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        const year = Number(month.slice(0, 4))
        const includeYear = !queriedYears.has(year)
        queriedYears.add(year)
        const res = await queryMei.call(deps.financeService, companyId, {
          month,
          ...(includeYear ? { year } : {}),
        })
        if (!res.ok) {
          if (res.code === 'session_expired') return 'session_expired'
          throw new Error(res.message)
        }
        records.push(res.data)
        if (!res.data.startsOn) {
          warnings.push('DAS e obrigações do MEI: regime MEI não está cadastrado; nenhum relatório do MEI foi gerado.')
          break
        }
      }
      const meiCsv = buildMeiObligationsCsv(records, period.months, period.years)
      addCsv('impostos/das-e-obrigacoes.csv', meiCsv)
      const meiRowCount = Math.max(0, meiCsv.split('\r\n').length - 1)
      return { rowCount: meiRowCount }
    }))
  ) {
    return sessionExpired ? { status: 'session_expired', steps } : { status: 'cancelled', steps }
  }

  // 11. Documentos anexados (DOC-01)
  if (includeDocuments) {
    if (
      !(await runStep('documents', async () => {
        const docsService = deps.documentsService
        if (!docsService) {
          throw new Error('serviço de documentos indisponível neste ambiente')
        }
        const collectedById = new Map<string, DocumentRow>()

        async function fetchDocsWithFilter(filters: { year: number; month?: number }) {
          let offset = 0
          for (let guard = 0; guard < 200; guard += 1) {
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
            const page = await docsService!.query(companyId, filters, offset)
            for (const row of page.rows) {
              const refMonth = row.reference_month.slice(0, 7)
              if (refMonth >= period.fromMonth && refMonth <= period.toMonth) {
                collectedById.set(row.id, row)
              }
            }
            if (!page.has_more || page.rows.length === 0) break
            offset += page.rows.length || documentPageSize
          }
        }

        if (period.mode === 'month') {
          await fetchDocsWithFilter({
            year: Number(period.fromMonth.slice(0, 4)),
            month: Number(period.fromMonth.slice(5, 7)),
          })
        } else if (period.mode === 'year') {
          await fetchDocsWithFilter({ year: period.years[0]! })
        } else if (period.months.length <= 3) {
          for (const m of period.months) {
            await fetchDocsWithFilter({ year: Number(m.slice(0, 4)), month: Number(m.slice(5, 7)) })
          }
        } else {
          for (const year of period.years) {
            await fetchDocsWithFilter({ year })
          }
        }

        const ordered = [...collectedById.values()].sort((a, b) =>
          a.document_type.localeCompare(b.document_type) ||
          a.reference_month.localeCompare(b.reference_month) ||
          a.created_at.localeCompare(b.created_at) ||
          a.id.localeCompare(b.id),
        )

        const usedPathsLower = new Set<string>()
        const indexEntries: DocumentIndexEntry[] = []
        let renamedCount = 0
        let downloadedCount = 0

        for (let i = 0; i < ordered.length; i += 1) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
          const row = ordered[i]!
          updateStep('documents', {
            detail: `Baixando documento ${i + 1} de ${ordered.length}...`,
          })
          emit('documents')

          const allocation = allocateDocumentZipPath(row, usedPathsLower)
          try {
            const url = await docsService.signedUrl(row)
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
            const response = await fetchImpl(url, { signal })
            if (!response.ok) {
              throw new Error(`falha ao baixar arquivo (código ${response.status})`)
            }
            const buffer = await response.arrayBuffer()
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
            zipEntries[allocation.path] = [new Uint8Array(buffer), { level: 0 }]
            filePaths.push(allocation.path)
            if (allocation.renamed) renamedCount += 1
            downloadedCount += 1
            indexEntries.push({
              row,
              zipPath: allocation.path,
              renamed: allocation.renamed,
              errorReason: null,
            })
          } catch (err) {
            if (isAbortError(err, signal)) throw err
            const reason = friendlyFailureMessage(err, 'não foi possível baixar o documento')
            documentFailures.push({ originalName: row.original_name, reason })
            errors.push({
              stepId: 'documents',
              label: `Documento (${row.original_name})`,
              reason,
            })
            indexEntries.push({
              row,
              zipPath: null,
              renamed: false,
              errorReason: reason,
            })
          }
        }

        addCsv('documentos/indice.csv', buildDocumentsIndexCsv(indexEntries, period.label))
        if (renamedCount > 0) {
          warnings.push(
            `Documentos: ${renamedCount} ${renamedCount === 1 ? 'arquivo teve' : 'arquivos tiveram'} sufixo numérico no nome para evitar sobrescrita de nomes repetidos.`,
          )
        }
        if (documentFailures.length > 0) {
          warnings.push(
            `Documentos: ${documentFailures.length} ${documentFailures.length === 1 ? 'arquivo falhou' : 'arquivos falharam'} no download e ${documentFailures.length === 1 ? 'foi listado' : 'foram listados'} como não incluído.`,
          )
        }
        return { rowCount: downloadedCount }
      }))
    ) {
      return sessionExpired ? { status: 'session_expired', steps } : { status: 'cancelled', steps }
    }
  }

  // 12. LEIA-ME.txt e montagem final do ZIP com fflate
  if (checkCancelled()) return { status: 'cancelled', steps }
  updateStep('zip', { status: 'running', detail: 'Compactando arquivos...' })
  emit('zip')
  await yieldToUi()
  if (checkCancelled()) return { status: 'cancelled', steps }

  const readmeText = buildReadmeText({
    companyName,
    period,
    generatedAt,
    steps,
    warnings,
    documentFailures,
  })
  zipEntries['LEIA-ME.txt'] = [strToU8(readmeText), { level: 6 }]
  filePaths.unshift('LEIA-ME.txt')

  const bytes = zipSync(zipEntries)
  if (checkCancelled()) return { status: 'cancelled', steps }

  updateStep('zip', { status: 'done', detail: undefined, rowCount: filePaths.length })
  emit(null)

  return {
    status: 'done',
    filename: period.zipFilename,
    bytes,
    filePaths,
    steps,
    warnings,
    errors,
  }
}
