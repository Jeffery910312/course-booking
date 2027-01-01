-- v0.8.0 schema: card plan limited sales quota (max_sales, per_student_max_sales)
-- and course/series/session booking open & close time windows.

-- 1. Limited-edition card plan sales caps
alter table card_plans
  add column max_sales int check (max_sales is null or max_sales >= 1),
  add column per_student_max_sales int check (per_student_max_sales is null or per_student_max_sales >= 1);

create index order_items_plan_id on order_items(plan_id);

-- 2. Booking open & close window templates on courses and session_series
alter table courses
  add column booking_open_mode text not null default 'IMMEDIATE'
    check (booking_open_mode in ('IMMEDIATE', 'DAYS_BEFORE')),
  add column booking_open_days_before int
    check (booking_open_days_before is null or booking_open_days_before between 1 and 365),
  add column booking_open_minute int
    check (booking_open_minute is null or booking_open_minute between 0 and 1439),
  add column booking_close_minutes_before int not null default 0
    check (booking_close_minutes_before between 0 and 10080),
  add constraint courses_booking_open_check
    check (booking_open_mode <> 'DAYS_BEFORE' or booking_open_days_before is not null);

alter table session_series
  add column booking_open_mode text not null default 'IMMEDIATE'
    check (booking_open_mode in ('IMMEDIATE', 'DAYS_BEFORE')),
  add column booking_open_days_before int
    check (booking_open_days_before is null or booking_open_days_before between 1 and 365),
  add column booking_open_minute int
    check (booking_open_minute is null or booking_open_minute between 0 and 1439),
  add column booking_close_minutes_before int not null default 0
    check (booking_close_minutes_before between 0 and 10080),
  add constraint series_booking_open_check
    check (booking_open_mode <> 'DAYS_BEFORE' or booking_open_days_before is not null);

-- 3. Materialized booking window on class_sessions
alter table class_sessions
  add column booking_open_mode text not null default 'IMMEDIATE'
    check (booking_open_mode in ('IMMEDIATE', 'DAYS_BEFORE', 'FIXED_TIME')),
  add column booking_open_days_before int
    check (booking_open_days_before is null or booking_open_days_before between 1 and 365),
  add column booking_open_minute int
    check (booking_open_minute is null or booking_open_minute between 0 and 1439),
  add column booking_close_minutes_before int not null default 0
    check (booking_close_minutes_before between 0 and 10080),
  add column booking_open_at timestamptz,
  add column booking_close_at timestamptz;

alter table class_sessions disable trigger protect_identity;
update class_sessions set booking_close_at = starts_at where booking_close_at is null;
alter table class_sessions enable trigger protect_identity;

alter table class_sessions
  add constraint sessions_booking_open_check check (
    (booking_open_mode = 'IMMEDIATE' and booking_open_at is null)
    or (booking_open_mode = 'DAYS_BEFORE' and booking_open_days_before is not null)
    or (booking_open_mode = 'FIXED_TIME' and booking_open_at is not null)
  ),
  add constraint sessions_booking_window_order check (
    (booking_open_at is null or booking_open_at <= starts_at)
    and (booking_close_at is null or booking_close_at <= starts_at)
    and (booking_open_at is null or booking_close_at is null or booking_open_at < booking_close_at)
  );

create function set_booking_window() returns trigger language plpgsql as $$
begin
  new.booking_close_at := new.starts_at - new.booking_close_minutes_before * interval '1 minute';
  if new.booking_open_mode = 'IMMEDIATE' then
    new.booking_open_at := null;
  elsif new.booking_open_mode = 'DAYS_BEFORE' then
    new.booking_open_at := (
      ((new.starts_at at time zone 'Asia/Taipei')::date - new.booking_open_days_before)
      + coalesce(new.booking_open_minute, 0) * interval '1 minute'
    ) at time zone 'Asia/Taipei';
  end if;
  return new;
end $$;

create trigger booking_window_time
  before insert or update of starts_at, booking_open_mode, booking_open_days_before,
    booking_open_minute, booking_open_at, booking_close_minutes_before, booking_close_at
  on class_sessions
  for each row execute function set_booking_window();
