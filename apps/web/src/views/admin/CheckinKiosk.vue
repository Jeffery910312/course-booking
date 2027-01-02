<script setup lang="ts">
import Modal from '../../components/Modal.vue'
import PersonLabel from '../../components/PersonLabel.vue'
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import { get } from '../../api/client'
import type { CheckinBoard, CheckinResult } from '../../api/types'
import BrandMark from '../../components/BrandMark.vue'
import CheckinScanner from '../../components/CheckinScanner.vue'
import Feedback from '../../components/Feedback.vue'
import { dateTime } from '../../lib/format'
import { prepareCheckinSound } from '../../lib/sound'
import { selfCheckin as kiosk, useLatestRequest, useAction, lockKiosk, unlockKiosk } from '../../lib/state'

const sound = ref(true)
const scanner = ref<InstanceType<typeof CheckinScanner>>()
const board = ref<CheckinBoard>()
const state = useLatestRequest<CheckinBoard>()
type PublicResult = Pick<CheckinResult,'already_checked_in'|'masked_name'|'course_name'|'room_name'|'teacher_name'|'starts_at'>
const response = ref<PublicResult>()
const error = ref('')
const clock = ref(new Date())
const taipei = new Intl.DateTimeFormat('zh-TW',{ timeZone:'Asia/Taipei', dateStyle:'full', timeStyle:'medium', hourCycle:'h23' })
let timeout: number | undefined
let interval: number | undefined
const transition = useAction()
const unlocking = ref(false)
const password = ref('')
const email = ref('')
function clearFeedback() {
  window.clearTimeout(timeout)
  response.value = undefined
  error.value = ''
}
function focusBlank(event: MouseEvent) {
  if (!(event.target instanceof Element) || event.target.closest('button,a,input,select,textarea,label,summary,[contenteditable]')) return
  if (!window.getSelection()?.toString()) scanner.value?.focus()
}
function refresh() {
  return state.load(() => get<CheckinBoard>('/admin/checkin/today'), value => {
    board.value = kiosk.value ? { ...value, recent_checkins: [] } : value
  })
}
function checked(result: CheckinResult) {
  if (!kiosk.value) { void refresh(); return }
  clearFeedback()
  const { already_checked_in, masked_name, course_name, room_name, teacher_name, starts_at } = result
  // A single-character name cannot be partially masked.
  const publicName = result.kiosk && masked_name?.includes('○') ? masked_name : '○'
  response.value = { already_checked_in, masked_name: publicName, course_name, room_name, teacher_name, starts_at }
  timeout = window.setTimeout(clearFeedback,4000)
}
function failed(message: string) {
  if (!kiosk.value) return
  clearFeedback()
  error.value = message
  timeout = window.setTimeout(clearFeedback,5000)
}
function enter() {
  if (sound.value) prepareCheckinSound()
  return transition.run(async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.()
    } catch { /* The immersive layout works without fullscreen. */ }
    await lockKiosk()
  })
}
function cancelExit() {
  password.value = email.value = transition.error.value = ''
  unlocking.value = false
  void nextTick(() => scanner.value?.focus())
}
function exit() {
  return transition.run(async () => {
    try {
      await unlockKiosk(password.value, email.value)
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {})
    } finally { password.value = '' }
  })
}
function toggleSound() { sound.value = !sound.value; if (sound.value) prepareCheckinSound() }
const canWake = typeof navigator.wakeLock?.request === 'function'
const keepAwake = ref(false)
const wakeIssue = ref(false)
let wake: WakeLockSentinel | undefined
let wakeRevision = 0
async function syncWake() {
  const revision = ++wakeRevision
  wakeIssue.value = false
  if (!keepAwake.value || document.hidden) {
    const previous = wake
    wake = undefined
    await previous?.release().catch(() => {})
    return
  }
  if (wake && !wake.released) return
  try {
    const next = await navigator.wakeLock.request('screen')
    if (revision !== wakeRevision) { await next.release(); return }
    wake = next
    next.addEventListener('release', () => {
      if (wake === next && !document.hidden && keepAwake.value) wakeIssue.value = true
    })
  } catch { if (revision === wakeRevision) wakeIssue.value = true }
}
function resume() {
  void syncWake()
  if (document.hidden) return
  clock.value = new Date()
  void refresh()
  if (!unlocking.value) scanner.value?.focus()
}
onMounted(() => {
  document.addEventListener('visibilitychange', resume)
  void refresh()
  interval = window.setInterval(() => {
    clock.value = new Date()
    if (!kiosk.value && clock.value.getSeconds() % 30 === 0 && !state.busy.value) void refresh()
  },1000)
})
onUnmounted(() => {
  document.removeEventListener('visibilitychange', resume)
  keepAwake.value = false
  void syncWake()
  clearFeedback(); window.clearInterval(interval); state.reset() })
</script>

