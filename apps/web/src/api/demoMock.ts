import { allocate, calculateCouponDiscount, formatUnits, twqr, units, type OrderPreviewDTO, type Principal, type Role } from '@booking/shared'
import { validAvatarData } from '../lib/avatar.ts'
import { studioDefaults, validHex } from '../lib/branding.ts'
import Papa from 'papaparse'
import { canManage, managementRoles, roleCodes } from '../lib/permissions.ts'
import { needsReauth } from './financeRoutes.ts'
import { monday, slotAt, taipeiDay } from '../lib/calendar.ts'

type Data = Record<string, unknown>
// Tables mirror API rows and share one intentionally schema-flexible storage boundary.
type Row = { id: string } & Record<string, any>
type Tables = Record<string, Row[]>
type Handler = (ctx: Context) => unknown
interface Context { body: Data; actor?: Principal; args: string[]; method: string; path: string; query: URLSearchParams }
const password = 'Local-demo-2026!'
const rules = ['CARD_BALANCE', 'BOOKING', 'DEFERRED', 'ORDER_BANK', 'PAYROLL', 'HASH_CHAIN']
const DAY = 86400000
const clock = () => new Date().toISOString()
const offset = (days: number) => new Date(Date.now() + days * DAY).toISOString()
const day = (at = clock()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date(at))
const minor = (value: unknown) => typeof value === 'string' && /^-?\d+$/.test(value) ? BigInt(value) : invalid('金額或點數須使用整數字串。')
const uuid = () => crypto.randomUUID()
const text = (value: unknown) => String(value ?? '')
const date = (value: unknown) => Date.parse(text(value))
const decimal = (value: string) => units(value).toString()
const period = (at = clock()) => day(at).slice(0, 7)
function nextMonth(start: string) {
  const d = new Date(start + 'T00:00:00.000Z')
  d.setUTCMonth(d.getUTCMonth() + 1)
  return d.toISOString().slice(0, 10)
}

class DemoError extends Error {
  constructor(readonly status: number, readonly code: string, message = '') { super(message) }
}
const invalid = (message: string): never => { throw new DemoError(400, 'INVALID', message) }
const conflict = (message: string): never => { throw new DemoError(409, 'CONFLICT', message) }
const forbidden = (): never => { throw new DemoError(403, 'FORBIDDEN') }
const missing = (): never => { throw new DemoError(404, 'NOT_FOUND') }
function assert(condition: unknown, message: string): asserts condition { if (!condition) invalid(message) }
const table = (entity: string) => tables[entity] ??= []
const row = (entity: string, id: unknown) => table(entity).find(item => item.id === id) ?? missing()
function insert(entity: string, data: Data): Row {
  if (entity === 'orders' && ['PENDING_PAYMENT','PENDING_REVIEW'].includes(text(data.status))) {
    if (data.cohort_id || data.special_session_id) data.hold_expires_at ??= offset(1)
    else data.payment_due_at ??= offset(1)
  }
  const value = { id: uuid(), created_at: clock(), ...data }
  table(entity).unshift(value)
  return value
}
function remove(entity: string, id: string) { tables[entity] = table(entity).filter(item => item.id !== id) }
const demoPicture = import.meta.env.BASE_URL + 'icon-192.png'
function identity(account: Row) {
  const line = table('line-identities').find(item => item.user_id === account.id)
  const real_name = account.real_name || text(account.email).split('@')[0]
  const nickname = account.nickname ?? ''
  const avatar_mode = account.avatar_mode ?? 'DEFAULT'
  const avatar_url = avatar_mode === 'CUSTOM' ? account.avatar_data_url : avatar_mode === 'LINE' ? line?.picture_url : null
  return { real_name, nickname, avatar_mode, avatar_url: avatar_url ?? null,
    line_linked: Boolean(line), line_picture_url: line?.picture_url ?? null }
}
function rosterIdentity(person: Row) {
  const { real_name, nickname, avatar_url } = identity(row('accounts', person.user_id))
  return { real_name, nickname, avatar_url }
}
function setNames(account: Row, name: unknown, nickname: unknown) {
  if (name !== undefined) {
    assert(typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 120, '本名須為 1 到 120 字。')
    account.real_name = name.trim()
    if (account.student_id) row('students', account.student_id).name = account.real_name
    if (account.teacher_id) row('teachers', account.teacher_id).name = account.real_name
  }
  if (nickname !== undefined) {
    assert(typeof nickname === 'string' && nickname.trim().length <= 60, '暱稱最多 60 字。')
    account.nickname = nickname.trim()
  }
}
const principal = (account: Row) => ({
  ...identity(account), display_name: account.nickname || account.real_name || text(account.email).split('@')[0],
  id: account.id, email: account.email, roles: account.roles,
  student_id: account.student_id ?? null, teacher_id: account.teacher_id ?? null,
})
const student = (ctx: Context) => ctx.actor?.student_id ?? forbidden()
const teacher = (ctx: Context) => ctx.actor?.teacher_id ?? forbidden()
let tables: Tables
let loginId: string | undefined
let csrf: string | undefined
let kiosk = false
let replay: Map<string, { request: string; response: unknown }>
let signingSequence: number

function person(entity: 'students' | 'teachers', name: string, email: string, active: boolean, phone?: string) {
  if (table('accounts').some(item => item.email === email)) conflict('電子郵件已存在。')
  const account = insert('accounts', { email, real_name: name, roles: [entity === 'students' ? 'STUDENT' : 'TEACHER'], status: active ? 'ACTIVE' : 'PENDING_CLAIM', password: active ? password : null })
  const profile = insert(entity, { user_id: account.id, name, email, phone: phone ?? null, status: account.status })
  account[entity === 'students' ? 'student_id' : 'teacher_id'] = profile.id
  return profile
}

export function resetDemo() {
  kiosk = false
  tables = {}
  insert('studio-settings', { ...studioDefaults, id:1, studio_subtitle:'瑜珈、肌力與日常練習', contact_phone:'02-5550-0199', contact_address:'台北市中山區示範路 88 號', business_hours:'週二至週日 09:00–21:00', announcement_banner:'歡迎探索本週課程與一對一時段。', updated_at:clock() })
  loginId = undefined
  csrf = undefined
  replay = new Map()
  signingSequence = 0
  const adminAcc = insert('accounts', { email: 'admin@demo.test', real_name: '張雅雯', nickname: '小雅', roles: ['ADMIN'], password, status: 'ACTIVE' })
  for (const [email, role, real_name, nickname] of [['ops@demo.test', 'OPS_ADMIN','黃俐文','小文'], ['finance@demo.test', 'FINANCE_ADMIN','吳靜怡','靜靜'], ['system@demo.test', 'SYSTEM_ADMIN','蔡志遠','阿遠']]) {
    insert('accounts', { email, real_name, nickname, roles: [role], password, status: 'ACTIVE' })
  }
  const t = person('teachers', '陳怡安', 'teacher@demo.test', true)
  const t2 = person('teachers', '李家榮', 'teacher2@demo.test', true)
  const t3 = person('teachers', '周雨柔', 'teacher3@demo.test', true)
  const s = person('students', '林小明', 'student@demo.test', true)
  const s2 = person('students', '王小華', 'student2@demo.test', true)
  insert('waiver-templates', { version: 1, title: '教室安全與健康切結書', content: '請於上課前告知授課老師既有傷病與身體不適，並遵循老師的安全指引。\n\n課程中如感到不適，請立即停止並告知老師。請遵守個別課程公告的預約、取消與報到規範。\n\n預覽模式僅供試用，請勿輸入真實健康資訊。', active: true })
  Object.assign(t, { specialties: '基礎瑜珈、呼吸與動作調整', active: true })
  Object.assign(t2, { specialties: '核心肌力與平衡', active: true })
  Object.assign(t3, { specialties: '一對一動作訓練', active: true })
  Object.assign(s, { member_no: 'M001', phone: '0912-345-678', health_note: '左膝舊傷，避免深蹲及跳躍。', emergency_contact_name: '林家人', emergency_contact_phone: '0912-111-222', tags: ['定期學員'] })
  Object.assign(s2, { member_no: 'M002' })
  insert('dependents', { student_id: s.id, name: '林家人', relationship: '兄姊', notes: '可代收課程通知。' })
  insert('availability', { teacher_id: t.id, weekday: 2, start_minute: 540, end_minute: 1260, active: true })
  insert('time-offs', { teacher_id: t.id, starts_at: offset(10), ends_at: offset(11), reason: '私人行程', active: true })
  const legacy = person('students', '準備認領的舊學員', 'legacy@demo.test', false)
  insert('claims', { user_id: legacy.user_id, email: legacy.email })
  const room = insert('rooms', { name: '大教室 A', capacity: 12, active: true })
  const smallRoom = insert('rooms', { name: '小教室 B', capacity: 8, active: true })
  const privateRoom = insert('rooms', { name: '一對一私教房', capacity: 1, active: true })
  const plan = insert('card-plans', { name: '通用 20 點', price_minor: decimal('8000'), grant_points: decimal('20'), plan_kind: 'GENERAL', activation_mode: 'ON_PURCHASE', valid_days: 180, active: true })
  const starterPlan = insert('card-plans', { name: '首堂啟用 10 點', price_minor: decimal('3600'), grant_points: decimal('10'), plan_kind: 'GENERAL', activation_mode: 'ON_FIRST_SESSION', valid_months: 3, activation_days: 30, active: true })
  insert('card-plans', { name: '新客私教體驗 3 點', price_minor: '80000', grant_points: '300', plan_kind: 'GENERAL', activation_mode: 'ON_PURCHASE', valid_days: 30, active: true, first_time_only: true })
  insert('card-plans', { name: '季節限時 10 點卡', price_minor: '420000', grant_points: '1000', plan_kind: 'GENERAL', activation_mode: 'ON_PURCHASE', valid_days: 90, active: true, sale_ends_at: offset(14) })
  insert('card-plans', { name: '春季早鳥 20 點卡', price_minor: '720000', grant_points: '2000', plan_kind: 'GENERAL', activation_mode: 'ON_PURCHASE', valid_days: 180, active: true, sale_starts_at: offset(7) })
  insert('card-plans', { name:'限量週年慶 15 點卡', price_minor:'560000', grant_points:'1500', plan_kind:'GENERAL', activation_mode:'ON_PURCHASE', valid_days:120, active:true, max_sales:5, per_student_max_sales:1 })
  const old = newCard(s.id, { ...plan, name: '即將到期課卡', grant_points: '300', price_minor: '100001' })
  old.expires_at = offset(6)
  ledger(old, 'ADJUSTMENT', -200n, 0n, -allocate(100001n, 200n, 300n), 0n, '示範舊卡已使用點數')
  const fresh = newCard(s.id, { ...plan, name: '日常練習課卡', grant_points: '1250', price_minor: '460003' })
  const createSession = (name: string, type: string, cost: string, start: string, capacity: number,
    place: Row | null, assigned = t.id, actual = assigned, duration = 60) => {
    const course = insert('courses', { name, type, category: type === 'ONE_ON_ONE' ? '私人' : '團體', duration_minutes: duration, capacity, points_cost: cost, active: true })
    return insert('sessions', { course_id: course.id, scheduled_teacher_id: assigned, actual_teacher_id: actual, room_id: place?.id ?? null,
      starts_at: start, ends_at: new Date(date(start) + duration * 60_000).toISOString(), capacity, cancel_hours: 12, status: 'PUBLISHED' })
  }
  const today = taipeiDay()
  const startAt = (day: number, hour: number) => slotAt(day, hour * 60).startsAt
  const parallelDay = date(startAt(today, 19)) > Date.now() + 30 * 60_000 ? today : today + 1
  const parallel = startAt(parallelDay, 19)
  const nextWeek = monday(today) + 7
  const upcoming = createSession('週末伸展練習', 'GROUP', '150', startAt(parallelDay + 2, 10), 9, room)
  Object.assign(upcoming, { min_attendees: 3, auto_cancel_mode: 'HOURS_BEFORE', auto_cancel_hours: 6 })
  const lockedClass = createSession('週年慶熱門伸展課', 'GROUP', '150', startAt(parallelDay + 3, 16), 8, smallRoom, t2.id)
  Object.assign(lockedClass, { booking_open_mode:'DAYS_BEFORE', booking_open_days_before:1, booking_open_minute:540, booking_close_minutes_before:60 })
  const past = createSession('肩頸放鬆與呼吸', 'GROUP', '100', startAt(today - 1, 10), 8, smallRoom)
  for (const item of [upcoming, past]) confirmBooking(s.id, item, [fresh], false)
  Object.assign(createSession('基礎團課・跨卡預覽', 'GROUP', '250', parallel, 10, room), {
    min_attendees: 2, auto_cancel_mode: 'FIXED_TIME', auto_cancel_days_before: 1, auto_cancel_minute: 1260,
  })
  createSession('進階核心與平衡', 'GROUP', '200', parallel, 8, smallRoom, t.id, t2.id, 75)
  const full = createSession('一對一動作指導', 'ONE_ON_ONE', '300', parallel, 1, privateRoom, t3.id)
  full.demo_occupied = 1
  full.cancel_hours = 0
  insert('teacher-courses', { teacher_id: t3.id, course_id: full.course_id })
  for (let weekday = 0; weekday < 7; weekday++) insert('availability', { teacher_id: t3.id, weekday, start_minute: 540, end_minute: 1200, active: true })
  const forCheckin = createSession('現場報到示範課', 'GROUP', '100', new Date(Date.now() + (day(offset(5 / 1440)) === day() ? 5 : -1) * 60000).toISOString(), 8, room, t.id)
  confirmBooking(s.id, forCheckin, [fresh], false).demo_checkin = true
  const dormant = newCard(s2.id, { ...plan, name: '凍結展延示範課卡', grant_points: '600', price_minor: '240000' })
  freezeDemoCard(dormant, 14, '示範休課期間', adminAcc.id)
  journal('OPENING', dormant.id, 'OPENING', 'AVAILABLE', minor(dormant.available_value_minor))
  const samplePayment = insert('payments', { student_id: s2.id, amount_minor: '90000', reference: 'demo-converted-payment' })
  const converted = newCard(s2.id, { ...plan, name: '專屬卡轉通用 · 可退款', grant_points: '200', price_minor: '90000' })
  converted.root_payment_id = samplePayment.id
  journal('OPENING', converted.id, 'OPENING', 'AVAILABLE', minor(converted.available_value_minor))
  createSession('晨間肌力', 'GROUP', '175', startAt(parallelDay + 1, 8), 8, smallRoom, t2.id)
  createSession('呼吸與動作工作坊', 'WORKSHOP', '250', startAt(Math.max(nextWeek, parallelDay + 2), 14), 12, room, t.id, t.id, 90)
  createSession('戶外身體探索', 'WORKSHOP', '200', startAt(nextWeek + 3, 17), 8, null)
  const completed = createSession('動作基礎複習', 'GROUP', '150', startAt(today - 1, 15), 8, smallRoom, t2.id)
  completed.status = 'COMPLETED'
  insert('time-offs', { teacher_id: t3.id, starts_at: startAt(parallelDay + 1, 13), ends_at: startAt(parallelDay + 1, 15), reason: '示範請假', active: true })
  for (let weekday = 0; weekday < 7; weekday++) if (weekday !== 2) insert('availability', { teacher_id: t.id, weekday, start_minute: 540, end_minute: 1200, active: true })
  insert('teacher-courses',{ teacher_id:t.id,course_id:full.course_id })
  const quietStudent = person('students','許安靜','quiet@demo.test',true,'0912-555-670')
  Object.assign(quietStudent,{member_no:'M009',tags:['關懷','初學']})
  const quietCard = newCard(quietStudent.id,{...plan,name:'關懷學員課卡',grant_points:'650',price_minor:'260000'})
  quietCard.purchased_at = offset(-60)
  quietCard.valid_from = offset(-60)
  journal('OPENING',quietCard.id,'OPENING','AVAILABLE',minor(quietCard.available_value_minor))
  const practice = newCard(s.id,{...plan,name:'練習紀錄課卡',grant_points:'600',price_minor:'240000'})
  practice.valid_from=offset(-80)
  journal('OPENING',practice.id,'OPENING','AVAILABLE',minor(practice.available_value_minor))
  for (const [ago,pupil,card] of [[2,s,practice],[9,s,practice],[22,s,practice],[46,quietStudent,quietCard]] as const) {
    const session=insert('sessions',{course_id:past.course_id,scheduled_teacher_id:t.id,actual_teacher_id:t.id,room_id:smallRoom.id,starts_at:startAt(today-ago,11),ends_at:startAt(today-ago,12),capacity:8,cancel_hours:12,status:'COMPLETED'})
    const booking=confirmBooking(pupil.id,session,[card],false)
    journal('BOOK',booking.id,'AVAILABLE','RESERVED',minor(booking.value_charged_minor))
    booking.status='ATTENDED'
    settleBooking(booking,false)
  }
  insert('pay-rules', { teacher_id: t.id, course_id: null, rule_type: 'PER_SESSION', rate_minor: '80000', min_guarantee_minor: '80000', guarantee_mode: 'ALWAYS_IF_COMPLETED', active: true, tiers: [] })
  insert('pay-rules', { teacher_id: t2.id, course_id: null, rule_type: 'ATTENDANCE_TIER', min_guarantee_minor: '50000', guarantee_mode: 'IF_ATTENDED', active: true, tiers: [{ min_people: 1, min_points: '0', amount_minor: '50000' }, { min_people: 4, min_points: '0', amount_minor: '80000' }] })
  const start = new Date(period() + '-01T00:00:00Z')
  start.setUTCMonth(start.getUTCMonth() - 1)
  const last = start.toISOString().slice(0, 7) + '-01'
  const run = insert('payroll-runs', { period_start: last, period_end: nextMonth(last), status: 'PAID', revision: 1 })
  insert('payroll-statements', { run_id: run.id, teacher_id: t.id, revision: 1, net_minor: '240000', status: 'PAID', period_start: last, period_end: run.period_end,
    items: [{ item_type: 'SESSION', source_id: null, amount_minor: '240000' }] })
  insert('payroll-statements', { run_id: run.id, teacher_id: t2.id, revision: 1, net_minor: '80000', status: 'PAID', period_start: last, period_end: run.period_end,
    items: [{ item_type: 'SESSION', source_id: null, amount_minor: '80000' }] })
  start.setUTCMonth(start.getUTCMonth() - 1)
  const draftMonth = start.toISOString().slice(0, 7) + '-01'
  insert('pay-rules', { teacher_id: t2.id, rule_type: 'BASE_SALARY', rate_minor: '120000', active: true, tiers: [] })
  insert('payroll-runs', { period_start: draftMonth, period_end: last, status: 'DRAFT', revision: 0 })
  insert('accounting-periods', { period_start: last, period_end: nextMonth(last), status: 'OPEN' })
  insert('accounting-periods', { period_start: nextMonth(last), period_end: nextMonth(nextMonth(last)), status: 'OPEN' })
  for (const card of [old, fresh]) {
    journal('OPENING', card.id, 'OPENING', 'AVAILABLE', minor(card.available_value_minor))
    if (minor(card.reserved_value_minor) > 0n) journal('OPENING', card.id, 'OPENING', 'RESERVED', minor(card.reserved_value_minor))
  }
  for (const [amount, last5] of [['800000', '00420'], ['360000', '01420'], ['360000', '01421']]) {
    const purchased = amount === '800000' ? plan : starterPlan
    insert('orders', { student_id: s.id, plan_id: purchased.id, plan_snapshot: structuredClone(purchased),
      ...orderAmounts(purchased, null), status: 'PENDING_REVIEW', bank_account_id: 'demo-012', last5, transfer_at: clock() })
  }
  insert('orders', { student_id: s.id, plan_id: plan.id, plan_snapshot: structuredClone(plan), ...orderAmounts(plan, null), status: 'PENDING_PAYMENT', bank_account_id: null })
  insert('orders', { student_id:s.id, plan_id:plan.id, plan_snapshot:structuredClone(plan), ...orderAmounts(plan,null), status:'PENDING_PAYMENT', bank_account_id:'demo-012' })
  const paidExample = insert('orders', { student_id:s.id, plan_id:plan.id, plan_snapshot:structuredClone(plan), ...orderAmounts(plan,null), status:'PENDING_PAYMENT', bank_account_id:null })
  fulfill(paidExample,'cash:DEMO-RCP-018')
  signDemoWaiver(s.id,1)
  createCoupon({ code: 'WELCOME15', name: '首次購卡 85 折', discount_type: 'PERCENT_OFF', discount_bps: 1500, max_discount_minor: '100000' })
  const reviewCoupon = createCoupon({ code: 'SAVE500', name: '限量折抵 NT$500', discount_type: 'FIXED_AMOUNT', discount_minor: '50000', max_redemptions: 10 })
  const reviewPlan = starterPlan
  const reviewSnapshot: OrderPreviewDTO['coupon'] = { id: reviewCoupon.id, code: reviewCoupon.code, name: reviewCoupon.name, discount_type: reviewCoupon.discount_type, discount_minor: reviewCoupon.discount_minor, discount_bps: reviewCoupon.discount_bps, max_discount_minor: reviewCoupon.max_discount_minor }
  reviewCoupon.redeemed_count++
  insert('orders', { student_id: s2.id, plan_id: reviewPlan.id, plan_snapshot: structuredClone(reviewPlan), ...orderAmounts(reviewPlan, reviewSnapshot),
    status: 'PENDING_REVIEW', bank_account_id: 'demo-012', needs_refund_review: true, last5: '03190', transfer_at: clock() })
  insert('bank', { tx_date: day(), amount_minor: '179900', last5: '09500', reference: 'DEMO-UNALLOCATED-01', matched_order_id: null })
  insert('notifications', { user_id: s.user_id, event_type: 'CLASS_REMINDER_24H', status: 'FAILED', title: '課前通知重送示範', body: '示範待重送的課程提醒。', attempts: 1, dedupe_key: 'demo-wave6-retry' })
  for (const [profile, nickname] of [[t, '安安老師'], [t2, '阿榮老師'], [t3, '柔柔老師'], [s, '小明同學'], [s2, '小華']] as const) {
    row('accounts', profile.user_id).nickname = nickname
  }
  for (const account of table('accounts').filter(value => value.nickname)) {
    insert('line-identities', {
      user_id: account.id, provider: 'LINE', provider_subject: 'U-demo-' + account.id,
      display_name: account.nickname + ' (LINE)', picture_url: demoPicture, linked_at: clock(),
    })
  }
  insert('announcements', {
    title: '本月師資薪資核對與代課登錄提醒',
    body: '請各位老師於每月最後一個工作日前確認完課點名與代課異動，以利帳務團隊準時試算與核定薪資單。',
    audience: 'TEACHERS', level: 'INFO', pinned: false,
    starts_at: offset(-2), ends_at: null, active: true, created_by: adminAcc.id, updated_at: clock(),
  })
  insert('announcements', {
    title: '新學員專屬折價券 WELCOME200 限時領取',
    body: '即日起至本月底，於「我的課卡」購買任一方案皆可搭配優惠碼享折抵，歡迎把握機會預約體驗課程！',
    audience: 'STUDENTS', level: 'PROMO', pinned: false,
    starts_at: offset(-1), ends_at: offset(30), active: true, created_by: adminAcc.id, updated_at: clock(),
  })
  insert('announcements', {
    title: '教室假期與預約異動通知',
    body: '本週日館內進行空調保養，下午 14:00 後場次暫停開放。已預約學員若需調整請於免費取消期限前操作，點數將原路退回。',
    audience: 'ALL', level: 'WARNING', pinned: true,
    starts_at: offset(-3), ends_at: offset(14), active: true, created_by: adminAcc.id, updated_at: clock(),
  })
  enqueueDemoNotification(s.user_id, 'BOOKING_CONFIRMED', 'demo-init-s1', '預約成立通知', '您已成功預約「週末伸展練習」，請準時到課。')
  enqueueDemoNotification(s2.user_id, 'ANNOUNCEMENT', 'demo-init-s2', '教室假期與預約異動通知', '本週日館內進行空調保養，下午 14:00 後場次暫停開放。')
  const coreCourse = row('courses', upcoming.course_id)
  const cohortStart = day(offset(3))
  const cohortEnd = day(offset(28))
  const demoCohort = insert('cohorts', {
    name: '春季核心皮拉提斯 4 週期班', max_leave_count:2, makeup_valid_days:30, makeup_category:null,
    description: '連續四週系統性核心訓練，適合想穩定建立肌力基礎的學員。',
    course_id: coreCourse.id, scheduled_teacher_id: t.id, room_id: room.id,
    capacity: 10, min_students: 2, pricing_mode: 'HYBRID',
    total_points: '600', direct_price_minor: '280000', early_bird_price_minor: '240000', early_bird_until: offset(10),
    weekdays: [new Date(cohortStart + 'T00:00:00Z').getUTCDay()], start_minute: 1170, duration_minutes: 60,
    start_date: cohortStart, end_date: cohortEnd, enrollment_deadline: offset(2), allow_drop_in: false, cancel_hours: 24, status: 'OPEN',
  })
  const cohortDirectPlan = insert('card-plans', {
    name: '[期班] ' + demoCohort.name, price_minor: '280000', grant_points: '600', category: '__COHORT__:' + demoCohort.id,
    plan_kind: 'COHORT', activation_mode: 'FIXED_PERIOD', fixed_from: offset(-1), fixed_until: offset(56), active: true,
  })
  const cohortEbPlan = insert('card-plans', {
    name: '[期班早鳥] ' + demoCohort.name, price_minor: '240000', grant_points: '600', category: '__COHORT__:' + demoCohort.id,
    plan_kind: 'COHORT', activation_mode: 'FIXED_PERIOD', fixed_from: offset(-1), fixed_until: offset(56), active: true,
  })
  demoCohort.direct_plan_id = cohortDirectPlan.id
  demoCohort.early_bird_plan_id = cohortEbPlan.id
  for (let w = 0; w < 4; w++) {
    const startIso = slotAt(today + 3 + w * 7, 1170).startsAt
    insert('sessions', {
      course_id: coreCourse.id, scheduled_teacher_id: t.id, actual_teacher_id: t.id, room_id: room.id,
      starts_at: startIso, ends_at: new Date(date(startIso) + 60 * 60000).toISOString(),
      capacity: 10, points_cost_override: '150', cancel_hours: 24, status: 'PUBLISHED',
      session_kind: 'COHORT', cohort_id: demoCohort.id, pricing_mode: 'HYBRID', allow_drop_in: false,
      direct_price_minor: '280000', early_bird_price_minor: '240000', early_bird_until: demoCohort.early_bird_until,
      direct_plan_id: cohortDirectPlan.id, early_bird_plan_id: cohortEbPlan.id,
    })
  }
  // Keep the open cohort available for trying out new enrollments.
  const leaveCohort = insert('cohorts', {
    ...demoCohort, id:uuid(), name:'核心基礎班・請假補課示範', min_students:1, max_leave_count:1,
    pricing_mode:'POINTS_ONLY', direct_plan_id:null, early_bird_plan_id:null, total_points:'300',
    direct_price_minor:null, early_bird_price_minor:null, early_bird_until:null,
    start_date:day(offset(4)), end_date:day(offset(11)), start_minute:840,
    weekdays:[new Date(day(offset(4)) + 'T00:00:00Z').getUTCDay()],
  })
  for (const days of [4,11]) {
    const starts_at = startAt(today + days,14)
    insert('sessions', { course_id:coreCourse.id, scheduled_teacher_id:t.id, actual_teacher_id:t.id, room_id:room.id,
      starts_at, ends_at:new Date(date(starts_at) + 3600000).toISOString(), capacity:10, points_cost_override:'150',
      cancel_hours:24, status:'PUBLISHED', session_kind:'COHORT', cohort_id:leaveCohort.id, pricing_mode:'POINTS_ONLY', allow_drop_in:false })
  }
  const practiceCard = newCard(s.id,{ ...cohortDirectPlan, id:uuid(), name:leaveCohort.name,
    category:'__COHORT__:' + leaveCohort.id, grant_points:'300', price_minor:'140000' })
  demoEnrollCohort(leaveCohort.id, s.id, false, practiceCard.id)
  createSession('核心肌力補課練習', 'GROUP', '150', startAt(today + 12, 14), 8, smallRoom, t2.id)
  const warning = insert('cohorts', { ...demoCohort, id: uuid(), name: '候補開班示範期班', enrollment_deadline: offset(-1), pricing_mode: 'POINTS_ONLY', direct_plan_id: null, early_bird_plan_id: null })
  const warningSlot = slotAt(today + 4, 11 * 60)
  insert('sessions', { course_id: coreCourse.id, scheduled_teacher_id: t.id, actual_teacher_id: t.id, room_id: room.id,
    cohort_id: warning.id, starts_at: warningSlot.startsAt, ends_at: warningSlot.endsAt, capacity: warning.capacity,
    cancel_hours: 24, status: 'PUBLISHED', session_kind: 'COHORT', pricing_mode: 'POINTS_ONLY', allow_drop_in: false })
  const sp1Start = slotAt(today + 5, 14 * 60).startsAt
  const sp1 = insert('sessions', {
    course_id: coreCourse.id, scheduled_teacher_id: t.id, actual_teacher_id: t.id, room_id: room.id,
    starts_at: sp1Start, ends_at: new Date(date(sp1Start) + 90 * 60000).toISOString(),
    capacity: 12, points_cost_override: '300', cancel_hours: 24, status: 'PUBLISHED',
    session_kind: 'SPECIAL', pricing_mode: 'CASH_ONLY', allow_drop_in: true,
    special_title: '客座大師肌筋膜放鬆工作坊', special_description: '特邀客座物理治療師帶領深度筋膜釋放與呼吸整合，專屬直購場次。',
    guest_teacher_name: '林大師', direct_price_minor: '180000', early_bird_price_minor: '150000', early_bird_until: offset(4),
  })
  sp1.direct_plan_id = insert('card-plans', { name: '[特別課] ' + sp1.special_title, price_minor: '180000', grant_points: '300', category: '__SPECIAL__:' + sp1.id, plan_kind: 'SPECIAL', activation_mode: 'FIXED_PERIOD', fixed_from: offset(-1), fixed_until: offset(15), active: true }).id
  sp1.early_bird_plan_id = insert('card-plans', { name: '[特別課早鳥] ' + sp1.special_title, price_minor: '150000', grant_points: '300', category: '__SPECIAL__:' + sp1.id, plan_kind: 'SPECIAL', activation_mode: 'FIXED_PERIOD', fixed_from: offset(-1), fixed_until: offset(15), active: true }).id
  const sp2Start = slotAt(today + 6, 15 * 60).startsAt
  const sp2 = insert('sessions', {
    course_id: coreCourse.id, scheduled_teacher_id: t2.id, actual_teacher_id: t2.id, room_id: smallRoom.id,
    starts_at: sp2Start, ends_at: new Date(date(sp2Start) + 90 * 60000).toISOString(),
    capacity: 8, points_cost_override: '250', cancel_hours: 24, status: 'PUBLISHED',
    session_kind: 'SPECIAL', pricing_mode: 'HYBRID', allow_drop_in: true,
    special_title: '假日核心進階特訓專場', special_description: '90 分鐘高強度核心與平衡挑戰，可使用點數預約或直接購票。',
    guest_teacher_name: null, direct_price_minor: '120000', early_bird_price_minor: null, early_bird_until: null,
  })
  sp2.direct_plan_id = insert('card-plans', { name: '[特別課] ' + sp2.special_title, price_minor: '120000', grant_points: '250', category: '__SPECIAL__:' + sp2.id, plan_kind: 'SPECIAL', activation_mode: 'FIXED_PERIOD', fixed_from: offset(-1), fixed_until: offset(15), active: true }).id
  const initSummary = parallelLiveSummary()
  for (const offsetDays of [-2, -1]) {
    const chkDate = day(offset(offsetDays))
    insert('parallel-checks', {
      created_at: offset(offsetDays),
      check_date: chkDate,
      source: 'OMCEAN',
      actor_id: adminAcc.id,
      total_legacy_students: initSummary.active_students_count,
      total_new_students: initSummary.active_students_count,
      matched_count: initSummary.active_students_count,
      drift_count: 0,
      only_legacy_count: 0,
      only_new_count: 0,
      legacy_total_points: initSummary.total_available_points,
      new_total_points: initSummary.total_available_points,
      points_diff: '0',
      status: 'CLEAN',
      note: '前日例行並行對帳（零差異）',
      report: {
        options: { points_scale: 'DECIMAL', include_reserved: false, source: 'OMCEAN', csv_row_count: 1 },
        items: [{
          classification: 'MATCHED', student_id: s.id, legacy_id: 'OMC-001', email: s.email, name: s.name,
          legacy_points: initSummary.total_available_points, new_points: initSummary.total_available_points,
          new_available_points: initSummary.total_available_points, new_reserved_points: initSummary.total_reserved_points,
          diff_points: '0', legacy_rows_merged: 1,
        }],
      },
    })
  }
  healthRun()
}

function enqueueDemoNotification(userId: string, eventType: string, dedupeKey: string, title: string, body: string, meta?: Record<string, unknown>) {
  if (table('notifications').some(item => item.dedupe_key === dedupeKey)) return false
  insert('notifications', {
    user_id: userId, channel: 'LINE', event_type: eventType, dedupe_key: dedupeKey,
    payload: meta ? { title, body, meta } : { title, body },
    status: 'PENDING', attempts: 0, sent_at: null, last_error: null,
  })
  return true
}

