insert into financial_accounts(code) values('REFUND_PAYABLE') on conflict do nothing;

alter table orders drop constraint orders_status_check,
 add check(status in ('PENDING_PAYMENT','PENDING_REVIEW','FULFILLED','CANCELLED')),
 add column session_ids_snapshot uuid[],
 add column expected_points_snapshot bigint check(expected_points_snapshot>0),
 add column hold_expires_at timestamptz(3),
 add column cancelled_at timestamptz(3),
 add column cancel_reason text,
 add check((status='CANCELLED')=(cancelled_at is not null) and (status<>'CANCELLED' or nullif(trim(cancel_reason),'') is not null));
-- Existing direct orders cannot be reconstructed reliably. Keep historical rows, reject new incomplete ones.
alter table orders add constraint direct_snapshot check (
  (cohort_id is null and special_session_id is null) or
  (session_ids_snapshot is not null and cardinality(session_ids_snapshot)>0
   and expected_points_snapshot is not null and hold_expires_at is not null)
  or status='CANCELLED') not valid;
create trigger freeze_snapshot before update of cohort_id,special_session_id,session_ids_snapshot,expected_points_snapshot,hold_expires_at on orders
 for each row execute function deny_change();
create trigger cancelled_final before update on orders for each row when(old.status='CANCELLED') execute function deny_change();

alter table bookings add column cohort_enrollment_id uuid references cohort_enrollments(id) deferrable initially deferred;
create index bookings_enrollment on bookings(cohort_enrollment_id) where cohort_enrollment_id is not null;

create table order_seat_holds(
 id uuid primary key default gen_random_uuid(),
 order_id uuid not null references orders(id),
 session_id uuid not null references class_sessions(id),
 student_id uuid not null references students(id),
 status text not null default 'ACTIVE' check(status in ('ACTIVE','CONVERTED','RELEASED','EXPIRED')),
 expires_at timestamptz(3) not null,
 created_at timestamptz(3) not null default now(),
 unique(order_id,session_id)
);
create index held_sessions on order_seat_holds(session_id) where status='ACTIVE';
create index hold_expiry on order_seat_holds(expires_at) where status='ACTIVE';
create function active_holds(sid uuid) returns integer language sql volatile as $$
 select count(*)::int from order_seat_holds where session_id=sid and status='ACTIVE' and expires_at>clock_timestamp()
$$;
create function check_seat_hold() returns trigger language plpgsql as $$
declare a class_sessions;
begin
 if tg_op='UPDATE' then
  if old.status<>'ACTIVE' or new.status='ACTIVE' or to_jsonb(new)-'status'<>to_jsonb(old)-'status'
   then raise exception 'invalid hold transition'; end if;
  return new;
 end if;
 select * into strict a from class_sessions where id=new.session_id for update;
 if new.status<>'ACTIVE' or a.status<>'PUBLISHED' or a.starts_at<=clock_timestamp()
    or new.expires_at<=clock_timestamp() or a.booked_count+active_holds(a.id)>=a.capacity
    or not exists(select from orders where id=new.order_id and student_id=new.student_id and status='PENDING_PAYMENT'
     and new.session_id=any(session_ids_snapshot) and hold_expires_at=new.expires_at)
    then raise exception 'invalid hold'; end if;
 return new;
end $$;
create trigger guard_hold before insert or update on order_seat_holds for each row execute function check_seat_hold();
create function held_capacity() returns trigger language plpgsql as $$
begin
 if new.status='PUBLISHED' and new.booked_count+active_holds(new.id)>new.capacity then raise exception 'reserved capacity'; end if;
 return new;
end $$;
create trigger held_capacity before update of booked_count,capacity on class_sessions for each row execute function held_capacity();

