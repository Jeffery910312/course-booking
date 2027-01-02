<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { loginDestination, rememberLineReturn } from '../router'
import { ArrowRight } from 'lucide-vue-next'
import { get, write } from '../api/client'
import type { LineConfig } from '../api/types'
import RegistrationForm from '../components/RegistrationForm.vue'
import { studio } from '../lib/branding'
import Feedback from '../components/Feedback.vue'
import { authIssue, login, loginWithLine, useAction } from '../lib/state'

import { liffAvailable, liffToken } from '../lib/liff'

const route = useRoute()
const demoMode = import.meta.env.VITE_DEMO_MODE === 'true'
const router = useRouter()
const email = ref('')
const password = ref('')
const code = ref('')
const confirmPassword = ref('')
const resetStep = ref<'request'|'confirm'>()
const resetToken = ref('')
const sampleToken = ref('')
function changeStep(step?: 'request'|'confirm') {
  resetStep.value = step
  error.value = notice.value = password.value = confirmPassword.value = ''
  if (step !== 'confirm') sampleToken.value = resetToken.value = ''
}
function resetPassword() {
  return run(async () => {
    if (resetStep.value === 'request') {
      const result = await write<{ demo_token?: string }>('/auth/password-reset/request', { email: email.value.trim() })
      changeStep('confirm')
      if (demoMode) sampleToken.value = result.demo_token ?? ''
      notice.value = '若帳號存在，我們已透過綁定的通知管道發送重設資訊。重設碼 30 分鐘內有效。'
      return
    }
    if (password.value !== confirmPassword.value) throw new Error('兩次輸入的密碼不一致。')
    try {
      await write('/auth/password-reset/confirm', { token: resetToken.value.trim(), new_password: password.value })
      changeStep()
      notice.value = '密碼已重設，請使用新密碼登入。'
    } finally { password.value = confirmPassword.value = '' }
  })
}
const mode = ref<'request' | 'verify'>('request')
const lineConfig = ref<LineConfig>()
const { busy, error, notice, run } = useAction()

const lineParam = computed(() => {
  const fromRoute = typeof route.query.line === 'string' ? route.query.line : ''
  if (fromRoute) return fromRoute
  return new URLSearchParams(window.location.search).get('line') ?? ''
})
const lineReason = computed(() => {
  const fromRoute = typeof route.query.reason === 'string' ? route.query.reason : ''
  if (fromRoute) return fromRoute
  return new URLSearchParams(window.location.search).get('reason') ?? ''
})
const lineReasonLabels: Record<string, string> = {
  access_denied: '您已取消 LINE 授權。',
  session_mismatch: '登入狀態已變更，請重新操作。',
  invalid_state: '驗證狀態已逾時或無效，請重新操作。',
  already_linked: '此 LINE 帳號已綁定至其他系統帳號。',
}
const currentLineBanner = computed<{ tone: 'success' | 'warning' | 'error'; text: string } | null>(() => {
  switch (lineParam.value) {
    case 'login_ok': return { tone: 'success', text: '已完成 LINE 登入驗證。' }
    case 'linked': return { tone: 'success', text: '已完成 LINE 帳號綁定。' }
    case 'unlinked': return { tone: 'warning', text: '此 LINE 帳號尚未綁定本系統，請先以 Email 登入後於「我的帳戶」頁面綁定 LINE。' }
    case 'error': return { tone: 'error', text: 'LINE 登入或綁定未完成：' + (lineReasonLabels[lineReason.value] ?? (lineReason.value || '請再試一次。')) }
    default: return null
  }
})
const lineBanner = ref(currentLineBanner.value)
const initialLine = lineParam.value
const showLineLogin = computed(() => demoMode || (Boolean(lineConfig.value?.login_enabled) || liffAvailable(lineConfig.value)))

