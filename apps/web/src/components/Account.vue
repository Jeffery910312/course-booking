<script setup lang="ts">
import Avatar from './Avatar.vue'
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import { LogOut } from 'lucide-vue-next'
import { get, write } from '../api/client'
import { inLine, liffToken } from '../lib/liff'
import { processAvatarFile } from '../lib/avatar'
import type { User, LineConfig, MyLineStatus } from '../api/types'
import { logout, refreshIdentity, rolePaths, useAction, user } from '../lib/state'
import { dateTime, statusLabel } from '../lib/format'
import WaiverCard from './WaiverCard.vue'
import HealthProfile from './HealthProfile.vue'
import Badge from './Badge.vue'
import Feedback from './Feedback.vue'
import Modal from './Modal.vue'

const route = useRoute()
const router = useRouter()
const demoMode = import.meta.env.VITE_DEMO_MODE === 'true'
const { busy, error, run } = useAction()
const lineAction = useAction()
const pwdAction = useAction()
const profileAction = useAction()
const realName = ref(user.value?.real_name ?? '')
const nickname = ref(user.value?.nickname ?? '')
const upload = ref<HTMLInputElement>()
const labels = { DEFAULT: '預設頭像', CUSTOM: '自訂頭像', LINE: 'LINE 頭像' }
const updating = computed(() => profileAction.busy.value || lineAction.busy.value)
async function updateProfile(body: Record<string, unknown>) {
  const { user: updated } = await write<{ user: User }>('/me/account', body, 'PATCH')
  if (user.value?.id === updated.id) user.value = updated
}
function saveNames() {
  return profileAction.run(async () => {
    if (!realName.value.trim()) throw new Error('請填寫本名。')
    await updateProfile({ real_name: realName.value.trim(), nickname: nickname.value.trim() })
  }, '個人資料已儲存。')
}
function selectAvatar(mode: 'LINE' | 'DEFAULT') {
  return profileAction.run(() => updateProfile({ avatar_mode: mode }), '已更新為' + labels[mode] + '。')
}
function uploadAvatar() {
  const file = upload.value?.files?.[0]
  if (!file || !upload.value) return
  upload.value.value = ''
  const id = user.value?.id
  return profileAction.run(async () => {
    const data = await processAvatarFile(file)
    if (!id || user.value?.id !== id) return
    await updateProfile({ avatar_mode: 'CUSTOM', avatar_data_url: data })
  }, '已更新自訂頭像。')
}
const lineStatus = ref<MyLineStatus>()
const confirmUnlink = ref(false)
const confirmLogoutAll = ref(false)
const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const lineReasonLabels: Record<string, string> = {
  access_denied: '您已取消 LINE 授權。',
  session_mismatch: '登入狀態已變更，請重新操作。',
  invalid_state: '驗證狀態已逾時或無效，請重新操作。',
  already_linked: '此 LINE 帳號已綁定至其他系統帳號。',
}
const currentLineBanner = computed<{ tone: 'success' | 'error'; text: string } | null>(() => {
  const line = typeof route.query.line === 'string' ? route.query.line : new URLSearchParams(window.location.search).get('line') ?? ''
  const reason = typeof route.query.reason === 'string' ? route.query.reason : new URLSearchParams(window.location.search).get('reason') ?? ''
  if (line === 'linked') return { tone: 'success', text: '已完成 LINE 帳號綁定。' }
  if (line === 'error') return { tone: 'error', text: 'LINE 綁定未完成：' + (lineReasonLabels[reason] ?? (reason || '請再試一次。')) }
  return null
})

const lineCallbackBanner = ref(currentLineBanner.value)

async function syncLine() {
  await refreshIdentity()
  lineStatus.value = await get<MyLineStatus>('/me/line')
}

function loadLine() {
  return lineAction.run(async () => {
    if (lineCallbackBanner.value?.tone === 'success') await syncLine()
    else lineStatus.value = await get<MyLineStatus>('/me/line')
  })
}

function bindLine() {
  return lineAction.run(async () => {
    const config = !demoMode && inLine() ? await get<LineConfig>('/auth/line/config').catch(() => undefined) : undefined
    const token = demoMode ? 'demo-line-link' : await liffToken(config)
    if (token) {
      await write('/auth/line/liff', { id_token: token, mode: 'link' })
      await syncLine()
      lineAction.notice.value = '已完成 LINE 帳號綁定。'
      return
    }
    const { authorize_url } = await get<{ authorize_url: string }>('/auth/line/start?mode=link')
    if (new URL(authorize_url).origin !== 'https://access.line.me') {
      throw new Error('LINE 授權網址來源異常，已中止導向。')
    }
    window.location.assign(authorize_url)
  })
}

