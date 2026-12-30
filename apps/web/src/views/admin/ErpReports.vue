<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { formatUnits } from '@booking/shared'
import { get } from '../../api/client'
import type {
  Card,
  ErpAging,
  ErpDeferredRollforward,
  ErpIncomeStatement,
  ErpLedger,
  ErpTrialBalance,
} from '../../api/types'
import Empty from '../../components/Empty.vue'
import Feedback from '../../components/Feedback.vue'
import { downloadCsv } from '../../lib/export'
import { bpsPercent, dateTime, money, points, shortId, statusLabel, today } from '../../lib/format'
import { useAction } from '../../lib/state'

type ReportTab = 'trial-balance' | 'income-statement' | 'deferred-rollforward' | 'aging' | 'ledger'

const tabs: { key: ReportTab; label: string }[] = [
  { key: 'trial-balance', label: '試算表' },
  { key: 'income-statement', label: '損益與毛利表' },
  { key: 'deferred-rollforward', label: '預收款調節表' },
  { key: 'aging', label: '預收款到期帳齡' },
  { key: 'ledger', label: '明細分類帳' },
]

const accountOptions = [
  { code: 'CASH', name: '現金' },
  { code: 'BANK', name: '銀行存款' },
  { code: 'AVAILABLE', name: '預收課程款（可用）' },
  { code: 'RESERVED', name: '預收課程款（預約保留）' },
  { code: 'EXPIRY_HOLD', name: '逾期預收暫估負債' },
  { code: 'REFUND_PAYABLE', name: '應付退款' },
  { code: 'PAYABLE', name: '應付薪資' },
  { code: 'OPENING', name: '期初開帳結轉' },
  { code: 'REVENUE', name: '課程認列收入' },
  { code: 'ADJUSTMENT', name: '點數調整損益' },
  { code: 'PAYROLL', name: '師資薪資費用' },
]

const kindOptions = [
  'SALE', 'BOOK', 'CANCELLED', 'ATTENDED', 'NO_SHOW', 'LATE_CANCEL',
  'EXPIRY', 'RESTORE', 'REFUND_APPROVE', 'REFUND_PAID', 'ADJUST', 'ADJUST_REVERSAL', 'IMPORT', 'IMPORT_RESERVED',
  'ROLLBACK', 'OPENING', 'MIGRATION', 'SALARY', 'SALARY_PAID',
]

const nowDate = today()
const tab = ref<ReportTab>('trial-balance')
const from = ref(nowDate.slice(0, 7) + '-01')
const to = ref(nowDate)
const ledgerAccount = ref('')
const ledgerKind = ref('')
const ledgerLimit = ref(200)

const trialBalance = ref<ErpTrialBalance>()
const basis = ref<'POSTING' | 'SERVICE'>('POSTING')
const incomeStatement = ref<ErpIncomeStatement>()
const rollforward = ref<ErpDeferredRollforward>()
const aging = ref<ErpAging>()
const frozenPoints = ref<string>()
const ledger = ref<ErpLedger>()

const { busy, error, notice, run } = useAction()

const currentTabLabel = computed(() => tabs.find(item => item.key === tab.value)?.label ?? '')

function setRange(preset: 'month' | 'last-month' | 'quarter' | 'year') {
  const current = today()
  const [year, month] = current.split('-').map(Number)
  if (preset === 'month') {
    from.value = `${year}-${String(month).padStart(2, '0')}-01`
    to.value = current
  } else if (preset === 'last-month') {
    const start = new Date(Date.UTC(year, month - 2, 1))
    const end = new Date(Date.UTC(year, month - 1, 0))
    from.value = start.toISOString().slice(0, 10)
    to.value = end.toISOString().slice(0, 10)
  } else if (preset === 'quarter') {
    const qStart = Math.floor((month - 1) / 3) * 3 + 1
    from.value = `${year}-${String(qStart).padStart(2, '0')}-01`
    to.value = current
  } else {
    from.value = `${year}-01-01`
    to.value = current
  }
  void load()
}

