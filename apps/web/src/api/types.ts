import type { WebRole } from '../lib/permissions'
import type { Principal, SessionDTO, AllocationDTO, BankMatch, CouponSnapshot, OrderDTO, PreviewDTO } from '@booking/shared'

export interface PersonIdentity {
  real_name?: string
  nickname?: string
  avatar_url?: string | null
}
export interface Instructor extends PersonIdentity { id: string; name: string; specialties?: string }
export interface User extends Omit<Principal, 'roles'> {
  kiosk_mode?: boolean
  roles: WebRole[]
  real_name: string
  nickname: string
  display_name: string
  avatar_mode: 'DEFAULT' | 'CUSTOM' | 'LINE'
  avatar_url: string | null
  line_linked: boolean
  line_picture_url: string | null
}
export type WebSession = Omit<SessionDTO, 'user'> & { user: User }

export interface Card {
  root_payment_id?: string | null
  order_item_id?: string | null
  id: string
  student_id: string
  plan_snapshot: { name?: string; category?: string | null; plan_kind?: string; transferred_from?: string }
  origin_transfer_id?: string | null
  balance_points: string
  reserved_points: string
  original_points: string
  available_value_minor: string
  reserved_value_minor: string
  paid_amount_minor: string
  valid_from: string | null
  activate_by: string | null
  expires_at: string | null
  status: string
}
export interface LedgerEntry {
  id: string
  sequence_no: string | number
  event_type: string
  available_points_delta: string
  reserved_points_delta: string
  available_value_delta_minor: string
  reserved_value_delta_minor: string
  allocation_id: string | null
  transfer_group_id?: string | null
  previous_hash: string | null
  entry_hash: string
  created_at?: string
}
export interface CardTransfer {
  id: string
  transfer_group_id: string
  kind: 'ROLLOVER' | 'TRANSFER'
  from_card_id: string
  to_card_id: string
  from_student_id: string
  to_student_id: string
  points: string
  amount_minor: string
  actor_id: string
  reason: string
  created_at: string
}
export interface AutoCancelSettings {
  min_attendees?: number
  auto_cancel_mode?: 'NONE' | 'HOURS_BEFORE' | 'FIXED_TIME'
  auto_cancel_hours?: number | null
  auto_cancel_days_before?: number | null
  auto_cancel_minute?: number | null
  auto_cancel_at?: string | null
}
export interface BookingWindow {
  booking_open_mode?: 'IMMEDIATE' | 'DAYS_BEFORE' | 'FIXED_TIME'
  booking_open_days_before?: number | null
  booking_open_minute?: number | null
  booking_open_at?: string | null
  booking_close_minutes_before?: number
  booking_close_at?: string | null
}
export interface Course extends BookingWindow { id: string; name: string; category: string; type: string }
export interface Session extends AutoCancelSettings, BookingWindow {
  active_holds?: number
  teacher_name?: string | null
  category?: string | null
  course_category?: string | null
  id: string
  name: string
  course_id: string
  scheduled_teacher_id: string
  actual_teacher_id: string
  room_id: string | null
  room_name?: string | null
  starts_at: string
  ends_at: string
  capacity: number
  booked_count: number
  points_cost: string
  status: string
  session_kind?: 'REGULAR' | 'COHORT' | 'SPECIAL'
  cohort_id?: string | null
  cohort_name?: string | null
  course_name?: string
  allow_drop_in?: boolean
  pricing_mode?: PricingMode
  special_title?: string | null
  special_description?: string | null
  guest_teacher_name?: string | null
  direct_price_minor?: string | null
  early_bird_price_minor?: string | null
  early_bird_until?: string | null
  active_direct_price_minor?: string | null
  is_early_bird?: boolean
}
export interface Allocation extends Omit<AllocationDTO, 'expires_at'> {
  activate: boolean
  valid_from: string | null
  expires_at: string | null
}
export interface Preview extends Omit<PreviewDTO, 'allocations'> {
  can_cancel?: boolean
  can_request_leave?: boolean
  cohort_name?: string | null
  student_id: string
  starts_at: string
  ends_at: string
  value_charged_minor: string
  allocations: Allocation[]
}
export interface Booking extends Omit<Preview, 'allocations'> {
  teacher_name?: string | null
  id: string
  status: string
  course_name?: string | null
  special_title?: string | null
  room_name?: string | null
}
export interface Waitlist {
  id: string
  session_id: string
  queue_no: string | number
  status: string
}
export interface OrderReceipt {
  buyer_title:string; buyer_tax_id:string; reprint_count:number
  receipt_no:string; issued_at:string
  studio:Pick<import('../lib/branding').StudioSettings,'studio_name'|'studio_subtitle'|'contact_phone'|'contact_address'|'business_hours'>
  student:{ name:string; member_no:string|null; email:string; phone:string|null }
  order:{ plan_name:string; subtotal_minor:string; discount_minor:string; total_minor:string; coupon_code:string|null }
  payment:{ method:string; last5:string|null; reference:string }
  card:{ original_points:string; valid_from:string|null; expires_at:string|null; activate_by:string|null }
  refund_summary:{ approved_refund_minor:string; paid_refund_minor:string; total_refunded_minor:string; net_paid_minor:string }
}
export interface Order extends Partial<Pick<OrderDTO, 'twqr'>>, Omit<OrderDTO, 'twqr'> {
  receipt_no?: string | null
  hold_expires_at?: string | null
  payment_due_at?: string | null
  bank_code?: string | null
  bank_account?: string | null
  student_id: string
  plan_name?: string | null
  student_name?: string | null
  member_no?: string | null
  payment_method?: 'CASH' | 'BANK' | null
  paid_amount_minor?: string | null
  needs_refund_review?: boolean
  bank_account_id: string | null
  last5: string | null
  transfer_at: string | null
  created_at: string
}
export interface Coupon extends CouponSnapshot {
  min_order_minor: string
  card_plan_id: string | null
  max_redemptions: number | null
  redeemed_count: number
  per_student_limit: number
  starts_at: string | null
  ends_at: string | null
  active: boolean
}
export type PlanSaleStatus = 'ON_SALE' | 'SCHEDULED' | 'ENDED' | 'INACTIVE' | 'SOLD_OUT'
export interface CardPlan {
  max_sales?: number | null
  per_student_max_sales?: number | null
  sold_count?: number
  remaining_sales?: number | null
  sale_starts_at?: string | null
  sale_ends_at?: string | null
  sale_status?: PlanSaleStatus
  active?: boolean
  first_time_only?: boolean
  id: string
  name: string
  category: string | null
  price_minor: string
  grant_points: string
  activation_mode: string
  valid_days?: number
  valid_months?: number
  activation_days?: number
  fixed_from?: string
  fixed_until?: string
}
export interface Match extends BankMatch {
  tx_date: string
  amount_minor: string
  last5: string | null
  reference: string
}
export interface Attendance extends PersonIdentity {
  booking_id: string
  name: string
  status: string | null
  member_no?: string | null
  health_note?: string | null
  is_first_visit?: boolean
}
export interface EstimateRuleSnapshot {
  rule_type?: string
  computed_minor?: string
  min_guarantee_minor?: string
  guarantee_mode?: string
  guarantee_applied?: boolean
  attended?: number
  no_show?: number
  [key: string]: unknown
}
export interface Estimate {
  session_id: string
  starts_at: string
  minutes: number
  people: number
  points: string
  revenue_minor: string
  amount_minor: string
  rule_snapshot: EstimateRuleSnapshot | null
}
export interface PayrollItem {
  id?: string
  item_type: string
  source_id: string | null
  amount_minor: string
  detail?: string | Record<string, unknown>
}
export interface Statement {
  id: string
  run_id: string
  teacher_id: string
  teacher_name?: string
  revision: number
  net_minor: string
  status?: string
  paid?: boolean
  period_start?: string
  period_end?: string
  items?: PayrollItem[]
}
export interface HealthRun {
  id: string
  result: 'PASS' | 'FAIL'
  summary: Record<string, number>
  issues?: { rule_code: string; entity_id: string | null; details: unknown }[]
  created_at?: string
}
export type Row = Record<string, unknown> & PersonIdentity & { id: string }
export interface Room { id: string; name: string; capacity: number; active?: boolean; status?: string }

