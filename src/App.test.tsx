import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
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

describe('App — fundação local e controle de tema', () => {
  beforeEach(() => {
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.classList.remove('dark')
    document.documentElement.style.colorScheme = ''
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('inicia em português no modo Sistema acompanhando o aparelho e reage a mudanças do sistema', () => {
    const media = mockMatchMedia(true)

    render(<App />)

    expect(
      screen.getByRole('heading', { level: 1, name: /^Hardware Manager$/i }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    const themeGroup = screen.getByRole('group', { name: /Selecionar tema da interface/i })
    expect(within(themeGroup).getByRole('button', { name: 'Sistema' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(screen.getByText(/Seguindo o aparelho \(Escuro\)/i)).toBeInTheDocument()

    act(() => {
      media.setMatches(false)
    })

    expect(document.documentElement.dataset.theme).toBe('light')
    expect(screen.getByText(/Seguindo o aparelho \(Claro\)/i)).toBeInTheDocument()
  })

  it('alterna o tema manualmente, persiste localmente e restaura a preferência ao recarregar', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()

    const { unmount } = render(<App />)

    const themeGroup = screen.getByRole('group', { name: /Selecionar tema da interface/i })
    const darkButton = within(themeGroup).getByRole('button', { name: 'Escuro' })
    const lightButton = within(themeGroup).getByRole('button', { name: 'Claro' })

    await user.click(darkButton)

    expect(darkButton).toHaveAttribute('aria-pressed', 'true')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

    unmount()

    render(<App />)

    const restoredGroup = screen.getByRole('group', { name: /Selecionar tema da interface/i })
    expect(within(restoredGroup).getByRole('button', { name: 'Escuro' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(document.documentElement.dataset.theme).toBe('dark')

    await user.click(within(restoredGroup).getByRole('button', { name: 'Claro' }))
    expect(lightButton).not.toBeInTheDocument()
    expect(within(restoredGroup).getByRole('button', { name: 'Claro' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
  })

  it('mantém a troca de tema funcional e exibe aviso quando o armazenamento local está indisponível', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Acesso negado', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Acesso negado', 'SecurityError')
    })

    render(<App />)

    expect(screen.getByRole('status')).toHaveTextContent(
      /não foi possível salvar a preferência neste navegador/i,
    )

    const themeGroup = screen.getByRole('group', { name: /Selecionar tema da interface/i })
    await user.click(within(themeGroup).getByRole('button', { name: 'Escuro' }))

    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(within(themeGroup).getByRole('button', { name: 'Escuro' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('permite alternar entre os destinos reais da navegação com aria-current', async () => {
    mockMatchMedia(false)
    const user = userEvent.setup()

    render(<App />)

    const mainNav = screen.getByRole('navigation', { name: 'Navegação principal' })
    const homeButton = within(mainNav).getByRole('button', { name: 'Início' })
    const appearanceButton = within(mainNav).getByRole('button', { name: 'Aparência' })

    expect(homeButton).toHaveAttribute('aria-current', 'page')
    expect(appearanceButton).not.toHaveAttribute('aria-current')

    await user.click(appearanceButton)

    expect(appearanceButton).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { level: 1, name: /^Aparência$/i })).toBeInTheDocument()
  })
})
