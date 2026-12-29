import { beforeAll, afterAll, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { pool } from "@booking/db";
import { build } from "../apps/api/src/server.ts";
import { renew, Sql } from "../apps/api/src/core.ts";
import { setLineFetch, enqueueNotification } from "../apps/api/src/line.ts";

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

async function createAndLoginStudent(namePrefix: string) {
  const email = `${namePrefix}-${randomUUID().slice(0, 8)}@example.test`;
  const stu = await call(admin, "/admin/students", {
    email,
    name: namePrefix,
  });
  const { code } = await call(admin, `/admin/claims/${stu.user_id}/issue`, {
    reason: "v02 test",
  });
  await call({}, "/auth/claim/verify", { code, password: pw });
  const headers = await loginEmail(email);
  return { email, student_id: stu.id as string, user_id: stu.user_id as string, headers };
}

async function createAndLoginTeacher(namePrefix: string) {
  const email = `${namePrefix}-${randomUUID().slice(0, 8)}@example.test`;
  const tch = await call(admin, "/admin/teachers", {
    email,
    name: namePrefix,
  });
  const { code } = await call(admin, `/admin/claims/${tch.user_id}/issue`, {
    reason: "v02 teacher test",
  });
  await call({}, "/auth/claim/verify", { code, password: pw });
  const headers = await loginEmail(email);
  return { email, teacher_id: tch.id as string, user_id: tch.user_id as string, headers };
}

function taipeiTodayStr() {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
}

function erpMonthBounds() {
  const today = taipeiTodayStr();
  const [y, m] = today.split("-").map(Number);
  // Use 2 months prior so payroll_runs never collides with v03_core (1 month prior) or p0 (2025-01).
  const startDate = new Date(Date.UTC(y, m - 3, 1));
  const endDate = new Date(Date.UTC(y, m - 2, 1));
  const prevMonthStart = startDate.toISOString().slice(0, 10);
  const prevMonthEnd = endDate.toISOString().slice(0, 10);
  const prevMonthMidIso = `${prevMonthStart.slice(0, 7)}-15T02:00:00.000Z`;
  const prevMonthMidEndIso = `${prevMonthStart.slice(0, 7)}-15T03:00:00.000Z`;
  return { today, prevMonthStart, prevMonthEnd, prevMonthMidIso, prevMonthMidEndIso };
}

beforeAll(async () => {
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await loginEmail("admin@demo.test", true);
  t1 = await loginEmail("teacher@demo.test");
  tid = (await call(t1, "/me")).user.teacher_id;
}, 60000);

afterAll(async () => {
  setLineFetch(null);
  clearInterval(beat);
  await app.close();
  await pool.end();
});

it("verifies all 5 ERP financial reports against real cash/bank/coupon sales, completion, payroll, and rollover", async () => {
  const { today, prevMonthStart, prevMonthEnd, prevMonthMidIso, prevMonthMidEndIso } =
    erpMonthBounds();
  const rangeQs = `?from=${prevMonthStart}&to=${today}`;
  const plBefore = await call(admin, `/admin/erp/income-statement${rangeQs}`);
  const erpTeacher = await createAndLoginTeacher("erp-tch");
  const stu = await createAndLoginStudent("erp-stu");

  // 1. Create a coupon (FIXED_AMOUNT NT$100 = 10000 minor) and card plans
  const couponCode = "ERP" + randomUUID().slice(0, 6).toUpperCase();
  await call(admin, "/admin/coupons", {
    code: couponCode,
    name: "ERP 100 Off",
    discount_type: "FIXED_AMOUNT",
    discount_minor: "10000",
    min_order_minor: "30000",
  });

  const planCash = await call(admin, "/admin/card-plans", {
    name: "ERP Cash Plan",
    grant_points: "500",
    price_minor: "50000",
    activation_mode: "ON_PURCHASE",
    valid_days: 90,
  });
  const planBank = await call(admin, "/admin/card-plans", {
    name: "ERP Bank Plan",
    grant_points: "600",
    price_minor: "60000",
    activation_mode: "ON_PURCHASE",
    valid_days: 60,
  });
  const planSmall = await call(admin, "/admin/card-plans", {
    name: "ERP Rollover Source",
    grant_points: "200",
    price_minor: "20000",
    activation_mode: "ON_PURCHASE",
    valid_days: 20,
  });

  // 2. Cash sale with coupon: subtotal 50000 - discount 10000 = 40000 CASH
  const oCash = await call(stu.headers, "/orders", {
    plan_id: planCash.id,
    coupon_code: couponCode,
  });
  expect(oCash.subtotal_minor).toBe("50000");
  expect(oCash.discount_minor).toBe("10000");
  expect(oCash.total_minor).toBe("40000");
  const { card_id: cashCardId } = await call(
    admin,
    `/admin/orders/${oCash.id}/confirm-payment`,
    { reference: "CASH-" + randomUUID(), reason: "erp cash" },
  );

  // 3. Bank sale via CSV import & green match: 60000 BANK
  const oBank = await call(stu.headers, "/orders", { plan_id: planBank.id });
  const last5 = "88421";
  await call(stu.headers, `/orders/${oBank.id}/payment-proof`, {
    last5,
    transfer_at: new Date().toISOString(),
  });
  const bankRef = "BNK-" + randomUUID();
  const imported = await call(admin, "/admin/bank/import", {
    csv: `tx_date,amount_minor,last5,reference\n${today},60000,${last5},${bankRef}\n`,
  });
  const green = imported.matches.find((m: any) => m.reference === bankRef);
  expect(green.classification).toBe("GREEN_EXACT");
  await call(admin, "/admin/bank/settle-green", { entry_ids: [green.id] });

  // 4. Rollover small card (20000 minor) into cashCardId -> internal_transfers_volume_minor += 20000
  const oSmall = await call(stu.headers, "/orders", { plan_id: planSmall.id });
  const { card_id: smallCardId } = await call(
    admin,
    `/admin/orders/${oSmall.id}/confirm-payment`,
    { reference: "ROLL-" + randomUUID(), reason: "erp rollover src" },
  );
  await call(admin, "/admin/cards/rollover", {
    from_card_id: smallCardId,
    to_card_id: cashCardId,
    reason: "erp rollover test",
  });

  // 5. Book a session, move into previous month, attend & complete -> REVENUE + session_pay_snapshot
  const course = await call(admin, "/admin/courses", {
    name: "ERP Course " + randomUUID().slice(0, 6),
    category: "ERP",
    type: "GROUP",
    duration_minutes: 60,
    capacity: 5,
    points_cost: "100",
  });
  await call(admin, "/admin/pay-rules", {
    teacher_id: erpTeacher.teacher_id,
    course_id: course.id,
    rule_type: "PER_SESSION",
    rate_minor: "15000",
  });
  const futureStart = new Date(Date.now() + 72 * 3600000).toISOString();
  const futureEnd = new Date(Date.now() + 73 * 3600000).toISOString();
  const sess = await call(admin, "/admin/sessions", {
    course_id: course.id,
    scheduled_teacher_id: erpTeacher.teacher_id,
    starts_at: futureStart,
    ends_at: futureEnd,
    capacity: 5,
  });
  const booking = await call(stu.headers, "/bookings", { session_id: sess.id });

  // Move session timestamp to previous month so teacher can complete and payroll can confirm
  await q(
    "update class_sessions set starts_at=$2, ends_at=$3 where id=$1",
    sess.id,
    prevMonthMidIso,
    prevMonthMidEndIso,
  );

  await call(erpTeacher.headers, `/teachers/me/sessions/${sess.id}/attendance`, {
    records: [{ booking_id: booking.id, status: "ATTENDED" }],
  });
  await call(erpTeacher.headers, `/teachers/me/sessions/${sess.id}/complete`, {});

  // 6. Payroll run for dedicated ERP month: add adjustment 5000, calculate, confirm, pay
  const run = await call(admin, "/admin/payroll-runs", {
    period_start: prevMonthStart,
    period_end: prevMonthEnd,
  });
  await call(admin, `/admin/payroll-runs/${run.id}/adjustments`, {
    teacher_id: erpTeacher.teacher_id,
    amount_minor: "5000",
    reason: "ERP bonus",
  });
  const statements = await call(admin, `/admin/payroll-runs/${run.id}/calculate`, {});
  expect(statements.length).toBeGreaterThan(0);
  await call(admin, `/admin/payroll-runs/${run.id}/confirm`, {});
  for (const st of statements) {
    await call(admin, `/admin/payroll-statements/${st.id}/payments`, {
      reference: "PAY-" + randomUUID(),
      note: "ERP salary payout",
    });
  }

  // Report 1: Trial Balance
  const tb = await call(admin, `/admin/erp/trial-balance${rangeQs}`);
  expect(tb.balanced).toBe(true);
  expect(tb.totals.opening_debit_minor).toBe(tb.totals.opening_credit_minor);
  expect(tb.totals.period_debit_minor).toBe(tb.totals.period_credit_minor);
  expect(tb.totals.closing_debit_minor).toBe(tb.totals.closing_credit_minor);
  const availTb = tb.accounts.find((a: any) => a.account === "AVAILABLE");
  expect(availTb).toBeTruthy();

  // Report 2: Income Statement / P&L
  const pl = await call(admin, `/admin/erp/income-statement${rangeQs}`);
  expect(BigInt(pl.recognized_revenue_minor)).toBeGreaterThan(0n);
  expect(BigInt(pl.recognized_revenue_minor)).toBe(
    BigInt(pl.attended_revenue_minor) +
      BigInt(pl.no_show_revenue_minor) +
      BigInt(pl.late_cancel_revenue_minor) +
      BigInt(pl.other_revenue_minor),
  );
  expect(
    BigInt(pl.teacher_session_cost_minor) - BigInt(plBefore.teacher_session_cost_minor),
  ).toBe(15000n);
  expect(BigInt(pl.teacher_base_and_adj_minor)).toBeGreaterThanOrEqual(5000n);
  expect(BigInt(pl.total_payroll_cost_minor)).toBe(
    BigInt(pl.teacher_session_cost_minor) + BigInt(pl.teacher_base_and_adj_minor),
  );
  expect(BigInt(pl.gross_profit_minor)).toBe(
    BigInt(pl.recognized_revenue_minor) - BigInt(pl.total_payroll_cost_minor),
  );
  const cf = pl.cash_flow_memo;
  expect(BigInt(cf.gross_sales_subtotal_minor) - BigInt(cf.coupon_discount_minor)).toBe(
    BigInt(cf.net_cash_in_minor),
  );
  expect(BigInt(cf.cash_in_minor) + BigInt(cf.bank_in_minor)).toBe(
    BigInt(cf.net_cash_in_minor),
  );
  expect(BigInt(cf.coupon_discount_minor)).toBeGreaterThanOrEqual(10000n);
  expect(BigInt(cf.cash_in_minor)).toBeGreaterThanOrEqual(60000n);
  expect(BigInt(cf.bank_in_minor)).toBeGreaterThanOrEqual(60000n);
  expect(BigInt(cf.payroll_paid_out_minor)).toBeGreaterThanOrEqual(20000n);

  // Report 3: Deferred Revenue Rollforward
  const rf = await call(admin, `/admin/erp/deferred-rollforward${rangeQs}`);
  expect(rf.as_of_today).toBe(true);
  expect(rf.variance_minor).toBe("0");
  expect(rf.closing_total_minor).toBe(rf.live_cards_total_minor);
  expect(BigInt(rf.internal_transfers_volume_minor)).toBeGreaterThanOrEqual(20000n);
  const expectedClosing =
    BigInt(rf.opening_total_minor) +
    BigInt(rf.additions_sales_minor) +
    BigInt(rf.additions_opening_migration_minor) -
    BigInt(rf.deductions_revenue_minor) -
    BigInt(rf.deductions_expiry_hold_minor) -
    BigInt(rf.deductions_refund_minor ?? "0") +
    BigInt(rf.other_adjustments_minor);
  expect(BigInt(rf.closing_total_minor)).toBe(expectedClosing);

  // Report 4: Deferred Revenue Aging
  const aging = await call(admin, "/admin/erp/aging");
  expect(aging.buckets).toHaveLength(6);
  const bucketSum = aging.buckets.reduce(
    (acc: bigint, b: any) => acc + BigInt(b.total_value_minor),
    0n,
  );
  expect(bucketSum.toString()).toBe(aging.totals.total_value_minor);
  expect(aging.totals.total_value_minor).toBe(rf.live_cards_total_minor);

  // Report 5: General Ledger (AVAILABLE running balance matches Trial Balance closing)
  const gl = await call(
    admin,
    `/admin/erp/ledger${rangeQs}&account=AVAILABLE&limit=1000`,
  );
  expect(gl.account).toBe("AVAILABLE");
  expect(gl.normal_side).toBe("CREDIT");
  expect(gl.truncated).toBe(false);
  expect(gl.entries.length).toBeGreaterThan(0);
  const lastRunning = BigInt(gl.entries[gl.entries.length - 1].running_balance_minor);
  const tbClosingCreditNet =
    BigInt(availTb.closing_credit_minor) - BigInt(availTb.closing_debit_minor);
  expect(lastRunning).toBe(tbClosingCreditNet);

  // Six-rule accounting health check must pass
  const recon = await call(admin, "/admin/reconciliation-runs", {});
  expect(recon.result).toBe("PASS");
  expect(recon.issues).toEqual([]);
}, 60000);

it("supports LINE OAuth/LIFF auth, binding conflict guards, outbox hooks, dedupe, and push dispatch", async () => {
  const prevEnv = {
    LINE_LOGIN_CHANNEL_ID: process.env.LINE_LOGIN_CHANNEL_ID,
    LINE_LOGIN_CHANNEL_SECRET: process.env.LINE_LOGIN_CHANNEL_SECRET,
    LINE_LIFF_ID: process.env.LINE_LIFF_ID,
    LINE_MESSAGING_CHANNEL_TOKEN: process.env.LINE_MESSAGING_CHANNEL_TOKEN,
    APP_PUBLIC_URL: process.env.APP_PUBLIC_URL,
  };

  try {
    // 1. Unconfigured state
    delete process.env.LINE_LOGIN_CHANNEL_ID;
    delete process.env.LINE_LOGIN_CHANNEL_SECRET;
    delete process.env.LINE_LIFF_ID;
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;

    const cfgOff = await call({}, "/auth/line/config");
    expect(cfgOff).toEqual({
      login_enabled: false,
      liff_enabled: false,
      messaging_enabled: false,
      liff_id: null,
    });
    const startOff = await app.inject({ method: "GET", url: "/api/v1/auth/line/start" });
    expect(startOff.statusCode).toBe(503);
    expect(startOff.json().error).toBe("LINE_NOT_CONFIGURED");
    const liffOff = await app.inject({
      method: "POST",
      url: "/api/v1/auth/line/liff",
      payload: { id_token: "tok" },
    });
    expect(liffOff.statusCode).toBe(503);

    // 2. Configure LINE env vars + mock HTTP calls
    process.env.LINE_LOGIN_CHANNEL_ID = "2000123456";
    process.env.LINE_LOGIN_CHANNEL_SECRET = "super-secret-line-key-0123456789";
    process.env.LINE_LIFF_ID = "2000123456-TestLiff";
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = "line-msg-token-xyz";
    process.env.APP_PUBLIC_URL = "https://studio.example.test";

    const pushCalls: { url: string; retryKey: string | null; auth: string | null; body: any }[] = [];
    const tokenSubjects: Record<string, { sub: string; name: string; picture: string }> = {
      "id-tok-alice": {
        sub: "U_LINE_ALICE_001",
        name: "Line Alice",
        picture: "https://profile.line-scdn.net/alice.jpg",
      },
      "id-tok-unlinked": {
        sub: "U_LINE_STRANGER_999",
        name: "Stranger",
        picture: "https://profile.line-scdn.net/stranger.jpg",
      },
    };

    setLineFetch((async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u === "https://api.line.me/oauth2/v2.1/token") {
        return new Response(JSON.stringify({ id_token: "id-tok-alice" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u === "https://api.line.me/oauth2/v2.1/verify") {
        const params = new URLSearchParams(String(init?.body ?? ""));
        const idToken = params.get("id_token") ?? "";
        const nonce = params.get("nonce");
        const profile = tokenSubjects[idToken];
        if (!profile) {
          return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
        }
        return new Response(
          JSON.stringify({ ...profile, ...(nonce ? { nonce } : {}) }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u === "https://api.line.me/v2/bot/message/push") {
        const headers = new Headers(init?.headers);
        pushCalls.push({
          url: u,
          retryKey: headers.get("x-line-retry-key"),
          auth: headers.get("authorization"),
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return new Response(JSON.stringify({ sentMessages: [{ id: "m1" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error("Unexpected external fetch: " + u);
    }) as typeof fetch);

    const cfgOn = await call({}, "/auth/line/config");
    expect(cfgOn).toEqual({
      login_enabled: true,
      liff_enabled: true,
      messaging_enabled: true,
      liff_id: "2000123456-TestLiff",
    });

    // 3. OAuth state guard
    const startRes = await app.inject({
      method: "GET",
      url: "/api/v1/auth/line/start?mode=login",
    });
    expect(startRes.statusCode).toBe(200);
    expect(startRes.json().authorize_url).toContain("https://access.line.me/oauth2/v2.1/authorize");
    const oauthCookie = startRes.cookies.find((c) => c.name === "line_oauth");
    expect(oauthCookie).toBeTruthy();

    const badStateRes = await app.inject({
      method: "GET",
      url: "/api/v1/auth/line/callback?code=abc&state=tampered-state",
      headers: { cookie: `line_oauth=${oauthCookie!.value}` },
    });
    expect(badStateRes.statusCode).toBe(400);
    expect(badStateRes.json().error).toBe("INVALID_STATE");

    // 4. Unlinked LIFF login rejected with 401 LINE_NOT_LINKED
    const unlinkedLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/line/liff",
      payload: { id_token: "id-tok-unlinked", mode: "login" },
    });
    expect(unlinkedLogin.statusCode).toBe(401);
    expect(unlinkedLogin.json().error).toBe("LINE_NOT_LINKED");

    // 5. Link Alice via LIFF; Bob cannot steal the same LINE sub (409)
    const alice = await createAndLoginStudent("line-alice");
    const bob = await createAndLoginStudent("line-bob");

    const linkRes = await call(alice.headers, "/auth/line/liff", {
      id_token: "id-tok-alice",
      mode: "link",
    });
    expect(linkRes.linked).toBe(true);
    expect(linkRes.display_name).toBe("Line Alice");

    const meLine = await call(alice.headers, "/me/line");
    expect(meLine.linked).toBe(true);
    expect(meLine.display_name).toBe("Line Alice");

    const stealRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/line/liff",
      headers: bob.headers,
      payload: { id_token: "id-tok-alice", mode: "link" },
    });
    expect(stealRes.statusCode).toBe(409);

    // 6. Linked LIFF login issues sid cookie & csrf_token
    const liffLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/line/liff",
      payload: { id_token: "id-tok-alice", mode: "login" },
    });
    expect(liffLogin.statusCode).toBe(200);
    const liffSid = liffLogin.cookies.find((c) => c.name === "sid");
    expect(liffSid?.httpOnly).toBe(true);
    expect(liffLogin.json().user.id).toBe(alice.user_id);
    expect(liffLogin.json().csrf_token).toBeTruthy();

    const meViaLiff = await call({ cookie: `sid=${liffSid!.value}` }, "/me");
    expect(meViaLiff.user.id).toBe(alice.user_id);

    // 7. Business outbox hooks (ORDER_FULFILLED + BOOKING_CONFIRMED) + dedupe + dispatch
    const plan = await call(admin, "/admin/card-plans", {
      name: "LINE Plan",
      grant_points: "300",
      price_minor: "30000",
      activation_mode: "ON_PURCHASE",
      valid_days: 90,
    });
    const oAlice = await call(alice.headers, "/orders", { plan_id: plan.id });
    await call(admin, `/admin/orders/${oAlice.id}/confirm-payment`, {
      reference: "LINE-A-" + randomUUID(),
      reason: "cash",
    });
    const oBob = await call(bob.headers, "/orders", { plan_id: plan.id });
    await call(admin, `/admin/orders/${oBob.id}/confirm-payment`, {
      reference: "LINE-B-" + randomUUID(),
      reason: "cash",
    });

    const course = await call(admin, "/admin/courses", {
      name: "LINE Yoga " + randomUUID().slice(0, 6),
      category: "LINE",
      type: "GROUP",
      duration_minutes: 60,
      capacity: 5,
      points_cost: "100",
    });
    const lineTeacher = await createAndLoginTeacher("line-tch");
    const sess = await call(admin, "/admin/sessions", {
      course_id: course.id,
      scheduled_teacher_id: lineTeacher.teacher_id,
      starts_at: new Date(Date.now() + 96 * 3600000).toISOString(),
      ends_at: new Date(Date.now() + 97 * 3600000).toISOString(),
      capacity: 5,
    });
    const bkAlice = await call(alice.headers, "/bookings", { session_id: sess.id });

    // Verify dedupe_key prevents duplicate insertion
    const c = await pool.connect();
    try {
      const s = new Sql(c);
      const dup = await enqueueNotification(s, {
        user_id: alice.user_id,
        event_type: "BOOKING_CONFIRMED",
        dedupe_key: "booking_confirmed:" + bkAlice.id,
        title: "dup",
        body: "dup",
      });
      expect(dup).toBe(false);
    } finally {
      c.release();
    }

    // Dispatch pending notifications (Alice -> SENT via mock Push API, Bob -> SKIPPED_UNLINKED)
    const dispatchRes = await call(admin, "/admin/notifications/dispatch", {
      limit: 200,
    });
    expect(dispatchRes.configured).toBe(true);
    expect(dispatchRes.sent).toBeGreaterThanOrEqual(2); // ORDER_FULFILLED + BOOKING_CONFIRMED for Alice
    expect(dispatchRes.skipped_unlinked).toBeGreaterThanOrEqual(1); // ORDER_FULFILLED for Bob

    const aliceNotifs = await q(
      "select id, event_type, status, sent_at from notification_outbox where user_id=$1 order by created_at",
      alice.user_id,
    );
    expect(aliceNotifs.map((n: any) => n.event_type)).toEqual(
      expect.arrayContaining(["ORDER_FULFILLED", "BOOKING_CONFIRMED"]),
    );
    for (const n of aliceNotifs) {
      expect(n.status).toBe("SENT");
      expect(n.sent_at).toBeTruthy();
      const push = pushCalls.find((p) => p.retryKey === n.id);
      expect(push).toBeTruthy();
      expect(push!.auth).toBe("Bearer line-msg-token-xyz");
      expect(push!.body.to).toBe("U_LINE_ALICE_001");
    }

    const bobNotifs = await q(
      "select status from notification_outbox where user_id=$1",
      bob.user_id,
    );
    expect(bobNotifs.length).toBeGreaterThanOrEqual(1);
    expect(bobNotifs.every((n: any) => n.status === "SKIPPED_UNLINKED")).toBe(true);

    const statusRes = await call(admin, "/admin/line/status");
    expect(statusRes.linked_users_count).toBeGreaterThanOrEqual(1);
    expect(statusRes.notifications.SENT).toBeGreaterThanOrEqual(2);
    expect(statusRes.notifications.SKIPPED_UNLINKED).toBeGreaterThanOrEqual(1);

    const notifList = await call(admin, "/admin/notifications?status=SENT&limit=50");
    expect(notifList.some((n: any) => n.email === alice.email)).toBe(true);

    // 8. Unlink LINE
    const unlinkRes = await call(alice.headers, "/me/line", undefined, randomUUID(), 200, "DELETE");
    expect(unlinkRes).toEqual({ unlinked: true });
    const meLineAfter = await call(alice.headers, "/me/line");
    expect(meLineAfter.linked).toBe(false);
  } finally {
    setLineFetch(null);
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}, 45000);

it("enforces announcement audience isolation, schedule windows, pinning, broadcast_line, edit and delete", async () => {
  const stu = await createAndLoginStudent("ann-stu");
  const teacherMe = await call(t1, "/me");

  // Link both stu and teacher to LINE directly to verify broadcast_line audience filtering
  await q(
    `insert into external_identities(user_id, provider, provider_subject, display_name)
     values ($1, 'LINE', $2, 'Ann Stu'), ($3, 'LINE', $4, 'Ann Teacher')
     on conflict (user_id, provider) do update set provider_subject=excluded.provider_subject`,
    stu.user_id,
    "U_ANN_STU_" + randomUUID().slice(0, 6),
    teacherMe.user.id,
    "U_ANN_TCH_" + randomUUID().slice(0, 6),
  );

  const tag = randomUUID().slice(0, 6);
  const allAnn = (
    await call(admin, "/admin/announcements", {
      title: `ALL-${tag}`,
      body: "General announcement",
      audience: "ALL",
      level: "INFO",
      pinned: false,
    })
  ).announcement;

  const stuCreate = await call(admin, "/admin/announcements", {
    title: `STU-PIN-${tag}`,
    body: "Students only promo",
    audience: "STUDENTS",
    level: "PROMO",
    pinned: true,
    broadcast_line: true,
  });
  const stuAnn = stuCreate.announcement;
  expect(stuCreate.queued_notifications).toBeGreaterThanOrEqual(1);

  // broadcast_line for STUDENTS must enqueue for stu but NOT for teacher
  const stuOutbox = await q(
    "select id from notification_outbox where dedupe_key=$1",
    `announcement:${stuAnn.id}:${stu.user_id}`,
  );
  const tchOutbox = await q(
    "select id from notification_outbox where dedupe_key=$1",
    `announcement:${stuAnn.id}:${teacherMe.user.id}`,
  );
  expect(stuOutbox).toHaveLength(1);
  expect(tchOutbox).toHaveLength(0);

  const tchAnn = (
    await call(admin, "/admin/announcements", {
      title: `TCH-${tag}`,
      body: "Teachers only warning",
      audience: "TEACHERS",
      level: "WARNING",
      pinned: false,
    })
  ).announcement;

  const futureAnn = (
    await call(admin, "/admin/announcements", {
      title: `FUTURE-${tag}`,
      body: "Not started yet",
      audience: "ALL",
      starts_at: new Date(Date.now() + 24 * 3600000).toISOString(),
    })
  ).announcement;

  const expiredAnn = (
    await call(admin, "/admin/announcements", {
      title: `EXPIRED-${tag}`,
      body: "Already expired",
      audience: "ALL",
      starts_at: new Date(Date.now() - 48 * 3600000).toISOString(),
      ends_at: new Date(Date.now() - 24 * 3600000).toISOString(),
    })
  ).announcement;

  // Audience & schedule filtering
  const stuVisible = (await call(stu.headers, "/announcements")).filter((a: any) =>
    a.title.includes(tag),
  );
  expect(stuVisible.map((a: any) => a.title)).toEqual([
    `STU-PIN-${tag}`, // pinned first!
    `ALL-${tag}`,
  ]);

  const tchVisible = (await call(t1, "/announcements")).filter((a: any) =>
    a.title.includes(tag),
  );
  expect(tchVisible.map((a: any) => a.title)).toEqual([
    `TCH-${tag}`,
    `ALL-${tag}`,
  ]);

  const adminVisible = (await call(admin, "/announcements")).filter((a: any) =>
    a.title.includes(tag),
  );
  expect(adminVisible.map((a: any) => a.title)).toEqual([
    `STU-PIN-${tag}`,
    `TCH-${tag}`,
    `ALL-${tag}`,
  ]);

  // Admin list sees all 5 including future & expired + created_by_email
  const adminAll = (await call(admin, "/admin/announcements")).filter((a: any) =>
    a.title.includes(tag),
  );
  expect(adminAll).toHaveLength(5);
  expect(adminAll[0].created_by_email).toBe("admin@demo.test");

  // Edit & Delete
  const patched = await call(
    admin,
    `/admin/announcements/${allAnn.id}`,
    { title: `ALL-EDITED-${tag}`, pinned: true },
    randomUUID(),
    200,
    "PATCH",
  );
  expect(patched.title).toBe(`ALL-EDITED-${tag}`);
  expect(patched.pinned).toBe(true);

  const deleted = await call(
    admin,
    `/admin/announcements/${tchAnn.id}`,
    undefined,
    randomUUID(),
    200,
    "DELETE",
  );
  expect(deleted).toEqual({ deleted: true, id: tchAnn.id });

  const audit = await one(
    "select * from audit_logs where action='DELETE /admin/announcements/:id' and detail->>'ref'=$1 order by seq desc limit 1",
    tchAnn.id,
  );
  expect(audit).toBeTruthy();

  // Clean up test announcements so nothing interferes if other tests run
  for (const id of [allAnn.id, stuAnn.id, futureAnn.id, expiredAnn.id]) {
    await call(admin, `/admin/announcements/${id}`, undefined, randomUUID(), 200, "DELETE");
  }
}, 30000);
