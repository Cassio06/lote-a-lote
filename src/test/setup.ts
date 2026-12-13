import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import appHtml from '../../index.html?raw'

if (typeof document !== 'undefined') {
  const appDocument = new DOMParser().parseFromString(appHtml, 'text/html')
  const appTheme = appDocument.documentElement.getAttribute('data-theme')
  if (appTheme !== null) document.documentElement.setAttribute('data-theme', appTheme)
}

afterEach(() => {
  cleanup()
})
