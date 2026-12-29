import { units, formatUnits } from "@booking/shared";
import { z, empty, str, fail, json, type Route } from "./core.ts";
import { read } from "./sales.ts";

export type ParallelCheckStatus = "CLEAN" | "DRIFT_DETECTED";
export type CompareClassification =
  | "POINT_DRIFT"
  | "ONLY_IN_LEGACY"
  | "ONLY_IN_NEW"
  | "MATCHED";

export interface ParallelCheckSummary {
  id: string;
  created_at: string;
  check_date: string;
  source: string;
  actor_id: string;
  total_legacy_students: number;
  total_new_students: number;
  matched_count: number;
  drift_count: number;
  only_legacy_count: number;
  only_new_count: number;
  legacy_total_points: string;
  new_total_points: string;
  points_diff: string;
  status: ParallelCheckStatus;
  note: string;
}

export interface CompareItem {
  classification: CompareClassification;
  student_id: string | null;
  legacy_id: string | null;
  email: string | null;
  name: string;
  legacy_points: string;
  new_points: string;
  new_available_points: string;
  new_reserved_points: string;
  diff_points: string;
  legacy_rows_merged: number;
}

interface NewStudentRecord {
  student_id: string;
  name: string;
  email: string;
  user_status: string;
  legacy_id: string | null;
  legacy_ids: string[];
  available_points: bigint;
  reserved_points: bigint;
}

interface LegacyAggregate {
  key: string;
  matched_student: NewStudentRecord | null;
  legacy_id: string | null;
  email: string | null;
  name: string;
  legacy_points: bigint;
  rows_merged: number;
}

const compareSchema = z.strictObject({
  csv: z.string().min(1),
  mapping: z.record(z.string(), str).default({}),
  points_scale: z.enum(["DECIMAL", "UNITS"]).default("DECIMAL"),
  include_reserved: z.boolean().default(false),
  source: str.default("OMCEAN"),
  note: z.string().max(500).default(""),
});

const exportSchema = z.strictObject({
  kind: z.enum(["students_balances", "upcoming_bookings", "recent_orders"]),
});

const CLASSIFICATION_PRIORITY: Record<CompareClassification, number> = {
  POINT_DRIFT: 1,
  ONLY_IN_LEGACY: 2,
  ONLY_IN_NEW: 3,
  MATCHED: 4,
};

function toBigInt(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "string") return BigInt(v);
  if (v === null || v === undefined) return 0n;
  throw new RangeError("Expected bigint or integer string");
}

function toCount(v: unknown): number {
  const n = Number.parseInt(String(v ?? "0"), 10);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError("Invalid count");
  }
  return n;
}

function toIsoTimestamp(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

function absBigInt(n: bigint): bigint {
  return n < 0n ? -n : n;
}

function parsePoints(
  raw: string | undefined,
  scale: "DECIMAL" | "UNITS",
  line: number,
  field: string,
  required: boolean,
): bigint {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    if (required) fail("INVALID", 400, `Line ${line}: missing ${field}`);
    return 0n;
  }
  let value: bigint;
  if (scale === "DECIMAL") {
    try {
      value = units(trimmed);
    } catch {
      fail("INVALID", 400, `Line ${line}: invalid decimal ${field}`);
    }
  } else {
    if (!/^(0|[1-9]\d{0,17})$/.test(trimmed)) {
      fail("INVALID", 400, `Line ${line}: invalid integer units ${field}`);
    }
    value = BigInt(trimmed);
  }
  if (value < 0n) {
    fail("INVALID", 400, `Line ${line}: negative ${field} not allowed`);
  }
  return value;
}

