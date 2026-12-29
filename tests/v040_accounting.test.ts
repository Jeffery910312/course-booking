import { afterAll, beforeAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";

async function isolateDatabase() {
  if (process.env.ISOLATED_TEST !== "1") throw Error("Use npm.cmd test");
  const url = new URL(process.env.DATABASE_URL!);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/postgres")
    throw Error("Expected temporary PG");
  const client = new Client({ connectionString: url.href });
  await client.connect();
  try {
    await client.query("create database wave6_accounting");
  } finally {
    await client.end();
  }
  url.pathname = "/wave6_accounting";
  process.env.DATABASE_URL = url.href;
}

// @booking/db captures DATABASE_URL at import time. Do not import any module
// using that pool until CREATE DATABASE and the URL change have both finished.
await isolateDatabase();
const { migrate, pool } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew, tx } = await import("../apps/api/src/core.ts");
const { expireSeatHolds } = await import("../apps/api/src/accounting.ts");
const app = await build();
const pw = "Test-local-5678";
type H = Record<string, string>;
let admin: H, student: H, other: H;
let teacher: string,
  course: string,
  sid: string,
  plan: string,
  beat: NodeJS.Timeout;
const q = async (sql: string, ...args: unknown[]) =>
  (await pool.query(sql, args)).rows;
const one = async (sql: string, ...args: unknown[]) =>
  (await q(sql, ...args))[0];
const future = (days: number) =>
  new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

async function call(h: H, path: string, body?: object, status = 200) {
  const r = await app.inject({
    method: body ? "POST" : "GET",
    url: "/api/v1" + path,
    headers: { ...h, "idempotency-key": randomUUID() },
    payload: body,
  });
  expect(r.statusCode, path + " " + r.body.slice(0, 240)).toBe(status);
  return r.json();
}
async function login(name: string): Promise<H> {
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email: name + "@demo.test", password: pw },
  });
  expect(r.statusCode).toBe(200);
  return {
    cookie: "sid=" + r.cookies[0].value,
    "x-csrf-token": r.json().csrfToken,
    "x-reauth-password": pw,
  };
}
async function healthy() {
  const run = await call(admin, "/admin/reconciliation-runs", {});
  expect(run.issues).toEqual([]);
  expect(run.result).toBe("PASS");
  expect(Object.keys(run.summary)).toHaveLength(6);
  expect((await call(admin, "/admin/erp/trial-balance")).balanced).toBe(true);
}
async function buy(h: H) {
  const o = await call(h, "/orders", { plan_id: plan });
  return call(admin, "/admin/orders/" + o.id + "/confirm-payment", {
    reference: randomUUID(),
    reason: "receipt",
  });
}
beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe(
    "wave6_accounting",
  );
  await migrate();
  const seedModule = "../scripts/seed.mjs";
  await (await import(seedModule)).seed();
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await login("admin");
  student = await login("student");
  sid = (await call(student, "/me")).user.student_id;
  teacher = (await one("select id from teachers order by created_at limit 1"))
    .id;
  course = (await one("select id from courses where points_cost=100")).id;
  plan = (await one("select id from card_plans where plan_kind='GENERAL'")).id;
  const peer = await one(
    "insert into users(email,password_hash) select 'peer@demo.test',password_hash from users where email='student@demo.test' returning id",
  );
  await q("insert into students(user_id,name) values($1,'Waiter')", peer.id);
  await q(
    "insert into user_roles(user_id,role_id) select $1,id from roles where code='STUDENT'",
    peer.id,
  );
  other = await login("peer");
}, 120000);
afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
});

const authorize = (order: string) =>
  call(student, "/orders/" + order + "/payment-proof", {
    last5: "62543",
    transfer_at: new Date().toISOString(),
  });
async function receipt(amount: string) {
  const ref = randomUUID();
  const { matches } = await call(admin, "/admin/bank/import", {
    csv:
      "tx_date,amount_minor,last5,reference\n" +
      future(0) +
      "," +
      amount +
      ",62543," +
      ref,
  });
  return matches.find((x: any) => x.reference === ref);
}
const coupon = (code: string) =>
  call(admin, "/admin/coupons", {
    code,
    name: code,
    discount_type: "FIXED_AMOUNT",
    discount_minor: "100",
    max_redemptions: 1,
  });
