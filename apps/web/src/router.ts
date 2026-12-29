import { createRouter, createWebHashHistory, createWebHistory } from 'vue-router'
import type { Role } from '@booking/shared'
import { connectAuth, defaultPath, initialize, user } from './lib/state'

export const router = createRouter({
  history: import.meta.env.VITE_DEMO_MODE === 'true' ? createWebHashHistory() : createWebHistory(),
  scrollBehavior: () => ({ top: 0 }),
  routes: [
    { path: '/', redirect: '/login' },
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
  if (role && !user.value?.roles.includes(role)) return defaultPath()
  if (to.path === '/login' && user.value?.roles.length) return defaultPath()
})
