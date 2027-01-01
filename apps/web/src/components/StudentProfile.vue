<script setup lang="ts">
import PersonLabel from './PersonLabel.vue'
import { onMounted, ref } from 'vue'
import { get, write } from '../api/client'
import type { Row } from '../api/types'
import Command from './Command.vue'
import DataTable from './DataTable.vue'
import FreezeHistory from './FreezeHistory.vue'
import Feedback from './Feedback.vue'
import Modal from './Modal.vue'
import { dateTime, points } from '../lib/format'
import { textField, type Field } from '../lib/forms'
import { useCommand } from '../lib/commands'
import { allowed, useAction } from '../lib/state'

const props = defineProps<{ id: string }>()
defineEmits<{ close: [] }>()
type Profile = { waiver?: { signed: boolean; current_version: number | null; signed_version: number | null; agreed_at: string | null }; student: Row; dependents: Row[]; cards: Row[]; bookings: Row[]; orders: Row[]; cohort_enrollments: Row[]; points_summary: { balance_points: string; reserved_points: string } }
const profile = ref<Profile>()
const freezeCardId = ref('')
const tab = ref('basic')
const tabs = { basic: '基本與安全備註', dependents: '家屬聯絡人', cards: '課卡', bookings: '最近預約', orders: '訂單', cohort_enrollments: '期班報名' } as const
const columns = {
  cards: { plan_name: '課卡', status: '狀態', balance_points: '剩餘點數', reserved_points: '保留點數', expires_at: '到期' },
  bookings: { course_name: '課程', teacher_name: '老師', starts_at: '上課時間', status: '狀態', points_charged: '點數' },
  orders: { plan_name: '方案', status: '狀態', created_at: '建立時間' },
  cohort_enrollments: { cohort_name: '期班', status: '狀態', points_charged: '點數', created_at: '報名時間' },
}
const load = useAction()
const { command, confirm } = useCommand()
const notes: Field = { key: 'notes', label: '備註', type: 'textarea', optional: true, maxlength: 4000 }
const base = '/admin/students/' + props.id
function refresh() {
  return load.run(async () => { profile.value = await get<Profile>(base + '/profile') })
}
function add() {
  confirm({ title: '新增家屬聯絡人', fields: [textField('name', '姓名'), textField('relationship', '關係', true), notes], button: '新增' }, async body => {
    await write(base + '/dependents', body)
    await refresh()
  })
}
function remove(row: Row) {
  confirm({ title: '刪除家屬聯絡人', description: '確定移除 ' + row.name + '？', button: '刪除', destructive: true }, async () => {
    await write('/admin/dependents/' + row.id, {}, 'DELETE')
    await refresh()
  })
}
onMounted(refresh)
</script>

<template>
  <Modal title="360° 學員檔案" @close="$emit('close')">
    <Feedback :busy="load.busy.value" :error="load.error.value" />
    <template v-if="profile">
      <PersonLabel :person="profile.student" :name="String(profile.student.name)" size="md" />
      <div class="tabs"><button v-for="(label, key) in tabs" :key="key" type="button" :class="{ active: tab === key }" @click="tab = key">{{ label }}</button></div>
      <dl v-if="tab === 'basic'" class="details">
        <dt>會員編號</dt><dd>{{ profile.student.member_no || '—' }}</dd><dt>電子郵件</dt><dd>{{ profile.student.email }}</dd><dt>電話</dt><dd>{{ profile.student.phone || '—' }}</dd>
        <template v-if="profile.waiver">
          <dt>安全與健康切結書</dt><dd><span class="badge" :class="profile.waiver.signed ? 'good' : 'warning'">{{ profile.waiver.signed ? '已簽署 v' + profile.waiver.signed_version : '尚未簽署最新版' }}</span><small v-if="profile.waiver.agreed_at"> · {{ dateTime(profile.waiver.agreed_at) }}</small></dd>
        </template>
        <dt>可用／保留點數</dt><dd>{{ points(profile.points_summary.balance_points) }}／{{ points(profile.points_summary.reserved_points) }}</dd>
        <template v-if="'health_note' in profile.student">
          <dt>傷病／教學注意事項</dt><dd class="wrap">{{ profile.student.health_note || '—' }}</dd><dt>內部營運備註</dt><dd class="wrap">{{ profile.student.admin_note || '—' }}</dd>
          <dt>緊急聯絡人</dt><dd>{{ profile.student.emergency_contact_name || '—' }} · {{ profile.student.emergency_contact_phone || '—' }}</dd>
          <dt>生日</dt><dd>{{ profile.student.birth_date || '—' }}</dd><dt>標籤</dt><dd>{{ Array.isArray(profile.student.tags) ? profile.student.tags.join('、') : '—' }}</dd>
        </template>
      </dl>
      <section v-else-if="tab === 'dependents'" class="stack">
        <div v-if="allowed(base + '/dependents', 'POST')"><button class="primary small" @click="add">新增家屬聯絡人</button></div>
        <DataTable :rows="profile.dependents" :columns="{ name: '姓名', relationship: '關係', ...('health_note' in profile.student ? { notes: '備註' } : {}) }">
          <template #actions="{ row }"><button v-if="allowed('/admin/dependents/' + (row as Row).id, 'DELETE')" class="danger small" @click="remove(row as Row)">移除</button></template>
        </DataTable>
      </section>
      <DataTable v-else :rows="profile[tab as keyof typeof columns]" :columns="{ ...columns[tab as keyof typeof columns], ...(tab === 'orders' && allowed('/admin/orders') ? { total_minor: '實付金額' } : {}) }" searchable>
        <template v-if="tab === 'cards'" #actions="{ row }">
          <button v-if="allowed('/admin/cards/' + (row as Row).id + '/freezes')" type="button" class="secondary small" @click="freezeCardId = (row as Row).id">凍結歷程</button>
        </template>
      </DataTable>
    </template>
  </Modal>
  <FreezeHistory v-if="freezeCardId" :card-id="freezeCardId" @close="freezeCardId = ''" />
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