function healthRun() {
  return insert('reconciliation-runs', { result: 'PASS', summary: Object.fromEntries(rules.map(rule => [rule, 0])), issues: [] })
}
function ledger(card: Row, kind: string, ap: bigint, rp: bigint, av: bigint, rv: bigint, reason?: unknown, allocationId?: string, transferGroupId?: string) {
  const prior = table('ledger').find(item => item.card_id === card.id)
  card.balance_points = (minor(card.balance_points) + ap).toString()
  card.reserved_points = (minor(card.reserved_points) + rp).toString()
  card.available_value_minor = (minor(card.available_value_minor) + av).toString()
  card.reserved_value_minor = (minor(card.reserved_value_minor) + rv).toString()
  return insert('ledger', { card_id: card.id, sequence_no: (prior?.sequence_no ?? 0) + 1, event_type: kind,
    available_points_delta: ap.toString(), reserved_points_delta: rp.toString(), available_value_delta_minor: av.toString(), reserved_value_delta_minor: rv.toString(),
    allocation_id: allocationId ?? null, transfer_group_id: transferGroupId ?? null, previous_hash: prior?.entry_hash ?? null, entry_hash: 'demo-ledger-' + ++signingSequence, reason })
}
function activation(plan: Row, start: string) {
  if (plan.activation_mode === 'FIXED_PERIOD') return plan.fixed_until
  const end = new Date(start)
  if (plan.valid_months) {
    const d = end.getUTCDate()
    end.setUTCDate(1)
    end.setUTCMonth(end.getUTCMonth() + Number(plan.valid_months))
    const last = new Date(end)
    last.setUTCMonth(last.getUTCMonth() + 1, 0)
    end.setUTCDate(Math.min(d, last.getUTCDate()))
  } else end.setUTCDate(end.getUTCDate() + Number(plan.valid_days ?? 180))
  return end.toISOString()
}
function newCard(studentId: string, plan: Row, paidMinor: string = plan.price_minor) {
  const delayed = plan.activation_mode === 'ON_FIRST_SESSION'
  const card = insert('cards', {
    student_id: studentId, plan_snapshot: structuredClone(plan), status: delayed ? 'UNACTIVATED' : 'ACTIVE',
    balance_points: '0', reserved_points: '0', available_value_minor: '0', reserved_value_minor: '0',
    original_points: plan.grant_points, paid_amount_minor: paidMinor,
    valid_from: delayed ? null : plan.fixed_from ?? clock(), activate_by: delayed ? offset(Number(plan.activation_days ?? 30)) : null,
    expires_at: delayed ? null : activation(plan, plan.fixed_from ?? clock()),
  })
  ledger(card, 'OPENING', minor(plan.grant_points), 0n, minor(paidMinor), 0n)
  return card
}
const consuming = ['CONFIRMED', 'ATTENDED', 'NO_SHOW', 'COMPLETED', 'LATE_CANCEL']
function autoCancelAt(session: Data): string | null {
  const start = date(session.starts_at)
  if (!session.min_attendees) return null
  if (session.auto_cancel_mode === 'HOURS_BEFORE') {
    return new Date(start - Number(session.auto_cancel_hours) * 3_600_000).toISOString()
  }
  if (session.auto_cancel_mode === 'FIXED_TIME') {
    return slotAt(taipeiDay(start) - Number(session.auto_cancel_days_before), Number(session.auto_cancel_minute)).startsAt
  }
  return null
}
function cancellationSettings(body: Data, defaults: Data = {}) {
  function getValue<T>(key: string, fallback: T): unknown {
    return Object.hasOwn(body, key) ? body[key] : defaults[key] ?? fallback
  }
  const minimum = getValue('min_attendees', 0)
  const mode = getValue('auto_cancel_mode', 'NONE')
  const hours = getValue('auto_cancel_hours', null)
  const daysBefore = getValue('auto_cancel_days_before', null)
  const minute = getValue('auto_cancel_minute', null)
  const inRange = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
  assert(inRange(minimum, 0, Number(body.capacity)) &&
    (mode === 'NONE' || mode === 'HOURS_BEFORE' || mode === 'FIXED_TIME'), '開班門檻不可超過場次或課程容量，請確認停課模式。')
  assert((hours === null ? mode !== 'HOURS_BEFORE' : inRange(hours, 1, 2147483647)) &&
    (daysBefore === null ? mode !== 'FIXED_TIME' : inRange(daysBefore, 0, 30)) &&
    (minute === null ? mode !== 'FIXED_TIME' : inRange(minute, 0, 1439)), '請填寫停課檢核的小時或固定時段。')
  return { min_attendees: minimum, auto_cancel_mode: mode, auto_cancel_hours: hours,
    auto_cancel_days_before: daysBefore, auto_cancel_minute: minute }
}
const bookingPolicyKeys = ['booking_open_mode','booking_open_days_before','booking_open_minute','booking_close_minutes_before'] as const
function demoWindowPolicy(body: Data, defaults: Data = {}, fixed = false) {
  const read = (key: typeof bookingPolicyKeys[number], fallback: unknown) => body[key] !== undefined ? body[key] : defaults[key] ?? fallback
  const mode = read('booking_open_mode','IMMEDIATE')
  const lead = read('booking_open_days_before',null), minute = read('booking_open_minute',null)
  const close = read('booking_close_minutes_before',0)
  const within = (value:unknown,min:number,max:number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
  assert(mode === 'IMMEDIATE' || mode === 'DAYS_BEFORE' || (fixed && mode === 'FIXED_TIME'), '預約開放模式無效。')
  assert(within(close,0,10080) && (lead === null || within(lead,1,365)) && (minute === null || within(minute,0,1439)), '預約時間窗超出範圍。')
  assert(mode !== 'DAYS_BEFORE' || within(lead,1,365), '請填寫開課前幾天開放。')
  return { booking_open_mode:mode, booking_open_days_before:mode === 'DAYS_BEFORE' ? lead : null,
    booking_open_minute:mode === 'DAYS_BEFORE' ? minute : null, booking_close_minutes_before:Number(close) }
}
function demoWindow(session: Data, validate = true) {
  const policy = demoWindowPolicy(session,{},true)
  const starts = date(session.starts_at)
  const closes = starts - policy.booking_close_minutes_before * 60000
  const open = policy.booking_open_mode === 'DAYS_BEFORE'
    ? date(day(text(session.starts_at))+'T00:00:00+08:00') - Number(policy.booking_open_days_before)*DAY + Number(policy.booking_open_minute ?? 0)*60000
    : policy.booking_open_mode === 'FIXED_TIME' ? date(session.booking_open_at) : null
  if (validate) assert(open === null || (Number.isFinite(open) && open < closes),'開放預約時間必須早於截止時間。')
  return { ...policy, booking_open_at: open === null ? null : new Date(open).toISOString(), booking_close_at: new Date(closes).toISOString() }
}
function demoBookingState(session: Data) {
  const window = demoWindow(session, false), now = Date.now()
  if (window.booking_open_at && date(window.booking_open_at) > now) return 'BOOKING_NOT_OPEN_YET'
  if (date(window.booking_close_at) <= now) return 'BOOKING_CLOSED'
}
function checkDemoBookingWindow(session: Data) {
  const code = demoBookingState(session)
  if (code) throw new DemoError(409,code)
}
function sessionInfo(session: Row) {
  const course = row('courses', session.course_id)
  const rule = table('price-rules').find(item => item.teacher_id === session.actual_teacher_id && item.course_id === course.id && item.active !== false)
  const booked_count = table('bookings').filter(item => item.session_id === session.id && consuming.includes(item.status)).length + Number(session.demo_occupied ?? 0)
  return { ...session, ...demoWindow(session), auto_cancel_at: autoCancelAt(session), name: text(course.name),
    course_category: text(course.category), teacher_name: session.guest_teacher_name || table('teachers').find(teacher => teacher.id === session.actual_teacher_id)?.name || null, active_holds: Number(session.active_holds ?? 0), room_name: table('rooms').find(room => room.id === session.room_id)?.name ?? null,
    points_cost: text(session.points_cost_override ?? rule?.points_cost ?? course.points_cost),
    booked_count, capacity: Number(session.capacity) }
}
const deadline = (session: Row) => new Date(date(session.starts_at) - (session.cancel_hours ?? 12) * 3600000).toISOString()
function planBooking(sid: string, session: Row, cards = table('cards'), verify = true, bypassWindow = false) {
  const info = sessionInfo(session)
  if (verify) {
    if (!isSessionOpen(session.status) || date(session.starts_at) <= Date.now()) missing()
    if (!bypassWindow) checkDemoBookingWindow(session)
    if (table('bookings').some(item => item.student_id === sid && item.session_id === session.id && consuming.includes(item.status))) conflict('已預約這堂課。')
    if (info.booked_count + info.active_holds >= info.capacity) throw new DemoError(409, 'FULL')
  }
  let remaining = minor(info.points_cost)
  let total = 0n
  const allocations = []
  const eligible = cards.flatMap(card => {
    if (card.student_id !== sid || minor(card.balance_points) <= 0n) return []
    const activate = card.status === 'UNACTIVATED'
    if (!activate && card.status !== 'ACTIVE') return []
    const plan = card.plan_snapshot
    const dedicated = session.cohort_id ? '__COHORT__:' + session.cohort_id : '__SPECIAL__:' + session.id
    if (plan.category && plan.category !== row('courses', session.course_id).category &&
        !(bypassWindow && cards.length === 1 && dedicated === plan.category)) return []
    if (activate && date(card.activate_by) < Date.now()) return []
    const start = activate ? new Date(day(session.starts_at) + 'T00:00:00+08:00').toISOString() : card.valid_from
    const end = activate ? activation(plan, start) : card.expires_at
    if (date(session.starts_at) > date(end) || (verify && date(session.starts_at) < date(start))) return []
    return [{ card, activate, start, end }]
  }).sort((a, b) => date(a.end) - date(b.end) || a.card.created_at.localeCompare(b.card.created_at))
  for (const { card, activate, start, end } of eligible) {
    if (remaining <= 0n) break
    const balance = minor(card.balance_points)
    const used = remaining < balance ? remaining : balance
    const value = allocate(minor(card.available_value_minor), used, balance)
    total += value
    remaining -= used
    allocations.push({ card_id: card.id, points: used.toString(), amount_minor: value.toString(), remaining_points: (balance - used).toString(), activate, valid_from: start, expires_at: end })
  }
  if (remaining > 0n) throw new DemoError(409, 'INSUFFICIENT_POINTS')
  return { student_id: sid, session_id: session.id, starts_at: session.starts_at, ends_at: session.ends_at,
    free_cancel_until: deadline(session), points_charged: info.points_cost, value_charged_minor: total.toString(), allocations }
}
function confirmBooking(sid: string, session: Row, cards?: Row[], verify = true, bypassWindow = false) {
  const preview = planBooking(sid, session, cards, verify, bypassWindow)
  const booking = insert('bookings', { ...preview, status: 'CONFIRMED' })
  for (const item of preview.allocations) {
    const card = row('cards', item.card_id)
    if (item.activate) Object.assign(card, { status: 'ACTIVE', valid_from: item.valid_from, expires_at: item.expires_at })
    ledger(card, 'BOOKING_RESERVE', -minor(item.points), minor(item.points), -minor(item.amount_minor), minor(item.amount_minor), undefined, booking.id)
    if (verify) journal('BOOK', booking.id, 'AVAILABLE', 'RESERVED', minor(item.amount_minor))
  }
  if (verify) {
    const stu = table('students').find(item => item.id === sid)
    if (stu) enqueueDemoNotification(stu.user_id, 'BOOKING_CONFIRMED', 'booking_confirmed:' + booking.id, '預約成立通知', '您已成功預約「' + sessionInfo(session).name + '」。', { booking_id: booking.id })
  }
  return booking
}
function settleBooking(booking: Row, refund: boolean) {
  for (const item of booking.allocations) {
    const card = row('cards', item.card_id)
    const points = minor(item.points)
    const amount = minor(item.amount_minor)
    ledger(card, refund ? 'BOOKING_REFUND' : 'BOOKING_CONSUME', refund ? points : 0n, -points, refund ? amount : 0n, -amount, undefined, booking.id)
    if (refund) journal('CANCELLED', booking.id, 'RESERVED', 'AVAILABLE', amount)
    else journal(booking.status === 'LATE_CANCEL' ? 'LATE_CANCEL' : booking.status === 'NO_SHOW' ? 'NO_SHOW' : 'ATTENDED', booking.id, 'RESERVED', 'REVENUE', amount)
  }
}
function journal(kind: string, source: string, debit: string, credit: string, value: bigint) {
  if (value === 0n) return
  const id = uuid()
  for (const [account, dr, cr] of [[debit, value, 0n], [credit, 0n, value]] as const) {
    insert('journals', { id, kind, source_id: source, posting_date: day(), account, debit_minor: dr.toString(), credit_minor: cr.toString() })
  }
}
function promote(session: Row) {
  if (date(deadline(session)) <= Date.now()) return
  const queue = table('waitlist').filter(item => item.session_id === session.id && item.status === 'WAITING').sort((a, b) => a.queue_no - b.queue_no)
  for (const entry of queue) {
    try { confirmBooking(entry.student_id, session, undefined, true, true); entry.status = 'PROMOTED'; return }
    catch (error) {
      if (!(error instanceof DemoError) || !['INSUFFICIENT_POINTS', 'CONFLICT'].includes(error.code)) throw error
      entry.status = 'SKIPPED'
    }
  }
}
export function demoSamples(kind: string): string {
  if (kind === 'parallel_clean' || kind === 'parallel_drift') {
    const lines = ['email,legacy_id,name,remaining_points']
    let drifted = false
    for (const stu of table('students')) {
      if (stu.status === 'ARCHIVED') continue
      const avail = only('cards', 'student_id', stu.id)
        .filter(c => c.status !== 'VOIDED' && c.status !== 'VOID')
        .reduce((acc, c) => acc + minor(c.balance_points), 0n)
      if (avail === 0n) continue
      const pts = kind === 'parallel_drift' && !drifted ? (drifted = true, avail + 100n) : avail
      lines.push(`${stu.email},OMC-${stu.id.slice(0, 6)},${stu.name},${formatUnits(pts)}`)
    }
    return lines.join('\n')
  }
  if (kind === 'bank') return 'tx_date,amount_minor,last5,reference\n' + [',800000,00420,DEMO-BANK-001', ',360000,,DEMO-BANK-002', ',999900,00001,DEMO-BANK-003'].map(line => day() + line).join('\n')
  if (kind === 'students') return 'legacy_id,email,name,phone\nDEMO-S01,omcean-sample@example.test,王示範,'
  if (kind === 'cards') return 'legacy_id,student_id,original_points,remaining_points,paid_amount_minor,remaining_value_minor,purchased_at,activated_at,expires_at,category\nDEMO-C01,DEMO-S01,1000,750,360000,270000,' + [offset(-3), offset(-3), offset(65), '團體'].join(',')
  const id = table('sessions').find(item => row('courses',item.course_id).name === '基礎團課・跨卡預覽')?.id ?? ''
  return 'legacy_id,student_id,session_id,card_id,points,amount_minor,already_deducted\nDEMO-B01,DEMO-S01,' + id + ',DEMO-C01,250,90000,true'
}


interface Route { method: string; pattern: RegExp; role: Role | 'USER' | 'PUBLIC'; handler: Handler }
const routes: Route[] = []
function on(method: string, path: string, role: Route['role'], handler: Handler) {
  routes.push({ method, pattern: new RegExp('^' + path.replaceAll(/:[a-z]+/g, '([^/]+)') + '$'), role, handler })
}
const read = (path: string, role: Route['role'], handler: Handler) => on('GET', path, role, handler)
const post = (path: string, role: Route['role'], handler: Handler) => on('POST', path, role, handler)
const admin = 'ADMIN'
const st = 'STUDENT'
const te = 'TEACHER'
const belongs = (record: Row, key: string, id: string) => record[key] === id ? record : forbidden()
const only = (entity: string, key: string, id: unknown) => table(entity).filter(item => item[key] === id)
const isSessionOpen = (status: unknown) => status === 'PUBLISHED' || status === 'OPEN'
const sessionOpen = (session: Row) => isSessionOpen(session.status) && date(session.starts_at) > Date.now()
const ok = { ok: true }
const auth = () => ({
  user: kiosk ? {
    id: loginId, roles: ['KIOSK'], email: '', real_name: '自助報到站', nickname: '', display_name: '自助報到站',
    avatar_mode: 'DEFAULT', avatar_url: null, line_linked: false, line_picture_url: null, kiosk_mode: true,
  } : { ...principal(row('accounts', loginId)), kiosk_mode: false },
  csrfToken: csrf,
})
const kioskRoutes = new Set(['GET /me', 'GET /public/settings', 'GET /admin/checkin/today',
  'POST /admin/checkin/scan', 'POST /admin/checkin/kiosk/exit', 'POST /auth/logout'])
post('/admin/checkin/kiosk/enter', admin, () => {
  kiosk = true
  csrf = uuid()
  replay.clear()
  return { kiosk_mode: true, csrfToken: csrf }
})
post('/admin/checkin/kiosk/exit', 'USER', ({ body }) => {
  if (!kiosk) return forbidden()
  const email = text(body.email).trim().toLowerCase()
  const operator = table('accounts').find(item => email ? item.email === email : item.id === loginId)
  if (!operator || operator.status !== 'ACTIVE' || !body.password || operator.password !== body.password ||
    !canManage(operator.roles, '/admin/checkin/scan', true)) throw new DemoError(403, 'INVALID_KIOSK_CREDENTIALS')
  loginId = operator.id
  kiosk = false
  csrf = uuid()
  replay.clear()
  return { kiosk_mode: false, ...auth() }
})

for (const key of ['live','writer']) read('/health/' + key, 'PUBLIC', () => ok)
read('/health/ready', 'PUBLIC', () => ({ ok: true, writer: true, state: 'ACTIVE' }))
read('/me', 'USER', auth)
on('PATCH', '/me/account', 'USER', ({ actor, body }) => {
  const keys = Object.keys(body)
  assert(keys.length && keys.every(key => ['real_name','nickname','avatar_mode','avatar_data_url'].includes(key)), '帳戶欄位無效。')
  const account = row('accounts', actor!.id)
  const data = body.avatar_data_url
  if (data != null && !validAvatarData(data)) invalid('INVALID_AVATAR_IMAGE')
  const nextData = data === undefined ? account.avatar_data_url : data
  const mode = body.avatar_mode === undefined ? (data != null ? 'CUSTOM' : account.avatar_mode ?? 'DEFAULT') : body.avatar_mode
  assert(mode === 'CUSTOM' || mode === 'LINE' || mode === 'DEFAULT', '頭像來源無效。')
  if (mode === 'CUSTOM' && !nextData) invalid('AVATAR_IMAGE_REQUIRED')
  if (mode === 'LINE') {
    const current = identity(account)
    if (!current.line_linked) conflict('LINE_NOT_LINKED')
    if (current.line_picture_url !== demoPicture) conflict('LINE_AVATAR_UNAVAILABLE')
  }
  setNames(account, body.real_name, body.nickname)
  account.avatar_mode = mode
  account.avatar_data_url = nextData
  return { user: principal(account) }
})
post('/auth/password-reset/request','PUBLIC',({body}) => {
  const account = table('accounts').find(item => item.email === text(body.email).trim().toLowerCase() && item.status === 'ACTIVE')
  const token = uuid()
  if (account) {
    for (const entry of only('reset-tokens','account_id',account.id)) entry.used = true
    insert('reset-tokens',{ token, account_id:account.id, expires_at:offset(30 / 1440) })
  }
  return { ok:true, demo_token:token }
})
post('/auth/password-reset/confirm','PUBLIC',({body}) => {
  const entry = table('reset-tokens').find(item => item.token === body.token && !item.used && date(item.expires_at) > Date.now())
  if (!entry) throw new DemoError(400,'INVALID_RESET_TOKEN')
  assert(typeof body.new_password === 'string' && body.new_password.length >= 12 && body.new_password.length <= 256, '密碼需為 12 至 256 字元。')
  entry.used = true
  row('accounts',entry.account_id).password = body.new_password
  if (loginId === entry.account_id) { loginId = undefined; csrf = undefined }
  return ok
})
post('/auth/login', 'PUBLIC', ({ body }) => {
  const account = table('accounts').find(item => item.email === text(body.email).toLowerCase() && item.status === 'ACTIVE')
  if (!account || account.password !== body.password) throw new DemoError(401, 'UNAUTHORIZED')
  loginId = account.id
  csrf = uuid()
  return auth()
})
post('/auth/logout', 'USER', () => { kiosk = false; loginId = undefined; csrf = undefined; return ok })
post('/auth/logout-all', 'USER', () => { loginId = undefined; csrf = undefined; return { ok: true, revoked_sessions: 1 } })
post('/me/password', 'USER', ({ actor, body }) => {
  const account = row('accounts', actor!.id)
  if (account.password !== body.current_password) throw new DemoError(401, 'UNAUTHORIZED', 'INVALID_PASSWORD')
  const next = text(body.new_password)
  assert(next.length >= 12 && next.length <= 256, '新密碼須為 12 至 256 字元。')
  account.password = next
  return { ok: true, revoked_sessions: 0 }
})
post('/auth/claim/request', 'PUBLIC', ({ body }) => {
  const account = table('accounts').find(item => item.email === text(body.email).toLowerCase() && item.status === 'PENDING_CLAIM')
  if (account && !table('claims').some(item => item.user_id === account.id)) insert('claims', { user_id: account.id, email: account.email })
  return ok
})
post('/auth/claim/verify', 'PUBLIC', ({ body }) => {
  const code = table('codes').find(item => item.code === body.code && date(item.expires_at) > Date.now() && !item.used)
  if (!code) return missing()
  const value = text(body.password)
  assert(value.length >= 12 && value.length <= 256, '密碼須為 12 至 256 字元。')
  const account = row('accounts', code.user_id)
  if (!['PENDING_CLAIM', 'ACTIVE'].includes(account.status)) return missing()
  Object.assign(account, { password: value, status: 'ACTIVE' })
  code.used = true
  if (account.student_id) row('students', account.student_id).status = 'ACTIVE'
  if (account.teacher_id) row('teachers', account.teacher_id).status = 'ACTIVE'
  tables.claims = table('claims').filter(item => item.user_id !== account.id)
  return ok
})
post('/admin/users/:id/reset-password', admin, ({ args, body }) => {
  assert(text(body.reason).trim(), '請填寫原因。')
  const account = row('accounts', args[0])
  if (account.status !== 'ACTIVE') return missing()
  for (const previous of only('codes', 'user_id', account.id)) previous.used = true
  const code = uuid().replaceAll('-', '')
  insert('codes', { user_id: account.id, code, expires_at: offset(15 / 1440), used: false })
  return { code }
})
post('/admin/users/:id/status', admin, ({ args, body, actor }) => {
  assert(text(body.reason).trim(), '請填寫原因。')
  const next = text(body.status)
  assert(next === 'ACTIVE' || next === 'SUSPENDED', '狀態須為 ACTIVE 或 SUSPENDED。')
  if (args[0] === actor!.id && next === 'SUSPENDED') conflict('不可停權目前登入中的自己帳號。')
  const account = row('accounts', args[0])
  if (!['ACTIVE', 'SUSPENDED'].includes(account.status)) return missing()
  account.status = next
  if (account.student_id) row('students', account.student_id).status = next
  if (account.teacher_id) row('teachers', account.teacher_id).status = next
  return { id: account.id, email: account.email, status: account.status }
})
read('/admin/claims', admin, () => table('claims'))
read('/auth/line/config', 'PUBLIC', () => ({
  login_enabled: true, liff_enabled: true, messaging_enabled: true, liff_id: 'demo-liff-id',
}))
read('/auth/line/start', 'PUBLIC', ({ query }) => {
  const mode = query.get('mode') === 'link' ? 'link' : 'login'
  if (mode === 'link' && !loginId) throw new DemoError(401, 'UNAUTHORIZED')
  return { authorize_url: mode === 'link' ? '#/?line=linked' : '#/?line=login_ok' }
})
post('/auth/line/liff', 'PUBLIC', ({ body }) => {
  assert(text(body.id_token).trim(), '缺少 LINE id_token。')
  const mode = body.mode === 'link' ? 'link' : 'login'
  if (mode === 'link') {
    const account = table('accounts').find(item => item.id === loginId && item.status === 'ACTIVE')
    if (!account) throw new DemoError(401, 'UNAUTHORIZED')
    const existing = table('line-identities').find(item => item.user_id === account.id)
    const profile = account.student_id ? table('students').find(x => x.id === account.student_id)
      : account.teacher_id ? table('teachers').find(x => x.id === account.teacher_id) : undefined
    const displayName = (profile?.name ? text(profile.name) : text(account.email).split('@')[0]) + ' (LINE)'
    if (existing) {
      Object.assign(existing, { display_name: displayName, picture_url: demoPicture, linked_at: clock() })
      return { linked: true, provider: 'LINE', display_name: existing.display_name, picture_url: demoPicture, linked_at: existing.linked_at }
    }
    const created = insert('line-identities', {
      user_id: account.id, provider: 'LINE', provider_subject: 'U-demo-' + account.id,
      display_name: displayName, picture_url: demoPicture, linked_at: clock(),
    })
    return { linked: true, provider: 'LINE', display_name: created.display_name, picture_url: demoPicture, linked_at: created.linked_at }
  }
  const demoStudent = table('accounts').find(item => item.email === 'student@demo.test')
  const identity = table('line-identities').find(item => item.user_id === demoStudent?.id)
  if (!identity) throw new DemoError(401, 'LINE_NOT_LINKED', 'LINE account is not linked')
  const account = table('accounts').find(item => item.id === identity.user_id && item.status === 'ACTIVE')
  if (!account) throw new DemoError(401, 'LINE_NOT_LINKED', 'LINE account is not linked')
  loginId = account.id
  csrf = uuid()
  return auth()
})
read('/me/line', 'USER', ({ actor }) => {
  const item = table('line-identities').find(x => x.user_id === actor!.id)
  return {
    linked: Boolean(item), provider: 'LINE',
    display_name: item?.display_name ?? null, picture_url: item?.picture_url ?? null, linked_at: item?.linked_at ?? null,
    login_enabled: true, liff_enabled: true, messaging_enabled: true,
  }
})
on('DELETE', '/me/line', 'USER', ({ actor }) => {
  const account = row('accounts', actor!.id)
  if (account.avatar_mode === 'LINE') account.avatar_mode = account.avatar_data_url ? 'CUSTOM' : 'DEFAULT'
  tables['line-identities'] = table('line-identities').filter(x => x.user_id !== actor!.id)
  return { unlinked: true }
})
read('/admin/line/status', admin, () => {
  const counts = { PENDING: 0, SENT: 0, SKIPPED_UNLINKED: 0, FAILED: 0, total: 0 }
  for (const n of table('notifications')) {
    const st = text(n.status) as keyof typeof counts
    if (st in counts && st !== 'total') counts[st]++
    counts.total++
  }
  return {
    login_enabled: true, liff_enabled: true, messaging_enabled: true, liff_id: 'demo-liff-id',
    linked_users_count: table('line-identities').length,
    notifications: counts,
  }
})
read('/admin/notifications', admin, ({ query }) => {
  const status = query.get('status') || ''
  const limit = query.get('limit') ? Number(query.get('limit')) : 50
  return table('notifications')
    .filter(item => !status || item.status === status)
    .slice(0, Math.min(200, Math.max(1, limit)))
    .map(item => ({ ...item, email: text(table('accounts').find(a => a.id === item.user_id)?.email) }))
})
post('/admin/notifications/dispatch', admin, ({ body }) => {
  const limit = typeof body.limit === 'number' ? Math.min(200, Math.max(1, body.limit)) : 50
  const now = Date.now()
  let class_24h = 0, class_2h = 0, card_7d = 0, card_3d = 0
  for (const b of table('bookings')) {
    if (b.status !== 'CONFIRMED') continue
    const sess = table('sessions').find(x => x.id === b.session_id)
    if (!sess || !isSessionOpen(sess.status)) continue
    const stu = table('students').find(x => x.id === b.student_id)
    if (!stu) continue
    const diff = date(sess.starts_at) - now
    if (diff >= 22 * 3600000 && diff <= 25 * 3600000) {
      if (enqueueDemoNotification(stu.user_id, 'CLASS_REMINDER_24H', 'class_reminder_24h:' + b.id, '明日上課提醒', '提醒您明日有課程「' + sessionInfo(sess).name + '」。')) class_24h++
    }
    if (diff >= 3600000 && diff <= 150 * 60000) {
      if (enqueueDemoNotification(stu.user_id, 'CLASS_REMINDER_2H', 'class_reminder_2h:' + b.id, '即將上課提醒（2 小時內）', '您的課程「' + sessionInfo(sess).name + '」即將開始。')) class_2h++
    }
  }
  for (const c of table('cards')) {
    if (c.status !== 'ACTIVE' || minor(c.balance_points) <= 0n || !c.expires_at) continue
    const stu = table('students').find(x => x.id === c.student_id)
    if (!stu) continue
    const diff = date(c.expires_at) - now
    const expDate = day(c.expires_at)
    if (diff > 3 * DAY && diff <= 7 * DAY) {
      if (enqueueDemoNotification(stu.user_id, 'CARD_EXPIRING_7D', `card_expiring_7d:${c.id}:${expDate}`, '課卡即將到期提醒（7 天內）', `您的課卡將於 ${expDate} 到期，請把握時間預約課程。`)) card_7d++
    } else if (diff > 0 && diff <= 3 * DAY) {
      if (enqueueDemoNotification(stu.user_id, 'CARD_EXPIRING_3D', `card_expiring_3d:${c.id}:${expDate}`, '課卡即將到期提醒（3 天內）', `您的課卡將於 ${expDate} 到期，尚有餘額點數請儘速使用。`)) card_3d++
    }
  }
  const pending = [...table('notifications')].reverse().filter(n => n.status === 'PENDING' || n.status === 'FAILED').slice(0, limit)
  let processed = 0, sent = 0, skipped_unlinked = 0, retried = 0
  for (const n of pending) {
    if (n.status === 'FAILED') retried++
    processed++
    const linked = table('line-identities').find(x => x.user_id === n.user_id)
    if (!linked) {
      n.status = 'SKIPPED_UNLINKED'
      skipped_unlinked++
    } else {
      n.status = 'SENT'
      n.attempts = Number(n.attempts ?? 0) + 1
      n.sent_at = clock()
      sent++
    }
  }
  return {
    scanned: { class_24h, class_2h, card_7d, card_3d, total: class_24h + class_2h + card_7d + card_3d },
    configured: true, processed, sent, skipped_unlinked, failed: 0, retried,
  }
})

read('/announcements', 'USER', ({ actor }) => {
  const now = Date.now()
  const roles = actor!.roles
  const seesAll = roles.includes('ADMIN')
  const allowed = ['ALL', ...(roles.includes('STUDENT') ? ['STUDENTS'] : []), ...(roles.includes('TEACHER') ? ['TEACHERS'] : [])]
  return table('announcements')
    .filter(a => a.active === true && date(a.starts_at) <= now && (!a.ends_at || date(a.ends_at) > now) && (seesAll || allowed.includes(text(a.audience))))
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || date(b.created_at) - date(a.created_at))
})
read('/admin/announcements', admin, () =>
  [...table('announcements')]
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || date(b.created_at) - date(a.created_at))
    .map(a => ({ ...a, created_by_email: table('accounts').find(u => u.id === a.created_by)?.email ?? null })),
)
post('/admin/announcements', admin, ({ actor, body }) => {
  const title = text(body.title).trim()
  const content = text(body.body).trim()
  assert(title.length >= 1 && title.length <= 240, '請填寫公告標題。')
  assert(content.length >= 1 && content.length <= 4000, '請填寫公告內文。')
  const audience = ['ALL', 'STUDENTS', 'TEACHERS'].includes(text(body.audience)) ? text(body.audience) : 'ALL'
  const level = ['INFO', 'WARNING', 'PROMO'].includes(text(body.level)) ? text(body.level) : 'INFO'
  const announcement = insert('announcements', {
    title, body: content, audience, level,
    pinned: body.pinned === true,
    starts_at: body.starts_at ? text(body.starts_at) : clock(),
    ends_at: body.ends_at ? text(body.ends_at) : null,
    active: body.active !== false,
    created_by: actor!.id, updated_at: clock(),
  })
  let queued_notifications = 0
  if (body.broadcast_line === true && announcement.active) {
    for (const idItem of table('line-identities')) {
      const acc = table('accounts').find(u => u.id === idItem.user_id && u.status === 'ACTIVE')
      if (!acc) continue
      const match = audience === 'ALL' || (audience === 'STUDENTS' && acc.roles.includes('STUDENT')) || (audience === 'TEACHERS' && acc.roles.includes('TEACHER'))
      if (match && enqueueDemoNotification(acc.id, 'ANNOUNCEMENT', `announcement:${announcement.id}:${acc.id}`, title, content, { announcement_id: announcement.id, level, audience })) {
        queued_notifications++
      }
    }
  }
  return { announcement, queued_notifications }
})
on('PATCH', '/admin/announcements/:id', admin, ({ args, body }) => {
  const item = row('announcements', args[0])
  for (const key of ['title', 'body', 'audience', 'level', 'pinned', 'starts_at', 'ends_at', 'active']) {
    if (Object.hasOwn(body, key) && body[key] !== undefined) item[key] = body[key]
  }
  item.updated_at = clock()
  return item
})
on('DELETE', '/admin/announcements/:id', admin, ({ args }) => {
  const item = row('announcements', args[0])
  remove('announcements', item.id)
  return { deleted: true, id: item.id }
})
post('/admin/claims/:id/issue', admin, ({ args, body }) => {
  assert(text(body.reason).trim(), '請填寫原因。')
  const account = row('accounts', args[0])
  if (account.status !== 'PENDING_CLAIM') return missing()
  for (const previous of only('codes', 'user_id', account.id)) previous.used = true
  const code = uuid().replaceAll('-', '')
  insert('codes', { user_id: account.id, code, expires_at: offset(15 / 1440), used: false })
  return { code }
})

