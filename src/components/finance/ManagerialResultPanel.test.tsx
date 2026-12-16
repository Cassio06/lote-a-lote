import { ToastProvider } from '../ui/Toast'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CashEntrySummary, FinanceService, FinancialOverview } from '../../finance/types'
import { FinanceSection } from './FinanceSection'
import { cents, report } from './managerialResultFixtures'
import { ManagerialResultPanel } from './ManagerialResultPanel'

const money = (value: string) => new RegExp(value.replace('R$ ', 'R\\$\\s'))

type ManagerialQuery = NonNullable<FinanceService['queryManagerialResult']>

function service(implementation?: ManagerialQuery) {
  return {
    queryManagerialResult: vi.fn<ManagerialQuery>(implementation ?? (async () => ({ ok: true, data: report() }))),
  }
}

function renderPanel(fake = service(), props: Partial<React.ComponentProps<typeof ManagerialResultPanel>> = {}) {
  const onSessionExpired = vi.fn()
  const view = render(
    <ManagerialResultPanel
      companyId="comp-1"
      service={fake as unknown as FinanceService}
      dateFrom=""
      dateTo=""
      revision={0}
      onSessionExpired={onSessionExpired}
      {...props}
    />,
  )
  return { ...view, fake, onSessionExpired }
}

beforeEach(() => {
  window.sessionStorage.clear()
})

