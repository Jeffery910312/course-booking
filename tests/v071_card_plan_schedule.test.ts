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
    await client.query("create database wave11_plan_schedule");
  } finally {
    await client.end();
  }
  url.pathname = "/wave11_plan_schedule";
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
const q = async (sql: string, ...args: unknown[]) =>
  (await pool.query(sql, args)).rows;
const one = async (sql: string, ...args: unknown[]) =>
  (await q(sql, ...args))[0];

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
    "wave11_plan_schedule",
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
  name: "限時通用卡",
  price_minor: "10000",
  grant_points: "300",
  activation_mode: "ON_PURCHASE",
  valid_days: 90,
};
const reason = "Wave 11";
const at = (minutes: number) =>
  new Date(Date.now() + minutes * 60000).toISOString();
const live = () => ({ sale_starts_at: at(-1), sale_ends_at: at(60) });
const patch = (id: string, changes: object, status = 200) =>
  call(admin, plans + "/" + id, { ...form, ...changes }, status, "PATCH");

async function listing(id: string, status: string, dates?: object) {
  const find = async (h: H, path: string) =>
    (await call(h, path)).find((p: { id: string }) => p.id === id);
  expect(await find(admin, plans)).toMatchObject({
    sale_status: status,
    ...dates,
  });
  const publicPlan = await find({}, "/public/card-plans");
  const memberPlan = await find(student, "/card-plans");
  const detail = "/card-plans/" + id;
  if (status === "ON_SALE") {
    for (const plan of [publicPlan, memberPlan, await call(student, detail)])
      expect(plan).toMatchObject({ id, ...dates });
  } else {
    expect(publicPlan).toBeUndefined();
    expect(memberPlan).toBeUndefined();
    await call(student, detail, undefined, 404);
  }
}

