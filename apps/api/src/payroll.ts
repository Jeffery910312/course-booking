import { allocate } from "@booking/shared";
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
const tierItem = z.strictObject({
  min_people: z.int().nonnegative().default(0),
  min_points: money.default("0"),
  amount_minor: money,
});
const ruleTypeEnum = z.enum([
  "BASE_SALARY",
  "PER_SESSION",
  "HOURLY",
  "ATTENDANCE_TIER",
  "BASE_PLUS_HEAD",
  "PER_POINT",
  "REVENUE_SHARE",
  "BASE_PLUS_POINT",
  "POINT_TIER",
]);
const guaranteeModeEnum = z.enum(["IF_ATTENDED", "ALWAYS_IF_COMPLETED"]);
function validTiers(r: {
  rule_type: string;
  tiers: z.infer<typeof tierItem>[];
}) {
  if (r.rule_type !== "POINT_TIER" && r.rule_type !== "ATTENDANCE_TIER")
    return true;
  const points = r.rule_type === "POINT_TIER";
  return (
    r.tiers.length > 0 &&
    r.tiers.every((t) =>
      points ? t.min_people === 0 : t.min_points === "0",
    ) &&
    new Set(r.tiers.map((t) => (points ? t.min_points : t.min_people))).size ===
      r.tiers.length
  );
}
const rule = z
  .strictObject({
    teacher_id: id,
    effective_from: date.optional(),
    effective_until: date.nullable().optional(),
    course_id: id.optional(),
    category: str.optional(),
    rule_type: ruleTypeEnum,
    rate_minor: money.default("0"),
    extra_minor: money.default("0"),
    threshold: z.int().nonnegative().default(0),
    threshold_points: money.default("0"),
    share_bps: z.int().min(0).max(10000).default(0),
    min_guarantee_minor: money.default("0"),
    guarantee_mode: guaranteeModeEnum.default("IF_ATTENDED"),
    pay_no_show: z.boolean().default(false),
    tiers: z.array(tierItem).default([]),
  })
  .refine(validTiers, "INVALID_TIERS");
const simulateSchema = z
  .strictObject({
    rule_type: ruleTypeEnum,
    rate_minor: money.default("0"),
    extra_minor: money.default("0"),
    threshold: z.int().nonnegative().default(0),
    threshold_points: money.default("0"),
    share_bps: z.int().min(0).max(10000).default(0),
    min_guarantee_minor: money.default("0"),
    guarantee_mode: guaranteeModeEnum.default("IF_ATTENDED"),
    tiers: z.array(tierItem).default([]),
    people: z.int().nonnegative(),
    attended_count: z.int().nonnegative().optional(),
    unit_points: pos,
    unit_value_minor: money,
    duration_minutes: z.int().min(1).max(1440),
  })
  .refine(validTiers, "INVALID_TIERS")
  .refine(
    (b) => b.attended_count === undefined || b.attended_count <= b.people,
  );
