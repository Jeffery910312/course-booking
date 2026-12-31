<script setup lang="ts">
import { computed,onMounted,ref } from 'vue'
import { get } from '../api/client'
import type { StudentStats } from '../api/analytics'
import { useAction } from '../lib/state'
import Feedback from './Feedback.vue'
const stats = ref<StudentStats>()
const action = useAction()
const max = computed(() => Math.max(1,...(stats.value?.monthly_history.map(item => item.attended_count) ?? [])))
function load() { return action.run(async () => { stats.value=await get<StudentStats>('/me/stats') }) }
onMounted(load)
</script>
<template>
  <section class="panel stack">
    <div class="section-head"><h2>我的學習成就</h2><span v-if="stats?.active_streak_weeks" class="badge good">🔥 連續 {{ stats.active_streak_weeks }} 週</span></div>
    <Feedback :busy="action.busy.value" :error="action.error.value" />
    <button v-if="action.error.value" class="secondary small" @click="load">重新載入</button>
    <template v-if="stats">
      <div class="metrics"><div><small>累計出席</small><strong>{{ stats.total_attended }} 堂</strong></div><div><small>本月出席</small><strong>{{ stats.month_attended }} 堂</strong></div>
        <div><small>最常上的課程</small><strong>{{ stats.favorite_course?.name ?? '—' }}</strong></div><div><small>最常跟的老師</small><strong>{{ stats.favorite_teacher?.name ?? '—' }}</strong></div></div>
      <h3>近 6 個月出席趨勢</h3>
      <ol class="month-chart" aria-label="近 6 個月出席趨勢">
        <li v-for="item in stats.monthly_history" :key="item.month" :aria-label="item.month+' '+item.attended_count+' 堂'">
          <strong>{{ item.attended_count }}</strong><div class="month-track"><i :style="{height:(item.attended_count/max*100)+'%'}" /></div><small>{{ item.month.slice(5) }} 月</small>
        </li>
      </ol>
    </template>
  </section>
</template>
<style scoped>
.month-chart { list-style:none; margin:0; padding:0; display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); gap:.5rem; text-align:center; }
.month-chart li { min-width:0; display:grid; gap:.25rem; font-variant-numeric:tabular-nums; }
.month-track { display:flex; align-items:end; justify-content:center; height:6rem; border-bottom:1px solid var(--line); background:var(--sage); border-radius:6px 6px 0 0; }
.month-track i { width:58%; min-height:2px; background:var(--green); border-radius:4px 4px 0 0; }
</style>
