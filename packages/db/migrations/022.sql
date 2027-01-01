-- v0.8.2 commercial security & accounting hardening:
-- 1. Restricted Kiosk session scope on auth_sessions
-- 2. Multi-payment rollover refund provenance (card_payment_sources) + mixed source guard
-- 3. Immutable waiver_templates content guard

-- 1. Restricted Kiosk session scope
alter table auth_sessions
  add column scope text not null default 'FULL' check (scope in ('FULL', 'KIOSK')),
  add column kiosk_operator_id uuid references users(id);

-- 2. Multi-payment rollover refund provenance
create table card_payment_sources (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz(3) not null default now(),
  card_id uuid not null references student_cards(id),
  payment_id uuid not null references payments(id),
  order_id uuid not null references orders(id),
  amount_cap_minor bigint not null check (amount_cap_minor > 0),
  source_transfer_id uuid references card_transfers(id),
  unique nulls not distinct (card_id, payment_id, source_transfer_id)
);
create index card_payment_sources_card on card_payment_sources(card_id, created_at, id);
create index card_payment_sources_payment on card_payment_sources(payment_id);
create trigger no_change before update or delete on card_payment_sources
  for each row execute function deny_change();
create trigger no_truncate before truncate on card_payment_sources
  for each statement execute function deny_change();

-- Backfill existing purchased and converted cards
insert into card_payment_sources(card_id, payment_id, order_id, amount_cap_minor, source_transfer_id)
select c.id, p.id, p.order_id, c.paid_amount_minor, null
from student_cards c
join order_items i on i.id = c.order_item_id
join payments p on p.order_id = i.order_id
where c.paid_amount_minor > 0
on conflict do nothing;

insert into card_payment_sources(card_id, payment_id, order_id, amount_cap_minor, source_transfer_id)
select c.id, c.root_payment_id, c.root_order_id, c.paid_amount_minor, c.origin_transfer_id
from student_cards c
where c.origin_transfer_id is not null
  and c.root_payment_id is not null
  and c.root_order_id is not null
  and c.paid_amount_minor > 0
on conflict do nothing;

-- Backfill existing ROLLOVER chains in chronological order
do $$
declare
  tr record;
  src_lot record;
  rem bigint;
  take bigint;
begin
  for tr in
    select id, from_card_id, to_card_id, amount_minor
    from card_transfers
    where kind = 'ROLLOVER' and amount_minor > 0
    order by created_at asc, id asc
  loop
    rem := tr.amount_minor;
    for src_lot in
      select
        cps.payment_id,
        cps.order_id,
        greatest(
          0::bigint,
          least(
            sum(cps.amount_cap_minor)::bigint - coalesce((
              select sum(rr.amount_minor)::bigint
              from refund_requests rr
              where rr.card_id = tr.from_card_id
                and rr.payment_id = cps.payment_id
                and rr.status <> 'CANCELLED'
            ), 0::bigint),
            p.amount_minor - coalesce((
              select sum(rr.amount_minor)::bigint
              from refund_requests rr
              where rr.payment_id = cps.payment_id
                and rr.status <> 'CANCELLED'
            ), 0::bigint)
          )
        ) as cap
      from card_payment_sources cps
      join payments p on p.id = cps.payment_id
      where cps.card_id = tr.from_card_id
      group by cps.payment_id, cps.order_id, p.amount_minor
      order by min(cps.created_at), cps.payment_id
    loop
      exit when rem <= 0;
      take := least(rem, src_lot.cap);
      if take > 0 then
        insert into card_payment_sources(card_id, payment_id, order_id, amount_cap_minor, source_transfer_id)
        values (tr.to_card_id, src_lot.payment_id, src_lot.order_id, take, tr.id)
        on conflict do nothing;
        rem := rem - take;
      end if;
    end loop;
  end loop;
end $$;

-- Automatically record payment provenance whenever a purchased card is issued
create or replace function record_card_payment_source() returns trigger language plpgsql as $$
declare
  pay_id uuid;
  ord_id uuid;
begin
  if new.order_item_id is not null and new.paid_amount_minor > 0 then
    select p.id, p.order_id
      into pay_id, ord_id
    from order_items i
    join payments p on p.order_id = i.order_id
    where i.id = new.order_item_id;
    if pay_id is not null then
      insert into card_payment_sources(card_id, payment_id, order_id, amount_cap_minor, source_transfer_id)
      values (new.id, pay_id, ord_id, new.paid_amount_minor, null)
      on conflict do nothing;
    end if;
  end if;
  return null;
end $$;

create trigger record_card_payment_source_after_insert
  after insert on student_cards
  for each row execute function record_card_payment_source();

