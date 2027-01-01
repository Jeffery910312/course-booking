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
  await bootstrap.query("create database wave13_realname");
} finally {
  await bootstrap.end();
}
vi.stubEnv("DATABASE_URL", new URL("/wave13_realname", url).href);

const { pool, migrate } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew } = await import("../apps/api/src/core.ts");
const app = await build();
const password = "Test-local-5678";
const name = "陳怡君",
  nickname = "小君";
const healthNote = "避免左膝承重";
const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA1sAAAAASUVORK5CYII=";
const linePicture = "https://example.test/teacher.png";
const studentEmail = "student@realname.test";
const teacherEmail = "teacher@realname.test";
type Headers = Record<string, string>;
let admin: Headers, student: Headers, teacher: Headers;
let studentId: string, teacherId: string, teacherUserId: string;
let heartbeat: NodeJS.Timeout;

async function call(
  headers: Headers,
  path: string,
  payload?: object,
  method: "GET" | "POST" | "PATCH" = payload ? "POST" : "GET",
) {
  const response = await app.inject({
    method,
    url: "/api/v1" + path,
    payload,
    headers: { ...headers, "idempotency-key": randomUUID() },
  });
  expect(response.statusCode, path + " " + response.body.slice(0, 240)).toBe(
    200,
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
    "wave13_realname",
  );
  await migrate();
  const seedPath = "../scripts/seed.mjs";
  await (await import(seedPath)).seed();
  await renew();
  heartbeat = setInterval(() => void renew(), 9000);
  admin = await login("admin@demo.test");
  const person = await call(admin, "/admin/students", {
    email: studentEmail,
    name,
    nickname,
    health_note: healthNote,
    member_no: "REAL13",
  });
  const instructor = await call(admin, "/admin/teachers", {
    email: teacherEmail,
    name,
    nickname,
    specialties: "團課",
  });
  studentId = person.id;
  teacherId = instructor.id;
  teacherUserId = instructor.user_id;
  await pool.query(
    `update users set status='ACTIVE',password_hash=(
    select password_hash from users where email='student@demo.test'
  ) where id=any($1::uuid[])`,
    [[person.user_id, teacherUserId]],
  );
  await pool.query(
    "update users set avatar_mode='CUSTOM',avatar_data_url=$2 where id=$1",
    [person.user_id, png],
  );
  await pool.query("update users set avatar_mode='LINE' where id=$1", [
    teacherUserId,
  ]);
  await pool.query(
    `insert into external_identities(user_id,provider,provider_subject,picture_url)
    values($1,'LINE','realname-teacher',$2)`,
    [teacherUserId, linePicture],
  );
  student = await login(studentEmail);
  teacher = await login(teacherEmail);
}, 120000);

