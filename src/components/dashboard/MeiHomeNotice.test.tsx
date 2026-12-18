import { render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { MeiHomeNotice } from './MeiHomeNotice'
import type { MeiItem } from '../../finance/meiObligations'

it('ordena vencidas, próximas e lembretes, limita a três e distingue os rótulos', async () => {
  const items: MeiItem[] = [
    { kind: 'reminder', title: 'Caixa postal', period: '2027-01', dueOn: '2027-01-01', referenceId: 'a' },
    { kind: 'das_open', title: 'DAS próximo', period: '2026-12', dueOn: '2027-01-20', referenceId: 'b' },
    { kind: 'reminder', title: 'Segundo lembrete', period: '2027-01', dueOn: '2027-01-02', referenceId: 'c' },
    { kind: 'monthly_report', title: 'Relatório vencido', period: '2026-11', dueOn: '2026-12-20', referenceId: null },
  ]
  render(<MeiHomeNotice companyId="empresa" onOpen={vi.fn()} onSessionExpired={vi.fn()}
    query={async () => ({ ok: true, data: { companyId: 'empresa', businessDate: '2027-01-16',
      startsOn: '2026-11-01', items, monthReport: null, annualReport: null, reminders: [], confirmations: [] } })} />)
  const group = await screen.findByRole('region', { name: 'Pendências do MEI' })
  const [late, due, reminder, ...rest] = within(group).getAllByRole('listitem')
  expect(rest).toHaveLength(0)
  expect(late).toHaveTextContent('ObrigaçãoRelatório vencido')
  expect(due).toHaveTextContent('ObrigaçãoDAS próximo')
  expect(reminder).toHaveTextContent('LembreteCaixa postal')
  expect(within(late!).getByText('Obrigação')).toHaveClass('hm-badge-attention')
  expect(within(reminder!).getByText('Lembrete')).toHaveClass('hm-badge-action')
})
