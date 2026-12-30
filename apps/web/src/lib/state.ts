import { ref, shallowRef } from 'vue'
import type { Principal, SessionDTO } from '@booking/shared'
import { configureClient, get, RequestError, setSession, write } from '../api/client'

import { adminNavigation } from './navigation'
import { canManage, isAdmin, type WebRole } from './permissions'

type WebPrincipal = Omit<Principal, 'roles'> & { roles: WebRole[] }
type WebSession = Omit<SessionDTO, 'user'> & { user: WebPrincipal }
export const user = shallowRef<WebPrincipal>()
export const allowed = (path: string, method = 'GET') =>
  canManage(user.value?.roles ?? [], path, method !== 'GET')
export async function refreshIdentity() { accept(await get<WebSession>('/me')) }
export const authIssue = ref('')
export const sessionNotice = ref('')
let identityRevision = 0
export const reauth = shallowRef<{ message?: string; resolve: (password: string | null) => void }>()
export const rolePaths: Record<WebRole, string> = { STUDENT: '/student', TEACHER: '/teacher', ADMIN: '/admin', OPS_ADMIN: '/admin', FINANCE_ADMIN: '/admin', SYSTEM_ADMIN: '/admin' }

export function defaultPath() {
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

export function connectAuth(redirect: () => void) {
  configureClient({
    onUnauthorized: () => { identityRevision++; sessionNotice.value = ''; finishReauth(null); authIssue.value = ''; setSession(); user.value = undefined; redirect() },
    onSessionChanged: accept,
    reauth: message => new Promise(resolve => {
      finishReauth(null)
      reauth.value = { message, resolve }
    }),
  })
}

function accept(session: WebSession) {
  identityRevision++
  setSession(session.csrfToken, session.user.id)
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
  accept(await write<SessionDTO>('/auth/register', body))
  await refreshIdentity().catch(() => {})
}
export async function login(email: string, password: string) {
  accept(await write<SessionDTO>('/auth/login', { email, password }))
}
export async function loginWithLine(idToken: string) {
  accept(await write<SessionDTO>('/auth/line/liff', { id_token: idToken, mode: 'login' }))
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