read('/sessions', 'USER', () => table('sessions').filter(sessionOpen).sort((a, b) => date(a.starts_at) - date(b.starts_at)).map(sessionInfo))
read('/rooms', 'USER', () => table('rooms').filter(room => room.active !== false))
read('/sessions/:id', 'USER', ({ args }) => {
  const session = row('sessions', args[0]); return sessionOpen(session) ? sessionInfo(session) : missing()
})
const planOrders = (id: string) => only('orders', 'plan_id', id).filter(item => item.status !== 'CANCELLED')
function saleStatus(plan: Row, now = Date.now()) {
  if (!plan.active) return 'INACTIVE'
  if (plan.sale_starts_at && date(plan.sale_starts_at) > now) return 'SCHEDULED'
  if (plan.sale_ends_at && date(plan.sale_ends_at) <= now) return 'ENDED'
  if (plan.max_sales != null && planOrders(plan.id).length >= plan.max_sales) return 'SOLD_OUT'
  return 'ON_SALE'
}
const isGeneralPlan = (plan: Row) => plan.plan_kind === 'GENERAL'
const availablePlans = () => {
  const now = Date.now()
  return table('card-plans').filter(plan => isGeneralPlan(plan) && ['ON_SALE','SOLD_OUT'].includes(saleStatus(plan, now)))
}
const withSaleDates = (plan: Row) => {
  const sold_count = planOrders(plan.id).length
  return { ...plan, sale_starts_at:plan.sale_starts_at ?? null, sale_ends_at:plan.sale_ends_at ?? null, max_sales:plan.max_sales ?? null,
    per_student_max_sales:plan.per_student_max_sales ?? null, sold_count, remaining_sales:plan.max_sales == null ? null : Math.max(0,plan.max_sales-sold_count) }
}
read('/courses', 'USER', () => table('courses').filter(item => item.active).map(item => ({ ...item, ...demoWindowPolicy(item) })))
read('/courses/:id', 'USER', ({ args }) => { const item = row('courses', args[0]); return item.active ? { ...item, ...demoWindowPolicy(item) } : missing() })
read('/card-plans', 'USER', () => availablePlans().sort((a,b) => text(a.name).localeCompare(text(b.name),'zh-TW')).map(withSaleDates))
read('/card-plans/:id', 'USER', ({ args }) => withSaleDates(availablePlans().find(item => item.id === args[0]) ?? missing()))
const publicFields = (value: Record<string, unknown>, fields: string[]) => Object.fromEntries(fields.map(key => [key, value[key]]))
const basicPublicPricing = ['pricing_mode', 'direct_price_minor', 'early_bird_price_minor', 'early_bird_until', 'active_direct_price_minor', 'is_early_bird']
const publicSessionFields = ['id', 'starts_at', 'ends_at', 'capacity', 'booked_count', 'session_kind', 'cohort_id', 'points_cost']
read('/public/sessions', 'PUBLIC', () => table('sessions').filter(sessionOpen).sort((a,b) => date(a.starts_at) - date(b.starts_at)).map(session => {
  const info = sessionInfo(session)
  return { ...publicFields(info, [...publicSessionFields, ...bookingPolicyKeys, 'booking_open_at', 'booking_close_at', ...basicPublicPricing, 'name', 'category', 'active_holds', 'teacher_name', 'room_name', 'cohort_name', 'special_title']),
    category: info.course_category, teacher_specialties: row('teachers', session.actual_teacher_id).specialties }
}))
read('/public/cohorts', 'PUBLIC', () => demoListCohorts(true).map(item => ({
  ...publicFields(item, [...basicPublicPricing, 'id', 'name', 'description', 'course_name', 'teacher_name', 'room_name', 'capacity', 'min_students', 'total_points', 'enrollment_deadline', 'allow_drop_in', 'enrolled_count', 'remaining_seats']),
  sessions: item.sessions.map((session: Row) => publicFields(session, publicSessionFields)),
})))
read('/public/special-classes', 'PUBLIC', () => demoListSpecials(true).map(item => publicFields(item, [...publicSessionFields, ...basicPublicPricing, 'course_name', 'teacher_name', 'room_name', 'special_title', 'special_description', 'guest_teacher_name', 'active_holds', 'remaining_seats'])))
read('/public/card-plans', 'PUBLIC', () => availablePlans().reverse().map(item => publicFields(withSaleDates(item), ['id', 'name', 'plan_kind', 'price_minor', 'grant_points', 'category', 'activation_mode', 'valid_days', 'valid_months', 'activation_days', 'fixed_from', 'fixed_until', 'first_time_only', 'sale_starts_at', 'sale_ends_at', 'max_sales', 'per_student_max_sales', 'sold_count', 'remaining_sales'])))
read('/public/teachers', 'PUBLIC', () => table('teachers').filter(item => item.active !== false).map(item => {
  const { nickname, avatar_url } = rosterIdentity(item)
  return { ...publicFields(item, ['id', 'name', 'specialties']), nickname, avatar_url }
}))

const selfProfileFields = ['health_note', 'emergency_contact_name', 'emergency_contact_phone', 'birth_date']
const basicProfileFields = ['id', 'name', 'member_no', 'email', 'phone', 'status']
const showFinance = (ctx: Context) => ctx.actor?.roles.some(role => ['ADMIN', 'FINANCE_ADMIN'].includes(role))
const showHealth = (ctx: Context) => ctx.actor?.roles.some(role => ['ADMIN', 'OPS_ADMIN'].includes(role))
function publicStudentProfile(pupil: Row, includeHealth: boolean) {
  return { ...publicFields(pupil, basicProfileFields), ...(includeHealth ? Object.fromEntries(selfProfileFields.map(key => [key, pupil[key] ?? null])) : {}), ...identity(row('accounts', pupil.user_id)) }
}
read('/me/profile', st, ctx => publicStudentProfile(row('students', student(ctx)), true))
on('PATCH', '/me/profile', st, ctx => {
  const pupil = row('students', student(ctx))
  for (const key of selfProfileFields) if (key in ctx.body) pupil[key] = ctx.body[key]
  return publicStudentProfile(pupil, true)
})
post('/admin/students/:id/dependents', admin, ({ args, body }) => {
  const pupil = row('students', args[0])
  assert(text(body.name).trim().length > 0, '請填寫家屬姓名。')
  return insert('dependents', { student_id: pupil.id, name: body.name, relationship: body.relationship ?? '', notes: body.notes ?? '' })
})
on('DELETE', '/admin/dependents/:id', admin, ({ args }) => {
  const dependent = row('dependents', args[0])
  remove('dependents', dependent.id)
  return { id: dependent.id }
})
read('/admin/students/:id/profile', admin, ctx => {
  const pupil = row('students', ctx.args[0])
  const data = publicStudentProfile(pupil, !!showHealth(ctx))
  const finance = showFinance(ctx)
  const cards = only('cards', 'student_id', pupil.id)
  const cardFields = ['id', 'status', 'original_points', 'balance_points', 'reserved_points', 'valid_from', 'expires_at', ...(finance ? ['paid_amount_minor', 'available_value_minor', 'reserved_value_minor'] : [])]
  return {
    waiver: (() => {
      const state = waiverStatus(pupil.id)
      return { signed: !state.needs_signing, current_version: state.current.version, signed_version: state.signed?.version ?? null, agreed_at: state.signed?.agreed_at ?? null }
    })(),
    student: { ...data, user_id: pupil.user_id, ...(showHealth(ctx) ? { admin_note: pupil.admin_note ?? '', tags: pupil.tags ?? [] } : {}) },
    line_linked: data.line_linked,
    dependents: only('dependents', 'student_id', pupil.id).map(item => publicFields(item, ['id', 'name', 'relationship', ...(showHealth(ctx) ? ['notes'] : [])])),
    cards: cards.map(card => ({ ...publicFields(card, cardFields), plan_name: card.plan_snapshot?.name })),
    points_summary: { balance_points: cards.reduce((total, item) => total + minor(item.balance_points), 0n).toString(), reserved_points: cards.reduce((total, item) => total + minor(item.reserved_points), 0n).toString() },
    bookings: only('bookings', 'student_id', pupil.id).filter(item => item.status !== 'VOIDED').sort((a,b) => date(b.starts_at) - date(a.starts_at)).slice(0,50).map(item => {
      const session = sessionInfo(row('sessions', item.session_id))
      return { ...publicFields(item, ['id','session_id','starts_at','ends_at','status','points_charged', ...(finance ? ['value_charged_minor'] : [])]), course_name: session.name, teacher_name: session.teacher_name }
    }),
    orders: only('orders', 'student_id', pupil.id).slice(0,30).map(item => ({ ...publicFields(item, ['id','status','created_at', ...(finance ? ['total_minor','discount_minor','needs_refund_review'] : [])]), plan_name: item.plan_snapshot?.name })),
    cohort_enrollments: only('cohort-enrollments', 'student_id', pupil.id).map(item => ({ ...item, cohort_name: row('cohorts', item.cohort_id).name })),
  }
})
for (const entity of ['availability','time-offs']) {
  const path = '/teachers/me/' + entity
  read(path,te,ctx=>only(entity,'teacher_id',teacher(ctx)).filter(item=>item.active).sort((a,b)=>entity==='availability' ? a.weekday-b.weekday || a.start_minute-b.start_minute : date(b.starts_at)-date(a.starts_at)))
  post(path,te,ctx=>{
    const id=teacher(ctx), body=ctx.body
    if (entity==='availability') {
      const {weekday,start_minute,end_minute} = body
      assert(typeof weekday==='number' && Number.isInteger(weekday) && weekday>=0 && weekday<=6 && typeof start_minute==='number' && Number.isInteger(start_minute) && start_minute>=0 && typeof end_minute==='number' && Number.isInteger(end_minute) && end_minute<=1440 && end_minute>start_minute,'固定時段無效。')
      if (only(entity,'teacher_id',id).some(item=>item.active && item.weekday===weekday && item.start_minute<end_minute && item.end_minute>start_minute)) throw new DemoError(409,'CONFLICT','OVERLAPPING_AVAILABILITY')
      return insert(entity,{teacher_id:id,weekday,start_minute,end_minute,active:true})
    }
    const start=date(body.starts_at), end=date(body.ends_at)
    assert(Number.isFinite(start) && end>start && text(body.reason).trim() && text(body.reason).trim().length<=240,'請填寫有效的請假時段及事由。')
    if (only('sessions','actual_teacher_id',id).some(item=>item.status!=='CANCELLED' && date(item.starts_at)<end && date(item.ends_at)>start)) throw new DemoError(409,'SESSION_CONFLICT_REASSIGN_FIRST')
    return insert(entity,{teacher_id:id,starts_at:body.starts_at,ends_at:body.ends_at,reason:body.reason,active:true})
  })
  on('DELETE',path+'/:id',te,ctx=>{
    const item=only(entity,'teacher_id',teacher(ctx)).find(item=>item.id===ctx.args[0] && item.active) ?? missing()
    item.active=false
    return {id:item.id}
  })
}
read('/admin/dashboard/summary', admin, ctx => {
  const finance = showFinance(ctx)
  const month = period()
  const sessions = table('sessions').filter(item => item.status !== 'CANCELLED' && period(item.starts_at) === month).map(sessionInfo)
  const today = sessions.filter(item => day(row('sessions', item.id).starts_at) === day())
  const lessons = new Set(sessions.map(item => item.id))
  const attendance = table('bookings').filter(item => lessons.has(item.session_id))
  const pending = table('refund-requests').filter(item => item.status === 'APPROVED')
  const sumMoney = (rows: Row[], key: string) => rows.reduce((sum, item) => sum + minor(item[key]), 0n).toString()
  const sumSeats = (rows: ReturnType<typeof sessionInfo>[], key: 'capacity' | 'booked_count') => rows.reduce((sum, item) => sum + Number(item[key]), 0)
  return {
    action_items: {
      pending_review_orders: table('orders').filter(item => item.status === 'PENDING_REVIEW').length,
      unmatched_bank_entries: table('bank').filter(item => !item.matched_order_id && !item.unallocated_refund_request_id).length,
      pending_refunds_count: pending.length, ...(finance ? { pending_refunds_minor: sumMoney(pending, 'amount_minor') } : {}),
      needs_refund_review_orders: table('orders').filter(item => item.needs_refund_review && item.status === 'PENDING_REVIEW').length,
      under_min_cohorts: demoListCohorts(false).filter(item => {
        const cohort = row('cohorts', item.id)
        const first = only('sessions', 'cohort_id', item.id).filter(session => session.status !== 'CANCELLED').sort((a,b) => date(a.starts_at) - date(b.starts_at))[0]
        return cohort.status === 'OPEN' && item.enrolled_count < cohort.min_students && (cohort.enrollment_deadline ? date(cohort.enrollment_deadline) : date(first?.starts_at) - DAY) <= Date.now()
      }).length,
      overdue_uncompleted_sessions: table('sessions').filter(item => isSessionOpen(item.status) && date(item.ends_at) <= Date.now()).length,
      pending_claims: table('claims').filter(item => row('accounts', item.user_id).status === 'PENDING_CLAIM').length,
      failed_notifications: table('notifications').filter(item => item.status === 'FAILED').length,
    },
    kpis: {
      today_sessions: today.length, today_booked: sumSeats(today, 'booked_count'), today_capacity: sumSeats(today, 'capacity'),
      month_sessions: sessions.length, month_booked: sumSeats(sessions, 'booked_count'), month_capacity: sumSeats(sessions, 'capacity'),
      month_attended: attendance.filter(item => item.status === 'ATTENDED').length, month_no_show: attendance.filter(item => item.status === 'NO_SHOW').length,
      ...(finance ? {
        month_cash_in_minor: sumMoney(table('payments').filter(item => period(item.created_at) === month), 'amount_minor'),
        month_recognized_revenue_minor: table('journals').filter(item => item.account === 'REVENUE' && text(item.posting_date).startsWith(month)).reduce((sum, item) => sum + minor(item.credit_minor) - minor(item.debit_minor), 0n).toString(),
      } : {}),
    },
    expiring_cards_7d: table('cards').filter(item => item.status === 'ACTIVE' && minor(item.balance_points) > 0n && date(item.expires_at) > Date.now() && date(item.expires_at) <= Date.now() + 7 * DAY)
      .sort((a,b) => date(a.expires_at) - date(b.expires_at)).slice(0,30).map(card => {
        const pupil = row('students', card.student_id)
        return { ...publicFields(card, ['id','student_id','balance_points','expires_at']), student_name: pupil.name, email: pupil.email, phone: pupil.phone }
      }),
  }
})
read('/me/cards', st, ctx => only('cards', 'student_id', student(ctx)))
read('/me/cards/:id/ledger', st, ctx => only('ledger', 'card_id', belongs(row('cards', ctx.args[0]), 'student_id', student(ctx)).id))
read('/me/bookings', st, ctx => only('bookings', 'student_id', student(ctx)).map(({ allocations: _details, ...booking }) => {
  const sess = table('sessions').find(s => s.id === booking.session_id)
  const info = sess ? sessionInfo(sess) : null
  const eligible = booking.status === 'CONFIRMED' && !booking.attendance_status && date(booking.starts_at) > Date.now()
  const cohort = sess?.cohort_id && row('cohorts',sess.cohort_id)
  const can_cancel = eligible && (!booking.cohort_enrollment_id || !!cohort?.allow_drop_in)
  const can_request_leave = !!(eligible && booking.cohort_enrollment_id && date(booking.free_cancel_until) >= Date.now()
    && only('leaves','cohort_enrollment_id',booking.cohort_enrollment_id).length < cohort.max_leave_count)
  return { ...booking, can_cancel, can_request_leave, cohort_name:cohort?.name, cohort_id:sess?.cohort_id, session_kind:sess?.session_kind ?? 'REGULAR', course_name: info?.name ?? null, special_title: sess?.special_title ?? null, room_name: info?.room_name ?? null, teacher_name: info?.teacher_name ?? null }
}))
post('/bookings/preview', st, ctx => planBooking(student(ctx), row('sessions', ctx.body.session_id)))
post('/bookings', st, ctx => confirmBooking(student(ctx), row('sessions', ctx.body.session_id)))
function demoCancelBooking(booking: Row, waive = false) {
  if (booking.status !== 'CONFIRMED' || date(booking.starts_at) <= Date.now()) conflict('目前無法取消這筆預約。')
  const refund = waive || date(booking.free_cancel_until) >= Date.now()
  booking.status = refund ? 'CANCELLED' : 'LATE_CANCEL'
  settleBooking(booking, refund)
  promote(row('sessions', booking.session_id))
  const stu = table('students').find(item => item.id === booking.student_id)
  if (stu) enqueueDemoNotification(stu.user_id, 'BOOKING_CANCELLED', 'booking_cancelled:' + booking.id, '預約取消通知', refund ? '已取消預約，點數已退回原課卡。' : '已逾期取消預約，點數已核銷。', { booking_id: booking.id })
  return booking
}
function counterStudent(value: unknown) {
  const pupil = row('students', value)
  if (!['ACTIVE','PENDING_CLAIM'].includes(row('accounts', pupil.user_id).status)) conflict('學員帳號尚未啟用。')
  return pupil.id
}
function requireReason(body: Data) { assert(text(body.reason).trim().length > 0 && text(body.reason).length <= 240, '請填寫 240 字以內的原因。') }
post('/bookings/:id/cancel', st, ctx => {
  const booking = belongs(row('bookings', ctx.args[0]), 'student_id', student(ctx))
  if (booking.attendance_status) throw new DemoError(409,'ALREADY_CHECKED_IN')
  if (booking.cohort_enrollment_id && !row('cohorts',row('sessions',booking.session_id).cohort_id).allow_drop_in) conflict('期班不可單堂取消')
  if (date(booking.free_cancel_until) < Date.now() && ctx.body.accept_late_cancel !== true) throw new DemoError(409,'LATE_CANCEL_CONFIRM_REQUIRED')
  return demoCancelBooking(booking)
})
post('/admin/bookings/:id/cancel', admin, ({ args, body }) => { requireReason(body); return demoCancelBooking(row('bookings', args[0]), body.waive_late_fee === true) })
post('/admin/bookings/preview', admin, ({ body }) => planBooking(counterStudent(body.student_id), row('sessions', body.session_id), undefined, true, true))
post('/admin/bookings', admin, ({ body }) => { requireReason(body); return confirmBooking(counterStudent(body.student_id), row('sessions', body.session_id), undefined, true, true) })
read('/me/waitlist', st, ctx => only('waitlist', 'student_id', student(ctx)))
function joinDemoQueue(session: Row, sid: string, bypassWindow = false) {
  if (!bypassWindow) checkDemoBookingWindow(session)
  const info = sessionInfo(session)
  if (!sessionOpen(session) || date(deadline(session)) <= Date.now() || info.booked_count + (info.active_holds ?? 0) < info.capacity) conflict('此場次目前不接受候補。')
  if (only('waitlist', 'session_id', session.id).some(item => item.student_id === sid && item.status === 'WAITING') ||
      only('bookings', 'session_id', session.id).some(item => item.student_id === sid && consuming.includes(item.status))) conflict('已有預約或候補。')
  return insert('waitlist', { session_id: session.id, student_id: sid, queue_no: Math.max(0, ...only('waitlist', 'session_id', session.id).map(item => item.queue_no)) + 1, status: 'WAITING' })
}
post('/sessions/:id/waitlist', st, ctx => joinDemoQueue(row('sessions', ctx.args[0]), student(ctx)))
post('/admin/sessions/:id/waitlist', admin, ({ args, body }) => { requireReason(body); return joinDemoQueue(row('sessions', args[0]), counterStudent(body.student_id), true) })
read('/admin/sessions/:id/waitlist', admin, ({ args }) => only('waitlist', 'session_id', args[0]).sort((a,b) => a.queue_no - b.queue_no).map(item => {
  const pupil = row('students', item.student_id)
  return { ...item, student_name: pupil.name, phone: pupil.phone, email: pupil.email }
}))
on('DELETE', '/admin/waitlist/:id', admin, ({ args }) => {
  const item = row('waitlist', args[0])
  if (item.status !== 'WAITING') return missing()
  item.status = 'CANCELLED'
  return item
})
on('DELETE', '/waitlist/:id', st, ctx => {
  const item = belongs(row('waitlist', ctx.args[0]), 'student_id', student(ctx))
  if (item.status !== 'WAITING') return missing()
  item.status = 'CANCELLED'
  return item
})

read('/me/orders', st, ctx => only('orders', 'student_id', student(ctx)).map(o => ({ ...o, plan_name: o.plan_snapshot?.name ?? null })))
const ZERO = '0'
function orderAmounts(plan: Row, coupon: OrderPreviewDTO['coupon']) {
  const quote = coupon ? calculateCouponDiscount(minor(plan.price_minor), coupon) : undefined
  return {
    subtotal_minor: text(plan.price_minor),
    discount_minor: quote?.discountMinor.toString() ?? ZERO,
    total_minor: quote?.totalMinor.toString() ?? text(plan.price_minor),
    coupon_id: coupon?.id ?? null, coupon_code: coupon?.code ?? null, coupon_snapshot: coupon,
  }
}
function couponCode(value: unknown) {
  const code = text(value).trim().toUpperCase()
  assert(/^[A-Z0-9_-]{3,32}$/.test(code), '優惠碼須為 3–32 個英數字元、底線或連字號。')
  return code
}
function quoteOrder(ctx: Context) {
  const plan = row('card-plans', ctx.body.plan_id)
  if (!plan.active) return missing()
  if (isGeneralPlan(plan)) {
    const status = saleStatus(plan)
    if (status === 'SCHEDULED') throw new DemoError(409, 'PLAN_NOT_YET_ON_SALE')
    if (status === 'ENDED') throw new DemoError(409, 'PLAN_SALE_ENDED')
    if (status === 'SOLD_OUT') throw new DemoError(409, 'PLAN_SOLD_OUT')
    if (plan.per_student_max_sales != null && planOrders(plan.id).filter(item => item.student_id === student(ctx)).length >= plan.per_student_max_sales) throw new DemoError(409,'PLAN_STUDENT_LIMIT')
  }
  if (plan.first_time_only) {
    const sid = student(ctx)
    if (only('orders', 'student_id', sid).some(item => item.status !== 'CANCELLED') ||
        only('cards', 'student_id', sid).some(item => item.status !== 'VOIDED')) throw new DemoError(409, 'CONFLICT', 'FIRST_TIME_ONLY')
  }
  let coupon: OrderPreviewDTO['coupon'] = null
  if (ctx.body.coupon_code !== undefined) {
    const code = couponCode(ctx.body.coupon_code)
    const item = table('coupons').find(item => item.code === code)
    if (!item?.active) return conflict('優惠碼不存在或已停用。')
    if ((item.starts_at && date(item.starts_at) > Date.now()) || (item.ends_at && date(item.ends_at) <= Date.now())) return conflict('優惠碼目前不在有效期間。')
    if (item.card_plan_id && item.card_plan_id !== plan.id) return conflict('此優惠碼不適用於所選課卡。')
    if (minor(plan.price_minor) < minor(item.min_order_minor)) return conflict('尚未達到優惠碼最低消費。')
    if (item.max_redemptions != null && item.redeemed_count >= item.max_redemptions) return conflict('優惠碼已達總限量。')
    const used = only('orders', 'student_id', student(ctx)).filter(order => order.coupon_id === item.id && !['CANCELLED', 'EXPIRED'].includes(order.status)).length
    if (used >= item.per_student_limit) return conflict('已達此優惠碼的每人使用上限。')
    const { id, name, discount_type, discount_minor, discount_bps, max_discount_minor } = item
    coupon = { id, name, code, discount_type, discount_minor, discount_bps, max_discount_minor }
  }
  return { plan, coupon, amounts: orderAmounts(plan, coupon) }
}
function previewDemoOrder(ctx: Context) {
  const { plan, coupon, amounts } = quoteOrder(ctx)
  return { plan_id: plan.id, subtotal_minor: amounts.subtotal_minor, discount_minor: amounts.discount_minor, total_minor: amounts.total_minor, coupon } satisfies OrderPreviewDTO
}
function createDemoOrder(ctx: Context) {
  const { plan, coupon, amounts } = quoteOrder(ctx)
  const qr = twqr('012', '0000000000000001', minor(amounts.total_minor))
  if (coupon) row('coupons', coupon.id).redeemed_count++
  return insert('orders', { plan_id: plan.id, plan_snapshot: structuredClone(plan), student_id: student(ctx), ...amounts, status: 'PENDING_PAYMENT', bank_account_id: 'demo-012', twqr: qr })
}
function counterOrderContext(ctx: Context): Context {
  const student_id = counterStudent(ctx.body.student_id)
  if (row('card-plans', ctx.body.plan_id).plan_kind !== 'GENERAL') conflict('請選擇一般課卡方案。')
  return { ...ctx, actor: { ...ctx.actor!, student_id } }
}
post('/orders/preview', st, previewDemoOrder)
post('/orders', st, createDemoOrder)
post('/admin/orders/preview', admin, ctx => previewDemoOrder(counterOrderContext(ctx)))
post('/admin/orders', admin, ctx => { requireReason(ctx.body); return createDemoOrder(counterOrderContext(ctx)) })
post('/admin/orders/cash-checkout', admin, ctx => {
  requireReason(ctx.body)
  const reference = text(ctx.body.reference).trim()
  assert(reference.length > 0 && reference.length <= 240, '請填寫有效的現金收據號。')
  const order = createDemoOrder(counterOrderContext(ctx))
  if (ctx.body.expected_total_minor !== undefined && minor(ctx.body.expected_total_minor) !== minor(order.total_minor)) {
    throw new DemoError(409, 'PRICE_CHANGED')
  }
  return { ...fulfill(order, 'cash:' + reference), total_minor: order.total_minor }
})
post('/orders/:id/payment-proof', st, ctx => {
  const order = belongs(row('orders', ctx.args[0]), 'student_id', student(ctx))
  if (!order.bank_account_id || order.status !== 'PENDING_PAYMENT') conflict('訂單目前無法回報轉帳。')
  assert(/^\d{5}$/.test(text(ctx.body.last5)) && Number.isFinite(date(ctx.body.transfer_at)), '請填寫五位末碼與轉帳時間。')
  return Object.assign(order, { status: 'PENDING_REVIEW', last5: ctx.body.last5, transfer_at: ctx.body.transfer_at })
})
function fulfill(order: Row, reference: string, entry?: Row) {
  if (order.needs_refund_review) throw new DemoError(409, 'REFUND_REVIEW_REQUIRED')
  assert(reference.trim(), '請填寫收據或交易流水號。')
  if (!entry && table('payments').some(item => item.reference === reference && !item.bank_entry_id)) conflict('此現金收據號已使用。')
  const card = newCard(order.student_id, order.plan_snapshot ?? row('card-plans', order.plan_id), order.total_minor)
  const payment = insert('payments', { order_id: order.id, reference, bank_entry_id: entry?.id, method:entry ? 'BANK' : 'CASH', amount_minor: order.total_minor })
  card.root_payment_id = payment.id
  card.order_item_id = order.id
  order.payment_method = payment.method
  order.paid_amount_minor = payment.amount_minor
  order.status = 'FULFILLED'
  order.card_id = card.id
  const prefix = 'RCP-' + period().replace('-','') + '-'
  order.receipt_no = prefix + String(1 + table('receipts').filter(r => r.receipt_no.startsWith(prefix)).length).padStart(6,'0')
  insert('receipts', {order_id:order.id, ...receiptSnapshot(order)})
  if (entry) entry.matched_order_id = order.id
  journal('SALE', order.id, entry ? 'BANK' : 'CASH', 'AVAILABLE', minor(order.total_minor))
  if (order.cohort_id) {
    demoEnrollCohort(text(order.cohort_id), text(order.student_id), false, card.id, order.id)
  } else if (order.special_session_id) {
    confirmBooking(text(order.student_id), row('sessions', order.special_session_id), [card], true, true)
  }
  const stu = table('students').find(item => item.id === order.student_id)
  if (stu) enqueueDemoNotification(stu.user_id, 'ORDER_FULFILLED', 'order_fulfilled:' + order.id, '課卡開通通知', '您的訂單已核帳完成並開通課卡。', { order_id: order.id, card_id: card.id })
  return { order_id: order.id, card_id: card.id, payment_id: payment.id }
}
read('/admin/orders', admin, () => table('orders').map(o => {
  const pupil = row('students', o.student_id)
  return { ...o, plan_name: o.plan_snapshot?.name ?? null, student_name: pupil.name, member_no: pupil.member_no ?? null }
}))
post('/admin/orders/:id/resolve-refund-review', admin, ({ args, body }) => {
  requireReason(body)
  assert(body.resolution === 'CONFIRMED_UNPAID', '請確認此筆未入帳。')
  const order = row('orders', args[0])
  if (!order.needs_refund_review || order.status !== 'PENDING_REVIEW') throw new DemoError(409, 'ORDER_NOT_IN_REFUND_REVIEW')
  return cancelDemoOrder(order, true, true)
})
function cancelDemoOrder(order: Row, isAdmin: boolean, resolved = false) {
  if (order.needs_refund_review && !resolved) throw new DemoError(409, 'REFUND_REVIEW_REQUIRED')
  if (isAdmin ? !['PENDING_PAYMENT', 'PENDING_REVIEW'].includes(order.status) : order.status !== 'PENDING_PAYMENT') {
    conflict('此訂單目前狀態無法取消。')
  }
  order.status = 'CANCELLED'
  order.needs_refund_review = false
  if (order.coupon_id) {
    const c = table('coupons').find(x => x.id === order.coupon_id)
    if (c && c.redeemed_count > 0) c.redeemed_count--
  }
  return order
}
post('/orders/:id/cancel', st, ctx => cancelDemoOrder(belongs(row('orders', ctx.args[0]), 'student_id', student(ctx)), false))
post('/admin/orders/:id/cancel', admin, ({ args, body }) => {
  assert(text(body.reason).trim(), '請填寫取消原因。')
  return cancelDemoOrder(row('orders', args[0]), true)
})
post('/admin/orders/:id/confirm-payment', admin, ({ args, body }) => {
  const order = row('orders', args[0])
  if (order.status !== 'PENDING_PAYMENT') conflict('僅可對待付款訂單核帳開卡。')
  return fulfill(order, text(body.reference))
})

const couponEditable = ['name', 'max_redemptions', 'per_student_limit', 'starts_at', 'ends_at', 'active']
function validateCouponLimits(input: Data, redeemed: number) {
  assert(text(input.name).trim(), '請輸入優惠名稱。')
  const validLimit = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2147483647
  assert(input.max_redemptions === null || validLimit(input.max_redemptions), '總限量須為正整數或留白。')
  assert(validLimit(input.per_student_limit), '每人限用次數須為正整數。')
  if (typeof input.max_redemptions === 'number' && input.max_redemptions < redeemed) conflict('總限量不得低於已使用次數。')
  assert(input.starts_at === null || Number.isFinite(date(input.starts_at)), '開始時間格式不正確。')
  assert(input.ends_at === null || Number.isFinite(date(input.ends_at)), '結束時間格式不正確。')
  assert(!input.starts_at || !input.ends_at || date(input.starts_at) < date(input.ends_at), '結束時間須晚於開始時間。')
  assert(typeof input.active === 'boolean', '啟用狀態格式不正確。')
}
function createCoupon(body: Data) {
  const code = couponCode(body.code)
  if (table('coupons').some(item => item.code === code)) conflict('優惠碼已存在。')
  const input = { max_redemptions: null, per_student_limit: 1, starts_at: null, ends_at: null, active: true,
    discount_minor: ZERO, discount_bps: 0, max_discount_minor: null, min_order_minor: ZERO,
    card_plan_id: null, ...body, code, redeemed_count: 0 }
  validateCouponLimits(input, 0)
  const fixed = minor(input.discount_minor)
  const minimum = minor(input.min_order_minor)
  const cap = input.max_discount_minor == null ? null : minor(input.max_discount_minor)
  assert(fixed >= 0n && fixed % 100n === 0n && minimum >= 0n && minimum % 100n === 0n &&
    (cap == null || (cap > 0n && cap % 100n === 0n)), '請輸入整元折扣或門檻。')
  assert(body.discount_type === 'FIXED_AMOUNT' ? (fixed > 0n && input.discount_bps === 0 && cap === null)
    : body.discount_type === 'PERCENT_OFF' && fixed === 0n && Number.isInteger(input.discount_bps) && input.discount_bps >= 1 && input.discount_bps <= 9900, '折抵條件不正確。')
  if (input.card_plan_id !== null) row('card-plans', input.card_plan_id)
  return insert('coupons', input)
}
read('/admin/coupons', admin, () => table('coupons'))
post('/admin/coupons', admin, ({ body }) => createCoupon(body))
on('PATCH', '/admin/coupons/:id', admin, ({ args, body }) => {
  const item = row('coupons', args[0])
  const fields = Object.keys(body)
  assert(fields.length && fields.every(field => couponEditable.includes(field)), '優惠碼及折扣條件建立後不可修改。')
  validateCouponLimits({ ...item, ...body }, item.redeemed_count)
  return Object.assign(item, body)
})
on('DELETE', '/admin/coupons/:id', admin, ({ args }) => Object.assign(row('coupons', args[0]), { active: false }))

