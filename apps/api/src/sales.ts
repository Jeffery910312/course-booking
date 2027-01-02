import { parse } from "csv-parse/sync";
import { coupons, orderInput } from "./coupons.ts";
import { quote } from "./cohorts.ts";
import { Failure, counterStudent } from "./core.ts";
import { twqr } from "@booking/shared";
import {
  z,
  empty,
  str,
  id,
  time,
  date,
  pos,
  digest,
  ensure,
  fail,
  ledger,
  journal,
  type Route,
  type Ctx,
  type Sql,
} from "./core.ts";
import { validity } from "./cards.ts";
import { promoteReleasedSeats } from "./refunds.ts";
import { enqueueNotification } from "./line.ts";
import { fulfillCohortOrder, fulfillSpecialSessionOrder } from "./cohorts.ts";
export const csv = z.strictObject({
  csv: z.string().min(1),
  mapping: z.record(z.string(), str).default({}),
});
export function read(input: z.infer<typeof csv>) {
  const rows: Record<string, string>[] = parse(input.csv, {
    bom: true,
    columns: (h: string[]) => {
      ensure(new Set(h).size === h.length && !h.includes("__proto__"));
      return h;
    },
    skip_empty_lines: true,
    trim: true,
    max_record_size: 65536,
  });
  ensure(rows.length > 0 && rows.length <= 5000);
  return rows.map((r) =>
    Object.fromEntries(
      Object.keys(input.mapping).length
        ? Object.entries(input.mapping).map(([k, h]) => [k, r[h]])
        : Object.entries(r),
    ),
  );
}
function bank() {
  const { BANK_CODE: b, BANK_ACCOUNT: a } = process.env;
  return b && a
    ? { code: b, account: a, key: b + "-" + a.padStart(16, "0") }
    : null;
}
function mismatch(): never {
  const code = "FULFILLMENT_SNAPSHOT_MISMATCH";
  throw Object.assign(new Failure(409, "CONFLICT", code), { code });
}
async function convertHolds(s: Sql, o: any) {
  const ids: string[] = o.session_ids_snapshot;
  if (!ids?.length || o.expected_points_snapshot !== o.p.grant_points)
    mismatch();
  if (o.cohort_id) {
    const cohort = await s.one(
      "select * from cohorts where id=$1 for update",
      o.cohort_id,
    );
    if (
      cohort.status !== "OPEN" ||
      (cohort.enrollment_deadline && cohort.enrollment_deadline <= new Date())
    )
      mismatch();
  }
  const sessions = await s.rows(
    `select id,starts_at,points_cost_override from class_sessions
 where (cohort_id=$1 or (id=$2 and session_kind='SPECIAL')) and status='PUBLISHED' and starts_at>clock_timestamp()
 order by starts_at,id for update`,
    o.cohort_id,
    o.special_session_id,
  );
  const same = (rows: any[]) =>
    rows.length === ids.length &&
    ids.every((id) => rows.some((r) => r.id === id));
  if (
    !same(sessions) ||
    sessions.some((a) => a.starts_at <= new Date()) ||
    sessions.reduce((n, a) => n + BigInt(a.points_cost_override ?? 0), 0n) !==
      BigInt(o.expected_points_snapshot)
  )
    mismatch();
  const converted = await s.rows(
    `update order_seat_holds set status='CONVERTED'
 where order_id=$1 and student_id=$2 and status='ACTIVE' and expires_at>clock_timestamp() returning session_id id`,
    o.id,
    o.student_id,
  );
  if (!same(converted)) mismatch();
}
export async function expireSeatHolds(s: Sql) {
  return s.rows(
    "update order_seat_holds set status='EXPIRED' where status='ACTIVE' and expires_at<=clock_timestamp() returning id",
  );
}
async function cancelOrder(c: Ctx, admin: boolean, reason: string) {
  const { s, ref, u } = c;
  const old = await s.one(
    "select * from orders where id=$1 and ($2::boolean or student_id=$3) for update",
    ref,
    admin,
    u.student_id,
  );
  ensure(!old.needs_refund_review, "REFUND_REVIEW_REQUIRED");
  ensure(
    old.status === "PENDING_PAYMENT" ||
      (admin && old.status === "PENDING_REVIEW"),
    "ORDER_NOT_CANCELLABLE",
  );
  c.before = old;
  return finishCancellation(c, reason);
}

