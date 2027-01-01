import {
  z,
  empty,
  id,
  str,
  pos,
  date,
  ensure,
  fail,
  lockTeacher,
  type Route,
  type Sql,
} from "./core.ts";
import { cancelSession } from "./bookings.ts";

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CANDIDATES = 60;
const MAX_RANGE_DAYS = 180;

const count = z.int().min(1).max(10000);
const cancellationKeys = [
  "min_attendees",
  "auto_cancel_mode",
  "auto_cancel_hours",
  "auto_cancel_days_before",
  "auto_cancel_minute",
] as const;

const seriesInput = z.strictObject({
  course_id: id,
  scheduled_teacher_id: id,
  room_id: id.nullable().optional(),
  capacity: count,
  points_cost_override: pos.nullable().optional(),
  cancel_hours: z.int().min(0).max(720).default(12),
  weekdays: z.array(z.int().min(0).max(6)).min(1).max(7),
  start_minute: z.int().min(0).max(1439),
  duration_minutes: z.int().min(1).max(1440),
  start_date: date,
  end_date: date,
  min_attendees: z.int().min(0).max(10000).optional(),
  auto_cancel_mode: z.enum(["NONE", "HOURS_BEFORE", "FIXED_TIME"]).optional(),
  auto_cancel_hours: z.int().min(1).max(2147483647).nullable().optional(),
  auto_cancel_days_before: z.int().min(0).max(30).nullable().optional(),
  auto_cancel_minute: z.int().min(0).max(1439).nullable().optional(),
  booking_open_mode: z.enum(["IMMEDIATE", "DAYS_BEFORE"]).optional(),
  booking_open_days_before: z.int().min(1).max(365).nullable().optional(),
  booking_open_minute: z.int().min(0).max(1439).nullable().optional(),
  booking_close_minutes_before: z.int().min(0).max(10080).optional(),
  conflict_policy: z.enum(["SKIP", "FAIL"]).default("SKIP"),
});

type SeriesInput = z.infer<typeof seriesInput>;

type Candidate = {
  date: string;
  weekday: number;
  startsMs: number;
  endsMs: number;
  starts_at: string;
  ends_at: string;
};

export type ConflictReason =
  | "PAST_SESSION"
  | "TIME_OFF"
  | "UNAVAILABLE"
  | "TEACHER_CONFLICT"
  | "ROOM_CONFLICT";

function parseCalendarDateUtcMs(d: string): number {
  const [y, m, day] = d.split("-").map(Number);
  return Date.UTC(y, m - 1, day);
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number) {
  return aStart < bEnd && bStart < aEnd;
}

function expandCandidates(
  start_date: string,
  end_date: string,
  weekdays: number[],
  start_minute: number,
  duration_minutes: number,
) {
  const startUtcMs = parseCalendarDateUtcMs(start_date);
  const endUtcMs = parseCalendarDateUtcMs(end_date);
  const diffDays = Math.round((endUtcMs - startUtcMs) / DAY_MS);
  if (diffDays < 0 || diffDays > MAX_RANGE_DAYS) {
    fail("INVALID", 400, "DATE_RANGE_INVALID");
  }
  const uniqueWeekdays = [...new Set(weekdays)].sort((a, b) => a - b);
  const weekdaySet = new Set(uniqueWeekdays);
  const candidates: Candidate[] = [];
  for (let dayMs = startUtcMs; dayMs <= endUtcMs; dayMs += DAY_MS) {
    const dt = new Date(dayMs);
    const weekday = dt.getUTCDay();
    if (!weekdaySet.has(weekday)) continue;
    if (candidates.length >= MAX_CANDIDATES) {
      fail("INVALID", 400, "TOO_MANY_CANDIDATES");
    }
    const startsMs = dayMs - TAIPEI_OFFSET_MS + start_minute * 60000;
    const endsMs = startsMs + duration_minutes * 60000;
    candidates.push({
      date: dt.toISOString().slice(0, 10),
      weekday,
      startsMs,
      endsMs,
      starts_at: new Date(startsMs).toISOString(),
      ends_at: new Date(endsMs).toISOString(),
    });
  }
  return { uniqueWeekdays, candidates };
}

