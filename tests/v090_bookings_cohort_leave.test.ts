import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

if (process.env.ISOLATED_TEST !== "1")
  throw Error("Use the isolated dev-pg runner");
const url = new URL(process.env.DATABASE_URL!);
if (url.hostname !== "127.0.0.1" || url.pathname !== "/postgres")
  throw Error("Expected temporary PG");
const bootstrap = new Client({ connectionString: url.href });
await bootstrap.connect();
try {
  await bootstrap.query("create database wave15_leave");
} finally {
  await bootstrap.end();
}
vi.stubEnv("DATABASE_URL", new URL("/wave15_leave", url).href);

const { pool, migrate } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew } = await import("../apps/api/src/core.ts");
const app = await build();
const password = "Test-local-5678";
const minute = 60000,
  day = 1440 * minute;
const base = Date.now();
const date = (days: number) =>
  new Date(base + 8 * 60 * minute + days * day).toISOString().slice(0, 10);
const at = (days: number) => new Date(date(days) + "T15:00:00+08:00");
type Headers = Record<string, string>;
let admin: Headers, ops: Headers, student: Headers, direct: Headers;
let teacher: string, course: string, generalPlan: string, generalCard: string;
let heartbeat: NodeJS.Timeout;
const rows = async (sql: string, ...args: unknown[]) =>
  (await pool.query(sql, args)).rows;
const one = async (sql: string, ...args: unknown[]) =>
  (await rows(sql, ...args))[0];

async function call(
  headers: Headers,
  path: string,
  payload?: object,
  status = 200,
  method: "GET" | "POST" | "PATCH" = payload ? "POST" : "GET",
  key: string = randomUUID(),
) {
  const res = await app.inject({
    method,
    url: "/api/v1" + path,
    payload,
    headers: { ...headers, "idempotency-key": key },
  });
  expect(res.statusCode, path + " " + res.body.slice(0, 300)).toBe(status);
  return res.json();
}
async function conflict(h: Headers, path: string, body: object, code: string) {
  expect((await call(h, path, body, 409)).error).toBe(code);
}
async function login(name: string): Promise<Headers> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email: name + "@demo.test", password },
  });
  expect(res.statusCode, res.body).toBe(200);
  return {
    cookie: "sid=" + res.cookies[0].value,
    "x-csrf-token": res.json().csrfToken,
    "x-reauth-password": password,
  };
}
async function account(name: string, role = "STUDENT") {
  const u = await one(
    `insert into users(email,password_hash) select $1,password_hash from users
     where email='student@demo.test' returning id`,
    name + "@demo.test",
  );
  await rows(
    "insert into user_roles(user_id,role_id) select $1,id from roles where code=$2",
    u.id,
    role,
  );
  if (role === "STUDENT")
    await rows("insert into students(user_id,name) values($1,$2)", u.id, name);
  return login(name);
}
async function pay(order: { id: string }): Promise<string> {
  const result = await call(
    admin,
    `/admin/orders/${order.id}/confirm-payment`,
    {
      reason: "wave15 leave",
      reference: randomUUID(),
    },
  );
  return result.card_id;
}
const buy = async (h: Headers) =>
  pay(await call(h, "/orders", { plan_id: generalPlan }));
const card = (id: string) =>
  one(
    `select balance_points,reserved_points,available_value_minor,reserved_value_minor,expires_at
   from student_cards where id=$1`,
    id,
  );
const booking = async (h: Headers, id: string) =>
  (await call(h, "/me/bookings")).find((b: { id: string }) => b.id === id);
const session = (
  start: Date,
  courseId = course,
  teacherId = teacher,
  cancelHours = 24,
) =>
  one(
    `insert into class_sessions(course_id,scheduled_teacher_id,actual_teacher_id,
    starts_at,ends_at,capacity,cancel_hours) values($1,$2,$2,$3,$4,1,$5) returning *`,
    courseId,
    teacherId,
    start,
    new Date(start.getTime() + 30 * minute),
    cancelHours,
  );
