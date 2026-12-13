import { useCallback, useEffect, useState } from 'react'
import {
  applyResolvedTheme,
  DARK_MEDIA_QUERY,
  getSystemTheme,
  readStoredThemePreference,
  resolveTheme,
  writeStoredThemePreference,
  type ResolvedTheme,
  type ThemePreference,
} from './theme'

export interface UseThemeResult {
  readonly preference: ThemePreference
  readonly resolvedTheme: ResolvedTheme
  readonly systemTheme: ResolvedTheme
  readonly storageAvailable: boolean
  readonly setPreference: (next: ThemePreference) => void
}

export function useTheme(): UseThemeResult {
  const [initialState] = useState(() => readStoredThemePreference())
  const [preference, setPreferenceState] = useState<ThemePreference>(initialState.preference)
  const [storageAvailable, setStorageAvailable] = useState<boolean>(initialState.storageAvailable)
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme())

  const resolvedTheme = resolveTheme(preference, systemTheme)

  useEffect(() => {
    applyResolvedTheme(resolvedTheme)
  }, [resolvedTheme])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return
    }

    const mediaQuery = window.matchMedia(DARK_MEDIA_QUERY)
    const handleChange = (event: MediaQueryListEvent) => {
      setSystemTheme(event.matches ? 'dark' : 'light')
    }

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange)
      return () => mediaQuery.removeEventListener('change', handleChange)
    }

    return undefined
  }, [])

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next)
    const persisted = writeStoredThemePreference(next)
    setStorageAvailable(persisted)
  }, [])

  return {
    preference,
    resolvedTheme,
    systemTheme,
    storageAvailable,
    setPreference,
  }
}
