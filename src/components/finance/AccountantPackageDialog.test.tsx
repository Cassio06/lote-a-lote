import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { strFromU8, unzipSync } from 'fflate'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import type { AccountantPackageDeps } from '../../finance/accountantPackage'
import { emptyMonth, type IncomeStatementReader } from '../../finance/incomeStatement'
import type { FinanceService, FinancialOverview } from '../../finance/types'
import { ToastProvider } from '../ui/Toast'
import { FinanceSection } from './FinanceSection'

const downloadFile = vi.hoisted(() => vi.fn())
const downloadBinaryFile = vi.hoisted(() => vi.fn())
vi.mock('../../app/downloadFile', () => ({ downloadFile, downloadBinaryFile }))

const cents = (value: number) => parseMoneyCents(value, { allowNegative: true })

// Dados 100% sintéticos para testes da tela do Pacote do contador.
const OVERVIEW: FinancialOverview = {
  companyId: 'comp-ui',
  businessDate: '2026-12-18',
  timezone: 'America/Sao_Paulo',
  hasOpeningBalance: false,
  acquisitionCoverage: null,
  cashCompany: {
    entryCount: 0,
    totalInflowsCents: 0n,
    totalOutflowsCents: 0n,
    netRegisteredMovementsCents: 0n,
  },
  cashFiltered: {
    entryCount: 0,
    totalInflowsCents: 0n,
    totalOutflowsCents: 0n,
    netRegisteredMovementsCents: 0n,
    byOrigin: {
      acquisition_supplier: 0n,
      acquisition_freight: 0n,
      direct_item_cost: 0n,
      general_expense: 0n,
    },
  },
  obligationsSummary: {
    totalCount: 0,
    openCount: 0,
    partiallyPaidCount: 0,
    paidCount: 0,
    totalExpectedRemainingCents: 0n,
    overdueCount: 0,
    overdueRemainingCents: 0n,
    noDueDateOpenCount: 0,
  },
  obligationsFilteredTotal: 0,
  obligations: [],
  cashEntries: [],
  unlinkedDirectCosts: [],
}

function createFinanceService(overrides: Partial<FinanceService> = {}): FinanceService {
  return {
    queryOverview: vi.fn(async () => ({ ok: true as const, data: OVERVIEW })),
    exportEntries: vi.fn(async (_companyId, kind) => ({
      ok: true as const,
      data:
        kind === 'cash'
          ? {
              kind: 'cash' as const,
              status: 'ok' as const,
              companyId: 'comp-ui',
              businessDate: '2026-12-18',
              timezone: 'America/Sao_Paulo',
              total: 1,
              maxRows: 5000,
              items: [
                {
                  id: 'c-1',
                  effectiveDate: '2026-12-10',
                  entryDirection: 'inflow' as const,
                  entryOrigin: 'sale_receipt' as const,
                  amountCents: cents(50000),
                  description: 'Recebimento sintético',
                  paymentMethod: 'pix' as const,
                },
              ],
            }
          : kind === 'obligations'
            ? {
                kind: 'obligations' as const,
                status: 'ok' as const,
                companyId: 'comp-ui',
                businessDate: '2026-12-18',
                timezone: 'America/Sao_Paulo',
                total: 0,
                maxRows: 5000,
                items: [],
              }
            : {
                kind: 'receivables' as const,
                status: 'ok' as const,
                companyId: 'comp-ui',
                businessDate: '2026-12-18',
                timezone: 'America/Sao_Paulo',
                total: 0,
                maxRows: 5000,
                items: [],
              },
    })),
    queryFiscalRevenue: vi.fn(async (_companyId, year) => ({
      ok: true as const,
      data: {
        companyId: 'comp-ui',
        year: year ?? 2026,
        businessDate: '2026-12-18',
        regime: 'mei' as const,
        startsOn: '2026-01-01',
        configuredLimitCents: '8100000',
        toleranceBasisPoints: 2000,
        revenueCents: '50000',
        limitCents: '8100000',
        ceilingCents: '9720000',
        remainingCents: '8050000',
        usedBasisPoints: '61',
        warning: 'normal' as const,
        nearCeiling: false,
        forecastMonth: null,
        ceilingForecastMonth: null,
        months: [{ month: '2026-12', revenueCents: '50000' }],
      },
    })),
    queryMeiObligations: vi.fn(async () => ({
      ok: true as const,
      data: {
        companyId: 'comp-ui',
        businessDate: '2026-12-18',
        startsOn: '2026-01-01',
        items: [],
        monthReport: {
          period: '2026-12',
          withInvoiceCents: '50000',
          withoutInvoiceCents: '0',
          totalCents: '50000',
        },
        annualReport: { year: 2026, commerceCents: '50000', hadEmployee: false },
        reminders: [],
        confirmations: [],
      },
    })),
    queryOwnerTransfers: vi.fn(async () => ({
      ok: true as const,
      data: {
        companyId: 'comp-ui',
        startDate: '2026-12-01',
        endDate: '2026-12-31',
        events: [],
        productWithdrawals: [],
        months: {},
      },
    })),
    getObligationDetail: vi.fn(),
    createObligation: vi.fn(),
    recordSettlement: vi.fn(),
    checkCommandResult: vi.fn(),
    abandonCommand: vi.fn(),
    ...overrides,
  } as unknown as FinanceService
}

