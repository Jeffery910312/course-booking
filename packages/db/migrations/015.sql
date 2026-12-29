insert into roles(code) values ('OPS_ADMIN'),('FINANCE_ADMIN'),('SYSTEM_ADMIN') on conflict do nothing;

alter table teacher_pay_rules
 add column effective_from date not null default '2000-01-01',
 add column effective_until date,
 add constraint rule_dates check (effective_until is null or effective_until>effective_from),
 add constraint base_salary_no_overlap exclude using gist
   (teacher_id with =, daterange(effective_from,effective_until,'[)') with &&)
   where (active and rule_type='BASE_SALARY');
alter table teacher_salary_contracts
 add column effective_from date not null default '2000-01-01',
 add column effective_until date,
 add constraint contract_dates check (effective_until is null or effective_until>effective_from);

-- Keep 006's identity guard on the other tables. Only an earlier closing
-- boundary is mutable on a base rule, and its contract must follow that rule.
create function guard_salary_dates() returns trigger language plpgsql as $$
begin
 if tg_op='DELETE' then raise exception 'protected record'; end if;
 if tg_table_name='teacher_pay_rules' then
   if old.active and not new.active and to_jsonb(old)-'active'=to_jsonb(new)-'active' then return new; end if;
   if not old.active or old.rule_type<>'BASE_SALARY' then raise exception 'immutable pay rule'; end if;
 elsif not exists(select from teacher_pay_rules b where b.id=new.rule_id
      and b.teacher_id=new.teacher_id and b.rate_minor=new.base_minor and b.rule_type='BASE_SALARY'
      and b.effective_from=new.effective_from and b.effective_until is not distinct from new.effective_until)
 then raise exception 'salary contract mismatch';
 end if;
 if tg_op='INSERT' then return new; end if;
 if new.effective_until is not null and (old.effective_until is null or new.effective_until<old.effective_until)
   and to_jsonb(old)-'effective_until'=to_jsonb(new)-'effective_until' then return new; end if;
 raise exception 'immutable salary terms';
end $$;
drop trigger protect_identity on teacher_pay_rules;
create trigger protect_identity before update or delete on teacher_pay_rules
 for each row execute function guard_salary_dates();
drop trigger immutable on teacher_salary_contracts;
create trigger immutable before insert or update or delete on teacher_salary_contracts
 for each row execute function guard_salary_dates();
create function close_salary_contract() returns trigger language plpgsql as $$
begin
 update teacher_salary_contracts set effective_until=new.effective_until where rule_id=new.id;
 return null;
end $$;
create trigger close_contract after update of effective_until on teacher_pay_rules
 for each row execute function close_salary_contract();

alter table refund_requests
 add column kind text not null default 'CARD_REFUND' check(kind in ('CARD_REFUND','UNALLOCATED_BANK')),
 add column bank_entry_id uuid unique references bank_statement_entries(id),
 alter column payment_id drop not null,
 alter column card_id drop not null,
 drop constraint refund_requests_points_check,
 add check(points>=0),
 add constraint refund_source check(
   (kind='CARD_REFUND' and payment_id is not null and card_id is not null and points>0 and bank_entry_id is null)
   or (kind='UNALLOCATED_BANK' and bank_entry_id is not null and payment_id is null and card_id is null and points=0)),
 add unique(bank_entry_id,refund_id);
alter table refunds
 alter column payment_id drop not null,
 add column bank_entry_id uuid unique references bank_statement_entries(id),
 add constraint payout_source check(num_nonnulls(payment_id,bank_entry_id)=1),
 add foreign key(bank_entry_id,id) references refund_requests(bank_entry_id,refund_id) deferrable initially deferred;
alter table bank_statement_entries
 drop constraint bank_statement_entries_check,
 add column unallocated_refund_request_id uuid unique references refund_requests(id),
 add unique(id,unallocated_refund_request_id),
 add constraint bank_state check(
   (status='UNMATCHED' and matched_payment_id is null and unallocated_refund_request_id is null)
   or (status='MATCHED' and matched_payment_id is not null and unallocated_refund_request_id is null)
   or (status='UNALLOCATED_REFUND' and matched_payment_id is null and unallocated_refund_request_id is not null));
-- Neither a bank request nor its payout can commit without the reverse link.
alter table refund_requests add foreign key(bank_entry_id,id)
 references bank_statement_entries(id,unallocated_refund_request_id) deferrable initially deferred;

create or replace function bank_guard() returns trigger language plpgsql as $$
begin
 if tg_op='INSERT' and new.status='UNMATCHED' then return new; end if;
 if tg_op='UPDATE' and old.status='UNMATCHED' then
   if new.status='MATCHED'
     and to_jsonb(old)-'status'-'matched_payment_id'=to_jsonb(new)-'status'-'matched_payment_id'
     and exists(select from payments p join orders o on o.id=p.order_id where p.id=new.matched_payment_id
       and p.method='BANK' and p.amount_minor=new.amount_minor and o.bank_account_id=new.bank_account_id)
   then return new; end if;
   if new.status='UNALLOCATED_REFUND'
     and to_jsonb(old)-'status'-'unallocated_refund_request_id'=to_jsonb(new)-'status'-'unallocated_refund_request_id'
     and exists(select from refund_requests r where r.id=new.unallocated_refund_request_id
       and r.kind='UNALLOCATED_BANK' and r.status='APPROVED' and r.bank_entry_id=new.id and r.amount_minor=new.amount_minor)
   then return new; end if;
 end if;
 raise exception 'invalid bank change';
end $$;

create or replace function guard_refund() returns trigger language plpgsql as $$
declare original bigint;
begin
 if tg_op='UPDATE' then
   if old.status<>'APPROVED' or new.status<>'PAID' or
      to_jsonb(old)-array['status','paid_at','payment_method','refund_id']<>to_jsonb(new)-array['status','paid_at','payment_method','refund_id']
      or not exists(select from refunds where id=new.refund_id and amount_minor=new.amount_minor
        and payment_id is not distinct from new.payment_id and bank_entry_id is not distinct from new.bank_entry_id)
   then raise exception 'invalid payout'; end if;
 elsif new.kind='UNALLOCATED_BANK' then
   perform 1 from bank_statement_entries where id=new.bank_entry_id and status='UNMATCHED'
     and amount_minor=new.amount_minor for update;
   if not found or new.status<>'APPROVED' or (new.order_id is not null and
      not exists(select from orders where id=new.order_id and student_id=new.student_id))
   then raise exception 'invalid unallocated refund'; end if;
 else
   select p.amount_minor into strict original from payments p join order_items i on i.order_id=p.order_id
   join student_cards c on c.order_item_id=i.id where p.id=new.payment_id and p.order_id=new.order_id
    and c.id=new.card_id and c.student_id=new.student_id for update of p;
   if new.status<>'APPROVED' or new.amount_minor+
     (select coalesce(sum(amount_minor),0) from refund_requests where payment_id=new.payment_id and status<>'CANCELLED')>original
   then raise exception 'refund limit'; end if;
 end if;
 return new;
end $$;
create index claims_expiry on account_claims(expires_at);
