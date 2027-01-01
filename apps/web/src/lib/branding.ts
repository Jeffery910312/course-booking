import { computed, shallowRef } from 'vue'
import { get } from '../api/client'

export const presets = [
  ['FOREST','森林苔綠','#24483d','#f8f7f2','#c4d5a4'],
  ['TERRACOTTA','暖陶珊瑚','#9a4b36','#faf4ef','#e8a98e'],
  ['OCEAN','靜謐海藍','#1f4e6d','#f1f7fa','#95c7d6'],
  ['PLUM','暮紫薰衣草','#5b3a6e','#f7f2f8','#cbb6e4'],
  ['SLATE','極簡炭藍','#2f3e52','#f3f5f8','#a7b9cc'],
  ['ESPRESSO','烘焙拿鐵','#5c4033','#f8f3ed','#d6b293'],
] as const
export interface StudioSettings {
  studio_name: string
  studio_subtitle: string
  logo_style: 'BRAND'
  logo_text: ''
  theme_preset: typeof presets[number][0] | 'CUSTOM'
  custom_primary_hex: string | null
  custom_accent_hex: string | null
  default_color_mode: 'AUTO' | 'LIGHT' | 'DARK'
  border_radius_style: 'ROUNDED' | 'BALANCED' | 'SHARP'
  contact_phone: string
  contact_address: string
  business_hours: string
  announcement_banner: string
  booking_cancel_hours_default: number
}
export const studioDefaults: StudioSettings = {
  studio_name: '日常教室', studio_subtitle: '', logo_style: 'BRAND', logo_text: '', theme_preset: 'FOREST',
  custom_primary_hex: null, custom_accent_hex: null, default_color_mode: 'AUTO', border_radius_style: 'ROUNDED',
  contact_phone: '', contact_address: '', business_hours: '', announcement_banner: '', booking_cancel_hours_default: 12,
}
export const validHex = (value: unknown): value is string => typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value)
const saved = shallowRef<StudioSettings>({ ...studioDefaults })
const preview = shallowRef<StudioSettings>()
export const studio = computed(() => preview.value ?? saved.value)
export const savedStudio = computed(() => saved.value)
export const isStudioPreview = computed(() => Boolean(preview.value))
let generation = 0
function lockLogo(settings: StudioSettings): StudioSettings {
  return { ...settings, logo_style: 'BRAND', logo_text: '' }
}
export function saveStudioSettings(value: StudioSettings) {
  generation++
  const settings = Object.fromEntries(Object.keys(studioDefaults).map(key => [key, value[key as keyof StudioSettings]])) as unknown as StudioSettings
  saved.value = lockLogo(settings)
  clearStudioPreview()
}
export function previewStudioSettings(draft: StudioSettings) {
  preview.value = { ...lockLogo(draft), studio_name: draft.studio_name.trim() || saved.value.studio_name }
}
export function clearStudioPreview() { preview.value = undefined }
export async function loadStudioSettings() {
  const id = ++generation
  try {
    const value = await get<StudioSettings>('/public/settings')
    if (id === generation) {
      const activePreview = preview.value
      saveStudioSettings(value)
      preview.value = activePreview
    }
  } catch { /* Keep the current settings if the public request fails. */ }
}
