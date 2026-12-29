<script setup lang="ts">
defineProps<{ busy?: boolean; error?: string; notice?: string }>()
</script>
<template>
  <p v-if="error" class="message error" role="alert">{{ error }}</p>
  <p v-if="notice" class="message success" role="status">{{ notice }}</p>
  <p v-if="busy" class="quiet" role="status">處理中…</p>
</template>
