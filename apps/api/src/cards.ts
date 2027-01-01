import { randomUUID } from "node:crypto";
import { allocate } from "@booking/shared";
import {
  z,
  str,
  id,
  empty,
  pos,
  signed,
  time,
  ensure,
  fail,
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
export function dedicated(card: any) {
  return /^__(COHORT|SPECIAL)__:/.test(card.plan_snapshot?.category ?? "");
}
export async function expire(c: Ctx, only?: string) {
  const rows = await c.s.rows(
    "select * from student_cards where ($1::uuid is null or id=$1) and status in ('ACTIVE','PENDING_ACTIVATION') and coalesce(expires_at,activate_by)<clock_timestamp() and not (coalesce(plan_snapshot->>'category' ~ '^__(COHORT|SPECIAL)__:',false) and (balance_points>0 or reserved_points>0)) order by id for update",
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

async function lockActiveCards(c: Ctx, ...ids: string[]) {
  // Acquire the entire set before expire() can lock an individual card.
  const rows = await c.s.rows(
    "select * from student_cards where id=any($1::uuid[]) order by id for update",
    ids,
  );
  if (rows.length !== ids.length) fail("NOT_FOUND", 404);
  for (const row of rows) await expire(c, row.id);
  const active = await c.s.rows(
    "select * from student_cards where id=any($1::uuid[]) and status='ACTIVE' and expires_at>clock_timestamp()",
    ids,
  );
  ensure(active.length === ids.length, "CARD_INACTIVE");
  return ids.map((id) => active.find((x) => x.id === id.toLowerCase())!);
}

async function postTransfer(
  c: Ctx,
  kind: "ROLLOVER" | "TRANSFER",
  from_card_id: string,
  to_card_id: string,
  points: bigint,
  amount_minor: bigint,
  reason: string,
  transfer_id = randomUUID(),
) {
  // post_card_transfer writes both ledger entries and closes a rollover source.
  await c.s.insert("card_transfers", {
    id: transfer_id,
    kind,
    from_card_id,
    to_card_id,
    points,
    amount_minor,
    actor_id: c.u.id,
    reason,
  });
  return { transfer_id, from_card_id, to_card_id, points, amount_minor };
}

const dayMs = 86_400_000;

async function unfreezeCard(
  c: Ctx,
  cardId: string,
  reason: string,
  actorId: string,
) {
  const { s } = c;
  const before = await s.one(
    "select * from student_cards where id=$1 for update",
    cardId,
  );
  ensure(before.status === "FROZEN", "CARD_NOT_FROZEN");
  c.before = before;
  const freeze = await s.one(
    "select * from card_freezes where card_id=$1 and status='ACTIVE' for update",
    cardId,
  );
  const now = new Date();
  const plannedDays = Math.max(
    1,
    Math.round(
      (freeze.planned_resume_at.getTime() - freeze.frozen_at.getTime()) / dayMs,
    ),
  );
  const elapsedMs = Math.max(0, now.getTime() - freeze.frozen_at.getTime());
  const actualDays = Math.min(
    plannedDays,
    Math.max(1, Math.ceil(elapsedMs / dayMs)),
  );
  const newExpiry = new Date(freeze.old_expiry.getTime() + actualDays * dayMs);
  const resumed = await s.one(
    `update card_freezes set status='RESUMED',resumed_at=$2,new_expiry=$3,resume_reason=$4,resume_actor_id=$5
       where id=$1 and status='ACTIVE' returning *`,
    freeze.id,
    now,
    newExpiry,
    reason,
    actorId,
  );
  await s.insert("card_extensions", {
    card_id: cardId,
    old_expiry: freeze.old_expiry,
    new_expiry: newExpiry,
    reason: `解凍展延(${actualDays}天)：${reason}`,
  });
  const card = await s.one(
    "update student_cards set status='ACTIVE',expires_at=$2 where id=$1 returning *",
    cardId,
    newExpiry,
  );
  return { card, freeze: resumed, extended_days: actualDays };
}

export async function autoUnfreeze(c: Ctx) {
  // Lock cards first, as in manual resumption. A concurrent worker can skip busy cards.
  const due = await c.s.rows(`select f.card_id,f.actor_id from student_cards c
    join card_freezes f on f.card_id=c.id
    where f.status='ACTIVE' and f.planned_resume_at<=clock_timestamp() and c.status='FROZEN'
    order by c.id for update of c,f skip locked`);
  for (const f of due)
    await unfreezeCard(c, f.card_id, "SCHEDULED_AUTO_UNFREEZE", f.actor_id);
  return { resumed: due.length };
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
  route("GET", "/admin/cards/:id/ledger", "ADMIN", empty, ({ s, ref }) =>
    s.rows(
      "select * from card_ledger where card_id=$1 order by sequence_no",
      ref,
    ),
  );
  route("GET", "/admin/cards", "ADMIN", empty, async ({ s }) =>
    s.rows("select * from student_cards"),
  );
  route("GET", "/admin/cards/transfers", "ADMIN", empty, async ({ s }) =>
    s.rows(`select t.*,f.student_id from_student_id,d.student_id to_student_id
      from card_transfers t join student_cards f on f.id=t.from_card_id
      join student_cards d on d.id=t.to_card_id order by t.created_at desc,t.id desc`),
  );
  route(
    "POST",
    "/admin/cards/rollover",
    "FINANCE",
    z.strictObject({ from_card_id: id, to_card_id: id, reason: str }),
    async (c, b) => {
      ensure(b.from_card_id.toLowerCase() !== b.to_card_id.toLowerCase());
      const [from, to] = await lockActiveCards(c, b.from_card_id, b.to_card_id);
      ensure(from.student_id === to.student_id, "DIFFERENT_STUDENT");
      ensure(!dedicated(from) && !dedicated(to), "DEDICATED_CARD");
      ensure(BigInt(from.reserved_points) === 0n, "RESERVED_POINTS");
      const points = BigInt(from.balance_points);
      ensure(points > 0n, "EMPTY_CARD");
      const { src, dst } = await c.s.one(
        `select exists(select from card_payment_sources where card_id=$1) src,
                exists(select from card_payment_sources where card_id=$2) dst`,
        from.id,
        to.id,
      );
      ensure(src === dst, "MIXED_REFUND_SOURCE");
      return postTransfer(
        c,
        "ROLLOVER",
        from.id,
        to.id,
        points,
        BigInt(from.available_value_minor),
        b.reason,
      );
    },
  );
  route(
    "POST",
    "/admin/cards/transfer",
    "FINANCE",
    z.strictObject({
      from_card_id: id,
      to_student_id: id,
      points: pos,
      reason: str,
    }),
    async (c, b) => {
      const { s } = c;
      const student = await s.one(
        `select d.id from students d join users u on u.id=d.user_id
         where d.id=$1 and u.status='ACTIVE' for share of d,u`,
        b.to_student_id,
      );
      const [from] = await lockActiveCards(c, b.from_card_id);
      ensure(student.id !== from.student_id, "SAME_STUDENT");
      ensure(!dedicated(from), "DEDICATED_CARD");
      const points = BigInt(b.points),
        balance = BigInt(from.balance_points);
      if (points > balance) fail("INSUFFICIENT_POINTS");
      const amount = allocate(
        BigInt(from.available_value_minor),
        points,
        balance,
      );
      const transferId = randomUUID();
      // Copy timestamps in PostgreSQL to retain the source's full precision.
      const to = await s.one(
        `insert into student_cards(student_id,origin_transfer_id,original_points,paid_amount_minor,
          valid_from,expires_at,plan_snapshot,status)
         select $1,$2,$3,$4,valid_from,expires_at,plan_snapshot || jsonb_build_object('transferred_from',id),'ACTIVE'
         from student_cards where id=$5 returning id`,
        student.id,
        transferId,
        points,
        amount,
        from.id,
      );
      await s.insert("card_value_lots", {
        card_id: to.id,
        unit_price_num: amount,
        unit_price_den: points,
      });
      const result = await postTransfer(
        c,
        "TRANSFER",
        from.id,
        to.id,
        points,
        amount,
        b.reason,
        transferId,
      );
      return { ...result, to_student_id: student.id };
    },
  );
  route("POST", "/admin/cards/expire", "FINANCE", empty, (c) => expire(c));
  route("GET", "/admin/cards/:id/freezes", "ADMIN", empty, ({ s, ref }) =>
    s.rows(
      "select * from card_freezes where card_id=$1 order by frozen_at desc,id desc",
      ref,
    ),
  );
  route(
    "POST",
    "/admin/cards/:id/freeze",
    "FINANCE",
    z.strictObject({ freeze_days: z.int().min(1).max(180), reason: str }),
    async (c, b) => {
      const { s, ref, u } = c;
      const [before] = await lockActiveCards(c, ref);
      ensure(BigInt(before.reserved_points) === 0n, "RESERVED_POINTS");
      ensure(BigInt(before.balance_points) > 0n, "EMPTY_CARD");
      c.before = before;
      const now = new Date();
      const freeze = await s.insert("card_freezes", {
        card_id: ref,
        frozen_at: now,
        planned_resume_at: new Date(now.getTime() + b.freeze_days * dayMs),
        old_expiry: before.expires_at,
        status: "ACTIVE",
        reason: b.reason,
        actor_id: u.id,
      });
      const card = await s.one(
        "update student_cards set status='FROZEN' where id=$1 returning *",
        ref,
      );
      return { card, freeze };
    },
  );
  route(
    "POST",
    "/admin/cards/:id/unfreeze",
    "FINANCE",
    z.strictObject({ reason: str }),
    (c, b) => unfreezeCard(c, c.ref, b.reason, c.u.id),
  );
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
