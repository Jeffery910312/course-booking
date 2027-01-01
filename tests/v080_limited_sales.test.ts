import { afterAll, beforeAll, expect, it, vi } from "vitest";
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
    await client.query("create database wave12_limited_sales");
  } finally {
    await client.end();
  }
  url.pathname = "/wave12_limited_sales";
  vi.stubEnv("DATABASE_URL", url.href);
}

// @booking/db captures DATABASE_URL at import time. Do not import any module
// using that pool until CREATE DATABASE and the URL change have both finished.
await isolateDatabase();
const { migrate, pool } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew } = await import("../apps/api/src/core.ts");
const app = await build();
const pw = "Test-local-5678";
type H = Record<string, string>;
let admin: H, student: H, sid: string, beat: NodeJS.Timeout;
const one = async (sql: string, ...args: unknown[]) =>
  (await pool.query(sql, args)).rows[0];

async function call(
  h: H,
  path: string,
  body?: object,
  status = 200,
  method: "GET" | "POST" | "PATCH" = body ? "POST" : "GET",
) {
  const r = await app.inject({
    method,
    url: "/api/v1" + path,
    headers: { ...h, "idempotency-key": randomUUID() },
    payload: body,
  });
  expect(r.statusCode, path + " " + r.body.slice(0, 240)).toBe(status);
  return r.json();
}
async function login(name: string, password = pw): Promise<H> {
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
async function healthy() {
  const run = await call(admin, "/admin/reconciliation-runs", {});
  expect(run.issues).toEqual([]);
  expect(run.result).toBe("PASS");
  expect(Object.keys(run.summary)).toHaveLength(6);
  expect((await call(admin, "/admin/erp/trial-balance")).balanced).toBe(true);
}
beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe(
    "wave12_limited_sales",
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
  vi.unstubAllEnvs();
});

const plans = "/admin/card-plans";
const form = {
  name: "限量通用卡",
  price_minor: "10000",
  grant_points: "300",
  activation_mode: "ON_PURCHASE",
  valid_days: 90,
};
const reason = "Wave 12";

async function register(i: number): Promise<H> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/register",
    payload: {
      name: "購卡學員" + i,
      email: "buyer" + i + "@demo.test",
      password: pw,
      waiver_accepted: true,
    },
  });
  expect(res.statusCode, res.body).toBe(200);
  return {
    cookie: "sid=" + res.cookies.find((cookie) => cookie.name === "sid")!.value,
    "x-csrf-token": res.json().csrfToken,
  };
}

async function race(plan_id: string, buyers: H[]) {
  return Promise.all(
    buyers.map(async (h) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/orders",
        headers: { ...h, "idempotency-key": randomUUID() },
        payload: { plan_id },
      });
      return { h, status: res.statusCode, body: res.json() };
    }),
  );
}

async function checkPlan(id: string, sale_status: string, counts: object) {
  const find = async (h: H, path: string) =>
    (await call(h, path)).find((p: { id: string }) => p.id === id);
  expect(await find(admin, plans)).toMatchObject({ sale_status, ...counts });
  expect(await find({}, "/public/card-plans")).toMatchObject(counts);
  expect(await find(student, "/card-plans")).toMatchObject(counts);
  expect(await call(student, "/card-plans/" + id)).toMatchObject(counts);
}

async function checkLimits(plan_id: string, error: string) {
  const desk = { plan_id, student_id: sid };
  const requests: [H, string, object][] = [
    [student, "/orders/preview", { plan_id }],
    [student, "/orders", { plan_id }],
    [admin, "/admin/orders/preview", desk],
    [admin, "/admin/orders", { ...desk, reason }],
    [
      admin,
      "/admin/orders/cash-checkout",
      { ...desk, reason, reference: randomUUID() },
    ],
  ];
  for (const [h, path, body] of requests)
    expect((await call(h, path, body, 409)).error, path).toBe(error);
}

