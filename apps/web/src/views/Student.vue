<script setup lang="ts">
import PersonLabel from '../components/PersonLabel.vue'
import { computed, onMounted, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { ArrowRight, CalendarDays, Clock3, CreditCard, Plus, Search, Ticket } from 'lucide-vue-next'
import QRCode from 'qrcode'
import type { OrderPreviewDTO } from '@booking/shared'
import { get, RequestError, write } from '../api/client'
import type { Booking, Card, CardPlan, Cohort, CohortEnrollPreview, Instructor, LedgerEntry, MyCohortEnrollment, Order, Preview, Room, Session, SpecialClass, Waitlist } from '../api/types'
import CohortLeaves from '../components/CohortLeaves.vue'
import BookingWindowNotice from '../components/BookingWindowNotice.vue'
import PlanLimitBadges from '../components/PlanLimitBadges.vue'
import { bookingState, useBookingClock } from '../lib/bookingWindow'
import LearningStats from '../components/LearningStats.vue'
import OrderReceipt from '../components/OrderReceipt.vue'
import BrandMark from '../components/BrandMark.vue'
import Appointments from '../components/Appointments.vue'
import CheckinCode from '../components/CheckinCode.vue'
import WaiverCard from '../components/WaiverCard.vue'
import Account from '../components/Account.vue'
import AnnouncementBoard from '../components/AnnouncementBoard.vue'
import CalendarExport from '../components/CalendarExport.vue'
import type { CalendarEvent } from '../lib/ics'
import Badge from '../components/Badge.vue'
import CalendarBoard from '../components/CalendarBoard.vue'
import Empty from '../components/Empty.vue'
import Feedback from '../components/Feedback.vue'
import Ledger from '../components/Ledger.vue'
import Modal from '../components/Modal.vue'
import { dateTime, localInput, money, paymentLabel, points, shortId, statusLabel, sum, taipeiISO } from '../lib/format'
import { matchesRoom, minuteLabel, remainingSeats, roomName, roomOptions, taipeiDay } from '../lib/calendar'
import { autoCancelNotice } from '../lib/autoCancel'
import { useAction, useLatestRequest, user } from '../lib/state'

const route = useRoute()
const demo = import.meta.env.VITE_DEMO_MODE === 'true'
const page = computed(() => String(route.params.page || 'home'))
const titles: Record<string, string> = { home: '我的學習', find: '找課程', bookings: '我的預約', cards: '我的課卡' }
const load = useAction()
const action = useAction()
const { busy, error, notice, run } = action
const cards = ref<Card[]>([])
const sessions = ref<Session[]>([])
const rooms = ref<Room[]>([])
const roomFilter = ref('')
const teacherFilter = ref('')
const categoryFilter = ref('')
const onlyAvailable = ref(false)
const courses = ref<{ id: string; category: string }[]>([])
const faculty = ref(new Map<string, Instructor>())
const teacherName = (item: Session) => item.teacher_name || item.guest_teacher_name || ''
const teacherKey = (item: Session) => item.actual_teacher_id || teacherName(item)
const courseCategories = computed(() => new Map(courses.value.map(item => [item.id, item.category])))
const category = (item: Session) => item.course_category || item.category || courseCategories.value.get(item.course_id) || ''
const categories = computed(() => [...new Set(sessions.value.map(category).filter(Boolean))])
const teacherChoices = computed(() => [...new Map(sessions.value.filter(teacherName).map(item => [teacherKey(item), teacherName(item)]))])
const roomChoices = computed(() => roomOptions(sessions.value, rooms.value))
const bookings = ref<Booking[]>([])
const waitlist = ref<Waitlist[]>([])
const plans = ref<CardPlan[]>([])
const orders = ref<Order[]>([])
const cohorts = ref<Cohort[]>([])
const myCohorts = ref<MyCohortEnrollment[]>([])
const myCohortMap = computed(() => new Map(myCohorts.value.filter(e => e.status === 'ENROLLED').map(e => [e.cohort_id, e])))
const specialClasses = ref<SpecialClass[]>([])
const cancelOrderTarget = ref<Order>()
const findTab = ref<'regular' | 'programs' | 'appointments'>(route.query.tab === 'appointments' ? 'appointments' : 'regular')
const checkinBooking = ref<Booking>()
const receiptId = ref('')
const weekdayNames = ['日', '一', '二', '三', '四', '五', '六']
const cohortPreview = ref<CohortEnrollPreview>()
const selectedCohort = ref<Cohort>()
const directTarget = ref<{ kind: 'cohort'; item: Cohort } | { kind: 'special'; item: SpecialClass }>()
const directCoupon = ref('')
const tab = ref<'cards' | 'history' | 'buy'>('cards')
const bookingTab = ref<'upcoming' | 'waiting' | 'history'>('upcoming')
const confirmedEvent = ref<CalendarEvent>()
const bookingSuccess = '預約成功，可到「我的預約」查看。'
const query = ref('')
const sessionMap = computed(() => new Map(sessions.value.map(item => [item.id, item])))
const cardMap = computed(() => new Map(cards.value.map(item => [item.id, item])))
const activeCards = computed(() => cards.value.filter(card => !['EXPIRED', 'ARCHIVED', 'VOID', 'VOIDED', 'INACTIVE', 'ROLLED_OVER', 'DEPLETED'].includes(card.status)))
const balance = computed(() => sum(activeCards.value.filter(card => card.status !== 'FROZEN'), card => card.balance_points))
const reserved = computed(() => sum(cards.value, card => card.reserved_points))
const expiry = computed(() => activeCards.value
  .filter(card => card.status !== 'FROZEN' && BigInt(card.balance_points) > 0n)
  .map(card => card.expires_at).filter((date): date is string => !!date)
  .sort((a, b) => Date.parse(a) - Date.parse(b))[0])
const dueSoon = computed(() => activeCards.value.filter(card => {
  const left = card.expires_at ? Date.parse(card.expires_at) - Date.now() : Infinity
  return card.status !== 'FROZEN' && left >= 0 && left <= 30 * 86_400_000 && BigInt(card.balance_points) > 0n
}))
const upcoming = computed(() => bookings.value.filter(item => item.status === 'CONFIRMED' && Date.parse(item.ends_at) > Date.now())
  .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at)))
