-- v0.5.0 schema: card freeze/unfreeze, converted-card root payment traceability,
-- first-time trial card plans, and immutable digital health/liability waivers.

-- 1. Card freeze status and lifecycle table
do $$
declare c_name text;
begin
  for c_name in
    select conname
    from pg_constraint
    where conrelid = 'student_cards'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%ROLLED_OVER%'
      and pg_get_constraintdef(oid) like '%PENDING_ACTIVATION%'
  loop
    execute format('alter table student_cards drop constraint %I', c_name);
  end loop;
end $$;

alter table student_cards
  add constraint student_cards_status_check
    check (status in ('ACTIVE', 'PENDING_ACTIVATION', 'FROZEN', 'EXPIRED', 'VOIDED', 'ROLLED_OVER'));

create table card_freezes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  card_id uuid not null references student_cards(id),
  frozen_at timestamptz not null default clock_timestamp(),
  planned_resume_at timestamptz not null,
  resumed_at timestamptz,
  old_expiry timestamptz not null,
  new_expiry timestamptz,
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'RESUMED')),
  reason text not null check (btrim(reason) <> ''),
  resume_reason text,
  actor_id uuid not null references users(id),
  resume_actor_id uuid references users(id),
  check (planned_resume_at > frozen_at),
  check (
    (
      status = 'ACTIVE'
      and resumed_at is null
      and new_expiry is null
      and resume_reason is null
      and resume_actor_id is null
    )
    or (
      status = 'RESUMED'
      and resumed_at is not null
      and resumed_at >= frozen_at
      and new_expiry is not null
      and new_expiry >= old_expiry
      and nullif(btrim(resume_reason), '') is not null
      and resume_actor_id is not null
    )
  )
);

create unique index one_active_freeze_per_card
  on card_freezes(card_id)
  where status = 'ACTIVE';
create index card_freezes_due_resume
  on card_freezes(planned_resume_at)
  where status = 'ACTIVE';
create index card_freezes_by_card
  on card_freezes(card_id, frozen_at desc);

create function guard_card_freeze() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'append only: card_freezes';
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'ACTIVE'
       and new.status = 'RESUMED'
       and to_jsonb(old) - array['status', 'resumed_at', 'new_expiry', 'resume_reason', 'resume_actor_id']
         = to_jsonb(new) - array['status', 'resumed_at', 'new_expiry', 'resume_reason', 'resume_actor_id']
    then
      return new;
    end if;
    raise exception 'invalid freeze transition';
  end if;
  return new;
end $$;

create trigger guard_freeze
  before update or delete on card_freezes
  for each row execute function guard_card_freeze();
create trigger no_truncate
  before truncate on card_freezes
  for each statement execute function deny_change();

-- 2. Root payment traceability for direct-to-general converted cards (Codex P1-01)
alter table student_cards
  add column root_payment_id uuid references payments(id),
  add column root_order_id uuid references orders(id),
  add constraint card_root_source_pair check (
    (root_payment_id is null) = (root_order_id is null)
  );

-- Backfill existing cards inside the migration transaction.
alter table student_cards disable trigger protect_identity;

update student_cards c
set root_payment_id = p.id,
    root_order_id = i.order_id
from order_items i
join payments p on p.order_id = i.order_id
where c.order_item_id = i.id;

with recursive lineage as (
  select c.id, c.student_id, c.root_payment_id, c.root_order_id
  from student_cards c
  where c.root_payment_id is not null
  union all
  select dst.id, dst.student_id, l.root_payment_id, l.root_order_id
  from lineage l
  join card_transfers t on t.from_card_id = l.id and t.kind = 'ROLLOVER'
  join student_cards dst on dst.id = t.to_card_id
    and dst.origin_transfer_id = t.id
    and dst.student_id = l.student_id
  where dst.root_payment_id is null
)
update student_cards c
set root_payment_id = l.root_payment_id,
    root_order_id = l.root_order_id
