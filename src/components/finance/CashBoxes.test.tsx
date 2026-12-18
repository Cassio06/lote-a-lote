import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type { BoxStatement } from '../../finance/cashBoxes'
import type { FinanceService } from '../../finance/types'
import { CashBoxes } from './CashBoxes'

const totals = { recommended: '701', received: '2000', saved: '100', used: '0' }
const statement: BoxStatement = {
  companyId: 'company',
  month: '2026-12',
  balances: { free: '1500', tax_reserve: '100', warranty_reserve: '0', emergency_reserve: '0', available_profit: '0' },
  basisPoints: 400,
  januaryRate: 400,
  period: totals,
  year: totals,
  missing: '601',
  events: [],
}

function show(data = statement) {
  const controller = { submitBox: vi.fn(async () => {}), expireSession: vi.fn() }
  const query = vi.fn<NonNullable<FinanceService['queryCashBoxes']>>(async (_company, month) =>
    ({ ok: true, data: { ...data, month } }))
  const user = userEvent.setup()
  render(<CashBoxes companyId="company" today="2026-12-17" controller={controller}
    locked={false} query={query} revision="0" />)
  return { user, controller, query }
}

it('preenche a transferência com o valor que falta no ano', async () => {
  const { user, controller } = show()
  await user.click(await screen.findByRole('button', { name: 'Guardar o que falta' }))
  const form = within(screen.getByRole('form', { name: 'Mover dinheiro' }))
  expect(form.getByLabelText('Origem')).toHaveValue('free')
  expect(form.getByLabelText('Destino')).toHaveValue('tax_reserve')
  expect(form.getByLabelText('Valor (R$)')).toHaveValue('6,01')
  await user.click(form.getByRole('button', { name: 'Confirmar movimento' }))
  expect(controller.submitBox).toHaveBeenCalledWith(expect.objectContaining({
    companyId: 'company',
    change: { kind: 'transfer', source: 'free', target: 'tax_reserve', amountCents: 601,
      reason: null, effectiveDate: '2026-12-17' },
  }))
})

it('consulta o mês anterior e oferece o percentual inicial quando não há vigência', async () => {
  const none = { ...totals, recommended: null }
  const { user, query, controller } = show({
    ...statement, basisPoints: null, januaryRate: null, period: none, year: none, missing: '0',
  })
  await screen.findByText('Sem percentual definido para este mês.')
  await user.click(screen.getByRole('button', { name: 'Mês anterior das caixinhas' }))
  expect(query).toHaveBeenLastCalledWith('company', '2026-11')
  await user.click(await screen.findByRole('button', { name: 'Começar com 4% em janeiro de 2027' }))
  const form = within(screen.getByRole('form', { name: 'Percentual da reserva' }))
  expect(form.getByLabelText('Percentual (%)')).toHaveValue('4')
  expect(form.getByLabelText('A partir de')).toHaveValue('2027-01')
  await user.click(form.getByRole('button', { name: 'Salvar percentual' }))
  expect(controller.submitBox).toHaveBeenCalledWith(expect.objectContaining({
    change: { kind: 'rate', basisPoints: 400, startMonth: '2027-01' },
  }))
})

it('avisa sobre caixa livre negativo e limita o uso à saída de uma caixinha para o Caixa livre', async () => {
  const { user, controller } = show({ ...statement, balances: { ...statement.balances, free: '-1' } })
  expect(await screen.findByRole('alert')).toHaveTextContent('As caixinhas somam mais que o dinheiro em caixa.')
  await user.click(screen.getByRole('button', { name: 'Mover dinheiro' }))
  expect(screen.getByRole('heading', { name: 'Mover dinheiro' })).toHaveFocus()
  const form = within(screen.getByRole('form', { name: 'Mover dinheiro' }))
  await user.selectOptions(form.getByLabelText('Tipo de movimento'), 'use')
  expect(form.getByLabelText('Origem')).toHaveValue('tax_reserve')
  expect(form.getByLabelText('Destino')).toHaveValue('free')
  expect(form.getByLabelText('Destino')).toBeDisabled()
  await user.type(form.getByLabelText('Valor (R$)'), '1,00')
  await user.click(form.getByRole('button', { name: 'Confirmar movimento' }))
  expect(controller.submitBox).toHaveBeenCalledWith(expect.objectContaining({
    change: expect.objectContaining({ kind: 'use', source: 'tax_reserve', target: 'free', amountCents: 100 }),
  }))
})
