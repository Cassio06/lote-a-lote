import { useMemo, useState } from 'react'
import { getAppConfig } from './app/config'
import { NAV_ITEMS, type NavSectionId } from './app/navigation'
import { createSupabaseAuthService } from './auth/supabaseAuthService'
import type { AuthService } from './auth/types'
import { useAuth } from './auth/useAuth'
import { AuthScreen } from './components/AuthScreen'
import { BrandChipIcon, HomeIcon, LogOutIcon, SlidersIcon } from './components/Icons'
import { ThemeSelector } from './components/ThemeSelector'
import { formatPreferenceLabel, formatResolvedThemeLabel } from './theme/theme'
import { useTheme } from './theme/useTheme'

export interface AppProps {
  readonly authServiceOverride?: AuthService | null
  readonly configurationIssueOverride?: string | null
}

function renderNavIcon(id: NavSectionId) {
  const iconClass = 'h-5 w-5 shrink-0'
  return id === 'inicio' ? <HomeIcon className={iconClass} /> : <SlidersIcon className={iconClass} />
}

export function App({ authServiceOverride, configurationIssueOverride }: AppProps = {}) {
  const config = useMemo(() => getAppConfig(), [])
  const authService = useMemo(() => {
    if (authServiceOverride !== undefined) {
      return authServiceOverride
    }
    if (!config.supabase) {
      return null
    }
    return createSupabaseAuthService(config.supabase)
  }, [authServiceOverride, config.supabase])

  const configurationIssue =
    configurationIssueOverride !== undefined
      ? configurationIssueOverride
      : config.configurationIssue

  const theme = useTheme()
  const auth = useAuth(authService, configurationIssue)
  const [activeSection, setActiveSection] = useState<NavSectionId>('inicio')

  if (auth.state.status !== 'authenticated') {
    return (
      <AuthScreen
        appName={config.appName}
        authState={auth.state}
        theme={theme}
        onSignIn={auth.signIn}
        onRequestPasswordReset={auth.requestPasswordReset}
        onUpdatePassword={auth.updatePassword}
        onSignOut={auth.signOut}
        onRetryAccessCheck={auth.retryAccessCheck}
        onReturnToLogin={auth.returnToLogin}
      />
    )
  }

  const { company, user } = auth.state
  const activeNavItem = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0]!

  return (
    <div className="min-h-dvh bg-[var(--hm-bg)] text-[var(--hm-text)]">
      <a href="#conteudo-principal" className="hm-skip-link">
        Pular para o conteúdo principal
      </a>

      <div className="mx-auto flex min-h-dvh w-full max-w-[1440px] flex-col lg:flex-row">
        {/* Navegação lateral: PC e notebook */}
        <aside
          aria-label="Navegação lateral do aplicativo"
          className="hidden lg:flex lg:w-68 lg:shrink-0 lg:flex-col lg:border-r lg:border-[var(--hm-border)] lg:bg-[var(--hm-surface)]"
        >
          <div className="flex items-center gap-3 border-b border-[var(--hm-border)] px-6 py-5">
            <span
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--hm-action)] text-[var(--hm-action-text)]"
              aria-hidden="true"
            >
              <BrandChipIcon className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-base font-bold tracking-tight text-[var(--hm-text)]">
                {config.appName}
              </p>
              <p className="truncate text-xs text-[var(--hm-text-muted)]">{company.companyName}</p>
            </div>
          </div>

          <nav aria-label="Navegação principal" className="flex flex-1 flex-col gap-1.5 p-4">
            {NAV_ITEMS.map((item) => {
              const isCurrent = activeSection === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={() => setActiveSection(item.id)}
                  className={[
                    'flex min-h-11 w-full items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-semibold transition-colors cursor-pointer',
                    isCurrent
                      ? 'bg-[var(--hm-action-soft)] text-[var(--hm-action-soft-text)] ring-1 ring-inset ring-[var(--hm-action-soft-border)]'
                      : 'text-[var(--hm-text-secondary)] hover:bg-[var(--hm-surface-subtle)] hover:text-[var(--hm-text)]',
                  ].join(' ')}
                >
                  {renderNavIcon(item.id)}
                  <span className="truncate">{item.label}</span>
                </button>
              )
            })}
          </nav>

          <div className="border-t border-[var(--hm-border)] p-4">
            <p className="truncate px-1 text-xs text-[var(--hm-text-muted)]" title={user.email}>
              {user.email}
            </p>
            <button
              type="button"
              onClick={() => void auth.signOut()}
              className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3.5 py-2.5 text-sm font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] cursor-pointer"
            >
              <LogOutIcon className="h-4 w-4 shrink-0" />
              <span>Sair</span>
            </button>
          </div>
        </aside>

        {/* Coluna principal */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 border-b border-[var(--hm-border)] bg-[var(--hm-surface)]/95 backdrop-blur-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--hm-action)] text-[var(--hm-action-text)] lg:hidden"
                  aria-hidden="true"
                >
                  <BrandChipIcon className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-[var(--hm-text)] lg:hidden">
                    {company.companyName}
                  </p>
                  <p className="hidden text-sm font-semibold text-[var(--hm-text)] lg:block">
                    {activeNavItem.label}
                  </p>
                  <p className="truncate text-xs text-[var(--hm-text-secondary)]">
                    {activeNavItem.description}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="hm-surface-subtle hidden items-center rounded-full px-3 py-1 text-xs font-medium text-[var(--hm-text-secondary)] sm:inline-flex">
                  Tema: {formatResolvedThemeLabel(theme.resolvedTheme)}
                </span>
                <button
                  type="button"
                  onClick={() => void auth.signOut()}
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] px-3 py-2 text-xs font-semibold text-[var(--hm-text)] hover:border-[var(--hm-border-strong)] lg:hidden cursor-pointer"
                >
                  <LogOutIcon className="h-4 w-4 shrink-0" />
                  <span>Sair</span>
                </button>
              </div>
            </div>
          </header>

          <main
            id="conteudo-principal"
            tabIndex={-1}
            className="flex-1 px-4 pt-5 pb-24 focus:outline-none sm:px-6 lg:px-8 lg:py-8"
          >
            {activeSection === 'inicio' ? (
              <div className="mx-auto flex max-w-5xl flex-col gap-5">
                <section
                  aria-labelledby="titulo-inicio"
                  className="hm-surface rounded-2xl p-5 sm:p-6 lg:p-7"
                >
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
                    <div className="flex flex-col gap-3 lg:col-span-7">
                      <h1
                        id="titulo-inicio"
                        className="text-2xl font-bold tracking-tight text-[var(--hm-text)] sm:text-3xl"
                      >
                        {company.companyName}
                      </h1>

                      <p className="max-w-xl text-sm leading-relaxed text-[var(--hm-text-secondary)] sm:text-base">
                        Sessão autenticada para <strong>{user.email}</strong>. Ainda não há
                        registros cadastrados nesta empresa.
                      </p>

                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => setActiveSection('aparencia')}
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] transition-colors hover:bg-[var(--hm-action-hover)] cursor-pointer"
                        >
                          <SlidersIcon className="h-4 w-4 shrink-0" />
                          <span>Ajustar aparência</span>
                        </button>
                      </div>
                    </div>

                    <div className="hm-surface-subtle rounded-xl p-4 sm:p-5 lg:col-span-5">
                      <ThemeSelector
                        preference={theme.preference}
                        resolvedTheme={theme.resolvedTheme}
                        storageAvailable={theme.storageAvailable}
                        onChange={theme.setPreference}
                      />
                    </div>
                  </div>
                </section>

                <section
                  aria-labelledby="titulo-estado-vazio"
                  className="hm-surface rounded-2xl p-5 sm:p-6"
                >
                  <h2
                    id="titulo-estado-vazio"
                    className="text-base font-semibold text-[var(--hm-text)]"
                  >
                    Nenhum dado cadastrado ainda
                  </h2>
                  <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-[var(--hm-text-secondary)]">
                    Compras, estoque, vendas, trocas e indicadores financeiros desta empresa
                    aparecerão aqui nas próximas etapas.
                  </p>
                </section>
              </div>
            ) : (
              <div className="mx-auto flex max-w-3xl flex-col gap-5">
                <section
                  aria-labelledby="titulo-aparencia"
                  className="hm-surface flex flex-col gap-5 rounded-2xl p-5 sm:p-6"
                >
                  <div className="flex flex-col gap-1.5">
                    <h1
                      id="titulo-aparencia"
                      className="text-2xl font-bold tracking-tight text-[var(--hm-text)]"
                    >
                      Aparência
                    </h1>
                    <p className="text-sm leading-relaxed text-[var(--hm-text-secondary)]">
                      Acompanhe automaticamente o tema do aparelho ou escolha entre os modos claro e
                      escuro. Somente esta preferência visual é guardada neste navegador.
                    </p>
                  </div>

                  <div className="hm-surface-subtle rounded-xl p-4 sm:p-5">
                    <ThemeSelector
                      preference={theme.preference}
                      resolvedTheme={theme.resolvedTheme}
                      storageAvailable={theme.storageAvailable}
                      onChange={theme.setPreference}
                    />
                  </div>

                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="hm-surface-subtle rounded-xl p-4">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Preferência selecionada
                      </dt>
                      <dd className="mt-1 text-base font-bold text-[var(--hm-text)]">
                        {formatPreferenceLabel(theme.preference)}
                      </dd>
                    </div>
                    <div className="hm-surface-subtle rounded-xl p-4">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Exibição atual
                      </dt>
                      <dd className="mt-1 text-base font-bold text-[var(--hm-text)]">
                        {formatResolvedThemeLabel(theme.resolvedTheme)}
                      </dd>
                    </div>
                  </dl>
                </section>
              </div>
            )}
          </main>
        </div>
      </div>

      {/* Navegação inferior: celular e telas menores que lg */}
      <nav
        aria-label="Navegação inferior"
        className="hm-safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-[var(--hm-border)] bg-[var(--hm-surface)]/95 backdrop-blur-xs lg:hidden"
      >
        <div className="mx-auto grid max-w-md grid-cols-2 gap-1 px-2 pt-1.5">
          {NAV_ITEMS.map((item) => {
            const isCurrent = activeSection === item.id
            return (
              <button
                key={item.id}
                type="button"
                aria-current={isCurrent ? 'page' : undefined}
                onClick={() => setActiveSection(item.id)}
                className={[
                  'flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer',
                  isCurrent
                    ? 'bg-[var(--hm-action-soft)] text-[var(--hm-action-soft-text)]'
                    : 'text-[var(--hm-text-secondary)] hover:bg-[var(--hm-surface-subtle)] hover:text-[var(--hm-text)]',
                ].join(' ')}
              >
                {renderNavIcon(item.id)}
                <span>{item.label}</span>
              </button>
            )
          })}
        </div>
      </nav>
    </div>
  )
}

export default App