// Caller has locked the order and validated the requested disposition.
async function finishCancellation(c: Ctx, reason: string) {
  const { s, ref } = c;
  const o = await s.one(
    "update orders set status='CANCELLED',needs_refund_review=false,cancelled_at=clock_timestamp(),cancel_reason=$2 where id=$1 returning *",
    ref,
    reason,
  );
  const released = await s.rows(
    "update order_seat_holds set status='RELEASED' where order_id=$1 and status='ACTIVE' returning session_id",
    ref,
  );
  if (released.length)
    await promoteReleasedSeats(
      c,
      released.map((h) => h.session_id),
    );
  if (o.coupon_id)
    await s.rows(
      `insert into coupon_releases(redemption_id,order_id,coupon_id,student_id,reason)
 select id,order_id,coupon_id,student_id,$2 from active_coupon_redemptions where order_id=$1`,
      ref,
      reason,
    );
  return o;
}
export async function cancelDirectOrders(
  c: Ctx,
  cohort: string | null,
  special: string | null,
) {
  const orders = await c.s.rows(
    `select id,status from orders where (cohort_id=$1 or special_session_id=$2)
    and status in ('PENDING_PAYMENT','PENDING_REVIEW') order by id for update`,
    cohort,
    special,
  );
  let cancelled_orders = 0,
    flagged_review_orders = 0;
  for (const o of orders) {
    if (o.status === "PENDING_PAYMENT") {
      await cancelOrder(
        { ...c, ref: o.id },
        true,
        cohort ? "COHORT_CANCELLED" : "SESSION_CANCELLED",
      );
      cancelled_orders++;
    } else {
      await c.s.rows(
        "update orders set needs_refund_review=true where id=$1",
        o.id,
      );
      await c.s.rows(
        "update order_seat_holds set status='RELEASED' where order_id=$1 and status='ACTIVE'",
        o.id,
      );
      flagged_review_orders++;
    }
  }
  return { cancelled_orders, flagged_review_orders };
}
async function settle(
  c: Ctx,
  order: string,
  reference: string,
  entry?: string,
) {
  const { s } = c;
  const o = await s.one(
    "select o.*,st.user_id,i.plan_snapshot p,i.id item_id from orders o join students st on st.id=o.student_id join order_items i on i.order_id=o.id where o.id=$1 for update of o",
    order,
  );
  ensure(!o.needs_refund_review, "REFUND_REVIEW_REQUIRED");
  ensure(o.status !== "FULFILLED", "ALREADY_PAID");
  ensure(
    o.status === (entry ? "PENDING_REVIEW" : "PENDING_PAYMENT"),
    "PAYMENT_METHOD_CHANGED",
  );
  if (o.cohort_id || o.special_session_id) await convertHolds(s, o);
  const p = o.p;
  const payment = await s.insert("payments", {
    order_id: o.id,
    amount_minor: o.total_minor,
    method: entry ? "BANK" : "CASH",
    reference,
    actor_id: c.u.id,
  });
  if (entry)
    await s.one(
      "update bank_statement_entries set status='MATCHED',matched_payment_id=$2 where id=$1 and status='UNMATCHED' and amount_minor=$3 and bank_account_id=$4 returning id",
      entry,
      payment.id,
      o.total_minor,
      o.bank_account_id,
    );
  const first = p.activation_mode === "ON_FIRST_SESSION",
    now = new Date();
  const v = first
    ? {
        activate_by: validity({ valid_days: p.activation_days }, now)
          .expires_at,
      }
    : validity(p, now);
  if ("expires_at" in v) ensure(new Date(v.expires_at) >= now, "EXPIRED_PLAN");
  const card = await s.insert("student_cards", {
    student_id: o.student_id,
    order_item_id: o.item_id,
    original_points: p.grant_points,
    paid_amount_minor: o.total_minor,
    plan_snapshot: p,
    status: first ? "PENDING_ACTIVATION" : "ACTIVE",
    ...v,
  });
  await s.insert("card_value_lots", {
    card_id: card.id,
    unit_price_num: o.total_minor,
    unit_price_den: p.grant_points,
  });
  await ledger(
    c,
    card.id,
    "PURCHASE_CREDIT",
    BigInt(p.grant_points),
    BigInt(o.total_minor),
  );
  await journal(
    s,
    "SALE",
    payment.id,
    payment.method,
    "AVAILABLE",
    BigInt(o.total_minor),
  );
  await s.rows("update orders set status='FULFILLED' where id=$1", order);
  if (o.cohort_id) {
    await fulfillCohortOrder(c, o.cohort_id, o.student_id, card.id, o.id);
  } else if (o.special_session_id) {
    await fulfillSpecialSessionOrder(
      c,
      o.special_session_id,
      o.student_id,
      card.id,
    );
  }
  await issueReceipt(s, order);
  await enqueueNotification(s, {
    user_id: o.user_id,
    event_type: "ORDER_FULFILLED",
    dedupe_key: "order_fulfilled:" + o.id,
    title: "購卡開卡完成通知",
    body: `您的方案「${p.name}」已完成付款核帳並發放課卡。`,
    meta: { order_id: o.id, card_id: card.id, payment_id: payment.id },
  });
  return { order_id: order, card_id: card.id, payment_id: payment.id };
}
async function matches(s: Sql) {
  return s.rows(`with candidates as (
 select e.*,array(select id from orders o where o.bank_account_id=e.bank_account_id and o.status='PENDING_REVIEW' and o.total_minor=e.amount_minor) all_ids,
 array(select id from orders o where o.bank_account_id=e.bank_account_id and o.status='PENDING_REVIEW' and o.total_minor=e.amount_minor and o.last5=e.last5 and abs((o.transfer_at at time zone 'Asia/Taipei')::date-e.tx_date)<=1) exact_ids,
 count(*) over(partition by bank_account_id,amount_minor,last5) n
 from bank_statement_entries e where status='UNMATCHED')
 select *,case when cardinality(all_ids)=0 then 'RED_UNMATCHED'
 when cardinality(exact_ids)=1 and n=1 and not exists(select from orders o where o.id=any(exact_ids) and o.needs_refund_review) then 'GREEN_EXACT' else 'YELLOW_AMBIGUOUS' end classification,
 case when cardinality(exact_ids)=1 and n=1 then exact_ids else all_ids end candidate_ids from candidates order by created_at`);
}
export async function lockBank(s: Sql) {
  await s.rows("select pg_advisory_xact_lock(82008)");
}
const last = z.string().regex(/^\d{5}$/);
async function generalQuote(
  c: Ctx,
  b: z.infer<typeof orderInput>,
  redeem: boolean,
) {
  if (redeem) {
    // Lock unlimited plans in shared mode so edits cannot introduce a cap
    // mid-purchase. Limited plans must never upgrade competing SHARE locks.
    const unlimited = await c.s.maybe(
      `select id from card_plans where id=$1 and active
       and max_sales is null and per_student_max_sales is null for share`,
      b.plan_id,
    );
    if (!unlimited)
      await c.s.one(
        `select id,max_sales,per_student_max_sales from card_plans
         where id=$1 and active for update`,
        b.plan_id,
      );
  }
  // The plan is already locked for purchases. Check eligibility before coupons.
  const base = await quote(c, { plan_id: b.plan_id }, false);
  ensure(base.plan.plan_kind === "GENERAL", "INTERNAL_PLAN");
  const { sale_starts_at, sale_ends_at } = base.plan;
  if (sale_starts_at || sale_ends_at) {
    // Compare the quoted plan against one DB instant.
    const window = await c.s.one(
      `select $1::timestamptz > at_time upcoming, $2::timestamptz <= at_time ended
       from (select clock_timestamp() at_time) t`,
      sale_starts_at,
      sale_ends_at,
    );
    if (window.upcoming) fail("CONFLICT", 409, "PLAN_NOT_YET_ON_SALE");
    if (window.ended) fail("CONFLICT", 409, "PLAN_SALE_ENDED");
  }
  const { max_sales, per_student_max_sales } = base.plan;
  if (max_sales !== null || per_student_max_sales !== null) {
    // A separate statement sees the previous buyer's commit after the lock wait.
    const counts = await c.s.one(
      `select count(*)::int sold_count,
              count(*) filter (where o.student_id=$2)::int student_sold_count
       from order_items i join orders o on o.id=i.order_id
       where i.plan_id=$1 and o.status<>'CANCELLED'`,
      b.plan_id,
      c.u.student_id,
    );
    if (max_sales !== null && counts.sold_count >= max_sales)
      fail("CONFLICT", 409, "PLAN_SOLD_OUT");
    if (
      per_student_max_sales !== null &&
      counts.student_sold_count >= per_student_max_sales
    )
      fail("CONFLICT", 409, "PLAN_STUDENT_LIMIT");
  }
  if (base.plan.first_time_only) {
    const student = c.u.student_id;
    if (redeem)
      await c.s.one("select id from students where id=$1 for update", student);
    // A separate statement sees the prior buyer's commit after waiting for the lock.
    const ineligible = await c.s.maybe(
      `select 1 where
      exists(select from orders where student_id=$1 and status<>'CANCELLED')
      or exists(select from student_cards where student_id=$1 and status<>'VOIDED')`,
      student,
    );
    if (ineligible) fail("CONFLICT", 409, "FIRST_TIME_ONLY");
  }
  return b.coupon_code ? quote(c, b, redeem) : base;
}
async function createOrder(c: Ctx, b: z.infer<typeof orderInput>) {
  const { s, u } = c,
    { plan: p, pricing } = await generalQuote(c, b, true),
    a = bank();
  const { coupon, subtotal_minor, discount_minor, total_minor } = pricing;
  const o = await s.insert("orders", {
    student_id: u.student_id,
    subtotal_minor,
    discount_minor,
    total_minor,
    coupon_id: coupon?.id,
    coupon_code: coupon?.code,
    coupon_snapshot: coupon,
    bank_account_id: a?.key,
    payment_due_at: new Date(Date.now() + 24 * 3600000),
  });
  await s.insert("order_items", {
    order_id: o.id,
    plan_id: p.id,
    plan_snapshot: p,
  });
  // AFTER INSERT checks the immutable order snapshot and increments usage.
  if (coupon)
    await s.insert("coupon_redemptions", {
      coupon_id: coupon.id,
      order_id: o.id,
      student_id: u.student_id,
      discount_minor,
    });
  return {
    ...o,
    twqr: a ? twqr(a.code, a.account, BigInt(o.total_minor)) : null,
  };
}
async function forStudent(c: Ctx, student: string) {
  const target = await counterStudent(c.s, student);
  return { ...c, u: { ...c.u, student_id: target.id } };
}

