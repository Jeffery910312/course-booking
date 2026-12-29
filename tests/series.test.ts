import { beforeAll, afterAll, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { pool } from "@booking/db";
import { build } from "../apps/api/src/server.ts";
import { renew } from "../apps/api/src/core.ts";

if (process.env.ISOLATED_TEST !== "1") throw Error("Use npm.cmd test");

const app = await build(),
  pw = "Test-local-5678";
type H = Record<string, string>;
let admin: H,
  t1: H,
  t2: H,
  tid: string,
  sub: string,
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
  expect(res.statusCode, path + " " + res.body.slice(0, 240)).toBe(status);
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

async function login(name: string) {
  return loginEmail(name + "@demo.test", name === "admin");
}

const TAIPEI_OFFSET_MS = 8 * 3600000;
const DAY_MS = 86400000;

function taipeiDateStr(offsetDays: number) {
  return new Date(Date.now() + TAIPEI_OFFSET_MS + offsetDays * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function taipeiWeekday(dateStr: string) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function taipeiIso(dateStr: string, minute: number) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(
    Date.UTC(y, m - 1, d) - TAIPEI_OFFSET_MS + minute * 60000,
  ).toISOString();
}

function addDays(dateStr: string, days: number) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

const health = async () => {
  const r = await call(admin, "/admin/reconciliation-runs", {});
  expect(r.issues).toEqual([]);
  expect(r.result).toBe("PASS");
  expect(Object.keys(r.summary)).toHaveLength(6);
};

beforeAll(async () => {
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await login("admin");
  t1 = await login("teacher");
  t2 = await login("teacher2");
  tid = (await call(t1, "/me")).user.teacher_id;
  sub = (await call(t2, "/me")).user.teacher_id;
}, 60000);

afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
});

