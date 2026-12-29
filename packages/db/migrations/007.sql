-- The migration runner wraps all statements in one transaction.
create table coupons (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code collate "C" ~ '^[A-Z0-9_-]{3,32}$'),
  name text not null check (btrim(name) <> ''),
  discount_type text not null check (discount_type in ('FIXED_AMOUNT','PERCENT_OFF')),
  discount_minor bigint not null default 0 check (discount_minor >= 0 and discount_minor % 100 = 0),
  discount_bps int not null default 0,
  min_order_minor bigint not null default 0 check (min_order_minor >= 0 and min_order_minor % 100 = 0),
  max_discount_minor bigint check (max_discount_minor > 0 and max_discount_minor % 100 = 0),
  card_plan_id uuid references card_plans(id),
  max_redemptions int check (max_redemptions >= 1),
  redeemed_count int not null default 0 check (redeemed_count >= 0 and (max_redemptions is null or redeemed_count <= max_redemptions)),
  per_student_limit int not null default 1 check (per_student_limit >= 1),
  starts_at timestamptz(3),
  ends_at timestamptz(3),
  active boolean not null default true,
  created_at timestamptz(3) not null default now(),
  check (ends_at > starts_at),
  check ((discount_type='FIXED_AMOUNT' and discount_minor>0 and discount_bps=0 and max_discount_minor is null)
      or (discount_type='PERCENT_OFF' and discount_minor=0 and discount_bps between 1 and 9900))
);

alter table orders
  add column subtotal_minor bigint,
  add column discount_minor bigint not null default 0,
  add column coupon_id uuid references coupons(id),
  add column coupon_code text,
  add column coupon_snapshot jsonb;
-- ALTER TABLE holds ACCESS EXCLUSIVE. Allow backfill of already fulfilled rows only here.
alter table orders disable trigger closed;
update orders set subtotal_minor=total_minor;
alter table orders enable trigger closed;
alter table orders
  alter column subtotal_minor set not null,
  add constraint order_pricing check (subtotal_minor>0 and discount_minor>=0 and discount_minor%100=0
    and total_minor>0 and total_minor=subtotal_minor-discount_minor and total_minor%100=0),
  add constraint order_coupon_data check (
    (coupon_id is null and coupon_code is null and coupon_snapshot is null and discount_minor=0)
    or (coupon_id is not null and coupon_code is not null and coupon_snapshot is not null
        and (coupon_snapshot->>'id') is not distinct from coupon_id::text
        and (coupon_snapshot->>'code') is not distinct from coupon_code and discount_minor>0));

create table coupon_redemptions (
  id uuid primary key default gen_random_uuid(),
  coupon_id uuid not null references coupons(id),
  order_id uuid not null unique references orders(id),
  student_id uuid not null references students(id),
  discount_minor bigint not null check (discount_minor>0 and discount_minor%100=0),
  created_at timestamptz(3) not null default now()
);
create index redemptions_by_student on coupon_redemptions(coupon_id,student_id);
create trigger immutable before update or delete on coupon_redemptions for each row execute function deny_change();
create trigger immutable_all before truncate on coupon_redemptions for each statement execute function deny_change();
create trigger keep_coupon before delete on coupons for each row execute function deny_change();
create trigger protect_terms before update of code,discount_type,discount_minor,discount_bps,max_discount_minor,card_plan_id,min_order_minor,created_at
  on coupons for each row execute function deny_change();
create trigger protect_order_price before update of subtotal_minor,discount_minor,coupon_id,coupon_code,coupon_snapshot
  on orders for each row execute function deny_change();

-- Reject incomplete discounted orders even when a caller skips the API.
create function require_redemption() returns trigger language plpgsql as $$
begin
 if not exists(select from coupon_redemptions where order_id=new.id) then
   raise exception 'missing redemption';
 end if;
 return null;
end $$;
create constraint trigger require_redemption after insert on orders
  deferrable initially deferred for each row when (new.coupon_id is not null) execute function require_redemption();

-- The increment belongs to this transaction and only runs on successful insertion.
create function count_redemption() returns trigger language plpgsql as $$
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
   or (select count(*) from coupon_redemptions where coupon_id=c.id and student_id=new.student_id)>c.per_student_limit
 then raise exception 'invalid redemption'; end if;
 -- Whole TWD first avoids bigint overflow for legitimate plan prices.
 expected:=case when c.discount_type='FIXED_AMOUNT' then c.discount_minor
   else least(((o.subtotal_minor/100)*c.discount_bps/10000)*100,c.max_discount_minor) end;
 if new.discount_minor<>expected then raise exception 'wrong discount'; end if;
 update coupons set redeemed_count=redeemed_count+1 where id=c.id;
 return null;
end $$;
create trigger count_redemption after insert on coupon_redemptions for each row execute function count_redemption();

alter table courses
  add column min_attendees int not null default 0 check(min_attendees between 0 and capacity),
  add column auto_cancel_mode text not null default 'NONE' check(auto_cancel_mode in ('NONE','HOURS_BEFORE','FIXED_TIME')),
  add column auto_cancel_hours int check(auto_cancel_hours>=1),
  add column auto_cancel_days_before int check(auto_cancel_days_before between 0 and 30),
  add column auto_cancel_minute int check(auto_cancel_minute between 0 and 1439),
  add check(auto_cancel_mode<>'HOURS_BEFORE' or auto_cancel_hours is not null),
  add check(auto_cancel_mode<>'FIXED_TIME' or (auto_cancel_days_before is not null and auto_cancel_minute is not null));
alter table class_sessions
  add column min_attendees int not null default 0 check(min_attendees between 0 and capacity),
  add column auto_cancel_mode text not null default 'NONE' check(auto_cancel_mode in ('NONE','HOURS_BEFORE','FIXED_TIME')),
  add column auto_cancel_hours int check(auto_cancel_hours>=1),
  add column auto_cancel_days_before int check(auto_cancel_days_before between 0 and 30),
  add column auto_cancel_minute int check(auto_cancel_minute between 0 and 1439),
  add check(auto_cancel_mode<>'HOURS_BEFORE' or auto_cancel_hours is not null),
  add check(auto_cancel_mode<>'FIXED_TIME' or (auto_cancel_days_before is not null and auto_cancel_minute is not null));

alter table class_sessions add column auto_cancel_at timestamptz(3) check(auto_cancel_at<=starts_at);
create function set_auto_cancel_at() returns trigger language plpgsql as $$
begin
 new.auto_cancel_at:=case
   when new.min_attendees=0 or new.auto_cancel_mode='NONE' then null
   when new.auto_cancel_mode='HOURS_BEFORE' then new.starts_at-new.auto_cancel_hours*interval '1 hour'
   when new.auto_cancel_mode='FIXED_TIME' then
     (((new.starts_at at time zone 'Asia/Taipei')::date-new.auto_cancel_days_before)
        +new.auto_cancel_minute*interval '1 minute') at time zone 'Asia/Taipei'
 end;
 return new;
end $$;
create trigger auto_cancel_time before insert or update of starts_at,min_attendees,auto_cancel_mode,
  auto_cancel_hours,auto_cancel_days_before,auto_cancel_minute,auto_cancel_at on class_sessions
  for each row execute function set_auto_cancel_at();
create index pending_auto_cancel on class_sessions(auto_cancel_at)
  where status='PUBLISHED' and auto_cancel_at is not null;
