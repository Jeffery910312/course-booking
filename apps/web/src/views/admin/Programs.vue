<script setup lang="ts">
import CohortLeaves from '../../components/CohortLeaves.vue'
import { computed, onMounted, reactive, ref } from 'vue'
import { get, write } from '../../api/client'
import type {
  Cohort,
  CohortEnrollment,
  PricingMode,
  Room,
  Row,
  SeriesPreview,
  SpecialClass,
} from '../../api/types'
import Badge from '../../components/Badge.vue'
import Command from '../../components/Command.vue'
import Empty from '../../components/Empty.vue'
import Feedback from '../../components/Feedback.vue'
import Modal from '../../components/Modal.vue'
import { useCommand } from '../../lib/commands'
import { minuteLabel } from '../../lib/calendar'
import { dateTime, decimalToMinor, localInput, money, points, statusLabel, taipeiISO, today } from '../../lib/format'
import { reason } from '../../lib/forms'
import { allowed, useAction } from '../../lib/state'

const tab = ref<'cohorts' | 'special'>('cohorts')
const weekdayNames = ['日', '一', '二', '三', '四', '五', '六']

const courses = ref<Row[]>([])
const teachers = ref<Row[]>([])
const rooms = ref<(Room & Row)[]>([])
const underMinimum = ref<(Cohort & { first_starts_at: string | null })[]>([])
const cohorts = ref<Cohort[]>([])
const specials = ref<SpecialClass[]>([])
const activeRooms = computed(() => rooms.value.filter(r => r.active !== false && r.status !== 'INACTIVE'))

const { busy, error, notice, run } = useAction()
const { command, post } = useCommand()

function addDays(isoDate: string, days: number) {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}
function parseMinute(time: string, label: string) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('請輸入有效的' + label + '（HH:MM）。')
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}

function loadAll() {
  return run(async () => {
    const [courseRows, teacherRows, roomRows, cohortRows, specialRows, warnings] = await Promise.all([
      get<Row[]>('/admin/courses'),
      get<Row[]>('/admin/teachers'),
      allowed('/admin/rooms') ? get<(Room & Row)[]>('/admin/rooms') : Promise.resolve([]),
      get<Cohort[]>('/admin/cohorts'),
      allowed('/admin/special-classes') ? get<SpecialClass[]>('/admin/special-classes') : Promise.resolve([]),
      allowed('/admin/cohorts/under-minimum') ? get<typeof underMinimum.value>('/admin/cohorts/under-minimum') : Promise.resolve([]),
    ])
    courses.value = courseRows
    teachers.value = teacherRows
    rooms.value = roomRows
    cohorts.value = cohortRows
    underMinimum.value = warnings
    specials.value = specialRows
  })
}
onMounted(loadAll)

// === 期班建立 Modal ===
const cohortOpen = ref(false)
const cohortPreview = ref<SeriesPreview>()
const cohortAction = useAction()
const cohortForm = reactive({
  name: '',
  description: '',
  course_id: '',
  scheduled_teacher_id: '',
  room_id: '',
  capacity: '10',
  min_students: '0',
  pricing_mode: 'HYBRID' as PricingMode,
  total_points: '6',
  direct_price: '2800',
  early_bird_price: '',
  early_bird_until: '',
  weekdays: [2] as number[],
  start_time: '19:30',
  duration_minutes: '60',
  start_date: addDays(today(), 2),
  end_date: addDays(today(), 30),
  enrollment_deadline: '',
  cancel_hours: '24',
  max_leave_count: 0, makeup_valid_days: 30, makeup_category: '', allow_drop_in: false,
  conflict_policy: 'SKIP' as 'SKIP' | 'FAIL',
})