function queryString(extra: Record<string, string | number | undefined> = {}) {
  const params = new URLSearchParams()
  if (from.value) params.set('from', from.value)
  if (to.value) params.set('to', to.value)
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== '') params.set(k, String(v))
  }
  const qs = params.toString()
  return qs ? '?' + qs : ''
}

function load() {
  return run(async () => {
    if (from.value && to.value && from.value > to.value) {
      throw new Error('起始日期不可晚於結束日期。')
    }
    if (tab.value === 'trial-balance') {
      trialBalance.value = await get<ErpTrialBalance>('/admin/erp/trial-balance' + queryString())
    } else if (tab.value === 'income-statement') {
      incomeStatement.value = await get<ErpIncomeStatement>('/admin/erp/income-statement' + queryString({ basis: basis.value }))
    } else if (tab.value === 'deferred-rollforward') {
      rollforward.value = await get<ErpDeferredRollforward>('/admin/erp/deferred-rollforward' + queryString())
    } else if (tab.value === 'aging') {
      const report = await get<ErpAging>('/admin/erp/aging' + queryString())
      aging.value = report
      const frozen = report.frozen_summary
      frozenPoints.value = frozen?.available_points
      if (frozen?.card_count && frozenPoints.value === undefined) {
        // The aging response includes count and value. Reconcile the point subtotal
        // against the same population before showing it beside the report.
        const cards = await get<Card[]>('/admin/cards').catch(() => undefined)
        const live = cards?.filter(card => card.status === 'FROZEN')
        if (live?.length === frozen.card_count && live.reduce((sum, card) => sum + BigInt(card.available_value_minor) + BigInt(card.reserved_value_minor), 0n) === BigInt(frozen.total_value_minor)) {
          frozenPoints.value = live.reduce((sum, card) => sum + BigInt(card.balance_points) + BigInt(card.reserved_points), 0n).toString()
        }
      }
    } else {
      ledger.value = await get<ErpLedger>(
        '/admin/erp/ledger' + queryString({
          account: ledgerAccount.value || undefined,
          kind: ledgerKind.value || undefined,
          limit: ledgerLimit.value,
        }),
      )
    }
  })
}

function switchTab(next: ReportTab) {
  tab.value = next
  void load()
}

function printReport() {
  window.print()
}

