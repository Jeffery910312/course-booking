<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { CalendarDays, ClipboardCheck, Wallet } from 'lucide-vue-next'
import { get, write } from '../api/client'
import type { Attendance, Estimate, Room, Row, Session, Statement as PayStatement } from '../api/types'
import Account from '../components/Account.vue'
import AnnouncementBoard from '../components/AnnouncementBoard.vue'
import Badge from '../components/Badge.vue'
import CheckinScanner from '../components/CheckinScanner.vue'
import CalendarBoard from '../components/CalendarBoard.vue'
import DataTable from '../components/DataTable.vue'
import Empty from '../components/Empty.vue'
import Feedback from '../components/Feedback.vue'
import Modal from '../components/Modal.vue'
import Statement from '../components/Statement.vue'
import { dateTime, money, points, shortId, sum, today } from '../lib/format'
import { matchesRoom, minuteLabel, roomName, roomOptions } from '../lib/calendar'
import { autoCancelNotice } from '../lib/autoCancel'
import { useAction, useLatestRequest, user } from '../lib/state'

const route = useRoute()
type TeacherSession = Omit<Session, 'points_cost'> & { points_cost?: string }
const router = useRouter()
const page = computed(() => String(route.params.page || 'schedule'))
const titles: Record<string, string> = { schedule: '我的課表', attendance: '點名與完課', stats: '授課統計', pay: '我的薪資' }
const schedule = ref<TeacherSession[]>([])
const availability = ref<Row[]>([])
const timeOffs = ref<Row[]>([])
const weekdayNames = ['日', '一', '二', '三', '四', '五', '六']
const availabilityRows = computed(() => availability.value.map(item => ({ ...item, day: '週' + weekdayNames[Number(item.weekday)], hours: minuteLabel(Number(item.start_minute)) + ' – ' + minuteLabel(Number(item.end_minute)) })))
const rooms = ref<Room[]>([])
const roomFilter = ref('')
const courseMap = ref(new Map<string, { id: string; name: string; type: string }>())
const roomChoices = computed(() => roomOptions(schedule.value, rooms.value))
const scheduleDetail = ref<TeacherSession>()
const estimate = ref<Estimate[]>([])
const actualAttendance = ref<Record<string, number>>({})
const statements = ref<PayStatement[]>([])
const users = ref<Attendance[]>([])
const choices = ref<Record<string, string>>({})
const selected = ref<TeacherSession>()
const statement = ref<PayStatement>()
const completeConfirm = ref(false)
const load = useAction()
const roster = useLatestRequest<Attendance[]>()
const { busy, error, notice, run } = useAction()
const isActual = (item: TeacherSession) => (item.actual_teacher_id ?? item.scheduled_teacher_id) === user.value?.teacher_id
const scheduleLabel = (item: TeacherSession) => !isActual(item) ? '已改派' : item.scheduled_teacher_id === user.value?.teacher_id ? '本人原排班' : '代課'
const visibleSchedule = computed(() => schedule.value.filter(item => matchesRoom(item, roomFilter.value)))
function goToAttendance(item: TeacherSession) {
  scheduleDetail.value = undefined
  void router.push({ path: '/teacher/attendance', query: { session: item.id } })
}
const attendanceSessions = computed(() => schedule.value.filter(item => isActual(item) && item.status !== 'CANCELLED'))
const pending = computed(() => users.value.filter(item => !item.status || item.status === 'CONFIRMED'))
const records = computed(() => users.value.flatMap(item => {
  const status = choices.value[item.booking_id]
  return status !== item.status && (status === 'ATTENDED' || status === 'NO_SHOW') ? [{ booking_id: item.booking_id, status }] : []
}))
const totalPay = computed(() => sum(estimate.value, item => item.amount_minor))
const actualTotal = computed(() => estimate.value.every(item => item.session_id in actualAttendance.value)
  ? Object.values(actualAttendance.value).reduce((total, count) => total + count, 0)
  : undefined)

async function loadActualAttendance() {
  actualAttendance.value = {}
  const sessions = estimate.value.filter(item => {
    const count = item.rule_snapshot?.attended
    if (typeof count !== 'number') return true
    actualAttendance.value[item.session_id] = count
    return false
  })
  let failed = false
  for (let index = 0; index < sessions.length; index += 8) {
    const group = sessions.slice(index, index + 8)
    const results = await Promise.allSettled(group.map(async item => {
      const records = await get<Attendance[]>('/teachers/me/sessions/' + item.session_id + '/students')
      actualAttendance.value[item.session_id] = records.filter(record => record.status === 'ATTENDED').length
    }))
    if (results.some(item => item.status === 'rejected')) failed = true
  }
  if (failed) throw new Error('部分場次的實際出席人數暫時無法讀取。')
}

