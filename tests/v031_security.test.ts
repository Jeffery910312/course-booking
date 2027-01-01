import { beforeAll, afterAll, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { pool } from "@booking/db";
import { build, resetLoginFailures } from "../apps/api/src/server.ts";
import { renew, Sql } from "../apps/api/src/core.ts";
import {
  setLineFetch,
  scanScheduledNotifications,
  dispatchPendingNotifications,
  enqueueNotification,
} from "../apps/api/src/line.ts";

if (process.env.ISOLATED_TEST !== "1") throw Error("Use npm.cmd test");
const prevTrustProxy = process.env.TRUST_PROXY;
process.env.TRUST_PROXY = "true";

const app = await build(),
  pw = "Test-local-5678";
type H = Record<string, string>;
let admin: H,
  adminUserId: string,
  t1: H,
  tid: string,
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
  extra: { remoteAddress?: string } = {},
) {
  const res = await app.inject({
    method,
    url: "/api/v1" + path,
    headers: { ...h, "idempotency-key": key },
    payload: body,
    ...(extra.remoteAddress ? { remoteAddress: extra.remoteAddress } : {}),
  });
  expect(res.statusCode, path + " " + res.body.slice(0, 300)).toBe(status);
  return res.json();
}

async function loginEmail(email: string, password = pw, reauth = false) {
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email, password },
  });
  expect(r.statusCode, r.body).toBe(200);
  return {
    cookie: "sid=" + r.cookies[0].value,
    "x-csrf-token": r.json().csrfToken,
    ...(reauth ? { "x-reauth-password": password } : {}),
  } as H;
}

async function createAndLoginStudent(prefix: string) {
  const email = `${prefix}-${randomUUID().slice(0, 8)}@example.test`;
  const stu = await call(admin, "/admin/students", { email, name: prefix });
  const { code } = await call(admin, `/admin/claims/${stu.user_id}/issue`, {
    reason: "security test",
  });
  await call({}, "/auth/claim/verify", { code, password: pw });
  const headers = await loginEmail(email);
  return {
    email,
    student_id: stu.id as string,
    user_id: stu.user_id as string,
    headers,
  };
}

beforeAll(async () => {
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await loginEmail("admin@demo.test", pw, true);
  adminUserId = (await call(admin, "/me")).user.id;
  t1 = await loginEmail("teacher@demo.test");
  tid = (await call(t1, "/me")).user.teacher_id;
}, 60000);

afterAll(async () => {
  if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
  else process.env.TRUST_PROXY = prevTrustProxy;
  setLineFetch(null);
  resetLoginFailures();
  clearInterval(beat);
  await app.close();
  await pool.end();
});