function openCohortModal() {
  const firstCourse = courses.value.find(c => c.active !== false)
  const firstTeacher = teachers.value.find(t => t.status === 'ACTIVE') ?? teachers.value[0]
  const firstRoom = activeRooms.value[0]
  cohortForm.name = ''
  cohortForm.description = ''
  cohortForm.course_id = firstCourse?.id ?? ''
  cohortForm.scheduled_teacher_id = firstTeacher?.id ?? ''
  cohortForm.room_id = firstRoom?.id ?? ''
  cohortForm.capacity = String(Math.min(Number(firstCourse?.capacity ?? 10), firstRoom?.capacity ?? 10))
  cohortForm.min_students = '0'
  cohortForm.pricing_mode = 'HYBRID'
  cohortForm.total_points = '6'
  cohortForm.direct_price = '2800'
  cohortForm.early_bird_price = ''
  cohortForm.early_bird_until = ''
  cohortForm.weekdays = [2]
  cohortForm.start_time = '19:30'
  cohortForm.duration_minutes = String(firstCourse?.duration_minutes ?? 60)
  cohortForm.start_date = addDays(today(), 2)
  cohortForm.end_date = addDays(today(), 30)
  cohortForm.enrollment_deadline = ''
  cohortForm.cancel_hours = '24'
  Object.assign(cohortForm, { max_leave_count: 0, makeup_valid_days: 30, makeup_category: '' })
  cohortForm.allow_drop_in = false
  cohortForm.conflict_policy = 'SKIP'
  cohortPreview.value = undefined
  cohortAction.error.value = ''
  cohortOpen.value = true
}
function onCohortCourseChange() {
  cohortPreview.value = undefined
  const course = courses.value.find(c => c.id === cohortForm.course_id)
  if (!course) return
  cohortForm.duration_minutes = String(course.duration_minutes ?? 60)
  const room = rooms.value.find(r => r.id === cohortForm.room_id)
  cohortForm.capacity = String(Math.min(Number(course.capacity ?? 10), room?.capacity ?? Number(course.capacity ?? 10)))
}
function toggleCohortWeekday(day: number) {
  cohortPreview.value = undefined
  cohortForm.weekdays = cohortForm.weekdays.includes(day)
    ? cohortForm.weekdays.filter(d => d !== day)
    : [...cohortForm.weekdays, day].sort((a, b) => a - b)
}
function buildCohortPreviewPayload() {
  if (!cohortForm.course_id) throw new Error('請選擇課程。')
  if (!cohortForm.scheduled_teacher_id) throw new Error('請選擇老師。')
  if (!cohortForm.weekdays.length) throw new Error('請至少選擇一個上課星期。')
  const capacity = Number(String(cohortForm.capacity ?? '').trim())
  const duration = Number(String(cohortForm.duration_minutes ?? '').trim())
  if (!Number.isInteger(capacity) || capacity < 1) throw new Error('名額上限須為正整數。')
  if (!Number.isInteger(duration) || duration < 1 || duration > 1440) throw new Error('課程時長無效。')
  if (!cohortForm.start_date || !cohortForm.end_date || cohortForm.start_date > cohortForm.end_date) {
    throw new Error('請確認起訖日期。')
  }
  return {
    course_id: cohortForm.course_id,
    scheduled_teacher_id: cohortForm.scheduled_teacher_id,
    room_id: cohortForm.room_id || null,
    capacity,
    weekdays: [...cohortForm.weekdays].sort((a, b) => a - b),
    start_minute: parseMinute(String(cohortForm.start_time ?? '').trim(), '開始時間'),
    duration_minutes: duration,
    start_date: cohortForm.start_date,
    end_date: cohortForm.end_date,
  }
}
function previewCohort() {
  return cohortAction.run(async () => {
    cohortPreview.value = await write<SeriesPreview>('/admin/cohorts/preview', buildCohortPreviewPayload())
  })
}
function createCohort() {
  return cohortAction.run(async () => {
    const base = buildCohortPreviewPayload()
    if (!String(cohortForm.name ?? '').trim()) throw new Error('請填寫期班名稱。')
    const totalPoints = decimalToMinor(String(cohortForm.total_points ?? '').trim())
    if (BigInt(totalPoints) <= 0n) throw new Error('整期總點數須大於 0。')
    const directMinor = cohortForm.pricing_mode === 'POINTS_ONLY' ? null : decimalToMinor(String(cohortForm.direct_price ?? '').trim())
    if (directMinor !== null && (BigInt(directMinor) <= 0n || BigInt(directMinor) % 100n !== 0n)) {
      throw new Error('直購原價須為正整元。')
    }
    const ebMinor = cohortForm.pricing_mode !== 'POINTS_ONLY' && String(cohortForm.early_bird_price ?? '').trim()
      ? decimalToMinor(String(cohortForm.early_bird_price ?? '').trim()) : null
    if (ebMinor !== null) {
      if (!directMinor || BigInt(ebMinor) >= BigInt(directMinor) || BigInt(ebMinor) % 100n !== 0n) {
        throw new Error('早鳥價須為正整元且低於直購原價。')
      }
      if (!cohortForm.early_bird_until) throw new Error('設定早鳥價時請填寫早鳥截止時間。')
    }
    const payload = {
      ...base,
      name: String(cohortForm.name ?? '').trim(),
      description: String(cohortForm.description ?? '').trim(),
      min_students: Number(String(cohortForm.min_students ?? '').trim() || '0'),
      pricing_mode: cohortForm.pricing_mode,
      total_points: totalPoints,
      direct_price_minor: directMinor,
      early_bird_price_minor: ebMinor,
      early_bird_until: ebMinor !== null && cohortForm.early_bird_until ? taipeiISO(cohortForm.early_bird_until) : null,
      enrollment_deadline: cohortForm.enrollment_deadline ? taipeiISO(cohortForm.enrollment_deadline) : null,
      max_leave_count: Number(cohortForm.max_leave_count),
      makeup_valid_days: Number(cohortForm.makeup_valid_days),
      makeup_category: cohortForm.makeup_category.trim() || null,
      allow_drop_in: cohortForm.allow_drop_in,
      cancel_hours: Number(String(cohortForm.cancel_hours ?? '').trim() || '24'),
      conflict_policy: cohortForm.conflict_policy,
    }
    const res = await write<{ cohort: Cohort; created_count: number; skipped: { date: string; reason: string }[] }>('/admin/cohorts', payload)
    cohortOpen.value = false
    await loadAll()
    notice.value = '已建立期班「' + res.cohort.name + '」，共排入 ' + res.created_count + ' 堂課程。'
  })
}

// === 期班學員名單與退班／流班 ===
const rosterCohort = ref<Cohort>()
const enrollments = ref<CohortEnrollment[]>([])
const rosterAction = useAction()
function openEnrollments(item: Cohort) {
  rosterCohort.value = item
  enrollments.value = []
  return rosterAction.run(async () => {
    enrollments.value = await get<CohortEnrollment[]>('/admin/cohorts/' + item.id + '/enrollments')
  })
}
function withdrawWithStudent(cohort: Cohort, enr: CohortEnrollment) {
  const path = '/admin/cohorts/' + cohort.id + '/withdraw'
  command.value = {
    title: '期班中途退班',
    description: '將退除「' + enr.student_name + '」在期班「' + cohort.name + '」尚未開課之未來場次，並原路退還對應點數與價值。',
    fields: [reason],
    destructive: true,
    button: '確認退班並退點',
    submit: async body => {
      const result = await write<{ cancelled_sessions: number; refunded_points: string; refunded_value_minor: string }>(path, {
        student_id: enr.student_id,
        reason: body.reason,
      })
      await loadAll()
      if (rosterCohort.value?.id === cohort.id) await openEnrollments(cohort)
      notice.value = `已完成退班：取消 ${result.cancelled_sessions} 堂未來場次，退還 ${points(result.refunded_points)}（${money(result.refunded_value_minor)}）。`
    },
  }
}

