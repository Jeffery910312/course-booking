import { allocate } from "@booking/shared";
import {
  z,
  str,
  id,
  empty,
  signed,
  time,
  ensure,
  ledger,
  journal,
  type Route,
  type Ctx,
} from "./core.ts";
export function validity(
  p: Record<string, any>,
  d: Date,
): { valid_from: Date; expires_at: Date } {
  if (p.activation_mode === "FIXED_PERIOD")
    return {
      valid_from: new Date(p.fixed_from),
      expires_at: new Date(p.fixed_until),
    };
  const local = new Date(d.getTime() + 28800000);
  local.setUTCHours(0, 0, 0, 0);
  const valid_from = new Date(local.getTime() - 28800000);
  if (p.valid_days) local.setUTCDate(local.getUTCDate() + p.valid_days);
  else {
    const day = local.getUTCDate();
    local.setUTCMonth(local.getUTCMonth() + p.valid_months);
    if (day !== local.getUTCDate()) local.setUTCDate(1);
  }
  return { valid_from, expires_at: new Date(local.getTime() - 28800001) };
}
export async function expire(c: Ctx, only?: string) {
  const rows = await c.s.rows(
    "select * from student_cards where ($1::uuid is null or id=$1) and status in ('ACTIVE','PENDING_ACTIVATION') and coalesce(expires_at,activate_by)<clock_timestamp() order by id for update",
    only ?? null,
  );
  for (const x of rows) {
    const v = BigInt(x.available_value_minor);
    const e = await ledger(c, x.id, "EXPIRE", -BigInt(x.balance_points), -v);
    await journal(c.s, "EXPIRY", e.id, "AVAILABLE", "EXPIRY_HOLD", v);
    await c.s.rows(
      "update student_cards set status='EXPIRED' where id=$1",
      x.id,
    );
  }
  return { expired: rows.length };
}
export function cards(route: Route) {
  route("GET", "/me/cards", "STUDENT", empty, async ({ s, u }) =>
    s.rows(
      "select * from student_cards where student_id=$1 and status<>'VOIDED'",
      u.student_id,
    ),
  );
  route(
    "GET",
    "/me/cards/:id/ledger",
    "STUDENT",
    empty,
    async ({ s, u, ref }) =>
      s.rows(
        "select l.* from card_ledger l join student_cards c on l.card_id=c.id where c.id=$1 and c.student_id=$2 order by sequence_no",
        ref,
        u.student_id,
      ),
  );
  route("GET", "/admin/cards", "ADMIN", empty, async ({ s }) =>
    s.rows("select * from student_cards"),
  );
  route("POST", "/admin/cards/expire", "FINANCE", empty, (c) => expire(c));
  route(
    "POST",
    "/admin/cards/:id/extend",
    "FINANCE",
    z.strictObject({
      expires_at: time,
      reason: str,
      restore: z.boolean().default(false),
    }),
    async (c, b) => {
      const { s, ref } = c;
      await expire(c, ref);
      const x = await s.one(
        "select * from student_cards where id=$1 and status in ('EXPIRED','ACTIVE') for update",
        ref,
      );
      c.before = x;
      const next = new Date(b.expires_at);
      ensure(next > new Date() && next > (x.expires_at || x.activate_by));
      await s.insert("card_extensions", {
        card_id: ref,
        old_expiry: x.expires_at ?? x.activate_by,
        new_expiry: next,
        reason: b.reason,
      });
      if (b.restore) {
        ensure(x.status === "EXPIRED");
        const old = await s.rows(
          `select * from card_ledger e where card_id=$1 and event_type in ('EXPIRE','EXPIRE_RETURNED') and not exists(select from card_ledger r where r.reversal_of_id=e.id)`,
          ref,
        );
        for (const l of old) {
          const v = -BigInt(l.available_value_delta_minor);
          const e = await ledger(
            c,
            ref,
            "EXPIRE_REVERSAL",
            -BigInt(l.available_points_delta),
            v,
            0n,
            0n,
            undefined,
            b.reason,
            l.id,
          );
          await journal(s, "RESTORE", e.id, "EXPIRY_HOLD", "AVAILABLE", v);
        }
      }
      return s.one(
        "update student_cards set status='ACTIVE',valid_from=coalesce(valid_from,now()),expires_at=$2 where id=$1 returning *",
        ref,
        next,
      );
    },
  );
  route(
    "POST",
    "/admin/cards/:id/adjustments",
    "FINANCE",
    z.strictObject({ points: signed, reason: str }),
    async (c, b) => {
      const x = await c.s.one(
        "select * from student_cards where id=$1 and status='ACTIVE' and expires_at>=now() for update",
        c.ref,
      );
      c.before = x;
      const p = BigInt(b.points);
      ensure(BigInt(x.balance_points) + p >= 0n);
      const v =
        p > 0n
          ? 0n
          : allocate(
              BigInt(x.available_value_minor),
              -p,
              BigInt(x.balance_points),
            );
      const e = await ledger(
        c,
        c.ref,
        p > 0 ? "MANUAL_CREDIT" : "MANUAL_DEBIT",
        p,
        -v,
        0n,
        0n,
        undefined,
        b.reason,
      );
      await journal(c.s, "ADJUST", e.id, "AVAILABLE", "ADJUSTMENT", v);
      return e;
    },
  );
  route(
    "POST",
    "/admin/ledger/:id/reverse",
    "FINANCE",
    z.strictObject({ reason: str }),
    async (c, b) => {
      const l = await c.s.one(
        "select e.* from card_ledger e join student_cards a on a.id=e.card_id where e.id=$1 and event_type in ('MANUAL_CREDIT','MANUAL_DEBIT') and a.status='ACTIVE' and a.expires_at>=now() for update of a",
        c.ref,
      );
      ensure(
        !(await c.s.maybe(
          "select from card_ledger where card_id=$1 and sequence_no>$2",
          l.card_id,
          l.sequence_no,
        )),
        "LATER_ACTIVITY",
      );
      const v = -BigInt(l.available_value_delta_minor);
      const e = await ledger(
        c,
        l.card_id,
        "REVERSAL",
        -BigInt(l.available_points_delta),
        v,
        0n,
        0n,
        undefined,
        b.reason,
        l.id,
      );
      await journal(c.s, "ADJUST_REVERSAL", e.id, "ADJUSTMENT", "AVAILABLE", v);
      return e;
    },
  );
}
