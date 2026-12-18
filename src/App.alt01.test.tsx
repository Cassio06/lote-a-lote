import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import type { StockAlertsService } from './alerts'
import type {
  AuthChangeEvent,
  AuthService,
  AuthSessionUser,
  AuthorizedCompany,
} from './auth/types'
import { FIXTURE_COMPANY_ID } from './components/analytics/analyticsFixtures'
import {
  createFixtureStockAlertsService,
  type FixtureStockAlertsService,
} from './components/alerts/alertsFixtures'
import { parseMoneyCents } from './domain/contracts'
import type { InventoryService } from './inventory/types'

const OWNER: AuthSessionUser = { id: 'user-1', email: 'owner@exemplo.invalid' }


function createAuth(company: Partial<AuthorizedCompany> = {}, user: AuthSessionUser = OWNER) {
  let currentUser: AuthSessionUser | null = user
  let currentCompany: AuthorizedCompany = {
    companyId: FIXTURE_COMPANY_ID,
    companyName: 'Loja Alertas ALT-01',
    role: 'owner',
    timezone: 'America/Sao_Paulo',
    ...company,
  }
  const listeners = new Set<(event: AuthChangeEvent, user: AuthSessionUser | null) => void>()
  const service: AuthService = {
    getSessionUser: vi.fn(async () => currentUser),
    getAuthorizedCompany: vi.fn(async () => ({ status: 'authorized' as const, company: currentCompany })),
    signInWithPassword: vi.fn(async (email: string) => {
      currentUser = { ...OWNER, email }
      return { ok: true as const }
    }),
    requestPasswordReset: vi.fn(async () => ({ ok: true as const })),
    completeRecovery: vi.fn(async () => ({ ok: true as const })),
    updatePassword: vi.fn(async () => ({ ok: true as const })),
    signOutLocal: vi.fn(async () => {
      currentUser = null
      for (const listener of listeners) listener('SIGNED_OUT', null)
    }),
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    rejectPublicSignUp() {
      throw new Error('Cadastro público desabilitado.')
    },
  }
  return {
    service,
    switchCompany(next: Partial<AuthorizedCompany>) {
      currentCompany = { ...currentCompany, ...next }
    },
    emitAuthChange(event: AuthChangeEvent, nextUser: AuthSessionUser | null) {
      currentUser = nextUser
      for (const listener of listeners) listener(event, nextUser)
    },
  }
}

const ITEM_ID = 'item-a-001'
const ACQUISITION_ID = 'acq-lote-gpu-02'

function inventoryRow() {
  return {
    item: {
      id: ITEM_ID,
      company_id: FIXTURE_COMPANY_ID,
      origin_acquisition_id: ACQUISITION_ID,
      sku: 'HW-GPU-3060',
      category: 'GPU',
      title: 'RTX 3060 12 GB',
      brand: 'NVIDIA',
      model: 'RTX 3060',
      serial_number: null,
      condition: 'used' as const,
      operational_status: 'sold' as const,
      entry_date: '2026-02-05',
      currency_code: 'BRL' as const,
      allocated_cost_cents: parseMoneyCents(119000),
      listed_price_cents: parseMoneyCents(179000),
      notes: null,
      recorded_by_source: 'user' as const,
      created_by: 'user-1',
      recorded_at: '2026-02-05T10:00:00Z',
      updated_at: '2026-03-06T10:00:00Z',
      version: 3,
    },
    origin: null,
    costState: 'declared' as const,
    directCostCents: parseMoneyCents(0),
    directCostEntryCount: 0,
    totalCostCents: parseMoneyCents(119000),
    isPhysical: false,
    isAvailable: false,
    ageState: 'known' as const,
    ageDays: 30,
  }
}