function cancelCohort(cohort: Cohort) {
  post<{ cancelled_sessions: number }>(
    '/admin/cohorts/' + cohort.id + '/cancel',
    {
      title: '整期流班取消',
      description: '將取消期班「' + cohort.name + '」所有未開課場次，已報名學員將全額原路退點並停用直購方案。',
      fields: [reason],
      destructive: true,
      button: '確認流班取消',
    },
    async result => {
      await loadAll()
      notice.value = '已取消期班「' + cohort.name + '」，共取消 ' + result.cancelled_sessions + ' 堂未來課程。'
    },
  )
}

const editCohortTarget = ref<Cohort>()
const editCohortForm = reactive({ name: '', description: '', enrollment_deadline: '', max_leave_count: 0, makeup_valid_days: 30, makeup_category: '', allow_drop_in: false, status: 'OPEN' as 'OPEN' | 'CLOSED' })
const editCohortAction = useAction()
function openEditCohort(item: Cohort) {
  editCohortTarget.value = item
  editCohortForm.name = item.name
  editCohortForm.description = item.description ?? ''
  editCohortForm.enrollment_deadline = item.enrollment_deadline ? localInput(item.enrollment_deadline) : ''
  editCohortForm.max_leave_count = item.max_leave_count ?? 0
  editCohortForm.makeup_valid_days = item.makeup_valid_days ?? 30
  editCohortForm.makeup_category = item.makeup_category ?? ''
  editCohortForm.allow_drop_in = item.allow_drop_in
  editCohortForm.status = item.status === 'CLOSED' ? 'CLOSED' : 'OPEN'
  editCohortAction.error.value = ''
}
function saveEditCohort() {
  if (!editCohortTarget.value) return
  const id = editCohortTarget.value.id
  return editCohortAction.run(async () => {
    if (!editCohortForm.name.trim()) throw new Error('請填寫期班名稱。')
    await write('/admin/cohorts/' + id, {
      name: editCohortForm.name.trim(),
      description: editCohortForm.description.trim(),
      enrollment_deadline: editCohortForm.enrollment_deadline ? taipeiISO(editCohortForm.enrollment_deadline) : null,
      max_leave_count: Number(editCohortForm.max_leave_count),
      makeup_valid_days: Number(editCohortForm.makeup_valid_days),
      makeup_category: editCohortForm.makeup_category.trim() || null,
      allow_drop_in: editCohortForm.allow_drop_in,
      status: editCohortForm.status,
    }, 'PATCH')
    editCohortTarget.value = undefined
    await loadAll()
    notice.value = '已更新期班設定。'
  })
}

const editSpecialTarget = ref<SpecialClass>()
const editSpecialForm = reactive({ special_title: '', special_description: '', guest_teacher_name: '', cancel_hours: '24' })
const editSpecialAction = useAction()
function openEditSpecial(sp: SpecialClass) {
  editSpecialTarget.value = sp
  editSpecialForm.special_title = sp.special_title
  editSpecialForm.special_description = sp.special_description ?? ''
  editSpecialForm.guest_teacher_name = sp.guest_teacher_name ?? ''
  editSpecialForm.cancel_hours = String((sp as unknown as { cancel_hours?: number }).cancel_hours ?? 24)
  editSpecialAction.error.value = ''
}
function saveEditSpecial() {
  if (!editSpecialTarget.value) return
  const id = editSpecialTarget.value.id
  return editSpecialAction.run(async () => {
    if (!String(editSpecialForm.special_title ?? '').trim()) throw new Error('請填寫特別課標題。')
    const cancelHours = Number(String(editSpecialForm.cancel_hours ?? '').trim())
    if (!Number.isInteger(cancelHours) || cancelHours < 0 || cancelHours > 720) throw new Error('免費取消時數須為 0 至 720。')
    await write('/admin/special-classes/' + id, {
      special_title: String(editSpecialForm.special_title ?? '').trim(),
      special_description: String(editSpecialForm.special_description ?? '').trim(),
      guest_teacher_name: String(editSpecialForm.guest_teacher_name ?? '').trim() || null,
      cancel_hours: cancelHours,
    }, 'PATCH')
    editSpecialTarget.value = undefined
    await loadAll()
    notice.value = '已更新特別課資訊。'
  })
}

