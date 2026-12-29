<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { formatUnits, units } from '@booking/shared'
import { get, write } from '../../api/client'
import type { CardPlan, Coupon } from '../../api/types'
import Command from '../../components/Command.vue'
import DataTable from '../../components/DataTable.vue'
import Feedback from '../../components/Feedback.vue'
import { useCommand } from '../../lib/commands'
import { money } from '../../lib/format'
import { dateTimeField, decimal, integer, option, select, textField, type Field, type FormState } from '../../lib/forms'
import { useAction } from '../../lib/state'

const coupons = ref<Coupon[]>([])
const plans = ref<(CardPlan & { active?: boolean })[]>([])
const { busy, error, notice, run } = useAction()
const { command, confirm, post } = useCommand()
const maxCount = 2147483647
const editable: Field[] = [
  textField('name', '優惠名稱'),
  { ...integer('max_redemptions', '總限量', 1, maxCount), optional: true, hint: '留白表示不限量。' },
  { ...integer('per_student_limit', '每人限用次數', 1, maxCount), initial: '1' },
  dateTimeField('starts_at', '開始時間（台北）', true),
  dateTimeField('ends_at', '結束時間（台北）', true),
  { key: 'active', label: '啟用折價券', type: 'check', initial: true },
]
const fixed = (values: FormState) => values.discount_type === 'FIXED_AMOUNT'
const percent = (values: FormState) => values.discount_type === 'PERCENT_OFF'
const createFields = computed<Field[]>(() => [
  { ...textField('code', '優惠碼'), hint: '3–32 個英數字元，可使用底線與連字號。系統會轉為大寫。' },
  select('discount_type', '折抵方式', [option('FIXED_AMOUNT', '定額折抵'), option('PERCENT_OFF', '百分比折扣')]),
  { ...decimal('discount_minor', '折抵金額（整元）'), visible: fixed },
  { ...textField('discount_percent', '折扣百分比（%）'), visible: percent, hint: '例如填 15 代表折抵 15%，實付 85%。可輸入至小數兩位。' },
  { ...decimal('max_discount_minor', '封頂折抵金額（整元）', true), visible: percent },
  decimal('min_order_minor', '最低消費（整元）', true),
  select('card_plan_id', '限定課卡方案', plans.value.filter(plan => plan.active !== false).map(plan => option(plan.id, plan.name)), true),
  ...editable,
])
const columns = {
  code: '優惠碼', name: '名稱', discount: '折抵', min_order_minor: '最低消費', plan: '限定方案',
  redemption: '已用／上限', per_student_limit: '每人限用', starts_at: '開始時間', ends_at: '結束時間', active: '啟用',
}
const rows = computed(() => coupons.value.map(item => ({
  ...item,
  discount: item.discount_type === 'FIXED_AMOUNT' ? money(item.discount_minor)
    : formatUnits(BigInt(item.discount_bps)).replace(/\.?0+$/, '') + '%' + (item.max_discount_minor ? '（上限 ' + money(item.max_discount_minor) + '）' : ''),
  plan: item.card_plan_id ? plans.value.find(plan => plan.id === item.card_plan_id)?.name ?? item.card_plan_id : '不限',
  redemption: item.redeemed_count + '／' + (item.max_redemptions ?? '不限'),
})))
function refresh() {
  return run(async () => {
    const [items, directory] = await Promise.all([get<Coupon[]>('/admin/coupons'), get<CardPlan[]>('/admin/card-plans')])
    coupons.value = items
    plans.value = directory
  })
}
onMounted(refresh)
function edit(item?: Coupon) {
  confirm({
    title: item ? '編輯折價券' : '建立折價券', button: item ? '儲存' : '建立折價券',
    description: '優惠碼與折扣條件建立後即固定，以保留訂單帳務稽核依據。',
    fields: item ? editable : createFields.value, initial: item ? { ...item } : undefined,
  }, async form => {
    const { discount_percent, ...body } = form
    if (body.starts_at && body.ends_at && Date.parse(String(body.starts_at)) >= Date.parse(String(body.ends_at))) throw new Error('結束時間須晚於開始時間。')
    if (!item) {
      const code = String(body.code ?? '').toUpperCase()
      if (!/^[A-Z0-9_-]{3,32}$/.test(code)) throw new Error('優惠碼須為 3–32 個英數字元、底線或連字號。')
      body.code = code
      for (const field of ['discount_minor', 'max_discount_minor', 'min_order_minor']) {
        if (body[field] === undefined) continue
        const value = BigInt(String(body[field]))
        if (value % 100n || value < (field === 'min_order_minor' ? 0n : 100n)) throw new Error('折抵、封頂與消費門檻須使用整元金額。')
      }
      if (body.discount_type === 'PERCENT_OFF') {
        let bps: bigint
        try { bps = units(String(discount_percent)) }
        catch { throw new Error('折扣百分比最多輸入至小數兩位。') }
        if (bps < 1n || bps > 9900n) throw new Error('折扣百分比須介於 0.01% 與 99%。')
        body.discount_bps = Number(bps)
      }
    }
    // PATCH uses explicit null to clear these optional limits and dates.
    for (const field of ['max_redemptions', 'starts_at', 'ends_at']) body[field] ??= null
    await write('/admin/coupons' + (item ? '/' + item.id : ''), body, item ? 'PATCH' : 'POST')
    await refresh()
    notice.value = '已儲存折價券。'
  })
}
function disable(item: Coupon) {
  confirm({ title: '停用折價券', description: '停用 ' + item.code + ' 後，已成立訂單仍保留原折抵紀錄。', destructive: true, button: '停用' }, async () => {
    await write('/admin/coupons/' + item.id, {}, 'DELETE')
    await refresh()
    notice.value = '已停用折價券。'
  })
}
</script>

<template>
  <section class="panel stack">
    <div class="section-head"><h2>折價券</h2><div class="actions"><button class="secondary small" :disabled="busy" @click="refresh">重新整理</button><button class="primary small" :disabled="busy" @click="edit()">新增折價券</button></div></div>
    <Feedback :busy="busy" :error="error" :notice="notice" />
    <DataTable :rows="rows" :columns="columns">
      <template #actions="{ row }">
        <button class="secondary small" @click="edit(row as Coupon)">編輯</button>
        <button v-if="(row as Coupon).active" class="danger small" @click="disable(row as Coupon)">停用</button>
      </template>
    </DataTable>
  </section>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
