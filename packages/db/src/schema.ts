import { sql } from "drizzle-orm";
import {
  check,
  type AnyPgColumn,
  unique,
  customType,
  pgTable,
  uuid,
  text,
  jsonb,
  date,
  timestamp,
  smallint,
  integer,
  bigint,
  boolean,
  bigserial,
} from "drizzle-orm/pg-core";
export const claim_requests = pgTable("claim_requests", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow(),
  user_id: uuid("user_id").notNull(),
});
export const job_runs = pgTable("job_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow(),
  job_key: text("job_key").notNull(),
});
export const organizations = pgTable("organizations", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  name: text("name").notNull(),
});
export const branches = pgTable("branches", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  organization_id: uuid("organization_id").notNull(),
  name: text("name").notNull(),
});
export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  email: text("email").notNull(),
  phone: text("phone"),
  password_hash: text("password_hash"),
  status: text("status").notNull(),
  batch_id: uuid("batch_id"),
  credential_version: integer("credential_version").notNull().default(1),
  real_name: text("real_name").notNull().default(""),
  nickname: text("nickname").notNull().default(""),
  avatar_mode: text("avatar_mode").notNull().default("DEFAULT"),
  avatar_data_url: text("avatar_data_url"),
});
export const roles = pgTable("roles", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  code: text("code").notNull(),
});
export const user_roles = pgTable("user_roles", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  user_id: uuid("user_id").notNull(),
  role_id: uuid("role_id").notNull(),
});
export const auth_sessions = pgTable("auth_sessions", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  user_id: uuid("user_id").notNull(),
  token_hash: text("token_hash").notNull(),
  csrf: text("csrf").notNull(),
  expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
  scope: text("scope").notNull().default("FULL"),
  kiosk_operator_id: uuid("kiosk_operator_id"),
});
export const card_payment_sources = pgTable("card_payment_sources", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  card_id: uuid("card_id").notNull(),
  payment_id: uuid("payment_id").notNull(),
  order_id: uuid("order_id").notNull(),
  amount_cap_minor: bigint("amount_cap_minor", { mode: "bigint" }).notNull(),
  source_transfer_id: uuid("source_transfer_id"),
});
export const account_claims = pgTable("account_claims", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  user_id: uuid("user_id").notNull(),
  token_hash: text("token_hash").notNull(),
  expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
  used_at: timestamp("used_at", { withTimezone: true }),
});
export const students = pgTable("students", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  user_id: uuid("user_id").notNull(),
  name: text("name").notNull(),
  member_no: text("member_no"),
  health_note: text("health_note").notNull().default(""),
  admin_note: text("admin_note").notNull().default(""),
  emergency_contact_name: text("emergency_contact_name"),
  emergency_contact_phone: text("emergency_contact_phone"),
  birth_date: date("birth_date"),
  tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
});
export const student_dependents = pgTable("student_dependents", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  student_id: uuid("student_id").notNull(),
  name: text("name").notNull(),
  relationship: text("relationship").notNull().default(""),
  notes: text("notes").notNull().default(""),
});
export const teachers = pgTable("teachers", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  user_id: uuid("user_id").notNull(),
  name: text("name").notNull(),
  specialties: text("specialties").notNull(),
  active: boolean("active").notNull(),
});
function autoCancelColumns() {
 return {
  min_attendees:integer("min_attendees").notNull().default(0),
  auto_cancel_mode:text("auto_cancel_mode").notNull().default("NONE"),
  auto_cancel_hours:integer("auto_cancel_hours"),
  auto_cancel_days_before:integer("auto_cancel_days_before"),
  auto_cancel_minute:integer("auto_cancel_minute"),
  booking_open_mode:text("booking_open_mode").notNull().default("IMMEDIATE"),
  booking_open_days_before:integer("booking_open_days_before"),
  booking_open_minute:integer("booking_open_minute"),
  booking_close_minutes_before:integer("booking_close_minutes_before").notNull().default(0),
 }
}
export const courses = pgTable("courses", {
 ...autoCancelColumns(),
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  name: text("name").notNull(),
  category: text("category").notNull(),
  type: text("type").notNull(),
  duration_minutes: integer("duration_minutes").notNull(),
  points_cost: bigint("points_cost", { mode: "bigint" }).notNull(),
  capacity: integer("capacity").notNull(),
  active: boolean("active").notNull(),
});
export const teacher_courses = pgTable("teacher_courses", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  teacher_id: uuid("teacher_id").notNull(),
  course_id: uuid("course_id").notNull(),
});
export const teacher_availability = pgTable("teacher_availability", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  teacher_id: uuid("teacher_id").notNull(),
  weekday: integer("weekday").notNull(),
  start_minute: integer("start_minute").notNull(),
  end_minute: integer("end_minute").notNull(),
  active: boolean("active").notNull(),
});
export const teacher_time_offs = pgTable("teacher_time_offs", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  teacher_id: uuid("teacher_id").notNull(),
  starts_at: timestamp("starts_at", { withTimezone: true }).notNull(),
  ends_at: timestamp("ends_at", { withTimezone: true }).notNull(),
  reason: text("reason").notNull(),
  active: boolean("active").notNull(),
});
export const course_price_rules = pgTable("course_price_rules", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  course_id: uuid("course_id").notNull(),
  teacher_id: uuid("teacher_id").notNull(),
  points_cost: bigint("points_cost", { mode: "bigint" }).notNull(),
});
export const rooms = pgTable("rooms", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  name: text("name").notNull(),
  branch_id: uuid("branch_id"),
  capacity: integer("capacity").notNull(),
  active: boolean("active").notNull(),
});
export const session_series = pgTable("session_series", {
  ...autoCancelColumns(),
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  course_id: uuid("course_id").notNull(),
  scheduled_teacher_id: uuid("scheduled_teacher_id").notNull(),
  room_id: uuid("room_id"),
  capacity: integer("capacity").notNull(),
  points_cost_override: bigint("points_cost_override", { mode: "bigint" }),
  cancel_hours: integer("cancel_hours").notNull().default(12),
  weekdays: integer("weekdays").array().notNull(),
  start_minute: integer("start_minute").notNull(),
  duration_minutes: integer("duration_minutes").notNull(),
  start_date: date("start_date").notNull(),
  end_date: date("end_date").notNull(),
  active: boolean("active").notNull().default(true),
});
export const class_sessions = pgTable("class_sessions", {
 ...autoCancelColumns(),
 auto_cancel_at:timestamp("auto_cancel_at",{withTimezone:true,precision:3}),
 booking_open_at:timestamp("booking_open_at",{withTimezone:true}),
 booking_close_at:timestamp("booking_close_at",{withTimezone:true}),
  series_id: uuid("series_id"),
  session_kind: text("session_kind").notNull().default("REGULAR"),
  cohort_id: uuid("cohort_id"),
  pricing_mode: text("pricing_mode").notNull().default("POINTS_ONLY"),
  allow_drop_in: boolean("allow_drop_in").notNull().default(true),
  special_title: text("special_title"),
  special_description: text("special_description"),
  guest_teacher_name: text("guest_teacher_name"),
  direct_price_minor: bigint("direct_price_minor", { mode: "bigint" }),
  early_bird_price_minor: bigint("early_bird_price_minor", { mode: "bigint" }),
  early_bird_until: timestamp("early_bird_until", {
    withTimezone: true,
    precision: 3,
  }),
  direct_plan_id: uuid("direct_plan_id"),
  early_bird_plan_id: uuid("early_bird_plan_id"),
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  course_id: uuid("course_id").notNull(),
  room_id: uuid("room_id"),
  scheduled_teacher_id: uuid("scheduled_teacher_id").notNull(),
  actual_teacher_id: uuid("actual_teacher_id").notNull(),
  starts_at: timestamp("starts_at", { withTimezone: true }).notNull(),
  ends_at: timestamp("ends_at", { withTimezone: true }).notNull(),
  capacity: integer("capacity").notNull(),
  booked_count: integer("booked_count").notNull(),
  points_cost_override: bigint("points_cost_override", { mode: "bigint" }),
  cancel_hours: integer("cancel_hours").notNull(),
  status: text("status").notNull(),
});
export const card_plans = pgTable("card_plans", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  name: text("name").notNull(),
  price_minor: bigint("price_minor", { mode: "bigint" }).notNull(),
  grant_points: bigint("grant_points", { mode: "bigint" }).notNull(),
  category: text("category"),
  plan_kind: text("plan_kind").notNull().default("GENERAL"),
  activation_mode: text("activation_mode").notNull(),
  valid_days: integer("valid_days"),
  valid_months: integer("valid_months"),
  activation_days: integer("activation_days").notNull(),
  fixed_from: timestamp("fixed_from", { withTimezone: true }),
  fixed_until: timestamp("fixed_until", { withTimezone: true }),
  sale_starts_at: timestamp("sale_starts_at", {
    withTimezone: true,
    precision: 3,
  }),
  sale_ends_at: timestamp("sale_ends_at", {
    withTimezone: true,
    precision: 3,
  }),
  max_sales: integer("max_sales"),
  per_student_max_sales: integer("per_student_max_sales"),
  first_time_only: boolean("first_time_only").notNull().default(false),
  active: boolean("active").notNull(),
});
export const coupons=pgTable("coupons",{
 id:uuid("id").defaultRandom().primaryKey(),
 code:text("code").unique().notNull(),
 name:text("name").notNull(),
 discount_type:text("discount_type").notNull(),
 discount_minor:bigint("discount_minor",{mode:"bigint"}).notNull().default(0n),
 discount_bps:integer("discount_bps").notNull().default(0),
 min_order_minor:bigint("min_order_minor",{mode:"bigint"}).notNull().default(0n),
 max_discount_minor:bigint("max_discount_minor",{mode:"bigint"}),
 card_plan_id:uuid("card_plan_id").references(()=>card_plans.id),
 max_redemptions:integer("max_redemptions"),
 redeemed_count:integer("redeemed_count").notNull().default(0),
 per_student_limit:integer("per_student_limit").notNull().default(1),
 starts_at:timestamp("starts_at",{withTimezone:true,precision:3}),
 ends_at:timestamp("ends_at",{withTimezone:true,precision:3}),
 active:boolean("active").notNull().default(true),
 created_at:timestamp("created_at",{withTimezone:true,precision:3}).defaultNow().notNull(),
})
export const orders = pgTable("orders", {
 session_ids_snapshot: uuid("session_ids_snapshot").array(),
 expected_points_snapshot:bigint("expected_points_snapshot",{mode:"bigint"}),
 hold_expires_at:timestamp("hold_expires_at",{withTimezone:true,precision:3}),
 payment_due_at:timestamp("payment_due_at",{withTimezone:true}),
 cancelled_at:timestamp("cancelled_at",{withTimezone:true,precision:3}),
 cancel_reason:text("cancel_reason"),
 subtotal_minor:bigint("subtotal_minor",{mode:"bigint"}).notNull(),
 discount_minor:bigint("discount_minor",{mode:"bigint"}).notNull().default(0n),
 coupon_id:uuid("coupon_id").references(()=>coupons.id),
 coupon_code:text("coupon_code"),
 coupon_snapshot:jsonb("coupon_snapshot"),
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  student_id: uuid("student_id").notNull(),
  total_minor: bigint("total_minor", { mode: "bigint" }).notNull(),
  status: text("status").notNull(),
  bank_account_id: text("bank_account_id"),
  last5: text("last5"),
  transfer_at: timestamp("transfer_at", { withTimezone: true }),
  cohort_id: uuid("cohort_id"),
  special_session_id: uuid("special_session_id"),
  needs_refund_review: boolean("needs_refund_review").notNull().default(false),
});
export const coupon_redemptions=pgTable("coupon_redemptions",{
 id:uuid("id").defaultRandom().primaryKey(),
 coupon_id:uuid("coupon_id").notNull().references(()=>coupons.id),
 order_id:uuid("order_id").unique().notNull().references(()=>orders.id),
 student_id:uuid("student_id").notNull().references(()=>students.id),
 discount_minor:bigint("discount_minor",{mode:"bigint"}).notNull(),
 created_at:timestamp("created_at",{withTimezone:true,precision:3}).defaultNow().notNull(),
})
export const order_items = pgTable("order_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  order_id: uuid("order_id").notNull(),
  plan_id: uuid("plan_id").notNull(),
  plan_snapshot: jsonb("plan_snapshot").notNull(),
});
export const payments = pgTable("payments", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  order_id: uuid("order_id").notNull(),
  amount_minor: bigint("amount_minor", { mode: "bigint" }).notNull(),
  method: text("method").notNull(),
  reference: text("reference").notNull(),
  actor_id: uuid("actor_id").notNull(),
});
export const bank_statement_entries = pgTable("bank_statement_entries", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  bank_account_id: text("bank_account_id").notNull(),
  tx_date: date("tx_date").notNull(),
  tx_fingerprint: text("tx_fingerprint").notNull(),
  amount_minor: bigint("amount_minor", { mode: "bigint" }).notNull(),
  last5: text("last5"),
  reference: text("reference").notNull(),
  status: text("status").notNull(),
  matched_payment_id: uuid("matched_payment_id").unique().references(() => payments.id),
  unallocated_refund_request_id: uuid("unallocated_refund_request_id")
    .unique().references((): AnyPgColumn => refund_requests.id),
}, t => [
  unique().on(t.id,t.unallocated_refund_request_id),
  check("bank_state",sql`(${t.status}='UNMATCHED' and ${t.matched_payment_id} is null and ${t.unallocated_refund_request_id} is null)
    or (${t.status}='MATCHED' and ${t.matched_payment_id} is not null and ${t.unallocated_refund_request_id} is null)
    or (${t.status}='UNALLOCATED_REFUND' and ${t.matched_payment_id} is null and ${t.unallocated_refund_request_id} is not null)`),
]);
export const refunds = pgTable("refunds", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  payment_id: uuid("payment_id").references(() => payments.id),
  bank_entry_id: uuid("bank_entry_id").unique().references(() => bank_statement_entries.id),
  amount_minor: bigint("amount_minor", { mode: "bigint" }).notNull(),
  reference: text("reference").notNull(),
  reason: text("reason").notNull(),
}, t => [check("payout_source",sql`num_nonnulls(${t.payment_id},${t.bank_entry_id})=1`)]);
export const migration_batches = pgTable("migration_batches", {
  rollback_at: timestamp("rollback_at", { withTimezone: true }),
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  source: text("source").notNull(),
  status: text("status").notNull(),
  payload: jsonb("payload").notNull(),
  report: jsonb("report"),
  commit_seq: bigint("commit_seq", { mode: "bigint" }),
});
export const external_mappings = pgTable("external_mappings", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  source: text("source").notNull(),
  entity_type: text("entity_type").notNull(),
  legacy_id: text("legacy_id").notNull(),
  internal_id: uuid("internal_id").notNull(),
  batch_id: uuid("batch_id").notNull(),
  digest: text("digest").notNull(),
});
export const student_cards = pgTable("student_cards", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  student_id: uuid("student_id").notNull(),
  order_item_id: uuid("order_item_id"),
  batch_id: uuid("batch_id"),
  origin_transfer_id: uuid("origin_transfer_id"),
  root_payment_id: uuid("root_payment_id").references(() => payments.id),
  root_order_id: uuid("root_order_id").references(() => orders.id),
  original_points: bigint("original_points", { mode: "bigint" }).notNull(),
  paid_amount_minor: bigint("paid_amount_minor", { mode: "bigint" }).notNull(),
  balance_points: bigint("balance_points", { mode: "bigint" }).notNull(),
  reserved_points: bigint("reserved_points", { mode: "bigint" }).notNull(),
  available_value_minor: bigint("available_value_minor", {
    mode: "bigint",
  }).notNull(),
  reserved_value_minor: bigint("reserved_value_minor", {
    mode: "bigint",
  }).notNull(),
  purchased_at: timestamp("purchased_at", { withTimezone: true }).notNull(),
  valid_from: timestamp("valid_from", { withTimezone: true }),
  expires_at: timestamp("expires_at", { withTimezone: true }),
  activate_by: timestamp("activate_by", { withTimezone: true }),
  plan_snapshot: jsonb("plan_snapshot").notNull(),
  status: text("status").notNull(),
});
export const card_value_lots = pgTable("card_value_lots", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  card_id: uuid("card_id").notNull(),
  unit_price_num: bigint("unit_price_num", { mode: "bigint" }).notNull(),
  unit_price_den: bigint("unit_price_den", { mode: "bigint" }).notNull(),
});
export const card_extensions = pgTable("card_extensions", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  card_id: uuid("card_id").notNull(),
  old_expiry: timestamp("old_expiry", { withTimezone: true }),
  new_expiry: timestamp("new_expiry", { withTimezone: true }).notNull(),
  reason: text("reason").notNull(),
});
export const card_transfers = pgTable("card_transfers", {
  id: uuid("id").defaultRandom().primaryKey(),
  transfer_group_id: uuid("transfer_group_id")
    .generatedAlwaysAs(sql`id`)
    .notNull(),
  actor_id: uuid("actor_id").notNull(),
  reason: text("reason").notNull(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  from_card_id: uuid("from_card_id").notNull(),
  to_card_id: uuid("to_card_id").notNull(),
  points: bigint("points", { mode: "bigint" }).notNull(),
  amount_minor: bigint("amount_minor", { mode: "bigint" }).notNull(),
  kind: text("kind").notNull(),
});
export const bookings = pgTable("bookings", {
 cohort_enrollment_id:uuid("cohort_enrollment_id").references(()=>cohort_enrollments.id),
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  session_id: uuid("session_id").notNull(),
  student_id: uuid("student_id").notNull(),
  starts_at: timestamp("starts_at", { withTimezone: true }).notNull(),
  ends_at: timestamp("ends_at", { withTimezone: true }).notNull(),
  points_charged: bigint("points_charged", { mode: "bigint" }).notNull(),
  value_charged_minor: bigint("value_charged_minor", {
    mode: "bigint",
  }).notNull(),
  free_cancel_until: timestamp("free_cancel_until", {
    withTimezone: true,
  }).notNull(),
  status: text("status").notNull(),
  batch_id: uuid("batch_id"),
});
export const booking_card_allocations = pgTable("booking_card_allocations", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  booking_id: uuid("booking_id").notNull(),
  card_id: uuid("card_id").notNull(),
  points: bigint("points", { mode: "bigint" }).notNull(),
  amount_minor: bigint("amount_minor", { mode: "bigint" }).notNull(),
  origin: text("origin").notNull(),
});
export const waitlist_entries = pgTable("waitlist_entries", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  session_id: uuid("session_id").notNull(),
  student_id: uuid("student_id").notNull(),
  status: text("status").notNull(),
  queue_no: bigserial("queue_no", { mode: "bigint" }).notNull(),
});
export const attendance_records = pgTable("attendance_records", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  booking_id: uuid("booking_id").notNull(),
  status: text("status").notNull(),
  checked_by: uuid("checked_by").notNull(),
});
export const card_ledger = pgTable("card_ledger", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  card_id: uuid("card_id").notNull(),
  sequence_no: bigint("sequence_no", { mode: "bigint" }).notNull(),
  previous_hash: text("previous_hash").notNull(),
  entry_hash: text("entry_hash").notNull(),
  event_type: text("event_type").notNull(),
  available_points_delta: bigint("available_points_delta", {
    mode: "bigint",
  }).notNull(),
  reserved_points_delta: bigint("reserved_points_delta", {
    mode: "bigint",
  }).notNull(),
  available_value_delta_minor: bigint("available_value_delta_minor", {
    mode: "bigint",
  }).notNull(),
  reserved_value_delta_minor: bigint("reserved_value_delta_minor", {
    mode: "bigint",
  }).notNull(),
  allocation_id: uuid("allocation_id"),
  transfer_group_id: uuid("transfer_group_id"),
  reversal_of_id: uuid("reversal_of_id"),
  actor_id: uuid("actor_id").notNull(),
  reason: text("reason").notNull(),
});
export const financial_accounts = pgTable("financial_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  code: text("code").notNull(),
});
export const accounting_periods = pgTable("accounting_periods", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  period_start: date("period_start").notNull(),
  period_end: date("period_end").notNull(),
  status: text("status").notNull(),
  closed_by: uuid("closed_by"),
});
const xid8 = customType<{ data: string }>({ dataType: () => "xid8" });
export const journal_entries = pgTable("journal_entries", {
  posting_tx: xid8("posting_tx"),
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  kind: text("kind").notNull(),
  source_id: uuid("source_id").notNull(),
  posting_date: date("posting_date").notNull(),
});
export const journal_lines = pgTable("journal_lines", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  entry_id: uuid("entry_id").notNull(),
  account: text("account").notNull(),
  debit_minor: bigint("debit_minor", { mode: "bigint" }).notNull(),
  credit_minor: bigint("credit_minor", { mode: "bigint" }).notNull(),
});
export const teacher_pay_rules = pgTable("teacher_pay_rules", {
  effective_from: date("effective_from").notNull().default("2000-01-01"),
  effective_until: date("effective_until"),
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  teacher_id: uuid("teacher_id").notNull(),
  course_id: uuid("course_id"),
  category: text("category"),
  rule_type: text("rule_type").notNull(),
  rate_minor: bigint("rate_minor", { mode: "bigint" }).notNull(),
  extra_minor: bigint("extra_minor", { mode: "bigint" }).notNull(),
  threshold: integer("threshold").notNull(),
  threshold_points: bigint("threshold_points", { mode: "bigint" })
    .notNull()
    .default(0n),
  share_bps: integer("share_bps").notNull(),
  min_guarantee_minor: bigint("min_guarantee_minor", { mode: "bigint" })
    .notNull()
    .default(0n),
  guarantee_mode: text("guarantee_mode").notNull().default("IF_ATTENDED"),
  pay_no_show: boolean("pay_no_show").notNull(),
  active: boolean("active").notNull(),
}, t => [check("rule_dates",sql`${t.effective_until} is null or ${t.effective_until}>${t.effective_from}`)]);
export const teacher_pay_tiers = pgTable("teacher_pay_tiers", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  rule_id: uuid("rule_id").notNull(),
  min_people: integer("min_people").notNull(),
  min_points: bigint("min_points", { mode: "bigint" }).notNull().default(0n),
  amount_minor: bigint("amount_minor", { mode: "bigint" }).notNull(),
});
export const teacher_salary_contracts = pgTable("teacher_salary_contracts", {
  effective_from: date("effective_from").notNull().default("2000-01-01"),
  effective_until: date("effective_until"),
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  rule_id: uuid("rule_id").notNull(),
  teacher_id: uuid("teacher_id").notNull(),
  base_minor: bigint("base_minor", { mode: "bigint" }).notNull(),
}, t => [check("contract_dates",sql`${t.effective_until} is null or ${t.effective_until}>${t.effective_from}`)]);
export const session_pay_snapshots = pgTable("session_pay_snapshots", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  session_id: uuid("session_id").notNull(),
  teacher_id: uuid("teacher_id").notNull(),
  minutes: integer("minutes").notNull(),
  people: integer("people").notNull(),
  points: bigint("points", { mode: "bigint" }).notNull(),
  revenue_minor: bigint("revenue_minor", { mode: "bigint" }).notNull(),
  rule_snapshot: jsonb("rule_snapshot").notNull(),
  amount_minor: bigint("amount_minor", { mode: "bigint" }).notNull(),
});
export const payroll_runs = pgTable("payroll_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  period_start: date("period_start").notNull(),
  period_end: date("period_end").notNull(),
  status: text("status").notNull(),
  revision: integer("revision").notNull(),
});
export const payroll_statements = pgTable("payroll_statements", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  run_id: uuid("run_id").notNull(),
  teacher_id: uuid("teacher_id").notNull(),
  revision: integer("revision").notNull(),
  net_minor: bigint("net_minor", { mode: "bigint" }).notNull(),
});
export const payroll_adjustments = pgTable("payroll_adjustments", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  run_id: uuid("run_id").notNull(),
  teacher_id: uuid("teacher_id").notNull(),
  amount_minor: bigint("amount_minor", { mode: "bigint" }).notNull(),
  reason: text("reason").notNull(),
});
export const payroll_items = pgTable("payroll_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  statement_id: uuid("statement_id").notNull(),
  item_type: text("item_type").notNull(),
  source_id: uuid("source_id").notNull(),
  amount_minor: bigint("amount_minor", { mode: "bigint" }).notNull(),
  detail: jsonb("detail").notNull(),
});
export const payroll_payments = pgTable("payroll_payments", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  statement_id: uuid("statement_id").notNull(),
  amount_minor: bigint("amount_minor", { mode: "bigint" }).notNull(),
  reference: text("reference").notNull(),
  paid_at: timestamp("paid_at", { withTimezone: true }).notNull(),
  note: text("note").notNull(),
});
export const reconciliation_runs = pgTable("reconciliation_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  result: text("result").notNull(),
  summary: jsonb("summary").notNull(),
});
export const reconciliation_issues = pgTable("reconciliation_issues", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  run_id: uuid("run_id").notNull(),
  rule_code: text("rule_code").notNull(),
  entity_id: text("entity_id").notNull(),
  details: jsonb("details").notNull(),
});
export const audit_logs = pgTable("audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  seq: bigserial("seq", { mode: "bigint" }).notNull(),
  actor_id: uuid("actor_id"),
  action: text("action").notNull(),
  ip: text("ip").notNull(),
  reason: text("reason").notNull(),
  detail: jsonb("detail").notNull(),
  epoch: bigint("epoch", { mode: "bigint" }).notNull(),
});
export const idempotency_keys = pgTable("idempotency_keys", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  actor_id: uuid("actor_id").notNull(),
  key: text("key").notNull(),
  request_hash: text("request_hash").notNull(),
  response: jsonb("response").notNull(),
});
export const write_leases = pgTable("write_leases", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  scope: text("scope").notNull(),
  holder_node_id: text("holder_node_id").notNull(),
  epoch: bigint("epoch", { mode: "bigint" }).notNull(),
  lease_until: timestamp("lease_until", { withTimezone: true }).notNull(),
  state: text("state").notNull(),
});
export const external_identities = pgTable("external_identities", {
  id: uuid("id").defaultRandom().primaryKey(),
  user_id: uuid("user_id").notNull(),
  provider: text("provider").notNull(),
  provider_subject: text("provider_subject").notNull(),
  display_name: text("display_name"),
  picture_url: text("picture_url"),
  linked_at: timestamp("linked_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
export const notification_outbox = pgTable("notification_outbox", {
  id: uuid("id").defaultRandom().primaryKey(),
  user_id: uuid("user_id").notNull(),
  channel: text("channel").notNull().default("LINE"),
  event_type: text("event_type").notNull(),
  dedupe_key: text("dedupe_key").notNull(),
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("PENDING"),
  attempts: integer("attempts").notNull().default(0),
  last_error: text("last_error"),
  sent_at: timestamp("sent_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
export const announcements = pgTable("announcements", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  audience: text("audience").notNull().default("ALL"),
  level: text("level").notNull().default("INFO"),
  pinned: boolean("pinned").notNull().default(false),
  starts_at: timestamp("starts_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  ends_at: timestamp("ends_at", { withTimezone: true }),
  active: boolean("active").notNull().default(true),
  broadcast_line: boolean("broadcast_line").notNull().default(false),
  broadcast_sent_at: timestamp("broadcast_sent_at", { withTimezone: true, precision: 3 }),
  created_by: uuid("created_by"),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
export const cohorts = pgTable("cohorts", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  course_id: uuid("course_id").notNull(),
  scheduled_teacher_id: uuid("scheduled_teacher_id").notNull(),
  room_id: uuid("room_id"),
  capacity: integer("capacity").notNull(),
  min_students: integer("min_students").notNull().default(0),
  max_leave_count: integer("max_leave_count").notNull().default(0),
  makeup_valid_days: integer("makeup_valid_days").notNull().default(30),
  makeup_category: text("makeup_category"),
  pricing_mode: text("pricing_mode").notNull().default("HYBRID"),
  total_points: bigint("total_points", { mode: "bigint" }).notNull(),
  direct_price_minor: bigint("direct_price_minor", { mode: "bigint" }),
  early_bird_price_minor: bigint("early_bird_price_minor", { mode: "bigint" }),
  early_bird_until: timestamp("early_bird_until", {
    withTimezone: true,
    precision: 3,
  }),
  direct_plan_id: uuid("direct_plan_id"),
  early_bird_plan_id: uuid("early_bird_plan_id"),
  weekdays: integer("weekdays").array().notNull(),
  start_minute: integer("start_minute").notNull(),
  duration_minutes: integer("duration_minutes").notNull(),
  start_date: date("start_date").notNull(),
  end_date: date("end_date").notNull(),
  enrollment_deadline: timestamp("enrollment_deadline", {
    withTimezone: true,
    precision: 3,
  }),
  allow_drop_in: boolean("allow_drop_in").notNull().default(false),
  cancel_hours: integer("cancel_hours").notNull().default(24),
  status: text("status").notNull().default("OPEN"),
});
export const cohort_enrollments = pgTable("cohort_enrollments", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  cohort_id: uuid("cohort_id").notNull(),
  student_id: uuid("student_id").notNull(),
  payment_mode: text("payment_mode").notNull(),
  order_id: uuid("order_id"),
  status: text("status").notNull().default("ENROLLED"),
  points_charged: bigint("points_charged", { mode: "bigint" }).notNull(),
  value_charged_minor: bigint("value_charged_minor", {
    mode: "bigint",
  }).notNull(),
  session_count: integer("session_count").notNull(),
});
export const parallel_sync_checks = pgTable("parallel_sync_checks", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  check_date: date("check_date").notNull(),
  source: text("source").notNull().default("OMCEAN"),
  actor_id: uuid("actor_id").notNull(),
  total_legacy_students: integer("total_legacy_students").notNull(),
  total_new_students: integer("total_new_students").notNull(),
  matched_count: integer("matched_count").notNull(),
  drift_count: integer("drift_count").notNull(),
  only_legacy_count: integer("only_legacy_count").notNull(),
  only_new_count: integer("only_new_count").notNull(),
  legacy_total_points: bigint("legacy_total_points", {
    mode: "bigint",
  }).notNull(),
  new_total_points: bigint("new_total_points", { mode: "bigint" }).notNull(),
  points_diff: bigint("points_diff", { mode: "bigint" }).notNull(),
  status: text("status").notNull(),
  report: jsonb("report").notNull(),
  note: text("note").notNull().default(""),
});
export const order_seat_holds=pgTable("order_seat_holds",{
 id: uuid("id").defaultRandom().primaryKey(),
 created_at: timestamp("created_at",{withTimezone:true,precision:3}).notNull().defaultNow(),
 student_id:uuid("student_id").notNull().references(()=>students.id),
 order_id:uuid("order_id").notNull().references(()=>orders.id),
 session_id:uuid("session_id").notNull().references(()=>class_sessions.id),
 status:text("status").notNull().default("ACTIVE"),
 expires_at:timestamp("expires_at",{withTimezone:true,precision:3}).notNull()
},t=>[unique().on(t.order_id,t.session_id)]);
export const refund_requests=pgTable("refund_requests",{
 id: uuid("id").defaultRandom().primaryKey(),
 created_at: timestamp("created_at",{withTimezone:true,precision:3}).notNull().defaultNow(),
 student_id:uuid("student_id").notNull().references(()=>students.id),
 order_id:uuid("order_id").references(()=>orders.id),
 kind:text("kind",{enum:["CARD_REFUND","UNALLOCATED_BANK"]}).notNull().default("CARD_REFUND"),
 disposition:text("disposition").notNull().default("CARD_REFUND"),
 bank_entry_id:uuid("bank_entry_id").unique().references(()=>bank_statement_entries.id),
 payment_id:uuid("payment_id").references(()=>payments.id),
 card_id:uuid("card_id").references(()=>student_cards.id),
 points:bigint("points",{mode:"bigint"}).notNull(),
 amount_minor:bigint("amount_minor",{mode:"bigint"}).notNull(),
 status:text("status").notNull().default("APPROVED"),
 reason:text("reason").notNull(),
 requested_by:uuid("requested_by").notNull().references(()=>users.id),
 paid_at:timestamp("paid_at",{withTimezone:true,precision:3}),
 payment_method:text("payment_method"),
 refund_id:uuid("refund_id").unique().references(()=>refunds.id)
}, t=>[
 unique().on(t.bank_entry_id,t.refund_id),
 check("refund_requests_points_check",sql`${t.points}>=0`),
 check("refund_source",sql`(${t.kind}='CARD_REFUND' and ${t.payment_id} is not null and ${t.card_id} is not null and ${t.points}>0 and ${t.bank_entry_id} is null)
    or (${t.kind}='UNALLOCATED_BANK' and ${t.bank_entry_id} is not null and ${t.payment_id} is null and ${t.card_id} is null and ${t.points}=0)`),
]);
export const coupon_releases=pgTable("coupon_releases",{
 id: uuid("id").defaultRandom().primaryKey(),
 created_at: timestamp("created_at",{withTimezone:true,precision:3}).notNull().defaultNow(),
 student_id:uuid("student_id").notNull().references(()=>students.id),
 redemption_id:uuid("redemption_id").notNull().unique().references(()=>coupon_redemptions.id),
 order_id:uuid("order_id").notNull().unique().references(()=>orders.id),
 coupon_id:uuid("coupon_id").notNull().references(()=>coupons.id),
 reason:text("reason").notNull(),
});
export const card_freezes = pgTable("card_freezes", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  card_id: uuid("card_id").notNull().references(() => student_cards.id),
  frozen_at: timestamp("frozen_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  planned_resume_at: timestamp("planned_resume_at", {
    withTimezone: true,
  }).notNull(),
  resumed_at: timestamp("resumed_at", { withTimezone: true }),
  old_expiry: timestamp("old_expiry", { withTimezone: true }).notNull(),
  new_expiry: timestamp("new_expiry", { withTimezone: true }),
  status: text("status").notNull().default("ACTIVE"),
  reason: text("reason").notNull(),
  resume_reason: text("resume_reason"),
  actor_id: uuid("actor_id").notNull().references(() => users.id),
  resume_actor_id: uuid("resume_actor_id").references(() => users.id),
});
export const waiver_templates = pgTable("waiver_templates", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  version: integer("version").notNull().unique(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  active: boolean("active").notNull().default(true),
});
export const student_waivers = pgTable("student_waivers", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  student_id: uuid("student_id").notNull().references(() => students.id),
  template_id: uuid("template_id")
    .notNull()
    .references(() => waiver_templates.id),
  version: integer("version").notNull(),
  content_digest: text("content_digest").notNull(),
  agreed_at: timestamp("agreed_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  ip: text("ip").notNull(),
}, (t) => [unique().on(t.student_id, t.version)]);
export const studio_settings = pgTable("studio_settings", {
  id: smallint("id").primaryKey().default(1),
  studio_name: text("studio_name").notNull().default("日常教室"),
  studio_subtitle: text("studio_subtitle").notNull().default("課程預約與教室營運"),
  logo_style: text("logo_style").notNull().default("BRAND"),
  logo_text: text("logo_text").notNull().default(""),
  theme_preset: text("theme_preset").notNull().default("FOREST"),
  custom_primary_hex: text("custom_primary_hex"),
  custom_accent_hex: text("custom_accent_hex"),
  default_color_mode: text("default_color_mode").notNull().default("AUTO"),
  border_radius_style: text("border_radius_style").notNull().default("ROUNDED"),
  contact_phone: text("contact_phone").notNull().default(""),
  contact_address: text("contact_address").notNull().default(""),
  business_hours: text("business_hours").notNull().default(""),
  announcement_banner: text("announcement_banner").notNull().default(""),
  booking_cancel_hours_default: integer("booking_cancel_hours_default").notNull().default(12),
  updated_at: timestamp("updated_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  updated_by: uuid("updated_by").references(() => users.id),
});

export const receipt_sequences = pgTable("receipt_sequences", {
  period_ym: text("period_ym").primaryKey(),
  last_seq: integer("last_seq").notNull().default(0),
});
export const order_receipts = pgTable("order_receipts", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  receipt_no: text("receipt_no").notNull(),
  order_id: uuid("order_id").notNull(),
  payment_id: uuid("payment_id").notNull(),
  issued_at: timestamp("issued_at", { withTimezone: true, precision: 3 }).notNull(),
  buyer_title: text("buyer_title").notNull().default(""),
  buyer_tax_id: text("buyer_tax_id").notNull().default(""),
  studio_snapshot: jsonb("studio_snapshot").notNull(),
  student_snapshot: jsonb("student_snapshot").notNull(),
  order_snapshot: jsonb("order_snapshot").notNull(),
  payment_snapshot: jsonb("payment_snapshot").notNull(),
  reprint_count: integer("reprint_count").notNull().default(0),
});
export const password_reset_tokens = pgTable("password_reset_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  user_id: uuid("user_id").notNull(),
  token_hash: text("token_hash").notNull(),
  expires_at: timestamp("expires_at", { withTimezone: true, precision: 3 }).notNull(),
  used_at: timestamp("used_at", { withTimezone: true, precision: 3 }),
  requested_ip: text("requested_ip").notNull().default(""),
});
export const cohort_leave_requests = pgTable("cohort_leave_requests", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  cohort_id: uuid("cohort_id").notNull(),
  cohort_enrollment_id: uuid("cohort_enrollment_id").notNull(),
  booking_id: uuid("booking_id").notNull(),
  student_id: uuid("student_id").notNull(),
  source_card_id: uuid("source_card_id"),
  points_released: bigint("points_released", { mode: "bigint" }).notNull(),
  value_released_minor: bigint("value_released_minor", { mode: "bigint" }).notNull(),
  makeup_category: text("makeup_category"),
  makeup_expires_at: timestamp("makeup_expires_at", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("APPROVED"),
  makeup_booking_id: uuid("makeup_booking_id"),
  redeemed_at: timestamp("redeemed_at", { withTimezone: true, precision: 3 }),
  reason: text("reason").notNull().default(""),
  requested_by: uuid("requested_by").notNull(),
});
export const substitute_requests = pgTable("substitute_requests", {
  id: uuid("id").defaultRandom().primaryKey(),
  created_at: timestamp("created_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  session_id: uuid("session_id").notNull(),
  requester_teacher_id: uuid("requester_teacher_id").notNull(),
  proposed_teacher_id: uuid("proposed_teacher_id"),
  assigned_teacher_id: uuid("assigned_teacher_id"),
  status: text("status").notNull().default("PENDING"),
  reason: text("reason").notNull(),
  reviewer_id: uuid("reviewer_id"),
  review_note: text("review_note").notNull().default(""),
  reviewed_at: timestamp("reviewed_at", { withTimezone: true, precision: 3 }),
});
