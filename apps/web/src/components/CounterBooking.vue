<script setup lang="ts">
import { computed, ref } from 'vue'
import { get, write } from '../api/client'
import type { Attendance, Preview, Row, Session, Waitlist } from '../api/types'
import Command from './Command.vue'
import DataTable from './DataTable.vue'
import Feedback from './Feedback.vue'
import Modal from './Modal.vue'
import { useCommand } from '../lib/commands'
import { reason, select, type Field } from '../lib/forms'
import { dateTime, points } from '../lib/format'
import { useAction, user } from '../lib/state'

const props = defineProps<{ session: Session; cancelTarget?: Attendance }>()
const emit = defineEmits<{ changed: []; 'clear-cancel': [] }>()
type QueueRow = Waitlist & { student_name: string; phone?: string }
const mode = ref<'book' | 'queue'>()
const students = ref<Row[]>([])
const waitlist = ref<QueueRow[]>([])
const student = ref('')
const note = ref('')
const preview = ref<Preview>()
const action = useAction()
const { command, confirm } = useCommand()
const canWaive = computed(() => user.value?.roles.some(role => role === 'ADMIN' || role === 'FINANCE_ADMIN'))
const choices = computed(() => students.value.map(row => ({ value: row.id, label: [row.name, row.member_no, row.email].filter(Boolean).join(' · ') })))
const queuePath = '/admin/sessions/' + props.session.id + '/waitlist'
async function loadQueue() { waitlist.value = await get<QueueRow[]>(queuePath) }
function open(next: 'book' | 'queue') {
  mode.value = next
  student.value = ''
  note.value = ''
  preview.value = undefined
  return action.run(async () => {
    const [people] = await Promise.all([get<Row[]>('/admin/students'), next === 'queue' ? loadQueue() : Promise.resolve()])
    students.value = people.filter(row => ['ACTIVE','PENDING_CLAIM'].includes(String(row.status)))
  })
}
function book() {
  return action.run(async () => {
    const body = { session_id: props.session.id, student_id: student.value }
    if (!preview.value) { preview.value = await write<Preview>('/admin/bookings/preview', body); return }
    await write('/admin/bookings', { ...body, reason: note.value.trim() })
    emit('changed')
    mode.value = undefined
  })
}
function queueAdd() {
  confirm({ title: '代加入候補', fields: [select('student_id', '學員', choices.value), reason], button: '代加入候補' }, async body => {
    await write(queuePath, body)
    await action.run(loadQueue)
    emit('changed')
  })
}
function queueRemove(row: QueueRow) {
  confirm({ title: '移出候補', description: '將移出 ' + row.student_name + ' 的候補順位。', fields: [reason], button: '移出候補', destructive: true }, async body => {
    await write('/admin/waitlist/' + row.id, body, 'DELETE')
    await action.run(loadQueue)
    emit('changed')
  })
}
const cancelFields = computed<Field[]>(() => [
  ...(canWaive.value ? [{ key: 'waive_late_fee', label: '特例免扣遲取消點數（須再次驗證）', type: 'check' as const }] : []),
  reason,
])
async function cancelBooking(body: Record<string, unknown>) {
  const target = props.cancelTarget
  if (!target) return
  await write('/admin/bookings/' + target.booking_id + '/cancel', { reason: body.reason, ...(canWaive.value && body.waive_late_fee === true ? { waive_late_fee: true } : {}) })
  emit('clear-cancel')
  emit('changed')
}
</script>

<template>
  <div class="actions">
    <button v-if="session.status === 'PUBLISHED' && Date.parse(session.starts_at) > Date.now()" class="primary small" @click="open('book')">＋代客預約</button>
    <button class="secondary small" @click="open('queue')">候補名單</button>
  </div>
  <Modal v-if="mode" :title="mode === 'book' ? '代客預約' : '候補名單'" :locked="action.busy.value" @close="mode = undefined">
    <Feedback :busy="action.busy.value" :error="action.error.value" />
    <form v-if="mode === 'book'" class="stack" @submit.prevent="book">
      <label>學員<select v-model="student" required :disabled="action.busy.value" @change="preview = undefined"><option value="">請選擇學員</option><option v-for="item in choices" :key="item.value" :value="item.value">{{ item.label }}</option></select></label>
      <template v-if="preview">
        <p>預計扣除 <strong>{{ points(preview.points_charged) }}</strong> · 免費取消至 {{ dateTime(preview.free_cancel_until) }}</p>
        <DataTable :rows="preview.allocations.map(entry => ({ ...entry, card_label: '課卡 #' + entry.card_id.slice(0, 8) }))" :columns="{ card_label: '課卡', points: '本次扣點', remaining_points: '扣後餘額', expires_at: '到期時間' }" />
        <label>操作原因<textarea v-model.trim="note" maxlength="240" required /></label>
      </template>
      <div><button class="primary" :disabled="action.busy.value || !student">{{ preview ? '確認代客預約' : '預覽扣點' }}</button></div>
    </form>
    <template v-else>
      <div v-if="session.status === 'PUBLISHED' && Date.parse(session.starts_at) > Date.now()"><button class="primary small" :disabled="action.busy.value || !choices.length" @click="queueAdd">代加入候補</button></div>
      <DataTable :rows="waitlist" :columns="{ queue_no: '順位', student_name: '學員', phone: '電話', status: '狀態' }">
        <template #actions="{ row }"><button v-if="(row as QueueRow).status === 'WAITING'" class="danger small" @click="queueRemove(row as QueueRow)">移出</button></template>
      </DataTable>
    </template>
  </Modal>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
  <Command v-if="cancelTarget" :title="'代取消 · ' + cancelTarget.name" :fields="cancelFields" :submit="cancelBooking" button="確認代取消" destructive @close="$emit('clear-cancel')" />
</template>
