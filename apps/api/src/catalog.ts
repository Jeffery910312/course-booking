import { underMinimum } from "./cohorts.ts";
import { avatarProjection, lineIdentityJoin } from "./bookings.ts";
import {
  z,
  date,
  canSeeFinance,
  empty,
  id,
  str,
  pos,
  time,
  ensure,
  fail,
  Failure,
  lockTeacher,
  type Route,
  type Sql,
} from "./core.ts";
const count = z.int().min(1).max(10000);
const onSale = `a.active and a.plan_kind='GENERAL'
  and (a.sale_starts_at is null or a.sale_starts_at <= clock_timestamp())
  and (a.sale_ends_at is null or a.sale_ends_at > clock_timestamp())`;
function planSelect(fields: string) {
  return `select ${fields}, sales.sold_count,
    case when a.max_sales is not null then greatest(0,a.max_sales-sales.sold_count) end remaining_sales
    from card_plans a cross join lateral (
      select count(*)::int sold_count from order_items i join orders o on o.id=i.order_id
      where i.plan_id=a.id and o.status<>'CANCELLED'
    ) sales`;
}
const cancellation = {
  min_attendees: z.int().min(0).max(10000).optional(),
  auto_cancel_mode: z.enum(["NONE", "HOURS_BEFORE", "FIXED_TIME"]).optional(),
  auto_cancel_hours: z.int().min(1).max(2147483647).nullable().optional(),
  auto_cancel_days_before: z.int().min(0).max(30).nullable().optional(),
  auto_cancel_minute: z.int().min(0).max(1439).nullable().optional(),
};
const bookingWindow = {
  booking_open_mode: z.enum(["IMMEDIATE", "DAYS_BEFORE"]).optional(),
  booking_open_days_before: z.int().min(1).max(365).nullable().optional(),
  booking_open_minute: z.int().min(0).max(1439).nullable().optional(),
  booking_close_minutes_before: z.int().min(0).max(10080).optional(),
};
const templateKeys = Object.keys({ ...cancellation, ...bookingWindow });

