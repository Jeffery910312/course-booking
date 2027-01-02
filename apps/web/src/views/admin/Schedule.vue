<script setup lang="ts">
import PersonLabel from '../../components/PersonLabel.vue'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { savedStudio } from '../../lib/branding'
import TeacherCourses from '../../components/TeacherCourses.vue'
import CheckinScanner from '../../components/CheckinScanner.vue'
import CounterBooking from '../../components/CounterBooking.vue'
import { get, write } from '../../api/client'
import type { Attendance, Room, Row, SeriesCreateResult, SeriesPreview, Session, SessionSeries } from '../../api/types'
import Badge from '../../components/Badge.vue'
import Substitutions from '../../components/Substitutions.vue'
import CalendarBoard from '../../components/CalendarBoard.vue'
import Command from '../../components/Command.vue'
import DataTable from '../../components/DataTable.vue'
import Feedback from '../../components/Feedback.vue'
import Modal from '../../components/Modal.vue'
import FormFields from '../../components/FormFields.vue'
import ResourceEditor from '../../components/ResourceEditor.vue'
import { useCommand } from '../../lib/commands'
import { matchesRoom, minuteLabel, roomName, roomOptions, type CalendarSlot } from '../../lib/calendar'
import { dateTime, decimalToMinor, localInput, points, statusLabel, today } from '../../lib/format'
import { dateTimeField, decimal, formBody, integer, option, options, reason, select, textField, type Field, type FormState } from '../../lib/forms'
import { useAttendance } from '../../lib/attendance'
import { allowed, useAction } from '../../lib/state'

const sections = [
  { key: 'sessions', label: '開課場次' }, { key: 'series', label: '週期排程' }, { key: 'courses', label: '課程' }, { key: 'rooms', label: '教室' },
  { key: 'availability', label: '老師排班' }, { key: 'time-offs', label: '老師請假' }, { key: 'price-rules', label: '個別點數規則' },
]
const weekdayNames = ['日', '一', '二', '三', '四', '五', '六']
const pairingTab = { key: 'teacher-courses', label: '一對一師資' }
const tab = ref('sessions')
const route = useRoute()
const router = useRouter()
const overdueOnly = ref(route.query.tab === 'overdue')
const scanFromLink = ref(0)
watch(() => route.query.action, action => {
  if (action !== 'checkin' || !allowed('/admin/checkin/scan','POST')) return
  tab.value = 'sessions'
  scanFromLink.value++
  const { action:_action, ...query } = route.query
  void router.replace({ query })
}, { immediate:true })
watch(() => route.query.tab, value => { if (value === 'list') tab.value = 'sessions' })
const cancelTarget = ref<Attendance>()
const teachers = ref<Row[]>([])
const courses = ref<Row[]>([])
const rooms = ref<(Room & Row)[]>([])
const sessions = ref<(Session & Row)[]>([])
const seriesList = ref<SessionSeries[]>([])
const leaves = ref<(Row & { teacher_id: string; starts_at: string; ends_at: string })[]>([])
const teacherFilter = ref('')
const roomFilter = ref('')
const detailId = ref('')
const detailRosterAction = useAction()
const { students: detailStudents, choices: detailChoices, roster: detailRosterLoad,
  confirming: completeConfirm, records: detailRecords, blocked, summary,
  load: loadRoster, complete: submitCompletion } = useAttendance('/admin')
