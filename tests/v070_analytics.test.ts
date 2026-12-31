import type { Ctx } from "../apps/api/src/core.ts";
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
    await client.query("create database wave10_analytics");
  } finally {
    await client.end();
  }
  url.pathname = "/wave10_analytics";
  vi.stubEnv("DATABASE_URL", url.href);
}

// @booking/db captures DATABASE_URL at import time. Do not import any module
// using that pool until CREATE DATABASE and the URL change have both finished.
await isolateDatabase();
const { migrate, pool } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew, journal, ledger, tx } = await import("../apps/api/src/core.ts");

const app = await build();
const pw = "Test-local-5678";
type H = Record<string, string>;
let admin: H, ops: H, finance: H, system: H, instructor: H, alice: H, bob: H;
let beat: NodeJS.Timeout;
let today: string,
  monday: string,
  teacher: string,
  substitute: string,
  course: string,
  secondCourse: string;
let studentId: string, dormant: string, planned: string, never: string;
const q = async (sql: string, ...args: unknown[]) =>
  (await pool.query(sql, args)).rows;
const one = async (sql: string, ...args: unknown[]) =>
  (await q(sql, ...args))[0];
const shift = (date: string, days: number) =>
  new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const overview = "/admin/analytics/overview";
const onDay = (day: string) => overview + "?from=" + day + "&to=" + day;

async function call(
  h: H,
  path: string,
  body?: object,
  status = 200,
  key: string = randomUUID(),
) {
  const r = await app.inject({
    method: body ? "POST" : "GET",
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
    payload: { email: name + "@demo.test", password },
  });
  expect(r.statusCode).toBe(200);
  return {
    cookie: "sid=" + r.cookies[0].value,
    "x-csrf-token": r.json().csrfToken,
    "x-reauth-password": password,
  };
}
async function manager(name: string, role: string) {
  const u = await one(
    "insert into users(email,password_hash) select $1,password_hash from users where email='student@demo.test' returning id",
    name + "@demo.test",
  );
  await call(admin, "/admin/users/" + u.id + "/roles", {
    roles: [role],
    reason: "initial access",
  });
  return login(name);
}

async function member(name: string): Promise<string> {
  const d = await one(
    `with account as (
    insert into users(email,password_hash) select $1,password_hash from users where email='student@demo.test' returning id
  ), assigned as (
    insert into user_roles(user_id,role_id) select account.id,r.id from account, roles r where r.code='STUDENT'
  )
  insert into students(user_id,name,member_no) select id,$2,$2 from account returning id`,
    name + "@demo.test",
    name,
  );
  return d.id;
}

// Historical import with integers above Number.MAX_SAFE_INTEGER.
async function openingCard(owner: string, days: number) {
  const actor = (await call(admin, "/me")).user;
  await tx(async (s) => {
    const batch = await s.insert("migration_batches", {
      source: "analytics-fixture",
    });
    const points = 9007199254740993n,
      amount = 9007199254740997n;
    const purchased = shift(today, -days) + "T10:00:00+08:00";
    const card = await s.insert("student_cards", {
      batch_id: batch.id,
      student_id: owner,
      purchased_at: purchased,
      valid_from: purchased,
      expires_at: shift(today, 90) + "T23:59:59+08:00",
      status: "ACTIVE",
      original_points: points,
      paid_amount_minor: amount,
      plan_snapshot: { name: "opening" },
    });
    await s.insert("card_value_lots", {
      card_id: card.id,
      unit_price_num: amount,
      unit_price_den: points,
    });
    const line = await ledger(
      { s, u: actor } as Ctx,
      card.id,
      "MIGRATION_OPENING_BALANCE",
      points,
      amount,
    );
    await journal(s, "IMPORT", line.id, "OPENING", "AVAILABLE", amount);
  });
}

const reason = "analytics fixture";
let nextDate = 10;
async function schedule(
  dayOffset: number,
  course_id: string,
  capacity: number,
) {
  const day = shift(today, dayOffset);
  return call(ops, "/admin/sessions", {
    course_id,
    scheduled_teacher_id: substitute,
    capacity,
    starts_at: day + "T09:00:00+08:00",
    ends_at: day + "T10:00:00+08:00",
    cancel_hours: 720,
  });
}
const reserve = (session_id: string, student_id: string) =>
  call(ops, "/admin/bookings", { session_id, student_id, reason });
