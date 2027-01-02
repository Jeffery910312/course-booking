import { cancelDirectOrders } from "./sales.ts";
import { randomUUID } from "node:crypto";
import { allocate, twqr, calculateCouponDiscount } from "@booking/shared";
import {
  z,
  empty,
  id,
  str,
  pos,
  date,
  time,
  ensure,
  fail,
  lockTeacher,
  canSeeFinance,
  type Ctx,
  type Route,
  type Sql,
} from "./core.ts";
import { dedicated, validity } from "./cards.ts";
import { quote as baseQuote, orderInput } from "./coupons.ts";
import {
  loadSessionForBooking,
  releaseBookedSeat,
  lineIdentityJoin,
  studentIdentity,
  taipeiTime,
  checkCapacity,
  reserveSession,
  settleBooking,
  cancelSession,
} from "./bookings.ts";
import { evaluateScheduleCandidates } from "./series.ts";
import { enqueueNotification } from "./line.ts";

const count = z.int().min(1).max(10000);
const pricingModeEnum = z.enum(["POINTS_ONLY", "CASH_ONLY", "HYBRID"]);
const wholePos = pos.refine(
  (v) => BigInt(v) % 100n === 0n && BigInt(v) <= 999999999999n,
);
const couponCodeSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{3,32}$/)
  .toUpperCase();

const cancellationFields = {
  min_attendees: z.int().min(0).max(10000).optional(),
  auto_cancel_mode: z.enum(["NONE", "HOURS_BEFORE", "FIXED_TIME"]).optional(),
  auto_cancel_hours: z.int().min(1).max(2147483647).nullable().optional(),
  auto_cancel_days_before: z.int().min(0).max(30).nullable().optional(),
  auto_cancel_minute: z.int().min(0).max(1439).nullable().optional(),
};
const cancellationKeys = Object.keys(
  cancellationFields,
) as (keyof typeof cancellationFields)[];

const bookingWindowFields = {
  booking_open_mode: z.enum(["IMMEDIATE", "DAYS_BEFORE"]).optional(),
  booking_open_days_before: z.int().min(1).max(365).nullable().optional(),
  booking_open_minute: z.int().min(0).max(1439).nullable().optional(),
  booking_close_minutes_before: z.int().min(0).max(10080).optional(),
};
const leaveFields = {
  max_leave_count: z.int().min(0).max(50).optional(),
  makeup_valid_days: z.int().min(1).max(365).optional(),
  makeup_category: z.string().trim().max(80).nullable().optional(),
};

const cohortPreviewSchema = z.strictObject({
  ...bookingWindowFields,
  course_id: id,
  scheduled_teacher_id: id,
  room_id: id.nullable().optional(),
  capacity: count,
  weekdays: z.array(z.int().min(0).max(6)).min(1).max(7),
  start_minute: z.int().min(0).max(1439),
  duration_minutes: z.int().min(1).max(1440),
  start_date: date,
  end_date: date,
});

const createCohortSchema = z.strictObject({
  ...bookingWindowFields,
  ...leaveFields,
  name: str,
  description: z.string().trim().max(4000).default(""),
  course_id: id,
  scheduled_teacher_id: id,
  room_id: id.nullable().optional(),
  capacity: count,
  min_students: z.int().min(0).max(10000).default(0),
  pricing_mode: pricingModeEnum.default("HYBRID"),
  total_points: pos,
  direct_price_minor: wholePos.nullable().optional(),
  early_bird_price_minor: wholePos.nullable().optional(),
  early_bird_until: time.nullable().optional(),
  weekdays: z.array(z.int().min(0).max(6)).min(1).max(7),
  start_minute: z.int().min(0).max(1439),
  duration_minutes: z.int().min(1).max(1440),
  start_date: date,
  end_date: date,
  enrollment_deadline: time.nullable().optional(),
  allow_drop_in: z.boolean().default(false),
  cancel_hours: z.int().min(0).max(720).default(24),
  conflict_policy: z.enum(["SKIP", "FAIL"]).default("SKIP"),
});

const createSpecialSchema = z.strictObject({
  ...cancellationFields,
  ...bookingWindowFields,
  booking_open_mode: z.enum(["IMMEDIATE", "DAYS_BEFORE", "FIXED_TIME"]).optional(),
  booking_open_at: time.nullable().optional(),
  course_id: id,
  scheduled_teacher_id: id,
  room_id: id.nullable().optional(),
  starts_at: time,
  ends_at: time,
  capacity: count,
  special_title: str,
  special_description: z.string().trim().max(4000).default(""),
  guest_teacher_name: str.nullable().optional(),
  pricing_mode: pricingModeEnum.default("HYBRID"),
  points_cost_override: pos.nullable().optional(),
  direct_price_minor: wholePos.nullable().optional(),
  early_bird_price_minor: wholePos.nullable().optional(),
  early_bird_until: time.nullable().optional(),
  cancel_hours: z.int().min(0).max(720).default(24),
});

const directOrderSchema = z.strictObject({
  coupon_code: couponCodeSchema.optional(),
});

// The original coupon module owns validation and management routes. Its usage
// counter predates release events, so all order types share this effective count.
export async function quote(
  c: Ctx,
  input: z.infer<typeof orderInput>,
  redeem: boolean,
) {
  const result = await baseQuote(c, { plan_id: input.plan_id }, redeem);
  if (!input.coupon_code) return result;
  const { s, u } = c,
    { plan, pricing } = result;
  const cp = await s.maybe(
    "select * from coupons where code=$1" + (redeem ? " for update" : ""),
    input.coupon_code,
  );
  ensure(cp?.active, "COUPON_INACTIVE");
  const state = await s.one(
    `select (starts_at is null or starts_at<=statement_timestamp()) and (ends_at is null or ends_at>statement_timestamp()) live,
 (select count(*) from active_coupon_redemptions where coupon_id=$1 and student_id=$2)<per_student_limit allowed from coupons where id=$1`,
    cp.id,
    u.student_id,
  );
  ensure(state.live, "COUPON_TIME");
  ensure(!cp.card_plan_id || cp.card_plan_id === plan.id, "COUPON_PLAN");
  ensure(
    BigInt(plan.price_minor) >= BigInt(cp.min_order_minor),
    "COUPON_MINIMUM",
  );
  ensure(
    cp.max_redemptions === null || cp.redeemed_count < cp.max_redemptions,
    "COUPON_EXHAUSTED",
  );
  ensure(state.allowed, "COUPON_STUDENT_LIMIT");
  const { discountMinor, totalMinor } = calculateCouponDiscount(
    BigInt(plan.price_minor),
    cp,
  );
  const {
    id,
    code,
    name,
    discount_type,
    discount_minor,
    discount_bps,
    max_discount_minor,
  } = cp;
  pricing.coupon = {
    id,
    code,
    name,
    discount_type,
    discount_minor,
    discount_bps,
    max_discount_minor,
  };
  pricing.discount_minor = discountMinor.toString();
  pricing.total_minor = totalMinor.toString();
  return result;
}
async function cohortRoom(s: Sql, cohort: any) {
  const { used } = await s.one(
    `select (select count(*) from cohort_enrollments where cohort_id=$1 and status='ENROLLED')+
 (select count(distinct h.order_id) from order_seat_holds h join orders o on o.id=h.order_id
 where o.cohort_id=$1 and h.status='ACTIVE' and h.expires_at>clock_timestamp()) used`,
    cohort.id,
  );
  if (BigInt(used) >= BigInt(cohort.capacity)) fail("FULL");
}
async function holdSnapshot(
  c: Ctx,
  cohort: string | null,
  special: string | null,
  ids: string[],
  points: string,
) {
  const { s, u } = c;
  ensure(
    !(await s.maybe(
      `select from orders where student_id=$1 and (cohort_id=$2 or special_session_id=$3)
 and status in ('PENDING_PAYMENT','PENDING_REVIEW')`,
      u.student_id,
      cohort,
      special,
    )),
    "ORDER_PENDING",
  );
  const { until } = await s.one(
    "select (clock_timestamp()+interval '24 hours')::timestamptz(3) until",
  );
  return {
    session_ids_snapshot: ids,
    expected_points_snapshot: points,
    hold_expires_at: until,
  };
}
async function holdSeats(s: Sql, o: any) {
  await s.rows(
    `insert into order_seat_holds(order_id,session_id,student_id,expires_at)
 select id,unnest(session_ids_snapshot),student_id,hold_expires_at from orders where id=$1`,
    o.id,
  );
}
function bank() {
  const { BANK_CODE: b, BANK_ACCOUNT: a } = process.env;
  return b && a
    ? { code: b, account: a, key: b + "-" + a.padStart(16, "0") }
    : null;
}