function unlinkLine() {
  return lineAction.run(async () => {
    await write('/me/line', {}, 'DELETE')
    confirmUnlink.value = false
    profileAction.notice.value = ''
    await syncLine()
    lineAction.notice.value = '已解除 LINE 帳號綁定。'
  })
}

function changePassword() {
  return pwdAction.run(async () => {
    if (newPassword.value.length < 12) throw new Error('新密碼至少須 12 個字元。')
    if (newPassword.value !== confirmPassword.value) throw new Error('兩次輸入的新密碼不一致。')
    try {
      await write('/me/password', {
        current_password: currentPassword.value,
        new_password: newPassword.value,
      })
    } finally {
      currentPassword.value = ''
      newPassword.value = ''
      confirmPassword.value = ''
    }
    pwdAction.notice.value = '密碼已變更，並已自動撤銷其他裝置的登入狀態。'
  })
}

function logoutAllDevices() {
  return run(async () => {
    await write('/auth/logout-all')
    confirmLogoutAll.value = false
    await logout()
    await router.replace('/login')
  })
}

onMounted(() => {
  if (route.query.line !== undefined || route.query.reason !== undefined) {
    const { line: _line, reason: _reason, ...query } = route.query
    void router.replace({ path: route.path, query, hash: route.hash })
  }
  if (user.value) void loadLine()
})
</script>

