-- v0.4.0 schema: CRM safety notes, credential versioning, refund disposition,
-- pre-completion attendance edits, future teaching rate periods, and scheduled broadcasts.

alter table users
  add column credential_version int not null default 1 check (credential_version >= 1);

alter table students
  add column health_note text not null default '',
  add column admin_note text not null default '',
  add column emergency_contact_name text,
  add column emergency_contact_phone text,
  add column birth_date date,
  add column tags text[] not null default '{}';

alter table student_dependents
  add column relationship text not null default '',
  add column notes text not null default '';

alter table announcements
  add column broadcast_line boolean not null default false,
  add column broadcast_sent_at timestamptz(3);

create index announcements_pending_broadcast
  on announcements(starts_at)
  where active and broadcast_line and broadcast_sent_at is null;

alter table orders
  add column needs_refund_review boolean not null default false;

alter table refund_requests
  add column disposition text not null default 'CARD_REFUND';

alter table refund_requests disable trigger all;
update refund_requests
set disposition = case
  when kind = 'CARD_REFUND' then 'CARD_REFUND'
  when order_id is null then 'UNRELATED_RECEIPT'
  else 'REFUND_EXCESS_ONLY'
end;
alter table refund_requests enable trigger all;

alter table refund_requests
  add constraint refund_disposition_check check (
    (kind = 'CARD_REFUND' and disposition = 'CARD_REFUND')
    or (
      kind = 'UNALLOCATED_BANK'
      and disposition in ('CANCEL_ORDER_AND_REFUND', 'REFUND_EXCESS_ONLY', 'UNRELATED_RECEIPT')
      and (disposition <> 'UNRELATED_RECEIPT' or order_id is null)
      and (disposition = 'UNRELATED_RECEIPT' or order_id is not null)
    )
  );

-- Allow correcting attendance mis-clicks ONLY while the session is still PUBLISHED
-- and the booking is still CONFIRMED. Completed/cancelled sessions stay strictly immutable.
create function guard_attendance() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'append only: attendance_records';
  end if;
  if tg_op = 'UPDATE' then
    if to_jsonb(old) - array['status', 'checked_by'] = to_jsonb(new) - array['status', 'checked_by']
       and exists(
         select 1
         from bookings b
         join class_sessions s on s.id = b.session_id
         where b.id = old.booking_id
           and b.status = 'CONFIRMED'
           and s.status = 'PUBLISHED'
       )
    then
      return new;
    end if;
    raise exception 'append only: attendance_records';
  end if;
  return new;
end $$;

drop trigger immutable on attendance_records;
create trigger immutable before update or delete on attendance_records
  for each row execute function guard_attendance();

-- Allow closing effective_until on any active pay rule so future-dated rate changes
-- never deactivate the rule currently serving earlier sessions.
create or replace function guard_salary_dates() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'protected record'; end if;
  if tg_table_name = 'teacher_pay_rules' then
    if old.active and not new.active and to_jsonb(old) - 'active' = to_jsonb(new) - 'active' then
      return new;
    end if;
    if not old.active then
      raise exception 'immutable pay rule';
    end if;
  elsif not exists(
    select from teacher_pay_rules b
    where b.id = new.rule_id
      and b.teacher_id = new.teacher_id
      and b.rate_minor = new.base_minor
      and b.rule_type = 'BASE_SALARY'
      and b.effective_from = new.effective_from
      and b.effective_until is not distinct from new.effective_until
  ) then
    raise exception 'salary contract mismatch';
  end if;
  if tg_op = 'INSERT' then return new; end if;
  if new.effective_until is not null
     and (old.effective_until is null or new.effective_until < old.effective_until)
     and to_jsonb(old) - 'effective_until' = to_jsonb(new) - 'effective_until'
  then
    return new;
  end if;
  raise exception 'immutable salary terms';
end $$;

create or replace function close_salary_contract() returns trigger language plpgsql as $$
begin
  if new.rule_type = 'BASE_SALARY' then
    update teacher_salary_contracts set effective_until = new.effective_until where rule_id = new.id;
  end if;
  return null;
end $$;