// === 特別課建立與停課 ===
const specialOpen = ref(false)
const specialAction = useAction()
const specialForm = reactive({
  special_title: '',
  special_description: '',
  guest_teacher_name: '',
  course_id: '',
  scheduled_teacher_id: '',
  room_id: '',
  date: addDays(today(), 5),
  start_time: '14:00',
  duration_minutes: '90',
  capacity: '12',
  pricing_mode: 'HYBRID' as PricingMode,
  points_cost_override: '',
  direct_price: '1200',
  early_bird_price: '',
  early_bird_until: '',
  cancel_hours: '24',
  min_attendees: '',
  auto_cancel_mode: '',
  auto_cancel_hours: '',
  auto_cancel_days_before: '',
  auto_cancel_minute: '',
})
function openSpecialModal() {
  const firstCourse = courses.value.find(c => c.active !== false)
  const firstTeacher = teachers.value.find(t => t.status === 'ACTIVE') ?? teachers.value[0]
  const firstRoom = activeRooms.value[0]
  specialForm.special_title = ''
  specialForm.special_description = ''
  specialForm.guest_teacher_name = ''
  specialForm.course_id = firstCourse?.id ?? ''
  specialForm.scheduled_teacher_id = firstTeacher?.id ?? ''
  specialForm.room_id = firstRoom?.id ?? ''
  specialForm.date = addDays(today(), 5)
  specialForm.start_time = '14:00'
  specialForm.duration_minutes = '90'
  specialForm.capacity = String(Math.min(12, firstRoom?.capacity ?? 12))
  specialForm.pricing_mode = 'HYBRID'
  specialForm.points_cost_override = ''
  specialForm.direct_price = '1200'
  specialForm.early_bird_price = ''
  specialForm.early_bird_until = ''
  specialForm.cancel_hours = '24'
  specialForm.min_attendees = ''
  specialForm.auto_cancel_mode = ''
  specialForm.auto_cancel_hours = ''
  specialForm.auto_cancel_days_before = ''
  specialForm.auto_cancel_minute = ''
  specialAction.error.value = ''
  specialOpen.value = true
}
function createSpecial() {
  return specialAction.run(async () => {
    if (!String(specialForm.special_title ?? '').trim()) throw new Error('請填寫特別課標題。')
    if (!specialForm.course_id || !specialForm.scheduled_teacher_id) throw new Error('請選擇課程與授課老師。')
    const duration = Number(String(specialForm.duration_minutes ?? '').trim())
    const capacity = Number(String(specialForm.capacity ?? '').trim())
    if (!Number.isInteger(duration) || duration < 1 || duration > 1440) throw new Error('時長格式錯誤。')
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error('名額須為正整數。')
    const startsIso = taipeiISO(specialForm.date + 'T' + specialForm.start_time)
    const endsIso = new Date(Date.parse(startsIso) + duration * 60000).toISOString()
    const directMinor = specialForm.pricing_mode === 'POINTS_ONLY' ? null : decimalToMinor(String(specialForm.direct_price ?? '').trim())
    if (directMinor !== null && (BigInt(directMinor) <= 0n || BigInt(directMinor) % 100n !== 0n)) {
      throw new Error('直購價須為正整元。')
    }
    const ebMinor = specialForm.pricing_mode !== 'POINTS_ONLY' && String(specialForm.early_bird_price ?? '').trim()
      ? decimalToMinor(String(specialForm.early_bird_price ?? '').trim()) : null
    if (ebMinor !== null && (!directMinor || BigInt(ebMinor) >= BigInt(directMinor) || !specialForm.early_bird_until)) {
      throw new Error('早鳥價須低於直購原價且填寫早鳥截止時間。')
    }
    const payload: Record<string, unknown> = {
      course_id: specialForm.course_id,
      scheduled_teacher_id: specialForm.scheduled_teacher_id,
      room_id: specialForm.room_id || null,
      starts_at: startsIso,
      ends_at: endsIso,
      capacity,
      special_title: String(specialForm.special_title ?? '').trim(),
      special_description: String(specialForm.special_description ?? '').trim(),
      guest_teacher_name: String(specialForm.guest_teacher_name ?? '').trim() || null,
      pricing_mode: specialForm.pricing_mode,
      points_cost_override: specialForm.pricing_mode !== 'CASH_ONLY' && String(specialForm.points_cost_override ?? '').trim()
        ? decimalToMinor(String(specialForm.points_cost_override ?? '').trim()) : null,
      direct_price_minor: directMinor,
      early_bird_price_minor: ebMinor,
      early_bird_until: ebMinor !== null && specialForm.early_bird_until ? taipeiISO(specialForm.early_bird_until) : null,
      cancel_hours: Number(String(specialForm.cancel_hours ?? '').trim() || '24'),
    }
    if (String(specialForm.min_attendees ?? '').trim() !== '') payload.min_attendees = Number(String(specialForm.min_attendees ?? '').trim())
    if (specialForm.auto_cancel_mode) {
      payload.auto_cancel_mode = specialForm.auto_cancel_mode
      if (specialForm.auto_cancel_mode === 'HOURS_BEFORE' && String(specialForm.auto_cancel_hours ?? '').trim() !== '') {
        payload.auto_cancel_hours = Number(String(specialForm.auto_cancel_hours ?? '').trim())
      } else if (specialForm.auto_cancel_mode === 'FIXED_TIME') {
        if (String(specialForm.auto_cancel_days_before ?? '').trim() !== '') payload.auto_cancel_days_before = Number(String(specialForm.auto_cancel_days_before ?? '').trim())
        if (String(specialForm.auto_cancel_minute ?? '').trim() !== '') payload.auto_cancel_minute = parseMinute(String(specialForm.auto_cancel_minute ?? '').trim(), '固定檢核時間')
      }
    }
    await write('/admin/special-classes', payload)
    specialOpen.value = false
    await loadAll()
    notice.value = '已建立特別課「' + String(specialForm.special_title ?? '').trim() + '」。'
  })
}
function cancelSpecial(sp: SpecialClass) {
  post('/admin/sessions/' + sp.id + '/cancel', {
    title: '特別課停課並全額退點',
    description: '將取消特別課「' + sp.special_title + '」，所有已確認預約將原路全額退點。',
    fields: [reason],
    destructive: true,
    button: '確認停課',
  }, async () => {
    await loadAll()
    notice.value = '已停課並完成退點。'
  })
}
</script>

