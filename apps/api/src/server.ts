import Fastify from "fastify";
import cookie from "@fastify/cookie";
import limits from "@fastify/rate-limit";
import spa from "@fastify/static";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { db, pool, schema } from "@booking/db";
import {
  z,
  empty,
  id,
  str,
  Failure,
  fail,
  owned,
  token,
  digest,
  json,
  hash,
  verify,
  tx,
  renew,
  node,
  epoch,
  type Sql,
  type Route,
  type Ctx,
} from "./core.ts";
import { catalog } from "./catalog.ts";
import { sales } from "./sales.ts";
import { bookings } from "./bookings.ts";
import { payroll } from "./payroll.ts";
import { accounting, nightly } from "./accounting.ts";
import { imports } from "./imports.ts";
import { series } from "./series.ts";
import { erpReports } from "./erpReports.ts";
import { line } from "./line.ts";
import { announcements } from "./announcements.ts";
import { cohorts } from "./cohorts.ts";
import { parallel } from "./parallel.ts";
const profile =
  "select u.id,u.email,u.password_hash,t.id teacher_id,d.id student_id,array(select r.code from user_roles ur join roles r on r.id=ur.role_id where ur.user_id=u.id) roles from users u left join teachers t on t.user_id=u.id left join students d on d.user_id=u.id ";
