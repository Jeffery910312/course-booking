import { createRouter, createWebHashHistory, createWebHistory } from 'vue-router'
import type { Role } from '@booking/shared'
import { canOpenAdmin, isAdmin } from './lib/permissions'
import { connectAuth, defaultPath, initialize, user } from './lib/state'

export const router = createRouter({
  history: import.meta.env.VITE_DEMO_MODE === 'true' ? createWebHashHistory() : createWebHistory(),
  scrollBehavior: () => ({ top: 0 }),
  routes: [
    { path: '/', redirect: to => ({ path: '/login', query: to.query }) },
    { path: '/login', component: () => import('./views/Auth.vue') },
    { path: '/claim', component: () => import('./views/Auth.vue') },
    { path: '/student/:page(\\w+)?', component: () => import('./views/Student.vue'), meta: { role: 'STUDENT' } },
    { path: '/teacher/:page(\\w+)?', component: () => import('./views/Teacher.vue'), meta: { role: 'TEACHER' } },
    { path: '/admin/:page([a-z-]+)?', component: () => import('./views/Admin.vue'), meta: { role: 'ADMIN' } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})
connectAuth(() => { void router.replace('/login') })
router.beforeEach(async to => {
  await initialize()
  const role = to.meta.role as Role | undefined
  if (role && !user.value) return '/login'
  if (role === 'ADMIN' && !canOpenAdmin(user.value?.roles ?? [], String(to.params.page || 'overview'))) return defaultPath()
  if (role && role !== 'ADMIN' && !user.value?.roles.includes(role)) return defaultPath()
  if (to.path === '/login' && user.value?.roles.length) {
    const line = typeof to.query.line === 'string' ? to.query.line : new URLSearchParams(window.location.search).get('line')
    if (line === 'linked' || line === 'error') {
      return { path: (isAdmin(user.value.roles) ? '/admin' : defaultPath()) + '/account', query: to.query }
    }
    return defaultPath()
  }
})
