import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import type { AcquisitionSummary } from '../acquisitions/types'
import type { DocumentRow } from '../documents/documentsService'
import { parseMoneyCents } from '../domain/contracts'
import type { InventoryExport } from '../inventory/types'
import type { SaleSummary } from '../sales/types'
import {
  buildPtBrCsv,
  formatBasisPointsAsCsvPercent,
  formatCentsAsCsvReais,
  formatCsvDatePtBr,
} from './accountantCsv'
import {
  allocateDocumentZipPath,
  buildAccountantPackage,
  resolveAccountantPeriod,
  sanitizeDocumentFilename,
  type AccountantPackageDeps,
} from './accountantPackage'
import type { FiscalRevenue } from './fiscalRevenue'
import { emptyMonth, type IncomeStatement } from './incomeStatement'
import type { MeiObligations } from './meiObligations'
import type { FinanceExport, OwnerTransferStatement } from './types'

// Dados 100% sintéticos para testes unitários do EXP-01.
const cents = (value: number) => parseMoneyCents(value, { allowNegative: true })

function makeIncomeStatement(months: readonly string[]): IncomeStatement {
  return {
    companyId: 'comp-synth',
    months: months.map((month, idx) => ({
      ...emptyMonth(`${month}-01`),
      grossCents: String(150000 + idx * 10000),
      deductionsCents: '5000',
      netRevenueCents: String(145000 + idx * 10000),
      cogsCents: '80000',
      grossProfitCents: String(65000 + idx * 10000),
      feesCents: '3500',
      freightCents: '2500',
      taxesCents: '7590',
      accountantCents: '0',
      maintenanceCents: '1000',
      otherCents: '4000',
      inventoryLossCents: '0',
      writeOffCents: '0',
      resultCents: String(46410 + idx * 10000),
      gaps: {
        unknownCostUnits: idx === 0 ? 1 : 0,
        unknownCostAdjustments: 0,
        unknownCostDisposals: 0,
        legacyRecords: 0,
        retainedDepositsCents: '0',
      },
    })),
  }
}

function makeFiscalRevenue(year: number): FiscalRevenue {
  return {
    companyId: 'comp-synth',
    year,
    businessDate: `${year}-12-18`,
    regime: 'mei',
    startsOn: `${year}-01-01`,
    configuredLimitCents: '8100000',
    toleranceBasisPoints: 2000,
    revenueCents: '320000',
    limitCents: '8100000',
    ceilingCents: '9720000',
    remainingCents: '7780000',
    usedBasisPoints: '395',
    warning: 'normal',
    nearCeiling: false,
    forecastMonth: null,
    ceilingForecastMonth: null,
    months: Array.from({ length: 12 }, (_, i) => ({
      month: `${year}-${String(i + 1).padStart(2, '0')}`,
      revenueCents: String((i + 1) * 10000),
    })),
  }
}

function makeCashExport(): FinanceExport {
  return {
    kind: 'cash',
    status: 'ok',
    companyId: 'comp-synth',
    businessDate: '2026-12-18',
    timezone: 'America/Sao_Paulo',
    total: 1,
    maxRows: 5000,
    items: [
      {
        id: 'cash-001',
        effectiveDate: '2026-12-10',
        entryDirection: 'outflow',
        entryOrigin: 'general_expense',
        expenseCategory: 'das_mei',
        amountCents: cents(7590),
        description: 'DAS MEI 12/2026',
        paymentMethod: 'pix',
      },
    ],
  }
}

function makeObligationsExport(): FinanceExport {
  return {
    kind: 'obligations',
    status: 'ok',
    companyId: 'comp-synth',
    businessDate: '2026-12-18',
    timezone: 'America/Sao_Paulo',
    total: 1,
    maxRows: 5000,
    items: [
      {
        id: 'ob-001',
        obligationOrigin: 'general_expense',
        expenseCategory: 'software_internet',
        status: 'open',
        isOverdue: false,
        description: 'Internet bancada',
        originalAmountCents: cents(12990),
        remainingAmountCents: cents(12990),
        competenceDate: '2026-12-10',
        dueDate: '2027-01-22',
        counterpartyName: 'Provedor Sintético',
      },
    ],
  }
}

