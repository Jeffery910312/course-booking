<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { get, write } from '../../api/client'
import type { Room, Row, Session } from '../../api/types'
import Badge from '../../components/Badge.vue'
import CalendarBoard from '../../components/CalendarBoard.vue'
import Command from '../../components/Command.vue'
import DataTable from '../../components/DataTable.vue'
import Feedback from '../../components/Feedback.vue'
import Modal from '../../components/Modal.vue'
import ResourceEditor from '../../components/ResourceEditor.vue'
import { useCommand } from '../../lib/commands'
import { matchesRoom, roomName, roomOptions, type CalendarSlot } from '../../lib/calendar'
import { dateTime, localInput, points } from '../../lib/format'
import { dateTimeField, decimal, integer, option, options, reason, select, textField, type Field, type FormState } from '../../lib/forms'
import { useAction } from '../../lib/state'

const sections = [
  { key: 'sessions', label: '開課場次' }, { key: 'courses', label: '課程' }, { key: 'rooms', label: '教室' },
  { key: 'availability', label: '老師排班' }, { key: 'time-offs', label: '老師請假' }, { key: 'price-rules', label: '個別點數規則' },
]
const tab = ref('sessions')
const teachers = ref<Row[]>([])
const courses = ref<Row[]>([])
const rooms = ref<(Room & Row)[]>([])
const sessions = ref<(Session & Row)[]>([])
const leaves = ref<(Row & { teacher_id: string; starts_at: string; ends_at: string })[]>([])
const teacherFilter = ref('')
const roomFilter = ref('')
const detailId = ref('')
const activeRooms = computed(() => rooms.value.filter(room => room.active !== false && room.status !== 'INACTIVE'))
const roomChoices = computed(() => roomOptions(sessions.value, rooms.value))
const roomColumns = computed(() => activeRooms.value.filter(room => !roomFilter.value || room.id === roomFilter.value))
const schedule = computed(() => sessions.value.map(item => ({ ...item, room_name: roomName(item, rooms.value) })))
const visible = computed(() => schedule.value.filter(item =>
  (!teacherFilter.value || [item.actual_teacher_id, item.scheduled_teacher_id].includes(teacherFilter.value)) && matchesRoom(item, roomFilter.value)))
const teacherName = (id: string) => String(teachers.value.find(item => item.id === id)?.name ?? '—')
const timeOffs = computed(() => leaves.value.filter(item => item.active !== false && item.status !== 'CANCELLED' && (!teacherFilter.value || item.teacher_id === teacherFilter.value))
  .map(item => ({ ...item, label: teacherName(item.teacher_id) + '請假' })))