// Match the backfill in 023.sql. Allocate the monthly number in the payment
// transaction so a failed fulfillment also rolls back the sequence increment.
async function issueReceipt(s: Sql, orderId: string) {
  await s.one(
    `insert into order_receipts(receipt_no,order_id,payment_id,issued_at,
       studio_snapshot,student_snapshot,order_snapshot,payment_snapshot)
     select next_receipt_no(p.created_at),o.id,p.id,p.created_at,
       jsonb_build_object('studio_name',ss.studio_name,'studio_subtitle',ss.studio_subtitle,
         'contact_phone',ss.contact_phone,'contact_address',ss.contact_address,'business_hours',ss.business_hours),
       jsonb_build_object('id',st.id,'name',st.name,'member_no',st.member_no,'email',u.email,'phone',u.phone),
       jsonb_build_object('id',o.id,'created_at',o.created_at,'status',o.status,
         'plan_name',coalesce(i.plan_snapshot->>'name',''),'plan_kind',coalesce(i.plan_snapshot->>'plan_kind','GENERAL'),
         'subtotal_minor',o.subtotal_minor::text,'discount_minor',o.discount_minor::text,
         'total_minor',o.total_minor::text,'coupon_code',o.coupon_code,
         'cohort_id',o.cohort_id,'special_session_id',o.special_session_id),
       jsonb_build_object('id',p.id,'method',p.method,'amount_minor',p.amount_minor::text,
         'reference',p.reference,'paid_at',p.created_at::timestamptz(3),'last5',o.last5)
     from orders o join payments p on p.order_id=o.id join order_items i on i.order_id=o.id
     join students st on st.id=o.student_id join users u on u.id=st.user_id
     join studio_settings ss on ss.id=1
     where o.id=$1 and o.status='FULFILLED' returning id`,
    orderId,
  );
}