const history = computed(() => {
  const current = new Set(upcoming.value.map(item => item.id))
  return bookings.value.filter(item => !current.has(item.id)).sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at))
})
const next = computed(() => upcoming.value[0])
const waiting = computed(() => waitlist.value.filter(item => item.status === 'WAITING'))
const previousWaitlist = computed(() => waitlist.value.filter(item => item.status !== 'WAITING'))
const historyCards = computed(() => cards.value.filter(card => !activeCards.value.includes(card)))
function daysUntilExpiry(card: Card) {
  if (card.status === 'FROZEN' || !card.expires_at || Date.parse(card.expires_at) < Date.now()) return undefined
  const days = taipeiDay(Date.parse(card.expires_at)) - taipeiDay()
  return days >= 0 && days <= 7 ? days : undefined
}
const rangeFilter = ref('all')
const dateOptions = [['all','全部'],['today','今日'],['7','7 天內'],['30','30 天內']] as const
function matchesDate(startsAt: string) {
  if (rangeFilter.value === 'all') return true
  const difference = taipeiDay(Date.parse(startsAt)) - taipeiDay()
  return difference >= 0 && difference < (rangeFilter.value === 'today' ? 1 : Number(rangeFilter.value))
}
const visibleSessions = computed(() => {
  const term = query.value.trim().toLowerCase()
  return sessions.value.filter(session => matchesDate(session.starts_at) && matchesRoom(session, roomFilter.value) &&
    (!teacherFilter.value || teacherKey(session) === teacherFilter.value) &&
    (!categoryFilter.value || category(session) === categoryFilter.value) &&
    (!onlyAvailable.value || remainingSeats(session) > 0) &&
    (!term || [session.name, session.special_title ?? '', session.cohort_name ?? '', teacherName(session)].some(v => v.toLowerCase().includes(term))))
    .map(session => ({ ...session, room_name: roomName(session, rooms.value), teacher_name: teacherName(session) }))
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
})
function sessionName(id: string, item?: Pick<Booking, 'special_title' | 'course_name' | 'cohort_name'>) {
  return item?.special_title || item?.cohort_name || item?.course_name || sessionMap.value.get(id)?.special_title || sessionMap.value.get(id)?.name || '場次 #' + shortId(id)
}

function eventFor(item: Booking): CalendarEvent {
  const session = sessionMap.value.get(item.session_id) ?? (selectedSession.value?.id === item.session_id ? selectedSession.value : undefined)
  return {
    id: item.id, title: sessionName(item.session_id, item), teacher: item.teacher_name || (session ? teacherName(session) : ''),
    room: item.room_name || (session ? roomName(session, rooms.value) : ''),
    startsAt: item.starts_at, endsAt: item.ends_at, freeCancelUntil: item.free_cancel_until,
  }
}