function makeReceivablesExport(): FinanceExport {
  return {
    kind: 'receivables',
    status: 'ok',
    companyId: 'comp-synth',
    businessDate: '2026-12-18',
    timezone: 'America/Sao_Paulo',
    total: 1,
    maxRows: 5000,
    items: [
      {
        deliveryDate: '2026-12-05',
        customerName: 'Cliente Teste',
        description: 'Placa Sintética X1',
        chargedAmountCents: cents(150000),
        receivedCents: cents(100000),
        remainingCents: cents(50000),
        dueDate: '2026-12-20',
        status: 'partially_received',
      },
    ],
  }
}

function makeSale(): SaleSummary {
  return {
    id: 'sale-001',
    companyId: 'comp-synth',
    status: 'confirmed',
    originKind: 'direct',
    originReservationId: null,
    version: 1,
    deliveryDate: '2026-12-05',
    competenceYear: 2026,
    competenceMonth: 12,
    customerName: 'Cliente Teste',
    customerContact: null,
    salesChannel: 'whatsapp',
    salesChannelNote: null,
    currencyCode: 'BRL',
    grossAmountCents: cents(155000),
    discountAmountCents: cents(5000),
    chargedAmountCents: cents(150000),
    feeAmountCents: cents(3500),
    sellerFreightAmountCents: cents(2500),
    totalChargesCents: cents(6000),
    netRevenueAmountCents: cents(144000),
    costCompleteness: 'complete',
    knownCostItemCount: 1,
    unknownCostItemCount: 0,
    totalCostCents: cents(80000),
    profitCents: cents(64000),
    carriedReservationDepositCents: cents(0),
    directReceiptsGrossCents: cents(100000),
    directReceiptsNetCashCents: cents(100000),
    totalReceivableSettledCents: cents(100000),
    receivableRemainingCents: cents(50000),
    receivableStatus: 'partially_received',
    chargesWithheldTotalCents: cents(0),
    chargesPaidSeparatelyTotalCents: cents(0),
    chargesRemainingTotalCents: cents(6000),
    chargeSettlementStatus: 'open',
    totalCashCollectedCents: cents(100000),
    netCashEffectCents: cents(100000),
    itemCount: 1,
    itemSkus: ['GPU-0001'],
    installmentCount: 1,
    overdueInstallmentCount: 0,
    nextDueDate: '2026-12-20',
    notes: 'Venda sintética',
    createdBy: 'user-1',
    recordedAt: '2026-12-05T12:00:00Z',
    updatedAt: '2026-12-05T12:00:00Z',
    invoiceIssued: true,
  }
}

function makeAcquisition(competenceDate: string, id: string): AcquisitionSummary {
  return {
    acquisition: {
      id,
      company_id: 'comp-synth',
      acquisition_type: 'lot',
      title: `Lote Sintético ${id}`,
      status: 'open',
      competence_date: competenceDate,
      currency_code: 'BRL',
      contracted_amount_cents: cents(200000),
      direct_freight_cents: cents(15000),
      freight_mode: 'additional',
      cost_allocation_method: 'manual',
      cost_allocated_at: `${competenceDate}T10:00:00Z`,
      notes: null,
      source_system: 'app',
      recorded_by_source: 'user',
      created_by: 'user-1',
      recorded_at: `${competenceDate}T10:00:00Z`,
      updated_at: `${competenceDate}T10:00:00Z`,
      supplier_id: 'sup-1',
      supplier_name: 'Fornecedor Alpha',
      provenance_note: 'Compra sintética',
    },
    itemCount: 2,
    allocatedSumCents: cents(215000),
    allocationStatus: 'allocated',
  }
}

function makeOwnerTransfers(): OwnerTransferStatement {
  return {
    companyId: 'comp-synth',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    events: [
      {
        id: 'ot-001',
        kind: 'withdrawal',
        amountCents: cents(50000),
        effectiveDate: '2026-12-11',
        paymentMethod: 'pix',
        note: 'Pró-labore sintético',
        reversalOf: null,
        reason: null,
      },
    ],
    productWithdrawals: [
      {
        id: 'pw-001',
        itemId: 'item-9',
        sku: 'MEM-0009',
        title: 'Memória Sintética 16GB',
        effectiveDate: '2026-12-12',
        costCents: '18000',
        reason: 'Uso próprio bancada',
        reversedDate: null,
        reversalReason: null,
      },
    ],
    months: { '2026-12': { withdrawnCents: '50000', contributedCents: '0' } },
  }
}