export interface PayCalcRule {
  rule_type: string;
  rate_minor: bigint | string;
  extra_minor: bigint | string;
  threshold: number;
  threshold_points?: bigint | string;
  share_bps: number;
  min_guarantee_minor?: bigint | string;
  guarantee_mode?: string;
  tiers?: {
    min_people: number;
    min_points?: bigint | string;
    amount_minor: bigint | string;
  }[];
}
export function computeSessionPay(
  r: PayCalcRule,
  params: {
    people: number;
    attended_count?: number;
    points: bigint;
    revenue_minor: bigint;
    minutes: number;
  },
) {
  const { people, points, revenue_minor, minutes } = params;
  const attended_count = params.attended_count ?? people,
    payable_count = people;
  const rate = BigInt(r.rate_minor ?? 0);
  const extra = BigInt(r.extra_minor ?? 0);
  const thresholdPoints = BigInt(r.threshold_points ?? 0);
  const minGuarantee = BigInt(r.min_guarantee_minor ?? 0);
  const guaranteeMode = r.guarantee_mode ?? "IF_ATTENDED";
  const tiers = r.tiers ?? [];

  let computed = rate;
  switch (r.rule_type) {
    case "PER_SESSION":
      computed = rate;
      break;
    case "HOURLY":
      computed = (rate * BigInt(minutes)) / 60n;
      break;
    case "ATTENDANCE_TIER": {
      const sorted = [...tiers].sort((a, b) => b.min_people - a.min_people);
      computed = BigInt(
        sorted.find((t) => people >= t.min_people)?.amount_minor ?? 0,
      );
      break;
    }
    case "BASE_PLUS_HEAD":
      computed = rate + BigInt(Math.max(0, people - r.threshold)) * extra;
      break;
    case "PER_POINT":
      computed = (points * rate) / 100n;
      break;
    case "REVENUE_SHARE":
      computed = (revenue_minor * BigInt(r.share_bps)) / 10000n;
      break;
    case "BASE_PLUS_POINT": {
      const excess = points > thresholdPoints ? points - thresholdPoints : 0n;
      computed = rate + (excess * extra) / 100n;
      break;
    }
    case "POINT_TIER": {
      const sorted = [...tiers].sort((a, b) => {
        const diff = BigInt(b.min_points ?? 0) - BigInt(a.min_points ?? 0);
        return diff > 0n ? 1 : diff < 0n ? -1 : 0;
      });
      computed = BigInt(
        sorted.find((t) => points >= BigInt(t.min_points ?? 0))?.amount_minor ??
          0,
      );
      break;
    }
  }

  const raw = people > 0 ? computed : 0n;
  let finalAmount = raw;
  let guaranteeApplied = false;
  if (minGuarantee > 0n) {
    const eligible =
      guaranteeMode === "ALWAYS_IF_COMPLETED" || attended_count > 0;
    if (eligible && raw < minGuarantee) {
      finalAmount = minGuarantee;
      guaranteeApplied = true;
    }
  }
  return {
    attended_count,
    payable_count,
    computed_minor: raw,
    min_guarantee_minor: minGuarantee,
    guarantee_mode: guaranteeMode,
    guarantee_applied: guaranteeApplied,
    final_amount_minor: finalAmount,
  };
}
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
        and r.effective_from <= ($3::timestamptz at time zone 'Asia/Taipei')::date
        and (r.effective_until is null or r.effective_until > ($3::timestamptz at time zone 'Asia/Taipei')::date)
 order by r.course_id nulls last,r.category nulls last,r.created_at desc limit 1`,
    teacher_id,
    a.course_id,
    a.starts_at,
  );
  const tiers = await s.rows(
    "select * from teacher_pay_tiers where rule_id=$1 order by min_people desc, min_points desc",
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
  const calc = computeSessionPay(
    { ...rule, tiers },
    {
      people,
      attended_count: bs.filter((b) => b.attended === "ATTENDED").length,
      points,
      revenue_minor,
      minutes,
    },
  );
  const unit_points = String(a.cost ?? "0");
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
      attended: calc.attended_count,
      attended_count: calc.attended_count,
      payable_count: calc.payable_count,
      no_show: bs.filter((b) => b.attended === "NO_SHOW").length,
      unit_points,
      computed_minor: calc.computed_minor.toString(),
      min_guarantee_minor: calc.min_guarantee_minor.toString(),
      guarantee_mode: calc.guarantee_mode,
      guarantee_applied: calc.guarantee_applied,
    },
    amount_minor: calc.final_amount_minor,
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
interface BaseContract {
  id: string;
  teacher_id: string;
  rate_minor: bigint | string;
  effective_from: string;
  effective_until: string | null;
  active: boolean;
  rule_type: string;
}

// PostgreSQL DATE values are calendar labels. Use UTC solely to count days.
const dayIndex = (date: string) =>
  BigInt(Date.parse(date + "T00:00:00Z")) / 86400000n;

export function prorateBaseContracts<T extends BaseContract>(
  contracts: readonly T[],
  periodStart: string,
  periodEnd: string,
) {
  const start = dayIndex(periodStart),
    days = dayIndex(periodEnd) - start;
  ensure(days > 0n, "INVALID_PAY_PERIOD");
  return contracts.flatMap((b) => {
    if (!b.active || b.rule_type !== "BASE_SALARY") return [];
    const from =
      b.effective_from > periodStart ? b.effective_from : periodStart;
    const until =
      b.effective_until && b.effective_until < periodEnd
        ? b.effective_until
        : periodEnd;
    if (from >= until) return [];
    // Shared month origin preserves the fractional remainder across a rate split.
    const through = (d: string) =>
      d === periodStart
        ? 0n
        : allocate(BigInt(b.rate_minor), dayIndex(d) - start, days);
    const amount = through(until) - through(from);
    if (amount <= 0n) return [];
    return [
      {
        teacher_id: b.teacher_id,
        source_id: b.id,
        item_type: "BASE",
        amount_minor: amount.toString(),
        detail: {
          ...b,
          rate_minor: b.rate_minor.toString(),
          service_from: from,
          service_until: until,
          effective_days: (dayIndex(until) - dayIndex(from)).toString(),
          period_days: days.toString(),
        },
      },
    ];
  });
}

async function baseItems(s: Sql, start: string, end: string) {
  const contracts = await s.rows(
    `select b.* from teacher_pay_rules b join teachers t on t.id=b.teacher_id
    where b.active and b.rule_type='BASE_SALARY' and b.effective_from<$2::date
      and (b.effective_until is null or b.effective_until>$1::date)
      and (t.active or exists(select from class_sessions a join session_pay_snapshots p on p.session_id=a.id
        where p.teacher_id=t.id and ${day} >= $1::date and ${day} < $2::date))`,
    start,
    end,
  );
  return prorateBaseContracts(contracts as BaseContract[], start, end);
}

export async function hasActiveBaseSalaryInPeriod(
  s: Sql,
  start: string,
  end: string,
) {
  return (await baseItems(s, start, end)).length > 0;
}

async function sources(s: Sql, run: string) {
  const r = await s.one(
    "select period_start,period_end from payroll_runs where id=$1",
    run,
  );
  const items = await s.rows(
    `select p.teacher_id,p.id source_id,'SESSION' item_type,p.amount_minor,to_jsonb(p)::text detail from payroll_runs r join class_sessions a on ${period} join session_pay_snapshots p on p.session_id=a.id where r.id=$1
 union all select teacher_id,id,'ADJUSTMENT',amount_minor,to_jsonb(j)::text from payroll_adjustments j where run_id=$1`,
    run,
  );
  items.push(...(await baseItems(s, r.period_start, r.period_end)));
  return items.sort(
    (a, b) =>
      a.teacher_id.localeCompare(b.teacher_id) ||
      a.source_id.localeCompare(b.source_id),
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
        const base = b.rule_type === "BASE_SALARY";
        data.effective_from ??= base
          ? (
              await s.one(
                "select (now() at time zone 'Asia/Taipei')::date today",
              )
            ).today
          : "2000-01-01";
        ensure(
          !data.effective_until || data.effective_until > data.effective_from!,
          "INVALID_EFFECTIVE_PERIOD",
        );
        if (ref) {
          const old = await s.one(
            "select * from teacher_pay_rules where id=$1 and active for update",
            ref,
          );
          c.before = old;
          if (old.rule_type === "BASE_SALARY") {
            ensure(
              base && old.teacher_id === b.teacher_id.toLowerCase(),
              "BASE_RULE_IDENTITY",
            );
          } else if (
            base ||
            old.teacher_id !== b.teacher_id.toLowerCase() ||
            old.course_id !== (b.course_id?.toLowerCase() ?? null) ||
            old.category !== (b.category ?? null)
          ) {
            await s.rows(
              "update teacher_pay_rules set active=false where id=$1",
              ref,
            );
          }
        }
        if (base) {
          ensure(
            !b.category && !b.course_id && BigInt(b.min_guarantee_minor) === 0n,
          );
          // Shorten the earlier contract without erasing historical eligibility.
          await s.rows(
            `update teacher_pay_rules set effective_until=$2
             where teacher_id=$1 and active and rule_type='BASE_SALARY'
               and effective_from<$2 and (effective_until is null or effective_until>$2)`,
            b.teacher_id,
            data.effective_from,
          );
          await s.rows(
            `update teacher_pay_rules set active=false
             where teacher_id=$1 and active and rule_type='BASE_SALARY'
               and effective_from>=$2 and ($3::date is null or effective_from<$3)`,
            b.teacher_id,
            data.effective_from,
            data.effective_until,
          );
        } else {
          const scope = `teacher_id=$1 and active and rule_type<>'BASE_SALARY'
            and course_id is not distinct from $2 and category is not distinct from $3`;
          const args = [
            b.teacher_id,
            b.course_id,
            b.category,
            data.effective_from,
          ];
          await s.rows(
            `update teacher_pay_rules set effective_until=$4
            where ${scope} and effective_from<$4 and (effective_until is null or effective_until>$4)`,
            ...args,
          );
          await s.rows(
            `update teacher_pay_rules set active=false
            where ${scope} and effective_from>=$4 and ($5::date is null or effective_from<$5)`,
            ...args,
            data.effective_until,
          );
        }
        if (b.rule_type === "ATTENDANCE_TIER" || b.rule_type === "POINT_TIER")
          ensure(tiers.length > 0);
        const x = await s.insert("teacher_pay_rules", data);
        for (const t of tiers)
          await s.insert("teacher_pay_tiers", { ...t, rule_id: x.id });
        if (x.rule_type === "BASE_SALARY")
          await s.insert("teacher_salary_contracts", {
            teacher_id: x.teacher_id,
            base_minor: x.rate_minor,
            rule_id: x.id,
            effective_from: x.effective_from,
            effective_until: x.effective_until,
          });
        return { ...x, tiers };
      },
    );
  route("DELETE", rules + "/:id", "FINANCE", empty, async ({ s, ref }) => {
    await s.rows("select pg_advisory_xact_lock(7162)");
    return s.one(
      "update teacher_pay_rules set active=false where id=$1 and active returning *",
      ref,
    );
  });
  route("POST", rules + "/simulate", "ADMIN", simulateSchema, async (_c, b) => {
    if (b.rule_type === "BASE_SALARY")
      ensure(BigInt(b.min_guarantee_minor) === 0n);
    if (b.rule_type === "ATTENDANCE_TIER" || b.rule_type === "POINT_TIER")
      ensure(b.tiers.length > 0);
    const total_points = BigInt(b.people) * BigInt(b.unit_points);
    const revenue_minor = BigInt(b.people) * BigInt(b.unit_value_minor);
    const calc = computeSessionPay(b, {
      people: b.people,
      attended_count: b.attended_count,
      points: total_points,
      revenue_minor,
      minutes: b.duration_minutes,
    });
    return {
      people: b.people,
      attended_count: calc.attended_count,
      payable_count: calc.payable_count,
      total_points: total_points.toString(),
      revenue_minor: revenue_minor.toString(),
      computed_minor: calc.computed_minor.toString(),
      min_guarantee_minor: calc.min_guarantee_minor.toString(),
      guarantee_applied: calc.guarantee_applied,
      final_amount_minor: calc.final_amount_minor.toString(),
    };
  });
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
      `select st.*,case when pp.id is not null then 'PAID' else r.status end status,pp.id is not null paid,pp.paid_at,
 (select coalesce(json_agg(i order by i.id),'[]'::json) from payroll_items i where i.statement_id=st.id) items
 from payroll_statements st join payroll_runs r on r.id=st.run_id and r.revision=st.revision
 left join payroll_payments pp on pp.statement_id=st.id where r.id=$1`,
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
      "select t.*,case when pp.id is not null then 'PAID' else r.status end status,pp.id is not null paid,pp.paid_at,r.period_start,r.period_end from payroll_statements t join payroll_runs r on r.id=t.run_id and r.revision=t.revision left join payroll_payments pp on pp.statement_id=t.id where t.teacher_id=$1 and r.status<>'DRAFT'",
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
          "select t.*,case when pp.id is not null then 'PAID' else r.status end status,pp.id is not null paid,pp.paid_at,r.revision current_revision from payroll_statements t join payroll_runs r on r.id=t.run_id left join payroll_payments pp on pp.statement_id=t.id where t.id=$1",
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
            "select id,item_type,source_id,amount_minor,detail from payroll_items where statement_id=$1",
            ref,
          ),
        };
      },
    );
}