it("serializes ten distinct buyers for two cards, releases cancelled orders and honors sold-out payments", async () => {
  const buyers = [student];
  for (let i = 1; i < 10; i++) buyers.push(await register(i));
  const { id: plan_id } = await call(admin, plans, { ...form, max_sales: 2 });
  const results = await race(plan_id, buyers);
  const winners = results.filter((x) => x.status === 200);
  const rejected = results.filter((x) => x.status === 409);
  expect(winners).toHaveLength(2);
  expect(new Set(winners.map((x) => x.body.student_id)).size).toBe(2);
  expect(rejected.map((x) => x.body.error)).toEqual(
    Array(8).fill("PLAN_SOLD_OUT"),
  );
  const full = {
    max_sales: 2,
    per_student_max_sales: null,
    sold_count: 2,
    remaining_sales: 0,
  };
  await checkPlan(plan_id, "SOLD_OUT", full);
  await checkLimits(plan_id, "PLAN_SOLD_OUT");
  const [cancelled, kept] = winners;
  await call(cancelled.h, "/orders/" + cancelled.body.id + "/cancel", {
    reason,
  });
  await checkPlan(plan_id, "ON_SALE", {
    ...full,
    sold_count: 1,
    remaining_sales: 1,
  });
  const replacement = await call(rejected[0].h, "/orders", { plan_id });
  expect(replacement.status).toBe("PENDING_PAYMENT");
  await checkPlan(plan_id, "SOLD_OUT", full);

  const payment = await call(
    admin,
    "/admin/orders/" + kept.body.id + "/confirm-payment",
    {
      reference: randomUUID(),
      reason,
    },
  );
  expect(
    await one("select * from student_cards where id=$1", payment.card_id),
  ).toMatchObject({
    student_id: kept.body.student_id,
    status: "ACTIVE",
    balance_points: form.grant_points,
    paid_amount_minor: form.price_minor,
  });
  const transfer_at = new Date().toISOString();
  await call(rejected[0].h, "/orders/" + replacement.id + "/payment-proof", {
    last5: "12001",
    transfer_at,
  });
  await checkPlan(plan_id, "SOLD_OUT", full);
  const today = new Date(Date.parse(transfer_at) + 8 * 3600000)
    .toISOString()
    .slice(0, 10);
  const bank = await call(admin, "/admin/bank/import", {
    csv: "date,amount,last5,ref\n" + today + ",10000,12001,limited12",
    mapping: {
      tx_date: "date",
      amount_minor: "amount",
      last5: "last5",
      reference: "ref",
    },
  });
  const [settled] = await call(admin, "/admin/bank/settle-green", {
    entry_ids: [bank.matches[0].id],
  });
  expect(settled.order_id).toBe(replacement.id);
  expect(settled.card_id).toBeTruthy();
  await checkPlan(plan_id, "SOLD_OUT", full);
  await healthy();
}, 60000);

it("enforces a per-student cap across concurrent and counter orders, then releases it on cancellation", async () => {
  const caps = { max_sales: 5, per_student_max_sales: 1 };
  const { id: plan_id } = await call(admin, plans, { ...form, ...caps });
  const results = await race(plan_id, [student, student]);
  expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
  expect(results.find((x) => x.status === 409)?.body.error).toBe(
    "PLAN_STUDENT_LIMIT",
  );
  await checkLimits(plan_id, "PLAN_STUDENT_LIMIT");
  const other = await call(admin, "/admin/students", {
    name: "周年學員",
    email: "other@demo.test",
  });
  await call(admin, "/admin/orders", { student_id: other.id, plan_id, reason });
  await checkPlan(plan_id, "ON_SALE", {
    ...caps,
    sold_count: 2,
    remaining_sales: 3,
  });
  const first = results.find((x) => x.status === 200)!.body;
  await call(student, "/orders/" + first.id + "/cancel", { reason });
  await checkPlan(plan_id, "ON_SALE", {
    ...caps,
    sold_count: 1,
    remaining_sales: 4,
  });
  await call(student, "/orders", { plan_id });
  await checkPlan(plan_id, "ON_SALE", {
    ...caps,
    sold_count: 2,
    remaining_sales: 3,
  });
}, 60000);

it("validates caps, supports per-student-only limits and respects sale status priority", async () => {
  for (const invalid of [
    { max_sales: 0 },
    { max_sales: 1000001 },
    { per_student_max_sales: 0 },
    { per_student_max_sales: 10001 },
  ])
    expect((await call(admin, plans, { ...form, ...invalid }, 400)).error).toBe(
      "INVALID",
    );
  const { id: plan_id } = await call(admin, plans, {
    ...form,
    per_student_max_sales: 1,
  });
  await call(student, "/orders", { plan_id });
  await checkPlan(plan_id, "ON_SALE", {
    max_sales: null,
    per_student_max_sales: 1,
    sold_count: 1,
    remaining_sales: null,
  });
  expect((await call(student, "/orders", { plan_id }, 409)).error).toBe(
    "PLAN_STUDENT_LIMIT",
  );
  const patch = (changes: object) =>
    call(admin, plans + "/" + plan_id, { ...form, ...changes }, 200, "PATCH");
  for (const [changes, status] of [
    [
      { sale_starts_at: new Date(Date.now() + 3600000).toISOString() },
      "SCHEDULED",
    ],
    [{ sale_ends_at: new Date(Date.now() - 3600000).toISOString() }, "ENDED"],
    [{ active: false }, "INACTIVE"],
  ] as const) {
    await patch({ max_sales: 1, ...changes });
    const list = await call(admin, plans);
    expect(list.find((p: { id: string }) => p.id === plan_id)).toMatchObject({
      sale_status: status,
      remaining_sales: 0,
    });
  }
  await patch({ active: true, max_sales: null, per_student_max_sales: null });
  await call(student, "/orders", { plan_id });
  await checkPlan(plan_id, "ON_SALE", {
    max_sales: null,
    per_student_max_sales: null,
    sold_count: 2,
    remaining_sales: null,
  });
}, 60000);