function exportCsv() {
  const num = (v: string) => formatUnits(BigInt(v))
  if (tab.value === 'trial-balance' && trialBalance.value) {
    const r = trialBalance.value
    downloadCsv(
      `erp-trial-balance-${r.from}_${r.to}.csv`,
      ['科目代碼', '科目名稱', '類別', '期初借方（元）', '期初貸方（元）', '本期借方（元）', '本期貸方（元）', '期末借方（元）', '期末貸方（元）'],
      [
        ...r.accounts.map(a => [
          a.account, a.name, statusLabel(a.category),
          num(a.opening_debit_minor), num(a.opening_credit_minor),
          num(a.period_debit_minor), num(a.period_credit_minor),
          num(a.closing_debit_minor), num(a.closing_credit_minor),
        ]),
        [
          'TOTAL', '合計', r.balanced ? '借貸平衡' : '借貸異常',
          num(r.totals.opening_debit_minor), num(r.totals.opening_credit_minor),
          num(r.totals.period_debit_minor), num(r.totals.period_credit_minor),
          num(r.totals.closing_debit_minor), num(r.totals.closing_credit_minor),
        ],
      ],
    )
    return
  }
  if (tab.value === 'income-statement' && incomeStatement.value) {
    const r = incomeStatement.value
    downloadCsv(
      `erp-income-statement-${r.from}_${r.to}.csv`,
      ['區塊', '項目', '金額（元）／比率'],
      [
        ['營業收入', '出席認列收入', num(r.attended_revenue_minor)],
        ['營業收入', '未到認列收入', num(r.no_show_revenue_minor)],
        ['營業收入', '逾期取消認列收入', num(r.late_cancel_revenue_minor)],
        ['營業收入', '其他認列收入', num(r.other_revenue_minor)],
        ['營業收入', '認列課程收入小計', num(r.recognized_revenue_minor)],
        ['師資成本', '場次課酬快照', num(r.teacher_session_cost_minor)],
        ['師資成本', '底薪與薪資調整', num(r.teacher_base_and_adj_minor)],
        ['師資成本', '師資成本合計', num(r.total_payroll_cost_minor)],
        ['毛利彙總', '營業毛利', num(r.gross_profit_minor)],
        ['毛利彙總', '毛利率', bpsPercent(r.gross_margin_bps)],
        ['現金流備查', '售卡原價總額', num(r.cash_flow_memo.gross_sales_subtotal_minor)],
        ['現金流備查', '折價券折讓', num(r.cash_flow_memo.coupon_discount_minor)],
        ['現金流備查', '實收現金', num(r.cash_flow_memo.cash_in_minor)],
        ['現金流備查', '實收銀行轉帳', num(r.cash_flow_memo.bank_in_minor)],
        ['現金流備查', '實收合計', num(r.cash_flow_memo.net_cash_in_minor)],
        ['現金流備查', '實發薪資流出', num(r.cash_flow_memo.payroll_paid_out_minor)],
        ['現金流備查', '實際退款流出', num(r.cash_flow_memo.refunds_paid_out_minor ?? '0')],
        ['現金流備查', '未歸屬銀行入帳', num(r.cash_flow_memo.unallocated_bank_in_minor)],
        ['現金流備查', '課卡已退款', num(r.cash_flow_memo.card_refunds_paid_minor)],
        ['現金流備查', '未歸屬入帳已退款', num(r.cash_flow_memo.unallocated_refunds_paid_minor)],
        ['現金流備查', '銀行淨流量', num(r.cash_flow_memo.net_bank_movement_minor)],
      ],
    )
    return
  }
  if (tab.value === 'deferred-rollforward' && rollforward.value) {
    const r = rollforward.value
    downloadCsv(
      `erp-deferred-rollforward-${r.from}_${r.to}.csv`,
      ['調節項目', '金額（元）'],
      [
        ['期初預收（可用）', num(r.opening_available_minor)],
        ['期初預收（預約保留）', num(r.opening_reserved_minor)],
        ['期初預收合計', num(r.opening_total_minor)],
        ['＋ 本期售卡新增', num(r.additions_sales_minor)],
        ['＋ 期初開帳／系統轉移', num(r.additions_opening_migration_minor)],
        ['－ 認列轉課程收入', num(r.deductions_revenue_minor)],
        ['－ 逾期暫估移出（淨額）', num(r.deductions_expiry_hold_minor)],
        ['－ 核准退款移出', num(r.deductions_refund_minor ?? '0')],
        ['± 其他調整', num(r.other_adjustments_minor)],
        ['期末預收（可用）', num(r.closing_available_minor)],
        ['期末預收（預約保留）', num(r.closing_reserved_minor)],
        ['期末預收合計', num(r.closing_total_minor)],
        ['內部結轉／轉讓備查（淨影響 0）', num(r.internal_transfers_volume_minor)],
        ['即時課卡總值', r.live_cards_total_minor != null ? num(r.live_cards_total_minor) : ''],
        ['帳實差異', r.variance_minor != null ? num(r.variance_minor) : ''],
      ],
    )
    return
  }
  if (tab.value === 'aging' && aging.value) {
    const r = aging.value
    downloadCsv(
      `erp-aging-${r.as_of_date}.csv`,
      ['帳齡分組', '卡數', '可用點數', '保留點數', '可用金額（元）', '保留金額（元）', '合計金額（元）', '占比'],
      [
        ...r.buckets.map(b => [
          b.label, String(b.card_count), num(b.available_points), num(b.reserved_points),
          num(b.available_value_minor), num(b.reserved_value_minor), num(b.total_value_minor), bpsPercent(b.share_bps),
        ]),
        [
          '合計', String(r.totals.card_count), num(r.totals.available_points), num(r.totals.reserved_points),
          num(r.totals.available_value_minor), num(r.totals.reserved_value_minor), num(r.totals.total_value_minor), bpsPercent(r.totals.share_bps),
        ],
      ],
    )
    return
  }
  if (tab.value === 'ledger' && ledger.value) {
    const r = ledger.value
    downloadCsv(
      `erp-ledger-${r.from}_${r.to}.csv`,
      ['過帳日', '建立時間', '傳票類型', '科目代碼', '科目名稱', '借方（元）', '貸方（元）', '累計餘額（元）', '來源 ID'],
      r.entries.map(e => [
        e.posting_date, dateTime(e.created_at), statusLabel(e.kind), e.account, e.account_name,
        num(e.debit_minor), num(e.credit_minor),
        e.running_balance_minor != null ? num(e.running_balance_minor) : '',
        e.source_id,
      ]),
    )
  }
}