function splitPoints(totalPoints: bigint, n: number): bigint[] {
  ensure(n > 0 && totalPoints >= BigInt(n), "TOTAL_POINTS_TOO_SMALL");
  let remPts = totalPoints;
  let remCount = BigInt(n);
  const out: bigint[] = [];
  for (let i = 0; i < n; i++) {
    const pts = allocate(remPts, 1n, remCount);
    out.push(pts);
    remPts -= pts;
    remCount -= 1n;
  }
  return out;
}

function resolveActivePricing(row: {
  pricing_mode: string;
  direct_price_minor: string | null;
  early_bird_price_minor: string | null;
  early_bird_until: Date | string | null;
}) {
  if (row.pricing_mode === "POINTS_ONLY" || !row.direct_price_minor) {
    return { active_direct_price_minor: null, is_early_bird: false };
  }
  const is_early_bird = Boolean(
    row.early_bird_price_minor &&
    row.early_bird_until &&
    new Date(row.early_bird_until) > new Date(),
  );
  return {
    active_direct_price_minor: is_early_bird
      ? String(row.early_bird_price_minor)
      : String(row.direct_price_minor),
    is_early_bird,
  };
}

async function createInternalPlan(
  s: Sql,
  opts: {
    plan_kind: "COHORT" | "SPECIAL";
    category: string;
    name: string;
    price_minor: string;
    grant_points: string;
    fixed_from: string;
    fixed_until: string;
  },
) {
  return s.insert("card_plans", {
    name: opts.name.slice(0, 240),
    price_minor: opts.price_minor,
    grant_points: opts.grant_points,
    category: opts.category,
    plan_kind: opts.plan_kind,
    activation_mode: "FIXED_PERIOD",
    fixed_from: opts.fixed_from,
    fixed_until: opts.fixed_until,
    active: true,
  });
}

async function checkTeacherSchedule(
  s: Sql,
  teacherId: string,
  startsAt: string,
  endsAt: string,
) {
  await lockTeacher(s, teacherId);
  ensure(
    !(await s.maybe(
      "select from teacher_time_offs where active and teacher_id=$1 and tstzrange(starts_at,ends_at)&&tstzrange($2,$3)",
      teacherId,
      startsAt,
      endsAt,
    )),
    "TIME_OFF",
  );
  const x = await s.one(
    `with p as (select $2::timestamptz at time zone 'Asia/Taipei' a,$3::timestamptz at time zone 'Asia/Taipei' b)
     select count(*)=0 or bool_or(extract(dow from a)=weekday and a>=date_trunc('day',a)+start_minute*interval '1 minute' and b<=date_trunc('day',a)+end_minute*interval '1 minute') ok
     from teacher_availability,p where active and teacher_id=$1`,
    teacherId,
    startsAt,
    endsAt,
  );
  ensure(x.ok, "UNAVAILABLE");
}

