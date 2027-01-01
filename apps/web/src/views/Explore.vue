<script setup lang="ts">
import PersonLabel from '../components/PersonLabel.vue'
import { computed, onMounted, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import type { CardPlan, Instructor } from '../api/types'
import { get } from '../api/client'
import Appointments from '../components/Appointments.vue'
import BrandMark from '../components/BrandMark.vue'
import { studio } from '../lib/branding'
import CalendarBoard from '../components/CalendarBoard.vue'
import Empty from '../components/Empty.vue'
import Feedback from '../components/Feedback.vue'
import BookingWindowNotice from '../components/BookingWindowNotice.vue'
import PlanLimitBadges from '../components/PlanLimitBadges.vue'
import { bookingState, useBookingClock } from '../lib/bookingWindow'
import Modal from '../components/Modal.vue'
import { remainingSeats, type CalendarItem } from '../lib/calendar'
import { dateTime, money, points } from '../lib/format'
import { useAction, user } from '../lib/state'

type PublicSession = CalendarItem & { teacher_name: string; teacher_specialties?: string; category?: string; room_name?: string; capacity: number; booked_count: number }
type Program = { id: string; name?: string; course_name: string; special_title?: string; description?: string; special_description?: string; teacher_name?: string; guest_teacher_name?: string; room_name?: string; sessions?: { starts_at: string }[]; starts_at?: string; remaining_seats: number; total_points?: string; points_cost?: string; active_direct_price_minor?: string; is_early_bird?: boolean; early_bird_until?: string }

const tab = ref(useRoute().query.tab === 'appointments' ? 'appointments' : 'sessions')
const tabs = [{ id: 'sessions', label: '公開課表' }, { id: 'appointments', label: '一對一私教預約' }, { id: 'programs', label: '期班與特別課' }, { id: 'plans', label: '課卡方案與師資陣容' }]
const sessions = ref<PublicSession[]>([])
const programs = ref<Program[]>([])
const plans = ref<CardPlan[]>([])
const teachers = ref<Instructor[]>([])
const teacher = ref('')
const category = ref('')
const room = ref('')
const selected = ref<PublicSession>()
const bookingNow = useBookingClock()
const action = useAction()
const choices = (field: 'teacher_name' | 'category' | 'room_name') => [...new Set(sessions.value.map(item => item[field]).filter(Boolean))]
const visible = computed(() => sessions.value.filter(item => (!teacher.value || item.teacher_name === teacher.value) && (!category.value || item.category === category.value) && (!room.value || item.room_name === room.value)))
const destination = computed(() => user.value?.roles.includes('STUDENT') ? '/student/find' : { path: '/login', query: { redirect: '/student/find' } })
function refresh() {
  return action.run(async () => {
    const results = await Promise.allSettled([
      get<PublicSession[]>('/public/sessions').then(rows => { sessions.value = rows.map(row => ({ ...row, status: 'PUBLISHED' })) }),
      Promise.all([get<Program[]>('/public/cohorts'), get<Program[]>('/public/special-classes')]).then(rows => { programs.value = rows.flat() }),
      get<CardPlan[]>('/public/card-plans').then(rows => { plans.value = rows }),
      get<Instructor[]>('/public/teachers').then(rows => { teachers.value = rows }),
    ])
    const failed = results.find(result => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  })
}
onMounted(refresh)
</script>

<template>
  <main class="public-shell stack">
    <p v-if="studio.announcement_banner" class="message warning" role="status">{{ studio.announcement_banner }}</p>
    <header class="hero">
      <BrandMark icon-only />
      <div><h1>{{ studio.studio_name }}</h1><p v-if="studio.studio_subtitle">{{ studio.studio_subtitle }}</p></div>
      <div class="actions"><RouterLink v-if="!user" class="button secondary" to="/register">免費註冊會員</RouterLink><RouterLink class="button secondary" :to="user ? '/' : '/login'">{{ user ? '回我的工作區' : '登入' }}</RouterLink></div>
    </header>
    <Feedback :busy="action.busy.value" :error="action.error.value" />
    <button v-if="action.error.value" class="secondary small" @click="refresh">重新載入</button>
    <div class="tabs"><button v-for="item in tabs" :key="item.id" type="button" :class="{ active: tab === item.id }" @click="tab = item.id">{{ item.label }}</button></div>
    <CalendarBoard v-if="tab === 'sessions'" :items="visible" :booking-now="bookingNow" @select="selected = $event">
      <template #filters>
        <label>老師<select v-model="teacher"><option value="">全部</option><option v-for="item in choices('teacher_name')" :key="item">{{ item }}</option></select></label>
        <label>分類<select v-model="category"><option value="">全部</option><option v-for="item in choices('category')" :key="item">{{ item }}</option></select></label>
        <label>教室<select v-model="room"><option value="">全部</option><option v-for="item in choices('room_name')" :key="item">{{ item }}</option></select></label>
      </template>
      <template #list>
        <article v-for="item in visible" :key="item.id" class="session-row"><div><strong>{{ item.special_title || item.name }}</strong><p>{{ dateTime(item.starts_at) }} · {{ item.teacher_name }} · {{ item.room_name || '未指定教室' }}</p><p v-if="item.teacher_specialties" class="quiet">{{ item.teacher_specialties }}</p><p>剩餘 {{ remainingSeats(item) }} 席</p><BookingWindowNotice :window="item" :now="bookingNow" /></div><button class="secondary small" @click="selected = item">查看場次</button></article>
        <Empty v-if="!visible.length && !action.busy.value" text="沒有符合條件的場次" />
      </template>
    </CalendarBoard>
    <Appointments v-else-if="tab === 'appointments'" public-view />
    <section v-else-if="tab === 'programs'" class="card-grid">
      <article v-for="item in programs" :key="item.id" class="panel stack">
        <h2>{{ item.name || item.special_title || item.course_name }}</h2><p>{{ item.description || item.special_description }}</p>
        <p>{{ item.guest_teacher_name || item.teacher_name }} · {{ item.room_name || '未指定教室' }}</p>
        <p>{{ dateTime(item.sessions?.[0]?.starts_at || item.starts_at) }} · 共 {{ item.sessions?.length ?? 1 }} 堂 · 剩餘 {{ item.remaining_seats }} 席</p>
        <p v-if="item.active_direct_price_minor"><strong>{{ item.is_early_bird ? '早鳥價 ' : '' }}{{ money(item.active_direct_price_minor) }}</strong><small v-if="item.is_early_bird"> · {{ dateTime(item.early_bird_until) }} 截止</small></p>
        <p v-if="item.total_points || item.points_cost">{{ points(item.total_points ?? item.points_cost ?? '0') }}</p>
        <div><RouterLink class="button primary" :to="destination">報名</RouterLink></div>
      </article>
      <Empty v-if="!programs.length && !action.busy.value" text="目前沒有開放報名的期班或特別課" />
    </section>
    <template v-else>
      <section class="stack"><h2>課卡方案</h2><div class="card-grid"><article v-for="item in plans" :key="item.id" class="panel stack"><h3>{{ item.name }}</h3><div class="actions"><PlanLimitBadges :plan="item" /><span v-if="item.first_time_only" class="badge warning">新客體驗限定</span><span v-if="item.sale_ends_at" class="badge warning">限時販售至 {{ dateTime(item.sale_ends_at) }}（台北）</span></div><p><strong>{{ money(item.price_minor) }}</strong> · {{ points(item.grant_points) }}</p><p v-if="item.valid_days || item.valid_months || item.fixed_until" class="quiet">{{ item.fixed_until ? '效期至 ' + dateTime(item.fixed_until) + '（台北）' : item.valid_months ? item.valid_months + ' 個月' : item.valid_days + ' 天' }}</p><div><button v-if="item.remaining_sales === 0" class="primary" disabled>已售完</button><RouterLink v-else class="button primary" :to="destination">購買</RouterLink></div></article></div><Empty v-if="!plans.length && !action.busy.value" text="目前沒有可購買的方案" /></section>
      <section class="stack"><h2>師資陣容</h2><div class="card-grid"><article v-for="item in teachers" :key="item.id" class="panel stack"><h3><PersonLabel :person="item" :name="item.name" size="md" /></h3><p v-if="item.specialties">{{ item.specialties }}</p></article></div><Empty v-if="!teachers.length && !action.busy.value" text="目前沒有公開師資" /></section>
    </template>
    <footer v-if="studio.contact_phone || studio.contact_address || studio.business_hours" class="panel stack">
      <h2>{{ studio.studio_name }}</h2>
      <p v-if="studio.contact_phone">{{ studio.contact_phone }}</p><p v-if="studio.contact_address">{{ studio.contact_address }}</p><p v-if="studio.business_hours">{{ studio.business_hours }}</p>
    </footer>
    <Modal v-if="selected" :title="selected.special_title || selected.name" @close="selected = undefined">
      <p>{{ dateTime(selected.starts_at) }} · {{ selected.teacher_name }} · {{ selected.room_name || '未指定教室' }}</p>
      <p v-if="selected.teacher_specialties">老師專長 · {{ selected.teacher_specialties }}</p>
      <p>{{ points(selected.points_cost ?? '0') }} · 剩餘 {{ remainingSeats(selected) }} 席</p>
      <BookingWindowNotice :window="selected" :now="bookingNow" />
      <div class="actions end"><button v-if="bookingState(selected, bookingNow) !== 'open'" class="primary" disabled>{{ remainingSeats(selected) ? '預約' : '加入候補' }}</button><RouterLink v-else class="button primary" :to="destination">{{ remainingSeats(selected) ? '預約' : '查看候補' }}</RouterLink></div>
    </Modal>
  </main>
</template>
<style scoped>
.public-shell { width: min(100% - 2rem, 76rem); margin: 2rem auto; padding-bottom: env(safe-area-inset-bottom); }
</style>
