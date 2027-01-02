import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, it, expect, vi } from "vitest";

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
  await bootstrap.query("create database wave15_reset_sub");
} finally {
  await bootstrap.end();
}
vi.stubEnv("DATABASE_URL", new URL("/wave15_reset_sub", url).href);
const { pool, migrate } = await import("@booking/db");
const { build, setPasswordResetSink } =
  await import("../apps/api/src/server.ts");
const { renew, digest } = await import("../apps/api/src/core.ts");
const app = await build();
const password = "Test-local-5678";
type H = Record<string, string>;
let ops: H,
  admin: H,
  a: H,
  b: H,
  aid: string,
  bid: string,
  course: string,
  beat: NodeJS.Timeout;
const one = async (sql: string, ...args: unknown[]) =>
  (await pool.query(sql, args)).rows[0];
async function call(
  h: H,
  path: string,
  body?: object,
  status = 200,
  method: "GET" | "POST" | "PATCH" | "DELETE" = body ? "POST" : "GET",
) {
  const r = await app.inject({
    method,
    url: "/api/v1" + path,
    headers: { ...h, "idempotency-key": randomUUID() },
    payload: body,
  });
  expect(r.statusCode, path + " " + r.body.slice(0, 200)).toBe(status);
  return r.json();
}
async function login(email: string, pw = password) {
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email, password: pw },
  });
  expect(r.statusCode, r.body).toBe(200);
  return {
    cookie: "sid=" + r.cookies[0].value,
    "x-csrf-token": r.json().csrfToken,
  };
}
beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe(
    "wave15_reset_sub",
  );
  await migrate();
  const seed = "../scripts/seed.mjs";
  await (await import(seed)).seed();
  await renew();
  beat = setInterval(() => void renew(), 9000);
  await pool.query(`with op as (insert into users(email,password_hash) select 'ops@local.test',password_hash from users where email='admin@demo.test' returning id)
 insert into user_roles(user_id,role_id) select op.id,r.id from op,roles r where r.code='OPS_ADMIN'`);
  ops = await login("ops@local.test");
  admin = await login("admin@demo.test");
  a = await login("teacher@demo.test");
  b = await login("teacher2@demo.test");
  aid = (await call(a, "/me")).user.teacher_id;
  bid = (await call(b, "/me")).user.teacher_id;
  course = (await one("select id from courses where points_cost=100")).id;
}, 120000);
afterAll(async () => {
  setPasswordResetSink(null);
  clearInterval(beat);
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

it("uses a uniform reset response, redacts LINE codes and revokes all devices on single-use confirmation", async () => {
  const email = "student@demo.test",
    first = await login(email),
    second = await login(email);
  const user = (await call(first, "/me")).user;
  await pool.query(
    "insert into external_identities(user_id,provider,provider_subject) values($1,'LINE','wave15')",
    [user.id],
  );
  const codes: string[] = [];
  setPasswordResetSink((p) => codes.push(p.token));
  const base = "/auth/password-reset/";
  const expected = {
    ok: true,
    message: "若帳號存在，我們已透過綁定的通知管道發送重設資訊。",
  };
  expect(
    await call({}, base + "request", { email: "absent@local.test" }),
  ).toEqual(expected);
  for (const status of ["SUSPENDED", "PENDING_CLAIM", "ARCHIVED"]) {
    const inactive = status.toLowerCase() + "@local.test";
    await pool.query("insert into users(email,status) values($1,$2)", [
      inactive,
      status,
    ]);
    expect(await call({}, base + "request", { email: inactive })).toEqual(
      expected,
    );
    expect(
      await one(
        "select from password_reset_tokens t join users u on u.id=t.user_id where u.email=$1",
        inactive,
      ),
    ).toBeUndefined();
  }
  expect(codes).toHaveLength(0);
  for (let i = 0; i < 2; i++)
    expect(await call({}, base + "request", { email })).toEqual(expected);
  expect(codes).toHaveLength(2);
  const token = codes[1],
    new_password = "New-student-password!";
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  expect(
    (
      await one(
        "select token_hash from password_reset_tokens where used_at is null",
      )
    ).token_hash,
  ).toBe(digest(token));
  expect(
    (
      await one(
        "select count(*)::int n from notification_outbox where event_type='PASSWORD_RESET'",
      )
    ).n,
  ).toBe(2);
  expect(JSON.stringify(await call(ops, "/admin/notifications"))).not.toContain(
    token,
  );
  expect(JSON.stringify(await call(admin, "/admin/audit-logs"))).not.toContain(
    token,
  );
  const confirm = (code: string, status: number) =>
    call({}, base + "confirm", { token: code, new_password }, status);
  expect((await confirm(codes[0], 409)).error).toBe("INVALID_RESET_TOKEN");
  const expired = randomUUID();
  await pool.query(
    "insert into password_reset_tokens(user_id,token_hash,expires_at) values($1,$2,now()-interval '1 minute')",
    [user.id, digest(expired)],
  );
  expect((await confirm(expired, 409)).error).toBe("INVALID_RESET_TOKEN");
  await pool.query(
    "insert into account_claims(user_id,token_hash,expires_at) values($1,$2,now()+interval '1 minute')",
    [user.id, digest(randomUUID())],
  );
  const version = async () =>
    (await one("select credential_version from users where id=$1", user.id))
      .credential_version;
  const previous = await version();
  expect(await confirm(token, 200)).toEqual({ ok: true });
  expect(await version()).toBe(previous + 1);
  expect(
    await one(
      "select from account_claims where user_id=$1 and used_at is null",
      user.id,
    ),
  ).toBeUndefined();
  for (const device of [first, second])
    await call(device, "/me", undefined, 401);
  expect((await confirm(token, 409)).error).toBe("INVALID_RESET_TOKEN");
  await call({}, "/auth/login", { email, password }, 401);
  expect((await call(await login(email, new_password), "/me")).user.id).toBe(
    user.id,
  );
}, 30000);

const mine = "/teachers/me/substitute-requests",
  queue = "/admin/substitute-requests";
const times = (day: number) => {
  const start = Date.now() + day * 86400000;
  return {
    starts_at: new Date(start).toISOString(),
    ends_at: new Date(start + 3600000).toISOString(),
  };
};
const create = (when: ReturnType<typeof times>, teacher = aid) =>
  call(admin, "/admin/sessions", {
    ...when,
    course_id: course,
    scheduled_teacher_id: teacher,
    capacity: 3,
  });
const candidates = (id: string) =>
  call(a, "/teachers/me/sessions/" + id + "/substitute-candidates");
const submit = (session_id: string, status = 200) =>
  call(
    a,
    mine,
    { session_id, proposed_teacher_id: bid, reason: "代課測試" },
    status,
  );
const review = (id: string, decision = "APPROVE", status = 200) =>
  call(
    ops,
    queue + "/" + id + "/review",
    { decision, review_note: "checked" },
    status,
  );

it("filters candidates, prevents duplicate requests, approves once and retains the substitute on session edits", async () => {
  const when = times(12),
    s = await create(when);
  const rows = await candidates(s.id);
  expect(rows).toHaveLength(1);
  expect(Object.keys(rows[0]).sort()).toEqual([
    "avatar_url",
    "id",
    "name",
    "nickname",
    "specialties",
  ]);
  expect(rows[0].id).toBe(bid);
  await call(
    b,
    "/teachers/me/sessions/" + s.id + "/substitute-candidates",
    undefined,
    403,
  );
  const req = await submit(s.id);
  expect((await submit(s.id, 409)).error).toBe("SUBSTITUTE_REQUEST_EXISTS");
  expect((await call(b, mine))[0].id).toBe(req.id);
  expect((await call(ops, queue + "?status=PENDING"))[0]).toMatchObject({
    id: req.id,
    course_name: expect.any(String),
    requester_teacher_name: expect.any(String),
  });
  expect(await review(req.id)).toMatchObject({
    status: "APPROVED",
    assigned_teacher_id: bid,
  });
  await review(req.id, "APPROVE", 409);
  const recipients = await pool.query(
    "select t.id from notification_outbox n join teachers t on t.user_id=n.user_id where n.event_type='SUBSTITUTE_APPROVED' and n.payload->'meta'->>'request_id'=$1",
    [req.id],
  );
  expect(recipients.rows.map((x) => x.id).sort()).toEqual([aid, bid].sort());
  const ids = { scheduled_teacher_id: aid, actual_teacher_id: bid };
  expect(
    await one("select * from class_sessions where id=$1", s.id),
  ).toMatchObject(ids);
  const room = await one("select id from rooms where capacity>=4");
  for (const patch of [
    { capacity: 4 },
    { room_id: room.id, scheduled_teacher_id: aid },
  ])
    expect(
      await call(admin, "/admin/sessions/" + s.id, patch, 200, "PATCH"),
    ).toMatchObject({ ...ids, ...patch });
});

it("restricts withdrawal to the requester and notifies the original teacher on rejection", async () => {
  const s = await create(times(14));
  const req = await submit(s.id);
  await call(b, mine + "/" + req.id, {}, 404, "DELETE");
  expect((await call(a, mine + "/" + req.id, {}, 200, "DELETE")).status).toBe(
    "CANCELLED",
  );
  const next = await call(a, mine, { session_id: s.id, reason: "待安排" });
  expect((await review(next.id, "REJECT")).status).toBe("REJECTED");
  expect(
    (
      await one(
        "select t.id from notification_outbox n join teachers t on t.user_id=n.user_id where n.event_type='SUBSTITUTE_REJECTED'",
      )
    ).id,
  ).toBe(aid);
});

it("rechecks qualifications, time off and newly scheduled conflicts at approval", async () => {
  const when = times(16),
    s = await create(when);
  await pool.query(
    "insert into teacher_courses(teacher_id,course_id) values($1,$2)",
    [aid, course],
  );
  expect(await candidates(s.id)).toEqual([]);
  await pool.query(
    "insert into teacher_courses(teacher_id,course_id) values($1,$2)",
    [bid, course],
  );
  const req = await submit(s.id);
  const leave = await call(b, "/teachers/me/time-offs", {
    ...when,
    reason: "leave",
  });
  expect(await candidates(s.id)).toEqual([]);
  expect((await review(req.id, "APPROVE", 409)).error).toBe("TEACHER_CONFLICT");
  await call(b, "/teachers/me/time-offs/" + leave.id, {}, 200, "DELETE");
  await create(when, bid);
  expect(await candidates(s.id)).toEqual([]);
  expect((await review(req.id, "APPROVE", 409)).error).toBe("TEACHER_CONFLICT");
  expect(
    (await one("select status from substitute_requests where id=$1", req.id))
      .status,
  ).toBe("PENDING");
});