function csvRows(body: Data) {
  const parsed = Papa.parse<Record<string, string>>(text(body.csv), { header: true, skipEmptyLines: 'greedy', transformHeader: header => header.trim() })
  assert(!parsed.errors.length && !!parsed.meta.fields?.length && parsed.data.length <= 5000, '請檢查 CSV 表頭與列格式。')
  const mapping = body.mapping as Record<string, string> | undefined
  return parsed.data.map(item => mapping ? Object.fromEntries(Object.entries(mapping).map(([key, header]) => [key, item[header.trim()]])) : item)
}
function bankMatches() {
  const orders = table('orders').filter(item => item.status === 'PENDING_REVIEW' && item.bank_account_id === 'demo-012')
  const entries = table('bank').filter(item => !item.matched_order_id && !item.unallocated_refund_request_id)
  const candidates = (entry: Row) => orders.filter(order => order.total_minor === entry.amount_minor)
  const exact = (entry: Row, order: Row) => !!entry.last5 && entry.last5 === order.last5 &&
    Math.abs(Date.parse(entry.tx_date) - Date.parse(day(order.transfer_at))) <= DAY
  return entries.map(entry => {
    const list = candidates(entry)
    const strong = list.filter(order => exact(entry, order))
    const green = strong.length === 1 && !strong[0].needs_refund_review &&
      entries.filter(other => other.amount_minor === entry.amount_minor && other.last5 === entry.last5).length === 1
    return { ...entry, reference: text(entry.reference), classification: green ? 'GREEN_EXACT' : list.length ? 'YELLOW_AMBIGUOUS' : 'RED_UNMATCHED',
      candidate_ids: (green ? strong : list).map(order => order.id) }
  })
}
read('/admin/bank/matches', admin, bankMatches)
post('/admin/bank/import', admin, ({ body }) => {
  let inserted = 0
  let duplicates = 0
  for (const item of csvRows(body)) {
    assert(/^\d{4}-\d{2}-\d{2}$/.test(item.tx_date ?? '') && Number.isFinite(date(item.tx_date)) &&
      minor(item.amount_minor) > 0n && !!item.reference?.trim() && (!item.last5 || /^\d{5}$/.test(item.last5)), 'CSV 入帳日期、收入金額、末五碼或銀行流水號無效。')
    if (table('bank').some(entry => entry.reference === item.reference)) { duplicates++; continue }
    insert('bank', { ...item, matched_order_id: null })
    inserted++
  }
  return { inserted, duplicates, matches: bankMatches() }
})
post('/admin/bank/settle-green', admin, ({ body }) => {
  const ids = body.entry_ids
  assert(Array.isArray(ids) && ids.length >= 1 && ids.length <= 200 && new Set(ids).size === ids.length, '請選取 1 至 200 筆不同的明細。')
  const entries = bankMatches()
  return ids.map(id => {
    const entry = entries.find(item => item.id === id && item.classification === 'GREEN_EXACT')
    if (!entry) return conflict('所選明細已非綠色精確配對。')
    const order = row('orders', entry.candidate_ids[0])
    if (order.status !== 'PENDING_REVIEW') conflict('訂單已核銷。')
    return fulfill(order, entry.reference, row('bank', entry.id))
  })
})
post('/admin/bank/:id/match', admin, ({ args, body }) => {
  const entry = bankMatches().find(item => item.id === args[0])
  if (!entry || !entry.candidate_ids.includes(text(body.order_id))) return conflict('訂單與銀行明細不符。')
  return fulfill(row('orders', body.order_id), entry.reference, row('bank', entry.id))
})


function checkSession(body: Data, current?: Row) {
  const start = date(body.starts_at), end = date(body.ends_at)
  assert(Number.isFinite(start) && end > start, '場次時間有誤。')
  const course = row('courses', body.course_id)
  const capacity = Number(body.capacity)
  assert(Number.isInteger(capacity) && capacity > 0 && (course.type !== 'ONE_ON_ONE' || capacity === 1), '請確認場次容量。')
  row('teachers', body.scheduled_teacher_id)
  const actual = current?.scheduled_teacher_id === body.scheduled_teacher_id ? current?.actual_teacher_id : body.scheduled_teacher_id
  const room = body.room_id ? row('rooms', body.room_id) : undefined
  if (room && room.capacity < capacity) conflict(room.name + '的上限為 ' + room.capacity + ' 席。')
  if (current && (sessionInfo(current).booked_count > 0 || only('waitlist', 'session_id', current.id).some(item => item.status === 'WAITING')) &&
      (start !== date(current.starts_at) || end !== date(current.ends_at))) conflict('已有預約或候補，無法更改時段。')
  if (room && table('sessions').some(item => item.id !== current?.id && isSessionOpen(item.status) && item.room_id === room.id &&
    date(item.starts_at) < end && date(item.ends_at) > start)) conflict(room.name + '在該時段已有排課。')
  checkTeacher(text(actual), start, end, current?.id)
  return actual
}
function checkTeacher(id: string, start: number, end: number, ignore?: string) {
  row('teachers', id)
  if (only('time-offs','teacher_id',id).some(item => item.active && date(item.starts_at) < end && date(item.ends_at) > start)) conflict('老師在該時段請假。')
  if (only('sessions','actual_teacher_id',id).some(item => item.id !== ignore && isSessionOpen(item.status) &&
    date(item.starts_at) < end && date(item.ends_at) > start)) conflict('老師在該時段已有場次。')
  const slots = only('availability','teacher_id',id).filter(item => item.active)
  if (slots.length) {
    const localStart = new Date(start + 8 * 3600000)
    const localEnd = new Date(end + 8 * 3600000)
    const minutes = (time: Date) => time.getUTCHours() * 60 + time.getUTCMinutes()
    if (!slots.some(slot => slot.weekday === localStart.getUTCDay() && localStart.toISOString().slice(0,10) === localEnd.toISOString().slice(0,10) &&
      slot.start_minute <= minutes(localStart) && slot.end_minute >= minutes(localEnd))) conflict('時段不在老師的可排班時間內。')
  }
}
const catalog = ['courses', 'rooms', 'availability', 'time-offs', 'price-rules', 'sessions', 'card-plans', 'pay-rules']
for (const entity of catalog) {
  const path = '/admin/' + entity
  read(path, admin, () => entity === 'sessions'
    ? table(entity).map(sessionInfo)
    : entity === 'card-plans'
      ? table(entity).filter(isGeneralPlan).reverse().map(item => ({ ...withSaleDates(item), sale_status: saleStatus(item) }))
      : ['availability', 'time-offs', 'price-rules'].includes(entity)
        ? table(entity).map(item => ({ ...item, teacher_name: row('teachers', item.teacher_id).name, ...(entity === 'price-rules' ? { course_name: row('courses', item.course_id).name } : {}) }))
        : entity === 'courses' ? table(entity).map(item => ({ ...item, ...demoWindowPolicy(item) })) : table(entity))
  for (const method of ['POST', 'PATCH']) {
    on(method, path + (method === 'PATCH' ? '/:id' : ''), admin, ({ args, body }) => {
      const current = method === 'PATCH' ? row(entity, args[0]) : undefined
      const next: Data = { ...body, active: true }
      if (entity === 'courses') {
        assert(minor(body.points_cost) > 0n && Number(body.capacity) > 0 && (body.type !== 'ONE_ON_ONE' || body.capacity === 1), '請確認課程點數與容量。')
        Object.assign(next, cancellationSettings(body, current), demoWindowPolicy(body, current))
      }
      if (entity === 'card-plans') {
        if (current && !isGeneralPlan(current)) conflict('僅可編輯一般課卡方案。')
        assert(body.active === undefined || typeof body.active === 'boolean', '啟用狀態無效。')
        for (const key of ['sale_starts_at','sale_ends_at']) {
          const value = body[key]
          assert(value == null || (typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(date(value))), '請填寫有效的販售日期與時間。')
          next[key] = value ?? null
        }
        assert(!next.sale_starts_at || !next.sale_ends_at || date(next.sale_ends_at) > date(next.sale_starts_at), '預約下架時間必須晚於預約上市時間')
        for (const [key,max] of [['max_sales',1000000],['per_student_max_sales',10000]] as const) {
          const value = body[key]
          assert(value == null || (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max), '限購張數超出範圍。')
          next[key] = value ?? null
        }
        next.active = body.active ?? current?.active ?? true
        next.first_time_only = body.first_time_only ?? current?.first_time_only ?? false
        next.plan_kind = 'GENERAL'
        next.activation_days = body.activation_days ?? 30
        const price = minor(body.price_minor)
        assert(price > 0n && price % 100n === 0n && minor(body.grant_points) > 0n, '請輸入整元售價與正點數。')
        assert(body.activation_mode === 'FIXED_PERIOD' ? date(body.fixed_until) > date(body.fixed_from) : Boolean(body.valid_days) !== Boolean(body.valid_months), '請設定有效起訖日，或填寫天數／月數其中一項。')
      }
      if (entity === 'availability') assert(Number(body.end_minute) > Number(body.start_minute), '結束時間須晚於開始。')
      if (entity === 'time-offs') {
        assert(date(body.ends_at) > date(body.starts_at), '請假結束須晚於開始。')
        if (only('sessions', 'actual_teacher_id', body.teacher_id).some(item => isSessionOpen(item.status) && date(item.starts_at) < date(body.ends_at) && date(item.ends_at) > date(body.starts_at))) conflict('請先改派該時段的場次。')
      }
      if (entity === 'sessions') {
        next.actual_teacher_id = checkSession(body, current)
        next.cancel_hours = body.cancel_hours ?? 12
        next.status = current?.status ?? 'PUBLISHED'
        const course = row('courses', body.course_id)
        Object.assign(next, cancellationSettings(body, course), demoWindowPolicy(body, course, true))
        Object.assign(next, demoWindow(next))
        const checkAt = autoCancelAt(next)
        if (checkAt && date(checkAt) > date(next.starts_at)) conflict('自動停課檢核時間須在開課時間或之前。')
      }
      if (entity === 'pay-rules') {
        next.effective_from = body.effective_from ?? (body.rule_type === 'BASE_SALARY' ? day() : '2000-01-01')
        next.effective_until = body.effective_until ?? null
        if (next.effective_until && text(next.effective_until) <= text(next.effective_from)) conflict('生效迄日須晚於起日。')
        if (['BASE_PLUS_HEAD', 'BASE_PLUS_POINT', 'BASE_SALARY', 'PER_SESSION', 'HOURLY', 'PER_POINT'].includes(text(body.rule_type))) assert(minor(body.rate_minor ?? '0') >= 0n, '費率不可為負。')
        if (['ATTENDANCE_TIER', 'POINT_TIER'].includes(text(body.rule_type))) assert(Array.isArray(body.tiers) && body.tiers.length > 0, '至少需要一筆階梯。')
        next.tiers = body.tiers ?? []
        next.min_guarantee_minor = body.min_guarantee_minor ?? '0'
        next.guarantee_mode = body.guarantee_mode ?? 'IF_ATTENDED'
        next.threshold_points = body.threshold_points ?? '0'
        if (body.rule_type === 'BASE_SALARY') {
          for (const rule of only('pay-rules', 'teacher_id', body.teacher_id)) {
            if (!rule.active || rule.rule_type !== 'BASE_SALARY') continue
            const from = rule.effective_from ?? '2000-01-01'
            if (from < text(next.effective_from) && (!rule.effective_until || rule.effective_until > next.effective_from!)) rule.effective_until = next.effective_from
            else if (from >= text(next.effective_from) && (!next.effective_until || from < next.effective_until)) rule.active = false
          }
        } else if (current) current.active = false
        return insert(entity, next)
      }
      const saved = current
        ? Object.assign(current, Object.fromEntries(Object.keys(current).filter(key => !['id','created_at','demo_occupied'].includes(key)).map(key => [key, null])), next)
        : insert(entity, next)
      return entity === 'sessions' ? sessionInfo(saved) : saved
    })
  }
  if (entity !== 'sessions') on('DELETE', path + '/:id', admin, ({ args }) => {
    const value = row(entity, args[0])
    if (entity === 'price-rules') remove(entity, value.id)
    else value.active = false
    return { id: value.id }
  })
}
for (const entity of ['students', 'teachers'] as const) {
  const editable = ['name', 'phone', ...(entity === 'teachers' ? ['specialties'] : [...selfProfileFields, 'member_no', 'admin_note', 'tags'])]
  const personFields = (body: Data) => Object.fromEntries(editable.filter(key => key in body).map(key => [key, body[key]]))
  read('/admin/' + entity, admin, ctx => table(entity).map(item => {
    const account = row('accounts', item.user_id)
    const details = entity === 'students' && !showHealth(ctx) ? publicFields(item, [...basicProfileFields, 'user_id', 'created_at']) : item
    return { ...details, ...identity(account), status: account.status, roles: account.roles }
  }))
  function savePerson(profile: Row, body: Data) {
    Object.assign(profile, personFields(body))
    const account = row('accounts', profile.user_id)
    setNames(account, body.name, body.nickname)
    return { ...profile, ...identity(account) }
  }
  post('/admin/' + entity, admin, ({ body }) => savePerson(person(entity, text(body.name), text(body.email).toLowerCase(), false), body))
  on('PATCH', '/admin/' + entity + '/:id', admin, ({ args, body }) => savePerson(row(entity, args[0]), body))
}
post('/admin/sessions/:id/substitute', admin, ({ args, body }) => {
  const session = row('sessions', args[0])
  if (!sessionOpen(session)) conflict('目前無法改派此場次。')
  checkTeacher(text(body.actual_teacher_id), date(session.starts_at), date(session.ends_at), session.id)
  session.actual_teacher_id = body.actual_teacher_id
  return sessionInfo(session)
})
function cancelSession(session: Row, automatic = false) {
  const bookings = only('bookings', 'session_id', session.id)
  if (!isSessionOpen(session.status) || bookings.some(item => ['ATTENDED','NO_SHOW','COMPLETED'].includes(item.status))) {
    if (automatic) return null
    return conflict('已有點名或已停課。')
  }
  session.status = 'CANCELLED'
  for (const booking of bookings.filter(item => item.status === 'CONFIRMED')) {
    booking.status = 'CANCELLED'
    settleBooking(booking, true)
  }
  for (const wait of only('waitlist', 'session_id', session.id)) if (wait.status === 'WAITING') wait.status = 'CANCELLED'
  return sessionInfo(session)
}
post('/admin/sessions/:id/cancel', admin, ({ args }) => cancelSession(row('sessions', args[0])))
post('/admin/sessions/auto-cancel', admin, () => {
  const due = table('sessions').filter(session => {
    if (!isSessionOpen(session.status) || !session.min_attendees) return false
    const checkAt = autoCancelAt(session)
    return checkAt != null && date(checkAt) <= Date.now() && sessionInfo(session).booked_count < session.min_attendees
  })
  const session_ids = due.flatMap(session => cancelSession(session, true) ? [session.id] : [])
  return { cancelled: session_ids.length, session_ids }
})

const TAIPEI_OFFSET_MS = 8 * 3600000
function evaluateDemoSeries(body: Data) {
  const course = row('courses', body.course_id)
  assert(course.active !== false, '課程已停用。')
  row('teachers', body.scheduled_teacher_id)
  const capacity = Number(body.capacity)
  assert(Number.isInteger(capacity) && capacity >= 1 && capacity <= 10000 && (course.type !== 'ONE_ON_ONE' || capacity === 1), '請確認場次容量。')
  const roomId = body.room_id ? text(body.room_id) : null
  if (roomId) {
    const room = row('rooms', roomId)
    assert(room.active !== false && room.capacity >= capacity, '教室不存在、已停用或容量不足。')
  }
  const weekdays = Array.isArray(body.weekdays) ? [...new Set((body.weekdays as number[]).map(Number))].sort((a, b) => a - b) : []
  assert(weekdays.length >= 1 && weekdays.every(d => Number.isInteger(d) && d >= 0 && d <= 6), '請至少選擇一個有效星期。')
  const startMinute = Number(body.start_minute)
  const duration = Number(body.duration_minutes)
  assert(Number.isInteger(startMinute) && startMinute >= 0 && startMinute <= 1439 && Number.isInteger(duration) && duration >= 1 && duration <= 1440, '時間或時長無效。')
  const startDate = text(body.start_date)
  const endDate = text(body.end_date)
  assert(/^\d{4}-\d{2}-\d{2}$/.test(startDate) && /^\d{4}-\d{2}-\d{2}$/.test(endDate), '日期格式須為 YYYY-MM-DD。')
  const [sy, sm, sd] = startDate.split('-').map(Number)
  const [ey, em, ed] = endDate.split('-').map(Number)
  const startUtcMs = Date.UTC(sy, sm - 1, sd)
  const endUtcMs = Date.UTC(ey, em - 1, ed)
  const diffDays = Math.round((endUtcMs - startUtcMs) / DAY)
  assert(diffDays >= 0 && diffDays <= 180, '日期區間須在 0 至 180 天內。')
  const resolved = cancellationSettings({ ...body, capacity }, course)
  const weekdaySet = new Set(weekdays)
  const valid: { date: string; starts_at: string; ends_at: string }[] = []
  const conflicts: { date: string; starts_at: string; ends_at: string; reason: string }[] = []
  const timeOffs = only('time-offs', 'teacher_id', body.scheduled_teacher_id).filter(item => item.active !== false)
  const slots = only('availability', 'teacher_id', body.scheduled_teacher_id).filter(item => item.active !== false)
  const teacherSessions = only('sessions', 'actual_teacher_id', body.scheduled_teacher_id).filter(item => item.status !== 'CANCELLED')
  const roomSessions = roomId ? table('sessions').filter(item => item.room_id === roomId && item.status !== 'CANCELLED') : []
  const nowMs = Date.now()
  const endMinute = startMinute + duration
  let total = 0
  for (let ms = startUtcMs; ms <= endUtcMs; ms += DAY) {
    const dt = new Date(ms)
    const wd = dt.getUTCDay()
    if (!weekdaySet.has(wd)) continue
    total++
    assert(total <= 60, '單次最多建立 60 筆場次。')
    const startsMs = ms - TAIPEI_OFFSET_MS + startMinute * 60000
    const endsMs = startsMs + duration * 60000
    const dateStr = dt.toISOString().slice(0, 10)
    const startsAt = new Date(startsMs).toISOString()
    const endsAt = new Date(endsMs).toISOString()
    const overlap = (item: Row) => startsMs < date(item.ends_at) && date(item.starts_at) < endsMs
    let reason: string | null = null
    if (startsMs <= nowMs) reason = 'PAST_SESSION'
    else if (timeOffs.some(overlap)) reason = 'TIME_OFF'
    else if (slots.length > 0 && !slots.some(slot => slot.weekday === wd && startMinute >= slot.start_minute && endMinute <= slot.end_minute)) reason = 'UNAVAILABLE'
    else if (teacherSessions.some(overlap)) reason = 'TEACHER_CONFLICT'
    else if (roomSessions.some(overlap)) reason = 'ROOM_CONFLICT'
    if (reason) conflicts.push({ date: dateStr, starts_at: startsAt, ends_at: endsAt, reason })
    else valid.push({ date: dateStr, starts_at: startsAt, ends_at: endsAt })
  }
  const windowPolicy = demoWindowPolicy(body, row('courses',body.course_id))
  return { uniqueWeekdays: weekdays, roomId, resolved, windowPolicy, total_candidates: total, valid, conflicts }
}
read('/admin/session-series', admin, () => table('session-series').map(item => {
  const course = table('courses').find(c => c.id === item.course_id)
  const t = table('teachers').find(x => x.id === item.scheduled_teacher_id)
  const r = item.room_id ? table('rooms').find(x => x.id === item.room_id) : undefined
  const linked = only('sessions', 'series_id', item.id)
  return {
    ...item,
    course_name: text(course?.name),
    teacher_name: text(t?.name),
    room_name: r ? text(r.name) : null,
    total_sessions: linked.length,
    active_sessions: linked.filter(s => isSessionOpen(s.status) && date(s.starts_at) > Date.now()).length,
  }
}))
post('/admin/session-series/preview', admin, ({ body }) => {
  const { total_candidates, valid, conflicts } = evaluateDemoSeries(body)
  return { total_candidates, valid, conflicts }
})
post('/admin/session-series', admin, ({ body }) => {
  const { uniqueWeekdays, roomId, resolved, windowPolicy, valid, conflicts } = evaluateDemoSeries(body)
  const policy = body.conflict_policy ?? 'SKIP'
  if (policy === 'FAIL' && conflicts.length > 0) conflict(conflicts[0].reason)
  if (valid.length === 0) conflict(conflicts[0]?.reason ?? 'NO_VALID_SESSIONS')
  const createdSeries = insert('session-series', {
    course_id: body.course_id,
    scheduled_teacher_id: body.scheduled_teacher_id,
    room_id: roomId,
    capacity: Number(body.capacity),
    points_cost_override: body.points_cost_override ?? null,
    cancel_hours: body.cancel_hours ?? 12,
    ...windowPolicy,
    weekdays: uniqueWeekdays,
    start_minute: Number(body.start_minute),
    duration_minutes: Number(body.duration_minutes),
    start_date: body.start_date,
    end_date: body.end_date,
    active: true,
    ...resolved,
  })
  const created_ids: string[] = []
  for (const item of valid) {
    const s = insert('sessions', {
      ...demoWindow({ ...windowPolicy, starts_at:item.starts_at }),
      series_id: createdSeries.id,
      course_id: body.course_id,
      scheduled_teacher_id: body.scheduled_teacher_id,
      actual_teacher_id: body.scheduled_teacher_id,
      room_id: roomId,
      starts_at: item.starts_at,
      ends_at: item.ends_at,
      capacity: Number(body.capacity),
      points_cost_override: body.points_cost_override ?? null,
      cancel_hours: body.cancel_hours ?? 12,
      status: 'PUBLISHED',
      ...resolved,
    })
    created_ids.push(s.id)
  }
  return {
    series: createdSeries,
    created_count: created_ids.length,
    created_ids,
    skipped: conflicts.map(({ date: d, reason }) => ({ date: d, reason })),
  }
})
post('/admin/session-series/:id/cancel-future', admin, ({ args, body }) => {
  assert(text(body.reason).trim(), '請填寫停課原因。')
  const item = row('session-series', args[0])
  item.active = false
  const future = only('sessions', 'series_id', item.id)
    .filter(s => isSessionOpen(s.status) && date(s.starts_at) > Date.now())
    .sort((a, b) => date(a.starts_at) - date(b.starts_at))
  const cancelled_ids: string[] = []
  for (const s of future) {
    if (cancelSession(s, true)) cancelled_ids.push(s.id)
  }
  return { series_id: item.id, cancelled_count: cancelled_ids.length, cancelled_ids }
})

read('/admin/cards', admin, () => table('cards'))
read('/admin/cards/:id/ledger', admin, ({ args }) => {
  row('cards', args[0])
  return only('ledger', 'card_id', args[0]).slice().sort((a, b) => Number(a.sequence_no) - Number(b.sequence_no))
})
post('/admin/users/:id/roles', admin, ({ args, body, actor }) => {
  const target = row('accounts', args[0])
  if (target.status === 'ARCHIVED') return missing()
  const own: readonly string[] = actor!.roles
  const requested = body.roles
  assert(Array.isArray(requested) && requested.length && requested.every(role => roleCodes.includes(role)) && text(body.reason).trim(), '請填寫角色與原因。')
  if (!own.includes('ADMIN') && (target.roles.includes('ADMIN') || requested.includes('ADMIN'))) return forbidden()
  if (!own.includes('ADMIN') && !own.includes('SYSTEM_ADMIN') && (target.roles.includes('SYSTEM_ADMIN') || requested.includes('SYSTEM_ADMIN'))) return forbidden()
  const roles = new Set<string>([...requested, ...target.roles.filter((role: string) => role === 'TEACHER' || role === 'STUDENT')])
  if (target.id === actor!.id && !managementRoles.some(role => roles.has(role))) conflict('自身帳號須保留管理角色。')
  if ((roles.has('TEACHER') && !target.teacher_id) || (roles.has('STUDENT') && !target.student_id)) conflict('帳號缺少對應的師生資料。')
  target.roles = [...roles]
  return { id: target.id, roles: target.roles }
})
post('/admin/bank/:id/unallocated-refund', admin, ({ args, body, actor }) => {
  const entry = row('bank', args[0])
  if (entry.matched_order_id || entry.unallocated_refund_request_id) conflict('此筆銀行入帳已處理。')
  assert(text(body.reason).trim(), '請填寫原因。')
  const pupil = row('students', body.student_id)
  const order = body.order_id ? row('orders', body.order_id) : null
  if (order && order.student_id !== pupil.id) conflict('關聯訂單與學員不一致。')
  const pending = order && ['PENDING_PAYMENT', 'PENDING_REVIEW'].includes(order.status)
  const disposition = body.disposition ?? (!order ? 'UNRELATED_RECEIPT' : pending ? 'CANCEL_ORDER_AND_REFUND' : 'REFUND_EXCESS_ONLY')
  if (!['CANCEL_ORDER_AND_REFUND', 'REFUND_EXCESS_ONLY', 'UNRELATED_RECEIPT'].includes(text(disposition)) || (disposition === 'UNRELATED_RECEIPT') !== !order) conflict('退款處置模式與關聯訂單不符。')
  if (disposition === 'CANCEL_ORDER_AND_REFUND') {
    if (!order || !pending) return conflict('訂單已無法取消。')
    cancelDemoOrder(order, true, true)
    order.needs_refund_review = false
  }
  const req = insert('refund-requests', { kind: 'UNALLOCATED_BANK', bank_entry_id: entry.id, bank_reference: entry.reference,
    student_id: pupil.id, disposition, order_id: body.order_id ?? null, card_id: null, payment_id: null,
    points: '0', amount_minor: entry.amount_minor, status: 'APPROVED', reason: body.reason, requested_by: actor!.id })
  entry.status = 'UNALLOCATED_REFUND'
  entry.unallocated_refund_request_id = req.id
  journal('UNALLOCATED_BANK_IN', req.id, 'BANK', 'REFUND_PAYABLE', minor(req.amount_minor))
  return req
})
read('/admin/refunds', admin, () => table('refund-requests').map(r => {
  const stu = table('students').find(s => s.id === r.student_id)
  return { ...r, student_name: text(stu?.name), email: text(stu?.email) }
}))
post('/admin/cards/:id/refund', admin, ({ args, body, actor }) => {
  assert(text(body.reason).trim(), '請填寫退款原因。')
  const card = row('cards', args[0])
  if (!['ACTIVE', 'PENDING_ACTIVATION', 'UNACTIVATED'].includes(card.status)) conflict('課卡狀態不允許退款。')
  const balance = minor(card.balance_points)
  const pts = body.points ? minor(body.points) : balance
  if (pts <= 0n || pts > balance) conflict('退款點數超過可用餘額。')
  const val = allocate(minor(card.available_value_minor), pts, balance)
  const payment = card.root_payment_id ? row('payments', card.root_payment_id) : table('payments').find(item => item.order_id && item.order_id === card.order_item_id)
  if (!payment) return missing()
  const used = only('refund-requests','payment_id',payment.id).filter(item => ['APPROVED','PAID'].includes(item.status)).reduce((sum,item) => sum + minor(item.amount_minor), 0n)
  if (val <= 0n || used + val > minor(payment.amount_minor)) conflict('退款金額超過原付款可退上限。')
  const entry = ledger(card, 'REFUND_DEBIT', -pts, 0n, -val, 0n, body.reason)
  const req = insert('refund-requests', {
    id: entry.id, kind: 'CARD_REFUND', order_id: payment.order_id ?? null, payment_id: payment.id, card_id: card.id, student_id: card.student_id,
    points: pts.toString(), amount_minor: val.toString(), status: 'APPROVED',
    reason: text(body.reason).trim(), requested_by: actor!.id, payment_method: null, reference: null, paid_at: null,
  })
  journal('REFUND_APPROVE', req.id, 'AVAILABLE', 'REFUND_PAYABLE', val)
  return req
})
post('/admin/refunds/:id/pay', admin, ({ args, body }) => {
  assert(text(body.reason).trim() && text(body.reference).trim(), '請填寫參考號與原因。')
  const method = text(body.method)
  assert(method === 'CASH' || method === 'BANK', '退款方式須為 CASH 或 BANK。')
  const req = row('refund-requests', args[0])
  if (req.kind === 'UNALLOCATED_BANK' && method !== 'BANK') conflict('未歸屬入帳以銀行方式退款。')
  if (req.status !== 'APPROVED') conflict('此退款申請已結清。')
  req.status = 'PAID'
  req.payment_method = method
  req.reference = text(body.reference).trim()
  req.paid_at = clock()
  journal('REFUND_PAID', req.id, 'REFUND_PAYABLE', method, minor(req.amount_minor))
  return req
})
post('/admin/cards/:id/convert-to-general', admin, ({ args, body, actor }) => {
  assert(text(body.reason).trim(), '請填寫轉換原因。')
  const validDays = Number(body.valid_days)
  assert(Number.isInteger(validDays) && validDays >= 1 && validDays <= 730, '有效天數須為 1 至 730。')
  const src = row('cards', args[0])
  const cat = text(src.plan_snapshot?.category)
  if (!(cat.startsWith('__COHORT__:') || cat.startsWith('__SPECIAL__:')) || src.status !== 'ACTIVE' || minor(src.balance_points) <= 0n || minor(src.reserved_points) !== 0n) {
    conflict('此課卡不符合專屬卡轉通用條件。')
  }
  const transferId = uuid()
  const pts = minor(src.balance_points)
  const val = minor(src.available_value_minor)
  const dst = insert('cards', {
    student_id: src.student_id, origin_transfer_id: transferId, root_payment_id: src.root_payment_id ?? null,
    plan_snapshot: { name: '專屬卡轉通用', plan_kind: 'GENERAL', category: null, activation_mode: 'ON_PURCHASE', valid_days: validDays, converted_from: src.id },
    status: 'ACTIVE', balance_points: '0', reserved_points: '0', available_value_minor: '0', reserved_value_minor: '0',
    original_points: pts.toString(), paid_amount_minor: val.toString(), valid_from: clock(), activate_by: null, expires_at: offset(validDays),
  })
  ledger(src, 'ROLLOVER_OUT', -pts, 0n, -val, 0n, body.reason, undefined, transferId)
  ledger(dst, 'ROLLOVER_IN', pts, 0n, val, 0n, body.reason, undefined, transferId)
  src.status = 'ROLLED_OVER'
  insert('card-transfers', {
    id: transferId, transfer_group_id: transferId, kind: 'ROLLOVER',
    from_card_id: src.id, to_card_id: dst.id, from_student_id: src.student_id, to_student_id: src.student_id,
    points: pts.toString(), amount_minor: val.toString(), actor_id: actor!.id, reason: text(body.reason).trim(),
  })
  return { transfer_id: transferId, from_card_id: src.id, to_card_id: dst.id, card_id: dst.id, points: pts.toString(), amount_minor: val.toString() }
})
read('/admin/cards/transfers', admin, () => table('card-transfers'))
function transferReason(value: unknown) {
  const trimmed = text(value).trim()
  assert(trimmed.length >= 1 && trimmed.length <= 240, '操作原因須為 1 至 240 字元。')
  return trimmed
}
post('/admin/cards/rollover', admin, ({ actor, body }) => {
  const reason = transferReason(body.reason)
  const fromCard = row('cards', body.from_card_id)
  const toCard = row('cards', body.to_card_id)
  if (fromCard.id === toCard.id) conflict('來源課卡與目標課卡不可為同一張卡。')
  if (fromCard.student_id !== toCard.student_id) conflict('續購結轉僅限同一學員名下課卡。')
  if (fromCard.status !== 'ACTIVE' || !fromCard.expires_at || date(fromCard.expires_at) <= Date.now()) conflict('來源課卡須為有效且未到期。')
  if (toCard.status !== 'ACTIVE' || !toCard.expires_at || date(toCard.expires_at) <= Date.now()) conflict('目標課卡須為有效且未到期。')
  if (minor(fromCard.reserved_points) !== 0n) conflict('尚有待核銷預約無法整卡結轉。')
  const pts = minor(fromCard.balance_points)
  if (pts <= 0n) conflict('來源課卡無可用點數。')
  const funded = (card: Row) => !!(card.root_payment_id || card.order_item_id || card.has_payment_source)
  if (funded(fromCard) !== funded(toCard)) throw new DemoError(409, 'MIXED_REFUND_SOURCE')
  const val = minor(fromCard.available_value_minor)
  const transferId = uuid()
  ledger(fromCard, 'ROLLOVER_OUT', -pts, 0n, -val, 0n, reason, undefined, transferId)
  ledger(toCard, 'ROLLOVER_IN', pts, 0n, val, 0n, reason, undefined, transferId)
  fromCard.status = 'ROLLED_OVER'
  insert('card-transfers', {
    id: transferId, transfer_group_id: transferId, kind: 'ROLLOVER',
    from_card_id: fromCard.id, to_card_id: toCard.id,
    from_student_id: fromCard.student_id, to_student_id: toCard.student_id,
    points: pts.toString(), amount_minor: val.toString(),
    actor_id: actor!.id, reason,
  })
  return { transfer_id: transferId, from_card_id: fromCard.id, to_card_id: toCard.id, points: pts.toString(), amount_minor: val.toString() }
})
post('/admin/cards/transfer', admin, ({ actor, body }) => {
  const reason = transferReason(body.reason)
  assert(typeof body.points === 'string' && /^[1-9]\d{0,17}$/.test(body.points), '轉讓點數須為正整數字串。')
  const pts = minor(body.points)
  const fromCard = row('cards', body.from_card_id)
  const toStudent = row('students', body.to_student_id)
  if (toStudent.status !== 'ACTIVE') return missing()
  if (fromCard.student_id === toStudent.id) conflict('受讓學員不可為原持卡人。')
  if (fromCard.status !== 'ACTIVE' || !fromCard.expires_at || date(fromCard.expires_at) <= Date.now()) conflict('來源課卡須為有效且未到期。')
  const balance = minor(fromCard.balance_points)
  if (pts > balance) throw new DemoError(409, 'INSUFFICIENT_POINTS', '轉讓點數超過可用餘額。')
  const val = allocate(minor(fromCard.available_value_minor), pts, balance)
  const transferId = uuid()
  const toCard = insert('cards', {
    student_id: toStudent.id,
    order_item_id: null,
    origin_transfer_id: transferId,
    has_payment_source: !!(fromCard.root_payment_id || fromCard.order_item_id || fromCard.has_payment_source),
    plan_snapshot: { ...structuredClone(fromCard.plan_snapshot), transferred_from: fromCard.id },
    status: 'ACTIVE',
    balance_points: '0', reserved_points: '0', available_value_minor: '0', reserved_value_minor: '0',
    original_points: pts.toString(),
    paid_amount_minor: val.toString(),
    valid_from: fromCard.valid_from,
    activate_by: null,
    expires_at: fromCard.expires_at,
  })
  ledger(fromCard, 'TRANSFER_OUT', -pts, 0n, -val, 0n, reason, undefined, transferId)
  ledger(toCard, 'TRANSFER_IN', pts, 0n, val, 0n, reason, undefined, transferId)
  insert('card-transfers', {
    id: transferId, transfer_group_id: transferId, kind: 'TRANSFER',
    from_card_id: fromCard.id, to_card_id: toCard.id,
    from_student_id: fromCard.student_id, to_student_id: toStudent.id,
    points: pts.toString(), amount_minor: val.toString(),
    actor_id: actor!.id, reason,
  })
  return { transfer_id: transferId, from_card_id: fromCard.id, to_card_id: toCard.id, to_student_id: toStudent.id, points: pts.toString(), amount_minor: val.toString() }
})
post('/admin/cards/expire', admin, () => {
  for (const freeze of table('card-freezes').filter(item => item.status === 'ACTIVE' && date(item.planned_resume_at) <= Date.now())) resumeDemoCard(row('cards', freeze.card_id), 'SCHEDULED_AUTO_UNFREEZE', freeze.actor_id)
  let expired = 0
  for (const card of table('cards')) {
    if (!((card.status === 'ACTIVE' && date(card.expires_at) < Date.now()) || (card.status === 'UNACTIVATED' && date(card.activate_by) < Date.now()))) continue
    card.status = 'EXPIRED'
    card.held_points = card.balance_points
    card.held_minor = card.available_value_minor
    ledger(card, 'EXPIRE', -minor(card.balance_points), 0n, -minor(card.available_value_minor), 0n)
    journal('EXPIRY', card.id, 'AVAILABLE', 'EXPIRY_HOLD', minor(card.held_minor))
    expired++
  }
  return { expired }
})
post('/admin/cards/:id/extend', admin, ({ args, body }) => {
  const card = row('cards', args[0])
  assert(date(body.expires_at) > Date.now() && (!card.expires_at || date(body.expires_at) > date(card.expires_at)), '請選擇比原期限更晚的日期。')
  if (card.status === 'EXPIRED' && body.restore === true) {
    const value = minor(card.held_minor ?? '0')
    ledger(card, 'RESTORE', minor(card.held_points ?? '0'), 0n, value, 0n, body.reason)
    journal('RESTORE', card.id, 'EXPIRY_HOLD', 'AVAILABLE', value)
    card.held_points = card.held_minor = '0'
  }
  card.status = 'ACTIVE'
  card.valid_from ??= clock()
  card.expires_at = body.expires_at
  return card
})
post('/admin/cards/:id/adjustments', admin, ({ args, body }) => {
  const card = row('cards', args[0])
  const delta = minor(body.points)
  const balance = minor(card.balance_points)
  if (card.status !== 'ACTIVE' || date(card.expires_at) < Date.now() || !delta || balance + delta < 0n) conflict('課卡狀態或可用點數不符。')
  const value = delta < 0n ? -allocate(minor(card.available_value_minor), -delta, balance) : 0n
  if (value < 0n) journal('ADJUST', card.id, 'AVAILABLE', 'ADJUSTMENT', -value)
  return ledger(card, 'ADJUSTMENT', delta, 0n, value, 0n, body.reason)
})
post('/admin/ledger/:id/reverse', admin, ({ args, body }) => {
  const entry = row('ledger', args[0])
  const card = row('cards', entry.card_id)
  if (card.status !== 'ACTIVE' || entry.event_type !== 'ADJUSTMENT' || only('ledger', 'card_id', card.id)[0]?.id !== entry.id) conflict('只可沖正有效課卡最後一筆人工調整。')
  const valDelta = -minor(entry.available_value_delta_minor)
  if (valDelta > 0n) journal('ADJUST_REVERSAL', card.id, 'ADJUSTMENT', 'AVAILABLE', valDelta)
  return ledger(card, 'REVERSAL', -minor(entry.available_points_delta), 0n, valDelta, 0n, body.reason, entry.id)
})


