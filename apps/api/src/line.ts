import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { pool as defaultPool } from "@booking/db";
import {
  z,
  empty,
  str,
  token,
  digest,
  json,
  tx,
  fail,
  owned,
  node,
  epoch,
  clientIp,
  type Route,
  type Sql,
} from "./core.ts";

function formatTaipeiDateTime(ts: Date | string): string {
  const ms = ts instanceof Date ? ts.getTime() : Date.parse(String(ts));
  const d = new Date(ms + 8 * 3600000);
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`;
}

export type FetchLike = typeof globalThis.fetch;
let lineFetch: FetchLike = (...args) => globalThis.fetch(...args);

export function setLineFetch(fn: FetchLike | null) {
  lineFetch = fn ?? ((...args) => globalThis.fetch(...args));
}

function lineConfig() {
  const channelId = process.env.LINE_LOGIN_CHANNEL_ID?.trim() || "";
  const channelSecret = process.env.LINE_LOGIN_CHANNEL_SECRET?.trim() || "";
  const liffId = process.env.LINE_LIFF_ID?.trim() || "";
  const messagingToken = process.env.LINE_MESSAGING_CHANNEL_TOKEN?.trim() || "";
  const publicUrl = (
    process.env.APP_PUBLIC_URL?.trim() || "http://localhost:3000"
  ).replace(/\/+$/, "");
  return {
    channelId,
    channelSecret,
    liffId: liffId || null,
    messagingToken,
    publicUrl,
    login_enabled: Boolean(channelId && channelSecret),
    liff_enabled: Boolean(liffId && channelId),
    messaging_enabled: Boolean(messagingToken),
  };
}

function safeEq(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

interface OAuthCookiePayload {
  state: string;
  nonce: string;
  mode: "login" | "link";
  user_id: string | null;
  exp: number;
}

function signOAuthCookie(payload: OAuthCookiePayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = createHmac("sha256", secret).update(body).digest("hex");
  return `${body}.${sig}`;
}

function verifyOAuthCookie(
  raw: string | undefined,
  secret: string,
): OAuthCookiePayload | null {
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = createHmac("sha256", secret).update(body).digest("hex");
  if (!safeEq(sig, expected)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as OAuthCookiePayload;
    if (
      !parsed ||
      typeof parsed.state !== "string" ||
      typeof parsed.nonce !== "string" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    if (parsed.exp <= Date.now()) return null;
    if (parsed.mode !== "login" && parsed.mode !== "link") return null;
    return parsed;
  } catch {
    return null;
  }
}

async function loadSessionUser(s: Sql, sid: string | undefined) {
  if (!sid) return null;
  const row = await s.maybe(
    `select a.csrf,u.id,array(select r.code from user_roles ur join roles r on r.id=ur.role_id where ur.user_id=u.id) roles
     from users u join auth_sessions a on a.user_id=u.id
     where a.token_hash=$1 and a.expires_at>now() and u.status='ACTIVE'`,
    digest(sid),
  );
  if (!row) return null;
  const { csrf, ...u } = row;
  return { csrf: String(csrf), u };
}

async function verifyLineIdToken(
  idToken: string,
  clientId: string,
  nonce?: string,
) {
  const form = new URLSearchParams({
    id_token: idToken,
    client_id: clientId,
  });
  if (nonce) form.set("nonce", nonce);
  const res = await lineFetch("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    sub?: string;
    name?: string;
    picture?: string;
    nonce?: string;
  };
  if (!data?.sub || typeof data.sub !== "string") return null;
  if (nonce && (typeof data.nonce !== "string" || !safeEq(data.nonce, nonce))) {
    return null;
  }
  return {
    sub: data.sub,
    display_name: typeof data.name === "string" ? data.name : null,
    picture_url: typeof data.picture === "string" ? data.picture : null,
  };
}

async function exchangeLineCode(
  code: string,
  redirectUri: string,
  clientId: string,
  clientSecret: string,
) {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    client_secret: clientSecret,
  });
  const res = await lineFetch("https://api.line.me/oauth2/v2.1/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { id_token?: string };
  if (!data?.id_token || typeof data.id_token !== "string") return null;
  return data.id_token;
}

export interface NotificationInput {
  user_id: string;
  event_type: string;
  dedupe_key: string;
  title: string;
  body: string;
  meta?: Record<string, unknown>;
}

export async function enqueueNotification(
  s: Sql,
  input: NotificationInput,
): Promise<boolean> {
  const payload: Record<string, unknown> = {
    title: input.title,
    body: input.body,
  };
  if (input.meta !== undefined) payload.meta = input.meta;
  const row = await s.maybe(
    `insert into notification_outbox(user_id, channel, event_type, dedupe_key, payload)
     values($1, 'LINE', $2, $3, $4::jsonb)
     on conflict (dedupe_key) do nothing
     returning id`,
    input.user_id,
    input.event_type,
    input.dedupe_key,
    json(payload),
  );
  return Boolean(row);
}

// Claim and enqueue together so retries cannot lose or duplicate a broadcast.
export async function queueAnnouncements(
  s: Sql,
  only?: string,
): Promise<number> {
  const result = await s.one(
    `with due as (
   select id from announcements where ($1::uuid is null or id=$1) and active and broadcast_line
     and broadcast_sent_at is null and starts_at<=now() and (ends_at is null or ends_at>now())
   order by id for update skip locked
 ), marked as (
   update announcements a set broadcast_sent_at=now() from due where a.id=due.id returning a.*
 ), queued as (
   insert into notification_outbox(user_id,channel,event_type,dedupe_key,payload)
   select e.user_id,'LINE','ANNOUNCEMENT','announcement:'||a.id||':'||e.user_id,
     jsonb_build_object('title',a.title,'body',a.body,'meta',jsonb_build_object('announcement_id',a.id,'level',a.level,'audience',a.audience))
   from marked a cross join external_identities e join users u on u.id=e.user_id
   where e.provider='LINE' and u.status='ACTIVE' and (a.audience='ALL' or exists(
    select from user_roles ur join roles r on r.id=ur.role_id where ur.user_id=u.id and r.code||'S'=a.audience))
   on conflict(dedupe_key) do nothing returning id
 ) select count(*)::int n from queued`,
    only ?? null,
  );
  return result.n;
}

export async function scanScheduledNotifications(s: Sql) {
  const announcements = await queueAnnouncements(s);
  let class_24h = 0;
  let class_2h = 0;
  let card_7d = 0;
  let card_3d = 0;

  const rem24 = await s.rows(
    `select b.id as booking_id, st.user_id, c.name as course_name, cs.starts_at
     from bookings b
     join students st on st.id = b.student_id
     join class_sessions cs on cs.id = b.session_id
     join courses c on c.id = cs.course_id
     where b.status = 'CONFIRMED'
       and cs.status = 'PUBLISHED'
       and cs.starts_at >= now() + interval '22 hours'
       and cs.starts_at <= now() + interval '25 hours'`,
  );
  for (const r of rem24) {
    if (
      await enqueueNotification(s, {
        user_id: r.user_id,
        event_type: "CLASS_REMINDER_24H",
        dedupe_key: `class_reminder_24h:${r.booking_id}`,
        title: "明日上課提醒",
        body: `提醒您明日有課程「${r.course_name}」，上課時間：${formatTaipeiDateTime(r.starts_at)}`,
        meta: { booking_id: r.booking_id, starts_at: r.starts_at },
      })
    ) {
      class_24h++;
    }
  }

  const rem2 = await s.rows(
    `select b.id as booking_id, st.user_id, c.name as course_name, cs.starts_at
     from bookings b
     join students st on st.id = b.student_id
     join class_sessions cs on cs.id = b.session_id
     join courses c on c.id = cs.course_id
     where b.status = 'CONFIRMED'
       and cs.status = 'PUBLISHED'
       and cs.starts_at >= now() + interval '1 hour'
       and cs.starts_at <= now() + interval '150 minutes'`,
  );
  for (const r of rem2) {
    if (
      await enqueueNotification(s, {
        user_id: r.user_id,
        event_type: "CLASS_REMINDER_2H",
        dedupe_key: `class_reminder_2h:${r.booking_id}`,
        title: "即將上課提醒（2 小時內）",
        body: `您的課程「${r.course_name}」即將開始，上課時間：${formatTaipeiDateTime(r.starts_at)}`,
        meta: { booking_id: r.booking_id, starts_at: r.starts_at },
      })
    ) {
      class_2h++;
    }
  }

  const exp7 = await s.rows(
    `select c.id as card_id, st.user_id, c.balance_points, c.expires_at,
            (c.expires_at at time zone 'Asia/Taipei')::date::text as exp_date
     from student_cards c
     join students st on st.id = c.student_id
     where c.status = 'ACTIVE'
       and c.balance_points > 0
       and c.expires_at > now() + interval '3 days'
       and c.expires_at <= now() + interval '7 days'`,
  );
  for (const r of exp7) {
    if (
      await enqueueNotification(s, {
        user_id: r.user_id,
        event_type: "CARD_EXPIRING_7D",
        dedupe_key: `card_expiring_7d:${r.card_id}:${r.exp_date}`,
        title: "課卡即將到期提醒（7 天內）",
        body: `您的課卡將於 ${r.exp_date} 到期，請把握時間預約課程。`,
        meta: {
          card_id: r.card_id,
          expires_at: r.expires_at,
          balance_points: String(r.balance_points),
        },
      })
    ) {
      card_7d++;
    }
  }

  const exp3 = await s.rows(
    `select c.id as card_id, st.user_id, c.balance_points, c.expires_at,
            (c.expires_at at time zone 'Asia/Taipei')::date::text as exp_date
     from student_cards c
     join students st on st.id = c.student_id
     where c.status = 'ACTIVE'
       and c.balance_points > 0
       and c.expires_at > now()
       and c.expires_at <= now() + interval '3 days'`,
  );
  for (const r of exp3) {
    if (
      await enqueueNotification(s, {
        user_id: r.user_id,
        event_type: "CARD_EXPIRING_3D",
        dedupe_key: `card_expiring_3d:${r.card_id}:${r.exp_date}`,
        title: "課卡即將到期提醒（3 天內）",
        body: `您的課卡將於 ${r.exp_date} 到期，尚有餘額點數請儘速使用。`,
        meta: {
          card_id: r.card_id,
          expires_at: r.expires_at,
          balance_points: String(r.balance_points),
        },
      })
    ) {
      card_3d++;
    }
  }

  return {
    class_24h,
    class_2h,
    card_7d,
    card_3d,
    announcements,
    total: announcements + class_24h + class_2h + card_7d + card_3d,
  };
}

export async function dispatchPendingNotifications(
  dbPool: Pool = defaultPool,
  limit = 50,
) {
  const cfg = lineConfig();
  if (!cfg.messagingToken) {
    return {
      configured: false,
      processed: 0,
      sent: 0,
      skipped_unlinked: 0,
      failed: 0,
      retried: 0,
    };
  }

  const lockClient = await dbPool.connect();
  let lockHeld = false;
  try {
    const locked = await lockClient.query(
      "select pg_try_advisory_lock(88421) as ok",
    );
    if (!locked.rows[0]?.ok) {
      return {
        configured: true,
        busy: true,
        processed: 0,
        sent: 0,
        skipped_unlinked: 0,
        failed: 0,
        retried: 0,
      };
    }
    lockHeld = true;

    const lease = await lockClient.query(
      `select 1 from write_leases
       where scope='business' and holder_node_id=$1 and epoch=$2
         and state='ACTIVE' and lease_until>clock_timestamp()`,
      [node(), epoch()],
    );
    if (lease.rows.length === 0) {
      return {
        configured: true,
        fenced: true,
        processed: 0,
        sent: 0,
        skipped_unlinked: 0,
        failed: 0,
        retried: 0,
      };
    }

    const { rows } = await lockClient.query(
      `select n.id, n.user_id, n.event_type, n.payload, n.attempts,
              e.provider_subject
       from notification_outbox n
       left join external_identities e
         on e.user_id = n.user_id and e.provider = 'LINE'
       where n.status = 'PENDING'
       order by n.created_at asc, n.id asc
       limit $1`,
      [limit],
    );

    let processed = 0;
    let sent = 0;
    let skipped_unlinked = 0;
    let failed = 0;
    let retried = 0;

    for (const row of rows) {
      processed++;
      if (!row.provider_subject) {
        await tx(async (s) => {
          await s.rows(
            `update notification_outbox
             set status = 'SKIPPED_UNLINKED', last_error = null
             where id = $1 and status = 'PENDING'`,
            row.id,
          );
        }, true);
        skipped_unlinked++;
        continue;
      }

      const title = String(row.payload?.title ?? "");
      const body = String(row.payload?.body ?? "");
      const text = title && body ? `【${title}】\n${body}` : title || body;

      let ok = false;
      let errMsg: string | null = null;
      try {
        const res = await lineFetch("https://api.line.me/v2/bot/message/push", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cfg.messagingToken}`,
            "Content-Type": "application/json",
            "X-Line-Retry-Key": String(row.id),
          },
          body: JSON.stringify({
            to: String(row.provider_subject),
            messages: [{ type: "text", text }],
          }),
          signal: AbortSignal.timeout(10000),
        });
        // LINE HTTP 409 means the same X-Line-Retry-Key was already accepted.
        if (res.ok || res.status === 409) {
          ok = true;
        } else {
          const errBody = await res.text().catch(() => "");
          errMsg = `HTTP ${res.status}: ${errBody}`.slice(0, 500);
        }
      } catch (err: any) {
        errMsg = String(err?.message || err || "NETWORK_ERROR").slice(0, 500);
      }

      if (ok) {
        await tx(async (s) => {
          await s.rows(
            `update notification_outbox
             set status = 'SENT',
                 attempts = attempts + 1,
                 sent_at = now(),
                 last_error = null
             where id = $1 and status = 'PENDING'`,
            row.id,
          );
        }, true);
        sent++;
      } else {
        const updated = await tx(async (s) => {
          return s.maybe(
            `update notification_outbox
             set attempts = attempts + 1,
                 last_error = $2,
                 status = case when attempts + 1 >= 3 then 'FAILED' else 'PENDING' end
             where id = $1 and status = 'PENDING'
             returning status`,
            row.id,
            errMsg,
          );
        }, true);
        if (updated?.status === "FAILED") failed++;
        else retried++;
      }
    }

    return {
      configured: true,
      processed,
      sent,
      skipped_unlinked,
      failed,
      retried,
    };
  } finally {
    if (lockHeld) {
      await lockClient
        .query("select pg_advisory_unlock(88421)")
        .catch(() => {});
    }
    lockClient.release();
  }
}

