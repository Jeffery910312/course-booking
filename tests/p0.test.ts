import { beforeAll, afterAll, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { pool } from "@booking/db";
import {
  allocate,
  units,
  formatUnits,
  twqr,
  calculateCouponDiscount,
} from "@booking/shared";
import { build } from "../apps/api/src/server.ts";
import { renew } from "../apps/api/src/core.ts";
import { nightly } from "../apps/api/src/accounting.ts";
if (process.env.ISOLATED_TEST !== "1") throw Error("Use npm.cmd test");
const app = await build(),
  pw = "Test-local-5678";
type H = Record<string, string>;
let admin: H,
  student: H,
  t1: H,
  t2: H,
  tid: string,
  sub: string,
  sid: string,
  course: string,
  beat: NodeJS.Timeout;
const q = async (sql: string, ...a: unknown[]) =>
  (await pool.query(sql, a)).rows;
const one = async (sql: string, ...a: unknown[]) => (await q(sql, ...a))[0];
const iso = (hours: number) =>
  new Date(Date.now() + hours * 3600000).toISOString();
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
  expect(res.statusCode, path + " " + res.body.slice(0, 240)).toBe(status);
  return res.json();
}
async function login(name: string) {
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email: name + "@demo.test", password: pw },
  });
  expect(r.statusCode, r.body).toBe(200);
  return {
    cookie: "sid=" + r.cookies[0].value,
    "x-csrf-token": r.json().csrfToken,
    ...(name === "admin" ? { "x-reauth-password": pw } : {}),
  } as H;
}
beforeAll(async () => {
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await login("admin");
  student = await login("student");
  t1 = await login("teacher");
  t2 = await login("teacher2");
  tid = (await call(t1, "/me")).user.teacher_id;
  sub = (await call(t2, "/me")).user.teacher_id;
  sid = (await call(student, "/me")).user.student_id;
  course = (await call(student, "/courses"))[0].id;
}, 60000);
afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
});
async function plan(points = "300", price = "10000", more: object = {}) {
  return (
    await call(admin, "/admin/card-plans", {
      name: "P",
      grant_points: points,
      price_minor: price,
      activation_mode: "ON_PURCHASE",
      valid_days: 90,
      ...more,
    })
  ).id;
}
async function buy(plan_id: string, h = student) {
  const o = await call(h, "/orders", { plan_id });
  return (
    await call(admin, "/admin/orders/" + o.id + "/confirm-payment", {
      reference: randomUUID(),
      reason: "cash",
    })
  ).card_id;
}
async function slot(hours: number, cost = "100", capacity = 1) {
  return call(admin, "/admin/sessions", {
    scheduled_teacher_id: tid,
    course_id: course,
    starts_at: iso(hours),
    ends_at: iso(hours + 1),
    capacity,
    points_cost_override: cost,
  });
}
const health = async () => {
  const r = await call(admin, "/admin/reconciliation-runs", {});
  expect(r.issues).toEqual([]);
  expect(Object.keys(r.summary)).toHaveLength(6);
};
it("integer units, TWQR, remainders", () => {
  expect(formatUnits(units("0.5"))).toBe("0.50");
  expect([
    allocate(10000n, 100n, 300n),
    allocate(6667n, 100n, 200n),
    allocate(3334n, 100n, 100n),
  ]).toEqual([3333n, 3333n, 3334n]);
  expect(twqr("006", "1248402010201250", 96000n)).toContain(
    "D1=96000&D6=1248402010201250&D5=006",
  );
});
it("one payment, FEFO preview, exact original reversal and six checks", async () => {
  const ca = await buy(await plan("100", "40000", { valid_days: 10 }));
  const cb = await buy(await plan("300", "10000"));
  const a = await slot(30, "200"),
    body = { session_id: a.id };
  const p = await call(student, "/bookings/preview", body);
  expect(p.allocations.map((x: any) => [x.card_id, x.amount_minor])).toEqual([
    [ca, "40000"],
    [cb, "3333"],
  ]);
  const key = randomUUID(),
    b = await call(student, "/bookings", body, key);
  expect(await call(student, "/bookings", body, key)).toEqual(b);
  await call(student, "/bookings", { session_id: randomUUID() }, key, 409);
  await health();
  await call(student, "/bookings/" + b.id + "/cancel", {});
  expect(
    (
      await one(
        "select available_value_minor from student_cards where id=$1",
        ca,
      )
    ).available_value_minor,
  ).toBe("40000");
  expect(
    (
      await one(
        "select available_value_minor from student_cards where id=$1",
        cb,
      )
    ).available_value_minor,
  ).toBe("10000");
  await health();
}, 60000);