const barWidth = (bps: number) => Math.min(100, Math.max(0, Math.round(bps / 100))) + '%'

onMounted(load)
</script>

<template>
  <div class="tabs no-print">
    <button v-for="item in tabs" :key="item.key" type="button" :class="{ active: tab === item.key }" @click="switchTab(item.key)">{{ item.label }}</button>
  </div>

  <section class="panel stack no-print">
    <div class="section-head">
      <div class="actions">
        <button type="button" class="secondary small" @click="setRange('month')">本月</button>
        <button type="button" class="secondary small" @click="setRange('last-month')">上月</button>
        <button type="button" class="secondary small" @click="setRange('quarter')">本季</button>
        <button type="button" class="secondary small" @click="setRange('year')">今年</button>
      </div>
      <div class="actions">
        <button type="button" class="secondary small" :disabled="busy" @click="exportCsv">匯出目前報表 CSV</button>
        <button type="button" class="secondary small" :disabled="busy" @click="printReport">列印 / 存成 PDF</button>
      </div>
    </div>
    <form class="actions form-actions" @submit.prevent="load">
      <label>起始日期（台北）<input v-model="from" type="date" /></label>
      <label>截止日期（台北）<input v-model="to" type="date" /></label>
      <template v-if="tab === 'ledger'">
        <label>會計科目
          <select v-model="ledgerAccount">
            <option value="">全部科目</option>
            <option v-for="acc in accountOptions" :key="acc.code" :value="acc.code">{{ acc.code }} · {{ acc.name }}</option>
          </select>
        </label>
        <label>傳票類型
          <select v-model="ledgerKind">
            <option value="">全部類型</option>
            <option v-for="k in kindOptions" :key="k" :value="k">{{ statusLabel(k) }}（{{ k }}）</option>
          </select>
        </label>
        <label>筆數上限
          <select v-model.number="ledgerLimit">
            <option :value="100">100 筆</option>
            <option :value="200">200 筆</option>
            <option :value="500">500 筆</option>
            <option :value="1000">1,000 筆</option>
          </select>
        </label>
      </template>
      <button type="submit" class="primary" :disabled="busy">查詢</button>
    </form>
  </section>

  <Feedback :busy="busy" :error="error" :notice="notice" />

  <div class="print-only">
    <h2>ERP 財務報表 — {{ currentTabLabel }}</h2>
    <p class="quiet">查詢區間：{{ from }} ～ {{ to }}（台北時間）</p>
  </div>

  <!-- 1. 試算表 -->
  <section v-if="tab === 'trial-balance' && trialBalance" class="panel stack">
    <div class="section-head">
      <div>
        <h2>試算表（Trial Balance）</h2>
        <p class="quiet">期間：{{ trialBalance.from }} ～ {{ trialBalance.to }}</p>
      </div>
      <span class="badge" :class="trialBalance.balanced ? 'good' : 'bad'">
        {{ trialBalance.balanced ? '借貸平衡' : '借貸異常' }}
      </span>
    </div>
    <Empty v-if="!trialBalance.accounts.length" text="此期間尚無會計分錄" />
    <div v-else class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>科目代碼</th>
            <th>科目名稱</th>
            <th>類別</th>
            <th class="num">期初借方</th>
            <th class="num">期初貸方</th>
            <th class="num">本期借方</th>
            <th class="num">本期貸方</th>
            <th class="num">期末借方</th>
            <th class="num">期末貸方</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="acc in trialBalance.accounts" :key="acc.account">
            <td><code>{{ acc.account }}</code></td>
            <td>{{ acc.name }}</td>
            <td>{{ statusLabel(acc.category) }}</td>
            <td class="num">{{ money(acc.opening_debit_minor) }}</td>
            <td class="num">{{ money(acc.opening_credit_minor) }}</td>
            <td class="num">{{ money(acc.period_debit_minor) }}</td>
            <td class="num">{{ money(acc.period_credit_minor) }}</td>
            <td class="num">{{ money(acc.closing_debit_minor) }}</td>
            <td class="num">{{ money(acc.closing_credit_minor) }}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="total-row">
            <td colspan="3">合計</td>
            <td class="num">{{ money(trialBalance.totals.opening_debit_minor) }}</td>
            <td class="num">{{ money(trialBalance.totals.opening_credit_minor) }}</td>
            <td class="num">{{ money(trialBalance.totals.period_debit_minor) }}</td>
            <td class="num">{{ money(trialBalance.totals.period_credit_minor) }}</td>
            <td class="num">{{ money(trialBalance.totals.closing_debit_minor) }}</td>
            <td class="num">{{ money(trialBalance.totals.closing_credit_minor) }}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  </section>

  <!-- 2. 損益與毛利表 -->
  <section v-else-if="tab === 'income-statement'" class="stack">
    <label>損益口徑<select v-model="basis" :disabled="busy" @change="incomeStatement = undefined; load()">
      <option value="POSTING">會計過帳日</option><option value="SERVICE">實際授課日</option>
    </select></label>
    <template v-if="incomeStatement">
    <div class="panel stack">
      <div class="section-head">
        <div>
          <h2>損益與毛利表（Income Statement / P&amp;L）</h2>
          <p class="quiet">期間：{{ incomeStatement.from }} ～ {{ incomeStatement.to }} · {{ incomeStatement.basis === 'SERVICE' ? '實際授課日' : '會計過帳日' }}</p>
        </div>
      </div>
      <div class="metrics">
        <div><small class="quiet">認列課程收入</small><strong>{{ money(incomeStatement.recognized_revenue_minor) }}</strong></div>
        <div><small class="quiet">師資成本合計</small><strong>{{ money(incomeStatement.total_payroll_cost_minor) }}</strong></div>
        <div><small class="quiet">營業毛利</small><strong>{{ money(incomeStatement.gross_profit_minor) }}</strong></div>
        <div><small class="quiet">毛利率</small><strong>{{ bpsPercent(incomeStatement.gross_margin_bps) }}</strong></div>
      </div>
      <div class="table-scroll">
        <table>
          <thead><tr><th>會計項目</th><th class="num">金額</th></tr></thead>
          <tbody>
            <tr><td>　出席認列收入（ATTENDED）</td><td class="num">{{ money(incomeStatement.attended_revenue_minor) }}</td></tr>
            <tr><td>　未到認列收入（NO_SHOW）</td><td class="num">{{ money(incomeStatement.no_show_revenue_minor) }}</td></tr>
            <tr><td>　逾期取消認列收入（LATE_CANCEL）</td><td class="num">{{ money(incomeStatement.late_cancel_revenue_minor) }}</td></tr>
            <tr><td>　其他認列收入</td><td class="num">{{ money(incomeStatement.other_revenue_minor) }}</td></tr>
            <tr class="total-row"><td>認列課程收入小計</td><td class="num">{{ money(incomeStatement.recognized_revenue_minor) }}</td></tr>
            <tr><td>　場次課酬快照</td><td class="num">{{ money(incomeStatement.teacher_session_cost_minor) }}</td></tr>
            <tr><td>　底薪與薪資調整 <small v-if="incomeStatement.base_salary_prorated" class="quiet">已按重疊天數比例分攤</small></td><td class="num">{{ money(incomeStatement.teacher_base_and_adj_minor) }}</td></tr>
            <tr class="total-row"><td>師資成本合計</td><td class="num">{{ money(incomeStatement.total_payroll_cost_minor) }}</td></tr>
            <tr class="total-row"><td>營業毛利（毛利率 {{ bpsPercent(incomeStatement.gross_margin_bps) }}）</td><td class="num">{{ money(incomeStatement.gross_profit_minor) }}</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="panel stack">
      <h3>現金流備查（Cash Flow Memo）</h3>
      <p class="quiet">依實際收款與實際發薪統計，非權責發生制損益。</p>
      <div class="metrics">
        <div><small class="quiet">售卡原價總額</small><strong>{{ money(incomeStatement.cash_flow_memo.gross_sales_subtotal_minor) }}</strong></div>
        <div><small class="quiet">折價券折讓</small><strong>{{ money(incomeStatement.cash_flow_memo.coupon_discount_minor) }}</strong></div>
        <div><small class="quiet">實收現金</small><strong>{{ money(incomeStatement.cash_flow_memo.cash_in_minor) }}</strong></div>
        <div><small class="quiet">實收銀行轉帳</small><strong>{{ money(incomeStatement.cash_flow_memo.bank_in_minor) }}</strong></div>
        <div><small class="quiet">實收總額</small><strong>{{ money(incomeStatement.cash_flow_memo.net_cash_in_minor) }}</strong></div>
        <div><small class="quiet">實發薪資流出</small><strong>{{ money(incomeStatement.cash_flow_memo.payroll_paid_out_minor) }}</strong></div>
        <div><small class="quiet">實際退款流出</small><strong>{{ money(incomeStatement.cash_flow_memo.refunds_paid_out_minor ?? '0') }}</strong></div>
        <div><small class="quiet">未歸屬銀行入帳</small><strong>{{ money(incomeStatement.cash_flow_memo.unallocated_bank_in_minor) }}</strong></div>
        <div><small class="quiet">課卡已退款</small><strong>{{ money(incomeStatement.cash_flow_memo.card_refunds_paid_minor) }}</strong></div>
        <div><small class="quiet">未歸屬入帳已退款</small><strong>{{ money(incomeStatement.cash_flow_memo.unallocated_refunds_paid_minor) }}</strong></div>
        <div><small class="quiet">銀行淨流量</small><strong>{{ money(incomeStatement.cash_flow_memo.net_bank_movement_minor) }}</strong></div>
      </div>
    </div>
    </template>
  </section>

  <!-- 3. 預收款調節表 -->
  <section v-else-if="tab === 'deferred-rollforward' && rollforward" class="stack">
    <div class="panel stack">
      <div class="section-head">
        <div>
          <h2>預收款調節表（Deferred Revenue Rollforward）</h2>
          <p class="quiet">期間：{{ rollforward.from }} ～ {{ rollforward.to }}（基準今日：{{ rollforward.taipei_today }}）</p>
        </div>
      </div>
      <div class="table-scroll">
        <table>
          <thead><tr><th>調節項目</th><th class="num">金額</th></tr></thead>
          <tbody>
            <tr><td>　期初預收（可用 AVAILABLE）</td><td class="num">{{ money(rollforward.opening_available_minor) }}</td></tr>
            <tr><td>　期初預收（預約保留 RESERVED）</td><td class="num">{{ money(rollforward.opening_reserved_minor) }}</td></tr>
            <tr class="total-row"><td>期初預收總額</td><td class="num">{{ money(rollforward.opening_total_minor) }}</td></tr>
            <tr><td>＋ 本期售卡新增（SALE）</td><td class="num">{{ money(rollforward.additions_sales_minor) }}</td></tr>
            <tr><td>＋ 期初開帳／系統轉移</td><td class="num">{{ money(rollforward.additions_opening_migration_minor) }}</td></tr>
            <tr><td>－ 認列轉課程收入</td><td class="num">{{ money(rollforward.deductions_revenue_minor) }}</td></tr>
            <tr><td>－ 逾期暫估移出（淨額）</td><td class="num">{{ money(rollforward.deductions_expiry_hold_minor) }}</td></tr>
            <tr><td>－ 核准退款移出（REFUND_APPROVE）</td><td class="num">{{ money(rollforward.deductions_refund_minor ?? '0') }}</td></tr>
            <tr><td>± 其他調整</td><td class="num">{{ money(rollforward.other_adjustments_minor) }}</td></tr>
            <tr><td>　期末預收（可用 AVAILABLE）</td><td class="num">{{ money(rollforward.closing_available_minor) }}</td></tr>
            <tr><td>　期末預收（預約保留 RESERVED）</td><td class="num">{{ money(rollforward.closing_reserved_minor) }}</td></tr>
            <tr class="total-row"><td>＝ 期末預收總額</td><td class="num">{{ money(rollforward.closing_total_minor) }}</td></tr>
          </tbody>
        </table>
      </div>
      <div class="message">
        <strong>內部結轉／學員轉讓備查金額：</strong>{{ money(rollforward.internal_transfers_volume_minor) }}（僅於課卡間移轉，對預收負債淨影響恆為 NT$0）
      </div>
    </div>

    <div class="panel stack">
      <div class="section-head">
        <h3>即時帳實核對</h3>
        <template v-if="rollforward.as_of_today && rollforward.variance_minor !== null">
          <span class="badge" :class="BigInt(rollforward.variance_minor) === 0n ? 'good' : 'bad'">
            {{ BigInt(rollforward.variance_minor) === 0n ? '帳實相符' : '帳實差異警告' }}
          </span>
        </template>
      </div>
      <div v-if="rollforward.as_of_today && rollforward.live_cards_total_minor !== null && rollforward.variance_minor !== null" class="metrics">
        <div><small class="quiet">帳面期末預收</small><strong>{{ money(rollforward.closing_total_minor) }}</strong></div>
        <div><small class="quiet">即時有效課卡總值</small><strong>{{ money(rollforward.live_cards_total_minor) }}</strong></div>
        <div><small class="quiet">帳實差異（帳面 − 實卡）</small><strong>{{ money(rollforward.variance_minor) }}</strong></div>
      </div>
      <p v-else class="quiet">目前查詢為歷史區間（截止日早於台北今日 {{ rollforward.taipei_today }}），不與今日即時課卡餘額進行比對。</p>
    </div>
  </section>

  <!-- 4. 預收款到期帳齡 -->
  <section v-else-if="tab === 'aging' && aging" class="panel stack">
    <div v-if="aging.frozen_summary" class="message warning">
      <strong>凍結展延中課卡摘要</strong>
      <p>{{ aging.frozen_summary.card_count }} 張 · 預收 {{ money(aging.frozen_summary.total_value_minor) }}<template v-if="frozenPoints !== undefined"> · {{ points(frozenPoints) }}</template></p>
      <small>依預計解凍展延日納入帳齡總額，預收款已在各帳齡區間內計入。</small>
    </div>
    <div class="section-head">
      <div>
        <h2>預收款到期帳齡分析（Deferred Revenue Aging）</h2>
        <p class="quiet">快照基準日：{{ aging.as_of_date }}（台北今日）</p>
      </div>
    </div>
    <div class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>帳齡分組</th>
            <th class="num">卡數</th>
            <th class="num">可用點數</th>
            <th class="num">保留點數</th>
            <th class="num">可用金額</th>
            <th class="num">保留金額</th>
            <th class="num">合計金額</th>
            <th class="bar-cell">占比</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="bucket in aging.buckets" :key="bucket.bucket">
            <td>{{ bucket.label }}</td>
            <td class="num">{{ bucket.card_count }}</td>
            <td class="num">{{ points(bucket.available_points) }}</td>
            <td class="num">{{ points(bucket.reserved_points) }}</td>
            <td class="num">{{ money(bucket.available_value_minor) }}</td>
            <td class="num">{{ money(bucket.reserved_value_minor) }}</td>
            <td class="num">{{ money(bucket.total_value_minor) }}</td>
            <td class="bar-cell">
              <div class="section-head"><small>{{ bpsPercent(bucket.share_bps) }}</small></div>
              <div class="bar-track"><div class="bar-fill" :style="{ width: barWidth(bucket.share_bps) }"></div></div>
            </td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="total-row">
            <td>合計</td>
            <td class="num">{{ aging.totals.card_count }}</td>
            <td class="num">{{ points(aging.totals.available_points) }}</td>
            <td class="num">{{ points(aging.totals.reserved_points) }}</td>
            <td class="num">{{ money(aging.totals.available_value_minor) }}</td>
            <td class="num">{{ money(aging.totals.reserved_value_minor) }}</td>
            <td class="num">{{ money(aging.totals.total_value_minor) }}</td>
            <td class="num">{{ bpsPercent(aging.totals.share_bps) }}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  </section>

  <!-- 5. 明細分類帳 -->
  <section v-else-if="tab === 'ledger' && ledger" class="panel stack">
    <div class="section-head">
      <div>
        <h2>明細分類帳（General Ledger）</h2>
        <p class="quiet">期間：{{ ledger.from }} ～ {{ ledger.to }} · 顯示 {{ ledger.entries.length }} 筆（上限 {{ ledger.limit }} 筆）</p>
      </div>
    </div>
    <div v-if="ledger.account && ledger.opening_balance_minor !== null" class="metrics">
      <div><small class="quiet">篩選科目</small><strong>{{ ledger.account }} · {{ ledger.account_name }}</strong></div>
      <div><small class="quiet">正常餘額方向</small><strong>{{ ledger.normal_side ? statusLabel(ledger.normal_side) : '—' }}</strong></div>
      <div><small class="quiet">期初餘額（{{ ledger.from }} 前）</small><strong>{{ money(ledger.opening_balance_minor) }}</strong></div>
    </div>
    <div v-if="ledger.truncated" class="message warning">
      查詢結果超過筆數上限（{{ ledger.limit }} 筆），目前僅顯示前 {{ ledger.limit }} 筆。請縮小日期區間或提高筆數上限。
    </div>
    <Empty v-if="!ledger.entries.length" text="此篩選條件下沒有傳票分錄" />
    <div v-else class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>過帳日</th>
            <th>建立時間</th>
            <th>類型</th>
            <th>科目</th>
            <th class="num">借方</th>
            <th class="num">貸方</th>
            <th v-if="ledger.account" class="num">累計餘額</th>
            <th>來源 ID</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(entry, idx) in ledger.entries" :key="entry.entry_id + '-' + entry.account + '-' + idx">
            <td>{{ entry.posting_date }}</td>
            <td>{{ dateTime(entry.created_at) }}</td>
            <td>{{ statusLabel(entry.kind) }}</td>
            <td><code>{{ entry.account }}</code> · {{ entry.account_name }}</td>
            <td class="num">{{ money(entry.debit_minor) }}</td>
            <td class="num">{{ money(entry.credit_minor) }}</td>
            <td v-if="ledger.account" class="num">{{ entry.running_balance_minor != null ? money(entry.running_balance_minor) : '—' }}</td>
            <td><code>{{ shortId(entry.source_id) }}</code></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
