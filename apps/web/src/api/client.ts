import { ref } from 'vue'
import type { WebSession } from './types'
import { needsReauth } from './financeRoutes'

const messages: Record<string, string> = {
  ALREADY_CHECKED_IN: '此預約已報到，無法取消或請假。',
  SESSION_HAS_ATTENDANCE: '此場次已有點名紀錄，無法異動。',
  LATE_CANCEL_CONFIRM_REQUIRED: '已超過免費取消期限，繼續取消將依規定扣點。',
  LEAVE_LIMIT_REACHED: '本期可請假次數已用完。',
  LEAVE_DEADLINE_PASSED: '已超過本堂課的請假期限。',
  COHORT_LEAVE_NOT_ALLOWED: '這筆預約目前無法申請期班請假。',
  MAKEUP_EXPIRED: '補課資格或所選時段已超過補課期限。',
  MAKEUP_CATEGORY_MISMATCH: '所選課程不符合可補課分類。',
  MAKEUP_ALREADY_REDEEMED: '此補課權益已使用，請重新整理。',
  SUBSTITUTE_REQUEST_EXISTS: '此場次已有代課申請待審核。',
  TEACHER_CONFLICT: '老師時段衝突或不符合授課資格，請重新選擇。',
  INVALID_RESET_TOKEN: '重設碼無效、已使用或已過期，請重新申請。',
  INVALID_TAX_ID: '統一編號須為 8 碼數字。',
  ORDER_NOT_PAYABLE: '此訂單已無法付款，請重新整理訂單紀錄。',
  MIXED_REFUND_SOURCE: '兩張課卡的付款來源不一致，無法結轉。請由財務人員核對退款來源。',
  PRICE_CHANGED: '方案價格或折扣已變動，請重新試算確認金額後再收款',
  ATTENDANCE_CHANGED: '點名名單已被其他人更新，請重新載入並核對後再完課。',
  KIOSK_LOCKED: '目前為自助報到模式，請先驗證工作人員身分。',
  INVALID_KIOSK_CREDENTIALS: '工作人員信箱或密碼不正確，請重新輸入。',
  CARD_EXPIRED: '課卡已過期，請先確認課卡效期。',
  REFUND_REVIEW_REQUIRED: '訂單待退費審查，請先確認是否已入帳。',
  ORDER_NOT_IN_REFUND_REVIEW: '訂單已不在待退費審查中，請更新清單。',
  RESERVED_POINTS: '課卡仍有預約保留點數，請先處理相關預約。',
  CARD_INACTIVE: '課卡目前未生效或已停用。',
  EMPTY_CARD: '課卡已無剩餘點數。',
  CARD_NOT_FROZEN: '課卡目前未凍結，請重新整理。',
  ORDER_NOT_FULFILLED: '訂單完成核帳後即可查看收據。',
  CUSTOM_THEME_COLOR_REQUIRED: '自訂主題需要有效的主色。',
  REGISTRATION_DISABLED: '教室目前未開放自助註冊，請洽櫃檯。',
  EMAIL_EXISTS: '此 Email 已註冊，請登入或認領原帳號。',
  WAIVER_VERSION_MISMATCH: '切結書已有更新，請重新載入後閱讀最新版。',
  PLAN_SOLD_OUT: '此限量課卡方案已售完。',
  PLAN_STUDENT_LIMIT: '您已達此方案的每人限購張數上限。',
  BOOKING_NOT_OPEN_YET: '此場次尚未到達開放預約時間，請於開放後再來搶課。',
  BOOKING_CLOSED: '已超過本場次預約截止時間。',
  PLAN_NOT_YET_ON_SALE: '此課卡方案尚未到達預約上市時間，暫無法購買。',
  PLAN_SALE_ENDED: '此課卡方案已超過預約下架時間，請改選其他方案。',
  FIRST_TIME_ONLY: '此方案僅限首次購卡之新學員購買。',
  CHECKIN_TOKEN_EXPIRED: '報到碼已到期，請學員重新整理 QR。',
  SESSION_CONFLICT_REASSIGN_FIRST: '此時段您已有實際授課場次，請先聯繫管理員改派代課後再登記請假。',
  OVERLAPPING_AVAILABILITY: '這段時間與既有固定可排時段重疊。',
  CHECKIN_TOO_EARLY: '尚未進入課前 45 分鐘的報到時段。',
  INVALID_CHECKIN_TOKEN: '報到碼無效，請重新掃描或貼上完整字串。',
  SESSION_ENDED: '場次已結束，無法報到。',
  TEACHER_NOT_QUALIFIED: '這位老師無法教授所選課程。',
  NO_ROOM_AVAILABLE: '該時段已無可用教室，請重新查詢。',
  UNAVAILABLE: '此時段已無法預約，請重新查詢。',
  NOT_ONE_ON_ONE_COURSE: '找不到啟用的一對一課程。',
  INVALID: '資料格式有誤，請確認欄位。',
  INVALID_PASSWORD: '目前密碼不正確，請重新輸入',
  UNAUTHORIZED: '帳號、密碼有誤，或登入已逾時。',
  FORBIDDEN: '目前帳號沒有執行這項操作的權限。',
  CSRF: '登入驗證已更新，請再送出一次。',
  REAUTH: '管理員密碼不正確，請重新驗證。',
  NOT_FOUND: '找不到資料，或資料目前無法操作。',
  CONFLICT: '資料狀態衝突，請重新整理後確認。',
  FULL: '這堂課已額滿，可以改加入候補。',
  INSUFFICIENT_POINTS: '可用點數不足，請檢查課卡資格與效期。',
  PERIOD_CLOSED: '該會計期間已關帳，無法寫入。',
  IDEMPOTENCY_CONFLICT: '重送資料與原操作不同，請重新整理確認結果。',
  IDEMPOTENCY_REQUIRED: '操作識別碼無效，請重新整理。',
  RATE_LIMIT: '操作過於頻繁，請稍後再試。',
  FENCED: '系統目前為唯讀維護狀態，這次操作尚未確認。恢復後請重試。',
  INTERNAL: '伺服器暫時無法處理。若剛送出操作，請使用相同資料重試。',
  NETWORK: '連線中斷或逾時。若剛送出操作，請使用相同資料重試。',
  CANCELLED: '已取消密碼驗證。',
  INVALID_AVATAR_IMAGE: '頭像格式或大小不符，請選擇有效的 PNG、JPEG 或 WebP 圖片。',
  AVATAR_IMAGE_REQUIRED: '請先上傳自訂頭像。',
  LINE_AVATAR_UNAVAILABLE: '目前無法取得 LINE 頭像，請確認 LINE 已設定個人照片。',
  LINE_NOT_LINKED: '此 LINE 帳號尚未綁定本系統，請先以 Email 登入後於「我的帳戶」綁定 LINE。',
  LINE_NOT_CONFIGURED: '系統尚未完成 LINE 登入設定，請聯絡管理員。',
  INVALID_STATE: 'LINE 驗證狀態已逾時或無效，請重新操作。',
}
const details: Record<string, string> = {
  LINE_ALREADY_LINKED: '此 LINE 帳號已綁定至其他系統帳號。',
  COUPON_INACTIVE: '優惠碼不存在或已停用。',
  COUPON_TIME: '優惠碼目前不在有效期間。',
  COUPON_PLAN: '此優惠碼不適用於所選課卡。',
  COUPON_MINIMUM: '尚未達到優惠碼最低消費。',
  COUPON_EXHAUSTED: '優惠碼已達總限量。',
  COUPON_STUDENT_LIMIT: '已達此優惠碼的每人使用上限。',
}

