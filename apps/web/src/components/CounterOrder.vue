<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import QRCode from 'qrcode'
import type { OrderPreviewDTO } from '@booking/shared'
import { get, RequestError, write } from '../api/client'
import type { CardPlan, Order, Row } from '../api/types'
import Feedback from './Feedback.vue'
import Modal from './Modal.vue'
import { money, points } from '../lib/format'
import { allowed, useAction } from '../lib/state'

const emit = defineEmits<{ close: []; saved: [] }>()
const plans = ref<CardPlan[]>([])
const students = ref<Row[]>([])
const form = reactive({ student_id: '', plan_id: '', coupon_code: '', reference: '', reason: '' })
const payment = ref<'transfer' | 'cash'>('transfer')
const quote = ref<OrderPreviewDTO>()
const order = ref<Order>()
const cashReceived = ref<string>()
const qr = ref('')
const action = useAction()
const quoteBody = computed(() => ({
  student_id: form.student_id, plan_id: form.plan_id,
  ...(form.coupon_code.trim() ? { coupon_code: form.coupon_code.trim() } : {}),
}))
onMounted(() => action.run(async () => {
  const [directory, catalog] = await Promise.all([get<Row[]>('/admin/students'), get<typeof plans.value>('/public/card-plans')])
  students.value = directory.filter(row => ['ACTIVE','PENDING_CLAIM'].includes(String(row.status)))
  plans.value = catalog
}))
function resetQuote() { quote.value = undefined; action.error.value = '' }
async function refreshQuote() {
  const result = await write<OrderPreviewDTO>('/admin/orders/preview', quoteBody.value)
  const plan = plans.value.find(item => item.id === form.plan_id)
  if (plan) plan.price_minor = result.subtotal_minor
  quote.value = result
}
function submit() {
  return action.run(async () => {
    if (!quote.value) { await refreshQuote(); return }
    const body = { ...quoteBody.value, reason: form.reason.trim() }
    if (payment.value === 'cash') {
      const expected = String(quote.value.total_minor)
      try {
        const result = await write<{ total_minor?: string }>('/admin/orders/cash-checkout',
          { ...body, reference: form.reference.trim(), expected_total_minor: expected })
        cashReceived.value = result.total_minor ?? expected
      } catch (error) {
        if (error instanceof RequestError && error.code === 'PRICE_CHANGED') {
          quote.value = undefined
          try { await refreshQuote() }
          catch { throw new Error(error.message + '。目前無法更新報價，請稍後重試。') }
        }
        throw error
      }
      emit('saved')
      return
    }
    const created = await write<Order>('/admin/orders', body)
    order.value = created
    emit('saved')
    if (created.twqr) qr.value = await QRCode.toDataURL([{ data: new TextEncoder().encode(created.twqr), mode: 'byte' }], { width: 276, margin: 4 })
  })
}
</script>

<template>
  <Modal title="現場代建單／一鍵現金開卡" :locked="action.busy.value" @close="$emit('close')">
    <Feedback :busy="action.busy.value" :error="action.error.value" />
    <section v-if="cashReceived != null" class="message success">現金已核帳並開卡，實收 {{ money(cashReceived) }}。</section>
    <section v-else-if="order" class="stack">
      <p class="message success">已開立待付款單。實付 {{ money(order.total_minor) }}</p>
      <img v-if="qr" class="qr-code" :src="qr" alt="TWQR 轉帳碼" />
      <p v-if="!order.twqr" class="message warning">目前未產生 TWQR，請依教室付款設定向學員確認付款方式。</p>
      <p v-if="order.twqr && !qr && action.error.value" class="wrap">{{ order.twqr }}</p>
    </section>
    <form v-else class="stack" @submit.prevent="submit">
      <fieldset class="form-grid" :disabled="action.busy.value">
        <label>學員<select aria-label="學員" v-model="form.student_id" required @change="resetQuote"><option value="">請選擇</option><option v-for="item in students" :key="item.id" :value="item.id">{{ [item.name, item.member_no, item.email].filter(Boolean).join(' · ') }}</option></select></label>
        <label>課卡方案<select aria-label="課卡方案" v-model="form.plan_id" required @change="resetQuote"><option value="">請選擇</option><option v-for="item in plans" :key="item.id" :value="item.id" :disabled="item.remaining_sales === 0">{{ item.name }}{{ item.remaining_sales === 0 ? '（已售完）' : '' }}{{ item.first_time_only ? '（新客限定）' : '' }} · {{ money(item.price_minor) }} · {{ points(item.grant_points) }}</option></select></label>
        <label>優惠碼（選填）<input v-model="form.coupon_code" maxlength="32" @input="resetQuote" /></label>
      </fieldset>
      <template v-if="quote">
        <dl class="details"><dt>原價</dt><dd>{{ money(quote.subtotal_minor) }}</dd><dt>折抵</dt><dd>{{ money(quote.discount_minor) }} {{ quote.coupon?.name }}</dd><dt>折後實付</dt><dd><strong>{{ money(quote.total_minor) }}</strong></dd></dl>
        <label>付款方式<select v-model="payment" :disabled="action.busy.value"><option value="transfer">開立待付款單（TWQR）</option><option v-if="allowed('/admin/orders/cash-checkout', 'POST')" value="cash">現場收現一鍵開卡</option></select></label>
        <label v-if="payment === 'cash'">收據號<input v-model.trim="form.reference" maxlength="240" required :disabled="action.busy.value" /></label>
        <label>操作原因<textarea v-model.trim="form.reason" maxlength="240" required :disabled="action.busy.value" /></label>
      </template>
      <div><button type="submit" class="primary" :disabled="action.busy.value">{{ quote ? payment === 'cash' ? '收現並開卡' : '開立待付款單' : '預覽折後金額' }}</button></div>
    </form>
  </Modal>
</template>
<style scoped>
fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
</style>
