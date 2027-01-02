<script setup lang="ts">
import { waitingWorker, applyUpdate } from './lib/updates'
import Avatar from './components/Avatar.vue'
import { canView, loginDestination } from './router'
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch, watchEffect } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
import { ChevronRight, Menu, WifiOff, X } from 'lucide-vue-next'
import type { Role } from '@booking/shared'
import { get, maintenance, resetPreview } from './api/client'
import { statusLabel } from './lib/format'
import { managementRoles } from './lib/permissions'
import { adminNavigation, navigation } from './lib/navigation'
import { clearStudioPreview, isStudioPreview, loadStudioSettings, studio } from './lib/branding'
import BrandMark from './components/BrandMark.vue'
import QuickJump from './components/QuickJump.vue'
import ReauthModal from './components/ReauthModal.vue'
import ThemeCycle from './components/ThemeCycle.vue'
import { defaultPath, initialize, sessionNotice, selfCheckin, user, userKey, refreshIdentity } from './lib/state'

const route = useRoute()
const router = useRouter()
const role = computed(() => route.meta.role as Role | undefined)
const links = computed(() => role.value === 'ADMIN' ? adminNavigation(user.value?.roles ?? []) : role.value ? navigation[role.value] : [])
const active = computed(() => links.value.find(item => item.path === route.path) ?? links.value[0])
const drawer = ref(false)
const LockedStation = defineAsyncComponent(() => import('./views/admin/CheckinKiosk.vue'))
const viewKey = computed(() => userKey.value + route.path)
const routeAllowed = computed(() => canView(role.value, route.params.page))
watch(userKey, (next, previous) => {
  drawer.value = false
  if (!route.matched.length) return
  if (selfCheckin.value) {
    if (route.fullPath !== '/admin/checkin') void router.replace('/admin/checkin')
  } else if (previous && next && role.value && !routeAllowed.value) {
    void router.replace(defaultPath())
  } else if (previous && !next && role.value) {
    void router.replace({ path: '/login', query: { redirect: route.fullPath } })
  }
})
async function checkIdentity() {
  if (document.hidden) return
  try {
    await refreshIdentity()
    if (route.path === '/login' && user.value) await router.replace(loginDestination(route.query.redirect))
  } catch { /* A transient network error must never unlock a station. */ }
}
const demo = import.meta.env.VITE_DEMO_MODE === 'true'
const publicTitle: Record<string,string> = { '/login':'登入','/claim':'帳號認領','/register':'新會員註冊','/explore':'探索課程' }
watchEffect(() => { document.title = studio.value.studio_name + '｜' + (publicTitle[route.path] ?? active.value?.name ?? '課程預約') })
const resetDone = ref(false)
async function reset() {
  clearStudioPreview()
  await resetPreview()
  await loadStudioSettings()
  drawer.value = false
  resetDone.value = true
}
const offline = ref(!navigator.onLine)
function connectivity() { offline.value = !navigator.onLine }
async function reconnect() {
  connectivity()
  if (user.value) await checkIdentity()
  else await initialize()
  void checkWriter()
  void loadStudioSettings()
  if (user.value && route.path === '/login') await router.replace(loginDestination(route.query.redirect))
}
let refresh: ReturnType<typeof setInterval>
let checkingWriter = false
async function checkWriter() {
  if (offline.value || checkingWriter) return
  checkingWriter = true
  try {
    const result = await get<{ ok: boolean; writer?: boolean; state?: string }>('/health/ready')
    if (!result.ok || typeof result.writer === 'boolean') maintenance.value = !result.ok || !result.writer
  } catch { /* Keep the latest known maintenance state. */ }
  finally { checkingWriter = false }
}
onMounted(() => {
  void loadStudioSettings()
  document.addEventListener('visibilitychange', checkIdentity)
  window.addEventListener('online', reconnect)
  window.addEventListener('offline', connectivity)
  void checkWriter()
  refresh = setInterval(() => { if (maintenance.value) void checkWriter() }, 15_000)
})
onUnmounted(() => {
  document.removeEventListener('visibilitychange', checkIdentity)
  window.removeEventListener('online', reconnect)
  window.removeEventListener('offline', connectivity)
  clearInterval(refresh)
})
</script>