const startQuerySchema = z.strictObject({
  mode: z.enum(["login", "link"]).default("login"),
  redirect: z.enum(["0", "1"]).default("0"),
});

const callbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
  format: z.enum(["json"]).optional(),
});

const liffBodySchema = z.strictObject({
  id_token: z.string().trim().min(10).max(8192),
  mode: z.enum(["login", "link"]).default("login"),
});

const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);

const notificationsQuerySchema = z.strictObject({
  status: z.preprocess(
    emptyToUndefined,
    z.enum(["PENDING", "SENT", "SKIPPED_UNLINKED", "FAILED"]).optional(),
  ),
  limit: z.preprocess(
    emptyToUndefined,
    z
      .union([
        z
          .string()
          .trim()
          .regex(/^[1-9]\d{0,3}$/)
          .transform((v) => Number.parseInt(v, 10)),
        z.int(),
      ])
      .pipe(z.int().min(1).max(200))
      .optional(),
  ),
});

const dispatchBodySchema = z.strictObject({
  limit: z.int().min(1).max(200).default(50),
});

export function line(
  route: Route,
  app: FastifyInstance,
  canManage: (
    roles: readonly string[],
    path: string,
    write: boolean,
  ) => boolean,
  getProfile: (s: Sql, id: string) => Promise<Record<string, unknown>>,
) {
  const secure =
    process.env.NODE_ENV === "production" ||
    process.env.SECURE_COOKIE === "true";
  const publicRateLimit = {
    rateLimit: {
      max: process.env.ISOLATED_TEST === "1" ? 500 : 10,
      timeWindow: "1 minute",
    },
  };

  async function login(
    verified: NonNullable<Awaited<ReturnType<typeof verifyLineIdToken>>>,
    ip: string,
    action: string,
    reason: string,
  ) {
    return tx(async (s) => {
      const identity = await s.maybe(
        `select e.id,e.user_id from users u join external_identities e on e.user_id=u.id
         where e.provider='LINE' and e.provider_subject=$1 and u.status='ACTIVE'
         for share of u for update of e`,
        verified.sub,
      );
      if (!identity) return null;
      // LINE can omit either field when refreshing a previously linked profile.
      await s.rows(
        `update external_identities set display_name=coalesce($2,display_name),
           picture_url=coalesce($3,picture_url)
         where id=$1 and (($2::text is not null and display_name is distinct from $2)
                      or ($3::text is not null and picture_url is distinct from $3))`,
        identity.id,
        verified.display_name,
        verified.picture_url,
      );
      const user = await getProfile(s, identity.user_id);
      const sid = token();
      const csrfToken = token();
      await s.rows(
        "insert into auth_sessions(user_id,token_hash,csrf,expires_at) values($1,$2,$3,now()+interval '12 hours')",
        identity.user_id,
        digest(sid),
        csrfToken,
      );
      await s.insert("audit_logs", {
        actor_id: identity.user_id,
        action,
        ip,
        epoch: epoch(),
        reason,
        detail: { provider: "LINE", mode: "login" },
      });
      return { user, sid, csrfToken };
    }, true);
  }

  route("GET", "/auth/line/config", "PUBLIC", empty, async () => {
    const cfg = lineConfig();
    return {
      login_enabled: cfg.login_enabled,
      liff_enabled: cfg.liff_enabled,
      messaging_enabled: cfg.messaging_enabled,
      liff_id: cfg.liffId,
    };
  });

  app.route({
    method: "GET",
    url: "/api/v1/auth/line/start",
    config: publicRateLimit,
    handler: async (r, reply) => {
      reply.header("cache-control", "no-store");
      const q = startQuerySchema.parse(r.query ?? {});
      const cfg = lineConfig();

      let userId: string | null = null;
      if (q.mode === "link") {
        const sess = await tx((s) => loadSessionUser(s, r.cookies.sid), false);
        if (!sess) fail("UNAUTHORIZED", 401);
        userId = sess.u.id;
      }

      if (!cfg.login_enabled) {
        return reply.code(503).send({
          error: "LINE_NOT_CONFIGURED",
          message: "LINE Login is not configured",
        });
      }

      const state = token();
      const nonce = token();
      const cookieVal = signOAuthCookie(
        {
          state,
          nonce,
          mode: q.mode,
          user_id: userId,
          exp: Date.now() + 10 * 60 * 1000,
        },
        cfg.channelSecret,
      );
      reply.setCookie("line_oauth", cookieVal, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure,
        maxAge: 600,
      });

      const redirectUri = `${cfg.publicUrl}/api/v1/auth/line/callback`;
      const params = new URLSearchParams({
        response_type: "code",
        client_id: cfg.channelId,
        redirect_uri: redirectUri,
        state,
        scope: "profile openid",
        nonce,
      });
      const authorize_url = `https://access.line.me/oauth2/v2.1/authorize?${params.toString()}`;
      if (q.redirect === "1") {
        return reply.redirect(authorize_url);
      }
      return { authorize_url };
    },
  });

  app.route({
    method: "GET",
    url: "/api/v1/auth/line/callback",
    config: publicRateLimit,
    handler: async (r, reply) => {
      reply.header("cache-control", "no-store");
      const rawCookie = r.cookies.line_oauth;
      reply.clearCookie("line_oauth", {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure,
      });

      const q = callbackQuerySchema.parse(r.query ?? {});
      const wantsJson = q.format === "json";
      const wantsHtml =
        !wantsJson && Boolean(r.headers.accept?.includes("text/html"));
      const cfg = lineConfig();
      if (!cfg.login_enabled) {
        if (wantsHtml)
          return reply.redirect("/?line=error&reason=not_configured");
        return reply.code(503).send({
          error: "LINE_NOT_CONFIGURED",
          message: "LINE Login is not configured",
        });
      }

      if (q.error) {
        if (!wantsJson) {
          return reply.redirect(
            `/?line=error&reason=${encodeURIComponent(q.error)}`,
          );
        }
        return reply
          .code(400)
          .send({ error: "INVALID", message: q.error_description || q.error });
      }

      const oauth = verifyOAuthCookie(rawCookie, cfg.channelSecret);
      if (!oauth || !q.state || !safeEq(q.state, oauth.state)) {
        if (wantsHtml)
          return reply.redirect("/?line=error&reason=invalid_state");
        return reply.code(400).send({
          error: "INVALID_STATE",
          message: "Invalid or expired OAuth state",
        });
      }

      if (!q.code) {
        if (wantsHtml)
          return reply.redirect("/?line=error&reason=missing_code");
        return reply
          .code(400)
          .send({ error: "INVALID", message: "Missing authorization code" });
      }

      // For mode=link, verify current browser session matches oauth.user_id before contacting LINE
      if (oauth.mode === "link") {
        const currentSess = await tx(
          (s) => loadSessionUser(s, r.cookies.sid),
          false,
        );
        if (
          !oauth.user_id ||
          !currentSess ||
          currentSess.u.id !== oauth.user_id
        ) {
          if (wantsJson) {
            return reply.code(403).send({
              error: "FORBIDDEN",
              message: "SESSION_MISMATCH",
            });
          }
          return reply.redirect("/?line=error&reason=session_mismatch");
        }
      }

      // External HTTP calls strictly outside any DB transaction
      const redirectUri = `${cfg.publicUrl}/api/v1/auth/line/callback`;
      const idToken = await exchangeLineCode(
        q.code,
        redirectUri,
        cfg.channelId,
        cfg.channelSecret,
      );
      if (!idToken) {
        if (wantsHtml)
          return reply.redirect("/?line=error&reason=token_exchange_failed");
        return reply.code(401).send({
          error: "UNAUTHORIZED",
          message: "LINE token exchange failed",
        });
      }

      const verified = await verifyLineIdToken(
        idToken,
        cfg.channelId,
        oauth.nonce,
      );
      if (!verified) {
        if (wantsHtml)
          return reply.redirect("/?line=error&reason=verify_failed");
        return reply.code(401).send({
          error: "UNAUTHORIZED",
          message: "LINE id_token verification failed",
        });
      }

      if (oauth.mode === "link") {
        let linked: any;
        try {
          linked = await tx(async (s) => {
            const currentSess = await loadSessionUser(s, r.cookies.sid);
            if (
              !oauth.user_id ||
              !currentSess ||
              currentSess.u.id !== oauth.user_id
            ) {
              fail("FORBIDDEN", 403, "SESSION_MISMATCH");
            }
            const bySub = await s.maybe(
              "select user_id from external_identities where provider='LINE' and provider_subject=$1",
              verified.sub,
            );
            if (bySub && bySub.user_id !== oauth.user_id) {
              fail("CONFLICT", 409, "LINE_ALREADY_LINKED");
            }
            const row = await s.one(
              `insert into external_identities(user_id, provider, provider_subject, display_name, picture_url)
               values($1, 'LINE', $2, $3, $4)
               on conflict (user_id, provider) do update
                 set provider_subject = excluded.provider_subject,
                     display_name = excluded.display_name,
                     picture_url = excluded.picture_url,
                     linked_at = now()
               returning *`,
              oauth.user_id,
              verified.sub,
              verified.display_name,
              verified.picture_url,
            );
            await s.insert("audit_logs", {
              actor_id: oauth.user_id,
              action: "GET /auth/line/callback",
              ip: clientIp(r),
              epoch: epoch(),
              reason: "LINE_LINK",
              detail: { provider: "LINE", mode: "link" },
            });
            return row;
          }, true);
        } catch (err: any) {
          if (!wantsJson && err?.status === 403) {
            return reply.redirect("/?line=error&reason=session_mismatch");
          }
          if (!wantsJson && (err?.status === 409 || err?.code === "23505")) {
            return reply.redirect("/?line=error&reason=already_linked");
          }
          throw err;
        }

        if (wantsJson) {
          return JSON.parse(
            json({
              linked: true,
              provider: "LINE",
              display_name: linked.display_name,
              picture_url: linked.picture_url,
              linked_at: linked.linked_at,
            }),
          );
        }
        return reply.redirect("/?line=linked");
      }

      // mode === 'login'
      const loginResult = await login(
        verified,
        clientIp(r),
        "GET /auth/line/callback",
        "LINE_LOGIN",
      );

      if (!loginResult) {
        if (wantsHtml) {
          return reply.redirect("/?line=unlinked");
        }
        return reply.code(401).send({
          error: "LINE_NOT_LINKED",
          message: "LINE account is not linked",
        });
      }

      reply.setCookie("sid", loginResult.sid, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure,
        maxAge: 43200,
      });
      if (q.format === "json") {
        return JSON.parse(
          json({
            user: loginResult.user,
            csrf_token: loginResult.csrfToken,
            csrfToken: loginResult.csrfToken,
          }),
        );
      }
      return reply.redirect("/?line=login_ok");
    },
  });

  app.route({
    method: "POST",
    url: "/api/v1/auth/line/liff",
    config: publicRateLimit,
    handler: async (r, reply) => {
      reply.header("cache-control", "no-store");
      const cfg = lineConfig();
      if (!cfg.channelId) {
        return reply.code(503).send({
          error: "LINE_NOT_CONFIGURED",
          message: "LINE Login is not configured",
        });
      }
      const b = liffBodySchema.parse(r.body ?? {});

      if (b.mode === "link") {
        const sess = await tx((s) => loadSessionUser(s, r.cookies.sid), false);
        if (!sess) fail("UNAUTHORIZED", 401);
        if (sess.csrf !== r.headers["x-csrf-token"]) fail("CSRF", 403);
      }

      // External HTTP call strictly outside any DB transaction
      const verified = await verifyLineIdToken(b.id_token, cfg.channelId);
      if (!verified) {
        return reply
          .code(401)
          .send({ error: "UNAUTHORIZED", message: "Invalid LINE id_token" });
      }

      if (b.mode === "link") {
        const linked = await tx(async (s) => {
          const sess = await loadSessionUser(s, r.cookies.sid);
          if (!sess) fail("UNAUTHORIZED", 401);
          if (sess.csrf !== r.headers["x-csrf-token"]) fail("CSRF", 403);
          const bySub = await s.maybe(
            "select user_id from external_identities where provider='LINE' and provider_subject=$1",
            verified.sub,
          );
          if (bySub && bySub.user_id !== sess.u.id) {
            fail("CONFLICT", 409, "LINE_ALREADY_LINKED");
          }
          const row = await s.one(
            `insert into external_identities(user_id, provider, provider_subject, display_name, picture_url)
             values($1, 'LINE', $2, $3, $4)
             on conflict (user_id, provider) do update
               set provider_subject = excluded.provider_subject,
                   display_name = excluded.display_name,
                   picture_url = excluded.picture_url,
                   linked_at = now()
             returning *`,
            sess.u.id,
            verified.sub,
            verified.display_name,
            verified.picture_url,
          );
          await s.insert("audit_logs", {
            actor_id: sess.u.id,
            action: "POST /auth/line/liff",
            ip: clientIp(r),
            epoch: epoch(),
            reason: "LINE_LIFF_LINK",
            detail: { provider: "LINE", mode: "link" },
          });
          return row;
        }, true);

        return JSON.parse(
          json({
            linked: true,
            provider: "LINE",
            display_name: linked.display_name,
            picture_url: linked.picture_url,
            linked_at: linked.linked_at,
          }),
        );
      }

      // mode === 'login'
      const loginResult = await login(
        verified,
        clientIp(r),
        "POST /auth/line/liff",
        "LINE_LIFF_LOGIN",
      );

      if (!loginResult) {
        return reply.code(401).send({
          error: "LINE_NOT_LINKED",
          message: "LINE account is not linked",
        });
      }

      reply.setCookie("sid", loginResult.sid, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure,
        maxAge: 43200,
      });
      return JSON.parse(
        json({
          user: loginResult.user,
          csrf_token: loginResult.csrfToken,
          csrfToken: loginResult.csrfToken,
        }),
      );
    },
  });

  route("GET", "/me/line", "ANY", empty, async ({ s, u }) => {
    const cfg = lineConfig();
    const row = await s.maybe(
      "select display_name, picture_url, linked_at from external_identities where user_id=$1 and provider='LINE'",
      u.id,
    );
    return {
      linked: Boolean(row),
      provider: "LINE",
      display_name: row?.display_name ?? null,
      picture_url: row?.picture_url ?? null,
      linked_at: row?.linked_at ?? null,
      login_enabled: cfg.login_enabled,
      liff_enabled: cfg.liff_enabled,
      messaging_enabled: cfg.messaging_enabled,
    };
  });

  route("DELETE", "/me/line", "ANY", empty, async ({ s, u }) => {
    await s.rows(
      "delete from external_identities where user_id=$1 and provider='LINE'",
      u.id,
    );
    await s.rows(
      `update users set avatar_mode=case when avatar_data_url is not null then 'CUSTOM' else 'DEFAULT' end
       where id=$1 and avatar_mode='LINE'`,
      u.id,
    );
    return { unlinked: true };
  });

  route("GET", "/admin/line/status", "ADMIN", empty, async ({ s }) => {
    const cfg = lineConfig();
    const linked = await s.one(
      "select count(*)::int as cnt from external_identities where provider='LINE'",
    );
    const counts = await s.rows(
      "select status, count(*)::int as cnt from notification_outbox group by status",
    );
    const notifications: Record<string, number> = {
      PENDING: 0,
      SENT: 0,
      SKIPPED_UNLINKED: 0,
      FAILED: 0,
      total: 0,
    };
    for (const c of counts) {
      notifications[String(c.status)] = Number(c.cnt);
      notifications.total += Number(c.cnt);
    }
    return {
      login_enabled: cfg.login_enabled,
      liff_enabled: cfg.liff_enabled,
      messaging_enabled: cfg.messaging_enabled,
      liff_id: cfg.liffId,
      linked_users_count: Number(linked.cnt),
      notifications,
    };
  });

  route(
    "GET",
    "/admin/notifications",
    "ADMIN",
    notificationsQuerySchema,
    async ({ s }, b) => {
      const limit = b.limit ?? 50;
      return s.rows(
        `select n.*, u.email
         from notification_outbox n
         join users u on u.id = n.user_id
         where ($1::text is null or n.status = $1)
         order by n.created_at desc, n.id desc
         limit $2`,
        b.status ?? null,
        limit,
      );
    },
  );

  app.route({
    method: "POST",
    url: "/api/v1/admin/notifications/dispatch",
    handler: async (r, reply) => {
      reply.header("cache-control", "no-store");
      const b = dispatchBodySchema.parse(r.body ?? {});
      const key = r.headers["idempotency-key"];
      if (typeof key !== "string" || !/^[-A-Za-z0-9_.:]{8,128}$/.test(key)) {
        fail("IDEMPOTENCY_REQUIRED", 400);
      }
      const request_hash = digest(json(["POST", r.url, b]));

      // Step 1: validate auth, CSRF, write lease, idempotency & scan scheduled reminders in DB tx
      const pre = await tx(async (s) => {
        const sess = await loadSessionUser(s, r.cookies.sid);
        if (!sess) fail("UNAUTHORIZED", 401);
        owned(canManage(sess.u.roles, "/admin/notifications/dispatch", true));
        if (sess.csrf !== r.headers["x-csrf-token"]) fail("CSRF", 403);

        await s.rows(
          "select pg_advisory_xact_lock(hashtextextended($1,0))",
          sess.u.id + key,
        );
        const prev = await s.maybe(
          "select * from idempotency_keys where actor_id=$1 and key=$2",
          sess.u.id,
          key,
        );
        if (prev) {
          if (prev.request_hash !== request_hash) fail("IDEMPOTENCY_CONFLICT");
          return { cached: true as const, response: prev.response };
        }

        const scanned = await scanScheduledNotifications(s);
        return { cached: false as const, actorId: sess.u.id, scanned };
      }, true);

      if (pre.cached) {
        return JSON.parse(json(pre.response));
      }

      // Step 2: external HTTP dispatch strictly outside DB tx
      const dispatch = await dispatchPendingNotifications(defaultPool, b.limit);
      const out = { scanned: pre.scanned, ...dispatch };

      // Step 3: persist idempotency key & audit log in DB tx
      await tx(async (s) => {
        await s.rows(
          `insert into idempotency_keys(actor_id, key, request_hash, response)
           values($1, $2, $3, $4::jsonb)
           on conflict (actor_id, key) do nothing`,
          pre.actorId,
          key,
          request_hash,
          json(out),
        );
        await s.insert("audit_logs", {
          actor_id: pre.actorId,
          action: "POST /admin/notifications/dispatch",
          ip: clientIp(r),
          epoch: epoch(),
          reason: "/admin/notifications/dispatch",
          detail: { request_hash, summary: out },
        });
      }, true);

      return JSON.parse(json(out));
    },
  });
}
