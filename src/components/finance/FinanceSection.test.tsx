import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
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

describe('FIN-01 · visão geral do Financeiro', () => {
  it('separa previsto de caixa, usa os totais fornecidos e navega para a origem', async () => {
    const user = userEvent.setup()
    const onOpenAcquisition = vi.fn()
    renderSection(createService(), { onOpenAcquisition })

    expect(screen.getByRole('status')).toHaveTextContent('Carregando o financeiro')
    const expected = await screen.findByRole('region', { name: /Previsto/ })
    expect(within(expected).getByText(money('R$ 1.200,00'))).toBeInTheDocument()
    expect(within(expected).getByText(money('R$ 600,00'))).toBeInTheDocument()
    expect(within(expected).getByText('1 obrigação vencida')).toBeInTheDocument()
    expect(within(expected).getByText(/1 sem vencimento/)).toBeInTheDocument()

    const cash = screen.getByRole('region', { name: /Caixa — movimentos registrados/ })
    expect(within(cash).getByText(money('-R$ 400,00'))).toBeInTheDocument()
    expect(within(cash).getByText(/não é saldo bancário/)).toBeInTheDocument()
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

    await user.type(screen.getByLabelText('Caixa de'), '2026-12-10')
    await user.type(screen.getByLabelText('Caixa até'), '2026-12-01')
    await user.click(screen.getByRole('button', { name: 'Aplicar recorte' }))
    expect(screen.getByRole('alert')).toHaveTextContent('data inicial não pode ser posterior')
    expect(screen.getByLabelText('Caixa de')).toHaveFocus()
    expect(service.queryOverview).toHaveBeenCalledTimes(1)

    await user.clear(screen.getByLabelText('Caixa até'))
    await user.selectOptions(screen.getByLabelText('Origem'), 'general_expense')
    await user.click(screen.getByRole('button', { name: 'Aplicar recorte' }))

    expect(await screen.findByText('Nenhuma obrigação neste recorte.')).toBeInTheDocument()
    expect(screen.getByText('Nenhum movimento neste recorte.')).toBeInTheDocument()
    expect(service.queryOverview).toHaveBeenLastCalledWith('comp-1', {
      dateFrom: '2026-12-10',
      dateTo: '',
      origin: 'general_expense',
      obligationStatus: 'all',
    })
    expect(screen.getByText(/Recorte: caixa de a partir de 10\/12\/2026/)).toBeInTheDocument()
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
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))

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

    expect(screen.getByRole('heading', { name: 'Revisão antes de confirmar' })).toBeInTheDocument()
    expect(screen.getByText(/Data efetiva:\s*11\/12\/2026/)).toBeInTheDocument()
    expect(service.createObligation).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Confirmar despesa geral' }))
    expect(service.createObligation).toHaveBeenCalledTimes(1)
    expect(service.createObligation.mock.calls[0]![0]).toMatchObject({
      obligationOrigin: 'general_expense',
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
})
