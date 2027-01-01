import { beforeAll, afterAll, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";

if (process.env.ISOLATED_TEST !== "1") throw Error("Use npm.cmd test");
const dbUrl = new URL(process.env.DATABASE_URL!);
if (dbUrl.hostname !== "127.0.0.1" || dbUrl.pathname !== "/postgres")
  throw Error("Expected temporary PG");
const bootstrap = new Client({ connectionString: dbUrl.href });
await bootstrap.connect();
try {
  await bootstrap.query("create database wave_v03_core");
} finally {
  await bootstrap.end();
}
vi.stubEnv("DATABASE_URL", new URL("/wave_v03_core", dbUrl).href);
const { pool, migrate } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew } = await import("../apps/api/src/core.ts");
// @ts-expect-error untyped mjs seed script
const { seed } = await import("../scripts/seed.mjs");

const app = await build(),
  pw = "Test-local-5678";
type H = Record<string, string>;
let admin: H,
  t1: H,
  t2: H,
  tid1: string,
  tid2: string,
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
    reason: "v03 test",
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
    reason: "v03 teacher",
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

const TAIPEI_OFFSET_MS = 8 * 3600000;
const DAY_MS = 86400000;

function taipeiDateStr(offsetDays = 0) {
  return new Date(Date.now() + TAIPEI_OFFSET_MS + offsetDays * DAY_MS)
    .toISOString()
    .slice(0, 10);
}
function addDays(dateStr: string, days: number) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS)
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
function prevMonthBounds() {
  const today = taipeiDateStr(0);
  const [y, m] = today.split("-").map(Number);
  // Use two calendar months ago so now()-10h on the 1st of a month never falls inside this locked payroll run.
  const endDate = new Date(Date.UTC(y, m - 2, 1));
  const startDate = new Date(Date.UTC(y, m - 3, 1));
  const fmt = (d: Date) =>
    `${String(d.getUTCFullYear()).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const thisMonthStart = fmt(endDate);
  const prevMonthStart = fmt(startDate);
  const prefix = prevMonthStart.slice(0, 7);
  const prevMidStart = `${prefix}-12T02:00:00.000Z`;
  const prevMidEnd = `${prefix}-12T03:00:00.000Z`;
  return { today, thisMonthStart, prevMonthStart, prevMidStart, prevMidEnd };
}

async function buyCard(stuHeaders: H, points: string, price: string) {
  const plan = await call(admin, "/admin/card-plans", {
    name: "GenPlan-" + randomUUID().slice(0, 6),
    grant_points: points,
    price_minor: price,
    activation_mode: "ON_PURCHASE",
    valid_days: 120,
  });
  const o = await call(stuHeaders, "/orders", { plan_id: plan.id });
  const { card_id } = await call(
    admin,
    `/admin/orders/${o.id}/confirm-payment`,
    { reference: "CASH-" + randomUUID(), reason: "v03 card" },
  );
  return card_id as string;
}

async function checkSixRules() {
  const r = await call(admin, "/admin/reconciliation-runs", {});
  expect(r.issues).toEqual([]);
  expect(r.result).toBe("PASS");
  expect(Object.keys(r.summary)).toHaveLength(6);
}

beforeAll(async () => {
  await migrate();
  await seed();
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await loginEmail("admin@demo.test", true);
  t1 = await loginEmail("teacher@demo.test");
  t2 = await loginEmail("teacher2@demo.test");
  tid1 = (await call(t1, "/me")).user.teacher_id;
  tid2 = (await call(t2, "/me")).user.teacher_id;
}, 60000);

afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
});

it("computes min_guarantee_minor (IF_ATTENDED & ALWAYS_IF_COMPLETED), BASE_PLUS_POINT, POINT_TIER and matches simulate()", async () => {
  const tch = await createAndLoginTeacher("pay-tch");
  const s1 = await createAndLoginStudent("pay-s1");
  const s2 = await createAndLoginStudent("pay-s2");
  const s3 = await createAndLoginStudent("pay-s3");
  await buyCard(s1.headers, "1000", "100000");
  await buyCard(s2.headers, "1000", "100000");
  await buyCard(s3.headers, "1000", "100000");

  // 1. PER_POINT + min_guarantee_minor (IF_ATTENDED)
  const simLow = await call(admin, "/admin/pay-rules/simulate", {
    rule_type: "PER_POINT",
    rate_minor: "30000",
    min_guarantee_minor: "80000",
    guarantee_mode: "IF_ATTENDED",
    people: 1,
    unit_points: "150",
    unit_value_minor: "15000",
    duration_minutes: 60,
  });
  expect(simLow.computed_minor).toBe("45000");
  expect(simLow.guarantee_applied).toBe(true);
  expect(simLow.final_amount_minor).toBe("80000");

  const simHigh = await call(admin, "/admin/pay-rules/simulate", {
    rule_type: "PER_POINT",
    rate_minor: "30000",
    min_guarantee_minor: "80000",
    guarantee_mode: "IF_ATTENDED",
    people: 3,
    unit_points: "150",
    unit_value_minor: "15000",
    duration_minutes: 60,
  });
  expect(simHigh.computed_minor).toBe("135000");
  expect(simHigh.guarantee_applied).toBe(false);
  expect(simHigh.final_amount_minor).toBe("135000");

  // 2. ALWAYS_IF_COMPLETED with 0 attendees -> still pays 60000 guarantee and settles cleanly in monthly payroll
  const { prevMonthStart, thisMonthStart, prevMidStart, prevMidEnd } =
    prevMonthBounds();
  const cGuar = await call(admin, "/admin/courses", {
    name: "GuarZero " + randomUUID().slice(0, 6),
    category: "GuarCat",
    type: "GROUP",
    duration_minutes: 60,
    capacity: 6,
    points_cost: "100",
  });
  await call(admin, "/admin/pay-rules", {
    teacher_id: tch.teacher_id,
    course_id: cGuar.id,
    rule_type: "PER_POINT",
    rate_minor: "25000",
    min_guarantee_minor: "60000",
    guarantee_mode: "ALWAYS_IF_COMPLETED",
  });
  const zeroSess = await call(admin, "/admin/sessions", {
    course_id: cGuar.id,
    scheduled_teacher_id: tch.teacher_id,
    starts_at: new Date(Date.now() + 48 * 3600000).toISOString(),
    ends_at: new Date(Date.now() + 49 * 3600000).toISOString(),
    capacity: 6,
  });
  await q(
    "update class_sessions set starts_at=$2, ends_at=$3 where id=$1",
    zeroSess.id,
    prevMidStart,
    prevMidEnd,
  );
  const zeroSnap = await call(
    tch.headers,
    `/teachers/me/sessions/${zeroSess.id}/complete`,
    {},
  );
  expect(zeroSnap.people).toBe(0);
  expect(zeroSnap.amount_minor).toBe("60000");
  expect(zeroSnap.rule_snapshot.guarantee_applied).toBe(true);
  expect(zeroSnap.rule_snapshot.guarantee_mode).toBe("ALWAYS_IF_COMPLETED");

  // Run previous month payroll -> verify 0-attendee guaranteed session pays out cleanly
  const run = await call(admin, "/admin/payroll-runs", {
    period_start: prevMonthStart,
    period_end: thisMonthStart,
  });
  const stmts = await call(admin, `/admin/payroll-runs/${run.id}/calculate`, {});
  const tchStmt = stmts.find((st: any) => st.teacher_id === tch.teacher_id);
  expect(tchStmt.net_minor).toBe("60000");
  await call(admin, `/admin/payroll-runs/${run.id}/confirm`, {});
  for (const st of stmts) {
    await call(admin, `/admin/payroll-statements/${st.id}/payments`, {
      reference: "GUAR-PAY-" + randomUUID(),
      note: "guarantee payout",
    });
  }

  // 3. BASE_PLUS_POINT: rate 50000 + (600 - 400) * 20000 / 100 = 90000
  const cBpp = await call(admin, "/admin/courses", {
    name: "BPP " + randomUUID().slice(0, 6),
    category: "BPPCat",
    type: "GROUP",
    duration_minutes: 60,
    capacity: 6,
    points_cost: "200",
  });
  const bppRule = {
    rule_type: "BASE_PLUS_POINT" as const,
    rate_minor: "50000",
    threshold_points: "400",
    extra_minor: "20000",
    min_guarantee_minor: "0",
    guarantee_mode: "IF_ATTENDED" as const,
  };
  await call(admin, "/admin/pay-rules", {
    teacher_id: tch.teacher_id,
    course_id: cBpp.id,
    ...bppRule,
  });
  const simBpp = await call(admin, "/admin/pay-rules/simulate", {
    ...bppRule,
    people: 3,
    unit_points: "200",
    unit_value_minor: "20000",
    duration_minutes: 60,
  });
  expect(simBpp.total_points).toBe("600");
  expect(simBpp.final_amount_minor).toBe("90000");

  const bppSess = await call(admin, "/admin/sessions", {
    course_id: cBpp.id,
    scheduled_teacher_id: tch.teacher_id,
    starts_at: new Date(Date.now() + 60 * 3600000).toISOString(),
    ends_at: new Date(Date.now() + 61 * 3600000).toISOString(),
    capacity: 6,
  });
  const bk1 = await call(s1.headers, "/bookings", { session_id: bppSess.id });
  const bk2 = await call(s2.headers, "/bookings", { session_id: bppSess.id });
  const bk3 = await call(s3.headers, "/bookings", { session_id: bppSess.id });
  await q(
    "update class_sessions set starts_at=now()-interval '2 hours', ends_at=now()-interval '1 hour' where id=$1",
    bppSess.id,
  );
  await call(tch.headers, `/teachers/me/sessions/${bppSess.id}/attendance`, {
    records: [
      { booking_id: bk1.id, status: "ATTENDED" },
      { booking_id: bk2.id, status: "ATTENDED" },
      { booking_id: bk3.id, status: "ATTENDED" },
    ],
  });
  const bppSnap = await call(
    tch.headers,
    `/teachers/me/sessions/${bppSess.id}/complete`,
    {},
  );
  expect(bppSnap.amount_minor).toBe(simBpp.final_amount_minor);
  expect(bppSnap.rule_snapshot.unit_points).toBe("200");

  // 4. POINT_TIER: 3 people * 200 = 600 pts -> hits 500-point tier (120000)
  const cTier = await call(admin, "/admin/courses", {
    name: "PTier " + randomUUID().slice(0, 6),
    category: "TierCat",
    type: "GROUP",
    duration_minutes: 60,
    capacity: 6,
    points_cost: "200",
  });
  const tierRule = {
    rule_type: "POINT_TIER" as const,
    tiers: [
      { min_people: 0, min_points: "100", amount_minor: "60000" },
      { min_people: 0, min_points: "500", amount_minor: "120000" },
    ],
  };
  await call(admin, "/admin/pay-rules", {
    teacher_id: tch.teacher_id,
    course_id: cTier.id,
    ...tierRule,
  });
  const simTier = await call(admin, "/admin/pay-rules/simulate", {
    ...tierRule,
    people: 3,
    unit_points: "200",
    unit_value_minor: "20000",
    duration_minutes: 60,
  });
  expect(simTier.final_amount_minor).toBe("120000");

  const tierSess = await call(admin, "/admin/sessions", {
    course_id: cTier.id,
    scheduled_teacher_id: tch.teacher_id,
    starts_at: new Date(Date.now() + 72 * 3600000).toISOString(),
    ends_at: new Date(Date.now() + 73 * 3600000).toISOString(),
    capacity: 6,
  });
  const tb1 = await call(s1.headers, "/bookings", { session_id: tierSess.id });
  const tb2 = await call(s2.headers, "/bookings", { session_id: tierSess.id });
  const tb3 = await call(s3.headers, "/bookings", { session_id: tierSess.id });
  await q(
    "update class_sessions set starts_at=now()-interval '4 hours', ends_at=now()-interval '3 hours' where id=$1",
    tierSess.id,
  );
  await call(tch.headers, `/teachers/me/sessions/${tierSess.id}/attendance`, {
    records: [
      { booking_id: tb1.id, status: "ATTENDED" },
      { booking_id: tb2.id, status: "ATTENDED" },
      { booking_id: tb3.id, status: "ATTENDED" },
    ],
  });
  const tierSnap = await call(
    tch.headers,
    `/teachers/me/sessions/${tierSess.id}/complete`,
    {},
  );
  expect(tierSnap.amount_minor).toBe(simTier.final_amount_minor);

  await checkSixRules();
}, 60000);

it("supports cohorts: conflict preview, drop-in guard, points enroll, direct+coupon bank settle, partial completion, withdraw, and cancel with 0 variance", async () => {
  const stuA = await createAndLoginStudent("coh-a");
  const stuB = await createAndLoginStudent("coh-b");
  const cardA = await buyCard(stuA.headers, "500", "50000");

  const course = await call(admin, "/admin/courses", {
    name: "Cohort Ballet " + randomUUID().slice(0, 6),
    category: "Ballet",
    type: "GROUP",
    duration_minutes: 60,
    capacity: 8,
    points_cost: "100",
  });
  const room = await call(admin, "/admin/rooms", {
    name: "Cohort Room " + randomUUID().slice(0, 6),
    capacity: 8,
  });

  // 5 consecutive weeks starting 20 days out; week 3 has teacher time-off -> 4 valid sessions
  const d1 = taipeiDateStr(20);
  const d3 = addDays(d1, 14);
  const d5 = addDays(d1, 28);
  const wd = taipeiWeekday(d1);
  const startMinute = 660; // 11:00 Taipei

  await call(admin, "/admin/time-offs", {
    teacher_id: tid1,
    starts_at: taipeiIso(d3, 630),
    ends_at: taipeiIso(d3, 750),
    reason: "cohort preview conflict",
  });

  const preview = await call(admin, "/admin/cohorts/preview", {
    course_id: course.id,
    scheduled_teacher_id: tid1,
    room_id: room.id,
    capacity: 6,
    weekdays: [wd],
    start_minute: startMinute,
    duration_minutes: 60,
    start_date: d1,
    end_date: d5,
  });
  expect(preview.total_candidates).toBe(5);
  expect(preview.valid).toHaveLength(4);
  expect(preview.conflicts).toHaveLength(1);
  expect(preview.conflicts[0].reason).toBe("TIME_OFF");

  const created = await call(admin, "/admin/cohorts", {
    name: "Spring 4-Week Ballet",
    description: "Structured 4-week cohort",
    course_id: course.id,
    scheduled_teacher_id: tid1,
    room_id: room.id,
    capacity: 6,
    min_students: 2,
    pricing_mode: "HYBRID",
    total_points: "400",
    direct_price_minor: "40000",
    early_bird_price_minor: "36000",
    early_bird_until: new Date(Date.now() + 48 * 3600000).toISOString(),
    weekdays: [wd],
    start_minute: startMinute,
    duration_minutes: 60,
    start_date: d1,
    end_date: d5,
    allow_drop_in: false,
    cancel_hours: 24,
    conflict_policy: "SKIP",
  });
  expect(created.created_count).toBe(4);
  const cohortId = created.cohort.id as string;

  // Internal cohort plans must NOT appear in public /card-plans
  const pubPlans = await call(stuA.headers, "/card-plans");
  expect(
    pubPlans.some(
      (p: any) =>
        p.id === created.cohort.direct_plan_id ||
        p.id === created.cohort.early_bird_plan_id,
    ),
  ).toBe(false);

  // Public /cohorts exposes early bird pricing & 4 sessions
  const pubCohorts = await call(stuA.headers, "/cohorts");
  const cohItem = pubCohorts.find((x: any) => x.id === cohortId);
  expect(cohItem.session_count).toBe(4);
  expect(cohItem.is_early_bird).toBe(true);
  expect(cohItem.active_direct_price_minor).toBe("36000");

  // Drop-in booking blocked with 409 COHORT_ENROLL_ONLY
  const dropIn = await call(
    stuA.headers,
    "/bookings",
    { session_id: created.created_ids[0] },
    randomUUID(),
    409,
  );
  expect(dropIn.message).toBe("COHORT_ENROLL_ONLY");

  // Student A enrolls with POINTS (preview then commit)
  const enrollPreview = await call(
    stuA.headers,
    `/cohorts/${cohortId}/enroll/preview`,
    {},
  );
  expect(enrollPreview.session_count).toBe(4);
  expect(enrollPreview.total_points_charged).toBe("400");
  expect(enrollPreview.total_value_charged_minor).toBe("40000");

  const enrolledA = await call(stuA.headers, `/cohorts/${cohortId}/enroll`, {});
  expect(enrolledA.enrollment.payment_mode).toBe("POINTS");
  expect(enrolledA.enrollment.points_charged).toBe("400");
  expect(enrolledA.enrollment.value_charged_minor).toBe("40000");
  expect(enrolledA.bookings).toHaveLength(4);

  // Student B orders DIRECT cohort with early bird (36000) + coupon (6000) = 30000 via bank CSV
  const couponCode = "COH" + randomUUID().slice(0, 6).toUpperCase();
  await call(admin, "/admin/coupons", {
    code: couponCode,
    name: "Cohort 60 Off",
    discount_type: "FIXED_AMOUNT",
    discount_minor: "6000",
    min_order_minor: "20000",
  });
  const orderB = await call(stuB.headers, `/cohorts/${cohortId}/order`, {
    coupon_code: couponCode,
  });
  expect(orderB.is_early_bird).toBe(true);
  expect(orderB.subtotal_minor).toBe("36000");
  expect(orderB.discount_minor).toBe("6000");
  expect(orderB.total_minor).toBe("30000");
  expect(orderB.twqr).toBeTruthy();

  const last5 = "54321";
  await call(stuB.headers, `/orders/${orderB.id}/payment-proof`, {
    last5,
    transfer_at: new Date().toISOString(),
  });
  const bnkRef = "COH-BNK-" + randomUUID();
  const imp = await call(admin, "/admin/bank/import", {
    csv: `tx_date,amount_minor,last5,reference\n${taipeiDateStr(0)},30000,${last5},${bnkRef}\n`,
  });
  const green = imp.matches.find((m: any) => m.reference === bnkRef);
  expect(green.classification).toBe("GREEN_EXACT");
  const [{ card_id: cardB }] = await call(admin, "/admin/bank/settle-green", {
    entry_ids: [green.id],
  });

  // Verify Student B was automatically enrolled in all 4 sessions and cardB fully reserved
  const enrollList = await call(admin, `/admin/cohorts/${cohortId}/enrollments`);
  expect(enrollList).toHaveLength(2);
  const enrB = enrollList.find((e: any) => e.student_id === stuB.student_id);
  expect(enrB.payment_mode).toBe("DIRECT");
  expect(enrB.value_charged_minor).toBe("30000");
  const cardBState = await one(
    "select balance_points,reserved_points,available_value_minor,reserved_value_minor from student_cards where id=$1",
    cardB,
  );
  expect(cardBState.balance_points).toBe("0");
  expect(cardBState.reserved_points).toBe("400");
  expect(cardBState.available_value_minor).toBe("0");
  expect(cardBState.reserved_value_minor).toBe("30000");

  // Complete session 1 -> only 1 session's revenue recognized (10000 + 7500 = 17500)
  const sess1Id = created.created_ids[0];
  await q(
    "update class_sessions set starts_at=now()-interval '6 hours', ends_at=now()-interval '5 hours' where id=$1",
    sess1Id,
  );
  const s1Students = await call(t1, `/teachers/me/sessions/${sess1Id}/students`);
  expect(s1Students).toHaveLength(2);
  await call(t1, `/teachers/me/sessions/${sess1Id}/attendance`, {
    records: s1Students.map((r: any) => ({
      booking_id: r.booking_id,
      status: "ATTENDED",
    })),
  });
  await call(t1, `/teachers/me/sessions/${sess1Id}/complete`, {});

  const rev1 = await one(
    `select coalesce(sum(l.credit_minor),0) amt
     from journal_entries e join journal_lines l on l.entry_id=e.id
     where l.account='REVENUE' and e.source_id in (select id from bookings where session_id=$1)`,
    sess1Id,
  );
  expect(rev1.amt).toBe("17500");

  // Withdraw Student A -> refunds remaining 3 future sessions (300 pts / 30000 minor)
  const withdrawn = await call(admin, `/admin/cohorts/${cohortId}/withdraw`, {
    student_id: stuA.student_id,
    reason: "Student A medical withdrawal",
  });
  expect(withdrawn.cancelled_sessions).toBe(3);
  expect(withdrawn.refunded_points).toBe("300");
  expect(withdrawn.refunded_value_minor).toBe("30000");
  const cardAState = await one(
    "select balance_points,reserved_points,available_value_minor,reserved_value_minor from student_cards where id=$1",
    cardA,
  );
  expect(cardAState.balance_points).toBe("400");
  expect(cardAState.reserved_points).toBe("0");
  expect(cardAState.available_value_minor).toBe("40000");
  expect(cardAState.reserved_value_minor).toBe("0");

  // Cancel entire cohort -> Student B's remaining 3 sessions refunded to AVAILABLE (22500 minor)
  const cancelled = await call(admin, `/admin/cohorts/${cohortId}/cancel`, {
    reason: "Instructor unavailable",
  });
  expect(cancelled.cancelled_sessions).toBe(3);
  const cardBAfter = await one(
    "select balance_points,reserved_points,available_value_minor,reserved_value_minor from student_cards where id=$1",
    cardB,
  );
  expect(cardBAfter.balance_points).toBe("300");
  expect(cardBAfter.reserved_points).toBe("0");
  expect(cardBAfter.available_value_minor).toBe("22500");
  expect(cardBAfter.reserved_value_minor).toBe("0");

  await checkSixRules();
  const rf = await call(admin, "/admin/erp/deferred-rollforward");
  expect(rf.variance_minor).toBe("0");
}, 60000);

it("supports special classes: CASH_ONLY early-bird guard + direct settle, and HYBRID points+direct with full ERP consistency", async () => {
  const stuA = await createAndLoginStudent("sp-a");
  const stuB = await createAndLoginStudent("sp-b");
  await buyCard(stuA.headers, "500", "50000");

  const course = await call(admin, "/admin/courses", {
    name: "Workshop Master " + randomUUID().slice(0, 6),
    category: "Workshop",
    type: "WORKSHOP",
    duration_minutes: 90,
    capacity: 10,
    points_cost: "200",
  });
  await call(admin, "/admin/pay-rules", {
    teacher_id: tid2,
    course_id: course.id,
    rule_type: "REVENUE_SHARE",
    share_bps: 3000,
    min_guarantee_minor: "50000",
    guarantee_mode: "IF_ATTENDED",
  });

  // 1. CASH_ONLY early-bird special class
  const cashSp = await call(admin, "/admin/special-classes", {
    course_id: course.id,
    scheduled_teacher_id: tid2,
    starts_at: new Date(Date.now() + 96 * 3600000).toISOString(),
    ends_at: new Date(Date.now() + 97.5 * 3600000).toISOString(),
    capacity: 10,
    special_title: "Master Guest Workshop",
    special_description: "Exclusive intensive",
    guest_teacher_name: "Master Guest",
    pricing_mode: "CASH_ONLY",
    direct_price_minor: "150000",
    early_bird_price_minor: "120000",
    early_bird_until: new Date(Date.now() + 48 * 3600000).toISOString(),
    cancel_hours: 24,
  });
  expect(cashSp.session_kind).toBe("SPECIAL");
  expect(cashSp.is_early_bird).toBe(true);
  expect(cashSp.active_direct_price_minor).toBe("120000");

  // Public /card-plans hides SPECIAL internal plans
  const pubPlans = await call(stuA.headers, "/card-plans");
  expect(
    pubPlans.some(
      (p: any) =>
        p.id === cashSp.direct_plan_id || p.id === cashSp.early_bird_plan_id,
    ),
  ).toBe(false);

  // Direct point booking blocked with 409 CASH_ONLY_SESSION
  const blocked = await call(
    stuA.headers,
    "/bookings",
    { session_id: cashSp.id },
    randomUUID(),
    409,
  );
  expect(blocked.message).toBe("CASH_ONLY_SESSION");

  // Student A orders early-bird ticket -> 120000 minor + TWQR, cash settle auto-books
  const spOrder = await call(stuA.headers, `/special-classes/${cashSp.id}/order`, {});
  expect(spOrder.is_early_bird).toBe(true);
  expect(spOrder.total_minor).toBe("120000");
  expect(spOrder.twqr).toBeTruthy();

  await call(admin, `/admin/orders/${spOrder.id}/confirm-payment`, {
    reference: "SP-CASH-" + randomUUID(),
    reason: "special class ticket",
  });

  // Complete CASH_ONLY special class: 30% of 120000 = 36000 < 50000 guarantee -> pays 50000!
  await q(
    "update class_sessions set starts_at=now()-interval '8 hours', ends_at=now()-interval '6.5 hours' where id=$1",
    cashSp.id,
  );
  const cashList = await call(t2, `/teachers/me/sessions/${cashSp.id}/students`);
  expect(cashList).toHaveLength(1);
  await call(t2, `/teachers/me/sessions/${cashSp.id}/attendance`, {
    records: [{ booking_id: cashList[0].booking_id, status: "ATTENDED" }],
  });
  const cashSnap = await call(
    t2,
    `/teachers/me/sessions/${cashSp.id}/complete`,
    {},
  );
  expect(cashSnap.revenue_minor).toBe("120000");
  expect(cashSnap.amount_minor).toBe("50000");
  expect(cashSnap.rule_snapshot.guarantee_applied).toBe(true);

  // 2. HYBRID special class: Student A books with points, Student B buys direct ticket
  const hybridSp = await call(admin, "/admin/special-classes", {
    course_id: course.id,
    scheduled_teacher_id: tid2,
    starts_at: new Date(Date.now() + 120 * 3600000).toISOString(),
    ends_at: new Date(Date.now() + 121.5 * 3600000).toISOString(),
    capacity: 10,
    special_title: "Hybrid Open Jam",
    pricing_mode: "HYBRID",
    points_cost_override: "200",
    direct_price_minor: "80000",
    cancel_hours: 24,
  });

  const pubSpecials = await call(stuA.headers, "/special-classes");
  expect(pubSpecials.some((s: any) => s.id === hybridSp.id)).toBe(true);

  // Student A books with general points (200 pts -> 20000 minor)
  const bkA = await call(stuA.headers, "/bookings", { session_id: hybridSp.id });
  expect(bkA.points_charged).toBe("200");
  expect(bkA.value_charged_minor).toBe("20000");

  // Student B buys direct ticket (80000 minor) and settles cash
  const ordB = await call(stuB.headers, `/special-classes/${hybridSp.id}/order`, {});
  expect(ordB.total_minor).toBe("80000");
  await call(admin, `/admin/orders/${ordB.id}/confirm-payment`, {
    reference: "HYB-CASH-" + randomUUID(),
    reason: "hybrid direct ticket",
  });

  // Complete hybrid special class -> total revenue 100000
  await q(
    "update class_sessions set starts_at=now()-interval '10 hours', ends_at=now()-interval '8.5 hours' where id=$1",
    hybridSp.id,
  );
  const hybList = await call(t2, `/teachers/me/sessions/${hybridSp.id}/students`);
  expect(hybList).toHaveLength(2);
  await call(t2, `/teachers/me/sessions/${hybridSp.id}/attendance`, {
    records: hybList.map((r: any) => ({
      booking_id: r.booking_id,
      status: "ATTENDED",
    })),
  });
  const hybSnap = await call(
    t2,
    `/teachers/me/sessions/${hybridSp.id}/complete`,
    {},
  );
  expect(hybSnap.revenue_minor).toBe("100000");

  // Verify 6-rule health + ERP reports consistency
  await checkSixRules();
  const tb = await call(admin, "/admin/erp/trial-balance");
  expect(tb.balanced).toBe(true);
  const rf = await call(admin, "/admin/erp/deferred-rollforward");
  expect(rf.variance_minor).toBe("0");
  const aging = await call(admin, "/admin/erp/aging");
  expect(aging.totals.total_value_minor).toBe(rf.live_cards_total_minor);
}, 60000);
