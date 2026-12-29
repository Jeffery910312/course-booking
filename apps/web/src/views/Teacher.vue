<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { CalendarDays, ClipboardCheck, Wallet } from 'lucide-vue-next'
import { get, write } from '../api/client'
import type { Attendance, Estimate, Session, Statement as PayStatement } from '../api/types'
import Account from '../components/Account.vue'
import Badge from '../components/Badge.vue'
import Empty from '../components/Empty.vue'
import Feedback from '../components/Feedback.vue'
import Modal from '../components/Modal.vue'
import Statement from '../components/Statement.vue'
import { dateTime, money, points, shortId, sum, today } from '../lib/format'
import { useAction, user } from '../lib/state'

const route = useRoute()
const router = useRouter()
const page = computed(() => String(route.params.page || 'schedule'))
const titles: Record<string, string> = { schedule: '我的課表', attendance: '點名與完課', stats: '授課統計', pay: '我的薪資' }
const schedule = ref<Session[]>([])
const estimate = ref<Estimate[]>([])
const actualAttendance = ref<Record<string, number>>({})
const statements = ref<PayStatement[]>([])
const users = ref<Attendance[]>([])
const choices = ref<Record<string, Attendance['status']>>({})
const selected = ref<Session>()
const statement = ref<PayStatement>()
const completeConfirm = ref(false)
const load = useAction()
const roster = useAction()
const { busy, error, notice, run } = useAction()
const isActual = (item: Session) => (item.actual_teacher_id ?? item.scheduled_teacher_id) === user.value?.teacher_id
const attendanceSessions = computed(() => schedule.value.filter(item => isActual(item) && item.status !== 'CANCELLED'))
const pending = computed(() => users.value.filter(item => item.status === 'CONFIRMED'))
const records = computed(() => pending.value.flatMap(item => {
  const status = choices.value[item.booking_id]
  return status === 'ATTENDED' || status === 'NO_SHOW' ? [{ booking_id: item.booking_id, status }] : []
}))
const totalPay = computed(() => sum(estimate.value, item => item.amount_minor))
const actualTotal = computed(() => estimate.value.every(item => item.session_id in actualAttendance.value)
  ? Object.values(actualAttendance.value).reduce((total, count) => total + count, 0)
  : undefined)

