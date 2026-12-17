import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type { FinanceService } from '../../finance/types'
import type { FiscalRevenue } from '../../finance/fiscalRevenue'
import { FiscalHomeNotice } from '../dashboard/FiscalHomeNotice'
import { FiscalRevenuePanel } from './FiscalRevenuePanel'
import type { PendingFinanceController } from './pendingFinanceController'

const data: FiscalRevenue = {
  companyId: 'empresa', year: 2026, businessDate: '2026-09-15', regime: 'mei', startsOn: '2026-07-01',
  configuredLimitCents: '200000', limitCents: '100000', toleranceBasisPoints: 2000,
  ceilingCents: '120000', remainingCents: '30000', usedBasisPoints: '7000', revenueCents: '70000',
  warning: 'attention', nearCeiling: false, forecastMonth: '2026-10', ceilingForecastMonth: '2026-11',
  months: [{ month: '2026-09', revenueCents: '70000' }],
}
const query = (overrides: Partial<FiscalRevenue> = {}) =>
  vi.fn<NonNullable<FinanceService['queryFiscalRevenue']>>(async () => ({ ok: true, data: { ...data, ...overrides } }))
const controller = {
  submitFiscalSettings: vi.fn(), expireSession: vi.fn(), getSnapshot: vi.fn(),
} satisfies Pick<PendingFinanceController,'submitFiscalSettings' | 'expireSession' | 'getSnapshot'>

it.each([
  ['normal', '6999', false, null],
  ['attention', '7000', false, 'Atenção'],
  ['near', '8500', false, 'Perto do limite'],
  ['reached', '10000', false, 'Limite atingido.'],
  ['reached', '11401', true, 'Mais de 95% do teto'],
] as const)('exibe faixa %s com %s pontos-base', async (warning, points, nearCeiling, message) => {
  render(<FiscalRevenuePanel companyId="empresa" controller={controller} locked={false} focusOnMount={false}
    query={query({ warning, usedBasisPoints: points, nearCeiling })} revision={0} />)
  expect(await screen.findByText('Limite proporcional')).toBeVisible()
  if (message) expect(screen.getByText(message, { exact: false })).toBeVisible()
  else expect(screen.queryByText(/Atenção|Perto do limite|Limite atingido/)).not.toBeInTheDocument()
  expect(screen.getByText('outubro')).toBeVisible()
  expect(screen.queryByRole('alert') !== null).toBe(nearCeiling)
})

it('exibe o atalho de MEI e consulta o ano escolhido', async () => {
  const load = query({ regime: null, startsOn: null, configuredLimitCents: null, limitCents: null })
  const user = userEvent.setup()
  render(<FiscalRevenuePanel companyId="empresa" controller={controller} locked={false} focusOnMount={false}
    query={load} revision={0} />)
  await user.click(await screen.findByRole('button', { name: 'MEI desde 01/01/2027' }))
  expect(screen.getByLabelText('Início do regime')).toHaveValue('2027-01-01')
  await user.click(screen.getByRole('button', { name: 'Ano anterior' }))
  expect(load).toHaveBeenLastCalledWith('empresa', 2025)
})

it('omite a linha do Início abaixo de 70% e vincula o aviso ao Financeiro a partir de 70%', async () => {
  const onOpen = vi.fn()
  const below = query({ warning: 'normal', usedBasisPoints: '6999' })
  const view = render(<FiscalHomeNotice key="below" companyId="empresa" query={below}
    onOpen={onOpen} onSessionExpired={vi.fn()} />)
  await below.mock.results[0]?.value
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
  view.rerender(<FiscalHomeNotice key="at" companyId="empresa" query={query()}
    onOpen={onOpen} onSessionExpired={vi.fn()} />)
  const notice = await screen.findByRole('link', { name: 'Limite do MEI: 70% usado. Previsão de atingir em outubro.' })
  expect(notice).toHaveAttribute('href', '#fiscal-revenue')
  await userEvent.click(notice)
  expect(onOpen).toHaveBeenCalledOnce()
})
