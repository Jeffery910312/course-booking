<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ShieldCheck } from 'lucide-vue-next'
import { get } from '../../api/client'
import type { HealthRun, PeriodPrecheck, Row } from '../../api/types'
import Badge from '../../components/Badge.vue'
import Command from '../../components/Command.vue'
import DataTable from '../../components/DataTable.vue'
import Feedback from '../../components/Feedback.vue'
import Modal from '../../components/Modal.vue'
import { useCommand } from '../../lib/commands'
import { dateTime, today } from '../../lib/format'
import { allowed, useAction, useLatestRequest } from '../../lib/state'

const sections = [
  { key: 'checks', label: '帳務健檢' }, { key: 'deferred', label: '預收款' }, { key: 'journals', label: '會計分錄' },
  { key: 'periods', label: '月結關帳' }, { key: 'audit', label: '稽核日誌' },
]
const checks = [
  { key: 'CARD_BALANCE', title: '課卡點數與點值' }, { key: 'BOOKING', title: '預約與待核銷' }, { key: 'DEFERRED', title: '預收款負債' },
  { key: 'ORDER_BANK', title: '訂單與銀行核銷' }, { key: 'PAYROLL', title: '計薪與發放' }, { key: 'HASH_CHAIN', title: '流水雜湊鏈' },
]
const configs: Record<string, { endpoint: string; columns: Record<string, string> }> = {
  deferred: { endpoint: '/admin/accounting/deferred-revenue', columns: { id: '課卡', student_id: '學生', status: '狀態', available_value_minor: '可用價值', reserved_value_minor: '待核銷價值', total_minor: '總額' } },
  journals: { endpoint: '/admin/accounting/journals', columns: { id: '分錄', posting_date: '入帳日期', kind: '類型', source_id: '來源', account: '科目', debit_minor: '借方', credit_minor: '貸方' } },
  periods: { endpoint: '/admin/accounting-periods', columns: { period_start: '開始日', period_end: '結束日（不含）', status: '狀態' } },
  audit: { endpoint: '/admin/audit-logs', columns: { seq: '序號', created_at: '時間', actor_id: '操作人', action: '操作', reason: '原因', ip: '來源 IP', epoch: 'Epoch', detail: '明細' } },
}
const availableSections = sections.filter(item => allowed(configs[item.key]?.endpoint ?? '/admin/reconciliation-runs'))
const tab = ref(availableSections[0]?.key ?? 'audit')
const history = ref<HealthRun[]>([])
const selected = ref<HealthRun>()
const filter = ref('')
const rows = ref<Record<string, Row[]>>({})
const month = ref(today().slice(0, 7))
const precheckPeriod = ref<Row>()
const precheckData = ref<PeriodPrecheck>()
const precheckAction = useLatestRequest<PeriodPrecheck>()
function dismissPrecheck() {
  precheckAction.reset()
  precheckPeriod.value = undefined
  precheckData.value = undefined
}
const historyOperation = useAction()
const { busy, error, notice, run } = useAction()
const { command, post, confirm } = useCommand()
const issues = computed(() => selected.value?.issues?.filter(item => !filter.value || item.rule_code === filter.value) ?? [])
async function loadHistory() {
  const value = await get<HealthRun[]>('/admin/reconciliation-runs')
  history.value = value.sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? ''))
}
function refresh() {
  const page = tab.value
  return run(async () => {
    if (page === 'checks') {
      await loadHistory()
      if (!selected.value && history.value.length) await choose(history.value[0].id)
    } else {
      rows.value[page] = await get<Row[]>(configs[page].endpoint)
    }
  })
}
onMounted(refresh)
function choose(id: string) {
  return historyOperation.run(async () => {
    selected.value = await get<HealthRun>('/admin/reconciliation-runs/' + id)
    filter.value = ''
  })
}
function checkAll() {
  post<HealthRun>('/admin/reconciliation-runs', { title: '執行六項帳務健檢', description: '檢查點數、預約、預收、銀行訂單、薪資與流水完整性。', button: '執行健檢' }, async value => {
    selected.value = value
    filter.value = ''
    await run(loadHistory)
  })
}
function createPeriod() {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month.value.trim())) {
    error.value = '請輸入有效的會計月份（格式 YYYY-MM）。'
    return
  }
  error.value = ''
  const start = month.value.trim() + '-01'
  confirm({ title: '建立會計月份', description: '建立 ' + start + ' 起的會計期間。' }, async () => {
    const { write } = await import('../../api/client')
    await write('/admin/accounting-periods', { period_start: start })
    await refresh()
    notice.value = '已建立會計月份。'
  })
}
function openPrecheck(row: Row) {
  precheckPeriod.value = row
  precheckData.value = undefined
  return precheckAction.load(() => get<PeriodPrecheck>('/admin/accounting-periods/' + row.id + '/precheck'),
    data => { precheckData.value = data })
}
function closePeriod(row: Row) {
  dismissPrecheck()
  post('/admin/accounting-periods/' + row.id + '/close', {
    title: '會計月結關帳', description: '將鎖定 ' + row.period_start + ' 起的會計月份。月份須已結束並通過全部關帳預檢。',
    destructive: true, button: '確認關帳',
  }, async () => { await refresh(); notice.value = '已完成會計關帳。' })
}
</script>