export type SeriesConflictReason = 'PAST_SESSION' | 'TIME_OFF' | 'UNAVAILABLE' | 'TEACHER_CONFLICT' | 'ROOM_CONFLICT'
export interface SessionSeries extends AutoCancelSettings, BookingWindow {
  id: string
  course_id: string
  scheduled_teacher_id: string
  room_id: string | null
  capacity: number
  points_cost_override: string | null
  cancel_hours: number
  weekdays: number[]
  start_minute: number
  duration_minutes: number
  start_date: string
  end_date: string
  active: boolean
  created_at: string
  course_name: string
  teacher_name: string
  room_name: string | null
  total_sessions: number
  active_sessions: number
}
export interface SeriesPreview {
  total_candidates: number
  valid: { date: string; starts_at: string; ends_at: string }[]
  conflicts: { date: string; starts_at: string; ends_at: string; reason: SeriesConflictReason }[]
}
export interface SeriesCreateResult {
  series: Row
  created_count: number
  created_ids: string[]
  skipped: { date: string; reason: SeriesConflictReason }[]
}

export interface ErpTrialBalanceAccount {
  account: string
  name: string
  category: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE' | 'OTHER'
  normal_side: 'DEBIT' | 'CREDIT'
  opening_debit_minor: string
  opening_credit_minor: string
  period_debit_minor: string
  period_credit_minor: string
  closing_debit_minor: string
  closing_credit_minor: string
}
export interface ErpTrialBalance {
  from: string
  to: string
  accounts: ErpTrialBalanceAccount[]
  totals: {
    opening_debit_minor: string
    opening_credit_minor: string
    period_debit_minor: string
    period_credit_minor: string
    closing_debit_minor: string
    closing_credit_minor: string
  }
  balanced: boolean
}
export interface ErpIncomeStatement {
  basis: 'POSTING' | 'SERVICE'
  base_salary_prorated: boolean
  from: string
  to: string
  recognized_revenue_minor: string
  attended_revenue_minor: string
  no_show_revenue_minor: string
  late_cancel_revenue_minor: string
  other_revenue_minor: string
  teacher_session_cost_minor: string
  teacher_base_and_adj_minor: string
  total_payroll_cost_minor: string
  gross_profit_minor: string
  gross_margin_bps: number
  cash_flow_memo: {
    gross_sales_subtotal_minor: string
    coupon_discount_minor: string
    net_cash_in_minor: string
    cash_in_minor: string
    bank_in_minor: string
    payroll_paid_out_minor: string
    refunds_paid_out_minor?: string
    unallocated_bank_in_minor: string
    card_refunds_paid_minor: string
    unallocated_refunds_paid_minor: string
    net_bank_movement_minor: string
  }
}
export interface ErpDeferredRollforward {
  from: string
  to: string
  taipei_today: string
  as_of_today: boolean
  opening_available_minor: string
  opening_reserved_minor: string
  opening_total_minor: string
  additions_sales_minor: string
  additions_opening_migration_minor: string
  deductions_revenue_minor: string
  deductions_expiry_hold_minor: string
  deductions_refund_minor?: string
  other_adjustments_minor: string
  internal_transfers_volume_minor: string
  closing_available_minor: string
  closing_reserved_minor: string
  closing_total_minor: string
  live_cards_total_minor: string | null
  variance_minor: string | null
}
export interface ErpAgingBucket {
  bucket: 'EXPIRED' | 'DUE_30' | 'DUE_31_90' | 'DUE_91_180' | 'DUE_OVER_180' | 'UNACTIVATED'
  label: string
  card_count: number
  available_points: string
  reserved_points: string
  available_value_minor: string
  reserved_value_minor: string
  total_value_minor: string
  share_bps: number
}
export interface ErpAging {
  frozen_summary?: { label: string; card_count: number; total_value_minor: string; available_points?: string }
  as_of_date: string
  buckets: ErpAgingBucket[]
  totals: {
    card_count: number
    available_points: string
    reserved_points: string
    available_value_minor: string
    reserved_value_minor: string
    total_value_minor: string
    share_bps: number
  }
}
export interface ErpLedgerEntry {
  entry_id: string
  posting_date: string
  created_at: string
  kind: string
  source_id: string
  account: string
  account_name: string
  debit_minor: string
  credit_minor: string
  running_balance_minor: string | null
}
export interface ErpLedger {
  from: string
  to: string
  account: string | null
  account_name: string | null
  normal_side: 'DEBIT' | 'CREDIT' | null
  kind: string | null
  limit: number
  truncated: boolean
  opening_balance_minor: string | null
  entries: ErpLedgerEntry[]
}

