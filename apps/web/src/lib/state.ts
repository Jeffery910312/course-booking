import { computed, ref, shallowRef } from 'vue'
import type { User, WebSession } from '../api/types'
import { configureClient, get, identityKey, RequestError, setSession, write } from '../api/client'

import { adminNavigation } from './navigation'
import { canManage, isAdmin, type WebRole } from './permissions'

export const user = shallowRef<User>()
export const selfCheckin = computed(() => user.value?.kiosk_mode === true)
export const userKey = computed(() => identityKey(user.value))
export const allowed = (path: string, method = 'GET') =>
  canManage(user.value?.roles ?? [], path, method !== 'GET')
export async function refreshIdentity() {
  const revision = identityRevision
  try {
    const fresh = await get<WebSession>('/me')
    if (revision === identityRevision) accept(fresh)
  } catch (error) {
    if (revision === identityRevision && error instanceof RequestError && error.status === 401) {
      clearIdentity()
    }
    throw error
  }
}

export async function lockKiosk() {
  const id = user.value!.id
  const result = await write<{ kiosk_mode: boolean; csrfToken: string }>('/admin/checkin/kiosk/enter')
  if (!result.kiosk_mode) throw new Error('自助模式啟動失敗，請重試。')
  // Immediately remove the operator identity, including if the follow-up GET fails.
  accept({ csrfToken: result.csrfToken, user: {
    id, student_id: null, teacher_id: null, roles: ['KIOSK'], kiosk_mode: true, email: '', real_name: '自助報到站', nickname: '',
    display_name: '自助報到站', avatar_mode: 'DEFAULT', avatar_url: null, line_linked: false, line_picture_url: null,
  } })
  await refreshIdentity()
}
export async function unlockKiosk(password: string, email: string) {
  const result = await write<WebSession & { kiosk_mode: boolean }>('/admin/checkin/kiosk/exit',
    { password, ...(email.trim() ? { email: email.trim() } : {}) })
  if (result.kiosk_mode !== false || !result.user || result.user.kiosk_mode || !result.csrfToken) throw new Error('無法確認工作人員身分。')
  accept(result)
}
export const authIssue = ref('')
export const sessionNotice = ref('')
let identityRevision = 0
export const reauth = shallowRef<{ message?: string; resolve: (password: string | null) => void }>()
export const rolePaths: Record<WebRole, string> = { KIOSK: '/admin/checkin', STUDENT: '/student', TEACHER: '/teacher', ADMIN: '/admin', OPS_ADMIN: '/admin', FINANCE_ADMIN: '/admin', SYSTEM_ADMIN: '/admin' }

export function defaultPath() {
  if (selfCheckin.value) return '/admin/checkin'
  const roles = user.value?.roles ?? []
  if (isAdmin(roles)) {
    const entries = adminNavigation(roles)
    return entries.find(entry => entry.key === 'overview' || entry.key === 'schedule' || entry.key === 'orders')?.path ?? entries[0]?.path ?? '/admin/account'
  }
  const role = roles.find(role => role === 'TEACHER') ?? roles[0]
  return role ? rolePaths[role] : '/login'
}

export function finishReauth(password: string | null) {
  const active = reauth.value
  reauth.value = undefined
  active?.resolve(password)
}

function clearIdentity() {
  identityRevision++
  sessionNotice.value = ''
  finishReauth(null)
  authIssue.value = ''
  setSession()
  user.value = undefined
}

export function connectAuth(redirect: () => void) {
  configureClient({
    onUnauthorized: () => { clearIdentity(); redirect() },
    onSessionChanged: accept,
    reauth: message => new Promise(resolve => {
      finishReauth(null)
      reauth.value = { message, resolve }
    }),
  })
}

function accept(session: WebSession) {
  identityRevision++
  if (identityKey(session.user) !== userKey.value) {
    finishReauth(null)
    sessionNotice.value = ''
  }
  setSession(session.csrfToken, session.user)
  user.value = session.user
  authIssue.value = ''
}

let restoring: Promise<void> | undefined
export function initialize() {
  if (!restoring) {
    const revision = identityRevision
    restoring = get<WebSession>('/me').then(session => {
      if (revision === identityRevision) accept(session)
    }).catch((error: unknown) => {
      if (revision !== identityRevision) return
      if (error instanceof RequestError && error.status === 401) { authIssue.value = ''; return }
      authIssue.value = errorText(error)
      restoring = undefined
    })
  }
  return restoring
}
export async function register(body: Record<string, unknown>) {
  accept(await write<WebSession>('/auth/register', body))
  await refreshIdentity().catch(() => {})
}
export async function login(email: string, password: string) {
  accept(await write<WebSession>('/auth/login', { email, password }))
}
export async function loginWithLine(idToken: string) {
  accept(await write<WebSession>('/auth/line/liff', { id_token: idToken, mode: 'login' }))
}
export async function logout() {
  identityRevision++
  sessionNotice.value = ''
  finishReauth(null)
  authIssue.value = ''
  try {
    await write('/auth/logout')
  } catch (error) {
    if (!(error instanceof RequestError && error.status === 401)) throw error
  }
  setSession()
  user.value = undefined
}
export const errorText = (cause: unknown) => cause instanceof Error ? cause.message : '發生未知錯誤。'

export function useAction() {
  const busy = ref(false)
  const error = ref('')
  const notice = ref('')
  async function run(task: () => Promise<void>, success?: string) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    notice.value = ''
    try {
      await task()
      if (success) notice.value = success
    } catch (cause) {
      if (!(cause instanceof RequestError && cause.code === 'CANCELLED')) error.value = errorText(cause)
    } finally {
      busy.value = false
    }
  }
  return { busy, error, notice, run }
}
export function useLatestRequest<T>() {
  const busy = ref(false)
  const error = ref('')
  let generation = 0
  function reset() { generation++; busy.value = false; error.value = '' }
  async function load(task: () => Promise<T>, commit: (value: T) => void) {
    const id = ++generation
    busy.value = true
    error.value = ''
    try {
      const value = await task()
      if (id === generation) commit(value)
    } catch (cause) {
      if (id === generation) error.value = errorText(cause)
    } finally {
      if (id === generation) busy.value = false
    }
  }
  return { busy, error, reset, load }
}
