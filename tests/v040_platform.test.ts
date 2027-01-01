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
    await client.query("create database wave6_platform");
  } finally {
    await client.end();
  }
  url.pathname = "/wave6_platform";
  process.env.DATABASE_URL = url.href;
}

// @booking/db captures DATABASE_URL at import time. Do not import any module
// using that pool until CREATE DATABASE and the URL change have both finished.
await isolateDatabase();
const { migrate, pool } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew, digest } = await import("../apps/api/src/core.ts");

const app = await build();
const pw = "Test-local-5678";
type H = Record<string, string>;
let instructor: H,
  admin: H,
  student: H,
  other: H,
  ops: H,
  finance: H,
  system: H;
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
  method: "POST" | "GET" | "PATCH" | "DELETE" = body ? "POST" : "GET",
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
async function login(name: string, password = pw): Promise<H> {
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    remoteAddress: name === "unicode" ? "192.0.2.10" : "127.0.0.1",
    payload: { email: name + "@demo.test", password },
  });
  expect(r.statusCode).toBe(200);
  return {
    cookie: "sid=" + r.cookies[0].value,
    "x-csrf-token": r.json().csrfToken,
    "x-reauth-password": password,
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
beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe("wave6_platform");
  await migrate();
  const seedModule = "../scripts/seed.mjs";
  await (await import(seedModule)).seed();
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await login("admin");
  student = await login("student");
  sid = (await call(student, "/me")).user.student_id;
  instructor = await login("teacher");
  teacher = (await call(instructor, "/me")).user.teacher_id;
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

const reason = "counter verification";
const patch = (h: H, url: string, b: object, status = 200) =>
  call(h, url, b, status, randomUUID(), "PATCH");
const remove = (h: H, url: string) =>
  call(h, url, undefined, 200, randomUUID(), "DELETE");
function noReauth(h: H): H {
  return { cookie: h.cookie, "x-csrf-token": h["x-csrf-token"] };
}
async function version(id: string) {
  return (await one("select credential_version from users where id=$1", id))
    .credential_version;
}
async function oldClaim(id: string) {
  const code = randomUUID();
  await q(
    "insert into account_claims(user_id,token_hash,expires_at) values($1,$2,now()+interval '15 minutes')",
    id,
    digest(code),
  );
  return async () => {
    await call({}, "/auth/claim/verify", { code, password: pw }, 404);
  };
}

it("limits anonymous reads to 120 and login and claim writes to 10 per minute", async () => {
  for (const path of [
    "/public/teachers",
    "/auth/login",
    "/auth/claim/verify",
  ]) {
    const read = path.startsWith("/public");
    const limit = read ? 120 : 10;
    for (let i = 1; i <= limit + 1; i++) {
      const result = await app.inject({
        url: "/api/v1" + path,
        remoteAddress: "192.0.2.21",
        method: read ? "GET" : "POST",
        payload: read ? undefined : {},
      });
      expect(result.statusCode, path + " #" + i).toBe(
        i > limit ? 429 : read ? 200 : 400,
      );
    }
  }
}, 30000);

it("T08 enforces capabilities separately from password reauthentication", async () => {
  const me = (await call(system, "/me")).user.id,
    owner = (await call(admin, "/me")).user.id;
  const target = "/admin/users/" + (await call(student, "/me")).user.id;
  await call(finance, target + "/roles", { roles: ["ADMIN"], reason }, 403);
  await call(finance, target + "/status", { status: "SUSPENDED", reason }, 403);
  await call(finance, target + "/reset-password", { reason }, 403);
  await call(
    system,
    "/admin/users/" + me + "/roles",
    { roles: ["ADMIN"], reason },
    403,
  );
  await call(
    system,
    "/admin/users/" + owner + "/roles",
    { roles: ["OPS_ADMIN"], reason },
    403,
  );
  await call(
    system,
    "/admin/users/" + owner + "/status",
    { status: "SUSPENDED", reason },
    403,
  );
  await call(
    admin,
    "/admin/users/" + owner + "/roles",
    { roles: ["OPS_ADMIN"], reason },
    409,
  );
  await call(
    noReauth(system),
    target + "/status",
    { status: "SUSPENDED", reason },
    403,
  );
  for (const resource of ["students", "teachers", "courses", "cohorts"])
    await call(finance, "/admin/" + resource);
  const simulation = {
    rule_type: "PER_SESSION",
    rate_minor: "500",
    people: 1,
    unit_points: "100",
    unit_value_minor: "200",
    duration_minutes: 60,
  };
  const path = "/admin/pay-rules/simulate";
  expect(
    await call(
      finance,
      path +
        "?" +
        new URLSearchParams(
          Object.entries(simulation).map(([k, v]) => [k, String(v)]),
        ),
    ),
  ).toEqual(await call(finance, path, simulation));
  for (const resource of [
    "payroll-runs",
    "erp/trial-balance",
    "refunds",
    "bank/matches",
    "accounting-periods",
  ])
    await call(ops, "/admin/" + resource, undefined, 403);
  await call(ops, "/admin/notifications/dispatch", {});
  await call(finance, "/admin/notifications/dispatch", {}, 403);
  await call(system, "/admin/notifications/dispatch", {});
  for (const h of [ops, system, admin, finance]) {
    const d = await call(h, "/admin/dashboard/summary");
    const money = h === admin || h === finance;
    expect("month_cash_in_minor" in d.kpis).toBe(money);
    expect("month_recognized_revenue_minor" in d.kpis).toBe(money);
    expect("pending_refunds_minor" in d.action_items).toBe(money);
  }
  const d = await call(ops, "/admin/students", {
    email: "claim@demo.test",
    name: "Claim",
    phone: "123",
    tags: ["new"],
  });
  const issue = "/admin/claims/" + d.user_id + "/issue";
  await call(noReauth(ops), issue, { reason }, 403);
  await call(ops, issue, { reason });
  await call(system, "/admin/users/" + d.user_id + "/roles", {
    roles: ["OPS_ADMIN"],
    reason,
  });
  await call(ops, issue, { reason }, 403);
  const fresh = await call(ops, "/admin/teachers", {
    email: "new@demo.test",
    name: "New",
    specialties: "Yoga",
  });
  expect(
    (await call(ops, "/admin/claims/" + fresh.user_id + "/issue", { reason }))
      .code,
  ).toBeTruthy();
}, 120000);

it("T09 changes Unicode credentials, rejects old sessions and claims on every credential transition", async () => {
  const first = await account("unicode", "OPS_ADMIN"),
    second = await login("unicode");
  const id = (await call(first, "/me")).user.id;
  let v = await version(id);
  const password = "課程測試專用密碼🔑-xyz987";
  let stale = await oldClaim(id);
  await call(first, "/me/password", {
    current_password: pw,
    new_password: password,
  });
  await stale();
  expect(await version(id)).toBe(++v);
  await call(second, "/me", undefined, 401);
  const b64 = {
    ...noReauth(first),
    "x-reauth-password-b64": Buffer.from(password).toString("base64"),
  };
  const d = await call(first, "/admin/students", {
    email: "learn@demo.test",
    name: "學員",
  });
  const res = await call(b64, "/admin/claims/" + d.user_id + "/issue", {
    reason,
  });
  expect(res.code).toBeTruthy();
  const url = "/admin/users/" + id;
  stale = await oldClaim(id);
  await call(system, url + "/roles", { roles: ["FINANCE_ADMIN"], reason });
  await stale();
  await call(first, "/me", undefined, 401);
  expect(await version(id)).toBe(++v);
  const third = await login("unicode", password);
  stale = await oldClaim(id);
  await call(system, url + "/status", { status: "SUSPENDED", reason });
  await stale();
  await call(third, "/me", undefined, 401);
  expect(await version(id)).toBe(++v);
  await call(system, url + "/status", { status: "ACTIVE", reason });
  expect(await version(id)).toBe(++v);
  const fourth = await login("unicode", password);
  stale = await oldClaim(id);
  const { code } = await call(system, url + "/reset-password", { reason });
  await stale();
  await call(fourth, "/me", undefined, 401);
  expect(await version(id)).toBe(++v);
  stale = await oldClaim(id);
  await call({}, "/auth/claim/verify", { code, password: pw });
  await stale();
  expect(await version(id)).toBe(++v);
  await login("unicode");
}, 120000);

it("T09 refuses a login whose password verification raced with credential revocation", async () => {
  // Hold the user lock until login has finished scrypt and is waiting to issue a session.
  const client = await pool.connect();
  const uid = (
    await one(
      "insert into users(email,password_hash) select 'race@demo.test',password_hash from users where email='student@demo.test' returning id",
    )
  ).id;
  try {
    await client.query("begin");
    const { pid } = (
      await client.query(
        "select pg_backend_pid() pid from users where id=$1 for update",
        [uid],
      )
    ).rows[0];
    const loginResult = app
      .inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "race@demo.test", password: pw },
      })
      .then((r) => r);
    await vi.waitFor(
      async () => {
        expect(
          await one(
            `select 1 from pg_stat_activity where datname=current_database()
       and $1=any(pg_blocking_pids(pid)) and query like '%credential_version%'`,
            pid,
          ),
        ).toBeDefined();
      },
      { timeout: 20000, interval: 50 },
    );
    await client.query(
      "update users set credential_version=credential_version+1 where id=$1",
      [uid],
    );
    await client.query("commit");
    expect((await loginResult).statusCode).toBe(401);
    expect(
      await q("select id from auth_sessions where user_id=$1", uid),
    ).toEqual([]);
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}, 30000);