function createDeps(
  financeService: FinanceService,
  overrides: Partial<AccountantPackageDeps> = {},
): AccountantPackageDeps {
  return {
    financeService,
    queryIncomeStatement: vi.fn(async () => ({
      ok: true as const,
      data: { companyId: 'comp-ui', months: [emptyMonth('2026-12-01')] },
    })),
    loadSalesService: async () => ({
      listSales: vi.fn(async () => ({
        ok: true as const,
        data: {
          companyId: 'comp-ui',
          businessDate: '2026-12-18',
          timezone: 'America/Sao_Paulo',
          totals: {} as never,
          filteredTotalCount: 0,
          limit: 100,
          offset: 0,
          hasMore: false,
          items: [],
        },
      })),
    }),
    loadAcquisitionsService: async () => ({
      listAcquisitions: vi.fn(async () => ({ ok: true as const, data: [] })),
    }),
    loadInventoryService: async () => ({
      exportInventory: vi.fn(async () => ({
        ok: true as const,
        data: {
          status: 'ok' as const,
          companyId: 'comp-ui',
          businessDate: '2026-12-18',
          timezone: 'America/Sao_Paulo',
          sort: 'entry_desc',
          total: 0,
          maxRows: 5000,
          items: [],
        },
      })),
    }),
    documentsService: {
      query: vi.fn(async () => ({ rows: [], has_more: false })),
      signedUrl: vi.fn(async () => 'https://storage.example.test/doc.pdf'),
    },
    fetchImpl: vi.fn(async () => new Response(new TextEncoder().encode('pdf'), { status: 200 })),
    ...overrides,
  }
}

function renderFinance(depsOverrides: Partial<AccountantPackageDeps> = {}, serviceOverrides: Partial<FinanceService> = {}, closedMonth?: string) {
  const service = createFinanceService(serviceOverrides)
  const deps = createDeps(service, depsOverrides)
  const onSessionExpired = vi.fn()
  const onClosingDestinationConsumed = vi.fn()
  const rendered = render(
    <FinanceSection
      userId="user-1"
      companyId="comp-ui"
      companyName="Empresa Sintética MEI"
      service={service}
      accountantPackageDeps={deps}
      closingDestination={closedMonth ? { target: 'accountant_package', month: closedMonth } : undefined}
      onClosingDestinationConsumed={onClosingDestinationConsumed}
      onSessionExpired={onSessionExpired}
    />,
    { wrapper: ToastProvider },
  )
  return { service, deps, onSessionExpired, onClosingDestinationConsumed, ...rendered }
}

