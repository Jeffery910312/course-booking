<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { get, write } from '../../api/client'
import type { Row } from '../../api/types'
import Command from '../../components/Command.vue'
import DataTable from '../../components/DataTable.vue'
import Feedback from '../../components/Feedback.vue'
import Modal from '../../components/Modal.vue'
import ResourceEditor from '../../components/ResourceEditor.vue'
import { useCommand } from '../../lib/commands'
import { reason, textField, type Field } from '../../lib/forms'
import { useAction } from '../../lib/state'
const tab = ref('students')
const claims = ref<{ user_id: string; email: string; created_at: string }[]>([])
const code = ref<string>()
const codeTitle = ref('一次性認領碼')
const codeHint = ref('')
const copied = ref(false)
const replayed = ref(false)
const { busy, error, notice, run } = useAction()
const { command, confirm, post } = useCommand()
const editFields = [textField('name', '姓名'), textField('phone', '電話', true)]
const fields: Field[] = [{ key: 'email', label: '電子郵件', type: 'email' }, ...editFields]
function refresh() { return run(async () => { claims.value = await get<typeof claims.value>('/admin/claims') }) }
onMounted(refresh)
function issue(id: string, email: string) {
  post<{ code: string | null }>('/admin/claims/' + id + '/issue', {
    title: '核發一次性認領碼', description: '請先核對 ' + email + ' 的身分。重新核發後，先前的認領碼會失效。', fields: [reason], button: '核發認領碼',
  }, result => {
    codeTitle.value = '一次性認領碼'
    codeHint.value = '認領碼有效 15 分鐘，請私下交付本人至「認領帳號／重設密碼」頁設定密碼。關閉此視窗後將無法再次查閱此碼。'
    copied.value = false
    code.value = result.code ?? undefined
    replayed.value = !result.code
  })
}
function resetPassword(row: Row) {
  const userId = String(row.user_id ?? '')
  if (!userId) return
  post<{ code: string | null }>('/admin/users/' + userId + '/reset-password', {
    title: '重設密碼（核發一次性碼）',
    description: '將立即登出 ' + String(row.email ?? row.name) + ' 的所有裝置，並核發 15 分鐘有效的一次性重設碼。',
    fields: [reason],
    destructive: true,
    button: '核發重設碼',
  }, result => {
    codeTitle.value = '一次性重設密碼碼'
    codeHint.value = '重設碼有效 15 分鐘，請私下交付本人前往登入頁的「認領帳號／重設密碼」設定新密碼。關閉後將無法再次查閱。'
    copied.value = false
    code.value = result.code ?? undefined
    replayed.value = !result.code
  })
}
function setUserStatus(row: Row, nextStatus: 'SUSPENDED' | 'ACTIVE', reloadRows: () => Promise<void>) {
  const userId = String(row.user_id ?? '')
  if (!userId) return
  const suspending = nextStatus === 'SUSPENDED'
  confirm({
    title: suspending ? '停權帳號' : '恢復啟用帳號',
    description: suspending
      ? '停權「' + String(row.name ?? row.email) + '」後，該帳號將無法登入，且會立即踢除所有已登入裝置。'
      : '恢復啟用「' + String(row.name ?? row.email) + '」後，該帳號可重新登入使用系統。',
    fields: [reason],
    destructive: suspending,
    button: suspending ? '確認停權' : '確認恢復啟用',
  }, async body => {
    await write('/admin/users/' + userId + '/status', { status: nextStatus, reason: body.reason })
    await reloadRows()
    notice.value = suspending ? '已停權帳號並撤銷其所有登入工作階段。' : '已恢復啟用帳號。'
  })
}
async function copyCode() {
  if (!code.value || !navigator.clipboard) return
  try {
    await navigator.clipboard.writeText(code.value)
    copied.value = true
  } catch {
    copied.value = false
  }
}
</script>
<template>
  <div class="tabs"><button v-for="item in [{ id: 'students', name: '學生' }, { id: 'teachers', name: '老師' }, { id: 'claims', name: '認領申請' }]" :key="item.id" type="button" :class="{ active: tab === item.id }" @click="tab = item.id; if (tab === 'claims') refresh()">{{ item.name }}</button></div>
  <Feedback v-if="notice" :busy="false" error="" :notice="notice" />
  <ResourceEditor v-if="tab !== 'claims'" :key="tab" :title="tab === 'students' ? '學生名冊' : '老師名冊'" :path="'/admin/' + tab" :fields="fields" :edit-fields="editFields" :columns="{ name: '姓名', email: '電子郵件', phone: '電話', status: '狀態' }">
    <template #actions="{ row, refresh: reloadRows }">
      <button v-if="row.status === 'ACTIVE'" type="button" class="secondary small" @click="resetPassword(row)">重設密碼</button>
      <button v-if="row.status === 'ACTIVE'" type="button" class="danger small" @click="setUserStatus(row, 'SUSPENDED', reloadRows)">停權</button>
      <button v-if="row.status === 'SUSPENDED'" type="button" class="primary small" @click="setUserStatus(row, 'ACTIVE', reloadRows)">恢復啟用</button>
    </template>
  </ResourceEditor>
  <section v-else class="panel stack">
    <div class="section-head"><h2>待認領申請</h2><button class="secondary small" :disabled="busy" @click="refresh">重新整理</button></div>
    <Feedback :busy="busy" :error="error" />
    <DataTable :rows="claims" :columns="{ email: '電子郵件', created_at: '申請時間' }">
      <template #actions="{ row }"><button class="primary small" @click="issue(String((row as { user_id: string }).user_id), String((row as { email: string }).email))">核發認領碼</button></template>
    </DataTable>
  </section>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
  <Modal v-if="code || replayed" :title="codeTitle" @close="code = undefined; replayed = false">
    <template v-if="code">
      <p class="message warning">{{ codeHint }}</p>
      <code class="claim-code">{{ code }}</code>
    </template>
    <p v-else>原操作已成功。一次性碼已隱藏，若遺失請重新核發。</p>
    <div class="actions end">
      <button v-if="code" type="button" class="secondary" @click="copyCode">{{ copied ? '已複製' : '複製代碼' }}</button>
      <button class="primary" @click="code = undefined; replayed = false">完成</button>
    </div>
  </Modal>
</template>
