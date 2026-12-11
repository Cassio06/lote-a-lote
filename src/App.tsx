import { useState } from 'react'
import { getAppConfig } from './app/config'
import { NAV_ITEMS, type NavSectionId } from './app/navigation'
import {
  AlertTriangleIcon,
  BrandChipIcon,
  CheckCircleIcon,
  HomeIcon,
  SlidersIcon,
} from './components/Icons'
import { ThemeSelector } from './components/ThemeSelector'
import {
  formatPreferenceLabel,
  formatResolvedThemeLabel,
  THEME_STORAGE_KEY,
} from './theme/theme'
import { useTheme } from './theme/useTheme'

interface FoundationCapability {
  readonly title: string
  readonly statusLabel: string
  readonly detail: string
}

interface NextMilestone {
  readonly code: string
  readonly area: string
  readonly statusLabel: string
  readonly summary: string
}

const ACTIVE_CAPABILITIES: readonly FoundationCapability[] = [
  {
    title: 'Ambiente local isolado',
    statusLabel: 'Disponível',
    detail:
      'Execução reproduzível em Windows com React, TypeScript estrito, Vite e Tailwind, sem credenciais, contas externas ou chamadas de rede.',
  },
  {
    title: 'Tema adaptável ao aparelho',
    statusLabel: 'Disponível',
    detail:
      'Inicia acompanhando o sistema operacional e permite escolha manual entre Sistema, Claro e Escuro com persistência resiliente.',
  },
  {
    title: 'Estrutura responsiva e acessível',
    statusLabel: 'Disponível',
    detail:
      'Navegação lateral no PC/notebook, barra inferior confortável ao toque no celular, foco visível e rótulos claros sem depender só de cor.',
  },
] as const

const NEXT_MILESTONES: readonly NextMilestone[] = [
  {
    code: 'FND-02',
    area: 'Autenticação e sessão privada',
    statusLabel: 'Próximo marco',
    summary: 'Login do proprietário, recuperação de sessão e isolamento de acesso.',
  },
  {
    code: 'FND-03',
    area: 'Modelagem e banco de dados',
    statusLabel: 'Próximo marco',
    summary: 'Schema relacional, migrations, políticas de autorização e linhagem.',
  },
  {
    code: 'EST · NEG · BI',
    area: 'Operação, estoque, vendas, trocas e indicadores',
    statusLabel: 'Etapas futuras',
    summary:
      'Cadastros reais, dashboard financeiro, importação de planilhas, sincronização e instalação PWA.',
  },
] as const

function renderNavIcon(id: NavSectionId) {
  const iconClass = 'h-5 w-5 shrink-0'
  return id === 'inicio' ? <HomeIcon className={iconClass} /> : <SlidersIcon className={iconClass} />
}