it("enforces security headers, trustProxy cf-connecting-ip audit/anti-spoof, /health/ready, login lockout, and lease self-healing", async () => {
  // 1. Security headers + /health/ready
  const ready = await app.inject({ method: "GET", url: "/health/ready" });
  expect(ready.statusCode).toBe(200);
  expect(ready.headers["x-content-type-options"]).toBe("nosniff");
  expect(ready.headers["x-frame-options"]).toBe("DENY");
  expect(ready.headers["referrer-policy"]).toBe("no-referrer");
  expect(ready.headers["permissions-policy"]).toContain("camera=(self)");
  expect(ready.headers["permissions-policy"]).toContain("microphone=()");
  expect(ready.json()).toMatchObject({ ok: true, writer: true, state: "ACTIVE" });

  // 2. cf-connecting-ip honored ONLY from loopback, ignored from non-loopback
  const stu = await createAndLoginStudent("ip-stu");
  const loopLogin = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    remoteAddress: "127.0.0.1",
    headers: { "cf-connecting-ip": "198.51.100.42" },
    payload: { email: stu.email, password: pw },
  });
  expect(loopLogin.statusCode).toBe(200);
  const loopAudit = await one(
    "select ip from audit_logs where actor_id=$1 and action='POST /auth/login' order by seq desc limit 1",
    stu.user_id,
  );
  expect(loopAudit.ip).toBe("198.51.100.42");

  const directLogin = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    remoteAddress: "203.0.113.50",
    headers: { "cf-connecting-ip": "198.51.100.99" },
    payload: { email: stu.email, password: pw },
  });
  expect(directLogin.statusCode).toBe(200);
  const directAudit = await one(
    "select ip from audit_logs where actor_id=$1 and action='POST /auth/login' order by seq desc limit 1",
    stu.user_id,
  );
  expect(directAudit.ip).toBe("203.0.113.50");

  // 3. Brute-force login lockout + failed login audit
  resetLoginFailures();
  for (let i = 0; i < 8; i++) {
    const bad = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      remoteAddress: "127.0.0.1",
      headers: { "cf-connecting-ip": "198.51.100.77" },
      payload: { email: stu.email, password: "wrong-password-123" },
    });
    expect(bad.statusCode).toBe(401);
  }
  const failAudit = await one(
    "select action, ip from audit_logs where actor_id=$1 and action='POST /auth/login FAILED' order by seq desc limit 1",
    stu.user_id,
  );
  expect(failAudit).toBeTruthy();
  expect(failAudit.ip).toBe("198.51.100.77");

  const lockedOut = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email: stu.email, password: pw },
  });
  expect(lockedOut.statusCode).toBe(429);
  expect(lockedOut.json().error).toBe("RATE_LIMIT");
  resetLoginFailures();

  // 4. Lease self-healing when ACTIVE & expired, strict refusal when FENCED
  const prevAuto = process.env.AUTO_RECLAIM_LEASE;
  const prevIso = process.env.ISOLATED_TEST;
  try {
    process.env.AUTO_RECLAIM_LEASE = "true";
    await q(
      "update write_leases set lease_until = clock_timestamp() - interval '2 minutes' where scope='business'",
    );
    const healed = await renew();
    expect(healed.rowCount).toBe(1);

    await q("update write_leases set state='FENCED' where scope='business'");
    const refused = await renew();
    expect(refused.rowCount).toBe(0);
  } finally {
    await q(
      "update write_leases set state='ACTIVE', lease_until=clock_timestamp()+interval '45 seconds' where scope='business'",
    );
    if (prevAuto === undefined) delete process.env.AUTO_RECLAIM_LEASE;
    else process.env.AUTO_RECLAIM_LEASE = prevAuto;
    if (prevIso !== undefined) process.env.ISOLATED_TEST = prevIso;
  }
}, 45000);

it("supports password change (revokes other devices), logout-all, admin reset-password, and user suspension", async () => {
  const stu = await createAndLoginStudent("acct-sec");
  const dev1 = stu.headers;
  const dev2 = await loginEmail(stu.email, pw);

  // 1. Change password from dev1 -> dev1 survives, dev2 revoked
  const newPw1 = "Updated-Secret-2026!";
  const chg = await call(dev1, "/me/password", {
    current_password: pw,
    new_password: newPw1,
  });
  expect(chg.ok).toBe(true);
  expect(chg.revoked_sessions).toBe(1);

  await call(dev1, "/me", undefined, randomUUID(), 200);
  await call(dev2, "/me", undefined, randomUUID(), 401);

  // 2. Login on dev3 with new password, then logout-all from dev1 -> both dev1 & dev3 revoked
  const dev3 = await loginEmail(stu.email, newPw1);
  const outAllRes = await app.inject({
    method: "POST",
    url: "/api/v1/auth/logout-all",
    headers: { ...dev1, "idempotency-key": randomUUID() },
    payload: {},
  });
  expect(outAllRes.statusCode).toBe(200);
  expect(outAllRes.json().revoked_sessions).toBe(2);
  await call(dev1, "/me", undefined, randomUUID(), 401);
  await call(dev3, "/me", undefined, randomUUID(), 401);

  // 3. Admin reset-password revokes active sessions, masks code on replay, and allows claim/verify on ACTIVE user
  const dev4 = await loginEmail(stu.email, newPw1);
  const resetKey = randomUUID();
  const reset1 = await call(
    admin,
    `/admin/users/${stu.user_id}/reset-password`,
    { reason: "User forgot password" },
    resetKey,
  );
  expect(reset1.code).toBeTruthy();
  const resetReplay = await call(
    admin,
    `/admin/users/${stu.user_id}/reset-password`,
    { reason: "User forgot password" },
    resetKey,
  );
  expect(resetReplay).toEqual({ code: null, issued: true });
  await call(dev4, "/me", undefined, randomUUID(), 401);

  const newPw2 = "Reset-Password-2026!";
  await call({}, "/auth/claim/verify", { code: reset1.code, password: newPw2 });
  const dev5 = await loginEmail(stu.email, newPw2);
  await call(dev5, "/me", undefined, randomUUID(), 200);

  // 4. Admin cannot suspend self; suspending target immediately kicks active session
  await call(
    admin,
    `/admin/users/${adminUserId}/status`,
    { status: "SUSPENDED", reason: "self test" },
    randomUUID(),
    409,
  );
  const susp = await call(admin, `/admin/users/${stu.user_id}/status`, {
    status: "SUSPENDED",
    reason: "Violation",
  });
  expect(susp.status).toBe("SUSPENDED");
  await call(dev5, "/me", undefined, randomUUID(), 401);

  const blockedLogin = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email: stu.email, password: newPw2 },
  });
  expect(blockedLogin.statusCode).toBe(401);

  // Reactivate -> login works again
  await call(admin, `/admin/users/${stu.user_id}/status`, {
    status: "ACTIVE",
    reason: "Reinstated",
  });
  await loginEmail(stu.email, newPw2);
}, 45000);