it("20 concurrent students for one seat, FIFO promotion, stale epoch and CSRF protection", async () => {
  const plan_id = await plan(),
    a = await slot(36);
  const people: H[] = [];
  for (let i = 0; i < 20; i++) {
    const u = await one(
      "insert into users(email) values($1) returning id",
      "u" + i + "@example.test",
    );
    await q(
      "insert into user_roles(user_id,role_id) select $1,id from roles where code='STUDENT'",
      u.id,
    );
    await q("insert into students(user_id,name) values($1,'member')", u.id);
    const cookie = randomUUID(),
      csrf = randomUUID();
    await q(
      "insert into auth_sessions(user_id,token_hash,csrf,expires_at) values($1,encode(sha256(convert_to($2,'UTF8')),'hex'),$3,now()+interval '1 hour')",
      u.id,
      cookie,
      csrf,
    );
    const h = { cookie: "sid=" + cookie, "x-csrf-token": csrf };
    people.push(h);
    // One set of signed admin credentials per batch is not assumed. Issue via normal cash path.
    await buy(plan_id, h);
  }
  const results = await Promise.all(
    people.map((h) =>
      app.inject({
        method: "POST",
        url: "/api/v1/bookings",
        headers: { ...h, "idempotency-key": randomUUID() },
        payload: { session_id: a.id },
      }),
    ),
  );
  expect(results.filter((x) => x.statusCode === 200)).toHaveLength(1);
  expect(results.filter((x) => x.statusCode === 409)).toHaveLength(19);
  const idx = results.findIndex((x) => x.statusCode === 200),
    other = people[(idx + 1) % 20];
  await call(other, "/sessions/" + a.id + "/waitlist", {});
  const url = "/bookings/" + results[idx].json().id + "/cancel";
  await call({ cookie: people[idx].cookie }, url, {}, undefined, 403);
  await call(people[idx], url, {});
  expect((await call(other, "/me/bookings"))[0].status).toBe("CONFIRMED");
  await q("update write_leases set epoch=2");
  try {
    await call(student, "/orders", { plan_id }, undefined, 503);
  } finally {
    await q("update write_leases set epoch=1");
    await renew();
  }
  await health();
}, 60000);
it("CSV deduplication, exact one-to-one, simultaneous reuse, yellow and red", async () => {
  const plan_id = await plan("300", "60000"),
    amount = "60000";
  const proof = async (last5: string) => {
    const o = await call(student, "/orders", { plan_id });
    expect(o.twqr).toContain("D1=" + amount);
    await call(student, "/orders/" + o.id + "/payment-proof", {
      last5,
      transfer_at: iso(0),
    });
    return o.id;
  };
  const d = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
  const input = {
    csv:
      "日期,金額,末五,單號\n" +
      d +
      ",60000,12345,tx1\n" +
      d +
      ",60000,,tx2\n" +
      d +
      ",999,,tx3",
    mapping: {
      tx_date: "日期",
      amount_minor: "金額",
      last5: "末五",
      reference: "單號",
    },
  };
  const order_id = await proof("12345");
  const r = await call(admin, "/admin/bank/import", input);
  expect(r.matches.map((v: any) => v.classification)).toEqual([
    "GREEN_EXACT",
    "YELLOW_AMBIGUOUS",
    "RED_UNMATCHED",
  ]);
  expect((await call(admin, "/admin/bank/import", input)).duplicates).toBe(3);
  const eid = r.matches[0].id;
  await call(admin, "/admin/bank/settle-green", { entry_ids: [eid] });
  const second = await proof("22222");
  await proof("22222");
  await call(
    admin,
    "/admin/bank/" + eid + "/match",
    { order_id: second, reason: "reuse" },
    undefined,
    409,
  );
  const yellow = await call(admin, "/admin/bank/import", {
    ...input,
    csv: "日期,金額,末五,單號\n" + d + ",60000,22222,tx4",
  });
  expect(
    yellow.matches.find((x: any) => x.reference === "tx4").classification,
  ).toBe("YELLOW_AMBIGUOUS");
  expect(
    (await one("select count(*) n from payments where order_id=$1", order_id))
      .n,
  ).toBe("1");
  await expect(
    q("update bank_statement_entries set amount_minor=1 where id=$1", eid),
  ).rejects.toThrow();
  await health();
}, 60000);
it("expiry at exact start allowed, +1 ms prohibited, first session activates, expired restore once", async () => {
  const a = await slot(45, "900");
  const planId = await plan("900", "90000", {
    activation_mode: "FIXED_PERIOD",
    fixed_from: iso(-24),
    fixed_until: a.starts_at,
  });
  const card = await buy(planId);
  const late = await slot(48, "900");
  await call(
    student,
    "/bookings/preview",
    { session_id: late.id },
    undefined,
    409,
  );
  const body = { session_id: a.id };
  expect(
    (await call(student, "/bookings/preview", body)).allocations[0].card_id,
  ).toBe(card);
  await q(
    "update student_cards set expires_at=$2::timestamptz-interval '1 ms' where id=$1",
    card,
    a.starts_at,
  );
  await call(student, "/bookings", body, undefined, 409);
  await q(
    "update student_cards set expires_at=now()-interval '1 minute' where id=$1",
    card,
  );
  await call(admin, "/admin/cards/expire", {});
  const e = await call(admin, "/admin/cards/" + card + "/extend", {
    reason: "approved",
    expires_at: iso(60),
    restore: true,
  });
  expect(e.balance_points).toBe("900");
  const first = await buy(
    await plan("5000", "100000", { activation_mode: "ON_FIRST_SESSION" }),
  );
  const s = await slot(55, "2200");
  await call(student, "/bookings", { session_id: s.id });
  expect(
    (await one("select status from student_cards where id=$1", first)).status,
  ).toBe("ACTIVE");
  await health();
}, 60000);

