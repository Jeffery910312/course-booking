import { allocate } from "@booking/shared";
import { z, date, fail, type Route, type Sql } from "./core.ts";

export type AccountCategory =
  "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE" | "OTHER";

export type NormalSide = "DEBIT" | "CREDIT";

interface AccountMeta {
  name: string;
  category: AccountCategory;
  normal_side: NormalSide;
  order: number;
}

const ACCOUNTS: Record<string, AccountMeta> = {
  CASH: {
    name: "現金",
    category: "ASSET",
    normal_side: "DEBIT",
    order: 10,
  },
  BANK: {
    name: "銀行存款",
    category: "ASSET",
    normal_side: "DEBIT",
    order: 20,
  },
  AVAILABLE: {
    name: "預收課程款（可用）",
    category: "LIABILITY",
    normal_side: "CREDIT",
    order: 30,
  },
  RESERVED: {
    name: "預收課程款（預約保留）",
    category: "LIABILITY",
    normal_side: "CREDIT",
    order: 40,
  },
  EXPIRY_HOLD: {
    name: "逾期預收暫估負債",
    category: "LIABILITY",
    normal_side: "CREDIT",
    order: 50,
  },
  PAYABLE: {
    name: "應付薪資",
    category: "LIABILITY",
    normal_side: "CREDIT",
    order: 60,
  },
  REFUND_PAYABLE: {
    name: "應付退款",
    category: "LIABILITY",
    normal_side: "CREDIT",
    order: 65,
  },
  OPENING: {
    name: "期初開帳結轉",
    category: "EQUITY",
    normal_side: "CREDIT",
    order: 70,
  },
  REVENUE: {
    name: "課程認列收入",
    category: "REVENUE",
    normal_side: "CREDIT",
    order: 80,
  },
  ADJUSTMENT: {
    name: "點數調整損益",
    category: "REVENUE",
    normal_side: "CREDIT",
    order: 90,
  },
  PAYROLL: {
    name: "師資薪資費用",
    category: "EXPENSE",
    normal_side: "DEBIT",
    order: 100,
  },
};

function accountMeta(code: string): AccountMeta {
  return (
    ACCOUNTS[code] ?? {
      name: code,
      category: "OTHER",
      normal_side: "DEBIT",
      order: 999,
    }
  );
}

const AGING_BUCKETS = [
  { bucket: "EXPIRED", label: "已逾期" },
  { bucket: "DUE_30", label: "30 天內到期" },
  { bucket: "DUE_31_90", label: "31–90 天到期" },
  { bucket: "DUE_91_180", label: "91–180 天到期" },
  { bucket: "DUE_OVER_180", label: "180 天以上到期" },
  { bucket: "UNACTIVATED", label: "尚未開卡" },
] as const;

type AgingBucketCode = (typeof AGING_BUCKETS)[number]["bucket"];

const AGING_LABELS: Record<AgingBucketCode, string> = {
  EXPIRED: "已逾期",
  DUE_30: "30 天內到期",
  DUE_31_90: "31–90 天到期",
  DUE_91_180: "91–180 天到期",
  DUE_OVER_180: "180 天以上到期",
  UNACTIVATED: "尚未開卡",
};

const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);

const optionalDate = z.preprocess(emptyToUndefined, date.optional());

const optionalCode = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_]{1,64}$/)
    .transform((v) => v.toUpperCase())
    .optional(),
);

const optionalLimit = z.preprocess(
  emptyToUndefined,
  z
    .union([
      z
        .string()
        .trim()
        .regex(/^[1-9]\d{0,3}$/)
        .transform((v) => Number.parseInt(v, 10)),
      z.int(),
    ])
    .pipe(z.int().min(1).max(1000))
    .optional(),
);

const rangeSchema = z
  .strictObject({
    from: optionalDate,
    to: optionalDate,
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: "from must be <= to",
    path: ["from"],
  });

const ledgerSchema = z
  .strictObject({
    from: optionalDate,
    to: optionalDate,
    account: optionalCode,
    kind: optionalCode,
    limit: optionalLimit,
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: "from must be <= to",
    path: ["from"],
  });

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

function ratioBps(numerator: bigint, denominator: bigint): number {
  if (denominator === 0n) return 0;
  const bps = (numerator * 10000n) / denominator;
  if (
    bps > BigInt(Number.MAX_SAFE_INTEGER) ||
    bps < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    throw new RangeError("BPS overflow");
  }
  return Number(bps);
}