const orderState = (id: string) =>
  one(
    `select o.status,o.needs_refund_review,o.cancel_reason,
  (select count(*)::int from active_coupon_redemptions where order_id=o.id) used,
  (select count(*)::int from order_seat_holds where order_id=o.id and status='ACTIVE') held
  from orders o where id=$1`,
    id,
  );
const pl = (from: string, to: string, basis: string) =>
  call(
    admin,
    "/admin/erp/income-statement?from=" +
      from +
      "&to=" +
      to +
      "&basis=" +
      basis,
  );
const period = async (period_start: string) =>
  "/admin/accounting-periods/" +
  (await call(admin, "/admin/accounting-periods", { period_start })).id;
const payrollRun = async (period_start: string, period_end: string) =>
  "/admin/payroll-runs/" +
  (await call(admin, "/admin/payroll-runs", { period_start, period_end })).id;

it("T01 cancels failed cohort fulfillment, restores coupon, releases seats and pays receipt once", async () => {
  const start = future(63);
  const co = await call(admin, "/admin/cohorts", {
    name: "Cohort",
    course_id: course,
    scheduled_teacher_id: teacher,
    capacity: 1,
    pricing_mode: "HYBRID",
    total_points: "200",
    direct_price_minor: "50000",
    start_date: start,
    end_date: future(70),
    weekdays: [new Date(start).getUTCDay()],
    start_minute: 600,
    duration_minutes: 60,
  });
  const { code } = await coupon("WAVE6");
  const o = await call(student, "/cohorts/" + co.cohort.id + "/order", {
    coupon_code: code,
  });
  await authorize(o.id);
  const bank = await receipt(o.total_minor);
  await call(admin, "/admin/sessions/" + co.created_ids[0] + "/cancel", {
    reason: "class cancelled",
  });
  expect(
    (
      await call(
        admin,
        "/admin/bank/" + bank.id + "/match",
        { order_id: o.id, reason: "proof" },
        409,
      )
    ).error,
  ).toBe("FULFILLMENT_SNAPSHOT_MISMATCH");
  const url = "/admin/bank/" + bank.id + "/unallocated-refund";
  const input = { order_id: o.id, student_id: sid, reason: "class cancelled" };
  await call(admin, url, { ...input, disposition: "UNRELATED_RECEIPT" }, 409);
  const request = await call(admin, url, input);
  expect(request.disposition).toBe("CANCEL_ORDER_AND_REFUND");
  expect(await orderState(o.id)).toMatchObject({
    status: "CANCELLED",
    held: 0,
    used: 0,
    needs_refund_review: false,
  });
  expect(
    await q("select status from order_seat_holds where order_id=$1", o.id),
  ).toEqual([{ status: "RELEASED" }, { status: "RELEASED" }]);
  const reuse = await call(student, "/orders", {
    plan_id: plan,
    coupon_code: code,
  });
  expect(reuse.discount_minor).toBe("100");
  await call(admin, "/admin/refunds/" + request.id + "/pay", {
    method: "BANK",
    reference: randomUUID(),
    reason: "returned",
  });
  expect(
    (await call(admin, "/admin/erp/income-statement")).cash_flow_memo,
  ).toMatchObject({
    unallocated_bank_in_minor: "49900",
    unallocated_refunds_paid_minor: "49900",
    bank_refunds_paid_minor: "49900",
    card_refunds_paid_minor: "0",
    net_bank_movement_minor: "0",
  });
  await healthy();
}, 90000);

it("T02 excess receipt preserves fulfilled order and unrelated receipts require no order", async () => {
  const sale = await buy(student);
  const bank = await receipt("800000");
  const url = "/admin/bank/" + bank.id + "/unallocated-refund";
  const input = {
    student_id: sid,
    order_id: sale.order_id,
    reason: "duplicate",
  };
  await call(
    admin,
    url,
    { ...input, disposition: "CANCEL_ORDER_AND_REFUND" },
    409,
  );
  const req = await call(admin, url, {
    ...input,
    disposition: "REFUND_EXCESS_ONLY",
  });
  expect(req.disposition).toBe("REFUND_EXCESS_ONLY");
  expect((await orderState(sale.order_id)).status).toBe("FULFILLED");
  expect(
    (
      await one(
        "select balance_points from student_cards where id=$1",
        sale.card_id,
      )
    ).balance_points,
  ).toBe("2000");
  const misc = await receipt("500");
  const unlinked = await call(
    admin,
    "/admin/bank/" + misc.id + "/unallocated-refund",
    { student_id: sid, reason: "unknown" },
  );
  expect(unlinked.disposition).toBe("UNRELATED_RECEIPT");
  await healthy();
}, 90000);

