-- Stateful projections permit only the necessary operational changes.
create function protect_identity() returns trigger language plpgsql as $$
begin
 if TG_OP='DELETE' then raise exception 'protected record'; end if;
 if TG_TABLE_NAME='teacher_pay_rules' then
  if old.active and not new.active and (to_jsonb(old)-'active')=(to_jsonb(new)-'active') then return new; end if;
 elsif TG_TABLE_NAME='student_cards' then
  if (to_jsonb(old)-array['balance_points','reserved_points','available_value_minor','reserved_value_minor','valid_from','expires_at','status']) =
     (to_jsonb(new)-array['balance_points','reserved_points','available_value_minor','reserved_value_minor','valid_from','expires_at','status']) then return new; end if;
 elsif TG_TABLE_NAME='bookings' then
  if old.status='CONFIRMED' and (to_jsonb(old)-'status')=(to_jsonb(new)-'status') then return new; end if;
 elsif TG_TABLE_NAME='class_sessions' then
  if old.status='PUBLISHED' then return new; end if;
 end if;
 raise exception 'immutable financial identity: %',TG_TABLE_NAME;
end $$;
do $$ declare t text;
begin
 foreach t in array array['teacher_pay_rules','student_cards','bookings','class_sessions'] loop
 execute format('create trigger protect_identity before update or delete on %I for each row execute function protect_identity()', t);
 end loop;
end $$;

create function close_guard() returns trigger language plpgsql as $$
begin
 if TG_TABLE_NAME='accounting_periods' then
 perform pg_advisory_xact_lock(47111);
 if TG_OP='UPDATE' and (old.period_start<>new.period_start or old.period_end<>new.period_end) then raise exception 'fixed period'; end if;
 elsif TG_TABLE_NAME='session_pay_snapshots' then
 perform check_period((select (starts_at at time zone 'Asia/Taipei')::date from class_sessions where id=new.session_id));
 elsif TG_TABLE_NAME='attendance_records' then
 perform check_period((select (a.starts_at at time zone 'Asia/Taipei')::date from class_sessions a join bookings b on b.session_id=a.id where b.id=new.booking_id));
 elsif TG_TABLE_NAME='payroll_runs' then
 if new.status<>'PAID' then perform check_period(new.period_start); end if;
 if TG_OP='UPDATE' and (old.period_start<>new.period_start or old.period_end<>new.period_end) then raise exception 'fixed period'; end if;
 elsif TG_TABLE_NAME='payroll_items' then
 perform 1 from payroll_statements t join payroll_runs r on r.id=t.run_id where t.id=new.statement_id and r.status='DRAFT' for share of r;
 if not found then raise exception 'locked payroll'; end if;
 elsif TG_TABLE_NAME='payroll_payments' then
 perform 1 from payroll_statements t join payroll_runs r on r.id=t.run_id where t.id=new.statement_id and r.status='CONFIRMED' and t.revision=r.revision and t.net_minor=new.amount_minor for share of r;
 if not found then raise exception 'invalid payment'; end if;
 else
 perform 1 from payroll_runs where id=new.run_id and status='DRAFT' for share;
 if not found then raise exception 'locked payroll'; end if;
 end if;
 return new;
end $$;
create trigger period_guard before insert or update on accounting_periods for each row execute function close_guard();
create trigger period_guard before insert or update on payroll_runs for each row execute function close_guard();
do $$ declare t text;
begin
 foreach t in array array['session_pay_snapshots','attendance_records','payroll_items','payroll_statements','payroll_adjustments','payroll_payments'] loop
 execute format('create trigger period_guard before insert on %I for each row execute function close_guard()',t);
 end loop;
end $$;
create unique index single_card_issue on card_ledger(card_id) where event_type in ('PURCHASE_CREDIT','MIGRATION_OPENING_BALANCE');
create unique index one_refund_or_settlement on card_ledger(allocation_id) where event_type in ('ATTENDED_SETTLE','NO_SHOW_SETTLE','LATE_CANCEL_SETTLE','BOOKING_REFUND');
create index journal_by_entry on journal_lines(entry_id);
create index allocation_ledger on card_ledger(allocation_id);
create index active_roster on bookings(session_id,status);
create index writer_audit on audit_logs(action,seq);
