import '../adjustments/dialogTestSetup'
import { ToastProvider } from '../ui/Toast'
import { act, render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { DEFAULT_FINANCE_QUERY, type FinanceQuery } from '../../domain/finance'
import {
  loadPendingFinanceCommandMarker,
  savePendingFinanceCommandMarker,
} from '../../finance/pendingFinanceCommandStorage'
import type {
  CashEntrySummary,
  FinanceResult,
  FinanceService,
  FinancialObligationDetail,
  FinancialObligationSummary,
  FinancialOverview,
  RecordSettlementInput,
  RecordSettlementResult,
} from '../../finance/types'
import { FinanceSection } from './FinanceSection'


function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

// Dados sintéticos, usados somente nos testes.
const cents = (value: number) => parseMoneyCents(value, { allowNegative: true })
const money = (value: string) => new RegExp(value.replace('R$ ', 'R\\$\\s'))

function obligation(patch: Partial<FinancialObligationSummary> = {}): FinancialObligationSummary {
  return {
    id: 'ob-1',
    companyId: 'comp-1',
    direction: 'payable',
    obligationOrigin: 'acquisition_supplier',
    originAcquisitionId: 'acq-1',
    originItemId: null,
    originCostEntryId: null,
    counterpartyName: 'Fornecedor Sintético',
    description: 'Compra · Lote teste',
    competenceDate: '2026-12-01',
    dueDate: '2026-12-05',
    currencyCode: 'BRL',
    originalAmountCents: cents(100000),
    paidAmountCents: cents(40000),
    remainingAmountCents: cents(60000),
    status: 'partially_paid',
    notes: null,
    recordedAt: '2026-12-01T12:00:00Z',
    updatedAt: '2026-12-02T12:00:00Z',
    version: 2,
    acquisitionTitle: 'Lote teste',
    acquisitionCompetenceDate: '2026-12-01',
    itemSku: null,
    itemTitle: null,
    settlementCount: 1,
    isOverdue: true,
    ...patch,
  }
}

const OTHER = obligation({
  id: 'ob-2',
  description: 'Frete · Lote teste',
  obligationOrigin: 'acquisition_freight',
  dueDate: null,
  isOverdue: false,
})

const CASH_ENTRY: CashEntrySummary = {
  id: 'cash-1',
  companyId: 'comp-1',
  entryDirection: 'outflow',
  entryOrigin: 'acquisition_supplier',
  settlementId: 'set-1',
  obligationId: 'ob-1',
  originAcquisitionId: 'acq-1',
  originItemId: null,
  originCostEntryId: null,
  effectiveDate: '2026-12-02',
  currencyCode: 'BRL',
  amountCents: cents(40000),
  description: 'Compra · Lote teste',
  paymentMethod: 'pix',
  reconciliationStatus: 'unreconciled',
  actorUserId: 'user-1',
  actorSource: 'user',
  recordedAt: '2026-12-02T12:00:00Z',
  counterpartyName: 'Fornecedor Sintético',
  obligationCompetenceDate: '2026-12-01',
  obligationDueDate: '2026-12-05',
  acquisitionTitle: 'Lote teste',
  itemSku: null,
  itemTitle: null,
}

function overview(patch: Partial<FinancialOverview> = {}): FinancialOverview {
  const totals = {
    entryCount: 1,
    totalInflowsCents: 0n,
    totalOutflowsCents: 40000n,
    netRegisteredMovementsCents: -40000n,
  }
  return {
    companyId: 'comp-1',
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
    hasOpeningBalance: false,
    acquisitionCoverage: null,
    cashCompany: totals,
    cashFiltered: {
      ...totals,
      byOrigin: {
        acquisition_supplier: 40000n,
        acquisition_freight: 0n,
        direct_item_cost: 0n,
        general_expense: 0n,
      },
    },
    obligationsSummary: {
      totalCount: 2,
      openCount: 0,
      partiallyPaidCount: 2,
      paidCount: 0,
      totalExpectedRemainingCents: 120000n,
      overdueCount: 1,
      overdueRemainingCents: 60000n,
      noDueDateOpenCount: 1,
    },
    obligationsFilteredTotal: 2,
    obligations: [obligation(), OTHER],
    cashEntries: [CASH_ENTRY],
    unlinkedDirectCosts: [],
    ...patch,
  }
}

const EMPTY_OVERVIEW = overview({
  cashCompany: {
    entryCount: 0,
    totalInflowsCents: 0n,
    totalOutflowsCents: 0n,
    netRegisteredMovementsCents: 0n,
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
})

function settlementResult(
  input: Pick<RecordSettlementInput, 'obligationId' | 'amountCents' | 'settlementDate'>,
  replayed = false,
): RecordSettlementResult {
  return {
    replayed,
    executionId: 'exec-1',
    settlementId: 'set-2',
    cashEntryId: 'cash-2',
    obligationId: input.obligationId,
    obligationOrigin: 'acquisition_supplier',
    amountCents: input.amountCents,
    settlementDate: input.settlementDate,
    paymentMethod: 'pix',
    originalAmountCents: cents(100000),
    previousPaidAmountCents: cents(40000),
    paidAmountCents: cents(40000 + input.amountCents),
    // Diferente da subtração local: o valor exibido após gravar é o do servidor.
    remainingAmountCents: cents(34999),
    status: 'partially_paid',
    previousVersion: 2,
    version: 3,
    recordedAt: '2026-12-11T12:00:00Z',
  }
}

const NETWORK = { ok: false as const, code: 'network' as const, message: 'Resposta perdida.' }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function createService() {
  return {
    queryOverview: vi.fn<FinanceService['queryOverview']>(async () => ({
      ok: true,
      data: overview(),
    })),
    getObligationDetail: vi.fn<FinanceService['getObligationDetail']>(async (_company, id) => ({
      ok: true,
      data: {
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        obligation: id === 'ob-2' ? OTHER : obligation(),
        settlements: [],
      } satisfies FinancialObligationDetail,
    })),
    createObligation: vi.fn<FinanceService['createObligation']>(),
    recordSettlement: vi.fn<FinanceService['recordSettlement']>(async (input) => ({
      ok: true,
      data: settlementResult(input),
    })),
    checkCommandResult: vi.fn<FinanceService['checkCommandResult']>(async () => ({
      ok: true,
      data: { status: 'not_found' },
    })),
    abandonCommand: vi.fn<FinanceService['abandonCommand']>(async () => ({
      ok: true,
      data: { outcome: 'abandoned' },
    })),
  }
}

type Service = ReturnType<typeof createService>

function renderSection(
  service: Service,
  props: Partial<React.ComponentProps<typeof FinanceSection>> = {},
) {
  const onSessionExpired = vi.fn()
  const onPendingMarkerChanged = vi.fn()
  const view = render(
    <FinanceSection
      userId="user-1"
      companyId="comp-1"
      service={service}
      onSessionExpired={onSessionExpired}
      onPendingMarkerChanged={onPendingMarkerChanged}
      {...props}
    />,
  )
  return { ...view, onSessionExpired, onPendingMarkerChanged }
}

/** Simula o que resta após recarregar a página: só o marcador opaco. */
function seedMarker(obligationId = 'ob-1', key = 'fin01-pay-antiga') {
  savePendingFinanceCommandMarker('user-1', 'comp-1', {
    commandType: 'record_financial_settlement',
    idempotencyKey: key,
    obligationId,
    startedAt: '2026-12-11T11:00:00Z',
  })
}

const storedKey = () => loadPendingFinanceCommandMarker('user-1', 'comp-1')?.idempotencyKey

const pendingPanel = () => screen.getByRole('region', { name: /Confirmação pendente/ })

async function reviewPayment(user: ReturnType<typeof userEvent.setup>, amount = '250,00') {
  await user.type(await screen.findByLabelText('Valor do pagamento (R$)'), amount)
  await user.click(screen.getByRole('button', { name: 'Revisar pagamento' }))
}

async function confirmPayment(user: ReturnType<typeof userEvent.setup>) {
  await reviewPayment(user)
  await user.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))
}