async function loadSchedule() {
  const [mine, directory, courses, published] = await Promise.all([
    get<(TeacherSession & { points_cost_override?: string })[]>('/teachers/me/schedule'),
    get<Room[]>('/rooms').catch(() => []),
    get<{ id: string; name: string; type: string }[]>('/courses').catch(() => []),
    get<Session[]>('/sessions').catch(() => []),
  ])
  rooms.value = directory
  courseMap.value = new Map(courses.map(course => [course.id, course]))
  const publicSessions = new Map(published.map(item => [item.id, item]))
  schedule.value = mine.map(item => {
    const current = publicSessions.get(item.id)
    return { ...item, name: item.name || current?.name || courseMap.value.get(item.course_id)?.name || '場次 #' + shortId(item.id),
      points_cost: item.points_cost ?? current?.points_cost ?? item.points_cost_override,
      room_name: roomName({ ...item, room_name: item.room_name || current?.room_name }, directory) }
  }).sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
}
async function refresh() {
  await load.run(async () => {
    if (page.value === 'schedule' || page.value === 'attendance') {
      await Promise.all([loadSchedule(), ...(page.value === 'schedule' ? [
        get<Row[]>('/teachers/me/availability').then(value => { availability.value = value }),
        get<Row[]>('/teachers/me/time-offs').then(value => { timeOffs.value = value }),
      ] : [])])
      const target = schedule.value.find(item => item.id === (selected.value?.id ?? route.query.session))
      if (page.value === 'attendance' && target && isActual(target)) await openRoster(target)
    }
    if (page.value === 'stats' || page.value === 'pay') {
      const jobs = [get<Estimate[]>('/teachers/me/payroll/estimate').then(value => { estimate.value = value })]
      if (page.value === 'pay') jobs.push(get<PayStatement[]>('/teachers/me/payroll/statements').then(value => { statements.value = value }))
      const failed = (await Promise.allSettled(jobs)).find(item => item.status === 'rejected')
      if (failed?.status === 'rejected') throw failed.reason
      if (page.value === 'stats') await loadActualAttendance()
    }
  })
}
onMounted(refresh)
function openRoster(session: TeacherSession) {
  selected.value = session
  users.value = []
  choices.value = {}
  return roster.load(() => get<Attendance[]>('/teachers/me/sessions/' + session.id + '/students'), value => { users.value = value; choices.value = Object.fromEntries(value.map(item => [item.booking_id, item.status ?? ''])) })
}
function markAllAttended() {
  choices.value = Object.fromEntries(users.value.map(item => [item.booking_id, 'ATTENDED']))
}
function saveAttendance() {
  const session = selected.value
  if (!session || !records.value.length) return
  return run(async () => {
    const saved = await write<{ count: number }>('/teachers/me/sessions/' + session.id + '/attendance', { records: records.value })
    notice.value = '已登記 ' + saved.count + ' 筆點名。'
    if (selected.value?.id === session.id) await openRoster(session)
  })
}
function complete() {
  const session = selected.value
  if (!session) return
  return run(async () => {
    await write('/teachers/me/sessions/' + session.id + '/complete')
    completeConfirm.value = false
    notice.value = '已完成課程並鎖定計薪快照。'
    await refresh()
  })
}
function showStatement(summary: PayStatement) {
  return run(async () => {
    const entry = await get<PayStatement>('/teachers/me/payroll/statements/' + summary.id)
    statement.value = { ...entry, period_start: entry.period_start ?? summary.period_start, period_end: entry.period_end ?? summary.period_end }
  })
}
</script>

