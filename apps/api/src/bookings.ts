import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cancelDirectOrders } from "./sales.ts";
import { allocate } from "@booking/shared";
import {
  z,
  id,
  str,
  empty,
  counterStudent,
  canSeeFinance,
  owned,
  ensure,
  fail,
  Failure,
  journal,
  ledger,
  openDate,
  epoch,
  type Ctx,
  type Route,
} from "./core.ts";
import { validity, expire, cards, dedicated } from "./cards.ts";
import { snapshot } from "./payroll.ts";
import { enqueueNotification } from "./line.ts";

function attendanceDigest(rows: { booking_id: string; booking_status: string; status: string | null }[]) {
  const entries = rows.map(({ booking_id, booking_status, status }) =>
    `${booking_id}:${booking_status}:${status ?? "NONE"}`);
  return createHash("sha256").update(entries.sort().join("\n")).digest("hex");
}

export const lineIdentityJoin =
  "left join external_identities ei on ei.user_id=u.id and ei.provider='LINE'";
export const avatarProjection = `case
  when u.avatar_mode='CUSTOM' then u.avatar_data_url
  when u.avatar_mode='LINE' and ei.picture_url ~ '^https://' then ei.picture_url
  else null end as avatar_url`;
export const studentIdentity = `coalesce(nullif(btrim(u.real_name),''),d.name) as real_name,
  u.nickname,${avatarProjection}`;

const checkinTtl = 300;
const checkinLeadMinutes = 45;
const checkinFallback = randomBytes(32);
const checkinPayload = z.strictObject({
  v: z.literal(1), bid: id, sid: id, uid: id, exp: z.int().positive(),
});

function checkinMac(value: string) {
  const { CHECKIN_SIGNING_SECRET, SESSION_SECRET, DATABASE_URL } = process.env;
  const secret = CHECKIN_SIGNING_SECRET || SESSION_SECRET ||
    (DATABASE_URL
      ? createHash("sha256").update("checkin:" + DATABASE_URL).digest("hex")
      : checkinFallback);
  return createHmac("sha256", secret).update(value).digest();
}

function checkinFailure(code: string, status = 400): never {
  throw Object.assign(new Failure(status, status === 400 ? "INVALID" : "CONFLICT", code), { code });
}

function compactCheckin(bid: string, sid: string, uid: string, exp: number) {
  const raw = Buffer.concat(
    [bid, sid, uid].map((uuid) => Buffer.from(uuid.replaceAll("-", ""), "hex"))
      .concat(Buffer.alloc(4)),
  );
  raw.writeUInt32BE(exp, 48);
  const body = "cb2." + raw.toString("base64url");
  return body + "." + checkinMac(body).subarray(0, 16).toString("base64url");
}

function unpackCheckinUuid(raw: Buffer, offset: number) {
  const hex = raw.toString("hex", offset, offset + 16);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
    hex.slice(16, 20), hex.slice(20)].join("-");
}

function decodeCompactCheckin(token: string) {
  const parts = /^cb2\.([A-Za-z0-9_-]{70})\.([A-Za-z0-9_-]{22})$/.exec(token);
  if (!parts || parts[0] !== token) checkinFailure("INVALID_CHECKIN_TOKEN");
  const raw = Buffer.from(parts[1], "base64url");
  const sig = Buffer.from(parts[2], "base64url");
  const expected = checkinMac("cb2." + parts[1]).subarray(0, 16);
  if (raw.length !== 52 || sig.length !== 16 ||
      raw.toString("base64url") !== parts[1] || sig.toString("base64url") !== parts[2] ||
      !timingSafeEqual(sig, expected)) {
    checkinFailure("INVALID_CHECKIN_TOKEN");
  }
  return {
    bid: unpackCheckinUuid(raw, 0),
    sid: unpackCheckinUuid(raw, 16),
    uid: unpackCheckinUuid(raw, 32),
    exp: raw.readUInt32BE(48),
  };
}

function decodeLegacyCheckin(token: string) {
  const parts = token.length <= 512 && /^cb1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!parts || parts[0] !== token) checkinFailure("INVALID_CHECKIN_TOKEN");
  const raw = Buffer.from(parts[1], "base64url");
  const sig = Buffer.from(parts[2], "base64url");
  const expected = checkinMac("cb1." + parts[1]);
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected) ||
      sig.toString("base64url") !== parts[2] || raw.toString("base64url") !== parts[1]) {
    checkinFailure("INVALID_CHECKIN_TOKEN");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    checkinFailure("INVALID_CHECKIN_TOKEN");
  }
  const payload = checkinPayload.safeParse(parsed);
  if (!payload.success) checkinFailure("INVALID_CHECKIN_TOKEN");
  return payload.data;
}

