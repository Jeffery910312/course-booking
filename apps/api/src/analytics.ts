import {
  canSeeFinance,
  date,
  empty,
  fail,
  owned,
  z,
  type Route,
  type Sql,
} from "./core.ts";

const range = z.strictObject({ from: date.optional(), to: date.optional() });

async function resolveRange(s: Sql, query: z.infer<typeof range>) {
  const row = await s.one(
    `with local_day as (select (now() at time zone 'Asia/Taipei')::date today)
     select today taipei_today, coalesce($1::date,today-29) as "from", coalesce($2::date,today) as "to",
            coalesce($2::date,today) - coalesce($1::date,today-29) + 1 as days
     from local_day`,
    query.from ?? null,
    query.to ?? null,
  );
  if (row.days < 1 || row.days > 366) fail("INVALID", 400);
  return { from: row.from, to: row.to, taipei_today: row.taipei_today };
}

// PostgreSQL div truncates to whole basis points, including repeating fractions.
const seats = `
  coalesce(sum(a.capacity),0)::int total_capacity,
  coalesce(sum(a.booked_count),0)::int total_booked,
  coalesce(div(sum(a.booked_count)::numeric * 10000,nullif(sum(a.capacity),0)),0)::int fill_rate_bps`;
const attendance = `
  coalesce(sum(attended),0)::int total_attended,
  coalesce(sum(no_show),0)::int total_no_show,
  coalesce(div(sum(attended)::numeric * 10000,nullif(sum(attended + no_show),0)),0)::int attendance_rate_bps`;

// These totals follow posting and receipt dates. Course revenue follows the service date.
const financeSummary = `,
  (select coalesce(sum(l.credit_minor-l.debit_minor),0)::text
   from journal_entries e join journal_lines l on l.entry_id=e.id
   where l.account='REVENUE' and e.posting_date between $1::date and $2::date) recognized_revenue_minor,
  (select coalesce(sum(p.amount_minor),0)::text from payments p
   where p.created_at>=bounds.lo and p.created_at<bounds.hi) cash_in_minor`;

async function sessionReport(
  s: Sql,
  from: string,
  to: string,
  finance: boolean,
) {
  // Keep one row per session before summing capacity, even for classes with no bookings.
  return s.one(
    `
    with bounds as (
      select $1::date::timestamp at time zone 'Asia/Taipei' lo,
             ($2::date+1)::timestamp at time zone 'Asia/Taipei' hi
    ), scheduled as (
      select a.id,a.course_id,a.actual_teacher_id,a.status,a.capacity,a.booked_count,
             a.starts_at at time zone 'Asia/Taipei' local_start
      from class_sessions a cross join bounds
      where a.status<>'CANCELLED' and a.starts_at>=bounds.lo and a.starts_at<bounds.hi
    ), roster as (
      select b.session_id,b.student_id,b.status${finance ? ",b.value_charged_minor" : ""}
      from bookings b join scheduled a on a.id=b.session_id
      where b.status in ('CONFIRMED','ATTENDED','NO_SHOW','LATE_CANCEL')
    ), per_session as (
      select session_id,
             count(*) filter(where status='ATTENDED')::int attended,
             count(*) filter(where status='NO_SHOW')::int no_show
             ${finance ? ",sum(value_charged_minor) filter(where status in ('ATTENDED','NO_SHOW','LATE_CANCEL')) settled_minor" : ""}
      from roster group by session_id
    ), sessions as (
      select a.*,r.attended,r.no_show${finance ? ",r.settled_minor" : ""},
             extract(dow from local_start)::int weekday,
             case when local_start::time < time '12:00' then 'MORNING'
                  when local_start::time < time '18:00' then 'AFTERNOON'
                  else 'EVENING' end slot
      from scheduled a left join per_session r on r.session_id=a.id
    ), totals as (
      select count(*)::int total_sessions, count(*) filter(where status='COMPLETED')::int completed_sessions,
             ${seats}, ${attendance},
             (select count(distinct student_id)::int from roster where status in ('CONFIRMED','ATTENDED')) active_students_count
      from sessions a
    ), summary as (
      select totals.*,
             (select count(*)::int from students d where d.created_at>=bounds.lo and d.created_at<bounds.hi) new_students_count
             ${finance ? financeSummary : ""}
      from totals cross join bounds
    ), popular as (
      select c.id course_id,c.name course_name,c.category,c.type course_type,
             count(*)::int session_count,${seats},coalesce(sum(attended),0)::int total_attended
             ${finance ? ",coalesce(sum(settled_minor),0)::text recognized_revenue_minor" : ""}
      from sessions a join courses c on c.id=a.course_id
      group by c.id
      order by total_booked desc, session_count desc, course_name, c.id
      limit 20
    ), instructors as (
      select t.id teacher_id,t.name teacher_name,count(*)::int session_count,
             count(*) filter(where a.status='COMPLETED')::int completed_count,
             ${seats}, ${attendance}
      from sessions a join teachers t on t.id=a.actual_teacher_id
      group by t.id
    ), heatmap as (
      select d.weekday,h.slot,count(a.id)::int session_count,${seats}
      from generate_series(0,6) d(weekday)
      cross join unnest(array['MORNING','AFTERNOON','EVENING']) with ordinality h(slot,position)
      left join sessions a on a.weekday=d.weekday and a.slot=h.slot
      group by d.weekday,h.slot,h.position
      order by d.weekday,h.position
    )
    select row_to_json(summary) summary,
           (select coalesce(json_agg(p order by total_booked desc,session_count desc,course_name,course_id),'[]') from popular p) top_courses,
           (select coalesce(json_agg(t order by total_booked desc,session_count desc,teacher_name,teacher_id),'[]') from instructors t) teacher_performance,
           (select json_agg(h) from heatmap h) weekday_heatmap
    from summary`,
    from,
    to,
  );
}