async function complete(
  weeksAgo: number,
  time: string,
  capacity: number,
  roster: [string, "ATTENDED" | "NO_SHOW" | "LATE_CANCEL"][],
  evening = false,
) {
  const session = await schedule(
    nextDate++,
    evening ? secondCourse : course,
    capacity,
  );
  const path = "/admin/sessions/" + session.id;
  if (!evening)
    await call(ops, path + "/substitute", {
      actual_teacher_id: teacher,
      reason,
    });
  const records = [];
  for (const [id, status] of roster) {
    const b = await reserve(session.id, id);
    if (status === "LATE_CANCEL") {
      expect(
        (await call(ops, "/admin/bookings/" + b.id + "/cancel", { reason }))
          .status,
      ).toBe("LATE_CANCEL");
    } else records.push({ booking_id: b.id, status });
  }
  // Move the service time back after real reservations, retaining today's posting date.
  const stamp = shift(monday, -7 * weeksAgo) + "T" + time + ":00+08:00";
  await q(
    "update class_sessions set starts_at=$2::timestamptz,ends_at=$2::timestamptz+interval '1 hour' where id=$1",
    session.id,
    stamp,
  );
  if (records.length) await call(ops, path + "/attendance", { records });
  await call(ops, path + "/complete", {});
}

beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe(
    "wave10_analytics",
  );
  await migrate();
  const seedModule = "../scripts/seed.mjs";
  await (await import(seedModule)).seed();
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await login("admin");
  alice = await login("student");
  instructor = await login("teacher");
  ops = await manager("operations", "OPS_ADMIN");
  finance = await manager("finance", "FINANCE_ADMIN");
  system = await manager("system", "SYSTEM_ADMIN");
  studentId = (await call(alice, "/me")).user.student_id;
  teacher = (await call(instructor, "/me")).user.teacher_id;
  substitute = (await one("select id from teachers where id<>$1", teacher)).id;
  await member("bob");
  bob = await login("bob");
  dormant = await member("dormant");
  planned = await member("planned");
  never = await member("never");
  const recent = await member("recent");
  const recentVisitor = await member("visitor");
  ({ today, monday } = await one(
    "select (now() at time zone 'Asia/Taipei')::date today,date_trunc('week',now() at time zone 'Asia/Taipei')::date monday",
  ));
  await openingCard(never, 14);
  await openingCard(recent, 13);
  const plan = (
    await one("select id from card_plans where plan_kind='GENERAL'")
  ).id;
  for (const id of [studentId, dormant, dormant, planned, recentVisitor])
    await call(finance, "/admin/orders/cash-checkout", {
      student_id: id,
      plan_id: plan,
      reference: randomUUID(),
      reason,
    });
  const createCourse = (name: string, points_cost: string) =>
    call(ops, "/admin/courses", {
      name,
      category: "運動",
      type: "GROUP",
      duration_minutes: 60,
      capacity: 8,
      points_cost,
    });
  course = (await createCourse("伸展", "100")).id;
  secondCourse = (await createCourse("肌力", "200")).id;
  await complete(6, "11:00", 5, [
    [studentId, "ATTENDED"],
    [dormant, "ATTENDED"],
    [planned, "ATTENDED"],
  ]);
  // The second attendee has credit and no future booking, but visited within 30 days.
  await complete(3, "09:00", 5, [
    [studentId, "ATTENDED"],
    [recentVisitor, "ATTENDED"],
  ]);
  await complete(2, "09:00", 5, [[studentId, "ATTENDED"]]);
  await complete(2, "15:00", 5, [[studentId, "NO_SHOW"]]);
  await complete(1, "00:30", 3, [
    [studentId, "ATTENDED"],
    [planned, "NO_SHOW"],
  ]);
  await complete(1, "12:00", 2, [[studentId, "ATTENDED"]]);
  await complete(1, "18:00", 4, [[studentId, "LATE_CANCEL"]], true);
  const upcoming = await schedule(50, course, 8);
  await reserve(upcoming.id, studentId);
  await reserve(upcoming.id, planned);
  const cancelled = await schedule(51, secondCourse, 4);
  await call(admin, "/admin/sessions/" + cancelled.id + "/cancel", { reason });
}, 120000);
afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

