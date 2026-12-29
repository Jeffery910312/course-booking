import { randomUUID } from "node:crypto";
import { pool } from "@booking/db";
import { formatUnits } from "@booking/shared";
import { afterAll, beforeAll, expect, it } from "vitest";
import { renew } from "../apps/api/src/core.ts";
import { build } from "../apps/api/src/server.ts";

if (process.env.ISOLATED_TEST !== "1") throw new Error("Use the isolated dev-pg test runner.");

const app = await build();
const password = "Test-local-5678";
type Headers = Record<string, string>;
let admin: Headers;
let timer: NodeJS.Timeout;

async function call(headers: Headers, route: string, payload?: object, status = 200) {
  const response = await app.inject({
    method: payload ? "POST" : "GET",
    url: "/api/v1" + route,
    headers: { ...headers, "idempotency-key": randomUUID() },
    payload,
  });
  expect(response.statusCode, route + " " + response.body.slice(0, 300)).toBe(status);
  return response.json();
}

async function login(email: string): Promise<Headers> {
  const response = await app.inject({
    method: "POST", url: "/api/v1/auth/login", payload: { email, password },
  });
  expect(response.statusCode).toBe(200);
  return { cookie: "sid=" + response.cookies[0].value, "x-csrf-token": response.json().csrfToken };
}

async function student() {
  const email = randomUUID() + "@wave51b.test";
  const person = await call(admin, "/admin/students", { email, name: email });
  return { email, id: person.id as string, userId: person.user_id as string };
}

async function buy(headers: Headers, points: string, price: string, days: number) {
  const plan = await call(admin, "/admin/card-plans", {
    name: "Wave 5-1B " + days, category: "Wave 5", grant_points: points,
    price_minor: price, activation_mode: "ON_PURCHASE", valid_days: days,
  });
  const order = await call(headers, "/orders", { plan_id: plan.id });
  const result = await call(admin, "/admin/orders/" + order.id + "/confirm-payment", {
    reference: randomUUID(), reason: "Wave 5-1B integration test",
  });
  return result.card_id as string;
}

beforeAll(async () => {
  await renew();
  timer = setInterval(() => void renew(), 9000);
  admin = { ...await login("admin@demo.test"), "x-reauth-password": password };
});

afterAll(async () => {
  clearInterval(timer);
  await app.close();
  await pool.end();
});

