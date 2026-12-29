<script setup lang="ts">
import { computed, ref } from 'vue'
import { formatUnits } from '@booking/shared'
import type { Statement } from '../api/types'
import { downloadCsv } from '../lib/export'
import { money, points, shortId, statusLabel } from '../lib/format'
import Badge from './Badge.vue'
import Empty from './Empty.vue'
const props = defineProps<{ statement: Statement; teacherName?: string; teacherAccount?: string }>()
const items: Record<string, string> = { SESSION: '授課費', BASE: '月底薪', BASE_SALARY: '月底薪', ADJUSTMENT: '人工加減項' }
function itemSnapshot(item: Record<string, unknown>) {
  const raw = item.detail
  if (!raw) return null
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    const snap = parsed?.rule_snapshot ?? parsed
    return snap && typeof snap === 'object' ? { snap, people: parsed?.people, points: parsed?.points } : null
  } catch {
    return null
  }
}
const enteredName = ref('')
const knownName = computed(() => props.teacherName?.trim() || props.statement.teacher_name?.trim())
const name = computed(() => knownName.value || enteredName.value.trim())
const teacher = computed(() => name.value || props.teacherAccount || props.statement.teacher_id)
const teacherLabel = computed(() => name.value ? '老師姓名' : '老師帳號')
function exportDetails() {
  const statement = props.statement
  const common = [teacher.value, statement.period_start ?? '', statement.period_end ?? '', statement.status ? statusLabel(statement.status) : '']
  const rows = (statement.items ?? []).map(item => [
    ...common, items[item.item_type] ?? item.item_type, item.source_id ?? '', formatUnits(BigInt(item.amount_minor)),
  ])
  rows.push([...common, '應發總額', '', formatUnits(BigInt(statement.net_minor))])
  downloadCsv('薪資明細-' + (statement.period_start?.slice(0, 7) ?? '薪資單') + '-' + shortId(statement.id) + '.csv',
    [teacherLabel.value, '週期開始日', '週期結束日（不含）', '狀態', '項目', '來源', '金額（新台幣元）'], rows)
}
function printStatement() { window.print() }
</script>
<template>
  <Teleport v-for="paper in [false, true]" :key="String(paper)" to="body" :disabled="!paper">
    <article class="statement-document stack" :class="{ 'statement-print': paper }">
      <h1 v-if="paper">薪資明細</h1>
      <div class="section-head"><div><span class="quiet">應發總額</span><h2>{{ money(statement.net_minor) }}</h2></div><Badge v-if="statement.status" :value="statement.status" /></div>
      <dl class="details">
        <dt>{{ teacherLabel }}</dt><dd class="wrap">{{ teacher }}</dd>
        <template v-if="statement.period_start && statement.period_end">
          <dt>薪資週期</dt><dd>{{ statement.period_start }} 至 {{ statement.period_end }}（不含）</dd>
        </template>
      </dl>
      <Empty v-if="!statement.items?.length" text="這張薪資單沒有明細項目" />
      <div v-else class="table-scroll"><table><thead><tr><th scope="col">項目</th><th scope="col">來源</th><th scope="col">金額</th></tr></thead><tbody>
        <tr v-for="(item, index) in statement.items" :key="item.id ?? index">
          <td>
            {{ items[item.item_type] ?? item.item_type }}
            <template v-if="itemSnapshot(item as Record<string, unknown>)?.snap?.guarantee_applied">
              <span class="badge good">已套用保底</span>
            </template>
          </td>
          <td>
            {{ item.source_id ?? '—' }}
            <small v-if="itemSnapshot(item as Record<string, unknown>)?.snap?.guarantee_applied" class="quiet">
              <br />出席 {{ itemSnapshot(item as Record<string, unknown>)?.people ?? '—' }} 人 · 計薪 {{ itemSnapshot(item as Record<string, unknown>)?.points ? points(String(itemSnapshot(item as Record<string, unknown>)?.points)) : '—' }} · 原始計算 {{ money(String(itemSnapshot(item as Record<string, unknown>)?.snap?.computed_minor ?? '0')) }}
            </small>
          </td>
          <td>{{ money(item.amount_minor) }}</td>
        </tr>
      </tbody></table></div>
    </article>
  </Teleport>
  <div class="stack">
    <label v-if="!knownName && teacherAccount">薪資條顯示姓名（選填）<input v-model="enteredName" maxlength="100" autocomplete="off" /></label>
    <div class="actions end">
      <button type="button" class="secondary small" @click="exportDetails">下載 CSV 明細</button>
      <button type="button" class="secondary small" @click="printStatement">列印／存成 PDF</button>
    </div>
  </div>
</template>
