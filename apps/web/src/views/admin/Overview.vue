<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { get } from '../../api/client'
import type { Row } from '../../api/types'
import DataTable from '../../components/DataTable.vue'
import Feedback from '../../components/Feedback.vue'
import { dateTime, money } from '../../lib/format'
import { allowed, useAction } from '../../lib/state'

type Ops = { node: string; epoch: string; lease: { holder_node_id: string; epoch: string; scope: string; state: string; lease_until: string } }
type Summary = { action_items: Record<string, number> & { pending_refunds_minor?: string }; kpis: Record<string, number> & { month_cash_in_minor?: string; month_recognized_revenue_minor?: string }; expiring_cards_7d: Row[] }
const ops = ref<Ops>()
const ready = ref<{ ok: boolean; writer?: boolean; state?: string }>()
const summary = ref<Summary>()
const { busy, error, run } = useAction()
const actions = [
  { key: 'pending_review_orders', name: '待審轉帳單', permission: '/admin/orders', to: '/admin/orders?tab=review' },
  { key: 'unmatched_bank_entries', name: '未配對網銀流水', permission: '/admin/bank', to: '/admin/orders?tab=matches' },
  { key: 'pending_refunds_count', name: '待打款退款', permission: '/admin/refunds', to: '/admin/orders?tab=refunds' },
  { key: 'needs_refund_review_orders', name: '待退費審查訂單', permission: '/admin/orders', to: '/admin/orders?tab=refund-review' },
  { key: 'under_min_cohorts', name: '低於開班門檻期班', permission: '/admin/cohorts/under-minimum', to: '/admin/programs' },
  { key: 'overdue_uncompleted_sessions', name: '逾期未完課場次', permission: '/admin/sessions', to: '/admin/schedule?tab=overdue' },
  { key: 'pending_claims', name: '待認領帳號', permission: '/admin/claims', to: '/admin/people?tab=claims' },
  { key: 'failed_notifications', name: 'LINE 推播失敗', permission: '/admin/notifications', to: '/admin/engagement?tab=line' },
]
const quickActions = [
  ['營運分析','/admin/analytics','/admin/analytics/overview','GET'],
  ['報到看板','/admin/checkin','/admin/checkin/today','GET'],
  ['現場掃碼報到','/admin/schedule?action=checkin','/admin/checkin/scan','POST'],
  ['代客預約','/admin/schedule?tab=list','/admin/bookings','POST'],
  ['現場代建單','/admin/orders?action=counter','/admin/orders','POST'],
  ['網銀對帳','/admin/orders?tab=matches','/admin/bank/matches','GET'],
  ['品牌主題設定','/admin/settings','/admin/settings','GET'],
]
const rate = (n: number, total: number) => total > 0 ? new Intl.NumberFormat('zh-TW', { style: 'percent', maximumFractionDigits: 1 }).format(n / total) : '—'
function refresh() {
  return run(async () => {
    const requests = [get<Summary>('/admin/dashboard/summary').then(value => { summary.value = value })]
    if (allowed('/ops/status')) requests.push(
      get<Ops>('/ops/status').then(value => { ops.value = value }),
      get<NonNullable<typeof ready.value>>('/health/ready').then(value => { ready.value = value }),
    )
    const failed = (await Promise.allSettled(requests)).find(result => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  })
}
onMounted(refresh)
</script>

<template>
  <section class="panel stack"><h2>快速操作</h2><div class="actions"><template v-for="[name,path,permission,method] in quickActions" :key="path"><RouterLink v-if="allowed(permission,method)" class="button secondary small" :to="path">{{ name }}</RouterLink></template></div></section>
  <div class="section-head"><h2>今日待辦行動清單</h2><button class="secondary small" :disabled="busy" @click="refresh">重新整理</button></div>
  <Feedback :busy="busy" :error="error" />
  <template v-if="summary">
    <div class="dashboard-grid">
      <component :is="allowed(item.permission) ? RouterLink : 'div'" v-for="item in actions" :key="item.key" class="panel stat-card" :class="{ attention: summary.action_items[item.key] > 0 }" v-bind="allowed(item.permission) ? { to: item.to } : {}">
        <span><i v-if="summary.action_items[item.key] > 0" class="task-dot" aria-hidden="true" /> {{ item.name }}</span><strong>{{ summary.action_items[item.key] }}</strong><small v-if="summary.action_items[item.key] === 0" class="badge good">已清零</small><small v-if="item.key === 'pending_refunds_count' && summary.action_items.pending_refunds_minor !== undefined">{{ money(summary.action_items.pending_refunds_minor) }}</small>
      </component>
    </div>
    <section class="panel stack">
      <h2>今日與當月 KPI</h2>
      <div class="metrics">
        <div><small>今日開課</small><strong>{{ summary.kpis.today_sessions }}</strong></div>
        <div><small>今日滿班率</small><strong>{{ rate(summary.kpis.today_booked, summary.kpis.today_capacity) }}</strong><progress v-if="summary.kpis.today_capacity > 0" class="kpi-bar" aria-label="今日滿班率" :value="summary.kpis.today_booked" :max="summary.kpis.today_capacity" /></div>
        <div><small>本月滿班率</small><strong>{{ rate(summary.kpis.month_booked, summary.kpis.month_capacity) }}</strong><progress v-if="summary.kpis.month_capacity > 0" class="kpi-bar" aria-label="本月滿班率" :value="summary.kpis.month_booked" :max="summary.kpis.month_capacity" /></div>
        <div><small>本月實際出席率</small><strong>{{ rate(summary.kpis.month_attended, summary.kpis.month_attended + summary.kpis.month_no_show) }}</strong><progress v-if="summary.kpis.month_attended + summary.kpis.month_no_show > 0" class="kpi-bar" aria-label="本月實際出席率" :value="summary.kpis.month_attended" :max="summary.kpis.month_attended + summary.kpis.month_no_show" /></div>
        <div v-if="summary.kpis.month_cash_in_minor !== undefined"><small>本月實收</small><strong>{{ money(summary.kpis.month_cash_in_minor) }}</strong></div>
        <div v-if="summary.kpis.month_recognized_revenue_minor !== undefined"><small>本月認列收入</small><strong>{{ money(summary.kpis.month_recognized_revenue_minor) }}</strong></div>
      </div>
    </section>
    <section class="panel stack"><h2>7 天內到期課卡</h2><DataTable searchable :rows="summary.expiring_cards_7d" :columns="{ student_name: '學員', phone: '電話', balance_points: '剩餘點數', expires_at: '到期日' }" /></section>
  </template>
  <section v-if="allowed('/ops/status')" class="panel stack">
    <h2>系統健康與寫入租約</h2>
    <dl class="details"><dt>資料庫就緒</dt><dd>{{ ready ? ready.ok ? '正常' : '異常' : '待確認' }}</dd><dt>寫入狀態</dt><dd>{{ ready ? ready.writer ? '可寫入' : '唯讀' : '待確認' }} {{ ready?.state }}</dd>
      <template v-if="ops"><dt>目前節點／epoch</dt><dd>{{ ops.node }}／{{ ops.epoch }}</dd><dt>租約持有者／epoch</dt><dd>{{ ops.lease.holder_node_id }}／{{ ops.lease.epoch }}</dd><dt>範圍／狀態</dt><dd>{{ ops.lease.scope }}／{{ ops.lease.state }}</dd><dt>租約期限</dt><dd>{{ dateTime(ops.lease.lease_until) }}</dd></template>
    </dl>
  </section>
</template>
