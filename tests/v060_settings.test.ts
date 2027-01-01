import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";

async function isolateDatabase() {
  if (process.env.ISOLATED_TEST !== "1")
    throw Error("Use the isolated dev-pg test runner");
  const url = new URL(process.env.DATABASE_URL!);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/postgres")
    throw Error("Expected temporary PG");
  const client = new Client({ connectionString: url.href });
  await client.connect();
  try {
    await client.query("create database wave8_settings");
  } finally {
    await client.end();
  }
  url.pathname = "/wave8_settings";
  vi.stubEnv("DATABASE_URL", url.href);
}

// @booking/db captures DATABASE_URL at import time.
await isolateDatabase();
const { migrate, pool } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew, digest } = await import("../apps/api/src/core.ts");
const app = await build();
const pw = "Test-local-5678";
type Headers = Record<string, string>;
let admin: Headers,
  system: Headers,
  ops: Headers,
  finance: Headers,
  student: Headers,
  teacher: Headers;
let beat: NodeJS.Timeout;
const studio = "/admin/settings",
  publicStudio = "/public/settings",
  templates = "/admin/waiver-templates";
const revision = {
  title: "安全同意書第二版",
  content: "我已詳閱教室安全事項與預約取消規範。",
};

async function request(
  headers: Headers,
  path: string,
  body?: object,
  status = 200,
  key: string = randomUUID(),
) {
  const r = await app.inject({
    method: body === undefined ? "GET" : path === studio ? "PATCH" : "POST",
    url: "/api/v1" + path,
    headers: { ...headers, "idempotency-key": key },
    payload: body,
  });
  expect(r.statusCode, path + " " + r.body.slice(0, 240)).toBe(status);
  return r.json();
}