create table refund_requests(
 id uuid primary key default gen_random_uuid(),
 created_at timestamptz(3) not null default now(),
 order_id uuid references orders(id),
 payment_id uuid not null references payments(id),
 card_id uuid not null references student_cards(id),
 student_id uuid not null references students(id),
 points bigint not null check(points>0),
 amount_minor bigint not null check(amount_minor>0),
 status text not null default 'APPROVED' check(status in ('APPROVED','PAID','CANCELLED')),
 reason text not null check(btrim(reason)<>''),
 requested_by uuid not null references users(id),
 paid_at timestamptz(3),
 payment_method text check(payment_method in ('CASH','BANK')),
 refund_id uuid unique references refunds(id),
 check((status='PAID' and num_nonnulls(paid_at,payment_method,refund_id)=3)
  or (status<>'PAID' and num_nonnulls(paid_at,payment_method,refund_id)=0))
);
create index refunds_by_payment on refund_requests(payment_id);
create function guard_refund() returns trigger language plpgsql as $$
declare original bigint;
begin
 if tg_op='UPDATE' then
   if old.status<>'APPROVED' or new.status<>'PAID' or
      to_jsonb(old)-array['status','paid_at','payment_method','refund_id']<>to_jsonb(new)-array['status','paid_at','payment_method','refund_id']
      or not exists(select from refunds where id=new.refund_id and payment_id=new.payment_id and amount_minor=new.amount_minor)
      then raise exception 'invalid payout'; end if;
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
create trigger guard_refund before insert or update on refund_requests for each row execute function guard_refund();
do $$ declare t text;
begin
 foreach t in array array['refund_requests','order_seat_holds'] loop
 execute format('create trigger no_delete before delete on %I for each row execute function deny_change()',t);
 execute format('create trigger no_truncate before truncate on %I for each statement execute function deny_change()',t);
 end loop;
end $$;

create table coupon_releases(
 id uuid primary key default gen_random_uuid(),
 redemption_id uuid unique not null references coupon_redemptions(id),
 order_id uuid unique not null references orders(id),
 coupon_id uuid not null references coupons(id),
 student_id uuid not null references students(id),
 reason text not null check(btrim(reason)<>''),
 created_at timestamptz(3) not null default now()
);
create trigger immutable before update or delete on coupon_releases for each row execute function deny_change();
create trigger immutable_all before truncate on coupon_releases for each statement execute function deny_change();
create function release_coupon() returns trigger language plpgsql as $$
begin
 if not exists(select from coupon_redemptions r join orders o on o.id=r.order_id
  where r.id=new.redemption_id and r.order_id=new.order_id and r.coupon_id=new.coupon_id and r.student_id=new.student_id
   and o.status='CANCELLED') then raise exception 'invalid release'; end if;
 update coupons set redeemed_count=redeemed_count-1 where id=new.coupon_id;
 return null;
end $$;
create trigger release_coupon after insert on coupon_releases for each row execute function release_coupon();
create view active_coupon_redemptions as select r.* from coupon_redemptions r
 where not exists(select from coupon_releases l where l.redemption_id=r.id);
create or replace function count_redemption() returns trigger language plpgsql as $$
declare c coupons; o orders; expected bigint; at_time timestamptz;
begin
 select * into strict c from coupons where id=new.coupon_id for update;
 select * into strict o from orders where id=new.order_id;
 at_time:=clock_timestamp();
 if not c.active or c.starts_at>at_time or c.ends_at<=at_time
   or o.coupon_id is distinct from c.id or o.coupon_code is distinct from c.code
   or o.student_id<>new.student_id or o.discount_minor<>new.discount_minor
   or o.subtotal_minor<c.min_order_minor
   or not exists(select from order_items i where i.order_id=o.id
         and (c.card_plan_id is null or i.plan_id=c.card_plan_id)
         and i.plan_snapshot->>'price_minor'=o.subtotal_minor::text)
   or (select count(*) from active_coupon_redemptions where coupon_id=c.id and student_id=new.student_id)>c.per_student_limit
 then raise exception 'invalid redemption'; end if;
 -- Whole TWD first avoids bigint overflow for legitimate plan prices.
 expected:=case when c.discount_type='FIXED_AMOUNT' then c.discount_minor
   else least(((o.subtotal_minor/100)*c.discount_bps/10000)*100,c.max_discount_minor) end;
 if new.discount_minor<>expected then raise exception 'wrong discount'; end if;
 update coupons set redeemed_count=redeemed_count+1 where id=c.id;
 return null;
