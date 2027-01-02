import {
  z,
  empty,
  id,
  date,
  ensure,
  fail,
  tx,
  epoch,
  type Sql,
  type Route,
  type Ctx,
} from "./core.ts";
import { autoUnfreeze, expire } from "./cards.ts";
import { autoCancel } from "./bookings.ts";
import { scanScheduledNotifications } from "./line.ts";
import { hasActiveBaseSalaryInPeriod } from "./payroll.ts";
import { cancelPendingOrder, promoteReleasedSeats } from "./refunds.ts";
// Included in ORDER_BANK so existing close checks and the six-rule API agree.
const REFUND_INTEGRITY = `select coalesce(r.id,b.id) id
 from (select * from bank_statement_entries where status='UNALLOCATED_REFUND') b
 full join (select * from refund_requests where kind='UNALLOCATED_BANK') r on r.bank_entry_id=b.id
 left join refunds f on f.id=r.refund_id left join orders o on o.id=r.order_id
 where b.id is null or r.id is null or b.unallocated_refund_request_id is distinct from r.id
 or b.matched_payment_id is not null or b.amount_minor<>r.amount_minor or r.status not in ('APPROVED','PAID')
 or r.payment_id is not null or r.card_id is not null or r.points<>0
 or (r.order_id is not null and o.student_id is distinct from r.student_id)
 or (r.disposition='CANCEL_ORDER_AND_REFUND' and (o.status is distinct from 'CANCELLED' or o.needs_refund_review
   or exists(select from order_seat_holds h where h.order_id=o.id and h.status='ACTIVE')))
 or (r.status='PAID')<>(f.id is not null)
 or (f.id is not null and (f.bank_entry_id is distinct from b.id or f.amount_minor<>r.amount_minor or f.payment_id is not null))
union select coalesce(x.source_id,j.source_id) from
 (select id source_id,'REFUND_APPROVE' kind,'AVAILABLE' dr,'REFUND_PAYABLE' cr,amount_minor amount
    from refund_requests where kind='CARD_REFUND'
  union all select id,'UNALLOCATED_BANK_IN','BANK','REFUND_PAYABLE',amount_minor
    from refund_requests where kind='UNALLOCATED_BANK'
  union all select refund_id,'REFUND_PAID','REFUND_PAYABLE',payment_method,amount_minor from refund_requests where status='PAID') x
 full join (select * from journal_entries where kind in ('REFUND_APPROVE','UNALLOCATED_BANK_IN','REFUND_PAID')) j using(source_id,kind)
 where x.source_id is null or j.id is null or (select count(*) from journal_lines where entry_id=j.id)<>2
 or not exists(select from journal_lines where entry_id=j.id and account=x.dr and debit_minor=x.amount)
 or not exists(select from journal_lines where entry_id=j.id and account=x.cr and credit_minor=x.amount)`;
