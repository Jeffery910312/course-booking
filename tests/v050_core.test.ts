import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";

async function isolateDatabase() {
  if (process.env.ISOLATED_TEST !== "1") throw Error("Use npm.cmd test");
  const url = new URL(process.env.DATABASE_URL!);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/postgres")
    throw Error("Expected temporary PG");
  const client = new Client({ connectionString: url.href });
  await client.connect();
  try {
    await client.query("create database wave7_core");
  } finally {
    await client.end();
  }
  url.pathname = "/wave7_core";
  process.env.DATABASE_URL = url.href;
}

// @booking/db captures DATABASE_URL at import time. Do not import any module
// using that pool until CREATE DATABASE and the URL change have both finished.
await isolateDatabase();
const { migrate, pool } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew, digest, Sql } = await import("../apps/api/src/core.ts");

const { nightly, check } = await import("../apps/api/src/accounting.ts");
const app = await build();
const pw = "Test-local-5678";
type H = Record<string, string>;
let admin: H, student: H, ops: H, finance: H;
let teacher: string,
  course: string,
  sid: string,
  plan: string,
  beat: NodeJS.Timeout;
const q = async (sql: string, ...args: unknown[]) =>
  (await pool.query(sql, args)).rows;
const one = async (sql: string, ...args: unknown[]) =>
  (await q(sql, ...args))[0];
const future = (days: number) =>
  new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

async function call(
  h: H,
  path: string,
  body?: object,
  status = 200,
  key: string = randomUUID(),
) {
  const r = await app.inject({
    method: body ? "POST" : "GET",
    url: "/api/v1" + path,
    headers: { ...h, "idempotency-key": key },
    payload: body,
  });
  expect(r.statusCode, path + " " + r.body.slice(0, 240)).toBe(status);
  return r.json();
}
async function login(name: string, password = pw): Promise<H> {
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email: name + "@demo.test", password },
  });
  expect(r.statusCode).toBe(200);
  return {
    cookie: "sid=" + r.cookies[0].value,
    "x-csrf-token": r.json().csrfToken,
    "x-reauth-password": password,
  };
}
async function account(name: string, role: string) {
  const u = await one(
    "insert into users(email,password_hash) select $1,password_hash from users where email='student@demo.test' returning id",
    name + "@demo.test",
  );
  await call(admin, "/admin/users/" + u.id + "/roles", {
    roles: [role],
    reason: "initial access",
  });
  return login(name);
}
async function healthy() {
  const run = await call(admin, "/admin/reconciliation-runs", {});
  expect(run.issues).toEqual([]);
  expect(run.result).toBe("PASS");
  expect(Object.keys(run.summary)).toHaveLength(6);
  expect((await call(admin, "/admin/erp/trial-balance")).balanced).toBe(true);
}
beforeAll(async () => {
  expect((await one("select current_database() db")).db).toBe("wave7_core");
  await migrate();
  const seedModule = "../scripts/seed.mjs";
  await (await import(seedModule)).seed();
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await login("admin");
  student = await login("student");
  sid = (await call(student, "/me")).user.student_id;
  teacher = (await one("select id from teachers order by created_at limit 1"))
    .id;
  course = (await one("select id from courses where points_cost=100")).id;
  plan = (await one("select id from card_plans where plan_kind='GENERAL'")).id;
  ops = await account("operations", "OPS_ADMIN");
  finance = await account("finance", "FINANCE_ADMIN");
}, 120000);
afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
});

const reason = "Wave 7 check";
const day = 86400000;
const purchase = (student_id: string) =>
  call(finance, "/admin/orders/cash-checkout", {
    plan_id: plan,
    student_id,
    reference: randomUUID(),
    reason,
  });
const card = (id: string) => one("select * from student_cards where id=$1", id);
const postings = () =>
  one(
    "select (select count(*) from card_ledger) ledger,(select count(*) from journal_entries) journals",
  );
