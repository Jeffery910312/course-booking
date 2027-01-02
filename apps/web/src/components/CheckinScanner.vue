<script setup lang="ts">
import PersonLabel from './PersonLabel.vue'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { demoCheckinToken, RequestError, write } from '../api/client'
import type { CheckinResult } from '../api/types'
import { dateTime } from '../lib/format'
import { useAction } from '../lib/state'
import { playCheckinSound, prepareCheckinSound } from '../lib/sound'
import Feedback from './Feedback.vue'
import Modal from './Modal.vue'

const props = defineProps<{ startOpen?: boolean; inline?: boolean; kiosk?: boolean; sound?: boolean; endpoint: '/admin/checkin/scan' | '/teachers/me/checkin/scan' }>()
const emit = defineEmits<{ checked: [result: CheckinResult]; failed: [message: string]; scanning: [] }>()
type Detector = { detect(video: HTMLVideoElement): Promise<{ rawValue: string }[]> }
const Detector = (window as Window & { BarcodeDetector?: new (options: { formats: string[] }) => Detector }).BarcodeDetector
const policy = (document as Document & { permissionsPolicy?: { allowsFeature(name: string): boolean }; featurePolicy?: { allowsFeature(name: string): boolean } })
const canCamera = Boolean(Detector && typeof navigator.mediaDevices?.getUserMedia === 'function' && (policy.permissionsPolicy ?? policy.featurePolicy)?.allowsFeature('camera') !== false)
const demo = import.meta.env.VITE_DEMO_MODE === 'true'
const open = ref(Boolean(props.startOpen))
watch(() => props.startOpen, value => { if (value) open.value = true })
const token = ref('')
const inputEl = ref<HTMLInputElement>()
const continuous = ref(true)
const audible = ref(true)
const soundOn = computed(() => props.inline ? props.sound === true : audible.value)
const nonAscii = computed(() => /[^\x20-\x7e]/.test(token.value))
const composing = ref(false)
let active = true
function focus() { void nextTick(() => inputEl.value?.focus({ preventScroll: true })) }

watch(open, value => { if (value) focus() }, { flush:'post' })
onMounted(() => { if (open.value || props.inline) focus() })
const result = ref<CheckinResult>()
const video = ref<HTMLVideoElement>()
const camera = ref(false)
const cameraError = ref('')
const { busy, error, run } = useAction()
let stream: MediaStream | undefined
let timer: number | undefined
let generation = 0

