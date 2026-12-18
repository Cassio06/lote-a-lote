import '../adjustments/dialogTestSetup'
import { ToastProvider } from '../ui/Toast'
import { render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { clearPendingFinanceCommandMarker } from '../../finance/pendingFinanceCommandStorage'
import type {
  FinanceService,
  FinancialObligationDetail,
  FinancialObligationSummary,
  FinancialSettlementItem,
  ReverseSettlementInput,
  ReverseSettlementResult,
} from '../../finance/types'
import { FinanceSection } from './FinanceSection'
import { resetAllPendingFinanceControllers } from './pendingFinanceController'

function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

const cents = (value: number) => parseMoneyCents(value)

function buildObligation(
  patch: Partial<FinancialObligationSummary> = {},
): FinancialObligationSummary {
  return {
    id: 'ob-exp-1',
    companyId: 'comp-1',
    direction: 'payable',
    obligationOrigin: 'general_expense',
    expenseCategory: 'das_mei',
    originAcquisitionId: null,
    originItemId: null,
    originCostEntryId: null,
    counterpartyName: 'Receita Federal',
    description: 'DAS MEI 11/2026',
    competenceDate: '2026-11-01',
    dueDate: '2026-12-20',
    currencyCode: 'BRL',
    originalAmountCents: cents(7500),
    paidAmountCents: cents(7500),
    remainingAmountCents: cents(0),
    status: 'paid',
    notes: null,
    recordedAt: '2026-11-01T10:00:00Z',
    updatedAt: '2026-12-10T12:00:00Z',
    version: 2,
    acquisitionTitle: null,
    acquisitionCompetenceDate: null,
    itemSku: null,
    itemTitle: null,
    settlementCount: 1,
    isOverdue: false,
    ...patch,
  }
}

function buildSettlement(
  patch: Partial<FinancialSettlementItem> = {},
): FinancialSettlementItem {
  return {
    id: 'set-1',
    obligationId: 'ob-exp-1',
    cashEntryId: 'cash-out-1',
    settlementDate: '2026-12-10',
    amountCents: cents(7500),
    paymentMethod: 'pix',
    reconciliationStatus: 'unreconciled',
    notes: 'Pago no app',
    reversalOf: null,
    reason: null,
    actorUserId: 'user-1',
    actorSource: 'user',
    recordedAt: '2026-12-10T12:00:00Z',
    ...patch,
  }
}

function buildService(
  getDetail: () => FinancialObligationDetail,
  reverseSettlement = vi.fn(),
): FinanceService {
  return {
    queryOverview: vi.fn(async () => ({
      ok: false as const,
      code: 'unknown' as const,
      message: 'not used',
    })),
    getObligationDetail: vi.fn(async () => ({ ok: true as const, data: getDetail() })),
    createObligation: vi.fn(async () => ({
      ok: false as const,
      code: 'unknown' as const,
      message: 'not used',
    })),
    recordSettlement: vi.fn(async () => ({
      ok: false as const,
      code: 'unknown' as const,
      message: 'not used',
    })),
    reverseSettlement,
    checkCommandResult: vi.fn(async () => ({
      ok: true as const,
      data: { status: 'not_found' as const },
    })),
    abandonCommand: vi.fn(async () => ({
      ok: true as const,
      data: { outcome: 'abandoned' as const },
    })),
  }
}

describe('FIN-05 · Desfazer pagamento de despesa geral na ficha da obrigação', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    clearPendingFinanceCommandMarker('user-1', 'comp-1')
    resetAllPendingFinanceControllers()
  })

  it('valida motivo mínimo de 5 caracteres, confirma o estorno e exibe o histórico formatado em dd/mm', async () => {
    const user = userEvent.setup()
    let currentDetail: FinancialObligationDetail = {
      businessDate: '2026-12-18',
      timezone: 'America/Sao_Paulo',
      obligation: buildObligation(),
      settlements: [buildSettlement()],
    }

    const reverseMock = vi.fn(async (input: ReverseSettlementInput) => {
      const reversalResult: ReverseSettlementResult = {
        replayed: false,
        executionId: 'exec-rev-1',
        reversalSettlementId: 'set-rev-1',
        reversedSettlementId: input.settlementId,
        cashEntryId: 'cash-in-1',
        obligationId: input.obligationId,
        obligationOrigin: 'general_expense',
        amountCents: cents(7500),
        reversalDate: '2026-12-18',
        reason: input.reason,
        paymentMethod: 'pix',
        originalAmountCents: cents(7500),
        previousPaidAmountCents: cents(7500),
        paidAmountCents: cents(0),
        remainingAmountCents: cents(7500),
        status: 'open',
        previousVersion: 2,
        version: 3,
        recordedAt: '2026-12-18T14:00:00Z',
      }
      currentDetail = {
        businessDate: '2026-12-18',
        timezone: 'America/Sao_Paulo',
        obligation: buildObligation({
          paidAmountCents: cents(0),
          remainingAmountCents: cents(7500),
          status: 'open',
          version: 3,
          settlementCount: 0,
        }),
        settlements: [
          buildSettlement({
            id: 'set-rev-1',
            cashEntryId: 'cash-in-1',
            settlementDate: '2026-12-18',
            notes: null,
            reversalOf: 'set-1',
            reason: input.reason,
            recordedAt: '2026-12-18T14:00:00Z',
          }),
          buildSettlement(),
        ],
      }
      return { ok: true as const, data: reversalResult }
    })

    const service = buildService(() => currentDetail, reverseMock)

    render(
      <FinanceSection
        userId="user-1"
        companyId="comp-1"
        service={service}
        initialObligationId="ob-exp-1"
        onSessionExpired={vi.fn()}
      />,
    )

    const undoButton = await screen.findByRole('button', { name: 'Desfazer pagamento' })
    await user.click(undoButton)

    const formHeading = await screen.findByRole('heading', {
      name: 'Confirmar estorno do pagamento',
    })
    expect(formHeading).toBeInTheDocument()

    const reasonInput = screen.getByLabelText('Motivo (mínimo 5 caracteres)')
    await user.type(reasonInput, 'erro')
    await user.click(screen.getByRole('button', { name: 'Confirmar estorno' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Informe um motivo com pelo menos 5 caracteres.',
    )
    expect(reverseMock).not.toHaveBeenCalled()

    await user.clear(reasonInput)
    await user.type(reasonInput, 'Marcado como pago por engano')
    await user.click(screen.getByRole('button', { name: 'Confirmar estorno' }))

    await waitFor(() => {
      expect(reverseMock).toHaveBeenCalledTimes(1)
    })
    expect(reverseMock).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 'comp-1',
        settlementId: 'set-1',
        obligationId: 'ob-exp-1',
        reason: 'Marcado como pago por engano',
        expectedVersion: 2,
      }),
    )

    // Histórico mostra "Pagamento desfeito em dd/mm: motivo" e ação some da linha estornada.
    expect(
      await screen.findByText('Pagamento desfeito em 18/12: Marcado como pago por engano'),
    ).toBeInTheDocument()
    expect(screen.getByText('Estorno de pagamento')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Desfazer pagamento' })).not.toBeInTheDocument()

    // Formulário de novo pagamento reaparece porque a despesa voltou a "Em aberto".
    expect(
      screen.getByRole('heading', { name: 'Registrar pagamento (total ou parcial)' }),
    ).toBeInTheDocument()
  })

  it('não exibe "Desfazer pagamento" em obrigações que não são despesa geral (ex.: fornecedor de compra)', async () => {
    const supplierDetail: FinancialObligationDetail = {
      businessDate: '2026-12-18',
      timezone: 'America/Sao_Paulo',
      obligation: buildObligation({
        id: 'ob-sup-1',
        obligationOrigin: 'acquisition_supplier',
        expenseCategory: null,
        originAcquisitionId: 'acq-1',
        description: 'Compra · Lote placa',
      }),
      settlements: [buildSettlement({ obligationId: 'ob-sup-1' })],
    }

    const service = buildService(() => supplierDetail)

    render(
      <FinanceSection
        userId="user-1"
        companyId="comp-1"
        service={service}
        initialObligationId="ob-sup-1"
        onSessionExpired={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: 'Pagamentos registrados' })
    expect(within(table).getByText('Saída de caixa')).toBeInTheDocument()
    expect(table).not.toHaveTextContent('cash-out-1')
    expect(screen.queryByRole('button', { name: 'Desfazer pagamento' })).not.toBeInTheDocument()
  })
})
