<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import QRCode from 'qrcode'
import { get } from '../api/client'
import type { CheckinCode } from '../api/types'
import { dateTime } from '../lib/format'
import { useAction } from '../lib/state'
import Feedback from './Feedback.vue'
import Modal from './Modal.vue'

const props = defineProps<{ id: string; title: string }>()
defineEmits<{ close: [] }>()
const data = ref<CheckinCode>()
const qr = ref('')
const now = ref(Date.now())
const copied = ref(false)
const remaining = computed(() => Math.max(0, Math.ceil((Date.parse(data.value?.expires_at ?? '') - now.value) / 1000) || 0))
const { busy, error, run } = useAction()
const timer = window.setInterval(() => { now.value = Date.now() }, 250)
onUnmounted(() => window.clearInterval(timer))
function refresh() {
  data.value = undefined
  qr.value = ''
  copied.value = false
  return run(async () => {
    const fresh = await get<CheckinCode>('/me/bookings/' + props.id + '/checkin-qr')
    qr.value = await QRCode.toDataURL(fresh.compact_token || fresh.token, { errorCorrectionLevel: 'M', width: 276, margin: 4, color: { dark: '#000000', light: '#ffffff' } })
    now.value = Date.now()
    data.value = fresh
  })
}
async function copy() {
  if (!data.value || !remaining.value) return
  try { await navigator.clipboard.writeText(data.value.compact_token || data.value.token); copied.value = true }
  catch { error.value = '無法使用剪貼簿，請選取下方報到碼複製。' }
}
onMounted(refresh)
</script>
<template>
  <Modal title="現場報到 QR" @close="$emit('close')">
    <h3>{{ title }}</h3>
    <Feedback :busy="busy" :error="error" />
    <template v-if="data">
      <p>{{ dateTime(data.starts_at) }} · 課前 45 分鐘起可報到</p>
      <template v-if="remaining">
        <img class="qr-code" :src="qr" alt="現場報到 QR Code" width="276" height="276" />
        <p>有效倒數 {{ Math.floor(remaining / 60) }}:{{ String(remaining % 60).padStart(2, '0') }}</p>
        <details><summary>顯示報到碼字串</summary><label>報到碼<input :value="data.compact_token || data.token" readonly @focus="($event.target as HTMLInputElement).select()" /></label></details>
      </template>
      <p v-else class="message warning">報到碼已到期，請重新整理 QR。</p>
    </template>
    <div class="actions"><button type="button" class="secondary" :disabled="busy" @click="refresh">重新整理 QR</button><button v-if="data && remaining" type="button" class="primary" @click="copy">{{ copied ? '已複製' : '複製報到碼' }}</button></div>
  </Modal>
</template>
