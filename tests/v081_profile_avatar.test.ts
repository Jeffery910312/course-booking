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
    await client.query("create database wave13_profile");
  } finally {
    await client.end();
  }
  url.pathname = "/wave13_profile";
  vi.stubEnv("DATABASE_URL", url.href);
}

// @booking/db captures DATABASE_URL at import time.
await isolateDatabase();
const { migrate, pool } = await import("@booking/db");
const { build } = await import("../apps/api/src/server.ts");
const { renew } = await import("../apps/api/src/core.ts");
const app = await build();
const pw = "Test-local-5678";
type Headers = Record<string, string>;
const { setLineFetch } = await import("../apps/api/src/line.ts");
let beat: NodeJS.Timeout;
beforeAll(async () => {
  expect((await pool.query("select current_database() db")).rows[0].db).toBe(
    "wave13_profile",
  );
  await migrate();
  const seedModule = "../scripts/seed.mjs";
  await (await import(seedModule)).seed();
  await renew();
  beat = setInterval(() => void renew(), 9000);
}, 120000);
afterAll(async () => {
  clearInterval(beat);
  setLineFetch(null);
  await app.close();
  await pool.end();
  vi.unstubAllEnvs();
});

async function auth(login: string, register = false) {
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/" + (register ? "register" : "login"),
    payload: {
      email: login + "@demo.test",
      password: pw,
      ...(register
        ? { name: "林本名", nickname: " 小名 ", waiver_accepted: true }
        : {}),
    },
  });
  expect(r.statusCode, r.body.slice(0, 200)).toBe(200);
  const { user, csrfToken } = r.json();
  const headers: Headers = {
    cookie: "sid=" + r.cookies.find((c) => c.name === "sid")!.value,
    "x-csrf-token": csrfToken,
  };
  for (const field of [
    "password_hash",
    "credential_version",
    "avatar_data_url",
  ])
    expect(user).not.toHaveProperty(field);
  expect(await request(headers, "/me")).toEqual({ user, csrfToken });
  return { user, headers };
}
async function request(
  h: Headers,
  path: string,
  body?: object,
  status = 200,
  key: string = randomUUID(),
) {
  const r = await app.inject({
    method: body ? "PATCH" : path === "/me/line" ? "DELETE" : "GET",
    url: "/api/v1" + path,
    headers: { ...h, "idempotency-key": key },
    payload: body,
  });
  expect(r.statusCode, path + " " + r.body.slice(0, 200)).toBe(status);
  return r.json();
}
const patch = (h: Headers, body: object, status = 200, key?: string) =>
  request(h, "/me/account", body, status, key);

it("returns the same safe profile at registration, login and session lookup", async () => {
  const { user, headers } = await auth("real", true);
  expect(user).toMatchObject({
    real_name: "林本名",
    nickname: "小名",
    display_name: "小名",
    avatar_mode: "DEFAULT",
    avatar_url: null,
    line_linked: false,
    line_picture_url: null,
    roles: ["STUDENT"],
  });
  expect((await auth("real")).user).toEqual(user);
  expect((await patch(headers, { nickname: "  " })).user.display_name).toBe(
    "林本名",
  );
  for (const invalid of [
    {},
    { real_name: " " },
    { nickname: "n".repeat(61) },
    { real_name: "n".repeat(121) },
    { roles: ["ADMIN"] },
  ])
    expect((await patch(headers, invalid, 400)).error).toBe("INVALID");
  await patch(
    { ...headers, "x-csrf-token": "wrong" },
    { nickname: "test" },
    403,
  );
  await patch(headers, { nickname: "test" }, 400, "");
}, 30000);