<template>
  <Account v-if="page === 'account'" />
  <template v-else>
    <header class="page-head"><div><span class="eyebrow">教師空間</span><h1>{{ titles[page] }}</h1></div><button class="secondary small" :disabled="load.busy.value || busy || roster.busy.value" @click="refresh">重新整理</button></header>
    <AnnouncementBoard />
    <Feedback :busy="load.busy.value" :error="load.error.value" />
    <Feedback v-if="!completeConfirm" :busy="busy" :error="error" :notice="notice" />

    <template v-if="page === 'schedule'">
      <CalendarBoard :items="visibleSchedule" :label-for="scheduleLabel" :color-for="item => courseMap.get(item.course_id)?.type" @select="scheduleDetail = $event">
        <template #filters>
          <label class="calendar-filter"><span>篩選教室</span><select v-model="roomFilter"><option value="">所有教室</option><option v-for="room in roomChoices" :key="room.id" :value="room.id">{{ room.name }}</option></select></label>
        </template>
        <template #list>
        <Empty v-if="!visibleSchedule.length && !load.busy.value" text="目前沒有排課或實際授課場次" />
        <article v-for="item in visibleSchedule" :key="item.id" class="session-row">
          <CalendarDays :size="23" />
          <div><h3>{{ item.name || '場次 #' + shortId(item.id) }}</h3><p>{{ dateTime(item.starts_at) }} 至 {{ dateTime(item.ends_at) }}</p>
            <small>{{ scheduleLabel(item) }} · {{ item.room_name }}</small>
            <p v-if="autoCancelNotice(item)" class="message warning">{{ autoCancelNotice(item) }}</p>
          </div>
          <div class="row-end"><Badge :value="item.status" /><button class="secondary small" @click="scheduleDetail = item">場次詳情</button></div>
        </article>
        </template>
      </CalendarBoard>
      <section class="panel stack">
        <h2>我的固定可排時段與請假</h2>
        <h3>固定可排時段</h3><DataTable :rows="availabilityRows" :columns="{ day: '星期', hours: '時段', active: '啟用' }" />
        <h3>請假</h3><DataTable :rows="timeOffs" :columns="{ starts_at: '開始', ends_at: '結束', reason: '原因', active: '啟用' }" />
      </section>
      <Modal v-if="scheduleDetail" title="場次摘要" @close="scheduleDetail = undefined">
        <div class="section-head"><h3>{{ scheduleDetail.name }}</h3><Badge :value="scheduleDetail.status" /></div>
        <p>{{ dateTime(scheduleDetail.starts_at) }} – {{ dateTime(scheduleDetail.ends_at) }}</p>
        <p>{{ scheduleLabel(scheduleDetail) }} · {{ scheduleDetail.room_name }}</p>
        <p v-if="autoCancelNotice(scheduleDetail)" class="message warning">{{ autoCancelNotice(scheduleDetail) }}</p>
        <p v-if="scheduleDetail.points_cost != null">{{ points(scheduleDetail.points_cost) }}</p>
        <div v-if="isActual(scheduleDetail) && scheduleDetail.status !== 'CANCELLED'" class="actions end"><button type="button" class="primary" @click="goToAttendance(scheduleDetail)">點名與完課</button></div>
      </Modal>
    </template>

    <template v-else-if="page === 'attendance'">
      <div class="actions"><CheckinScanner endpoint="/teachers/me/checkin/scan" @checked="selected?.id === $event.session_id && openRoster(selected)" /></div>
      <section class="panel stack">
        <label>實際授課場次
          <select :value="selected?.id ?? ''" :disabled="busy" @change="event => { const item = attendanceSessions.find(session => session.id === (event.target as HTMLSelectElement).value); if (item) openRoster(item); else { roster.reset(); selected = undefined; users = []; choices = {} } }">
            <option value="">選擇場次</option>
            <option v-for="item in attendanceSessions" :key="item.id" :value="item.id">{{ dateTime(item.starts_at) }} · {{ item.name || shortId(item.id) }}</option>
          </select>
        </label>
        <Empty v-if="!attendanceSessions.length && !load.busy.value" text="沒有可點名的實際授課場次" />
        <Feedback :busy="roster.busy.value" :error="roster.error.value" />
        <template v-if="selected && !roster.error.value && !roster.busy.value">
          <div class="section-head"><h2>學生名單</h2><button v-if="selected.status === 'PUBLISHED' && users.length" class="secondary small" :disabled="busy" @click="markAllAttended">全部標記出席</button><Badge :value="selected.status" /></div>
          <p v-if="Date.now() < Date.parse(selected.starts_at)" class="quiet">開課後即可送出點名。</p>
          <Empty v-if="!users.length" text="此場次沒有學生名單" />
          <article v-for="item in users" :key="item.booking_id" class="session-row">
            <ClipboardCheck :size="20" /><div><strong>{{ item.name }}</strong> <small v-if="item.member_no">{{ item.member_no }}</small><span v-if="item.is_first_visit" class="badge good">🌟 初次到訪</span><p v-if="item.health_note" class="message warning wrap">⚠️ 教學安全備註 · {{ item.health_note }}</p></div>
            <label v-if="selected.status === 'PUBLISHED'" class="inline-select">
              <span class="sr-only">{{ item.name }} 點名狀態</span>
              <select v-model="choices[item.booking_id]" :disabled="busy"><option value="" disabled>未選擇</option><option value="ATTENDED">出席</option><option value="NO_SHOW">未到</option></select>
            </label>
            <Badge v-else :value="item.status || 'CONFIRMED'" />
          </article>
          <div v-if="selected.status === 'PUBLISHED'" class="actions">
            <button class="primary" :disabled="busy || !records.length || Date.now() < Date.parse(selected.starts_at)" @click="saveAttendance">送出點名（{{ records.length }}）</button>
            <button class="secondary" :disabled="busy || !!pending.length || Date.now() < Date.parse(selected.ends_at)" @click="completeConfirm = true; error = ''">完課確認</button>
          </div>
          <p v-if="selected.status !== 'COMPLETED'" class="quiet">下課且所有學生點名完成後，可確認完課並鎖定計薪快照。</p>
        </template>
      </section>
    </template>

    <template v-else-if="page === 'stats'">
      <section class="panel stack"><h2>{{ today().slice(0, 7) }} 已完課統計</h2>
        <div class="metrics"><div><small>堂數</small><strong>{{ estimate.length }} 堂</strong></div><div><small>授課分鐘</small><strong>{{ estimate.reduce((n, item) => n + item.minutes, 0) }} 分</strong></div><div><small>實際出席</small><strong>{{ actualTotal === undefined ? '—' : actualTotal + ' 人次' }}</strong></div></div>
      </section>
      <section class="panel stack"><h2>完課紀錄</h2>
        <Empty v-if="!estimate.length && !load.busy.value" text="本月尚無完課快照" />
        <article v-for="item in estimate" :key="item.session_id" class="session-row"><CalendarDays :size="20" /><div><h3>{{ dateTime(item.starts_at) }}</h3><p>{{ item.minutes }} 分鐘 · 出席 {{ actualAttendance[item.session_id] ?? '—' }} 人次</p></div></article>
      </section>
    </template>

    <template v-else-if="page === 'pay'">
      <section class="hero slim"><div><span>{{ today().slice(0, 7) }} 逐堂薪資預估</span><strong>{{ money(totalPay) }}</strong></div><Wallet class="hero-icon" :size="140" :stroke-width="0.7" /></section>
      <section class="panel stack"><h2>本月預估明細</h2>
        <Empty v-if="!estimate.length && !load.busy.value" text="本月尚無已完課的估算項目" />
        <div v-else class="table-scroll"><table><thead><tr><th>授課時間</th><th>分鐘</th><th>計薪人次</th><th>點數</th><th>課程收入</th><th>授課費</th></tr></thead><tbody>
          <tr v-for="item in estimate" :key="item.session_id">
            <td>
              {{ dateTime(item.starts_at) }}
              <div v-if="item.rule_snapshot?.guarantee_applied" class="actions">
                <span class="badge good">已套用保底</span>
                <small class="quiet">原始計算 {{ money(item.rule_snapshot.computed_minor ?? '0') }}</small>
              </div>
              <details v-if="item.rule_snapshot"><summary>計薪快照</summary><pre>{{ JSON.stringify(item.rule_snapshot, null, 2) }}</pre></details>
            </td>
            <td>{{ item.minutes }}</td>
            <td>{{ item.people }}<small v-if="item.rule_snapshot?.attended != null" class="quiet">（出席 {{ item.rule_snapshot.attended }}）</small></td>
            <td>{{ points(item.points) }}</td>
            <td>{{ money(item.revenue_minor) }}</td>
            <td><strong>{{ money(item.amount_minor) }}</strong></td>
          </tr>
        </tbody></table></div>
      </section>
      <section class="panel stack"><h2>歷史薪資單</h2>
        <Empty v-if="!statements.length && !load.busy.value" text="目前沒有已核定或已發放薪資單" />
        <article v-for="item in statements" :key="item.id" class="session-row"><Wallet :size="21" /><div><h3>{{ item.period_start?.slice(0, 7) ?? '薪資單 #' + shortId(item.id) }}</h3><p>{{ money(item.net_minor) }}</p></div><div class="row-end"><Badge v-if="item.status" :value="item.status" /><button class="secondary small" :disabled="busy" @click="showStatement(item)">查看明細</button></div></article>
      </section>
    </template>

    <Modal v-if="statement" title="薪資單明細" @close="statement = undefined"><Statement :statement="statement" :teacher-account="user?.email" /></Modal>
    <Modal v-if="completeConfirm" title="確認完課" :locked="busy" @close="completeConfirm = false">
      <p>確認後將核銷課程點數，並鎖定這堂課的計薪快照。</p>
      <Feedback :busy="busy" :error="error" />
      <div class="actions end"><button class="secondary" :disabled="busy" @click="completeConfirm = false">返回</button><button class="primary" :disabled="busy" @click="complete">確認完課</button></div>
    </Modal>
  </template>
</template>
