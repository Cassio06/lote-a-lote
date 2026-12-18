import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type { WarrantyCostReportReader } from '../../sales/warrantyCosts'
import { WarrantyCostReportPanel } from './WarrantyCostReportPanel'

it('consulta mês e ano, apresenta os valores e mantém devoluções em seção própria', async () => {
  const user = userEvent.setup()
  const query = vi.fn<WarrantyCostReportReader>().mockResolvedValue({
    ok: true,
    data: {
      coveredSales: 1, openedCases: 2, closedCases: 1, totalCents: '3500', revenueCents: '100000', costPercent: 3.5,
      returnCount: 1, returnCents: '25000',
      byType: [{ label: 'shipping', amountCents: '3500' }],
      byCategory: [{ label: 'GPU', amountCents: '3500' }],
      byProduct: [{ label: 'Placa sintética', category: 'GPU', amountCents: '3500' }],
    },
  })
  render(<WarrantyCostReportPanel companyId="empresa" today="2026-12-17" query={query} />)
  expect(await screen.findByText('3,5%')).toBeVisible()
  expect(screen.getByText('Placa sintética')).toBeVisible()
  expect(screen.getByText('Frete', { exact: true })).toBeVisible()
  expect(screen.getByText('Valor das devoluções')).toBeVisible()
  expect(query).toHaveBeenCalledWith('empresa', '2026-12-01', '2026-12-31')
  await user.selectOptions(screen.getByLabelText('Período'), 'year')
  await user.clear(screen.getByLabelText('Ano'))
  await user.type(screen.getByLabelText('Ano'), '2025')
  await user.click(screen.getByRole('button', { name: 'Consultar período' }))
  await waitFor(() => expect(query).toHaveBeenLastCalledWith('empresa', '2025-01-01', '2025-12-31'))
})
