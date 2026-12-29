<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { get, write } from '../api/client'
import { useAction } from '../lib/state'
import Feedback from './Feedback.vue'

type Health = { health_note: string; emergency_contact_name: string | null; emergency_contact_phone: string | null }
const form = reactive({ health_note: '', emergency_contact_name: '', emergency_contact_phone: '' })
const ready = ref(false)
const { busy, error, notice, run } = useAction()
function load() {
  return run(async () => {
    const profile = await get<Health>('/me/profile')
    form.health_note = profile.health_note ?? ''
    form.emergency_contact_name = profile.emergency_contact_name ?? ''
    form.emergency_contact_phone = profile.emergency_contact_phone ?? ''
    ready.value = true
  })
}
function save() {
  return run(async () => {
    await write('/me/profile', {
      health_note: form.health_note.trim(),
      emergency_contact_name: form.emergency_contact_name.trim() || null,
      emergency_contact_phone: form.emergency_contact_phone.trim() || null,
    }, 'PATCH')
  }, '已更新健康告知與緊急聯絡人。')
}
onMounted(load)
</script>

<template>
  <section class="panel stack">
    <h2>健康告知與緊急聯絡人</h2>
    <Feedback :busy="busy" :error="error" :notice="notice" />
    <button v-if="!ready && error" class="secondary small" @click="load">重新載入</button>
    <form v-if="ready" class="stack" @submit.prevent="save">
      <label>傷病／教學注意事項<textarea v-model="form.health_note" maxlength="4000" rows="3" /></label>
      <p class="quiet">授課老師點名時可查看此備註。</p>
      <div class="form-grid">
        <label>緊急聯絡人姓名<input v-model="form.emergency_contact_name" maxlength="240" /></label>
        <label>緊急聯絡人電話<input v-model="form.emergency_contact_phone" type="tel" maxlength="240" /></label>
      </div>
      <div><button type="submit" class="primary" :disabled="busy">儲存</button></div>
    </form>
  </section>
</template>