function sessionBookings(id: string) {
  return only('bookings', 'session_id', id).filter(item => ['CONFIRMED','ATTENDED','NO_SHOW'].includes(item.status))
}
function substituteCandidates(session:Row) {
  const links = only('teacher-courses','course_id',session.course_id).filter(link => link.active !== false)
  return table('teachers').filter(t => t.id !== session.actual_teacher_id && t.active !== false &&
    row('accounts',t.user_id).status === 'ACTIVE' && (!links.length || links.some(link => link.teacher_id === t.id))
    && demoTeacherFree(t,date(session.starts_at),date(session.ends_at)))
    .map(t => ({id:t.id,name:t.name,specialties:t.specialties,...rosterIdentity(t)}))
}
function requestList(tid?:string) {
  const name = (id:string) => id ? row('teachers',id).name : null
  return table('substitutes').filter(q => !tid || [q.requester_teacher_id,q.proposed_teacher_id].includes(tid)).map(q => {
    const session = row('sessions',q.session_id)
    return {...q, course_name:sessionInfo(session).name, session_starts_at:session.starts_at, session_ends_at:session.ends_at,
      requester_teacher_name:name(q.requester_teacher_id), proposed_teacher_name:name(q.proposed_teacher_id),
      assigned_teacher_name:name(q.assigned_teacher_id), room_name:sessionInfo(session).room_name}
  })
}
const mine = '/teachers/me/substitute-requests'
read('/teachers/me/sessions/:id/substitute-candidates',te,ctx =>
  substituteCandidates(belongs(row('sessions',ctx.args[0]),'actual_teacher_id',teacher(ctx))))
read(mine,te,ctx => requestList(teacher(ctx)))
post(mine,te,ctx => {
  const session = belongs(row('sessions',ctx.body.session_id),'actual_teacher_id',teacher(ctx))
  if (sessionBookings(session.id).some(b => b.attendance_status)) throw new DemoError(409,'SESSION_HAS_ATTENDANCE')
  const proposed = ctx.body.proposed_teacher_id
  const reason = text(ctx.body.reason).trim()
  assert(reason && reason.length <= 500,'請填寫申請事由')
  if (!sessionOpen(session)) conflict('僅限尚未開始的場次')
  if (only('substitutes','session_id',session.id).some(q => q.status === 'PENDING')) throw new DemoError(409,'SUBSTITUTE_REQUEST_EXISTS')
  if (proposed && !substituteCandidates(session).some(t => t.id === proposed)) throw new DemoError(409,'TEACHER_CONFLICT')
  return insert('substitutes',{session_id:session.id,reason,proposed_teacher_id:proposed,requester_teacher_id:teacher(ctx),status:'PENDING'})
})
on('DELETE',mine + '/:id',te,ctx => {
  const q = belongs(row('substitutes',ctx.args[0]),'requester_teacher_id',teacher(ctx))
  if (q.status !== 'PENDING') conflict('申請已處理')
  return Object.assign(q,{status:'CANCELLED'})
})
read('/admin/substitute-requests',admin,() => requestList())
post('/admin/substitute-requests/:id/review',admin,({args,body}) => {
  const q = row('substitutes',args[0])
  const session = row('sessions',q.session_id)
  if (q.status !== 'PENDING') conflict('申請已處理')
  const approve = body.decision === 'APPROVE'
  assert(approve || body.decision === 'REJECT','請選擇審核結果')
  if (approve) {
    const target = body.assigned_teacher_id || q.proposed_teacher_id
    if (sessionBookings(session.id).some(b => b.attendance_status)) throw new DemoError(409,'SESSION_HAS_ATTENDANCE')
    if (!sessionOpen(session) || session.actual_teacher_id !== q.requester_teacher_id ||
      !substituteCandidates(session).some(t => t.id === target)) throw new DemoError(409,'TEACHER_CONFLICT')
    session.actual_teacher_id = q.assigned_teacher_id = target
  }
  return Object.assign(q,{status:approve ? 'APPROVED' : 'REJECTED',review_note:body.review_note,reviewed_at:clock()})
})
read('/teachers/me/schedule', te, ctx => table('sessions').filter(item => [item.scheduled_teacher_id, item.actual_teacher_id].includes(teacher(ctx))).map(sessionInfo))
read('/teachers/me/sessions/:id/students', te, ctx => {
  const session = belongs(row('sessions', ctx.args[0]), 'actual_teacher_id', teacher(ctx))
  return demoRoster(session)
})
read('/admin/sessions/:id/students', admin, ({ args }) => {
  const session = row('sessions', args[0])
  return demoRoster(session)
})
function demoRoster(session: Row) {
  return sessionBookings(session.id).map(item => {
    const pupil = row('students', item.student_id)
    return { ...rosterIdentity(pupil), booking_id: item.id, name: pupil.name, member_no: pupil.member_no, health_note: pupil.health_note,
      is_first_visit: !only('bookings', 'student_id', pupil.id).some(previous => previous.status === 'ATTENDED' && date(previous.starts_at) < date(session.starts_at) && row('sessions', previous.session_id).status === 'COMPLETED'),
      status: session.status === 'COMPLETED' ? item.status : item.attendance_status ?? null }
  })
}
function recordDemoAttendance(session: Row, records: { booking_id: string; status: string }[]) {
  if (!isSessionOpen(session.status) || date(session.starts_at) > Date.now()) conflict('開課後且完課前才能點名。')
  assert(Array.isArray(records) && records.length, '請選擇點名清單。')
  for (const item of records) {
    const booking = belongs(row('bookings', item.booking_id), 'session_id', session.id)
    if (booking.status !== 'CONFIRMED') conflict('這位學生已點名。')
    assert(['ATTENDED', 'NO_SHOW'].includes(item.status), '點名狀態無效。')
    booking.attendance_status = item.status
  }
  return { count: records.length }
}
post('/teachers/me/sessions/:id/attendance', te, ctx =>
  recordDemoAttendance(belongs(row('sessions', ctx.args[0]), 'actual_teacher_id', teacher(ctx)), ctx.body.records as { booking_id: string; status: string }[]),
)
post('/admin/sessions/:id/attendance', admin, ctx =>
  recordDemoAttendance(row('sessions', ctx.args[0]), ctx.body.records as { booking_id: string; status: string }[]),
)
function computeDemoSessionPay(rule: Row | Data | undefined, params: { people: number; attended_count?: number; minutes: number; points: bigint; revenue: bigint }) {
  if (!rule) return { computed_minor: 0n, min_guarantee_minor: 0n, guarantee_mode: 'IF_ATTENDED', guarantee_applied: false, final_amount_minor: 0n }
  const { people, minutes, points, revenue } = params
  const rate = minor(rule.rate_minor ?? '0')
  const extra = minor(rule.extra_minor ?? '0')
  const thresholdPoints = minor(rule.threshold_points ?? '0')
  const minGuarantee = minor(rule.min_guarantee_minor ?? '0')
  const guaranteeMode = text(rule.guarantee_mode || 'IF_ATTENDED')
  const tiers = (rule.tiers ?? []) as { min_people?: number; min_points?: string; amount_minor: string }[]
  let computed = rate
  switch (rule.rule_type) {
    case 'PER_SESSION': computed = rate; break
    case 'HOURLY': computed = rate * BigInt(minutes) / 60n; break
    case 'PER_POINT': computed = rate * points / 100n; break
    case 'BASE_PLUS_HEAD': computed = rate + BigInt(Math.max(0, people - Number(rule.threshold ?? 0))) * extra; break
    case 'BASE_PLUS_POINT': {
      const excess = points > thresholdPoints ? points - thresholdPoints : 0n
      computed = rate + (excess * extra) / 100n
      break
    }
    case 'REVENUE_SHARE': computed = revenue * BigInt(Number(rule.share_bps ?? 0)) / 10000n; break
    case 'ATTENDANCE_TIER': {
      const sorted = [...tiers].sort((a, b) => Number(b.min_people ?? 0) - Number(a.min_people ?? 0))
      computed = minor(sorted.find(tier => Number(tier.min_people ?? 0) <= people)?.amount_minor ?? '0')
      break
    }
    case 'POINT_TIER': {
      const sorted = [...tiers].sort((a, b) => {
        const diff = minor(b.min_points ?? '0') - minor(a.min_points ?? '0')
        return diff > 0n ? 1 : diff < 0n ? -1 : 0
      })
      computed = minor(sorted.find(tier => points >= minor(tier.min_points ?? '0'))?.amount_minor ?? '0')
      break
    }
    default: computed = 0n
  }
  const raw = people > 0 ? computed : 0n
  let finalAmount = raw
  let guaranteeApplied = false
  if (minGuarantee > 0n) {
    const eligible = guaranteeMode === 'ALWAYS_IF_COMPLETED' || (params.attended_count ?? people) > 0
    if (eligible && raw < minGuarantee) {
      finalAmount = minGuarantee
      guaranteeApplied = true
    }
  }
  return { computed_minor: raw, min_guarantee_minor: minGuarantee, guarantee_mode: guaranteeMode, guarantee_applied: guaranteeApplied, final_amount_minor: finalAmount }
}
post('/admin/pay-rules/simulate', admin, ({ body }) => {
  const people = Number(body.people)
  const duration = Number(body.duration_minutes)
  assert(Number.isInteger(people) && people >= 0 && Number.isInteger(duration) && duration >= 1 && duration <= 1440, '模擬參數格式不正確。')
  const totalPoints = BigInt(people) * minor(body.unit_points)
  const revenue = BigInt(people) * minor(body.unit_value_minor)
  const attended_count = Number(body.attended_count ?? people)
  assert(Number.isInteger(attended_count) && attended_count >= 0 && attended_count <= people, '實際出席人數不正確')
  const calc = computeDemoSessionPay(body, { people, attended_count, minutes: duration, points: totalPoints, revenue })
  return {
    people, attended_count, payable_count:people,
    total_points: totalPoints.toString(),
    revenue_minor: revenue.toString(),
    computed_minor: calc.computed_minor.toString(),
    min_guarantee_minor: calc.min_guarantee_minor.toString(),
    guarantee_applied: calc.guarantee_applied,
    final_amount_minor: calc.final_amount_minor.toString(),
  }
})
function completeDemoSession(session: Row) {
  const bookings = sessionBookings(session.id)
  if (!isSessionOpen(session.status) || date(session.ends_at) > Date.now() || bookings.some(item => item.status === 'CONFIRMED' && !item.attendance_status)) conflict('請於下課並完成點名後再確認。')
  for (const item of bookings) if (item.attendance_status) item.status = item.attendance_status
  const course = row('courses', session.course_id)
  const candidates = only('pay-rules', 'teacher_id', session.actual_teacher_id).filter(item => item.active && item.rule_type !== 'BASE_SALARY')
  const rule = candidates.find(item => item.course_id === course.id) ?? candidates.find(item => !item.course_id && item.category === course.category) ??
    candidates.find(item => !item.course_id && !item.category)
  const paid = bookings.filter(item => item.status === 'ATTENDED' || rule?.pay_no_show)
  const minutes = Math.round((date(session.ends_at) - date(session.starts_at)) / 60000)
  const points = paid.reduce((sum, item) => sum + minor(item.points_charged), 0n)
  const revenue = paid.reduce((sum, item) => sum + minor(item.value_charged_minor), 0n)
  const attended = bookings.filter(item => item.status === 'ATTENDED').length
  const calc = computeDemoSessionPay(rule, { people: paid.length, attended_count:attended, minutes, points, revenue })
  for (const booking of bookings) settleBooking(booking, false)
  session.status = 'COMPLETED'
  return insert('estimates', { session_id: session.id, starts_at: session.starts_at, teacher_id: session.actual_teacher_id,
    minutes, people: paid.length, points: points.toString(), revenue_minor: revenue.toString(), amount_minor: calc.final_amount_minor.toString(),
    rule_snapshot: {
      ...(structuredClone(rule ?? {}) as Record<string, unknown>),
      attended, attended_count:attended, payable_count:paid.length,
      no_show: bookings.filter(item => item.status === 'NO_SHOW').length,
      computed_minor: calc.computed_minor.toString(),
      min_guarantee_minor: calc.min_guarantee_minor.toString(),
      guarantee_mode: calc.guarantee_mode,
      guarantee_applied: calc.guarantee_applied,
    } })
}
post('/teachers/me/sessions/:id/complete', te, ctx => completeDemoSession(belongs(row('sessions', ctx.args[0]), 'actual_teacher_id', teacher(ctx))))
post('/admin/sessions/:id/complete', admin, ctx => completeDemoSession(row('sessions', ctx.args[0])))
read('/teachers/me/payroll/estimate', te, ctx => only('estimates', 'teacher_id', teacher(ctx)).filter(item => period(item.starts_at) === period()))
read('/teachers/me/payroll/statements', te, ctx => only('payroll-statements', 'teacher_id', teacher(ctx)).filter(item => ['CONFIRMED','PAID'].includes(item.status)))
read('/teachers/me/payroll/statements/:id', te, ctx => {
  const statement = belongs(row('payroll-statements', ctx.args[0]), 'teacher_id', teacher(ctx))
  return ['CONFIRMED','PAID'].includes(statement.status) ? statement : forbidden()
})

read('/admin/payroll-runs', admin, () => table('payroll-runs'))
read('/admin/payroll-runs/:id', admin, ({ args }) => only('payroll-statements', 'run_id', row('payroll-runs', args[0]).id))
read('/admin/payroll-statements/:id', admin, ({ args }) => row('payroll-statements', args[0]))
post('/admin/payroll-runs', admin, ({ body }) => {
  const start = text(body.period_start)
  assert(/^\d{4}-\d{2}-01$/.test(start) && nextMonth(start) === body.period_end, '請設定完整月份。')
  if (table('payroll-runs').some(item => item.period_start === start)) conflict('這個月份已有薪資週期。')
  return insert('payroll-runs', { period_start: start, period_end: body.period_end, status: 'DRAFT', revision: 0 })
})
function editableRun(id: string) {
  const run = row('payroll-runs', id)
  if (['CONFIRMED', 'PAID'].includes(run.status)) conflict('薪資週期已鎖定。')
  return run
}
const insideRun = (value: string, run: Row) => day(value) >= run.period_start && day(value) < run.period_end
post('/admin/payroll-runs/:id/adjustments', admin, ({ args, body }) => {
  const run = editableRun(args[0])
  row('teachers', body.teacher_id)
  assert(minor(body.amount_minor) !== 0n, '加減項金額不可為零。')
  run.status = 'DRAFT'
  return insert('payroll-adjustments', { ...body, run_id: run.id })
})
function payrollItems(run: Row, teacherId: string) {
  return [
    ...only('estimates', 'teacher_id', teacherId).filter(item => insideRun(item.starts_at, run)).map(item => ({ item_type: 'SESSION', source_id: item.session_id, amount_minor: item.amount_minor })),
    ...only('pay-rules', 'teacher_id', teacherId).filter(item => item.active && item.rule_type === 'BASE_SALARY' && (item.effective_from ?? '2000-01-01') <= run.period_start && (!item.effective_until || item.effective_until > run.period_start)).map(item => ({ item_type: 'BASE_SALARY', source_id: item.id, amount_minor: item.rate_minor })),
    ...only('payroll-adjustments', 'run_id', run.id).filter(item => item.teacher_id === teacherId).map(item => ({ item_type: 'ADJUSTMENT', source_id: item.id, amount_minor: item.amount_minor })),
  ]
}
post('/admin/payroll-runs/:id/calculate', admin, ({ args }) => {
  const run = editableRun(args[0])
  tables['payroll-statements'] = table('payroll-statements').filter(item => item.run_id !== run.id)
  run.revision++
  run.status = 'CALCULATED'
  for (const profile of table('teachers')) {
    const items = payrollItems(run, profile.id)
    if (profile.status !== 'ACTIVE' && !items.length) continue
    const net = items.reduce((sum, item) => sum + minor(item.amount_minor), 0n)
    insert('payroll-statements', { run_id: run.id, teacher_id: profile.id, revision: run.revision,
      net_minor: net.toString(), status: 'CALCULATED', period_start: run.period_start, period_end: run.period_end, items })
  }
  return only('payroll-statements', 'run_id', run.id)
})
post('/admin/payroll-runs/:id/confirm', admin, ({ args }) => {
  const run = editableRun(args[0])
  const statements = only('payroll-statements', 'run_id', run.id)
  if (run.status !== 'CALCULATED' || run.period_end > day() || table('sessions').some(item => isSessionOpen(item.status) && insideRun(item.starts_at, run)) ||
    statements.some(item => JSON.stringify(item.items) !== JSON.stringify(payrollItems(run, item.teacher_id)))) conflict('須結束整月並完成所有課程及試算後才可核定。')
  run.status = 'CONFIRMED'
  for (const item of statements) {
    item.status = 'CONFIRMED'
    const net = minor(item.net_minor)
    if (net > 0n) journal('SALARY', item.id, 'PAYROLL', 'PAYABLE', net)
  }
  return run
})
post('/admin/payroll-statements/:id/payments', admin, ({ args, body }) => {
  const item = row('payroll-statements', args[0])
  const run = row('payroll-runs', item.run_id)
  if (item.status !== 'CONFIRMED' || run.status !== 'CONFIRMED') conflict('薪資單未核定或已發放。')
  const reference = text(body.reference).trim()
  assert(reference, '請輸入付款參考號。')
  if (table('payroll-payments').some(payment => payment.reference === reference)) conflict('付款參考號已使用。')
  const payment = insert('payroll-payments', { statement_id: item.id, reference, note: body.note, amount_minor: item.net_minor, paid_at: clock() })
  item.status = 'PAID'
  if (only('payroll-statements', 'run_id', run.id).every(statement => statement.status === 'PAID')) run.status = 'PAID'
  journal('SALARY_PAID', item.id, 'PAYABLE', 'BANK', minor(item.net_minor))
  return payment
})

read('/ops/status', admin, () => ({
  node: 'github-pages-preview', epoch: '1',
  lease: { scope: 'demo', holder_node_id: 'github-pages-preview', epoch: '1', state: 'ACTIVE', lease_until: offset(1) },
}))
read('/admin/accounting/deferred-revenue', admin, () => table('cards').map(card => ({
  id: card.id, student_id: card.student_id, status: card.status, available_value_minor: card.available_value_minor,
  reserved_value_minor: card.reserved_value_minor, total_minor: (minor(card.available_value_minor) + minor(card.reserved_value_minor)).toString(),
})))
read('/admin/accounting/journals', admin, () => table('journals'))
read('/admin/audit-logs', admin, () => table('audit').slice(0,500))
read('/admin/reconciliation-runs', admin, () => table('reconciliation-runs'))
read('/admin/reconciliation-runs/:id', admin, ({ args }) => row('reconciliation-runs', args[0]))
post('/admin/reconciliation-runs', admin, healthRun)
read('/admin/accounting-periods', admin, () => table('accounting-periods'))
post('/admin/accounting-periods', admin, ({ body }) => {
  const start = text(body.period_start)
  assert(/^\d{4}-\d{2}-01$/.test(start), '請填寫月份首日。')
  if (table('accounting-periods').some(item => item.period_start === start)) conflict('這個會計期間已存在。')
  return insert('accounting-periods', { period_start: start, period_end: nextMonth(start), status: 'OPEN' })
})
read('/admin/accounting-periods/:id/precheck', admin, ({ args }) => demoPrecheck(row('accounting-periods', args[0])))
function demoPrecheck(p: Row) {
  const inPeriod = (iso: string) => { const d = day(iso); return d >= p.period_start && d < p.period_end }
  const elapsed = p.period_end <= day()
  const uncompleted_sessions = table('sessions').filter(s => inPeriod(s.starts_at) && date(s.starts_at) <= Date.now() && isSessionOpen(s.status)).length
  const unsettled_bookings = table('bookings').filter(b => b.status === 'CONFIRMED' && inPeriod(b.starts_at) && date(b.ends_at) <= Date.now()).length
  const missing_pay_snapshots = table('sessions').filter(s => inPeriod(s.starts_at) && s.status === 'COMPLETED' && !table('estimates').some(e => e.session_id === s.id)).length
  const hasRun = table('payroll-runs').some(r => r.period_start === p.period_start && r.period_end === p.period_end && ['CONFIRMED', 'PAID'].includes(r.status))
  const unconfirmed_payroll_runs = hasRun ? 0 : 1
  const pending_refunds = table('refund-requests').filter(r => r.status === 'APPROVED' && day(r.created_at) < p.period_end).length
  const latestRec = table('reconciliation-runs')[0]
  const result = latestRec?.result === 'PASS' ? 'PASS' : 'FAIL'
  const blockers: string[] = []
  const unmatched_bank_entries = table('bank').filter(item => item.tx_date >= p.period_start && item.tx_date < p.period_end && !item.matched_order_id && !item.unallocated_refund_request_id).length
  const needs_refund_review_orders = table('orders').filter(item => item.needs_refund_review && inPeriod(item.created_at)).length
  if (unmatched_bank_entries) blockers.push('unmatched_bank_entries')
  if (needs_refund_review_orders) blockers.push('needs_refund_review_orders')
  if (uncompleted_sessions > 0) blockers.push('uncompleted_sessions')
  if (unsettled_bookings > 0) blockers.push('unsettled_bookings')
  if (missing_pay_snapshots > 0) blockers.push('missing_pay_snapshots')
  if (unconfirmed_payroll_runs > 0) blockers.push('unconfirmed_payroll_runs')
  if (pending_refunds > 0) blockers.push('pending_refunds')
  if (result === 'FAIL') blockers.push('reconciliation_failed')
  if (!elapsed) blockers.push('period_pending')
  if (p.status !== 'OPEN') blockers.push('period_closed')
  return {
    status: p.status, elapsed, uncompleted_sessions, unsettled_bookings, missing_pay_snapshots,
    unconfirmed_payroll_runs, pending_refunds,
    unmatched_bank_entries, needs_refund_review_orders,
    summary: latestRec?.summary ?? {}, result, blockers, can_close: blockers.length === 0,
  }
}
post('/admin/accounting-periods/:id/close', admin, ({ args }) => {
  const item = row('accounting-periods', args[0])
  if (!demoPrecheck(item).can_close) conflict('仍有阻擋關帳項目，請重新執行預檢。')
  item.status = 'CLOSED'
  return item
})

const CHART_OF_ACCOUNTS: { account: string; name: string; category: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE'; normal_side: 'DEBIT' | 'CREDIT' }[] = [
  { account: 'CASH', name: '現金', category: 'ASSET', normal_side: 'DEBIT' },
  { account: 'BANK', name: '銀行存款', category: 'ASSET', normal_side: 'DEBIT' },
  { account: 'AVAILABLE', name: '預收課程款（可用）', category: 'LIABILITY', normal_side: 'CREDIT' },
  { account: 'RESERVED', name: '預收課程款（預約保留）', category: 'LIABILITY', normal_side: 'CREDIT' },
  { account: 'EXPIRY_HOLD', name: '逾期預收暫估負債', category: 'LIABILITY', normal_side: 'CREDIT' },
  { account: 'REFUND_PAYABLE', name: '應付退款', category: 'LIABILITY', normal_side: 'CREDIT' },
  { account: 'PAYABLE', name: '應付薪資', category: 'LIABILITY', normal_side: 'CREDIT' },
  { account: 'OPENING', name: '期初開帳結轉', category: 'EQUITY', normal_side: 'CREDIT' },
  { account: 'REVENUE', name: '課程認列收入', category: 'REVENUE', normal_side: 'CREDIT' },
  { account: 'ADJUSTMENT', name: '點數調整損益', category: 'REVENUE', normal_side: 'CREDIT' },
  { account: 'PAYROLL', name: '師資薪資費用', category: 'EXPENSE', normal_side: 'DEBIT' },
]
const accountMeta = (code: string) =>
  CHART_OF_ACCOUNTS.find(a => a.account === code) ?? { account: code, name: code, category: 'EQUITY' as const, normal_side: 'CREDIT' as const }
function erpRange(query: URLSearchParams) {
  const taipeiToday = day()
  const from = query.get('from') || taipeiToday.slice(0, 7) + '-01'
  const to = query.get('to') || taipeiToday
  assert(/^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to, '日期格式或起訖區間不正確。')
  return { from, to, taipeiToday }
}

read('/admin/erp/trial-balance', admin, ({ query }) => {
  const { from, to } = erpRange(query)
  const lines = table('journals').filter(j => text(j.posting_date) <= to)
  const map = new Map<string, { od: bigint; oc: bigint; pd: bigint; pc: bigint }>()
  for (const line of lines) {
    const acc = text(line.account)
    const entry = map.get(acc) ?? { od: 0n, oc: 0n, pd: 0n, pc: 0n }
    const dr = minor(line.debit_minor)
    const cr = minor(line.credit_minor)
    if (text(line.posting_date) < from) { entry.od += dr; entry.oc += cr }
    else { entry.pd += dr; entry.pc += cr }
    map.set(acc, entry)
  }
  const order = new Map(CHART_OF_ACCOUNTS.map((a, i) => [a.account, i]))
  const keys = [...map.keys()].sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99) || a.localeCompare(b))
  let totOD = 0n, totOC = 0n, totPD = 0n, totPC = 0n, totCD = 0n, totCC = 0n
  const accounts = keys.map(code => {
    const meta = accountMeta(code)
    const v = map.get(code)!
    const openNet = v.od - v.oc
    const openD = openNet > 0n ? openNet : 0n
    const openC = openNet < 0n ? -openNet : 0n
    const closeNet = (v.od + v.pd) - (v.oc + v.pc)
    const closeD = closeNet > 0n ? closeNet : 0n
    const closeC = closeNet < 0n ? -closeNet : 0n
    totOD += openD; totOC += openC; totPD += v.pd; totPC += v.pc; totCD += closeD; totCC += closeC
    return {
      ...meta,
      opening_debit_minor: openD.toString(),
      opening_credit_minor: openC.toString(),
      period_debit_minor: v.pd.toString(),
      period_credit_minor: v.pc.toString(),
      closing_debit_minor: closeD.toString(),
      closing_credit_minor: closeC.toString(),
    }
  })
  return {
    from, to, accounts,
    totals: {
      opening_debit_minor: totOD.toString(), opening_credit_minor: totOC.toString(),
      period_debit_minor: totPD.toString(), period_credit_minor: totPC.toString(),
      closing_debit_minor: totCD.toString(), closing_credit_minor: totCC.toString(),
    },
    balanced: totOD === totOC && totPD === totPC && totCD === totCC,
  }
})