beforeEach(() => {
  window.sessionStorage.clear()
})

describe('FIN-02 · movimentos do titular', () => {
  function transfers() {
    return {
      ...createService(),
      queryOwnerTransfers: vi.fn<NonNullable<FinanceService['queryOwnerTransfers']>>(async (companyId, startDate, endDate) => ({
        ok: true, data: { companyId, startDate, endDate, months: { '2026-12': { withdrawnCents: '80000', contributedCents: '0' } },
          productWithdrawals: startDate === '2026-12-01' ? [{ id: 'produto', itemId: 'gpu', sku: 'GPU-1',
            title: 'Placa sintética', costCents: '12345', effectiveDate: '2026-12-10',
            reason: 'Uso próprio', reversedDate: null, reversalReason: null }] : [],
          events: startDate === '2026-12-01' ? [{ id: 'retirada', kind: 'withdrawal', amountCents: cents(80000),
            effectiveDate: '2026-12-10', reversalOf: null, reason: null, note: 'Registro sintético', paymentMethod: 'cash' }] : [] },
      })),
      recordOwnerTransfer: vi.fn<NonNullable<FinanceService['recordOwnerTransfer']>>(async () => NETWORK),
    }
  }

  it('valida centavos, usa a data da empresa e recupera o aporte sem reenviar nem persistir conteúdo', async () => {
    const user = userEvent.setup()
    const service = transfers()
    service.checkCommandResult.mockResolvedValue({
      ok: true, data: { status: 'completed', commandType: 'record_owner_transfer' },
    })
    renderSection(service)
    await user.click(await screen.findByRole('button', { name: 'Retirada ou aporte' }))
    const form = within(screen.getByRole('form', { name: 'Retirada ou aporte' }))
    const input = form.getByLabelText('Valor (R$)')
    await user.type(input, '0')
    await user.click(form.getByText('Confirmar movimento'))
    expect(form.getByRole('alert')).toHaveTextContent('maior que zero')
    expect(service.recordOwnerTransfer).not.toHaveBeenCalled()
    await user.clear(input)
    await user.type(input, '500,01')
    await user.selectOptions(form.getByLabelText('Tipo'), 'contribution')
    await user.selectOptions(form.getByLabelText('Forma de pagamento (opcional)'), 'pix')
    await user.type(form.getByLabelText('Observação (opcional)'), 'Teste privado')
    await user.click(form.getByText('Confirmar movimento'))
    const key = storedKey()
    expect(key).toBeTruthy()
    expect(service.recordOwnerTransfer).toHaveBeenCalledWith({ companyId: 'comp-1', idempotencyKey: key,
      kind: 'contribution', amountCents: 50001, effectiveDate: '2026-12-11', paymentMethod: 'pix', note: 'Teste privado' })
    expect(JSON.stringify(window.sessionStorage)).not.toMatch(/Teste privado|50001/)
    await user.click(within(pendingPanel()).getByText('Verificar no servidor'))
    expect(service.checkCommandResult).toHaveBeenCalledWith('comp-1', 'record_owner_transfer', key)
    expect(await screen.findByText('Movimento do titular confirmado.')).toBeInTheDocument()
    expect(service.recordOwnerTransfer).toHaveBeenCalledTimes(1)
    expect(storedKey()).toBeUndefined()
  })

  it('permite reconsultar, troca de mês e exige motivo antes de confirmar estorno', async () => {
    const service = transfers()
    service.queryOwnerTransfers.mockResolvedValueOnce(NETWORK)
    service.recordOwnerTransfer.mockResolvedValue({ ok: false, code: 'validation', message: 'Estorno recusado.' })
    const user = userEvent.setup()
    renderSection(service)
    await user.click(await screen.findByText('Tentar de novo'))
    const panel = within(screen.getByRole('region', { name: 'Retiradas e aportes' }))
    expect(await panel.findByText('Registro sintético')).toBeInTheDocument()
    expect(panel.getByText(/Retirado em produto: R\$\s*123,45 \(custo\)/)).toBeInTheDocument()
    expect(panel.getByText(/R\$\s*800,00/, { selector: 'dd' })).toBeInTheDocument()
    expect(panel.getByText('Placa sintética · GPU-1')).toBeInTheDocument()
    await user.click(panel.getByLabelText('Mês anterior'))
    expect(await panel.findByText('Nenhuma retirada ou aporte em dinheiro neste mês.')).toBeInTheDocument()
    expect(service.queryOwnerTransfers).toHaveBeenCalledWith('comp-1', '2026-11-01', '2026-11-30')
    await user.click(panel.getByLabelText('Próximo mês'))
    await user.click(await panel.findByText('Desfazer'))
    expect(panel.getByText('Confirmar estorno')).toBeDisabled()
    await user.type(panel.getByLabelText('Motivo do estorno'), 'Duplicado')
    await user.click(panel.getByText('Confirmar estorno'))
    expect(service.recordOwnerTransfer).toHaveBeenCalledWith({ companyId: 'comp-1', idempotencyKey: expect.any(String),
      reversalOf: 'retirada', reason: 'Duplicado' })
    expect(await screen.findByText('Estorno recusado.')).toBeInTheDocument()
    expect(storedKey()).toBeUndefined()
  })
})

