import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const url = new URL(process.env.DATABASE_URL!);
if (
  process.env.ISOLATED_TEST !== "1" ||
  url.hostname !== "127.0.0.1" ||
  url.pathname !== "/postgres"
)
  throw Error("Use the isolated dev-pg test runner");
const bootstrap = new Client({ connectionString: url.href });
await bootstrap.connect();
try {
  await bootstrap.query("create database wave14_security");
} finally {
  await bootstrap.end();
}
vi.stubEnv("DATABASE_URL", new URL("/wave14_security", url).href);
const { migrate, pool } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew, tx } = await import("../apps/api/src/core.ts");
const { check } = await import("../apps/api/src/accounting.ts");
const app = await build();
const password = "Test-local-5678";
type Headers = Record<string, string>;
let admin: Headers, teacher: Headers, student: Headers, ops: Headers;
let studentId: string, teacherId: string, courseId: string, cardId: string;
let beat: NodeJS.Timeout;
const one = async (sql: string, ...values: unknown[]) =>
  (await pool.query(sql, values)).rows[0];

async function request(
  h: Headers,
  path: string,
  payload?: object,
  status = 200,
  key: string = randomUUID(),
) {
  const response = await app.inject({
    method: payload ? "POST" : "GET",
    url: "/api/v1" + path,
    headers: { ...h, "idempotency-key": key },
    payload,
  });
  expect(response.statusCode, path + " " + response.body.slice(0, 250)).toBe(
    status,
  );
  return response;
}
async function call(h: Headers, path: string, payload?: object, status = 200) {
  return (await request(h, path, payload, status)).json();
}
async function session(h: Headers, path: string, body: object) {
  const response = await request(h, path, body);
  const data = response.json();
  const headers: Headers = {
    cookie: "sid=" + response.cookies[0].value,
    "x-csrf-token": data.csrfToken,
  };
  return { headers, data };
}
const login = async (email: string) =>
  (await session({}, "/auth/login", { email, password })).headers;
async function operator(role: string) {
  const email = role.toLowerCase() + "@wave14.test";
  await pool.query(
    `with account as (insert into users(email,password_hash)
       select $1,password_hash from users where email='student@demo.test' returning id)
     insert into user_roles(user_id,role_id) select a.id,r.id from account a,roles r where r.code=$2`,
    [email, role],
  );
  return { ...(await login(email)), "x-reauth-password": password };
}
async function schedule(minutes: number) {
  return (
    await one(
      `insert into class_sessions(course_id,scheduled_teacher_id,actual_teacher_id,starts_at,ends_at,capacity)
     values($1,$2,$2,now()+$3*interval '1 minute',now()+($3+30)*interval '1 minute',2) returning id`,
      courseId,
      teacherId,
      minutes,
    )
  ).id;
}
beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe(
    "wave14_security",
  );
  await migrate();
  const seedPath = "../scripts/seed.mjs";
  await (await import(seedPath)).seed();
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = {
    ...(await login("admin@demo.test")),
    "x-reauth-password": password,
  };
  student = await login("student@demo.test");
  teacher = await login("teacher@demo.test");
  ops = await operator("OPS_ADMIN");
  studentId = (await call(student, "/me")).user.student_id;
  teacherId = (await call(teacher, "/me")).user.teacher_id;
  courseId = (await one("select id from courses where points_cost=100")).id;
  await pool.query(
    "update students set name='王小明',health_note='private',member_no='K14' where id=$1",
    [studentId],
  );
  const plan = await one("select id from card_plans where plan_kind='GENERAL'");
  const order = await call(student, "/orders", { plan_id: plan.id });
  await call(admin, "/admin/orders/" + order.id + "/confirm-payment", {
    reference: randomUUID(),
    reason: "Wave 14",
  });
  cardId = (
    await one("select id from student_cards where student_id=$1", studentId)
  ).id;
}, 120000);
afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

it("counts frozen points and value and blocks cutover when the legacy export omits them", async () => {
  const base = "/admin/cards/" + cardId;
  await call(admin, base + "/freeze", {
    freeze_days: 14,
    reason: "test freeze",
  });
  try {
    const compare = (points: number, value: number) =>
      call(admin, "/admin/parallel/compare", {
        source: "omcean",
        points_scale: "UNITS",
        value_scale: "MINOR",
        include_reserved: true,
        csv:
          "email,remaining_points,remaining_value\nstudent@demo.test," +
          points +
          "," +
          value,
      });
    const drift = await compare(0, 0);
    expect(drift).toMatchObject({
      status: "DRIFT_DETECTED",
      cutover_ready: false,
    });
    expect(drift.cutover_grade).not.toBe("CUTOVER_VERIFIED");
    expect((await compare(2000, 800000)).status).toBe("CLEAN");
    expect(
      (await call(admin, "/admin/parallel/status")).live_summary,
    ).toMatchObject({
      frozen_cards_count: 1,
      frozen_points: "2000",
      frozen_value_minor: "800000",
    });
  } finally {
    await call(admin, base + "/unfreeze", { reason: "finish freeze" });
  }
});

