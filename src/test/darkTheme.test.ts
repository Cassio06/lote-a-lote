import { expect, it } from 'vitest'
import appHtml from '../../index.html?raw'
import css from '../index.css?raw'

it('carrega a interface escura sem inicializador de preferência', () => {
  const document = new DOMParser().parseFromString(appHtml, 'text/html')
  expect(document.documentElement.dataset.theme).toBe('dark')
  expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('dark')
  expect(document.querySelector('script[src="/theme-init.js"]')).toBeNull()
  expect(css).toMatch(/color-scheme:\s*dark;/)
})