async function createCohort(offset: number, extra: object = {}) {
  const result = await call(admin, "/admin/cohorts", {
    name: "期班 " + offset,
    course_id: course,
    scheduled_teacher_id: teacher,
    capacity: 3,
    total_points: "200",
    pricing_mode: "POINTS_ONLY",
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    start_date: date(offset),
    end_date: date(offset + 1),
    start_minute: 900,
    duration_minutes: 60,
    conflict_policy: "FAIL",
    max_leave_count: 1,
    makeup_valid_days: 30,
    ...extra,
  });
  expect(result.created_count).toBe(2);
  return result;
}
async function scan(h: Headers, id: string) {
  const { compact_token } = await call(h, `/me/bookings/${id}/checkin-qr`);
  const result = await call(admin, "/admin/checkin/scan", {
    token: compact_token,
  });
  expect(result.checked_in).toBe(true);
}

beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe("wave15_leave");
  await migrate();
  const seedPath = "../scripts/seed.mjs";
  await (await import(seedPath)).seed();
  await renew();
  heartbeat = setInterval(() => void renew(), 9000);
  admin = await login("admin");
  student = await login("student");
  direct = await account("direct");
  ops = await account("ops", "OPS_ADMIN");
  teacher = (
    await one(`select t.id from teachers t join users u on u.id=t.user_id
    where u.email='teacher2@demo.test'`)
  ).id;
  course = (
    await one("select id from courses where type='GROUP' and points_cost=100")
  ).id;
  generalPlan = (
    await one("select id from card_plans where plan_kind='GENERAL'")
  ).id;
  generalCard = await buy(student);
}, 120000);

afterEach(async () => {
  const health = await call(admin, "/admin/reconciliation-runs", {});
  expect(health.issues).toEqual([]);
  expect(health.result).toBe("PASS");
  expect(Object.keys(health.summary)).toHaveLength(6);
  const trial = await call(admin, "/admin/erp/trial-balance");
  expect(trial.balanced).toBe(true);
  expect(trial.totals.closing_debit_minor).toBe(
    trial.totals.closing_credit_minor,
  );
  expect(
    (await call(admin, "/admin/erp/deferred-rollforward")).variance_minor,
  ).toBe("0");
}, 30000);

