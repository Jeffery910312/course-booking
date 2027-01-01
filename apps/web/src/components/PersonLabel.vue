<script setup lang="ts">
import Avatar from './Avatar.vue'
import type { PersonIdentity } from '../api/types'
defineProps<{ person?: PersonIdentity; name: string; size?: 'xs' | 'sm' | 'md' }>()
</script>

<template>
  <span class="person-label">
    <Avatar :name="person?.real_name || name" :src="person?.avatar_url" :size="size ?? 'sm'" alt="" />
    <span class="identity">
      <strong>{{ person?.real_name || name }}</strong>
      <span v-if="person?.nickname" class="badge">暱稱：{{ person.nickname }}</span>
    </span>
  </span>
</template>

<style scoped>
.person-label, .identity { display:inline-flex; align-items:center; gap:.55rem; vertical-align:middle; max-width:100%; min-width:0; }
td .person-label { min-width: 10.5rem; }
.identity { flex-wrap:wrap; gap:.25rem .5rem; }
.identity strong, .identity .badge { overflow-wrap:anywhere; white-space:normal; }
</style>