async function login(name: string): Promise<Headers> {
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email: name + "@demo.test", password: pw },
  });
  expect(r.statusCode).toBe(200);
  return {
    cookie: "sid=" + r.cookies[0].value,
    "x-csrf-token": r.json().csrfToken,
  };
}
async function manager(name: string, role: string) {
  const {
    rows: [account],
  } = await pool.query(
    "insert into users(email,password_hash) select $1,password_hash from users where email='student@demo.test' returning id",
    [name + "@demo.test"],
  );
  await request(
    { ...admin, "x-reauth-password": pw },
    "/admin/users/" + account.id + "/roles",
    { roles: [role], reason: "initial access" },
  );
  return login(name);
}
beforeAll(async () => {
  expect((await pool.query("select current_database() db")).rows[0].db).toBe(
    "wave8_settings",
  );
  await migrate();
  const seedModule = "../scripts/seed.mjs";
  await (await import(seedModule)).seed();
  await renew();
  beat = setInterval(() => void renew(), 9000);
  admin = await login("admin");
  student = await login("student");
  teacher = await login("teacher");
  system = await manager("system", "SYSTEM_ADMIN");
  ops = await manager("operations", "OPS_ADMIN");
  finance = await manager("finance", "FINANCE_ADMIN");
}, 120000);
afterAll(async () => {
  clearInterval(beat);
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

it("publishes only the public settings fields and enforces the anonymous read limit", async () => {
  const initial = await request({}, publicStudio);
  expect(initial).toMatchObject({
    studio_name: "日常教室",
    logo_style: "BRAND",
    logo_text: "",
    theme_preset: "FOREST",
    booking_cancel_hours_default: 12,
  });
  expect(initial).not.toHaveProperty("updated_by");
  expect(initial).not.toHaveProperty("id");
  expect(await request(admin, studio)).toEqual({
    ...initial,
    id: 1,
    updated_by: null,
  });
  for (let i = 1; i <= 121; i++) {
    const r = await app.inject({
      method: "GET",
      url: "/api/v1" + publicStudio,
      remoteAddress: "192.0.2.11",
    });
    expect(r.statusCode, "read " + i).toBe(i === 121 ? 429 : 200);
  }
}, 30000);

it("separates settings and waiver permissions and requires CSRF and idempotency", async () => {
  for (const h of [ops, finance]) {
    await request(h, studio);
    await request(h, studio, { studio_name: "越權" }, 403);
    await request(h, templates, revision, 403);
  }
  await request(ops, templates);
  await request(finance, templates, undefined, 403);
  for (const h of [student, teacher]) {
    await request(h, studio, undefined, 403);
    await request(h, studio, { studio_name: "越權" }, 403);
    await request(h, templates, undefined, 403);
    await request(h, templates, revision, 403);
  }
  await request(
    { cookie: admin.cookie },
    studio,
    { studio_name: "未驗證" },
    403,
  );
  await request({ cookie: system.cookie }, templates, revision, 403);
  const missing = await app.inject({
    method: "PATCH",
    url: "/api/v1" + studio,
    headers: admin,
    payload: { studio_name: "缺少鍵值" },
  });
  expect(missing.statusCode).toBe(400);
  expect(missing.json().error).toBe("IDEMPOTENCY_REQUIRED");
});

it("validates all input before persisting, including an explicit null on a custom theme", async () => {
  const original = await request(admin, studio);
  const invalid = [
    {},
    { studio_name: "  " },
    { studio_name: "a".repeat(61) },
    { studio_subtitle: "a".repeat(121) },
    { custom_primary_hex: "red" },
    { custom_accent_hex: "#fff;color:red" },
    { custom_primary_hex: "#123456;background:url(x)" },
    { theme_preset: "NEON" },
    { default_color_mode: "BRIGHT" },
    { logo_style: "<svg>" },
    { logo_text: "123456789" },
    { border_radius_style: "10px" },
    { contact_phone: "0".repeat(61) },
    { contact_address: "a".repeat(201) },
    { business_hours: "a".repeat(201) },
    { announcement_banner: "a".repeat(241) },
    { booking_cancel_hours_default: -1 },
    { booking_cancel_hours_default: 721 },
    { booking_cancel_hours_default: 1.5 },
    { updated_by: randomUUID() },
    { studio_name: "override", id: 2 },
  ];
  for (const patch of invalid) await request(admin, studio, patch, 400);
  expect(
    (
      await request(
        system,
        studio,
        { theme_preset: "CUSTOM", custom_primary_hex: null },
        400,
      )
    ).error,
  ).toBe("CUSTOM_THEME_COLOR_REQUIRED");
  expect(
    (await request(system, studio, { theme_preset: "CUSTOM" }, 400)).error,
  ).toBe("CUSTOM_THEME_COLOR_REQUIRED");
  expect(await request(admin, studio)).toEqual(original);
  await expect(
    pool.query("delete from studio_settings where id=1"),
  ).rejects.toThrow(/append only/);
  await expect(pool.query("truncate studio_settings")).rejects.toThrow(
    /append only/,
  );
});

it("locks the official brand icon in both the API and PostgreSQL", async () => {
  for (const patch of [{ logo_style: "MONOGRAM" }, { logo_text: "MG" }])
    expect((await request(admin, studio, patch, 400)).error).toBe("INVALID");
  for (const sql of [
    "update studio_settings set logo_style='MONOGRAM' where id=1",
    "update studio_settings set logo_text='MG' where id=1",
  ])
    await expect(pool.query(sql)).rejects.toMatchObject({
      code: "23514",
      constraint: "studio_logo_locked",
    });
});

it("merges admin and system changes, normalizes hex and audits each write only once", async () => {
  const before = await request(admin, studio);
  const config = {
    studio_name: "  微光教室  ",
    studio_subtitle: "瑜伽與呼吸",
    theme_preset: "PLUM",
    custom_primary_hex: " #ab10cf ",
    default_color_mode: "DARK",
    border_radius_style: "BALANCED",
    contact_phone: " 02-1234-5678 ",
    contact_address: "台北市",
    business_hours: "週二到週日",
    announcement_banner: "歡迎光臨",
    booking_cancel_hours_default: 0,
  };
  const key = randomUUID();
  const first = await request(admin, studio, config, 200, key);
  expect(first).toMatchObject({
    ...config,
    studio_name: "微光教室",
    contact_phone: "02-1234-5678",
    custom_primary_hex: "#AB10CF",
    updated_by: (await request(admin, "/me")).user.id,
  });
  expect(await request(admin, studio, config, 200, key)).toEqual(first);
  await request(admin, studio, { studio_name: "不同內容" }, 409, key);
  const second = await request(system, studio, {
    theme_preset: "CUSTOM",
    custom_accent_hex: "#c0ffee",
    border_radius_style: "SHARP",
    booking_cancel_hours_default: 720,
  });
  const systemId = (await request(system, "/me")).user.id;
  expect(second).toMatchObject({
    studio_name: "微光教室",
    theme_preset: "CUSTOM",
    custom_primary_hex: "#AB10CF",
    custom_accent_hex: "#C0FFEE",
    border_radius_style: "SHARP",
    updated_by: systemId,
    booking_cancel_hours_default: 720,
  });
  const { updated_by, id, ...visible } = second;
  expect(await request({}, publicStudio)).toEqual(visible);
  expect(
    (await request(admin, studio, { custom_primary_hex: null }, 400)).error,
  ).toBe("CUSTOM_THEME_COLOR_REQUIRED");
  expect(await request(ops, studio)).toEqual(second);
  const logs = await pool.query(
    "select actor_id,detail from audit_logs where action='PATCH /admin/settings' order by seq",
  );
  expect(logs.rows).toHaveLength(2);
  expect(logs.rows[0].detail.before).toEqual(before);
  expect(logs.rows[1].actor_id).toBe(systemId);
  expect(logs.rows[1].detail.before).toEqual(first);
  const reset = await request(system, studio, {
    theme_preset: "FOREST",
    custom_primary_hex: null,
    custom_accent_hex: null,
  });
  expect(reset.custom_primary_hex).toBeNull();
  expect(reset.custom_accent_hex).toBeNull();
});

it("preserves the v1 signature and requires a new signature on publication", async () => {
  const v1 = await request({}, "/public/waiver");
  expect(v1.version).toBe(1);
  const signature = await request(student, "/me/waiver/sign", { version: 1 });
  expect(signature.content_digest).toBe(digest(v1.content));
  expect((await request(student, "/me/waiver")).needs_signing).toBe(false);
  for (const body of [
    { ...revision, title: " " },
    { ...revision, title: "a".repeat(121) },
    { ...revision, content: "too short" },
    { ...revision, content: "a".repeat(20001) },
    { ...revision, version: 42 },
  ]) {
    await request(system, templates, body, 400);
  }
  const key = randomUUID();
  const v2 = await request(system, templates, revision, 200, key);
  expect(v2).toMatchObject({
    ...revision,
    version: 2,
    signed_count: 0,
    active: true,
  });
  expect(await request(system, templates, revision, 200, key)).toEqual(v2);
  expect(await request({}, "/public/waiver")).toMatchObject({
    ...revision,
    id: v2.id,
    version: 2,
  });
  expect(await request(student, "/me/waiver")).toMatchObject({
    current: { version: 2 },
    signed: signature,
    needs_signing: true,
  });
  expect(await request(ops, templates)).toEqual([
    v2,
    { ...v1, active: false, signed_count: 1 },
  ]);
  const audit = await pool.query(
    "select actor_id,detail from audit_logs where action='POST /admin/waiver-templates'",
  );
  expect(audit.rows).toHaveLength(1);
  expect(audit.rows[0].actor_id).toBe((await request(system, "/me")).user.id);
  expect(audit.rows[0].detail.after).toBe(v2.id);
  expect(
    (await request(student, "/me/waiver/sign", { version: 1 }, 409)).error,
  ).toBe("WAIVER_VERSION_MISMATCH");
  const signed = await request(student, "/me/waiver/sign", { version: 2 });
  expect(signed.content_digest).toBe(digest(revision.content));
  expect(await request(student, "/me/waiver")).toMatchObject({
    needs_signing: false,
    signed,
  });
  expect(await request(admin, templates)).toEqual([
    { ...v2, signed_count: 1 },
    { ...v1, active: false, signed_count: 1 },
  ]);
  const old = await pool.query("select * from student_waivers where id=$1", [
    signature.id,
  ]);
  expect(JSON.parse(JSON.stringify(old.rows))).toEqual([signature]);
});

it("serializes concurrent publishers and keeps exactly one active version", async () => {
  const [latest] = await request(admin, templates);
  const results = await Promise.all([
    request(admin, templates, { ...revision, title: "甲" }),
    request(system, templates, { ...revision, title: "乙" }),
  ]);
  expect(results.map((x) => x.version).sort((a, b) => a - b)).toEqual([
    latest.version + 1,
    latest.version + 2,
  ]);
  const all = await request(system, templates);
  expect(all.filter((x: { active: boolean }) => x.active)).toEqual([all[0]]);
  expect(all[0].version).toBe(latest.version + 2);
  expect((await request({}, "/public/waiver")).id).toBe(all[0].id);
});
