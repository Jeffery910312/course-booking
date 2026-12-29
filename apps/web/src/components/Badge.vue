<script setup lang="ts">
import { statusLabel } from '../lib/format'
defineProps<{ value: string }>()
const good = ['ACTIVE', 'OPEN', 'ATTENDED', 'CONFIRMED', 'COMPLETED', 'PAID', 'FULFILLED', 'PASS', 'VALIDATED', 'COMMITTED']
const warning = ['WAITING', 'PENDING_REVIEW', 'PENDING_PAYMENT', 'PENDING_CLAIM', 'LATE_CANCEL', 'UNACTIVATED', 'EXPIRY_HOLD']
</script>
<template>
  <span class="badge" :class="{ good: good.includes(value), warning: warning.includes(value), bad: ['FAIL','NO_SHOW'].includes(value) }">{{ statusLabel(value) }}</span>
</template>