// All checks run under one PostgreSQL snapshot. Amounts never pass through JS Number.
const rules = {
  CARD_BALANCE: `select c.id from student_cards c left join card_ledger l on l.card_id=c.id group by c.id
having c.balance_points<>coalesce(sum(l.available_points_delta),0) or c.reserved_points<>coalesce(sum(l.reserved_points_delta),0)
or c.available_value_minor<>coalesce(sum(l.available_value_delta_minor),0) or c.reserved_value_minor<>coalesce(sum(l.reserved_value_delta_minor),0)
union select t.id from card_transfers t left join card_ledger l on l.transfer_group_id=t.id
group by t.id having count(l.id)<>2
or count(*) filter(where l.card_id=t.from_card_id and l.event_type=t.kind||'_OUT'
  and l.available_points_delta=-t.points and l.available_value_delta_minor=-t.amount_minor)<>1
or count(*) filter(where l.card_id=t.to_card_id and l.event_type=t.kind||'_IN'
  and l.available_points_delta=t.points and l.available_value_delta_minor=t.amount_minor)<>1
or bool_or(l.reserved_points_delta<>0 or l.reserved_value_delta_minor<>0 or l.actor_id<>t.actor_id or l.reason<>t.reason)
union select c.id from student_cards c where (c.status='ROLLED_OVER')<>
  exists(select from card_transfers t where t.kind='ROLLOVER' and t.from_card_id=c.id)
or (c.status='FROZEN')<>exists(select from card_freezes f where f.card_id=c.id and f.status='ACTIVE')`,
  BOOKING: `select b.id from bookings b left join booking_card_allocations a on a.booking_id=b.id group by b.id having b.points_charged<>coalesce(sum(a.points),0) or b.value_charged_minor<>coalesce(sum(a.amount_minor),0)
union select a.id from booking_card_allocations a join bookings b on b.id=a.booking_id join student_cards c on c.id=a.card_id left join card_ledger l on l.allocation_id=a.id
group by a.id,b.id,c.id having c.student_id<>b.student_id or count(*) filter(where l.event_type in ('BOOKING_DEBIT','MIGRATION_OPENING_RESERVED'))<>1
or bool_or(l.card_id<>a.card_id) or max(l.reserved_points_delta)<>a.points or max(l.reserved_value_delta_minor)<>a.amount_minor
or sum(l.reserved_points_delta)<>case when b.status='CONFIRMED' then a.points else 0 end
or sum(l.reserved_value_delta_minor)<>case when b.status='CONFIRMED' then a.amount_minor else 0 end
union select s.id from class_sessions s where booked_count<>(select count(*) from bookings b where b.session_id=s.id and b.status in ('CONFIRMED','ATTENDED','NO_SHOW'))`,
  DEFERRED: `with total as (select coalesce(sum(available_value_minor),0) available,coalesce(sum(reserved_value_minor),0) reserved from student_cards),
j as (select coalesce(sum(credit_minor-debit_minor) filter(where account='AVAILABLE'),0) available,coalesce(sum(credit_minor-debit_minor) filter(where account='RESERVED'),0) reserved from journal_lines)
select 'deferred' id,total.available::text cards_available,total.reserved::text cards_reserved,j.available::text book_available,j.reserved::text book_reserved from total,j where total.available<>j.available or total.reserved<>j.reserved
union all select b.id::text,null,null,null,null from bookings b where b.status in ('ATTENDED','NO_SHOW','LATE_CANCEL') and b.value_charged_minor<>coalesce((select sum(credit_minor) from journal_lines l join journal_entries e on e.id=l.entry_id where e.source_id=b.id and l.account='REVENUE'),0)
union all select e.id::text,null,null,null,null from journal_entries e left join journal_lines l on e.id=l.entry_id group by e.id having sum(debit_minor) is distinct from sum(credit_minor) or count(l.id)<2`,
  ORDER_BANK: `select o.id from orders o left join order_items i on i.order_id=o.id left join payments p on p.order_id=o.id left join student_cards c on c.order_item_id=i.id left join bank_statement_entries b on b.matched_payment_id=p.id left join coupon_redemptions cr on cr.order_id=o.id
where i.id is null or o.total_minor<>o.subtotal_minor-o.discount_minor
or (o.coupon_id is not null)<>(cr.id is not null) or (cr.id is not null and (cr.coupon_id<>o.coupon_id or cr.student_id<>o.student_id or cr.discount_minor<>o.discount_minor))
or (o.status='FULFILLED')<>(p.id is not null) or (p.id is null)<>(c.id is null)
or p.amount_minor<>o.total_minor or c.student_id<>o.student_id or c.paid_amount_minor<>p.amount_minor
or (p.method='BANK')<>(b.id is not null) or b.amount_minor<>p.amount_minor or b.bank_account_id<>o.bank_account_id
or (c.id is not null and not exists(select from card_ledger where card_id=c.id and event_type='PURCHASE_CREDIT' and available_value_delta_minor=p.amount_minor))
or (p.id is not null and not exists(select from journal_entries e join journal_lines l on l.entry_id=e.id where e.kind='SALE' and e.source_id=p.id and l.account=p.method and l.debit_minor=p.amount_minor))
or (select coalesce(sum(amount_minor),0) from refunds where payment_id=p.id)>p.amount_minor
union select cp.id from coupons cp where cp.redeemed_count<>(select count(*) from active_coupon_redemptions cr where cr.coupon_id=cp.id)
union select cr.id from coupon_redemptions cr join orders o on o.id=cr.order_id left join coupon_releases l on l.redemption_id=cr.id
 where (o.status='CANCELLED')<>(l.id is not null) or l.order_id<>o.id or l.coupon_id<>cr.coupon_id or l.student_id<>cr.student_id
union select p.id from payments p join refund_requests r on r.payment_id=p.id where r.status<>'CANCELLED' group by p.id having sum(r.amount_minor)>p.amount_minor
union select r.card_id from refund_requests r
 where r.kind='CARD_REFUND' and r.status<>'CANCELLED'
 group by r.card_id,r.payment_id
 having sum(r.amount_minor)>(select coalesce(sum(cps.amount_cap_minor),0)
   from card_payment_sources cps where cps.card_id=r.card_id and cps.payment_id=r.payment_id)
union select r.id from refund_requests r join payments p on p.id=r.payment_id join student_cards c on c.id=r.card_id
 left join order_items i on i.id=c.order_item_id left join card_ledger d on d.id=r.id left join refunds f on f.id=r.refund_id
 join orders original on original.id=p.order_id
 where r.order_id is distinct from p.order_id
 or r.student_id<>c.student_id or original.student_id<>c.student_id
 or (i.order_id is distinct from p.order_id
   and (c.root_payment_id is distinct from p.id or c.root_order_id is distinct from p.order_id)
   and not exists(select from card_payment_sources cps
     where cps.card_id=c.id and cps.payment_id=p.id and cps.order_id=p.order_id))
 or d.id is null or d.event_type<>'REFUND_DEBIT' or d.card_id<>r.card_id or d.available_points_delta<>-r.points or d.available_value_delta_minor<>-r.amount_minor
 or (r.status='PAID')<>(f.id is not null) or f.payment_id<>p.id or f.amount_minor<>r.amount_minor
union select id from card_ledger d where event_type='REFUND_DEBIT' and not exists(select from refund_requests where id=d.id and kind='CARD_REFUND')
union select id from refunds f where not exists(select from refund_requests where refund_id=f.id)
union ${REFUND_INTEGRITY}
union select o.id from orders o where o.session_ids_snapshot is not null and o.status='FULFILLED' and (
 cardinality(o.session_ids_snapshot)<>(select count(*) from order_seat_holds h where h.order_id=o.id and h.status='CONVERTED' and h.session_id=any(o.session_ids_snapshot))
 or (o.cohort_id is not null and not exists(select from cohort_enrollments ce where ce.order_id=o.id and ce.student_id=o.student_id and ce.cohort_id=o.cohort_id
 and ce.points_charged=o.expected_points_snapshot and ce.value_charged_minor=o.total_minor and ce.session_count=cardinality(o.session_ids_snapshot))))
union select t.id from card_transfers t join student_cards f on f.id=t.from_card_id
join student_cards d on d.id=t.to_card_id left join card_value_lots v on v.card_id=d.id
where (t.kind='ROLLOVER')<>(f.student_id=d.student_id)
or (t.kind='ROLLOVER' and d.origin_transfer_id=t.id and
   (d.root_payment_id is distinct from f.root_payment_id or d.root_order_id is distinct from f.root_order_id))
or (t.kind='TRANSFER' and (d.origin_transfer_id is distinct from t.id or d.order_item_id is not null
  or d.root_payment_id is not null or d.root_order_id is not null
  or d.original_points<>t.points or d.paid_amount_minor<>t.amount_minor
  or d.plan_snapshot->>'transferred_from' is distinct from f.id::text
  or v.unit_price_den is distinct from t.points or v.unit_price_num is distinct from t.amount_minor))
or exists(select from journal_entries e where e.source_id=t.id)
or exists(select from card_ledger l join journal_entries e on e.source_id=l.id where l.transfer_group_id=t.id)`,
  PAYROLL: `select a.id from class_sessions a left join session_pay_snapshots p on p.session_id=a.id
where (a.status='COMPLETED')<>(p.id is not null) or a.actual_teacher_id<>p.teacher_id
union select p.id from session_pay_snapshots p join class_sessions a on a.id=p.session_id join payroll_runs r on (a.starts_at at time zone 'Asia/Taipei')::date>=r.period_start and (a.starts_at at time zone 'Asia/Taipei')::date<r.period_end
left join payroll_statements t on t.run_id=r.id and t.revision=r.revision and t.teacher_id=p.teacher_id
left join payroll_items i on i.statement_id=t.id and i.source_id=p.id and i.item_type='SESSION'
where r.status<>'DRAFT' and (i.id is null or i.amount_minor<>p.amount_minor)
union select t.id from payroll_statements t join payroll_runs r on r.id=t.run_id and r.revision=t.revision left join payroll_payments pp on pp.statement_id=t.id
where t.net_minor is distinct from (select sum(amount_minor) from payroll_items where statement_id=t.id)
or (r.status='PAID' and pp.id is null) or pp.amount_minor<>t.net_minor
union select i.id from payroll_items i join payroll_statements t on t.id=i.statement_id join payroll_runs r on r.id=t.run_id and r.revision=t.revision
 left join session_pay_snapshots p on p.id=i.source_id where i.item_type='SESSION' and (p.id is null or p.teacher_id<>t.teacher_id or i.amount_minor<>p.amount_minor)
 union select i.id from payroll_items i join payroll_statements t on t.id=i.statement_id
 left join payroll_adjustments a on a.id=i.source_id
 where i.item_type='ADJUSTMENT' and (a.id is null or a.teacher_id<>t.teacher_id or a.run_id<>t.run_id or a.amount_minor<>i.amount_minor)
 union select a.id from payroll_adjustments a join payroll_runs r on r.id=a.run_id
 where r.status<>'DRAFT' and not exists(select from payroll_statements t join payroll_items i on i.statement_id=t.id
   where t.run_id=r.id and t.revision=r.revision and t.teacher_id=a.teacher_id and i.item_type='ADJUSTMENT' and i.source_id=a.id)
 union select coalesce(x.source_id,j.source_id) from (
   select t.id source_id,'SALARY' kind,'PAYROLL' dr,'PAYABLE' cr,t.net_minor amount
   from payroll_statements t join payroll_runs r on r.id=t.run_id and r.revision=t.revision
   where r.status in ('CONFIRMED','PAID') and t.net_minor>0
   union all select id,'SALARY_PAID','PAYABLE','BANK',amount_minor from payroll_payments where amount_minor>0
 ) x full join (select * from journal_entries where kind in ('SALARY','SALARY_PAID')) j using(source_id,kind)
 where x.source_id is null or j.id is null or (select count(*) from journal_lines where entry_id=j.id)<>2
 or not exists(select from journal_lines where entry_id=j.id and account=x.dr and debit_minor=x.amount)
 or not exists(select from journal_lines where entry_id=j.id and account=x.cr and credit_minor=x.amount)`,
  HASH_CHAIN: `select id from (select id,entry_hash,ledger_hash(l) actual,sequence_no,row_number() over w n,previous_hash,lag(entry_hash,1,repeat('0',64)) over w prev from card_ledger l window w as(partition by card_id order by sequence_no)) h where actual<>entry_hash or prev<>previous_hash or sequence_no<>n`,
};
export async function check(s: Sql) {
  const summary: Record<string, number> = {},
    issues = [];
  for (const [rule_code, q] of Object.entries(rules)) {
    const rows = await s.rows(q);
    summary[rule_code] = rows.length;
    for (const x of rows)
      issues.push({ rule_code, entity_id: x.id, details: x });
  }
  const run = await s.insert("reconciliation_runs", {
    summary,
    result: issues.length ? "FAIL" : "PASS",
  });
  for (const i of issues)
    await s.insert("reconciliation_issues", { run_id: run.id, ...i });
  return { ...run, issues };
}
// The six checks use a single MVCC snapshot. Close also serializes salary changes.
const checkCounts = Object.entries(rules)
  .map(([key, sql]) => `'${key}',(select count(*) from (${sql}) issue)`)
  .join(",");