function makeInventoryExport(): InventoryExport {
  return {
    status: 'ok',
    companyId: 'comp-synth',
    businessDate: '2026-12-18',
    timezone: 'America/Sao_Paulo',
    sort: 'entry_desc',
    total: 1,
    maxRows: 5000,
    items: [
      {
        id: 'item-001',
        sku: 'GPU-0002',
        category: 'Placa de vídeo',
        title: 'GPU Sintética Z2',
        brand: 'MarcaX',
        model: 'Z2',
        serialNumber: 'SN-123',
        condition: 'used',
        operationalStatus: 'available',
        cycleEntryDate: '2026-11-28',
        cycleNumber: 1,
        originTitle: 'Lote Sintético acq-1',
        originType: 'lot',
        cycleBaseCostCents: cents(95000),
        costState: 'declared',
        directCostCents: cents(5000),
        totalCostCents: cents(100000),
        listedPriceCents: cents(145000),
        ageDays: 20,
        ageState: 'known',
      },
    ],
  }
}

function makeMeiObligations(month: string, year?: number): MeiObligations {
  return {
    companyId: 'comp-synth',
    businessDate: '2026-12-18',
    startsOn: '2025-01-01',
    items: [
      {
        kind: 'das_open',
        title: 'DAS do MEI',
        period: month,
        dueOn: `${month}-20`,
        referenceId: `ob-das-${month}`,
      },
    ],
    monthReport: {
      period: month,
      withInvoiceCents: '100000',
      withoutInvoiceCents: '50000',
      totalCents: '150000',
    },
    annualReport: year
      ? {
          year,
          commerceCents: '780000',
          hadEmployee: false,
        }
      : null,
    reminders: [],
    confirmations: [],
  }
}

function makeDocument(overrides: Partial<DocumentRow> = {}): DocumentRow {
  return {
    id: 'doc-1',
    storage_path: 'comp-synth/2026/12/doc-1.pdf',
    original_name: 'nota.pdf',
    mime: 'application/pdf',
    size_bytes: 12,
    sha256: 'a'.repeat(64),
    document_type: 'purchase_invoice',
    reference_month: '2026-12-01',
    description: 'Nota de compra sintética',
    link_type: 'acquisition',
    link_id: 'acq-1',
    created_at: '2026-12-06T14:00:00Z',
    ...overrides,
  }
}

