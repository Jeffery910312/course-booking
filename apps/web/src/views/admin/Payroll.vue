<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { Plus } from 'lucide-vue-next'
import { formatUnits } from '@booking/shared'
import { get, write } from '../../api/client'
import type { Row, Statement as PayStatement } from '../../api/types'
import Badge from '../../components/Badge.vue'
import Command from '../../components/Command.vue'
import DataTable from '../../components/DataTable.vue'
import Feedback from '../../components/Feedback.vue'
import FormFields from '../../components/FormFields.vue'
import Modal from '../../components/Modal.vue'
import Statement from '../../components/Statement.vue'
import { useCommand } from '../../lib/commands'
import { dateTime, decimalToMinor, money, shortId, statusLabel, today } from '../../lib/format'
import { downloadCsv } from '../../lib/export'
import { decimal, formBody, initialValues, integer, option, options, reason, select, textField, type Field } from '../../lib/forms'
import { useAction } from '../../lib/state'

interface Run { id: string; status: string; revision: number; period_start: string; period_end: string }
const tab = ref('rules')
const teachers = ref<Row[]>([])
const courses = ref<Row[]>([])
const rules = ref<Row[]>([])
const runs = ref<Run[]>([])
const runId = ref('')
const activeRun = computed(() => runs.value.find(item => item.id === runId.value))
const statements = ref<PayStatement[]>([])
const statement = ref<PayStatement>()
const rule = ref<Row>()
const ruleOpen = ref(false)
const tiers = ref<{ people: string; amount: string }[]>([])
const values = reactive<Record<string, string | boolean>>({})
const kinds = ['ATTENDANCE_TIER', 'BASE_SALARY', 'PER_SESSION', 'HOURLY', 'BASE_PLUS_HEAD', 'PER_POINT', 'REVENUE_SHARE']
const kindOptions = kinds.map(key => option(key, statusLabel(key)))
const fields = computed<Field[]>(() => [
  select('teacher_id', '老師', options(teachers.value)), select('course_id', '適用課程', options(courses.value), true),
  textField('category', '適用分類', true), select('rule_type', '計薪方式', kindOptions),
  { ...decimal('rate_minor', '基準費率（元）'), visible: state => !!state.rule_type && !['ATTENDANCE_TIER', 'REVENUE_SHARE'].includes(String(state.rule_type)) },
  { ...decimal('extra_minor', '超出門檻每人加給（元）'), visible: state => state.rule_type === 'BASE_PLUS_HEAD' },
  { ...integer('threshold', '人數門檻'), visible: state => state.rule_type === 'BASE_PLUS_HEAD' },
  { ...integer('share_bps', '分潤基點', 0, 10000), hint: '4,000 基點為 40%。', visible: state => state.rule_type === 'REVENUE_SHARE' },
  { key: 'pay_no_show', label: '未到學生納入計薪人數', type: 'check' },
])
const { command, confirm, post } = useCommand()
const load = useAction()
const detail = useAction()
const edit = useAction()
const month = ref(today().slice(0, 7))
function teacherName(id: unknown) { return String(teachers.value.find(item => item.id === id)?.name ?? id ?? '—') }
const displayRules = computed(() => rules.value.map(item => ({ ...item, teacher: teacherName(item.teacher_id) })))
const displayStatements = computed(() => statements.value.map(item => ({ ...item, teacher: teacherName(item.teacher_id) })))
function refresh() {
  return load.run(async () => {
    const tasks = [
      get<Row[]>('/admin/teachers').then(value => { teachers.value = value }),
      get<Row[]>('/admin/courses').then(value => { courses.value = value }),
      get<Row[]>('/admin/pay-rules').then(value => { rules.value = value }),
      get<Run[]>('/admin/payroll-runs').then(value => { runs.value = value }),
    ]
    const failed = (await Promise.allSettled(tasks)).find(result => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  })
}
function refreshRun(id: string) {
  return detail.run(async () => {
    runId.value = id
    statements.value = []
    statements.value = await get<PayStatement[]>('/admin/payroll-runs/' + id)
  })
}
onMounted(refresh)
function editRule(row?: Row) {
  rule.value = row
  Object.assign(values, initialValues(fields.value, row))
  const oldTiers = row?.tiers as { min_people: number; amount_minor: string }[] | undefined
  tiers.value = oldTiers?.length ? oldTiers.map(tier => ({
    people: String(tier.min_people), amount: money(tier.amount_minor).slice(3).replaceAll(',', ''),
  })) : [{ people: '1', amount: '' }]
  edit.error.value = ''
  ruleOpen.value = true
}
function saveRule() {
  return edit.run(async () => {
    const body: Record<string, unknown> = formBody(fields.value, values)
    if (body.rule_type === 'ATTENDANCE_TIER') {
      const sorted = tiers.value.map(tier => ({ min_people: Number(tier.people), amount_minor: decimalToMinor(tier.amount) }))
        .sort((a, b) => a.min_people - b.min_people)
      if (sorted.some(item => !Number.isSafeInteger(item.min_people) || item.min_people < 1 || BigInt(item.amount_minor) < 0n) ||
          new Set(sorted.map(item => item.min_people)).size !== sorted.length) throw new Error('階梯門檻必須為不重複的正整數，金額不可為負。')
      body.tiers = sorted
    }
    await write('/admin/pay-rules' + (rule.value ? '/' + rule.value.id : ''), body, rule.value ? 'PATCH' : 'POST')
    ruleOpen.value = false
    await refresh()
    load.notice.value = '已儲存計薪規則版本。'
  })
}
function disableRule(id: string) {
  confirm({ title: '停用計薪規則', description: '規則將停止套用於未來計薪，已鎖定快照可繼續查閱。', destructive: true }, async () => {
    await write('/admin/pay-rules/' + id, {}, 'DELETE')
    await refresh()
  })
}
function createRun() {
  const start = month.value + '-01'
  const nextMonth = new Date(start + 'T00:00:00Z')
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1)
  const end = nextMonth.toISOString().slice(0, 10)
  confirm({ title: '建立薪資週期', description: start + ' 至 ' + end + '（不含結束日）。' }, async () => {
    const result = await write<Run>('/admin/payroll-runs', { period_start: start, period_end: end })
    await refresh()
    await refreshRun(result.id)
  })
}
function runAction(run: Run, action: 'adjustments' | 'calculate' | 'confirm') {
  const config = {
    adjustments: { title: '新增薪資加減項', description: '登記調整後請重新試算。', fields: [select('teacher_id', '老師', options(teachers.value)), decimal('amount_minor', '調整金額（元，負數為扣減）'), reason] },
    calculate: { title: '試算薪資', description: '試算會建立一個新的薪資版本。', button: '執行試算' },
    confirm: { title: '核定並鎖定薪資', description: '月份結束、完課及試算來源一致後才可核定。', button: '核定鎖帳' },
  }[action]
  post('/admin/payroll-runs/' + run.id + '/' + action, config, async () => { await refresh(); await refreshRun(run.id) })
}
function showStatement(id: string) {
  return detail.run(async () => {
    const entry = await get<PayStatement>('/admin/payroll-statements/' + id)
    const run = runs.value.find(item => item.id === entry.run_id)
    statement.value = { ...entry, period_start: entry.period_start ?? run?.period_start, period_end: entry.period_end ?? run?.period_end }
  })
}
function exportRun(run: Run) {
  const entries = statements.value.filter(item => item.run_id === run.id)
  return detail.run(async () => {
    const rows: string[][] = []
    for (let start = 0; start < entries.length; start += 8) {
      const batch = await Promise.all(entries.slice(start, start + 8).map(async entry => {
        const item = entry.items == null ? await get<PayStatement>('/admin/payroll-statements/' + entry.id) : entry
        if (item.items == null) throw new Error('薪資單明細尚未載入，請重新匯出。')
        return [teacherName(item.teacher_id), formatUnits(BigInt(item.net_minor)), statusLabel(item.status ?? run.status), String(item.items.length)]
      }))
      rows.push(...batch)
    }
    downloadCsv('薪資總表-' + run.period_start.slice(0, 7) + '.csv', ['老師', '應發金額（新台幣元）', '狀態', '明細筆數'], rows)
  })
}
function payment(id: string) {
  post<{ paid_at: string; amount_minor: string }>('/admin/payroll-statements/' + id + '/payments', {
    title: '標記薪資已發放', description: '請填入已實際完成的付款參考號。',
    fields: [textField('reference', '付款參考號'), textField('note', '備註', true)], button: '登記發放',
  }, async result => {
    statement.value = undefined
    await refresh()
    if (runId.value) await refreshRun(runId.value)
    detail.notice.value = '已登記 ' + money(result.amount_minor) + ' · ' + dateTime(result.paid_at)
  })
}
</script>
<template>
  <div class="tabs"><button :class="{ active: tab === 'rules' }" @click="tab = 'rules'">計薪規則</button><button :class="{ active: tab === 'runs' }" @click="tab = 'runs'">月結薪資</button></div>
  <Feedback :busy="load.busy.value" :error="load.error.value" :notice="load.notice.value" />
  <section v-if="tab === 'rules'" class="panel stack">
    <div class="section-head"><h2>老師計薪規則</h2><div class="actions"><button class="secondary small" :disabled="load.busy.value" @click="refresh">重新整理</button><button class="primary small" @click="editRule()"><Plus :size="16" /> 新增規則</button></div></div>
    <DataTable :rows="displayRules" :columns="{ teacher: '老師', course_id: '課程', category: '分類', rule_type: '計薪方式', rate_minor: '基準費率', tiers: '階梯', active: '啟用' }">
      <template #actions="{ row }"><template v-if="(row as Row).active !== false"><button class="secondary small" @click="editRule(row as Row)">建立新版</button><button class="danger small" @click="disableRule((row as Row).id)">停用</button></template></template>
    </DataTable>
  </section>
  <template v-else>
    <section class="panel stack">
      <div class="section-head"><h2>薪資週期</h2><button class="secondary small" :disabled="load.busy.value" @click="refresh">重新整理</button></div>
      <form class="actions form-actions" @submit.prevent="createRun"><label>建立月份<input v-model="month" type="month" required /></label><button class="primary" type="submit">建立月結週期</button></form>
      <DataTable :rows="runs" :columns="{ period_start: '開始日', period_end: '結束日（不含）', revision: '版本', status: '狀態' }">
        <template #actions="{ row }"><button class="secondary small" :disabled="detail.busy.value" @click="refreshRun((row as Run).id)">查看週期</button></template>
      </DataTable>
    </section>
    <section v-if="activeRun" class="panel stack">
      <div class="section-head"><h2>{{ activeRun.period_start.slice(0, 7) }} 薪資單</h2><div class="actions"><Badge :value="activeRun.status" /><button type="button" class="secondary small" :disabled="detail.busy.value || !statements.length" @click="exportRun(activeRun)">匯出本期薪資總表 CSV</button></div></div>
      <div v-if="!['CONFIRMED', 'PAID'].includes(activeRun.status)" class="actions">
        <button class="secondary small" @click="runAction(activeRun, 'adjustments')">薪資加減項</button><button class="secondary small" @click="runAction(activeRun, 'calculate')">試算</button><button class="primary small" @click="runAction(activeRun, 'confirm')">核定鎖帳</button>
      </div>
      <Feedback :busy="detail.busy.value" :error="detail.error.value" :notice="detail.notice.value" />
      <DataTable :rows="displayStatements" :columns="{ teacher: '老師', revision: '版本', net_minor: '薪資金額', status: '狀態' }">
        <template #actions="{ row }"><button class="secondary small" :disabled="detail.busy.value" @click="showStatement((row as PayStatement).id)">明細</button></template>
      </DataTable>
    </section>
  </template>
  <Modal v-if="ruleOpen" :title="rule ? '建立規則新版本' : '新增計薪規則'" :locked="edit.busy.value" @close="ruleOpen = false">
    <form class="stack" @submit.prevent="saveRule">
      <FormFields :fields="fields" :values="values" :disabled="edit.busy.value" />
      <section v-if="values.rule_type === 'ATTENDANCE_TIER'" class="stack">
        <div class="section-head"><h3>出席門檻與授課費</h3><button type="button" class="secondary small" :disabled="edit.busy.value" @click="tiers.push({ people: '', amount: '' })">新增一階</button></div>
        <div v-for="(tier, index) in tiers" :key="index" class="form-grid tier-row">
          <label>最低人數<input v-model="tier.people" type="number" min="1" step="1" required :disabled="edit.busy.value" /></label>
          <label>金額（元）<input v-model="tier.amount" inputmode="decimal" required :disabled="edit.busy.value" /></label>
          <button type="button" class="danger small" :disabled="tiers.length === 1 || edit.busy.value" @click="tiers.splice(index, 1)">移除</button>
        </div>
      </section>
      <Feedback :busy="edit.busy.value" :error="edit.error.value" /><div class="actions end"><button type="button" class="secondary" :disabled="edit.busy.value" @click="ruleOpen = false">返回</button><button type="submit" class="primary" :disabled="edit.busy.value">儲存規則</button></div>
    </form>
  </Modal>
  <Modal v-if="statement" :title="'薪資單 #' + shortId(statement.id)" @close="statement = undefined">
    <Statement :statement="statement" :teacher-name="teacherName(statement.teacher_id)" />
    <div v-if="activeRun?.status === 'CONFIRMED' && statement.status !== 'PAID'" class="actions end"><button class="primary" @click="payment(statement.id)">標記已發薪</button></div>
  </Modal>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
