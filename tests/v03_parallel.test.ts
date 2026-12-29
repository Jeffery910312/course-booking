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
  tid: string,
  beat: NodeJS.Timeout;

const q = async (sql: string, ...a: unknown[]) =>
  (await pool.query(sql, a)).rows;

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
  expect(res.statusCode, path + " " + res.body.slice(0, 300)).toBe(status);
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

async function createAndLoginStudent(prefix: string) {
  const email = `${prefix}-${randomUUID().slice(0, 8)}@example.test`;
  const stu = await call(admin, "/admin/students", { email, name: prefix });
  const { code } = await call(admin, `/admin/claims/${stu.user_id}/issue`, {
    reason: "parallel test",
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

async function createAndLoginTeacher(prefix: string) {
  const email = `${prefix}-${randomUUID().slice(0, 8)}@example.test`;
  const tch = await call(admin, "/admin/teachers", { email, name: prefix });
  const { code } = await call(admin, `/admin/claims/${tch.user_id}/issue`, {
    reason: "parallel teacher",
  });
  await call({}, "/auth/claim/verify", { code, password: pw });
  const headers = await loginEmail(email);
  return {
    email,
    teacher_id: tch.id as string,
    user_id: tch.user_id as string,
    headers,
  };
}

async function buyCard(stuHeaders: H, points: string, price: string) {
  const plan = await call(admin, "/admin/card-plans", {
    name: "ParPlan-" + randomUUID().slice(0, 6),
    grant_points: points,
    price_minor: price,
    activation_mode: "ON_PURCHASE",
    valid_days: 90,
  });
  const o = await call(stuHeaders, "/orders", { plan_id: plan.id });
  const { card_id } = await call(
    admin,
    `/admin/orders/${o.id}/confirm-payment`,
    { reference: "PAR-CASH-" + randomUUID(), reason: "parallel test" },
  );
  return { order_id: o.id as string, card_id: card_id as string };
}

beforeAll(async () => {
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await loginEmail("admin@demo.test", true);
  t1 = await loginEmail("teacher@demo.test");
  tid = (await call(t1, "/me")).user.teacher_id;
}, 60000);

afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
});

it("verifies parallel status, DRIFT_DETECTED compare, immutable trigger, CLEAN multi-card compare, checks history, and 3 exports", async () => {
  const statusBefore = await call(admin, "/admin/parallel/status");
  const expBefore = await call(admin, "/admin/parallel/export?kind=students_balances");
  const parTeacher = await createAndLoginTeacher("par-tch");
  const stuA = await createAndLoginStudent("par-alice");
  const stuB = await createAndLoginStudent("par-bob");

  // stuA gets 2 cards: 550 (5.5 pts) + 300 (3.0 pts) = 850 (8.5 pts)
  await buyCard(stuA.headers, "550", "55000");
  await buyCard(stuA.headers, "300", "30000");
  // stuB gets 1 card: 400 (4.0 pts), then books 1 future session (100 = 1.0 pt) -> available 300 (3.0 pts), reserved 100 (1.0 pt)
  await buyCard(stuB.headers, "400", "40000");

  const course = await call(admin, "/admin/courses", {
    name: "Parallel Yoga " + randomUUID().slice(0, 6),
    category: "Parallel",
    type: "GROUP",
    duration_minutes: 60,
    capacity: 6,
    points_cost: "100",
  });
  const sess = await call(admin, "/admin/sessions", {
    course_id: course.id,
    scheduled_teacher_id: parTeacher.teacher_id,
    starts_at: new Date(Date.now() + 140 * 3600000).toISOString(),
    ends_at: new Date(Date.now() + 141 * 3600000).toISOString(),
    capacity: 6,
  });
  await call(stuB.headers, "/bookings", { session_id: sess.id });

  // 1. Live dashboard status (verify exact deltas so shared-DB test order never affects results)
  const status0 = await call(admin, "/admin/parallel/status");
  expect(status0.taipei_today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(status0.live_summary.active_students_count).toBeGreaterThanOrEqual(2);
  expect(
    BigInt(status0.live_summary.total_available_points) -
      BigInt(statusBefore.live_summary.total_available_points),
  ).toBe(1150n);
  expect(
    BigInt(status0.live_summary.total_reserved_points) -
      BigInt(statusBefore.live_summary.total_reserved_points),
  ).toBe(100n);
  expect(
    BigInt(status0.live_summary.total_points) -
      BigInt(statusBefore.live_summary.total_points),
  ).toBe(1250n);
  expect(status0.live_summary.upcoming_bookings_count).toBeGreaterThanOrEqual(1);

  // Build baseline legacy rows for any pre-existing positive-balance students from prior test files
  const baselineCsvRows = (expBefore.rows as string[][])
    .filter((r) => r[5] !== "0.00")
    .map((r, idx) => `${r[1]},${r[4] || "OMC-BASE-" + idx},"${r[0].replaceAll('"', '""')}",${r[5]}`);

  // 2. Compare with DRIFT: stuA has wrong points (9.5 vs 8.5), ghost legacy student ONLY_IN_LEGACY, stuB omitted (ONLY_IN_NEW)
  const driftCsv = [
    "email,legacy_id,name,remaining_points",
    ...baselineCsvRows,
    `${stuA.email},OMC-A,Alice,9.5`,
    `ghost-legacy@example.test,OMC-GHOST,Ghost,2.5`,
  ].join("\n");

  const driftRes = await call(admin, "/admin/parallel/compare", {
    csv: driftCsv,
    points_scale: "DECIMAL",
    include_reserved: false,
    source: "OMCEAN",
    note: "intentional drift check",
  });
  expect(driftRes.status).toBe("DRIFT_DETECTED");
  expect(driftRes.drift_count).toBe(1);
  expect(driftRes.only_legacy_count).toBe(1);
  expect(driftRes.only_new_count).toBe(1);
  expect(driftRes.points_diff).toBe("-50");
  expect(
    driftRes.report.items
      .filter((x: any) => x.classification !== "MATCHED")
      .map((x: any) => x.classification),
  ).toEqual(["POINT_DRIFT", "ONLY_IN_LEGACY", "ONLY_IN_NEW"]);

  // 3. Verify immutable trigger on parallel_sync_checks rejects UPDATE and DELETE
  await expect(
    q("update parallel_sync_checks set note='tampered' where id=$1", driftRes.id),
  ).rejects.toThrow(/append only/);
  await expect(
    q("delete from parallel_sync_checks where id=$1", driftRes.id),
  ).rejects.toThrow(/append only/);

  // 4. Compare with exact CLEAN CSV (all baseline students + stuA split across 2 legacy rows 5.5 + 3.0 = 8.5 + stuB 3.0)
  const cleanCsv = [
    "email,legacy_id,name,remaining_points",
    ...baselineCsvRows,
    `${stuA.email},OMC-A,Alice,5.5`,
    `${stuA.email},OMC-A,Alice,3`,
    `${stuB.email},OMC-B,Bob,3.00`,
  ].join("\n");

  const cleanRes = await call(admin, "/admin/parallel/compare", {
    csv: cleanCsv,
    points_scale: "DECIMAL",
    include_reserved: false,
    source: "OMCEAN",
    note: "clean reconciliation",
  });
  expect(cleanRes.status).toBe("CLEAN");
  expect(cleanRes.matched_count).toBe(baselineCsvRows.length + 2);
  expect(cleanRes.drift_count).toBe(0);
  expect(cleanRes.only_legacy_count).toBe(0);
  expect(cleanRes.only_new_count).toBe(0);
  expect(cleanRes.points_diff).toBe("0");
  const aliceItem = cleanRes.report.items.find((x: any) => x.email === stuA.email);
  expect(aliceItem.legacy_rows_merged).toBe(2);
  expect(aliceItem.legacy_points).toBe("850");
  expect(aliceItem.new_points).toBe("850");

  // Status now reflects consecutive_clean_days >= 1
  const status1 = await call(admin, "/admin/parallel/status");
  expect(status1.latest_check.id).toBe(cleanRes.id);
  expect(status1.latest_check.status).toBe("CLEAN");
  expect(status1.consecutive_clean_days).toBeGreaterThanOrEqual(1);

  // 5. Checks list & single detail
  const checks = await call(admin, "/admin/parallel/checks");
  expect(checks.length).toBeGreaterThanOrEqual(2);
  expect(checks[0].id).toBe(cleanRes.id);
  expect(checks[0].report).toBeUndefined();

  const detail = await call(admin, `/admin/parallel/checks/${driftRes.id}`);
  expect(detail.id).toBe(driftRes.id);
  expect(detail.report.items.length).toBeGreaterThanOrEqual(3);

  // 6. All 3 mutual backup exports
  const expBalances = await call(
    admin,
    "/admin/parallel/export?kind=students_balances",
  );
  expect(expBalances.kind).toBe("students_balances");
  expect(expBalances.headers).toEqual([
    "學員姓名",
    "Email",
    "電話",
    "狀態",
    "舊系統編號",
    "可用點數",
    "預約保留點數",
    "預收剩餘價值（元）",
    "最早到期日",
  ]);
  const rowA = expBalances.rows.find((r: string[]) => r[1] === stuA.email);
  expect(rowA).toBeTruthy();
  expect(rowA[5]).toBe("8.50");
  expect(rowA[6]).toBe("0.00");
  expect(rowA[7]).toBe("850.00");

  const expBookings = await call(
    admin,
    "/admin/parallel/export?kind=upcoming_bookings",
  );
  expect(expBookings.kind).toBe("upcoming_bookings");
  expect(expBookings.headers).toEqual([
    "預約編號",
    "開課日期時間（台北）",
    "課程名稱",
    "教室",
    "授課老師",
    "學員姓名",
    "Email",
    "扣除點數",
    "預約狀態",
  ]);
  expect(expBookings.rows.some((r: string[]) => r[6] === stuB.email && r[7] === "1.00")).toBe(true);

  const expOrders = await call(
    admin,
    "/admin/parallel/export?kind=recent_orders",
  );
  expect(expOrders.kind).toBe("recent_orders");
  expect(expOrders.headers).toEqual([
    "訂單編號",
    "建立時間（台北）",
    "學員姓名",
    "Email",
    "方案名稱",
    "原價",
    "折價券折扣",
    "實付金額",
    "訂單狀態",
    "付款方式",
    "核帳參考號",
  ]);
  expect(expOrders.rows.some((r: string[]) => r[3] === stuA.email && r[7] === "550.00" && r[8] === "FULFILLED")).toBe(true);
}, 45000);
