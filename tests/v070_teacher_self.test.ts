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
  await bootstrap.query("create database wave10_teacher");
} finally {
  await bootstrap.end();
}
vi.stubEnv("DATABASE_URL", new URL("/wave10_teacher", url).href);

const { pool, migrate } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew } = await import("../apps/api/src/core.ts");
const app = await build();
const password = "Test-local-5678";
const availability = "/teachers/me/availability";
const timeOffs = "/teachers/me/time-offs";
const mondayHours = { weekday: 1, start_minute: 540, end_minute: 720 };
type Headers = Record<string, string>;
let admin: Headers, student: Headers, teacherA: Headers, teacherB: Headers;
let teacherIdA: string, teacherIdB: string, courseId: string, monday: string;
let heartbeat: NodeJS.Timeout;

function request(
  headers: Headers,
  path: string,
  payload?: object,
  method: "GET" | "POST" | "DELETE" = payload ? "POST" : "GET",
) {
  return app.inject({
    method,
    url: "/api/v1" + path,
    payload,
    headers: { ...headers, "idempotency-key": randomUUID() },
  });
}
async function call(
  headers: Headers,
  path: string,
  payload?: object,
  status = 200,
  method?: "GET" | "POST" | "DELETE",
) {
  const response = await request(headers, path, payload, method);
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
  expect((await pool.query("select current_database() db")).rows[0].db).toBe(
    "wave10_teacher",
  );
  await migrate();
  const seedPath = "../scripts/seed.mjs";
  await (await import(seedPath)).seed();
  await renew();
  heartbeat = setInterval(() => void renew(), 9000);
  admin = await login("admin@demo.test");
  student = await login("student@demo.test");
  teacherA = await login("teacher@demo.test");
  teacherB = await login("teacher2@demo.test");
  teacherIdA = (await call(teacherA, "/me")).user.teacher_id;
  teacherIdB = (await call(teacherB, "/me")).user.teacher_id;
  courseId = (
    await call(admin, "/admin/courses", {
      name: "Teacher self-service private course",
      category: "Studio",
      type: "ONE_ON_ONE",
      duration_minutes: 60,
      capacity: 1,
      points_cost: "100",
    })
  ).id;
  await call(admin, "/admin/teacher-courses", {
    teacher_id: teacherIdA,
    course_id: courseId,
  });
  const day = new Date(Date.now() + 14 * 86400000);
  day.setUTCDate(day.getUTCDate() + ((8 - day.getUTCDay()) % 7));
  monday = day.toISOString().slice(0, 10);
}, 120000);

afterAll(async () => {
  clearInterval(heartbeat);
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

const at = (clock: string) => monday + "T" + clock + ":00+08:00";
const leave = (from: string, to: string) => ({
  starts_at: at(from),
  ends_at: at(to),
  reason: "Teacher leave",
});
const remove = (headers: Headers, path: string, id: string, status = 200) =>
  call(headers, path + "/" + id, {}, status, "DELETE");
async function slotTimes() {
  const result = await call(
    {},
    "/public/appointments/slots?course_id=" +
      courseId +
      "&teacher_id=" +
      teacherIdA +
      "&date=" +
      monday,
  );
  return result.slots.map((slot: { starts_at: string }) =>
    Date.parse(slot.starts_at),
  );
}

it("publishes Monday availability, serializes overlaps and removes deleted slots", async () => {
  const submissions = await Promise.all([
    request(teacherA, availability, mondayHours),
    request(teacherA, availability, mondayHours),
  ]);
  expect(submissions.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  const row = submissions.find((r) => r.statusCode === 200)!.json();
  expect(await call(teacherA, availability)).toEqual([
    expect.objectContaining({
      id: row.id,
      teacher_id: teacherIdA,
      active: true,
      ...mondayHours,
    }),
  ]);
  await call(
    teacherA,
    availability,
    { ...mondayHours, start_minute: 600, end_minute: 750 },
    409,
  );
  expect(await slotTimes()).toEqual(
    ["09:00", "09:30", "10:00", "10:30", "11:00"].map((t) => Date.parse(at(t))),
  );
  expect(await remove(teacherA, availability, row.id)).toEqual({ id: row.id });
  expect(await call(teacherA, availability)).toEqual([]);
  expect(await slotTimes()).toEqual([]);
});

it("filters slots during active leave and restores them on cancellation", async () => {
  const hours = await call(teacherA, availability, mondayHours);
  expect(await slotTimes()).toContain(Date.parse(at("10:00")));
  expect(
    (await call(teacherA, timeOffs, leave("11:00", "10:00"), 400)).error,
  ).toBe("INVALID");
  const record = await call(teacherA, timeOffs, leave("10:00", "11:00"));
  expect(await call(teacherA, timeOffs)).toEqual([
    expect.objectContaining({
      id: record.id,
      teacher_id: teacherIdA,
      active: true,
      reason: "Teacher leave",
    }),
  ]);
  expect(await slotTimes()).toEqual(
    ["09:00", "11:00"].map((t) => Date.parse(at(t))),
  );
  expect(await remove(teacherA, timeOffs, record.id)).toEqual({
    id: record.id,
  });
  expect(await call(teacherA, timeOffs)).toEqual([]);
  expect(await slotTimes()).toContain(Date.parse(at("10:00")));
  await remove(teacherA, availability, hours.id);
});

it("requires reassignment before recording leave for an existing class", async () => {
  const session = await call(admin, "/admin/sessions", {
    course_id: courseId,
    scheduled_teacher_id: teacherIdA,
    capacity: 1,
    starts_at: at("13:00"),
    ends_at: at("14:00"),
  });
  const body = leave("13:30", "14:30");
  expect((await call(teacherA, timeOffs, body, 409)).error).toBe(
    "SESSION_CONFLICT_REASSIGN_FIRST",
  );
  const updated = await call(
    admin,
    "/admin/sessions/" + session.id + "/substitute",
    {
      actual_teacher_id: teacherIdB,
      reason: "Reassign before leave",
    },
  );
  expect(updated).toMatchObject({
    actual_teacher_id: teacherIdB,
    scheduled_teacher_id: teacherIdA,
  });
  const record = await call(teacherA, timeOffs, body);
  expect(record).toMatchObject({ teacher_id: teacherIdA, active: true });
  expect((await call(teacherB, timeOffs, body, 409)).error).toBe(
    "SESSION_CONFLICT_REASSIGN_FIRST",
  );
  await remove(teacherA, timeOffs, record.id);
});

it("isolates teacher records and denies student access", async () => {
  const hours = await call(teacherA, availability, mondayHours);
  const record = await call(teacherA, timeOffs, leave("15:00", "16:00"));
  for (const [path, id, body] of [
    [availability, hours.id, mondayHours],
    [timeOffs, record.id, leave("16:00", "17:00")],
  ] as const) {
    await remove(teacherB, path, id, 404);
    expect(await call(teacherB, path)).toEqual([]);
    expect(await call(teacherA, path)).toEqual([
      expect.objectContaining({ id, active: true }),
    ]);
    await call(student, path, undefined, 403);
    await call(student, path, body, 403);
    await remove(student, path, id, 403);
    await remove(teacherA, path, id);
  }
});
