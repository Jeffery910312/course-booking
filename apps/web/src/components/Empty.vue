<script setup lang="ts">
import { Inbox } from 'lucide-vue-next'
defineProps<{ text: string }>()
</script>
<template><div class="empty"><Inbox :size="26" /><p>{{ text }}</p><slot /></div></template>
