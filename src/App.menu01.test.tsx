import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { App } from './App'
import type { AuthService } from './auth/types'

vi.mock('./components/inventory/InventorySection', () => ({ InventorySection: () => <h1>Tela de estoque</h1> }))
vi.mock('./components/sales/SalesSection', () => ({ SalesSection: () => <h1>Tela de vendas</h1> }))
vi.mock('./components/reservations/ReservationsSection', () => ({ ReservationsSection: () => <h1>Tela de reservas</h1> }))
vi.mock('./components/exchanges/ExchangesSection', () => ({ ExchangesSection: () => <h1>Tela de trocas</h1> }))
vi.mock('./components/alerts/StockAlertsSection', () => ({ StockAlertsSection: () => <h1>Tela de alertas</h1> }))

const service: AuthService = {
  getSessionUser: async () => ({ id: 'menu-user', email: 'menu@example.invalid' }),
  getAuthorizedCompany: async () => ({
    status: 'authorized',
    company: { companyId: 'menu-company', companyName: 'Loja Menu', role: 'owner', timezone: 'America/Sao_Paulo' },
  }),
  subscribe: () => () => undefined,
  signInWithPassword: vi.fn(),
  requestPasswordReset: vi.fn(),
  completeRecovery: vi.fn(),
  updatePassword: vi.fn(),
  signOutLocal: vi.fn(),
  rejectPublicSignUp: () => { throw new Error('Cadastro desabilitado.') },
}

async function renderApp() {
  const user = userEvent.setup()
  render(<App authServiceOverride={service} inventoryServiceOverride={null} />)
  const main = await screen.findByRole('navigation', { name: 'Navegação principal' })
  return { user, main: within(main), bottom: within(screen.getByRole('navigation', { name: 'Navegação inferior' })) }
}

describe('App · menu enxuto (MENU-01)', () => {
  it('mostra sete itens no menu lateral, na ordem, e cinco botões na barra do celular', async () => {
    const { main, bottom } = await renderApp()
    expect(main.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Início',
      'Estoque',
      'Aquisições',
      'Vendas',
      'Financeiro',
      'Inteligência',
      'Importação',
    ])
    expect(bottom.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Início',
      'Estoque',
      'Vendas',
      'Financeiro',
      'Mais',
    ])
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
  })

  it('Vendas abre com as abas Vendas, Reservas e Trocas, cada uma com a tela de hoje', async () => {
    const { user, main } = await renderApp()
    await user.click(main.getByRole('button', { name: 'Vendas' }))
    expect(await screen.findByRole('heading', { name: 'Tela de vendas' })).toBeVisible()

    const tablist = screen.getByRole('tablist', { name: 'Telas de vendas' })
    expect(within(tablist).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Vendas', 'Reservas', 'Trocas'])
    expect(screen.getByRole('tab', { name: 'Vendas' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', screen.getByRole('tab', { name: 'Vendas' }).id)

    await user.click(screen.getByRole('tab', { name: 'Reservas' }))
    expect(await screen.findByRole('heading', { name: 'Tela de reservas' })).toBeVisible()
    expect(screen.getByRole('tab', { name: 'Reservas' })).toHaveAttribute('aria-selected', 'true')
    expect(main.getByRole('button', { name: 'Vendas' })).toHaveAttribute('aria-current', 'page')

    await user.click(screen.getByRole('tab', { name: 'Trocas' }))
    expect(await screen.findByRole('heading', { name: 'Tela de trocas' })).toBeVisible()
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', screen.getByRole('tab', { name: 'Trocas' }).id)
  })

  it('as setas trocam de aba em Vendas e mantêm o foco na faixa', async () => {
    const { user, main } = await renderApp()
    await user.click(main.getByRole('button', { name: 'Vendas' }))
    await screen.findByRole('heading', { name: 'Tela de vendas' })
    screen.getByRole('tab', { name: 'Vendas' }).focus()
    await user.keyboard('{ArrowRight}')
    expect(await screen.findByRole('heading', { name: 'Tela de reservas' })).toBeVisible()
    expect(screen.getByRole('tab', { name: 'Reservas' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(await screen.findByRole('heading', { name: 'Tela de trocas' })).toBeVisible()
    expect(screen.getByRole('tab', { name: 'Trocas' })).toHaveFocus()
  })

  it('Estoque abre com as abas Estoque e Alertas; o menu continua em Estoque na aba Alertas', async () => {
    const { user, main, bottom } = await renderApp()
    await user.click(main.getByRole('button', { name: 'Estoque' }))
    expect(await screen.findByRole('heading', { name: 'Tela de estoque' })).toBeVisible()
    const tablist = screen.getByRole('tablist', { name: 'Telas de estoque' })
    expect(within(tablist).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Estoque', 'Alertas'])

    await user.click(screen.getByRole('tab', { name: 'Alertas' }))
    // Sem serviço de alertas neste teste, a tela informa a indisponibilidade: a aba abriu a tela certa.
    expect(await screen.findByRole('alert')).toHaveTextContent('Os alertas de estoque não estão disponíveis')
    expect(screen.getByRole('tab', { name: 'Alertas' })).toHaveAttribute('aria-selected', 'true')
    expect(main.getByRole('button', { name: 'Estoque' })).toHaveAttribute('aria-current', 'page')
    expect(bottom.getByRole('button', { name: 'Estoque' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('heading', { name: 'Tela de estoque' })).not.toBeInTheDocument()

    // Clicar no item do menu volta à tela principal do item.
    await user.click(main.getByRole('button', { name: 'Estoque' }))
    expect(await screen.findByRole('heading', { name: 'Tela de estoque' })).toBeVisible()
    expect(screen.getByRole('tab', { name: 'Estoque' })).toHaveAttribute('aria-selected', 'true')
  })

  it('Aquisições, Inteligência e Importação ficam no Mais e não têm abas', async () => {
    const { bottom } = await renderApp()
    const more = within(document.getElementById('mobile-more')!)
    expect(more.getAllByRole('button', { hidden: true }).map((button) => button.textContent)).toEqual([
      'Fechar',
      'Aquisições',
      'Inteligência',
      'Importação',
    ])
    expect(bottom.queryByRole('button', { name: 'Aquisições' })).not.toBeInTheDocument()
  })
})
