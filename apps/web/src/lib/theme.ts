import { readonly, ref } from 'vue'

export type ThemeMode = 'auto' | 'light' | 'dark'
const modes: ThemeMode[] = ['auto', 'light', 'dark']
const preference = ref<ThemeMode>('auto')
const system = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null

export const themeMode = readonly(preference)

function applyTheme() {
  const resolved = preference.value === 'auto' ? (system?.matches ? 'dark' : 'light') : preference.value
  const root = document.documentElement
  root.dataset.theme = resolved
  root.style.colorScheme = resolved
  const color = resolved === 'dark' ? '#111714' : '#f8f7f2'
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.setAttribute('content', color)
  }
}

export function initTheme() {
  applyTheme()
  if (!system) return () => {}
  if (typeof system.addEventListener === 'function') {
    system.addEventListener('change', applyTheme)
    return () => system.removeEventListener('change', applyTheme)
  }
  const legacy = system as MediaQueryList & {
    addListener?: (cb: () => void) => void
    removeListener?: (cb: () => void) => void
  }
  legacy.addListener?.(applyTheme)
  return () => legacy.removeListener?.(applyTheme)
}

export function cycleTheme() {
  preference.value = modes[(modes.indexOf(preference.value) + 1) % modes.length]
  applyTheme()
}