export async function build() {
  const app = Fastify({ bodyLimit: 4 * 1024 * 1024, logger: false });
  await app.register(cookie);
  await app.register(limits, {
    max: process.env.ISOLATED_TEST === "1" ? 5000 : 240,
    timeWindow: "1 minute",
  });
  const secure =
    process.env.NODE_ENV === "production" ||
    process.env.SECURE_COOKIE === "true";
  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof Failure)
      return reply
        .code(err.status)
        .send({ error: err.code, message: err.message });
    if (
      err instanceof z.ZodError ||
      err?.code?.startsWith?.("22") ||
      err instanceof RangeError ||
      err.code?.startsWith?.("CSV_")
    )
      return reply.code(400).send({
        error: "INVALID",
        message:
          err instanceof z.ZodError
            ? err.issues.map((i) => i.path.join(".") + " " + i.code).join(",")
            : "invalid input",
      });
    if (err.statusCode === 429)
      return reply.code(429).send({ error: "RATE_LIMIT" });
    if (err.message === "PERIOD_CLOSED")
      return reply.code(409).send({ error: "PERIOD_CLOSED" });
    if (
      ["23505", "23514", "23503", "23P01", "40001", "40P01", "P0001"].includes(
        err.code,
      )
    )
      return reply.code(409).send({
        error: "CONFLICT",
        message: err.constraint || "transaction rejected",
      });
    if (err.statusCode >= 400 && err.statusCode < 500)
      return reply.code(err.statusCode).send({ error: "INVALID" });
    console.error(req.id, err.code, err.stack?.split("\n").slice(1, 4));
    return reply.code(500).send({ error: "INTERNAL" });
  });
  app.get("/health/live", async () => ({ ok: true }));
  app.get("/health/ready", async (_, reply) => {
    try {
      const rows = await db
        .select({ id: schema.write_leases.id })
        .from(schema.write_leases);
      if (rows.length) return { ok: true };
    } catch {}
    return reply.code(503).send({ ok: false });
  });
  app.get("/health/writer", async (_, reply) => {
    try {
      return await tx(async () => ({ ok: true }));
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });
  const route: Route = (method, path, access, body, fn) => {
    const write = method !== "GET",
      anon = access === "PUBLIC",
      keyed = write && !anon && !path.startsWith("/auth/");
    app.route({
      method,
      url: "/api/v1" + path,
      config: anon
        ? {
            rateLimit: {
              max: process.env.ISOLATED_TEST === "1" ? 500 : 10,
              timeWindow: "1 minute",
            },
          }
        : {},
      handler: async (r, reply) => {
        reply.header("cache-control", "no-store");
        const ref = (r.params as { id?: string }).id;
        if (ref) id.parse(ref);
        const b = body.parse((write ? r.body : r.query) ?? {});
        const result = await tx(
          async (s) => {
            const record = anon
              ? {}
              : await s.maybe(
                  profile.replace("select u.id", "select a.csrf,u.id") +
                    " join auth_sessions a on a.user_id=u.id where a.token_hash=$1 and a.expires_at>now() and u.status='ACTIVE'",
                  digest(r.cookies.sid || ""),
                );
            if (!record) fail("UNAUTHORIZED", 401);
            const { csrf, password_hash, ...u } = record;
            if (!anon) {
              if (access !== "ANY")
                owned(
                  u.roles.includes(access === "FINANCE" ? "ADMIN" : access),
                );
              if (write && csrf !== r.headers["x-csrf-token"])
                fail("CSRF", 403);
              if (access === "FINANCE" && write) {
                const pw = r.headers["x-reauth-password"];
                if (
                  typeof pw !== "string" ||
                  !(await verify(pw, password_hash))
                )
                  fail("REAUTH", 403);
              }
            }
            const key = r.headers["idempotency-key"];
            const request_hash = digest(json([method, r.url, b]));
            if (keyed) {
              if (
                typeof key !== "string" ||
                !/^[-A-Za-z0-9_.:]{8,128}$/.test(key)
              )
                fail("IDEMPOTENCY_REQUIRED", 400);
              await s.rows(
                "select pg_advisory_xact_lock(hashtextextended($1,0))",
                u.id + key,
              );
              const prev = await s.maybe(
                "select * from idempotency_keys where actor_id=$1 and key=$2",
                u.id,
                key,
              );
              if (prev) {
                if (prev.request_hash !== request_hash)
                  fail("IDEMPOTENCY_CONFLICT");
                return prev.response;
              }
            }
            const c: Ctx = { s, u, r, reply, ref: ref || "" };
            const out = await fn(c, b);
            if (write) {
              if (keyed)
                await s.insert("idempotency_keys", {
                  actor_id: u.id,
                  key,
                  request_hash,
                  response: json(
                    path.endsWith("/issue")
                      ? { code: null, issued: true }
                      : out,
                  ),
                });
              await s.insert("audit_logs", {
                actor_id: u.id ?? (out as any)?.user?.id,
                action: method + " " + path,
                ip: r.ip,
                epoch: epoch(),
                reason: (b as any).reason || path,
                detail: {
                  ref,
                  request_hash,
                  before: c.before,
                  after:
                    anon || path.includes("claim")
                      ? undefined
                      : access === "FINANCE" &&
                          !path.includes("import") &&
                          !path.includes("migration")
                        ? JSON.parse(json(out))
                        : ((out as any)?.id ?? (out as any)?.status),
                },
              });
            }
            return out;
          },
          write,
          path === "/admin/reconciliation-runs",
          path.startsWith("/admin/migrations/"),
        );
        return JSON.parse(json(result));
      },
    });
  };
  route("GET", "/ops/status", "ADMIN", empty, async ({ s }) => ({
    node: node(),
    epoch: epoch(),
    lease: await s.one("select * from write_leases where scope='business'"),
  }));
  const email = z.email().toLowerCase(),
    password = z.string().min(12).max(256);
  route(
    "POST",
    "/auth/login",
    "PUBLIC",
    z.strictObject({ email, password: z.string().max(256) }),
    async ({ s, reply }, b) => {
      const row = await s.maybe(
        profile + " where u.email=$1 and u.status='ACTIVE'",
        b.email,
      );
      if (!(await verify(b.password, row?.password_hash)))
        fail("UNAUTHORIZED", 401);
      const { password_hash, ...user } = row;
      const sid = token(),
        csrfToken = token();
      await s.rows(
        "insert into auth_sessions(user_id,token_hash,csrf,expires_at) values($1,$2,$3,now()+interval '12 hours')",
        user.id,
        digest(sid),
        csrfToken,
      );
      reply.setCookie("sid", sid, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure,
        maxAge: 43200,
      });
      return { user, csrfToken };
    },
  );
  route("GET", "/me", "ANY", empty, async ({ r, u, s }) => ({
    user: u,
    csrfToken: (
      await s.one(
        "select csrf from auth_sessions where token_hash=$1",
        digest(r.cookies.sid!),
      )
    ).csrf,
  }));
  route("POST", "/auth/logout", "ANY", empty, async ({ s, r, reply }) => {
    await s.rows(
      "delete from auth_sessions where token_hash=$1",
      digest(r.cookies.sid!),
    );
    reply.clearCookie("sid", { path: "/" });
    return { ok: true };
  });
  route(
    "POST",
    "/auth/claim/request",
    "PUBLIC",
    z.strictObject({ email }),
    async ({ s }, b) => {
      await s.rows(
        "insert into claim_requests(user_id) select id from users where email=$1 and status='PENDING_CLAIM' on conflict do nothing",
        b.email,
      );
      return { ok: true };
    },
  );
  route("GET", "/admin/claims", "ADMIN", empty, async ({ s }) =>
    s.rows(
      "select a.user_id,a.created_at,u.email from claim_requests a join users u on u.id=a.user_id where u.status='PENDING_CLAIM'",
    ),
  );
  route(
    "POST",
    "/admin/claims/:id/issue",
    "FINANCE",
    z.strictObject({ reason: str }),
    async ({ s, ref }) => {
      await s.one(
        "select id from users where id=$1 and status='PENDING_CLAIM' for update",
        ref,
      );
      const code = token();
      await s.rows(
        "update account_claims set used_at=now() where user_id=$1 and used_at is null",
        ref,
      );
      await s.rows(
        "insert into account_claims(user_id,token_hash,expires_at) values($1,$2,now()+interval '15 min')",
        ref,
        digest(code),
      );
      return { code };
    },
  );
  route(
    "POST",
    "/auth/claim/verify",
    "PUBLIC",
    z.strictObject({ code: str, password }),
    async ({ s }, b) => {
      const a = await s.one(
        "update account_claims set used_at=now() where token_hash=$1 and used_at is null and expires_at>now() returning user_id",
        digest(b.code),
      );
      await s.one(
        "update users set password_hash=$2,status='ACTIVE' where id=$1 and status='PENDING_CLAIM' returning id",
        a.user_id,
        await hash(b.password),
      );
      return { ok: true };
    },
  );
  for (const register of [
    catalog,
    sales,
    bookings,
    payroll,
    accounting,
    imports,
    series,
    erpReports,
    announcements,
    cohorts,
    parallel,
  ])
    register(route);
  line(route, app);
  const root = fileURLToPath(new URL("../../web/dist/", import.meta.url));
  if (existsSync(root + "index.html")) {
    await app.register(spa, { root });
    app.setNotFoundHandler((r, reply) =>
      r.method === "GET" &&
      !/^\/(api|health)(\/|$)/.test(r.url) &&
      r.headers.accept?.includes("text/html")
        ? reply.sendFile("index.html")
        : reply.code(404).send({ error: "NOT_FOUND" }),
    );
  }
  return app;
}
export async function start() {
  const app = await build();
  await renew();
  const timer = setInterval(
    () => renew().catch(() => console.error("lease renewal failed")),
    10000,
  );
  const worker = setInterval(
    () => nightly().catch(() => console.error("maintenance deferred")),
    60000,
  );
  try {
    console.log(
      await app.listen({
        host: process.env.HOST || "0.0.0.0",
        port: Number(process.env.PORT || 3000),
      }),
    );
    await new Promise<void>((ok) => {
      process.once("SIGINT", ok);
      process.once("SIGTERM", ok);
    });
  } finally {
    clearInterval(timer);
    clearInterval(worker);
    await app.close();
  }
}
