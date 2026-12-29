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
    await client.query("create database wave5_hardening");
  } finally {
    await client.end();
  }
  url.pathname = "/wave5_hardening";
  process.env.DATABASE_URL = url.href;
}

// @booking/db captures DATABASE_URL at import time. Do not import any module
// using that pool until CREATE DATABASE and the URL change have both finished.
await isolateDatabase();
const { migrate, pool } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew, Sql } = await import("../apps/api/src/core.ts");
const { check, nightly } = await import("../apps/api/src/accounting.ts");
const app = await build();
const pw = "Test-local-5678";
type H = Record<string, string>;
let admin: H, student: H, other: H, ops: H, finance: H, system: H;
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

async function call(
  h: H,
  path: string,
  body?: object,
  status = 200,
  key: string = randomUUID(),
  method: "POST" | "GET" | "PATCH" = body ? "POST" : "GET",
) {
  const r = await app.inject({
    method,
    url: "/api/v1" + path,
    headers: { ...h, "idempotency-key": key },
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
async function account(name: string, role: string) {
  const u = await one(
    "insert into users(email,password_hash) select $1,password_hash from users where email='student@demo.test' returning id",
    name + "@demo.test",
  );
  if (role === "STUDENT")
    await q("insert into students(user_id,name) values($1,'Waitlisted')", u.id);
  await call(admin, "/admin/users/" + u.id + "/roles", {
    roles: [role],
    reason: "initial access",
  });
  return login(name);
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
  return call(finance, "/admin/orders/" + o.id + "/confirm-payment", {
    reference: randomUUID(),
    reason: "receipt",
  });
}
beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe("wave5_hardening");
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
  other = await account("waitlist", "STUDENT");
  ops = await account("operations", "OPS_ADMIN");
  finance = await account("finance", "FINANCE_ADMIN");
  system = await account("system", "SYSTEM_ADMIN");
}, 120000);
afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
});

it("Wave5 preserves December base after a January raise and allocates every cent once", async () => {
  const tid = (await one("select id from teachers where id<>$1", teacher)).id;
  const base = {
    teacher_id: tid,
    rule_type: "BASE_SALARY",
    rate_minor: "3000000",
    effective_from: "2021-12-01",
  };
  const old = await call(finance, "/admin/pay-rules", base);
  const raise = {
    ...base,
    rate_minor: "3500000",
    effective_from: "2022-01-01",
  };
  await call(
    finance,
    "/admin/pay-rules/" + old.id,
    raise,
    200,
    undefined,
    "PATCH",
  );
  expect(
    await one(
      `select b.active,b.effective_until,sc.effective_until contract_end
    from teacher_pay_rules b join teacher_salary_contracts sc on sc.rule_id=b.id where b.id=$1`,
      old.id,
    ),
  ).toEqual({
    active: true,
    effective_until: "2022-01-01",
    contract_end: "2022-01-01",
  });
  await expect(
    q(
      "update teacher_salary_contracts set base_minor=0 where rule_id=$1",
      old.id,
    ),
  ).rejects.toThrow();
  await expect(
    q("update teacher_pay_rules set effective_until=null where id=$1", old.id),
  ).rejects.toThrow();
  const run = async (start: string, end: string) =>
    "/admin/payroll-runs/" +
    (
      await call(finance, "/admin/payroll-runs", {
        period_start: start,
        period_end: end,
      })
    ).id;
  const dec = await run("2021-12-01", "2022-01-01");
  expect(await call(finance, dec + "/calculate", {})).toMatchObject([
    { teacher_id: tid, net_minor: "3000000" },
  ]);
  await call(finance, dec + "/adjustments", {
    teacher_id: tid,
    reason: "correction",
    amount_minor: "-11",
  });
  await call(finance, dec + "/calculate", {});
  await call(finance, dec + "/confirm", {});
  const income = (from: string, to: string) =>
    call(
      finance,
      "/admin/erp/income-statement?from=2021-12-" + from + "&to=2021-12-" + to,
    );
  const first = await income("01", "01"),
    second = await income("02", "02"),
    rest = await income("03", "31");
  expect(first).toMatchObject({
    basis: "POSTING",
    base_salary_prorated: true,
    teacher_base_and_adj_minor: "96774",
  });
  const total = [first, second, rest].reduce(
    (n, x) => n + BigInt(x.teacher_base_and_adj_minor),
    0n,
  );
  expect(total).toBe(2999989n);
  expect((await income("01", "31")).teacher_base_and_adj_minor).toBe(
    String(total),
  );
  const jan = await run("2022-01-01", "2022-02-01");
  await call(finance, "/admin/pay-rules", raise);
  expect(await call(finance, jan + "/calculate", {})).toMatchObject([
    { teacher_id: tid, net_minor: "3500000" },
  ]);
  await q("update teachers set active=false where id=$1", tid);
  expect(await call(finance, jan + "/calculate", {})).toEqual([]);
  await healthy();
}, 120000);

