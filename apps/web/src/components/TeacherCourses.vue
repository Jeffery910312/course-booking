<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { onMounted, ref } from 'vue'
import { get, write } from '../api/client'
import type { Row } from '../api/types'
import { useCommand } from '../lib/commands'
import { options, select } from '../lib/forms'
import { useAction } from '../lib/state'
import Command from './Command.vue'
import DataTable from './DataTable.vue'
import Feedback from './Feedback.vue'
const props = defineProps<{ teachers: Row[]; courses: Row[] }>()
const rows = ref<Row[]>([])
const action = useAction()
const { command, confirm } = useCommand()
async function load() { rows.value = await get<Row[]>('/admin/teacher-courses') }
onMounted(() => action.run(load))
function add() {
  confirm({ title: '新增一對一師資配對', fields: [
    select('teacher_id', '老師', options(props.teachers.filter(item => item.active !== false))),
    select('course_id', '一對一課程', options(props.courses.filter(item => item.type === 'ONE_ON_ONE' && item.active !== false))),
  ], button: '建立配對' }, async body => { await write('/admin/teacher-courses', body); await action.run(load) })
}
function remove(row: Row) {
  confirm({ title: '移除一對一師資配對', description: row.teacher_name + ' · ' + row.course_name, button: '移除配對', destructive: true }, async () => {
    await write('/admin/teacher-courses/' + row.id, {}, 'DELETE')
    await action.run(load)
  })
}
</script>
<template>
  <section class="panel stack">
    <div class="section-head"><h2>一對一師資可授課程</h2><button class="primary small" @click="add">新增配對</button></div>
    <Feedback :busy="action.busy.value" :error="action.error.value" />
    <DataTable searchable :rows="rows.filter(row => row.course_type === 'ONE_ON_ONE')" :columns="{ teacher_name: '老師', course_name: '課程', duration_minutes: '分鐘', points_cost: '點數' }">
      <template #actions="{ row }"><RouterLink class="button secondary small" :to="{ path: '/explore', query: { tab: 'appointments', course_id: String((row as Row).course_id) } }">公開時段連結</RouterLink><button class="danger small" @click="remove(row as Row)">移除</button></template>
    </DataTable>
  </section>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
