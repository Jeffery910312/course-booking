import Fastify from "fastify";
import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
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
  canSeeFinance,
  type Sql,
  type Route,
  type Ctx,
} from "./core.ts";
import { catalog } from "./catalog.ts";
import { sales } from "./sales.ts";
import { bookings } from "./bookings.ts";
import { appointments } from "./appointments.ts";
import { payroll } from "./payroll.ts";
import { accounting, nightly } from "./accounting.ts";
import { imports } from "./imports.ts";
import { series } from "./series.ts";
import { erpReports } from "./erpReports.ts";
import { line, dispatchPendingNotifications, enqueueNotification } from "./line.ts";
import { substitutes } from "./substitutes.ts";
import { announcements } from "./announcements.ts";
import { cohorts } from "./cohorts.ts";
import { parallel } from "./parallel.ts";
import { refunds } from "./refunds.ts";
import { settings } from "./settings.ts";
import { analytics } from "./analytics.ts";

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;
const management = [
  "ADMIN",
  "OPS_ADMIN",
  "FINANCE_ADMIN",
  "SYSTEM_ADMIN",
] as const;
const roleCode = z.enum([...management, "TEACHER", "STUDENT"]);
const operations = new Set([
  "substitute-requests",
  "cohort-leaves",
  "analytics",
  "checkin",
  "teacher-courses",
  "courses",
  "bookings",
  "waitlist",
  "dependents",
  "rooms",
  "sessions",
  "session-series",
  "cohorts",
  "special-classes",
  "students",
  "teachers",
  "availability",
  "time-offs",
  "price-rules",
  "announcements",
  "claims",
  "notifications",
]);
const financialResources = new Set([
  "analytics",
  "pay-rules",
  "payroll-runs",
  "payroll-statements",
  "accounting",
  "accounting-periods",
  "erp",
  "reconciliation-runs",
  "refunds",
  "bank",
  "orders",
  "cards",
  "card-plans",
  "coupons",
  "ledger",
]);
const systemResources = new Set([
  "settings",
  "waiver-templates",
  "users",
  "notifications",
  "claims",
  "audit-logs",
  "parallel",
  "migrations",
  "line",
]);

function canManage(
  roles: readonly string[],
  path: string,
  write: boolean,
  waive = false,
) {
  if (roles.includes("ADMIN")) return true;
  const resource = path.startsWith("/admin/") ? path.split("/")[2] : "";
  if (
    path === "/admin/dashboard/summary" ||
    (!write && path === "/admin/settings")
  )
    return management.some((r) => roles.includes(r));
  if (
    roles.includes("SYSTEM_ADMIN") &&
    (path === "/ops/status" || systemResources.has(resource))
  )
    return true;
  if (waive) return roles.includes("FINANCE_ADMIN");
  if (
    roles.includes("FINANCE_ADMIN") &&
    (financialResources.has(resource) ||
      (!write &&
        [
          "/admin/students",
          "/admin/teachers",
          "/admin/courses",
          "/admin/cohorts",
          "/admin/students/:id/profile",
        ].includes(path)))
  )
    return true;
  return (
    roles.includes("OPS_ADMIN") &&
    (operations.has(resource) ||
      (!write &&
        (path === "/admin/cards/:id/freezes" ||
          path === "/admin/waiver-templates")) ||
      path === "/admin/line/status" ||
      (write && ["/admin/orders", "/admin/orders/preview"].includes(path)))
  );
}

function reauthPassword(
  headers: Record<string, string | string[] | undefined>,
) {
  const encoded = headers["x-reauth-password-b64"];
  if (encoded === undefined) return headers["x-reauth-password"];
  if (typeof encoded !== "string" || encoded.length > 1536) return;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) return;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return;
  }
}

async function invalidateCredentials(s: Sql, user: string, keep?: string) {
  await s.rows(
    "update password_reset_tokens set used_at=clock_timestamp() where user_id=$1 and used_at is null",
    user,
  );
  await s.one(
    "update users set credential_version=credential_version+1 where id=$1 returning id",
    user,
  );
  await s.rows(
    "update account_claims set used_at=clock_timestamp() where user_id=$1 and used_at is null",
    user,
  );
  return s.rows(
    "delete from auth_sessions where user_id=$1 and token_hash is distinct from $2 returning id",
    user,
    keep ?? null,
  );
}

async function protectLastAdmin(s: Sql, target: string) {
  // The caller serializes all role and suspension changes on the same advisory lock.
  ensure(
    !(await s.maybe(
      `select from users u join user_roles ur on ur.user_id=u.id join roles r on r.id=ur.role_id
    where u.status='ACTIVE' and r.code='ADMIN' having count(*)=1 and bool_or(u.id=$1)`,
      target,
    )),
    "LAST_ACTIVE_ADMIN",
  );
}

