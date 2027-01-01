<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { formatUnits } from '@booking/shared'
import { get, write } from '../../api/client'
import type { PlanSaleStatus, Card, CardFreeze, CardTransfer, LedgerEntry, Row } from '../../api/types'
import Command from '../../components/Command.vue'
import DataTable from '../../components/DataTable.vue'
import Empty from '../../components/Empty.vue'
import FreezeHistory from '../../components/FreezeHistory.vue'
import Feedback from '../../components/Feedback.vue'
import Modal from '../../components/Modal.vue'
import ResourceEditor from '../../components/ResourceEditor.vue'
import Coupons from './Coupons.vue'
import { useCommand } from '../../lib/commands'
import { taipeiDay } from '../../lib/calendar'
import { downloadCsv } from '../../lib/export'
import { dateTime, money, points, shortId, saleStatusLabel, statusLabel, today } from '../../lib/format'
import { dateTimeField, decimal, integer, option, reason, select, textField, type Field, type FormState } from '../../lib/forms'
import { allowed, useAction, user } from '../../lib/state'

const tab = ref('plans')
const cards = ref<Card[]>([])
const students = ref<Row[]>([])
const transfers = ref<CardTransfer[]>([])
const search = ref('')
const recent = ref<LedgerEntry>()
const freezeCardId = ref('')
const ledgerCard = ref<Card>()
const ledgerEntries = ref<LedgerEntry[]>([])
const ledgerAction = useAction()
const copiedLedgerId = ref('')
const { busy, error, notice, run } = useAction()
const { command, confirm, post } = useCommand()
const canMove = (card: Card) => card.status === 'ACTIVE' && BigInt(card.balance_points) > 0n
const canRefund = (card: Card) => ['ACTIVE', 'PENDING_ACTIVATION'].includes(card.status) && BigInt(card.balance_points) > 0n && Boolean(card.order_item_id || card.root_payment_id)
const canFreeze = (card: Card) => card.status === 'ACTIVE' && BigInt(card.reserved_points) === 0n && BigInt(card.balance_points) > 0n && Date.parse(card.expires_at ?? '') > Date.now()
const isDedicated = (card: Card) => {
  const cat = card.plan_snapshot?.category ?? ''
  return (cat.startsWith('__COHORT__:') || cat.startsWith('__SPECIAL__:')) &&
    card.status === 'ACTIVE' && BigInt(card.balance_points) > 0n && BigInt(card.reserved_points) === 0n
}
const studentName = (id: string) => String(students.value.find(row => row.id === id)?.name ?? shortId(id))
const cardLabel = (id: string) => {
  const card = cards.value.find(item => item.id === id)
  return (card?.plan_snapshot?.name ?? '課卡') + '（' + shortId(id) + '）'
}
const cardFilter = ref('')
const cardFilters = [['','全部'],['ACTIVE','有效'],['pending','待啟用'],['FROZEN','已凍結'],['expiring','30天內到期'],['EXPIRED','已過期'],['ROLLED_OVER','已結轉']] as const
function matchesCard(item:Card,key:string) {
  if (key === 'pending') return ['PENDING_ACTIVATION','UNACTIVATED'].includes(item.status)
  if (key === 'expiring') return item.status === 'ACTIVE' && Boolean(item.expires_at) && Date.parse(item.expires_at!) >= Date.now() && taipeiDay(Date.parse(item.expires_at!))-taipeiDay() <= 30
  return !key || item.status === key
}
function exportCards(rows:(Card & {student:string;plan:string})[]) {
  const finance = user.value?.roles.some(role => role === 'ADMIN' || role === 'FINANCE_ADMIN')
  const fmt = (value:string) => formatUnits(BigInt(value))
  downloadCsv('學員課卡.csv',['學員','方案','狀態','可用點數','待核銷點數','到期日',...(finance ? ['可用價值（元）','保留價值（元）'] : [])],
    rows.map(item => [item.student,item.plan,statusLabel(item.status),fmt(item.balance_points),fmt(item.reserved_points),item.expires_at ?? '',...(finance ? [fmt(item.available_value_minor),fmt(item.reserved_value_minor)] : [])]))
}
const visible = computed(() => {
  const term = search.value.trim().toLowerCase()
  return cards.value.map(card => {
    const student = students.value.find(row => row.id === card.student_id)
    return { ...card, student: String(student?.name ?? card.student_id), email: String(student?.email ?? ''), plan: card.plan_snapshot?.name ?? '課卡' }
  }).filter(card => matchesCard(card,cardFilter.value) && (!term || [card.id, card.student, card.email, card.plan].some(value => value.toLowerCase().includes(term))))
})
const transferRows = computed(() => transfers.value.map(item => ({
  ...item,
  from_card: studentName(item.from_student_id) + ' · ' + cardLabel(item.from_card_id),
  to_card: studentName(item.to_student_id) + ' · ' + cardLabel(item.to_card_id),
})))
const fixed = (state: FormState) => state.activation_mode === 'FIXED_PERIOD'
const duration = (state: FormState) => !!state.activation_mode && !fixed(state)
const saleFilter = ref<PlanSaleStatus | ''>('')
const saleFilters = ['', 'ON_SALE', 'SCHEDULED', 'ENDED', 'SOLD_OUT', 'INACTIVE'] as const
function filterPlans(rows: Row[]) {
  return rows.filter(row => !saleFilter.value || row.sale_status === saleFilter.value).map(row => ({
    ...row,
    sales_summary: row.max_sales == null ? '不限量（已售 ' + (row.sold_count ?? 0) + '）' : (row.sold_count ?? 0) + ' / ' + row.max_sales + '（餘 ' + (row.remaining_sales ?? 0) + '）',
  }))
}
function preparePlan(body: Record<string, unknown>) {
  const { sale_starts_at, sale_ends_at } = body
  if (typeof sale_starts_at === 'string' && typeof sale_ends_at === 'string' && Date.parse(sale_ends_at) <= Date.parse(sale_starts_at)) {
    throw new Error('預約下架時間必須晚於預約上市時間')
  }
  return body
}
const planFields: Field[] = [
  { ...integer('max_sales', '限量總張數（留空不限量）', 1, 1000000), optional: true, emptyValue: null },
  { ...integer('per_student_max_sales', '每人限購張數（留空不限）', 1, 10000), optional: true, emptyValue: null },
  { ...dateTimeField('sale_starts_at', '預約上市時間（台北）'), optional: true, emptyValue: null, hint: '留空表示立即上架；設定未來時間將在時間到達後自動公開販售。' },
  { ...dateTimeField('sale_ends_at', '預約下架時間（台北）'), optional: true, emptyValue: null, hint: '留空表示無下架期限；到達下架時間後自動停止新購（已成立訂單與已發課卡不受影響）。' },
  { key: 'active', label: '啟用方案（取消勾選即手動下架）', type: 'check', initial: true },
  { key: 'first_time_only', label: '限新客首次體驗購買', type: 'check' },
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
    const [cardRows, studentRows] = await Promise.all([get<Card[]>('/admin/cards'), allowed('/admin/students') ? get<Row[]>('/admin/students') : Promise.resolve([] as Row[])])
    cards.value = cardRows
    students.value = studentRows
  })
}
function refreshTransfers() {
  return run(async () => {
    const [transferList, cardRows, studentRows] = await Promise.all([
      get<CardTransfer[]>('/admin/cards/transfers'),
      get<Card[]>('/admin/cards'),
      allowed('/admin/students') ? get<Row[]>('/admin/students') : Promise.resolve([] as Row[]),
    ])
    transfers.value = transferList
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
function rollover(card: Card) {
  const hasReserved = BigInt(card.reserved_points) > 0n
  const targets = cards.value.filter(item => item.student_id === card.student_id && item.id !== card.id && item.status === 'ACTIVE')
  const targetOptions = targets.map(item => option(
    item.id,
    (item.plan_snapshot?.name ?? '課卡') + '（可用 ' + points(item.balance_points) + ' · 到期 ' + dateTime(item.expires_at) + '）',
  ))
  const description = hasReserved
    ? '此課卡目前尚有待核銷預約（' + points(card.reserved_points) + '），尚有待核銷預約無法整卡結轉。請先完成上課或取消預約後再操作。'
    : targets.length
      ? '將此卡剩餘的 ' + points(card.balance_points) + '（價值 ' + money(card.available_value_minor) + '）整卡結轉併入同一學員名下另一張有效新卡；原卡將改為已結轉，不新增營業收入。'
      : '此學員名下目前沒有其他有效課卡可供結轉，請先開立新卡。'
  confirm({
    title: '續購整卡結轉',
    description,
    fields: hasReserved || !targets.length ? [] : [select('to_card_id', '目標有效課卡', targetOptions), reason],
    button: '確認結轉',
  }, async body => {
    if (hasReserved) throw new Error('尚有待核銷預約無法整卡結轉。')
    if (!targets.length) throw new Error('此學員名下沒有其他有效課卡可供結轉。')
    const result = await write<{ transfer_id: string; points: string; amount_minor: string }>('/admin/cards/rollover', {
      from_card_id: card.id,
      to_card_id: body.to_card_id,
      reason: body.reason,
    })
    await refresh()
    notice.value = '已完成續購結轉：' + points(result.points) + '（' + money(result.amount_minor) + '）。'
  })
}
function transfer(card: Card) {
  const recipients = students.value.filter(item => item.id !== card.student_id && item.status === 'ACTIVE')
  const recipientOptions = recipients.map(item => option(
    item.id,
    String(item.name ?? item.id) + (item.email ? '（' + String(item.email) + '）' : ''),
  ))
  const description = recipients.length
    ? '從此卡轉出可用點數並為接收學員建立新受讓卡（目前可用 ' + points(card.balance_points) + '，價值 ' + money(card.available_value_minor) + '）。新卡保留原到期日與原價值，不新增營業收入。'
    : '目前沒有其他有效學員帳號可供轉讓。'
  confirm({
    title: '學員點數轉讓',
    description,
    fields: recipients.length ? [
      select('to_student_id', '接收學員', recipientOptions),
      { ...decimal('points', '轉讓點數（點）'), hint: '支援小數（例如 0.5），預設為全部剩餘可用點數。' },
      reason,
    ] : [],
    initial: { points: card.balance_points },
    button: '確認轉讓',
  }, async body => {
    if (!recipients.length) throw new Error('目前沒有其他有效學員帳號可供轉讓。')
    const pts = BigInt(String(body.points))
    if (pts <= 0n) throw new Error('轉讓點數須大於 0。')
    if (pts > BigInt(card.balance_points)) throw new Error('轉讓點數不可超過目前可用點數。')
    const result = await write<{ transfer_id: string; points: string; amount_minor: string }>('/admin/cards/transfer', {
      from_card_id: card.id,
      to_student_id: body.to_student_id,
      points: body.points,
      reason: body.reason,
    })
    await refresh()
    notice.value = '已完成學員轉讓：' + points(result.points) + '（' + money(result.amount_minor) + '）。'
  })
}
function exportTransfers() {
  downloadCsv(
    'card-transfers-' + today() + '.csv',
    ['時間', '類型', '原持卡學員', '原卡 UUID', '受讓學員', '新卡 UUID', '點數', '移轉價值（元）', '原因'],
    transfers.value.map(item => [
      dateTime(item.created_at),
      statusLabel(item.kind),
      studentName(item.from_student_id),
      item.from_card_id,
      studentName(item.to_student_id),
      item.to_card_id,
      formatUnits(BigInt(item.points)),
      formatUnits(BigInt(item.amount_minor)),
      item.reason,
    ]),
  )
}
function reverse(id = '') {
  confirm({ title: '沖正人工調整', description: '僅可沖正有效課卡最後一筆人工調整。可填入調整完成後顯示的流水 UUID。', fields: [textField('ledger_id', '人工調整流水 UUID'), reason], initial: { ledger_id: id }, destructive: true, button: '確認沖正' }, async body => {
    await write('/admin/ledger/' + encodeURIComponent(String(body.ledger_id)) + '/reverse', { reason: body.reason })
    recent.value = undefined; await refresh(); notice.value = '已建立沖正流水。'
  })
}
function openLedger(card: Card) {
  ledgerCard.value = card
  ledgerEntries.value = []
  copiedLedgerId.value = ''
  return ledgerAction.run(async () => {
    ledgerEntries.value = await get<LedgerEntry[]>('/admin/cards/' + card.id + '/ledger')
  })
}
async function copyLedgerId(id: string) {
  if (!navigator.clipboard) return
  try { await navigator.clipboard.writeText(id); copiedLedgerId.value = id } catch { copiedLedgerId.value = '' }
}
function reverseFromLedger(id: string) {
  ledgerCard.value = undefined
  reverse(id)
}
function freeze(card: Card) {
  post<{ freeze: CardFreeze }>('/admin/cards/' + card.id + '/freeze', {
    title: '凍結課卡', description: '凍結期間保留點數與原預收價值，課卡暫停使用。',
    fields: [integer('freeze_days', '凍結天數', 1, 180), reason], button: '確認凍結',
  }, async result => {
    await refresh()
    notice.value = '課卡已凍結，預計於 ' + dateTime(result.freeze.planned_resume_at) + ' 解凍。'
  })
}
function unfreeze(card: Card) {
  post<{ card: Card; extended_days: number }>('/admin/cards/' + card.id + '/unfreeze', {
    title: '提前解凍', fields: [reason], button: '確認提前解凍',
  }, async result => {
    await refresh()
    notice.value = '已順延 ' + result.extended_days + ' 天，新到期日 ' + dateTime(result.card.expires_at) + '。'
  })
}
function refundCard(card: Card) {
  confirm({
    title: '申請課卡退款',
    description: '目前可用 ' + points(card.balance_points) + '（價值 ' + money(card.available_value_minor) + '）。留白點數將退還全部可用點數；核准後請至「訂單與對帳 → 退款管理」登記打款。',
    fields: [{ ...decimal('points', '退款點數（點，留白全退）', true), hint: '僅退可用點數，不影響已預約保留點數。' }, reason],
    destructive: true,
    button: '核准退款申請',
  }, async body => {
    const payload: Record<string, unknown> = { reason: body.reason }
    if (body.points) {
      if (BigInt(String(body.points)) <= 0n || BigInt(String(body.points)) > BigInt(card.balance_points)) {
        throw new Error('退款點數須大於 0 且不超過可用點數。')
      }
      payload.points = body.points
    }
    const res = await write<{ points: string; amount_minor: string }>('/admin/cards/' + card.id + '/refund', payload)
    await refresh()
    notice.value = '已建立退款申請（' + points(res.points) + '，' + money(res.amount_minor) + '），請至退款管理登記打款。'
  })
}
function convertToGeneral(card: Card) {
  post<{ points: string; amount_minor: string }>('/admin/cards/' + card.id + '/convert-to-general', {
    title: '專屬卡轉為通用點數卡',
    description: '將此專屬課卡剩餘的 ' + points(card.balance_points) + '（價值 ' + money(card.available_value_minor) + '）無損轉為通用點數卡。',
    fields: [{ ...integer('valid_days', '新通用卡有效天數（1–730）', 1, 730), initial: '180' }, reason],
    button: '確認轉換',
  }, async res => {
    await refresh()
    notice.value = '已將專屬卡轉為通用點數卡（' + points(res.points) + '，' + money(res.amount_minor) + '）。'
  })
}
</script>
<template>
  <div class="tabs"><button :class="{ active: tab === 'plans' }" @click="tab = 'plans'">課卡方案</button><button :class="{ active: tab === 'cards' }" @click="tab = 'cards'; refresh()">學生課卡</button><button :class="{ active: tab === 'coupons' }" @click="tab = 'coupons'">折價券</button><button :class="{ active: tab === 'transfers' }" @click="tab = 'transfers'; refreshTransfers()">移轉紀錄</button></div>
  <ResourceEditor v-if="tab === 'plans'" title="課卡方案" path="/admin/card-plans" :fields="planFields" :prepare="preparePlan" :filter-rows="filterPlans" :columns="{ name: '方案', price_minor: '售價', grant_points: '點數', activation_mode: '啟用方式', valid_days: '效期天數', valid_months: '效期月數', first_time_only: '新客限定', sales_summary: '限量／已售', sale_status: '販售狀態', sale_starts_at: '預約上市', sale_ends_at: '預約下架' }" removable>
    <template #filters="{ rows }">
      <div class="actions" aria-label="販售狀態快篩">
        <button v-for="status in saleFilters" :key="status" type="button" class="chip" :class="{ selected: saleFilter === status }" :aria-pressed="saleFilter === status" @click="saleFilter = status">
          {{ status ? saleStatusLabel(status) : '全部' }}（{{ status ? rows.filter(row => row.sale_status === status).length : rows.length }}）
        </button>
      </div>
    </template>
  </ResourceEditor>
  <Coupons v-else-if="tab === 'coupons'" />
  <section v-else-if="tab === 'transfers'" class="panel stack">
    <div class="section-head"><h2>課卡移轉紀錄</h2><div class="actions"><button class="secondary small" :disabled="busy" @click="refreshTransfers">重新整理</button><button class="primary small" :disabled="!transfers.length" @click="exportTransfers">匯出 CSV</button></div></div>
    <Feedback :busy="busy" :error="error" :notice="notice" />
    <DataTable searchable :rows="transferRows" :columns="{ created_at: '時間', kind: '類型', from_card: '原卡', to_card: '新卡', points: '點數', amount_minor: '移轉價值', reason: '原因' }" empty="目前沒有移轉紀錄" />
  </section>
  <section v-else class="panel stack">
    <div class="section-head"><h2>全站學生課卡</h2><div class="actions"><button class="secondary small" :disabled="busy" @click="refresh">重新整理</button><button class="secondary small" @click="reverse()">沖正調整</button><button class="primary small" @click="expire">到期結清</button></div></div>
    <div class="actions" aria-label="課卡狀態快篩"><button v-for="[key,label] in cardFilters" :key="key" class="chip" :class="{selected:cardFilter===key}" :aria-pressed="cardFilter===key" @click="cardFilter=key">{{ label }}（{{ cards.filter(item=>matchesCard(item,key)).length }}）</button></div>
    <label>搜尋學生或課卡<input v-model="search" type="search" placeholder="姓名、電子郵件、方案或課卡 UUID" /></label>
    <Feedback :busy="busy" :error="error" :notice="notice" />
    <div v-if="recent" class="message success"><div>人工調整流水 <code class="wrap">{{ recent.id }}</code></div><button class="secondary small" @click="reverse(recent.id)">沖正此筆</button></div>
    <div><button class="secondary small" :disabled="!visible.length" @click="exportCards(visible)">匯出目前課卡 CSV</button></div>
    <DataTable :rows="visible" :columns="{ student: '學生', plan: '課卡', status: '狀態', balance_points: '可用', reserved_points: '待核銷', available_value_minor: '可用價值', reserved_value_minor: '待核銷價值', valid_from: '生效', expires_at: '到期' }">
      <template #actions="{ row }">
        <button v-if="canFreeze(row as Card) && allowed('/admin/cards/' + (row as Card).id + '/freeze', 'POST')" class="secondary small" @click="freeze(row as Card)">凍結課卡</button>
        <button v-if="(row as Card).status === 'FROZEN' && allowed('/admin/cards/' + (row as Card).id + '/unfreeze', 'POST')" class="primary small" @click="unfreeze(row as Card)">提前解凍</button>
        <button v-if="allowed('/admin/cards/' + (row as Card).id + '/freezes')" class="secondary small" @click="freezeCardId = (row as Card).id">凍結歷程</button>
        <button class="secondary small" @click="openLedger(row as Card)">流水</button>
        <button v-if="!['PENDING_ACTIVATION', 'UNACTIVATED', 'FROZEN'].includes((row as Card).status)" class="secondary small" @click="extend((row as Card).id)">展延</button>
        <button v-if="(row as Card).status === 'ACTIVE'" class="secondary small" @click="adjust((row as Card).id)">補扣點</button>
        <button v-if="canMove(row as Card)" class="secondary small" @click="rollover(row as Card)">結轉</button>
        <button v-if="canMove(row as Card)" class="secondary small" @click="transfer(row as Card)">轉讓</button>
        <button v-if="isDedicated(row as Card)" class="primary small" @click="convertToGeneral(row as Card)">轉通用卡</button>
        <button v-if="canRefund(row as Card)" class="danger small" @click="refundCard(row as Card)">退款</button>
      </template>
    </DataTable>
  </section>
  <FreezeHistory v-if="freezeCardId" :card-id="freezeCardId" @close="freezeCardId = ''" />
  <Modal v-if="ledgerCard" :title="'課卡不可變流水 — ' + (ledgerCard.plan_snapshot?.name ?? shortId(ledgerCard.id))" @close="ledgerCard = undefined">
    <p class="quiet">課卡 UUID：<code class="wrap">{{ ledgerCard.id }}</code></p>
    <Feedback :busy="ledgerAction.busy.value" :error="ledgerAction.error.value" />
    <Empty v-if="!ledgerEntries.length && !ledgerAction.busy.value" text="此課卡尚無流水紀錄" />
    <div v-else class="table-scroll">
      <table>
        <thead><tr><th>序號與事件</th><th class="num">可用點</th><th class="num">可用價值</th><th>流水 UUID</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="entry in ledgerEntries" :key="entry.id">
            <td>#{{ entry.sequence_no }} · {{ statusLabel(entry.event_type) }}<br /><small class="quiet">{{ dateTime(entry.created_at) }}</small></td>
            <td class="num">{{ points(entry.available_points_delta) }}</td>
            <td class="num">{{ money(entry.available_value_delta_minor) }}</td>
            <td><code class="wrap">{{ shortId(entry.id) }}</code></td>
            <td>
              <div class="actions nowrap">
                <button type="button" class="secondary small" @click="copyLedgerId(entry.id)">{{ copiedLedgerId === entry.id ? '已複製' : '複製 UUID' }}</button>
                <button v-if="['MANUAL_CREDIT', 'MANUAL_DEBIT', 'MANUAL_ADJUST', 'ADJUSTMENT'].includes(entry.event_type) && ledgerCard.status === 'ACTIVE'" type="button" class="danger small" @click="reverseFromLedger(entry.id)">帶入沖正</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="actions end"><button type="button" class="secondary" @click="ledgerCard = undefined">關閉</button></div>
  </Modal>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