async function precheck(s: Sql, ref: string) {
  const { period_start, period_end } = await s.one(
    "select period_start,period_end from accounting_periods where id=$1",
    ref,
  );
  const hasBase = await hasActiveBaseSalaryInPeriod(
    s,
    period_start,
    period_end,
  );
  const row = await s.one(
    `with p as (select *,period_start::timestamp at time zone 'Asia/Taipei' lo,period_end::timestamp at time zone 'Asia/Taipei' hi from accounting_periods where id=$1),
 sessions as (select a.* from class_sessions a,p where a.starts_at>=p.lo and a.starts_at<p.hi)
 select p.status,p.hi<=clock_timestamp() elapsed,
 (select count(*)::int from sessions where starts_at<=clock_timestamp() and status='PUBLISHED') uncompleted_sessions,
 (select count(*)::int from bookings b join sessions a on a.id=b.session_id where b.status='CONFIRMED' and a.ends_at<=clock_timestamp()) unsettled_bookings,
 (select count(*)::int from sessions a where status='COMPLETED' and not exists(select from session_pay_snapshots where session_id=a.id)) missing_pay_snapshots,
 (select count(*)::int from bank_statement_entries where status='UNMATCHED' and tx_date>=p.period_start and tx_date<p.period_end) unmatched_bank_entries,
 (select count(*)::int from orders where needs_refund_review and created_at>=p.lo and created_at<p.hi) needs_refund_review_orders,
 (($2::boolean or exists(select from sessions where status='COMPLETED'))
 and not exists(select from payroll_runs r where r.period_start=p.period_start and r.period_end=p.period_end and r.status in ('CONFIRMED','PAID')))::int unconfirmed_payroll_runs,
 (select count(*)::int from refund_requests where status='APPROVED' and created_at<p.hi) pending_refunds,
 json_build_object(${checkCounts}) summary from p`,
    ref,
    hasBase,
  );
  const blockers = [
    "uncompleted_sessions",
    "unsettled_bookings",
    "missing_pay_snapshots",
    "unmatched_bank_entries",
    "needs_refund_review_orders",
    "unconfirmed_payroll_runs",
    "pending_refunds",
  ].filter((key) => row[key] > 0);
  const result = Object.values(row.summary).every((n) => n === 0)
    ? "PASS"
    : "FAIL";
  if (result === "FAIL") blockers.push("reconciliation_failed");
  if (!row.elapsed) blockers.push("period_pending");
  if (row.status !== "OPEN") blockers.push("period_closed");
  return { ...row, result, blockers, can_close: !blockers.length };
}
export function accounting(route: Route) {
  route(
    "GET",
    "/admin/accounting-periods/:id/precheck",
    "ADMIN",
    empty,
    ({ s, ref }) => precheck(s, ref),
  );
  route(
    "GET",
    "/admin/accounting/deferred-revenue",
    "ADMIN",
    empty,
    async ({ s }) =>
      s.rows(
        "select id,student_id,status,available_value_minor,reserved_value_minor,available_value_minor+reserved_value_minor total_minor from student_cards where status<>'VOIDED'",
      ),
  );
  route("GET", "/admin/accounting/journals", "ADMIN", empty, async ({ s }) =>
    s.rows(
      "select e.*,l.account,l.debit_minor,l.credit_minor from journal_entries e join journal_lines l on l.entry_id=e.id order by e.created_at desc",
    ),
  );
  route("POST", "/admin/reconciliation-runs", "FINANCE", empty, (c) =>
    check(c.s),
  );
  route("GET", "/admin/reconciliation-runs", "ADMIN", empty, (c) =>
    c.s.rows("select * from reconciliation_runs order by created_at desc"),
  );
  route(
    "GET",
    "/admin/reconciliation-runs/:id",
    "ADMIN",
    empty,
    async ({ s, ref }) => ({
      ...(await s.one("select * from reconciliation_runs where id=$1", ref)),
      issues: await s.rows(
        "select * from reconciliation_issues where run_id=$1",
        ref,
      ),
    }),
  );
  route("GET", "/admin/audit-logs", "ADMIN", empty, (c) =>
    c.s.rows("select * from audit_logs order by seq desc limit 500"),
  );
  route(
    "POST",
    "/admin/accounting-periods",
    "FINANCE",
    z.strictObject({ period_start: date }),
    async ({ s }, b) =>
      s.one(
        "insert into accounting_periods(period_start,period_end) values($1,$1::date+interval '1 month') returning *",
        b.period_start,
      ),
  );
  route("GET", "/admin/accounting-periods", "ADMIN", empty, (c) =>
    c.s.rows("select * from accounting_periods order by period_start desc"),
  );
  route(
    "POST",
    "/admin/accounting-periods/:id/close",
    "FINANCE",
    empty,
    async ({ s, ref, u, reply }) => {
      await s.rows("select pg_advisory_xact_lock(7162)");
      await s.rows("select pg_advisory_xact_lock(47111)");
      const report = await precheck(s, ref);
      if (!report.can_close) {
        const message = report.blockers.join(",");
        reply.serializer(() =>
          JSON.stringify({
            error: "CONFLICT",
            message,
            blockers: report.blockers,
          }),
        );
        fail("CONFLICT", 409, message);
      }
      ensure((await check(s)).result === "PASS", "RECONCILIATION_FAILED");
      return s.one(
        "update accounting_periods set status='CLOSED',closed_by=$2 where id=$1 and status='OPEN' and period_end<=(now() at time zone 'Asia/Taipei')::date returning *",
        ref,
        u.id,
      );
    },
  );
}