-- Upgrade post_card_transfer() to forbid mixing refundable/non-refundable sources
-- and propagate card_payment_sources on ROLLOVER (including dedicated-to-general conversions).
create or replace function post_card_transfer() returns trigger language plpgsql as $$
declare
  src student_cards%rowtype;
  dst student_cards%rowtype;
  src_has_sources boolean;
  dst_has_sources boolean;
  src_lot record;
  rem bigint;
  take bigint;
begin
  if new.from_card_id = new.to_card_id then
    raise exception 'same card';
  end if;
  if new.from_card_id < new.to_card_id then
    perform 1 from student_cards where id = new.from_card_id for update;
    perform 1 from student_cards where id = new.to_card_id for update;
  else
    perform 1 from student_cards where id = new.to_card_id for update;
    perform 1 from student_cards where id = new.from_card_id for update;
  end if;
  select * into strict src from student_cards where id = new.from_card_id;
  select * into strict dst from student_cards where id = new.to_card_id;
  if src.status <> 'ACTIVE' or dst.status <> 'ACTIVE'
     or ((src.expires_at > clock_timestamp() or
           (new.kind = 'ROLLOVER' and dst.origin_transfer_id = new.id
            and src.plan_snapshot->>'category' ~ '^__(COHORT|SPECIAL)__:'))
          and dst.expires_at > clock_timestamp()) is not true
     or src.balance_points < new.points
  then
    raise exception 'unavailable card';
  end if;

  if new.kind = 'ROLLOVER' then
    if src.student_id <> dst.student_id or src.reserved_points <> 0
       or src.balance_points <> new.points or src.available_value_minor <> new.amount_minor
       or (dst.origin_transfer_id = new.id and (
         not coalesce(src.plan_snapshot->>'category' ~ '^__(COHORT|SPECIAL)__:', false)
         or dst.plan_snapshot->>'plan_kind' is distinct from 'GENERAL'
         or dst.plan_snapshot->>'category' is not null
         or dst.plan_snapshot->>'converted_from' is distinct from src.id::text
         or dst.root_payment_id is distinct from src.root_payment_id
         or dst.root_order_id is distinct from src.root_order_id
         or dst.original_points <> new.points or dst.paid_amount_minor <> new.amount_minor
         or not exists(
           select from card_value_lots
           where card_id = dst.id and unit_price_num = new.amount_minor and unit_price_den = new.points
         )
       ))
       or (dst.origin_transfer_id is distinct from new.id and
           (src.plan_snapshot->>'category' ~ '^__(COHORT|SPECIAL)__:' or dst.plan_snapshot->>'category' ~ '^__(COHORT|SPECIAL)__:'))
    then
      raise exception 'invalid rollover';
    end if;

    select exists(select from card_payment_sources where card_id = src.id) into src_has_sources;
    select exists(select from card_payment_sources where card_id = dst.id) into dst_has_sources;
    if dst.origin_transfer_id is distinct from new.id and src_has_sources <> dst_has_sources then
      raise exception 'mixed refund source';
    end if;

    if src_has_sources and new.amount_minor > 0 then
      rem := new.amount_minor;
      for src_lot in
        select
          cps.payment_id,
          cps.order_id,
          greatest(
            0::bigint,
            least(
              sum(cps.amount_cap_minor)::bigint - coalesce((
                select sum(rr.amount_minor)::bigint
                from refund_requests rr
                where rr.card_id = src.id
                  and rr.payment_id = cps.payment_id
                  and rr.status <> 'CANCELLED'
              ), 0::bigint),
              p.amount_minor - coalesce((
                select sum(rr.amount_minor)::bigint
                from refund_requests rr
                where rr.payment_id = cps.payment_id
                  and rr.status <> 'CANCELLED'
              ), 0::bigint)
            )
          ) as cap
        from card_payment_sources cps
        join payments p on p.id = cps.payment_id
        where cps.card_id = src.id
        group by cps.payment_id, cps.order_id, p.amount_minor
        order by min(cps.created_at), cps.payment_id
      loop
        exit when rem <= 0;
        take := least(rem, src_lot.cap);
        if take > 0 then
          insert into card_payment_sources(card_id, payment_id, order_id, amount_cap_minor, source_transfer_id)
          values (dst.id, src_lot.payment_id, src_lot.order_id, take, new.id)
          on conflict do nothing;
          rem := rem - take;
        end if;
      end loop;
    elsif dst.origin_transfer_id = new.id
          and dst.root_payment_id is not null
          and dst.root_order_id is not null
          and new.amount_minor > 0
    then
      insert into card_payment_sources(card_id, payment_id, order_id, amount_cap_minor, source_transfer_id)
      values (dst.id, dst.root_payment_id, dst.root_order_id, new.amount_minor, new.id)
      on conflict do nothing;
    end if;
  else
    if src.student_id = dst.student_id or dst.origin_transfer_id is distinct from new.id
       or dst.root_payment_id is not null or dst.root_order_id is not null
       or dst.original_points <> new.points or dst.paid_amount_minor <> new.amount_minor
       or dst.valid_from is distinct from src.valid_from or dst.expires_at <> src.expires_at
       or dst.plan_snapshot is distinct from (src.plan_snapshot || jsonb_build_object('transferred_from', src.id))
       or new.amount_minor <> div(src.available_value_minor::numeric * new.points, src.balance_points)
       or not exists(
         select from card_value_lots
         where card_id = dst.id and unit_price_num = new.amount_minor and unit_price_den = new.points
       )
    then
      raise exception 'invalid transfer';
    end if;
  end if;

  insert into card_ledger(
    card_id, event_type, available_points_delta, available_value_delta_minor,
    reserved_points_delta, reserved_value_delta_minor, actor_id, reason, transfer_group_id
  )
  values
    (src.id, new.kind || '_OUT', -new.points, -new.amount_minor, 0, 0, new.actor_id, new.reason, new.id),
    (dst.id, new.kind || '_IN', new.points, new.amount_minor, 0, 0, new.actor_id, new.reason, new.id);

  if new.kind = 'ROLLOVER' then
    update student_cards set status = 'ROLLED_OVER' where id = src.id;
  end if;
  return null;