it.each([
  ["student", "林學員", "學生"],
  ["teacher", "陳教師", "老師"],
  ["admin", "黃管理", "櫃檯"],
])(
  "synchronizes %s names and audits only once on replay",
  async (login, name, nick) => {
    const { user, headers } = await auth(login);
    if (login === "admin") expect(user.display_name).toBe("admin");
    const changes = { real_name: " " + name + " ", nickname: nick };
    const key = randomUUID();
    const saved = await patch(headers, changes, 200, key);
    expect(saved.user).toMatchObject({
      id: user.id,
      real_name: name,
      nickname: nick,
      display_name: nick,
    });
    expect(await patch(headers, changes, 200, key)).toEqual(saved);
    expect((await request(headers, "/me")).user).toEqual(saved.user);
    const result = await pool.query(
      `select u.real_name,u.nickname,d.name student,t.name teacher,
    (select count(*)::int from audit_logs where actor_id=u.id and action='PATCH /me/account') audits
    from users u left join students d on d.user_id=u.id left join teachers t on t.user_id=u.id
    where u.id=$1`,
      [user.id],
    );
    expect(result.rows[0]).toEqual({
      real_name: name,
      nickname: nick,
      student: login === "student" ? name : null,
      teacher: login === "teacher" ? name : null,
      audits: 1,
    });
  },
);

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAANSURBVBhXY/jPwPAfAAUAAf+mXJtdAAAAAElFTkSuQmCC";
const jpeg =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD50ooor8MP9Uz/2Q==";
const webp =
  "data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==";

it("checks canonical base64, MIME-specific magic bytes and the decoded 128 KiB limit", async () => {
  const { headers, user } = await auth("avatar", true);
  expect((await patch(headers, { avatar_mode: "CUSTOM" }, 400)).error).toBe(
    "AVATAR_IMAGE_REQUIRED",
  );
  for (const image of [png, jpeg, webp]) {
    const saved = await patch(headers, { avatar_data_url: image });
    expect(saved.user).toMatchObject({
      avatar_mode: "CUSTOM",
      avatar_url: image,
    });
    expect((await request(headers, "/me")).user).toEqual(saved.user);
  }
  expect((await auth("avatar")).user.avatar_url).toBe(webp);
  const bytes = Buffer.alloc(131073);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  for (const image of [
    "data:image/svg+xml;base64,PHN2Zy8+",
    "data:text/html;base64,PGgxPg==",
    "data:image/gif;base64,R0lGODlh",
    "data:image/png;base64,SGVsbG8=",
    "data:image/webp;base64,UklGRgAAAAA=",
    "https://example.org/avatar.png",
    png.replace("png", "jpeg"),
    png + "=",
    webp.slice(0, -1),
    "",
    "data:image/png;base64," + bytes.toString("base64"),
    "data:image/png;base64," + "A".repeat(200000),
  ])
    expect((await patch(headers, { avatar_data_url: image }, 400)).error).toBe(
      "INVALID_AVATAR_IMAGE",
    );
  expect((await request(headers, "/me")).user.avatar_url).toBe(webp);
  expect((await patch(headers, { avatar_data_url: null }, 400)).error).toBe(
    "AVATAR_IMAGE_REQUIRED",
  );
  expect(
    (await patch(headers, { avatar_mode: "DEFAULT", avatar_data_url: null }))
      .user.avatar_url,
  ).toBeNull();
  const logs = await pool.query(
    "select detail from audit_logs where actor_id=$1 and action='PATCH /me/account'",
    [user.id],
  );
  expect(logs.rows).toHaveLength(4);
  expect(JSON.stringify(logs.rows)).not.toContain("data:image");
}, 30000);