it("Wave5 assigns delayed completion revenue to the Taipei service day and retains inactive instructor work", async () => {
  await buy(student);
  const sess = await call(ops, "/admin/sessions", {
    course_id: course,
    scheduled_teacher_id: teacher,
    capacity: 1,
    starts_at: future(21) + "T02:00:00Z",
    ends_at: future(21) + "T03:00:00Z",
  });
  const booking = await call(student, "/bookings", { session_id: sess.id });
  await q(
    "update class_sessions set starts_at='2020-01-31 17:00Z',ends_at='2020-01-31 18:00Z' where id=$1",
    sess.id,
  );
  const url = "/admin/sessions/" + sess.id;
  await call(ops, url + "/attendance", {
    records: [{ booking_id: booking.id, status: "ATTENDED" }],
  });
  expect(await call(ops, url + "/complete", {})).toEqual({
    session_id: sess.id,
    status: "COMPLETED",
  });
  const path = "/admin/erp/income-statement?from=2020-02-01&to=2020-02-01";
  expect((await call(finance, path)).recognized_revenue_minor).toBe("0");
  expect(await call(finance, path + "&basis=SERVICE")).toMatchObject({
    basis: "SERVICE",
    recognized_revenue_minor: booking.value_charged_minor,
    attended_revenue_minor: booking.value_charged_minor,
  });
  await call(finance, "/admin/pay-rules", {
    teacher_id: teacher,
    rule_type: "BASE_SALARY",
    rate_minor: "12345",
    effective_from: "2020-02-01",
    effective_until: "2020-03-01",
  });
  const run = await call(finance, "/admin/payroll-runs", {
    period_start: "2020-02-01",
    period_end: "2020-03-01",
  });
  await q("update teachers set active=false where id=$1", teacher);
  try {
    expect(
      await call(finance, "/admin/payroll-runs/" + run.id + "/calculate", {}),
    ).toMatchObject([{ teacher_id: teacher, net_minor: "92345" }]);
  } finally {
    await q("update teachers set active=true where id=$1", teacher);
  }
  await healthy();
}, 120000);

it("Wave5 moves an unmatched receipt into REFUND_PAYABLE once, pays it and detects incorrect postings", async () => {
  const order = await call(student, "/orders", { plan_id: plan });
  await call(student, "/orders/" + order.id + "/cancel", {});
  const amount = "9007199254740993";
  const imported = await call(finance, "/admin/bank/import", {
    csv:
      "tx_date,amount_minor,reference\n" +
      future(0) +
      "," +
      amount +
      ",overdue",
  });
  const entry = imported.matches[0];
  const path = "/admin/bank/" + entry.id + "/unallocated-refund";
  const body = { student_id: sid, order_id: order.id, reason: "late receipt" };
  await call(ops, path, body, 403);
  await call(
    finance,
    path,
    { ...body, student_id: (await call(other, "/me")).user.student_id },
    409,
  );
  const key = randomUUID();
  const req = await call(finance, path, body, 200, key);
  expect(req).toMatchObject({
    kind: "UNALLOCATED_BANK",
    amount_minor: amount,
    points: "0",
    payment_id: null,
    card_id: null,
    bank_entry_id: entry.id,
    status: "APPROVED",
  });
  expect(await call(finance, path, body, 200, key)).toEqual(req);
  await call(finance, path, body, 409);
  expect(await call(finance, "/admin/bank/matches")).toEqual([]);
  expect(
    await one(
      "select status,unallocated_refund_request_id from bank_statement_entries where id=$1",
      entry.id,
    ),
  ).toEqual({
    status: "UNALLOCATED_REFUND",
    unallocated_refund_request_id: req.id,
  });
  await expect(
    q("update bank_statement_entries set amount_minor=1 where id=$1", entry.id),
  ).rejects.toThrow();
  await expect(
    q("delete from bank_statement_entries where id=$1", entry.id),
  ).rejects.toThrow();
  const net = async () =>
    (
      await one(
        "select sum(credit_minor-debit_minor) n from journal_lines where account='REFUND_PAYABLE'",
      )
    ).n;
  expect(await net()).toBe(amount);
  expect(await call(finance, "/admin/refunds")).toContainEqual(
    expect.objectContaining({
      id: req.id,
      original_amount_minor: amount,
      original_payment_method: "BANK",
    }),
  );
  await healthy();
  const pay = "/admin/refunds/" + req.id + "/pay";
  const data = { method: "BANK", reference: randomUUID(), reason: "returned" };
  const paid = await call(finance, pay, data);
  expect(paid.status).toBe("PAID");
  await call(finance, pay, data, 409);
  expect(
    await one(
      "select payment_id,bank_entry_id,amount_minor from refunds where id=$1",
      paid.refund_id,
    ),
  ).toEqual({
    payment_id: null,
    bank_entry_id: entry.id,
    amount_minor: amount,
  });
  expect(await net()).toBe("0");
  expect(
    await q("select id from payments where order_id=$1", order.id),
  ).toEqual([]);
  expect(
    await q(
      "select * from journal_entries where source_id in ($1,$2) order by created_at",
      req.id,
      paid.refund_id,
    ),
  ).toMatchObject([{ kind: "UNALLOCATED_BANK_IN" }, { kind: "REFUND_PAID" }]);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("alter table journal_lines disable trigger immutable");
    await client.query(
      "update journal_lines set account='CASH' where account='BANK' and entry_id in (select id from journal_entries where source_id in ($1,$2))",
      [req.id, paid.refund_id],
    );
    expect((await check(new Sql(client))).summary.ORDER_BANK).toBe(2);
  } finally {
    await client.query("rollback");
    client.release();
  }
  await healthy();
}, 120000);