async function books() {
  await healthy();
  const roll = await call(finance, "/admin/erp/deferred-rollforward");
  expect(roll.variance_minor).toBe("0");
  const aging = await call(finance, "/admin/erp/aging");
  expect(aging.buckets).toHaveLength(6);
  expect(aging.variance_minor).toBe("0");
  expect(aging.live_cards_total_minor).toBe(roll.live_cards_total_minor);
  expect(aging.totals.total_value_minor).toBe(roll.live_cards_total_minor);
  expect(
    aging.buckets
      .reduce(
        (n: bigint, x: { total_value_minor: string }) =>
          n + BigInt(x.total_value_minor),
        0n,
      )
      .toString(),
  ).toBe(roll.live_cards_total_minor);
  return aging;
}
it("detects a frozen card without an active freeze in CARD_BALANCE", async () => {
  const owner = await register("audit@demo.test");
  const { card_id } = await purchase(owner.student.id);
  const db = await pool.connect();
  try {
    await db.query("begin");
    await db.query("update student_cards set status='FROZEN' where id=$1", [
      card_id,
    ]);
    const run = await check(new Sql(db));
    expect(run.result).toBe("FAIL");
    expect(run.issues).toContainEqual(
      expect.objectContaining({
        rule_code: "CARD_BALANCE",
        entity_id: card_id,
      }),
    );
  } finally {
    await db.query("rollback");
    db.release();
  }
  await books();
}, 90000);

it("limits public registration to ten attempts per minute and exposes teacher-course management to operations", async () => {
  for (let attempt = 1; attempt <= 11; attempt++) {
    const reply = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      remoteAddress: "192.0.2.65",
      payload: {},
    });
    expect(reply.statusCode).toBe(attempt === 11 ? 429 : 400);
  }
  await call(ops, "/admin/teacher-courses");
  await call(finance, "/admin/teacher-courses", undefined, 403);
});

const meeting = (d: number) => ({
  course_id: course,
  scheduled_teacher_id: teacher,
  capacity: 3,
  starts_at: future(d) + "T02:00:00Z",
  ends_at: future(d) + "T03:00:00Z",
});
async function register(email: string) {
  const result = await app.inject({
    method: "POST",
    url: "/api/v1/auth/register",
    remoteAddress: "192.0.2.17",
    payload: {
      email,
      password: pw,
      name: "新學員",
      waiver_accepted: true,
      waiver_version: 1,
      health_note: "膝蓋",
      emergency_contact_name: "家人",
      emergency_contact_phone: "123",
    },
  });
  expect(result.statusCode, result.body).toBe(200);
  const response = result.json();
  const cookie = result.cookies.find((x) => x.name === "sid");
  expect(cookie?.httpOnly).toBe(true);
  const h = { cookie: "sid=" + cookie!.value, "x-csrf-token": response.csrf };
  return { h, ...response };
}
it("freezes only unreserved credit, preserves postings and extends one day on early resume", async () => {
  const { card_id } = await purchase(sid);
  const base = "/admin/cards/" + card_id;
  const a = await call(ops, "/admin/sessions", meeting(22));
  const book = () => call(student, "/bookings", { session_id: a.id });
  const booking = await book();
  const input = { freeze_days: 15, reason };
  expect(await call(finance, base + "/freeze", input, 409)).toMatchObject({
    error: "RESERVED_POINTS",
  });
  await call(student, "/bookings/" + booking.id + "/cancel", {});
  const original = await card(card_id),
    before = await postings();
  await call(ops, base + "/freeze", input, 403);
  const noPassword = { ...finance };
  delete noPassword["x-reauth-password"];
  await call(noPassword, base + "/freeze", input, 403);
  await call(finance, base + "/freeze", { ...input, freeze_days: 181 }, 400);
  const key = randomUUID();
  const frozen = await call(finance, base + "/freeze", input, 200, key);
  expect(await call(finance, base + "/freeze", input, 200, key)).toEqual(
    frozen,
  );
  expect(frozen.card).toMatchObject({
    status: "FROZEN",
    balance_points: original.balance_points,
    available_value_minor: original.available_value_minor,
  });
  expect(
    Date.parse(frozen.freeze.planned_resume_at) -
      Date.parse(frozen.freeze.frozen_at),
  ).toBe(15 * day);
  expect((await call(finance, base + "/freeze", input, 409)).error).toBe(
    "CARD_INACTIVE",
  );
  expect(await postings()).toEqual(before);
  const aging = await books();
  expect(aging.frozen_summary).toMatchObject({
    card_count: 1,
    total_value_minor: original.available_value_minor,
  });
  expect(
    (await call(student, "/bookings", { session_id: a.id }, 409)).error,
  ).toBe("INSUFFICIENT_POINTS");
  const target = await register("transfer-target@demo.test");
  await call(
    finance,
    "/admin/cards/transfer",
    {
      from_card_id: card_id,
      to_student_id: target.student.id,
      points: "1",
      reason,
    },
    409,
  );
  await call(finance, base + "/refund", { reason }, 404);
  const second = await purchase(sid);
  await call(
    finance,
    "/admin/cards/rollover",
    { from_card_id: card_id, to_card_id: second.card_id, reason },
    409,
  );
  await call(finance, "/admin/cards/expire", {});
  expect((await card(card_id)).status).toBe("FROZEN");
  await call(ops, base + "/unfreeze", { reason }, 403);
  const beforeResume = await postings();
  const result = await call(finance, base + "/unfreeze", { reason });
  expect(result).toMatchObject({
    extended_days: 1,
    card: { status: "ACTIVE" },
    freeze: { status: "RESUMED", resume_reason: reason },
  });
  expect(Date.parse(result.card.expires_at)).toBe(
    original.expires_at.getTime() + day,
  );
  expect(await postings()).toEqual(beforeResume);
  const extensions = await q(
    "select * from card_extensions where card_id=$1",
    card_id,
  );
  expect(extensions).toMatchObject([
    {
      old_expiry: original.expires_at,
      new_expiry: new Date(result.card.expires_at),
      reason: "解凍展延(1天)：" + reason,
    },
  ]);
  await expect(
    q("delete from card_extensions where card_id=$1", card_id),
  ).rejects.toThrow(/append only/);
  await expect(
    q("update card_freezes set reason='invalid' where id=$1", result.freeze.id),
  ).rejects.toThrow(/invalid freeze transition/);
  for (const h of [ops, finance])
    expect(await call(h, base + "/freezes")).toEqual([result.freeze]);
  await call(student, base + "/freezes", undefined, 403);
  await call(finance, base + "/unfreeze", { reason }, 409);
  // Explicitly exclude the other card so the reservation must use the resumed one.
  await call(finance, "/admin/cards/" + second.card_id + "/freeze", input);
  const again = await book();
  expect(again.allocations[0].card_id).toBe(card_id);
  await call(student, "/bookings/" + again.id + "/cancel", {});
  await call(finance, "/admin/cards/" + second.card_id + "/unfreeze", {
    reason,
  });
  await books();
}, 120000);