it("substitute attendance tier, settle once on completion, salary revision locked, teacher privacy", async () => {
  await buy(await plan());
  const a = await slot(62);
  await call(admin, "/admin/sessions/" + a.id + "/substitute", {
    actual_teacher_id: sub,
    reason: "代班",
  });
  const b = await call(student, "/bookings", { session_id: a.id });
  expect(
    await one(
      "select id from journal_entries where source_id=$1 and kind=$2",
      b.id,
      "ATTENDED",
    ),
  ).toBeUndefined();
  const rule = {
    teacher_id: sub,
    course_id: course,
    rule_type: "ATTENDANCE_TIER",
    tiers: [
      { min_people: 1, amount_minor: "75000" },
      { min_people: 2, amount_minor: "90000" },
    ],
  };
  await call(admin, "/admin/pay-rules", rule);
  // Simulate passage of time in the isolated DB, leaving charges and attendance untouched.
  await q(
    "update class_sessions set starts_at='2025-01-09T05:00Z',ends_at='2025-01-09T06:00Z' where id=$1",
    a.id,
  );
  const base = "/teachers/me/sessions/" + a.id;
  const record = { records: [{ booking_id: b.id, status: "ATTENDED" }] };
  await call(t1, base + "/attendance", record, undefined, 403);
  await call(t2, base + "/attendance", record);
  const snap = await call(t2, base + "/complete", {});
  expect(snap.teacher_id).toBe(sub);
  expect(snap.amount_minor).toBe("75000");
  expect(
    (
      await one(
        "select credit_minor from journal_lines l join journal_entries e on l.entry_id=e.id where e.source_id=$1 and l.account='REVENUE'",
        b.id,
      )
    ).credit_minor,
  ).toBe(b.value_charged_minor);
  await call(admin, "/admin/pay-rules", {
    ...rule,
    tiers: [{ min_people: 1, amount_minor: "99999" }],
  });
  const run = await call(admin, "/admin/payroll-runs", {
    period_start: "2025-01-01",
    period_end: "2025-02-01",
  });
  const url = "/admin/payroll-runs/" + run.id;
  await call(admin, url + "/adjustments", {
    teacher_id: sub,
    amount_minor: "200",
    reason: "代班津貼",
  });
  const [st] = await call(admin, url + "/calculate", {});
  expect(st.net_minor).toBe("75200");
  await call(admin, url + "/confirm", {});
  const path = "/teachers/me/payroll/statements/" + st.id;
  await call(t1, path, undefined, undefined, 403);
  expect((await call(t2, path)).net_minor).toBe("75200");
  await call(admin, "/admin/payroll-statements/" + st.id + "/payments", {
    reference: "wire-1",
  });
  await call(
    admin,
    "/admin/payroll-statements/" + st.id + "/payments",
    { reference: "wire-2" },
    undefined,
    404,
  );
  await health();
}, 60000);
it("Omcean dry run, remapped import, repeat batch, reserved opening, safe rollback", async () => {
  const a = await slot(68, "200");
  const base = "/admin/migrations";
  const dates = [iso(-50), iso(-49), iso(700)].join(",");
  async function stage() {
    const batch = await call(admin, base, {});
    const p = base + "/" + batch.id;
    for (const [kind, csv] of Object.entries({
      students: "legacy_id,name,email\nM1,王同學,m1@example.test",
      cards:
        "legacy_id,student_id,original_points,remaining_points,paid_amount_minor,remaining_value_minor,purchased_at,activated_at,expires_at\nC1,M1,2000,600,800000,240000," +
        dates,
      bookings:
        "legacy_id,student_id,session_id,card_id,points,amount_minor,already_deducted\nB1,M1," +
        a.id +
        ",C1,200,80000,true",
    }))
      await call(admin, p + "/files", { kind, csv });
    const report = await call(admin, p + "/dry-run", {});
    expect(report.issues).toEqual([]);
    return p;
  }
  const p = await stage();
  expect(
    await one("select id from users where email='m1@example.test'"),
  ).toBeUndefined();
  const report = await call(admin, p + "/commit", {});
  expect(report.totals.reserved_value_minor).toBe("80000");
  expect(
    await one(
      "select * from student_cards where batch_id is not null and status='ACTIVE'",
    ),
  ).toMatchObject({ balance_points: "600", reserved_points: "200" });
  const other = await stage();
  expect((await call(admin, other + "/commit", {})).totals.skipped).toBe(3);
  await health();
  await call(admin, p + "/rollback", {});
  expect(
    (await one("select booked_count from class_sessions where id=$1", a.id))
      .booked_count,
  ).toBe(0);
  expect(
    await one("select from users where email='m1@example.test'"),
  ).toBeUndefined();
  await health();
}, 60000);
it("append-only, no historical posting, reauth, detection of one cent drift, nightly", async () => {
  const card = await buy(await plan());
  await expect(
    q("update card_ledger set reason='x' where card_id=$1", card),
  ).rejects.toThrow("append only");
  await expect(
    q("delete from card_ledger where card_id=$1", card),
  ).rejects.toThrow("append only");
  const path = "/admin/accounting-periods";
  const period = await call(admin, path, { period_start: "2024-01-01" });
  await call(
    { ...admin, "x-reauth-password": "" },
    path + "/" + period.id + "/close",
    {},
    undefined,
    403,
  );
  await call(admin, path + "/" + period.id + "/close", {});
  await expect(
    q(
      "insert into journal_entries(kind,source_id,posting_date) values('bad',gen_random_uuid(),'2024-01-03')",
    ),
  ).rejects.toThrow("PERIOD_CLOSED");
  await q(
    "update student_cards set available_value_minor=available_value_minor+1 where id=$1",
    card,
  );
  const r = await call(admin, "/admin/reconciliation-runs", {});
  expect(r.result).toBe("FAIL");
  expect(r.summary.CARD_BALANCE).toBe(1);
  expect(r.summary.DEFERRED).toBe(1);
  await q(
    "update student_cards set available_value_minor=available_value_minor-1 where id=$1",
    card,
  );
  await nightly();
  await health();
}, 60000);