read('/admin/erp/income-statement', admin, ({ query }) => {
  const { from, to } = erpRange(query)
  const inRange = (d: string) => d >= from && d <= to
  let attended = 0n, noShow = 0n, lateCancel = 0n, otherRev = 0n
  const basis = query.get('basis') ?? 'POSTING'
  assert(basis === 'POSTING' || basis === 'SERVICE', '未知損益口徑。')
  for (const line of basis === 'POSTING' ? table('journals') : []) {
    if (line.account !== 'REVENUE' || !inRange(text(line.posting_date))) continue
    const net = minor(line.credit_minor) - minor(line.debit_minor)
    if (line.kind === 'ATTENDED') attended += net
    else if (line.kind === 'NO_SHOW') noShow += net
    else if (line.kind === 'LATE_CANCEL') lateCancel += net
    else otherRev += net
  }
  if (basis === 'SERVICE') for (const booking of table('bookings')) {
    if (!inRange(day(row('sessions', booking.session_id).starts_at))) continue
    if (booking.status === 'ATTENDED') attended += minor(booking.value_charged_minor)
    if (booking.status === 'NO_SHOW') noShow += minor(booking.value_charged_minor)
    if (booking.status === 'LATE_CANCEL') lateCancel += minor(booking.value_charged_minor)
  }
  const recognized = attended + noShow + lateCancel + otherRev
  let sessionCost = 0n
  for (const est of table('estimates')) {
    const sess = table('sessions').find(s => s.id === est.session_id)
    if (sess?.status === 'COMPLETED' && inRange(day(est.starts_at))) sessionCost += minor(est.amount_minor)
  }
  let baseAndAdj = 0n, baseSalaryProrated = false
  for (const run of table('payroll-runs')) {
    if (!['CONFIRMED', 'PAID'].includes(run.status)) continue
    if (!(text(run.period_start) <= to && text(run.period_end) > from)) continue
    for (const st of only('payroll-statements', 'run_id', run.id)) {
      if (st.revision !== run.revision) continue
      for (const item of (st.items ?? []) as { item_type: string; amount_minor: string }[]) {
        const origin = date(run.period_start), end = date(run.period_end)
        if (item.item_type === 'ADJUSTMENT' && date(from) <= end - DAY && date(to) >= end - DAY) baseAndAdj += minor(item.amount_minor)
        if (item.item_type === 'BASE' || item.item_type === 'BASE_SALARY') {
          const days = BigInt((end - origin) / DAY)
          const start = BigInt((Math.max(origin, date(from)) - origin) / DAY)
          const stop = BigInt((Math.min(end, date(to) + DAY) - origin) / DAY)
          baseAndAdj += minor(item.amount_minor) * stop / days - minor(item.amount_minor) * start / days
          baseSalaryProrated ||= start > 0n || stop < days
        }
      }
    }
  }
  const totalPayroll = sessionCost + baseAndAdj
  const grossProfit = recognized - totalPayroll
  const grossMarginBps = recognized === 0n ? 0 : Number((grossProfit * 10000n) / recognized)
  let grossSales = 0n, couponDiscount = 0n, cashIn = 0n, bankIn = 0n
  for (const order of table('orders')) {
    if (order.status !== 'FULFILLED') continue
    const pay = table('payments').find(p => p.order_id === order.id)
    const saleLine = table('journals').find(j => j.kind === 'SALE' && j.source_id === order.id)
    const pDate = saleLine ? text(saleLine.posting_date) : day(pay?.created_at ?? order.created_at)
    if (!inRange(pDate)) continue
    grossSales += minor(order.subtotal_minor)
    couponDiscount += minor(order.discount_minor)
    if (pay?.bank_entry_id) bankIn += minor(order.total_minor)
    else cashIn += minor(order.total_minor)
  }
  let payrollPaid = 0n
  for (const p of table('payroll-payments')) {
    const jLine = table('journals').find(j => j.kind === 'SALARY_PAID' && j.source_id === p.statement_id)
    const pDate = jLine ? text(jLine.posting_date) : day(p.paid_at)
    if (inRange(pDate)) payrollPaid += minor(p.amount_minor)
  }
  const refundsPaid = table('journals')
    .filter(j => j.kind === 'REFUND_PAID' && j.account === 'REFUND_PAYABLE' && inRange(text(j.posting_date)))
    .reduce((acc, j) => acc + minor(j.debit_minor), 0n)
  const unallocatedIn = table('journals').filter(item => item.kind === 'UNALLOCATED_BANK_IN' && item.account === 'BANK' && inRange(text(item.posting_date))).reduce((sum, item) => sum + minor(item.debit_minor), 0n)
  const paidRefunds = table('refund-requests').filter(item => item.status === 'PAID' && item.paid_at && inRange(day(item.paid_at)))
  const refundTotal = (filter: (item: Row) => boolean) => paidRefunds.filter(filter).reduce((sum, item) => sum + minor(item.amount_minor), 0n)
  const cardOut = refundTotal(item => item.kind === 'CARD_REFUND')
  const unallocatedOut = refundTotal(item => item.kind === 'UNALLOCATED_BANK')
  const bankOut = refundTotal(item => item.payment_method === 'BANK')
  return {
    from, to,
    basis, base_salary_prorated: baseSalaryProrated,
    recognized_revenue_minor: recognized.toString(),
    attended_revenue_minor: attended.toString(),
    no_show_revenue_minor: noShow.toString(),
    late_cancel_revenue_minor: lateCancel.toString(),
    other_revenue_minor: otherRev.toString(),
    teacher_session_cost_minor: sessionCost.toString(),
    teacher_base_and_adj_minor: baseAndAdj.toString(),
    total_payroll_cost_minor: totalPayroll.toString(),
    gross_profit_minor: grossProfit.toString(),
    gross_margin_bps: grossMarginBps,
    cash_flow_memo: {
      gross_sales_subtotal_minor: grossSales.toString(),
      coupon_discount_minor: couponDiscount.toString(),
      net_cash_in_minor: (cashIn + bankIn).toString(),
      cash_in_minor: cashIn.toString(),
      bank_in_minor: bankIn.toString(),
      payroll_paid_out_minor: payrollPaid.toString(),
      refunds_paid_out_minor: refundsPaid.toString(),
      unallocated_bank_in_minor: unallocatedIn.toString(),
      card_refunds_paid_minor: cardOut.toString(),
      unallocated_refunds_paid_minor: unallocatedOut.toString(),
      net_bank_movement_minor: (bankIn + unallocatedIn - bankOut - payrollPaid).toString(),
    },
  }
})

read('/admin/erp/deferred-rollforward', admin, ({ query }) => {
  const { from, to, taipeiToday } = erpRange(query)
  let openAvail = 0n, openRes = 0n, closeAvail = 0n, closeRes = 0n
  let addSales = 0n, addOpen = 0n, dedRev = 0n, dedExp = 0n, dedRefund = 0n, otherAdj = 0n
  for (const line of table('journals')) {
    if (line.account !== 'AVAILABLE' && line.account !== 'RESERVED') continue
    const pd = text(line.posting_date)
    if (pd > to) continue
    const crMinusDr = minor(line.credit_minor) - minor(line.debit_minor)
    if (pd < from) {
      if (line.account === 'AVAILABLE') openAvail += crMinusDr
      else openRes += crMinusDr
    } else {
      const k = text(line.kind)
      if (k === 'SALE') addSales += crMinusDr
      else if (['IMPORT', 'IMPORT_RESERVED', 'ROLLBACK', 'OPENING', 'MIGRATION'].includes(k)) addOpen += crMinusDr
      else if (['ATTENDED', 'NO_SHOW', 'LATE_CANCEL'].includes(k)) dedRev += -crMinusDr
      else if (['EXPIRY', 'RESTORE'].includes(k)) dedExp += -crMinusDr
      else if (k === 'REFUND_APPROVE') dedRefund += -crMinusDr
      else otherAdj += crMinusDr
    }
    if (line.account === 'AVAILABLE') closeAvail += crMinusDr
    else closeRes += crMinusDr
  }
  const internalVol = table('card-transfers')
    .filter(t => { const d = day(t.created_at); return d >= from && d <= to })
    .reduce((acc, t) => acc + minor(t.amount_minor), 0n)
  const closeTotal = closeAvail + closeRes
  const asOfToday = to >= taipeiToday
  const liveTotal = asOfToday
    ? table('cards').filter(c => c.status !== 'VOIDED' && c.status !== 'VOID')
      .reduce((acc, c) => acc + minor(c.available_value_minor) + minor(c.reserved_value_minor), 0n)
    : null
  return {
    from, to, taipei_today: taipeiToday, as_of_today: asOfToday,
    opening_available_minor: openAvail.toString(),
    opening_reserved_minor: openRes.toString(),
    opening_total_minor: (openAvail + openRes).toString(),
    additions_sales_minor: addSales.toString(),
    additions_opening_migration_minor: addOpen.toString(),
    deductions_revenue_minor: dedRev.toString(),
    deductions_expiry_hold_minor: dedExp.toString(),
    deductions_refund_minor: dedRefund.toString(),
    other_adjustments_minor: otherAdj.toString(),
    internal_transfers_volume_minor: internalVol.toString(),
    closing_available_minor: closeAvail.toString(),
    closing_reserved_minor: closeRes.toString(),
    closing_total_minor: closeTotal.toString(),
    live_cards_total_minor: liveTotal !== null ? liveTotal.toString() : null,
    variance_minor: liveTotal !== null ? (closeTotal - liveTotal).toString() : null,
  }
})

read('/admin/erp/aging', admin, ({ query }) => {
  const { taipeiToday } = erpRange(query)
  const [ty, tm, td] = taipeiToday.split('-').map(Number)
  const todayUtc = Date.UTC(ty, tm - 1, td)
  const defs = [
    { bucket: 'EXPIRED', label: '已逾期' },
    { bucket: 'DUE_30', label: '30 天內到期' },
    { bucket: 'DUE_31_90', label: '31–90 天到期' },
    { bucket: 'DUE_91_180', label: '91–180 天到期' },
    { bucket: 'DUE_OVER_180', label: '180 天以上到期' },
    { bucket: 'UNACTIVATED', label: '尚未開卡' },
  ] as const
  let frozenCount = 0, frozenValue = 0n, frozenPoints = 0n
  const acc = new Map(defs.map(d => [d.bucket, { count: 0, ap: 0n, rp: 0n, av: 0n, rv: 0n }]))
  for (const card of table('cards')) {
    if (card.status === 'VOIDED' || card.status === 'VOID') continue
    const ap = minor(card.balance_points), rp = minor(card.reserved_points)
    const av = minor(card.available_value_minor), rv = minor(card.reserved_value_minor)
    if (ap === 0n && rp === 0n && av === 0n && rv === 0n) continue
    let key: typeof defs[number]['bucket'] = 'DUE_OVER_180'
    if (card.status === 'EXPIRED') key = 'EXPIRED'
    else if (card.status === 'UNACTIVATED' || card.status === 'PENDING_ACTIVATION') {
      key = card.activate_by && day(card.activate_by) < taipeiToday ? 'EXPIRED' : 'UNACTIVATED'
    } else if (card.expires_at) {
      const freeze = card.status === 'FROZEN' ? only('card-freezes','card_id',card.id).find(item => item.status === 'ACTIVE') : undefined
      if (freeze) { frozenCount++; frozenValue += av + rv; frozenPoints += ap + rp }
      const end = freeze ? new Date(date(freeze.old_expiry) + date(freeze.planned_resume_at) - date(freeze.frozen_at)).toISOString() : card.expires_at
      const expDay = day(end)
      if (expDay < taipeiToday) key = 'EXPIRED'
      else {
        const [ey, em, ed] = expDay.split('-').map(Number)
        const diff = Math.round((Date.UTC(ey, em - 1, ed) - todayUtc) / DAY)
        if (diff <= 30) key = 'DUE_30'
        else if (diff <= 90) key = 'DUE_31_90'
        else if (diff <= 180) key = 'DUE_91_180'
        else key = 'DUE_OVER_180'
      }
    }
    const b = acc.get(key)!
    b.count++; b.ap += ap; b.rp += rp; b.av += av; b.rv += rv
  }
  let totCount = 0, totAP = 0n, totRP = 0n, totAV = 0n, totRV = 0n
  for (const b of acc.values()) { totCount += b.count; totAP += b.ap; totRP += b.rp; totAV += b.av; totRV += b.rv }
  const totVal = totAV + totRV
  const buckets = defs.map(d => {
    const b = acc.get(d.bucket)!
    const val = b.av + b.rv
    return {
      bucket: d.bucket, label: d.label, card_count: b.count,
      available_points: b.ap.toString(), reserved_points: b.rp.toString(),
      available_value_minor: b.av.toString(), reserved_value_minor: b.rv.toString(),
      total_value_minor: val.toString(),
      share_bps: totVal === 0n ? 0 : Number((val * 10000n) / totVal),
    }
  })
  return {
    as_of_date: taipeiToday,
    frozen_summary: { label: '凍結展延中', card_count: frozenCount, total_value_minor: frozenValue.toString(), available_points: frozenPoints.toString() },
    buckets,
    totals: {
      card_count: totCount,
      available_points: totAP.toString(), reserved_points: totRP.toString(),
      available_value_minor: totAV.toString(), reserved_value_minor: totRV.toString(),
      total_value_minor: totVal.toString(),
      share_bps: totVal === 0n ? 0 : 10000,
    },
  }
})

read('/admin/erp/ledger', admin, ({ query }) => {
  const { from, to } = erpRange(query)
  const accFilter = query.get('account')?.trim().toUpperCase() || null
  const kindFilter = query.get('kind')?.trim() || null
  const limitRaw = query.get('limit') ? Number(query.get('limit')) : 200
  assert(Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 1000, 'limit 須為 1 至 1000 整數。')
  const meta = accFilter ? accountMeta(accFilter) : null
  const ordered = [...table('journals')].reverse().sort((a, b) =>
    text(a.posting_date).localeCompare(text(b.posting_date)) ||
    text(a.created_at).localeCompare(text(b.created_at)) ||
    text(a.id).localeCompare(text(b.id)) ||
    (minor(b.debit_minor) > minor(a.debit_minor) ? 1 : minor(b.debit_minor) < minor(a.debit_minor) ? -1 : 0),
  )
  let opening: bigint | null = accFilter ? 0n : null
  if (accFilter && meta) {
    for (const line of ordered) {
      if (line.account !== accFilter || text(line.posting_date) >= from) continue
      const delta = meta.normal_side === 'DEBIT'
        ? minor(line.debit_minor) - minor(line.credit_minor)
        : minor(line.credit_minor) - minor(line.debit_minor)
      opening = (opening ?? 0n) + delta
    }
  }
  const matching = ordered.filter(line => {
    const pd = text(line.posting_date)
    if (pd < from || pd > to) return false
    if (accFilter && line.account !== accFilter) return false
    if (kindFilter && line.kind !== kindFilter) return false
    return true
  })
  const truncated = matching.length > limitRaw
  let running = opening ?? 0n
  const entries = matching.slice(0, limitRaw).map(line => {
    const m = accountMeta(text(line.account))
    if (accFilter && meta) {
      running += meta.normal_side === 'DEBIT'
        ? minor(line.debit_minor) - minor(line.credit_minor)
        : minor(line.credit_minor) - minor(line.debit_minor)
    }
    return {
      entry_id: line.id,
      posting_date: text(line.posting_date),
      created_at: text(line.created_at),
      kind: text(line.kind),
      source_id: text(line.source_id),
      account: m.account,
      account_name: m.name,
      debit_minor: text(line.debit_minor),
      credit_minor: text(line.credit_minor),
      running_balance_minor: accFilter ? running.toString() : null,
    }
  })
  return {
    from, to,
    account: accFilter,
    account_name: meta?.name ?? null,
    normal_side: meta?.normal_side ?? null,
    kind: kindFilter,
    limit: limitRaw,
    truncated,
    opening_balance_minor: opening !== null ? opening.toString() : null,
    entries,
  }
})


const kinds = ['students','cards','bookings'] as const
type Kind = typeof kinds[number]
function migrate(batch: Row) {
  const totals = { students: 0, cards: 0, bookings: 0, skipped: 0, available_points: '0', reserved_points: '0', available_value_minor: '0', reserved_value_minor: '0', due_30_points: '0' }
  const issues: { kind: Kind; line: number; error: string }[] = []
  const maps = { students: new Map<string, string>(), cards: new Map<string, string>(), bookings: new Map<string, string>() }
  const add = (key: 'available_points' | 'reserved_points' | 'available_value_minor' | 'reserved_value_minor' | 'due_30_points', amount: bigint) => { totals[key] = (minor(totals[key]) + amount).toString() }
  for (const kind of kinds) {
    const file = (batch.files as Record<string, Data>)[kind]
    if (!file) continue
    let rows: Record<string, string>[]
    try { rows = csvRows(file) }
    catch (error) { issues.push({ kind, line: 1, error: error instanceof Error ? error.message : 'CSV 欄位格式錯誤。' }); continue }
    const seen = new Set<string>()
    for (const [index, value] of rows.entries()) {
      const previous = structuredClone(tables)
      try {
        assert(value.legacy_id && !seen.has(value.legacy_id), '來源鍵缺漏或重複。')
        seen.add(value.legacy_id)
        const key = table('migration-keys').find(item => item.source === batch.source && item.kind === kind && item.legacy_id === value.legacy_id)
        if (key) {
          if (key.payload !== JSON.stringify(value)) conflict('相同來源鍵已有不同內容。')
          maps[kind].set(value.legacy_id, key.target_id)
          totals.skipped++
          continue
        }
        let result: Row
        if (kind === 'students') {
          assert(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email) && !!value.name?.trim(), '請填寫有效電子郵件和姓名。')
          result = person('students', value.name, value.email.toLowerCase(), false, value.phone)
        } else if (kind === 'cards') {
          const studentId = maps.students.get(value.student_id)
          const original = minor(value.original_points), remaining = minor(value.remaining_points)
          const paid = minor(value.paid_amount_minor), available = minor(value.remaining_value_minor)
          assert(studentId && original > 0n && remaining >= 0n && remaining <= original && paid >= available && available >= 0n &&
            date(value.activated_at) >= date(value.purchased_at) && date(value.expires_at) > Date.now() && date(value.activated_at) <= Date.now(), '學生、課卡效期或期初餘額有誤。')
          result = insert('cards', { student_id: studentId, plan_snapshot: { name: 'Omcean 轉移課卡', category: value.category }, status: 'ACTIVE',
            original_points: value.original_points, paid_amount_minor: value.paid_amount_minor, valid_from: value.activated_at, expires_at: value.expires_at, activate_by: null,
            balance_points: '0', reserved_points: '0', available_value_minor: '0', reserved_value_minor: '0' })
          ledger(result, 'OPENING', remaining, 0n, available, 0n)
          journal('OPENING', result.id, 'OPENING', 'AVAILABLE', available)
          add('available_points', remaining); add('available_value_minor', available)
          if (date(value.expires_at) <= Date.now() + 30 * DAY) add('due_30_points', remaining)
        } else {
          const studentId = maps.students.get(value.student_id)
          const card = row('cards', maps.cards.get(value.card_id))
          const session = row('sessions', value.session_id)
          const info = sessionInfo(session)
          const points = minor(value.points), amount = minor(value.amount_minor)
          assert(studentId && card.student_id === studentId && value.already_deducted === 'true' && sessionOpen(session) &&
            info.booked_count < info.capacity && date(card.expires_at) >= date(session.starts_at) &&
            points > 0n && amount >= 0n && minor(card.balance_points) + minor(card.reserved_points) + points <= minor(card.original_points) &&
            minor(card.available_value_minor) + minor(card.reserved_value_minor) + amount <= minor(card.paid_amount_minor) &&
            !only('bookings','session_id',session.id).some(item => item.student_id === studentId && consuming.includes(item.status)), '預約、已扣點、場次名額或課卡來源有誤。')
          result = insert('bookings', { student_id: studentId, session_id: session.id, starts_at: session.starts_at, ends_at: session.ends_at,
            free_cancel_until: deadline(session), points_charged: points.toString(), value_charged_minor: amount.toString(), status: 'CONFIRMED',
            allocations: [{ card_id: card.id, points: points.toString(), amount_minor: amount.toString() }] })
          ledger(card, 'OPENING', 0n, points, 0n, amount, undefined, result.id)
          journal('OPENING', result.id, 'OPENING', 'RESERVED', amount)
          add('reserved_points', points); add('reserved_value_minor', amount)
        }
        maps[kind].set(value.legacy_id, result.id)
        insert('migration-keys', { source: batch.source, batch_id: batch.id, kind, legacy_id: value.legacy_id, target_id: result.id, payload: JSON.stringify(value) })
        totals[kind]++
      } catch (error) {
        tables = previous
        issues.push({ kind, line: index + 2, error: error instanceof Error && error.message ? error.message : '參照的資料不存在或格式不符。' })
      }
    }
  }
  return { totals, issues }
}
const batchView = ({ files: _files, ...batch }: Row) => batch
post('/admin/migrations', admin, ({ body }) => batchView(insert('migrations', { source: body.source || 'OMCEAN', status: 'DRAFT', files: {}, report: null })))
read('/admin/migrations/:id', admin, ({ args }) => batchView(row('migrations', args[0])))
function editableBatch(id: string) {
  const batch = row('migrations', id)
  if (['COMMITTED','ROLLED_BACK'].includes(batch.status)) conflict('此批次已結束。')
  return batch
}
post('/admin/migrations/:id/files', admin, ({ args, body }) => {
  const batch = editableBatch(args[0])
  assert(kinds.includes(body.kind as Kind) && text(body.csv).trim(), '請選擇資料種類與 CSV。')
  batch.files[text(body.kind)] = { csv: body.csv, mapping: body.mapping }
  batch.status = 'UPLOADED'
  batch.report = null
  return { id: batch.id, status: batch.status }
})
post('/admin/migrations/:id/dry-run', admin, ({ args }) => {
  const batch = editableBatch(args[0])
  const saved = structuredClone(tables), sequence = signingSequence
  const report = Object.keys(batch.files).length ? migrate(batch) : { totals: {}, issues: [{ kind: 'students', line: 1, error: '請先上傳資料。' }] }
  tables = saved; signingSequence = sequence
  const current = row('migrations', batch.id)
  current.report = report
  current.status = report.issues.length ? 'UPLOADED' : 'VALIDATED'
  return report
})
post('/admin/migrations/:id/commit', admin, ({ args }) => {
  const batch = editableBatch(args[0])
  if (batch.status !== 'VALIDATED') conflict('請先執行並通過預檢。')
  const report = migrate(batch)
  if (report.issues.length || JSON.stringify(report) !== JSON.stringify(batch.report)) conflict('資料已變更，請重新預檢。')
  batch.status = 'COMMITTED'
  batch.report = report
  return report
})
post('/admin/migrations/:id/rollback', admin, ({ args }) => {
  const batch = row('migrations', args[0])
  if (batch.status !== 'COMMITTED') conflict('僅已匯入批次可回滾。')
  const keys = only('migration-keys', 'batch_id', batch.id)
  const ownBookings = new Set(keys.filter(key => key.kind === 'bookings').map(key => key.target_id))
  for (const key of keys) {
    const item = row(key.kind, key.target_id)
    if (key.kind === 'students' && (item.status !== 'PENDING_CLAIM' || only('orders','student_id',item.id).length)) conflict('學員已認領或已有訂單。')
    if (key.kind === 'bookings' && item.status !== 'CONFIRMED') conflict('預約已有後續異動。')
    if (key.kind === 'cards' && only('ledger','card_id',item.id).some(entry => entry.event_type !== 'OPENING' || (entry.allocation_id && !ownBookings.has(entry.allocation_id)))) conflict('課卡已有後續異動。')
  }
  for (const key of keys) {
    const item = row(key.kind, key.target_id)
    if (key.kind === 'students') {
      item.status = 'ARCHIVED'; row('accounts', item.user_id).status = 'ARCHIVED'
      tables.claims = table('claims').filter(claim => claim.user_id !== item.user_id)
    }
    if (key.kind === 'bookings') item.status = 'CANCELLED'
    if (key.kind === 'cards') {
      const available = minor(item.available_value_minor), reserved = minor(item.reserved_value_minor)
      ledger(item, 'REVERSAL', -minor(item.balance_points), -minor(item.reserved_points), -available, -reserved)
      journal('ROLLBACK', item.id, 'AVAILABLE', 'OPENING', available)
      if (reserved) journal('ROLLBACK', item.id, 'RESERVED', 'OPENING', reserved)
      item.status = 'ARCHIVED'
    }
    remove('migration-keys', key.id)
  }
  batch.status = 'ROLLED_BACK'
  return { id: batch.id, status: batch.status }
})

function parallelLiveSummary() {
  const activeStudents = table('students').filter(s => s.status === 'ACTIVE').length
  const liveCards = table('cards').filter(c => c.status !== 'VOIDED' && c.status !== 'VOID')
  const frozen = liveCards.filter(card => card.status === 'FROZEN')
  const activeCards = liveCards.filter(c => ['ACTIVE','PENDING_ACTIVATION','UNACTIVATED'].includes(c.status)).length
  let availPts = 0n, resPts = 0n, deferred = 0n
  for (const c of liveCards) {
    availPts += minor(c.balance_points)
    resPts += minor(c.reserved_points)
    deferred += minor(c.available_value_minor) + minor(c.reserved_value_minor)
  }
  const upcoming = table('bookings').filter(b => b.status === 'CONFIRMED' && date(b.starts_at) > Date.now()).length
  return {
    active_students_count: activeStudents,
    active_cards_count: activeCards,
    frozen_cards_count: frozen.length,
    frozen_points: frozen.reduce((n, c) => n + minor(c.balance_points) + minor(c.reserved_points), 0n).toString(),
    frozen_value_minor: frozen.reduce((n, c) => n + minor(c.available_value_minor) + minor(c.reserved_value_minor), 0n).toString(),
    total_available_points: availPts.toString(),
    total_reserved_points: resPts.toString(),
    total_points: (availPts + resPts).toString(),
    total_deferred_minor: deferred.toString(),
    upcoming_bookings_count: upcoming,
  }
}
const parallelSummaryView = ({ report: _report, ...summary }: Row) => summary
const valueChecked = (item: Row) => item.report?.value_checked === true
const includesReserved = (item: Row) => item.report?.options?.include_reserved === true
const hasValueDrift = (item: Row) => Number(item.report?.value_drift_count ?? 0) > 0 || text(item.report?.value_diff_minor ?? '0') !== '0'
const hasIdentityConflict = (item: Row) => Number(item.report?.identity_conflict_count ?? 0) > 0
function consecutiveCleanDays(checks: Row[], full = false) {
  const byDate = new Map<string, Row>()
  for (const chk of checks) {
    const d = text(chk.check_date)
    if (!byDate.has(d)) byDate.set(d, chk)
  }
  const dates = [...byDate.keys()].sort((a, b) => b.localeCompare(a))
  if (!dates.length) return 0
  let count = 0
  let expected: string | null = null
  for (const d of dates) {
    if (expected && d !== expected) break
    const chk = byDate.get(d)!
    if (chk.status !== 'CLEAN' || text(chk.points_diff) !== '0' || (full && (!valueChecked(chk) || !includesReserved(chk) || hasValueDrift(chk) || hasIdentityConflict(chk)))) break
    count++
    const prevDate: Date = new Date(d + 'T00:00:00.000Z')
    prevDate.setUTCDate(prevDate.getUTCDate() - 1)
    expected = prevDate.toISOString().slice(0, 10)
  }
  return count
}
read('/admin/parallel/status', admin, () => {
  const checks = [...table('parallel-checks')].sort((a, b) => date(b.created_at) - date(a.created_at))
  const latestRec = table('reconciliation-runs')[0] ?? null
  const taipeiToday = day()
  const cleanDays = consecutiveCleanDays(checks)
  const blockers: string[] = []
  const reconFresh = Boolean(latestRec && latestRec.result === 'PASS' && Date.now() - date(latestRec.created_at) <= 24 * 3600000)
  if (!latestRec) blockers.push('RECONCILIATION_MISSING')
  else if (latestRec.result !== 'PASS') blockers.push('RECONCILIATION_FAILED')
  else if (!reconFresh) blockers.push('RECONCILIATION_STALE')
  if (!checks.length) blockers.push('NO_PARALLEL_CHECKS')
  else if (checks[0].status !== 'CLEAN' || text(checks[0].points_diff) !== '0') blockers.push('LATEST_CHECK_HAS_DRIFT')
  else {
    const ageDays = Math.round((Date.parse(taipeiToday + 'T00:00:00Z') - Date.parse(text(checks[0].check_date) + 'T00:00:00Z')) / DAY)
    if (ageDays < 0 || ageDays > 1) blockers.push('PARALLEL_CHECK_STALE')
    else if (cleanDays < 3) blockers.push('CONSECUTIVE_CLEAN_DAYS_BELOW_3')
  }
  const unique = [...new Map([...checks].reverse().map(item => [item.check_date, item])).values()].sort((a,b) => text(b.check_date).localeCompare(text(a.check_date)))
  const required = unique.slice(0, Math.min(3, Math.max(1, cleanDays)))
  const days = consecutiveCleanDays(checks, true)
  if (required.some(item => !valueChecked(item))) blockers.push('VALUE_NOT_CHECKED')
  if (required.some(item => !includesReserved(item))) blockers.push('RESERVED_NOT_INCLUDED')
  if (required.some(hasValueDrift)) blockers.push('VALUE_DRIFT_PRESENT')
  if (required.some(hasIdentityConflict)) blockers.push('IDENTITY_CONFLICT_PRESENT')
  if (days < 3) blockers.push('CONSECUTIVE_CUTOVER_DAYS_BELOW_3')
  const grade = !blockers.length ? 'CUTOVER_VERIFIED' : cleanDays >= 3 && required.some(item => !valueChecked(item) || !includesReserved(item)) ? 'OPERATIONAL_CLEAN' : 'NOT_READY'
  return {
    taipei_today: taipeiToday,
    live_summary: parallelLiveSummary(),
    latest_reconciliation: latestRec ? { id: latestRec.id, result: latestRec.result, created_at: latestRec.created_at } : null,
    latest_check: checks[0] ? parallelSummaryView(checks[0]) : null,
    consecutive_clean_days: cleanDays,
    consecutive_cutover_days: days, cutover_grade: grade,
    cutover_ready: grade === 'CUTOVER_VERIFIED',
    cutover_blockers: blockers,
    recent_checks: checks.slice(0, 10).map(parallelSummaryView),
  }
})
read('/admin/parallel/checks', admin, () =>
  [...table('parallel-checks')].sort((a, b) => date(b.created_at) - date(a.created_at)).slice(0, 30).map(parallelSummaryView),
)
read('/admin/parallel/checks/:id', admin, ({ args }) => row('parallel-checks', args[0]))
post('/admin/parallel/compare', admin, ({ actor, body }) => {
  const scale = body.points_scale === 'UNITS' ? 'UNITS' : 'DECIMAL'
  const valueScale = body.value_scale === 'MINOR' ? 'MINOR' : 'TWD'
  const includeReserved = body.include_reserved === true
  const source = text(body.source).trim() || 'OMCEAN'
  const rows = csvRows(body)
  assert(rows.length, '請提供舊系統 CSV 內容。')
  const valueChecked = ['remaining_value','remaining_value_minor'].some(key => Object.hasOwn(rows[0], key))
  function parse(raw: unknown, rawUnits: boolean) {
    const value = rawUnits ? minor(text(raw).trim()) : units(text(raw).trim())
    assert(value >= 0n, '點數與價值須為非負數。')
    return value
  }
  function parseValue(record: Data, key: string, required: boolean) {
    const direct = text(record[key + '_value_minor']).trim()
    const decimal = text(record[key + '_value']).trim()
    assert(!(direct && decimal) && (!required || direct || decimal), '請為每列填寫剩餘價值，並選擇一種單位。')
    return direct ? parse(direct, true) : decimal ? parse(decimal, valueScale === 'MINOR') : 0n
  }
  const profiles = table('students').filter(item => item.status !== 'ARCHIVED')
  const newData = new Map(profiles.map(student => {
    const cards = only('cards','student_id',student.id).filter(card => ['ACTIVE','PENDING_ACTIVATION','UNACTIVATED','FROZEN'].includes(card.status))
    const sum = (key: string) => cards.reduce((n, card) => n + minor(card[key]), 0n)
    const available = sum('balance_points'), reserved = sum('reserved_points')
    const keys = only('migration-keys','target_id',student.id).filter(row => row.source === source && row.kind === 'students')
    return [student.id, { student, keys, available, reserved, points: available + (includeReserved ? reserved : 0n),
      value: valueChecked ? sum('available_value_minor') + (includeReserved ? sum('reserved_value_minor') : 0n) : 0n }]
  }))
  const byEmail = new Map(profiles.map(student => [text(student.email).toLowerCase(), student.id]))
  const byLegacy = new Map([...newData.values()].flatMap(item => item.keys.map(key => [text(key.legacy_id), item.student.id] as const)))
  type Group = { id?: string; email: string; legacy: string; name: string; points: bigint; value: bigint; count: number; conflict?: Data }
  const groups = new Map<string, Group>()
  for (const [index, row] of rows.entries()) {
    const email = text(row.email).trim().toLowerCase(), legacy = text(row.legacy_id).trim()
    assert(email || legacy, '每列 CSV 須至少提供 email 或 legacy_id。')
    const points = parse(row.remaining_points, scale === 'UNITS') + (includeReserved && row.reserved_points ? parse(row.reserved_points, scale === 'UNITS') : 0n)
    const value = valueChecked ? parseValue(row, 'remaining', true) + (includeReserved ? parseValue(row, 'reserved', false) : 0n) : 0n
    const legacyId = byLegacy.get(legacy), emailId = byEmail.get(email)
    const collision = legacyId && emailId && legacyId !== emailId
    const id = collision ? undefined : legacyId ?? emailId
    const key = collision ? 'conflict:' + index : id ? 'student:' + id : legacy ? 'legacy:' + legacy : 'email:' + email
    const item = groups.get(key)
    if (item) { item.points += points; item.value += value; item.count++ }
    else groups.set(key, { id, email, legacy, name: text(row.name), points, value, count: 1,
      ...(collision ? { conflict: { csv_line: index + 2, legacy_id_student_id: legacyId, email_student_id: emailId } } : {}) })
  }
  const seen = new Set<string>()
  let legacyPoints = 0n, newPoints = 0n, legacyValue = 0n, newValue = 0n
  const items: Data[] = []
  function output(group?: Group, id?: string) {
    const next = id ? newData.get(id) : undefined
    const oldPts = group?.points ?? 0n, oldVal = group?.value ?? 0n
    const newPts = next?.points ?? 0n, newVal = next?.value ?? 0n
    const pts = newPts - oldPts, val = newVal - oldVal
    const classification = group?.conflict ? 'IDENTITY_CONFLICT' : !group ? 'ONLY_IN_NEW' : !next ? 'ONLY_IN_LEGACY'
      : pts !== 0n ? 'POINT_DRIFT' : val !== 0n ? 'VALUE_DRIFT' : 'MATCHED'
    legacyPoints += oldPts; newPoints += newPts; legacyValue += oldVal; newValue += newVal
    items.push({
      classification, student_id: id ?? null, legacy_id: group?.legacy || next?.keys[0]?.legacy_id || null,
      email: next?.student.email ?? group?.email ?? null, name: next?.student.name ?? group?.name ?? null,
      legacy_points: oldPts.toString(), new_points: newPts.toString(), new_available_points: next?.available.toString() ?? '0',
      new_reserved_points: next?.reserved.toString() ?? '0', diff_points: pts.toString(), legacy_rows_merged: group?.count ?? 0,
      ...group?.conflict,
      ...(valueChecked ? { legacy_value_minor: oldVal.toString(), ...(!group?.conflict ? { new_value_minor: newVal.toString(), value_diff_minor: val.toString() } : {}) } : {}),
    })
  }
  for (const group of groups.values()) { if (group.id) seen.add(group.id); output(group, group.id) }
  for (const [id, item] of newData) if (!seen.has(id) && (item.points || item.value)) output(undefined, id)
  const priority = ['IDENTITY_CONFLICT','POINT_DRIFT','VALUE_DRIFT','ONLY_IN_LEGACY','ONLY_IN_NEW','MATCHED']
  const abs = (value: bigint) => value < 0n ? -value : value
  const diff = (item: Data) => abs(minor(item.classification === 'VALUE_DRIFT' ? item.value_diff_minor : item.diff_points))
  items.sort((a,b) => priority.indexOf(text(a.classification)) - priority.indexOf(text(b.classification)) || (diff(a) > diff(b) ? -1 : diff(a) < diff(b) ? 1 : 0))
  const count = (kind: string) => items.filter(item => item.classification === kind).length
  const matched = count('MATCHED'), onlyNew = count('ONLY_IN_NEW'), valueDrift = count('VALUE_DRIFT')
  return insert('parallel-checks', {
    check_date: day(), source, actor_id: actor!.id, note: text(body.note),
    total_legacy_students: groups.size, total_new_students: seen.size + onlyNew,
    matched_count: matched, drift_count: count('POINT_DRIFT') + valueDrift, only_legacy_count: count('ONLY_IN_LEGACY'), only_new_count: onlyNew,
    legacy_total_points: legacyPoints.toString(), new_total_points: newPoints.toString(), points_diff: (newPoints - legacyPoints).toString(),
    status: items.length === matched ? 'CLEAN' : 'DRIFT_DETECTED',
    report: { options: { points_scale: scale, value_scale: valueScale, include_reserved: includeReserved, source, csv_row_count: rows.length },
      value_checked: valueChecked, value_drift_count: valueDrift, identity_conflict_count: count('IDENTITY_CONFLICT'),
      legacy_total_value_minor: legacyValue.toString(), new_total_value_minor: newValue.toString(), value_diff_minor: (newValue - legacyValue).toString(), items },
  })
})
read('/admin/parallel/export', admin, ({ query }) => {
  const kind = query.get('kind')
  assert(kind === 'students_balances' || kind === 'students_cards_detail' || kind === 'upcoming_bookings' || kind === 'recent_orders', '不支援的匯出類型。')
  const taipeiToday = day()
  const exported_at = clock()
  const filename = `parallel-${kind}-${taipeiToday}.csv`
  if (kind === 'students_cards_detail') {
    const limit = Number(query.get('limit') ?? 5000)
    assert(Number.isInteger(limit) && limit >= 1 && limit <= 10000, '逐卡匯出上限須介於 1 至 10000。')
    const headers = ['課卡編號','學員姓名','Email','舊系統編號','方案名稱','課卡分類','課卡狀態','原始點數','可用點數','預約保留點數','實付金額（元）','剩餘可用價值（元）','預約保留價值（元）','購買日（台北）','生效日（台北）','到期日（台北）']
    const records = table('cards').filter(card => !['VOID','VOIDED'].includes(card.status)).map(card => ({ card, pupil: row('students',card.student_id) }))
    records.sort((a,b) => text(a.pupil.email).toLowerCase().localeCompare(text(b.pupil.email).toLowerCase()) ||
      ((a.card.expires_at ? date(a.card.expires_at) : Infinity) - (b.card.expires_at ? date(b.card.expires_at) : Infinity)) || a.card.id.localeCompare(b.card.id))
    const rows = records.slice(0,limit).map(({card,pupil}) => [
      card.id,text(pupil.name),text(pupil.email),only('migration-keys','target_id',pupil.id).filter(key => key.kind === 'students').map(key => text(key.legacy_id)).join(';'),
      text(card.plan_snapshot?.name),text(card.plan_snapshot?.category),text(card.status),
      ...['original_points','balance_points','reserved_points','paid_amount_minor','available_value_minor','reserved_value_minor'].map(key => formatUnits(minor(card[key]))),
      ...[card.purchased_at ?? card.created_at,card.valid_from,card.expires_at].map(value => value ? day(value) : ''),
    ])
    return { kind, exported_at, taipei_today: taipeiToday, filename, headers, rows, truncated: records.length > limit }
  }
  if (kind === 'students_balances') {
    const headers = ['學員姓名', 'Email', '電話', '狀態', '舊系統編號', '可用點數', '預約保留點數', '預收剩餘價值（元）', '最早到期日']
    const rows = table('students').map(stu => {
      const cards = only('cards', 'student_id', stu.id).filter(c => c.status !== 'VOIDED' && c.status !== 'VOID')
      let ap = 0n, rp = 0n, val = 0n
      let earliest = ''
      for (const c of cards) {
        ap += minor(c.balance_points); rp += minor(c.reserved_points)
        val += minor(c.available_value_minor) + minor(c.reserved_value_minor)
        if (c.expires_at && (!earliest || date(c.expires_at) < date(earliest))) earliest = text(c.expires_at)
      }
      const keyRow = table('migration-keys').find(k => k.kind === 'students' && k.target_id === stu.id)
      return [
        text(stu.name), text(stu.email), text(stu.phone), text(stu.status), text(keyRow?.legacy_id),
        formatUnits(ap), formatUnits(rp), formatUnits(val), earliest ? day(earliest) : '',
      ]
    })
    return { kind, exported_at, taipei_today: taipeiToday, filename, headers, rows }
  }
  if (kind === 'upcoming_bookings') {
    const headers = ['預約編號', '開課日期時間（台北）', '課程名稱', '教室', '授課老師', '學員姓名', 'Email', '扣除點數', '預約狀態']
    const rows = table('bookings')
      .filter(b => b.status === 'CONFIRMED' && date(b.starts_at) > Date.now())
      .sort((a, b) => date(a.starts_at) - date(b.starts_at))
      .map(b => {
        const sess = row('sessions', b.session_id)
        const info = sessionInfo(sess)
        const stu = row('students', b.student_id)
        const t = table('teachers').find(x => x.id === sess.actual_teacher_id)
        return [b.id, text(b.starts_at), info.name, text(info.room_name), text(t?.name), text(stu.name), text(stu.email), formatUnits(minor(b.points_charged)), text(b.status)]
      })
    return { kind, exported_at, taipei_today: taipeiToday, filename, headers, rows }
  }
  const headers = ['訂單編號', '建立時間（台北）', '學員姓名', 'Email', '方案名稱', '原價', '折價券折扣', '實付金額', '訂單狀態', '付款方式', '核帳參考號']
  const rows = table('orders').slice(0, 1000).map(o => {
    const stu = table('students').find(s => s.id === o.student_id)
    const pay = table('payments').find(p => p.order_id === o.id)
    return [
      o.id, text(o.created_at), text(stu?.name), text(stu?.email), text(o.plan_snapshot?.name),
      formatUnits(minor(o.subtotal_minor)), formatUnits(minor(o.discount_minor)), formatUnits(minor(o.total_minor)),
      text(o.status), o.bank_account_id ? '銀行轉帳' : '現金', text(pay?.reference),
    ]
  })
  return { kind, exported_at, taipei_today: taipeiToday, filename, headers, rows }
})

