-- v0.9.0 commercial operations suite & booking reliability hardening:
-- 1. Unpaid general order payment_due_at for automatic stale order cleanup (O05)
-- 2. Official sequential immutable order receipts (RCP-YYYYMM-NNNNNN) with buyer title / tax ID
-- 3. Self-service password reset tokens (30-min single-use hashed)
-- 4. Cohort leave & make-up credit system (P0 deferred-revenue balanced)
-- 5. Teacher substitute request & admin review workflow

-- 1. Unpaid general order expiry deadline
alter table orders
  add column payment_due_at timestamptz;

create index orders_unpaid_due on orders(payment_due_at)
  where status = 'PENDING_PAYMENT' and payment_due_at is not null;

-- 2. Sequential immutable official receipts
create table receipt_sequences (
  period_ym text primary key check (period_ym ~ '^\d{6}$'),
  last_seq int not null default 0 check (last_seq >= 0)
);

create or replace function next_receipt_no(issued_at timestamptz default clock_timestamp())
returns text language plpgsql as $$
declare
  ym text := to_char(issued_at at time zone 'Asia/Taipei', 'YYYYMM');
  seq int;
begin
  insert into receipt_sequences(period_ym, last_seq) values (ym, 1)
  on conflict (period_ym) do update set last_seq = receipt_sequences.last_seq + 1
  returning last_seq into seq;
  return 'RCP-' || ym || '-' || lpad(seq::text, 6, '0');
end $$;

create table order_receipts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz(3) not null default now(),
  receipt_no text not null unique check (btrim(receipt_no) <> ''),
  order_id uuid not null unique references orders(id),
  payment_id uuid not null unique references payments(id),
  issued_at timestamptz(3) not null,
  buyer_title text not null default '' check (char_length(buyer_title) <= 120),
  buyer_tax_id text not null default '' check (buyer_tax_id = '' or buyer_tax_id ~ '^\d{8}$'),
  studio_snapshot jsonb not null,
  student_snapshot jsonb not null,
  order_snapshot jsonb not null,
  payment_snapshot jsonb not null,
  reprint_count int not null default 0 check (reprint_count >= 0)
);

create index order_receipts_issued on order_receipts(issued_at desc);

create or replace function guard_order_receipt_update() returns trigger language plpgsql as $$
begin
  if new.id is distinct from old.id
     or new.created_at is distinct from old.created_at
     or new.receipt_no is distinct from old.receipt_no
     or new.order_id is distinct from old.order_id
     or new.payment_id is distinct from old.payment_id
     or new.issued_at is distinct from old.issued_at
     or new.studio_snapshot is distinct from old.studio_snapshot
     or new.student_snapshot is distinct from old.student_snapshot
     or new.order_snapshot is distinct from old.order_snapshot
     or new.payment_snapshot is distinct from old.payment_snapshot
     or new.reprint_count < old.reprint_count
  then
    raise exception 'order receipt snapshot is immutable';
  end if;
  return new;
end $$;

create trigger guard_order_receipt_immutable
  before update on order_receipts
  for each row execute function guard_order_receipt_update();
create trigger no_delete before delete on order_receipts
  for each row execute function deny_change();
create trigger no_truncate before truncate on order_receipts
  for each statement execute function deny_change();

-- Backfill existing FULFILLED orders in chronological order
do $$
declare
  rec record;
