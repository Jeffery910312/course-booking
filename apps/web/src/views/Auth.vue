<script setup lang="ts">
import { ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { ArrowRight } from 'lucide-vue-next'
import { write } from '../api/client'
import Feedback from '../components/Feedback.vue'
import { authIssue, defaultPath, login, useAction } from '../lib/state'

const route = useRoute()
const demoMode = import.meta.env.VITE_DEMO_MODE === 'true'
const router = useRouter()
const email = ref('')
const password = ref('')
const code = ref('')
const confirmPassword = ref('')
const mode = ref<'request' | 'verify'>('request')
const { busy, error, notice, run } = useAction()

function demo(role: string) {
  email.value = role + '@demo.test'
  password.value = 'Local-demo-2026!'
}

function submit() {
  return run(async () => {
    if (route.path === '/login') {
      try { await login(email.value.trim(), password.value) } finally { password.value = '' }
      await router.replace(defaultPath())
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
      await router.replace({ path: '/login', query: { claimed: '1' } })
    }
  })
}
</script>

<template>
  <section class="auth-card panel">
    <template v-if="route.path === '/login'">
      <h1>歡迎回到日常教室</h1>
      <p class="quiet">登入以查看課程、預約與教室營運資訊。</p>
      <p v-if="route.query.claimed === '1'" class="message success">已完成帳號認領，請使用新密碼登入。</p>
      <p v-if="authIssue" class="message warning">{{ authIssue }}</p>
      <form class="stack" @submit.prevent="submit">
        <label>電子郵件<input v-model="email" type="email" autocomplete="username" required placeholder="name@example.com" /></label>
        <label>密碼<input v-model="password" type="password" maxlength="256" autocomplete="current-password" required /></label>
        <button class="primary" type="submit" :disabled="busy">登入 <ArrowRight :size="18" /></button>
      </form>
      <Feedback :busy="busy" :error="error" :notice="notice" />
      <div v-if="$route.path === '/login'" class="demo">
        <span class="quiet">開發示範帳號快填</span>
        <div class="actions"><button type="button" class="small secondary" @click="demo('student')">學生</button><button type="button" class="small secondary" @click="demo('teacher')">老師</button><button type="button" class="small secondary" @click="demo('admin')">管理員</button></div>
        <div v-if="demoMode"><button type="button" class="small secondary" @click="demo('teacher2')">第二位老師</button></div>
      </div>
      <RouterLink to="/claim">Omcean 舊學員帳號認領 <ArrowRight :size="15" /></RouterLink>
    </template>
    <template v-else>
      <h1>認領舊學員帳號</h1>
      <div class="tabs"><button type="button" :class="{ active: mode === 'request' }" :disabled="busy" @click="mode = 'request'; error = ''; notice = ''">申請認領</button><button type="button" :class="{ active: mode === 'verify' }" :disabled="busy" @click="mode = 'verify'; error = ''; notice = ''">輸入認領碼</button></div>
      <form class="stack" @submit.prevent="submit">
        <label v-if="mode === 'request'">Omcean 帳號電子郵件<input v-model="email" type="email" autocomplete="email" required /></label>
        <template v-else>
          <p class="quiet">認領碼由櫃檯核發，效期 15 分鐘。</p>
          <label>一次性認領碼<input v-model="code" autocomplete="one-time-code" required /></label>
          <label>設定密碼（至少 12 個字元）<input v-model="password" type="password" minlength="12" maxlength="256" autocomplete="new-password" required /></label>
          <label>確認密碼<input v-model="confirmPassword" type="password" minlength="12" maxlength="256" autocomplete="new-password" required /></label>
        </template>
        <button class="primary" type="submit" :disabled="busy">{{ mode === 'request' ? '送出申請' : '認領並設定密碼' }}</button>
      </form>
      <Feedback :busy="busy" :error="error" :notice="notice" />
      <RouterLink to="/login">返回登入</RouterLink>
    </template>
  </section>
</template>
