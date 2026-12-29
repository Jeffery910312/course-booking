<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { get, write } from '../../api/client'
import type { Card, LedgerEntry, Row } from '../../api/types'
import Command from '../../components/Command.vue'
import DataTable from '../../components/DataTable.vue'
import Feedback from '../../components/Feedback.vue'
import ResourceEditor from '../../components/ResourceEditor.vue'
import Coupons from './Coupons.vue'
import { useCommand } from '../../lib/commands'
import { dateTimeField, decimal, integer, option, reason, select, textField, type Field, type FormState } from '../../lib/forms'
import { useAction } from '../../lib/state'

const tab = ref('plans')
const cards = ref<Card[]>([])
const students = ref<Row[]>([])
const search = ref('')
const recent = ref<LedgerEntry>()
const { busy, error, notice, run } = useAction()
const { command, confirm, post } = useCommand()
const visible = computed(() => {
  const term = search.value.trim().toLowerCase()
  return cards.value.map(card => {
    const student = students.value.find(row => row.id === card.student_id)
    return { ...card, student: String(student?.name ?? card.student_id), email: String(student?.email ?? ''), plan: card.plan_snapshot?.name ?? '課卡' }
  }).filter(card => !term || [card.id, card.student, card.email, card.plan].some(value => value.toLowerCase().includes(term)))
})
const fixed = (state: FormState) => state.activation_mode === 'FIXED_PERIOD'
const duration = (state: FormState) => !!state.activation_mode && !fixed(state)
const planFields: Field[] = [
  textField('name', '方案名稱'), decimal('price_minor', '售價（整元）'), decimal('grant_points', '發放點數（點）'), textField('category', '適用分類', true),
  select('activation_mode', '啟用方式', [option('ON_PURCHASE', '購買時啟用'), option('ON_FIRST_SESSION', '首堂啟用'), option('FIXED_PERIOD', '固定效期')]),
  { ...integer('valid_days', '效期（天）', 1), optional: true, visible: state => duration(state) && !state.valid_months, hint: '效期請選天或月。' },
  { ...integer('valid_months', '效期（月）', 1), optional: true, visible: state => duration(state) && !state.valid_days },
  { ...integer('activation_days', '啟用期限（天）', 1), optional: true, visible: state => state.activation_mode === 'ON_FIRST_SESSION', hint: '未填時預設 30 天。' },
  { ...dateTimeField('fixed_from', '固定開始時間（台北）'), visible: fixed },
  { ...dateTimeField('fixed_until', '固定結束時間（台北）'), visible: fixed },
]
function refresh() {
  return run(async () => {
    const [cardRows, studentRows] = await Promise.all([get<Card[]>('/admin/cards'), get<Row[]>('/admin/students')])
    cards.value = cardRows
    students.value = studentRows
  })
}
onMounted(refresh)
function expire() {
  post<{ expired: number }>('/admin/cards/expire', { title: '執行到期結清', description: '依目前時間處理到期課卡，並將應處理的價值轉入逾期暫存。', button: '執行結清' }, async result => {
    await refresh(); notice.value = '已結清 ' + result.expired + ' 張課卡。'
  })
}
function extend(id: string) {
  post('/admin/cards/' + id + '/extend', {
    title: '課卡展延', fields: [dateTimeField('expires_at', '新到期時間（台北）'), { key: 'restore', type: 'check', label: '恢復已過期課卡的剩餘點數與點值' }, reason],
  }, async () => { await refresh(); notice.value = '已展延課卡。' })
}
function adjust(id: string) {
  post<LedgerEntry>('/admin/cards/' + id + '/adjustments', {
    title: '人工補扣點', fields: [{ ...decimal('points', '點數變動（點）'), hint: '補點填正數，扣點填負數。' }, reason],
  }, async result => { recent.value = result; await refresh(); notice.value = '已登記人工調整。' })
}
function reverse(id = '') {
  confirm({ title: '沖正人工調整', description: '僅可沖正有效課卡最後一筆人工調整。可填入調整完成後顯示的流水 UUID。', fields: [textField('ledger_id', '人工調整流水 UUID'), reason], initial: { ledger_id: id }, destructive: true, button: '確認沖正' }, async body => {
    await write('/admin/ledger/' + encodeURIComponent(String(body.ledger_id)) + '/reverse', { reason: body.reason })
    recent.value = undefined; await refresh(); notice.value = '已建立沖正流水。'
  })
}
</script>
<template>
  <div class="tabs"><button :class="{ active: tab === 'plans' }" @click="tab = 'plans'">課卡方案</button><button :class="{ active: tab === 'cards' }" @click="tab = 'cards'; refresh()">學生課卡</button><button :class="{ active: tab === 'coupons' }" @click="tab = 'coupons'">折價券</button></div>
  <ResourceEditor v-if="tab === 'plans'" title="課卡方案" path="/admin/card-plans" :fields="planFields" :columns="{ name: '方案', price_minor: '售價', grant_points: '點數', activation_mode: '啟用方式', valid_days: '效期天數', valid_months: '效期月數', active: '啟用' }" removable />
  <Coupons v-else-if="tab === 'coupons'" />
  <section v-else class="panel stack">
    <div class="section-head"><h2>全站學生課卡</h2><div class="actions"><button class="secondary small" :disabled="busy" @click="refresh">重新整理</button><button class="secondary small" @click="reverse()">沖正調整</button><button class="primary small" @click="expire">到期結清</button></div></div>
    <label>搜尋學生或課卡<input v-model="search" type="search" placeholder="姓名、電子郵件、方案或課卡 UUID" /></label>
    <Feedback :busy="busy" :error="error" :notice="notice" />
    <div v-if="recent" class="message success"><div>人工調整流水 <code class="wrap">{{ recent.id }}</code></div><button class="secondary small" @click="reverse(recent.id)">沖正此筆</button></div>
    <DataTable :rows="visible" :columns="{ student: '學生', plan: '課卡', status: '狀態', balance_points: '可用', reserved_points: '待核銷', available_value_minor: '可用價值', reserved_value_minor: '待核銷價值', valid_from: '生效', expires_at: '到期' }">
      <template #actions="{ row }"><button class="secondary small" @click="extend((row as Card).id)">展延</button><button class="secondary small" @click="adjust((row as Card).id)">補扣點</button></template>
    </DataTable>
  </section>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
