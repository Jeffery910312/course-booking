<script setup lang="ts">
import { saleStatusLabel, statusLabel } from '../lib/format'
defineProps<{ value: string; saleStatus?: boolean }>()
const good = ['ON_SALE', 'ACTIVE', 'OPEN', 'ATTENDED', 'CONFIRMED', 'COMPLETED', 'PAID', 'FULFILLED', 'PASS', 'VALIDATED', 'COMMITTED', 'SENT', 'PROMO', 'CLEAN', 'MATCHED', 'ENROLLED']
const warning = ['FROZEN', 'WAITING', 'PENDING_REVIEW', 'PENDING_PAYMENT', 'PENDING_CLAIM', 'LATE_CANCEL', 'UNACTIVATED', 'PENDING_ACTIVATION', 'EXPIRY_HOLD', 'PENDING', 'SKIPPED_UNLINKED', 'WARNING', 'ONLY_IN_LEGACY', 'ONLY_IN_NEW', 'WITHDRAWN', 'CASH_ONLY', 'SPECIAL', 'APPROVED']
</script>
<template>
  <span class="badge" :class="{ good: good.includes(value), warning: warning.includes(value) || (saleStatus && value === 'SCHEDULED'), bad: ['SOLD_OUT','FAIL','NO_SHOW','FAILED','DRIFT_DETECTED','POINT_DRIFT','VALUE_DRIFT','IDENTITY_CONFLICT','SUSPENDED'].includes(value) }">{{ saleStatus ? saleStatusLabel(value) : statusLabel(value) }}</span>
</template>
