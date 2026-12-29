create table session_series (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz(3) not null default now(),
  course_id uuid not null references courses(id),
  scheduled_teacher_id uuid not null references teachers(id),
  room_id uuid references rooms(id),
  capacity int not null check (capacity > 0),
  points_cost_override bigint check (points_cost_override > 0),
  cancel_hours int not null default 12 check (cancel_hours between 0 and 720),
  weekdays int[] not null check (cardinality(weekdays) >= 1 and weekdays <@ array[0,1,2,3,4,5,6]),
  start_minute int not null check (start_minute between 0 and 1439),
  duration_minutes int not null check (duration_minutes between 1 and 1440),
  start_date date not null,
  end_date date not null check (end_date >= start_date and end_date <= start_date + 180),
  min_attendees int not null default 0 check (min_attendees between 0 and capacity),
  auto_cancel_mode text not null default 'NONE' check (auto_cancel_mode in ('NONE','HOURS_BEFORE','FIXED_TIME')),
  auto_cancel_hours int check (auto_cancel_hours >= 1),
  auto_cancel_days_before int check (auto_cancel_days_before between 0 and 30),
  auto_cancel_minute int check (auto_cancel_minute between 0 and 1439),
  active boolean not null default true,
  check (auto_cancel_mode <> 'HOURS_BEFORE' or auto_cancel_hours is not null),
  check (auto_cancel_mode <> 'FIXED_TIME' or (auto_cancel_days_before is not null and auto_cancel_minute is not null))
);

alter table class_sessions add column series_id uuid references session_series(id);
create index sessions_by_series on class_sessions(series_id) where series_id is not null;
