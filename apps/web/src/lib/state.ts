import { ref, shallowRef } from 'vue'
import type { Principal, Role, SessionDTO } from '@booking/shared'
import { configureClient, get, RequestError, setSession, write } from '../api/client'

export const user = shallowRef<Principal>()
export const authIssue = ref('')
export const reauth = shallowRef<{ message?: string; resolve: (password: string | null) => void }>()
export const rolePaths: Record<Role, string> = { STUDENT: '/student', TEACHER: '/teacher', ADMIN: '/admin' }

export function defaultPath() {
  const role = user.value?.roles.find(role => role === 'ADMIN')
    ?? user.value?.roles.find(role => role === 'TEACHER') ?? user.value?.roles[0]
  return role ? rolePaths[role] : '/login'
}

export function finishReauth(password: string | null) {
  const active = reauth.value
  reauth.value = undefined
  active?.resolve(password)
}

export function connectAuth(redirect: () => void) {
  configureClient({
    onUnauthorized: () => { finishReauth(null); authIssue.value = ''; setSession(); user.value = undefined; redirect() },
    onSessionChanged: accept,
    reauth: message => new Promise(resolve => {
      finishReauth(null)
      reauth.value = { message, resolve }
    }),
  })
}

function accept(session: SessionDTO) {
  setSession(session.csrfToken, session.user.id)
  user.value = session.user
  authIssue.value = ''
}

let restoring: Promise<void> | undefined
export function initialize() {
  restoring ??= get<SessionDTO>('/me').then(accept).catch((error: unknown) => {
    if (!(error instanceof RequestError && error.status === 401)) authIssue.value = errorText(error)
  })
  return restoring
}
export async function login(email: string, password: string) {
  accept(await write<SessionDTO>('/auth/login', { email, password }))
}
export async function loginWithLine(idToken: string) {
  accept(await write<SessionDTO>('/auth/line/liff', { id_token: idToken, mode: 'login' }))
}
export async function logout() {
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