it("pending claim, single-use verification, revoked session, admin-only access", async () => {
  const email = "pending@example.test";
  const m = await call(admin, "/admin/students", { email, name: "會員" });
  await call({}, "/auth/claim/request", { email });
  expect(
    (await call(admin, "/admin/claims")).some(
      (a: any) => a.user_id === m.user_id,
    ),
  ).toBe(true);
  const key = randomUUID(),
    path = "/admin/claims/" + m.user_id + "/issue",
    data = { reason: "到店核對" };
  const { code } = await call(admin, path, data, key);
  expect((await call(admin, path, data, key)).code).toBeNull();
  await call({}, "/auth/claim/verify", { code, password: pw });
  await call({}, "/auth/claim/verify", { code, password: pw }, undefined, 404);
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email, password: pw },
  });
  expect(r.json().user.student_id).toBe(m.id);
  const h = {
    cookie: "sid=" + r.cookies[0].value,
    "x-csrf-token": r.json().csrfToken,
  };
  await call(h, "/admin/cards", undefined, undefined, 403);
  await call(h, "/auth/logout", {});
  await call(h, "/me", undefined, undefined, 401);
}, 30000);
it("manual point adjustment reversed, not deleted, non-owner blocked", async () => {
  const card = await buy(await plan());
  const url = "/admin/cards/" + card + "/adjustments",
    input = { points: "-100", reason: "mistake" };
  await call(student, url, input, undefined, 403);
  const e = await call(admin, url, input);
  expect(e.available_value_delta_minor).toBe("-3333");
  const rev = "/admin/ledger/" + e.id + "/reverse";
  await call(admin, rev, { reason: "correction" });
  await call(admin, rev, { reason: "again" }, undefined, 409);
  expect(
    (
      await one(
        "select available_value_minor from student_cards where id=$1",
        card,
      )
    ).available_value_minor,
  ).toBe("10000");
  await health();
}, 30000);

