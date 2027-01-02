<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { Plus } from 'lucide-vue-next'
import { formatUnits } from '@booking/shared'
import { get, write } from '../../api/client'
import type { PaySimulateResult, Row, Statement as PayStatement } from '../../api/types'
import Badge from '../../components/Badge.vue'
import Command from '../../components/Command.vue'
import DataTable from '../../components/DataTable.vue'
import Feedback from '../../components/Feedback.vue'
import FormFields from '../../components/FormFields.vue'
import Modal from '../../components/Modal.vue'
import Statement from '../../components/Statement.vue'
import { useCommand } from '../../lib/commands'
import { dateTime, decimalToMinor, money, points, shortId, statusLabel, today } from '../../lib/format'
import { downloadCsv } from '../../lib/export'
import { decimal, formBody, initialValues, integer, option, options, reason, select, textField, type Field } from '../../lib/forms'
import { allowed, useAction } from '../../lib/state'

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
const tiers = ref<{ people: string; points: string; amount: string }[]>([])
const values = reactive<Record<string, string | boolean>>({})
const simForm = reactive({ attended_count: '3', payable_count: '3', unit_points: '1.5', unit_value: '400', duration_minutes: '60' })
const simResult = ref<PaySimulateResult>()
const simAction = useAction()
const kinds = ['ATTENDANCE_TIER', 'POINT_TIER', 'BASE_SALARY', 'PER_SESSION', 'HOURLY', 'BASE_PLUS_HEAD', 'BASE_PLUS_POINT', 'PER_POINT', 'REVENUE_SHARE']
const kindOptions = kinds.map(key => option(key, statusLabel(key)))
const guaranteeOptions = [
  option('IF_ATTENDED', '出席才保底（至少 1 位計薪學員）'),
  option('ALWAYS_IF_COMPLETED', '開課即保底（0 人完課亦核發）'),
]
const teacherField = () => allowed('/admin/teachers') ? select('teacher_id', '老師', options(teachers.value)) : textField('teacher_id', '老師 UUID')
const fields = computed<Field[]>(() => [
  teacherField(), { ...(allowed('/admin/courses') ? select('course_id', '適用課程', options(courses.value), true) : textField('course_id', '適用課程 UUID', true)), visible: state => state.rule_type !== 'BASE_SALARY' },
  { ...textField('category', '適用分類', true), visible: state => state.rule_type !== 'BASE_SALARY' }, select('rule_type', '計薪方式', kindOptions),
  { key: 'effective_from', label: '生效起日', type: 'date', optional: true, hint: '留白時採用系統預設生效日。' },
  { key: 'effective_until', label: '生效迄日（不含）', type: 'date', optional: true },
  { ...decimal('rate_minor', '基準費率／保底（元）'), visible: state => !!state.rule_type && !['ATTENDANCE_TIER', 'POINT_TIER', 'REVENUE_SHARE'].includes(String(state.rule_type)) },
  { ...decimal('extra_minor', '超出門檻每人／每點加給（元）'), visible: state => ['BASE_PLUS_HEAD', 'BASE_PLUS_POINT'].includes(String(state.rule_type)) },
  { ...integer('threshold', '人數門檻'), visible: state => state.rule_type === 'BASE_PLUS_HEAD' },
  { ...decimal('threshold_points', '內含門檻點數（點）'), hint: '例如 4.0 表示超過 4 點才計算每點加給。', visible: state => state.rule_type === 'BASE_PLUS_POINT' },
  { ...integer('share_bps', '分潤基點', 0, 10000), hint: '4,000 基點為 40%。', visible: state => state.rule_type === 'REVENUE_SHARE' },
  { ...decimal('min_guarantee_minor', '單堂保底開課薪資（元）', true), initial: '0', hint: '填 0 表示不保底。', visible: state => !!state.rule_type && state.rule_type !== 'BASE_SALARY' },
  { ...select('guarantee_mode', '保底觸發條件', guaranteeOptions), initial: 'IF_ATTENDED', visible: state => !!state.rule_type && state.rule_type !== 'BASE_SALARY' },
  { key: 'pay_no_show', label: '未到學生納入計薪人數', type: 'check' },
])
const { command, confirm, post } = useCommand()
const load = useAction()
const detail = useAction()
const edit = useAction()
const month = ref(today().slice(0, 7))
function teacherName(id: unknown) { return String(teachers.value.find(item => item.id === id)?.name ?? id ?? '—') }
const displayRules = computed(() => rules.value.map(item => {
  const minG = BigInt(String(item.min_guarantee_minor ?? '0'))
  return {
    ...item,
    teacher: teacherName(item.teacher_id),
    guarantee: minG > 0n ? money(minG) + '（' + statusLabel(String(item.guarantee_mode ?? 'IF_ATTENDED')) + '）' : '無保底',
  }
}))
const displayStatements = computed(() => statements.value.map(item => ({ ...item, teacher: teacherName(item.teacher_id) })))
function refresh() {
  return load.run(async () => {
    const tasks = [
      ...(allowed('/admin/teachers') ? [get<Row[]>('/admin/teachers').then(value => { teachers.value = value })] : []),
      ...(allowed('/admin/courses') ? [get<Row[]>('/admin/courses').then(value => { courses.value = value })] : []),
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
  if (row?.rule_type === 'BASE_SALARY') {
    values.effective_from = String(row.effective_from ?? '') > today() ? String(row.effective_from) : today()
  }
  if (!row) {
    values.min_guarantee_minor = '0'
    values.guarantee_mode = 'IF_ATTENDED'
  }
  const oldTiers = row?.tiers as { min_people?: number; min_points?: string; amount_minor: string }[] | undefined
  tiers.value = oldTiers?.length ? oldTiers.map(tier => ({
    people: String(tier.min_people ?? 1),
    points: formatUnits(BigInt(tier.min_points ?? '0')),
    amount: formatUnits(BigInt(tier.amount_minor)),
  })) : [{ people: '1', points: '1', amount: '' }]
  simResult.value = undefined
  simAction.error.value = ''
  edit.error.value = ''
  ruleOpen.value = true
}
function buildTiers(ruleType: string) {
  if (ruleType === 'ATTENDANCE_TIER') {
    const sorted = tiers.value.map(tier => ({ min_people: Number(tier.people), min_points: '0', amount_minor: decimalToMinor(tier.amount) }))
      .sort((a, b) => a.min_people - b.min_people)
    if (sorted.some(item => !Number.isSafeInteger(item.min_people) || item.min_people < 1 || BigInt(item.amount_minor) < 0n) ||
        new Set(sorted.map(item => item.min_people)).size !== sorted.length) {
      throw new Error('階梯人數門檻必須為不重複的正整數，金額不可為負。')
    }
    return sorted
  }
  if (ruleType === 'POINT_TIER') {
    const sorted = tiers.value.map(tier => ({ min_people: 0, min_points: decimalToMinor(tier.points), amount_minor: decimalToMinor(tier.amount) }))
      .sort((a, b) => (BigInt(a.min_points) > BigInt(b.min_points) ? 1 : BigInt(a.min_points) < BigInt(b.min_points) ? -1 : 0))
    if (sorted.some(item => BigInt(item.min_points) <= 0n || BigInt(item.amount_minor) < 0n) ||
        new Set(sorted.map(item => item.min_points)).size !== sorted.length) {
      throw new Error('點數階梯門檻必須為不重複的正數，金額不可為負。')
    }
    return sorted
  }
  return []
}
function saveRule() {
  return edit.run(async () => {
    const body: Record<string, unknown> = formBody(fields.value, values)
    const ruleType = String(body.rule_type)
    if (ruleType === 'ATTENDANCE_TIER' || ruleType === 'POINT_TIER') {
      body.tiers = buildTiers(ruleType)
    }
    if (ruleType === 'BASE_SALARY') {
      delete body.min_guarantee_minor
      delete body.guarantee_mode
    } else if (!body.min_guarantee_minor) {
      body.min_guarantee_minor = '0'
    }
    await write('/admin/pay-rules' + (rule.value ? '/' + rule.value.id : ''), body, rule.value ? 'PATCH' : 'POST')
    ruleOpen.value = false
    await refresh()
    load.notice.value = '已儲存計薪規則版本。'
  })
}
function simulateRule() {
  return simAction.run(async () => {
    const ruleType = String(values.rule_type || '')
    if (!ruleType) throw new Error('請先選擇計薪方式。')
    const people = Number(simForm.payable_count)
    const attended_count = Number(simForm.attended_count)
    if ([simForm.payable_count,simForm.attended_count].some(n => String(n).trim() === '') ||
      !Number.isSafeInteger(attended_count) || attended_count < 0 || attended_count > people) throw new Error('請輸入兩欄人數，實際出席不得超過計薪人數。')
    const duration = Number(simForm.duration_minutes)
    if (!Number.isInteger(people) || people < 0) throw new Error('模擬計薪人數須為非負整數。')
    if (!Number.isInteger(duration) || duration < 1 || duration > 1440) throw new Error('課程時長須為 1 至 1440 分鐘。')
    const unitPts = decimalToMinor(simForm.unit_points)
    if (BigInt(unitPts) <= 0n) throw new Error('單人課程點數須大於 0。')
    const payload: Record<string, unknown> = {
      rule_type: ruleType,
      rate_minor: values.rate_minor ? decimalToMinor(String(values.rate_minor)) : '0',
      extra_minor: values.extra_minor ? decimalToMinor(String(values.extra_minor)) : '0',
      threshold: values.threshold ? Number(values.threshold) : 0,
      threshold_points: values.threshold_points ? decimalToMinor(String(values.threshold_points)) : '0',
      share_bps: values.share_bps ? Number(values.share_bps) : 0,
      min_guarantee_minor: ruleType === 'BASE_SALARY' ? '0' : (values.min_guarantee_minor ? decimalToMinor(String(values.min_guarantee_minor)) : '0'),
      guarantee_mode: ruleType === 'BASE_SALARY' ? 'IF_ATTENDED' : String(values.guarantee_mode || 'IF_ATTENDED'),
      tiers: (ruleType === 'ATTENDANCE_TIER' || ruleType === 'POINT_TIER') ? buildTiers(ruleType) : [],
      people, attended_count,
      unit_points: unitPts,
      unit_value_minor: decimalToMinor(simForm.unit_value),
      duration_minutes: duration,
    }
    simResult.value = await write<PaySimulateResult>('/admin/pay-rules/simulate', payload)
  })
}
function disableRule(id: string) {
  confirm({ title: '停用計薪規則', description: '規則將停止套用於未來計薪，已鎖定快照可繼續查閱。', destructive: true }, async () => {
    await write('/admin/pay-rules/' + id, {}, 'DELETE')
    await refresh()
  })
}
function createRun() {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month.value.trim())) {
    load.error.value = '請輸入有效的薪資月份（格式 YYYY-MM）。'
    return
  }
  load.error.value = ''
  const start = month.value.trim() + '-01'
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
    adjustments: { title: '新增薪資加減項', description: '登記調整後請重新試算。', fields: [teacherField(), decimal('amount_minor', '調整金額（元，負數為扣減）'), reason] },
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
    <DataTable :rows="displayRules" :columns="{ teacher: '老師', course_id: '課程', category: '分類', rule_type: '計薪方式', rate_minor: '基準費率', guarantee: '保底開課', tiers: '階梯', effective_from: '生效起日', effective_until: '生效迄日', active: '啟用' }">
      <template #actions="{ row }"><template v-if="(row as Row).active !== false"><button class="secondary small" @click="editRule(row as Row)">建立新版</button><button class="danger small" @click="disableRule((row as Row).id)">停用</button></template></template>
    </DataTable>
  </section>
  <template v-else>
    <section class="panel stack">
      <div class="section-head"><h2>薪資週期</h2><button class="secondary small" :disabled="load.busy.value" @click="refresh">重新整理</button></div>
      <form class="actions form-actions" @submit.prevent="createRun"><label>建立月份<input v-model="month" type="month" placeholder="YYYY-MM" required /></label><button class="primary" type="submit">建立月結週期</button></form>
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
      <p v-if="values.rule_type === 'BASE_SALARY'" class="quiet">跨月調薪依生效區間保留歷史底薪。請確認新合約的起日及不含當天的迄日。</p>
      <FormFields :fields="fields" :values="values" :disabled="edit.busy.value" />
      <section v-if="values.rule_type === 'ATTENDANCE_TIER' || values.rule_type === 'POINT_TIER'" class="stack">
        <div class="section-head">
          <h3>{{ values.rule_type === 'POINT_TIER' ? '總點數門檻與授課費' : '出席人數門檻與授課費' }}</h3>
          <button type="button" class="secondary small" :disabled="edit.busy.value" @click="tiers.push({ people: '', points: '', amount: '' })">新增一階</button>
        </div>
        <div v-for="(tier, index) in tiers" :key="index" class="form-grid tier-row">
          <label v-if="values.rule_type === 'ATTENDANCE_TIER'">最低人數<input v-model="tier.people" type="number" min="1" step="1" required :disabled="edit.busy.value" /></label>
          <label v-else>最低總點數（點）<input v-model="tier.points" inputmode="decimal" placeholder="例如 2.5" required :disabled="edit.busy.value" /></label>
          <label>金額（元）<input v-model="tier.amount" inputmode="decimal" required :disabled="edit.busy.value" /></label>
          <button type="button" class="danger small" :disabled="tiers.length === 1 || edit.busy.value" @click="tiers.splice(index, 1)">移除</button>
        </div>
      </section>

      <section v-if="values.rule_type && values.rule_type !== 'BASE_SALARY'" class="panel stack">
        <div class="section-head">
          <h3>計薪規則即時試算模擬器</h3>
          <button type="button" class="secondary small" :disabled="simAction.busy.value || edit.busy.value" @click="simulateRule">試算薪資</button>
        </div>
        <div class="form-grid">
          <label>實際出席人數<input v-model="simForm.attended_count" type="number" min="0" step="1" :disabled="simAction.busy.value" /></label>
          <label>計薪人數（含計薪未到者）<input v-model="simForm.payable_count" type="number" min="0" step="1" :disabled="simAction.busy.value" /></label>
          <label>單人課程點數<input v-model="simForm.unit_points" inputmode="decimal" :disabled="simAction.busy.value" /></label>
          <label>模擬單人課值（元）<input v-model="simForm.unit_value" inputmode="decimal" :disabled="simAction.busy.value" /></label>
          <label>課程時長（分）<input v-model="simForm.duration_minutes" type="number" min="1" max="1440" :disabled="simAction.busy.value" /></label>
        </div>
        <Feedback :busy="simAction.busy.value" :error="simAction.error.value" />
        <div v-if="simResult" class="stack">
          <div class="section-head">
            <strong>試算結果 · 出席 {{ simResult.attended_count }} 人／計薪 {{ simResult.payable_count }} 人</strong>
            <span v-if="simResult.guarantee_applied" class="badge good">已觸發保底開課</span>
            <span v-else class="badge">未觸發保底，依公式實計</span>
          </div>
          <div class="metrics">
            <div><small class="quiet">計薪總點數</small><strong>{{ points(simResult.total_points) }}</strong></div>
            <div><small class="quiet">原始公式金額</small><strong>{{ money(simResult.computed_minor) }}</strong></div>
            <div><small class="quiet">保底門檻</small><strong>{{ money(simResult.min_guarantee_minor) }}</strong></div>
            <div><small class="quiet">最終實計薪資</small><strong>{{ money(simResult.final_amount_minor) }}</strong></div>
          </div>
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