it("hardens LINE long JWT, link session_mismatch, strict nonce, HTTP 409 push retry, Taipei reminder time, and deferred announcement broadcast", async () => {
  const prevEnv = {
    LINE_LOGIN_CHANNEL_ID: process.env.LINE_LOGIN_CHANNEL_ID,
    LINE_LOGIN_CHANNEL_SECRET: process.env.LINE_LOGIN_CHANNEL_SECRET,
    LINE_LIFF_ID: process.env.LINE_LIFF_ID,
    LINE_MESSAGING_CHANNEL_TOKEN: process.env.LINE_MESSAGING_CHANNEL_TOKEN,
    APP_PUBLIC_URL: process.env.APP_PUBLIC_URL,
  };

  try {
    process.env.LINE_LOGIN_CHANNEL_ID = "2000999999";
    process.env.LINE_LOGIN_CHANNEL_SECRET = "sec-line-secret-9876543210";
    process.env.LINE_LIFF_ID = "2000999999-SecLiff";
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = "sec-msg-token";
    process.env.APP_PUBLIC_URL = "https://sec.example.test";

    const longJwt = "eyJhbGciOiJSUzI1NiJ9." + "a".repeat(600) + ".sig";
    let omitNonceInVerify = false;
    let pushReturn409 = false;

    setLineFetch((async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u === "https://api.line.me/oauth2/v2.1/token") {
        return new Response(JSON.stringify({ id_token: longJwt }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u === "https://api.line.me/oauth2/v2.1/verify") {
        const params = new URLSearchParams(String(init?.body ?? ""));
        const nonce = params.get("nonce");
        return new Response(
          JSON.stringify({
            sub: "U_SEC_LONG_JWT",
            name: "Sec User",
            ...(nonce && !omitNonceInVerify ? { nonce } : {}),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u === "https://api.line.me/v2/bot/message/push") {
        if (pushReturn409) {
          return new Response(JSON.stringify({ message: "Conflict: retry key used" }), {
            status: 409,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ sentMessages: [{ id: "m1" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error("Unexpected URL: " + u);
    }) as typeof fetch);

    const stuA = await createAndLoginStudent("line-sec-a");
    const stuB = await createAndLoginStudent("line-sec-b");

    // 1. Long JWT (> 500 chars) accepted by LIFF link
    const linkOk = await call(stuA.headers, "/auth/line/liff", {
      id_token: longJwt,
      mode: "link",
    });
    expect(linkOk.linked).toBe(true);

    // 2. OAuth mode=link started by stuA, callback called while logged in as stuB -> session_mismatch!
    const startLink = await app.inject({
      method: "GET",
      url: "/api/v1/auth/line/start?mode=link",
      headers: stuA.headers,
    });
    expect(startLink.statusCode).toBe(200);
    const state = new URL(startLink.json().authorize_url).searchParams.get("state")!;
    const oauthCookie = startLink.cookies.find((c) => c.name === "line_oauth")!;

    const mismatchRedirect = await app.inject({
      method: "GET",
      url: `/api/v1/auth/line/callback?code=code123&state=${state}`,
      headers: { cookie: `${stuB.headers.cookie}; line_oauth=${oauthCookie.value}` },
    });
    expect(mismatchRedirect.statusCode).toBe(302);
    expect(mismatchRedirect.headers.location).toBe(
      "/?line=error&reason=session_mismatch",
    );

    // 3. Browser cancel (?error=access_denied) redirects cleanly
    const denied = await app.inject({
      method: "GET",
      url: "/api/v1/auth/line/callback?error=access_denied",
      headers: { accept: "text/html" },
    });
    expect(denied.statusCode).toBe(302);
    expect(denied.headers.location).toBe("/?line=error&reason=access_denied");

    // 4. Missing nonce in LINE verify response is strictly rejected
    const startLogin = await app.inject({
      method: "GET",
      url: "/api/v1/auth/line/start?mode=login",
    });
    const loginState = new URL(startLogin.json().authorize_url).searchParams.get("state")!;
    const loginCookie = startLogin.cookies.find((c) => c.name === "line_oauth")!;
    omitNonceInVerify = true;
    const noNonceRes = await app.inject({
      method: "GET",
      url: `/api/v1/auth/line/callback?code=c1&state=${loginState}&format=json`,
      headers: { cookie: `line_oauth=${loginCookie.value}` },
    });
    expect(noNonceRes.statusCode).toBe(401);
    omitNonceInVerify = false;

    // 5. Push API HTTP 409 (duplicate X-Line-Retry-Key) treated as SENT
    pushReturn409 = true;
    const dedupeKey = "test-409-" + randomUUID();
    const client = await pool.connect();
    try {
      await enqueueNotification(new Sql(client), {
        user_id: stuA.user_id,
        event_type: "TEST_409",
        dedupe_key: dedupeKey,
        title: "Retry 409",
        body: "Should be marked SENT",
      });
    } finally {
      client.release();
    }
    const disp = await dispatchPendingNotifications(pool, 500);
    expect(disp.sent).toBeGreaterThanOrEqual(1);
    const outRow = await one(
      "select status, last_error, sent_at from notification_outbox where dedupe_key=$1",
      dedupeKey,
    );
    expect(outRow.status).toBe("SENT");
    expect(outRow.last_error).toBeNull();
    expect(outRow.sent_at).toBeTruthy();

    // 6. Scheduled 24h reminder formats Taipei time (YYYY-MM-DD HH:mm), NOT UTC ISO
    const plan = await call(admin, "/admin/card-plans", {
      name: "RemPlan",
      grant_points: "200",
      price_minor: "20000",
      activation_mode: "ON_PURCHASE",
      valid_days: 90,
    });
    const ord = await call(stuA.headers, "/orders", { plan_id: plan.id });
    await call(admin, `/admin/orders/${ord.id}/confirm-payment`, {
      reference: "REM-" + randomUUID(),
      reason: "cash",
    });
    const course = await call(admin, "/admin/courses", {
      name: "Taipei Time Course " + randomUUID().slice(0, 6),
      category: "Taipei",
      type: "GROUP",
      duration_minutes: 60,
      capacity: 5,
      points_cost: "100",
    });
    const start23h = new Date(Date.now() + 23 * 3600000);
    const end24h = new Date(start23h.getTime() + 3600000);
    const sess = await call(admin, "/admin/sessions", {
      course_id: course.id,
      scheduled_teacher_id: tid,
      starts_at: start23h.toISOString(),
      ends_at: end24h.toISOString(),
      capacity: 5,
    });
    const bk = await call(stuA.headers, "/bookings", { session_id: sess.id });
    const scanClient = await pool.connect();
    try {
      await scanScheduledNotifications(new Sql(scanClient));
    } finally {
      scanClient.release();
    }
    const remRow = await one(
      "select payload from notification_outbox where dedupe_key=$1",
      `class_reminder_24h:${bk.id}`,
    );
    expect(remRow).toBeTruthy();
    expect(remRow.payload.body).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(remRow.payload.body).not.toContain("Z");

    // 7. Future scheduled announcement with broadcast_line=true defers broadcast (0 queued)
    const futureAnn = await call(admin, "/admin/announcements", {
      title: "Next Week Notice",
      body: "Scheduled for tomorrow",
      audience: "ALL",
      starts_at: new Date(Date.now() + 24 * 3600000).toISOString(),
      broadcast_line: true,
    });
    expect(futureAnn.queued_notifications).toBe(0);
    expect(futureAnn.broadcast_deferred).toBe(true);
    const annOutbox = await q(
      "select id from notification_outbox where dedupe_key like $1",
      `announcement:${futureAnn.announcement.id}:%`,
    );
    expect(annOutbox).toHaveLength(0);
  } finally {
    setLineFetch(null);
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}, 45000);

it("prevents stale parallel_sync_checks from marking cutover_ready=true and reports cutover_blockers", async () => {
  // Run fresh passing reconciliation first
  const recon = await call(admin, "/admin/reconciliation-runs", {});
  expect(recon.result).toBe("PASS");

  // Insert 3 consecutive CLEAN checks from 5, 4, 3 days ago (stale!)
  const optsJson = JSON.stringify({
    options: {
      source: "OMCEAN",
      include_reserved: true,
      points_scale: "DECIMAL",
      value_scale: "TWD",
      csv_row_count: 1,
    },
    value_checked: true,
    value_drift_count: 0,
    identity_conflict_count: 0,
    legacy_total_value_minor: "10000",
    new_total_value_minor: "10000",
    value_diff_minor: "0",
    items: [],
  });
  for (const daysAgo of [5, 4, 3]) {
    await q(
      `insert into parallel_sync_checks
       (check_date, source, actor_id, total_legacy_students, total_new_students, matched_count,
        drift_count, only_legacy_count, only_new_count, legacy_total_points, new_total_points,
        points_diff, status, report, note)
       values ((current_timestamp at time zone 'Asia/Taipei')::date - $1::int,
               'OMCEAN', $2, 1, 1, 1, 0, 0, 0, 100, 100, 0, 'CLEAN', $3::jsonb, 'stale')`,
      daysAgo,
      adminUserId,
      optsJson,
    );
  }

  const staleStatus = await call(admin, "/admin/parallel/status");
  expect(staleStatus.consecutive_clean_days).toBe(0);
  expect(staleStatus.cutover_ready).toBe(false);
  expect(staleStatus.cutover_blockers).toContain("PARALLEL_CHECK_STALE");

  // Now insert 3 fresh consecutive CLEAN checks (2 days ago, yesterday, today)
  for (const daysAgo of [2, 1, 0]) {
    await q(
      `insert into parallel_sync_checks
       (check_date, source, actor_id, total_legacy_students, total_new_students, matched_count,
        drift_count, only_legacy_count, only_new_count, legacy_total_points, new_total_points,
        points_diff, status, report, note)
       values ((current_timestamp at time zone 'Asia/Taipei')::date - $1::int,
               'OMCEAN', $2, 1, 1, 1, 0, 0, 0, 100, 100, 0, 'CLEAN', $3::jsonb, 'fresh')`,
      daysAgo,
      adminUserId,
      optsJson,
    );
  }

  const freshStatus = await call(admin, "/admin/parallel/status");
  expect(freshStatus.consecutive_clean_days).toBeGreaterThanOrEqual(3);
  expect(freshStatus.cutover_ready).toBe(true);
  expect(freshStatus.cutover_blockers).toEqual([]);
}, 30000);