it("T03 mid-month hire blocks close, split rates use cumulative calendar fractions and service ranges", async () => {
  const teacher2 = (await one("select id from teachers where id<>$1", teacher))
    .id;
  const base = {
    teacher_id: teacher,
    rule_type: "BASE_SALARY",
    rate_minor: "31001",
    effective_from: "2019-12-16",
    effective_until: "2020-01-01",
  };
  const p = await period("2019-12-01");
  await call(admin, "/admin/pay-rules", base);
  expect((await call(admin, p + "/precheck")).blockers).toContain(
    "unconfirmed_payroll_runs",
  );
  await call(admin, p + "/close", {}, 409);
  const old = await call(admin, "/admin/pay-rules", {
    ...base,
    teacher_id: teacher2,
    effective_from: "2019-12-01",
  });
  const next = await call(admin, "/admin/pay-rules", {
    ...base,
    teacher_id: teacher2,
    rate_minor: "62001",
  });
  const run = await payrollRun("2019-12-01", "2020-01-01");
  const items = await call(admin, run + "/calculate", {});
  expect(items.find((x: any) => x.teacher_id === teacher).net_minor).toBe(
    "16001",
  );
  const split = items.find((x: any) => x.teacher_id === teacher2);
  expect(split.net_minor).toBe("47001");
  expect(
    await q(
      "select source_id,amount_minor from payroll_items where statement_id=$1 order by amount_minor",
      split.id,
    ),
  ).toEqual([
    { source_id: old.id, amount_minor: "15000" },
    { source_id: next.id, amount_minor: "32001" },
  ]);
  await call(admin, run + "/confirm", {});
  expect(
    (await pl("2019-12-01", "2019-12-15", "SERVICE"))
      .teacher_base_and_adj_minor,
  ).toBe("15000");
  expect(
    (await pl("2019-12-16", "2019-12-31", "SERVICE"))
      .teacher_base_and_adj_minor,
  ).toBe("48002");
  expect(
    (await pl("2019-12-01", "2019-12-31", "POSTING"))
      .teacher_base_and_adj_minor,
  ).toBe("0");
  await call(admin, p + "/close", {});
  await healthy();
}, 90000);

it("T04 rates are selected by Taipei service day despite pre-scheduled changes", async () => {
  const rule = {
    teacher_id: teacher,
    course_id: course,
    rule_type: "PER_SESSION",
  };
  await call(admin, "/admin/pay-rules", {
    ...rule,
    rate_minor: "200",
    effective_from: "2018-01-01",
  });
  await call(admin, "/admin/pay-rules", {
    ...rule,
    rate_minor: "250",
    effective_from: "2018-02-01",
  });
  await buy(student);
  for (const [n, start, amount] of [
    [42, "2018-01-31 14:00Z", "200"],
    [43, "2018-01-31 16:00Z", "250"],
  ] as const) {
    const a = await call(admin, "/admin/sessions", {
      course_id: course,
      scheduled_teacher_id: teacher,
      capacity: 1,
      starts_at: future(n) + "T02:00:00Z",
      ends_at: future(n) + "T03:00:00Z",
    });
    const bk = await call(student, "/bookings", { session_id: a.id });
    await q(
      "update class_sessions set starts_at=$2,ends_at=$2::timestamptz+interval '1 hour' where id=$1",
      a.id,
      start,
    );
    const path = "/admin/sessions/" + a.id;
    await call(admin, path + "/attendance", {
      records: [{ booking_id: bk.id, status: "ATTENDED" }],
    });
    expect((await call(admin, path + "/complete", {})).amount_minor).toBe(
      amount,
    );
  }
  expect(
    (await pl("2018-01-01", "2018-02-28", "SERVICE"))
      .teacher_session_cost_minor,
  ).toBe("450");
  expect(
    (await pl("2018-01-01", "2018-02-28", "POSTING"))
      .teacher_session_cost_minor,
  ).toBe("0");
  await healthy();
}, 90000);

// Simulate inconsistent data only in the isolated test database.
async function fixture(sql: string, ...args: unknown[]) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    expect((await c.query("select current_database() db")).rows[0].db).toBe(
      "wave6_accounting",
    );
    await c.query("set local session_replication_role=replica");
    await c.query(sql, args);
    await c.query("commit");
  } finally {
    await c.query("rollback");
    c.release();
  }
}

