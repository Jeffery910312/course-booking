<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { formatUnits } from '@booking/shared'
import { get } from '../../api/client'
import type { AnalyticsReport } from '../../api/analytics'
import DataTable from '../../components/DataTable.vue'
import Empty from '../../components/Empty.vue'
import Feedback from '../../components/Feedback.vue'
import StudentProfile from '../../components/StudentProfile.vue'
import { dayParts, taipeiDay } from '../../lib/calendar'
import { downloadCsv } from '../../lib/export'
import { bpsPercent, money, today } from '../../lib/format'
import { allowed, useAction } from '../../lib/state'

const report = ref<AnalyticsReport>()
const profile = ref('')
const from = ref('')
const to = ref(today())
const action = useAction()
const days = ['日','一','二','三','四','五','六']
const slots = [['MORNING','早 00–11'],['AFTERNOON','午 12–17'],['EVENING','晚 18–23']] as const
const heat = computed(() => new Map(report.value?.weekday_heatmap.map(cell => [cell.weekday + cell.slot, cell])))
const maxSeats = computed(() => Math.max(1,...(report.value?.top_courses.map(item => item.total_booked) ?? [])))
const format = (value:string) => formatUnits(BigInt(value))
function picker(days:number) {
  to.value = today()
  const p = dayParts(taipeiDay() - days + 1)
  from.value = days ? [p.year,p.month,p.date].map((value,index) => String(value).padStart(index ? 2 : 4,'0')).join('-') : to.value.slice(0,7)+'-01'
}
function load(reload = false) {
  const start = reload && report.value ? report.value.from : from.value
  const end = reload && report.value ? report.value.to : to.value
  return action.run(async () => {
    if (!start || !end || start > end || Date.parse(end) - Date.parse(start) > 365*86400000) throw new Error('請選擇 1 至 366 天的日期區間。')
    report.value = await get<AnalyticsReport>('/admin/analytics/overview?' + new URLSearchParams({ from:start, to:end }))
  })
}
function courseCsv() {
  const data = report.value
  if (!data) return
  const finance = data.summary.recognized_revenue_minor !== undefined
  downloadCsv('課程排行-'+data.from+'_'+data.to+'.csv',['課程','分類','開課數','預約人次','滿班率',...(finance ? ['認列收入（元）'] : [])],
    data.top_courses.map(item => [item.course_name,item.category,String(item.session_count),String(item.total_booked),bpsPercent(item.fill_rate_bps),...(finance ? [format(item.recognized_revenue_minor ?? '0')] : [])]))
}
function riskCsv() {
  const data = report.value
  if (!data) return
  const finance = data.summary.recognized_revenue_minor !== undefined
  downloadCsv('關懷名單-'+data.taipei_today+'.csv',['學員','會員編號','電話','Email','剩餘點數','最近到期日','最後上課日','未訪天數',...(finance ? ['可用價值（元）'] : [])],
    data.churn_risk_students.map(item => [item.student_name,item.member_no ?? '',item.phone ?? '',item.email,format(item.balance_points),item.nearest_expiry ?? '',item.last_attended_at ?? '',String(item.days_since_last_visit),...(finance ? [format(item.available_value_minor ?? '0')] : [])]))
}
onMounted(() => { picker(30); void load() })
</script>
<template>
  <section class="panel stack">
    <div class="actions"><button v-for="[count,label] in [[30,'近 30 天'],[0,'本月'],[90,'近 90 天']] as const" :key="count" class="chip" @click="picker(count); load()">{{ label }}</button></div>
    <form class="form-grid" @submit.prevent="load()"><label>起日<input v-model="from" type="date" required /></label><label>迄日<input v-model="to" type="date" required /></label>
      <div class="actions"><button type="submit" class="primary" :disabled="action.busy.value">查詢</button><button type="button" class="secondary" :disabled="action.busy.value" @click="load(true)">重新整理</button></div>
    </form>
    <Feedback :busy="action.busy.value" :error="action.error.value" />
  </section>
  <template v-if="report">
    <section class="panel stack">
      <div class="section-head"><h2>區間營運摘要</h2><small>{{ report.from }} 至 {{ report.to }}</small></div>
      <div class="metrics">
        <div><small>開課／完課</small><strong>{{ report.summary.total_sessions }}／{{ report.summary.completed_sessions }}</strong></div>
        <div><small>平均滿班率</small><strong>{{ bpsPercent(report.summary.fill_rate_bps) }}</strong><progress class="kpi-bar" aria-label="平均滿班率" :value="report.summary.fill_rate_bps" max="10000" /></div>
        <div><small>實際出席率</small><strong>{{ bpsPercent(report.summary.attendance_rate_bps) }}</strong><progress class="kpi-bar" aria-label="實際出席率" :value="report.summary.attendance_rate_bps" max="10000" /></div>
        <div><small>活躍／新學員</small><strong>{{ report.summary.active_students_count }}／{{ report.summary.new_students_count }}</strong></div>
        <div v-if="report.summary.recognized_revenue_minor !== undefined"><small>認列收入</small><strong>{{ money(report.summary.recognized_revenue_minor) }}</strong></div>
        <div v-if="report.summary.cash_in_minor !== undefined"><small>實收</small><strong>{{ money(report.summary.cash_in_minor) }}</strong></div>
      </div>
    </section>
    <section class="panel stack">
      <div class="section-head"><h2>熱門課程排行</h2><button class="secondary small" :disabled="!report.top_courses.length" @click="courseCsv">匯出課程排行 CSV</button></div>
      <Empty v-if="!report.top_courses.length" text="此區間沒有課程。" />
      <ol class="course-ranks"><li v-for="item in report.top_courses" :key="item.course_id" class="stack"><div class="section-head"><strong>{{ item.course_name }}</strong><span>{{ item.total_booked }} 人次 · {{ bpsPercent(item.fill_rate_bps) }}</span></div><progress class="kpi-bar" :aria-label="item.course_name + ' 預約人次'" :value="item.total_booked" :max="maxSeats" /><small v-if="item.recognized_revenue_minor !== undefined">認列收入 {{ money(item.recognized_revenue_minor) }}</small></li></ol>
    </section>
    <section class="panel stack">
      <h2>星期 × 時段熱度</h2>
      <div class="table-scroll"><table class="heatmap"><thead><tr><th scope="col">星期</th><th v-for="[key,label] in slots" :key="key" scope="col">{{ label }}</th></tr></thead>
        <tbody><tr v-for="(day,index) in days" :key="day"><th scope="row">週{{ day }}</th><td v-for="[key] in slots" :key="key" :style="{ '--heat': Math.min(4, Math.floor((heat.get(index+key)?.fill_rate_bps ?? 0)/2000)) * .095 }"><strong>{{ bpsPercent(heat.get(index+key)?.fill_rate_bps ?? 0) }}</strong><br /><small>{{ heat.get(index+key)?.session_count ?? 0 }} 堂 · {{ heat.get(index+key)?.total_booked ?? 0 }} 約</small></td></tr></tbody>
      </table></div>
    </section>
    <section class="panel stack"><h2>師資授課與滿班表現</h2><div v-if="report.teacher_performance.length" class="table-scroll"><table><thead><tr><th>老師</th><th>開課／完課</th><th>總人次</th><th>滿班率</th><th>出席率</th></tr></thead>
      <tbody><tr v-for="item in report.teacher_performance" :key="item.teacher_id"><th scope="row">{{ item.teacher_name }}</th><td>{{ item.session_count }}／{{ item.completed_count }}</td><td>{{ item.total_booked }}</td><td>{{ bpsPercent(item.fill_rate_bps) }}<progress class="kpi-bar" :aria-label="item.teacher_name+' 滿班率'" :value="item.fill_rate_bps" max="10000" /></td><td>{{ bpsPercent(item.attendance_rate_bps) }}<progress class="kpi-bar" :aria-label="item.teacher_name+' 出席率'" :value="item.attendance_rate_bps" max="10000" /></td></tr></tbody>
    </table></div><Empty v-else text="此區間沒有授課紀錄。" /></section>
    <section class="panel stack"><div class="section-head"><h2>沉睡／高流失風險學員</h2><button class="secondary small" :disabled="!report.churn_risk_students.length" @click="riskCsv">匯出關懷名單 CSV</button></div>
      <small>關懷名單以台北日期 {{ report.taipei_today }} 的資料為準。</small>
      <DataTable searchable :rows="report.churn_risk_students" :columns="{ student_name:'學員', member_no:'會員編號',phone:'電話',email:'Email',balance_points:'剩餘點數',...(report.summary.recognized_revenue_minor !== undefined ? { available_value_minor:'可用價值' } : {}),nearest_expiry:'最近到期',last_attended_at:'最後上課',days_since_last_visit:'未訪天數' }">
        <template #actions="{row}"><button v-if="allowed('/admin/students/'+(row as AnalyticsReport['churn_risk_students'][number]).student_id+'/profile')" class="secondary small" @click="profile = (row as AnalyticsReport['churn_risk_students'][number]).student_id">360° 檔案</button></template>
      </DataTable>
    </section>
  </template>
  <StudentProfile v-if="profile" :key="profile" :id="profile" @close="profile=''" />
</template>
<style scoped>
.course-ranks { padding-inline-start:1.6rem; }
.course-ranks li { display:list-item; margin-block:.7rem; }
.heatmap th,.heatmap td { padding:.4rem; text-align:center; }
.heatmap td { position:relative; isolation:isolate; }
.heatmap td::before { content:''; position:absolute; inset:2px; background:var(--green); opacity:var(--heat); z-index:-1; border-radius:var(--radius); }
.heatmap small { white-space:nowrap; }
</style>
