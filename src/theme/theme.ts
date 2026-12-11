export type ThemePreference = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

export interface ThemeOption {
  readonly value: ThemePreference
  readonly label: string
  readonly description: string
}

export const THEME_STORAGE_KEY = 'hm.themePreference'
export const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)'

export const THEME_OPTIONS: readonly ThemeOption[] = [
  {
    value: 'system',
    label: 'Sistema',
    description: 'Acompanha a configuração de tema do aparelho',
  },
  {
    value: 'light',
    label: 'Claro',
    description: 'Superfícies claras com alto contraste',
  },
  {
    value: 'dark',
    label: 'Escuro',
    description: 'Superfícies grafite com acentos em azul cobalto',
  },
] as const

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark'
}

export function getSystemTheme(win: Window | undefined = globalThis.window): ResolvedTheme {
  if (!win || typeof win.matchMedia !== 'function') {
    return 'light'
  }

  try {
    return win.matchMedia(DARK_MEDIA_QUERY).matches ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

export function resolveTheme(
  preference: ThemePreference,
  systemTheme: ResolvedTheme,
): ResolvedTheme {
  return preference === 'system' ? systemTheme : preference
}

export interface StorageReadResult {
  readonly preference: ThemePreference
  readonly storageAvailable: boolean
}

export function readStoredThemePreference(
  storageProvider: () => Storage = () => window.localStorage,
): StorageReadResult {
  try {
    const storage = storageProvider()
    const raw = storage.getItem(THEME_STORAGE_KEY)
    return {
      preference: isThemePreference(raw) ? raw : 'system',
      storageAvailable: true,
    }
  } catch {
    return {
      preference: 'system',
      storageAvailable: false,
    }
  }
}

export function writeStoredThemePreference(
  preference: ThemePreference,
  storageProvider: () => Storage = () => window.localStorage,
): boolean {
  try {
    const storage = storageProvider()
    storage.setItem(THEME_STORAGE_KEY, preference)
    return true
  } catch {
    return false
  }
}

export function applyResolvedTheme(
  resolvedTheme: ResolvedTheme,
  doc: Document | undefined = globalThis.document,
): void {
  if (!doc) {
    return
  }

  const root = doc.documentElement
  root.dataset.theme = resolvedTheme
  root.classList.toggle('dark', resolvedTheme === 'dark')
  root.style.colorScheme = resolvedTheme
}

export function formatResolvedThemeLabel(theme: ResolvedTheme): string {
  return theme === 'dark' ? 'Escuro' : 'Claro'
}

export function formatPreferenceLabel(preference: ThemePreference): string {
  switch (preference) {
    case 'light':
      return 'Claro'
    case 'dark':
      return 'Escuro'
    case 'system':
      return 'Sistema'
  }
}