function demoResolvePricing(item: Row) {
  if (item.pricing_mode === 'POINTS_ONLY' || !item.direct_price_minor) {
    return { active_direct_price_minor: null, is_early_bird: false }
  }
  const is_early_bird = Boolean(item.early_bird_price_minor && item.early_bird_until && date(item.early_bird_until) > Date.now())
  return {
    active_direct_price_minor: is_early_bird ? text(item.early_bird_price_minor) : text(item.direct_price_minor),
    is_early_bird,
  }
}
function demoSplitPoints(total: bigint, n: number): bigint[] {
  assert(n > 0 && total >= BigInt(n), '整期總點數不足以均分各堂。')
  let remPts = total, remCount = BigInt(n)
  const out: bigint[] = []
  for (let i = 0; i < n; i++) {
    const pts = allocate(remPts, 1n, remCount)
    out.push(pts); remPts -= pts; remCount -= 1n
  }
  return out
}
function demoListCohorts(publicOnly: boolean) {
  return table('cohorts').flatMap(co => {
    const rawSessions = only('sessions', 'cohort_id', co.id).sort((a, b) => date(a.starts_at) - date(b.starts_at))
    const future = rawSessions.filter(s => isSessionOpen(s.status) && date(s.starts_at) > Date.now()).map(sessionInfo)
    if (publicOnly && (co.status !== 'OPEN' || future.length === 0)) return []
    const enrolled = only('cohort-enrollments', 'cohort_id', co.id).filter(e => e.status === 'ENROLLED').length
    const minLeft = future.length ? Math.min(...future.map(s => Math.max(0, s.capacity - s.booked_count))) : Number(co.capacity)
    const course = table('courses').find(c => c.id === co.course_id)
    const t = table('teachers').find(x => x.id === co.scheduled_teacher_id)
    const r = co.room_id ? table('rooms').find(x => x.id === co.room_id) : undefined
    return [{
      ...co,
      ...demoResolvePricing(co),
      course_name: text(course?.name),
      teacher_name: text(t?.name),
      room_name: r ? text(r.name) : null,
      session_count: rawSessions.filter(s => s.status !== 'CANCELLED').length,
      future_session_count: future.length,
      enrolled_count: enrolled,
      remaining_seats: Math.max(0, Math.min(minLeft, Number(co.capacity) - enrolled)),
      sessions: rawSessions.map(sessionInfo),
    }]
  })
}
function demoListSpecials(publicOnly: boolean) {
  return table('sessions')
    .filter(s => s.session_kind === 'SPECIAL' && (!publicOnly || (isSessionOpen(s.status) && date(s.starts_at) > Date.now())))
    .sort((a, b) => publicOnly ? date(a.starts_at) - date(b.starts_at) : date(b.starts_at) - date(a.starts_at))
    .map(s => {
      const info = sessionInfo(s)
      const course = table('courses').find(c => c.id === s.course_id)
      const t = table('teachers').find(x => x.id === s.actual_teacher_id)
      return {
        ...info,
        ...demoResolvePricing(s),
        course_name: text(course?.name),
        teacher_name: text(t?.name),
        remaining_seats: Math.max(0, info.capacity - info.booked_count),
      }
    })
}
function demoEnrollCohort(cohortId: string, studentId: string, previewOnly: boolean, dedicatedCardId?: string, orderId?: string) {
  const cohort = row('cohorts', cohortId)
  if (cohort.status !== 'OPEN') conflict('期班目前未開放報名。')
  if (!dedicatedCardId && cohort.pricing_mode === 'CASH_ONLY') conflict('此期班僅支援學費直購。')
  if (only('cohort-enrollments', 'cohort_id', cohortId).some(e => e.student_id === studentId && e.status === 'ENROLLED')) conflict('已報名此期班。')
  const sessions = only('sessions', 'cohort_id', cohortId).filter(s => isSessionOpen(s.status) && date(s.starts_at) > Date.now()).sort((a, b) => date(a.starts_at) - date(b.starts_at))
  if (!sessions.length) conflict('此期班沒有未來可預約堂次。')
  const cards = dedicatedCardId ? [row('cards', dedicatedCardId)] : table('cards')
  if (previewOnly) {
    const clonedCards = structuredClone(cards)
    let totalPts = 0n, totalVal = 0n
    const sessionPreviews = sessions.map(sess => {
      const p = planBooking(studentId, sess, clonedCards, true, true)
      for (const a of p.allocations) {
        const c = clonedCards.find(x => x.id === a.card_id)!
        c.balance_points = (minor(c.balance_points) - minor(a.points)).toString()
        c.available_value_minor = (minor(c.available_value_minor) - minor(a.amount_minor)).toString()
      }
      totalPts += minor(p.points_charged); totalVal += minor(p.value_charged_minor)
      return { session_id: sess.id, starts_at: sess.starts_at, ends_at: sess.ends_at, points_charged: p.points_charged, value_charged_minor: p.value_charged_minor, allocations: p.allocations }
    })
    return { cohort_id: cohort.id, session_count: sessions.length, total_points_charged: totalPts.toString(), total_value_charged_minor: totalVal.toString(), sessions: sessionPreviews }
  }
  const bookings = sessions.map(sess => confirmBooking(studentId, sess, cards, true, true))
  const totalPts = bookings.reduce((acc, b) => acc + minor(b.points_charged), 0n)
  const totalVal = bookings.reduce((acc, b) => acc + minor(b.value_charged_minor), 0n)
  const enrollment = insert('cohort-enrollments', {
    cohort_id: cohort.id, student_id: studentId, payment_mode: dedicatedCardId ? 'DIRECT' : 'POINTS',
    order_id: orderId ?? null, status: 'ENROLLED', points_charged: totalPts.toString(), value_charged_minor: totalVal.toString(), session_count: sessions.length,
  })
  for (const booking of bookings) booking.cohort_enrollment_id = enrollment.id
  return { enrollment, bookings }
}
function leaveRequest(ctx:Context, staff = false) {
  const b = row('bookings',ctx.args[0])
  if (!staff) belongs(b,'student_id',student(ctx))
  const session = row('sessions', b.session_id)
  if (b.attendance_status) throw new DemoError(409,'ALREADY_CHECKED_IN')
  if (!session.cohort_id || !b.cohort_enrollment_id || b.status !== 'CONFIRMED') throw new DemoError(409,'COHORT_LEAVE_NOT_ALLOWED')
  const cohort = row('cohorts',session.cohort_id)
  if (!cohort.max_leave_count) throw new DemoError(409,'COHORT_LEAVE_NOT_ALLOWED')
  if ((!staff && date(b.free_cancel_until) < Date.now()) || !sessionOpen(session)) throw new DemoError(409,'LEAVE_DEADLINE_PASSED')
  if (only('leaves','cohort_enrollment_id',b.cohort_enrollment_id).length >= cohort.max_leave_count) throw new DemoError(409,'LEAVE_LIMIT_REACHED')
  demoCancelBooking(b,true)
  const leave = insert('leaves', {
    student_id:b.student_id, cohort_enrollment_id:b.cohort_enrollment_id, cohort_id:cohort.id, booking_id:b.id,
    reason:text(ctx.body.reason), points_released:b.points_charged, value_released_minor:b.value_charged_minor,
    original_starts_at:b.starts_at, makeup_category:cohort.makeup_category || row('courses',session.course_id).category,
    makeup_expires_at:new Date(date(b.starts_at) + DAY * cohort.makeup_valid_days).toISOString(), status:'APPROVED',
  })
  if (staff && !showFinance(ctx)) return publicFields(leave,Object.keys(leave).filter(k => k !== 'value_released_minor'))
  return leave
}
function listLeaves(id:string, staff=false, finance=true) {
  return only('leaves',staff ? 'cohort_id' : 'student_id',id).map(l => {
    const cohort = row('cohorts',l.cohort_id)
    const pupil = row('students',l.student_id)
    return {...l, value_released_minor:finance ? l.value_released_minor : undefined, cohort_name:cohort.name, course_name:row('courses',cohort.course_id).name,
      status:l.status === 'APPROVED' && date(l.makeup_expires_at) < Date.now() ? 'EXPIRED' : l.status,
      ...(staff ? rosterIdentity(pupil) : {})}
  })
}
post('/bookings/:id/cohort-leave',st,ctx => leaveRequest(ctx))
post('/admin/bookings/:id/cohort-leave',admin,ctx => leaveRequest(ctx,true))
read('/me/cohort-leaves',st,ctx => listLeaves(student(ctx)))
read('/admin/cohorts/:id/leaves',admin,ctx => listLeaves(ctx.args[0],true,!!showFinance(ctx)))
post('/me/cohort-leaves/:id/book-makeup',st,ctx => {
  const sid = student(ctx)
  const leave = belongs(row('leaves',ctx.args[0]),'student_id',sid)
  const target = row('sessions',ctx.body.session_id)
  if (leave.status === 'REDEEMED') throw new DemoError(409,'MAKEUP_ALREADY_REDEEMED')
  if (date(leave.makeup_expires_at) < Math.max(Date.now(),date(target.starts_at))) throw new DemoError(409,'MAKEUP_EXPIRED')
  if (target.cohort_id && !target.allow_drop_in || target.pricing_mode === 'CASH_ONLY') conflict('此場次不開放補課')
  if (leave.makeup_category && leave.makeup_category !== row('courses',target.course_id).category) throw new DemoError(409,'MAKEUP_CATEGORY_MISMATCH')
  const sources = row('bookings',leave.booking_id).allocations
  const cards = table('cards').map(c => c.student_id === sid && c.plan_snapshot.category === '__COHORT__:' + leave.cohort_id &&
    sources.some((a:Data) => a.card_id === c.id) ? {...c,plan_snapshot:{...c.plan_snapshot,category:null}} : c)
  const booking = confirmBooking(sid,target,cards)
  Object.assign(leave,{status:'REDEEMED', makeup_booking_id:booking.id, redeemed_at:clock()})
  return {leave,booking}
})
read('/cohorts', 'USER', () => demoListCohorts(true))
read('/me/cohorts', st, ctx => only('cohort-enrollments', 'student_id', student(ctx)).map(e => {
  const co = table('cohorts').find(c => c.id === e.cohort_id)
  return { ...e, name: text(co?.name), cohort_status: text(co?.status), start_date: text(co?.start_date), end_date: text(co?.end_date) }
}))
read('/admin/cohorts', admin, () => demoListCohorts(false))
on('PATCH', '/admin/cohorts/:id', admin, ({ args, body }) => {
  const co = row('cohorts', args[0])
  if (co.status === 'CANCELLED') conflict('已取消的期班不可編輯。')
  for (const key of ['name', 'description', 'enrollment_deadline', 'allow_drop_in', 'status', 'max_leave_count', 'makeup_valid_days', 'makeup_category']) {
    if (Object.hasOwn(body, key) && body[key] !== undefined) co[key] = body[key]
  }
  return co
})
on('PATCH', '/admin/special-classes/:id', admin, ({ args, body }) => {
  const sp = row('sessions', args[0])
  if (sp.session_kind !== 'SPECIAL' || !isSessionOpen(sp.status)) conflict('此特別課目前不可編輯。')
  for (const key of ['special_title', 'special_description', 'guest_teacher_name', 'cancel_hours']) {
    if (Object.hasOwn(body, key) && body[key] !== undefined) sp[key] = body[key]
  }
  return sp
})
read('/admin/cohorts/under-minimum', admin, () => demoListCohorts(false).flatMap(cohort => {
  const stored = row('cohorts', cohort.id)
  const first = only('sessions','cohort_id',cohort.id).filter(item => item.status !== 'CANCELLED').sort((a,b) => date(a.starts_at) - date(b.starts_at))[0]
  const deadline = stored.enrollment_deadline ? date(stored.enrollment_deadline) : date(first?.starts_at) - DAY
  return stored.status === 'OPEN' && cohort.enrolled_count < stored.min_students && deadline <= Date.now()
    ? [{ ...cohort, first_starts_at: first?.starts_at ?? null }] : []
}))
read('/admin/cohorts/:id/enrollments', admin, ({ args }) => {
  row('cohorts', args[0])
  return only('cohort-enrollments', 'cohort_id', args[0]).map(e => {
    const stu = table('students').find(s => s.id === e.student_id)
    return { ...e, student_name: text(stu?.name), email: text(stu?.email) }
  })
})
post('/admin/cohorts/preview', admin, ({ body }) => {
  const { total_candidates, valid, conflicts } = evaluateDemoSeries(body)
  return { total_candidates, valid, conflicts }
})
post('/admin/cohorts', admin, ({ body }) => {
  const { uniqueWeekdays, roomId, valid, conflicts } = evaluateDemoSeries(body)
  if ((body.conflict_policy ?? 'SKIP') === 'FAIL' && conflicts.length > 0) conflict(conflicts[0].reason)
  if (!valid.length) conflict(conflicts[0]?.reason ?? 'NO_VALID_SESSIONS')
  const totalPts = minor(body.total_points)
  const ptsPerSession = demoSplitPoints(totalPts, valid.length)
  const cohort = insert('cohorts', {
    max_leave_count:body.max_leave_count ?? 0, makeup_valid_days:body.makeup_valid_days ?? 30, makeup_category:body.makeup_category || null,
    name: text(body.name).trim(), description: text(body.description).trim(),
    course_id: body.course_id, scheduled_teacher_id: body.scheduled_teacher_id, room_id: roomId,
    capacity: Number(body.capacity), min_students: Number(body.min_students ?? 0),
    pricing_mode: body.pricing_mode ?? 'HYBRID', total_points: totalPts.toString(),
    direct_price_minor: body.direct_price_minor ?? null, early_bird_price_minor: body.early_bird_price_minor ?? null,
    early_bird_until: body.early_bird_until ?? null, weekdays: uniqueWeekdays,
    start_minute: Number(body.start_minute), duration_minutes: Number(body.duration_minutes),
    start_date: body.start_date, end_date: body.end_date, enrollment_deadline: body.enrollment_deadline ?? null,
    allow_drop_in: body.allow_drop_in === true, cancel_hours: Number(body.cancel_hours ?? 24), status: 'OPEN',
  })
  if (cohort.pricing_mode !== 'POINTS_ONLY' && cohort.direct_price_minor) {
    const fixedUntil = new Date(date(valid[valid.length - 1].ends_at) + Math.max(7, cohort.max_leave_count ? cohort.makeup_valid_days : 0) * DAY).toISOString()
    cohort.direct_plan_id = insert('card-plans', { name: '[期班] ' + cohort.name, price_minor: cohort.direct_price_minor, grant_points: cohort.total_points, category: '__COHORT__:' + cohort.id, plan_kind: 'COHORT', activation_mode: 'FIXED_PERIOD', fixed_from: offset(-1), fixed_until: fixedUntil, active: true }).id
    if (cohort.early_bird_price_minor) {
      cohort.early_bird_plan_id = insert('card-plans', { name: '[期班早鳥] ' + cohort.name, price_minor: cohort.early_bird_price_minor, grant_points: cohort.total_points, category: '__COHORT__:' + cohort.id, plan_kind: 'COHORT', activation_mode: 'FIXED_PERIOD', fixed_from: offset(-1), fixed_until: fixedUntil, active: true }).id
    }
  }
  const created_ids = valid.map((item, i) => insert('sessions', {
    course_id: body.course_id, scheduled_teacher_id: body.scheduled_teacher_id, actual_teacher_id: body.scheduled_teacher_id,
    room_id: roomId, starts_at: item.starts_at, ends_at: item.ends_at, capacity: Number(body.capacity),
    points_cost_override: ptsPerSession[i].toString(), cancel_hours: Number(body.cancel_hours ?? 24), status: 'PUBLISHED',
    session_kind: 'COHORT', cohort_id: cohort.id, pricing_mode: cohort.pricing_mode, allow_drop_in: cohort.allow_drop_in,
    direct_price_minor: cohort.direct_price_minor, early_bird_price_minor: cohort.early_bird_price_minor, early_bird_until: cohort.early_bird_until,
    direct_plan_id: cohort.direct_plan_id ?? null, early_bird_plan_id: cohort.early_bird_plan_id ?? null,
  }).id)
  return { cohort, created_count: created_ids.length, created_ids, skipped: conflicts.map(({ date: d, reason }) => ({ date: d, reason })) }
})
post('/cohorts/:id/enroll/preview', st, ctx => demoEnrollCohort(ctx.args[0], student(ctx), true))
post('/cohorts/:id/enroll', st, ctx => demoEnrollCohort(ctx.args[0], student(ctx), false))
post('/cohorts/:id/order', st, ctx => {
  const cohort = row('cohorts', ctx.args[0])
  if (cohort.status !== 'OPEN' || cohort.pricing_mode === 'POINTS_ONLY') conflict('此期班不支援學費直購。')
  const { is_early_bird } = demoResolvePricing(cohort)
  const planId = (is_early_bird && cohort.early_bird_plan_id) ? cohort.early_bird_plan_id : cohort.direct_plan_id
  const { plan, coupon, amounts } = quoteOrder({ ...ctx, body: { plan_id: planId, coupon_code: ctx.body.coupon_code } })
  const qr = twqr('012', '0000000000000001', minor(amounts.total_minor))
  if (coupon) row('coupons', coupon.id).redeemed_count++
  return { ...insert('orders', { plan_id: plan.id, plan_snapshot: structuredClone(plan), student_id: student(ctx), cohort_id: cohort.id, ...amounts, status: 'PENDING_PAYMENT', bank_account_id: 'demo-012', twqr: qr }), is_early_bird }
})
post('/admin/cohorts/:id/withdraw', admin, ({ args, body }) => {
  row('cohorts', args[0])
  assert(text(body.reason).trim(), '請填寫退班原因。')
  const enr = only('cohort-enrollments', 'cohort_id', args[0]).find(e => e.student_id === body.student_id && e.status === 'ENROLLED') ?? missing()
  const cohortSessionIds = new Set(only('sessions', 'cohort_id', args[0]).filter(s => isSessionOpen(s.status) && date(s.starts_at) > Date.now()).map(s => s.id))
  let cancelled = 0, refundedPts = 0n, refundedVal = 0n
  for (const bk of only('bookings', 'student_id', enr.student_id)) {
    if (bk.status !== 'CONFIRMED' || !cohortSessionIds.has(bk.session_id)) continue
    bk.status = 'CANCELLED'
    settleBooking(bk, true)
    cancelled++; refundedPts += minor(bk.points_charged); refundedVal += minor(bk.value_charged_minor)
  }
  enr.status = 'WITHDRAWN'
  return { cohort_id: args[0], student_id: enr.student_id, cancelled_sessions: cancelled, refunded_points: refundedPts.toString(), refunded_value_minor: refundedVal.toString() }
})
post('/admin/cohorts/:id/cancel', admin, ({ args, body }) => {
  assert(text(body.reason).trim(), '請填寫流班原因。')
  const cohort = row('cohorts', args[0])
  cohort.status = 'CANCELLED'
  const cancelledIds: string[] = []
  for (const s of only('sessions', 'cohort_id', cohort.id)) {
    if (isSessionOpen(s.status) && date(s.starts_at) > Date.now() && cancelSession(s, true)) cancelledIds.push(s.id)
  }
  for (const e of only('cohort-enrollments', 'cohort_id', cohort.id)) if (e.status === 'ENROLLED') e.status = 'CANCELLED'
  return { cohort_id: cohort.id, cancelled_sessions: cancelledIds.length, cancelled_session_ids: cancelledIds }
})
read('/special-classes', 'USER', () => demoListSpecials(true))
read('/admin/special-classes', admin, () => demoListSpecials(false))
post('/admin/special-classes', admin, ({ body }) => {
  const actual = checkSession(body)
  const course = row('courses', body.course_id)
  const resolved = cancellationSettings(body, course)
  const sess = insert('sessions', {
    course_id: body.course_id, scheduled_teacher_id: body.scheduled_teacher_id, actual_teacher_id: actual,
    room_id: body.room_id || null, starts_at: body.starts_at, ends_at: body.ends_at, capacity: Number(body.capacity),
    points_cost_override: body.points_cost_override ?? null, cancel_hours: Number(body.cancel_hours ?? 24), status: 'PUBLISHED',
    session_kind: 'SPECIAL', pricing_mode: body.pricing_mode ?? 'HYBRID', allow_drop_in: true,
    special_title: text(body.special_title).trim(), special_description: text(body.special_description).trim(),
    guest_teacher_name: body.guest_teacher_name || null,
    direct_price_minor: body.direct_price_minor ?? null, early_bird_price_minor: body.early_bird_price_minor ?? null,
    early_bird_until: body.early_bird_until ?? null, ...resolved,
  })
  const effectivePts = text(sess.points_cost_override ?? course.points_cost)
  if (sess.pricing_mode !== 'POINTS_ONLY' && sess.direct_price_minor) {
    const fixedUntil = new Date(date(sess.ends_at) + 7 * DAY).toISOString()
    sess.direct_plan_id = insert('card-plans', { name: '[特別課] ' + sess.special_title, price_minor: sess.direct_price_minor, grant_points: effectivePts, category: '__SPECIAL__:' + sess.id, plan_kind: 'SPECIAL', activation_mode: 'FIXED_PERIOD', fixed_from: offset(-1), fixed_until: fixedUntil, active: true }).id
    if (sess.early_bird_price_minor) {
      sess.early_bird_plan_id = insert('card-plans', { name: '[特別課早鳥] ' + sess.special_title, price_minor: sess.early_bird_price_minor, grant_points: effectivePts, category: '__SPECIAL__:' + sess.id, plan_kind: 'SPECIAL', activation_mode: 'FIXED_PERIOD', fixed_from: offset(-1), fixed_until: fixedUntil, active: true }).id
    }
  }
  return { ...sessionInfo(sess), ...demoResolvePricing(sess) }
})
post('/special-classes/:id/order', st, ctx => {
  const sess = row('sessions', ctx.args[0])
  if (sess.session_kind !== 'SPECIAL' || !isSessionOpen(sess.status) || sess.pricing_mode === 'POINTS_ONLY') conflict('此特別課不支援直購。')
  const { is_early_bird } = demoResolvePricing(sess)
  const planId = (is_early_bird && sess.early_bird_plan_id) ? sess.early_bird_plan_id : sess.direct_plan_id
  const { plan, coupon, amounts } = quoteOrder({ ...ctx, body: { plan_id: planId, coupon_code: ctx.body.coupon_code } })
  const qr = twqr('012', '0000000000000001', minor(amounts.total_minor))
  if (coupon) row('coupons', coupon.id).redeemed_count++
  return { ...insert('orders', { plan_id: plan.id, plan_snapshot: structuredClone(plan), student_id: student(ctx), special_session_id: sess.id, ...amounts, status: 'PENDING_PAYMENT', bank_account_id: 'demo-012', twqr: qr }), is_early_bird }
})


const waiverTemplate = () => table('waiver-templates').find(item => item.active) ?? missing()
function waiverStatus(studentId: string) {
  const current = waiverTemplate()
  const signed = only('waiver-signatures', 'student_id', studentId)[0] ?? null
  return { current, signed, needs_signing: signed?.version !== current.version }
}
function signDemoWaiver(studentId: string, version: unknown) {
  const current = waiverTemplate()
  if (version !== current.version) throw new DemoError(409, 'WAIVER_VERSION_MISMATCH')
  return only('waiver-signatures', 'student_id', studentId).find(item => item.version === version)
    ?? insert('waiver-signatures', { student_id: studentId, template_id: current.id, version, agreed_at: clock() })
}
read('/public/waiver', 'PUBLIC', waiverTemplate)
read('/me/waiver', st, ctx => waiverStatus(student(ctx)))
post('/me/waiver/sign', st, ctx => signDemoWaiver(student(ctx), ctx.body.version))
post('/auth/register', 'PUBLIC', ({ body }) => {
  const email = text(body.email).trim().toLowerCase()
  assert(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && text(body.name).trim().length > 0, '請填寫姓名與有效電子郵件。')
  assert(typeof body.password === 'string' && body.password.length >= 12 && body.password.length <= 256, '密碼需為 12 至 256 字元。')
  assert(body.waiver_accepted === true, '請先閱讀並同意切結書。')
  if (table('accounts').some(item => item.email === email)) throw new DemoError(409, 'CONFLICT', 'EMAIL_EXISTS')
  const current = waiverTemplate()
  if (body.waiver_version !== undefined && body.waiver_version !== current.version) throw new DemoError(409, 'WAIVER_VERSION_MISMATCH')
  const pupil = person('students', text(body.name).trim(), email, true, text(body.phone).trim() || undefined)
  Object.assign(pupil, { health_note: text(body.health_note), emergency_contact_name: body.emergency_contact_name ?? null, emergency_contact_phone: body.emergency_contact_phone ?? null })
  const waiver = signDemoWaiver(pupil.id, current.version)
  const account = row('accounts', pupil.user_id)
  setNames(account, body.name, body.nickname)
  account.password = body.password
  loginId = account.id
  csrf = uuid()
  return { ...auth(), student: pupil, waiver, waiver_version: current.version }
})