it("T11 explicit AUTO_RECLAIM_LEASE=false overrides embedded and isolated flags", async () => {
  try {
    vi.stubEnv("EMBEDDED_LOCAL", "1");
    vi.stubEnv("AUTO_RECLAIM_LEASE", "false");
    await q(
      "update write_leases set lease_until=now()-interval '5 seconds' where scope='business'",
    );
    expect((await renew()).rowCount).toBe(0);
    expect(
      (
        await one(
          "select lease_until<now() expired from write_leases where scope='business'",
        )
      ).expired,
    ).toBe(true);
    vi.stubEnv("AUTO_RECLAIM_LEASE", undefined);
    vi.stubEnv("ISOLATED_TEST", "0");
    vi.stubEnv("LOCAL_DEMO", "0");
    vi.stubEnv("NODE_ENV", "production");
    expect((await renew()).rowCount).toBe(0);
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("EMBEDDED_LOCAL", "0");
    expect((await renew()).rowCount).toBe(0);
    vi.stubEnv("EMBEDDED_LOCAL", "1");
    expect((await renew()).rowCount).toBe(1);
  } finally {
    vi.unstubAllEnvs();
    await renew();
  }
});

function schedule(days: number) {
  return {
    course_id: course,
    scheduled_teacher_id: teacher,
    capacity: 1,
    starts_at: future(days) + "T02:00:00Z",
    ends_at: future(days) + "T03:00:00Z",
  };
}
async function checkout(student_id: string) {
  const body = { student_id, plan_id: plan, reference: randomUUID(), reason };
  const path = "/admin/orders/cash-checkout";
  await call(ops, path, body, 403);
  await call(noReauth(finance), path, body, 403);
  const result = await call(finance, path, body);
  expect(result.card_id).toBeTruthy();
  const count = async () => (await one("select count(*) n from orders")).n;
  const before = await count();
  await call(finance, path, body, 409);
  expect(await count()).toBe(before);
  return result;
}
it("counter checkout, waitlist promotion, teacher attendance correction and CRM preserve privacy and balanced books", async () => {
  const otherId = (await call(other, "/me")).user.student_id;
  const path = "/admin/students/" + otherId;
  await patch(ops, path, {
    phone: "123",
    member_no: "MB01",
    admin_note: "internal-only",
    health_note: "knee",
    tags: ["member"],
  });
  await patch(ops, path, { phone: "" });
  expect(await call(other, "/me/profile")).toMatchObject({
    phone: null,
    health_note: "knee",
  });
  await patch(ops, path, { phone: null });
  await patch(other, "/me/profile", { admin_note: "bad" }, 400);
  await patch(other, "/me/profile", { member_no: "bad" }, 400);
  const mine = await patch(other, "/me/profile", {
    health_note: "shoulder",
    birth_date: "1990-01-02",
    emergency_contact_name: "Family",
    emergency_contact_phone: "321",
  });
  expect(mine).not.toHaveProperty("admin_note");
  const dep = await call(ops, path + "/dependents", {
    name: "Dependent",
    relationship: "child",
    notes: "private",
  });
  await patch(ops, "/admin/teachers/" + teacher, { specialties: "Pilates" });
  await call(instructor, "/teachers/me/availability");
  await call(instructor, "/teachers/me/time-offs");
  const input = { student_id: sid, plan_id: plan };
  const quote = await call(ops, "/admin/orders/preview", input);
  const order = await call(ops, "/admin/orders", { ...input, reason });
  expect(order).toMatchObject({
    status: "PENDING_PAYMENT",
    total_minor: quote.total_minor,
    twqr: expect.any(String),
  });
  expect(await call(finance, "/admin/orders")).toContainEqual(
    expect.objectContaining({
      id: order.id,
      student_name: expect.any(String),
      student_email: "student@demo.test",
    }),
  );
  await checkout(sid);
  await checkout(otherId);
  const a = await call(ops, "/admin/sessions", schedule(25));
  const b = { student_id: sid, session_id: a.id };
  expect(await call(ops, "/admin/bookings/preview", b)).toMatchObject({
    points_charged: "100",
  });
  const booking = await call(ops, "/admin/bookings", { ...b, reason });
  const base = "/admin/sessions/" + a.id;
  const wait = base + "/waitlist";
  const w = await call(ops, wait, { student_id: otherId, reason });
  expect(await call(ops, wait)).toContainEqual(
    expect.objectContaining({
      id: w.id,
      status: "WAITING",
      email: "waitlist@demo.test",
    }),
  );
  await remove(ops, "/admin/waitlist/" + w.id);
  const w2 = await call(ops, wait, { student_id: otherId, reason });
  const cancel = "/admin/bookings/" + booking.id + "/cancel";
  await call(ops, cancel, { reason, waive_late_fee: true }, 403);
  await call(noReauth(admin), cancel, { reason, waive_late_fee: true }, 403);
  await call(ops, cancel, { reason });
  expect(await call(ops, wait)).toContainEqual(
    expect.objectContaining({ id: w2.id, status: "PROMOTED" }),
  );
  const [promoted] = await call(other, "/me/bookings");
  expect(promoted).toMatchObject({
    status: "CONFIRMED",
    teacher_name: expect.any(String),
  });
  const crm = await call(ops, path + "/profile");
  expect(crm.student).toMatchObject({
    member_no: "MB01",
    admin_note: "internal-only",
  });
  expect(crm.dependents).toMatchObject([{ id: dep.id }]);
  expect(crm.points_summary.reserved_points).toBe("100");
  expect(crm.orders[0]).not.toHaveProperty("total_minor");
  expect(crm.cards[0]).not.toHaveProperty("paid_amount_minor");
  const fin = await call(finance, path + "/profile");
  expect(fin.orders[0].total_minor).toBe("800000");
  expect(fin.student).not.toHaveProperty("health_note");
  expect(fin.student).not.toHaveProperty("admin_note");
  await remove(ops, "/admin/dependents/" + dep.id);
  const url = "/teachers/me/sessions/" + a.id;
  for (const roster of [
    await call(instructor, url + "/students"),
    await call(ops, base + "/students"),
  ]) {
    expect(roster[0]).toMatchObject({
      member_no: "MB01",
      health_note: "shoulder",
      is_first_visit: true,
      is_first_with_teacher: true,
    });
    expect(roster[0]).not.toHaveProperty("admin_note");
  }
  await q(
    "update class_sessions set starts_at=now()-interval '2 hours',ends_at=now()-interval '1 hour' where id=$1",
    a.id,
  );
  const mark = (status: string) => ({
    records: [{ booking_id: promoted.id, status }],
  });
  await call(ops, base + "/attendance", mark("NO_SHOW"));
  await call(instructor, url + "/attendance", mark("ATTENDED"));
  await call(instructor, url + "/complete", {});
  expect(
    (await one("select status from bookings where id=$1", promoted.id)).status,
  ).toBe("ATTENDED");
  await expect(
    q(
      "update attendance_records set status='NO_SHOW' where booking_id=$1",
      promoted.id,
    ),
  ).rejects.toThrow(/append only/);
  const late = await call(ops, "/admin/sessions", {
    ...schedule(12),
    cancel_hours: 720,
  });
  const reserved = await call(ops, "/admin/bookings", {
    student_id: sid,
    session_id: late.id,
    reason,
  });
  expect(
    (
      await call(finance, "/admin/bookings/" + reserved.id + "/cancel", {
        reason,
        waive_late_fee: true,
      })
    ).status,
  ).toBe("CANCELLED");
  await healthy();
}, 120000);

