<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { get, write } from '../api/client'
import type { Booking, Session, PersonIdentity } from '../api/types'
import { bookingState, useBookingClock } from '../lib/bookingWindow'
import { remainingSeats } from '../lib/calendar'
import { dateTime, points } from '../lib/format'
import { useAction } from '../lib/state'
import Feedback from './Feedback.vue'
import Modal from './Modal.vue'
import PersonLabel from './PersonLabel.vue'

interface Leave extends PersonIdentity {
  id:string; student_name?:string; cohort_name:string; original_starts_at:string
  points_released:string; makeup_category:string|null; makeup_expires_at:string
  status:'APPROVED'|'REDEEMED'|'EXPIRED'; reason:string
}
const props = defineProps<{ cohortId?:string; sessions?:Session[]; bookings?:Booking[] }>()
const emit = defineEmits<{changed:[]}>()
const list = ref<Leave[]>([])
const current = ref<Leave>()
const now = useBookingClock()
const {busy,error,notice,run} = useAction()
const expired = (item:Leave) => item.status === 'EXPIRED' || Date.parse(item.makeup_expires_at) < now.value
const eligible = computed(() => {
  const item = current.value
  if (!item) return []
  return (props.sessions ?? []).filter(s => s.status === 'PUBLISHED' && (!s.session_kind || s.session_kind === 'REGULAR')
    && !s.cohort_id && s.pricing_mode !== 'CASH_ONLY' && remainingSeats(s) > 0
    && Date.parse(s.starts_at) > now.value && Date.parse(s.starts_at) <= Date.parse(item.makeup_expires_at)
    && bookingState(s, now.value) === 'open'
    && (!item.makeup_category || (s.category ?? s.course_category) === item.makeup_category)
    && !props.bookings?.some(b => b.session_id === s.id && b.status === 'CONFIRMED'))
})
async function load() {
  list.value = await get<Leave[]>(props.cohortId ? '/admin/cohorts/' + props.cohortId + '/leaves' : '/me/cohort-leaves')
}
function book(item:Leave, session:Session) {
  return run(async () => {
    await write('/me/cohort-leaves/' + item.id + '/book-makeup', {session_id:session.id})
    item.status = 'REDEEMED'
    current.value = undefined
    emit('changed')
    notice.value = '補課預約成功，請至即將上課查看。'
    await load()
  })
}
onMounted(() => run(load))
</script>

<template>
  <section class="panel stack">
    <h2>{{ cohortId ? '請假與補課名單' : '我的補課權益' }}</h2>
    <Feedback v-if="!current" :error="error" :notice="notice" :busy="busy" />
    <small v-if="!busy && !list.length && !error">目前沒有請假紀錄</small>
    <article v-for="item in list" :key="item.id" class="stack">
      <PersonLabel v-if="cohortId" :person="item" :name="item.real_name || item.student_name || ''" />
      <div class="section-head"><strong>{{ item.cohort_name }}</strong>
        <span class="badge">{{ item.status === 'REDEEMED' ? '已使用' : expired(item) ? '已過期' : '可用' }}</span>
      </div>
      <p>原場次 {{ dateTime(item.original_starts_at) }} · 釋出 {{ points(item.points_released) }}</p>
      <p>{{ item.makeup_category || '不限分類' }} · 補課截止 {{ dateTime(item.makeup_expires_at) }}</p>
      <p v-if="cohortId && item.reason">{{ item.reason }}</p>
      <button v-if="!cohortId && item.status === 'APPROVED' && !expired(item)" class="secondary" @click="current = item; error = notice = ''">選擇補課場次</button>
    </article>
  </section>
  <Modal v-if="current" title="選擇補課場次" :locked="busy" @close="current = undefined; error = ''">
    <Feedback :error="error" />
    <p>依所選場次扣點，可能動用其他可用課卡。僅列出期限內可預約的常態場次。</p>
    <p v-if="!eligible.length">暫無符合的場次，請洽櫃檯。</p>
    <article v-for="s in eligible" :key="s.id" class="panel stack">
      <strong>{{ s.course_name || s.name }} · {{ points(s.points_cost) }}</strong>
      <span>{{ dateTime(s.starts_at) }} · {{ s.teacher_name }} {{ s.room_name }}</span>
      <button class="primary" :disabled="busy" @click="book(current,s)">確認預約補課</button>
    </article>
  </Modal>
</template>