export class RequestError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number, detail?: string) {
    super((messages[detail ?? ''] ?? messages[code] ?? '無法完成請求。') +
      (detail && !messages[detail] && detail !== code && ['INVALID', 'CONFLICT', 'NOT_FOUND', 'PERIOD_CLOSED'].includes(code) ? ' ' + (details[detail] ?? detail) : ''))
    this.code = detail && messages[detail] ? detail : code
    this.status = status
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'
type WriteMethod = Exclude<Method, 'GET'>
type Prompt = (message?: string) => Promise<string | null>
export const maintenance = ref(false)
let csrfToken: string | undefined
let sessionIdentity = ''
let revision = 0
export function identityKey(user?: WebSession['user']) {
  return user ? JSON.stringify([user.id, !!user.kiosk_mode, [...user.roles].sort()]) : ''
}
let prompt: Prompt | undefined
let sessionLost: (() => void) | undefined
let sessionChanged: ((session: WebSession) => void) | undefined
interface Operation { key: string; pending?: Promise<unknown>; uncertain?: boolean }
const operations = new Map<string, Operation>()

export function configureClient(options: { reauth: Prompt; onUnauthorized: () => void; onSessionChanged?: (session: WebSession) => void }) {
  prompt = options.reauth
  sessionLost = options.onUnauthorized
  sessionChanged = options.onSessionChanged
}
export function setSession(token?: string, user?: WebSession['user']) {
  const next = identityKey(user)
  if (next !== sessionIdentity || !user) {
    revision++
    operations.clear()
  }
  csrfToken = token
  sessionIdentity = next
}

function operationKey() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Web Crypto also exposes getRandomValues on the trusted development LAN over HTTP.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

async function request<T>(path: string, method: Method, body?: string, key?: string, password?: string, receive?: (headers: Headers) => void): Promise<T> {
  const started = revision
  const url = path.startsWith('/health/') ? path : '/api/v1' + path
  const headers = new Headers({ Accept: 'application/json' })
  if (method !== 'GET') {
    headers.set('Content-Type', 'application/json')
    if (csrfToken) headers.set('X-CSRF-Token', csrfToken)
    if (key) headers.set('Idempotency-Key', key)
    if (password !== undefined) {
      const bytes = new TextEncoder().encode(password)
      headers.set('X-Reauth-Password-B64', btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')))
      if (/^[\x20-\x7e]+$/.test(password) && password === password.trim()) headers.set('X-Reauth-Password', password)
    }
  }

  let response: Response
  try {
    response = import.meta.env.VITE_DEMO_MODE === 'true'
      ? await (await import('./demoMock')).demoRequest(path, method, headers, body)
      : await fetch(url, {
      method, headers, body, credentials: 'include', cache: 'no-store',
      signal: AbortSignal.timeout(45_000),
    })
  } catch {
    throw new RequestError('NETWORK', 0)
  }
  if (started !== revision && !path.startsWith('/public/')) throw new RequestError('CANCELLED', 0)
  if (path.startsWith('/health/') && response.status === 503) return await response.json() as T
  if (response.ok) {
    receive?.(response.headers)
    try {
      return await response.json() as T
    } catch {
      throw new RequestError('NETWORK', 0)
    }
  }
  const error = await response.json().catch(() => ({})) as { error?: string; message?: string }
  if (path === '/me/password' && method === 'POST' && response.status === 401 && error.error === 'UNAUTHORIZED' && error.message === 'INVALID_PASSWORD') {
    throw new RequestError('INVALID_PASSWORD', 401)
  }
  if (error.error === 'FENCED') maintenance.value = true
  if (error.error === 'INVALID_KIOSK_CREDENTIALS' || error.message === 'INVALID_KIOSK_CREDENTIALS') throw new RequestError('INVALID_KIOSK_CREDENTIALS', response.status)
  if (error.error === 'KIOSK_LOCKED' && path !== '/me') {
    const fresh = await get<WebSession>('/me')
    if (started === revision) sessionChanged?.(fresh)
  }
  if (response.status === 401 && path !== '/me' && !path.endsWith('/kiosk/exit') && !path.startsWith('/auth/')) sessionLost?.()
  throw new RequestError(error.error ?? 'INTERNAL', response.status, error.message)
}

export const get = <T>(path: string) => request<T>(path, 'GET')

export async function getWithHeaders<T>(path: string) {
  let headers = new Headers()
  const data = await request<T>(path, 'GET', undefined, undefined, undefined, value => { headers = value })
  return { data, headers }
}

export async function resetPreview() {
  if (import.meta.env.VITE_DEMO_MODE === 'true') {
    (await import('./demoMock')).resetDemo()
    setSession()
    maintenance.value = false
    sessionLost?.()
  }
}

export async function previewCsv(kind: string) {
  if (import.meta.env.VITE_DEMO_MODE === 'true') return (await import('./demoMock')).demoSamples(kind)
  return ''
}

async function execute<T>(path: string, method: WriteMethod, body: string, key?: string): Promise<T> {
  const started = revision
  const requiresPassword = needsReauth(method, path, JSON.parse(body))
  let passwordMessage: string | undefined
  let csrfRefreshed = false
  while (true) {
    let password: string | undefined
    if (requiresPassword) {
      const entered = await prompt?.(passwordMessage)
      if (entered == null) throw new RequestError('CANCELLED', 0)
      password = entered
    }
    try {
      if (started !== revision) throw new RequestError('CANCELLED', 0)
      return await request<T>(path, method, body, key, password)
    } catch (error) {
      if (error instanceof RequestError && error.code === 'REAUTH' && requiresPassword) {
        passwordMessage = error.message
        continue
      }
      if (error instanceof RequestError && error.code === 'CSRF' && !csrfRefreshed) {
        const fresh = await get<WebSession>('/me')
        if (started !== revision) throw new RequestError('CANCELLED', 0)
        if (sessionIdentity !== identityKey(fresh.user)) {
          sessionChanged?.(fresh)
          throw new RequestError('CONFLICT', 409, '登入帳號已變更，請重新確認操作。')
        }
        csrfToken = fresh.csrfToken
        csrfRefreshed = true
        continue
      }
      throw error
    } finally {
      password = undefined
    }
  }
}

export function write<T = unknown>(path: string, body: object = {}, method: WriteMethod = 'POST'): Promise<T> {
  const payload = JSON.stringify(body)
  if (path.startsWith('/admin/checkin/kiosk/')) return execute<T>(path, method, payload, operationKey())
  if (path.startsWith('/auth/')) return execute<T>(path, method, payload)
  const fingerprint = JSON.stringify([method, path, payload])
  const operation: Operation = operations.get(fingerprint) ?? { key: operationKey() }
  if (operation.pending) return operation.pending as Promise<T>
  operations.set(fingerprint, operation)
  const pending = execute<T>(path, method, payload, operation.key)
    .then(result => {
      maintenance.value = false
      if (operations.get(fingerprint) === operation) operations.delete(fingerprint)
      return result
    })
    .catch((error: unknown) => {
      if (error instanceof RequestError) {
        if (error.code === 'NETWORK' || (error.status >= 500 && error.code !== 'FENCED')) operation.uncertain = true
        if (!operation.uncertain && error.status >= 400 && error.status < 500 &&
            error.status !== 429 && operations.get(fingerprint) === operation) operations.delete(fingerprint)
      }
      throw error
    })
    .finally(() => { operation.pending = undefined })
  operation.pending = pending
  return pending
}

export async function demoCheckinToken() {
  if (import.meta.env.VITE_DEMO_MODE === 'true') return (await import('./demoMock')).demoCheckinToken()
  return ''
}

export async function demoPrivateCourses(): Promise<{ id: string; name: string; type: string }[]> {
  if (import.meta.env.VITE_DEMO_MODE === 'true') return (await import('./demoMock')).demoPrivateCourses()
  return []
}
