<script setup lang="ts">
import type { CardPlan } from '../api/types'
defineProps<{ plan: CardPlan }>()
</script>
<template>
  <span v-if="plan.max_sales != null && plan.remaining_sales === 0" class="badge bad">🔥 已售完（限量 {{ plan.max_sales }} 張）</span>
  <span v-else-if="plan.max_sales != null && (plan.remaining_sales ?? 0) > 0" class="badge warning">🔥 限量剩餘 {{ plan.remaining_sales }} / {{ plan.max_sales }} 張</span>
  <span v-if="plan.per_student_max_sales != null" class="badge">每人限購 {{ plan.per_student_max_sales }} 張</span>
</template>