it("Wave5 separates operations, finance and system access and keeps financial reauthentication", async () => {
  expect(await call(ops, "/admin/students")).toContainEqual(
    expect.objectContaining({ id: sid }),
  );
  for (const path of [
    "payroll-runs",
    "erp/trial-balance",
    "pay-rules",
    "bank/matches",
    "refunds",
    "audit-logs",
    "accounting/journals",
    "orders",
  ])
    await call(ops, "/admin/" + path, undefined, 403);
  await call(ops, "/admin/reconciliation-runs", {}, 403);
  await call(ops, "/ops/status", undefined, 403);
  await call(finance, "/admin/payroll-runs");
  await call(finance, "/admin/erp/trial-balance");
  await call(system, "/ops/status");
  await call(system, "/admin/audit-logs");
  await call(system, "/admin/erp/trial-balance", undefined, 403);
  const me = (await call(system, "/me")).user;
  const path = "/admin/users/" + me.id.toUpperCase() + "/roles";
  await call(ops, path, { roles: ["ADMIN"], reason: "denied" }, 403);
  expect(
    (
      await call(
        system,
        path,
        { roles: ["STUDENT"], reason: "remove all" },
        409,
      )
    ).message,
  ).toBe("CANNOT_REMOVE_SELF_ADMIN");
  await call(system, path, { roles: ["ADMIN"], reason: "elevate" }, 403);
  await call(
    finance,
    "/admin/users/" + me.id + "/reset-password",
    { reason: "scope" },
    403,
  );
  const order = await call(student, "/orders", { plan_id: plan });
  const confirm = "/admin/orders/" + order.id + "/confirm-payment";
  const body = { reference: randomUUID(), reason: "cash" };
  await call(ops, confirm, body, 403);
  const noPassword = {
    cookie: finance.cookie,
    "x-csrf-token": finance["x-csrf-token"],
  };
  expect((await call(noPassword, confirm, body, 403)).error).toBe("REAUTH");
  expect((await call(finance, confirm, body)).order_id).toBe(order.id);
  await healthy();
}, 90000);

