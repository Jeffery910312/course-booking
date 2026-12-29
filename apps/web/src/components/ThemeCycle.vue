<script setup lang="ts">
import { computed } from 'vue'
import { Monitor, Moon, Sun } from 'lucide-vue-next'
import { cycleTheme, themeMode } from '../lib/theme'

const choices = {
  auto: { name: '跟隨系統', next: '淺色', icon: Monitor },
  light: { name: '淺色', next: '深色', icon: Sun },
  dark: { name: '深色', next: '跟隨系統', icon: Moon },
}
const current = computed(() => choices[themeMode.value])
const label = computed(() => '目前主題：' + current.value.name + '，切換至' + current.value.next)
</script>

<template>
  <button type="button" class="theme-toggle secondary small" :aria-label="label" :title="label" @click="cycleTheme">
    <component :is="current.icon" :size="17" aria-hidden="true" /><span class="theme-label">{{ current.name }}</span>
  </button>
</template>