it("rotates both credentials, locks standalone routes and masks scans and recent check-ins", async () => {
  const desk = await login("ops_admin@wave14.test");
  const booking = await call(student, "/bookings", {
    session_id: await schedule(20),
  });
  const { token } = await call(
    student,
    "/me/bookings/" + booking.id + "/checkin-qr",
  );
  const scan = "/admin/checkin/scan",
    base = "/admin/checkin/kiosk/";
  const key = randomUUID(),
    body = { token, kiosk: false };
  expect((await request(desk, scan, body, 200, key)).json().health_note).toBe(
    "private",
  );
  await call({ cookie: desk.cookie }, base + "enter", {}, 403);
  const { headers: kiosk, data } = await session(desk, base + "enter", {});
  expect(data.kiosk_mode).toBe(true);
  expect(kiosk["x-csrf-token"]).not.toBe(desk["x-csrf-token"]);
  await call(desk, "/me", undefined, 401);
  expect((await call(kiosk, "/me")).user).toEqual({
    id: expect.any(String),
    roles: ["KIOSK"],
    email: "",
    real_name: "自助報到站",
    nickname: "",
    display_name: "自助報到站",
    avatar_mode: "DEFAULT",
    avatar_url: null,
    line_linked: false,
    line_picture_url: null,
    kiosk_mode: true,
  });
  await call(kiosk, "/public/settings");
  for (const path of ["/admin/students", "/public/teachers", "/me/line"])
    expect((await call(kiosk, path, undefined, 403)).error).toBe(
      "KIOSK_LOCKED",
    );
  for (const path of ["/auth/login", "/me/password", base + "enter"])
    expect((await call(kiosk, path, {}, 403)).error).toBe("KIOSK_LOCKED");
  await request(kiosk, scan, body, 409, key);
  const masked = await call(kiosk, scan, body);
  expect(masked).toMatchObject({
    kiosk: true,
    student_name: "王○明",
    health_note: null,
    is_first_visit: false,
  });
  for (const field of [
    "student_id",
    "member_no",
    "real_name",
    "avatar_url",
    "nickname",
  ])
    expect(masked).not.toHaveProperty(field);
  const recent = (await call(kiosk, "/admin/checkin/today")).recent_checkins[0];
  expect(recent).toEqual({
    booking_id: booking.id,
    session_id: booking.session_id,
    room_name: null,
    course_name: expect.any(String),
    checked_at: expect.any(String),
    masked_name: "王○明",
  });
  for (const invalid of [
    { password: "wrong" },
    { email: "student@demo.test", password },
  ])
    expect((await call(kiosk, base + "exit", invalid, 403)).error).toBe(
      "INVALID_KIOSK_CREDENTIALS",
    );
  const full = await session(kiosk, base + "exit", { password });
  expect(full.data).toMatchObject({
    kiosk_mode: false,
    user: { roles: ["OPS_ADMIN"] },
  });
  await call(kiosk, "/me", undefined, 401);
  await call(full.headers, "/admin/students");
}, 30000);

it("checks live operator roles, permits a different authorized operator to exit and supports logout", async () => {
  const base = "/admin/checkin/kiosk/";
  const { headers } = await session(
    await login("admin@demo.test"),
    base + "enter",
    {},
  );
  const full = await session(headers, base + "exit", {
    email: "OPS_ADMIN@wave14.test",
    password,
  });
  expect(full.data.user.roles).toEqual(["OPS_ADMIN"]);
  const { headers: kiosk } = await session(full.headers, base + "enter", {});
  const id = full.data.user.id;
  await pool.query("delete from user_roles where user_id=$1", [id]);
  try {
    await call(kiosk, "/admin/checkin/today", undefined, 403);
    await call(kiosk, "/admin/checkin/scan", { token: "ignored" }, 403);
    await call(kiosk, "/auth/logout", {});
    await call(kiosk, "/me", undefined, 401);
  } finally {
    await pool.query(
      "insert into user_roles(user_id,role_id) select $1,id from roles where code='OPS_ADMIN'",
      [id],
    );
  }
}, 30000);

