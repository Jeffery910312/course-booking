import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

if (process.env.ISOLATED_TEST !== "1")
  throw Error("Use the isolated dev-pg test runner");
const url = new URL(process.env.DATABASE_URL!);
if (url.hostname !== "127.0.0.1" || url.pathname !== "/postgres")
  throw Error("Expected temporary PG");
const bootstrap = new Client({ connectionString: url.href });
await bootstrap.connect();
try {
  await bootstrap.query("create database wave12_booking_window");
} finally {
  await bootstrap.end();
}
vi.stubEnv("DATABASE_URL", new URL("/wave12_booking_window", url).href);

const { pool, migrate } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew } = await import("../apps/api/src/core.ts");
const app = await build();
const password = "Test-local-5678";
const minute = 60000;
const day = 24 * 60 * minute;
const later = (ms: number) => new Date(Date.now() + ms);
const taipeiDate = (instant: Date) =>
  new Date(instant.getTime() + 8 * 60 * minute).toISOString().slice(0, 10);
type Headers = Record<string, string>;
let admin: Headers, student: Headers;
let teacherId: string, studentId: string, groupId: string;
let heartbeat: NodeJS.Timeout;

async function one(sql: string, ...params: unknown[]) {
  return (await pool.query(sql, params)).rows[0];
}
async function call(
  headers: Headers,
  path: string,
  payload?: object,
  status = 200,
) {
  const response = await app.inject({
    method: payload ? "POST" : "GET",
    url: "/api/v1" + path,
    payload,
    headers: { ...headers, "idempotency-key": randomUUID() },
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

beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe(
    "wave12_booking_window",
  );
  await migrate();
  const seedPath = "../scripts/seed.mjs";
  await (await import(seedPath)).seed();
  await renew();
  heartbeat = setInterval(() => void renew(), 9000);
  admin = await login("admin@demo.test");
  student = await login("student@demo.test");
  studentId = (await call(student, "/me")).user.student_id;
  teacherId = (
    await one(
      "select t.id from teachers t join users u on u.id=t.user_id where u.email='teacher@demo.test'",
    )
  ).id;
  groupId = (
    await one("select id from courses where type='GROUP' and points_cost=100")
  ).id;
  const plan = await one("select id from card_plans where plan_kind='GENERAL'");
  const order = await call(student, "/orders", { plan_id: plan.id });
  await call(admin, "/admin/orders/" + order.id + "/confirm-payment", {
    reference: randomUUID(),
    reason: "Booking window test purchase",
  });
}, 120000);

afterAll(async () => {
  clearInterval(heartbeat);
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

// Insert policy fixtures directly so these execution tests can run independently
// of the catalog API's parallel rollout.
async function groupSession(
  starts: Date,
  mode: string,
  days: number | null,
  openMinute: number | null,
  close: number,
  fixed: Date | null = null,
) {
  return one(
    `insert into class_sessions(course_id,scheduled_teacher_id,actual_teacher_id,starts_at,ends_at,
    capacity,booking_open_mode,booking_open_days_before,booking_open_minute,booking_close_minutes_before,booking_open_at)
    values($1,$2,$2,$3,$4,2,$5,$6,$7,$8,$9) returning *`,
    groupId,
    teacherId,
    starts,
    new Date(starts.getTime() + 30 * minute),
    mode,
    days,
    openMinute,
    close,
    fixed,
  );
}
async function expectWindowError(id: string, code: string) {
  for (const path of ["/bookings/preview", "/bookings"]) {
    expect((await call(student, path, { session_id: id }, 409)).error).toBe(
      code,
    );
  }
  expect(
    (await call(student, "/sessions/" + id + "/waitlist", {}, 409)).error,
  ).toBe(code);
}
async function counterBooking(session_id: string) {
  const body = { student_id: studentId, session_id };
  expect(await call(admin, "/admin/bookings/preview", body)).toMatchObject(
    body,
  );
  expect(
    await call(admin, "/admin/bookings", {
      ...body,
      reason: "Counter override",
    }),
  ).toMatchObject({ ...body, status: "CONFIRMED" });
}

it("blocks self-service before the Taipei open day but permits desk bookings", async () => {
  const session = await groupSession(later(10 * day), "DAYS_BEFORE", 7, 720, 0);
  await expectWindowError(session.id, "BOOKING_NOT_OPEN_YET");
  await counterBooking(session.id);
});

it("opens a fixed-time session when its opening timestamp has passed and preserves accounting", async () => {
  const session = await groupSession(
    later(2 * day),
    "FIXED_TIME",
    null,
    null,
    30,
    later(day),
  );
  await expectWindowError(session.id, "BOOKING_NOT_OPEN_YET");
  await pool.query(
    "update class_sessions set booking_open_at=now()-interval '1 minute' where id=$1",
    [session.id],
  );
  const balance = () =>
    one(
      "select sum(balance_points)::text points from student_cards where student_id=$1",
      studentId,
    );
  const before = BigInt((await balance()).points);
  const booked = await call(student, "/bookings", { session_id: session.id });
  expect(booked).toMatchObject({ status: "CONFIRMED", points_charged: "100" });
  expect(BigInt((await balance()).points)).toBe(before - 100n);
  const health = await call(admin, "/admin/reconciliation-runs", {});
  expect(health.result).toBe("PASS");
  expect(Object.keys(health.summary)).toHaveLength(6);
});

it("enforces the pre-class cutoff on self-service while the desk can still book", async () => {
  const session = await groupSession(
    later(20 * minute),
    "IMMEDIATE",
    null,
    null,
    30,
  );
  await expectWindowError(session.id, "BOOKING_CLOSED");
  await counterBooking(session.id);
});

it("inherits or overrides the series policy and computes a window for every local date", async () => {
  await pool.query(
    `update courses set booking_open_mode='DAYS_BEFORE',booking_open_days_before=7,
    booking_open_minute=720,booking_close_minutes_before=30 where id=$1`,
    [groupId],
  );
  const start = taipeiDate(later(30 * day));
  const end = taipeiDate(later(31 * day));
  const form = {
    course_id: groupId,
    scheduled_teacher_id: teacherId,
    capacity: 2,
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    start_minute: 900,
    duration_minutes: 60,
    start_date: start,
    end_date: end,
    conflict_policy: "FAIL",
  };
  const inherited = await call(admin, "/admin/session-series", form);
  expect(inherited.series).toMatchObject({
    booking_open_mode: "DAYS_BEFORE",
    booking_open_days_before: 7,
    booking_open_minute: 720,
    booking_close_minutes_before: 30,
  });
  expect(
    (
      await call(
        admin,
        "/admin/session-series",
        { ...form, booking_open_days_before: null },
        400,
      )
    ).error,
  ).toBe("INVALID");
  const overridden = await call(admin, "/admin/session-series", {
    ...form,
    start_minute: 1020,
    booking_open_mode: "IMMEDIATE",
    booking_close_minutes_before: 45,
  });
  expect(overridden.series).toMatchObject({
    booking_open_mode: "IMMEDIATE",
    booking_open_days_before: null,
    booking_open_minute: null,
    booking_close_minutes_before: 45,
  });
  for (const [series, starts, cutoff, daysBefore] of [
    [inherited, "15:00", 30, 7],
    [overridden, "17:00", 45, null],
  ] as const) {
    const { rows } = await pool.query(
      "select booking_open_at,booking_close_at from class_sessions where id=any($1::uuid[]) order by starts_at",
      [series.created_ids],
    );
    expect(rows).toHaveLength(2);
    for (const [index, date] of [start, end].entries()) {
      expect(rows[index].booking_open_at?.getTime() ?? null).toBe(
        daysBefore === null
          ? null
          : Date.parse(date + "T12:00:00+08:00") - daysBefore * day,
      );
      expect(rows[index].booking_close_at.getTime()).toBe(
        Date.parse(date + "T" + starts + ":00+08:00") - cutoff * minute,
      );
    }
  }
});

it("filters private slots and rolls back rejected bookings without creating sessions", async () => {
  const { id: course_id } =
    await one(`insert into courses(name,category,type,duration_minutes,capacity,points_cost,
    booking_open_mode,booking_open_days_before,booking_close_minutes_before)
    values('Private window','Studio','ONE_ON_ONE',30,1,100,'DAYS_BEFORE',7,120) returning id`);
  const teacher_id = (
    await one(
      "select id from teachers where id<>$1 and active limit 1",
      teacherId,
    )
  ).id;
  await call(admin, "/admin/teacher-courses", { teacher_id, course_id });
  await pool.query(
    `insert into teacher_availability(teacher_id,weekday,start_minute,end_minute)
    select $1,d,0,1440 from generate_series(0,6) d`,
    [teacher_id],
  );
  const near = new Date(
    Math.ceil(later(60 * minute).getTime() / (30 * minute)) * 30 * minute,
  );
  const far = new Date(near.getTime() + 14 * day);
  const allowed = new Date(near.getTime() + 3 * day);
  const query = (starts: Date) =>
    "?course_id=" +
    course_id +
    "&teacher_id=" +
    teacher_id +
    "&date=" +
    taipeiDate(starts);
  const book = (starts: Date, status: number) =>
    call(
      student,
      "/appointments/book",
      { course_id, teacher_id, starts_at: starts.toISOString() },
      status,
    );
  const count = async () =>
    (
      await one(
        "select count(*)::int n from class_sessions where course_id=$1",
        course_id,
      )
    ).n;
  const nearSlots = (await call({}, "/public/appointments/slots" + query(near)))
    .slots;
  expect(
    nearSlots.map((slot: { starts_at: string }) => Date.parse(slot.starts_at)),
  ).not.toContain(near.getTime());
  expect(
    (await call(student, "/appointments/slots" + query(far))).slots,
  ).toEqual([]);
  expect((await book(near, 409)).error).toBe("BOOKING_CLOSED");
  expect((await book(far, 409)).error).toBe("BOOKING_NOT_OPEN_YET");
  expect(await count()).toBe(0);
  const booked = await book(allowed, 200);
  expect(booked.booking.status).toBe("CONFIRMED");
  expect(booked.session).toMatchObject({
    booking_open_mode: "DAYS_BEFORE",
    booking_open_days_before: 7,
    booking_close_minutes_before: 120,
    booking_close_at: new Date(allowed.getTime() - 120 * minute).toISOString(),
  });
  expect(await count()).toBe(1);
});
