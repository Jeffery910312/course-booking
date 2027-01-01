import { loadSessionForBooking, reserveSession } from "./bookings.ts";
import { date, empty, ensure, Failure, id, lockTeacher, time, z, type Route, type Sql } from "./core.ts";

const slotsQuery = z.strictObject({ course_id: id, teacher_id: id.optional(), date });
const bookBody = z.strictObject({
  course_id: id, teacher_id: id, room_id: id.nullable().optional(), starts_at: time,
});

function appointmentError(code: string, status = 409): never {
  throw Object.assign(new Failure(status, status === 400 ? "INVALID" : "CONFLICT", code), { code });
}

async function privateCourse(s: Sql, courseId: string, lock = false) {
  const course = await s.maybe(
    `select id,name,category,duration_minutes,points_cost,
      booking_open_mode,booking_open_days_before,booking_open_minute,booking_close_minutes_before
      from courses where id=$1 and active and type='ONE_ON_ONE'` +
      (lock ? " for share" : ""),
    courseId,
  );
  if (!course) appointmentError("NOT_ONE_ON_ONE_COURSE", 400);
  return course;
}

async function listSlots(s: Sql, b: z.infer<typeof slotsQuery>) {
  const course = await privateCourse(s, b.course_id);
  const result = await s.one(
    `with day as (
       select $3::date::timestamp at time zone 'Asia/Taipei' as lo,
         ($3::date+1)::timestamp at time zone 'Asia/Taipei' as hi,
         extract(dow from $3::date)::int as weekday
     ), rooms_open as (
       select id,name,capacity from rooms where active and capacity>=1
     ), busy as (
       select a.actual_teacher_id,a.room_id,tstzrange(a.starts_at,a.ends_at,'[)') as period
       from class_sessions a, day where a.status<>'CANCELLED'
         and tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange(day.lo,day.hi,'[)')
     ), leaves as (
       select o.teacher_id,tstzrange(o.starts_at,o.ends_at,'[)') as period
       from teacher_time_offs o, day where o.active
         and tstzrange(o.starts_at,o.ends_at,'[)') && tstzrange(day.lo,day.hi,'[)')
     ), candidates as (
       select distinct t.id teacher_id, t.name teacher_name,t.specialties teacher_specialties,
         day.lo + slot.minute*interval '1 minute' as starts_at,
         day.lo + (slot.minute+$4::int)*interval '1 minute' as ends_at,
         coalesce(p.points_cost,$5::bigint)::text as points_cost
       from teacher_courses tc join teachers t on t.id=tc.teacher_id and t.active
       join teacher_availability a on a.teacher_id=t.id and a.active
       left join course_price_rules p on p.teacher_id=t.id and p.course_id=tc.course_id
       cross join day
       cross join lateral generate_series(a.start_minute,a.end_minute-$4::int,30) slot(minute)
       where tc.course_id=$1 and ($2::uuid is null or t.id=$2) and a.weekday=day.weekday
     ), free as (
       select c.*, coalesce((
         select json_agg(r order by r.name,r.id) from rooms_open r
         where not exists(select from busy where room_id=r.id and period && slot.period)
       ),'[]'::json) available_rooms
       from candidates c cross join lateral (select tstzrange(c.starts_at,c.ends_at,'[)') period) slot
       where c.starts_at>clock_timestamp()
         and c.starts_at-$6::int*interval '1 minute'>clock_timestamp()
         and ($7::text<>'DAYS_BEFORE' or
           (((c.starts_at at time zone 'Asia/Taipei')::date-$8::int)
             + coalesce($9::int,0)*interval '1 minute') at time zone 'Asia/Taipei'<=clock_timestamp())
         and not exists(select from busy where actual_teacher_id=c.teacher_id and period && slot.period)
         and not exists(select from leaves where teacher_id=c.teacher_id and period && slot.period)
     ), policy as (select exists(select from rooms_open) as room_required)
     select room_required, coalesce((
       select json_agg(f order by f.starts_at,f.teacher_name,f.teacher_id) from free f
       where not policy.room_required or json_array_length(f.available_rooms)>0
     ),'[]'::json) slots from policy`,
    b.course_id, b.teacher_id ?? null, b.date, course.duration_minutes, course.points_cost,
    course.booking_close_minutes_before, course.booking_open_mode,
    course.booking_open_days_before, course.booking_open_minute,
  );
  return { course, date: b.date, ...result };
}