export function App() {
  const config = getAppConfig()
  const theme = useTheme()
  const [activeSection, setActiveSection] = useState<NavSectionId>('inicio')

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
          className="hidden lg:flex lg:w-72 lg:shrink-0 lg:flex-col lg:border-r lg:border-[var(--hm-border)] lg:bg-[var(--hm-surface)]"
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
              <p className="text-xs text-[var(--hm-text-muted)]">Fundação local · FND-01</p>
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
            <div className="hm-surface-subtle rounded-lg p-3.5 text-xs leading-relaxed text-[var(--hm-text-secondary)]">
              <p className="font-semibold text-[var(--hm-text)]">Navegação progressiva</p>
              <p className="mt-1">
                Esta barra exibe apenas os destinos ativos hoje. Compras, estoque, vendas, trocas e
                relatórios entram conforme cada marco for concluído.
              </p>
            </div>
          </div>
        </aside>

        {/* Coluna principal */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Cabeçalho superior */}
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
                    {config.appName}
                  </p>
                  <p className="hidden text-xs font-semibold tracking-wide text-[var(--hm-text-muted)] uppercase lg:block">
                    {activeNavItem.label}
                  </p>
                  <p className="truncate text-xs text-[var(--hm-text-secondary)]">
                    {activeNavItem.description}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="hm-badge-gain inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold">
                  <CheckCircleIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>Ambiente {config.appEnv}</span>
                </span>
                <span className="hm-badge-action inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold">
                  Tema: {formatResolvedThemeLabel(theme.resolvedTheme)}
                </span>
              </div>
            </div>
          </header>

          {/* Conteúdo principal */}
          <main
            id="conteudo-principal"
            tabIndex={-1}
            className="flex-1 px-4 pt-5 pb-24 focus:outline-none sm:px-6 lg:px-8 lg:py-8"
          >
            {activeSection === 'inicio' ? (
              <div className="mx-auto flex max-w-6xl flex-col gap-6">
                {/* Destaque inicial + controle rápido de tema */}
                <section
                  aria-labelledby="titulo-fundacao"
                  className="hm-surface rounded-2xl p-5 sm:p-6 lg:p-7"
                >
                  <div className="grid grid-cols-1 gap-6 xl:grid-cols-12 xl:items-start">
                    <div className="flex flex-col gap-3 xl:col-span-7">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="hm-badge-action inline-flex items-center rounded-md px-2.5 py-1 text-xs font-semibold">
                          Marco FND-01
                        </span>
                        <span className="hm-badge-attention inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold">
                          <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
                          <span>Sem dados reais carregados</span>
                        </span>
                      </div>

                      <h1
                        id="titulo-fundacao"
                        className="text-2xl font-bold tracking-tight text-[var(--hm-text)] sm:text-3xl"
                      >
                        {config.appName} — fundação local pronta
                      </h1>

                      <p className="max-w-2xl text-sm leading-relaxed text-[var(--hm-text-secondary)] sm:text-base">
                        Esta tela marca o início da aplicação web de gestão de revenda de hardware.
                        O ambiente roda localmente sem conta externa, sem chaves e sem registros
                        fictícios, pronto para receber autenticação, banco de dados e fluxos
                        operacionais nos próximos marcos.
                      </p>

                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => setActiveSection('aparencia')}
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--hm-action)] px-4 py-2.5 text-sm font-semibold text-[var(--hm-action-text)] transition-colors hover:bg-[var(--hm-action-hover)] cursor-pointer"
                        >
                          <SlidersIcon className="h-4 w-4 shrink-0" />
                          <span>Abrir detalhes de aparência</span>
                        </button>
                      </div>
                    </div>

                    <div className="hm-surface-subtle rounded-xl p-4 sm:p-5 xl:col-span-5">
                      <ThemeSelector
                        preference={theme.preference}
                        resolvedTheme={theme.resolvedTheme}
                        storageAvailable={theme.storageAvailable}
                        onChange={theme.setPreference}
                      />
                    </div>
                  </div>
                </section>

                {/* O que já está disponível */}
                <section aria-labelledby="titulo-disponivel" className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2
                      id="titulo-disponivel"
                      className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
                    >
                      O que funciona nesta entrega
                    </h2>
                    <p className="text-xs text-[var(--hm-text-muted)]">
                      Escopo ativo validado localmente
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    {ACTIVE_CAPABILITIES.map((capability) => (
                      <article
                        key={capability.title}
                        className="hm-surface flex flex-col justify-between gap-3 rounded-xl p-4 sm:p-5"
                      >
                        <div className="flex flex-col gap-2.5">
                          <span className="hm-badge-gain inline-flex w-fit items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold">
                            <CheckCircleIcon className="h-3.5 w-3.5 shrink-0" />
                            <span>{capability.statusLabel}</span>
                          </span>
                          <h3 className="text-base font-semibold text-[var(--hm-text)]">
                            {capability.title}
                          </h3>
                          <p className="text-sm leading-relaxed text-[var(--hm-text-secondary)]">
                            {capability.detail}
                          </p>
                        </div>
                      </article>
                    ))}
                  </div>
                </section>

                {/* Limites honestos e próximos marcos */}
                <section aria-labelledby="titulo-proximos-marcos" className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2
                      id="titulo-proximos-marcos"
                      className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
                    >
                      Estado atual e próximos marcos
                    </h2>
                    <p className="text-xs text-[var(--hm-text-muted)]">
                      Nenhum dado de negócio ou serviço externo conectado
                    </p>
                  </div>

                  {/* Lista em cartões no celular / tabela horizontal confortável no PC */}
                  <div className="flex flex-col gap-3 md:hidden">
                    {NEXT_MILESTONES.map((milestone) => (
                      <article
                        key={milestone.code}
                        className="hm-surface flex flex-col gap-2 rounded-xl p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-[var(--hm-text-muted)]">
                            {milestone.code}
                          </span>
                          <span className="hm-badge-attention inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-semibold">
                            <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
                            <span>{milestone.statusLabel}</span>
                          </span>
                        </div>
                        <h3 className="text-sm font-semibold text-[var(--hm-text)]">
                          {milestone.area}
                        </h3>
                        <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
                          {milestone.summary}
                        </p>
                      </article>
                    ))}
                  </div>

                  <div className="hm-surface hidden overflow-hidden rounded-xl md:block">
                    <table className="w-full border-collapse text-left text-sm">
                      <thead className="border-b border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] text-xs uppercase tracking-wide text-[var(--hm-text-muted)]">
                        <tr>
                          <th scope="col" className="px-5 py-3.5 font-semibold">
                            Marco
                          </th>
                          <th scope="col" className="px-5 py-3.5 font-semibold">
                            Escopo previsto
                          </th>
                          <th scope="col" className="px-5 py-3.5 font-semibold">
                            Situação
                          </th>
                          <th scope="col" className="px-5 py-3.5 font-semibold">
                            O que entra
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--hm-border)]">
                        {NEXT_MILESTONES.map((milestone) => (
                          <tr key={milestone.code}>
                            <td className="whitespace-nowrap px-5 py-4 font-mono text-xs font-semibold text-[var(--hm-text)]">
                              {milestone.code}
                            </td>
                            <td className="px-5 py-4 font-semibold text-[var(--hm-text)]">
                              {milestone.area}
                            </td>
                            <td className="whitespace-nowrap px-5 py-4">
                              <span className="hm-badge-attention inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold">
                                <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
                                <span>{milestone.statusLabel}</span>
                              </span>
                            </td>
                            <td className="px-5 py-4 text-[var(--hm-text-secondary)]">
                              {milestone.summary}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            ) : (
              <div className="mx-auto flex max-w-4xl flex-col gap-6">
                <section
                  aria-labelledby="titulo-aparencia"
                  className="hm-surface flex flex-col gap-5 rounded-2xl p-5 sm:p-6"
                >
                  <div className="flex flex-col gap-2">
                    <span className="hm-badge-action inline-flex w-fit items-center rounded-md px-2.5 py-1 text-xs font-semibold">
                      Direção visual · D-21
                    </span>
                    <h1
                      id="titulo-aparencia"
                      className="text-2xl font-bold tracking-tight text-[var(--hm-text)]"
                    >
                      Aparência e preferências locais
                    </h1>
                    <p className="text-sm leading-relaxed text-[var(--hm-text-secondary)]">
                      Ajuste o tema de exibição entre acompanhar o aparelho, modo claro ou modo
                      escuro em superfícies grafite. As cores semânticas sempre trabalham junto com
                      rótulos textuais e ícones.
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

                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="hm-surface-subtle rounded-xl p-4">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Preferência escolhida
                      </dt>
                      <dd className="mt-1 text-base font-bold text-[var(--hm-text)]">
                        {formatPreferenceLabel(theme.preference)}
                      </dd>
                    </div>
                    <div className="hm-surface-subtle rounded-xl p-4">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Tema aplicado
                      </dt>
                      <dd className="mt-1 text-base font-bold text-[var(--hm-text)]">
                        {formatResolvedThemeLabel(theme.resolvedTheme)}
                      </dd>
                    </div>
                    <div className="hm-surface-subtle rounded-xl p-4">
                      <dt className="text-xs font-semibold text-[var(--hm-text-muted)]">
                        Armazenamento local
                      </dt>
                      <dd className="mt-1 text-sm font-semibold text-[var(--hm-text)]">
                        {theme.storageAvailable
                          ? `Disponível (${THEME_STORAGE_KEY})`
                          : 'Indisponível (somente em memória)'}
                      </dd>
                    </div>
                  </dl>
                </section>

                <section
                  aria-labelledby="titulo-paleta"
                  className="hm-surface flex flex-col gap-4 rounded-2xl p-5 sm:p-6"
                >
                  <h2
                    id="titulo-paleta"
                    className="text-lg font-bold tracking-tight text-[var(--hm-text)]"
                  >
                    Papel das cores na interface
                  </h2>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="hm-surface-subtle flex flex-col gap-2 rounded-xl p-4">
                      <span className="hm-badge-action inline-flex w-fit items-center rounded-md px-2.5 py-1 text-xs font-semibold">
                        Ação · Azul cobalto
                      </span>
                      <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
                        Botões principais, item de navegação ativo e contorno de foco no teclado.
                      </p>
                    </div>
                    <div className="hm-surface-subtle flex flex-col gap-2 rounded-xl p-4">
                      <span className="hm-badge-gain inline-flex w-fit items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold">
                        <CheckCircleIcon className="h-3.5 w-3.5 shrink-0" />
                        <span>Ganhos e pronto · Verde</span>
                      </span>
                      <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
                        Sinalização de resultados positivos futuros e capacidades prontas no
                        ambiente.
                      </p>
                    </div>
                    <div className="hm-surface-subtle flex flex-col gap-2 rounded-xl p-4">
                      <span className="hm-badge-attention inline-flex w-fit items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold">
                        <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
                        <span>Atenção · Âmbar</span>
                      </span>
                      <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
                        Avisos operacionais, itens pendentes e fallback quando o navegador restringe
                        o armazenamento.
                      </p>
                    </div>
                  </div>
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
                <span>{item.shortLabel}</span>
              </button>
            )
          })}
        </div>
      </nav>
    </div>
  )
}

export default App
