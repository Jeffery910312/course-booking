<script setup lang="ts">
import type { LedgerEntry } from '../api/types'
import { dateTime, money, points, statusLabel } from '../lib/format'
import Empty from './Empty.vue'
defineProps<{ entries: LedgerEntry[] }>()
</script>
<template>
  <Empty v-if="!entries.length" text="目前沒有點數流水" />
  <div v-else class="table-scroll">
    <table>
      <thead><tr><th>序號與事件</th><th>可用點變動</th><th>待核銷點變動</th><th>可用價值變動</th><th>待核銷價值變動</th><th>紀錄</th></tr></thead>
      <tbody>
        <tr v-for="entry in entries" :key="entry.sequence_no">
          <td>#{{ entry.sequence_no }} · {{ statusLabel(entry.event_type) }}<br /><small>{{ dateTime(entry.created_at) }}</small></td>
          <td>{{ points(entry.available_points_delta) }}</td><td>{{ points(entry.reserved_points_delta) }}</td>
          <td>{{ money(entry.available_value_delta_minor) }}</td><td>{{ money(entry.reserved_value_delta_minor) }}</td>
          <td><details><summary>查看雜湊</summary><dl class="details"><dt>交易</dt><dd class="wrap">{{ entry.entry_hash }}</dd><dt>前一筆</dt><dd class="wrap">{{ entry.previous_hash ?? '—' }}</dd><dt>分配</dt><dd class="wrap">{{ entry.allocation_id ?? '—' }}</dd></dl></details></td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
