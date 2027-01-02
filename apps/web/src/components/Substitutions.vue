<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { get, write } from '../api/client'
import type { Instructor } from '../api/types'
import { useAction, user } from '../lib/state'
import { dateTime } from '../lib/format'
import Modal from './Modal.vue'
import Feedback from './Feedback.vue'

interface Request {
  id:string; session_id:string; course_name:string; session_starts_at:string
  requester_teacher_name:string; requester_teacher_id:string; reason:string
  proposed_teacher_name?:string; proposed_teacher_id?:string; assigned_teacher_name?:string
  status:'PENDING'|'APPROVED'|'REJECTED'|'CANCELLED'; review_note?:string
}
const props = defineProps<{admin?:boolean}>()
const emit = defineEmits<{changed:[]}>()
const base = (props.admin ? '/admin' : '/teachers/me') + '/substitute-requests'
const requests = ref<Request[]>([])
const pending = computed(() => requests.value.filter(r => r.status === 'PENDING').length)
const status = { PENDING:'待審核', APPROVED:'已核准', REJECTED:'已拒絕', CANCELLED:'已撤回' }
const sessionId = ref('')
const review = ref<Request>()
const teachers = ref<(Instructor & {active?:boolean})[]>([])
const selected = ref('')
const reason = ref('')
const expanded = ref(false)
const {busy,error,notice,run} = useAction()
async function load() {
  requests.value = await get<Request[]>(base)
}
function open(id:string, request?:Request) {
  if (busy.value) return
  sessionId.value = id
  review.value = request
  selected.value = reason.value = ''
  teachers.value = []
  return run(async () => {
    const list = await get<typeof teachers.value>(props.admin ? '/admin/teachers' : '/teachers/me/sessions/' + id + '/substitute-candidates')
    teachers.value = list.filter(t => t.active !== false && t.id !== request?.requester_teacher_id)
    if (teachers.value.some(t => t.id === request?.proposed_teacher_id)) selected.value = request!.proposed_teacher_id!
  })
}
defineExpose({open})
function save(decision?:'APPROVE'|'REJECT') {
  return run(async () => {
    if (review.value) {
      await write(base + '/' + review.value.id + '/review', {
        decision, review_note:reason.value.trim(), assigned_teacher_id:decision === 'APPROVE' ? selected.value : undefined
      })
      emit('changed')
    } else {
      await write(base, {session_id:sessionId.value, proposed_teacher_id:selected.value || undefined, reason:reason.value.trim()})
    }
    sessionId.value = ''
    expanded.value = true
    await load()
  }, props.admin ? '已完成代課審核' : '代課申請已送出')
}
function withdraw(id:string) {
  return run(async () => {
    await write(base + '/' + id, {}, 'DELETE')
    await load()
  }, '已撤回申請')
}
onMounted(() => run(load))
</script>
<template>
  <details class="panel" :open="expanded" @toggle="expanded = ($event.target as HTMLDetailsElement).open">
    <summary>{{ admin ? '代課申請審核' : '我的代課申請' }} <span class="badge" :class="{warning:pending}">待審 {{ pending }}</span></summary>
    <div class="stack">
      <small v-if="!requests.length">尚無申請</small>
      <article v-for="r in requests" :key="r.id" class="panel stack">
        <div class="section-head"><strong>{{ r.course_name }} · {{ dateTime(r.session_starts_at) }}</strong><span class="badge">{{ status[r.status] }}</span></div>
        <p>原授課老師 {{ r.requester_teacher_name }} · 建議 {{ r.proposed_teacher_name || '未指定' }}</p>
        <p class="wrap">事由：{{ r.reason }}</p>
        <p v-if="r.assigned_teacher_name">接班老師 {{ r.assigned_teacher_name }}</p>
        <p v-if="r.review_note">備註：{{ r.review_note }}</p>
        <template v-if="r.status === 'PENDING'">
          <button v-if="admin" class="secondary" :disabled="busy" @click="open(r.session_id,r)">審核代課</button>
          <button v-else-if="r.requester_teacher_id === user?.teacher_id" class="danger" :disabled="busy" @click="withdraw(r.id)">撤回申請</button>
        </template>
      </article>
    </div>
  </details>
  <Feedback v-if="!sessionId" :error="error" :notice="notice" />
  <Modal v-if="sessionId" :locked="busy" :title="admin ? '審核代課' : '申請代課'" @close="sessionId = error = ''">
    <p v-if="review">{{ review.requester_teacher_name }} · {{ review.course_name }} · {{ dateTime(review.session_starts_at) }}</p>
    <label>{{ admin ? '接班老師' : '建議代課老師（選填）' }}
      <select v-model="selected"><option value="">未指定</option><option v-for="t in teachers" :key="t.id" :value="t.id">{{ t.real_name || t.name }}</option></select>
    </label>
    <label>{{ admin ? '審核備註（拒絕時必填）' : '申請事由（必填）' }}<textarea v-model="reason" maxlength="500"></textarea></label>
    <Feedback :busy="busy" :error="error" />
    <div v-if="admin" class="actions end">
      <button class="danger" :disabled="busy || !reason.trim()" @click="save('REJECT')">拒絕</button>
      <button class="primary" :disabled="busy || !selected" @click="save('APPROVE')">核准代課</button>
    </div>
    <button v-else class="primary" :disabled="busy || !reason.trim()" @click="save()">送出代課申請</button>
  </Modal>
</template>