it("counts seats once, attributes substitutions and separates service revenue from postings", async () => {
  const day = shift(monday, -7);
  const report = await call(admin, onDay(day));
  expect(report).toMatchObject({ from: day, to: day, taipei_today: today });
  expect(report.summary).toEqual({
    total_sessions: 3,
    completed_sessions: 3,
    total_capacity: 9,
    total_booked: 3,
    total_attended: 2,
    total_no_show: 1,
    fill_rate_bps: 3333,
    attendance_rate_bps: 6666,
    active_students_count: 1,
    new_students_count: 0,
    cash_in_minor: "0",
    recognized_revenue_minor: "0",
  });
  expect(report.top_courses).toEqual([
    {
      course_id: course,
      course_name: "伸展",
      category: "運動",
      course_type: "GROUP",
      session_count: 2,
      total_capacity: 5,
      total_booked: 3,
      total_attended: 2,
      fill_rate_bps: 6000,
      recognized_revenue_minor: "120000",
    },
    {
      course_id: secondCourse,
      course_name: "肌力",
      category: "運動",
      course_type: "GROUP",
      session_count: 1,
      total_capacity: 4,
      total_booked: 0,
      total_attended: 0,
      fill_rate_bps: 0,
      recognized_revenue_minor: "80000",
    },
  ]);
  expect(report.teacher_performance).toEqual([
    {
      teacher_id: teacher,
      teacher_name: "陳老師",
      session_count: 2,
      completed_count: 2,
      total_capacity: 5,
      total_booked: 3,
      total_attended: 2,
      total_no_show: 1,
      fill_rate_bps: 6000,
      attendance_rate_bps: 6666,
    },
    {
      teacher_id: substitute,
      teacher_name: "李老師",
      session_count: 1,
      completed_count: 1,
      total_capacity: 4,
      total_booked: 0,
      total_attended: 0,
      total_no_show: 0,
      fill_rate_bps: 0,
      attendance_rate_bps: 0,
    },
  ]);
  const slots = ["MORNING", "AFTERNOON", "EVENING"];
  expect(report.weekday_heatmap).toHaveLength(21);
  for (let weekday = 0; weekday < 7; weekday++) {
    for (const [i, slot] of slots.entries()) {
      const active = weekday === 1;
      expect(report.weekday_heatmap[weekday * 3 + i]).toEqual({
        weekday,
        slot,
        session_count: active ? 1 : 0,
        total_capacity: active ? [3, 2, 4][i] : 0,
        total_booked: active ? [2, 1, 0][i] : 0,
        fill_rate_bps: active ? [6666, 5000, 0][i] : 0,
      });
    }
  }
  const posted = await call(finance, onDay(today));
  expect(posted.summary).toMatchObject({
    total_sessions: 0,
    new_students_count: 7,
    cash_in_minor: "4000000",
    recognized_revenue_minor: "480000",
  });
  const future = await call(
    admin,
    overview + "?from=" + shift(today, 50) + "&to=" + shift(today, 51),
  );
  expect(future.summary).toMatchObject({
    total_sessions: 1,
    completed_sessions: 0,
    total_capacity: 8,
    total_booked: 2,
    active_students_count: 2,
    fill_rate_bps: 2500,
    attendance_rate_bps: 0,
  });
  expect(future.top_courses[0].recognized_revenue_minor).toBe("0");
});