it("inherits Taipei calendar windows, validates session overrides and restores templates on full edits", async () => {
  const course = {
    name: "台北晨間課",
    category: "團體",
    type: "GROUP",
    capacity: 8,
    duration_minutes: 60,
    points_cost: "100",
  };
  const template = {
    booking_open_mode: "DAYS_BEFORE",
    booking_open_days_before: 7,
    booking_open_minute: 720,
    booking_close_minutes_before: 30,
  };
  for (const invalid of [
    { booking_open_mode: "FIXED_TIME" },
    { booking_open_mode: "DAYS_BEFORE" },
    { booking_open_minute: 1440 },
    { booking_close_minutes_before: 10081 },
  ])
    expect(
      (await call(admin, "/admin/courses", { ...course, ...invalid }, 400))
        .error,
    ).toBe("INVALID");

  const { id: course_id } = await call(admin, "/admin/courses", {
    ...course,
    ...template,
  });
  const coursePath = "/admin/courses/" + course_id;
  expect(await call(admin, coursePath, course, 200, "PATCH")).toMatchObject(
    template,
  );
  // The UTC date is one day earlier than the Taipei class date.
  const day = 86400000;
  const base = Date.now();
  const taipei = (days: number, time: string) =>
    new Date(base + days * day).toISOString().slice(0, 10) +
    "T" +
    time +
    ":00+08:00";
  const session = {
    course_id,
    scheduled_teacher_id: (await one("select id from teachers limit 1")).id,
    starts_at: taipei(21, "01:00"),
    ends_at: taipei(21, "02:00"),
    capacity: 8,
  };
  const inherited = {
    ...template,
    booking_open_at: new Date(taipei(14, "12:00")).toISOString(),
    booking_close_at: new Date(taipei(21, "00:30")).toISOString(),
  };
  const created = await call(admin, "/admin/sessions", session);
  expect(created).toMatchObject(inherited);
  for (const [h, path] of [
    [{}, "/public/sessions"],
    [student, "/sessions"],
    [admin, "/admin/sessions"],
  ] as const) {
    const rows = await call(h, path);
    expect(rows.find((s: { id: string }) => s.id === created.id)).toMatchObject(
      inherited,
    );
  }
  const patch = (changes: object, status = 200) =>
    call(
      admin,
      "/admin/sessions/" + created.id,
      { ...session, ...changes },
      status,
      "PATCH",
    );
  const fixed = {
    booking_open_mode: "FIXED_TIME",
    booking_open_at: taipei(20, "15:30"),
  };
  const clear = { booking_open_days_before: null, booking_open_minute: null };
  expect(await patch(fixed)).toMatchObject({
    ...clear,
    booking_open_mode: "FIXED_TIME",
    booking_open_at: new Date(fixed.booking_open_at).toISOString(),
    booking_close_at: inherited.booking_close_at,
  });
  for (const invalid of [
    { booking_open_mode: "FIXED_TIME" },
    { ...fixed, booking_open_at: inherited.booking_close_at },
    { ...fixed, booking_open_at: taipei(21, "00:31") },
    { booking_open_days_before: null },
    { booking_open_days_before: 1, booking_close_minutes_before: 10080 },
  ])
    expect((await patch(invalid, 400)).error).toBe("INVALID");
  expect(
    await patch({
      ...fixed,
      booking_open_mode: "IMMEDIATE",
      booking_close_minutes_before: 0,
    }),
  ).toMatchObject({
    ...clear,
    booking_open_at: null,
    booking_close_at: new Date(session.starts_at).toISOString(),
  });
  expect(await patch({})).toMatchObject(inherited);
  expect(
    await call(
      admin,
      coursePath,
      { ...course, booking_open_mode: "IMMEDIATE" },
      200,
      "PATCH",
    ),
  ).toMatchObject(clear);
  expect(await patch({})).toMatchObject({
    ...clear,
    booking_open_mode: "IMMEDIATE",
    booking_open_at: null,
  });
}, 60000);
