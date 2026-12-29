<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { get, previewCsv, write } from '../../api/client'
import type { Row, Match, Order, RefundRequest } from '../../api/types'
import Badge from '../../components/Badge.vue'
import Command from '../../components/Command.vue'
import CsvInput from '../../components/CsvInput.vue'
import DataTable from '../../components/DataTable.vue'
import Empty from '../../components/Empty.vue'
import Feedback from '../../components/Feedback.vue'
import { useCommand } from '../../lib/commands'
import { bankPresets, blankCsv, prepareCsv } from '../../lib/csv'
import { dateTime, money, points, shortId, statusLabel } from '../../lib/format'
import { option, reason, select, textField } from '../../lib/forms'
import { allowed, useAction } from '../../lib/state'

const tab = ref('orders')
const orders = ref<Order[]>([])
const matches = ref<Match[]>([])
const students = ref<Row[]>([])
const refunds = ref<RefundRequest[]>([])
const selection = ref<string[]>([])
const draft = ref(blankCsv())
const presetId = ref('')
const preset = computed(() => bankPresets.find(item => item.id === presetId.value))
const demo = import.meta.env.VITE_DEMO_MODE === 'true'
function applyPreset() {
  if (preset.value) draft.value = { ...draft.value, mapping: { ...preset.value.mapping }, convertYuan: preset.value.convertYuan }
}
async function fillSample() {
  draft.value = { ...blankCsv(), csv: await previewCsv('bank') }
  presetId.value = 'standard'
  applyPreset()
}
const fields = [
  { key: 'tx_date', name: '入帳日期' }, { key: 'amount_minor', name: '存入金額' },
  { key: 'last5', name: '末五碼', optional: true }, { key: 'reference', name: '銀行交易流水號' },
]
const columns = [
  { key: 'GREEN_EXACT', title: '綠色 · 精確吻合', description: '同帳戶、同額同末五、日期符合且雙向唯一。', tone: 'match-green' },
  { key: 'YELLOW_AMBIGUOUS', title: '黃色 · 需人工核對', description: '請比對銀行來源明細後，再選擇候選訂單。', tone: 'match-yellow' },
  { key: 'RED_UNMATCHED', title: '紅色 · 未配對', description: '目前無同額候選，待釐清。', tone: 'match-red' },
]
const { command, confirm, post } = useCommand()
const { busy, error, notice, run } = useAction()
const load = useAction()
const ordersById = computed(() => new Map(orders.value.map(order => [order.id, order])))
const green = computed(() => matches.value.filter(match => match.classification === 'GREEN_EXACT'))
const rowsByClass = computed(() => Object.fromEntries(columns.map(column => [column.key, matches.value.filter(match => match.classification === column.key)])))
async function refresh() {
  await load.run(async () => {
    const jobs = [
      ...(allowed('/admin/students') ? [get<Row[]>('/admin/students').then(value => { students.value = value })] : []),
      get<Order[]>('/admin/orders').then(value => { orders.value = value }),
      get<Match[]>('/admin/bank/matches').then(value => {
        matches.value = value
        selection.value = selection.value.filter(id => green.value.some(match => match.id === id))
      }),
      get<RefundRequest[]>('/admin/refunds').then(value => { refunds.value = value }).catch(() => {}),
    ]
    const failed = (await Promise.allSettled(jobs)).find(result => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  })
}
onMounted(refresh)
function importBank() {
  return run(async () => {
    const result = await write<{ inserted: number; duplicates: number }>('/admin/bank/import', prepareCsv(draft.value, fields, true, preset.value))
    notice.value = '匯入 ' + result.inserted + ' 筆，略過重複 ' + result.duplicates + ' 筆。'
    tab.value = 'matches'
    await refresh()
  })
}
function cash(order: Order) {
  post('/admin/orders/' + order.id + '/confirm-payment', {
    title: '現金收據核帳開卡', description: '訂單 #' + shortId(order.id) + ' · ' + money(order.total_minor) + '。請核對現金收入與收據。',
    fields: [textField('reference', '唯一現金收據號'), reason], button: '核帳並開卡',
  }, async () => { await refresh(); notice.value = '現金訂單已核帳並開卡。' })
}
function cancelOrder(order: Order) {
  post('/admin/orders/' + order.id + '/cancel', {
    title: '作廢／取消未完成訂單',
    description: '將取消訂單 #' + shortId(order.id) + '（' + (order.plan_name ?? '') + '），並自動釋放折價券與保留名額。',
    fields: [reason],
    destructive: true,
    button: '確認取消訂單',
  }, async () => { await refresh(); notice.value = '已取消訂單並釋放相關資源。' })
}
function unallocated(match: Match) {
  const directory = new Map(orders.value.map(item => [item.student_id, item.student_name ?? item.student_id]))
  for (const student of students.value) directory.set(student.id, String(student.name ?? student.id))
  confirm({
    title: '改列待退款', button: '確認改列',
    description: match.reference + ' · ' + money(match.amount_minor) + '。請先核對實際匯款人與應退學員。',
    fields: [
      select('student_id', '對應學員', [...directory].map(([id, name]) => option(id, name)), true),
      { ...textField('student_uuid', '學員 UUID', true), visible: values => !values.student_id },
      select('order_id', '關聯訂單', orders.value.map(item => option(item.id, '#' + shortId(item.id) + ' · ' + (directory.get(item.student_id) ?? item.student_id) + ' · ' + money(item.total_minor))), true),
      reason,
    ],
  }, async body => {
    const student_id = String(body.student_id ?? body.student_uuid ?? '')
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(student_id)) throw new Error('請選擇學員或填寫有效學員 UUID。')
    const order = orders.value.find(item => item.id === body.order_id)
    if (order && order.student_id !== student_id.toLowerCase()) throw new Error('關聯訂單與對應學員不一致。')
    await write('/admin/bank/' + match.id + '/unallocated-refund', { student_id, ...(order ? { order_id: order.id } : {}), reason: body.reason })
    await refresh()
    tab.value = 'refunds'
    notice.value = '已將銀行入帳改列待退款。'
  })
}
function payRefund(req: RefundRequest) {
  post('/admin/refunds/' + req.id + '/pay', {
    title: '登記實體退款已完成',
    description: '退款對象：' + (req.student_name ?? req.student_id) + ' · 退款金額 ' + money(req.amount_minor) + '（' + points(req.points) + '）。',
    fields: [
      select('method', '退款方式', [option('BANK', '銀行轉帳（BANK）'), ...(req.kind === 'UNALLOCATED_BANK' ? [] : [option('CASH', '現金（CASH）')])]),
      textField('reference', '匯款流水號／現金收據號'),
      reason,
    ],
    button: '確認登記已退款',
  }, async () => { await refresh(); notice.value = '已登記退款完成。' })
}
function settle() {
  const ids = [...selection.value]
  if (!ids.length || ids.length > 200) return
  confirm({ title: '批量核銷並開卡', description: '將重新核對 ' + ids.length + ' 筆精確吻合的銀行明細，整批完成後開卡。', button: '確認批量核銷' }, async () => {
    await write('/admin/bank/settle-green', { entry_ids: ids })
    selection.value = []
    await refresh()
    notice.value = '已完成所選銀行明細的核銷與發卡。'
  })
}
function manual(match: Match) {
  const candidates = match.candidate_ids.map(id => {
    const order = ordersById.value.get(id)
    return {
      value: id, label: '#' + id + (order ? ' · ' + money(order.total_minor) + ' · 末五碼 ' + (order.last5 ?? '—') + ' · ' + dateTime(order.transfer_at) : ' · 訂單詳細資料未載入'),
    }
  })
  post('/admin/bank/' + match.id + '/match', {
    title: '人工核銷並發卡', description: '銀行流水 ' + match.reference + ' · ' + money(match.amount_minor) + '。請人工核實入帳來源。',
    fields: [select('order_id', '候選訂單', candidates), reason], button: '確認核銷',
  }, async () => { await refresh(); notice.value = '已完成銀行明細的人工核銷與發卡。' })
}
</script>
<template>
  <div class="tabs"><button :class="{ active: tab === 'orders' }" @click="tab = 'orders'">訂單紀錄</button><button :class="{ active: tab === 'import' }" @click="tab = 'import'">匯入網銀 CSV</button><button :class="{ active: tab === 'matches' }" @click="tab = 'matches'">對帳看板</button><button :class="{ active: tab === 'refunds' }" @click="tab = 'refunds'; refresh()">退款管理（{{ refunds.filter(r => r.status === 'APPROVED').length }}）</button></div>
  <Feedback :busy="load.busy.value" :error="load.error.value" />
  <Feedback :busy="busy" :error="error" :notice="notice" />
  <section v-if="tab === 'orders'" class="panel stack">
    <div class="section-head"><h2>全站訂單</h2><button class="secondary small" :disabled="load.busy.value" @click="refresh">重新整理</button></div>
    <DataTable :rows="orders" :columns="{ plan_name: '方案名稱', student_id: '學生', status: '狀態', subtotal_minor: '原價', discount_minor: '折抵', coupon_code: '優惠碼', total_minor: '實付', last5: '末五碼', transfer_at: '轉帳時間', created_at: '建立時間' }">
      <template #actions="{ row }">
        <button v-if="(row as Order).status === 'PENDING_PAYMENT'" class="primary small" @click="cash(row as Order)">收據核帳開卡</button>
        <button v-if="['PENDING_PAYMENT', 'PENDING_REVIEW'].includes((row as Order).status)" class="danger small" @click="cancelOrder(row as Order)">取消訂單</button>
        <span v-else-if="(row as Order).bank_account_id" class="quiet">銀行轉帳</span><span v-else class="quiet">現金</span>
      </template>
    </DataTable>
  </section>
  <section v-else-if="tab === 'refunds'" class="panel stack">
    <div class="section-head"><h2>實體退款管理</h2><button class="secondary small" :disabled="load.busy.value" @click="refresh">重新整理</button></div>
    <Empty v-if="!refunds.length && !load.busy.value" text="目前沒有退款申請紀錄" />
    <div v-else class="table-scroll">
      <table>
        <thead><tr><th>申請時間</th><th>種類</th><th>學員</th><th class="num">退還點數</th><th class="num">退款金額</th><th>狀態</th><th>打款方式／參考號</th><th>原因</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="r in refunds" :key="r.id">
            <td>{{ dateTime(r.created_at) }}</td><td>{{ r.kind === 'UNALLOCATED_BANK' ? '未歸屬入帳退款' : '課卡退款' }}<br v-if="r.bank_reference" /><small>{{ r.bank_reference }}</small></td>
            <td><strong>{{ r.student_name ?? shortId(r.student_id) }}</strong><br /><small class="quiet">{{ r.email ?? '' }}</small></td>
            <td class="num">{{ points(r.points) }}</td>
            <td class="num">{{ money(r.amount_minor) }}</td>
            <td><Badge :value="r.status" /></td>
            <td>{{ r.payment_method ? statusLabel(r.payment_method) : '—' }}<br v-if="r.reference" /><small v-if="r.reference" class="quiet">{{ r.reference }}</small></td>
            <td>{{ r.reason }}</td>
            <td><button v-if="r.status === 'APPROVED'" type="button" class="primary small" @click="payRefund(r)">登記已退款</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
  <section v-else-if="tab === 'import'" class="panel stack">
    <div class="section-head"><h2>匯入網銀收入明細</h2><button v-if="demo" type="button" class="secondary small" :disabled="busy" @click="fillSample">填入示範 CSV</button></div>
    <p class="quiet">日期使用 YYYY-MM-DD，預設金額為整數分。末五碼可空，請保留前導零。交易流水號須為銀行的穩定識別碼。單份最多 5,000 筆及 4 MiB。</p>
    <label>套用銀行預設範本
      <select v-model="presetId" :disabled="busy" @change="applyPreset">
        <option value="" disabled>選擇範本</option>
        <option v-for="bank in bankPresets" :key="bank.id" :value="bank.id">{{ bank.name }}</option>
      </select>
    </label>
    <p class="quiet">範本會填入欄位對應，可依實際網銀表頭微調。金額若以新台幣元匯出（如 8,000 或 8000），勾選自動轉分後會去除逗號，再用 <code>units()</code> 以純整數運算轉為 800000 分。CSV 中含逗號的金額須加雙引號，例如 <code>"8,000"</code>。</p>
    <form class="stack" @submit.prevent="importBank"><CsvInput v-model="draft" :fields="fields" :disabled="busy" bank /><div><button class="primary" :disabled="busy" type="submit">驗證身分並匯入</button></div></form>
  </section>
  <template v-else>
    <div class="section-head"><h2>尚未核銷的銀行明細</h2><button class="secondary small" :disabled="load.busy.value" @click="refresh">重新整理</button></div>
    <div class="match-board">
      <section v-for="column in columns" :key="column.key" class="panel stack" :class="column.tone">
        <div class="section-head"><h2>{{ column.title }}</h2><span class="badge">{{ rowsByClass[column.key].length }} 筆</span></div>
        <p class="quiet">{{ column.description }}</p>
        <div v-if="column.key === 'GREEN_EXACT' && green.length" class="actions">
          <button class="secondary small" @click="selection = green.slice(0, 200).map(item => item.id)">勾選前 200 筆</button>
          <button class="primary small" :disabled="!selection.length || selection.length > 200" @click="settle">批量核銷（{{ selection.length }}）</button>
        </div>
        <Empty v-if="!rowsByClass[column.key].length" text="目前沒有此類明細" />
        <article v-for="item in rowsByClass[column.key]" :key="item.id" class="match-item stack">
          <div class="section-head"><strong class="wrap">{{ item.reference }}</strong><strong>{{ money(item.amount_minor) }}</strong></div>
          <small>{{ item.tx_date }} · 末五碼 {{ item.last5 ?? '—' }} · 候選 {{ item.candidate_ids.length }} 筆</small>
          <details v-if="item.candidate_ids.length"><summary>候選訂單</summary><ul><li v-for="id in item.candidate_ids" :key="id" class="wrap">{{ id }} <Badge v-if="ordersById.get(id)" :value="ordersById.get(id)!.status" /></li></ul></details>
          <label v-if="column.key === 'GREEN_EXACT'" class="check-label"><input v-model="selection" type="checkbox" :value="item.id" :disabled="selection.length >= 200 && !selection.includes(item.id)" /> 批量核銷</label>
          <button v-if="column.key !== 'GREEN_EXACT'" type="button" class="secondary small" @click="unallocated(item)">改列待退款</button>
          <button v-if="column.key === 'YELLOW_AMBIGUOUS'" class="secondary small" :disabled="!item.candidate_ids.length" @click="manual(item)">選擇訂單核銷</button>
        </article>
      </section>
    </div>
  </template>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