<template>
  <div class="tabs"><button v-for="item in availableSections" :key="item.key" :class="{ active: tab === item.key }" @click="tab = item.key; refresh()">{{ item.label }}</button></div>
  <Feedback :busy="busy" :error="error" :notice="notice" />
  <template v-if="tab === 'checks'">
    <section class="panel stack">
      <div class="section-head"><div><h2>六項自動化帳務健檢</h2><p v-if="selected" class="quiet">{{ dateTime(selected.created_at) }} <Badge :value="selected.result" /></p></div><button class="primary" :disabled="busy" @click="checkAll"><ShieldCheck :size="18" /> 執行健檢</button></div>
      <div class="dashboard-grid">
        <button v-for="item in checks" :key="item.key" class="check-card" :class="{ flagged: (selected?.summary?.[item.key] ?? 0) > 0, selected: filter === item.key }" :aria-pressed="filter === item.key" @click="filter = filter === item.key ? '' : item.key">
          <span>{{ item.title }}</span><strong>{{ selected?.summary?.[item.key] ?? '—' }}</strong><small>{{ item.key }} · 異常筆數</small>
        </button>
      </div>
    </section>
    <section v-if="selected" class="panel stack"><div class="section-head"><h2>異常明細</h2><button v-if="filter" class="secondary small" @click="filter = ''">顯示全部</button></div>
      <DataTable :rows="issues" :columns="{ rule_code: '健檢規則', entity_id: '資料識別碼', details: '異常詳情' }" empty="此範圍沒有異常" />
    </section>
    <section class="panel stack"><div class="section-head"><h2>歷次健檢</h2><button class="secondary small" :disabled="busy" @click="refresh">更新清單</button></div>
      <Feedback :busy="historyOperation.busy.value" :error="historyOperation.error.value" />
      <DataTable :rows="history" :columns="{ created_at: '執行時間', result: '結果', id: '紀錄' }"><template #actions="{ row }"><button class="secondary small" :disabled="historyOperation.busy.value" @click="choose((row as HealthRun).id)">檢視</button></template></DataTable>
    </section>
  </template>
  <section v-else class="panel stack">
    <div class="section-head"><h2>{{ sections.find(item => item.key === tab)?.label }}</h2><button class="secondary small" :disabled="busy" @click="refresh">重新整理</button></div>
    <p v-if="tab === 'deferred'" class="quiet">可用與待核銷價值屬預收負債。逾期待處理價值可在會計分錄查看 EXPIRY_HOLD 科目。</p>
    <p v-if="tab === 'audit'" class="quiet">顯示最近 500 筆操作。</p>
    <form v-if="tab === 'periods'" class="actions form-actions" @submit.prevent="createPeriod"><label>會計月份<input v-model="month" type="month" placeholder="YYYY-MM" required /></label><button type="submit" class="primary">建立月份</button></form>
    <DataTable v-if="tab === 'periods'" :rows="rows[tab] ?? []" :columns="configs[tab].columns"><template #actions="{ row }"><button v-if="(row as Row).status === 'OPEN'" class="primary small" @click="openPrecheck(row as Row)">關帳預檢</button></template></DataTable>
    <DataTable v-else :rows="rows[tab] ?? []" :columns="configs[tab].columns" />
  </section>
  <Modal v-if="precheckPeriod" :title="'月結關帳前置檢查 — ' + precheckPeriod.period_start" @close="dismissPrecheck">
    <Feedback :busy="precheckAction.busy.value" :error="precheckAction.error.value" />
    <template v-if="precheckData">
      <div class="message" :class="precheckData.can_close ? 'success' : 'error'">
        <strong>{{ precheckData.can_close ? '全部 8 項關帳預檢皆已通過，可執行月結關帳。' : '尚有未完成項目阻擋關帳，請先處理以下紅字項目：' }}</strong>
      </div>
      <div class="dashboard-grid">
        <div class="check-card" :class="{ flagged: precheckData.unmatched_bank_entries > 0 }"><span>未核銷銀行入帳（阻擋關帳）</span><strong>{{ precheckData.unmatched_bank_entries }}</strong></div>
        <div class="check-card" :class="{ flagged: precheckData.needs_refund_review_orders > 0 }"><span>待退費審查訂單（阻擋關帳）</span><strong>{{ precheckData.needs_refund_review_orders }}</strong></div>
        <div class="check-card" :class="{ flagged: precheckData.uncompleted_sessions > 0 }"><span>未完課場次</span><strong>{{ precheckData.uncompleted_sessions }}</strong></div>
        <div class="check-card" :class="{ flagged: precheckData.unsettled_bookings > 0 }"><span>未結算預約</span><strong>{{ precheckData.unsettled_bookings }}</strong></div>
        <div class="check-card" :class="{ flagged: precheckData.missing_pay_snapshots > 0 }"><span>缺薪資快照</span><strong>{{ precheckData.missing_pay_snapshots }}</strong></div>
        <div class="check-card" :class="{ flagged: precheckData.unconfirmed_payroll_runs > 0 }"><span>未核定薪資週期</span><strong>{{ precheckData.unconfirmed_payroll_runs }}</strong></div>
        <div class="check-card" :class="{ flagged: precheckData.pending_refunds > 0 }"><span>待打款退款</span><strong>{{ precheckData.pending_refunds }}</strong></div>
        <div class="check-card" :class="{ flagged: precheckData.result !== 'PASS' }"><span>六大帳務健檢</span><strong>{{ precheckData.result }}</strong></div>
      </div>
      <p v-if="!precheckData.elapsed" class="message warning">此會計月份尚未結束（須待次月 1 日後才可關帳）。</p>
      <div class="actions end">
        <button type="button" class="secondary" @click="dismissPrecheck">返回</button>
        <button type="button" class="danger" :disabled="!precheckData.can_close" @click="closePeriod(precheckPeriod)">確認關帳</button>
      </div>
    </template>
  </Modal>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
