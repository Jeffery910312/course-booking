import { formatUnits, units } from '@booking/shared'

export function decimalToMinor(value: string): string {
  try {
    return units(value.trim()).toString()
  } catch {
    throw new Error('請輸入十進位數字，最多兩位小數。')
  }
}

function amount(value: string | bigint): string {
  const [whole, fraction] = formatUnits(BigInt(value)).split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return fraction === '00' ? grouped : grouped + '.' + fraction.replace(/0$/, '')
}

export function paymentLabel(order: import('../api/types').Order) {
  if (order.payment_method === 'CASH') return '現金'
  if (order.payment_method === 'BANK') return '銀行轉帳'
  if (order.status === 'FULFILLED') return '已核帳'
  if (order.status === 'PENDING_REVIEW') return '銀行轉帳待核對'
  return order.status === 'PENDING_PAYMENT' && order.bank_account_id ? '待付款／銀行轉帳' : '尚未收款'
}

export const money = (value: string | bigint) => 'NT$' + amount(value)
export const points = (value: string | bigint) => amount(value) + ' 點'
export function bpsPercent(bps: number): string {
  const value = BigInt(Math.trunc(bps))
  const sign = value < 0n ? '-' : ''
  const abs = value < 0n ? -value : value
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}%`
}
export const sum = <T>(items: T[], pick: (item: T) => string) =>
  items.reduce((total, item) => total + BigInt(pick(item)), 0n)

const taipei = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
export const dateTime = (value?: string | null) => value ? taipei.format(new Date(value)) : '—'
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date())
export function localInput(value: string) {
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) return ''
  const taipeiOffsetMs = 8 * 60 * 60 * 1000
  return new Date(parsed + taipeiOffsetMs).toISOString().slice(0, 16)
}
export function taipeiISO(value: string) {
  const trimmed = value.trim()
  const parsed = Date.parse(trimmed + '+08:00')
  if (!trimmed || !Number.isFinite(parsed)) throw new Error('請輸入有效的日期與時間。')
  return new Date(parsed).toISOString()
}
export const shortId = (value: string) => value.slice(0, 8)

export const labels: Record<string, string> = {
  IMMEDIATE: '立即開放', DAYS_BEFORE: '開課前 N 天開放', FIXED_TIME: '指定開放時間',
  ACTIVE: '有效', INACTIVE: '停用', PENDING_CLAIM: '待認領', ARCHIVED: '已封存', EXPIRED: '已到期',
  UNACTIVATED: '待啟用', PENDING_ACTIVATION: '待首次上課開卡', DEPLETED: '已用完', VOID: '作廢', VOIDED: '作廢', PENDING: '待處理',
  OPEN: '開放', PUBLISHED: '開放', SCHEDULED: '已排課', CLOSED: '已關帳', COMPLETED: '已完課', CANCELLED: '已取消',
  LATE_CANCEL: '逾期取消', CONFIRMED: '已確認', ATTENDED: '出席', NO_SHOW: '未到',
  WAITING: '候補中', PROMOTED: '已遞補', SKIPPED: '已跳過',
  PENDING_PAYMENT: '待付款', PENDING_REVIEW: '待核帳', FULFILLED: '已開卡',
  DRAFT: '草稿', CALCULATED: '已試算', PAID: '已發放', PASS: '通過', FAIL: '有異常',
  VALIDATED: '預檢通過', COMMITTED: '已匯入', ROLLED_BACK: '已回滾',
  GROUP: '團體課', ONE_ON_ONE: '一對一', WORKSHOP: '工作坊',
  ON_PURCHASE: '購買時啟用', ON_FIRST_SESSION: '首堂啟用', FIXED_PERIOD: '固定效期',
  ATTENDANCE_TIER: '出席階梯', BASE_SALARY: '每月底薪', PER_SESSION: '按堂',
  HOURLY: '時薪', BASE_PLUS_HEAD: '底額＋人頭', PER_POINT: '按點', REVENUE_SHARE: '營收分潤',
  OPS_ADMIN: '營運櫃檯', FINANCE_ADMIN: '財務管理', SYSTEM_ADMIN: '系統管理',
  FROZEN: '已凍結', RESUMED: '已解凍',
  OPERATIONAL_CLEAN: '日常點數一致', CUTOVER_VERIFIED: '通過完整切轉雙核驗', NOT_READY: '尚未達切轉門檻',
  VALUE_NOT_CHECKED: '尚未核對預收價值', RESERVED_NOT_INCLUDED: '未納入預約保留餘額',
  VALUE_DRIFT_PRESENT: '仍有預收價值差異', IDENTITY_CONFLICT_PRESENT: '仍有身分對應衝突',
  CONSECUTIVE_CUTOVER_DAYS_BELOW_3: '完整切轉核驗未連續達 3 天',
  VALUE_DRIFT: '預收價值差異', IDENTITY_CONFLICT: '身分對應衝突', UNALLOCATED_BANK: '未歸屬入帳退款',
  ADMIN: '管理員', TEACHER: '老師', STUDENT: '學生', REVERSAL: '沖正', ADJUSTMENT: '人工調整',
  EXPIRY_HOLD: '逾期待處理', AVAILABLE: '可用', RESERVED: '待核銷', OPENING: '期初轉入',
  ROLLED_OVER: '已結轉', ROLLOVER_OUT: '結轉轉出', ROLLOVER_IN: '結轉轉入',
  TRANSFER_OUT: '轉讓轉出', TRANSFER_IN: '轉讓轉入', ROLLOVER: '續購結轉', TRANSFER: '學員轉讓',
  PAST_SESSION: '已過期', TIME_OFF: '老師請假', UNAVAILABLE: '非可排時段',
  TEACHER_CONFLICT: '老師撞課', ROOM_CONFLICT: '教室撞課',
  ASSET: '資產', LIABILITY: '負債', EQUITY: '權益', REVENUE: '收入', EXPENSE: '費用',
  DEBIT: '借方', CREDIT: '貸方',
  SALE: '售卡收款', BOOK: '預約扣點', EXPIRY: '課卡逾期', RESTORE: '展延復原',
  ADJUST: '點數調整', ADJUST_REVERSAL: '調整沖正', IMPORT: '期初匯入',
  IMPORT_RESERVED: '期初保留匯入', ROLLBACK: '匯入回滾', SALARY: '薪資核定',
  SALARY_PAID: '薪資發放', MIGRATION: '系統轉移',
  ALL: '全員', STUDENTS: '學生', TEACHERS: '老師',
  INFO: '一般公告', WARNING: '重要提醒', PROMO: '優惠活動',
  SENT: '已送出', SKIPPED_UNLINKED: '未綁定略過', FAILED: '發送失敗',
  BOOKING_CONFIRMED: '預約成立', BOOKING_CANCELLED: '取消預約',
  WAITLIST_PROMOTED: '候補遞補', SESSION_CANCELLED: '場次停課',
  SESSION_AUTO_CANCELLED: '人數不足停課', ORDER_FULFILLED: '訂單開卡',
  CLASS_REMINDER_24H: '課前 24 小時提醒', CLASS_REMINDER_2H: '課前 2 小時提醒',
  CARD_EXPIRING_7D: '課卡 7 天到期提醒', CARD_EXPIRING_3D: '課卡 3 天到期提醒',
  ANNOUNCEMENT: '教室公告',
  CLEAN: '零差異', DRIFT_DETECTED: '發現差異',
  MATCHED: '完全一致', POINT_DRIFT: '點數差異',
  ONLY_IN_LEGACY: '僅舊系統', ONLY_IN_NEW: '僅新系統',
  BASE_PLUS_POINT: '保底＋超額每點加給', POINT_TIER: '總點數階梯',
  IF_ATTENDED: '出席才保底', ALWAYS_IF_COMPLETED: '開課即保底',
  POINTS_ONLY: '僅扣點', CASH_ONLY: '僅直購', HYBRID: '點數或直購',
  COHORT: '期班', SPECIAL: '特別課',
  ENROLLED: '已報名', WITHDRAWN: '已退班',
  POINTS: '點數報名', DIRECT: '學費直購',
  SUSPENDED: '已停權',
  RECONCILIATION_MISSING: '尚未執行六大帳務健檢',
  RECONCILIATION_FAILED: '最新六大帳務健檢未通過',
  RECONCILIATION_STALE: '六大帳務健檢超過 24 小時未更新',
  NO_PARALLEL_CHECKS: '尚未執行任何雙系統並行對帳',
  LATEST_CHECK_HAS_DRIFT: '最新一次對帳仍有差異',
  PARALLEL_CHECK_STALE: '最新對帳非今日或昨日',
  CONSECUTIVE_CLEAN_DAYS_BELOW_3: '連續零差異天數尚未達 3 天',
  APPROVED: '待打款', REFUND_DEBIT: '退款扣點', REFUND_APPROVE: '核准退款',
  REFUND_PAID: '已打款退款', REFUND_PAYABLE: '應付退款', MANUAL_ADJUST: '人工調整',
  CASH: '現金', BANK: '銀行轉帳',
}
export const statusLabel = (value: string) => labels[value] ?? value

const saleLabels: Record<string, string> = { ON_SALE: '販售中', SCHEDULED: '預約上市中', ENDED: '已到期下架', SOLD_OUT: '已售完', INACTIVE: '已停用' }
export const saleStatusLabel = (value: string) => saleLabels[value] ?? statusLabel(value)