it("checks multicar values, conflicting identities, cutover and card export", async () => {
  const alice = await student();
  const bob = await student();
  const source = "WAVE51B-" + randomUUID();
  const legacy = "LEGACY-A";
  const { code } = await call(admin, "/admin/claims/" + alice.userId + "/issue", { reason: "Wave 5-1B" });
  await call({}, "/auth/claim/verify", { code, password });
  const aliceHeaders = await login(alice.email);
  const early = await buy(aliceHeaders, "200", "60000", 30);
  const late = await buy(aliceHeaders, "300", "90000", 60);
  await pool.query(
    `with batch as (insert into migration_batches(source) values($1) returning id)
     insert into external_mappings(source,entity_type,legacy_id,internal_id,batch_id,digest)
     select $1,'students',$2,$3,id,repeat('0',64) from batch`,
    [source, legacy, alice.id],
  );

  // Include any balances seeded by other suites sharing this isolated database.
  const { rows: baseline } = await pool.query(
    `select u.email, sum(c.balance_points)::text as points, sum(c.available_value_minor)::text as value
     from student_cards c join students d on d.id=c.student_id join users u on u.id=d.user_id
     where c.student_id<>$1 and u.status<>'ARCHIVED' and c.status in ('ACTIVE','PENDING_ACTIVATION')
     group by u.email having sum(c.balance_points)>0 or sum(c.available_value_minor)>0`,
    [alice.id],
  );
  const compare = (values: string[], options: Record<string, string> = {}) => call(admin, "/admin/parallel/compare", {
    source, points_scale: "UNITS", value_scale: "MINOR",
    csv: [
      "email,legacy_id,remaining_points,remaining_value",
      ...values, ...baseline.map((r) => [r.email, "", r.points, r.value].join(",")),
    ].join("\n"),
    ...options,
  });
  const drift = await compare([
    [alice.email, legacy, "200", "80000"].join(","),
    [alice.email, legacy, "300", "120000"].join(","),
  ]);
  expect(drift.status).toBe("DRIFT_DETECTED");
  expect(drift.cutover_blockers).toContain("VALUE_DRIFT_PRESENT");
  expect(drift.report).toMatchObject({ value_checked: true, value_drift_count: 1, value_diff_minor: "-50000" });
  expect(drift.report.items[0]).toMatchObject({
    classification: "VALUE_DRIFT", diff_points: "0", legacy_rows_merged: 2,
    legacy_value_minor: "200000", new_value_minor: "150000", value_diff_minor: "-50000",
  });
  const pointDrift = await compare([[alice.email, legacy, "400", "200000"].join(",")]);
  expect(pointDrift.report.items[0]).toMatchObject({
    classification: "POINT_DRIFT", diff_points: "100", value_diff_minor: "-50000",
  });
  const clean = await compare([[alice.email, legacy, "500", "150000"].join(",")]);
  expect(clean.status).toBe("CLEAN");
  expect(clean.report).toMatchObject({ value_checked: true, value_drift_count: 0, value_diff_minor: "0" });
  const csv = (header: string, value: string, convert: (minor: string) => string) => [
    "email,legacy_id,remaining_points," + header,
    [alice.email, legacy, "500", value].join(","),
    ...baseline.map((r) => [r.email, "", r.points, convert(r.value)].join(",")),
  ].join("\n");
  const twd = await call(admin, "/admin/parallel/compare", {
    source, points_scale: "UNITS",
    csv: csv("remaining_value", "1500.00", (value) => formatUnits(BigInt(value))),
  });
  expect(twd.status).toBe("CLEAN");
  const minor = await call(admin, "/admin/parallel/compare", {
    source, points_scale: "UNITS", csv: csv("remaining_value_minor", "150000", (value) => value),
  });
  expect(minor.status).toBe("CLEAN");

  const conflict = await compare([[bob.email.toUpperCase(), legacy, "500", "150000"].join(",")]);
  expect(conflict.status).toBe("DRIFT_DETECTED");
  expect(conflict.report.identity_conflict_count).toBe(1);
  expect(conflict.report.items[0]).toMatchObject({
    classification: "IDENTITY_CONFLICT", student_id: null, csv_line: 2,
    legacy_id_student_id: alice.id, email_student_id: bob.id,
  });
  const status = await call(admin, "/admin/parallel/status");
  expect(status.cutover_blockers).toContain("LATEST_CHECK_HAS_DRIFT");
  expect(status.cutover_blockers).toContain("IDENTITY_CONFLICT_PRESENT");

  const detail = await call(admin, "/admin/parallel/export?kind=students_cards_detail");
  expect(detail.truncated).toBe(false);
  expect(detail.headers).toHaveLength(16);
  const cards = detail.rows.filter((row: string[]) => row[2] === alice.email);
  expect(cards.map((row: string[]) => row.slice(0, 13))).toEqual([
    [early, alice.email, alice.email, legacy, "Wave 5-1B 30", "Wave 5", "ACTIVE", "2.00", "2.00", "0.00", "600.00", "600.00", "0.00"],
    [late, alice.email, alice.email, legacy, "Wave 5-1B 60", "Wave 5", "ACTIVE", "3.00", "3.00", "0.00", "900.00", "900.00", "0.00"],
  ]);
  expect(cards[0][15]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(cards[0][15] < cards[1][15]).toBe(true);
  const limited = await call(admin, "/admin/parallel/export?kind=students_cards_detail&limit=1");
  expect(limited.truncated).toBe(true);
  expect(limited.rows).toHaveLength(1);
  await call(admin, "/admin/parallel/export?kind=students_cards_detail&limit=10001", undefined, 400);
}, 45000);

it("T10 requires three daily value and reservation checks plus a fresh accounting PASS", async () => {
  const { rows: [actor] } = await pool.query("select id from users where email='admin@demo.test'");
  const { rows: balances } = await pool.query(
    `select u.email, coalesce(sum(c.balance_points),0)::text as available_points,
       coalesce(sum(c.reserved_points),0)::text as reserved_points,
       coalesce(sum(c.available_value_minor),0)::text as available_value,
       coalesce(sum(c.reserved_value_minor),0)::text as reserved_value
     from students d join users u on u.id=d.user_id
     left join student_cards c on c.student_id=d.id and c.status in ('ACTIVE','PENDING_ACTIVATION')
     where u.status<>'ARCHIVED' group by u.email`,
  );
  const source = "T10-" + randomUUID();
  const endpoint = "/admin/parallel";
  const pointCsv = [
    "email,remaining_points",
    ...balances.map((r) => [r.email, r.available_points].join(",")),
  ].join("\n");
  const valueCsv = [
    "email,remaining_points,reserved_points,remaining_value_minor,reserved_value_minor",
    ...balances.map((r) => [
      r.email, r.available_points, r.reserved_points, r.available_value, r.reserved_value,
    ].join(",")),
  ].join("\n");

  async function recordDay(daysAgo: number, report: object) {
    await pool.query(
      `insert into parallel_sync_checks
        (check_date, created_at, source, actor_id, total_legacy_students, total_new_students,
         matched_count, drift_count, only_legacy_count, only_new_count,
         legacy_total_points, new_total_points, points_diff, status, report)
       values ((current_timestamp at time zone 'Asia/Taipei')::date - $1::int,
         clock_timestamp(), $2, $3, 1, 1, 1, 0, 0, 0, 0, 0, 0, 'CLEAN', $4)`,
      [daysAgo, source, actor.id, JSON.stringify(report)],
    );
  }
  const summary = {
    CARD_BALANCE: 0, BOOKING: 0, DEFERRED: 0, ORDER_BANK: 0, PAYROLL: 0, HASH_CHAIN: 0,
  };
  await pool.query(
    "insert into reconciliation_runs (result,summary) values ('PASS',$1)",
    [JSON.stringify(summary)],
  );
  const options = { points_scale: "UNITS", value_scale: "MINOR", include_reserved: false };
  const pointsOnly = {
    options, value_checked: false, identity_conflict_count: 0, value_drift_count: 0, value_diff_minor: "0",
  };
  for (const daysAgo of [2, 1]) await recordDay(daysAgo, pointsOnly);
  const compare = (csv: string, include_reserved: boolean, mapping = {}) =>
    call(admin, endpoint + "/compare", { csv, source, ...options, include_reserved, mapping });

  const operational = await compare(pointCsv, false);
  expect(operational).toMatchObject({
    status: "CLEAN", cutover_grade: "OPERATIONAL_CLEAN", cutover_ready: false,
    consecutive_clean_days: 3, consecutive_cutover_days: 0,
  });
  expect(operational.cutover_blockers).toEqual(expect.arrayContaining([
    "VALUE_NOT_CHECKED", "RESERVED_NOT_INCLUDED", "CONSECUTIVE_CUTOVER_DAYS_BELOW_3",
  ]));
  expect(await call(admin, endpoint + "/status")).toMatchObject({
    cutover_grade: "OPERATIONAL_CLEAN", cutover_ready: false,
    cutover_blockers: operational.cutover_blockers,
  });

  // Explicit mappings take precedence and columns mapped to another key are
  // not silently reused. All other standard columns survive a partial mapping.
  const claimed = await compare(valueCsv, true, { name: "remaining_value_minor" });
  expect(claimed.report.value_checked).toBe(false);
  const oneDay = await compare(valueCsv, true, { email: "email", remaining_points: "remaining_points" });
  expect(oneDay).toMatchObject({
    status: "CLEAN", cutover_grade: "NOT_READY", cutover_ready: false, consecutive_cutover_days: 1,
    report: { value_checked: true, value_diff_minor: "0" },
  });
  expect(oneDay.cutover_blockers).toContain("CONSECUTIVE_CUTOVER_DAYS_BELOW_3");

  await recordDay(2, { ...pointsOnly, options: { ...options, include_reserved: true } });
  await recordDay(1, oneDay.report);
  expect(await call(admin, endpoint + "/status")).toMatchObject({
    cutover_grade: "OPERATIONAL_CLEAN", cutover_ready: false,
    consecutive_clean_days: 3, consecutive_cutover_days: 2,
  });
  await recordDay(2, oneDay.report);
  await recordDay(1, { ...oneDay.report, options: { ...oneDay.report.options, value_scale: "TWD" } });
  expect(await call(admin, endpoint + "/status")).toMatchObject({
    cutover_grade: "NOT_READY", consecutive_cutover_days: 1,
  });
  await recordDay(1, oneDay.report);
  const verified = {
    status: "CLEAN", cutover_grade: "CUTOVER_VERIFIED", cutover_ready: true,
    consecutive_clean_days: 3, consecutive_cutover_days: 3, cutover_blockers: [],
  };
  expect(await compare(valueCsv, true, { email: "email" })).toMatchObject(verified);
  const { status: _status, ...dashboard } = verified;
  expect(await call(admin, endpoint + "/status")).toMatchObject(dashboard);

  await pool.query(
    "insert into reconciliation_runs (result,summary) values ('FAIL',$1)",
    [JSON.stringify({ ...summary, CARD_BALANCE: 1 })],
  );
  expect(await call(admin, endpoint + "/status")).toMatchObject({
    cutover_grade: "NOT_READY", cutover_ready: false, consecutive_cutover_days: 3,
    cutover_blockers: ["RECONCILIATION_FAILED"],
  });
}, 45000);