async function selectRoom(s: Sql, roomId: string | null, starts: Date, ends: Date) {
  // Lock in one order so concurrent appointments for different teachers can
  // choose different rooms. Check occupancy after acquiring the locks.
  const rooms = await s.rows(
    "select id from rooms where active and capacity>=1 and ($1::uuid is null or id=$1) order by name,id for update",
    roomId,
  );
  if (!rooms.length && !roomId) return null;
  const room = await s.maybe(
    `select r.id from rooms r where r.id=any($1::uuid[])
       and not exists(select from class_sessions a where a.room_id=r.id and a.status<>'CANCELLED'
         and tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange($2,$3,'[)'))
       order by r.name,r.id limit 1`,
    rooms.map((r) => r.id), starts, ends,
  );
  if (!room) appointmentError("NO_ROOM_AVAILABLE");
  return room.id;
}

export function appointments(route: Route) {
  route("GET", "/admin/teacher-courses", "ADMIN", empty, ({ s }) =>
    s.rows(`select tc.*,t.name teacher_name,c.name course_name,c.type course_type,
      c.duration_minutes,c.points_cost
      from teacher_courses tc join teachers t on t.id=tc.teacher_id
      join courses c on c.id=tc.course_id order by t.name,c.name,tc.id`),
  );
  route("POST", "/admin/teacher-courses", "ADMIN", z.strictObject({ teacher_id: id, course_id: id }), async ({ s }, b) => {
    await lockTeacher(s, b.teacher_id);
    await s.one("select id from courses where id=$1 and active for share", b.course_id);
    return s.insert("teacher_courses", b);
  });
  route("DELETE", "/admin/teacher-courses/:id", "ADMIN", empty, ({ s, ref }) =>
    s.one("delete from teacher_courses where id=$1 returning id", ref),
  );

  route("GET", "/public/appointments/courses", "PUBLIC", empty, ({ s }) =>
    s.rows(
      "select id,name,category,type,duration_minutes,points_cost from courses where active and type='ONE_ON_ONE' order by name,id",
    ),
  );
  route("GET", "/public/appointments/slots", "PUBLIC", slotsQuery, ({ s }, b) => listSlots(s, b));
  route("GET", "/appointments/slots", "STUDENT", slotsQuery, ({ s }, b) => listSlots(s, b));
  route("POST", "/appointments/book", "STUDENT", bookBody, async (c, b) => {
    const { s, u } = c;
    const course = await privateCourse(s, b.course_id, true);
    const starts = new Date(b.starts_at);
    const ends = new Date(starts.getTime() + course.duration_minutes * 60000);
    ensure(starts.getTime() > Date.now(), "PAST_SESSION");
    try {
      await lockTeacher(s, b.teacher_id);
    } catch (error) {
      if (error instanceof Failure && error.code === "NOT_FOUND") appointmentError("TEACHER_NOT_QUALIFIED");
      throw error;
    }
    if (!(await s.maybe(
      "select id from teacher_courses where teacher_id=$1 and course_id=$2 for share",
      b.teacher_id, b.course_id,
    ))) appointmentError("TEACHER_NOT_QUALIFIED");
    const { available } = await s.one(
      `with local_day as (
         select date_trunc('day',$2::timestamptz at time zone 'Asia/Taipei') as midnight
       )
       select exists(
         select from teacher_availability a,local_day d
         where a.teacher_id=$1 and a.active and a.weekday=extract(dow from d.midnight)
           and ($2::timestamptz at time zone 'Asia/Taipei')>=d.midnight+a.start_minute*interval '1 minute'
           and ($3::timestamptz at time zone 'Asia/Taipei')<=d.midnight+a.end_minute*interval '1 minute'
       ) and not exists(
         select from teacher_time_offs o where o.teacher_id=$1 and o.active
           and tstzrange(o.starts_at,o.ends_at,'[)') && tstzrange($2,$3,'[)')
       ) and not exists(
         select from class_sessions a where a.actual_teacher_id=$1 and a.status<>'CANCELLED'
           and tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange($2,$3,'[)')
       ) as available`,
      b.teacher_id, starts, ends,
    );
    if (!available) appointmentError("UNAVAILABLE");
    const room = await selectRoom(s, b.room_id ?? null, starts, ends);
    const created = await s.insert("class_sessions", {
      course_id: b.course_id, room_id: room,
      scheduled_teacher_id: b.teacher_id, actual_teacher_id: b.teacher_id,
      starts_at: starts, ends_at: ends, capacity: 1, cancel_hours: 12, status: "PUBLISHED",
      booking_open_mode: course.booking_open_mode,
      booking_open_days_before: course.booking_open_days_before,
      booking_open_minute: course.booking_open_minute,
      booking_close_minutes_before: course.booking_close_minutes_before,
    });
    const loaded = await loadSessionForBooking(c, created.id);
    const booking = await reserveSession(c, loaded, u.student_id!);
    return { session: { ...created, booked_count: 1 }, booking };
  });
}