async function takeResetToken() {
  const search = new URL(location.href)
  const token = route.query.reset_token ?? search.searchParams.get('reset_token')
  if (typeof token === 'string' && token) {
    changeStep('confirm')
    resetToken.value = token
    const { reset_token: _token, ...query } = route.query
    if (demoMode && search.searchParams.has('reset_token')) {
      search.searchParams.delete('reset_token')
      history.replaceState(history.state, '', search)
    }
    await router.replace({ path: '/login', query })
    return true
  }
  return false
}
watch(() => route.query.reset_token, token => {
  if (route.path === '/login' && token) void takeResetToken()
})
onMounted(async () => {
  if (route.path !== '/login' || await takeResetToken()) return
  if (route.query.line !== undefined || route.query.reason !== undefined) {
    const { line: _line, reason: _reason, ...query } = route.query
    await router.replace({ path: route.path, query, hash: route.hash })
  }
  try {
    lineConfig.value = await get<LineConfig>('/auth/line/config')
    if (!demoMode && !initialLine && liffAvailable(lineConfig.value)) await run(async () => {
      const token = await liffToken(lineConfig.value, true)
      if (token && route.path === '/login') { await loginWithLine(token); await router.replace(loginDestination(route.query.redirect)) }
    })
  } catch {
    lineConfig.value = undefined
  }
})

function demo(role: string) {
  email.value = role + '@demo.test'
  password.value = 'Local-demo-2026!'
}

function startLineLogin() {
  return run(async () => {
    if (demoMode) {
      await loginWithLine('demo-line-login')
      await router.replace(loginDestination(route.query.redirect))
      return
    }
    const token = await liffToken(lineConfig.value)
    if (token) { await loginWithLine(token); await router.replace(loginDestination(route.query.redirect)); return }
    const { authorize_url } = await get<{ authorize_url: string }>('/auth/line/start?mode=login')
    if (new URL(authorize_url).origin !== 'https://access.line.me') {
      throw new Error('LINE 授權網址來源異常，已中止導向。')
    }
    rememberLineReturn(route.query.redirect)
    window.location.assign(authorize_url)
  })
}

function submit() {
  return run(async () => {
    if (route.path === '/login') {
      try { await login(email.value.trim(), password.value) } finally { password.value = '' }
      await router.replace(loginDestination(route.query.redirect))
    } else if (mode.value === 'request') {
      await write('/auth/claim/request', { email: email.value.trim() })
      notice.value = '已送出。若帳號符合認領資格，請向櫃檯核對身分並取得認領碼。'
    } else {
      if (password.value !== confirmPassword.value) throw new Error('兩次輸入的密碼不一致。')
      try {
        await write('/auth/claim/verify', { code: code.value.trim(), password: password.value })
      } finally {
        password.value = ''
        confirmPassword.value = ''
      }
      code.value = ''
      await router.replace({ path: '/login', query: { claimed: '1', redirect: route.query.redirect } })
    }
  })
}
</script>

