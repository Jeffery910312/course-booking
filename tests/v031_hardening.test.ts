import { vi } from "vitest";
import * as salesModule from "../apps/api/src/sales.ts";
import { refunds } from "../apps/api/src/refunds.ts";
import { beforeAll, afterAll, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { migrate, pool } from "@booking/db";
import { build } from "../apps/api/src/server.ts";
import { renew } from "../apps/api/src/core.ts";

if (process.env.ISOLATED_TEST !== "1") throw Error("Use npm.cmd test");
// Separate database inside the ephemeral cluster. Refunds should never change
// the opening balances of older ERP fixtures, regardless of Vitest file order.
vi.hoisted(async () => {
  if (process.env.ISOLATED_TEST !== "1") throw Error("Use npm.cmd test");
  const url = new URL(process.env.DATABASE_URL!);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/postgres")
    throw Error("Expected ephemeral PG");
  const { Client } = await import("pg");
  const client = new Client({ connectionString: url.href });
  await client.connect();
  try {
    await client.query("create database wave4_hardening");
  } finally {
    await client.end();
  }
  url.pathname = "/wave4_hardening";
  process.env.DATABASE_URL = url.href;
});

// Exercise the real route middleware even before the coordinator wires this module.
async function buildWithRefunds() {
  const original = await build();
  if (original.hasRoute({ method: "GET", url: "/api/v1/admin/refunds" }))
    return original;
  await original.close();
  const register = salesModule.sales;
  const hook = vi.spyOn(salesModule, "sales").mockImplementation((route) => {
    register(route);
    refunds(route);
  });
  try {
    return await build();
  } finally {
    hook.mockRestore();
  }
}
const app = await buildWithRefunds(),
  pw = "Test-local-5678";
type H = Record<string, string>;
let admin: H,
  a: H,
  b: H,
  teacher: H,
  tid: string,
  course: string,
  beat: NodeJS.Timeout;
const q = async (sql: string, ...a: unknown[]) =>
  (await pool.query(sql, a)).rows;
const one = async (sql: string, ...a: unknown[]) => (await q(sql, ...a))[0];

async function call(
  h: H,
  path: string,
  body?: object,
  key: string = randomUUID(),
  status = 200,
  method: "POST" | "GET" | "PATCH" | "DELETE" = body ? "POST" : "GET",
) {
  const res = await app.inject({
    method,
    url: "/api/v1" + path,
    headers: { ...h, "idempotency-key": key },
    payload: body,
  });
  expect(res.statusCode, path + " " + res.body.slice(0, 300)).toBe(status);
  return res.json();
}

async function loginEmail(email: string, reauth = false) {
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email, password: pw },
  });
  expect(r.statusCode, r.body).toBe(200);
  return {
    cookie: "sid=" + r.cookies[0].value,
    "x-csrf-token": r.json().csrfToken,
    ...(reauth ? { "x-reauth-password": pw } : {}),
  } as H;
}
beforeAll(async () => {
  await migrate();
  const seedModule = "../scripts/seed.mjs";
  await (await import(seedModule)).seed();
  await renew();
  beat = setInterval(() => void renew(), 9000);
  console.log("PostgreSQL", (await one("show server_version")).server_version);
  admin = await loginEmail("admin@demo.test", true);
  a = await loginEmail("student@demo.test");
  teacher = await loginEmail("teacher@demo.test");
  tid = (await call(teacher, "/me")).user.teacher_id;
  const email = randomUUID() + "@example.test";
  const stu = await call(admin, "/admin/students", { email, name: "Buyer" });
  const { code } = await call(
    admin,
    "/admin/claims/" + stu.user_id + "/issue",
    { reason: "claim" },
  );
  await call({}, "/auth/claim/verify", { code, password: pw });
  b = await loginEmail(email);
  course = (
    await call(admin, "/admin/courses", {
      name: "Hardening",
      category: "w4",
      type: "GROUP",
      duration_minutes: 60,
      capacity: 3,
      points_cost: "300",
    })
  ).id;
}, 60000);
afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
});
const cash = (id: string, status = 200) =>
  call(
    admin,
    "/admin/orders/" + id + "/confirm-payment",
    { reference: randomUUID(), reason: "cash" },
    undefined,
    status,
  );
const healthy = async () => {
  const run = await call(admin, "/admin/reconciliation-runs", {});
  expect(run.issues).toEqual([]);
  expect(run.result).toBe("PASS");
  expect(Object.keys(run.summary)).toHaveLength(6);
};
const future = (days: number) =>
  new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const special = (days: number) =>
  call(admin, "/admin/special-classes", {
    course_id: course,
    scheduled_teacher_id: tid,
    capacity: 1,
    starts_at: future(days) + "T02:00:00Z",
    ends_at: future(days) + "T03:00:00Z",
    special_title: "limited",
    pricing_mode: "HYBRID",
    direct_price_minor: "10100",
  });

