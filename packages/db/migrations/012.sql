alter table card_plans
  add column plan_kind text not null default 'GENERAL'
    check (plan_kind in ('GENERAL','COHORT','SPECIAL'));

create table cohorts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz(3) not null default now(),
  name text not null check (length(btrim(name)) > 0),
  description text not null default '',
  course_id uuid not null references courses(id),
  scheduled_teacher_id uuid not null references teachers(id),
  room_id uuid references rooms(id),
  capacity int not null check (capacity > 0),
  min_students int not null default 0 check (min_students between 0 and capacity),
  pricing_mode text not null default 'HYBRID' check (pricing_mode in ('POINTS_ONLY','CASH_ONLY','HYBRID')),
  total_points bigint not null check (total_points > 0),
  direct_price_minor bigint check (direct_price_minor is null or (direct_price_minor > 0 and direct_price_minor % 100 = 0)),
  early_bird_price_minor bigint check (early_bird_price_minor is null or (early_bird_price_minor > 0 and early_bird_price_minor % 100 = 0)),
  early_bird_until timestamptz(3),
  direct_plan_id uuid references card_plans(id),
  early_bird_plan_id uuid references card_plans(id),
  weekdays int[] not null check (cardinality(weekdays) between 1 and 7 and weekdays <@ array[0,1,2,3,4,5,6]),
  start_minute int not null check (start_minute between 0 and 1439),
  duration_minutes int not null check (duration_minutes between 1 and 1440),
  start_date date not null,
  end_date date not null check (end_date >= start_date and end_date - start_date <= 180),
  enrollment_deadline timestamptz(3),
  allow_drop_in boolean not null default false,
  cancel_hours int not null default 24 check (cancel_hours between 0 and 720),
  status text not null default 'OPEN' check (status in ('OPEN','CLOSED','CANCELLED')),
  check (pricing_mode = 'POINTS_ONLY' or direct_price_minor is not null),
  check (early_bird_price_minor is null or (direct_price_minor is not null and early_bird_price_minor < direct_price_minor and early_bird_until is not null))
);

create table cohort_enrollments (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz(3) not null default now(),
  cohort_id uuid not null references cohorts(id),
  student_id uuid not null references students(id),
  payment_mode text not null check (payment_mode in ('POINTS','DIRECT')),
  order_id uuid unique references orders(id),
  status text not null default 'ENROLLED' check (status in ('ENROLLED','WITHDRAWN','CANCELLED')),
  points_charged bigint not null check (points_charged > 0),
  value_charged_minor bigint not null check (value_charged_minor >= 0),
  session_count int not null check (session_count > 0)
);
create unique index cohort_enrollments_active_uniq on cohort_enrollments(cohort_id, student_id) where status = 'ENROLLED';

alter table class_sessions
  add column session_kind text not null default 'REGULAR' check (session_kind in ('REGULAR','COHORT','SPECIAL')),
  add column cohort_id uuid references cohorts(id),
  add column pricing_mode text not null default 'POINTS_ONLY' check (pricing_mode in ('POINTS_ONLY','CASH_ONLY','HYBRID')),
  add column allow_drop_in boolean not null default true,
  add column special_title text,
  add column special_description text,
  add column guest_teacher_name text,
  add column direct_price_minor bigint check (direct_price_minor is null or (direct_price_minor > 0 and direct_price_minor % 100 = 0)),
  add column early_bird_price_minor bigint check (early_bird_price_minor is null or (early_bird_price_minor > 0 and early_bird_price_minor % 100 = 0)),
  add column early_bird_until timestamptz(3),
  add column direct_plan_id uuid references card_plans(id),
  add column early_bird_plan_id uuid references card_plans(id);

create index sessions_by_cohort on class_sessions(cohort_id) where cohort_id is not null;
create index sessions_by_kind on class_sessions(session_kind, starts_at);

alter table orders
  add column cohort_id uuid references cohorts(id),
  add column special_session_id uuid references class_sessions(id),
  add check (num_nonnulls(cohort_id, special_session_id) <= 1);
