import { createHmac, randomUUID } from "node:crypto";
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
  await bootstrap.query("create database wave9_checkin");
} finally {
  await bootstrap.end();
}
vi.stubEnv("DATABASE_URL", new URL("/wave9_checkin", url).href);
const signingKey = randomUUID();
vi.stubEnv("CHECKIN_SIGNING_SECRET", signingKey);

const { pool, migrate } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew } = await import("../apps/api/src/core.ts");
const app = await build();
const password = "Test-local-5678";
const adminScan = "/admin/checkin/scan";
const teacherScan = "/teachers/me/checkin/scan";
const boardPath = "/admin/checkin/today";
const healthNote = "避免左膝承重";
type Headers = Record<string, string>;
let admin: Headers, student: Headers, teacher: Headers, otherTeacher: Headers;
let ops: Headers, finance: Headers, heartbeat: NodeJS.Timeout;
let bookingId: string, sessionId: string, taipeiDate: string;
let courseName: string, teacherName: string, roomName: string;

async function one(sql: string, ...values: unknown[]) {
  return (await pool.query(sql, values)).rows[0];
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
    headers: { ...headers, "idempotency-key": randomUUID() },
    payload,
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

async function roleAccount(role: string) {
  const email = role.toLowerCase() + "@checkin.test";
  await pool.query(
    `with account as (
    insert into users(email,password_hash)
    select $1,password_hash from users where email='student@demo.test' returning id
  )
  insert into user_roles(user_id,role_id)
  select a.id,r.id from account a,roles r where r.code=$2`,
    [email, role],
  );
  return login(email);
}

beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe("wave9_checkin");
  await migrate();
  const seedPath = "../scripts/seed.mjs";
  await (await import(seedPath)).seed();
  await renew();
  heartbeat = setInterval(() => void renew(), 9000);
  admin = await login("admin@demo.test");
  student = await login("student@demo.test");
  teacher = await login("teacher@demo.test");
  otherTeacher = await login("teacher2@demo.test");
  ops = await roleAccount("OPS_ADMIN");
  finance = await roleAccount("FINANCE_ADMIN");
  const studentId = (await call(student, "/me")).user.student_id;
  const teacherId = (await call(teacher, "/me")).user.teacher_id;
  await pool.query(
    "update students set name=$1,health_note=$2,member_no=$3 where id=$4",
    ["王小明", healthNote, "KIOSK9", studentId],
  );
  const plan = await one("select id from card_plans where plan_kind='GENERAL'");
  const order = await call(student, "/orders", { plan_id: plan.id });
  await call(admin, "/admin/orders/" + order.id + "/confirm-payment", {
    reference: randomUUID(),
    reason: "Kiosk test purchase",
  });
  const course = await one("select id,name from courses where points_cost=100");
  const room = await one("select id,name from rooms order by id limit 1");
  courseName = course.name;
  roomName = room.name;
  teacherName = (await one("select name from teachers where id=$1", teacherId))
    .name;
  const session = await one(
    `with clock as (
    select clock_timestamp() as now
  ), start_time as (
    select least(now+interval '20 minutes',
      (((now at time zone 'Asia/Taipei')::date+1)::timestamp at time zone 'Asia/Taipei')-interval '1 millisecond'
    ) as starts_at from clock
  )
  insert into class_sessions(course_id,room_id,scheduled_teacher_id,actual_teacher_id,starts_at,ends_at,capacity)
  select $1,$2,$3,$3,starts_at,starts_at+interval '30 minutes',1 from start_time
  returning id,(starts_at at time zone 'Asia/Taipei')::date as taipei_date`,
    course.id,
    room.id,
    teacherId,
  );
  sessionId = session.id;
  taipeiDate = session.taipei_date;
  bookingId = (await call(student, "/bookings", { session_id: sessionId })).id;
}, 120000);

