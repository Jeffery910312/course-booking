import {
  z,
  id,
  str,
  empty,
  pos,
  money,
  time,
  ensure,
  json,
  digest,
  ledger,
  journal,
  type Ctx,
  type Route,
  type Sql,
} from "./core.ts";
import { csv, read } from "./sales.ts";
import { check } from "./accounting.ts";
const kinds = ["students", "cards", "bookings"] as const;
type Kind = (typeof kinds)[number];
const specs = {
  students: z.strictObject({
    legacy_id: str,
    email: z.email().toLowerCase(),
    name: str,
    phone: z.string().max(32).optional(),
  }),
  cards: z.strictObject({
    legacy_id: str,
    student_id: str,
    original_points: pos,
    remaining_points: money,
    paid_amount_minor: money,
    remaining_value_minor: money,
    purchased_at: time,
    activated_at: time,
    expires_at: time,
    category: z.string().optional(),
  }),
  bookings: z.strictObject({
    legacy_id: str,
    student_id: str,
    session_id: id,
    card_id: str,
    points: pos,
    amount_minor: money,
    already_deducted: z.literal("true"),
  }),
};
export class OmceanBookingImportAdapter {
  parse(kind: Kind, input: z.infer<typeof csv>) {
    return read(input).map((row, i) => ({ line: i + 2, row }));
  }
  async apply(c: Ctx, b: any) {
    const { s } = c,
      source = b.source;
    const totals = {
      students: 0,
      cards: 0,
      bookings: 0,
      skipped: 0,
      available_points: 0n,
      reserved_points: 0n,
      available_value_minor: 0n,
      reserved_value_minor: 0n,
      due_30_points: 0n,
    };
    const issues: { kind: string; line: number; error: string }[] = [];
    const lookup = async (kind: Kind, key: string) =>
      (
        await s.one(
          "select internal_id from external_mappings where source=$1 and entity_type=$2 and legacy_id=$3",
          source,
          kind,
          key,
        )
      ).internal_id;
    for (const kind of kinds) {
      const seen = new Set();
      for (const { line, row } of b.payload[kind] ?? []) {
        await s.rows("savepoint import_row");
        try {
          const r: any = specs[kind].parse(row);
          ensure(!seen.has(r.legacy_id), "DUPLICATE_LEGACY_ID");
          seen.add(r.legacy_id);
          const d = digest(json(r));
          const old = await s.maybe(
            "select digest from external_mappings where source=$1 and entity_type=$2 and legacy_id=$3",
            source,
            kind,
            r.legacy_id,
          );
          if (old) {
            ensure(old.digest === d, "SOURCE_CHANGED");
            totals.skipped++;
            continue;
          }
          let internal_id: string;
          if (kind === "students") {
            if (r.phone)
              ensure(
                !(await s.maybe(
                  "select from users where phone=$1 and status<>'ARCHIVED'",
                  r.phone,
                )),
                "PHONE_CONFLICT",
              );
            const u = await s.insert("users", {
              email: r.email,
              phone: r.phone || null,
              status: "PENDING_CLAIM",
              batch_id: b.id,
            });
            await s.rows(
              "insert into user_roles(user_id,role_id) select $1,id from roles where code='STUDENT'",
              u.id,
            );
            internal_id = (
              await s.insert("students", { user_id: u.id, name: r.name })
            ).id;
          } else if (kind === "cards") {
            const student_id = await lookup("students", r.student_id);
            const p = BigInt(r.remaining_points),
              v = BigInt(r.remaining_value_minor);
            ensure(
              p <= BigInt(r.original_points) &&
                (p > 0n || !v) &&
                new Date(r.expires_at) >= new Date() &&
                new Date(r.purchased_at) <= new Date(r.activated_at) &&
                new Date(r.activated_at) <= new Date(r.expires_at),
              "INVALID_CARD",
            );
            const x = await s.insert("student_cards", {
              batch_id: b.id,
              student_id,
              original_points: r.original_points,
              paid_amount_minor: r.paid_amount_minor,
              purchased_at: r.purchased_at,
              valid_from: r.activated_at,
              expires_at: r.expires_at,
              status: "ACTIVE",
              plan_snapshot: {
                category: r.category || null,
                name: "Omcean " + r.legacy_id,
              },
            });
            internal_id = x.id;
            await s.insert("card_value_lots", {
              card_id: x.id,
              unit_price_num:
                r.remaining_points === "0" ? r.paid_amount_minor : v,
              unit_price_den: p || r.original_points,
            });
            const l = await ledger(c, x.id, "MIGRATION_OPENING_BALANCE", p, v);
            await journal(s, "IMPORT", l.id, "OPENING", "AVAILABLE", v);
            totals.available_points += p;
            totals.available_value_minor += v;
            if (Date.parse(r.expires_at) <= Date.now() + 30 * 86400000)
              totals.due_30_points += p;
          } else {
            const student_id = await lookup("students", r.student_id);
            const card_id = await lookup("cards", r.card_id);
            const x = await s.one(
              "select * from student_cards where id=$1 and student_id=$2 and batch_id=$3 and status='ACTIVE' for update",
              card_id,
              student_id,
              b.id,
            );
            const a = await s.one(
              "update class_sessions set booked_count=booked_count+1 where id=$1 and status='PUBLISHED' and starts_at>now() and booked_count<capacity returning *,starts_at-cancel_hours*interval '1 hour' deadline",
              r.session_id,
            );
            const p = BigInt(r.points),
              v = BigInt(r.amount_minor);
            ensure(
              x.valid_from <= a.starts_at &&
                a.starts_at <= x.expires_at &&
                BigInt(x.balance_points) + BigInt(x.reserved_points) + p <=
                  BigInt(x.original_points),
              "INVALID_COVERAGE",
            );
            const booking = await s.insert("bookings", {
              batch_id: b.id,
              student_id,
              session_id: a.id,
              starts_at: a.starts_at,
              ends_at: a.ends_at,
              points_charged: p,
              value_charged_minor: v,
              free_cancel_until: a.deadline,
            });
            internal_id = booking.id;
            const d = await s.insert("booking_card_allocations", {
              booking_id: booking.id,
              card_id,
              points: p,
              amount_minor: v,
              origin: "LEGACY_PREPAID",
            });
            const l = await ledger(
              c,
              card_id,
              "MIGRATION_OPENING_RESERVED",
              0n,
              0n,
              p,
              v,
              d.id,
            );
            await journal(s, "IMPORT_RESERVED", l.id, "OPENING", "RESERVED", v);
            totals.reserved_points += p;
            totals.reserved_value_minor += v;
          }
          await s.insert("external_mappings", {
            source,
            entity_type: kind,
            legacy_id: r.legacy_id,
            internal_id,
            batch_id: b.id,
            digest: d,
          });
          totals[kind]++;
        } catch (e: any) {
          await s.rows("rollback to import_row");
          if (
            !["23505", "23514", "23P01", "CONFLICT", "NOT_FOUND"].includes(
              e.code,
            ) &&
            !(e instanceof z.ZodError)
          )
            throw e;
          issues.push({
            kind,
            line,
            error:
              e instanceof z.ZodError
                ? e.issues.map((x) => x.path.join(".")).join(",")
                : e.constraint || e.message,
          });
        }
        await s.rows("release import_row");
      }
    }
    return { totals, issues };
  }
}
async function rollback(c: Ctx, b: any) {
  const { s } = c;
  ensure(
    b.status === "COMMITTED" &&
      !(await s.maybe(
        "select from audit_logs where seq>$1 and action not like '%/migrations%' and action not like '%/auth/login' and action not like '%/reconciliation-runs'",
        b.commit_seq,
      )),
    "LATER_ACTIVITY",
  );
  ensure(
    !(await s.maybe(
      "select from users where batch_id=$1 and status<>'PENDING_CLAIM'",
      b.id,
    )),
  );
  for (const x of await s.rows(
    "update bookings set status='VOIDED' where batch_id=$1 and status='CONFIRMED' returning *",
    b.id,
  ))
    await s.rows(
      "update class_sessions set booked_count=booked_count-1 where id=$1",
      x.session_id,
    );
  const lines = await s.rows(
    "select l.* from card_ledger l join student_cards c on c.id=l.card_id where c.batch_id=$1 order by l.card_id,l.sequence_no desc",
    b.id,
  );
  for (const l of lines) {
    ensure(l.event_type.startsWith("MIGRATION_OPENING"));
    const a = BigInt(l.available_value_delta_minor),
      r = BigInt(l.reserved_value_delta_minor);
    const rev = await ledger(
      c,
      l.card_id,
      "REVERSAL",
      -BigInt(l.available_points_delta),
      -a,
      -BigInt(l.reserved_points_delta),
      -r,
      l.allocation_id,
      "ROLLBACK",
      l.id,
    );
    await journal(
      s,
      "ROLLBACK",
      rev.id,
      r ? "RESERVED" : "AVAILABLE",
      "OPENING",
      a + r,
    );
  }
  await s.rows(
    "update student_cards set status='VOIDED' where batch_id=$1",
    b.id,
  );
  await s.rows(
    "update users set email=id::text||'@removed.invalid',status='ARCHIVED',phone=null where batch_id=$1",
    b.id,
  );
  await s.rows("delete from external_mappings where batch_id=$1", b.id);
  ensure((await check(s)).result === "PASS");
  return s.one(
    "update migration_batches set status='ROLLED_BACK',rollback_at=now() where id=$1 returning id,status",
    b.id,
  );
}

