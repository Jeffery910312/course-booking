import { readonly, ref } from 'vue'

export type ThemeMode = 'auto' | 'light' | 'dark'
const modes: ThemeMode[] = ['auto', 'light', 'dark']
const preference = ref<ThemeMode>('auto')
const system = window.matchMedia('(prefers-color-scheme: dark)')

export const themeMode = readonly(preference)
function applyTheme() {
  const resolved = preference.value === 'auto' ? (system.matches ? 'dark' : 'light') : preference.value
  const root = document.documentElement
  root.dataset.theme = resolved
  root.style.colorScheme = resolved
  const color = resolved === 'dark' ? '#111714' : '#f8f7f2'
  // Keep both media-specific tags in sync so manual choices also work on system changes.
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.setAttribute('content', color)
  }
}

export function initTheme() {
  applyTheme()
  system.addEventListener('change', applyTheme)
  return () => system.removeEventListener('change', applyTheme)
}

export function cycleTheme() {
  preference.value = modes[(modes.indexOf(preference.value) + 1) % modes.length]
  applyTheme()
}