// Serialize with settlement/cancellation by locking orders before holds.
// An in-flight order is retried by the next maintenance tick.
export async function expireSeatHolds(s: Sql) {
  const orders = await s.rows(`select id,status from orders o
    where o.status in ('PENDING_PAYMENT','PENDING_REVIEW') and exists(
      select from order_seat_holds h where h.order_id=o.id and h.status='ACTIVE'
      and h.expires_at<=statement_timestamp())
    order by o.id for update of o skip locked`);
  if (!orders.length) return [];
  const seats = await s.rows(
    `update order_seat_holds set status='EXPIRED'
    where status='ACTIVE' and expires_at<=clock_timestamp() and order_id=any($1::uuid[])
    returning id,session_id,order_id`,
    orders.map((o) => o.id),
  );
  const affected = new Set(seats.map((h) => h.order_id));
  const actor = await s.one(
    "select id from users where email='system@internal.invalid'",
  );
  await promoteReleasedSeats(
    { s, u: actor } as Ctx,
    seats.map((h) => h.session_id),
  );
  for (const order of orders) {
    if (!affected.has(order.id)) continue;
    if (order.status === "PENDING_PAYMENT") {
      await cancelPendingOrder(s, order.id, "HOLD_EXPIRED");
    } else {
      await s.one(
        "update orders set needs_refund_review=true where id=$1 and status='PENDING_REVIEW' returning id",
        order.id,
      );
    }
    await s.insert("audit_logs", {
      actor_id: actor.id,
      action: "HOLD_EXPIRED",
      ip: "local",
      reason: "automatic",
      epoch: epoch(),
      detail: {
        order_id: order.id,
        previous_status: order.status,
        needs_refund_review: order.status === "PENDING_REVIEW",
      },
    });
  }
  return seats;
}