describe('FIN-01 · visão geral do Financeiro', () => {
  it.each([false, true])('recupera a baixa só por consulta sem persistir valores ou motivo (perdão = %s)', async (forgiveness) => {
    const user = userEvent.setup()
    const service = {
      ...createService(),
      queryOpeningSettlements: vi.fn<NonNullable<FinanceService['queryOpeningSettlements']>>(async () => ({
        ok: true,
        data: {
          companyId: 'comp-1', businessDate: '2026-12-11', positionDate: '2026-12-11', referenceDate: '2026-12-01',
          balances: [{
            balanceId: 'abertura', itemId: 'item-especifico', label: 'Título sintético', counterparty: null,
            nature: 'payable', dueDate: '2026-12', originalCents: cents(80000), settledCents: cents(0),
            remainingCents: cents(80000), history: [],
          }],
        },
      })),
      recordOpeningSettlement: vi.fn<NonNullable<FinanceService['recordOpeningSettlement']>>(async () => NETWORK),
    }
    service.checkCommandResult.mockResolvedValue({
      ok: true, data: { status: 'completed', commandType: 'record_opening_settlement' },
    })
    renderSection(service)
    await user.click(await screen.findByRole('button', { name: forgiveness ? 'Dívida perdoada' : 'Registrar pagamento' }))
    expect(screen.getByText(/12\/2026 .dia desconhecido/)).toBeInTheDocument()
    await user.type(screen.getByLabelText('Valor da baixa (R$)'), '341,28')
    if (forgiveness) {
      expect(screen.getByText(/aumenta o resultado após despesas gerais/)).toBeInTheDocument()
      await user.type(screen.getByLabelText('Motivo da baixa'), 'Acordo sintético')
    }
    await user.click(screen.getByRole('button', { name: forgiveness ? 'Confirmar perdão' : 'Confirmar pagamento' }))
    const key = storedKey()
    expect(key).toBeTruthy()
    expect(service.recordOpeningSettlement).toHaveBeenCalledWith({
      ...(forgiveness ? { kind: 'write_off', reason: 'Acordo sintético' } : { kind: 'settle' }),
      expectedVersion: 0, companyId: 'comp-1', amountCents: 34128, effectiveDate: '2026-12-11',
      balanceId: 'abertura', itemId: 'item-especifico', idempotencyKey: key,
    })
    expect(JSON.stringify(window.sessionStorage)).not.toMatch(/item-especifico|Acordo sintético|34128/)
    await user.click(within(pendingPanel()).getByRole('button', { name: 'Verificar no servidor' }))
    expect(service.checkCommandResult).toHaveBeenCalledWith('comp-1', 'record_opening_settlement', key)
    expect(await screen.findByText('Movimento de abertura confirmado.')).toBeInTheDocument()
    expect(storedKey()).toBeUndefined()
    expect(service.recordOpeningSettlement).toHaveBeenCalledTimes(1)
  })

  it('separa previsto de caixa, usa os totais fornecidos e navega para a origem', async () => {
    const user = userEvent.setup()
    const onOpenAcquisition = vi.fn()
    renderSection(createService(), { onOpenAcquisition })

    expect(screen.getByRole('status')).toHaveTextContent('Carregando o financeiro')
    const expected = (await screen.findByText('A pagar previsto')).closest('.hm-stat-strip') as HTMLElement
    expect(within(expected).getByText(money('R$ 1.200,00'))).toBeInTheDocument()
    expect(within(expected).getByText(money('R$ 600,00'))).toBeInTheDocument()
    expect(within(expected).getByText('1 obrigação vencida')).toBeInTheDocument()
    expect(within(expected).getByText(/1 sem vencimento/)).toBeInTheDocument()

    const cash = screen.getByText('Entradas menos saídas da empresa').closest('.hm-stat') as HTMLElement
    expect(within(cash).getByText(money('-R$ 400,00'))).toBeInTheDocument()
    expect(within(cash).getByText(/esse total não é o saldo do banco/)).toBeInTheDocument()
    expect(screen.getByText('Saídas com os filtros atuais')).toBeInTheDocument()
    expect(screen.getByText(/Data da empresa: 11\/12\/2026/)).toBeInTheDocument()

    await user.click(
      screen.getAllByRole('button', { name: 'Ver compra de origem: Lote teste' })[0]!,
    )
    expect(onOpenAcquisition).toHaveBeenCalledWith('acq-1')
  })

  it('diferencia vazio inicial, recorte sem resultado e período inválido', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.queryOverview.mockResolvedValueOnce({ ok: true, data: EMPTY_OVERVIEW })
    service.queryOverview.mockResolvedValue({
      ok: true,
      data: overview({ obligations: [], obligationsFilteredTotal: 0, cashEntries: [] }),
    })
    renderSection(service)

    expect(await screen.findByText('Nenhuma obrigação registrada ainda.')).toBeInTheDocument()
    expect(screen.getByText('Nenhum movimento de caixa registrado ainda.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Filtros/ }))
    await user.type(screen.getByLabelText('Caixa de'), '2026-12-10')
    await user.type(screen.getByLabelText('Caixa até'), '2026-12-01')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
    expect(screen.getByRole('alert')).toHaveTextContent('data inicial não pode ser posterior')
    expect(screen.getByLabelText('Caixa de')).toHaveFocus()
    expect(service.queryOverview).toHaveBeenCalledTimes(1)

    await user.clear(screen.getByLabelText('Caixa até'))
    await user.selectOptions(screen.getByLabelText('Origem'), 'general_expense')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))

    expect(await screen.findByText('Nenhuma obrigação neste recorte.')).toBeInTheDocument()
    expect(screen.getByText('Nenhum movimento neste recorte.')).toBeInTheDocument()
    expect(service.queryOverview).toHaveBeenLastCalledWith('comp-1', {
      dateFrom: '2026-12-10',
      dateTo: '',
      origin: 'general_expense',
      obligationStatus: 'all',
    })
    expect(screen.getByText(/Caixa de a partir de 10\/12\/2026/)).toBeInTheDocument()
  })

  it('avisa truncamento e mantém a última consulta quando a reconsulta falha', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.queryOverview.mockResolvedValueOnce({ ...NETWORK })
    service.queryOverview.mockResolvedValueOnce({
      ok: true,
      data: overview({
        obligationsFilteredTotal: 230,
        cashFiltered: { ...overview().cashFiltered, entryCount: 410 },
      }),
    })
    service.queryOverview.mockResolvedValueOnce({ ...NETWORK })
    renderSection(service)

    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar')
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))

    expect(await screen.findByText(/Mostrando 2 de 230 obrigações/)).toBeInTheDocument()
    expect(screen.getByText(/Mostrando 1 de 410 movimentos/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Atualizar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('da última consulta')
    expect(screen.getByText(/Mostrando 2 de 230 obrigações/)).toBeInTheDocument()
  })

  it('devolve o foco à obrigação de onde a pessoa saiu', async () => {
    const user = userEvent.setup()
    renderSection(createService())

    await user.click(
      await screen.findByRole('button', { name: 'Ver obrigação: Frete · Lote teste' }),
    )
    expect(await screen.findByRole('heading', { level: 1, name: 'Frete · Lote teste' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Voltar ao financeiro' }))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Ver obrigação: Frete · Lote teste' }),
      ).toHaveFocus(),
    )
  })

  it('limpa os marcadores e encerra a seção quando a sessão expira na leitura', async () => {
    seedMarker()
    const service = createService()
    service.queryOverview.mockResolvedValue({
      ok: false,
      code: 'session_expired',
      message: 'Sessão expirada.',
    })
    const { onSessionExpired } = renderSection(service)

    await waitFor(() => expect(onSessionExpired).toHaveBeenCalled())
    expect(storedKey()).toBeUndefined()
  })
})