function createSyntheticDeps(
  docs: readonly DocumentRow[] = [makeDocument()],
  overrides: Partial<AccountantPackageDeps> = {},
): AccountantPackageDeps {
  return {
    financeService: {
      exportEntries: vi.fn(async (_companyId, kind) => {
        if (kind === 'cash') return { ok: true as const, data: makeCashExport() }
        if (kind === 'obligations') return { ok: true as const, data: makeObligationsExport() }
        return { ok: true as const, data: makeReceivablesExport() }
      }),
      queryFiscalRevenue: vi.fn(async (_companyId, year) => ({
        ok: true as const,
        data: makeFiscalRevenue(year ?? 2026),
      })),
      queryMeiObligations: vi.fn(async (_companyId, params) => ({
        ok: true as const,
        data: makeMeiObligations(params?.month ?? '2026-12', params?.year),
      })),
      queryOwnerTransfers: vi.fn(async () => ({
        ok: true as const,
        data: makeOwnerTransfers(),
      })),
    },
    queryIncomeStatement: vi.fn(async (_companyId, fromMonth, toMonth) => {
      const resolved = resolveAccountantPeriod({
        mode: 'range',
        fromMonth: fromMonth.slice(0, 7),
        toMonth: toMonth.slice(0, 7),
      })
      return { ok: true as const, data: makeIncomeStatement(resolved.months) }
    }),
    loadSalesService: async () => ({
      listSales: vi.fn(async () => ({
        ok: true as const,
        data: {
          companyId: 'comp-synth',
          businessDate: '2026-12-18',
          timezone: 'America/Sao_Paulo',
          totals: {} as never,
          filteredTotalCount: 1,
          limit: 100,
          offset: 0,
          hasMore: false,
          items: [makeSale()],
        },
      })),
    }),
    loadAcquisitionsService: async () => ({
      listAcquisitions: vi.fn(async () => ({
        ok: true as const,
        data: [makeAcquisition('2026-12-02', 'acq-1'), makeAcquisition('2025-05-01', 'acq-old')],
      })),
    }),
    loadInventoryService: async () => ({
      exportInventory: vi.fn(async () => ({
        ok: true as const,
        data: makeInventoryExport(),
      })),
    }),
    documentsService: {
      query: vi.fn(async (_companyId, filters, offset) => {
        if (offset > 0) return { rows: [], has_more: false }
        const matched = docs.filter((row) => {
          const y = Number(row.reference_month.slice(0, 4))
          const m = Number(row.reference_month.slice(5, 7))
          if (filters.year && y !== filters.year) return false
          if (filters.month && m !== filters.month) return false
          return true
        })
        return { rows: matched, has_more: false }
      }),
      signedUrl: vi.fn(async (row) => `https://storage.example.test/${row.storage_path}`),
    },
    fetchImpl: vi.fn(async (input) => {
      const body = new TextEncoder().encode(`conteudo:${String(input)}`)
      return new Response(body, { status: 200 })
    }),
    ...overrides,
  }
}

describe('EXP-01 · formatação CSV em pt-BR', () => {
  it('gera UTF-8 com BOM, separador ponto e vírgula, vírgula decimal, datas dd/mm/aaaa e neutraliza fórmulas', () => {
    const csv = buildPtBrCsv(
      ['Período', 'Identificador', 'Data', 'Valor (R$)', 'Lucro (R$)', 'Descrição'],
      [
        [
          ['12/2026', 'free_text'],
          ['op-1', 'numeric_or_code'],
          [formatCsvDatePtBr('2026-12-18'), 'numeric_or_code'],
          [formatCentsAsCsvReais(123456), 'numeric_or_code'],
          [formatCentsAsCsvReais(-4500n), 'numeric_or_code'],
          ['=SOMA(A1:A2); "obs"', 'free_text'],
        ],
      ],
    )

    expect(csv.charCodeAt(0)).toBe(0xfeff)
    const [header, line] = csv.slice(1).split('\r\n')
    expect(header).toBe('Período;Identificador;Data;Valor (R$);Lucro (R$);Descrição')
    expect(line).toBe(`12/2026;op-1;18/12/2026;1234,56;-45,00;"'=SOMA(A1:A2); ""obs"""`)
    expect(formatBasisPointsAsCsvPercent(7525n)).toBe('75,25')
    expect(formatCsvDatePtBr('2026-12')).toBe('12/2026')
    expect(formatCsvDatePtBr('2026-12-06T14:00:00Z')).toBe('06/12/2026')
  })
})

describe('EXP-01 · nomes de documentos repetidos e sanitização', () => {
  it('acrescenta sufixo numérico em nomes repetidos preservando extensão e sem colidir por maiúsculas', () => {
    const used = new Set<string>()
    const first = allocateDocumentZipPath(makeDocument({ original_name: 'nota.pdf' }), used)
    const second = allocateDocumentZipPath(makeDocument({ original_name: 'NOTA.PDF' }), used)
    const third = allocateDocumentZipPath(makeDocument({ original_name: 'nota.pdf' }), used)
    const noExt1 = allocateDocumentZipPath(makeDocument({ original_name: 'recibo' }), used)
    const noExt2 = allocateDocumentZipPath(makeDocument({ original_name: 'recibo' }), used)

    expect(first).toEqual({ path: 'documentos/nota-de-compra/2026-12/nota.pdf', renamed: false })
    expect(second).toEqual({ path: 'documentos/nota-de-compra/2026-12/NOTA-2.PDF', renamed: true })
    expect(third).toEqual({ path: 'documentos/nota-de-compra/2026-12/nota-3.pdf', renamed: true })
    expect(noExt1).toEqual({ path: 'documentos/nota-de-compra/2026-12/recibo', renamed: false })
    expect(noExt2).toEqual({ path: 'documentos/nota-de-compra/2026-12/recibo-2', renamed: true })
    expect(sanitizeDocumentFilename('../../segredo/..\\nota:1?.pdf')).toBe('nota_1_.pdf')
  })
})

