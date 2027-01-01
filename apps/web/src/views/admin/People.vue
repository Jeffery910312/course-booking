<script setup lang="ts">
import PersonLabel from '../../components/PersonLabel.vue'
import { computed, onMounted, ref } from 'vue'
import { get, write } from '../../api/client'
import type { Row } from '../../api/types'
import Command from '../../components/Command.vue'
import DataTable from '../../components/DataTable.vue'
import Feedback from '../../components/Feedback.vue'
import Modal from '../../components/Modal.vue'
import StudentProfile from '../../components/StudentProfile.vue'
import { downloadCsv } from '../../lib/export'
import ResourceEditor from '../../components/ResourceEditor.vue'
import { useCommand } from '../../lib/commands'
import { reason, textField, type Field } from '../../lib/forms'
import { allowed, defaultPath, refreshIdentity, useAction, user } from '../../lib/state'
import { managementRoles, roleCodes } from '../../lib/permissions'
import { statusLabel } from '../../lib/format'
import { useRoute, useRouter } from 'vue-router'
const router = useRouter()
const roster = computed(() => allowed('/admin/students'))
const canAssign = computed(() => allowed('/admin/users/account/roles', 'POST'))
const route = useRoute()
const canClaim = computed(() => allowed('/admin/claims'))
const tab = ref(route.query.tab === 'claims' && canClaim.value ? 'claims' : roster.value ? 'students' : canClaim.value ? 'claims' : 'roles')
const profile = ref<Row>()
const tag = ref('')
const tagsOf = (row:Row) => Array.isArray(row.tags) ? [...new Set(row.tags.filter((value):value is string => typeof value === 'string' && Boolean(value)))] : []
function tagCounts(rows:Row[]) {
  const counts = new Map<string,number>()
  for (const row of rows) for (const value of tagsOf(row)) counts.set(value,(counts.get(value) ?? 0)+1)
  return [...counts].sort(([a],[b])=>a.localeCompare(b,'zh-TW'))
}
function filterPeople(rows:Row[]) { return tab.value === 'students' && tag.value ? rows.filter(row=>tagsOf(row).includes(tag.value)) : rows }
function exportPeople(rows:Row[]) {
  const notes = user.value?.roles.some(role=>role==='ADMIN' || role==='OPS_ADMIN') && !user.value.roles.includes('FINANCE_ADMIN')
  const optional = [['phone','電話'],['health_note','傷病備註'],['admin_note','內部備註']].filter(([key]) => (key==='phone'||notes) && rows.some(row=>Object.hasOwn(row,key)))
  downloadCsv('學生名冊.csv',['姓名','會員編號','電子郵件','狀態','標籤',...optional.map(([,label])=>label)],rows.map(row=>
    [String(row.real_name || row.name || ''),String(row.member_no ?? ''),String(row.email ?? ''),statusLabel(String(row.status ?? '')),tagsOf(row).join('、'),...optional.map(([key])=>String(row[key] ?? ''))]))
}
const tabs = computed(() => [
  ...(roster.value ? [{ id: 'students', name: '學生' }, { id: 'teachers', name: '老師' }] : []),
  ...(canClaim.value ? [{ id: 'claims', name: '認領申請' }] : []),
  ...(canAssign.value ? [{ id: 'roles', name: '調整角色' }] : []),
])
const claims = ref<{ user_id: string; email: string; created_at: string }[]>([])
const code = ref<string>()
const codeTitle = ref('一次性認領碼')
const codeHint = ref('')
const copied = ref(false)
const replayed = ref(false)
const { busy, error, notice, run } = useAction()
const { command, confirm, post } = useCommand()
const common: Field[] = [{ ...textField('name', '本名'), maxlength: 120 }, { ...textField('nickname', '暱稱（選填）', true), maxlength: 60, emptyValue: '' }, { ...textField('phone', '電話', true), maxlength: 240, emptyValue: null }]
const note = (key: string, label: string, hint?: string): Field => ({ key, label, hint, type: 'textarea', optional: true, maxlength: 4000, emptyValue: '' })
const editFields = computed<Field[]>(() => tab.value === 'teachers' ? [...common, note('specialties', '專長簡介')] : [
  ...common,
  { ...textField('member_no', '會員編號', true), maxlength: 240, emptyValue: null },
  note('health_note', '傷病／教學注意事項', '授課老師點名時可見。'),
  note('admin_note', '內部營運備註', '供營運團隊查閱。'),
  { ...textField('emergency_contact_name', '緊急聯絡人姓名', true), maxlength: 240, emptyValue: null },
  { ...textField('emergency_contact_phone', '緊急聯絡人電話', true), maxlength: 240, emptyValue: null },
  { key: 'birth_date', label: '生日', type: 'date', optional: true, emptyValue: null },
  { ...textField('tags', '標籤（以逗號分隔）', true), emptyValue: '' },
])
const fields = computed<Field[]>(() => [{ key: 'email', label: '電子郵件', type: 'email' }, ...editFields.value])
function preparePerson(body: Record<string, unknown>) {
  if (tab.value !== 'students') return body
  return { ...body, tags: String(body.tags ?? '').split(/[,，]/).map(value => value.trim()).filter(Boolean) }
}
onMounted(() => { if (tab.value === 'claims') void refresh() })
function refresh() { return run(async () => { claims.value = await get<typeof claims.value>('/admin/claims') }) }
function assignRoles(row?: Row) {
  const current = row?.user_id === user.value?.id ? user.value?.roles : Array.isArray(row?.roles) ? row.roles : undefined
  const choices = roleCodes.filter(role => role !== 'ADMIN' || user.value?.roles.includes('ADMIN'))
    .filter(role => role !== 'SYSTEM_ADMIN' || user.value?.roles.some(value => value === 'SYSTEM_ADMIN' || value === 'ADMIN'))
  confirm({
    title: '調整角色', button: '確認調整',
    description: '請先核對帳號，再勾選應保留的全部管理角色。未勾選的管理角色會被移除，現有師生身分會保留。',
    fields: [
      ...(!row ? [textField('user_id', '帳號 UUID')] : []),
      ...choices.map((role): Field => ({ key: role, label: statusLabel(role), type: 'check', initial: current?.includes(role) ?? false })),
      reason,
    ],
  }, async body => {
    const id = String(row?.user_id ?? body.user_id)
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error('請輸入有效帳號 UUID。')
    const roles = choices.filter(role => body[role] === true)
    if (!roles.length) throw new Error('請至少勾選一個角色。')
    if (id.toLowerCase() === user.value?.id && !managementRoles.some(role => roles.includes(role))) throw new Error('自身帳號須保留至少一個管理角色。')
    const changed = await write<{ id: string; roles: string[] }>('/admin/users/' + id + '/roles', { roles, reason: body.reason })
    if (row) row.roles = changed.roles
    if (changed.id === user.value?.id) { await refreshIdentity(); await router.replace(defaultPath()) }
    notice.value = '已更新帳號角色。'
  })
}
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
  <div class="tabs"><button v-for="item in tabs" :key="item.id" type="button" :class="{ active: tab === item.id }" @click="tab = item.id; if (tab === 'claims') refresh()">{{ item.name }}</button></div>
  <Feedback v-if="notice" :busy="false" error="" :notice="notice" />
  <ResourceEditor v-if="tab === 'students' || tab === 'teachers'" :key="tab" :title="tab === 'students' ? '學生名冊' : '老師名冊'" :path="'/admin/' + tab" :fields="fields" :edit-fields="editFields" :prepare="preparePerson" :filter-rows="filterPeople" :columns="{ ...(tab === 'students' ? { member_no: '會員編號' } : { specialties: '專長' }), name: '本名／暱稱', email: '電子郵件', phone: '電話', status: '狀態' }">
    <template #name="{ row }"><PersonLabel :person="row" :name="String(row.name)" /></template>
    <template v-if="tab === 'students'" #filters="{rows}"><div class="actions" aria-label="學員標籤快篩">
      <button v-for="[key,count] in [['',rows.length] as const,...tagCounts(rows)]" :key="key" class="chip" :class="{selected:tag===key}" :aria-pressed="tag===key" @click="tag=key">{{ key || '全部' }}（{{ count }}）</button>
    </div></template>
    <template v-if="tab === 'students'" #toolbar="{rows}"><div><button class="secondary small" :disabled="!rows.length" @click="exportPeople(rows)">匯出名冊 CSV</button></div></template>
    <template #actions="{ row, refresh: reloadRows }"><button v-if="tab === 'students' && allowed('/admin/students/' + row.id + '/profile')" class="secondary small" @click="profile = row">360° 檔案</button><button v-if="canAssign && row.user_id" class="secondary small" @click="assignRoles(row)">調整角色</button>
      <button v-if="canAssign && row.status === 'ACTIVE'" type="button" class="secondary small" @click="resetPassword(row)">重設密碼</button>
      <button v-if="canAssign && row.status === 'ACTIVE'" type="button" class="danger small" @click="setUserStatus(row, 'SUSPENDED', reloadRows)">停權</button>
      <button v-if="canAssign && row.status === 'SUSPENDED'" type="button" class="primary small" @click="setUserStatus(row, 'ACTIVE', reloadRows)">恢復啟用</button>
    </template>
  </ResourceEditor>
  <section v-else-if="tab === 'roles'" class="panel stack"><h2>調整帳號角色</h2><div><button class="primary" @click="assignRoles()">調整角色</button></div></section>
  <section v-else class="panel stack">
    <div class="section-head"><h2>待認領申請</h2><button class="secondary small" :disabled="busy" @click="refresh">重新整理</button></div>
    <Feedback :busy="busy" :error="error" />
    <DataTable searchable :rows="claims" :columns="{ email: '電子郵件', created_at: '申請時間' }">
      <template #actions="{ row }"><button v-if="allowed('/admin/claims/account/issue', 'POST')" class="primary small" @click="issue(String((row as { user_id: string }).user_id), String((row as { email: string }).email))">核發認領碼</button></template>
    </DataTable>
  </section>
  <StudentProfile v-if="profile" :key="profile.id" :id="profile.id" @close="profile = undefined" />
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
