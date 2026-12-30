<script setup lang="ts">
import type { WaiverTemplate } from '../api/types'
defineProps<{ waiver: WaiverTemplate }>()
</script>
<template>
  <div class="stack">
    <h3>{{ waiver.title }} · v{{ waiver.version }}</h3>
    <div class="waiver-terms" tabindex="0" role="region" :aria-label="waiver.title">{{ waiver.content }}</div>
  </div>
</template>
<style scoped>
.waiver-terms { white-space: pre-wrap; overflow-wrap: anywhere; overflow: auto; max-height: 16rem; border: 1px solid var(--line); background: var(--bg); padding: 1rem; border-radius: 12px; }
</style>