async function refresh() {
  await load.run(async () => {
    const tasks: Promise<unknown>[] = []
    if (['home', 'find', 'cards'].includes(page.value)) tasks.push(get<Card[]>('/me/cards').then(value => { cards.value = value }))
    if (['home', 'find', 'bookings'].includes(page.value)) tasks.push(get<Session[]>('/sessions').then(value => { sessions.value = value }))
    if (page.value === 'find') {
      tasks.push(get<Instructor[]>('/public/teachers').then(rows => { faculty.value = new Map(rows.map(item => [item.id, item])) }))
      tasks.push(get<{ id: string; category: string }[]>('/courses').then(value => { courses.value = value }).catch(() => {}))
      tasks.push(get<Room[]>('/rooms').then(value => { rooms.value = value }).catch(() => {}))
      tasks.push(get<Cohort[]>('/cohorts').then(value => { cohorts.value = value }).catch(() => {}))
      tasks.push(get<MyCohortEnrollment[]>('/me/cohorts').then(value => { myCohorts.value = value }).catch(() => {}))
      tasks.push(get<SpecialClass[]>('/special-classes').then(value => { specialClasses.value = value }).catch(() => {}))
    }
    if (['home', 'bookings', 'find'].includes(page.value)) tasks.push(get<Booking[]>('/me/bookings').then(value => { bookings.value = value }))
    if (page.value === 'bookings') tasks.push(get<Waitlist[]>('/me/waitlist').then(value => { waitlist.value = value }))
    if (page.value === 'cards') {
      tasks.push(get<CardPlan[]>('/card-plans').then(value => { plans.value = value }))
      tasks.push(get<Order[]>('/me/orders').then(value => { orders.value = value }))
    }
    const outcomes = await Promise.allSettled(tasks)
    const failed = outcomes.find(outcome => outcome.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  })
}
onMounted(refresh)

const preview = ref<Preview>()
const selectedSession = ref<Session>()
const full = ref(false)
const cancelBooking = ref<Booking>()
const chosenCard = ref<Card>()
const ledger = ref<LedgerEntry[]>([])
const ledgerLoad = useLatestRequest<LedgerEntry[]>()
function closeLedger() {
  ledgerLoad.reset()
  chosenCard.value = undefined
  ledger.value = []
}
const chosenPlan = ref<CardPlan>()
const couponInput = ref('')
const couponCode = computed(() => couponInput.value.trim().toUpperCase())
const pricing = ref<OrderPreviewDTO>()
const currentQuote = computed(() => pricing.value?.plan_id === chosenPlan.value?.id &&
  pricing.value?.coupon?.code === couponCode.value ? pricing.value : undefined)
const checkout = ref<Order>()
const qr = ref('')
const qrIssue = ref('')
const proof = ref<Order>()
const last5 = ref('')
const transferAt = ref('')
function redirectProgramSession(session: Session): boolean {
  if (session.session_kind === 'COHORT' && session.allow_drop_in === false) {
    findTab.value = 'programs'
    error.value = ''
    notice.value = '此為期班課程，請於期班專區整期報名。'
    return true
  }
  if (session.pricing_mode === 'CASH_ONLY') {
    findTab.value = 'programs'
    error.value = ''
    const matchedSpecial = specialClasses.value.find(sp => sp.id === session.id)
    if (matchedSpecial) openDirectOrder({ kind: 'special', item: matchedSpecial })
    notice.value = '此特別課為專屬直購，不可扣一般點數。'
    return true
  }
  return false
}
const bookingNow = useBookingClock()
const sessionDetails = ref<Session>()
function selectSession(session: Session) {
  if (busy.value) return
  if (bookingState(session) !== 'open') { sessionDetails.value = session; return }
  if (redirectProgramSession(session)) return
  if (remainingSeats(session) > 0) return previewBooking(session)
  if (session.booked_count < session.capacity) {
    error.value = '剩餘名額暫由未完成付款的訂單保留，請稍後重新整理。'
    notice.value = ''
    return
  }
  selectedSession.value = session
  error.value = ''
  notice.value = ''
  full.value = true
}
function previewBooking(session: Session) {
  if (bookingState(session) !== 'open') { sessionDetails.value = session; return }
  if (redirectProgramSession(session)) return
  selectedSession.value = session
  full.value = false
  return run(async () => {
    try {
      preview.value = await write<Preview>('/bookings/preview', { session_id: session.id })
    } catch (cause) {
      if (cause instanceof RequestError && cause.code === 'FULL') full.value = true
      throw cause
    }
  })
}
function book() {
  if (!preview.value) return
  const id = preview.value.session_id
  return run(async () => {
    try {
      const item = await write<Booking>('/bookings', { session_id: id })
      confirmedEvent.value = eventFor({ ...preview.value!, ...item, session_id: id })
      preview.value = undefined
      await refresh()
      notice.value = bookingSuccess
    } catch (cause) {
      if (cause instanceof RequestError && cause.code === 'FULL') {
        preview.value = undefined
        full.value = true
      }
      throw cause
    }
  })
}
function join(session: Session) {
  return run(async () => {
    await write('/sessions/' + session.id + '/waitlist')
    full.value = false
    notice.value = '已加入候補，可到「我的預約」查看順位。'
    await refresh()
  })
}
const late = ref(false)
const leaveTarget = ref<Booking>()
const leaveReason = ref('')
const leavesRevision = ref(0)
function requestLeave(item: Booking) {
  return run(async () => {
    await write('/bookings/' + item.id + '/cohort-leave', { reason: leaveReason.value.trim() })
    leaveTarget.value = undefined
    leavesRevision.value++
    notice.value = '請假成功，請至我的補課權益選擇場次。'
    await refresh()
  })
}
function cancel(item: Booking) {
  return run(async () => {
    let result: Booking
    try {
      result = await write<Booking>('/bookings/' + item.id + '/cancel', { accept_late_cancel: late.value })
    } catch (cause) {
      if (cause instanceof RequestError && cause.code === 'LATE_CANCEL_CONFIRM_REQUIRED') {
        late.value = true
        return
      }
      throw cause
    }
    cancelBooking.value = undefined
    notice.value = result.status === 'LATE_CANCEL' ? '已逾期取消，點數已核銷。' : '已取消，點數已退回原課卡。'
    await refresh()
  })
}
function leave(item: Waitlist) {
  return run(async () => {
    await write('/waitlist/' + item.id, {}, 'DELETE')
    await refresh()
  }, '已退出候補。')
}
function viewLedger(card: Card) {
  chosenCard.value = card
  ledger.value = []
  return ledgerLoad.load(() => get<LedgerEntry[]>('/me/cards/' + card.id + '/ledger'), rows => { ledger.value = rows })
}
function pending(order: Order) {
  return ['PENDING_PAYMENT', 'PENDING_REVIEW'].includes(order.status)
}
function deadline(order: Order) {
  const due = order.hold_expires_at || order.payment_due_at
  if (!due || !pending(order)) return ''
  const remaining = Math.ceil((Date.parse(due) - bookingNow.value) / 1000)
  const countdown = remaining > 0 ? '剩 ' + Math.floor(remaining / 3600) + ' 小時 ' + Math.floor(remaining % 3600 / 60) + ' 分 ' + remaining % 60 + ' 秒' : '已到期，請洽櫃檯確認'
  return (order.hold_expires_at ? '名額保留至 ' : '付款截止 ') + dateTime(due) + ' · ' + countdown
}
function reopen(order: Order) {
  return run(async () => {
    const payment = await get<Partial<Order>>('/me/orders/' + order.id + '/payment-info')
    Object.assign(order, payment)
    await showCheckout(order)
  })
}
async function showCheckout(order: Order) {
  checkout.value = order
  qr.value = ''
  qrIssue.value = ''
  if (order.twqr) {
    try { qr.value = await QRCode.toDataURL([{ data: new TextEncoder().encode(order.twqr), mode: 'byte' }], { width: 276, margin: 4, errorCorrectionLevel: 'M' }) }
    catch { qrIssue.value = 'QR Code 暫時無法顯示，請使用下方原始轉帳資訊。' }
  }
}
function choosePlan(plan: CardPlan) {
  couponInput.value = ''
  pricing.value = undefined
  chosenPlan.value = plan
  error.value = ''
}
function useCoupon(code: string) {
  couponInput.value = code
  pricing.value = undefined
  error.value = ''
}
function orderInput(plan: CardPlan) {
  return { plan_id: plan.id, ...(couponCode.value ? { coupon_code: couponCode.value } : {}) }
}
function previewOrder(plan: CardPlan) {
  return run(async () => {
    pricing.value = undefined
    pricing.value = await write<OrderPreviewDTO>('/orders/preview', orderInput(plan))
  })
}
function orderPlan(plan: CardPlan) {
  return run(async () => {
    if (couponCode.value && !currentQuote.value) return
    const order = await write<Order>('/orders', orderInput(plan))
    chosenPlan.value = undefined
    await showCheckout(order)
    await refresh()
  }, '已建立訂單。')
}
function report(order: Order) {
  checkout.value = undefined
  proof.value = order
  last5.value = order.last5 ?? ''
  transferAt.value = localInput(order.transfer_at ?? new Date().toISOString())
  error.value = ''
}
function submitProof(order: Order) {
  return run(async () => {
    await write('/orders/' + order.id + '/payment-proof', { last5: last5.value, transfer_at: taipeiISO(transferAt.value) })
    proof.value = undefined
    await refresh()
  }, '已送出匯款資訊，等待櫃檯對帳。')
}
function previewCohortEnroll(cohort: Cohort) {
  selectedCohort.value = cohort
  return run(async () => {
    cohortPreview.value = await write<CohortEnrollPreview>('/cohorts/' + cohort.id + '/enroll/preview')
  })
}
function confirmCohortEnroll() {
  if (!selectedCohort.value) return
  const cohort = selectedCohort.value
  return run(async () => {
    await write('/cohorts/' + cohort.id + '/enroll')
    cohortPreview.value = undefined
    selectedCohort.value = undefined
    await refresh()
    notice.value = '已完成期班「' + cohort.name + '」整期報名！'
  })
}
function openDirectOrder(target: { kind: 'cohort'; item: Cohort } | { kind: 'special'; item: SpecialClass }) {
  directTarget.value = target
  directCoupon.value = ''
  error.value = ''
}
function submitDirectOrder() {
  if (!directTarget.value) return
  const target = directTarget.value
  const path = target.kind === 'cohort'
    ? '/cohorts/' + target.item.id + '/order'
    : '/special-classes/' + target.item.id + '/order'
  const code = directCoupon.value.trim().toUpperCase()
  return run(async () => {
    const order = await write<Order>(path, code ? { coupon_code: code } : {})
    directTarget.value = undefined
    await showCheckout(order)
    await refresh()
  }, '已建立直購訂單。')
}
function cancelMyOrder(order: Order) {
  return run(async () => {
    await write('/orders/' + order.id + '/cancel', {})
    cancelOrderTarget.value = undefined
    await refresh()
  }, '已取消未付訂單，折價券與保留名額已釋放。')
}
</script>

<template>
  <Account v-if="page === 'account'" />
  <template v-else>
    <header class="page-head">
      <div><span class="eyebrow">學生空間</span><h1>{{ titles[page] ?? '我的學習' }}</h1></div>
      <button class="secondary small" :disabled="load.busy.value || busy" @click="refresh">重新整理</button>
    </header>
    <AnnouncementBoard />
    <Feedback :busy="load.busy.value" :error="load.error.value" />
    <Feedback v-if="!preview && !cancelBooking && !chosenPlan && !proof" :busy="busy" :error="error" :notice="notice" />

    <section v-if="confirmedEvent && notice === bookingSuccess" class="message success stack" aria-label="預約成功行事曆匯出"><CalendarExport :event="confirmedEvent" /></section>
    <template v-if="page === 'home'">
      <WaiverCard />
      <section class="hero">
        <div><BrandMark /><h2 class="wrap">{{ user?.display_name || user?.real_name }}，歡迎回來</h2></div>
        <div><span>可用點數</span><strong>{{ points(balance) }}</strong></div>
        <div class="hero-meta"><div><span>待核銷點數</span><b>{{ points(reserved) }}</b></div><div><span>最早到期</span><b>{{ dateTime(expiry) }}</b><small v-if="dueSoon.length">{{ dueSoon.length }} 張即將到期</small></div></div>
        <CreditCard class="hero-icon" :size="160" :stroke-width="0.65" />
      </section>
      <p v-if="dueSoon.length" class="message warning"><Clock3 :size="18" /> {{ dueSoon.length }} 張課卡將於 30 天內到期，尚有 {{ points(sum(dueSoon, card => card.balance_points)) }} 可用。</p>
      <section class="panel stack">
        <div class="section-head"><h2>下一堂預約</h2><RouterLink to="/student/bookings">全部預約 <ArrowRight :size="15" /></RouterLink></div>
        <article v-if="next" class="session-row"><CalendarDays :size="25" /><div><h3>{{ sessionName(next.session_id, next) }}</h3><p>{{ dateTime(next.starts_at) }}<template v-if="next.room_name"> · {{ next.room_name }}</template></p><small>免費取消至 {{ dateTime(next.free_cancel_until) }}</small></div><Badge :value="next.status" /></article>
        <div v-if="next" class="actions"><button class="primary small" @click="checkinBooking = next">出示報到 QR</button><CalendarExport :event="eventFor(next)" /></div>
        <Empty v-else-if="!load.busy.value" text="目前沒有即將開始的課程"><RouterLink class="button primary" to="/student/find">探索可預約場次 <ArrowRight :size="17" /></RouterLink></Empty>
      </section>
      <LearningStats />
      <div class="quick-links"><RouterLink to="/student/find" class="panel"><Search />找課程 <ArrowRight :size="16" /></RouterLink><RouterLink to="/student/cards" class="panel"><Ticket />查看課卡 <ArrowRight :size="16" /></RouterLink></div>
    </template>

    <template v-else-if="page === 'find'">
      <div class="tabs">
        <button type="button" :class="{ active: findTab === 'regular' }" @click="findTab = 'regular'">一般課程</button>
        <button type="button" :class="{ active: findTab === 'appointments' }" @click="findTab = 'appointments'">一對一私教預約</button>
        <button type="button" :class="{ active: findTab === 'programs' }" @click="findTab = 'programs'">期班／特別課（{{ cohorts.length + specialClasses.length }}）</button>
      </div>
      <template v-if="findTab === 'regular'">
      <div class="actions" aria-label="快速日期篩選"><button v-for="[key,label] in dateOptions" :key="key" class="chip" :class="{selected:rangeFilter===key}" :aria-pressed="rangeFilter===key" @click="rangeFilter=key">{{ label }}</button></div>
      <label class="search-box"><Search :size="19" /><input v-model="query" type="search" aria-label="搜尋課程名稱" placeholder="搜尋課程名稱" /></label>
      <div v-if="categories.length" class="actions" aria-label="課程分類">
        <button type="button" class="chip" :class="{ selected: !categoryFilter }" :aria-pressed="!categoryFilter" @click="categoryFilter = ''">全部分類</button>
        <button v-for="name in categories" :key="name" type="button" class="chip" :class="{ selected: categoryFilter === name }" :aria-pressed="categoryFilter === name" @click="categoryFilter = name">{{ name }}</button>
      </div>
      <CalendarBoard :items="visibleSessions" :booking-now="bookingNow" @select="selectSession">
        <template #filters>
          <label class="calendar-filter">授課老師<select v-model="teacherFilter"><option value="">所有老師</option><option v-for="[id, name] in teacherChoices" :key="id" :value="id">{{ name }}</option></select></label>
          <label class="check-label"><input v-model="onlyAvailable" type="checkbox" />只看尚有名額</label>
          <label class="calendar-filter"><span>篩選教室</span><select v-model="roomFilter"><option value="">所有教室</option><option v-for="room in roomChoices" :key="room.id" :value="room.id">{{ room.name }}</option></select></label>
        </template>
        <template #list>
      <div class="card-grid">
        <article v-for="session in visibleSessions" :key="session.id" class="panel session-card">
          <div class="section-head"><span class="quiet"><CalendarDays :size="16" /> {{ dateTime(session.starts_at) }}</span><Badge :value="session.status" /></div>
          <h2>{{ session.special_title || session.name }}</h2>
          <p>結束 {{ dateTime(session.ends_at) }} · {{ session.room_name }}</p>
          <PersonLabel v-if="session.teacher_name" :person="faculty.get(session.actual_teacher_id)" :name="session.teacher_name" />
          <p v-if="autoCancelNotice(session)" class="message warning">{{ autoCancelNotice(session) }}</p>
          <div class="section-head"><strong>{{ points(session.points_cost) }}</strong><span class="quiet">剩餘 {{ remainingSeats(session) }} / {{ session.capacity }} 席</span></div>
          <BookingWindowNotice :window="session" :now="bookingNow" />
          <button v-if="bookingState(session, bookingNow) !== 'open'" class="secondary" @click="selectSession(session)">查看場次</button>
          <button v-else-if="session.pricing_mode === 'CASH_ONLY'" class="secondary" @click="findTab = 'programs'">專屬直購（前往特別課專區）</button>
          <button v-else-if="remainingSeats(session) === 0" class="secondary" :disabled="busy" @click="selectSession(session)">查看候補</button>
          <button v-else class="primary" :disabled="busy" @click="previewBooking(session)">預約預覽 <ArrowRight :size="17" /></button>
        </article>
      </div>
      <Empty v-if="!visibleSessions.length && !load.busy.value" text="目前沒有符合條件的開放場次" />
        </template>
      </CalendarBoard>
      </template>

      <Appointments v-else-if="findTab === 'appointments'" @booked="refresh" />
      <div v-else class="stack">
        <section class="panel stack">
          <div class="section-head"><h2>期班專區</h2><span class="quiet">一次預約整期課程，保留完整名額</span></div>
          <Empty v-if="!cohorts.length" text="目前尚無開放報名的期班" />
          <div v-else class="card-grid">
            <article v-for="item in cohorts" :key="item.id" class="panel session-card">
              <div class="section-head">
                <div class="actions">
                  <Badge value="COHORT" />
                  <Badge :value="item.pricing_mode" />
                  <span v-if="item.is_early_bird" class="badge good">早鳥優惠中</span>
                </div>
                <span class="quiet">剩 {{ item.remaining_seats }} / {{ item.capacity }} 席</span>
              </div>
              <h3>{{ item.name }}</h3>
              <p class="quiet">{{ item.teacher_name }} · {{ item.room_name ?? '教室待定' }} · {{ item.weekdays.map(d => '週' + weekdayNames[d]).join('、') }} {{ minuteLabel(item.start_minute) }}（共 {{ item.future_session_count }} 堂）</p>
              <p v-if="item.description">{{ item.description }}</p>
              <p v-if="item.is_early_bird && item.early_bird_until" class="message success">早鳥價 {{ money(item.early_bird_price_minor!) }}（至 {{ dateTime(item.early_bird_until) }} 止，原價 {{ money(item.direct_price_minor!) }}）</p>
              <div class="section-head">
                <strong v-if="item.pricing_mode !== 'CASH_ONLY'">整期 {{ points(item.total_points) }}</strong>
                <strong v-if="item.active_direct_price_minor">學費 {{ money(item.active_direct_price_minor) }}</strong>
              </div>
              <details v-if="item.sessions.length">
                <summary>查看全部上課日期（{{ item.sessions.length }} 堂）</summary>
                <ul class="allocation-list">
                  <li v-for="s in item.sessions" :key="s.id">{{ dateTime(s.starts_at) }} – {{ dateTime(s.ends_at) }}</li>
                </ul>
              </details>
              <div v-if="myCohortMap.get(item.id)" class="message success">
                <strong>已報名此期班</strong>（{{ statusLabel(myCohortMap.get(item.id)!.payment_mode) }} · {{ points(myCohortMap.get(item.id)!.points_charged) }} · {{ myCohortMap.get(item.id)!.session_count }} 堂）
              </div>
              <div v-else class="actions">
                <button v-if="item.pricing_mode !== 'CASH_ONLY'" type="button" class="primary small" :disabled="busy || item.remaining_seats <= 0" @click="previewCohortEnroll(item)">點數整期報名</button>
                <button v-if="item.pricing_mode !== 'POINTS_ONLY'" type="button" class="secondary small" :disabled="busy || item.remaining_seats <= 0" @click="openDirectOrder({ kind: 'cohort', item })">學費直購</button>
              </div>
            </article>
          </div>
        </section>

        <section class="panel stack">
          <div class="section-head"><h2>特別課與工作坊專區</h2><span class="quiet">客座名師與主題專場</span></div>
          <Empty v-if="!specialClasses.length" text="目前尚無開放報名的特別課" />
          <div v-else class="card-grid">
            <article v-for="sp in specialClasses" :key="sp.id" class="panel session-card">
              <div class="section-head">
                <div class="actions">
                  <Badge value="SPECIAL" />
                  <Badge :value="sp.pricing_mode" />
                  <span v-if="sp.is_early_bird" class="badge good">早鳥優惠中</span>
                </div>
                <span class="quiet">剩 {{ sp.remaining_seats }} / {{ sp.capacity }} 席</span>
              </div>
              <h3>{{ sp.special_title }}</h3>
              <p class="quiet">{{ dateTime(sp.starts_at) }} · {{ sp.room_name ?? '教室待定' }}</p>
              <p class="quiet">{{ sp.guest_teacher_name ? '客座師資：' + sp.guest_teacher_name + ' · ' : '' }}帶班：{{ sp.teacher_name }}</p>
              <p v-if="sp.special_description">{{ sp.special_description }}</p>
              <p v-if="sp.pricing_mode === 'CASH_ONLY'" class="message warning">專屬直購（不可扣一般點數）</p>
              <p v-if="sp.is_early_bird && sp.early_bird_until" class="message success">早鳥價 {{ money(sp.early_bird_price_minor!) }}（至 {{ dateTime(sp.early_bird_until) }} 止，原價 {{ money(sp.direct_price_minor!) }}）</p>
              <div class="section-head">
                <strong v-if="sp.pricing_mode !== 'CASH_ONLY'">{{ points(sp.points_cost) }}</strong>
                <strong v-if="sp.active_direct_price_minor">門票 {{ money(sp.active_direct_price_minor) }}</strong>
              </div>
              <div class="actions">
                <button v-if="sp.pricing_mode !== 'CASH_ONLY'" type="button" class="primary small" :disabled="busy || sp.remaining_seats <= 0" @click="previewBooking(sp)">點數預約</button>
                <button v-if="sp.pricing_mode !== 'POINTS_ONLY'" type="button" class="secondary small" :disabled="busy || sp.remaining_seats <= 0" @click="openDirectOrder({ kind: 'special', item: sp })">直購特別課門票</button>
              </div>
            </article>
          </div>
        </section>
      </div>
    </template>

    <template v-else-if="page === 'bookings'">
      <div class="tabs" aria-label="預約分類">
        <button type="button" :class="{ active: bookingTab === 'upcoming' }" @click="bookingTab = 'upcoming'">即將上課</button>
        <button type="button" :class="{ active: bookingTab === 'waiting' }" @click="bookingTab = 'waiting'">候補中</button>
        <button type="button" :class="{ active: bookingTab === 'history' }" @click="bookingTab = 'history'">歷史紀錄</button>
      </div>
      <CohortLeaves :key="leavesRevision" :sessions="sessions" :bookings="bookings" @changed="refresh" />
      <section v-if="bookingTab !== 'waiting'" class="panel stack"><h2>{{ bookingTab === 'upcoming' ? '即將上課' : '歷史預約' }}</h2>
        <Empty v-if="!(bookingTab === 'upcoming' ? upcoming : history).length && !load.busy.value" text="沒有預約紀錄" />
        <article v-for="item in bookingTab === 'upcoming' ? upcoming : history" :key="item.id" class="session-row">
          <CalendarDays :size="21" /><div><h3>{{ sessionName(item.session_id, item) }}</h3><p>{{ dateTime(item.starts_at) }}<template v-if="item.room_name"> · {{ item.room_name }}</template> · {{ points(item.points_charged) }}</p><small>{{ item.cohort_name && !item.can_cancel ? '期班請假期限' : '免費取消至' }} {{ dateTime(item.free_cancel_until) }}</small></div>
          <div class="row-end"><Badge :value="item.status" /><button v-if="item.status === 'CONFIRMED' && Date.parse(item.ends_at) > Date.now()" class="primary small" @click="checkinBooking = item">現場報到 QR</button><button v-if="item.can_cancel && Date.parse(item.starts_at) > bookingNow" class="secondary small" :disabled="busy" @click="late = Date.now() > Date.parse(item.free_cancel_until); cancelBooking = item; error = ''">取消預約</button>
            <button v-if="item.can_request_leave && Date.parse(item.free_cancel_until) >= bookingNow" class="secondary small" :disabled="busy" @click="leaveTarget = item; leaveReason = ''; error = ''">申請期班請假</button></div>
          <CalendarExport v-if="bookingTab === 'upcoming'" class="booking-calendar" :event="eventFor(item)" />
        </article>
      </section>
      <section v-if="bookingTab === 'waiting' || (bookingTab === 'history' && previousWaitlist.length)" class="panel stack"><h2>{{ bookingTab === 'waiting' ? '候補中' : '歷史候補' }}</h2>
        <Empty v-if="!waiting.length && !load.busy.value" text="沒有候補紀錄" />
        <article v-for="item in bookingTab === 'waiting' ? waiting : previousWaitlist" :key="item.id" class="session-row">
          <Clock3 :size="21" /><div><h3>{{ sessionName(item.session_id) }}</h3><p>順位 {{ item.queue_no }}</p></div>
          <div class="row-end"><Badge :value="item.status" /><button v-if="item.status === 'WAITING'" class="secondary small" :disabled="busy" @click="leave(item)">退出候補</button></div>
        </article>
      </section>
    </template>

    <template v-else-if="page === 'cards'">
      <div class="tabs"><button type="button" :class="{ active: tab === 'cards' }" @click="tab = 'cards'">使用中／未開卡</button><button type="button" :class="{ active: tab === 'history' }" @click="tab = 'history'">歷史課卡</button><button type="button" :class="{ active: tab === 'buy' }" @click="tab = 'buy'"><Plus :size="16" /> 購買課卡</button></div>
      <div v-if="tab !== 'buy'" class="card-grid">
        <article v-for="card in tab === 'cards' ? activeCards : historyCards" :key="card.id" class="panel session-card">
          <div class="section-head"><h2>{{ card.plan_snapshot?.name ?? '課卡 #' + shortId(card.id) }}</h2><Badge :value="card.status" /></div>
          <span v-if="tab === 'cards' && daysUntilExpiry(card) !== undefined" class="badge warning">剩 {{ daysUntilExpiry(card) }} 天</span>
          <div class="metrics two"><div><small>可用</small><strong>{{ points(card.balance_points) }}</strong></div><div><small>待核銷</small><strong>{{ points(card.reserved_points) }}</strong></div></div>
          <dl class="details"><dt>生效時間</dt><dd>{{ dateTime(card.valid_from) }}</dd><dt>啟用期限</dt><dd>{{ dateTime(card.activate_by) }}</dd><dt>到期時間</dt><dd>{{ dateTime(card.expires_at) }}</dd></dl>
          <button class="secondary" @click="viewLedger(card)">查看點數流水</button>
        </article>
        <Empty v-if="!(tab === 'cards' ? activeCards : historyCards).length && !load.busy.value"  :text="tab === 'history' ? '目前沒有歷史課卡' : '目前還沒有可用課卡'"><button v-if="tab === 'cards'" class="primary" @click="tab = 'buy'">選購課卡</button></Empty>
      </div>
      <template v-else>
        <div class="card-grid">
          <article v-for="plan in plans" :key="plan.id" class="panel session-card">
            <div class="section-head"><h2>{{ plan.name }}</h2><Badge :value="plan.activation_mode" /></div><div class="actions"><PlanLimitBadges :plan="plan" /><span v-if="plan.first_time_only" class="badge warning">新客體驗限定</span><span v-if="plan.sale_ends_at" class="badge warning">限時販售至 {{ dateTime(plan.sale_ends_at) }}（台北）</span></div>
            <p>可用 {{ points(plan.grant_points) }}{{ plan.category ? ' · ' + plan.category : '' }}</p>
            <p v-if="plan.valid_days || plan.valid_months" class="quiet">效期 {{ plan.valid_days ? plan.valid_days + ' 天' : plan.valid_months + ' 個月' }}</p>
            <p v-if="plan.fixed_until" class="quiet">{{ dateTime(plan.fixed_from) }} 至 {{ dateTime(plan.fixed_until) }}</p>
            <div class="section-head"><strong>{{ money(plan.price_minor) }}</strong><button class="primary small" :disabled="busy || plan.remaining_sales === 0" @click="choosePlan(plan)">{{ plan.remaining_sales === 0 ? '已售完' : '選購' }}</button></div>
          </article>
        </div>
        <Empty v-if="!plans.length && !load.busy.value" text="目前沒有可購買的方案" />
        <section class="panel stack"><h2>訂單紀錄</h2>
          <Empty v-if="!orders.length && !load.busy.value" text="目前沒有訂單" />
          <article v-for="order in orders" :key="order.id" class="session-row">
            <CreditCard :size="21" /><div><h3>{{ order.plan_name || ('訂單 #' + shortId(order.id)) }}</h3><p>應付金額 {{ money(order.total_minor) }} · 實收金額 {{ order.paid_amount_minor == null ? '—' : money(order.paid_amount_minor) }}</p>
              <p v-if="order.receipt_no">{{ order.receipt_no }}</p>
              <p v-if="deadline(order)" class="badge warning">{{ deadline(order) }}</p>
              <p>{{ paymentLabel(order) }} · {{ dateTime(order.created_at) }}</p>
              <span v-if="order.needs_refund_review" class="badge warning">待退費審查，請洽櫃檯</span><p v-if="order.coupon_code">原價 {{ money(order.subtotal_minor) }} · 折抵 {{ money(-BigInt(order.discount_minor)) }} · {{ order.coupon_code }}</p><small v-if="order.last5">末五碼 {{ order.last5 }} · {{ dateTime(order.transfer_at) }}</small></div>
            <div class="row-end"><Badge :value="order.status" />
              <div class="actions">
                <button v-if="order.status === 'FULFILLED'" class="secondary small" @click="receiptId = order.id">收據</button>
                <button v-if="pending(order)" :disabled="busy" class="secondary small" @click="reopen(order)">查看轉帳 QR</button>
                <button v-if="!order.needs_refund_review && order.status === 'PENDING_PAYMENT'" class="danger small" :disabled="busy" @click="cancelOrderTarget = order; error = ''">取消未付訂單</button>
              </div>
            </div>
          </article>
        </section>
      </template>
    </template>

    <Modal v-if="sessionDetails" :title="sessionDetails.special_title || sessionDetails.name" @close="sessionDetails = undefined">
      <p>{{ dateTime(sessionDetails.starts_at) }}（台北） · {{ sessionDetails.room_name }}</p>
      <PersonLabel v-if="teacherName(sessionDetails)" :person="faculty.get(sessionDetails.actual_teacher_id)" :name="teacherName(sessionDetails)" />
      <BookingWindowNotice :window="sessionDetails" :now="bookingNow" />
      <div class="actions end"><button type="button" class="primary" :disabled="bookingState(sessionDetails, bookingNow) !== 'open'" @click="selectSession(sessionDetails); sessionDetails = undefined">{{ remainingSeats(sessionDetails) ? '預約' : '加入候補' }}</button></div>
    </Modal>
    <Modal v-if="full && selectedSession" title="場次已額滿" :locked="busy" @close="full = false; error = ''">
      <p><strong>{{ selectedSession.name }}</strong> · {{ dateTime(selectedSession.starts_at) }}</p>
      <PersonLabel v-if="teacherName(selectedSession)" :person="faculty.get(selectedSession.actual_teacher_id)" :name="teacherName(selectedSession)" />
      <p>{{ roomName(selectedSession, rooms) }} · {{ points(selectedSession.points_cost) }}</p>
      <p v-if="autoCancelNotice(selectedSession)" class="message warning">{{ autoCancelNotice(selectedSession) }}</p>
      <Feedback :busy="busy" :error="error" />
      <div class="actions end"><button class="secondary" :disabled="busy" @click="full = false; error = ''">返回</button><button class="primary" :disabled="busy || bookingState(selectedSession, bookingNow) !== 'open'" @click="join(selectedSession)">加入候補</button></div>
    </Modal>
    <OrderReceipt v-if="receiptId" :key="receiptId" :id="receiptId" @close="receiptId = ''" />
    <CheckinCode v-if="checkinBooking" :key="checkinBooking.id" :id="checkinBooking.id" :title="sessionName(checkinBooking.session_id, checkinBooking)" @close="checkinBooking = undefined" />
  <Modal v-if="preview" title="確認課程預約" :locked="busy" @close="preview = undefined">
      <p><strong>{{ sessionName(preview.session_id) }}</strong> · {{ dateTime(preview.starts_at) }}</p>
      <PersonLabel v-if="selectedSession && teacherName(selectedSession)" :person="faculty.get(selectedSession.actual_teacher_id)" :name="teacherName(selectedSession)" />
      <p v-if="selectedSession">教室 · {{ roomName(selectedSession, rooms) }}</p>
      <p v-if="autoCancelNotice(selectedSession)" class="message warning">{{ autoCancelNotice(selectedSession) }}</p>
      <p>共使用 <strong>{{ points(preview.points_charged) }}</strong>，免費取消至 <strong>{{ dateTime(preview.free_cancel_until) }}</strong>。</p>
      <ul class="allocation-list">
        <li v-for="item in preview.allocations" :key="item.card_id">
          <strong>{{ cardMap.get(item.card_id)?.plan_snapshot?.name ?? '課卡 #' + shortId(item.card_id) }}</strong>
          <p>使用 {{ points(item.points) }} · 扣後剩餘 {{ points(item.remaining_points) }}</p>
          <small>{{ item.activate ? '本次預約將首次啟用 · ' : '' }}生效 {{ dateTime(item.valid_from) }} · 到期 {{ dateTime(item.expires_at) }}</small>
        </li>
      </ul>
      <p class="quiet">預覽期間不保留名額。送出時會重新核對席位與課卡。</p>
      <Feedback :busy="busy" :error="error" />
      <div class="actions end"><button class="secondary" :disabled="busy" @click="preview = undefined">返回</button><button class="primary" :disabled="busy || (selectedSession && bookingState(selectedSession, bookingNow) !== 'open')" @click="book">確認預約</button></div>
    </Modal>

    <Modal v-if="leaveTarget" title="申請期班請假" :locked="busy" @close="leaveTarget = undefined">
      <p>{{ sessionName(leaveTarget.session_id,leaveTarget) }} · {{ dateTime(leaveTarget.starts_at) }}</p>
      <p>請假將釋出原座位並退回點數，使用一次請假額度。補課需於期限內另行預約。</p>
      <label>事由（選填）<textarea v-model="leaveReason" maxlength="500"></textarea></label>
      <Feedback :error="error" /><button class="primary" :disabled="busy" @click="requestLeave(leaveTarget)">確認請假</button>
    </Modal>
    <Modal v-if="cancelBooking" title="取消預約" :locked="busy" @close="cancelBooking = undefined">
      <p>{{ sessionName(cancelBooking.session_id) }} · {{ dateTime(cancelBooking.starts_at) }}</p>
      <p v-if="late" class="message warning">已超過免費取消期限，繼續取消將依規定扣點。</p>
      <p v-else>免費取消至 {{ dateTime(cancelBooking.free_cancel_until) }}。期限內取消，點數退回原課卡。</p>
      <Feedback :busy="busy" :error="error" /><div class="actions end"><button class="secondary" :disabled="busy" @click="cancelBooking = undefined">保留預約</button><button class="danger" :disabled="busy" @click="cancel(cancelBooking)">{{ late ? '同意扣點並取消' : '確認取消' }}</button></div>
    </Modal>

    <Modal v-if="chosenCard" title="不可變點數流水" @close="closeLedger">
      <p>{{ chosenCard.plan_snapshot?.name ?? chosenCard.id }}</p><Feedback :busy="ledgerLoad.busy.value" :error="ledgerLoad.error.value" /><Ledger v-if="!ledgerLoad.busy.value" :entries="ledger" />
    </Modal>

    <Modal v-if="chosenPlan" title="確認建立訂單" :locked="busy" @close="chosenPlan = undefined">
      <p>{{ chosenPlan.name }} · {{ points(chosenPlan.grant_points) }}</p>
      <form class="stack" @submit.prevent="previewOrder(chosenPlan)">
        <label>優惠碼（選填）<input :value="couponInput" maxlength="32" pattern="[A-Za-z0-9_\-]{3,32}" autocapitalize="characters" autocomplete="off" :disabled="busy" @input="useCoupon(($event.target as HTMLInputElement).value)" /></label>
        <div class="actions">
          <button v-if="demo" type="button" class="secondary small" :disabled="busy" @click="useCoupon('WELCOME15')">WELCOME15</button>
          <button v-if="demo" type="button" class="secondary small" :disabled="busy" @click="useCoupon('SAVE500')">SAVE500</button>
          <button type="submit" class="secondary" :disabled="busy || !couponCode">套用預覽</button>
        </div>
      </form>
      <dl class="details" aria-live="polite">
        <dt>原價</dt><dd>{{ money(currentQuote?.subtotal_minor ?? chosenPlan.price_minor) }}</dd>
        <template v-if="currentQuote?.coupon"><dt>折價券折抵</dt><dd>{{ money(-BigInt(currentQuote.discount_minor)) }} · {{ currentQuote.coupon.name }}</dd></template>
        <dt>折後實付</dt><dd><strong>{{ couponCode && !currentQuote ? '請先套用預覽' : money(currentQuote?.total_minor ?? chosenPlan.price_minor) }}</strong></dd>
      </dl>
      <Feedback :busy="busy" :error="error" /><div class="actions end"><button class="secondary" :disabled="busy" @click="chosenPlan = undefined">返回</button><button class="primary" :disabled="busy || (!!couponCode && !currentQuote)" @click="orderPlan(chosenPlan)">建立訂單</button></div>
    </Modal>

    <Modal v-if="checkout" title="訂單付款資訊" @close="checkout = undefined">
      <p>訂單 #{{ shortId(checkout.id) }} · 應付 <strong>{{ money(checkout.total_minor) }}</strong></p>
      <p v-if="checkout.coupon_code">原價 {{ money(checkout.subtotal_minor) }} · 折抵 {{ money(-BigInt(checkout.discount_minor)) }} · {{ checkout.coupon_code }}</p>
      <p v-if="deadline(checkout)" class="badge warning">{{ deadline(checkout) }}</p>
      <p v-if="checkout.status === 'PENDING_REVIEW'" class="message warning">轉帳審核中，請勿重複付款。</p>
      <p v-if="checkout.bank_account">原收款帳號（{{ checkout.bank_code }}）{{ checkout.bank_account }}</p>
      <template v-if="checkout.twqr">
        <p v-if="demo" class="message warning">示範 TWQR 採用虛構收款帳號。請勿轉帳，可直接回報示範末五碼。</p>
        <img v-if="qr" class="qr-code" :src="qr" alt="TWQR 轉帳 QR Code" width="276" height="276" />
        <p v-if="qrIssue" class="message warning">{{ qrIssue }}</p>
        <p v-if="!demo" class="quiet">請用銀行 App 掃描 TWQR，核對帳號及應付金額。銀行可能收取跨行手續費。</p>
        <details><summary>查看原始 TWQR</summary><code class="wrap">{{ checkout.twqr }}</code></details>
        <div class="actions end"><button v-if="checkout.status === 'PENDING_PAYMENT'" class="primary" @click="report(checkout)">已轉帳，回報末五碼</button></div>
      </template>
      <p v-else>此訂單無可用轉帳碼，請持訂單編號洽櫃檯確認付款方式。</p>
    </Modal>

    <Modal v-if="cohortPreview && selectedCohort" :title="'確認期班報名 — ' + selectedCohort.name" :locked="busy" @close="cohortPreview = undefined; selectedCohort = undefined">
      <p>共 <strong>{{ cohortPreview.session_count }} 堂</strong>，合計使用 <strong>{{ points(cohortPreview.total_points_charged) }}</strong>（總價值 {{ money(cohortPreview.total_value_charged_minor) }}）。</p>
      <ul class="allocation-list">
        <li v-for="s in cohortPreview.sessions" :key="s.session_id">
          <strong>{{ dateTime(s.starts_at) }}</strong> · {{ points(s.points_charged) }}
        </li>
      </ul>
      <Feedback :busy="busy" :error="error" />
      <div class="actions end">
        <button type="button" class="secondary" :disabled="busy" @click="cohortPreview = undefined; selectedCohort = undefined">返回</button>
        <button type="button" class="primary" :disabled="busy" @click="confirmCohortEnroll">確認整期報名</button>
      </div>
    </Modal>

    <Modal v-if="directTarget" :title="directTarget.kind === 'cohort' ? '期班學費直購' : '特別課門票直購'" :locked="busy" @close="directTarget = undefined">
      <p><strong>{{ directTarget.kind === 'cohort' ? directTarget.item.name : directTarget.item.special_title }}</strong></p>
      <p v-if="directTarget.item.active_direct_price_minor">
        售價：<strong>{{ money(directTarget.item.active_direct_price_minor) }}</strong>
        <span v-if="directTarget.item.is_early_bird" class="badge good">已套用早鳥價</span>
      </p>
      <form class="stack" @submit.prevent="submitDirectOrder">
        <label>折價券碼（選填）<input v-model="directCoupon" maxlength="32" autocapitalize="characters" autocomplete="off" placeholder="例如 WELCOME15" :disabled="busy" /></label>
        <div v-if="demo" class="actions">
          <button type="button" class="secondary small" :disabled="busy" @click="directCoupon = 'WELCOME15'">WELCOME15</button>
          <button type="button" class="secondary small" :disabled="busy" @click="directCoupon = 'SAVE500'">SAVE500</button>
        </div>
        <Feedback :busy="busy" :error="error" />
        <div class="actions end">
          <button type="button" class="secondary" :disabled="busy" @click="directTarget = undefined">返回</button>
          <button type="submit" class="primary" :disabled="busy">建立直購訂單並取得 TWQR</button>
        </div>
      </form>
    </Modal>

    <Modal v-if="cancelOrderTarget" title="確認取消未付訂單" :locked="busy" @close="cancelOrderTarget = undefined">
      <p>確定要取消「<strong>{{ cancelOrderTarget.plan_name || ('訂單 #' + shortId(cancelOrderTarget.id)) }}</strong>」（{{ money(cancelOrderTarget.total_minor) }}）嗎？</p>
      <p class="quiet">取消後將立即釋放折價券使用次數與對應保留名額。</p>
      <Feedback :busy="busy" :error="error" />
      <div class="actions end">
        <button type="button" class="secondary" :disabled="busy" @click="cancelOrderTarget = undefined">保留訂單</button>
        <button type="button" class="danger" :disabled="busy" @click="cancelMyOrder(cancelOrderTarget)">確認取消</button>
      </div>
    </Modal>

    <Modal v-if="proof" title="回報轉帳資訊" :locked="busy" @close="proof = undefined">
      <p>訂單 #{{ shortId(proof.id) }} · {{ money(proof.total_minor) }} · {{ statusLabel(proof.status) }}</p>
      <form class="stack" @submit.prevent="submitProof(proof)">
        <label>轉帳末五碼<input v-model="last5" inputmode="numeric" pattern="[0-9]{5}" maxlength="5" required /></label>
        <label>轉帳時間（台北）<input v-model="transferAt" type="datetime-local" step="any" required /></label>
        <Feedback :busy="busy" :error="error" /><button class="primary" :disabled="busy" type="submit">送出轉帳回報</button>
      </form>
    </Modal>
  </template>
</template>
