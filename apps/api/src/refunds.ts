import { randomUUID } from "node:crypto";
import { allocate } from "@booking/shared";
import {
  z,
  id,
  empty,
  str,
  pos,
  ensure,
  fail,
  ledger,
  journal,
  type Route,
  type Sql,
  type Ctx,
} from "./core.ts";
import { dedicated, validity } from "./cards.ts";
import { lockBank } from "./sales.ts";
import { loadSessionForBooking, promoteWaitlist } from "./bookings.ts";

// Call with the order locked. Only the release trigger mutates redeemed_count.
export async function cancelPendingOrder(
  s: Sql,
  orderId: string,
  reason: string,
) {
  await s.one(
    `update orders set status='CANCELLED', cancelled_at=clock_timestamp(),
    cancel_reason=$2, needs_refund_review=false
    where id=$1 and status in ('PENDING_PAYMENT','PENDING_REVIEW') returning id`,
    orderId,
    reason,
  );
  await s.rows(
    `insert into coupon_releases(redemption_id,order_id,coupon_id,student_id,reason)
    select id,order_id,coupon_id,student_id,$2 from active_coupon_redemptions
    where order_id=$1`,
    orderId,
    reason,
  );
}

// A seat may already have been taken after its deadline. Re-read capacity
// under the reservation lock for each released seat, including repeated IDs.
export async function promoteReleasedSeats(c: Ctx, ids: string[]) {
  if (!ids.length) return;
  const released = new Map<string, number>();
  for (const id of ids) released.set(id, (released.get(id) ?? 0) + 1);
  const sessions = await c.s.rows(
    `select a.id from class_sessions a
    where a.id=any($1::uuid[]) and a.status='PUBLISHED'
    and a.starts_at-a.cancel_hours*interval '1 hour'>clock_timestamp()
    and exists(select from waitlist_entries w where w.session_id=a.id and w.status='WAITING')
    order by a.starts_at,a.id for update of a`,
    ids,
  );
  for (const { id } of sessions) {
    for (let remaining = released.get(id) ?? 0; remaining > 0; remaining--) {
      const session = await loadSessionForBooking(c, id);
      const { held } = await c.s.one("select active_holds($1) held", id);
      if (
        session.booked_count + held >= session.capacity ||
        session.deadline <= new Date()
      )
        break;
      await promoteWaitlist(c, session);
    }
  }
}

async function refundSlices(
  s: Sql,
  cardId: string,
  studentId: string,
  amount: bigint,
  points: bigint,
) {
  // Lock in a stable order, then read approvals in a fresh READ COMMITTED snapshot.
  const locked = await s.rows(
    `select p.id from payments p join orders o on o.id=p.order_id
     where o.student_id=$2 and exists(select from card_payment_sources cps
       where cps.card_id=$1 and cps.payment_id=p.id and cps.order_id=p.order_id)
     order by p.id for update of p`,
    cardId,
    studentId,
  );
  if (!locked.length) fail("NOT_FOUND", 404);
  const sources = await s.rows(
    `with caps as (
       select payment_id,order_id,sum(amount_cap_minor) as cap,
              bool_or(source_transfer_id is null) as original,min(created_at) as first_seen
       from card_payment_sources where card_id=$1 and payment_id=any($2::uuid[])
       group by payment_id,order_id
     )
     select p.id payment_id,p.order_id,
       least(c.cap-coalesce(sum(r.amount_minor) filter(where r.card_id=$1),0),
             p.amount_minor-coalesce(sum(r.amount_minor),0)) as remaining
     from caps c join payments p on p.id=c.payment_id and p.order_id=c.order_id
     left join refund_requests r on r.payment_id=p.id and r.status<>'CANCELLED'
     group by p.id,c.cap,c.original,c.first_seen
     order by c.original desc,c.first_seen,p.id`,
    cardId,
    locked.map((p) => p.id),
  );
  const slices: {
    payment_id: string;
    order_id: string;
    amount_minor: bigint;
    points: bigint;
  }[] = [];
  let remaining = amount;
  for (const source of sources) {
    if (!remaining) break;
    const cap = BigInt(source.remaining);
    if (cap <= 0n) continue;
    const take = cap < remaining ? cap : remaining;
    slices.push({
      payment_id: source.payment_id,
      order_id: source.order_id,
      amount_minor: take,
      points: 0n,
    });
    remaining -= take;
  }
  ensure(amount > 0n && remaining === 0n, "REFUND_LIMIT");
  ensure(points >= BigInt(slices.length), "INSUFFICIENT_AVAILABLE_POINTS");
  // Reserve one point per later source. The final slice takes all rounding residue.
  let left = points;
  remaining = amount;
  for (const [i, slice] of slices.entries()) {
    const share = allocate(left, slice.amount_minor, remaining);
    const max = left - BigInt(slices.length - i - 1);
    slice.points = share > max ? max : share || 1n;
    left -= slice.points;
    remaining -= slice.amount_minor;
  }
  return slices;
}