export async function evaluateScheduleCandidates(
  s: Sql,
  b: {
    course_id: string;
    scheduled_teacher_id: string;
    room_id?: string | null;
    capacity: number;
    weekdays: number[];
    start_minute: number;
    duration_minutes: number;
    start_date: string;
    end_date: string;
    min_attendees?: number;
    auto_cancel_mode?: string;
    auto_cancel_hours?: number | null;
    auto_cancel_days_before?: number | null;
    auto_cancel_minute?: number | null;
    booking_open_mode?: SeriesInput["booking_open_mode"];
    booking_open_days_before?: number | null;
    booking_open_minute?: number | null;
    booking_close_minutes_before?: number;
  },
  lock: boolean,
) {
  if (lock) {
    await lockTeacher(s, b.scheduled_teacher_id);
  } else {
    await s.one(
      "select id from teachers where id=$1 and active",
      b.scheduled_teacher_id,
    );
  }
  const co = await s.one(
    "select * from courses where id=$1 and active",
    b.course_id,
  );
  ensure(co.type !== "ONE_ON_ONE" || b.capacity === 1);
  const room_id = b.room_id ?? null;
  if (room_id) {
    const room = await s.one(
      "select capacity from rooms where id=$1 and active",
      room_id,
    );
    ensure(room.capacity >= b.capacity);
  }

  const resolved: Record<string, any> = {
    min_attendees: b.min_attendees,
    auto_cancel_mode: b.auto_cancel_mode,
    auto_cancel_hours: b.auto_cancel_hours,
    auto_cancel_days_before: b.auto_cancel_days_before,
    auto_cancel_minute: b.auto_cancel_minute,
  };
  for (const key of cancellationKeys) {
    if (resolved[key] === undefined) resolved[key] = co[key];
  }
  ensure((resolved.min_attendees ?? 0) <= b.capacity);
  const bookingWindow = {
    booking_open_mode: b.booking_open_mode ?? co.booking_open_mode,
    booking_open_days_before: b.booking_open_days_before === undefined
      ? co.booking_open_days_before : b.booking_open_days_before,
    booking_open_minute: b.booking_open_minute === undefined
      ? co.booking_open_minute : b.booking_open_minute,
    booking_close_minutes_before: b.booking_close_minutes_before ?? co.booking_close_minutes_before,
  };
  if (bookingWindow.booking_open_mode === "IMMEDIATE") {
    bookingWindow.booking_open_days_before = null;
    bookingWindow.booking_open_minute = null;
  } else if (bookingWindow.booking_open_days_before == null) {
    fail("INVALID", 400);
  }

  const { uniqueWeekdays, candidates } = expandCandidates(
    b.start_date,
    b.end_date,
    b.weekdays,
    b.start_minute,
    b.duration_minutes,
  );

  const valid: { date: string; starts_at: string; ends_at: string }[] = [];
  const conflicts: {
    date: string;
    starts_at: string;
    ends_at: string;
    reason: ConflictReason;
  }[] = [];

  if (candidates.length === 0) {
    return { uniqueWeekdays, room_id, resolved, total_candidates: 0, valid, conflicts };
  }

  const minStartsAt = candidates[0].starts_at;
  const maxEndsAt = candidates[candidates.length - 1].ends_at;

  const timeOffs = await s.rows(
    `select starts_at, ends_at from teacher_time_offs
     where active and teacher_id=$1 and tstzrange(starts_at, ends_at) && tstzrange($2, $3)`,
    b.scheduled_teacher_id,
    minStartsAt,
    maxEndsAt,
  );
  const availability = await s.rows(
    `select weekday, start_minute, end_minute from teacher_availability
     where active and teacher_id=$1`,
    b.scheduled_teacher_id,
  );
  const teacherSessions = await s.rows(
    `select starts_at, ends_at from class_sessions
     where actual_teacher_id=$1 and status<>'CANCELLED'
       and tstzrange(starts_at, ends_at) && tstzrange($2, $3)`,
    b.scheduled_teacher_id,
    minStartsAt,
    maxEndsAt,
  );
  const roomSessions = room_id
    ? await s.rows(
        `select starts_at, ends_at from class_sessions
         where room_id=$1 and status<>'CANCELLED'
           and tstzrange(starts_at, ends_at) && tstzrange($2, $3)`,
        room_id,
        minStartsAt,
        maxEndsAt,
      )
    : [];

  const toIntervals = (rows: any[]) =>
    rows.map((r) => [r.starts_at.getTime(), r.ends_at.getTime()] as const);

  const timeOffRanges = toIntervals(timeOffs);
  const teacherRanges = toIntervals(teacherSessions);
  const roomRanges = toIntervals(roomSessions);
  const nowMs = Date.now();
  const endMinute = b.start_minute + b.duration_minutes;

  for (const cand of candidates) {
    let reason: ConflictReason | null = null;
    if (cand.startsMs <= nowMs) {
      reason = "PAST_SESSION";
    } else if (
      timeOffRanges.some(([a, z]) => overlaps(cand.startsMs, cand.endsMs, a, z))
    ) {
      reason = "TIME_OFF";
    } else if (
      availability.length > 0 &&
      !availability.some(
        (av: any) =>
          av.weekday === cand.weekday &&
          b.start_minute >= av.start_minute &&
          endMinute <= av.end_minute,
      )
    ) {
      reason = "UNAVAILABLE";
    } else if (
      teacherRanges.some(([a, z]) => overlaps(cand.startsMs, cand.endsMs, a, z))
    ) {
      reason = "TEACHER_CONFLICT";
    } else if (
      roomRanges.some(([a, z]) => overlaps(cand.startsMs, cand.endsMs, a, z))
    ) {
      reason = "ROOM_CONFLICT";
    }

    if (reason) {
      conflicts.push({
        date: cand.date,
        starts_at: cand.starts_at,
        ends_at: cand.ends_at,
        reason,
      });
    } else {
      valid.push({
        date: cand.date,
        starts_at: cand.starts_at,
        ends_at: cand.ends_at,
      });
    }
  }

  return {
    uniqueWeekdays,
    room_id,
    resolved,
    bookingWindow,
    total_candidates: candidates.length,
    valid,
    conflicts,
  };
}