it("T05 balanced but misclassified salary, payout or adjustment blocks close", async () => {
  const p = await period("2020-08-01"),
    run = await payrollRun("2020-08-01", "2020-09-01");
  const adj = await call(admin, run + "/adjustments", {
    teacher_id: teacher,
    amount_minor: "1777",
    reason: "bonus",
  });
  const [st] = await call(admin, run + "/calculate", {});
  await call(admin, run + "/confirm", {});
  const pp = await call(
    admin,
    "/admin/payroll-statements/" + st.id + "/payments",
    { reference: randomUUID() },
  );
  await healthy();
  for (const [source, account] of [
    [st.id, "PAYROLL"],
    [pp.id, "BANK"],
  ]) {
    const sql =
      "update journal_lines set account=$3 where entry_id in (select id from journal_entries where source_id=$1) and account=$2";
    await fixture(sql, source, account, "CASH");
    try {
      const check = await call(admin, "/admin/reconciliation-runs", {});
      expect(check.result).toBe("FAIL");
      expect(check.summary.PAYROLL).toBeGreaterThan(0);
      expect((await call(admin, p + "/close", {}, 409)).blockers).toContain(
        "reconciliation_failed",
      );
    } finally {
      await fixture(sql, source, "CASH", account);
    }
  }
  await fixture(
    "update payroll_adjustments set amount_minor=1778 where id=$1",
    adj.id,
  );
  try {
    expect(
      (await call(admin, p + "/precheck")).summary.PAYROLL,
    ).toBeGreaterThan(0);
    await call(admin, p + "/close", {}, 409);
  } finally {
    await fixture(
      "update payroll_adjustments set amount_minor=1777 where id=$1",
      adj.id,
    );
  }
  await call(admin, p + "/close", {});
}, 90000);

it("T07 expires abandoned orders, preserves reported transfers and promotes the queue once", async () => {
  await buy(other);
  const { code } = await coupon("EXPIRY6");
  const hold = async (n: number, body: object) => {
    const a = await call(admin, "/admin/special-classes", {
      course_id: course,
      scheduled_teacher_id: teacher,
      capacity: 1,
      starts_at: future(n) + "T02:00:00Z",
      ends_at: future(n) + "T03:00:00Z",
      special_title: "Held",
      pricing_mode: "HYBRID",
      direct_price_minor: "12000",
    });
    const o = await call(student, "/special-classes/" + a.id + "/order", body);
    return { order: o.id, session: a.id };
  };
  const abandoned = await hold(55, { coupon_code: code }),
    review = await hold(56, {});
  await authorize(review.order);
  const w = await call(
    other,
    "/sessions/" + abandoned.session + "/waitlist",
    {},
  );
  await fixture(
    "update order_seat_holds set expires_at=now()-interval '1 hour' where order_id=any($1::uuid[])",
    [abandoned.order, review.order],
  );
  await Promise.all([tx(expireSeatHolds), tx(expireSeatHolds)]);
  expect(await orderState(abandoned.order)).toMatchObject({
    status: "CANCELLED",
    held: 0,
    used: 0,
    cancel_reason: "HOLD_EXPIRED",
  });
  expect(await orderState(review.order)).toMatchObject({
    status: "PENDING_REVIEW",
    held: 0,
    needs_refund_review: true,
  });
  expect(
    (await one("select status from waitlist_entries where id=$1", w.id)).status,
  ).toBe("PROMOTED");
  expect(
    (await one("select redeemed_count from coupons where code=$1", code))
      .redeemed_count,
  ).toBe(0);
  const month = (
    await one(
      "select date_trunc('month',now() at time zone 'Asia/Taipei')::date d",
    )
  ).d;
  const p = await period(month);
  const bank = await receipt("12000");
  const report = await call(admin, p + "/precheck");
  expect(report.needs_refund_review_orders).toBe(1);
  expect(report.unmatched_bank_entries).toBeGreaterThan(0);
  await call(admin, "/admin/bank/" + bank.id + "/unallocated-refund", {
    student_id: sid,
    order_id: review.order,
    disposition: "CANCEL_ORDER_AND_REFUND",
    reason: "expired",
  });
  expect(await orderState(review.order)).toMatchObject({
    status: "CANCELLED",
    needs_refund_review: false,
  });
  await healthy();
}, 90000);