function newDemoCheckin(booking: Row) {
  const session = row('sessions', booking.session_id)
  if (booking.status !== 'CONFIRMED' || !isSessionOpen(session.status) || date(session.ends_at) < Date.now()) return missing()
  const expires = Date.now() + 300000
  const codes = table('checkin-codes')
  tables['checkin-codes'] = codes.filter(item => item.expires > Date.now() - DAY)
  // Opaque, randomly generated demo codes are checked only against the in-memory table.
  const sample = (length: number) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(length))))
    .replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
  const entry = insert('checkin-codes', { booking_id: booking.id, expires, token: 'cb1.' + sample(145) + '.' + sample(32),
    compact_token: 'cb2.' + sample(52) + '.' + sample(16) })
  return { token: entry.token, compact_token:entry.compact_token, booking_id: booking.id, session_id: session.id, starts_at: session.starts_at,
    ends_at: session.ends_at, expires_at: new Date(expires).toISOString(), ttl_seconds: 300 }
}
export function demoCheckinToken(): string {
  const account = table('accounts').find(item => item.id === loginId)
  if (!account || !(account.roles.includes('TEACHER') || canManage(account.roles, '/admin/checkin/scan', true))) return forbidden()
  const booking = table('bookings').find(item => item.demo_checkin === true)
  return booking ? newDemoCheckin(booking).compact_token : missing()
}
read('/me/bookings/:id/checkin-qr', st, ctx => newDemoCheckin(belongs(row('bookings', ctx.args[0]), 'student_id', student(ctx))))
function scanDemoCheckin(ctx: Context, teacherOnly: boolean) {
  const code = text(ctx.body.token).trim()
  const token = table('checkin-codes').find(item => item.token === code || item.compact_token === code)
  if (!token) throw new DemoError(400, 'INVALID_CHECKIN_TOKEN')
  if (token.expires <= Date.now()) throw new DemoError(400, 'CHECKIN_TOKEN_EXPIRED')
  const booking = row('bookings', token.booking_id)
  const session = row('sessions', booking.session_id)
  if (teacherOnly && session.actual_teacher_id !== teacher(ctx)) return forbidden()
  if (booking.status !== 'CONFIRMED' || !isSessionOpen(session.status)) return missing()
  if (Date.now() < date(session.starts_at) - 45 * 60000) throw new DemoError(409, 'CHECKIN_TOO_EARLY')
  if (Date.now() > date(session.ends_at)) throw new DemoError(409, 'SESSION_ENDED')
  const pupil = row('students', booking.student_id)
  const already_checked_in = booking.attendance_status === 'ATTENDED'
  if (!already_checked_in) booking.checked_at = clock()
  booking.attendance_status = 'ATTENDED'
  const is_first_visit = !only('bookings', 'student_id', pupil.id).some(item => item.status === 'ATTENDED' && date(item.starts_at) < date(booking.starts_at))
  const info = sessionInfo(session)
  const masked_name = demoMaskName(pupil.name)
  const result = { checked_in:true, already_checked_in, booking_id:booking.id, session_id:session.id,
    course_name:info.name, room_name:info.room_name, teacher_name:info.teacher_name, masked_name, starts_at:session.starts_at, ends_at:session.ends_at }
  if (!teacherOnly && (kiosk || ctx.body.kiosk === true)) return { ...result, kiosk:true, student_name:masked_name, is_first_visit:false }
  return { ...result, ...rosterIdentity(pupil), student_id:pupil.id, student_name:pupil.name, member_no:pupil.member_no ?? null, health_note:pupil.health_note ?? '', is_first_visit }
}
function demoMaskName(value: string) {
  const chars = [...value.trim()]
  if (chars.length < 2) return '○'
  return chars.length === 2 ? chars[0] + '○' : chars[0] + '○'.repeat(chars.length - 2) + chars.at(-1)
}
read('/admin/checkin/today', admin, () => {
  const today = day()
  const attended = table('bookings').filter(item => ['CONFIRMED','ATTENDED'].includes(item.status) && (item.attendance_status === 'ATTENDED' || item.status === 'ATTENDED'))
  const sessions = table('sessions').filter(item => item.status !== 'CANCELLED' && day(item.starts_at) === today).sort((a,b) => date(a.starts_at) - date(b.starts_at)).map(item => {
    const info = sessionInfo(item)
    return { id:item.id, course_name:info.name, special_title:item.special_title ?? null, teacher_name:info.teacher_name, room_name:info.room_name,
      starts_at:item.starts_at, ends_at:item.ends_at, status:item.status, capacity:info.capacity, booked_count:info.booked_count,
      checked_in_count:attended.filter(booking => booking.session_id === item.id).length,
      window_open:item.status === 'PUBLISHED' && Date.now() >= date(item.starts_at) - 45*60000 && Date.now() <= date(item.ends_at) }
  })
  const recent_checkins = attended.filter(item => item.checked_at && day(item.checked_at) === today && row('sessions', item.session_id).status !== 'CANCELLED')
    .sort((a,b) => date(b.checked_at) - date(a.checked_at)).slice(0,15).map(item => {
      const info = sessionInfo(row('sessions',item.session_id))
      const pupil = row('students',item.student_id)
      if (kiosk) return { booking_id:item.id, session_id:item.session_id, course_name:info.name, room_name:info.room_name,
        masked_name:demoMaskName(pupil.name), checked_at:item.checked_at }
      return { ...rosterIdentity(pupil), booking_id:item.id, session_id:item.session_id, course_name:info.name, room_name:info.room_name, student_name:pupil.name,
        member_no:pupil.member_no ?? null, masked_name:demoMaskName(pupil.name), checked_at:item.checked_at }
    })
  return { taipei_date:today, sessions, recent_checkins }
})
post('/admin/checkin/scan', admin, ctx => scanDemoCheckin(ctx, false))
post('/teachers/me/checkin/scan', te, ctx => scanDemoCheckin(ctx, true))

export function demoPrivateCourses() {
  return table('courses').filter(item => item.type === 'ONE_ON_ONE' && item.active !== false)
    .map(item => ({ id: item.id, name: text(item.name), type: text(item.type) }))
}
read('/admin/teacher-courses', admin, () => table('teacher-courses').map(item => {
  const course = row('courses', item.course_id)
  return { ...item, teacher_name: row('teachers', item.teacher_id).name, course_name: course.name, course_type: course.type, duration_minutes: course.duration_minutes, points_cost: course.points_cost }
}))
post('/admin/teacher-courses', admin, ({ body }) => {
  const instructor = row('teachers', body.teacher_id)
  const course = row('courses', body.course_id)
  assert(instructor.active !== false && course.active !== false, '老師與課程須已啟用。')
  if (only('teacher-courses', 'teacher_id', instructor.id).some(item => item.course_id === course.id)) conflict('已存在此師資配對。')
  return insert('teacher-courses', { teacher_id: instructor.id, course_id: course.id })
})
on('DELETE', '/admin/teacher-courses/:id', admin, ({ args }) => {
  const pairing = row('teacher-courses', args[0])
  remove('teacher-courses', pairing.id)
  return { id: pairing.id }
})
function demoPrivateCourse(id: unknown) {
  const course = table('courses').find(item => item.id === id && item.active !== false && item.type === 'ONE_ON_ONE')
  if (!course) throw new DemoError(400, 'NOT_ONE_ON_ONE_COURSE')
  return course
}
const demoOpenRooms = () => table('rooms').filter(item => item.active !== false && item.capacity >= 1).sort((a,b) => text(a.name).localeCompare(text(b.name), 'zh-TW') || a.id.localeCompare(b.id))
function demoRoomFree(room: Row, start: number, end: number) {
  return !only('sessions', 'room_id', room.id).some(item => item.status !== 'CANCELLED' && date(item.starts_at) < end && date(item.ends_at) > start)
}
function demoTeacherFree(instructor: Row, start: number, end: number) {
  return !only('sessions','actual_teacher_id',instructor.id).some(item => item.status !== 'CANCELLED' && date(item.starts_at) < end && date(item.ends_at) > start)
    && !only('time-offs','teacher_id',instructor.id).some(item => item.active && date(item.starts_at) < end && date(item.ends_at) > start)
}
function demoListSlots(ctx: Context) {
  const course = demoPrivateCourse(ctx.query.get('course_id'))
  const selectedDate = text(ctx.query.get('date'))
  const midnight = date(selectedDate + 'T00:00:00+08:00')
  assert(/^\d{4}-\d\d-\d\d$/.test(selectedDate) && Number.isFinite(midnight) && day(new Date(midnight).toISOString()) === selectedDate, '請填寫有效的台北日期。')
  const weekday = new Date(selectedDate + 'T00:00:00Z').getUTCDay()
  const rooms = demoOpenRooms()
  const requested = ctx.query.get('teacher_id')
  const slots: { teacher_id: string; teacher_name: string; teacher_specialties: string; starts_at: string; ends_at: string; points_cost: string; available_rooms: Record<string, unknown>[] }[] = []
  const found = new Set<string>()
  for (const pairing of only('teacher-courses', 'course_id', course.id)) {
    const instructor = row('teachers', pairing.teacher_id)
    if (instructor.active === false || (requested && instructor.id !== requested)) continue
    const rule = only('price-rules', 'teacher_id', instructor.id).find(item => item.course_id === course.id)
    const periods = only('availability', 'teacher_id', instructor.id).filter(item => item.active && item.weekday === weekday)
    for (const period of periods) {
      for (let minute = Number(period.start_minute); minute + Number(course.duration_minutes) <= period.end_minute; minute += 30) {
        const start = midnight + minute * 60000, end = start + course.duration_minutes * 60000
        const key = instructor.id + ':' + start
        if (found.has(key) || start <= Date.now() || !demoTeacherFree(instructor, start, end) || demoBookingState({ ...demoWindowPolicy(course), starts_at:new Date(start).toISOString() })) continue
        const free = rooms.filter(room => demoRoomFree(room, start, end)).map(room => ({ id: room.id, name: room.name, capacity: room.capacity }))
        if (rooms.length && !free.length) continue
        found.add(key)
        slots.push({ teacher_id: instructor.id, teacher_name: instructor.name, teacher_specialties: instructor.specialties ?? '',
          starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString(), points_cost: text(rule?.points_cost ?? course.points_cost), available_rooms: free })
      }
    }
  }
  slots.sort((a,b) => date(a.starts_at) - date(b.starts_at) || a.teacher_name.localeCompare(b.teacher_name, 'zh-TW'))
  return { course: publicFields(course, ['id','name','category','duration_minutes','points_cost',...bookingPolicyKeys]), date: selectedDate, room_required: rooms.length > 0, slots }
}
read('/public/appointments/courses', 'PUBLIC', () =>
  table('courses')
    .filter(item => item.active !== false && item.type === 'ONE_ON_ONE')
    .map(item => publicFields(item, ['id', 'name', 'category', 'type', 'duration_minutes', 'points_cost'])),
)
read('/public/appointments/slots', 'PUBLIC', demoListSlots)
read('/appointments/slots', st, demoListSlots)
post('/appointments/book', st, ctx => {
  const course = demoPrivateCourse(ctx.body.course_id)
  const instructor = row('teachers', ctx.body.teacher_id)
  if (instructor.active === false || !only('teacher-courses','teacher_id',instructor.id).some(item => item.course_id === course.id)) throw new DemoError(409, 'TEACHER_NOT_QUALIFIED')
  const start = date(ctx.body.starts_at), end = start + course.duration_minutes * 60000
  assert(Number.isFinite(start) && start > Date.now(), '請選擇未來的私教時段。')
  const local = new Date(start + 8 * 3600000)
  const endLocal = new Date(end + 8 * 3600000)
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes() + (local.getUTCSeconds() + local.getUTCMilliseconds() / 1000) / 60
  const endMinutes = (end - start) / 60000 + minutes
  const available = only('availability','teacher_id',instructor.id).some(item => item.active && item.weekday === local.getUTCDay() && minutes >= item.start_minute && endMinutes <= item.end_minute)
  if (!available || endLocal.getUTCDate() !== local.getUTCDate() && endMinutes > 1440 || !demoTeacherFree(instructor, start, end)) throw new DemoError(409, 'UNAVAILABLE')
  const rooms = demoOpenRooms()
  const chosen = rooms.find(item => (!ctx.body.room_id || item.id === ctx.body.room_id) && demoRoomFree(item, start, end))
  if (!chosen && (rooms.length || ctx.body.room_id)) throw new DemoError(409, 'NO_ROOM_AVAILABLE')
  const session = insert('sessions', { ...demoWindow({ ...demoWindowPolicy(course), starts_at:ctx.body.starts_at }), course_id: course.id, room_id: chosen?.id ?? null, scheduled_teacher_id: instructor.id, actual_teacher_id: instructor.id,
    starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString(), capacity: 1, cancel_hours: 12, status: 'PUBLISHED' })
  const booking = confirmBooking(student(ctx), session)
  return { session: { ...session, booked_count: 1 }, booking }
})

read('/admin/cards/:id/freezes', admin, ({ args }) => only('card-freezes','card_id',args[0]))
function freezeDemoCard(card: Row, freezeDays: number, reason: string, actor: string) {
  if (card.status !== 'ACTIVE' || date(card.expires_at) <= Date.now() || minor(card.reserved_points) !== 0n || minor(card.balance_points) <= 0n) conflict('僅能凍結有效、有餘額且無保留點數的課卡。')
  const now = Date.now()
  const freeze = insert('card-freezes', { card_id: card.id, frozen_at: new Date(now).toISOString(), planned_resume_at: new Date(now + freezeDays * DAY).toISOString(),
    old_expiry: card.expires_at, status: 'ACTIVE', reason, actor_id: actor })
  card.status = 'FROZEN'
  return { card, freeze }
}
function resumeDemoCard(card: Row, reason: string, actor: string) {
  const freeze = only('card-freezes','card_id',card.id).find(item => item.status === 'ACTIVE')
  if (card.status !== 'FROZEN' || !freeze) return conflict('課卡目前未凍結。')
  const planned = Math.round((date(freeze.planned_resume_at) - date(freeze.frozen_at)) / DAY)
  const extended_days = Math.min(planned, Math.max(1, Math.ceil((Date.now() - date(freeze.frozen_at)) / DAY)))
  const new_expiry = new Date(date(freeze.old_expiry) + extended_days * DAY).toISOString()
  Object.assign(freeze, { status: 'RESUMED', resumed_at: clock(), new_expiry, resume_reason: reason, resume_actor_id: actor })
  Object.assign(card, { status: 'ACTIVE', expires_at: new_expiry })
  return { card, freeze, extended_days }
}
post('/admin/cards/:id/freeze', admin, ({ args, body, actor }) => {
  requireReason(body)
  const days = Number(body.freeze_days)
  assert(Number.isInteger(days) && days >= 1 && days <= 180, '凍結天數須為 1 至 180 天。')
  return freezeDemoCard(row('cards', args[0]), days, text(body.reason), actor!.id)
})
post('/admin/cards/:id/unfreeze', admin, ({ args, body, actor }) => {
  requireReason(body)
  return resumeDemoCard(row('cards', args[0]), text(body.reason), actor!.id)
})

function publicStudio() {
  const value = table('studio-settings')[0]
  return publicFields(value, [...Object.keys(studioDefaults), 'updated_at'])
}
read('/public/settings','PUBLIC',publicStudio)
read('/admin/settings',admin,() => table('studio-settings')[0])
on('PATCH','/admin/settings',admin,({ body, actor }) => {
  assert(!('logo_style' in body || 'logo_text' in body), '教室官方圖標已鎖定，不可修改。')
  const current = table('studio-settings')[0]
  const changes = Object.fromEntries(Object.keys(studioDefaults).filter(key => key in body).map(key => [key, typeof body[key] === 'string' ? body[key].trim() : body[key]]))
  const next = { ...current,...changes }
  const limits = { studio_subtitle:120, contact_phone:60, contact_address:200, business_hours:200, announcement_banner:240 }
  for (const [key,limit] of Object.entries(limits)) assert(typeof next[key] === 'string' && next[key].length <= limit, '設定文字長度超過上限。')
  assert(['FOREST','TERRACOTTA','OCEAN','PLUM','SLATE','ESPRESSO','CUSTOM'].includes(next.theme_preset), '主題代碼無效。')
  assert(['AUTO','LIGHT','DARK'].includes(next.default_color_mode), '預設色彩模式無效。')
  assert(['ROUNDED','BALANCED','SHARP'].includes(next.border_radius_style), '圓角風格無效。')
  if (next.theme_preset === 'CUSTOM' && !validHex(next.custom_primary_hex)) throw new DemoError(400,'INVALID','CUSTOM_THEME_COLOR_REQUIRED')
  assert(text(next.studio_name).length >= 1 && text(next.studio_name).length <= 60, '教室名稱長度需為 1–60 字。')
  assert(Number.isInteger(next.booking_cancel_hours_default) && next.booking_cancel_hours_default >= 0 && next.booking_cancel_hours_default <= 720, '免費取消時間需為 0–720 小時。')
  for (const key of ['custom_primary_hex','custom_accent_hex']) {
    if (next[key] !== null) { assert(validHex(next[key]), '請輸入合法的 Hex 色碼。'); next[key] = text(next[key]).toUpperCase() }
  }
  return Object.assign(current,next,{ updated_at:clock(),updated_by:actor!.id })
})
read('/admin/waiver-templates',admin,() => table('waiver-templates').map(item => ({
  ...item, signed_count:only('waiver-signatures','template_id',item.id).length,
})).sort((a,b) => Number((b as Row).version) - Number((a as Row).version)))
post('/admin/waiver-templates',admin,({ body }) => {
  const title = text(body.title).trim(), content = text(body.content).trim()
  assert(title.length > 0 && title.length <= 120 && content.length >= 10 && content.length <= 20000, '請檢查標題與切結書全文。')
  const version = Math.max(0,...table('waiver-templates').map(item => Number(item.version))) + 1
  for (const item of table('waiver-templates')) item.active = false
  return { ...insert('waiver-templates',{ title,content,version,active:true }),signed_count:0 }
})
function receiptSnapshot(order: Row) {
  if (order.status !== 'FULFILLED') throw new DemoError(409,'CONFLICT','ORDER_NOT_FULFILLED')
  const paid = only('payments','order_id',order.id)[0] ?? missing()
  const card = row('cards',order.card_id)
  const pupil = row('students',order.student_id)
  const refunds = only('refund-requests','payment_id',paid.id)
  const amount = (status:string) => refunds.filter(item => item.status === status).reduce((sum,item) => sum+minor(item.amount_minor),0n)
  const approved = amount('APPROVED'), sent = amount('PAID'), total = approved+sent
  return {
    receipt_no:order.receipt_no, issued_at:paid.created_at, buyer_title:'', buyer_tax_id:'', reprint_count:0,
    studio:publicFields(publicStudio(),['studio_name','studio_subtitle','contact_phone','contact_address','business_hours']),
    order:{ ...publicFields(order,['id','created_at','status','subtotal_minor','discount_minor','total_minor','coupon_code','cohort_id','special_session_id']),plan_name:order.plan_snapshot?.name ?? '',plan_kind:order.plan_snapshot?.plan_kind ?? 'GENERAL' },
    student:{ ...publicFields(pupil,['id','name','email','phone']),member_no:pupil.member_no ?? null },
    payment:{ ...publicFields(paid,['id','method','amount_minor','reference']),paid_at:paid.created_at,last5:order.last5 ?? null },
    card:publicFields(card,['id','status','original_points','balance_points','valid_from','expires_at','activate_by']),
    refund_summary:{ approved_refund_minor:approved.toString(),paid_refund_minor:sent.toString(),total_refunded_minor:total.toString(),net_paid_minor:(minor(paid.amount_minor)-total).toString() },
  }
}
function demoReceipt(order:Row) {
  const snapshot = only('receipts','order_id',order.id)[0] ?? missing()
  const { card, refund_summary } = receiptSnapshot(order)
  return { ...snapshot, card, refund_summary }
}
for (const base of ['/me','/admin']) {
  const role = base === '/me' ? st : admin
  function orderFor(ctx:Context) {
    const order = row('orders', ctx.args[0])
    return base === '/me' ? belongs(order,'student_id',student(ctx)) : order
  }
  on('PATCH',base + '/orders/:id/receipt/buyer',role,ctx => {
    const order = orderFor(ctx)
    const receipt = only('receipts','order_id',order.id)[0] ?? missing()
    if (ctx.body.buyer_tax_id !== undefined) {
      const tax = text(ctx.body.buyer_tax_id).trim()
      if (tax && !/^\d{8}$/.test(tax)) throw new DemoError(400,'INVALID','INVALID_TAX_ID')
      receipt.buyer_tax_id = tax
    }
    if (ctx.body.buyer_title !== undefined) {
      const title = text(ctx.body.buyer_title).trim()
      assert(title.length <= 120, '抬頭最多 120 字')
      receipt.buyer_title = title
    }
    return demoReceipt(order)
  })
  read(base + '/orders/:id/payment-info',role,ctx => {
    const order = orderFor(ctx)
    if (!['PENDING_PAYMENT','PENDING_REVIEW'].includes(order.status)) throw new DemoError(409,'ORDER_NOT_PAYABLE')
    const bank = order.bank_account_id === 'demo-012'
    return {order_id:order.id, ...publicFields(order,['status','total_minor','hold_expires_at','payment_due_at','last5','transfer_at']),
      bank_code:bank ? '012' : null, bank_account:bank ? '0000000000000001' : null,
      twqr:bank ? twqr('012','0000000000000001',minor(order.total_minor)) : null}
  })
}
read('/me/orders/:id/receipt',st,ctx => demoReceipt(table('orders').find(item => item.id === ctx.args[0] && item.student_id === student(ctx)) ?? missing()))
read('/admin/orders/:id/receipt',admin,({ args }) => demoReceipt(row('orders',args[0])))


const fillBps = (count:number,total:number) => total ? Math.trunc(count*10000/total) : 0
function reportSeats(sessions:Row[]) {
  const total_capacity = sessions.reduce((sum,item)=>sum+sessionInfo(item).capacity,0)
  const total_booked = sessions.reduce((sum,item)=>sum+sessionInfo(item).booked_count,0)
  return { total_capacity,total_booked,fill_rate_bps:fillBps(total_booked,total_capacity) }
}
function reportAttendance(bookings:Row[]) {
  const total_attended = bookings.filter(item=>item.status==='ATTENDED').length
  const total_no_show = bookings.filter(item=>item.status==='NO_SHOW').length
  return { total_attended,total_no_show,attendance_rate_bps:fillBps(total_attended,total_attended+total_no_show) }
}
const groupBy = (rows:Row[],key:string) => {
  const groups = new Map<string,Row[]>()
  for (const row of rows) { const id=text(row[key]); const group=groups.get(id) ?? [];group.push(row);groups.set(id,group) }
  return groups
}
read('/admin/analytics/overview',admin,ctx=>{
  const to = ctx.query.get('to') ?? day()
  const from = ctx.query.get('from') ?? day(offset(-29))
  const days = (date(to)-date(from))/DAY+1
  assert([from,to].every(value=>/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date(value))) && days>=1 && days<=366,'請選擇 1 至 366 天的日期區間。')
  const inRange = (value:string) => day(value)>=from && day(value)<=to
  const finance = showFinance(ctx)
  const sessions = table('sessions').filter(item=>item.status!=='CANCELLED' && inRange(item.starts_at))
  const roster = (rows:Row[]) => {
    const ids = new Set(rows.map(item=>item.id))
    return table('bookings').filter(item=>ids.has(item.session_id) && ['CONFIRMED','ATTENDED','NO_SHOW','LATE_CANCEL'].includes(item.status))
  }
  const bookings = roster(sessions)
  const trend = (rows:{ total_booked:number; session_count:number }[])=>rows.sort((a,b)=>b.total_booked-a.total_booked || b.session_count-a.session_count)
  const top_courses = trend([...groupBy(sessions,'course_id')].map(([id,rows])=>{
    const course = row('courses',id), records=roster(rows)
    return {course_id:id,course_name:course.name,category:course.category,course_type:course.type,session_count:rows.length,...reportSeats(rows),
      total_attended:reportAttendance(records).total_attended,
      ...(finance ? { recognized_revenue_minor:records.filter(item=>item.status!=='CONFIRMED').reduce((total,item)=>total+minor(item.value_charged_minor),0n).toString() } : {})}
  })).slice(0,20)
  const teacher_performance = trend([...groupBy(sessions,'actual_teacher_id')].map(([id,rows])=>({
    teacher_id:id,teacher_name:row('teachers',id).name,session_count:rows.length,completed_count:rows.filter(item=>item.status==='COMPLETED').length,
    ...reportSeats(rows),...reportAttendance(roster(rows)),
  })))
  const weekday_heatmap = Array.from({length:7},(_,weekday)=>['MORNING','AFTERNOON','EVENING'].map((slot,index)=>{
    const rows=sessions.filter(item=>{
      const local=new Date(date(item.starts_at)+8*3600000), hour=local.getUTCHours()
      return local.getUTCDay()===weekday && (hour<12 ? 0 : hour<18 ? 1 : 2)===index
    })
    return {weekday,slot,session_count:rows.length,...reportSeats(rows)}
  })).flat()
  const churn_risk_students = table('students').flatMap(pupil=>{
    if (row('accounts',pupil.user_id).status!=='ACTIVE') return []
    const cards=only('cards','student_id',pupil.id).filter(item=>item.status==='ACTIVE' && date(item.expires_at)>Date.now() && minor(item.balance_points)>0n)
    const visits=only('bookings','student_id',pupil.id).filter(item=>row('sessions',item.session_id).status!=='CANCELLED')
    if (!cards.length || visits.some(item=>item.status==='CONFIRMED' && date(item.starts_at)>Date.now())) return []
    const last=visits.filter(item=>item.status==='ATTENDED').map(item=>text(item.starts_at)).sort().at(-1)
    const first=cards.map(item=>text(item.purchased_at ?? item.created_at)).sort()[0]
    const since=taipeiDay()-taipeiDay(date(last ?? first))
    if (since < (last ? 30 : 14)) return []
    return [{student_id:pupil.id,student_name:pupil.name,member_no:pupil.member_no ?? null,email:pupil.email,phone:pupil.phone,
      balance_points:cards.reduce((sum,item)=>sum+minor(item.balance_points),0n).toString(),
      nearest_expiry:cards.map(item=>text(item.expires_at)).sort()[0],last_attended_at:last ?? null,days_since_last_visit:since,
      ...(finance ? {available_value_minor:cards.reduce((sum,item)=>sum+minor(item.available_value_minor),0n).toString()} : {})}]
  }).sort((a,b)=>date(a.nearest_expiry)-date(b.nearest_expiry)||b.days_since_last_visit-a.days_since_last_visit).slice(0,100)
  return { from,to,taipei_today:day(),top_courses,teacher_performance,weekday_heatmap,churn_risk_students,
    summary:{ total_sessions:sessions.length,completed_sessions:sessions.filter(item=>item.status==='COMPLETED').length,...reportSeats(sessions),...reportAttendance(bookings),
      active_students_count:new Set(bookings.filter(item=>['CONFIRMED','ATTENDED'].includes(item.status)).map(item=>item.student_id)).size,
      new_students_count:table('students').filter(item=>inRange(item.created_at)).length,
      ...(finance ? {
        recognized_revenue_minor:table('journals').filter(item=>item.account==='REVENUE' && item.posting_date>=from && item.posting_date<=to).reduce((sum,item)=>sum+minor(item.credit_minor)-minor(item.debit_minor),0n).toString(),
        cash_in_minor:table('payments').filter(item=>inRange(item.created_at)).reduce((sum,item)=>sum+minor(item.amount_minor),0n).toString(),
      } : {})}
  }
})
read('/me/stats',st,ctx=>{
  const lessons=only('bookings','student_id',student(ctx)).filter(item=>row('sessions',item.session_id).status!=='CANCELLED')
  const attended=lessons.filter(item=>item.status==='ATTENDED').map(item=>row('sessions',item.session_id))
  const weekdays=new Set(attended.map(item=>monday(taipeiDay(date(item.starts_at)))))
  const now=monday(taipeiDay())
  let week=weekdays.has(now) ? now : now-7, streak=0
  while(weekdays.has(week)){ streak++; week-=7 }
  const [year,month]=day().split('-').map(Number)
  const history=Array.from({length:6},(_,index)=>{
    const monthId=new Date(Date.UTC(year,month-6+index,1)).toISOString().slice(0,7)
    return {month:monthId,attended_count:attended.filter(item=>period(item.starts_at)===monthId).length}
  })
  function favorite(key:string,entity:string) {
    return [...groupBy(attended,key)].map(([id,rows])=>({id,name:text(row(entity,id).name),attended_count:rows.length}))
      .sort((a,b)=>b.attended_count-a.attended_count||a.name.localeCompare(b.name)||a.id.localeCompare(b.id))[0] ?? null
  }
  return {total_attended:attended.length,month_attended:history.at(-1)!.attended_count,upcoming_count:lessons.filter(item=>item.status==='CONFIRMED' && date(item.starts_at)>Date.now()).length,
    total_no_show:lessons.filter(item=>item.status==='NO_SHOW').length,active_streak_weeks:streak,monthly_history:history,
    favorite_course:favorite('course_id','courses'),favorite_teacher:favorite('actual_teacher_id','teachers')}
})

function attendanceSnapshot(id: string) {
  return sessionBookings(id).map(b => [b.id, b.status, b.attendance_status ?? 'NONE'].join(':')).sort().join('\n')
}
async function digestOf(snapshot: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}
export async function demoRequest(path: string, method: string, headers: Headers, payload?: string): Promise<Response> {
  const [pathname, search = ''] = path.split('?', 2)
  const query = new URLSearchParams(search)
  const route = routes.find(item => item.method === method && item.pattern.test(pathname))
  const writing = method !== 'GET'
  let snapshot: Tables | undefined
  const sequence = signingSequence
  try {
    if (kiosk && !pathname.startsWith('/health/') && !kioskRoutes.has(method + ' ' + pathname)) throw new DemoError(403, 'KIOSK_LOCKED')
    if (!route) return missing()
    const account = table('accounts').find(item => item.id === loginId && item.status === 'ACTIVE')
    const body = payload ? JSON.parse(payload) as Data : {}
    const waive = method === 'POST' && /^\/admin\/bookings\/[^/]+\/cancel$/.test(pathname) && body.waive_late_fee === true
    if (route.role !== 'PUBLIC') {
      if (!account) throw new DemoError(401, 'UNAUTHORIZED')
      if (route.role !== 'USER' && !(route.role === 'ADMIN' ? canManage(account.roles, pathname, writing, waive) : account.roles.includes(route.role))) return forbidden()
      if (writing && headers.get('X-CSRF-Token') !== csrf) throw new DemoError(403, 'CSRF')
      if (needsReauth(method, pathname, body)) {
        const encoded = headers.get('X-Reauth-Password-B64')
        let password = headers.get('X-Reauth-Password')
        try { if (encoded) password = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0))) }
        catch { throw new DemoError(403, 'REAUTH') }
        if (password !== account.password) throw new DemoError(403, 'REAUTH')
      }
    }
    const rotating = pathname.startsWith('/admin/checkin/kiosk/')
    const keyed = writing && !rotating && !pathname.startsWith('/auth/')
    const key = headers.get('Idempotency-Key')
    const signature = rotating ? '' : method + ' ' + path + ' ' + payload
    const replayKey = (kiosk ? 'kiosk:' : '') + account?.id + ':' + key
    if (keyed) {
      if (!key || !/^[-A-Za-z0-9_.:]{8,128}$/.test(key)) throw new DemoError(400, 'IDEMPOTENCY_REQUIRED')
      const seen = replay.get(replayKey)
      if (seen) {
        if (seen.request !== signature) throw new DemoError(409, 'IDEMPOTENCY_CONFLICT')
        return Response.json(seen.response)
      }
    }
    const args = (route.pattern.exec(pathname)?.slice(1) ?? []).map(decodeURIComponent)
    if (pathname.endsWith('/complete') && body.expected_attendance_digest !== undefined) {
      const roster = attendanceSnapshot(args[0])
      const expected = await digestOf(roster)
      if (csrf !== headers.get('X-CSRF-Token')) throw new DemoError(403, 'CSRF')
      if (expected !== body.expected_attendance_digest || roster !== attendanceSnapshot(args[0])) {
        throw new DemoError(409, 'ATTENDANCE_CHANGED')
      }
    }
    if (writing) snapshot = structuredClone(tables)
    const result = route.handler({ args, body, actor: account && principal(account), method, path: pathname, query })
    if (writing && account && !pathname.startsWith('/auth/')) insert('audit', {
      seq: table('audit').length + 1, actor_id: account.id, action: method + ' ' + pathname, reason: body.reason ?? pathname,
      ip: 'browser-memory', epoch: '1', detail: { preview: true },
    })
    if (keyed) replay.set(replayKey, { request: signature, response: pathname.endsWith('/issue') || pathname.endsWith('/reset-password') ? { issued: true, code: null } : structuredClone(result) })
    if (!writing && pathname.includes('/sessions/') && pathname.endsWith('/students')) {
      const digest = await digestOf(attendanceSnapshot(args[0]))
      return Response.json(result, { headers: { 'x-attendance-digest': digest } })
    }
    return Response.json(result)
  } catch (error) {
    if (snapshot) { tables = snapshot; signingSequence = sequence }
    if (error instanceof DemoError) return Response.json({ error: error.code, message: error.message }, { status: error.status })
    if (error instanceof RangeError || error instanceof SyntaxError) return Response.json({ error: 'INVALID', message: '請檢查輸入格式。' }, { status: 400 })
    return Response.json({ error: 'INTERNAL' }, { status: 500 })
  }
}

resetDemo()
