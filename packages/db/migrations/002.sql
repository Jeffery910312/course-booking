alter table users add foreign key(batch_id) references migration_batches;
alter table class_sessions add exclude using gist(actual_teacher_id with =,tstzrange(starts_at,ends_at,'[)') with &&) where (status<>'CANCELLED');
alter table class_sessions add exclude using gist(room_id with =,tstzrange(starts_at,ends_at,'[)') with &&) where (status<>'CANCELLED');
alter table bookings add exclude using gist(student_id with =,tstzrange(starts_at,ends_at,'[)') with &&) where (status in ('CONFIRMED','ATTENDED','NO_SHOW'));
create unique index one_seat on bookings(session_id,student_id) where status in ('CONFIRMED','ATTENDED','NO_SHOW');
create unique index one_wait on waitlist_entries(session_id,student_id) where status='WAITING';
create index card_owner on student_cards(student_id,expires_at);
create index pending_bank on orders(total_minor,last5) where status='PENDING_REVIEW';
create index pay_by_teacher on session_pay_snapshots(teacher_id);
create function deny_change() returns trigger language plpgsql as $$
begin raise exception 'append only: %',TG_TABLE_NAME; end $$;
do $$ declare t text;
begin
foreach t in array string_to_array('payments refunds order_items card_ledger card_value_lots card_extensions card_transfers booking_card_allocations attendance_records journal_entries journal_lines payroll_items payroll_payments payroll_statements payroll_adjustments teacher_salary_contracts teacher_pay_tiers session_pay_snapshots reconciliation_runs reconciliation_issues audit_logs idempotency_keys financial_accounts',' ')
loop
 execute format('create trigger immutable before update or delete on %I for each row execute function deny_change()',t);
 execute format('create trigger immutable_all before truncate on %I for each statement execute function deny_change()',t);
end loop; end $$;
create function bank_guard() returns trigger language plpgsql as $$
begin
 if TG_OP='INSERT' and new.status='UNMATCHED' then return new; end if;
 if TG_OP='UPDATE' and old.status='UNMATCHED' and new.status='MATCHED'
 and (to_jsonb(old)-'status'-'matched_payment_id')=(to_jsonb(new)-'status'-'matched_payment_id')
 and exists(select from payments p join orders o on o.id=p.order_id where p.id=new.matched_payment_id and p.method='BANK' and p.amount_minor=new.amount_minor and o.bank_account_id=new.bank_account_id)
 then return new; end if;
 raise exception 'invalid bank change';
end $$;
create trigger guard before insert or update or delete on bank_statement_entries for each row execute function bank_guard();
create trigger immutable_all before truncate on bank_statement_entries for each statement execute function deny_change();

create function ledger_hash(e card_ledger) returns text language sql stable set timezone='UTC' as $$
 select encode(sha256(convert_to((to_jsonb(e)-'entry_hash')::text,'UTF8')),'hex')
$$;
create function ledger_append() returns trigger language plpgsql as $$
declare prior card_ledger;
begin
 perform 1 from student_cards where id=new.card_id for update;
 select * into prior from card_ledger where card_id=new.card_id order by sequence_no desc limit 1;
 new.sequence_no:=coalesce(prior.sequence_no,0)+1;
 new.previous_hash:=coalesce(prior.entry_hash,repeat('0',64));
 new.entry_hash:=ledger_hash(new);
 update student_cards set balance_points=balance_points+new.available_points_delta,
 reserved_points=reserved_points+new.reserved_points_delta,
 available_value_minor=available_value_minor+new.available_value_delta_minor,
 reserved_value_minor=reserved_value_minor+new.reserved_value_delta_minor where id=new.card_id;
 return new;
end $$;
create trigger chain before insert on card_ledger for each row execute function ledger_append();

create function check_period(d date) returns void language plpgsql as $$
begin
 perform pg_advisory_xact_lock_shared(47111);
 if exists(select from accounting_periods where status='CLOSED' and d>=period_start and d<period_end) then raise exception 'PERIOD_CLOSED'; end if;
end $$;
create function posting_guard() returns trigger language plpgsql as $$
begin
 if TG_TABLE_NAME='journal_entries' then perform check_period(new.posting_date);
 elsif TG_TABLE_NAME='journal_lines' then
 if not exists(select from journal_entries where id=new.entry_id and xmin::text=pg_current_xact_id()::text) then raise exception 'journal already posted'; end if;
 else perform check_period((new.created_at at time zone 'Asia/Taipei')::date); end if;
 return new;
end $$;
do $$ declare t text;
begin
foreach t in array string_to_array('journal_entries journal_lines card_ledger payments refunds payroll_payments',' ')
loop execute format('create trigger posting before insert on %I for each row execute function posting_guard()',t); end loop;
end $$;
create function balance_journal() returns trigger language plpgsql as $$
begin
 if not exists(select from journal_lines where entry_id=new.id having sum(debit_minor)=sum(credit_minor) and count(*)>=2) then raise exception 'unbalanced journal'; end if;
 return null;
end $$;
create constraint trigger balanced after insert on journal_entries deferrable initially deferred for each row execute function balance_journal();
create function status_lock() returns trigger language plpgsql as $$
begin
 if tg_op='DELETE' then raise exception 'locked'; end if;
 if tg_table_name='orders' then
 if old.status='FULFILLED' or old.student_id<>new.student_id or old.total_minor<>new.total_minor or old.bank_account_id is distinct from new.bank_account_id then raise exception 'locked'; end if;
 elsif tg_table_name='payroll_runs' then
 if old.status='PAID' or (old.status='CONFIRMED' and (new.status<>'PAID' or to_jsonb(new)-'status'<>to_jsonb(old)-'status')) then raise exception 'locked'; end if;
 elsif old.status='CLOSED' then raise exception 'PERIOD_CLOSED'; end if;
 return new;
end $$;
create trigger closed before update or delete on accounting_periods for each row execute function status_lock();
create trigger closed before update or delete on payroll_runs for each row execute function status_lock();
create trigger closed before update or delete on orders for each row execute function status_lock();
insert into roles(code) values('ADMIN'),('TEACHER'),('STUDENT');
insert into financial_accounts(code) select unnest(array['CASH','BANK','AVAILABLE','RESERVED','REVENUE','EXPIRY_HOLD','OPENING','ADJUSTMENT','PAYROLL','PAYABLE']);
insert into write_leases(scope,holder_node_id,epoch,lease_until,state) values('business','local',1,now()+interval '45 seconds','ACTIVE');
