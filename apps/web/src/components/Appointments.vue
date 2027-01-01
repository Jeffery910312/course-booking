<script setup lang="ts">
import PersonLabel from './PersonLabel.vue'
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { get, write } from '../api/client'
import type { Instructor, AppointmentSlot, AppointmentSlots } from '../api/types'
import { dateTime, points, today } from '../lib/format'
import { dayParts, taipeiDay } from '../lib/calendar'
import { useAction, useLatestRequest, user } from '../lib/state'
import Empty from './Empty.vue'
import Feedback from './Feedback.vue'
import Modal from './Modal.vue'

const props = defineProps<{ publicView?: boolean }>()
const emit = defineEmits<{ booked: [] }>()
const route = useRoute()
type Course = { id: string; name: string; type: string }
const teachers = ref<Instructor[]>([])
const teacherMap = computed(() => new Map(teachers.value.map(item => [item.id, item])))
const courses = ref<Course[]>([])
const fromQuery = (key: string) => typeof route.query[key] === 'string' ? route.query[key] as string : ''
const isId = (value: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const { year, month, date } = dayParts(taipeiDay() + 1)
const tomorrow = [String(year), String(month).padStart(2, '0'), String(date).padStart(2, '0')].join('-')
const course = ref(isId(fromQuery('course_id')) ? fromQuery('course_id') : '')
const teacher = ref(isId(fromQuery('teacher_id')) ? fromQuery('teacher_id') : '')
const day = ref(/^\d{4}-\d{2}-\d{2}$/.test(fromQuery('date')) && fromQuery('date') >= today() ? fromQuery('date') : tomorrow)
const show = ref<AppointmentSlots>()
const selected = ref<AppointmentSlot>()
const room = ref('')
const setup = useAction()
const lookup = useLatestRequest<AppointmentSlots>()
const booking = useAction()
const booked = ref(false)
const chosenDate = computed(() => show.value?.date === day.value ? show.value : undefined)
const selectionQuery = computed(() => ({ tab: 'appointments', course_id: course.value, date: day.value, ...(teacher.value ? { teacher_id: teacher.value } : {}) }))
const destination = computed(() => ({ path: '/student/find', query: selectionQuery.value }))
const login = computed(() => ({
  path: '/login', query: { redirect: '/student/find?' + new URLSearchParams(selectionQuery.value).toString() },
}))
function refresh() {
  show.value = undefined
  if (!course.value || !day.value || day.value < today()) { lookup.reset(); return }
  const params = new URLSearchParams({ course_id: course.value, date: day.value, ...(teacher.value ? { teacher_id: teacher.value } : {}) })
  const path = (props.publicView ? '/public' : '') + '/appointments/slots?'
  return lookup.load(() => get<AppointmentSlots>(path + params), value => { show.value = value })
}
watch([course, teacher, day], () => { booked.value = false; void refresh() })
onMounted(() => setup.run(async () => {
  const [options, instructors] = await Promise.all([
    props.publicView
      ? get<Course[]>('/public/appointments/courses')
      : get<Course[]>('/courses').then(rows => rows.filter(item => item.type === 'ONE_ON_ONE')),
    get<Instructor[]>('/public/teachers'),
  ])
  courses.value = options
  teachers.value = instructors
  if (!course.value && options.length) course.value = options[0].id
  else await refresh()
}))
function open(slot: AppointmentSlot) {
  selected.value = slot
  room.value = ''
  booking.error.value = ''
}
function book() {
  const slot = selected.value
  if (!slot) return
  return booking.run(async () => {
    await write('/appointments/book', { course_id: course.value, teacher_id: slot.teacher_id, starts_at: slot.starts_at, room_id: room.value || null })
    selected.value = undefined
    booked.value = true
    emit('booked')
    await refresh()
  })
}
</script>

<template>
  <section class="panel stack">
    <h2>一對一私教預約</h2>
    <Feedback :busy="setup.busy.value || lookup.busy.value" :error="setup.error.value || lookup.error.value" />
    <p v-if="booked" class="message success" role="status">私教預約成功，已更新課卡點數與我的預約。 <RouterLink to="/student/bookings">查看預約</RouterLink></p>
    <div v-if="course || courses.length" class="form-grid">
      <label v-if="courses.length">私教課程<select v-model="course"><option v-if="course && !courses.some(item => item.id === course)" :value="course">{{ chosenDate?.course.name || '連結指定課程' }}</option><option v-for="item in courses" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
      <p v-else-if="chosenDate"><strong>{{ chosenDate.course.name }}</strong></p>
      <label>日期（台北）<input v-model="day" type="date" :min="today()" required /></label>
      <label>老師（選填）<select v-model="teacher"><option value="">所有老師</option><option v-for="item in teachers" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
    </div>
    <div v-if="!publicView && course"><RouterLink class="button secondary small" :to="{ path: '/explore', query: selectionQuery }">開啟可分享的公開時段連結</RouterLink></div>
    <div v-if="chosenDate?.slots.length" class="card-grid">
      <article v-for="slot in chosenDate.slots" :key="slot.teacher_id + slot.starts_at" class="panel stack">
        <strong>{{ dateTime(slot.starts_at) }} – {{ dateTime(slot.ends_at) }}</strong>
        <PersonLabel :person="teacherMap.get(slot.teacher_id)" :name="slot.teacher_name" /><p>{{ points(slot.points_cost) }}</p><p v-if="slot.teacher_specialties" class="quiet">{{ slot.teacher_specialties }}</p>
        <p class="quiet">{{ slot.available_rooms.length ? '可用教室 · ' + slot.available_rooms.map(item => item.name).join('、') : '可不指定教室' }}</p>
        <div><RouterLink v-if="publicView" class="button primary small" :to="user?.roles.includes('STUDENT') ? destination : login">預約此時段</RouterLink><button v-else type="button" class="primary small" @click="open(slot)">選擇時段</button></div>
      </article>
    </div>
    <Empty v-else-if="chosenDate" text="此日期目前沒有符合條件的時段。" />
    <div v-else-if="!course && !setup.busy.value && !setup.error.value" class="stack">
      <p>{{ publicView ? '請開啟教室提供的私教課程連結，或登入查看可預約課程。' : '目前沒有開放的一對一課程。' }}</p>
      <RouterLink v-if="publicView" class="button secondary" :to="user?.roles.includes('STUDENT') ? destination : login">查看私教課程</RouterLink>
    </div>
  </section>
  <Modal v-if="selected" title="確認私教預約" :locked="booking.busy.value" @close="selected = undefined">
    <form class="stack" @submit.prevent="book">
      <PersonLabel :person="teacherMap.get(selected.teacher_id)" :name="selected.teacher_name" /><p>{{ dateTime(selected.starts_at) }} · {{ points(selected.points_cost) }}</p>
      <label v-if="selected.available_rooms.length">教室<select v-model="room"><option value="">自動指派</option><option v-for="item in selected.available_rooms" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
      <Feedback :busy="booking.busy.value" :error="booking.error.value" />
      <div><button type="submit" class="primary" :disabled="booking.busy.value">確認預約並扣點</button></div>
    </form>
  </Modal>
</template>