async function blocked(plan_id: string, error: string) {
  const desk = { plan_id, student_id: sid };
  const routes: [H, string, object][] = [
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
  const orders = () =>
    one("select count(*) n from order_items where plan_id=$1", plan_id);
  const before = await orders();
  for (const [h, path, body] of routes)
    expect((await call(h, path, body, 409)).error, path).toBe(error);
  expect(await orders()).toEqual(before);
}

it("rejects equal and reversed windows in the API and PostgreSQL", async () => {
  const start = at(120);
  const { id } = await call(admin, plans, form);
  for (const end of [start, at(60)]) {
    const dates = { sale_starts_at: start, sale_ends_at: end };
    expect((await call(admin, plans, { ...form, ...dates }, 400)).error).toBe(
      "INVALID",
    );
    expect((await patch(id, dates, 400)).error).toBe("INVALID");
    await expect(
      pool.query(
        "update card_plans set sale_starts_at=$2,sale_ends_at=$3 where id=$1",
        [id, start, end],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "card_plans_sale_window",
    });
  }
}, 60000);

it("hides scheduled plans from members and blocks all five purchase paths until launch", async () => {
  const { id: plan_id, active } = await call(admin, plans, {
    ...form,
    sale_starts_at: at(120),
  });
  expect(active).toBe(true);
  await listing(plan_id, "SCHEDULED");
  await blocked(plan_id, "PLAN_NOT_YET_ON_SALE");

  const dates = live();
  await patch(plan_id, dates);
  await listing(plan_id, "ON_SALE", dates);
  const desk = { plan_id, student_id: sid };
  expect(
    (await call(student, "/orders/preview", { plan_id })).total_minor,
  ).toBe(form.price_minor);
  expect((await call(admin, "/admin/orders/preview", desk)).total_minor).toBe(
    form.price_minor,
  );
  expect((await call(student, "/orders", { plan_id })).status).toBe(
    "PENDING_PAYMENT",
  );
  expect((await call(admin, "/admin/orders", { ...desk, reason })).status).toBe(
    "PENDING_PAYMENT",
  );
  const walkIn = await call(admin, "/admin/students", {
    name: "櫃檯學員",
    email: "desk@demo.test",
  });
  const checkout = await call(admin, "/admin/orders/cash-checkout", {
    student_id: walkIn.id,
    plan_id,
    reason,
    reference: randomUUID(),
  });
  expect(checkout.card_id).toBeTruthy();
}, 60000);

it("ends new sales but honors pending cash and bank orders and their original card terms", async () => {
  const dates = live();
  const { id: plan_id } = await call(admin, plans, { ...form, ...dates });
  const order = await call(student, "/orders", { plan_id });
  expect(order.status).toBe("PENDING_PAYMENT");
  const transfer = async (last5: string) => {
    const { id } = await call(student, "/orders", { plan_id });
    await call(student, "/orders/" + id + "/payment-proof", {
      last5,
      transfer_at: at(0),
    });
    return id;
  };
  const manual = await transfer("12345");
  const green = await transfer("98765");
  await patch(plan_id, {
    sale_starts_at: at(-120),
    sale_ends_at: at(-1),
    price_minor: "25000",
    grant_points: "600",
  });
  await listing(plan_id, "ENDED");
  await blocked(plan_id, "PLAN_SALE_ENDED");

  const originalCard = async (cardId: string) => {
    const card = await one("select * from student_cards where id=$1", cardId);
    expect(card).toMatchObject({
      original_points: form.grant_points,
      paid_amount_minor: form.price_minor,
      status: "ACTIVE",
      plan_snapshot: { ...form, ...dates },
    });
  };
  const cash = await call(
    admin,
    "/admin/orders/" + order.id + "/confirm-payment",
    {
      reason,
      reference: randomUUID(),
    },
  );
  await originalCard(cash.card_id);
  const session =
    await one(`select s.id from class_sessions s join courses c on c.id=s.course_id
    where s.status='PUBLISHED' and s.starts_at>now() and c.points_cost=100 limit 1`);
  const booking = await call(student, "/bookings", { session_id: session.id });
  expect(booking.status).toBe("CONFIRMED");
  expect(booking.allocations[0].card_id).toBe(cash.card_id);
  await healthy();
  await call(student, "/bookings/" + booking.id + "/cancel", {});
  expect(
    (
      await one(
        "select balance_points from student_cards where id=$1",
        cash.card_id,
      )
    ).balance_points,
  ).toBe(form.grant_points);

  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const imported = await call(admin, "/admin/bank/import", {
    csv: [
      "date,amount,last5,ref",
      today + ",10000,12345,manual",
      today + ",10000,98765,green",
    ].join("\n"),
    mapping: {
      tx_date: "date",
      amount_minor: "amount",
      last5: "last5",
      reference: "ref",
    },
  });
  const entry = (last5: string) =>
    imported.matches.find((m: { last5: string }) => m.last5 === last5).id;
  const matched = await call(
    admin,
    "/admin/bank/" + entry("12345") + "/match",
    { order_id: manual, reason },
  );
  expect(matched.order_id).toBe(manual);
  await originalCard(matched.card_id);
  const [settled] = await call(admin, "/admin/bank/settle-green", {
    entry_ids: [entry("98765")],
  });
  expect(settled.order_id).toBe(green);
  await originalCard(settled.card_id);
  await healthy();
}, 60000);

it("keeps disabled plans inactive across full edits and reopens sales when schedules are cleared", async () => {
  const { id: plan_id } = await call(admin, plans, {
    ...form,
    active: false,
    sale_starts_at: at(120),
  });
  await listing(plan_id, "INACTIVE");
  const cleared = { sale_starts_at: null, sale_ends_at: null };
  expect(await patch(plan_id, {})).toMatchObject({ ...cleared, active: false });
  await listing(plan_id, "INACTIVE", cleared);
  await patch(plan_id, { active: true, sale_ends_at: at(-1) });
  await listing(plan_id, "ENDED");
  await patch(plan_id, cleared);
  await listing(plan_id, "ON_SALE", cleared);
  expect((await call(student, "/orders", { plan_id })).status).toBe(
    "PENDING_PAYMENT",
  );
  await patch(plan_id, { active: false });
  await listing(plan_id, "INACTIVE");
}, 60000);
