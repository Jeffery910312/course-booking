import Fastify from "fastify";
import cookie from "@fastify/cookie";
import limits from "@fastify/rate-limit";
import spa from "@fastify/static";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pool } from "@booking/db";
import {
  z,
  empty,
  id,
  str,
  Failure,
  fail,
  ensure,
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
  clientIp,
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
import { line, dispatchPendingNotifications } from "./line.ts";
import { announcements } from "./announcements.ts";
import { cohorts } from "./cohorts.ts";
import { parallel } from "./parallel.ts";
import { refunds } from "./refunds.ts";

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;
const loginFailures = new Map<string, { count: number; resetAt: number }>();

export function resetLoginFailures() {
  loginFailures.clear();
}

function checkLoginLockout(email: string) {
  const now = Date.now();
  const entry = loginFailures.get(email);
  if (!entry) return;
  if (entry.resetAt <= now) {
    loginFailures.delete(email);
    return;
  }
  if (entry.count >= LOGIN_MAX_FAILURES) {
    fail("RATE_LIMIT", 429, "TOO_MANY_LOGIN_ATTEMPTS");
  }
}

function recordLoginFailure(email: string) {
  const now = Date.now();
  const entry = loginFailures.get(email);
  if (!entry || entry.resetAt <= now) {
    loginFailures.set(email, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearLoginFailure(email: string) {
  loginFailures.delete(email);
}

const profile =
  "select u.id,u.email,u.password_hash,t.id teacher_id,d.id student_id,array(select r.code from user_roles ur join roles r on r.id=ur.role_id where ur.user_id=u.id) roles from users u left join teachers t on t.user_id=u.id left join students d on d.user_id=u.id ";
export async function build() {
  const trustProxy = process.env.TRUST_PROXY === "false" ? false : "loopback";
  const app = Fastify({
    bodyLimit: 4 * 1024 * 1024,
    logger: false,
    trustProxy,
  });
  await app.register(cookie);
  await app.register(limits, {
    max: process.env.ISOLATED_TEST === "1" ? 5000 : 240,
    timeWindow: "1 minute",
    keyGenerator: (req) => clientIp(req),
  });
  const secure =
    process.env.NODE_ENV === "production" ||
    process.env.SECURE_COOKIE === "true";
  const cookieOpts = {
    path: "/",
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
  };
  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    reply.header(
      "permissions-policy",
      "camera=(), microphone=(), geolocation=()",
    );
    if (secure) {
      reply.header(
        "strict-transport-security",
        "max-age=31536000; includeSubDomains",
      );
    }
    return payload;
  });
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
      const lease = (
        await pool.query(
          `select state,
                  (holder_node_id=$1 and epoch=$2 and state='ACTIVE' and lease_until>clock_timestamp()) as writer
           from write_leases where scope='business'`,
          [node(), epoch()],
        )
      ).rows[0];
      if (lease) {
        return {
          ok: true,
          writer: Boolean(lease.writer),
          state: String(lease.state),
        };
      }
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
              const maskSecretCode =
                path.endsWith("/issue") || path.endsWith("/reset-password");
              if (keyed)
                await s.insert("idempotency_keys", {
                  actor_id: u.id,
                  key,
                  request_hash,
                  response: json(
                    maskSecretCode ? { code: null, issued: true } : out,
                  ),
                });
              await s.insert("audit_logs", {
                actor_id: u.id ?? (out as any)?.user?.id,
                action: method + " " + path,
                ip: clientIp(r),
                epoch: epoch(),
                reason: (b as any).reason || path,
                detail: {
                  ref,
                  request_hash,
                  before: c.before,
                  after:
                    anon || path.includes("claim") || maskSecretCode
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
  const loginBody = z.strictObject({
    email,
    password: z.string().max(256),
  });
  app.route({
    method: "POST",
    url: "/api/v1/auth/login",
    config: {
      rateLimit: {
        max: process.env.ISOLATED_TEST === "1" ? 500 : 10,
        timeWindow: "1 minute",
      },
    },
    handler: async (r, reply) => {
      reply.header("cache-control", "no-store");
      const b = loginBody.parse(r.body ?? {});
      checkLoginLockout(b.email);

      // Step 1: read-only lookup outside write transaction
      const row = await tx(
        (s) =>
          s.maybe(
            profile + " where u.email=$1 and u.status='ACTIVE'",
            b.email,
          ),
        false,
      );

      // Step 2: scrypt strictly outside any DB transaction
      const ok = await verify(b.password, row?.password_hash ?? null);
      if (!ok) {
        recordLoginFailure(b.email);
        await tx(async (s) => {
          await s.insert("audit_logs", {
            actor_id: row?.id ?? null,
            action: "POST /auth/login FAILED",
            ip: clientIp(r),
            epoch: epoch(),
            reason: "INVALID_CREDENTIALS",
            detail: { email: b.email },
          });
        }, true).catch(() => {});
        fail("UNAUTHORIZED", 401);
      }

      clearLoginFailure(b.email);
      const { password_hash: _, ...user } = row;
      const sid = token(),
        csrfToken = token();
      await tx(async (s) => {
        await s.rows(
          "insert into auth_sessions(user_id,token_hash,csrf,expires_at) values($1,$2,$3,now()+interval '12 hours')",
          user.id,
          digest(sid),
          csrfToken,
        );
        await s.insert("audit_logs", {
          actor_id: user.id,
          action: "POST /auth/login",
          ip: clientIp(r),
          epoch: epoch(),
          reason: "/auth/login",
          detail: { request_hash: digest(json(["POST", r.url, { email: b.email }])) },
        });
      }, true);

      reply.setCookie("sid", sid, { ...cookieOpts, maxAge: 43200 });
      return JSON.parse(json({ user, csrfToken }));
    },
  });

  route("GET", "/me", "ANY", empty, async ({ r, u, s }) => ({
    user: u,
    csrfToken: (
      await s.one(
        "select csrf from auth_sessions where token_hash=$1",
        digest(r.cookies.sid!),
      )
    ).csrf,
  }));

  const changePasswordBody = z.strictObject({
    current_password: z.string().min(1).max(256),
    new_password: password,
  });
  app.route({
    method: "POST",
    url: "/api/v1/me/password",
    handler: async (r, reply) => {
      reply.header("cache-control", "no-store");
      const b = changePasswordBody.parse(r.body ?? {});
      const key = r.headers["idempotency-key"];
      if (
        typeof key !== "string" ||
        !/^[-A-Za-z0-9_.:]{8,128}$/.test(key)
      ) {
        fail("IDEMPOTENCY_REQUIRED", 400);
      }
      const sidHash = digest(r.cookies.sid || "");
      const request_hash = digest(
        json(["POST", r.url, { op: "change_password", key }]),
      );

      const pre = await tx(async (s) => {
        const rec = await s.maybe(
          profile.replace("select u.id", "select a.csrf,u.id") +
            " join auth_sessions a on a.user_id=u.id where a.token_hash=$1 and a.expires_at>now() and u.status='ACTIVE'",
          sidHash,
        );
        if (!rec) fail("UNAUTHORIZED", 401);
        if (rec.csrf !== r.headers["x-csrf-token"]) fail("CSRF", 403);
        const prev = await s.maybe(
          "select * from idempotency_keys where actor_id=$1 and key=$2",
          rec.id,
          key,
        );
        if (prev) {
          if (prev.request_hash !== request_hash) fail("IDEMPOTENCY_CONFLICT");
          return { cached: true as const, response: prev.response };
        }
        return {
          cached: false as const,
          userId: String(rec.id),
          passwordHash: rec.password_hash as string | null,
        };
      }, false);

      if (pre.cached) return JSON.parse(json(pre.response));

      // scrypt verify & hash strictly outside DB transactions
      if (!(await verify(b.current_password, pre.passwordHash))) {
        fail("UNAUTHORIZED", 401, "INVALID_PASSWORD");
      }
      const newHash = await hash(b.new_password);

      const out = await tx(async (s) => {
        await s.rows(
          "select pg_advisory_xact_lock(hashtextextended($1,0))",
          pre.userId + key,
        );
        const prev = await s.maybe(
          "select * from idempotency_keys where actor_id=$1 and key=$2",
          pre.userId,
          key,
        );
        if (prev) {
          if (prev.request_hash !== request_hash) fail("IDEMPOTENCY_CONFLICT");
          return prev.response;
        }
        const activeSess = await s.maybe(
          "select a.csrf from auth_sessions a join users u on u.id=a.user_id where a.token_hash=$1 and a.user_id=$2 and a.expires_at>now() and u.status='ACTIVE'",
          sidHash,
          pre.userId,
        );
        if (!activeSess) fail("UNAUTHORIZED", 401);
        if (activeSess.csrf !== r.headers["x-csrf-token"]) fail("CSRF", 403);

        await s.one(
          "update users set password_hash=$2 where id=$1 and status='ACTIVE' returning id",
          pre.userId,
          newHash,
        );
        const revoked = await s.rows(
          "delete from auth_sessions where user_id=$1 and token_hash<>$2 returning id",
          pre.userId,
          sidHash,
        );
        const resObj = { ok: true, revoked_sessions: revoked.length };
        await s.insert("idempotency_keys", {
          actor_id: pre.userId,
          key,
          request_hash,
          response: json(resObj),
        });
        await s.insert("audit_logs", {
          actor_id: pre.userId,
          action: "POST /me/password",
          ip: clientIp(r),
          epoch: epoch(),
          reason: "/me/password",
          detail: { revoked_sessions: revoked.length },
        });
        return resObj;
      }, true);

      return JSON.parse(json(out));
    },
  });

  route("POST", "/auth/logout", "ANY", empty, async ({ s, r, reply }) => {
    await s.rows(
      "delete from auth_sessions where token_hash=$1",
      digest(r.cookies.sid!),
    );
    reply.clearCookie("sid", cookieOpts);
    reply.clearCookie("line_oauth", cookieOpts);
    return { ok: true };
  });

  route("POST", "/auth/logout-all", "ANY", empty, async ({ s, u, reply }) => {
    const revoked = await s.rows(
      "delete from auth_sessions where user_id=$1 returning id",
      u.id,
    );
    reply.clearCookie("sid", cookieOpts);
    reply.clearCookie("line_oauth", cookieOpts);
    return { ok: true, revoked_sessions: revoked.length };
  });

  route(
    "POST",
    "/admin/users/:id/reset-password",
    "FINANCE",
    z.strictObject({ reason: str }),
    async ({ s, ref }) => {
      await s.one(
        "select id from users where id=$1 and status='ACTIVE' for update",
        ref,
      );
      await s.rows("delete from auth_sessions where user_id=$1", ref);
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
    "/admin/users/:id/status",
    "FINANCE",
    z.strictObject({
      status: z.enum(["ACTIVE", "SUSPENDED"]),
      reason: str,
    }),
    async (c, b) => {
      const { s, ref, u } = c;
      ensure(ref !== u.id || b.status === "ACTIVE", "CANNOT_SUSPEND_SELF");
      const old = await s.one(
        "select id,email,status from users where id=$1 and status in ('ACTIVE','SUSPENDED') for update",
        ref,
      );
      c.before = old;
      const updated = await s.one(
        "update users set status=$2 where id=$1 returning id,email,status",
        ref,
        b.status,
      );
      if (b.status === "SUSPENDED") {
        await s.rows("delete from auth_sessions where user_id=$1", ref);
      }
      return updated;
    },
  );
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
        "update users set password_hash=$2,status='ACTIVE' where id=$1 and status in ('PENDING_CLAIM','ACTIVE') returning id",
        a.user_id,
        await hash(b.password),
      );
      await s.rows("delete from auth_sessions where user_id=$1", a.user_id);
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
    refunds,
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
  let renewBusy = false;
  let workerBusy = false;
  const timer = setInterval(() => {
    if (renewBusy) return;
    renewBusy = true;
    renew()
      .catch((err) => console.error("lease renewal failed:", err))
      .finally(() => {
        renewBusy = false;
      });
  }, 10000);
  const worker = setInterval(() => {
    if (workerBusy) return;
    workerBusy = true;
    (async () => {
      try {
        await nightly();
      } catch (err) {
        console.error("maintenance deferred:", err);
      }
      try {
        await dispatchPendingNotifications(pool);
      } catch (err) {
        console.error("notification dispatch deferred:", err);
      }
    })().finally(() => {
      workerBusy = false;
    });
  }, 60000);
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