afterAll(async () => {
  clearInterval(heartbeat);
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

it("shows real names, nicknames and resolved avatars in rosters, profiles and the public teacher projection", async () => {
  const studentIdentity = {
    name,
    real_name: name,
    nickname,
    avatar_mode: "CUSTOM",
    avatar_url: png,
    line_linked: false,
    line_picture_url: null,
  };
  const teacherIdentity = {
    name,
    real_name: name,
    nickname,
    avatar_mode: "LINE",
    avatar_url: linePicture,
    line_linked: true,
    line_picture_url: linePicture,
  };
  const rosterEntry = async (path: string, id: string) =>
    (await call(admin, path)).find((row: { id: string }) => row.id === id);
  expect(await rosterEntry("/admin/students", studentId)).toMatchObject(
    studentIdentity,
  );
  expect(await rosterEntry("/admin/teachers", teacherId)).toMatchObject(
    teacherIdentity,
  );
  expect(
    (await call(admin, "/admin/students/" + studentId + "/profile")).student,
  ).toMatchObject(studentIdentity);
  expect(await call(student, "/me/profile")).toMatchObject(studentIdentity);
  const publicTeacher = async () =>
    (await call({}, "/public/teachers")).find(
      (row: { id: string }) => row.id === teacherId,
    );
  expect(await publicTeacher()).toEqual({
    id: teacherId,
    name,
    nickname,
    specialties: "團課",
    avatar_url: linePicture,
  });
  await pool.query(
    "update external_identities set picture_url=$2 where user_id=$1",
    [teacherUserId, "http://example.test/teacher.png"],
  );
  try {
    expect((await publicTeacher()).avatar_url).toBeNull();
    expect(await rosterEntry("/admin/teachers", teacherId)).toMatchObject({
      line_linked: true,
      avatar_url: null,
      line_picture_url: "http://example.test/teacher.png",
    });
  } finally {
    await pool.query(
      "update external_identities set picture_url=$2 where user_id=$1",
      [teacherUserId, linePicture],
    );
  }
  for (const [path, id] of [
    ["/admin/students", studentId],
    ["/admin/teachers", teacherId],
  ]) {
    await call(
      admin,
      path + "/" + id,
      { name: "陳怡珺", nickname: "  小珺  " },
      "PATCH",
    );
    expect(await rosterEntry(path, id)).toMatchObject({
      name: "陳怡珺",
      real_name: "陳怡珺",
      nickname: "小珺",
    });
    await call(admin, path + "/" + id, { name }, "PATCH");
    expect(await rosterEntry(path, id)).toMatchObject({
      name,
      real_name: name,
      nickname: "小珺",
    });
    await call(admin, path + "/" + id, { nickname }, "PATCH");
  }
});

it("shows identity to staff at attendance and check-in but omits it from kiosk scans", async () => {
  const plan = (
    await pool.query("select id from card_plans where plan_kind='GENERAL'")
  ).rows[0];
  const order = await call(student, "/orders", { plan_id: plan.id });
  await call(admin, "/admin/orders/" + order.id + "/confirm-payment", {
    reference: randomUUID(),
    reason: "Real name test purchase",
  });
  const course = (
    await pool.query(
      "select id from courses where type='GROUP' and points_cost=100",
    )
  ).rows[0];
  const starts = Date.now() + 20 * 60000;
  const session = await call(admin, "/admin/sessions", {
    course_id: course.id,
    scheduled_teacher_id: teacherId,
    capacity: 2,
    starts_at: new Date(starts).toISOString(),
    ends_at: new Date(starts + 30 * 60000).toISOString(),
  });
  const booking = await call(student, "/bookings", { session_id: session.id });
  const identity = { real_name: name, nickname, avatar_url: png };
  for (const [headers, prefix] of [
    [teacher, "/teachers/me"],
    [admin, "/admin"],
  ] as const) {
    expect(
      await call(headers, prefix + "/sessions/" + session.id + "/students"),
    ).toEqual([
      expect.objectContaining({ booking_id: booking.id, name, ...identity }),
    ]);
  }
  const { compact_token: token } = await call(
    student,
    "/me/bookings/" + booking.id + "/checkin-qr",
  );
  expect(
    await call(teacher, "/teachers/me/checkin/scan", { token }),
  ).toMatchObject({
    ...identity,
    student_name: name,
    health_note: healthNote,
    already_checked_in: false,
  });
  expect(await call(admin, "/admin/checkin/scan", { token })).toMatchObject({
    ...identity,
    student_name: name,
    health_note: healthNote,
    already_checked_in: true,
  });
  const kiosk = await call(admin, "/admin/checkin/scan", {
    token,
    kiosk: true,
  });
  expect(kiosk).toMatchObject({
    student_name: "陳○君",
    health_note: null,
    kiosk: true,
    is_first_visit: false,
  });
  for (const field of [
    "real_name",
    "nickname",
    "avatar_url",
    "member_no",
    "student_id",
  ]) {
    expect(kiosk).not.toHaveProperty(field);
  }
  const board = await call(admin, "/admin/checkin/today");
  expect(board.recent_checkins).toEqual([
    expect.objectContaining({
      ...identity,
      booking_id: booking.id,
      student_name: name,
      masked_name: "陳○君",
      member_no: "REAL13",
    }),
  ]);
});