it("rejects stale completion from either role and settles once against the current digest", async () => {
  const id = await schedule(240);
  const booking = await call(student, "/bookings", { session_id: id });
  await pool.query(
    "update class_sessions set starts_at=now()-interval '2 hours',ends_at=now()-interval '1 hour' where id=$1",
    [id],
  );
  const base = "/teachers/me/sessions/" + id,
    desk = "/admin/sessions/" + id;
  const first = await request(teacher, base + "/students");
  expect(first.json()[0]).not.toHaveProperty("booking_status");
  const stale = first.headers["x-attendance-digest"];
  expect(stale).toMatch(/^[0-9a-f]{64}$/);
  await call(ops, desk + "/attendance", {
    records: [{ booking_id: booking.id, status: "ATTENDED" }],
  });
  for (const [h, path] of [
    [teacher, base],
    [ops, desk],
  ] as const)
    expect(
      (
        await call(
          h,
          path + "/complete",
          { expected_attendance_digest: stale },
          409,
        )
      ).error,
    ).toBe("ATTENDANCE_CHANGED");
  const current = (await request(ops, desk + "/students")).headers[
    "x-attendance-digest"
  ];
  expect(current).not.toBe(stale);
  await call(teacher, base + "/complete", {
    expected_attendance_digest: current,
  });
  expect(await tx(check)).toMatchObject({ result: "PASS", issues: [] });
});

it("omits financial fields from operations bookings, allocations, enrollments and withdrawals", async () => {
  const input = { session_id: await schedule(720), student_id: studentId };
  const path = "/admin/bookings";
  expect(await call(admin, path + "/preview", input)).toHaveProperty(
    "value_charged_minor",
  );
  for (const endpoint of [path + "/preview", path]) {
    const res = await call(
      ops,
      endpoint,
      endpoint === path ? { ...input, reason: "desk booking" } : input,
    );
    expect(res).not.toHaveProperty("value_charged_minor");
    expect(res.allocations).toHaveLength(1);
    expect(res.allocations[0]).not.toHaveProperty("amount_minor");
  }
  const start = new Date(Date.now() + 21 * 86400000).toISOString().slice(0, 10);
  const { cohort } = await call(ops, "/admin/cohorts", {
    course_id: courseId,
    scheduled_teacher_id: teacherId,
    name: "Wave14",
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
  const base = "/cohorts/" + cohort.id;
  await call(student, base + "/enroll", {});
  const roster = "/admin" + base + "/enrollments";
  expect((await call(admin, roster))[0]).toHaveProperty("value_charged_minor");
  expect((await call(ops, roster))[0]).not.toHaveProperty(
    "value_charged_minor",
  );
  const result = await call(ops, "/admin" + base + "/withdraw", {
    student_id: studentId,
    reason: "test withdrawal",
  });
  expect(result.refunded_points).toBe("100");
  expect(result).not.toHaveProperty("refunded_value_minor");
});

it("rejects self-promotion, stale waivers and mutation of signed text", async () => {
  const sys = await operator("SYSTEM_ADMIN");
  const id = (await call(sys, "/me")).user.id;
  await call(
    sys,
    "/admin/users/" + id + "/roles",
    {
      roles: ["SYSTEM_ADMIN", "FINANCE_ADMIN"],
      reason: "self grant",
    },
    403,
  );
  expect((await call(sys, "/me")).user.roles).toEqual(["SYSTEM_ADMIN"]);
  const old = await one("select version from waiver_templates where active");
  await call(admin, "/admin/waiver-templates", {
    title: "New version",
    content: "Updated medical waiver for registration",
  });
  const res = await call(
    {},
    "/auth/register",
    {
      email: "stale@wave14.test",
      password,
      name: "Example",
      waiver_version: old.version,
      waiver_accepted: true,
    },
    409,
  );
  expect(res.error).toBe("WAIVER_VERSION_MISMATCH");
  await expect(
    pool.query("update waiver_templates set content='tampered'"),
  ).rejects.toThrow(/immutable/);
}, 30000);

it("requires explicit proxy trust even on loopback", async () => {
  vi.stubEnv("TRUST_PROXY", "false");
  const result = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    remoteAddress: "127.0.0.1",
    headers: { "cf-connecting-ip": "198.51.100.1" },
    payload: { email: "admin@demo.test", password },
  });
  expect(result.statusCode).toBe(200);
  expect(
    (
      await one(
        "select ip from audit_logs where action='POST /auth/login' order by seq desc limit 1",
      )
    ).ip,
  ).toBe("127.0.0.1");
});
