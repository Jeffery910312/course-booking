import { afterAll, beforeAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";

const url = new URL(process.env.DATABASE_URL!);
if (
  process.env.ISOLATED_TEST !== "1" ||
  url.hostname !== "127.0.0.1" ||
  url.pathname !== "/postgres"
)
  throw Error("Expected isolated test cluster");
const bootstrap = new Client({ connectionString: url.href });
await bootstrap.connect();
try {
  await bootstrap.query("create database wave14_accounting");
} finally {
  await bootstrap.end();
}
process.env.DATABASE_URL = new URL("/wave14_accounting", url).href;
const { pool, migrate } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew } = await import("../apps/api/src/core.ts");
const app = await build();
const password = "Test-local-5678",
  reason = "Wave 14 reconciliation";
type Headers = Record<string, string>;
let admin: Headers, student: Headers, sid: string, beat: NodeJS.Timeout;
const one = async (sql: string, ...args: unknown[]) =>
  (await pool.query(sql, args)).rows[0];
async function login(name: string) {
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email: name + "@demo.test", password },
  });
  expect(r.statusCode).toBe(200);
  return {
    cookie: "sid=" + r.cookies[0].value,
    "x-csrf-token": r.json().csrfToken,
    "x-reauth-password": password,
  };
}
async function call(
  headers: Headers,
  path: string,
  payload?: object,
  status = 200,
  key: string = randomUUID(),
) {
  const r = await app.inject({
    method: payload ? "POST" : "GET",
    url: "/api/v1" + path,
    headers: { ...headers, "idempotency-key": key },
    payload,
  });
  expect(r.statusCode, path + " " + r.body.slice(0, 240)).toBe(status);
  return r.json();
}
beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe(
    "wave14_accounting",
  );
  await migrate();
  const seedModule = "../scripts/seed.mjs";
  await (await import(seedModule)).seed();
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await login("admin");
  student = await login("student");
  sid = (await call(student, "/me")).user.student_id;
}, 120000);
afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
});
const plan = (price_minor: string, grant_points = "100") =>
  call(admin, "/admin/card-plans", {
    name: "General " + price_minor,
    grant_points,
    price_minor,
    activation_mode: "ON_PURCHASE",
    valid_days: 90,
  });
const checkout = "/admin/orders/cash-checkout";
const buy = async (price: string, points = "100", student_id = sid) =>
  call(admin, checkout, {
    plan_id: (await plan(price, points)).id,
    student_id,
    reason,
    reference: randomUUID(),
  });
const pay = (id: string) =>
  call(admin, "/admin/refunds/" + id + "/pay", {
    method: "BANK",
    reason,
    reference: randomUUID(),
  });
const rollover = (from_card_id: string, to_card_id: string, status = 200) =>
  call(
    admin,
    "/admin/cards/rollover",
    { from_card_id, to_card_id, reason },
    status,
  );
async function healthy() {
  const report = await call(admin, "/admin/reconciliation-runs", {});
  expect(report.issues).toEqual([]);
  expect(Object.keys(report.summary)).toHaveLength(6);
  expect(report.result).toBe("PASS");
  expect((await call(admin, "/admin/erp/trial-balance")).balanced).toBe(true);
}

it("splits a rolled balance across the original and inherited payments exactly once", async () => {
  const a = await buy("6000", "60"),
    b = await buy("4000", "40");
  const transfer = await rollover(a.card_id, b.card_id);
  expect(
    await one(
      "select payment_id,order_id,amount_cap_minor from card_payment_sources where card_id=$1 and source_transfer_id=$2",
      b.card_id,
      transfer.transfer_id,
    ),
  ).toEqual({
    payment_id: a.payment_id,
    order_id: a.order_id,
    amount_cap_minor: "6000",
  });
  const path = "/admin/cards/" + b.card_id + "/refund",
    key = randomUUID();
  const refund = await call(admin, path, { reason }, 200, key);
  expect(refund).toMatchObject({
    payment_id: b.payment_id,
    total_points: "100",
    total_amount_minor: "10000",
    requests: [
      {
        payment_id: b.payment_id,
        order_id: b.order_id,
        amount_minor: "4000",
        points: "40",
      },
      {
        payment_id: a.payment_id,
        order_id: a.order_id,
        amount_minor: "6000",
        points: "60",
      },
    ],
  });
  expect(await call(admin, path, { reason }, 200, key)).toEqual(refund);
  await call(admin, path, { reason }, 409);
  await healthy();
  for (const r of refund.requests)
    expect((await pay(r.id)).status).toBe("PAID");
  expect(
    (
      await pool.query(
        "select payment_id,amount_minor from refunds where payment_id=any($1::uuid[]) order by amount_minor",
        [[a.payment_id, b.payment_id]],
      )
    ).rows,
  ).toEqual([
    { payment_id: b.payment_id, amount_minor: "4000" },
    { payment_id: a.payment_id, amount_minor: "6000" },
  ]);
  await healthy();
}, 90000);

