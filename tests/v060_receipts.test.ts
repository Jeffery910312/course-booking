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
  await bootstrap.query("create database wave8_receipts");
} finally {
  await bootstrap.end();
}
vi.stubEnv("DATABASE_URL", new URL("/wave8_receipts", url).href);

const { pool, migrate } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew } = await import("../apps/api/src/core.ts");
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
) {
  const response = await app.inject({
    method: payload ? "POST" : "GET",
    url: "/api/v1" + path,
    headers: payload
      ? { ...headers, "idempotency-key": randomUUID() }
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
    "wave8_receipts",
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

const memberReceipt = (id: string) => "/me/orders/" + id + "/receipt";
const deskReceipt = (id: string) => "/admin/orders/" + id + "/receipt";

async function purchase(coupon_code?: string) {
  const order = await call(student, "/orders", {
    plan_id: planId,
    coupon_code,
  });
  const reference = randomUUID();
  const settled = await call(
    finance,
    "/admin/orders/" + order.id + "/confirm-payment",
    {
      reference,
      reason: "Receipt test cash payment",
    },
  );
  return { order, settled, reference };
}

it("refuses receipts for pending payment, pending review and cancelled orders", async () => {
  const order = await call(student, "/orders", { plan_id: planId });
  const expectBlocked = async () => {
    expect(
      (await call(student, memberReceipt(order.id), undefined, 409)).error,
    ).toBe("ORDER_NOT_FULFILLED");
    expect(
      (await call(admin, deskReceipt(order.id), undefined, 409)).error,
    ).toBe("ORDER_NOT_FULFILLED");
  };
  await expectBlocked();
  await call(student, "/orders/" + order.id + "/payment-proof", {
    last5: "01234",
    transfer_at: new Date().toISOString(),
  });
  await expectBlocked();
  await call(finance, "/admin/orders/" + order.id + "/cancel", {
    reason: "Receipt test cancellation",
  });
  await expectBlocked();
});

it("returns the settled discounted sale and current studio branding", async () => {
  const coupon = await call(finance, "/admin/coupons", {
    code: "RECEIPT60",
    name: "Receipt discount",
    discount_type: "FIXED_AMOUNT",
    discount_minor: "100000",
  });
  const { order, settled, reference } = await purchase(coupon.code);
  await pool.query(
    "update studio_settings set studio_name=$1,contact_address=$2 where id=1",
    ["日光教室", "台北市中山區測試路 60 號"],
  );
  const receipt = await call(student, memberReceipt(order.id));
  expect(receipt.receipt_no).toBe(
    "RCP-" + settled.payment_id.slice(0, 8).toUpperCase(),
  );
  expect(receipt.issued_at).toBe(receipt.payment.paid_at);
  expect(receipt.studio).toMatchObject({
    studio_name: "日光教室",
    contact_address: "台北市中山區測試路 60 號",
  });
  expect(receipt.order).toMatchObject({
    id: order.id,
    status: "FULFILLED",
    plan_name: "Receipt plan",
    plan_kind: "GENERAL",
    subtotal_minor: "800000",
    discount_minor: "100000",
    total_minor: "700000",
    coupon_code: "RECEIPT60",
  });
  expect(receipt.student).toMatchObject({
    id: order.student_id,
    email: "student@demo.test",
  });
  expect(receipt.payment).toMatchObject({
    id: settled.payment_id,
    method: "CASH",
    reference: "cash:" + reference,
    amount_minor: "700000",
    last5: null,
  });
  expect(receipt.card).toMatchObject({
    id: settled.card_id,
    status: "ACTIVE",
    original_points: "2000",
    balance_points: "2000",
  });
  expect(receipt.refund_summary).toEqual({
    approved_refund_minor: "0",
    paid_refund_minor: "0",
    total_refunded_minor: "0",
    net_paid_minor: receipt.order.total_minor,
  });
});

it("isolates owner receipts and restricts the desk read to finance and admin", async () => {
  const { order } = await purchase();
  expect(
    (await call(otherStudent, memberReceipt(order.id), undefined, 404)).error,
  ).toBe("NOT_FOUND");
  expect(
    (await call(student, memberReceipt(randomUUID()), undefined, 404)).error,
  ).toBe("NOT_FOUND");
  await call(ops, deskReceipt(order.id), undefined, 403);
  await call(system, deskReceipt(order.id), undefined, 403);
  const receipt = await call(student, memberReceipt(order.id));
  expect(await call(finance, deskReceipt(order.id))).toEqual(receipt);
  expect(await call(admin, deskReceipt(order.id))).toEqual(receipt);
});

it("moves a partial refund from approved to paid without deducting it twice", async () => {
  const { order, settled } = await purchase();
  const refund = await call(
    finance,
    "/admin/cards/" + settled.card_id + "/refund",
    {
      points: "125",
      reason: "Partial refund",
    },
  );
  expect(refund.amount_minor).toBe("50000");
  const receiptPath = memberReceipt(order.id);
  expect((await call(student, receiptPath)).refund_summary).toEqual({
    approved_refund_minor: "50000",
    paid_refund_minor: "0",
    total_refunded_minor: "50000",
    net_paid_minor: "750000",
  });
  await call(finance, "/admin/refunds/" + refund.id + "/pay", {
    method: "CASH",
    reference: randomUUID(),
    reason: "Partial refund paid",
  });
  expect((await call(student, receiptPath)).refund_summary).toEqual({
    approved_refund_minor: "0",
    paid_refund_minor: "50000",
    total_refunded_minor: "50000",
    net_paid_minor: "750000",
  });
});