describe('Resultado gerencial separado do caixa (NEG-04)', () => {
  it('mostra vendas, ajustes, recuperações e descartes com a explicação de que não é caixa', async () => {
    renderPanel()
    const region = await screen.findByRole('region', { name: 'Resultado gerencial por mês de referência' })
    expect(within(region).getByText(/separada do caixa/)).toBeInTheDocument()
    expect(within(region).getByText(/Caixa — movimentos registrados/)).toBeInTheDocument()
    expect(within(region).getByText('Receita líquida das vendas').nextElementSibling).toHaveTextContent(money('R$ 5.000,00'))
    expect(within(region).getByText('Ajustes de receita (contra-receita)').nextElementSibling).toHaveTextContent(money('-R$ 600,01'))
    expect(within(region).getAllByText('Recuperações de encargo')[0]!.nextElementSibling).toHaveTextContent(money('R$ 50,00'))
    expect(within(region).getByText(/Cobertura parcial\./)).toBeInTheDocument()
    expect(within(region).getByText('Resultado gerencial conhecido').nextElementSibling).toHaveTextContent(money('R$ 1.299,99'))
  })

  it('custo desconhecido continua sem valor e o texto livre do motivo é exibido como texto', async () => {
    renderPanel()
    const adjustments = await screen.findByRole('list', { name: 'Ajustes pós-venda' })
    const second = within(adjustments).getAllByRole('listitem')[1]!
    expect(within(second).getByText(/Custo reintegrado Desconhecido/)).toBeInTheDocument()
    expect(within(second).getByText(/impacto no lucro Indisponível/)).toBeInTheDocument()
    expect(within(second).queryByText(/R\$\s0,00 · impacto/)).not.toBeInTheDocument()
    const first = within(adjustments).getAllByRole('listitem')[0]!
    expect(within(first).getByText('Cliente devolveu <b>a placa</b>')).toBeInTheDocument()
    expect(first.querySelector('b')).toBeNull()

    const disposals = screen.getByRole('list', { name: 'Descartes' })
    const unknown = within(disposals).getAllByRole('listitem')[1]!
    expect(within(unknown).getByText(/perda Sem valor apurado/)).toBeInTheDocument()
    expect(within(unknown).getByText(/Defeito sem reparo|Obsol|sem movimento de caixa/)).toBeInTheDocument()
  })

  it('abre a venda e a unidade pelos callbacks, sem inventar vínculos', async () => {
    const user = userEvent.setup()
    const onOpenSale = vi.fn()
    const onOpenInventoryItem = vi.fn()
    renderPanel(service(), { onOpenSale, onOpenInventoryItem })
    await user.click((await screen.findAllByRole('button', { name: /Ver venda do ajuste de 20\/04\/2026/ }))[0]!)
    expect(onOpenSale).toHaveBeenCalledWith('sale-1')
    await user.click(screen.getByRole('button', { name: 'Ver unidade descartada MB-1' }))
    expect(onOpenInventoryItem).toHaveBeenCalledWith('item-2')
  })

  it('consulta com o período e recarrega quando a revisão muda', async () => {
    const fake = service()
    const view = renderPanel(fake, { dateFrom: '2026-04-01', dateTo: '2026-06-30' })
    await screen.findByRole('region', { name: 'Resultado gerencial por mês de referência' })
    expect(fake.queryManagerialResult).toHaveBeenCalledWith('comp-1', { dateFrom: '2026-04-01', dateTo: '2026-06-30' })
    view.rerender(
      <ManagerialResultPanel companyId="comp-1" service={fake as unknown as FinanceService} dateFrom="2026-04-01" dateTo="2026-06-30" revision={1} onSessionExpired={vi.fn()} />,
    )
    await waitFor(() => expect(fake.queryManagerialResult).toHaveBeenCalledTimes(2))
  })

  it('erro de leitura com nova tentativa', async () => {
    const user = userEvent.setup()
    const fake = service()
    fake.queryManagerialResult.mockResolvedValueOnce({ ok: false, code: 'network', message: 'Sem conexão.' })
    renderPanel(fake)
    expect(await screen.findByRole('alert')).toHaveTextContent('Sem conexão.')
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByText('Receita líquida das vendas')).toBeInTheDocument()
  })

  it('sessão expirada avisa o anfitrião e vazio mostra a explicação', async () => {
    const fake = service()
    fake.queryManagerialResult.mockResolvedValueOnce({ ok: false, code: 'session_expired', message: 'Sessão expirada.' })
    const { onSessionExpired, unmount } = renderPanel(fake)
    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1))
    unmount()

    renderPanel(service(async () => ({ ok: true, data: report({ byMonth: [], adjustments: [], chargeRecoveries: [], disposals: [] }) })))
    expect(await screen.findByText('Nenhum fato gerencial neste período.')).toBeInTheDocument()
  })

  it('sem a consulta no serviço, o bloco não aparece', () => {
    const { container } = render(
      <ManagerialResultPanel companyId="comp-1" service={{} as FinanceService} dateFrom="" dateTo="" revision={0} onSessionExpired={vi.fn()} />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})

describe('Financeiro: reembolso e recuperação reais no caixa, separados do resultado gerencial', () => {
  const entry = (patch: Partial<CashEntrySummary>): CashEntrySummary => ({
    id: 'cash-r',
    companyId: 'comp-1',
    entryDirection: 'outflow',
    entryOrigin: 'sale_refund',
    settlementId: null,
    obligationId: null,
    originAcquisitionId: null,
    originItemId: null,
    originCostEntryId: null,
    originSaleId: 'sale-1',
    saleRefundId: 'ref-1',
    effectiveDate: '2026-05-02',
    currencyCode: 'BRL',
    amountCents: cents(30000),
    description: 'Reembolso efetivo da venda',
    paymentMethod: 'pix',
    reconciliationStatus: 'unreconciled',
    actorUserId: 'user-1',
    actorSource: 'user',
    recordedAt: '2026-05-02T12:00:00Z',
    counterpartyName: null,
    obligationCompetenceDate: null,
    obligationDueDate: null,
    acquisitionTitle: null,
    itemSku: null,
    itemTitle: null,
    ...patch,
  })

  function overview(): FinancialOverview {
    const totals = { entryCount: 2, totalInflowsCents: 5000n, totalOutflowsCents: 30000n, netRegisteredMovementsCents: -25000n }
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
          acquisition_supplier: 0n,
          acquisition_freight: 0n,
          direct_item_cost: 0n,
          general_expense: 0n,
          sale_refund: 30000n,
          sale_charge_recovery: 5000n,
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
      cashEntries: [
        entry({}),
        entry({
          id: 'cash-c',
          entryDirection: 'inflow',
          entryOrigin: 'sale_charge_recovery',
          saleRefundId: null,
          saleChargeRecoveryId: 'rec-1',
          effectiveDate: '2026-06-03',
          amountCents: cents(5000),
          description: 'Recuperação de taxa',
        }),
      ],
      unlinkedDirectCosts: [],
    }
  }

  it('mostra os movimentos reais no caixa e o resultado gerencial em bloco à parte', async () => {
    const user = userEvent.setup()
    const onOpenSale = vi.fn()
    const fake = {
      queryOverview: vi.fn(async () => ({ ok: true as const, data: overview() })),
      getObligationDetail: vi.fn(),
      createObligation: vi.fn(),
      recordSettlement: vi.fn(),
      checkCommandResult: vi.fn(),
      abandonCommand: vi.fn(),
      queryManagerialResult: vi.fn(async () => ({ ok: true as const, data: report() })),
    }
    render(
      <ToastProvider><FinanceSection userId="user-1" companyId="comp-1" service={fake as unknown as FinanceService} onOpenSale={onOpenSale} onSessionExpired={vi.fn()} /></ToastProvider>,
    )
    const cash = await screen.findByRole('region', { name: 'Movimentos de caixa' })
    expect(within(cash).getByText('Reembolso efetivo de venda')).toBeInTheDocument()
    expect(within(cash).getByText('Recuperação documentada de encargo de venda')).toBeInTheDocument()

    const managerial = await screen.findByRole('region', { name: 'Resultado gerencial por mês de referência' })
    expect(cash).not.toContainElement(managerial)
    expect(managerial).not.toContainElement(cash)
    expect(within(managerial).getByText(/não há dinheiro entrando ou saindo/)).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: /Ver venda do movimento: Reembolso efetivo da venda/ })[0]!)
    expect(onOpenSale).toHaveBeenCalledWith('sale-1')
  })
})
