import { StrictMode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import type { ParseBrowserMigrationBatch } from './components/migration/MigrationSection'
import {
  getPendingMigrationController,
  resetAllPendingMigrationControllers,
} from './components/migration/pendingMigrationController'
import { createFakeMigrationService } from './components/migration/migrationReviewTestService'
import {
  clearAllPendingMigrationCommandMarkers,
  loadPendingMigrationCommandMarker,
  savePendingMigrationCommandMarker,
  type BatchParseResult,
  type ParseLocalMigrationBatchOptions,
} from './migration'
import {
  clearAllPendingCommandMarkers,
  savePendingCommandMarker,
} from './acquisitions/pendingCommandStorage'
import type { AcquisitionsService } from './acquisitions/types'
import {
  clearAllPendingFinanceCommandMarkers,
  loadPendingFinanceCommandMarker,
  savePendingFinanceCommandMarker,
} from './finance/pendingFinanceCommandStorage'
import type { FinanceService } from './finance/types'
import {
  clearAllPendingReservationCommandMarkers,
  loadPendingReservationCommandMarker,
  savePendingReservationCommandMarker,
} from './reservations/pendingReservationCommandStorage'
import {
  getPendingReservationController,
  resetAllPendingReservationControllers,
} from './components/reservations/pendingReservationController'
import type { ReservationsService } from './reservations/types'
import {
  clearAllPendingSaleCommandMarkers,
  loadPendingSaleCommandMarker,
  savePendingSaleCommandMarker,
} from './sales/pendingSaleCommandStorage'
import {
  getPendingSaleController,
  resetAllPendingSaleControllers,
} from './components/sales/pendingSaleController'
import { createService as createMockSalesService } from './components/sales/saleTestService'
import { saleDetail, saleSummary, salesPage } from './components/sales/saleTestFixtures'
import {
  clearAllPendingExchangeCommandMarkers,
  loadPendingExchangeCommandMarker,
  savePendingExchangeCommandMarker,
} from './exchanges/pendingExchangeCommandStorage'
import {
  getPendingExchangeController,
  resetAllPendingExchangeControllers,
} from './components/exchanges/pendingExchangeController'
import { createService as createMockExchangesService } from './components/exchanges/exchangeTestService'
import { exchangeDetail, exchangeSummary, exchangesPage } from './components/exchanges/exchangeTestFixtures'
import { parseMoneyCents } from './domain/contracts'
import {
  clearAllPendingPriceChangeMarkers,
  savePendingPriceChangeMarker,
} from './inventory/pendingPriceChangeStorage'
import { clearAllPendingTechnicalEventMarkers } from './inventory/pendingTechnicalEventStorage'
import type { InventoryService } from './inventory/types'
import type {
  ActionResult,
  AuthChangeEvent,
  AuthService,
  AuthSessionUser,
  AuthorizedCompany,
  CompanyAccessResult,
} from './auth/types'
import { DARK_MEDIA_QUERY, THEME_STORAGE_KEY } from './theme/theme'

type MediaChangeListener = (event: MediaQueryListEvent) => void

function mockMatchMedia(initialMatches: boolean) {
  let matches = initialMatches
  const listeners = new Set<MediaChangeListener>()

  const mediaQueryList: MediaQueryList = {
    get matches() {
      return matches
    },
    media: DARK_MEDIA_QUERY,
    onchange: null,
    addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === 'function') {
        listeners.add(listener as MediaChangeListener)
      }
    },
    removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === 'function') {
        listeners.delete(listener as MediaChangeListener)
      }
    },
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }

  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      ...mediaQueryList,
      media: query,
      get matches() {
        return query === DARK_MEDIA_QUERY ? matches : false
      },
    })),
  )

  return {
    setMatches(next: boolean) {
      matches = next
      const event = { matches: next, media: DARK_MEDIA_QUERY } as MediaQueryListEvent
      for (const listener of listeners) {
        listener(event)
      }
    },
  }
}

interface FakeAuthOptions {
  initialUser?: AuthSessionUser | null
  companyAccess?: CompanyAccessResult
  signInResult?: ActionResult
  completeRecoveryResult?: ActionResult
  updatePasswordResult?: ActionResult
}

function createFakeAuthService(options: FakeAuthOptions = {}) {
  let currentUser: AuthSessionUser | null = options.initialUser ?? null
  let currentCompanyAccess: CompanyAccessResult = options.companyAccess ?? {
    status: 'authorized',
    company: {
      companyId: 'comp-1',
      companyName: 'Loja Teste Hardware',
      role: 'owner',
      timezone: 'America/Sao_Paulo',
    } satisfies AuthorizedCompany,
  }

  const listeners = new Set<(event: AuthChangeEvent, user: AuthSessionUser | null) => void>()

  const signOutLocal = vi.fn(async () => {
    currentUser = null
    for (const listener of listeners) {
      listener('SIGNED_OUT', null)
    }
  })

  const signInWithPassword = vi.fn(async (email: string, password: string): Promise<ActionResult> => {
    if (options.signInResult) {
      if (options.signInResult.ok) {
        currentUser = { id: 'user-1', email }
      }
      return options.signInResult
    }
    if (password === 'SenhaSegura123!') {
      currentUser = { id: 'user-1', email }
      return { ok: true }
    }
    return { ok: false, message: 'E-mail ou senha inválidos. Verifique os dados e tente novamente.' }
  })

  const requestPasswordReset = vi.fn(async (): Promise<ActionResult> => ({ ok: true }))
  const completeRecovery = vi.fn(
    async (): Promise<ActionResult> => options.completeRecoveryResult ?? { ok: true },
  )
  const updatePassword = vi.fn(async (): Promise<ActionResult> => {
    if (options.updatePasswordResult) {
      return options.updatePasswordResult
    }
    currentUser = { id: 'user-1', email: 'owner@exemplo.invalid' }
    return { ok: true }
  })

  const service: AuthService = {
    getSessionUser: vi.fn(async () => currentUser),
    getAuthorizedCompany: vi.fn(async () => currentCompanyAccess),
    signInWithPassword,
    requestPasswordReset,
    completeRecovery,
    updatePassword,
    signOutLocal,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    rejectPublicSignUp() {
      throw new Error('Cadastro público desabilitado neste sistema.')
    },
  }

  return {
    service,
    emit(event: AuthChangeEvent, user: AuthSessionUser | null) {
      currentUser = user
      for (const listener of listeners) {
        listener(event, user)
      }
    },
    setCompanyAccess(next: CompanyAccessResult) {
      currentCompanyAccess = next
    },
    spies: {
      signInWithPassword,
      requestPasswordReset,
      completeRecovery,
      updatePassword,
      signOutLocal,
    },
  }
}