export function refunds(route: Route) {
  route("GET", "/admin/refunds", "ADMIN", empty, ({ s }) =>
    s.rows(`
 select r.*,d.name student_name,u.email,coalesce(p.amount_minor,b.amount_minor) original_amount_minor,
 coalesce(p.method,'BANK') original_payment_method,b.reference bank_reference,b.tx_date,
 o.total_minor,f.reference from refund_requests r join students d on d.id=r.student_id
 join users u on u.id=d.user_id left join payments p on p.id=r.payment_id left join orders o on o.id=r.order_id
 left join bank_statement_entries b on b.id=r.bank_entry_id
 left join refunds f on f.id=r.refund_id order by r.created_at desc`),
  );

  route(
    "POST",
    "/admin/bank/:id/unallocated-refund",
    "FINANCE",
    z.strictObject({
      student_id: id,
      order_id: id.optional(),
      reason: str,
      disposition: z
        .enum([
          "CANCEL_ORDER_AND_REFUND",
          "REFUND_EXCESS_ONLY",
          "UNRELATED_RECEIPT",
        ])
        .optional(),
    }),
    async (c, b) => {
      const { s, ref, u } = c;
      await lockBank(s);
      const entry = await s.one(
        "select * from bank_statement_entries where id=$1 for update",
        ref,
      );
      ensure(entry.status === "UNMATCHED", "BANK_ALREADY_ALLOCATED");
      const order = b.order_id
        ? await s.one(
            "select id,student_id,status from orders where id=$1 for update",
            b.order_id,
          )
        : null;
      if (order)
        ensure(
          order.student_id === b.student_id.toLowerCase(),
          "ORDER_STUDENT_MISMATCH",
        );
      const pending =
        order && ["PENDING_PAYMENT", "PENDING_REVIEW"].includes(order.status);
      const disposition =
        b.disposition ??
        (!order
          ? "UNRELATED_RECEIPT"
          : pending
            ? "CANCEL_ORDER_AND_REFUND"
            : "REFUND_EXCESS_ONLY");
      ensure(
        (disposition === "UNRELATED_RECEIPT") === !order,
        "INVALID_REFUND_DISPOSITION",
      );
      if (disposition === "CANCEL_ORDER_AND_REFUND") {
        ensure(pending, "ORDER_NOT_CANCELLABLE");
        const released = await s.rows(
          `update order_seat_holds set status='RELEASED'
          where order_id=$1 and status='ACTIVE' returning session_id`,
          order.id,
        );
        await promoteReleasedSeats(
          c,
          released.map((h) => h.session_id),
        );
        await cancelPendingOrder(s, order.id, b.reason);
      }
      await s.one(
        "select id from students where id=$1 for update",
        b.student_id,
      );
      c.before = { id: entry.id, status: entry.status, order };
      const request = await s.insert("refund_requests", {
        ...b,
        disposition,
        kind: "UNALLOCATED_BANK",
        bank_entry_id: entry.id,
        points: 0n,
        amount_minor: entry.amount_minor,
        status: "APPROVED",
        requested_by: u.id,
      });
      await s.one(
        `update bank_statement_entries set status='UNALLOCATED_REFUND',unallocated_refund_request_id=$2
         where id=$1 and status='UNMATCHED' returning id`,
        entry.id,
        request.id,
      );
      await journal(
        s,
        "UNALLOCATED_BANK_IN",
        request.id,
        "BANK",
        "REFUND_PAYABLE",
        BigInt(entry.amount_minor),
      );
      return request;
    },
  );

  route(
    "POST",
    "/admin/cards/:id/refund",
    "FINANCE",
    z.strictObject({ points: pos.optional(), reason: str }),
    async (c, b) => {
      const { s, ref, u } = c;
      const card = await s.one(
        "select * from student_cards where id=$1 for update",
        ref,
      );
      if (!dedicated(card) && card.status === "ACTIVE" && card.expires_at)
        ensure(new Date(card.expires_at) > new Date(), "CARD_EXPIRED");
      if (card.status !== "ACTIVE" && card.status !== "PENDING_ACTIVATION")
        fail("NOT_FOUND", 404);
      const balance = BigInt(card.balance_points),
        points = BigInt(b.points ?? balance);
      ensure(points > 0n && points <= balance, "INSUFFICIENT_AVAILABLE_POINTS");
      // The reserved leg remains untouched. The last available point carries the remainder.
      const amount = allocate(
        BigInt(card.available_value_minor),
        points,
        balance,
      );
      const slices = await refundSlices(
        s,
        ref,
        card.student_id,
        amount,
        points,
      );
      const requests = [];
      for (const slice of slices) {
        const debit = await ledger(
          c,
          ref,
          "REFUND_DEBIT",
          -slice.points,
          -slice.amount_minor,
          0n,
          0n,
          undefined,
          b.reason,
        );
        const request = await s.insert("refund_requests", {
          ...slice,
          id: debit.id,
          card_id: ref,
          student_id: card.student_id,
          reason: b.reason,
          requested_by: u.id,
        });
        await journal(
          s,
          "REFUND_APPROVE",
          request.id,
          "AVAILABLE",
          "REFUND_PAYABLE",
          slice.amount_minor,
        );
        requests.push(request);
      }
      if (requests.length === 1) return requests[0];
      return {
        ...requests[0],
        requests,
        total_points: points.toString(),
        total_amount_minor: amount.toString(),
      };
    },
  );

  route(
    "POST",
    "/admin/refunds/:id/pay",
    "FINANCE",
    z.strictObject({
      method: z.enum(["CASH", "BANK"]),
      reference: str,
      reason: str,
    }),
    async (c, b) => {
      const { s, ref } = c;
      const request = await s.one(
        "select * from refund_requests where id=$1 for update",
        ref,
      );
      ensure(request.status === "APPROVED", "REFUND_ALREADY_SETTLED");
      c.before = request;
      const paid = await s.insert("refunds", {
        payment_id: request.payment_id,
        bank_entry_id: request.bank_entry_id,
        amount_minor: request.amount_minor,
        reference: b.reference,
        reason: b.reason,
      });
      const result = await s.one(
        "update refund_requests set status='PAID',paid_at=clock_timestamp(),payment_method=$2,refund_id=$3 where id=$1 and status='APPROVED' returning *",
        ref,
        b.method,
        paid.id,
      );
      await journal(
        s,
        "REFUND_PAID",
        paid.id,
        "REFUND_PAYABLE",
        b.method,
        BigInt(request.amount_minor),
      );
      return result;
    },
  );

  route(
    "POST",
    "/admin/cards/:id/convert-to-general",
    "FINANCE",
    z.strictObject({ valid_days: z.int().min(1).max(730), reason: str }),
    async ({ s, u, ref }, b) => {
      const src = await s.one(
        "select * from student_cards where id=$1 for update",
        ref,
      );
      ensure(
        dedicated(src) &&
          src.status === "ACTIVE" &&
          BigInt(src.balance_points) > 0n &&
          BigInt(src.reserved_points) === 0n,
        "NOT_CONVERTIBLE",
      );
      const transfer_id = randomUUID(),
        points = src.balance_points,
        amount_minor = src.available_value_minor;
      const plan = {
        name: "專屬卡轉通用",
        plan_kind: "GENERAL",
        category: null,
        activation_mode: "ON_PURCHASE",
        valid_days: b.valid_days,
        grant_points: points,
        price_minor: amount_minor,
        converted_from: src.id,
      };
      const dst = await s.insert("student_cards", {
        student_id: src.student_id,
        origin_transfer_id: transfer_id,
        root_payment_id: src.root_payment_id ?? null,
        root_order_id: src.root_order_id ?? null,
        original_points: points,
        paid_amount_minor: amount_minor,
        plan_snapshot: plan,
        status: "ACTIVE",
        ...validity(plan, new Date()),
      });
      await s.insert("card_value_lots", {
        card_id: dst.id,
        unit_price_num: amount_minor,
        unit_price_den: points,
      });
      await s.insert("card_transfers", {
        id: transfer_id,
        kind: "ROLLOVER",
        from_card_id: ref,
        to_card_id: dst.id,
        points,
        amount_minor,
        actor_id: u.id,
        reason: b.reason,
      });
      return {
        transfer_id,
        from_card_id: ref,
        to_card_id: dst.id,
        card_id: dst.id,
        points,
        amount_minor,
      };
    },
  );
}