// Churn is a current action list even when the report window is historical.
async function churnRisk(s: Sql, finance: boolean) {
  return s.rows(`
    with cards as (
      select student_id,sum(balance_points)::text balance_points,
             min(expires_at) nearest_expiry,min(purchased_at) first_purchase
             ${finance ? ",sum(available_value_minor)::text available_value_minor" : ""}
      from student_cards
      where status='ACTIVE' and balance_points>0 and expires_at>now()
      group by student_id
    ), visits as (
      select b.student_id,max(a.starts_at) filter(where b.status='ATTENDED') last_attended_at,
             bool_or(b.status='CONFIRMED' and a.starts_at>now()) upcoming
      from bookings b join class_sessions a on a.id=b.session_id
      where b.status in ('ATTENDED','CONFIRMED') and a.status<>'CANCELLED'
      group by b.student_id
    ), candidates as (
      select d.id student_id,d.name student_name,d.member_no,u.email,u.phone,
             c.balance_points,c.nearest_expiry,v.last_attended_at,
             (now() at time zone 'Asia/Taipei')::date -
             (coalesce(v.last_attended_at,c.first_purchase) at time zone 'Asia/Taipei')::date days_since_last_visit
             ${finance ? ",c.available_value_minor" : ""}
      from cards c join students d on d.id=c.student_id join users u on u.id=d.user_id
      left join visits v on v.student_id=d.id
      where u.status='ACTIVE' and v.upcoming is not true
    )
    select * from candidates
    where days_since_last_visit>=case when last_attended_at is null then 14 else 30 end
    order by nearest_expiry asc nulls last,days_since_last_visit desc,student_id
    limit 100`);
}

async function studentStats(s: Sql, studentId: string) {
  return s.one(
    `
    with calendar as (
      select date_trunc('month',now() at time zone 'Asia/Taipei') month_start,
             date_trunc('week',now() at time zone 'Asia/Taipei')::date monday
    ), lessons as (
      select b.status,a.course_id,a.actual_teacher_id,a.starts_at,
             a.starts_at at time zone 'Asia/Taipei' local_start
      from bookings b join class_sessions a on a.id=b.session_id
      where b.student_id=$1 and b.status in ('ATTENDED','NO_SHOW','CONFIRMED') and a.status<>'CANCELLED'
    ), attended as (
      select course_id,actual_teacher_id,date_trunc('month',local_start) month_start,
             date_trunc('week',local_start)::date week_start
      from lessons where status='ATTENDED'
    ), weeks as (
      select week_start,max(week_start) over () latest,
             row_number() over(order by week_start desc)-1 week_index
      from (select distinct week_start from attended) w
    ), history as (
      select m.month_start,count(a.course_id)::int attended_count
      from calendar c cross join lateral generate_series(c.month_start-interval '5 months',c.month_start,interval '1 month') m(month_start)
      left join attended a on a.month_start=m.month_start
      group by m.month_start
    ), favorite_course as (
      select c.id,c.name,count(*)::int attended_count from attended a join courses c on c.id=a.course_id
      group by c.id order by attended_count desc,c.name,c.id limit 1
    ), favorite_teacher as (
      select t.id,t.name,count(*)::int attended_count from attended a join teachers t on t.id=a.actual_teacher_id
      group by t.id order by attended_count desc,t.name,t.id limit 1
    )
    select (select count(*)::int from attended) total_attended,
           (select attended_count from history h where h.month_start=c.month_start) month_attended,
           (select count(*)::int from lessons where status='CONFIRMED' and starts_at>now()) upcoming_count,
           (select count(*)::int from lessons where status='NO_SHOW') total_no_show,
           -- A missing Monday creates a permanent gap between the rank and the distance.
           (select count(*)::int from weeks where latest between c.monday-7 and c.monday
              and latest-week_start=week_index*7) active_streak_weeks,
           (select row_to_json(f) from favorite_course f) favorite_course,
           (select row_to_json(f) from favorite_teacher f) favorite_teacher,
           (select json_agg(json_build_object('month',to_char(month_start,'YYYY-MM'),
                     'attended_count',attended_count) order by month_start) from history) monthly_history
    from calendar c`,
    studentId,
  );
}

export function analytics(route: Route) {
  route(
    "GET",
    "/admin/analytics/overview",
    "ADMIN",
    range,
    async ({ s, u }, query) => {
      const dates = await resolveRange(s, query);
      const finance = canSeeFinance(u.roles);
      const report = await sessionReport(s, dates.from, dates.to, finance);
      return {
        ...dates,
        ...report,
        churn_risk_students: await churnRisk(s, finance),
      };
    },
  );
  route("GET", "/me/stats", "STUDENT", empty, ({ s, u }) => {
    owned(!!u.student_id);
    return studentStats(s, u.student_id!);
  });
}
