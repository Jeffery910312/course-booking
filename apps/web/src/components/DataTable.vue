<script setup lang="ts">
import Badge from './Badge.vue'
import Empty from './Empty.vue'
import { dateTime, money, points, statusLabel } from '../lib/format'

defineProps<{ rows: object[]; columns: Record<string, string>; empty?: string }>()
function read(row: object, key: string): unknown { return (row as Record<string, unknown>)[key] }
function printable(value: unknown, key: string) {
  if (value == null || value === '') return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'object') return JSON.stringify(value, null, 2)
  if (typeof value === 'string') {
    if (key.endsWith('_minor')) return money(value)
    if (key.includes('points')) return points(value)
    if (key.endsWith('_at') || ['activate_by', 'valid_from', 'fixed_from', 'fixed_until', 'lease_until'].includes(key)) return dateTime(value)
    return statusLabel(value)
  }
  return String(value)
}
</script>

<template>
  <Empty v-if="!rows.length" :text="empty ?? '目前沒有紀錄'" />
  <div v-else class="table-scroll"><table>
    <thead><tr><th v-for="(name, key) in columns" :key="key">{{ name }}</th><th v-if="$slots.actions">操作</th></tr></thead>
    <tbody><tr v-for="(row, index) in rows" :key="String(read(row, 'id') ?? index) + '-' + index">
      <td v-for="(_, key) in columns" :key="key">
        <Badge v-if="['status','result'].includes(key) && read(row, key)" :value="String(read(row, key))" />
        <details v-else-if="read(row, key) != null && typeof read(row, key) === 'object'"><summary>查看內容</summary><pre>{{ printable(read(row, key), key) }}</pre></details>
        <template v-else>{{ printable(read(row, key), key) }}</template>
      </td>
      <td v-if="$slots.actions"><div class="actions nowrap"><slot name="actions" :row="row" /></div></td>
    </tr></tbody>
  </table></div>
</template>
