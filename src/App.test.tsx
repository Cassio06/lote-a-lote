import { StrictMode } from 'react'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import {
  clearAllPendingCommandMarkers,
  savePendingCommandMarker,
} from './acquisitions/pendingCommandStorage'
import type { AcquisitionsService } from './acquisitions/types'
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
      screen.getByRole('heading', { level: 1, name: /Hardware Manager indisponível no momento/i }),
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

    expect(await screen.findByRole('heading', { level: 1, name: /Entrar no Hardware Manager/i })).toBeInTheDocument()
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
    expect(await screen.findByRole('heading', { level: 1, name: /Entrar no Hardware Manager/i })).toBeInTheDocument()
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

    expect(await screen.findByRole('heading', { level: 1, name: /Entrar no Hardware Manager/i })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/Sua sessão expirou/i)
  })

  it('dá resposta neutra no pedido de recuperação e trata link inválido/expirado e redefinição válida', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()
    const fake = createFakeAuthService()

    const { unmount } = render(<App authServiceOverride={fake.service} configurationIssueOverride={null} />)

    expect(await screen.findByRole('heading', { level: 1, name: /Entrar no Hardware Manager/i })).toBeInTheDocument()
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
      await screen.findByRole('heading', { level: 1, name: /Entrar no Hardware Manager/i }),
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
      screen.getByRole('heading', { level: 1, name: /Entrar no Hardware Manager/i }),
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
})
