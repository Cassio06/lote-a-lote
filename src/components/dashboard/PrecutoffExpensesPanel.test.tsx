import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { Bi04PrecutoffExpensesRead } from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import { PrecutoffExpensesPanel } from './PrecutoffExpensesPanel'

const emptySource = { count: 0, subtotalCents: null, records: [], omittedRecordCount: 0 }
const review: Bi04PrecutoffExpensesRead = {
  companyId: 'empresa-a',
  status: 'ready',
  requested: { fromMonth: '2026-09', toMonth: '2026-11' },
  eligible: { fromMonth: '2026-09', toMonth: '2026-10' },
  opening: { openingId: 'a1', referenceDate: '2026-11-18', reviewVersion: 'v1', serverTimezone: 'America/Sao_Paulo' },
  straddlingMonth: { competenceKey: '2026-11', withinRequestedWindow: true },
  truncated: true,
  months: [
    {
      competenceKey: '2026-09',
      legacy: {
        count: 1, subtotalCents: 120_000n, omittedRecordCount: 0,
        records: [{
          id: 'l1', label: 'Aluguel', amountCents: 120_000n, datePrecision: 'month_only', businessDate: null,
          zeroConfirmed: false, recordedAfterOpening: false,
        }],
      },
      operational: {
        count: 2, subtotalCents: 240_000n, omittedRecordCount: 1,
        records: [{
          id: 'o1', label: 'Aluguel', amountCents: 120_000n, competenceDate: '2026-09-05',
          status: 'paid', counterpartyName: null, recordedAfterOpening: true,
        }],
      },
      candidates: {
        totalCount: 2, omittedCount: 1,
        items: [{
          legacyExpenseId: 'l1', obligationId: 'o1', reasons: ['same_amount', 'same_normalized_label'],
          decision: 'undecided', legacyRecordListed: true, operationalRecordListed: true,
        }],
      },
    },
    {
      competenceKey: '2026-10', legacy: emptySource, operational: emptySource,
      candidates: { totalCount: 0, items: [], omittedCount: 0 },
    },
  ],
}

describe('Painel · conferência de despesas pré-corte', () => {
  it('mostra as fontes separadas, o mês atravessado e o que ficou fora do limite', async () => {
    render(<PrecutoffExpensesPanel review={{ status: 'loaded', data: review }} />)
    const panel = screen.getByRole('region', { name: 'Conferência de despesas antes do corte' })
    expect(within(panel).getByText(/1 despesa ·/).textContent).toContain(formatBrlCents(120_000n))
    expect(within(panel).getByText(/2 despesas ·/).textContent).toContain(formatBrlCents(240_000n))
    expect(within(panel).getByText(/registrada depois da abertura/i)).toBeInTheDocument()
    expect(within(panel).getByText(/contém a data de corte/)).toBeInTheDocument()
    expect(within(panel).getByText(/Mesmo valor · Mesmo rótulo · Pendente de conferência/)).toBeInTheDocument()
    expect(within(panel).getByText(/Exibindo 1 de 2 correspondências/)).toBeInTheDocument()
    expect(panel.textContent).not.toContain(formatBrlCents(360_000n))

    await userEvent.setup().selectOptions(within(panel).getByLabelText('Mês a que as despesas pertencem'), '2026-10')
    expect(within(panel).getAllByText('Sem despesas nesta fonte')).toHaveLength(2)
    expect(within(panel).getByText('Nenhuma correspondência sugerida neste mês.')).toBeInTheDocument()
  })

  it('indica falha de leitura sem mostrar subtotal zero', () => {
    render(<PrecutoffExpensesPanel review={{ status: 'unavailable', reason: 'read_failed' }} />)
    expect(screen.getByRole('note')).toHaveTextContent('Falha ao consultar a fonte')
    expect(screen.queryByText(formatBrlCents(0n))).not.toBeInTheDocument()
  })
})