export interface LineConfig {
  login_enabled: boolean
  liff_enabled: boolean
  messaging_enabled: boolean
  liff_id: string | null
}
export interface MyLineStatus extends Omit<LineConfig, 'liff_id'> {
  linked: boolean
  provider: 'LINE'
  display_name: string | null
  picture_url: string | null
  linked_at: string | null
}
export interface AdminLineStatus extends LineConfig {
  linked_users_count: number
  notifications: {
    PENDING: number
    SENT: number
    SKIPPED_UNLINKED: number
    FAILED: number
    total: number
  }
}
export interface NotificationOutboxItem {
  id: string
  user_id: string
  email: string
  channel: string
  event_type: string
  dedupe_key: string
  payload: { title?: string; body?: string; meta?: Record<string, unknown> }
  status: 'PENDING' | 'SENT' | 'SKIPPED_UNLINKED' | 'FAILED'
  attempts: number
  sent_at: string | null
  last_error: string | null
  created_at: string
}
export interface NotificationDispatchResult {
  scanned: { class_24h: number; class_2h: number; card_7d: number; card_3d: number; total: number }
  configured: boolean
  processed: number
  sent: number
  skipped_unlinked: number
  failed: number
  retried: number
}
export type AnnouncementAudience = 'ALL' | 'STUDENTS' | 'TEACHERS'
export type AnnouncementLevel = 'INFO' | 'WARNING' | 'PROMO'
export interface Announcement {
  id: string
  title: string
  body: string
  audience: AnnouncementAudience
  level: AnnouncementLevel
  pinned: boolean
  starts_at: string
  ends_at: string | null
  active: boolean
  created_by?: string | null
  created_by_email?: string | null
  created_at: string
  updated_at?: string
}