async function enrollCohortInternal(
  c: Ctx,
  cohortId: string,
  studentId: string,
  opts: { preview?: boolean; dedicatedCardId?: string; orderId?: string },
) {
  const { s } = c;
  const { preview = false, dedicatedCardId, orderId } = opts;

  const cohort = await s.one(
    "select * from cohorts where id=$1" + (preview ? "" : " for update"),
    cohortId,
  );
  ensure(cohort.status === "OPEN", "COHORT_NOT_OPEN");
  await cohortRoom(s, cohort);
  if (!dedicatedCardId)
    ensure(cohort.pricing_mode !== "CASH_ONLY", "CASH_ONLY_COHORT");
  ensure(
    !cohort.enrollment_deadline || cohort.enrollment_deadline > new Date(),
    "ENROLLMENT_CLOSED",
  );

  ensure(
    !(await s.maybe(
      "select from cohort_enrollments where cohort_id=$1 and student_id=$2 and status='ENROLLED'",
      cohortId,
      studentId,
    )),
    "ALREADY_ENROLLED",
  );

  const sessions = await s.rows(
    `select a.*, coalesce(a.points_cost_override, p.points_cost, k.points_cost) cost,
            k.category, a.starts_at - a.cancel_hours * interval '1 hour' deadline
     from class_sessions a
     join courses k on k.id = a.course_id
     left join course_price_rules p on p.course_id = k.id and p.teacher_id = a.scheduled_teacher_id
     where a.cohort_id = $1 and a.status = 'PUBLISHED' and a.starts_at > now()
     order by a.starts_at, a.id` + (preview ? "" : " for update of a"),
    cohortId,
  );
  ensure(sessions.length > 0, "NO_FUTURE_SESSIONS");

  const stu = await s.one(
    "select id,user_id from students where id=$1" +
      (preview ? "" : " for update"),
    studentId,
  );
  for (const a of sessions) {
    await checkCapacity(c, a, studentId);
    ensure(
      !(await s.maybe(
        "select from bookings where student_id=$1 and status='CONFIRMED' and tstzrange(starts_at,ends_at)&&tstzrange($2,$3)",
        studentId,
        a.starts_at,
        a.ends_at,
      )),
      "OVERLAP",
    );
  }

  let sessionPoints: bigint[];
  if (dedicatedCardId) {
    // A pending order can predate a change to the cohort's leave policy.
    // Only extend a newly issued card here, never an existing card at redemption.
    if (cohort.max_leave_count > 0) {
      await s.rows(
        `update student_cards set expires_at=$3::timestamptz + make_interval(days => $4)
         where id=$1 and student_id=$2 and expires_at < $3::timestamptz + make_interval(days => $4)`,
        dedicatedCardId, studentId, sessions[sessions.length - 1].ends_at, cohort.makeup_valid_days,
      );
    }
    const card = await s.one(
      "select balance_points from student_cards where id=$1 and student_id=$2 for update",
      dedicatedCardId,
      studentId,
    );
    sessionPoints = splitPoints(BigInt(card.balance_points), sessions.length);
  } else {
    sessionPoints = sessions.map((a) => BigInt(a.cost));
  }

  if (preview) {
    const rawCards = await s.rows(
      "select * from student_cards where student_id=$1 and status in ('ACTIVE','PENDING_ACTIVATION') and balance_points>0 order by id",
      studentId,
    );
    const working = rawCards.filter((x) => !dedicated(x)).map((x) => ({
      ...x,
      balance: BigInt(x.balance_points),
      value: BigInt(x.available_value_minor),
      virtualActive: x.status === "ACTIVE",
      virtualValidFrom: x.valid_from as Date | null,
      virtualExpiresAt: x.expires_at as Date | null,
    }));

    const sessionPreviews = [];
    let totalPoints = 0n;
    let totalValue = 0n;

    for (let i = 0; i < sessions.length; i++) {
      const a = sessions[i];
      const chargePoints = sessionPoints[i];
      const candidates = working
        .filter((w) => w.balance > 0n)
        .map((w) => {
          const eff = w.virtualActive
            ? {
                valid_from: w.virtualValidFrom!,
                expires_at: w.virtualExpiresAt!,
              }
            : validity(w.plan_snapshot, a.starts_at);
          return { w, eff };
        })
        .filter(
          ({ w, eff }) =>
            (!w.plan_snapshot.category ||
              w.plan_snapshot.category === a.category) &&
            eff.valid_from <= a.starts_at &&
            a.starts_at <= eff.expires_at &&
            (w.virtualActive || a.starts_at <= w.activate_by),
        )
        .sort(
          (x, y) =>
            x.eff.expires_at.getTime() - y.eff.expires_at.getTime() ||
            (y.w.plan_snapshot.category ? 1 : 0) -
              (x.w.plan_snapshot.category ? 1 : 0) ||
            x.w.purchased_at.getTime() - y.w.purchased_at.getTime() ||
            x.w.id.localeCompare(y.w.id),
        );

      let needed = chargePoints;
      let sessVal = 0n;
      const allocations = [];
      for (const { w, eff } of candidates) {
        const take = needed < w.balance ? needed : w.balance;
        const amount = allocate(w.value, take, w.balance);
        w.balance -= take;
        w.value -= amount;
        if (!w.virtualActive) {
          w.virtualActive = true;
          w.virtualValidFrom = eff.valid_from;
          w.virtualExpiresAt = eff.expires_at;
        }
        allocations.push({
          card_id: w.id,
          points: take,
          amount_minor: amount,
          remaining_points: w.balance,
          valid_from: eff.valid_from,
          expires_at: eff.expires_at,
        });
        sessVal += amount;
        needed -= take;
        if (!needed) break;
      }
      if (needed) fail("INSUFFICIENT_POINTS");
      totalPoints += chargePoints;
      totalValue += sessVal;
      sessionPreviews.push({
        session_id: a.id,
        starts_at: a.starts_at,
        ends_at: a.ends_at,
        points_charged: chargePoints,
        value_charged_minor: sessVal,
        allocations,
      });
    }

    return {
      cohort_id: cohort.id,
      session_count: sessions.length,
      total_points_charged: totalPoints,
      total_value_charged_minor: totalValue,
      sessions: sessionPreviews,
    };
  }

  const cohortEnrollmentId = randomUUID();
  const createdBookings = [];
  let totalPoints = 0n;
  let totalValue = 0n;
  for (let i = 0; i < sessions.length; i++) {
    const bk = await reserveSession(c, sessions[i], studentId, {
      dedicatedCardId,
      skipCohortDropInGuard: true,
      cohortEnrollmentId,
      pointsOverride: sessionPoints[i],
      suppressNotification: true,
    });
    createdBookings.push(bk);
    totalPoints += BigInt(bk.points_charged);
    totalValue += BigInt(bk.value_charged_minor);
  }

  const enrollment = await s.insert("cohort_enrollments", {
    id: cohortEnrollmentId,
    cohort_id: cohort.id,
    student_id: studentId,
    payment_mode: dedicatedCardId ? "DIRECT" : "POINTS",
    order_id: orderId ?? null,
    status: "ENROLLED",
    points_charged: totalPoints,
    value_charged_minor: totalValue,
    session_count: sessions.length,
  });

  await enqueueNotification(s, {
    user_id: stu.user_id,
    event_type: "BOOKING_CONFIRMED",
    dedupe_key: `cohort_enrolled:${enrollment.id}`,
    title: "期班報名成功通知",
    body: `您已完成期班「${cohort.name}」報名，共 ${sessions.length} 堂課程。`,
    meta: {
      cohort_id: cohort.id,
      enrollment_id: enrollment.id,
      session_count: sessions.length,
    },
  });

  return { enrollment, bookings: createdBookings };
}

export async function fulfillCohortOrder(
  c: Ctx,
  cohortId: string,
  studentId: string,
  cardId: string,
  orderId: string,
) {
  return enrollCohortInternal(c, cohortId, studentId, {
    preview: false,
    dedicatedCardId: cardId,
    orderId,
  });
}

export async function fulfillSpecialSessionOrder(
  c: Ctx,
  sessionId: string,
  studentId: string,
  cardId: string,
) {
  const a = await loadSessionForBooking(c, sessionId);
  ensure(a.session_kind === "SPECIAL", "NOT_SPECIAL_SESSION");
  return reserveSession(c, a, studentId, { dedicatedCardId: cardId });
}

async function listCohorts(s: Sql, publicOnly: boolean, upcomingOnly = false) {
  const rows = await s.rows(
    `select
       co.*,
       c.name course_name,
       t.name teacher_name,
       r.name room_name,
       (select count(*)::int from class_sessions cs where cs.cohort_id = co.id and cs.status <> 'CANCELLED') session_count,
       (select count(*)::int from class_sessions cs where cs.cohort_id = co.id and cs.status = 'PUBLISHED' and cs.starts_at > now()) future_session_count,
       (select count(*)::int from cohort_enrollments ce where ce.cohort_id = co.id and ce.status = 'ENROLLED') enrolled_count,
       (select coalesce(min(cs.capacity - cs.booked_count - active_holds(cs.id)), co.capacity)::int from class_sessions cs where cs.cohort_id = co.id and cs.status = 'PUBLISHED' and cs.starts_at > now()) min_seat_left
     from cohorts co
     join courses c on c.id = co.course_id
     join teachers t on t.id = co.scheduled_teacher_id
     left join rooms r on r.id = co.room_id
     ${publicOnly ? "where co.status = 'OPEN' and c.active and exists (select 1 from class_sessions cs where cs.cohort_id = co.id and cs.status = 'PUBLISHED' and cs.starts_at > now())" : ""}
     order by co.created_at desc`,
  );

  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const allSessions = await s.rows(
    `select a.*, coalesce(a.points_cost_override, p.points_cost, c.points_cost) points_cost
     from class_sessions a
     join courses c on c.id = a.course_id
     left join course_price_rules p on p.course_id = a.course_id and p.teacher_id = a.scheduled_teacher_id
     where a.cohort_id = any($1::uuid[]) ${upcomingOnly ? "and a.status='PUBLISHED' and a.starts_at>now()" : ""}
     order by a.starts_at asc, a.id asc`,
    ids,
  );
  const byCohort = new Map<string, any[]>();
  for (const sess of allSessions) {
    const arr = byCohort.get(sess.cohort_id) ?? [];
    arr.push(sess);
    byCohort.set(sess.cohort_id, arr);
  }

  return rows.map((r) => {
    const { min_seat_left, ...rest } = r;
    const pricing = resolveActivePricing(r);
    const remaining_seats = Math.max(
      0,
      Math.min(
        Number(min_seat_left),
        Number(r.capacity) - Number(r.enrolled_count),
      ),
    );
    return {
      ...rest,
      ...pricing,
      remaining_seats,
      sessions: byCohort.get(r.id) ?? [],
    };
  });
}