function normalizeWindow(b: Record<string, any>, isSession: boolean) {
  const mode = b.booking_open_mode ?? "IMMEDIATE";
  if (mode === "DAYS_BEFORE") {
    if (b.booking_open_days_before == null) fail("INVALID", 400);
  } else {
    b.booking_open_days_before = null;
    b.booking_open_minute = null;
  }
  if (!isSession) return;
  if (mode === "FIXED_TIME") {
    const close = Date.parse(b.starts_at) - b.booking_close_minutes_before * 60000;
    if (!b.booking_open_at || Date.parse(b.booking_open_at) >= close)
      fail("INVALID", 400);
  } else {
    // The database computes DAYS_BEFORE using the Taipei calendar.
    b.booking_open_at = null;
  }
}
const session = z.strictObject({
  ...cancellation,
  ...bookingWindow,
  booking_open_mode: z.enum(["IMMEDIATE", "DAYS_BEFORE", "FIXED_TIME"]).optional(),
  booking_open_at: time.nullable().optional(),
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
const sessionDetails = `active_holds(a.id) active_holds,
 greatest(0,a.capacity-a.booked_count-active_holds(a.id)) remaining_seats,
 coalesce(a.points_cost_override,p.points_cost,c.points_cost) points_cost,
 c.name,c.category,c.type course_type,c.duration_minutes,t.name teacher_name,t.specialties teacher_specialties,
 r.name room_name,co.name cohort_name
 from class_sessions a join courses c on c.id=a.course_id join teachers t on t.id=a.actual_teacher_id
 left join rooms r on r.id=a.room_id left join cohorts co on co.id=a.cohort_id
 left join course_price_rules p on p.course_id=a.course_id and p.teacher_id=a.scheduled_teacher_id`;
const upcoming =
  " where a.status='PUBLISHED' and a.starts_at>now() and c.active order by a.starts_at,a.id";
const note = z.string().trim().max(4000);
const contact = z.string().trim().max(240).nullable().optional();
const selfFields = z.strictObject({
  health_note: note.optional(),
  emergency_contact_name: contact,
  emergency_contact_phone: contact,
  birth_date: date.nullable().optional(),
});
const profileIdentity = `u.nickname,u.avatar_mode,${avatarProjection},
  ei.user_id is not null as line_linked,ei.picture_url as line_picture_url`;
const studentInfo = `d.id,d.name,d.member_no,u.email,u.phone,u.status,
  coalesce(nullif(btrim(u.real_name),''),d.name) as real_name,${profileIdentity}`;
const personalInfo =
  "d.health_note,d.emergency_contact_name,d.emergency_contact_phone,d.birth_date";
const studentJoin =
  ` from students d join users u on u.id=d.user_id ${lineIdentityJoin} where d.id=$1`;
const canSeeNotes = (roles: readonly string[]) =>
  roles.includes("ADMIN") || roles.includes("OPS_ADMIN");

// Only called with fields from the strict, table-specific schemas below.
async function updatePerson(
  s: Sql,
  table: string,
  ref: string,
  fields: Record<string, unknown>,
) {
  const keys = Object.keys(fields);
  if (!keys.length)
    return s.one("select * from " + table + " where id=$1", ref);
  const set = keys.map((k, i) => k + "=$" + (i + 2)).join(",");
  return s.one(
    "update " + table + " set " + set + " where id=$1 returning *",
    ref,
    ...keys.map((k) => fields[k]),
  );
}

function profiles(route: Route) {
  for (const table of ["teachers", "students"]) {
    const base = "/admin/" + table;
    const shape = z.strictObject({
      name: str,
      nickname: z.string().trim().max(60).optional(),
      phone: contact,
      ...(table === "teachers"
        ? { specialties: note.optional() }
        : {
            ...selfFields.shape,
            member_no: str.nullable().optional(),
            admin_note: note.optional(),
            tags: z.array(str).max(100).optional(),
          }),
    });
    route("GET", base, "ADMIN", empty, ({ s, u }) => {
      const fields =
        table === "students" && !canSeeNotes(u.roles)
          ? "a.id,a.user_id,a.name,a.member_no,a.created_at"
          : "a.*";
      return s.rows(`select ${fields},u.email,u.phone,u.status,
        coalesce(nullif(btrim(u.real_name),''),a.name) as real_name,${profileIdentity},
        array(select r.code from user_roles ur join roles r on r.id=ur.role_id where ur.user_id=u.id order by r.code) roles
        from ${table} a join users u on a.user_id=u.id ${lineIdentityJoin} where u.status<>'ARCHIVED'`);
    });
    route(
      "POST",
      base,
      "ADMIN",
      shape.extend({ email: z.email().toLowerCase() }),
      async ({ s }, { email, phone, nickname, ...fields }) => {
        const u = await s.insert("users", {
          email,
          phone: phone || null,
          nickname,
          status: "PENDING_CLAIM",
        });
        await s.rows(
          "insert into user_roles(user_id,role_id) select $1,id from roles where code=$2",
          u.id,
          table === "teachers" ? "TEACHER" : "STUDENT",
        );
        return s.insert(table, { user_id: u.id, ...fields });
      },
    );
    route(
      "PATCH",
      base + "/:id",
      "ADMIN",
      shape.partial(),
      async ({ s, ref }, { phone, nickname, ...fields }) => {
        // Account edits also lock the user before updating the profile and its name trigger.
        const { user_id } = await s.one(
          `select a.user_id from ${table} a join users u on a.user_id=u.id
           where a.id=$1 for update of u`,
          ref,
        );
        const a = await updatePerson(s, table, ref, fields);
        if (phone !== undefined || nickname !== undefined)
          await updatePerson(s, "users", user_id, {
            ...(phone === undefined ? {} : { phone: phone || null }),
            ...(nickname === undefined ? {} : { nickname }),
          });
        return a;
      },
    );
  }
  teacherSelfScheduling(route);
  const me = "select " + studentInfo + "," + personalInfo + studentJoin;
  route("GET", "/me/profile", "STUDENT", empty, ({ s, u }) =>
    s.one(me, u.student_id),
  );
  route("PATCH", "/me/profile", "STUDENT", selfFields, async ({ s, u }, b) => {
    await updatePerson(s, "students", u.student_id!, b);
    return s.one(me, u.student_id);
  });
  route(
    "POST",
    "/admin/students/:id/dependents",
    "ADMIN",
    z.strictObject({
      name: str,
      relationship: note.optional(),
      notes: note.optional(),
    }),
    ({ s, ref }, b) =>
      s.insert("student_dependents", { student_id: ref, ...b }),
  );
  route("DELETE", "/admin/dependents/:id", "ADMIN", empty, ({ s, ref }) =>
    s.one("delete from student_dependents where id=$1 returning id", ref),
  );
  route(
    "GET",
    "/admin/students/:id/profile",
    "ADMIN",
    empty,
    async ({ s, u, ref }) => {
      const finance = canSeeFinance(u.roles),
        notes = canSeeNotes(u.roles);
      const student = await s.one(
        "select " +
          studentInfo +
          ",d.user_id" +
          (notes ? "," + personalInfo + ",d.admin_note,d.tags" : "") +
          studentJoin,
        ref,
      );
      const dependents = await s.rows(
        "select id,name,relationship" +
          (notes ? ",notes" : "") +
          " from student_dependents where student_id=$1 order by created_at",
        ref,
      );
      const cards = await s.rows(
        `select id,plan_snapshot->>'name' plan_name,status,original_points,balance_points,reserved_points,valid_from,expires_at
    ${finance ? ",paid_amount_minor,available_value_minor,reserved_value_minor" : ""} from student_cards where student_id=$1 order by created_at desc`,
        ref,
      );
      const points_summary = cards.reduce(
        (sum, x) => ({
          balance_points: sum.balance_points + BigInt(x.balance_points),
          reserved_points: sum.reserved_points + BigInt(x.reserved_points),
        }),
        { balance_points: 0n, reserved_points: 0n },
      );
      const bookings = await s.rows(
        `select b.id,b.session_id,b.status,b.starts_at,b.ends_at,b.points_charged,t.name teacher_name,c.name course_name
    ${finance ? ",b.value_charged_minor" : ""} from bookings b join class_sessions a on a.id=b.session_id join courses c on c.id=a.course_id
    join teachers t on t.id=a.actual_teacher_id where b.student_id=$1 and b.status<>'VOIDED' order by b.starts_at desc limit 50`,
        ref,
      );
      const orders = await s.rows(
        `select o.id,o.status,o.created_at,i.plan_snapshot->>'name' plan_name
    ${finance ? ",o.total_minor,o.discount_minor,o.needs_refund_review" : ""} from orders o join order_items i on i.order_id=o.id where o.student_id=$1 order by o.created_at desc limit 30`,
        ref,
      );
      const cohort_enrollments = await s.rows(
        `select ce.id,ce.cohort_id,co.name cohort_name,ce.status,ce.points_charged,ce.created_at
    from cohort_enrollments ce join cohorts co on co.id=ce.cohort_id where ce.student_id=$1 order by ce.created_at desc`,
        ref,
      );
      const waiver = await s.one(
        `select current.version as current_version,
          coalesce(latest.version=current.version,false) as signed,
          latest.version as signed_version, latest.agreed_at
         from (select 1) base
         left join waiver_templates current on current.active
         left join lateral (
           select version, agreed_at from student_waivers where student_id=$1
           order by agreed_at desc, version desc limit 1
         ) latest on true`,
        ref,
      );
      return {
        student,
        line_linked: student.line_linked,
        dependents,
        cards,
        points_summary,
        bookings,
        orders,
        cohort_enrollments,
        waiver,
      };
    },
  );
}

function teacherSelfScheduling(route: Route) {
  const availability = "/teachers/me/availability";
  const timeOffs = "/teachers/me/time-offs";

  route("GET", availability, "TEACHER", empty, ({ s, u }) =>
    s.rows(
      "select * from teacher_availability where teacher_id=$1 and active order by weekday,start_minute,created_at",
      u.teacher_id,
    ),
  );
  route(
    "POST",
    availability,
    "TEACHER",
    z.strictObject({
      weekday: z.int().min(0).max(6),
      start_minute: z.int().min(0).max(1439),
      end_minute: z.int().min(1).max(1440),
    }).refine((b) => b.end_minute > b.start_minute),
    async ({ s, u }, b) => {
      const teacherId = u.teacher_id!;
      await lockTeacher(s, teacherId);
      ensure(
        !(await s.maybe(
          `select id from teacher_availability where teacher_id=$1 and weekday=$2 and active
            and start_minute<$4 and end_minute>$3 limit 1`,
          teacherId, b.weekday, b.start_minute, b.end_minute,
        )),
        "OVERLAPPING_AVAILABILITY",
      );
      return s.insert("teacher_availability", { teacher_id: teacherId, ...b, active: true });
    },
  );

  route("GET", timeOffs, "TEACHER", empty, ({ s, u }) =>
    s.rows(
      "select * from teacher_time_offs where teacher_id=$1 and active order by starts_at desc,created_at desc",
      u.teacher_id,
    ),
  );
  route(
    "POST",
    timeOffs,
    "TEACHER",
    z.strictObject({ starts_at: time, ends_at: time, reason: str })
      .refine((b) => Date.parse(b.ends_at) > Date.parse(b.starts_at)),
    async ({ s, u }, b) => {
      const teacherId = u.teacher_id!;
      await lockTeacher(s, teacherId);
      const conflict = await s.maybe(
        `select id from class_sessions where actual_teacher_id=$1 and status<>'CANCELLED'
          and tstzrange(starts_at,ends_at,'[)') && tstzrange($2,$3,'[)') limit 1`,
        teacherId, b.starts_at, b.ends_at,
      );
      if (conflict) {
        const code = "SESSION_CONFLICT_REASSIGN_FIRST";
        throw Object.assign(new Failure(409, "CONFLICT", code), { code });
      }
      return s.insert("teacher_time_offs", { teacher_id: teacherId, ...b, active: true });
    },
  );

  for (const [path, table] of [
    [availability, "teacher_availability"],
    [timeOffs, "teacher_time_offs"],
  ]) {
    route("DELETE", path + "/:id", "TEACHER", empty, async ({ s, u, ref }) => {
      const teacherId = u.teacher_id!;
      await lockTeacher(s, teacherId);
      return s.one(
        `update ${table} set active=false where id=$1 and teacher_id=$2 and active returning id`,
        ref, teacherId,
      );
    });
  }
}
async function dashboard(s: Sql, finance: boolean) {
  const action_items = await s.one(`select
    (select count(*)::int from orders where status='PENDING_REVIEW') pending_review_orders,
    (select count(*)::int from bank_statement_entries where status='UNMATCHED') unmatched_bank_entries,
    (select count(*)::int from refund_requests where status='APPROVED') pending_refunds_count,
    ${finance ? "(select coalesce(sum(amount_minor),0) from refund_requests where status='APPROVED') pending_refunds_minor," : ""}
    (select count(*)::int from orders where needs_refund_review and status='PENDING_REVIEW') needs_refund_review_orders,
    (select count(*)::int from (${underMinimum}) m) under_min_cohorts,
    (select count(*)::int from class_sessions where status='PUBLISHED' and ends_at<=now()) overdue_uncompleted_sessions,
    (select count(*)::int from claim_requests cr join users u on u.id=cr.user_id where u.status='PENDING_CLAIM') pending_claims,
    (select count(*)::int from notification_outbox where status='FAILED') failed_notifications`);
  const expiring_cards_7d =
    await s.rows(`select x.id,x.student_id,d.name student_name,u.email,u.phone,x.balance_points,x.expires_at
   from student_cards x join students d on d.id=x.student_id join users u on u.id=d.user_id
   where x.status='ACTIVE' and x.balance_points>0 and x.expires_at>now() and x.expires_at<=now()+interval '7 days'
   order by x.expires_at,x.id limit 30`);
  const kpis =
    await s.one(`with dates as (select (now() at time zone 'Asia/Taipei')::date today),
   bounds as (select today,date_trunc('month',today::timestamp)::date m from dates),
   sessions as (select a.id,a.capacity,a.booked_count,(a.starts_at at time zone 'Asia/Taipei')::date=today is_today
     from class_sessions a,bounds where a.status<>'CANCELLED' and a.starts_at>=m::timestamp at time zone 'Asia/Taipei'
       and a.starts_at<(m+interval '1 month') at time zone 'Asia/Taipei'),
   attendance as (select b.status from bookings b join sessions a on a.id=b.session_id)
   select count(*) filter(where is_today)::int today_sessions,
     coalesce(sum(booked_count) filter(where is_today),0)::int today_booked,
     coalesce(sum(capacity) filter(where is_today),0)::int today_capacity,
     count(*)::int month_sessions,coalesce(sum(booked_count),0)::int month_booked,coalesce(sum(capacity),0)::int month_capacity,
     (select count(*)::int from attendance where status='ATTENDED') month_attended,
     (select count(*)::int from attendance where status='NO_SHOW') month_no_show
     ${
       finance
         ? `,(select coalesce(sum(amount_minor),0) from payments,bounds where
         created_at>=m::timestamp at time zone 'Asia/Taipei' and created_at<(m+interval '1 month') at time zone 'Asia/Taipei') month_cash_in_minor,
       (select coalesce(sum(credit_minor-debit_minor),0) from journal_entries e join journal_lines l on e.id=l.entry_id,bounds
         where l.account='REVENUE' and e.posting_date>=m and e.posting_date<m+interval '1 month') month_recognized_revenue_minor`
         : ""
     }
   from sessions`);
  return { action_items, expiring_cards_7d, kpis };
}

export function catalog(route: Route) {
  profiles(route);
  route("GET", "/admin/dashboard/summary", "ADMIN", empty, ({ s, u }) =>
    dashboard(s, canSeeFinance(u.roles)),
  );
  route("GET", "/public/sessions", "PUBLIC", empty, ({ s }) =>
    s.rows(`select a.id,a.starts_at,a.ends_at,a.capacity,a.booked_count,a.session_kind,a.cohort_id,
   a.booking_open_mode,a.booking_open_days_before,a.booking_open_minute,a.booking_open_at,a.booking_close_minutes_before,a.booking_close_at,
   a.pricing_mode,a.special_title,a.special_description,a.guest_teacher_name,a.direct_price_minor,a.early_bird_price_minor,a.early_bird_until,
   c.type,${sessionDetails}${upcoming}`),
  );
  route("GET", "/public/card-plans", "PUBLIC", empty, ({ s }) =>
    s.rows(
      planSelect(`id,name,plan_kind,price_minor,grant_points,category,activation_mode,
        valid_days,valid_months,activation_days,fixed_from,fixed_until,first_time_only,
        sale_starts_at,sale_ends_at,max_sales,per_student_max_sales`) +
        ` where ${onSale} order by created_at`,
    ),
  );
  route("GET", "/public/teachers", "PUBLIC", empty, ({ s }) =>
    s.rows(
      `select a.id,a.name,u.nickname,a.specialties,${avatarProjection}
       from teachers a join users u on u.id=a.user_id ${lineIdentityJoin}
       where a.active order by a.name,a.id`,
    ),
  );

  const resources: [string, string, z.ZodObject, boolean][] = [
    [
      "courses",
      "courses",
      z.strictObject({
        ...cancellation,
        ...bookingWindow,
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
        first_time_only: z.boolean().optional(),
        sale_starts_at: time.nullable().optional(),
        sale_ends_at: time.nullable().optional(),
        max_sales: z.int().min(1).max(1000000).nullable().optional(),
        per_student_max_sales: z.int().min(1).max(10000).nullable().optional(),
        active: z.boolean().optional(),
      }).refine(
        (b) =>
          !b.sale_starts_at ||
          !b.sale_ends_at ||
          Date.parse(b.sale_ends_at) > Date.parse(b.sale_starts_at),
        { path: ["sale_ends_at"] },
      ),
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
      ? "select a.*," + sessionDetails
      : path === "price-rules"
        ? "select a.*,t.name teacher_name,c.name course_name from course_price_rules a join teachers t on t.id=a.teacher_id join courses c on c.id=a.course_id"
        : path === "availability" || path === "time-offs"
          ? "select a.*,t.name teacher_name from " +
            table +
            " a join teachers t on t.id=a.teacher_id"
          : path === "card-plans"
            ? planSelect("a.*")
            : "select a.* from " + table + " a";
    const adminSelect =
      path === "card-plans"
        ? planSelect(`a.*, case
            when not a.active then 'INACTIVE'
            when a.sale_starts_at > clock_timestamp() then 'SCHEDULED'
            when a.sale_ends_at <= clock_timestamp() then 'ENDED'
            when a.max_sales is not null and sales.sold_count >= a.max_sales then 'SOLD_OUT'
            else 'ON_SALE'
          end sale_status`) + " where a.plan_kind='GENERAL'"
        : select;
    route("GET", base, "ADMIN", empty, async ({ s }) =>
      s.rows(adminSelect + " order by a.created_at"),
    );
    if (pub) {
      const filter = sessions
        ? "a.status='PUBLISHED' and a.starts_at>now() and c.active"
        : path === "card-plans"
          ? onSale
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
        sessions && method === "PATCH"
          ? session.partial().extend({ cancel_hours: z.int().min(0).max(720).optional() })
          : shape,
        async (c, input) => {
          const { s, ref } = c,
            b: Record<string, any> = { ...input };
          if (ref) {
            const old = await s.one(
              "select * from " + table + " where id=$1 for update",
              ref,
            );
            c.before = old;
            if (path === "card-plans") {
              ensure(old.plan_kind === "GENERAL", "INTERNAL_PLAN");
              b.first_time_only ??= old.first_time_only;
              b.active ??= old.active;
            }
            if (sessions) {
              ensure(old.session_kind === "REGULAR", "USE_SPECIALIZED_EDITOR");
              const partialEdit =
                input.course_id === undefined ||
                input.starts_at === undefined ||
                input.ends_at === undefined;
              const windowKeys = new Set([
                "booking_open_mode",
                "booking_open_days_before",
                "booking_open_minute",
                "booking_open_at",
                "booking_close_minutes_before",
              ]);
              for (const key of Object.keys(session.shape)) {
                if (!partialEdit && windowKeys.has(key)) continue;
                if (b[key] === undefined)
                  b[key] = old[key] instanceof Date ? old[key].toISOString() : old[key];
              }
              if (b.scheduled_teacher_id === old.scheduled_teacher_id)
                b.actual_teacher_id = old.actual_teacher_id;
            }
            if (path === "courses")
              for (const key of templateKeys)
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
          if (path === "courses") normalizeWindow(b, false);
          if (sessions) {
            const co = await s.one(
              "select * from courses where id=$1 and active",
              b.course_id,
            );
            // Materialize defaults on save. PostgreSQL derives the Taipei deadline.
            for (const key of templateKeys)
              if (b[key] === undefined) b[key] = co[key];
            normalizeWindow(b, true);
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
            b.actual_teacher_id ??= b.scheduled_teacher_id;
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
  route("GET", "/teachers/me/schedule", "TEACHER", empty, async ({ s, u }) =>
    s.rows(
      "select a.*,c.name,r.name room_name from class_sessions a join courses c on c.id=a.course_id left join rooms r on r.id=a.room_id where a.actual_teacher_id=$1 or a.scheduled_teacher_id=$1 order by a.starts_at",
      u.teacher_id,
    ),
  );
}