it("public projections exclude PII and cancellations release unpaid holds and flag transfers without fulfilling them", async () => {
  const start = future(32);
  const { cohort } = await call(ops, "/admin/cohorts", {
    course_id: course,
    scheduled_teacher_id: teacher,
    name: "Spring",
    capacity: 3,
    start_date: start,
    end_date: start,
    weekdays: [new Date(start).getUTCDay()],
    start_minute: 600,
    duration_minutes: 60,
    pricing_mode: "HYBRID",
    total_points: "100",
    direct_price_minor: "20000",
  });
  const special = await call(ops, "/admin/special-classes", {
    ...schedule(31),
    capacity: 3,
    special_title: "Open class",
    pricing_mode: "HYBRID",
    direct_price_minor: "20000",
  });
  await call(finance, "/admin/coupons", {
    code: "WAVE6",
    name: "Trial",
    discount_type: "FIXED_AMOUNT",
    discount_minor: "1000",
  });
  const unpaid = await call(
    student,
    "/special-classes/" + special.id + "/order",
    { coupon_code: "WAVE6" },
  );
  const review = await call(
    other,
    "/special-classes/" + special.id + "/order",
    {},
  );
  await call(other, "/orders/" + review.id + "/payment-proof", {
    last5: "12345",
    transfer_at: new Date().toISOString(),
  });
  const pending = await call(student, "/cohorts/" + cohort.id + "/order", {});
  for (const path of [
    "sessions",
    "teachers",
    "card-plans",
    "cohorts",
    "special-classes",
  ]) {
    const rows = await call({}, "/public/" + path);
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(
      /email|phone|admin_note|health_note|member_no|user_id|student_id|created_by|password|cancel_reason|direct_plan_id/,
    );
    if (path === "teachers")
      expect(Object.keys(rows[0]).sort()).toEqual([
        "avatar_url",
        "id",
        "name",
        "nickname",
        "specialties",
      ]);
    if (path === "card-plans")
      expect(rows).toMatchObject([{ id: plan, plan_kind: "GENERAL" }]);
    if (path === "sessions")
      expect(rows).toContainEqual(
        expect.objectContaining({
          id: special.id,
          active_holds: 2,
          remaining_seats: 1,
          teacher_name: expect.any(String),
          category: expect.any(String),
        }),
      );
  }
  for (const h of [student, ops]) {
    const sessions = await call(
      h,
      h === student ? "/sessions" : "/admin/sessions",
    );
    expect(sessions).toContainEqual(
      expect.objectContaining({
        id: special.id,
        teacher_name: expect.any(String),
        course_type: "GROUP",
        teacher_specialties: expect.any(String),
      }),
    );
  }
  expect(
    await call(ops, "/admin/sessions/" + special.id + "/cancel", { reason }),
  ).toMatchObject({ cancelled_orders: 1, flagged_review_orders: 1 });
  expect(
    await call(ops, "/admin/cohorts/" + cohort.id + "/cancel", { reason }),
  ).toMatchObject({ cancelled_orders: 1, flagged_review_orders: 0 });
  expect(
    await one(
      "select status,needs_refund_review from orders where id=$1",
      review.id,
    ),
  ).toEqual({ status: "PENDING_REVIEW", needs_refund_review: true });
  expect(
    await one("select id from coupon_releases where order_id=$1", unpaid.id),
  ).toBeTruthy();
  expect(
    await one("select status from orders where id=$1", pending.id),
  ).toEqual({ status: "CANCELLED" });
  expect(
    await q(
      "select id from order_seat_holds where status='ACTIVE' and order_id=any($1::uuid[])",
      [unpaid.id, pending.id, review.id],
    ),
  ).toHaveLength(0);
  expect(
    (await call(admin, "/admin/dashboard/summary")).action_items
      .needs_refund_review_orders,
  ).toBe(1);
  await healthy();
}, 120000);

