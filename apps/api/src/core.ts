import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { pool } from "@booking/db";
import type { PoolClient } from "pg";
import type { FastifyRequest, FastifyReply } from "fastify";
import type { Principal as SharedPrincipal, ErrorCode, Role } from "@booking/shared";
import { z } from "zod";
type Principal = SharedPrincipal & {
  kiosk_mode?: boolean;
  session_scope?: "FULL" | "KIOSK";
};
export { z };
export const id = z.uuid(),
  str = z.string().trim().min(1).max(240),
  pos = z.string().regex(/^[1-9]\d{0,17}$/),
  money = z.string().regex(/^(0|[1-9]\d{0,17})$/),
  signed = z.string().regex(/^-?[1-9]\d{0,17}$/),
  time = z.iso
    .datetime({ offset: true, precision: undefined })
    .refine((v) => !/[.]\d{4}/.test(v)),
  date = z.iso.date(),
  empty = z.strictObject({});
export const json = (o: unknown) =>
  JSON.stringify(o, (_, v) => (typeof v === "bigint" ? v.toString() : v));
export const digest = (v: string) =>
  createHash("sha256").update(v).digest("hex");
export const token = () => randomBytes(32).toString("hex");
const derive = (pw: string, salt: string) =>
  new Promise<Buffer>((ok, no) =>
    scrypt(
      pw,
      salt,
      64,
      { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
      (e, k) => (e ? no(e) : ok(k)),
    ),
  );
export async function hash(pw: string) {
  const salt = token();
  return salt + ":" + (await derive(pw, salt)).toString("hex");
}
export async function verify(pw: string, stored: string | null) {
  const [s, h] = (stored || "dummy:" + "0".repeat(128)).split(":");
  return (
    pw.length <= 256 &&
    timingSafeEqual(await derive(pw, s), Buffer.from(h, "hex")) &&
    !!stored
  );
}
export class Failure extends Error {
  status: number;
  code: ErrorCode;
  constructor(s: number, c: ErrorCode, msg: string) {
    super(msg);
    this.status = s;
    this.code = c;
  }
}
export function fail(
  code: ErrorCode = "CONFLICT",
  status = 409,
  msg: string = code,
): never {
  throw new Failure(status, code, msg);
}
export function ensure(b: unknown, msg = "CONFLICT"): asserts b {
  if (!b) fail("CONFLICT", 409, msg);
}
export const node = () => process.env.NODE_ID || "local",
  epoch = () => process.env.LEASE_EPOCH || "1";
export class Sql {
  c: PoolClient;
  constructor(c: PoolClient) {
    this.c = c;
  }
  async rows(q: string, ...args: unknown[]) {
    return (await this.c.query(q, args)).rows;
  }
  async maybe(q: string, ...args: unknown[]) {
    return (await this.rows(q, ...args))[0];
  }
  async one(q: string, ...args: unknown[]) {
    return (await this.maybe(q, ...args)) ?? fail("NOT_FOUND", 404);
  }
  async insert(table: string, fields: Record<string, unknown>) {
    const items = Object.entries(fields).filter(([, v]) => v !== undefined);
    return this.one(
      "insert into " +
        table +
        " (" +
        items.map(([k]) => k).join(",") +
        ") values (" +
        items.map((_, i) => "$" + (i + 1)).join(",") +
        ") returning *",
      ...items.map(([, v]) => v),
    );
  }
}
export async function tx<T>(
  fn: (s: Sql) => Promise<T>,
  write = true,
  repeat = false,
  exclusive = false,
) {
  for (let attempt = 0; ; attempt++) {
    const c = await pool.connect(),
      s = new Sql(c);
    try {
      await c.query(repeat ? "begin isolation level repeatable read" : "begin");
      if (write) {
        await s.rows(
          exclusive
            ? "select pg_advisory_xact_lock(40101)"
            : "select pg_advisory_xact_lock_shared(40101)",
        );
        const l = await s.maybe(
          "select 1 from write_leases where scope='business' and holder_node_id=$1 and epoch=$2 and state='ACTIVE' and lease_until>clock_timestamp() for share",
          node(),
          epoch(),
        );
        if (!l) fail("FENCED", 503);
      }
      const out = await fn(s);
      await c.query("commit");
      return out;
    } catch (e: any) {
      await c.query("rollback").catch(() => {});
      if (
        ((repeat && e?.code === "40001") || e?.code === "40P01") &&
        attempt < 3
      ) {
        await new Promise((ok) => setTimeout(ok, 25 * (attempt + 1)));
        continue;
      }
      throw e;
    } finally {
      c.release();
    }
  }
}
export async function renew() {
  const autoReclaim =
    process.env.AUTO_RECLAIM_LEASE !== "false" &&
    (process.env.AUTO_RECLAIM_LEASE === "true" ||
      process.env.LOCAL_DEMO === "1" ||
      process.env.ISOLATED_TEST === "1" ||
      (process.env.NODE_ENV !== "production" &&
        process.env.EMBEDDED_LOCAL === "1"));
  const result = await pool.query(
    "update write_leases set lease_until=clock_timestamp()+interval '45 seconds' where scope='business' and holder_node_id=$1 and epoch=$2 and state='ACTIVE' and (lease_until>clock_timestamp() or $3)",
    [node(), epoch(), autoReclaim],
  );
  if (result.rowCount === 0)
    console.error(JSON.stringify({ event: "write_lease_renew_zero_rows", node: node(), epoch: epoch() }));
  return result;
}
function isLoopbackAddr(addr: string | undefined): boolean {
  if (!addr) return false;
  return (
    addr === "127.0.0.1" ||
    addr === "::1" ||
    addr === "::ffff:127.0.0.1" ||
    addr.startsWith("127.")
  );
}
export function clientIp(req: FastifyRequest): string {
  if (process.env.TRUST_PROXY === "false") return req.ip;
  const remote = req.socket?.remoteAddress;
  if (isLoopbackAddr(remote)) {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string") {
      const trimmed = cf.trim();
      if (trimmed && trimmed.length <= 64 && /^[0-9a-fA-F:.]+$/.test(trimmed)) {
        return trimmed;
      }
    }
  }
  return req.ip;
}
export type Ctx = {
  s: Sql;
  u: Principal;
  r: FastifyRequest;
  reply: FastifyReply;
  ref: string;
  before?: unknown;
  afterCommit?: () => void;
};
export type Access = Role | "ANY" | "PUBLIC" | "FINANCE";
export type Route = <T extends z.ZodType>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  access: Access,
  schema: T,
  fn: (c: Ctx, b: z.infer<T>) => Promise<unknown>,
) => void;
export function owned(ok: boolean) {
  if (!ok) fail("FORBIDDEN", 403);
}
export async function journal(
  s: Sql,
  kind: string,
  source_id: string,
  debit: string,
  credit: string,
  x: bigint,
) {
  if (!x) return;
  ensure(x > 0n);
  const e = await s.insert("journal_entries", { kind, source_id });
  await s.rows(
    "insert into journal_lines(entry_id,account,debit_minor,credit_minor) values($1,$2,$4,0),($1,$3,0,$4)",
    e.id,
    debit,
    credit,
    x,
  );
}
export async function ledger(
  c: Ctx,
  card_id: string,
  event_type: string,
  p: bigint,
  v: bigint,
  r = 0n,
  rv = 0n,
  allocation_id?: string,
  reason = event_type,
  reversal_of_id?: string,
) {
  return c.s.insert("card_ledger", {
    card_id,
    event_type,
    available_points_delta: p,
    available_value_delta_minor: v,
    reserved_points_delta: r,
    reserved_value_delta_minor: rv,
    allocation_id,
    actor_id: c.u.id,
    reason,
    reversal_of_id,
  });
}
export function canSeeFinance(roles: readonly string[]) {
  return roles.includes("ADMIN") || roles.includes("FINANCE_ADMIN");
}

export async function counterStudent(s: Sql, id: string) {
  return s.one(
    `select d.id,d.user_id from students d join users u on d.user_id=u.id
    where d.id=$1 and u.status in ('ACTIVE','PENDING_CLAIM') for share of u`,
    id,
  );
}
export async function lockTeacher(s: Sql, t: string) {
  await s.one("select id from teachers where id=$1 and active for update", t);
}
export async function openDate(s: Sql, stamp: Date) {
  await s.rows(
    "select check_period(($1::timestamptz at time zone 'Asia/Taipei')::date)",
    stamp,
  );
}
