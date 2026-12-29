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

export const money = (value: string | bigint) => 'NT$' + amount(value)
export const points = (value: string | bigint) => amount(value) + ' 點'
export const sum = <T>(items: T[], pick: (item: T) => string) =>
  items.reduce((total, item) => total + BigInt(pick(item)), 0n)

const taipei = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
export const dateTime = (value?: string | null) => value ? taipei.format(new Date(value)) : '—'
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date())
export function localInput(value: string) {
  const taipeiOffsetMs = 8 * 60 * 60 * 1000
  return new Date(Date.parse(value) + taipeiOffsetMs).toISOString().slice(0, -1)
}
export const taipeiISO = (value: string) => new Date(value + '+08:00').toISOString()
export const shortId = (value: string) => value.slice(0, 8)

export const labels: Record<string, string> = {
  ACTIVE: '有效', INACTIVE: '停用', PENDING_CLAIM: '待認領', ARCHIVED: '已封存', EXPIRED: '已到期',
  UNACTIVATED: '待啟用', DEPLETED: '已用完', VOID: '作廢', VOIDED: '作廢', PENDING: '待處理',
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
  ADMIN: '管理員', TEACHER: '老師', STUDENT: '學生', REVERSAL: '沖正', ADJUSTMENT: '人工調整',
  EXPIRY_HOLD: '逾期待處理', AVAILABLE: '可用', RESERVED: '待核銷', OPENING: '期初轉入',
}
export const statusLabel = (value: string) => labels[value] ?? value