it("scans scheduled announcements once per LINE recipient and respects audience", async () => {
  await q(
    "insert into external_identities(user_id,provider,provider_subject) select id,'LINE',email from users where email in ('student@demo.test','teacher@demo.test')",
  );
  const message = {
    title: "Notice",
    body: "Remember",
    broadcast_line: true,
    audience: "STUDENTS",
  };
  const immediate = await call(ops, "/admin/announcements", message);
  expect(immediate.queued_notifications).toBe(1);
  expect(immediate.announcement.broadcast_sent_at).toBeTruthy();
  const deferred = await call(ops, "/admin/announcements", {
    ...message,
    starts_at: new Date(Date.now() + 3600000).toISOString(),
  });
  const id = deferred.announcement.id;
  expect(deferred.broadcast_deferred).toBe(true);
  expect(deferred.announcement.broadcast_sent_at).toBeNull();
  const scan = async () =>
    (await call(ops, "/admin/notifications/dispatch", {})).scanned
      .announcements;
  expect(await scan()).toBe(0);
  await q(
    "update announcements set starts_at=now()-interval '1 hour' where id=$1",
    id,
  );
  expect(await scan()).toBe(1);
  expect(await scan()).toBe(0);
  expect(
    await q(
      "select u.email from notification_outbox n join users u on u.id=n.user_id where payload->'meta'->>'announcement_id'=$1",
      id,
    ),
  ).toEqual([{ email: "student@demo.test" }]);
  expect(
    (await one("select broadcast_sent_at from announcements where id=$1", id))
      .broadcast_sent_at,
  ).toBeTruthy();
  expect((await call(student, "/me/profile")).line_linked).toBe(true);
}, 90000);
