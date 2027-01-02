import { empty, ensure, id, owned, z, type Route, type Sql } from "./core.ts";
import { avatarProjection, lineIdentityJoin } from "./bookings.ts";
import { enqueueNotification } from "./line.ts";

const eligible = `t.active and u.status='ACTIVE' and t.id<>a.actual_teacher_id
  and (not exists(select from teacher_courses where course_id=a.course_id)
    or exists(select from teacher_courses where course_id=a.course_id and teacher_id=t.id))
  and not exists(select from class_sessions x where x.actual_teacher_id=t.id and x.status<>'CANCELLED'
    and tstzrange(x.starts_at,x.ends_at,'[)') && tstzrange(a.starts_at,a.ends_at,'[)'))
  and not exists(select from teacher_time_offs f where f.teacher_id=t.id and f.active
    and tstzrange(f.starts_at,f.ends_at,'[)') && tstzrange(a.starts_at,a.ends_at,'[)'))`;

async function session(s: Sql, sessionId: string, lock: boolean) {
  const a = await s.one(
    "select * from class_sessions where id=$1" + (lock ? " for update" : ""),
    sessionId,
  );
  ensure(a.status === "PUBLISHED" && a.starts_at > new Date());
  return a;
}

async function checkTarget(s: Sql, sessionId: string, target: string) {
  // Take the same teacher lock used by scheduling, then read conflicts in a fresh snapshot.
  ensure(
    await s.maybe("select from teachers where id=$1 for update", target),
    "TEACHER_CONFLICT",
  );
  const teacher = await s.maybe(
    `select t.user_id from class_sessions a cross join teachers t join users u on u.id=t.user_id
     where a.id=$1 and t.id=$2 and ${eligible} for share of u`,
    sessionId,
    target,
  );
  ensure(teacher, "TEACHER_CONFLICT");
  return teacher.user_id;
}

const list = `select q.*, c.name course_name, r.name room_name,
  a.starts_at session_starts_at,a.ends_at session_ends_at,
  orig.name requester_teacher_name,ou.nickname requester_teacher_nickname,
  proposed.name proposed_teacher_name,pu.nickname proposed_teacher_nickname,
  assigned.name assigned_teacher_name,au.nickname assigned_teacher_nickname
  from substitute_requests q join class_sessions a on a.id=q.session_id
  join courses c on c.id=a.course_id left join rooms r on r.id=a.room_id
  join teachers orig on orig.id=q.requester_teacher_id join users ou on ou.id=orig.user_id
  left join teachers proposed on proposed.id=q.proposed_teacher_id left join users pu on pu.id=proposed.user_id
  left join teachers assigned on assigned.id=q.assigned_teacher_id left join users au on au.id=assigned.user_id`;
const order = " order by (q.status='PENDING') desc,q.created_at desc,q.id";
const mine = "/teachers/me/substitute-requests";
const admin = "/admin/substitute-requests";

