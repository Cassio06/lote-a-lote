import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { emptyMonth } from '../../finance/incomeStatement'
import type { IncomeStatementMonth, IncomeStatementReader } from '../../finance/incomeStatement'
import { shiftMonth } from '../../finance/expenses'
import { IncomeStatementPanel } from './IncomeStatementPanel'

/** Todos os meses pedidos vêm vazios, salvo os informados. */
function reader(changes: Record<string, Partial<IncomeStatementMonth>> = {}) {
  return vi.fn<IncomeStatementReader>(async (companyId, from, to) => {
    const months: IncomeStatementMonth[] = []
    for (let month = from; month <= to; month = shiftMonth(month.slice(0, 7), 1)) {
      months.push({ ...emptyMonth(month), ...changes[month] })
    }
    return { ok: true, data: { companyId, months } }
  })
}

const sold = (gross: string, net: string, cogs: string, result: string): Partial<IncomeStatementMonth> => ({
  grossCents: gross, netRevenueCents: net, cogsCents: cogs,
  grossProfitCents: String(BigInt(net) - BigInt(cogs)), resultCents: result,
})

const panel = (query: IncomeStatementReader) =>
  <IncomeStatementPanel companyId="empresa" today="2026-12-18" query={query} />

const line = (name: string) => within(screen.getByRole('listitem', { name }))

it('avisa que está calculando', () => {
  render(panel(vi.fn<IncomeStatementReader>(() => new Promise(() => {}))))
  expect(screen.getByRole('status')).toHaveTextContent('Calculando o resultado…')
})

it('mostra o erro e tenta de novo', async () => {
  const query = reader()
  query.mockResolvedValueOnce({ ok: false, code: 'network', message: 'Não foi possível calcular o resultado.' })
  render(panel(query))
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível calcular o resultado.')
  await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
  expect(await screen.findByText('Nenhuma venda ou despesa neste período.')).toBeVisible()
  expect(query).toHaveBeenCalledTimes(2)
})

it('encerra a sessão expirada', async () => {
  const onSessionExpired = vi.fn()
  const query = vi.fn<IncomeStatementReader>().mockResolvedValue({ ok: false, code: 'session_expired', message: 'Entre de novo.' })
  render(<IncomeStatementPanel companyId="empresa" today="2026-12-18" query={query} onSessionExpired={onSessionExpired} />)
  await waitFor(() => expect(onSessionExpired).toHaveBeenCalledWith('Entre de novo.'))
})

it('mostra o estado vazio sem linhas zeradas', async () => {
  const query = reader()
  render(panel(query))
  expect(await screen.findByText('Nenhuma venda ou despesa neste período.')).toBeVisible()
  expect(screen.queryByRole('listitem', { name: 'Receita bruta' })).not.toBeInTheDocument()
  expect(query).toHaveBeenCalledWith('empresa', '2026-01-01', '2026-12-01')
})

it('compara com o mês anterior em reais e percentual, com margens, despesas e avisos', async () => {
  render(panel(reader({
    '2026-11-01': sold('50000', '50000', '30000', '20000'),
    '2026-12-01': {
      ...sold('100000', '95000', '40000', '29000'),
      deductionsCents: '5000', feesCents: '3200', taxesCents: '8500', accountantCents: '9000',
      otherCents: '600', otherByCategory: { marketing: '600' },
      gaps: { ...emptyMonth('').gaps, unknownCostUnits: 1 },
    },
  })))
  expect(await screen.findByRole('listitem', { name: 'Resultado do mês' })).toBeVisible()
  expect(line('Resultado do mês').getByText('R$ 290,00')).toBeVisible()
  expect(line('Resultado do mês').getByText(/Antes: R\$\s200,00 · Diferença: \+R\$\s90,00 \(\+45%\)/)).toBeVisible()
  expect(line('Receita bruta').getByText('R$ 1.000,00')).toBeVisible()
  expect(line('Cancelamentos e descontos').getByText(/sem base para %/)).toBeVisible()
  expect(screen.getByText('Comparado com novembro de 2026.')).toBeVisible()
  expect(screen.getByText('57,9%')).toBeVisible()
  expect(screen.getByText('30,5%')).toBeVisible()
  const top = within(screen.getByRole('list', { name: 'Maiores despesas' })).getAllByRole('listitem')
  expect(top.map(item => item.textContent)).toEqual([
    expect.stringContaining('Contador e banco'), expect.stringContaining('Impostos'),
    expect.stringContaining('Taxas de pagamento'),
  ])
  expect(screen.getByText('Venda sem custo alocado (1): o lucro pode estar maior que o real.')).toBeVisible()
  expect(screen.queryByRole('listitem', { name: 'Perdas de estoque' })).not.toBeInTheDocument()
  expect(within(screen.getByRole('list', { name: 'Últimos 12 meses' })).getAllByRole('listitem')).toHaveLength(12)
})