async function visibleOrder(s: Sql, orderId: string, studentId?: string) {
  return s.one(
    `select id,status,total_minor,bank_account_id,hold_expires_at,payment_due_at,last5,transfer_at
       from orders where id=$1 and ($2::uuid is null or student_id=$2)`,
    orderId,
    studentId ?? null,
  );
}

async function loadReceipt(s: Sql, orderId: string, studentId?: string) {
  const order = await visibleOrder(s, orderId, studentId);
  ensure(order.status === "FULFILLED", "ORDER_NOT_FULFILLED");
  const row = await s.one(
    `select rc.*,c.id card_id,c.status card_status,c.original_points,c.balance_points,
            c.valid_from,c.expires_at,c.activate_by,refunds.approved,refunds.paid
       from order_receipts rc join order_items i on i.order_id=rc.order_id
       join student_cards c on c.order_item_id=i.id
       cross join lateral (
         select coalesce(sum(amount_minor) filter (where status='APPROVED'),0)::text approved,
                coalesce(sum(amount_minor) filter (where status='PAID'),0)::text paid
           from refund_requests
          where payment_id=rc.payment_id and status in ('APPROVED','PAID')
       ) refunds
      where rc.order_id=$1`,
    order.id,
  );
  const totalRefunded = BigInt(row.approved) + BigInt(row.paid);
  return {
    receipt_no: row.receipt_no,
    issued_at: row.issued_at,
    buyer_title: row.buyer_title,
    buyer_tax_id: row.buyer_tax_id,
    reprint_count: row.reprint_count,
    studio: row.studio_snapshot,
    student: row.student_snapshot,
    order: {
      ...row.order_snapshot,
      created_at: new Date(row.order_snapshot.created_at),
    },
    payment: {
      ...row.payment_snapshot,
      paid_at: new Date(row.payment_snapshot.paid_at),
    },
    card: {
      id: row.card_id,
      status: row.card_status,
      original_points: row.original_points,
      balance_points: row.balance_points,
      valid_from: row.valid_from,
      expires_at: row.expires_at,
      activate_by: row.activate_by,
    },
    refund_summary: {
      approved_refund_minor: row.approved,
      paid_refund_minor: row.paid,
      total_refunded_minor: totalRefunded.toString(),
      net_paid_minor: (
        BigInt(row.payment_snapshot.amount_minor) - totalRefunded
      ).toString(),
    },
  };
}