<template>
  <div class="tabs">
    <button type="button" :class="{ active: tab === 'cohorts' }" @click="tab = 'cohorts'">期班管理（Cohorts）</button>
    <button v-if="allowed('/admin/special-classes')" type="button" :class="{ active: tab === 'special' }" @click="tab = 'special'">特別課管理（Special Classes）</button>
  </div>
  <Feedback :busy="busy" :error="error" :notice="notice" />

  <!-- 分頁 A：期班管理 -->
  <section v-if="tab === 'cohorts'" class="panel stack">
    <div class="section-head">
      <h2>期班列表</h2>
      <div class="actions">
        <button type="button" class="secondary small" :disabled="busy" @click="loadAll">重新整理</button>
        <button v-if="allowed('/admin/cohorts', 'POST')" type="button" class="primary small" :disabled="busy" @click="openCohortModal">＋ 建立期班</button>
      </div>
    </div>
    <div v-if="underMinimum.length" class="message warning stack" role="status">
      <strong>開班人數不足（{{ underMinimum.length }} 期）</strong>
      <div v-for="item in underMinimum" :key="item.id" class="section-head">
        <span>{{ item.name }} · 已報名 {{ item.enrolled_count }}／最低 {{ item.min_students }} 人{{ item.first_starts_at ? ' · 首堂 ' + dateTime(item.first_starts_at) : '' }}</span>
        <button v-if="allowed('/admin/cohorts/' + item.id + '/cancel', 'POST')" class="danger small" @click="cancelCohort(item)">整期流班取消</button>
      </div>
    </div>
    <Empty v-if="!cohorts.length && !busy" text="目前尚無期班" />
    <div v-else class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>期班名稱</th>
            <th>課程／老師／教室</th>
            <th>堂數（未來／總）</th>
            <th>報名／名額</th>
            <th>收費方式</th>
            <th>點數與直購／早鳥價</th>
            <th>狀態</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in cohorts" :key="item.id">
            <td>
              <strong>{{ item.name }}</strong>
              <br />
              <small class="quiet">{{ item.weekdays.map(d => '週' + weekdayNames[d]).join('、') }} {{ minuteLabel(item.start_minute) }} · {{ item.start_date }}～{{ item.end_date }}</small>
            </td>
            <td>{{ item.course_name }}<br /><small class="quiet">{{ item.teacher_name }} · {{ item.room_name ?? '未指定' }}</small></td>
            <td>{{ item.future_session_count }} / {{ item.session_count }} 堂</td>
            <td>{{ item.enrolled_count }} / {{ item.capacity }} 人</td>
            <td><Badge :value="item.pricing_mode" /></td>
            <td>
              <template v-if="item.pricing_mode !== 'CASH_ONLY'">{{ points(item.total_points) }}</template>
              <template v-if="item.direct_price_minor">
                <br v-if="item.pricing_mode !== 'CASH_ONLY'" />
                直購 {{ money(item.direct_price_minor) }}
                <template v-if="item.early_bird_price_minor">
                  <br /><small class="quiet">早鳥 {{ money(item.early_bird_price_minor) }}{{ item.is_early_bird ? '（進行中）' : '' }}</small>
                </template>
              </template>
            </td>
            <td><Badge :value="item.status" /></td>
            <td>
              <div class="actions nowrap">
                <button v-if="item.status !== 'CANCELLED' && allowed('/admin/cohorts/' + item.id, 'PATCH')" type="button" class="secondary small" @click="openEditCohort(item)">編輯</button>
                <button v-if="allowed('/admin/cohorts/' + item.id + '/enrollments')" type="button" class="secondary small" @click="openEnrollments(item)">學員名單</button>
                <button v-if="item.status === 'OPEN' && allowed('/admin/cohorts/' + item.id + '/cancel', 'POST')" type="button" class="danger small" @click="cancelCohort(item)">流班取消</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <!-- 分頁 B：特別課管理 -->
  <section v-else class="panel stack">
    <div class="section-head">
      <h2>特別課列表</h2>
      <div class="actions">
        <button type="button" class="secondary small" :disabled="busy" @click="loadAll">重新整理</button>
        <button v-if="allowed('/admin/special-classes', 'POST')" type="button" class="primary small" :disabled="busy" @click="openSpecialModal">＋ 建立特別課</button>
      </div>
    </div>
    <Empty v-if="!specials.length && !busy" text="目前尚無特別課" />
    <div v-else class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>特別課標題／客座師資</th>
            <th>時間與教室</th>
            <th>已報／名額</th>
            <th>計費模式</th>
            <th>點數與原價／早鳥價</th>
            <th>狀態</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="sp in specials" :key="sp.id">
            <td>
              <strong>{{ sp.special_title }}</strong>
              <br />
              <small class="quiet">{{ sp.guest_teacher_name ? '客座：' + sp.guest_teacher_name + ' · ' : '' }}帶班：{{ sp.teacher_name }}</small>
            </td>
            <td>{{ dateTime(sp.starts_at) }}<br /><small class="quiet">{{ sp.room_name ?? '未指定教室' }}</small></td>
            <td>{{ sp.booked_count }} / {{ sp.capacity }}</td>
            <td><Badge :value="sp.pricing_mode" /></td>
            <td>
              <template v-if="sp.pricing_mode !== 'CASH_ONLY'">{{ points(sp.points_cost) }}</template>
              <template v-if="sp.direct_price_minor">
                <br v-if="sp.pricing_mode !== 'CASH_ONLY'" />
                直購 {{ money(sp.direct_price_minor) }}
                <template v-if="sp.early_bird_price_minor">
                  <br /><small class="quiet">早鳥 {{ money(sp.early_bird_price_minor) }}{{ sp.is_early_bird ? '（進行中）' : '' }}</small>
                </template>
              </template>
            </td>
            <td><Badge :value="sp.status" /></td>
            <td>
              <div class="actions nowrap">
                <button v-if="!['CANCELLED', 'COMPLETED'].includes(sp.status)" type="button" class="secondary small" @click="openEditSpecial(sp)">編輯</button>
                <button v-if="!['CANCELLED', 'COMPLETED'].includes(sp.status) && allowed('/admin/sessions/' + sp.id + '/cancel', 'POST')" type="button" class="danger small" @click="cancelSpecial(sp)">停課退點</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <!-- 建立期班 Modal -->
  <Modal v-if="cohortOpen" title="建立期班" :locked="cohortAction.busy.value" @close="cohortOpen = false">
    <form class="stack" @submit.prevent="cohortPreview ? createCohort() : previewCohort()">
      <div class="form-grid">
        <label class="full-width">期班名稱<input v-model="cohortForm.name" type="text" required :disabled="cohortAction.busy.value" placeholder="例如：春季核心皮拉提斯 4 週期班" /></label>
        <label class="full-width">期班簡介<span class="optional">選填</span><textarea v-model="cohortForm.description" rows="2" :disabled="cohortAction.busy.value"></textarea></label>
        <label>課程
          <select v-model="cohortForm.course_id" required :disabled="cohortAction.busy.value" @change="onCohortCourseChange">
            <option value="">請選擇課程</option>
            <option v-for="c in courses.filter(x => x.active !== false)" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </label>
        <label>授課老師
          <select v-model="cohortForm.scheduled_teacher_id" required :disabled="cohortAction.busy.value" @change="cohortPreview = undefined">
            <option value="">請選擇老師</option>
            <option v-for="t in teachers" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
        </label>
        <label>教室<span class="optional">選填</span>
          <select v-model="cohortForm.room_id" :disabled="cohortAction.busy.value" @change="cohortPreview = undefined">
            <option value="">未指定</option>
            <option v-for="r in activeRooms" :key="r.id" :value="r.id">{{ r.name }}（{{ r.capacity }} 席）</option>
          </select>
        </label>
        <label>名額上限<input v-model="cohortForm.capacity" type="number" min="1" required :disabled="cohortAction.busy.value" @input="cohortPreview = undefined" /></label>
        <label>最低開班人數<input v-model="cohortForm.min_students" type="number" min="0" :disabled="cohortAction.busy.value" /></label>
        <label>收費模式
          <select v-model="cohortForm.pricing_mode" :disabled="cohortAction.busy.value">
            <option value="HYBRID">點數或直購（HYBRID）</option>
            <option value="POINTS_ONLY">僅扣點（POINTS_ONLY）</option>
            <option value="CASH_ONLY">僅直購（CASH_ONLY）</option>
          </select>
        </label>
        <label>整期總點數（點）<input v-model="cohortForm.total_points" inputmode="decimal" required :disabled="cohortAction.busy.value" /></label>
        <label v-if="cohortForm.pricing_mode !== 'POINTS_ONLY'">直購原價（元）<input v-model="cohortForm.direct_price" inputmode="decimal" required :disabled="cohortAction.busy.value" /></label>
        <label v-if="cohortForm.pricing_mode !== 'POINTS_ONLY'">早鳥價（元）<span class="optional">選填</span><input v-model="cohortForm.early_bird_price" inputmode="decimal" :disabled="cohortAction.busy.value" /></label>
        <label v-if="cohortForm.pricing_mode !== 'POINTS_ONLY' && cohortForm.early_bird_price">早鳥截止時間（台北）<input v-model="cohortForm.early_bird_until" type="datetime-local" required :disabled="cohortAction.busy.value" /></label>
        <label class="full-width">每週上課星期
          <div class="chip-group">
            <button v-for="(label, day) in weekdayNames" :key="day" type="button" class="chip" :class="{ selected: cohortForm.weekdays.includes(day) }" @click="toggleCohortWeekday(day)">週{{ label }}</button>
          </div>
        </label>
        <label>開始時間（台北）<input v-model="cohortForm.start_time" type="time" required :disabled="cohortAction.busy.value" @input="cohortPreview = undefined" /></label>
        <label>時長（分鐘）<input v-model="cohortForm.duration_minutes" type="number" min="1" max="1440" required :disabled="cohortAction.busy.value" @input="cohortPreview = undefined" /></label>
        <label>開始日期<input v-model="cohortForm.start_date" type="date" required :disabled="cohortAction.busy.value" @input="cohortPreview = undefined" /></label>
        <label>結束日期<input v-model="cohortForm.end_date" type="date" required :disabled="cohortAction.busy.value" @input="cohortPreview = undefined" /></label>
        <label>報名截止時間（台北）<span class="optional">選填</span><input v-model="cohortForm.enrollment_deadline" type="datetime-local" :disabled="cohortAction.busy.value" /></label>
        <label>免費取消（課前小時）<input v-model="cohortForm.cancel_hours" type="number" min="0" max="720" :disabled="cohortAction.busy.value" /></label>
      </div>
      <label>每期可請假次數<input v-model.number="cohortForm.max_leave_count" type="number" min="0" max="50" required /></label>
      <label>補課有效天數<input v-model.number="cohortForm.makeup_valid_days" type="number" min="1" max="365" required /></label>
      <label>補課允許分類<input v-model="cohortForm.makeup_category" maxlength="80" placeholder="留白同課程分類" /></label>
      <label class="check-label"><input v-model="cohortForm.allow_drop_in" type="checkbox" :disabled="cohortAction.busy.value" /> 允許單堂插班（allow_drop_in）</label>

      <div v-if="cohortPreview" class="stack">
        <div class="metrics">
          <div><small class="quiet">候選堂數</small><strong>{{ cohortPreview.total_candidates }} 堂</strong></div>
          <div><small class="quiet">可排課堂數</small><strong>{{ cohortPreview.valid.length }} 堂</strong></div>
          <div><small class="quiet">衝突堂數</small><strong>{{ cohortPreview.conflicts.length }} 堂</strong></div>
        </div>
        <div v-if="cohortPreview.conflicts.length" class="message warning stack">
          <strong>衝突清單</strong>
          <ul class="allocation-list">
            <li v-for="c in cohortPreview.conflicts" :key="c.starts_at + c.reason" class="section-head">
              <span>{{ c.date }} · {{ dateTime(c.starts_at) }}</span>
              <Badge :value="c.reason" />
            </li>
          </ul>
        </div>
        <label>衝突處理策略
          <select v-model="cohortForm.conflict_policy" :disabled="cohortAction.busy.value">
            <option value="SKIP">略過衝突並建立期班（SKIP）</option>
            <option value="FAIL">有任一衝突即中止（FAIL）</option>
          </select>
        </label>
      </div>

      <Feedback :busy="cohortAction.busy.value" :error="cohortAction.error.value" />
      <div class="actions end">
        <button type="button" class="secondary" :disabled="cohortAction.busy.value" @click="cohortOpen = false">關閉</button>
        <button type="button" class="secondary" :disabled="cohortAction.busy.value" @click="previewCohort">預覽排課與衝突檢查</button>
        <button v-if="cohortPreview" type="submit" class="primary" :disabled="cohortAction.busy.value || !cohortPreview.valid.length">確認建立期班（{{ cohortPreview.valid.length }} 堂）</button>
      </div>
    </form>
  </Modal>

  <!-- 期班學員名單與退班 Modal -->
  <Modal v-if="rosterCohort" :title="'期班學員名單 — ' + rosterCohort.name" @close="rosterCohort = undefined">
    <CohortLeaves :cohort-id="rosterCohort.id" />
    <Feedback :busy="rosterAction.busy.value" :error="rosterAction.error.value" />
    <Empty v-if="!enrollments.length && !rosterAction.busy.value" text="目前尚無學員報名此期班" />
    <div v-else class="table-scroll">
      <table>
        <thead><tr><th>學員</th><th>付款方式</th><th>點數／金額</th><th>狀態</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="enr in enrollments" :key="enr.id">
            <td><strong>{{ enr.student_name }}</strong><br /><small class="quiet">{{ enr.email }}</small></td>
            <td>{{ statusLabel(enr.payment_mode) }}</td>
            <td>{{ points(enr.points_charged) }}<br /><small class="quiet">{{ money(enr.value_charged_minor) }}</small></td>
            <td><Badge :value="enr.status" /></td>
            <td>
              <button v-if="enr.status === 'ENROLLED' && allowed('/admin/cohorts/' + rosterCohort.id + '/withdraw', 'POST')" type="button" class="danger small" @click="withdrawWithStudent(rosterCohort, enr)">中途退班</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="actions end"><button type="button" class="secondary" @click="rosterCohort = undefined">關閉</button></div>
  </Modal>

  <!-- 建立特別課 Modal -->
  <Modal v-if="specialOpen" title="建立特別課" :locked="specialAction.busy.value" @close="specialOpen = false">
    <form class="stack" @submit.prevent="createSpecial">
      <div class="form-grid">
        <label class="full-width">特別課標題<input v-model="specialForm.special_title" type="text" required :disabled="specialAction.busy.value" placeholder="例如：客座大師肌筋膜放鬆工作坊" /></label>
        <label class="full-width">特別課簡介<span class="optional">選填</span><textarea v-model="specialForm.special_description" rows="2" :disabled="specialAction.busy.value"></textarea></label>
        <label>客座師資姓名<span class="optional">選填</span><input v-model="specialForm.guest_teacher_name" type="text" :disabled="specialAction.busy.value" /></label>
        <label>對應課程
          <select v-model="specialForm.course_id" required :disabled="specialAction.busy.value">
            <option value="">請選擇課程</option>
            <option v-for="c in courses.filter(x => x.active !== false)" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </label>
        <label>帶班老師
          <select v-model="specialForm.scheduled_teacher_id" required :disabled="specialAction.busy.value">
            <option value="">請選擇老師</option>
            <option v-for="t in teachers" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
        </label>
        <label>教室<span class="optional">選填</span>
          <select v-model="specialForm.room_id" :disabled="specialAction.busy.value">
            <option value="">未指定</option>
            <option v-for="r in activeRooms" :key="r.id" :value="r.id">{{ r.name }}（{{ r.capacity }} 席）</option>
          </select>
        </label>
        <label>上課日期<input v-model="specialForm.date" type="date" required :disabled="specialAction.busy.value" /></label>
        <label>開始時間（台北）<input v-model="specialForm.start_time" type="time" required :disabled="specialAction.busy.value" /></label>
        <label>時長（分鐘）<input v-model="specialForm.duration_minutes" type="number" min="1" max="1440" required :disabled="specialAction.busy.value" /></label>
        <label>名額上限<input v-model="specialForm.capacity" type="number" min="1" required :disabled="specialAction.busy.value" /></label>
        <label>計費模式
          <select v-model="specialForm.pricing_mode" :disabled="specialAction.busy.value">
            <option value="HYBRID">點數或直購（HYBRID）</option>
            <option value="CASH_ONLY">專屬直購（CASH_ONLY）</option>
            <option value="POINTS_ONLY">僅扣點（POINTS_ONLY）</option>
          </select>
        </label>
        <label v-if="specialForm.pricing_mode !== 'CASH_ONLY'">點數覆寫（點）<span class="optional">選填</span><input v-model="specialForm.points_cost_override" inputmode="decimal" :disabled="specialAction.busy.value" /></label>
        <label v-if="specialForm.pricing_mode !== 'POINTS_ONLY'">直購原價（元）<input v-model="specialForm.direct_price" inputmode="decimal" required :disabled="specialAction.busy.value" /></label>
        <label v-if="specialForm.pricing_mode !== 'POINTS_ONLY'">早鳥價（元）<span class="optional">選填</span><input v-model="specialForm.early_bird_price" inputmode="decimal" :disabled="specialAction.busy.value" /></label>
        <label v-if="specialForm.pricing_mode !== 'POINTS_ONLY' && specialForm.early_bird_price">早鳥截止時間（台北）<input v-model="specialForm.early_bird_until" type="datetime-local" required :disabled="specialAction.busy.value" /></label>
        <label>免費取消（課前小時）<input v-model="specialForm.cancel_hours" type="number" min="0" max="720" :disabled="specialAction.busy.value" /></label>
        <label>開班最低人數<span class="optional">選填</span><input v-model="specialForm.min_attendees" type="number" min="0" :disabled="specialAction.busy.value" /></label>
        <label>自動停課模式<span class="optional">選填</span>
          <select v-model="specialForm.auto_cancel_mode" :disabled="specialAction.busy.value">
            <option value="">沿用課程</option>
            <option value="NONE">不自動停課</option>
            <option value="HOURS_BEFORE">開課前 N 小時</option>
            <option value="FIXED_TIME">固定時段</option>
          </select>
        </label>
        <label v-if="specialForm.auto_cancel_mode === 'HOURS_BEFORE'">開課前幾小時<input v-model="specialForm.auto_cancel_hours" type="number" min="1" :disabled="specialAction.busy.value" /></label>
        <label v-if="specialForm.auto_cancel_mode === 'FIXED_TIME'">提前天數（0–30）<input v-model="specialForm.auto_cancel_days_before" type="number" min="0" max="30" :disabled="specialAction.busy.value" /></label>
        <label v-if="specialForm.auto_cancel_mode === 'FIXED_TIME'">固定檢核時間（台北）<input v-model="specialForm.auto_cancel_minute" type="time" :disabled="specialAction.busy.value" /></label>
      </div>
      <Feedback :busy="specialAction.busy.value" :error="specialAction.error.value" />
      <div class="actions end">
        <button type="button" class="secondary" :disabled="specialAction.busy.value" @click="specialOpen = false">關閉</button>
        <button type="submit" class="primary" :disabled="specialAction.busy.value">確認建立特別課</button>
      </div>
    </form>
  </Modal>

  <Modal v-if="editCohortTarget" title="編輯期班設定" :locked="editCohortAction.busy.value" @close="editCohortTarget = undefined">
    <form class="stack" @submit.prevent="saveEditCohort">
      <label>期班名稱<input v-model="editCohortForm.name" type="text" required :disabled="editCohortAction.busy.value" /></label>
      <label>簡介<textarea v-model="editCohortForm.description" rows="3" :disabled="editCohortAction.busy.value"></textarea></label>
      <div class="form-grid">
        <label>報名截止時間（台北）<span class="optional">選填</span><input v-model="editCohortForm.enrollment_deadline" type="datetime-local" :disabled="editCohortAction.busy.value" /></label>
        <label>招生狀態
          <select v-model="editCohortForm.status" :disabled="editCohortAction.busy.value">
            <option value="OPEN">開放報名（OPEN）</option>
            <option value="CLOSED">暫停招生（CLOSED）</option>
          </select>
        </label>
      </div>
      <label>每期可請假次數<input v-model.number="editCohortForm.max_leave_count" type="number" min="0" max="50" required /></label>
      <label>補課有效天數<input v-model.number="editCohortForm.makeup_valid_days" type="number" min="1" max="365" required /></label>
      <label>補課允許分類<input v-model="editCohortForm.makeup_category" maxlength="80" placeholder="留白同課程分類" /></label>
      <label class="check-label"><input v-model="editCohortForm.allow_drop_in" type="checkbox" :disabled="editCohortAction.busy.value" /> 允許單堂插班（allow_drop_in）</label>
      <Feedback :busy="editCohortAction.busy.value" :error="editCohortAction.error.value" />
      <div class="actions end">
        <button type="button" class="secondary" :disabled="editCohortAction.busy.value" @click="editCohortTarget = undefined">取消</button>
        <button type="submit" class="primary" :disabled="editCohortAction.busy.value">儲存變更</button>
      </div>
    </form>
  </Modal>

  <Modal v-if="editSpecialTarget" title="編輯特別課資訊" :locked="editSpecialAction.busy.value" @close="editSpecialTarget = undefined">
    <form class="stack" @submit.prevent="saveEditSpecial">
      <label>特別課標題<input v-model="editSpecialForm.special_title" type="text" required :disabled="editSpecialAction.busy.value" /></label>
      <label>簡介<textarea v-model="editSpecialForm.special_description" rows="3" :disabled="editSpecialAction.busy.value"></textarea></label>
      <div class="form-grid">
        <label>客座師資姓名<span class="optional">選填</span><input v-model="editSpecialForm.guest_teacher_name" type="text" :disabled="editSpecialAction.busy.value" /></label>
        <label>免費取消（課前小時）<input v-model="editSpecialForm.cancel_hours" type="number" min="0" max="720" required :disabled="editSpecialAction.busy.value" /></label>
      </div>
      <Feedback :busy="editSpecialAction.busy.value" :error="editSpecialAction.error.value" />
      <div class="actions end">
        <button type="button" class="secondary" :disabled="editSpecialAction.busy.value" @click="editSpecialTarget = undefined">取消</button>
        <button type="submit" class="primary" :disabled="editSpecialAction.busy.value">儲存變更</button>
      </div>
    </form>
  </Modal>

  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
