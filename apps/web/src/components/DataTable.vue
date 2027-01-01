<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Badge from './Badge.vue'
import Empty from './Empty.vue'
import { dateTime, money, points, saleStatusLabel, statusLabel } from '../lib/format'

const props = defineProps<{ rows: object[]; columns: Record<string, string>; empty?: string; searchable?: boolean }>()
function read(row: object, key: string): unknown { return (row as Record<string, unknown>)[key] }
function printable(value: unknown, key: string) {
  if (value == null || value === '') return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'object') return JSON.stringify(value, null, 2)
  if (typeof value === 'string') {
    if (key.endsWith('_minor')) return money(value)
    if (key.includes('points')) return points(value)
    if (key.endsWith('_at') || ['activate_by', 'valid_from', 'fixed_from', 'fixed_until', 'lease_until'].includes(key)) return dateTime(value)
    return key === 'sale_status' ? saleStatusLabel(value) : statusLabel(value)
  }
  return String(value)
}
const term = ref('')
const page = ref(1)
const pageSize = 25
const indexed = computed(() => props.searchable ? props.rows.map(row => ({
  row, text: Object.keys(props.columns).flatMap(key => {
    const value = read(row, key)
    return [String(value ?? ''), printable(value, key), ...(key === 'name' ? [read(row, 'real_name'), read(row, 'nickname')] : [])]
  }).join(' ').normalize('NFKC').toLowerCase(),
})) : [])
const filtered = computed(() => {
  const keyword = term.value.trim().normalize('NFKC').toLowerCase()
  return props.searchable && keyword ? indexed.value.filter(item => item.text.includes(keyword)).map(item => item.row) : props.rows
})
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const current = computed(() => Math.min(page.value, pages.value))
const visible = computed(() => filtered.value.slice((current.value - 1) * pageSize, current.value * pageSize))
watch(term, () => { page.value = 1 })
watch(pages, count => { page.value = Math.min(page.value, count) })
</script>

<template>
  <label v-if="searchable && rows.length">搜尋表格<input v-model="term" type="search" placeholder="輸入關鍵字" /></label>
  <slot name="toolbar" :rows="filtered" />
  <Empty v-if="!filtered.length" :text="rows.length ? '沒有符合搜尋的紀錄' : empty ?? '目前沒有紀錄'" />
  <div v-else class="table-scroll"><table>
    <thead><tr><th v-for="(name, key) in columns" :key="key">{{ name }}</th><th v-if="$slots.actions">操作</th></tr></thead>
    <tbody><tr v-for="(row, index) in visible" :key="String(read(row, 'id') ?? index) + '-' + index">
      <td v-for="(_, key) in columns" :key="key">
        <slot v-if="key === 'name' && $slots.name" name="name" :row="row" />
        <Badge v-else-if="['status','result','sale_status'].includes(key) && read(row, key)" :value="String(read(row, key))" :sale-status="key === 'sale_status'" />
        <details v-else-if="read(row, key) != null && typeof read(row, key) === 'object'"><summary>查看內容</summary><pre>{{ printable(read(row, key), key) }}</pre></details>
        <template v-else>{{ printable(read(row, key), key) }}</template>
      </td>
      <td v-if="$slots.actions"><div class="actions nowrap"><slot name="actions" :row="row" /></div></td>
    </tr></tbody>
  </table></div>
  <div v-if="rows.length" class="section-head">
    <small aria-live="polite">共 {{ filtered.length }} 筆 · 第 {{ current }}／{{ pages }} 頁</small>
    <div v-if="pages > 1" class="actions" aria-label="表格分頁">
      <button type="button" class="secondary small" :disabled="current === 1" @click="page = current - 1">上一頁</button>
      <button type="button" class="secondary small" :disabled="current === pages" @click="page = current + 1">下一頁</button>
    </div>
  </div>
</template>
