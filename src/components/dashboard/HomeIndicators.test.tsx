import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type { BoxStatement } from '../../finance/cashBoxes'
import type { FiscalRevenue } from '../../finance/fiscalRevenue'
import type { FinanceService } from '../../finance/types'
import { HomeIndicators } from './HomeIndicators'
import type { HomeStockFeed } from './homeIndicatorsModel'

const totals = { recommended: '1000', received: '25000', saved: '400', used: '0' }
const boxes = (over: Partial<BoxStatement> = {}): BoxStatement => ({
  companyId: 'empresa', month: '2026-12',
  hasConfirmedOpeningCash: true,
  balances: { free: '120000', tax_reserve: '40000', warranty_reserve: '0', emergency_reserve: '0', available_profit: '0' },
  basisPoints: 400, januaryRate: 400, period: totals, year: totals, missing: '60000', events: [], ...over,
})
const fiscal = (over: Partial<FiscalRevenue> = {}): FiscalRevenue => ({
  companyId: 'empresa', year: 2026, businessDate: '2026-12-17', regime: 'mei', startsOn: '2026-01-01',
  configuredLimitCents: '8100000', toleranceBasisPoints: 2000, revenueCents: '3037500', limitCents: '8100000',
  ceilingCents: '9720000', remainingCents: '5062500', usedBasisPoints: '3750', warning: 'normal', nearCeiling: false,
  forecastMonth: null, ceilingForecastMonth: null, months: [], ...over,
})
const costCapital = (over: object = {}) => ({ itemCount: 12, knownItemCount: 12, unknownItemCount: 0, declaredZeroItemCount: 0,
  coverageStatus: 'complete', coverageBasisPoints: 10000, completeTotalCents: 345000n, knownSubtotalCents: 345000n, ...over })
const feed = (over: object = {}, retry = vi.fn()): HomeStockFeed => ({ companyId: 'empresa', status: 'ready',
  stock: { physicalUnitCount: 12, costCapital: costCapital(), ...over }, retry }) as HomeStockFeed

function show(props: Partial<Parameters<typeof HomeIndicators>[0]> = {}) {
  const onOpen = vi.fn()
  const onSessionExpired = vi.fn()
  const queryCashBoxes = vi.fn<NonNullable<FinanceService['queryCashBoxes']>>(async () => ({ ok: true, data: boxes() }))
  const queryFiscalRevenue = vi.fn<NonNullable<FinanceService['queryFiscalRevenue']>>(async () => ({ ok: true, data: fiscal() }))
  render(<HomeIndicators companyId="empresa" timezone="America/Sao_Paulo" queryCashBoxes={queryCashBoxes}
    queryFiscalRevenue={queryFiscalRevenue} stockFeed={feed()} onOpen={onOpen}
    onSessionExpired={onSessionExpired} {...props} />)
  return { onOpen, onSessionExpired, queryCashBoxes, queryFiscalRevenue }
}

const link = (name: RegExp) => screen.findByRole('link', { name })

it('mostra os quatro cartões com os números das leituras existentes', async () => {
  show()
  const caixa = await link(/^Caixa:/)
  expect(caixa).toHaveAccessibleName(/Caixa: R\$\s1\.600,00\. Livre: R\$\s1\.200,00\. Abrir Financeiro/)
  expect(await link(/^Estoque:/)).toHaveAccessibleName(/R\$\s3\.450,00\. 12 peças\. Abrir Estoque/)
  expect(await link(/^Reserva de imposto:/)).toHaveAccessibleName(/R\$\s400,00\. Falta guardar: R\$\s600,00/)
  expect(await link(/^Limite do MEI:/)).toHaveAccessibleName(/37,5% usado\. Resta R\$\s50\.625,00/)
  expect(screen.getByRole('region', { name: 'Indicadores da empresa' })).toBeInTheDocument()
})

it('omite "Livre" quando não há dinheiro em caixinhas', async () => {
  show({ queryCashBoxes: async () => ({ ok: true, data: boxes({ balances: { free: '5000', tax_reserve: '0',
    warranty_reserve: '0', emergency_reserve: '0', available_profit: '0' } }) }) })
  const caixa = await link(/^Caixa:/)
  expect(caixa).not.toHaveAccessibleName(/Livre/)
})

it('exibe a ressalva em vez do total dos movimentos quando falta saldo inicial conferido', async () => {
  show({ queryCashBoxes: async () => ({ ok: true, data: { ...boxes(), hasConfirmedOpeningCash: false } }) })
  const caixa = await link(/^Caixa:/)
  expect(caixa).toHaveTextContent('Sem saldo inicial conferido, esse total não é o saldo do banco.')
  expect(caixa).not.toHaveTextContent(/R\$/)
  expect(await link(/^Reserva de imposto:/)).toHaveTextContent(/R\$/)
})

