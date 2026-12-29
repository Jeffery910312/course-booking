import type { AllocationDTO, BankMatch, CouponSnapshot, OrderDTO, PreviewDTO } from '@booking/shared'

export interface Card {
  id: string
  student_id: string
  plan_snapshot: { name?: string }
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
  previous_hash: string | null
  entry_hash: string
  created_at?: string
}
export interface AutoCancelSettings {
  min_attendees?: number
  auto_cancel_mode?: 'NONE' | 'HOURS_BEFORE' | 'FIXED_TIME'
  auto_cancel_hours?: number | null
  auto_cancel_days_before?: number | null
  auto_cancel_minute?: number | null
  auto_cancel_at?: string | null
}
export interface Session extends AutoCancelSettings {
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
}
export interface Allocation extends Omit<AllocationDTO, 'expires_at'> {
  activate: boolean
  valid_from: string | null
  expires_at: string | null
}
export interface Preview extends Omit<PreviewDTO, 'allocations'> {
  student_id: string
  starts_at: string
  ends_at: string
  value_charged_minor: string
  allocations: Allocation[]
}
export interface Booking extends Omit<Preview, 'allocations'> {
  id: string
  status: string
}
export interface Waitlist {
  id: string
  session_id: string
  queue_no: string | number
  status: string
}
export interface Order extends Partial<Pick<OrderDTO, 'twqr'>>, Omit<OrderDTO, 'twqr'> {
  student_id: string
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
export interface CardPlan {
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
export interface Attendance {
  booking_id: string
  name: string
  status: string
}
export interface Estimate {
  session_id: string
  starts_at: string
  minutes: number
  people: number
  points: string
  revenue_minor: string
  amount_minor: string
  rule_snapshot: unknown
}
export interface Statement {
  id: string
  run_id: string
  teacher_id: string
  revision: number
  net_minor: string
  status?: string
  period_start?: string
  period_end?: string
  items?: { id?: string; item_type: string; source_id: string | null; amount_minor: string }[]
}
export interface HealthRun {
  id: string
  result: 'PASS' | 'FAIL'
  summary: Record<string, number>
  issues?: { rule_code: string; entity_id: string | null; details: unknown }[]
  created_at?: string
}
export type Row = Record<string, unknown> & { id: string }
export interface Room { id: string; name: string; capacity: number; active?: boolean; status?: string }