it("requires one point per payment and preserves the last point on uneven splits", async () => {
  const a = await buy("9900", "1"),
    b = await buy("100", "1");
  await rollover(a.card_id, b.card_id);
  const path = "/admin/cards/" + b.card_id + "/refund";
  expect((await call(admin, path, { points: "1", reason }, 409)).message).toBe(
    "INSUFFICIENT_AVAILABLE_POINTS",
  );
  expect(
    await one(
      "select balance_points,available_value_minor from student_cards where id=$1",
      b.card_id,
    ),
  ).toEqual({ balance_points: "2", available_value_minor: "10000" });
  const refund = await call(admin, path, { reason });
  expect(refund.requests).toMatchObject([
    { payment_id: b.payment_id, amount_minor: "100", points: "1" },
    { payment_id: a.payment_id, amount_minor: "9900", points: "1" },
  ]);
  for (const request of refund.requests) await pay(request.id);
  await healthy();
}, 90000);

it("rejects mixing a transferred balance with purchased credit at both API and DB boundaries", async () => {
  const recipient = await call({}, "/auth/register", {
    name: "Recipient",
    email: "recipient@demo.test",
    password,
    waiver_accepted: true,
    waiver_version: 1,
  });
  const purchased = await buy("4000", "40", recipient.student.id);
  const source = await buy("6000", "60");
  const transfer = await call(admin, "/admin/cards/transfer", {
    from_card_id: source.card_id,
    to_student_id: recipient.student.id,
    points: "50",
    reason,
  });
  const from = transfer.to_card_id,
    to = purchased.card_id;
  expect((await rollover(from, to, 409)).error).toBe("MIXED_REFUND_SOURCE");
  expect((await rollover(to, from, 409)).error).toBe("MIXED_REFUND_SOURCE");
  const actor = (await call(admin, "/me")).user.id;
  const db = await pool.connect();
  try {
    await db.query("begin");
    await expect(
      db.query(
        `insert into card_transfers(kind,from_card_id,to_card_id,points,amount_minor,reason,actor_id)
      select 'ROLLOVER',id,$2,balance_points,available_value_minor,$3,$4 from student_cards where id=$1`,
        [from, to, reason, actor],
      ),
    ).rejects.toThrow(/mixed refund source/i);
  } finally {
    await db.query("rollback");
    db.release();
  }
  await healthy();
}, 90000);

it("rolls back a stale desk quote and exposes the settled cash amount in both lists", async () => {
  const p = await plan("3000");
  const input = { student_id: sid, plan_id: p.id };
  const preview = await call(admin, "/admin/orders/preview", input);
  const counts = () =>
    one(`select (select count(*) from orders) orders,(select count(*) from student_cards) cards,
    (select count(*) from payments) payments,(select count(*) from journal_entries) entries`);
  await pool.query("update card_plans set price_minor=3500 where id=$1", [
    p.id,
  ]);
  const before = await counts();
  const cash = { ...input, reason, reference: randomUUID() };
  expect(
    (
      await call(
        admin,
        checkout,
        { ...cash, expected_total_minor: preview.total_minor },
        409,
      )
    ).error,
  ).toBe("PRICE_CHANGED");
  expect(await counts()).toEqual(before);
  const paid = await call(admin, checkout, {
    ...cash,
    expected_total_minor: "3500",
  });
  expect(paid.total_minor).toBe("3500");
  const expected = expect.objectContaining({
    id: paid.order_id,
    payment_method: "CASH",
    paid_amount_minor: "3500",
  });
  expect(await call(admin, "/admin/orders")).toContainEqual(expected);
  expect(await call(student, "/me/orders")).toContainEqual(expected);
  await healthy();
}, 90000);

it("rejects an expired general card even before the expiry worker runs", async () => {
  const sale = await buy("8000");
  await pool.query(
    "update student_cards set valid_from=now()-interval '30 days',expires_at=now()-interval '1 minute' where id=$1",
    [sale.card_id],
  );
  expect(
    (
      await call(
        admin,
        "/admin/cards/" + sale.card_id + "/refund",
        { reason },
        409,
      )
    ).error,
  ).toBe("CARD_EXPIRED");
  expect(
    await one(
      "select status,available_value_minor from student_cards where id=$1",
      sale.card_id,
    ),
  ).toEqual({ status: "ACTIVE", available_value_minor: "8000" });
  await healthy();
}, 90000);

