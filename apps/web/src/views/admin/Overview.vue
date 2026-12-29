<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { Activity, ArrowRight, CreditCard, ShieldCheck, Users } from 'lucide-vue-next'
import { get } from '../../api/client'
import type { HealthRun, Order } from '../../api/types'
import Badge from '../../components/Badge.vue'
import Feedback from '../../components/Feedback.vue'
import { dateTime } from '../../lib/format'
import { allowed, useAction } from '../../lib/state'

type Ops = { node: string; epoch: string; lease: { holder_node_id: string; epoch: string; scope: string; state: string; lease_until: string } }
const ops = ref<Ops>()
const orders = ref<Order[]>()
const claims = ref<unknown[]>()
const runs = ref<HealthRun[]>()
const checks = ref<Record<string, boolean | undefined>>({})
const latest = computed(() => [...(runs.value ?? [])].sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? ''))[0])
const health = [{ key: 'live', label: '服務存活' }, { key: 'ready', label: '資料庫就緒' }, { key: 'writer', label: '寫入租約' }]
const { busy, error, run } = useAction()
function refresh() {
  return run(async () => {
    const requests = [
      ...(allowed('/ops/status') ? [get<Ops>('/ops/status').then(value => { ops.value = value })] : []),
      ...(allowed('/admin/orders') ? [get<Order[]>('/admin/orders').then(value => { orders.value = value })] : []),
      ...(allowed('/admin/claims') ? [get<unknown[]>('/admin/claims').then(value => { claims.value = value })] : []),
      ...(allowed('/admin/reconciliation-runs') ? [get<HealthRun[]>('/admin/reconciliation-runs').then(value => { runs.value = value })] : []),
      ...health.map(async ({ key }) => { checks.value[key] = (await get<{ ok: boolean }>('/health/' + key)).ok }),
    ]
    if ((await Promise.allSettled(requests)).some(result => result.status === 'rejected')) throw new Error('部分狀態暫時無法讀取，請重新整理。')
  })
}
onMounted(refresh)
</script>

<template>
  <div class="section-head"><h2>今日營運狀態</h2><button class="secondary small" :disabled="busy" @click="refresh">重新整理</button></div>
  <Feedback :busy="busy" :error="error" />
  <div class="dashboard-grid">
    <RouterLink v-if="allowed('/admin/orders')" class="panel stat-card" to="/admin/orders"><CreditCard :size="20" /><span>待審訂單</span><strong>{{ orders?.filter(order => order.status === 'PENDING_REVIEW').length ?? '—' }}</strong><span class="quiet">查看對帳 <ArrowRight :size="14" /></span></RouterLink>
    <RouterLink v-if="allowed('/admin/claims')" class="panel stat-card" to="/admin/people"><Users :size="20" /><span>待認領請求</span><strong>{{ claims?.length ?? '—' }}</strong><span class="quiet">查看認領 <ArrowRight :size="14" /></span></RouterLink>
    <RouterLink v-if="allowed('/admin/reconciliation-runs')" class="panel stat-card" to="/admin/accounting"><ShieldCheck :size="20" /><span>最新帳務健檢</span><strong v-if="latest"><Badge :value="latest.result" /></strong><strong v-else>—</strong><span class="quiet">{{ latest ? dateTime(latest.created_at) : '尚無健檢紀錄' }}</span></RouterLink>
  </div>
  <div class="card-grid">
    <section class="panel stack"><div class="section-head"><h2>服務健康</h2><Activity :size="20" /></div>
      <div v-for="item in health" :key="item.key" class="section-head health-row"><span>{{ item.label }}</span><span class="health-status"><i :class="{ healthy: checks[item.key] === true, unhealthy: checks[item.key] === false }"></i>{{ checks[item.key] === undefined ? '待確認' : checks[item.key] ? '正常' : '異常' }}</span></div>
    </section>
    <section class="panel stack"><h2>寫入節點與租約</h2>
      <dl v-if="ops" class="details"><dt>目前節點</dt><dd>{{ ops.node }}</dd><dt>節點 epoch</dt><dd>{{ ops.epoch }}</dd><dt>租約持有者</dt><dd>{{ ops.lease.holder_node_id }}</dd><dt>租約 epoch</dt><dd>{{ ops.lease.epoch }}</dd><dt>範圍／狀態</dt><dd>{{ ops.lease.scope }}／{{ ops.lease.state }}</dd><dt>租約期限</dt><dd>{{ dateTime(ops.lease.lease_until) }}</dd></dl>
      <p v-else class="quiet">目前沒有租約資訊。</p>
    </section>
  </div>
</template>