end $$;

-- Upgrade guard_refund() to validate card_payment_sources provenance and per-card-payment cap
create or replace function guard_refund() returns trigger language plpgsql as $$
declare
  original bigint;
  card_cap bigint;
begin
  if tg_op = 'UPDATE' then
    if old.status <> 'APPROVED' or new.status <> 'PAID'
       or to_jsonb(old) - array['status', 'paid_at', 'payment_method', 'refund_id']
         <> to_jsonb(new) - array['status', 'paid_at', 'payment_method', 'refund_id']
       or not exists(
         select from refunds
         where id = new.refund_id
           and amount_minor = new.amount_minor
           and payment_id is not distinct from new.payment_id
           and bank_entry_id is not distinct from new.bank_entry_id
       )
    then
      raise exception 'invalid payout';
    end if;
  elsif new.kind = 'UNALLOCATED_BANK' then
    perform 1
    from bank_statement_entries
    where id = new.bank_entry_id
      and status = 'UNMATCHED'
      and amount_minor = new.amount_minor
    for update;
    if not found or new.status <> 'APPROVED' or (
      new.order_id is not null
      and not exists(select from orders where id = new.order_id and student_id = new.student_id)
    ) then
      raise exception 'invalid unallocated refund';
    end if;
  else
    select p.amount_minor
      into strict original
    from payments p
    join orders o on o.id = p.order_id
    join student_cards c on c.id = new.card_id
    left join order_items i on i.id = c.order_item_id
    where p.id = new.payment_id
      and p.order_id = new.order_id
      and o.student_id = new.student_id
      and c.student_id = new.student_id
      and (
        i.order_id = p.order_id
        or (c.origin_transfer_id is not null and c.root_payment_id = p.id and c.root_order_id = p.order_id)
        or exists(
          select from card_payment_sources cps
          where cps.card_id = c.id
            and cps.payment_id = p.id
            and cps.order_id = p.order_id
        )
      )
    for update of p;

    select coalesce(sum(amount_cap_minor), 0)
      into card_cap
    from card_payment_sources
    where card_id = new.card_id
      and payment_id = new.payment_id
      and order_id = new.order_id;

    if new.status <> 'APPROVED'
       or new.amount_minor + (
         select coalesce(sum(amount_minor), 0)
         from refund_requests
         where payment_id = new.payment_id and status <> 'CANCELLED'
       ) > original
       or (
         card_cap > 0 and new.amount_minor + (
           select coalesce(sum(amount_minor), 0)
           from refund_requests
           where card_id = new.card_id
             and payment_id = new.payment_id
             and status <> 'CANCELLED'
         ) > card_cap
       )
    then
      raise exception 'refund limit';
    end if;
  end if;
  return new;
end $$;

-- 3. Immutable waiver_templates content (only active flag may toggle)
create or replace function guard_waiver_template_update() returns trigger language plpgsql as $$
begin
  if new.id is distinct from old.id
     or new.created_at is distinct from old.created_at
     or new.version is distinct from old.version
     or new.title is distinct from old.title
     or new.content is distinct from old.content
  then
    raise exception 'waiver template content is immutable';
  end if;
  return new;
end $$;

create trigger guard_waiver_template_immutable
  before update on waiver_templates
  for each row execute function guard_waiver_template_update();
