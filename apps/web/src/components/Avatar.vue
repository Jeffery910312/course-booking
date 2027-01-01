<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { avatarSource } from '../lib/avatar'

const props = withDefaults(defineProps<{
  src?: string | null
  name: string
  size?: 'xs' | 'sm' | 'md' | 'lg'
  alt?: string
}>(), { size: 'md' })
const failed = ref(false)
const source = computed(() => avatarSource(props.src))
watch(() => props.src, () => { failed.value = false })
</script>

<template>
  <span class="avatar" :class="size">
    <img v-if="source && !failed" :key="source" :src="source" :alt="alt ?? name" referrerpolicy="no-referrer" @error="failed = true" />
    <span v-else aria-hidden="true">{{ Array.from(name.trim())[0] || '?' }}</span>
  </span>
</template>

<style scoped>
.avatar {
  --diameter: 46px;
  width: var(--diameter);
  height: var(--diameter);
  display: inline-grid;
  place-items: center;
  flex: none;
  overflow: hidden;
  border-radius: 50%;
  background: var(--green);
  color: var(--on-green);
  font-weight: 750;
  font-size: calc(var(--diameter) * .44);
  line-height: 1;
  box-shadow: 0 0 0 1px var(--sage-line);
}
.xs { --diameter: 28px; }
.sm { --diameter: 36px; }
.lg { --diameter: 88px; }
img { width: 100%; height: 100%; object-fit: cover; }
</style>