function formatSummary(r: Record<string, any>): ParallelCheckSummary {
  return {
    id: String(r.id),
    created_at: toIsoTimestamp(r.created_at),
    check_date: String(r.check_date),
    source: String(r.source),
    actor_id: String(r.actor_id),
    total_legacy_students: toCount(r.total_legacy_students),
    total_new_students: toCount(r.total_new_students),
    matched_count: toCount(r.matched_count),
    drift_count: toCount(r.drift_count),
    only_legacy_count: toCount(r.only_legacy_count),
    only_new_count: toCount(r.only_new_count),
    legacy_total_points: toBigInt(r.legacy_total_points).toString(),
    new_total_points: toBigInt(r.new_total_points).toString(),
    points_diff: toBigInt(r.points_diff).toString(),
    status: String(r.status) as ParallelCheckStatus,
    note: String(r.note ?? ""),
  };
}

const SUMMARY_COLS = `
  id,
  created_at,
  check_date,
  source,
  actor_id,
  total_legacy_students,
  total_new_students,
  matched_count,
  drift_count,
  only_legacy_count,
  only_new_count,
  legacy_total_points,
  new_total_points,
  points_diff,
  status,
  note
`;

export function parallel(route: Route) {
  // 1. Parallel Run Dashboard Status
  route("GET", "/admin/parallel/status", "ADMIN", empty, async ({ s }) => {
    const live = await s.one(
      `with student_stat as (
         select count(*)::bigint as active_students_count
         from students d
         join users u on u.id = d.user_id
         where u.status <> 'ARCHIVED'
       ),
       card_stat as (
         select
           count(*) filter (where status in ('ACTIVE', 'PENDING_ACTIVATION'))::bigint as active_cards_count,
           coalesce(sum(balance_points), 0) as total_available_points,
           coalesce(sum(reserved_points), 0) as total_reserved_points,
           coalesce(sum(available_value_minor + reserved_value_minor), 0) as total_deferred_minor
         from student_cards
         where status <> 'VOIDED'
       ),
       booking_stat as (
         select count(*)::bigint as upcoming_bookings_count
         from bookings
         where status = 'CONFIRMED'
           and starts_at >= current_timestamp
       )
       select
         (current_timestamp at time zone 'Asia/Taipei')::date as taipei_today,
         student_stat.active_students_count,
         card_stat.active_cards_count,
         card_stat.total_available_points,
         card_stat.total_reserved_points,
         card_stat.total_deferred_minor,
         booking_stat.upcoming_bookings_count
       from student_stat, card_stat, booking_stat`,
    );

    const reconRow = await s.maybe(
      `select id, result, created_at
       from reconciliation_runs
       order by created_at desc, id desc
       limit 1`,
    );

    const recentRows = await s.rows(
      `select ${SUMMARY_COLS}
       from parallel_sync_checks
       order by created_at desc, id desc
       limit 10`,
    );

    const dailyRows = await s.rows(
      `with today_ref as (
         select (current_timestamp at time zone 'Asia/Taipei')::date as taipei_today
       ),
       daily as (
         select distinct on (check_date)
           check_date,
           source,
           coalesce(report->'options'->>'include_reserved', 'false') as include_reserved,
           status,
           points_diff
         from parallel_sync_checks
         order by check_date desc, created_at desc, id desc
       )
       select
         d.check_date,
         d.source,
         d.include_reserved,
         d.status,
         d.points_diff,
         (t.taipei_today - d.check_date) as age_days,
         (lag(d.check_date) over (order by d.check_date desc) - d.check_date) as day_gap
       from daily d
       cross join today_ref t
       order by d.check_date desc
       limit 365`,
    );

    let consecutiveCleanDays = 0;
    let latestAgeDays: number | null = null;
    let latestClean = false;
    if (dailyRows.length > 0) {
      const first = dailyRows[0];
      latestAgeDays = Number.parseInt(String(first.age_days), 10);
      latestClean =
        first.status === "CLEAN" && toBigInt(first.points_diff) === 0n;
      const isFresh = latestAgeDays >= 0 && latestAgeDays <= 1;
      if (latestClean && isFresh) {
        const refSource = String(first.source);
        const refIncludeReserved = String(first.include_reserved);
        consecutiveCleanDays = 1;
        for (let i = 1; i < dailyRows.length; i++) {
          const r = dailyRows[i];
          const isClean =
            r.status === "CLEAN" && toBigInt(r.points_diff) === 0n;
          if (!isClean) break;
          if (Number.parseInt(String(r.day_gap), 10) !== 1) break;
          if (String(r.source) !== refSource) break;
          if (String(r.include_reserved) !== refIncludeReserved) break;
          consecutiveCleanDays++;
        }
      }
    }

    const totalAvailablePoints = toBigInt(live.total_available_points);
    const totalReservedPoints = toBigInt(live.total_reserved_points);
    const totalPoints = totalAvailablePoints + totalReservedPoints;
    const totalDeferredMinor = toBigInt(live.total_deferred_minor);

    const latestReconciliation = reconRow
      ? {
          id: String(reconRow.id),
          result: String(reconRow.result),
          created_at: toIsoTimestamp(reconRow.created_at),
        }
      : null;

    const reconFresh =
      latestReconciliation !== null &&
      latestReconciliation.result === "PASS" &&
      Date.now() - Date.parse(latestReconciliation.created_at) <= 24 * 3600000;

    const cutover_blockers: string[] = [];
    if (!latestReconciliation) {
      cutover_blockers.push("RECONCILIATION_MISSING");
    } else if (latestReconciliation.result !== "PASS") {
      cutover_blockers.push("RECONCILIATION_FAILED");
    } else if (!reconFresh) {
      cutover_blockers.push("RECONCILIATION_STALE");
    }
    if (dailyRows.length === 0) {
      cutover_blockers.push("NO_PARALLEL_CHECKS");
    } else if (!latestClean) {
      cutover_blockers.push("LATEST_CHECK_HAS_DRIFT");
    } else if (latestAgeDays === null || latestAgeDays < 0 || latestAgeDays > 1) {
      cutover_blockers.push("PARALLEL_CHECK_STALE");
    } else if (consecutiveCleanDays < 3) {
      cutover_blockers.push("CONSECUTIVE_CLEAN_DAYS_BELOW_3");
    }

    const recentChecks = recentRows.map(formatSummary);
    const latestCheck = recentChecks[0] ?? null;
    const cutoverReady = cutover_blockers.length === 0;

    return {
      taipei_today: String(live.taipei_today),
      live_summary: {
        active_students_count: toCount(live.active_students_count),
        active_cards_count: toCount(live.active_cards_count),
        total_available_points: totalAvailablePoints.toString(),
        total_reserved_points: totalReservedPoints.toString(),
        total_points: totalPoints.toString(),
        total_deferred_minor: totalDeferredMinor.toString(),
        upcoming_bookings_count: toCount(live.upcoming_bookings_count),
      },
      latest_reconciliation: latestReconciliation,
      latest_check: latestCheck,
      consecutive_clean_days: consecutiveCleanDays,
      cutover_ready: cutoverReady,
      cutover_blockers,
      recent_checks: recentChecks,
    };
  });

  // 2. Compare Legacy CSV vs New System Balances
  route(
    "POST",
    "/admin/parallel/compare",
    "ADMIN",
    compareSchema,
    async ({ s, u }, b) => {
      const rawRows = read({ csv: b.csv, mapping: b.mapping });

      const studentRows = await s.rows(
        `with card_sums as (
           select
             student_id,
             coalesce(sum(balance_points) filter (where status in ('ACTIVE', 'PENDING_ACTIVATION')), 0) as available_points,
             coalesce(sum(reserved_points) filter (where status in ('ACTIVE', 'PENDING_ACTIVATION')), 0) as reserved_points
           from student_cards
           group by student_id
         ),
         ext as (
           select
             internal_id as student_id,
             min(legacy_id) as primary_legacy_id,
             array_agg(legacy_id order by legacy_id) as legacy_ids
           from external_mappings
           where source = $1
             and entity_type = 'students'
           group by internal_id
         )
         select
           d.id as student_id,
           d.name,
           u.email,
           u.status as user_status,
           ext.primary_legacy_id as legacy_id,
           coalesce(ext.legacy_ids, array[]::text[]) as legacy_ids,
           coalesce(cs.available_points, 0) as available_points,
           coalesce(cs.reserved_points, 0) as reserved_points
         from students d
         join users u on u.id = d.user_id
         left join card_sums cs on cs.student_id = d.id
         left join ext on ext.student_id = d.id
         where u.status <> 'ARCHIVED'
         order by d.id`,
        b.source,
      );

      const newStudents: NewStudentRecord[] = studentRows.map((r) => ({
        student_id: String(r.student_id),
        name: String(r.name),
        email: String(r.email).toLowerCase(),
        user_status: String(r.user_status),
        legacy_id: r.legacy_id === null ? null : String(r.legacy_id),
        legacy_ids: Array.isArray(r.legacy_ids)
          ? r.legacy_ids.map((x: unknown) => String(x))
          : [],
        available_points: toBigInt(r.available_points),
        reserved_points: toBigInt(r.reserved_points),
      }));

      const byLegacyId = new Map<string, NewStudentRecord>();
      const byEmail = new Map<string, NewStudentRecord>();
      for (const st of newStudents) {
        byEmail.set(st.email, st);
        for (const lid of st.legacy_ids) {
          byLegacyId.set(lid, st);
        }
      }

      const aggregates = new Map<string, LegacyAggregate>();
      const unmatchedByLegacyId = new Map<string, string>();
      const unmatchedByEmail = new Map<string, string>();
      const matchedStudentIds = new Set<string>();

      for (let i = 0; i < rawRows.length; i++) {
        const line = i + 2;
        const row = rawRows[i];
        const emailRaw = (row.email ?? "").trim().toLowerCase();
        const legacyIdRaw = (row.legacy_id ?? "").trim();
        const nameRaw = (row.name ?? "").trim();

        if (!emailRaw && !legacyIdRaw) {
          fail(
            "INVALID",
            400,
            `Line ${line}: email or legacy_id is required`,
          );
        }

        const remainingPts = parsePoints(
          row.remaining_points,
          b.points_scale,
          line,
          "remaining_points",
          true,
        );
        const reservedPts = parsePoints(
          row.reserved_points,
          b.points_scale,
          line,
          "reserved_points",
          false,
        );
        const rowPoints = b.include_reserved
          ? remainingPts + reservedPts
          : remainingPts;

        const matched =
          (legacyIdRaw ? byLegacyId.get(legacyIdRaw) : undefined) ??
          (emailRaw ? byEmail.get(emailRaw) : undefined) ??
          null;

        let key: string;
        if (matched) {
          key = "student:" + matched.student_id;
          matchedStudentIds.add(matched.student_id);
        } else {
          const existingKey =
            (legacyIdRaw ? unmatchedByLegacyId.get(legacyIdRaw) : undefined) ??
            (emailRaw ? unmatchedByEmail.get(emailRaw) : undefined);
          key =
            existingKey ??
            (emailRaw ? "email:" + emailRaw : "legacy:" + legacyIdRaw);
          if (legacyIdRaw) unmatchedByLegacyId.set(legacyIdRaw, key);
          if (emailRaw) unmatchedByEmail.set(emailRaw, key);
        }

        const prev = aggregates.get(key);
        if (prev) {
          prev.legacy_points += rowPoints;
          prev.rows_merged += 1;
          if (!prev.legacy_id && legacyIdRaw) prev.legacy_id = legacyIdRaw;
          if (!prev.email && emailRaw) prev.email = emailRaw;
          if (!prev.name && nameRaw) prev.name = nameRaw;
        } else {
          aggregates.set(key, {
            key,
            matched_student: matched,
            legacy_id: legacyIdRaw || matched?.legacy_id || null,
            email: emailRaw || matched?.email || null,
            name: nameRaw || matched?.name || "",
            legacy_points: rowPoints,
            rows_merged: 1,
          });
        }
      }

      const rawItems: Array<{
        item: CompareItem;
        absDiff: bigint;
        legacyPoints: bigint;
        newPoints: bigint;
      }> = [];

      let matchedCount = 0;
      let driftCount = 0;
      let onlyLegacyCount = 0;
      let onlyNewCount = 0;
      let legacyTotalPoints = 0n;
      let newTotalPoints = 0n;

      for (const agg of aggregates.values()) {
        legacyTotalPoints += agg.legacy_points;

        if (agg.matched_student) {
          const st = agg.matched_student;
          const newPts = b.include_reserved
            ? st.available_points + st.reserved_points
            : st.available_points;
          newTotalPoints += newPts;
          const diff = newPts - agg.legacy_points;
          const classification: CompareClassification =
            diff === 0n ? "MATCHED" : "POINT_DRIFT";
          if (classification === "MATCHED") matchedCount++;
          else driftCount++;

          rawItems.push({
            item: {
              classification,
              student_id: st.student_id,
              legacy_id: agg.legacy_id ?? st.legacy_id,
              email: st.email,
              name: st.name || agg.name,
              legacy_points: agg.legacy_points.toString(),
              new_points: newPts.toString(),
              new_available_points: st.available_points.toString(),
              new_reserved_points: st.reserved_points.toString(),
              diff_points: diff.toString(),
              legacy_rows_merged: agg.rows_merged,
            },
            absDiff: absBigInt(diff),
            legacyPoints: agg.legacy_points,
            newPoints: newPts,
          });
        } else {
          onlyLegacyCount++;
          const diff = -agg.legacy_points;
          rawItems.push({
            item: {
              classification: "ONLY_IN_LEGACY",
              student_id: null,
              legacy_id: agg.legacy_id,
              email: agg.email,
              name: agg.name,
              legacy_points: agg.legacy_points.toString(),
              new_points: "0",
              new_available_points: "0",
              new_reserved_points: "0",
              diff_points: diff.toString(),
              legacy_rows_merged: agg.rows_merged,
            },
            absDiff: absBigInt(diff),
            legacyPoints: agg.legacy_points,
            newPoints: 0n,
          });
        }
      }

      for (const st of newStudents) {
        if (matchedStudentIds.has(st.student_id)) continue;
        const newPts = b.include_reserved
          ? st.available_points + st.reserved_points
          : st.available_points;
        if (newPts === 0n) continue;

        onlyNewCount++;
        newTotalPoints += newPts;
        rawItems.push({
          item: {
            classification: "ONLY_IN_NEW",
            student_id: st.student_id,
            legacy_id: st.legacy_id,
            email: st.email,
            name: st.name,
            legacy_points: "0",
            new_points: newPts.toString(),
            new_available_points: st.available_points.toString(),
            new_reserved_points: st.reserved_points.toString(),
            diff_points: newPts.toString(),
            legacy_rows_merged: 0,
          },
          absDiff: newPts,
          legacyPoints: 0n,
          newPoints: newPts,
        });
      }

      rawItems.sort((a, zRow) => {
        const pa = CLASSIFICATION_PRIORITY[a.item.classification];
        const pz = CLASSIFICATION_PRIORITY[zRow.item.classification];
        if (pa !== pz) return pa - pz;
        if (a.absDiff !== zRow.absDiff) return a.absDiff > zRow.absDiff ? -1 : 1;
        if (a.legacyPoints !== zRow.legacyPoints) {
          return a.legacyPoints > zRow.legacyPoints ? -1 : 1;
        }
        if (a.newPoints !== zRow.newPoints) {
          return a.newPoints > zRow.newPoints ? -1 : 1;
        }
        const keyA = a.item.email ?? a.item.legacy_id ?? a.item.student_id ?? "";
        const keyZ =
          zRow.item.email ?? zRow.item.legacy_id ?? zRow.item.student_id ?? "";
        return keyA.localeCompare(keyZ);
      });

      const items = rawItems.map((x) => x.item);
      const totalLegacyStudents = matchedCount + driftCount + onlyLegacyCount;
      const totalNewStudents = matchedCount + driftCount + onlyNewCount;
      const pointsDiff = newTotalPoints - legacyTotalPoints;
      const status: ParallelCheckStatus =
        driftCount === 0 &&
        onlyLegacyCount === 0 &&
        onlyNewCount === 0 &&
        pointsDiff === 0n
          ? "CLEAN"
          : "DRIFT_DETECTED";

      const report = {
        options: {
          points_scale: b.points_scale,
          include_reserved: b.include_reserved,
          source: b.source,
          csv_row_count: rawRows.length,
        },
        items,
      };

      const saved = await s.insert("parallel_sync_checks", {
        source: b.source,
        actor_id: u.id,
        total_legacy_students: totalLegacyStudents,
        total_new_students: totalNewStudents,
        matched_count: matchedCount,
        drift_count: driftCount,
        only_legacy_count: onlyLegacyCount,
        only_new_count: onlyNewCount,
        legacy_total_points: legacyTotalPoints,
        new_total_points: newTotalPoints,
        points_diff: pointsDiff,
        status,
        report: json(report),
        note: b.note,
      });

      return {
        ...formatSummary(saved),
        report: saved.report,
      };
    },
  );

  // 3. List Recent Parallel Checks (Summary)
  route("GET", "/admin/parallel/checks", "ADMIN", empty, async ({ s }) => {
    const rows = await s.rows(
      `select ${SUMMARY_COLS}
       from parallel_sync_checks
       order by created_at desc, id desc
       limit 30`,
    );
    return rows.map(formatSummary);
  });

  // 4. Get Single Parallel Check Detail (With Full Report)
  route(
    "GET",
    "/admin/parallel/checks/:id",
    "ADMIN",
    empty,
    async ({ s, ref }) => {
      const row = await s.one(
        `select ${SUMMARY_COLS}, report
         from parallel_sync_checks
         where id = $1`,
        ref,
      );
      return {
        ...formatSummary(row),
        report: row.report,
      };
    },
  );

  // 5. Daily Mutual Backup Export (CSV-ready JSON payload)
  route(
    "GET",
    "/admin/parallel/export",
    "ADMIN",
    exportSchema,
    async ({ s }, b) => {
      const meta = await s.one(
        `select
           current_timestamp as exported_at,
           (current_timestamp at time zone 'Asia/Taipei')::date as taipei_today`,
      );
      const exportedAt = toIsoTimestamp(meta.exported_at);
      const taipeiToday = String(meta.taipei_today);
      const filename = `parallel-${b.kind}-${taipeiToday}.csv`;

      if (b.kind === "students_balances") {
        const rows = await s.rows(
          `with card_sums as (
             select
               student_id,
               coalesce(sum(balance_points), 0) as available_points,
               coalesce(sum(reserved_points), 0) as reserved_points,
               coalesce(sum(available_value_minor + reserved_value_minor), 0) as deferred_value_minor,
               min((coalesce(expires_at, activate_by) at time zone 'Asia/Taipei')::date)
                 filter (where status in ('ACTIVE', 'PENDING_ACTIVATION') and (balance_points > 0 or reserved_points > 0))
                 as earliest_expiry
             from student_cards
             where status <> 'VOIDED'
             group by student_id
           ),
           ext as (
             select
               internal_id as student_id,
               string_agg(distinct legacy_id, '; ' order by legacy_id) as legacy_id
             from external_mappings
             where entity_type = 'students'
             group by internal_id
           )
           select
             d.name,
             u.email,
             coalesce(u.phone, '') as phone,
             u.status,
             coalesce(ext.legacy_id, '') as legacy_id,
             coalesce(cs.available_points, 0) as available_points,
             coalesce(cs.reserved_points, 0) as reserved_points,
             coalesce(cs.deferred_value_minor, 0) as deferred_value_minor,
             coalesce(cs.earliest_expiry::text, '') as earliest_expiry
           from students d
           join users u on u.id = d.user_id
           left join card_sums cs on cs.student_id = d.id
           left join ext on ext.student_id = d.id
           where u.status <> 'ARCHIVED'
           order by d.name asc, u.email asc`,
        );

        return {
          kind: b.kind,
          exported_at: exportedAt,
          taipei_today: taipeiToday,
          filename,
          headers: [
            "學員姓名",
            "Email",
            "電話",
            "狀態",
            "舊系統編號",
            "可用點數",
            "預約保留點數",
            "預收剩餘價值（元）",
            "最早到期日",
          ],
          rows: rows.map((r) => [
            String(r.name),
            String(r.email),
            String(r.phone),
            String(r.status),
            String(r.legacy_id),
            formatUnits(toBigInt(r.available_points)),
            formatUnits(toBigInt(r.reserved_points)),
            formatUnits(toBigInt(r.deferred_value_minor)),
            String(r.earliest_expiry),
          ]),
        };
      }

      if (b.kind === "upcoming_bookings") {
        const rows = await s.rows(
          `select
             b.id as booking_id,
             to_char(b.starts_at at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') as starts_at_taipei,
             k.name as course_name,
             coalesce(rm.name, '') as room_name,
             t.name as teacher_name,
             d.name as student_name,
             u.email as student_email,
             b.points_charged,
             b.status
           from bookings b
           join class_sessions a on a.id = b.session_id
           join courses k on k.id = a.course_id
           left join rooms rm on rm.id = a.room_id
           join teachers t on t.id = a.actual_teacher_id
           join students d on d.id = b.student_id
           join users u on u.id = d.user_id
           where b.status = 'CONFIRMED'
             and b.starts_at >= current_timestamp
           order by b.starts_at asc, b.id asc`,
        );

        return {
          kind: b.kind,
          exported_at: exportedAt,
          taipei_today: taipeiToday,
          filename,
          headers: [
            "預約編號",
            "開課日期時間（台北）",
            "課程名稱",
            "教室",
            "授課老師",
            "學員姓名",
            "Email",
            "扣除點數",
            "預約狀態",
          ],
          rows: rows.map((r) => [
            String(r.booking_id),
            String(r.starts_at_taipei),
            String(r.course_name),
            String(r.room_name),
            String(r.teacher_name),
            String(r.student_name),
            String(r.student_email),
            formatUnits(toBigInt(r.points_charged)),
            String(r.status),
          ]),
        };
      }

      const rows = await s.rows(
        `select
           o.id as order_id,
           to_char(o.created_at at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI:SS') as created_at_taipei,
           d.name as student_name,
           u.email as student_email,
           coalesce(i.plan_snapshot->>'name', '') as plan_name,
           o.subtotal_minor,
           o.discount_minor,
           o.total_minor,
           o.status,
           coalesce(p.method, '') as payment_method,
           coalesce(p.reference, '') as payment_reference
         from orders o
         join students d on d.id = o.student_id
         join users u on u.id = d.user_id
         left join order_items i on i.order_id = o.id
         left join payments p on p.order_id = o.id
         order by o.created_at desc, o.id desc
         limit 1000`,
      );

      return {
        kind: b.kind,
        exported_at: exportedAt,
        taipei_today: taipeiToday,
        filename,
        headers: [
          "訂單編號",
          "建立時間（台北）",
          "學員姓名",
          "Email",
          "方案名稱",
          "原價",
          "折價券折扣",
          "實付金額",
          "訂單狀態",
          "付款方式",
          "核帳參考號",
        ],
        rows: rows.map((r) => [
          String(r.order_id),
          String(r.created_at_taipei),
          String(r.student_name),
          String(r.student_email),
          String(r.plan_name),
          formatUnits(toBigInt(r.subtotal_minor)),
          formatUnits(toBigInt(r.discount_minor)),
          formatUnits(toBigInt(r.total_minor)),
          String(r.status),
          String(r.payment_method),
          String(r.payment_reference),
        ]),
      };
    },
  );
}
