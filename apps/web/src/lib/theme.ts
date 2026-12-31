import { computed, ref, watch } from 'vue'

import { studio, validHex } from './branding'
import { studioPalette } from './palette'

export type ThemeMode = 'auto' | 'light' | 'dark'
const modes: ThemeMode[] = ['auto', 'light', 'dark']
const override = ref<ThemeMode>()
const system = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null

export const themeMode = computed(() => override.value ?? studio.value.default_color_mode.toLowerCase() as ThemeMode)
let customKeys: string[] = []

function applyTheme() {
  const resolved = themeMode.value === 'auto' ? (system?.matches ? 'dark' : 'light') : themeMode.value
  const root = document.documentElement
  root.dataset.theme = resolved
  root.style.colorScheme = resolved
  const settings = studio.value
  root.dataset.themePreset = settings.theme_preset
  root.style.setProperty('--radius', { ROUNDED:'19px', BALANCED:'12px', SHARP:'6px' }[settings.border_radius_style])
  for (const key of customKeys) root.style.removeProperty(key)
  customKeys = []
  if (settings.theme_preset === 'CUSTOM' && validHex(settings.custom_primary_hex)) {
    const palette = studioPalette(settings.custom_primary_hex, validHex(settings.custom_accent_hex) ? settings.custom_accent_hex : settings.custom_primary_hex, resolved === 'dark')
    for (const [key,value] of Object.entries(palette)) { root.style.setProperty(key,value); customKeys.push(key) }
  }
  const color = getComputedStyle(root).getPropertyValue('--bg').trim()
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.setAttribute('content', color)
  }
}

export function initTheme() {
  applyTheme()
  const stop = watch(studio, applyTheme)
  if (!system) return stop
  if (typeof system.addEventListener === 'function') {
    system.addEventListener('change', applyTheme)
    return () => { stop(); system.removeEventListener('change', applyTheme) }
  }
  const legacy = system as MediaQueryList & {
    addListener?: (cb: () => void) => void
    removeListener?: (cb: () => void) => void
  }
  legacy.addListener?.(applyTheme)
  return () => { stop(); legacy.removeListener?.(applyTheme) }
}

export function cycleTheme() {
  override.value = modes[(modes.indexOf(themeMode.value) + 1) % modes.length]
  applyTheme()
}
