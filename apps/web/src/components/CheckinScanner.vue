<script setup lang="ts">
import { nextTick, onUnmounted, ref, watch } from 'vue'
import { demoCheckinToken, RequestError, write } from '../api/client'
import type { CheckinResult } from '../api/types'
import { dateTime } from '../lib/format'
import { useAction } from '../lib/state'
import Feedback from './Feedback.vue'
import Modal from './Modal.vue'

const props = defineProps<{ startOpen?: boolean; endpoint: '/admin/checkin/scan' | '/teachers/me/checkin/scan' }>()
const emit = defineEmits<{ checked: [result: CheckinResult] }>()
type Detector = { detect(video: HTMLVideoElement): Promise<{ rawValue: string }[]> }
const Detector = (window as Window & { BarcodeDetector?: new (options: { formats: string[] }) => Detector }).BarcodeDetector
const policy = (document as Document & { permissionsPolicy?: { allowsFeature(name: string): boolean }; featurePolicy?: { allowsFeature(name: string): boolean } })
const canCamera = Boolean(Detector && typeof navigator.mediaDevices?.getUserMedia === 'function' && (policy.permissionsPolicy ?? policy.featurePolicy)?.allowsFeature('camera') !== false)
const demo = import.meta.env.VITE_DEMO_MODE === 'true'
const open = ref(Boolean(props.startOpen))
watch(() => props.startOpen, value => { if (value) open.value = true })
const token = ref('')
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
onUnmounted(stopCamera)
function submit() {
  const code = token.value.trim()
  if (!code || busy.value) return
  stopCamera()
  result.value = undefined
  return run(async () => {
    try {
      result.value = await write<CheckinResult>(props.endpoint, { token: code })
      token.value = ''
      emit('checked', result.value)
    } catch (cause) {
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
  try { token.value = await demoCheckinToken() }
  catch { error.value = '目前沒有可用的示範報到碼。' }
}
</script>
<template>
  <button type="button" class="secondary" @click="open = true">掃描報到 QR</button>
  <Modal v-if="open" title="現場掃碼報到" :locked="busy" @close="close">
    <div v-if="result" class="stack">
      <div v-if="result.health_note" class="message warning"><strong>⚠️ 傷病／健康備註</strong><p class="wrap">{{ result.health_note }}</p></div>
      <div class="section-head"><strong>{{ result.student_name }} {{ result.member_no }}</strong><span v-if="result.is_first_visit" class="badge good">🌟 初次到訪</span></div>
      <p class="message success" role="status">{{ result.already_checked_in ? '先前已報到（冪等）' : '報到成功' }} · {{ result.course_name }} · {{ dateTime(result.starts_at) }}</p>
    </div>
    <form class="stack" @submit.prevent="submit">
      <Feedback :busy="busy" :error="error || cameraError" />
      <video v-if="camera" ref="video" playsinline muted style="max-width: 100%" />
      <div class="actions">
        <button v-if="canCamera && !camera" type="button" class="secondary small" :disabled="busy" @click="startCamera">開啟相機掃描</button>
        <button v-if="camera" type="button" class="secondary small" @click="stopCamera">關閉相機</button>
        <button v-if="demo" type="button" class="secondary small" :disabled="busy" @click="fillDemo">帶入示範報到碼</button>
      </div>
      <label>報到碼<input v-model="token" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="掃碼槍輸入或貼上完整報到碼" required :disabled="busy" /></label>
      <div><button type="submit" class="primary" :disabled="busy || !token.trim()">確認報到</button></div>
    </form>
  </Modal>
</template>
