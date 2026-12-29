<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { get, write } from '../../api/client'
import type {
  AdminLineStatus,
  Announcement,
  AnnouncementAudience,
  AnnouncementLevel,
  NotificationDispatchResult,
  NotificationOutboxItem,
} from '../../api/types'
import Badge from '../../components/Badge.vue'
import Empty from '../../components/Empty.vue'
import Feedback from '../../components/Feedback.vue'
import Modal from '../../components/Modal.vue'
import { dateTime, localInput, statusLabel, taipeiISO } from '../../lib/format'
import { allowed, useAction } from '../../lib/state'

const tab = ref<'announcements' | 'line'>(useRoute().query.tab === 'line' ? 'line' : allowed('/admin/announcements') ? 'announcements' : 'line')
const announcements = ref<Announcement[]>([])
const lineStatus = ref<AdminLineStatus>()
const notifications = ref<NotificationOutboxItem[]>([])
const statusFilter = ref('')

const { busy, error, notice, run } = useAction()
const editorAction = useAction()
const editorOpen = ref(false)
const editingId = ref<string | null>(null)
const deleteTarget = ref<Announcement>()

const form = reactive({
  title: '',
  body: '',
  audience: 'ALL' as AnnouncementAudience,
  level: 'INFO' as AnnouncementLevel,
  pinned: false,
  active: true,
  starts_at: '',
  ends_at: '',
  broadcast_line: false,
})

function announcementState(item: Announcement): { code: string; label: string } {
  if (!item.active) return { code: 'INACTIVE', label: '已停用' }
  const now = Date.now()
  if (Date.parse(item.starts_at) > now) return { code: 'PENDING', label: '排程中' }
  if (item.ends_at && Date.parse(item.ends_at) <= now) return { code: 'EXPIRED', label: '已結束' }
  return { code: 'ACTIVE', label: '顯示中' }
}

const unconfiguredGuide = computed(() =>
  lineStatus.value && (!lineStatus.value.login_enabled || !lineStatus.value.messaging_enabled),
)

function loadAnnouncements() {
  return run(async () => {
    announcements.value = await get<Announcement[]>('/admin/announcements')
  })
}

function loadLine() {
  return run(async () => {
    const qs = statusFilter.value ? '?status=' + encodeURIComponent(statusFilter.value) + '&limit=100' : '?limit=100'
    const [status, list] = await Promise.all([
      get<AdminLineStatus>('/admin/line/status'),
      allowed('/admin/notifications') ? get<NotificationOutboxItem[]>('/admin/notifications' + qs) : Promise.resolve([]),
    ])
    lineStatus.value = status
    notifications.value = list
  })
}

function switchTab(next: 'announcements' | 'line') {
  tab.value = next
  notice.value = ''
  error.value = ''
  if (next === 'announcements') void loadAnnouncements()
  else void loadLine()
}

function openCreate() {
  editingId.value = null
  form.title = ''
  form.body = ''
  form.audience = 'ALL'
  form.level = 'INFO'
  form.pinned = false
  form.active = true
  form.starts_at = ''
  form.ends_at = ''
  form.broadcast_line = false
  editorAction.error.value = ''
  editorOpen.value = true
}

function openEdit(item: Announcement) {
  editingId.value = item.id
  form.title = item.title
  form.body = item.body
  form.audience = item.audience
  form.level = item.level
  form.pinned = item.pinned
  form.active = item.active
  form.starts_at = item.starts_at ? localInput(item.starts_at).slice(0, 16) : ''
  form.ends_at = item.ends_at ? localInput(item.ends_at).slice(0, 16) : ''
  form.broadcast_line = false
  editorAction.error.value = ''
  editorOpen.value = true
}

