import {
  z,
  empty,
  id,
  str,
  pos,
  time,
  owned,
  ensure,
  hash,
  lockTeacher,
  type Route,
  type Sql,
} from "./core.ts";
const count = z.int().min(1).max(10000);
const cancellation = {
  min_attendees: z.int().min(0).max(10000).optional(),
  auto_cancel_mode: z.enum(["NONE", "HOURS_BEFORE", "FIXED_TIME"]).optional(),
  auto_cancel_hours: z.int().min(1).max(2147483647).nullable().optional(),
  auto_cancel_days_before: z.int().min(0).max(30).nullable().optional(),
  auto_cancel_minute: z.int().min(0).max(1439).nullable().optional(),
};
const session = z.strictObject({
  ...cancellation,
  course_id: id,
  scheduled_teacher_id: id,
  room_id: id.nullable().optional(),
  starts_at: time,
  ends_at: time,
  capacity: count,
  points_cost_override: pos.nullable().optional(),
  cancel_hours: z.int().min(0).max(720).default(12),
});
async function schedule(s: Sql, t: string, a: string, b: string) {
  await lockTeacher(s, t);
  ensure(
    !(await s.maybe(
      "select from teacher_time_offs where active and teacher_id=$1 and tstzrange(starts_at,ends_at)&&tstzrange($2,$3)",
      t,
      a,
      b,
    )),
    "TIME_OFF",
  );
  const x = await s.one(
    `with p as (select $2::timestamptz at time zone 'Asia/Taipei' a,$3::timestamptz at time zone 'Asia/Taipei' b)
 select count(*)=0 or bool_or(extract(dow from a)=weekday and a>=date_trunc('day',a)+start_minute*interval '1 minute' and b<=date_trunc('day',a)+end_minute*interval '1 minute') ok from teacher_availability,p where active and teacher_id=$1`,
    t,
    a,
    b,
  );
  ensure(x.ok, "UNAVAILABLE");
}
export function catalog(route: Route) {
  const resources: [string, string, z.ZodObject, boolean][] = [
    [
      "courses",
      "courses",
      z.strictObject({
        ...cancellation,
        name: str,
        category: str,
        type: z.enum(["GROUP", "WORKSHOP", "ONE_ON_ONE"]),
        duration_minutes: count,
        capacity: count,
        points_cost: pos,
      }),
      true,
    ],
    [
      "rooms",
      "rooms",
      z.strictObject({ name: str, capacity: count, branch_id: id.optional() }),
      true,
    ],
    [
      "card-plans",
      "card_plans",
      z.strictObject({
        name: str,
        price_minor: pos,
        grant_points: pos,
        category: str.optional(),
        activation_mode: z.enum([
          "ON_PURCHASE",
          "ON_FIRST_SESSION",
          "FIXED_PERIOD",
        ]),
        valid_days: count.optional(),
        valid_months: count.optional(),
        activation_days: count.default(30),
        fixed_from: time.optional(),
        fixed_until: time.optional(),
      }),
      true,
    ],
    [
      "availability",
      "teacher_availability",
      z.strictObject({
        teacher_id: id,
        weekday: z.int().min(0).max(6),
        start_minute: z.int(),
        end_minute: z.int(),
      }),
      false,
    ],
    [
      "time-offs",
      "teacher_time_offs",
      z.strictObject({
        teacher_id: id,
        starts_at: time,
        ends_at: time,
        reason: str,
      }),
      false,
    ],
    [
      "price-rules",
      "course_price_rules",
      z.strictObject({ teacher_id: id, course_id: id, points_cost: pos }),
      false,
    ],
    ["sessions", "class_sessions", session, true],
  ];
  for (const [path, table, shape, pub] of resources) {
    const base = "/admin/" + path,
      access = path === "card-plans" ? "FINANCE" : "ADMIN";
    const sessions = path === "sessions";
    const select = sessions
      ? "select a.*,active_holds(a.id) active_holds,coalesce(a.points_cost_override,p.points_cost,c.points_cost) points_cost,c.name,r.name room_name,co.name cohort_name from class_sessions a join courses c on c.id=a.course_id left join rooms r on r.id=a.room_id left join cohorts co on co.id=a.cohort_id left join course_price_rules p on p.course_id=a.course_id and p.teacher_id=a.scheduled_teacher_id"
      : "select a.* from " + table + " a";
    route("GET", base, "ADMIN", empty, async ({ s }) =>
      s.rows(
        select +
          (path === "card-plans" ? " where a.plan_kind='GENERAL'" : "") +
          " order by a.created_at",
      ),
    );
    if (pub) {
      const filter = sessions
        ? "a.status='PUBLISHED' and a.starts_at>now() and c.active"
        : path === "card-plans"
          ? "a.active and a.plan_kind='GENERAL'"
          : "a.active";
      route("GET", "/" + path, "ANY", empty, async ({ s }) =>
        s.rows(
          select +
            " where " +
            filter +
            " order by a." +
            (sessions ? "starts_at" : "name"),
        ),
      );
      route("GET", "/" + path + "/:id", "ANY", empty, async ({ s, ref }) =>
        s.one(select + " where " + filter + " and a.id=$1", ref),
      );
    }
    for (const method of ["POST", "PATCH"] as const)
      route(
        method,
        base + (method === "PATCH" ? "/:id" : ""),
        access,
        shape,
        async (c, input) => {
          const { s, ref } = c,
            b: Record<string, any> = { ...input };
          if (ref) {
            const old = await s.one(
              "select * from " + table + " where id=$1 for update",
              ref,
            );
            c.before = old;
            if (path === "card-plans")
              ensure(old.plan_kind === "GENERAL", "INTERNAL_PLAN");
            if (sessions)
              ensure(old.session_kind === "REGULAR", "USE_SPECIALIZED_EDITOR");
            if (path === "courses")
              for (const key of Object.keys(cancellation))
                if (b[key] === undefined) b[key] = old[key];
            if (sessions)
              ensure(
                old.status === "PUBLISHED" &&
                  !old.booked_count &&
                  !(await s.maybe(
                    "select from bookings where session_id=$1 union all select from waitlist_entries where session_id=$1",
                    ref,
                  )),
              );
          }
          if (sessions) {
            const co = await s.one(
              "select * from courses where id=$1 and active",
              b.course_id,
            );
            // Materialize defaults on save. PostgreSQL derives the Taipei deadline.
            for (const key of Object.keys(cancellation))
              if (b[key] === undefined) b[key] = co[key];
            ensure(co.type !== "ONE_ON_ONE" || b.capacity === 1);
            ensure(Date.parse(b.starts_at) > Date.now(), "PAST_SESSION");
            if (b.room_id)
              ensure(
                (
                  await s.one(
                    "select capacity from rooms where id=$1 and active",
                    b.room_id,
                  )
                ).capacity >= b.capacity,
              );
            b.actual_teacher_id = b.scheduled_teacher_id;
            await schedule(s, b.actual_teacher_id, b.starts_at, b.ends_at);
          }
          if (path === "time-offs") {
            await lockTeacher(s, b.teacher_id);
            ensure(
              !(await s.maybe(
                "select from class_sessions where actual_teacher_id=$1 and status='PUBLISHED' and tstzrange(starts_at,ends_at)&&tstzrange($2,$3)",
                b.teacher_id,
                b.starts_at,
                b.ends_at,
              )),
              "REASSIGN_FIRST",
            );
          }
          if (!ref) return s.insert(table, b);
          const keys = Object.keys(shape.shape);
          if (sessions) keys.push("actual_teacher_id");
          return s.one(
            "update " +
              table +
              " set " +
              keys.map((k, i) => k + "=$" + (i + 2)).join(",") +
              " where id=$1 returning *",
            ref,
            ...keys.map((k) => b[k] ?? null),
          );
        },
      );
    if (!sessions)
      route("DELETE", base + "/:id", access, empty, async ({ s, ref }) =>
        s.one(
          (path === "price-rules"
            ? "delete from " + table
            : "update " + table + " set active=false") +
            " where id=$1 " +
            (path === "card-plans" ? "and plan_kind='GENERAL' " : "") +
            "returning id",
          ref,
        ),
      );
  }
  route(
    "POST",
    "/admin/sessions/:id/substitute",
    "ADMIN",
    z.strictObject({ actual_teacher_id: id, reason: str }),
    async (c, b) => {
      const a = await c.s.one(
        "select * from class_sessions where id=$1 and status='PUBLISHED' for update",
        c.ref,
      );
      ensure(
        !(await c.s.maybe(
          "select from attendance_records r join bookings b on b.id=r.booking_id where b.session_id=$1",
          c.ref,
        )),
      );
      c.before = a;
      await schedule(c.s, b.actual_teacher_id, a.starts_at, a.ends_at);
      return c.s.one(
        "update class_sessions set actual_teacher_id=$2 where id=$1 returning *",
        c.ref,
        b.actual_teacher_id,
      );
    },
  );
  for (const table of ["teachers", "students"]) {
    route("GET", "/admin/" + table, "ADMIN", empty, async ({ s }) =>
      s.rows(
        "select a.*,u.email,u.phone,u.status,array(select r.code from user_roles ur join roles r on r.id=ur.role_id where ur.user_id=u.id order by r.code) roles from " +
          table +
          " a join users u on a.user_id=u.id where u.status<>'ARCHIVED'",
      ),
    );
    route(
      "POST",
      "/admin/" + table,
      "ADMIN",
      z.strictObject({
        email: z.email().toLowerCase(),
        name: str,
        phone: str.optional(),
      }),
      async ({ s }, b) => {
        const u = await s.insert("users", {
          email: b.email,
          phone: b.phone,
          status: "PENDING_CLAIM",
        });
        await s.rows(
          "insert into user_roles(user_id,role_id) select $1,id from roles where code=$2",
          u.id,
          table === "teachers" ? "TEACHER" : "STUDENT",
        );
        return s.insert(table, { user_id: u.id, name: b.name });
      },
    );
    route(
      "PATCH",
      "/admin/" + table + "/:id",
      "ADMIN",
      z.strictObject({ name: str, phone: str.optional() }),
      async ({ s, ref }, b) => {
        const a = await s.one(
          "update " + table + " set name=$2 where id=$1 returning *",
          ref,
          b.name,
        );
        if (b.phone)
          await s.rows(
            "update users set phone=$2 where id=$1",
            a.user_id,
            b.phone,
          );
        return a;
      },
    );
  }
  route("GET", "/teachers/me/schedule", "TEACHER", empty, async ({ s, u }) =>
    s.rows(
      "select a.*,c.name,r.name room_name from class_sessions a join courses c on c.id=a.course_id left join rooms r on r.id=a.room_id where a.actual_teacher_id=$1 or a.scheduled_teacher_id=$1 order by a.starts_at",
      u.teacher_id,
    ),
  );
}
