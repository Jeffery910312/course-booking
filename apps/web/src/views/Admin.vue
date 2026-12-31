<script setup lang="ts">
import { computed, defineAsyncComponent, watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Account from '../components/Account.vue'
import { canOpenAdmin } from '../lib/permissions'
import { defaultPath, user } from '../lib/state'
const router = useRouter()
const route = useRoute()
const page = computed(() => String(route.params.page || 'overview'))
const pages = {
  overview: { title: '營運總覽', view: defineAsyncComponent(() => import('./admin/Overview.vue')) },
  analytics: { title: '營運數據分析', view: defineAsyncComponent(() => import('./admin/Analytics.vue')) },
  checkin: { title: '報到看板', view: defineAsyncComponent(() => import('./admin/CheckinKiosk.vue')) },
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
  settings: { title: '品牌與系統設定', view: defineAsyncComponent(() => import('./admin/Settings.vue')) },
  account: { title: '', view: Account },
}
const permitted = computed(() => canOpenAdmin(user.value?.roles ?? [], page.value))
const current = computed(() => pages[page.value as keyof typeof pages] ?? pages.overview)
watchEffect(() => { if (route.meta.role === 'ADMIN' && !permitted.value) void router.replace(defaultPath()) })
</script>
<template>
  <header v-if="permitted && current.title" class="page-head"><h1>{{ current.title }}</h1></header>
  <component v-if="permitted" :is="current.view" />
</template>