function saveAnnouncement() {
  return editorAction.run(async () => {
    const title = form.title.trim()
    const body = form.body.trim()
    if (!title) throw new Error('請填寫公告標題。')
    if (!body) throw new Error('請填寫公告內文。')
    const payload: Record<string, unknown> = {
      title,
      body,
      audience: form.audience,
      level: form.level,
      pinned: form.pinned,
      active: form.active,
      ends_at: form.ends_at ? taipeiISO(form.ends_at) : null,
    }
    if (form.starts_at) payload.starts_at = taipeiISO(form.starts_at)
    if (editingId.value) {
      await write('/admin/announcements/' + editingId.value, payload, 'PATCH')
      editorOpen.value = false
      await loadAnnouncements()
      notice.value = '已更新公告。'
    } else {
      payload.broadcast_line = form.broadcast_line
      const res = await write<{ announcement: Announcement; queued_notifications: number }>('/admin/announcements', payload)
      editorOpen.value = false
      await loadAnnouncements()
      notice.value = form.broadcast_line
        ? '已發布公告，並將 ' + res.queued_notifications + ' 筆 LINE 推播加入通知佇列。'
        : '已發布公告。'
    }
  })
}

function toggleActive(item: Announcement) {
  return run(async () => {
    await write('/admin/announcements/' + item.id, { active: !item.active }, 'PATCH')
    announcements.value = await get<Announcement[]>('/admin/announcements')
    notice.value = item.active ? '已停用公告。' : '已重新啟用公告。'
  })
}

function confirmDelete() {
  if (!deleteTarget.value) return
  const id = deleteTarget.value.id
  return editorAction.run(async () => {
    await write('/admin/announcements/' + id, {}, 'DELETE')
    deleteTarget.value = undefined
    announcements.value = await get<Announcement[]>('/admin/announcements')
    notice.value = '已刪除公告。'
  })
}

function dispatchNow() {
  return run(async () => {
    const res = await write<NotificationDispatchResult>('/admin/notifications/dispatch', { limit: 100 })
    const qs = statusFilter.value ? '?status=' + encodeURIComponent(statusFilter.value) + '&limit=100' : '?limit=100'
    const [status, list] = await Promise.all([
      get<AdminLineStatus>('/admin/line/status'),
      get<NotificationOutboxItem[]>('/admin/notifications' + qs),
    ])
    lineStatus.value = status
    notifications.value = list
    notice.value = res.configured
      ? `掃描新增 ${res.scanned.total} 筆提醒；本次派送處理 ${res.processed} 筆（成功 ${res.sent}、未綁定略過 ${res.skipped_unlinked}、失敗 ${res.failed}、重試 ${res.retried}）。`
      : `掃描新增 ${res.scanned.total} 筆提醒；尚未設定 Messaging API Token，待發送項目已保留於佇列。`
  })
}

onMounted(() => { if (tab.value === 'announcements') void loadAnnouncements(); else void loadLine() })
</script>

