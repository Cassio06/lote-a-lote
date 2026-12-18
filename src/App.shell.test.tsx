import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { AppErrorBoundary } from './app/AppErrorBoundary'
import type { AuthService } from './auth/types'

const failures = vi.hoisted(() => ({ inventory: true }))

vi.mock('./components/inventory/InventorySection', () => ({
  InventorySection: () => {
    if (failures.inventory) throw new Error('Erro de teste')
    return <h1>Estoque recuperado</h1>
  },
}))

vi.mock('./components/sales/SalesSection', () => {
  throw new TypeError('Failed to fetch dynamically imported module')
})

const service: AuthService = {
  getSessionUser: async () => ({ id: 'shell-user', email: 'shell@example.invalid' }),
  getAuthorizedCompany: async () => ({
    status: 'authorized',
    company: { companyId: 'shell-company', companyName: 'Loja Teste', role: 'owner', timezone: 'America/Sao_Paulo' },
  }),
  subscribe: () => () => undefined,
  signInWithPassword: vi.fn(),
  requestPasswordReset: vi.fn(),
  completeRecovery: vi.fn(),
  updatePassword: vi.fn(),
  signOutLocal: vi.fn(),
  rejectPublicSignUp: () => { throw new Error('Cadastro desabilitado.') },
}

describe('Casca do aplicativo', () => {
  it('isola o erro de renderização da seção e permite tentar novamente', async () => {
    const user = userEvent.setup()
    render(<App authServiceOverride={service} />)
    const nav = await screen.findByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(nav).getByRole('button', { name: 'Estoque' }))
    expect(await screen.findByRole('heading', { name: 'Algo deu errado' })).toBeVisible()
    expect(nav).toBeVisible()

    failures.inventory = false
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: 'Estoque recuperado' })).toBeVisible()
  })

  it('oferece recarga manual após falha de chunk e ainda permite trocar de seção', async () => {
    const reload = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location)
    const user = userEvent.setup()
    render(<App authServiceOverride={service} />)
    const nav = await screen.findByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(nav).getByRole('button', { name: 'Vendas' }))

    expect(await screen.findByRole('button', { name: 'Recarregar' })).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('versão atual')
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull()

    // Nunca recarrega sozinho: só quando a pessoa pede, e uma única vez por pedido.
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(reload).not.toHaveBeenCalled()

    await user.click(within(nav).getByRole('button', { name: 'Início' }))
    expect(await screen.findByRole('heading', { name: 'Loja Teste' })).toBeVisible()
    const skip = screen.getByRole('link', { name: 'Pular para o conteúdo' })
    expect(skip).toHaveAttribute('href', '#conteudo-principal')
    expect(screen.getByRole('main')).toHaveAttribute('id', 'conteudo-principal')

    await user.click(within(nav).getByRole('button', { name: 'Vendas' }))
    await user.click(await screen.findByRole('button', { name: 'Recarregar' }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('não afirma que uma gravação falhou nem que foi concluída', async () => {
    const user = userEvent.setup()
    failures.inventory = true
    render(<App authServiceOverride={service} />)
    const nav = await screen.findByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(nav).getByRole('button', { name: 'Estoque' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/confira na lista antes de repetir/)
    expect(alert.textContent).not.toMatch(/não foi (gravad|salv|conclu)|foi (gravad|salv|conclu)|falhou ao (gravar|salvar)/i)
    failures.inventory = false
  })

  it('o Início não repete o menu; todo destino segue no menu e no Mais; Nova vira Nova compra', async () => {
    render(<App authServiceOverride={service} />)
    expect(await screen.findByRole('heading', { name: 'Loja Teste' })).toBeVisible()

    const repeated = /^(Consultar estoque|Ver aquisições|Abrir reservas|Abrir vendas|Abrir trocas|Abrir financeiro|Abrir inteligência|Importar planilhas)$/
    expect(screen.queryAllByRole('button', { name: repeated })).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /^Nova aquisição$/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Nova$/ })).toBeNull()
    expect(screen.getAllByRole('button', { name: /^Nova compra/ }).length).toBeGreaterThan(0)

    const main = within(screen.getByRole('navigation', { name: 'Navegação principal' }))
    const more = within(document.getElementById('mobile-more')!)
    for (const label of ['Início', 'Estoque', 'Aquisições', 'Vendas', 'Financeiro', 'Inteligência', 'Importação']) {
      expect(main.getByRole('button', { name: new RegExp(`^${label}`) })).toBeVisible()
    }
    expect(main.getAllByRole('button')).toHaveLength(7)
    // Reservas, Trocas e Alertas viraram abas: não são mais itens do menu.
    for (const label of ['Reservas', 'Trocas', 'Alertas']) {
      expect(main.queryByRole('button', { name: label })).toBeNull()
    }
    // Barra de baixo: Início, Estoque, Vendas e Financeiro; o resto fica em "Mais".
    for (const label of ['Aquisições', 'Inteligência', 'Importação']) {
      expect(more.getByRole('button', { name: new RegExp(`^${label}`), hidden: true })).toBeInTheDocument()
    }
    expect(more.getAllByRole('button', { hidden: true }).map((button) => button.textContent)).toEqual([
      'Fechar',
      'Aquisições',
      'Inteligência',
      'Importação',
    ])
  })

  it('mostra uma saída para erros fora da seção', () => {
    function Crash(): never { throw new Error('Erro de teste na raiz') }
    render(<AppErrorBoundary><Crash /></AppErrorBoundary>)
    expect(screen.getByRole('alert')).toHaveTextContent('Algo deu errado')
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Recarregar' })).toBeVisible()
  })
})