const detail = computed(() => schedule.value.find(item => item.id === detailId.value))
const colorFor = (item: Session) => courses.value.find(course => course.id === item.course_id)?.type as string | undefined
const isSubstitute = (item: Session) => item.actual_teacher_id && item.actual_teacher_id !== item.scheduled_teacher_id ? '代課' : undefined
const { busy, error, notice, run } = useAction()
const { command, confirm, post } = useCommand()
function reloadOptions() {
  return run(async () => {
    const jobs = [
      get<Row[]>('/admin/teachers').then(value => { teachers.value = value }),
      get<Row[]>('/admin/courses').then(value => { courses.value = value }),
      get<(Room & Row)[]>('/admin/rooms').then(value => { rooms.value = value }),
    ]
    if (tab.value === 'sessions') {
      jobs.push(get<typeof sessions.value>('/admin/sessions').then(value => { sessions.value = value }))
      jobs.push(get<typeof leaves.value>('/admin/time-offs').then(value => { leaves.value = value }))
    }
    const failed = (await Promise.allSettled(jobs)).find(result => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  })
}
onMounted(reloadOptions)
function cancellationFields(session = false): Field[] {
  const settings = [option('NONE', '不自動停課'), option('HOURS_BEFORE', '開課前 N 小時'), option('FIXED_TIME', '固定時段')]
  const mode = (values: FormState) => values.auto_cancel_mode ||
    (session ? courses.value.find(course => course.id === values.course_id)?.auto_cancel_mode : 'NONE')
  return [
    { ...integer('min_attendees', '開班最低人數', 0, 2147483647), optional: session, initial: session ? '' : '0',
      hint: session ? '留白沿用課程。輸入 0 可關閉本場次自動停課。' : '輸入 0 可關閉自動停課。' },
    { ...select('auto_cancel_mode', '自動停課模式', settings, session), initial: session ? '' : 'NONE',
      hint: session ? '留白時沿用課程的自動停課模式。' : undefined },
    { ...integer('auto_cancel_hours', '開課前幾小時', 1, 2147483647), optional: session, visible: values => mode(values) === 'HOURS_BEFORE' },
    { ...integer('auto_cancel_days_before', '提前天數', 0, 30), optional: session, hint: '0 為當天，1 為前一天。', visible: values => mode(values) === 'FIXED_TIME' },
    { key: 'auto_cancel_minute', label: '固定檢核時間（台北）', type: 'time', optional: session, visible: values => mode(values) === 'FIXED_TIME' },
  ]
}
const configs = computed<Record<string, { fields: Field[]; columns: Record<string, string> }>>(() => {
  const teacher = select('teacher_id', '老師', options(teachers.value))
  const starts = dateTimeField('starts_at', '開始時間（台北）')
  const ends = dateTimeField('ends_at', '結束時間（台北）')
  const capacity = integer('capacity', '容量', 1)
  const cost = decimal('points_cost', '點數（點）')
  return {
    courses: {
      fields: [textField('name', '名稱'), textField('category', '分類'), select('type', '課程類型', [option('GROUP', '團體課'), option('ONE_ON_ONE', '一對一'), option('WORKSHOP', '工作坊')]), integer('duration_minutes', '時長（分鐘）', 1), { ...capacity, hint: '一對一課程容量為 1。' }, cost, ...cancellationFields()],
      columns: { name: '名稱', category: '分類', type: '類型', duration_minutes: '分鐘', capacity: '容量', points_cost: '點數', min_attendees: '開班門檻', active: '啟用' },
    },
    rooms: {
      fields: [textField('name', '教室名稱'), capacity, textField('branch_id', '分校 UUID', true)],
      columns: { name: '教室', capacity: '容量', branch_id: '分校', active: '啟用' },
    },
    availability: {
      fields: [teacher, { ...integer('weekday', '星期', 0, 6), hint: '0 為日，6 為六。' }, { ...integer('start_minute', '開始分鐘', 0, 1440), hint: '由 00:00 起算。例如 09:00 是 540。' }, integer('end_minute', '結束分鐘', 0, 1440)],
      columns: { teacher_id: '老師', weekday: '星期', start_minute: '開始分鐘', end_minute: '結束分鐘', active: '啟用' },
    },
    'time-offs': {
      fields: [teacher, starts, ends, reason],
      columns: { teacher_id: '老師', starts_at: '開始', ends_at: '結束', reason: '原因', active: '啟用' },
    },
    'price-rules': {
      fields: [teacher, select('course_id', '課程', options(courses.value)), cost],
      columns: { teacher_id: '老師', course_id: '課程', points_cost: '點數' },
    },
    sessions: {
      fields: [select('course_id', '課程', options(courses.value)), select('scheduled_teacher_id', '原排課老師', options(teachers.value)), select('room_id', '教室', options(activeRooms.value), true), starts, ends, capacity, decimal('points_cost_override', '覆寫點數（點）', true), { ...integer('cancel_hours', '免費取消（課前小時）'), optional: true, hint: '未填時預設 12 小時。' }, ...cancellationFields(true)],
      columns: { name: '課程', starts_at: '開始', ends_at: '結束', room_name: '教室', scheduled_name: '原排老師', teacher_name: '實際老師', capacity: '容量', booked_count: '已預約', points_cost: '點數', status: '狀態' },
    },
  }
})
function changeTab(key: string) {
  tab.value = key
  if (key === 'sessions' || key === 'price-rules') void reloadOptions()
}
function editSession(item?: Session, slot?: CalendarSlot) {
  let manualCapacity = !!item
  let manualEnd = !!item
  const roomId = slot?.roomId === undefined ? roomFilter.value : slot.roomId
  const room = activeRooms.value.find(room => room.id === roomId)
  const fields = configs.value.sessions.fields.map(field => field.key === 'room_id' && item?.room_id && !activeRooms.value.some(room => room.id === item.room_id)
    ? { ...field, options: [...(field.options ?? []), option(item.room_id, roomName(item, rooms.value))] }
    : field)
  function fill(key: string, values: FormState) {
    if (key === 'capacity') manualCapacity = true
    if (key === 'ends_at') manualEnd = true
    const course = courses.value.find(course => course.id === values.course_id)
    const selectedRoom = rooms.value.find(room => room.id === values.room_id)
    if (!manualCapacity && (key === 'course_id' || key === 'room_id')) {
      const capacity = course ? Number(course.capacity) : selectedRoom?.capacity
      values.capacity = capacity ? String(Math.min(capacity, selectedRoom?.capacity ?? capacity)) : ''
    }
    if (!manualEnd && (key === 'course_id' || key === 'starts_at') && values.starts_at) {
      const start = Date.parse(String(values.starts_at) + '+08:00')
      if (Number.isFinite(start)) values.ends_at = localInput(new Date(start + Number(course?.duration_minutes ?? 60) * 60000).toISOString())
    }
  }
  confirm({
    title: item ? '編輯場次' : '新增場次', button: '儲存場次', fields,
    initial: item ? { ...item } : { starts_at: slot?.startsAt, ends_at: slot?.endsAt, room_id: room?.id, capacity: room?.capacity, scheduled_teacher_id: teacherFilter.value },
    editField: fill,
  }, async body => {
    const selectedRoom = rooms.value.find(room => room.id === body.room_id)
    if (selectedRoom && Number(body.capacity) > selectedRoom.capacity) throw new Error('容量不得超過' + selectedRoom.name + '的 ' + selectedRoom.capacity + ' 席上限。')
    await write('/admin/sessions' + (item ? '/' + item.id : ''), body, item ? 'PATCH' : 'POST')
    await reloadOptions()
    notice.value = '已儲存場次。'
  })
}
function substitute(row: Row, refresh: () => Promise<void>) {
  post('/admin/sessions/' + row.id + '/substitute', {
    title: '指派代課', fields: [select('actual_teacher_id', '實際授課老師', options(teachers.value)), reason],
  }, async () => { await refresh(); notice.value = '已更新實際授課老師。' })
}
function cancel(row: Row, refresh: () => Promise<void>) {
  post('/admin/sessions/' + row.id + '/cancel', {
    title: '停課並全額退點', description: '已確認的預約將全額退點。已有點名紀錄的場次無法停課。',
    fields: [reason], destructive: true, button: '確認停課',
  }, async () => { await refresh(); notice.value = '已停課並完成退點。' })
}
function autoCancel() {
  post<{ cancelled: number; session_ids: string[] }>('/admin/sessions/auto-cancel', {
    title: '執行人數不足檢查', button: '執行檢查',
    description: '已到檢核時間且人數不足的場次將停課，已確認的預約會全額退回原課卡，候補也會取消。',
  }, async result => {
    await reloadOptions()
    notice.value = '已自動停課 ' + result.cancelled + ' 場。'
  })
}
</script>

<template>
  <div class="tabs"><button v-for="item in sections" :key="item.key" type="button" :class="{ active: tab === item.key }" @click="changeTab(item.key)">{{ item.label }}</button></div>
  <Feedback :busy="busy" :error="error" :notice="notice" />
  <CalendarBoard v-if="tab === 'sessions'" :items="visible" :rooms="roomColumns" :leaves="timeOffs" :label-for="isSubstitute" :color-for="colorFor" creatable
    @select="detailId = $event.id" @slot-click="editSession(undefined, $event)">
    <template #filters>
      <label class="calendar-filter"><span>篩選老師</span><select v-model="teacherFilter"><option value="">所有老師</option><option v-for="teacher in teachers" :key="teacher.id" :value="teacher.id">{{ teacher.name }}</option></select></label>
      <label class="calendar-filter"><span>篩選教室</span><select v-model="roomFilter"><option value="">所有教室</option><option v-for="room in roomChoices" :key="room.id" :value="room.id">{{ room.name }}</option></select></label>
      <button type="button" class="secondary small" :disabled="busy" @click="reloadOptions">重新整理</button>
      <button type="button" class="secondary small" :disabled="busy" @click="autoCancel">執行人數不足檢查</button>
    </template>
    <template #list>
      <DataTable :rows="visible.map(item => ({ ...item, scheduled_name: teacherName(item.scheduled_teacher_id), teacher_name: teacherName(item.actual_teacher_id) }))" :columns="configs.sessions.columns">
        <template #actions="{ row }"><button type="button" class="secondary small" @click="detailId = (row as Row).id">場次詳情</button></template>
      </DataTable>
    </template>
  </CalendarBoard>
  <ResourceEditor v-else :key="tab" :title="sections.find(item => item.key === tab)?.label ?? ''" :path="'/admin/' + tab" :fields="configs[tab].fields" :columns="configs[tab].columns" removable :removal-text="tab === 'price-rules' ? '刪除' : '停用'" />
  <Modal v-if="detail" title="場次詳情" @close="detailId = ''">
    <div class="section-head"><h3>{{ detail.name }}</h3><Badge :value="detail.status" /></div>
    <dl class="details">
      <dt>時間</dt><dd>{{ dateTime(detail.starts_at) }} – {{ dateTime(detail.ends_at) }}</dd>
      <dt>教室</dt><dd>{{ detail.room_name }}</dd>
      <dt>原排課老師</dt><dd>{{ teacherName(detail.scheduled_teacher_id) }}</dd>
      <dt>實際授課老師</dt><dd>{{ teacherName(detail.actual_teacher_id) }}</dd>
      <dt>點數</dt><dd>{{ points(detail.points_cost) }}</dd>
      <dt>名額</dt><dd>已預約 {{ detail.booked_count }}／{{ detail.capacity }} 席</dd>
      <dt>開班門檻</dt><dd>{{ detail.min_attendees ? detail.min_attendees + ' 人' : '未設定' }}</dd>
      <dt>自動停課檢核</dt><dd>{{ detail.auto_cancel_at ? dateTime(detail.auto_cancel_at) : '未啟用' }}</dd>
    </dl>
    <div v-if="!['CANCELLED', 'COMPLETED'].includes(detail.status)" class="actions end">
      <button type="button" class="primary" @click="editSession(detail)">編輯場次</button>
      <button type="button" class="secondary" @click="substitute(detail, reloadOptions)">指派代課</button>
      <button type="button" class="danger" @click="cancel(detail, reloadOptions)">停課退點</button>
    </div>
  </Modal>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