it("filters churn by live credit, last attendance, first purchase and future reservations", async () => {
  const report = await call(finance, onDay(today));
  const list = report.churn_risk_students;
  expect(list.map((x: { student_id: string }) => x.student_id)).toEqual([
    never,
    dormant,
  ]);
  expect(list[0]).toMatchObject({
    student_name: "never",
    member_no: "never",
    phone: null,
    email: "never@demo.test",
    last_attended_at: null,
    days_since_last_visit: 14,
    balance_points: "9007199254740993",
    available_value_minor: "9007199254740997",
  });
  const old = shift(monday, -42);
  expect(list[1]).toMatchObject({
    student_name: "dormant",
    last_attended_at: new Date(old + "T11:00:00+08:00").toISOString(),
    days_since_last_visit: (Date.parse(today) - Date.parse(old)) / 86400000,
    balance_points: "3900",
    available_value_minor: "1560000",
  });
  expect(list[1].nearest_expiry).toBe(
    (
      await one(
        "select min(expires_at) expires from student_cards where student_id=$1",
        dormant,
      )
    ).expires.toISOString(),
  );
});

it("restricts analytics and omits all financial fields for operations", async () => {
  const full = await call(admin, overview);
  expect(await call(finance, overview)).toEqual(full);
  expect(full.summary.cash_in_minor).toBe("4000000");
  expect(full.summary.recognized_revenue_minor).toBe("480000");
  const redacted = await call(ops, overview);
  expect(redacted.summary.recognized_revenue_minor).toBeUndefined();
  expect(redacted.summary.cash_in_minor).toBeUndefined();
  expect(redacted.top_courses.length).toBeGreaterThan(0);
  expect(redacted.churn_risk_students.length).toBeGreaterThan(0);
  for (const course of redacted.top_courses)
    expect(course.recognized_revenue_minor).toBeUndefined();
  for (const member of redacted.churn_risk_students)
    expect(member.available_value_minor).toBeUndefined();
  expect(JSON.stringify(redacted)).not.toContain("_minor");
  for (const h of [system, instructor, alice])
    await call(h, overview, undefined, 403);
  await call({}, overview, undefined, 401);
});

it("uses inclusive Taipei dates, validates the 366-day limit and zero-fills empty periods", async () => {
  const recent = await call(ops, overview);
  expect(recent).toMatchObject({
    from: shift(today, -29),
    to: today,
    taipei_today: today,
  });
  const empty = await call(admin, overview + "?from=2000-01-01&to=2000-12-31");
  expect(empty.summary).toMatchObject({
    total_sessions: 0,
    total_capacity: 0,
    fill_rate_bps: 0,
    attendance_rate_bps: 0,
  });
  expect(empty.top_courses).toEqual([]);
  expect(empty.teacher_performance).toEqual([]);
  expect(empty.weekday_heatmap).toHaveLength(21);
  for (const qs of [
    "from=2000-01-01&to=2001-01-01",
    "from=2025-01-03&to=2025-01-02",
    "from=2025-02-29",
    "student_id=" + studentId,
  ]) {
    expect((await call(admin, overview + "?" + qs, undefined, 400)).error).toBe(
      "INVALID",
    );
  }
});

it("counts consecutive Taipei Mondays, ignores gaps, and keeps each learner's six months private", async () => {
  const attended = [1, 1, 2, 3, 6].map((n) =>
    shift(monday, -7 * n).slice(0, 7),
  );
  const history = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(today.slice(0, 7) + "-01T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth() + i - 5);
    const month = d.toISOString().slice(0, 7);
    return {
      month,
      attended_count: attended.filter((m) => m === month).length,
    };
  });
  expect(await call(alice, "/me/stats")).toEqual({
    total_attended: 5,
    month_attended: history[5].attended_count,
    upcoming_count: 1,
    total_no_show: 1,
    active_streak_weeks: 3,
    favorite_course: { id: course, name: "伸展", attended_count: 5 },
    favorite_teacher: { id: teacher, name: "陳老師", attended_count: 5 },
    monthly_history: history,
  });
  expect(await call(bob, "/me/stats")).toEqual({
    total_attended: 0,
    month_attended: 0,
    upcoming_count: 0,
    total_no_show: 0,
    active_streak_weeks: 0,
    favorite_course: null,
    favorite_teacher: null,
    monthly_history: history.map((x) => ({ ...x, attended_count: 0 })),
  });
  expect(
    (await call(await login("dormant"), "/me/stats")).active_streak_weeks,
  ).toBe(0);
  await call(bob, "/me/stats?student_id=" + studentId, undefined, 400);
  await call(admin, "/me/stats", undefined, 403);
  await call(instructor, "/me/stats", undefined, 403);
});