async function blocked(period: string, blocker: string) {
  const pre = await call(admin, period + "/precheck");
  expect(pre.can_close).toBe(false);
  expect(pre.blockers).toEqual([blocker]);
  expect((await call(admin, period + "/close", {}, 409)).blockers).toContain(
    blocker,
  );
}

it("blocks closing on unresolved transfers and rejects a whole CSV containing a closed date", async () => {
  const period =
    "/admin/accounting-periods/" +
    (
      await call(admin, "/admin/accounting-periods", {
        period_start: "2020-01-01",
      })
    ).id;
  const upload = (rows: string, status = 200) =>
    call(
      admin,
      "/admin/bank/import",
      { csv: "tx_date,amount_minor,reference\n" + rows },
      status,
    );
  const receipt = await upload("2020-01-01,4000,unmatched");
  await blocked(period, "unmatched_bank_entries");
  const req = await call(
    admin,
    "/admin/bank/" + receipt.matches[0].id + "/unallocated-refund",
    { student_id: sid, reason },
  );
  await pay(req.id);
  expect((await call(admin, period + "/close", {})).status).toBe("CLOSED");
  expect(
    (await upload("2020-02-01,1000,valid-row\n2020-01-31,2000,closed-row", 409))
      .error,
  ).toBe("PERIOD_CLOSED");
  expect(
    (
      await one(
        "select count(*)::int n from bank_statement_entries where reference in ('valid-row','closed-row')",
      )
    ).n,
  ).toBe(0);
  await healthy();
}, 90000);

it("keeps flagged orders blocking close until explicit finance review, releasing coupon and seats once", async () => {
  const period =
    "/admin/accounting-periods/" +
    (
      await call(admin, "/admin/accounting-periods", {
        period_start: "2020-03-01",
      })
    ).id;
  const coupon = await call(admin, "/admin/coupons", {
    code: "REVIEW14",
    name: "Review",
    discount_type: "FIXED_AMOUNT",
    discount_minor: "1000",
    max_redemptions: 1,
  });
  const { course_id, scheduled_teacher_id } = await one(
    "select course_id,scheduled_teacher_id from class_sessions order by starts_at limit 1",
  );
  const day = new Date(Date.now() + 35 * 86400000).toISOString().slice(0, 10);
  const session = await call(admin, "/admin/special-classes", {
    course_id,
    scheduled_teacher_id,
    capacity: 3,
    starts_at: day + "T02:00:00Z",
    ends_at: day + "T03:00:00Z",
    special_title: "Review",
    pricing_mode: "CASH_ONLY",
    direct_price_minor: "12000",
    points_cost_override: "100",
  });
  const order = await call(
    student,
    "/special-classes/" + session.id + "/order",
    { coupon_code: coupon.code },
  );
  await call(student, "/orders/" + order.id + "/payment-proof", {
    last5: "12345",
    transfer_at: new Date().toISOString(),
  });
  // Historical review with a residual active seat hold.
  await pool.query(
    "update orders set created_at='2020-03-15T00:00:00Z',needs_refund_review=true where id=$1",
    [order.id],
  );
  const base = "/admin/orders/" + order.id,
    resolve = base + "/resolve-refund-review";
  const body = { resolution: "CONFIRMED_UNPAID", reason };
  expect((await call(admin, base + "/cancel", { reason }, 409)).error).toBe(
    "REFUND_REVIEW_REQUIRED",
  );
  const noPassword = { ...admin };
  delete noPassword["x-reauth-password"];
  await call(noPassword, resolve, body, 403);
  await blocked(period, "needs_refund_review_orders");
  expect(
    (await one("select redeemed_count from coupons where id=$1", coupon.id))
      .redeemed_count,
  ).toBe(1);
  const key = randomUUID();
  const result = await call(admin, resolve, body, 200, key);
  expect(result).toMatchObject({
    status: "CANCELLED",
    needs_refund_review: false,
    cancel_reason: "REFUND_REVIEW_CONFIRMED_UNPAID: " + reason,
  });
  expect(await call(admin, resolve, body, 200, key)).toEqual(result);
  expect((await call(admin, resolve, body, 409)).error).toBe(
    "ORDER_NOT_IN_REFUND_REVIEW",
  );
  expect(
    (await one("select redeemed_count from coupons where id=$1", coupon.id))
      .redeemed_count,
  ).toBe(0);
  expect(
    (
      await one(
        "select count(*)::int n from coupon_releases where order_id=$1",
        order.id,
      )
    ).n,
  ).toBe(1);
  expect(
    (
      await one(
        "select status from order_seat_holds where order_id=$1",
        order.id,
      )
    ).status,
  ).toBe("RELEASED");
  expect((await call(admin, period + "/close", {})).status).toBe("CLOSED");
  await healthy();
}, 90000);