export type ParallelCheckStatus = 'CLEAN' | 'DRIFT_DETECTED'
export type ParallelItemClassification = 'POINT_DRIFT' | 'VALUE_DRIFT' | 'IDENTITY_CONFLICT' | 'ONLY_IN_LEGACY' | 'ONLY_IN_NEW' | 'MATCHED'
export type ParallelExportKind = 'students_cards_detail' | 'students_balances' | 'upcoming_bookings' | 'recent_orders'

export interface ParallelCheckSummary {
  id: string
  created_at: string
  check_date: string
  source: string
  actor_id: string
  total_legacy_students: number
  total_new_students: number
  matched_count: number
  drift_count: number
  only_legacy_count: number
  only_new_count: number
  legacy_total_points: string
  new_total_points: string
  points_diff: string
  status: ParallelCheckStatus
  note: string
}
export interface ParallelCompareItem {
  classification: ParallelItemClassification
  legacy_value_minor?: string
  new_value_minor?: string
  value_diff_minor?: string
  csv_line?: number
  legacy_student_id?: string
  legacy_id_student_id?: string
  email_student_id?: string
  student_id: string | null
  legacy_id: string | null
  email: string | null
  name: string | null
  legacy_points: string
  new_points: string
  new_available_points: string
  new_reserved_points: string
  diff_points: string
  legacy_rows_merged: number
}
export interface ParallelCheckDetail extends ParallelCheckSummary {
  report: {
    value_checked?: boolean
    value_drift_count?: number
    identity_conflict_count?: number
    legacy_total_value_minor?: string
    new_total_value_minor?: string
    value_diff_minor?: string
    options: {
      points_scale: 'DECIMAL' | 'UNITS'
      include_reserved: boolean
      source: string
      csv_row_count: number
    }
    items: ParallelCompareItem[]
  }
}
export interface ParallelStatus {
  taipei_today: string
  live_summary: {
    active_students_count: number
    active_cards_count: number
    frozen_cards_count?: number
    frozen_points?: string
    frozen_value_minor?: string
    total_available_points: string
    total_reserved_points: string
    total_points: string
    total_deferred_minor: string
    upcoming_bookings_count: number
  }
  latest_reconciliation: {
    id: string
    result: 'PASS' | 'FAIL'
    created_at: string
  } | null
  latest_check: ParallelCheckSummary | null
  consecutive_clean_days: number
  cutover_ready: boolean
  cutover_grade: 'OPERATIONAL_CLEAN' | 'CUTOVER_VERIFIED' | 'NOT_READY'
  consecutive_cutover_days: number
  cutover_blockers?: string[]
  recent_checks: ParallelCheckSummary[]
}
export interface ParallelExportResult {
  truncated?: boolean
  kind: ParallelExportKind
  exported_at: string
  taipei_today: string
  filename: string
  headers: string[]
  rows: string[][]
}

export type PricingMode = 'POINTS_ONLY' | 'CASH_ONLY' | 'HYBRID'
export type GuaranteeMode = 'IF_ATTENDED' | 'ALWAYS_IF_COMPLETED'