afterAll(async () => {
  clearInterval(heartbeat);
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

const qr = () => call(student, "/me/bookings/" + bookingId + "/checkin-qr");

it("issues both QR formats and rejects modified, noncanonical, expired and cross-teacher cb2 scans", async () => {
  const { token, compact_token, expires_at } = await qr();
  expect(token).toMatch(/^cb1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  expect(compact_token).toMatch(/^cb2\.[A-Za-z0-9_-]{70}\.[A-Za-z0-9_-]{22}$/);
  expect(compact_token).toHaveLength(97);
  const [, body, signature] = compact_token.split(".");
  const raw = Buffer.from(body, "base64url");
  expect(raw.length).toBe(52);
  expect(raw.readUInt32BE(48) * 1000).toBe(Date.parse(expires_at));
  expect(raw.readUInt32BE(48)).toBe(
    JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).exp,
  );

  const tampered =
    "cb2." +
    body +
    "." +
    (signature[0] === "A" ? "B" : "A") +
    signature.slice(1);
  expect((await call(admin, adminScan, { token: tampered }, 400)).error).toBe(
    "INVALID_CHECKIN_TOKEN",
  );
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const noncanonical =
    "cb2." +
    body +
    "." +
    signature.slice(0, -1) +
    alphabet[alphabet.indexOf(signature.at(-1)!) + 1];
  expect(
    (await call(admin, adminScan, { token: noncanonical }, 400)).error,
  ).toBe("INVALID_CHECKIN_TOKEN");

  raw.writeUInt32BE(Math.floor(Date.now() / 1000) - 1, 48);
  const expiredBody = "cb2." + raw.toString("base64url");
  const mac = createHmac("sha256", signingKey)
    .update(expiredBody)
    .digest()
    .subarray(0, 16);
  expect(
    (
      await call(
        admin,
        adminScan,
        { token: expiredBody + "." + mac.toString("base64url") },
        400,
      )
    ).error,
  ).toBe("CHECKIN_TOKEN_EXPIRED");
  expect(
    (await call(otherTeacher, teacherScan, { token: compact_token }, 403))
      .error,
  ).toBe("FORBIDDEN");
});

it("reports complete desk details and removes private data from kiosk rescans", async () => {
  const { compact_token: token } = await qr();
  const shared = {
    booking_id: bookingId,
    session_id: sessionId,
    course_name: courseName,
    room_name: roomName,
    teacher_name: teacherName,
    checked_in: true,
    masked_name: "王○明",
  };
  expect(await call(admin, adminScan, { token })).toMatchObject({
    ...shared,
    already_checked_in: false,
    student_name: "王小明",
    health_note: healthNote,
    is_first_visit: true,
    member_no: "KIOSK9",
  });
  const kiosk = await call(ops, adminScan, { token, kiosk: true });
  expect(kiosk).toMatchObject({
    ...shared,
    already_checked_in: true,
    kiosk: true,
    student_name: "王○明",
    health_note: null,
    is_first_visit: false,
  });
  expect(kiosk).not.toHaveProperty("member_no");
  expect(kiosk).not.toHaveProperty("student_id");
  expect(
    await call(teacher, teacherScan, { token, kiosk: true }),
  ).toMatchObject({
    ...shared,
    already_checked_in: true,
    student_name: "王小明",
    health_note: healthNote,
  });
});

it("returns today's progress and recent check-ins to admin and operations only", async () => {
  const { compact_token: token } = await qr();
  await call(admin, adminScan, { token, kiosk: true });
  const board = await call(admin, boardPath);
  expect(board.taipei_date).toBe(taipeiDate);
  expect(
    board.sessions.find((row: { id: string }) => row.id === sessionId),
  ).toMatchObject({
    id: sessionId,
    course_name: courseName,
    special_title: null,
    room_name: roomName,
    teacher_name: teacherName,
    status: "PUBLISHED",
    capacity: 1,
    booked_count: 1,
    checked_in_count: 1,
    window_open: true,
  });
  const recent = board.recent_checkins[0];
  expect(recent).toMatchObject({
    booking_id: bookingId,
    session_id: sessionId,
    course_name: courseName,
    room_name: roomName,
    student_name: "王小明",
    masked_name: "王○明",
    member_no: "KIOSK9",
  });
  expect(Number.isFinite(Date.parse(recent.checked_at))).toBe(true);
  expect(recent).not.toHaveProperty("health_note");
  expect(await call(ops, boardPath)).toEqual(board);
  await call(finance, boardPath, undefined, 403);
});