async function listSpecialClasses(s: Sql, publicOnly: boolean) {
  const rows = await s.rows(
    `select
       a.*,active_holds(a.id) active_holds,
       coalesce(a.points_cost_override, p.points_cost, c.points_cost) points_cost,
       c.name course_name,
       t.name teacher_name,
       r.name room_name
     from class_sessions a
     join courses c on c.id = a.course_id
     join teachers t on t.id = a.actual_teacher_id
     left join rooms r on r.id = a.room_id
     left join course_price_rules p on p.course_id = a.course_id and p.teacher_id = a.scheduled_teacher_id
     where a.session_kind = 'SPECIAL'
       ${publicOnly ? "and a.status = 'PUBLISHED' and a.starts_at > now() and c.active" : ""}
     order by a.starts_at ${publicOnly ? "asc" : "desc"}`,
  );
  return rows.map((r) => ({
    ...r,
    ...resolveActivePricing(r),
    remaining_seats: Math.max(
      0,
      Number(r.capacity) - Number(r.booked_count) - r.active_holds,
    ),
  }));
}

export const underMinimum = `select co.*, roster.enrolled_count, first_session.starts_at first_starts_at
      from cohorts co
      cross join lateral (select count(*)::int enrolled_count from cohort_enrollments
        where cohort_id=co.id and status='ENROLLED') roster
      cross join lateral (select min(starts_at) starts_at from class_sessions
        where cohort_id=co.id and status<>'CANCELLED') first_session
      where co.status='OPEN' and roster.enrolled_count<co.min_students
        and coalesce(co.enrollment_deadline,first_session.starts_at-interval '24 hours')<=now()
      order by first_session.starts_at,co.id`;

const publicPricing = [
  "pricing_mode",
  "direct_price_minor",
  "early_bird_price_minor",
  "early_bird_until",
  "active_direct_price_minor",
  "is_early_bird",
];
const publicSession = [
  "id",
  "starts_at",
  "ends_at",
  "capacity",
  "points_cost",
  "booked_count",
  "session_kind",
  "cohort_id",
];
function pick(row: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.map((k) => [k, row[k]]));
}

function visibleLeave(c: Ctx, leave: Record<string, any>, admin: boolean) {
  if (!admin || canSeeFinance(c.u.roles)) return leave;
  const { value_released_minor, ...rest } = leave;
  return rest;
}

async function requestLeave(c: Ctx, admin: boolean, reason: string) {
  const { s, u, ref } = c;
  // Match withdrawal's lock order and serialize the leave quota per enrollment.
  const policy = await s.one(
    `select ch.id,ch.name,ch.max_leave_count,ch.makeup_valid_days,ch.makeup_category,
       ce.id enrollment_id,b.session_id,d.user_id
     from cohorts ch join cohort_enrollments ce on ce.cohort_id=ch.id
     join bookings b on b.cohort_enrollment_id=ce.id join students d on d.id=b.student_id
     where b.id=$1 and b.status='CONFIRMED' and ce.status='ENROLLED'
       and ce.student_id=b.student_id and ($2::boolean or b.student_id=$3)
     for update of ch,ce`,
    ref, admin, u.student_id,
  );
  const a = await loadSessionForBooking(c, policy.session_id);
  const b = await s.one(
    `select * from bookings where id=$1 and status='CONFIRMED'
     and cohort_enrollment_id=$2 for update`,
    ref, policy.enrollment_id,
  );
  ensure(a.cohort_id === policy.id && policy.max_leave_count > 0, "COHORT_LEAVE_NOT_ALLOWED");
  const now = new Date();
  ensure(a.starts_at > now, "STARTED");
  ensure(!(await s.maybe("select 1 from attendance_records where booking_id=$1", ref)), "ALREADY_CHECKED_IN");
  ensure(admin || now <= b.free_cancel_until, "LEAVE_DEADLINE_PASSED");
  const { used } = await s.one(
    "select count(*)::int used from cohort_leave_requests where cohort_enrollment_id=$1",
    policy.enrollment_id,
  );
  ensure(used < policy.max_leave_count, "LEAVE_LIMIT_REACHED");
  const source = await s.one(
    "select card_id from booking_card_allocations where booking_id=$1 order by points desc,card_id limit 1",
    ref,
  );
  await settleBooking(c, b, "CANCELLED");
  await releaseBookedSeat(c, a);
  const leave = await s.one(
    `insert into cohort_leave_requests(
       cohort_id,cohort_enrollment_id,booking_id,student_id,source_card_id,
       points_released,value_released_minor,makeup_category,makeup_expires_at,status,reason,requested_by
     ) values ($1,$2,$3,$4,$5,$6,$7,$8,
       greatest(clock_timestamp(),$9::timestamptz)+make_interval(days => $10),'APPROVED',$11,$12)
     returning *`,
    policy.id, policy.enrollment_id, ref, b.student_id, source.card_id,
    b.points_charged, b.value_charged_minor, policy.makeup_category ?? a.category,
    a.starts_at, policy.makeup_valid_days, reason, u.id,
  );
  await enqueueNotification(s, {
    user_id: policy.user_id,
    event_type: "COHORT_LEAVE_APPROVED",
    dedupe_key: "cohort_leave_approved:" + leave.id,
    title: "期班請假成功通知",
    body: `「${policy.name}」請假成功，點數已退回原課卡。請選擇 ${taipeiTime(leave.makeup_expires_at)} 前開課的場次補課。`,
    meta: { leave_id: leave.id, booking_id: ref, makeup_expires_at: leave.makeup_expires_at },
  });
  return visibleLeave(c, leave, admin);
}

async function listLeaves(c: Ctx, admin: boolean) {
  const rows = await c.s.rows(
    `select l.*,ch.name cohort_name,k.name course_name,b.starts_at original_starts_at,
       (l.status='APPROVED' and l.makeup_expires_at<now()) expired
       ${admin ? ", " + studentIdentity : ""}
     from cohort_leave_requests l join cohorts ch on ch.id=l.cohort_id
     join courses k on k.id=ch.course_id join bookings b on b.id=l.booking_id
     ${admin ? `join students d on d.id=l.student_id join users u on u.id=d.user_id ${lineIdentityJoin}` : ""}
     where ${admin ? "l.cohort_id" : "l.student_id"}=$1 order by l.created_at desc,l.id`,
    admin ? c.ref : c.u.student_id,
  );
  return rows.map(({ expired, ...leave }) =>
    visibleLeave(c, expired ? { ...leave, status: "EXPIRED" } : leave, admin),
  );
}