export function series(route: Route) {
  route("GET", "/admin/session-series", "ADMIN", empty, async ({ s }) =>
    s.rows(
      `select
         ss.*,
         c.name course_name,
         t.name teacher_name,
         r.name room_name,
         coalesce(st.total_sessions, 0)::int total_sessions,
         coalesce(st.active_sessions, 0)::int active_sessions
       from session_series ss
       join courses c on c.id = ss.course_id
       join teachers t on t.id = ss.scheduled_teacher_id
       left join rooms r on r.id = ss.room_id
       left join (
         select
           series_id,
           count(*)::int total_sessions,
           count(*) filter (where status = 'PUBLISHED' and starts_at > now())::int active_sessions
         from class_sessions
         where series_id is not null
         group by series_id
       ) st on st.series_id = ss.id
       order by ss.created_at desc`,
    ),
  );

  route(
    "POST",
    "/admin/session-series/preview",
    "ADMIN",
    seriesInput,
    async ({ s }, b) => {
      const { total_candidates, valid, conflicts } =
        await evaluateScheduleCandidates(s, b, false);
      return { total_candidates, valid, conflicts };
    },
  );

  route(
    "POST",
    "/admin/session-series",
    "ADMIN",
    seriesInput,
    async ({ s }, b) => {
      const { uniqueWeekdays, room_id, resolved, bookingWindow, valid, conflicts } =
        await evaluateScheduleCandidates(s, b, true);

      if (b.conflict_policy === "FAIL" && conflicts.length > 0) {
        fail("CONFLICT", 409, conflicts[0].reason);
      }
      if (valid.length === 0) {
        fail("CONFLICT", 409, conflicts[0]?.reason ?? "NO_VALID_SESSIONS");
      }

      const createdSeries = await s.insert("session_series", {
        ...bookingWindow,
        course_id: b.course_id,
        scheduled_teacher_id: b.scheduled_teacher_id,
        room_id,
        capacity: b.capacity,
        points_cost_override: b.points_cost_override ?? null,
        cancel_hours: b.cancel_hours,
        weekdays: uniqueWeekdays,
        start_minute: b.start_minute,
        duration_minutes: b.duration_minutes,
        start_date: b.start_date,
        end_date: b.end_date,
        min_attendees: resolved.min_attendees,
        auto_cancel_mode: resolved.auto_cancel_mode,
        auto_cancel_hours: resolved.auto_cancel_hours ?? null,
        auto_cancel_days_before: resolved.auto_cancel_days_before ?? null,
        auto_cancel_minute: resolved.auto_cancel_minute ?? null,
      });

      const created_ids: string[] = [];
      for (const item of valid) {
        const row = await s.insert("class_sessions", {
          ...bookingWindow,
          series_id: createdSeries.id,
          course_id: b.course_id,
          scheduled_teacher_id: b.scheduled_teacher_id,
          actual_teacher_id: b.scheduled_teacher_id,
          room_id,
          starts_at: item.starts_at,
          ends_at: item.ends_at,
          capacity: b.capacity,
          points_cost_override: b.points_cost_override ?? null,
          cancel_hours: b.cancel_hours,
          min_attendees: resolved.min_attendees,
          auto_cancel_mode: resolved.auto_cancel_mode,
          auto_cancel_hours: resolved.auto_cancel_hours ?? null,
          auto_cancel_days_before: resolved.auto_cancel_days_before ?? null,
          auto_cancel_minute: resolved.auto_cancel_minute ?? null,
        });
        created_ids.push(row.id);
      }

      return {
        series: createdSeries,
        created_count: created_ids.length,
        created_ids,
        skipped: conflicts.map(({ date: d, reason }) => ({ date: d, reason })),
      };
    },
  );

  route(
    "POST",
    "/admin/session-series/:id/cancel-future",
    "FINANCE",
    z.strictObject({ reason: str }),
    async (c) => {
      const existing = await c.s.one(
        "select * from session_series where id=$1 for update",
        c.ref,
      );
      c.before = existing;
      await c.s.rows("update session_series set active=false where id=$1", c.ref);

      const candidates = await c.s.rows(
        `select id from class_sessions
         where series_id=$1 and status='PUBLISHED' and starts_at>now()
         order by starts_at, id`,
        c.ref,
      );

      const cancelled_ids: string[] = [];
      for (const { id: sid } of candidates) {
        const a = await c.s.maybe(
          `select a.* from class_sessions a
           where a.id=$1
             and a.status='PUBLISHED'
             and a.starts_at>now()
             and not exists (
               select 1 from attendance_records r
               join bookings b on b.id=r.booking_id
               where b.session_id=a.id
             )
           for update of a`,
          sid,
        );
        if (!a) continue;
        await cancelSession(c, a, false);
        cancelled_ids.push(a.id);
      }

      return {
        series_id: c.ref,
        cancelled_count: cancelled_ids.length,
        cancelled_ids,
      };
    },
  );
}