const photo = "https://profile.line-scdn.net/test.jpg";
it.each([true, false])(
  "restores the right mode on unlink (saved custom image %s)",
  async (custom) => {
    const { user, headers } = await auth("unlink" + custom, true);
    const line = { avatar_mode: "LINE" };
    expect((await patch(headers, line, 409)).error).toBe("LINE_NOT_LINKED");
    if (custom) await patch(headers, { avatar_data_url: png });
    await pool.query(
      "insert into external_identities(user_id,provider,provider_subject) values($1,'LINE',$2)",
      [user.id, randomUUID()],
    );
    expect((await patch(headers, line, 409)).error).toBe(
      "LINE_AVATAR_UNAVAILABLE",
    );
    for (const picture of ["http://example.com/x", "https://", photo]) {
      await pool.query(
        "update external_identities set picture_url=$1 where user_id=$2",
        [picture, user.id],
      );
      if (picture !== photo)
        expect((await patch(headers, line, 409)).error).toBe(
          "LINE_AVATAR_UNAVAILABLE",
        );
    }
    const { user: saved } = await patch(headers, line);
    expect(saved).toMatchObject({
      ...line,
      avatar_url: photo,
      line_picture_url: photo,
      line_linked: true,
    });
    expect((await request(headers, "/me")).user).toEqual(saved);
    await request(headers, "/me/line");
    expect((await request(headers, "/me")).user).toMatchObject({
      avatar_mode: custom ? "CUSTOM" : "DEFAULT",
      avatar_url: custom ? png : null,
      line_picture_url: null,
      line_linked: false,
    });
  },
);

it("refreshes linked profiles on LIFF and OAuth login without losing omitted fields", async () => {
  const { user, headers } = await auth("sync", true);
  const sub = randomUUID();
  await pool.query(
    `insert into external_identities(user_id,provider,provider_subject,picture_url)
    values($1,'LINE',$2,$3)`,
    [user.id, sub, photo],
  );
  await patch(headers, { avatar_mode: "LINE" });
  vi.stubEnv("LINE_LOGIN_CHANNEL_ID", "1234567");
  vi.stubEnv("LINE_LOGIN_CHANNEL_SECRET", "wave13-profile-test-secret");
  const liffPicture = photo + "?v=2",
    oauthPicture = photo + "?v=3";
  setLineFetch(async (url, init) => {
    if (String(url).endsWith("/token"))
      return Response.json({ id_token: "oauth-login-id-token" });
    const params = new URLSearchParams(String(init?.body));
    const nonce = params.get("nonce");
    return Response.json(
      nonce
        ? { sub, nonce, picture: oauthPicture }
        : { sub, name: "LINE 新名", picture: liffPicture },
    );
  });
  try {
    const liff = await app.inject({
      method: "POST",
      url: "/api/v1/auth/line/liff",
      payload: { id_token: "liff-login-id-token" },
    });
    expect(liff.statusCode, liff.body).toBe(200);
    expect(liff.json().user).toMatchObject({
      id: user.id,
      display_name: "小名",
      avatar_url: liffPicture,
    });
    expect(liff.json().user).toEqual((await request(headers, "/me")).user);
    const start = await app.inject({
      method: "GET",
      url: "/api/v1/auth/line/start?mode=login",
    });
    const state = new URL(start.json().authorize_url).searchParams.get("state");
    const cookie = start.cookies.find((c) => c.name === "line_oauth")!;
    const callback = await app.inject({
      method: "GET",
      url: "/api/v1/auth/line/callback?format=json&code=test&state=" + state,
      headers: { cookie: "line_oauth=" + cookie.value },
    });
    expect(callback.statusCode, callback.body).toBe(200);
    expect(callback.json().user).toMatchObject({
      id: user.id,
      avatar_url: oauthPicture,
    });
    expect(callback.json().user).toEqual((await request(headers, "/me")).user);
    expect(
      (
        await pool.query(
          "select display_name,picture_url from external_identities where user_id=$1",
          [user.id],
        )
      ).rows[0],
    ).toEqual({ display_name: "LINE 新名", picture_url: oauthPicture });
  } finally {
    setLineFetch(null);
  }
});

it("rejects all logo fields including unchanged values and keeps both reads compatible", async () => {
  const { headers } = await auth("admin");
  for (const patch of [
    { logo_style: "BRAND" },
    { logo_text: "" },
    { studio_name: "修改", logo_style: "SPARK" },
  ])
    expect((await request(headers, "/admin/settings", patch, 400)).error).toBe(
      "INVALID",
    );
  const locked = { logo_style: "BRAND", logo_text: "" };
  expect(await request(headers, "/admin/settings")).toMatchObject(locked);
  expect(await request({}, "/public/settings")).toMatchObject(locked);
});
