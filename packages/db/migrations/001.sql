create extension if not exists btree_gist;
create table organizations (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  name text not null
);
create table branches (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  organization_id uuid not null references organizations,
  name text not null
);
create table users (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  email text unique not null check(email=lower(email)),
  phone text,
  password_hash text,
  status text not null default 'ACTIVE' check(status in ('ACTIVE','PENDING_CLAIM','SUSPENDED','ARCHIVED')),
  batch_id uuid
);
create table roles (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  code text unique not null
);
create table user_roles (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  user_id uuid not null references users,
  role_id uuid not null references roles,
  unique(user_id,role_id)
);
create table auth_sessions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  user_id uuid not null references users,
  token_hash text unique not null,
  csrf text not null,
  expires_at timestamptz not null
);
create table account_claims (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  user_id uuid not null references users,
  token_hash text unique not null,
  expires_at timestamptz not null,
  used_at timestamptz
);
create table students (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  user_id uuid unique not null references users,
  name text not null,
  member_no text unique
);
create table student_dependents (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  student_id uuid not null references students,
  name text not null
);
create table teachers (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  user_id uuid unique not null references users,
  name text not null,
  specialties text not null default '',
  active boolean not null default true
);
create table courses (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  name text not null,
  category text not null,
  type text not null check(type in ('GROUP','ONE_ON_ONE','WORKSHOP')),
  duration_minutes int not null check(duration_minutes>0),
  points_cost bigint not null check(points_cost>0),
  capacity int not null check(capacity>0 and (type<>'ONE_ON_ONE' or capacity=1)),
  active boolean not null default true
);
create table teacher_courses (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  teacher_id uuid not null references teachers,
  course_id uuid not null references courses,
  unique(teacher_id,course_id)
);
create table teacher_availability (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  teacher_id uuid not null references teachers,
  weekday int not null check(weekday between 0 and 6),
  start_minute int not null check(start_minute>=0),
  end_minute int not null check(end_minute<=1440 and end_minute>start_minute),
  active boolean not null default true
);
create table teacher_time_offs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  teacher_id uuid not null references teachers,
  starts_at timestamptz not null,
  ends_at timestamptz not null check(ends_at>starts_at),
  reason text not null,
  active boolean not null default true
);
create table course_price_rules (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  course_id uuid not null references courses,
  teacher_id uuid not null references teachers,
  points_cost bigint not null check(points_cost>0),
  unique(course_id,teacher_id)
);
create table rooms (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  name text not null,
  branch_id uuid references branches,
  capacity int not null check(capacity>0),
  active boolean not null default true
);
create table class_sessions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  course_id uuid not null references courses,
  room_id uuid references rooms,
  scheduled_teacher_id uuid not null references teachers,
  actual_teacher_id uuid not null references teachers,
  starts_at timestamptz not null,
  ends_at timestamptz not null check(ends_at>starts_at),
  capacity int not null check(capacity>0),
  booked_count int not null default 0 check(booked_count between 0 and capacity),
  points_cost_override bigint check(points_cost_override>0),
  cancel_hours int not null default 12 check(cancel_hours>=0),
  status text not null default 'PUBLISHED' check(status in ('PUBLISHED','COMPLETED','CANCELLED'))
);
create table card_plans (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  name text not null,
  price_minor bigint not null check(price_minor>0 and price_minor%100=0 and price_minor<=999999999999),
  grant_points bigint not null check(grant_points>0),
  category text,
  activation_mode text not null check(activation_mode in ('ON_PURCHASE','ON_FIRST_SESSION','FIXED_PERIOD')),
  valid_days int check(valid_days>0),
  valid_months int check(valid_months>0),
  activation_days int not null default 30 check(activation_days>0),
  fixed_from timestamptz,
  fixed_until timestamptz,
  active boolean not null default true,
  check(case when activation_mode='FIXED_PERIOD' then fixed_from is not null and fixed_until is not null and fixed_until>fixed_from else num_nonnulls(valid_days,valid_months)=1 end)
);
create table orders (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  student_id uuid not null references students,
  total_minor bigint not null check(total_minor>0),
  status text not null default 'PENDING_PAYMENT' check(status in ('PENDING_PAYMENT','PENDING_REVIEW','FULFILLED')),
  bank_account_id text,last5 text check(last5 ~ '^[0-9]{5}$'),
  transfer_at timestamptz
);
create table order_items (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  order_id uuid unique not null references orders,
  plan_id uuid not null references card_plans,
  plan_snapshot jsonb not null
);
create table payments (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  order_id uuid unique not null references orders,
  amount_minor bigint not null check(amount_minor>0),
  method text not null check(method in ('BANK','CASH')),
  reference text unique not null,
  actor_id uuid not null references users
);
create table bank_statement_entries (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  bank_account_id text not null,
  tx_date date not null,
  tx_fingerprint text not null,
  amount_minor bigint not null check(amount_minor>0),last5 text check(last5 ~ '^[0-9]{5}$'),
  reference text not null,
  status text not null default 'UNMATCHED',
  matched_payment_id uuid unique references payments,
  unique(bank_account_id,tx_date,tx_fingerprint),
  check((status='UNMATCHED' and matched_payment_id is null) or (status='MATCHED' and matched_payment_id is not null))
);
create table refunds (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  payment_id uuid not null references payments,
  amount_minor bigint not null check(amount_minor>0),
  reference text unique not null,
  reason text not null
);
create table migration_batches (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  source text not null,
  status text not null default 'DRAFT',
  payload jsonb not null default '{}',
  report jsonb,
  commit_seq bigint
);
create table external_mappings (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  source text not null,
  entity_type text not null,
  legacy_id text not null,
  internal_id uuid not null,
  batch_id uuid not null references migration_batches,
  digest text not null,
  unique(source,entity_type,legacy_id)
);
create table student_cards (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  student_id uuid not null references students,
  order_item_id uuid unique references order_items,
  batch_id uuid references migration_batches,
  original_points bigint not null check(original_points>0),
  paid_amount_minor bigint not null check(paid_amount_minor>=0),
  balance_points bigint not null default 0 check(balance_points>=0),
  reserved_points bigint not null default 0 check(reserved_points>=0),
  available_value_minor bigint not null default 0 check(available_value_minor>=0),
  reserved_value_minor bigint not null default 0 check(reserved_value_minor>=0),
  purchased_at timestamptz not null default now(),
  valid_from timestamptz,
  expires_at timestamptz,
  activate_by timestamptz,
  plan_snapshot jsonb not null,
  status text not null check(status in ('ACTIVE','PENDING_ACTIVATION','EXPIRED','VOIDED')),
  check(num_nonnulls(order_item_id,batch_id)=1),
  check(expires_at>=valid_from)
);
create table card_value_lots (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  card_id uuid unique not null references student_cards,
  unit_price_num bigint not null check(unit_price_num>=0),
  unit_price_den bigint not null check(unit_price_den>0)
);
create table card_extensions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  card_id uuid not null references student_cards,
  old_expiry timestamptz,
  new_expiry timestamptz not null,
  reason text not null
);
create table card_transfers (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  from_card_id uuid not null references student_cards,
  to_card_id uuid not null references student_cards,
  points bigint not null check(points>0),
  amount_minor bigint not null check(amount_minor>=0),
  kind text not null check(kind in ('ROLLOVER','TRANSFER')),
  check(from_card_id<>to_card_id)
);
create table bookings (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  session_id uuid not null references class_sessions,
  student_id uuid not null references students,
  starts_at timestamptz not null,
  ends_at timestamptz not null check(ends_at>starts_at),
  points_charged bigint not null check(points_charged>0),
  value_charged_minor bigint not null check(value_charged_minor>=0),
  free_cancel_until timestamptz not null,
  status text not null default 'CONFIRMED' check(status in ('CONFIRMED','CANCELLED','LATE_CANCEL','ATTENDED','NO_SHOW','VOIDED')),
  batch_id uuid references migration_batches
);
create table booking_card_allocations (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  booking_id uuid not null references bookings,
  card_id uuid not null references student_cards,
  points bigint not null check(points>0),
  amount_minor bigint not null check(amount_minor>=0),
  origin text not null default 'LIVE',
  unique(booking_id,card_id)
);
create table waitlist_entries (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  session_id uuid not null references class_sessions,
  student_id uuid not null references students,
  status text not null default 'WAITING',
  queue_no bigserial not null
);
create table attendance_records (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  booking_id uuid unique not null references bookings,
  status text not null check(status in ('ATTENDED','NO_SHOW')),
  checked_by uuid not null references users
);
create table card_ledger (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  card_id uuid not null references student_cards,
  sequence_no bigint not null,
  previous_hash text not null,
  entry_hash text not null,
  event_type text not null,
  available_points_delta bigint not null,
  reserved_points_delta bigint not null,
  available_value_delta_minor bigint not null,
  reserved_value_delta_minor bigint not null,
  allocation_id uuid references booking_card_allocations,
  reversal_of_id uuid unique references card_ledger,
  actor_id uuid not null references users,
  reason text not null,
  unique(card_id,sequence_no),
  unique(allocation_id,event_type)
);
create table financial_accounts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  code text unique not null
);
create table accounting_periods (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  period_start date not null unique,
  period_end date not null check(period_end>period_start),
  status text not null default 'OPEN' check(status in ('OPEN','CLOSED')),
  closed_by uuid references users,
  exclude using gist(daterange(period_start,period_end,'[)') with &&)
);
create table journal_entries (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  kind text not null,
  source_id uuid not null,
  posting_date date not null default (current_timestamp at time zone 'Asia/Taipei')::date,
  unique(kind,source_id)
);
create table journal_lines (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  entry_id uuid not null references journal_entries,
  account text not null references financial_accounts(code),
  debit_minor bigint not null default 0 check(debit_minor>=0),
  credit_minor bigint not null default 0 check(credit_minor>=0),
  check((debit_minor=0)<>(credit_minor=0))
);
create table teacher_pay_rules (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  teacher_id uuid not null references teachers,
  course_id uuid references courses,
  category text,
  rule_type text not null check(rule_type in ('BASE_SALARY','PER_SESSION','HOURLY','ATTENDANCE_TIER','BASE_PLUS_HEAD','PER_POINT','REVENUE_SHARE')),
  rate_minor bigint not null default 0 check(rate_minor>=0),
  extra_minor bigint not null default 0 check(extra_minor>=0),
  threshold int not null default 0 check(threshold>=0),
  share_bps int not null default 0 check(share_bps between 0 and 10000),
  pay_no_show boolean not null default false,
  active boolean not null default true
);
create table teacher_pay_tiers (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  rule_id uuid not null references teacher_pay_rules,
  min_people int not null check(min_people>=0),
  amount_minor bigint not null check(amount_minor>=0),
  unique(rule_id,min_people)
);
create table teacher_salary_contracts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  rule_id uuid unique not null references teacher_pay_rules,
  teacher_id uuid not null references teachers,
  base_minor bigint not null check(base_minor>=0)
);
create table session_pay_snapshots (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  session_id uuid unique not null references class_sessions,
  teacher_id uuid not null references teachers,
  minutes int not null check(minutes>0),
  people int not null check(people>=0),
  points bigint not null,
  revenue_minor bigint not null,
  rule_snapshot jsonb not null,
  amount_minor bigint not null check(amount_minor>=0)
);
create table payroll_runs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  period_start date not null,
  period_end date not null check(period_end>period_start),
  status text not null default 'DRAFT' check(status in ('DRAFT','CONFIRMED','PAID')),
  revision int not null default 0,
  exclude using gist(daterange(period_start,period_end,'[)') with &&)
);
create table payroll_statements (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  run_id uuid not null references payroll_runs,
  teacher_id uuid not null references teachers,
  revision int not null,
  net_minor bigint not null,
  unique(run_id,teacher_id,revision)
);
create table payroll_adjustments (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  run_id uuid not null references payroll_runs,
  teacher_id uuid not null references teachers,
  amount_minor bigint not null check(amount_minor<>0),
  reason text not null
);
create table payroll_items (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  statement_id uuid not null references payroll_statements,
  item_type text not null,
  source_id uuid not null,
  amount_minor bigint not null,
  detail jsonb not null,
  unique(statement_id,item_type,source_id)
);
create table payroll_payments (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  statement_id uuid unique not null references payroll_statements,
  amount_minor bigint not null check(amount_minor>=0),
  reference text unique not null,
  paid_at timestamptz not null default now(),
  note text not null default ''
);
create table reconciliation_runs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  result text not null,
  summary jsonb not null
);
create table reconciliation_issues (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  run_id uuid not null references reconciliation_runs,
  rule_code text not null,
  entity_id text not null,
  details jsonb not null
);
create table audit_logs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  seq bigserial unique not null,
  actor_id uuid references users,
  action text not null,
  ip text not null,
  reason text not null,
  detail jsonb not null,
  epoch bigint not null
);
create table idempotency_keys (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  actor_id uuid not null references users,
  key text not null,
  request_hash text not null,
  response jsonb not null,
  unique(actor_id,key)
);
create table write_leases (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  scope text unique not null,
  holder_node_id text not null,
  epoch bigint not null check(epoch>0),
  lease_until timestamptz not null,
  state text not null check(state in ('ACTIVE','FROZEN','FENCED'))
);