export async function expireUnpaidOrders(s: Sql) {
  const orders = await s.rows(`select o.id from orders o
    where o.status='PENDING_PAYMENT' and o.payment_due_at is not null
      and o.payment_due_at<=statement_timestamp()
      and not exists(select from order_seat_holds h where h.order_id=o.id and h.status='ACTIVE')
    order by o.id for update of o skip locked`);
  if (!orders.length) return orders;
  const actor = await s.one(
    "select id from users where email='system@internal.invalid'",
  );
  for (const order of orders) {
    await cancelPendingOrder(s, order.id, "PAYMENT_EXPIRED");
    await s.insert("audit_logs", {
      actor_id: actor.id,
      action: "PAYMENT_EXPIRED",
      ip: "local",
      reason: "automatic",
      epoch: epoch(),
      detail: { order_id: order.id, previous_status: "PENDING_PAYMENT" },
    });
  }
  return orders;
}

export async function nightly() {
  const tasks: Record<string, (s: Sql) => Promise<unknown>> = {
    cleanupAuth: async (s) => {
      await s.rows(
        "delete from auth_sessions where expires_at<now()-interval '7 days'",
      );
      await s.rows(
        "delete from account_claims where expires_at<now()-interval '30 days'",
      );
    },
    autoUnfreeze: async (s) => autoUnfreeze({ s } as Ctx),
    expire: async (s) => {
      const actor = await s.one(
        "select id from users where email='system@internal.invalid'",
      );
      const n = await expire({ s, u: actor } as Ctx);
      if (n.expired)
        await s.insert("audit_logs", {
          actor_id: actor.id,
          action: "EXPIRE",
          ip: "local",
          reason: "automatic",
          detail: n,
          epoch: epoch(),
        });
    },
    autoCancel: async (s) =>
      autoCancel({
        s,
        u: await s.one(
          "select id from users where email='system@internal.invalid'",
        ),
      } as Ctx),
    expireSeatHolds,
    expireUnpaidOrders,
    scanScheduledNotifications,
    check: async (s) => {
      if (
        await s.maybe(
          "insert into job_runs(job_key) values('check-'||(now() at time zone 'Asia/Taipei'-interval '2 hours')::date) on conflict do nothing returning id",
        )
      ) {
        const report = await check(s);
        if (report.result === "FAIL")
          console.error("Reconciliation failed", report.id);
      }
    },
  };
  for (const [name, job] of Object.entries(tasks)) {
    try {
      await tx(job, true, name === "check");
    } catch (e) {
      console.error(
        "Maintenance failed",
        name,
        e instanceof Error ? e.message : "unknown",
      );
    }
  }
}