it("previews conflicts (TIME_OFF & ROOM_CONFLICT), creates series with SKIP and auto_cancel_at, and cancels future with full refund + 6-rule health", async () => {
  const course = await call(admin, "/admin/courses", {
    name: "Recurring Yoga " + randomUUID().slice(0, 6),
    category: "Yoga",
    type: "GROUP",
    duration_minutes: 60,
    capacity: 6,
    points_cost: "100",
    min_attendees: 2,
    auto_cancel_mode: "FIXED_TIME",
    auto_cancel_days_before: 1,
    auto_cancel_minute: 1200, // 20:00 Taipei the day before
  });
  const room = await call(admin, "/admin/rooms", {
    name: "Studio R-" + randomUUID().slice(0, 6),
    capacity: 6,
  });

  // Pick 4 consecutive occurrences of the same weekday starting 14 days out.
  const d1 = taipeiDateStr(14);
  const d2 = addDays(d1, 7);
  const d3 = addDays(d1, 14);
  const d4 = addDays(d1, 21);
  const wd = taipeiWeekday(d1);
  const startMinute = 600; // 10:00 Taipei -> 02:00 UTC

  // d2: teacher time-off overlapping 10:00-11:00 Taipei
  await call(admin, "/admin/time-offs", {
    teacher_id: tid,
    starts_at: taipeiIso(d2, 570),
    ends_at: taipeiIso(d2, 690),
    reason: "Personal leave",
  });

  // d3: another teacher occupies the same room at 10:00-11:00 Taipei
  await call(admin, "/admin/sessions", {
    course_id: course.id,
    scheduled_teacher_id: sub,
    room_id: room.id,
    starts_at: taipeiIso(d3, startMinute),
    ends_at: taipeiIso(d3, startMinute + 60),
    capacity: 4,
  });

  const payload = {
    course_id: course.id,
    scheduled_teacher_id: tid,
    room_id: room.id,
    capacity: 5,
    points_cost_override: "100",
    cancel_hours: 12,
    weekdays: [wd],
    start_minute: startMinute,
    duration_minutes: 60,
    start_date: d1,
    end_date: d4,
  };

  // Preview catches TIME_OFF and ROOM_CONFLICT without writing rows
  const preview = await call(admin, "/admin/session-series/preview", payload);
  expect(preview.total_candidates).toBe(4);
  expect(preview.valid).toEqual([
    {
      date: d1,
      starts_at: taipeiIso(d1, startMinute),
      ends_at: taipeiIso(d1, startMinute + 60),
    },
    {
      date: d4,
      starts_at: taipeiIso(d4, startMinute),
      ends_at: taipeiIso(d4, startMinute + 60),
    },
  ]);
  expect(preview.conflicts).toEqual([
    {
      date: d2,
      starts_at: taipeiIso(d2, startMinute),
      ends_at: taipeiIso(d2, startMinute + 60),
      reason: "TIME_OFF",
    },
    {
      date: d3,
      starts_at: taipeiIso(d3, startMinute),
      ends_at: taipeiIso(d3, startMinute + 60),
      reason: "ROOM_CONFLICT",
    },
  ]);

  // > 60 candidates rejected with 400 INVALID
  const tooMany = await call(
    admin,
    "/admin/session-series/preview",
    {
      ...payload,
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      end_date: addDays(d1, 61),
    },
    randomUUID(),
    400,
  );
  expect(tooMany.error).toBe("INVALID");

  // conflict_policy = FAIL rejects with 409 CONFLICT
  const failRes = await call(
    admin,
    "/admin/session-series",
    { ...payload, conflict_policy: "FAIL" },
    randomUUID(),
    409,
  );
  expect(failRes.error).toBe("CONFLICT");

  // conflict_policy = SKIP creates the 2 valid sessions and inherits auto_cancel_at
  const created = await call(admin, "/admin/session-series", {
    ...payload,
    conflict_policy: "SKIP",
  });
  expect(created.created_count).toBe(2);
  expect(created.created_ids).toHaveLength(2);
  expect(created.skipped).toEqual([
    { date: d2, reason: "TIME_OFF" },
    { date: d3, reason: "ROOM_CONFLICT" },
  ]);

  const rows = await q(
    "select * from class_sessions where series_id=$1 order by starts_at",
    created.series.id,
  );
  expect(rows).toHaveLength(2);
  expect(rows[0].min_attendees).toBe(2);
  expect(rows[0].auto_cancel_mode).toBe("FIXED_TIME");
  expect(rows[0].auto_cancel_at.toISOString()).toBe(
    taipeiIso(addDays(d1, -1), 1200),
  );
  expect(rows[1].auto_cancel_at.toISOString()).toBe(
    taipeiIso(addDays(d4, -1), 1200),
  );

  // List endpoint returns joined names and session counts
  const list = await call(admin, "/admin/session-series");
  const item = list.find((x: any) => x.id === created.series.id);
  expect(item).toBeTruthy();
  expect(item.course_name).toBe(course.name);
  expect(item.room_name).toBe(room.name);
  expect(item.teacher_name).toBeTruthy();
  expect(item.total_sessions).toBe(2);
  expect(item.active_sessions).toBe(2);
  expect(item.active).toBe(true);

  // Create a fresh student so card balance assertions are isolated from seeded cards
  const stuEmail = "series-stu-" + randomUUID().slice(0, 8) + "@example.test";
  const stu = await call(admin, "/admin/students", {
    email: stuEmail,
    name: "Series Student",
  });
  const { code } = await call(admin, `/admin/claims/${stu.user_id}/issue`, {
    reason: "series test",
  });
  await call({}, "/auth/claim/verify", { code, password: pw });
  const freshStudent = await loginEmail(stuEmail);

  // Student purchases a card and books the first session of the series
  const plan = await call(admin, "/admin/card-plans", {
    name: "Series Plan",
    grant_points: "300",
    price_minor: "10000",
    activation_mode: "ON_PURCHASE",
    valid_days: 90,
  });
  const order = await call(freshStudent, "/orders", { plan_id: plan.id });
  const { card_id } = await call(
    admin,
    "/admin/orders/" + order.id + "/confirm-payment",
    { reference: randomUUID(), reason: "cash" },
  );

  const booking = await call(freshStudent, "/bookings", {
    session_id: created.created_ids[0],
  });
  expect(booking.status).toBe("CONFIRMED");
  const cardBefore = await one(
    "select balance_points,reserved_points,available_value_minor,reserved_value_minor from student_cards where id=$1",
    card_id,
  );
  expect(cardBefore.balance_points).toBe("200");
  expect(cardBefore.reserved_points).toBe("100");

  // cancel-future requires FINANCE reauth password
  const { "x-reauth-password": _, ...adminNoReauth } = admin;
  await call(
    adminNoReauth,
    `/admin/session-series/${created.series.id}/cancel-future`,
    { reason: "Schedule discontinued" },
    randomUUID(),
    403,
  );

  // FINANCE cancel-future deactivates series, cancels both sessions, refunds student in full
  const cancelled = await call(
    admin,
    `/admin/session-series/${created.series.id}/cancel-future`,
    { reason: "Schedule discontinued" },
  );
  expect(cancelled.series_id).toBe(created.series.id);
  expect(cancelled.cancelled_count).toBe(2);
  expect(cancelled.cancelled_ids).toEqual(created.created_ids);

  const seriesRow = await one(
    "select active from session_series where id=$1",
    created.series.id,
  );
  expect(seriesRow.active).toBe(false);

  const bookingAfter = await one(
    "select status from bookings where id=$1",
    booking.id,
  );
  expect(bookingAfter.status).toBe("CANCELLED");

  const cardAfter = await one(
    "select balance_points,reserved_points,available_value_minor,reserved_value_minor from student_cards where id=$1",
    card_id,
  );
  expect(cardAfter.balance_points).toBe("300");
  expect(cardAfter.reserved_points).toBe("0");
  expect(cardAfter.available_value_minor).toBe("10000");
  expect(cardAfter.reserved_value_minor).toBe("0");

  const listAfter = await call(admin, "/admin/session-series");
  const itemAfter = listAfter.find((x: any) => x.id === created.series.id);
  expect(itemAfter.active).toBe(false);
  expect(itemAfter.total_sessions).toBe(2);
  expect(itemAfter.active_sessions).toBe(0);

  await health();
}, 30000);