it('mostra a falha do custo e permite tentar de novo mesmo com a contagem disponível', async () => {
  const retry = vi.fn()
  show({ stockFeed: feed({ costCapital: null }, retry) })
  expect(screen.getByText('Custo indisponível agora')).toBeInTheDocument()
  expect(screen.getByText('12 peças')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  expect(retry).toHaveBeenCalledOnce()
})

it('pede a configuração quando faltam percentual da reserva e limite do MEI', async () => {
  show({
    queryCashBoxes: async () => ({ ok: true, data: boxes({ basisPoints: null, januaryRate: null }) }),
    queryFiscalRevenue: async () => ({ ok: true, data: fiscal({ regime: null, limitCents: null, remainingCents: null, usedBasisPoints: null }) }),
  })
  expect(await link(/^Reserva de imposto: Configure a reserva/)).toHaveAttribute('href', '#financeiro')
  expect(await link(/^Limite do MEI: Configure o limite/)).toHaveAttribute('href', '#financeiro')
})

it('trata a leitura vazia do limite como não configurado', async () => {
  show({ queryFiscalRevenue: async () => ({ ok: true, data: null }) })
  expect(await link(/^Limite do MEI: Configure o limite/)).toBeInTheDocument()
})

it('a cor do limite segue a faixa de aviso e o texto diz a faixa', async () => {
  show({ queryFiscalRevenue: async () => ({ ok: true, data: fiscal({ warning: 'near', usedBasisPoints: '9200', remainingCents: '648000' }) }) })
  const card = await link(/^Limite do MEI:/)
  expect(card).toHaveAccessibleName(/92% usado\. Perto do limite · Resta/)
  expect(card).toHaveClass('bg-[var(--hm-attention-soft)]')
})

it('limite atingido usa a cor de risco', async () => {
  show({ queryFiscalRevenue: async () => ({ ok: true, data: fiscal({ warning: 'reached', usedBasisPoints: '10100', remainingCents: '0' }) }) })
  const card = await link(/^Limite do MEI:/)
  expect(card).toHaveAccessibleName(/Limite atingido/)
  expect(card).toHaveClass('bg-[var(--hm-risk-soft)]')
})

it('estoque com custo parcial mostra o mínimo conhecido e quantas peças estão sem custo', async () => {
  show({ stockFeed: feed({ costCapital: costCapital({ knownItemCount: 10, unknownItemCount: 2, coverageStatus: 'partial',
    coverageBasisPoints: 8333, completeTotalCents: null, knownSubtotalCents: 300000n }) }) })
  expect(await link(/^Estoque:/)).toHaveAccessibleName(/R\$\s3\.000,00\. 12 peças · 2 sem custo\. Valor parcial/)
})

it('só o cartão que falhou mostra o erro e tenta de novo sozinho', async () => {
  const user = userEvent.setup()
  const queryFiscalRevenue = vi.fn<NonNullable<FinanceService['queryFiscalRevenue']>>()
    .mockResolvedValueOnce({ ok: false, code: 'network', message: 'x' })
    .mockResolvedValue({ ok: true, data: fiscal() })
  const { queryCashBoxes } = show({ queryFiscalRevenue })
  const failed = await screen.findByRole('group', { name: 'Limite do MEI' })
  expect(await within(failed).findByRole('alert')).toHaveTextContent('Não foi possível carregar')
  expect(await link(/^Caixa:/)).toBeInTheDocument()
  expect(await link(/^Estoque:/)).toBeInTheDocument()
  expect(screen.queryAllByRole('alert')).toHaveLength(1)
  await user.click(within(failed).getByRole('button', { name: 'Tentar de novo' }))
  expect(await link(/^Limite do MEI:/)).toBeInTheDocument()
  expect(queryFiscalRevenue).toHaveBeenCalledTimes(2)
  expect(queryCashBoxes).toHaveBeenCalledTimes(1)
})

it('falha das caixinhas afeta Caixa e Reserva, que usam a mesma leitura, e não os outros', async () => {
  show({ queryCashBoxes: async () => { throw new Error('rede') } })
  expect(await screen.findAllByRole('alert')).toHaveLength(2)
  expect(await link(/^Estoque:/)).toBeInTheDocument()
  expect(await link(/^Limite do MEI:/)).toBeInTheDocument()
})

it('sessão expirada segue o fluxo do app', async () => {
  const { onSessionExpired } = show({ queryFiscalRevenue: async () => ({ ok: false, code: 'session_expired', message: 'x' }) })
  await link(/^Caixa:/)
  expect(onSessionExpired).toHaveBeenCalledTimes(1)
})

it('cada cartão abre a tela onde o número é explicado', async () => {
  const user = userEvent.setup()
  const { onOpen } = show()
  await user.click(await link(/^Caixa:/))
  await user.click(await link(/^Estoque:/))
  await user.click(await link(/^Reserva de imposto:/))
  await user.click(await link(/^Limite do MEI:/))
  expect(onOpen.mock.calls.map(([target]) => target)).toEqual(['cash', 'stock', 'taxReserve', 'meiLimit'])
  expect(await link(/^Estoque:/)).toHaveAttribute('href', '#estoque')
})

it('o cartão de estoque carrega e falha com o Painel, e tenta de novo pelo Painel', async () => {
  const user = userEvent.setup()
  const retry = vi.fn()
  const { rerender } = render(<HomeIndicators companyId="empresa" stockFeed={{ companyId: 'empresa', status: 'loading' }}
    onOpen={vi.fn()} onSessionExpired={vi.fn()} />)
  expect(screen.getByRole('group', { name: 'Estoque' })).toHaveAttribute('aria-busy', 'true')
  rerender(<HomeIndicators companyId="empresa" stockFeed={{ companyId: 'empresa', status: 'error', retry }}
    onOpen={vi.fn()} onSessionExpired={vi.fn()} />)
  expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível carregar')
  await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  expect(retry).toHaveBeenCalledTimes(1)
  rerender(<HomeIndicators companyId="outra" stockFeed={feed()} onOpen={vi.fn()} onSessionExpired={vi.fn()} />)
  expect(screen.getByRole('group', { name: 'Estoque' })).toHaveAttribute('aria-busy', 'true')
})

it('não mostra cartões sem leitura disponível', () => {
  const { container } = render(<HomeIndicators companyId="empresa" onOpen={vi.fn()} onSessionExpired={vi.fn()} />)
  expect(container).toBeEmptyDOMElement()
})
