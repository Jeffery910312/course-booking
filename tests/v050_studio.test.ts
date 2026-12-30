import { createHmac, randomUUID } from "node:crypto";
import Fastify from "fastify";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Ctx, Route } from "../apps/api/src/core.ts";

if (process.env.ISOLATED_TEST !== "1") throw Error("Use the isolated dev-pg test runner");
const url = new URL(process.env.DATABASE_URL!);
if (url.hostname !== "127.0.0.1" || url.pathname !== "/postgres") throw Error("Expected temporary PG");
const bootstrap = new Client({ connectionString: url.href });
await bootstrap.connect();
try {
  await bootstrap.query("create database wave7_studio");
} finally {
  await bootstrap.end();
}
vi.stubEnv("DATABASE_URL", new URL("/wave7_studio", url).href);
const secret = randomUUID();
vi.stubEnv("CHECKIN_SIGNING_SECRET", secret);

const { pool, migrate } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { Failure, fail, json, renew, tx, z } = await import("../apps/api/src/core.ts");
const { appointments } = await import("../apps/api/src/appointments.ts");
const app = await build();
const appointmentApp = app.hasRoute({ method: "POST", url: "/api/v1/appointments/book" })
  ? app : Fastify();

if (appointmentApp !== app) {
  appointmentApp.setErrorHandler((error, _req, reply) => {
    if (error instanceof Failure) return reply.code(error.status).send({ error: error.code, message: error.message });
    if (error instanceof z.ZodError) return reply.code(400).send({ error: "INVALID" });
    if (["23505", "23P01"].includes((error as { code?: string }).code ?? "")) {
      return reply.code(409).send({ error: "CONFLICT" });
    }
    throw error;
  });
  const mount: Route = (method, path, access, schema, handler) => {
    appointmentApp.route({
      method, url: "/api/v1" + path,
      async handler(request, reply) {
        const write = method !== "GET";
        const ref = (request.params as { id?: string })?.id ?? "";
        if (ref) z.uuid().parse(ref);
        const body = schema.parse((write ? request.body : request.query) ?? {});
        let user = {} as Ctx["u"];
        if (access !== "PUBLIC") {
          const session = await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: request.headers.cookie } });
          if (session.statusCode !== 200) fail("UNAUTHORIZED", 401);
          const identity = session.json();
          user = identity.user;
          const roles: readonly string[] = user.roles;
          if (!roles.includes(access)) fail("FORBIDDEN", 403);
          if (write && identity.csrfToken !== request.headers["x-csrf-token"]) fail("CSRF", 403);
          if (write && !request.headers["idempotency-key"]) fail("IDEMPOTENCY_REQUIRED", 400);
        }
        return JSON.parse(json(await tx((s) => handler({ s, u: user, r: request, reply, ref }, body), write)));
      },
    });
  };
  appointments(mount);
}

const pw = "Test-local-5678";
type Headers = Record<string, string>;
let admin: Headers, student: Headers, teacher: Headers, otherTeacher: Headers;
let teacherId: string, studentId: string, generalPlan: string;
let heartbeat: NodeJS.Timeout;

async function query(sql: string, ...params: unknown[]) {
  return (await pool.query(sql, params)).rows;
}
async function one(sql: string, ...params: unknown[]) {
  return (await query(sql, ...params))[0];
}
function request(headers: Headers, path: string, payload?: object, method = payload ? "POST" : "GET") {
  const target = path.includes("/appointments/") || path.startsWith("/admin/teacher-courses")
    ? appointmentApp : app;
  return target.inject({
    method: method as "GET" | "POST" | "PATCH" | "DELETE", url: "/api/v1" + path,
    headers: { ...headers, "idempotency-key": randomUUID() }, payload,
  });
}
async function call(headers: Headers, path: string, payload?: object, status = 200, method?: string) {
  const response = await request(headers, path, payload, method);
  expect(response.statusCode, path + " " + response.body.slice(0, 200)).toBe(status);
  return response.json();
}
async function login(email: string): Promise<Headers> {
  const response = await app.inject({
    method: "POST", url: "/api/v1/auth/login", payload: { email, password: pw },
  });
  expect(response.statusCode, response.body).toBe(200);
  return {
    cookie: "sid=" + response.cookies[0].value, "x-csrf-token": response.json().csrfToken,
    "x-reauth-password": pw,
  };
}
async function newStudent(label: string) {
  const email = label + "@studio.test";
  await query(
    `with u as (
       insert into users(email,password_hash)
       select $1,password_hash from users where email='student@demo.test' returning id
     ), access as (
       insert into user_roles(user_id,role_id) select u.id,r.id from u,roles r where r.code='STUDENT'
     )
     insert into students(user_id,name) select id,$1 from u`, email,
  );
  return login(email);
}
async function buy(headers: Headers, plan = generalPlan) {
  const order = await call(headers, "/orders", { plan_id: plan });
  return call(admin, "/admin/orders/" + order.id + "/confirm-payment", { reference: randomUUID(), reason: "studio fixture" });
}
async function session(courseId: string, starts: Date, ends: Date, roomId: string | null = null) {
  return one(
    `insert into class_sessions(course_id,scheduled_teacher_id,actual_teacher_id,room_id,starts_at,ends_at,capacity)
     values($1,$2,$2,$3,$4,$5,1) returning id`, courseId, teacherId, roomId, starts, ends,
  );
}

beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe("wave7_studio");
  await migrate();
  const seedPath = "../scripts/seed.mjs";
  await (await import(seedPath)).seed();
  await renew();
  heartbeat = setInterval(() => void renew(), 9000);
  admin = await login("admin@demo.test");
  student = await login("student@demo.test");
  teacher = await login("teacher@demo.test");
  otherTeacher = await login("teacher2@demo.test");
  studentId = (await call(student, "/me")).user.student_id;
  teacherId = (await call(teacher, "/me")).user.teacher_id;
  generalPlan = (await one("select id from card_plans where plan_kind='GENERAL'")).id;
}, 120000);

afterAll(async () => {
  clearInterval(heartbeat);
  if (appointmentApp !== app) await appointmentApp.close();
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

it("authenticates QR scans, enforces the window and teacher, and corrects attendance idempotently", async () => {
  await buy(student);
  await call(student, "/me/profile", { health_note: "Avoid pressure on left knee" }, 200, "PATCH");
  const course = await one("select id from courses where points_cost=100");
  const bookingFor = async (minutes: number) => {
    const starts = new Date(Date.now() + minutes * 60000);
    const row = await session(course.id, starts, new Date(starts.getTime() + 30 * 60000));
    const booked = await call(student, "/bookings", { session_id: row.id });
    return call(student, "/me/bookings/" + booked.id + "/checkin-qr");
  };
  const qr = await bookingFor(20);
  const early = await bookingFor(100);
  expect(qr.ttl_seconds).toBe(300);
  expect(qr.token).toMatch(/^cb1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  const path = "/teachers/me/checkin/scan";
  const [prefix, payload, signature] = qr.token.split(".");
  const tampered = [prefix, payload, (signature[0] === "a" ? "b" : "a") + signature.slice(1)].join(".");
  expect((await call(teacher, path, { token: tampered }, 400)).error).toBe("INVALID_CHECKIN_TOKEN");
  const old = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  old.exp = Math.floor(Date.now() / 1000) - 1;
  const signed = "cb1." + Buffer.from(JSON.stringify(old)).toString("base64url");
  const expired = signed + "." + createHmac("sha256", secret).update(signed).digest("base64url");
  expect((await call(teacher, path, { token: expired }, 400)).error).toBe("CHECKIN_TOKEN_EXPIRED");
  expect((await call(otherTeacher, path, { token: qr.token }, 403)).error).toBe("FORBIDDEN");
  expect((await call(teacher, path, { token: early.token }, 409)).error).toBe("CHECKIN_TOO_EARLY");
  const checkedBy = (await call(teacher, "/me")).user.id;
  await query("insert into attendance_records(booking_id,status,checked_by) values($1,'NO_SHOW',$2)", qr.booking_id, checkedBy);
  expect(await call(teacher, path, { token: qr.token })).toMatchObject({
    checked_in: true, already_checked_in: false, booking_id: qr.booking_id, session_id: qr.session_id,
    student_id: studentId, health_note: "Avoid pressure on left knee", is_first_visit: true,
  });
  expect(await call(admin, "/admin/checkin/scan", { token: qr.token })).toMatchObject({
    checked_in: true, already_checked_in: true,
  });
  expect(await one("select status,checked_by from attendance_records where booking_id=$1", qr.booking_id))
    .toEqual({ status: "ATTENDED", checked_by: checkedBy });
}, 45000);

it("lists conflict-free private slots, takes one concurrent booking and rolls back insufficient points", async () => {
  const competitor = await newStudent("competitor");
  const unfunded = await newStudent("unfunded");
  const shortPlan = await call(admin, "/admin/card-plans", {
    name: "Short expiry", price_minor: "10000", grant_points: "100", activation_mode: "ON_PURCHASE", valid_days: 30,
  });
  const firstCard = await buy(student, shortPlan.id);
  await buy(competitor);
  const course = await call(admin, "/admin/courses", {
    name: "Studio 1:1", category: "Studio", type: "ONE_ON_ONE", duration_minutes: 60, capacity: 1, points_cost: "300",
  });
  const pair = await call(admin, "/admin/teacher-courses", { teacher_id: teacherId, course_id: course.id });
  await call(admin, "/admin/teacher-courses", { teacher_id: teacherId, course_id: course.id }, 409);
  expect(await call(admin, "/admin/teacher-courses")).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: pair.id, course_type: "ONE_ON_ONE" }),
  ]));
  const room = await call(admin, "/admin/rooms", { name: "Studio room", capacity: 1 });
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei" }).format(new Date(Date.now() + 10 * 86400000));
  const at = (value: string) => new Date(date + "T" + value + ":00+08:00");
  const weekday = new Date(date + "T00:00:00Z").getUTCDay();
  await call(admin, "/admin/availability", { teacher_id: teacherId, weekday, start_minute: 540, end_minute: 960 });
  await call(admin, "/admin/time-offs", {
    teacher_id: teacherId, starts_at: at("10:00").toISOString(), ends_at: at("11:00").toISOString(), reason: "fixture",
  });
  await session(course.id, at("12:00"), at("13:00"), room.id);
  const publicPrivateCourses = await call({}, "/public/appointments/courses");
  expect(publicPrivateCourses).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: course.id, name: "Studio 1:1", type: "ONE_ON_ONE" }),
  ]));
  const slots = await call({}, "/public/appointments/slots?course_id=" + course.id + "&date=" + date);
  const startTimes = slots.slots.map((slot: { starts_at: string }) => new Date(slot.starts_at).toISOString());
  expect(startTimes).toContain(at("09:00").toISOString());
  expect(startTimes).not.toContain(at("09:30").toISOString());
  expect(startTimes).not.toContain(at("10:00").toISOString());
  expect(startTimes).not.toContain(at("12:00").toISOString());
  const params = { course_id: course.id, teacher_id: teacherId, room_id: room.id };
  const first = await call(student, "/appointments/book", { ...params, starts_at: at("09:00").toISOString() });
  expect(first.session).toMatchObject({ capacity: 1, booked_count: 1, room_id: room.id });
  expect(first.booking).toMatchObject({
    points_charged: "300", session_id: first.session.id,
    allocations: [expect.objectContaining({ card_id: firstCard.card_id, points: "100" }), expect.objectContaining({ points: "200" })],
  });
  const race = { ...params, starts_at: at("13:00").toISOString() };
  const responses = await Promise.all([request(student, "/appointments/book", race), request(competitor, "/appointments/book", race)]);
  expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(await one("select count(*)::int n from class_sessions where course_id=$1 and starts_at=$2", course.id, at("13:00"))).toEqual({ n: 1 });
  const failed = await call(unfunded, "/appointments/book", { ...params, starts_at: at("15:00").toISOString() }, 409);
  expect(failed.error).toBe("INSUFFICIENT_POINTS");
  expect(await one("select count(*)::int n from class_sessions where course_id=$1 and starts_at=$2", course.id, at("15:00"))).toEqual({ n: 0 });
  expect(await call(admin, "/admin/teacher-courses/" + pair.id, undefined, 200, "DELETE")).toEqual({ id: pair.id });
  const health = await call(admin, "/admin/reconciliation-runs", {});
  expect(health.result, JSON.stringify(health.issues)).toBe("PASS");
  expect(Object.values(health.summary)).toEqual([0, 0, 0, 0, 0, 0]);
}, 60000);

it("exposes trial plan and current waiver status in the catalog", async () => {
  const plan = await call(admin, "/admin/card-plans", {
    name: "Studio trial", price_minor: "10000", grant_points: "100",
    activation_mode: "ON_PURCHASE", valid_days: 30, first_time_only: true,
  });
  expect(await call({}, "/public/card-plans")).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: plan.id, first_time_only: true }),
  ]));
  const template = await one("select id,version from waiver_templates where active");
  const profile = "/admin/students/" + studentId + "/profile";
  expect((await call(admin, profile)).waiver).toEqual({
    current_version: template.version, signed: false, signed_version: null, agreed_at: null,
  });
  await query(
    "insert into student_waivers(student_id,template_id,version,content_digest,ip) values($1,$2,$3,$4,'127.0.0.1')",
    studentId, template.id, template.version, "studio-test",
  );
  expect((await call(admin, profile)).waiver).toMatchObject({
    current_version: template.version, signed: true, signed_version: template.version, agreed_at: expect.any(String),
  });
}, 30000);