it("keeps past original expiry out of EXPIRED and nightly resumes exactly once at the day cap", async () => {
  const { card_id } = await purchase(sid);
  const actor = (await call(finance, "/me")).user.id;
  // A historical fixture avoids changing immutable freeze timestamps or the server clock.
  const f = await one(
    `with frozen as (
   update student_cards set valid_from=now()-interval '30 days',expires_at=now()-interval '2 days',status='FROZEN'
   where id=$1 returning id,expires_at)
   insert into card_freezes(card_id,old_expiry,actor_id,frozen_at,planned_resume_at,reason)
   select id,expires_at,$2,now()-interval '5 days',now()-interval '1 day','medical' from frozen returning *`,
    card_id,
    actor,
  );
  const before = await postings();
  await call(admin, "/admin/cards/expire", {});
  expect((await card(card_id)).status).toBe("FROZEN");
  const aging = await books();
  expect(
    aging.buckets.find((x: { bucket: string }) => x.bucket === "EXPIRED")
      .total_value_minor,
  ).toBe("0");
  expect(aging.frozen_summary.card_count).toBe(1);
  await nightly();
  await nightly();
  expect(await postings()).toEqual(before);
  const resumed = await card(card_id);
  expect(resumed.status).toBe("ACTIVE");
  expect(resumed.expires_at.getTime()).toBe(f.old_expiry.getTime() + 4 * day);
  expect(
    await q("select * from card_extensions where card_id=$1", card_id),
  ).toHaveLength(1);
  expect(
    await one("select * from card_freezes where id=$1", f.id),
  ).toMatchObject({
    status: "RESUMED",
    resume_reason: "SCHEDULED_AUTO_UNFREEZE",
    resume_actor_id: actor,
  });
  expect((await books()).frozen_summary.card_count).toBe(0);
}, 90000);