function loopback(ip: string) {
  const addr = ip.toLowerCase().replace(/^::ffff:/, "");
  return addr === "::1" || (isIP(addr) === 4 && addr.startsWith("127."));
}

// Changing a password or issuing a claim can grant the target's privileges.
// Serialize these operations with role changes on the same user.
async function lockManagedUser(
  s: Sql,
  ref: string,
  actorRoles: readonly string[],
) {
  const target = await s.one(
    "select id from users where id=$1 and status<>'ARCHIVED' for update",
    ref,
  );
  const old = await s.one(
    `select u.id,t.id teacher_id,d.id student_id,
       array(select r.code from user_roles ur join roles r on r.id=ur.role_id where ur.user_id=u.id) roles
     from users u left join teachers t on t.user_id=u.id left join students d on d.user_id=u.id where u.id=$1`,
    target.id,
  );
  if (!actorRoles.includes("ADMIN")) {
    owned(!old.roles.includes("ADMIN"));
    if (!actorRoles.includes("SYSTEM_ADMIN"))
      owned(
        !management.some((role) => old.roles.includes(role)) &&
          (old.student_id || old.teacher_id),
      );
  }
  return old;
}
type ResetDelivery = { userId: string; email: string; token: string; expiresAt: string };
let passwordResetSink: ((payload: ResetDelivery) => void) | null = null;
export function setPasswordResetSink(fn: typeof passwordResetSink) {
  passwordResetSink = fn;
}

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

const activeWaiver =
  "select id,version,title,content,created_at from waiver_templates where active";
async function signWaiver(
  s: Sql,
  studentId: string,
  template: { id: string; version: number; content: string },
  ip: string,
) {
  const signed = await s.maybe(
    `insert into student_waivers(student_id,template_id,version,content_digest,ip)
     values($1,$2,$3,$4,$5) on conflict(student_id,version) do nothing returning *`,
    studentId,
    template.id,
    template.version,
    digest(template.content),
    ip,
  );
  // A concurrent signature is immutable. Read it in a fresh statement.
  return (
    signed ??
    s.one(
      "select * from student_waivers where student_id=$1 and version=$2",
      studentId,
      template.version,
    )
  );
}

async function insertSession(
  s: Sql,
  userId: string,
  sid: string,
  csrf: string,
) {
  await s.rows(
    "insert into auth_sessions(user_id,token_hash,csrf,expires_at) values($1,$2,$3,now()+interval '12 hours')",
    userId,
    digest(sid),
    csrf,
  );
}

// Only expose known business codes. Database diagnostics stay internal.
const businessCodes = new Set([
  "ALREADY_CHECKED_IN", "SESSION_HAS_ATTENDANCE", "LATE_CANCEL_CONFIRM_REQUIRED",
  "LEAVE_LIMIT_REACHED", "LEAVE_DEADLINE_PASSED", "COHORT_LEAVE_NOT_ALLOWED",
  "MAKEUP_EXPIRED", "MAKEUP_CATEGORY_MISMATCH", "MAKEUP_ALREADY_REDEEMED",
  "SUBSTITUTE_REQUEST_EXISTS", "TEACHER_CONFLICT", "INVALID_RESET_TOKEN",
  "INVALID_TAX_ID", "ORDER_NOT_PAYABLE",
  "MIXED_REFUND_SOURCE",
  "PRICE_CHANGED",
  "ATTENDANCE_CHANGED",
  "KIOSK_LOCKED",
  "INVALID_KIOSK_CREDENTIALS",
  "PERIOD_CLOSED",
  "CARD_EXPIRED",
  "REFUND_REVIEW_REQUIRED",
  "ORDER_NOT_IN_REFUND_REVIEW",
  "INVALID_AVATAR_IMAGE",
  "AVATAR_IMAGE_REQUIRED",
  "LINE_NOT_LINKED",
  "LINE_AVATAR_UNAVAILABLE",
  "PLAN_SOLD_OUT",
  "PLAN_STUDENT_LIMIT",
  "BOOKING_NOT_OPEN_YET",
  "BOOKING_CLOSED",
  "PLAN_NOT_YET_ON_SALE",
  "PLAN_SALE_ENDED",
  "SESSION_CONFLICT_REASSIGN_FIRST",
  "CUSTOM_THEME_COLOR_REQUIRED",
  "ORDER_NOT_FULFILLED",
  "RESERVED_POINTS",
  "CARD_INACTIVE",
  "EMPTY_CARD",
  "CARD_NOT_FROZEN",
  "FIRST_TIME_ONLY",
  "REGISTRATION_DISABLED",
  "EMAIL_EXISTS",
  "WAIVER_VERSION_MISMATCH",
]);
const realName = `coalesce(nullif(btrim(u.real_name),''),nullif(btrim(d.name),''),
  nullif(btrim(t.name),''),split_part(u.email,'@',1))`;
