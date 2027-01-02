import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

if (process.env.ISOLATED_TEST !== "1")
  throw Error("Use the isolated dev-pg test runner");
const url = new URL(process.env.DATABASE_URL!);
if (url.hostname !== "127.0.0.1" || url.pathname !== "/postgres") {
  throw Error("Expected temporary PG");
}
const bootstrap = new Client({ connectionString: url.href });
await bootstrap.connect();
try {
  await bootstrap.query("create database wave15_receipts");
} finally {
  await bootstrap.end();
}
vi.stubEnv("DATABASE_URL", new URL("/wave15_receipts", url).href);

const { pool, migrate } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew, tx } = await import("../apps/api/src/core.ts");
const { expireUnpaidOrders, nightly } =
  await import("../apps/api/src/accounting.ts");
const app = await build();
const password = "Test-local-5678";
type Headers = Record<string, string>;
let admin: Headers, finance: Headers, ops: Headers, system: Headers;
let student: Headers, otherStudent: Headers;
let planId: string, heartbeat: NodeJS.Timeout;

async function call(
  headers: Headers,
  path: string,
  payload?: object,
  status = 200,
  method: "GET" | "POST" | "PATCH" = payload ? "POST" : "GET",
  key: string = randomUUID(),
) {
  const response = await app.inject({
    method,
    url: "/api/v1" + path,
    headers: payload
      ? { ...headers, "idempotency-key": key }
      : { cookie: headers.cookie },
    payload,
  });
  expect(response.statusCode, path + " " + response.body.slice(0, 240)).toBe(
    status,
  );
  return response.json();
}

async function login(email: string): Promise<Headers> {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email, password },
  });
  expect(response.statusCode, response.body).toBe(200);
  return {
    cookie: "sid=" + response.cookies[0].value,
    "x-csrf-token": response.json().csrfToken,
    "x-reauth-password": password,
  };
}

async function account(name: string, role: string) {
  const email = name + "@receipts.test";
  const {
    rows: [user],
  } = await pool.query(
    `insert into users(email,password_hash)
     select $1,password_hash from users where email='student@demo.test' returning id`,
    [email],
  );
  await pool.query(
    "insert into user_roles(user_id,role_id) select $1,id from roles where code=$2",
    [user.id, role],
  );
  if (role === "STUDENT") {
    await pool.query("insert into students(user_id,name) values($1,$2)", [
      user.id,
      name,
    ]);
  }
  return login(email);
}

beforeAll(async () => {
  expect((await pool.query("select current_database() db")).rows[0].db).toBe(
    "wave15_receipts",
  );
  await migrate();
  const seedPath = "../scripts/seed.mjs";
  await (await import(seedPath)).seed();
  await renew();
  heartbeat = setInterval(() => void renew(), 9000);
  admin = await login("admin@demo.test");
  student = await login("student@demo.test");
  finance = await account("finance", "FINANCE_ADMIN");
  ops = await account("ops", "OPS_ADMIN");
  system = await account("system", "SYSTEM_ADMIN");
  otherStudent = await account("student-b", "STUDENT");
  const plan = await call(finance, "/admin/card-plans", {
    name: "Receipt plan",
    activation_mode: "ON_PURCHASE",
    grant_points: "2000",
    price_minor: "800000",
    valid_days: 30,
  });
  planId = plan.id;
}, 120000);

