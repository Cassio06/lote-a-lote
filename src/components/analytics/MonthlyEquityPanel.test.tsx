import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { valuedMonth, type EquityMonth, type MonthlyEquityReader } from '../../finance/monthlyEquity'
import { MonthlyEquityPanel } from './MonthlyEquityPanel'

const november = valuedMonth('2026-11-01', {
  asOfDate: '2026-11-30', availableCashCents: '250000', stockCents: '10000', receivablesCents: '80000',
  equityCents: '340000', changeCents: null, unexplainedCents: null,
})
const december = valuedMonth('2026-12-01', {
  asOfDate: '2026-12-18', availableCashCents: '270000', reservesCents: '30000', stockCents: '10000',
  receivablesCents: '80000', payablesCents: '4000', depositsCents: '6000', equityCents: '380000',
  changeCents: '40000', resultCents: '15000', contributionsCents: '30000', cashWithdrawalsCents: '5000',
})

function reader(
  months: EquityMonth[] = [november, december], cutoffDate: string | null = '2026-11-18', businessDate = '2026-12-18',
) {
  return vi.fn<MonthlyEquityReader>(async companyId => ({
    ok: true, data: { companyId, businessDate, cutoffDate, months },
  }))
}

const panel = (query: MonthlyEquityReader) =>
  <MonthlyEquityPanel companyId="empresa" today="2026-12-18" query={query} />
const row = (name: string) => within(screen.getByRole('row', { name: new RegExp(name) }))
const card = () => within(screen.getByRole('group', { name: 'Patrimônio líquido' }))

it('avisa que está calculando', () => {
  render(panel(vi.fn<MonthlyEquityReader>(() => new Promise(() => {}))))
  expect(screen.getByRole('status')).toHaveTextContent('Calculando o patrimônio…')
})

it('mostra o erro e tenta de novo', async () => {
  const query = reader()
  query.mockResolvedValueOnce({ ok: false, code: 'network', message: 'Não foi possível calcular o patrimônio.' })
  render(panel(query))
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível calcular o patrimônio.')
  await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
  expect(await screen.findByRole('group', { name: 'Patrimônio líquido' })).toBeVisible()
  expect(query).toHaveBeenCalledWith('empresa', '2017-01-01', '2026-12-01')
})

it('encerra a sessão expirada', async () => {
  const onSessionExpired = vi.fn()
  const query = vi.fn<MonthlyEquityReader>().mockResolvedValue({ ok: false, code: 'session_expired', message: 'Entre de novo.' })
  render(<MonthlyEquityPanel companyId="empresa" today="2026-12-18" query={query} onSessionExpired={onSessionExpired} />)
  await waitFor(() => expect(onSessionExpired).toHaveBeenCalledWith('Entre de novo.'))
})

it('mostra o total, a variação, as parcelas, a conferência e a evolução do mês', async () => {
  render(panel(reader()))
  expect(await screen.findByText('Passar dinheiro para a reserva não muda o patrimônio.')).toBeVisible()
  expect(card().getByText(/R\$\s3\.800,00/)).toBeVisible()
  expect(card().getByText(/No mês: \+R\$\s400,00/)).toBeVisible()
  expect(card().getByText('Até hoje, 18/12/2026')).toBeVisible()
  expect(row('Dinheiro disponível').getByText(/R\$\s2\.700,00/)).toBeVisible()
  expect(row('Reservas').getByText(/R\$\s300,00/)).toBeVisible()
  expect(row('A pagar').getByText(/R\$\s40,00/)).toBeVisible()
  expect(row('Sinais de reserva').getByText(/R\$\s60,00/)).toBeVisible()
  expect(row('Resultado do mês').getByText(/R\$\s150,00/)).toBeVisible()
  expect(row('Aportes').getByText(/R\$\s300,00/)).toBeVisible()
  expect(screen.getByText(/A conta fecha/)).toBeVisible()
  const bars = within(screen.getByRole('list', { name: 'Patrimônio nos últimos 12 meses' })).getAllByRole('listitem')
  expect(bars).toHaveLength(2)
  expect(bars[0]).toHaveTextContent(/nov.*2026.*R\$\s3\.400,00/i)

  fireEvent.change(screen.getByLabelText('Mês'), { target: { value: '2026-11' } })
  expect(card().getByText(/R\$\s3\.400,00/)).toBeVisible()
  expect(screen.getByText('Não há mês anterior para comparar.')).toBeVisible()
})

it('mostra como aviso a diferença que não tem explicação e lista as explicadas', async () => {
  render(panel(reader([{
    ...december, unexplainedCents: '-2500',
    explained: { retainedDepositsCents: '6000', pendingRefundsCents: '0', prepaidCents: '0' },
  }])))
  expect(await screen.findByRole('note')).toHaveTextContent(/Diferença sem explicação: -R\$\s25,00/)
  expect(within(screen.getByRole('list', { name: 'Diferenças explicadas' })).getByRole('listitem'))
    .toHaveTextContent(/Sinais de reserva que ficaram com você: \+R\$\s60,00/)
  expect(screen.queryByText(/A conta fecha/)).not.toBeInTheDocument()
})

it('sem cobertura mostra as parcelas e o aviso, sem inventar o total', async () => {
  render(panel(reader([{
    ...december, stockCents: null, equityCents: null, changeCents: null, unexplainedCents: null,
    gaps: { ...december.gaps, unknownCostUnits: 1 },
  }])))
  expect(await screen.findByRole('note')).toHaveTextContent('Há peça em estoque sem custo informado (1).')
  expect(card().getByText('Total incompleto')).toBeVisible()
  expect(row('Estoque pelo custo').getByText('Não calculado')).toBeVisible()
  expect(row('Dinheiro disponível').getByText(/R\$\s2\.700,00/)).toBeVisible()
  expect(screen.queryByText(/A conta fecha/)).not.toBeInTheDocument()
})

it('deixa vazio o mês anterior ao corte e explica a falta de saldo inicial', async () => {
  const query = reader([{ month: '2026-12-01', status: 'no_opening' }], null)
  const { unmount } = render(panel(query))
  expect(await screen.findByText(/Confirme o saldo inicial/)).toBeVisible()
  unmount()

  render(panel(reader([{ month: '2026-10-01', status: 'before_cutoff' }, november, december])))
  fireEvent.change(await screen.findByLabelText('Mês'), { target: { value: '2026-10' } })
  expect(screen.getByText('Antes de 18/11/2026 não há histórico.')).toBeVisible()
  expect(screen.queryByRole('group', { name: 'Patrimônio líquido' })).not.toBeInTheDocument()
})

it('mostra a evolução anual por ano escolhido', async () => {
  render(<MonthlyEquityPanel companyId="empresa" today="2027-02-10" query={reader([
    december, valuedMonth('2027-01-01', { equityCents: '390000' }),
    valuedMonth('2027-02-01', { equityCents: '410000', asOfDate: '2027-02-10' }),
  ], '2026-11-18', '2027-02-10')} />)
  await userEvent.selectOptions(await screen.findByLabelText('Ver por'), 'year')
  expect(card().getByText(/R\$\s4\.100,00/)).toBeVisible()
  expect(card().getByText(/No ano: \+R\$\s300,00/)).toBeVisible()
  expect(within(screen.getByRole('list', { name: 'Patrimônio por ano' })).getAllByRole('listitem')).toHaveLength(2)
  await userEvent.selectOptions(screen.getByLabelText('Ano'), '2026')
  expect(card().getByText(/R\$\s3\.800,00/)).toBeVisible()
})