async function bookMakeup(c: Ctx, sessionId: string) {
  const { s, u, ref } = c;
  const leave = await s.one(
    "select * from cohort_leave_requests where id=$1 and student_id=$2 for update",
    ref, u.student_id,
  );
  ensure(leave.status !== "REDEEMED", "MAKEUP_ALREADY_REDEEMED");
  ensure(leave.status === "APPROVED" && new Date() <= leave.makeup_expires_at, "MAKEUP_EXPIRED");
  const target = await loadSessionForBooking(c, sessionId);
  ensure(target.starts_at > new Date(), "STARTED");
  // reserveSession also checks drop-in eligibility, points pricing and the booking window.
  ensure(target.starts_at <= leave.makeup_expires_at, "MAKEUP_EXPIRED");
  ensure(leave.makeup_category === null || target.category === leave.makeup_category, "MAKEUP_CATEGORY_MISMATCH");
  const sources = await s.rows(
    `select a.card_id from booking_card_allocations a join student_cards sc on sc.id=a.card_id
     where a.booking_id=$1 and sc.student_id=$2 and sc.plan_snapshot->>'category'=$3`,
    leave.booking_id, u.student_id, "__COHORT__:" + leave.cohort_id,
  );
  const booking = await reserveSession(c, target, u.student_id!, {
    allowedDedicatedCardIds: sources.map((x) => x.card_id),
  });
  const redeemed = await s.one(
    `update cohort_leave_requests set status='REDEEMED',makeup_booking_id=$2,redeemed_at=clock_timestamp()
     where id=$1 returning *`,
    ref, booking.id,
  );
  return { leave: redeemed, booking };
}