it("traces converted and rolled credit to their own payments and rejects mixing transferred credit", async () => {
  const owner = await register("workshop@demo.test");
  const session = await call(ops, "/admin/special-classes", {
    ...meeting(43),
    special_title: "Workshop",
    pricing_mode: "CASH_ONLY",
    direct_price_minor: "20000",
    points_cost_override: "100",
  });
  const order = await call(
    owner.h,
    "/special-classes/" + session.id + "/order",
    {},
  );
  const sale = await call(
    finance,
    "/admin/orders/" + order.id + "/confirm-payment",
    { reference: randomUUID(), reason },
  );
  const root = { root_payment_id: sale.payment_id, root_order_id: order.id };
  expect(await card(sale.card_id)).toMatchObject({
    ...root,
    reserved_points: "100",
  });
  await call(admin, "/admin/sessions/" + session.id + "/cancel", { reason });
  const dst = await call(
    finance,
    "/admin/cards/" + sale.card_id + "/convert-to-general",
    { valid_days: 90, reason },
  );
  expect(await card(dst.card_id)).toMatchObject({
    ...root,
    order_item_id: null,
    balance_points: "100",
    available_value_minor: "20000",
  });
  const path = "/admin/cards/" + dst.card_id + "/refund";
  const pay = async (id: string) =>
    call(finance, "/admin/refunds/" + id + "/pay", {
      method: "BANK",
      reference: randomUUID(),
      reason,
    });
  const partial = await call(finance, path, { points: "25", reason });
  expect(partial).toMatchObject({
    order_id: order.id,
    payment_id: sale.payment_id,
    amount_minor: "5000",
  });
  await books();
  expect((await pay(partial.id)).status).toBe("PAID");
  const rest = await call(finance, path, { reason });
  expect(rest).toMatchObject({
    payment_id: sale.payment_id,
    amount_minor: "15000",
  });
  await call(finance, path, { points: "1", reason }, 409);
  expect(
    (
      await call(
        finance,
        "/admin/cards/" + dst.card_id + "/freeze",
        { freeze_days: 1, reason },
        409,
      )
    ).error,
  ).toBe("EMPTY_CARD");
  // Refill the same card with unrelated credit. The original payment is fully committed,
  // including the approved part that has not yet been paid.
  const fresh = await purchase(owner.student.id);
  await call(finance, "/admin/cards/rollover", {
    from_card_id: fresh.card_id,
    to_card_id: dst.card_id,
    reason,
  });
  const next = await call(finance, path, { points: "1", reason });
  expect(next.payment_id).toBe(fresh.payment_id);
  expect(next.requests).toBeUndefined();
  await pay(next.id);
  await pay(rest.id);
  expect((await call(finance, path, { points: "1", reason })).payment_id).toBe(
    fresh.payment_id,
  );
  expect(
    (
      await one(
        "select sum(amount_minor) total from refunds where payment_id=$1",
        sale.payment_id,
      )
    ).total,
  ).toBe("20000");
  const recipient = await register("recipient@demo.test");
  const transfer = await call(finance, "/admin/cards/transfer", {
    from_card_id: dst.card_id,
    to_student_id: recipient.student.id,
    points: "100",
    reason,
  });
  expect(await card(transfer.to_card_id)).toMatchObject({
    root_order_id: null,
    root_payment_id: null,
  });
  const purchased = await purchase(recipient.student.id);
  expect(
    (
      await call(
        finance,
        "/admin/cards/rollover",
        {
          from_card_id: transfer.to_card_id,
          to_card_id: purchased.card_id,
          reason,
        },
        409,
      )
    ).error,
  ).toBe("MIXED_REFUND_SOURCE");
  await call(
    finance,
    "/admin/cards/" + transfer.to_card_id + "/refund",
    { reason },
    404,
  );
  await books();
}, 120000);