describe('EXP-01 · montagem do ZIP para mês e ano', () => {
  it('gera o ZIP mensal completo com todos os CSVs, LEIA-ME e documentos', async () => {
    const docs = [
      makeDocument({ id: 'doc-1', original_name: 'fatura.pdf' }),
      makeDocument({ id: 'doc-2', original_name: 'fatura.pdf', created_at: '2026-12-07T14:00:00Z' }),
    ]
    const result = await buildAccountantPackage({
      companyId: 'comp-synth',
      companyName: 'Hardware Sintético MEI',
      period: { mode: 'month', month: '2026-12' },
      includeDocuments: true,
      generatedAt: '2026-12-18',
      deps: createSyntheticDeps(docs),
    })

    expect(result.status).toBe('done')
    if (result.status !== 'done') return

    expect(result.filename).toBe('pacote-contador-2026-12.zip')
    expect(result.errors).toEqual([])

    const unzipped = unzipSync(result.bytes)
    const entries = Object.keys(unzipped).sort()
    expect(entries).toEqual([
      'LEIA-ME.txt',
      'documentos/indice.csv',
      'documentos/nota-de-compra/2026-12/fatura-2.pdf',
      'documentos/nota-de-compra/2026-12/fatura.pdf',
      'estoque/estoque-no-fim-do-periodo.csv',
      'impostos/das-e-obrigacoes.csv',
      'movimentos/caixa.csv',
      'movimentos/compras.csv',
      'movimentos/contas-a-pagar.csv',
      'movimentos/contas-a-receber.csv',
      'movimentos/retiradas-e-aportes.csv',
      'movimentos/vendas.csv',
      'resumo/faturamento-mei.csv',
      'resumo/resultado-do-mes.csv',
    ])

    const readme = strFromU8(unzipped['LEIA-ME.txt']!)
    expect(readme).toContain('Empresa: Hardware Sintético MEI')
    expect(readme).toContain('Período: 12/2026 (01/12/2026 a 31/12/2026)')
    expect(readme).toContain('Data de geração: 18/12/2026')
    expect(readme).toContain('ainda não existe posição histórica de estoque')
    expect(readme).toContain('Venda sem custo alocado (1)')
    expect(readme).toContain('sufixo numérico')

    // Confere BOM UTF-8 real nos bytes do ZIP, formato pt-BR e período + identificador
    const cashBytes = unzipped['movimentos/caixa.csv']!
    expect(Array.from(cashBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    const cashCsv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(cashBytes)
    expect(cashCsv.charCodeAt(0)).toBe(0xfeff)
    expect(cashCsv).toContain('Período;Identificador;Data efetiva;Direção;Origem;Meio de pagamento;Valor (R$);Descrição;Categoria')
    expect(cashCsv).toContain('12/2026;cash-001;10/12/2026;Saída;Despesa geral da empresa;Pix;75,90;DAS MEI 12/2026;Imposto (DAS do MEI)')

    // Contas a receber correlaciona o ID da venda carregada
    const recCsv = strFromU8(unzipped['movimentos/contas-a-receber.csv']!)
    expect(recCsv).toContain('12/2026;sale-001;05/12/2026;Cliente Teste;Placa Sintética X1;1500,00;1000,00;500,00;20/12/2026;Parcialmente recebida')

    const salesCsv = strFromU8(unzipped['movimentos/vendas.csv']!)
    const [salesHeader, saleRow] = salesCsv.split('\r\n')
    expect(saleRow!.split(';')[salesHeader!.split(';').indexOf('Nota fiscal emitida')]).toBe('Sim')

    const payableCsv = strFromU8(unzipped['movimentos/contas-a-pagar.csv']!)
    expect(payableCsv).toContain('12/2026;ob-001;')
    expect(payableCsv).toContain(';22/01/2027;')

    // Compras filtra fora compras de outro ano e resolve fornecedor
    const acqCsv = strFromU8(unzipped['movimentos/compras.csv']!)
    expect(acqCsv).toContain('12/2026;acq-1;02/12/2026;Lote;Lote Sintético acq-1;Aberta;Fornecedor Alpha')
    expect(acqCsv).toContain(';Compra sintética')
    expect(acqCsv).not.toContain('acq-old')

    // Estoque traz data dd/mm/aaaa e identificador da unidade
    const invCsv = strFromU8(unzipped['estoque/estoque-no-fim-do-periodo.csv']!)
    expect(invCsv).toContain('12/2026;item-001;GPU-0002;Placa de vídeo;GPU Sintética Z2')
    expect(invCsv).toContain('28/11/2026')

    // Índice de documentos registra o vínculo e o ajuste de nome repetido
    const idxCsv = strFromU8(unzipped['documentos/indice.csv']!)
    expect(idxCsv).toContain('documentos/nota-de-compra/2026-12/fatura.pdf')
    expect(idxCsv).toContain('documentos/nota-de-compra/2026-12/fatura-2.pdf')
    expect(idxCsv).toContain('Compra;acq-1')
  })

  it('gera o ZIP anual com 12 meses na DRE e no faturamento MEI, sem documentos quando desmarcado', async () => {
    const result = await buildAccountantPackage({
      companyId: 'comp-synth',
      companyName: 'Hardware Sintético MEI',
      period: { mode: 'year', year: 2026 },
      includeDocuments: false,
      generatedAt: '2026-12-18',
      deps: createSyntheticDeps(),
    })

    expect(result.status).toBe('done')
    if (result.status !== 'done') return

    expect(result.filename).toBe('pacote-contador-2026.zip')
    const unzipped = unzipSync(result.bytes)
    const entries = Object.keys(unzipped).sort()
    expect(entries).toEqual([
      'LEIA-ME.txt',
      'estoque/estoque-no-fim-do-periodo.csv',
      'impostos/das-e-obrigacoes.csv',
      'movimentos/caixa.csv',
      'movimentos/compras.csv',
      'movimentos/contas-a-pagar.csv',
      'movimentos/contas-a-receber.csv',
      'movimentos/retiradas-e-aportes.csv',
      'movimentos/vendas.csv',
      'resumo/faturamento-mei.csv',
      'resumo/resultado-do-mes.csv',
    ])

    const dreLines = strFromU8(unzipped['resumo/resultado-do-mes.csv']!).split('\r\n')
    expect(dreLines).toHaveLength(13) // cabeçalho + 12 meses
    expect(dreLines[1]).toContain('01/2026;dre-2026-01;')
    expect(dreLines[12]).toContain('12/2026;dre-2026-12;')

    const meiLines = strFromU8(unzipped['resumo/faturamento-mei.csv']!).split('\r\n')
    expect(meiLines).toHaveLength(13)
    // Acumulado no mês 12 = soma 100,00 + 200,00 + ... + 1200,00 = 7800,00
    expect(meiLines[12]).toContain('12/2026;faturamento-mei-2026-12;MEI;1200,00;7800,00;81000,00;97200,00;73200,00;9,62')

    const readme = strFromU8(unzipped['LEIA-ME.txt']!)
    expect(readme).toContain('Período: 2026 (01/01/2026 a 31/12/2026)')
    expect(readme).toContain('documentos/indice.csv — não incluído: opção de documentos anexados desmarcada')
  })
})

describe('EXP-01 · falha parcial e cancelamento', () => {
  it('mantém as demais partes quando uma seção e um documento falham e registra no LEIA-ME como "não incluído: motivo"', async () => {
    const docs = [
      makeDocument({ id: 'doc-ok', storage_path: 'comp-synth/2026/12/doc-ok.pdf', original_name: 'valido.pdf' }),
      makeDocument({ id: 'doc-fail', storage_path: 'comp-synth/2026/12/doc-fail.pdf', original_name: 'quebrado.pdf' }),
    ]
    const deps = createSyntheticDeps(docs, {
      queryIncomeStatement: vi.fn(async () => ({
        ok: false as const,
        code: 'network' as const,
        message: 'Falha de rede na DRE',
      })),
      fetchImpl: vi.fn(async (input) => {
        if (String(input).includes('doc-fail')) {
          return new Response(null, { status: 404 })
        }
        return new Response(new TextEncoder().encode('ok'), { status: 200 })
      }),
    })

    const result = await buildAccountantPackage({
      companyId: 'comp-synth',
      companyName: 'Hardware Sintético MEI',
      period: { mode: 'month', month: '2026-12' },
      includeDocuments: true,
      generatedAt: '2026-12-18',
      deps,
    })

    expect(result.status).toBe('done')
    if (result.status !== 'done') return

    expect(result.errors).toEqual([
      { stepId: 'income_statement', label: 'Resultado do mês (DRE)', reason: 'Falha de rede na DRE' },
      { stepId: 'documents', label: 'Documento (quebrado.pdf)', reason: 'falha ao baixar arquivo (código 404)' },
    ])

    const unzipped = unzipSync(result.bytes)
    expect(unzipped['resumo/resultado-do-mes.csv']).toBeUndefined()
    expect(unzipped['movimentos/caixa.csv']).toBeDefined()
    expect(unzipped['documentos/nota-de-compra/2026-12/valido.pdf']).toBeDefined()
    expect(unzipped['documentos/nota-de-compra/2026-12/quebrado.pdf']).toBeUndefined()

    const readme = strFromU8(unzipped['LEIA-ME.txt']!)
    expect(readme).toContain('resumo/resultado-do-mes.csv — não incluído: Falha de rede na DRE')
    expect(readme).toContain('quebrado.pdf — não incluído: falha ao baixar arquivo (código 404)')

    const idxCsv = strFromU8(unzipped['documentos/indice.csv']!)
    expect(idxCsv).toContain('quebrado.pdf;;Compra;acq-1;')
    expect(idxCsv).toContain('não incluído: falha ao baixar arquivo (código 404)')
  })

  it('interrompe imediatamente ao cancelar durante a execução sem montar o ZIP', async () => {
    const controller = new AbortController()
    const exportEntries = vi.fn(async () => ({ ok: true as const, data: makeCashExport() }))
    const deps = createSyntheticDeps([], {
      queryIncomeStatement: vi.fn(async () => {
        controller.abort()
        return { ok: true as const, data: makeIncomeStatement(['2026-12']) }
      }),
      financeService: {
        ...createSyntheticDeps().financeService,
        exportEntries,
      },
    })

    const result = await buildAccountantPackage({
      companyId: 'comp-synth',
      companyName: 'Hardware Sintético MEI',
      period: { mode: 'month', month: '2026-12' },
      includeDocuments: false,
      generatedAt: '2026-12-18',
      deps,
      signal: controller.signal,
    })

    expect(result.status).toBe('cancelled')
    expect(exportEntries).not.toHaveBeenCalled()
    expect(result.steps.some((step) => step.status === 'cancelled')).toBe(true)
  })

  it('encerra com session_expired quando o servidor informa sessão expirada', async () => {
    const deps = createSyntheticDeps([], {
      queryIncomeStatement: vi.fn(async () => ({
        ok: false as const,
        code: 'session_expired' as const,
        message: 'Sessão expirada',
      })),
    })

    const result = await buildAccountantPackage({
      companyId: 'comp-synth',
      companyName: 'Hardware Sintético MEI',
      period: { mode: 'month', month: '2026-12' },
      includeDocuments: false,
      generatedAt: '2026-12-18',
      deps,
    })

    expect(result.status).toBe('session_expired')
  })

  it('valida intervalos inválidos ou acima de 36 meses', () => {
    expect(() =>
      resolveAccountantPeriod({ mode: 'range', fromMonth: '2026-12', toMonth: '2026-01' }),
    ).toThrow(/não pode ser posterior/)
    expect(() =>
      resolveAccountantPeriod({ mode: 'range', fromMonth: '2022-01', toMonth: '2026-12' }),
    ).toThrow(/até 36 meses/)
  })
})
