import {
  formatPreferenceLabel,
  formatResolvedThemeLabel,
  THEME_OPTIONS,
  type ResolvedTheme,
  type ThemePreference,
} from '../theme/theme'
import { AlertTriangleIcon, MonitorIcon, MoonIcon, SunIcon } from './Icons'

export interface ThemeSelectorProps {
  readonly preference: ThemePreference
  readonly resolvedTheme: ResolvedTheme
  readonly storageAvailable: boolean
  readonly onChange: (preference: ThemePreference) => void
  readonly compact?: boolean
}

function renderOptionIcon(value: ThemePreference) {
  const iconClass = 'h-4 w-4 shrink-0'
  switch (value) {
    case 'system':
      return <MonitorIcon className={iconClass} />
    case 'light':
      return <SunIcon className={iconClass} />
    case 'dark':
      return <MoonIcon className={iconClass} />
  }
}

export function ThemeSelector({
  preference,
  resolvedTheme,
  storageAvailable,
  onChange,
  compact = false,
}: ThemeSelectorProps) {
  const activeSummary =
    preference === 'system'
      ? `Seguindo o aparelho (${formatResolvedThemeLabel(resolvedTheme)})`
      : `Modo manual: ${formatPreferenceLabel(preference)}`

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-[var(--hm-text)]">Tema da interface</p>
          <p className="text-xs text-[var(--hm-text-secondary)]" aria-live="polite">
            Ativo agora: <strong className="font-semibold text-[var(--hm-text)]">{activeSummary}</strong>
          </p>
        </div>
      </div>

      <div
        role="group"
        aria-label="Selecionar tema da interface"
        className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-3"
      >
        {THEME_OPTIONS.map((option) => {
          const isSelected = preference === option.value
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onChange(option.value)}
              className={[
                'flex min-h-11 items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-sm font-semibold transition-colors cursor-pointer',
                isSelected
                  ? 'border-[var(--hm-action)] bg-[var(--hm-action)] text-[var(--hm-action-text)] shadow-xs'
                  : 'border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] text-[var(--hm-text)] hover:border-[var(--hm-border-strong)]',
              ].join(' ')}
            >
              {renderOptionIcon(option.value)}
              <span>{option.label}</span>
            </button>
          )
        })}
      </div>

      {!compact && (
        <p className="text-xs leading-relaxed text-[var(--hm-text-muted)]">
          Salva somente a preferência visual neste navegador. Nenhum dado financeiro, sessão ou
          credencial é armazenado localmente nesta etapa.
        </p>
      )}

      {!storageAvailable && (
        <div
          role="status"
          className="hm-badge-attention flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-xs leading-relaxed"
        >
          <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <strong>Atenção:</strong> o armazenamento local do navegador está indisponível. Você
            ainda pode alternar o tema normalmente durante esta sessão, mas a escolha não será
            lembrada ao recarregar.
          </span>
        </div>
      )}
    </div>
  )
}
