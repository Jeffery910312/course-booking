<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import { useRoute } from 'vue-router'
import Account from '../components/Account.vue'
const route = useRoute()
const page = computed(() => String(route.params.page ?? 'overview'))
const pages = {
  overview: { title: '營運總覽', view: defineAsyncComponent(() => import('./admin/Overview.vue')) },
  schedule: { title: '課程、排班與代課', view: defineAsyncComponent(() => import('./admin/Schedule.vue')) },
  programs: { title: '期班與特別課管理', view: defineAsyncComponent(() => import('./admin/Programs.vue')) },
  people: { title: '師生名冊與帳號認領', view: defineAsyncComponent(() => import('./admin/People.vue')) },
  cards: { title: '課卡方案與點數管理', view: defineAsyncComponent(() => import('./admin/Cards.vue')) },
  orders: { title: '訂單與網銀對帳', view: defineAsyncComponent(() => import('./admin/Orders.vue')) },
  payroll: { title: '老師計薪與月結', view: defineAsyncComponent(() => import('./admin/Payroll.vue')) },
  accounting: { title: '帳務安全中心', view: defineAsyncComponent(() => import('./admin/Accounting.vue')) },
  erp: { title: 'ERP 財務報表中心', view: defineAsyncComponent(() => import('./admin/ErpReports.vue')) },
  engagement: { title: '教室公告與 LINE 整合', view: defineAsyncComponent(() => import('./admin/Engagement.vue')) },
  migration: { title: 'Omcean CSV 轉移', view: defineAsyncComponent(() => import('./admin/Migration.vue')) },
  account: { title: '', view: Account },
}
const current = computed(() => pages[page.value as keyof typeof pages] ?? pages.overview)
</script>
<template>
  <header v-if="current.title" class="page-head"><h1>{{ current.title }}</h1></header>
  <component :is="current.view" />
</template>
