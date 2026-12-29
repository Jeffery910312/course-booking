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