<template>
  <header class="page-head"><h1>我的帳戶</h1></header>
  <section v-if="user" class="panel stack narrow">
    <h2>個人資料與頭像</h2>
    <div class="profile-preview">
      <Avatar :name="user.display_name || user.real_name || user.email" :src="user.avatar_url" size="lg" />
      <div class="wrap"><h3>{{ user.real_name }}</h3><p>{{ user.nickname ? '暱稱：' + user.nickname : '尚未設定暱稱' }}</p><span class="badge">{{ labels[user.avatar_mode] }}</span></div>
    </div>
    <div class="actions">
      <input ref="upload" class="avatar-file" hidden type="file" accept="image/png,image/jpeg,image/webp" aria-label="選擇頭像檔案" :disabled="updating" @change="uploadAvatar" />
      <button class="secondary small" :disabled="updating" @click="upload?.click()">上傳自訂頭像</button>
      <button class="secondary small" :disabled="updating || !user.line_linked || !user.line_picture_url || user.avatar_mode === 'LINE'" @click="selectAvatar('LINE')">沿用 LINE 頭像</button>
      <button class="secondary small" :disabled="updating || user.avatar_mode === 'DEFAULT'" @click="selectAvatar('DEFAULT')">恢復預設頭像</button>
    </div>
    <small class="quiet">支援 PNG、JPEG、WebP，最大 10 MB。上傳時會自動裁切中央正方形。</small>
    <small v-if="!user.line_linked" class="quiet">如要沿用 LINE 頭像，請先於下方綁定 LINE 帳號。</small>
    <small v-else-if="!user.line_picture_url" class="quiet">LINE 未提供個人照片，請先於 LINE 設定頭像。</small>
    <form class="stack" @submit.prevent="saveNames">
      <label>本名（必填，管理端與老師點名一律顯示本名）<input v-model.trim="realName" required maxlength="120" autocomplete="name" :disabled="updating" /></label>
      <label>暱稱（選填，前台招呼優先顯示）<input v-model.trim="nickname" maxlength="60" autocomplete="nickname" :disabled="updating" /></label>
      <Feedback :busy="profileAction.busy.value" :error="profileAction.error.value" :notice="profileAction.notice.value" />
      <div><button class="primary" type="submit" :disabled="updating">儲存個人資料</button></div>
    </form>
  </section>

  <section v-if="user" class="panel stack narrow">
    <div><span class="quiet">登入電子郵件</span><h2 class="wrap">{{ user.email }}</h2></div>
    <span class="quiet">{{ user.roles.length > 1 ? '切換角色視角' : '角色' }}</span>
    <div class="actions">
      <RouterLink v-for="role in user.roles" :key="role" class="button secondary" :to="rolePaths[role]">{{ statusLabel(role) }}</RouterLink>
    </div>
    <Feedback :error="error" :busy="busy" />
    <div class="actions">
      <button class="danger" :disabled="busy" @click="run(async () => { await logout(); await router.replace('/login') })"><LogOut :size="17" /> 登出</button>
      <button type="button" class="secondary" :disabled="busy" @click="confirmLogoutAll = true">登出所有裝置</button>
    </div>
  </section>

  <section v-if="user" class="panel stack narrow">
    <h2>變更密碼</h2>
    <p class="quiet">新密碼須為 12 至 256 個字元。變更後將保留目前裝置，並自動登出其他所有裝置。</p>
    <form class="stack" @submit.prevent="changePassword">
      <label>目前密碼<input v-model="currentPassword" type="password" autocomplete="current-password" required :disabled="pwdAction.busy.value" /></label>
      <label>新密碼（至少 12 字元）<input v-model="newPassword" type="password" minlength="12" maxlength="256" autocomplete="new-password" required :disabled="pwdAction.busy.value" /></label>
      <label>確認新密碼<input v-model="confirmPassword" type="password" minlength="12" maxlength="256" autocomplete="new-password" required :disabled="pwdAction.busy.value" /></label>
      <Feedback :busy="pwdAction.busy.value" :error="pwdAction.error.value" :notice="pwdAction.notice.value" />
      <div><button type="submit" class="primary" :disabled="pwdAction.busy.value">更新密碼</button></div>
    </form>
  </section>

  <section v-if="user" class="panel stack narrow">
    <div class="section-head">
      <h2>LINE 帳號綁定與課前通知</h2>
      <Badge v-if="lineStatus" :value="lineStatus.linked ? 'ACTIVE' : 'INACTIVE'" />
    </div>
    <p class="quiet">綁定 LINE 後可使用 LINE 一鍵登入，並接收預約成立、課前提醒、課卡到期與教室公告推播。</p>
    <p v-if="lineCallbackBanner" class="message" :class="lineCallbackBanner.tone">{{ lineCallbackBanner.text }}</p>
    <template v-if="lineStatus">
      <dl class="details">
        <dt>綁定狀態</dt><dd>{{ lineStatus.linked ? '已綁定' : '尚未綁定' }}</dd>
        <template v-if="lineStatus.linked">
          <dt>LINE 顯示名稱</dt><dd>{{ lineStatus.display_name ?? '已綁定 LINE 使用者' }}</dd>
          <dt>綁定時間</dt><dd>{{ dateTime(lineStatus.linked_at) }}</dd>
        </template>
        <dt>LINE 推播服務</dt><dd>{{ lineStatus.messaging_enabled ? '已啟用' : '尚未啟用（需由教室設定 Messaging Token）' }}</dd>
      </dl>
      <div class="actions">
        <button
          v-if="!lineStatus.linked && (demoMode || lineStatus.login_enabled || (lineStatus.liff_enabled && inLine()))"
          type="button"
          class="line-btn"
          :disabled="updating"
          @click="bindLine"
        >
          綁定 LINE 帳號
        </button>
        <p v-else-if="!lineStatus.linked" class="quiet">系統尚未設定 LINE Login，暫時無法綁定。</p>
        <button
          v-if="lineStatus.linked"
          type="button"
          class="danger"
          :disabled="updating"
          @click="confirmUnlink = true"
        >
          解除 LINE 綁定
        </button>
      </div>
    </template>
    <Feedback :busy="lineAction.busy.value" :error="lineAction.error.value" :notice="lineAction.notice.value" />
  </section>

  <WaiverCard v-if="user?.roles.includes('STUDENT')" />
  <HealthProfile v-if="user?.roles.includes('STUDENT')" />
  <Modal v-if="confirmLogoutAll" title="確認登出所有裝置" :locked="busy" @close="confirmLogoutAll = false">
    <p>將立即撤銷您帳號在所有手機、平板與電腦上的登入狀態，包含目前裝置。</p>
    <Feedback :busy="busy" :error="error" />
    <div class="actions end">
      <button type="button" class="secondary" :disabled="busy" @click="confirmLogoutAll = false">返回</button>
      <button type="button" class="danger" :disabled="busy" @click="logoutAllDevices">確認登出全部裝置</button>
    </div>
  </Modal>

  <Modal v-if="confirmUnlink" title="確認解除 LINE 綁定" :locked="lineAction.busy.value" @close="confirmUnlink = false">
    <p>解除綁定後將無法使用 LINE 登入，也不會再收到 LINE 課前提醒與教室公告推播。</p>
    <Feedback :busy="lineAction.busy.value" :error="lineAction.error.value" />
    <div class="actions end">
      <button type="button" class="secondary" :disabled="lineAction.busy.value" @click="confirmUnlink = false">保留綁定</button>
      <button type="button" class="danger" :disabled="lineAction.busy.value" @click="unlinkLine">確認解除</button>
    </div>
  </Modal>
</template>

<style scoped>
.avatar-file { display:none; }
.profile-preview { display:flex; align-items:center; gap:1.25rem; }
.profile-preview > div { min-width:0; }
.profile-preview p { margin:.25rem 0; color:var(--muted); }
</style>