async function loadActualAttendance() {
  actualAttendance.value = {}
  const sessions = estimate.value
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
  schedule.value = (await get<Session[]>('/teachers/me/schedule'))
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
}
async function refresh() {
  await load.run(async () => {
    if (page.value === 'schedule' || page.value === 'attendance') {
      await loadSchedule()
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
function openRoster(session: Session) {
  selected.value = session
  users.value = []
  choices.value = {}
  return roster.run(async () => {
    users.value = await get<Attendance[]>('/teachers/me/sessions/' + session.id + '/students')
  })
}
function saveAttendance() {
  const session = selected.value
  if (!session || !records.value.length) return
  return run(async () => {
    const saved = await write<{ count: number }>('/teachers/me/sessions/' + session.id + '/attendance', { records: records.value })
    notice.value = '已登記 ' + saved.count + ' 筆點名。'
    await openRoster(session)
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
function showStatement(id: string) {
  return run(async () => { statement.value = await get<PayStatement>('/teachers/me/payroll/statements/' + id) })
}
</script>

<template>
  <Account v-if="page === 'account'" />
  <template v-else>
    <header class="page-head"><div><span class="eyebrow">教師空間</span><h1>{{ titles[page] }}</h1></div><button class="secondary small" :disabled="load.busy.value || busy || roster.busy.value" @click="refresh">重新整理</button></header>
    <Feedback :busy="load.busy.value" :error="load.error.value" />
    <Feedback v-if="!completeConfirm" :busy="busy" :error="error" :notice="notice" />

    <template v-if="page === 'schedule'">
      <section class="panel stack">
        <Empty v-if="!schedule.length && !load.busy.value" text="目前沒有排課或實際授課場次" />
        <article v-for="item in schedule" :key="item.id" class="session-row">
          <CalendarDays :size="23" />
          <div><h3>{{ item.name || '場次 #' + shortId(item.id) }}</h3><p>{{ dateTime(item.starts_at) }} 至 {{ dateTime(item.ends_at) }}</p>
            <small>{{ item.scheduled_teacher_id === user?.teacher_id ? '本人原排班' : '代課' }}{{ isActual(item) ? ' · 本人授課' : ' · 已改派' }}</small>
          </div>
          <div class="row-end"><Badge :value="item.status" /><button v-if="isActual(item) && item.status !== 'CANCELLED'" class="secondary small" @click="router.push({ path: '/teacher/attendance', query: { session: item.id } })">查看名單</button></div>
        </article>
      </section>
    </template>

    <template v-else-if="page === 'attendance'">
      <section class="panel stack">
        <label>實際授課場次
          <select :value="selected?.id ?? ''" :disabled="busy || roster.busy.value" @change="event => { const item = attendanceSessions.find(session => session.id === (event.target as HTMLSelectElement).value); if (item) openRoster(item); else selected = undefined }">
            <option value="">選擇場次</option>
            <option v-for="item in attendanceSessions" :key="item.id" :value="item.id">{{ dateTime(item.starts_at) }} · {{ item.name || shortId(item.id) }}</option>
          </select>
        </label>
        <Empty v-if="!attendanceSessions.length && !load.busy.value" text="沒有可點名的實際授課場次" />
        <Feedback :busy="roster.busy.value" :error="roster.error.value" />
        <template v-if="selected && !roster.error.value && !roster.busy.value">
          <div class="section-head"><h2>學生名單</h2><Badge :value="selected.status" /></div>
          <p v-if="Date.now() < Date.parse(selected.starts_at)" class="quiet">開課後即可送出點名。</p>
          <Empty v-if="!users.length" text="此場次沒有學生名單" />
          <article v-for="item in users" :key="item.booking_id" class="session-row">
            <ClipboardCheck :size="20" /><div><strong>{{ item.name }}</strong></div>
            <label v-if="item.status === 'CONFIRMED' && selected.status !== 'COMPLETED'" class="inline-select">
              <span class="sr-only">{{ item.name }} 點名狀態</span>
              <select v-model="choices[item.booking_id]" :disabled="busy"><option value="">未選擇</option><option value="ATTENDED">出席</option><option value="NO_SHOW">未到</option></select>
            </label>
            <Badge v-else :value="item.status" />
          </article>
          <div v-if="selected.status !== 'COMPLETED'" class="actions">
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
          <tr v-for="item in estimate" :key="item.session_id"><td>{{ dateTime(item.starts_at) }}<details v-if="item.rule_snapshot"><summary>計薪快照</summary><pre>{{ JSON.stringify(item.rule_snapshot, null, 2) }}</pre></details></td><td>{{ item.minutes }}</td><td>{{ item.people }}</td><td>{{ points(item.points) }}</td><td>{{ money(item.revenue_minor) }}</td><td>{{ money(item.amount_minor) }}</td></tr>
        </tbody></table></div>
      </section>
      <section class="panel stack"><h2>歷史薪資單</h2>
        <Empty v-if="!statements.length && !load.busy.value" text="目前沒有已核定或已發放薪資單" />
        <article v-for="item in statements" :key="item.id" class="session-row"><Wallet :size="21" /><div><h3>{{ item.period_start?.slice(0, 7) ?? '薪資單 #' + shortId(item.id) }}</h3><p>{{ money(item.net_minor) }}</p></div><div class="row-end"><Badge v-if="item.status" :value="item.status" /><button class="secondary small" :disabled="busy" @click="showStatement(item.id)">查看明細</button></div></article>
      </section>
    </template>

    <Modal v-if="statement" title="薪資單明細" @close="statement = undefined"><Statement :statement="statement" /></Modal>
    <Modal v-if="completeConfirm" title="確認完課" :locked="busy" @close="completeConfirm = false">
      <p>確認後將核銷課程點數，並鎖定這堂課的計薪快照。</p>
      <Feedback :busy="busy" :error="error" />
      <div class="actions end"><button class="secondary" :disabled="busy" @click="completeConfirm = false">返回</button><button class="primary" :disabled="busy" @click="complete">確認完課</button></div>
    </Modal>
  </template>
</template>
