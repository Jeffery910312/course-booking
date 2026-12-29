<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { LogOut } from 'lucide-vue-next'
import { get, write } from '../api/client'
import type { MyLineStatus } from '../api/types'
import { logout, rolePaths, useAction, user } from '../lib/state'
import { dateTime, statusLabel } from '../lib/format'
import Badge from './Badge.vue'
import Feedback from './Feedback.vue'
import Modal from './Modal.vue'

const router = useRouter()
const demoMode = import.meta.env.VITE_DEMO_MODE === 'true'
const { busy, error, run } = useAction()
const lineAction = useAction()
const lineStatus = ref<MyLineStatus>()
const confirmUnlink = ref(false)

function loadLine() {
  return lineAction.run(async () => {
    lineStatus.value = await get<MyLineStatus>('/me/line')
  })
}

function bindLine() {
  return lineAction.run(async () => {
    if (demoMode) {
      await write('/auth/line/liff', { id_token: 'demo-line-link', mode: 'link' })
      lineStatus.value = await get<MyLineStatus>('/me/line')
      lineAction.notice.value = '已完成 LINE 帳號綁定。'
      return
    }
    const { authorize_url } = await get<{ authorize_url: string }>('/auth/line/start?mode=link')
    window.location.assign(authorize_url)
  })
}

function unlinkLine() {
  return lineAction.run(async () => {
    await write('/me/line', {}, 'DELETE')
    confirmUnlink.value = false
    lineStatus.value = await get<MyLineStatus>('/me/line')
    lineAction.notice.value = '已解除 LINE 帳號綁定。'
  })
}

onMounted(() => {
  if (user.value) void loadLine()
})
</script>

<template>
  <header class="page-head"><h1>我的帳戶</h1></header>
  <section v-if="user" class="panel stack narrow">
    <div><span class="quiet">登入電子郵件</span><h2 class="wrap">{{ user.email }}</h2></div>
    <span class="quiet">{{ user.roles.length > 1 ? '切換角色視角' : '角色' }}</span>
    <div class="actions">
      <RouterLink v-for="role in user.roles" :key="role" class="button secondary" :to="rolePaths[role]">{{ statusLabel(role) }}</RouterLink>
    </div>
    <Feedback :error="error" :busy="busy" />
    <div><button class="danger" :disabled="busy" @click="run(async () => { await logout(); await router.replace('/login') })"><LogOut :size="17" /> 登出</button></div>
  </section>

  <section v-if="user" class="panel stack narrow">
    <div class="section-head">
      <h2>LINE 帳號綁定與課前通知</h2>
      <Badge v-if="lineStatus" :value="lineStatus.linked ? 'ACTIVE' : 'INACTIVE'" />
    </div>
    <p class="quiet">綁定 LINE 後可使用 LINE 一鍵登入，並接收預約成立、課前提醒、課卡到期與教室公告推播。</p>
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
          v-if="!lineStatus.linked && (demoMode || lineStatus.login_enabled)"
          type="button"
          class="line-btn"
          :disabled="lineAction.busy.value"
          @click="bindLine"
        >
          綁定 LINE 帳號
        </button>
        <p v-else-if="!lineStatus.linked" class="quiet">系統尚未設定 LINE Login，暫時無法綁定。</p>
        <button
          v-if="lineStatus.linked"
          type="button"
          class="danger"
          :disabled="lineAction.busy.value"
          @click="confirmUnlink = true"
        >
          解除 LINE 綁定
        </button>
      </div>
    </template>
    <Feedback :busy="lineAction.busy.value" :error="lineAction.error.value" :notice="lineAction.notice.value" />
  </section>

  <Modal v-if="confirmUnlink" title="確認解除 LINE 綁定" :locked="lineAction.busy.value" @close="confirmUnlink = false">
    <p>解除綁定後將無法使用 LINE 登入，也不會再收到 LINE 課前提醒與教室公告推播。</p>
    <Feedback :busy="lineAction.busy.value" :error="lineAction.error.value" />
    <div class="actions end">
      <button type="button" class="secondary" :disabled="lineAction.busy.value" @click="confirmUnlink = false">保留綁定</button>
      <button type="button" class="danger" :disabled="lineAction.busy.value" @click="unlinkLine">確認解除</button>
    </div>
  </Modal>
</template>
