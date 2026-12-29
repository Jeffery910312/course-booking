-- v0.3 Wave 3-1B: Immutable dual-system parallel run reconciliation logs.
create table parallel_sync_checks (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz(3) not null default now(),
  check_date date not null default (current_timestamp at time zone 'Asia/Taipei')::date,
  source text not null default 'OMCEAN' check (btrim(source) <> ''),
  actor_id uuid not null references users(id),
  total_legacy_students int not null check (total_legacy_students >= 0),
  total_new_students int not null check (total_new_students >= 0),
  matched_count int not null check (matched_count >= 0),
  drift_count int not null check (drift_count >= 0),
  only_legacy_count int not null check (only_legacy_count >= 0),
  only_new_count int not null check (only_new_count >= 0),
  legacy_total_points bigint not null check (legacy_total_points >= 0),
  new_total_points bigint not null check (new_total_points >= 0),
  points_diff bigint not null,
  status text not null check (status in ('CLEAN', 'DRIFT_DETECTED')),
  report jsonb not null,
  note text not null default '',
  check (points_diff = new_total_points - legacy_total_points)
);

create index parallel_checks_by_date on parallel_sync_checks(check_date desc, created_at desc);

create trigger immutable before update or delete on parallel_sync_checks
  for each row execute function deny_change();
create trigger immutable_all before truncate on parallel_sync_checks
  for each statement execute function deny_change();