it("coupons: fixed/percent whole-TWD math, discounted TWQR & bank settlement, concurrent limit race, guards", async () => {
  expect(
    calculateCouponDiscount(800000n, {
      discount_type: "PERCENT_OFF",
      discount_minor: "0",
      discount_bps: 1500,
      max_discount_minor: "100000",
    }),
  ).toEqual({ discountMinor: 100000n, totalMinor: 700000n });
  expect(
    calculateCouponDiscount(10000n, {
      discount_type: "PERCENT_OFF",
      discount_minor: "0",
      discount_bps: 155,
      max_discount_minor: null,
    }),
  ).toEqual({ discountMinor: 100n, totalMinor: 9900n });

  const planId = await plan("2000", "800000");
  const otherPlanId = await plan("500", "200000");
  const pct = await call(admin, "/admin/coupons", {
    code: "welcome15",
    name: "新客 85 折封頂一千",
    discount_type: "PERCENT_OFF",
    discount_bps: 1500,
    max_discount_minor: "100000",
    min_order_minor: "500000",
    card_plan_id: planId,
    max_redemptions: 5,
    per_student_limit: 1,
    starts_at: iso(-2),
    ends_at: iso(24),
  });
  expect(pct.code).toBe("WELCOME15");
  await expect(
    q("update coupons set discount_bps=5000 where id=$1", pct.id),
  ).rejects.toThrow("append only");
  await call(
    student,
    "/orders/preview",
    { plan_id: otherPlanId, coupon_code: "WELCOME15" },
    undefined,
    409,
  );
  const pv = await call(student, "/orders/preview", {
    plan_id: planId,
    coupon_code: "welcome15",
  });
  expect(pv).toMatchObject({
    subtotal_minor: "800000",
    discount_minor: "100000",
    total_minor: "700000",
  });

  const o = await call(student, "/orders", {
    plan_id: planId,
    coupon_code: "WELCOME15",
  });
  expect(o.total_minor).toBe("700000");
  expect(o.discount_minor).toBe("100000");
  expect(o.twqr).toContain("D1=700000");
  // Second order by same student hits per_student_limit=1
  await call(
    student,
    "/orders",
    { plan_id: planId, coupon_code: "WELCOME15" },
    undefined,
    409,
  );
  // Settle via bank CSV at discounted net amount 700000
  await call(student, "/orders/" + o.id + "/payment-proof", {
    last5: "77777",
    transfer_at: iso(0),
  });
  const d = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
  const imp = await call(admin, "/admin/bank/import", {
    csv: "tx_date,amount_minor,last5,reference\n" + d + ",700000,77777,cp-tx-1",
  });
  const entry = imp.matches.find((m: any) => m.reference === "cp-tx-1");
  expect(entry.classification).toBe("GREEN_EXACT");
  const [settled] = await call(admin, "/admin/bank/settle-green", {
    entry_ids: [entry.id],
  });
  expect(
    await one(
      "select paid_amount_minor,available_value_minor from student_cards where id=$1",
      settled.card_id,
    ),
  ).toEqual({
    paid_amount_minor: "700000",
    available_value_minor: "700000",
  });

  // Concurrent race on max_redemptions=1 across 6 students
  const scarce = await call(admin, "/admin/coupons", {
    code: "ONLYONE",
    name: "限量折 500",
    discount_type: "FIXED_AMOUNT",
    discount_minor: "50000",
    max_redemptions: 1,
    per_student_limit: 1,
  });
  const racers: H[] = [];
  for (let i = 0; i < 6; i++) {
    const u = await one(
      "insert into users(email) values($1) returning id",
      "racer" + i + "@example.test",
    );
    await q(
      "insert into user_roles(user_id,role_id) select $1,id from roles where code='STUDENT'",
      u.id,
    );
    await q("insert into students(user_id,name) values($1,'racer')", u.id);
    const cookie = randomUUID(),
      csrf = randomUUID();
    await q(
      "insert into auth_sessions(user_id,token_hash,csrf,expires_at) values($1,encode(sha256(convert_to($2,'UTF8')),'hex'),$3,now()+interval '1 hour')",
      u.id,
      cookie,
      csrf,
    );
    racers.push({ cookie: "sid=" + cookie, "x-csrf-token": csrf });
  }
  const raced = await Promise.all(
    racers.map((h) =>
      app.inject({
        method: "POST",
        url: "/api/v1/orders",
        headers: { ...h, "idempotency-key": randomUUID() },
        payload: { plan_id: planId, coupon_code: "ONLYONE" },
      }),
    ),
  );
  expect(raced.filter((x) => x.statusCode === 200)).toHaveLength(1);
  expect(raced.filter((x) => x.statusCode === 409)).toHaveLength(5);
  expect(
    (await one("select redeemed_count from coupons where id=$1", scarce.id))
      .redeemed_count,
  ).toBe(1);
  // Deactivating coupon prevents further use
  await call(admin, "/admin/coupons/" + pct.id, {}, undefined, 200, "DELETE");
  await call(
    racers[0],
    "/orders/preview",
    { plan_id: planId, coupon_code: "WELCOME15" },
    undefined,
    409,
  );
  await health();
}, 60000);