it("Wave5 promotes a drop-in after withdrawal, protects full-cohort bookings and identifies low enrollment", async () => {
  await buy(student);
  await buy(other);
  const create = (days: number, drop: boolean) => {
    const start = future(days);
    return call(admin, "/admin/cohorts", {
      name: "Cohort " + days,
      course_id: course,
      scheduled_teacher_id: teacher,
      start_date: start,
      end_date: start,
      weekdays: [new Date(start).getUTCDay()],
      start_minute: 600,
      duration_minutes: 60,
      capacity: 1,
      min_students: 1,
      pricing_mode: "POINTS_ONLY",
      total_points: "100",
      allow_drop_in: drop,
    });
  };
  const open = await create(30, true);
  const id = open.cohort.id,
    session = open.created_ids[0];
  await call(student, "/cohorts/" + id + "/enroll", {});
  const wait = await call(other, "/sessions/" + session + "/waitlist", {});
  const result = await call(admin, "/admin/cohorts/" + id + "/withdraw", {
    student_id: sid,
    reason: "withdraw",
  });
  expect(result).toMatchObject({
    cancelled_sessions: 1,
    refunded_points: "100",
  });
  expect(
    await one("select status from waitlist_entries where id=$1", wait.id),
  ).toEqual({ status: "PROMOTED" });
  expect(
    await one("select booked_count from class_sessions where id=$1", session),
  ).toEqual({ booked_count: 1 });
  expect(await call(other, "/me/bookings")).toContainEqual(
    expect.objectContaining({
      session_id: session,
      status: "CONFIRMED",
      cohort_enrollment_id: null,
      points_charged: "100",
    }),
  );
  const locked = await create(35, false);
  const enrollment = await call(
    student,
    "/cohorts/" + locked.cohort.id + "/enroll",
    {},
  );
  const booking = enrollment.bookings[0];
  expect(
    (await call(student, "/bookings/" + booking.id + "/cancel", {}, 409)).error,
  ).toBe("COHORT_WITHDRAW_REQUIRED");
  expect(
    (await one("select status from bookings where id=$1", booking.id)).status,
  ).toBe("CONFIRMED");
  const review = "/admin/cohorts/under-minimum";
  expect(await call(ops, review)).toEqual([]);
  await q(
    "update cohorts set enrollment_deadline=now()-interval '1 minute' where id in ($1,$2)",
    id,
    locked.cohort.id,
  );
  expect(await call(ops, review)).toMatchObject([
    { id, enrolled_count: 0, min_students: 1 },
  ]);
  await q("update cohorts set enrollment_deadline=null where id=$1", id);
  await q(
    "update class_sessions set starts_at=now()+interval '20 hours',ends_at=now()+interval '21 hours' where id=$1",
    session,
  );
  expect(await call(ops, review)).toMatchObject([{ id }]);
  await healthy();
}, 120000);

it("Wave5 expires stale credentials only after the retention windows", async () => {
  const user = (await call(student, "/me")).user.id;
  const sessions = await q(
    `insert into auth_sessions(user_id,token_hash,csrf,expires_at)
    select $1,gen_random_uuid()::text,'old',now()-n*interval '1 day' from unnest(array[8,6]) n returning id`,
    user,
  );
  const claims = await q(
    `insert into account_claims(user_id,token_hash,expires_at)
    select $1,gen_random_uuid()::text,now()-n*interval '1 day' from unnest(array[31,29]) n returning id`,
    user,
  );
  await nightly();
  expect(
    await q(
      "select id from auth_sessions where id in ($1,$2)",
      sessions[0].id,
      sessions[1].id,
    ),
  ).toEqual([sessions[1]]);
  expect(
    await q(
      "select id from account_claims where id in ($1,$2)",
      claims[0].id,
      claims[1].id,
    ),
  ).toEqual([claims[1]]);
  expect((await call(student, "/me")).user.id).toBe(user);
}, 60000);

it("Wave5 limits writer probes and logs only sanitized route templates", async () => {
  vi.stubEnv("LOG_REQUESTS", "true");
  vi.stubEnv("HEALTH_WRITER_TOKEN", "private-health-token");
  const logged = vi.spyOn(console, "log").mockImplementation(() => {});
  const guarded = await build();
  try {
    const url = "/health/writer";
    const headers = { "x-health-token": "private-health-token" };
    expect((await guarded.inject({ url })).statusCode).toBe(403);
    expect((await guarded.inject({ url, headers })).statusCode).toBe(200);
    vi.stubEnv("RESTRICT_WRITER_HEALTH", "true");
    expect(
      (await guarded.inject({ url, headers, remoteAddress: "192.0.2.20" }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await guarded.inject({
          url,
          headers: { ...headers, "x-forwarded-for": "192.0.2.20" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await guarded.inject({ url, headers, remoteAddress: "127.0.0.1" }))
        .statusCode,
    ).toBe(200);
    await guarded.inject({
      url: "/api/v1/admin/payroll-runs?token=secret-query",
      headers: { ...student, ...headers },
    });
    const lines = logged.mock.calls.map(([s]) => String(s));
    expect(lines.map((s) => JSON.parse(s))).toContainEqual(
      expect.objectContaining({
        method: "GET",
        url: "/health/writer",
        status: 403,
        ms: expect.any(Number),
        ip: "192.0.2.20",
      }),
    );
    for (const value of [
      "secret-query",
      "private-health-token",
      pw,
      student.cookie,
      student["x-csrf-token"],
    ])
      expect(lines.join("")).not.toContain(value);
  } finally {
    await guarded.close();
    logged.mockRestore();
    vi.unstubAllEnvs();
  }
}, 60000);