describe('FIN-01 · revisão e confirmação de pagamento', () => {
  it('usa a data da empresa, revisa por teclado e devolve o foco ao editar', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialObligationId: 'ob-1' })

    const date = await screen.findByLabelText('Data efetiva do pagamento')
    expect(date).toHaveValue('2026-12-11')
    expect(date).toHaveAttribute('max', '2026-12-11')

    await user.type(screen.getByLabelText('Valor do pagamento (R$)'), '700,00{Enter}')
    expect(screen.getByRole('alert')).toHaveTextContent('excede o saldo em aberto')
    expect(screen.getByLabelText('Valor do pagamento (R$)')).toHaveFocus()

    await user.clear(screen.getByLabelText('Valor do pagamento (R$)'))
    await user.type(screen.getByLabelText('Valor do pagamento (R$)'), '250,00{Enter}')
    expect(screen.getByRole('heading', { name: 'Revise antes de confirmar' })).toHaveFocus()
    expect(screen.getByText(money('R$ 350,00'))).toBeInTheDocument()
    expect(service.recordSettlement).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Editar dados' }))
    expect(screen.getByLabelText('Valor do pagamento (R$)')).toHaveFocus()
    expect(screen.getByLabelText('Valor do pagamento (R$)')).toHaveValue('250,00')
  })

  it('grava só o marcador opaco, bloqueia repetição e mostra o saldo do servidor', async () => {
    const user = userEvent.setup()
    const service = createService()
    const pending = deferred<FinanceResult<RecordSettlementResult>>()
    service.recordSettlement.mockReturnValueOnce(pending.promise)
    const { onPendingMarkerChanged } = renderSection(service, { initialObligationId: 'ob-1' })

    await user.type(await screen.findByLabelText('Valor do pagamento (R$)'), '250,00')
    await user.type(screen.getByLabelText('Observações do pagamento (opcional)'), 'nota privada')
    await user.click(screen.getByRole('button', { name: 'Revisar pagamento' }))
    await user.dblClick(screen.getByRole('button', { name: 'Confirmar pagamento' }))

    expect(service.recordSettlement).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: 'Enviando pagamento' })).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Revisar pagamento' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancelar tentativa anterior' })).toBeNull()

    const raw = Object.values({ ...window.sessionStorage }).join('')
    expect(raw).toContain('fin01-pay-')
    expect(raw).not.toMatch(/25000|250,00|nota privada|pix/)

    const input = service.recordSettlement.mock.calls[0]![0]
    expect(input).toMatchObject({ amountCents: 25000, expectedVersion: 2, notes: 'nota privada' })
    await act(async () => pending.resolve({ ok: true, data: settlementResult(input) }))

    const done = screen.getByText(/confirmado com saída no caixa/)
    expect(done).toHaveTextContent(money('Saldo em aberto: R$ 349,99'))
    expect(done.closest('[role="status"]')).toHaveFocus()
    expect(storedKey()).toBeUndefined()
    expect(onPendingMarkerChanged).toHaveBeenCalledTimes(2)
    expect(await screen.findByLabelText('Valor do pagamento (R$)')).toHaveValue('')
  })

  it('mantém a tentativa após resposta perdida e reenvia o mesmo conteúdo', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.recordSettlement.mockResolvedValueOnce(NETWORK)
    renderSection(service, { initialObligationId: 'ob-1' })

    await confirmPayment(user)

    expect(await screen.findByRole('heading', { name: 'Confirmação pendente' })).toHaveFocus()
    expect(within(pendingPanel()).getByText(money('R$ 250,00'))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Revisar pagamento' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))
    expect(await screen.findByText(/Isso não prova que o pagamento falhou/)).toBeInTheDocument()
    expect(storedKey()).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Reenviar mesmo pagamento' }))
    expect(await screen.findByText(/confirmado com saída no caixa/)).toBeInTheDocument()
    expect(service.recordSettlement).toHaveBeenCalledTimes(2)
    expect(service.recordSettlement.mock.calls[1]![0]).toEqual(
      service.recordSettlement.mock.calls[0]![0],
    )
    expect(storedKey()).toBeUndefined()
  })

  it('preserva o conteúdo em memória ao sair da seção e receber a resposta depois', async () => {
    const user = userEvent.setup()
    const service = createService()
    const pending = deferred<FinanceResult<RecordSettlementResult>>()
    service.recordSettlement.mockReturnValueOnce(pending.promise)
    const first = renderSection(service, { initialObligationId: 'ob-1' })
    await confirmPayment(user)
    first.unmount()

    await act(async () => pending.resolve(NETWORK))
    renderSection(service)

    expect(
      await screen.findByRole('button', { name: 'Reenviar mesmo pagamento' }),
    ).toBeInTheDocument()
    expect(within(pendingPanel()).getByText(money('R$ 250,00'))).toBeInTheDocument()
  })

  it('exige nova revisão após conflito de versão', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.recordSettlement.mockResolvedValueOnce({
      ok: false,
      code: 'version_conflict',
      message: 'Esta obrigação foi atualizada por outra operação.',
    })
    renderSection(service, { initialObligationId: 'ob-1' })

    await confirmPayment(user)

    expect(await screen.findByRole('alert')).toHaveTextContent('Nada foi gravado')
    expect(storedKey()).toBeUndefined()
    await waitFor(() => expect(service.getObligationDetail).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'Confirmar pagamento' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Valor do pagamento (R$)')).toHaveValue('250,00')
  })

  it('limpa o marcador quando a sessão expira no envio', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.recordSettlement.mockResolvedValueOnce({
      ok: false,
      code: 'session_expired',
      message: 'Sessão expirada.',
    })
    const { onSessionExpired } = renderSection(service, { initialObligationId: 'ob-1' })

    await confirmPayment(user)

    await waitFor(() => expect(onSessionExpired).toHaveBeenCalled())
    expect(storedKey()).toBeUndefined()
  })
})

