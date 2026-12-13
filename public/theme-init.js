;(function () {
  let saved
  try {
    saved = window.localStorage.getItem('hm.themePreference')
  } catch {
    // Armazenamento indisponível: segue o tema do aparelho.
  }
  const prefersDark = typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  const theme = saved === 'light' || saved === 'dark' ? saved : prefersDark ? 'dark' : 'light'
  const root = document.documentElement
  root.dataset.theme = theme
  root.classList.toggle('dark', theme === 'dark')
  root.style.colorScheme = theme
})()