it("detects PAST_SESSION, UNAVAILABLE, TEACHER_CONFLICT and rejects 0-valid series with 409", async () => {
  const course = await call(admin, "/admin/courses", {
    name: "Private Piano " + randomUUID().slice(0, 6),
    category: "Music",
    type: "ONE_ON_ONE",
    duration_minutes: 60,
    capacity: 1,
    points_cost: "100",
  });
  // Create a fresh teacher with restricted availability so we don't affect demo teachers
  const teacher = await call(admin, "/admin/teachers", {
    email: "series-" + randomUUID().slice(0, 8) + "@example.test",
    name: "Series Teacher",
  });

  const yesterday = taipeiDateStr(-1);
  const dFuture1 = taipeiDateStr(40);
  const dFuture2 = addDays(dFuture1, 1);
  const wd1 = taipeiWeekday(dFuture1);
  const wd2 = taipeiWeekday(dFuture2);

  // Teacher is only available on wd1 14:00-16:00 Taipei
  await call(admin, "/admin/availability", {
    teacher_id: teacher.id,
    weekday: wd1,
    start_minute: 840,
    end_minute: 960,
  });

  // Existing teacher session on dFuture1 14:00-15:00 Taipei
  await call(admin, "/admin/sessions", {
    course_id: course.id,
    scheduled_teacher_id: teacher.id,
    starts_at: taipeiIso(dFuture1, 840),
    ends_at: taipeiIso(dFuture1, 900),
    capacity: 1,
  });

  // ONE_ON_ONE capacity > 1 rejected with 409
  await call(
    admin,
    "/admin/session-series",
    {
      course_id: course.id,
      scheduled_teacher_id: teacher.id,
      capacity: 2,
      weekdays: [wd1],
      start_minute: 900,
      duration_minutes: 60,
      start_date: dFuture1,
      end_date: dFuture1,
    },
    randomUUID(),
    409,
  );

  // Preview past date -> PAST_SESSION
  const pastPreview = await call(admin, "/admin/session-series/preview", {
    course_id: course.id,
    scheduled_teacher_id: teacher.id,
    capacity: 1,
    weekdays: [taipeiWeekday(yesterday)],
    start_minute: 840,
    duration_minutes: 60,
    start_date: yesterday,
    end_date: yesterday,
  });
  expect(pastPreview.conflicts[0].reason).toBe("PAST_SESSION");

  // Preview dFuture1 (TEACHER_CONFLICT) and dFuture2 (UNAVAILABLE) -> 0 valid
  const conflictPreview = await call(admin, "/admin/session-series/preview", {
    course_id: course.id,
    scheduled_teacher_id: teacher.id,
    capacity: 1,
    weekdays: [wd1, wd2],
    start_minute: 840,
    duration_minutes: 60,
    start_date: dFuture1,
    end_date: dFuture2,
  });
  expect(conflictPreview.valid).toHaveLength(0);
  expect(conflictPreview.conflicts.map((c: any) => c.reason)).toEqual([
    "TEACHER_CONFLICT",
    "UNAVAILABLE",
  ]);

  // Creating when 0 valid sessions returns 409 CONFLICT
  await call(
    admin,
    "/admin/session-series",
    {
      course_id: course.id,
      scheduled_teacher_id: teacher.id,
      capacity: 1,
      weekdays: [wd1, wd2],
      start_minute: 840,
      duration_minutes: 60,
      start_date: dFuture1,
      end_date: dFuture2,
      conflict_policy: "SKIP",
    },
    randomUUID(),
    409,
  );
});