<template>
  <div v-if="!kiosk" class="stack" @click="focusBlank">
    <section class="panel stack">
      <div class="section-head"><span class="badge good">USB 掃碼器就緒（SUNMI NS010 / 鍵盤掃碼）</span><div class="actions">
        <label v-if="canWake" class="check-label"><input type="checkbox" v-model="keepAwake" @change="syncWake" />保持螢幕常亮<span v-if="wakeIssue" role="status">（暫不可用）</span></label>
        <button class="secondary small" :aria-pressed="sound" @click="toggleSound">提示音{{ sound ? '開啟' : '關閉' }}</button>
        <button class="secondary small" :disabled="state.busy.value" @click="refresh">重新整理</button>
        <button class="primary small" :disabled="transition.busy.value || !!scanner?.backlog" @click="enter">啟動自助報到看板</button>
      </div></div>
      <CheckinScanner ref="scanner" endpoint="/admin/checkin/scan" inline :sound="sound" @checked="checked" />
    </section>
    <Feedback :busy="state.busy.value" :error="transition.error.value || state.error.value" />
    <div v-if="board" class="card-grid">
      <section class="panel stack" aria-label="今日場次報到進度">
        <h2>今日場次報到進度</h2><p>{{ board.taipei_date }}（台北）</p>
        <p v-if="!board.sessions.length" class="quiet">今天沒有場次。</p>
        <article v-for="item in board.sessions" :key="item.id" class="session-progress stack">
          <div class="section-head"><h3>{{ item.special_title || item.course_name }}</h3><span v-if="item.window_open" class="badge good">報到中</span></div>
          <p>{{ dateTime(item.starts_at) }} · {{ item.teacher_name }}<template v-if="item.room_name"> · {{ item.room_name }}</template></p>
          <progress class="kpi-bar" :aria-label="item.course_name + ' 報到進度'" :value="item.checked_in_count" :max="Math.max(1,item.booked_count)" />
          <strong>{{ item.checked_in_count }} / {{ item.booked_count }} 已報到</strong>
        </article>
      </section>
      <section class="panel stack"><h2>今日最近 15 筆報到紀錄</h2>
        <p v-if="!board.recent_checkins.length" class="quiet">目前沒有報到紀錄。</p>
        <article v-for="item in board.recent_checkins" :key="item.booking_id" class="session-progress"><PersonLabel :person="item" :name="item.student_name" size="xs" /> <small>{{ item.member_no }}</small><p>{{ dateTime(item.checked_at) }} · {{ item.course_name }}<template v-if="item.room_name"> · {{ item.room_name }}</template></p></article>
      </section>
    </div>
  </div>
  <Teleport v-else to="body">
    <main class="self-checkin" aria-label="學員自助報到看板" @click="focusBlank">
      <div class="actions end self-controls"><label v-if="canWake" class="check-label"><input type="checkbox" v-model="keepAwake" @change="syncWake" />保持螢幕常亮<span v-if="wakeIssue" role="status">（暫不可用）</span></label>
        <button class="secondary small" :aria-pressed="sound" @click="toggleSound">音效{{ sound ? '開啟' : '關閉' }}</button><button class="secondary small" :disabled="!!scanner?.backlog" @click="unlocking = true">結束自助模式</button></div>
      <section class="self-content stack">
        <BrandMark /><time>{{ taipei.format(clock) }}</time>
        <Transition name="checkin-feedback" mode="out-in">
          <div v-if="response" key="response" class="message success" role="status">
            <h1>{{ response.already_checked_in ? '✅ 先前已報到' : '✅ 報到成功' }}</h1>
            <p class="student-mask">{{ response.masked_name }}</p>
            <h2>{{ response.course_name }}</h2>
            <p>{{ response.room_name || '教室請洽櫃檯' }} · {{ response.teacher_name }}</p>
            <p>{{ dateTime(response.starts_at) }} 上課</p>
          </div>
          <div v-else-if="error" key="error" class="message error" role="alert"><h1>無法完成報到</h1><p>{{ error }}</p></div>
          <div v-else key="welcome"><h1>歡迎報到</h1><p>請將手機「現場報到 QR」對準掃碼器</p></div>
        </Transition>
        <CheckinScanner ref="scanner" endpoint="/admin/checkin/scan" inline kiosk :sound="sound" @checked="checked" @failed="failed" @scanning="clearFeedback" />
      </section>
      <Modal v-if="unlocking" title="驗證工作人員身分以離開自助模式" :locked="transition.busy.value" @close="cancelExit">
        <form class="stack" autocomplete="off" @submit.prevent="exit">
          <label>工作人員信箱（選填，留空使用原帳號）<input v-model="email" type="email" autocomplete="off" /></label>
          <label>工作人員密碼<input v-model="password" autofocus type="password" maxlength="256" required autocomplete="off" /></label>
          <Feedback :error="transition.error.value" />
          <button class="primary" :disabled="transition.busy.value">驗證並離開</button>
        </form>
      </Modal>
    </main>
  </Teleport>
</template>

<style scoped>
.session-progress { border-top:1px solid var(--line); padding-block:.75rem; }
.self-checkin { position:fixed; inset:0; z-index:1000; overflow:auto; background:var(--bg); color:var(--ink); padding:1rem; display:grid; grid-template-rows:auto 1fr; }
.self-content { width:min(100%,46rem); margin:auto; text-align:center; padding-block:1rem; }
.self-content h1 { font-size:clamp(2rem,6vw,4.5rem); }
.self-content p { font-size:clamp(1rem,2.5vw,1.7rem); margin-block:.4rem; }
.self-content .student-mask { font-size:clamp(1.6rem,5vw,3.7rem); font-weight:800; }
.self-content :deep(.brand-mark) { justify-content:center; font-size:clamp(1.15rem,3vw,2rem); }
.self-content :deep(form) { width:min(100%,30rem); margin:auto; }
.checkin-feedback-enter-active,.checkin-feedback-leave-active { transition:opacity .15s ease; }
.checkin-feedback-enter-from,.checkin-feedback-leave-to { opacity:0; }
@media (prefers-reduced-motion:reduce) { .checkin-feedback-enter-active,.checkin-feedback-leave-active { transition:none; } }
</style>