begin
  for rec in
    select
      o.id as order_id,
      o.created_at as order_created_at,
      o.status as order_status,
      o.subtotal_minor,
      o.discount_minor,
      o.total_minor,
      o.coupon_code,
      o.cohort_id,
      o.special_session_id,
      o.last5,
      i.plan_snapshot,
      st.id as student_id,
      st.name as student_name,
      st.member_no,
      u.email as student_email,
      u.phone as student_phone,
      p.id as payment_id,
      p.method as payment_method,
      p.amount_minor as payment_amount_minor,
      p.reference as payment_reference,
      p.created_at as paid_at,
      ss.studio_name,
      ss.studio_subtitle,
      ss.contact_phone,
      ss.contact_address,
      ss.business_hours
    from orders o
    join order_items i on i.order_id = o.id
    join payments p on p.order_id = o.id
    join students st on st.id = o.student_id
    join users u on u.id = st.user_id
    join studio_settings ss on ss.id = 1
    where o.status = 'FULFILLED'
      and not exists (select 1 from order_receipts r where r.order_id = o.id)
    order by p.created_at asc, p.id asc
  loop
    insert into order_receipts(
      receipt_no, order_id, payment_id, issued_at,
      studio_snapshot, student_snapshot, order_snapshot, payment_snapshot
    )
    values (
      next_receipt_no(rec.paid_at),
      rec.order_id,
      rec.payment_id,
      rec.paid_at,
      jsonb_build_object(
        'studio_name', rec.studio_name,
        'studio_subtitle', rec.studio_subtitle,
        'contact_phone', rec.contact_phone,
        'contact_address', rec.contact_address,
        'business_hours', rec.business_hours
      ),
      jsonb_build_object(
        'id', rec.student_id,
        'name', rec.student_name,
        'member_no', rec.member_no,
        'email', rec.student_email,
        'phone', rec.student_phone
      ),
      jsonb_build_object(
        'id', rec.order_id,
        'created_at', rec.order_created_at,
        'status', rec.order_status,
        'plan_name', coalesce(rec.plan_snapshot->>'name', ''),
        'plan_kind', coalesce(rec.plan_snapshot->>'plan_kind', 'GENERAL'),
        'subtotal_minor', rec.subtotal_minor::text,
        'discount_minor', rec.discount_minor::text,
        'total_minor', rec.total_minor::text,
        'coupon_code', rec.coupon_code,
        'cohort_id', rec.cohort_id,
        'special_session_id', rec.special_session_id
      ),
      jsonb_build_object(
        'id', rec.payment_id,
        'method', rec.payment_method,
        'amount_minor', rec.payment_amount_minor::text,
        'reference', rec.payment_reference,
        'paid_at', rec.paid_at,
        'last5', rec.last5
      )
    )
    on conflict do nothing;
  end loop;
end $$;

-- 3. Self-service password reset tokens
create table password_reset_tokens (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz(3) not null default now(),
  user_id uuid not null references users(id),
  token_hash text not null unique check (btrim(token_hash) <> ''),
  expires_at timestamptz(3) not null,
  used_at timestamptz(3),
  requested_ip text not null default ''
);
create index password_reset_tokens_user on password_reset_tokens(user_id, created_at desc);
create index password_reset_tokens_expires on password_reset_tokens(expires_at) where used_at is null;

-- 4. Cohort leave & make-up entitlement system
alter table cohorts
  add column max_leave_count int not null default 0 check (max_leave_count >= 0 and max_leave_count <= 50),
  add column makeup_valid_days int not null default 30 check (makeup_valid_days between 1 and 365),
  add column makeup_category text;

create table cohort_leave_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz(3) not null default now(),
  cohort_id uuid not null references cohorts(id),
  cohort_enrollment_id uuid not null references cohort_enrollments(id),
  booking_id uuid not null unique references bookings(id),
  student_id uuid not null references students(id),
  source_card_id uuid references student_cards(id),
  points_released bigint not null check (points_released > 0),
  value_released_minor bigint not null check (value_released_minor >= 0),
  makeup_category text,
  makeup_expires_at timestamptz not null,
  status text not null default 'APPROVED' check (status in ('APPROVED', 'REDEEMED', 'EXPIRED')),
  makeup_booking_id uuid unique references bookings(id),
  redeemed_at timestamptz(3),
  reason text not null default '' check (char_length(reason) <= 500),
  requested_by uuid not null references users(id)
);
create index cohort_leave_requests_student on cohort_leave_requests(student_id, status, makeup_expires_at);
create index cohort_leave_requests_enrollment on cohort_leave_requests(cohort_enrollment_id);
create trigger no_delete before delete on cohort_leave_requests
  for each row execute function deny_change();
create trigger no_truncate before truncate on cohort_leave_requests
  for each statement execute function deny_change();

-- 5. Teacher substitute requests & admin review
create table substitute_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz(3) not null default now(),
  session_id uuid not null references class_sessions(id),
  requester_teacher_id uuid not null references teachers(id),
  proposed_teacher_id uuid references teachers(id),
  assigned_teacher_id uuid references teachers(id),
  status text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  reason text not null check (btrim(reason) <> '' and char_length(reason) <= 500),
  reviewer_id uuid references users(id),
  review_note text not null default '' check (char_length(review_note) <= 500),
  reviewed_at timestamptz(3),
  check (proposed_teacher_id is null or proposed_teacher_id <> requester_teacher_id),
  check (assigned_teacher_id is null or assigned_teacher_id <> requester_teacher_id)
);
create unique index one_pending_substitute_per_session
  on substitute_requests(session_id) where status = 'PENDING';
create index substitute_requests_status on substitute_requests(status, created_at desc);
create index substitute_requests_requester on substitute_requests(requester_teacher_id, created_at desc);
create trigger no_delete before delete on substitute_requests
  for each row execute function deny_change();
create trigger no_truncate before truncate on substitute_requests
  for each statement execute function deny_change();