describe('AccountantPackageDialog · tela do Pacote do contador (EXP-01)', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    downloadFile.mockReset()
    downloadBinaryFile.mockReset()
  })

  it('abre com o mês fechado e volta ao mês atual ao abrir pelo Financeiro', async () => {
    const user = userEvent.setup()
    const { onClosingDestinationConsumed } = renderFinance({}, {}, '2026-09')

    const dialog = await screen.findByRole('dialog', { name: 'Pacote do contador' })
    expect(within(dialog).getByLabelText('Mês de referência')).toHaveValue('2026-09')
    await user.click(within(dialog).getByRole('button', { name: 'Fechar diálogo do pacote do contador' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // Sem consumir o destino, voltar de um lançamento reabriria o diálogo sozinho.
    expect(onClosingDestinationConsumed).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Pacote do contador' }))
    expect(within(screen.getByRole('dialog')).getByLabelText('Mês de referência')).toHaveValue('2026-12')
  })

  it('abre o diálogo pelo botão no Financeiro, permite escolher período e baixa o ZIP', async () => {
    const user = userEvent.setup()
    renderFinance()

    const trigger = await screen.findByRole('button', { name: 'Pacote do contador' })
    await user.click(trigger)

    const dialog = screen.getByRole('dialog', { name: 'Pacote do contador' })
    expect(dialog).toBeInTheDocument()

    // Alterna para intervalo de meses e valida período inválido
    await user.click(within(dialog).getByLabelText('Intervalo de meses'))
    fireEvent.change(within(dialog).getByLabelText('Mês inicial'), { target: { value: '2026-12' } })
    fireEvent.change(within(dialog).getByLabelText('Mês final'), { target: { value: '2026-06' } })
    await user.click(within(dialog).getByRole('button', { name: 'Gerar pacote ZIP' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('não pode ser posterior')

    // Volta para Mês e gera o pacote
    await user.click(within(dialog).getByLabelText('Mês'))
    await user.click(within(dialog).getByRole('button', { name: 'Gerar pacote ZIP' }))

    await waitFor(() => expect(downloadBinaryFile).toHaveBeenCalledTimes(1))
    const downloaded = downloadBinaryFile.mock.calls[0]![0] as { filename: string; mimeType: string; content: Uint8Array }
    expect(downloaded.filename).toBe('pacote-contador-2026-12.zip')
    expect(downloaded.mimeType).toBe('application/zip')

    const files = unzipSync(downloaded.content)
    expect(strFromU8(files['LEIA-ME.txt']!)).toContain('Empresa: Empresa Sintética MEI')
    expect(within(dialog).getByRole('status')).toHaveTextContent('Pacote pronto: pacote-contador-2026-12.zip')
  })

  it('exibe progresso por etapa e permite cancelar sem baixar arquivo', async () => {
    const user = userEvent.setup()
    let releaseDre!: () => void
    renderFinance({
      queryIncomeStatement: vi.fn<IncomeStatementReader>(
        () =>
          new Promise((resolve) => {
            releaseDre = () =>
              resolve({ ok: true as const, data: { companyId: 'comp-ui', months: [emptyMonth('2026-12-01')] } })
          }),
      ),
    })

    await user.click(await screen.findByRole('button', { name: 'Pacote do contador' }))
    const dialog = screen.getByRole('dialog', { name: 'Pacote do contador' })
    await user.click(within(dialog).getByRole('button', { name: 'Gerar pacote ZIP' }))

    expect(await within(dialog).findByRole('progressbar', { name: 'Progresso da geração do pacote' })).toBeInTheDocument()
    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancelar geração' })
    await user.click(cancelBtn)

    await act(async () => {
      releaseDre()
    })

    await waitFor(() =>
      expect(within(dialog).getByRole('status')).toHaveTextContent('Geração cancelada. Nenhum arquivo foi baixado.'),
    )
    expect(downloadBinaryFile).not.toHaveBeenCalled()
  })

  it('informa o erro de cada parte que falhou sem perder as demais e inclui o motivo no LEIA-ME', async () => {
    const user = userEvent.setup()
    renderFinance({
      loadInventoryService: async () => ({
        exportInventory: vi.fn(async () => ({
          ok: false as const,
          code: 'network' as const,
          message: 'Falha ao consultar estoque',
        })),
      }),
    })

    await user.click(await screen.findByRole('button', { name: 'Pacote do contador' }))
    const dialog = screen.getByRole('dialog', { name: 'Pacote do contador' })
    // Desmarca documentos para testar também o estado pulado
    await user.click(within(dialog).getByLabelText(/Incluir documentos anexados/))
    await user.click(within(dialog).getByRole('button', { name: 'Gerar pacote ZIP' }))

    await waitFor(() => expect(downloadBinaryFile).toHaveBeenCalledTimes(1))
    expect(within(dialog).getByRole('status')).toHaveTextContent('Pacote gerado com avisos')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Estoque atual: Falha ao consultar estoque')

    const downloaded = downloadBinaryFile.mock.calls[0]![0] as { content: Uint8Array }
    const unzipped = unzipSync(downloaded.content)
    expect(unzipped['movimentos/caixa.csv']).toBeDefined()
    expect(unzipped['estoque/estoque-no-fim-do-periodo.csv']).toBeUndefined()
    expect(strFromU8(unzipped['LEIA-ME.txt']!)).toContain(
      'estoque/estoque-no-fim-do-periodo.csv — não incluído: Falha ao consultar estoque',
    )
  })
})