<template>
  <section class="auth-card panel">
    <nav class="tabs" aria-label="帳號操作">
      <RouterLink class="button secondary small" @click="changeStep()" :to="{ path: '/login', query: { redirect: route.query.redirect } }">登入</RouterLink>
      <RouterLink class="button secondary small" :to="{ path: '/register', query: { redirect: route.query.redirect } }">新會員註冊</RouterLink>
      <RouterLink class="button secondary small" :to="{ path: '/claim', query: { redirect: route.query.redirect } }">帳號認領</RouterLink>
    </nav>
    <template v-if="route.path === '/login' && resetStep">
      <h1>{{ resetStep === 'request' ? '忘記密碼' : '設定新密碼' }}</h1>
      <Feedback :busy="busy" :error="error" :notice="notice" />
      <form class="stack" @submit.prevent="resetPassword">
        <label v-if="resetStep === 'request'">電子郵件<input v-model.trim="email" type="email" autocomplete="email" required /></label>
        <template v-else>
          <button v-if="demoMode && sampleToken" type="button" class="secondary" @click="resetToken = sampleToken">帶入示範重設碼</button>
          <label>重設碼<input v-model.trim="resetToken" autocomplete="one-time-code" required maxlength="240" /></label>
          <label>新密碼（12–256 字元）<input v-model="password" type="password" autocomplete="new-password" required minlength="12" maxlength="256" /></label>
          <label>確認新密碼<input v-model="confirmPassword" type="password" autocomplete="new-password" required minlength="12" maxlength="256" /></label>
        </template>
        <button class="primary" :disabled="busy">{{ resetStep === 'request' ? '發送重設資訊' : '確認重設密碼' }}</button>
      </form>
      <button class="secondary" :disabled="busy" @click="changeStep(resetStep === 'request' ? 'confirm' : 'request')">{{ resetStep === 'request' ? '已有重設碼？設定新密碼' : '重新申請重設碼' }}</button>
      <button class="secondary" :disabled="busy" @click="changeStep()">返回登入</button>
    </template>
    <template v-else-if="route.path === '/login'">
      <h1>歡迎回到 {{ studio.studio_name }}</h1>
      <p class="quiet">登入以查看課程、預約與教室營運資訊。</p>
      <RouterLink class="button secondary" to="/explore">免登入瀏覽課表與方案價格</RouterLink>
      <p v-if="route.query.claimed === '1'" class="message success">已完成帳號認領，請使用新密碼登入。</p>
      <p v-if="lineBanner" class="message" :class="lineBanner.tone">{{ lineBanner.text }}</p>
      <p v-if="authIssue" class="message warning">{{ authIssue }}</p>
      <form class="stack" @submit.prevent="submit">
        <label>電子郵件<input v-model="email" type="email" autocomplete="username" required placeholder="name@example.com" /></label>
        <label>密碼<input v-model="password" type="password" maxlength="256" autocomplete="current-password" required /></label>
        <button class="primary" type="submit" :disabled="busy">登入 <ArrowRight :size="18" /></button>
      </form>
      <button class="secondary" :disabled="busy" @click="changeStep('request')">忘記密碼</button>
      <button v-if="showLineLogin" type="button" class="line-btn" :disabled="busy" @click="startLineLogin">
        使用 LINE 帳號登入
      </button>
      <Feedback :busy="busy" :error="error" :notice="notice" />
      <div v-if="demoMode && $route.path === '/login'" class="demo">
        <span class="quiet">開發示範帳號快填</span>
        <div class="actions"><button type="button" class="small secondary" @click="demo('student')">學生</button><button type="button" class="small secondary" @click="demo('teacher')">老師</button><button type="button" class="small secondary" @click="demo('admin')">管理員</button></div>
        <div v-if="demoMode"><button type="button" class="small secondary" @click="demo('teacher2')">第二位老師</button></div>
      </div>
      <RouterLink to="/claim">認領帳號／重設密碼 <ArrowRight :size="15" /></RouterLink>
    </template>
    <RegistrationForm v-else-if="route.path === '/register'" @registered="router.replace(loginDestination(route.query.redirect))" />
    <template v-else>
      <h1>認領帳號／重設密碼</h1>
      <div class="tabs"><button type="button" :class="{ active: mode === 'request' }" :disabled="busy" @click="mode = 'request'; error = ''; notice = ''">申請舊帳號認領</button><button type="button" :class="{ active: mode === 'verify' }" :disabled="busy" @click="mode = 'verify'; error = ''; notice = ''">輸入認領碼／重設碼</button></div>
      <form class="stack" @submit.prevent="submit">
        <label v-if="mode === 'request'">帳號電子郵件<input v-model="email" type="email" autocomplete="email" required /></label>
        <template v-else>
          <p class="quiet">請輸入由櫃檯／管理員核發的一次性認領碼或重設密碼碼（效期 15 分鐘）。</p>
          <label>一次性認領碼／重設碼<input v-model="code" autocomplete="one-time-code" required /></label>
          <label>設定新密碼（至少 12 個字元）<input v-model="password" type="password" minlength="12" maxlength="256" autocomplete="new-password" required /></label>
          <label>確認新密碼<input v-model="confirmPassword" type="password" minlength="12" maxlength="256" autocomplete="new-password" required /></label>
        </template>
        <button class="primary" type="submit" :disabled="busy">{{ mode === 'request' ? '送出申請' : '完成設定新密碼' }}</button>
      </form>
      <Feedback :busy="busy" :error="error" :notice="notice" />
      <RouterLink to="/login">返回登入</RouterLink>
    </template>
  </section>
</template>
