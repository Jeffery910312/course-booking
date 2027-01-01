<script setup lang="ts">
import type { BookingWindow } from '../api/types'
import { bookingState } from '../lib/bookingWindow'
import { dateTime } from '../lib/format'
defineProps<{ window: BookingWindow; now: number }>()
</script>
<template>
  <p v-if="bookingState(window, now) === 'upcoming'"><span class="badge warning">⏰ 將於 {{ dateTime(window.booking_open_at) }}（台北）開放預約</span></p>
  <p v-else-if="bookingState(window, now) === 'closed'"><span class="badge bad">已截止預約</span></p>
  <p v-else-if="(window.booking_close_minutes_before ?? 0) > 0 && window.booking_close_at" class="quiet">預約截止：{{ dateTime(window.booking_close_at) }}（台北）</p>
</template>