function verifyCheckin(token: string) {
  const payload = token.startsWith("cb2.") ? decodeCompactCheckin(token) : decodeLegacyCheckin(token);
  if (payload.exp <= Math.floor(Date.now() / 1000)) checkinFailure("CHECKIN_TOKEN_EXPIRED");
  return payload;
}

function maskStudentName(name: string) {
  const chars = [...name.trim()];
  if (chars.length <= 1) return chars.join("");
  if (chars.length === 2) return chars[0] + "○";
  return chars[0] + "○".repeat(chars.length - 2) + chars.at(-1);
}

function checkinRoutes(route: Route) {
  route("GET", "/me/bookings/:id/checkin-qr", "STUDENT", empty, async ({ s, u, ref }) => {
    const row = await s.one(
      `select b.id, b.session_id, a.starts_at, a.ends_at, d.user_id
       from bookings b join class_sessions a on a.id=b.session_id
       join students d on d.id=b.student_id
       where b.id=$1 and b.student_id=$2 and d.user_id=$3
         and b.status='CONFIRMED' and a.status='PUBLISHED' and a.ends_at>clock_timestamp()`,
      ref, u.student_id, u.id,
    );
    const exp = Math.floor(Date.now() / 1000) + checkinTtl;
    const value = "cb1." + Buffer.from(JSON.stringify({
      v: 1, bid: row.id, sid: row.session_id, uid: row.user_id, exp,
    })).toString("base64url");
    return {
      token: value + "." + checkinMac(value).toString("base64url"),
      compact_token: compactCheckin(row.id, row.session_id, row.user_id, exp),
      booking_id: row.id, session_id: row.session_id, starts_at: row.starts_at,
      ends_at: row.ends_at, expires_at: new Date(exp * 1000).toISOString(), ttl_seconds: checkinTtl,
    };
  });

  for (const role of ["ADMIN", "TEACHER"] as const) {
    const path = role === "ADMIN" ? "/admin/checkin/scan" : "/teachers/me/checkin/scan";
    // The signed QR is longer than the shared 240-character text field.
    route("POST", path, role, z.strictObject({
      token: z.string().trim(),
      kiosk: z.boolean().optional(),
    }), async ({ s, u }, b) => {
      const payload = verifyCheckin(b.token);
      // Match the lock order used by cancellation and manual attendance.
      const session = await s.one(
        `select a.id, a.actual_teacher_id, a.starts_at, a.ends_at,
                k.name as course_name, r.name as room_name, t.name as teacher_name
         from class_sessions a join courses k on k.id=a.course_id
         join teachers t on t.id=a.actual_teacher_id
         left join rooms r on r.id=a.room_id
         where a.id=$1 and a.status='PUBLISHED' for update of a`,
        payload.sid,
      );
      if (role === "TEACHER") owned(session.actual_teacher_id === u.teacher_id);
      const student = await s.one(
        `select b.student_id, d.name as student_name, d.member_no, d.health_note,
         ${studentIdentity},
         not exists(select from bookings h where h.student_id=b.student_id
           and h.status='ATTENDED' and h.starts_at<b.starts_at) as is_first_visit
         from bookings b join students d on d.id=b.student_id
         join users u on u.id=d.user_id ${lineIdentityJoin}
         where b.id=$1 and b.session_id=$2 and d.user_id=$3 and b.status='CONFIRMED'
         for update of b`,
        payload.bid, payload.sid, payload.uid,
      );
      const now = Date.now();
      if (payload.exp <= Math.floor(now / 1000)) checkinFailure("CHECKIN_TOKEN_EXPIRED");
      if (now < session.starts_at.getTime() - checkinLeadMinutes * 60000) checkinFailure("CHECKIN_TOO_EARLY", 409);
      if (now > session.ends_at.getTime()) checkinFailure("SESSION_ENDED", 409);
      const attendance = await s.maybe("select status from attendance_records where booking_id=$1", payload.bid);
      const already_checked_in = attendance?.status === "ATTENDED";
      if (!already_checked_in) {
        await openDate(s, session.starts_at);
        await s.rows(
          `insert into attendance_records(booking_id,status,checked_by) values($1,'ATTENDED',$2)
           on conflict(booking_id) do update set status=excluded.status, checked_by=excluded.checked_by`,
          payload.bid, u.id,
        );
      }
      const masked_name = maskStudentName(student.student_name);
      const result = {
        checked_in: true, already_checked_in, booking_id: payload.bid, session_id: session.id,
        course_name: session.course_name, room_name: session.room_name ?? null,
        teacher_name: session.teacher_name, starts_at: session.starts_at,
        ends_at: session.ends_at, masked_name,
      };
      if (role === "ADMIN" && (u.kiosk_mode || b.kiosk === true)) {
        return { ...result, kiosk: true, student_name: masked_name, health_note: null, is_first_visit: false };
      }
      return { ...result, ...student };
    });
  }

  route("GET", "/admin/checkin/today", "ADMIN", empty, async ({ s, u }) => {
    const board = await s.one(`with checkin_clock as (
      select clock_timestamp() as now
    ), today as (
      select now,(now at time zone 'Asia/Taipei')::date as taipei_date from checkin_clock
    ), bounds as (
      select *,taipei_date::timestamp at time zone 'Asia/Taipei' as day_start,
        (taipei_date+1)::timestamp at time zone 'Asia/Taipei' as day_end
      from today
    ), sessions as (
      select a.id,c.name as course_name,a.special_title,t.name as teacher_name,
        r.name as room_name,a.starts_at,a.ends_at,a.status,a.capacity,a.booked_count,
        (select count(*)::int from bookings b
         join attendance_records ar on ar.booking_id=b.id and ar.status='ATTENDED'
         where b.session_id=a.id and b.status in ('CONFIRMED','ATTENDED')) as checked_in_count,
        a.status='PUBLISHED' and d.now between a.starts_at-make_interval(mins => $1) and a.ends_at as window_open
      from bounds d cross join class_sessions a
      join courses c on c.id=a.course_id join teachers t on t.id=a.actual_teacher_id
      left join rooms r on r.id=a.room_id
      where a.status<>'CANCELLED' and a.starts_at>=d.day_start and a.starts_at<d.day_end
    ), recent as (
      select b.id as booking_id,a.id as session_id,c.name as course_name,
        r.name as room_name,d.name as student_name,d.member_no,ar.created_at as checked_at,
        ${studentIdentity}
      from bounds day cross join attendance_records ar
      join bookings b on b.id=ar.booking_id join class_sessions a on a.id=b.session_id
      join courses c on c.id=a.course_id join students d on d.id=b.student_id
      join users u on u.id=d.user_id ${lineIdentityJoin}
      left join rooms r on r.id=a.room_id
      where ar.status='ATTENDED' and b.status in ('CONFIRMED','ATTENDED')
        and a.status<>'CANCELLED' and ar.created_at>=day.day_start and ar.created_at<day.day_end
      order by ar.created_at desc,b.id desc limit 15
    )
    select taipei_date,
      coalesce((select json_agg(s order by s.starts_at,s.id) from sessions s),'[]'::json) as sessions,
      coalesce((select json_agg(r order by r.checked_at desc,r.booking_id desc) from recent r),'[]'::json) as recent_checkins
    from bounds`, checkinLeadMinutes);
    return {
      ...board,
      recent_checkins: board.recent_checkins.map((row: Record<string, string>) => {
        const masked_name = maskStudentName(row.student_name);
        if (!u.kiosk_mode) return { ...row, masked_name };
        const { booking_id, session_id, course_name, room_name, checked_at } = row;
        return { booking_id, session_id, course_name, room_name, masked_name, checked_at };
      }),
    };
  });
}
export function taipeiTime(date: Date) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}
export async function checkCapacity(c: Ctx, a: any, student: string) {
  const state = await c.s.one(
    `select active_holds($1) held,exists(select from order_seat_holds where session_id=$1 and student_id=$2 and status='ACTIVE' and expires_at>clock_timestamp()) own`,
    a.id,
    student,
  );
  if (a.booked_count + state.held >= a.capacity) fail("FULL");
  ensure(!state.own, "ORDER_PENDING");
}
export async function loadSessionForBooking(c: Ctx, sid: string) {
  return c.s.one(
    `select a.*,coalesce(a.points_cost_override,p.points_cost,k.points_cost) cost,k.category,
 starts_at-a.cancel_hours*interval '1 hour' deadline from class_sessions a join courses k on k.id=a.course_id
 left join course_price_rules p on p.course_id=k.id and p.teacher_id=a.scheduled_teacher_id
 where a.id=$1 and a.status='PUBLISHED' for update of a`,
    sid,
  );
}
export interface ReserveOptions {
  preview?: boolean;
  bypassBookingWindow?: boolean;
  promoted?: boolean;
  dedicatedCardId?: string;
  allowedDedicatedCardIds?: string[];
  skipCohortDropInGuard?: boolean;
  pointsOverride?: bigint;
  suppressNotification?: boolean;
  cohortEnrollmentId?: string;
}
export function checkBookingWindow(a: {
  booking_open_at?: Date | string | null;
  booking_close_at?: Date | string | null;
}) {
  const now = Date.now();
  if (a.booking_open_at && new Date(a.booking_open_at).getTime() > now) {
    const code = "BOOKING_NOT_OPEN_YET";
    throw Object.assign(new Failure(409, "CONFLICT", code), { code });
  }
  if (a.booking_close_at && new Date(a.booking_close_at).getTime() <= now) {
    const code = "BOOKING_CLOSED";
    throw Object.assign(new Failure(409, "CONFLICT", code), { code });
  }
}