afterAll(async () => {
  clearInterval(heartbeat);
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

const one = async (sql: string, ...args: unknown[]) =>
  (await pool.query(sql, args)).rows[0];
const reason = "Wave 15";
const order = (h: Headers) => call(h, "/orders", { plan_id: planId });
const confirm = (id: string) =>
  call(finance, "/admin/orders/" + id + "/confirm-payment", {
    reference: randomUUID(),
    reason,
  });
const receipt = (id: string) => "/me/orders/" + id + "/receipt";
const proof = (id: string) =>
  call(student, "/orders/" + id + "/payment-proof", {
    last5: "01234",
    transfer_at: new Date().toISOString(),
  });
const pastDue = (id: string) =>
  pool.query(
    "update orders set payment_due_at=now()-interval '1 minute' where id=$1",
    [id],
  );

async function healthy() {
  const report = await call(admin, "/admin/reconciliation-runs", {});
  expect(report.issues).toEqual([]);
  expect(report.result).toBe("PASS");
  expect(Object.keys(report.summary)).toHaveLength(6);
}

it("issues consecutive Taipei monthly receipts at settlement and preserves all four snapshots", async () => {
  const first = await order(student);
  await confirm(first.id);
  const second = await call(finance, "/admin/orders/cash-checkout", {
    plan_id: planId,
    student_id: first.student_id,
    reason,
    reference: randomUUID(),
  });
  const numbers = (
    await pool.query(
      `select r.receipt_no, to_char(p.created_at at time zone 'Asia/Taipei','YYYYMM') ym
    from order_receipts r join payments p on p.id=r.payment_id
    order by r.order_id=$1 desc`,
      [first.id],
    )
  ).rows;
  expect(numbers).toHaveLength(2);
  expect(numbers[0].receipt_no).toBe("RCP-" + numbers[0].ym + "-000001");
  expect(numbers[1].receipt_no).toBe(
    "RCP-" +
      numbers[1].ym +
      (numbers[1].ym === numbers[0].ym ? "-000002" : "-000001"),
  );
  const original = await call(student, receipt(first.id));
  expect(original).toMatchObject({
    receipt_no: numbers[0].receipt_no,
    buyer_title: "",
    buyer_tax_id: "",
    reprint_count: 0,
  });
  expect((await call(student, receipt(second.order_id))).receipt_no).toBe(
    numbers[1].receipt_no,
  );
  for (const [h, path] of [
    [student, "/me/orders"],
    [finance, "/admin/orders"],
  ] as const) {
    expect(await call(h, path)).toContainEqual(
      expect.objectContaining({
        id: first.id,
        receipt_no: original.receipt_no,
        payment_method: "CASH",
        paid_amount_minor: first.total_minor,
        payment_due_at: first.payment_due_at,
        hold_expires_at: null,
      }),
    );
  }
  await pool.query(
    "update studio_settings set studio_name='New studio',contact_address='New address' where id=1",
  );
  await pool.query("update students set name='Updated member' where id=$1", [
    first.student_id,
  ]);
  expect(await call(student, receipt(first.id))).toEqual(original);
  expect(await call(admin, "/admin/orders/" + first.id + "/receipt")).toEqual(
    original,
  );
  await expect(
    pool.query(
      "update order_receipts set studio_snapshot='{}'::jsonb where order_id=$1",
      [first.id],
    ),
  ).rejects.toThrow(/order receipt snapshot is immutable/);
  await healthy();
}, 90000);

it("limits buyer edits to owner and finance, validates tax ID and preserves concurrent changes", async () => {
  const o = await order(student),
    path = receipt(o.id) + "/buyer",
    desk = "/admin/orders/" + o.id + "/receipt/buyer";
  const patch = (h: Headers, url: string, body: object, status = 200) =>
    call(h, url, body, status, "PATCH");
  const title = { buyer_title: "  Example Studio  " },
    tax = { buyer_tax_id: "01234567" };
  expect((await patch(student, path, title, 409)).error).toBe(
    "ORDER_NOT_FULFILLED",
  );
  await confirm(o.id);
  await patch(otherStudent, path, title, 404);
  await patch({ cookie: student.cookie }, path, title, 403);
  await patch(ops, desk, title, 403);
  await patch(system, desk, title, 403);
  await patch(student, path, {}, 400);
  await patch(student, path, { receipt_no: "replacement" }, 400);
  for (const buyer_tax_id of ["1234567", "123456789", "ABC12345"])
    expect((await patch(student, path, { buyer_tax_id }, 400)).error).toBe(
      "INVALID_TAX_ID",
    );
  const [a, b] = await Promise.all([
    patch(student, path, title),
    patch(finance, desk, tax),
  ]);
  expect(a.buyer_title).toBe("Example Studio");
  expect(b.buyer_tax_id).toBe(tax.buyer_tax_id);
  const updated = await call(student, receipt(o.id));
  expect(updated).toMatchObject({
    buyer_title: "Example Studio",
    ...tax,
    order: { id: o.id },
  });
  expect(await patch(admin, desk, { buyer_tax_id: "" })).toEqual({
    ...updated,
    buyer_tax_id: "",
  });
}, 90000);

it("reopens original TWQR only while payable and preserves the proof on bank settlement", async () => {
  const o = await order(student);
  const path = "/me/orders/" + o.id + "/payment-info",
    desk = "/admin/orders/" + o.id + "/payment-info";
  expect(
    Math.abs(
      Date.parse(o.payment_due_at) - Date.parse(o.created_at) - 86400000,
    ),
  ).toBeLessThan(5000);
  expect(o.twqr).toBeTruthy();
  expect(await call(student, "/me/orders")).toContainEqual(
    expect.objectContaining({
      id: o.id,
      receipt_no: null,
      payment_method: null,
      paid_amount_minor: null,
      payment_due_at: o.payment_due_at,
    }),
  );
  const info = await call(student, path);
  expect(info).toEqual({
    order_id: o.id,
    status: "PENDING_PAYMENT",
    total_minor: o.total_minor,
    bank_code: process.env.BANK_CODE,
    bank_account: process.env.BANK_ACCOUNT,
    twqr: o.twqr,
    hold_expires_at: null,
    payment_due_at: o.payment_due_at,
    last5: null,
    transfer_at: null,
  });
  expect(await call(finance, desk)).toEqual(info);
  await call(otherStudent, path, undefined, 404);
  await call(ops, desk, undefined, 403);
  // Do not direct an existing order to an account that cannot settle it.
  const accountAtPurchase = process.env.BANK_ACCOUNT!;
  try {
    process.env.BANK_ACCOUNT = "999999999999";
    expect(await call(student, path)).toEqual({
      ...info,
      bank_code: null,
      bank_account: null,
      twqr: null,
    });
  } finally {
    process.env.BANK_ACCOUNT = accountAtPurchase;
  }
  const review = await proof(o.id);
  expect(await call(student, path)).toEqual({
    ...info,
    status: "PENDING_REVIEW",
    last5: review.last5,
    transfer_at: review.transfer_at,
  });
  const date = (
    await one("select (now() at time zone 'Asia/Taipei')::date::text d")
  ).d;
  const bank = await call(finance, "/admin/bank/import", {
    csv:
      "tx_date,amount_minor,reference,last5\n" +
      date +
      "," +
      o.total_minor +
      ",payment-15,01234",
  });
  await call(finance, "/admin/bank/" + bank.matches[0].id + "/match", {
    order_id: o.id,
    reason,
  });
  expect((await call(student, path, undefined, 409)).error).toBe(
    "ORDER_NOT_PAYABLE",
  );
  expect((await call(admin, desk, undefined, 409)).error).toBe(
    "ORDER_NOT_PAYABLE",
  );
  expect((await call(student, receipt(o.id))).payment).toMatchObject({
    method: "BANK",
    amount_minor: o.total_minor,
    last5: "01234",
  });
  await healthy();
}, 90000);

it("expires an unpaid order once, restores coupon and trial limits, and skips reported payments", async () => {
  const buyer = await account("trial-a", "STUDENT"),
    next = await account("trial-b", "STUDENT");
  const plan = await call(admin, "/admin/card-plans", {
    name: "Limited trial",
    activation_mode: "ON_PURCHASE",
    grant_points: "200",
    price_minor: "9000",
    valid_days: 30,
    max_sales: 1,
    per_student_max_sales: 1,
    first_time_only: true,
  });
  const coupon = await call(admin, "/admin/coupons", {
    code: "TRIAL15",
    name: "First class",
    discount_type: "FIXED_AMOUNT",
    discount_minor: "1000",
    max_redemptions: 1,
  });
  const input = { plan_id: plan.id, coupon_code: coupon.code };
  const abandoned = await call(buyer, "/orders", input);
  expect((await call(next, "/orders", input, 409)).error).toBe("PLAN_SOLD_OUT");
  const review = await order(student);
  await proof(review.id);
  await pastDue(review.id);
  await pastDue(abandoned.id);
  const [a, b] = await Promise.all([
    tx(expireUnpaidOrders),
    tx(expireUnpaidOrders),
  ]);
  expect([...a, ...b]).toEqual([{ id: abandoned.id }]);
  const state = (id: string) =>
    one("select status,cancel_reason from orders where id=$1", id);
  expect(await state(abandoned.id)).toEqual({
    status: "CANCELLED",
    cancel_reason: "PAYMENT_EXPIRED",
  });
  expect(
    (
      await call(
        buyer,
        "/me/orders/" + abandoned.id + "/payment-info",
        undefined,
        409,
      )
    ).error,
  ).toBe("ORDER_NOT_PAYABLE");
  expect(
    (await one("select redeemed_count from coupons where id=$1", coupon.id))
      .redeemed_count,
  ).toBe(0);
  expect(
    (
      await one(
        "select count(*)::int n from coupon_releases where order_id=$1",
        abandoned.id,
      )
    ).n,
  ).toBe(1);
  expect(
    (
      await one(
        `select count(*)::int n from audit_logs a join users u on u.id=a.actor_id
    where a.action='PAYMENT_EXPIRED' and a.detail->>'order_id'=$1 and u.email='system@internal.invalid'`,
        abandoned.id,
      )
    ).n,
  ).toBe(1);
  expect((await call(buyer, "/orders/preview", input)).total_minor).toBe(
    "8000",
  );
  const replacement = await call(next, "/orders", input);
  expect(replacement.total_minor).toBe("8000");
  expect(
    (await one("select redeemed_count from coupons where id=$1", coupon.id))
      .redeemed_count,
  ).toBe(1);
  await pastDue(replacement.id);
  await nightly();
  expect((await state(replacement.id)).cancel_reason).toBe("PAYMENT_EXPIRED");
  expect((await state(review.id)).status).toBe("PENDING_REVIEW");
  await healthy();
}, 90000);

it("preserves an active direct hold and promotes only the first waiter on manual cancellation", async () => {
  const first = await account("wait-a", "STUDENT"),
    second = await account("wait-b", "STUDENT");
  for (const h of [first, second]) await confirm((await order(h)).id);
  const { course_id, scheduled_teacher_id } = await one(
    "select course_id,scheduled_teacher_id from class_sessions order by starts_at limit 1",
  );
  const day = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const session = await call(admin, "/admin/special-classes", {
    course_id,
    scheduled_teacher_id,
    capacity: 1,
    starts_at: day + "T02:00:00Z",
    ends_at: day + "T03:00:00Z",
    special_title: "Held class",
    pricing_mode: "HYBRID",
    direct_price_minor: "12000",
  });
  const held = await call(
    student,
    "/special-classes/" + session.id + "/order",
    {},
  );
  expect(
    await call(student, "/me/orders/" + held.id + "/payment-info"),
  ).toMatchObject({
    hold_expires_at: held.hold_expires_at,
    payment_due_at: null,
    twqr: held.twqr,
  });
  const wait = "/sessions/" + session.id + "/waitlist";
  const a = await call(first, wait, {}),
    b = await call(second, wait, {});
  await pastDue(held.id);
  expect(await tx(expireUnpaidOrders)).toEqual([]);
  const key = randomUUID(),
    path = "/orders/" + held.id + "/cancel";
  const result = await call(student, path, {}, 200, "POST", key);
  expect(result.status).toBe("CANCELLED");
  expect(await call(student, path, {}, 200, "POST", key)).toEqual(result);
  expect(
    (
      await one(
        "select status from order_seat_holds where order_id=$1",
        held.id,
      )
    ).status,
  ).toBe("RELEASED");
  expect(
    (await one("select status from waitlist_entries where id=$1", a.id)).status,
  ).toBe("PROMOTED");
  expect(
    (await one("select status from waitlist_entries where id=$1", b.id)).status,
  ).toBe("WAITING");
  expect(
    (
      await pool.query(
        "select student_id from bookings where session_id=$1 and status='CONFIRMED'",
        [session.id],
      )
    ).rows,
  ).toEqual([{ student_id: a.student_id }]);
  await healthy();
}, 90000);