it("Wave4 locks last seat, returns coupon, refunds exact discounted value and posts once", async () => {
  const sp = await special(107),
    path = "/special-classes/" + sp.id + "/order";
  expect(sp.points_cost_override).toBe("300");
  const cp = await call(admin, "/admin/coupons", {
    code: "FRESH-4",
    name: "one",
    discount_type: "FIXED_AMOUNT",
    discount_minor: "100",
    max_redemptions: 1,
  });
  const races = await Promise.all(
    [a, b].map((h) =>
      app.inject({
        method: "POST",
        url: "/api/v1" + path,
        headers: { ...h, "idempotency-key": randomUUID() },
        payload: { coupon_code: cp.code },
      }),
    ),
  );
  expect(races.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  const idx = races.findIndex((r) => r.statusCode === 200),
    winner = [a, b][idx],
    loser = [a, b][1 - idx],
    o = races[idx].json();
  expect(o.session_ids_snapshot).toEqual([sp.id]);
  expect(
    (await call(loser, "/bookings", { session_id: sp.id }, undefined, 409))
      .error,
  ).toBe("FULL");
  await call(winner, "/orders/" + o.id + "/cancel", {});
  expect(
    (await one("select redeemed_count from coupons where id=$1", cp.id))
      .redeemed_count,
  ).toBe(0);
  expect(
    (await one("select status from order_seat_holds where order_id=$1", o.id))
      .status,
  ).toBe("RELEASED");
  const again = await call(winner, path, { coupon_code: cp.code });
  expect(again.total_minor).toBe("10000");
  const { card_id } = await cash(again.id);
  await call(admin, "/admin/sessions/" + sp.id + "/cancel", {
    reason: "cancel",
  });
  const url = "/admin/cards/" + card_id + "/refund";
  await call(winner, url, { reason: "test" }, undefined, 403);
  const first = await call(admin, url, { reason: "part", points: "100" });
  await expect(
    q("delete from refund_requests where id=$1", first.id),
  ).rejects.toThrow();
  await expect(
    q("update refund_requests set amount_minor=1 where id=$1", first.id),
  ).rejects.toThrow();
  await healthy();
  const last = await call(admin, url, { reason: "rest" });
  expect([first.amount_minor, last.amount_minor]).toEqual(["3333", "6667"]);
  await call(admin, url, { reason: "duplicate" }, undefined, 409);
  for (const r of [first, last]) {
    const req = "/admin/refunds/" + r.id + "/pay",
      pay = { reason: "return", method: "BANK", reference: randomUUID() },
      key = randomUUID();
    const paid = await call(admin, req, pay, key);
    expect(paid.status).toBe("PAID");
    expect(await call(admin, req, pay, key)).toEqual(paid);
    await call(admin, req, pay, undefined, 409);
    expect(
      (
        await one(
          "select sum(debit_minor-credit_minor) net from journal_lines l join journal_entries e on e.id=l.entry_id where account='REFUND_PAYABLE' and source_id in ($1,$2)",
          r.id,
          paid.refund_id,
        )
      ).net,
    ).toBe("0");
  }
  expect(
    (await call(admin, "/admin/refunds")).some(
      (r: any) => r.id === first.id && r.original_amount_minor === "10000",
    ),
  ).toBe(true);
  expect(
    (await call(admin, "/admin/cards/" + card_id + "/ledger")).at(-1)
      .event_type,
  ).toBe("REFUND_DEBIT");
  expect(
    (await call(admin, "/admin/erp/income-statement")).cash_flow_memo
      .refunds_paid_out_minor,
  ).toBe("10000");
  expect(
    (await call(admin, "/admin/erp/deferred-rollforward"))
      .deductions_refund_minor,
  ).toBe("10000");
  await healthy();
}, 120000);

it("Wave4 holds all cohort dates, rejects changed roster, converts refunded dedicated value", async () => {
  const start = future(113);
  const co = await call(admin, "/admin/cohorts", {
    course_id: course,
    scheduled_teacher_id: tid,
    name: "two dates",
    capacity: 1,
    total_points: "600",
    pricing_mode: "HYBRID",
    direct_price_minor: "50000",
    start_date: start,
    end_date: future(120),
    weekdays: [new Date(start).getUTCDay()],
    start_minute: 600,
    duration_minutes: 60,
  });
  const path = "/cohorts/" + co.cohort.id;
  const o = await call(a, path + "/order", {});
  expect(o.session_ids_snapshot).toHaveLength(2);
  expect((await call(b, path + "/enroll", {}, undefined, 409)).error).toBe(
    "FULL",
  );
  await call(b, path + "/order", {}, undefined, 409);
  const first = co.created_ids[0];
  await expect(
    q("update orders set expected_points_snapshot=1 where id=$1", o.id),
  ).rejects.toThrow();
  const old = await one(
    "select starts_at,ends_at from class_sessions where id=$1",
    first,
  );
  await q(
    "update class_sessions set starts_at='2018-03-02 10:00Z',ends_at='2018-03-02 11:00Z' where id=$1",
    first,
  );
  expect((await cash(o.id, 409)).error).toBe("FULFILLMENT_SNAPSHOT_MISMATCH");
  expect(await q("select from payments where order_id=$1", o.id)).toHaveLength(
    0,
  );
  await q(
    "update class_sessions set starts_at=$2,ends_at=$3 where id=$1",
    first,
    old.starts_at,
    old.ends_at,
  );
  const { card_id } = await cash(o.id);
  const e = (await call(a, "/me/cohorts")).find(
    (r: any) => r.order_id === o.id,
  );
  expect(
    await q("select from bookings where cohort_enrollment_id=$1", e.id),
  ).toHaveLength(2);
  await call(admin, "/admin/cohorts/" + co.cohort.id + "/cancel", {
    reason: "class closed",
  });
  const moved = await call(
    admin,
    "/admin/cards/" + card_id + "/convert-to-general",
    { reason: "student agreed", valid_days: 45 },
  );
  expect(
    await one("select status from student_cards where id=$1", card_id),
  ).toEqual({ status: "ROLLED_OVER" });
  expect(
    await one(
      "select balance_points,available_value_minor,plan_snapshot->>'category' category from student_cards where id=$1",
      moved.to_card_id,
    ),
  ).toEqual({
    balance_points: "600",
    available_value_minor: "50000",
    category: null,
  });
  await healthy();
}, 90000);

it("Wave4 blocks incomplete closing, separates attendance and pay, exposes each statement", async () => {
  const start = "2019-03-01",
    end = "2019-04-01";
  const { id } = await call(admin, "/admin/accounting-periods", {
    period_start: start,
  });
  const path = "/admin/accounting-periods/" + id;
  const invalid = {
    teacher_id: tid,
    rule_type: "POINT_TIER",
    tiers: [
      { min_points: "100", amount_minor: "50" },
      { min_points: "100", amount_minor: "75" },
    ],
  };
  await call(admin, "/admin/pay-rules", invalid, undefined, 400);
  await call(admin, "/admin/pay-rules", {
    teacher_id: tid,
    course_id: course,
    rule_type: "BASE_PLUS_POINT",
    rate_minor: "1000",
    extra_minor: "100",
    min_guarantee_minor: "9000",
    pay_no_show: true,
    guarantee_mode: "IF_ATTENDED",
  });
  const sp = await special(125);
  await cash((await call(a, "/special-classes/" + sp.id + "/order", {})).id);
  await q(
    "update class_sessions set starts_at='2019-03-15 01:00Z',ends_at='2019-03-15 02:00Z' where id=$1",
    sp.id,
  );
  expect(
    (await call(admin, path + "/close", {}, undefined, 409)).blockers,
  ).toContain("uncompleted_sessions");
  const base = "/admin/sessions/" + sp.id;
  const roster = await call(admin, base + "/students");
  await call(admin, base + "/attendance", {
    records: [{ booking_id: roster[0].booking_id, status: "NO_SHOW" }],
  });
  const snap = await call(admin, base + "/complete", {});
  expect(snap.amount_minor).toBe("1300");
  expect(snap.rule_snapshot).toMatchObject({
    attended_count: 0,
    payable_count: 1,
    guarantee_applied: false,
  });
  expect((await call(admin, path + "/precheck")).blockers).toContain(
    "unconfirmed_payroll_runs",
  );
  await call(admin, path + "/close", {}, undefined, 409);
  const run = await call(admin, "/admin/payroll-runs", {
    period_start: start,
    period_end: end,
  });
  const rp = "/admin/payroll-runs/" + run.id;
  const other = (await call(await loginEmail("teacher2@demo.test"), "/me")).user
    .teacher_id;
  await call(admin, rp + "/adjustments", {
    teacher_id: other,
    amount_minor: "500",
    reason: "additional",
  });
  const st = (await call(admin, rp + "/calculate", {})).find(
    (r: any) => r.teacher_id === tid,
  );
  await call(admin, rp + "/confirm", {});
  await call(admin, "/admin/payroll-statements/" + st.id + "/payments", {
    reference: randomUUID(),
  });
  const mine = await call(teacher, "/teachers/me/payroll/statements/" + st.id);
  expect(mine).toMatchObject({ status: "PAID", paid: true });
  expect(
    mine.items.find((i: any) => i.item_type === "SESSION").detail.rule_snapshot
      .guarantee_applied,
  ).toBe(false);
  const statements = await call(admin, rp);
  expect(statements.find((r: any) => r.teacher_id === other)).toMatchObject({
    status: "CONFIRMED",
    paid: false,
  });
  expect((await call(admin, path + "/close", {})).status).toBe("CLOSED");
  await healthy();
}, 120000);