describe('App — autenticação privada, proteção por empresa e tema', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    clearAllPendingCommandMarkers()
    clearAllPendingPriceChangeMarkers()
    clearAllPendingTechnicalEventMarkers()
    clearAllPendingMigrationCommandMarkers()
    resetAllPendingMigrationControllers()
    window.history.replaceState(null, '', '/')
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.classList.remove('dark')
    document.documentElement.style.colorScheme = ''
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('mantém o acesso fechado quando o ambiente não está configurado e preserva o controle de tema', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()

    render(
      <App
        authServiceOverride={null}
        configurationIssueOverride="Serviço de autenticação não configurado neste ambiente."
      />,
    )

    expect(
      screen.getByRole('heading', { level: 1, name: /Lote a Lote indisponível no momento/i }),
    ).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(
      /Serviço de autenticação não configurado neste ambiente/i,
    )
    expect(screen.queryByRole('navigation', { name: 'Navegação principal' })).not.toBeInTheDocument()

    const themeGroup = screen.getByRole('group', { name: /Selecionar tema da interface/i })
    await user.click(within(themeGroup).getByRole('button', { name: 'Escuro' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('bloqueia login inválido, libera login válido com empresa vinculada e preserva tema após sair', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()
    const fake = createFakeAuthService()

    render(<App authServiceOverride={fake.service} configurationIssueOverride={null} />)

    expect(await screen.findByRole('heading', { level: 1, name: /Entrar no Lote a Lote/i })).toBeInTheDocument()
    expect(screen.queryByText(/criar conta|cadastrar/i)).not.toBeInTheDocument()
    expect(() => fake.service.rejectPublicSignUp()).toThrow(/Cadastro público desabilitado/i)

    // Escolhe tema escuro antes de logar
    const themeGroup = screen.getByRole('group', { name: /Selecionar tema da interface/i })
    await user.click(within(themeGroup).getByRole('button', { name: 'Escuro' }))
    expect(document.documentElement.dataset.theme).toBe('dark')

    // Tenta senha incorreta
    await user.type(screen.getByLabelText('E-mail'), 'owner@exemplo.invalid')
    await user.type(screen.getByLabelText('Senha'), 'SenhaErrada')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/E-mail ou senha inválidos/i)

    // Faz login válido
    await user.clear(screen.getByLabelText('Senha'))
    await user.type(screen.getByLabelText('Senha'), 'SenhaSegura123!')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Loja Teste Hardware' })).toBeInTheDocument()
    expect(document.documentElement.dataset.theme).toBe('dark')

    // Navega para Aparência e volta
    const mainNav = screen.getByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(mainNav).getByRole('button', { name: 'Aparência' }))
    expect(screen.getByRole('heading', { level: 1, name: /^Aparência$/i })).toBeInTheDocument()

    // Encerra sessão local e confirma preservação do tema
    const signOutButtons = screen.getAllByRole('button', { name: 'Sair' })
    await user.click(signOutButtons[0]!)

    expect(fake.spies.signOutLocal).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('heading', { level: 1, name: /Entrar no Lote a Lote/i })).toBeInTheDocument()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('bloqueia acesso quando a conta autenticada não possui vínculo ativo com empresa', async () => {
    mockMatchMedia(false)
    const fake = createFakeAuthService({
      initialUser: { id: 'user-sem-vinculo', email: 'sem-vinculo@exemplo.invalid' },
      companyAccess: { status: 'no_company' },
    })

    render(<App authServiceOverride={fake.service} configurationIssueOverride={null} />)

    expect(
      await screen.findByRole('heading', { level: 1, name: /Conta sem empresa vinculada/i }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Navegação principal' })).not.toBeInTheDocument()
  })

  it('fecha o acesso e informa o usuário quando a sessão expira', async () => {
    mockMatchMedia(false)
    const fake = createFakeAuthService({
      initialUser: { id: 'user-1', email: 'owner@exemplo.invalid' },
    })

    render(<App authServiceOverride={fake.service} configurationIssueOverride={null} />)

    expect(await screen.findByRole('heading', { level: 1, name: 'Loja Teste Hardware' })).toBeInTheDocument()

    act(() => {
      fake.emit('SIGNED_OUT', null)
    })

    expect(await screen.findByRole('heading', { level: 1, name: /Entrar no Lote a Lote/i })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/Sua sessão expirou/i)
  })

  it('mantém a tela aberta ao voltar para a aba (SIGNED_IN/TOKEN_REFRESHED do mesmo usuário) e só recarrega com outro usuário', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()
    const owner = { id: 'user-1', email: 'owner@exemplo.invalid' }
    const fake = createFakeAuthService({ initialUser: owner })

    render(<App authServiceOverride={fake.service} configurationIssueOverride={null} />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Loja Teste Hardware' })).toBeInTheDocument()

    const mainNav = screen.getByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(mainNav).getByRole('button', { name: 'Aparência' }))
    const appearance = screen.getByRole('heading', { level: 1, name: /^Aparência$/i })
    const checksBefore = vi.mocked(fake.service.getAuthorizedCompany).mock.calls.length

    act(() => {
      fake.emit('SIGNED_IN', owner)
    })
    expect(screen.queryByText(/Verificando/i)).not.toBeInTheDocument()
    await waitFor(() =>
      expect(vi.mocked(fake.service.getAuthorizedCompany).mock.calls.length).toBe(checksBefore + 1),
    )
    expect(screen.getByRole('heading', { level: 1, name: /^Aparência$/i })).toBe(appearance)

    // Falha transitória na revalidação não derruba a tela em uso.
    fake.setCompanyAccess({ status: 'error', message: 'Rede instável' })
    act(() => {
      fake.emit('TOKEN_REFRESHED', owner)
    })
    await waitFor(() =>
      expect(vi.mocked(fake.service.getAuthorizedCompany).mock.calls.length).toBe(checksBefore + 2),
    )
    expect(screen.getByRole('heading', { level: 1, name: /^Aparência$/i })).toBe(appearance)

    // Vínculo removido continua fechando o acesso mesmo na revalidação silenciosa.
    fake.setCompanyAccess({ status: 'no_company' })
    act(() => {
      fake.emit('TOKEN_REFRESHED', owner)
    })
    expect(
      await screen.findByRole('heading', { level: 1, name: /Conta sem empresa vinculada/i }),
    ).toBeInTheDocument()
  })

  it('dá resposta neutra no pedido de recuperação e trata link inválido/expirado e redefinição válida', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()
    const fake = createFakeAuthService()

    const { unmount } = render(<App authServiceOverride={fake.service} configurationIssueOverride={null} />)

    expect(await screen.findByRole('heading', { level: 1, name: /Entrar no Lote a Lote/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Esqueci minha senha' }))

    await user.type(screen.getByLabelText('E-mail'), 'inexistente@exemplo.invalid')
    await user.click(screen.getByRole('button', { name: 'Enviar instruções' }))

    expect(fake.spies.requestPasswordReset).toHaveBeenCalledWith(
      'inexistente@exemplo.invalid',
      `${window.location.origin}/redefinir-senha`,
    )
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Se o e-mail informado estiver autorizado neste ambiente/i,
    )

    unmount()

    // Link expirado na URL
    window.history.replaceState(
      null,
      '',
      '/redefinir-senha#error=access_denied&error_code=otp_expired',
    )
    const fakeExpired = createFakeAuthService({
      completeRecoveryResult: {
        ok: false,
        message: 'Este link de recuperação expirou. Solicite um novo link para redefinir sua senha.',
      },
    })

    const expiredRender = render(
      <App authServiceOverride={fakeExpired.service} configurationIssueOverride={null} />,
    )
    expect(
      await screen.findByRole('heading', { level: 1, name: /Link de recuperação indisponível/i }),
    ).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/expirou/i)
    expiredRender.unmount()

    // Link válido com código PKCE -> formulário de nova senha -> acesso liberado
    window.history.replaceState(null, '', '/redefinir-senha?code=codigo-valido')
    const fakeValidRecovery = createFakeAuthService()

    render(<App authServiceOverride={fakeValidRecovery.service} configurationIssueOverride={null} />)

    expect(await screen.findByRole('heading', { level: 1, name: /Definir nova senha/i })).toBeInTheDocument()
    await user.type(screen.getByLabelText('Nova senha'), 'NovaSenhaSegura123!')
    await user.type(screen.getByLabelText('Confirmar nova senha'), 'NovaSenhaSegura123!')
    await user.click(screen.getByRole('button', { name: 'Salvar nova senha' }))

    expect(fakeValidRecovery.spies.updatePassword).toHaveBeenCalledWith('NovaSenhaSegura123!')
    expect(await screen.findByRole('heading', { level: 1, name: 'Loja Teste Hardware' })).toBeInTheDocument()
  })

  it('mantém o tema utilizável com aviso quando localStorage está indisponível', async () => {
    mockMatchMedia(true)
    const user = userEvent.setup()

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Acesso negado', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Acesso negado', 'SecurityError')
    })

    const fake = createFakeAuthService({
      initialUser: { id: 'user-1', email: 'owner@exemplo.invalid' },
    })

    render(<App authServiceOverride={fake.service} configurationIssueOverride={null} />)

    expect(await screen.findByRole('heading', { level: 1, name: 'Loja Teste Hardware' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      /não foi possível salvar a preferência neste navegador/i,
    )

    const themeGroup = screen.getByRole('group', { name: /Selecionar tema da interface/i })
    await user.click(within(themeGroup).getByRole('button', { name: 'Claro' }))
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('troca o link de recuperação apenas uma vez sob StrictMode e limpa a URL mesmo quando PASSWORD_RECOVERY dispara antes do resolve', async () => {
    mockMatchMedia(false)
    window.history.replaceState(null, '', '/redefinir-senha?code=codigo-strict-mode')

    const fake = createFakeAuthService()
    fake.spies.completeRecovery.mockImplementation(async () => {
      fake.emit('PASSWORD_RECOVERY', { id: 'user-1', email: 'owner@exemplo.invalid' })
      return { ok: true }
    })

    render(
      <StrictMode>
        <App authServiceOverride={fake.service} configurationIssueOverride={null} />
      </StrictMode>,
    )

    expect(
      await screen.findByRole('heading', { level: 1, name: /Definir nova senha/i }),
    ).toBeInTheDocument()
    expect(fake.spies.completeRecovery).toHaveBeenCalledTimes(1)
    expect(fake.spies.completeRecovery).toHaveBeenCalledWith({
      kind: 'code',
      code: 'codigo-strict-mode',
    })
    expect(window.location.pathname).toBe('/redefinir-senha')
    expect(window.location.search).toBe('')
    expect(window.location.hash).toBe('')
  })

  it('impede que uma consulta atrasada de vínculo restaure a interface autorizada após logout', async () => {
    mockMatchMedia(false)

    let resolveDelayedAccess: ((value: CompanyAccessResult) => void) | null = null
    const delayedAccessPromise = new Promise<CompanyAccessResult>((resolve) => {
      resolveDelayedAccess = resolve
    })

    const fake = createFakeAuthService({
      initialUser: { id: 'user-1', email: 'owner@exemplo.invalid' },
    })
    vi.spyOn(fake.service, 'getAuthorizedCompany').mockImplementation(() => delayedAccessPromise)

    render(<App authServiceOverride={fake.service} configurationIssueOverride={null} />)

    expect(
      await screen.findByRole('heading', { level: 1, name: /Verificando sessão/i }),
    ).toBeInTheDocument()

    // Logout/encerramento acontece enquanto a consulta de vínculo ainda está em voo
    act(() => {
      fake.emit('SIGNED_OUT', null)
    })

    expect(
      await screen.findByRole('heading', { level: 1, name: /Entrar no Lote a Lote/i }),
    ).toBeInTheDocument()

    // A resposta antiga chega atrasada com empresa autorizada, mas deve ser descartada
    await act(async () => {
      resolveDelayedAccess?.({
        status: 'authorized',
        company: {
          companyId: 'comp-1',
          companyName: 'Loja Teste Hardware',
          role: 'owner',
          timezone: 'America/Sao_Paulo',
        },
      })
      await delayedAccessPromise
    })

    expect(
      screen.getByRole('heading', { level: 1, name: /Entrar no Lote a Lote/i }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'Loja Teste Hardware' })).not.toBeInTheDocument()
  })

  it('executa no máximo uma consulta automática de reconciliação na recarga sob falha de rede persistente (regressão P1)', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()

    savePendingCommandMarker('user-1', 'comp-1', {
      commandType: 'create_acquisition_with_items',
      idempotencyKey: 'est01-acq-reload-network-fail',
      startedAt: '2026-12-11T08:00:00Z',
    })

    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'user-1', email: 'owner@exemplo.invalid' },
    })

    const checkSpy = vi.fn(async () => ({
      ok: false as const,
      code: 'network' as const,
      message: 'Sem conexão com o servidor para verificar a confirmação pendente.',
    }))

    const fakeAcquisitions: AcquisitionsService = {
      listAcquisitions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getAcquisitionDetail: vi.fn(async () => ({
        ok: false as const,
        code: 'not_found' as const,
        message: 'Não encontrada',
      })),
      createAcquisition: vi.fn(async () => ({
        ok: false as const,
        code: 'network' as const,
        message: 'Sem rede',
      })),
      completeInitialCostAllocation: vi.fn(async () => ({
        ok: false as const,
        code: 'network' as const,
        message: 'Sem rede',
      })),
      checkIdempotentCommandResult: checkSpy,
      abandonIdempotentCommand: vi.fn(async () => ({
        ok: false as const,
        code: 'network' as const,
        message: 'Sem rede',
      })),
    }

    render(
      <StrictMode>
        <App
          authServiceOverride={fakeAuth.service}
          acquisitionsServiceOverride={fakeAcquisitions}
          configurationIssueOverride={null}
        />
      </StrictMode>,
    )

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: /Confirmação anterior com resultado incerto/i,
      }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText(/Sem conexão com o servidor para verificar a confirmação pendente/i),
    ).toBeInTheDocument()

    // Aguarda um ciclo extra para comprovar que nenhuma nova tentativa automática é disparada em loop
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(checkSpy).toHaveBeenCalledTimes(1)

    // Nova consulta ocorre somente por ação manual explícita do usuário
    await user.click(screen.getByRole('button', { name: 'Verificar confirmação pendente' }))
    expect(checkSpy).toHaveBeenCalledTimes(2)
  })

  it('reconcilia alteração de preço pendente no máximo uma vez na recarga sob erro de rede e preserva filtros na navegação item → aquisição → volta', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()

    savePendingPriceChangeMarker('user-1', 'comp-1', {
      commandType: 'change_inventory_item_listed_price',
      idempotencyKey: 'est02-price-reload-network-fail',
      itemId: 'item-1',
      startedAt: '2026-12-11T09:00:00Z',
    })

    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'user-1', email: 'owner@exemplo.invalid' },
    })

    const checkPriceSpy = vi.fn(async () => ({
      ok: false as const,
      code: 'network' as const,
      message: 'Sem rede para reconciliar alteração de preço.',
    }))

    const sampleRow = {
      item: {
        id: 'item-1',
        company_id: 'comp-1',
        origin_acquisition_id: 'acq-1',
        sku: 'GPU-0001',
        category: 'GPU',
        title: 'RTX 4070 Super',
        brand: 'NVIDIA',
        model: '4070 Super',
        serial_number: null,
        condition: 'like_new' as const,
        operational_status: 'available' as const,
        entry_date: '2026-12-01',
        currency_code: 'BRL' as const,
        allocated_cost_cents: parseMoneyCents(250000),
        listed_price_cents: parseMoneyCents(310000),
        notes: null,
        recorded_by_source: 'user' as const,
        created_by: 'user-1',
        recorded_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-01T10:00:00Z',
        version: 1,
      },
      origin: {
        acquisitionId: 'acq-1',
        title: 'Compra RTX Origem',
        acquisitionType: 'single_item' as const,
        competenceDate: '2026-12-01',
        contractedAmountCents: parseMoneyCents(250000),
      },
      costState: 'declared' as const,
      isPhysical: true,
      isAvailable: true,
      ageState: 'known' as const,
      ageDays: 10,
    }

    const fakeInventory: InventoryService = {
      queryInventory: vi.fn(async () => ({
        ok: true as const,
        data: {
          items: [sampleRow],
          filtered: {
            total: 1,
            physical: 1,
            available: 1,
            costMissing: 0,
            priceMissing: 0,
            ageUnavailable: 0,
          },
          company: {
            total: 1,
            physical: 1,
            available: 1,
            costMissing: 0,
            priceMissing: 0,
            ageUnavailable: 0,
          },
          businessDate: '2026-12-11',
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
        data: {
          row: sampleRow,
          origin: {
            id: 'acq-1',
            company_id: 'comp-1',
            acquisition_type: 'single_item' as const,
            title: 'Compra RTX Origem',
            status: 'open' as const,
            competence_date: '2026-12-01',
            currency_code: 'BRL' as const,
            contracted_amount_cents: parseMoneyCents(250000),
            cost_allocation_method: 'manual' as const,
            cost_allocated_at: '2026-12-01T10:00:00Z',
            notes: null,
            source_system: 'app' as const,
            recorded_by_source: 'user' as const,
            created_by: 'user-1',
            recorded_at: '2026-12-01T10:00:00Z',
            updated_at: '2026-12-01T10:00:00Z',
          },
          events: [],
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
        },
      })),
      changeListedPrice: vi.fn(),
      checkPriceChange: checkPriceSpy,
      abandonPriceChange: vi.fn(async () => ({
        ok: true as const,
        data: { outcome: 'abandoned' as const },
      })),
    }

    const fakeAcquisitions: AcquisitionsService = {
      listAcquisitions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getAcquisitionDetail: vi.fn(async () => ({
        ok: true as const,
        data: {
          acquisition: {
            id: 'acq-1',
            company_id: 'comp-1',
            acquisition_type: 'single_item' as const,
            title: 'Compra RTX Origem',
            status: 'open' as const,
            competence_date: '2026-12-01',
            currency_code: 'BRL' as const,
            contracted_amount_cents: parseMoneyCents(250000),
            cost_allocation_method: 'manual' as const,
            cost_allocated_at: '2026-12-01T10:00:00Z',
            notes: null,
            source_system: 'app' as const,
            recorded_by_source: 'user' as const,
            created_by: 'user-1',
            recorded_at: '2026-12-01T10:00:00Z',
            updated_at: '2026-12-01T10:00:00Z',
          },
          items: [sampleRow.item],
          events: [],
          allocatedSumCents: parseMoneyCents(250000),
          allocationStatus: 'allocated' as const,
        },
      })),
      createAcquisition: vi.fn(),
      completeInitialCostAllocation: vi.fn(),
    }

    render(
      <StrictMode>
        <App
          authServiceOverride={fakeAuth.service}
          acquisitionsServiceOverride={fakeAcquisitions}
          inventoryServiceOverride={fakeInventory}
          configurationIssueOverride={null}
        />
      </StrictMode>,
    )

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: /Alteração de preço anterior com resultado incerto/i,
      }),
    ).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(checkPriceSpy).toHaveBeenCalledTimes(1)

    // Aplica filtro de busca, abre detalhe do item, navega até aquisição de origem e volta preservando o filtro
    await user.type(screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i), '4070')
    await user.click(screen.getByRole('button', { name: /Aplicar busca e filtros/i }))
    const detailBtns = await screen.findAllByRole('button', { name: /Ver detalhe de RTX 4070 Super/i })
    await user.click(detailBtns[0]!)
    await user.click(await screen.findByRole('button', { name: /Abrir aquisição de origem/i }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Compra RTX Origem' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Voltar ao item no estoque/i }))
    expect(await screen.findByRole('heading', { level: 1, name: 'RTX 4070 Super' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Voltar ao estoque/i }))
    expect(screen.getByLabelText(/Buscar por modelo, marca, categoria ou SKU/i)).toHaveValue('4070')
  })

  it('FIN-01 / NEG-01 · exibe os seis destinos mobile em uma fileira (grid-cols-6) e limpa marcadores financeiros e de reservas ao sair', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()
    clearAllPendingFinanceCommandMarkers()
    clearAllPendingReservationCommandMarkers()
    resetAllPendingReservationControllers()
    savePendingFinanceCommandMarker('user-1', 'comp-1', {
      commandType: 'record_financial_settlement',
      idempotencyKey: 'fin01-logout-clear-test',
      obligationId: 'ob-1',
      startedAt: '2026-12-11T12:00:00.000Z',
    })
    savePendingReservationCommandMarker('user-1', 'comp-1', {
      commandType: 'create_reservation',
      idempotencyKey: 'neg01-logout-clear-test',
      reservationId: null,
      startedAt: '2026-12-11T12:05:00.000Z',
    })

    const fakeReservations: ReservationsService = {
      listReservations: vi.fn(async () => ({
        ok: true as const,
        data: {
          companyId: 'comp-1',
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          totals: {
            totalCount: 0,
            openCount: 0,
            expiredPendingCount: 0,
            cancelledCount: 0,
            expiredCount: 0,
            openAgreedTotalCents: 0n,
            openNetReceivedTotalCents: 0n,
            openRemainingTotalCents: 0n,
            unlinkedLegacyReservedItemCount: 0,
          },
          filteredTotalCount: 0,
          limit: 25,
          offset: 0,
          hasMore: false,
          items: [],
          legacyReservedItems: [],
        },
      })),
      getReservationDetail: vi.fn(),
      queryEligibleItems: vi.fn(),
      getEligibleItemsByIds: vi.fn(),
      createReservation: vi.fn(),
      recordPayment: vi.fn(),
      recordRefund: vi.fn(),
      closeReservation: vi.fn(),
      checkCommandResult: vi.fn(),
      abandonCommand: vi.fn(),
    }

    // Garante que o controlador em memória também tenha o marcador ativo antes de sair.
    const controller = getPendingReservationController(fakeReservations, 'user-1', 'comp-1')
    expect(controller.getSnapshot().marker?.idempotencyKey).toBe('neg01-logout-clear-test')

    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'user-1', email: 'owner@exemplo.invalid' },
    })

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={null}
        inventoryServiceOverride={null}
        financeServiceOverride={null}
        reservationsServiceOverride={fakeReservations}
        configurationIssueOverride={null}
      />,
    )

    // Com marcador NEG-01 pendente na sessão, abre Reservas exibindo o painel de recuperação sem envio automático.
    expect(
      await screen.findByRole('heading', { level: 2, name: /Confirmação pendente/i }),
    ).toBeInTheDocument()

    const bottomNav = screen.getByRole('navigation', { name: 'Navegação inferior' })
    const grid = bottomNav.firstElementChild
    expect(grid).toHaveClass('grid-cols-6')
    expect(within(bottomNav).getAllByRole('button')).toHaveLength(6)
    expect(within(bottomNav).getByRole('button', { name: 'Reservas' })).toBeInTheDocument()
    expect(within(bottomNav).getByRole('button', { name: 'Financeiro' })).toBeInTheDocument()

    const signOutButtons = screen.getAllByRole('button', { name: 'Sair' })
    await user.click(signOutButtons[0]!)
    expect(
      await screen.findByRole('heading', { level: 1, name: /Entrar no Lote a Lote/i }),
    ).toBeInTheDocument()
    expect(loadPendingFinanceCommandMarker('user-1', 'comp-1')).toBeNull()
    expect(loadPendingReservationCommandMarker('user-1', 'comp-1')).toBeNull()
    expect(controller.getSnapshot().marker).toBeNull()
  })

  it('FIN-01 · navega Financeiro → Compra de origem → Voltar ao financeiro', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()

    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'user-1', email: 'owner@exemplo.invalid' },
    })
    const fakeFinance = {
      queryOverview: vi.fn(async () => ({
        ok: true as const,
        data: {
          companyId: 'comp-1',
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          hasOpeningBalance: false,
          acquisitionCoverage: null,
          cashCompany: {
            entryCount: 0,
            totalInflowsCents: 0n,
            totalOutflowsCents: 0n,
            netRegisteredMovementsCents: 0n,
          },
          cashFiltered: {
            entryCount: 0,
            totalInflowsCents: 0n,
            totalOutflowsCents: 0n,
            netRegisteredMovementsCents: 0n,
            byOrigin: {
              acquisition_supplier: 0n,
              acquisition_freight: 0n,
              direct_item_cost: 0n,
              general_expense: 0n,
            },
          },
          obligationsSummary: {
            totalCount: 1,
            openCount: 1,
            partiallyPaidCount: 0,
            paidCount: 0,
            totalExpectedRemainingCents: 100000n,
            overdueCount: 0,
            overdueRemainingCents: 0n,
            noDueDateOpenCount: 1,
          },
          obligationsFilteredTotal: 1,
          obligations: [
            {
              id: 'ob-nav-1',
              companyId: 'comp-1',
              direction: 'payable' as const,
              obligationOrigin: 'acquisition_supplier' as const,
              originAcquisitionId: 'acq-nav-1',
              originItemId: null,
              originCostEntryId: null,
              counterpartyName: 'Fornecedor Nav',
              description: 'Compra · Lote Navegação',
              competenceDate: '2026-12-10',
              dueDate: null,
              currencyCode: 'BRL' as const,
              originalAmountCents: parseMoneyCents(100000),
              paidAmountCents: parseMoneyCents(0),
              remainingAmountCents: parseMoneyCents(100000),
              status: 'open' as const,
              notes: null,
              recordedAt: '2026-12-10T10:00:00Z',
              updatedAt: '2026-12-10T10:00:00Z',
              version: 1,
              acquisitionTitle: 'Lote Navegação',
              acquisitionCompetenceDate: '2026-12-10',
              itemSku: null,
              itemTitle: null,
              settlementCount: 0,
              isOverdue: false,
            },
          ],
          cashEntries: [],
          unlinkedDirectCosts: [],
        },
      })),
      getObligationDetail: vi.fn(),
      createObligation: vi.fn(),
      recordSettlement: vi.fn(),
      checkCommandResult: vi.fn(),
      abandonCommand: vi.fn(),
    }
    const fakeAcquisitions: AcquisitionsService = {
      listAcquisitions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getAcquisitionDetail: vi.fn(async () => ({
        ok: true as const,
        data: {
          acquisition: {
            id: 'acq-nav-1',
            company_id: 'comp-1',
            acquisition_type: 'lot' as const,
            title: 'Lote Navegação',
            status: 'open' as const,
            competence_date: '2026-12-10',
            currency_code: 'BRL' as const,
            contracted_amount_cents: parseMoneyCents(100000),
            direct_freight_cents: null,
            freight_mode: 'not_declared' as const,
            cost_allocation_method: 'manual' as const,
            cost_allocated_at: '2026-12-10T10:00:00Z',
            notes: null,
            source_system: 'app' as const,
            recorded_by_source: 'user' as const,
            created_by: 'user-1',
            recorded_at: '2026-12-10T10:00:00Z',
            updated_at: '2026-12-10T10:00:00Z',
          },
          items: [],
          events: [],
          allocatedSumCents: parseMoneyCents(100000),
          allocationStatus: 'allocated' as const,
        },
      })),
      createAcquisition: vi.fn(),
      completeInitialCostAllocation: vi.fn(),
    }

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={fakeAcquisitions}
        inventoryServiceOverride={null}
        financeServiceOverride={fakeFinance}
        configurationIssueOverride={null}
      />,
    )

    await user.click(await screen.findByRole('button', { name: 'Abrir financeiro' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Financeiro' })).toBeInTheDocument()

    await user.click(await screen.findByRole('button', { name: /Ver compra de origem: Lote Navegação/i }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Lote Navegação' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Voltar ao financeiro/i }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Financeiro' })).toBeInTheDocument()
  })

  it('NEG-01 · liga Estoque → Reservar unidade (por ID) e Financeiro → Ver reserva → Voltar ao financeiro', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()
    clearAllPendingReservationCommandMarkers()
    resetAllPendingReservationControllers()

    const sampleItem = {
      id: 'item-res-nav-1',
      company_id: 'comp-1',
      sku: 'HW-2026-0099',
      category: 'GPU',
      brand: 'NVIDIA',
      model: 'RTX 4070',
      title: 'RTX 4070 Reserva Nav',
      serial_number: null,
      condition: 'used' as const,
      operational_status: 'available' as const,
      currency_code: 'BRL' as const,
      entry_date: '2026-12-01',
      allocated_cost_cents: parseMoneyCents(110000),
      listed_price_cents: parseMoneyCents(150000),
      origin_acquisition_id: 'acq-res-1',
      version: 3,
      notes: null,
      source_system: 'app' as const,
      recorded_by_source: 'user' as const,
      created_by: 'user-1',
      recorded_at: '2026-12-01T10:00:00Z',
      updated_at: '2026-12-01T10:00:00Z',
    }
    const sampleRow = {
      item: sampleItem,
      origin: {
        acquisitionId: 'acq-res-1',
        title: 'Compra RTX Reserva',
        acquisitionType: 'single_item' as const,
        competenceDate: '2026-12-01',
        contractedAmountCents: parseMoneyCents(110000),
      },
      costState: 'declared' as const,
      isPhysical: true,
      isAvailable: true,
      ageState: 'known' as const,
      ageDays: 10,
      directCostCents: parseMoneyCents(0),
      directCostEntryCount: 0,
      totalCostCents: parseMoneyCents(110000),
    }

    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'user-1', email: 'owner@exemplo.invalid' },
    })

    const fakeInventory: InventoryService = {
      queryInventory: vi.fn(async () => ({
        ok: true as const,
        data: {
          items: [sampleRow],
          filtered: {
            total: 1,
            physical: 1,
            available: 1,
            costMissing: 0,
            priceMissing: 0,
            ageUnavailable: 0,
          },
          company: {
            total: 1,
            physical: 1,
            available: 1,
            costMissing: 0,
            priceMissing: 0,
            ageUnavailable: 0,
          },
          businessDate: '2026-12-11',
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
        data: {
          row: sampleRow,
          origin: {
            id: 'acq-res-1',
            company_id: 'comp-1',
            acquisition_type: 'single_item' as const,
            title: 'Compra RTX Reserva',
            status: 'open' as const,
            competence_date: '2026-12-01',
            currency_code: 'BRL' as const,
            contracted_amount_cents: parseMoneyCents(110000),
            cost_allocation_method: 'manual' as const,
            cost_allocated_at: '2026-12-01T10:00:00Z',
            notes: null,
            source_system: 'app' as const,
            recorded_by_source: 'user' as const,
            created_by: 'user-1',
            recorded_at: '2026-12-01T10:00:00Z',
            updated_at: '2026-12-01T10:00:00Z',
          },
          events: [],
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
        },
      })),
      changeListedPrice: vi.fn(),
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    const fakeFinance = {
      queryOverview: vi.fn(async () => ({
        ok: true as const,
        data: {
          companyId: 'comp-1',
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          hasOpeningBalance: false,
          acquisitionCoverage: null,
          cashCompany: {
            entryCount: 1,
            totalInflowsCents: 50000n,
            totalOutflowsCents: 0n,
            netRegisteredMovementsCents: 50000n,
          },
          cashFiltered: {
            entryCount: 1,
            totalInflowsCents: 50000n,
            totalOutflowsCents: 0n,
            netRegisteredMovementsCents: 50000n,
            byOrigin: {
              acquisition_supplier: 0n,
              acquisition_freight: 0n,
              direct_item_cost: 0n,
              general_expense: 0n,
              reservation_receipt: 50000n,
              reservation_refund: 0n,
            },
          },
          obligationsSummary: {
            totalCount: 0,
            openCount: 0,
            partiallyPaidCount: 0,
            paidCount: 0,
            totalExpectedRemainingCents: 0n,
            overdueCount: 0,
            overdueRemainingCents: 0n,
            noDueDateOpenCount: 0,
          },
          obligationsFilteredTotal: 0,
          obligations: [],
          cashEntries: [
            {
              id: 'ce-res-1',
              companyId: 'comp-1',
              entryDirection: 'inflow' as const,
              entryOrigin: 'reservation_receipt' as const,
              obligationId: null,
              settlementId: null,
              originAcquisitionId: null,
              originItemId: null,
              originCostEntryId: null,
              originReservationId: 'res-nav-1',
              reservationPaymentId: 'rpay-1',
              reservationRefundId: null,
              effectiveDate: '2026-12-11',
              currencyCode: 'BRL' as const,
              amountCents: parseMoneyCents(50000),
              paymentMethod: 'pix' as const,
              description: 'Sinal de reserva · Cliente Nav',
              reconciliationStatus: 'unreconciled' as const,
              actorUserId: 'user-1',
              actorSource: 'user' as const,
              recordedAt: '2026-12-11T10:00:00Z',
              counterpartyName: 'Cliente Nav',
              obligationCompetenceDate: null,
              obligationDueDate: null,
              acquisitionTitle: null,
              itemSku: null,
              itemTitle: null,
              reservationCustomerName: 'Cliente Nav',
            },
          ],
          unlinkedDirectCosts: [],
        },
      })),
      getObligationDetail: vi.fn(),
      createObligation: vi.fn(),
      recordSettlement: vi.fn(),
      checkCommandResult: vi.fn(),
      abandonCommand: vi.fn(),
    }

    const getEligibleItemsByIdsSpy = vi.fn(async () => ({
      ok: true as const,
      data: {
        items: [sampleRow],
        unavailableItemIds: [],
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
      },
    }))

    const fakeReservations: ReservationsService = {
      listReservations: vi.fn(async () => ({
        ok: true as const,
        data: {
          companyId: 'comp-1',
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          totals: {
            totalCount: 1,
            openCount: 1,
            expiredPendingCount: 0,
            cancelledCount: 0,
            expiredCount: 0,
            openAgreedTotalCents: 150000n,
            openNetReceivedTotalCents: 50000n,
            openRemainingTotalCents: 100000n,
            unlinkedLegacyReservedItemCount: 0,
          },
          filteredTotalCount: 1,
          limit: 25,
          offset: 0,
          hasMore: false,
          items: [],
          legacyReservedItems: [],
        },
      })),
      getReservationDetail: vi.fn(async () => ({
        ok: true as const,
        data: {
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          reservation: {
            id: 'res-nav-1',
            companyId: 'comp-1',
            status: 'open' as const,
            displayState: 'open' as const,
            isExpiredPending: false,
            version: 2,
            customerName: 'Cliente Nav',
            customerContact: null,
            currencyCode: 'BRL' as const,
            agreedAmountCents: parseMoneyCents(150000),
            totalReceivedCents: 50000n,
            totalRefundedCents: 0n,
            netReceivedCents: parseMoneyCents(50000),
            retainedAmountCents: parseMoneyCents(0),
            remainingAgreedCents: parseMoneyCents(100000),
            unsettledDepositCents: parseMoneyCents(50000),
            depositHandlingStatus: 'pending_settlement' as const,
            expiresOn: '2026-12-20',
            itemCount: 1,
            itemSkus: [sampleItem.sku],
            installmentCount: 0,
            overdueInstallmentCount: 0,
            nextDueDate: null,
            notes: null,
            closedAt: null,
            closedAction: null,
            closedReason: null,
            closedBy: null,
            createdBy: 'user-1',
            recordedAt: '2026-12-11T10:00:00Z',
            updatedAt: '2026-12-11T10:00:00Z',
          },
          items: [
            {
              reservationItemId: 'ri-1',
              itemId: sampleItem.id,
              sku: sampleItem.sku,
              title: sampleItem.title,
              category: sampleItem.category,
              condition: sampleItem.condition,
              operationalStatus: 'reserved' as const,
              itemVersion: sampleItem.version + 1,
              allocatedCostCents: sampleItem.allocated_cost_cents,
              directCostCents: parseMoneyCents(0),
              totalCostCents: sampleItem.allocated_cost_cents,
              listedPriceCents: sampleItem.listed_price_cents,
              originAcquisitionId: 'acq-res-1',
              originAcquisitionTitle: 'Compra RTX Reserva',
              reservedAt: '2026-12-11T10:00:00Z',
              releasedAt: null,
            },
          ],
          installments: [],
          payments: [
            {
              id: 'rpay-1',
              reservationId: 'res-nav-1',
              installmentId: null,
              paymentKind: 'deposit' as const,
              amountCents: parseMoneyCents(50000),
              refundedAmountCents: parseMoneyCents(0),
              refundableRemainingCents: parseMoneyCents(50000),
              effectiveDate: '2026-12-11',
              paymentMethod: 'pix' as const,
              cashEntryId: 'ce-res-1',
              reconciliationStatus: 'unreconciled' as const,
              notes: null,
              actorUserId: 'user-1',
              actorSource: 'user' as const,
              recordedAt: '2026-12-11T10:00:00Z',
            },
          ],
          refunds: [],
          depositResolution: {
            handlingStatus: 'pending_settlement' as const,
            totalReceivedCents: 50000n,
            totalRefundedCents: 0n,
            netReceivedCents: parseMoneyCents(50000),
            retainedAmountCents: parseMoneyCents(0),
            unsettledBalanceCents: parseMoneyCents(50000),
            retentionConfirmedAt: null,
            retentionConfirmedBy: null,
            retentionReason: null,
          },
        },
      })),
      queryEligibleItems: vi.fn(async () => ({
        ok: true as const,
        data: {
          items: [sampleRow],
          totalCount: 1,
          limit: 25,
          offset: 0,
          hasMore: false,
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
        },
      })),
      getEligibleItemsByIds: getEligibleItemsByIdsSpy,
      createReservation: vi.fn(),
      recordPayment: vi.fn(),
      recordRefund: vi.fn(),
      closeReservation: vi.fn(),
      checkCommandResult: vi.fn(),
      abandonCommand: vi.fn(),
    }

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={null}
        inventoryServiceOverride={fakeInventory}
        financeServiceOverride={fakeFinance}
        reservationsServiceOverride={fakeReservations}
        configurationIssueOverride={null}
      />,
    )

    // 1. Estoque -> detalhe da unidade disponível -> Reservar unidade -> consulta pontual por ID
    await user.click(await screen.findByRole('button', { name: 'Consultar estoque' }))
    const detailBtns = await screen.findAllByRole('button', {
      name: /Ver detalhe de RTX 4070 Reserva Nav/i,
    })
    await user.click(detailBtns[0]!)
    await user.click(await screen.findByRole('button', { name: 'Reservar unidade' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: /Nova reserva/i }),
    ).toBeInTheDocument()
    expect(getEligibleItemsByIdsSpy).toHaveBeenCalledWith('comp-1', ['item-res-nav-1'])

    // 2. Financeiro -> entrada de caixa de reserva -> Ver reserva -> Voltar ao financeiro
    const bottomNav = screen.getByRole('navigation', { name: 'Navegação inferior' })
    await user.click(within(bottomNav).getByRole('button', { name: 'Financeiro' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Financeiro' })).toBeInTheDocument()

    await user.click(await screen.findByRole('button', { name: /Ver reserva/i }))
    expect(
      await screen.findByRole('heading', { level: 1, name: /Reserva de Cliente Nav/i }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Voltar ao financeiro' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Financeiro' })).toBeInTheDocument()
  })

  it('NEG-02 · integra Vendas no shell (Estoque -> Vender unidade, Financeiro -> Ver venda -> voltar) e limpa marcadores e controllers de venda ao sair', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()
    clearAllPendingSaleCommandMarkers()
    resetAllPendingSaleControllers()

    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'u-1', email: 'owner@exemplo.invalid' },
      companyAccess: {
        status: 'authorized',
        company: {
          companyId: 'comp-1',
          companyName: 'Empresa NEG-02',
          role: 'owner',
          timezone: 'America/Sao_Paulo',
        },
      },
    })

    const sampleRow = {
      item: {
        id: 'item-sale-nav-1',
        company_id: 'comp-1',
        origin_acquisition_id: 'acq-1',
        sku: 'GPU-SALE-01',
        category: 'GPU',
        title: 'RTX 4070 Venda Nav',
        brand: 'NVIDIA',
        model: 'RTX 4070',
        serial_number: null,
        condition: 'used' as const,
        operational_status: 'available' as const,
        entry_date: '2026-12-01',
        currency_code: 'BRL' as const,
        allocated_cost_cents: parseMoneyCents(60000),
        listed_price_cents: parseMoneyCents(90000),
        notes: null,
        recorded_by_source: 'user' as const,
        created_by: 'u-1',
        recorded_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-01T10:00:00Z',
        version: 2,
      },
      origin: null,
      costState: 'declared' as const,
      directCostCents: parseMoneyCents(5000),
      directCostEntryCount: 1,
      totalCostCents: parseMoneyCents(65000),
      isPhysical: true,
      isAvailable: true,
      ageState: 'known' as const,
      ageDays: 10,
    }

    const fakeInventory: InventoryService = {
      queryInventory: vi.fn(async () => ({
        ok: true as const,
        data: {
          items: [sampleRow],
          filtered: { total: 1, physical: 1, available: 1, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
          company: { total: 1, physical: 1, available: 1, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
          businessDate: '2026-12-11',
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
        data: {
          row: sampleRow,
          origin: null,
          events: [],
          costEntries: [],
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
        },
      })),
      changeListedPrice: vi.fn(),
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    const mockSales = createMockSalesService()
    const detail = saleDetail({
      sale: saleSummary({ id: 'sale-nav-1', customerName: 'Comprador Financeiro Nav' }),
    })
    mockSales.getSaleDetail.mockResolvedValue({ ok: true, data: detail })
    mockSales.getEligibleItemsByIds.mockResolvedValue({
      ok: true,
      data: {
        businessDate: '2026-12-11',
        timezone: 'America/Sao_Paulo',
        items: [sampleRow],
        unavailableItemIds: [],
      },
    })

    const fakeFinance = {
      queryOverview: vi.fn(async () => ({
        ok: true as const,
        data: {
          companyId: 'comp-1',
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          hasOpeningBalance: false,
          acquisitionCoverage: null,
          cashCompany: {
            entryCount: 1,
            totalInflowsCents: 87000n,
            totalOutflowsCents: 0n,
            netRegisteredMovementsCents: 87000n,
          },
          cashFiltered: {
            entryCount: 1,
            totalInflowsCents: 87000n,
            totalOutflowsCents: 0n,
            netRegisteredMovementsCents: 87000n,
            byOrigin: {
              acquisition_supplier: 0n,
              acquisition_freight: 0n,
              direct_item_cost: 0n,
              general_expense: 0n,
              reservation_receipt: 0n,
              reservation_refund: 0n,
              sale_receipt: 87000n,
              sale_fee_settlement: 0n,
              sale_freight_settlement: 0n,
            },
          },
          obligationsSummary: {
            totalCount: 0,
            openCount: 0,
            partiallyPaidCount: 0,
            paidCount: 0,
            totalExpectedRemainingCents: 0n,
            overdueCount: 0,
            overdueRemainingCents: 0n,
            noDueDateOpenCount: 0,
          },
          obligationsFilteredTotal: 0,
          obligations: [],
          cashEntries: [
            {
              id: 'ce-sale-1',
              companyId: 'comp-1',
              entryDirection: 'inflow' as const,
              entryOrigin: 'sale_receipt' as const,
              settlementId: null,
              obligationId: null,
              originAcquisitionId: null,
              originItemId: null,
              originCostEntryId: null,
              originReservationId: null,
              reservationPaymentId: null,
              reservationRefundId: null,
              originSaleId: 'sale-nav-1',
              saleReceiptId: 'rc-1',
              saleChargeSettlementId: null,
              effectiveDate: '2026-12-11',
              currencyCode: 'BRL' as const,
              amountCents: parseMoneyCents(87000),
              description: 'Recebimento de venda (líquido após retenção)',
              paymentMethod: 'pix' as const,
              reconciliationStatus: 'unreconciled' as const,
              actorUserId: 'u-1',
              actorSource: 'user' as const,
              recordedAt: '2026-12-11T15:00:00Z',
              counterpartyName: 'Comprador Financeiro Nav',
              obligationCompetenceDate: null,
              obligationDueDate: null,
              acquisitionTitle: null,
              itemSku: null,
              itemTitle: null,
              reservationCustomerName: null,
              saleCustomerName: 'Comprador Financeiro Nav',
            },
          ],
          unlinkedDirectCostsTotal: 0,
          unlinkedDirectCosts: [],
        },
      })),
      getObligationDetail: vi.fn(),
      createObligation: vi.fn(),
      recordSettlement: vi.fn(),
      checkCommandResult: vi.fn(),
      abandonCommand: vi.fn(),
    }

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={null}
        inventoryServiceOverride={fakeInventory}
        financeServiceOverride={fakeFinance}
        reservationsServiceOverride={null}
        salesServiceOverride={mockSales}
        configurationIssueOverride={null}
      />,
    )

    // Navegação inferior tem os 6 destinos operacionais e lateral tem 11 (com Alertas) (incluindo Trocas, Inteligência, Importação e Aparência)
    const bottomNav = await screen.findByRole('navigation', { name: 'Navegação inferior' })
    expect(within(bottomNav).getAllByRole('button')).toHaveLength(6)
    expect(within(bottomNav).getByRole('button', { name: 'Vendas' })).toBeInTheDocument()
    expect(within(bottomNav).queryByRole('button', { name: 'Importação' })).not.toBeInTheDocument()
    const mainNav = screen.getByRole('navigation', { name: 'Navegação principal' })
    expect(within(mainNav).getAllByRole('button')).toHaveLength(11)
    expect(within(mainNav).getByRole('button', { name: 'Trocas' })).toBeInTheDocument()
    expect(within(mainNav).getByRole('button', { name: 'Importação' })).toBeInTheDocument()

    // 1. Estoque -> detalhe da unidade disponível -> Vender unidade -> consulta pontual por ID
    await user.click(screen.getByRole('button', { name: 'Consultar estoque' }))
    const detailBtns = await screen.findAllByRole('button', {
      name: /Ver detalhe de RTX 4070 Venda Nav/i,
    })
    await user.click(detailBtns[0]!)
    await user.click(await screen.findByRole('button', { name: 'Vender unidade' }))
    expect(await screen.findByRole('heading', { level: 1, name: /Nova venda/i })).toBeInTheDocument()
    expect(mockSales.getEligibleItemsByIds).toHaveBeenCalledWith('comp-1', ['item-sale-nav-1'])

    // 2. Financeiro -> entrada de caixa de venda -> Ver venda -> Voltar ao financeiro
    await user.click(within(bottomNav).getByRole('button', { name: 'Financeiro' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Financeiro' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /Ver venda/i }))
    expect(
      await screen.findByRole('heading', { level: 1, name: /Venda para Comprador Financeiro Nav/i }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Voltar ao financeiro' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Financeiro' })).toBeInTheDocument()

    // 3. Semeia marcador opaco de venda e controller em memória -> sair limpa ambos
    savePendingSaleCommandMarker('u-1', 'comp-1', {
      commandType: 'confirm_sale',
      idempotencyKey: 'neg02-signout-marker',
      startedAt: '2026-12-11T15:10:00Z',
    })
    const saleController = getPendingSaleController(mockSales, 'u-1', 'comp-1')
    saleController.sync()
    expect(saleController.getSnapshot().marker?.idempotencyKey).toBe('neg02-signout-marker')

    const signOutButtons = screen.getAllByRole('button', { name: 'Sair' })
    await user.click(signOutButtons[0]!)
    expect(await screen.findByRole('button', { name: /Entrar/i })).toBeInTheDocument()
    expect(loadPendingSaleCommandMarker('u-1', 'comp-1')).toBeNull()
    expect(saleController.getSnapshot().marker).toBeNull()
  })

  it('NEG-03 · integra Trocas no shell (Estoque -> Trocar unidade por ID, Financeiro -> Ver troca -> voltar) e limpa marcadores/controllers ao sair', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()
    clearAllPendingExchangeCommandMarkers()
    resetAllPendingExchangeControllers()

    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'u-ex-1', email: 'dono-troca@exemplo.invalid' },
      companyAccess: {
        status: 'authorized',
        company: {
          companyId: 'comp-ex-1',
          companyName: 'Empresa Troca Shell',
          timezone: 'America/Sao_Paulo',
          role: 'owner',
        },
      },
    })

    const mockExchanges = createMockExchangesService()
    mockExchanges.getExchangeDetail.mockResolvedValue({
      ok: true,
      data: exchangeDetail({
        exchange: {
          ...exchangeDetail().exchange,
          id: 'exch-nav-1',
          counterpartyName: 'Parceiro Troca Nav',
        },
      }),
    })

    const navItem = {
      id: 'item-ex-nav-1',
      company_id: 'comp-ex-1',
      origin_acquisition_id: 'acq-ex-1',
      sku: 'SKU-EX-NAV-1',
      category: 'GPU',
      title: 'RTX 4060 Troca Nav',
      brand: 'NVIDIA',
      model: '4060',
      serial_number: null,
      condition: 'used' as const,
      operational_status: 'available' as const,
      entry_date: '2026-12-01',
      currency_code: 'BRL' as const,
      allocated_cost_cents: parseMoneyCents(100000),
      listed_price_cents: parseMoneyCents(130000),
      notes: null,
      recorded_by_source: 'user' as const,
      created_by: 'u-ex-1',
      recorded_at: '2026-12-01T10:00:00Z',
      updated_at: '2026-12-01T10:00:00Z',
      version: 2,
    }
    const navRow = {
      item: navItem,
      origin: null,
      costState: 'declared' as const,
      directCostCents: parseMoneyCents(0),
      directCostEntryCount: 0,
      totalCostCents: parseMoneyCents(100000),
      isPhysical: true,
      isAvailable: true,
      ageState: 'known' as const,
      ageDays: 10,
    }

    const fakeInventory: InventoryService = {
      queryInventory: vi.fn(async () => ({
        ok: true as const,
        data: {
          items: [navRow],
          filtered: { total: 1, physical: 1, available: 1, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
          company: { total: 1, physical: 1, available: 1, costMissing: 0, priceMissing: 0, ageUnavailable: 0 },
          businessDate: '2026-12-11',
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
        data: { row: navRow, origin: null, events: [], costEntries: [], businessDate: '2026-12-11', timezone: 'America/Sao_Paulo' },
      })),
      changeListedPrice: vi.fn(),
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }

    const fakeFinance: FinanceService = {
      queryOverview: vi.fn(async () => ({
        ok: true as const,
        data: {
          companyId: 'comp-ex-1',
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          hasOpeningBalance: false,
          cashCompany: { entryCount: 1, totalInflowsCents: 30000n, totalOutflowsCents: 0n, netRegisteredMovementsCents: 30000n },
          cashFiltered: {
            entryCount: 1,
            totalInflowsCents: 30000n,
            totalOutflowsCents: 0n,
            netRegisteredMovementsCents: 30000n,
            byOrigin: {
              acquisition_supplier: 0n,
              acquisition_freight: 0n,
              direct_item_cost: 0n,
              general_expense: 0n,
              exchange_boot_receipt: 30000n,
            },
          },
          obligationsSummary: {
            totalCount: 0, openCount: 0, partiallyPaidCount: 0, paidCount: 0,
            totalExpectedRemainingCents: 0n, overdueCount: 0, overdueRemainingCents: 0n, noDueDateOpenCount: 0,
          },
          obligationsFilteredTotal: 0,
          obligations: [],
          cashEntries: [
            {
              id: 'ce-boot-nav-1',
              companyId: 'comp-ex-1',
              entryDirection: 'inflow' as const,
              entryOrigin: 'exchange_boot_receipt' as const,
              settlementId: null,
              obligationId: null,
              originAcquisitionId: null,
              originItemId: null,
              originCostEntryId: null,
              originExchangeId: 'exch-nav-1',
              exchangeBootSettlementId: 'boot-set-1',
              effectiveDate: '2026-12-10',
              currencyCode: 'BRL' as const,
              amountCents: parseMoneyCents(30000),
              description: 'Volta recebida em troca: GPU-A -> GPU-B',
              paymentMethod: 'pix' as const,
              reconciliationStatus: 'unreconciled' as const,
              actorUserId: 'u-ex-1',
              actorSource: 'user' as const,
              recordedAt: '2026-12-10T15:00:00Z',
              counterpartyName: 'Parceiro Troca Nav',
              obligationCompetenceDate: null,
              obligationDueDate: null,
              acquisitionTitle: null,
              itemSku: null,
              itemTitle: null,
              exchangeCounterpartyName: 'Parceiro Troca Nav',
            },
          ],
          unlinkedDirectCostsTotal: 0,
          unlinkedDirectCosts: [],
          acquisitionCoverage: null,
        },
      })),
      getObligationDetail: vi.fn(),
      createObligation: vi.fn(),
      recordSettlement: vi.fn(),
      checkCommandResult: vi.fn(),
      abandonCommand: vi.fn(),
    }

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={null}
        inventoryServiceOverride={fakeInventory}
        financeServiceOverride={fakeFinance}
        reservationsServiceOverride={null}
        salesServiceOverride={null}
        exchangesServiceOverride={mockExchanges}
        configurationIssueOverride={null}
      />,
    )

    // 1. Estoque -> detalhe da unidade disponível -> Trocar unidade -> initialDeliveredItemIds via getEligibleItemsByIds
    await user.click(await screen.findByRole('button', { name: 'Consultar estoque' }))
    const detailBtns = await screen.findAllByRole('button', { name: /Ver detalhe de RTX 4060 Troca Nav/i })
    await user.click(detailBtns[0]!)
    await user.click(await screen.findByRole('button', { name: 'Trocar unidade' }))
    expect(await screen.findByRole('heading', { level: 1, name: /Nova troca/i })).toBeInTheDocument()
    expect(mockExchanges.getEligibleItemsByIds).toHaveBeenCalledWith('comp-ex-1', ['item-ex-nav-1'])

    // 2. Financeiro -> entrada de caixa de volta -> Ver troca -> Voltar ao financeiro
    const bottomNav = screen.getByRole('navigation', { name: 'Navegação inferior' })
    await user.click(within(bottomNav).getByRole('button', { name: 'Financeiro' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Financeiro' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /Ver troca/i }))
    expect(await screen.findByRole('heading', { level: 1, name: /Troca de/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Voltar ao financeiro' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Financeiro' })).toBeInTheDocument()

    // 3. Semeia marcador opaco de troca e controller em memória -> sair limpa ambos
    savePendingExchangeCommandMarker('u-ex-1', 'comp-ex-1', {
      commandType: 'confirm_exchange',
      idempotencyKey: 'neg03-signout-marker',
      startedAt: '2026-12-11T18:00:00Z',
    })
    const exchangeController = getPendingExchangeController(mockExchanges, 'u-ex-1', 'comp-ex-1')
    exchangeController.sync()
    expect(exchangeController.getSnapshot().marker?.idempotencyKey).toBe('neg03-signout-marker')

    const signOutButtons = screen.getAllByRole('button', { name: 'Sair' })
    await user.click(signOutButtons[0]!)
    expect(await screen.findByRole('button', { name: /Entrar/i })).toBeInTheDocument()
    expect(loadPendingExchangeCommandMarker('u-ex-1', 'comp-ex-1')).toBeNull()
    expect(exchangeController.getSnapshot().marker).toBeNull()
  })

  it('NEG-03 · preserva retorno ao detalhe específico quando a navegação parte da lista (Troca → Venda → Troca e Venda → Troca → Venda)', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()
    clearAllPendingExchangeCommandMarkers()
    resetAllPendingExchangeControllers()
    clearAllPendingSaleCommandMarkers()
    resetAllPendingSaleControllers()

    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'u-sym-1', email: 'simetrico@exemplo.invalid' },
      companyAccess: {
        status: 'authorized',
        company: {
          companyId: 'comp-sym-1',
          companyName: 'Empresa Retorno Simétrico',
          timezone: 'America/Sao_Paulo',
          role: 'owner',
        },
      },
    })

    const exchSummary1 = exchangeSummary({
      id: 'exch-list-1',
      companyId: 'comp-sym-1',
      exchangeDate: '2026-12-03',
      counterpartyName: 'Parceiro Lista Alfa',
    })
    const exchSummary2 = exchangeSummary({
      id: 'exch-list-2',
      companyId: 'comp-sym-1',
      exchangeDate: '2026-12-07',
      counterpartyName: 'Parceiro Lista Beta',
    })

    const exchDetail2 = exchangeDetail({
      exchange: exchSummary2,
      downstreamResales: [
        {
          ...exchangeDetail().downstreamResales[0]!,
          saleId: 'sale-list-2',
        },
      ],
    })

    const mockExchanges = createMockExchangesService()
    mockExchanges.listExchanges.mockResolvedValue({
      ok: true as const,
      data: exchangesPage({
        companyId: 'comp-sym-1',
        filteredTotalCount: 2,
        items: [exchSummary1, exchSummary2],
      }),
    })
    mockExchanges.getExchangeDetail.mockImplementation(async (_companyId, exchangeId) => ({
      ok: true as const,
      data:
        exchangeId === 'exch-list-2'
          ? exchDetail2
          : exchangeDetail({ exchange: exchSummary1, downstreamResales: [] }),
    }))

    const saleSummary1 = saleSummary({
      id: 'sale-list-1',
      companyId: 'comp-sym-1',
      customerName: 'Comprador Lista Alfa',
    })
    const saleSummary2 = saleSummary({
      id: 'sale-list-2',
      companyId: 'comp-sym-1',
      customerName: 'Comprador Revenda Beta',
    })

    const baseSaleDetail = saleDetail({
      sale: saleSummary2,
    })
    const saleDetail2 = {
      ...baseSaleDetail,
      lines: baseSaleDetail.lines.map((line) => ({
        ...line,
        originExchangeId: 'exch-list-2',
        costOrigin: 'exchange_carried_cost' as const,
      })),
    }

    const mockSales = createMockSalesService()
    mockSales.listSales.mockResolvedValue({
      ok: true as const,
      data: salesPage({
        companyId: 'comp-sym-1',
        filteredTotalCount: 2,
        items: [saleSummary1, saleSummary2],
      }),
    })
    mockSales.getSaleDetail.mockImplementation(async (_companyId, saleId) => ({
      ok: true as const,
      data: saleId === 'sale-list-2' ? saleDetail2 : saleDetail({ sale: saleSummary1 }),
    }))

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={null}
        inventoryServiceOverride={null}
        financeServiceOverride={null}
        reservationsServiceOverride={null}
        salesServiceOverride={mockSales}
        exchangesServiceOverride={mockExchanges}
        configurationIssueOverride={null}
      />,
    )

    // Caminho 1: Troca aberta internamente pela lista -> Abrir venda -> Voltar à troca -> retorna à troca específica (exch-list-2)
    const mainNav = await screen.findByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(mainNav).getByRole('button', { name: 'Trocas' }))
    const openBetaExchangeBtn = await screen.findByRole('button', {
      name: /Abrir troca: 07\/12\/2026/i,
    })
    await user.click(openBetaExchangeBtn)
    expect(await screen.findByRole('heading', { level: 1, name: /Troca de 07\/12\/2026/i })).toBeInTheDocument()

    await user.click(await screen.findByRole('button', { name: /Abrir venda/i }))
    expect(
      await screen.findByRole('heading', { level: 1, name: /Venda para Comprador Revenda Beta/i }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Voltar à troca' }))
    expect(await screen.findByRole('heading', { level: 1, name: /Troca de 07\/12\/2026/i })).toBeInTheDocument()
    expect(screen.getByText(/Parceiro Lista Beta/i)).toBeInTheDocument()
    // E a partir da troca restaurada, "Voltar às trocas" retorna à lista normalmente
    await user.click(screen.getByRole('button', { name: 'Voltar às trocas' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Trocas' })).toBeInTheDocument()

    // Caminho 2 (simétrico): Venda aberta internamente pela lista -> Ver troca de origem -> Voltar à venda -> retorna à venda específica (sale-list-2)
    await user.click(within(mainNav).getByRole('button', { name: 'Vendas' }))
    const openBetaSaleBtns = await screen.findAllByRole('button', {
      name: /Comprador Revenda Beta/i,
    })
    await user.click(openBetaSaleBtns[0]!)
    expect(
      await screen.findByRole('heading', { level: 1, name: /Venda para Comprador Revenda Beta/i }),
    ).toBeInTheDocument()

    await user.click(await screen.findByRole('button', { name: /Ver troca de origem/i }))
    expect(await screen.findByRole('heading', { level: 1, name: /Troca de 07\/12\/2026/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Voltar à venda' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: /Venda para Comprador Revenda Beta/i }),
    ).toBeInTheDocument()
    // E a partir da venda restaurada, "Voltar às vendas" retorna à lista normalmente
    await user.click(screen.getByRole('button', { name: 'Voltar às vendas' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Vendas e recebíveis' })).toBeInTheDocument()
  })

  it('MIG-01 · integra prévia local no App (atalho Início + barra 6 itens), processa XLSX/CSV sintéticos com arquivo rejeitado (CA-24/25/26/30/34) e não chama serviços operacionais', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()

    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'u-mig-1', email: 'mig01@exemplo.invalid' },
      companyAccess: {
        status: 'authorized',
        company: {
          companyId: 'comp-mig-1',
          companyName: 'Loja Migração Sintética',
          timezone: 'America/Sao_Paulo',
          role: 'owner',
        },
      },
    })

    const acquisitionsSpy: AcquisitionsService = {
      listAcquisitions: vi.fn(),
      getAcquisitionDetail: vi.fn(),
      createAcquisition: vi.fn(),
      completeInitialCostAllocation: vi.fn(),
    }
    const inventorySpy: InventoryService = {
      queryInventory: vi.fn(),
      listOriginOptions: vi.fn(),
      getItemDetail: vi.fn(),
      changeListedPrice: vi.fn(),
      checkPriceChange: vi.fn(),
      abandonPriceChange: vi.fn(),
    }
    const financeSpy: FinanceService = {
      queryOverview: vi.fn(),
      getObligationDetail: vi.fn(),
      createObligation: vi.fn(),
      recordSettlement: vi.fn(),
      checkCommandResult: vi.fn(),
      abandonCommand: vi.fn(),
    }
    const reservationsSpy: ReservationsService = {
      listReservations: vi.fn(),
      getReservationDetail: vi.fn(),
      queryEligibleItems: vi.fn(),
      getEligibleItemsByIds: vi.fn(),
      createReservation: vi.fn(),
      recordPayment: vi.fn(),
      recordRefund: vi.fn(),
      closeReservation: vi.fn(),
      checkCommandResult: vi.fn(),
      abandonCommand: vi.fn(),
    }
    const salesSpy = createMockSalesService()
    const exchangesSpy = createMockExchangesService()

    const escapeXml = (v: string) =>
      v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

    const buildSheetXml = (
      rows: readonly {
        rowNumber: number
        cells: readonly { ref: string; value?: string | number; formula?: string; cached?: number; styleIndex?: number }[]
      }[],
    ) => {
      const rowsXml = rows
        .map((row) => {
          const cellsXml = row.cells
            .map((cell) => {
              const s = cell.styleIndex !== undefined ? ` s="${cell.styleIndex}"` : ''
              if (cell.formula !== undefined) {
                const v = cell.cached !== undefined ? `<v>${cell.cached}</v>` : ''
                return `<c r="${cell.ref}"${s}><f>${escapeXml(cell.formula)}</f>${v}</c>`
              }
              if (typeof cell.value === 'number') {
                return `<c r="${cell.ref}"${s}><v>${cell.value}</v></c>`
              }
              return `<c r="${cell.ref}"${s} t="inlineStr"><is><t>${escapeXml(String(cell.value ?? ''))}</t></is></c>`
            })
            .join('')
          return `<row r="${row.rowNumber}">${cellsXml}</row>`
        })
        .join('')
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`
    }

    const xlsxBytes = zipSync({
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
      ),
      '_rels/.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      ),
      'xl/workbook.xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="0"/><sheets><sheet name="Agosto 2026" sheetId="1" r:id="rId1"/><sheet name="Setembro 2026" sheetId="2" r:id="rId2"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
      ),
      'xl/styles.xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="9"/><xf numFmtId="5"/><xf numFmtId="14"/></cellXfs></styleSheet>',
      ),
      'xl/printerSettings/printerSettings1.bin': new Uint8Array([0x01, 0x02, 0x03]),
      'xl/worksheets/sheet1.xml': strToU8(
        buildSheetXml([
          { rowNumber: 1, cells: [{ ref: 'A1', value: 'RELATÓRIO MENSAL SINTÉTICO - AGOSTO 2026' }] },
          {
            rowNumber: 2,
            cells: [
              { ref: 'A2', value: 'Produto Vendido' },
              { ref: 'B2', value: 'Custo Unitário' },
              { ref: 'C2', value: 'Quantidade' },
              { ref: 'D2', value: 'Custo Total' },
              { ref: 'E2', value: 'Preço de Venda Unitário' },
              { ref: 'F2', value: 'Total Venda' },
            ],
          },
          {
            rowNumber: 3,
            cells: [
              { ref: 'A3', value: 'RTX 4060 Sintética' },
              { ref: 'B3', value: 1500 },
              { ref: 'C3', value: 2 },
              { ref: 'D3', value: 3000 },
              { ref: 'E3', value: 1900 },
              { ref: 'F3', value: 3800 },
            ],
          },
          {
            rowNumber: 4,
            cells: [
              { ref: 'A4', value: 'Total Cooler 240mm' },
              { ref: 'B4', value: 250 },
              { ref: 'C4', value: 1 },
              { ref: 'D4', value: 250 },
              { ref: 'E4', value: 380 },
              { ref: 'F4', value: 380 },
            ],
          },
          {
            rowNumber: 5,
            cells: [
              { ref: 'A5', value: 'SSD Custo Zero' },
              { ref: 'B5', value: 0 },
              { ref: 'C5', value: 1 },
              { ref: 'D5', value: 0 },
              { ref: 'E5', value: 320 },
              { ref: 'F5', value: 320 },
            ],
          },
          {
            rowNumber: 6,
            cells: [
              { ref: 'A6', value: 'Fonte Qtd Vazia' },
              { ref: 'B6', value: 300 },
              { ref: 'E6', value: 450 },
            ],
          },
          {
            rowNumber: 7,
            cells: [
              { ref: 'A7', value: '9800' },
              { ref: 'B7', value: 1200 },
              { ref: 'C7', value: 1 },
              { ref: 'D7', value: 1200 },
              { ref: 'E7', value: 1500 },
              { ref: 'F7', value: 1500 },
            ],
          },
          {
            rowNumber: 18,
            cells: [
              { ref: 'A18', value: 'TOTAL' },
              { ref: 'C18', formula: 'SUM(C3:C7)', cached: 5 },
              { ref: 'D18', formula: 'SUM(D3:D7)', cached: 4450 },
              { ref: 'F18', formula: 'SUM(F3:F7)', cached: 6000 },
            ],
          },
          { rowNumber: 20, cells: [{ ref: 'A20', value: 'DESPESAS' }] },
          {
            rowNumber: 21,
            cells: [
              { ref: 'A21', value: 'Taxa anúncio 10%' },
              { ref: 'B21', value: 0.1, styleIndex: 1 },
              { ref: 'F21', value: 600 },
            ],
          },
          {
            rowNumber: 22,
            cells: [
              { ref: 'A22', value: 'Relatório Final' },
              { ref: 'F22', value: 5400 },
            ],
          },
        ]),
      ),
      'xl/worksheets/sheet2.xml': strToU8(
        buildSheetXml([
          {
            rowNumber: 1,
            cells: [
              { ref: 'A1', value: 'Produto Vendido' },
              { ref: 'B1', value: 'Custo Unitário' },
              { ref: 'C1', value: 'Quantidade' },
              { ref: 'E1', value: 'Preço de Venda Unitário' },
            ],
          },
          {
            rowNumber: 2,
            cells: [
              { ref: 'A2', value: 'Placa B650 Sintética' },
              { ref: 'B2', value: 850 },
              { ref: 'C2', value: 1 },
              { ref: 'E2', value: 1100 },
            ],
          },
          {
            rowNumber: 38,
            cells: [
              { ref: 'A38', value: 'TOTAL' },
              { ref: 'C38', value: 1 },
              { ref: 'D38', value: 850 },
              { ref: 'F38', value: 1100 },
            ],
          },
        ]),
      ),
    })

    const csvText =
      '\uFEFFProduto Vendido;Custo Unitário;Quantidade;Preço de Venda Unitário\r\n"Gabinete ""Airflow"", Preto";R$ 220,50;2;R$ 340,00\r\n'

    const xlsxFile = new File([xlsxBytes.slice().buffer], 'vendas-sinteticas-2026-08.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    const csvFile = new File([csvText], 'lote-sintetico-2026-08.csv', { type: 'text/csv' })
    const macroFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'planilha-macro.xlsm', {
      type: 'application/vnd.ms-excel.sheet.macroEnabled.12',
    })

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={acquisitionsSpy}
        inventoryServiceOverride={inventorySpy}
        financeServiceOverride={financeSpy}
        reservationsServiceOverride={reservationsSpy}
        salesServiceOverride={salesSpy}
        exchangesServiceOverride={exchangesSpy}
        configurationIssueOverride={null}
      />,
    )

    // Barra inferior mantém exatamente 6 destinos operacionais; Importação fica no Início e na barra lateral
    const bottomNav = await screen.findByRole('navigation', { name: 'Navegação inferior' })
    expect(within(bottomNav).getAllByRole('button')).toHaveLength(6)
    expect(within(bottomNav).queryByRole('button', { name: 'Importação' })).not.toBeInTheDocument()
    const mainNav = screen.getByRole('navigation', { name: 'Navegação principal' })
    expect(within(mainNav).getByRole('button', { name: 'Importação' })).toBeInTheDocument()

    // Abre pelo atalho do Início (mesmo caminho disponível em 320/390px)
    await user.click(screen.getByRole('button', { name: 'Importar planilhas' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Preparar planilhas para importação' }),
    ).toBeInTheDocument()

    const fileInput = document.getElementById('migration-file-input') as HTMLInputElement
    expect(fileInput).not.toBeNull()
    fireEvent.change(fileInput, { target: { files: [xlsxFile, macroFile, csvFile] } })

    // Arquivo com macro é rejeitado isoladamente sem derrubar XLSX e CSV válidos (CA-34)
    expect(await screen.findByText(/Arquivo recusado: planilha-macro\.xlsm/i)).toBeInTheDocument()
    expect(screen.getByText('vendas-sinteticas-2026-08.xlsx')).toBeInTheDocument()
    expect(screen.getByText('lote-sintetico-2026-08.csv')).toBeInTheDocument()

    // Avança para mapeamento e gera prévia em memória
    await user.click(screen.getByRole('button', { name: /Avançar para o mapeamento/i }))
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Conferir o mapeamento e a competência' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Gerar prévia em memória' }))
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Revisar a prévia em memória' }),
    ).toBeInTheDocument()

    // CA-24/25/26/30 na aba Agosto 2026: linhas prontas marcadas, pendentes desmarcadas, produto "Total Cooler 240mm" preservado
    expect(screen.getByText('RTX 4060 Sintética')).toBeInTheDocument()
    expect(screen.getByText('Total Cooler 240mm')).toBeInTheDocument()
    expect(screen.getByText('SSD Custo Zero')).toBeInTheDocument()
    expect(screen.getByText('Fonte Qtd Vazia')).toBeInTheDocument()
    expect(screen.getByText('9800')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Efetivar|Confirmar importação/i })).not.toBeInTheDocument()

    const rtxCheckbox = screen.getByRole('checkbox', { name: /Linha 3 · RTX 4060 Sintética/i })
    const zeroCostCheckbox = screen.getByRole('checkbox', { name: /Linha 5 · SSD Custo Zero/i })
    expect(rtxCheckbox).toBeChecked()
    expect(zeroCostCheckbox).not.toBeChecked()

    // Desmarca uma linha pronta e inclui uma pendente apenas em memória
    await user.click(rtxCheckbox)
    expect(rtxCheckbox).not.toBeChecked()
    await user.click(zeroCostCheckbox)
    expect(zeroCostCheckbox).toBeChecked()

    // Controles TOTAL (CA-24 linha 18) e Relatório Final separados + Despesa em conferência única (CA-30)
    expect(screen.getByText(/Linha 18 · TOTAL \(TOTAL\)/i)).toBeInTheDocument()
    expect(screen.getByText(/Linha 22 · Relatório Final \(relatório final\)/i)).toBeInTheDocument()
    expect(screen.getByText('Taxa anúncio 10%')).toBeInTheDocument()
    expect(
      screen.getByText(/Despesas e custos variáveis \(1\) em linha única de conferência/i),
    ).toBeInTheDocument()

    // Nenhuma chamada aos serviços operacionais durante toda a preparação
    expect(acquisitionsSpy.createAcquisition).not.toHaveBeenCalled()
    expect(acquisitionsSpy.listAcquisitions).not.toHaveBeenCalled()
    expect(inventorySpy.queryInventory).not.toHaveBeenCalled()
    expect(financeSpy.queryOverview).not.toHaveBeenCalled()
    expect(reservationsSpy.listReservations).not.toHaveBeenCalled()
    expect(salesSpy.listSales).not.toHaveBeenCalled()
    expect(exchangesSpy.listExchanges).not.toHaveBeenCalled()
  })

  it('MIG-01 · passa AbortSignal e sessionContext, cancela leitura e limpa preparação no logout e na troca de empresa', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()

    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'u-mig-scope', email: 'escopo@exemplo.invalid' },
      companyAccess: {
        status: 'authorized',
        company: {
          companyId: 'comp-a',
          companyName: 'Empresa Alfa',
          timezone: 'America/Sao_Paulo',
          role: 'owner',
        },
      },
    })

    const capturedSignals: AbortSignal[] = []
    const capturedContexts: (ParseLocalMigrationBatchOptions['sessionContext'] | undefined)[] = []
    const pendingResolver: { fn: ((result: BatchParseResult) => void) | null } = { fn: null }

    const controlledParser: ParseBrowserMigrationBatch = vi.fn(async (_files, options) => {
      if (options?.signal) {
        capturedSignals.push(options.signal)
      }
      capturedContexts.push(options?.sessionContext)
      return new Promise<BatchParseResult>((resolve) => {
        pendingResolver.fn = resolve
      })
    })

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={null}
        inventoryServiceOverride={null}
        financeServiceOverride={null}
        reservationsServiceOverride={null}
        salesServiceOverride={null}
        exchangesServiceOverride={null}
        parseBrowserMigrationBatchOverride={controlledParser}
        configurationIssueOverride={null}
      />,
    )

    const mainNav = await screen.findByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(mainNav).getByRole('button', { name: 'Importação' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Preparar planilhas para importação' }),
    ).toBeInTheDocument()

    const fileInput = document.getElementById('migration-file-input') as HTMLInputElement
    const sampleCsv = new File(['Produto;Qtd\nSSD;1\n'], 'lote-escopo.csv', { type: 'text/csv' })
    fireEvent.change(fileInput, { target: { files: [sampleCsv] } })

    expect(await screen.findByText(/Lendo 1 arquivo\(s\) no navegador/i)).toBeInTheDocument()
    expect(capturedSignals).toHaveLength(1)
    expect(capturedSignals[0]?.aborted).toBe(false)
    expect(capturedContexts[0]).toEqual({
      existingFileCount: 0,
      existingTotalBytes: 0,
      existingTotalCells: 0,
      existingHashesByFileId: {},
      existingFileNamesByFileId: {},
      nextOccurrenceByHash: {},
    })

    // Logout durante leitura em curso aborta o AbortSignal e desmonta a preparação
    const signOutButtons = screen.getAllByRole('button', { name: 'Sair' })
    await user.click(signOutButtons[0]!)
    expect(await screen.findByRole('heading', { level: 1, name: /Entrar no Lote a Lote/i })).toBeInTheDocument()
    expect(capturedSignals[0]?.aborted).toBe(true)

    // Resposta tardia da leitura abortada não vaza para a nova sessão (outra empresa)
    pendingResolver.fn?.({
      outcomes: [],
      batchErrors: [],
      duplicateContentGroups: [],
      usage: { filesCount: 0, totalBytes: 0, totalCells: 0 },
    })

    fakeAuth.setCompanyAccess({
      status: 'authorized',
      company: {
        companyId: 'comp-b',
        companyName: 'Empresa Beta',
        timezone: 'America/Sao_Paulo',
        role: 'owner',
      },
    })

    await user.type(screen.getByLabelText('E-mail'), 'escopo@exemplo.invalid')
    await user.type(screen.getByLabelText('Senha'), 'SenhaSegura123!')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Empresa Beta' })).toBeInTheDocument()
    const mainNavBeta = screen.getByRole('navigation', { name: 'Navegação principal' })
    await user.click(within(mainNavBeta).getByRole('button', { name: 'Importação' }))
    await waitFor(() => {
      expect(screen.getByText(/Nenhum arquivo na sessão ainda/i)).toBeInTheDocument()
    })
  })

  it('MIG-02: direciona para Importação quando há marcador opaco pendente após recarga e limpa marcadores/controladores ao sair', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()
    const fakeAuth = createFakeAuthService({
      initialUser: { id: 'u-mig-02', email: 'mig02@exemplo.invalid' },
      companyAccess: {
        status: 'authorized',
        company: {
          companyId: 'comp-mig-02',
          companyName: 'Empresa MIG-02 Shell',
          timezone: 'America/Sao_Paulo',
          role: 'owner',
        },
      },
    })
    const mockMigService = createFakeMigrationService()

    savePendingMigrationCommandMarker('u-mig-02', 'comp-mig-02', {
      commandType: 'confirm_migration_batch',
      idempotencyKey: 'mig02-reload-key-1',
      reviewVersion: `${'a'.repeat(64)}.${'b'.repeat(64)}`,
      startedAt: '2026-12-11T21:00:00.000Z',
    })
    const migController = getPendingMigrationController(mockMigService, 'u-mig-02', 'comp-mig-02')
    expect(migController.getSnapshot().marker?.idempotencyKey).toBe('mig02-reload-key-1')

    render(
      <App
        authServiceOverride={fakeAuth.service}
        acquisitionsServiceOverride={null}
        inventoryServiceOverride={null}
        financeServiceOverride={null}
        reservationsServiceOverride={null}
        salesServiceOverride={null}
        exchangesServiceOverride={null}
        migrationConfirmationServiceOverride={mockMigService}
        configurationIssueOverride={null}
      />,
    )

    // Após recarga com marcador pendente, abre automaticamente Importação com painel de pendência sem reenvio automático
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Confirmação do lote pendente' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Conteúdo indisponível\./i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Verificar no servidor' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /4\. Revisão e confirmação/i })).toBeInTheDocument()

    // Logout limpa marcador opaco e reseta o controlador em memória da sessão
    const signOutButtons = screen.getAllByRole('button', { name: 'Sair' })
    await user.click(signOutButtons[0]!)
    expect(
      await screen.findByRole('heading', { level: 1, name: /Entrar no Lote a Lote/i }),
    ).toBeInTheDocument()
    expect(loadPendingMigrationCommandMarker('u-mig-02', 'comp-mig-02')).toBeNull()
    expect(migController.getSnapshot().marker).toBeNull()
  })
})