const profile = `u.id,u.email,t.id teacher_id,d.id student_id,
  array(select r.code from user_roles ur join roles r on r.id=ur.role_id where ur.user_id=u.id) roles,
  ${realName} real_name,u.nickname,coalesce(nullif(btrim(u.nickname),''),${realName}) display_name,
  u.avatar_mode,ei.id is not null line_linked,ei.picture_url line_picture_url,
  case when u.avatar_mode='CUSTOM' then u.avatar_data_url
       when u.avatar_mode='LINE' and ei.picture_url ~ '^https://' then ei.picture_url end avatar_url
  from users u left join teachers t on t.user_id=u.id left join students d on d.user_id=u.id
  left join external_identities ei on ei.user_id=u.id and ei.provider='LINE'`;
const getProfile = async (s: Sql, userId: string) => ({
  ...(await s.one(`select ${profile} where u.id=$1`, userId)),
  kiosk_mode: false,
});
const kioskRoutes = new Set([
  "GET /api/v1/me",
  "GET /api/v1/public/settings",
  "GET /api/v1/admin/checkin/today",
  "POST /api/v1/admin/checkin/scan",
  "POST /api/v1/admin/checkin/kiosk/exit",
  "POST /api/v1/auth/logout",
]);
const sessionProfile = `select a.csrf,a.scope session_scope,a.kiosk_operator_id,u.password_hash,u.credential_version,${profile}
  join auth_sessions a on a.user_id=u.id
  where a.token_hash=$1 and a.expires_at>now() and u.status='ACTIVE'`;

const accountName = z.string().trim().min(1).max(120);
const nickname = z.string().trim().max(60);
const accountPatch = z
  .strictObject({
    real_name: accountName.optional(),
    nickname: nickname.optional(),
    avatar_mode: z.enum(["DEFAULT", "CUSTOM", "LINE"]).optional(),
    avatar_data_url: z
      .string()
      .max(200000, "INVALID_AVATAR_IMAGE")
      .nullable()
      .optional(),
  })
  .refine((b) => Object.keys(b).length > 0);