export function substitutes(route: Route) {
  route(
    "GET",
    "/teachers/me/sessions/:id/substitute-candidates",
    "TEACHER",
    empty,
    async ({ s, u, ref }) => {
      const a = await session(s, ref, false);
      owned(a.actual_teacher_id === u.teacher_id);
      return s.rows(
        `select t.id,t.name,u.nickname,${avatarProjection},t.specialties
      from class_sessions a cross join teachers t join users u on u.id=t.user_id ${lineIdentityJoin}
      where a.id=$1 and a.actual_teacher_id=$2 and ${eligible} order by t.name,t.id`,
        ref,
        u.teacher_id,
      );
    },
  );

  route(
    "POST",
    mine,
    "TEACHER",
    z.strictObject({
      session_id: id,
      proposed_teacher_id: id.nullable().optional(),
      reason: z.string().trim().min(1).max(500),
    }),
    async ({ s, u }, b) => {
      const a = await session(s, b.session_id, true);
      owned(a.actual_teacher_id === u.teacher_id);
      ensure(
        !(await s.maybe(
          "select from substitute_requests where session_id=$1 and status='PENDING'",
          a.id,
        )),
        "SUBSTITUTE_REQUEST_EXISTS",
      );
      if (b.proposed_teacher_id)
        await checkTarget(s, a.id, b.proposed_teacher_id);
      return s.insert("substitute_requests", {
        ...b,
        requester_teacher_id: u.teacher_id,
        status: "PENDING",
      });
    },
  );

  route("GET", mine, "TEACHER", empty, ({ s, u }) =>
    s.rows(
      list +
        " where q.requester_teacher_id=$1 or q.proposed_teacher_id=$1" +
        order,
      u.teacher_id,
    ),
  );
  route("DELETE", mine + "/:id", "TEACHER", empty, ({ s, u, ref }) =>
    s.one(
      "update substitute_requests set status='CANCELLED' where id=$1 and requester_teacher_id=$2 and status='PENDING' returning *",
      ref,
      u.teacher_id,
    ),
  );
  route(
    "GET",
    admin,
    "ADMIN",
    z.strictObject({
      status: z
        .enum(["PENDING", "APPROVED", "REJECTED", "CANCELLED"])
        .optional(),
    }),
    ({ s }, b) =>
      s.rows(
        list + " where ($1::text is null or q.status=$1)" + order,
        b.status ?? null,
      ),
  );

  route(
    "POST",
    admin + "/:id/review",
    "ADMIN",
    z.strictObject({
      decision: z.enum(["APPROVE", "REJECT"]),
      assigned_teacher_id: id.optional(),
      review_note: z.string().trim().max(500).optional(),
    }),
    async (c, b) => {
      const { s, u, ref } = c;
      const req = await s.one(
        "select * from substitute_requests where id=$1 for update",
        ref,
      );
      ensure(req.status === "PENDING");
      c.before = req;
      const a = await session(s, req.session_id, true);
      const approve = b.decision === "APPROVE";
      const target = approve
        ? (b.assigned_teacher_id ?? req.proposed_teacher_id)
        : null;
      const orig = await s.one(
        "select user_id from teachers where id=$1",
        req.requester_teacher_id,
      );
      const recipients = [orig.user_id];
      if (approve) {
        ensure(
          target && a.actual_teacher_id === req.requester_teacher_id,
          "TEACHER_CONFLICT",
        );
        recipients.push(await checkTarget(s, a.id, target));
        ensure(
          !(await s.maybe(
            "select from attendance_records ar join bookings b on b.id=ar.booking_id where b.session_id=$1",
            a.id,
          )),
          "SESSION_HAS_ATTENDANCE",
        );
        await s.rows(
          "update class_sessions set actual_teacher_id=$2 where id=$1",
          a.id,
          target,
        );
      }
      const updated = await s.one(
        `update substitute_requests set status=$2,assigned_teacher_id=$3,
      reviewer_id=$4,review_note=$5,reviewed_at=clock_timestamp() where id=$1 returning *`,
        ref,
        approve ? "APPROVED" : "REJECTED",
        target,
        u.id,
        b.review_note ?? "",
      );
      const course = await s.one(
        "select name from courses where id=$1",
        a.course_id,
      );
      const when = a.starts_at.toLocaleString("zh-TW", {
        timeZone: "Asia/Taipei",
      });
      for (const user_id of recipients)
        await enqueueNotification(s, {
          user_id,
          event_type: "SUBSTITUTE_" + updated.status,
          dedupe_key: "substitute:" + ref + ":" + user_id,
          title: approve ? "代課申請已核准" : "代課申請未通過",
          body:
            when +
            " " +
            course.name +
            "：" +
            (user_id !== orig.user_id
              ? "請您接班授課。"
              : approve
                ? "已安排代課。"
                : "請依原課表授課。"),
          meta: { session_id: a.id, request_id: ref },
        });
      return updated;
    },
  );
}