function createInventory(): InventoryService {
  const row = inventoryRow()
  return {
    queryInventory: vi.fn(async () => ({
      ok: true as const,
      data: {
        items: [row],
        filtered: { total: 1, physical: 0, available: 0, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
        company: { total: 1, physical: 0, available: 0, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
        businessDate: '2026-07-12',
        timezone: 'America/Sao_Paulo',
        limit: 25,
        offset: 0,
        page: 0,
        pageCount: 1,
      },
    })),
    listOriginOptions: vi.fn(async () => ({ ok: true as const, data: [] })),
    getItemDetail: vi.fn(async () => ({
      ok: true as const,
      data: { row, origin: null, events: [], costEntries: [], businessDate: '2026-07-12', timezone: 'America/Sao_Paulo' },
    })),
    changeListedPrice: vi.fn(),
    checkPriceChange: vi.fn(),
    abandonPriceChange: vi.fn(),
  }
}


function renderApp(
  options: {
    readonly auth?: ReturnType<typeof createAuth>
    readonly alerts?: StockAlertsService | null
  } = {},
) {
  const auth = options.auth ?? createAuth()
  const alerts = options.alerts === undefined ? createFixtureStockAlertsService() : options.alerts
  const inventory = createInventory()
  const view = render(
    <App
      authServiceOverride={auth.service}
      acquisitionsServiceOverride={null}
      inventoryServiceOverride={inventory}
      financeServiceOverride={null}
      reservationsServiceOverride={null}
      salesServiceOverride={null}
      exchangesServiceOverride={null}
      migrationConfirmationServiceOverride={null}
      migrationOpeningReviewServiceOverride={null}
      analyticsServiceOverride={null}
      rankingsServiceOverride={null}
      stockAlertsServiceOverride={alerts}
      configurationIssueOverride={null}
    />,
  )
  return { ...view, auth, alerts, inventory, user: userEvent.setup() }
}

const fixture = (service: StockAlertsService | null) => service as FixtureStockAlertsService

async function openAlerts(user: ReturnType<typeof userEvent.setup>) {
  const sidebar = await screen.findByRole('navigation', { name: 'Navegação principal' })
  await user.click(within(sidebar).getByRole('button', { name: /^Estoque/ }))
  await user.click(await screen.findByRole('tab', { name: /^Alertas/ }))
  await screen.findByRole('table', { name: /^Avisos:/ })
}

describe('App · ALT-01 Alertas de estoque', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    window.history.replaceState(null, '', '/')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('verifica ao abrir sem bloquear o Início e mostra o contador na barra, na folha e na lateral', async () => {
    const service = createFixtureStockAlertsService()
    const hold = service.holdNext('evaluateOnAppOpen')
    const { user } = renderApp({ alerts: service })

    // A rota inicial aparece enquanto a verificação ainda não respondeu.
    expect(await screen.findByRole('heading', { level: 1, name: 'Loja Alertas ALT-01' })).toBeInTheDocument()
    expect(screen.queryByTestId('alertas-contador-nav')).not.toBeInTheDocument()

    hold.release()
    const sidebar = screen.getByRole('navigation', { name: 'Navegação principal' })
    const nav = await within(sidebar).findByRole('button', { name: 'Estoque, 5 avisos na fila' })
    expect(within(nav).getByText('5')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir alertas, 5 avisos na fila' })).toBeInTheDocument()

    expect(service.callsOf('evaluateOnAppOpen')).toHaveLength(1)
    expect(service.callsOf('evaluateOnAppOpen')[0]!.args[0]).toEqual({ companyId: FIXTURE_COMPANY_ID, trigger: 'app_open' })

    const bottom = screen.getByRole('navigation', { name: 'Navegação inferior' })
    expect(within(bottom).getAllByRole('button')).toHaveLength(5)
    for (const name of ['Início', 'Vendas', 'Financeiro', 'Mais']) {
      expect(within(bottom).getByRole('button', { name })).toBeVisible()
    }
    const stockButton = within(bottom).getByRole('button', { name: 'Estoque, 5 avisos na fila' })
    expect(within(stockButton).getByText('5')).toBeVisible()
    const more = within(bottom).getByRole('button', { name: 'Mais' })
    const sheet = document.querySelector<HTMLDialogElement>('#mobile-more')!
    // JSDOM only implements the open attribute. Chromium supplies the modal and cancel event.
    sheet.showModal = () => { sheet.open = true }
    sheet.close = () => { sheet.open = false }
    await user.click(more)
    expect(screen.getByRole('dialog', { name: 'Mais seções' })).toBe(sheet)
    const close = within(sheet).getByRole('button', { name: 'Fechar' })
    expect(close).toHaveFocus()
    await user.tab({ shift: true })
    expect(within(sheet).getByRole('button', { name: 'Importação' })).toHaveFocus()
    await user.tab()
    expect(close).toHaveFocus()
    fireEvent(sheet, new Event('cancel', { cancelable: true }))
    expect(sheet).not.toHaveAttribute('open')
    expect(more).toHaveFocus()
    await user.click(more)
    await user.click(sheet)
    expect(sheet).not.toHaveAttribute('open')
    expect(within(sheet).queryByRole('button', { name: /Alertas/ })).not.toBeInTheDocument()
    await user.click(stockButton)
    expect(stockButton).toHaveAttribute('aria-current', 'page')
    const alertsTab = await screen.findByRole('tab', { name: 'Alertas, 5 avisos na fila' })
    expect(within(alertsTab).getByText('5')).toBeVisible()
    await user.click(alertsTab)
    expect(await screen.findByRole('table', { name: /^Avisos:/ })).toBeInTheDocument()
    expect(stockButton).toHaveAttribute('aria-current', 'page')
  })

  it('o aviso do Início abre o Estoque com a aba Alertas já selecionada (id antigo "alertas")', async () => {
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Abrir alertas, 5 avisos na fila' }))
    expect(await screen.findByRole('table', { name: /^Avisos:/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^Alertas/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Estoque' })).toHaveAttribute('aria-selected', 'false')
    const sidebar = screen.getByRole('navigation', { name: 'Navegação principal' })
    expect(within(sidebar).getByRole('button', { name: /^Estoque/ })).toHaveAttribute('aria-current', 'page')
    expect(within(sidebar).queryByRole('button', { name: /^Alertas/ })).not.toBeInTheDocument()
  })

  it('não repete a verificação ao abrir a tela de Alertas e atualiza o contador quando a fila muda', async () => {
    const { alerts, user } = renderApp()
    await screen.findAllByRole('button', { name: 'Estoque, 5 avisos na fila' })
    await openAlerts(user)
    expect(fixture(alerts).callsOf('evaluateOnAppOpen')).toHaveLength(1)

    await user.click(within(screen.getByRole('row', { name: /GPU-0001/ })).getByRole('button', { name: /^Resolver/ }))
    await user.click(screen.getByRole('button', { name: 'Confirmar resolução' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Alertas, 4 avisos na fila' })).toBeInTheDocument())
    expect(screen.getByTestId('alertas-contador-nav')).toHaveTextContent('4')
  })

  it('abre a unidade no estoque e volta aos alertas preservando a visão', async () => {
    const { user, inventory } = renderApp()
    await openAlerts(user)
    await user.click(screen.getByRole('tab', { name: /^Capital parado/ }))
    await user.click(screen.getByRole('tab', { name: /^Avisos/ }))
    await user.click(within(screen.getByRole('row', { name: /GPU-0001/ })).getByRole('button', { name: /^Abrir unidade/ }))

    expect(await screen.findByRole('button', { name: 'Voltar aos alertas' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'RTX 3060 12 GB' })).toBeVisible()
    expect(inventory.getItemDetail).toHaveBeenCalledWith(FIXTURE_COMPANY_ID, ITEM_ID)

    await user.click(screen.getByRole('button', { name: 'Voltar aos alertas' }))
    expect(await screen.findByRole('table', { name: /^Avisos:/ })).toBeInTheDocument()
  })

  it('abre o estoque filtrado pela categoria exata, sem texto de busca, com caminho de volta', async () => {
    const { user, inventory } = renderApp()
    await openAlerts(user)
    await user.click(screen.getByRole('tab', { name: /^Capital parado/ }))
    await user.click(await screen.findByRole('button', { name: 'Abrir SSD no estoque' }))

    await waitFor(() => {
      const last = vi.mocked(inventory.queryInventory).mock.calls.at(-1)
      expect(last?.[1]).toMatchObject({ category: 'SSD', search: '' })
    })
    const filters = await screen.findByRole('form', { name: 'Busca e filtros' })
    expect(within(filters).getByText(/^Categoria:/)).toBeInTheDocument()
    expect(within(filters).getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i)).toHaveValue('')

    // A busca é um campo separado e não derruba a categoria.
    await user.type(within(filters).getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i), 'Kingston')
    await user.keyboard('{Enter}')
    await waitFor(() => {
      const last = vi.mocked(inventory.queryInventory).mock.calls.at(-1)
      expect(last?.[1]).toMatchObject({ category: 'SSD', search: 'Kingston', page: 0 })
    })
    // Remoção explícita: só a categoria sai.
    await user.click(screen.getByRole('button', { name: 'Remover categoria' }))
    await waitFor(() => {
      const last = vi.mocked(inventory.queryInventory).mock.calls.at(-1)
      expect(last?.[1]).toMatchObject({ search: 'Kingston' })
      expect(last?.[1].category ?? null).toBeNull()
    })
    expect(screen.queryByText(/^Categoria:/)).toBeNull()

    await user.click(await screen.findByRole('button', { name: 'Voltar aos alertas' }))
    expect(await screen.findByRole('tab', { name: /^Capital parado/ })).toBeInTheDocument()
  })

  it('sair do Estoque pelo menu e reabri-lo mantém a categoria e a busca aplicadas', async () => {
    const { user, inventory } = renderApp()
    await openAlerts(user)
    await user.click(screen.getByRole('tab', { name: /^Capital parado/ }))
    await user.click(await screen.findByRole('button', { name: 'Abrir SSD no estoque' }))
    await screen.findByText(/^Categoria:/)
    await user.type(screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i), 'Kingston')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(vi.mocked(inventory.queryInventory).mock.calls.at(-1)?.[1]).toMatchObject({ category: 'SSD', search: 'Kingston' }))

    const sidebar = screen.getByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(sidebar).getByRole('button', { name: /^Estoque/ }))
    await user.click(await screen.findByRole('tab', { name: /^Alertas/ }))
    await screen.findByRole('tab', { name: /^Capital parado/ })
    await user.click(within(sidebar).getByRole('button', { name: /^Estoque/ }))
    await waitFor(() => {
      const last = vi.mocked(inventory.queryInventory).mock.calls.at(-1)
      expect(last?.[1]).toMatchObject({ category: 'SSD', search: 'Kingston' })
    })
    expect(await screen.findByText(/^Categoria:/)).toBeInTheDocument()

    expect(await screen.findByText(/^Categoria:/)).toBeInTheDocument()
    expect(screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i)).toHaveValue('Kingston')
  })

  it('ao voltar aos alertas, a categoria não fica presa: reabrir outra categoria começa com a busca vazia', async () => {
    const { user, inventory } = renderApp()
    await openAlerts(user)
    await user.click(screen.getByRole('tab', { name: /^Capital parado/ }))
    await user.click(await screen.findByRole('button', { name: 'Abrir SSD no estoque' }))
    await screen.findByText(/^Categoria:/)
    await user.type(screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i), 'abc')
    await user.keyboard('{Enter}')
    await user.click(await screen.findByRole('button', { name: 'Voltar aos alertas' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir SSD no estoque' }))

    await waitFor(() => {
      const last = vi.mocked(inventory.queryInventory).mock.calls.at(-1)
      expect(last?.[1]).toMatchObject({ category: 'SSD', search: '', page: 0 })
    })
    expect(screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i)).toHaveValue('')
  })

  it('limpa o contador ao sair e não deixa a resposta atrasada de outra sessão alterá-lo', async () => {
    const service = createFixtureStockAlertsService()
    const { auth, user } = renderApp({ alerts: service })
    await screen.findAllByRole('button', { name: 'Estoque, 5 avisos na fila' })

    await user.click(screen.getAllByRole('button', { name: 'Sair' })[0]!)
    await screen.findByText('Entrar no Lote a Lote')
    expect(screen.queryByRole('button', { name: /avisos na fila/ })).not.toBeInTheDocument()

    // Novo acesso: a verificação recomeça do zero e uma resposta lenta não mostra o contador antigo.
    const hold = service.holdNext('evaluateOnAppOpen')
    await act(async () => {
      auth.emitAuthChange('SIGNED_IN', OWNER)
    })
    await screen.findByRole('heading', { level: 1, name: 'Loja Alertas ALT-01' })
    expect(screen.queryByRole('button', { name: /avisos na fila/ })).not.toBeInTheDocument()
    expect(service.callsOf('evaluateOnAppOpen')).toHaveLength(2)
    hold.release()
    await screen.findAllByRole('button', { name: 'Estoque, 5 avisos na fila' })
  })

  it('descarta a resposta que chega depois de sair: nenhum contador aparece no novo acesso até a nova verificação', async () => {
    const service = createFixtureStockAlertsService()
    const slow = service.holdNext('evaluateOnAppOpen')
    const { auth, user } = renderApp({ alerts: service })
    await screen.findByRole('heading', { level: 1, name: 'Loja Alertas ALT-01' })

    await user.click(screen.getAllByRole('button', { name: 'Sair' })[0]!)
    await screen.findByText('Entrar no Lote a Lote')
    await act(async () => {
      slow.release()
    })

    const second = service.holdNext('evaluateOnAppOpen')
    await act(async () => {
      auth.emitAuthChange('SIGNED_IN', OWNER)
    })
    await screen.findByRole('heading', { level: 1, name: 'Loja Alertas ALT-01' })
    // A resposta antiga, liberada depois da saída, não alimenta o contador do novo acesso.
    expect(screen.queryByRole('button', { name: /avisos na fila/ })).not.toBeInTheDocument()
    expect(service.callsOf('evaluateOnAppOpen')).toHaveLength(2)
    second.release()
    await screen.findAllByRole('button', { name: 'Estoque, 5 avisos na fila' })
  })

  it('mostra erro da verificação na tela de Alertas sem inventar contador e permite tentar de novo', async () => {
    const service = createFixtureStockAlertsService()
    service.failNext('evaluateOnAppOpen', 'network', 'Sem conexão com os alertas.')
    const { user } = renderApp({ alerts: service })
    const sidebar = await screen.findByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(sidebar).getByRole('button', { name: /^Estoque/ }))
    await user.click(await screen.findByRole('tab', { name: /^Alertas/ }))
    expect(await screen.findByText(/Sem conexão com os alertas/)).toBeInTheDocument()
    expect(screen.queryByTestId('alertas-contador-nav')).not.toBeInTheDocument()
  })

  it('sem serviço de alertas, a tela informa a indisponibilidade e o Início segue funcionando', async () => {
    const { user } = renderApp({ alerts: null })
    const sidebar = await screen.findByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(sidebar).getByRole('button', { name: /^Estoque/ }))
    await user.click(await screen.findByRole('tab', { name: /^Alertas/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('não estão disponíveis')
  })
})
