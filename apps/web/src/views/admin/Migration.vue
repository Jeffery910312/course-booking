<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight } from 'lucide-vue-next'
import { get, previewCsv, write } from '../../api/client'
import Badge from '../../components/Badge.vue'
import Command from '../../components/Command.vue'
import CsvInput from '../../components/CsvInput.vue'
import DataTable from '../../components/DataTable.vue'
import Feedback from '../../components/Feedback.vue'
import { useCommand } from '../../lib/commands'
import { blankCsv, prepareCsv, type CsvDraft, type CsvField } from '../../lib/csv'
import { money, points } from '../../lib/format'
import { textField } from '../../lib/forms'
import { useAction } from '../../lib/state'

type Kind = 'students' | 'cards' | 'bookings'
interface Report { totals: Record<string, string | number>; issues: { kind: Kind; line: number; error: string }[] }
interface Batch { id: string; source: string; status: string; report?: Report | null; created_at: string }
const fields: Record<Kind, CsvField[]> = {
  students: [{ key: 'legacy_id', name: '來源學生鍵' }, { key: 'email', name: '電子郵件' }, { key: 'name', name: '姓名' }, { key: 'phone', name: '電話', optional: true }],
  cards: [
    { key: 'legacy_id', name: '來源課卡鍵' }, { key: 'student_id', name: '來源學生鍵' },
    { key: 'original_points', name: '原始點數（百分之一點）' }, { key: 'remaining_points', name: '可用點數（百分之一點）' },
    { key: 'paid_amount_minor', name: '原始金額（分）' }, { key: 'remaining_value_minor', name: '可用價值（分）' },
    { key: 'purchased_at', name: '購買時間' }, { key: 'activated_at', name: '啟用時間' }, { key: 'expires_at', name: '到期時間' },
    { key: 'category', name: '分類', optional: true },
  ],
  bookings: [
    { key: 'legacy_id', name: '來源預約鍵' }, { key: 'student_id', name: '來源學生鍵' }, { key: 'session_id', name: '新系統場次 UUID' },
    { key: 'card_id', name: '來源課卡鍵' }, { key: 'points', name: '待核銷點數（百分之一點）' }, { key: 'amount_minor', name: '待核銷價值（分）' }, { key: 'already_deducted', name: '已扣點（true）' },
  ],
}
const titles: Record<Kind, string> = { students: '學生', cards: '課卡', bookings: '未來預約' }
const draft = ref<Record<Kind, CsvDraft>>({ students: blankCsv(), cards: blankCsv(), bookings: blankCsv() })
const kind = ref<Kind>('students')
const demo = import.meta.env.VITE_DEMO_MODE === 'true'
async function fillSample() {
  const selected = kind.value
  draft.value[selected] = { ...blankCsv(), csv: await previewCsv(selected) }
}
const id = ref('')
const batch = ref<Batch>()
const report = ref<Report>()
const uploaded = ref<Kind[]>([])
const { command, post } = useCommand()
const { busy, error, notice, run } = useAction()
const editable = computed(() => !!batch.value && !['COMMITTED', 'ROLLED_BACK'].includes(batch.value.status))
const totals: Record<string, string> = {
  students: '學生', cards: '課卡', bookings: '預約', skipped: '略過',
  available_points: '可用點數', reserved_points: '待核銷點數', available_value_minor: '可用價值',
  reserved_value_minor: '待核銷價值', due_30_points: '30 天內到期點數',
}
function displayTotal(key: string, value: string | number) {
  if (key.endsWith('_minor')) return money(String(value))
  if (key.endsWith('_points')) return points(String(value))
  return String(value)
}
function endpoint() { return '/admin/migrations/' + encodeURIComponent(batch.value?.id ?? id.value.trim()) }
async function reload() {
  const data = await get<Batch>(endpoint())
  batch.value = data
  id.value = data.id
  report.value = data.report ?? undefined
}
function openBatch() {
  return run(async () => { batch.value = undefined; report.value = undefined; uploaded.value = []; await reload() })
}
function create() {
  post<Batch>('/admin/migrations', {
    title: '建立轉移批次', fields: [textField('source', '來源商家', true)], initial: { source: 'OMCEAN' },
    description: '同一家 Omcean 商店重跑時請沿用相同來源名稱。', button: '建立批次',
  }, result => { batch.value = result; report.value = undefined; id.value = result.id; uploaded.value = [] })
}
function upload() {
  const type = kind.value
  return run(async () => {
    const data = prepareCsv(draft.value[type], fields[type])
    const result = await write<{ status: string }>(endpoint() + '/files', { kind: type, ...data })
    if (batch.value) batch.value = { ...batch.value, status: result.status }
    report.value = undefined
    if (!uploaded.value.includes(type)) uploaded.value.push(type)
  }, titles[type] + ' CSV 已上傳。請重新執行 Dry-Run。')
}
function step(operation: 'dry-run' | 'commit' | 'rollback') {
  const config = {
    'dry-run': { title: 'Dry-Run 預檢', description: '逐列模擬資料轉移，並列出筆數及錯誤。', button: '執行預檢' },
    commit: { title: 'Commit 正式匯入', description: '請核對預檢總數、可用及待核銷價值。提交後將建立正式資料與期初分錄。', button: '確認正式匯入' },
    rollback: { title: 'Rollback 回滾批次', description: '僅未發生後續業務異動且帳號未被認領的批次可回滾。系統會以反向流水保留完整紀錄。', button: '確認回滾', destructive: true },
  }[operation]
  post<Report | { id: string; status: string }>(endpoint() + '/' + operation, config, async result => {
    if ('status' in result) {
      if (batch.value) batch.value = { ...batch.value, status: result.status }
    } else {
      report.value = result
      if (batch.value && operation === 'commit') batch.value = { ...batch.value, status: 'COMMITTED' }
      if (batch.value && operation === 'dry-run' && result.issues.length === 0) batch.value = { ...batch.value, status: 'VALIDATED' }
    }
    await run(async () => {
      const fresh = await get<Batch>(endpoint())
      batch.value = fresh
      if ('totals' in result) report.value = result
      else report.value = fresh.report ?? undefined
    })
  })
}
</script>
<template>
  <section class="panel stack">
    <div class="section-head"><h2>轉移批次</h2><button class="primary" :disabled="busy" @click="create">建立批次</button></div>
    <form class="actions form-actions" @submit.prevent="openBatch"><label class="grow">開啟既有批次<input v-model="id" placeholder="輸入批次 UUID" required /></label><button class="secondary" type="submit" :disabled="busy">載入批次</button></form>
    <Feedback :busy="busy" :error="error" :notice="notice" />
    <dl v-if="batch" class="details"><dt>批次</dt><dd><code class="wrap">{{ batch.id }}</code></dd><dt>來源</dt><dd>{{ batch.source }}</dd><dt>狀態</dt><dd><Badge :value="batch.status" /></dd></dl>
  </section>
  <section v-if="editable" class="panel stack">
    <div class="section-head"><h2>上傳轉移 CSV</h2><button v-if="demo" type="button" class="secondary small" :disabled="busy" @click="fillSample">填入示範 CSV</button></div>
    <p class="quiet">學生與課卡使用 Omcean 來源鍵，日期時間須含時區。未來預約必須已扣點、僅用同批一張課卡，並對應到新系統場次 UUID。同類重傳會替換整份檔案。</p>
    <div class="tabs"><button v-for="(title, key) in titles" :key="key" :class="{ active: kind === key }" :disabled="busy" @click="kind = key">{{ title }}{{ uploaded.includes(key) ? ' ✓' : '' }}</button></div>
    <form class="stack" @submit.prevent="upload"><CsvInput :key="kind" v-model="draft[kind]" :fields="fields[kind]" :disabled="busy" /><div><button class="secondary" :disabled="busy" type="submit">上傳 {{ titles[kind] }} CSV</button></div></form>
  </section>
  <section v-if="batch" class="panel stack">
    <div class="section-head"><h2>預檢、匯入與回滾</h2><Badge :value="batch.status" /></div>
    <div class="actions">
      <button v-if="editable" class="secondary" :disabled="busy" @click="step('dry-run')">Dry-Run 預檢</button>
      <button v-if="editable" class="primary" :disabled="busy || batch.status !== 'VALIDATED'" @click="step('commit')">Commit 正式匯入 <ArrowRight :size="16" /></button>
      <button v-if="batch.status === 'COMMITTED'" class="danger" :disabled="busy" @click="step('rollback')">Rollback 回滾</button>
    </div>
    <template v-if="report">
      <div class="dashboard-grid"><div v-for="(value, key) in report.totals" :key="key" class="check-card"><span>{{ totals[key] ?? key }}</span><strong>{{ displayTotal(key, value) }}</strong></div></div>
      <h3>逐列錯誤</h3><DataTable :rows="report.issues ?? []" :columns="{ kind: '檔案', line: '列', error: '錯誤' }" empty="沒有逐列錯誤" />
    </template>
  </section>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