from lineage l
where c.id = l.id
  and c.root_payment_id is null;

alter table student_cards enable trigger protect_identity;

create function set_card_root_source() returns trigger language plpgsql as $$
declare
  p_id uuid;
  o_id uuid;
begin
  if new.order_item_id is not null then
    select p.id, i.order_id
      into strict p_id, o_id
    from order_items i
    join payments p on p.order_id = i.order_id
    where i.id = new.order_item_id;
    new.root_payment_id := p_id;
    new.root_order_id := o_id;
  elsif new.batch_id is not null then
    if new.root_payment_id is not null or new.root_order_id is not null then
      raise exception 'migration card cannot carry payment root';
    end if;
  end if;
  return new;
end $$;

create trigger card_root_source
  before insert on student_cards
  for each row execute function set_card_root_source();

-- Enforce root_payment_id lineage on dedicated-to-general conversions and keep
-- cross-student transfers unlinked from the original payer's payment.
create or replace function post_card_transfer() returns trigger language plpgsql as $$
declare src student_cards; dst student_cards;
begin
  perform id from student_cards where id in (new.from_card_id, new.to_card_id) order by id for update;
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

create or replace function guard_refund() returns trigger language plpgsql as $$
declare original bigint;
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
      )
    for update of p;
    if new.status <> 'APPROVED' or new.amount_minor +
      (select coalesce(sum(amount_minor), 0) from refund_requests where payment_id = new.payment_id and status <> 'CANCELLED') > original
    then
      raise exception 'refund limit';
    end if;
  end if;
  return new;
end $$;

create index student_cards_root_payment on student_cards(root_payment_id) where root_payment_id is not null;

-- 3. First-time trial card plans and digital health/liability waivers
alter table card_plans
  add column first_time_only boolean not null default false;

create table waiver_templates (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz(3) not null default now(),
  version int not null unique check (version >= 1),
  title text not null check (btrim(title) <> ''),
  content text not null check (btrim(content) <> ''),
  active boolean not null default true,
  unique (id, version)
);
create unique index one_active_waiver_template on waiver_templates(active) where active;
create trigger no_delete before delete on waiver_templates for each row execute function deny_change();
create trigger no_truncate before truncate on waiver_templates for each statement execute function deny_change();

insert into waiver_templates(version, title, content, active)
values (
  1,
  '教室安全、健康告知與預約規範同意書 v1',
  E'一、健康與體能告知\n本人確認參與本教室各項團體課、一對一私教、期班及特別課前，已評估自身身體狀況並主動填寫傷病、手術、懷孕或特殊醫療需求。若課中感到不適，將立即停止動作並通知授課老師。\n\n二、預約、取消與課卡點數規範\n本人知悉並同意各場次依設定之免費取消期限計點，逾期取消或未出席將依課卡規定扣點；課卡效期、凍結展延、轉讓、期班開班人數與退費辦法皆依本教室公告與系統紀錄為準。\n\n三、隱私與電子簽署效力\n本人同意本教室於課務安全、出缺席點名、帳務核對與通知聯繫範圍內使用個人資料，且本電子同意紀錄（含簽署版本、內容雜湊與時間戳記）具正式同意效力。',
  true
)
on conflict (version) do nothing;

create table student_waivers (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz(3) not null default now(),
  student_id uuid not null references students(id),
  template_id uuid not null,
  version int not null check (version >= 1),
  content_digest text not null check (btrim(content_digest) <> ''),
  agreed_at timestamptz(3) not null default now(),
  ip text not null check (btrim(ip) <> ''),
  unique (student_id, version),
  foreign key (template_id, version) references waiver_templates(id, version)
);
create index student_waivers_by_student on student_waivers(student_id, agreed_at desc);
create trigger immutable before update or delete on student_waivers for each row execute function deny_change();
create trigger immutable_all before truncate on student_waivers for each statement execute function deny_change();