const buyerInput = z
  .strictObject({
    buyer_title: z.string().trim().max(120).optional(),
    buyer_tax_id: z.string().trim().optional(),
  })
  .refine((b) => b.buyer_title !== undefined || b.buyer_tax_id !== undefined);

async function paymentInfo(s: Sql, orderId: string, studentId?: string) {
  const o = await visibleOrder(s, orderId, studentId);
  ensure(
    o.status === "PENDING_PAYMENT" || o.status === "PENDING_REVIEW",
    "ORDER_NOT_PAYABLE",
  );
  // A replacement account would never match the bank key locked on this order.
  const configured = bank();
  const a = configured?.key === o.bank_account_id ? configured : null;
  return {
    order_id: o.id,
    status: o.status,
    total_minor: o.total_minor,
    bank_code: a?.code ?? null,
    bank_account: a?.account ?? null,
    twqr: a ? twqr(a.code, a.account, BigInt(o.total_minor)) : null,
    hold_expires_at: o.hold_expires_at,
    payment_due_at: o.payment_due_at,
    last5: o.last5,
    transfer_at: o.transfer_at,
  };
}

export function sales(route: Route) {
  for (const [base, role] of [
    ["/me/orders/:id", "STUDENT"],
    ["/admin/orders/:id", "ADMIN"],
  ] as const) {
    function owner(c: Ctx) {
      if (role === "ADMIN") return undefined;
      return c.u.student_id || fail("NOT_FOUND", 404);
    }
    route("GET", base + "/receipt", role, empty, (c) =>
      loadReceipt(c.s, c.ref, owner(c)),
    );
    route("GET", base + "/payment-info", role, empty, (c) =>
      paymentInfo(c.s, c.ref, owner(c)),
    );
    route("PATCH", base + "/receipt/buyer", role, buyerInput, async (c, b) => {
      if (b.buyer_tax_id && !/^\d{8}$/.test(b.buyer_tax_id))
        fail("INVALID", 400, "INVALID_TAX_ID");
      const studentId = owner(c);
      const order = await visibleOrder(c.s, c.ref, studentId);
      ensure(order.status === "FULFILLED", "ORDER_NOT_FULFILLED");
      c.before = await c.s.one(
        "select buyer_title,buyer_tax_id from order_receipts where order_id=$1 for update",
        order.id,
      );
      await c.s.one(
        `update order_receipts set buyer_title=coalesce($2,buyer_title),buyer_tax_id=coalesce($3,buyer_tax_id)
         where order_id=$1 returning id`,
        order.id,
        b.buyer_title ?? null,
        b.buyer_tax_id ?? null,
      );
      return loadReceipt(c.s, order.id, studentId);
    });
  }
  // Keep the existing coupon admin routes. Preview and all three checkout paths
  // use the release-aware quote until the coupon module can be consolidated.
  coupons((method, path, access, schema, fn) => {
    if (path !== "/orders/preview") route(method, path, access, schema, fn);
  });
  route(
    "POST",
    "/orders/preview",
    "STUDENT",
    orderInput,
    async (c, b) => (await generalQuote(c, b, false)).pricing,
  );
  route(
    "POST",
    "/orders/:id/cancel",
    "STUDENT",
    z.strictObject({ reason: str.optional() }),
    (c, b) => cancelOrder(c, false, b.reason ?? "STUDENT_CANCEL"),
  );
  route(
    "POST",
    "/admin/orders/:id/cancel",
    "FINANCE",
    z.strictObject({ reason: str }),
    (c, b) => cancelOrder(c, true, b.reason),
  );
  route(
    "POST",
    "/admin/orders/:id/resolve-refund-review",
    "FINANCE",
    z.strictObject({ resolution: z.enum(["CONFIRMED_UNPAID"]), reason: str }),
    async (c, b) => {
      const old = await c.s.one(
        "select * from orders where id=$1 for update",
        c.ref,
      );
      ensure(
        old.status === "PENDING_REVIEW" && old.needs_refund_review,
        "ORDER_NOT_IN_REFUND_REVIEW",
      );
      c.before = old;
      return finishCancellation(
        c,
        "REFUND_REVIEW_" + b.resolution + ": " + b.reason,
      );
    },
  );
  route("POST", "/orders", "STUDENT", orderInput, createOrder);
  const counterInput = orderInput.extend({ student_id: id });
  const counterOrder = counterInput.extend({ reason: str });
  route(
    "POST",
    "/admin/orders/preview",
    "ADMIN",
    counterInput,
    async (c, b) => {
      const result = await generalQuote(
        await forStudent(c, b.student_id),
        b,
        false,
      );
      return result.pricing;
    },
  );
  route("POST", "/admin/orders", "ADMIN", counterOrder, async (c, b) =>
    createOrder(await forStudent(c, b.student_id), b),
  );
  route(
    "POST",
    "/admin/orders/cash-checkout",
    "FINANCE",
    counterOrder.extend({
      reference: str,
      expected_total_minor: pos.optional(),
    }),
    async (c, b) => {
      await lockBank(c.s);
      const o = await createOrder(await forStudent(c, b.student_id), b);
      if (b.expected_total_minor !== undefined)
        ensure(
          BigInt(o.total_minor) === BigInt(b.expected_total_minor),
          "PRICE_CHANGED",
        );
      return {
        ...(await settle(c, o.id, "cash:" + b.reference)),
        total_minor: o.total_minor,
      };
    },
  );
  route("GET", "/me/orders", "STUDENT", empty, async ({ s, u }) =>
    s.rows(
      `select o.*,i.plan_snapshot->>'name' plan_name,pay.method payment_method,pay.amount_minor paid_amount_minor,rc.receipt_no
       from orders o join order_items i on i.order_id=o.id left join payments pay on pay.order_id=o.id
       left join order_receipts rc on rc.order_id=o.id
       where o.student_id=$1 order by o.created_at desc`,
      u.student_id,
    ),
  );
  route("GET", "/admin/orders", "ADMIN", empty, async ({ s }) =>
    s.rows(
      `select o.*,i.plan_snapshot->>'name' plan_name,st.name student_name,st.member_no,u.email student_email,
       pay.method payment_method,pay.amount_minor paid_amount_minor,rc.receipt_no
       from orders o join order_items i on i.order_id=o.id join students st on st.id=o.student_id
       join users u on u.id=st.user_id left join payments pay on pay.order_id=o.id
       left join order_receipts rc on rc.order_id=o.id order by o.created_at desc`,
    ),
  );
  route(
    "POST",
    "/orders/:id/payment-proof",
    "STUDENT",
    z.strictObject({ last5: last, transfer_at: time }),
    async ({ s, u, ref }, b) => {
      await lockBank(s);
      return s.one(
        "update orders set status='PENDING_REVIEW',last5=$3,transfer_at=$4 where id=$1 and student_id=$2 and status='PENDING_PAYMENT' and bank_account_id is not null returning *",
        ref,
        u.student_id,
        b.last5,
        b.transfer_at,
      );
    },
  );
  route(
    "POST",
    "/admin/orders/:id/confirm-payment",
    "FINANCE",
    z.strictObject({ reference: str, reason: str }),
    async (c, b) => {
      await lockBank(c.s);
      return settle(c, c.ref, "cash:" + b.reference);
    },
  );
  const base = "/admin/bank";
  route("POST", base + "/import", "FINANCE", csv, async ({ s }, b) => {
    const a = bank() ?? fail("INVALID", 400, "Bank not configured");
    await lockBank(s);
    const rows = read(b);
    await s.rows("select pg_advisory_xact_lock_shared(47111)");
    const checkedDates = new Set<string>();
    let inserted = 0;
    for (const raw of rows) {
      const r = z
        .object({
          tx_date: date,
          amount_minor: pos,
          reference: str,
          last5: z.union([last, z.literal("")]).optional(),
        })
        .parse(raw);
      if (!checkedDates.has(r.tx_date)) {
        ensure(
          !(await s.maybe(
            "select 1 from accounting_periods where status='CLOSED' and $1::date>=period_start and $1::date<period_end",
            r.tx_date,
          )),
          "PERIOD_CLOSED",
        );
        checkedDates.add(r.tx_date);
      }
      const fp = digest(r.reference);
      const x = await s.maybe(
        "insert into bank_statement_entries(bank_account_id,tx_date,tx_fingerprint,amount_minor,last5,reference) values($1,$2,$3,$4,$5,$6) on conflict do nothing returning id",
        a.key,
        r.tx_date,
        fp,
        r.amount_minor,
        r.last5 || null,
        r.reference,
      );
      if (x) inserted++;
      else
        ensure(
          await s.maybe(
            "select from bank_statement_entries where bank_account_id=$1 and tx_date=$2 and tx_fingerprint=$3 and amount_minor=$4 and last5 is not distinct from $5",
            a.key,
            r.tx_date,
            fp,
            r.amount_minor,
            r.last5 || null,
          ),
          "BANK_CONFLICT",
        );
    }
    return {
      inserted,
      duplicates: rows.length - inserted,
      matches: await matches(s),
    };
  });
  route("GET", base + "/matches", "ADMIN", empty, async ({ s }) => matches(s));
  route(
    "POST",
    base + "/settle-green",
    "FINANCE",
    z.strictObject({ entry_ids: z.array(id).min(1).max(200) }),
    async (c, b) => {
      await lockBank(c.s);
      const all = await matches(c.s),
        results = [];
      for (const eid of b.entry_ids) {
        const row = all.find((x) => x.id === eid);
        ensure(row?.classification === "GREEN_EXACT", "NOT_GREEN");
        results.push(await settle(c, row.exact_ids[0], "bank:" + eid, eid));
      }
      return results;
    },
  );
  route(
    "POST",
    base + "/:id/match",
    "FINANCE",
    z.strictObject({ order_id: id, reason: str }),
    async (c, b) => {
      await lockBank(c.s);
      return settle(c, b.order_id, "bank:" + c.ref, c.ref);
    },
  );
}