afterAll(async () => {
  clearInterval(heartbeat);
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

it("O01 protects a QR check-in from both self-service and waived cancellation", async () => {
  const other = await one("select id from teachers where id<>$1", teacher);
  const a = await session(
    new Date(Date.now() + 30 * minute),
    course,
    other.id,
    0,
  );
  const b = await call(student, "/bookings", { session_id: a.id });
  const before = await card(generalCard);
  await scan(student, b.id);
  await conflict(student, `/bookings/${b.id}/cancel`, {}, "ALREADY_CHECKED_IN");
  await conflict(
    admin,
    `/admin/bookings/${b.id}/cancel`,
    { reason: "checked in", waive_late_fee: true },
    "ALREADY_CHECKED_IN",
  );
  expect(await booking(student, b.id)).toMatchObject({
    status: "CONFIRMED",
    can_cancel: false,
    can_request_leave: false,
  });
  expect(
    (
      await one(
        "select status from attendance_records where booking_id=$1",
        b.id,
      )
    ).status,
  ).toBe("ATTENDED");
  expect(await card(generalCard)).toEqual(before);
}, 30000);

it("O04 expires the suspended first candidate and promotes the next active student", async () => {
  const first = await account("first"),
    second = await account("second");
  const firstCard = await buy(first),
    secondCard = await buy(second);
  const before = await card(firstCard);
  const a = await session(at(8));
  const b = await call(student, "/bookings", { session_id: a.id });
  const path = `/sessions/${a.id}/waitlist`;
  const waiting = await call(first, path, {});
  const next = await call(second, path, {});
  await rows(
    "update users set status='SUSPENDED' where email='first@demo.test'",
  );
  await call(student, `/bookings/${b.id}/cancel`, undefined, 200, "POST");
  expect(
    await rows(
      "select id,status from waitlist_entries where session_id=$1 order by queue_no",
      a.id,
    ),
  ).toEqual([
    { id: waiting.id, status: "EXPIRED" },
    { id: next.id, status: "PROMOTED" },
  ]);
  expect(
    await rows(
      "select student_id from bookings where session_id=$1 and status='CONFIRMED'",
      a.id,
    ),
  ).toEqual([{ student_id: next.student_id }]);
  expect(await card(firstCard)).toEqual(before);
  expect((await card(secondCard)).reserved_points).toBe("100");
}, 60000);

it("requires explicit late confirmation when the client expected a free cancellation", async () => {
  const a = await session(new Date(base + 4 * 60 * minute));
  const b = await call(student, "/bookings", { session_id: a.id });
  const path = `/bookings/${b.id}/cancel`;
  const before = await card(generalCard);
  await conflict(
    student,
    path,
    { accept_late_cancel: false },
    "LATE_CANCEL_CONFIRM_REQUIRED",
  );
  expect(await card(generalCard)).toEqual(before);
  expect(await booking(student, b.id)).toMatchObject({
    status: "CONFIRMED",
    can_cancel: true,
    can_request_leave: false,
    cohort_id: null,
  });
  expect((await call(student, path, { accept_late_cancel: true })).status).toBe(
    "LATE_CANCEL",
  );
  expect((await booking(student, b.id)).can_cancel).toBe(false);
  expect((await card(generalCard)).balance_points).toBe(before.balance_points);
});

it("O02 rejects cancellation of the entire cohort after a future session check-in", async () => {
  const { cohort, created_ids } = await createCohort(10, { cancel_hours: 0 });
  const { enrollment, bookings } = await call(
    student,
    `/cohorts/${cohort.id}/enroll`,
    {},
  );
  await rows(
    `update class_sessions set starts_at=now()+interval '20 minutes',
    ends_at=now()+interval '50 minutes' where id=$1`,
    created_ids[1],
  );
  await scan(student, bookings[1].id);
  await conflict(
    student,
    `/bookings/${bookings[1].id}/cohort-leave`,
    {},
    "ALREADY_CHECKED_IN",
  );
  await conflict(
    admin,
    `/admin/cohorts/${cohort.id}/cancel`,
    { reason: "under minimum" },
    "SESSION_HAS_ATTENDANCE",
  );
  expect(
    (await one("select status from cohorts where id=$1", cohort.id)).status,
  ).toBe("OPEN");
  expect(
    (
      await one(
        "select status from cohort_enrollments where id=$1",
        enrollment.id,
      )
    ).status,
  ).toBe("ENROLLED");
  expect(
    await rows(
      `select a.id from class_sessions a join bookings b on b.session_id=a.id
    where a.cohort_id=$1 and a.status='PUBLISHED' and a.booked_count=1 and b.status='CONFIRMED'`,
      cohort.id,
    ),
  ).toHaveLength(2);
}, 30000);

it("O06 materializes inherited Taipei windows and explicit overrides at full precision", async () => {
  const template =
    await one(`insert into courses(name,category,type,duration_minutes,capacity,points_cost,
    booking_open_mode,booking_open_days_before,booking_open_minute,booking_close_minutes_before)
    values('Window','團體','GROUP',60,4,100,'DAYS_BEFORE',7,510,60) returning id`);
  const { created_ids } = await createCohort(14, { course_id: template.id });
  const special = {
    course_id: template.id,
    scheduled_teacher_id: teacher,
    capacity: 3,
    pricing_mode: "POINTS_ONLY",
    special_title: "工作坊",
    starts_at: date(16) + "T01:17:32.123+08:00",
    ends_at: date(16) + "T02:17:32.123+08:00",
  };
  const workshop = await call(admin, "/admin/special-classes", special);
  const sessions = await rows(
    `select * from class_sessions where id=any($1::uuid[]) order by starts_at`,
    [...created_ids, workshop.id],
  );
  expect(sessions).toHaveLength(3);
  for (const [i, a] of sessions.entries()) {
    expect(a.booking_open_at.getTime()).toBe(
      Date.parse(date(7 + i) + "T08:30:00+08:00"),
    );
    expect(a.booking_close_at.getTime()).toBe(
      a.starts_at.getTime() - 60 * minute,
    );
  }
  expect(workshop.booking_close_at).toBe(
    new Date(Date.parse(special.starts_at) - 60 * minute).toISOString(),
  );
  const override = await createCohort(17, {
    course_id: template.id,
    booking_open_mode: "IMMEDIATE",
    booking_close_minutes_before: 0,
  });
  expect(
    await one(
      `select booking_open_at,booking_close_at=starts_at exact
    from class_sessions where id=$1`,
      override.created_ids[0],
    ),
  ).toEqual({ booking_open_at: null, exact: true });
  await call(
    admin,
    "/admin/special-classes",
    {
      ...special,
      booking_open_days_before: 1,
      booking_close_minutes_before: 1440,
      starts_at: date(16) + "T03:00:00+08:00",
      ends_at: date(16) + "T04:00:00+08:00",
    },
    400,
  );
}, 30000);

it("enforces leave settings and deadlines, masks desk amounts and displays expired rights", async () => {
  const { cohort } = await createCohort(20, {
    max_leave_count: 0,
    cancel_hours: 720,
  });
  const { bookings } = await call(student, `/cohorts/${cohort.id}/enroll`, {});
  const path = `/bookings/${bookings[0].id}/cohort-leave`;
  await conflict(student, path, {}, "COHORT_LEAVE_NOT_ALLOWED");
  const settings = {
    max_leave_count: 1,
    makeup_valid_days: 12,
    makeup_category: "新分類",
  };
  const updated = await call(
    admin,
    `/admin/cohorts/${cohort.id}`,
    settings,
    200,
    "PATCH",
  );
  expect(updated).toMatchObject(settings);
  for (const url of [
    "/public/cohorts",
    "/cohorts",
    "/me/cohorts",
    "/admin/cohorts",
  ]) {
    const list = await call(url.startsWith("/admin") ? admin : student, url);
    expect(list).toContainEqual(
      expect.objectContaining({ ...settings, name: cohort.name }),
    );
  }
  expect((await booking(student, bookings[0].id)).can_request_leave).toBe(
    false,
  );
  await conflict(student, path, {}, "LEAVE_DEADLINE_PASSED");
  await call(direct, path, {}, 404);
  const leave = await call(ops, "/admin" + path, { reason: "  請假  " });
  expect(leave).toMatchObject({ reason: "請假", makeup_category: "新分類" });
  expect(leave).not.toHaveProperty("value_released_minor");
  const adminList = `/admin/cohorts/${cohort.id}/leaves`;
  const [entry] = await call(ops, adminList);
  expect(entry).toMatchObject({
    real_name: "林小明",
    nickname: "",
    avatar_url: null,
  });
  expect(entry).not.toHaveProperty("value_released_minor");
  expect((await call(admin, adminList))[0]).toHaveProperty(
    "value_released_minor",
  );
  await rows(
    "update cohort_leave_requests set makeup_expires_at=now()-interval '1 day' where id=$1",
    leave.id,
  );
  expect(await call(student, "/me/cohort-leaves")).toContainEqual(
    expect.objectContaining({ id: leave.id, status: "EXPIRED" }),
  );
  await conflict(
    student,
    `/me/cohort-leaves/${leave.id}/book-makeup`,
    { session_id: bookings[1].session_id },
    "MAKEUP_EXPIRED",
  );
}, 30000);

it("serializes simultaneous requests for the last leave and one makeup", async () => {
  const { cohort } = await createCohort(43, { allow_drop_in: true });
  const { bookings } = await call(student, `/cohorts/${cohort.id}/enroll`, {});
  expect(await booking(student, bookings[0].id)).toMatchObject({
    can_cancel: true,
    can_request_leave: true,
  });
  const post = (path: string, payload: object) =>
    app.inject({
      url: "/api/v1" + path,
      method: "POST",
      payload,
      headers: { ...student, "idempotency-key": randomUUID() },
    });
  const requests = await Promise.all(
    [0, 1].map((i) => post(`/bookings/${bookings[i].id}/cohort-leave`, {})),
  );
  expect(requests.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(requests.find((r) => r.statusCode === 409)!.json().error).toBe(
    "LEAVE_LIMIT_REACHED",
  );
  const leave = requests.find((r) => r.statusCode === 200)!.json();
  const targets = [await session(at(45)), await session(at(46))];
  const results = await Promise.all(
    targets.map((a) =>
      post(`/me/cohort-leaves/${leave.id}/book-makeup`, { session_id: a.id }),
    ),
  );
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(results.find((r) => r.statusCode === 409)!.json().error).toBe(
    "MAKEUP_ALREADY_REDEEMED",
  );
  expect(
    await rows(
      "select id from bookings where session_id=any($1::uuid[])",
      targets.map((a) => a.id),
    ),
  ).toHaveLength(1);
}, 30000);

for (const mode of ["POINTS", "DIRECT"] as const) {
  it(`${mode} refunds the original allocation, redeems once and settles the makeup`, async () => {
    const isDirect = mode === "DIRECT";
    const h = isDirect ? direct : student;
    const offset = isDirect ? 35 : 25;
    const { cohort } = await createCohort(offset, {
      pricing_mode: "HYBRID",
      direct_price_minor: "32000",
    });
    const path = `/cohorts/${cohort.id}`;
    let cardId = generalCard;
    if (isDirect) cardId = await pay(await call(h, path + "/order", {}));
    else await call(h, path + "/enroll", {});
    const [first, second] = await rows(
      `select b.* from bookings b join cohort_enrollments ce
      on ce.id=b.cohort_enrollment_id where ce.cohort_id=$1 and ce.payment_mode=$2 order by b.starts_at`,
      cohort.id,
      mode,
    );
    expect(await booking(h, first.id)).toMatchObject({
      cohort_name: cohort.name,
      cohort_id: cohort.id,
      allow_drop_in: false,
      can_cancel: false,
      can_request_leave: true,
    });
    const before = await card(cardId);
    const request = `/bookings/${first.id}/cohort-leave`;
    const key = randomUUID();
    const leave = await call(h, request, {}, 200, "POST", key);
    expect(await call(h, request, {}, 200, "POST", key)).toEqual(leave);
    expect(leave).toMatchObject({
      booking_id: first.id,
      source_card_id: cardId,
      status: "APPROVED",
      makeup_category: "團體",
      points_released: "100",
      value_released_minor: first.value_charged_minor,
      makeup_expires_at: at(offset + 30).toISOString(),
    });
    expect(
      await one(
        "select booked_count from class_sessions where id=$1",
        first.session_id,
      ),
    ).toEqual({ booked_count: 0 });
    expect((await booking(h, first.id)).status).toBe("CANCELLED");
    expect((await booking(h, second.id)).can_request_leave).toBe(false);
    const released = await card(cardId);
    const amount = BigInt(first.value_charged_minor);
    expect(released).toMatchObject({
      balance_points: String(BigInt(before.balance_points) + 100n),
      reserved_points: String(BigInt(before.reserved_points) - 100n),
      available_value_minor: String(
        BigInt(before.available_value_minor) + amount,
      ),
      reserved_value_minor: String(
        BigInt(before.reserved_value_minor) - amount,
      ),
    });
    expect(
      await rows(
        `select l.account from journal_lines l join journal_entries e on e.id=l.entry_id
      where e.source_id=$1 and l.account='REVENUE'`,
        first.id,
      ),
    ).toEqual([]);
    expect(
      await rows(
        "select id from notification_outbox where dedupe_key=$1",
        "cohort_leave_approved:" + leave.id,
      ),
    ).toHaveLength(1);
    await conflict(
      h,
      `/bookings/${second.id}/cohort-leave`,
      {},
      "LEAVE_LIMIT_REACHED",
    );
    const redeem = `/me/cohort-leaves/${leave.id}/book-makeup`;
    expect(
      (await call(h, redeem, { session_id: first.session_id }, 409)).message,
    ).toBe("COHORT_ENROLL_ONLY");
    const cash = await call(admin, "/admin/special-classes", {
      course_id: course,
      scheduled_teacher_id: teacher,
      capacity: 3,
      pricing_mode: "CASH_ONLY",
      direct_price_minor: "16000",
      special_title: "現金特別課",
      starts_at: at(offset + 3).toISOString(),
      ends_at: new Date(at(offset + 3).getTime() + 60 * minute).toISOString(),
    });
    expect((await call(h, redeem, { session_id: cash.id }, 409)).message).toBe(
      "CASH_ONLY_SESSION",
    );
    const different = await one("select id from courses where category='私人'");
    const wrong = await session(at(offset + 2), different.id);
    await conflict(
      h,
      redeem,
      { session_id: wrong.id },
      "MAKEUP_CATEGORY_MISMATCH",
    );
    const far = await session(at(offset + 32));
    await conflict(h, redeem, { session_id: far.id }, "MAKEUP_EXPIRED");
    const target = await session(at(offset + 30));
    const body = { session_id: target.id };
    await call(isDirect ? student : direct, redeem, body, 404);
    if (isDirect) {
      expect(before.expires_at.getTime()).toBeGreaterThanOrEqual(
        at(offset + 31).getTime(),
      );
      await conflict(h, "/bookings", body, "INSUFFICIENT_POINTS");
      await rows(
        "update student_cards set expires_at=$2 where id=$1",
        cardId,
        at(offset + 10),
      );
      await conflict(h, redeem, body, "INSUFFICIENT_POINTS");
      await rows(
        "update student_cards set expires_at=$2 where id=$1",
        cardId,
        before.expires_at,
      );
    }
    expect(await card(cardId)).toEqual(released);
    const result = await call(h, redeem, body);
    expect(result.booking).toMatchObject({
      status: "CONFIRMED",
      session_id: target.id,
      points_charged: "100",
      allocations: [expect.objectContaining({ card_id: cardId })],
    });
    expect(result.leave).toMatchObject({
      status: "REDEEMED",
      makeup_booking_id: result.booking.id,
    });
    expect(await card(cardId)).toEqual(before);
    await conflict(h, redeem, body, "MAKEUP_ALREADY_REDEEMED");
    expect(await call(h, "/me/cohort-leaves")).toContainEqual(
      expect.objectContaining({
        id: leave.id,
        cohort_name: cohort.name,
        course_name: "基礎團課",
        original_starts_at: first.starts_at.toISOString(),
        status: "REDEEMED",
        makeup_booking_id: result.booking.id,
      }),
    );
    const ago = isDirect ? 6 : 3;
    await rows(
      "update class_sessions set starts_at=$2,ends_at=$3 where id=$1",
      target.id,
      new Date(base - ago * 60 * minute),
      new Date(base - (ago - 1) * 60 * minute),
    );
    const adminPath = `/admin/sessions/${target.id}`;
    await call(admin, adminPath + "/attendance", {
      records: [{ booking_id: result.booking.id, status: "ATTENDED" }],
    });
    await call(admin, adminPath + "/complete", {});
    expect((await booking(h, result.booking.id)).status).toBe("ATTENDED");
    expect(
      await one(
        `select l.credit_minor from journal_lines l join journal_entries e on e.id=l.entry_id
      where e.source_id=$1 and l.account='REVENUE'`,
        result.booking.id,
      ),
    ).toEqual({ credit_minor: first.value_charged_minor });
  }, 60000);
}
