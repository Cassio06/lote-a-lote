import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import type { FinanceQuery } from '../../domain/finance'
import type {
  FinanceExport,
  FinanceExportKind,
  FinanceResult,
  FinanceService,
  FinancialOverview,
} from '../../finance/types'
import { FinanceSection } from './FinanceSection'

const downloadFile = vi.hoisted(() => vi.fn())
vi.mock('../../app/downloadFile', () => ({ downloadFile }))

const cents = (value: number) => parseMoneyCents(value, { allowNegative: true })

// Dados sintéticos, usados somente nos testes.
const OVERVIEW: FinancialOverview = {
  companyId: 'comp-1',
  businessDate: '2026-12-12',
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

function cashExport(overrides: Partial<Extract<FinanceExport, { kind: 'cash' }>> = {}): FinanceExport {
  return {
    kind: 'cash',
    status: 'ok',
    companyId: 'comp-1',
    businessDate: '2026-12-12',
    timezone: 'America/Sao_Paulo',
    total: 1,
    maxRows: 5000,
    items: [
      {
        id: 'c1',
        effectiveDate: '2026-12-10',
        entryDirection: 'outflow',
        entryOrigin: 'general_expense',
        amountCents: cents(1500),
        description: 'Aluguel',
        paymentMethod: 'pix',
      },
    ],
    ...overrides,
  }
}

function obligationsExport(
  overrides: Partial<Extract<FinanceExport, { kind: 'obligations' }>> = {},
): FinanceExport {
  return {
    kind: 'obligations',
    status: 'ok',
    companyId: 'comp-1',
    businessDate: '2026-12-12',
    timezone: 'America/Sao_Paulo',
    total: 1,
    maxRows: 5000,
    items: [
      {
        id: 'o1',
        obligationOrigin: 'general_expense',
        status: 'open',
        isOverdue: false,
        description: 'Energia',
        originalAmountCents: cents(20000),
        remainingAmountCents: cents(20000),
        dueDate: '2026-12-20',
        counterpartyName: null,
      },
    ],
    ...overrides,
  }
}

const APPLIED: FinanceQuery = {
  dateFrom: '2026-12-01',
  dateTo: '2026-12-10',
  origin: 'general_expense',
  obligationStatus: 'open',
}

function setup(
  exportImpl?: (kind: FinanceExportKind) => Promise<FinanceResult<FinanceExport>>,
  withExport = true,
) {
  const exportEntries = vi.fn<NonNullable<FinanceService['exportEntries']>>(
    async (_company, kind) =>
      exportImpl ? exportImpl(kind) : { ok: true, data: kind === 'cash' ? cashExport() : obligationsExport() },
  )
  const queryOverview = vi.fn<FinanceService['queryOverview']>(async () => ({ ok: true, data: OVERVIEW }))
  const service = {
    queryOverview,
    getObligationDetail: vi.fn(),
    createObligation: vi.fn(),
    recordSettlement: vi.fn(),
    checkCommandResult: vi.fn(),
    abandonCommand: vi.fn(),
    ...(withExport ? { exportEntries } : {}),
  } as unknown as FinanceService
  const onSessionExpired = vi.fn()
  render(
    <FinanceSection
      userId="user-1"
      companyId="comp-1"
      service={service}
      initialQuery={APPLIED}
      onSessionExpired={onSessionExpired}
    />,
  )
  return { exportEntries, queryOverview, onSessionExpired }
}

const CASH_BUTTON = 'Exportar caixa efetivo (CSV)'
const OB_BUTTON = 'Exportar contas a pagar (CSV)'

describe('FinanceOverviewView · exportações em CSV (MVP-02)', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    downloadFile.mockReset()
  })

  it('exporta o caixa efetivo com o recorte APLICADO (não o rascunho) e baixa o arquivo', async () => {
    const { exportEntries } = setup()
    // Altera o rascunho sem aplicar: não deve influenciar a exportação.
    await userEvent.type(await screen.findByLabelText('Caixa de'), '2026-11-01')
    await userEvent.click(await screen.findByRole('button', { name: CASH_BUTTON }))
    await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(1))
    expect(exportEntries).toHaveBeenCalledTimes(1)
    expect(exportEntries).toHaveBeenCalledWith('comp-1', 'cash', APPLIED)
    const file = downloadFile.mock.calls[0]![0] as { filename: string; content: string; kind: string }
    expect(file.filename).toBe('caixa-efetivo-2026-12-12.csv')
    expect(file.kind).toBe('cash')
    expect(file.content.charCodeAt(0)).toBe(0xfeff)
    expect(file.content.slice(1).startsWith('Data efetiva;Direção;')).toBe(true)
    expect(file.content).not.toContain('Energia')
    expect(await screen.findByTestId('finance-export-message-cash')).toHaveTextContent(
      '1 movimento exportado em caixa-efetivo-2026-12-12.csv.',
    )
    expect(screen.queryByTestId('finance-export-message-obligations')).toBeNull()
  })

  it('exporta as contas a pagar com o mesmo recorte aplicado e nunca mistura o caixa', async () => {
    const { exportEntries } = setup()
    await userEvent.click(await screen.findByRole('button', { name: OB_BUTTON }))
    await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(1))
    expect(exportEntries).toHaveBeenCalledWith('comp-1', 'obligations', APPLIED)
    const file = downloadFile.mock.calls[0]![0] as { filename: string; content: string }
    expect(file.filename).toBe('contas-a-pagar-2026-12-12.csv')
    expect(file.content.slice(1).startsWith('Origem;Situação;Vencida;')).toBe(true)
    expect(file.content).not.toContain('Aluguel')
    expect(file.content).not.toContain('Data efetiva')
  })

  it('cada botão fica no seu painel (caixa em Movimentos, obrigações em Obrigações)', async () => {
    setup()
    const movimentos = (await screen.findByRole('heading', { name: 'Movimentos de caixa' })).closest('section')!
    const obrigacoes = screen.getByRole('heading', { name: 'Obrigações' }).closest('section')!
    expect(within(movimentos).getByRole('button', { name: CASH_BUTTON })).toBeInTheDocument()
    expect(within(movimentos).queryByRole('button', { name: OB_BUTTON })).toBeNull()
    expect(within(obrigacoes).getByRole('button', { name: OB_BUTTON })).toBeInTheDocument()
    expect(within(obrigacoes).queryByRole('button', { name: CASH_BUTTON })).toBeNull()
  })

  it('mostra carregamento com aria-busy e desabilita os dois botões durante a exportação', async () => {
    let release: (v: FinanceResult<FinanceExport>) => void = () => undefined
    setup(() => new Promise((resolve) => (release = resolve)))
    await userEvent.click(await screen.findByRole('button', { name: CASH_BUTTON }))
    const busy = await screen.findByRole('button', { name: 'Exportando...' })
    expect(busy).toBeDisabled()
    expect(busy).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('button', { name: OB_BUTTON })).toBeDisabled()
    release({ ok: true, data: cashExport() })
    await waitFor(() => expect(downloadFile).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('button', { name: OB_BUTTON })).toBeEnabled())
  })

  it('não baixa nada e orienta a refinar quando o recorte passa do teto', async () => {
    setup(async (kind) => ({
      ok: true,
      data:
        kind === 'cash'
          ? cashExport({ status: 'too_large', total: 5001, items: [] })
          : obligationsExport({ status: 'too_large', total: 5001, items: [] }),
    }))
    await userEvent.click(await screen.findByRole('button', { name: CASH_BUTTON }))
    expect(await screen.findByTestId('finance-export-message-cash')).toHaveTextContent(
      'O recorte tem 5001 movimentos; refine os filtros para exportar até 5000.',
    )
    await userEvent.click(screen.getByRole('button', { name: OB_BUTTON }))
    expect(await screen.findByTestId('finance-export-message-obligations')).toHaveTextContent(
      'O recorte tem 5001 contas a pagar; refine os filtros para exportar até 5000.',
    )
    expect(downloadFile).not.toHaveBeenCalled()
  })

  it('não baixa quando a contagem diverge ou quando a resposta é de outra base', async () => {
    setup(async (kind) => ({
      ok: true,
      data: kind === 'cash' ? cashExport({ total: 2 }) : cashExport(),
    }))
    await userEvent.click(await screen.findByRole('button', { name: CASH_BUTTON }))
    expect(await screen.findByTestId('finance-export-message-cash')).toHaveTextContent('incompleta')
    await userEvent.click(screen.getByRole('button', { name: OB_BUTTON }))
    expect(await screen.findByTestId('finance-export-message-obligations')).toHaveTextContent('incompleta')
    expect(downloadFile).not.toHaveBeenCalled()
  })

  it('em erro do servidor mostra texto discreto sem a mensagem bruta', async () => {
    setup(async () => ({ ok: false, code: 'unknown', message: 'SQLSTATE 42P01 relation secreta' }))
    await userEvent.click(await screen.findByRole('button', { name: CASH_BUTTON }))
    const msg = await screen.findByTestId('finance-export-message-cash')
    expect(msg).toHaveTextContent('Não foi possível exportar agora.')
    expect(msg).not.toHaveTextContent('SQLSTATE')
    expect(downloadFile).not.toHaveBeenCalled()
  })

  it('sessão expirada na exportação aciona o fluxo de sessão expirada e não baixa', async () => {
    const { onSessionExpired } = setup(async () => ({
      ok: false,
      code: 'session_expired',
      message: 'sessão',
    }))
    await userEvent.click(await screen.findByRole('button', { name: CASH_BUTTON }))
    await waitFor(() => expect(onSessionExpired).toHaveBeenCalled())
    expect(downloadFile).not.toHaveBeenCalled()
  })

  it('sem exportEntries no serviço os botões não aparecem', async () => {
    setup(undefined, false)
    await screen.findByRole('heading', { name: 'Movimentos de caixa' })
    expect(screen.queryByRole('button', { name: CASH_BUTTON })).toBeNull()
    expect(screen.queryByRole('button', { name: OB_BUTTON })).toBeNull()
  })
})
