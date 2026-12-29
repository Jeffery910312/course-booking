<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { get } from '../../api/client'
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
const replayed = ref(false)
const { busy, error, run } = useAction()
const { command, post } = useCommand()
const editFields = [textField('name', '姓名'), textField('phone', '電話', true)]
const fields: Field[] = [{ key: 'email', label: '電子郵件', type: 'email' }, ...editFields]
function refresh() { return run(async () => { claims.value = await get<typeof claims.value>('/admin/claims') }) }
onMounted(refresh)
function issue(id: string, email: string) {
  post<{ code: string | null }>('/admin/claims/' + id + '/issue', {
    title: '核發一次性認領碼', description: '請先核對 ' + email + ' 的身分。重新核發後，先前的認領碼會失效。', fields: [reason], button: '核發認領碼',
  }, result => {
    code.value = result.code ?? undefined
    replayed.value = !result.code
  })
}
</script>
<template>
  <div class="tabs"><button v-for="item in [{ id: 'students', name: '學生' }, { id: 'teachers', name: '老師' }, { id: 'claims', name: '認領申請' }]" :key="item.id" type="button" :class="{ active: tab === item.id }" @click="tab = item.id; if (tab === 'claims') refresh()">{{ item.name }}</button></div>
  <ResourceEditor v-if="tab !== 'claims'" :key="tab" :title="tab === 'students' ? '學生名冊' : '老師名冊'" :path="'/admin/' + tab" :fields="fields" :edit-fields="editFields" :columns="{ name: '姓名', email: '電子郵件', phone: '電話', status: '狀態' }" />
  <section v-else class="panel stack">
    <div class="section-head"><h2>待認領申請</h2><button class="secondary small" :disabled="busy" @click="refresh">重新整理</button></div>
    <Feedback :busy="busy" :error="error" />
    <DataTable :rows="claims" :columns="{ email: '電子郵件', created_at: '申請時間' }">
      <template #actions="{ row }"><button class="primary small" @click="issue(String((row as { user_id: string }).user_id), String((row as { email: string }).email))">核發認領碼</button></template>
    </DataTable>
  </section>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
  <Modal v-if="code || replayed" title="一次性認領碼" @close="code = undefined; replayed = false">
    <template v-if="code"><p class="message warning">認領碼有效 15 分鐘，請私下交付本人。關閉此視窗後將無法再次查閱此碼。</p><code class="claim-code">{{ code }}</code></template>
    <p v-else>原操作已成功。認領碼已隱藏，若遺失請重新核發。</p>
    <div class="actions end"><button class="primary" @click="code = undefined; replayed = false">完成</button></div>
  </Modal>
</template>