export interface PaySimulateResult {
  payable_count: number
  attended_count: number
  people: number
  total_points: string
  revenue_minor: string
  computed_minor: string
  min_guarantee_minor: string
  guarantee_applied: boolean
  final_amount_minor: string
}
export interface Cohort {
  max_leave_count?: number
  makeup_valid_days?: number
  makeup_category?: string | null
  id: string
  name: string
  description: string
  course_id: string
  scheduled_teacher_id: string
  room_id: string | null
  capacity: number
  min_students: number
  pricing_mode: PricingMode
  total_points: string
  direct_price_minor: string | null
  early_bird_price_minor: string | null
  early_bird_until: string | null
  active_direct_price_minor: string | null
  is_early_bird: boolean
  weekdays: number[]
  start_minute: number
  duration_minutes: number
  start_date: string
  end_date: string
  enrollment_deadline: string | null
  allow_drop_in: boolean
  cancel_hours: number
  status: string
  created_at: string
  course_name: string
  teacher_name: string
  room_name: string | null
  session_count: number
  future_session_count: number
  enrolled_count: number
  remaining_seats: number
  sessions: Session[]
}
export interface CohortEnrollment {
  id: string
  cohort_id: string
  student_id: string
  student_name: string
  email: string
  payment_mode: 'POINTS' | 'DIRECT'
  order_id: string | null
  status: 'ENROLLED' | 'WITHDRAWN' | 'CANCELLED'
  points_charged: string
  value_charged_minor: string
  session_count: number
  created_at: string
}
export interface CohortEnrollPreview {
  cohort_id: string
  session_count: number
  total_points_charged: string
  total_value_charged_minor: string
  sessions: {
    session_id: string
    starts_at: string
    ends_at: string
    points_charged: string
    value_charged_minor: string
    allocations: Allocation[]
  }[]
}
export interface SpecialClass extends Session {
  course_name: string
  teacher_name: string
  room_name: string | null
  remaining_seats: number
  pricing_mode: PricingMode
  special_title: string
  special_description: string
  guest_teacher_name: string | null
  direct_price_minor: string | null
  early_bird_price_minor: string | null
  early_bird_until: string | null
  active_direct_price_minor: string | null
  is_early_bird: boolean
}

export interface RefundRequest {
  id: string
  kind: 'CARD_REFUND' | 'CARD' | 'UNALLOCATED_BANK'
  bank_reference?: string | null
  order_id: string | null
  payment_id: string | null
  card_id: string | null
  student_id: string
  student_name?: string
  email?: string
  points: string
  amount_minor: string
  status: 'APPROVED' | 'PAID'
  reason: string
  payment_method?: 'CASH' | 'BANK' | null
  reference?: string | null
  paid_at?: string | null
  created_at: string
}
export interface PeriodPrecheck {
  status: string
  elapsed: boolean
  uncompleted_sessions: number
  unsettled_bookings: number
  missing_pay_snapshots: number
  unconfirmed_payroll_runs: number
  pending_refunds: number
  unmatched_bank_entries: number
  needs_refund_review_orders: number
  summary: Record<string, number>
  result: 'PASS' | 'FAIL'
  blockers: string[]
  can_close: boolean
}
export interface MyCohortEnrollment {
  id: string
  cohort_id: string
  student_id: string
  name: string
  cohort_status: string
  start_date: string
  end_date: string
  payment_mode: 'POINTS' | 'DIRECT'
  status: 'ENROLLED' | 'WITHDRAWN' | 'CANCELLED'
  points_charged: string
  value_charged_minor: string
  session_count: number
  created_at: string
}

export interface WaiverTemplate { id: string; version: number; title: string; content: string }
export interface WaiverSignature { version: number; agreed_at: string }
export interface WaiverStatus { current: WaiverTemplate; signed: WaiverSignature | null; needs_signing: boolean }
export interface CheckinCode { token: string; compact_token?: string; starts_at: string; ends_at: string; expires_at: string; ttl_seconds: number }
export interface CheckinResult extends PersonIdentity {
  checked_in: boolean
  masked_name: string
  room_name: string | null
  teacher_name: string
  kiosk?: boolean
  already_checked_in: boolean
  student_name: string
  member_no?: string | null
  health_note?: string | null
  is_first_visit: boolean
  course_name: string
  starts_at: string
  ends_at: string
  session_id: string
}
export interface CardFreeze {
  id: string
  frozen_at: string
  planned_resume_at: string
  resumed_at?: string | null
  old_expiry: string
  new_expiry?: string | null
  reason: string
  resume_reason?: string | null
  status: string
}
export interface AppointmentSlot {
  teacher_id: string
  teacher_name: string
  teacher_specialties?: string | null
  starts_at: string
  ends_at: string
  points_cost: string
  available_rooms: Room[]
}
export interface AppointmentSlots { course: { id: string; name: string }; date: string; room_required: boolean; slots: AppointmentSlot[] }

export interface CheckinBoard {
  taipei_date: string
  sessions: { id:string; course_name:string; special_title:string|null; teacher_name:string; room_name:string|null; starts_at:string; ends_at:string; booked_count:number; checked_in_count:number; window_open:boolean }[]
  recent_checkins: (PersonIdentity & { booking_id:string; course_name:string; room_name:string|null; student_name:string; member_no:string|null; checked_at:string })[]
}
