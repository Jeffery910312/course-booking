<script setup lang="ts">
import { downloadCalendar, googleCalendarUrl, type CalendarEvent } from '../lib/ics'
defineProps<{ event: CalendarEvent }>()
</script>

<template>
  <div class="actions">
    <button type="button" class="secondary small" @click="downloadCalendar(event)">加入行事曆（.ics）</button>
    <a class="button secondary small" :href="googleCalendarUrl(event)" target="_blank" rel="noopener noreferrer">Google 行事曆</a>
  </div>
</template>
