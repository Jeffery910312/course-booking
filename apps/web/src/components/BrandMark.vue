<script setup lang="ts">
import { studio } from '../lib/branding'
defineProps<{ iconOnly?: boolean }>()
const icon = import.meta.env.BASE_URL + 'icon.svg'
</script>
<template>
  <span class="brand-mark">
    <span class="brand-glyph" aria-hidden="true">
      <img :src="icon" alt="" />
    </span>
    <span v-if="!iconOnly" class="brand-name">{{ studio.studio_name }}</span>
  </span>
</template>