const rosterBusy = computed(() => detailRosterAction.busy.value || detailRosterLoad.busy.value)
function loadDetailStudents(id: string) {
  cancelTarget.value = undefined
  return loadRoster(id)
}
watch(detailId, id => { void loadDetailStudents(id) }, { flush: 'sync' })
function adminSaveAttendance() {
  if (!detail.value || !detailRecords.value.length) return
  const id = detail.value.id
  return detailRosterAction.run(async () => {
    const saved = await write<{ count: number }>('/admin/sessions/' + id + '/attendance', { records: detailRecords.value })
    if (detailId.value !== id) return
    detailRosterAction.notice.value = '已代為登記 ' + saved.count + ' 筆點名。'
    if (detailId.value === id) await loadDetailStudents(id)
  })
}
function adminCompleteSession() {
  if (!detail.value) return
  const id = detail.value.id
  return detailRosterAction.run(async () => {
    if (!await submitCompletion(id)) return
    if (detailId.value === id) detailRosterAction.notice.value = '已完成管理員代完課並鎖定計薪快照。'
    await reloadOptions()
    if (detailId.value === id) await loadDetailStudents(id)
  })
}
const seriesOpen = ref(false)
const seriesPreview = ref<SeriesPreview>()
const seriesAction = useAction()
function addDays(isoDate: string, days: number) {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}
function bookingFields(kind: 'course' | 'session' | 'series'): Field[] {
  const inherited = kind !== 'course'
  const modes = [option('IMMEDIATE', '立即開放'), option('DAYS_BEFORE', '開課前 N 天開放')]
  if (kind === 'session') modes.push(option('FIXED_TIME', '指定開放時間'))
  const days = (state: FormState) => state.booking_open_mode === 'DAYS_BEFORE'
  return [
    { ...select('booking_open_mode', '預約開放模式', modes, inherited), initial: inherited ? '' : 'IMMEDIATE', hint: inherited ? '未選擇時沿用課程設定。' : undefined },
    { ...integer('booking_open_days_before', '開課前幾天開放', 1, 365), visible: days },
    { key: 'booking_open_minute', label: '開放時刻（台北）', type: 'time', optional: true, emptyValue: null, visible: days, hint: '留白時採用台北 00:00。' },
    ...(kind === 'session' ? [{ ...dateTimeField('booking_open_at', '指定開放時間（台北）'), visible: (state: FormState) => state.booking_open_mode === 'FIXED_TIME' }] : []),
    { ...integer('booking_close_minutes_before', '開課前幾分鐘截止預約', 0, 10080), optional: inherited, initial: inherited ? '' : '0', hint: inherited ? '留白沿用課程，0 表示開課時截止。' : '0 表示開課時截止，一對一私教也適用。' },
  ]
}
const seriesBookingFields = bookingFields('series')
const seriesBooking = reactive<FormState>({})
const seriesForm = reactive({
  course_id: '',
  scheduled_teacher_id: '',
  room_id: '',
  capacity: '8',
  points_cost_override: '',
  cancel_hours: '12',
  weekdays: [1, 3] as number[],
  start_time: '19:00',
  duration_minutes: '60',
  start_date: today(),
  end_date: addDays(today(), 28),
  min_attendees: '',
  auto_cancel_mode: '',
  auto_cancel_hours: '',
  auto_cancel_days_before: '',
  auto_cancel_minute: '',
  conflict_policy: 'SKIP' as 'SKIP' | 'FAIL',
})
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
const seriesCancelMode = computed(() =>
  seriesForm.auto_cancel_mode || String(courses.value.find(course => course.id === seriesForm.course_id)?.auto_cancel_mode ?? 'NONE'),
)
const seriesRows = computed(() => seriesList.value.map(item => ({
  ...item,
  room_label: item.room_name ?? '未指定',
  weekdays_label: item.weekdays.map(day => '週' + (weekdayNames[day] ?? day)).join('、'),
  time_label: minuteLabel(item.start_minute) + '（' + item.duration_minutes + ' 分）',
  range_label: item.start_date + ' ～ ' + item.end_date,
  progress_label: item.active_sessions + ' / ' + item.total_sessions,
  status: item.active ? 'ACTIVE' : 'INACTIVE',
})))
const { busy, error, notice, run } = useAction()
const { command, confirm, post } = useCommand()
function reloadOptions() {
  return run(async () => {
    const jobs: Promise<unknown>[] = [
      get<Row[]>('/admin/teachers').then(value => { teachers.value = value }),
      get<Row[]>('/admin/courses').then(value => { courses.value = value }),
      get<(Room & Row)[]>('/admin/rooms').then(value => { rooms.value = value }),
    ]
    if (tab.value === 'sessions') {
      jobs.push(get<typeof sessions.value>('/admin/sessions').then(value => { sessions.value = value }))
      jobs.push(get<typeof leaves.value>('/admin/time-offs').then(value => { leaves.value = value }))
    }
    if (tab.value === 'series') {
      jobs.push(get<SessionSeries[]>('/admin/session-series').then(value => { seriesList.value = value }))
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
    { ...integer('min_attendees', '開班最低人數', 0, 10000), optional: session, initial: session ? '' : '0',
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
      fields: [textField('name', '名稱'), textField('category', '分類'), select('type', '課程類型', [option('GROUP', '團體課'), option('ONE_ON_ONE', '一對一'), option('WORKSHOP', '工作坊')]), integer('duration_minutes', '時長（分鐘）', 1), { ...capacity, hint: '一對一課程容量為 1。' }, cost, ...cancellationFields(), ...bookingFields('course')],
      columns: { name: '名稱', category: '分類', type: '類型', duration_minutes: '分鐘', capacity: '容量', points_cost: '點數', min_attendees: '開班門檻', active: '啟用' },
    },
    rooms: {
      fields: [textField('name', '教室名稱'), capacity, textField('branch_id', '分校 UUID', true)],
      columns: { name: '教室', capacity: '容量', branch_id: '分校', active: '啟用' },
    },
    availability: {
      fields: [teacher, { ...integer('weekday', '星期', 0, 6), hint: '0 為日，6 為六。' }, { ...integer('start_minute', '開始分鐘', 0, 1440), hint: '由 00:00 起算。例如 09:00 是 540。' }, integer('end_minute', '結束分鐘', 0, 1440)],
      columns: { teacher_name: '老師', weekday: '星期', start_minute: '開始分鐘', end_minute: '結束分鐘', active: '啟用' },
    },
    'time-offs': {
      fields: [teacher, starts, ends, reason],
      columns: { teacher_name: '老師', starts_at: '開始', ends_at: '結束', reason: '原因', active: '啟用' },
    },
    'price-rules': {
      fields: [teacher, select('course_id', '課程', options(courses.value)), cost],
      columns: { teacher_name: '老師', course_name: '課程', points_cost: '點數' },
    },
    sessions: {
      fields: [select('course_id', '課程', options(courses.value)), select('scheduled_teacher_id', '原排課老師', options(teachers.value)), select('room_id', '教室', options(activeRooms.value), true), starts, ends, capacity, decimal('points_cost_override', '覆寫點數（點）', true), { ...integer('cancel_hours', '免費取消（課前小時）', 0, 720), optional: true, initial: String(savedStudio.value.booking_cancel_hours_default) }, ...cancellationFields(true), ...bookingFields('session')],
      columns: { name: '課程', starts_at: '開始', ends_at: '結束', room_name: '教室', scheduled_name: '原排老師', teacher_name: '實際老師', capacity: '容量', booked_count: '已預約', points_cost: '點數', status: '狀態' },
    },
  }
})
function changeTab(key: string) {
  tab.value = key
  if (key === 'sessions' || key === 'series' || key === 'price-rules') void reloadOptions()
}
function openSeriesModal() {
  const firstCourse = courses.value.find(item => item.active !== false)
  const firstTeacher = teachers.value.find(item => item.status === 'ACTIVE') ?? teachers.value[0]
  const selectedRoom = activeRooms.value.find(item => item.id === roomFilter.value) ?? activeRooms.value[0]
  const courseCap = Number(firstCourse?.capacity ?? 8)
  seriesForm.course_id = firstCourse?.id ?? ''
  seriesForm.scheduled_teacher_id = teacherFilter.value || firstTeacher?.id || ''
  seriesForm.room_id = selectedRoom?.id ?? ''
  seriesForm.capacity = String(selectedRoom ? Math.min(courseCap, selectedRoom.capacity) : courseCap)
  seriesForm.points_cost_override = ''
  seriesForm.cancel_hours = String(savedStudio.value.booking_cancel_hours_default)
  seriesForm.weekdays = [1, 3]
  seriesForm.start_time = '19:00'
  seriesForm.duration_minutes = String(firstCourse?.duration_minutes ?? 60)
  seriesForm.start_date = today()
  seriesForm.end_date = addDays(today(), 28)
  seriesForm.min_attendees = ''
  seriesForm.auto_cancel_mode = ''
  seriesForm.auto_cancel_hours = ''
  seriesForm.auto_cancel_days_before = ''
  seriesForm.auto_cancel_minute = ''
  seriesForm.conflict_policy = 'SKIP'
  Object.assign(seriesBooking, { booking_open_mode:'', booking_open_days_before:'', booking_open_minute:'', booking_close_minutes_before:'' })
  seriesPreview.value = undefined
  seriesAction.error.value = ''
  seriesOpen.value = true
}
function onSeriesCourseChange() {
  seriesPreview.value = undefined
  const course = courses.value.find(item => item.id === seriesForm.course_id)
  if (!course) return
  seriesForm.duration_minutes = String(course.duration_minutes ?? 60)
  const selectedRoom = rooms.value.find(item => item.id === seriesForm.room_id)
  const cap = Number(course.capacity ?? 8)
  seriesForm.capacity = String(selectedRoom ? Math.min(cap, selectedRoom.capacity) : cap)
}
function toggleWeekday(day: number) {
  seriesPreview.value = undefined
  seriesForm.weekdays = seriesForm.weekdays.includes(day)
    ? seriesForm.weekdays.filter(item => item !== day)
    : [...seriesForm.weekdays, day].sort((a, b) => a - b)
}
function parseMinute(time: string, label: string) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('請輸入有效的' + label + '（HH:MM）。')
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}
function buildSeriesPayload() {
  if (!seriesForm.course_id) throw new Error('請選擇課程。')
  if (!seriesForm.scheduled_teacher_id) throw new Error('請選擇老師。')
  if (!seriesForm.weekdays.length) throw new Error('請至少選擇一個重複星期。')
  if (!seriesForm.start_date || !seriesForm.end_date || seriesForm.start_date > seriesForm.end_date) {
    throw new Error('請確認開始日期不晚於結束日期。')
  }
  const capacity = Number(String(seriesForm.capacity ?? '').trim())
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 10000) throw new Error('名額須為正整數。')
  const selectedRoom = rooms.value.find(room => room.id === seriesForm.room_id)
  if (selectedRoom && capacity > selectedRoom.capacity) {
    throw new Error('容量不得超過' + selectedRoom.name + '的 ' + selectedRoom.capacity + ' 席上限。')
  }
  const duration = Number(String(seriesForm.duration_minutes ?? '').trim())
  if (!Number.isInteger(duration) || duration < 1 || duration > 1440) throw new Error('課程時長須為 1 至 1440 分鐘。')
  const cancelHours = String(seriesForm.cancel_hours ?? '').trim() === '' ? savedStudio.value.booking_cancel_hours_default : Number(String(seriesForm.cancel_hours ?? '').trim())
  if (!Number.isInteger(cancelHours) || cancelHours < 0 || cancelHours > 720) throw new Error('免費取消時數須為 0 至 720 小時。')
  const payload: Record<string, unknown> = {
    course_id: seriesForm.course_id,
    scheduled_teacher_id: seriesForm.scheduled_teacher_id,
    room_id: seriesForm.room_id || null,
    capacity,
    points_cost_override: String(seriesForm.points_cost_override ?? '').trim() ? decimalToMinor(String(seriesForm.points_cost_override ?? '').trim()) : null,
    cancel_hours: cancelHours,
    weekdays: [...seriesForm.weekdays].sort((a, b) => a - b),
    start_minute: parseMinute(String(seriesForm.start_time ?? '').trim(), '開始時間'),
    duration_minutes: duration,
    start_date: seriesForm.start_date,
    end_date: seriesForm.end_date,
    conflict_policy: seriesForm.conflict_policy,
    ...formBody(seriesBookingFields, seriesBooking),
  }
  if (String(seriesForm.min_attendees ?? '').trim() !== '') {
    const min = Number(String(seriesForm.min_attendees ?? '').trim())
    if (!Number.isInteger(min) || min < 0 || min > 10000) throw new Error('開班最低人數格式不正確。')
    payload.min_attendees = min
  }
  if (seriesForm.auto_cancel_mode) payload.auto_cancel_mode = seriesForm.auto_cancel_mode
  if (seriesCancelMode.value === 'HOURS_BEFORE' && String(seriesForm.auto_cancel_hours ?? '').trim() !== '') {
    const hrs = Number(String(seriesForm.auto_cancel_hours ?? '').trim())
    if (!Number.isInteger(hrs) || hrs < 1) throw new Error('開課前幾小時須為正整數。')
    payload.auto_cancel_hours = hrs
  }
  if (seriesCancelMode.value === 'FIXED_TIME') {
    if (String(seriesForm.auto_cancel_days_before ?? '').trim() !== '') {
      const days = Number(String(seriesForm.auto_cancel_days_before ?? '').trim())
      if (!Number.isInteger(days) || days < 0 || days > 30) throw new Error('提前天數須為 0 至 30。')
      payload.auto_cancel_days_before = days
    }
    if (String(seriesForm.auto_cancel_minute ?? '').trim() !== '') {
      payload.auto_cancel_minute = parseMinute(String(seriesForm.auto_cancel_minute ?? '').trim(), '固定檢核時間')
    }
  }
  return payload
}
function runSeriesPreview() {
  return seriesAction.run(async () => {
    seriesPreview.value = await write<SeriesPreview>('/admin/session-series/preview', buildSeriesPayload())
  })
}
function submitSeries() {
  return seriesAction.run(async () => {
    const result = await write<SeriesCreateResult>('/admin/session-series', buildSeriesPayload())
    seriesOpen.value = false
    await reloadOptions()
    if (tab.value === 'sessions') {
      seriesList.value = await get<SessionSeries[]>('/admin/session-series')
    }
    notice.value = '已建立週期排程，共開課 ' + result.created_count + ' 場' +
      (result.skipped.length ? '（略過衝突 ' + result.skipped.length + ' 場）。' : '。')
  })
}
function cancelSeriesFuture(item: SessionSeries) {
  post<{ series_id: string; cancelled_count: number; cancelled_ids: string[] }>(
    '/admin/session-series/' + item.id + '/cancel-future',
    {
      title: '停用週期並取消未來場次',
      description: '將停用「' + item.course_name + '」週期規則，並取消所有尚未開課且未點名之未來場次（已確認預約將全額退點）。',
      fields: [reason],
      destructive: true,
      button: '確認停用並停課',
    },
    async result => {
      await reloadOptions()
      notice.value = '已停用週期排程，並取消 ' + result.cancelled_count + ' 場未來場次。'
    },
  )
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
  <div class="tabs"><button v-for="item in [...sections, ...(allowed('/admin/teacher-courses') ? [pairingTab] : [])]" :key="item.key" type="button" :class="{ active: tab === item.key }" @click="changeTab(item.key)">{{ item.label }}</button></div>
  <Feedback :busy="busy" :error="error" :notice="notice" />
  <div v-if="tab === 'sessions' && allowed('/admin/checkin/scan', 'POST')" class="actions"><CheckinScanner :start-open="scanFromLink > 0" :key="String(scanFromLink)" endpoint="/admin/checkin/scan" @checked="detailId === $event.session_id && loadDetailStudents(detailId)" /></div>
  <Substitutions v-if="tab === 'sessions' && allowed('/admin/substitute-requests')" admin @changed="reloadOptions" />
  <CalendarBoard v-if="tab === 'sessions'" :key="String(route.query.tab)" :initial-view="overdueOnly || route.query.tab === 'list' ? 'list' : undefined" :items="overdueOnly ? visible.filter(item => item.status === 'PUBLISHED' && Date.parse(item.ends_at) <= Date.now()) : visible" :rooms="roomColumns" :leaves="timeOffs" :label-for="isSubstitute" :color-for="colorFor" creatable
    @select="detailId = $event.id" @slot-click="editSession(undefined, $event)">
    <template #filters>
      <label class="calendar-filter"><span>篩選老師</span><select v-model="teacherFilter"><option value="">所有老師</option><option v-for="teacher in teachers" :key="teacher.id" :value="teacher.id">{{ teacher.name }}</option></select></label>
      <label class="calendar-filter"><span>篩選教室</span><select v-model="roomFilter"><option value="">所有教室</option><option v-for="room in roomChoices" :key="room.id" :value="room.id">{{ room.name }}</option></select></label>
      <button type="button" class="primary small" :disabled="busy" @click="openSeriesModal">＋ 週期開課</button>
      <button type="button" class="secondary small" :disabled="busy" @click="reloadOptions">重新整理</button>
      <label class="check-label"><input v-model="overdueOnly" type="checkbox" />只看逾期未完課</label>
      <button v-if="allowed('/admin/sessions/auto-cancel', 'POST')" type="button" class="secondary small" :disabled="busy" @click="autoCancel">執行人數不足檢查</button>
    </template>
    <template #list>
      <DataTable searchable :rows="(overdueOnly ? visible.filter(item => item.status === 'PUBLISHED' && Date.parse(item.ends_at) <= Date.now()) : visible).map(item => ({ ...item, scheduled_name: teacherName(item.scheduled_teacher_id), teacher_name: teacherName(item.actual_teacher_id) }))" :columns="configs.sessions.columns">
        <template #actions="{ row }"><button type="button" class="secondary small" @click="detailId = (row as Row).id">場次詳情</button></template>
      </DataTable>
    </template>
  </CalendarBoard>
  <section v-else-if="tab === 'series'" class="panel stack">
    <div class="section-head">
      <h2>週期排程清單</h2>
      <div class="actions">
        <button type="button" class="secondary small" :disabled="busy" @click="reloadOptions">重新整理</button>
        <button type="button" class="primary small" :disabled="busy" @click="openSeriesModal">＋ 週期開課</button>
      </div>
    </div>
    <DataTable searchable :rows="seriesRows" :columns="{ course_name: '課程', teacher_name: '老師', room_label: '教室', weekdays_label: '重複星期', time_label: '時間與時長', range_label: '日期區間', progress_label: '未來／總場次', status: '狀態' }" empty="目前沒有週期排程">
      <template #actions="{ row }">
        <button v-if="(row as SessionSeries).active && allowed('/admin/session-series/account/cancel-future', 'POST')" type="button" class="danger small" @click="cancelSeriesFuture(row as SessionSeries)">停用並取消未來場次</button>
      </template>
    </DataTable>
  </section>
  <TeacherCourses v-else-if="tab === 'teacher-courses'" :teachers="teachers" :courses="courses" />
  <ResourceEditor v-else :key="tab" :title="sections.find(item => item.key === tab)?.label ?? ''" :path="'/admin/' + tab" :fields="configs[tab].fields" :columns="configs[tab].columns" removable :removal-text="tab === 'price-rules' ? '刪除' : '停用'" />
  <Modal v-if="seriesOpen" title="週期批量開課" :locked="seriesAction.busy.value" @close="seriesOpen = false">
    <form class="stack" @submit.prevent="seriesPreview ? submitSeries() : runSeriesPreview()">
      <div class="form-grid">
        <label>課程
          <select v-model="seriesForm.course_id" :disabled="seriesAction.busy.value" required @change="onSeriesCourseChange">
            <option value="">請選擇課程</option>
            <option v-for="course in courses.filter(item => item.active !== false)" :key="course.id" :value="course.id">{{ course.name }}</option>
          </select>
        </label>
        <label>排課老師
          <select v-model="seriesForm.scheduled_teacher_id" :disabled="seriesAction.busy.value" required @change="seriesPreview = undefined">
            <option value="">請選擇老師</option>
            <option v-for="teacher in teachers" :key="teacher.id" :value="teacher.id">{{ teacher.name }}</option>
          </select>
        </label>
        <label>教室<span class="optional">選填</span>
          <select v-model="seriesForm.room_id" :disabled="seriesAction.busy.value" @change="seriesPreview = undefined">
            <option value="">未指定</option>
            <option v-for="room in activeRooms" :key="room.id" :value="room.id">{{ room.name }}（{{ room.capacity }} 席）</option>
          </select>
        </label>
        <label>名額<input v-model="seriesForm.capacity" type="number" min="1" max="10000" required :disabled="seriesAction.busy.value" @input="seriesPreview = undefined" /></label>
        <label>點數覆寫（點）<span class="optional">選填</span><input v-model="seriesForm.points_cost_override" type="text" inputmode="decimal" placeholder="留白沿用課程或價目" :disabled="seriesAction.busy.value" @input="seriesPreview = undefined" /></label>
        <label>免費取消（課前小時）<input v-model="seriesForm.cancel_hours" type="number" min="0" max="720" required :disabled="seriesAction.busy.value" @input="seriesPreview = undefined" /></label>
        <label class="full-width">每週重複星期
          <div class="chip-group">
            <button v-for="(label, day) in weekdayNames" :key="day" type="button" class="chip" :class="{ selected: seriesForm.weekdays.includes(day) }" :aria-pressed="seriesForm.weekdays.includes(day)" :disabled="seriesAction.busy.value" @click="toggleWeekday(day)">週{{ label }}</button>
          </div>
        </label>
        <label>開始時間（台北）<input v-model="seriesForm.start_time" type="time" required :disabled="seriesAction.busy.value" @input="seriesPreview = undefined" /></label>
        <label>課程時長（分鐘）<input v-model="seriesForm.duration_minutes" type="number" min="1" max="1440" required :disabled="seriesAction.busy.value" @input="seriesPreview = undefined" /></label>
        <label>開始日期<input v-model="seriesForm.start_date" type="date" required :disabled="seriesAction.busy.value" @input="seriesPreview = undefined" /></label>
        <label>結束日期<input v-model="seriesForm.end_date" type="date" required :disabled="seriesAction.busy.value" @input="seriesPreview = undefined" /></label>
        <label>開班最低人數<span class="optional">選填</span><input v-model="seriesForm.min_attendees" type="number" min="0" max="10000" placeholder="留白沿用課程" :disabled="seriesAction.busy.value" @input="seriesPreview = undefined" /></label>
        <label>自動停課模式<span class="optional">選填</span>
          <select v-model="seriesForm.auto_cancel_mode" :disabled="seriesAction.busy.value" @change="seriesPreview = undefined">
            <option value="">沿用課程設定</option>
            <option value="NONE">不自動停課</option>
            <option value="HOURS_BEFORE">開課前 N 小時</option>
            <option value="FIXED_TIME">固定時段</option>
          </select>
        </label>
        <label v-if="seriesCancelMode === 'HOURS_BEFORE'">開課前幾小時<input v-model="seriesForm.auto_cancel_hours" type="number" min="1" placeholder="留白沿用課程" :disabled="seriesAction.busy.value" @input="seriesPreview = undefined" /></label>
        <label v-if="seriesCancelMode === 'FIXED_TIME'">提前天數（0–30）<input v-model="seriesForm.auto_cancel_days_before" type="number" min="0" max="30" placeholder="留白沿用課程" :disabled="seriesAction.busy.value" @input="seriesPreview = undefined" /></label>
        <label v-if="seriesCancelMode === 'FIXED_TIME'">固定檢核時間（台北）<input v-model="seriesForm.auto_cancel_minute" type="time" :disabled="seriesAction.busy.value" @input="seriesPreview = undefined" /></label>
      </div>
      <FormFields :fields="seriesBookingFields" :values="seriesBooking" :disabled="seriesAction.busy.value" @edit="seriesPreview = undefined" />
      <div v-if="seriesPreview" class="stack">
        <div class="metrics">
          <div><small class="quiet">總候選場次</small><strong>{{ seriesPreview.total_candidates }} 場</strong></div>
          <div><small class="quiet">可開課場次</small><strong>{{ seriesPreview.valid.length }} 場</strong></div>
          <div><small class="quiet">衝突場次</small><strong>{{ seriesPreview.conflicts.length }} 場</strong></div>
        </div>
        <div v-if="seriesPreview.conflicts.length" class="message warning stack">
          <strong>衝突清單（共 {{ seriesPreview.conflicts.length }} 筆）</strong>
          <ul class="allocation-list">
            <li v-for="item in seriesPreview.conflicts" :key="item.starts_at + item.reason" class="section-head">
              <span>{{ item.date }} · {{ dateTime(item.starts_at) }}</span>
              <Badge :value="item.reason" />
            </li>
          </ul>
        </div>
        <label>衝突處理策略
          <select v-model="seriesForm.conflict_policy" :disabled="seriesAction.busy.value">
            <option value="SKIP">略過衝突並建立可開課場次（SKIP）</option>
            <option value="FAIL">有任一衝突即中止（FAIL）</option>
          </select>
        </label>
      </div>
      <Feedback :busy="seriesAction.busy.value" :error="seriesAction.error.value" />
      <div class="actions end">
        <button type="button" class="secondary" :disabled="seriesAction.busy.value" @click="seriesOpen = false">關閉</button>
        <button type="button" class="secondary" :disabled="seriesAction.busy.value" @click="runSeriesPreview">預覽與衝突檢查</button>
        <button v-if="seriesPreview" type="submit" class="primary" :disabled="seriesAction.busy.value || !seriesPreview.valid.length">確認批量開課（{{ seriesPreview.valid.length }} 場）</button>
      </div>
    </form>
  </Modal>
  <Modal v-if="completeConfirm && detail" title="確認完課" :locked="rosterBusy" @close="completeConfirm = false">
    <p><strong>{{ summary }}</strong></p>
    <p>確認後將核銷課程點數，並鎖定這堂課的計薪快照。</p>
    <Feedback :error="detailRosterAction.error.value" />
    <div class="actions end">
      <button class="secondary" :disabled="rosterBusy" @click="completeConfirm = false">返回</button>
      <button class="primary" :disabled="rosterBusy || blocked" @click="adminCompleteSession">確認完課</button>
    </div>
  </Modal>
  <Modal v-if="detail" title="場次詳情" @close="detailId = ''">
    <div class="section-head"><h3>{{ detail.name }}</h3><Badge :value="detail.status" /></div>
    <dl class="details">
      <dt>時間</dt><dd>{{ dateTime(detail.starts_at) }} – {{ dateTime(detail.ends_at) }}</dd>
      <dt>教室</dt><dd>{{ detail.room_name }}</dd>
      <dt>原排課老師</dt><dd>{{ teacherName(detail.scheduled_teacher_id) }}</dd>
      <dt>實際授課老師</dt><dd>{{ teacherName(detail.actual_teacher_id) }}</dd>
      <dt>開放預約時間</dt><dd>{{ detail.booking_open_at ? dateTime(detail.booking_open_at) + '（台北）' : '立即開放' }}</dd>
      <dt>截止預約時間</dt><dd>{{ dateTime(detail.booking_close_at || detail.starts_at) }}（台北）</dd>
      <dt>點數</dt><dd>{{ points(detail.points_cost) }}</dd>
      <dt>名額</dt><dd>已預約 {{ detail.booked_count }}／{{ detail.capacity }} 席</dd>
      <dt>開班門檻</dt><dd>{{ detail.min_attendees ? detail.min_attendees + ' 人' : '未設定' }}</dd>
      <dt>自動停課檢核</dt><dd>{{ detail.auto_cancel_at ? dateTime(detail.auto_cancel_at) : '未啟用' }}</dd>
    </dl>
    <div v-if="!['CANCELLED', 'COMPLETED'].includes(detail.status)" class="actions end">
      <button type="button" class="primary" @click="editSession(detail)">編輯場次</button>
      <button type="button" class="secondary" @click="substitute(detail, reloadOptions)">指派代課</button>
      <button v-if="allowed('/admin/sessions/' + detail.id + '/cancel', 'POST')" type="button" class="danger" @click="cancel(detail, reloadOptions)">停課退點</button>
    </div>
    <CounterBooking v-if="allowed('/admin/bookings', 'POST')" :key="detail.id" :session="detail" :cancel-target="cancelTarget" @clear-cancel="cancelTarget = undefined" @changed="reloadOptions(); loadDetailStudents(detail.id)" />
    <section v-if="detail.status !== 'CANCELLED'" class="stack" style="border-top: 1px solid var(--line); padding-top: 12px;">
      <div class="section-head"><h3>學員名單與代點名／完課</h3><button type="button" class="secondary small" :disabled="rosterBusy" @click="loadDetailStudents(detail.id)">重整名單</button></div>
      <Feedback :busy="rosterBusy" :error="detailRosterLoad.error.value || detailRosterAction.error.value" :notice="detailRosterAction.notice.value" />
      <p v-if="detailRecords.length" role="alert" class="message warning">尚有未儲存的點名修改，請先儲存點名再完課</p>
      <p v-if="!detailStudents.length && !rosterBusy && !detailRosterLoad.error.value" class="quiet">此場次尚無預約學員。</p>
      <div v-for="item in detailStudents" :key="item.booking_id" class="section-head">
        <div><PersonLabel :person="item" :name="item.name" /> <small v-if="item.member_no">{{ item.member_no }}</small><span v-if="item.is_first_visit" class="badge good">🌟 初次到訪</span><p v-if="item.health_note" class="message warning wrap">⚠️ {{ item.health_note }}</p></div>
        <button v-if="detail.status === 'PUBLISHED' && Date.parse(detail.starts_at) > Date.now() && (!item.status || item.status === 'CONFIRMED') && allowed('/admin/bookings/' + item.booking_id + '/cancel', 'POST')" class="secondary small" @click="cancelTarget = item">代取消</button>
        <select v-if="detail.status === 'PUBLISHED'" :aria-label="(item.real_name || item.name) + ' 點名狀態'" v-model="detailChoices[item.booking_id]" class="inline-select" :disabled="rosterBusy">
          <option value="" disabled>未選擇</option>
          <option value="ATTENDED">出席</option>
          <option value="NO_SHOW">未到</option>
        </select>
        <Badge v-else :value="item.status || 'CONFIRMED'" />
      </div>
      <div v-if="detail.status === 'PUBLISHED'" class="actions end">
        <button type="button" class="secondary small" :disabled="rosterBusy || !detailRecords.length || Date.now() < Date.parse(detail.starts_at)" @click="adminSaveAttendance">代送點名（{{ detailRecords.length }}）</button>
        <button type="button" class="primary small" :disabled="rosterBusy || blocked || Date.now() < Date.parse(detail.ends_at)" @click="completeConfirm = true">管理員代完課</button>
      </div>
    </section>
  </Modal>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
