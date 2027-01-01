<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { get, RequestError } from '../api/client'
import type { WaiverTemplate } from '../api/types'
import { register, useAction } from '../lib/state'
import Feedback from './Feedback.vue'
import WaiverTerms from './WaiverTerms.vue'

const emit = defineEmits<{ registered: [] }>()
const form = reactive({ name: '', nickname: '', email: '', password: '', phone: '', health_note: '', emergency_contact_name: '', emergency_contact_phone: '' })
const accepted = ref(false)
const waiver = ref<WaiverTemplate>()
const action = useAction()
async function loadWaiver() {
  accepted.value = false
  waiver.value = undefined
  waiver.value = await get<WaiverTemplate>('/public/waiver')
}
onMounted(() => action.run(loadWaiver))
function submit() {
  const version = waiver.value?.version
  if (!accepted.value || !version) return
  return action.run(async () => {
    try {
      await register({
        name: form.name.trim(), nickname: form.nickname.trim(), email: form.email.trim(), password: form.password,
        phone: form.phone.trim() || null, health_note: form.health_note.trim(),
        emergency_contact_name: form.emergency_contact_name.trim() || null,
        emergency_contact_phone: form.emergency_contact_phone.trim() || null,
        waiver_accepted: true, waiver_version: version,
      })
    } catch (cause) {
      if (cause instanceof RequestError && cause.code === 'WAIVER_VERSION_MISMATCH') {
        await loadWaiver()
        throw new Error('切結書已更新，請重新閱讀最新版並勾選同意後再註冊。')
      }
      throw cause
    } finally {
      form.password = ''
    }
    emit('registered')
  })
}
</script>
<template>
  <h1>新會員註冊</h1>
  <form class="stack" @submit.prevent="submit">
    <label>本名（必填，供老師點名與核帳使用）<input v-model.trim="form.name" autocomplete="name" maxlength="120" required /></label>
    <label>暱稱（選填）<input v-model.trim="form.nickname" autocomplete="nickname" maxlength="60" /></label>
    <label>電子郵件<input v-model.trim="form.email" autocomplete="email" type="email" required /></label>
    <label>密碼（至少 12 字元）<input v-model="form.password" autocomplete="new-password" type="password" minlength="12" maxlength="256" required /></label>
    <label>手機（選填）<input v-model.trim="form.phone" autocomplete="tel" type="tel" maxlength="240" /></label>
    <label>健康／傷病告知（選填）<textarea v-model="form.health_note" maxlength="4000" rows="3" /><small class="quiet">提供授課老師作為課前安全參考。</small></label>
    <label>緊急聯絡人姓名（選填）<input v-model.trim="form.emergency_contact_name" maxlength="240" /></label>
    <label>緊急聯絡人電話（選填）<input v-model.trim="form.emergency_contact_phone" type="tel" maxlength="240" /></label>
    <template v-if="waiver">
      <WaiverTerms :waiver="waiver" />
      <label class="check-label"><input v-model="accepted" type="checkbox" required />我已詳閱並同意以上教室安全與預約規範同意書</label>
    </template>
    <button v-if="!waiver && action.error.value" class="secondary" type="button" @click="action.run(loadWaiver)">重新載入切結書</button>
    <Feedback :busy="action.busy.value" :error="action.error.value" />
    <button type="submit" class="primary" :disabled="action.busy.value || !waiver || !accepted">同意並註冊</button>
  </form>
</template>
