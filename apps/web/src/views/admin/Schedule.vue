<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { get } from '../../api/client'
import type { Row } from '../../api/types'
import Command from '../../components/Command.vue'
import Feedback from '../../components/Feedback.vue'
import ResourceEditor from '../../components/ResourceEditor.vue'
import { useCommand } from '../../lib/commands'
import { dateTimeField, decimal, integer, option, options, reason, select, textField, type Field } from '../../lib/forms'
import { useAction } from '../../lib/state'

const sections = [
  { key: 'sessions', label: '開課場次' }, { key: 'courses', label: '課程' }, { key: 'rooms', label: '教室' },
  { key: 'availability', label: '老師排班' }, { key: 'time-offs', label: '老師請假' }, { key: 'price-rules', label: '個別點數規則' },
]
const tab = ref('sessions')
const teachers = ref<Row[]>([])
const courses = ref<Row[]>([])
const rooms = ref<Row[]>([])
const { busy, error, notice, run } = useAction()
const { command, post } = useCommand()
function reloadOptions() {
  return run(async () => {
    const jobs = [
      get<Row[]>('/admin/teachers').then(value => { teachers.value = value }),
      get<Row[]>('/admin/courses').then(value => { courses.value = value }),
      get<Row[]>('/admin/rooms').then(value => { rooms.value = value }),
    ]
    const failed = (await Promise.allSettled(jobs)).find(result => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  })
}
onMounted(reloadOptions)
const configs = computed<Record<string, { fields: Field[]; columns: Record<string, string> }>>(() => {
  const teacher = select('teacher_id', '老師', options(teachers.value))
  const starts = dateTimeField('starts_at', '開始時間（台北）')
  const ends = dateTimeField('ends_at', '結束時間（台北）')
  const capacity = integer('capacity', '容量', 1)
  const cost = decimal('points_cost', '點數（點）')
  return {
    courses: {
      fields: [textField('name', '名稱'), textField('category', '分類'), select('type', '課程類型', [option('GROUP', '團體課'), option('ONE_ON_ONE', '一對一'), option('WORKSHOP', '工作坊')]), integer('duration_minutes', '時長（分鐘）', 1), { ...capacity, hint: '一對一課程容量為 1。' }, cost],
      columns: { name: '名稱', category: '分類', type: '類型', duration_minutes: '分鐘', capacity: '容量', points_cost: '點數', active: '啟用' },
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
      fields: [select('course_id', '課程', options(courses.value)), select('scheduled_teacher_id', '原排課老師', options(teachers.value)), select('room_id', '教室', options(rooms.value), true), starts, ends, capacity, decimal('points_cost_override', '覆寫點數（點）', true), { ...integer('cancel_hours', '免費取消（課前小時）'), optional: true, hint: '未填時預設 12 小時。' }],
      columns: { name: '課程', starts_at: '開始', ends_at: '結束', scheduled_teacher_id: '原排老師', actual_teacher_id: '實際老師', capacity: '容量', booked_count: '已預約', points_cost: '點數', status: '狀態' },
    },
  }
})
function changeTab(key: string) {
  tab.value = key
  if (key === 'sessions' || key === 'price-rules') void reloadOptions()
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
</script>

<template>
  <div class="tabs"><button v-for="item in sections" :key="item.key" type="button" :class="{ active: tab === item.key }" @click="changeTab(item.key)">{{ item.label }}</button></div>
  <Feedback :busy="busy" :error="error" :notice="notice" />
  <ResourceEditor :key="tab" :title="sections.find(item => item.key === tab)?.label ?? ''" :path="'/admin/' + tab" :fields="configs[tab].fields" :columns="configs[tab].columns" :removable="tab !== 'sessions'" :removal-text="tab === 'price-rules' ? '刪除' : '停用'">
    <template #actions="{ row, refresh }">
      <template v-if="tab === 'sessions' && row.status !== 'CANCELLED' && row.status !== 'COMPLETED'">
        <button class="secondary small" @click="substitute(row, refresh)">指派代課</button><button class="danger small" @click="cancel(row, refresh)">停課退點</button>
      </template>
    </template>
  </ResourceEditor>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
