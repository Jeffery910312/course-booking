<script setup lang="ts">
import { Building2, Flower2, Sparkles } from 'lucide-vue-next'
import { studio } from '../lib/branding'
defineProps<{ iconOnly?: boolean }>()
const icons = { LOTUS: Flower2, SPARK: Sparkles, STUDIO: Building2 }
const icon = import.meta.env.BASE_URL + 'icon.svg'
</script>
<template>
  <span class="brand-mark">
    <span class="brand-glyph" aria-hidden="true">
      <img v-if="studio.logo_style === 'BRAND'" :src="icon" alt="" />
      <span v-else-if="studio.logo_style === 'MONOGRAM'">{{ studio.logo_text || Array.from(studio.studio_name)[0] }}</span>
      <component v-else :is="icons[studio.logo_style]" :size="21" />
    </span>
    <span v-if="!iconOnly" class="brand-name">{{ studio.studio_name }}</span>
  </span>
</template>