export function cohorts(route: Route) {
  const leaveBody = z.strictObject({ reason: z.string().trim().max(500).optional() }).optional();
  route("POST", "/bookings/:id/cohort-leave", "STUDENT", leaveBody, (c, b) =>
    requestLeave(c, false, b?.reason ?? ""),
  );
  route("POST", "/admin/bookings/:id/cohort-leave", "ADMIN", leaveBody, (c, b) =>
    requestLeave(c, true, b?.reason ?? ""),
  );
  route("GET", "/me/cohort-leaves", "STUDENT", empty, (c) => listLeaves(c, false));
  route("GET", "/admin/cohorts/:id/leaves", "ADMIN", empty, (c) => listLeaves(c, true));
  route("POST", "/me/cohort-leaves/:id/book-makeup", "STUDENT",
    z.strictObject({ session_id: id }), (c, b) => bookMakeup(c, b.session_id),
  );

  route("GET", "/public/cohorts", "PUBLIC", empty, async ({ s }) =>
    (await listCohorts(s, true, true)).map((co) => ({
      ...pick(co, [
        "id",
        "name",
        "description",
        "course_name",
        "teacher_name",
        "room_name",
        "capacity",
        "min_students",
        "total_points",
        "enrollment_deadline",
        "allow_drop_in",
        ...Object.keys(leaveFields),
        "enrolled_count",
        "remaining_seats",
        ...publicPricing,
      ]),
      sessions: co.sessions.map((a: Record<string, unknown>) =>
        pick(a, publicSession),
      ),
    })),
  );
  route("GET", "/public/special-classes", "PUBLIC", empty, async ({ s }) =>
    (await listSpecialClasses(s, true)).map((a) =>
      pick(a, [
        ...publicSession,
        ...publicPricing,
        "course_name",
        "teacher_name",
        "room_name",
        "special_title",
        "special_description",
        "guest_teacher_name",
        "active_holds",
        "remaining_seats",
      ]),
    ),
  );

  route("GET", "/me/cohorts", "STUDENT", empty, ({ s, u }) =>
    s.rows(
      `select e.*,c.name,c.status cohort_status,c.start_date,c.end_date,
         c.max_leave_count,c.makeup_valid_days,c.makeup_category
       from cohort_enrollments e join cohorts c on c.id=e.cohort_id
       where e.student_id=$1 order by e.created_at desc`,
      u.student_id,
    ),
  );
  route(
    "PATCH",
    "/admin/cohorts/:id",
    "ADMIN",
    z
      .strictObject({
        ...leaveFields,
        name: str,
        description: z.string().trim().max(4000),
        enrollment_deadline: time.nullable(),
        allow_drop_in: z.boolean(),
        status: z.enum(["OPEN", "CLOSED"]),
      })
      .partial()
      .refine((b) => Object.keys(b).length > 0),
    async (c, b) => {
      const { s, ref } = c;
      const old = await s.one(
        "select * from cohorts where id=$1 and status<>'CANCELLED' for update",
        ref,
      );
      c.before = old;
      const n = { ...old, ...b };
      if (b.allow_drop_in !== undefined)
        await s.rows(
          "update class_sessions set allow_drop_in=$2 where cohort_id=$1 and status='PUBLISHED'",
          ref,
          b.allow_drop_in,
        );
      return s.one(
        `update cohorts set name=$2,description=$3,enrollment_deadline=$4,allow_drop_in=$5,status=$6,
           max_leave_count=$7,makeup_valid_days=$8,makeup_category=$9 where id=$1 returning *`,
        ref,
        n.name,
        n.description,
        n.enrollment_deadline,
        n.allow_drop_in,
        n.status,
        n.max_leave_count,
        n.makeup_valid_days,
        n.makeup_category,
      );
    },
  );
  route(
    "PATCH",
    "/admin/special-classes/:id",
    "ADMIN",
    z
      .strictObject({
        special_title: str,
        special_description: z.string().trim().max(4000),
        guest_teacher_name: str.nullable(),
        cancel_hours: z.int().min(0).max(720),
      })
      .partial()
      .refine((b) => Object.keys(b).length > 0),
    async (c, b) => {
      const old = await c.s.one(
        "select * from class_sessions where id=$1 and status='PUBLISHED' and session_kind='SPECIAL' for update",
        c.ref,
      );
      c.before = old;
      const n = { ...old, ...b };
      return c.s.one(
        "update class_sessions set special_title=$2,special_description=$3,guest_teacher_name=$4,cancel_hours=$5 where id=$1 returning *",
        c.ref,
        n.special_title,
        n.special_description,
        n.guest_teacher_name,
        n.cancel_hours,
      );
    },
  );
  // === COHORTS ===
  route("GET", "/cohorts", "ANY", empty, ({ s }) => listCohorts(s, true));
  route("GET", "/admin/cohorts", "ADMIN", empty, ({ s }) =>
    listCohorts(s, false),
  );
  route("GET", "/admin/cohorts/under-minimum", "ADMIN", empty, ({ s }) =>
    s.rows(underMinimum),
  );
  route(
    "GET",
    "/admin/cohorts/:id/enrollments",
    "ADMIN",
    empty,
    async ({ s, ref, u }) => {
      await s.one("select id from cohorts where id=$1", ref);
      const rows = await s.rows(
        `select
           ce.*,
           st.name student_name,
           u.email
         from cohort_enrollments ce
         join students st on st.id = ce.student_id
         join users u on u.id = st.user_id
         where ce.cohort_id = $1
         order by ce.created_at asc`,
        ref,
      );
      return canSeeFinance(u.roles)
        ? rows
        : rows.map(({ value_charged_minor, ...rest }) => rest);
    },
  );

  route(
    "POST",
    "/admin/cohorts/preview",
    "ADMIN",
    cohortPreviewSchema,
    async ({ s }, b) => {
      const { total_candidates, valid, conflicts } =
        await evaluateScheduleCandidates(s, b, false);
      return { total_candidates, valid, conflicts };
    },
  );

  route(
    "POST",
    "/admin/cohorts",
    "FINANCE",
    createCohortSchema,
    async ({ s }, b) => {
      ensure(b.min_students <= b.capacity, "INVALID_MIN_STUDENTS");
      if (b.pricing_mode !== "POINTS_ONLY") {
        ensure(b.direct_price_minor, "DIRECT_PRICE_REQUIRED");
      }
      if (b.early_bird_price_minor) {
        ensure(
          b.direct_price_minor &&
            BigInt(b.early_bird_price_minor) < BigInt(b.direct_price_minor) &&
            b.early_bird_until,
          "INVALID_EARLY_BIRD",
        );
      }

      const { uniqueWeekdays, room_id, bookingWindow, valid, conflicts } =
        await evaluateScheduleCandidates(s, b, true);

      if (b.conflict_policy === "FAIL" && conflicts.length > 0) {
        fail("CONFLICT", 409, conflicts[0].reason);
      }
      if (valid.length === 0) {
        fail("CONFLICT", 409, conflicts[0]?.reason ?? "NO_VALID_SESSIONS");
      }

      const sessionPoints = splitPoints(BigInt(b.total_points), valid.length);

      let cohort = await s.insert("cohorts", {
        name: b.name,
        description: b.description,
        course_id: b.course_id,
        scheduled_teacher_id: b.scheduled_teacher_id,
        room_id,
        capacity: b.capacity,
        min_students: b.min_students,
        pricing_mode: b.pricing_mode,
        total_points: b.total_points,
        direct_price_minor: b.direct_price_minor ?? null,
        early_bird_price_minor: b.early_bird_price_minor ?? null,
        early_bird_until: b.early_bird_until ?? null,
        weekdays: uniqueWeekdays,
        start_minute: b.start_minute,
        duration_minutes: b.duration_minutes,
        start_date: b.start_date,
        end_date: b.end_date,
        enrollment_deadline: b.enrollment_deadline ?? null,
        max_leave_count: b.max_leave_count,
        makeup_valid_days: b.makeup_valid_days,
        makeup_category: b.makeup_category,
        allow_drop_in: b.allow_drop_in,
        cancel_hours: b.cancel_hours,
      });

      let direct_plan_id: string | null = null;
      let early_bird_plan_id: string | null = null;
      if (b.pricing_mode !== "POINTS_ONLY" && b.direct_price_minor) {
        const lastEndsAt = valid[valid.length - 1].ends_at;
        const fixed_from = new Date(Date.now() - 3600000).toISOString();
        const fixed_until = new Date(
          Date.parse(lastEndsAt) + Math.max(7, cohort.max_leave_count ? cohort.makeup_valid_days : 0) * 86400000,
        ).toISOString();
        const category = `__COHORT__:${cohort.id}`;

        const directPlan = await createInternalPlan(s, {
          plan_kind: "COHORT",
          category,
          name: `[期班] ${b.name}`,
          price_minor: b.direct_price_minor,
          grant_points: b.total_points,
          fixed_from,
          fixed_until,
        });
        direct_plan_id = directPlan.id;

        if (b.early_bird_price_minor) {
          const ebPlan = await createInternalPlan(s, {
            plan_kind: "COHORT",
            category,
            name: `[期班早鳥] ${b.name}`,
            price_minor: b.early_bird_price_minor,
            grant_points: b.total_points,
            fixed_from,
            fixed_until,
          });
          early_bird_plan_id = ebPlan.id;
        }

        cohort = await s.one(
          "update cohorts set direct_plan_id=$2, early_bird_plan_id=$3 where id=$1 returning *",
          cohort.id,
          direct_plan_id,
          early_bird_plan_id,
        );
      }

      const created_ids: string[] = [];
      for (let i = 0; i < valid.length; i++) {
        const item = valid[i];
        const row = await s.insert("class_sessions", {
          // set_booking_window() materializes both timestamps in PostgreSQL.
          ...bookingWindow,
          course_id: b.course_id,
          scheduled_teacher_id: b.scheduled_teacher_id,
          actual_teacher_id: b.scheduled_teacher_id,
          room_id,
          starts_at: item.starts_at,
          ends_at: item.ends_at,
          capacity: b.capacity,
          points_cost_override: sessionPoints[i].toString(),
          cancel_hours: b.cancel_hours,
          session_kind: "COHORT",
          cohort_id: cohort.id,
          pricing_mode: b.pricing_mode,
          allow_drop_in: b.allow_drop_in,
          direct_price_minor: b.direct_price_minor ?? null,
          early_bird_price_minor: b.early_bird_price_minor ?? null,
          early_bird_until: b.early_bird_until ?? null,
          direct_plan_id,
          early_bird_plan_id,
        });
        created_ids.push(row.id);
      }

      return {
        cohort,
        created_count: created_ids.length,
        created_ids,
        skipped: conflicts.map(({ date: d, reason }) => ({ date: d, reason })),
      };
    },
  );

  route("POST", "/cohorts/:id/enroll/preview", "STUDENT", empty, (c) =>
    enrollCohortInternal(c, c.ref, c.u.student_id!, { preview: true }),
  );

  route("POST", "/cohorts/:id/enroll", "STUDENT", empty, (c) =>
    enrollCohortInternal(c, c.ref, c.u.student_id!, { preview: false }),
  );

  route(
    "POST",
    "/cohorts/:id/order",
    "STUDENT",
    directOrderSchema,
    async (c, b) => {
      const { s, u, ref } = c;
      const cohort = await s.one(
        "select * from cohorts where id=$1 for update",
        ref,
      );
      ensure(cohort.status === "OPEN", "COHORT_NOT_OPEN");
      ensure(cohort.pricing_mode !== "POINTS_ONLY", "POINTS_ONLY_COHORT");
      await cohortRoom(s, cohort);
      if (cohort.enrollment_deadline) {
        ensure(
          new Date(cohort.enrollment_deadline) > new Date(),
          "ENROLLMENT_CLOSED",
        );
      }
      ensure(
        !(await s.maybe(
          "select from cohort_enrollments where cohort_id=$1 and student_id=$2 and status='ENROLLED'",
          ref,
          u.student_id,
        )),
        "ALREADY_ENROLLED",
      );

      const sessions = await s.rows(
        `select * from class_sessions
         where cohort_id=$1 and status='PUBLISHED' and starts_at > now()
         order by starts_at, id for update`,
        ref,
      );
      ensure(sessions.length > 0, "NO_FUTURE_SESSIONS");
      ensure(
        sessions.reduce(
          (sum, a) => sum + BigInt(a.points_cost_override ?? 0),
          0n,
        ) === BigInt(cohort.total_points),
        "INCOMPLETE_COHORT",
      );
      for (const a of sessions) {
        await checkCapacity(c, a, u.student_id!);
        ensure(
          !(await s.maybe(
            "select from bookings where student_id=$1 and status='CONFIRMED' and tstzrange(starts_at,ends_at)&&tstzrange($2,$3)",
            u.student_id,
            a.starts_at,
            a.ends_at,
          )),
          "OVERLAP",
        );
      }

      const { is_early_bird } = resolveActivePricing(cohort);
      const plan_id =
        is_early_bird && cohort.early_bird_plan_id
          ? cohort.early_bird_plan_id
          : cohort.direct_plan_id;
      ensure(plan_id, "DIRECT_PLAN_MISSING");

      const { plan, pricing } = await quote(
        c,
        { plan_id, coupon_code: b.coupon_code },
        true,
      );
      const a = bank();
      const { coupon, subtotal_minor, discount_minor, total_minor } = pricing;

      const o = await s.insert("orders", {
        ...(await holdSnapshot(
          c,
          ref,
          null,
          sessions.map((a) => a.id),
          plan.grant_points,
        )),
        student_id: u.student_id,
        subtotal_minor,
        discount_minor,
        total_minor,
        coupon_id: coupon?.id,
        coupon_code: coupon?.code,
        coupon_snapshot: coupon,
        bank_account_id: a?.key,
        cohort_id: cohort.id,
      });
      await holdSeats(s, o);
      await s.insert("order_items", {
        order_id: o.id,
        plan_id: plan.id,
        plan_snapshot: plan,
      });
      if (coupon) {
        await s.insert("coupon_redemptions", {
          coupon_id: coupon.id,
          order_id: o.id,
          student_id: u.student_id,
          discount_minor,
        });
      }
      return {
        ...o,
        is_early_bird,
        twqr: a ? twqr(a.code, a.account, BigInt(o.total_minor)) : null,
      };
    },
  );

  route(
    "POST",
    "/admin/cohorts/:id/withdraw",
    "FINANCE",
    z.strictObject({ student_id: id, reason: str }),
    async (c, b) => {
      const { s, ref } = c;
      const cohort = await s.one(
        "select * from cohorts where id=$1 for update",
        ref,
      );
      const enrollment = await s.one(
        "select * from cohort_enrollments where cohort_id=$1 and student_id=$2 and status='ENROLLED' for update",
        ref,
        b.student_id,
      );
      c.before = enrollment;

      const stu = await s.one(
        "select id, user_id from students where id=$1",
        b.student_id,
      );

      const candidateBookings = await s.rows(
        `select bk.id as booking_id, cs.id as session_id
         from bookings bk
         join class_sessions cs on cs.id = bk.session_id
         where cs.cohort_id = $1
           and bk.student_id = $2
           and (bk.cohort_enrollment_id=$3 or (bk.cohort_enrollment_id is null
             and not exists(select from bookings where cohort_enrollment_id=$3)))
           and bk.status = 'CONFIRMED'
           and cs.status = 'PUBLISHED'
           and cs.starts_at > now()
           and not exists (
             select 1 from attendance_records r where r.booking_id = bk.id
           )
         order by cs.starts_at, cs.id for update of cs`,
        ref,
        b.student_id,
        enrollment.id,
      );

      let cancelled_sessions = 0;
      let refunded_points = 0n;
      let refunded_value_minor = 0n;

      for (const item of candidateBookings) {
        const bkRow = await s.maybe(
          `select * from bookings
           where id=$1 and status='CONFIRMED'
             and not exists (select 1 from attendance_records r where r.booking_id = bookings.id)
           for update`,
          item.booking_id,
        );
        if (!bkRow) continue;

        await settleBooking(c, bkRow, "CANCELLED");
        const session = await loadSessionForBooking(c, item.session_id);
        await releaseBookedSeat(c, session);
        cancelled_sessions++;
        refunded_points += BigInt(bkRow.points_charged);
        refunded_value_minor += BigInt(bkRow.value_charged_minor);
      }

      await s.rows(
        "update cohort_enrollments set status='WITHDRAWN' where id=$1",
        enrollment.id,
      );
      await enqueueNotification(s, {
        user_id: stu.user_id,
        event_type: "BOOKING_CANCELLED",
        dedupe_key: `cohort_withdrawn:${enrollment.id}`,
        title: "期班退班通知",
        body: `您已退出期班「${cohort.name}」，已取消剩餘 ${cancelled_sessions} 堂未上課程並原路退還點數。`,
        meta: {
          cohort_id: ref,
          enrollment_id: enrollment.id,
          cancelled_sessions,
          refunded_points: refunded_points.toString(),
          refunded_value_minor: refunded_value_minor.toString(),
        },
      });

      return {
        cohort_id: ref,
        student_id: b.student_id,
        cancelled_sessions,
        refunded_points: refunded_points.toString(),
        ...(canSeeFinance(c.u.roles) && { refunded_value_minor: refunded_value_minor.toString() }),
      };
    },
  );

  route(
    "POST",
    "/admin/cohorts/:id/cancel",
    "FINANCE",
    z.strictObject({ reason: str }),
    async (c) => {
      const { s, ref } = c;
      const cohort = await s.one(
        "select * from cohorts where id=$1 and status<>'CANCELLED' for update",
        ref,
      );
      c.before = cohort;
      const candidates = await s.rows(
        `select * from class_sessions
         where cohort_id=$1 and status='PUBLISHED' and starts_at>now()
         order by starts_at,id for update`,
        ref,
      );
      // Read attendance after acquiring every session lock so a concurrent scan is visible.
      ensure(!(await s.maybe(
        `select 1 from attendance_records r join bookings b on b.id=r.booking_id
         where b.session_id=any($1::uuid[]) limit 1`,
        candidates.map((a) => a.id),
      )), "SESSION_HAS_ATTENDANCE");
      await s.rows("update cohorts set status='CANCELLED' where id=$1", ref);

      const planIds = [cohort.direct_plan_id, cohort.early_bird_plan_id].filter(
        Boolean,
      );
      if (planIds.length > 0) {
        await s.rows(
          "update card_plans set active=false where id = any($1::uuid[])",
          planIds,
        );
      }

      const cancelled_session_ids: string[] = [];
      for (const a of candidates) {
        await cancelSession(c, a, false);
        cancelled_session_ids.push(a.id);
      }

      await s.rows(
        "update cohort_enrollments set status='CANCELLED' where cohort_id=$1 and status='ENROLLED'",
        ref,
      );

      return {
        cohort_id: ref,
        ...(await cancelDirectOrders(c, ref, null)),
        cancelled_sessions: cancelled_session_ids.length,
        cancelled_session_ids,
      };
    },
  );

  // === SPECIAL CLASSES ===
  route("GET", "/special-classes", "ANY", empty, ({ s }) =>
    listSpecialClasses(s, true),
  );
  route("GET", "/admin/special-classes", "ADMIN", empty, ({ s }) =>
    listSpecialClasses(s, false),
  );

  route(
    "POST",
    "/admin/special-classes",
    "FINANCE",
    createSpecialSchema,
    async ({ s }, b) => {
      const co = await s.one(
        "select * from courses where id=$1 and active",
        b.course_id,
      );
      ensure(co.type !== "ONE_ON_ONE" || b.capacity === 1);
      ensure(Date.parse(b.starts_at) > Date.now(), "PAST_SESSION");
      ensure(Date.parse(b.ends_at) > Date.parse(b.starts_at), "INVALID_TIME");

      if (b.pricing_mode !== "POINTS_ONLY") {
        ensure(b.direct_price_minor, "DIRECT_PRICE_REQUIRED");
      }
      if (b.early_bird_price_minor) {
        ensure(
          b.direct_price_minor &&
            BigInt(b.early_bird_price_minor) < BigInt(b.direct_price_minor) &&
            b.early_bird_until,
          "INVALID_EARLY_BIRD",
        );
      }

      const room_id = b.room_id ?? null;
      if (room_id) {
        const room = await s.one(
          "select capacity from rooms where id=$1 and active",
          room_id,
        );
        ensure(room.capacity >= b.capacity);
      }

      await checkTeacherSchedule(
        s,
        b.scheduled_teacher_id,
        b.starts_at,
        b.ends_at,
      );

      const resolved: Record<string, any> = {};
      const windowKeys = Object.keys(bookingWindowFields) as (keyof typeof bookingWindowFields)[];
      for (const k of [...cancellationKeys, ...windowKeys]) {
        resolved[k] = b[k] === undefined ? co[k] : b[k];
      }
      if (resolved.booking_open_mode === "DAYS_BEFORE") {
        if (resolved.booking_open_days_before == null) fail("INVALID", 400);
      } else {
        resolved.booking_open_days_before = null;
        resolved.booking_open_minute = null;
      }
      if (resolved.booking_open_mode === "FIXED_TIME" && !b.booking_open_at) fail("INVALID", 400);
      ensure((resolved.min_attendees ?? 0) <= b.capacity);

      const priceRule = await s.maybe(
        "select points_cost from course_price_rules where course_id=$1 and teacher_id=$2",
        b.course_id,
        b.scheduled_teacher_id,
      );
      const effectivePoints = String(
        b.points_cost_override ?? priceRule?.points_cost ?? co.points_cost,
      );

      let sess = await s.insert("class_sessions", {
        course_id: b.course_id,
        scheduled_teacher_id: b.scheduled_teacher_id,
        actual_teacher_id: b.scheduled_teacher_id,
        room_id,
        starts_at: b.starts_at,
        ends_at: b.ends_at,
        capacity: b.capacity,
        points_cost_override: effectivePoints,
        cancel_hours: b.cancel_hours,
        ...resolved,
        booking_open_at: resolved.booking_open_mode === "FIXED_TIME" ? b.booking_open_at : null,
        session_kind: "SPECIAL",
        pricing_mode: b.pricing_mode,
        allow_drop_in: true,
        special_title: b.special_title,
        special_description: b.special_description,
        guest_teacher_name: b.guest_teacher_name ?? null,
        direct_price_minor: b.direct_price_minor ?? null,
        early_bird_price_minor: b.early_bird_price_minor ?? null,
        early_bird_until: b.early_bird_until ?? null,
      });

      if (b.pricing_mode !== "POINTS_ONLY" && b.direct_price_minor) {
        const fixed_from = new Date(Date.now() - 3600000).toISOString();
        const fixed_until = new Date(
          Date.parse(b.ends_at) + 7 * 86400000,
        ).toISOString();
        const category = `__SPECIAL__:${sess.id}`;

        const directPlan = await createInternalPlan(s, {
          plan_kind: "SPECIAL",
          category,
          name: `[特別課] ${b.special_title}`,
          price_minor: b.direct_price_minor,
          grant_points: effectivePoints,
          fixed_from,
          fixed_until,
        });
        let early_bird_plan_id: string | null = null;
        if (b.early_bird_price_minor) {
          const ebPlan = await createInternalPlan(s, {
            plan_kind: "SPECIAL",
            category,
            name: `[特別課早鳥] ${b.special_title}`,
            price_minor: b.early_bird_price_minor,
            grant_points: effectivePoints,
            fixed_from,
            fixed_until,
          });
          early_bird_plan_id = ebPlan.id;
        }
        sess = await s.one(
          "update class_sessions set direct_plan_id=$2, early_bird_plan_id=$3 where id=$1 returning *",
          sess.id,
          directPlan.id,
          early_bird_plan_id,
        );
      }

      return {
        ...sess,
        points_cost: effectivePoints,
        ...resolveActivePricing(sess),
      };
    },
  );

  route(
    "POST",
    "/special-classes/:id/order",
    "STUDENT",
    directOrderSchema,
    async (c, b) => {
      const { s, u, ref } = c;
      const a = await s.one(
        `select * from class_sessions
         where id=$1 and session_kind='SPECIAL' and status='PUBLISHED' for update`,
        ref,
      );
      ensure(a.starts_at > new Date(), "STARTED");
      ensure(a.pricing_mode !== "POINTS_ONLY", "POINTS_ONLY_SESSION");
      await checkCapacity(c, a, u.student_id!);
      ensure(
        !(await s.maybe(
          "select from bookings where session_id=$1 and student_id=$2 and status='CONFIRMED'",
          ref,
          u.student_id,
        )),
        "ALREADY_BOOKED",
      );
      ensure(
        !(await s.maybe(
          "select from bookings where student_id=$1 and status='CONFIRMED' and tstzrange(starts_at,ends_at)&&tstzrange($2,$3)",
          u.student_id,
          a.starts_at,
          a.ends_at,
        )),
        "OVERLAP",
      );

      const { is_early_bird } = resolveActivePricing(a);
      const plan_id =
        is_early_bird && a.early_bird_plan_id
          ? a.early_bird_plan_id
          : a.direct_plan_id;
      ensure(plan_id, "DIRECT_PLAN_MISSING");

      const { plan, pricing } = await quote(
        c,
        { plan_id, coupon_code: b.coupon_code },
        true,
      );
      const bk = bank();
      const { coupon, subtotal_minor, discount_minor, total_minor } = pricing;

      const o = await s.insert("orders", {
        ...(await holdSnapshot(c, null, ref, [a.id], plan.grant_points)),
        student_id: u.student_id,
        subtotal_minor,
        discount_minor,
        total_minor,
        coupon_id: coupon?.id,
        coupon_code: coupon?.code,
        coupon_snapshot: coupon,
        bank_account_id: bk?.key,
        special_session_id: a.id,
      });
      await holdSeats(s, o);
      await s.insert("order_items", {
        order_id: o.id,
        plan_id: plan.id,
        plan_snapshot: plan,
      });
      if (coupon) {
        await s.insert("coupon_redemptions", {
          coupon_id: coupon.id,
          order_id: o.id,
          student_id: u.student_id,
          discount_minor,
        });
      }
      return {
        ...o,
        is_early_bird,
        twqr: bk ? twqr(bk.code, bk.account, BigInt(o.total_minor)) : null,
      };
    },
  );
}