it("auto-cancel under min_attendees: HOURS_BEFORE & FIXED_TIME Taipei cutoff, full refund, met threshold preserved", async () => {
  const fixedCourse = await call(admin, "/admin/courses", {
    name: "自動開班檢核課",
    category: "團體",
    type: "GROUP",
    duration_minutes: 60,
    capacity: 10,
    points_cost: "100",
    min_attendees: 3,
    auto_cancel_mode: "FIXED_TIME",
    auto_cancel_days_before: 1,
    auto_cancel_minute: 1260, // Taipei 21:00 day before
  });
  // Session at 2027-06-15 10:00+08:00 -> auto_cancel_at must be 2027-06-14 21:00+08:00 (13:00Z)
  const fixedSess = await call(admin, "/admin/sessions", {
    course_id: fixedCourse.id,
    scheduled_teacher_id: tid,
    starts_at: "2027-06-15T10:00:00+08:00",
    ends_at: "2027-06-15T11:00:00+08:00",
    capacity: 10,
  });
  expect(new Date(fixedSess.auto_cancel_at).toISOString()).toBe(
    "2027-06-14T13:00:00.000Z",
  );

  // Under-enrolled HOURS_BEFORE session (min 2, 1 booked) -> should auto-cancel and refund
  const underSess = await call(admin, "/admin/sessions", {
    course_id: fixedCourse.id,
    scheduled_teacher_id: tid,
    starts_at: iso(80),
    ends_at: iso(81),
    capacity: 5,
    points_cost_override: "100",
    min_attendees: 2,
    auto_cancel_mode: "HOURS_BEFORE",
    auto_cancel_hours: 6,
  });
  // Met-threshold HOURS_BEFORE session (min 1, 1 booked) -> must NOT cancel
  const metSess = await call(admin, "/admin/sessions", {
    course_id: fixedCourse.id,
    scheduled_teacher_id: tid,
    starts_at: iso(84),
    ends_at: iso(85),
    capacity: 5,
    points_cost_override: "100",
    min_attendees: 1,
    auto_cancel_mode: "HOURS_BEFORE",
    auto_cancel_hours: 6,
  });
  await buy(await plan("200", "20000"));
  const beforeAvail = (
    await one(
      "select coalesce(sum(available_value_minor),0) v from student_cards where student_id=$1",
      sid,
    )
  ).v;
  const bUnder = await call(student, "/bookings", { session_id: underSess.id });
  const bMet = await call(student, "/bookings", { session_id: metSess.id });
  // Simulate auto_cancel_at has passed by shifting auto_cancel_hours high enough so cutoff <= now()
  await q(
    "update class_sessions set auto_cancel_hours=100 where id in ($1,$2)",
    underSess.id,
    metSess.id,
  );
  const res = await call(admin, "/admin/sessions/auto-cancel", {});
  expect(res.session_ids).toContain(underSess.id);
  expect(res.session_ids).not.toContain(metSess.id);
  expect(
    (await one("select status,booked_count from class_sessions where id=$1", underSess.id)),
  ).toEqual({ status: "CANCELLED", booked_count: 0 });
  expect(
    (await one("select status from bookings where id=$1", bUnder.id)).status,
  ).toBe("CANCELLED");
  expect(
    (await one("select status from class_sessions where id=$1", metSess.id))
      .status,
  ).toBe("PUBLISHED");
  expect(
    (await one("select status from bookings where id=$1", bMet.id)).status,
  ).toBe("CONFIRMED");
  const afterAvail = (
    await one(
      "select coalesce(sum(available_value_minor),0) v from student_cards where student_id=$1",
      sid,
    )
  ).v;
  expect(BigInt(afterAvail)).toBe(
    BigInt(beforeAvail) - BigInt(bMet.value_charged_minor),
  );
  await health();
}, 60000);