end $$;

-- Only a dedicated-to-general conversion may issue a rollover destination.
create or replace function post_card_transfer() returns trigger language plpgsql as $$
declare src student_cards; dst student_cards;
begin
 perform id from student_cards where id in (new.from_card_id,new.to_card_id) order by id for update;
 select * into strict src from student_cards where id=new.from_card_id;
 select * into strict dst from student_cards where id=new.to_card_id;
 if src.status<>'ACTIVE' or dst.status<>'ACTIVE'
    or ((src.expires_at>clock_timestamp() or
          (new.kind='ROLLOVER' and dst.origin_transfer_id=new.id
           and src.plan_snapshot->>'category' ~ '^__(COHORT|SPECIAL)__:'))
         and dst.expires_at>clock_timestamp()) is not true
    or src.balance_points<new.points then raise exception 'unavailable card'; end if;
 if new.kind='ROLLOVER' then
   if src.student_id<>dst.student_id or src.reserved_points<>0
      or src.balance_points<>new.points or src.available_value_minor<>new.amount_minor
      or (dst.origin_transfer_id=new.id and (
        not coalesce(src.plan_snapshot->>'category' ~ '^__(COHORT|SPECIAL)__:',false)
        or dst.plan_snapshot->>'plan_kind' is distinct from 'GENERAL'
        or dst.plan_snapshot->>'category' is not null
        or dst.plan_snapshot->>'converted_from' is distinct from src.id::text
        or dst.original_points<>new.points or dst.paid_amount_minor<>new.amount_minor
        or not exists(select from card_value_lots where card_id=dst.id and unit_price_num=new.amount_minor and unit_price_den=new.points)))
     or (dst.origin_transfer_id is distinct from new.id and
         (src.plan_snapshot->>'category' ~ '^__(COHORT|SPECIAL)__:' or dst.plan_snapshot->>'category' ~ '^__(COHORT|SPECIAL)__:')) then raise exception 'invalid rollover'; end if;
 else
   if src.student_id=dst.student_id or dst.origin_transfer_id is distinct from new.id
      or dst.original_points<>new.points or dst.paid_amount_minor<>new.amount_minor
      or dst.valid_from is distinct from src.valid_from or dst.expires_at<>src.expires_at
      or dst.plan_snapshot is distinct from (src.plan_snapshot || jsonb_build_object('transferred_from',src.id))
      or new.amount_minor<>div(src.available_value_minor::numeric*new.points,src.balance_points)
      or not exists(select from card_value_lots where card_id=dst.id
                    and unit_price_num=new.amount_minor and unit_price_den=new.points)
   then raise exception 'invalid transfer'; end if;
 end if;
 insert into card_ledger(card_id,event_type,available_points_delta,available_value_delta_minor,
                         reserved_points_delta,reserved_value_delta_minor,actor_id,reason,transfer_group_id)
 values (src.id,new.kind||'_OUT',-new.points,-new.amount_minor,0,0,new.actor_id,new.reason,new.id),
        (dst.id,new.kind||'_IN',new.points,new.amount_minor,0,0,new.actor_id,new.reason,new.id);
 if new.kind='ROLLOVER' then
   update student_cards set status='ROLLED_OVER' where id=src.id;
 end if;
 return null;
end $$;

create index cards_status_expiry on student_cards(status,expires_at);
create index cards_status_activation on student_cards(status,activate_by);
create index sessions_status_start on class_sessions(status,starts_at);
create index orders_student_created on orders(student_id,created_at desc);
create index journal_posting on journal_entries(posting_date);
create index journal_source on journal_entries(source_id);
create index journal_account on journal_lines(account);
create index auth_user on auth_sessions(user_id);
create index auth_expiry on auth_sessions(expires_at);
create index external_internal on external_mappings(source,entity_type,internal_id);
create index allocations_card on booking_card_allocations(card_id);
create index bookings_student_start on bookings(student_id,starts_at);
