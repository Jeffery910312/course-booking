<script setup lang="ts">
import type { Statement } from '../api/types'
import { money } from '../lib/format'
import Badge from './Badge.vue'
import Empty from './Empty.vue'
defineProps<{ statement: Statement }>()
const items: Record<string, string> = { SESSION: '授課費', BASE_SALARY: '月底薪', ADJUSTMENT: '人工加減項' }
</script>
<template>
  <div class="stack">
    <div class="section-head"><div><span class="quiet">實發金額</span><h2>{{ money(statement.net_minor) }}</h2></div><Badge v-if="statement.status" :value="statement.status" /></div>
    <p v-if="statement.period_start">週期 {{ statement.period_start }} 至 {{ statement.period_end }}（不含）</p>
    <Empty v-if="!statement.items?.length" text="這張薪資單沒有明細項目" />
    <div v-else class="table-scroll"><table><thead><tr><th>項目</th><th>來源</th><th>金額</th></tr></thead><tbody>
      <tr v-for="(item, index) in statement.items" :key="item.id ?? index"><td>{{ items[item.item_type] ?? item.item_type }}</td><td>{{ item.source_id ?? '—' }}</td><td>{{ money(item.amount_minor) }}</td></tr>
    </tbody></table></div>
  </div>
</template>