function validateAvatarDataUrl(dataUrl: string) {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(
    dataUrl,
  );
  if (!match) fail("INVALID", 400, "INVALID_AVATAR_IMAGE");
  const [, type, encoded] = match;
  const buf = Buffer.from(encoded, "base64");
  const validHeader =
    (type === "png" &&
      buf.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) ||
    (type === "jpeg" &&
      buf.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) ||
    (type === "webp" &&
      buf.subarray(0, 4).equals(Buffer.from("RIFF")) &&
      buf.subarray(8, 12).equals(Buffer.from("WEBP")));
  if (!validHeader || buf.length > 131072 || buf.toString("base64") !== encoded)
    fail("INVALID", 400, "INVALID_AVATAR_IMAGE");
}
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
  if (process.env.NODE_ENV !== "test" || process.env.LOG_REQUESTS === "true") {
    app.addHook("onResponse", async (req, reply) => {
      if (reply.statusCode < 400 && reply.elapsedTime <= 1000) return;
      const ip = clientIp(req);
      console.log(
        JSON.stringify({
          method: req.method,
          url: req.routeOptions.url ?? "<unmatched>",
          status: reply.statusCode,
          ms: Math.round(reply.elapsedTime),
          ip: isIP(ip) ? ip : null,
        }),
      );
    });
  }
  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    reply.header(
      "permissions-policy",
      "camera=(self), microphone=(), geolocation=()",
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
    if (
      err instanceof z.ZodError &&
      err.issues.some((i) => i.message === "INVALID_AVATAR_IMAGE")
    )
      return reply.code(400).send({
        error: "INVALID_AVATAR_IMAGE",
        message: "INVALID_AVATAR_IMAGE",
      });
    if (err instanceof Failure)
      return reply.code(err.status).send({
        error: businessCodes.has(err.message) ? err.message : err.code,
        message: err.message,
      });
    if (
      err instanceof z.ZodError ||
      (err.code === "23514" &&
        err.constraint === "sessions_booking_window_order") ||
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
    return reply.code(500).send({ error: "INTERNAL" });
  });
  // Public endpoints and standalone handlers (including LINE) bypass route()'s session lookup.
  const authenticatedRoutes = new Set<string>();
  app.addHook("onRequest", async (r) => {
    const url = r.routeOptions.url;
    if (!r.cookies.sid || !(url?.startsWith("/api/") || url?.startsWith("/health/"))) return;
    const key = r.method + " " + url;
    if (authenticatedRoutes.has(key) || kioskRoutes.has(key)) return;
    const locked = await pool.query(
      "select 1 from auth_sessions where token_hash=$1 and scope='KIOSK' and expires_at>now()",
      [digest(r.cookies.sid)],
    );
    if (locked.rowCount) fail("FORBIDDEN", 403, "KIOSK_LOCKED");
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
  app.get("/health/writer", async (req, reply) => {
    reply.header("cache-control", "no-store");
    const token = process.env.HEALTH_WRITER_TOKEN;
    const provided = req.headers["x-health-token"];
    if (
      token &&
      (typeof provided !== "string" ||
        !timingSafeEqual(
          Buffer.from(digest(token)),
          Buffer.from(digest(provided)),
        ))
    )
      return reply.code(403).send({ ok: false });
    if (
      process.env.RESTRICT_WRITER_HEALTH === "true" &&
      (!loopback(req.socket.remoteAddress ?? "") ||
        !loopback(clientIp(req)) ||
        !loopback(req.ip))
    )
      return reply.code(403).send({ ok: false });
    try {
      return await tx(async () => ({ ok: true }));
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });
  const route: Route = (method, path, access, body, fn) => {
    const write = method !== "GET",
      anon = access === "PUBLIC",
      rotating = path === "/admin/checkin/kiosk/enter" || path === "/admin/checkin/kiosk/exit",
      keyed = write && !anon && !path.startsWith("/auth/") && !rotating;
    if (!anon) authenticatedRoutes.add(method + " /api/v1" + path);
    if (path === "/admin/pay-rules/simulate" && method === "POST") {
      route(
        "GET",
        path,
        access,
        z.preprocess((raw) => {
          const input = { ...(raw as Record<string, unknown>) };
          for (const key of [
            "people",
            "attended_count",
            "duration_minutes",
            "threshold",
            "share_bps",
          ])
            if (typeof input[key] === "string" && /^\d+$/.test(input[key]))
              input[key] = Number(input[key]);
          if (typeof input.tiers === "string") {
            try {
              input.tiers = JSON.parse(input.tiers);
            } catch {
              fail("INVALID", 400);
            }
          }
          return input;
        }, body),
        (ctx, data) => fn(ctx, data),
      );
    }
    app.route({
      method,
      url: "/api/v1" + path,
      config: anon || path === "/admin/checkin/kiosk/exit"
        ? {
            rateLimit: {
              max: write ? 10 : 120,
              timeWindow: "1 minute",
            },
          }
        : {},
      handler: async (r, reply) => {
        reply.header("cache-control", "no-store");
        const ref = (r.params as { id?: string }).id;
        let afterCommit: Ctx["afterCommit"];
        const result = await tx(
          async (s) => {
            afterCommit = undefined;
            const record = anon
              ? {}
              : await s.maybe(sessionProfile, digest(r.cookies.sid || ""));
            if (!record) fail("UNAUTHORIZED", 401);
            const { csrf, password_hash, credential_version, kiosk_operator_id, ...u } = record;
            u.kiosk_mode = u.session_scope === "KIOSK";
            if (u.kiosk_mode && (kiosk_operator_id !== u.id ||
                !kioskRoutes.has(r.method + " /api/v1" + path)))
              fail("FORBIDDEN", 403, "KIOSK_LOCKED");
            if (ref) id.parse(ref);
            const b = body.parse((write ? r.body : r.query) ?? {});
            const waive =
              path === "/admin/bookings/:id/cancel" &&
              (b as { waive_late_fee?: boolean }).waive_late_fee === true;
            const reauth = write && (access === "FINANCE" || waive);
            if (!anon) {
              if (access === "FINANCE" || access === "ADMIN")
                owned(canManage(u.roles, path, write, waive));
              else if (access !== "ANY") owned(u.roles.includes(access));
              if (write && csrf !== r.headers["x-csrf-token"])
                fail("CSRF", 403);
              if (reauth) {
                const pw = reauthPassword(r.headers);
                if (
                  typeof pw !== "string" ||
                  !(await verify(pw, password_hash))
                )
                  fail("REAUTH", 403);
              }
            }
            if (
              path === "/admin/users/:id/status" ||
              path === "/admin/users/:id/roles"
            )
              await s.rows("select pg_advisory_xact_lock(7163)");
            if (
              write &&
              !anon &&
              !(await s.maybe(
                "select from users u join auth_sessions a on a.user_id=u.id where u.id=$1 and u.status='ACTIVE' and u.credential_version=$2 and a.token_hash=$3 and a.expires_at>clock_timestamp()" +
                  (path === "/me/account" ||
                  (method === "DELETE" && path === "/me/line")
                    ? " for update of u"
                    : " for share of u"),
                u.id,
                credential_version,
                digest(r.cookies.sid || ""),
              ))
            )
              fail("UNAUTHORIZED", 401);
            if (
              ref &&
              !u.roles.includes("ADMIN") &&
              [
                "/admin/users/:id/reset-password",
                "/admin/users/:id/status",
                "/admin/claims/:id/issue",
              ].includes(path)
            )
              await lockManagedUser(s, ref, u.roles);
            const key = r.headers["idempotency-key"];
            // Never persist a password fingerprint or replay a desk scan into a kiosk.
            const request_hash = digest(json([method, r.url, rotating ? null : b,
              ...(u.kiosk_mode ? ["KIOSK"] : []),
            ]));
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
                if (!canSeeFinance(u.roles) && (
                  path === "/admin/bookings" || path === "/admin/bookings/preview" ||
                  path === "/admin/cohorts/:id/withdraw" ||
                  path === "/admin/bookings/:id/cohort-leave"
                )) {
                  const { value_charged_minor, refunded_value_minor, value_released_minor, ...safe } = prev.response;
                  if (safe.allocations) safe.allocations = safe.allocations.map(
                    ({ amount_minor, ...item }: Record<string, unknown>) => item);
                  return safe;
                }
                if (
                  path === "/admin/sessions/:id/complete" &&
                  !u.roles.includes("ADMIN") &&
                  !u.roles.includes("FINANCE_ADMIN")
                )
                  return {
                    session_id: prev.response.session_id,
                    status: "COMPLETED",
                  };
                return prev.response;
              }
            }
            const c: Ctx = { s, u, r, reply, ref: ref || "" };
            const out = await fn(c, b);
            // LINE needs the message body, but outbox viewers must never receive reset codes.
            if (path === "/admin/notifications" && Array.isArray(out))
              return out.map(row => row.event_type === "PASSWORD_RESET"
                ? { ...row, payload: { title: "密碼重設" }, last_error: null } : row);
            afterCommit = c.afterCommit;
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
          path === "/admin/reconciliation-runs" ||
            path === "/admin/analytics/overview",
          path.startsWith("/admin/migrations/"),
        );
        afterCommit?.();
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
  const requestReset = z.strictObject({ email });
  const confirmReset = z.strictObject({ token: str, new_password: password });
  app.post("/api/v1/auth/password-reset/request", {
    config: { rateLimit: { max: process.env.ISOLATED_TEST === "1" ? 5000 : 5, timeWindow: "1 minute" } },
  }, async (r, reply) => {
    reply.header("cache-control", "no-store");
    const b = requestReset.parse(r.body);
    const raw = token(), ip = clientIp(r);
    const delivery = await tx(async s => {
      const user = await s.maybe(
        "select id,email from users where email=$1 and status='ACTIVE' for update", b.email);
      await s.insert("audit_logs", {
        actor_id: null, action: "POST /auth/password-reset/request", ip, epoch: epoch(),
        reason: "PASSWORD_RESET_REQUEST", detail: { user_id: user?.id },
      });
      if (!user) return;
      await s.rows("update password_reset_tokens set used_at=clock_timestamp() where user_id=$1 and used_at is null", user.id);
      const reset = await s.one(
        `insert into password_reset_tokens(user_id,token_hash,expires_at,requested_ip)
         values($1,$2,clock_timestamp()+interval '30 minutes',$3) returning id,expires_at`,
        user.id, digest(raw), ip);
      if (await s.maybe("select from external_identities where user_id=$1 and provider='LINE'", user.id))
        await enqueueNotification(s, {
          user_id: user.id, event_type: "PASSWORD_RESET", dedupe_key: "reset:" + reset.id,
          title: "密碼重設",
          body: "請在忘記密碼頁輸入以下重設碼並設定新密碼，30 分鐘內有效。請勿轉傳。若非本人申請，請忽略。\n" + raw,
        });
      return { userId: user.id, email: user.email, token: raw, expiresAt: reset.expires_at.toISOString() };
    });
    if (delivery) passwordResetSink?.(delivery);
    return { ok: true, message: "若帳號存在，我們已透過綁定的通知管道發送重設資訊。" };
  });
  app.post("/api/v1/auth/password-reset/confirm", {
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
  }, async (r, reply) => {
    reply.header("cache-control", "no-store");
    const b = confirmReset.parse(r.body);
    const passwordHash = await hash(b.new_password);
    const account = await tx(async s => {
      const reset = await s.maybe(
        `select pr.id,u.id user_id,u.email from password_reset_tokens pr join users u on u.id=pr.user_id
         where pr.token_hash=$1 and pr.used_at is null and pr.expires_at>clock_timestamp()
           and u.status='ACTIVE' for update of u,pr`, digest(b.token));
      if (!reset) fail("CONFLICT", 409, "INVALID_RESET_TOKEN");
      await s.rows("update users set password_hash=$2 where id=$1", reset.user_id, passwordHash);
      // Consumes the token, increments credential_version once and revokes every device.
      await invalidateCredentials(s, reset.user_id);
      await s.insert("audit_logs", {
        actor_id: reset.user_id, action: "POST /auth/password-reset/confirm",
        ip: clientIp(r), epoch: epoch(), reason: "PASSWORD_RESET_CONFIRM", detail: { reset_id: reset.id },
      });
      return reset.email;
    });
    clearLoginFailure(account);
    return { ok: true };
  });
  route("GET", "/public/waiver", "PUBLIC", empty, ({ s }) =>
    s.one(activeWaiver),
  );
  route("GET", "/me/waiver", "STUDENT", empty, async ({ s, u }) => {
    const current = await s.one(activeWaiver);
    const signed = await s.maybe(
      "select * from student_waivers where student_id=$1 order by agreed_at desc,version desc limit 1",
      u.student_id,
    );
    return {
      current,
      signed: signed ?? null,
      needs_signing: signed?.version !== current.version,
    };
  });
  route(
    "POST",
    "/me/waiver/sign",
    "STUDENT",
    z.strictObject({ version: z.int().min(1) }),
    async ({ s, u, r }, b) => {
      const current = await s.one(activeWaiver + " for share");
      ensure(b.version === current.version, "WAIVER_VERSION_MISMATCH");
      return signWaiver(s, u.student_id!, current, clientIp(r));
    },
  );

  const contact = z.string().trim().max(240).nullable().optional();
  const registration = z.strictObject({
    email,
    password,
    name: accountName,
    nickname: nickname.optional(),
    phone: contact,
    health_note: z.string().trim().max(4000).optional(),
    emergency_contact_name: contact,
    emergency_contact_phone: contact,
    waiver_accepted: z.literal(true),
    waiver_version: z.int().min(1).optional(),
  });
  app.route({
    method: "POST",
    url: "/api/v1/auth/register",
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    handler: async (r, reply) => {
      reply.header("cache-control", "no-store");
      if (process.env.ALLOW_SELF_REGISTRATION === "false")
        fail("FORBIDDEN", 403, "REGISTRATION_DISABLED");
      const b = registration.parse(r.body);
      const passwordHash = await hash(b.password);
      const sid = token(),
        csrf = token(),
        ip = clientIp(r);
      const result = await tx(async (s) => {
        if (await s.maybe("select from users where email=$1", b.email))
          fail("CONFLICT", 409, "EMAIL_EXISTS");
        const current = await s.one(activeWaiver + " for share");
        ensure(
          b.waiver_version === undefined ||
            b.waiver_version === current.version,
          "WAIVER_VERSION_MISMATCH",
        );
        const account = await s.maybe(
          `insert into users(email,password_hash,phone,status,real_name,nickname) values($1,$2,$3,'ACTIVE',$4,$5)
          on conflict(email) do nothing returning id,email`,
          b.email,
          passwordHash,
          b.phone || null,
          b.name,
          b.nickname ?? "",
        );
        if (!account) fail("CONFLICT", 409, "EMAIL_EXISTS");
        await s.one(
          "insert into user_roles(user_id,role_id) select $1,id from roles where code='STUDENT' returning user_id",
          account.id,
        );
        const student = await s.insert("students", {
          user_id: account.id,
          name: b.name,
          health_note: b.health_note ?? "",
          emergency_contact_name: b.emergency_contact_name,
          emergency_contact_phone: b.emergency_contact_phone,
        });
        const waiver = await signWaiver(s, student.id, current, ip);
        await insertSession(s, account.id, sid, csrf);
        await s.insert("audit_logs", {
          actor_id: account.id,
          action: "POST /auth/register",
          ip,
          epoch: epoch(),
          reason: "/auth/register",
          detail: {
            student_id: student.id,
            waiver_id: waiver.id,
            waiver_version: current.version,
          },
        });
        return {
          user: await getProfile(s, account.id),
          student,
          waiver,
          waiver_version: current.version,
          csrf,
          csrfToken: csrf,
        };
      }, true);
      reply.setCookie("sid", sid, { ...cookieOpts, maxAge: 43200 });
      return result;
    },
  });
  const loginBody = z.strictObject({
    email,
    password: z.string().max(256),
  });
  app.route({
    method: "POST",
    url: "/api/v1/auth/login",
    config: {
      rateLimit: {
        // Existing integration fixtures log in many users through one loopback IP.
        // Keep their higher limit confined to the isolated test database.
        max: (request) =>
          process.env.NODE_ENV === "test" &&
          process.env.ISOLATED_TEST === "1" &&
          loopback(clientIp(request))
            ? 500
            : 10,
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
            "select id,password_hash,credential_version from users where email=$1 and status='ACTIVE'",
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
      const sid = token(),
        csrfToken = token();
      const user = await tx(async (s) => {
        if (
          !(await s.maybe(
            "select from users where id=$1 and status='ACTIVE' and credential_version=$2 for share",
            row.id,
            row.credential_version,
          ))
        )
          fail("UNAUTHORIZED", 401);
        await insertSession(s, row.id, sid, csrfToken);
        await s.insert("audit_logs", {
          actor_id: row.id,
          action: "POST /auth/login",
          ip: clientIp(r),
          epoch: epoch(),
          reason: "/auth/login",
          detail: {
            request_hash: digest(json(["POST", r.url, { email: b.email }])),
          },
        });
        return getProfile(s, row.id);
      }, true);

      reply.setCookie("sid", sid, { ...cookieOpts, maxAge: 43200 });
      return JSON.parse(json({ user, csrfToken }));
    },
  });

  route("GET", "/me", "ANY", empty, async ({ r, u, s }) => {
    const { session_scope: _sessionScope, ...publicUser } = u;
    return {
      user: u.kiosk_mode ? {
        id: u.id, email: "", roles: ["KIOSK"], real_name: "自助報到站",
        nickname: "", display_name: "自助報到站", avatar_mode: "DEFAULT",
        avatar_url: null, line_linked: false, line_picture_url: null, kiosk_mode: true,
      } : publicUser,
      csrfToken: (
        await s.one(
          "select csrf from auth_sessions where token_hash=$1",
          digest(r.cookies.sid!),
        )
      ).csrf,
    };
  });

  async function rotateSession(c: Ctx, userId: string, scope: "KIOSK" | "FULL") {
    const sid = token(), csrf = token();
    const maxAge = scope === "KIOSK" ? 86400 : 43200;
    const removed = await c.s.maybe(
      "delete from auth_sessions where token_hash=$1 and user_id=$2 and scope=$3 returning id",
      digest(c.r.cookies.sid!), c.u.id, c.u.session_scope,
    );
    if (!removed) fail("UNAUTHORIZED", 401);
    await c.s.rows(
      `insert into auth_sessions(user_id,token_hash,csrf,expires_at,scope,kiosk_operator_id)
       values($1,$2,$3,now()+$4*interval '1 second',$5,$6)`,
      userId, digest(sid), csrf, maxAge, scope, scope === "KIOSK" ? c.u.id : null,
    );
    // A failed audit insert or commit must never replace the browser's valid cookie.
    c.afterCommit = () => c.reply.setCookie("sid", sid, { ...cookieOpts, maxAge });
    return csrf;
  }
  route("POST", "/admin/checkin/kiosk/enter", "ADMIN", empty, async (c) =>
    ({ kiosk_mode: true, csrfToken: await rotateSession(c, c.u.id, "KIOSK") }));
  route("POST", "/admin/checkin/kiosk/exit", "ANY", z.strictObject({
    email: z.string().trim().email().optional(),
    password: z.string().min(1).max(256),
  }), async (c, b) => {
    const { s, u } = c;
    owned(u.kiosk_mode === true);
    const op = await s.maybe(
      `select id,password_hash from users where status='ACTIVE' and
       ${b.email ? "lower(email)=lower($1)" : "id=$1"} for share`,
      b.email ?? u.id,
    );
    if (!(await verify(b.password, op?.password_hash ?? null)))
      fail("FORBIDDEN", 403, "INVALID_KIOSK_CREDENTIALS");
    const user = await getProfile(s, op.id);
    if (!canManage(user.roles, "/admin/checkin/scan", true))
      fail("FORBIDDEN", 403, "INVALID_KIOSK_CREDENTIALS");
    return { kiosk_mode: false, csrfToken: await rotateSession(c, user.id, "FULL"), user };
  });

  route("PATCH", "/me/account", "ANY", accountPatch, async ({ s, u }, b) => {
    const old = await s.one(
      "select real_name,nickname,avatar_mode,avatar_data_url from users where id=$1 for update",
      u.id,
    );
    if (b.avatar_data_url != null) validateAvatarDataUrl(b.avatar_data_url);
    const nextMode =
      b.avatar_mode ?? (b.avatar_data_url != null ? "CUSTOM" : old.avatar_mode);
    const nextData =
      b.avatar_data_url === undefined ? old.avatar_data_url : b.avatar_data_url;
    if (nextMode === "CUSTOM" && !nextData)
      fail("INVALID", 400, "AVATAR_IMAGE_REQUIRED");
    if (nextMode === "LINE") {
      const linked = await s.maybe(
        "select picture_url from external_identities where user_id=$1 and provider='LINE' for share",
        u.id,
      );
      if (!linked) fail("CONFLICT", 409, "LINE_NOT_LINKED");
      if (
        !linked.picture_url?.startsWith("https://") ||
        !URL.canParse(linked.picture_url)
      )
        fail("CONFLICT", 409, "LINE_AVATAR_UNAVAILABLE");
    }
    await s.rows(
      "update users set real_name=$2,nickname=$3,avatar_mode=$4,avatar_data_url=$5 where id=$1",
      u.id,
      b.real_name ?? old.real_name,
      b.nickname ?? old.nickname,
      nextMode,
      nextData,
    );
    if (b.real_name !== undefined) {
      await s.rows(
        "update students set name=$2 where user_id=$1",
        u.id,
        b.real_name,
      );
      await s.rows(
        "update teachers set name=$2 where user_id=$1",
        u.id,
        b.real_name,
      );
    }
    return { user: await getProfile(s, u.id) };
  });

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
      if (typeof key !== "string" || !/^[-A-Za-z0-9_.:]{8,128}$/.test(key)) {
        fail("IDEMPOTENCY_REQUIRED", 400);
      }
      const sidHash = digest(r.cookies.sid || "");
      const request_hash = digest(
        json(["POST", r.url, { op: "change_password", key }]),
      );

      const pre = await tx(async (s) => {
        const rec = await s.maybe(sessionProfile, sidHash);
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
          version: rec.credential_version,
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

        if (
          !(await s.maybe(
            "update users set password_hash=$2 where id=$1 and status='ACTIVE' and credential_version=$3 returning id",
            pre.userId,
            newHash,
            pre.version,
          ))
        )
          fail("UNAUTHORIZED", 401);
        const revoked = await invalidateCredentials(s, pre.userId, sidHash);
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
    "/admin/users/:id/roles",
    "FINANCE",
    z.strictObject({ roles: z.array(roleCode).min(1), reason: str }),
    async (c, b) => {
      const { s, ref, u } = c;
      const target = await lockManagedUser(s, ref, u.roles);
      const roles = new Set<string>(b.roles);
      if (target.id === u.id)
        ensure(
          management.some((role) => roles.has(role)),
          "CANNOT_REMOVE_SELF_ADMIN",
        );
      // Management changes must not detach a teacher or student from their profile.
      for (const role of ["TEACHER", "STUDENT"]) {
        if (target.roles.includes(role)) roles.add(role);
        if (roles.has(role))
          ensure(
            role === "TEACHER" ? target.teacher_id : target.student_id,
            "MISSING_PROFILE",
          );
      }
      const actorRoles: readonly string[] = u.roles;
      if (!actorRoles.includes("ADMIN")) {
        if (target.id === u.id)
          for (const role of management)
            if (roles.has(role)) owned(actorRoles.includes(role));
        owned(!roles.has("ADMIN"));
        if (!actorRoles.includes("SYSTEM_ADMIN"))
          owned(!roles.has("SYSTEM_ADMIN"));
      }
      if (!roles.has("ADMIN")) await protectLastAdmin(s, target.id);
      c.before = { id: target.id, roles: target.roles };
      await s.rows(
        "delete from user_roles where user_id=$1 and role_id in (select id from roles where code=any($2::text[]))",
        target.id,
        management,
      );
      await s.rows(
        "insert into user_roles(user_id,role_id) select $1,id from roles where code=any($2::text[]) on conflict do nothing",
        target.id,
        [...roles],
      );
      await invalidateCredentials(s, target.id);
      return { id: target.id, roles: [...roles] };
    },
  );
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
      await invalidateCredentials(s, ref);
      await s.rows("update users set password_hash=null where id=$1", ref);
      const code = token();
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
      ensure(
        ref.toLowerCase() !== u.id || b.status === "ACTIVE",
        "CANNOT_SUSPEND_SELF",
      );
      const old = await s.one(
        "select id,email,status from users where id=$1 and status in ('ACTIVE','SUSPENDED') for update",
        ref,
      );
      if (b.status === "SUSPENDED") await protectLastAdmin(s, ref);
      c.before = old;
      const updated = await s.one(
        "update users set status=$2 where id=$1 returning id,email,status",
        ref,
        b.status,
      );
      await invalidateCredentials(s, ref);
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
        `select u.id from users u join account_claims ac on ac.user_id=u.id
        where ac.token_hash=$1 and ac.used_at is null and ac.expires_at>clock_timestamp() and u.status in ('PENDING_CLAIM','ACTIVE') for update of u`,
        digest(b.code),
      );
      await s.one(
        "update account_claims set used_at=now() where token_hash=$1 and used_at is null and expires_at>clock_timestamp() returning id",
        digest(b.code),
      );
      await s.rows(
        "update users set password_hash=$2,status='ACTIVE' where id=$1",
        a.id,
        await hash(b.password),
      );
      await invalidateCredentials(s, a.id);
      return { ok: true };
    },
  );
  for (const register of [
    analytics,
    settings,
    catalog,
    substitutes,
    sales,
    bookings,
    appointments,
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
  line(route, app, canManage, getProfile);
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