function stopCamera() {
  generation++
  window.clearTimeout(timer)
  stream?.getTracks().forEach(track => track.stop())
  stream = undefined
  camera.value = false
}
function close() {
  stopCamera()
  token.value = ''
  result.value = undefined
  error.value = ''
  cameraError.value = ''
  open.value = false
}
const queue = ref<string[]>([])
const backlog = computed(() => queue.value.length + Number(busy.value))
const overflow = ref(false)
onUnmounted(() => { active = false; queue.value = []; stopCamera() })
function submit() {
  const code = token.value.trim()
  if (!code || nonAscii.value || composing.value) return
  if (soundOn.value) prepareCheckinSound()
  token.value = ''
  if (inputEl.value) inputEl.value.value = ''
  if (props.inline || continuous.value) focus()
  stopCamera()
  if (backlog.value >= 20) {
    overflow.value = true
    if (soundOn.value) playCheckinSound('error')
    return
  }
  queue.value.push(code)
  return drain()
}
defineExpose({ focus, backlog })
let draining = false
async function drain() {
  if (draining) return
  draining = true
  try {
    while (active && queue.value.length) {
      const code = queue.value.shift()!
      emit('scanning')
      result.value = undefined
      await scanOne(code)
    }
  } finally {
    draining = false
    if (active && (props.inline || continuous.value)) focus()
  }
}
function scanOne(code: string) {
  return run(async () => {
    try {
      const response = await write<CheckinResult>(props.endpoint, props.kiosk ? { token:code, kiosk:true } : { token:code })
      if (!active) return
      if (soundOn.value) playCheckinSound(response.already_checked_in ? 'repeat' : 'success')
      if (!props.kiosk) result.value = response
      emit('checked', response)
    } catch (cause) {
      if (!active) return
      if (soundOn.value) playCheckinSound('error')
      if (props.kiosk) {
        const messages: Record<string,string> = {
          CHECKIN_TOKEN_EXPIRED:'報到碼已過期，請在手機重新整理 QR。',
          CHECKIN_TOO_EARLY:'尚未進入課前 45 分鐘的報到時段。',
          INVALID_CHECKIN_TOKEN:'無法辨識此報到碼，請重新掃描。',
          SESSION_ENDED:'場次已結束，請洽櫃檯。',
        }
        emit('failed', cause instanceof RequestError ? messages[cause.code] ?? '暫時無法報到，請洽櫃檯。' : '暫時無法報到，請洽櫃檯。')
        return
      }
      if (cause instanceof RequestError && cause.code === 'FORBIDDEN' && props.endpoint.startsWith('/teachers/')) {
        throw new Error('此場次並非您的授課場次，請由實際授課老師或櫃檯報到。')
      }
      throw cause
    }
  })
}
async function startCamera() {
  if (!Detector || !canCamera || camera.value) return
  cameraError.value = ''
  camera.value = true
  const id = ++generation
  try {
    const acquired = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
    if (id !== generation) { acquired.getTracks().forEach(track => track.stop()); return }
    stream = acquired
    const detector = new Detector({ formats: ['qr_code'] })
    await nextTick()
    if (!video.value || id !== generation) return
    video.value.srcObject = stream
    await video.value.play()
    const scan = async () => {
      if (id !== generation || !video.value) return
      try {
        const found = (await detector.detect(video.value))[0]?.rawValue
        if (id !== generation) return
        if (found) { token.value = found; void submit(); return }
        timer = window.setTimeout(scan, 200)
      } catch {
        if (id === generation) { stopCamera(); cameraError.value = '無法辨識相機畫面，請改用掃碼槍或貼上報到碼。' }
      }
    }
    void scan()
  } catch {
    if (id === generation) { stopCamera(); cameraError.value = '無法開啟相機，請確認權限，或改用掃碼槍與貼碼。' }
  }
}
async function fillDemo() {
  try {
    token.value = await demoCheckinToken()
    if (props.inline) await submit()
    else focus()
  }
  catch { if (props.kiosk) emit('failed','目前沒有可用的示範報到碼。'); else error.value = '目前沒有可用的示範報到碼。' }
}
</script>
<template>
  <button v-if="!inline" type="button" class="secondary" @click="open = true">掃描報到 QR</button>
  <component :is="inline ? 'div' : Modal" v-if="inline || open" v-bind="inline ? {} : { title:'現場掃碼報到', locked:busy }" @close="close">
    <div v-if="!kiosk && result" class="stack">
      <div v-if="result.health_note" class="message warning"><strong>⚠️ 傷病／健康備註</strong><p class="wrap">{{ result.health_note }}</p></div>
      <div class="section-head"><PersonLabel :person="result" :name="result.student_name" size="md" /><small>{{ result.member_no }}</small><span v-if="result.is_first_visit" class="badge good">🌟 初次到訪</span></div>
      <p class="message success" role="status">{{ result.already_checked_in ? '先前已報到（冪等）' : '報到成功' }} · {{ result.course_name }} · {{ dateTime(result.starts_at) }} · {{ result.teacher_name }}<template v-if="result.room_name"> · {{ result.room_name }}</template></p>
    </div>
    <form class="stack" :aria-busy="busy" @submit.prevent="submit">
      <div v-if="!inline" class="actions">
        <label class="check-label"><input type="checkbox" v-model="continuous" />連掃模式（NS010 掃碼盒）</label>
        <label class="check-label"><input type="checkbox" v-model="audible" @change="audible && prepareCheckinSound()" />提示音</label>
      </div>
      <small v-if="backlog" role="status">報到處理中 · 待處理 {{ backlog }} 筆（含送出中）</small>
      <div v-if="overflow" class="message error" role="alert">佇列已滿，請稍候重新掃描未受理的報到碼。<button type="button" class="secondary small" @click="overflow = false">知道了</button></div>
      <Feedback v-if="!kiosk" :busy="busy" :error="error || cameraError" />
      <video v-if="camera" ref="video" playsinline muted style="max-width: 100%" />
      <div class="actions">
        <button v-if="!kiosk && canCamera && !camera" type="button" class="secondary small" :disabled="busy" @click="startCamera">開啟相機掃描</button>
        <button v-if="camera" type="button" class="secondary small" @click="stopCamera">關閉相機</button>
        <button v-if="demo" type="button" class="secondary small" :disabled="busy" @click="fillDemo">{{ kiosk ? '模擬學員掃碼' : '帶入示範報到碼' }}</button>
      </div>
      <details v-if="kiosk"><summary>手動貼碼／測試</summary><p>可在下方感應列貼上或輸入完整報到碼，再按 Enter。</p></details>
      <label>{{ kiosk ? '掃碼感應列' : '報到碼' }}<input ref="inputEl" v-model="token" @keydown.enter.prevent="submit" autofocus autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="掃碼槍輸入或貼上完整報到碼" required @compositionstart="composing = true" @compositionend="composing = false" /></label>
      <p v-if="nonAscii" class="message warning" role="alert">偵測到中文或全形輸入，使用 SUNMI NS010 等 USB 掃碼盒請將電腦輸入法切為英文半形。</p>
      <div v-if="!kiosk"><button type="submit" class="primary" :disabled="!token.trim() || nonAscii">確認報到</button></div>
    </form>
  </component>
</template>