it("requires current waiver consent, issues only student credentials and preserves immutable signatures", async () => {
  const current = await call({}, "/public/waiver");
  expect(current.version).toBe(1);
  const payload = {
    name: "Student",
    email: "signer@demo.test",
    password: pw,
    waiver_accepted: true,
  };
  const url = "/auth/register";
  try {
    vi.stubEnv("ALLOW_SELF_REGISTRATION", "false");
    expect((await call({}, url, payload, 403)).error).toBe(
      "REGISTRATION_DISABLED",
    );
  } finally {
    vi.unstubAllEnvs();
  }
  await call({}, url, { ...payload, roles: ["ADMIN"] }, 400);
  await call({}, url, { ...payload, waiver_accepted: false }, 400);
  expect(
    (await call({}, url, { ...payload, waiver_version: 2 }, 409)).error,
  ).toBe("WAIVER_VERSION_MISMATCH");
  const signed = await register(payload.email);
  expect(signed.user.roles).toEqual(["STUDENT"]);
  expect(signed.student).toMatchObject({
    health_note: "膝蓋",
    emergency_contact_name: "家人",
    emergency_contact_phone: "123",
  });
  expect(signed.waiver).toMatchObject({
    template_id: current.id,
    student_id: signed.student.id,
    version: 1,
    content_digest: digest(current.content),
    ip: "192.0.2.17",
  });
  expect((await call(signed.h, "/me")).user).toEqual(signed.user);
  expect((await call(signed.h, "/me/waiver")).needs_signing).toBe(false);
  await call(signed.h, "/admin/students", undefined, 403);
  expect(
    (
      await call(
        {},
        url,
        { ...payload, email: payload.email.toUpperCase() },
        409,
      )
    ).error,
  ).toBe("EMAIL_EXISTS");
  await expect(
    q("update student_waivers set ip='changed' where id=$1", signed.waiver.id),
  ).rejects.toThrow(/append only/);
  await expect(
    q("delete from student_waivers where id=$1", signed.waiver.id),
  ).rejects.toThrow(/append only/);
  expect(await call(student, "/me/waiver")).toMatchObject({
    needs_signing: true,
    signed: null,
  });
  expect(
    (await call(student, "/me/waiver/sign", { version: 2 }, 409)).error,
  ).toBe("WAIVER_VERSION_MISMATCH");
  const sign = () => call(student, "/me/waiver/sign", { version: 1 });
  const [a, b] = await Promise.all([sign(), sign()]);
  expect(a).toEqual(b);
  expect(await call(student, "/me/waiver")).toMatchObject({
    needs_signing: false,
    signed: { id: a.id },
  });
  expect(
    await q("select id from student_waivers where student_id=$1", sid),
  ).toHaveLength(1);
}, 90000);

it("serializes first-time orders across student and desk, releases the coupon on cancellation and blocks existing card holders", async () => {
  const member = await register("trial@demo.test");
  const trial = await call(finance, "/admin/card-plans", {
    name: "Trial",
    activation_mode: "ON_PURCHASE",
    grant_points: "100",
    price_minor: "9000",
    valid_days: 30,
    first_time_only: true,
  });
  expect(trial.first_time_only).toBe(true);
  const coupon = await call(finance, "/admin/coupons", {
    code: "TRIAL7",
    name: "New member",
    discount_type: "FIXED_AMOUNT",
    discount_minor: "1000",
    max_redemptions: 1,
  });
  const input = { plan_id: trial.id, coupon_code: coupon.code };
  const desk = { ...input, student_id: member.student.id };
  expect((await call(member.h, "/orders/preview", input)).total_minor).toBe(
    "8000",
  );
  expect((await call(ops, "/admin/orders/preview", desk)).total_minor).toBe(
    "8000",
  );
  const submit = (h: H, path: string, payload: object) =>
    app.inject({
      method: "POST",
      url: "/api/v1" + path,
      payload,
      headers: { ...h, "idempotency-key": randomUUID() },
    });
  const results = await Promise.all([
    submit(member.h, "/orders", input),
    submit(ops, "/admin/orders", { ...desk, reason }),
  ]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(results.find((r) => r.statusCode === 409)!.json().error).toBe(
    "FIRST_TIME_ONLY",
  );
  const order = results.find((r) => r.statusCode === 200)!.json();
  expect((await call(member.h, "/orders/preview", input, 409)).error).toBe(
    "FIRST_TIME_ONLY",
  );
  expect((await call(ops, "/admin/orders/preview", desk, 409)).error).toBe(
    "FIRST_TIME_ONLY",
  );
  expect(
    (
      await call(
        finance,
        "/admin/orders/cash-checkout",
        { ...desk, reason, reference: randomUUID() },
        409,
      )
    ).error,
  ).toBe("FIRST_TIME_ONLY");
  await call(member.h, "/orders/" + order.id + "/cancel", {});
  expect(
    await one("select redeemed_count from coupons where id=$1", coupon.id),
  ).toEqual({ redeemed_count: 0 });
  expect(
    await q("select id from coupon_releases where order_id=$1", order.id),
  ).toHaveLength(1);
  const next = await call(member.h, "/orders", input);
  expect(next.total_minor).toBe("8000");
  expect((await call(member.h, "/orders", input, 409)).error).toBe(
    "FIRST_TIME_ONLY",
  );
  // A student with only a transferred card has no purchase orders.
  const holder = await register("holder@demo.test");
  const source = await purchase(sid);
  await call(finance, "/admin/cards/transfer", {
    from_card_id: source.card_id,
    to_student_id: holder.student.id,
    points: "100",
    reason,
  });
  expect(
    (await call(holder.h, "/orders/preview", { plan_id: trial.id }, 409)).error,
  ).toBe("FIRST_TIME_ONLY");
  await books();
}, 120000);
