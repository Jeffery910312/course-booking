<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { get } from '../api/client'
import type { StudioSettings } from '../lib/branding'
import { dateTime, money, points } from '../lib/format'
import { useAction } from '../lib/state'
import Modal from './Modal.vue'
import Feedback from './Feedback.vue'

const props = defineProps<{ id:string; admin?:boolean }>()
defineEmits<{ close:[] }>()
type Receipt = {
  receipt_no:string; issued_at:string
  studio:Pick<StudioSettings,'studio_name'|'studio_subtitle'|'contact_phone'|'contact_address'|'business_hours'>
  student:{ name:string; member_no:string|null; email:string; phone:string|null }
  order:{ plan_name:string; subtotal_minor:string; discount_minor:string; total_minor:string; coupon_code:string|null }
  payment:{ method:string; last5:string|null; reference:string }
  card:{ original_points:string; valid_from:string|null; expires_at:string|null; activate_by:string|null }
  refund_summary:{ approved_refund_minor:string; paid_refund_minor:string; total_refunded_minor:string; net_paid_minor:string }
}
const receipt = ref<Receipt>()
const { busy,error,run } = useAction()
function load() {
  return run(async () => { receipt.value = await get<Receipt>((props.admin ? '/admin' : '/me') + '/orders/' + props.id + '/receipt') })
}
function print() { window.print() }
onMounted(load)
</script>
<template>
  <Modal title="交易收據" @close="$emit('close')">
    <Feedback :busy="busy" :error="error" />
    <button v-if="error" class="secondary" @click="load">重新載入</button>
    <template v-if="receipt">
      <Teleport v-for="paper in [false,true]" :key="String(paper)" to="body" :disabled="!paper">
        <article :class="paper ? 'statement-print receipt-paper' : 'receipt-document'" class="stack">
          <header class="stack">
            <h1>{{ receipt.studio.studio_name }}</h1><p v-if="receipt.studio.studio_subtitle">{{ receipt.studio.studio_subtitle }}</p>
            <p v-for="line in [receipt.studio.contact_phone,receipt.studio.contact_address,receipt.studio.business_hours].filter(Boolean)" :key="line">{{ line }}</p>
            <div class="section-head"><h2>交易收據</h2><strong>{{ receipt.receipt_no }}</strong></div>
          </header>
          <dl class="details">
            <dt>開立時間</dt><dd>{{ dateTime(receipt.issued_at) }}</dd>
            <dt>學員</dt><dd>{{ receipt.student.name }} {{ receipt.student.member_no }}</dd>
            <dt>電子郵件</dt><dd class="wrap">{{ receipt.student.email }}</dd>
            <dt v-if="receipt.student.phone">電話</dt><dd v-if="receipt.student.phone">{{ receipt.student.phone }}</dd>
            <dt>收款方式</dt><dd class="wrap">{{ receipt.payment.method === 'CASH' ? '現金' : '網銀轉帳' }}<template v-if="receipt.payment.last5"> · 末五碼 {{ receipt.payment.last5 }}</template><template v-if="receipt.payment.reference"> · {{ receipt.payment.reference }}</template></dd>
            <dt>發放點數</dt><dd>{{ points(receipt.card.original_points) }}</dd>
            <dt>效期</dt><dd>{{ receipt.card.activate_by && !receipt.card.valid_from ? '請於 ' + dateTime(receipt.card.activate_by) + ' 前啟用' : dateTime(receipt.card.valid_from) + ' 至 ' + dateTime(receipt.card.expires_at) }}</dd>
          </dl>
          <table><thead><tr><th>項目</th><th>金額</th></tr></thead><tbody>
            <tr><td>{{ receipt.order.plan_name }}（原價）</td><td>{{ money(receipt.order.subtotal_minor) }}</td></tr>
            <tr><td>折價券折扣 {{ receipt.order.coupon_code }}</td><td>{{ money(-BigInt(receipt.order.discount_minor)) }}</td></tr>
            <tr class="receipt-total"><th>實付總額</th><td><strong>{{ money(receipt.order.total_minor) }}</strong></td></tr>
            <template v-if="BigInt(receipt.refund_summary.total_refunded_minor) > 0n">
              <tr><td>已核准退款</td><td>{{ money(receipt.refund_summary.approved_refund_minor) }}</td></tr>
              <tr><td>已支付退款</td><td>{{ money(receipt.refund_summary.paid_refund_minor) }}</td></tr>
              <tr class="receipt-total"><th>退款後實付淨額</th><td><strong>{{ money(receipt.refund_summary.net_paid_minor) }}</strong></td></tr>
            </template>
          </tbody></table>
        </article>
      </Teleport>
      <div class="actions end"><button class="primary" @click="print">列印／另存 PDF</button></div>
    </template>
  </Modal>
</template>
<style scoped>
.receipt-document header,.receipt-paper header { border-bottom:1px solid currentColor; padding-bottom:.8rem; }
.receipt-document td:last-child,.receipt-document th:last-child,.receipt-paper td:last-child,.receipt-paper th:last-child { text-align:right; }
</style>