function toIsoTimestamp(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

async function resolveDateRange(
  s: Sql,
  query: { from?: string; to?: string },
): Promise<{ from: string; to: string; today: string }> {
  const row = await s.one(
    `select
       (current_timestamp at time zone 'Asia/Taipei')::date as today,
       date_trunc('month', (current_timestamp at time zone 'Asia/Taipei')::date)::date as month_start`,
  );
  const today = String(row.today);
  const monthStart = String(row.month_start);
  const from = query.from ?? monthStart;
  const to = query.to ?? today;
  if (from > to) fail("INVALID", 400, "from must be <= to");
  return { from, to, today };
}

export function erpReports(route: Route) {
  // 1. Trial Balance (試算表)
  route(
    "GET",
    "/admin/erp/trial-balance",
    "ADMIN",
    rangeSchema,
    async ({ s }, b) => {
      const { from, to } = await resolveDateRange(s, b);
      const rows = await s.rows(
        `select
           l.account,
           coalesce(sum(l.debit_minor) filter (where e.posting_date < $1::date), 0) as open_dr,
           coalesce(sum(l.credit_minor) filter (where e.posting_date < $1::date), 0) as open_cr,
           coalesce(sum(l.debit_minor) filter (where e.posting_date >= $1::date and e.posting_date <= $2::date), 0) as period_dr,
           coalesce(sum(l.credit_minor) filter (where e.posting_date >= $1::date and e.posting_date <= $2::date), 0) as period_cr
         from journal_entries e
         join journal_lines l on l.entry_id = e.id
         where e.posting_date <= $2::date
         group by l.account`,
        from,
        to,
      );

      let totalOpenDr = 0n;
      let totalOpenCr = 0n;
      let totalPeriodDr = 0n;
      let totalPeriodCr = 0n;
      let totalCloseDr = 0n;
      let totalCloseCr = 0n;

      const accounts = rows
        .map((r) => {
          const code = String(r.account);
          const meta = accountMeta(code);
          const openDrRaw = toBigInt(r.open_dr);
          const openCrRaw = toBigInt(r.open_cr);
          const periodDr = toBigInt(r.period_dr);
          const periodCr = toBigInt(r.period_cr);

          const openNet = openDrRaw - openCrRaw;
          const openingDebit = openNet >= 0n ? openNet : 0n;
          const openingCredit = openNet < 0n ? -openNet : 0n;

          const closeNet = openDrRaw + periodDr - (openCrRaw + periodCr);
          const closingDebit = closeNet >= 0n ? closeNet : 0n;
          const closingCredit = closeNet < 0n ? -closeNet : 0n;

          totalOpenDr += openingDebit;
          totalOpenCr += openingCredit;
          totalPeriodDr += periodDr;
          totalPeriodCr += periodCr;
          totalCloseDr += closingDebit;
          totalCloseCr += closingCredit;

          return {
            _order: meta.order,
            account: code,
            name: meta.name,
            category: meta.category,
            normal_side: meta.normal_side,
            opening_debit_minor: openingDebit.toString(),
            opening_credit_minor: openingCredit.toString(),
            period_debit_minor: periodDr.toString(),
            period_credit_minor: periodCr.toString(),
            closing_debit_minor: closingDebit.toString(),
            closing_credit_minor: closingCredit.toString(),
          };
        })
        .sort(
          (a, bRow) =>
            a._order - bRow._order || a.account.localeCompare(bRow.account),
        )
        .map(({ _order: _, ...item }) => item);

      const balanced =
        totalOpenDr === totalOpenCr &&
        totalPeriodDr === totalPeriodCr &&
        totalCloseDr === totalCloseCr;

      return {
        from,
        to,
        accounts,
        totals: {
          opening_debit_minor: totalOpenDr.toString(),
          opening_credit_minor: totalOpenCr.toString(),
          period_debit_minor: totalPeriodDr.toString(),
          period_credit_minor: totalPeriodCr.toString(),
          closing_debit_minor: totalCloseDr.toString(),
          closing_credit_minor: totalCloseCr.toString(),
        },
        balanced,
      };
    },
  );

  // 2. Income Statement / P&L (損益與毛利表)
  route(
    "GET",
    "/admin/erp/income-statement",
    "ADMIN",
    rangeSchema.safeExtend({
      basis: z.enum(["POSTING", "SERVICE"]).optional(),
    }),
    async ({ s }, b) => {
      const { from, to } = await resolveDateRange(s, b);
      const basis = b.basis ?? "POSTING";
      // Existing clients omit basis and consume daily base salary accruals.
      // Explicit POSTING uses the salary voucher date for every component.
      const baseBasis = b.basis ?? "SERVICE";
      const row = await s.one(
        `with revenue as (
           select e.kind,l.credit_minor-l.debit_minor amount
           from journal_entries e join journal_lines l on l.entry_id=e.id
           where $3='POSTING' and l.account='REVENUE' and e.posting_date between $1::date and $2::date
           union all
           select b.status,b.value_charged_minor from bookings b join class_sessions a on a.id=b.session_id
           where $3='SERVICE' and b.status in ('ATTENDED','NO_SHOW','LATE_CANCEL')
             and (a.starts_at at time zone 'Asia/Taipei')::date between $1::date and $2::date
         ), rev as (
           select
             coalesce(sum(amount),0) recognized_revenue_minor,
             coalesce(sum(amount) filter(where kind='ATTENDED'),0) attended_revenue_minor,
             coalesce(sum(amount) filter(where kind='NO_SHOW'),0) no_show_revenue_minor,
             coalesce(sum(amount) filter(where kind='LATE_CANCEL'),0) late_cancel_revenue_minor
           from revenue
         ),
posted as (
  select coalesce(sum(i.amount_minor) filter(where i.item_type='SESSION'),0) session_cost,
         coalesce(sum(i.amount_minor) filter(where i.item_type in ('BASE','BASE_SALARY','ADJUSTMENT')),0) base_adj
  from journal_entries e join payroll_statements st on st.id=e.source_id
  join payroll_runs r on r.id=st.run_id and r.revision=st.revision
  join payroll_items i on i.statement_id=st.id
  where e.kind='SALARY' and e.posting_date between $1::date and $2::date and r.status in ('CONFIRMED','PAID')
),
sess_cost as (
  select coalesce(sum(p.amount_minor),0) as service_cost
  from session_pay_snapshots p join class_sessions a on a.id=p.session_id
  where $3='SERVICE' and a.status='COMPLETED'
    and (a.starts_at at time zone 'Asia/Taipei')::date between $1::date and $2::date
),
base_adj as (
  select coalesce(sum(i.amount_minor) filter(where i.item_type='ADJUSTMENT'
    and r.period_end-1 between $1::date and $2::date),0) adjustments,
    json_agg(json_build_object(
      'amount',coalesce(i.detail->>'rate_minor',i.amount_minor::text),
      'start',(greatest($1::date,d.lo)-r.period_start)::text,
      'end',(least($2::date+1,d.hi)-r.period_start)::text,
      'days',(r.period_end-r.period_start)::text))
      filter(where i.item_type in ('BASE','BASE_SALARY') and d.lo<=$2::date and d.hi>$1::date) base_items
  from payroll_items i
  join payroll_statements st on st.id=i.statement_id
  join payroll_runs r on r.id=st.run_id and r.revision=st.revision
  cross join lateral (select coalesce((i.detail->>'service_from')::date,r.period_start) lo,
    coalesce((i.detail->>'service_until')::date,r.period_end) hi) d
  where $4='SERVICE' and r.status in ('CONFIRMED','PAID')
    and r.period_start<=$2::date and r.period_end>$1::date
    and i.item_type in ('BASE','BASE_SALARY','ADJUSTMENT')
),
refund_cf as (
  select coalesce(sum(l.debit_minor) filter(where e.kind='UNALLOCATED_BANK_IN' and l.account='BANK'),0) unallocated_in,
    coalesce(sum(l.debit_minor) filter(where r.kind='CARD_REFUND' and l.account='REFUND_PAYABLE'),0) card_out,
    coalesce(sum(l.debit_minor) filter(where r.kind='UNALLOCATED_BANK' and l.account='REFUND_PAYABLE'),0) unallocated_out,
    coalesce(sum(l.credit_minor) filter(where e.kind='REFUND_PAID' and l.account='BANK'),0) bank_out
  from journal_entries e join journal_lines l on l.entry_id=e.id
  left join refund_requests r on e.kind='REFUND_PAID' and r.refund_id=e.source_id
  where e.kind in ('REFUND_PAID','UNALLOCATED_BANK_IN') and e.posting_date between $1::date and $2::date
),
         sales_cf as (
           select
             coalesce(sum(o.subtotal_minor), 0) as gross_sales_subtotal_minor,
             coalesce(sum(o.discount_minor), 0) as coupon_discount_minor,
             coalesce(sum(p.amount_minor), 0) as net_cash_in_minor,
             coalesce(sum(p.amount_minor) filter (where p.method = 'CASH'), 0) as cash_in_minor,
             coalesce(sum(p.amount_minor) filter (where p.method = 'BANK'), 0) as bank_in_minor
           from payments p
           join orders o on o.id = p.order_id
           left join journal_entries e on e.kind = 'SALE' and e.source_id = p.id
           where o.status = 'FULFILLED'
             and coalesce(e.posting_date, (p.created_at at time zone 'Asia/Taipei')::date) >= $1::date
             and coalesce(e.posting_date, (p.created_at at time zone 'Asia/Taipei')::date) <= $2::date
         ),
         payroll_cf as (
           select
             coalesce(sum(pp.amount_minor), 0) as payroll_paid_out_minor
           from payroll_payments pp
           left join journal_entries e on e.kind = 'SALARY_PAID' and e.source_id = pp.id
           where coalesce(e.posting_date, (pp.paid_at at time zone 'Asia/Taipei')::date) >= $1::date
             and coalesce(e.posting_date, (pp.paid_at at time zone 'Asia/Taipei')::date) <= $2::date
         )
         select
           rev.recognized_revenue_minor,
           rev.attended_revenue_minor,
           rev.no_show_revenue_minor,
           rev.late_cancel_revenue_minor,
  case when $3='POSTING' then posted.session_cost else sess_cost.service_cost end teacher_session_cost_minor,
  posted.base_adj posted_base_adj,
           base_adj.adjustments,base_adj.base_items,
           sales_cf.gross_sales_subtotal_minor,
           sales_cf.coupon_discount_minor,
           sales_cf.net_cash_in_minor,
           sales_cf.cash_in_minor,
           sales_cf.bank_in_minor,
  refund_cf.*, payroll_cf.payroll_paid_out_minor
from rev, posted, sess_cost, base_adj, sales_cf, payroll_cf, refund_cf`,
        from,
        to,
        basis,
        baseBasis,
      );

      const recognizedRevenue = toBigInt(row.recognized_revenue_minor);
      const attendedRevenue = toBigInt(row.attended_revenue_minor);
      const noShowRevenue = toBigInt(row.no_show_revenue_minor);
      const lateCancelRevenue = toBigInt(row.late_cancel_revenue_minor);
      const otherRevenue =
        recognizedRevenue - attendedRevenue - noShowRevenue - lateCancelRevenue;

      const teacherSessionCost = toBigInt(row.teacher_session_cost_minor);
      let teacherBaseAndAdj = toBigInt(
        baseBasis === "POSTING" ? row.posted_base_adj : row.adjustments,
      );
      let prorated = false;
      for (const item of row.base_items ?? []) {
        // Differences of cumulative integer allocations preserve every cent
        // when individually queried dates are added back together.
        const amount = toBigInt(item.amount),
          days = BigInt(item.days);
        const through = (n: bigint) =>
          n === 0n ? 0n : allocate(amount, n, days);
        const start = BigInt(item.start),
          end = BigInt(item.end);
        teacherBaseAndAdj += through(end) - through(start);
        prorated ||= start > 0n || end < days;
      }
      const totalPayrollCost = teacherSessionCost + teacherBaseAndAdj;
      const grossProfit = recognizedRevenue - totalPayrollCost;
      const grossMarginBps = ratioBps(grossProfit, recognizedRevenue);

      const grossSalesSubtotal = toBigInt(row.gross_sales_subtotal_minor);
      const couponDiscount = toBigInt(row.coupon_discount_minor);
      const netCashIn = toBigInt(row.net_cash_in_minor);
      const cashIn = toBigInt(row.cash_in_minor);
      const bankIn = toBigInt(row.bank_in_minor);
      const payrollPaidOut = toBigInt(row.payroll_paid_out_minor);
      const unallocatedIn = toBigInt(row.unallocated_in),
        cardOut = toBigInt(row.card_out),
        unallocatedOut = toBigInt(row.unallocated_out),
        bankOut = toBigInt(row.bank_out);

      return {
        from,
        to,
        basis,
        base_and_adjustment_basis: baseBasis,
        posted_base_and_adj_minor: toBigInt(row.posted_base_adj).toString(),
        base_salary_prorated: prorated,
        recognized_revenue_minor: recognizedRevenue.toString(),
        attended_revenue_minor: attendedRevenue.toString(),
        no_show_revenue_minor: noShowRevenue.toString(),
        late_cancel_revenue_minor: lateCancelRevenue.toString(),
        other_revenue_minor: otherRevenue.toString(),
        teacher_session_cost_minor: teacherSessionCost.toString(),
        teacher_base_and_adj_minor: teacherBaseAndAdj.toString(),
        total_payroll_cost_minor: totalPayrollCost.toString(),
        gross_profit_minor: grossProfit.toString(),
        gross_margin_bps: grossMarginBps,
        cash_flow_memo: {
          gross_sales_subtotal_minor: grossSalesSubtotal.toString(),
          coupon_discount_minor: couponDiscount.toString(),
          net_cash_in_minor: netCashIn.toString(),
          cash_in_minor: cashIn.toString(),
          bank_in_minor: bankIn.toString(),
          payroll_paid_out_minor: payrollPaidOut.toString(),
          unallocated_bank_in_minor: unallocatedIn.toString(),
          card_refunds_paid_minor: cardOut.toString(),
          unallocated_refunds_paid_minor: unallocatedOut.toString(),
          bank_refunds_paid_minor: bankOut.toString(),
          refunds_paid_out_minor: (cardOut + unallocatedOut).toString(),
          net_bank_movement_minor: (
            bankIn +
            unallocatedIn -
            bankOut -
            payrollPaidOut
          ).toString(),
        },
      };
    },
  );

  // 3. Deferred Revenue Rollforward (預收款／遞延收入調節表)
  route(
    "GET",
    "/admin/erp/deferred-rollforward",
    "ADMIN",
    rangeSchema,
    async ({ s }, b) => {
      const { from, to, today } = await resolveDateRange(s, b);
      const includeLive = to >= today;

      const row = await s.one(
        `with def_lines as (
           select
             e.posting_date,
             e.kind,
             l.account,
             (l.credit_minor - l.debit_minor) as credit_net
           from journal_entries e
           join journal_lines l on l.entry_id = e.id
           where l.account in ('AVAILABLE', 'RESERVED')
             and e.posting_date <= $2::date
         ),
         book as (
           select
             coalesce(sum(credit_net) filter (where posting_date < $1::date and account = 'AVAILABLE'), 0) as opening_available_minor,
             coalesce(sum(credit_net) filter (where posting_date < $1::date and account = 'RESERVED'), 0) as opening_reserved_minor,
             coalesce(sum(credit_net) filter (where posting_date >= $1::date and kind = 'SALE'), 0) as additions_sales_minor,
             coalesce(sum(credit_net) filter (where posting_date >= $1::date and kind in ('IMPORT', 'IMPORT_RESERVED', 'ROLLBACK', 'OPENING', 'MIGRATION')), 0) as additions_opening_migration_minor,
             coalesce(sum(-credit_net) filter (where posting_date >= $1::date and kind in ('ATTENDED', 'NO_SHOW', 'LATE_CANCEL')), 0) as deductions_revenue_minor,
             coalesce(sum(-credit_net) filter (where posting_date >= $1::date and kind in ('EXPIRY', 'RESTORE')), 0) as deductions_expiry_hold_minor,
coalesce(sum(-credit_net) filter(where posting_date >= $1::date and kind='REFUND_APPROVE'),0) as deductions_refund_minor,
             coalesce(sum(credit_net) filter (where posting_date >= $1::date and kind not in ('REFUND_APPROVE','SALE', 'IMPORT', 'IMPORT_RESERVED', 'ROLLBACK', 'OPENING', 'MIGRATION', 'ATTENDED', 'NO_SHOW', 'LATE_CANCEL', 'EXPIRY', 'RESTORE')), 0) as other_adjustments_minor,
             coalesce(sum(credit_net) filter (where account = 'AVAILABLE'), 0) as closing_available_minor,
             coalesce(sum(credit_net) filter (where account = 'RESERVED'), 0) as closing_reserved_minor
           from def_lines
         ),
         transfers as (
           select
             coalesce(sum(amount_minor), 0) as internal_transfers_volume_minor
           from card_transfers
           where (created_at at time zone 'Asia/Taipei')::date >= $1::date
             and (created_at at time zone 'Asia/Taipei')::date <= $2::date
         ),
         live as (
           select
             coalesce(sum(available_value_minor + reserved_value_minor), 0) as live_cards_total_minor
           from student_cards
           where status <> 'VOIDED'
         )
         select
           book.*,
           transfers.internal_transfers_volume_minor,
           live.live_cards_total_minor
         from book, transfers, live`,
        from,
        to,
      );

      const openingAvailable = toBigInt(row.opening_available_minor);
      const openingReserved = toBigInt(row.opening_reserved_minor);
      const openingTotal = openingAvailable + openingReserved;

      const additionsSales = toBigInt(row.additions_sales_minor);
      const additionsOpeningMigration = toBigInt(
        row.additions_opening_migration_minor,
      );
      const deductionsRevenue = toBigInt(row.deductions_revenue_minor);
      const deductionsExpiryHold = toBigInt(row.deductions_expiry_hold_minor);
      const otherAdjustments = toBigInt(row.other_adjustments_minor);
      const internalTransfersVolume = toBigInt(
        row.internal_transfers_volume_minor,
      );

      const closingAvailable = toBigInt(row.closing_available_minor);
      const closingReserved = toBigInt(row.closing_reserved_minor);
      const closingTotal = closingAvailable + closingReserved;

      const liveCardsTotal = includeLive
        ? toBigInt(row.live_cards_total_minor)
        : null;
      const variance =
        liveCardsTotal !== null ? closingTotal - liveCardsTotal : null;

      return {
        from,
        to,
        taipei_today: today,
        as_of_today: includeLive,
        opening_available_minor: openingAvailable.toString(),
        opening_reserved_minor: openingReserved.toString(),
        opening_total_minor: openingTotal.toString(),
        additions_sales_minor: additionsSales.toString(),
        additions_opening_migration_minor: additionsOpeningMigration.toString(),
        deductions_revenue_minor: deductionsRevenue.toString(),
        deductions_expiry_hold_minor: deductionsExpiryHold.toString(),
        deductions_refund_minor: toBigInt(
          row.deductions_refund_minor,
        ).toString(),
        other_adjustments_minor: otherAdjustments.toString(),
        internal_transfers_volume_minor: internalTransfersVolume.toString(),
        closing_available_minor: closingAvailable.toString(),
        closing_reserved_minor: closingReserved.toString(),
        closing_total_minor: closingTotal.toString(),
        live_cards_total_minor:
          liveCardsTotal !== null ? liveCardsTotal.toString() : null,
        variance_minor: variance !== null ? variance.toString() : null,
      };
    },
  );

  // 4. Deferred Revenue Aging (預收款到期帳齡分析表)
  route("GET", "/admin/erp/aging", "ADMIN", rangeSchema, async ({ s }, b) => {
    // Validate optional range params if supplied, while aging is always anchored to Taipei today.
    if (b.from || b.to) await resolveDateRange(s, b);

    const rows = await s.rows(
      `with today_ref as (
         select (current_timestamp at time zone 'Asia/Taipei')::date as as_of_date
       ),
       classified as (
         select
           case
             when c.status = 'EXPIRED' then 'EXPIRED'
             when c.status = 'PENDING_ACTIVATION' then
               case
                 when c.activate_by is not null and (c.activate_by at time zone 'Asia/Taipei')::date < t.as_of_date then 'EXPIRED'
                 else 'UNACTIVATED'
               end
             when c.expires_at is null then 'DUE_OVER_180'
             when maturity.days_left < 0 then 'EXPIRED'
             when maturity.days_left <= 30 then 'DUE_30'
             when maturity.days_left <= 90 then 'DUE_31_90'
             when maturity.days_left <= 180 then 'DUE_91_180'
             else 'DUE_OVER_180'
           end as bucket,
           c.status='FROZEN' as frozen,
           c.balance_points,
           c.reserved_points,
           c.available_value_minor,
           c.reserved_value_minor
         from student_cards c
         cross join today_ref t
         left join card_freezes f on f.card_id=c.id and f.status='ACTIVE'
         cross join lateral (
           -- Old expiry already includes the unused validity at the start of the freeze.
           -- A delayed resume job must not classify a still-frozen card as expired.
           select case when c.status='FROZEN' then
             greatest(0,((f.old_expiry+(f.planned_resume_at-f.frozen_at)) at time zone 'Asia/Taipei')::date-t.as_of_date)
             else (c.expires_at at time zone 'Asia/Taipei')::date-t.as_of_date end days_left
         ) maturity
         where c.status <> 'VOIDED'
           and (
             c.balance_points > 0
             or c.reserved_points > 0
             or c.available_value_minor > 0
             or c.reserved_value_minor > 0
           )
       )
       select
         (select as_of_date from today_ref) as as_of_date,
         (select coalesce(sum(available_value_minor+reserved_value_minor),0)
            from student_cards where status<>'VOIDED') live_cards_total_minor,
         b.bucket,
         count(c.bucket)::bigint as card_count,
         count(*) filter(where c.frozen) as frozen_count,
         coalesce(sum(c.available_value_minor+c.reserved_value_minor) filter(where c.frozen),0) as frozen_value,
         coalesce(sum(c.balance_points), 0) as available_points,
         coalesce(sum(c.reserved_points), 0) as reserved_points,
         coalesce(sum(c.available_value_minor), 0) as available_value_minor,
         coalesce(sum(c.reserved_value_minor), 0) as reserved_value_minor
       from unnest(array['EXPIRED','DUE_30','DUE_31_90','DUE_91_180','DUE_OVER_180','UNACTIVATED']) with ordinality as b(bucket, ord)
       left join classified c on c.bucket = b.bucket
       group by b.bucket, b.ord
       order by b.ord asc`,
    );

    const asOfDate = rows.length > 0 ? String(rows[0].as_of_date) : "";
    let totalCardCount = 0;
    let totalAvailablePoints = 0n;
    let totalReservedPoints = 0n;
    let totalAvailableValue = 0n;
    let totalReservedValue = 0n;

    const rawBuckets = rows.map((r) => {
      const bucket = String(r.bucket) as AgingBucketCode;
      const cardCount = toCount(r.card_count);
      const availablePoints = toBigInt(r.available_points);
      const reservedPoints = toBigInt(r.reserved_points);
      const availableValue = toBigInt(r.available_value_minor);
      const reservedValue = toBigInt(r.reserved_value_minor);
      const totalValue = availableValue + reservedValue;

      totalCardCount += cardCount;
      totalAvailablePoints += availablePoints;
      totalReservedPoints += reservedPoints;
      totalAvailableValue += availableValue;
      totalReservedValue += reservedValue;

      return {
        bucket,
        label: AGING_LABELS[bucket],
        cardCount,
        availablePoints,
        reservedPoints,
        availableValue,
        reservedValue,
        totalValue,
      };
    });

    const grandTotalValue = totalAvailableValue + totalReservedValue;
    const liveValue = toBigInt(rows[0].live_cards_total_minor);

    const buckets = rawBuckets.map((item) => ({
      bucket: item.bucket,
      label: item.label,
      card_count: item.cardCount,
      available_points: item.availablePoints.toString(),
      reserved_points: item.reservedPoints.toString(),
      available_value_minor: item.availableValue.toString(),
      reserved_value_minor: item.reservedValue.toString(),
      total_value_minor: item.totalValue.toString(),
      share_bps: ratioBps(item.totalValue, grandTotalValue),
    }));

    return {
      as_of_date: asOfDate,
      buckets,
      live_cards_total_minor: liveValue.toString(),
      variance_minor: (grandTotalValue - liveValue).toString(),
      // Informational subset of the six buckets, never added again to totals.
      frozen_summary: {
        label: "凍結展延中",
        card_count: rows.reduce((n, r) => n + toCount(r.frozen_count), 0),
        total_value_minor: rows
          .reduce((n, r) => n + toBigInt(r.frozen_value), 0n)
          .toString(),
      },
      totals: {
        card_count: totalCardCount,
        available_points: totalAvailablePoints.toString(),
        reserved_points: totalReservedPoints.toString(),
        available_value_minor: totalAvailableValue.toString(),
        reserved_value_minor: totalReservedValue.toString(),
        total_value_minor: grandTotalValue.toString(),
        share_bps: grandTotalValue > 0n ? 10000 : 0,
      },
    };
  });

  // 5. General Ledger / Voucher Inquiry (明細分類帳與傳票查詢)
  route("GET", "/admin/erp/ledger", "ADMIN", ledgerSchema, async ({ s }, b) => {
    const { from, to } = await resolveDateRange(s, b);
    const account = b.account ?? null;
    const kind = b.kind ?? null;
    const limit = b.limit ?? 200;
    const fetchLimit = limit + 1;

    if (account !== null) {
      const meta = accountMeta(account);
      const debitNormal = meta.normal_side === "DEBIT";

      const rows = await s.rows(
        `with scoped as (
           select
             e.id as entry_id,
             e.posting_date,
             e.created_at,
             e.kind,
             e.source_id,
             l.id as line_id,
             l.account,
             l.debit_minor,
             l.credit_minor,
             case when $5::boolean then l.debit_minor - l.credit_minor else l.credit_minor - l.debit_minor end as signed_delta
           from journal_entries e
           join journal_lines l on l.entry_id = e.id
           where l.account = $3
             and e.posting_date <= $2::date
         ),
         opening as (
           select coalesce(sum(signed_delta) filter (where posting_date < $1::date), 0) as opening_balance_minor
           from scoped
         ),
         running as (
           select
             entry_id,
             posting_date,
             created_at,
             kind,
             source_id,
             line_id,
             account,
             debit_minor,
             credit_minor,
             sum(signed_delta) over (
               order by posting_date asc, created_at asc, entry_id asc, debit_minor desc, line_id asc
               rows between unbounded preceding and current row
             ) as running_balance_minor
           from scoped
         )
         select
           o.opening_balance_minor,
           r.entry_id,
           r.posting_date,
           r.created_at,
           r.kind,
           r.source_id,
           r.account,
           r.debit_minor,
           r.credit_minor,
           r.running_balance_minor
         from opening o
         left join (
           select *
           from running
           where posting_date >= $1::date
             and ($4::text is null or kind = $4)
           order by posting_date asc, created_at asc, entry_id asc, debit_minor desc, line_id asc
           limit $6
         ) r on true`,
        from,
        to,
        account,
        kind,
        debitNormal,
        fetchLimit,
      );

      const openingBalance =
        rows.length > 0 ? toBigInt(rows[0].opening_balance_minor) : 0n;
      const matched = rows.filter((r) => r.entry_id !== null);
      const truncated = matched.length > limit;
      const sliced = truncated ? matched.slice(0, limit) : matched;

      return {
        from,
        to,
        account,
        account_name: meta.name,
        normal_side: meta.normal_side,
        kind,
        limit,
        truncated,
        opening_balance_minor: openingBalance.toString(),
        entries: sliced.map((r) => ({
          entry_id: String(r.entry_id),
          posting_date: String(r.posting_date),
          created_at: toIsoTimestamp(r.created_at),
          kind: String(r.kind),
          source_id: String(r.source_id),
          account: String(r.account),
          account_name: accountMeta(String(r.account)).name,
          debit_minor: toBigInt(r.debit_minor).toString(),
          credit_minor: toBigInt(r.credit_minor).toString(),
          running_balance_minor: toBigInt(r.running_balance_minor).toString(),
        })),
      };
    }

    const rows = await s.rows(
      `select
         e.id as entry_id,
         e.posting_date,
         e.created_at,
         e.kind,
         e.source_id,
         l.account,
         l.debit_minor,
         l.credit_minor
       from journal_entries e
       join journal_lines l on l.entry_id = e.id
       where e.posting_date >= $1::date
         and e.posting_date <= $2::date
         and ($3::text is null or e.kind = $3)
       order by e.posting_date asc, e.created_at asc, e.id asc, l.debit_minor desc, l.id asc
       limit $4`,
      from,
      to,
      kind,
      fetchLimit,
    );

    const truncated = rows.length > limit;
    const sliced = truncated ? rows.slice(0, limit) : rows;

    return {
      from,
      to,
      account: null,
      account_name: null,
      normal_side: null,
      kind,
      limit,
      truncated,
      opening_balance_minor: null,
      entries: sliced.map((r) => {
        const code = String(r.account);
        return {
          entry_id: String(r.entry_id),
          posting_date: String(r.posting_date),
          created_at: toIsoTimestamp(r.created_at),
          kind: String(r.kind),
          source_id: String(r.source_id),
          account: code,
          account_name: accountMeta(code).name,
          debit_minor: toBigInt(r.debit_minor).toString(),
          credit_minor: toBigInt(r.credit_minor).toString(),
          running_balance_minor: null,
        };
      }),
    };
  });
}