export function imports(route: Route) {
  const adapter = new OmceanBookingImportAdapter(),
    base = "/admin/migrations";
  route(
    "POST",
    base,
    "FINANCE",
    z.strictObject({ source: str.default("OMCEAN") }),
    async ({ s }, b) => s.insert("migration_batches", b),
  );
  route("GET", base + "/:id", "ADMIN", empty, async ({ s, ref }) =>
    s.one(
      "select id,source,status,report,created_at from migration_batches where id=$1",
      ref,
    ),
  );
  route(
    "POST",
    base + "/:id/files",
    "FINANCE",
    csv.extend({ kind: z.enum(kinds) }),
    async ({ s, ref }, b) => {
      const rows = adapter.parse(b.kind, b);
      return s.one(
        "update migration_batches set payload=jsonb_set(payload,array[$2::text],$3::jsonb),report=null,status='DRAFT' where id=$1 and status in ('DRAFT','VALIDATED') returning id,status",
        ref,
        b.kind,
        json(rows),
      );
    },
  );
  for (const op of ["dry-run", "commit", "rollback"])
    route("POST", base + "/:id/" + op, "FINANCE", empty, async (c) => {
      const { s, ref } = c;
      const b = await s.one(
        "select * from migration_batches where id=$1 for update",
        ref,
      );
      if (op === "rollback") return rollback(c, b);
      if (op === "commit" && b.status === "COMMITTED") return b.report;
      ensure(
        Object.keys(b.payload).length &&
          (op === "commit"
            ? b.status === "VALIDATED"
            : ["DRAFT", "VALIDATED"].includes(b.status)),
      );
      await s.rows("savepoint simulation");
      const report = await adapter.apply(c, b);
      if (op === "dry-run") {
        await s.rows("rollback to simulation");
        await s.rows(
          "update migration_batches set report=$2,status=$3 where id=$1",
          ref,
          json(report),
          report.issues.length ? "DRAFT" : "VALIDATED",
        );
      } else {
        ensure(
          !report.issues.length &&
            Object.entries(report.totals).every(
              ([k, v]) => String(v) === String(b.report.totals[k]),
            ),
          "REVALIDATE",
        );
        ensure((await check(s)).result === "PASS", "RECONCILIATION_FAILED");
        await s.rows(
          "update migration_batches set status='COMMITTED',commit_seq=(select coalesce(max(seq),0) from audit_logs) where id=$1",
          ref,
        );
      }
      return report;
    });
}