const duplicateWarning = 'Taxa ou frete lançado na venda e também como despesa? Confira para não contar duas vezes.'

it('avisa em cada linha com encargos nas duas origens e mantém os valores', async () => {
  render(panel(reader({
    '2026-12-01': {
      feesCents: '300', freightCents: '700', resultCents: '9000',
      generalCharges: { feesCents: '100', freightCents: '500' },
    },
  })))
  await screen.findByRole('listitem', { name: 'Resultado do mês' })
  expect(line('Taxas de pagamento').getByText(duplicateWarning)).toBeVisible()
  expect(line('Fretes').getByText(duplicateWarning)).toBeVisible()
  expect(line('Taxas de pagamento').getByText('R$ 3,00')).toBeVisible()
  expect(line('Fretes').getByText('R$ 7,00')).toBeVisible()
  expect(line('Resultado do mês').getByText('R$ 90,00')).toBeVisible()
})

it('não avisa no ano quando as duas origens aparecem só em meses diferentes', async () => {
  render(panel(reader({
    '2026-01-01': { feesCents: '300' },
    '2026-02-01': {
      feesCents: '200', generalCharges: { feesCents: '200', freightCents: '0' },
    },
  })))
  await screen.findByText('Nenhuma venda ou despesa neste período.')
  await userEvent.selectOptions(screen.getByLabelText('Ver por'), 'year')
  await userEvent.click(screen.getByRole('button', { name: 'Consultar' }))
  expect(await screen.findByRole('listitem', { name: 'Resultado do ano' })).toBeVisible()
  expect(screen.queryByText(duplicateWarning)).not.toBeInTheDocument()
})

it('soma o ano e compara com os mesmos meses do ano anterior', async () => {
  const user = userEvent.setup()
  const query = reader({
    '2025-03-01': sold('10000', '10000', '4000', '6000'),
    '2026-01-01': sold('10000', '10000', '4000', '6000'),
    '2026-02-01': { ...sold('20000', '20000', '8000', '11000'), inventoryLossCents: '1000' },
  })
  render(panel(query))
  await screen.findByText('Nenhuma venda ou despesa neste período.')
  await user.selectOptions(screen.getByLabelText('Ver por'), 'year')
  await user.click(screen.getByRole('button', { name: 'Consultar' }))
  await waitFor(() => expect(query).toHaveBeenLastCalledWith('empresa', '2025-01-01', '2026-12-01'))
  expect(await screen.findByRole('listitem', { name: 'Resultado do ano' })).toBeVisible()
  expect(line('Resultado do ano').getByText('R$ 170,00')).toBeVisible()
  expect(line('Resultado do ano').getByText(/\+R\$\s110,00/)).toBeVisible()
  expect(line('Perdas de estoque').getByText('R$ 10,00')).toBeVisible()
  expect(screen.getByText('Comparado com janeiro a dezembro de 2025.')).toBeVisible()
})

it('usa controles de toque com 44 px', async () => {
  render(panel(reader()))
  await screen.findByText('Nenhuma venda ou despesa neste período.')
  for (const control of [screen.getByLabelText('Ver por'), screen.getByLabelText('Mês'),
    screen.getByRole('button', { name: 'Consultar' })]) {
    expect(control).toHaveClass('min-h-11')
  }
})