<template>
  <div class="tabs">
    <button v-if="allowed('/admin/announcements')" type="button" :class="{ active: tab === 'announcements' }" @click="switchTab('announcements')">教室公告管理</button>
    <button type="button" :class="{ active: tab === 'line' }" @click="switchTab('line')">LINE 整合與通知佇列</button>
  </div>

  <Feedback :busy="busy" :error="error" :notice="notice" />

  <!-- Tab A: 教室公告管理 -->
  <section v-if="tab === 'announcements'" class="panel stack">
    <div class="section-head">
      <h2>教室公告列表</h2>
      <div class="actions">
        <button type="button" class="secondary small" :disabled="busy" @click="loadAnnouncements">重新整理</button>
        <button type="button" class="primary small" :disabled="busy" @click="openCreate">＋ 新增公告</button>
      </div>
    </div>
    <Empty v-if="!announcements.length && !busy" text="目前尚無教室公告" />
    <div v-else class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>標題</th>
            <th>對象</th>
            <th>等級</th>
            <th>狀態</th>
            <th>發布區間</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in announcements" :key="item.id">
            <td>
              <div class="actions">
                <span v-if="item.pinned" class="badge warning">置頂</span>
                <strong>{{ item.title }}</strong>
              </div>
              <small class="quiet">{{ item.body.slice(0, 60) }}{{ item.body.length > 60 ? '…' : '' }}</small>
            </td>
            <td>{{ statusLabel(item.audience) }}</td>
            <td><Badge :value="item.level" /></td>
            <td><span class="badge" :class="{ good: announcementState(item).code === 'ACTIVE', warning: announcementState(item).code === 'PENDING' }">{{ announcementState(item).label }}</span></td>
            <td>
              {{ dateTime(item.starts_at) }}
              <br />
              <small class="quiet">至 {{ item.ends_at ? dateTime(item.ends_at) : '無期限' }}</small>
            </td>
            <td>
              <div class="actions nowrap">
                <button type="button" class="secondary small" :disabled="busy" @click="openEdit(item)">編輯</button>
                <button type="button" class="secondary small" :disabled="busy" @click="toggleActive(item)">{{ item.active ? '停用' : '啟用' }}</button>
                <button type="button" class="danger small" :disabled="busy" @click="deleteTarget = item">刪除</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <!-- Tab B: LINE 整合與通知佇列 -->
  <section v-else class="stack">
    <div v-if="lineStatus" class="panel stack">
      <div class="section-head">
        <h2>LINE 整合狀態總覽</h2>
        <div class="actions">
          <button type="button" class="secondary small" :disabled="busy" @click="loadLine">重新整理</button>
          <button v-if="allowed('/admin/notifications/dispatch', 'POST')" type="button" class="primary small" :disabled="busy" @click="dispatchNow">立即掃描提醒並派送通知</button>
        </div>
      </div>
      <div class="metrics">
        <div><small class="quiet">LINE Login</small><strong>{{ lineStatus.login_enabled ? '已啟用' : '未設定' }}</strong></div>
        <div><small class="quiet">LIFF</small><strong>{{ lineStatus.liff_enabled ? '已啟用' : '未設定' }}</strong></div>
        <div><small class="quiet">Messaging API</small><strong>{{ lineStatus.messaging_enabled ? '已啟用' : '未設定' }}</strong></div>
        <div><small class="quiet">已綁定帳號</small><strong>{{ lineStatus.linked_users_count }} 人</strong></div>
      </div>
      <div class="metrics">
        <div><small class="quiet">待發送（PENDING）</small><strong>{{ lineStatus.notifications.PENDING }}</strong></div>
        <div><small class="quiet">已送出（SENT）</small><strong>{{ lineStatus.notifications.SENT }}</strong></div>
        <div><small class="quiet">未綁定略過</small><strong>{{ lineStatus.notifications.SKIPPED_UNLINKED }}</strong></div>
        <div><small class="quiet">發送失敗（FAILED）</small><strong>{{ lineStatus.notifications.FAILED }}</strong></div>
      </div>
      <p v-if="unconfiguredGuide" class="message warning">
        LINE 環境變數尚未完整設定。請參閱專案文件 <code>docs/line-setup.md</code>，設定 <code>LINE_LOGIN_CHANNEL_ID</code>、<code>LINE_LOGIN_CHANNEL_SECRET</code>、<code>LINE_MESSAGING_CHANNEL_TOKEN</code> 與 <code>APP_PUBLIC_URL</code> 後重啟服務。
      </p>
    </div>

    <div v-if="allowed('/admin/notifications')" class="panel stack">
      <div class="section-head">
        <h2>通知佇列（Notification Outbox）</h2>
        <label class="calendar-filter">
          <span>狀態篩選</span>
          <select v-model="statusFilter" :disabled="busy" @change="loadLine">
            <option value="">全部狀態</option>
            <option value="PENDING">待處理（PENDING）</option>
            <option value="SENT">已送出（SENT）</option>
            <option value="SKIPPED_UNLINKED">未綁定略過（SKIPPED_UNLINKED）</option>
            <option value="FAILED">發送失敗（FAILED）</option>
          </select>
        </label>
      </div>
      <Empty v-if="!notifications.length && !busy" text="此篩選條件下沒有通知紀錄" />
      <div v-else class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>建立時間</th>
              <th>收件者</th>
              <th>事件類型</th>
              <th>標題與摘要</th>
              <th>狀態</th>
              <th>重試／錯誤</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in notifications" :key="item.id">
              <td>{{ dateTime(item.created_at) }}</td>
              <td>{{ item.email }}</td>
              <td>{{ statusLabel(item.event_type) }}</td>
              <td>
                <strong>{{ item.payload?.title ?? '—' }}</strong>
                <br />
                <small class="quiet">{{ item.payload?.body ?? '' }}</small>
              </td>
              <td><Badge :value="item.status" /></td>
              <td>
                <span>{{ item.attempts }} 次</span>
                <br v-if="item.last_error" />
                <small v-if="item.last_error" class="quiet wrap">{{ item.last_error }}</small>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- 新增／編輯公告 Modal -->
  <Modal v-if="editorOpen" :title="editingId ? '編輯教室公告' : '新增教室公告'" :locked="editorAction.busy.value" @close="editorOpen = false">
    <form class="stack" @submit.prevent="saveAnnouncement">
      <label>公告標題<input v-model="form.title" type="text" maxlength="200" required :disabled="editorAction.busy.value" /></label>
      <label>公告內文<textarea v-model="form.body" rows="4" maxlength="4000" required :disabled="editorAction.busy.value"></textarea></label>
      <div class="form-grid">
        <label>目標對象
          <select v-model="form.audience" :disabled="editorAction.busy.value">
            <option value="ALL">全員（ALL）</option>
            <option value="STUDENTS">學生（STUDENTS）</option>
            <option value="TEACHERS">老師（TEACHERS）</option>
          </select>
        </label>
        <label>公告等級
          <select v-model="form.level" :disabled="editorAction.busy.value">
            <option value="INFO">一般公告（INFO）</option>
            <option value="WARNING">重要提醒（WARNING）</option>
            <option value="PROMO">優惠活動（PROMO）</option>
          </select>
        </label>
        <label>發布開始時間（台北）<span class="optional">選填</span><input v-model="form.starts_at" type="datetime-local" :disabled="editorAction.busy.value" /></label>
        <label>發布結束時間（台北）<span class="optional">選填</span><input v-model="form.ends_at" type="datetime-local" :disabled="editorAction.busy.value" /></label>
      </div>
      <label class="check-label"><input v-model="form.pinned" type="checkbox" :disabled="editorAction.busy.value" /> 置頂顯示</label>
      <label class="check-label"><input v-model="form.active" type="checkbox" :disabled="editorAction.busy.value" /> 啟用公告</label>
      <label v-if="!editingId" class="check-label"><input v-model="form.broadcast_line" type="checkbox" :disabled="editorAction.busy.value" /> 同時推播至已綁定 LINE 之目標成員</label>
      <Feedback :busy="editorAction.busy.value" :error="editorAction.error.value" />
      <div class="actions end">
        <button type="button" class="secondary" :disabled="editorAction.busy.value" @click="editorOpen = false">取消</button>
        <button type="submit" class="primary" :disabled="editorAction.busy.value">{{ editingId ? '儲存變更' : '發布公告' }}</button>
      </div>
    </form>
  </Modal>

  <!-- 刪除確認 Modal -->
  <Modal v-if="deleteTarget" title="確認刪除公告" :locked="editorAction.busy.value" @close="deleteTarget = undefined">
    <p>確定要刪除公告「<strong>{{ deleteTarget.title }}</strong>」嗎？此操作無法復原。</p>
    <Feedback :busy="editorAction.busy.value" :error="editorAction.error.value" />
    <div class="actions end">
      <button type="button" class="secondary" :disabled="editorAction.busy.value" @click="deleteTarget = undefined">返回</button>
      <button type="button" class="danger" :disabled="editorAction.busy.value" @click="confirmDelete">確認刪除</button>
    </div>
  </Modal>
</template>
