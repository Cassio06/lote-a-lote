import { beforeEach, describe, expect, it } from 'vitest'
import {
  applyResolvedTheme,
  readStoredThemePreference,
  resolveTheme,
  THEME_STORAGE_KEY,
  writeStoredThemePreference,
} from './theme'

describe('theme utilities', () => {
  beforeEach(() => {
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.classList.remove('dark')
    document.documentElement.style.colorScheme = ''
  })

  it('retorna system como padrão quando não há preferência salva ou valor inválido', () => {
    expect(readStoredThemePreference()).toEqual({
      preference: 'system',
      storageAvailable: true,
    })

    window.localStorage.setItem(THEME_STORAGE_KEY, 'invalido')
    expect(readStoredThemePreference()).toEqual({
      preference: 'system',
      storageAvailable: true,
    })
  })

  it('persiste e recupera preferências válidas no localStorage', () => {
    expect(writeStoredThemePreference('dark')).toBe(true)
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(readStoredThemePreference()).toEqual({
      preference: 'dark',
      storageAvailable: true,
    })
  })

  it('permanece utilizável quando o armazenamento local está indisponível', () => {
    const throwingProvider = (): Storage => {
      throw new DOMException('Storage bloqueado', 'SecurityError')
    }

    expect(readStoredThemePreference(throwingProvider)).toEqual({
      preference: 'system',
      storageAvailable: false,
    })
    expect(writeStoredThemePreference('dark', throwingProvider)).toBe(false)
  })

  it('resolve corretamente o tema efetivo a partir da preferência e do sistema', () => {
    expect(resolveTheme('system', 'dark')).toBe('dark')
    expect(resolveTheme('system', 'light')).toBe('light')
    expect(resolveTheme('dark', 'light')).toBe('dark')
    expect(resolveTheme('light', 'dark')).toBe('light')
  })

  it('aplica data-theme, classe dark e colorScheme no elemento raiz', () => {
    applyResolvedTheme('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.style.colorScheme).toBe('dark')

    applyResolvedTheme('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.style.colorScheme).toBe('light')
  })
})