export async function reserveSession(
  c: Ctx,
  a: any,
  student: string,
  opts: ReserveOptions = {},
) {
  const {
    preview = false,
    promoted = false,
    dedicatedCardId,
    pointsOverride,
    suppressNotification = false,
  } = opts;
  const { s } = c;
  if (!opts.skipCohortDropInGuard)
    ensure((!a.cohort_id && a.session_kind !== "COHORT") || a.allow_drop_in, "COHORT_ENROLL_ONLY");
  if (!dedicatedCardId) ensure(a.pricing_mode !== "CASH_ONLY", "CASH_ONLY_SESSION");
  ensure(a.starts_at > new Date(), "STARTED");
  if (!opts.bypassBookingWindow && !promoted && !dedicatedCardId && !opts.cohortEnrollmentId) {
    checkBookingWindow(a);
  }
  await checkCapacity(c, a, student);
  const stu = await s.one(
    "select id,user_id from students where id=$1 for update",
    student,
  );
  ensure(
    !(await s.maybe(
      "select from bookings where student_id=$1 and status='CONFIRMED' and tstzrange(starts_at,ends_at)&&tstzrange($2,$3)",
      student,
      a.starts_at,
      a.ends_at,
    )),
    "OVERLAP",
  );
  const list = dedicatedCardId
    ? await s.rows(
        "select * from student_cards where id=$1 and student_id=$2 and status in ('ACTIVE','PENDING_ACTIVATION') and balance_points>0 for update",
        dedicatedCardId,
        student,
      )
    : await s.rows(
        "select * from student_cards where student_id=$1 and status in ('ACTIVE','PENDING_ACTIVATION') and balance_points>0 order by id for update",
        student,
      );
  const valid = list
    .map((x) =>
      x.status === "PENDING_ACTIVATION"
        ? { ...x, ...validity(x.plan_snapshot, a.starts_at) }
        : x,
    )
    .filter(
      (x) =>
        (dedicatedCardId ||
          (dedicated(x)
            ? opts.allowedDedicatedCardIds?.includes(x.id)
            : !x.plan_snapshot.category || x.plan_snapshot.category === a.category)) &&
        x.valid_from <= a.starts_at &&
        a.starts_at <= x.expires_at &&
        (x.status === "ACTIVE" || a.starts_at <= x.activate_by),
    )
    .sort(
      (x, y) =>
        x.expires_at - y.expires_at ||
        (y.plan_snapshot.category ? 1 : 0) -
          (x.plan_snapshot.category ? 1 : 0) ||
        x.purchased_at - y.purchased_at ||
        x.id.localeCompare(y.id),
    );
  const chargePoints = pointsOverride ?? BigInt(a.cost);
  let needed = chargePoints,
    total = 0n;
  const allocations = [];
  for (const x of valid) {
    const balance = BigInt(x.balance_points),
      take = needed < balance ? needed : balance;
    const amount = allocate(BigInt(x.available_value_minor), take, balance);
    allocations.push({
      card_id: x.id,
      points: take,
      amount_minor: amount,
      remaining_points: balance - take,
      valid_from: x.valid_from,
      expires_at: x.expires_at,
      activate: x.status === "PENDING_ACTIVATION",
    });
    total += amount;
    needed -= take;
    if (!needed) break;
  }
  if (needed) fail("INSUFFICIENT_POINTS");
  const data = {
    session_id: a.id,
    cohort_enrollment_id: opts.cohortEnrollmentId,
    student_id: student,
    starts_at: a.starts_at,
    ends_at: a.ends_at,
    free_cancel_until: a.deadline,
    points_charged: chargePoints,
    value_charged_minor: total,
  };
  if (preview) return { ...data, allocations };
  const b = await s.insert("bookings", data);
  for (const x of allocations) {
    if (x.activate)
      await s.rows(
        "update student_cards set status='ACTIVE',valid_from=$2,expires_at=$3 where id=$1",
        x.card_id,
        x.valid_from,
        x.expires_at,
      );
    const d = await s.insert("booking_card_allocations", {
      booking_id: b.id,
      card_id: x.card_id,
      points: x.points,
      amount_minor: x.amount_minor,
    });
    await ledger(
      c,
      x.card_id,
      "BOOKING_DEBIT",
      -x.points,
      -x.amount_minor,
      x.points,
      x.amount_minor,
      d.id,
    );
  }
  await journal(s, "BOOK", b.id, "AVAILABLE", "RESERVED", total);
  await s.one(
    "update class_sessions set booked_count=booked_count+1 where id=$1 and booked_count<capacity returning id",
    a.id,
  );
  await s.rows(
    "update waitlist_entries set status='PROMOTED' where session_id=$1 and student_id=$2 and status='WAITING'",
    a.id,
    student,
  );
  if (!suppressNotification) {
    await enqueueNotification(s, {
      user_id: stu.user_id,
      event_type: promoted ? "WAITLIST_PROMOTED" : "BOOKING_CONFIRMED",
      dedupe_key:
        (promoted ? "waitlist_promoted:" : "booking_confirmed:") + b.id,
      title: promoted ? "候補遞補成功通知" : "課程預約成功通知",
      body: promoted
        ? `您已成功候補遞補課程，上課時間：${taipeiTime(a.starts_at)}`
        : `您已成功預約課程，上課時間：${taipeiTime(a.starts_at)}`,
      meta: { booking_id: b.id, session_id: a.id, starts_at: a.starts_at },
    });
  }
  return { ...b, allocations };
}
export async function settleBooking(c: Ctx, b: any, status: string) {
  const { s } = c,
    refund = status === "CANCELLED";
  const splits = await s.rows(
    "select * from booking_card_allocations where booking_id=$1 order by card_id",
    b.id,
  );
  for (const d of splits) {
    const p = BigInt(d.points),
      v = BigInt(d.amount_minor);
    if (refund) await expire(c, d.card_id);
    const card = await s.one(
      "select * from student_cards where id=$1 for update",
      d.card_id,
    );
    await ledger(
      c,
      d.card_id,
      refund ? "BOOKING_REFUND" : status + "_SETTLE",
      refund ? p : 0n,
      refund ? v : 0n,
      -p,
      -v,
      d.id,
    );
    if (refund && card.status === "EXPIRED") {
      const e = await ledger(
        c,
        d.card_id,
        "EXPIRE_RETURNED",
        -p,
        -v,
        0n,
        0n,
        d.id,
      );
      await journal(s, "EXPIRY", e.id, "AVAILABLE", "EXPIRY_HOLD", v);
    }
  }
  await journal(
    s,
    status,
    b.id,
    "RESERVED",
    refund ? "AVAILABLE" : "REVENUE",
    BigInt(b.value_charged_minor),
  );
  return s.one(
    "update bookings set status=$2 where id=$1 and status='CONFIRMED' returning *",
    b.id,
    status,
  );
}
export async function promoteWaitlist(c: Ctx, a: any) {
  if (
    a.deadline <= new Date() ||
    !a.allow_drop_in ||
    a.pricing_mode === "CASH_ONLY"
  )
    return;
  const queue = await c.s.rows(
    `select w.*,u.status user_status from waitlist_entries w
     join students d on d.id=w.student_id join users u on u.id=d.user_id
     where w.session_id=$1 and w.status='WAITING' order by w.queue_no
     for update of w for share of u`,
    a.id,
  );
  for (const w of queue) {
    if (w.user_status !== "ACTIVE") {
      await c.s.rows("update waitlist_entries set status='EXPIRED' where id=$1", w.id);
      continue;
    }
    await c.s.rows("savepoint try_wait");
    try {
      await reserveSession(c, a, w.student_id, { promoted: true });
      await c.s.rows("release savepoint try_wait");
      return;
    } catch (e) {
      if (!(
        e instanceof Failure &&
        ["INSUFFICIENT_POINTS", "CONFLICT"].includes(e.code)
      ))
        throw e;
      await c.s.rows("rollback to try_wait");
      await c.s.rows("release savepoint try_wait");
      await c.s.rows(
        "update waitlist_entries set status='SKIPPED' where id=$1",
        w.id,
      );
    }
  }
}
export async function releaseBookedSeat(c: Ctx, a: any) {
  const row = await c.s.one(
    "update class_sessions set booked_count=booked_count-1 where id=$1 returning booked_count",
    a.id,
  );
  if (a.allow_drop_in) await promoteWaitlist(c, { ...a, booked_count: row.booked_count });
}
// The caller holds the same session row lock used for reservations and attendance.
export async function cancelSession(c: Ctx, a: any, automatic: boolean) {
  const { s } = c;
  if (
    await s.maybe(
      "select from attendance_records x join bookings b on x.booking_id=b.id where b.session_id=$1",
      a.id,
    )
  ) {
    if (automatic) return null;
    fail("CONFLICT", 409, "ATTENDANCE_EXISTS");
  }
  await openDate(s, a.starts_at);
  const confirmed = await s.rows(
    "select b.*,st.user_id from bookings b join students st on st.id=b.student_id where b.session_id=$1 and b.status='CONFIRMED' order by b.student_id for update of b",
    a.id,
  );
  ensure(confirmed.length === a.booked_count, "BOOKING_COUNT_MISMATCH");
  for (const b of confirmed) await settleBooking(c, b, "CANCELLED");
  for (const b of confirmed) {
    await enqueueNotification(s, {
      user_id: b.user_id,
      event_type: automatic ? "SESSION_AUTO_CANCELLED" : "SESSION_CANCELLED",
      dedupe_key:
        (automatic ? "session_auto_cancelled:" : "session_cancelled:") +
        a.id +
        ":" +
        b.id,
      title: automatic ? "未達開班人數自動停課通知" : "課程停課通知",
      body: automatic
        ? "該場次因未達最低開班人數已自動停課，扣除點數已全額原路退還。"
        : "該場次已停課，扣除點數已全額原路退還。",
      meta: { session_id: a.id, booking_id: b.id },
    });
  }
  await s.rows(
    "update waitlist_entries set status='CANCELLED' where session_id=$1 and status='WAITING'",
    a.id,
  );
  const cancelled = await s.one(
    "update class_sessions set status='CANCELLED',booked_count=0 where id=$1 and status='PUBLISHED' returning *",
    a.id,
  );
  return a.session_kind === "SPECIAL"
    ? { ...cancelled, ...(await cancelDirectOrders(c, null, a.id)) }
    : cancelled;
}
export async function autoCancel(c: Ctx) {
  const session_ids: string[] = [];
  // FOR UPDATE rechecks the predicate after any concurrent booking releases the lock.
  const due = await c.s
    .rows(`select * from class_sessions where status='PUBLISHED' and min_attendees>0
  and auto_cancel_at is not null and auto_cancel_at<=now() and booked_count<min_attendees
  order by auto_cancel_at,id for update`);
  for (const a of due) {
    if (!(await cancelSession(c, a, true))) continue;
    await c.s.insert("audit_logs", {
      actor_id: c.u.id,
      action: "AUTO_CANCEL",
      reason: "AUTO_CANCEL_UNDER_MIN",
      ip: c.r?.ip ?? "local",
      epoch: epoch(),
      detail: {
        session_id: a.id,
        auto_cancel_at: a.auto_cancel_at,
        min_attendees: a.min_attendees,
        booked_count: a.booked_count,
      },
    });
    session_ids.push(a.id);
  }
  return { cancelled: session_ids.length, session_ids };
}
export function bookings(route: Route) {
  checkinRoutes(route);
  route("POST", "/admin/sessions/auto-cancel", "FINANCE", empty, autoCancel);
  cards(route);
  const req = z.strictObject({ session_id: id });
  async function reserve(
    c: Ctx,
    sid: string,
    student: string,
    preview: boolean,
    admin = false,
  ) {
    const a = await loadSessionForBooking(c, sid);
    if (admin) await counterStudent(c.s, student);
    const result = await reserveSession(c, a, student, { preview, bypassBookingWindow: admin });
    if (!admin || canSeeFinance(c.u.roles)) return result;
    const { value_charged_minor, allocations, ...rest } = result;
    return { ...rest, allocations: allocations.map(({ amount_minor, ...item }: Record<string, unknown>) => item) };
  }
  const counter = req.extend({ student_id: id });
  route("POST", "/bookings", "STUDENT", req, (c, b) =>
    reserve(c, b.session_id, c.u.student_id!, false),
  );
  route("POST", "/bookings/preview", "STUDENT", req, (c, b) =>
    reserve(c, b.session_id, c.u.student_id!, true),
  );
  route(
    "POST",
    "/admin/bookings",
    "ADMIN",
    counter.extend({ reason: str }),
    (c, b) => reserve(c, b.session_id, b.student_id, false, true),
  );
  route("POST", "/admin/bookings/preview", "ADMIN", counter, (c, b) =>
    reserve(c, b.session_id, b.student_id, true, true),
  );
  route("GET", "/me/bookings", "STUDENT", empty, async ({ s, u }) =>
    s.rows(
      `select b.*,t.name teacher_name,c.name course_name,a.special_title,a.session_kind,r.name room_name,
         a.allow_drop_in,a.cohort_id,ch.name cohort_name,
         (b.status='CONFIRMED' and a.starts_at>now() and ar.id is null
           and (b.cohort_enrollment_id is null or a.allow_drop_in)) can_cancel,
         (b.status='CONFIRMED' and b.cohort_enrollment_id is not null and a.starts_at>now()
           and ar.id is null and now()<=b.free_cancel_until and ch.max_leave_count>0
           and (select count(*) from cohort_leave_requests l
                where l.cohort_enrollment_id=b.cohort_enrollment_id)<ch.max_leave_count) can_request_leave
       from bookings b join class_sessions a on a.id=b.session_id
       join courses c on c.id=a.course_id join teachers t on t.id=a.actual_teacher_id
       left join rooms r on r.id=a.room_id left join cohorts ch on ch.id=a.cohort_id
       left join attendance_records ar on ar.booking_id=b.id
       where b.student_id=$1 and b.status<>'VOIDED' order by b.starts_at desc`,
      u.student_id,
    ),
  );
  async function joinQueue(c: Ctx, student: string, admin = false) {
    const a = await loadSessionForBooking(c, c.ref);
    if (!admin) checkBookingWindow(a);
    if (admin) await counterStudent(c.s, student);
    ensure(
      a.session_kind !== "COHORT" || a.allow_drop_in,
      "COHORT_ENROLL_ONLY",
    );
    ensure(a.pricing_mode !== "CASH_ONLY", "CASH_ONLY_SESSION");
    ensure(
      a.booked_count + (await c.s.one("select active_holds($1) n", a.id)).n ===
        a.capacity &&
        a.deadline > new Date() &&
        !(await c.s.maybe(
          "select from bookings where session_id=$1 and student_id=$2 and status='CONFIRMED'",
          a.id,
          student,
        )),
    );
    return c.s.insert("waitlist_entries", {
      session_id: c.ref,
      student_id: student,
    });
  }
  route("POST", "/sessions/:id/waitlist", "STUDENT", empty, (c) =>
    joinQueue(c, c.u.student_id!),
  );
  route(
    "POST",
    "/admin/sessions/:id/waitlist",
    "ADMIN",
    z.strictObject({ student_id: id, reason: str }),
    (c, b) => joinQueue(c, b.student_id, true),
  );
  route("GET", "/admin/sessions/:id/waitlist", "ADMIN", empty, ({ s, ref }) =>
    s.rows(
      "select w.*,d.name student_name,u.email,u.phone from waitlist_entries w join students d on d.id=w.student_id join users u on u.id=d.user_id where session_id=$1 order by queue_no",
      ref,
    ),
  );
  route(
    "DELETE",
    "/admin/waitlist/:id",
    "ADMIN",
    z.strictObject({ reason: str.optional() }),
    ({ s, ref }) =>
      s.one(
        "update waitlist_entries set status='CANCELLED' where id=$1 and status='WAITING' returning *",
        ref,
      ),
  );

  route("GET", "/me/waitlist", "STUDENT", empty, async ({ s, u }) =>
    s.rows("select * from waitlist_entries where student_id=$1", u.student_id),
  );
  route("DELETE", "/waitlist/:id", "STUDENT", empty, async ({ s, u, ref }) =>
    s.one(
      "update waitlist_entries set status='CANCELLED' where id=$1 and student_id=$2 and status='WAITING' returning *",
      ref,
      u.student_id,
    ),
  );
  async function cancelBooking(c: Ctx, admin = false, waive = false, acceptLateCancel = true) {
    const { s, u, ref } = c;
    const target = await s.one(
      "select b.session_id,d.user_id from bookings b join students d on d.id=b.student_id where b.id=$1 and ($2::boolean or b.student_id=$3)",
      ref,
      admin,
      u.student_id,
    );
    const a = await loadSessionForBooking(c, target.session_id);
    const b = await s.one(
      "select * from bookings where id=$1 and status='CONFIRMED' for update",
      ref,
    );
    ensure(!(await s.maybe("select 1 from attendance_records where booking_id=$1", b.id)), "ALREADY_CHECKED_IN");
    if (b.cohort_enrollment_id && !a.allow_drop_in) {
      const code = "COHORT_WITHDRAW_REQUIRED";
      throw Object.assign(new Failure(409, "CONFLICT", code), { code });
    }
    const now = new Date();
    ensure(a.starts_at > now);
    const late = !waive && now > b.free_cancel_until;
    if (late && !acceptLateCancel) fail("CONFLICT", 409, "LATE_CANCEL_CONFIRM_REQUIRED");
    const out = await settleBooking(c, b, late ? "LATE_CANCEL" : "CANCELLED");
    await enqueueNotification(s, {
      user_id: target.user_id,
      event_type: "BOOKING_CANCELLED",
      dedupe_key: "booking_cancelled:" + out.id,
      title: out.status === "LATE_CANCEL" ? "遲取消預約通知" : "預約已取消通知",
      body:
        out.status === "LATE_CANCEL"
          ? "您已於免費取消期限後取消預約，依規定不退還點數。"
          : "您已取消預約，點數已原路退還至原課卡。",
      meta: { booking_id: out.id, session_id: a.id, status: out.status },
    });
    await releaseBookedSeat(c, a);
    return out;
  }
  route(
    "POST", "/bookings/:id/cancel", "STUDENT",
    z.strictObject({ accept_late_cancel: z.boolean().optional() }).optional(),
    (c, b) => cancelBooking(c, false, false, b?.accept_late_cancel),
  );
  route(
    "POST",
    "/admin/bookings/:id/cancel",
    "ADMIN",
    z.strictObject({ reason: str, waive_late_fee: z.boolean().optional() }),
    (c, b) => cancelBooking(c, true, b.waive_late_fee),
  );
  route(
    "POST",
    "/admin/sessions/:id/cancel",
    "FINANCE",
    z.strictObject({ reason: str }),
    async (c) => {
      const a = await loadSessionForBooking(c, c.ref);
      return cancelSession(c, a, false);
    },
  );

  for (const role of ["TEACHER", "ADMIN"] as const) {
    const base =
      role === "ADMIN" ? "/admin/sessions/:id" : "/teachers/me/sessions/:id";
    route("GET", base + "/students", role, empty, async ({ s, u, ref, reply }) => {
      const rows = await s.rows(
        `select b.id booking_id,b.status booking_status,d.name,d.member_no,d.health_note,r.status,${studentIdentity},
         not exists(select from bookings h where h.student_id=d.id and h.status='ATTENDED' and h.starts_at<a.starts_at) is_first_visit,
         not exists(select from bookings h join class_sessions past on past.id=h.session_id where h.student_id=d.id and h.status='ATTENDED' and h.starts_at<a.starts_at and past.actual_teacher_id=a.actual_teacher_id) is_first_with_teacher
         from class_sessions a join bookings b on b.session_id=a.id join students d on d.id=b.student_id
         join users u on u.id=d.user_id ${lineIdentityJoin}
         left join attendance_records r on r.booking_id=b.id
         where a.id=$1 and ($3::boolean or a.actual_teacher_id=$2) and b.status in ('CONFIRMED','ATTENDED','NO_SHOW')`,
        ref,
        u.teacher_id,
        role === "ADMIN",
      );
      reply.header("x-attendance-digest", attendanceDigest(rows));
      return rows.map(({ booking_status, ...row }) => row);
    });
    route(
      "POST",
      base + "/attendance",
      role,
      z.strictObject({
        records: z
          .array(
            z.strictObject({
              booking_id: id,
              status: z.enum(["ATTENDED", "NO_SHOW"]),
            }),
          )
          .min(1),
      }),
      async (c, b) => {
        const a = await loadSessionForBooking(c, c.ref);
        if (role === "TEACHER") owned(a.actual_teacher_id === c.u.teacher_id);
        ensure(a.starts_at <= new Date());
        await openDate(c.s, a.starts_at);
        for (const x of b.records) {
          await c.s.one(
            "select from bookings where id=$1 and session_id=$2 and status='CONFIRMED'",
            x.booking_id,
            a.id,
          );
          await c.s.rows(
            `insert into attendance_records(booking_id,status,checked_by) values($1,$2,$3)
            on conflict(booking_id) do update set status=excluded.status,checked_by=excluded.checked_by`,
            x.booking_id,
            x.status,
            c.u.id,
          );
        }
        return { count: b.records.length };
      },
    );
    const completion = z.strictObject({
      expected_attendance_digest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    }).optional();
    route("POST", base + "/complete", role, completion, async (c, input) => {
      const a = await loadSessionForBooking(c, c.ref);
      if (role === "TEACHER") owned(a.actual_teacher_id === c.u.teacher_id);
      ensure(a.ends_at <= new Date());
      // Match period close: payroll lock before the accounting date lock.
      await c.s.rows("select pg_advisory_xact_lock(7162)");
      await openDate(c.s, a.starts_at);
      const rows = await c.s.rows(
        "select b.*,r.status attended from bookings b left join attendance_records r on r.booking_id=b.id where b.session_id=$1 and b.status in ('CONFIRMED','ATTENDED','NO_SHOW') order by b.student_id",
        a.id,
      );
      if (input?.expected_attendance_digest) {
        const current = attendanceDigest(rows.map(b => ({
          booking_id: b.id, booking_status: b.status, status: b.attended,
        })));
        ensure(current === input.expected_attendance_digest, "ATTENDANCE_CHANGED");
      }
      const bs = rows.filter(b => b.status === "CONFIRMED");
      for (const b of bs) {
        ensure(b.attended, "MISSING_ATTENDANCE");
        await settleBooking(c, b, b.attended);
      }
      await c.s.rows(
        "update class_sessions set status='COMPLETED' where id=$1",
        a.id,
      );
      const pay = await snapshot(c, a, bs);
      const roles: readonly string[] = c.u.roles;
      if (
        role === "ADMIN" &&
        !roles.includes("ADMIN") &&
        !roles.includes("FINANCE_ADMIN")
      )
        return { session_id: a.id, status: "COMPLETED" };
      return pay;
    });
  }
}
