import { createRouter, createWebHashHistory, createWebHistory } from 'vue-router'
import type { Role } from '@booking/shared'
import { canOpenAdmin, isAdmin } from './lib/permissions'
import { connectAuth, defaultPath, initialize, sessionNotice, user } from './lib/state'

export const router = createRouter({
  history: import.meta.env.VITE_DEMO_MODE === 'true' ? createWebHashHistory() : createWebHistory(),
  scrollBehavior: () => ({ top: 0 }),
  routes: [
    { path: '/', redirect: to => ({ path: '/login', query: to.query }) },
    { path: '/login', component: () => import('./views/Auth.vue') },
    { path: '/explore', component: () => import('./views/Explore.vue') },
    { path: '/register', component: () => import('./views/Auth.vue') },
    { path: '/claim', component: () => import('./views/Auth.vue') },
    { path: '/student/:page(\\w+)?', component: () => import('./views/Student.vue'), meta: { role: 'STUDENT' } },
    { path: '/teacher/:page(\\w+)?', component: () => import('./views/Teacher.vue'), meta: { role: 'TEACHER' } },
    { path: '/admin/:page([a-z-]+)?', component: () => import('./views/Admin.vue'), meta: { role: 'ADMIN' } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})
export function canView(role: unknown, page: unknown) {
  if (!role) return true
  if (!user.value) return false
  if (role === 'ADMIN') return canOpenAdmin(user.value.roles, String(page || 'overview'))
  return (role === 'STUDENT' || role === 'TEACHER') && user.value.roles.includes(role)
}
export function loginDestination(value: unknown) {
  if (typeof value !== 'string' || !value.startsWith('/') || /^[\\/]{2}/.test(value) || value.includes('\\')) return defaultPath()
  const route = router.resolve(value)
  const role = route.meta.role
  return role && canView(role, route.params.page) ? route.fullPath : defaultPath()
}

// OAuth leaves the document; keep only the validated return route for the callback.
const returnCookie = 'booking_line_return'
export function rememberLineReturn(value: unknown) {
  document.cookie = returnCookie + '=; Max-Age=0; Path=/; SameSite=Lax'
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\') || !router.resolve(value).meta.role) return
  const encoded = encodeURIComponent(value)
  if (encoded.length > 2048) return
  document.cookie = returnCookie + '=' + encoded + '; Max-Age=600; Path=/; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '')
}
function consumeLineReturn() {
  const encoded = document.cookie.split('; ').find(entry => entry.startsWith(returnCookie + '='))?.slice(returnCookie.length + 1)
  rememberLineReturn(undefined)
  try { return encoded ? decodeURIComponent(encoded) : undefined } catch { return undefined }
}
connectAuth(() => {
  const current = router.currentRoute.value
  void router.replace({ path: '/login', query: current.meta.role ? { redirect: current.fullPath } : {} })
})
router.beforeEach(async to => {
  await initialize()
  if (user.value?.kiosk_mode) return to.fullPath === '/admin/checkin' || '/admin/checkin'
  const role = to.meta.role as Role | undefined
  if (role && !user.value) return { path: '/login', query: { redirect: to.fullPath } }
  if (!canView(role, to.params.page)) return defaultPath()
  if (to.path === '/login' && user.value?.roles.length) {
    const line = typeof to.query.line === 'string' ? to.query.line : new URLSearchParams(window.location.search).get('line')
    if (line === 'login_ok') { sessionNotice.value = '已完成 LINE 登入驗證。'; return loginDestination(consumeLineReturn()) }
    if (line === 'linked' || line === 'error') {
      return { path: (isAdmin(user.value.roles) ? '/admin' : defaultPath()) + '/account', query: to.query }
    }
    return loginDestination(to.query.redirect)
  }
})