<template>
  <LockedStation v-if="selfCheckin" :key="userKey" />
  <template v-else-if="routeAllowed" :key="userKey || 'guest'">
  <section v-if="demo" class="preview-banner message warning">
    <span>GitHub Pages 前端預覽模式（瀏覽器記憶體模擬資料，非正式資料庫與帳務系統）</span>
    <button class="secondary small" @click="reset">重置模擬資料</button>
    <span v-if="resetDone" role="status">已重置模擬資料。</span>
  </section>
  <div v-if="role" class="workspace" :class="{ 'admin-workspace': role === 'ADMIN' }">
    <div v-if="drawer" class="drawer-shade" @click="drawer = false"></div>
    <aside v-if="role === 'ADMIN'" class="sidebar" :class="{ open: drawer }" aria-label="管理後台">
      <div class="sidebar-brand"><RouterLink class="brand" to="/admin" @click="drawer = false"><BrandMark /></RouterLink><button class="icon-button drawer-close" aria-label="關閉選單" @click="drawer = false"><X /></button></div>
      <p class="sidebar-label">管理後台</p>
      <nav class="side-nav">
        <RouterLink v-for="item in links" :key="item.path" :to="item.path" :class="{ selected: active?.path === item.path }" :aria-current="active?.path === item.path ? 'page' : undefined" @click="drawer = false">
          <component :is="item.icon" :size="19" />{{ item.name }}<ChevronRight v-if="active?.path === item.path" class="side-arrow" :size="14" />
        </RouterLink>
      </nav>
    </aside>
    <div class="workspace-body">
      <header class="topbar">
        <div class="topbar-inner">
          <button v-if="role === 'ADMIN'" class="icon-button mobile-menu" :aria-expanded="drawer" aria-label="開啟管理選單" @click="drawer = !drawer"><Menu /></button>
          <RouterLink v-if="role !== 'ADMIN'" class="brand" :to="links[0].path"><BrandMark /></RouterLink>
          <div v-else class="top-location"><BrandMark /> <ChevronRight :size="14" /> <span>{{ active?.name }}</span></div>
          <div class="topbar-actions">
            <QuickJump v-if="role === 'ADMIN'" />
            <ThemeCycle />
            <RouterLink v-if="user" class="role-pill" :to="role === 'ADMIN' ? '/admin/account' : links[4].path" :title="statusLabel(role === 'ADMIN' ? managementRoles.find(value => user?.roles.includes(value)) ?? role : role) + '視角 · 我的帳戶'">
              <Avatar size="xs" :name="user.display_name || user.real_name || user.email" :src="user.avatar_url" alt="" />
              <span>{{ user.display_name || user.real_name || user.email }}</span>
            </RouterLink>
          </div>
        </div>
      </header>
      <main class="content">
        <p v-if="isStudioPreview" class="message warning" role="status">即時預覽中（尚未儲存）</p>
        <div v-if="sessionNotice" class="message success section-head" role="status">{{ sessionNotice }}<button type="button" class="secondary small" @click="sessionNotice = ''">關閉提示</button></div>
        <p v-if="offline" class="message warning connection" role="status"><WifiOff :size="18" />目前離線。請恢復網路後再查詢或送出操作。</p>
        <p v-if="maintenance" class="message warning connection" role="alert">系統正在唯讀維護。請在恢復寫入後，以相同資料重試未確認操作。</p>
        <RouterView :key="viewKey" />
      </main>
      <nav v-if="role !== 'ADMIN'" class="bottom-nav" aria-label="主要導覽">
        <RouterLink v-for="item in links" :key="item.path" :to="item.path" :class="{ selected: active?.path === item.path }" :aria-current="active?.path === item.path ? 'page' : undefined"><component :is="item.icon" :size="21" /><span>{{ item.name }}</span></RouterLink>
      </nav>
    </div>
  </div>
  <main v-else class="auth-shell">
    <header class="auth-header">
      <RouterLink class="brand" :to="defaultPath()"><BrandMark /></RouterLink>
      <ThemeCycle />
    </header>
    <p v-if="offline" class="message warning" role="status">目前離線，請恢復網路後再登入。</p>
    <p v-if="maintenance" class="message warning" role="alert">系統正在唯讀維護，請稍後再試。</p>
    <RouterView v-if="route.matched.length" :key="route.path" />
    <p v-else class="quiet" role="status">正在確認登入狀態…</p>
  </main>
  <button v-if="waitingWorker" class="primary small update-button no-print" @click="applyUpdate">偵測到新版本，點此更新</button>
  <ReauthModal />
  </template>
</template>

<style scoped>
.preview-banner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem 1rem; border-radius: 0; }
.role-pill { gap:.45rem; padding-inline:.5rem .8rem; }
.role-pill > span:last-child { overflow:hidden; text-overflow:ellipsis; max-width:min(22vw,12rem); }
.topbar-inner .brand { min-width:0; }
@media (max-width: 600px) {
  .role-pill { padding-inline:.4rem; gap:.3rem; }
  .role-pill > span:last-child { max-width:4.5em; }
  .topbar-inner :deep(.brand-name) { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .topbar-inner :deep(.brand-mark) { min-width:0; }
}
</style>