describe('FIN-01 · resultado incerto após recarga', () => {
  it('bloqueia já durante a primeira leitura e não oferece reenvio nem valores', async () => {
    seedMarker()
    const service = createService()
    const pending = deferred<FinanceResult<FinancialObligationDetail>>()
    service.getObligationDetail.mockReturnValueOnce(pending.promise)
    renderSection(service, { initialObligationId: 'ob-1' })

    expect(pendingPanel()).toHaveTextContent('Prévia indisponível')
    expect(screen.queryByRole('button', { name: 'Reenviar mesmo pagamento' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Revisar pagamento' })).toBeNull()

    await act(async () =>
      pending.resolve({
        ok: true,
        data: {
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          obligation: obligation(),
          settlements: [],
        },
      }),
    )
    expect(screen.queryByRole('button', { name: 'Revisar pagamento' })).toBeNull()
    expect(screen.getByText(/Há uma confirmação pendente nesta empresa/)).toBeInTheDocument()
    expect(storedKey()).toBe('fin01-pay-antiga')
    expect(service.recordSettlement).not.toHaveBeenCalled()
  })

  it('mantém o bloqueio em not_found, in_progress e falha de rede', async () => {
    const user = userEvent.setup()
    seedMarker()
    const service = createService()
    service.checkCommandResult
      .mockResolvedValueOnce({ ok: true, data: { status: 'not_found' } })
      .mockResolvedValueOnce({ ok: true, data: { status: 'in_progress' } })
      .mockResolvedValueOnce(NETWORK)
    service.abandonCommand.mockResolvedValueOnce(NETWORK)
    renderSection(service, { initialObligationId: 'ob-1' })

    const check = screen.getByRole('button', { name: 'Verificar no servidor' })
    await user.click(check)
    expect(await screen.findByText(/não prova que o pagamento falhou/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Confirmação pendente' })).toHaveFocus()
    await user.click(check)
    expect(await screen.findByText(/ainda está em processamento/)).toBeInTheDocument()
    await user.click(check)
    expect(await screen.findByText(/Não foi possível consultar o servidor/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa anterior' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar cancelamento' }))
    expect(await screen.findByText(/Não foi possível confirmar o cancelamento/)).toBeInTheDocument()

    expect(storedKey()).toBe('fin01-pay-antiga')
    expect(service.checkCommandResult).toHaveBeenCalledWith(
      'comp-1',
      'record_financial_settlement',
      'fin01-pay-antiga',
    )
    expect(screen.queryByRole('button', { name: 'Revisar pagamento' })).toBeNull()
  })

  it('recupera o pagamento já gravado pela verificação', async () => {
    const user = userEvent.setup()
    seedMarker()
    const service = createService()
    service.checkCommandResult.mockResolvedValueOnce({
      ok: true,
      data: {
        status: 'completed',
        commandType: 'record_financial_settlement',
        result: settlementResult(
          { obligationId: 'ob-1', amountCents: cents(25000), settlementDate: '2026-12-11' },
          true,
        ),
      },
    })
    renderSection(service, { initialObligationId: 'ob-1' })

    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))

    expect(await screen.findByText(/recuperado sem duplicação/)).toBeInTheDocument()
    expect(storedKey()).toBeUndefined()
    expect(await screen.findByRole('button', { name: 'Revisar pagamento' })).toBeEnabled()
  })

  it('libera nova tentativa só depois do cancelamento no servidor', async () => {
    const user = userEvent.setup()
    seedMarker()
    const service = createService()
    renderSection(service, { initialObligationId: 'ob-1' })

    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa anterior' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar cancelamento' }))

    expect(await screen.findByText(/não poderá mais gravar/)).toBeInTheDocument()
    expect(service.abandonCommand).toHaveBeenCalledWith(
      'comp-1',
      'record_financial_settlement',
      'fin01-pay-antiga',
    )
    expect(storedKey()).toBeUndefined()
    expect(await screen.findByRole('button', { name: 'Revisar pagamento' })).toBeEnabled()
  })

  it('mostra o pendente de outra obrigação sem sobrescrever o marcador', async () => {
    const user = userEvent.setup()
    seedMarker('ob-2')
    const service = createService()
    renderSection(service, { initialObligationId: 'ob-1' })

    expect(pendingPanel()).toHaveTextContent('pertence a outra obrigação')
    await screen.findByRole('heading', { level: 1, name: 'Compra · Lote teste' })
    expect(screen.queryByRole('button', { name: 'Revisar pagamento' })).toBeNull()
    expect(storedKey()).toBe('fin01-pay-antiga')

    await user.click(screen.getByRole('button', { name: 'Abrir obrigação pendente' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Frete · Lote teste' }),
    ).toBeInTheDocument()
    expect(pendingPanel()).not.toHaveTextContent('pertence a outra obrigação')
  })

  it('não envia se um marcador surgir entre a revisão e a confirmação', async () => {
    const user = userEvent.setup()
    const service = createService()
    renderSection(service, { initialObligationId: 'ob-1' })
    await reviewPayment(user)

    seedMarker('ob-2', 'fin01-pay-outro-fluxo')
    await user.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))

    expect(service.recordSettlement).not.toHaveBeenCalled()
    expect(storedKey()).toBe('fin01-pay-outro-fluxo')
    expect(pendingPanel()).toBeInTheDocument()
  })

  it('exibe totais agregados acima de Number.MAX_SAFE_INTEGER sem perda de centavos', async () => {
    const service = createService()
    service.queryOverview.mockResolvedValueOnce({
      ok: true,
      data: overview({
        cashCompany: {
          entryCount: 2,
          totalInflowsCents: 0n,
          totalOutflowsCents: 9007199254740993n,
          netRegisteredMovementsCents: -9007199254740993n,
        },
        cashFiltered: {
          entryCount: 2,
          totalInflowsCents: 0n,
          totalOutflowsCents: 9007199254740993n,
          netRegisteredMovementsCents: -9007199254740993n,
          byOrigin: {
            acquisition_supplier: 9007199254740991n,
            acquisition_freight: 2n,
            direct_item_cost: 0n,
            general_expense: 0n,
          },
        },
      }),
    })
    renderSection(service)

    expect(await screen.findByText(/^-R\$\s*90\.071\.992\.547\.409,93$/)).toBeInTheDocument()
    expect(screen.getByText(/^R\$\s*90\.071\.992\.547\.409,93$/)).toBeInTheDocument()
  })

  it('bloqueia envio com erro recuperável quando o armazenamento de sessão falha ao salvar o marcador', async () => {
    const user = userEvent.setup()
    const service = createService()
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError: storage blocked')
    })
    try {
      renderSection(service, { initialObligationId: 'ob-1' })
      await reviewPayment(user)
      await user.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))

      expect(service.recordSettlement).not.toHaveBeenCalled()
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /Não foi possível salvar o marcador de segurança/i,
      )
    } finally {
      setItemSpy.mockRestore()
    }
  })

  it('limpa somente o marcador do comando resolvido e preserva outro marcador pendente na empresa', async () => {
    const user = userEvent.setup()
    savePendingFinanceCommandMarker('user-1', 'comp-1', {
      commandType: 'create_financial_obligation',
      idempotencyKey: 'fin01-acq-ob-preservado',
      acquisitionId: 'acq-1',
      startedAt: '2026-12-11T10:00:00Z',
    })
    seedMarker('ob-1', 'fin01-pay-resolvido')
    const service = createService()
    renderSection(service, { initialObligationId: 'ob-1' })

    await user.click(screen.getByRole('button', { name: 'Cancelar tentativa anterior' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar cancelamento' }))

    expect(service.abandonCommand).toHaveBeenCalledWith(
      'comp-1',
      'record_financial_settlement',
      'fin01-pay-resolvido',
    )
    expect(
      loadPendingFinanceCommandMarker('user-1', 'comp-1', {
        commandType: 'record_financial_settlement',
        idempotencyKey: 'fin01-pay-resolvido',
      }),
    ).toBeNull()
    expect(
      loadPendingFinanceCommandMarker('user-1', 'comp-1', {
        commandType: 'create_financial_obligation',
        idempotencyKey: 'fin01-acq-ob-preservado',
      }),
    ).not.toBeNull()
  })

  it('registra despesa geral e vincula/paga custo direto EST-03 com revisão explícita antes de enviar', async () => {
    const user = userEvent.setup()
    const service = createService()
    service.queryOverview.mockResolvedValue({
      ok: true,
      data: overview({
        unlinkedDirectCosts: [
          {
            costEntryId: 'ce-est03-1',
            itemId: 'item-gpu-1',
            itemSku: 'GPU-0001',
            itemTitle: 'RTX 3070 Bancada',
            costOrigin: 'pre_sale_maintenance',
            amountCents: cents(5000),
            businessDate: '2026-12-10',
            description: 'Troca de pasta térmica',
            recordedAt: '2026-12-10T10:00:00Z',
          },
        ],
      }),
    })
    service.createObligation.mockImplementation(async (input) => ({
      ok: true,
      data: {
        replayed: false,
        executionId: 'exec-ob-1',
        obligationId: 'ob-created-1',
        obligationOrigin: input.obligationOrigin,
        originAcquisitionId: input.originAcquisitionId ?? null,
        originItemId: input.originCostEntryId ? 'item-gpu-1' : null,
        originCostEntryId: input.originCostEntryId ?? null,
        description: input.description,
        originalAmountCents: input.originalAmountCents,
        paidAmountCents: input.initialPaymentCents ?? cents(0),
        remainingAmountCents: cents(input.originalAmountCents - (input.initialPaymentCents ?? 0)),
        status: input.initialPaymentCents ? 'paid' : 'open',
        settlementId: input.initialPaymentCents ? 'set-new' : null,
        cashEntryId: input.initialPaymentCents ? 'cash-new' : null,
        initialPaymentCents: input.initialPaymentCents ?? null,
        initialPaymentDate: input.initialPaymentDate ?? null,
        version: 1,
        recordedAt: '2026-12-11T12:00:00Z',
      },
    }))

    renderSection(service)

    // 1. Fluxo de despesa geral (revisão explícita -> confirmação)
    await user.click(await screen.findByRole('button', { name: 'Registrar despesa geral' }))
    await user.type(screen.getByLabelText('Descrição'), 'Embalagens antiestáticas')
    await user.type(screen.getByLabelText('Valor (R$)'), '75,00')
    await user.click(screen.getByLabelText(/Confirmar pagamento integral imediato no caixa/i))
    await user.click(screen.getByRole('button', { name: 'Revisar despesa geral' }))
    expect(screen.getByText('Escolha a categoria.')).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Categoria'), 'shipping_packaging')
    await user.click(screen.getByRole('button', { name: 'Revisar despesa geral' }))

    expect(screen.getByRole('heading', { name: 'Revisão antes de confirmar' })).toBeInTheDocument()
    expect(screen.getByText(/Data efetiva:\s*11\/12\/2026/)).toBeInTheDocument()
    expect(service.createObligation).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Confirmar despesa geral' }))
    expect(service.createObligation).toHaveBeenCalledTimes(1)
    expect(service.createObligation.mock.calls[0]![0]).toMatchObject({
      obligationOrigin: 'general_expense',
      expenseCategory: 'shipping_packaging',
      description: 'Embalagens antiestáticas',
      originalAmountCents: 7500,
      initialPaymentCents: 7500,
      initialPaymentDate: '2026-12-11',
    })

    // 2. Fluxo de custo direto EST-03 (valor fixo da peça, revisão explícita -> confirmação)
    await user.click(screen.getByRole('button', { name: /Vincular ou pagar custo direto: GPU-0001/i }))
    await user.click(screen.getByRole('button', { name: 'Revisar vínculo de custo direto' }))
    expect(screen.getByRole('heading', { name: 'Revisão antes de confirmar' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Confirmar vínculo de custo direto' }))

    expect(service.createObligation).toHaveBeenCalledTimes(2)
    expect(service.createObligation.mock.calls[1]![0]).toMatchObject({
      obligationOrigin: 'direct_item_cost',
      originCostEntryId: 'ce-est03-1',
      originalAmountCents: 5000,
      initialPaymentCents: 5000,
      initialPaymentDate: '2026-12-11',
    })
  })

  it('FIN-01 (P1.2) · pagina e busca 101 custos diretos elegíveis no servidor, liquida o 101º mais antigo e atualiza a lista sem página vazia', async () => {
    const user = userEvent.setup()

    // 101 custos sintéticos ordenados do mais recente (101) ao mais antigo (001)
    const allCosts = Array.from({ length: 101 }, (_, idx) => {
      const seq = 101 - idx
      const padded = String(seq).padStart(3, '0')
      return {
        costEntryId: `ce-${padded}`,
        itemId: `item-${padded}`,
        itemSku: `GPU-${padded}`,
        itemTitle: `Placa Sintética ${padded}`,
        costOrigin: 'pre_sale_maintenance' as const,
        amountCents: cents(5000),
        businessDate: seq === 1 ? '2026-01-01' : '2026-12-10',
        description: seq === 1 ? 'Reparo mais antigo 101' : `Manutenção #${padded}`,
        recordedAt: '2026-12-10T10:00:00Z',
      }
    })
    let remainingCosts = [...allCosts]

    const queryUnlinkedDirectCosts = vi.fn<NonNullable<FinanceService['queryUnlinkedDirectCosts']>>(
      async (_companyId, q) => {
        const search = (q?.search ?? '').trim().toLowerCase()
        const limit = q?.limit ?? 25
        const offset = q?.offset ?? 0
        const filtered = search
          ? remainingCosts.filter(
              (c) =>
                c.itemSku.toLowerCase().includes(search) ||
                c.itemTitle.toLowerCase().includes(search) ||
                c.description.toLowerCase().includes(search),
            )
          : remainingCosts
        const slice = filtered.slice(offset, offset + limit)
        return {
          ok: true as const,
          data: {
            companyId: 'comp-1',
            totalUnlinkedCount: remainingCosts.length,
            filteredTotalCount: filtered.length,
            limit,
            offset,
            hasMore: offset + limit < filtered.length,
            items: slice,
          },
        }
      },
    )

    const service = {
      ...createService(),
      queryOverview: vi.fn<FinanceService['queryOverview']>(async () => ({
        ok: true,
        data: overview({
          unlinkedDirectCostsTotal: remainingCosts.length,
          unlinkedDirectCosts: remainingCosts.slice(0, 25),
        }),
      })),
      queryUnlinkedDirectCosts,
      createObligation: vi.fn<FinanceService['createObligation']>(async (input) => {
        remainingCosts = remainingCosts.filter((c) => c.costEntryId !== input.originCostEntryId)
        return {
          ok: true,
          data: {
            replayed: false,
            executionId: 'exec-101',
            obligationId: 'ob-101',
            obligationOrigin: input.obligationOrigin,
            originAcquisitionId: null,
            originItemId: 'item-001',
            originCostEntryId: input.originCostEntryId ?? null,
            description: input.description,
            originalAmountCents: input.originalAmountCents,
            paidAmountCents: input.initialPaymentCents ?? cents(0),
            remainingAmountCents: cents(input.originalAmountCents - (input.initialPaymentCents ?? 0)),
            status: 'paid',
            settlementId: 'set-101',
            cashEntryId: 'cash-101',
            initialPaymentCents: input.initialPaymentCents ?? null,
            initialPaymentDate: input.initialPaymentDate ?? null,
            version: 1,
            recordedAt: '2026-12-11T12:00:00Z',
          },
        }
      }),
    }

    renderSection(service)

    // Exibe contagem real (101) e apenas 25 por página (não baixa os 101 de uma vez)
    expect(
      await screen.findByRole('heading', {
        name: /Custos de peças sem obrigação vinculada \(101\)/i,
      }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Mostrando 1–25 de 101 custos diretos elegíveis · página 1 de 5/i)).toBeInTheDocument()
    expect(screen.queryByText(/Reparo mais antigo 101/i)).not.toBeInTheDocument()

    // Navega para a página final (página 5) para alcançar diretamente o 101º custo (mais antigo)
    await user.click(screen.getByRole('button', { name: 'Mais antigos' }))
    expect(await screen.findByText(/Reparo mais antigo 101/i)).toBeInTheDocument()
    expect(screen.getByText(/Mostrando 101–101 de 101 custos diretos elegíveis · página 5 de 5/i)).toBeInTheDocument()

    // Vincula e liquida o 101º custo com revisão explícita
    await user.click(screen.getByRole('button', { name: /Vincular ou pagar custo direto: GPU-001/i }))
    await user.click(screen.getByRole('button', { name: 'Revisar vínculo de custo direto' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar vínculo de custo direto' }))

    expect(service.createObligation).toHaveBeenCalledWith(
      expect.objectContaining({
        obligationOrigin: 'direct_item_cost',
        originCostEntryId: 'ce-001',
        originalAmountCents: 5000,
        initialPaymentCents: 5000,
      }),
    )

    // Lista atualiza para 100 e recua automaticamente da página 5 (vazia) para a página 4 de 4
    expect(
      await screen.findByRole('heading', {
        name: /Custos de peças sem obrigação vinculada \(100\)/i,
      }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText(/Mostrando 76–100 de 100 custos diretos elegíveis · página 4 de 4\./i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Reparo mais antigo 101/i)).not.toBeInTheDocument()

    // Busca no servidor encontra item específico em qualquer página
    await user.type(screen.getByLabelText(/Buscar por SKU, peça ou descrição/i), 'GPU-002')
    const costFilters = screen.getByRole('searchbox', { name: 'Buscar por SKU, peça ou descrição' }).closest('form')!
    await user.click(within(costFilters).getByRole('button', { name: 'Filtros' }))
    await user.click(within(costFilters).getByRole('button', { name: 'Aplicar busca e filtros' }))
    expect(await screen.findByText(/Manutenção #002/i)).toBeInTheDocument()
    expect(queryUnlinkedDirectCosts).toHaveBeenCalledWith('comp-1', {
      search: 'GPU-002',
      limit: 25,
      offset: 0,
    })
  })
})

describe('BI-04 · entrada por initialQuery no FinanceSection', () => {
  it('aplica initialQuery no intervalo de caixa e situação, repassa ao serviço e permite limpar o recorte', async () => {
    const user = userEvent.setup()
    const queryManagerialResult = vi.fn<NonNullable<FinanceService['queryManagerialResult']>>(
      async () => ({
        ok: true,
        data: {
          companyId: 'comp-1',
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          dateFrom: '2026-12-01',
          dateTo: '2026-12-11',
          summary: {
            salesNetRevenueCents: 0n,
            salesKnownCostCents: 0n,
            salesKnownProfitCents: 0n,
            salesCompleteCostCount: 0,
            salesIncompleteCostCount: 0,
            adjustmentsRevenueImpactCents: 0n,
            adjustmentsReintegratedCostCents: 0n,
            adjustmentsKnownProfitImpactCents: 0n,
            adjustmentsCompleteCount: 0,
            adjustmentsIncompleteCostCount: 0,
            chargeRecoveriesTotalCents: 0n,
            disposalCount: 0,
            disposalKnownCostCount: 0,
            disposalUnknownCostCount: 0,
            disposalKnownLossCents: 0n,
            disposalProfitImpactCents: 0n,
            disposalLossCoverage: 'none',
            netKnownManagerialResultCents: 0n,
            hasIncompleteCostCoverage: false,
          },
          byMonth: [],
          disposals: [],
          adjustments: [],
          chargeRecoveries: [],
        },
      }),
    )
    const service = {
      ...createService(),
      queryManagerialResult,
    }
    const initialQuery: FinanceQuery = {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-11',
      origin: 'all',
      obligationStatus: 'open_or_partial',
    }

    renderSection(service, { initialQuery })

    await waitFor(() => expect(service.queryOverview).toHaveBeenCalledWith('comp-1', initialQuery))
    expect(screen.getByLabelText('Caixa de')).toHaveValue('2026-12-01')
    expect(screen.getByLabelText('Caixa até')).toHaveValue('2026-12-11')
    expect(screen.getByLabelText('Situação da obrigação')).toHaveValue('open_or_partial')
    expect(
      screen.getByRole('button', { name: /Remover Caixa de 01\/12\/2026 a 11\/12\/2026/ }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(queryManagerialResult).toHaveBeenCalledWith('comp-1', {
        dateFrom: '2026-12-01',
        dateTo: '2026-12-11',
      }),
    )

    expect(screen.getByRole('button', { name: 'Remover Com saldo em aberto' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    await waitFor(() =>
      expect(service.queryOverview).toHaveBeenLastCalledWith('comp-1', DEFAULT_FINANCE_QUERY),
    )
  })

  it('atualiza o recorte ao receber nova initialQuery e preserva marcador pendente', async () => {
    seedMarker('ob-1', 'fin01-pay-bi04')
    const service = createService()
    const firstQuery: FinanceQuery = {
      ...DEFAULT_FINANCE_QUERY,
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
    }
    const secondQuery: FinanceQuery = {
      ...DEFAULT_FINANCE_QUERY,
      dateFrom: '2026-12-01',
      dateTo: '2026-12-11',
    }

    const { rerender, onSessionExpired, onPendingMarkerChanged } = renderSection(service, {
      initialQuery: firstQuery,
    })

    await waitFor(() => expect(service.queryOverview).toHaveBeenCalledWith('comp-1', firstQuery))
    expect(screen.getByRole('region', { name: /Confirmação pendente/ })).toBeInTheDocument()

    rerender(
      <FinanceSection
        userId="user-1"
        companyId="comp-1"
        service={service}
        initialQuery={secondQuery}
        onSessionExpired={onSessionExpired}
        onPendingMarkerChanged={onPendingMarkerChanged}
      />,
    )

    await waitFor(() => expect(service.queryOverview).toHaveBeenLastCalledWith('comp-1', secondQuery))
    expect(screen.getByLabelText('Caixa de')).toHaveValue('2026-12-01')
    expect(screen.getByRole('region', { name: /Confirmação pendente/ })).toBeInTheDocument()
    expect(loadPendingFinanceCommandMarker('user-1', 'comp-1')?.idempotencyKey).toBe('fin01-pay-bi04')
  })
})

describe('FIN-03 · despesas por competência', () => {
  function setup() {
    const service = {
      ...createService(),
      materializeExpenses: vi.fn<NonNullable<FinanceService['materializeExpenses']>>(async () => ({ ok: true, data: ['2026-09'] })),
      manageExpense: vi.fn<NonNullable<FinanceService['manageExpense']>>(async () => ({ ok: true, data: 'ok' })),
      queryExpenses: vi.fn<NonNullable<FinanceService['queryExpenses']>>(async (companyId, month) => ({
        ok: true, data: { companyId, month, templates: [], expenses: [
          { id: '1', version: 2, description: 'Hospedagem', category: 'software_internet', amountCents: cents(900), recurring: true, status: 'open' },
          { id: '2', version: 1, description: 'Antiga', category: null, amountCents: cents(500), recurring: false, status: 'paid' },
          { id: '3', version: 3, description: 'Cancelada', category: 'software_internet', amountCents: cents(100), recurring: true, status: 'cancelled' },
          { id: '4', version: 1, description: 'Site', category: 'software_internet', amountCents: cents(250), recurring: false, status: 'paid' },
        ] },
      })),
    }
    renderSection(service)
    return service
  }

  it('soma sem canceladas, filtra e classifica a despesa antiga', async () => {
    const user = userEvent.setup()
    const service = setup()
    const panel = within(await screen.findByRole('region', { name: 'Despesas do mês por categoria' }))
    expect(screen.getByText(/meses fechados: 2026-09/)).toBeInTheDocument()
    expect(panel.getByText(money('R$ 11,50'))).toBeInTheDocument()
    await user.selectOptions(panel.getByLabelText('Filtrar despesas por categoria'), 'none')
    expect(panel.queryByText('Hospedagem')).not.toBeInTheDocument()
    await user.click(panel.getByText('Classificar'))
    await user.selectOptions(panel.getByLabelText('Categoria'), 'marketing')
    await user.click(panel.getByText('Salvar'))
    expect(service.manageExpense).toHaveBeenCalledWith(expect.objectContaining({
      change: { action: 'classify', id: '2', version: 1, category: 'marketing' },
    }))
  })

  it('atalho do DAS não presume valor e vence dia 20 do mês seguinte', async () => {
    const user = userEvent.setup()
    const service = setup()
    await user.click(await screen.findByText('Adicionar DAS do MEI'))
    const panel = within(screen.getByRole('region', { name: 'Despesas fixas' }))
    expect(panel.getByRole('heading', { name: 'Novo DAS do MEI' })).toHaveFocus()
    expect(panel.getByLabelText('Valor (R$)')).toHaveValue('')
    await user.type(panel.getByLabelText('Valor (R$)'), '85,25')
    await user.click(panel.getByText('Salvar'))
    // O aviso do resultado recebe o foco.
    await waitFor(() => expect(screen.getByText('Despesa fixa salva.', { selector: 'span.min-w-0' }).parentElement).toHaveFocus())
    expect(service.manageExpense).toHaveBeenCalledWith(expect.objectContaining({
      change: expect.objectContaining({ action: 'create', category: 'das_mei', dueDay: 20, offset: 1,
        startMonth: '2027-01', amountCents: 8525, description: 'DAS do MEI' }),
    }))
  })

  it('exige motivo para pular uma ocorrência aberta', async () => {
    const user = userEvent.setup()
    const service = setup()
    await user.click(await screen.findByText('Pular este mês'))
    await user.type(screen.getByLabelText('Motivo'), '  ')
    await user.click(screen.getByText('Confirmar cancelamento'))
    expect(service.manageExpense).not.toHaveBeenCalled()
    await user.type(screen.getByLabelText('Motivo'), 'Isento')
    await user.click(screen.getByText('Confirmar cancelamento'))
    expect(service.manageExpense).toHaveBeenCalledWith(expect.objectContaining({
      change: { action: 'skip', id: '1', version: 2, reason: 'Isento' },
    }))
  })
})
