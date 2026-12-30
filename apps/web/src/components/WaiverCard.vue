<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { get, RequestError, write } from '../api/client'
import type { WaiverSignature, WaiverStatus } from '../api/types'
import { dateTime } from '../lib/format'
import { useAction } from '../lib/state'
import Feedback from './Feedback.vue'
import WaiverTerms from './WaiverTerms.vue'
import Modal from './Modal.vue'

const status = ref<WaiverStatus>()
const open = ref(false)
const accepted = ref(false)
const action = useAction()
async function load() { status.value = await get<WaiverStatus>('/me/waiver') }
onMounted(() => action.run(load))
function sign() {
  const current = status.value?.current
  if (!current || !accepted.value) return
  return action.run(async () => {
    try {
      const signed = await write<WaiverSignature>('/me/waiver/sign', { version: current.version })
      status.value = { current, signed, needs_signing: false }
      open.value = false
    } catch (cause) {
      if (cause instanceof RequestError && cause.code === 'WAIVER_VERSION_MISMATCH') { accepted.value = false; await load() }
      throw cause
    }
  })
}
</script>
<template>
  <section class="panel stack" :class="{ 'message warning': status?.needs_signing }">
    <h2>{{ status?.needs_signing ? '請簽署最新教室安全與健康切結書（v' + status.current.version + '）' : '教室安全與健康切結書' }}</h2>
    <Feedback v-if="!open" :busy="action.busy.value" :error="action.error.value" />
    <button v-if="!status && action.error.value" type="button" class="secondary small" @click="action.run(load)">重新載入</button>
    <div v-if="status?.needs_signing"><button class="primary" type="button" @click="open = true; accepted = false">閱讀並簽署</button></div>
    <div v-else-if="status?.signed"><p class="badge good">已簽署 v{{ status.signed.version }} · {{ dateTime(status.signed.agreed_at) }}</p></div>
  </section>
  <Modal v-if="open && status" title="簽署教室安全與健康切結書" :locked="action.busy.value" @close="open = false">
    <form class="stack" @submit.prevent="sign">
      <WaiverTerms :waiver="status.current" />
      <label class="check-label"><input v-model="accepted" type="checkbox" required />我已詳閱並同意以上條款</label>
      <Feedback :busy="action.busy.value" :error="action.error.value" />
      <div><button type="submit" class="primary" :disabled="!accepted || action.busy.value">確認簽署</button></div>
    </form>
  </Modal>
</template>
