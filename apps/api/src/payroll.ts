import {
  z,
  id,
  str,
  pos,
  signed,
  money,
  date,
  empty,
  ensure,
  owned,
  journal,
  type Sql,
  type Ctx,
  type Route,
} from "./core.ts";
const rule = z.strictObject({
  teacher_id: id,
  course_id: id.optional(),
  category: str.optional(),
  rule_type: z.enum([
    "BASE_SALARY",
    "PER_SESSION",
    "HOURLY",
    "ATTENDANCE_TIER",
    "BASE_PLUS_HEAD",
    "PER_POINT",
    "REVENUE_SHARE",
  ]),
  rate_minor: money.default("0"),
  extra_minor: money.default("0"),
  threshold: z.int().nonnegative().default(0),
  share_bps: z.int().min(0).max(10000).default(0),
  pay_no_show: z.boolean().default(false),
  tiers: z
    .array(
      z.strictObject({
        min_people: z.int().nonnegative(),
        amount_minor: money,
      }),
    )
    .default([]),
});
const day = "(a.starts_at at time zone 'Asia/Taipei')::date";
const period = day + ">=r.period_start and " + day + "<r.period_end";
export async function snapshot(c: Ctx, a: any, bs: any[]) {
  const { s } = c;
  await s.rows("select pg_advisory_xact_lock(7162)");
  ensure(
    !(await s.maybe(
      "select from payroll_runs r,class_sessions a where a.id=$1 and " +
        period +
        " and r.status<>'DRAFT'",
      a.id,
    )),
    "PAYROLL_LOCKED",
  );
  const teacher_id = a.actual_teacher_id;
  const rule = await s.one(
    `select r.* from teacher_pay_rules r join courses k on k.id=$2 where r.teacher_id=$1 and r.active and r.rule_type<>'BASE_SALARY' and (r.course_id is null or r.course_id=$2) and (r.category is null or r.category=k.category)
 order by r.course_id nulls last,r.category nulls last,r.created_at desc limit 1`,
    teacher_id,
    a.course_id,
  );
  const tiers = await s.rows(
    "select * from teacher_pay_tiers where rule_id=$1 order by min_people desc",
    rule.id,
  );
  const pay = bs.filter((b) => b.attended === "ATTENDED" || rule.pay_no_show);
  const people = pay.length,
    points = pay.reduce<bigint>((n, b) => n + BigInt(b.points_charged), 0n);
  const revenue_minor = pay.reduce<bigint>(
    (n, b) => n + BigInt(b.value_charged_minor),
    0n,
  );
  const minutes = Math.ceil((a.ends_at - a.starts_at) / 60000);
  const rate = BigInt(rule.rate_minor);
  let amt = rate;
  switch (rule.rule_type) {
    case "HOURLY":
      amt = (rate * BigInt(minutes)) / 60n;
      break;
    case "ATTENDANCE_TIER":
      amt = BigInt(
        tiers.find((t) => people >= t.min_people)?.amount_minor ?? 0,
      );
      break;
    case "BASE_PLUS_HEAD":
      amt =
        rate +
        BigInt(Math.max(0, people - rule.threshold)) * BigInt(rule.extra_minor);
      break;
    case "PER_POINT":
      amt = (points * rate) / 100n;
      break;
    case "REVENUE_SHARE":
      amt = (revenue_minor * BigInt(rule.share_bps)) / 10000n;
      break;
  }
  return s.insert("session_pay_snapshots", {
    session_id: a.id,
    teacher_id,
    minutes,
    people,
    points,
    revenue_minor,
    rule_snapshot: {
      ...rule,
      tiers,
      scheduled_teacher_id: a.scheduled_teacher_id,
      course_id: a.course_id,
      attended: bs.filter((b) => b.attended === "ATTENDED").length,
      no_show: bs.filter((b) => b.attended === "NO_SHOW").length,
    },
    amount_minor: people ? amt : 0n,
  });
}
async function draft(s: Sql, ref: string) {
  await s.rows("select pg_advisory_xact_lock(7162)");
  const r = await s.one(
    "select * from payroll_runs where id=$1 and status='DRAFT' for update",
    ref,
  );
  await s.rows("select check_period($1::date)", r.period_start);
  return r;
}
async function sources(s: Sql, run: string) {
  return s.rows(
    `select p.teacher_id,p.id source_id,'SESSION' item_type,p.amount_minor,to_jsonb(p)::text detail from payroll_runs r join class_sessions a on ${period} join session_pay_snapshots p on p.session_id=a.id where r.id=$1
 union all select teacher_id,id,'ADJUSTMENT',amount_minor,to_jsonb(j)::text from payroll_adjustments j where run_id=$1
 union all select teacher_id,id,'BASE',rate_minor,to_jsonb(b)::text from teacher_pay_rules b where active and rule_type='BASE_SALARY' order by 1,2`,
    run,
  );
}
export function payroll(route: Route) {
  const rules = "/admin/pay-rules",
    runs = "/admin/payroll-runs",
    me = "/teachers/me/payroll";
  route("GET", rules, "ADMIN", empty, async ({ s }) =>
    s.rows(
      "select a.*,(select json_agg(t) from teacher_pay_tiers t where t.rule_id=a.id) tiers from teacher_pay_rules a",
    ),
  );
  for (const method of ["POST", "PATCH"] as const)
    route(
      method,
      rules + (method === "PATCH" ? "/:id" : ""),
      "FINANCE",
      rule,
      async (c, b) => {
        const { s, ref } = c,
          { tiers, ...data } = b;
        await s.rows("select pg_advisory_xact_lock(7162)");
        if (ref)
          c.before = await s.one(
            "update teacher_pay_rules set active=false where id=$1 and active returning *",
            ref,
          );
        if (b.rule_type === "BASE_SALARY") ensure(!b.category && !b.course_id);
        if (b.rule_type === "ATTENDANCE_TIER") ensure(tiers.length > 0);
        await s.rows(
          "update teacher_pay_rules set active=false where active and teacher_id=$1 and course_id is not distinct from $2 and category is not distinct from $3 and (rule_type='BASE_SALARY')=$4",
          b.teacher_id,
          b.course_id,
          b.category,
          b.rule_type === "BASE_SALARY",
        );
        const x = await s.insert("teacher_pay_rules", data);
        for (const t of tiers)
          await s.insert("teacher_pay_tiers", { ...t, rule_id: x.id });
        if (x.rule_type === "BASE_SALARY")
          await s.insert("teacher_salary_contracts", {
            teacher_id: x.teacher_id,
            base_minor: x.rate_minor,
            rule_id: x.id,
          });
        return { ...x, tiers };
      },
    );
  route("DELETE", rules + "/:id", "FINANCE", empty, async ({ s, ref }) =>
    s.one(
      "update teacher_pay_rules set active=false where id=$1 and active returning *",
      ref,
    ),
  );
  route(
    "POST",
    runs,
    "FINANCE",
    z.strictObject({ period_start: date, period_end: date }),
    async ({ s }, b) => {
      ensure(
        b.period_start.endsWith("-01") &&
          (await s.maybe(
            "select 1 where $2::date=($1::date+interval '1 month')::date",
            b.period_start,
            b.period_end,
          )),
      );
      return s.insert("payroll_runs", b);
    },
  );
  route("GET", runs, "ADMIN", empty, async ({ s }) =>
    s.rows("select * from payroll_runs order by period_start desc"),
  );
  route("GET", runs + "/:id", "ADMIN", empty, async ({ s, ref }) =>
    s.rows(
      "select st.* from payroll_statements st join payroll_runs r on r.id=st.run_id and r.revision=st.revision where r.id=$1",
      ref,
    ),
  );
  route(
    "POST",
    runs + "/:id/adjustments",
    "FINANCE",
    z.strictObject({ teacher_id: id, amount_minor: signed, reason: str }),
    async ({ s, ref }, b) => {
      await draft(s, ref);
      return s.insert("payroll_adjustments", { run_id: ref, ...b });
    },
  );
  route(
    "POST",
    runs + "/:id/calculate",
    "FINANCE",
    empty,
    async ({ s, ref }) => {
      const r = await draft(s, ref),
        revision = r.revision + 1,
        statements = [];
      const items = await sources(s, ref);
      for (const teacher_id of new Set(items.map((x) => x.teacher_id))) {
        const own = items.filter((i) => i.teacher_id === teacher_id);
        const net_minor = own.reduce((n, i) => n + BigInt(i.amount_minor), 0n);
        const st = await s.insert("payroll_statements", {
          teacher_id,
          run_id: ref,
          revision,
          net_minor,
        });
        for (const { source_id, item_type, amount_minor, detail } of own)
          await s.insert("payroll_items", {
            statement_id: st.id,
            source_id,
            item_type,
            amount_minor,
            detail,
          });
        statements.push(st);
      }
      await s.rows(
        "update payroll_runs set revision=$2 where id=$1",
        ref,
        revision,
      );
      return statements;
    },
  );
  route("POST", runs + "/:id/confirm", "FINANCE", empty, async ({ s, ref }) => {
    const r = await draft(s, ref);
    ensure(
      r.revision && new Date(r.period_end + "T00:00:00+08:00") <= new Date(),
      "PERIOD_PENDING",
    );
    ensure(
      !(await s.maybe(
        "select from class_sessions a,payroll_runs r where r.id=$1 and " +
          period +
          " and a.status='PUBLISHED'",
        ref,
      )),
      "NOT_COMPLETE",
    );
    const items = await sources(s, ref);
    const prior = await s.rows(
      "select t.teacher_id,i.* from payroll_statements t join payroll_items i on i.statement_id=t.id where t.run_id=$1 and t.revision=$2 order by t.teacher_id,i.source_id",
      ref,
      r.revision,
    );
    ensure(
      items.length &&
        items.length === prior.length &&
        items.every(
          (x, i) =>
            x.teacher_id === prior[i].teacher_id &&
            x.source_id === prior[i].source_id &&
            x.amount_minor === prior[i].amount_minor,
        ),
      "RECALCULATE",
    );
    for (const x of await s.rows(
      "select * from payroll_statements where run_id=$1 and revision=$2",
      ref,
      r.revision,
    ))
      await journal(
        s,
        "SALARY",
        x.id,
        "PAYROLL",
        "PAYABLE",
        BigInt(x.net_minor),
      );
    return s.one(
      "update payroll_runs set status='CONFIRMED' where id=$1 returning *",
      ref,
    );
  });

  route(
    "POST",
    "/admin/payroll-statements/:id/payments",
    "FINANCE",
    z.strictObject({ reference: str, note: str.optional() }),
    async ({ s, ref }, b) => {
      const st = await s.one(
        "select t.* from payroll_statements t join payroll_runs r on r.id=t.run_id and r.revision=t.revision where t.id=$1 and r.status='CONFIRMED' for update of r",
        ref,
      );
      const payment = await s.insert("payroll_payments", {
        statement_id: ref,
        amount_minor: st.net_minor,
        ...b,
      });
      await journal(
        s,
        "SALARY_PAID",
        payment.id,
        "PAYABLE",
        "BANK",
        BigInt(st.net_minor),
      );
      await s.rows(
        "update payroll_runs r set status='PAID' where id=$1 and not exists(select from payroll_statements t where t.run_id=r.id and t.revision=r.revision and not exists(select from payroll_payments p where p.statement_id=t.id))",
        st.run_id,
      );
      return payment;
    },
  );
  route("GET", me + "/estimate", "TEACHER", empty, async ({ s, u }) =>
    s.rows(
      "select p.*,a.starts_at from session_pay_snapshots p join class_sessions a on a.id=p.session_id where teacher_id=$1 and date_trunc('month',a.starts_at at time zone 'Asia/Taipei')=date_trunc('month',now() at time zone 'Asia/Taipei')",
      u.teacher_id,
    ),
  );
  route("GET", me + "/statements", "TEACHER", empty, async ({ s, u }) =>
    s.rows(
      "select t.*,r.status,r.period_start,r.period_end from payroll_statements t join payroll_runs r on r.id=t.run_id and r.revision=t.revision where t.teacher_id=$1 and r.status<>'DRAFT'",
      u.teacher_id,
    ),
  );
  for (const path of [me + "/statements/:id", "/admin/payroll-statements/:id"])
    route(
      "GET",
      path,
      path === me + "/statements/:id" ? "TEACHER" : "ADMIN",
      empty,
      async ({ s, u, ref }) => {
        const st = await s.one(
          "select t.*,r.status,r.revision current_revision from payroll_statements t join payroll_runs r on r.id=t.run_id where t.id=$1",
          ref,
        );
        if (path.startsWith("/teachers"))
          owned(
            st.teacher_id === u.teacher_id &&
              st.status !== "DRAFT" &&
              st.current_revision === st.revision,
          );
        return {
          ...st,
          items: await s.rows(
            "select id,item_type,source_id,amount_minor from payroll_items where statement_id=$1",
            ref,
          ),
        };
      },
    );
}
